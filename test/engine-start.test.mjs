// The engine: starting and joining a session, and sessions of a newer Conflab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, headSha } from '../src/git.mjs';
import { dataDir, refresh, update, SESSION_VERSION, NEWER_CONFLAB } from '../src/store.mjs';
import * as rules from '../src/rules.mjs';
import { claudeStats } from '../src/claude.mjs';
import { Engine } from '../src/engine.mjs';
import {
  FAKE, monotonicClock, cost, setup, runs, until, gate, exists, lastItem, prompt, kinds, claudeTimes,
  runStarts, heldStartsFirst, runInputs, alive, dataHook, startLeft, leftNothing, remoteSession,
  startText, joinLeft, peopleOnRemote, branchOf, JOIN_GIT_MAX, NAMES_GIT, remoteRefs, hereLeft,
} from './helpers/engine.mjs';

test('review 1: the name is taken by another clone between the look and the push: session-exists, nothing of mine on the remote, my folder back on its branch, Claude given nothing', async () => {
  const w = await setup();
  const realMkdtemp = fsp.mkdtemp;
  try {
    const [A, B] = w.engines;
    await A.init();
    await B.init();
    const times = claudeTimes(w, 0);
    const [rootA] = w.world.clones;
    // On fast local remotes the rejection may beat the fake process
    // writing its first event. Observe the held start before letting the
    // competing push fail, so the test checks the intended interleaving.
    const holdStart = A.holdStart.bind(A);
    A.holdStart = async (...args) => {
      const held = await holdStart(...args);
      await until(() => runStarts(times).length === 1, 'the held process to start');
      return held;
    };
    // Claude's temp folder is made once the look has said the name is free, just before the push
    // (holdStart): Tobias starts the same session then, from his clone.
    let his = null;
    fsp.mkdtemp = async (...args) => {
      fsp.mkdtemp = realMkdtemp;
      his = await cost(() => B.startSession('Taken'));
      return realMkdtemp(...args);
    };
    const c = await cost(() => A.startSession('Taken', startText('mine')).then(() => null, (err) => err));
    assert.ok(his, 'Tobias started it between the look and the push');
    assert.equal(c.value?.code, 'session-exists', String(c.value));
    assert.equal(c.network - his.network, 2, 'mine: the look said free; the push was refused');
    // On the remote: Tobias's session only.
    const remote = await remoteSession(w, 'taken');
    assert.equal(remote['refs/heads/conflab-data/taken'], (await git(w.world.clones[1], ['rev-parse', 'conflab-data/taken'])).stdout.trim());
    assert.equal((await git(w.world.remote, ['rev-list', '--count', 'refs/heads/conflab-data/taken'])).stdout.trim(), '1');
    assert.equal(JSON.parse((await git(w.world.remote, ['show', 'refs/heads/conflab-data/taken:session.json'])).stdout).createdBy, 'tobias');
    assert.deepEqual(kinds((await refresh(w.world.clones[1], 'taken')).log), []);
    // Here: as before the start.
    assert.deepEqual(await startLeft(rootA, 'taken'), leftNothing);
    assert.equal(A.view().session, null);
    assert.equal(A.view().timings, null);
    // Claude was started while the push went, and ended having been given nothing.
    const [held, ...more] = runStarts(times);
    assert.ok(held, 'a held Claude was started for the push');
    assert.deepEqual(more, []);
    await until(() => !alive(held.pid), 'the held Claude to end');
    assert.deepEqual(runInputs(times), []);
    assert.equal(runs(w.logs[0]).length, 0);
    // Joining Tobias's session works as for any other.
    await A.joinSession('taken');
    assert.equal(A.view().session.holder, 'tobias');
  } finally {
    fsp.mkdtemp = realMkdtemp;
    await w.close();
  }
});

