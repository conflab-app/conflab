// What keeps ChatGPT's work from being started outside its sandbox (src/contain.mjs), without Codex:
// the Git folders in a project, the settings that lead into it, and the look after a run.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { answerLeftover, containRun, finishLeftover, nestedGit, newGitPattern, settingsProblem, unfinished, usesLfs, withoutHooks } from '../src/contain.mjs';
import { git, gitStats, guardProject, heldFolder, programPath, releaseFolder } from '../src/git.mjs';
import { endLeftovers } from '../src/leftovers.mjs';
import { privateFiles } from '../src/private-files.mjs';
import { saveWork, pushCode, changedPaths } from '../src/codesync.mjs';

const posix = process.platform !== 'win32';
let base;
const env = {};
const envBefore = {};
before(async () => {
  base = fs.realpathSync.native(await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab contain é ')));
  await fsp.mkdir(path.join(base, 'home'));
  await fsp.writeFile(path.join(base, 'home', '.gitconfig'), '[user]\n\tname = t\n\temail = t@example.invalid\n[protocol "file"]\n\tallow = always\n');
  Object.assign(env, { GIT_CONFIG_GLOBAL: path.join(base, 'home', '.gitconfig'), HOME: path.join(base, 'home') });
  for (const [k, v] of Object.entries(env)) { envBefore[k] = process.env[k]; process.env[k] = v; }
});
after(async () => {
  for (const [k, v] of Object.entries(envBefore)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

let n = 0;
// A project on conflab/s1 with a remote, and a folder where a program that ran leaves its mark.
async function project(name = `p${++n}`) {
  const root = path.join(base, name);
  const marks = path.join(base, `${name}-marks`);
  const at = (...p) => path.join(root, ...p);
  const put = async (file, text, mode) => { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, text, { mode }); };
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  await fsp.mkdir(marks);
  execFileSync('git', ['init', '-q', '--bare', `${root}.git`]);
  await put(at('a.txt'), 'a\n');
  execFileSync('git', ['init', '-q', '-b', 'conflab/s1', root]);
  g('remote', 'add', 'origin', `${root}.git`);
  g('add', '-A');
  g('commit', '-qm', 'one');
  g('push', '-q', '-u', 'origin', 'conflab/s1');
  const script = (what) => `#!/bin/sh\necho ran >> '${path.join(marks, what)}'\ncat\n`;
  return { root, at, put, g, script, ran: () => fs.readdirSync(marks).sort() };
}
// A repository inside the project whose settings start a program of its own.
async function hostile(p, name = 'sub') {
  const dir = p.at(name);
  await fsp.mkdir(dir, { recursive: true });
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  g('init', '-q');
  await p.put(path.join(dir, 's.txt'), 's\n');
  await p.put(path.join(dir, '.gitattributes'), '* filter=x\n');
  g('add', '-A');
  g('commit', '-qm', 's');
  await p.put(path.join(dir, '.git', 'mon'), p.script('nested'), 0o755);
  g('config', 'core.fsmonitor', path.join(dir, '.git', 'mon'));
  g('config', 'filter.x.clean', `'${path.join(dir, '.git', 'mon')}'`);
  await p.put(path.join(dir, 's.txt'), 't\n');
}
const rel = (p, list) => list.map((f) => path.relative(p.root, f)).sort();
const readOnly = (p, guard) => rel(p, Object.entries(guard.rules).filter(([f, a]) => a === 'read' && f.startsWith(p.root + path.sep) && !f.startsWith(p.at('.git') + path.sep)).map(([f]) => f));

// Codex ends at once over a path that is none: "C:?Users?..." was one, on Windows.
test('every rule of a run is a whole path; the only patterns are for macOS', async () => {
  const p = await project();
  // A repository in it is a rule; a plain project has none on Linux and Windows.
  execFileSync('git', ['init', '-q', p.at('sub')]);
  const guard = await containRun({ root: p.root });
  await guard.after({ ran: false });
  const names = Object.keys(guard.rules);
  assert.ok(names.includes(p.at('sub', '.git')));
  for (const name of names) assert.ok(path.isAbsolute(name), name);
  if (process.platform !== 'darwin') assert.deepEqual(names.filter((n) => /[*?[\]]/.test(n)), []);
});

test('the pattern for a new .git leaves the project\'s own open, whatever letters its name ends with', () => {
  // As Codex 0.179.0 reads it for macOS, which compares bytes.
  const bytes = (s) => Buffer.from(s).toString('latin1');
  const reads = (pattern) => new RegExp(`^${bytes(pattern).replace(/\[!.*?\]|\*\*|\*|[.]/g, (m) => ({ '**': '.*', '*': '[^/]*', '.': '\\.' })[m] ?? m.replace('[!', '[^'))}$`, 's');
  for (const name of ['proj', 'Café', 'Cafe\u0301', 'éé', '日本 😀', 'é x']) {
    const at = reads(newGitPattern(`/w é/${name}`));
    assert.equal(at.test(bytes(`/w é/${name}/.git`)), false, name);
    assert.equal(at.test(bytes(`/w é/${name}/sub/.git`)), true, name);
  }
});

describe('Git folders in the project', () => {
  test('found in any letter case, as a folder, a file or a link; the project\'s own and what is in it left out', { skip: !posix }, async () => {
    const p = await project();
    await fsp.mkdir(p.at('a/b/.git'), { recursive: true });
    await p.put(p.at('c/.GIT'), 'gitdir: ../x\n');
    await fsp.mkdir(p.at('d'));
    await fsp.symlink('../a', p.at('d/.Git'));
    await fsp.mkdir(p.at('.git/modules/x/.git'), { recursive: true });
    await p.put(p.at('e/.gitignore'), '');
    await fsp.mkdir(p.at('e/.git-old'));
    await fsp.symlink('a', p.at('f'));   // git does not follow it either
    assert.deepEqual(rel(p, (await nestedGit(p.root)).map((x) => x.path)), ['a/b/.git', 'c/.GIT', 'd/.Git']);
  });

  test('a folder nobody may list is opened first, as git finds .git in it by name', { skip: !posix || process.getuid?.() === 0 }, async () => {
    const p = await project();
    await fsp.mkdir(p.at('shut/.git'), { recursive: true });
    await fsp.chmod(p.at('shut'), 0o100);
    assert.deepEqual(rel(p, (await nestedGit(p.root)).map((x) => x.path)), ['shut/.git']);
    assert.equal(fs.statSync(p.at('shut')).mode & 0o777, 0o100, 'and left as it was');
    await fsp.chmod(p.at('shut'), 0o700);
  });
});

describe('what becomes read-only', () => {
  test('Git folders that are there, where they lead, hooks folders, and settings files of the project', { skip: !posix }, async () => {
    const p = await project();
    await hostile(p, 'old');
    await fsp.rm(p.at('old/.git'), { recursive: true });
    execFileSync('git', ['init', '-q', '--separate-git-dir', p.at('store'), p.at('apart')]);
    await fsp.mkdir(p.at('tools'), { recursive: true });
    await p.put(p.at('tools/pre-commit'), '#!/bin/sh\n', 0o755);
    await fsp.mkdir(p.at('.husky/_'), { recursive: true });
    p.g('config', 'core.hooksPath', '.husky/_');
    await fsp.mkdir(p.at('.git/hooks'), { recursive: true });
    await fsp.symlink('../../tools/pre-commit', p.at('.git/hooks/pre-commit'));
    await p.put(p.at('team.inc'), '[include]\n\tpath = more/deep.inc\n');
    p.g('config', 'include.path', '../team.inc');
    p.g('config', 'includeIf.onbranch:never.path', '../not-there-yet.inc');
    const guard = await containRun({ root: p.root });
    assert.deepEqual(readOnly(p, guard), ['.husky', 'apart/.git', 'more/deep.inc', 'not-there-yet.inc', 'store', 'team.inc', 'tools/pre-commit']);
    await guard.after({ ran: false });
  });

  test('a file whose name cannot be given to the sandbox is a plain refusal', { skip: !posix }, async () => {
    const p = await project();
    p.g('config', 'include.path', '../[team].inc');
    const err = await settingsProblem(p.root);
    assert.equal(err.code, 'project-settings');
    assert.match(err.message, /\[team\]\.inc/);
  });
});

describe('the person\'s own repositories, made while ChatGPT worked', { skip: !posix }, () => {
  const during = async (p, act, killed = false) => {
    const guard = await containRun({ root: p.root });
    await guard.begin();
    await act();
    if (!killed) return guard.after({ ran: true });
    releaseFolder(p.root);
    return finishLeftover(p.root);
  };
  const withSubmodule = async () => {
    const p = await project();
    const dep = path.join(base, `dep-${n}`);
    execFileSync('git', ['init', '-q', dep]);
    execFileSync('git', ['-C', dep, 'commit', '-qm', 'd', '--allow-empty']);
    p.g('submodule', 'add', '-q', dep, 'dep');
    p.g('commit', '-qm', 'sub');
    return p;
  };
  const NONE = { note: null, own: null, left: null, ask: [] };

  for (const killed of [false, true]) {
    test(`a worktree and a submodule stay${killed ? ', also after a killed Conflab' : ''}`, async () => {
      const p = await withSubmodule();
      const other = path.join(base, `dep-${n}`);
      assert.deepEqual(await during(p, async () => {
        p.g('worktree', 'add', '-q', p.at('.claude/worktrees/task'), '-b', 'task');
        p.g('submodule', 'add', '-q', other, 'more');
      }, killed), NONE);
      assert.equal(fs.existsSync(p.at('.claude/worktrees/task/.git')), true);
      assert.equal(fs.existsSync(p.at('more/.git')), true);
      const guard = await containRun({ root: p.root });
      assert.ok(readOnly(p, guard).includes('.claude/worktrees/task/.git'), 'and ChatGPT may only read them from then on');
      await guard.after({ ran: false });
    });
  }

  test('a submodule brought up to date, and one with only a new time on its .git file, stay', async () => {
    const p = await withSubmodule();
    assert.deepEqual(await during(p, async () => {
      p.g('submodule', 'update', '--init', '-q');
      await fsp.utimes(p.at('dep/.git'), new Date(1), new Date(1));
      await fsp.writeFile(p.at('dep/.git'), await fsp.readFile(p.at('dep/.git')));
    }), NONE);
  });

  test('made up by ChatGPT, they do not: another place, a way round, a registration that is not one', async () => {
    const p = await withSubmodule();
    p.g('worktree', 'add', '-q', p.at('tree'), '-b', 'task');
    const text = await fsp.readFile(p.at('tree/.git'), 'utf8');
    const { note, left } = await during(p, async () => {
      await p.put(p.at('a/.git'), text);                                     // registered for another folder
      await p.put(p.at('b/.git'), 'gitdir: ../.git\n');                      // the project's own
      await p.put(p.at('c/.git'), 'gitdir: ../.git/modules\n');
      await fsp.symlink('../.git/modules/dep', p.at('c/link'));
      await fsp.mkdir(p.at('d'));
      await fsp.symlink('../.git/worktrees/tree', p.at('d/.git'));            // a link is no file
      await hostile(p, 'e');
      await fsp.rename(p.at('e/.git'), p.at('e/store'));
      await p.put(p.at('e/.git'), 'gitdir: store\n');
      await p.put(p.at('e/store/gitdir'), `${p.at('e/.git')}\n`);             // points back, but ChatGPT can write it
    });
    assert.equal(left, null);
    for (const name of ['a', 'b', 'c', 'd', 'e']) assert.match(note, new RegExp(`"${name}/\\.git"`));
    assert.equal(fs.existsSync(p.at('tree/.git')), true);
  });

  test('one that Git\'s settings lead back into the project holds, and says which setting', async () => {
    const p = await withSubmodule();
    const { left } = await during(p, async () => {
      p.g('submodule', 'add', '-q', path.join(base, `dep-${n}`), 'more');
      execFileSync('git', ['-C', p.at('more'), 'config', 'filter.f.clean', './clean']);
    });
    assert.match(left, /filter\.f\.clean/);
    assert.equal(fs.existsSync(p.at('more/.git')), true);
    execFileSync('git', ['-C', p.at('more'), 'config', '--unset', 'filter.f.clean']);
    assert.deepEqual(await finishLeftover(p.root), NONE);
  });
});

describe('settings that start a file of the project', () => {
  const refused = {
    'a clean filter in the project': ['filter.f.clean', 'scripts/clean.sh %f'],
    'with ./': ['filter.f.smudge', './clean'],
    'through an interpreter': ['filter.f.process', 'python3 -u scripts/clean.py'],
    'through an interpreter, a file that is not there yet': ['filter.f.clean', 'sh later'],
    'inside sh -c': ['filter.f.clean', "sh -c 'cat | scripts/clean.sh'"],
    'a module from the working folder': ['filter.f.clean', 'python3 -m tools.clean'],
    'a runner of project scripts': ['filter.f.clean', 'npx clean'],
    'the way to name the project from anywhere': ['filter.f.clean', '"$(git rev-parse --show-toplevel)"/scripts/clean.sh'],
    'after another command': ['filter.f.clean', 'cat && ./clean'],
    'with a variable before it': ['filter.f.clean', 'A=1 env B=2 ./clean'],
    'the file monitor': ['core.fsmonitor', '.git-tools/monitor'],
    'ssh with settings from the project': ['core.sshCommand', 'ssh -F ./ssh_config'],
    'a sign-in helper': ['credential.helper', '!./helper'],
    'a sign-in helper for one address': ['credential.https://example.invalid.helper', '!sh helper.sh'],
    'signing': ['gpg.program', './gpg'],
    'the other side of a push': ['remote.origin.receivepack', './pack'],
    'a remote in the project': ['remote.origin.pushurl', './remote.git'],
    'a remote that is a command': ['remote.origin.pushurl', 'ext::./serve %S'],
  };
  for (const [name, [key, value]] of Object.entries(refused)) {
    test(`refused: ${name}`, { skip: !posix }, async () => {
      const p = await project();
      p.g('config', key, value);
      const err = await settingsProblem(p.root);
      assert.equal(err?.code, 'project-settings', value);
      assert.ok(err.message.includes(`"${key}"`), err.message);
      await assert.rejects(containRun({ root: p.root }), { code: 'project-settings' });
    });
  }

  test('a filter is refused with the reason when it is not known to load nothing from the project', { skip: !posix }, async () => {
    const p = await project();
    await p.put(path.join(base, 'home', 'bin', 'strip.py'), '', 0o755);
    for (const [value, name] of [['prettier --stdin-filepath %f', 'prettier'], ['eslint --fix-dry-run --stdin', 'eslint'], ['tox -e clean', 'tox'], ['nix-shell --run clean-all', 'nix-shell'],
      ['jupyter nbconvert --clear-output --stdin', 'jupyter'], ['cat | /opt/tools/black -', 'black'], ['~/bin/strip.py', 'strip.py'], ["sh -c 'cat | prettier'", 'prettier'],
      ['LD_PRELOAD=x.so cat', 'LD_PRELOAD'], ['git annex smudge', 'git annex'],
      ["perl -pe 'require \"x.pl\"'", 'perl'], ["awk 'BEGIN{system(\"sh later\")}'", 'awk'], ['sed --file=clean.sed', 'sed'], ["sed 's/x/later/e'", 'sed'], ['jq -L mods .', 'jq'],
      ['openssl enc -config my.cnf', 'openssl'], ['gpg --homedir keys -d', 'gpg'], ['sort --compress-program later', 'sort']]) {
      p.g('config', 'filter.f.clean', value);
      const err = await settingsProblem(p.root);
      assert.equal(err?.code, 'project-settings', value);
      assert.ok(err.message.includes('"filter.f.clean"') && err.message.includes(`"${name}"`) && /use Claude/.test(err.message), `${value}: ${err.message}`);
    }
  });

  test('allowed: git-lfs, a few filters that are known to load nothing from the project, and what only looks like a file here', { skip: !posix }, async () => {
    const p = await project();
    await fsp.mkdir(p.at('clean'));
    await p.put(path.join(base, 'home', 'bin', 'strip.py'), '');
    for (const value of ['git-lfs clean -- %f', 'git lfs smudge -- %f', 'git-crypt clean', '"/usr/local/bin/git-crypt" smudge', "sed -e 's/a/b/'", 'openssl enc -aes-256-cbc -pass env:KEY',
      'nbstripout', 'jq --indent 1 .', "sh -c 'LC_ALL=C tr -d x | sort'", 'sed -f ~/clean.sed', 'gpg --homedir ~/keys -d', 'cat']) {
      p.g('config', 'filter.f.clean', value);
      assert.equal(await settingsProblem(p.root), null, value);
    }
    for (const [key, value] of [['core.fsmonitor', 'true'], ['credential.helper', 'osxkeychain'], ['core.sshCommand', 'ssh -i ~/.ssh/id'],
      ['credential.helper', '!f() { test "$1" = get && echo password=x; }; f']]) {
      p.g('config', key, value);
      assert.equal(await settingsProblem(p.root), null, value);
      p.g('config', '--unset-all', key);
    }
  });

  test('also in a file that is brought in only on some branch, and in a repository inside the project', { skip: !posix }, async () => {
    const p = await project();
    await p.put(path.join(base, 'home', 'other.inc'), '[filter "f"]\n\tclean = ./clean\n');
    p.g('config', 'includeIf.onbranch:later.path', '~/other.inc');
    assert.match((await settingsProblem(p.root)).message, /"filter\.f\.clean"/);
    p.g('config', '--unset', 'includeIf.onbranch:later.path');
    assert.equal(await settingsProblem(p.root), null);
    execFileSync('git', ['init', '-q', p.at('in')]);
    execFileSync('git', ['-C', p.at('in'), 'config', 'filter.f.clean', './clean']);
    assert.match((await settingsProblem(p.root)).message, /"filter\.f\.clean"/);
  });

  test('a program outside that is a link into the project', { skip: !posix }, async () => {
    const p = await project();
    await p.put(p.at('real'), '#!/bin/sh\n', 0o755);
    const link = path.join(base, `link-${n}`);
    await fsp.symlink(p.at('real'), link);
    p.g('config', 'filter.f.clean', `'${link}'`);
    assert.equal((await settingsProblem(p.root))?.code, 'project-settings');
  });

  test('git is asked once, and again only when a settings file changed', { skip: !posix }, async () => {
    const { gitStats } = await import('../src/git.mjs');
    const p = await project();
    await settingsProblem(p.root);
    const before = gitStats().started;
    assert.equal(await settingsProblem(p.root), null);
    assert.equal(gitStats().started, before);
    p.g('config', 'filter.f.clean', './clean');
    assert.equal((await settingsProblem(p.root))?.code, 'project-settings');
  });
});

describe('the look after a run', () => {
  test('a repository made during the run is moved out before git can enter it, and named', { skip: !posix }, async () => {
    const p = await project();
    const since = p.g('rev-parse', 'HEAD');
    const guard = await containRun({ root: p.root });
    await guard.begin();
    await hostile(p);
    // Conflab's own calls cannot come before the look.
    await assert.rejects(changedPaths(p.root), { code: 'folder-held' });
    assert.equal((await git(p.root, ['rev-parse', 'HEAD'])).stdout.trim(), since, 'what does not enter it still works');
    const { note } = await guard.after({ ran: true });
    assert.match(note, /"sub\/\.git"/);
    const folder = note.match(/"(conflab\/set-aside\/[^"]+)"/)[1];
    const kept = await fsp.readdir(p.at('.git', folder));
    assert.ok(kept.some((f) => fs.existsSync(p.at('.git', folder, f, 'mon'))), 'kept whole');
    assert.match(await fsp.readFile(p.at('.git', folder, 'where.txt'), 'utf8'), /sub\/\.git/);
    assert.equal(fs.existsSync(p.at('sub/s.txt')), true);
    const saved = await saveWork(p.root, 's1', { message: 'x', since, keep: [] });
    assert.deepEqual(saved.files.sort(), ['sub/.gitattributes', 'sub/s.txt']);
    await changedPaths(p.root);
    assert.deepEqual(p.ran(), []);
    assert.equal(await unfinished(p.root), false);
  });

  test('one that was there before stays; one put in its place does not', { skip: !posix }, async () => {
    const p = await project();
    await fsp.mkdir(p.at('kept/.git'), { recursive: true });
    await fsp.mkdir(p.at('swapped/.git'), { recursive: true });
    const guard = await containRun({ root: p.root });
    await guard.begin();
    await fsp.rename(p.at('swapped/.git'), p.at('swapped/was'));
    await fsp.mkdir(p.at('swapped/.git'));
    const { note } = await guard.after({ ran: true });
    assert.match(note, /"swapped\/\.git"/);
    assert.doesNotMatch(note, /kept/);
    assert.deepEqual([fs.existsSync(p.at('kept/.git')), fs.existsSync(p.at('swapped/.git'))], [true, false]);
  });

  test('locked against a move', { skip: process.platform !== 'darwin' }, async () => {
    const p = await project();
    const guard = await containRun({ root: p.root });
    await guard.begin();
    await fsp.mkdir(p.at('locked/.git'), { recursive: true });
    execFileSync('/usr/bin/chflags', ['uchg', p.at('locked/.git')]);
    await fsp.chmod(p.at('locked'), 0o500);
    const { note, left } = await guard.after({ ran: true });
    assert.equal(left ?? false, false);
    assert.match(note, /"locked\/\.git"/);
    assert.equal(fs.existsSync(p.at('locked/.git')), false);
  });

  // What a run did to the project at p. -> what the look after it says.
  const afterRun = async (p, act) => {
    const guard = await containRun({ root: p.root });
    await guard.begin();
    await act();
    return guard.after({ ran: true });
  };
  const nobody = process.getuid?.() !== 0;
  const mac = process.platform === 'darwin';
  const closings = {
    'mode 600': [posix, (d) => fs.chmodSync(d, 0o600)],
    'mode 000': [posix, (d) => fs.chmodSync(d, 0)],
    'mode 100': [posix, (d) => fs.chmodSync(d, 0o100)],
    'entering denied': [mac, (d) => execFileSync('/bin/chmod', ['+a', 'everyone deny search', d])],
    'listing denied': [mac, (d) => execFileSync('/bin/chmod', ['+a', 'everyone deny list', d])],
    'its data denied': [mac, (d) => execFileSync('/bin/chmod', ['+a', 'everyone deny readattr', d])],
    'everything denied, also reading who may what': [mac, (d) => execFileSync('/bin/chmod', ['+a', 'everyone deny readsecurity,writesecurity,readattr,search,list', d])],
    'mode 600 and locked': [mac, (d) => { fs.chmodSync(d, 0o600); execFileSync('/usr/bin/chflags', ['uchg', d]); }],
  };
  for (const [name, [there, close]] of Object.entries(closings)) {
    test(`closed by ChatGPT: ${name}. It is opened again and what is in it is found`, { skip: !there || !nobody }, async () => {
      const p = await project();
      await p.put(p.at('src/main.txt'), 'the work\n');
      p.g('add', '-A');
      p.g('commit', '-qm', 'src');
      const since = p.g('rev-parse', 'HEAD');
      const { note, left } = await afterRun(p, async () => {
        await hostile(p, 'src/sub');
        await hostile(p, 'out/er');
        close(p.at('src/sub'));
        close(p.at('src'));
        close(p.at('out/er/.git'));
        close(p.at('out'));
      });
      assert.equal(left, null);
      assert.match(note, /"src\/sub\/\.git"/);
      assert.match(note, /"out\/er\/\.git"/);
      assert.deepEqual(rel(p, (await nestedGit(p.root)).map((x) => x.path)), []);
      assert.equal(await fsp.readFile(p.at('src/main.txt'), 'utf8'), 'the work\n', 'where it was');
      const saved = await saveWork(p.root, 's1', { message: 'x', since, keep: [] });
      assert.deepEqual(saved.files.sort(), ['out/er/.gitattributes', 'out/er/s.txt', 'src/sub/.gitattributes', 'src/sub/s.txt']);
      assert.equal(p.g('ls-files', 'src/main.txt'), 'src/main.txt', 'no deletion is saved');
      assert.deepEqual(p.ran(), []);
    });
  }

  test('a closed link to somewhere else: what it leads to keeps its access list', { skip: !mac || !nobody }, async () => {
    const p = await project();
    const away = path.join(base, `away-${n}`);
    await fsp.mkdir(away);
    execFileSync('/bin/chmod', ['+a', 'everyone deny delete', away]);
    await afterRun(p, async () => {
      for (const name of ['link', '.gitattributes', 'x/.git']) {
        await fsp.mkdir(path.dirname(p.at(name)), { recursive: true });
        await fsp.symlink(away, p.at(name));
        execFileSync('/bin/chmod', ['-h', '+a', 'everyone deny readattr,read,readsecurity', p.at(name)]);
      }
    });
    assert.match(execFileSync('/bin/ls', ['-lde', away], { encoding: 'utf8' }), /deny delete/);
    execFileSync('/bin/chmod', ['-N', away]);
  });

  test('a folder with only files in it, closed by ChatGPT: its work is saved, and no deletion', { skip: !posix || !nobody }, async () => {
    for (const close of [(d) => fs.chmodSync(d, 0o600), ...(mac ? [(d) => execFileSync('/bin/chmod', ['+a', 'everyone deny search', d])] : [])]) {
      const p = await project();
      for (const f of ['one', 'two']) await p.put(p.at(`src/${f}.txt`), 'a\n');
      p.g('add', '-A');
      p.g('commit', '-qm', 'src');
      const since = p.g('rev-parse', 'HEAD');
      await afterRun(p, async () => {
        await fsp.writeFile(p.at('src/one.txt'), 'b\n');
        close(p.at('src'));
      });
      assert.deepEqual((await saveWork(p.root, 's1', { message: 'x', since, keep: [] })).files, ['src/one.txt']);
      assert.equal(p.g('show', 'HEAD:src/one.txt'), 'b');
      assert.equal(p.g('ls-files', 'src').split('\n').length, 2);
    }
  });

  test('a folder the person had closed stays closed after the look, and is looked into', { skip: !posix || !nobody }, async () => {
    const p = await project();
    await fsp.mkdir(p.at('shut'));
    await fsp.chmod(p.at('shut'), 0o100);
    const { note, left } = await afterRun(p, async () => {
      await fsp.chmod(p.at('shut'), 0o700);
      await hostile(p, 'shut/sub');
      await fsp.chmod(p.at('shut'), 0);
    });
    assert.deepEqual([left, /"shut\/sub\/\.git"/.test(note)], [null, true]);
    assert.equal(fs.statSync(p.at('shut')).mode & 0o777, 0o100);
    await fsp.chmod(p.at('shut'), 0o700);
  });

  test('what cannot be seen holds the project, stays where it is, and ends by itself', { skip: !posix }, async (t) => {
    const p = await project();
    await p.put(p.at('src/main.txt'), 'the work\n');
    p.g('add', '-A');
    p.g('commit', '-qm', 'src');
    const { readdir } = fsp;
    let broken = true;
    t.mock.method(fsp, 'readdir', async (dir, ...rest) => {
      if (broken && String(dir) === p.at('src')) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return readdir.call(fsp, dir, ...rest);
    });
    const before = await settingsProblem(p.root);
    assert.equal(before.code, 'project-settings');
    assert.match(before.message, /cannot look into "src"/);
    broken = false;
    const { left } = await afterRun(p, async () => { broken = true; });
    assert.match(left, /cannot look into "src".*Until then Conflab does not use Git/);
    await assert.rejects(changedPaths(p.root), { code: 'folder-held' });
    assert.equal(fs.existsSync(p.at('src/main.txt')), true);
    assert.match((await finishLeftover(p.root)).left, /"src"/);
    broken = false;
    assert.deepEqual(await finishLeftover(p.root), NOTHING);
    assert.deepEqual(await changedPaths(p.root), []);
  });

  test('an error that passes is tried again: too many open files, an interrupted call', { skip: !posix }, async (t) => {
    const p = await project();
    await fsp.mkdir(p.at('src'));
    const { readdir } = fsp;
    const errors = ['EMFILE', 'EINTR', 'EIO'];
    t.mock.method(fsp, 'readdir', async (dir, ...rest) => {
      const code = String(dir) === p.at('src') && errors.pop();
      if (code) throw Object.assign(new Error(code), { code });
      return readdir.call(fsp, dir, ...rest);
    });
    const { note, left } = await afterRun(p, () => hostile(p, 'src/sub'));
    assert.deepEqual([left, errors.length, /"src\/sub\/\.git"/.test(note)], [null, 0, true]);
  });

  test('folders deeper than a path can be long: no prompt before, held after, and nothing is moved', { skip: !posix }, async () => {
    const p = await project();
    // One step at a time: a shell may go by the whole path, which is too long.
    const deep = () => execFileSync('perl', ['-e', 'for (1..40) { my $d = "0" x 120; mkdir $d; chdir $d or die; } mkdir ".git" or die'], { cwd: p.root });
    const { left } = await afterRun(p, async () => deep());
    assert.match(left, /so many folders inside each other/);
    const name = (await fsp.readdir(p.root)).find((f) => /^0+$/.test(f));
    assert.ok(name, 'still there');
    execFileSync('/bin/rm', ['-rf', p.at(name)]);
    assert.deepEqual(await finishLeftover(p.root), NOTHING);
    deep();
    assert.match((await settingsProblem(p.root)).message, /so many folders inside each other/);
    execFileSync('/bin/rm', ['-rf', p.at(name)]);
  });

  test('a folder that changes its place during the look is found all the same', { skip: !posix }, async (t) => {
    const p = await project();
    for (const d of ['one', 'two']) await fsp.mkdir(p.at(d));
    const { readdir } = fsp;
    const listed = new Set();
    let moved = 0;
    let out;
    const guard = await containRun({ root: p.root });
    await guard.begin();
    await hostile(p, 'one/sub');
    await hostile(p, 'two/sub');
    t.mock.method(fsp, 'readdir', async (dir, ...rest) => {
      const name = path.relative(p.root, String(dir));
      const other = { one: 'two', two: 'one' }[name];
      // Its folder is about to be listed, the other one was: it goes over there.
      if (other && listed.has(other) && moved < 2) fs.renameSync(p.at(name, 'sub'), p.at(other, `sub${++moved}`));
      const all = await readdir.call(fsp, dir, ...rest);
      if (other) listed.add(name);
      return all;
    });
    out = await guard.after({ ran: true });
    t.mock.restoreAll();
    assert.ok(moved > 0);
    assert.equal(out.left, null);
    assert.deepEqual(await nestedGit(p.root), []);
    await changedPaths(p.root);
    assert.deepEqual(p.ran(), []);
  });

  test('folders that never stop changing hold; a single busy one does not', { skip: !posix }, async (t) => {
    const p = await project();
    for (const d of ['one', 'two']) await fsp.mkdir(p.at(d));
    const { readdir } = fsp;
    let busy = ['one'];
    let i = 0;
    t.mock.method(fsp, 'readdir', async (dir, ...rest) => {
      const all = await readdir.call(fsp, dir, ...rest);
      if (busy.includes(path.relative(p.root, String(dir)))) fs.writeFileSync(path.join(String(dir), `f${++i}`), '');
      return all;
    });
    assert.equal((await afterRun(p, async () => {})).left, null);
    const { left } = await afterRun(p, async () => { busy = ['one', 'two']; });
    assert.match(left, /keep changing/);
    busy = [];
    assert.deepEqual(await finishLeftover(p.root), NOTHING);
  });

  test('a disk that is attached over a folder since the run holds; one that was there is looked through', { skip: !posix }, async (t) => {
    const p = await project();
    await fsp.mkdir(p.at('disk'));
    const { lstat } = fsp;
    let on = false;
    t.mock.method(fsp, 'lstat', async (f, ...rest) => {
      const st = await lstat.call(fsp, f, ...rest);
      if (on && (String(f) === p.at('disk') || String(f).startsWith(p.at('disk/')))) st.dev += typeof st.dev === 'bigint' ? 1n : 1;
      return st;
    });
    const { left } = await afterRun(p, async () => { on = true; });
    assert.match(left, /disk is attached at "disk"/);
    on = false;
    assert.deepEqual(await finishLeftover(p.root), NOTHING);
    on = true;
    const { note } = await afterRun(p, () => hostile(p, 'disk/sub'));
    assert.match(note, /"disk\/sub\/\.git"/);
  });

  test('names that are no text: found in them too, and no prompt beside a repository in one', { skip: process.platform !== 'linux' }, async () => {
    const p = await project();
    const bad = Buffer.concat([Buffer.from(p.at('bad')), Buffer.from([0xff, 0xfe])]);
    const git1 = Buffer.concat([bad, Buffer.from('/.git')]);
    const { note, left } = await afterRun(p, async () => { fs.mkdirSync(git1, { recursive: true }); });
    assert.equal(left, null);
    assert.match(note, /Conflab moved "bad/);
    assert.equal(fs.existsSync(git1), false);
    fs.mkdirSync(git1);
    assert.match((await settingsProblem(p.root)).message, /characters in its name/);
  });

  test('a link to the project\'s own .git file in another folder is no exception', { skip: !posix }, async () => {
    const p = await project();
    const tree = path.join(base, `tree-${n}`);
    p.g('worktree', 'add', '-q', tree, '-b', 'other');
    const guard = await containRun({ root: tree });
    await guard.begin();
    fs.mkdirSync(path.join(tree, 'sub'));
    fs.linkSync(path.join(tree, '.git'), path.join(tree, 'sub', '.git'));
    const { note } = await guard.after({ ran: true });
    assert.match(note, /"sub\/\.git"/);
  });

  test('a .git file that was there, and leads to a repository only since the run, is moved', { skip: !posix }, async () => {
    const p = await project();
    await p.put(p.at('sub/.git'), 'gitdir: ../store\n');
    const { note } = await afterRun(p, async () => {
      await hostile(p, 'x');
      await fsp.rename(p.at('x/.git'), p.at('store'));
    });
    assert.match(note, /"sub\/\.git"/);
  });

  test('the note says how to bring a .git back, and that works', { skip: !posix }, async () => {
    const p = await project();
    const { note } = await afterRun(p, () => hostile(p));
    const [, folder, name, to] = /"(conflab\/set-aside\/[^"]+)", in the project's Git folder\. To bring it back, move "(\d+)" from there to "([^"]+)"\.$/.exec(note);
    await fsp.rename(p.at('.git', folder, name), p.at(to));
    assert.equal(fs.existsSync(p.at('sub/.git/HEAD')), true);
    await fsp.rm(p.at('sub'), { recursive: true });
    assert.match((await afterRun(p, async () => { await hostile(p, 'b'); await hostile(p, 'c'); })).note, /To bring one back, move it from there to its old place, which "where\.txt" there names\.$/);
  });

  test('one that cannot be moved keeps git away until it can', { skip: !posix }, async () => {
    const p = await project();
    const guard = await containRun({ root: p.root });
    await guard.begin();
    await hostile(p);
    await fsp.writeFile(p.at('.git/conflab/set-aside'), 'in the way');
    const { left } = await guard.after({ ran: true });
    assert.match(left, /sub\/\.git/);
    await assert.rejects(changedPaths(p.root), (e) => e.code === 'folder-held' && /sub\/\.git/.test(e.message));
    await assert.rejects(saveWork(p.root, 's1', { message: 'x' }), { code: 'folder-held' });
    await fsp.rm(p.at('.git/conflab/set-aside'));
    assert.match((await finishLeftover(p.root)).note, /sub\/\.git/);
    await changedPaths(p.root);
    assert.deepEqual(p.ran(), []);
  });

  const NOTHING = { note: null, own: null, left: null, ask: [] };
  // A Conflab killed in a run; what is new since then can be ChatGPT's or the person's.
  const killed = async (p) => {
    const guard = await containRun({ root: p.root });
    await guard.begin();
    releaseFolder(p.root);   // a new process knows nothing of it
  };
  test('after a Conflab that was killed, a new .git is not moved unasked: git stays out until the person has chosen', { skip: !posix }, async () => {
    const p = await project();
    await killed(p);
    execFileSync('git', ['clone', '-q', `${p.root}.git`, p.at('mine')], { stdio: 'ignore' });
    await hostile(p, 'theirs');
    assert.equal(await unfinished(p.root), true);
    const { left, ask, note } = await finishLeftover(p.root);
    assert.equal(note, null);
    assert.match(left, /"mine\/\.git", "theirs\/\.git"/);
    assert.deepEqual(ask.map((a) => [a.name, a.keep]), [['mine/.git', true], ['theirs/.git', false]]);
    assert.match(left, /"theirs\/\.git" holds settings that can start programs, or that Conflab does not know, so it can only be moved out/);
    await assert.rejects(changedPaths(p.root), { code: 'folder-held' });
    await assert.rejects(containRun({ root: p.root }), { code: 'folder-held' });
    assert.deepEqual((await finishLeftover(p.root)).ask, ask, 'asked again, never decided by itself');

    await answerLeftover(p.root, 'something else', false);
    assert.equal((await finishLeftover(p.root)).ask.length, 2);
    await answerLeftover(p.root, ask[0].id, true);
    releaseFolder(p.root);   // the answer outlives this process too
    assert.deepEqual((await finishLeftover(p.root)).ask, [ask[1]]);
    await answerLeftover(p.root, ask[1].id, false);
    const end = await finishLeftover(p.root);
    assert.deepEqual([end.left, end.ask], [null, []]);
    assert.match(end.note, /"theirs\/\.git"/);
    assert.deepEqual([fs.existsSync(p.at('mine/.git')), fs.existsSync(p.at('theirs/.git'))], [true, false]);
    assert.equal(heldFolder(p.root), null);
    assert.equal(await unfinished(p.root), false);
    assert.deepEqual(await finishLeftover(p.root), NOTHING);
    assert.deepEqual(p.ran(), []);
  });

  // Each makes "notes" with an ordinary repository, and then what is not ordinary in it.
  const config = (...a) => (p) => execFileSync('git', ['-C', p.at('notes'), 'config', ...a]);
  const notKept = {
    'a file monitor': (p) => config('core.fsmonitor', `echo ran >> '${path.join(base, `${path.basename(p.root)}-marks`, 'mon')}'`)(p),
    'an include': config('include.path', '../more'),
    'a setting in config.worktree': async (p) => { config('extensions.worktreeConfig', 'true')(p); await p.put(p.at('notes/.git/config.worktree'), '[core]\n\tfsmonitor = x\n'); },
    'an address that is a command': config('remote.x.url', 'ext::sh later'),
    'another place for its files': config('core.worktree', '..'),
    'a setting Conflab does not know': config('some.thing', '1'),
    'a hook': (p) => p.put(p.at('notes/.git/hooks/post-index-change'), '#!/bin/sh\n', 0o755),
    'hooks somewhere else': async (p) => { await fsp.rm(p.at('notes/.git/hooks'), { recursive: true, force: true }); await fsp.symlink('../../h', p.at('notes/.git/hooks')); },
    'settings somewhere else': async (p) => { await fsp.rename(p.at('notes/.git/config'), p.at('c')); await fsp.symlink('../../c', p.at('notes/.git/config')); },
    'settings in another folder': (p) => p.put(p.at('notes/.git/commondir'), '../../x\n'),
    'repositories inside it': (p) => p.put(p.at('notes/.git/modules/x/config'), '[core]\n\tfsmonitor = x\n'),
    'a link': async (p) => { await fsp.rename(p.at('notes/.git'), p.at('store')); await fsp.symlink('../store', p.at('notes/.git')); },
    'a file that leads to a plain folder': async (p) => { await fsp.rm(p.at('notes/.git'), { recursive: true }); await p.put(p.at('store/x'), ''); await p.put(p.at('notes/.git'), 'gitdir: ../store\n'); },
    'a file that leads to a repository with a file monitor': async (p) => { config('core.fsmonitor', 'x')(p); await fsp.rename(p.at('notes/.git'), p.at('store')); await p.put(p.at('notes/.git'), 'gitdir: ../store\n'); },
    'a file that can be read in two ways': async (p) => { await fsp.rename(p.at('notes/.git'), p.at('store')); await p.put(p.at('notes/.git'), 'gitdir: ../store\ngitdir: x\n'); },
  };
  for (const [name, make] of Object.entries(notKept)) {
    test(`"It is mine" is not offered, and does nothing, for ${name}`, { skip: !posix }, async () => {
      const p = await project();
      await killed(p);
      execFileSync('git', ['init', '-q', p.at('notes')]);
      await p.put(p.at('notes/n.txt'), 'n\n');
      await make(p);
      const { ask, left } = await finishLeftover(p.root);
      const mine = ask.find((a) => a.name === 'notes/.git');
      assert.equal(mine.keep, false);
      assert.match(left, /holds settings that can start programs.* You can put it back yourself later, but first let Conflab move it out/);
      await answerLeftover(p.root, mine.id, true);
      assert.equal((await finishLeftover(p.root)).ask.find((a) => a.id === mine.id)?.keep, false);
      await assert.rejects(changedPaths(p.root), { code: 'folder-held' });
      for (const { id } of ask) await answerLeftover(p.root, id, false);
      assert.equal((await finishLeftover(p.root)).left, null);
      await changedPaths(p.root);
      assert.equal(fs.lstatSync(p.at('notes/.git'), { throwIfNoEntry: false }), undefined);
      assert.deepEqual(p.ran(), []);
    });
  }

  test('ordinary repositories can be kept: cloned, with a remote and a branch, and one that a .git file leads to', { skip: !posix }, async () => {
    const p = await project();
    await killed(p);
    execFileSync('git', ['clone', '-q', `${p.root}.git`, p.at('clone')], { stdio: 'ignore' });
    for (const [k, v] of [['user.name', 'x'], ['core.autocrlf', 'input'], ['remote.My.Fork.url', 'git@example.invalid:x/y.git'], ['branch.main.rebase', 'true']]) execFileSync('git', ['-C', p.at('clone'), 'config', k, v]);
    execFileSync('git', ['init', '-q', '--separate-git-dir', path.join(base, `apart-${n}`), p.at('apart')]);
    const { ask, left } = await finishLeftover(p.root);
    assert.deepEqual(ask.map((a) => a.keep), [true, true], left);
    for (const { id } of ask) await answerLeftover(p.root, id, true);
    assert.deepEqual(await finishLeftover(p.root), NOTHING);
    assert.equal(fs.existsSync(p.at('clone/.git')) && fs.existsSync(p.at('apart/.git')), true);
  });

  test('settings that change between the question and the click, or before git goes in, are seen', { skip: !posix }, async () => {
    const p = await project();
    await killed(p);
    for (const d of ['notes', 'other']) execFileSync('git', ['init', '-q', p.at(d)]);
    const [mine, other] = (await finishLeftover(p.root)).ask;
    assert.deepEqual([mine.keep, other.keep], [true, true]);
    config('core.fsmonitor', 'x')(p);
    await answerLeftover(p.root, mine.id, true);
    assert.deepEqual((await finishLeftover(p.root)).ask, [{ ...mine, keep: false }, other]);
    config('--unset', 'core.fsmonitor')(p);
    await answerLeftover(p.root, mine.id, true);
    assert.deepEqual((await finishLeftover(p.root)).ask, [other]);
    config('core.fsmonitor', 'x')(p);
    await answerLeftover(p.root, other.id, true);
    assert.deepEqual((await finishLeftover(p.root)).ask, [{ ...mine, keep: false }]);
    assert.notEqual(heldFolder(p.root), null);
  });

  test('that question ends by itself when the .git is gone', { skip: !posix }, async () => {
    const p = await project();
    await killed(p);
    await hostile(p);
    assert.equal((await finishLeftover(p.root)).ask.length, 1);
    await fsp.rm(p.at('sub/.git'), { recursive: true });
    assert.deepEqual(await finishLeftover(p.root), NOTHING);
    await changedPaths(p.root);
  });

  test('the look takes well under two seconds with 100,000 files', { skip: !posix }, async (t) => {
    const p = await project();
    for (let i = 0; i < 1000; i++) {
      for (let j = 0; j < 10; j++) {
        const dir = p.at('node_modules', `pkg${i}`, `lib${j}`);
        fs.mkdirSync(dir, { recursive: true });
        for (let k = 0; k < 10; k++) fs.writeFileSync(path.join(dir, `${k}.js`), '');
      }
    }
    // The quickest of three: another program at work here can hold up one of them.
    let ms = Infinity;
    for (let i = 0; i < 3 && ms >= 2000; i++) {
      const at = performance.now();
      assert.deepEqual(await nestedGit(p.root), []);
      ms = Math.min(ms, Math.round(performance.now() - at));
    }
    t.diagnostic(`100,000 files in 11,000 folders: ${ms} ms`);
    assert.ok(ms < 2000, `${ms} ms`);
  });
});

describe('git as Conflab starts it', () => {
  test('with hooks off, a save and a push run none: from the folder, from the settings, from the project', { skip: !posix }, async () => {
    const p = await project();
    for (const hook of ['pre-commit', 'post-commit', 'pre-push', 'reference-transaction', 'post-index-change']) {
      await p.put(p.at('.husky', hook), p.script(`file-${hook}`), 0o755);
    }
    p.g('add', '-A');
    p.g('commit', '-qm', 'husky');
    p.g('push', '-q');
    p.g('config', 'core.hooksPath', '.husky');
    p.g('config', 'hook.mine.event', 'pre-commit');
    p.g('config', 'hook.mine.command', `sh -c 'echo ran > "${path.join(base, `${path.basename(p.root)}-marks`, 'config')}"'`);
    const since = p.g('rev-parse', 'HEAD');
    for (const f of p.ran()) await fsp.rm(path.join(`${p.root}-marks`, f));
    await settingsProblem(p.root);
    await p.put(p.at('b.txt'), 'b\n');
    const one = await withoutHooks(p.root, async () => {
      const save = await saveWork(p.root, 's1', { message: 'x', since, keep: [] });
      await pushCode(p.root, 's1', { codeCommit: since, expectedHead: save.sha });
      return save;
    });
    assert.deepEqual(p.ran(), []);
    await p.put(p.at('b.txt'), 'c\n');
    const two = await saveWork(p.root, 's1', { message: 'x', since: one.sha, keep: [] });
    await pushCode(p.root, 's1', { codeCommit: one.sha, expectedHead: two.sha });
    assert.ok(p.ran().includes('file-pre-commit') && p.ran().includes('file-pre-push'), 'as today otherwise');
  });

  test('never a program from the project, whatever PATH says', { skip: !posix }, async () => {
    const p = await project();
    await p.put(p.at('node_modules/.bin/git'), p.script('planted-git'), 0o755);
    guardProject(p.root);
    const before = process.env.PATH;
    const outside = path.join(base, 'home');
    const full = before.split(path.delimiter).filter((d) => path.isAbsolute(d));
    process.env.PATH = [p.at('node_modules/.bin'), './node_modules/.bin', '~/bin', '', outside, ...full].join(path.delimiter);
    try {
      assert.equal(programPath(process.env.PATH), [outside, ...full].join(path.delimiter));
      await changedPaths(p.root);
      assert.deepEqual(p.ran(), []);
    } finally {
      process.env.PATH = before;
    }
  });
});

test('a project that is opened through a link is held, and kept out of PATH, all the same', { skip: !posix }, async () => {
  const p = await project();
  await fsp.mkdir(p.at('bin'));
  const link = path.join(base, 'link-to-project');
  await fsp.symlink(p.root, link);
  const run = await containRun({ root: link });
  await run.begin();
  for (const dir of [link, p.root, path.join(link, 'bin')]) {
    await assert.rejects(git(dir, ['status']), (err) => err.code === 'folder-held', dir);
  }
  assert.equal(heldFolder(link), heldFolder(p.root));
  assert.ok(heldFolder(link));
  for (const dir of [p.at('bin'), path.join(link, 'bin')]) assert.equal(programPath(`/usr/bin${path.delimiter}${dir}`), '/usr/bin');
  await run.after({ ran: true });
  assert.equal(heldFolder(link), null);
  await git(link, ['status']);
});

test('macOS: a check of what is still running that did not work is not taken for "nothing is"', { skip: process.platform !== 'darwin' }, async () => {
  const of = { mark: 'x', open: '/etc/hosts', closed: '/etc/hosts' };
  assert.equal(await endLeftovers(of, []), true);
  assert.equal(await endLeftovers(of, [], { asker: '/usr/bin/false' }), null);
});

test('files with sign-ins: on Windows in AppData too, and never the folders that programs need', async () => {
  const w = path.join(base, 'person');
  const [roaming, local] = [path.join(w, 'AppData', 'Roaming'), path.join(w, 'AppData', 'Local')];
  const secret = [path.join(roaming, 'gcloud'), path.join(roaming, 'Microsoft', 'Credentials'), path.join(roaming, 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine'),
    path.join(local, 'Google', 'Chrome', 'User Data'), path.join(w, '.cargo', 'credentials.toml'), path.join(w, '.kube')];
  const needed = [path.join(roaming, 'npm'), path.join(local, 'Programs'), path.join(w, '.cargo'), path.join(w, '.m2')];
  for (const d of [...secret, ...needed]) await fsp.mkdir(d, { recursive: true });
  const env = { HOME: w, USERPROFILE: w, APPDATA: roaming, LOCALAPPDATA: local, PATH: path.join(roaming, 'npm') };
  const home = path.join(local, 'Conflab', 'chatgpt');
  const rules = privateFiles({ home, env, platform: 'win32' });
  for (const p of [...secret, home, path.join(w, '.claude.json')]) assert.equal(rules[p], 'deny', p);
  for (const p of [...needed, roaming, local, w]) assert.notEqual(rules[p], 'deny', p);
  assert.equal(privateFiles({ home, env, platform: 'linux' })[secret[0]], undefined);
});

test('files with sign-ins: a program folder inside a closed one can be used, what is next to it not; never in ~/.ssh', async () => {
  const w = path.join(base, 'person2');
  const bin = path.join(w, '.docker', 'bin');
  const bad = path.join(w, '.ssh', 'bin');
  for (const d of [bin, bad]) await fsp.mkdir(d, { recursive: true });
  const rules = privateFiles({ home: path.join(w, 'x'), env: { HOME: w, PATH: [bin, bad, '.'].join(path.delimiter) }, platform: 'linux' });
  assert.deepEqual([rules[path.join(w, '.docker')], rules[bin], rules[path.join(w, '.ssh')], rules[bad]], ['deny', 'read', 'deny', undefined]);
});

describe('Git LFS', () => {
  const LFS = '*.psd filter=lfs diff=lfs merge=lfs -text\n';
  test('a line for it is also seen in a folder that is closed, in a file nobody may read, and below a name that is no text', { skip: !posix || process.getuid?.() === 0 }, async () => {
    const p = await project();
    await p.put(p.at('shut/.gitattributes'), LFS, 0o200);
    await fsp.chmod(p.at('shut/.gitattributes'), 0o200);
    await fsp.chmod(p.at('shut'), 0o100);
    assert.equal(await usesLfs(p.root), true);
    assert.equal(fs.statSync(p.at('shut')).mode & 0o777, 0o100);
    await fsp.chmod(p.at('shut'), 0o700);
    await fsp.rm(p.at('shut'), { recursive: true });
    if (process.platform !== 'linux') return;
    const dir = Buffer.concat([Buffer.from(p.at('bad')), Buffer.from([0xff])]);
    fs.mkdirSync(dir);
    fs.writeFileSync(Buffer.concat([dir, Buffer.from('/.gitattributes')]), LFS);
    assert.equal(await usesLfs(p.root), true);
  });
  const said = async (p) => (await settingsProblem(p.root))?.message ?? null;

  test('a project that uses it gets no prompt, in plain words, wherever the line is', async () => {
    for (const [where, text] of [
      ['.gitattributes', LFS], ['art/big/.gitattributes', `# art\r\n*.png text\r\n${LFS.replace('\n', '\r\n')}`], ['.git/info/attributes', LFS],
      ['.gitattributes', '\ufeff*.psd\tfilter=lfs'], ['.gitattributes', '[attr]big filter=lfs -text\n*.psd big\n'],
    ]) {
      const p = await project();
      await p.put(p.at(...where.split('/')), text);
      assert.equal(await said(p), 'This project keeps large files with Git LFS. Conflab can only do that with Claude for now. Choose Claude under "Your AI".', where);
      await assert.rejects(containRun({ root: p.root }), (err) => err.code === 'project-settings' && /Git LFS/.test(err.message));
    }
  });

  test('having it installed is not using it, and neither are other lines', async () => {
    const p = await project();
    for (const [k, v] of [['clean', 'git-lfs clean -- %f'], ['smudge', 'git-lfs smudge -- %f'], ['process', 'git-lfs filter-process'], ['required', 'true']]) p.g('config', `filter.lfs.${k}`, v);
    await p.put(p.at('.gitattributes'), `# ${LFS}*.txt text\n*.a filter=lfsx\n*.b -filter\nfilter=lfs text\n`);
    await p.put(p.at('notes.txt'), LFS);
    assert.equal(await said(p), null);
  });

  test('a line in a package under node_modules does not count; one beside it does', async () => {
    const p = await project();
    await p.put(p.at('node_modules', 'pack', '.gitattributes'), LFS);
    await p.put(p.at('web', 'node_modules', '@a', 'pack', 'art', '.gitattributes'), LFS);
    assert.equal(await said(p), null);
    assert.equal(await usesLfs(p.root), false);
    await (await containRun({ root: p.root })).after({ ran: false });
    await p.put(p.at('web', 'node_modules_old', '.gitattributes'), LFS);
    assert.match(await said(p), /Git LFS/);
    assert.equal(await usesLfs(p.root), true);
  });

  test('a project without a line is asked with no git process more than before', async () => {
    const p = await project();
    await settingsProblem(p.root);
    const { started } = gitStats();
    await settingsProblem(p.root);
    assert.equal(gitStats().started, started);
  });
});
