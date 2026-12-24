// Conflab ends in the middle of coming along past two names for one file, or the files are on another disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as codesync from '../src/codesync.mjs';
import { git } from '../src/git.mjs';
import { outsideCommit, setup } from './helpers/engine.mjs';
import { COMPOSED, APART, NOW, foldsCases, accents, cases, filesAt, folder, TWO, RENAMED, mended, sorted, inStep, README } from './helpers/names.mjs';

// ---- a crash ----------------------------------------------------------------------------------

// Comes along in a process of its own that ends itself, as with kill -9, before its step number `stop`: each
// change to the disk and each git command is one. Without `stop` it says how many there are.
const RUN = `
import fs from 'node:fs';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
let n = 0;
const [root, sha, stop, lib] = process.argv.slice(1);
const step = () => { if (++n === Number(stop)) { fs.writeSync(1, 'ended'); process.kill(process.pid, 'SIGKILL'); } };
for (const name of ['mkdir', 'writeFile', 'rename', 'rm', 'mkdtemp']) {
  const real = fs.promises[name];
  fs.promises[name] = (...a) => { step(); return real(...a); };
}
const { spawn } = child;
child.spawn = (...a) => { step(); return spawn(...a); };
syncBuiltinESMExports();
const { catchUp } = await import(lib);
await catchUp(root, 'x', sha);
console.log(n);
`;
const LIB = new URL('../src/codesync.mjs', import.meta.url).href;
const alone = (root, sha, stop) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['--input-type=module', '-e', RUN, root, sha, String(stop), LIB], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (b) => { out += b; });
  p.on('close', () => resolve(out.trim()));   // Windows does not name the signal
});

for (const [files, change, here] of [
  [TWO, RENAMED, cases],
  [TWO, { 'notes.txt': null, 'small.txt': 'small\n' }, cases],
  [{ [APART]: 'one\n' }, { [APART]: null, [COMPOSED]: 'two\n' }, accents],
]) {
  test(`a crash between any two steps of coming along (${Object.keys(change)[0]} renamed): the next look has every file`, here, () => folder(files, async (f) => {
    const before = f.onDisk();
    const sha = await f.outside(change);
    const whole = `${f.root}-whole`;
    fs.cpSync(f.root, whole, { recursive: true });
    const n = Number(await alone(whole, sha, 0));
    assert.ok(n > 10, `${n} steps`);
    const crashAt = async (stop) => {
      const root = `${f.root}-${stop}`;
      fs.cpSync(f.root, root, { recursive: true });
      assert.equal(await alone(root, sha, stop), 'ended', `step ${stop}`);
      const at = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
      // The next start only looks first: the file is back, or the folder is where it was going.
      assert.deepEqual(await codesync.changedPaths(root, at), [], `step ${stop}`);
      const look = () => fs.readdirSync(root).filter((x) => x !== '.git').map((x) => [x, fs.readFileSync(path.join(root, x), 'utf8')]).sort();
      assert.deepEqual(look(), at === f.first ? before : sorted(mended(files, change)), `step ${stop}`);
      assert.equal((await codesync.catchUp(root, 'x', sha)).inStep, true, `step ${stop}`);
      assert.deepEqual(look(), sorted(mended(files, change)), `step ${stop}`);
    };
    // Four at a time. On Windows, where a program starts slowly, every third step.
    const stops = Array.from({ length: n }, (_, i) => i + 1).filter((stop) => process.platform !== 'win32' || stop % 3 === 1);
    await Promise.all([0, 1, 2, 3].map(async () => { while (stops.length) await crashAt(stops.shift()); }));
  }));
}

// Conflab was ended with `name` in its own place.
function away(root, name) {
  const dir = path.join(root, '.git/conflab/apart/20261222-aaaa');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'moved.json'), JSON.stringify({ files: [{ names: [name], at: name }] }));
  fs.renameSync(path.join(root, name), path.join(dir, '0'));
}

