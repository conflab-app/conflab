// The engine: the model, joining, reviewed commits, what a turn shares, and changes from outside Conflab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git, headSha } from '../src/git.mjs';
import { refresh, update } from '../src/store.mjs';
import { sharedLog } from '../src/memory.mjs';
import * as rules from '../src/rules.mjs';
import { loadLocal } from '../src/local.mjs';
import { bannerFor } from '../public/render.js';
import { ConflabError } from '../src/errors.mjs';
import {
  cost, setup, runs, argAfter, outsideCommit, dataText, until, gate, exists, items, lastItem, prompt,
  startAll, kinds, tip, parentsOf,
} from './helpers/engine.mjs';

test('the model: my own choice, kept in local.json, passed to my next run only', async () => {
  const w = await setup(['Karl', 'Tobias']);
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Models');
    assert.equal(A.view().model, null);
    await prompt(A, 'one');
    assert.ok(!runs(w.logs[0])[0].argv.includes('--model'), 'Default passes no --model');

    const v = await A.setModel('sonnet');
    assert.equal(v.model, 'sonnet');
    assert.equal((await loadLocal(w.world.clones[0])).model, 'sonnet');
    await prompt(A, 'two');
    assert.equal(argAfter(runs(w.logs[0])[1].argv, '--model'), 'sonnet');

    // Never shared: not in the other person's view, nor on the data branch.
    await B.tick();
    assert.equal(B.view().model, null);
    assert.ok(!(await dataText(w.world.clones[0], id)).includes('sonnet'));

    // A fresh start of Conflab keeps it.
    const again = w.engine(0);
    await again.init();
    assert.equal(again.view().model, 'sonnet');
    again.close();

    for (const bad of ['claude-opus-5-5', 'Sonnet', '', 3, undefined]) {
      await assert.rejects(A.setModel(bad), (err) => err instanceof ConflabError && err.code === 'bad-input' && /Opus, Sonnet, Haiku or Fable/.test(err.message));
    }
    assert.equal(A.view().model, 'sonnet');

    // A run in progress keeps the model it started with; Default (null) clears it.
    const g = gate(w, 0);
    await A.sendPrompt('three');
    assert.equal((await A.setModel(null)).model, null);
    g.open();
    await A.idle();
    assert.equal(argAfter(runs(w.logs[0])[2].argv, '--model'), 'sonnet');
    await prompt(A, 'four');
    assert.ok(!runs(w.logs[0])[3].argv.includes('--model'));
    assert.equal((await loadLocal(w.world.clones[0])).model, null);
  } finally { await w.close(); }
});

test('joining needs a clean folder and a free name', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await A.init();
    await A.startSession('Join');
    await B.init();
    const stray = path.join(w.world.clones[1], 'stray.txt');
    await fsp.writeFile(stray, 'x');
    await assert.rejects(B.joinSession('join'), {
      code: 'dirty', message: 'This folder has 1 new file that is not saved in Git yet: "stray.txt".',
    });
    await fsp.rm(stray);
    const B2 = w.engine(1, { nameOverride: 'KARL' });
    await B2.init();
    await assert.rejects(B2.joinSession('join'), {
      code: 'same-name', message: 'Someone called KARL is already in this session.',
    });
  } finally { await w.close(); }
});

test('ahead: a holder must review and confirm manual commits, followers can only set aside', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const id = await startAll(w, 'Ahead');
    const commit = async (root, file) => {
      await fsp.writeFile(path.join(root, file), file);
      await git(root, ['add', file]);
      await git(root, ['commit', '-m', file]);
      return headSha(root);
    };

    const original = await headSha(rootA);
    const x = await commit(rootA, 'x.txt');
    await A.tick();
    assert.equal(A.view().session.commit, original.slice(0, 7));
    assert.equal(A.view().session.step.reason, 'local-commits');
    assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim(), original);
    await assert.rejects(A.startSession('Other'), { code: 'dirty' });
    const { review } = await A.reviewWork();
    assert.equal(review.head, x);
    assert.deepEqual(review.files, ['x.txt']);
    await A.publishWork(review);
    assert.equal(A.view().session.commit, x.slice(0, 7));
    assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim(), x);
    assert.deepEqual(items(A).map((e) => [e.kind, e.hand, e.commits[0].subject]), [['outside', true, 'x.txt']]);
    assert.equal(A.view().session.canPrompt, true);

    // Even an unanswered prompt is not consent to publish a manual commit.
    sharedLog.record({ local: A.local, sessionId: id, stint: 1, claudeSessionId: '0b5c8a7e-1111-4222-8333-944445555666' });
    await update(rootA, id, (s) => rules.prompt(s, 'karl', 'cut short', w.now(), A.copy), { author: { id: 'karl', name: 'Karl' } });
    const y = await commit(rootA, 'y.txt');
    await A.tick();
    assert.deepEqual(items(A).map((e) => e.kind), ['outside', 'prompt', 'stopped']);
    assert.equal(A.view().session.commit, x.slice(0, 7));
    assert.equal(await headSha(rootA), y);
    assert.equal(A.view().session.controlTaken, true);
    await A.setAside();
    assert.equal((await loadLocal(rootA)).sessions[id].claude, null);
    await prompt(A, 'next');
    assert.equal(argAfter(runs(w.logs[0]).at(-1).argv, '--resume'), null);
    const after = (await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim();

    await B.tick();
    assert.equal(B.view().session.step.inStep, true);
    await commit(rootB, 'z.txt');
    await B.tick();
    assert.equal(B.view().session.step.reason, 'local-commits');
    assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim(), after);
    // The same when the step is worked out by an action (joining again from a restart).
    const B2 = w.engine(1);
    await B2.init();
    await B2.joinSession(id);
    assert.equal(B2.view().session.step.reason, 'local-commits');
  } finally { await w.close(); }
});

