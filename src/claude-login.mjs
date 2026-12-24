// The button "Sign in to Claude Code": Claude Code's own sign-in, started for the person. It opens
// their browser, waits for it on a port of its own, and keeps the sign-in itself. Conflab only
// learns whether it ended well.
//
// What it prints holds the address of the sign-in: read, so that it is never held up, and thrown
// away. Its question for a code cannot be answered here (its input is closed), so after a while
// onSlow() says that the command in a terminal is the better way.
import { cleanEnv } from './claude.mjs';
import { killTree, running, startProgram } from './tool-run.mjs';

const LIMIT_MS = 10 * 60000;
const SLOW_MS = 60000;
const KILL_AFTER_MS = 3000;

// pay: how the person pays for Claude ('api': an account in Anthropic's console).
// -> { done, cancel }: done resolves to 'signed-in' | 'failed' | 'cancelled' | 'timed-out' once the
// program has ended, and never rejects.
export function claudeLogin({ claudePath, root, env = process.env, pay = 'subscription', onSlow, limitMs = LIMIT_MS, slowMs = SLOW_MS }) {
  let ended = null;
  let child;
  try {
    child = startProgram(claudePath, ['auth', 'login', ...(pay === 'api' ? ['--console'] : [])], {
      cwd: root, env: cleanEnv(env, pay), stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return { done: Promise.resolve('failed'), cancel() {} };
  }
  child.stdout.resume();
  child.stderr.resume();

  let force = null;
  const end = (why) => {
    if (ended || !running(child)) return;
    ended = why;
    killTree(child, 'SIGTERM', env);
    force = setTimeout(() => killTree(child, 'SIGKILL', env), KILL_AFTER_MS);
  };
  const slow = setTimeout(() => { if (!ended) onSlow?.(); }, slowMs);
  const limit = setTimeout(() => end('timed-out'), limitMs);
  const done = new Promise((resolve) => {
    // 'exit', not 'close': the browser it started may hold on to its output.
    child.on('exit', (code) => resolve(ended ?? (code === 0 ? 'signed-in' : 'failed')));
    child.on('error', () => { if (child.pid === undefined) resolve('failed'); });
  }).finally(() => {
    for (const timer of [slow, limit, force]) clearTimeout(timer);
    child.stdout.destroy();
    child.stderr.destroy();
  });
  return { done, cancel: () => end('cancelled') };
}
