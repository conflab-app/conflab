// What a person needs before Conflab can work: Git, and Claude Code or ChatGPT, signed in, on this
// computer (checkComputer, for the welcome window and `conflab --check`), and the right to
// write to a project (checkWriteAccess). It only looks: nothing is installed or changed, and
// of the sign-in only whether there is one is kept.
import { spawn } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { findClaude, signInStatus, signInCommand, hasEnvKey, taskkillPath } from './claude.mjs';
import { SIGN_IN_FILE } from './chatgpt-login.mjs';
import { findCodex } from './codex.mjs';
import { git, gitDir, parseGitVersion } from './git.mjs';

// The most one line may take. What a line starts is ended a little earlier, so that it never
// outlives the answer.
export const LINE_MS = 15000;
const END_EARLY_MS = 250;

// The oldest Git that Conflab is made for, as the README says.
export const GIT_NEEDED = [2, 29];
const GIT_URL = 'https://git-scm.com/downloads';
const CLAUDE_URL = 'https://code.claude.com/docs/en/setup'; // as in claude.mjs
const SIGN_IN_COMMAND = 'claude auth login'; // code.claude.com/docs/en/cli-reference
const CHATGPT_URL = 'https://chatgpt.com/download';
const APPLE_GIT = '/usr/bin/git';

const ready = (id, text) => ({ id, ok: true, text, fix: null });
const problem = (id, text, fix) => ({ id, ok: false, text, fix });
// The AI of the two that is not ready while the other is, or that nobody has set up.
const optional = (id, text) => ({ id, ok: null, text: `${text} (optional)`, fix: null });

// ChatGPT while it is not ready: an extra where Claude Code is, else the other way to start. Claude is
// what is chosen in a project until the person chooses, so how they do is said here.
const chatgptMissing = (what, claudeReady) => {
  if (what === 'unknown') return optional('chatgpt', 'ChatGPT could not be looked for');
  const app = what === 'app';
  if (claudeReady) return optional('chatgpt', app ? 'The ChatGPT app is not installed' : 'ChatGPT is not signed in');
  return {
    id: 'chatgpt', ok: null, fix: app ? { url: CHATGPT_URL } : null,
    text: `Or use ChatGPT: ${app ? 'get the ChatGPT app, then open your project and choose ChatGPT' : 'open your project and choose it'} under "Your AI"`,
  };
};

// 'none' (no such file), 'file' (a file that cannot be run) or 'exe', as findClaude asks it.
const defaultProbe = (platform) => async (p) => {
  try { if (!(await fsp.stat(p)).isFile()) return 'none'; } catch { return 'none'; }
  if (platform === 'win32') return 'exe';
  try { await fsp.access(p, fs.constants.X_OK); return 'exe'; } catch { return 'file'; }
};

// Ends a program and everything it started. On POSIX the programs here lead a process group.
function endTree(child, env) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const kill = spawn(taskkillPath(env), ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    kill.on('error', () => child.kill());
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
}

// Runs a program to its end, for at most timeoutMs. Never rejects.
// -> { code (null when it did not end by itself), stdout, missing (no such program), timedOut }
function runProgram(file, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'ignore'],
    });
    let stdout = '';
    const end = (more) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, missing: false, timedOut: false, ...more });
    };
    const timer = setTimeout(() => {
      endTree(child, env);
      child.stdout.destroy();
      end({ timedOut: true });
    }, timeoutMs);
    child.stdout.on('data', (b) => { stdout += b; });
    child.on('error', (err) => end({ missing: err.code === 'ENOENT' }));
    child.on('close', (code) => end({ code }));
  });
}

