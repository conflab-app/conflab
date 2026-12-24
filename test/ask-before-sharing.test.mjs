// What a turn shares without asking, and what is asked about: a private file made by hand while the AI worked
// was once pushed inside the AI's commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git, headSha } from '../src/git.mjs';
import { saveWork } from '../src/codesync.mjs';
import { loadLocal } from '../src/local.mjs';
import { FAKE, cost, dataText, exists, gate, items, lastItem, prompt, runs, setup, startAll, until } from './helpers/engine.mjs';
import * as ais from './helpers/ais.mjs';
import { loadOldConflab } from './helpers/old-conflab.mjs';

const SECRET = 'password: hunter2';
const write = (root, file, text) => fsp.writeFile(path.join(root, file), text);
const shared = (w, id, file) => exists(w.world.remote, `conflab/${id}:${file}`);
const inRemote = async (w, id, file) => (await git(w.world.remote, ['show', `conflab/${id}:${file}`])).stdout;
// The question, short: whose, the names it is about, those that can be kept, and those that a turn held back.
const names = (rows, test) => rows.filter(test).map((r) => (r.was ? `${r.was}, now ${r.name}` : r.name));
const own = (e) => {
  const o = e.view().session.step.own;
  return o && { ai: o.ai, held: names(o.rows, (r) => r.held), fresh: names(o.rows, (r) => r.keep) };
};
const LINES = Array.from({ length: 12 }, (_, n) => `line ${n} of a text that is long enough`).join('\n');
const excludeFile = (root) => path.join(root, '.git', 'info', 'exclude');
const ranOne = (e) => () => e.view().session.live?.trail.some((i) => i.k === 'step' && 'out' in i);
// A turn of `e` (clone i): `during` runs while the AI has done all of `text` and has not answered yet.
async function turn(w, i, text, during = async () => {}) {
  const e = w.engines[i];
  const g = gate(w, i, `gate-${Math.random().toString(16).slice(2)}`);
  const before = runs(w.logs[i]).length;
  await e.sendPrompt(`${text} [[run ls | done]]`);
  await until(() => runs(w.logs[i]).length > before, 'the run');
  await until(ranOne(e), 'its last command');
  await during();
  g.open();
  await e.idle();
}
const world = (names, fn) => async () => {
  const w = await setup(names);
  try { await fn(w); } finally { await w.close(); }
};

test('a private file made by hand while the AI works stays here: the answer and the AI\'s files go out, and nobody else gets its name', world(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Private');
  await turn(w, 0, 'work [[write work.txt intended]]', async () => {
    await write(root, 'secret-notes.txt', SECRET);
    await write(root, 'marked.txt', SECRET);
    await git(root, ['add', 'marked.txt']);
  });
  assert.equal(lastItem(A).kind, 'reply');
  assert.deepEqual(lastItem(A).files, ['work.txt']);
  assert.equal(await inRemote(w, id, 'work.txt'), 'intended');
  for (const f of ['secret-notes.txt', 'marked.txt']) {
    assert.equal(await shared(w, id, f), false, f);
    assert.equal(await fsp.readFile(path.join(root, f), 'utf8'), SECRET);
  }
  assert.deepEqual(own(A), { ai: 'claude', held: ['marked.txt', 'secret-notes.txt'], fresh: ['marked.txt', 'secret-notes.txt'] });
  assert.equal(A.view().session.canPrompt, false);
  await assert.rejects(A.sendPrompt('again'), { code: 'not-allowed', message: /not shared yet \("marked\.txt", "secret-notes\.txt"\)/ });
  await assert.rejects(A.pass('tobias'), { code: 'not-allowed' });
  await B.tick();
  assert.equal(B.view().session.step.inStep, true);
  for (const text of [await dataText(w.world.clones[1], id), JSON.stringify(B.view())]) {
    for (const word of ['secret-notes', 'marked.txt', 'hunter2']) assert.ok(!text.includes(word), word);
  }
}));

