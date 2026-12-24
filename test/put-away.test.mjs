// Set aside and Bring back give back every file as it was: a folder that became a file, line ends, who may read it, files
// that Git was told not to look at, and projects inside the project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as codesync from '../src/codesync.mjs';
import { git } from '../src/git.mjs';
import { alone } from './helpers/alone.mjs';
import { folder, NOW, README } from './helpers/names.mjs';

const posix = { skip: process.platform === 'win32' ? 'no links and no modes on Windows' : false };
const nobody = { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'every file can be written here' : false };
const here = (f) => Object.fromEntries(f.onDisk());
const stashes = async (f) => (await f.git('stash', 'list')).stdout.trim();
const aside = (f) => codesync.setAside(f.root, 'x', NOW, 'Jonas');
const back = (f) => codesync.bringBack(f.root, 'x', 'Jonas');
const step = async (f) => codesync.stepStatus(f.root, 'x', await f.head());
const gone = (f, p) => fs.rmSync(f.at(p), { recursive: true });

// ---- a folder that became a file, and a file that became a folder ------------------------------

const FIRST = { 'dir/a.txt': 'a\n', 'dir/b/c.txt': 'c\n', 'one.txt': 'one\n' };
const SWAPS = {
  'a folder became a file': (f) => { gone(f, 'dir'); f.write('dir', 'mine\n'); },
  'a file became a folder': (f) => { gone(f, 'one.txt'); f.write('one.txt/x/y.txt', 'mine\n'); fs.mkdirSync(f.at('one.txt/empty')); },
  'both, and other changes': (f) => { for (const act of Object.values(SWAPS).slice(0, 2)) act(f); f.write('README.md', 'mine\n'); f.write('new.txt', 'new\n'); },
  'a folder in a folder became a file': (f) => { gone(f, 'dir/b'); f.write('dir/b', 'mine\n'); },
};
for (const [what, act] of Object.entries(SWAPS)) {
  for (const staged of [false, true]) {
    test(`${what}${staged ? ', marked for the next save' : ''}: Set aside puts it away, and Bring back brings it back`, () => folder(FIRST, async (f) => {
      act(f);
      if (staged) await f.git('add', '-A');
      const mine = here(f);
      const sha = await f.outside({ 'other.txt': 'other\n' });
      assert.equal((await aside(f)).stashed, true);
      assert.deepEqual(here(f), { ...README, ...FIRST, 'other.txt': 'other\n' });
      assert.deepEqual([await f.status(), await f.head()], [[], sha]);
      const r = await back(f);
      assert.deepEqual([r.copies, r.stays], [[], []]);
      assert.deepEqual(here(f), { ...mine, 'other.txt': 'other\n' });
      assert.equal(await stashes(f), '');
    }));
  }
}

test('a folder became a file, and the session put a new file into that folder: both are there', () => folder(FIRST, async (f) => {
  SWAPS['a folder became a file'](f);
  await f.git('add', '-A');
  await f.outside({ 'dir/new.txt': 'theirs\n' });
  await aside(f);
  const r = await back(f);
  assert.deepEqual(r.copies.map((c) => c.name), ['dir (Jonas)']);
  assert.equal(here(f)['dir/new.txt'], 'theirs\n');
  assert.equal(here(f)['dir (Jonas)'], 'mine\n');
}));

test('a folder became a link to another folder: nothing behind the link is touched', posix, () => folder(FIRST, async (f) => {
  const far = path.join(path.dirname(f.root), 'far');
  fs.mkdirSync(far);
  fs.writeFileSync(path.join(far, 'a.txt'), 'far\n');
  gone(f, 'dir');
  fs.symlinkSync(far, f.at('dir'));
  await aside(f);
  assert.equal(fs.readFileSync(f.at('dir/a.txt'), 'utf8'), 'a\n');
  assert.equal(fs.lstatSync(f.at('dir')).isDirectory(), true);
  await back(f);
  assert.equal(fs.readlinkSync(f.at('dir')), far);
  assert.equal(fs.readFileSync(path.join(far, 'a.txt'), 'utf8'), 'far\n');
}));

test('a project of its own in the place of a file: Set aside says to move it, and nothing is touched', () => folder(FIRST, async (f) => {
  gone(f, 'one.txt');
  f.write('one.txt/a', 'mine\n');
  f.write('new.txt', 'new\n');
  await git(f.at('one.txt'), ['init', '-q']);
  await assert.rejects(aside(f), (err) => err.code === 'dirty' && /one\.txt\/\. Move them out/.test(err.message));
  assert.equal(fs.readFileSync(f.at('one.txt/a'), 'utf8'), 'mine\n');
  assert.equal(fs.readFileSync(f.at('new.txt'), 'utf8'), 'new\n');
  assert.equal(await stashes(f), '');
}));