for (const how of ['offline', 'refused']) {
  test(`review 2: a start whose push fails (${how}) leaves nothing behind, and a second try with the same name works`, async () => {
    const w = await setup(['Karl']);
    const realMkdtemp = fsp.mkdtemp;
    // `update` runs once per ref: only the data branch is refused, so a push that is not
    // all-or-nothing would leave the code branch on the remote.
    const hook = path.join(w.world.remote, 'hooks', 'update');
    try {
      const [A] = w.engines;
      const [root] = w.world.clones;
      await A.init();
      const times = claudeTimes(w, 0);
      heldStartsFirst(A, times);
      if (how === 'offline') {
        // The look answers; the network is gone by the push.
        fsp.mkdtemp = async (...args) => {
          fsp.mkdtemp = realMkdtemp;
          await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'gone.git')]);
          return realMkdtemp(...args);
        };
      } else {
        fs.writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/heads/conflab-data/*) echo "refused by the test" >&2; exit 1;; esac\nexit 0\n', { mode: 0o755 });
      }
      await assert.rejects(A.startSession('Again', startText('first')), { code: how === 'offline' ? 'offline' : 'git' });
      assert.deepEqual(await remoteSession(w, 'again'), {});
      assert.deepEqual(await startLeft(root, 'again'), leftNothing);
      assert.equal(A.view().session, null);
      const [held] = runStarts(times);
      assert.ok(held);
      await until(() => !alive(held.pid), 'the held Claude to end');
      assert.deepEqual(runInputs(times), []);
      assert.equal(runs(w.logs[0]).length, 0);

      fsp.mkdtemp = realMkdtemp;
      fs.rmSync(hook, { force: true });
      await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
      await A.startSession('Again', 'second try');
      await A.idle();
      assert.deepEqual(kinds((await refresh(root, 'again')).log), ['prompt/karl', 'reply/karl']);
      assert.equal(lastItem(A).error, '');
    } finally {
      fsp.mkdtemp = realMkdtemp;
      fs.rmSync(hook, { force: true });
      await w.close();
    }
  });
}

test('a start with a first prompt whose push is refused before the held Claude has started at all: it is ended, never given anything, nothing is left here or on the remote, no process is left', async () => {
  const w = await setup(['Karl']);
  const hook = path.join(w.world.remote, 'hooks', 'update');
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    const times = claudeTimes(w, 0);
    // The stand-in cannot write a line until the test lets it: the refusal surely comes first.
    const release = path.join(w.world.base, 'slow-start-release');
    w.envs[0].NODE_OPTIONS = `--import=${pathToFileURL(path.join(path.dirname(FAKE), 'slow-start.mjs')).href}`;
    w.envs[0].SLOW_START_RELEASE = release;
    let held = null;
    const holdStart = A.holdStart.bind(A);
    A.holdStart = async (...args) => { held = await holdStart(...args); return held; };
    fs.writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/heads/conflab-data/*) echo "refused by the test" >&2; exit 1;; esac\nexit 0\n', { mode: 0o755 });
    const before = claudeStats().started;
    await assert.rejects(A.startSession('Refused start', startText('first')), { code: 'git' });
    assert.equal(claudeStats().started - before, 1, 'one start');
    assert.ok(held?.handle, 'a held Claude was started for the push');
    let ended = false;
    held.handle.done.then(() => { ended = true; }, () => { ended = true; });
    await until(() => ended, 'the held Claude to end', 10000);
    fs.writeFileSync(release, '');
    assert.deepEqual(times().filter((t) => !t.auth), [], 'it never wrote a line: never started its work, given nothing');
    assert.deepEqual(runInputs(times), []);
    assert.equal(runs(w.logs[0]).length, 0, 'no run');
    assert.equal(A.view().session, null);
    assert.equal(A.view().timings, null);
    assert.deepEqual(await remoteSession(w, 'refused-start'), {});
    assert.deepEqual(await startLeft(root, 'refused-start'), leftNothing);
  } finally {
    fs.rmSync(hook, { force: true });
    await w.close();
  }
});

test('review 3: a start with a prompt whose sign-in check fails: the session exists without the prompt, the answer says why, nothing runs', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl'], { monotonic: mono });
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    const times = claudeTimes(w, 0);
    mono.advance(301000);
    w.envs[0].FAKE_CLAUDE_AUTH_EXIT = '1';
    const v = await A.startSession('No sign-in', 'my words');
    assert.equal(v.firstPrompt.ok, false);
    assert.equal(v.firstPrompt.code, 'claude-sign-in');
    assert.match(v.firstPrompt.message, /not signed in/);
    assert.equal(v.session.id, 'no-sign-in');
    assert.deepEqual(v.session.items, []);
    assert.equal(v.session.canPrompt, true, 'the prompt box is open for the words');
    assert.equal(v.claudeProblem, v.firstPrompt.message);
    assert.equal(A.view().firstPrompt, undefined, 'only the answer has it');
    assert.deepEqual(kinds((await refresh(root, 'no-sign-in')).log), []);
    assert.deepEqual(runStarts(times), []);
    assert.ok(times().some((t) => t.auth), 'the check was made');
    // Sent again once signed in, it goes as any prompt.
    delete w.envs[0].FAKE_CLAUDE_AUTH_EXIT;
    await prompt(A, 'my words');
    assert.deepEqual(kinds((await refresh(root, 'no-sign-in')).log), ['prompt/karl', 'reply/karl']);

    // Claude Code not found, and a prompt that is too long: the same.
    const B = w.engine(0, { claudePath: path.join(w.world.base, 'no-claude') });
    await B.init();
    const nf = await B.startSession('Not found', 'hello');
    assert.equal(nf.firstPrompt.code, 'claude-not-found');
    assert.deepEqual(nf.session.items, []);
    const long = await B.startSession('Too long', 'x'.repeat(100001));
    assert.equal(long.firstPrompt.code, 'bad-input');
    assert.equal(long.session.id, 'too-long');
    const bare = await B.startSession('No prompt');
    assert.equal(bare.firstPrompt, undefined);
  } finally { await w.close(); }
});

// A `git` first in PATH that refuses --atomic with git's own words, as git does against a server
// that does not offer it, and runs the real git otherwise. (A test remote with
// receive.advertiseAtomic=false does not do: over a local path with a space in it, git pushes
// atomically all the same.) POSIX only.
function gitWithoutAtomic(w) {
  const real = process.env.PATH.split(path.delimiter).map((d) => path.join(d, 'git')).find((f) => fs.existsSync(f));
  const dir = path.join(w.world.base, 'no-atomic-bin');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh
for a in "$@"; do
  if [ "$a" = "--atomic" ]; then
    echo "fatal: the receiving end does not support --atomic push" >&2
    echo "fatal: the remote end hung up unexpectedly" >&2
    exit 128
  fi
done
exec "${real}" "$@"
`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${before}`;
  return () => { process.env.PATH = before; };
}

test('review 4: a server without --atomic: the start pushes the two branches one after the other, remembers it, and the session is the same', {
  skip: process.platform === 'win32'
    && 'needs a shell script named git first on PATH; without a shell, Windows only starts git.exe',
}, async () => {
  const w = await setup(['Karl', 'Tobias']);
  const restore = gitWithoutAtomic(w);
  try {
    const [A, B] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    const g = gate(w, 0, 'no-atomic');
    const first = await cost(() => A.startSession('Plain', startText('plain')));
    assert.equal(first.network, 4, 'the look, the refused atomic push, then the code and the data branch');
    assert.equal(A.view().session.running, true);
    g.open();
    await A.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[1], 'plain')).log), ['prompt/karl', 'reply/karl']);
    const remote = await remoteSession(w, 'plain');
    assert.ok(remote['refs/heads/conflab/plain'] && remote['refs/heads/conflab-data/plain']);
    assert.match((await git(root, ['status', '-sb'])).stdout, /^## conflab\/plain\.\.\.origin\/conflab\/plain/);
    assert.equal((await git(root, ['config', '--get', 'branch.conflab-data/plain.remote'], { allowFail: true })).stdout, '', 'the data branch as before');

    // Remembered for this clone: the next start tries no atomic push.
    await git(root, ['checkout', '-q', 'main']);
    const second = await cost(() => A.startSession('Plain two'));
    assert.equal(second.network, 3, 'the look, the code and the data branch');
    // Another clone (another Conflab) joins it as any session.
    await B.init();
    await B.joinSession('plain-two');
    assert.deepEqual(B.view().session.people.map((p) => p.id), ['karl', 'tobias']);
  } finally {
    restore();
    await w.close();
  }
});

test('review 5: leftovers of an earlier start: a code branch at HEAD on the remote with no data branch is reused; a local data branch, folder or worktree is cleared', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    const head = await headSha(root);
    // On the remote: the code branch only, at HEAD.
    await git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/conflab/left']);
    // Here: a local code branch at HEAD, and a local data branch at the project's commit (its
    // folder gone): the new data commit must not build on it.
    await git(root, ['branch', 'conflab/left']);
    await git(root, ['branch', 'conflab-data/left', 'main']);
    const c = await cost(() => A.startSession('Left', 'hello'));
    assert.equal(c.network, 2);
    await A.idle();
    const s = await refresh(root, 'left');
    assert.deepEqual(s.people.map((p) => p.id), ['karl']);
    assert.deepEqual(kinds(s.log), ['prompt/karl', 'reply/karl']);
    assert.equal(s.state.codeCommit, head);
    assert.equal((await git(w.world.remote, ['rev-list', '--count', 'refs/heads/conflab-data/left'])).stdout.trim(), '2', 'the start and the reply: no project history');
    assert.equal((await remoteSession(w, 'left'))['refs/heads/conflab/left'], head);
    assert.match((await git(root, ['status', '-sb'])).stdout, /^## conflab\/left\.\.\.origin\/conflab\/left/);

    // A stray folder where the private worktree goes.
    await git(root, ['checkout', '-q', 'main']);
    const stray = await dataDir(root, 'stray');
    await fsp.mkdir(path.join(stray, 'people'), { recursive: true });
    await fsp.writeFile(path.join(stray, 'people', 'junk.json'), '{}');
    await A.startSession('Stray');
    assert.deepEqual((await refresh(root, 'stray')).people.map((p) => p.id), ['karl']);

    // A worktree git still lists whose folder was removed by hand.
    await git(root, ['checkout', '-q', 'main']);
    const gone = await dataDir(root, 'gone');
    await git(root, ['worktree', 'add', '-q', '--detach', gone]);
    await fsp.rm(gone, { recursive: true, force: true });
    await A.startSession('Gone');
    assert.deepEqual((await refresh(root, 'gone')).people.map((p) => p.id), ['karl']);

    // A remote code branch at another commit is someone else's: refused, nothing changed here.
    await git(root, ['checkout', '-q', 'main']);
    await git(root, ['push', '-q', 'origin', `${head}:refs/heads/conflab/other`]);
    await fsp.writeFile(path.join(root, 'new.txt'), 'new');
    await git(root, ['add', 'new.txt']);
    await git(root, ['commit', '-q', '-m', 'new']);
    await assert.rejects(A.startSession('Other', 'x', { share: await headSha(root) }), { code: 'session-exists' });
    assert.deepEqual(await startLeft(root, 'other'), leftNothing);
  } finally { await w.close(); }
});

// A snapshot as compared across two worlds: no commit ids, no copy id.
function plainSnapshot(s, copy) {
  const { head: _head, ...rest } = structuredClone(s);
  rest.state.codeCommit = 'C';
  for (const e of rest.log) if (e.origin === copy) e.origin = 'O';
  return rest;
}
async function dataTree(w, id) {
  const tip = `refs/heads/conflab-data/${id}`;
  const names = (await git(w.world.remote, ['ls-tree', '-r', '--name-only', tip])).stdout.trim().split('\n');
  return Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await git(w.world.remote, ['show', `${tip}:${n}`])).stdout])));
}

test('review 6: the session after a start with a prompt is the one "start, then send" makes, apart from commit ids', async () => {
  const one = await setup(['Karl']);
  const two = await setup(['Karl']);
  try {
    const [A] = one.engines;
    const [B] = two.engines;
    await A.init();
    await B.init();
    const gates = [gate(one, 0), gate(two, 0)];
    await A.startSession('Same');
    await A.sendPrompt(startText('same'));
    await B.startSession('Same', startText('same'));
    assert.deepEqual(plainSnapshot(B.snapshot, B.copy), plainSnapshot(A.snapshot, A.copy));
    const view = (e) => {
      const { rev: _rev, timings: _t, ...v } = e.view();
      // Each fixture has its own initial commit. Check the local copy
      // against that target before normalizing both IDs for comparison.
      assert.equal(v.session.step.head, v.session.commit);
      assert.match(v.session.step.head, /^[0-9a-f]{7}$/);
      v.session.step.head = v.session.commit = 'C';
      return v;
    };
    // Wait for the same gated point in each run. A fast clone may have
    // received the edit event while the other has yet to report its init.
    await until(() => [A, B].every(e => e.view().session.live?.trail.some(i => i.ended && i.label === 'Wrote same.txt')),
      'the same edit to be visible in both runs');
    assert.deepEqual(view(B), view(A), 'the page gets the same view');
    // On the remote, the data files are the same, word for word.
    const [a, b] = [await dataTree(one, 'same'), await dataTree(two, 'same')];
    for (const t of [a, b]) {
      t['state.json'] = t['state.json'].replace(/"codeCommit": "[0-9a-f]+"/, '"codeCommit": "C"');
      t['log/000001.json'] = t['log/000001.json'].replace(/"origin": "[0-9a-f]+"/, '"origin": "O"');
    }
    assert.deepEqual(b, a);
    assert.equal((await git(two.world.remote, ['rev-list', '--count', 'refs/heads/conflab-data/same'])).stdout.trim(), '1', 'one commit instead of two');
    for (const g of gates) g.open();
    await A.idle();
    await B.idle();
    assert.deepEqual(plainSnapshot(B.snapshot, B.copy).log.map((e) => e.kind), ['prompt', 'reply']);
  } finally {
    await one.close();
    await two.close();
  }
});

test('review 7: another person\'s Conflab lists the new session and joins it while Claude runs; they see the prompt, then the reply', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await A.init();
    await B.init();
    const g = gate(w, 0);
    await A.startSession('Visible', startText('visible'));
    assert.equal(A.view().session.running, true);
    await B.tick();
    assert.deepEqual(B.view().sessions, [{ id: 'visible', title: 'Visible', active: false, newer: false }]);
    await B.joinSession('visible');
    const s = B.view().session;
    assert.equal(s.holder, 'karl');
    assert.deepEqual(s.items.map((e) => `${e.kind}/${e.by}`), ['prompt/karl']);
    assert.equal((await git(w.world.clones[1], ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(), 'conflab/visible');
    await B.tick();
    assert.equal(B.view().session.running, false, 'not my run');
    g.open();
    await A.idle();
    await B.tick();
    assert.deepEqual(B.view().session.items.map((e) => `${e.kind}/${e.by}`), ['prompt/karl', 'reply/karl']);
    assert.equal(A.view().session.people.length, 2, 'Karl sees Tobias joined');
  } finally { await w.close(); }
});

test('a start with a prompt is a send: shown only in the new session, ticks wait for it, Stop while it is pushed ends the turn as stopped', async () => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    await A.init();
    await A.startSession('Old one');
    const times = claudeTimes(w, 0);
    hook.hold();
    const seen = [];
    A.on('change', (v) => {
      const s = v.session;
      const at = `${s?.id}:${s?.sending ? `sending:${s.sending.phase}` : s?.running ? 'running' : 'idle'}`;
      if (seen.at(-1) !== at) seen.push(at);
    });
    const starting = A.startSession('New one', 'stop me [[write s.txt 1]]');
    assert.equal(A.view().session.id, 'old-one');
    assert.equal(A.view().session.sending, null, 'not in the old session\'s chat');
    assert.equal(A.view().session.canPrompt, false, 'but nothing else is sent meanwhile');
    await until(() => hook.held() && runStarts(times).length === 1, 'Claude started while the push waits', 5000);
    const ticked = cost(() => A.tick());
    assert.equal((await ticked).git, 0, 'a tick waits for the send');
    const [held] = runStarts(times);
    await assert.rejects(A.stop({ sessionId: 'old-one', stint: 1 }), { code: 'session-changed' });
    assert.equal(A.held.stopRequested, false, 'the previous session cannot stop the new one');
    await A.stop();
    await until(() => !alive(held.pid), 'the held Claude to end', 5000);
    hook.release();
    await starting;
    await A.idle();
    assert.deepEqual(runInputs(times), [], 'given nothing');
    assert.deepEqual(kinds((await refresh(w.world.clones[0], 'new-one')).log), ['prompt/karl', 'stopped/karl']);
    assert.equal(runs(w.logs[0]).length, 0);
    assert.equal(seen.includes('new-one:sending:starting'), true, seen.join(' '));
    assert.ok(!seen.some((x) => x.startsWith('old-one:sending')), seen.join(' '));
  } finally {
    hook.release();
    await w.close();
  }
});

test('a start whose held Claude ends by itself during the push: Claude is started again once, the prompt runs once, and holding is off from then on', async () => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    await A.init();
    const times = claudeTimes(w, 0);
    w.envs[0].FAKE_CLAUDE_EXIT_ONCE = path.join(w.world.base, 'exit-once');
    hook.hold();
    const starting = A.startSession('Ended early', 'after all [[write e.txt 1]]');
    await until(() => hook.held() && runStarts(times).length === 1, 'Claude started while the push waits', 5000);
    await A.held.handle.done;
    hook.release();
    await starting;
    await A.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[0], 'ended-early')).log), ['prompt/karl', 'reply/karl']);
    assert.equal(runStarts(times).length, 2);
    assert.equal(runs(w.logs[0]).length, 1, 'the prompt reached Claude once');
    assert.equal(A.view().timings.preStarted, false);
    assert.equal(A.holding, false);
  } finally {
    hook.release();
    await w.close();
  }
});

test('close() while a start is pushed: Claude is ended having been given nothing, and the shared first prompt ends as stopped', async () => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    await A.init();
    const times = claudeTimes(w, 0);
    hook.hold();
    const starting = A.startSession('Closed early', 'stop me [[write c.txt 1]]');
    await until(() => hook.held() && runStarts(times).length === 1, 'Claude started while the push waits', 5000);
    const [held] = runStarts(times);
    A.close();
    await until(() => !alive(held.pid), 'the held Claude to end', 5000);
    hook.release();
    await starting.catch(() => {});
    await A.idle();
    assert.deepEqual(runInputs(times), []);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], 'closed-early')).log), ['prompt/karl', 'stopped/karl']);
    assert.equal(runs(w.logs[0]).length, 0);
  } finally {
    hook.release();
    await w.close();
  }
});

test('a start with a prompt that finds the remote gone says so at once, without waiting for a sign-in check still on its way, and leaves nothing', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl'], { monotonic: mono });
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    mono.advance(301000);
    w.envs[0].FAKE_CLAUDE_AUTH_SLEEP = '4000';
    await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'gone.git')]);
    await assert.rejects(A.startSession('Gone', 'hello'), { code: 'offline' });
    // The order of events: the answer came while the check was still on its way.
    assert.equal(A.signInFresh(), false, 'answered before the sign-in check ended');
    assert.deepEqual(await startLeft(root, 'gone'), leftNothing);
    assert.equal(A.view().session, null);
    // The check ends by itself; its answer is kept for the next prompt.
    await until(() => A.signInFresh(), 'the sign-in check to end', 15000);
  } finally {
    await git(w.world.clones[0], ['remote', 'set-url', 'origin', w.world.remote]);
    await w.close();
  }
});
const dataTip = async (w, id) => (await git(w.world.remote, ['rev-parse', `refs/heads/conflab-data/${id}`])).stdout.trim();

test('the budget: joining a session never seen here makes 2 network commands and at most 12 git processes; the folder is on the session branch, tracking it, in step', async (tc) => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Budget');
    await B.init();
    const c = await cost(() => B.joinSession('budget'));
    tc.diagnostic(`join: ${c.git} git processes, ${c.network} network`);
    assert.equal(c.network, 2, 'one fetch of both branches, one push');
    assert.ok(c.git <= JOIN_GIT_MAX, `${c.git} git processes`);
    assert.equal(c.claude, 0);
    const s = B.view().session;
    assert.equal(s.id, 'budget');
    assert.deepEqual(s.people.map((p) => p.id).sort(), ['karl', 'tobias']);
    assert.equal(s.step.inStep, true);
    assert.equal(await branchOf(rootB), 'conflab/budget');
    assert.match((await git(rootB, ['status', '-sb'])).stdout, /^## conflab\/budget\.\.\.origin\/conflab\/budget/);
    assert.deepEqual(await peopleOnRemote(w, 'budget'), ['karl', 'tobias']);
    assert.equal(B.view().error, null);
    await A.tick();
    assert.equal(A.view().session.people.length, 2);
  } finally { await w.close(); }
});

test('join review 1: joining while the holder\'s Claude runs: I watch the live turn, and the holder\'s turn ends and saves as if I had not come', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    await A.init();
    await A.startSession('Live join');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]] [[write joined.txt 1]]');
    await until(() => A.view().session.live?.trail?.some((i) => i.out === 'one.txt'), 'the live trail');
    assert.equal(await A.publishLive(), true);
    await B.init();
    await B.joinSession('live-join');
    await B.tick();
    assert.equal(B.view().session.watch?.by, 'karl', 'watching the live turn');
    assert.deepEqual(kinds(B.view().session.items), ['prompt/karl']);
    g.open();
    await A.idle();
    assert.equal(A.view().error, null);
    assert.equal(lastItem(A).kind, 'reply');
    assert.equal(lastItem(A).error, '');
    // The holder's save went up: the code branch has the turn's file, the data branch the reply.
    assert.equal(await exists(w.world.remote, 'conflab/live-join:joined.txt'), true);
    await B.tick();
    assert.deepEqual(kinds(B.view().session.items), ['prompt/karl', 'reply/karl']);
    assert.equal(B.view().session.watch, null);
    assert.deepEqual(await peopleOnRemote(w, 'live-join'), ['karl', 'tobias']);
    // And the holder's next turn saves too.
    await prompt(A, 'again [[write again.txt 1]]');
    assert.equal(lastItem(A).error, '');
    assert.equal(await exists(w.world.remote, 'conflab/live-join:again.txt'), true);
    assert.equal(await headSha(rootA), (await git(w.world.remote, ['rev-parse', 'conflab/live-join'])).stdout.trim());
    await B.tick();
    assert.equal(B.view().session.step.inStep, true, 'caught up with the holder');
    assert.equal(await headSha(rootB), await headSha(rootA));
    assert.equal(await branchOf(rootB), 'conflab/live-join');
  } finally { await w.close(); }
});

test('join review 2: the join push loses the race with the holder\'s save: the fetched round joins me, and the holder\'s entries are all there', async () => {
  const w = await setup();
  const realWrite = fsp.writeFile;
  try {
    const [A, B] = w.engines;
    await A.init();
    const g = gate(w, 0);
    await A.startSession('Race join', startText('race'));
    assert.equal(A.view().session.running, true);
    await B.init();
    // My people file is written after the fetch, before the push: the holder's turn ends then.
    let his = null;
    fsp.writeFile = async (file, ...rest) => {
      if (String(file).endsWith(path.join('people', 'tobias.json'))) {
        fsp.writeFile = realWrite;
        his = await cost(async () => { g.open(); await A.idle(); });
      }
      return realWrite(file, ...rest);
    };
    const c = await cost(() => B.joinSession('race-join'));
    assert.ok(his, 'the holder saved between my fetch and my push');
    const mine = { git: c.git - his.git, network: c.network - his.network };
    assert.equal(mine.network, 4, 'fetch, the lost push, the fetched round, its push');
    assert.ok(mine.git <= 22 + 2 * NAMES_GIT, `${mine.git} git processes`);
    assert.deepEqual(kinds(B.view().session.items), ['prompt/karl', 'reply/karl']);
    assert.deepEqual(await peopleOnRemote(w, 'race-join'), ['karl', 'tobias']);
    assert.equal(A.view().error, null);
    assert.equal(lastItem(A).error, '');
    await A.tick();
    assert.deepEqual(kinds(A.view().session.items), ['prompt/karl', 'reply/karl']);
    assert.equal(A.view().session.people.length, 2);
  } finally {
    fsp.writeFile = realWrite;
    await w.close();
  }
});

test('join review 3: a folder with changes of its own is refused before anything is fetched or made, with today\'s words', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Dirty join');
    await B.init();
    await fsp.writeFile(path.join(rootB, 'mine.txt'), 'mine');
    const before = await joinLeft(rootB, 'dirty-join');
    const c = await cost(() => B.joinSession('dirty-join').then(() => null, (err) => err));
    assert.equal(c.value?.code, 'dirty');
    assert.equal(c.value.message, 'You have changes of your own in this folder. Move them out of this folder, or put them away with \"git stash -u\" (\"git stash pop\" brings them back), then join again.');
    assert.equal(c.network, 0, 'nothing fetched');
    assert.ok(c.git <= 2 + NAMES_GIT, `${c.git} git processes`);
    assert.deepEqual(await joinLeft(rootB, 'dirty-join'), before);
    assert.deepEqual(await peopleOnRemote(w, 'dirty-join'), ['karl']);
    assert.equal(B.view().session, null);
  } finally { await w.close(); }
});

test('join review 4: the folder cannot be switched after the fetch: I am in the session on the remote, told so, and a second try once the cause is gone switches the folder without a push', async () => {
  const w = await setup();
  const rootB = w.world.clones[1];
  const lock = path.join(rootB, '.git', 'index.lock');
  try {
    const [A, B] = w.engines;
    await A.init();
    await A.startSession('Stuck');
    await B.init();
    // Another git program working in the folder: its index is locked.
    fs.writeFileSync(lock, '');
    const err = await B.joinSession('stuck').then(() => null, (e) => e);
    assert.equal(err?.code, 'not-switched', String(err));
    assert.match(err.message, /^You joined this session, but this folder could not be switched to conflab\/stuck: /);
    assert.match(err.message, /index\.lock/);
    assert.match(err.message, /Fix that, then join the session again\.$/);
    assert.ok(!err.message.includes(rootB), 'no path of this computer');
    assert.deepEqual(await peopleOnRemote(w, 'stuck'), ['karl', 'tobias'], 'joined on the remote');
    assert.equal(await branchOf(rootB), 'main', 'the folder stays where it was');
    assert.equal(B.view().session, null, 'not shown as in the session');
    assert.equal(B.view().error, null);

    fs.rmSync(lock);
    const tip = await dataTip(w, 'stuck');
    const c = await cost(() => B.joinSession('stuck'));
    assert.equal(c.network, 1, 'the fetch only: I was in it already');
    assert.equal(await dataTip(w, 'stuck'), tip);
    assert.equal(await branchOf(rootB), 'conflab/stuck');
    assert.equal(B.view().session.id, 'stuck');
    assert.equal(B.view().session.step.inStep, true);
  } finally {
    fs.rmSync(lock, { force: true });
    await w.close();
  }
});

test('join review 5: re-joining a session I am in, from another session and after a restart: one fetch, no push, and the folder is switched', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Back');
    await A.startSession('Elsewhere');
    await B.init();
    await B.joinSession('back');
    const old = await headSha(rootB);
    await B.joinSession('elsewhere');
    assert.equal(await branchOf(rootB), 'conflab/elsewhere');
    // Meanwhile Karl takes a turn in "back" that changes the code.
    await A.joinSession('back');
    await prompt(A, 'more [[write more.txt 1]]');
    assert.equal(lastItem(A).kind, 'reply');

    const tip = await dataTip(w, 'back');
    const again = await cost(() => B.joinSession('back'));
    assert.equal(again.network, 1, 'one fetch, no push');
    // The code check asks git what the join does not know: the folder is behind.
    assert.ok(again.git <= 11 + NAMES_GIT, `${again.git} git processes`);
    assert.equal(await dataTip(w, 'back'), tip);
    assert.equal(await branchOf(rootB), 'conflab/back');
    assert.equal(B.view().session.id, 'back');
    assert.deepEqual(kinds(B.view().session.items), ['prompt/karl', 'reply/karl'], 'what was fetched, not what was here');
    assert.equal(await headSha(rootB), old, 'my own branch, where I left it');
    assert.equal(B.view().session.step.reason, 'behind', 'and the code check says so');
    await B.tick();
    assert.equal(B.view().session.step.inStep, true);

    // A restart of Conflab here, which opens the last session; then back to the other one.
    B.close();
    await B.idle();
    const B2 = w.engine(1);
    await B2.init();
    const tip2 = await dataTip(w, 'elsewhere');
    const restarted = await cost(() => B2.joinSession('elsewhere'));
    assert.equal(restarted.network, 1, 'one fetch, no push');
    assert.equal(await dataTip(w, 'elsewhere'), tip2);
    assert.equal(await branchOf(rootB), 'conflab/elsewhere');
    assert.equal(B2.view().session.id, 'elsewhere');
    assert.deepEqual(B2.view().session.people.map((p) => p.id).sort(), ['karl', 'tobias']);

    // The private folder of "back" removed by hand: git still lists it; the join makes it again.
    await fsp.rm(await dataDir(rootB, 'back'), { recursive: true, force: true });
    const remade = await cost(() => B2.joinSession('back'));
    assert.equal(remade.network, 1);
    assert.deepEqual(kinds(B2.view().session.items), ['prompt/karl', 'reply/karl']);
    assert.equal(fs.existsSync(path.join(await dataDir(rootB, 'back'), 'session.json')), true);
  } finally { await w.close(); }
});

test('join review 6: a single-branch, shallow clone joins: the session branch comes down by its full name', async () => {
  const w = await setup(['Karl']);
  const dir = path.join(w.world.base, 'Shallow');
  let C = null;
  try {
    const [A] = w.engines;
    await A.init();
    await A.startSession('Narrow');
    await git(w.world.base, ['clone', '-q', '--no-local', '--depth', '1', '--single-branch', '-b', 'main', w.world.remote, dir]);
    await git(dir, ['config', 'user.name', 'Tobias']);
    await git(dir, ['config', 'user.email', 'tobias@example.test']);
    await git(dir, ['config', 'commit.gpgsign', 'false']);
    assert.equal((await git(dir, ['rev-parse', '--is-shallow-repository'])).stdout.trim(), 'true');
    C = new Engine({ root: dir, claudePath: FAKE, now: w.now, env: w.envs[0] });
    await C.init();
    const c = await cost(() => C.joinSession('narrow'));
    assert.equal(c.network, 2);
    assert.equal(await branchOf(dir), 'conflab/narrow');
    assert.equal(await headSha(dir), (await git(w.world.remote, ['rev-parse', 'conflab/narrow'])).stdout.trim());
    assert.deepEqual(C.view().session.people.map((p) => p.id).sort(), ['karl', 'tobias']);
    assert.equal(C.view().session.step.inStep, true);
  } finally {
    if (C) { C.close(); await C.idle().catch(() => {}); }
    await w.close();
  }
});

test('a join of a session that is not there says so as before; one whose code branch is gone fails as before, and leaves nothing here', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Half');
    await B.init();
    await assert.rejects(B.joinSession('nowhere'), { code: 'no-session', message: 'This session does not exist on the shared repository.' });
    assert.equal(fs.existsSync(await dataDir(rootB, 'nowhere')), false);

    await git(w.world.remote, ['update-ref', '-d', 'refs/heads/conflab/half']);
    const err = await B.joinSession('half').then(() => null, (e) => e);
    assert.equal(err?.code, 'git');
    assert.match(err.message, /couldn't find remote ref refs\/heads\/conflab\/half/);
    assert.equal(fs.existsSync(await dataDir(rootB, 'half')), false, 'no data worktree made');
    assert.deepEqual(await peopleOnRemote(w, 'half'), ['karl']);
    assert.equal(await branchOf(rootB), 'main');
    assert.equal(B.view().session, null);
  } finally { await w.close(); }
});

// ---- a join that failed -------------------------------------------------------------------

// Everything about `e` as somebody who is not in session `id`: the list with the session to join, and nothing open.
function notIn(e, id) {
  assert.equal(e.view().session, null, 'no session is open');
  assert.deepEqual(e.view().sessions.map((s) => [s.id, s.active]), [[id, false]], 'it is listed, to be joined');
}
// Pushes of clone `root` find nobody, while its fetches go through: the connection went in between.
const cutPushes = (w, root) => git(root, ['config', 'remote.origin.pushurl', path.join(w.world.base, 'missing.git')]);
const mendPushes = (root) => git(root, ['config', '--unset', 'remote.origin.pushurl']);

test('a join whose push fails: no look and no restart opens the session, a look costs no fetch, and joining again works', async () => {
  const w = await setup();
  const hook = dataHook(w);
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Half');
    await B.init();
    hook.refuse();
    await assert.rejects(B.joinSession('half'), { code: 'git' });
    fs.rmSync(path.join(w.world.remote, 'refuse-data'));
    for (let i = 0; i < 2; i++) {
      await B.tick();
      notIn(B, 'half');
    }
    // Looked into once: not again until something in it changes.
    const quiet = await cost(() => B.tick());
    assert.equal(quiet.network, 1, 'the list only');
    assert.ok(quiet.git <= 4, `${quiet.git} git processes`);
    await prompt(A, 'on we go [[write a.txt 1]]');
    await B.tick();
    notIn(B, 'half');

    B.close();
    await B.idle();
    const again = w.engine(1);
    await again.init();
    notIn(again, 'half');
    await again.tick();
    notIn(again, 'half');
    assert.deepEqual(await peopleOnRemote(w, 'half'), ['karl']);

    await again.joinSession('half');
    await again.tick();
    assert.equal(again.view().session.id, 'half');
    assert.equal(again.view().session.step.inStep, true);
    assert.equal(fs.existsSync(path.join(rootB, 'a.txt')), true, 'with the code that came meanwhile');
    assert.deepEqual(await peopleOnRemote(w, 'half'), ['karl', 'tobias']);
    await again.request();
  } finally { await w.close(); }
});

test('offline while joining: before the fetch nothing changes here; between the fetch and the push nobody is in the session either, until joining again', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Half');
    await B.init();
    const before = await hereLeft(rootB, 'half');
    await git(rootB, ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    await assert.rejects(B.joinSession('half'), { code: 'offline' });
    assert.deepEqual(await hereLeft(rootB, 'half'), before);
    await B.tick();
    notIn(B, 'half');
    await git(rootB, ['remote', 'set-url', 'origin', w.world.remote]);

    await cutPushes(w, rootB);
    await assert.rejects(B.joinSession('half'), { code: 'offline' });
    await B.tick();
    notIn(B, 'half');
    await mendPushes(rootB);
    await B.joinSession('half');
    assert.equal(B.view().session.people.some((p) => p.isMe), true);
  } finally { await w.close(); }
});

test('a join whose push arrived and only the answer was lost: the next look opens the session', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    await A.init();
    await A.startSession('Half');
    await B.init();
    await cutPushes(w, rootB);
    await assert.rejects(B.joinSession('half'), { code: 'offline' });
    await B.tick();
    notIn(B, 'half');
    // What that push would have brought.
    await update(rootA, 'half', (s) => rules.join(s, B.me, w.now()), { author: B.me });
    await mendPushes(rootB);
    await B.tick();
    assert.equal(B.view().session?.id, 'half');
    assert.equal(B.view().session.people.some((p) => p.isMe), true);
    assert.equal(B.view().session.step.inStep, true);
  } finally { await w.close(); }
});

test('a failed join from another session: that one stays open, and joining either works', async () => {
  const w = await setup();
  const hook = dataHook(w);
  try {
    const [A, B] = w.engines;
    await A.init();
    await A.startSession('One');
    await A.startSession('Two');
    await B.init();
    await B.joinSession('one');
    hook.refuse();
    await assert.rejects(B.joinSession('two'), { code: 'git' });
    fs.rmSync(path.join(w.world.remote, 'refuse-data'));
    await B.tick();
    assert.equal(B.view().session.id, 'one');
    await B.joinSession('one');
    assert.equal(B.view().session.step.inStep, true);
    await B.joinSession('two');
    assert.equal(B.view().session.id, 'two');
    assert.equal(B.view().session.step.inStep, true);
  } finally { await w.close(); }
});

test('a join refused because the name is taken opens nothing; who was in the session under another spelling still finds it open after a restart', async () => {
  const w = await setup(['Karl', 'Other']);
  try {
    const [A] = w.engines;
    await A.init();
    await A.startSession('Half');
    const B = w.engine(1, { nameOverride: 'KARL' });
    await B.init();
    await assert.rejects(B.joinSession('half'), { code: 'same-name' });
    await B.tick();
    notIn(B, 'half');
    A.close();
    await A.idle();
    const again = w.engine(0, { nameOverride: 'KARL' });
    await again.init();
    assert.equal(again.view().session?.id, 'half');
  } finally { await w.close(); }
});

test('a start whose push fails opens nothing, then or after a restart, and the same name can be started again', async () => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    hook.refuse();
    await assert.rejects(A.startSession('Half'));
    await A.tick();
    assert.equal(A.view().session, null);
    assert.deepEqual(A.view().sessions, []);
    assert.deepEqual(await startLeft(root, 'half'), leftNothing);
    A.close();
    await A.idle();
    const again = w.engine(0);
    await again.init();
    assert.equal(again.view().session, null);
    fs.rmSync(path.join(w.world.remote, 'refuse-data'));
    await again.startSession('Half');
    assert.equal(again.view().session.id, 'half');
  } finally { await w.close(); }
});

// ---- a session made by a newer Conflab ---------------------------------------------------

// Gives session `id`'s session.json on the remote another `version` (undefined: none at all).
async function setVersion(w, id, version) {
  const remote = w.world.remote;
  const ref = `refs/heads/conflab-data/${id}`;
  const session = JSON.parse((await git(remote, ['show', `${ref}:session.json`])).stdout);
  const blob = (await git(remote, ['hash-object', '-w', '--stdin'], { input: `${JSON.stringify({ ...session, version }, null, 2)}\n` })).stdout.trim();
  const entries = (await git(remote, ['ls-tree', ref])).stdout.split('\n').filter(Boolean)
    .map((l) => (l.endsWith('\tsession.json') ? `100644 blob ${blob}\tsession.json` : l));
  const tree = (await git(remote, ['mktree'], { input: `${entries.join('\n')}\n` })).stdout.trim();
  const who = { GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.test', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.test' };
  const sha = (await git(remote, ['commit-tree', tree, '-p', ref, '-m', 'version'], { env: who })).stdout.trim();
  await git(remote, ['update-ref', ref, sha]);
}
const NEWER = { code: 'newer-conflab', message: NEWER_CONFLAB };

test('a listed session of a newer Conflab: marked in the list, and a join is refused before any git command; other sessions work', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Newer');
    await A.startSession('Usual');
    await setVersion(w, 'newer', SESSION_VERSION + 1);
    await B.init();
    assert.deepEqual(B.view().sessions, [
      { id: 'newer', title: 'Newer', active: false, newer: true },
      { id: 'usual', title: 'Usual', active: false, newer: false },
    ]);
    assert.equal(B.view().error, null, 'only a session in the list');
    const [here, there] = [await hereLeft(rootB, 'newer'), await remoteRefs(w)];
    const c = await cost(() => assert.rejects(B.joinSession('newer'), NEWER));
    assert.deepEqual([c.git, c.network], [0, 0]);
    assert.deepEqual(await hereLeft(rootB, 'newer'), here);
    assert.equal(await remoteRefs(w), there);
    assert.equal(B.view().session, null);

    await B.joinSession('usual');
    assert.equal(B.view().session.id, 'usual');
    // Refused from inside another session: that one stays open.
    await assert.rejects(B.joinSession('newer'), NEWER);
    assert.equal(B.view().session.id, 'usual');
    assert.equal(await branchOf(rootB), 'conflab/usual');
  } finally { await w.close(); }
});

test('a session of a newer Conflab not in the list yet: read after the fetch, refused before the folder is switched or anything is written', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await B.init();
    await A.startSession('Unlisted');
    await setVersion(w, 'unlisted', SESSION_VERSION + 1);
    const [here, there] = [await hereLeft(rootB, 'unlisted'), await remoteRefs(w)];
    const c = await cost(() => assert.rejects(B.joinSession('unlisted'), NEWER));
    assert.equal(c.network, 1, 'the fetch only');
    const left = await hereLeft(rootB, 'unlisted');
    // The fetch brought the remote's branches into refs/remotes/origin/: nothing else moved.
    const own = (refs) => refs.split('\n').filter((l) => !/ refs\/remotes\/origin\/conflab(-data)?\/unlisted$/.test(l)).join('\n');
    assert.deepEqual({ ...left, refs: own(left.refs) }, here);
    assert.equal(await remoteRefs(w), there);
    assert.equal(B.view().session, null);
    // Known from now on.
    assert.equal((await cost(() => assert.rejects(B.joinSession('unlisted'), NEWER))).git, 0);
    await B.tick();
    assert.deepEqual(B.view().sessions, [{ id: 'unlisted', title: 'Unlisted', active: false, newer: true }]);
    await B.startSession('Mine');
    assert.equal(B.view().session.id, 'mine');
  } finally { await w.close(); }
});

test('a listed session that a newer Conflab has changed since: its number is read as fetched, before the folder is switched or anything is written', async (tc) => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Raised');
    await B.init();
    assert.equal(B.view().sessions[0].newer, false);
    await setVersion(w, 'raised', SESSION_VERSION + 1);
    const [here, there] = [await hereLeft(rootB, 'raised'), await remoteRefs(w)];
    const c = await cost(() => assert.rejects(B.joinSession('raised'), NEWER));
    tc.diagnostic(`refused join: ${c.git} git processes`);
    assert.equal(c.network, 1, 'the fetch only');
    const left = await hereLeft(rootB, 'raised');
    const own = (refs) => refs.split('\n').filter((l) => !/ refs\/remotes\/origin\/conflab(-data)?\/raised$/.test(l)).join('\n');
    assert.deepEqual({ ...left, refs: own(left.refs) }, { ...here, refs: own(here.refs) });
    assert.equal(await remoteRefs(w), there);
    assert.equal(B.view().sessions[0].newer, true);
  } finally { await w.close(); }
});

test('Conflab opens in a folder on the branch of a newer session: no session, the message, nothing touched, and the others can be joined', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Ahead');
    await A.startSession('Usual');
    await setVersion(w, 'ahead', SESSION_VERSION + 1);
    await git(rootB, ['fetch', '-q', 'origin']);
    await git(rootB, ['checkout', '-q', 'conflab/ahead']);
    const [here, there] = [await hereLeft(rootB, 'ahead'), await remoteRefs(w)];
    const shown = async () => {
      assert.equal(B.view().session, null);
      assert.equal(B.view().error, NEWER_CONFLAB);
      assert.equal(B.view().offline, false);
      assert.deepEqual(await hereLeft(rootB, 'ahead'), here);
      assert.equal(await remoteRefs(w), there);
    };
    await B.init();
    await shown();
    await B.tick();
    await shown();

    await B.joinSession('usual');
    assert.equal(B.view().session.id, 'usual');
    assert.equal(B.view().error, null);
  } finally { await w.close(); }
});

test('the titles could not be read at start-up: the number is read before the folder\'s session is opened', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await A.init();
    await A.startSession('Ahead');
    await setVersion(w, 'ahead', SESSION_VERSION + 1);
    await git(rootB, ['fetch', '-q', 'origin']);
    await git(rootB, ['checkout', '-q', 'conflab/ahead']);
    const here = await hereLeft(rootB, 'ahead');
    const list = B.listSessions.bind(B);
    B.listSessions = async () => {
      const ids = await list();
      B.titles.clear();
      B.versions.clear();
      return ids;
    };
    await B.init();
    assert.equal(B.view().session, null);
    assert.equal(B.view().error, NEWER_CONFLAB);
    assert.deepEqual(await hereLeft(rootB, 'ahead'), here);
  } finally { await w.close(); }
});

test('sessions with an equal, missing, text or negative number are listed, joined and opened again as before', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await A.init();
    await B.init();
    const versions = { equal: SESSION_VERSION, missing: undefined, text: '2', negative: -5 };
    for (const [id, version] of Object.entries(versions)) {
      await A.startSession(id);
      await setVersion(w, id, version);
      await B.joinSession(id);
      assert.equal(B.view().session.id, id);
      assert.equal(B.view().sessions.find((s) => s.id === id).newer, false);
      const again = w.engine(1);
      await again.init();
      assert.equal(again.view().session?.id, id);
      assert.equal(again.view().error, null);
      again.close();
      const session = JSON.parse((await git(w.world.remote, ['show', `refs/heads/conflab-data/${id}:session.json`])).stdout);
      assert.equal(session.version, version, 'its number stays as it is');
    }
  } finally { await w.close(); }
});