test('a file Git knows: changed or deleted by a command it goes out, changed by hand at another time it stays', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Known');
  await prompt(A, 'seed [[write package-lock.json {}]] [[write old.txt 1]] [[write mine.txt 1]] [[write both.txt 1]]');
  assert.equal(A.view().session.canPrompt, true);
  await turn(w, 0, 'install [[cmdwrite package-lock.json {"a":1}]] [[cmdrm old.txt]] [[write both.txt ai]]', async () => {
    await write(root, 'mine.txt', SECRET);
    await write(root, 'both.txt', 'ai and hand');
  });
  assert.deepEqual(lastItem(A).files, ['both.txt', 'old.txt', 'package-lock.json']);
  assert.equal(await inRemote(w, id, 'mine.txt'), '1');
  assert.deepEqual(own(A), { ai: 'claude', held: ['mine.txt'], fresh: [] });
}));

test('a file or a folder moved by a command goes out whole, as its content is shared already; a file made by hand beside it stays', world(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [root, rootB] = w.world.clones;
  const id = await startAll(w, 'Moves');
  await prompt(A, `seed [[write a.md one]] [[write docs/x.md x]] [[write docs/deep/y.md y]] [[write é.txt q]]`);
  await turn(w, 0, 'move [[cmdmv a.md b.md]] [[cmdmv docs texts]] [[cmdmv é.txt sub/é.txt]]', () => write(root, 'secret.txt', SECRET));
  assert.deepEqual(lastItem(A).files, ['a.md', 'b.md', 'docs/deep/y.md', 'docs/x.md', 'sub/é.txt', 'texts/deep/y.md', 'texts/x.md', 'é.txt']);
  assert.equal(await shared(w, id, 'secret.txt'), false);
  assert.deepEqual(own(A), { ai: 'claude', held: ['secret.txt'], fresh: ['secret.txt'] });
  await B.tick();
  assert.equal(fs.existsSync(path.join(rootB, 'a.md')), false);
  assert.equal(await fsp.readFile(path.join(rootB, 'texts/deep/y.md'), 'utf8'), 'y');
}));

test('an empty file made by hand is not taken for one the turn deleted; an empty one moved to another folder is', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Empty');
  await prompt(A, 'seed [[write a/__init__.py ]] [[write b/mark ]] [[write z 1]]');
  assert.equal(await shared(w, id, 'b/mark'), true);
  await turn(w, 0, 'work [[cmdmv a/__init__.py c/__init__.py]]');
  assert.deepEqual(lastItem(A).files, ['a/__init__.py', 'c/__init__.py']);
  await turn(w, 0, 'work [[cmdrm b/mark]]', () => write(root, 'a private name.txt', ''));
  assert.equal(await shared(w, id, 'a private name.txt'), false);
  assert.deepEqual(own(A).held, ['a private name.txt', 'b/mark']);
}));

test('moved by a command and changed as well: the others keep the old file, one line asks about both, and Share takes both', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Moved and changed');
  await prompt(A, `seed [[write a.md ${LINES}]] [[write sure.md 1]]`);
  await prompt(A, `move [[cmdmv a.md in/b.md]] [[cmdwrite in/b.md ${LINES} and more]] [[cmdmv sure.md moved.md]]`);
  assert.deepEqual(lastItem(A).files, ['moved.md', 'sure.md']);
  assert.deepEqual([await shared(w, id, 'a.md'), await shared(w, id, 'in/b.md')], [true, false]);
  assert.deepEqual(own(A), { ai: 'claude', held: ['a.md, now in/b.md'], fresh: [] });
  await assert.rejects(A.keepHere(['in/b.md']), { code: 'conflict' });
  await assert.rejects(A.keepHere(), { code: 'conflict' });
  // Asked after a restart in the same words.
  A.close();
  const C = w.engine(0);
  await C.init();
  await C.tick();
  assert.deepEqual(own(C).held, ['a.md, now in/b.md']);
  await C.publishWork((await C.reviewWork(['a.md', 'in/b.md'])).review);
  assert.deepEqual([await shared(w, id, 'a.md'), await shared(w, id, 'in/b.md')], [false, true]);
  assert.equal(C.view().session.canPrompt, true);
}));