test('a crash, then another clash in the session: the file is back all the same', cases, () => folder({ 'a.txt': 'a\n' }, async (f) => {
  away(f.root, 'a.txt');
  const sha = await f.outside(TWO);
  assert.equal((await codesync.catchUp(f.root, 'x', sha)).reason, 'names');
  assert.equal(fs.readFileSync(f.at('a.txt'), 'utf8'), 'a\n');
}));

test('a crash while joining: the next one that joins has the file back', accents, async () => {
  const w = await setup(['Karl', 'Sam']);
  try {
    const [K, S] = w.engines;
    await K.init();
    await K.startSession('Names');
    const { id } = K.view().session;
    await outsideCommit(w, id, { [APART]: 'one\n' });
    await K.tick();
    const root = w.world.clones[1];
    fs.writeFileSync(path.join(root, COMPOSED), 'one\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-q', '-m', 'mine']);
    away(root, COMPOSED);
    await S.init();
    await S.joinSession(id);
    await S.tick();
    inStep(S);
    assert.equal(fs.readFileSync(path.join(root, APART), 'utf8'), 'one\n');
  } finally { await w.close(); }
});

test('Conflab ends while Git is still at it: the next start waits for Git, and every file is there', cases, () => folder(TWO, async (f) => {
  // A filter of the project's that takes its time.
  await f.git('config', 'filter.slow.smudge', 'sleep 1; cat');
  const sha = await f.outside({ ...RENAMED, '.gitattributes': 'slow*.txt filter=slow\n' });
  assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
  await f.outside({ ...TWO, 'capital.txt': null });
  await f.git('fetch', '-q', 'origin', 'conflab/x');
  await f.git('reset', '-q', '--hard', 'FETCH_HEAD');
  const to = await f.outside({ ...RENAMED, 'slow.txt': 'slow\n' });
  const was = fs.readFileSync(f.at('notes.txt'), 'utf8');   // of the two, the one that Git wrote last
  const p = spawn(process.execPath, ['--input-type=module', '-e', RUN, f.root, to, '0', LIB], { stdio: 'ignore' });
  const ended = new Promise((resolve) => { p.on('close', resolve); });
  const lock = f.at('.git/index.lock');
  const moved = () => fs.readdirSync(f.at('.git/conflab/apart')).some((d) => fs.existsSync(f.at(`.git/conflab/apart/${d}/moved.json`)));
  for (let i = 0; i < 500 && !(moved() && fs.existsSync(lock)); i++) await new Promise((resolve) => { setTimeout(resolve, 10); });
  p.kill('SIGKILL');
  await ended;
  const at = await f.head();
  await assert.rejects(codesync.changedPaths(f.root, at), /still at work in this folder/);
  for (let i = 0; i < 1000 && fs.existsSync(lock); i++) await new Promise((resolve) => { setTimeout(resolve, 10); });
  // Git may have given up half way too, as in any project: the new files it had written are then in the way.
  const step = await codesync.catchUp(f.root, 'x', to);
  if (!step.inStep) {
    assert.deepEqual([step.files, fs.readFileSync(f.at('notes.txt'), 'utf8')], [['capital.txt', 'slow.txt'], was]);
    await codesync.setAside(f.root, 'x', NOW);
  }
  assert.equal((await codesync.catchUp(f.root, 'x', to)).inStep, true);
  assert.deepEqual(f.onDisk(), sorted({ ...README, '.gitattributes': 'slow*.txt filter=slow\n', 'capital.txt': 'capital\n', 'notes.txt': 'small\n', 'slow.txt': 'slow\n' }));
}));

// ---- another disk ------------------------------------------------------------------------------

// A disk of its own, made for the test, that keeps `Notes.txt` and `notes.txt` apart or not.
async function otherDisk(apart, fn) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-disk-')));
  const [image, at] = [path.join(base, 'disk.sparseimage'), path.join(base, 'disk')];
  const hdiutil = (...args) => execFileSync('hdiutil', [...args, '-quiet'], { stdio: 'ignore' });
  hdiutil('create', '-size', '40m', '-type', 'SPARSE', '-fs', apart ? 'Case-sensitive APFS' : 'APFS', '-volname', 'conflab-test', image);
  try {
    hdiutil('attach', image, '-nobrowse', '-mountpoint', at);
    try { await fn(at, base); } finally { hdiutil('detach', at, '-force'); }
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}
const mac = { skip: process.platform === 'darwin' && foldsCases ? false : 'needs a Mac' };

