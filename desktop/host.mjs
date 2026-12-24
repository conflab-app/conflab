// Runs inside an Electron utility process: one Conflab engine and its server for one
// project folder. Started by main.mjs with project and install folders, the names of any
// empty Git overrides and the folder of the ChatGPT sign-in. Talks to the app over process.parentPort:
//   to the app:   { type: 'ready', url, root, projectName } | { type: 'failed', code, message, root? }
//                 | { type: 'crashed', message } | { type: 'update-dismissed', version }
//                 | { type: 'alert', title, body } | { type: 'look', look }
//   from the app: { type: 'stop' } | { type: 'update', update: { version, url } | null }
//                 | { type: 'invite', id }
// and the ChatGPT sign-in's questions and answers, both ways (lib/chatgpt.mjs).
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { signInFromApp } from './lib/chatgpt.mjs';
import { restoreGitValues } from './lib/hosts.mjs';

const [folder, conflabDir, emptyValues = '[]', chatgptHome = null] = process.argv.slice(2);
restoreGitValues(process.env, JSON.parse(emptyValues));
const port = process.parentPort;
const post = (message) => { try { port.postMessage(message); } catch { /* the app is gone */ } };

let conflab = null;
let signIn = null;
let stopping = false;

// The same shutdown the conflab command runs on Ctrl+C: stop Claude, let the stopped run
// save, close the server (at most 10 seconds), then exit.
async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  signIn?.close();
  try { await conflab?.stop(); } catch { /* exiting anyway */ }
  process.exit(code);
}

port.on('message', (event) => {
  if (event.data?.type === 'stop') shutdown(0);
  else if (event.data?.type === 'update') conflab?.engine.setUpdate(event.data.update);
  else if (event.data?.type === 'invite') conflab?.engine.setInvite(event.data.id);
  else if (event.data?.type === 'chatgpt') signIn?.take(event.data);
});
// Claude runs in its own process group on POSIX, so a signal to this process must be
// passed on by shutting down properly, as the command does.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown(0));

const crash = (err) => {
  post({ type: 'crashed', message: String(err?.message ?? err).split('\n')[0].slice(0, 300) });
  try { process.stderr.write(`Conflab host: ${err?.stack ?? err}\n`); } catch { /* ignore */ }
  if (stopping) process.exit(1);
  shutdown(1);
};
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

try {
  const load = (name) => import(pathToFileURL(path.join(conflabDir, 'src', name)).href);
  const { launch } = await load('launch.mjs');
  signIn = signInFromApp({ post, ConflabError: (await load('errors.mjs')).ConflabError });
  // Port 0: any free port, so two projects (or a conflab in a terminal) never collide.
  conflab = await launch({ cwd: folder, port: 0, chatgpt: { ...signIn.chatgpt, home: chatgptHome } });
  conflab.engine.on('update-dismissed', (version) => post({ type: 'update-dismissed', version }));
  conflab.engine.on('look', (look) => post({ type: 'look', look }));
  conflab.engine.on('alert', ({ title, body }) => post({ type: 'alert', title, body }));
  post({ type: 'ready', url: conflab.url, root: conflab.root, projectName: conflab.projectName });
} catch (err) {
  const plain = err?.name === 'ConflabError';
  if (!plain) { try { process.stderr.write(`Conflab host: ${err?.stack ?? err}\n`); } catch { /* ignore */ } }
  // Conflab already runs for this project: the app looks for its window by this root.
  const root = plain && err.code === 'already-running' && typeof err.detail?.root === 'string' ? err.detail.root : null;
  post({
    type: 'failed',
    code: plain ? String(err.code) : 'internal',
    message: plain ? err.message : 'Something went wrong while Conflab was starting.',
    ...(root ? { root } : {}),
  });
  // The app ends this process as soon as it has the message; never linger without it.
  setTimeout(() => process.exit(1), 5000);
}
