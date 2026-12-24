// The ChatGPT sign-in in the app (lib/chatgpt.mjs), with stand-ins for Electron's safeStorage and
// for OpenAI: no key store, no browser and no network is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import * as loginModule from '../../src/chatgpt-login.mjs';
import { ConflabError } from '../../src/errors.mjs';
import { fakeOpenAI, fakeProtect } from '../../test/helpers/fake-openai.mjs';
import { keepSignIn, safeKeeping, signInFromApp, signInPage } from '../lib/chatgpt.mjs';
import { startHost } from '../lib/hosts.mjs';

const SIGNED_OUT = { signedIn: false, label: null, needsSignIn: false, planUse: false, accounts: [] };
const tick = (ms = 5) => new Promise((resolve) => { setTimeout(resolve, ms); });
const code = (c) => (err) => { assert.ok(err instanceof ConflabError, inspect(err)); assert.equal(err.code, c); return true; };

// Electron 45's safeStorage as far as its asynchronous calls go. `tag` is what it puts before the
// encrypted bytes: v10 for its built-in password on Linux (and for the real key store on a Mac).
function fakeSafeStorage(tag = 'v10') {
  const inner = fakeProtect();
  const s = {
    calls: [], ready: true, denied: false, rotated: false, tag,
    async isAsyncEncryptionAvailable() { s.calls.push('available'); return s.ready; },
    async encryptStringAsync(text) {
      s.calls.push('encrypt');
      if (s.denied) throw new Error('Error while encrypting the text provided to safeStorage.encryptStringAsync.');
      return Buffer.concat([Buffer.from(s.tag), await inner.encrypt(text)]);
    },
    async decryptStringAsync(bytes) {
      s.calls.push('decrypt');
      if (s.denied) throw new Error('safeStorage.decryptStringAsync is temporarily unavailable. Please try again.');
      try {
        return { result: (await inner.decrypt(bytes.subarray(3))).text, shouldReEncrypt: s.rotated };
      } catch { throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptStringAsync.'); }
    },
  };
  for (const old of ['isEncryptionAvailable', 'encryptString', 'decryptString', 'getSelectedStorageBackend', 'setUsePlainTextEncryption']) {
    s[old] = () => { throw new Error(`${old} must not be called`); };
  }
  return s;
}

// The app's side and any number of project processes over it. Every message is copied as Electron
// copies it, and kept in `wire`.
async function setup(t, { platform = 'darwin', tag, login = null, open = null } = {}) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-app-login-'));
  const folder = path.join(base, 'chatgpt');
  const ai = await fakeOpenAI();
  const safeStorage = fakeSafeStorage(tag);
  const s = { folder, ai, safeStorage, wire: [], opened: [], errors: [] };
  s.keeper = keepSignIn({
    login: {
      ...loginModule,
      chatgptLogin: (options) => (login ? login(options) : loginModule.chatgptLogin({ ...options, fetch: ai.fetch })),
    },
    folder, safeStorage, platform,
    openExternal: (url) => { s.opened.push(url); return open ? open(url) : ai.browser(url); },
  });
  s.project = () => {
    const p = { got: [], changes: [] };
    const app = signInFromApp({
      post: (m) => { const copy = structuredClone(m); s.wire.push(copy); p.link.take(copy); }, ConflabError,
    });
    p.link = s.keeper.connect((m) => { const copy = structuredClone(m); s.wire.push(copy); p.got.push(copy); app.take(copy); });
    p.app = app;
    p.chatgpt = Object.fromEntries(Object.entries(app.chatgpt).map(([name, fn]) => [name, name === 'onChange' ? fn : async (...a) => {
      try { return await fn(...a); } catch (err) { s.errors.push(err); throw err; }
    }]));
    p.chatgpt.onChange((status) => p.changes.push(status));
    return p;
  };
  const said = [];
  const real = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { real[k] = console[k]; console[k] = (...a) => said.push(a); }
  t.after(async () => {
    Object.assign(console, real);
    await ai.close();
    await fsp.rm(base, { recursive: true, force: true });
    assert.deepEqual(said, [], 'nothing is logged');
    // An access token may cross, as the answer to a request for it, and nowhere else.
    const tokens = s.wire.flatMap((m) => (m.answer?.token ? [m.answer.token] : []));
    const rest = s.wire.map((m) => (m.answer?.token ? { ...m, answer: { ...m.answer, token: '-' } } : m.options?.rejected ? { ...m, options: '-' } : m));
    const text = `${inspect(rest, { depth: 20 })}${s.errors.map((e) => `${e.stack}${inspect(e, { showHidden: true })}`).join('')}`;
    for (const secret of ai.secrets) {
      assert.equal(text.includes(secret), false, 'a secret is in a message or an error');
      if (/^(?:rt|ac|oaiapp|sub)_|\..+\./.test(secret)) assert.equal(tokens.includes(secret), false, 'only access tokens are given');
    }
  });
  return s;
}

