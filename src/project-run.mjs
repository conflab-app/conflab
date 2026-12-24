// The project itself, running: starts its own dev server on this computer when the person says so, and shows it
// beside the conversation. That is the project's code, which can do here whatever the person can. So nothing
// starts by itself: the page shows the exact commands, and what is started is only what was shown.
// The site is passed on through an address of Conflab's own. The page may then show that one address, not all of this
// computer's, and the helper for pointing at a spot (preview-helper.js) is in every page.
import fsp from 'node:fs/promises';
import http from 'node:http';
import { Transform } from 'node:stream';
import net from 'node:net';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { envValue, killTree, running, startProgram } from './tool-run.mjs';
import { cleanEnv } from './claude.mjs';
import { programPath } from './git.mjs';

const HOST = '127.0.0.1';
const HELPER = '/-conflab.js';
const SCRIPTS = ['dev', 'start', 'serve'];
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'vendor', 'target', 'coverage']);
const FOLDERS_MAX = 300;
const SITES_MAX = 6;
const LOG_MAX = 3800;             // the server shows 4000 letters of a text
const HEAD_MAX = 64 * 1024;
const START_MS = 90000;           // without an address by then, it has none
const PAGE_MS = 20000;            // how long to look for an address with a page, when another one answers already
// What an install runs of the project's own, besides what the packages bring.
const ON_INSTALL = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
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
  // Not only whether there are packages: an answer can have added one.
  let missing = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  for (let up = dir; ; up = path.dirname(up)) {
    if (!locked) for (const [lock, name] of LOCKS) if (await isFile(path.join(root, up, lock))) { tool = name; locked = true; break; }
    if (await isFile(path.join(root, up, '.pnp.cjs'))) missing = [];
    const has = await Promise.all(missing.map((name) => isThere(path.join(root, up, 'node_modules', name))));
    missing = missing.filter((_, i) => !has[i]);
    if (up === '.') break;
  }
  const installs = [];
  for (let up = dir; ; up = path.dirname(up)) {
    const own = up === dir ? scripts : await fsp.readFile(path.join(root, up, 'package.json'), 'utf8').then((t) => JSON.parse(t)?.scripts).catch(() => null);
    installs.push(...ON_INSTALL.filter((s) => typeof own?.[s] === 'string').map((s) => own[s]));
    if (up === '.') break;
  }
  const steps = [`pre${script}`, script, `post${script}`].filter((s) => typeof scripts[s] === 'string');
  return { dir: dir.split(path.sep).join('/'), commands: [
    // Without a lock file of the project's own, npm would leave a new one among its changes.
    ...(missing.length ? [{ run: tool !== 'npm' ? [tool, 'install'] : locked ? ['npm', 'ci'] : ['npm', 'install', '--no-package-lock'], is: installs.join(' && ') || null }] : []),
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

// The addresses on this computer that a text names, whole ones first: [{ port, path }]. Not those of a line that says
// a port is taken: another program answers there.
const COLOURS = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export function addressesIn(text) {
  const lines = text.split('\n').filter((l) => !/\bin use\b|already|occupied|\btaken\b/i.test(l)).join('\n');
  const whole = [...lines.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})(\/[\w./~-]*)?/gi)].map((m) => ({ port: Number(m[1]), path: m[2] ?? '/' }));
  const ports = [...lines.matchAll(/\b(?:port|listening on)\b[^\d\n]{0,12}(\d{4,5})\b/gi)].map((m) => ({ port: Number(m[1]), path: '/' }));
  return [...whole, ...ports].filter(({ port }, i, all) => port > 0 && port < 65536 && all.findIndex((o) => o.port === port) === i);
}

