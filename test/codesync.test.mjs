import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { git, headSha, currentBranch, isClean, remoteSha, gitStats } from '../src/git.mjs';
import {
  startCodeBranch, checkoutCodeBranch, saveWork, pushCode, stepStatus, catchUp, setAside, startPoint, herePoint, sessionRefs, reviewWork,
  replayOnto, moveTo, ownFilesInTheWay, nameList,
} from '../src/codesync.mjs';

const t0 = new Date('2026-12-10T10:20:30.000Z');

async function write(dir, name, text) {
  await fsp.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
  await fsp.writeFile(path.join(dir, name), text);
}

// A turn by the person in control: write a file, save, push. Returns the new head.
async function turn(dir, name, text, codeCommit) {
  await write(dir, name, text);
  const saved = await saveWork(dir, 's1', { message: `add ${name}`, since: codeCommit });
  await pushCode(dir, 's1', { codeCommit });
  return saved.sha;
}

async function makeSession() {
  const world = await makeWorld();
  const [A, B] = world.clones;
  const start = await startCodeBranch(A, 's1');
  await checkoutCodeBranch(B, 's1');
  return { world, A, B, start };
}

test('startCodeBranch and checkoutCodeBranch', async (t) => {
  const world = await makeWorld();
  t.after(() => world.cleanup());
  const [A, B] = world.clones;

  const start = await startCodeBranch(A, 's1');
  assert.equal(start, await headSha(A));
  assert.equal(await remoteSha(A, 'conflab/s1'), start);
  assert.equal(await currentBranch(A), 'conflab/s1');

  await write(B, 'README.md', '# changed in B\n');
  await assert.rejects(checkoutCodeBranch(B, 's1'), { code: 'dirty' });
  assert.equal(await currentBranch(B), 'main');
  await git(B, ['checkout', '--', 'README.md']);

  assert.equal(await checkoutCodeBranch(B, 's1'), start);
  assert.equal(await currentBranch(B), 'conflab/s1');
  assert.equal(await headSha(B), start);

  // Second time: the local branch already exists.
  await git(B, ['checkout', 'main']);
  assert.equal(await checkoutCodeBranch(B, 's1'), start);
  assert.equal(await currentBranch(B), 'conflab/s1');
});

test('bad session ids are refused before any git call', async (t) => {
  const world = await makeWorld();
  t.after(() => world.cleanup());
  const [A] = world.clones;
  await assert.rejects(startCodeBranch(A, '../x'), { code: 'bad-input' });
  await assert.rejects(checkoutCodeBranch(A, '--force'), { code: 'bad-input' });
  assert.equal(await currentBranch(A), 'main');
});

test('saveWork commits what changed, in the clone owner\'s name', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());

  await write(A, path.join('src', 'new file é.txt'), 'hello\n');
  const saved = await saveWork(A, 's1', { message: 'make a new file\nwith details', since: start });
  assert.equal(saved.committed, true);
  assert.equal(saved.sha, await headSha(A));
  assert.notEqual(saved.sha, start);
  assert.deepEqual(saved.files, ['src/new file é.txt']);
  assert.equal(await isClean(A), true);
  const log = (await git(A, ['log', '-1', '--format=%an%n%s'])).stdout.trim().split('\n');
  assert.deepEqual(log, ['Karl', 'conflab: make a new file']);

  const again = await saveWork(A, 's1', { message: 'nothing', since: saved.sha });
  assert.deepEqual(again, { sha: saved.sha, committed: false, files: [] });
});

test('a turn\'s save (keep: the paths already changed when it began) commits every other change, deletions and staged files included, and leaves those paths as they are', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await write(A, 'old.txt', 'old\n');
  await write(A, 'kept.txt', 'v1\n');
  const base = (await saveWork(A, 's1', { message: 'base', since: start })).sha;
  // Changed before the turn began, and kept out of it (a path the gate let through).
  await write(A, 'kept.txt', 'mine\n');
  await write(A, 'notes.txt', 'mine\n');
  // The turn: a new file, a staged one, a change, a deletion.
  await write(A, 'new.txt', 'new\n');
  await write(A, 'staged.txt', 'staged\n');
  await git(A, ['add', 'staged.txt']);
  await write(A, 'README.md', 'changed\n');
  await fsp.rm(path.join(A, 'old.txt'));
  const saved = await saveWork(A, 's1', { message: 'turn', since: base, keep: ['kept.txt', 'notes.txt'] });
  assert.equal(saved.committed, true);
  assert.deepEqual(saved.files, ['README.md', 'new.txt', 'old.txt', 'staged.txt']);
  assert.equal((await git(A, ['show', '-s', '--format=%P', saved.sha])).stdout.trim(), base);
  const left = (await git(A, ['status', '--porcelain', '--untracked-files=all'])).stdout.split('\n').filter(Boolean).sort();
  assert.deepEqual(left, [' M kept.txt', '?? notes.txt']);

  // Nothing changed but what was kept back: no commit.
  assert.deepEqual(await saveWork(A, 's1', { message: 'none', since: saved.sha, keep: ['kept.txt', 'notes.txt'] }),
    { sha: saved.sha, committed: false, files: [] });
  // A HEAD that moved since the turn began is a conflict, before anything is staged.
  await assert.rejects(saveWork(A, 's1', { message: 'x', since: base, keep: [] }), { code: 'conflict' });
});

// A folder made into a git repository of its own: status lists it as `dir/`, the commit as `dir`.
async function nestedRepo(dir, name) {
  const inner = path.join(dir, name);
  await write(inner, 'a.txt', 'a\n');
  const env = { GIT_AUTHOR_NAME: 'Bob', GIT_AUTHOR_EMAIL: 'bob@example.com', GIT_COMMITTER_NAME: 'Bob', GIT_COMMITTER_EMAIL: 'bob@example.com' };
  await git(inner, ['init', '-q']);
  await git(inner, ['add', 'a.txt']);
  await git(inner, ['commit', '-q', '-m', 'inner'], { env });
}

test('a turn\'s save takes a folder the turn made into a git repository of its own, whether or not something was kept back', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await nestedRepo(A, 'vendor/lib');
  assert.match((await git(A, ['status', '--porcelain', '--untracked-files=all'])).stdout, /^\?\? vendor\/lib\/$/m);
  const saved = await saveWork(A, 's1', { message: 'turn', since: start, keep: [] });
  assert.equal(saved.committed, true);
  assert.deepEqual(saved.files, ['vendor/lib']);
  assert.equal((await git(A, ['show', '-s', '--format=%P', saved.sha])).stdout.trim(), start);

  // With a path kept back, the paths are named to git: the folder is still taken, the kept path left.
  await write(A, 'kept.txt', 'mine\n');
  await nestedRepo(A, 'other/lib');
  const again = await saveWork(A, 's1', { message: 'turn', since: saved.sha, keep: ['kept.txt'] });
  assert.equal(again.committed, true);
  assert.deepEqual(again.files, ['other/lib']);
  assert.equal((await git(A, ['status', '--porcelain', '--untracked-files=all'])).stdout, '?? kept.txt\n');
});

