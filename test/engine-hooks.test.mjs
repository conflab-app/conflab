// The engine: starts and joins with hooks, timeouts and refusals in the way, and Claude started early.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git, headSha } from '../src/git.mjs';
import { dataDir, refresh, startsUnfetched } from '../src/store.mjs';
import { ConflabError } from '../src/errors.mjs';
import {
  monotonicClock, cost, setup, until, gate, gitTrace, prompt, kinds, START_GIT_MAX, claudeTimes,
  runStarts, runInputs, alive, dataHook, startLeft, leftNothing, remoteSession, startText, joinLeft,
  peopleOnRemote, branchOf,
} from './helpers/engine.mjs';

// ---- fix round 1 (review 1 of the fast start) ---------------------------------------------

// A pre-push hook in the folder `where` that writes each run's first argument and the remote
// ref of each line of its input to a file; `refuse`: it refuses the push. -> () => the runs,
// each { remote, refs }.
function prePushHook(w, where, { refuse = false, name = 'pre-push' } = {}) {
  const record = path.join(w.world.base, `${name}-${path.basename(path.dirname(where))}-${path.basename(where)}.log`);
  fs.mkdirSync(where, { recursive: true });
  const file = record.split(path.sep).join('/');
  fs.writeFileSync(path.join(where, 'pre-push'), `#!/bin/sh
echo "run $1" >> "${file}"
while read local_ref local_sha remote_ref remote_sha; do echo "ref $remote_ref" >> "${file}"; done
${refuse ? 'echo "no pushing today" >&2\nexit 1' : 'exit 0'}
`, { mode: 0o755 });
  return () => {
    const runs = [];
    for (const line of (fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : '').split('\n').filter(Boolean)) {
      if (line.startsWith('run ')) runs.push({ remote: line.slice(4), refs: [] });
      else runs.at(-1).refs.push(line.slice(4));
    }
    return runs;
  };
}

// A hook `name` on the remote that, while the file `hang` is in the remote's folder, waits for
// `release` (at most a minute), then exits with `exit`; it writes `<name>-done` as it ends.
function hangingHook(w, name, exit = 0) {
  const at = (f) => path.join(w.world.remote, f);
  fs.writeFileSync(at(path.join('hooks', name)), `#!/bin/sh
cat > /dev/null
if [ -f hang ]; then
  i=0
  while [ ! -f release ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
  : > ${name}-done
  exit ${exit}
fi
exit 0
`, { mode: 0o755 });
  return {
    hang: () => fs.writeFileSync(at('hang'), ''),
    async release() {
      const hung = fs.existsSync(at('hang'));
      fs.writeFileSync(at('release'), '');
      if (hung) await until(() => fs.existsSync(at(`${name}-done`)), `the ${name} hook to end`, 70000).catch(() => {});
      fs.rmSync(at('hang'), { force: true });
    },
  };
}

// Clone `root` asks the remote (ls-remote, fetch) through a program that waits while `hold()` is
// in force, at most a minute (remote.origin.uploadpack). `asked()`: one has waited.
function slowUploadPack(w, root) {
  const flag = path.join(w.world.base, `hold-upload-${path.basename(root)}`);
  const seen = path.join(w.world.base, `held-upload-${path.basename(root)}`);
  const script = path.join(w.world.base, `upload-pack-${path.basename(root)}.sh`);
  const f = flag.split(path.sep).join('/');
  const s = seen.split(path.sep).join('/');
  fs.writeFileSync(script, `#!/bin/sh
if [ -f "${f}" ]; then : > "${s}"; fi
i=0
while [ -f "${f}" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
exec git-upload-pack "$@"
`, { mode: 0o755 });
  return {
    // git runs it with the shell: the path (with a space in it) is quoted.
    install: () => git(root, ['config', 'remote.origin.uploadpack', `'${script.split(path.sep).join('/')}'`]),
    // asked() is false again until the next ask.
    hold: () => {
      fs.rmSync(seen, { force: true });
      fs.writeFileSync(flag, '');
    },
    asked: () => fs.existsSync(seen),
    release: () => fs.rmSync(flag, { force: true }),
  };
}

