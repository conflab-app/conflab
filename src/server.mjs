// The local page's server: static files, the API and server-sent events, on 127.0.0.1 only.
// Every request must name this server in its Host header (no DNS rebinding) and, when it
// carries an Origin, come from this server's own page (no cross-site requests). The API needs
// the per-run token, which only the URL printed in the terminal holds.
import { cursor, changeFor } from '../public/session.js';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConflabError } from './errors.mjs';
import { startPreviews } from './previews.mjs';
import { startProjectRun } from './project-run.mjs';
import { passOverPackages } from './codesync.mjs';

const HOST = '127.0.0.1';
const PORT_TRIES = 20;
const BODY_MAX = 1024 * 1024;
// A pasted image travels as base64 text, a third bigger than the image itself.
const IMAGE_BODY_MAX = 8 * 1024 * 1024;
const DRAIN_MAX = 16 * 1024 * 1024;
const KEEP_ALIVE_MS = 20000;
// A page that stops reading its event stream (a sleeping laptop, a stuck tab) would make
// the server buffer every view without end; past this much unsent, it is dropped and its
// EventSource reconnects and gets the whole view again.
const SSE_BACKLOG_MAX = 4 * 1024 * 1024;
const DEFAULT_PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// previews: the only other address the page may show something from (previews.mjs).
// site: the running project's, for a frame only (project-run.mjs).
const policy = (previews = '', site = '') => "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
  + `img-src 'self' data:${previews}; font-src 'self';${previews && ` frame-src${previews}${site};`} base-uri 'none'; form-action 'none'`;
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': policy(),
  'X-Frame-Options': 'DENY',
};