test('a save that is not told what the AI made takes what a pre-commit hook adds (a turn\'s does not: commit-holds.test.mjs)', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  // The hook writes a file and stages it: git adds it to the commit, after the status was read.
  const hooks = (await git(A, ['rev-parse', '--git-path', 'hooks'])).stdout.trim();
  const hook = path.resolve(A, hooks, 'pre-commit');
  await fsp.mkdir(path.dirname(hook), { recursive: true });
  await fsp.writeFile(hook, '#!/bin/sh\necho generated > generated.txt\ngit add generated.txt\n');
  await fsp.chmod(hook, 0o755);
  await write(A, 'a.txt', 'a\n');
  const saved = await saveWork(A, 's1', { message: 'turn', since: start, keep: [] });
  assert.equal(saved.committed, true);
  assert.deepEqual(saved.files, ['a.txt', 'generated.txt']);
});

test('a review that cannot go on says what to do in words, with the one git command that does it', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  // The folder and the session each have a change the other does not.
  const theirs = await turn(B, 'same.txt', 'theirs\n', start);
  await write(A, 'same.txt', 'mine\n');
  await git(A, ['add', 'same.txt']);
  await git(A, ['commit', '-q', '-m', 'mine']);
  await git(A, ['fetch', '-q', 'origin', 'conflab/s1']);
  await assert.rejects(reviewWork(A, 's1', theirs), (err) => err.code === 'conflict'
    && err.message.includes('run "git pull --no-rebase --no-edit origin conflab/s1" in this folder: it brings in')
    && err.message.includes('then run "git commit -a --no-edit": it saves the combined files.') && !/reconcile/i.test(err.message));
  // Git stopped in the middle of putting them together: the message names how to finish it and
  // how to cancel it, each in full.
  const merged = await git(A, ['merge', '--no-edit', theirs], { allowFail: true });
  assert.notEqual(merged.code, 0);
  await assert.rejects(reviewWork(A, 's1', start), (err) => err.code === 'conflict'
    && err.message.includes('run "git commit -a --no-edit" in this folder: it saves the combined files. Or run "git merge --abort": it puts the folder back')
    && !/Finish that/.test(err.message));
  await assert.rejects(setAside(A, 's1', t0), (err) => err.code === 'in-progress' && err.message.includes('"git merge --abort"')
    && err.message.endsWith('Then set your changes aside again.'));
  await git(A, ['merge', '--abort']);
  // Changes marked for the next save beside changes not marked in the same file.
  await write(A, 'same.txt', 'one\n');
  await git(A, ['add', 'same.txt']);
  await write(A, 'same.txt', 'two\n');
  await assert.rejects(reviewWork(A, 's1', start), (err) => err.code === 'dirty' && err.message.includes('"git reset"') && !/stage/i.test(err.message));
});

test('a share refused because the session moved on names, before the first command, the person\'s files the session\'s code now has too; a turn\'s refusal fetches nothing more', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await fsp.appendFile(path.join(A, '.git', 'info', 'exclude'), 'local.cfg\n');
  await write(A, 'local.cfg', 'MY SECRET\n');
  await turn(B, 'local.cfg', 'theirs\n', start);
  await write(A, 'mine.txt', 'mine\n');
  const saved = await saveWork(A, 's1', { message: 'mine', since: start, paths: ['mine.txt'] });
  const shown = (err) => err.code === 'conflict'
    && err.message.includes('To put the two together, first move these files of yours out of this folder: "local.cfg". ')
    && err.message.includes('and the next command will write over yours. Keep them outside this folder or under other names')
    && err.message.indexOf('local.cfg') < err.message.indexOf('"git pull');
  await assert.rejects(pushCode(A, 's1', { codeCommit: start, expectedHead: saved.sha, explain: true }), shown);
  // Without `explain` (a turn's push: pushTurn looks at what came in itself), nothing more is run.
  const before = gitStats().network;
  await assert.rejects(pushCode(A, 's1', { codeCommit: start, expectedHead: saved.sha }),
    (err) => err.code === 'conflict' && !err.message.includes('local.cfg'));
  assert.equal(gitStats().network - before, 1, 'the push only');
  assert.equal(await fsp.readFile(path.join(A, 'local.cfg'), 'utf8'), 'MY SECRET\n');
});

test('the person\'s own files in the way of combining by hand: only files Git does not have in the index, as this disk spells them, whether any is ignored, every list readable', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await fsp.appendFile(path.join(A, '.git', 'info', 'exclude'), 'local.cfg\nupper.secret\n');
  await write(B, 'same.txt', 'theirs\n');
  await write(B, 'local.cfg', 'theirs\n');
  await write(B, 'upper.secret', 'theirs\n');
  await write(B, 'plain.txt', 'theirs\n');
  const theirs = (await saveWork(B, 's1', { message: 'outside', since: start })).sha;
  await pushCode(B, 's1', { codeCommit: start });
  await write(A, 'same.txt', 'mine\n');
  await git(A, ['add', 'same.txt']);
  await git(A, ['commit', '-q', '-m', 'mine']);
  await git(A, ['fetch', '-q', 'origin', 'conflab/s1']);
  await write(A, 'local.cfg', 'MY SECRET\n');
  // Untracked, not ignored: in the way too, but Git stops rather than write over it.
  await write(A, 'plain.txt', 'mine\n');
  assert.deepEqual(await ownFilesInTheWay(A, theirs), { files: ['local.cfg', 'plain.txt'], ignored: true });
  await fsp.rm(path.join(A, 'local.cfg'));
  assert.deepEqual(await ownFilesInTheWay(A, theirs), { files: ['plain.txt'], ignored: false });
  await fsp.rm(path.join(A, 'plain.txt'));
  // A disk that ignores case finds Upper.secret for upper.secret, and names it as it is here.
  await write(A, 'Upper.secret', 'MINE\n');
  const caseless = fs.existsSync(path.join(A, 'upper.secret'));
  assert.deepEqual(await ownFilesInTheWay(A, theirs), caseless ? { files: ['Upper.secret'], ignored: true } : { files: [], ignored: false });
  await fsp.rm(path.join(A, 'Upper.secret'));
  // Mid-combine: Git has written the session's files; they are in the index, so not the person's.
  const merged = await git(A, ['merge', '--no-edit', theirs], { allowFail: true });
  assert.notEqual(merged.code, 0);
  assert.equal(await fsp.readFile(path.join(A, 'local.cfg'), 'utf8'), 'theirs\n');
  assert.deepEqual(await ownFilesInTheWay(A, theirs), { files: [], ignored: false });
  // The out-of-step state says Git is combining, and names nothing.
  const st = await stepStatus(A, 's1', theirs);
  assert.deepEqual([st.reason, st.busy, st.way], ['local-commits', 'MERGE_HEAD', undefined]);
  await git(A, ['merge', '--abort']);
  // A long list: the first ten, then how many more; each name in quotes, so a comma stays readable.
  const many = ['a, b.txt', ...Array.from({ length: 11 }, (_, i) => `f${i}`)];
  assert.equal(nameList(many), '"a, b.txt", "f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8" and 2 more');
  assert.equal(nameList(['one']), '"one"');
});

