import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { git } from '../src/git.mjs';
import { launch } from '../src/launch.mjs';
import { fromTop, previewKind, startPreviews } from '../src/previews.mjs';
import { cleanSpot } from '../src/suggestions.mjs';
import { kindOf, noteText, spotFrom, spotWords, versionsOf } from '../public/preview.js';
import { commandText } from '../public/text.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'fake-claude.mjs');

// As a browser asks, with nothing tidied up on the way.
const get = (address, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const [, host, port, at] = /^http:\/\/([^:/]+):(\d+)(.*)$/.exec(address);
  const req = http.request({ host, port, path: at, method, headers }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
  });
  req.on('error', reject);
  req.end();
});

test('what can be shown goes by the name, and the page and the server agree', () => {
  const kinds = { 'a.html': 'page', 'b/c.HTM': 'page', 'd.png': 'picture', 'e.svg': 'picture', 'f.jpeg': 'picture', 'g.js': null, html: null, 'h.html.txt': null, '': null };
  for (const [file, kind] of Object.entries(kinds)) assert.deepEqual([previewKind(file), kindOf(file)], [kind, kind], file);
});

test('a path from the top of a site is found in the nearest folder above the page', () => {
  const files = new Map(['site/a/page.html', 'site/tea.css', 'tea.css', 'site/my page/index.html'].map((f) => [f, {}]));
  assert.equal(fromTop(files, 'site/a/page.html', '/tea.css?v=2'), 'site/tea.css?v=2');
  assert.equal(fromTop(files, 'x.html', '/tea.css'), 'tea.css');
  assert.equal(fromTop(files, 'site/a/page.html', 'my%20page/'), 'site/my%20page/');
  assert.equal(fromTop(files, 'site/a/page.html', 'none.css#x'), 'none.css#x');
});