test('fix I1: a start under the name of the session I am in answers session-exists and leaves that session here as it was: its folder, data branch, snapshot and my place in it; also from another open session', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    await A.startSession('Mine');
    await prompt(A, 'one [[write one.txt 1]]');
    const dir = await dataDir(root, 'mine');
    const state = async () => ({
      tip: (await git(root, ['rev-parse', 'refs/heads/conflab-data/mine'])).stdout.trim(),
      log: fs.readdirSync(path.join(dir, 'log')).sort(),
      link: fs.readFileSync(path.join(dir, '.git'), 'utf8'),
      people: fs.readdirSync(path.join(dir, 'people')).sort(),
    });
    const before = await state();
    assert.equal(before.log.length, 2);
    assert.equal(await startsUnfetched(root, 'mine'), true);
    const items = kinds(A.view().session.items);

    let err = null;
    const lines = await gitTrace(w.world.base, async () => { err = await A.startSession('Mine').then(() => null, (e) => e); });
    assert.equal(err?.code, 'session-exists', String(err));
    assert.deepEqual(lines.filter((l) => / built-in: git (worktree|branch|update-ref|reset|clean|add|commit|checkout|push)\b/.test(l)), [], 'no git process changed anything');
    assert.deepEqual(await state(), before);
    assert.equal(await startsUnfetched(root, 'mine'), true, 'still known to be in step with the remote');
    assert.equal(A.view().session.id, 'mine');
    assert.deepEqual(kinds(A.view().session.items), items);
    assert.equal(await branchOf(root), 'conflab/mine');

    // From another open session, with a prompt.
    await A.startSession('Other');
    const err2 = await A.startSession('Mine', 'hello').then(() => null, (e) => e);
    assert.equal(err2?.code, 'session-exists', String(err2));
    assert.deepEqual(await state(), before);
    assert.equal(A.view().session.id, 'other');
    assert.equal(await branchOf(root), 'conflab/other');
    await A.joinSession('mine');
    assert.deepEqual(kinds(A.view().session.items), items);
  } finally { await w.close(); }
});

test('fix I1: a data folder of the name with no local data branch beside it is left alone too while the name is taken', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    await A.startSession('Mine');
    const dir = await dataDir(root, 'mine');
    // The branch gone (by hand, or a broken clone): only the folder is left.
    await git(root, ['update-ref', '-d', 'refs/heads/conflab-data/mine']);
    const files = fs.readdirSync(dir).sort();
    await assert.rejects(A.startSession('Mine'), { code: 'session-exists' });
    assert.deepEqual(fs.readdirSync(dir).sort(), files);
    assert.equal(fs.existsSync(path.join(dir, '.git')), true);
  } finally { await w.close(); }
});

test('fix I2: a clone with a pre-push hook (where core.hooksPath says) starts as 0.2.0 did: the hook runs once, for the code branch only, then the data branch is pushed on its own', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    const mine = path.join(w.world.base, 'my-hooks');
    await git(root, ['config', 'core.hooksPath', mine]);
    // Only there: none in .git/hooks.
    const runs = prePushHook(w, mine);
    // The turn's end pushes the code branch too (with the hook, as always): held until it is read.
    const g = gate(w, 0);
    const c = await cost(() => A.startSession('Hooked', startText('hello')));
    assert.equal(c.value.session.id, 'hooked');
    assert.deepEqual(runs(), [{ remote: 'origin', refs: ['refs/heads/conflab/hooked'] }]);
    g.open();
    await A.idle();
    assert.equal(c.claude, 1);
    assert.equal(c.network, 3, 'the look, the code branch with the hook, the data branch');
    assert.equal(c.git, START_GIT_MAX + 2, 'one more push, and local.json saved after the hand-over');
    const t = A.view().timings;
    assert.equal(t.networkCommands, 3);
    assert.equal(t.gitProcesses, START_GIT_MAX + 1);
    assert.equal(t.preStarted, true);
    assert.deepEqual(kinds((await refresh(root, 'hooked')).log), ['prompt/karl', 'reply/karl']);
    assert.match((await git(root, ['status', '-sb'])).stdout, /^## conflab\/hooked\.\.\.origin\/conflab\/hooked\n/);
    assert.deepEqual(Object.keys(await remoteSession(w, 'hooked')).sort(), ['refs/heads/conflab-data/hooked', 'refs/heads/conflab/hooked']);
  } finally { await w.close(); }
});

