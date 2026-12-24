// "Bring my changes back": what Set aside put away, and a folder that a "git stash pop" or a merge left half done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as codesync from '../src/codesync.mjs';
import { besideName, nameForFile } from '../src/bring-back.mjs';
import { git, gitStats } from '../src/git.mjs';
import { alone } from './helpers/alone.mjs';
import { accents, APART, cases, COMPOSED, filesAt, folder, NOW, README } from './helpers/names.mjs';

const posix = { skip: process.platform === 'win32' ? 'no links, no x and no shell scripts on Windows' : false };
// A deck as Git sees one: not text.
const deck = (what) => `PK\u0003\u0004\u0000${what}\n\u0000`;
const FIRST = { 'Trial.pptx': deck('first'), 'notes.txt': 'one\ntwo\nthree\nfour\nfive\n' };
const both = { 'Trial.pptx': deck('Marta'), 'notes.txt': 'ONE\ntwo\nthree\nfour\nfive\n' };
const mine = { 'Trial.pptx': deck('Jonas'), 'notes.txt': 'mine\ntwo\nthree\nfour\nfive\n' };

const write = (f, files) => { for (const [p, text] of Object.entries(files)) if (text === null) fs.rmSync(f.at(p)); else f.write(p, text); };
const here = (f) => Object.fromEntries(f.onDisk());
const stashes = async (f) => (await f.git('stash', 'list')).stdout.trim();
const noMarks = (f) => { for (const [p, text] of f.onDisk()) assert.doesNotMatch(text, /^(<{7}|>{7}|={7})/m, p); };
const back = (f) => codesync.bringBack(f.root, 'x', 'Jonas');
// The person's changes are put away, and the session goes on.
async function putAway(f, own, theirs) {
  write(f, own);
  const sha = await f.outside(theirs);
  assert.equal((await codesync.setAside(f.root, 'x', NOW)).stashed, true);
  assert.equal(await f.head(), sha);
  return sha;
}

// ---- what comes back --------------------------------------------------------------------------

test('a file that the session has not changed comes back as it was: changed, new, ignored, in a new folder, deleted', () => (
  folder({ ...FIRST, '.gitignore': '*.local\n', 'old/a.txt': 'a\n' }, async (f) => {
    const own = { ...mine, 'new/deck.pptx': deck('new'), 'plain.txt': 'plain\n', 'old/a.txt': null };
    f.write('my.local', 'stays\n');
    await putAway(f, own, { 'other.txt': 'other\n' });
    const r = await back(f);
    assert.deepEqual([r.back.sort(), r.copies, r.stays, r.kept], [Object.keys(own).sort(), [], [], null]);
    const { 'old/a.txt': gone, ...files } = own;
    assert.deepEqual(here(f), { ...README, '.gitignore': '*.local\n', 'my.local': 'stays\n', 'other.txt': 'other\n', ...files });
    assert.equal(gone, null);
    assert.equal(fs.existsSync(f.at('old')), false);
    assert.equal(await stashes(f), '');
    assert.equal(await codesync.latestAside(f.root, 'x'), null);
  })));

test('a file that both changed: the session\'s stays, the person\'s is beside it, and nothing is put into either', () => folder(FIRST, async (f) => {
  await putAway(f, mine, both);
  const r = await back(f);
  assert.deepEqual([r.back, r.stays], [[], []]);
  assert.deepEqual(r.copies.map((c) => [c.of, c.name]).sort(), [['Trial.pptx', 'Trial (Jonas).pptx'], ['notes.txt', 'notes (Jonas).txt']]);
  assert.deepEqual(here(f), { ...README, ...both, 'Trial (Jonas).pptx': mine['Trial.pptx'], 'notes (Jonas).txt': mine['notes.txt'] });
  assert.deepEqual(await f.status(), ['?? Trial (Jonas).pptx', '?? notes (Jonas).txt']);
  assert.equal(await stashes(f), '');
}));

