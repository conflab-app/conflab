// Karl and Sam in a session with names that one of their computers cannot hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bannerFor } from '../public/render.js';
import { git } from '../src/git.mjs';
import { lastItem, outsideCommit, prompt, setup, until } from './helpers/engine.mjs';
import { COMPOSED, APART, accents, cases, folder, TWO, RENAMED, mended, world, inStep, says } from './helpers/names.mjs';

// ---- Karl and Sam -----------------------------------------------------------------------------

test('two names for one file: reading, chatting, deciding and control go on; prompts and Review are refused; mended, it goes on', cases, () => (
  world(TWO, async ({ w, id, K, S, both, at, shared, seed, outside }) => {
    const heads = async () => Promise.all([0, 1].map(async (i) => (await git(w.world.clones[i], ['rev-parse', 'HEAD'])).stdout));
    const before = await heads();
    for (const e of [K, S]) {
      says(e, id);
      assert.equal(e.view().error, null);
      assert.deepEqual([e.view().session.canPrompt, e.view().session.canReview, e.view().session.canPass], [false, false, e === K]);
    }
    await assert.rejects(K.sendPrompt('go on'), /"Notes\.txt" and "notes\.txt"/);
    await assert.rejects(K.reviewWork(), /"Notes\.txt" and "notes\.txt"/);
    await assert.rejects(K.setAside(), /"Notes\.txt" and "notes\.txt"/);
    await K.pass('sam', 'yours');
    await both();
    assert.equal(S.view().session.iAmHolder, true);
    await assert.rejects(S.sendPrompt('go on'), /"Notes\.txt" and "notes\.txt"/);
    await S.pass('karl', 'back');
    await both();
    assert.equal(K.view().session.iAmHolder, true);
    assert.deepEqual(await heads(), before, 'the folders stay as they are');
    assert.deepEqual(await shared(), { ...seed, ...TWO });
    await outside(RENAMED);
    inStep(K, S);
    assert.equal(bannerFor(K.view()), null);
    await prompt(K, 'write [[write new.txt hello]]');
    await both();
    inStep(K, S);
    assert.deepEqual(await shared(), { ...seed, 'notes.txt': 'small\n', 'capital.txt': 'capital\n', 'new.txt': 'hello' });
    assert.equal(fs.readFileSync(at(1, 'capital.txt'), 'utf8'), 'capital\n');
  })));

// All of a folder but the session's own data: every file with its times, what is checked out and marked, the
// branches, and what Conflab moved out of the way.
async function untouched(root) {
  const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
    .filter((f) => !f.startsWith(path.join(root, '.git') + path.sep)).sort();
  const apart = path.join(root, '.git', 'conflab', 'apart');
  return {
    files: files.map((f) => { const s = fs.statSync(f, { bigint: true }); return [f, s.ino, s.mtimeNs, s.ctimeNs, fs.readFileSync(f, 'utf8')]; }),
    head: fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8'),
    index: fs.readFileSync(path.join(root, '.git', 'index')).toString('base64'),
    refs: (await git(root, ['for-each-ref', '--format=%(refname) %(objectname)'])).stdout.split('\n').filter((l) => !l.includes('/conflab-data/')),
    apart: fs.existsSync(apart) ? fs.readdirSync(apart) : [],
  };
}

test('two names for one file: the list of decisions is changed, and an outside chat brought in, with no hand on the folder', cases, () => (
  world(TWO, async ({ w, id: sessionId, K, S, both, at, shared, seed, outside }) => {
    fs.writeFileSync(at(0, 'notes.txt'), 'my own words\n');   // work of the person's own stays as well
    await both();
    const folders = () => Promise.all(w.world.clones.map(untouched));
    const before = await folders();
    const same = async (what) => { await both(); assert.deepEqual(await folders(), before, what); };
    const now = (e) => { const d = e.view().session.decisions; return [d.inForce, d.replaced, d.removed].map((l) => l.map((x) => x.text)); };
    const seen = async (want, what) => { await same(what); for (const e of [K, S]) assert.deepEqual(now(e), want, what); };

    await K.addDecisions({ sessionId, entries: [{ kind: 'decided', text: 'Swallows first' }] });
    await seen([['Swallows first'], [], []], 'added');
    await S.editDecision({ sessionId, id: 1, kind: 'decided', text: 'Swifts first', reason: 'They come later' });
    await seen([['Swifts first'], [], []], 'changed by the other');
    await S.removeDecision({ sessionId, id: 1 });
    await seen([[], [], ['Swifts first']], 'taken out');
    await K.restoreDecision({ sessionId, id: 1 });
    await seen([['Swifts first'], [], []], 'and back');

    const entry = { kind: 'ruled-out', text: 'No penguins', reason: 'They do not fly', clear: true };
    w.envs[1].FAKE_OUTSIDE = JSON.stringify({ entries: [entry] });
    const { entries } = await S.readOutside({ sessionId, text: 'Ada: Penguins?\nBen: No, they do not fly.' });
    assert.deepEqual(entries, [entry]);
    await same('an outside chat read');
    await S.addDecisions({ sessionId, entries: entries.map(({ clear, ...e }) => ({ ...e, replaces: 1 })) });
    await seen([['No penguins'], ['Swifts first'], []], 'and added, in the place of another');
    for (const e of [K, S]) {
      says(e, sessionId);
      assert.equal(e.view().error, null);
    }

    // The words written meanwhile are kept, and the list goes along when it is mended.
    fs.writeFileSync(at(0, 'notes.txt'), TWO['notes.txt']);
    await outside(RENAMED);
    inStep(S);
    assert.deepEqual(await shared(), { ...seed, 'notes.txt': 'small\n', 'capital.txt': 'capital\n' });
    assert.deepEqual(now(S)[0], ['No penguins']);
  })));

