// What a turn's commit holds is up to Git and the project's hooks. Whatever that is, only what the turn may share
// is ever pushed, the rest stays in the folder and is asked about, and the folder is not stuck afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { undoSave } from '../src/codesync.mjs';
import { git, headSha } from '../src/git.mjs';
import { FAKE, exists, gate, lastItem, prompt, runs, setup, startAll, until } from './helpers/engine.mjs';

const SECRET = 'password: hunter2';
const POSIX = { skip: process.platform === 'win32' && 'shell commands' };
const write = async (root, file, text) => {
  await fsp.mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await fsp.writeFile(path.join(root, file), text);
};
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const status = async (root) => (await git(root, ['status', '--porcelain', '--untracked-files=all'])).stdout;
const shared = (w, id, file) => exists(w.world.remote, `conflab/${id}:${file}`);
const rows = (e) => (e.view().session.step.own?.rows ?? []).map((r) => `${r.was ? `${r.was} -> ` : ''}${r.name}${r.held ? ' held' : ''}${r.keep ? ' keep' : ''}`);
const hook = (root, name, text) => {
  fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git', 'hooks', name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
};
const FORMAT = 'for f in $(git diff --cached --name-only --diff-filter=ACM); do tr a-z A-Z < "$f" > .git/t && cat .git/t > "$f"; git add "$f"; done';
const world = (names, fn) => async () => {
  const w = await setup(names);
  try { await fn(w); } finally { await w.close(); }
};
// A turn; `during` runs when the AI has done all of `text` and has not answered yet.
async function turn(w, text, during = async () => {}) {
  const [e] = w.engines;
  const g = gate(w, 0, `gate-${Math.random().toString(16).slice(2)}`);
  const before = runs(w.logs[0]).length;
  await e.sendPrompt(`${text} [[run ls | done]]`);
  await until(() => runs(w.logs[0]).length > before, 'the run');
  await until(() => e.view().session.live?.trail.some((i) => i.label === 'Ran ls' && 'out' in i), 'its last command');
  await during();
  g.open();
  await e.idle();
}
// The secret is in no object the remote has, reachable or not.
async function neverSent(w) {
  const all = (await git(w.world.remote, ['cat-file', '--batch-all-objects', '--batch'])).stdout;
  assert.ok(!all.includes('hunter2'), 'on the remote');
}
const canGoOn = async (w, file = 'next.txt') => {
  const [A] = w.engines;
  assert.equal(A.view().session.canPrompt, true, JSON.stringify(A.view().session.step));
  await prompt(A, `next [[write ${file} 1]]`);
  assert.deepEqual([lastItem(A).kind, lastItem(A).files, A.view().error], ['reply', [file], null]);
};
const tip = (root) => headSha(root);
// Commits are signed by a program that runs `text` first.
async function signing(root, text) {
  const file = path.join(root, '.git', 'sign');
  fs.writeFileSync(file, `#!/bin/sh\n${text}\necho '[GNUPG:] SIG_CREATED ' >&2\ncat > /dev/null\nprintf -- '-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n'\n`, { mode: 0o755 });
  for (const [k, v] of [['gpg.program', file], ['commit.gpgsign', 'true'], ['user.signingkey', 'x']]) await git(root, ['config', k, v]);
}
const inHook = (root) => until(() => fs.existsSync(path.join(root, '.git', 'in-hook')), 'the hook');

test('a hook that runs "git add -A", with nothing held back: a private file made while it runs is not in what is pushed', POSIX, world(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [root, rootB] = w.world.clones;
  const id = await startAll(w, 'Add all');
  hook(root, 'pre-commit', ': > .git/in-hook; sleep 1; git add -A');
  const done = turn(w, 'work [[write work.txt intended]]');
  await inHook(root);
  await write(root, 'private.txt', SECRET);
  await write(root, 'notes/a.txt', SECRET);
  await write(root, 'notes/b.txt', SECRET);
  await done;
  assert.deepEqual([lastItem(A).kind, lastItem(A).files], ['reply', ['work.txt']]);
  assert.deepEqual(rows(A), ['notes/ held keep', 'private.txt held keep']);
  assert.equal(await status(root), '?? notes/a.txt\n?? notes/b.txt\n?? private.txt\n');
  assert.equal(read(root, 'private.txt'), SECRET);
  await neverSent(w);
  await B.tick();
  assert.deepEqual([fs.existsSync(path.join(rootB, 'private.txt')), read(rootB, 'work.txt')], [false, 'intended']);
  // One commit of the turn, with its own words and writer, on the code before it.
  assert.equal((await git(root, ['log', '-1', '--format=%an %s', `conflab/${id}`])).stdout, 'Karl conflab: fake summary\n');
  await A.keepHere();
  await canGoOn(w);
}));