test('a reviewed share whose session changes before the push leaves the shared code branch alone', async () => {
  const w = await setup(['Karl', 'Karl again']);
  try {
    await git(w.world.clones[1], ['config', 'user.name', 'Karl']);
    const id = await startAll(w, 'Race');
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const base = await headSha(rootA);
    await fsp.writeFile(path.join(rootA, 'x.txt'), 'reviewed');
    await A.tick();
    const { review } = await A.reviewWork();
    assert.deepEqual(review.files, ['x.txt']);
    // After the review is checked and before the push, another Conflab under my name sends a prompt.
    const original = A.prepareReview.bind(A);
    A.prepareReview = async (...args) => {
      const r = await original(...args);
      await update(rootB, id, (s) => rules.prompt(s, 'karl', 'sent elsewhere', w.now(), B.copy), { author: { id: 'karl', name: 'Karl' } });
      return r;
    };
    await assert.rejects(A.publishWork(review), { code: 'not-allowed', message: /your reviewed changes were not shared\. They are saved on this computer: review them again, then share\./ });
    assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim(), base,
      'the reviewed commit is not on the shared code branch');
    assert.equal((await git(rootA, ['show', '-s', '--format=%s', 'HEAD'])).stdout.trim(), 'conflab: Share x.txt', 'the commit stays here');
  } finally { await w.close(); }
});

test('a reviewed share stopped because control went away and came back says what happened to the reviewed changes (not the generic message)', async () => {
  const w = await setup();
  try {
    const id = await startAll(w, 'Race stint');
    const [A] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const base = await headSha(rootA);
    await fsp.writeFile(path.join(rootA, 'x.txt'), 'reviewed');
    await A.tick();
    const { review } = await A.reviewWork();
    // After the review is checked: a Pass to Tobias and back, made from his copy (a new stint).
    const original = A.prepareReview.bind(A);
    A.prepareReview = async (...args) => {
      const r = await original(...args);
      await update(rootB, id, (s) => rules.pass(s, 'karl', 'tobias', '', s.state.codeCommit, w.now()), { author: { id: 'karl', name: 'Karl' } });
      await update(rootB, id, (s) => rules.pass(s, 'tobias', 'karl', '', s.state.codeCommit, w.now()), { author: { id: 'tobias', name: 'Tobias' } });
      return r;
    };
    await assert.rejects(A.publishWork(review), { code: 'not-allowed', message: /^The session changed while you were sharing \(a new message, or a change of control\), so your reviewed changes were not shared\./ });
    assert.equal(await tip(w, id), base);
  } finally { await w.close(); }
});

test('queued pass and seen actions cannot follow a join into another session', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'First');
    await A.startSession('Second');
    await B.joinSession('second');
    await prompt(A, 'second only');
    await A.joinSession('first');
    const joining = A.joinSession('second');
    await Promise.all([joining,
      assert.rejects(A.pass('tobias', 'first only'), { code: 'session-changed' }),
      assert.rejects(A.markSeen(2), { code: 'session-changed' }),
    ]);
    assert.equal(A.view().session.id, 'second');
    assert.equal(A.view().session.iAmHolder, true);
    assert.equal(A.view().session.lastSeenSeq, 0);
    assert.deepEqual(kinds(items(A)), ['prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});

test('an interrupted Conflab save resumes only the exact recorded commit after restart', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    const id = await startAll(w, 'Recovery');
    const g = gate(w, 0);
    await A.sendPrompt('write [[write recovery.txt yes]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    g.open();
    await A.idle();
    const saved = await headSha(root);
    assert.equal((await loadLocal(root)).sessions[id].pendingCommit.sha, saved);
    A.close();
    await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
    const K = w.engine(0);
    await K.init();
    await K.tick();
    assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim(), saved);
    assert.equal(K.view().session.commit, saved.slice(0, 7));
    assert.equal(lastItem(K).kind, 'stopped');
    assert.equal((await loadLocal(root)).sessions[id].pendingCommit, undefined);
    assert.equal(K.view().session.canPrompt, true);
  } finally { await w.close(); }
});