// The only files ever served, by exact request path. Nothing from the URL reaches the file system.
const STATIC = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/preview.js', { file: 'preview.js', type: 'text/javascript; charset=utf-8' }],
  ['/session.js', { file: 'session.js', type: 'text/javascript; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/render.js', { file: 'render.js', type: 'text/javascript; charset=utf-8' }],
  ['/text.js', { file: 'text.js', type: 'text/javascript; charset=utf-8' }],
  ['/style.css', { file: 'style.css', type: 'text/css; charset=utf-8' }],
  ['/dm-sans.woff2', { file: 'dm-sans.woff2', type: 'font/woff2' }],
  ['/logo-light.svg', { file: 'logo-light.svg', type: 'image/svg+xml' }],
  ['/logo-dark.svg', { file: 'logo-dark.svg', type: 'image/svg+xml' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
  ['/favicon.ico', { file: 'favicon.ico', type: 'image/x-icon' }],
]);

const str = (v) => (typeof v === 'string' ? v : undefined);

// Check the page's destination before dispatch. The engine captures that
// same scope synchronously and verifies it again when the action runs.
const scoped = (action) => (engine, body) => {
  engine.checkScope(body);
  return action(engine, body);
};

// POST /api/... -> the engine call, given the parsed body.
const ACTIONS = new Map([
  // The first prompt rides along (D1): a first prompt that could not be shared comes back as
  // `firstPrompt` beside the view.
  ['/api/session/start', (e, b) => e.startSession(str(b.title), b.prompt == null ? undefined : str(b.prompt) ?? '', { share: str(b.share), mine: str(b.mine) })],
  ['/api/session/start/stop', (e) => e.stopStart()],
  ['/api/session/join', (e, b) => e.joinSession(str(b.id), { same: b.same === true, name: str(b.name), mine: str(b.mine) })],
  ['/api/prompt', scoped((e, b) => e.sendPrompt(str(b.text)))],
  ['/api/stop', (e, b) => e.stop(b)],
  // files: only these of the changed files; without it, all.
  ['/api/review', scoped((e, b) => e.reviewWork(b.files))],
  ['/api/review/close', (e, b) => { e.closeReview(b); }],
  ['/api/publish', scoped((e, b) => e.publishWork(b.review))],
  ['/api/keep', scoped((e, b) => e.keepHere(b.files))],
  ['/api/keep/stop', scoped((e, b) => e.stopKeeping(b.name))],
  ['/api/pass', scoped((e, b) => e.pass(str(b.to), b.note))],
  ['/api/request', scoped((e) => e.request())],
  ['/api/request/cancel', scoped((e) => e.cancelRequest())],
  ['/api/decline', scoped((e, b) => e.decline(str(b.person)))],
  ['/api/take', scoped((e) => e.takeControl())],
  // Points at a file of an answer in the computer's file window; the engine checks which.
  ['/api/show', (e, b) => e.showFile(b)],
  // Suggestions, checks, the Decisions list, and reading an outside chat for it. Each has the sessionId in its body, which the
  // engine checks: they need no control, so a pass meanwhile does not matter.
  ['/api/suggest', (e, b) => e.suggest(b)],
  ['/api/suggest/end', (e, b) => e.endSuggestion(b)],
  ['/api/check/ask', (e, b) => e.askCheck(b)],
  ['/api/check/answer', (e, b) => e.answerCheck(b)],
  ['/api/check/close', (e, b) => e.closeCheck(b)],
  ['/api/decisions/add', (e, b) => e.addDecisions(b)],
  ['/api/decisions/edit', (e, b) => e.editDecision(b)],
  ['/api/decisions/remove', (e, b) => e.removeDecision(b)],
  ['/api/decisions/restore', (e, b) => e.restoreDecision(b)],
  ['/api/decisions/admit', (e, b) => e.admitDecision(b)],
  ['/api/outside/read', (e, b) => e.readOutside(b)],
  ['/api/outside/stop', (e, b) => e.stopOutside(b)],
  ['/api/set-aside', scoped((e) => e.setAside())],
  ['/api/bring-back', scoped((e) => e.bringBack())],
  ['/api/leftover', (e, b) => e.answerLeftover(b.id, b.mine)],
  ['/api/seen', scoped((e, b) => e.markSeen(b.seq))],
  ['/api/ai', (e, b) => e.setTool(b.tool)],
  ['/api/ai/check', (e) => e.checkForChatGPT()],
  ['/api/ai/sign-in', (e, b) => e.startSignIn(b.tool, str(b.account) || null)],
  ['/api/ai/sign-in/cancel', (e, b) => e.cancelSignIn(b.tool)],
  ['/api/ai/sign-out', (e, b) => e.signOut(str(b.account) || null)],
  ['/api/ai/sign-out/note', (e) => e.signOutNoteSeen()],
  ['/api/ai/first-time', (e) => e.firstTimeSeen()],
  ['/api/model', (e, b) => e.setModel(b.model)],
  ['/api/claude/pay', (e, b) => e.setClaudePay(b.pay)],
  // The page is in view again. Answered at once: what is found out comes as any change does.
  ['/api/focus', (e) => { e.focused(); }],
  ['/api/public/accept', (e) => e.acceptPublic()],
  ['/api/public/told', (e) => e.publicTold()],
  ['/api/trust/told', (e) => e.trustTold()],
  ['/api/invite/done', (e, b) => e.inviteDone(b.n)],
  ['/api/look', (e, b) => { e.chooseLook(b.look); }],
  ['/api/update/dismiss', (e, b) => e.dismissUpdate(str(b.version))],
  // The project itself, running (project-run.mjs): only on this person's click, and only what the page showed.
  ['/api/site/start', (e, b, site) => site.start(b)],
  ['/api/site/stop', (e, b, site) => site.stop()],
  ['/api/overview/check', (e) => e.requestOverview()],
  ['/api/image', scoped(async (e, b) => ({ image: await e.saveImage(str(b.type), str(b.data)) }))],
]);

class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
function tokenMatches(given, token) {
  if (typeof given !== 'string' || !given) return false;
  return crypto.timingSafeEqual(digest(given), digest(token));
}

function send(res, status, body, headers = {}) {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, value, headers = {}) {
  send(res, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
}

// details: what Git or this computer said, for the page to keep behind "Details".
// more: `unshared`, what a start would share that only this computer has (codesync.unshared); `name`, the name
// somebody in the session has already; `own`, the person's own files in the folder (codesync.ownFiles).
function sendError(res, status, code, message, headers, details, { unshared, name, own } = {}) {
  sendJson(res, status, { ok: false, error: { code, message, ...(details ? { details } : {}), ...(unshared ? { unshared } : {}), ...(own ? { own } : {}), ...(typeof name === 'string' ? { name } : {}) } }, headers);
}

// The body as an object. Read only after the Host, Origin and token checks passed.
function readBody(req, max = BODY_MAX) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') {
      reject(new HttpError(415, 'bad-type', 'Send JSON.', { Connection: 'close' }));
      req.resume();
      return;
    }
    const tooBig = () => new HttpError(413, 'too-big', 'That is too much to send at once.', { Connection: 'close' });
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > DRAIN_MAX) {
      reject(tooBig());
      req.destroy();
      return;
    }
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > DRAIN_MAX) { req.destroy(); reject(tooBig()); return; }
      if (size > max) { over = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('error', () => reject(new HttpError(400, 'bad-request', 'The request was cut off.')));
    req.on('end', () => {
      if (over) { reject(tooBig()); return; }
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') { resolve({}); return; }
      let value;
      try { value = JSON.parse(text); } catch { reject(new HttpError(400, 'bad-json', 'That was not valid JSON.')); return; }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        reject(new HttpError(400, 'bad-json', 'Send a JSON object.'));
        return;
      }
      resolve(value);
    });
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => { server.off('listening', onListening); reject(err); };
    const onListening = () => { server.off('error', onError); resolve(server.address().port); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ host: HOST, port, exclusive: true });
  });
}

