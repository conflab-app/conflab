// The person's own git takes the folder past two names for one file, and one of the files goes with the other name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as codesync from '../src/codesync.mjs';
import { git, gitStats } from '../src/git.mjs';
import { cases, filesAt, folder, TWO, README } from './helpers/names.mjs';

// ---- the person's own git takes the folder past the two names --------------------------------

const PULL = ['pull', '-q', '--no-rebase', '--no-edit', 'origin', 'conflab/x'];
for (const [gone, renamed] of [['Notes.txt', 'capital.txt'], ['notes.txt', 'small.txt']]) {
  const other = gone === 'Notes.txt' ? 'notes.txt' : 'Notes.txt';
  const change = { [gone]: null, [renamed]: TWO[gone] };
  const now = { ...README, [other]: TWO[other], [renamed]: TWO[gone] };
  // The folder at the two names, then past them, with one file gone that nobody deleted.
  const past = async (f, between = () => {}) => {
    assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
    f.write('mine.txt', 'mine\n');
    await f.outside(TWO);
    await f.git(...PULL);
    await between();
    const sha = await f.outside(change);
    await git(f.root, PULL, { allowFail: true });
    if (await f.head() !== sha) {   // Git saw a change that nobody made
      await f.git('checkout', '-q', '-f', 'HEAD', '--', gone);
      await f.git(...PULL);
    }
    assert.equal(await f.head(), sha);
    assert.equal(fs.existsSync(f.at(other)), false);
    return sha;
  };

  for (const looks of [true, false]) {
    test(`${gone} renamed, both pulled by hand${looks ? '' : ' while Conflab was closed'}: the other file is back, and Review shares only what is the person's`, cases, () => folder({}, async (f) => {
      let clash;
      const sha = await past(f, async () => {
        clash = await f.head();
        if (looks) assert.equal((await codesync.stepStatus(f.root, 'x', clash)).reason, 'names');
      });
      if (looks) assert.deepEqual((await codesync.stepStatus(f.root, 'x', sha)).files, ['mine.txt']);
      const review = await codesync.reviewWork(f.root, 'x', sha);
      assert.deepEqual(review.paths, ['mine.txt']);
      assert.equal(fs.readFileSync(f.at(other), 'utf8'), TWO[other]);
      await f.save();
      assert.deepEqual(await filesAt(f.root, 'HEAD'), { ...now, 'mine.txt': 'mine\n' });
    }));
  }

  test(`${gone} renamed, both pulled by hand, then all committed by hand: Review brings the other file back`, cases, () => folder({}, async (f) => {
    const sha = await past(f);
    await f.git('add', '-A');
    await f.git('commit', '-q', '-m', 'mine');
    const { paths } = await codesync.reviewWork(f.root, 'x', sha);
    assert.deepEqual(paths, [other]);
    await f.save();
    assert.deepEqual(await filesAt(f.root, 'HEAD'), { ...now, 'mine.txt': 'mine\n' });
  }));

  test(`${gone} renamed: once the other file is back, deleting it is the person's`, cases, () => folder({}, async (f) => {
    const sha = await past(f);
    await codesync.stepStatus(f.root, 'x', sha);
    fs.rmSync(f.at(other));
    assert.deepEqual((await codesync.stepStatus(f.root, 'x', sha)).files.sort(), ['mine.txt', other].sort());
    assert.deepEqual((await codesync.reviewWork(f.root, 'x', sha)).paths.sort(), ['mine.txt', other].sort());
    await f.save();
    assert.deepEqual(await filesAt(f.root, 'HEAD'), { ...README, [renamed]: TWO[gone], 'mine.txt': 'mine\n' });
  }));
}