// ---- The key store ---------------------------------------------------------------------------

const keeping = (safeStorage, { saved = false, starting = false, platform = 'darwin' } = {}) => (
  safeKeeping(safeStorage, { saved: async () => saved, starting: () => starting, platform })
);

test('the key store is left alone until a sign-in starts or one is saved', async () => {
  const s = fakeSafeStorage();
  assert.equal(await keeping(s).available(), true);
  assert.deepEqual(s.calls, []);
  assert.equal(await keeping(s, { starting: true }).available(), true);
  assert.equal(await keeping(s, { saved: true }).available(), true);
  assert.ok(s.calls.length > 0);
});

test('encrypt and decrypt: only the asynchronous calls, in the shapes the login expects', async () => {
  const s = fakeSafeStorage();
  const p = keeping(s, { starting: true });
  const bytes = await p.encrypt('words');
  assert.ok(Buffer.isBuffer(bytes));
  assert.deepEqual(await p.decrypt(bytes), { text: 'words', renew: false });
  s.rotated = true;
  assert.deepEqual(await p.decrypt(bytes), { text: 'words', renew: true });
  await assert.rejects(p.decrypt(Buffer.from('v10 damaged, and long enough to look like something')), (err) => err.isTemporarilyUnavailable !== true);
});

test('Linux: Electron\'s built-in password is no safe place, and is never written with', async () => {
  for (const [tag, ok] of [['v10', false], ['v11', true], ['v12', true], ['v99', false]]) {
    for (const saved of [false, true]) {
      const p = keeping(fakeSafeStorage(tag), { platform: 'linux', starting: true, saved });
      assert.equal(await p.available(), ok, tag);
      if (ok) await p.encrypt('words'); else await assert.rejects(p.encrypt('words'));
    }
  }
  // The same mark is the real key store on the other two.
  for (const platform of ['darwin', 'win32']) assert.equal(await keeping(fakeSafeStorage('v10'), { platform, starting: true }).available(), true);
});

test('a key store that says no: only busy, for a first sign-in and a saved one', async () => {
  const s = fakeSafeStorage();
  const bytes = await keeping(s).encrypt('words');
  s.denied = true;
  await assert.rejects(keeping(s, { starting: true }).available(), { isTemporarilyUnavailable: true }, 'known before the browser opens');
  assert.equal(await keeping(s, { saved: true }).available(), true);
  await assert.rejects(keeping(s, { saved: true }).decrypt(bytes), { isTemporarilyUnavailable: true });
  s.ready = false;
  assert.equal(await keeping(s, { saved: true }).available(), false);
});

