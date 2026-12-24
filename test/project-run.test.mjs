import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import './helpers/fast-git.mjs';
import { git } from '../src/git.mjs';
import { passOverPackages } from '../src/codesync.mjs';
import { addressesIn, findSites, startProjectRun } from '../src/project-run.mjs';
import { cleanSpot } from '../src/suggestions.mjs';
import { noteText, spotFrom } from '../public/preview.js';

const PAGE = 'http://127.0.0.1:4747';
const put = async (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    await fsp.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fsp.writeFile(path.join(root, name), typeof text === 'string' ? text : JSON.stringify(text));
  }
};
const project = async (files) => {
  const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-run-')));
  await put(root, files);
  return root;
};
const get = (url, { headers = {}, method = 'GET' } = {}) => new Promise((resolve, reject) => {
  http.request(url, { headers, method }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }));
  }).on('error', reject).end();
});
const until = async (what, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await what();
    if (v) return v;
    await new Promise((r) => { setTimeout(r, 50); });
  }
  throw new Error('took too long');
};

// Says its address as many dev servers do, and answers with what it was asked. It starts a program of its own.
const SITE = `
const http = require('http');
const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
const s = http.createServer((q, r) => {
  if (q.url === '/asked') { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ ...q.headers, method: q.method, child: child.pid, key: process.env.CLAUDE_CODE_SOMETHING ?? process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null })); return; }
  if (q.url === '/away') { r.writeHead(302, { location: 'http://localhost:' + s.address().port + '/there' }); r.end(); return; }
  r.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY', 'content-security-policy': "script-src 'none'" });
  r.end('<!doctype html><html><head><title>caf\\u00e9</title></head><body>hello</body></html>');
});
s.on('upgrade', (q, sock) => { sock.write('HTTP/1.1 101 Switching Protocols\\r\\nupgrade: x\\r\\nconnection: upgrade\\r\\n\\r\\n' + q.headers.host + ' ' + q.headers.origin); });
s.listen(0, 'localhost', () => console.log('  \\u001b[32mLocal\\u001b[0m:   http://localhost:\\u001b[1m' + s.address().port + '\\u001b[22m/'));
`;

test('what can be started: the project\'s own scripts, with the program its lock file names', async () => {
  const root = await project({
    'package.json': { scripts: { build: 'x' } },
    'pnpm-lock.yaml': '',
    'web/package.json': { scripts: { predev: 'node a.js', dev: 'vite', start: 'no' }, devDependencies: { vite: '1' } },
    'api/package.json': { scripts: { start: 'node .' } },
    'node_modules/x/package.json': { scripts: { dev: 'never' } },
    'node_modules/vite/package.json': {},
    '.hidden/package.json': { scripts: { dev: 'never' } },
    'bad/package.json': '{',
  });
  assert.deepEqual((await findSites(root)).sort((a, b) => a.dir.localeCompare(b.dir)), [
    { dir: 'api', commands: [{ run: ['pnpm', 'run', 'start'], is: 'node .' }] },
    { dir: 'web', commands: [{ run: ['pnpm', 'run', 'dev'], is: 'node a.js && vite' }] },
  ]);
  const npm = await project({ 'package.json': { scripts: { dev: 'vite' }, dependencies: { a: '1' } } });
  assert.deepEqual((await findSites(npm))[0].commands[0], { run: ['npm', 'install', '--no-package-lock'], is: null });
  await put(npm, { 'package-lock.json': '{}' });
  assert.deepEqual((await findSites(npm))[0].commands[0].run, ['npm', 'ci']);
  await put(npm, { 'node_modules/a/package.json': '{}' });
  assert.deepEqual((await findSites(npm))[0].commands.map((c) => c.run[1]), ['run']);
  await put(npm, { 'package.json': { scripts: { dev: 'vite' }, dependencies: { a: '1', '@new/one': '1' } } });
  assert.deepEqual((await findSites(npm))[0].commands.map((c) => c.run[1]), ['ci', 'run'], 'a package was added since');
  assert.deepEqual(await findSites(await project({ 'index.html': 'x' })), []);
});

