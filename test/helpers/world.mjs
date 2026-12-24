// A bare "remote" plus one clone per person, all in a temp folder whose path
// has spaces and a non-ASCII character. The developer's own git config is
// replaced by a file of ours so hooks, signing and aliases never affect tests.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from '../../src/git.mjs';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-gitconfig-'));
const globalConfig = path.join(configDir, 'gitconfig');
// Git's own tidying up: every commit, fetch and push would start one or two more programs that find nothing to do.
fs.writeFileSync(globalConfig, '[maintenance]\n\tauto = false\n[receive]\n\tautogc = false\n');
process.env.GIT_CONFIG_GLOBAL = globalConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_TERMINAL_PROMPT = '0';

// A test that reads a partial clone relies on GIT_NO_LAZY_FETCH, which git before 2.44 ignores:
// there the read fetches the missing content and the test fails falsely. -> node:test's `skip`.
const [gitMajor, gitMinor] = (/(\d+)\.(\d+)/.exec(execFileSync('git', ['--version'], { encoding: 'utf8' })) ?? []).slice(1).map(Number);
export const skipWithoutNoLazyFetch = gitMajor > 2 || (gitMajor === 2 && gitMinor >= 44)
  ? false : 'needs git 2.44 or newer: older git ignores GIT_NO_LAZY_FETCH';

// How git says that such content is not here. From 2.56 on it is a fatal error, before then only an `error:`
// line, with exit code 0 when another file could be read.
export const NOT_HERE = /unable to read|could not fetch \S+ from promisor remote/;

const PREFIX = 'conflab test é ';

async function configure(dir, name) {
  await git(dir, ['config', 'user.name', name]);
  await git(dir, ['config', 'user.email', `${name.toLowerCase()}@example.test`]);
  await git(dir, ['config', 'commit.gpgsign', 'false']);
}

// The first world of a test file is made with git, in a folder of its own (`model`) that no test is given;
// every world is a copy of it. That is some 35 programs less for each. Kept: the seed commit is the same.
let model;
const cloned = new Map();
async function makeModel() {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), PREFIX));
  process.on('exit', () => fs.rmSync(base, { recursive: true, force: true }));
  const remote = path.join(base, 'remote.git');
  await git(base, ['init', '--bare', '-b', 'main', remote]);

  const seed = path.join(base, 'seed');
  await git(base, ['clone', remote, seed]);
  await configure(seed, 'Seed');
  await git(seed, ['checkout', '-b', 'main']);
  await fsp.writeFile(path.join(seed, 'README.md'), '# test project\n');
  await git(seed, ['add', 'README.md']);
  await git(seed, ['commit', '-m', 'seed']);
  await git(seed, ['push', 'origin', 'main']);
  return { base, remote };
}
async function cloneInModel({ base, remote }, name) {
  const dir = path.join(base, name);
  await git(base, ['clone', remote, dir]);
  await configure(dir, name);
}

// The places a clone notes the folder it was cloned from.
const NAMES_REMOTE = ['config', 'logs/HEAD', 'logs/refs/heads/main', 'logs/refs/remotes/origin/HEAD'];
async function copy(from, base, name) {
  const dir = path.join(base, name);
  await fsp.cp(path.join(from, name), dir, { recursive: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE });
  if (name === 'remote.git') return dir;
  for (const file of NAMES_REMOTE.map((f) => path.join(dir, '.git', f))) {
    const text = await fsp.readFile(file, 'utf8').catch(() => null);
    if (text?.includes(path.basename(from))) await fsp.writeFile(file, text.replaceAll(path.basename(from), path.basename(base)));
  }
  // The index knows files by their inode too: as after a clone, it matches the ones in this copy.
  await git(dir, ['update-index', '-q', '--refresh']);
  return dir;
}

export async function makeWorld(names = ['Karl', 'Tobias']) {
  const from = await (model ??= makeModel());
  for (const name of names) {
    if (!cloned.has(name)) cloned.set(name, cloneInModel(from, name));
    await cloned.get(name);
  }
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), PREFIX));
  const [remote, , ...clones] = await Promise.all(['remote.git', 'seed', ...names].map((name) => copy(from.base, base, name)));

  return {
    base,
    remote,
    clones,
    cleanup: () => fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  };
}