test('the browser opens OpenAI\'s sign-in host and nothing else', async () => {
  const opened = [];
  const open = signInPage(async (url) => { opened.push(url); });
  await open('https://auth.openai.com/api/accounts/authorize?x=1');
  for (const url of ['http://auth.openai.com/', 'https://auth.openai.com:8443/', 'https://openai.com/', 'https://auth.openai.com.example.com/',
    'https://auth.openai.com@example.com/', 'https://me:pw@auth.openai.com/', 'https://x.auth.openai.com/', 'file:///etc/hosts', 'auth.openai.com', '', null]) {
    await assert.rejects(async () => open(url), (err) => !String(url) || !err.message.includes(String(url)));
  }
  assert.deepEqual(opened, ['https://auth.openai.com/api/accounts/authorize?x=1']);
});

// ---- The whole way ---------------------------------------------------------------------------

test('not signed in: every question is answered without the key store, and nothing is made on disk', async (t) => {
  const s = await setup(t);
  const { chatgpt } = s.project();
  assert.deepEqual(Object.keys(chatgpt).sort(), ['accessToken', 'cancel', 'ended', 'keepPass', 'onChange', 'pass', 'signOut', 'start', 'status']);
  assert.deepEqual(await chatgpt.status(), SIGNED_OUT);
  await assert.rejects(chatgpt.accessToken(), code('chatgpt-signed-out'));
  assert.deepEqual(await chatgpt.signOut(), { revoked: true });
  await chatgpt.cancel();
  assert.deepEqual(s.safeStorage.calls, []);
  await assert.rejects(fsp.lstat(s.folder), { code: 'ENOENT' });
});

test('sign in, a token, sign out: over messages, with every open project told', async (t) => {
  const s = await setup(t);
  const [a, b] = [s.project(), s.project()];
  assert.deepEqual(await b.chatgpt.status(), SIGNED_OUT);
  assert.deepEqual([a.changes, b.changes], [[], []], 'an answer is not a change');

  assert.deepEqual(await a.chatgpt.start(), { outcome: 'signed-in', planUse: true, firstTime: true });
  await tick(50);
  const now = await b.chatgpt.status();
  assert.equal(now.signedIn, true);
  assert.equal(now.label, 'user@example.com');
  assert.deepEqual([a.changes, b.changes], [[now], [now]]);
  assert.equal(new URL(s.opened[0]).origin, 'https://auth.openai.com');

  const { token, expiresAt } = await b.chatgpt.accessToken();
  assert.match(token, /^at_/);
  assert.ok(expiresAt > Date.now());
  const second = await b.chatgpt.accessToken({ rejected: token });
  assert.notEqual(second.token, token, 'the refused one is renewed');
  await tick(50);
  assert.equal(b.changes.length, 1, 'a renewal changes nothing to show');

  assert.deepEqual(await b.chatgpt.signOut(), { revoked: true });
  await tick(50);
  assert.equal(a.changes.length, 2);
  assert.equal(a.changes[1].signedIn, false);
  assert.deepEqual(a.changes, b.changes);
  await assert.rejects(a.chatgpt.accessToken(), code('chatgpt-signed-out'));
});

test('a sign-in OpenAI has ended: the error crosses in plain words, and every project is told', async (t) => {
  const s = await setup(t);
  const [a, b] = [s.project(), s.project()];
  await a.chatgpt.start();
  await tick(50);
  const { token } = await a.chatgpt.accessToken();
  s.ai.live.clear();
  await assert.rejects(a.chatgpt.accessToken({ rejected: token }), (err) => {
    assert.equal(err.message, 'Your ChatGPT sign-in has ended. Sign in with ChatGPT again.');
    assert.equal(err.detail, undefined);
    return code('chatgpt-sign-in-again')(err);
  });
  await tick(50);
  assert.equal(b.changes.at(-1).needsSignIn, true);
});

test('Linux without a key store: no sign-in, no browser, no file', async (t) => {
  const s = await setup(t, { platform: 'linux', tag: 'v10' });
  const { chatgpt } = s.project();
  await assert.rejects(chatgpt.start(), code('no-safe-place'));
  assert.deepEqual(s.opened, []);
  await assert.rejects(fsp.lstat(s.folder), { code: 'ENOENT' });
});