test('a person\'s own "git add" while a slow hook runs is not taken along', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Own add');
  hook(root, 'pre-commit', ': > .git/in-hook; sleep 2');
  const done = turn(w, 'work [[write work.txt 1]]');
  await inHook(root);
  await write(root, 'private.txt', SECRET);
  await git(root, ['add', 'private.txt']);
  await done;
  assert.deepEqual(lastItem(A).files, ['work.txt']);
  assert.deepEqual([rows(A), await status(root)], [['private.txt held keep'], '?? private.txt\n']);
  await neverSent(w);
}));

test('a new file that a hook makes is asked about; a file of the project that it changes goes out', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Hook makes');
  await prompt(A, 'seed [[write version.txt 1]]');
  hook(root, 'pre-commit', 'echo 2 > version.txt; echo made > made.txt; git add -A');
  await prompt(A, 'work [[write work.txt 1]]');
  assert.deepEqual(lastItem(A).files, ['version.txt', 'work.txt']);
  assert.equal(await shared(w, id, 'made.txt'), false);
  assert.deepEqual([rows(A), await status(root)], [['made.txt held keep'], '?? made.txt\n']);
}));

test('a hook that formats and adds again, with a file held back: nothing else is left behind, and after Keep the next prompt works', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Formats');
  hook(root, 'pre-commit', FORMAT);
  await turn(w, 'work [[write a.txt abc]]', () => write(root, 'p.txt', SECRET));
  assert.deepEqual(lastItem(A).files, ['a.txt']);
  assert.equal((await git(w.world.remote, ['show', `conflab/${id}:a.txt`])).stdout, 'ABC');
  assert.deepEqual([rows(A), await status(root)], [['p.txt held keep'], '?? p.txt\n']);
  assert.equal(read(root, 'p.txt'), SECRET);
  await A.keepHere(['p.txt']);
  await canGoOn(w);
}));

test('a hook that runs "git add -A", with a file held back: the turn is shared, and the file stays where it is', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Add all, held');
  await prompt(A, 'seed [[write known.txt 1]]');
  hook(root, 'pre-commit', 'git add -A');
  const g = gate(w, 0);
  await A.sendPrompt('work [[write work.txt 1]]');   // no command: a change by hand is asked about
  await until(() => fs.existsSync(path.join(root, 'work.txt')), 'the run');
  await write(root, 'private.txt', SECRET);
  await write(root, 'known.txt', SECRET);
  g.open();
  await A.idle();
  assert.deepEqual([lastItem(A).kind, lastItem(A).files, A.view().error], ['reply', ['work.txt'], null]);
  assert.deepEqual([rows(A), await status(root)], [['private.txt held keep', 'known.txt held'], ' M known.txt\n?? private.txt\n']);
  await neverSent(w);

  // Share for one file: the other is in no commit here either.
  await write(root, 'good.txt', 'good');
  await A.publishWork((await A.reviewWork(['good.txt'])).review);
  assert.equal(await shared(w, id, 'good.txt'), true);
  assert.deepEqual(rows(A), ['private.txt held keep', 'known.txt held']);
  assert.equal(await headSha(root), (await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim());
  await neverSent(w);
}));

