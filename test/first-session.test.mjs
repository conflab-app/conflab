// Before a session is started or joined: what would be shared that only this computer has, who I am there, and what
// is missing on this computer. And a project that turns public while a session is open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git, headSha, currentBranch } from '../src/git.mjs';
import { unshared } from '../src/codesync.mjs';
import { loadLocal, saveLocal } from '../src/local.mjs';
import { personId, personIds, sameName } from '../src/ids.mjs';
import { toldInShort, renderLog } from '../src/memory.mjs';
import { passFacts, takeWords, unsharedWords } from '../public/render.js';
import { setup, startLeft, leftNothing, remoteSession, prompt } from './helpers/engine.mjs';

const commit = async (root, file, text, message) => {
  if (text === null) await fsp.rm(path.join(root, file)); else await fsp.writeFile(path.join(root, file), text);
  await git(root, ['add', '-A']);
  await git(root, ['commit', '-q', '-m', message]);
};
const cutPushes = (w, root) => git(root, ['config', 'remote.origin.pushurl', path.join(w.world.base, 'missing.git')]);
const mendPushes = (root) => git(root, ['config', '--unset', 'remote.origin.pushurl']);
const withWorld = (names, run, options) => async () => {
  const w = await setup(names, options);
  try { await run(w); } finally { await w.close(); }
};

test('a start with work that only this computer has: named first, with the deleted files, and shared only on a yes to just that', withWorld(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await A.init();
  await commit(root, 'privé.txt', 'private', 'My notes');
  await commit(root, 'privé.txt', null, 'Notes away');
  const refusal = await A.startSession('Mine', 'hello').then(() => null, (e) => e);
  assert.equal(refusal.code, 'unshared');
  const { head, ...found } = refusal.detail.unshared;
  assert.equal(head, await headSha(root));
  assert.deepEqual(found, { commits: ['Notes away', 'My notes'], count: 2, more: false, gone: ['privé.txt'], goneCount: 1 });
  assert.deepEqual(await startLeft(root, 'mine'), leftNothing);
  assert.deepEqual(await remoteSession(w, 'mine'), {});
  // A yes to an earlier state is not one to what came since.
  await commit(root, 'more.txt', 'more', 'More');
  await assert.rejects(A.startSession('Mine', 'hello', { share: head }), { code: 'unshared' });
  await A.startSession('Mine', 'hello', { share: await headSha(root) });
  await A.idle();
  assert.equal(A.view().session.id, 'mine');
  // Shared now: the next start has nothing to ask.
  await A.startSession('Next');
  assert.equal(A.view().session.id, 'next');
}));

test('what a start would share, in words', () => {
  const lines = (found) => unsharedWords(found).map((l) => l.text ?? l.items);
  assert.deepEqual(lines({ commits: ['One'], count: 1, more: false, gone: [], goneCount: 0 }), [
    'Starting also shares 1 earlier save (commit) that is only on this computer so far:', ['One'],
    'Others can read everything in them, also what was taken out again since.',
  ]);
  const many = lines({ commits: ['a', 'b'], count: 5, more: false, gone: ['x'], goneCount: 2 });
  assert.deepEqual([many[1], many.at(-2), many.at(-1)], [['a', 'b', 'and 3 more'], 'These files were deleted, but can still be read there:', ['x', 'and 1 more']]);
});

test('no name or address in Git, and a project without a single save: said at the start and at a join, in plain words', withWorld(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [rootA, rootB] = w.world.clones;
  await A.init();
  await A.startSession('One');
  await git(rootB, ['config', '--unset', 'user.email']);
  await git(rootB, ['config', 'user.useConfigOnly', 'true']);
  await B.init();
  for (const go of [() => B.startSession('Two', 'hi'), () => B.joinSession('one')]) {
    await assert.rejects(go(), (e) => e.code === 'no-identity' && /git config --global user\.email/.test(e.message));
  }
  // Put right while Conflab is open.
  await git(rootB, ['config', 'user.email', 'tobias@example.test']);
  await B.joinSession('one');
  assert.equal(B.view().session.id, 'one');
  await git(rootA, ['checkout', '-q', '--orphan', 'nothing']);
  await git(rootA, ['rm', '-rfq', '.']);
  await assert.rejects(A.startSession('Empty', 'hi'), (e) => e.code === 'no-commits' && /add a README/.test(e.message) && !/rev-parse/.test(e.message));
}));