test('a busy key store is an error to try again', async (t) => {
  const s = await setup(t);
  const { chatgpt } = s.project();
  await chatgpt.start();
  s.safeStorage.denied = true;
  await assert.rejects(chatgpt.status(), code('safe-place-busy'));
  await assert.rejects(chatgpt.accessToken(), code('safe-place-busy'));
  s.safeStorage.denied = false;
  assert.equal((await chatgpt.status()).signedIn, true);
});

// ---- Who may cancel, and what ends with a project --------------------------------------------

test('only the project that started a sign-in cancels it, and closing that project does too', async (t) => {
  const s = await setup(t, { open: () => {} });      // a browser in which nobody signs in
  const [a, b] = [s.project(), s.project()];
  const first = a.chatgpt.start();
  await assert.rejects(b.chatgpt.start(), code('chatgpt-busy'));
  await b.chatgpt.cancel();
  b.link.close();
  await tick(30);
  assert.equal(a.got.filter((m) => m.id).length, 0, 'still open');
  await a.chatgpt.cancel();
  assert.deepEqual(await first, { outcome: 'cancelled' });

  a.chatgpt.start().catch(() => {});
  await tick(30);
  assert.equal(s.keeper.busy, true);
  const got = a.got.length;
  a.link.close();
  await s.keeper.idle(5000);
  assert.equal(s.keeper.busy, false, 'the sign-in is over');
  await tick(30);
  assert.equal(a.got.length, got, 'a project that has gone is told nothing');
  const c = s.project();
  const again = c.chatgpt.start();
  await tick(30);
  await c.chatgpt.cancel();
  assert.deepEqual(await again, { outcome: 'cancelled' });
});

test('in the project process: what is still waiting fails when it closes, and so does anything later', async (t) => {
  const s = await setup(t, { open: () => {} });
  const a = s.project();
  const waiting = assert.rejects(a.chatgpt.start(), code('chatgpt-closing'));
  a.app.close();
  await waiting;
  await assert.rejects(a.chatgpt.status(), code('chatgpt-closing'));
  a.link.close();
  await s.keeper.idle(5000);
});

// ---- The messages ----------------------------------------------------------------------------

// A login that gives back whatever the test says.
const standIn = (over) => () => ({
  status: async () => SIGNED_OUT, start: async () => ({ outcome: 'refused' }), cancel() {},
  accessToken: async () => ({ token: 'at_x', expiresAt: 1 }), signOut: async () => ({ revoked: true }), unsaved: () => false, close: async () => true, ...over,
});

test('requests of any other shape are not answered', async (t) => {
  const asked = [];
  const note = (name) => async (...a) => { asked.push([name, ...a]); return {}; };
  const s = await setup(t, { login: standIn(Object.fromEntries(['status', 'start', 'accessToken', 'signOut'].map((n) => [n, note(n)]))) });
  const got = [];
  const link = s.keeper.connect((m) => got.push(m));
  const ok = { type: 'chatgpt', id: 1, ask: 'status' };
  for (const m of [null, 'status', 7, [], {}, { ...ok, type: 'other' }, { ...ok, id: 0 }, { ...ok, id: '1' }, { ...ok, id: 1.5 }, { ...ok, id: undefined },
    { ...ok, ask: 'refreshToken' }, { ...ok, ask: 'constructor' }, { ...ok, ask: '__proto__' }, { ...ok, ask: ['status'] },
    { ...ok, options: 'x' }, { ...ok, options: [] }, { ...ok, options: { account: 'new' } }, { ...ok, ask: 'start', options: { account: 5 } },
    { ...ok, ask: 'start', options: { account: '' } }, { ...ok, ask: 'start', options: { openBrowser: 'x' } },
    { ...ok, ask: 'accessToken', options: { rejected: {} } }, { ...ok, ask: 'accessToken', options: { rejected: 'x'.repeat(100001) } }]) link.take(m);
  await tick();
  assert.deepEqual([got, asked], [[], []]);
  link.take(ok);
  link.take(ok);                                     // the same number while the first still waits
  link.take({ ...ok, id: 2, ask: 'start', options: { account: 'new' } });
  await tick();
  assert.deepEqual(asked.find(([name]) => name === 'start'), ['start', { account: 'new' }]);
  assert.equal(got.filter((m) => m.id === 1).length, 1);
});