describe('the previews of a commit', () => {
  let root;
  let previews;
  let sha;
  let at;
  const put = async (name, body) => { await fsp.mkdir(path.dirname(path.join(root, name)), { recursive: true }); await fsp.writeFile(path.join(root, name), body); };
  const read = async (name) => (await get(at.base + name)).body.toString();

  before(async () => {
    ({ clones: [root] } = await makeWorld(['Avery']));
    await put('m/shop.html', '<!doctype html><html><head lang="en"><title>x</title></head><body><img src="/leaf.svg"><iframe srcdoc="<p>in</p>"></iframe><script>f.srcdoc = 1;</script>é</body></html>');
    await put('m/leaf.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    await put('m/tea.css', 'a{}');
    await put('m/about/index.html', 'about');
    await put('m/old.html', Buffer.concat([Buffer.from('<meta charset="windows-1252"><p>'), Buffer.from([0xe9])]));
    await put('m/wide.html', Buffer.from('\ufeff<p srcdoc="x">wide', 'utf16le'));
    await put('m/a"b\'<x>.png', 'png').catch(() => {});       // Windows has no such names
    await put('m/run.exe', 'x');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'mock-ups']);
    sha = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
    await put('.env', 'SECRET');
    await put('m/unshared.html', 'SECRET');
    previews = await startPreviews({ root, parents: () => ['http://127.0.0.1:1', 'http://localhost:1'] });
    at = await previews.open(sha, ['m/shop.html', 'm/leaf.svg', 'm/tea.css', 'm/gone.html', 'm/unshared.html']);
  });
  after(() => previews.close());

  test('only what is in the commit can be shown', async () => {
    assert.deepEqual(at.files, [{ file: 'm/shop.html', kind: 'page' }, { file: 'm/leaf.svg', kind: 'picture' }]);
    for (const name of ['m/unshared.html', '.env', '.git/config', '../.env', 'm/../.env', '%2e%2e/.env', '..%2f.env', 'm/run.exe', 'm', '']) {
      const { status, body } = await get(at.base + name);
      assert.equal(status, 404, name);
      assert.doesNotMatch(body.toString(), /SECRET/);
    }
  });

  test('the address needs its key, and this server\'s own name', async () => {
    const other = at.base.replace(/[0-9a-f]{48}/, 'a'.repeat(48));
    assert.equal((await get(`${other}m/shop.html`)).status, 404);
    assert.equal((await get(`${previews.origin}/`)).status, 404);
    assert.equal((await get(`${at.base}m/shop.html`, { headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await get(`${at.base}m/shop.html`, { method: 'POST' })).status, 403);
    assert.equal((await previews.open(sha, [])).base, at.base, 'one address for one commit');
  });

  test('the policy: a closed frame without a network, unless that was allowed', async () => {
    const policy = async (base, name) => Object.fromEntries((await get(base + name)).headers['content-security-policy'].split('; ').map((p) => [p.split(' ')[0], p.split(' ').slice(1).join(' ')]));
    const here = previews.origin;
    assert.deepEqual(await policy(at.base, 'm/shop.html'), {
      'default-src': "'none'", 'script-src': `${here} 'unsafe-inline' 'unsafe-eval' blob:`, 'style-src': `${here} 'unsafe-inline'`, 'img-src': `${here} data: blob:`,
      'font-src': `${here} data:`, 'media-src': `${here} data: blob:`, 'connect-src': `${here} data: blob:`, 'worker-src': 'blob:', 'frame-src': here,
      'form-action': "'none'", 'base-uri': "'none'", 'require-trusted-types-for': "'script'", 'trusted-types': 'default',
      'frame-ancestors': `${here} http://127.0.0.1:1 http://localhost:1`, sandbox: 'allow-scripts allow-forms',
    });
    assert.equal((await policy(at.base, 'm/leaf.svg'))['script-src'], "'none'", 'the helper is not in a drawing');
    const open = await previews.open(sha, [], { internet: true });
    assert.notEqual(open.base, at.base);
    const wide = await policy(open.base, 'm/shop.html');
    assert.equal(wide['connect-src'], `${here} data: blob: https:`);
    assert.deepEqual([wide.sandbox, wide['frame-src'], wide['form-action']], ['allow-scripts allow-forms', here, "'none'"]);
  });

  test('the helper comes first in a page, however it is written', async () => {
    const key = at.base.slice(previews.origin.length);
    const helper = `<script src="${key}-conflab.js"></script>`;
    const shop = await read('m/shop.html');
    assert.ok(shop.startsWith(`<!doctype html><html><head lang="en">${helper}<title>`));
    assert.match(shop, /<img src="\/[0-9a-f]{48}\/m\/leaf\.svg">/);
    assert.match(shop, /<iframe srcd0c="<p>in<\/p>">/, 'a page inside the page waits for the helper');
    assert.match(shop, /f\.srcdoc = 1;.*é/);
    assert.equal(await read('m/about/'), `${helper}about`);
    assert.equal((await get(`${at.base}m/about`)).headers.location, `${key}m/about/`);
    assert.match(await read('m/old.html'), /<p>é$/);
    assert.match(await read('m/wide.html'), /<p srcd0c="x">wide$/);
    assert.equal((await get(`${at.base}m/old.html`)).headers['content-type'], 'text/html; charset=utf-8');
    assert.match(await read('-conflab.js'), /pointing/);
  });

  test('a picture has a page of its own, whatever it is called', async () => {
    const page = await get(`${at.base}m/leaf.svg?picture`);
    assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
    assert.match(page.body.toString(), /<img src="\/[0-9a-f]{48}\/m\/leaf\.svg" alt="leaf\.svg">/);
    const odd = `m/${encodeURIComponent('a"b\'<x>.png')}`;
    if (process.platform !== 'win32') assert.doesNotMatch(await read(`${odd}?picture`), /a"b|<x>/);
  });
});

test('the page gets the previews of an answer with its token, and a note on a spot reaches everyone', async () => {
  const world = await makeWorld(['Avery', 'Morgan']);
  const [a, b] = [await launch({ cwd: world.clones[0], port: 0, claudePath: FAKE }), await launch({ cwd: world.clones[1], port: 0, claudePath: FAKE })];
  try {
    await a.engine.startSession('Tea');
    await a.engine.sendPrompt('draw it [[write mockups/shop.html <p>tea</p>]]');
    await a.engine.idle();
    const { session } = a.engine.view();
    const reply = session.items.at(-1);
    const url = new URL(a.url);
    const token = url.searchParams.get('t');
    const ask = (query, headers = { 'X-Conflab-Token': token }) => get(`${url.origin}/api/preview?${query}`, { headers });
    assert.equal((await ask(`commit=${reply.commit}`, {})).status, 401);
    const { preview } = JSON.parse((await ask(`commit=${reply.commit}`)).body);
    assert.deepEqual(preview.files, [{ file: 'mockups/shop.html', kind: 'page' }]);
    assert.match((await get(`${preview.base}mockups/shop.html`)).body.toString(), /<p>tea<\/p>/);
    assert.notEqual((await ask('commit=HEAD')).status, 200);
    assert.notEqual((await ask('commit=--all')).status, 200);
    const page = await get(`${url.origin}/`);
    assert.match(page.headers['content-security-policy'], new RegExp(`img-src 'self' data: ${new URL(preview.base).origin}; font-src 'self'; frame-src ${new URL(preview.base).origin} http://127`));

    // The project itself: asked and started with the token only, and never started by a look.
    assert.equal((await get(`${url.origin}/api/site`)).status, 401);
    assert.equal((await get(`${url.origin}/api/site/start`, { method: 'POST' })).status, 401);
    assert.deepEqual(JSON.parse((await get(`${url.origin}/api/site`, { headers: { 'X-Conflab-Token': token } })).body).site, { state: 'off', sites: [] });

    await b.engine.tick();
    await b.engine.joinSession(session.id);
    const spot = { file: 'mockups/shop.html', place: 'p', x: 0.5, y: 0.25 };
    await b.engine.suggest({ sessionId: session.id, text: 'Bigger', spot: { ...spot, more: 'x' } });
    await a.engine.tick();
    assert.deepEqual(a.engine.view().session.suggestions.waiting.map((w) => [w.text, w.spot]), [['Bigger', spot]]);
  } finally {
    await a.stop();
    await b.stop();
  }
});

test('a spot of someone else\'s is taken only as far as it is one', () => {
  const good = { file: 'a.html', place: '#x > p', x: 0, y: 1 };
  assert.deepEqual(cleanSpot({ ...good, extra: 1 }), good);
  for (const bad of [null, 'x', {}, { ...good, file: '' }, { ...good, place: 'a\nb' }, { ...good, x: 2 }, { ...good, y: '1' }, { ...good, x: NaN }, { ...good, file: 'a'.repeat(1001) }]) assert.equal(cleanSpot(bad), null);
});

test('what the frame says about a spot becomes one plain line', () => {
  const spot = spotFrom({ place: 'main > button', kind: 'button', words: '  Buy\n now ', x: 0.5, y: 7 }, 'm/shop.html');
  assert.deepEqual(spot, { file: 'm/shop.html', place: 'main > button', x: 0.5, y: 0.5, kind: 'button', words: 'Buy now' });
  assert.equal(noteText(' Bigger ', spot), 'Bigger\n\n(About the button “Buy now” in m/shop.html: main > button)');
  assert.equal(spotWords(spotFrom({ place: 'div', kind: 'x-thing' }, 'a.html')), 'this part');
  assert.equal(spotFrom({ place: {} }, 'a.html'), null);
  assert.equal(spotFrom(null, 'a.html'), null);
  assert.equal(noteText('Darker', spotFrom({ place: 'img', x: 0.9, y: 0.1 }, 'a.png')), 'Darker\n\n(About the top right of the picture in a.png: 90% from the left, 10% from the top)');
  assert.equal(spotWords(spotFrom({ place: 'img', x: 0.5, y: 0.5 }, 'a.png')), 'the middle of the picture');
});

test('the versions of a file are the answers that changed it', () => {
  const items = [{ kind: 'prompt' }, { kind: 'reply', commit: 'a', files: ['x.html'] }, { kind: 'reply', files: ['x.html'] }, { kind: 'reply', commit: 'b', files: ['y'] }, { kind: 'reply', commit: 'c', files: ['y', 'x.html'] }];
  assert.deepEqual(versionsOf(items, 'x.html').map((i) => i.commit), ['a', 'c']);
  assert.deepEqual(versionsOf(undefined, 'x.html'), []);
});

test('a copied command is without the "$" some write before it', () => {
  assert.equal(commandText('$ npm ci\n$ npm test\n'), 'npm ci\nnpm test\n');
  assert.equal(commandText('$ npm ci\nadded 3 packages'), '$ npm ci\nadded 3 packages');
  assert.equal(commandText('const a = $ ;'), 'const a = $ ;');
});