test('a turn shares what its commands changed in files Git has (npm\'s lock file), and what they deleted, with the edit tool\'s; the next prompt and Pass need no review, and the teammate gets all four', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const id = await startAll(w, 'Commands');
    await prompt(A, 'seed [[write package.json {}]] [[write package-lock.json {}]] [[write old.txt bye]]');
    await B.tick();
    await prompt(A, 'install [[write app.js 1]] [[cmdwrite package.json {"dependencies":{}}]] [[cmdwrite package-lock.json {"a":1}]] [[cmdrm old.txt]]');
    const ref = `conflab/${id}`;
    assert.equal(lastItem(A).kind, 'reply');
    assert.deepEqual(lastItem(A).files, ['app.js', 'old.txt', 'package-lock.json', 'package.json']);
    const shown = (await git(w.world.remote, ['show', '--name-status', '--format=%P', ref])).stdout.trim().split('\n');
    assert.deepEqual(shown.slice(1).filter(Boolean).sort(), ['A\tapp.js', 'D\told.txt', 'M\tpackage-lock.json', 'M\tpackage.json']);
    assert.equal(shown[0], (await git(w.world.remote, ['rev-parse', `${ref}~1`])).stdout.trim(), 'one commit on the turn\'s start');
    assert.equal((await git(rootA, ['status', '--porcelain'])).stdout, '');
    assert.equal(A.view().session.canPrompt, true);
    assert.equal(A.view().session.canReview, false);
    await B.tick();
    assert.equal(fs.existsSync(path.join(rootB, 'old.txt')), false);
    assert.equal(await fsp.readFile(path.join(rootB, 'package.json'), 'utf8'), '{"dependencies":{}}');
    assert.equal(await fsp.readFile(path.join(rootB, 'package-lock.json'), 'utf8'), '{"a":1}');
    assert.equal(await fsp.readFile(path.join(rootB, 'app.js'), 'utf8'), '1');
    await A.pass('tobias');
    await B.tick();
    assert.equal(B.view().session.iAmHolder, true);
  } finally { await w.close(); }
});

test('a turn with only a command\'s change is shared, not taken as a turn without changes', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Only commands');
    await prompt(A, 'format [[cmdwrite README.md formatted]]');
    assert.deepEqual(lastItem(A).files, ['README.md']);
    assert.match(lastItem(A).commit, /^[0-9a-f]{7}$/);
    assert.equal((await git(w.world.remote, ['show', `conflab/${id}:README.md`])).stdout, 'formatted');
    assert.equal(A.view().session.canPrompt, true);
  } finally { await w.close(); }
});

test('a folder that is a git repository of its own, made during a turn: asked about, shared after a review, not taken as a conflict', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    const id = await startAll(w, 'Nested');
    const g = gate(w, 0);
    await A.sendPrompt('vendor a library [[write app.js 1]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    // What a command such as `git clone` into the folder leaves: status lists `vendor/lib/`.
    const inner = path.join(root, 'vendor', 'lib');
    await fsp.mkdir(inner, { recursive: true });
    await fsp.writeFile(path.join(inner, 'a.txt'), 'a');
    const env = { GIT_AUTHOR_NAME: 'Bob', GIT_AUTHOR_EMAIL: 'bob@example.com', GIT_COMMITTER_NAME: 'Bob', GIT_COMMITTER_EMAIL: 'bob@example.com' };
    await git(inner, ['init', '-q']);
    await git(inner, ['add', 'a.txt']);
    await git(inner, ['commit', '-q', '-m', 'inner'], { env });
    g.open();
    await A.idle();
    assert.equal(lastItem(A).kind, 'reply');
    assert.deepEqual(lastItem(A).files, ['app.js']);
    assert.deepEqual(A.view().session.step.own.rows.map((r) => [r.name, r.files, r.held]), [['vendor/lib/', 1, true]]);
    const { review } = await A.reviewWork(['vendor/lib/']);
    await A.publishWork(review);
    const tree = (await git(w.world.remote, ['ls-tree', `conflab/${id}`, 'vendor/lib'])).stdout;
    assert.match(tree, /^160000 commit [0-9a-f]{40}\tvendor\/lib\n$/);
    assert.equal(A.view().session.canPrompt, true);
  } finally { await w.close(); }
});

test('changes pushed to the session code from outside Conflab while nobody works: the holder takes them in with one line, both folders move on, the next turn is shared on top', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const id = await startAll(w, 'Outside idle');
    await prompt(A, 'first [[write a.txt 1]]');
    await B.tick();
    const before = await tip(w, id);
    const web = await outsideCommit(w, id, { 'web.txt': 'from the website' });
    // The watcher does not take them in: only the holder does.
    await B.tick();
    assert.equal(await headSha(rootB), before);
    assert.equal(lastItem(B).kind, 'reply');
    await A.tick();
    assert.equal(lastItem(A).kind, 'outside');
    assert.deepEqual(lastItem(A).commits, [{ name: 'Robin Web', subject: 'Edited on the website' }]);
    assert.equal(lastItem(A).count, 1);
    assert.equal(await headSha(rootA), web);
    assert.equal(A.view().session.step.inStep, true);
    await B.tick();
    assert.equal(lastItem(B).kind, 'outside');
    assert.equal(await headSha(rootB), web);
    assert.equal(await fsp.readFile(path.join(rootB, 'web.txt'), 'utf8'), 'from the website');
    // The next turn is shared on top, as usual.
    await prompt(A, 'second [[write b.txt 2]]');
    assert.equal(lastItem(A).kind, 'reply');
    assert.deepEqual(lastItem(A).files, ['b.txt']);
    assert.deepEqual(await parentsOf(w.world.remote, await tip(w, id)), [web]);
    await B.tick();
    assert.equal(await fsp.readFile(path.join(rootB, 'b.txt'), 'utf8'), '2');
    // Nothing new: the holder's tick costs what it did.
    const c = await cost(() => A.tick());
    assert.deepEqual([c.git, c.network], [4, 1]);
  } finally { await w.close(); }
});

