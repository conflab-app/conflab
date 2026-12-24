// Marta has control and Jonas has not. He changes a file, sets it aside, and has it back: on his own computer, in his
// own Conflab, with what its page is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { asideNotice, asideWaiting, bannerFor, broughtText, headerStatus, ownFiles } from '../public/render.js';
import { git } from '../src/git.mjs';
import { startServer } from '../src/server.mjs';
import { exists, gate, outsideCommit, prompt, remoteRefs, setup, startAll, until } from './helpers/engine.mjs';

const DECK = 'Kitchen trial.pptx';
const deck = (what) => `PK\u0003\u0004\u0000${what}\n\u0000`;
async function world(fn) {
  const w = await setup(['Marta', 'Jonas Pell']);
  try {
    const id = await startAll(w, 'Kitchen');
    const [M, J] = w.engines;
    const root = w.world.clones[1];
    const at = (p) => path.join(root, p);
    const outside = async (files) => { await outsideCommit(w, id, files); for (const e of [M, J, M, J]) await e.tick(); };
    await outside({ [DECK]: deck('first'), 'notes.txt': 'one\n' });
    await fn({ w, id, M, J, root, at, outside, read: (p) => fs.readFileSync(at(p), 'utf8'), step: () => J.view().session.step });
  } finally { await w.close(); }
}

test('Jonas without control: aside, back beside Marta\'s, aside again, back again; nothing of it reaches anybody', () => world(async ({ w, M, J, at, outside, read, step }) => {
  assert.equal(J.view().session.iAmHolder, false);
  assert.equal(J.view().session.aside, null);
  fs.writeFileSync(at(DECK), deck('Jonas'));
  await outside({ [DECK]: deck('Marta') });
  assert.deepEqual([step().reason, step().files, step().half], ['local-changes', [DECK], []]);
  const { aside } = await J.setAside();
  assert.equal(asideNotice(aside).map((p) => p.text).join(''), 'Your changes are put away on this computer.');
  assert.equal(step().inStep, true);
  assert.match(asideWaiting(J.view()), /are put away on this computer/);
  // Also after a restart.
  const again = w.engine(1);
  await again.init();
  await again.tick();
  assert.deepEqual(again.view().session.aside, J.view().session.aside);
  again.close();
  for (let i = 0; i < 2; i++) {
    const { brought } = await J.bringBack();
    assert.match(broughtText(brought), i ? /^Your changes are back in this folder: "Kitchen trial \(Jonas\)\.pptx"\.$/
      : /^"Kitchen trial\.pptx" was changed here meanwhile and stays as it is\. Your version is beside it: "Kitchen trial \(Jonas\)\.pptx"\.$/);
    assert.deepEqual([read(DECK), read('Kitchen trial (Jonas).pptx')], [deck('Marta'), deck('Jonas')]);
    assert.equal(J.view().session.aside, null);
    assert.deepEqual(step().files, ['Kitchen trial (Jonas).pptx']);
    await J.setAside();
    assert.equal(step().inStep, true);
  }
  assert.equal(fs.readFileSync(path.join(w.world.clones[0], DECK), 'utf8'), deck('Marta'));
  assert.deepEqual(fs.readdirSync(w.world.clones[0]).sort(), ['.git', DECK, 'README.md', 'notes.txt'].sort());
  // The next turn of Marta's still reaches him.
  await prompt(M, 'go on [[write more.txt more]]');
  await J.tick();
  assert.equal(read('more.txt'), 'more');
  await J.bringBack();
  assert.equal(read('Kitchen trial (Jonas).pptx'), deck('Jonas'));
}));

for (const way of ['Keep both versions', 'Set my changes aside']) {
  test(`Jonas has run the "git stash pop" of 0.4.0: one sentence, and "${way}" gets him out`, () => world(async ({ J, root, at, outside, read, step }) => {
    fs.writeFileSync(at(DECK), deck('Jonas'));
    fs.writeFileSync(at('notes.txt'), 'mine\n');
    await outside({ [DECK]: deck('Marta'), 'notes.txt': 'theirs\n' });
    await J.setAside();
    assert.notEqual((await git(root, ['stash', 'pop'], { allowFail: true })).code, 0);
    await J.tick();
    assert.deepEqual(step().half.sort(), [DECK, 'notes.txt'].sort());
    const banner = bannerFor(J.view());
    assert.deepEqual([banner.keepBoth, banner.setAside, asideWaiting(J.view())], [true, false, null]);
    if (way === 'Keep both versions') await J.bringBack();
    else { await J.setAside(); await J.bringBack(); }
    assert.deepEqual([read(DECK), read('notes.txt')], [deck('Marta'), 'theirs\n']);
    assert.deepEqual([read('Kitchen trial (Jonas).pptx'), read('notes (Jonas).txt')], [deck('Jonas'), 'mine\n']);
    assert.deepEqual(step().half, []);
  }));
}