test('someone of my name in the session: asked before the folder is touched; me again, or another name for this session only', withWorld(['Sam', 'Other', 'Third'], async (w) => {
  const [A, ...rest] = w.engines;
  await A.init();
  await A.startSession('One');
  await A.startSession('Two');
  for (const e of rest) e.close();
  const [B, C] = [w.engine(1, { nameOverride: 'Sam' }), w.engine(2, { nameOverride: 'sam' })];
  const roots = w.world.clones;
  for (const [e, root] of [[B, roots[1]], [C, roots[2]]]) {
    await e.init();
    assert.equal(e.view().session, null, 'not taken for the other one by itself');
    await assert.rejects(e.joinSession('one'), { code: 'same-name' });
    assert.equal(await currentBranch(root), 'main');
    await e.tick();
    assert.equal(e.view().session, null);
  }
  await B.joinSession('one', { same: true });
  assert.deepEqual([B.me.id, B.view().session.people.length], ['sam', 1]);
  await C.joinSession('one', { name: 'Sam Two' });
  assert.deepEqual([C.me.id, C.me.name, C.view().session.people.length], ['sam-two', 'Sam Two', 2]);
  // After a restart too, and only there.
  C.close();
  await C.idle();
  const again = w.engine(2, { nameOverride: 'sam' });
  await again.init();
  assert.deepEqual([again.view().session?.id, again.me.id], ['one', 'sam-two']);
  await assert.rejects(again.joinSession('two'), { code: 'same-name' });
  assert.equal(again.view().session.id, 'one', 'and the open one stays open');
}));

test('names of other scripts are people of their own, and one id for two names gives the second a number', withWorld(['One', 'Two'], async (w) => {
  assert.notEqual(personId('李明'), personId('王芳'));
  assert.equal(personId('Zoë Ünal'), 'zoe-unal');
  assert.deepEqual(personIds('a'.repeat(40)).slice(0, 2).map((id) => id.length), [40, 40]);
  assert.equal(sameName(' SAM', 'sam'), true);
  assert.equal(sameName('Sam', 'Sam B'), false);
  const [A, B] = ['李明', '王芳'].map((nameOverride, i) => w.engine(i, { nameOverride }));
  await A.init();
  await A.startSession('Both');
  await B.init();
  await B.joinSession('both');
  assert.deepEqual(B.view().session.people.map((p) => p.name).sort(), ['李明', '王芳'].sort());
  // "Al Li" and "al-li" would be one id.
  const w2 = await setup(['A', 'B']);
  try {
    const [C, D] = ['Al Li', 'al-li'].map((nameOverride, i) => w2.engine(i, { nameOverride }));
    await C.init();
    await C.startSession('Near');
    await D.init();
    await D.joinSession('near');
    assert.deepEqual([D.me.id, D.me.name], ['al-li-2', 'al-li']);
  } finally { await w2.close(); }
}));

test('who I am in a session is kept for that session: a new one, another name and an older Conflab change nothing in it', withWorld(['Sam', 'Other', 'Third'], async (w) => {
  const [A, B, C] = w.engines;
  await A.init();
  await A.startSession('One');
  await B.init();
  await B.joinSession('one', { name: 'Sam Two' });
  assert.equal(B.me.id, 'sam-two');
  await B.startSession('Mine');
  assert.deepEqual(B.view().session.people.map((p) => p.name), ['Other'], 'the other name was for One only');
  // On a third computer, "that is me" is about the name just typed.
  await C.init();
  await assert.rejects(C.joinSession('one', { name: 'Sam Two' }), (e) => e.code === 'same-name' && e.detail.name === 'Sam Two');
  await C.joinSession('one', { same: true, name: 'Sam Two' });
  assert.equal(C.me.id, 'sam-two');
  // Started under another spelling, and under a name somebody else has there: still who I was.
  await A.startSession('Two');
  A.close();
  await A.idle();
  const again = w.engine(0, { nameOverride: 'sam two' });
  await again.init();
  await again.joinSession('one');
  assert.deepEqual([again.me.id, again.me.name], ['sam', 'Sam']);
}));