test('review refuses while a changed file still has the places Git marked when combining changes, saved or not, and names every such file', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  const theirs = await turn(B, 'same.txt', 'theirs\n', start);
  await write(A, 'same.txt', 'mine\n');
  await git(A, ['add', 'same.txt']);
  await git(A, ['commit', '-q', '-m', 'mine']);
  await git(A, ['fetch', '-q', 'origin', 'conflab/s1']);
  const merged = await git(A, ['merge', '--no-edit', theirs], { allowFail: true });
  assert.notEqual(merged.code, 0);
  // Saved before the places were fixed, as "git commit -a --no-edit" does.
  await git(A, ['commit', '-q', '-a', '--no-edit']);
  // And a new file, not saved, that has marks too; a line with only trailing spaces is no reason.
  await write(A, 'notes é.md', 'a\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> other\n');
  await write(A, 'spaces.txt', 'trailing   \n');
  const refused = (err) => err.code === 'conflict' && err.detail?.marked?.length === 2
    && err.message === 'These files still have the lines Git puts around two versions of the same place, lines starting with <<<<<<< and >>>>>>>: '
      + '"notes é.md", "same.txt". Open each file, keep the version you want, delete those lines, then review again.';
  await assert.rejects(reviewWork(A, 's1', theirs), refused);
  // Fixed: the review goes on.
  await write(A, 'same.txt', 'mine and theirs\n');
  await fsp.rm(path.join(A, 'notes é.md'));
  const review = await reviewWork(A, 's1', theirs);
  assert.ok(review.files.includes('same.txt'));
});

test('review shares text that only looks like Git\'s marks: a heading underlined with seven =, one mark alone, marks that were there before', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  const clash = 'How Git shows a clash:\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> other\n';
  const base = await turn(A, 'guide.md', clash, start);
  await write(A, 'guide.md', `${clash}More about it.\n`);
  await write(A, 'doc.md', 'Install\n=======\n\nLicense\n=======\nMIT\n');
  await write(A, 'title.rst', '=======\nTesting\n=======\n');
  await write(A, 'note.txt', '<<<<<<< note\nkeep this\n');
  await write(A, 'end.txt', 'text\n>>>>>>> done\n');
  const review = await reviewWork(A, 's1', base);
  assert.deepEqual([...review.paths].sort(), ['doc.md', 'end.txt', 'guide.md', 'note.txt', 'title.rst']);
  // Both marks added to one file, with CRLF line ends: refused.
  await write(A, 'clash.txt', 'a\r\n<<<<<<< HEAD\r\nx\r\n=======\r\ny\r\n>>>>>>> other\r\n');
  await assert.rejects(reviewWork(A, 's1', base), (err) => err.code === 'conflict' && err.message.includes(': "clash.txt". '));
});

test('startPoint reads in one git process what herePoint and sessionRefs read, by exact branch names, on a branch or detached', async (t) => {
  const world = await makeWorld(['Karl']);
  t.after(() => world.cleanup());
  const [A] = world.clones;
  const same = async (id) => {
    const before = gitStats().started;
    const at = await startPoint(A, id);
    assert.equal(gitStats().started - before, 1, 'one git process');
    const { prePushPath, ...here } = await herePoint(A);
    assert.deepEqual(at, { ...here, ...(await sessionRefs(A, id)), prePush: false });
    return at;
  };
  const head = await headSha(A);
  assert.deepEqual(await same('s1'), { head, branch: 'main', gitDir: (await herePoint(A)).gitDir, localCode: null, localData: null, prePush: false });
  // Names that only start like the session's are not its branches.
  await git(A, ['branch', 'conflab/s1x']);
  await git(A, ['branch', 'conflab-data/s10']);
  await git(A, ['branch', 'conflab-data/s1']);
  assert.deepEqual([(await same('s1')).localCode, (await same('s1')).localData], [null, head]);
  await write(A, 'a.txt', 'a\n');
  await git(A, ['add', 'a.txt']);
  await git(A, ['commit', '-m', 'a']);
  await git(A, ['branch', 'conflab/s1', 'HEAD~1']);
  await git(A, ['checkout', '--detach']);
  const at = await same('s1');
  assert.deepEqual([at.branch, at.head, at.localCode, at.localData], [null, await headSha(A), head, head]);
  // A one-letter id.
  assert.equal((await same('x')).localCode, null);
});

test('sessionRefs reads the branches here and as fetched, and the number of the fetched session.json, in one git process', async (t) => {
  const world = await makeWorld(['Karl']);
  t.after(() => world.cleanup());
  const [A] = world.clones;
  const main = await headSha(A);
  const none = { localCode: null, localData: null, remoteCode: null, remoteData: null, version: null };
  assert.deepEqual(await sessionRefs(A, 's1', { remote: true }), none);
  await write(A, 'session.json', JSON.stringify({ title: 'Größe\n🙂', version: 7 }));
  await git(A, ['add', 'session.json']);
  await git(A, ['commit', '-m', 'Two\n\nlines · é']);
  const head = await headSha(A);
  await git(A, ['update-ref', 'refs/remotes/origin/conflab-data/s1', head]);
  await git(A, ['update-ref', 'refs/remotes/origin/conflab/s1', main]);
  await git(A, ['branch', 'conflab/s1', head]);
  const before = gitStats().started;
  assert.deepEqual(await sessionRefs(A, 's1', { remote: true }), { ...none, localCode: head, remoteCode: main, remoteData: head, version: 7 });
  assert.equal(gitStats().started - before, 1);
  assert.deepEqual(await sessionRefs(A, 's1'), { localCode: head, localData: null });
});

test('saveWork cuts the first line to 72 characters and keeps odd prompts intact', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());

  await write(A, 'a.txt', 'a\n');
  const long = '-n "quoted" é🙂 ' + 'x'.repeat(100);
  await saveWork(A, 's1', { message: long, since: start });
  const subject = (await git(A, ['log', '-1', '--format=%s'])).stdout.replace(/\n$/, '');
  assert.equal(subject, `conflab: ${Array.from(long).slice(0, 72).join('')}`);
});

test('catching up: behind, then in step', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());

  const c1 = await turn(A, 'one.txt', 'one\n', start);
  assert.equal(await remoteSha(A, 'conflab/s1'), c1);

  const before = await stepStatus(B, 's1', c1);
  assert.equal(before.inStep, false);
  assert.equal(before.reason, 'behind');

  const after = await catchUp(B, 's1', c1);
  assert.equal(after.inStep, true);
  assert.equal(after.reason, null);
  assert.equal(after.head, c1);
  assert.equal(fs.existsSync(path.join(B, 'one.txt')), true);
});