async function gitLine({ env, platform, probe, run, left }) {
  const dead = 'Git is installed but does not start';
  // Every Mac has /usr/bin/git, but without Apple's developer tools running it only opens an
  // install window. So it is run only once those tools are known to be there.
  if (platform === 'darwin') {
    let first = null;
    for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) {
      const file = path.posix.resolve(dir, 'git');
      if (await probe(file) === 'exe') { first = file; break; }
    }
    if (first === APPLE_GIT) {
      const install = { command: 'xcode-select --install' };
      const r = await run('/usr/bin/xcode-select', ['-p'], { env, timeoutMs: left() });
      if (r.timedOut) return problem('git', dead, install);
      const tools = r.code === 0 ? r.stdout.trim() : '';
      // The folder may still be set when the tools have gone, as after a macOS upgrade.
      if (!tools || await probe(path.posix.join(tools, 'usr', 'bin', 'git')) !== 'exe') {
        return problem('git', 'Git is not installed', install);
      }
    }
  }
  const r = await run('git', ['--version'], { env, timeoutMs: left() });
  if (r.code === 0) {
    const found = parseGitVersion(r.stdout);   // null, not readable: taken as it is
    const old = found && (found[0] - GIT_NEEDED[0] || found[1] - GIT_NEEDED[1]) < 0;
    return old ? problem('git', `Git ${found.join('.')} is too old: Conflab needs ${GIT_NEEDED.join('.')} or later`, { url: GIT_URL })
      : ready('git', 'Git is ready');
  }
  return problem('git', r.missing ? 'Git is not installed' : dead, { url: GIT_URL });
}

// Is this computer ready for Conflab? One line each for Git, Claude Code and its sign-in:
//   { id: 'git' | 'claude' | 'sign-in' | 'chatgpt', ok, text, fix: null | { url } | { command } }
// ok is null for a sign-in that was not checked because Claude Code is not ready. Never
// rejects, and each line takes at most timeoutMs. `signal` calls the check off: everything it
// has started is ended at once. platform, probe, run and status: for tests.
// chatgptHome: the folder of the desktop app's ChatGPT sign-in, for one more line, 'chatgpt'. Ready
// when Codex is found and a sign-in is saved: whether it still works would be a question to the key
// store. Of Claude and ChatGPT one is enough: the other's lines are then optional, with ok null.
export async function checkComputer({
  env = process.env, platform = process.platform, probe = defaultProbe(platform), run = runProgram,
  status = signInStatus, timeoutMs = LINE_MS, signal = null, chatgptHome = null,
} = {}) {
  // Node announces every program this process starts. signInStatus does not hand its own over,
  // and Claude, in a process group of its own, would outlive a caller that just exits.
  const started = new Set();
  const note = ({ process: child }) => { started.add(child); };
  // A copy: on Windows endTree starts a program itself, which is announced and would be ended too, without end.
  const endAll = () => { for (const child of [...started]) endTree(child, env); };
  if (signal) {
    subscribe('child_process', note);
    signal.addEventListener('abort', endAll, { once: true });
  }

  // `work`'s answer, or `otherwise` when it fails or takes too long.
  const within = async (work, otherwise) => {
    const end = Date.now() + timeoutMs;
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs, otherwise);
      signal?.addEventListener('abort', () => resolve(otherwise), { once: true });
    });
    try {
      signal?.throwIfAborted();
      return await Promise.race([work(() => Math.max(1, end - Date.now() - END_EARLY_MS)), late]);
    } catch {
      return otherwise;
    } finally {
      clearTimeout(timer);
    }
  };

  let claudePath = null;
  const claudeLine = async () => {
    try {
      claudePath = await findClaude({ env, platform, probe });
      return ready('claude', 'Claude Code is ready');
    } catch (err) {
      const text = err?.code === 'claude-cmd-shim' ? 'Conflab needs the native Claude Code install' : 'Claude Code is not installed';
      return problem('claude', text, { url: CLAUDE_URL });
    }
  };
  const signInLine = async (left) => {
    const { signedIn, kind } = await status({ claudePath, env, timeoutMs: left() });
    const toApi = { command: signInCommand('api') };
    if (kind === 'settings-key') return problem('sign-in', 'Claude Code has an API key in its own settings (ANTHROPIC_API_KEY), which Conflab does not use', toApi);
    if (!signedIn && hasEnvKey(env, platform)) {
      return problem('sign-in', 'Claude Code is not signed in, and Conflab does not use the API key in ANTHROPIC_API_KEY', toApi);
    }
    return signedIn ? ready('sign-in', 'Claude Code is signed in')
      : problem('sign-in', 'Claude Code is not signed in', { command: SIGN_IN_COMMAND });
  };
  // 'ready', or what is missing: 'app' or 'sign-in' ('unknown' when it took too long to find out).
  const lookForChatgpt = async () => {
    try {
      await findCodex({ env, platform, probe });
    } catch {
      return 'app';
    }
    return await fsp.lstat(path.join(chatgptHome, SIGN_IN_FILE)).then(() => true, () => false)
      ? 'ready' : 'sign-in';
  };

  try {
    const [gitResult, claude, chatgpt] = await Promise.all([
      within((left) => gitLine({ env, platform, probe, run, left }), problem('git', 'Git is installed but does not start', { url: GIT_URL })),
      within(claudeLine, problem('claude', 'Claude Code could not be looked for', { url: CLAUDE_URL })),
      chatgptHome && within(lookForChatgpt, 'unknown'),
    ]);
    const signIn = claude.ok
      ? await within(signInLine, problem('sign-in', 'Claude Code did not say whether it is signed in', { command: SIGN_IN_COMMAND }))
      : { id: 'sign-in', ok: null, text: 'The sign-in is checked once Claude Code is ready', fix: null };
    if (!chatgpt) return [gitResult, claude, signIn];
    if (chatgpt !== 'ready') return [gitResult, claude, signIn, chatgptMissing(chatgpt, signIn.ok === true)];
    const chatgptReady = ready('chatgpt', 'ChatGPT is ready');
    if (signIn.ok) return [gitResult, claude, signIn, chatgptReady];
    return [gitResult, claude.ok ? claude : optional('claude', claude.text), ...(claude.ok ? [optional('sign-in', signIn.text)] : []), chatgptReady];
  } finally {
    if (signal) {
      unsubscribe('child_process', note);
      signal.removeEventListener('abort', endAll);
    }
  }
}

