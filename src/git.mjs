import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { killTree } from './tool-run.mjs';

export class GitError extends Error {
  constructor(args, code, stdout, stderr) {
    super(`git ${args.join(' ')} failed (${code}): ${stderr.trim()}`);
    this.name = 'GitError';
    this.args = args;
    this.code = code;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

// How many git processes this process has started, and how many of them talk to a remote (fetch,
// push, ls-remote): numbers only, read with gitStats(). A prompt's cost is counted with them.
const stats = { started: 0, network: 0 };
const NETWORK = new Set(['fetch', 'push', 'ls-remote']);

// The git command in `args`: the first word that is not an option, `-c <name=value>` skipped.
function command(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c') { i++; continue; }
    if (!String(args[i]).startsWith('-')) return args[i];
  }
  return null;
}

export function gitStats() {
  return { ...stats };
}

// --- a project ChatGPT works in ----------------------------------------------
//
// ChatGPT's commands run in a sandbox; git, started by Conflab, does not. So git must never start what
// ChatGPT can write (contain.mjs has the whole picture). Three things here:
// - while a prompt of ChatGPT runs, and until what it left was looked through, no git command that goes
//   into the project's files is started (holdFolder);
// - what Conflab does by itself with ChatGPT's work runs no hooks (runWithoutHooks);
// - git, and what it starts then, is never looked for in the project (programPath).

// The real place of p, also when its last parts are not there (yet).
export function realPlace(p) {
  const abs = path.resolve(p);
  try { return fs.realpathSync.native(abs); } catch {
    const up = path.dirname(abs);
    return up === abs ? abs : path.join(realPlace(up), path.basename(abs));
  }
}

// All by real places: a project can be opened through a link.
const guarded = new Set();
// PATH entries inside this project do not count from now on.
export function guardProject(root) {
  guarded.add(realPlace(root));
}

export const isIn = (dir, p) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const unquoted = (d) => (process.platform === 'win32' ? d.replace(/^"(.*)"$/, '$1') : d);

// A PATH without the entries a project can fill: relative ones ("", ".", "./node_modules/.bin"), which
// mean the folder a program is started in, and folders inside a guarded project.
export function programPath(value) {
  return String(value ?? '').split(path.delimiter)
    .filter((d) => path.isAbsolute(unquoted(d))
      && ![...guarded].some((root) => isIn(root, path.resolve(unquoted(d))) || isIn(root, realPlace(unquoted(d)))))
    .join(path.delimiter);
}

const pathName = (env) => (process.platform === 'win32' && Object.keys(env).find((k) => k.toUpperCase() === 'PATH')) || 'PATH';

// The git program by its whole path: Windows looks in the folder a program is started in, the project,
// before PATH. Not found: a path where nothing is, so that starting it fails as a missing git does.
const programs = new Map();
function gitProgram(value) {
  const dirs = programPath(value);
  if (programs.has(dirs)) return programs.get(dirs);
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const d of dirs.split(path.delimiter).filter(Boolean)) {
    const file = path.join(unquoted(d), name);
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
    } catch { continue; }
    programs.set(dirs, file);
    return file;
  }
  return path.join(path.dirname(process.execPath), 'git-was-not-found', name);
}

// root -> { hooks, why }: the projects ChatGPT is at work in. hooks: Conflab's empty hooks folder.
const holds = new Map();
const STILL_WORKING = 'ChatGPT is still working in this folder. Wait until it is done.';
export function holdFolder(root, hooks, why = STILL_WORKING) {
  holds.set(realPlace(root), { hooks, why });
}
export function releaseFolder(root) {
  holds.delete(realPlace(root));
}
// -> why git may not go into the project's files now, or null.
export function heldFolder(root) {
  return holds.get(realPlace(root))?.why ?? null;
}
// The hold on the project `cwd` is in. Conflab's own folders in the git folder are no project files.
function holdOn(cwd) {
  if (!holds.size) return null;
  const at = realPlace(cwd);
  for (const [root, hold] of holds) if (isIn(root, at) && !isIn(path.join(root, '.git'), at)) return hold;
  return null;
}

// The commands that never look at the project's files; any other is refused during a hold.
const AWAY = new Set(['rev-parse', 'config', 'cat-file', 'for-each-ref', 'update-ref', 'ls-remote', 'fetch', 'push', 'merge-base',
  'log', 'show', 'symbolic-ref', 'ls-tree', 'remote', 'branch', 'hash-object', 'commit-tree', 'mktree', 'worktree', 'rev-list']);
function staysAway(args) {
  const name = command(args);
  // A diff of two commits reads no files either (the page's view of a change).
  if (name === 'diff') return args.filter(isSha).length === 2;
  return name === null || AWAY.has(name);
}