test('local changes block catch-up; set aside stashes them and brings the clone in step', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());

  await write(B, 'README.md', '# my own edit\n');
  await write(B, 'mine.txt', 'untracked\n');
  const c1 = await turn(A, 'one.txt', 'one\n', start);

  const st = await catchUp(B, 's1', c1);
  assert.equal(st.inStep, false);
  assert.equal(st.reason, 'local-changes');
  assert.ok(st.files.includes('README.md'));
  assert.ok(st.files.includes('mine.txt'));
  assert.equal(await fsp.readFile(path.join(B, 'README.md'), 'utf8'), '# my own edit\n');
  assert.equal(await headSha(B), start);

  const aside = await setAside(B, 's1', t0);
  assert.equal(aside.stashed, true);
  assert.equal(aside.branch, null);
  const now = await stepStatus(B, 's1', c1);
  assert.equal(now.inStep, true);
  assert.equal(await isClean(B), true);
  const stashes = (await git(B, ['stash', 'list'])).stdout.trim().split('\n');
  assert.equal(stashes.length, 1);
  assert.match(stashes[0], /conflab: set aside s1/);
  // Both the edit and the untracked file are in the stash, not lost.
  assert.equal(fs.existsSync(path.join(B, 'mine.txt')), false);
  assert.equal((await git(B, ['show', 'stash@{0}:README.md'])).stdout, '# my own edit\n');
  assert.equal((await git(B, ['show', 'stash@{0}^3:mine.txt'])).stdout, 'untracked\n');
});

test('local commits: reported, then kept on an aside branch', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());

  await write(B, 'b.txt', 'from B\n');
  await git(B, ['add', 'b.txt']);
  await git(B, ['commit', '-m', 'B on its own']);
  const bCommit = await headSha(B);
  const c1 = await turn(A, 'one.txt', 'one\n', start);

  const st = await catchUp(B, 's1', c1);
  assert.equal(st.reason, 'local-commits');
  assert.equal(await headSha(B), bCommit);

  const aside = await setAside(B, 's1', t0);
  assert.equal(aside.stashed, false);
  assert.equal(aside.branch, 'conflab-aside/s1-20261210102030');
  const r = await git(B, ['merge-base', '--is-ancestor', bCommit, aside.branch], { allowFail: true });
  assert.equal(r.code, 0);
  const now = await stepStatus(B, 's1', c1);
  assert.equal(now.inStep, true);
  assert.equal(await currentBranch(B), 'conflab/s1');
});

test('set aside from the wrong branch never moves that branch', async (t) => {
  const { world, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await git(B, ['checkout', 'main']);
  await write(B, 'm.txt', 'main work\n');
  await git(B, ['add', 'm.txt']);
  await git(B, ['commit', '-m', 'main work']);
  const mainHead = await headSha(B);

  await setAside(B, 's1', t0);
  assert.equal(await currentBranch(B), 'conflab/s1');
  assert.equal((await stepStatus(B, 's1', start)).inStep, true);
  assert.equal((await git(B, ['rev-parse', 'main'])).stdout.trim(), mainHead);
});

test('checking out an existing session branch also preserves ignored files', async (t) => {
  const { world, B } = await makeSession();
  t.after(() => world.cleanup());
  await commitIn(B, 'local.cfg', 'shared', 'config');
  await git(B, ['checkout', 'main']);
  await fsp.appendFile(path.join(B, '.git/info/exclude'), '\nlocal.cfg\n');
  await write(B, 'local.cfg', 'private');
  await assert.rejects(checkoutCodeBranch(B, 's1'), { code: 'dirty', message: /local\.cfg/ });
  assert.equal(await fsp.readFile(path.join(B, 'local.cfg'), 'utf8'), 'private');
});

test('a read-only turn checks the branch without running a push or recreating a deleted branch', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await writeHook(A, 'pre-push', 'echo called > .git/push-attempted');
  assert.equal((await pushCode(A, 's1', { codeCommit: start })).sha, start);
  await git(world.remote, ['update-ref', '-d', 'refs/heads/conflab/s1', start]);
  await assert.rejects(pushCode(A, 's1', { codeCommit: start }), { code: 'conflict' });
  assert.equal(await remoteSha(A, 'conflab/s1'), null);
  assert.equal(fs.existsSync(path.join(A, '.git/push-attempted')), false);
});

test('independent remote work survives a conflicting turn, which stays local', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  const C = start;

  await write(B, 'stray.txt', 'stray\n');
  await git(B, ['add', 'stray.txt']);
  await git(B, ['commit', '-m', 'stray']);
  await git(B, ['push', 'origin', 'HEAD:refs/heads/conflab/s1']);
  const stray = await headSha(B);
  assert.equal(await remoteSha(A, 'conflab/s1'), stray);

  await write(A, 'turn.txt', 'turn\n');
  const saved = await saveWork(A, 's1', { message: 'turn', since: C });
  await assert.rejects(pushCode(A, 's1', { codeCommit: C }), { code: 'conflict' });
  assert.equal(await headSha(A), saved.sha);
  assert.equal(await remoteSha(A, 'conflab/s1'), stray);
});

test('no force onto unrelated work: rejected push rethrows and the remote is unchanged', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());

  // codeCommit moved on to B's work, which A never saw.
  await write(B, 'b.txt', 'b\n');
  await git(B, ['add', 'b.txt']);
  await git(B, ['commit', '-m', 'b']);
  await git(B, ['push', 'origin', 'HEAD:refs/heads/conflab/s1']);
  const codeCommit = await headSha(B);

  await write(A, 'a.txt', 'a\n');
  await saveWork(A, 's1', { message: 'a', since: start });
  // Unknown to A at first, then known but not under A's head: no force either way.
  await assert.rejects(pushCode(A, 's1', { codeCommit }), { code: 'conflict' });
  await git(A, ['fetch', 'origin']);
  await assert.rejects(pushCode(A, 's1', { codeCommit }), { code: 'conflict' });
  assert.equal(await remoteSha(A, 'conflab/s1'), codeCommit);
});

test('pushCode refuses a codeCommit that is not a commit id', async (t) => {
  const { world, A } = await makeSession();
  t.after(() => world.cleanup());
  await assert.rejects(pushCode(A, 's1', { codeCommit: '--all' }), { code: 'bad-data' });
  await assert.rejects(stepStatus(A, 's1', '--all'), { code: 'bad-data' });
});

test('offline push and catch-up surface as offline', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  const missing = path.join(world.base, 'missing.git');
  await git(A, ['remote', 'set-url', 'origin', missing]);
  await git(B, ['remote', 'set-url', 'origin', missing]);
  await write(A, 'a.txt', 'a\n');
  await saveWork(A, 's1', { message: 'a', since: start });
  await assert.rejects(pushCode(A, 's1', { codeCommit: start }), { code: 'offline' });
  await assert.rejects(catchUp(B, 's1', start), { code: 'offline' });
});

test('Windows line endings: core.autocrlf true still catches up clean', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await git(B, ['config', 'core.autocrlf', 'true']);

  const c1 = await turn(A, 'lines.txt', 'one\ntwo\nthree\n', start);
  const st = await catchUp(B, 's1', c1);
  assert.equal(await isClean(B), true);
  assert.equal(st.inStep, true);
  assert.equal(await fsp.readFile(path.join(B, 'lines.txt'), 'utf8'), 'one\r\ntwo\r\nthree\r\n');
});