test('Jonas is in the middle of a merge of his own: his folder is left alone, and the page says how it ends', () => world(async ({ J, root, at, outside, read, step }) => {
  await git(root, ['checkout', '-q', '-b', 'side']);
  fs.writeFileSync(at(DECK), deck('Jonas'));
  await git(root, ['commit', '-q', '-a', '-m', 'side']);
  await git(root, ['checkout', '-q', '-']);
  await outside({ [DECK]: deck('Marta') });
  await git(root, ['merge', '-q', 'side'], { allowFail: true });
  await J.tick();
  const banner = bannerFor(J.view());
  assert.equal(banner.keepBoth ?? banner.setAside, false);
  assert.match(banner.text, /^Conflab leaves this folder as it is for now\. Git is still combining changes in this folder\./);
  assert.deepEqual(step().half, [DECK]);
  await assert.rejects(J.bringBack(), { code: 'in-progress' });
  assert.equal(read(DECK), deck('Marta'));
}));

test('while files are put away or brought back the page says so, and offers nothing else', () => world(async ({ J, at, outside }) => {
  fs.writeFileSync(at('notes.txt'), 'mine\n');
  await outside({ 'more.txt': 'more\n' });
  for (const [act, says] of [['setAside', /being put away/], ['bringBack', /being brought back/]]) {
    const doing = J[act]();
    await until(() => J.view().session.moving, act);
    const view = J.view();
    assert.match(view.notice, says);
    assert.deepEqual([bannerFor(view), ownFiles(view), asideWaiting(view)], [null, null, null]);
    assert.deepEqual([view.session.canPrompt, view.session.canPass, view.session.canReview], [false, false, false]);
    await doing;
    assert.deepEqual([J.view().notice, J.view().session.moving], [null, false]);
  }
}));