// Hooks that git's settings name (hook.<name>.command, git 2.54). An empty hooks folder does not switch
// them off, so each one is, by its name.
const hookNames = new Set();
export function noteHooks(names) {
  for (const n of names) hookNames.add(n);
}
// As environment variables: a name may hold a "=", which -c cannot say.
export function hooksOffEnv(env = process.env) {
  if (!hookNames.size) return {};
  const first = Number.parseInt(env.GIT_CONFIG_COUNT, 10) || 0;
  const out = { GIT_CONFIG_COUNT: String(first + hookNames.size) };
  [...hookNames].forEach((name, i) => {
    out[`GIT_CONFIG_KEY_${first + i}`] = `hook.${name}.enabled`;
    out[`GIT_CONFIG_VALUE_${first + i}`] = 'false';
  });
  return out;
}

const quiet = new AsyncLocalStorage();
// Runs fn: no git command it starts, however deep, runs a hook, or goes into submodules on a fetch or a
// push. hooks: Conflab's empty hooks folder.
export function runWithoutHooks(hooks, fn) {
  return quiet.run({ hooks }, fn);
}

// Git for Windows leaves paths of more than 260 characters alone unless it is told otherwise, and then brings in
// nothing of a change that has one. Said for Conflab's own commands here; for the person's own git see names.mjs
// (takeLongPaths).
export const longPaths = (platform = process.platform) => (platform === 'win32' ? ['-c', 'core.longpaths=true'] : []);

// The projects whose names of files Git reads as they are on the disk (names.mjs: accents). Said for Conflab's own
// commands only, too.
const asStored = new Set();
export function readNamesAsStored(root, on) {
  if (on) asStored.add(root);
  else asStored.delete(root);
}

// Ends git with what it started. On Windows a kill ends one program only: the helper that talks to the server,
// or a hook, would go on, so a push could still land, and the folder they work in could not be removed.
const endGit = (child, env) => { if (process.platform === 'win32') killTree(child, 'SIGTERM', env); else child.kill(); };

// maxBytes (D11): once stdout passes it, git is stopped and only the first maxBytes bytes are
// kept; the call then resolves with truncated: true whatever the exit code, and callers cut at
// their last complete line or record. Without it, nothing changes.
// raw: stdout is the Buffer git wrote, never decoded (file contents and patches, which need not be
// UTF-8). `input` may be a Buffer either way.
export function git(cwd, args, { input, env, allowFail = false, timeoutMs = 60000, maxBytes, raw = false, signal } = {}) {
  return new Promise((resolve, reject) => {
    const hold = holdOn(cwd);
    if (hold && !staysAway(args)) throw new ConflabError('folder-held', hold.why);
    // LC_ALL/LANGUAGE keep git's messages in English, so the stderr checks below
    // work on any machine. A caller's env still wins.
    const all = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', LANGUAGE: '', ...env };
    const PATH = pathName(all);
    const program = gitProgram(all[PATH]);
    const off = hold ?? quiet.getStore();
    if (off) {
      args = ['-c', `core.hooksPath=${off.hooks}`, '-c', 'fetch.recurseSubmodules=false', '-c', 'push.recurseSubmodules=no', ...args];
      Object.assign(all, hooksOffEnv(all), { [PATH]: programPath(all[PATH]) });
    }
    stats.started += 1;
    if (NETWORK.has(command(args))) stats.network += 1;
    // signal: ends git, and the call fails.
    const child = spawn(program, [...longPaths(), ...(asStored.has(cwd) ? ['-c', 'core.precomposeunicode=false'] : []), ...args], { cwd, shell: false, windowsHide: true, signal, env: all });
    const out = [];
    const err = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const bytes = Buffer.concat(out);
      const stdout = raw ? bytes : bytes.toString('utf8');
      let stderr = Buffer.concat(err).toString('utf8');
      if (timedOut) stderr += `\ntimed out after ${timeoutMs} ms`;
      code = code ?? -1;
      if (code !== 0 && !allowFail && !truncated) {
        const e = new GitError(args, code, stdout, stderr);
        e.timedOut = timedOut;
        reject(e);
      } else resolve({ code, stdout, stderr, timedOut, truncated });
    };
    const giveUp = (code) => {
      child.stdout.destroy();
      child.stderr.destroy();
      finish(code);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      // git may already be gone, its pipes still held open by something it started.
      if (child.exitCode !== null || child.signalCode !== null) giveUp(child.exitCode);
      else endGit(child, all);
    }, timeoutMs);
    child.stdout.on('data', (b) => {
      if (truncated) return;
      if (maxBytes != null && size + b.length > maxBytes) {
        out.push(b.subarray(0, maxBytes - size));
        size = maxBytes;
        truncated = true;
        endGit(child, all);
        return;
      }
      out.push(b);
      size += b.length;
    });
    child.stderr.on('data', (b) => err.push(b));
    child.on('error', (e) => {
      programs.clear();   // it may have moved (an update of git)
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Something git started may hold them open after it was ended by `signal`.
      child.stdout?.destroy();
      child.stderr?.destroy();
      reject(e);
    });
    // 'close' waits for the pipes, and a hook or alias that git started can keep them
    // open after git itself is gone. Once we have killed git, its exit is enough.
    child.on('exit', (code) => { if (timedOut || truncated) giveUp(code); });
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {}); // git may exit before reading all input
    child.stdin.end(input ?? '');
  });
}