test('two places of one text file: also then both versions are kept, each as it was', () => folder(FIRST, async (f) => {
  const [own, theirs] = ['one\ntwo\nthree\nfour\nFIVE\n', both['notes.txt']];
  await putAway(f, { 'notes.txt': own }, { 'notes.txt': theirs });
  await back(f);
  assert.deepEqual(here(f), { ...README, ...FIRST, 'notes.txt': theirs, 'notes (Jonas).txt': own });
}));

test('a file that the person deleted and the session changed stays, and is said; one the session deleted comes as a copy', () => folder(FIRST, async (f) => {
  await putAway(f, { 'Trial.pptx': null, 'notes.txt': mine['notes.txt'] }, { 'Trial.pptx': both['Trial.pptx'], 'notes.txt': null });
  const r = await back(f);
  assert.deepEqual([r.stays, r.back, r.copies.map((c) => c.name)], [['Trial.pptx'], [], ['notes (Jonas).txt']]);
  assert.deepEqual(here(f), { ...README, 'Trial.pptx': both['Trial.pptx'], 'notes (Jonas).txt': mine['notes.txt'] });
}));

test('a new file of the same name in the session, also one that Git leaves alone: a copy, which Git leaves alone too', () => (
  folder({ '.gitignore': '*.local\n' }, async (f) => {
    await putAway(f, { 'my.local': 'secret\n', 'new.txt': 'mine\n' }, { 'my.local': 'theirs\n', 'new.txt': 'theirs\n' });
    const r = await back(f);
    assert.deepEqual(r.copies.map((c) => [c.name, c.kept]).sort(), [['my (Jonas).local', undefined], ['new (Jonas).txt', undefined]]);
    assert.deepEqual(here(f), { ...README, '.gitignore': '*.local\n', 'my.local': 'theirs\n', 'new.txt': 'theirs\n', 'my (Jonas).local': 'secret\n', 'new (Jonas).txt': 'mine\n' });
  }).then(() => folder({ '.gitignore': 'local.cfg\n' }, async (f) => {
    await putAway(f, { 'local.cfg': 'secret\n' }, { 'local.cfg': 'theirs\n' });
    assert.deepEqual((await back(f)).copies, [{ of: 'local.cfg', name: 'local (Jonas).cfg', kept: true }]);
    assert.deepEqual(await codesync.changedPaths(f.root), []);
    assert.match(fs.readFileSync(f.at('.git/info/exclude'), 'utf8'), /^\/local \(Jonas\)\.cfg$/m);
  })).then(() => folder({ '.gitignore': '*.cfg\n!*).cfg\n' }, async (f) => {
    await putAway(f, { 'local.cfg': 'secret\n' }, { 'local.cfg': 'theirs\n' });
    assert.deepEqual((await back(f)).copies, [{ of: 'local.cfg', name: 'local (Jonas).cfg', shown: true }], 'the project asks for it');
  }))));

test('what the session has by now as the person had it is no copy', () => folder(FIRST, async (f) => {
  await putAway(f, mine, mine);
  const r = await back(f);
  assert.deepEqual([r.copies, r.stays], [[], []]);
  assert.deepEqual(await f.status(), []);
  assert.equal(await stashes(f), '');
}));

test('a file and a folder in each other\'s place', () => folder({ a: 'a\n', 'b/in.txt': 'b\n', c: 'c\n', 'd/in.txt': 'd\n' }, async (f) => {
  // The person: "a" is a folder, "b" a file. The session: "c" is a folder, "d" a file.
  fs.rmSync(f.at('a'));
  fs.rmSync(f.at('b'), { recursive: true });
  await putAway(f, { 'a/x.txt': 'mine\n', b: 'mine\n', c: 'mine\n', 'd/in.txt': 'mine\n', 'd/more.txt': 'more\n' }, { c: null, 'c/y.txt': 'theirs\n', 'd/in.txt': null, d: 'theirs\n' });
  const r = await back(f);
  assert.deepEqual(here(f), { ...README, 'a/x.txt': 'mine\n', b: 'mine\n', 'c/y.txt': 'theirs\n', 'c (Jonas)': 'mine\n', d: 'theirs\n', 'd (Jonas)/in.txt': 'mine\n', 'd (Jonas)/more.txt': 'more\n' });
  assert.deepEqual(r.stays, []);
}));