test('Git cannot do it: the page gets a plain sentence, with what Git said apart from it', () => world(async ({ J, root, at, outside }) => {
  const s = await startServer({ engine: J, port: 0 });
  const post = async (what) => {
    const { id, stint } = J.view().session;
    const res = await fetch(`http://127.0.0.1:${s.port}/api/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Conflab-Token': s.token }, body: JSON.stringify({ sessionId: id, stint }) });
    return res.json();
  };
  try {
    fs.writeFileSync(at('notes.txt'), 'mine\n');
    await outside({ 'more.txt': 'more\n' });
    const lock = path.join(root, '.git', 'index.lock');
    fs.writeFileSync(lock, '');
    const a = await post('set-aside');
    assert.equal(a.error.message, 'Your changes could not be set aside. They are still in this folder, and nothing is lost. Another program may be using this folder with Git. Wait a moment, then try again.');
    assert.match(a.error.details, /^git update-index /);
    assert.equal(a.error.details.includes(root), false);
    fs.rmSync(lock);
    assert.equal((await post('set-aside')).view.aside.stashed, true);
    // The put away files cannot be read.
    const sha = (await git(root, ['rev-parse', 'refs/stash:notes.txt'])).stdout.trim();
    const object = path.join(root, '.git', 'objects', sha.slice(0, 2), sha.slice(2));
    fs.renameSync(object, `${object}-away`);
    const b = await post('bring-back');
    assert.match(b.error.message, /^Not all of your changes could be brought back\. They are still put away on this computer, and nothing is lost\. Try again\.$/);
    assert.match(b.error.details, /^git /);
    fs.renameSync(`${object}-away`, object);
    const c = await post('bring-back');
    assert.deepEqual(c.view.brought.back, ['notes.txt']);
    assert.equal(c.view.session.aside, null);
    const d = await post('bring-back');
    assert.deepEqual([d.error.code, d.error.message, d.error.details], ['nothing-aside', 'There are no changes of yours to bring back here.', undefined]);
  } finally { await s.close(); }
}));

test('a look at what is put away starts no program', () => world(async ({ J, at, outside }) => {
  const { gitStats } = await import('../src/git.mjs');
  const one = async () => { const n = gitStats().started; await J.tick(); return gitStats().started - n; };
  await J.tick();
  const before = await one();
  fs.writeFileSync(at('notes.txt'), 'mine\n');
  await outside({});
  await J.setAside();
  await until(() => J.view().session.step.inStep, 'the step');
  await J.tick();
  assert.ok(await one() <= before);
}));

const COPY = 'Kitchen trial (Jonas).pptx';
// Reviews and shares what Jonas has, as the page does, and looks at Marta's folder.
async function shareCopy({ w, M, J, step }) {
  assert.equal(J.view().session.canReview, true);
  const { review } = await J.reviewWork();
  assert.deepEqual([review.files, review.paths], [[COPY], [COPY]]);
  await J.publishWork(review);
  assert.equal(step().inStep, true);
  await M.tick();
  const [marta, jonas] = w.world.clones.map((root) => [DECK, COPY].map((p) => fs.readFileSync(path.join(root, p), 'utf8')));
  assert.deepEqual([marta, jonas], [[deck('Marta'), deck('Jonas')], [deck('Marta'), deck('Jonas')]]);
}

test('Jonas has his copy back: he asks for control, gets it, and shares the copy, without setting it aside again', () => world(async (x) => {
  const { M, J, at, outside } = x;
  fs.writeFileSync(at(DECK), deck('Jonas'));
  await outside({ [DECK]: deck('Marta') });
  await J.setAside();
  await J.bringBack();
  assert.equal(headerStatus(J.view()), 'Changes not shared yet');
  const asked = ownFiles(J.view());
  assert.deepEqual([asked.text, asked.rows.map((r) => [r.key, r.keep, r.share]), asked.aside], ['You have changes that are not shared yet.', [[COPY, true, false]], true]);
  assert.match(asked.wait, /To share them, ask for control first \(Request control is below\)\. Then choose Share\.$/);
  await J.request();
  await M.tick();
  await M.pass(J.me.id, '');
  await J.tick();
  assert.equal(J.view().session.iAmHolder, true);
  assert.deepEqual(ownFiles(J.view()).rows.map((r) => [r.key, r.keep, r.share, r.look]), [[COPY, true, true, true]]);
  await shareCopy(x);
}));

test('Marta is away: Jonas is told to set aside first, takes control, has his copy back, and shares it', () => world(async (x) => {
  const { w, M, J, at, outside, read, step } = x;
  fs.writeFileSync(at(DECK), deck('Jonas'));
  await outside({ [DECK]: deck('Marta') });
  await J.setAside();
  await J.bringBack();
  await J.request();
  w.now.advance(J.local.takeoverAfterMs + 60000);
  await assert.rejects(J.takeControl(), { code: 'dirty', message: 'Your copy has changes of its own. Set them aside, then take control. You can bring them back right after.' });
  assert.equal(read(COPY), deck('Jonas'));
  await J.setAside();
  await J.takeControl();
  assert.deepEqual([J.view().session.iAmHolder, step().inStep, bannerFor(J.view())], [true, true, null]);
  assert.match(asideWaiting(J.view()), /are put away on this computer/);
  assert.deepEqual((await J.bringBack()).brought.back, [COPY]);
  await shareCopy(x);
  assert.equal(M.view().session.iAmHolder, false);
}));

const aCommandRan = (e) => until(() => e.view().session.live?.trail.some((i) => i.k === 'step' && 'out' in i), 'the command');

test('a file kept on this computer stays kept: Set aside leaves it, or puts it away where the session has one of its name, and its copy is kept too', () => world(async ({ w, id, J, at, outside, read, step }) => {
  for (const f of ['plan.txt', 'far.txt']) fs.writeFileSync(at(f), `my ${f}\n`);
  await J.tick();
  await J.keepHere(['plan.txt', 'far.txt']);
  assert.equal(step().inStep, true);
  fs.writeFileSync(at('notes.txt'), 'mine\n');
  await outside({ 'plan.txt': 'theirs\n' });
  assert.equal(read('plan.txt'), 'my plan.txt\n');
  await J.setAside();
  assert.deepEqual([step().inStep, read('plan.txt'), read('far.txt')], [true, 'theirs\n', 'my far.txt\n']);
  const { brought } = await J.bringBack();
  assert.deepEqual(brought.copies, [{ of: 'plan.txt', name: 'plan (Jonas).txt', kept: true }]);
  assert.match(broughtText(brought), /"plan \(Jonas\)\.txt" stays on this computer only, as your own file was before\./);
  assert.deepEqual([read('plan.txt'), read('plan (Jonas).txt'), read('far.txt')], ['theirs\n', 'my plan.txt\n', 'my far.txt\n']);
  assert.deepEqual(step().files, ['notes.txt'], 'nothing is asked about the kept ones');
  // Kept, and not in the way: it stays where it is, as it was.
  await J.setAside();
  assert.deepEqual([step().inStep, read('plan (Jonas).txt')], [true, 'my plan.txt\n']);
  assert.equal(await exists(w.world.remote, `conflab/${id}:plan (Jonas).txt`), false);
}));

test('a file that a turn held back is set aside and brought back: it is asked about again, and no turn takes it', () => world(async ({ w, id, M }) => {
  const secret = path.join(w.world.clones[0], 'secret.txt');
  const out = (f) => exists(w.world.remote, `conflab/${id}:${f}`);
  const work = async (text, during) => {
    const g = gate(w, 0, `gate-${Math.random().toString(16).slice(2)}`);
    await M.sendPrompt(`${text} [[run ls | done]]`);
    await aCommandRan(M);
    await during();
    g.open();
    await M.idle();
  };
  await work('one [[write one.txt 1]]', async () => fs.writeFileSync(secret, 'hunter2\n'));
  assert.deepEqual(ownFiles(M.view()).rows.map((r) => r.key), ['secret.txt']);
  await M.setAside();
  assert.equal(fs.existsSync(secret), false);
  await work('two [[write two.txt 2]]', async () => {
    await assert.rejects(M.bringBack(), { code: 'not-allowed' });   // not under an AI at work
    assert.equal(fs.existsSync(secret), false);
  });
  assert.equal(await out('two.txt'), true);
  await M.bringBack();
  assert.equal(fs.readFileSync(secret, 'utf8'), 'hunter2\n');
  assert.deepEqual(ownFiles(M.view()).rows.map((r) => [r.key, r.keep, r.share]), [['secret.txt', true, true]]);
  await assert.rejects(M.sendPrompt('three'), { code: 'not-allowed' });
  assert.equal(await out('secret.txt'), false);
}));

test('a copy that came back is never shared without asking, whatever the AIs do meanwhile', () => world(async ({ w, id, M, J, at, outside, read }) => {
  const out = () => exists(w.world.remote, `conflab/${id}:${COPY}`);
  fs.writeFileSync(at(DECK), deck('Jonas'));
  await outside({ [DECK]: deck('Marta') });
  await J.setAside();
  // Marta's AI works while it comes back.
  const g = gate(w, 0, 'gate-copy');
  await M.sendPrompt('go on [[write more.txt more]] [[run ls | done]]');
  await aCommandRan(M);
  await J.bringBack();
  g.open();
  await M.idle();
  for (const e of [M, J, M, J]) await e.tick();
  assert.equal(await exists(w.world.remote, `conflab/${id}:more.txt`), true);
  assert.deepEqual([read(COPY), await out()], [deck('Jonas'), false]);
  await J.request();
  await M.tick();
  await M.pass(J.me.id, '');
  await J.tick();
  // His own AI does not start before he has chosen.
  await assert.rejects(J.sendPrompt('go on'), { code: 'not-allowed' });
  assert.equal(await out(), false);
  await J.keepHere([COPY]);
  await J.tick();
  await prompt(J, 'go on [[write again.txt again]]');
  assert.deepEqual([await exists(w.world.remote, `conflab/${id}:again.txt`), await out(), read(COPY)], [true, false, deck('Jonas')]);
}));

test('looking at a file that is asked about shares nothing: the question stays, and Keep goes on as before', () => world(async ({ w, M, J }) => {
  const root = w.world.clones[0];
  fs.writeFileSync(path.join(root, 'secret.txt'), 'hunter2\n');
  fs.mkdirSync(path.join(root, 'new'));
  for (const f of ['a', 'b']) fs.writeFileSync(path.join(root, 'new', f), f);
  await M.tick();
  const card = ownFiles(M.view());
  assert.deepEqual(card.rows.map((r) => [r.key, r.look]), [['new/', false], ['secret.txt', true]]);
  const refs = await remoteRefs(w);
  const all = (await M.reviewWork()).review;   // open in another window
  const { review } = await M.reviewWork(card.rows[1].files);
  assert.match(await M.reviewDiff({ tree: review.tree, file: 'secret.txt' }), /^\+hunter2$/m);
  M.closeReview({ tree: review.tree });
  await assert.rejects(M.reviewDiff({ tree: review.tree, file: 'secret.txt' }), { code: 'bad-input' });
  assert.match(await M.reviewDiff({ tree: all.tree, file: 'secret.txt' }), /^\+hunter2$/m);
  await M.tick();
  assert.deepEqual(await remoteRefs(w), refs);
  assert.equal((await git(root, ['diff', '--cached', '--name-only'])).stdout, '');
  assert.deepEqual(ownFiles(M.view()), card);
  // "Show in folder": for what is asked about, a whole folder too, and nothing else.
  assert.deepEqual((await M.filesHere()).filter((f) => /new|secret/.test(f)).sort(), ['new/', 'new/a', 'new/b', 'secret.txt']);
  const shown = [];
  M.startShow = async (p) => { shown.push(path.basename(p)); };
  await M.showFile({ own: true, file: 'new/' });
  await M.showFile({ own: true, file: 'secret.txt' });
  assert.deepEqual(shown, ['new', 'secret.txt']);
  await assert.rejects(M.showFile({ own: true, file: 'README.md' }), { code: 'no-file' });
  await assert.rejects(J.showFile({ own: true, file: 'secret.txt' }), { code: 'no-file' });
  await M.keepHere(['new/', 'secret.txt']);
  assert.equal(ownFiles(M.view()), null);
  assert.equal(M.view().session.step.inStep, true);
}));