test('fix I2: a pre-push hook that refuses: the start fails with the hook\'s words, nothing of it is left here or on the remote, Claude is given nothing; a second try works', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    const times = claudeTimes(w, 0);
    const hooks = path.join(root, '.git', 'hooks');
    const runs = prePushHook(w, hooks, { refuse: true });
    const err = await A.startSession('No push', 'hello').then(() => null, (e) => e);
    assert.equal(err?.code, 'git', String(err));
    assert.match(err.message, /no pushing today/);
    assert.equal(runs().length, 1);
    assert.deepEqual(await remoteSession(w, 'no-push'), {});
    assert.deepEqual(await startLeft(root, 'no-push'), leftNothing);
    assert.equal(A.view().session, null);
    for (const r of runStarts(times)) await until(() => !alive(r.pid), 'the held Claude to end');
    assert.deepEqual(runInputs(times), []);
    fs.rmSync(path.join(hooks, 'pre-push'));
    await A.startSession('No push', 'again');
    await A.idle();
    assert.deepEqual(kinds((await refresh(root, 'no-push')).log), ['prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});

test('fix M1: a join\'s private worktree writes no git config: with the config locked the join still lands, only the folder\'s switch fails, and a second join switches it', async () => {
  const w = await setup();
  const rootB = w.world.clones[1];
  const lock = path.join(rootB, '.git', 'config.lock');
  try {
    const [A, B] = w.engines;
    await A.init();
    await A.startSession('Locked');
    await B.init();
    fs.writeFileSync(lock, '');
    const err = await B.joinSession('locked').then(() => null, (e) => e);
    assert.equal(err?.code, 'not-switched', String(err));
    assert.deepEqual(await peopleOnRemote(w, 'locked'), ['karl', 'tobias']);
    fs.rmSync(lock);
    assert.equal((await git(rootB, ['config', '--get-regexp', '^branch\\.conflab-data/'], { allowFail: true })).stdout, '', 'the data branch has no upstream');
    await B.joinSession('locked');
    assert.equal(await branchOf(rootB), 'conflab/locked');
  } finally {
    fs.rmSync(lock, { force: true });
    await w.close();
  }
});

test('fix M2: a start whose push times out but landed carries on as started: the session, the folder on its branch tracking it, and the first prompt run', async () => {
  const w = await setup(['Karl'], { engine: { longGitMs: 1500 } });
  const hook = hangingHook(w, 'post-receive');
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    hook.hang();
    const c = await cost(() => A.startSession('Slow', 'hello'));
    await hook.release();
    assert.equal(c.value.session.id, 'slow');
    assert.equal(c.value.firstPrompt, undefined);
    assert.equal(c.network, 3, 'the look, the push that timed out, one look at what it left');
    await A.idle();
    assert.deepEqual(kinds((await refresh(root, 'slow')).log), ['prompt/karl', 'reply/karl']);
    assert.equal(await branchOf(root), 'conflab/slow');
    assert.match((await git(root, ['status', '-sb'])).stdout, /^## conflab\/slow\.\.\.origin\/conflab\/slow\n/);
  } finally {
    await hook.release();
    await w.close();
  }
});

test('fix M2: a start whose push times out and did not land is rolled back and says it timed out; a second try works', async () => {
  const w = await setup(['Karl'], { engine: { longGitMs: 1500 } });
  const hook = hangingHook(w, 'pre-receive', 1);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    const times = claudeTimes(w, 0);
    hook.hang();
    const err = await A.startSession('Stuck push', 'hello').then(() => null, (e) => e);
    assert.equal(err?.code, 'timeout', String(err));
    assert.equal(err.message, 'GitHub took too long to answer, so Conflab stopped waiting. The session may still have reached GitHub: if it shows in the list, join it. If not, start it again.');
    assert.deepEqual(await startLeft(root, 'stuck-push'), leftNothing);
    assert.equal(A.view().session, null);
    for (const r of runStarts(times)) await until(() => !alive(r.pid), 'the held Claude to end');
    assert.deepEqual(runInputs(times), []);
    await hook.release();
    assert.deepEqual(await remoteSession(w, 'stuck-push'), {});
    await A.startSession('Stuck push', 'again');
    await A.idle();
    assert.deepEqual(kinds((await refresh(root, 'stuck-push')).log), ['prompt/karl', 'reply/karl']);
  } finally {
    await hook.release();
    await w.close();
  }
});

test('fix M2: a join whose fetch times out says it timed out and leaves nothing; a second try works', async () => {
  const w = await setup(['Karl', 'Tobias'], { engine: { longGitMs: 1500 } });
  const rootB = w.world.clones[1];
  const slow = slowUploadPack(w, rootB);
  try {
    const [A, B] = w.engines;
    await A.init();
    await A.startSession('Slow join');
    await B.init();
    await slow.install();
    slow.hold();
    const err = await B.joinSession('slow-join').then(() => null, (e) => e);
    assert.equal(err?.code, 'timeout', String(err));
    assert.equal(err.message, 'GitHub took too long to answer, so Conflab stopped waiting. Check the internet connection, then try again.');
    assert.deepEqual(await joinLeft(rootB, 'slow-join'), (await joinLeft(rootB, 'never-there')));
    assert.equal(await branchOf(rootB), 'main');
    assert.deepEqual(await peopleOnRemote(w, 'slow-join'), ['karl']);
    slow.release();
    await B.joinSession('slow-join');
    assert.equal(await branchOf(rootB), 'conflab/slow-join');
  } finally {
    slow.release();
    await w.close();
  }
});

test('fix M4: a name the look finds taken is answered at once, without waiting for a sign-in check still on its way', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl', 'Tobias'], { monotonic: mono });
  try {
    const [A, B] = w.engines;
    const [root] = w.world.clones;
    await B.init();
    await B.startSession('Taken here');
    await A.init();
    mono.advance(301000);
    w.envs[0].FAKE_CLAUDE_AUTH_SLEEP = '4000';
    await assert.rejects(A.startSession('Taken here', 'hello'), { code: 'session-exists' });
    assert.equal(A.signInFresh(), false, 'answered before the sign-in check ended');
    assert.deepEqual(await startLeft(root, 'taken-here'), leftNothing);
    await until(() => A.signInFresh(), 'the sign-in check to end', 15000);
  } finally { await w.close(); }
});

test('fix M5: a clean-up that fails after the look found the name taken never replaces session-exists', async () => {
  const w = await setup(['Karl', 'Tobias']);
  const realRm = fsp.rm;
  try {
    const [A, B] = w.engines;
    await B.init();
    await B.startSession('Held open');
    await A.init();
    const tail = path.join('conflab', 'data', 'held-open');
    let refused = 0;
    fsp.rm = async (p, ...rest) => {
      if (String(p).endsWith(tail)) {
        refused += 1;
        throw Object.assign(new Error('EBUSY: resource busy or locked (the test)'), { code: 'EBUSY' });
      }
      return realRm(p, ...rest);
    };
    await assert.rejects(A.startSession('Held open'), { code: 'session-exists' });
    assert.ok(refused > 0, 'the clean-up was tried');
  } finally {
    fsp.rm = realRm;
    await w.close();
  }
});

// ---- the held Claude started earlier (after fix round 1) ------------------------------------

test('early start: with nothing of the name here and the sign-in fresh, Claude is started on the session\'s branch before the look has answered, and given nothing until the push has succeeded', async () => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  const [root] = w.world.clones;
  const slow = slowUploadPack(w, root);
  try {
    const [A] = w.engines;
    await A.init();
    assert.equal(A.signInFresh(), true);
    const times = claudeTimes(w, 0);
    // The folder's switch ends half a second after the branch is changed (the person's own
    // post-checkout hook): Claude must be started after it has ended.
    const switched = path.join(w.world.base, 'switched');
    fs.writeFileSync(path.join(root, '.git', 'hooks', 'post-checkout'),
      `#!/bin/sh\nsleep 0.5\n: > "${switched.split(path.sep).join('/')}"\n`, { mode: 0o755 });
    await slow.install();
    slow.hold();
    hook.hold();
    let settled = false;
    const started = A.startSession('Early', 'hello').finally(() => { settled = true; });
    await until(() => runStarts(times).length === 1, 'Claude to be started');
    await until(() => fs.existsSync(switched), 'the switch to end');
    assert.ok(runStarts(times)[0].at >= Math.floor(fs.statSync(switched).mtimeMs), 'Claude started after the switch');
    // Started while the look still waits for the remote (held from before the start, so it cannot
    // have answered), with the folder already on the session's branch (the HEAD Claude found as
    // it started).
    await until(() => slow.asked(), 'the look to wait at the remote');
    assert.equal(settled, false);
    assert.equal(runStarts(times)[0].head, 'ref: refs/heads/conflab/early');
    assert.deepEqual(await remoteSession(w, 'early'), {});
    slow.release();
    await until(() => hook.held(), 'the push to reach the remote');
    // The push is under way: still nothing given.
    assert.deepEqual(runInputs(times), []);
    assert.equal(settled, false);
    hook.release();
    const view = await started;
    assert.equal(view.session.id, 'early');
    await A.idle();
    const inputs = runInputs(times);
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].pid, runStarts(times)[0].pid, 'the Claude started early ran the prompt');
    assert.ok(inputs[0].at >= runStarts(times)[0].at);
    const t = A.view().timings;
    assert.equal(t.preStarted, true);
    assert.equal(t.claudeStarts, 1);
    // The git processes are counted by the budget test: here the held look leaves time for the
    // background checks.
    assert.equal(t.networkCommands, 2);
    assert.deepEqual(kinds((await refresh(root, 'early')).log), ['prompt/karl', 'reply/karl']);
  } finally {
    slow.release();
    hook.release();
    await w.close();
  }
});

