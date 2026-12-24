// The project itself, running: starts its own dev server on this computer when the person says so, and shows it
// beside the conversation. That is the project's code, which can do here whatever the person can. So nothing
// starts by itself: the page shows the exact commands, and what is started is only what was shown.
// The site is passed on through an address of Conflab's own. The page may then show that one address, not all of this
// computer's, and the helper for pointing at a spot (preview-helper.js) is in every page.
import fsp from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { envValue, killTree, running, startProgram } from './tool-run.mjs';
import { cleanEnv } from './claude.mjs';
import { passOverPackages } from './codesync.mjs';

const HOST = '127.0.0.1';
const HELPER = '/-conflab.js';
const SCRIPTS = ['dev', 'start', 'serve'];
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'vendor', 'target', 'coverage']);
const FOLDERS_MAX = 300;
const SITES_MAX = 6;
const LOG_MAX = 3800;             // the server shows 4000 letters of a text
const PAGE_MAX = 20 * 1024 * 1024;
const START_MS = 90000;           // without an address by then, it has none
const HTML_MS = 4000;             // how long to look for an address with a page, when another one answers already
const LOCKS = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']];

const isFile = async (p) => !!(await fsp.lstat(p).catch(() => null))?.isFile();
const isThere = async (p) => !!(await fsp.stat(p).catch(() => null));

// What can be started in the folder `dir` of the project, or null.
// -> { dir, commands: [{ run: ['npm', 'run', 'dev'], is: what the project says that does }] }
async function siteIn(root, dir) {
  const at = path.join(root, dir);
  if (!await isFile(path.join(at, 'package.json'))) return null;
  let pkg;
  try { pkg = JSON.parse(await fsp.readFile(path.join(at, 'package.json'), 'utf8')); } catch { return null; }
  const scripts = pkg?.scripts;
  const script = SCRIPTS.find((s) => typeof scripts?.[s] === 'string' && scripts[s].trim());
  if (!script) return null;
  // The lock file can be further up, in a project of several packages; so can the packages.
  let tool = 'npm';
  let locked = false;
  let ready = !Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length;
  for (let up = dir; ; up = path.dirname(up)) {
    if (!locked) for (const [lock, name] of LOCKS) if (await isFile(path.join(root, up, lock))) { tool = name; locked = true; break; }
    ready ||= await isThere(path.join(root, up, 'node_modules'));
    if (up === '.') break;
  }
  const steps = [`pre${script}`, script, `post${script}`].filter((s) => typeof scripts[s] === 'string');
  return { dir: dir.split(path.sep).join('/'), commands: [
    ...(ready ? [] : [{ run: tool === 'npm' && locked ? ['npm', 'ci'] : [tool, 'install'], is: null }]),
    { run: [tool, 'run', script], is: steps.map((s) => scripts[s]).join(' && ') },
  ] };
}

// The project's own folder first, then those nearest to it.
export async function findSites(root) {
  const found = [];
  let seen = 0;
  for (let level = ['.'], deep = 0; deep < 3 && level.length; deep++) {
    const next = [];
    for (const dir of level) {
      const site = await siteIn(root, dir);
      if (site) found.push(site);
      if (found.length >= SITES_MAX) return found;
      for (const e of await fsp.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => [])) {
        if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name) && seen++ < FOLDERS_MAX) next.push(path.join(dir, e.name));
      }
    }
    level = next;
  }
  return found;
}

// The addresses on this computer that a text names.
const COLOURS = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export function addressesIn(text) {
  const out = [];
  for (const m of text.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})|\b(?:port|listening on)\b[^\d\n]{0,12}(\d{4,5})\b/gi)) {
    const port = Number(m[1] ?? m[2]);
    if (port > 0 && port < 65536 && !out.includes(port)) out.push(port);
  }
  return out;
}

