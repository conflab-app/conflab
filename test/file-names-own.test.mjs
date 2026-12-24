// What of the names in a folder is the person's own, which names are one file, and paths longer than Windows allows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as codesync from '../src/codesync.mjs';
import { git, gitStats, longPaths } from '../src/git.mjs';
import { fold, takeLongPaths, tooLongText } from '../src/names.mjs';
import { COMPOSED, APART, NOW, oneFile, foldsAccents, foldsCases, accents, cases, filesAt, README, folder, TWO, RENAMED, mended, sorted } from './helpers/names.mjs';

// What a person can have done to the two names, and what must be found again after Set aside.
const DONE = {
  edited: (f) => f.write('notes.txt', 'mine\n'),
  'edited and marked': async (f) => { f.write('notes.txt', 'mine\n'); await f.git('add', '-A'); },
  'edited, and Git told not to look (skip-worktree)': async (f) => {
    await f.git('update-index', '--skip-worktree', 'Notes.txt', 'notes.txt');
    f.write('notes.txt', 'mine\n');
  },
  'edited, and Git told not to look (assume-unchanged)': async (f) => {
    await f.git('update-index', '--assume-unchanged', 'Notes.txt', 'notes.txt');
    f.write('notes.txt', 'mine\n');
  },
  'edited, and one name taken out of Git': async (f) => { f.write('notes.txt', 'mine\n'); await f.git('rm', '-q', '--cached', '-f', 'Notes.txt'); },
  deleted: (f) => fs.rmSync(f.at('notes.txt')),
  'git rm': (f) => f.git('rm', '-q', '-f', 'Notes.txt'),
  'git mv': (f) => f.git('mv', 'notes.txt', 'moved.txt'),
  'renamed on the disk': (f) => fs.renameSync(f.at('notes.txt'), f.at('moved.txt')),
};
for (const [what, act] of Object.entries(DONE)) {
  test(`two names for one file, ${what}: that is the person's change, and Set aside keeps it`, cases, () => folder(TWO, async (f) => {
    await act(f);
    const [before, index] = [f.onDisk(), (await f.git('ls-files', '-s', '-v', '-z')).stdout];
    const sha = await f.outside(RENAMED);
    const step = await codesync.catchUp(f.root, 'x', sha);
    assert.equal(step.reason, 'local-changes');
    assert.deepEqual(f.onDisk(), before);
    assert.equal((await f.git('ls-files', '-s', '-v', '-z')).stdout, index);
    const aside = await codesync.setAside(f.root, 'x', NOW);
    assert.equal(aside.stashed, true);
    assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
    assert.deepEqual(f.onDisk(), sorted(mended(TWO, RENAMED)));
    const kept = Object.values({ ...await filesAt(f.root, 'refs/stash'), ...((await git(f.root, ['rev-parse', '-q', '--verify', 'refs/stash^3'], { allowFail: true })).code === 0 ? await filesAt(f.root, 'refs/stash^3') : {}) });
    if (what.startsWith('edited')) assert.ok(kept.includes('mine\n'), JSON.stringify(kept));
    if (/mv|renamed/.test(what)) assert.ok(kept.includes('small\n'), JSON.stringify(kept));
    assert.deepEqual(await filesAt(f.remote, 'conflab/x'), mended(TWO, RENAMED));
  }));
}

test('two names for one file: another change in the folder stays, and the folder waits for it only when it is in the way', cases, () => (
  folder(TWO, async (f) => {
    f.write('mine.txt', 'mine\n');
    const sha = await f.outside(RENAMED);
    const step = await codesync.catchUp(f.root, 'x', sha);
    assert.deepEqual([step.reason, step.files], ['local-changes', ['mine.txt']]);
    assert.equal(fs.readFileSync(f.at('notes.txt'), 'utf8'), 'small\n');
    fs.renameSync(f.at('mine.txt'), path.join(path.dirname(f.root), 'mine.txt'));
    assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
  })));