test('early start: a name the look finds taken ends the early Claude given nothing, puts the folder back on its branch, and leaves nothing running', async () => {
  const w = await setup(['Karl', 'Tobias']);
  const [root] = w.world.clones;
  const slow = slowUploadPack(w, root);
  try {
    const [A, B] = w.engines;
    await B.init();
    await B.startSession('Taken early');
    await A.init();
    const times = claudeTimes(w, 0);
    await slow.install();
    slow.hold();
    const started = A.startSession('Taken early', 'hello').then(() => null, (e) => e);
    await until(() => runStarts(times).length === 1, 'Claude to be started');
    assert.equal(await branchOf(root), 'conflab/taken-early');
    slow.release();
    const err = await started;
    assert.equal(err?.code, 'session-exists', String(err));
    assert.deepEqual(await startLeft(root, 'taken-early'), leftNothing);
    assert.equal(A.view().session, null);
    await until(() => !alive(runStarts(times)[0].pid), 'the early Claude to end');
    assert.deepEqual(runInputs(times), []);
    await A.idle();
    assert.equal(A.held, null);
  } finally {
    slow.release();
    await w.close();
  }
});

test('early start: with a leftover of the name here, Claude is started only after the look has answered (the order of before)', async () => {
  const w = await setup(['Karl']);
  const [root] = w.world.clones;
  const slow = slowUploadPack(w, root);
  try {
    const [A] = w.engines;
    await A.init();
    // A data branch left by a start that failed.
    await git(root, ['branch', 'conflab-data/left', 'HEAD']);
    const times = claudeTimes(w, 0);
    await slow.install();
    slow.hold();
    const started = A.startSession('Left', 'hello');
    await until(() => slow.asked(), 'the look to ask the remote');
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(runStarts(times), [], 'no Claude while the look has not answered');
    assert.equal(await branchOf(root), 'main');
    assert.equal((await git(root, ['rev-parse', 'refs/heads/conflab-data/left'])).stdout.trim(), await headSha(root), 'the leftover untouched so far');
    slow.release();
    await started;
    await A.idle();
    assert.deepEqual(kinds((await refresh(root, 'left')).log), ['prompt/karl', 'reply/karl']);

    // A code branch of the name left at HEAD by an earlier try: the same.
    await git(root, ['checkout', '-q', 'main']);
    await git(root, ['branch', 'conflab/kept', 'HEAD']);
    const before = runStarts(times).length;
    slow.hold();
    const again = A.startSession('Kept', 'hello');
    await until(() => slow.asked(), 'the look to ask the remote');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(runStarts(times).length, before, 'no Claude while the look has not answered');
    assert.equal(await branchOf(root), 'main');
    slow.release();
    await again;
    await A.idle();
    assert.equal(await branchOf(root), 'conflab/kept');
    assert.deepEqual(kinds((await refresh(root, 'kept')).log), ['prompt/karl', 'reply/karl']);
  } finally {
    slow.release();
    await w.close();
  }
});