test('a turn whose push is refused because changes came in from outside meanwhile, in other files, is put on top of them and shared; the teammate gets both', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const id = await startAll(w, 'Outside during a turn');
    const start = await tip(w, id);
    const g = gate(w, 0);
    await A.sendPrompt('work [[write a.txt from Claude]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    const one = await outsideCommit(w, id, { 'web.txt': 'one' }, { message: 'First web edit' });
    const two = await outsideCommit(w, id, { 'web.txt': 'two' }, { message: 'Second web edit', name: 'Sam Editor' });
    g.open();
    await A.idle();
    assert.equal(A.view().error, null);
    const shared = await tip(w, id);
    assert.deepEqual(await parentsOf(w.world.remote, shared), [two], 'the turn sits on the outside changes');
    assert.deepEqual(await parentsOf(w.world.remote, two), [one]);
    assert.deepEqual(await parentsOf(w.world.remote, one), [start]);
    assert.deepEqual(items(A).slice(-3).map((i) => i.kind), ['prompt', 'outside', 'reply']);
    assert.deepEqual(items(A).at(-2).commits, [{ name: 'Sam Editor', subject: 'Second web edit' }, { name: 'Robin Web', subject: 'First web edit' }]);
    assert.deepEqual(lastItem(A).files, ['a.txt'], 'the turn\'s own files');
    assert.equal(lastItem(A).commit, shared.slice(0, 7));
    assert.equal(lastItem(A).error, '');
    assert.equal(await headSha(rootA), shared);
    assert.equal((await git(rootA, ['status', '--porcelain'])).stdout, '');
    assert.equal(A.view().session.canPrompt, true);
    await B.tick();
    assert.equal(await headSha(rootB), shared);
    assert.equal(await fsp.readFile(path.join(rootB, 'web.txt'), 'utf8'), 'two');
    assert.equal(await fsp.readFile(path.join(rootB, 'a.txt'), 'utf8'), 'from Claude');
  } finally { await w.close(); }
});

test('a turn put on top of changes from outside keeps its files byte for byte: a file that is not UTF-8 reaches the shared code, this folder and the teammate as written', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const id = await startAll(w, 'Outside bytes');
    const latin1 = Buffer.from('caf\u00e9 cr\u00e8me\n', 'latin1');
    const g = gate(w, 0);
    await A.sendPrompt('work [[write a.txt from Claude]] [[write menu.txt x]]');
    // Written, not only there: the x would land on top of these bytes.
    await until(() => fs.existsSync(path.join(rootA, 'menu.txt')) && fs.readFileSync(path.join(rootA, 'menu.txt'), 'utf8') === 'x', 'the run');
    await fsp.writeFile(path.join(rootA, 'menu.txt'), latin1);
    await outsideCommit(w, id, { 'web.txt': 'web' });
    g.open();
    await A.idle();
    assert.equal(lastItem(A).error, '');
    assert.deepEqual(lastItem(A).files, ['a.txt', 'menu.txt']);
    const shared = (await git(w.world.remote, ['cat-file', 'blob', `conflab/${id}:menu.txt`], { raw: true })).stdout;
    assert.deepEqual(shared, latin1);
    assert.deepEqual(await fsp.readFile(path.join(rootA, 'menu.txt')), latin1);
    await B.tick();
    assert.deepEqual(await fsp.readFile(path.join(rootB, 'menu.txt')), latin1);
  } finally { await w.close(); }
});

test('a turn put on top of an outside merge: shared, the merge kept as it is', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Outside merge');
    const start = await tip(w, id);
    const g = gate(w, 0);
    await A.sendPrompt('work [[write a.txt from Claude]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    const side = await outsideCommit(w, id, { 'side.txt': 'side' }, { message: 'Side work', move: false });
    const main = await outsideCommit(w, id, { 'web.txt': 'web' }, { message: 'Web work' });
    const merge = await outsideCommit(w, id, { 'side.txt': 'side' }, { message: 'Merge side work', parents: [main, side] });
    g.open();
    await A.idle();
    const shared = await tip(w, id);
    assert.deepEqual(await parentsOf(w.world.remote, shared), [merge]);
    assert.deepEqual(await parentsOf(w.world.remote, merge), [main, side]);
    assert.equal(items(A).at(-2).count, 3);
    assert.equal(lastItem(A).kind, 'reply');
    assert.notEqual(start, shared);
  } finally { await w.close(); }
});

