// The shared practice project, served by git itself behind a small web server (git's "smart HTTP"): on
// Windows git's own server, git daemon, is known to hang on a push, and Node's network code does not.
// Only for callers that send the header X-Together, which each side's git settings add: so Conflab's question
// whether a stranger could read the project gets a no, and no web page can reach it.
import { spawn } from 'node:child_process';
import zlib from 'node:zlib';

export const HEADER = 'x-together';
const SERVICES = ['git-upload-pack', 'git-receive-pack'];

// Answers a request below /practice/project.git. folder: the bare repository.
export function serveProject(folder, req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const asks = req.method === 'GET' && url.pathname.endsWith('/info/refs');
  const service = asks ? url.searchParams.get('service') : url.pathname.split('/').pop();
  if (!SERVICES.includes(service) || (!asks && req.method !== 'POST')) {
    res.writeHead(404).end();
    return;
  }
  const protocol = String(req.headers['git-protocol'] ?? '');
  const git = spawn('git', [service.slice(4), '--stateless-rpc', ...(asks ? ['--advertise-refs'] : []), folder], {
    env: { ...process.env, ...(protocol ? { GIT_PROTOCOL: protocol } : {}) }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  res.writeHead(200, { 'Content-Type': `application/x-${service}-${asks ? 'advertisement' : 'result'}`, 'Cache-Control': 'no-cache' });
  if (asks && !protocol.includes('version=2')) {
    const line = `# service=${service}\n`;
    res.write(`${(line.length + 4).toString(16).padStart(4, '0')}${line}0000`);
  }
  git.on('error', () => res.destroy());
  git.stdin.on('error', () => {});   // git may have what it needs before it read everything
  git.stdout.pipe(res);
  // The line went away in the middle.
  res.on('close', () => { if (git.exitCode === null) git.kill(); });
  if (asks) git.stdin.end();
  else {
    const body = req.headers['content-encoding'] === 'gzip' ? req.pipe(zlib.createGunzip()) : req;
    body.on('error', () => git.kill());
    body.pipe(git.stdin);
  }
}
