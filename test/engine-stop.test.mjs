// The engine: Stop, failed saves, restarts and takeovers; the trail of a reply and its diff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git, headSha } from '../src/git.mjs';
import { dataDir, refresh, update } from '../src/store.mjs';
import * as rules from '../src/rules.mjs';
import { parseSummary } from '../src/claude.mjs';
import { loadLocal, saveLocal } from '../src/local.mjs';
import { bannerFor } from '../public/render.js';
import { ConflabError } from '../src/errors.mjs';
import {
  FAKE, NOT_RUN_HERE, setup, runs, dataText, until, gate, exists, replies, moveCode, items, lastItem,
  prompt, startAll, kinds, ZED,
} from './helpers/engine.mjs';

test('close() stops a run in progress', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    await startAll(w, 'Close');
    await A.sendPrompt('forever [[sleep 20000]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    const started = Date.now();
    A.close();
    await A.idle();
    assert.ok(Date.now() - started < 10000);
    assert.equal(lastItem(A).kind, 'stopped');
  } finally { await w.close(); }
});

// ---- added after the Task 7 review ------------------------------------------------------

test('a reply is logged once when its push landed but the answer was lost', {
  skip: process.platform === 'win32'
    && 'needs a shell script named git first on PATH; without a shell, Windows only starts git.exe',
}, async () => {
  const w = await setup(['Karl']);
  const oldPath = process.env.PATH;
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Lost');
    // A git that does the real push of the data branch, then reports the connection lost.
    const realGit = (await import('node:child_process')).execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    const bin = path.join(w.world.base, 'bin');
    const trigger = path.join(w.world.base, 'lose-the-answer');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
'${realGit.replace(/'/g, `'\\''`)}' "$@"
code=$?
if [ $code -eq 0 ] && [ -f '${trigger.replace(/'/g, `'\\''`)}' ]; then
  for a in "$@"; do
    case "$a" in HEAD:refs/heads/conflab-data/*)
      rm -f '${trigger.replace(/'/g, `'\\''`)}'
      echo "fatal: Could not read from remote repository." >&2
      exit 128;;
    esac
  done
fi
exit $code
`, { mode: 0o755 });
    const g = gate(w, 0);
    await A.sendPrompt('answer me [[write l.txt 1]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
    fs.writeFileSync(trigger, '');
    g.open();
    await A.idle();
    assert.equal(fs.existsSync(trigger), false, 'the lost answer happened');
    assert.match(A.view().notice, /Waiting to save/);
    process.env.PATH = oldPath;

    await A.tick();
    assert.equal(A.view().notice, null);
    assert.equal(A.view().session.canPrompt, true);
    const log = (await refresh(w.world.clones[0], id)).log;
    assert.equal(replies(log).length, 1);
    assert.deepEqual(items(A).map((e) => e.kind), ['prompt', 'reply']);
  } finally {
    process.env.PATH = oldPath;
    await w.close();
  }
});

test('starting offline: Conflab attaches to the session once the shared repository is back', async () => {
  const w = await setup(['Karl']);
  try {
    const root = w.world.clones[0];
    const id = await startAll(w, 'Later');
    await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    const A2 = w.engine(0);
    await A2.init();
    assert.equal(A2.view().offline, true);
    assert.equal(A2.view().session, null);
    await A2.tick();
    assert.equal(A2.view().session, null);

    await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
    await A2.tick();
    assert.equal(A2.view().offline, false);
    assert.equal(A2.view().session?.id, id);
    assert.deepEqual(A2.view().sessions, [{ id, title: 'Later', active: true, newer: false }]);
    assert.equal(A2.view().session.canPrompt, true);
  } finally { await w.close(); }
});

test('sign-in lost before the fresh retry: the shared log gets a fixed sentence, the page the detail', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const env = w.envs[0];
    const id = await startAll(w, 'Method');
    await prompt(A, 'first ask');
    env.FAKE_CLAUDE_REFUSE_RESUME = '1';
    const g = gate(w, 0);
    await A.sendPrompt('second ask');
    await until(() => runs(w.logs[0]).length === 2, 'the resumed run');
    env.FAKE_CLAUDE_AUTH = '{"authMethod":"odd_method_xyz"}';
    g.open();
    await A.idle();
    assert.equal(runs(w.logs[0]).length, 2, 'no fresh run');
    const reply = lastItem(A);
    assert.equal(reply.kind, 'reply');
    assert.equal(reply.error, NOT_RUN_HERE);
    assert.deepEqual([A.view().claudeMismatch, A.view().signIn.method], ['claude-unknown', 'odd_method_xyz']);
    assert.ok(!(await dataText(w.world.clones[0], id)).includes('odd_method_xyz'));
  } finally { await w.close(); }
});

test('Claude failing to start at all does not wedge the engine', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    await startAll(w, 'Wedge');
    const tools = A.local.allowedTools;
    // A NUL in an argument makes spawn throw at once.
    A.local.allowedTools = ['Bash(bad\0 *)'];
    await A.sendPrompt('will not start');
    await A.idle();
    const reply = lastItem(A);
    assert.equal(reply.kind, 'reply');
    assert.match(reply.error, /could not be started/);
    assert.equal(A.view().session.running, false);
    assert.equal(A.view().session.canPrompt, true);
    A.local.allowedTools = tools;
    await prompt(A, 'works again');
    assert.equal(lastItem(A).error, '');
  } finally { await w.close(); }
});

test('Claude Code installed after Conflab started is found when a prompt is sent', async () => {
  const w = await setup(['Karl']);
  try {
    const later = path.join(w.world.base, 'later-claude.mjs');
    const A = w.engine(0, { claudePath: later });
    await A.init();
    assert.ok(A.view().claudeProblem);
    await A.startSession('Later');
    fs.copyFileSync(FAKE, later);
    await prompt(A, 'now it is here');
    assert.equal(lastItem(A).kind, 'reply');
    assert.equal(A.view().claudeProblem, null);
  } finally { await w.close(); }
});

test('a save that keeps failing (a hook refuses) is a plain error, and is dropped once control is gone', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootA = w.world.clones[0];
    const id = await startAll(w, 'Hook');
    const hook = path.join((await git(rootA, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho "no commits today" >&2\nexit 1\n', { mode: 0o755 });
    await prompt(A, 'refused [[write h.txt 1]]');
    assert.equal(A.view().notice, null);
    assert.match(A.view().error, /no commits today/);
    assert.equal(A.view().session.canPrompt, false);
    await A.tick();
    assert.equal(A.view().notice, null);
    assert.match(A.view().error, /no commits today/);

    await B.request();
    w.now.advance(121000);
    await B.takeControl();
    await A.tick();
    assert.equal(A.view().error, null);
    assert.equal(A.view().notice, null);
    assert.equal(A.view().session.controlTaken, true);
    assert.equal(A.view().session.iAmHolder, false);
    assert.deepEqual(items(A).map((e) => e.kind), ['prompt', 'takeover']);
    fs.rmSync(hook);
    await A.setAside();
    assert.equal(A.view().session.step.inStep, true);
    assert.equal(await exists(w.world.remote, `conflab/${id}:h.txt`), false);
  } finally { await w.close(); }
});

test('a save that can never succeed (GitHub refuses every push): Stop ends the turn and keeps the work here', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootA = w.world.clones[0];
    const id = await startAll(w, 'Refused');
    const hook = path.join(w.world.remote, 'hooks', 'pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do case "$ref" in refs/heads/conflab/*) echo "protected" >&2; exit 1;; esac; done\nexit 0\n', { mode: 0o755 });
    await prompt(A, 'refused [[write r.txt 1]]');
    await A.tick();
    assert.equal(A.view().notice, null, 'not offline');
    assert.match(A.view().error ?? '', /\S/);
    assert.equal(A.view().session.running, false);
    assert.equal(A.view().session.saveFailed, false, 'two refused tries: not yet');
    await A.tick();
    assert.equal(A.view().session.saveFailed, true, 'three refused tries in a row: the page offers Stop');
    assert.equal(A.view().session.canPrompt, false);

    await A.stop();
    assert.equal(A.view().session.saveFailed, false);
    assert.deepEqual(kinds((await refresh(rootA, id)).log), ['prompt/karl', 'stopped/karl']);
    await A.tick();
    assert.equal(A.view().error, null);
    assert.equal(A.view().session.controlTaken, true, 'its work stays here, to be set aside');
    fs.rmSync(hook);
    const r = await A.setAside();
    assert.equal(await exists(rootA, `${r.aside.branch}:r.txt`), true);
    assert.equal(await exists(w.world.remote, `conflab/${id}:r.txt`), false);
    assert.equal(A.view().session.canPrompt, true);
    await B.tick();
    assert.equal(B.view().session.iAmHolder, false);
  } finally { await w.close(); }
});

test('Stop on a save whose commit a hook refuses: the staged work is never carried into the next turn; Set aside takes it', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const rootA = w.world.clones[0];
    const id = await startAll(w, 'Refused commit');
    const hook = path.join((await git(rootA, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho "no commits today" >&2\nexit 1\n', { mode: 0o755 });
    await prompt(A, 'refused [[write h.txt 1]]');
    await A.tick();
    await A.tick();
    assert.equal(A.view().session.saveFailed, true, 'three refused commits: Stop is offered');
    assert.notEqual((await git(rootA, ['status', '--porcelain'])).stdout.trim(), '', 'the turn\'s file is left uncommitted');

    await A.stop();
    assert.deepEqual(kinds((await refresh(rootA, id)).log), ['prompt/karl', 'stopped/karl']);
    for (const when of ['after Stop', 'after a tick']) {
      const s = A.view().session;
      assert.equal(s.controlTaken, true, `${when}: the stopped turn's work is still here`);
      assert.equal(s.canPrompt, false, `${when}: no next turn on top of it`);
      assert.deepEqual(bannerFor(A.view()), {
        text: 'That turn was ended before its work was shared. Its file changes are still on this computer only.',
        setAside: true,
      }, when);
      await A.tick();
    }

    const r = await A.setAside();
    assert.equal(r.aside.stashed, true, 'uncommitted changes go to git\'s stash');
    assert.equal((await git(rootA, ['status', '--porcelain', '--untracked-files=all'])).stdout.trim(), '', 'the work tree is clean');
    assert.equal(await exists(rootA, 'stash@{0}:h.txt'), true, 'the work can be got back');
    assert.equal(A.view().session.controlTaken, false);
    assert.equal(A.view().session.canPrompt, true);

    fs.rmSync(hook);
    await prompt(A, 'next [[write n.txt 2]]');
    assert.equal(await exists(w.world.remote, `conflab/${id}:n.txt`), true);
    assert.equal(await exists(w.world.remote, `conflab/${id}:h.txt`), false, 'the stopped turn\'s file was not shared');
  } finally { await w.close(); }
});

// A turn whose save a pre-commit hook refuses, ended with Stop: its file h.txt is left staged here.
async function stoppedWithStagedWork(w, title) {
  const [A] = w.engines;
  const root = w.world.clones[0];
  const id = await startAll(w, title);
  const hook = path.join((await git(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\necho "no commits today" >&2\nexit 1\n', { mode: 0o755 });
  await prompt(A, 'refused [[write h.txt 1]]');
  await A.tick();
  await A.tick();
  await A.stop();
  assert.equal(A.view().session.controlTaken, true);
  fs.rmSync(hook);
  return { id, root };
}
const ENDED_BANNER = {
  text: 'That turn was ended before its work was shared. Its file changes are still on this computer only.',
  setAside: true,
};

test('Stop on a refused save, then Conflab restarted: the stopped turn\'s work still keeps the next turn back until set aside', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const { id, root } = await stoppedWithStagedWork(w, 'Restarted');
    A.close();
    await A.idle();
    assert.deepEqual((await loadLocal(root)).sessions[id].taken, { stint: 1 }, 'kept in local.json');

    const B = w.engine(0);
    await B.init();
    assert.equal(B.view().session.controlTaken, true, 'known at once after the restart');
    await B.tick();
    assert.equal(B.view().session.controlTaken, true);
    assert.equal(B.view().session.canPrompt, false);
    assert.deepEqual(bannerFor(B.view()), ENDED_BANNER);
    await assert.rejects(B.sendPrompt('on top of it'), { code: 'not-allowed', message: 'Your copy of the code is not in step with the session yet.' });

    await B.setAside();
    assert.equal(B.view().session.controlTaken, false);
    assert.equal(B.view().session.canPrompt, true);
    await prompt(B, 'next [[write n.txt 2]]');
    assert.equal(await exists(w.world.remote, `conflab/${id}:n.txt`), true);
    assert.equal(await exists(w.world.remote, `conflab/${id}:h.txt`), false, 'the stopped turn\'s file was not shared');
    assert.equal((await loadLocal(root)).sessions[id].taken, undefined, 'gone from local.json');
  } finally { await w.close(); }
});

test('Stop on a refused save, then Start session: refused while the stopped turn\'s files are here; allowed once they are set aside', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const { id, root } = await stoppedWithStagedWork(w, 'Old one');
    await assert.rejects(A.startSession('Fresh start'), {
      code: 'dirty',
      message: 'The last turn was ended before its work was shared, and its file changes are still in this folder. Set them aside first.',
    });
    assert.equal(A.view().session.id, id, 'still in the old session');
    assert.equal((await git(root, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(), `conflab/${id}`);
    assert.equal(A.view().session.controlTaken, true);

    await A.setAside();
    await A.startSession('Fresh start');
    const fresh = A.view().session.id;
    await prompt(A, 'next [[write n.txt 2]]');
    assert.equal(await exists(w.world.remote, `conflab/${fresh}:n.txt`), true);
    assert.equal(await exists(w.world.remote, `conflab/${fresh}:h.txt`), false, 'the stopped turn\'s file did not come along');
  } finally { await w.close(); }
});

test('a kept mark of a stopped turn with nothing of it left here clears by itself: a clean folder in step is not held back', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Stale mark');
    A.close();
    await A.idle();
    const local = await loadLocal(root);
    local.sessions[id].taken = { stint: 1 };
    await saveLocal(root, local);

    const B = w.engine(0);
    await B.init();
    await B.tick();
    assert.equal(B.view().session.controlTaken, false);
    assert.equal(B.view().session.canPrompt, true);
    await prompt(B, 'go on');
    assert.equal(lastItem(B).kind, 'reply');
    assert.equal((await loadLocal(root)).sessions[id].taken, undefined);
  } finally { await w.close(); }
});

// ---- the mark of a turn ended before its work was shared (fix round 2) ----------------------

const MARK_NOT_SAVED = 'Conflab could not note in this folder that the last turn was ended before its work was shared: '
  + 'its settings file could not be saved. It keeps trying. Set that turn\'s file changes aside before you close Conflab.';

// Whether local.json held the mark of session `id` at each change to the shared data.
function markAtEachUpdate(e, root) {
  const seen = [];
  const update0 = e.dataUpdate.bind(e);
  e.dataUpdate = async (sid, mutate) => {
    seen.push((await loadLocal(root)).sessions[sid]?.taken ?? null);
    return update0(sid, mutate);
  };
  return seen;
}

for (const earlier of [false, true]) {
  test(`a refused save, then Conflab quit without Stop${earlier ? ', after an earlier reply' : ''}: after the restart the turn ends as stopped and its staged work keeps the next turn back until set aside`, async () => {
    const w = await setup(['Karl']);
    try {
      const [A] = w.engines;
      const root = w.world.clones[0];
      const id = await startAll(w, 'Quit');
      if (earlier) await prompt(A, 'ok [[write a.txt 1]]');
      const hook = path.join((await git(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'hooks', 'pre-commit');
      fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      await prompt(A, 'refused [[write h.txt 1]]');
      assert.ok(A.pending, 'its save waits');
      A.close();
      await A.idle();
      fs.rmSync(hook);

      const K = w.engine(0);
      await K.init();
      const seen = markAtEachUpdate(K, root);
      await K.tick();
      assert.deepEqual(kinds((await refresh(root, id)).log).slice(-2), ['prompt/karl', 'stopped/karl']);
      assert.deepEqual(seen, [{ stint: 1 }], 'the mark was in local.json before the turn was ended');
      assert.deepEqual((await loadLocal(root)).sessions[id].taken, { stint: 1 });
      for (const when of ['the first tick', 'the next tick']) {
        assert.equal(K.view().session.controlTaken, true, when);
        assert.equal(K.view().session.canPrompt, false, when);
        assert.deepEqual(bannerFor(K.view()), ENDED_BANNER, when);
        await K.tick();
      }
      await K.setAside();
      assert.equal(K.view().session.canPrompt, true);
      await prompt(K, 'next [[write n.txt 2]]');
      assert.equal(await exists(w.world.remote, `conflab/${id}:n.txt`), true);
      assert.equal(await exists(w.world.remote, `conflab/${id}:h.txt`), false, 'the stopped turn\'s file was not shared');
    } finally { await w.close(); }
  });
}

test('Conflab quit mid-turn with no file changes: the restart ends the turn and the person can prompt at once, with no banner', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Quit clean');
    A.close();
    await A.idle();
    await update(root, id, (s) => rules.prompt(s, 'karl', 'never answered', w.now(), A.copy), { author: { id: 'karl', name: 'Karl' } });

    const K = w.engine(0);
    await K.init();
    const seen = markAtEachUpdate(K, root);
    await K.tick();
    assert.equal(lastItem(K).kind, 'stopped');
    assert.deepEqual(seen, [{ stint: 1 }], 'marked first, as for any turn ended before its work was shared');
    assert.equal(K.view().session.controlTaken, false, 'nothing of it is here: the mark clears');
    assert.equal(K.view().session.canPrompt, true);
    assert.equal(bannerFor(K.view()), null);
    assert.equal((await loadLocal(root)).sessions[id].taken, undefined);
    await prompt(K, 'go on');
    assert.equal(lastItem(K).kind, 'reply');
  } finally { await w.close(); }
});

test('Stop on a refused save: the mark is in local.json before the stopped entry is shared, so a crash between the two keeps it', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Crash at Stop');
    const hook = path.join((await git(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await prompt(A, 'refused [[write h.txt 1]]');
    await A.tick();
    await A.tick();
    assert.equal(A.view().session.saveFailed, true);
    const seen = markAtEachUpdate(A, root);
    // Conflab ends right after the stopped entry is pushed: the rest of the Stop never runs.
    A.dropTurn = async function () { this.pending = null; };
    await A.stop();
    assert.deepEqual(kinds((await refresh(root, id)).log), ['prompt/karl', 'stopped/karl']);
    assert.deepEqual(seen, [{ stint: 1 }]);
    A.close();
    await A.idle();
    fs.rmSync(hook);

    const K = w.engine(0);
    await K.init();
    await K.tick();
    assert.equal(K.view().session.controlTaken, true);
    assert.equal(K.view().session.canPrompt, false);
    assert.deepEqual(bannerFor(K.view()), ENDED_BANNER);
  } finally { await w.close(); }
});

test('Stop on a refused save while local.json cannot be written: the turn ends, the mark holds in memory, the page says so, and each tick tries the write again', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'No write');
    const hook = path.join((await git(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await prompt(A, 'refused [[write h.txt 1]]');
    await A.tick();
    await A.tick();
    fs.rmSync(hook);
    const persist = A.persist;
    A.persist = () => Promise.reject(new Error('EPERM: operation not permitted'));
    await A.stop();
    assert.deepEqual(kinds((await refresh(root, id)).log), ['prompt/karl', 'stopped/karl']);
    for (const when of ['after Stop', 'after a tick']) {
      assert.equal(A.view().session.controlTaken, true, when);
      assert.equal(A.view().session.canPrompt, false, when);
      assert.deepEqual(bannerFor(A.view()), ENDED_BANNER, when);
      assert.equal(A.view().error, MARK_NOT_SAVED, when);
      assert.equal((await loadLocal(root)).sessions[id].taken, undefined, when);
      await A.tick();
    }
    A.persist = persist;
    await A.tick();
    assert.equal(A.view().error, null);
    assert.deepEqual((await loadLocal(root)).sessions[id].taken, { stint: 1 }, 'written once it can be');
    assert.equal(A.view().session.controlTaken, true);
  } finally { await w.close(); }
});

test('a mark local.json could not take, cleared because the folder is clean: the bar goes, and nothing more is written', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Quit clean, no write');
    A.close();
    await A.idle();
    await update(root, id, (s) => rules.prompt(s, 'karl', 'never answered', w.now(), A.copy), { author: { id: 'karl', name: 'Karl' } });
    const K = w.engine(0);
    await K.init();
    let writes = 0;
    K.persist = () => {
      writes += 1;
      return Promise.reject(new Error('EPERM: operation not permitted'));
    };
    await K.tick();
    await K.tick();
    assert.equal(lastItem(K).kind, 'stopped');
    assert.equal(K.view().session.controlTaken, false);
    assert.equal(K.view().session.canPrompt, true);
    assert.equal(K.view().error, null, 'no bar about a mark that is gone');
    assert.equal(K.markUnsaved, false);
    const before = writes;
    await K.tick();
    assert.equal(writes, before, 'no write tried');
    assert.equal(K.view().error, null);
  } finally { await w.close(); }
});

test('a mark local.json could not take, cleared by Set aside: the bar goes', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    await startAll(w, 'No write, set aside');
    const hook = path.join((await git(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await prompt(A, 'refused [[write h.txt 1]]');
    await A.tick();
    await A.tick();
    fs.rmSync(hook);
    A.persist = () => Promise.reject(new Error('EPERM: operation not permitted'));
    await A.stop();
    assert.equal(A.view().error, MARK_NOT_SAVED);
    await A.setAside();
    assert.equal(A.view().error, null);
    await A.tick();
    assert.equal(A.view().session.controlTaken, false);
    assert.equal(A.view().session.canPrompt, true);
    assert.equal(A.view().error, null);
    assert.equal(A.markUnsaved, false);
  } finally { await w.close(); }
});

test('Stop is offered for a failing save after three failed tries in a row, timeouts included; never while offline', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    await startAll(w, 'Slow');
    const g = gate(w, 0);
    let fail = null;
    const realSave = A.saveTurn;
    A.saveTurn = async function (job) {
      if (fail) throw fail();
      return realSave.call(this, job);
    };
    const timeout = () => new ConflabError('timeout', 'Git took too long and was stopped.');
    const offline = () => new ConflabError('offline', 'Cannot reach GitHub.');
    const refused = () => new Error('pre-receive hook declined');
    const tries = async (...kinds) => { for (const k of kinds) { fail = k; await A.tick(); } };
    const stopShownNow = () => A.view().session.saveFailed;
    await A.sendPrompt('slow [[write s.txt 1]]');
    fail = timeout;
    g.open();
    await A.idle();
    assert.ok(A.pending, 'the save waits');
    assert.equal(stopShownNow(), false, 'one timeout: no Stop');
    assert.equal(A.view().notice, null, 'a timeout is not shown as offline');
    await tries(timeout, timeout);
    assert.equal(stopShownNow(), true, 'three timeouts in a row: Stop');
    await tries(offline);
    assert.equal(stopShownNow(), false, 'offline: the count starts again');
    await tries(offline, offline, offline, offline);
    assert.equal(stopShownNow(), false, 'offline only: never');
    await tries(refused, timeout);
    assert.equal(stopShownNow(), false, 'two failed tries: not yet');
    await tries(refused);
    assert.equal(stopShownNow(), true, 'refused, timeout, refused: Stop');
    await tries(refused, offline, refused, timeout);
    assert.equal(stopShownNow(), false, 'offline in between: counted from there');
    fail = null;
    await A.tick();
    assert.equal(A.pending, null, 'saved');
    assert.deepEqual(items(A).map((e) => e.kind), ['prompt', 'reply']);
  } finally { await w.close(); }
});

test('a reply waiting to be saved offline is dropped when control was taken meanwhile', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootA = w.world.clones[0];
    const id = await startAll(w, 'Pending');
    const g = gate(w, 0);
    await A.sendPrompt('offline turn [[write p.txt 1]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await git(rootA, ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    g.open();
    await A.idle();
    assert.match(A.view().notice, /Waiting to save/);

    await B.request();
    w.now.advance(121000);
    await B.takeControl();
    await git(rootA, ['remote', 'set-url', 'origin', w.world.remote]);
    await A.tick();
    assert.equal(A.view().notice, null);
    assert.equal(A.view().session.controlTaken, true);
    assert.deepEqual(items(A).map((e) => e.kind), ['prompt', 'takeover']);
    assert.equal(await exists(w.world.remote, `conflab/${id}:p.txt`), false);
    assert.equal(A.view().session.step.reason, 'local-commits');
  } finally { await w.close(); }
});

test('a run that ends just after a takeover: nothing is pushed or logged', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Late end');
    const g = gate(w, 0);
    await A.sendPrompt('gated [[write g.txt 1]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await B.request();
    w.now.advance(121000);
    await B.takeControl();
    g.open();
    await A.idle();
    assert.deepEqual(items(A).map((e) => e.kind), ['prompt', 'takeover']);
    assert.equal(A.view().session.controlTaken, true);
    assert.equal(await exists(w.world.remote, `conflab/${id}:g.txt`), false);
  } finally { await w.close(); }
});

test('a takeover between pushing the code and logging the reply: the reply is refused, not logged', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Refused reply');
    const g = gate(w, 0);
    await A.sendPrompt('just in time [[write j.txt 1]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await B.request();
    w.now.advance(121000);
    // The next data change A makes is the reply: B takes control just before it.
    const real = A.dataUpdate.bind(A);
    A.dataUpdate = async (...args) => {
      A.dataUpdate = real;
      await B.takeControl();
      return real(...args);
    };
    g.open();
    await A.idle();
    assert.equal(A.dataUpdate, real, 'the reply was attempted');
    assert.deepEqual(items(A).map((e) => e.kind), ['prompt', 'takeover']);
    assert.equal(A.view().session.iAmHolder, false);
    assert.equal(A.view().session.canPrompt, false);
    assert.equal(A.view().notice, null);
    // The code had reached GitHub, and B caught up to it when taking control.
    assert.equal(await exists(w.world.clones[1], 'HEAD:j.txt'), true);
    assert.equal(A.view().session.step.inStep, true);
    assert.equal((await loadLocal(w.world.clones[0])).sessions[id].claude, null);
  } finally { await w.close(); }
});

test('take control: a reply landing meanwhile is caught up to, not rewound; too much change gives busy', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootA = w.world.clones[0];
    const id = await startAll(w, 'Moving');
    await B.request();
    w.now.advance(121000);
    const real = B.dataUpdate.bind(B);
    let moved = null;
    B.dataUpdate = async (...args) => {
      B.dataUpdate = real;
      moved = await moveCode(rootA, id, 'moved.txt');
      return real(...args);
    };
    await B.takeControl();
    assert.ok(moved);
    assert.equal(B.view().session.iAmHolder, true);
    assert.equal(await headSha(w.world.clones[1]), moved);
    assert.equal(B.view().session.commit, moved.slice(0, 7));
    assert.equal(B.view().session.canPrompt, true);

    // Moving every time: after a few rounds, busy.
    await B.pass('karl', '');
    await A.tick();
    // Tobias again, from a restarted Conflab.
    const C = w.engine(1);
    await C.init();
    await C.request();
    w.now.advance(121000);
    const realC = C.dataUpdate.bind(C);
    let n = 0;
    C.dataUpdate = async (...args) => {
      await moveCode(rootA, id, `busy-${++n}.txt`);
      return realC(...args);
    };
    await assert.rejects(C.takeControl(), { code: 'busy' });
    assert.ok(n >= 2);
    assert.equal(C.view().session.iAmHolder, false);
  } finally { await w.close(); }
});

test('receiving control: the prompt unlocks only in step with a clean folder', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    await startAll(w, 'Receive');
    await fsp.writeFile(path.join(rootB, 'README.md'), '# mine\n');
    await A.pass('tobias', '');
    await B.tick();
    assert.equal(B.view().session.iAmHolder, true);
    assert.equal(B.view().session.step.reason, 'local-changes');
    assert.deepEqual(B.view().session.step.files, ['README.md']);
    assert.equal(B.view().session.canPrompt, false);
    await assert.rejects(B.sendPrompt('hi'), { code: 'not-allowed' });
    await B.setAside();
    assert.equal(B.view().session.canPrompt, true);
    await prompt(B, 'first of the stint [[write r.txt 1]]');
    // The clean folder check still applies after the first successful turn.
    await fsp.writeFile(path.join(rootB, 'mine.txt'), 'wip');
    await B.tick();
    assert.equal(B.view().session.canPrompt, false);
    assert.equal(B.view().session.canReview, true);
    assert.deepEqual(B.view().session.step.files, ['mine.txt']);
    await assert.rejects(B.sendPrompt('next'), { code: 'not-allowed' });
  } finally { await w.close(); }
});

test('a failed start does not use up the session name; actions throw ConflabError for git failures', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const hook = path.join(w.world.remote, 'hooks', 'pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do\n  case "$ref" in refs/heads/conflab-data/*) echo "no data today" >&2; exit 1;; esac\ndone\nexit 0\n', { mode: 0o755 });
    await A.init();
    const err = await A.startSession('Burn').then(() => null, (e) => e);
    assert.ok(err, 'the start failed');
    assert.equal(err.name, 'ConflabError');
    assert.equal(err.code, 'git');
    assert.match(err.message, /no data today/);
    assert.ok(!err.message.includes(w.world.clones[0]));
    fs.rmSync(hook);
    await A.startSession('Burn');
    assert.equal(A.view().session.id, 'burn');
    assert.equal(A.view().session.canPrompt, true);
  } finally { await w.close(); }
});

test('view().rev rises whenever the view changes and stays put when it does not', async () => {
  const w = await setup(['Karl', 'Tobias']);
  try {
    const [A, B] = w.engines;
    await A.init();
    const r0 = A.view().rev;
    assert.equal(typeof r0, 'number');
    assert.equal(A.view().rev, r0, 'reading the view twice does not move rev');
    const emitted = [];
    A.on('change', (v) => emitted.push(v.rev));
    await A.startSession('Rev test');
    const r1 = A.view().rev;
    assert.ok(r1 > r0);
    await A.tick();
    assert.equal(A.view().rev, r1, 'a round that changes nothing keeps rev');
    await B.init();
    await B.joinSession('rev-test');
    await A.tick();
    assert.ok(A.view().rev > r1, 'someone joining moves rev');
    for (let i = 1; i < emitted.length; i++) assert.ok(emitted[i] > emitted[i - 1], 'emitted revs rise');
    assert.equal(emitted.at(-1), A.view().rev);
    const aside = await A.setAside();
    assert.equal(aside.rev, A.view().rev);
  } finally { await w.close(); }
});

test('the session list carries each session title, also for sessions not joined', async () => {
  const w = await setup(['Karl', 'Tobias']);
  try {
    const [A, B] = w.engines;
    await A.init();
    await A.startSession('Offline queue: phase 2');
    await A.startSession('Dark mode');
    await B.init();
    assert.deepEqual(B.view().sessions, [
      { id: 'dark-mode', title: 'Dark mode', active: false, newer: false },
      { id: 'offline-queue-phase-2', title: 'Offline queue: phase 2', active: false, newer: false },
    ]);
    assert.deepEqual(A.view().sessions.map((s) => [s.id, s.title, s.active]), [
      ['dark-mode', 'Dark mode', true],
      ['offline-queue-phase-2', 'Offline queue: phase 2', false],
    ]);
  } finally { await w.close(); }
});

test('a session whose session.json cannot be read is listed under its id', async () => {
  const w = await setup(['Karl', 'Tobias']);
  try {
    const [A, B] = w.engines;
    await A.init();
    await A.startSession('Broken');
    // Replace session.json on the data branch with something that is not JSON.
    const repo = w.world.clones[0];
    const dir = await dataDir(repo, 'broken');
    await fsp.writeFile(path.join(dir, 'session.json'), 'not json');
    await git(dir, ['commit', '-qam', 'break']);
    await git(dir, ['push', '-q', 'origin', 'HEAD:refs/heads/conflab-data/broken']);
    await B.init();
    assert.deepEqual(B.view().sessions, [{ id: 'broken', title: 'broken', active: false, newer: false }]);
  } finally { await w.close(); }
});

test('a reply carries the trail, the other person sees it, and the page gets it while the turn runs', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Trail');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.[1]?.out === 'one.txt', 'the live trail');
    assert.deepEqual(A.view().session.live.trail, [
      { k: 'note', text: 'About to run ls' },
      { k: 'step', label: 'Ran ls', out: 'one.txt', ended: true },
    ]);
    g.open();
    await A.idle();
    await B.tick();
    for (const e of [A, B]) {
      assert.deepEqual(lastItem(e).trail, [
        { k: 'note', text: 'About to run ls' },
        { k: 'step', label: 'Ran ls', out: 'one.txt', ended: true },
      ]);
      assert.deepEqual(lastItem(e).actions, ['Ran ls']);
    }
  } finally { await w.close(); }
});

test('a stopped turn keeps the trail collected so far', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    await startAll(w, 'Stopped');
    gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    await A.stop();
    await A.idle();
    assert.equal(lastItem(A).kind, 'stopped');
    assert.deepEqual(lastItem(A).trail.map((i) => i.k), ['note', 'step']);
  } finally { await w.close(); }
});

test('every message Claude wrote during a turn is kept, in order, for the other person too', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'History');
    // Every message Claude wrote, as the run streamed it.
    const said = [];
    A.on('live', (e) => { if (e.type === 'text') said.push(e.text); });
    const text = 'go [[run ls | one.txt]] [[run cat one.txt | hello]] [[run npm test | ok 1]]';
    await prompt(A, text);
    await B.tick();
    const entry = (await refresh(w.world.clones[1], id)).log.at(-1);
    assert.equal(entry.kind, 'reply');
    assert.deepEqual(entry.trail, [
      { k: 'note', text: 'About to run ls' },
      { k: 'step', label: 'Ran ls', out: 'one.txt', ended: true },
      { k: 'note', text: 'About to run cat one.txt' },
      { k: 'step', label: 'Ran cat one.txt', out: 'hello', ended: true },
      { k: 'note', text: 'About to run npm test' },
      { k: 'step', label: 'Ran npm test', out: 'ok 1', ended: true },
    ]);
    assert.equal(entry.text, `Done: ${text.slice(0, 60)}`);
    assert.deepEqual(lastItem(B).trail, entry.trail);
    assert.equal(lastItem(B).text, entry.text);
    // The three notes and the reply are all of Claude's messages: none missing, none repeated.
    const kept = [...entry.trail.filter((i) => i.k === 'note').map((i) => i.text), entry.text];
    assert.equal(said.length, 4);
    assert.deepEqual(kept, said.map((t) => parseSummary(t).text));
  } finally { await w.close(); }
});

test('a turn stopped after two notes keeps both, for the other person too', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Stopped history');
    gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]] [[run cat one.txt | hello]]');
    await until(() => A.view().session.live?.trail?.length === 4, 'the live trail');
    await A.stop();
    await A.idle();
    await B.tick();
    const entry = (await refresh(w.world.clones[1], id)).log.at(-1);
    assert.equal(entry.kind, 'stopped');
    assert.deepEqual(entry.trail, [
      { k: 'note', text: 'About to run ls' },
      { k: 'step', label: 'Ran ls', out: 'one.txt', ended: true },
      { k: 'note', text: 'About to run cat one.txt' },
      { k: 'step', label: 'Ran cat one.txt', out: 'hello', ended: true },
    ]);
    assert.deepEqual(lastItem(B).trail, entry.trail);
  } finally { await w.close(); }
});

test('a turn stopped after one note, with that note the last thing, keeps it for the other person too', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Stopped after one note');
    gate(w, 0);
    const note = 'Now I will update the config to use port 8080.';
    await A.sendPrompt(`go [[say ${note}]]`);
    await until(() => A.view().session.live?.trail?.length === 1, 'the live note');
    await A.stop();
    await A.idle();
    await B.tick();
    const entry = (await refresh(w.world.clones[1], id)).log.at(-1);
    assert.equal(entry.kind, 'stopped');
    assert.deepEqual(entry.trail, [{ k: 'note', text: note }]);
    assert.deepEqual(lastItem(B).trail, entry.trail);
  } finally { await w.close(); }
});

test('my own name is saved unchanged when it is also this computer\'s user name', async () => {
  // My display name is this computer's user name, as on many personal computers.
  const w = await setup(['Zedkarl', 'Tobias'], { personal: ZED });
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Names');
    await prompt(A, 'Over to Zedkarl.');
    await B.tick();
    const entry = (await refresh(w.world.clones[1], id)).log.at(-1);
    assert.equal(entry.kind, 'reply');
    assert.equal(entry.text, 'Done: Over to Zedkarl.');
    assert.equal(lastItem(B).text, entry.text);
  } finally { await w.close(); }
});

test('another person\'s name cannot stop my user and computer name being replaced', async () => {
  // Mallory's name, on the data branch, holds my user name and my computer's short name.
  const w = await setup(['Karl', 'Mallory zedkarl zedbox'], { personal: ZED });
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Names');
    assert.ok(A.view().session.people.some((p) => p.name === 'Mallory zedkarl zedbox'));
    await prompt(A, 'Files of zedkarl on zedbox.');
    await B.tick();
    const entry = (await refresh(w.world.clones[1], id)).log.at(-1);
    assert.equal(entry.kind, 'reply');
    assert.equal(entry.text, 'Done: Files of <user> on <computer>.');
    assert.equal(lastItem(B).text, entry.text);
  } finally { await w.close(); }
});

test('a trail written by someone else reaches the page only as well-formed items, within the limits', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Untrusted');
    const entry = (fields) => ({ kind: 'reply', by: 'tobias', text: 'done', at: w.now().toISOString(), stint: 1, ...fields });
    const r = await update(w.world.clones[1], id, () => ({
      ok: true,
      append: [
        entry({ trail: [{ k: 'note', text: 'Looked around' }, { k: 'secret', html: '<b>x</b>' }, { k: 'step', label: 'x'.repeat(5000) }] }),
        entry({ trail: 'not a list' }),
        entry({}),
      ],
    }), { author: { id: 'tobias', name: 'Tobias' } });
    assert.equal(r.ok, true);
    await A.tick();
    const [first, second, third] = items(A).slice(-3);
    assert.deepEqual(first.trail, [{ k: 'note', text: 'Looked around' }, { k: 'step', label: 'x'.repeat(200) }]);
    assert.equal('trail' in second, false);
    assert.equal('trail' in third, false);
    // The same, unchanged, the next time the view is built.
    assert.deepEqual(items(A).at(-3).trail, first.trail);
  } finally { await w.close(); }
});

test('diff shows what a reply changed, and refuses anything that is not a reply\'s commit or file', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Diff');
    await prompt(A, 'write it [[write notes/a.txt hello]]');
    await B.tick();
    const { commit, files } = lastItem(B);
    assert.match(commit, /^[0-9a-f]{7}$/);
    assert.deepEqual(files, ['notes/a.txt']);
    for (const e of [A, B]) {
      const one = await e.diff(commit, 'notes/a.txt');
      assert.match(one, /^\+hello$/m);
      assert.match(one, /^diff --git a\/notes\/a\.txt b\/notes\/a\.txt$/m);
      const all = await e.diff(commit);
      assert.match(all, /notes\/a\.txt \| 1 \+/);
      assert.match(all, /^\+hello$/m);
    }
    for (const bad of [undefined, '', 'HEAD', '--output=x', 'abc', '0000000', `${commit}; rm -rf .`]) {
      await assert.rejects(A.diff(bad), { code: 'bad-input' });
    }
    for (const bad of ['README.md', '--output=x', '../x']) {
      await assert.rejects(A.diff(commit, bad), { code: 'bad-input' });
    }
  } finally { await w.close(); }
});

test('diff looks a reply\'s commit up as an object: a branch or tag of the same name is never shown instead', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    await startAll(w, 'Same name');
    await prompt(A, 'write it [[write notes/a.txt hello]]');
    const { commit } = lastItem(A);
    for (const kind of ['tag', 'branch']) {
      await git(root, [kind, commit, `${commit}~1`]);
      try {
        const all = await A.diff(commit);
        assert.match(all, /notes\/a\.txt \| 1 \+/, kind);
        assert.match(all, /^\+hello$/m, kind);
        assert.match(await A.diff(commit, 'notes/a.txt'), /^\+hello$/m, kind);
      } finally {
        await git(root, [kind, kind === 'tag' ? '-d' : '-D', commit]);
      }
    }
  } finally { await w.close(); }
});

test('diff takes a reply\'s file names literally, refuses ones git cannot be given, and says when a file is not in the commit', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Literal');
    await prompt(A, 'write it [[write notes/a.txt hello]]');
    // A commit, made beside the session, that adds "[ab].txt", "a.txt" and "b.txt". Read as a
    // pattern, "[ab].txt" would match the other two; read literally it is the one file.
    // ("*" would make the point too, but Git for Windows refuses such a path even in the index.)
    const base = lastItem(A).commit;
    const index = path.join(w.world.base, 'literal.index');
    const env = { GIT_INDEX_FILE: index };
    await git(root, ['read-tree', base], { env });
    const blob = async (text) => (await git(root, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
    for (const [name, text] of [['[ab].txt', 'bracket\n'], ['a.txt', 'only a\n'], ['b.txt', 'only b\n']]) {
      await git(root, ['update-index', '--add', '--cacheinfo', `100644,${await blob(text)},${name}`], { env });
    }
    const tree = (await git(root, ['write-tree'], { env })).stdout.trim();
    const sha = (await git(root, ['commit-tree', tree, '-p', base, '-m', 'literal'], {
      env: { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' },
    })).stdout.trim();
    const commit = sha.slice(0, 7);
    const r = await update(w.world.clones[1], id, () => ({
      ok: true,
      append: [{
        kind: 'reply', by: 'tobias', text: 'done', at: w.now().toISOString(), stint: 1, commit,
        files: ['[ab].txt', '-x', 'a\nb', 'a\0b', 'a\rb'],
      }],
    }), { author: { id: 'tobias', name: 'Tobias' } });
    assert.equal(r.ok, true);
    await A.tick();
    assert.equal(lastItem(A).commit, commit);

    const bracket = await A.diff(commit, '[ab].txt');
    assert.match(bracket, /^\+bracket$/m);
    assert.doesNotMatch(bracket, /\/[ab]\.txt|only [ab]/);
    assert.equal(await A.diff(commit, '-x'), 'Nothing changed in that file here.');
    for (const bad of ['a\nb', 'a\0b', 'a\rb']) await assert.rejects(A.diff(commit, bad), { code: 'bad-input' });
  } finally { await w.close(); }
});