test('a file that can only be removed later: what is put away is there once, and the next try goes on', nobody, () => folder(FIRST, async (f) => {
  f.write('dir/a.txt', 'mine\n');
  f.write('dir/new.txt', 'new\n');
  f.write('z.txt', 'z\n');
  const mine = here(f);
  fs.chmodSync(f.at('dir'), 0o555);
  await assert.rejects(aside(f), (err) => err.code === 'in-use' && err.aside.stashed);
  fs.chmodSync(f.at('dir'), 0o755);
  await aside(f);
  assert.deepEqual(here(f), { ...README, ...FIRST });
  assert.equal((await stashes(f)).split('\n').length, 1);
  await back(f);
  assert.deepEqual(here(f), mine);
}));

test('a disk that cannot give a file two names, and a file named like another one with an ending: all comes back', () => folder(FIRST, async (f) => {
  f.write('new', 'new\n');
  f.write('new.ready', 'ready\n');
  f.write('far/new.txt', 'far\n');
  f.write('one.txt', 'mine\n');
  gone(f, 'dir/a.txt');
  const mine = here(f);
  await f.outside({ 'other.txt': 'other\n' });
  const { link } = fs.promises;
  fs.promises.link = async () => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); };
  try {
    await aside(f);
    assert.deepEqual(here(f), { ...README, ...FIRST, 'other.txt': 'other\n' });
    assert.deepEqual((await back(f)).copies, []);
  } finally { fs.promises.link = link; }
  assert.deepEqual(here(f), { ...mine, 'other.txt': 'other\n' });
}));

test('another program writes to a file that has just come back: what was put away stays put away, and the next try has both', () => folder(FIRST, async (f) => {
  f.write('new.txt', 'mine\n');
  await f.outside({ 'other.txt': 'other\n' });
  await aside(f);
  const { link } = fs.promises;
  fs.promises.link = async (...a) => { await link(...a); if (a[1] === f.at('new.txt')) fs.appendFileSync(f.at('new.txt'), 'more\n'); };
  try {
    await assert.rejects(back(f), (err) => err.code === 'conflict');
  } finally { fs.promises.link = link; }
  assert.match(await stashes(f), /set aside x/);
  assert.deepEqual((await back(f)).copies.map((c) => c.name), ['new (Jonas).txt']);
  assert.deepEqual([here(f)['new.txt'], here(f)['new (Jonas).txt']], ['mine\nmore\n', 'mine\n']);
}));

test('no file has a second name in the end', posix, () => folder(FIRST, async (f) => {
  f.write('new.txt', 'new\n');
  f.write('one.txt', 'mine\n');
  await f.outside({ 'one.txt': 'theirs\n' });
  await aside(f);
  await back(f);
  for (const p of Object.keys(here(f))) assert.equal(fs.statSync(f.at(p)).nlink, 1, p);
}));

// ---- line ends ---------------------------------------------------------------------------------

const TEXTS = { lf: 'one\ntwo\n', crlf: 'one\r\ntwo\r\n', mixed: 'one\r\ntwo\nthree\r\n' };
for (const setting of ['true', 'input']) {
  test(`core.autocrlf=${setting}: new and changed files have the same bytes again, whatever their line ends`, () => folder(FIRST, async (f) => {
    await f.git('config', 'core.autocrlf', setting);
    const files = Object.fromEntries(Object.entries(TEXTS).map(([k, text]) => [`new-${k}.sh`, text]));
    const start = here(f);
    for (const [p, text] of Object.entries(files)) f.write(p, text);
    f.write('dir/a.txt', `a\r\n${TEXTS.mixed}`);
    f.write('one.txt', `one\n${TEXTS.lf}`);
    f.write('dir/b/c.txt', `c\r\n${TEXTS.crlf}`);
    await f.git('add', 'new-mixed.sh', 'one.txt');
    const mine = here(f);
    await f.outside({ 'other.txt': 'other\n' });
    await aside(f);
    assert.deepEqual(await f.status(), []);
    assert.deepEqual(Object.keys(here(f)).sort(), [...Object.keys(start), 'other.txt'].sort());
    const r = await back(f);
    assert.deepEqual(r.copies, []);
    const { 'other.txt': other, ...now } = here(f);
    assert.match(other, /^other\r?\n$/);
    assert.deepEqual(now, mine);
    assert.equal(await stashes(f), '');
  }));

  test(`core.autocrlf=${setting}: where the session changed the file too, the copy has the same bytes`, () => folder(FIRST, async (f) => {
    await f.git('config', 'core.autocrlf', setting);
    f.write('one.txt', TEXTS.mixed);
    f.write('new.txt', TEXTS.mixed);
    await f.outside({ 'one.txt': 'theirs\n', 'new.txt': TEXTS.mixed.replaceAll('\r', '') });
    await aside(f);
    const r = await back(f);
    assert.deepEqual(r.copies.map((c) => c.name).sort(), ['new (Jonas).txt', 'one (Jonas).txt']);
    for (const c of r.copies) assert.equal(here(f)[c.name], TEXTS.mixed);
  }));
}