// -> null, or whether what answers at `port` is a page.
const probe = (port) => new Promise((resolve) => {
  const req = http.get({ host: 'localhost', port, path: '/', headers: { Host: `localhost:${port}`, Accept: 'text/html' }, timeout: 15000 }, (res) => {
    res.resume();
    resolve(/^text\/html/i.test(res.headers['content-type'] ?? '') || (res.statusCode >= 300 && res.statusCode < 400));
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(null));
});

// env: the engine's. parents: () => the origins of Conflab's own page. clean: takes private things out of a text.
export async function startProjectRun({ root, env = process.env, parents, clean = (s) => s, platform = process.platform }) {
  const helper = await fsp.readFile(new URL('./preview-helper.js', import.meta.url));
  const childEnv = { ...cleanEnv(env), BROWSER: 'none', NO_COLOR: '1', FORCE_COLOR: '0', NO_UPDATE_NOTIFIER: '1' };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  let now = { state: 'off' };     // off, installing, starting, on, failed
  let child = null;
  let turn = 0;
  let log = '';
  let target = null;              // the site's port
  let port = null;

  const heard = (text) => { log = (log + text.replace(COLOURS, '').replace(/\r(?!\n)/g, '\n')).slice(-LOG_MAX); };
  const spawn = ([tool, ...args], cwd) => {
    // npm is a .cmd file on Windows, which only cmd starts. Every word is one of siteIn's.
    const cmd = path.win32.join(envValue(env, 'SYSTEMROOT', 'win32') || 'C:\\Windows', 'System32', 'cmd.exe');
    const [file, list] = platform === 'win32' ? [cmd, ['/d', '/s', '/c', [tool, ...args].join(' ')]] : [tool, args];
    const c = startProgram(file, list, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [c.stdout, c.stderr]) s.setEncoding('utf8').on('data', heard);
    return c;
  };
  const ended = (c) => new Promise((resolve) => { c.on('error', (err) => resolve(err)); c.on('exit', (code) => resolve(code)); });
  const failed = (error) => { target = null; now = { ...now, state: 'failed', error }; };

  async function run(site, mine) {
    const cwd = path.join(root, site.dir);
    const missing = (tool) => (tool === 'npm' ? 'This computer has no npm, which this project needs to run. It comes with Node.js: install that from nodejs.org, then open Conflab again.'
      : `This project uses ${tool}, which this computer does not have. Install ${tool}, then open Conflab again.`);
    for (const { run: words } of site.commands.slice(0, -1)) {
      now = { state: 'installing', dir: site.dir };
      await passOverPackages(root, site.dir);
      if (mine !== turn) return;
      child = spawn(words, cwd);
      const code = await ended(child);
      if (mine !== turn) return;
      if (code !== 0) { failed(code?.code === 'ENOENT' ? missing(words[0]) : `The project's packages could not be installed ("${words.join(' ')}" stopped with an error).`); return; }
    }
    const { run: words } = site.commands.at(-1);
    now = { state: 'starting', dir: site.dir };
    log = '';
    const c = spawn(words, cwd);
    child = c;
    let over = false;
    ended(c).then((code) => {
      over = true;
      if (mine !== turn) return;
      failed(code?.code === 'ENOENT' ? missing(words[0]) : now.state === 'on' ? 'The project stopped running.' : 'The project stopped before it showed a page.');
    });
    const began = Date.now();
    let first = null;              // what answered, though not with a page: { port, at }
    while (!over && mine === turn) {
      for (const at of addressesIn(log)) {
        const page = await probe(at);
        if (over || mine !== turn) return;
        if (page) { target = at; break; }
        if (page === false) first ??= { port: at, at: Date.now() };
      }
      if (!target && first && Date.now() - first.at > HTML_MS) target = first.port;
      if (target) { now = { state: 'on', dir: site.dir, address: `http://localhost:${target}/`, frame: `http://${HOST}:${port}/` }; return; }
      if (Date.now() - began > START_MS) { stop(); now = { state: 'failed', dir: site.dir, error: 'The project runs, but Conflab saw no address of a page in what it says. So it was stopped.' }; return; }
      await new Promise((r) => { setTimeout(r, 250); });
    }
  }

  // Ends what runs, and all it started.
  function stop() {
    turn++;
    target = null;
    now = { state: 'off' };
    const c = child;
    child = null;
    if (!c) return Promise.resolve();
    const gone = running(c) ? new Promise((resolve) => { c.on('exit', resolve); }) : Promise.resolve();
    killTree(c, 'SIGTERM', env);
    // What is left of its group goes after it, as the first may end before those it started.
    return Promise.race([gone, new Promise((r) => { setTimeout(r, 2000).unref(); })]).then(() => { if (process.platform !== 'win32') killTree(c, 'SIGKILL', env); });
  }

  // ---- the site's address here ----
  const mine = (origin) => origin === `http://${HOST}:${port}`;
  // Another website that is open in a browser must get nothing of it. A frame is held by frame-ancestors.
  function allowed(req) {
    const { host, origin, 'sec-fetch-site': from, 'sec-fetch-dest': dest } = req.headers;
    if (host !== `${HOST}:${port}` || (origin !== undefined && !mine(origin))) return false;
    return from === undefined || from === 'same-origin' || from === 'none' || dest === 'iframe';
  }
  // As the site would be asked at its own address.
  function asked(req) {
    const own = `http://localhost:${target}`;
    const headers = { ...req.headers, host: `localhost:${target}` };
    if (headers.origin) headers.origin = own;
    if (headers.referer) headers.referer = headers.referer.startsWith(`http://${HOST}:${port}/`) ? own + headers.referer.slice(`http://${HOST}:${port}`.length) : own;
    return headers;
  }
  const policy = () => `frame-ancestors http://${HOST}:${port} ${parents().join(' ')}`;
  const say = (res, status, text) => { if (res.headersSent) { res.destroy(); return; } res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': policy() }); res.end(text); };

  const server = http.createServer((req, res) => {
    if (!allowed(req)) { say(res, 403, 'Not allowed.'); return; }
    if (req.url === HELPER) { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(helper); return; }
    if (!target) { say(res, 502, 'The project is not running.'); return; }
    const headers = asked(req);
    const page = /\btext\/html\b/.test(headers.accept ?? '');
    if (page) delete headers['accept-encoding'];
    const out = http.request({ host: 'localhost', port: target, method: req.method, path: req.url, headers }, (back) => {
      const h = { ...back.headers };
      for (const k of ['x-frame-options', 'content-security-policy', 'content-security-policy-report-only', 'connection', 'keep-alive', 'transfer-encoding']) delete h[k];
      h['content-security-policy'] = policy();
      if (h.location) h.location = h.location.replace(/^https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)(?=\/|$)/i, (all, p) => (Number(p) === target ? `http://${HOST}:${port}` : all));
      back.on('error', () => res.destroy());
      if (!page || h['content-encoding'] || !/^text\/html/i.test(h['content-type'] ?? '') || req.method !== 'GET') { res.writeHead(back.statusCode, h); back.pipe(res); return; }
      const parts = [];
      let size = 0;
      back.on('data', (d) => { size += d.length; if (size > PAGE_MAX) { back.destroy(); say(res, 502, 'This page is too large to show.'); } else parts.push(d); });
      back.on('end', () => {
        // Byte for byte, whatever it is written in.
        const html = Buffer.concat(parts).toString('latin1');
        const head = /<head(?:\s[^>]*)?>/i.exec(html) ?? /<html(?:\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
        const at = head ? head.index + head[0].length : 0;
        delete h['content-length'];
        delete h.etag;
        res.writeHead(back.statusCode, h);
        res.end(Buffer.from(`${html.slice(0, at)}<script src="${HELPER}" data-site></script>${html.slice(at)}`, 'latin1'));
      });
    });
    out.on('error', () => say(res, 502, 'The project does not answer.'));
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  // What a dev server tells its page by: "this file changed".
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (!allowed(req) || !req.headers.origin || !target) { socket.destroy(); return; }
    const out = net.connect({ host: 'localhost', port: target }, () => {
      const headers = asked(req);
      out.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
      if (head.length) out.write(head);
      out.pipe(socket);
      socket.pipe(out);
    });
    out.on('error', () => socket.destroy());
    out.on('close', () => socket.destroy());
    socket.on('close', () => out.destroy());
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const sockets = new Set();
  server.on('clientError', (err, socket) => { socket.destroy(); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, HOST, resolve); });
  ({ port } = server.address());

  return {
    origin: `http://${HOST}:${port}`,
    stop,
    async status() {
      return { ...now, sites: await findSites(root), ...(now.state === 'off' ? {} : { log: clean(log) }) };
    },
    // site: as status() gave it, and as the person saw it.
    async start(site) {
      const same = (await findSites(root)).find((s) => JSON.stringify(s) === JSON.stringify({ dir: site?.dir, commands: site?.commands }));
      if (!same) throw new ConflabError('changed', 'What this project starts has changed just now. Look at the command again.');
      await stop();
      const mine = turn;
      now = { state: 'starting', dir: same.dir };
      log = '';
      run(same, mine).catch((err) => { if (mine === turn) failed(clean(err.message)); });
    },
    async close() {
      await stop();
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
    },
  };
}