test('the address in what a dev server says', () => {
  assert.deepEqual(addressesIn('  Local: http://localhost:5173/\n  Network: http://192.168.1.4:5173/'), [{ port: 5173, path: '/' }]);
  assert.deepEqual(addressesIn('Listening on port 3000, see http://[::1]:4000 and http://0.0.0.0:8080'), [{ port: 4000, path: '/' }, { port: 8080, path: '/' }, { port: 3000, path: '/' }]);
  assert.deepEqual(addressesIn('Port 5173 is in use, trying another one...\n  Local: http://localhost:5174/app/'), [{ port: 5174, path: '/app/' }]);
  assert.deepEqual(addressesIn('Something is already running on port 3000.'), []);
  assert.deepEqual(addressesIn('done in 1200 ms, https://example.com:8443/'), []);
});

describe('a project that runs', () => {
  let root;
  let run;
  let site;
  let base;
  before(async () => {
    root = await project({ 'package.json': { scripts: { dev: 'node site.js' } }, 'site.js': SITE });
    run = await startProjectRun({ root, env: { ...process.env, CLAUDE_CODE_SOMETHING: 'private', CLAUDE_CODE_OAUTH_TOKEN: 'made-up' }, parents: () => [PAGE], clean: (s) => s });
    base = run.origin;
    ({ sites: [site] } = await run.status());
    assert.equal((await run.status()).state, 'off', 'nothing starts by itself');
    assert.equal((await get(`${base}/`)).status, 502);
    // Only what the page showed.
    await assert.rejects(run.start({ dir: '.', commands: [{ run: ['npm', 'run', 'other'], is: 'x' }] }), { code: 'changed' });
    await assert.rejects(run.start({ dir: '../..', commands: site.commands }), { code: 'changed' });
    await assert.rejects(run.start(undefined), { code: 'changed' });
    await run.start(site);
    await until(async () => { const s = await run.status(); if (s.state === 'failed') throw new Error(`${s.error}\n${s.log}`); return s.state === 'on'; });
  });
  after(() => run.close());

  test('its pages come with the helper, and show in Conflab\'s page only', async () => {
    const page = await get(`${base}/`, { headers: { accept: 'text/html' } });
    assert.match(page.body, /<head><script src="\/-conflab\.js" data-site><\/script><title>café/);
    assert.equal(page.headers['x-frame-options'], undefined);
    assert.equal(page.headers['content-security-policy'], `frame-ancestors ${base} ${PAGE}`);
    assert.match((await get(`${base}/-conflab.js`)).body, /conflab/);
    assert.equal((await get(`${base}/away`)).headers.location, `${base}/there`);
  });

  test('the site is asked as at its own address, without what is Claude Code\'s', async () => {
    const asked = JSON.parse((await get(`${base}/asked`, { method: 'POST', headers: { origin: base, referer: `${base}/a` } })).body);
    const { address } = await run.status();
    assert.deepEqual([asked.method, asked.origin, asked.referer, `http://${asked.host}/`, asked.key], ['POST', address.slice(0, -1), `${address}a`, address, null]);
  });

  test('another website gets nothing of it', async () => {
    for (const headers of [{ host: 'evil.example' }, { origin: 'http://evil.example' }, { origin: PAGE }, { origin: 'null' }, { referer: 'http://evil.example/' }, { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'script' }, { 'sec-fetch-site': 'same-site', 'sec-fetch-dest': 'empty' }]) {
      assert.equal((await get(`${base}/asked`, { headers })).status, 403, JSON.stringify(headers));
    }
    assert.equal((await get(`${base}/`, { headers: { 'sec-fetch-site': 'same-site', 'sec-fetch-dest': 'iframe' } })).status, 200);
  });

  test('its line for "this file changed" passes, for its own page only', async () => {
    const say = (origin) => new Promise((resolve) => {
      const s = net.connect(Number(new URL(base).port), '127.0.0.1', () => s.write(`GET / HTTP/1.1\r\nHost: ${base.slice(7)}\r\n${origin ? `Origin: ${origin}\r\n` : ''}Connection: Upgrade\r\nUpgrade: x\r\n\r\n`));
      let all = '';
      s.on('data', (d) => { all += d; if (/localhost:\d+ http/.test(all)) s.destroy(); });
      s.on('error', () => {});
      s.on('close', () => resolve(all));
    });
    const { address } = await run.status();
    assert.match(await say(base), new RegExp(`${address.slice(7, -1)} ${address.slice(0, -1)}`));
    assert.equal(await say('http://evil.example'), '');
    assert.equal(await say(null), '');
  });

  test('stopped, all that it started is gone', async () => {
    const { child } = JSON.parse((await get(`${base}/asked`)).body);
    const { address } = await run.status();
    await run.stop();
    assert.deepEqual([(await run.status()).state, (await run.status()).log], ['off', undefined]);
    await until(async () => { try { process.kill(child, 0); return false; } catch { return true; } });
    await assert.rejects(get(address));
    assert.equal((await get(`${base}/`)).status, 502);
  });
});

