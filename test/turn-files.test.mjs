// Which changed files a turn may share without asking (src/turn-files.mjs), and the titles of commits (src/titles.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { among, heldBack, inFolders, watchFiles } from '../src/turn-files.mjs';
import { NEUTRAL, shareTitle, turnTitle } from '../src/titles.mjs';
import { withRealPaths } from '../src/tool-run.mjs';
import { foldsNames } from '../src/names.mjs';

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflab turn é '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const T = Date.parse('2026-12-20T12:00:00.500Z');
const at = (dir, name, ms) => {
  fs.writeFileSync(path.join(dir, name), 'x');
  fs.utimesSync(path.join(dir, name), new Date(ms), new Date(ms));
  return { path: name, isNew: false, gone: false };
};

test('the times of a known file: inside a command, a coarse clock\'s, and outside', (t) => {
  const dir = folder(t);
  const made = { wrote: [], commands: [{ from: T, to: T + 1000 }], began: T - 60000 };
  const held = (ms) => heldBack(dir, [at(dir, 'a', ms)], made).length === 1;
  assert.deepEqual([T, T + 1000, T - 1500].map(held), [false, false, false]);
  assert.deepEqual([T - 2500, T + 1100, T + 60000].map(held), [true, true, true]);
  const entry = at(dir, 'a', T);
  assert.deepEqual(heldBack(dir, [entry], { ...made, commands: [] }), ['a'], 'no command ran');
  assert.deepEqual(heldBack(dir, [entry], { ...made, commands: [], wrote: ['a'] }), []);
  assert.deepEqual(heldBack(dir, [{ ...entry, isNew: true }], made), ['a'], 'a new file: always');
  const gone = { path: 'gone', isNew: false, gone: true };
  assert.deepEqual(heldBack(dir, [gone], { ...made, commands: [] }), ['gone']);
  // A deletion: by the time of the folder it was in, or of the nearest one that is left.
  fs.mkdirSync(path.join(dir, 'sub'));
  for (const [p, where] of [['gone', dir], ['no/more/gone', dir], ['sub/gone', path.join(dir, 'sub')]]) {
    for (const [ms, held] of [[T + 500, []], [T + 60000, [p]]]) {
      fs.utimesSync(where, new Date(ms), new Date(ms));
      assert.deepEqual(heldBack(dir, [{ ...gone, path: p }], made), held, `${p} ${ms - T}`);
    }
    assert.deepEqual(heldBack(dir, [{ ...gone, path: p }], { ...made, wrote: [p.startsWith('sub') ? 'sub/new' : 'new'] }), [], 'the AI wrote there: that can be its time');
  }
});

test('a command that gives a file an old time (unpacking an archive): when that happened counts', (t) => {
  const dir = folder(t);
  const now = Date.now();
  const entry = at(dir, 'old', Date.parse('1985-10-26T08:15:00Z'));
  assert.deepEqual(heldBack(dir, [entry], { commands: [{ from: now - 100, to: Date.now() }], began: now - 5000 }), []);
  assert.deepEqual(heldBack(dir, [entry], { commands: [{ from: now - 90000, to: now - 80000 }], began: now - 99000 }), ['old']);
});

test('what a run did: only edits that were reported as done, commands from start to result; a refused one is none', (t) => {
  const dir = folder(t);
  let ms = 100;
  const f = watchFiles(withRealPaths([dir]), () => ms);
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), '');
  f.edit('1', [path.join(dir, 'sub', 'a.txt')]);
  f.over('1');
  f.edit('2', ['failed.txt']);
  f.over('2', { failed: true });
  f.edit('3', ['refused.txt']);
  f.over('3');
  f.over('3', { refused: true });
  f.edit('4', ['no result.txt']);
  f.edit('5', [path.join(dir, '..', 'outside.txt'), 'b.txt']);
  f.over('5');
  f.command('c1');
  ms = 200;
  f.over('c1', { failed: true });
  f.command('c2');
  f.over('c2', { refused: true });
  f.command('c3');
  f.over('c3');
  f.command('c4');
  ms = 300;
  assert.deepEqual(f.result(), { wrote: ['sub/a.txt', 'b.txt'], commands: [{ from: 100, to: 200 }, { from: 200, to: 200 }, { from: 200, to: 300 }] });
});