// ---- write access ------------------------------------------------------------------------

// Never created: the push is a dry run.
const ACCESS_REF = 'refs/heads/conflab-access-check';
const ACCESS_MS = 15000;
// How servers refuse someone who may read but not write: GitHub, GitLab and Bitbucket over ssh,
// and a plain 403 over https. "Permission denied (publickey)" and a missing password are a
// sign-in that did not work, not a lack of rights.
const REFUSED = /The requested URL returned error: 403|Permission to \S+ denied to |marked as read only|not allowed to push|access via a deployment key is read-only/i;
// Refusals that an invitation as a collaborator would not change.
const OTHER_REASON = /archived|SAML|single sign-on/i;

// 'yes', 'no' or 'unknown' from how the dry run ended.
export function accessFrom({ code, stderr }) {
  if (code === 0) return 'yes';
  return REFUSED.test(stderr) && !OTHER_REASON.test(stderr) ? 'no' : 'unknown';
}

// May this person push to the project? Asked with a dry run, which changes nothing here or on
// the server. 'unknown' covers all the rest: offline, not signed in, no commit yet. `signal` ends it.
export async function checkWriteAccess(root, { signal } = {}) {
  try {
    // The clone's own hooks do not run: the hooks folder is the empty one store.mjs uses.
    const hooks = path.join(await gitDir(root), 'conflab', 'hooks');
    await fsp.mkdir(hooks, { recursive: true });
    signal?.throwIfAborted();
    return accessFrom(await git(root, [
      '-c', `core.hooksPath=${hooks}`, '-c', 'push.gpgSign=false',
      'push', '--dry-run', '--no-follow-tags', '--recurse-submodules=no', 'origin', `HEAD:${ACCESS_REF}`,
    ], {
      allowFail: true, timeoutMs: ACCESS_MS, signal,
      // Nobody asked for this, so it must not open a sign-in window.
      env: { GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' },
    }));
  } catch {
    return 'unknown';
  }
}