test('two names for one file: a person who joins reads along, and joins again once it is mended', cases, async () => {
  const w = await setup(['Karl', 'Sam']);
  try {
    const [K, S] = w.engines;
    await K.init();
    await K.startSession('Names');
    const { id } = K.view().session;
    await outsideCommit(w, id, TWO);
    await K.tick();
    await S.init();
    await S.joinSession(id);
    await S.tick();
    says(S, id);
    assert.equal((await git(w.world.clones[1], ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(), 'main', 'the folder is left alone');
    await outsideCommit(w, id, RENAMED);
    await K.tick();
    await S.tick();
    assert.match(bannerFor(S.view()).text, /Join the session again/);
    await S.joinSession(id);
    await S.tick();
    inStep(K, S);
  } finally { await w.close(); }
});

test('two names for one file: no session is started from them, and a folder that holds them joins one without them', cases, async () => {
  const w = await setup(['Karl', 'Sam']);
  try {
    const [K, S] = w.engines;
    await K.init();
    await K.startSession('Names');
    const { id } = K.view().session;
    // Sam's own main has both, as Git writes them.
    const root = w.world.clones[1];
    const blob = async (text) => (await git(root, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
    await git(root, ['update-index', '--index-info'], { input: `100644 ${await blob('capital\n')}\tNotes.txt\n100644 ${await blob('small\n')}\tnotes.txt\n` });
    await git(root, ['commit', '-q', '-m', 'both']);
    await git(root, ['reset', '-q', '--hard']);
    await S.init();
    await assert.rejects(S.startSession('Mine'), /"Notes\.txt" and "notes\.txt".*cannot be started here/);
    assert.equal((await git(root, ['branch', '--list', 'conflab*'])).stdout, '');
    await S.joinSession(id);
    await S.tick();
    inStep(S);
    assert.equal(fs.existsSync(path.join(root, 'notes.txt')), false);
  } finally { await w.close(); }
});

test('two names for one file, brought in while the AI works: its turn stays here, and is not shared', cases, () => (
  world({}, async ({ w, id, K, S, both, shared, seed, at }) => {
    fs.writeFileSync(path.join(w.world.clones[0], '.git/hooks/pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const running = prompt(K, 'write [[write new.txt hello]] [[sleep 1500]]');
    await until(() => fs.existsSync(at(0, 'new.txt')), 'the turn at work');
    await outsideCommit(w, id, TWO);
    await running;
    await both();
    assert.deepEqual(await shared(), { ...seed, ...TWO });
    assert.equal(fs.readFileSync(at(0, 'new.txt'), 'utf8'), 'hello');
    says(K, id);
    says(S, id);
    const { error } = lastItem(K);
    assert.match(error, /rename one of the two on GitHub/);
    assert.match(error, /saved on this computer but not shared\. Once one of the two is renamed, this page says how to share them\.$/);
    assert.doesNotMatch(error, /git pull/);
    // Whoever pulls all the same, twice, with a file of their own beside it: nothing is lost, and nothing is advised that would.
    const root = w.world.clones[0];
    const pull = () => git(root, ['pull', '-q', '--no-rebase', '--no-edit', 'origin', `conflab/${id}`], { allowFail: true });
    await pull();
    fs.writeFileSync(at(0, 'mine.txt'), 'mine\n');
    await outsideCommit(w, id, { 'notes.txt': null, 'small.txt': 'small\n' });
    await both();
    const { text, setAside } = bannerFor(K.view());
    assert.equal(setAside, true);
    assert.match(text, /This folder and the session's code together have both "Notes\.txt" and "notes\.txt"/);
    assert.doesNotMatch(text, /git pull/);
    await assert.rejects(K.reviewWork(), (err) => /together have both/.test(err.message) && !/git pull/.test(err.message));
    await pull();
    await both();
    const { review } = await K.reviewWork();
    await K.publishWork(review);
    await both();
    assert.deepEqual(await shared(), { ...seed, 'Notes.txt': 'capital\n', 'small.txt': 'small\n', 'new.txt': 'hello', 'mine.txt': 'mine\n' });
    inStep(K, S);
  })));

test('the AI makes one name while the other comes in: it stays here, and only Set aside is advised', cases, () => (
  world({}, async ({ w, id, K, S, both, shared, seed, at }) => {
    const running = prompt(K, 'write [[write notes.txt mine]] [[sleep 1500]]');
    await until(() => fs.existsSync(at(0, 'notes.txt')), 'the turn at work');
    await outsideCommit(w, id, { 'Notes.txt': 'theirs\n' });
    await running;
    await both();
    const { error } = lastItem(K);
    assert.match(error, /^These changes would give the session both "Notes\.txt" and "notes\.txt"\..*Choose Set my changes aside and catch up/);
    const { text, setAside } = bannerFor(K.view());
    assert.equal(setAside, true);
    assert.match(text, /together have both "Notes\.txt" and "notes\.txt"/);
    for (const t of [error, text]) assert.doesNotMatch(t, /git pull|The session has/);
    await K.setAside();
    await both();
    inStep(K, S);
    assert.equal(fs.readFileSync(at(0, 'Notes.txt'), 'utf8'), 'theirs\n');
    assert.deepEqual(await shared(), { ...seed, 'Notes.txt': 'theirs\n' });
  })));

test('an accent given the usual name elsewhere while the AI works: the turn is shared', accents, () => (
  world({ [APART]: 'one\n' }, async ({ w, id, K, S, both, shared, seed, at }) => {
    const running = prompt(K, 'write [[write new.txt hello]] [[sleep 1500]]');
    await until(() => fs.existsSync(at(0, 'new.txt')), 'the turn at work');
    await outsideCommit(w, id, { [APART]: null, [COMPOSED]: 'one\n' });
    await running;
    await both();
    assert.ok(!lastItem(K).error, lastItem(K).error);
    assert.deepEqual(await shared(), { ...seed, [COMPOSED]: 'one\n', 'new.txt': 'hello' });
    inStep(K, S);
  })));

test('an accent of its own: both are in step, and a turn, a review and Set aside take only what was changed', accents, () => (
  world({ [APART]: 'one\n' }, async ({ K, S, both, at, shared, seed }) => {
    inStep(K, S);
    assert.equal(bannerFor(K.view()), null);
    await prompt(K, 'write [[write new.txt hello]]');
    assert.deepEqual(lastItem(K).files, ['new.txt']);
    await prompt(K, `write [[write ${COMPOSED} two]]`);
    await both();
    inStep(K, S);
    const now = { ...seed, [APART]: 'two', 'new.txt': 'hello' };
    assert.deepEqual(await shared(), now);
    assert.equal(fs.readFileSync(at(1, APART), 'utf8'), 'two');
    fs.writeFileSync(at(0, 'd\u00e9j\u00e0.txt'), 'new\n');
    await K.tick();
    const { review } = await K.reviewWork();
    assert.deepEqual(review.paths, ['d\u00e9j\u00e0.txt']);
    await K.publishWork(review);
    assert.deepEqual(await shared(), { ...now, 'd\u00e9j\u00e0.txt': 'new\n' });
    fs.writeFileSync(at(0, APART), 'edited\n');
    await K.tick();
    assert.deepEqual(K.view().session.step.files, [APART]);
    await K.setAside();
    await both();
    inStep(K, S);
  })));

test('an accent of its own: once it is given the usual name elsewhere, both have that', accents, () => (
  world({ [APART]: 'one\n' }, async ({ K, S, at, outside, shared, seed }) => {
    await outside({ [APART]: null, [COMPOSED]: 'two\n' });
    inStep(K, S);
    for (const i of [0, 1]) assert.equal(fs.readFileSync(at(i, COMPOSED), 'utf8'), 'two\n');
    await prompt(K, 'write [[write new.txt hello]]');
    assert.deepEqual(await shared(), { ...seed, [COMPOSED]: 'two\n', 'new.txt': 'hello' });
  })));

test('a name too long for this computer: one sentence with the file and what to do, until it has a shorter one', () => {
  const long = `${'x'.repeat(300)}.txt`;
  return world({ [long]: 'one\n', 'other.txt': 'two\n' }, async ({ K, S, both, at, outside, id }) => {
    for (const e of [K, S]) {
      const { step } = e.view().session;
      assert.deepEqual([step.inStep, step.reason], [false, 'behind']);
      const b = bannerFor(e.view());
      assert.equal(b.setAside, false);
      assert.match(b.text, /too long for this computer/);
      assert.match(b.text, /"x+…x*\.txt"/);
      assert.match(b.text, new RegExp(`shorter name.*conflab/${id}`));
      assert.equal(e.view().error, null, 'said once');
    }
    await both();
    await outside({ [long]: null, 'short.txt': 'one\n' });
    inStep(K, S);
    assert.equal(fs.readFileSync(at(0, 'short.txt'), 'utf8'), 'one\n');
  });
});
