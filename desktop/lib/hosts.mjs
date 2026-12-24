// One host per open project: a child process that runs the Conflab engine and its server.
// This file starts one, waits for its link, and stops it; it knows nothing about windows.
// The child is anything with on('message' | 'exit'), postMessage() and kill(), which is
// what Electron's utilityProcess.fork() returns, so tests can pass a stand-in.

export const KILL_AFTER_MS = 12000;      // the host's own shutdown takes at most 10 seconds
export const START_TIMEOUT_MS = 120000;  // starting talks to GitHub; a hung git gives up after 60

// root: for 'already-running', the project Conflab already runs for, as the host found it.
export class HostError extends Error {
  constructor(code, message, root = null) {
    super(message);
    this.name = 'HostError';
    this.code = code;
    this.root = typeof root === 'string' && root !== '' ? root : null;
  }
}

// The project root a host was refused for because Conflab already runs there, or null.
export function refusedRoot(err) {
  return err instanceof HostError && err.code === 'already-running' ? err.root : null;
}

// The environment for a host: the app's own, with the PATH a terminal would have and
// without anything meant for Electron itself. On Windows the PATH is left as it is.
export function hostEnv(env, pathValue, platform = process.platform) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || k.toUpperCase().startsWith('ELECTRON_')) continue;
    out[k] = v;
  }
  if (platform !== 'win32') out.PATH = pathValue;
  return out;
}

// Some utility process launchers drop empty environment values. Forward only
// the names of intentionally empty overrides. Missing values must stay missing.
const gitValue = /^GIT_CONFIG_VALUE_\d+$/;
export function emptyGitValues(env) {
  return Object.keys(env).filter((name) => gitValue.test(name) && env[name] === '');
}

export function restoreGitValues(env, names) {
  for (const name of names) {
    if (gitValue.test(name) && env[name] === undefined) env[name] = '';
  }
}

// Starts a host with fork() and returns:
//   ready   resolves with { url, root, projectName } once the page can be loaded;
//           rejects with a HostError when the project could not be started (refusedRoot)
//   exited  resolves with { code, expected, message } when the process has ended;
//           expected is true after stop(), message is what the host said if it crashed
//   stop()  asks the host to shut down, ends it by force after killAfterMs; returns exited
//   showUpdate(update)  the update line for its page, { version, url } or null, once it runs;
//           onUpdateDismissed(version) is called when the person closes that line there
// onAlert({ title, body }): something the person should know when they look elsewhere (src/alerts.mjs)
// onLook('light' | 'dark'): chosen on the page, for the whole app (look.mjs)
// chatgpt: the app's ChatGPT sign-in (keepSignIn in chatgpt.mjs), which answers the host's questions.
// forceKill(child) must end the process even when it no longer listens. The app passes a
// SIGKILL: child.kill() alone is a SIGTERM, which the host catches to shut down cleanly.
export function startHost({
  fork, killAfterMs = KILL_AFTER_MS, startTimeoutMs = START_TIMEOUT_MS, forceKill = (child) => child.kill(),
  onUpdateDismissed = () => {}, onAlert = () => {}, onLook = () => {}, chatgpt = null,
}) {
  const child = fork();
  const post = (message) => { try { child.postMessage(message); } catch { /* it may be gone already */ } };
  const signIn = chatgpt?.connect(post);
  let state = 'starting'; // 'starting' -> 'running' -> 'exited'
  let expected = false;
  let crashMessage = null;
  let killTimer = null;
  let resolveReady;
  let rejectReady;
  let resolveExited;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  ready.catch(() => {}); // a caller that never looks must not crash the app
  const exited = new Promise((resolve) => { resolveExited = resolve; });
  const kill = () => { try { forceKill(child); } catch { /* already gone */ } };

  const fail = (err) => {
    if (state !== 'starting') return;
    state = 'failed';
    clearTimeout(startTimer);
    rejectReady(err);
    kill();
  };
  const startTimer = setTimeout(
    () => fail(new HostError('start-timeout', 'Conflab took too long to start. Try again.')),
    startTimeoutMs,
  );

  child.on('message', (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'ready' && state === 'starting' && typeof m.url === 'string') {
      state = 'running';
      clearTimeout(startTimer);
      resolveReady({ url: m.url, root: String(m.root ?? ''), projectName: String(m.projectName ?? '') });
    } else if (m.type === 'failed') {
      fail(new HostError(String(m.code ?? 'internal'), String(m.message ?? 'Conflab could not start.'), m.root));
    } else if (m.type === 'crashed') {
      crashMessage = String(m.message ?? '');
    } else if (m.type === 'update-dismissed') {
      onUpdateDismissed(m.version);
    } else if (m.type === 'alert') {
      onAlert({ title: String(m.title ?? ''), body: String(m.body ?? '') });
    } else if (m.type === 'look') {
      onLook(m.look);
    } else if (m.type === 'chatgpt') {
      signIn?.take(m);
    }
  });

  child.on('exit', (code) => {
    clearTimeout(startTimer);
    clearTimeout(killTimer);
    signIn?.close();
    if (state === 'starting') rejectReady(new HostError('host-exited', 'Conflab stopped before it had started.'));
    state = 'exited';
    resolveExited({ code: code ?? null, expected, message: crashMessage });
  });

  const stop = () => {
    if (state === 'exited' || expected) return exited;
    expected = true;
    signIn?.close();
    post({ type: 'stop' });
    killTimer = setTimeout(kill, killAfterMs);
    return exited;
  };

  const showUpdate = (update) => {
    if (state === 'running') post({ type: 'update', update });
  };

  // The session an invitation names: the page asks the person about it.
  const showInvite = (id) => {
    if (state === 'running') post({ type: 'invite', id });
  };

  return { ready, exited, stop, showUpdate, showInvite, get pid() { return child.pid; } };
}