test('what the person marked with "git add" and is not shared: a file of the project keeps its mark, also after a hook that adds all', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Marks');
  await prompt(A, 'seed [[write known.txt 1]]');
  for (const [n, text] of ['true', 'git add -A'].entries()) {
    hook(root, 'pre-commit', text);
    const g = gate(w, 0, `marks-${n}`);
    await A.sendPrompt(`work [[write work${n}.txt 1]]`);
    await until(() => fs.existsSync(path.join(root, `work${n}.txt`)), 'the run');
    await write(root, 'known.txt', SECRET);
    await git(root, ['add', 'known.txt']);
    g.open();
    await A.idle();
    assert.deepEqual([lastItem(A).files, rows(A), await status(root)], [[`work${n}.txt`], ['known.txt held'], 'M  known.txt\n']);
    await neverSent(w);
    await A.setAside();
  }
}));

test('Conflab ends between the commit and the look at what it holds: the next start pushes nothing of it', POSIX, world(['Karl', 'Tobias'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Killed');
  A.close();
  const before = await tip(root);
  const remote = (await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout;
  hook(root, 'pre-commit', `echo '${SECRET}' > private.txt; git add -A`);
  hook(root, 'post-commit', ': > .git/in-hook; sleep 2');
  await killed(w, "await e.sendPrompt('work [[write work.txt 1]]')", () => inHook(root));
  assert.match((await git(root, ['show', '--name-only', '--format=', 'HEAD'])).stdout, /private\.txt/, 'the commit of Git\'s and the hook\'s');
  await new Promise((r) => setTimeout(r, 2200));   // the hook is over
  for (const f of ['pre-commit', 'post-commit']) fs.rmSync(path.join(root, '.git', 'hooks', f));

  const C = w.engine(0);
  await C.init();
  await C.tick();
  await C.tick();
  assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout, remote);
  assert.equal(lastItem(C).kind, 'stopped');
  assert.deepEqual([await tip(root), rows(C)], [before, ['private.txt keep', 'work.txt keep']], 'the commit is taken back, and the files are asked about');
  await C.keepHere(['private.txt']);
  await C.publishWork((await C.reviewWork(['work.txt'])).review);
  assert.deepEqual([await shared(w, id, 'work.txt'), C.view().session.canPrompt, (await git(root, ['branch', '--list', 'conflab-aside/*'])).stdout], [true, true, '']);
  await neverSent(w);
}));