test('a clone sitting on main is on the wrong branch', async (t) => {
  const world = await makeWorld();
  t.after(() => world.cleanup());
  const [A, B] = world.clones;
  const start = await startCodeBranch(A, 's1');
  const st = await stepStatus(B, 's1', start);
  assert.equal(st.inStep, false);
  assert.equal(st.reason, 'wrong-branch');
});

test('uncommitted edits block publication for the holder and followers', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await write(A, 'README.md', '# Claude is editing\n');

  const state = await stepStatus(A, 's1', start);
  assert.equal(state.inStep, false);
  assert.equal(state.reason, 'local-changes');
  assert.equal(state.head, start);
  assert.deepEqual(state.files, ['README.md']);
});

// ---- review fixes ----

async function writeHook(dir, name, body) {
  const file = path.join(dir, '.git', 'hooks', name);
  await fsp.writeFile(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

async function commitIn(dir, name, text, message) {
  await write(dir, name, text);
  await git(dir, ['add', name]);
  await git(dir, ['commit', '-m', message]);
  return headSha(dir);
}

const show = async (dir, spec) => (await git(dir, ['show', spec])).stdout;

async function cloneInto(world, name, extra = []) {
  const dir = path.join(world.base, name);
  await git(world.base, ['clone', ...extra, world.remote, dir]);
  await git(dir, ['config', 'user.name', name]);
  await git(dir, ['config', 'user.email', `${name.toLowerCase()}@example.test`]);
  await git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

test('set aside keeps untracked files even with status.showUntrackedFiles=no', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await git(B, ['config', 'status.showUntrackedFiles', 'no']);
  await commitIn(B, 'b.txt', 'b\n', 'B on its own');
  // B's own untracked one.txt sits where A's turn puts a tracked one.txt.
  await write(B, 'one.txt', 'mine, not tracked\n');
  const c1 = await turn(A, 'one.txt', 'one\n', start);

  const aside = await setAside(B, 's1', t0);
  assert.equal(aside.stashed, true);
  assert.equal(await show(B, 'stash@{0}^3:one.txt'), 'mine, not tracked\n');
  assert.equal((await stepStatus(B, 's1', c1)).inStep, true);
});

test('saveWork without since commits and lists no files; a bad since is refused before anything is staged', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());

  await write(A, 'x.txt', 'x\n');
  await assert.rejects(saveWork(A, 's1', { message: 'x', since: '--all' }), { code: 'bad-data' });
  assert.equal(await headSha(A), start);
  assert.equal((await git(A, ['diff', '--cached', '--name-only'])).stdout, '');

  const saved = await saveWork(A, 's1', { message: 'x' });
  assert.equal(saved.committed, true);
  assert.notEqual(saved.sha, start);
  assert.deepEqual(saved.files, []);
});

test('catch-up never overwrites an ignored file; set aside stashes it first', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await fsp.appendFile(path.join(B, '.git', 'info', 'exclude'), '\none.txt\n');
  await write(B, 'one.txt', 'ignored but mine\n');
  const c1 = await turn(A, 'one.txt', 'one\n', start);

  const st = await catchUp(B, 's1', c1);
  assert.equal(st.inStep, false);
  assert.equal(st.reason, 'local-changes');
  assert.deepEqual(st.files, ['one.txt']);
  assert.equal(await headSha(B), start);
  assert.equal(await fsp.readFile(path.join(B, 'one.txt'), 'utf8'), 'ignored but mine\n');

  const aside = await setAside(B, 's1', t0);
  assert.equal(aside.stashed, true);
  assert.equal(await show(B, 'stash@{0}^3:one.txt'), 'ignored but mine\n');
  assert.equal(await fsp.readFile(path.join(B, 'one.txt'), 'utf8'), 'one\n');
  assert.equal((await stepStatus(B, 's1', c1)).inStep, true);
});

test('set aside from a detached head keeps its commits on an aside branch', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await git(B, ['checkout', '--detach']);
  const mine = await commitIn(B, 'd.txt', 'detached\n', 'detached work');
  const c1 = await turn(A, 'one.txt', 'one\n', start);

  const aside = await setAside(B, 's1', t0);
  assert.equal(aside.branch, 'conflab-aside/s1-20261210102030');
  assert.equal((await git(B, ['rev-parse', aside.branch])).stdout.trim(), mine);
  assert.equal(await currentBranch(B), 'conflab/s1');
  assert.equal((await stepStatus(B, 's1', c1)).inStep, true);
});

test('set aside refuses while a cherry-pick is stopped half way', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await commitIn(B, 'README.md', '# B\n', 'B readme');
  const c1 = await turn(A, 'README.md', '# A\n', start);
  await git(B, ['fetch', 'origin']);
  const r = await git(B, ['cherry-pick', c1], { allowFail: true });
  assert.notEqual(r.code, 0);
  const before = await headSha(B);

  await assert.rejects(setAside(B, 's1', t0), { code: 'in-progress' });
  assert.equal(await headSha(B), before);
  assert.equal((await git(B, ['stash', 'list'])).stdout, '');
});

test('set aside with a dirty tree on the wrong branch stashes it and leaves that branch alone', async (t) => {
  const { world, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await git(B, ['checkout', 'main']);
  const mainHead = await headSha(B);
  await write(B, 'README.md', '# edited on main\n');
  await write(B, 'new.txt', 'new\n');

  const aside = await setAside(B, 's1', t0);
  assert.equal(aside.stashed, true);
  assert.equal(aside.branch, null);
  assert.equal(await currentBranch(B), 'conflab/s1');
  assert.equal((await stepStatus(B, 's1', start)).inStep, true);
  assert.equal((await git(B, ['rev-parse', 'main'])).stdout.trim(), mainHead);
  assert.equal(await show(B, 'stash@{0}:README.md'), '# edited on main\n');
  assert.equal(await show(B, 'stash@{0}^3:new.txt'), 'new\n');
});

test('a failure after the stash still says what was stashed', async (t) => {
  const { world, B } = await makeSession();
  t.after(() => world.cleanup());
  await git(B, ['checkout', 'main']);
  await write(B, 'README.md', '# edited on main\n');
  // post-checkout's exit status becomes checkout's, so the switch "fails" after the stash.
  await writeHook(B, 'post-checkout', 'exit 1');

  await assert.rejects(setAside(B, 's1', t0), (err) => {
    assert.deepEqual(err.aside, { stashed: true, branch: null, branches: [], kept: null });
    return true;
  });
  assert.equal(await show(B, 'stash@{0}:README.md'), '# edited on main\n');
});

test('aside branch names never collide', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  await git(B, ['branch', 'conflab-aside/s1-20261210102030', start]);
  await commitIn(B, 'b.txt', 'b\n', 'B on its own');
  await turn(A, 'one.txt', 'one\n', start);

  const aside = await setAside(B, 's1', t0);
  assert.equal(aside.branch, 'conflab-aside/s1-20261210102030-2');
});

