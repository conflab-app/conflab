// Works out the PATH a terminal would have. An app started from the Finder or the Dock
// only gets /usr/bin:/bin:/usr/sbin:/sbin, so git from Homebrew and claude would not be found.
import { spawn } from 'node:child_process';
import os from 'node:os';

export const MARK = '__CONFLAB_PATH__';
// printenv prints PATH joined with colons in every shell, fish included.
export const SCRIPT = `echo ${MARK}; /usr/bin/printenv PATH; echo ${MARK}`;
const TIMEOUT_MS = 5000;

// The text between the two markers, or null. Whatever the shell's start-up files print
// before or after the markers is ignored.
export function parseMarked(stdout) {
  const text = String(stdout ?? '');
  const a = text.indexOf(MARK);
  if (a < 0) return null;
  const b = text.indexOf(MARK, a + MARK.length);
  if (b < 0) return null;
  const value = text.slice(a + MARK.length, b).trim();
  return value === '' || /[\r\n]/.test(value) ? null : value;
}

// Where Claude Code's native install and Homebrew put their programs.
export function extraDirs(home) {
  return [`${home}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin'];
}

// pathValue with each of extras added at the end unless already there; empty entries
// and repeats are dropped, the order is kept.
export function mergePath(pathValue, extras, delimiter = ':') {
  const seen = new Set();
  const out = [];
  for (const dir of [...String(pathValue ?? '').split(delimiter), ...extras]) {
    if (dir === '' || seen.has(dir)) continue;
    seen.add(dir);
    out.push(dir);
  }
  return out.join(delimiter);
}

// Runs `shell -ilc script` and resolves with what it printed: as soon as the closing marker
// is in, because a start-up file may leave a background process holding stdout open, and
// 'close' would then only come at the time limit. At the time limit it resolves with what
// was printed so far. The shell and everything it started are ended once it has resolved.
// Resolves with null when the shell could not be started. Never rejects.
export function runShell(shell, script, { env = process.env, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(shell, ['-ilc', script], {
        // Its own process group, so everything the start-up files began can be ended with it.
        shell: false, detached: true, stdio: ['ignore', 'pipe', 'ignore'],
        // DISABLE_AUTO_UPDATE: oh-my-zsh must not stop to ask about updating itself.
        env: { ...env, DISABLE_AUTO_UPDATE: 'true' },
      });
    } catch {
      resolve(null);
      return;
    }
    const out = [];
    const text = () => Buffer.concat(out).toString('utf8');
    let done = false;
    let closed = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!closed) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
      }
      child.stdout.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(text()), timeoutMs);
    child.stdout.on('data', (b) => {
      out.push(b);
      if (parseMarked(text()) !== null) finish(text());
    });
    child.on('error', () => { closed = true; finish(null); });
    child.on('close', () => { closed = true; finish(text()); });
  });
}

// The PATH to give every host. Windows apps already get the user's PATH, so it is
// returned unchanged there (under whatever letter case the variable has).
export async function resolvePath({
  env = process.env, platform = process.platform, home = os.homedir(), run = runShell, timeoutMs = TIMEOUT_MS,
} = {}) {
  if (platform === 'win32') {
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    return key === undefined ? '' : env[key];
  }
  const shell = env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  let fromShell = null;
  try {
    fromShell = parseMarked(await run(shell, SCRIPT, { env, timeoutMs }));
  } catch {
    // an injected run that throws counts as "the shell failed"
  }
  return mergePath(fromShell ?? env.PATH ?? '', extraDirs(home));
}