test('two names for one file: when Git cannot come along, the file is back where it was', cases, () => folder(TWO, async (f) => {
  const before = f.onDisk();
  const sha = await f.outside({ ...RENAMED, 'own.txt': 'theirs\n' });
  // An ignored file of the person's in the way.
  fs.writeFileSync(f.at('.git/info/exclude'), 'own.txt\n');
  f.write('own.txt', 'mine\n');
  assert.deepEqual((await codesync.catchUp(f.root, 'x', sha)).files, ['own.txt']);
  assert.deepEqual(f.onDisk(), [...before, ['own.txt', 'mine\n']].sort());
  fs.rmSync(f.at('own.txt'));
  // Another program holds the index.
  fs.writeFileSync(f.at('.git/index.lock'), '');
  await assert.rejects(codesync.catchUp(f.root, 'x', sha));
  assert.deepEqual(f.onDisk(), before);
  fs.rmSync(f.at('.git/index.lock'));
  assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
}));

test('two names for one file: a file edited in the moment it is moved is the person\'s, and back at once', cases, () => folder(TWO, async (f) => {
  const sha = await f.outside(RENAMED);
  const { rename } = fs.promises;
  fs.promises.rename = async (from, to) => {
    if (from === f.at('notes.txt')) fs.writeFileSync(from, 'mine\n');
    return rename(from, to);
  };
  try { await assert.rejects(codesync.catchUp(f.root, 'x', sha), /changed just now/); } finally { fs.promises.rename = rename; }
  assert.equal(fs.readFileSync(f.at('notes.txt'), 'utf8'), 'mine\n');
  assert.equal((await codesync.catchUp(f.root, 'x', sha)).reason, 'local-changes');
}));

// ---- which names are one file ------------------------------------------------------------------

