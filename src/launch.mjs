// What the conflab command and the desktop app both do to start Conflab for one folder:
// find the repository, start the engine, serve the page on 127.0.0.1, start polling.
// The caller gets the link and one stop() that shuts everything down the same way.
import { repoRoot } from './git.mjs';
import { Engine } from './engine.mjs';
import { startServer } from './server.mjs';
import { takeLock } from './lock.mjs';

export const CLOSE_WAIT_MS = 10000;

// Rejects with a ConflabError for the problems a person can fix (not a git project, no
// origin, no free port, Conflab already running for this clone: 'already-running', whose
// detail carries the root); nothing is left running when it rejects.
// One Conflab per clone (src/lock.mjs): the lock is taken before the engine starts, so of two
// starts at the same moment only one goes on, and it gets the port once the server listens.
// chatgpt: the desktop app's ChatGPT sign-in, { status, start, cancel, accessToken, ended, signOut,
// onChange }, with the answers of src/chatgpt-login.mjs, and `home`, the folder it is kept in, where
// Codex gets a home of its own. The conflab command has none: a terminal has no safe place to keep one.
export async function launch({ cwd, name = null, port = 4747, env = process.env, claudePath = null, chatgpt = null } = {}) {
  let lock;
  let engine;
  let server;
  try {
    const root = await repoRoot(cwd);
    lock = await takeLock(root);
    engine = new Engine({ root, nameOverride: name, env, claudePath, chatgpt });
    await engine.init();
    server = await startServer({ engine, port });
    await lock.setPort(server.port);
    engine.startPolling();
  } catch (err) {
    engine?.close();
    await server?.close().catch(() => {});
    await lock?.release().catch(() => {});
    throw err;
  }

  // Stops a Claude run, lets it save its "stopped" entry, closes the server: at most
  // waitMs in all; then gives up the lock. Calling it again returns the same promise.
  let stopping = null;
  const stop = ({ waitMs = CLOSE_WAIT_MS } = {}) => {
    if (stopping) return stopping;
    stopping = (async () => {
      try { engine.close(); } catch { /* stopping anyway */ }
      const closed = Promise.resolve().then(() => server.close()).catch(() => {});
      const idle = Promise.resolve().then(() => engine.idle()).catch(() => {});
      let timer;
      const cap = new Promise((resolve) => { timer = setTimeout(resolve, waitMs); });
      await Promise.race([Promise.all([idle, closed]), cap]);
      clearTimeout(timer);
      await lock.release().catch(() => {});
    })();
    return stopping;
  };

  return { engine, server, url: server.url, root: engine.root, projectName: engine.view().project.name, stop };
}