// Conflab in a process of its own, killed once `there` is so.
async function killed(w, code, there) {
  const engine = pathToFileURL(fileURLToPath(new URL('../src/engine.mjs', import.meta.url))).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { Engine } = await import(${JSON.stringify(engine)});
    const e = new Engine({ root: ${JSON.stringify(w.world.clones[0])}, claudePath: ${JSON.stringify(FAKE)}, env: process.env });
    await e.init(); ${code}; await e.idle();`], { stdio: 'ignore', env: { ...process.env, ...w.envs[0] } });
  const over = new Promise((r) => child.once('close', r));
  try { await there(); } finally { child.kill('SIGKILL'); await over; }
}

test('killed while Share of one file commits, and the hook adds all: no review has the private file in it, not even when the commit lands after the next start', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Killed sharing');
  await write(root, 'good.txt', 'good');
  await write(root, 'private.txt', SECRET);
  await A.tick();
  A.close();
  const before = await tip(root);
  hook(root, 'pre-commit', 'git add -A; : > .git/in-hook; while [ ! -e .git/go ]; do sleep 0.1; done');
  await killed(w, "await e.publishWork((await e.reviewWork(['good.txt'])).review)", () => inHook(root));
  const C = w.engine(0);
  await C.init();
  await C.tick();
  assert.equal(await tip(root), before, 'Git is not done yet');
  fs.writeFileSync(path.join(root, '.git', 'go'), '');
  await until(async () => await tip(root) !== before, 'the commit');
  await until(() => !fs.existsSync(path.join(root, '.git', 'index.lock')), 'Git');
  fs.rmSync(path.join(root, '.git', 'hooks', 'pre-commit'));
  await C.tick();
  assert.deepEqual([await tip(root), rows(C)], [before, ['good.txt keep', 'private.txt keep']]);
  assert.deepEqual((await C.reviewWork(['good.txt'])).review.files, ['good.txt']);
  await C.keepHere(['private.txt']);
  await C.publishWork((await C.reviewWork()).review);
  assert.equal(await shared(w, id, 'good.txt'), true);
  await neverSent(w);
}));

test('killed with the marks of a partly staged file out of the index: they are back at the next start', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Killed marks');
  await prompt(A, 'seed [[write known.txt 1]]');
  await write(root, 'known.txt', 'half');
  await git(root, ['add', 'known.txt']);
  await write(root, 'known.txt', `half and ${SECRET}`);
  await write(root, 'good.txt', 'good');
  await A.tick();
  A.close();
  const before = await tip(root);
  assert.equal(await status(root), 'MM known.txt\n?? good.txt\n');
  hook(root, 'pre-commit', ': > .git/in-hook; sleep 1; exit 1');
  await killed(w, "await e.publishWork((await e.reviewWork(['good.txt'])).review)", () => inHook(root));
  await new Promise((r) => setTimeout(r, 1500));
  const C = w.engine(0);
  await C.init();
  await C.tick();
  assert.equal(await tip(root), before);
  assert.deepEqual([(await git(root, ['show', ':known.txt'])).stdout, read(root, 'known.txt')], ['half', `half and ${SECRET}`]);
  await neverSent(w);
}));

test('a git command fails after the commit: it is taken back, and the next try shares the turn; a commit that is not Conflab\'s is never taken back', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Failing');
  const before = await tip(root);
  hook(root, 'pre-commit', `echo '${SECRET}' > private.txt; git add -A`);
  // Signed, so it has to be signed again: the second time fails.
  await signing(root, 'n=$(cat .git/signed 2>/dev/null || echo 0); echo $((n + 1)) > .git/signed; [ "$n" = 1 ] && exit 1');
  await A.sendPrompt('work [[write work.txt 1]]');
  await A.idle();
  assert.match(A.view().error ?? '', /sign/);
  assert.equal(await tip(root), before);
  await neverSent(w);
  await A.tick();
  assert.deepEqual([lastItem(A).files, rows(A), A.view().error], [['work.txt'], ['private.txt held keep'], null]);
  assert.match((await git(w.world.remote, ['cat-file', 'commit', `conflab/${id}`])).stdout, /^gpgsig /m, 'signed, as the first one was');
  await neverSent(w);

  const now = await tip(root);
  for (const args of [['commit', '-q', '--allow-empty', '-m', 'mine'], ['commit', '-q', '--amend', '--allow-empty', '-m', 'mine again']]) {
    await git(root, args);
    const mine = await tip(root);
    assert.equal(await undoSave(root, id, { since: now, at: Date.now() - 1000 }), false);
    assert.equal(await tip(root), mine);
  }
}));

test('Share works the first time with a hook that formats, and its message names no file that is left out', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Share formats');
  await write(root, 'a.txt', 'abc');
  await write(root, 'Offer Müller.txt', SECRET);
  await A.tick();
  hook(root, 'pre-commit', `${FORMAT}; git add -A`);
  hook(root, 'prepare-commit-msg', 'git diff --cached --name-only >> "$1"; echo "Change-Id: 1" >> "$1"');
  await A.publishWork((await A.reviewWork(['a.txt'])).review);
  assert.equal((await git(w.world.remote, ['show', `conflab/${id}:a.txt`])).stdout, 'ABC');
  assert.equal((await git(w.world.remote, ['log', '-1', '--format=%B', `conflab/${id}`])).stdout.trim(), 'conflab: Share a.txt\na.txt\nChange-Id: 1');
  assert.deepEqual(rows(A), ['Offer Müller.txt keep']);
  await neverSent(w);
  await write(root, 'b.txt', 'abc');
  const { review } = await A.reviewWork(['b.txt']);
  await write(root, 'b.txt', 'changed after the review');
  const before = await tip(root);
  await assert.rejects(A.publishWork(review), /changed after you reviewed/);
  assert.equal(await tip(root), before);
}));

test('a folder with a folder in it becomes a file: shared, asked about, set aside and brought back', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Deep');
  for (const change of ['[[sh rm -r src]] [[after src a file]]', '[[sh rm -r src; echo a file > src]]']) {
    await prompt(A, 'seed [[sh rm -rf src]] [[after src/ui/button.js 1]]');
    assert.equal(await shared(w, id, 'src/ui/button.js'), true);
    await prompt(A, `change ${change}`);
    assert.deepEqual([lastItem(A).kind, A.view().error], ['reply', null]);
    if (rows(A).length) await A.publishWork((await A.reviewWork()).review);
    assert.deepEqual([await shared(w, id, 'src/ui/button.js'), read(root, 'src').trim()], [false, 'a file']);
  }
  await prompt(A, 'seed [[sh rm -rf src]] [[after src/ui/button.js 1]]');
  for (const staged of [false, true]) {
    fs.rmSync(path.join(root, 'src'), { recursive: true, force: true });
    await write(root, 'src', 'mine');
    if (staged) await git(root, ['add', '-A']);
    await A.tick();
    await A.setAside();
    assert.equal(read(root, 'src/ui/button.js'), '1');
    await A.bringBack();
    assert.equal(read(root, 'src'), 'mine');
  }
}));

test('a file that becomes a folder, and a folder that becomes a file, with a private file beside: the turn goes out whole', POSIX, world(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [root, rootB] = w.world.clones;
  await startAll(w, 'File to folder');
  await prompt(A, 'seed [[write other 1]] [[write dir/x.txt 1]] [[write dir/y.txt 1]]');
  await turn(w, 'change [[sh rm -r other dir]] [[after other/a.txt hi]] [[after dir now a file]]', async () => {
    await write(root, 'p.txt', SECRET);
    await write(root, 'other/mine.txt', SECRET);
  });
  assert.deepEqual([lastItem(A).kind, A.view().error], ['reply', null]);
  assert.deepEqual(lastItem(A).files, ['dir', 'dir/x.txt', 'dir/y.txt', 'other', 'other/a.txt']);
  assert.deepEqual(rows(A), ['other/mine.txt held keep', 'p.txt held keep']);
  await neverSent(w);
  await B.tick();
  assert.deepEqual([read(rootB, 'other/a.txt'), read(rootB, 'dir')], ['hi', 'now a file']);
  await A.keepHere();
  await canGoOn(w);
}));

test('a file that a command made into a folder is asked about, and Share all takes both', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const id = await startAll(w, 'By a command');
  await prompt(A, 'seed [[write other 1]] [[write dir/x.txt 1]]');
  await prompt(A, 'change [[sh rm other; mkdir other; echo new > other/a.txt; rm -r dir; echo new > dir]]');
  assert.equal(lastItem(A).kind, 'reply');
  assert.equal(await shared(w, id, 'dir/x.txt'), true);
  await A.publishWork((await A.reviewWork()).review);
  assert.deepEqual([await shared(w, id, 'other/a.txt'), await shared(w, id, 'dir/x.txt')], [true, false]);
  await canGoOn(w);
}));

for (const [how, command] of [['git add -N', 'git add -N .'], ['git add', 'git add -A']]) {
  test(`a new file that the AI marked with "${how}" is like any new file: Keep, Share and Set aside work`, POSIX, world(['Karl'], async (w) => {
    const [A] = w.engines;
    const [root] = w.world.clones;
    const id = await startAll(w, 'Marked');
    const mark = (n) => prompt(A, `work [[write w${n}.txt 1]] [[sh echo s > notes${n}.txt; ${command}; git diff > /dev/null]]`);
    await mark(1);
    assert.deepEqual([rows(A), await status(root)], [['notes1.txt held keep'], '?? notes1.txt\n']);
    // Marked by the person's own hand afterwards.
    await git(root, ['add', '-N', '.']);
    await A.tick();
    assert.deepEqual(rows(A), ['notes1.txt held keep']);
    await A.keepHere(['notes1.txt']);
    assert.equal(read(root, 'notes1.txt'), 's\n');
    await mark(2);
    await git(root, ['add', '-N', '.']);
    await A.publishWork((await A.reviewWork(['notes2.txt'])).review);
    assert.equal(await shared(w, id, 'notes2.txt'), true);
    await mark(3);
    await git(root, ['add', '-N', '.']);
    await A.setAside();
    assert.equal(fs.existsSync(path.join(root, 'notes3.txt')), false);
    await A.bringBack();
    assert.equal(read(root, 'notes3.txt'), 's\n');
    await A.keepHere();
    await canGoOn(w);
  }));
}

test('a command left in the background counts until its own result: a file of the project changed or deleted by hand later is asked about', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Background');
  await prompt(A, 'seed [[write mine.txt 1]] [[write old/a.txt 1]] [[write old/b.txt 1]]');
  const g = gate(w, 0);
  await A.sendPrompt('work [[write w.txt 1]] [[shbg sleep 5]]');
  await until(() => A.view().session.live?.trail.some((i) => i.label === 'Ran sleep 5' && 'out' in i), 'its result');
  await new Promise((r) => setTimeout(r, 300));
  await write(root, 'mine.txt', SECRET);
  await fsp.rm(path.join(root, 'old/a.txt'));
  g.open();
  await A.idle();
  assert.deepEqual([lastItem(A).files, rows(A)], [['w.txt'], ['mine.txt held', 'old/a.txt held']]);
  await neverSent(w);
}));

test('the AI writes into what is kept on this computer: said under its answer, here only, with a way to stop keeping it', world(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [root] = w.world.clones;
  const id = await startAll(w, 'Kept');
  await turn(w, 'make', async () => {
    for (const f of ['gen/a.txt', 'gen/b.txt', 'one.txt', '[odd] é.txt']) await write(root, f, 'x');
  });
  await A.keepHere();
  await prompt(A, 'write [[write gen/page.html hi]] [[write one.txt 2]] [[write index.html link]]');
  const { seq, files } = lastItem(A);
  assert.deepEqual(files, ['index.html']);
  assert.deepEqual(A.view().session.wroteKept, { [seq]: [{ file: 'gen/page.html', by: 'gen/' }, { file: 'one.txt', by: 'one.txt' }] });
  assert.equal(await shared(w, id, 'gen/page.html'), false);
  await B.tick();
  assert.deepEqual(B.view().session.wroteKept, {});

  const exclude = path.join(root, '.git', 'info', 'exclude');
  const before = fs.readFileSync(exclude, 'utf8');
  await A.stopKeeping('gen/');
  assert.equal(fs.readFileSync(exclude, 'utf8'), before.replace('/gen/\n', ''));
  assert.deepEqual(A.view().session.wroteKept, { [seq]: [{ file: 'one.txt', by: 'one.txt' }] });
  assert.deepEqual(rows(A), ['gen/ keep']);
  assert.equal(await shared(w, id, 'gen/page.html'), false, 'nothing is shared by that');
  await assert.rejects(A.stopKeeping('README.md'), { code: 'conflict' });
  await assert.rejects(A.stopKeeping(''), { code: 'bad-input' });
  await A.publishWork((await A.reviewWork()).review);
  assert.equal(await shared(w, id, 'gen/page.html'), true);
  // After a restart it is still said.
  A.close();
  const C = w.engine(0);
  await C.init();
  assert.deepEqual(C.view().session.wroteKept, { [seq]: [{ file: 'one.txt', by: 'one.txt' }] });
}));

// ---- and then Set aside and Bring back ---------------------------------------------------------

const files = (root) => Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
  .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/')).filter((p) => !p.startsWith('.git/')).sort().map((p) => [p, fs.readFileSync(path.join(root, p), 'latin1')]));
// Away, and back as it was, byte by byte. -> what Bring back said
async function awayAndBack(e, root, stays = {}) {
  const before = files(root);
  await e.setAside();
  const { 'README.md': _, ...left } = files(root);
  assert.deepEqual(left, stays, 'put away');
  assert.equal(await status(root), '');
  const { brought } = await e.bringBack();
  assert.deepEqual([files(root), brought.copies, brought.stays], [before, [], []]);
  assert.equal((await git(root, ['branch', '--list', 'conflab-aside/*'])).stdout, '');
}

test('a save that did not end, then at once Set aside and Bring back: every file is back, and nothing is in a branch of its own', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Killed, aside');
  await write(root, 'good.txt', 'good');
  await write(root, 'private.txt', SECRET);
  await A.tick();
  A.close();
  const before = await tip(root);
  hook(root, 'pre-commit', 'git add -A');
  hook(root, 'post-commit', ': > .git/in-hook; sleep 2');
  await killed(w, "await e.publishWork((await e.reviewWork(['good.txt'])).review)", () => inHook(root));
  await new Promise((r) => setTimeout(r, 2200));
  for (const f of ['pre-commit', 'post-commit']) fs.rmSync(path.join(root, '.git', 'hooks', f));
  assert.notEqual(await tip(root), before);
  const C = w.engine(0);
  await C.init();
  await awayAndBack(C, root);
  assert.equal(await tip(root), before);
  assert.deepEqual(rows(C), ['good.txt keep', 'private.txt keep']);
  await neverSent(w);
}));

test('a hook that adds everything, a new file that the AI marked with "git add -N" and a private one: Set aside and Bring back', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Added, aside');
  hook(root, 'pre-commit', 'git add -A');
  await turn(w, 'work [[write work.txt 1]] [[sh echo x > named.txt; git add -N .]]', () => write(root, 'private.txt', SECRET));
  assert.deepEqual([lastItem(A).files, rows(A)], [['work.txt'], ['named.txt held keep', 'private.txt held keep']]);
  await git(root, ['add', '-N', 'named.txt']);
  await A.tick();
  await awayAndBack(A, root, { 'work.txt': '1' });
  await neverSent(w);
  await A.keepHere();
  await canGoOn(w);
}));

test('a folder that is kept, Stop keeping, Set aside and Bring back: asked about again, and kept again', POSIX, world(['Karl'], async (w) => {
  const [A] = w.engines;
  const [root] = w.world.clones;
  await startAll(w, 'Kept, aside');
  await write(root, 'gen/a.txt', SECRET);
  await write(root, 'gen/b.txt', SECRET);
  await write(root, 'other.txt', 'mine');
  await A.tick();
  await A.keepHere(['gen/']);
  // Kept, it is not put away.
  await awayAndBack(A, root, { 'gen/a.txt': SECRET, 'gen/b.txt': SECRET });
  await A.keepHere();
  await prompt(A, 'work [[write gen/page.html hi]] [[write index.html 1]]');
  assert.deepEqual(lastItem(A).files, ['index.html']);
  await A.stopKeeping('gen/');
  assert.deepEqual(rows(A), ['gen/ keep']);
  await awayAndBack(A, root, { 'index.html': '1', 'other.txt': 'mine' });
  assert.deepEqual(rows(A), ['gen/ keep']);
  await A.keepHere(['gen/']);
  await canGoOn(w);
  await neverSent(w);
}));

test('core.autocrlf=true, as on most Windows computers: a turn, Keep, Set aside and Bring back leave every line end as it was', world(['Karl', 'Tobias'], async (w) => {
  const [A, B] = w.engines;
  const [root, rootB] = w.world.clones;
  await git(root, ['config', 'core.autocrlf', 'true']);
  await startAll(w, 'Line ends');
  await prompt(A, 'seed [[write known.txt one]] [[write kept.txt one]]');
  await write(root, 'mixed.txt', 'a\nb\r\nc\n');
  await write(root, 'unix.sh', '#!/bin/sh\necho hi\n');
  await write(root, 'dos.txt', 'a\r\nb\r\n');
  await A.tick();
  await A.keepHere(['dos.txt']);
  await write(root, 'known.txt', 'one\ntwo\r\n');
  await A.tick();
  await awayAndBack(A, root, { 'known.txt': 'one', 'kept.txt': 'one', 'dos.txt': 'a\r\nb\r\n' });
  await A.publishWork((await A.reviewWork()).review);
  assert.deepEqual([rows(A), A.view().session.canPrompt], [[], true]);
  assert.deepEqual([read(root, 'mixed.txt'), read(root, 'unix.sh')], ['a\nb\r\nc\n', '#!/bin/sh\necho hi\n']);
  await canGoOn(w);
  await B.tick();
  assert.equal(read(rootB, 'known.txt'), 'one\ntwo\n');
  assert.equal(fs.existsSync(path.join(rootB, 'dos.txt')), false);
}));