test('someone whose id was "person" before 0.5 keeps it, and is asked about it on another computer', withWorld(['One', 'Two'], async (w) => {
  const [root] = w.world.clones;
  const old = { id: 'person', name: '李明' };
  await saveLocal(root, { ...await loadLocal(root), me: old });
  const A = w.engine(0);
  await A.init();
  await A.startSession('Old');
  A.close();
  await A.idle();
  // As 0.4 wrote it.
  const local = await loadLocal(root);
  delete local.sessions.old.me;
  await saveLocal(root, local);
  for (const nameOverride of ['X', '李明']) {
    const e = w.engine(0, { nameOverride });
    await e.init();
    assert.deepEqual([e.view().session?.id, e.me], ['old', old]);
    e.close();
    await e.idle();
  }
  const B = w.engine(1, { nameOverride: '李明' });
  await B.init();
  await assert.rejects(B.joinSession('old'), { code: 'same-name' });
  await B.joinSession('old', { same: true });
  assert.equal(B.me.id, 'person');
}));

test('a join with no answer whose push never arrived: someone else of my name is not taken for me', withWorld(['Sam', 'Tobias', 'Third'], async (w) => {
  const [, B] = w.engines;
  const A = w.engine(0, { nameOverride: 'Ann' });
  await A.init();
  await A.startSession('One');
  await B.init();
  await cutPushes(w, w.world.clones[1]);
  await assert.rejects(B.joinSession('one'), { code: 'offline' });
  w.now.advance(5000);
  const C = w.engine(2, { nameOverride: 'Tobias' });
  await C.init();
  await C.joinSession('one');
  await mendPushes(w.world.clones[1]);
  await B.tick();
  assert.equal(B.view().session, null);
  await assert.rejects(B.joinSession('one'), { code: 'same-name' });
}));

test('someone who may not change the project: the join is refused, and the folder is back where it was', withWorld(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  await A.init();
  await A.startSession('One');
  await B.init();
  const hook = path.join(w.world.remote, 'hooks', 'pre-receive');
  await fsp.mkdir(path.dirname(hook), { recursive: true });
  await fsp.writeFile(hook, '#!/bin/sh\necho "not allowed" >&2\nexit 1\n', { mode: 0o755 });
  await assert.rejects(B.joinSession('one'));
  assert.equal(await currentBranch(w.world.clones[1]), 'main');
  assert.equal(B.view().session, null);
}));

test('a file that came on a side branch and was left out by the merge is named too', withWorld(['Karl'], async (w) => {
  const [root] = w.world.clones;
  await git(root, ['checkout', '-qb', 'side']);
  await commit(root, 'secret.txt', 's', 'On the side');
  await git(root, ['checkout', '-q', 'main']);
  await commit(root, 'a.txt', 'a', 'On main');
  await git(root, ['merge', '-q', '--no-commit', '--no-ff', 'side']);
  await git(root, ['rm', '-qf', 'secret.txt']);
  await git(root, ['commit', '-qm', 'Together']);
  const { commits, count, gone } = await unshared(root);
  assert.deepEqual([commits.length, count, gone], [3, 3, ['secret.txt']]);
}));

test('a join that is refused after the folder was switched puts the folder back', withWorld(['Karl', 'Tobias', 'Third'], async (w) => {
  const [A, B] = w.engines;
  await A.init();
  await A.startSession('Late');
  await B.init();
  // Someone takes the name between B's look and B's push.
  const other = w.engine(2, { nameOverride: 'Tobias' });
  await other.init();
  await other.joinSession('late');
  // As read before Tobias came: nobody of that id there.
  B.whoJoins = (me, there) => { there.clear(); return me; };
  await assert.rejects(B.joinSession('late'), { code: 'id-taken' });
  assert.equal(await currentBranch(w.world.clones[1]), 'main');
  assert.equal((await git(w.world.clones[1], ['branch', '--list', 'conflab/late'])).stdout, '');
  await B.tick();
  assert.equal(B.view().session, null);
}));

