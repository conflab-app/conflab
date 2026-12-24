// Runs inside an Electron utility process: one check of this computer for the welcome window,
// with the PATH the project hosts get. Started by main.mjs with Conflab's install folder,
// the names of any empty Git overrides and the folder of the ChatGPT sign-in (see host.mjs).
// Talks to the app over process.parentPort:
//   to the app:   { type: 'checked', lines }
//   from the app: { type: 'stop' }
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { restoreGitValues } from './lib/hosts.mjs';

const [conflabDir, emptyValues = '[]', chatgptHome = null] = process.argv.slice(2);
restoreGitValues(process.env, JSON.parse(emptyValues));
const port = process.parentPort;
const off = new AbortController();

// Leaves nothing behind: Claude runs in its own process group and would outlive this process.
const leave = () => { off.abort(); process.exit(0); };
port.on('message', (event) => { if (event.data?.type === 'stop') leave(); });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, leave);

const { checkComputer } = await import(pathToFileURL(path.join(conflabDir, 'src', 'check.mjs')).href);
// On Windows ChatGPT is being tried out, and a project's page offers it: the check does not speak of it there.
port.postMessage({ type: 'checked', lines: await checkComputer({ signal: off.signal, chatgptHome: process.platform === 'win32' ? null : chatgptHome }) });
// The app ends this process as soon as it has the lines; never linger without it.
setTimeout(() => process.exit(0), 5000);