test('a turn whose push is refused because the same place was changed from outside: nothing is pushed, the folder is as the turn left it, and the commands the reply gives, run as written, lead to Review and Share', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const id = await startAll(w, 'Outside same place');
    await prompt(A, 'seed [[write same.txt one]]');
    await B.tick();
    const base = await tip(w, id);
    const g = gate(w, 0);
    await A.sendPrompt('edit [[write same.txt from Claude]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    const web = await outsideCommit(w, id, { 'same.txt': 'from the website' });
    g.open();
    await A.idle();
    assert.equal(await tip(w, id), web, 'nothing pushed');
    const mine = await headSha(rootA);
    assert.deepEqual(await parentsOf(rootA, mine), [base], 'the turn\'s commit, on the turn\'s start');
    assert.equal((await git(rootA, ['show', `${mine}:same.txt`])).stdout, 'from Claude');
    assert.equal(await fsp.readFile(path.join(rootA, 'same.txt'), 'utf8'), 'from Claude');
    assert.equal((await git(rootA, ['status', '--porcelain'])).stdout, '');
    assert.equal(fs.existsSync(path.join(rootA, '.git', 'CHERRY_PICK_HEAD')), false);
    assert.equal((await git(rootA, ['branch', '--show-current'])).stdout.trim(), `conflab/${id}`);
    assert.deepEqual(items(A).slice(-3).map((i) => i.kind), ['prompt', 'outside', 'reply']);
    const said = lastItem(A).error;
    assert.match(said, /^Someone changed this session's code outside Conflab, in the same place Claude just changed\. Claude's changes from this turn are saved on this computer but not shared\./);
    assert.match(said, new RegExp(`Set my changes aside and catch up: Claude's changes from this turn stay on this computer under the name conflab-aside/${id}-<date and time>, they are not shared`));
    assert.deepEqual([lastItem(A).files, lastItem(A).commit], [[], '']);
    assert.equal(A.view().session.commit, web.slice(0, 7), 'the session\'s code is what came in');
    assert.equal(A.view().session.saveFailed, false);
    assert.equal(A.view().session.step.reason, 'local-commits');
    assert.equal(A.view().session.canPrompt, false);
    assert.equal(A.view().session.canReview, false);
    await B.tick();
    assert.equal(await headSha(rootB), web);

    // The way out, by hand: exactly the commands the reply gives, as written. The page's banner
    // gives the same ones.
    const commands = [...said.matchAll(/"(git [^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(commands, [`git pull --no-rebase --no-edit origin conflab/${id}`, 'git commit -a --no-edit']);
    assert.deepEqual([...bannerFor(A.view()).text.matchAll(/"(git [^"]+)"/g)].map((m) => m[1]), commands);
    const run = (command) => git(rootA, command.split(' ').slice(1), { allowFail: true });
    const pulled = await run(commands[0]);
    assert.notEqual(pulled.code, 0);
    assert.match(pulled.stdout, /CONFLICT \(content\): Merge conflict in same\.txt/);
    assert.match(pulled.stdout, /Automatic merge failed/);
    assert.match(await fsp.readFile(path.join(rootA, 'same.txt'), 'utf8'), /^<<<<<<< [^]*>>>>>>> /m);
    await A.tick();
    assert.equal(A.view().session.canReview, false, 'not while Git is combining');
    await assert.rejects(A.reviewWork(), (err) => /run "git commit -a --no-edit" in this folder: it saves the combined files\. Or run "git merge --abort"/.test(err.message));
    await fsp.writeFile(path.join(rootA, 'same.txt'), 'from Claude and the website');
    assert.equal((await run(commands[1])).code, 0);
    await A.tick();
    assert.equal(A.view().session.canReview, true);
    assert.equal(A.view().session.step.ahead, true);
    assert.doesNotMatch(bannerFor(A.view()).text, /git /, 'nothing more to run');
    const { review } = await A.reviewWork();
    assert.ok(review.files.includes('same.txt'));
    await A.publishWork(review);
    assert.equal(await tip(w, id), await headSha(rootA));
    assert.equal(A.view().session.canPrompt, true);
    await B.tick();
    assert.equal(await fsp.readFile(path.join(rootB, 'same.txt'), 'utf8'), 'from Claude and the website');
  } finally { await w.close(); }
});

test('a turn whose changes would be moved over an ignored file of the person\'s own that came in from outside: nothing is pushed, the file is kept, and the reply names it', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [rootA] = w.world.clones;
    const id = await startAll(w, 'Outside ignored');
    await prompt(A, 'ignore [[write .gitignore local.cfg]]');
    await fsp.writeFile(path.join(rootA, 'local.cfg'), 'MY SECRET');
    const g = gate(w, 0);
    await A.sendPrompt('edit [[write a.txt from Claude]]');
    await until(() => runs(w.logs[0]).length === 2, 'the run');
    const web = await outsideCommit(w, id, { 'local.cfg': 'theirs' }, { message: 'Track the settings' });
    g.open();
    await A.idle();
    assert.equal(await fsp.readFile(path.join(rootA, 'local.cfg'), 'utf8'), 'MY SECRET');
    assert.equal(await tip(w, id), web, 'nothing pushed');
    assert.equal((await git(rootA, ['show', '-s', '--format=%s', 'HEAD'])).stdout.trim().startsWith('conflab:'), true, 'the folder is at the turn\'s commit');
    const said = lastItem(A).error;
    assert.match(said, /^Someone changed this session's code outside Conflab, and their changes include files that are your own files in this folder, not part of the session's code: "local\.cfg"\. Conflab did not touch them\./);
    assert.doesNotMatch(said, /same place/);
    assert.deepEqual([lastItem(A).files, lastItem(A).commit], [[], '']);
    // Set aside keeps the file too, and the folder takes the session's code.
    const r = await A.setAside();
    assert.equal(r.aside.stashed, true);
    assert.ok(r.aside.branch.startsWith(`conflab-aside/${id}-`));
    assert.equal(await headSha(rootA), web);
    assert.equal((await git(rootA, ['show', 'stash@{0}^3:local.cfg'])).stdout, 'MY SECRET');
    // The way back: the session's copy stays, and the person's is beside it.
    const { brought } = await A.bringBack();
    assert.deepEqual(brought.copies, [{ of: 'local.cfg', name: 'local (Karl).cfg', kept: true }]);
    assert.equal(await fsp.readFile(path.join(rootA, 'local.cfg'), 'utf8'), 'theirs');
    assert.equal(await fsp.readFile(path.join(rootA, 'local (Karl).cfg'), 'utf8'), 'MY SECRET');
  } finally { await w.close(); }
});