test('only the known parts of an answer cross, and an unknown error becomes one plain sentence', async (t) => {
  const secret = 'rt_SECRET';
  const more = { refresh_token: secret, id_token: secret };
  const s = await setup(t, { login: standIn({
    status: async () => ({ ...SIGNED_OUT, ...more, accounts: [{ key: 'k', label: 'l', active: true, signedIn: true, ...more }] }),
    start: async () => ({ outcome: 'signed-in', planUse: true, firstTime: false, ...more }),
    accessToken: async () => ({ token: 'at_x', expiresAt: 5, ...more }),
    signOut: async () => { throw Object.assign(new Error(`EACCES ${secret}`), { path: `/x/${secret}` }); },
  }) });
  const { chatgpt } = s.project();
  assert.deepEqual(await chatgpt.status(), { ...SIGNED_OUT, accounts: [{ key: 'k', label: 'l', active: true, signedIn: true }] });
  assert.deepEqual(await chatgpt.start(), { outcome: 'signed-in', planUse: true, firstTime: false });
  assert.deepEqual(await chatgpt.accessToken(), { token: 'at_x', expiresAt: 5 });
  await assert.rejects(chatgpt.signOut(), (err) => {
    assert.equal(err.message, 'Something went wrong with the ChatGPT sign-in. Try again.');
    return code('chatgpt-failed')(err);
  });
  await assert.rejects(chatgpt.start({ account: 5 }), code('chatgpt-failed'), 'a wrong question fails at once');
  assert.equal(inspect([s.wire, s.errors], { depth: 20, showHidden: true }).includes(secret), false);
});

test('a detail of an error stays in the app', async (t) => {
  const s = await setup(t, { login: standIn({ start: async () => { throw new ConflabError('chatgpt-failed', 'Words.', { status: 400 }); } }) });
  const p = s.project();
  await assert.rejects(p.chatgpt.start(), { code: 'chatgpt-failed', message: 'Words.' });
  assert.deepEqual(p.got[0], { type: 'chatgpt', id: 1, error: { code: 'chatgpt-failed', text: 'Words.' } });
});

test('no sign-out while ChatGPT works in another project; once that has ended or its window is gone, it goes', async (t) => {
  const s = await setup(t);
  const [a, b, c] = [s.project(), s.project(), s.project()];
  await a.chatgpt.start();
  await a.chatgpt.accessToken();
  await assert.rejects(b.chatgpt.signOut(), (err) => code('chatgpt-in-use')(err) && /another project/.test(err.message));
  assert.equal((await b.chatgpt.status()).signedIn, true);
  assert.equal(s.ai.revoked.length, 0);
  // Its own run is for the project's own process to judge.
  await a.chatgpt.ended();
  await c.chatgpt.accessToken();
  await assert.rejects(b.chatgpt.signOut(), code('chatgpt-in-use'));
  c.link.close();
  assert.deepEqual(await b.chatgpt.signOut(), { revoked: true });
});

test('a prompt that starts while another project signs out gets no token that is about to end', async (t) => {
  const s = await setup(t);
  const [a, b] = [s.project(), s.project()];
  await a.chatgpt.start();
  s.ai.delay = 30;
  const out = a.chatgpt.signOut();
  const token = assert.rejects(b.chatgpt.accessToken(), code('chatgpt-signed-out'));
  assert.deepEqual(await out, { revoked: true });
  await token;
});