// [major, minor, patch] from what `git --version` prints ("git version 2.39.3 (Apple Git-146)",
// "git version 2.45.1.windows.1"); null when it cannot be read.
export function parseGitVersion(text) {
  const m = /^\s*git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(typeof text === 'string' ? text : '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

async function line(cwd, args) {
  return (await git(cwd, args)).stdout.trim();
}

export async function repoRoot(cwd) {
  const failure = (code, message) => new ConflabError(code, message, { cwd });
  const denied = () => failure('git-permission', 'Git could not open this folder or its settings. Check that your user account may read and change this folder.');
  let r;
  try {
    r = await git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      const folder = await stat(cwd).catch(() => null);
      if (!folder?.isDirectory()) throw failure('folder-missing', 'The project folder is unavailable. Check its location.');
      throw failure('git-missing', 'Git was not found on this computer. Install Git from git-scm.com, then start Conflab again.');
    }
    if (['EPERM', 'EACCES'].includes(err.code)) throw denied();
    throw failure('git-start', 'Could not start Git. Install Git again from git-scm.com, then start Conflab again.');
  }
  if (r.code === 0) return r.stdout.trim();
  // Git diagnostics may contain credentials, paths or configuration values.
  // Classify them here and only pass fixed messages to the UI.
  if (r.timedOut) throw failure('git-timeout', 'Git timed out while checking the project folder. Try again.');
  if (/permission denied|operation not permitted|dubious ownership|access is denied/i.test(r.stderr)) throw denied();
  if (/^fatal: not a git repository\b/im.test(r.stderr)) {
    throw failure('not-a-repo', 'This folder is not inside a git repository.');
  }
  if (/config|bad (boolean|numeric) value|invalid key/i.test(r.stderr)) {
    throw failure('git-config', 'Git could not read its settings. Run "git config --list --show-origin" in this folder: it lists each setting with the file it comes from, and names the file Git cannot read.');
  }
  if (/must be run in a work tree/i.test(r.stderr)) throw failure('git-worktree', 'This is Git\'s own storage folder, not a project folder with files in it. Open the project\'s folder instead.');
  throw failure('git-check', 'Git could not check this folder. Run "git status" in it to see what Git reports.');
}

export async function gitDir(cwd) {
  return line(cwd, ['rev-parse', '--absolute-git-dir']);
}

export async function headSha(cwd) {
  return line(cwd, ['rev-parse', 'HEAD']);
}

export async function currentBranch(cwd) {
  const r = await git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function isClean(cwd) {
  return (await git(cwd, ['status', '--porcelain'])).stdout.trim() === '';
}

export async function remoteSha(cwd, branch) {
  const out = await line(cwd, ['ls-remote', 'origin', `refs/heads/${branch}`]);
  return out ? out.split(/\s+/)[0] : null;
}

export async function originUrl(cwd) {
  const r = await git(cwd, ['remote', 'get-url', 'origin'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

export function isRejectedPush(err) {
  return /\[rejected\]|non-fast-forward|fetch first|stale info/.test(err?.stderr ?? '');
}

// Two pushes landing on the server at the same moment: the loser may see a ref lock
// failure instead of a plain non-fast-forward. This can be retried as a normal push.
export function isRefLockRace(err) {
  // Newer git reports a server-side lock failure as `remote: error: cannot lock ref ...`
  // followed by `[remote rejected] ... (reference already exists)`.
  const stderr = err?.stderr ?? '';
  return /\[remote rejected\]/.test(stderr) && /cannot lock ref|failed to update ref|incorrect old value/.test(stderr);
}

// The server answered but refused the credentials (HTTP 401/403, ssh key refused,
// or no credentials available without a prompt).
export function isAuthError(err) {
  return /The requested URL returned error: 40[13]|Authentication failed|Permission denied|could not read (Username|Password)/i
    .test(err?.stderr ?? '');
}

export function isOfflineError(err) {
  if (err?.timedOut) return true;
  if (isAuthError(err)) return false;
  return /Could not resolve host|unable to access|Could not read from remote|Connection (refused|timed out|reset)|does not appear to be a git repository/i
    .test(err?.stderr ?? '');
}

// A commit id as git prints it (SHA-1 or SHA-256). Only such ids are ever passed to git as
// revisions by the Project screen and the project colours (spec G5).
export function isSha(s) {
  return typeof s === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(s);
}

// Which of `shas` are commits on this computer: one `cat-file --batch-check`, the ids on stdin
// (no command-line length limit, which on Windows is about 32,000 characters). A partial clone
// never downloads anything for it (GIT_NO_LAZY_FETCH; older git ignores it).
export async function knownCommits(cwd, shas, { maxBytes = 1024 * 1024, timeoutMs = 60000 } = {}) {
  const want = [...new Set(shas)].filter(isSha);
  const found = new Set();
  if (!want.length) return found;
  const r = await git(cwd, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    input: `${want.join('\n')}\n`, env: { GIT_NO_LAZY_FETCH: '1' }, allowFail: true, maxBytes, timeoutMs,
  });
  for (const line of r.stdout.split(/\r?\n/)) {
    const [sha, type] = line.split(' ');
    if (type === 'commit' && isSha(sha)) found.add(sha);
  }
  return found;
}