test('what the person did in the folder since then is never written over', () => folder({ ...FIRST, 'gone.txt': 'gone\n' }, async (f) => {
  await putAway(f, { ...mine, 'gone.txt': null, 'new.txt': 'new\n' }, { 'other.txt': 'x\n' });
  const since = { 'Trial.pptx': deck('later'), 'notes.txt': 'later\n', 'gone.txt': 'later\n', 'new.txt': 'later\n' };
  write(f, since);
  const r = await back(f);
  assert.deepEqual([r.back, r.stays, r.copies.length], [[], ['gone.txt'], 3]);
  assert.deepEqual(here(f), { ...README, 'other.txt': 'x\n', ...since, 'Trial (Jonas).pptx': mine['Trial.pptx'], 'notes (Jonas).txt': mine['notes.txt'], 'new (Jonas).txt': 'new\n' });
}));

test('a file changed since that Git was told not to look at is not written over', () => folder(FIRST, async (f) => {
  await putAway(f, mine, { 'other.txt': 'x\n' });
  await f.git('update-index', '--assume-unchanged', 'notes.txt');
  f.write('notes.txt', 'later\n');
  await back(f);
  assert.equal(here(f)['notes.txt'], 'later\n');
  assert.equal(here(f)['notes (Jonas).txt'], mine['notes.txt']);
}));

test('a version that was marked for the next save and then changed again is kept too', () => folder(FIRST, async (f) => {
  f.write('notes.txt', 'marked\n');
  await f.git('add', 'notes.txt');
  await putAway(f, { 'notes.txt': 'last\n' }, { 'other.txt': 'x\n' });
  await back(f);
  assert.deepEqual(here(f), { ...README, ...FIRST, 'other.txt': 'x\n', 'notes.txt': 'last\n', 'notes (Jonas).txt': 'marked\n' });
}));

test('links and files that may be run come back as such; nothing is written through a link', posix, () => folder({ 'run.sh': 'one\n', 'sub/a.txt': 'a\n' }, async (f) => {
  fs.chmodSync(f.at('run.sh'), 0o755);
  fs.symlinkSync('run.sh', f.at('link'));
  await putAway(f, { 'sub/a.txt': 'mine\n', 'sub/new.txt': 'mine\n' }, { 'other.txt': 'x\n' });
  assert.equal(fs.statSync(f.at('run.sh')).mode & 0o100, 0);
  const away = `${f.root}-away`;
  fs.renameSync(f.at('sub'), away);
  fs.symlinkSync(away, f.at('sub'));
  await back(f);
  assert.equal(fs.statSync(f.at('run.sh')).mode & 0o100, 0o100);
  assert.equal(fs.readlinkSync(f.at('link')), 'run.sh');
  assert.deepEqual([fs.readdirSync(away), fs.readFileSync(path.join(away, 'a.txt'), 'utf8')], [['a.txt'], 'a\n']);
  assert.deepEqual(fs.readdirSync(f.at('sub (Jonas)')).sort(), ['a.txt', 'new.txt']);
}));

test('line ends of Windows, as the project\'s settings write them, make no copies', () => folder({ '.gitattributes': '*.txt text eol=crlf\n', 'a.txt': 'a\n', 'b.txt': 'b\n' }, async (f) => {
  assert.equal(here(f)['a.txt'], 'a\r\n');
  await putAway(f, { 'a.txt': 'mine\r\n', 'b.txt': 'mine\r\n' }, { 'b.txt': 'theirs\n' });
  await back(f);
  const now = here(f);
  assert.deepEqual([now['a.txt'], now['b.txt'], now['b (Jonas).txt']], ['mine\r\n', 'theirs\r\n', 'mine\r\n']);
}));