// N-1, R-1: the outside changes touch the same place as the turn AND start tracking a file this
// folder ignores. Every text is followed literally at each stage: before the pull (the reply, the
// banner and Review's refusal name the file, to move out first); after the pull stopped on the
// clash (Git has written the session's copy of the file: the banner, Review's and Share's
// refusals say how to finish or cancel, and never name that copy as the person's); after the
// commit (Review, then Share). At the end the session's code still has the outside change's file,
// and the person's own copy is byte for byte where they moved it.
test('a turn not shared because of changes from outside that also bring in a file this folder ignores: every printed text, followed as written at each stage, keeps both the person\'s file and the session\'s', async () => {
  const w = await setup(['Karl']);
  const away = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-moved-'));
  try {
    const [A] = w.engines;
    const [rootA] = w.world.clones;
    const id = await startAll(w, 'Outside ignored same place');
    await prompt(A, 'seed [[write .gitignore local.cfg]] [[write same.txt one]]');
    const secret = Buffer.from('MY SECRET \u00e9\r\n\u0000end', 'latin1');
    await fsp.writeFile(path.join(rootA, 'local.cfg'), secret);
    const g = gate(w, 0);
    await A.sendPrompt('edit [[write same.txt from Claude]]');
    await until(() => runs(w.logs[0]).length === 2, 'the run');
    const web = await outsideCommit(w, id, { 'same.txt': 'from the website', 'local.cfg': 'theirs' });
    g.open();
    await A.idle();
    assert.equal(await tip(w, id), web, 'nothing pushed');
    assert.deepEqual(await fsp.readFile(path.join(rootA, 'local.cfg')), secret);
    const commandsIn = (text) => [...text.matchAll(/"(git [^"]+)"/g)].map((m) => m[1]);
    const namedIn = (text) => {
      const at = text.indexOf('first move these files of yours out of this folder: ');
      return at < 0 ? [] : [...text.slice(at).split('. ')[0].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    };

    // Stage 1, before the pull.
    const said = lastItem(A).error;
    assert.match(said, /^Someone changed this session's code outside Conflab, in the same place Claude just changed\./);
    assert.ok(said.includes('To share them, first move these files of yours out of this folder: "local.cfg". '), said);
    assert.ok(said.includes('the next command will write over yours.'), 'it is ignored: "will"');
    assert.ok(said.indexOf('"local.cfg"') < said.indexOf('"git pull'), 'before the first command');
    const commands = commandsIn(said);
    assert.deepEqual(commands, [`git pull --no-rebase --no-edit origin conflab/${id}`, 'git commit -a --no-edit']);
    await A.tick();
    const banner = bannerFor(A.view()).text;
    assert.deepEqual(namedIn(banner), ['local.cfg']);
    assert.deepEqual(commandsIn(banner), commands);
    await assert.rejects(A.reviewWork(), (err) => namedIn(err.message).join() === 'local.cfg'
      && err.message.indexOf('"local.cfg"') < err.message.indexOf('"git pull'));
    const named = namedIn(said);
    assert.deepEqual(named, ['local.cfg']);
    for (const f of named) await fsp.rename(path.join(rootA, f), path.join(away, f));
    const run = (command) => git(rootA, command.split(' ').slice(1), { allowFail: true });
    const pulled = await run(commands[0]);
    assert.notEqual(pulled.code, 0);
    assert.match(pulled.stdout, /Automatic merge failed/);

    // Stage 2, Git stopped on the clash: it has written the session's local.cfg. Nothing names it
    // as the person's; every text says how to finish or cancel.
    assert.equal(await fsp.readFile(path.join(rootA, 'local.cfg'), 'utf8'), 'theirs');
    await A.tick();
    const busy = bannerFor(A.view()).text;
    assert.deepEqual(namedIn(busy), [], busy);
    assert.match(busy, /Git is still combining changes in this folder\./);
    assert.deepEqual(commandsIn(busy), ['git commit -a --no-edit', 'git merge --abort']);
    await assert.rejects(A.reviewWork(), (err) => /Git is still combining changes/.test(err.message) && namedIn(err.message).length === 0);
    await assert.rejects(A.publishWork({}), (err) => /Git is still combining changes/.test(err.message) && namedIn(err.message).length === 0);
    // As the banner says: the files as they should be, then its first command.
    await fsp.writeFile(path.join(rootA, 'same.txt'), 'from Claude and the website');
    assert.equal((await run(commandsIn(busy)[0])).code, 0);

    // Stage 3, after the commit: Review, then Share.
    await A.tick();
    assert.equal(A.view().session.canReview, true);
    assert.deepEqual(commandsIn(bannerFor(A.view()).text), [], 'nothing more to run');
    const { review } = await A.reviewWork();
    assert.equal((await git(rootA, ['show', 'HEAD:local.cfg'])).stdout, 'theirs', 'the saved combine keeps the session\'s file');
    await A.publishWork(review);
    assert.equal(await tip(w, id), await headSha(rootA));
    // The session's code keeps the outside change's file; the person's copy is where they put it.
    assert.equal((await git(w.world.remote, ['show', `refs/heads/conflab/${id}:local.cfg`])).stdout, 'theirs');
    assert.equal((await git(w.world.remote, ['show', `refs/heads/conflab/${id}:same.txt`])).stdout, 'from Claude and the website');
    assert.deepEqual(await fsp.readFile(path.join(away, 'local.cfg')), secret);
    assert.equal(await fsp.readFile(path.join(rootA, 'local.cfg'), 'utf8'), 'theirs');
  } finally {
    await w.close();
    await fsp.rm(away, { recursive: true, force: true });
  }
});

// Conflab closed at each point of a turn put on top of changes from outside, then started again:
// the folder, its index and its branch are as before the move (at the turn's commit) or as after it
// (at the replayed one), never in between; nothing of the turn is lost; and the session ends right.
// Closed: the old engine is frozen there for good (a git hook that waits, or a persist that never
// ends), and a new one opens the same folder.
test('Conflab closed between any two steps of putting a turn on top of changes from outside: the folder is fully before or fully after, and a restart ends the session right', async () => {
  const points = [
    // [name, how the old engine is frozen, the ref a git hook waits on and how many of its updates pass first]
    ['after the outside changes are fetched, before the replay', 'hook', 'remote', 0],
    ['after the folder moved, before it is noted', 'hook', 'branch', 1],
    ['after it is noted, before the push', 'persist'],
    ['after the push, before the reply is logged', 'hook', 'remote', 1],
  ];
  for (const [name, how, which, skip] of points) {
    const w = await setup(['Karl']);
    const release = path.join(w.world.base, 'release');
    try {
      const [A] = w.engines;
      const [rootA] = w.world.clones;
      const id = await startAll(w, 'Closed midway');
      const base = await tip(w, id);
      const frozen = path.join(w.world.base, 'frozen');
      const skipFile = path.join(w.world.base, 'freeze-skip');
      const ref = which === 'branch' ? `refs/heads/conflab/${id}` : `refs/remotes/origin/conflab/${id}`;
      const sh = (p) => p.split(path.sep).join('/');
      fs.writeFileSync(path.join(rootA, '.git', 'hooks', 'reference-transaction'), `#!/bin/sh
[ "$1" = committed ] || { cat > /dev/null; exit 0; }
hit=0
while read old new ref; do [ "$ref" = "${ref}" ] && hit=1; done
[ $hit = 1 ] && [ -f "${sh(skipFile)}" ] || exit 0
n=$(cat "${sh(skipFile)}")
if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${sh(skipFile)}"; exit 0; fi
rm -f "${sh(skipFile)}"
: > "${sh(frozen)}"
while [ ! -f "${sh(release)}" ]; do sleep 0.05; done
exit 0
`, { mode: 0o755 });
      const g = gate(w, 0);
      await A.sendPrompt('edit [[write a.txt from Claude]]');
      await until(() => runs(w.logs[0]).length === 1, 'the run');
      const web = await outsideCommit(w, id, { 'web.txt': 'web' });
      if (how === 'hook') fs.writeFileSync(skipFile, String(skip));
      else {
        const persist = A.persist.bind(A);
        A.persist = function () {
          if (!this.local.sessions?.[id]?.pendingCommit?.outside) return persist();
          return persist().then(async () => {
            fs.writeFileSync(frozen, '');
            await until(() => fs.existsSync(release), 'the end of the test', 600000);
            throw new Error('closed');
          });
        };
      }
      g.open();
      await until(() => fs.existsSync(frozen), `frozen ${name}`);
      A.close();
      process.stderr.write(`closed ${name}\n`);

      // The folder as Conflab left it.
      const head = await headSha(rootA);
      const parents = await parentsOf(rootA, head);
      assert.ok(parents[0] === base || parents[0] === web, `${name}: at the turn's commit or at the replayed one`);
      assert.equal((await git(rootA, ['status', '--porcelain'])).stdout, '', `${name}: files and index as the commit`);
      assert.equal((await git(rootA, ['branch', '--show-current'])).stdout.trim(), `conflab/${id}`, name);
      for (const f of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'index.lock']) assert.equal(fs.existsSync(path.join(rootA, '.git', f)), false, `${name}: ${f}`);
      assert.equal((await git(rootA, ['show', `${head}:a.txt`])).stdout, 'from Claude', `${name}: the turn's work is here`);

      // Started again.
      const A2 = w.engine(0);
      await A2.init();
      await A2.tick();
      await A2.tick();
      const log = (await refresh(rootA, id)).log;
      const kinds2 = log.map((e) => e.kind);
      assert.equal(kinds2.filter((k) => k === 'outside').length, 1, `${name}: one line about the outside changes`);
      assert.ok(['stopped', 'reply'].includes(kinds2.at(-1)) || kinds2.at(-1) === 'outside', `${name}: the turn has ended`);
      assert.equal(rules.hasUnansweredPrompt(await refresh(rootA, id)), false, `${name}: no prompt left waiting`);
      const remote = await tip(w, id);
      const here = await headSha(rootA);
      if (remote === web) {
        // Not shared: the turn's commit is still in this folder, to review or set aside.
        assert.equal((await git(rootA, ['show', `${here}:a.txt`])).stdout, 'from Claude', `${name}: kept here`);
        assert.equal(A2.view().session.step.inStep, false, name);
      } else {
        // Shared: on top of the outside changes, and this folder is at it.
        assert.deepEqual(await parentsOf(w.world.remote, remote), [web], name);
        assert.equal((await git(w.world.remote, ['show', `${remote}:a.txt`])).stdout, 'from Claude', name);
        assert.equal(here, remote, `${name}: this folder is at what was shared`);
        assert.equal(A2.view().session.step.inStep, true, name);
        assert.equal(A2.view().session.commit, remote.slice(0, 7), name);
      }
    } finally {
      fs.writeFileSync(release, '');
      await w.close();
    }
  }
});

test('a turn that edited a file deleted from outside meanwhile, or added one added from outside too, is not shared; setting it aside lets the session go on', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [rootA] = w.world.clones;
    const id = await startAll(w, 'Outside delete');
    await prompt(A, 'seed [[write gone.txt one]]');
    for (const [turn, outside] of [
      ['edit [[write gone.txt two]]', { 'gone.txt': null }],
      ['add [[write new.txt mine]]', { 'new.txt': 'theirs' }],
    ]) {
      const g = gate(w, 0, `gate-${turn.length}`);
      await A.sendPrompt(turn);
      await until(() => runs(w.logs[0]).length === items(A).filter((i) => i.kind === 'prompt').length, 'the run');
      const web = await outsideCommit(w, id, outside);
      g.open();
      await A.idle();
      assert.equal(await tip(w, id), web);
      assert.match(lastItem(A).error, /in the same place Claude just changed\. Claude's changes from this turn are saved on this computer but not shared\./);
      assert.equal(A.view().session.step.reason, 'local-commits');
      const r = await A.setAside();
      assert.ok(r.aside.branch.startsWith(`conflab-aside/${id}-`), 'the turn\'s commit is kept on this computer, under the name the reply gives');
      assert.equal(await headSha(rootA), web);
      assert.equal(A.view().session.canPrompt, true);
    }
  } finally { await w.close(); }
});

