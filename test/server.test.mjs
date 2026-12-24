import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { git } from '../src/git.mjs';
import { ConflabError } from '../src/errors.mjs';
import { Engine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { launch } from '../src/launch.mjs';
import { ALREADY_RUNNING } from '../src/lock.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// A reason to skip the refused-port test when an ordinary Linux user may open port 1020 (in a
// container, ip_unprivileged_port_start is often 0), else false; also false when it cannot be read.
const LOW_PORT_OPEN = await (async () => {
  const text = await fsp.readFile('/proc/sys/net/ipv4/ip_unprivileged_port_start', 'utf8').catch(() => '');
  const start = Number.parseInt(text, 10);
  return Number.isInteger(start) && start <= 1020
    ? `this computer lets an ordinary user open port 1020 (ip_unprivileged_port_start is ${start}), as a container may`
    : false;
})();
const FAKE = path.join(HERE, 'helpers', 'fake-claude.mjs');
const BIN = path.join(HERE, '..', 'bin', 'conflab.mjs');
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'";

// A raw HTTP request, so Host, Origin and odd paths go out exactly as written.
function request(port, { method = 'GET', path: p = '/', headers = {}, body, setHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers, setHost, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

// A POST of JSON with the token, as the page sends it.
const post = (srv, p, data = {}, headers = {}) => request(srv.port, {
  method: 'POST', path: p, body: JSON.stringify(data),
  headers: { 'Content-Type': 'application/json', 'X-Conflab-Token': srv.token, ...headers },
});

// Reads server-sent events from an open response body, one at a time.
function eventReader(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  return {
    async next() {
      for (;;) {
        const end = buf.indexOf('\n\n');
        if (end >= 0) {
          const block = buf.slice(0, end);
          buf = buf.slice(end + 2);
          const lines = block.split('\n').filter((l) => !l.startsWith(':'));
          if (!lines.length) continue; // a comment (keep-alive)
          const ev = { event: 'message', data: '' };
          for (const l of lines) {
            if (l.startsWith('event: ')) ev.event = l.slice(7);
            else if (l.startsWith('data: ')) ev.data += l.slice(6);
          }
          return { event: ev.event, data: JSON.parse(ev.data) };
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('event stream ended');
        buf += decoder.decode(value, { stream: true });
      }
    },
    cancel: () => reader.cancel().catch(() => {}),
  };
}

describe('server', () => {
  let world;
  let A;
  let B;
  let sa;
  let sb;
  let publicDir;

  before(async () => {
    world = await makeWorld(['Karl', 'Tobias']);
    const env = (i) => ({ ...process.env, FAKE_CLAUDE_LOG: path.join(world.base, `claude-${i}.jsonl`) });
    A = new Engine({ root: world.clones[0], claudePath: FAKE, env: env(0) });
    B = new Engine({ root: world.clones[1], claudePath: FAKE, env: env(1) });
    await A.init();
    await B.init();
    // Stand-in page files (the real ones are Task 9's), plus one file that must never be served.
    publicDir = path.join(world.base, 'public');
    await fsp.mkdir(publicDir);
    await fsp.writeFile(path.join(publicDir, 'index.html'), '<!doctype html><title>Conflab</title>\n');
    await fsp.writeFile(path.join(publicDir, 'app.js'), 'console.log(1);\n');
    await fsp.writeFile(path.join(publicDir, 'style.css'), 'body {}\n');
    await fsp.writeFile(path.join(publicDir, 'render.js'), 'export const x = 1;\n');
    await fsp.writeFile(path.join(publicDir, 'text.js'), 'export const y = 1;\n');
    await fsp.writeFile(path.join(publicDir, 'secret.txt'), 'secret\n');
    for (const f of ['logo-light.svg', 'logo-dark.svg', 'favicon.svg']) {
      await fsp.writeFile(path.join(publicDir, f), `<svg xmlns="http://www.w3.org/2000/svg"><title>${f}</title></svg>\n`);
    }
    await fsp.writeFile(path.join(publicDir, 'favicon.ico'), Buffer.from([0, 0, 1, 0, 1, 0]));
    sa = await startServer({ engine: A, port: 0, publicDir });
    sb = await startServer({ engine: B, port: 0, publicDir });
  });

  after(async () => {
    await sa?.close();
    await sb?.close();
    for (const e of [A, B]) e?.close();
    for (const e of [A, B]) await e?.idle().catch(() => {});
    await world?.cleanup();
  });

  test('url, port and token', () => {
    assert.ok(sa.port > 0);
    assert.match(sa.token, /^[0-9a-f]{48}$/);
    assert.equal(sa.url, `http://127.0.0.1:${sa.port}/?t=${sa.token}`);
    assert.notEqual(sa.token, sb.token);
  });

  test('GET / needs no token and has the security headers', async () => {
    const r = await request(sa.port, { path: '/' });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /^text\/html/);
    assert.match(r.text, /<title>Conflab<\/title>/);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    // The previews and the running project have an address each (previews.mjs, project-run.mjs); nothing else is let in.
    const [, previews, site] = /frame-src (http:\/\/127\.0\.0\.1:\d+) (http:\/\/127\.0\.0\.1:\d+);/.exec(r.headers['content-security-policy']);
    assert.equal(r.headers['content-security-policy'], CSP.replace("img-src 'self' data:; font-src 'self';", `img-src 'self' data: ${previews}; font-src 'self'; frame-src ${previews} ${site};`));
    assert.equal(new Set([previews, site, `http://127.0.0.1:${sa.port}`]).size, 3);
    const js = await request(sa.port, { path: '/app.js' });
    assert.equal(js.status, 200);
    assert.match(js.headers['content-type'], /^text\/javascript/);
    assert.equal(js.headers['content-security-policy'], CSP);
    const css = await request(sa.port, { path: '/style.css' });
    assert.equal(css.status, 200);
    assert.match(css.headers['content-type'], /^text\/css/);
    const render = await request(sa.port, { path: '/render.js' });
    assert.equal(render.status, 200);
    assert.match(render.headers['content-type'], /^text\/javascript/);
    assert.match(render.text, /export const x/);
    assert.equal((await request(sb.port, { path: '/text.js' })).text, 'export const y = 1;\n');
  });

  test('the brand files are served with their own types and no token', async () => {
    for (const f of ['logo-light.svg', 'logo-dark.svg', 'favicon.svg']) {
      const r = await request(sa.port, { path: `/${f}` });
      assert.equal(r.status, 200, f);
      assert.equal(r.headers['content-type'], 'image/svg+xml', f);
      assert.equal(r.headers['content-security-policy'], CSP, f);
      assert.equal(r.headers['x-content-type-options'], 'nosniff', f);
      assert.ok(r.text.includes(`<title>${f}</title>`), f);
    }
    const ico = await request(sa.port, { path: '/favicon.ico' });
    assert.equal(ico.status, 200);
    assert.equal(ico.headers['content-type'], 'image/x-icon');
    // The page's CSP lets these load: images come from 'self'.
    assert.match(CSP, /img-src 'self'/);
  });

  test('history requires an authenticated GET for the current session', async () => {
    const path = '/api/history?sessionId=other&version=1&before=2';
    const headers = { 'X-Conflab-Token': sa.token };
    assert.equal((await request(sa.port, { path })).status, 401);
    assert.equal((await request(sa.port, { path, method: 'POST', headers })).status, 405);
    assert.equal((await request(sa.port, { path, headers })).status, 409);
  });

  test('GET /api/state is 401 without the token, 200 with the header', async () => {
    const none = await request(sa.port, { path: '/api/state' });
    assert.equal(none.status, 401);
    assert.equal(none.json.ok, false);
    assert.equal(none.headers['cache-control'], 'no-store');
    const wrong = await request(sa.port, { path: '/api/state', headers: { 'X-Conflab-Token': 'x'.repeat(48) } });
    assert.equal(wrong.status, 401);
    const inQuery = await request(sa.port, { path: `/api/state?t=${sa.token}` });
    assert.equal(inQuery.status, 401, 'the query token is for the event stream only');
    const ok = await request(sa.port, { path: '/api/state', headers: { 'X-Conflab-Token': sa.token } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.view.me.id, 'karl');
    const other = await request(sa.port, { path: '/api/state', headers: { 'X-Conflab-Token': sb.token } });
    assert.equal(other.status, 401, "another clone's token does not work here");
  });

  test('a foreign or missing Host header is 403 (DNS rebinding)', async () => {
    for (const host of ['evil.example', `evil.example:${sa.port}`, `127.0.0.1:${sa.port + 1}`, '127.0.0.1', `127.0.0.1.evil.example:${sa.port}`]) {
      const page = await request(sa.port, { path: '/', headers: { Host: host } });
      assert.equal(page.status, 403, host);
      const api = await request(sa.port, { path: '/api/state', headers: { Host: host, 'X-Conflab-Token': sa.token } });
      assert.equal(api.status, 403, host);
    }
    // Node itself answers 400 to an HTTP/1.1 request without Host; either way it is refused.
    const missing = await request(sa.port, { path: '/', setHost: false });
    assert.ok([400, 403].includes(missing.status), String(missing.status));
    for (const host of [`localhost:${sa.port}`, `LOCALHOST:${sa.port}`, `127.0.0.1:${sa.port}`]) {
      assert.equal((await request(sa.port, { path: '/', headers: { Host: host } })).status, 200, host);
    }
  });

  test('a cross-site Origin is 403, even with the token', async () => {
    for (const origin of ['http://evil.example', 'null', `http://127.0.0.1:${sa.port + 1}`, `https://127.0.0.1:${sa.port}`]) {
      const r = await post(sa, '/api/request', {}, { Origin: origin });
      assert.equal(r.status, 403, origin);
      const s = await request(sa.port, { path: '/api/state', headers: { Origin: origin, 'X-Conflab-Token': sa.token } });
      assert.equal(s.status, 403, origin);
    }
    const same = await request(sa.port, { path: '/api/state', headers: { Origin: `http://localhost:${sa.port}`, 'X-Conflab-Token': sa.token } });
    assert.equal(same.status, 200);
  });

  test('only the fixed page files are served', async () => {
    const paths = [
      '/../package.json', '/src/engine.mjs', '/secret.txt', '/index.html', '/%2e%2e/package.json',
      '/..%2fpackage.json', '/..%5cpackage.json', '/..\\package.json', '/C:/Windows/win.ini',
      '/C:%5cWindows%5cwin.ini', '//etc/passwd', '/app.js/', '/APP.JS', '/app.js%00', '/public/app.js',
      '/api', '/api/', '/api/nothing',
    ];
    for (const p of paths) {
      const r = await request(sa.port, { path: p, headers: { 'X-Conflab-Token': sa.token } });
      assert.equal(r.status, 404, p);
      assert.ok(!r.text.includes('secret') && !r.text.includes('"name"'), p);
    }
    const postPage = await request(sa.port, { method: 'POST', path: '/', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.notEqual(postPage.status, 200);
    const getAction = await request(sa.port, { path: '/api/request', headers: { 'X-Conflab-Token': sa.token } });
    assert.notEqual(getAction.status, 200);
  });

  test('a page file that is missing is 404, not an error with a path', async () => {
    const empty = path.join(world.base, 'empty-public');
    await fsp.mkdir(empty);
    const s = await startServer({ engine: A, port: 0, publicDir: empty });
    try {
      const r = await request(s.port, { path: '/' });
      assert.equal(r.status, 404);
      assert.ok(!r.text.includes(world.base));
    } finally {
      await s.close();
    }
  });

  test('POST /api/session/start returns the view with the new session', async () => {
    const r = await post(sa, '/api/session/start', { title: 'T' });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.view.session.id, 't');
    assert.equal(r.json.view.session.iAmHolder, true);
  });

  test('POST /api/prompt from someone without control is 409 not-allowed', async () => {
    const join = await post(sb, '/api/session/join', { id: 't' });
    assert.equal(join.status, 200);
    assert.equal(join.json.view.session.id, 't');
    const r = await post(sb, '/api/prompt', { sessionId: 't', stint: 1, text: 'hello' });
    assert.equal(r.status, 409);
    assert.deepEqual(Object.keys(r.json).sort(), ['error', 'ok']);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error.code, 'not-allowed');
    assert.deepEqual(Object.keys(r.json.error).sort(), ['code', 'message']);
    assert.equal(typeof r.json.error.message, 'string');
  });

  test('a stale tab or missing scope cannot send, pass, stop or mark another conversation seen', async () => {
    for (const route of ['prompt', 'pass', 'stop', 'seen', 'image', 'review', 'publish']) {
      for (const scope of [{}, { sessionId: 'wrong', stint: 1 }, { sessionId: 't', stint: 2 }]) {
        const r = await post(sa, '/api/' + route, { ...scope, text: 'other draft', to: 'tobias', seq: 1 });
        assert.equal(r.status, 409, route);
        assert.equal(r.json.error.code, 'session-changed', route);
      }
    }
  });

  test('POST /api/claude/pay sets how I pay for Claude; anything but the two choices is 409 bad-input', async () => {
    const r = await post(sa, '/api/claude/pay', { pay: 'api' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.view.claudePay, r.json.view.claudeMismatch], ['api', 'claude-on-subscription']);
    const bad = await post(sa, '/api/claude/pay', { pay: 'free' });
    assert.equal(bad.status, 409);
    assert.equal(bad.json.error.code, 'bad-input');
    const back = await post(sa, '/api/claude/pay', { pay: 'subscription' });
    assert.deepEqual([back.json.view.claudePay, back.json.view.claudeProblem], ['subscription', null]);
  });

  test('the routes for my AI need the token and return the view; what a terminal cannot do is refused with a sentence', async () => {
    for (const route of ['/api/ai', '/api/ai/sign-in', '/api/ai/sign-in/cancel', '/api/ai/sign-out', '/api/ai/sign-out/note', '/api/ai/first-time', '/api/leftover']) {
      const noToken = await request(sa.port, { method: 'POST', path: route, headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(noToken.status, 401, route);
      assert.equal((await request(sa.port, { path: route, headers: { 'X-Conflab-Token': sa.token } })).status, 405, route);
    }
    const r = await post(sa, '/api/ai', { tool: 'claude' });
    assert.deepEqual([r.status, r.json.view.ai.tool, r.json.view.ai.chatgpt.offered], [200, 'claude', false]);
    for (const [route, body, wanted] of [
      ['/api/ai', { tool: 'codex' }, 'bad-input'], ['/api/ai', {}, 'bad-input'], ['/api/ai', { tool: 'chatgpt' }, 'not-allowed'],
      ['/api/ai/sign-in', { tool: ['claude'] }, 'bad-input'], ['/api/ai/sign-in', { tool: 'chatgpt', account: 'new' }, 'not-allowed'],
      ['/api/ai/sign-out', { account: 'k' }, 'not-allowed'],
      ['/api/leftover', { id: 'x' }, 'bad-input'], ['/api/leftover', { id: 1, mine: true }, 'bad-input'],
    ]) {
      const bad = await post(sa, route, body);
      assert.deepEqual([bad.status, bad.json.error.code], [409, wanted], route);
      assert.match(bad.json.error.message, /\.$/);
    }
    for (const [route, body] of [['/api/ai/sign-in/cancel', { tool: 'claude' }], ['/api/ai/sign-in/cancel', { tool: 'chatgpt' }], ['/api/ai/sign-out/note', {}], ['/api/ai/first-time', {}]]) {
      assert.equal((await post(sa, route, body)).json.view.ai.tool, 'claude', route);
    }
  });

  test('POST /api/focus tells the engine that the page is in view again, and answers at once', async () => {
    const noToken = await request(sa.port, { method: 'POST', path: '/api/focus', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(noToken.status, 401);
    let told = 0;
    const real = A.focused;
    A.focused = () => { told += 1; };
    try {
      const r = await post(sa, '/api/focus', {});
      assert.deepEqual([r.status, r.json.view.session.id, told], [200, 't', 1]);
    } finally { A.focused = real; }
  });

  test('POST /api/model sets my model; a value not on the list is 409 bad-input', async () => {
    const r = await post(sa, '/api/model', { model: 'haiku' });
    assert.equal(r.status, 200);
    assert.equal(r.json.view.model, 'haiku');
    const bad = await post(sa, '/api/model', { model: 'gpt' });
    assert.equal(bad.status, 409);
    assert.equal(bad.json.error.code, 'bad-input');
    const back = await post(sa, '/api/model', { model: null });
    assert.equal(back.status, 200);
    assert.equal(back.json.view.model, null);
  });

  test('POST /api/public/accept and /api/public/told need the token and return the view; a project that is not public has nothing to accept', async () => {
    for (const route of ['/api/public/accept', '/api/public/told']) {
      const noToken = await request(sa.port, { method: 'POST', path: route, headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(noToken.status, 401, route);
      assert.equal((await request(sa.port, { path: route, headers: { 'X-Conflab-Token': sa.token } })).status, 405, route);
      const r = await post(sa, route);
      assert.equal(r.status, 200, route);
      assert.deepEqual(r.json.view.project.visibility, { state: 'private', accepted: false, turnedPublic: false }, route);
    }
  });

  test('POST /api/look tells the app light or dark, and nothing else; the page knows whether there is an app', async () => {
    const seen = [];
    const listen = (look) => seen.push(look);
    assert.equal((await post(sa, '/api/look', { look: 'dark' })).json.view.appKeepsLook, false);
    A.on('look', listen);
    try {
      for (const look of ['dark', 'light', 'red', 1, undefined]) assert.equal((await post(sa, '/api/look', { look })).json.view.appKeepsLook, true);
    } finally { A.off('look', listen); }
    assert.deepEqual(seen, ['dark', 'light']);
  });

  test('POST /api/update/dismiss closes the update line for the version shown, and says so once', async () => {
    const update = { version: '0.3.1', url: 'https://example.com/v0.3.1' };
    const state = async () => (await request(sa.port, { path: '/api/state', headers: { 'X-Conflab-Token': sa.token } })).json.view.update;
    assert.equal(await state(), null, 'the conflab command shows none');
    const dismissed = [];
    A.on('update-dismissed', (version) => dismissed.push(version));
    A.setUpdate(update);
    assert.deepEqual(await state(), update);
    for (const body of [{}, { version: '0.3.0' }, { version: { a: 1 } }]) {
      const r = await post(sa, '/api/update/dismiss', body);
      assert.equal(r.status, 200);
      assert.deepEqual(r.json.view.update, update);
    }
    const r = await post(sa, '/api/update/dismiss', { version: '0.3.1' });
    assert.equal(r.json.view.update, null);
    await post(sa, '/api/update/dismiss', { version: '0.3.1' });
    assert.deepEqual(dismissed, ['0.3.1']);
  });

  test('GET /api/diff needs the token, takes GET only, and returns the patch as text', async () => {
    const auth = { 'X-Conflab-Token': sa.token };
    const sent = await post(sa, '/api/prompt', { sessionId: 't', stint: 1, text: 'write it [[write notes/a.txt hello]]' });
    assert.equal(sent.status, 200);
    let last = null;
    for (let i = 0; i < 1000 && last?.kind !== 'reply'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      last = (await request(sa.port, { path: '/api/state', headers: auth })).json.view.session.items.at(-1);
    }
    assert.equal(last?.kind, 'reply');
    const q = `/api/diff?commit=${last.commit}&file=${encodeURIComponent('notes/a.txt')}`;

    assert.equal((await request(sa.port, { path: q })).status, 401);
    const ok = await request(sa.port, { path: q, headers: auth });
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /^text\/plain/);
    assert.match(ok.text, /^\+hello$/m);
    const whyPath = `/api/why?commit=${last.commit}`;
    assert.equal((await request(sa.port, { path: whyPath })).status, 401);
    assert.equal((await post(sa, whyPath, {})).status, 405);
    const why = (await request(sa.port, { path: whyPath, headers: auth })).json.why;
    assert.deepEqual([why.linked, why.prompt.text], [true, 'write it [[write notes/a.txt hello]]']);
    const bad = await request(sa.port, { path: '/api/diff?commit=--output%3Dx', headers: auth });
    assert.equal(bad.status, 409);
    assert.equal(bad.json.error.code, 'bad-input');
    const wrongMethod = await post(sa, q, {});
    assert.equal(wrongMethod.status, 405);

    // "Show in folder", with the same answer.
    const shown = [];
    A.startShow = async (p) => { shown.push(p); };
    assert.equal((await request(sa.port, { path: '/api/files' })).status, 401);
    assert.equal((await post(sa, '/api/files')).status, 405);
    assert.deepEqual((await request(sa.port, { path: '/api/files', headers: auth })).json, { ok: true, files: ['notes/a.txt'] });
    const it = { commit: last.commit, file: 'notes/a.txt' };
    assert.equal((await request(sa.port, { path: `/api/show?commit=${it.commit}&file=notes/a.txt`, headers: auth })).status, 405);
    assert.equal((await post(sa, '/api/show', it, { 'X-Conflab-Token': 'x' })).status, 401);
    assert.equal((await post(sa, '/api/show', it, { Origin: 'http://example.com' })).status, 403);
    assert.equal((await post(sa, '/api/show', { ...it, file: '../secret.txt' })).json.error.code, 'bad-input');
    assert.deepEqual(shown, []);
    assert.equal((await post(sa, '/api/show', it)).status, 200);
    assert.deepEqual(shown, [path.join(world.clones[0], 'notes', 'a.txt')]);

    // The files of a review, before they are shared.
    const mine = path.join(world.clones[0], 'mine & more.txt');
    await fsp.writeFile(mine, 'mine\n');
    try {
      const at = { sessionId: 't', stint: 1 };
      const { review } = (await post(sa, '/api/review', at)).json.view;
      const see = (tree, file = 'mine & more.txt') => `/api/review/diff?${new URLSearchParams({ tree, file })}`;
      assert.equal((await request(sa.port, { path: see(review.tree) })).status, 401);
      assert.equal((await post(sa, see(review.tree))).status, 405);
      const seen = await request(sa.port, { path: see(review.tree), headers: auth });
      assert.match(seen.headers['content-type'], /^text\/plain/);
      assert.match(seen.text, /^\+mine$/m);
      for (const p of [see(review.head), see(review.tree, 'README.md'), '/api/review/diff']) assert.equal((await request(sa.port, { path: p, headers: auth })).json.error.code, 'bad-input', p);
      assert.equal((await post(sa, '/api/review/close', { tree: review.tree })).status, 200);
      assert.equal((await request(sa.port, { path: see(review.tree), headers: auth })).status, 409);
    } finally { await fsp.rm(mine); }
  });

  test('GET /api/overview and POST /api/overview/check need the token (T6)', async () => {
    assert.equal((await request(sa.port, { path: '/api/overview' })).status, 401);
    const noToken = await request(sa.port, {
      method: 'POST', path: '/api/overview/check', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(noToken.status, 401);
    assert.equal((await post(sa, '/api/overview', {})).status, 405);
  });

  test('See changes for outside work and a merge of the picture; a commit in neither place is refused (T6, C6)', async () => {
    // A merge on main made by hand in a third clone.
    const third = path.join(world.base, 'third');
    await git(world.base, ['clone', '-q', world.remote, third]);
    for (const [k, v] of [['user.name', 'Third'], ['user.email', 'third@example.com'], ['commit.gpgsign', 'false']]) {
      await git(third, ['config', k, v]);
    }
    await git(third, ['checkout', '-q', '-b', 'side']);
    await fsp.writeFile(path.join(third, 'side.txt'), 'from the side\n');
    await git(third, ['add', 'side.txt']);
    await git(third, ['commit', '-q', '-m', 'Side work']);
    const side = (await git(third, ['rev-parse', 'HEAD'])).stdout.trim();
    await git(third, ['checkout', '-q', 'main']);
    await git(third, ['merge', '-q', '--no-ff', '-m', 'Merge side', 'side']);
    await git(third, ['push', '-q', 'origin', 'main']);
    const merge = (await git(third, ['rev-parse', 'HEAD'])).stdout.trim();

    const auth = { 'X-Conflab-Token': sa.token };
    const asked = await post(sa, '/api/overview/check', {});
    assert.equal(asked.status, 200);
    assert.ok(asked.json.view.overview, 'the view carries the stamp');
    let o = null;
    for (let i = 0; i < 1000 && !o?.commits?.[merge]; i++) {
      await new Promise((r) => setTimeout(r, 20));
      o = (await request(sa.port, { path: '/api/overview', headers: auth })).json.overview;
    }
    assert.ok(o.commits[merge], 'the merge is in the picture');
    assert.deepEqual(o.commits[merge].files, ['side.txt']);
    assert.ok(!JSON.stringify(o).includes('example.com'), 'no email address');
    assert.ok(!JSON.stringify(o).includes('example.test'), 'no email address of the test helper');

    const m = await request(sa.port, { path: `/api/diff?commit=${merge}`, headers: auth });
    assert.equal(m.status, 200);
    assert.match(m.text, /side\.txt \| 1 \+/);
    assert.match(m.text, /^\+from the side$/m);
    const one = await request(sa.port, { path: `/api/diff?commit=${side}&file=side.txt`, headers: auth });
    assert.equal(one.status, 200);
    assert.match(one.text, /^\+from the side$/m);
    const bad = await request(sa.port, { path: `/api/diff?commit=${'0'.repeat(40)}`, headers: auth });
    assert.equal(bad.status, 409);
    assert.equal(bad.json.error.code, 'bad-input');
    assert.equal(bad.json.error.message, "That change is not part of this project's picture.");
  });

  test('bad input to an action is a ConflabError, 409', async () => {
    const r = await post(sa, '/api/seen', { seq: 'x', sessionId: 't', stint: 1 });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'bad-input');
  });

  test('POST bodies: JSON only (415), at most 1 MB (413), must parse (400)', async () => {
    const plain = await request(sa.port, {
      method: 'POST', path: '/api/request', body: '{}', headers: { 'Content-Type': 'text/plain', 'X-Conflab-Token': sa.token },
    });
    assert.equal(plain.status, 415);
    const noType = await request(sa.port, { method: 'POST', path: '/api/request', body: '{}', headers: { 'X-Conflab-Token': sa.token } });
    assert.equal(noType.status, 415);
    const form = await request(sa.port, {
      method: 'POST', path: '/api/request', body: 'a=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Conflab-Token': sa.token },
    });
    assert.equal(form.status, 415);
    const big = await post(sa, '/api/prompt', { text: 'x'.repeat(2 * 1024 * 1024) });
    assert.equal(big.status, 413);
    const bad = await request(sa.port, {
      method: 'POST', path: '/api/prompt', body: '{"text": ', headers: { 'Content-Type': 'application/json', 'X-Conflab-Token': sa.token },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.ok, false);
    for (const body of ['"text"', '[1]', 'null', '42']) {
      const r = await request(sa.port, {
        method: 'POST', path: '/api/prompt', body, headers: { 'Content-Type': 'application/json', 'X-Conflab-Token': sa.token },
      });
      assert.equal(r.status, 400, body);
    }
    const charset = await request(sa.port, {
      method: 'POST', path: '/api/seen', body: '{"seq":0,"sessionId":"t","stint":1}', headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Conflab-Token': sa.token },
    });
    assert.equal(charset.status, 200);
    const noToken = await request(sa.port, { method: 'POST', path: '/api/request', body: '{}', headers: { 'Content-Type': 'application/json' } });
    assert.equal(noToken.status, 401);
  });

  test('/api/events sends change on connect and after POST /api/request', { timeout: 30000 }, async () => {
    const refused = await request(sb.port, { path: '/api/events' });
    assert.equal(refused.status, 401);
    const res = await fetch(`http://127.0.0.1:${sb.port}/api/events?t=${sb.token}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const events = eventReader(res.body);
    try {
      const first = await events.next();
      assert.equal(first.event, 'change');
      assert.equal(first.data.me.id, 'tobias');
      assert.equal(first.data.session.id, 't');
      const r = await post(sb, '/api/request', { sessionId: 't', stint: 1 });
      assert.equal(r.status, 200);
      let ev;
      do ev = await events.next(); while (ev.event !== 'change');
      assert.equal(ev.data.session.people.find((p) => p.id === 'tobias').requesting, true);
    } finally {
      await events.cancel();
    }
  });

  test('a second server on a busy port takes another one', async () => {
    const s = await startServer({ engine: A, port: sa.port, publicDir });
    try {
      assert.notEqual(s.port, sa.port);
      assert.equal((await request(s.port, { path: '/' })).status, 200);
    } finally {
      await s.close();
    }
  });

  test('an unexpected error is 500 with a fixed message and no stack or path', async () => {
    const engine = new EventEmitter();
    engine.view = () => ({ me: null });
    engine.checkScope = () => {};
    engine.request = async () => { throw new Error(`boom at ${os.homedir()}${path.sep}secret.mjs`); };
    engine.cancelRequest = async () => { throw new ConflabError('busy', 'The session is changing too fast. Try again.', { cwd: os.homedir() }); };
    const s = await startServer({ engine, port: 0, publicDir });
    const original = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args.join(' '));
    try {
      const r = await post(s, '/api/request');
      assert.equal(r.status, 500);
      assert.deepEqual(r.json, { ok: false, error: { code: 'internal', message: 'Something unexpected went wrong in Conflab. Try again. If it stays, close Conflab and open it again.' } });
      assert.ok(logged.join('\n').includes('boom'), 'the stack goes to the terminal');
      const c = await post(s, '/api/request/cancel');
      assert.equal(c.status, 409);
      assert.deepEqual(c.json, { ok: false, error: { code: 'busy', message: 'The session is changing too fast. Try again.' } });
    } finally {
      console.error = original;
      await s.close();
    }
  });

  test('the Decisions list and an outside chat: each route hands on what the page sent; what was read comes back as it is', async () => {
    const engine = new EventEmitter();
    const got = [];
    engine.view = () => ({ me: null });
    for (const name of ['addDecisions', 'editDecision', 'removeDecision', 'restoreDecision', 'admitDecision', 'stopOutside']) {
      engine[name] = async (body) => { got.push([name, body]); return { me: name }; };
    }
    engine.readOutside = async (body) => { got.push(['readOutside', body]); return { entries: [{ kind: 'decided', text: 'x', reason: null, clear: true }] }; };
    const s = await startServer({ engine, port: 0, publicDir });
    try {
      const routes = { add: 'addDecisions', edit: 'editDecision', remove: 'removeDecision', restore: 'restoreDecision', admit: 'admitDecision' };
      for (const [route, name] of Object.entries(routes)) {
        const body = { sessionId: 's', id: 3 };
        assert.deepEqual((await post(s, `/api/decisions/${route}`, body)).json, { ok: true, view: { me: name } });
        assert.deepEqual(got.pop(), [name, body]);
      }
      assert.deepEqual((await post(s, '/api/outside/read', { sessionId: 's', text: 't' })).json, { ok: true, entries: [{ kind: 'decided', text: 'x', reason: null, clear: true }] });
      assert.equal((await post(s, '/api/outside/stop', { sessionId: 's' })).status, 200);
      assert.deepEqual(got.map(([name]) => name), ['readOutside', 'stopOutside']);
    } finally { await s.close(); }
  });

  test('an event stream that stops reading is dropped, not buffered without end', { timeout: 30000 }, async () => {
    const engine = new EventEmitter();
    engine.view = () => ({ me: null });
    const s = await startServer({ engine, port: 0, publicDir });
    try {
      const big = { blob: 'x'.repeat(1024 * 1024) };
      const res = await new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port: s.port, path: `/api/events?t=${s.token}`, agent: false }, resolve);
        req.on('error', reject);
      });
      assert.equal(res.statusCode, 200);
      res.pause(); // a page that has stopped reading
      const sent = 40;
      for (let i = 0; i < sent; i++) {
        engine.emit('change', big);
        await new Promise((r) => setImmediate(r));
      }
      let received = 0;
      res.on('data', (c) => { received += c.length; });
      const ended = new Promise((resolve) => { res.on('close', resolve); res.on('end', resolve); res.on('error', resolve); });
      res.resume();
      await ended;
      assert.ok(received < sent * big.blob.length, `received ${received} bytes`);
    } finally {
      await s.close();
    }
  });

  test('a port this computer refuses is skipped like a busy one', {
    skip: process.platform !== 'linux' || process.getuid?.() === 0 ? 'needs a non-root Linux user' : LOW_PORT_OPEN,
  }, async () => {
    const s = await startServer({ engine: A, port: 1020, publicDir });
    try {
      assert.ok(s.port >= 1024 && s.port <= 1040, String(s.port));
    } finally {
      await s.close();
    }
  });

  test('close() ends open event streams', { timeout: 15000 }, async () => {
    const s = await startServer({ engine: A, port: 0, publicDir });
    const res = await fetch(`http://127.0.0.1:${s.port}/api/events?t=${s.token}`);
    const events = eventReader(res.body);
    await events.next();
    await s.close();
    await assert.rejects(async () => { for (;;) await events.next(); });
  });
});

// Runs the command; resolves with its exit code and output.
function cli(args, cwd, { onStdout } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd, shell: false, windowsHide: true,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(cwd), CONFLAB_CLAUDE: FAKE },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => { stdout += b; onStdout?.(stdout, child); });
    child.stderr.on('data', (b) => { stderr += b; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

// A stand-in engine for the shape of an answer: what startSession was given, and what it answers.
class StartStub extends EventEmitter {
  constructor(answer) { super(); this.answer = answer; this.calls = []; }
  view() { return { rev: 1, session: { id: 's' } }; }
  shown(err) { return err.message; }
  async startSession(...args) { this.calls.push(args); return this.answer; }
}

test('POST /api/session/start takes the first prompt with the title, and gives a first prompt that was not shared beside the view (D1, D5)', async () => {
  const refused = { rev: 2, session: { id: 's', items: [] }, firstPrompt: { ok: false, code: 'claude-sign-in', message: 'Not signed in.' } };
  const stub = new StartStub(refused);
  const s = await startServer({ engine: stub, port: 0, publicDir: path.join(HERE, '..', 'public') });
  try {
    const r = await post(s, '/api/session/start', { title: 'T', prompt: 'hello' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, view: { rev: 2, session: { id: 's', items: [] } }, firstPrompt: refused.firstPrompt });
    stub.answer = { rev: 3, session: { id: 's' } };
    const plain = await post(s, '/api/session/start', { title: 'U' });
    assert.deepEqual(plain.json, { ok: true, view: { rev: 3, session: { id: 's' } } }, 'nothing more without one');
    await post(s, '/api/session/start', { title: 'V', prompt: 7 });
    assert.deepEqual(stub.calls, [['T', 'hello', { share: undefined, mine: undefined }], ['U', undefined, { share: undefined, mine: undefined }], ['V', '', { share: undefined, mine: undefined }]], 'a prompt that is not text is an empty one: refused as such');
  } finally {
    await s.close();
  }
});

describe('conflab command', () => {
  let base;
  before(async () => { base = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab cli é ')); });
  after(async () => { await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

  test('outside a git repository: exits 1 with a plain message', async () => {
    const dir = path.join(base, 'plain');
    await fsp.mkdir(dir);
    const r = await cli(['--no-open'], dir);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^Conflab: /);
    assert.ok(!r.stderr.includes('    at '), 'no stack');
  });

  test('in a repository without origin: exits 1 with a plain message', async () => {
    const dir = path.join(base, 'no-origin');
    await fsp.mkdir(dir);
    await git(dir, ['init', '-b', 'main']);
    const r = await cli(['--no-open'], dir);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^Conflab: /);
    assert.match(r.stderr, /only on this computer so far/);
    assert.ok(!r.stderr.includes('    at '), 'no stack');
  });

  test('a second Conflab for the same folder: exits 1 with the plain message, the first runs on', { timeout: 60000 }, async () => {
    const world = await makeWorld(['Karl']);
    const first = await launch({ cwd: world.clones[0], port: 0, claudePath: FAKE });
    try {
      const r = await cli(['--no-open', '--port=0'], world.clones[0]);
      assert.equal(r.code, 1);
      assert.equal(r.stderr, `Conflab: ${ALREADY_RUNNING}\n`);
      assert.equal(r.stdout, '');
      const res = await fetch(`http://127.0.0.1:${first.server.port}/api/state`, { headers: { 'X-Conflab-Token': first.server.token } });
      assert.equal(res.status, 200);
    } finally {
      await first.stop();
      await world.cleanup();
    }
  });

  test('--help exits 0 and lists the flags', async () => {
    const r = await cli(['--help'], base);
    assert.equal(r.code, 0);
    for (const flag of ['--name', '--port', '--no-open', '--help']) assert.ok(r.stdout.includes(flag), flag);
  });

  test('an unknown flag or a bad value prints usage and exits 2', async () => {
    for (const args of [['--bogus'], ['--port'], ['--port', 'abc'], ['--port', '70000'], ['--name'],
      ['--port=abc'], ['--port='], ['--name='], ['--name=  '], ['--no-open=1'], ['--help=yes']]) {
      const r = await cli(args, base);
      assert.equal(r.code, 2, args.join(' '));
      assert.ok(r.stderr.includes('--no-open'), args.join(' '));
    }
  });

  for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT']) {
    test(`--name=X --port=N forms; ${signal} (a closed terminal too) stops it cleanly`, {
      timeout: 60000, skip: process.platform === 'win32' ? 'POSIX signals' : false,
    }, async () => {
      const world = await makeWorld(['Karl']);
      try {
        let sent = false;
        const r = await cli(['--no-open', '--name=Karl Test', '--port=0'], world.clones[0], {
          onStdout: (out, child) => {
            if (!sent && /Open http:\/\/127\.0\.0\.1:\d+\/\?t=/.test(out)) { sent = true; child.kill(signal); }
          },
        });
        assert.ok(sent, r.stdout + r.stderr);
        assert.equal(r.code, 0, r.stderr);
        assert.match(r.stdout, /Stopping Conflab/);
      } finally {
        await world.cleanup();
      }
    });
  }
});