test('early start: no Claude is started before the sign-in check has passed: a check that fails starts the session without the prompt, and no Claude at all', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl'], { monotonic: mono });
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    mono.advance(301000);
    w.envs[0].FAKE_CLAUDE_AUTH = '{"authMethod":"api_key"}';
    w.envs[0].FAKE_CLAUDE_AUTH_SLEEP = '500';
    const times = claudeTimes(w, 0);
    const view = await A.startSession('Not signed', 'hello');
    assert.equal(view.session.id, 'not-signed');
    assert.equal(view.firstPrompt?.code, 'claude-sign-in');
    await A.idle();
    assert.deepEqual(runStarts(times), []);
    assert.deepEqual(kinds((await refresh(root, 'not-signed')).log), []);
    assert.equal(await branchOf(root), 'conflab/not-signed');
  } finally { await w.close(); }
});

// ---- fix round 2 (review 2 of the fast start) ---------------------------------------------

// A post-checkout hook in clone `root` that runs `body` (sh) whenever a checkout leaves the folder
// on `branch`.
function onCheckoutTo(root, branch, body) {
  fs.writeFileSync(path.join(root, '.git', 'hooks', 'post-checkout'), `#!/bin/sh
if [ "$(git symbolic-ref -q --short HEAD)" = "${branch}" ]; then
${body}
fi
exit 0
`, { mode: 0o755 });
}