test('a project that turns public in an open session: nothing more of mine goes out until I agree', async () => {
  let is = 'private';
  const visibilityFetch = async () => (is === 'public'
    ? new Response('', { headers: { 'content-type': 'application/x-git-upload-pack-advertisement' } }) : new Response('', { status: 404 }));
  const w = await setup(['Karl', 'Tobias'], { engine: { visibilityFetch } });
  try {
    const [A, B] = w.engines;
    // As if the origin were on the web: read at init only.
    for (const [i, root] of w.world.clones.entries()) {
      await git(root, ['remote', 'set-url', 'origin', 'https://127.0.0.1:1/owner/repo.git']);
      await w.engines[i].init();
      await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
    }
    await A.startSession('Opened');
    const { id } = A.view().session;
    await B.joinSession(id);
    await A.tick();
    await prompt(A, 'while private');
    is = 'public';
    w.now.advance(11 * 60000);   // the last answer is old by then
    const code = { code: 'public-project' };
    const before = (await remoteSession(w, id))[`refs/heads/conflab-data/${id}`];
    await assert.rejects(A.sendPrompt('a secret'), code);
    await assert.rejects(A.addDecisions({ sessionId: id, entries: [{ kind: 'decided', text: 'x' }] }), code);
    await assert.rejects(A.pass('tobias', 'a note'), code);
    await assert.rejects(B.suggest({ sessionId: id, text: 'an idea' }), code);
    assert.equal((await remoteSession(w, id))[`refs/heads/conflab-data/${id}`], before, 'nothing went out');
    await A.acceptPublic();
    await prompt(A, 'now they know');
    await A.pass('tobias');
  } finally { await w.close(); }
});

test('a long session: how many of the oldest messages the next AI is not told at all', () => {
  const log = Array.from({ length: 30 }, (_, i) => ({ kind: 'prompt', by: 'karl', text: `${i} ${'x'.repeat(500)}`, at: `2026-12-10T10:${10 + i}:00.000Z` }));
  const s = { people: [], log };
  assert.deepEqual(toldInShort(s), { shortBefore: null, leftOut: 0 });
  const { leftOut } = toldInShort(s, 3000);
  assert.ok(leftOut > 0 && leftOut < 30, String(leftOut));
  const told = renderLog(s, 3000);
  assert.ok(!told.includes(`${leftOut - 1} xxx`) && told.includes(`${leftOut} xxx`), 'the count is what was left out');
  const view = { me: { id: 'karl' }, session: { people: [], items: [], passing: { decisions: 0, how: false, shortBefore: null, leftOut: 3 } } };
  assert.deepEqual(passFacts(view, { id: 'sam', name: 'Sam' }).facts.at(-1), {
    text: 'The conversation, without its start', more: 'The oldest messages are left out (about 3). Put what must not be lost in Decisions',
  });
});

test('no answer to my request: whether their AI is seen working', () => {
  const now = Date.parse('2026-12-10T10:00:00.000Z');
  const view = (watch) => ({ me: { id: 'karl' }, session: { holder: 'sam', people: [{ id: 'sam', name: 'Sam' }], items: [], watch } });
  const seen = (ms) => ({ by: 'sam', seen: new Date(now - ms).toISOString(), tool: 'claude' });
  assert.deepEqual(takeWords(view(seen(5000)), now), {
    working: true, title: "Sam's Claude is still working.", line: 'Sam has not answered yet. It is best to wait.', button: 'Take control anyway',
  });
  for (const watch of [null, seen(120000), { ...seen(1000), by: 'karl' }]) assert.equal(takeWords(view(watch), now).title, 'No answer from Sam.');
});