test('a push refused because the code branch was rewritten is not taken for changes from outside', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [rootA] = w.world.clones;
    const id = await startAll(w, 'Not outside');
    await prompt(A, 'seed [[write a.txt 1]]');
    const seeded = await tip(w, id);
    const [older] = await parentsOf(w.world.remote, seeded);
    // The branch rewritten: its tip no longer has the session's code in its history.
    const rewritten = await outsideCommit(w, id, { 'x.txt': 'x' }, { parent: older });
    await A.tick();
    assert.equal(lastItem(A).kind, 'reply', 'not taken in');
    await prompt(A, 'more [[write b.txt 2]]');
    assert.equal(await tip(w, id), rewritten, 'never pushed over');
    assert.match(A.view().error ?? '', /\S/);
    assert.equal(items(A).some((i) => i.kind === 'outside'), false);
    assert.equal(A.view().session.saveFailed, true);
  } finally { await w.close(); }
});

test('a push refused by a hook on the server is not taken for changes from outside', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Hook refuses');
    const start = await tip(w, id);
    const hook = path.join(w.world.remote, 'hooks', 'pre-receive');
    await fsp.writeFile(hook, `#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = "refs/heads/conflab/${id}" ]; then echo "no code today" >&2; exit 1; fi\ndone\nexit 0\n`);
    await fsp.chmod(hook, 0o755);
    await prompt(A, 'work [[write a.txt 1]]');
    assert.equal(await tip(w, id), start);
    assert.match(A.view().error ?? '', /\S/);
    assert.equal(items(A).some((i) => i.kind === 'outside'), false);
    assert.equal(lastItem(A).kind, 'prompt', 'the reply waits');
  } finally { await w.close(); }
});