export async function startServer({ engine, port = 4747, token = crypto.randomBytes(24).toString('hex'), publicDir = DEFAULT_PUBLIC }) {
  if (typeof token !== 'string' || token.length < 16) throw new TypeError('startServer needs a token of at least 16 characters');
  let actualPort = null;
  const parents = () => [HOST, 'localhost'].map((h) => `http://${h}:${actualPort}`);
  const shows = typeof engine.previewOf === 'function';
  const previews = shows ? await startPreviews({ root: engine.root, parents }) : null;
  const site = shows ? await startProjectRun({ root: engine.root, env: engine.env, parents, clean: (text) => technical(text) ?? '',
    passOver: (dir) => engine.enqueue(() => passOverPackages(engine.root, dir)) }) : null;
  const clients = new Set();

  const write = (res, chunk) => {
    if (res.writableLength > SSE_BACKLOG_MAX) {
      clients.delete(res);
      res.destroy();
      return;
    }
    res.write(chunk);
  };
  const broadcast = (event) => (data) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of [...clients]) write(res, chunk);
  };
  const cursors = new WeakMap();
  const onChange = (view) => {
    for (const res of clients) {
      const change = changeFor(view, cursors.get(res));
      write(res, `event: change\ndata: ${JSON.stringify(change)}\n\n`);
      cursors.set(res, cursor(view.session));
    }
  };
  const onLive = broadcast('live');
  engine.on('change', onChange);
  engine.on('live', onLive);
  const keepAlive = setInterval(() => { for (const res of [...clients]) write(res, ': keep-alive\n\n'); }, KEEP_ALIVE_MS);
  keepAlive.unref();

  const message = (err) => (typeof engine.shown === 'function' ? engine.shown(err) : err.message);
  // What Git or this computer said, for Details.
  const DETAILS_MAX = 4000;
  const technical = (text) => (text && typeof engine.shown === 'function' ? engine.shown(new Error(text), DETAILS_MAX) || null : null);

  async function handle(req, res) {
    const host = String(req.headers.host ?? '').toLowerCase();
    if (host !== `${HOST}:${actualPort}` && host !== `localhost:${actualPort}`) {
      throw new HttpError(403, 'forbidden', 'Open Conflab from the link printed in your terminal.');
    }
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${HOST}:${actualPort}` && origin !== `http://localhost:${actualPort}`) {
      throw new HttpError(403, 'forbidden', 'Open Conflab from the link printed in your terminal.');
    }

    const raw = req.url ?? '';
    const q = raw.indexOf('?');
    const pathname = q < 0 ? raw : raw.slice(0, q);
    const query = new URLSearchParams(q < 0 ? '' : raw.slice(q + 1));

    const file = STATIC.get(pathname);
    if (file) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      let body;
      try {
        body = await fsp.readFile(path.join(publicDir, file.file));
      } catch {
        throw new HttpError(404, 'not-found', 'Not found.');
      }
      send(res, 200, body, { 'Content-Type': file.type, ...(previews && pathname === '/' ? { 'Content-Security-Policy': policy(` ${previews.origin}`, ` ${site.origin}`) } : {}) });
      return;
    }

    const isEvents = pathname === '/api/events';
    const isHistory = pathname === '/api/history';
    const isDiff = pathname === '/api/diff';
    const isReviewDiff = pathname === '/api/review/diff';
    const isWhy = pathname === '/api/why';
    const isOverview = pathname === '/api/overview';
    const isFiles = pathname === '/api/files';
    const isPreview = pathname === '/api/preview' && previews !== null;
    const isSite = pathname === '/api/site' && site !== null;
    const action = site || !pathname.startsWith('/api/site/') ? ACTIONS.get(pathname) : undefined;
    if (!isEvents && !isHistory && !isDiff && !isReviewDiff && !isWhy && !isOverview && !isFiles && !isPreview && !isSite && !action && pathname !== '/api/state') throw new HttpError(404, 'not-found', 'Not found.');

    const given = req.headers['x-conflab-token'] ?? (isEvents ? query.get('t') : undefined);
    if (!tokenMatches(given, token)) {
      throw new HttpError(401, 'no-token', 'Open Conflab from the link printed in your terminal.');
    }

    if (pathname === '/api/state') {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      sendJson(res, 200, { ok: true, view: engine.view() });
      return;
    }

    if (isHistory) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      const page = engine.history(query.get('sessionId'), Number(query.get('version')), Number(query.get('before')));
      sendJson(res, 200, { ok: true, ...page });
      return;
    }

    // The project picture (spec B4): its own endpoint, as it can be large and changes rarely.
    if (isOverview) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      sendJson(res, 200, { ok: true, overview: engine.overviewData() });
      return;
    }

    // What a reply changed, read from this computer's own repository; the engine checks that
    // the commit and file are a reply's before anything reaches git.
    if (isDiff) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      const text = await engine.diff(query.get('commit') ?? undefined, query.get('file') ?? undefined);
      send(res, 200, text, { 'Content-Type': 'text/plain; charset=utf-8' });
      return;
    }

    // The recorded message and answer behind such a change.
    if (isWhy) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      sendJson(res, 200, { ok: true, why: await engine.why(query.get('commit') ?? undefined) });
      return;
    }

    // The same for what the open review would share; the engine answers for nothing else.
    if (isReviewDiff) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      const [tree, file, commit] = ['tree', 'file', 'commit'].map((k) => query.get(k) ?? undefined);
      send(res, 200, await engine.reviewDiff({ tree, file, commit }), { 'Content-Type': 'text/plain; charset=utf-8' });
      return;
    }

    // What an answer made that can be looked at, and where: see previews.mjs.
    if (isPreview) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      const { sha, files } = await engine.previewOf(query.get('commit') ?? undefined);
      sendJson(res, 200, { ok: true, preview: sha ? await previews.open(sha, files, { internet: query.get('internet') === '1' }) : null });
      return;
    }

    // What of the project can be started, and how that goes.
    if (isSite) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      sendJson(res, 200, { ok: true, site: await site.status() });
      return;
    }

    // Which files of the answers are in the folder: those have a "Show in folder".
    if (isFiles) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      sendJson(res, 200, { ok: true, files: await engine.filesHere() });
      return;
    }

    if (isEvents) {
      if (req.method !== 'GET') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'GET' });
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
      const initial = engine.view();
      res.write(`event: change\ndata: ${JSON.stringify(initial)}\n\n`);
      cursors.set(res, cursor(initial.session));
      clients.add(res);
      const drop = () => clients.delete(res);
      req.on('close', drop);
      res.on('close', drop);
      return;
    }

    if (req.method !== 'POST') throw new HttpError(405, 'bad-method', 'Not allowed.', { Allow: 'POST' });
    const body = await readBody(req, pathname === '/api/image' ? IMAGE_BODY_MAX : BODY_MAX);
    const out = await action(engine, body, site);
    if (out && typeof out.image === 'string') { sendJson(res, 200, { ok: true, image: out.image }); return; }
    if (out && Array.isArray(out.entries)) { sendJson(res, 200, { ok: true, entries: out.entries }); return; }
    const { firstPrompt, ...view } = out ?? engine.view();
    sendJson(res, 200, firstPrompt ? { ok: true, view, firstPrompt } : { ok: true, view });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (err instanceof HttpError) {
        sendError(res, err.status, err.code, err.message, err.headers);
      } else if (err instanceof ConflabError) {
        sendError(res, 409, err.code, message(err), {}, technical(err.detail?.technical || err.detail?.stderr), err.detail);
      } else {
        console.error(err?.stack ?? err);
        sendError(res, 500, 'internal', 'Something unexpected went wrong in Conflab. Try again. If it stays, close Conflab and open it again.', {}, technical(err?.message));
      }
    });
  });
  server.on('clientError', (err, socket) => { socket.destroy(); });

  const cleanup = () => {
    clearInterval(keepAlive);
    engine.off('change', onChange);
    engine.off('live', onLive);
  };

  // A port in use, or one this computer does not allow (below 1024 without admin rights,
  // or reserved on Windows), is skipped for the next one.
  const first = port;
  const skippable = (err) => err?.code === 'EADDRINUSE' || err?.code === 'EACCES';
  for (let attempt = 0; ; attempt++) {
    try {
      actualPort = await listen(server, port);
      break;
    } catch (err) {
      if (!skippable(err) || port === 0 || attempt >= PORT_TRIES || port >= 65535) {
        cleanup();
        await previews?.close();
        await site?.close();
        if (skippable(err)) {
          const which = first === port ? `Port ${port} is` : `Ports ${first} to ${port} are all`;
          throw new ConflabError('port-busy', `${which} in use or not allowed on this computer. Start Conflab with --port <another number, 1024 or above>.`);
        }
        throw err;
      }
      port += 1;
    }
  }

  let closing = null;
  return {
    url: `http://${HOST}:${actualPort}/?t=${token}`,
    port: actualPort,
    token,
    close() {
      if (closing) return closing;
      cleanup();
      closing = new Promise((resolve) => {
        server.close(() => resolve(Promise.all([previews?.close(), site?.close()])));
        for (const res of clients) res.end();
        clients.clear();
        server.closeAllConnections?.();
      });
      return closing;
    },
  };
}