test('a command deleted a file and a new one is not known to be the AI\'s: whether it was moved cannot be told, so both are asked about', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Perhaps moved');
  await prompt(A, `seed [[write old.md ${LINES}]]`);
  await turn(w, 0, 'work [[cmdrm old.md]] [[write w.txt 1]]', () => write(root, 'other.md', SECRET));
  assert.deepEqual(lastItem(A).files, ['w.txt']);
  assert.equal(await shared(w, id, 'old.md'), true);
  assert.deepEqual(own(A), { ai: 'claude', held: ['other.md', 'old.md'], fresh: ['other.md'] });
  await A.keepHere(['other.md']);
  await A.publishWork((await A.reviewWork(['old.md'])).review);
  assert.equal(await shared(w, id, 'old.md'), false);
  assert.equal(await fsp.readFile(path.join(root, 'other.md'), 'utf8'), SECRET);
}));

test('very many new files of a command: the whole folder is one line with a count, and one choice', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Folder');
  await prompt(A, 'seed [[write lib/a.js 1]]');
  await turn(w, 0, 'npm install [[write w.txt 1]]', async () => {
    for (let n = 0; n < 300; n++) {
      await fsp.mkdir(path.join(root, 'node_modules', `p${n}`), { recursive: true });
      await write(root, `node_modules/p${n}/index.js`, String(n));
    }
    for (const f of ['lib/new/one.js', 'lib/new/two.js', 'alone/one.txt']) {
      await fsp.mkdir(path.dirname(path.join(root, f)), { recursive: true });
      await write(root, f, 'x');
    }
    for (let n = 0; n < 9; n++) await write(root, `z${n}.txt`, 'x');
  });
  const { own: o, files } = A.view().session.step;
  assert.deepEqual(o.rows.slice(0, 4).map((r) => [r.name, r.files, r.held, r.keep]),
    [['alone/one.txt', 1, true, true], ['lib/new/', 2, true, true], ['node_modules/', 300, true, true], ['z0.txt', 1, true, true]]);
  assert.deepEqual([o.rows.length, o.more, o.keep, o.stuck, o.files, o.held], [8, 4, 12, false, 312, 312]);
  assert.equal(files.length, 12);
  assert.deepEqual((await loadLocal(root)).sessions[id].held.files.length, 12);

  await A.keepHere(['node_modules/']);
  assert.match(await fsp.readFile(excludeFile(root), 'utf8'), /(^|\n)\/node_modules\/\n$/);
  await A.publishWork((await A.reviewWork(['lib/new/'])).review);
  assert.deepEqual([await shared(w, id, 'lib/new/two.js'), await shared(w, id, 'node_modules/p1/index.js'), await shared(w, id, 'z0.txt')], [true, false, false]);
  assert.deepEqual((await A.keepHere()).kept, ['alone/one.txt', ...Array.from({ length: 9 }, (_, n) => `z${n}.txt`)]);
  assert.equal(A.view().session.canPrompt, true);
  await write(root, 'node_modules/p0/later.js', 'x');
  await A.tick();
  assert.equal(A.view().session.canPrompt, true);
  await assert.rejects(A.keepHere(['lib/']), { code: 'conflict' });
  // Too many beside a file Git has: one by one they would make every look at the folder slow.
  for (let n = 0; n < 1001; n++) fs.writeFileSync(path.join(root, 'lib', `f${n}.txt`), '');
  await A.tick();
  const many = A.view().session.step;
  assert.deepEqual([many.own.keep, many.own.keepAll, many.own.stuck, many.files.length, many.files.at(-1)], [1001, false, true, 101, '901 more']);
  await assert.rejects(A.keepHere(), { code: 'bad-input' });
}));

test('a turn without a command: a known file changed or deleted by hand is asked about', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'No command');
  await prompt(A, 'seed [[write a.txt 1]] [[write b.txt 1]]');
  const g = gate(w, 0);
  await A.sendPrompt('look [[write c.txt 1]]');
  await until(() => fs.existsSync(path.join(root, 'c.txt')), 'the run');
  await write(root, 'a.txt', '2');
  await fsp.rm(path.join(root, 'b.txt'));
  g.open();
  await A.idle();
  assert.deepEqual(lastItem(A).files, ['c.txt']);
  assert.equal(await shared(w, id, 'b.txt'), true);
  assert.deepEqual(own(A), { ai: 'claude', held: ['a.txt', 'b.txt'], fresh: [] });
}));