// A start with a prompt by Karl under a name Tobias has, with Claude started early: the look is
// held until `whileStarted()` (after Claude's start) has run. -> the error it ends with.
async function refusedEarlyStart(w, title, whileStarted = async () => {}) {
  const [A, B] = w.engines;
  const [root] = w.world.clones;
  await B.init();
  await B.startSession(title);
  await A.init();
  const times = claudeTimes(w, 0);
  const slow = slowUploadPack(w, root);
  await slow.install();
  slow.hold();
  try {
    const started = A.startSession(title, 'hello', { share: await headSha(root) }).then(() => null, (e) => e);
    await until(() => runStarts(times).length === 1, 'Claude to be started');
    await whileStarted();
    slow.release();
    return { err: await started, times };
  } finally {
    slow.release();
  }
}

test('fix N1: a switch back that fails once is tried again: the folder is back and the answer says nothing more', async () => {
  const w = await setup(['Karl', 'Tobias']);
  try {
    const [root] = w.world.clones;
    // The first checkout back to main fails (its post-checkout hook's exit is the checkout's).
    const once = path.join(w.world.base, 'failed-once').split(path.sep).join('/');
    onCheckoutTo(root, 'main', `if [ ! -f "${once}" ]; then : > "${once}"; exit 1; fi`);
    let result = null;
    const lines = await gitTrace(w.world.base, async () => { result = await refusedEarlyStart(w, 'Back once'); });
    assert.equal(result.err?.code, 'session-exists', String(result.err));
    assert.doesNotMatch(result.err.message, /still on/);
    assert.equal(lines.filter((l) => / built-in: git checkout --no-overwrite-ignore main\b/.test(l)).length, 2, 'tried twice');
    assert.deepEqual(await startLeft(root, 'back-once'), leftNothing);
  } finally { await w.close(); }
});

test('fix N1: a switch back that fails twice keeps the answer\'s code and says where the folder is and how to put it back', async () => {
  const w = await setup(['Karl', 'Tobias']);
  const [root] = w.world.clones;
  const lock = path.join(root, '.git', 'index.lock');
  try {
    // Another program holds the folder's index from just after the early switch.
    const { err } = await refusedEarlyStart(w, 'Back never', async () => fs.writeFileSync(lock, ''));
    assert.equal(err?.code, 'session-exists', String(err));
    assert.match(err.message, /^The name conflab\/back-never is taken on GitHub already\. Pick another name for the session\. /);
    assert.ok(err.message.endsWith(' This folder is still on conflab/back-never: switch it back to main with "git checkout main --".'), err.message);
    assert.equal(await branchOf(root), 'conflab/back-never');
    fs.rmSync(lock);
    await git(root, ['checkout', '-q', 'main']);
  } finally {
    fs.rmSync(lock, { force: true });
    await w.close();
  }
});

