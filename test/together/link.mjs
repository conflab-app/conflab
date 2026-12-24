// The ways from this Mac to the other computer. Two, so that the project can be cut off while the test goes on
// watching both apps:
//   watch    the other side's helper (side.mjs) and its app's debugging port
//   project  the same helper again, for git only: this is the one that is cut
// With a job's address each is an ssh of its own (circleci.com/docs/guides/execute/ssh-access-jobs/); with
// --local each is a small relay in this process. Every port is on 127.0.0.1.
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const HERE = '127.0.0.1';
const KEY = path.join(os.homedir(), '.ssh', 'conflab-circleci-test');
export const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject).listen(0, HERE, resolve); });
  const { port } = server.address();
  await new Promise((resolve) => { server.close(resolve); });
  return port;
}

const answers = (port) => new Promise((resolve) => {
  const socket = net.connect(port, HERE);
  socket.once('connect', () => { socket.destroy(); resolve(true); }).once('error', () => resolve(false));
});

// pairs: [[port here, port there]]. -> { open(), close() }, which can be called again and again. CircleCI ends an ssh
// that finds nobody at the other end for about a minute: once open, the way is opened again until close().
function sshLink(user, pairs) {
  let child = null;
  let wanted = false;
  async function start() {
    let said = '';
    let ended = false;
    // No -N: the documented call opens the shell too. It waits for input that never comes, and what it
    // prints is thrown away.
    child = spawn('ssh', ['-T', '-F', '/dev/null', '-i', KEY, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=10',
      // A list of its own: the owner's known_hosts is left alone.
      '-o', 'StrictHostKeyChecking=accept-new', '-o', `UserKnownHostsFile="${KEY}.known_hosts"`,
      ...pairs.flatMap(([from, to]) => ['-L', `${HERE}:${from}:${HERE}:${to}`]), `${user}@ssh.circleci.com`],
    { stdio: ['pipe', 'ignore', 'pipe'] });
    const own = child;
    own.stdin.on('error', () => {});
    own.stderr.on('data', (d) => { said = (said + d).slice(-2000); });
    own.on('error', (err) => { said += err.message; ended = true; });
    own.on('exit', () => { ended = true; });
    for (const end = Date.now() + 30000; Date.now() < end && !ended; await pause(100)) {
      if (!await answers(pairs[0][0])) continue;
      if (ended) break;
      own.once('exit', () => { if (wanted) reopen(); });
      return;
    }
    own.kill();
    throw new Error(`ssh did not open the way: ${said.trim() || 'no word from it'}`);
  }
  async function reopen() {
    console.log('the ssh has ended: the way is opened again');
    while (wanted) {
      try { await start(); return; } catch { await pause(2000); }
    }
  }
  return {
    async open() {
      wanted = true;
      try { await start(); } catch (err) { wanted = false; throw err; }
    },
    async close() {
      wanted = false;
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const gone = new Promise((resolve) => { child.once('exit', resolve); });
      child.kill('SIGKILL');
      await gone;
    },
  };
}

function relay(pairs) {
  let servers = [];
  const sockets = new Set();
  const keep = (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)).on('error', () => socket.destroy()); };
  return {
    async open() {
      servers = await Promise.all(pairs.map(([from, to]) => new Promise((resolve, reject) => {
        const server = net.createServer((near) => {
          const far = net.connect(to, HERE);
          keep(near);
          keep(far);
          near.pipe(far).pipe(near);
          near.on('close', () => far.destroy());
          far.on('close', () => near.destroy());
        });
        server.once('error', reject).listen(from, HERE, () => resolve(server));
      })));
    },
    async close() {
      const closing = servers.map((server) => new Promise((resolve) => { server.close(resolve); }));
      for (const socket of sockets) socket.destroy();
      await Promise.all(closing);
      servers = [];
    },
  };
}

// user: <job id>-0, or null for this computer. there: the other side's ports, { helper, app }.
export async function makeLinks(user, there) {
  const make = user ? (pairs) => sshLink(user, pairs) : relay;
  const [helper, app, project] = [await freePort(), await freePort(), await freePort()];
  return {
    ports: { helper, app, project },
    watch: make([[helper, there.helper], [app, there.app]]),
    project: make([[project, there.helper]]),
  };
}
