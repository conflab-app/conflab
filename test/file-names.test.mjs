// Two names in a commit that are one file here: such a commit is left alone, and once it is mended the folder comes along.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as codesync from '../src/codesync.mjs';
import { git } from '../src/git.mjs';
import { COMPOSED, APART, NOW, accents, cases, SHARP, sharps, filesAt, folder, TWO, RENAMED, mended, README } from './helpers/names.mjs';

// Two names for one file: the clash, how it is mended elsewhere, one name of it.
const CLASHES = {
  'two files': [TWO, RENAMED, 'notes.txt'],
  'two files, the other renamed': [TWO, { 'notes.txt': null, 'small.txt': 'small\n' }, 'notes.txt'],
  'two files, both changed too': [TWO, { 'notes.txt': null, 'Notes.txt': 'capital 2\n', 'small.txt': 'small 2\n' }, 'notes.txt'],
  'two files with the same text': [{ 'Notes.txt': 'same\n', 'notes.txt': 'same\n' }, { 'notes.txt': null, 'small.txt': 'same\n' }, 'notes.txt'],
  'three files': [{ ...TWO, 'NOTES.txt': 'loud\n' }, { 'NOTES.txt': null, 'Notes.txt': null, 'loud.txt': 'loud\n', 'capital.txt': 'capital\n' }, 'notes.txt'],
  'two folders, one file name': [{ 'Docs/a.txt': 'capital\n', 'docs/a.txt': 'small\n' }, { 'Docs/a.txt': null, 'big/a.txt': 'capital\n' }, 'docs/a.txt'],
  'two folders, other files': [{ 'Docs/a.txt': 'capital\n', 'docs/b.txt': 'small\n' }, { 'Docs/a.txt': null, 'big/a.txt': 'capital\n' }, 'docs/b.txt'],
  'two folders deep down': [{ 'src/UI/a.txt': 'capital\n', 'src/ui/a.txt': 'small\n' }, { 'src/UI/a.txt': null, 'src/big/a.txt': 'capital\n' }, 'src/ui/a.txt'],
};
const ACCENT_CLASHES = {
  'two accents': [{ [APART]: 'capital\n', [COMPOSED]: 'small\n' }, { [APART]: null, 'other.txt': 'capital\n' }, COMPOSED],
  'two accents, the usual one goes': [{ [APART]: 'capital\n', [COMPOSED]: 'small\n' }, { [COMPOSED]: null, 'other.txt': 'small\n' }, COMPOSED],
  'two folders with an accent': [{ 'e\u0301te\u0301/a.txt': 'capital\n', '\u00e9t\u00e9/a.txt': 'small\n' }, { 'e\u0301te\u0301/a.txt': null, 'other/a.txt': 'capital\n' }, '\u00e9t\u00e9/a.txt'],
};
const SHARP_CLASH = { 'two sharp s': [{ [SHARP[0]]: 'capital\n', [SHARP[1]]: 'small\n' }, { [SHARP[0]]: null, 'other.txt': 'capital\n' }, SHARP[1]] };
const all = [...Object.entries(SHARP_CLASH).map(([k, v]) => [k, v, sharps]), ...Object.entries(CLASHES).map(([k, v]) => [k, v, cases]), ...Object.entries(ACCENT_CLASHES).map(([k, v]) => [k, v, accents])];

for (const [name, [files, change, one], here] of all) {
  test(`${name}: nothing is saved, reviewed or set aside here, whatever was done to them`, here, () => folder(files, async (f) => {
    const other = Object.keys(files).find((n) => n !== one);
    const refused = async (what) => {
      const before = [await f.head(), await f.status(), f.onDisk(), (await f.git('ls-files', '-s', '-v', '-z')).stdout, (await f.git('for-each-ref')).stdout];
      const step = await codesync.catchUp(f.root, 'x', f.first);
      assert.deepEqual([step.inStep, step.reason], [false, 'names'], what);
      assert.equal(step.clash.length, 2);
      await assert.rejects(f.save(), /On this computer the two names are one file/, what);
      await assert.rejects(f.save({ keep: undefined, paths: [one] }), /On this computer the two names are one file/, what);
      await assert.rejects(codesync.reviewWork(f.root, 'x', f.first), /On this computer the two names are one file/, what);
      await assert.rejects(codesync.setAside(f.root, 'x', NOW), /On this computer the two names are one file/, what);
      assert.deepEqual([await f.head(), await f.status(), f.onDisk(), (await f.git('ls-files', '-s', '-v', '-z')).stdout, (await f.git('for-each-ref')).stdout], before, what);
    };
    await refused('untouched');
    f.write(one, 'edited\n');
    await refused('edited');
    await git(f.root, ['add', '-A'], { allowFail: true });   // Git itself refuses it for some folders
    await refused('marked for the next commit');
    await f.git('reset', '-q', '--hard');
    fs.rmSync(f.at(one));
    await refused('deleted');
    await f.git('reset', '-q', '--hard');
    await git(f.root, ['-c', 'core.precomposeunicode=false', 'rm', '-q', '-f', '--', other]);
    await refused('git rm');
    await f.git('reset', '-q', '--hard');
    await git(f.root, ['-c', 'core.precomposeunicode=false', 'mv', '--', one, 'moved.txt']);
    await refused('git mv');
    assert.deepEqual(await filesAt(f.remote, 'conflab/x'), { ...README, ...files });
  }));

  test(`${name}: once one is renamed elsewhere, a folder that nobody changed comes along`, here, () => folder(files, async (f) => {
    const sha = await f.outside(change);
    const step = await codesync.catchUp(f.root, 'x', sha);
    assert.deepEqual([step.inStep, step.reason, step.files], [true, null, []]);
    assert.deepEqual(f.onDisk().map(([, text]) => text).sort(), Object.values(mended(files, change)).sort());
    assert.deepEqual(await filesAt(f.root, 'HEAD'), mended(files, change));
    assert.deepEqual(await codesync.changedPaths(f.root, sha), []);
  }));
}