test('startCodeBranch refuses a session branch that already exists on the remote', async (t) => {
  const world = await makeWorld();
  t.after(() => world.cleanup());
  const [A, B] = world.clones;
  await startCodeBranch(A, 's1');
  // The session exists: its data branch is there too.
  await git(A, ['push', 'origin', 'HEAD:refs/heads/conflab-data/s1']);
  await assert.rejects(startCodeBranch(B, 's1'), { code: 'session-exists' });
  assert.equal(await currentBranch(B), 'main');
  const local = await git(B, ['show-ref', '--verify', '--quiet', 'refs/heads/conflab/s1'], { allowFail: true });
  assert.notEqual(local.code, 0);
});

test('startCodeBranch reuses a remote branch at HEAD left by a start whose data branch failed', async (t) => {
  const world = await makeWorld();
  t.after(() => world.cleanup());
  const [A, B] = world.clones;
  const head = await headSha(A);
  await git(A, ['push', 'origin', 'HEAD:refs/heads/conflab/s1']);
  assert.equal(await startCodeBranch(A, 's1'), head);
  assert.equal(await currentBranch(A), 'conflab/s1');
  assert.equal(await remoteSha(A, 'conflab/s1'), head);

  // Not when the remote branch has moved on, nor once the session's data branch exists.
  await git(B, ['commit', '--allow-empty', '-m', 'other']);
  await git(B, ['push', 'origin', 'HEAD:refs/heads/conflab/s2']);
  await assert.rejects(startCodeBranch(A, 's2'), { code: 'session-exists' });
  await git(A, ['checkout', 'main']);
  await git(A, ['push', 'origin', 'HEAD:refs/heads/conflab/s3', 'HEAD:refs/heads/conflab-data/s3']);
  await assert.rejects(startCodeBranch(A, 's3'), { code: 'session-exists' });
  assert.equal(await currentBranch(A), 'main');
});

test('startCodeBranch rolls back a failed push, and a retry works', async (t) => {
  const world = await makeWorld();
  t.after(() => world.cleanup());
  const [A] = world.clones;
  const head = await headSha(A);
  await git(A, ['remote', 'set-url', 'origin', path.join(world.base, 'missing.git')]);
  await assert.rejects(startCodeBranch(A, 's1'), { code: 'offline' });
  assert.equal(await currentBranch(A), 'main');
  const local = await git(A, ['show-ref', '--verify', '--quiet', 'refs/heads/conflab/s1'], { allowFail: true });
  assert.notEqual(local.code, 0);

  await git(A, ['remote', 'set-url', 'origin', world.remote]);
  assert.equal(await startCodeBranch(A, 's1'), head);
  assert.equal(await remoteSha(A, 'conflab/s1'), head);
});

test('startCodeBranch reuses a local branch left at HEAD by an earlier try', async (t) => {
  const world = await makeWorld();
  t.after(() => world.cleanup());
  const [A] = world.clones;
  const head = await headSha(A);
  await git(A, ['branch', 'conflab/s1']);
  assert.equal(await startCodeBranch(A, 's1'), head);
  assert.equal(await currentBranch(A), 'conflab/s1');
  assert.equal(await remoteSha(A, 'conflab/s1'), head);
});

test('a single-branch clone can check out and set aside onto the session branch', async (t) => {
  const world = await makeWorld();
  t.after(() => world.cleanup());
  const [A] = world.clones;
  const start = await startCodeBranch(A, 's1');
  const S = await cloneInto(world, 'Single', ['--single-branch', '-b', 'main']);
  assert.equal(await checkoutCodeBranch(S, 's1'), start);
  assert.equal(await currentBranch(S), 'conflab/s1');

  const S2 = await cloneInto(world, 'Single2', ['--single-branch', '-b', 'main']);
  await setAside(S2, 's1', t0);
  assert.equal(await currentBranch(S2), 'conflab/s1');
  assert.equal(await headSha(S2), start);
});

test('saveWork and pushCode refuse to run on any branch but the session branch', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await git(A, ['checkout', 'main']);
  await write(A, 'x.txt', 'x\n');
  await assert.rejects(saveWork(A, 's1', { message: 'x', since: start }), { code: 'wrong-branch' });
  assert.equal(await headSha(A), start);
  await assert.rejects(pushCode(A, 's1', { codeCommit: start }), { code: 'wrong-branch' });
  assert.equal(await remoteSha(A, 'conflab/s1'), start);
});

test('pushCode pushes the commit it read, even if HEAD moves during the push', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await write(A, 'a.txt', 'a\n');
  const saved = await saveWork(A, 's1', { message: 'a', since: start });
  // The hook moves HEAD back after the push was prepared.
  await writeHook(A, 'pre-push', 'if [ ! -f .git/moved ]; then touch .git/moved; git reset -q --soft HEAD~1; fi\nexit 0');
  const pushed = await pushCode(A, 's1', { codeCommit: start });
  assert.equal(pushed.sha, saved.sha);
  assert.equal(pushed.forced, false);
  assert.equal(await headSha(A), start);
  assert.equal(await remoteSha(A, 'conflab/s1'), saved.sha);
});

test('a hook that hangs: saveWork and pushCode give up with timeout, not offline, and promptly', async (t) => {
  const { world, A, start } = await makeSession();
  // Well before the hook is over. On Windows the starts of git alone can take two seconds, so its hook is longer.
  const [sleep, limit] = process.platform === 'win32' ? [10, 6000] : [3, 1500];
  // The killed git's hook may still be sleeping in the folder; on Windows it would
  // keep the folder from being removed.
  t.after(async () => { await new Promise((r) => setTimeout(r, sleep * 1000)); await world.cleanup(); });
  await writeHook(A, 'pre-commit', `sleep ${sleep}`);
  await write(A, 'a.txt', 'a\n');
  let started = Date.now();
  await assert.rejects(saveWork(A, 's1', { message: 'a', since: start, timeoutMs: 300 }), { code: 'timeout' });
  assert.ok(Date.now() - started < limit, `saveWork took ${Date.now() - started} ms`);

  await fsp.rm(path.join(A, '.git', 'hooks', 'pre-commit'));
  // On Windows the still-sleeping hook can hold the lock until it is over.
  await fsp.rm(path.join(A, '.git', 'index.lock'), { force: true, maxRetries: 60, retryDelay: 100 });
  await saveWork(A, 's1', { message: 'a', since: start });
  await writeHook(A, 'pre-push', `sleep ${sleep}`);
  started = Date.now();
  await assert.rejects(pushCode(A, 's1', { codeCommit: start, timeoutMs: 300 }), { code: 'timeout' });
  assert.ok(Date.now() - started < limit, `pushCode took ${Date.now() - started} ms`);
});

test('the commit subject has no control characters', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await write(A, 'a.txt', 'a\n');
  await saveWork(A, 's1', { message: 'bell\u0007 nul\u0000 esc\u001b[31m tab\there\u0085!', since: start });
  const subject = (await git(A, ['log', '-1', '--format=%s'])).stdout.replace(/\n$/, '');
  assert.equal(subject, 'conflab: bell  nul  esc [31m tab here !');
});