test('a turn whose only change is held back still has its answer, and no commit', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Only mine');
  const tip = (await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout;
  await turn(w, 0, 'look', () => write(root, 'note.txt', SECRET));
  assert.equal(lastItem(A).kind, 'reply');
  assert.deepEqual([lastItem(A).files, lastItem(A).commit], [[], '']);
  assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout, tip);
  assert.deepEqual(own(A).held, ['note.txt']);
}));

test('Share for one file: the review has that file only, everyone gets one line with who and which files, the other file still waits', world(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Share one');
  await turn(w, 0, 'look', async () => {
    await write(root, 'good.txt', 'good');
    await write(root, 'secret.txt', SECRET);
  });
  const { review } = await A.reviewWork(['good.txt']);
  assert.deepEqual([review.paths, review.files], [['good.txt'], ['good.txt']]);
  await A.publishWork(review);
  assert.equal(await inRemote(w, id, 'good.txt'), 'good');
  assert.equal(await shared(w, id, 'secret.txt'), false);
  assert.deepEqual(own(A).held, ['secret.txt']);
  assert.equal((await git(w.world.remote, ['log', '-1', '--format=%s', `conflab/${id}`])).stdout.trim(), 'conflab: Share good.txt');
  await B.tick();
  const { kind, by, hand, commits, count } = lastItem(B);
  assert.deepEqual({ kind, by, hand, commits, count }, { kind: 'outside', by: 'karl', hand: true, commits: [{ name: 'Karl', subject: 'good.txt' }], count: 1 });
  await assert.rejects(A.reviewWork(['gone.txt']), { code: 'conflict' });
  await assert.rejects(A.reviewWork([]), { code: 'bad-input' });
}));

test('Share for all with seven files: the line names five and counts the rest', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Share all');
  for (let n = 1; n <= 7; n++) await write(root, `n${n}.txt`, 'x');
  await A.tick();
  assert.deepEqual([own(A).ai, own(A).held, own(A).fresh.length], [null, [], 7]);
  assert.equal(A.view().session.step.own.stuck, false);
  const { review } = await A.reviewWork();
  await A.publishWork(review);
  assert.deepEqual([lastItem(A).commits.map((c) => c.subject), lastItem(A).count], [['n1.txt', 'n2.txt', 'n3.txt', 'n4.txt', 'n5.txt'], 7]);
  assert.equal((await git(w.world.remote, ['log', '-1', '--format=%s', `conflab/${id}`])).stdout.trim(), 'conflab: Share n1.txt, n2.txt and 5 more');
  assert.equal(A.view().session.canPrompt, true);
  // What the next prompt tells the AI of it.
  await prompt(A, 'go on');
  assert.match(runs(w.logs[0]).at(-1).stdin, /Karl shared changes made by hand[^\n]*\n> n1\.txt\n/);
}));