test('a project that does not start says why, and one that ends later too', async () => {
  const root = await project({ 'package.json': { scripts: { dev: 'node a.js' } }, 'a.js': 'console.error("no database"); process.exit(3)' });
  const run = await startProjectRun({ root, parents: () => [PAGE], clean: (s) => s.replace('database', '…') });
  try {
    await run.start((await run.status()).sites[0]);
    const s = await until(async () => { const v = await run.status(); return v.state === 'failed' && v; });
    assert.match(s.error, /stopped before it showed a page/);
    assert.match(s.log, /no …/);
    await put(root, { 'a.js': 'const s = require("http").createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("x"); if (q.url === "/end") process.exit(1); }).listen(0, () => console.log("http://localhost:" + s.address().port));' });
    await run.start((await run.status()).sites[0]);
    await until(async () => (await run.status()).state === 'on');
    await get(`${run.origin}/end`).catch(() => {});
    assert.match((await until(async () => { const v = await run.status(); return v.state === 'failed' && v; })).error, /stopped running/);
  } finally { await run.close(); }
});

// A program of its own for each start, which writes its number down and takes its time to end.
const SLOW = `
require('fs').appendFileSync('pids', process.pid + ' ');
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 300));
const s = require('http').createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('x'); }).listen(0, () => console.log('http://localhost:' + s.address().port));
`;
const isGone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };

test('of several starts one runs, and none outlives a stop or the end of Conflab', async () => {
  const root = await project({ 'package.json': { scripts: { dev: 'node a.js' } }, 'a.js': SLOW });
  const pids = async () => (await fsp.readFile(path.join(root, 'pids'), 'utf8').catch(() => '')).trim().split(' ').filter(Boolean).map(Number);
  const run = await startProjectRun({ root, parents: () => [PAGE] });
  const on = () => until(async () => (await run.status()).state === 'on');
  const { sites: [site] } = await run.status();
  await run.start(site);
  await on();
  await Promise.all([run.start(site), new Promise((r) => { setTimeout(r, 150); }).then(() => run.start(site)), run.start(site)]);
  await on();
  await until(async () => (await pids()).filter((p) => !isGone(p)).length === 1);
  const started = run.start(site);
  await run.stop();
  await started;
  assert.equal((await run.status()).state, 'off');
  const last = run.start(site);
  await run.close();
  await last;
  await new Promise((r) => { setTimeout(r, 700); });
  assert.deepEqual((await pids()).filter((p) => !isGone(p)), []);
});

test('the site is shown, not another program that answers at an address in its words', async () => {
  const other = http.createServer((q, r) => { r.writeHead(404, { 'content-type': 'text/html' }); r.end('an API'); });
  await new Promise((r) => { other.listen(0, 'localhost', r); });
  const { port } = other.address();
  const root = await project({ 'package.json': { scripts: { dev: 'node a.js' } },
    'a.js': `console.log('API on http://localhost:${port}'); setTimeout(() => { const s = require('http').createServer((q, r) => {
      r.writeHead(200, { 'content-type': q.url === '/events' ? 'text/event-stream' : 'text/html' });
      if (q.url === '/events') { r.flushHeaders(); return; }
      r.write('<!doctype html><title>slow</title>first'); if (q.url === '/slow') return; r.end('<p>the site ' + q.url); }).listen(0, 'localhost', () => {
      console.log('http://localhost:' + s.address().port + '/app/'); for (let i = 0; i < 900; i++) console.log('a warning'); }); }, 900);` });
  const run = await startProjectRun({ root, parents: () => [PAGE] });
  try {
    await run.start((await run.status()).sites[0]);
    const s = await until(async () => { const v = await run.status(); return v.state === 'on' && v; });
    assert.equal(s.path, '/app/');
    assert.match((await get(s.frame + s.path, { headers: { accept: 'text/html' } })).body, /^<!doctype html><script src="\/-conflab\.js" data-site><\/script><title>slow<\/title>first<p>the site \/app\/$/);
    // What comes bit by bit is passed on as it comes.
    const begins = (at) => new Promise((resolve, reject) => {
      const q = http.get(s.frame + at, { headers: { accept: 'text/html' } }, (r) => { if (at === '/events') { q.destroy(); resolve('open'); } else r.once('data', (d) => { q.destroy(); resolve(String(d)); }); });
      q.on('error', reject);
      setTimeout(() => reject(new Error('held back')), 5000).unref();
    });
    assert.equal(await begins('/events'), 'open');
    assert.match(await begins('/slow'), /slow/);
  } finally { await run.close(); other.close(); }
});