// ---- names ------------------------------------------------------------------------------------

test('the name of a copy is free, and one that every computer takes', () => {
  assert.equal(nameForFile('Jonas Pell'), 'Jonas');
  assert.equal(nameForFile('Pell, Jonas'), 'Pell');
  assert.equal(nameForFile(' <A:b/c>? '), 'A');
  assert.equal(nameForFile('Zoe\u0308'), 'Zo\u00eb');
  assert.equal(nameForFile('..'), 'mine');
  assert.equal(nameForFile(null), 'mine');
  assert.equal(nameForFile('\u202eabc'), 'abc');
  assert.equal(besideName('Kitchen trial.pptx', 'Jonas'), 'Kitchen trial (Jonas).pptx');
  assert.equal(besideName('Kitchen trial.pptx', 'Jonas', 2), 'Kitchen trial (Jonas 2).pptx');
  assert.equal(besideName('Kitchen trial (Jonas).pptx', 'Jonas', 2), 'Kitchen trial (Jonas 2).pptx');
  assert.equal(besideName('Kitchen trial (Marta).pptx', 'Jonas'), 'Kitchen trial (Marta) (Jonas).pptx');
  assert.equal(besideName('.env', 'Jonas'), '.env (Jonas)');
  assert.equal(besideName('v1.2', 'Jonas', 1, true), 'v1.2 (Jonas)');
  const long = besideName(`${'\u00e9'.repeat(120)}.pptx`, 'Jonas');
  assert.ok(Buffer.byteLength(long) <= 255 && long.endsWith('\u00e9 (Jonas).pptx'), long);
});

test('a copy takes no name that is there, that the session has, or that is one of the two in another spelling', () => folder({ ...FIRST, 'notes (Jonas).txt': 'the session\'s\n' }, async (f) => {
  f.write('Trial (Jonas).pptx', 'something else\n');
  await putAway(f, { 'Trial.pptx': mine['Trial.pptx'], 'notes.txt': mine['notes.txt'] }, both);
  fs.writeFileSync(f.at('trial (jonas).PPTX'), 'on the disk\n');
  fs.rmSync(f.at('notes (Jonas).txt'));   // not on the disk, but the session's
  await back(f);
  const now = here(f);
  assert.equal(now['notes (Jonas 2).txt'], mine['notes.txt']);
  assert.equal(now['trial (jonas).PPTX'], 'on the disk\n');
  // Where the two spellings are one file, "something else" gets a name of its own too.
  assert.ok(Object.values(now).includes('something else\n'));
  assert.match(Object.keys(now).find((p) => now[p] === mine['Trial.pptx']), /^Trial \(Jonas [23]\)\.pptx$/);
  assert.equal(now['notes (Jonas).txt'], undefined);
}));

test('the session gave the file another case: a copy, and the session\'s stays', cases, () => folder({ 'notes.txt': 'one\n' }, async (f) => {
  await putAway(f, { 'notes.txt': 'mine\n', 'new.txt': 'mine\n' }, { 'notes.txt': null, 'Notes.txt': 'one\n' });
  f.write('NEW.txt', 'later\n');
  await back(f);
  assert.deepEqual(here(f), { ...README, 'NEW.txt': 'later\n', 'Notes.txt': 'one\n', 'new (Jonas).txt': 'mine\n', 'notes (Jonas).txt': 'mine\n' });
}));

test('an accent of its own, in the session and in the person\'s file', accents, () => folder({ [APART]: 'one\n' }, async (f) => {
  await putAway(f, { [APART]: 'mine\n', 'de\u0301.txt': 'mine\n' }, { [APART]: 'theirs\n' });
  await back(f);
  assert.deepEqual(f.onDisk().map(([p, text]) => [p.normalize('NFC'), text]).sort(), Object.entries({ ...README, [COMPOSED]: 'theirs\n', 'caf\u00e9 (Jonas).txt': 'mine\n', 'd\u00e9.txt': 'mine\n' }).sort());
}));