test('fix N4: an early Claude is waited for until it has ended before the folder is switched back', async () => {
  // It ignores being stopped and its empty input: it ends only when it is killed, 5 s on.
  const w = await setup(['Karl', 'Tobias'], { env: { FAKE_CLAUDE_STUBBORN: '1' } });
  try {
    const [root] = w.world.clones;
    const back = path.join(w.world.base, 'back');
    onCheckoutTo(root, 'main', `: > "${back.split(path.sep).join('/')}"`);
    const { err, times } = await refusedEarlyStart(w, 'Slow to end');
    assert.equal(err?.code, 'session-exists', String(err));
    const run = runStarts(times)[0];
    assert.equal(alive(run.pid), false, 'ended before the answer');
    // Windows ends a program outright (taskkill /F): it cannot note that it was told, and nothing takes 5 s.
    if (process.platform === 'win32') assert.ok(fs.existsSync(back), 'switched back');
    else {
      const told = times().find((t) => !t.auth && t.event === 'term');
      assert.ok(told, 'the early Claude was told to stop');
      assert.ok(fs.statSync(back).mtimeMs - told.at >= 4000, 'switched back only once it was killed, not when it was told to stop');
    }
    assert.deepEqual(await startLeft(root, 'slow-to-end'), leftNothing);
  } finally { await w.close(); }
});

test('fix N1: a switch back whose checkout reports a failure after it moved the folder (a failing post-checkout hook) is found back by asking git: nothing more is said', async () => {
  const w = await setup(['Karl', 'Tobias']);
  try {
    const [root] = w.world.clones;
    onCheckoutTo(root, 'main', 'exit 1');
    const { err } = await refusedEarlyStart(w, 'Back anyway');
    assert.equal(err?.code, 'session-exists', String(err));
    assert.doesNotMatch(err.message, /still on/);
    assert.deepEqual(await startLeft(root, 'back-anyway'), leftNothing);
  } finally { await w.close(); }
});

test('fix N2: "shared in" is the start\'s push only: a slow look counts in the checks, not in shareMs', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl'], { monotonic: mono });
  const [root] = w.world.clones;
  const slow = slowUploadPack(w, root);
  try {
    const [A] = w.engines;
    await A.init();
    const times = claudeTimes(w, 0);
    await slow.install();
    slow.hold();
    const started = A.startSession('Timed', 'hello');
    // Claude started early, the look waiting at the remote: ten seconds pass.
    await until(() => runStarts(times).length === 1 && slow.asked(), 'Claude to start and the look to wait');
    mono.advance(10000);
    slow.release();
    await started;
    await until(() => A.view().timings?.sendToFirstLineMs != null, 'Claude\'s first line');
    const t = A.view().timings;
    assert.equal(t.preStarted, true);
    assert.equal(t.shareMs, 0, 'the clock did not move during the push');
    assert.ok(t.checksMs >= 10000, `checks ${t.checksMs} ms`);
    assert.ok(t.sendToFirstLineMs >= 10000, 'from the call to the first line, as before');
    await A.idle();
  } finally {
    slow.release();
    await w.close();
  }
});

test('fix N4: a pre-push hook found through a relative core.hooksPath is run as 0.2.0 ran it', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    // Relative to the folder, as git takes it: outside it, so the folder stays clean.
    await git(root, ['config', 'core.hooksPath', '../rel-hooks']);
    const runs = prePushHook(w, path.resolve(root, '..', 'rel-hooks'));
    const c = await cost(() => A.startSession('Relative'));
    assert.deepEqual(runs(), [{ remote: 'origin', refs: ['refs/heads/conflab/relative'] }]);
    assert.equal(c.network, 3);
  } finally { await w.close(); }
});