// -> null, or whether what answers there is a page.
const probe = ({ port, path: at }) => new Promise((resolve) => {
  const req = http.get({ host: 'localhost', port, path: at, headers: { Host: `localhost:${port}`, Accept: 'text/html' }, timeout: 15000 }, (res) => {
    res.destroy();
    resolve(res.statusCode < 400 && (res.statusCode >= 300 || /^text\/html/i.test(res.headers['content-type'] ?? '')));
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(null));
});

// Puts the helper first in a page, byte for byte whatever it is written in, and holds back no more than its start.
function withHelper() {
  let start = '';
  let done = false;
  const put = (stream) => {
    done = true;
    const head = /<head(?:\s[^>]*)?>/i.exec(start) ?? /<html(?:\s[^>]*)?>/i.exec(start) ?? /^\s*<!doctype[^>]*>/i.exec(start);
    const at = head ? head.index + head[0].length : 0;
    stream.push(Buffer.from(`${start.slice(0, at)}<script src="${HELPER}" data-site></script>${start.slice(at)}`, 'latin1'));
  };
  return new Transform({
    transform(chunk, _, next) {
      if (done) { next(null, chunk); return; }
      start += chunk.toString('latin1');
      if (start.length > HEAD_MAX || /<head(?:\s[^>]*)?>|<(?:body|script|meta|link|title|style|div|main)\b/i.test(start)) put(this);
      next();
    },
    flush(next) { if (!done) put(this); next(); },
  });
}

// A program by its whole path: Windows looks in the folder it is started in, the project, before PATH.
async function findProgram(name, env) {
  const names = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'].map((e) => name + e) : [name];
  for (const dir of programPath(envValue(env, 'PATH', process.platform)).split(path.delimiter).filter(Boolean)) {
    for (const n of names) {
      const file = path.join(dir.replace(/^"(.*)"$/, '$1'), n);
      if (await fsp.access(file, fsp.constants.X_OK).then(() => fsp.stat(file)).then((st) => st.isFile(), () => false)) return file;
    }
  }
  return null;
}

// env: the engine's. parents: () => the origins of Conflab's own page. clean: takes private things out of a text.
// passOver: (dir) => keeps the packages that will be installed there out of the project's changes.
export async function startProjectRun({ root, env = process.env, parents, clean = (s) => s, passOver = async () => {} }) {
  const helper = await fsp.readFile(new URL('./preview-helper.js', import.meta.url));
  // Without what is for Conflab or Claude Code only: the project's code gets this.
  const childEnv = { ...Object.fromEntries(Object.entries(cleanEnv(env)).filter(([k]) => !/^(?:CLAUDE_CODE_OAUTH_TOKEN|ELECTRON_RUN_AS_NODE)$/i.test(k))),
    BROWSER: 'none', NO_COLOR: '1', FORCE_COLOR: '0', NO_UPDATE_NOTIFIER: '1' };
  let now = { state: 'off' };     // off, installing, starting, on, failed
  const children = new Set();     // all that was started here and not ended yet
  let turn = 0;                   // goes up with every start and stop: what belongs to an earlier one does nothing more
  let closed = false;
  let log = '';
  let line = '';                  // the last one, not whole yet
  let heardAt = 0;
  let said = [];                  // the addresses that were named
  let target = null;              // the site's port
  let port = null;

  const note = (text) => { for (const a of addressesIn(text)) if (said.length < 50 && !said.some((o) => o.port === a.port)) said.push(a); };
  const heard = (text) => {
    const plain = text.replace(COLOURS, '').replace(/\r(?!\n)/g, '\n');
    log = (log + plain).slice(-LOG_MAX);
    heardAt = Date.now();
    line += plain;
    const end = line.lastIndexOf('\n') + 1;
    note(line.slice(0, end));
    line = line.slice(end).slice(-LOG_MAX);
  };
  const fresh = () => { log = ''; line = ''; said = []; };
  // Starts it, and resolves when it has ended: with its code, or null when it could not be started.
  function begin(file, args, cwd) {
    // npm is a .cmd file on Windows, which only cmd starts. Every word is one of siteIn's.
    const win = process.platform === 'win32';
    const [program, list] = win ? [path.win32.join(envValue(env, 'SYSTEMROOT', 'win32') || 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`]] : [file, args];
    const c = startProgram(program, list, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: win });
    if (!children.size && !process.listeners('exit').includes(lastly)) process.on('exit', lastly);
    children.add(c);
    const at = turn;
    for (const s of [c.stdout, c.stderr]) s.setEncoding('utf8').on('data', (text) => { if (at === turn) heard(text); });
    return new Promise((resolve) => {
      c.on('error', () => { children.delete(c); resolve(null); });
      // What it leaves behind goes with it. Windows has no way to find that once the first one is gone.
      c.on('exit', (code) => { if (!win) killTree(c, 'SIGKILL', env); setTimeout(() => children.delete(c), 100).unref(); resolve(code ?? 1); });
    });
  }
  const failed = (error) => { target = null; now = { ...now, state: 'failed', error }; };
  const CHANGED = 'What this project starts has changed just now. Look at the command again.';

  async function run(site, mine) {
    const over = () => closed || mine !== turn;
    const cwd = path.join(root, site.dir);
    const [tool, ...words] = site.commands.at(-1).run;
    const file = await findProgram(tool, childEnv);
    if (over()) return;
    if (!file) {
      failed(tool === 'npm' ? 'This computer has no npm, which this project needs to run. It comes with Node.js: install that from nodejs.org, then open Conflab again.'
        : `This project uses ${tool}, which this computer does not have. Install ${tool}, then open Conflab again.`);
      return;
    }
    for (const { run: install } of site.commands.slice(0, -1)) {
      now = { state: 'installing', dir: site.dir };
      await passOver(site.dir);
      if (over()) return;
      const code = await begin(file, install.slice(1), cwd);
      if (over()) return;
      if (code !== 0) { failed(`The project's packages could not be installed ("${install.join(' ')}" stopped with an error).`); return; }
      // That took a while, in which another person's change can have come in.
      const again = await siteIn(root, site.dir);
      if (over()) return;
      if (JSON.stringify(again?.commands.at(-1)) !== JSON.stringify(site.commands.at(-1))) { failed(CHANGED); return; }
    }
    now = { state: 'starting', dir: site.dir };
    fresh();
    let ended = false;
    begin(file, words, cwd).then(() => {
      ended = true;
      if (!over()) failed(now.state === 'on' ? 'The project stopped running.' : 'The project stopped before it showed a page.');
    });
    const began = Date.now();
    let other = null;              // what answered, though not with a page: { address, at }
    while (!ended && !over()) {
      if (line && Date.now() - heardAt > 500) note(line);
      let found = null;
      for (const address of said) {
        const page = await probe(address);
        if (ended || over()) return;
        if (page) { found = address; break; }
        if (page === false) other ??= { address, at: Date.now() };
      }
      if (!found && other && Date.now() - other.at > PAGE_MS) found = other.address;
      if (found) {
        target = found.port;
        now = { state: 'on', dir: site.dir, address: `http://localhost:${target}${found.path}`, frame: `http://${HOST}:${port}`, path: found.path };
        return;
      }
      if (Date.now() - began > START_MS) {
        stop();
        now = { state: 'failed', dir: site.dir, error: 'The project runs, but Conflab saw no address of a page in what it says. So it was stopped.' };
        return;
      }
      await new Promise((r) => { setTimeout(r, 250); });
    }
  }

  // Ends all that was started here, and all that those started.
  const endAll = () => Promise.all([...children].map(async (c) => {
    const gone = running(c) ? new Promise((resolve) => { c.on('exit', resolve); }) : Promise.resolve();
    killTree(c, 'SIGTERM', env);
    let timer;
    await Promise.race([gone, new Promise((r) => { timer = setTimeout(r, 2000); })]);
    clearTimeout(timer);
    if (process.platform !== 'win32') killTree(c, 'SIGKILL', env);
  }));
  function stop() {
    turn++;
    target = null;
    now = { state: 'off' };
    return endAll();
  }
  // Conflab itself ends without a close, as on a second Ctrl+C.
  const lastly = () => { for (const c of children) killTree(c, 'SIGKILL', env); };

  // ---- the site's address here ----
  const mine = (origin) => origin === `http://${HOST}:${port}`;
  // Another website that is open in a browser must get nothing of it. A frame is held by frame-ancestors.
  function allowed(req) {
    const { host, origin, 'sec-fetch-site': from, 'sec-fetch-dest': dest } = req.headers;
    if (host !== `${HOST}:${port}` || (origin !== undefined && !mine(origin))) return false;
    // An older browser does not say where a request comes from.
    if (from === undefined) return !req.headers.referer || req.headers.referer.startsWith(`http://${HOST}:${port}/`);
    return from === 'same-origin' || from === 'none' || dest === 'iframe';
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
      const helped = page && !h['content-encoding'] && /^text\/html/i.test(h['content-type'] ?? '') && req.method === 'GET';
      if (helped) { delete h['content-length']; delete h.etag; }
      res.writeHead(back.statusCode, h);
      // Now, not with the first data: a page can wait for that.
      res.flushHeaders();
      (helped ? back.pipe(withHelper()) : back).pipe(res);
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
      const mine = ++turn;
      const over = () => closed || mine !== turn;
      const same = (await findSites(root)).find((s) => JSON.stringify(s) === JSON.stringify({ dir: site?.dir, commands: site?.commands }));
      if (!same) throw new ConflabError('changed', CHANGED);
      if (over()) return;
      target = null;
      now = { state: 'starting', dir: same.dir };
      await endAll();
      if (over()) return;
      fresh();
      run(same, mine).catch((err) => { if (!over()) failed(clean(err.message)); });
    },
    async close() {
      closed = true;
      await stop();
      process.off('exit', lastly);
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
    },
  };
}