// A worktree at `to` of a clone at `from`, on the session's branch.
async function worktree(f, from, to) {
  const [main, root] = [path.join(from, 'main'), path.join(to, 'tree')];
  await git(from, ['clone', '-q', f.remote, main], { allowFail: true });
  await git(main, ['config', 'user.name', 'Karl']);
  await git(main, ['config', 'user.email', 'karl@example.com']);
  await git(main, ['worktree', 'add', '-q', '-b', 'conflab/x', root, 'origin/conflab/x'], { allowFail: true });
  return root;
}
const seen = (root) => fs.readdirSync(root).filter((n) => n !== '.git').sort();

test('the git folder on another disk: the disk of the files is asked, and they come along with nothing lost', mac, () => folder(TWO, (f) => (
  otherDisk(false, async (at, base) => {
    const root = await worktree(f, base, at);
    assert.equal((await codesync.stepStatus(root, 'x', f.first)).reason, 'names');
    const before = fs.readFileSync(path.join(root, 'notes.txt'), 'utf8');
    // Nothing is left behind, and Git sees nothing of it.
    assert.deepEqual(seen(root).filter((n) => n.startsWith('.conflab-')), []);
    // Not to be written: the file stays.
    fs.writeFileSync(path.join(root, '..', 'keep'), '');
    const sha = await f.outside(RENAMED);
    const { copyFile } = fs.promises;
    fs.promises.copyFile = async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };
    try { await assert.rejects(codesync.catchUp(root, 'x', sha), /full/); } finally { fs.promises.copyFile = copyFile; }
    assert.equal(fs.readFileSync(path.join(root, 'notes.txt'), 'utf8'), before);
    assert.equal((await codesync.catchUp(root, 'x', sha)).inStep, true);
    assert.deepEqual(seen(root), ['README.md', 'capital.txt', 'notes.txt']);
    assert.equal(fs.readFileSync(path.join(root, 'notes.txt'), 'utf8'), 'small\n');
    // What a Conflab that was ended left is cleared away at the next look.
    fs.mkdirSync(path.join(root, '.conflab-abc123'));
    fs.writeFileSync(path.join(root, '.conflab-abc123', '.gitignore'), '# A folder of Conflab\'s, in use for a moment.\n*\n');
    assert.deepEqual(await codesync.changedPaths(root, sha), []);
    assert.deepEqual(seen(root), ['README.md', 'capital.txt', 'notes.txt']);
  }))));

test('the files on a disk that keeps all names apart, the git folder on one that does not: two files like any other', mac, () => folder(TWO, (f) => (
  otherDisk(true, async (at, base) => {
    const root = await worktree(f, base, at);
    assert.equal((await codesync.stepStatus(root, 'x', f.first)).inStep, true);
    fs.writeFileSync(path.join(root, 'new.txt'), 'new\n');
    await codesync.saveWork(root, 'x', { message: 'save', since: f.first, keep: [] });
    assert.deepEqual(await filesAt(root, 'HEAD'), { ...README, ...TWO, 'new.txt': 'new\n' });
  }))));

test('the files on a disk that folds names, the git folder on one that does not: the two names are one file', mac, () => folder(TWO, (f) => (
  otherDisk(true, async (at, base) => {
    const root = await worktree(f, at, base);
    assert.equal((await codesync.stepStatus(root, 'x', f.first)).reason, 'names');
    const sha = await f.outside(RENAMED);
    assert.equal((await codesync.catchUp(root, 'x', sha)).inStep, true);
    assert.deepEqual(seen(root), ['README.md', 'capital.txt', 'notes.txt']);
  }))));