// ---- which changes ----------------------------------------------------------------------------

test('only what Conflab put away for this session: the last first, and never another stash', () => folder(FIRST, async (f) => {
  const own = async (text, message) => { f.write('notes.txt', text); await f.git('stash', 'push', '-q', '-m', message); };
  await own('own 1\n', 'conflab: something of my own');
  await putAway(f, { 'notes.txt': 'first\n' }, { 'other.txt': '1\n' });
  await own('own 2\n', 'conflab: set aside another-session 2026-12-22T10:00:00.000Z');
  await putAway(f, { 'notes.txt': 'second\n' }, { 'other.txt': '2\n' });
  await own('own 3\n', 'mine');
  const { at } = await codesync.latestAside(f.root, 'x');
  assert.equal(at, NOW.toISOString());
  await back(f);
  assert.equal(here(f)['notes.txt'], 'second\n');
  await f.git('checkout', '-q', '--', 'notes.txt');
  await back(f);
  assert.equal(here(f)['notes.txt'], 'first\n');
  assert.equal(await codesync.latestAside(f.root, 'x'), null);
  await assert.rejects(back(f), { code: 'nothing-aside' });
  assert.deepEqual((await stashes(f)).split('\n').map((l) => l.split(': ').slice(1).join(': ').replace(/^On conflab\/x: /, '')),
    ['mine', 'conflab: set aside another-session 2026-12-22T10:00:00.000Z', 'conflab: something of my own']);
}));

