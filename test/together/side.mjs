// The other computer's half of the live test: node test/together/side.mjs [--link] [--minutes <n>]
// The job runs it on Windows (.circleci/config.yml), run.mjs --local on this Mac. It holds the shared practice
// project, opens the app when the run asks for it, and waits until the run says stop, its time is up, or no
// word came from the run for 10 minutes.
// Everything is on 127.0.0.1: the run reaches it through the job's SSH connection.
// --link: no app, for looking for faults in the connection itself.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { cleaned, makeComputer } from './computer.mjs';
import { TRAPS } from './files.mjs';
import { HEADER, serveProject } from './project.mjs';

const args = process.argv.slice(2);
const link = args.includes('--link');
const minutes = args.includes('--minutes') ? Number(args[args.indexOf('--minutes') + 1]) : 55;
const { TOGETHER_PORT: port = '47471', TOGETHER_APP_PORT: appPort = '47472' } = process.env;
const IDLE = 10 * 60000;
const until = Date.now() + minutes * 60000;
let heard = Date.now();

const sam = makeComputer('Sam');
const project = path.join(sam.base, 'practice', 'project.git');
const address = `http://127.0.0.1:${port}/practice/project.git`;

const git = (cwd, list, more = {}) => execFileSync('git', list, { cwd, env: { ...sam.env, ...more.env }, input: more.input, encoding: 'utf8', windowsHide: true }).trim();
// A commit made straight in the shared project, as from a third computer. Its names are taken as they are:
// no folder of this computer is in between. -> its id
function commit(branch, message, files) {
  const env = { GIT_INDEX_FILE: path.join(sam.base, 'third-index'), GIT_AUTHOR_NAME: 'Kim', GIT_AUTHOR_EMAIL: 'kim@example.test', GIT_COMMITTER_NAME: 'Kim', GIT_COMMITTER_EMAIL: 'kim@example.test' };
  const parent = git(project, ['for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`]);
  fs.rmSync(env.GIT_INDEX_FILE, { force: true });
  if (parent) git(project, ['read-tree', parent], { env });
  // bytes null: the file is taken away.
  const lines = files.map(({ name, bytes }) => (bytes ? `100644 ${git(project, ['hash-object', '-w', '--stdin'], { input: bytes })}\t${name}\0` : `0 ${'0'.repeat(40)}\t${name}\0`));
  git(project, ['update-index', '-z', '--index-info'], { env, input: lines.join('') });
  const made = git(project, ['commit-tree', git(project, ['write-tree'], { env }), ...(parent ? ['-p', parent] : []), '-m', message], { env });
  git(project, ['update-ref', `refs/heads/${branch}`, made]);
  return made;
}

fs.mkdirSync(project, { recursive: true });
git(project, ['init', '--quiet', '--bare', '-b', 'main']);
commit('main', 'Start', [{ name: 'README.md', bytes: Buffer.from('# Practice project\n') }]);

// On Windows a ChatGPT sign-in "from before" that cannot be read, for the page to end. Not on a Mac: it would ask the
// key store of the person working on it.
const signIn = path.join(sam.data, 'chatgpt', 'signin.bin');
if (process.platform === 'win32') {
  fs.mkdirSync(path.dirname(signIn));
  fs.writeFileSync(signIn, 'not a sign-in');
}

const setting = (name) => { try { return git(sam.base, ['config', '--get', name]); } catch { return 'not set'; } };
// Windows gives a desktop to some sessions only: 0 has none.
const session = () => execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Process -Id $PID).SessionId'], { encoding: 'utf8', windowsHide: true }).trim();
const about = {
  system: `${os.type()} ${os.release()}`, node: process.version, git: git(sam.base, ['--version']), autocrlf: setting('core.autocrlf'), longpaths: setting('core.longpaths'),
  session: process.platform === 'win32' ? session() : 'none',
  // For run.mjs to see when the machine is gone.
  workflow: process.env.CIRCLE_WORKFLOW_ID ?? null,
};

const ACTIONS = {
  'GET /state': () => ({ ...about, minutesLeft: Math.floor((until - Date.now()) / 60000) }),
  'GET /sign-in': () => ({ there: fs.existsSync(signIn) }),
  'GET /files': () => sam.files(),
  'GET /log': () => ({ text: cleaned(fs.existsSync(sam.log) ? fs.readFileSync(sam.log, 'utf8') : '') }),
  'GET /screen': async () => ({ png: (await sam.screen())?.toString('base64') ?? null }),
  'POST /clone': async () => { await sam.clone(address); return {}; },
  'POST /open': async () => { await sam.open(appPort); return {}; },
  'POST /quit': async () => { await sam.quit(); return {}; },
  'POST /git': async ({ list }) => ({ text: await sam.git(...list) }),
  // Started as a program in the project's folder, the way Claude does it on that computer: with Git's bash.
  'POST /script': ({ name }) => {
    const bash = process.platform === 'win32' ? path.join(git(sam.base, ['--exec-path']), '..', '..', '..', 'bin', 'bash.exe') : 'bash';
    const { status, stdout, stderr, error } = spawnSync(bash, ['-c', `./${name}`], { cwd: sam.root, env: sam.env, encoding: 'utf8', windowsHide: true, timeout: 20000 });
    return { code: status, said: cleaned(`${stdout ?? ''}${stderr ?? ''}${error?.message ?? ''}`) };
  },
  'POST /trap': ({ kind, branch, mend }) => {
    const trap = TRAPS.find((t) => t.kind === kind);
    return { sha: commit(branch, mend ? 'Mended' : trap.title, mend ? trap.mend : trap.files) };
  },
  'POST /stop': () => { setTimeout(() => end('The run said stop.'), 100); return {}; },
};

const server = http.createServer(async (req, res) => {
  if (!req.headers[HEADER]) { res.writeHead(401).end(); return; }
  if (req.url.startsWith('/practice/project.git/')) { serveProject(project, req, res); return; }
  heard = Date.now();
  const action = ACTIONS[`${req.method} ${req.url}`];
  let body = '';
  for await (const s of req.setEncoding('utf8')) body += s;
  try {
    if (!action) throw new Error(`no such thing: ${req.method} ${req.url}`);
    const answer = JSON.stringify(await action(JSON.parse(body || '{}')));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(answer);
  } catch (err) {
    console.log(cleaned(err.stack));
    res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ problem: cleaned(err.message) }));
  }
});

let ending = false;
async function end(why) {
  if (ending) return;
  ending = true;
  console.log(why);
  // The app gets a moment to end by itself; the whole job ends in any case.
  setTimeout(() => process.exit(1), 30000).unref();
  await sam.quit().catch(() => {});
  server.closeAllConnections();
  await sam.remove().catch((err) => console.log(`its folder could not be removed: ${err.code}`));
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => end(signal));
setTimeout(() => end(`The ${minutes} minutes are up.`), minutes * 60000);
setInterval(() => { if (Date.now() - heard > IDLE) end('No word from the run.'); }, 10000);

server.listen(Number(port), '127.0.0.1', () => {
  console.log(Object.entries(about).map(([k, v]) => `${k}: ${v}`).join('\n'));
  console.log(`Ready${link ? ' (the connection only)' : ''}. Waiting for the run on the Mac, for at most ${minutes} minutes.`);
});