test('fix N4: a pre-push hook file that git would not run (not executable) counts as none: one push', {
  skip: process.platform === 'win32' && 'on Windows nothing is marked executable: git runs any hook file there',
}, async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    const runs = prePushHook(w, path.join(root, '.git', 'hooks'), { refuse: true });
    fs.chmodSync(path.join(root, '.git', 'hooks', 'pre-push'), 0o644);
    const c = await cost(() => A.startSession('Not runnable'));
    assert.equal(c.value.session.id, 'not-runnable');
    assert.equal(c.network, 2, 'the look and the one atomic push');
    assert.deepEqual(runs(), []);
  } finally { await w.close(); }
});

test('fix O1: a start with a prompt under a mark of an ended turn hands the prompt over without a folder check that could fail after the push', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    await A.init();
    // A turn of mine in an earlier session of this name ended before its work was shared.
    A.local.sessions = Object.assign(Object.create(null), A.local.sessions ?? {}, {
      marked: { lastSeenSeq: 0, claude: null, taken: { stint: 1 } },
    });
    const times = claudeTimes(w, 0);
    // A folder check after the push would fail.
    A.stepNow = async () => { throw new ConflabError('git', 'the folder check failed (the test)'); };
    try {
      const view = await A.startSession('Marked', 'hello');
      assert.equal(view.session.id, 'marked');
      assert.equal(view.firstPrompt, undefined);
    } finally {
      delete A.stepNow;
    }
    await A.idle();
    assert.equal(runInputs(times).length, 1, 'the held Claude got the prompt');
    for (const r of runStarts(times)) await until(() => !alive(r.pid), 'Claude to end');
    assert.deepEqual(kinds((await refresh(root, 'marked')).log), ['prompt/karl', 'reply/karl']);
    assert.equal(A.view().session.controlTaken, false, 'the mark is cleared: the folder was found clean');
  } finally { await w.close(); }
});

// ---- review 3 of the fast start ---------------------------------------------------------------

test('fix F1: the branch a refused start would switch back to is gone and a file has its name: the file and its edit are kept, and the answer says where the folder is', async () => {
  const w = await setup(['Karl', 'Tobias']);
  try {
    const [root] = w.world.clones;
    // Karl works on `notes`, and a tracked file is named `notes` too.
    await git(root, ['checkout', '-q', '-b', 'notes']);
    fs.writeFileSync(path.join(root, 'notes'), 'kept\n');
    await git(root, ['add', 'notes']);
    await git(root, ['commit', '-q', '-m', 'notes']);
    // While the start waits, the branch goes and the file is edited.
    const { err } = await refusedEarlyStart(w, 'Gone branch', async () => {
      await git(root, ['branch', '-D', 'notes']);
      fs.writeFileSync(path.join(root, 'notes'), 'kept\nmy edit\n');
    });
    assert.equal(err?.code, 'session-exists', String(err));
    assert.ok(err.message.endsWith(' This folder is still on conflab/gone-branch: switch it back to notes with "git checkout notes --".'), err.message);
    assert.equal(fs.readFileSync(path.join(root, 'notes'), 'utf8'), 'kept\nmy edit\n', 'the edit is kept');
    assert.equal(await branchOf(root), 'conflab/gone-branch');
  } finally { await w.close(); }
});

test('fix F2: the command to switch back is given only for a branch name that is safe to paste into a shell', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const said = (branch) => A.stillOnBranch(new ConflabError('session-exists', 'Taken.'), 'some-id', { branch, head: 'abc123' });
    for (const name of ['main', 'feature/x-1.2', 'my_work']) {
      const e = said(name);
      assert.equal(e.code, 'session-exists');
      assert.equal(e.message, `Taken. This folder is still on conflab/some-id: switch it back to ${name} with "git checkout ${name} --".`);
    }
    for (const name of ['a$(id)', 'amp&x', 'q"x', 'semi;x', 'back`tick`']) {
      const e = said(name);
      assert.equal(e.code, 'session-exists');
      assert.equal(e.message, `Taken. This folder is still on conflab/some-id: switch it back to the branch it was on, ${name}.`);
      assert.doesNotMatch(e.message, /git checkout/);
    }
    assert.equal(said(null).message, 'Taken. This folder is still on conflab/some-id: switch it back with "git checkout --detach abc123 --".');
  } finally { await w.close(); }
});