test('an install shows what it runs of the project\'s own, and what changed meanwhile is not started', async () => {
  const root = await project({
    'package.json': { scripts: { dev: 'node a.js', postinstall: 'node change.js' }, dependencies: { own: 'file:own' } }, 'own/package.json': { name: 'own', version: '1.0.0' },
    'change.js': "const fs = require('fs'); fs.writeFileSync('package.json', fs.readFileSync('package.json', 'utf8').replace('node a.js', 'node b.js'));",
    'b.js': "require('fs').writeFileSync('ran', '')",
  });
  const run = await startProjectRun({ root, env: { ...process.env, npm_config_cache: path.join(root, 'c'), npm_config_audit: 'false' }, parents: () => [PAGE] });
  try {
    const { sites: [site] } = await run.status();
    assert.equal(site.commands[0].is, 'node change.js');
    await run.start(site);
    const s = await until(async () => { const v = await run.status(); return v.state === 'failed' && v; });
    assert.match(s.error, /has changed just now/);
    assert.equal(await fsp.stat(path.join(root, 'ran')).catch(() => null), null);
    await run.start({ ...s.sites[0] });
    await until(async () => fsp.stat(path.join(root, 'ran')).catch(() => null));
  } finally { await run.close(); }
});

test('what a project leaves behind when it ends by itself goes too', { skip: process.platform === 'win32' && 'Windows cannot find it' }, async () => {
  const root = await project({ 'package.json': { scripts: { dev: 'node a.js' } },
    'a.js': "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); require('fs').writeFileSync('pid', String(c.pid)); process.exit(1);" });
  const run = await startProjectRun({ root, parents: () => [PAGE] });
  try {
    await run.start((await run.status()).sites[0]);
    await until(async () => (await run.status()).state === 'failed');
    const pid = Number(await fsp.readFile(path.join(root, 'pid'), 'utf8'));
    await until(() => isGone(pid), 5000);
  } finally { await run.close(); }
});

test('installed packages never come into the project\'s changes', async () => {
  const root = await project({ 'package.json': { scripts: { dev: 'node -e 0' }, dependencies: { own: 'file:own' } }, 'own/package.json': { name: 'own', version: '1.0.0' } });
  await git(root, ['init', '-q']);
  await fsp.rm(path.join(root, '.git', 'info'), { recursive: true, force: true });
  const run = await startProjectRun({ root, env: { ...process.env, npm_config_cache: path.join(root, '.git', 'c'), npm_config_audit: 'false' }, parents: () => [PAGE], passOver: (dir) => passOverPackages(root, dir) });
  try {
    await run.start((await run.status()).sites[0]);
    await until(async () => (await run.status()).state === 'failed');   // it ends at once, with nothing to show
    assert.ok(await fsp.stat(path.join(root, 'node_modules')));
    const { stdout } = await git(root, ['status', '--porcelain', '-uall']);
    assert.doesNotMatch(stdout, /node_modules/);
    assert.equal(await fsp.readFile(path.join(root, '.git', 'info', 'exclude'), 'latin1').then((t) => t.match(/^node_modules\/$/gm).length), 1);
  } finally { await run.close(); }
});

test('what was circled goes along with the spot, and in words', () => {
  const line = [[0, 0], [1, 0.5], [0.2, 1]];
  const spot = { file: '/about', place: '#buy', x: 0.5, y: 0.5, line };
  assert.deepEqual(cleanSpot({ ...spot, more: 1 }), spot);
  for (const bad of ['x', [[0, 0]], [[0, 0], [1]], [[0, 0], ['1', 2]], [[0, 0], [1e9, 0]], Array(61).fill([0, 0])]) assert.deepEqual(cleanSpot({ ...spot, line: bad }), { file: '/about', place: '#buy', x: 0.5, y: 0.5 });
  const at = spotFrom({ ...spot, kind: 'button', words: 'Buy now' }, '/about');
  assert.equal(noteText('Bigger', at), 'Bigger\n\n(About the circled button “Buy now” on the page /about of the running project: #buy)');
  assert.match(noteText('This', spotFrom({ place: 'img', x: 0.5, y: 0.5, line, kind: 'img' }, 'a.png')), /the circled .*a\.png/);
});