test('quitting saves a renewed sign-in that is in memory only, and says when that did not work', async (t) => {
  let works = false;
  let kept = true;
  const s = await setup(t, { login: standIn({ unsaved: () => kept, close: async () => { if (works) kept = false; return !kept; } }) });
  assert.equal(s.keeper.busy, true, 'quitting has to wait for it');
  assert.equal(await s.keeper.idle(5000), false);
  works = true;
  assert.equal(await s.keeper.idle(5000), true);
  assert.equal(s.keeper.busy, false);
});

test('quitting waits for work that changes the sign-in, but not for ever', async (t) => {
  let finish;
  const s = await setup(t, { login: standIn({ accessToken: () => new Promise((resolve) => { finish = resolve; }) }) });
  const { chatgpt } = s.project();
  await chatgpt.status();
  assert.equal(s.keeper.busy, false);
  const token = chatgpt.accessToken();
  assert.equal(s.keeper.busy, true);
  await s.keeper.idle(20);
  assert.equal(s.keeper.busy, true, 'the limit passed first');
  const idle = s.keeper.idle(5000);
  finish({ token: 'at_x', expiresAt: 1 });
  await idle;
  assert.equal(s.keeper.busy, false);
  await token;
});

test('a listener can be taken off again', async (t) => {
  const s = await setup(t);
  const { chatgpt } = s.project();
  const seen = [];
  const off = chatgpt.onChange((x) => seen.push(x));
  off();
  await chatgpt.start();
  await tick(50);
  assert.deepEqual(seen, []);
});

// ---- The host process ------------------------------------------------------------------------

test('startHost: questions go to the sign-in even before the page is ready; closing or ending lets go of it', async () => {
  for (const end of ['stop', 'exit']) {
    const child = new EventEmitter();
    child.sent = [];
    child.postMessage = (m) => child.sent.push(m);
    child.kill = () => {};
    const took = [];
    let closed = 0;
    let post;
    const chatgpt = { connect: (p) => { post = p; return { take: (m) => took.push(m), close: () => { closed += 1; } }; } };
    const host = startHost({ fork: () => child, chatgpt });
    host.ready.catch(() => {});
    const ask = { type: 'chatgpt', id: 1, ask: 'status' };
    child.emit('message', ask);
    child.emit('message', { type: 'other' });
    assert.deepEqual(took, [ask]);
    post({ type: 'chatgpt', id: 1, answer: {} });
    assert.deepEqual(child.sent, [{ type: 'chatgpt', id: 1, answer: {} }]);
    if (end === 'stop') { host.stop(); assert.equal(closed, 1, 'at once, not when it has ended'); }
    child.postMessage = () => { throw new Error('gone'); };
    post({});
    child.emit('exit', 0);
    await host.exited;
    assert.ok(closed >= 1);
  }
});

test('the pass of a Windows computer: kept encrypted, for every project; one that something else wrote is none', async (t) => {
  const s = await setup(t, { platform: 'win32' });
  const [a, b] = [s.project(), s.project()];
  assert.deepEqual(await a.chatgpt.pass(), { text: null });
  await a.chatgpt.keepPass({ text: 'made-up pass' });
  assert.deepEqual(await b.chatgpt.pass(), { text: 'made-up pass' });
  const file = path.join(s.folder, 'windows-check.bin');
  assert.ok(!(await fsp.readFile(file, 'utf8')).includes('made-up pass'));
  await fsp.writeFile(file, 'made-up pass');
  assert.deepEqual(await b.chatgpt.pass(), { text: null });
  await a.chatgpt.keepPass({ text: 'again' });
  await a.chatgpt.keepPass({ text: null });
  assert.deepEqual(await a.chatgpt.pass(), { text: null });
  await assert.rejects(fsp.stat(file), { code: 'ENOENT' });
});