test('catchUp fast-forwards a clean folder and preserves local edits for review', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  const c1 = await turn(A, 'one.txt', 'one\n', start);
  // B has just been given control at c1.
  const st = await catchUp(B, 's1', c1);
  assert.equal(st.inStep, true);
  assert.equal(await headSha(B), c1);

  await write(B, 'README.md', '# Claude at work\n');
  const edited = await catchUp(B, 's1', c1);
  assert.equal(edited.inStep, false);
  assert.equal(edited.reason, 'local-changes');
  assert.deepEqual(edited.files, ['README.md']);
  assert.equal(await fsp.readFile(path.join(B, 'README.md'), 'utf8'), '# Claude at work\n');
});

test('a head that builds on codeCommit is ahead, for the holder and for anyone else', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await write(A, 'a.txt', 'a\n');
  const saved = await saveWork(A, 's1', { message: 'a', since: start });
  const st = await stepStatus(A, 's1', start);
  assert.equal(st.inStep, false);
  assert.equal(st.reason, 'ahead');
  assert.equal(st.head, saved.sha);
});

test('codeCommit that the remote does not have: behind, nothing moves', async (t) => {
  const { world, B, start } = await makeSession();
  t.after(() => world.cleanup());
  const unknown = 'a'.repeat(40);
  const st = await catchUp(B, 's1', unknown);
  assert.equal(st.inStep, false);
  assert.equal(st.reason, 'behind');
  assert.equal(await headSha(B), start);
});

test('a push that loses the server\'s ref lock once is retried', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  // A stale lock file on the remote; its pre-receive hook removes it on the second push.
  const lock = path.join(world.remote, 'refs', 'heads', 'conflab', 's1.lock');
  await fsp.writeFile(lock, '');
  await fsp.writeFile(path.join(world.remote, 'hooks', 'pre-receive'),
    '#!/bin/sh\nif [ -f tried ]; then rm -f refs/heads/conflab/s1.lock; else touch tried; fi\n', { mode: 0o755 });
  await write(A, 'a.txt', 'a\n');
  const saved = await saveWork(A, 's1', { message: 'a', since: start });
  const pushed = await pushCode(A, 's1', { codeCommit: start });
  assert.equal(pushed.forced, false);
  assert.equal(await remoteSha(A, 'conflab/s1'), saved.sha);
  assert.equal(fs.existsSync(path.join(world.remote, 'tried')), true);
});

test('the remote advances during a normal push and its new tip survives the retry', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  const later = await commitIn(B, 'stray2.txt', 'stray 2\n', 'stray 2');

  // B publishes between the remote advertisement and A's update.
  const toB = path.relative(A, B).split(path.sep).join('/');
  await writeHook(A, 'pre-push', [
    'unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE',
    `git -C '${toB}' push -q origin HEAD:refs/heads/conflab/s1`,
    'exit 0',
  ].join('\n'));
  await write(A, 'turn.txt', 'turn\n');
  await saveWork(A, 's1', { message: 'turn', since: start });
  await assert.rejects(pushCode(A, 's1', { codeCommit: start }));
  assert.equal(await remoteSha(A, 'conflab/s1'), later);
});

test('a pre-commit hook in the clone runs on saveWork', async (t) => {
  const { world, A, start } = await makeSession();
  t.after(() => world.cleanup());
  await writeHook(A, 'pre-commit', 'echo ran > .git/pre-commit-ran');
  await write(A, 'a.txt', 'a\n');
  await saveWork(A, 's1', { message: 'a', since: start });
  assert.equal(fs.existsSync(path.join(A, '.git', 'pre-commit-ran')), true);
});

// ---- a turn put on top of changes that came in from outside Conflab ----------------------------

const latin1 = (text) => Buffer.from(text, 'latin1');
const blobOf = async (dir, spec) => (await git(dir, ['rev-parse', spec])).stdout.trim();
const rawCommit = async (dir, sha) => (await git(dir, ['cat-file', 'commit', sha], { raw: true })).stdout;
// The bytes of a raw commit after its headers: the message as stored.
const messageOf = (raw) => raw.subarray(raw.indexOf('\n\n') + 2);

test('a replayed turn keeps every byte: files that are not UTF-8 (added and changed), binary files, Windows line endings, and the message', async (t) => {
  const { world, A, B, start } = await makeSession();
  t.after(() => world.cleanup());
  // The session's code before the turn: a Latin-1 file and a file with Windows line endings.
  await write(A, 'menu.txt', latin1('caf\u00e9\ncr\u00e8me\nbr\u00fbl\u00e9e\n'));
  await write(A, 'win.txt', 'one\r\ntwo\r\nthree\r\n');
  const base = (await saveWork(A, 's1', { message: 'base', since: start })).sha;
  await pushCode(A, 's1', { codeCommit: start });
  // From outside: someone else's change to another file.
  await catchUp(B, 's1', base);
  await write(B, 'web.txt', 'from the website\n');
  await git(B, ['add', 'web.txt']);
  await git(B, ['commit', '-q', '-m', 'web']);
  await git(B, ['push', '-q', 'origin', 'HEAD:refs/heads/conflab/s1']);
  const onto = await headSha(B);
  // The turn: a new Latin-1 file, a changed one (its context lines are Latin-1 too), a binary
  // file, a changed line in the Windows file, and a message with odd spacing, a character that is
  // not ASCII and no last line end. (Git itself stores a message as UTF-8.)
  await write(A, 'new.txt', latin1('na\u00efve fa\u00e7ade\n'));
  await write(A, 'menu.txt', latin1('caf\u00e9\ncr\u00e8me fra\u00eeche\nbr\u00fbl\u00e9e\n'));
  await write(A, 'bin.dat', Buffer.from([0, 1, 2, 0xff, 0xfe, 0, 0x0a, 0xe9]));
  await write(A, 'win.txt', 'one\r\nTWO\r\nthree\r\n');
  await git(A, ['add', '-A']);
  const message = Buffer.from('subject\n\n\n  indented caf\u00e9\n\nlast');
  await git(A, ['commit', '-q', '--cleanup=verbatim', '-F', '-'], { input: message });
  const sha = await headSha(A);
  await git(A, ['fetch', '-q', 'origin']);

  const replayed = await replayOnto(A, 's1', { base, sha, onto });
  assert.ok(replayed);
  assert.equal((await git(A, ['show', '-s', '--format=%P', replayed])).stdout.trim(), onto);
  for (const file of ['new.txt', 'menu.txt', 'bin.dat', 'win.txt']) {
    assert.equal(await blobOf(A, `${replayed}:${file}`), await blobOf(A, `${sha}:${file}`), `${file} byte for byte`);
  }
  assert.equal(await blobOf(A, `${replayed}:web.txt`), await blobOf(A, `${onto}:web.txt`));
  assert.deepEqual(messageOf(await rawCommit(A, sha)), message);
  assert.deepEqual(messageOf(await rawCommit(A, replayed)), message, 'the message byte for byte');
  const author = async (c) => (await git(A, ['show', '-s', '--format=%an <%ae> %ad', '--date=raw', c])).stdout;
  assert.equal(await author(replayed), await author(sha));
  // The folder, its index and its branch are untouched.
  assert.equal(await headSha(A), sha);
  assert.equal((await git(A, ['status', '--porcelain'])).stdout, '');

  // A turn that only added the Latin-1 file: no context lines to catch a changed byte, so this is
  // where a patch read as text would be shared wrong.
  const env = { GIT_INDEX_FILE: path.join(world.base, 'added.index') };
  await git(A, ['read-tree', base], { env });
  await git(A, ['update-index', '--add', '--cacheinfo', `100644,${await blobOf(A, `${sha}:new.txt`)},new.txt`], { env });
  const tree = (await git(A, ['write-tree'], { env })).stdout.trim();
  const added = (await git(A, ['commit-tree', tree, '-p', base, '-m', 'added'])).stdout.trim();
  const again = await replayOnto(A, 's1', { base, sha: added, onto });
  assert.equal(await blobOf(A, `${again}:new.txt`), await blobOf(A, `${sha}:new.txt`));
});