test('an ignored file a command writes stays out of the turn\'s commit', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    const id = await startAll(w, 'Ignored');
    await prompt(A, 'ignore [[write .gitignore coverage/]]');
    await prompt(A, 'test [[cmdwrite coverage/lcov.info data]] [[write t.txt 1]]');
    assert.deepEqual(lastItem(A).files, ['t.txt']);
    assert.equal(await exists(w.world.remote, `conflab/${id}:coverage/lcov.info`), false);
    assert.equal(fs.existsSync(path.join(root, 'coverage', 'lcov.info')), true, 'still here');
    assert.equal(A.view().session.canPrompt, true);
  } finally { await w.close(); }
});

test('a commit made in the folder while a turn ran: the turn\'s save is a conflict, nothing is pushed', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const [root] = w.world.clones;
    const id = await startAll(w, 'Moved');
    const start = (await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim();
    const g = gate(w, 0);
    await A.sendPrompt('work [[cmdwrite w.txt 1]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await fsp.writeFile(path.join(root, 'by-hand.txt'), 'x');
    await git(root, ['add', 'by-hand.txt']);
    await git(root, ['commit', '-m', 'by hand']);
    g.open();
    await A.idle();
    assert.equal(A.view().session.saveFailed, true, 'a conflict is not tried again');
    assert.match(A.view().error, /Something other than Conflab saved changes in this folder while Claude worked.*stop the turn, then choose "Set my changes aside and catch up"\. That keeps them on this computer\.$/);
    assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim(), start);
    // What it says to do works, and loses nothing.
    await A.stop();
    await assert.rejects(A.reviewWork(), 'reviewing is refused then');
    await A.setAside();
    assert.equal((await git(root, ['rev-parse', 'HEAD'])).stdout.trim(), start);
    for (const file of ['by-hand.txt', 'w.txt']) assert.notEqual((await git(root, ['log', '--all', '--format=%s', '-m', '--', file])).stdout, '', file);
    assert.equal(A.view().session.canPrompt, true);
  } finally { await w.close(); }
});