test('a stash that arrives in the moment before ours is taken off the list stays', posix, () => folder(FIRST, async (f) => {
  await putAway(f, mine, { 'other.txt': '1\n' });
  // The program that brings back is told of a list without the new one.
  const shim = `${f.root}-bin`;
  fs.mkdirSync(shim);
  const program = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\n"${program}" "$@"\ncode=$?\ncase "$*" in *"stash list"*) echo late > late.txt; "${program}" stash push -q -u -m late -- late.txt;; esac\nexit $code\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${shim}${path.delimiter}${PATH}`;
  try { await back(f); } finally { process.env.PATH = PATH; }
  assert.match(await stashes(f), /^stash@\{0\}: .*late/);
  assert.equal((await f.git('show', 'stash@{0}^3:late.txt')).stdout, 'late\n');
}));

// ---- half done by hand ------------------------------------------------------------------------

// What the page of 0.4.0 told the person to do.
async function popped(f, own, theirs) {
  const sha = await putAway(f, own, theirs);
  assert.notEqual((await git(f.root, ['stash', 'pop'], { allowFail: true })).code, 0);
  const step = await codesync.stepStatus(f.root, 'x', sha);
  assert.equal(step.reason, 'local-changes');
  assert.equal(step.busy, null);
  return { sha, step };
}

test('after a "git stash pop" that Git could not finish: both versions are there, the rest is back, and the folder goes on', () => folder(FIRST, async (f) => {
  const { sha, step } = await popped(f, { ...mine, 'new.txt': 'new\n' }, both);
  assert.deepEqual(step.half.sort(), ['Trial.pptx', 'notes.txt']);
  assert.match(here(f)['notes.txt'], /^<<<<<<< /);
  const r = await back(f);
  assert.deepEqual([r.copies.map((c) => c.name).sort(), r.back, r.kept], [['Trial (Jonas).pptx', 'notes (Jonas).txt'], ['new.txt'], null]);
  const all = { ...README, ...both, 'Trial (Jonas).pptx': mine['Trial.pptx'], 'notes (Jonas).txt': mine['notes.txt'], 'new.txt': 'new\n' };
  assert.deepEqual(here(f), all);
  noMarks(f);
  assert.equal(await stashes(f), '');
  // And from there on as ever.
  assert.equal((await codesync.setAside(f.root, 'x', NOW)).stashed, true);
  assert.equal((await codesync.stepStatus(f.root, 'x', sha)).inStep, true);
  await back(f);
  assert.deepEqual(here(f), all);
}));

test('the same with "Set my changes aside": it ends what is half done, and nothing is lost', () => folder(FIRST, async (f) => {
  const { sha } = await popped(f, mine, both);
  assert.equal((await codesync.setAside(f.root, 'x', new Date(NOW.getTime() + 1000), 'Jonas')).stashed, true);
  assert.equal((await codesync.stepStatus(f.root, 'x', sha)).inStep, true);
  await back(f);
  await back(f);
  assert.deepEqual(here(f), { ...README, ...both, 'Trial (Jonas).pptx': mine['Trial.pptx'], 'notes (Jonas).txt': mine['notes.txt'] });
  assert.equal(await stashes(f), '');
}));

test('half done, with a file deleted on one side', () => folder(FIRST, async (f) => {
  await popped(f, { 'Trial.pptx': null, 'notes.txt': mine['notes.txt'] }, { 'Trial.pptx': both['Trial.pptx'], 'notes.txt': null });
  const r = await back(f);
  assert.deepEqual([r.stays, r.copies.map((c) => c.name)], [['Trial.pptx'], ['notes (Jonas).txt']]);
  assert.deepEqual(here(f), { ...README, 'Trial.pptx': both['Trial.pptx'], 'notes (Jonas).txt': mine['notes.txt'] });
  assert.equal(await stashes(f), '');
}));

test('half done, and two places of one file that Git has put together: no second copy of that', () => folder(FIRST, async (f) => {
  await popped(f, { 'Trial.pptx': mine['Trial.pptx'], 'notes.txt': 'one\ntwo\nthree\nfour\nFIVE\n' }, both);
  const r = await back(f);
  assert.deepEqual([r.back, r.copies.map((c) => c.name)], [['notes.txt'], ['Trial (Jonas).pptx']]);
  assert.equal(here(f)['notes.txt'], 'ONE\ntwo\nthree\nfour\nFIVE\n');
}));

test('half done, and the person has worked on it: that is kept too, and with Git\'s lines in it outside the project', () => folder({ ...FIRST, 'more.txt': 'one\n' }, async (f) => {
  await popped(f, { ...mine, 'more.txt': 'mine\n' }, { ...both, 'more.txt': 'theirs\n' });
  f.write('notes.txt', 'put together by hand\n');
  const halfway = here(f)['more.txt'].replace('mine', 'mine, half way');
  f.write('more.txt', halfway);
  const r = await back(f);
  const now = here(f);
  assert.deepEqual([now['notes.txt'], now['notes (Jonas).txt'], now['notes (Jonas 2).txt']], [both['notes.txt'], mine['notes.txt'], 'put together by hand\n']);
  assert.deepEqual([now['more.txt'], now['more (Jonas).txt']], ['theirs\n', 'mine\n']);
  noMarks(f);
  assert.equal(r.kept, 'conflab/half-done');
  const kept = f.at('.git/conflab/half-done');
  assert.deepEqual(fs.readdirSync(kept).map((n) => fs.readFileSync(path.join(kept, n), 'utf8')), [halfway]);
}));

test('half done by a stash or a merge that has nothing to do with Conflab: it is ended the same way, and what Conflab put away stays there', () => folder(FIRST, async (f) => {
  await putAway(f, { 'other.txt': 'put away\n' }, { 'more.txt': '1\n' });
  write(f, { 'notes.txt': mine['notes.txt'] });
  await f.git('stash', 'push', '-q', '-m', 'my own');
  const sha = await f.outside(both);
  assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
  await git(f.root, ['stash', 'pop'], { allowFail: true });
  const r = await back(f);
  assert.deepEqual([r.back, r.copies.map((c) => c.name)], [[], ['notes (Jonas).txt']]);
  assert.match(await stashes(f), /^stash@\{0\}: .*my own\nstash@\{1\}: .*set aside x/);
  fs.rmSync(f.at('notes (Jonas).txt'));
  // A merge that Git keeps no note of.
  await f.git('branch', '-q', 'side', f.first);
  await f.git('checkout', '-q', 'side');
  write(f, { 'Trial.pptx': mine['Trial.pptx'] });
  await f.git('commit', '-q', '-a', '-m', 'side');
  await f.git('checkout', '-q', 'conflab/x');
  await git(f.root, ['merge', '-q', '--squash', 'side'], { allowFail: true });
  assert.deepEqual((await codesync.stepStatus(f.root, 'x', sha)).half, ['Trial.pptx']);
  assert.deepEqual((await back(f)).copies.map((c) => c.name), ['Trial (Jonas).pptx']);
  assert.equal(here(f)['Trial.pptx'], both['Trial.pptx']);
}));

test('a merge or a rebase that the person is in the middle of is left alone, and said', () => folder(FIRST, async (f) => {
  await putAway(f, { 'other.txt': 'put away\n' }, both);
  await f.git('branch', '-q', 'side', f.first);
  await f.git('checkout', '-q', 'side');
  write(f, mine);
  await f.git('commit', '-q', '-a', '-m', 'side');
  await f.git('checkout', '-q', 'conflab/x');
  await git(f.root, ['merge', '-q', 'side'], { allowFail: true });
  const before = here(f);
  const step = await codesync.stepStatus(f.root, 'x', await f.head());
  assert.deepEqual([step.busy, step.half.sort()], ['MERGE_HEAD', ['Trial.pptx', 'notes.txt']]);
  for (const act of [() => back(f), () => codesync.setAside(f.root, 'x', NOW)]) await assert.rejects(act, (err) => err.code === 'in-progress' && /git merge --abort/.test(err.message));
  assert.deepEqual(here(f), before);
  assert.match(await stashes(f), /set aside x/);
}));

// ---- a file that is in use, and a crash -------------------------------------------------------

test('a file that is open in another program: it is said, nothing is lost, and the next try has all', () => folder(FIRST, async (f) => {
  await putAway(f, { ...mine, 'new.txt': 'new\n' }, { 'other.txt': '1\n' });
  const { rename } = fs.promises;
  fs.promises.rename = async (from, to) => { if (to === f.at('Trial.pptx')) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }); return rename(from, to); };
  try {
    await assert.rejects(back(f), (err) => err.code === 'in-use' && /^"Trial\.pptx" could not be written: it may be open/.test(err.message) && /EBUSY/.test(err.detail.technical));
  } finally { fs.promises.rename = rename; }
  assert.equal(here(f)['Trial.pptx'], FIRST['Trial.pptx']);
  assert.match(await stashes(f), /set aside x/);
  assert.deepEqual((await back(f)).copies, []);
  assert.deepEqual(here(f), { ...README, ...mine, 'other.txt': '1\n', 'new.txt': 'new\n' });
}));

const START = { ...FIRST, 'same.pptx': deck('same'), 'gone.txt': 'gone\n' };
const OWN = { ...mine, 'same.pptx': deck('mine'), 'gone.txt': null, 'new/new.txt': 'new\n' };
const END = { ...README, ...both, 'same.pptx': OWN['same.pptx'], 'new/new.txt': 'new\n', 'Trial (Jonas).pptx': mine['Trial.pptx'], 'notes (Jonas).txt': mine['notes.txt'] };
for (const [what, act, prepare] of [
  ['setting aside', 'aside', async (f) => { write(f, OWN); await f.outside(both); }],
  ['bringing back', 'back', (f) => putAway(f, OWN, both)],
  ['ending what is half done', 'back', (f) => popped(f, OWN, both)],
]) {
  test(`a crash between any two steps of ${what}: nothing is lost, and the next try ends as if there had been none`, () => folder(START, async (f) => {
    await prepare(f);
    const whole = `${f.root}-whole`;
    fs.cpSync(f.root, whole, { recursive: true });
    const n = Number(await alone(whole, act, 0));
    assert.ok(n > 10, `${n} steps`);
    const crashAt = async (stop) => {
      const root = `${f.root}-${stop}`;
      fs.cpSync(f.root, root, { recursive: true });
      const g = { ...f, root, at: (p) => path.join(root, p) };
      const said = await alone(root, act, stop);
      assert.ok(said === 'ended' || (Number(said) > 0 && stop > n - 5), `step ${stop}: ${said}`);
      // Git ends its own command by itself.
      for (let i = 0; i < 200 && fs.existsSync(g.at('.git/index.lock')); i++) await new Promise((r) => setTimeout(r, 50));
      const look = () => Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
        .map((e) => [path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'), path.join(e.parentPath, e.name)])
        .filter(([p]) => !p.startsWith('.git/')).map(([p, file]) => [p, fs.readFileSync(file, 'utf8')]));
      if (act === 'aside') await codesync.setAside(root, 'x', NOW, 'Jonas');
      if (await codesync.latestAside(root, 'x') || (await codesync.stepStatus(root, 'x', (await git(root, ['rev-parse', 'HEAD'])).stdout.trim())).half) await codesync.bringBack(root, 'x', 'Jonas');
      assert.deepEqual(look(), END, `step ${stop}`);
      assert.equal((await git(root, ['stash', 'list'])).stdout, '', `step ${stop}`);
      await codesync.changedPaths(root);
      assert.deepEqual(fs.readdirSync(g.at('.git/conflab/apart')), [], `step ${stop}`);
      fs.rmSync(root, { recursive: true, force: true });
    };
    // On Windows, where a program starts slowly, every fifth step.
    const stops = Array.from({ length: n }, (_, i) => i + 1).filter((stop) => process.platform !== 'win32' || stop % 5 === 1);
    await Promise.all([0, 1, 2, 3].map(async () => { while (stops.length) await crashAt(stops.shift()); }));
  }));
}

// On Windows each of these takes milliseconds, whatever the file.
async function counted(fn) {
  const [real, git] = [{ ...fs.promises }, gitStats().started];
  let n = 0;
  for (const [name, f] of Object.entries(real)) if (typeof f === 'function') fs.promises[name] = (...a) => { n++; return f(...a); };
  try { await fn(); } finally { Object.assign(fs.promises, real); }
  return { files: n, git: gitStats().started - git };
}
const many = (text) => Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`many/f${i}.txt`, `${text}${i}\n`]));
for (const [what, first, most] of [['new files', {}, { aside: 3, back: 3 }], ['changed files', many(''), { aside: 6, back: 9 }]]) {
  test(`2000 ${what} are put away and come back in one go: few looks at each, and no more git commands than for one`, () => folder({}, async (f) => {
    write(f, first);
    await f.git('add', '-A');
    await f.git('commit', '-q', '--allow-empty', '-m', 'first');
    await f.git('push', '-q', 'origin', 'conflab/x');
    write(f, many('mine '));
    const mine = here(f);
    await f.outside({ 'other.txt': '1\n' });
    const start = performance.now();
    const aside = await counted(() => codesync.setAside(f.root, 'x', NOW));
    assert.equal(here(f)['many/f7.txt'], first['many/f7.txt']);
    let r;
    const brought = await counted(async () => { r = await back(f); });
    assert.equal(r.back.length, 2000);
    assert.deepEqual(here(f), { ...mine, 'other.txt': '1\n' });
    for (const [n, limit] of [[aside.files, most.aside], [brought.files, most.back]]) assert.ok(n <= 2000 * limit + 200, `${n} file operations`);
    assert.ok(aside.git <= 50 && brought.git <= 30, `${aside.git} and ${brought.git} git commands`);
    // For the worst only: what one computer needs says little about the next.
    assert.ok(performance.now() - start < 180000, `${Math.round(performance.now() - start)} ms`);
  }));
}

test('what is saved in the session stays as it is all the while', () => folder(FIRST, async (f) => {
  const sha = await putAway(f, mine, both);
  await back(f);
  assert.equal(await f.head(), sha);
  assert.deepEqual(await filesAt(f.root, 'HEAD'), { ...README, ...both });
}));