// A folder on conflab/s1 at a turn's commit T (a.txt changed), and R: T's changes on top of a
// commit O from outside that adds `outsideFile` and changes b.txt. -> { T, R }
async function turnAndReplay(dir, outsideFile) {
  await write(dir, '.gitignore', 'local.cfg\nbuild/\n');
  await write(dir, 'a.txt', 'a\n');
  await write(dir, 'b.txt', 'b\n');
  await write(dir, 'c.txt', 'c\n');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'base']);
  const base = await headSha(dir);
  const env = { GIT_INDEX_FILE: path.join(dir, '.git', 'outside.index') };
  await git(dir, ['read-tree', base], { env });
  for (const [file, text] of [[outsideFile, 'theirs\n'], ['b.txt', 'B\n']]) {
    const blob = (await git(dir, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
    await git(dir, ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { env });
  }
  const tree = (await git(dir, ['write-tree'], { env })).stdout.trim();
  const O = (await git(dir, ['commit-tree', tree, '-p', base, '-m', 'outside'])).stdout.trim();
  await write(dir, 'a.txt', 'A\n');
  await git(dir, ['commit', '-q', '-am', 'turn']);
  const T = await headSha(dir);
  const R = await replayOnto(dir, 's1', { base, sha: T, onto: O });
  assert.ok(R);
  return { T, R };
}
const folderState = async (dir) => JSON.stringify([
  await headSha(dir), (await git(dir, ['ls-files', '-s'])).stdout,
  (await git(dir, ['status', '--porcelain=v2', '--untracked-files=all', '--ignored'])).stdout,
]);

test('moving the folder onto a replayed turn never overwrites a file of the person\'s own, ignored or untracked; it names the file and changes nothing', async (t) => {
  const { world, A } = await makeSession();
  t.after(() => world.cleanup());
  for (const [file, kind] of [['local.cfg', 'ignored'], ['new.txt', 'untracked']]) {
    await git(A, ['checkout', '-q', '-B', 'conflab/s1', 'origin/main']);
    await git(A, ['clean', '-qfdx']);
    const { T, R } = await turnAndReplay(A, file);
    await write(A, file, 'MY OWN\n');
    const before = await folderState(A);
    assert.deepEqual(await moveTo(A, 's1', { from: T, to: R }), { moved: false, own: [file], changed: [], busy: null }, kind);
    assert.equal(await fsp.readFile(path.join(A, file), 'utf8'), 'MY OWN\n', kind);
    assert.equal(await folderState(A), before, `${kind}: nothing changed`);
  }
});

test('moving the folder onto a replayed turn keeps the person\'s own changes to other files, staged ones included; a folder that moved meanwhile is left alone', async (t) => {
  const { world, A } = await makeSession();
  t.after(() => world.cleanup());
  const { T, R } = await turnAndReplay(A, 'web.txt');
  await write(A, 'c.txt', 'staged\n');
  await git(A, ['add', 'c.txt']);
  await write(A, 'c.txt', 'in the file\n');
  assert.deepEqual(await moveTo(A, 's1', { from: T, to: R }), { moved: true, own: [], changed: [], busy: null });
  assert.equal(await headSha(A), R);
  assert.equal(await currentBranch(A), 'conflab/s1');
  assert.equal(await show(A, ':c.txt'), 'staged\n', 'the staged version is kept');
  assert.equal(await fsp.readFile(path.join(A, 'c.txt'), 'utf8'), 'in the file\n');
  assert.equal(await fsp.readFile(path.join(A, 'b.txt'), 'utf8'), 'B\n');
  assert.equal(await fsp.readFile(path.join(A, 'web.txt'), 'utf8'), 'theirs\n');
  // Not where the turn left it: nothing moves.
  assert.deepEqual(await moveTo(A, 's1', { from: T, to: R }), { moved: false, own: [], changed: [], busy: null });
  assert.equal(await headSha(A), R);
});

test('moving the folder onto a replayed turn tells the person\'s changes to tracked files from their own files, names every one, and names an ignored folder where a file comes in', async (t) => {
  const { world, A } = await makeSession();
  t.after(() => world.cleanup());
  const fresh = async (outsideFile) => {
    await git(A, ['checkout', '-q', '-f', '-B', 'conflab/s1', 'origin/main']);
    await git(A, ['clean', '-qfdx']);
    return turnAndReplay(A, outsideFile);
  };
  // A tracked file the outside changes, edited just now: a change of the person's, not an own file.
  let { T, R } = await fresh('web.txt');
  await write(A, 'b.txt', 'mine\n');
  let before = await folderState(A);
  assert.deepEqual(await moveTo(A, 's1', { from: T, to: R }), { moved: false, own: [], changed: ['b.txt'], busy: null });
  assert.equal(await folderState(A), before);
  // Both kinds at once: Git gives two lists, and both are named.
  ({ T, R } = await fresh('new.txt'));
  await write(A, 'b.txt', 'mine\n');
  await write(A, 'new.txt', 'MY OWN\n');
  before = await folderState(A);
  assert.deepEqual(await moveTo(A, 's1', { from: T, to: R }), { moved: false, own: ['new.txt'], changed: ['b.txt'], busy: null });
  assert.equal(await folderState(A), before);
  // An ignored folder of the person's where the outside changes add a file of that name (N-4).
  ({ T, R } = await fresh('build'));
  await write(A, 'build/out.bin', 'BUILT\n');
  before = await folderState(A);
  assert.deepEqual(await moveTo(A, 's1', { from: T, to: R }), { moved: false, own: ['build'], changed: [], busy: null });
  assert.equal(await fsp.readFile(path.join(A, 'build', 'out.bin'), 'utf8'), 'BUILT\n');
  assert.equal(await folderState(A), before);
  // Git combining something in this folder: said, nothing moves.
  ({ T, R } = await fresh('web.txt'));
  await fsp.writeFile(path.join(A, '.git', 'MERGE_HEAD'), `${R}\n`);
  assert.deepEqual(await moveTo(A, 's1', { from: T, to: R }), { moved: false, own: [], changed: [], busy: 'MERGE_HEAD' });
  await fsp.rm(path.join(A, '.git', 'MERGE_HEAD'));
});