// The session is past the two names, but a branch of the project ("old") still has both. Git goes there and back, on
// every way it can, and takes the one file of both away.
const BACK = { 'notes.txt': null, 'small.txt': 'small\n' };
const PAST = { ...README, 'Notes.txt': 'capital\n', 'small.txt': 'small\n' };
const SMALL = ['checkout', '-q', '-f', '--', 'notes.txt'];   // the one file holds the text of the name that goes
const WAYS = {
  'checkout there and back': async (f) => { await f.git('checkout', '-q', 'old'); await f.git(...SMALL); await f.git('checkout', '-q', 'conflab/x'); },
  'the same within one second': async (f) => {
    await f.git('checkout', '-q', 'old');
    await f.git('checkout', '-q', '-f', 'conflab/x');
    await f.git('checkout', '-q', 'old');
    await f.git(...SMALL);
    await f.git('checkout', '-q', 'conflab/x');
  },
  'reset there, then a pull': async (f) => { await f.git('reset', '-q', '--hard', 'old'); await f.git(...SMALL); await f.git(...PULL); },
  'reset there and back': async (f) => { const at = await f.head(); await f.git('reset', '-q', '--hard', 'old'); await f.git(...SMALL); await f.git('reset', '-q', '--keep', at); },
  'a detached head there, then a rebase': async (f) => {
    await f.git('checkout', '-q', '--detach', 'old');
    await f.git(...SMALL);
    await f.git('update-index', '--assume-unchanged', 'Notes.txt');   // a rebase starts only from a clean folder
    await f.git('rebase', '-q', 'conflab/x');
    await f.git('checkout', '-q', 'conflab/x');
    await f.git('update-index', '--no-assume-unchanged', 'Notes.txt');
  },
  'a merge of the session into it': async (f) => {
    await f.git('checkout', '-q', '--detach', 'old');
    await f.git(...SMALL);
    await f.git('merge', '-q', '--no-ff', '-m', 'merge', 'conflab/x');
    await f.git('checkout', '-q', 'conflab/x');
  },
};
// The folder past the two names, looked at. `more`: commits of the session after that.
async function atPast(f, more = 0) {
  await f.outside(TWO);
  await f.git('fetch', '-q', 'origin', 'conflab/x');
  await f.git('branch', '-q', '--no-track', 'old', 'FETCH_HEAD');
  let sha = await f.outside(BACK);
  for (let i = 0; i < more; i++) sha = await f.outside({ [`more${i}.txt`]: `${i}\n` });
  assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
  return sha;
}
const lost = (f) => assert.equal(fs.existsSync(f.at('Notes.txt')), false, 'Git took the file away');
const isBack = (f) => assert.equal(fs.readFileSync(f.at('Notes.txt'), 'utf8'), 'capital\n');
// From now on a deletion is the person's.
async function deletionCounts(f, sha) {
  fs.rmSync(f.at('Notes.txt'));
  assert.deepEqual((await codesync.stepStatus(f.root, 'x', sha)).files, ['Notes.txt']);
  assert.deepEqual((await codesync.reviewWork(f.root, 'x', sha)).paths, ['Notes.txt']);
  assert.deepEqual((await f.save()).files, ['Notes.txt']);
}

for (const [way, go] of Object.entries(WAYS)) {
  test(`${way}, past a branch with both names: a look and Review have the file back, once`, cases, () => folder({}, async (f) => {
    const sha = await atPast(f, 3);
    await go(f);
    assert.equal(await f.head(), sha);
    lost(f);
    assert.equal((await codesync.stepStatus(f.root, 'x', sha)).inStep, true);
    isBack(f);
    await go(f);
    lost(f);
    await assert.rejects(codesync.reviewWork(f.root, 'x', sha), /nothing new/);
    isBack(f);
    await deletionCounts(f, sha);
  }));

  test(`${way}, past a branch with both names, in the middle of a turn: only the turn's own is saved`, cases, () => folder({}, async (f) => {
    const sha = await atPast(f);
    f.write('new.txt', 'new\n');
    await go(f);
    lost(f);
    assert.deepEqual((await f.save()).files, ['new.txt']);
    assert.deepEqual(await filesAt(f.root, 'HEAD'), { ...PAST, 'new.txt': 'new\n' });
    isBack(f);
    assert.notEqual(await f.head(), sha);
  }));
}

test('a commit of the person\'s own put on the session\'s code by a rebase, past both names: Review has the file back', cases, () => folder({}, async (f) => {
  assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
  await f.outside(TWO);
  await f.git(...PULL);
  f.write('mine.txt', 'mine\n');
  await f.git('add', 'mine.txt');
  await f.git('commit', '-q', '-m', 'mine');
  const sha = await f.outside(BACK);
  await f.git(...SMALL);
  await f.git('update-index', '--assume-unchanged', 'Notes.txt');
  await f.git('pull', '-q', '--rebase', 'origin', 'conflab/x');
  await f.git('update-index', '--no-assume-unchanged', 'Notes.txt');
  lost(f);
  const review = await codesync.reviewWork(f.root, 'x', sha);
  assert.deepEqual([review.paths, review.files], [[], ['mine.txt']]);
  isBack(f);
}));

test('a deletion that the person means, right after coming back: it is undone once, then it counts', cases, () => folder({}, async (f) => {
  const sha = await atPast(f);
  await WAYS['checkout there and back'](f);
  await f.git('checkout', '-q', '--', 'Notes.txt');   // the person has it back already
  fs.rmSync(f.at('Notes.txt'));
  assert.equal((await codesync.stepStatus(f.root, 'x', sha)).inStep, true);
  isBack(f);
  await deletionCounts(f, sha);
}));