test('a file edited through a linked folder is known by its own name', { skip: process.platform === 'win32' && 'links need rights there' }, (t) => {
  const dir = folder(t);
  fs.mkdirSync(path.join(dir, 'real'));
  fs.writeFileSync(path.join(dir, 'real', 'a.txt'), '');
  fs.symlinkSync('real', path.join(dir, 'link'));
  const f = watchFiles(withRealPaths([dir]));
  f.edit('1', ['link/a.txt']);
  f.over('1');
  assert.ok(f.result().wrote.includes('real/a.txt'));
});

test('where two spellings are one file, the AI\'s spelling counts', { skip: !foldsNames(process.cwd()) && 'not on this disk' }, (t) => {
  const dir = folder(t);
  fs.mkdirSync(path.join(dir, '.git'));   // off the Mac, it says how the disk treats names (foldsNames)
  const entry = { path: 'Caf\u00e9.txt', isNew: true, gone: false };
  assert.deepEqual(heldBack(dir, [entry], { wrote: ['cafe\u0301.TXT'] }), []);
});

test('whole new folders are one line; a folder the commit has, one with something else in it, and one file alone are not', () => {
  const fresh = (path, more) => ({ path, isNew: true, gone: false, fresh: true, ...more });
  const inCommit = (dir) => ['src', 'src/old'].includes(dir);
  const rows = (entries, apart) => inFolders(entries, inCommit, apart).map((r) => `${r.name} ${r.files} ${r.keep}`);
  assert.deepEqual(rows([
    { path: 'src/a.js', isNew: false, gone: false, fresh: false }, fresh('n/1'), fresh('src/new/x/1'), fresh('n/deep/2'), fresh('src/new/2'), fresh('src/old/3'), fresh('one/1'), fresh('own project/'),
  ]), ['src/a.js 1 false', 'n/ 2 true', 'src/new/ 2 true', 'src/old/3 1 true', 'one/1 1 true', 'own project/ 1 true']);
  assert.deepEqual(rows([fresh('n/1'), fresh('n/2', { fresh: false })]), ['n/1 1 true', 'n/2 1 false']);
  assert.deepEqual(rows([fresh('n/1'), fresh('n/2')], (p) => p === 'n/2'), ['n/1 1 true', 'n/2 1 false']);
  const has = among(['a/', 'b/c.txt']);
  assert.deepEqual(['a/x/y', 'a/', 'a', 'ab', 'b/c.txt', 'b/d.txt'].map(has), [true, true, false, false, true, false]);
});

test('the title of a turn\'s commit', () => {
  const names = ['Karl', 'Tobias M\u00fcller', 'Mark'];
  const of = (s) => turnTitle(s, names);
  assert.equal(of('Added a badge.'), 'Added a badge.');
  assert.equal(of('Did what Tobias M\u00fcller and Karl asked, for M\u00fcller\'s list'), 'Did what someone and someone asked, for someone\'s list');
  assert.equal(of('Mark as read works; mark all too, Karlsruhe stays'), 'someone as read works; mark all too, Karlsruhe stays');
  for (const s of ['', '  ', undefined, 'fixup! x', 'Squash! x', 'Merge the two lists', 'Revert it', 'Added x [skip ci]', '[no ci] x', 'x ***NO_CI***', 'Fixes #12', 'Closes a/b#3',
    'See GH-4', 'For !7', 'Did https://github.com/a/b/issues/4', '@tobias asked', 'Told (@karl)']) assert.equal(of(s), NEUTRAL, String(s));
  assert.equal(of('Mailed <email> and set a:b'), 'Mailed <email> and set a:b');
  const long = of(`Added ${'word '.repeat(40)}`);
  assert.ok(Array.from(`conflab: ${long}`).length <= 72 && long.endsWith('word\u2026'), long);
  assert.equal(of('two\nlines\u202e'), 'two lines');
});

test('the title of files shared after a review', () => {
  assert.equal(shareTitle(['a.txt']), 'Share a.txt');
  assert.equal(shareTitle(['a.txt', 'b c.txt']), 'Share a.txt and b c.txt');
  assert.equal(shareTitle(['a', 'b', 'c', 'd']), 'Share a, b and 2 more');
  assert.equal(shareTitle(['x'.repeat(90)]), 'Share one file');
  assert.equal(shareTitle(['[skip ci].txt', 'b']), 'Share 2 files');
});