test('the session changes what .gitattributes says of line ends meanwhile: the bytes are the same', () => folder(FIRST, async (f) => {
  f.write('new.txt', TEXTS.lf);
  f.write('one.txt', TEXTS.mixed);
  await f.outside({ '.gitattributes': '*.txt text eol=crlf\n' });
  await aside(f);
  await back(f);
  assert.deepEqual([here(f)['new.txt'], here(f)['one.txt']], [TEXTS.lf, TEXTS.mixed]);
}));

// ---- who may read a file -----------------------------------------------------------------------

test('a file that only its owner may read comes back so, also as a copy', posix, () => folder(FIRST, async (f) => {
  f.write('key.pem', 'key\n');
  f.write('one.txt', 'mine\n');
  f.write('run.sh', 'run\n');
  for (const [p, mode] of [['key.pem', 0o600], ['one.txt', 0o600], ['run.sh', 0o700]]) fs.chmodSync(f.at(p), mode);
  await f.outside({ 'one.txt': 'theirs\n' });
  await aside(f);
  await back(f);
  const mode = (p) => fs.statSync(f.at(p)).mode & 0o777;
  assert.deepEqual([mode('key.pem'), mode('one (Jonas).txt'), mode('run.sh')], [0o600, 0o600, 0o700]);
}));

// ---- a file that Git was told not to look at ---------------------------------------------------

for (const flag of ['--skip-worktree', '--assume-unchanged']) {
  test(`a file changed here and in the session, that Git was told not to look at (${flag}): it is put away, and comes back beside the session's`, () => folder(FIRST, async (f) => {
    await f.git('update-index', flag, 'one.txt', 'dir/a.txt');
    f.write('one.txt', 'mine\n');
    f.write('dir/a.txt', 'also mine\n');
    const sha = await f.outside({ 'one.txt': 'theirs\n' });
    assert.equal((await codesync.catchUp(f.root, 'x', sha)).reason, 'local-changes');
    assert.equal((await aside(f)).stashed, true);
    assert.equal((await codesync.catchUp(f.root, 'x', sha)).inStep, true);
    assert.equal(here(f)['one.txt'], 'theirs\n');
    assert.equal(here(f)['dir/a.txt'], 'also mine\n', 'nobody asked for this one');
    assert.deepEqual((await back(f)).copies.map((c) => c.name), ['one (Jonas).txt']);
    assert.equal(here(f)['one (Jonas).txt'], 'mine\n');
  }));
}

test('Git was told not to look at a file, and its folder became a file: Set aside and Bring back work', () => folder(FIRST, async (f) => {
  await f.git('update-index', '--skip-worktree', 'dir/a.txt');
  SWAPS['a folder became a file'](f);
  await f.outside({ 'dir/a.txt': 'theirs\n' });
  await aside(f);
  assert.equal((await step(f)).inStep, true);
  await back(f);
  assert.ok(Object.values(here(f)).includes('mine\n'));
  assert.equal(await stashes(f), '');
}));

// ---- a project inside the project --------------------------------------------------------------

async function withProject(fn) {
  await folder(FIRST, async (f) => {
    const other = path.join(path.dirname(f.root), 'other');
    fs.mkdirSync(other);
    await git(other, ['init', '-q', '-b', 'main']);
    const as = ['-c', 'user.name=Sam', '-c', 'user.email=sam@example.com'];
    fs.writeFileSync(path.join(other, 'in.txt'), 'in\n');
    await git(other, ['add', '-A']);
    await git(other, [...as, 'commit', '-q', '-m', 'one']);
    await git(f.root, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', other, 'sub']);
    await f.git('commit', '-q', '-m', 'sub');
    await f.git('push', '-q', 'origin', 'conflab/x');
    await fn(f, as);
  });
}

test('a changed file in a project inside the project is no change of this folder, and Set aside leaves it', () => withProject(async (f) => {
  f.write('sub/in.txt', 'mine\n');
  f.write('sub/new.txt', 'new\n');
  assert.equal((await step(f)).inStep, true);
  assert.deepEqual(await codesync.changedPaths(f.root), []);
  f.write('one.txt', 'mine\n');
  assert.deepEqual((await step(f)).files, ['one.txt']);
  const review = await codesync.reviewWork(f.root, 'x', await f.head());
  assert.deepEqual(review.paths, ['one.txt']);
  await f.outside({ 'other.txt': 'other\n' });
  await aside(f);
  assert.equal((await step(f)).inStep, true);
  await back(f);
  assert.deepEqual(['sub/in.txt', 'sub/new.txt', 'one.txt'].map((p) => here(f)[p]), ['mine\n', 'new\n', 'mine\n']);
}));

test('another saved state of a project inside the project is a change, also with changed files in it', () => withProject(async (f, as) => {
  f.write('sub/in.txt', 'two\n');
  await git(f.at('sub'), [...as, 'commit', '-q', '-a', '-m', 'two']);
  f.write('sub/in.txt', 'mine\n');
  assert.deepEqual((await step(f)).files, ['sub']);
  assert.deepEqual((await codesync.reviewWork(f.root, 'x', await f.head())).paths, ['sub']);
  const at = (await git(f.at('sub'), ['rev-parse', 'HEAD'])).stdout;
  await aside(f);
  assert.equal((await git(f.at('sub'), ['rev-parse', 'HEAD'])).stdout, at);
  assert.equal(here(f)['sub/in.txt'], 'mine\n');
  const saved = await f.save();
  assert.deepEqual(saved.files, ['sub']);
}));

// ---- "Keep on this computer", and Git's list of what it passes over ----------------------------

test('Git\'s list of what it passes over keeps every byte, also those that are no UTF-8', () => folder({}, async (f) => {
  const file = f.at('.git/info/exclude');
  const before = Buffer.from('caf\xe9.txt', 'latin1');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, before);
  f.write('p.txt', 'mine\n');
  await codesync.keepHere(f.root, ['p.txt']);
  assert.deepEqual(fs.readFileSync(file), Buffer.concat([before, Buffer.from('\n/p.txt\n')]));
}));