test('a deletion after moves that never came near another name is the person\'s at once', cases, () => folder({ 'Notes.txt': 'capital\n' }, async (f) => {
  await f.git('branch', '-q', 'other');
  const sha = await f.outside({ 'more.txt': 'more\n' });
  assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
  await f.git('checkout', '-q', 'other');
  await f.git('checkout', '-q', 'conflab/x');
  await deletionCounts(f, sha);
}));

const NOTE = '.git/conflab/looked-at';
for (const [what, spoil] of Object.entries({
  'no note': (f) => fs.rmSync(f.at(NOTE)),
  'an empty note': (f) => fs.writeFileSync(f.at(NOTE), ''),
  'a note that says HEAD': (f) => fs.writeFileSync(f.at(NOTE), 'HEAD'),
  'a note of nothing known': (f) => fs.writeFileSync(f.at(NOTE), '12 what'),
  'the note of an older Conflab': async (f) => fs.writeFileSync(f.at(NOTE), await f.head()),
  'a list of moves that was cut': (f) => { const l = f.at('.git/logs/HEAD'); fs.writeFileSync(l, fs.readFileSync(l, 'utf8').split('\n').slice(3).join('\n')); },
  'an empty list of moves': (f) => fs.writeFileSync(f.at('.git/logs/HEAD'), ''),
  'no list of moves': (f) => fs.rmSync(f.at('.git/logs'), { recursive: true }),
})) {
  test(`${what}: the file is back all the same, once, and then the note is good`, cases, () => folder({}, async (f) => {
    const sha = await atPast(f);
    await WAYS['the same within one second'](f);
    await spoil(f);
    lost(f);
    assert.equal((await codesync.stepStatus(f.root, 'x', sha)).inStep, true);
    isBack(f);
    await deletionCounts(f, sha);
  }));
}

test('Git keeps no list of moves here (core.logAllRefUpdates=false): the file is back after each way, once', cases, () => folder({}, async (f) => {
  await f.git('config', 'core.logAllRefUpdates', 'false');
  fs.rmSync(f.at('.git/logs'), { recursive: true });
  const sha = await atPast(f);
  for (const [way, go] of Object.entries(WAYS)) {
    await go(f);
    lost(f);
    assert.equal(fs.existsSync(f.at('.git/logs/HEAD')), false);
    assert.equal((await codesync.stepStatus(f.root, 'x', sha)).inStep, true, way);
    isBack(f);
  }
  await deletionCounts(f, sha);
}));

test('a second folder of the same project (a worktree) has its own list of moves', cases, () => folder({}, async (f) => {
  const sha = await atPast(f);
  const root = `${f.root}-tree`;
  await f.git('checkout', '-q', '--detach');
  await f.git('worktree', 'add', '-q', root, 'conflab/x');
  const g = { ...f, root, at: (p) => path.join(root, p), git: (...args) => git(root, args), save: () => codesync.saveWork(root, 'x', { message: 'save', since: sha, keep: [] }) };
  assert.equal((await codesync.stepStatus(root, 'x', sha)).inStep, true);
  await g.git('switch', '-q', 'old');
  await g.git(...SMALL);
  await g.git('switch', '-q', 'conflab/x');
  lost(g);
  assert.equal((await codesync.stepStatus(root, 'x', sha)).inStep, true);
  isBack(g);
  // The moves of the first folder are not this one's.
  await f.git('checkout', '-q', '-f', 'old');
  await f.git('checkout', '-q', '-f', '--detach', 'conflab/x');
  await deletionCounts(g, sha);
}));

// ---- a file and a folder that are one name here ------------------------------------------------