// Asked are only the characters whose ways to change case or form do not agree, and those that several others lead to: some
// hundreds. All 159,832 were tried once on a Mac: any pair missed there is missed here too.
test('no two names that this disk takes for one are missed, over all characters', cases, () => {
  const ways = [(c) => c.toLowerCase(), (c) => c.toUpperCase().toLowerCase(), (c) => c.toLowerCase().toUpperCase().toLowerCase(), (c) => c.normalize('NFD').toUpperCase().toLowerCase()];
  const [asked, from] = [new Set(), new Map()];
  for (let i = 0x21; i < 0x110000; i++) {
    const c = i === 0x2f || i === 0x3a || (i >= 0xd800 && i < 0xe000) ? '' : String.fromCodePoint(i);
    if (!/^[\p{L}\p{M}\p{N}\p{P}\p{S}\p{Cf}]$/u.test(c)) continue;
    const to = new Set(ways.map((way) => way(c).normalize('NFC')));
    if (to.size > 1) for (const x of [c, ...to, c.toUpperCase(), c.normalize('NFD')]) asked.add(x);
    for (const x of to) from.set(x, [...from.get(x) ?? [], c]);
  }
  for (const [x, all] of from) if (all.length > 2) for (const c of [x, ...all]) asked.add(c);
  assert.ok(asked.size > 500 && asked.size < 1000, `${asked.size} names`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-all-'));
  try {
    const [made, missed] = [new Set(), []];
    for (const c of asked) {
      const name = `x${c}y`;
      try {
        fs.closeSync(fs.openSync(path.join(dir, name), 'wx'));
      } catch (err) {
        if (err.code !== 'EEXIST') continue;   // no name for this disk
        if (!made.has(fold(name))) missed.push([...c].map((x) => x.codePointAt(0).toString(16)).join(' '));
      }
      made.add(fold(name));
    }
    assert.deepEqual(missed, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('two names that only look like one file are two files, and cost nothing more', () => {
  const [a, b] = ['\u0131.txt', 'i.txt'];   // an i without its dot
  assert.equal(oneFile(a, b), false);
  return folder({ [a]: 'one\n', [b]: 'two\n' }, async (f) => {
    assert.equal(fold(a), fold(b));
    assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
    for (const text of ['1\n', '2\n']) {
      f.write(a, text);
      f.write(b, text);
      const before = gitStats().started;
      assert.deepEqual((await codesync.changedPaths(f.root, f.first)).sort(), [a, b].sort());
      assert.equal(gitStats().started - before, 1);
    }
    assert.equal((await f.save()).committed, true);
    assert.deepEqual(await filesAt(f.root, 'HEAD'), { ...README, [a]: '2\n', [b]: '2\n' });
  });
});

// ---- a file of the person's own in another spelling ------------------------------------------

for (const [what, mine, theirs, here] of [
  ['another case', 'config.local', 'Config.local', cases],
  ['another accent', 'cafe\u0301.local', 'caf\u00e9.local', accents],
  ['a folder of another case', 'my.local/a.txt', 'My.local/a.txt', cases],
  ['a file where the session has a folder', 'my.local', 'My.local/a.txt', cases],
]) {
  test(`an ignored file of the person's own, ${what}: nothing is written over it, on any way`, here, () => folder({ '.gitignore': '*.local\n' }, async (f) => {
    f.write(mine, 'MINE\n');
    const sha = await f.outside({ [theirs]: 'theirs\n' });
    const [before, head] = [f.onDisk(), await f.head()];
    const kept = async () => {
      assert.deepEqual(f.onDisk(), before);
      assert.equal(await f.head(), head);
      assert.equal((await f.git('stash', 'list')).stdout, '');
    };
    const step = await codesync.catchUp(f.root, 'x', sha);
    assert.equal(step.reason, 'local-changes');
    assert.equal(step.files.length, 1);
    await kept();
    await assert.rejects(codesync.setAside(f.root, 'x', NOW), (err) => err.code === 'dirty' && /^These files of yours are in the way and would be overwritten: .+ Move them out of this folder/.test(err.message));
    await kept();
    const move = await codesync.moveTo(f.root, 'x', { from: head, to: sha });
    assert.deepEqual([move.moved, move.own.length], [false, 1]);
    await kept();
    fs.rmSync(f.at(mine.split('/')[0]), { recursive: true });
    assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
  }));
}

for (const [what, mine, theirs, here, first = {}] of [
  ['the same accent, the first of the session', 'cafe\u0301.local', { 'cafe\u0301.local': 'theirs\n' }, accents],
  ['the same accent in a folder\'s name', 'e\u0301.local/a', { 'e\u0301.local/a': 'theirs\n' }, accents],
  ['a file where the session has a folder', 'my.local', { 'my.local/a': 'theirs\n' }, {}],
  ['a folder where the session has a file', 'my.local/a', { 'my.local': 'theirs\n' }, {}],
  ['in a folder of the session that becomes a file', 'dir/my.local', { 'dir/a': null, dir: 'theirs\n' }, {}, { 'dir/a': 'a\n' }],
  ['the same, in another case', 'dir/my.local', { 'dir/a': null, Dir: 'theirs\n' }, cases, { 'dir/a': 'a\n' }],
]) {
  test(`an ignored file of the person's own, ${what}: Set aside keeps it`, here, () => folder({ '.gitignore': '*.local\n', ...first }, async (f) => {
    f.write(mine, 'MINE\n');
    const before = f.onDisk();
    const sha = await f.outside(theirs);
    assert.equal((await codesync.catchUp(f.root, 'x', sha)).reason, 'local-changes');
    assert.deepEqual(f.onDisk(), before);
    assert.equal((await codesync.setAside(f.root, 'x', NOW)).stashed, true);
    assert.deepEqual(Object.values(await filesAt(f.root, 'refs/stash^3')), ['MINE\n']);
    assert.equal(await f.head(), sha);
    assert.deepEqual(f.onDisk().map(([, text]) => text).sort(), Object.values(await filesAt(f.root, sha)).sort());
  }));
}

for (const theirs of ['my.local', 'my.local/a']) {
  test(`an ignored folder that is a project of its own, the session has "${theirs}": Set aside asks to move it, and it stays`, () => folder({ '.gitignore': '*.local\n' }, async (f) => {
    f.write('my.local/a', 'MINE\n');
    await git(f.at('my.local'), ['init', '-q']);
    const head = await f.head();
    await f.outside({ [theirs]: 'theirs\n' });
    await assert.rejects(codesync.setAside(f.root, 'x', NOW), (err) => err.code === 'dirty' && /overwritten: my\.local\/\. Move them out/.test(err.message));
    assert.equal(fs.readFileSync(f.at('my.local/a'), 'utf8'), 'MINE\n');
    assert.equal(await f.head(), head);
  }));
}

test('an ignored file of the person\'s own that is in nobody\'s way stays where it is', () => folder({ '.gitignore': '*.local\n' }, async (f) => {
  f.write('my.local', 'MINE\n');
  f.write('dir/my.local', 'MINE\n');
  await f.outside({ 'dir/a': 'a\n', 'my.locals': 'theirs\n' });
  assert.equal((await codesync.setAside(f.root, 'x', NOW)).stashed, false);
  assert.deepEqual([f.at('my.local'), f.at('dir/my.local')].map((p) => fs.readFileSync(p, 'utf8')), ['MINE\n', 'MINE\n']);
}));

// ---- Set aside after git mv --------------------------------------------------------------------

for (const [what, act] of Object.entries({
  'git mv': (f) => f.git('mv', 'a.txt', 'b.txt'),
  'git mv, then edited': async (f) => { await f.git('mv', 'a.txt', 'b.txt'); f.write('b.txt', 'mine\n'); },
  'git rm': (f) => f.git('rm', '-q', 'a.txt'),
  'git rm --cached': async (f) => { await f.git('rm', '-q', '--cached', 'a.txt'); f.write('a.txt', 'mine\n'); },
  'a folder in its place': async (f) => { await f.git('rm', '-q', 'a.txt'); f.write('a.txt/in.txt', 'mine\n'); await f.git('add', '-A'); },
  'a folder in its place, not marked': async (f) => { await f.git('rm', '-q', 'a.txt'); f.write('a.txt/in.txt', 'mine\n'); },
  'git mv of a folder': (f) => f.git('mv', 'dir', 'moved'),
})) {
  test(`Set aside after ${what}: all is kept, and the folder is clean`, () => folder({ 'a.txt': 'a\n', 'dir/b.txt': 'b\n' }, async (f) => {
    await act(f);
    const mine = f.onDisk();
    assert.equal((await codesync.setAside(f.root, 'x', NOW)).stashed, true);
    assert.deepEqual(await f.status(), []);
    assert.deepEqual(f.onDisk(), sorted({ ...README, 'a.txt': 'a\n', 'dir/b.txt': 'b\n' }));
    await f.git('stash', 'pop');
    assert.deepEqual(f.onDisk(), mine);
  }));
}

// ---- an accent stored as a character of its own -----------------------------------------------

test('an accent of its own: Git sees no change, and a save is whole, with what hooks and renames do', accents, () => (
  folder({ [APART]: 'one\n', 'e\u0301te\u0301/a.txt': 'a\n', 'Old.txt': 'old\n', 'Case.txt': 'case\n', 'thing': 'file\n', 'dir/x.txt': 'x\n' }, async (f) => {
    assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
    f.write(COMPOSED, 'two\n');                       // the same file, by its other spelling
    f.write('\u00e9t\u00e9/new.txt', 'new\n');        // a new file in the folder
    f.write('d\u00e9j\u00e0.txt', 'usual\n');         // a new accent, the usual way
    f.write('nai\u0308ve.txt', 'mac\n');              // and as a Mac program can store it
    await f.git('mv', 'Old.txt', 'renamed.txt');
    await f.git('mv', 'Case.txt', 'case.txt');
    fs.rmSync(f.at('thing'));
    f.write('thing/inside.txt', 'inside\n');
    fs.writeFileSync(f.at('.git/hooks/pre-commit'), '#!/bin/sh\necho hook > hook.txt\ngit add hook.txt\n', { mode: 0o755 });
    const save = await f.save();
    assert.equal(save.committed, true);
    assert.deepEqual(await filesAt(f.root, 'HEAD'), {
      ...README, [APART]: 'two\n', 'e\u0301te\u0301/a.txt': 'a\n', 'e\u0301te\u0301/new.txt': 'new\n', 'd\u00e9j\u00e0.txt': 'usual\n', 'na\u00efve.txt': 'mac\n',
      'renamed.txt': 'old\n', 'case.txt': 'case\n', 'thing/inside.txt': 'inside\n', 'dir/x.txt': 'x\n', 'hook.txt': 'hook\n',
    });
    assert.deepEqual(await codesync.changedPaths(f.root, save.sha), []);
  })));

test('an accent of its own: a file that Git has the usual way and the disk the other way is no change', accents, () => (
  folder({ [APART]: 'one\n', 'd\u00e9j\u00e0/vu\u00e9.txt': 'usual\n' }, async (f) => {
    fs.renameSync(f.at('d\u00e9j\u00e0/vu\u00e9.txt'), f.at('d\u00e9j\u00e0/vue\u0301.txt'));
    fs.renameSync(f.at('d\u00e9j\u00e0'), f.at('de\u0301ja\u0300'));
    assert.deepEqual(await codesync.changedPaths(f.root, f.first), []);
    f.write('de\u0301ja\u0300/vue\u0301.txt', 'edited\n');
    assert.deepEqual((await f.save()).files, ['d\u00e9j\u00e0/vu\u00e9.txt']);
    assert.deepEqual(Object.keys(await filesAt(f.root, 'HEAD')).sort(), ['README.md', APART, 'd\u00e9j\u00e0/vu\u00e9.txt'].sort());
  })));

test('an accent of its own: a second spelling never goes in, also marked by hand, committed by hand or by a hook', accents, () => (
  folder({ [APART]: 'one\n' }, async (f) => {
    // The person's own git marks the usual spelling as a new file.
    await git(f.root, ['-c', 'core.precomposeunicode=true', 'add', '-A']);
    readsAs(await codesync.changedPaths(f.root, f.first), []);
    f.write(APART, 'two\n');
    await git(f.root, ['-c', 'core.precomposeunicode=true', 'add', '-A']);
    readsAs(await codesync.changedPaths(f.root, f.first), [APART]);
    const { tree } = await codesync.reviewWork(f.root, 'x', f.first);
    assert.deepEqual(await filesAt(f.root, tree), { ...README, [APART]: 'two\n' });
    // A hook brings it in: the save says so, and there is nothing to push.
    const blob = (await f.git('rev-parse', `HEAD:${'README.md'}`)).stdout.trim();
    fs.writeFileSync(f.at('.git/hooks/pre-commit'), `#!/bin/sh\nprintf '100644 ${blob}\\tcaf\\303\\251.txt\\n' | git update-index --index-info\n`, { mode: 0o755 });
    await assert.rejects(f.save(), (err) => err.code === 'conflict' && /accents are stored in two ways/.test(err.message));
    // The commit is taken back, so that nothing of it is in a later review: only the person's edit is.
    assert.equal(await f.head(), f.first);
    readsAs(await codesync.changedPaths(f.root, f.first), [APART]);
    assert.deepEqual(await filesAt(f.root, (await codesync.reviewWork(f.root, 'x', f.first)).tree), { ...README, [APART]: 'two\n' });
    const aside = await codesync.setAside(f.root, 'x', NOW);
    assert.equal(aside.branches.length, 0);
    assert.deepEqual(f.onDisk(), sorted({ ...README, [APART]: 'one\n' }));
    assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
  })));
const readsAs = (found, wanted) => assert.deepEqual(found, wanted);

test('two names that differ by case: a second one never goes in from here', cases, () => folder({ 'Notes.txt': 'one\n' }, async (f) => {
  const blob = (await f.git('rev-parse', 'HEAD:README.md')).stdout.trim();
  await git(f.root, ['update-index', '--index-info'], { input: `100644 ${blob}\tnotes.txt\n` });
  await assert.rejects(f.save(), /"Notes\.txt" and "notes\.txt"/);
  assert.equal(await f.head(), f.first, 'nothing was committed');
}));

test('an accent of its own: Set aside keeps an edited file, a deleted, a renamed and a new one', accents, async () => {
  const acts = {
    edited: (f) => f.write(APART, 'mine\n'),
    marked: async (f) => { f.write(APART, 'mine\n'); await git(f.root, ['-c', 'core.precomposeunicode=false', 'add', '-A']); f.write(APART, 'mine 2\n'); },
    deleted: (f) => fs.rmSync(f.at(APART)),
    renamed: (f) => fs.renameSync(f.at(APART), f.at('moved.txt')),
    'new one': (f) => f.write('e\u0301te\u0301.txt', 'mine\n'),
  };
  for (const [what, act] of Object.entries(acts)) {
    await folder({ [APART]: 'one\n' }, async (f) => {
      await act(f);
      assert.equal((await codesync.catchUp(f.root, 'x', f.first)).reason, 'local-changes', what);
      const mine = f.onDisk();
      await codesync.setAside(f.root, 'x', NOW);
      assert.deepEqual(f.onDisk(), sorted({ ...README, [APART]: 'one\n' }), what);
      assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true, what);
      await git(f.root, ['-c', 'core.precomposeunicode=false', 'stash', 'pop']);
      assert.deepEqual(f.onDisk(), mine, what);
    });
  }
});

test('an accent of its own: marked in the other spelling and then edited again, both texts are in what Set aside keeps', accents, () => (
  folder({ [APART]: 'one\n' }, async (f) => {
    f.write(APART, 'mine\n');
    await git(f.root, ['-c', 'core.precomposeunicode=true', 'add', '-A']);
    f.write(APART, 'mine 2\n');
    assert.equal((await codesync.catchUp(f.root, 'x', f.first)).reason, 'local-changes');
    await codesync.setAside(f.root, 'x', NOW);
    assert.deepEqual(f.onDisk(), sorted({ ...README, [APART]: 'one\n' }));
    assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
    assert.equal((await filesAt(f.root, 'refs/stash'))[APART], 'mine 2\n');
    assert.equal((await filesAt(f.root, 'refs/stash^2'))[COMPOSED], 'mine\n');
  })));

test('where the disk keeps all names apart, two such names are two files like any other', { skip: foldsAccents || foldsCases ? 'this disk does not' : false }, () => (
  folder({ ...TWO, [APART]: 'one\n', [COMPOSED]: 'two\n' }, async (f) => {
    f.write('notes.txt', 'edited\n');
    fs.rmSync(f.at(APART));
    assert.deepEqual((await f.save()).files.sort(), [APART, 'notes.txt'].sort());
    assert.deepEqual(await filesAt(f.root, 'HEAD'), { ...README, 'Notes.txt': 'capital\n', 'notes.txt': 'edited\n', [COMPOSED]: 'two\n' });
  })));

test('the names of a commit are asked once, and 100,000 of them cost no time that anybody sees', () => folder({}, async (f) => {
  const blob = (await f.git('rev-parse', 'HEAD:README.md')).stdout.trim();
  let input = '';
  for (let i = 0; i < 100000; i++) input += `100644 ${blob}\tsrc/part${i % 300}/Module${i}.txt\n`;
  await git(f.root, ['update-index', '--index-info'], { input });
  await f.git('commit', '-q', '-m', 'many');
  const sha = await f.head();
  const [before, start] = [gitStats().started, performance.now()];
  assert.equal(await codesync.clashAt(f.root, sha), null);
  const took = performance.now() - start;
  assert.equal(await codesync.clashAt(f.root, sha), null);
  assert.equal(gitStats().started - before, foldsAccents || foldsCases ? 1 : 0);
  assert.ok(took < 2000, `${Math.round(took)} ms`);
}));

// ---- long names -------------------------------------------------------------------------------

test('Git is told to take long paths on Windows, and only there', () => {
  assert.deepEqual(longPaths('win32'), ['-c', 'core.longpaths=true']);
  assert.deepEqual([longPaths('darwin'), longPaths('linux')], [[], []]);
});

// A path that Windows takes only when Git is told to; no part of it is too long by itself.
const DEEP = `long/${'a-long-folder-name/'.repeat(14)}deep.txt`;
const folds = { skip: foldsCases ? false : 'names are looked at only where the disk folds them' };
// What Git is told in this clone, and what the person's own settings elsewhere say.
const told = async (f, scope = '--local') => (await git(f.root, ['config', scope, '--get-all', 'core.longpaths'], { allowFail: true })).stdout.trim();
// `fn` as on Windows.
async function onWindows(fn) {
  const was = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...was, value: 'win32' });
  try { return await fn(); } finally { Object.defineProperty(process, 'platform', was); }
}

test('a path longer than Windows allows: Git is told in this clone, before the file is there, once', folds, () => folder({}, async (f) => {
  assert.equal(await takeLongPaths(f.root, f.first, 'win32'), null);
  assert.equal(await told(f), '', 'not without such a path');
  const sha = await f.outside({ [DEEP]: 'deep\n' });
  await f.git('fetch', '-q', 'origin');
  for (const platform of ['darwin', 'linux']) assert.equal(await takeLongPaths(f.root, sha, platform), null);
  assert.equal(await told(f), '', 'only on Windows');
  const step = await onWindows(() => codesync.catchUp(f.root, 'x', sha));
  assert.equal(step.inStep, true);
  assert.equal(await told(f), 'true');
  assert.equal(fs.readFileSync(f.at(DEEP), 'utf8'), 'deep\n');
  const before = gitStats().started;
  assert.equal(await takeLongPaths(f.root, sha, 'win32'), null);
  assert.equal(gitStats().started, before, 'asked once');
}));

test('a name longer than Windows allows at all: said before Git writes any file, also beside a longer path', folds, () => folder({}, async (f) => {
  const name = `sub/${'x'.repeat(252)}.txt`;
  const sha = await f.outside({ [name]: 'one\n', [DEEP]: 'deep\n', 'a-first.txt': 'two\n' });
  const step = await onWindows(() => codesync.catchUp(f.root, 'x', sha));
  assert.deepEqual([step.inStep, step.reason, step.tooLong], [false, 'behind', name]);
  assert.equal(await f.head(), f.first);
  assert.equal(await told(f), '');
  for (const p of ['a-first.txt', DEEP]) assert.equal(fs.existsSync(f.at(p)), false);
  assert.doesNotMatch(tooLongText(name, 'conflab/x', 'win32'), /core\.longpaths/);
}));

test('a path longer than Windows allows that a turn made: Git is told after the save', folds, () => folder({}, async (f) => {
  f.write(DEEP, 'deep\n');
  const { sha } = await f.save();
  await onWindows(() => codesync.stepStatus(f.root, 'x', sha));
  assert.equal(await told(f), 'true');
}));

test('a path longer than Windows allows, and the person has set core.longpaths: that stays as it is', folds, async () => {
  await folder({}, async (f) => {
    await f.git('config', 'core.longpaths', 'no');
    const sha = await f.outside({ [DEEP]: 'deep\n' });
    const step = await onWindows(() => codesync.catchUp(f.root, 'x', sha));
    assert.deepEqual([step.inStep, step.tooLong], [false, DEEP]);
    assert.equal(await f.head(), f.first);
    assert.equal(fs.existsSync(f.at('long')), false);
    assert.equal(await told(f), 'no');
    f.write('mine.txt', 'mine\n');
    await assert.rejects(onWindows(() => codesync.setAside(f.root, 'x', NOW)), /too long for this computer.*git config core\.longpaths true/);
    await f.git('config', 'core.longpaths', 'true');
    assert.equal((await onWindows(() => codesync.catchUp(f.root, 'x', sha))).inStep, true);
  });
  await folder({}, async (f) => {   // for all of the person's projects
    const file = `${f.root}-gitconfig`;
    const was = process.env.GIT_CONFIG_GLOBAL;
    fs.writeFileSync(file, '[core]\n\tlongpaths = true\n');
    process.env.GIT_CONFIG_GLOBAL = file;
    try {
      const sha = await f.outside({ [DEEP]: 'deep\n' });
      assert.equal((await onWindows(() => codesync.catchUp(f.root, 'x', sha))).inStep, true);
      assert.equal(await told(f), '');
    } finally { if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = was; }
  });
});

test('the sentence about a name that is too long names the setting only where that helps', () => {
  assert.match(tooLongText(DEEP, 'conflab/x', 'win32'), /Or let Git use long paths: run "git config core\.longpaths true" in this folder\.$/);
  for (const [name, platform] of [[DEEP, 'darwin'], ['x'.repeat(300), 'win32']]) assert.doesNotMatch(tooLongText(name, 'conflab/x', platform), /longpaths/);
});