// As names on every disk; the ones Windows cannot have are in the test after it.
const ODD = ['a b.txt', '#start.txt', '!not.txt', '[x]y.txt', 'é ü.txt', 'sub/deep.txt'];
test('Keep on this computer: the exact names go into this clone\'s own exclude file, nothing waits any more, and the files are untouched', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Keep');
  await fsp.writeFile(excludeFile(root), '# mine\nno-newline-at-end');
  await fsp.mkdir(path.join(root, 'sub'));
  await fsp.mkdir(path.join(root, 'other'));
  for (const f of ODD) await write(root, f, SECRET);
  await write(root, 'staged.txt', SECRET);
  await git(root, ['add', 'staged.txt']);
  await A.tick();
  const all = own(A).fresh;
  assert.equal(all.length, ODD.length + 1);
  const { kept } = await A.keepHere(all);
  assert.deepEqual(kept, all);
  assert.equal(A.view().session.canPrompt, true);
  const lines = (await fsp.readFile(excludeFile(root), 'utf8')).split('\n');
  assert.deepEqual(lines.slice(0, 2), ['# mine', 'no-newline-at-end']);
  assert.ok(lines.includes('/a b.txt') && lines.includes('/\\[x]y.txt') && lines.includes('/#start.txt') && lines.includes('/sub/deep.txt'), lines.join('\n'));
  // Exact: a file that only looks like it is still seen.
  await write(root, 'other/deep.txt', 'x');
  await write(root, 'xy.txt', 'x');
  await A.tick();
  assert.deepEqual(own(A).fresh, ['other/deep.txt', 'xy.txt']);
  await A.keepHere(own(A).fresh);
  await prompt(A, 'work [[write w.txt 1]]');
  assert.deepEqual(lastItem(A).files, ['w.txt']);
  for (const f of [...ODD, 'staged.txt']) {
    assert.equal(await shared(w, id, f), false, f);
    assert.equal(await fsp.readFile(path.join(root, f), 'utf8'), SECRET, f);
  }
  assert.equal(await shared(w, id, '.git/info/exclude'), false);
}));

test('Keep with names only a Mac or Linux has: stars, question marks, a backslash, a space at the end; one that cannot be written down is refused', { skip: process.platform === 'win32' && 'no such names' }, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Odd names');
  for (const f of ['st*r.txt', 'wh?t.txt', 'back\\slash.txt', 'end ', 'star.txt', 'what.txt']) await write(root, f, 'x');
  await A.tick();
  await A.keepHere(['st*r.txt', 'wh?t.txt', 'back\\slash.txt', 'end ']);
  assert.deepEqual(own(A).fresh, ['star.txt', 'what.txt']);
  await write(root, 'two\nlines', 'x');
  const before = await fsp.readFile(excludeFile(root), 'utf8');
  await A.tick();
  await assert.rejects(A.keepHere(['star.txt', 'two\nlines']), { code: 'bad-input' });
  assert.equal(await fsp.readFile(excludeFile(root), 'utf8'), before);
}));

test('Keep is refused, with nothing changed, for a file Git has, for one that is not there, and where the project\'s .gitignore asks for the file', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'No keep');
  await prompt(A, 'seed [[write .gitignore !*.md]]');
  await write(root, 'README.md', 'mine');
  await write(root, 'plan.md', 'mine');
  await A.tick();
  assert.deepEqual(own(A), { ai: null, held: [], fresh: ['plan.md'] });
  const before = await fsp.readFile(excludeFile(root), 'utf8').catch(() => '');
  await assert.rejects(A.keepHere(['README.md']), { code: 'conflict' });
  await assert.rejects(A.keepHere(['nothing.md']), { code: 'conflict' });
  await assert.rejects(A.keepHere(['plan.md']), { code: 'conflict', message: /\.gitignore/ });
  await assert.rejects(A.keepHere([]), { code: 'bad-input' });
  assert.equal(await fsp.readFile(excludeFile(root), 'utf8').catch(() => ''), before);
  assert.deepEqual(own(A).fresh, ['plan.md']);
}));

test('without control: a new note of one\'s own holds the folder back; Keep lets it catch up, Share needs control', world(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [, rootB] = w.world.clones;
  await startAll(w, 'Follower');
  await write(rootB, 'note.txt', SECRET);
  await prompt(A, 'work [[write w.txt 1]]');
  await B.tick();
  assert.equal(B.view().session.step.reason, 'local-changes');
  assert.deepEqual(own(B), { ai: null, held: [], fresh: ['note.txt'] });
  assert.equal(B.view().session.canReview, false);
  await assert.rejects(B.reviewWork(['note.txt']), { code: 'not-allowed' });
  await B.keepHere(['note.txt']);
  assert.equal(B.view().session.step.inStep, true);
  assert.equal(await fsp.readFile(path.join(rootB, 'w.txt'), 'utf8'), '1');
  assert.equal(await fsp.readFile(path.join(rootB, 'note.txt'), 'utf8'), SECRET);
}));