// Pulled by hand: a commit with both, then one without the second. `stays`: the file that Git took away with it.
for (const [what, first, both, stays, second] of [
  ['a file, the folder goes', {}, { Lib: 'file\n', 'lib/a': 'a\n' }, 'Lib', 'lib/a'],
  ['a file that was there, a folder comes and goes', { Lib: 'file\n' }, { 'lib/a': 'a\n' }, 'Lib', 'lib/a'],
  ['a folder that was there, a file comes and goes', { 'lib/a': 'a\n' }, { Lib: 'file\n' }, 'lib/a', 'Lib'],
  ['both further down', { 'src/Lib/in/a': 'a\n' }, { 'Src/lib': 'file\n' }, 'src/Lib/in/a', 'Src/lib'],
]) {
  const text = { ...first, ...both }[stays];
  const past = async (f) => {
    assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
    await f.outside(both);
    await f.git(...PULL);
    const sha = await f.outside({ [second]: null });
    await f.git(...PULL);
    assert.equal(await f.head(), sha);
    assert.equal(fs.existsSync(f.at(stays)), false, 'Git took the file away');
    return sha;
  };
  const back = (f) => assert.equal(fs.readFileSync(f.at(stays), 'utf8'), text);

  test(`${what}: a look has the other back, once, and then a deletion is the person's`, cases, () => folder(first, async (f) => {
    const sha = await past(f);
    assert.equal((await codesync.stepStatus(f.root, 'x', sha)).inStep, true);
    back(f);
    fs.rmSync(f.at(stays));
    assert.deepEqual((await codesync.reviewWork(f.root, 'x', sha)).paths, [stays]);
    assert.deepEqual((await f.save()).files, [stays]);
  }));

  test(`${what}: Review and a save share no deletion`, cases, () => folder(first, async (f) => {
    const sha = await past(f);
    await assert.rejects(codesync.reviewWork(f.root, 'x', sha), /nothing new/);
    back(f);
  }).then(() => folder(first, async (f) => {
    await past(f);
    f.write('new.txt', 'new\n');
    assert.deepEqual((await f.save()).files, ['new.txt']);
    back(f);
  })));
}

test('a folder that the person put in the place of a file, or a file in the place of a folder, stays the person\'s', cases, () => (
  folder({ Lib: 'file\n', 'docs/a': 'a\n' }, async (f) => {
    assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
    await f.git('rm', '-q', 'Lib', 'docs/a');
    f.write('lib/a', 'mine\n');
    f.write('Docs', 'mine\n');
    await f.git('add', '-A');
    await f.git('commit', '-q', '-m', 'mine');
    const { files } = await codesync.reviewWork(f.root, 'x', f.first);
    assert.deepEqual(files.sort(), ['Docs', 'Lib', 'docs/a', 'lib/a']);
    assert.deepEqual(f.onDisk(), Object.entries({ ...README, Docs: 'mine\n', 'lib/a': 'mine\n' }).sort());
    assert.deepEqual(await f.status(), []);
  })));

// -> how long the look at `count` such files took, and how many git commands it started.
const lookAtIgnored = async (count) => {
  let out;
  await folder({ '.gitignore': 'dist/\n' }, async (f) => {
    const blob = (await git(f.remote, ['hash-object', '-w', '--stdin'], { input: 'x\n' })).stdout.trim();
    await f.git('fetch', '-q', 'origin');
    let input = '';
    fs.mkdirSync(f.at('dist'));
    for (let i = 0; i < count; i++) { input += `100644 ${blob}\tdist/F${i}.js\n`; fs.writeFileSync(f.at(`dist/f${i}.js`), 'mine\n'); }
    const env = { GIT_INDEX_FILE: `${f.root}-index`, GIT_AUTHOR_NAME: 'o', GIT_AUTHOR_EMAIL: 'o@example.com', GIT_COMMITTER_NAME: 'o', GIT_COMMITTER_EMAIL: 'o@example.com' };
    await git(f.remote, ['read-tree', f.first], { env });
    await git(f.remote, ['update-index', '--index-info'], { env, input: `100644 ${(await git(f.remote, ['rev-parse', `${f.first}:.gitignore`])).stdout.trim()}\t.gitignore\n${input}` });
    const tree = (await git(f.remote, ['write-tree'], { env })).stdout.trim();
    const sha = (await git(f.remote, ['commit-tree', tree, '-p', f.first, '-m', 'many'], { env })).stdout.trim();
    await git(f.remote, ['update-ref', 'refs/heads/conflab/x', sha]);
    const before = gitStats().started;
    const start = performance.now();
    const step = await codesync.catchUp(f.root, 'x', sha);
    out = { ms: performance.now() - start, started: gitStats().started - before };
    assert.deepEqual([step.reason, step.files.length], ['local-changes', count]);
  });
  return out;
};

test('thousands of ignored files that arrive as the session\'s are looked up quickly', cases, async () => {
  const [few, many] = [await lookAtIgnored(1000), await lookAtIgnored(5000)];
  assert.equal(many.started, few.started);
  // Five times as many: each compared with every other would take 25 times as long.
  assert.ok(many.ms < 10 * few.ms, `${Math.round(few.ms)} ms, then ${Math.round(many.ms)} ms`);
});

test('a file deleted in a folder with nothing taken in costs no more git commands', () => folder({ 'a.txt': 'a\n' }, async (f) => {
  assert.equal((await codesync.catchUp(f.root, 'x', f.first)).inStep, true);
  fs.rmSync(f.at('a.txt'));
  const before = gitStats().started;
  assert.deepEqual(await codesync.changedPaths(f.root, f.first), ['a.txt']);
  assert.equal(gitStats().started - before, 1);
}));