test('Git\'s list of what it passes over cannot be written: a plain sentence, and nothing has changed', nobody, () => folder({}, async (f) => {
  const file = f.at('.git/info/exclude');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '# mine\n');
  fs.chmodSync(file, 0o444);
  f.write('p.txt', 'mine\n');
  await f.git('add', 'p.txt');
  await assert.rejects(codesync.keepHere(f.root, ['p.txt']), (err) => err.code === 'in-use' && /\.git\/info\/exclude/.test(err.message) && !err.message.includes(f.root) && /EACCES/.test(err.detail.technical));
  assert.deepEqual([fs.readFileSync(file, 'utf8'), await f.status()], ['# mine\n', ['A  p.txt']]);
}));

// ---- a crash -----------------------------------------------------------------------------------

const files = (root) => Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
  .map((e) => [path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'), path.join(e.parentPath, e.name)])
  .filter(([p]) => !p.startsWith('.git/')).map(([p, file]) => [p, fs.readFileSync(file, 'latin1')]));
for (const act of ['aside', 'back']) {
  test(`a crash between any two steps of ${act === 'aside' ? 'setting aside' : 'bringing back'}, with folders that became files and all line ends: nothing is lost`, () => folder(FIRST, async (f) => {
    await f.git('config', 'core.autocrlf', 'true');
    SWAPS['both, and other changes'](f);
    f.write('mixed.txt', TEXTS.mixed);
    f.write('dir2/lf.txt', TEXTS.lf);
    await f.git('add', '-A');
    f.write('mixed.txt', `${TEXTS.mixed}more\n`);
    const mine = files(f.root);
    await f.outside({ 'other.txt': 'other\n' });
    if (act === 'back') await aside(f);
    const whole = `${f.root}-whole`;
    fs.cpSync(f.root, whole, { recursive: true });
    const n = Number(await alone(whole, act, 0));
    assert.ok(n > 10, `${n} steps`);
    // What was marked and then changed again comes back as a copy.
    const end = { ...mine, 'other.txt': 'other\r\n', 'mixed (Jonas).txt': TEXTS.mixed.replaceAll('\r', '').replaceAll('\n', '\r\n') };
    const crashAt = async (stop) => {
      const root = `${f.root}-${stop}`;
      fs.cpSync(f.root, root, { recursive: true });
      const said = await alone(root, act, stop);
      assert.ok(said === 'ended' || (Number(said) > 0 && stop > n - 5), `step ${stop}: ${said}`);
      for (let i = 0; i < 200 && fs.existsSync(path.join(root, '.git/index.lock')); i++) await new Promise((r) => setTimeout(r, 50));
      if (act === 'aside') await codesync.setAside(root, 'x', NOW, 'Jonas');
      if (await codesync.latestAside(root, 'x')) await codesync.bringBack(root, 'x', 'Jonas');
      assert.deepEqual(files(root), end, `step ${stop}`);
      assert.equal((await git(root, ['stash', 'list'])).stdout, '', `step ${stop}`);
      fs.rmSync(root, { recursive: true, force: true });
    };
    const stops = Array.from({ length: n }, (_, i) => i + 1).filter((stop) => process.platform !== 'win32' || stop % 5 === 1);
    await Promise.all([0, 1, 2, 3].map(async () => { while (stops.length) await crashAt(stops.shift()); }));
  }));
}