test('Stop: what the AI had made goes out as before, a file of the person\'s stays', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Stopped');
  gate(w, 0);
  await A.sendPrompt('work [[write w.txt 1]] [[run ls | done]]');
  await until(ranOne(A), 'its command');
  await write(root, 'secret.txt', SECRET);
  await A.stop();
  await A.idle();
  assert.equal(lastItem(A).kind, 'stopped');
  assert.equal(await inRemote(w, id, 'w.txt'), '1');
  assert.equal(await shared(w, id, 'secret.txt'), false);
  assert.deepEqual(own(A).held, ['secret.txt']);
}));

test('Conflab closed in the middle of a turn, and closed before the save reached the remote: the file is neither shared nor lost, and the second remembers the question', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Cut short');
  gate(w, 0);
  await A.sendPrompt('work [[write w.txt 1]] [[run ls | done]]');
  await until(ranOne(A), 'its command');
  await write(root, 'secret.txt', SECRET);
  A.enqueue = async () => {};   // as a computer that is switched off: nothing is saved any more
  A.close();
  await A.idle();
  const B = w.engine(0);
  await B.init();
  await B.tick();
  assert.equal(B.view().session.controlTaken, true);
  assert.equal(await shared(w, id, 'secret.txt'), false);
  assert.equal(await fsp.readFile(path.join(root, 'secret.txt'), 'utf8'), SECRET);
  await fsp.rm(path.join(root, 'secret.txt'));
  await B.setAside();
  assert.equal(B.view().session.canPrompt, true);

  delete w.envs[0].FAKE_CLAUDE_GATE;
  const g = gate(w, 0, 'second');
  await B.sendPrompt('more [[write v.txt 1]] [[run ls | done]]');
  await until(ranOne(B), 'its command');
  await write(root, 'secret.txt', SECRET);
  await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'nowhere.git')]);
  g.open();
  await B.idle();
  assert.equal((await loadLocal(root)).sessions[id].pendingCommit.sha, await headSha(root));
  B.close();
  await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
  const C = w.engine(0);
  await C.init();
  await C.tick();
  assert.equal(lastItem(C).kind, 'stopped');
  assert.equal(await inRemote(w, id, 'v.txt'), '1');
  assert.equal(await shared(w, id, 'secret.txt'), false);
  assert.deepEqual(own(C), { ai: 'claude', held: ['secret.txt'], fresh: ['secret.txt'] });
}));

test('ChatGPT: the same rule', ais.WITH_CHATGPT, async (t) => {
  const w = await ais.setup(t, ['Karl']);
  const [karl] = w.people;
  const id = await ais.start(w);
  await ais.choose(karl.e, 'chatgpt');
  await ais.prompt(karl.e, 'seed [[write known.txt 1]] [[write mine.txt 1]] [[write old.txt 1]]');
  assert.equal(karl.e.view().session.canPrompt, true);
  await karl.e.sendPrompt('work [[write new.txt 1]] [[cmdwrite known.txt 2]] [[cmdmv old.txt moved.txt]] [[cmdwrite made.txt x]] [[sleep 1500]]');
  await until(() => karl.e.view().session.live?.trail.filter((i) => i.k === 'step').length === 4, 'its steps');
  await write(karl.root, 'secret.txt', SECRET);
  await write(karl.root, 'mine.txt', SECRET);
  await karl.e.idle();
  assert.deepEqual(ais.last(karl.e).files, ['known.txt', 'moved.txt', 'new.txt', 'old.txt']);
  assert.equal(await shared(w, id, 'secret.txt'), false);
  assert.deepEqual(own(karl.e), { ai: 'chatgpt', held: ['made.txt', 'secret.txt', 'mine.txt'], fresh: ['made.txt', 'secret.txt'] });
});

test('a file made between the look at the folder and the save is not taken along', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Between');
  const since = await headSha(root);
  await write(root, 'ai.txt', '1');
  const made = { wrote: ['ai.txt'], commands: [], get began() { fs.writeFileSync(path.join(root, 'late.txt'), SECRET); return 0; } };
  const saved = await saveWork(root, id, { message: 'x', since, keep: [], made });
  assert.deepEqual([saved.files, saved.held], [['ai.txt'], ['late.txt']]);
  assert.equal((await git(root, ['status', '--porcelain'])).stdout, '?? late.txt\n');
}));

test('very many files next to one that is held back: no list of names is too long for Git', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Many');
  const since = await headSha(root);
  const dir = `${'long-folder-name-'.repeat(6)}x`;
  await fsp.mkdir(path.join(root, dir));
  const wrote = Array.from({ length: 12000 }, (_, n) => `${dir}/file-number-${n}.txt`);
  for (const f of wrote) fs.writeFileSync(path.join(root, f), '');
  await write(root, 'mine.txt', 'x');
  const saved = await saveWork(root, id, { message: 'x', since, keep: [], made: { wrote, commands: [], began: 0 } });
  assert.deepEqual([saved.files.length, saved.held], [12000, ['mine.txt']]);
}));

test('what it costs: nothing more where nothing is held back, at most one git command more where something is', world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Cost');
  await prompt(A, 'first [[write a.txt 1]]');
  const one = async (text, during = null) => {
    const g = gate(w, 0, `cost-${text}`);
    await A.sendPrompt(`${text} [[write ${text}.txt 1]] [[cmdwrite a.txt ${text}]] [[run ls | done]]`);
    await until(ranOne(A), 'its command');
    await during?.();
    A.publishLive = async () => false;
    const c = await cost(async () => { g.open(); await A.idle(); });
    return [c.git, c.network];
  };
  const [g1, n1] = await one('plain');
  const [g2, n2] = await one('held', () => write(root, 'secret.txt', SECRET));
  assert.ok(g2 <= g1 + 1, `${g2} git commands, ${g1} without`);
  assert.equal(n2, n1);
}));

test('the title of a turn\'s commit is its cleaned SUMMARY line; the neutral one when there is none, or when Git or GitHub would act on it', world(['Karl', 'Tobias'], async (w) => {
  const [A] = w.engines;
  const id = await startAll(w, 'Titles');
  const title = async () => (await git(w.world.remote, ['log', '-1', '--format=%s', `conflab/${id}`])).stdout.trim();
  await prompt(A, 'one [[write a.txt 1]] [[summary Added the badge Tobias asked for]]');
  assert.equal(await title(), 'conflab: Added the badge someone asked for');
  await prompt(A, 'two [[write a.txt 2]] [[nosummary]]');
  assert.equal(await title(), 'conflab: Save session changes');
  await prompt(A, 'three [[write a.txt 3]] [[summary Fixes #12 in the list]]');
  assert.equal(await title(), 'conflab: Save session changes');
}));

test('Conflab 0.3.0 opens a session with such a line, and shows it as a change from outside', world(['Karl', 'Tobias'], async (w) => {
  const old = await loadOldConflab();
  const [A] = w.engines;
  const [root, rootB] = w.world.clones;
  await A.init();
  await A.startSession('Old and new');
  const { id } = A.view().session;
  const B = new old.Engine({ root: rootB, claudePath: FAKE, now: w.now, env: w.envs[1] });
  try {
    await B.init();
    await B.joinSession(id);
    await write(root, 'notes.txt', 'x');
    await A.tick();
    await A.publishWork((await A.reviewWork()).review);
    await A.pass('tobias', 'yours');
    await B.tick();
    const v = B.view();
    assert.deepEqual([v.error, v.session.step.inStep, v.session.iAmHolder], [null, true, true]);
    const line = v.session.items.find((i) => i.kind === 'outside');
    assert.deepEqual(line.commits, [{ name: 'Karl', subject: 'notes.txt' }]);
    await B.sendPrompt('on the old one [[write o.txt 1]]');
    await B.idle();
    assert.equal(B.view().session.items.at(-1).kind, 'reply');
    await A.tick();
    assert.equal(items(A).find((i) => i.kind === 'outside').hand, true, 'the old one left it as it was');
  } finally {
    B.close();
    await B.idle().catch(() => {});
  }
}));
