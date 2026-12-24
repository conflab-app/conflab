// Signing in with ChatGPT (src/chatgpt-login.mjs) against a fake OpenAI on 127.0.0.1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { ConflabError } from '../src/errors.mjs';
import { chatgptLogin, dataFolder } from '../src/chatgpt-login.mjs';
import { ChatGPT } from '../src/chatgpt.mjs';
import { ALL_SCOPES, bridge, fakeOpenAI, fakeProtect, REAL } from './helpers/fake-openai.mjs';

const MIN = 60000;
const windows = process.platform === 'win32';
const NO_PLACE = 'Conflab found no safe place on this computer to keep a ChatGPT sign-in.';

// A fake OpenAI, a folder that does not exist yet, and a login over them. Everything the login
// answers or throws is kept in `out`, and searched for secrets when the test ends.
async function setup(t, options = {}) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-login-'));
  const folder = path.join(base, 'Conflab', 'chatgpt');
  const ai = await fakeOpenAI();
  const protect = fakeProtect();
  const s = { base, folder, ai, protect, clock: 0, out: [], opened: [] };
  s.make = (more = {}) => {
    const login = chatgptLogin({
      folder, protect, fetch: ai.fetch, now: () => Date.now() + s.clock,
      openBrowser: (url) => { s.opened.push(url); return ai.browser(url); }, ...options, ...more,
    });
    return Object.fromEntries(Object.entries(login).map(([name, fn]) => [name, async (...args) => {
      try {
        const answer = await fn(...args);
        s.out.push(name === 'accessToken' ? Object.keys(answer) : answer);
        return answer;
      } catch (err) {
        assert.ok(err instanceof ConflabError, `not a ConflabError: ${inspect(err)}`);
        s.out.push(err);
        throw err;
      }
    }]));
  };
  s.login = s.make();
  s.file = path.join(folder, 'signin.bin');
  const said = [];
  const real = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { real[k] = console[k]; console[k] = (...a) => said.push(a); }
  t.after(async () => {
    Object.assign(console, real);
    // Real timers again before the connection closes (Node itself resets them only after this): fetch has a real
    // one on an idle connection, a mocked clearTimeout does not clear it, and it then fails in a later test.
    t.mock.timers.reset();
    await ai.close();
    try {
      noSecrets(ai, `${inspect(s.out, { depth: 20, showHidden: true })}${s.out.map((o) => o?.stack ?? '').join('')}`, 'answers and errors');
      // Node 20 and 22 warn once that the test runner's own mock timers are experimental.
      const ours = said.filter((a) => !(a.length === 1 && /^\(node:\d+\) ExperimentalWarning: The MockTimers API /.test(a[0])));
      assert.deepEqual(ours, [], 'nothing is logged');
      noSecrets(ai, `${ai.page?.text}${JSON.stringify(ai.page?.headers)}`, 'the page in the browser');
      for (const u of ai.seen) noSecrets(ai, u, 'an address');
      await noSecretsOnDisk(s);
    } finally {
      await fsp.rm(base, { recursive: true, force: true });
    }
  });
  return s;
}

function noSecrets(ai, text, where) {
  for (const v of ai.secrets) {
    for (const form of [v, Buffer.from(v).toString('base64').replace(/=+$/, ''), encodeURIComponent(v)]) {
      assert.equal(text.includes(form), false, `a secret is in ${where}`);
    }
  }
}
async function noSecretsOnDisk(s) {
  for (const name of await fsp.readdir(s.folder).catch(() => [])) {
    const text = await fsp.readFile(path.join(s.folder, name), 'latin1');
    noSecrets(s.ai, text, name);
    for (const word of [s.ai.user.email, 'access_token', 'refresh_token', Buffer.from('refresh_token').toString('base64').slice(0, 12)]) {
      assert.equal(text.includes(word), false, `${word} is readable in ${name}`);
    }
  }
}
const code = (c) => (err) => { assert.equal(err.code, c, err.message); return true; };
const files = (s) => fsp.readdir(s.folder).catch(() => []);
const refreshes = (s) => s.ai.asked.filter(([, f]) => f.grant_type === 'refresh_token');
const exists = (p) => fsp.lstat(p).then(() => true, () => false);
// The record on disk, as only the holder of the key can read it.
const stored = async (s) => JSON.parse((await s.protect.decrypt(await fsp.readFile(s.file))).text);

test('dataFolder: the right place on each system', () => {
  assert.equal(dataFolder({ env: { HOME: '/h/a' }, platform: 'darwin' }), '/h/a/Library/Application Support/Conflab/chatgpt');
  assert.equal(dataFolder({ env: { LOCALAPPDATA: 'C:\\L' }, platform: 'win32' }), 'C:\\L\\Conflab\\chatgpt');
  assert.equal(dataFolder({ env: { USERPROFILE: 'C:\\U' }, platform: 'win32' }), 'C:\\U\\AppData\\Local\\Conflab\\chatgpt');
  assert.equal(dataFolder({ env: { HOME: '/h/a', XDG_DATA_HOME: '/x' }, platform: 'linux' }), '/x/conflab/chatgpt');
  assert.equal(dataFolder({ env: { HOME: '/h/a' }, platform: 'linux' }), '/h/a/.local/share/conflab/chatgpt');
  assert.equal(dataFolder({ env: { HOME: '/h/a', XDG_DATA_HOME: 'rel' }, platform: 'linux' }), '/h/a/.local/share/conflab/chatgpt');
});

test('the whole flow: sign in, use, sign out', async (t) => {
  const s = await setup(t);
  assert.deepEqual(await s.login.status(), { signedIn: false, label: null, needsSignIn: false, planUse: false, accounts: [] });
  assert.equal(await exists(s.folder), false, 'looking makes no folder');
  assert.deepEqual(await s.login.start(), { outcome: 'signed-in', planUse: true, firstTime: true });

  const { at, q } = s.ai.authorize[0];
  assert.equal(at, `${REAL}/api/accounts/authorize`);
  assert.match(q.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.match(q.ext_agent_host_id, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  for (const k of ['state', 'nonce', 'code_challenge']) assert.match(q[k], /^[\w-]{43}$/);
  assert.deepEqual({ ...q, redirect_uri: 0, ext_agent_host_id: 0, state: 0, nonce: 0, code_challenge: 0 }, {
    client_id: 'dynamic_agent_client', agent_name_hint: 'Conflab', response_type: 'code',
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    resource: 'https://api.openai.com/v1', code_challenge_method: 'S256',
    redirect_uri: 0, ext_agent_host_id: 0, state: 0, nonce: 0, code_challenge: 0,
  });

  assert.equal(s.ai.page.status, 200);
  assert.match(s.ai.page.text, /You can close this window/);
  assert.equal(s.ai.page.headers['cache-control'], 'no-store');
  await assert.rejects(fetch(q.redirect_uri), 'the way back is closed');

  const st = await s.login.status();
  assert.deepEqual({ ...st, accounts: st.accounts.length }, { signedIn: true, label: 'user@example.com', needsSignIn: false, planUse: true, accounts: 1 });
  assert.deepEqual({ ...st.accounts[0], key: 0 }, { key: 0, label: 'user@example.com', active: true, signedIn: true });

  const { token, expiresAt } = await s.login.accessToken();
  assert.match(token, /^at_/);
  assert.ok(expiresAt > Date.now() + 50 * MIN && expiresAt <= Date.now() + 60 * MIN);
  assert.equal(refreshes(s).length, 0);

  const refresh = (await stored(s)).accounts[0].refresh_token;
  assert.deepEqual(await s.login.signOut(), { revoked: true });
  assert.deepEqual(s.ai.revoked, [refresh]);
  const revoke = s.ai.asked.at(-1)[1];
  assert.deepEqual(revoke, { token: refresh, token_type_hint: 'refresh_token', client_id: revoke.client_id });
  const after = await s.login.status();
  assert.deepEqual([after.signedIn, after.needsSignIn, after.label], [false, false, null]);
  await assert.rejects(s.login.accessToken(), code('chatgpt-signed-out'));
  assert.deepEqual(await files(s), ['host.json'], 'the last account takes the file with it');
});

test('files are for this person only', { skip: windows && 'no such modes on Windows' }, async (t) => {
  const s = await setup(t);
  await fsp.mkdir(s.folder, { recursive: true, mode: 0o755 });
  await s.login.start();
  assert.equal((await fsp.stat(s.folder)).mode & 0o777, 0o700);
  for (const f of await files(s)) assert.equal((await fsp.stat(path.join(s.folder, f))).mode & 0o777, 0o600, f);
});

test('the file holds only encrypted bytes, and the ID token is not kept at all', async (t) => {
  const s = await setup(t);
  await s.login.start();
  await noSecretsOnDisk(s);
  const rec = await stored(s);
  assert.equal(JSON.stringify(rec).includes('id_token'), false);
});

test('signing in again uses the same client and host, fresh values, and no new registration', async (t) => {
  const s = await setup(t);
  await s.login.start();
  assert.deepEqual(await s.make().start(), { outcome: 'signed-in', planUse: true, firstTime: false });
  const [a, b] = s.ai.authorize.map((x) => x.q);
  assert.match(b.client_id, /^oaiapp_/);
  assert.equal('agent_name_hint' in b, false);
  assert.equal('id_token_hint' in b || 'login_hint' in b || 'prompt' in b, false);
  assert.equal(a.ext_agent_host_id, b.ext_agent_host_id);
  for (const k of ['state', 'nonce', 'code_challenge']) assert.notEqual(a[k], b[k]);
  assert.equal((await s.login.status()).accounts.length, 1);
});

test('another account is kept beside the first; neither changes the other', async (t) => {
  const s = await setup(t);
  await s.login.start();
  const first = (await stored(s)).accounts[0];
  s.ai.user = { sub: 'sub_second-person-0001', email: 'user@example.com' };
  s.ai.secrets.add(s.ai.user.sub);
  await s.login.start({ account: 'new' });
  const st = await s.login.status();
  assert.deepEqual(st.accounts.map((a) => [a.label, a.active]), [['user@example.com', false], ['user@example.com (2)', true]]);
  assert.deepEqual((await stored(s)).accounts[0], first);
  assert.equal(s.ai.authorize[1].q.client_id, 'dynamic_agent_client');
  // The first registration, but the second person signs in: refused, nothing changed.
  const before = await fsp.readFile(s.file);
  await assert.rejects(s.login.start({ account: st.accounts[0].key }), code('chatgpt-other-account'));
  assert.deepEqual(await fsp.readFile(s.file), before);
  await assert.rejects(s.login.start({ account: 'nope' }), code('chatgpt-no-account'));
});

// Each: what goes wrong in the browser's way back or the token. Nothing may be kept.
const bad = {
  'wrong nonce': (ai) => { ai.claims = (c) => ({ ...c, nonce: 'other' }); },
  'no nonce': (ai) => { ai.claims = ({ nonce, ...c }) => c; },
  'wrong issuer': (ai) => { ai.claims = (c) => ({ ...c, iss: `${REAL}/` }); },
  'wrong audience': (ai) => { ai.claims = (c) => ({ ...c, aud: ['oaiapp_other'] }); },
  'two audiences without azp': (ai) => { ai.claims = (c) => ({ ...c, aud: [...c.aud, 'oaiapp_other'] }); },
  'no subject': (ai) => { ai.claims = (c) => ({ ...c, sub: '' }); },
  'no iat': (ai) => { ai.claims = ({ iat, ...c }) => c; },
  'no expiry': (ai) => { ai.claims = ({ exp, ...c }) => c; },
  'empty session id': (ai) => { ai.claims = (c) => ({ ...c, sid: ' ' }); },
  'not valid yet': (ai) => { ai.claims = (c) => ({ ...c, nbf: c.iat + 600 }); },
  'another access token': (ai) => { ai.claims = (c) => ({ ...c, at_hash: 'AAAAAAAAAAAAAAAAAAAAAA' }); },
  'signed with another key': (ai) => { ai.signWith = ai.other.privateKey; },
  'unknown key id': (ai) => { ai.header = (h) => ({ ...h, kid: 'zzz' }); },
  'no signature': (ai) => { ai.header = (h) => ({ ...h, alg: 'none' }); },
  'algorithm of another kind': (ai) => { ai.header = (h) => ({ ...h, alg: 'HS256' }); },
  'algorithm that is not the key\'s': (ai) => { ai.header = (h) => ({ ...h, alg: 'ES256' }); },
  'critical header': (ai) => { ai.header = (h) => ({ ...h, crit: ['x'], x: 1 }); },
};
for (const [name, change] of Object.entries(bad)) {
  test(`refused: ${name}`, async (t) => {
    const s = await setup(t);
    change(s.ai);
    await assert.rejects(s.login.start(), code('chatgpt-not-confirmed'));
    assert.equal(await exists(s.file), false);
    assert.equal((await s.login.status()).signedIn, false);
  });
}

// Any page and any program here can send such a request: it must not end the person's sign-in.
test('a request without the right state is ignored, and the sign-in goes on', async (t) => {
  const s = await setup(t, { openBrowser: async (url) => {
    for (const other of [
      (p) => ({ ...p, state: 'x'.repeat(43) }),
      ({ state, ...p }) => p,
      (p) => `${new URLSearchParams(p)}&state=${p.state}`,
      (p) => `state=no&${new URLSearchParams(p)}`,
      () => ({ error: 'access_denied', state: 'no' }),
      () => '',
    ]) {
      s.ai.callback = other;
      await s.ai.browser(url);
      assert.deepEqual([s.ai.page.status, s.ai.page.text], [404, '']);
    }
    assert.deepEqual(s.ai.asked, [], 'no code was redeemed');
    s.ai.callback = (p) => p;
    await s.ai.browser(url);
  } });
  assert.equal((await s.login.start()).outcome, 'signed-in');
  assert.equal((await s.login.status()).signedIn, true);
});

test('refused: an expired ID token, with a word about the clock', async (t) => {
  const s = await setup(t);
  s.ai.claims = (c) => ({ ...c, exp: c.iat - 60 });
  await assert.rejects(s.login.start(), (err) => code('chatgpt-not-confirmed')(err) && /date and time/.test(err.message));
  assert.equal(await exists(s.file), false);
});

test('an ID token signed with ES256 is good too', async (t) => {
  const s = await setup(t);
  s.ai.alg = 'ES256';
  assert.equal((await s.login.start()).outcome, 'signed-in');
});

test('an ID token without an email: signed in, with a plain label', async (t) => {
  const s = await setup(t);
  s.ai.claims = ({ email, email_verified, ...c }) => c;
  await s.login.start();
  assert.equal((await s.login.status()).label, 'ChatGPT account');
});

test('consent refused: no code is redeemed, nothing is kept', async (t) => {
  const s = await setup(t);
  s.ai.callback = (p) => ({ error: 'access_denied', error_description: 'x', state: p.state });
  assert.deepEqual(await s.login.start(), { outcome: 'refused' });
  assert.deepEqual(s.ai.asked, []);
  assert.equal(await exists(s.file), false);
});

test('another error from OpenAI, no client id, a different client id', async (t) => {
  const s = await setup(t);
  s.ai.callback = (p) => ({ error: 'server_error', state: p.state });
  await assert.rejects(s.login.start(), code('chatgpt-failed'));
  s.ai.callback = ({ client_id, ...p }) => p;
  await assert.rejects(s.login.start(), code('chatgpt-failed'));
  s.ai.callback = (p) => ({ ...p, client_id: 'dynamic_agent_client' });
  await assert.rejects(s.login.start(), code('chatgpt-failed'));
  assert.deepEqual(s.ai.asked, []);
  s.ai.callback = (p) => p;
  await s.login.start();
  const n = s.ai.asked.length;
  s.ai.callback = (p) => ({ ...p, client_id: 'oaiapp_someone_else' });
  await assert.rejects(s.login.start(), code('chatgpt-not-confirmed'));
  assert.equal(s.ai.asked.length, n);
  assert.equal((await s.login.status()).signedIn, true, 'the sign-in there was stays');
});

test('a code that is not accepted: the next try uses the client just registered', async (t) => {
  const s = await setup(t);
  s.ai.tokenAnswer = () => ({ status: 400, body: { error: 'invalid_grant' } });
  await assert.rejects(s.login.start(), code('chatgpt-failed'));
  s.ai.tokenAnswer = null;
  await s.login.start();
  assert.match(s.ai.authorize[1].q.client_id, /^oaiapp_/);
  assert.equal((await s.login.status()).signedIn, true);
});

test('without the plan permission: signed in, plan use off, no token; the next sign-in asks for consent', async (t) => {
  const s = await setup(t);
  s.ai.scope = 'openid profile email offline_access';
  assert.deepEqual(await s.login.start(), { outcome: 'signed-in', planUse: false, firstTime: false });
  const st = await s.login.status();
  assert.deepEqual([st.signedIn, st.planUse, st.needsSignIn], [true, false, false]);
  await assert.rejects(s.login.accessToken(), code('chatgpt-plan-off'));
  s.ai.scope = ALL_SCOPES;
  assert.deepEqual(await s.login.start(), { outcome: 'signed-in', planUse: true, firstTime: true });
  assert.equal(s.ai.authorize[1].q.prompt, 'consent');
  assert.equal(s.ai.authorize[1].q.scope, s.ai.authorize[0].q.scope);
  assert.match((await s.login.accessToken()).token, /^at_/);
});

test('one sign-in at a time; cancel ends it and closes the way back', async (t) => {
  let address;
  const s = await setup(t, { openBrowser: (url) => { address = url; } });
  const first = s.login.start();
  await assert.rejects(s.login.start(), code('chatgpt-busy'));
  while (!address) await new Promise((r) => { setTimeout(r, 5); });
  const back = new URL(address).searchParams.get('redirect_uri');
  const u = new URL(back);
  for (const other of [`${u.origin}/`, `${back}/`, `${u.origin}/favicon.ico`, `${u.origin}//auth/callback?state=1`]) {
    assert.equal((await fetch(other)).status, 404, other);
  }
  assert.equal((await fetch(back, { method: 'POST' })).status, 404);
  // Another name for this computer (a page that points its own name at 127.0.0.1).
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: u.port, path: `${u.pathname}?state=1`, headers: { host: `evil.example:${u.port}` } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 404);
  await s.login.cancel();
  assert.deepEqual(await first, { outcome: 'cancelled' });
  await assert.rejects(fetch(back));
  await s.login.cancel();
});

test('cancel while the code is being exchanged keeps nothing', async (t) => {
  const s = await setup(t);
  s.ai.tokenAnswer = () => { s.login.cancel(); return null; };
  assert.deepEqual(await s.login.start(), { outcome: 'cancelled' });
  assert.equal(await exists(s.file), false);
});

test('a sign-in nobody finishes ends by itself', async (t) => {
  const s = await setup(t, { openBrowser: () => {}, timeoutMs: 60 });
  assert.deepEqual(await s.login.start(), { outcome: 'timed-out' });
});

test('a browser that cannot be opened, and a port that cannot be had', async (t) => {
  const s = await setup(t);
  await assert.rejects(s.make({ openBrowser: () => { throw new Error('no browser'); } }).start(), code('chatgpt-no-browser'));
  await assert.rejects(s.make({ listen: async () => { throw new Error('no port'); } }).start(), code('chatgpt-no-port'));
  assert.deepEqual(await s.login.start(), { outcome: 'signed-in', planUse: true, firstTime: true });
});

test('OpenAI out of reach during sign-in', async (t) => {
  const s = await setup(t);
  const login = s.make({ fetch: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(login.start(), code('chatgpt-offline'));
  assert.equal(await exists(s.file), false);
});

test('answers that are too long, not JSON, or lacking a token', async (t) => {
  const s = await setup(t);
  for (const body of ['x'.repeat(300 * 1024), 'not json', '{}', JSON.stringify({ access_token: 'a b\n' })]) {
    s.ai.tokenAnswer = () => ({ status: 200, body });
    await assert.rejects(s.login.start(), code('chatgpt-failed'));
  }
  assert.equal(await exists(s.file), false);
});

test('a token with less than ten minutes left is renewed, and the new one is on disk before it is given out', async (t) => {
  const s = await setup(t);
  await s.login.start();
  const old = (await stored(s)).accounts[0];
  s.clock = 49 * MIN;
  assert.equal((await s.login.accessToken()).token, old.access_token);
  s.clock = 51 * MIN;
  const { token, expiresAt } = await s.login.accessToken();
  assert.notEqual(token, old.access_token);
  assert.ok(expiresAt > Date.now() + s.clock + 10 * MIN);
  const kept = (await stored(s)).accounts[0];
  assert.equal(kept.access_token, token);
  assert.ok(s.ai.live.has(kept.refresh_token));
  assert.deepEqual(refreshes(s).map(([, f]) => f), [{
    grant_type: 'refresh_token', client_id: old.client_id, refresh_token: old.refresh_token, resource: 'https://api.openai.com/v1',
  }]);
});

// The disk is full: nothing new gets into the folder, and `what` says which files it is about.
function fullDisk(t, what = () => true) {
  const { open, writeFile } = fsp;
  const full = (p) => what(path.basename(String(p)));
  const no = () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); };
  fsp.open = async (p, flags, ...rest) => (flags === 'wx' && full(p) ? no() : open(p, flags, ...rest));
  // The file itself is still made: only its contents find no room.
  fsp.writeFile = async (p, text, o) => { if (!full(p)) return writeFile(p, text, o); await writeFile(p, '', o); return no(); };
  const free = () => Object.assign(fsp, { open, writeFile });
  t.after(free);
  return free;
}

test('a renewed sign-in that cannot be saved is used from memory, and saved at the next chance', async (t) => {
  const s = await setup(t);
  await s.login.start();
  const before = await fsp.readFile(s.file);
  s.clock = 55 * MIN;
  const free = fullDisk(t, (name) => name.startsWith('signin.bin'));
  const { token } = await s.login.accessToken();
  assert.equal((await s.login.accessToken()).token, token);
  assert.equal((await s.login.status()).signedIn, true);
  assert.deepEqual([refreshes(s).length, await s.login.unsaved()], [1, true]);
  // An hour later: renewed with the one in memory, since the one on disk is spent.
  s.clock = 110 * MIN;
  const next = (await s.login.accessToken()).token;
  assert.notEqual(next, token);
  assert.deepEqual(await fsp.readFile(s.file), before);
  assert.equal(await s.login.close(), false);
  free();
  assert.equal((await s.login.accessToken()).token, next);
  assert.deepEqual([(await stored(s)).accounts[0].access_token, await s.login.unsaved(), refreshes(s).length], [next, false, 2]);
  assert.equal(await s.login.close(), true);
  assert.equal((await s.make().accessToken()).token, next, 'the next start has it');
});

test('a disk without room for the lock either: no renewal is begun, so nothing is lost, and no lock stays', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  const free = fullDisk(t);
  await assert.rejects(s.login.accessToken(), code('chatgpt-files'));
  assert.equal(refreshes(s).length, 0);
  free();
  assert.deepEqual((await files(s)).sort(), ['host.json', 'signin.bin']);
  await s.login.accessToken();
});

test('a key store that closes during a renewal: the new sign-in is in memory, and close() saves it', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  const { encrypt } = s.protect;
  s.protect.encrypt = async () => { throw new Error('locked'); };
  const { token } = await s.login.accessToken();
  s.protect.encrypt = encrypt;
  assert.equal(await s.login.close(), true);
  assert.equal((await stored(s)).accounts[0].access_token, token);
});

test('a sign-in in memory only: another Conflab\'s newer file wins, and signing out ends both', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  let free = fullDisk(t, (name) => name.startsWith('signin.bin'));
  await s.login.accessToken();
  free();
  await s.make().start();
  const other = (await stored(s)).accounts[0];
  assert.equal(await s.login.close(), true);
  assert.equal((await stored(s)).accounts[0].access_token, other.access_token);

  s.clock = 115 * MIN;
  free = fullDisk(t, (name) => name.startsWith('signin.bin'));
  await s.login.accessToken();
  free();
  const live = [...s.ai.live];
  assert.deepEqual(await s.login.signOut(), { revoked: true });
  assert.ok(live.includes(s.ai.revoked.at(-1)), 'the one in memory was ended, not the spent one');
  assert.deepEqual([await exists(s.file), await s.login.unsaved(), await s.login.close()], [false, false, true]);
  assert.equal((await s.login.status()).signedIn, false);
});

test('two calls at once in one process renew once', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  s.ai.delay = 50;
  const other = s.make();
  const all = await Promise.all([s.login.accessToken(), s.login.accessToken(), other.accessToken()]);
  assert.equal(new Set(all.map((a) => a.token)).size, 1);
  assert.equal(refreshes(s).length, 1);
});

test('a renewal that another Conflab overtook leaves the newer tokens alone', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  const data = await stored(s);
  const newer = { ...data.accounts[0], access_token: 'at_newer-token-0001', refresh_token: 'rt_newer-token-0001', saved_at: Date.now() + s.clock, expires_at: Date.now() + s.clock + 60 * MIN };
  s.ai.secrets.add(newer.access_token).add(newer.refresh_token);
  const bytes = await s.protect.encrypt(JSON.stringify({ ...data, accounts: [newer] }));
  s.ai.tokenAnswer = () => { writeFileSync(s.file, bytes); return { status: 401, body: { error: { code: 'refresh_token_reused' } } }; };
  assert.equal((await s.login.accessToken()).token, newer.access_token);
  assert.deepEqual(await fsp.readFile(s.file), bytes);
});

// A fetch that never answers, with the clock of the code under test in the test's hands.
async function hanging(t, s) {
  let asked;
  const isAsked = new Promise((r) => { asked = r; });
  const fetch = (url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
    asked({ url, signal });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return { login: s.make({ fetch }), isAsked };
}

test('a renewal waits 30 seconds for OpenAI, since a lost answer costs the sign-in', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  const { login, isAsked } = await hanging(t, s);
  let ended = null;
  const call = login.accessToken().catch((err) => { ended = err; });
  const { signal } = await isAsked;
  t.mock.timers.tick(29999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await call;
  assert.equal(ended.code, 'chatgpt-offline');
});

test('the code exchange waits 30 seconds too', async (t) => {
  const s = await setup(t);
  const { login, isAsked } = await hanging(t, s);
  let ended = null;
  const call = login.start().catch((err) => { ended = err; });
  const { url, signal } = await isAsked;
  assert.match(url, /\/oauth\/token$/);
  t.mock.timers.tick(29999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await call;
  assert.equal(ended.code, 'chatgpt-offline');
});

test('a renewal answered after 6 seconds counts, and a second Conflab waits for it', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  s.ai.delay = 6000;
  const [a, b] = await Promise.all([s.login.accessToken(), s.make().accessToken()]);
  assert.equal(a.token, b.token);
  assert.equal(refreshes(s).length, 1);
});

test('a token OpenAI refused before its time is renewed once', async (t) => {
  const s = await setup(t);
  await s.login.start();
  const { token: rejected } = await s.login.accessToken();
  const all = await Promise.all([s.login.accessToken({ rejected }), s.login.accessToken({ rejected }), s.make().accessToken({ rejected })]);
  assert.equal(new Set(all.map((x) => x.token)).size, 1);
  assert.notEqual(all[0].token, rejected);
  assert.equal(refreshes(s).length, 1);
  // The stored token is another one, and good: no renewal.
  assert.deepEqual(await s.login.accessToken({ rejected }), all[0]);
  assert.equal(refreshes(s).length, 1);
  // It is another one, but nearly over: renewed as ever.
  s.clock = 55 * MIN;
  assert.notEqual((await s.login.accessToken({ rejected })).token, all[0].token);
  assert.equal(refreshes(s).length, 2);
});

test('a refused token whose renewal fails: for now, the sign-in stays; for good, a sign-in is needed', async (t) => {
  const s = await setup(t);
  await s.login.start();
  const { token: rejected } = await s.login.accessToken();
  s.ai.tokenAnswer = () => ({ status: 503, body: {} });
  await assert.rejects(s.login.accessToken({ rejected }), code('chatgpt-failed'));
  assert.equal((await s.login.status()).signedIn, true);
  s.ai.tokenAnswer = () => ({ status: 400, body: { error: 'invalid_grant' } });
  await assert.rejects(s.login.accessToken({ rejected }), code('chatgpt-sign-in-again'));
  assert.equal(refreshes(s).length, 2);
  const st = await s.login.status();
  assert.deepEqual([st.signedIn, st.needsSignIn], [false, true]);
});

test('signing out while a first sign-in is being saved leaves no sign-in', async (t) => {
  const s = await setup(t);
  let out;
  const encrypt = s.protect.encrypt;
  s.protect.encrypt = async (text) => { out ??= s.login.signOut(); await new Promise((r) => { setTimeout(r, 30); }); return encrypt(text); };
  await s.login.start();
  assert.deepEqual(await out, { revoked: true });
  assert.equal((await s.login.status()).signedIn, false);
  assert.equal(s.ai.revoked.length, 1);
});

test('two processes at once renew once', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.ai.delay = 150;
  const at = (rel) => JSON.stringify(new URL(rel, import.meta.url).href);
  const script = `
    import { chatgptLogin } from ${at('../src/chatgpt-login.mjs')};
    import { bridge, fakeProtect } from ${at('./helpers/fake-openai.mjs')};
    import { createHash } from 'node:crypto';
    const { folder, port, key } = JSON.parse(process.env.TEST_LOGIN);
    const login = chatgptLogin({ folder, protect: fakeProtect(Buffer.from(key, 'hex')), fetch: bridge(port), now: () => Date.now() + 55 * 60000, openBrowser() {} });
    const { token } = await login.accessToken();
    process.stdout.write(createHash('sha256').update(token).digest('hex'));`;
  const run = () => new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, TEST_LOGIN: JSON.stringify({ folder: s.folder, port: s.ai.port, key: s.protect.key.toString('hex') }) },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', () => resolve(out));
  });
  const [a, b] = await Promise.all([run(), run()]);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, b);
  assert.equal(refreshes(s).length, 1);
});

test('the lock of a process that is gone is taken over after 60 seconds, not before', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  const lock = path.join(s.folder, 'signin.lock');
  await fsp.writeFile(lock, 'gone');
  const old = (ms) => fsp.utimes(lock, new Date(Date.now() - ms), new Date(Date.now() - ms));
  await old(59000);
  const started = Date.now();
  await Promise.all([s.login.accessToken(), s.make().accessToken()]);
  assert.ok(Date.now() - started > 700, 'waited until it was 60 s old');
  assert.equal(refreshes(s).length, 1);
  assert.deepEqual((await files(s)).sort(), ['host.json', 'signin.bin']);
});

test('a renewal OpenAI refuses for good: tokens deleted, sign-in needed, same client next time', async (t) => {
  for (const [status, body] of [
    [400, { error: 'invalid_grant' }], [401, { error: { code: 'refresh_token_expired' } }], [401, { error: { code: 'refresh_token_invalidated' } }],
    [401, { code: 'token_expired' }], [401, { error: 'invalid_refresh_token' }], [401, { error: { code: 'refresh_token_reused' } }],
  ]) {
    const s = await setup(t);
    await s.login.start();
    s.clock = 55 * MIN;
    s.ai.tokenAnswer = (f) => ({ status, body: { ...body, message: `about ${f.refresh_token}` } });
    await assert.rejects(s.login.accessToken(), code('chatgpt-sign-in-again'));
    const kept = (await stored(s)).accounts[0];
    assert.deepEqual([kept.access_token, kept.refresh_token], [null, null]);
    const st = await s.login.status();
    assert.deepEqual([st.signedIn, st.needsSignIn, st.label], [false, true, 'user@example.com']);
    await assert.rejects(s.login.accessToken(), code('chatgpt-sign-in-again'));
    s.ai.tokenAnswer = null;
    s.clock = 0;
    await s.login.start();
    assert.equal(s.ai.authorize[1].q.client_id, kept.client_id);
    assert.equal((await s.login.status()).needsSignIn, false);
  }
});

test('a client OpenAI no longer knows: the next sign-in registers again and takes its place', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  s.ai.tokenAnswer = () => ({ status: 401, body: { error: 'invalid_client' } });
  await assert.rejects(s.login.accessToken(), code('chatgpt-sign-in-again'));
  s.ai.tokenAnswer = null;
  s.clock = 0;
  await s.login.start();
  assert.equal(s.ai.authorize[1].q.client_id, 'dynamic_agent_client');
  assert.equal((await s.login.status()).accounts.length, 1);
});

test('a renewal that fails for now keeps the sign-in', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  const before = await fsp.readFile(s.file);
  await assert.rejects(s.make({ fetch: async () => { throw new Error('offline'); } }).accessToken(), code('chatgpt-offline'));
  for (const status of [500, 503, 429, 403]) {
    s.ai.tokenAnswer = () => ({ status, body: { detail: 'later' } });
    await assert.rejects(s.login.accessToken(), (err) => code('chatgpt-failed')(err) && err.detail.status === status);
  }
  assert.deepEqual(await fsp.readFile(s.file), before);
  s.ai.tokenAnswer = null;
  assert.match((await s.login.accessToken()).token, /^at_/);
});

test('a renewal that comes back without the plan permission gives no token', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 55 * MIN;
  s.ai.scope = 'openid profile email offline_access';
  await assert.rejects(s.login.accessToken(), code('chatgpt-plan-off'));
  assert.equal((await s.login.status()).planUse, false);
});

test('a refresh token older than 30 days: status says a sign-in is needed', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.clock = 31 * 24 * 60 * MIN;
  const st = await s.login.status();
  assert.deepEqual([st.signedIn, st.needsSignIn], [false, true]);
});

test('signing out when OpenAI cannot confirm: tokens deleted, and said so', async (t) => {
  const s = await setup(t);
  for (const [answer, tries] of [[{ status: 503, body: {} }, 3], [{ status: 400, body: {} }, 1]]) {
    await s.login.start();
    s.ai.asked.length = 0;
    s.ai.revokeAnswer = () => answer;
    assert.deepEqual(await s.login.signOut(), { revoked: false });
    assert.equal(s.ai.asked.length, tries);
    assert.equal(await exists(s.file), false);
  }
  await s.login.start();
  assert.deepEqual(await s.make({ fetch: async () => { throw new Error('offline'); } }).signOut(), { revoked: false });
  assert.equal(await exists(s.file), false);
});

test('signing out one of two keeps the file for the other; with the last it goes, and its client is used again', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.ai.user = { sub: 'sub_second-person-0001', email: 'other@example.com' };
  s.ai.secrets.add(s.ai.user.sub);
  await s.login.start({ account: 'new' });
  const { accounts } = await s.login.status();
  await s.login.signOut({ account: accounts[0].key });
  assert.equal(await exists(s.file), true);
  assert.equal((await s.login.status()).signedIn, true);
  await s.login.signOut();
  assert.equal(await exists(s.file), false);
  await s.login.start();
  assert.match(s.ai.authorize.at(-1).q.client_id, /^oaiapp_/);
});

test('on Windows, where ChatGPT is refused, the page\'s sign-out ends every account and deletes the file', async (t) => {
  const s = await setup(t);
  await s.login.start();
  s.ai.user = { ...s.ai.user, email: 'second@example.com', sub: 'user-second' };
  await s.login.start({ account: 'new' });
  const gpt = new ChatGPT({ root: s.folder, login: s.login, env: {}, changed: () => {}, platform: 'win32' });
  await gpt.look();
  assert.deepEqual([gpt.view().kept, gpt.view().accounts.length], [true, 2]);
  const revoked = s.ai.asked.length;
  await gpt.signOut(null);
  assert.equal(await exists(s.file), false);
  assert.deepEqual([gpt.view().kept, gpt.view().signOutNote], [false, null]);
  assert.ok(s.ai.asked.length > revoked, 'OpenAI was told');
});

test('a key store the person refused says to restart, before a browser opens', async (t) => {
  const s = await setup(t);
  const refused = async () => { throw Object.assign(new Error('x'), { isTemporarilyUnavailable: true }); };
  const login = s.make({ protect: { ...s.protect, available: refused } });
  await assert.rejects(login.start(), (err) => code('safe-place-busy')(err) && /Restart Conflab/.test(err.message));
  assert.deepEqual(s.opened, []);
});

test('the refresh token is sent to no address but OpenAI\'s', async (t) => {
  const s = await setup(t);
  for (const at of ['https://openai.com.evil.example/x', 'http://auth.openai.com/x', 'https://u:p@auth.openai.com/x', 'https://evilopenai.com/x', 7]) {
    await s.login.start();
    s.ai.revocationEndpoint = at;
    s.ai.seen.length = 0;
    assert.deepEqual(await s.login.signOut(), { revoked: false });
    assert.deepEqual([...new Set(s.ai.seen)], [`${REAL}/.well-known/openid-configuration`]);
  }
});

test('signing out: twice, without a sign-in, and while one is open', async (t) => {
  const s = await setup(t);
  assert.deepEqual(await s.login.signOut(), { revoked: true });
  assert.equal(await exists(s.folder), false);
  await s.login.start();
  await s.login.signOut();
  assert.deepEqual(await s.login.signOut(), { revoked: true });
  assert.equal(s.ai.revoked.length, 1);
  const login = s.make({ openBrowser() {} });
  const open = login.start();
  await new Promise((r) => { setTimeout(r, 50); });
  await login.signOut();
  assert.deepEqual(await open, { outcome: 'cancelled' });
});

test('no safe place: nothing is written, the browser stays closed', async (t) => {
  const s = await setup(t);
  const without = [undefined, { ...s.protect, available: async () => false }, { ...s.protect, available: async () => { throw new Error('x'); } }];
  for (const protect of without) {
    const login = s.make({ protect });
    assert.deepEqual(await login.status(), { signedIn: false, unavailable: true });
    await assert.rejects(login.start(), (err) => code('no-safe-place')(err) && err.message === NO_PLACE);
    await assert.rejects(login.accessToken(), code('no-safe-place'));
    assert.deepEqual(await login.signOut(), { revoked: true });
  }
  assert.deepEqual(s.opened, []);
  assert.equal(await exists(path.dirname(s.folder)), false);
  // A sign-in kept earlier can still be deleted, though not ended at OpenAI.
  await s.login.start();
  assert.deepEqual(await s.make({ protect: undefined }).signOut(), { revoked: false });
  assert.equal(await exists(s.file), false);
});

test('a file this computer cannot decrypt is kept until a new sign-in replaces it', async (t) => {
  const s = await setup(t);
  await s.login.start();
  const before = await fsp.readFile(s.file);
  s.protect.key = randomBytes(32);
  assert.deepEqual(await s.login.status(), { signedIn: false, label: null, needsSignIn: true, planUse: false, accounts: [] });
  await assert.rejects(s.login.accessToken(), code('chatgpt-sign-in-again'));
  assert.deepEqual(await fsp.readFile(s.file), before);
  await s.login.start();
  assert.equal((await s.login.status()).signedIn, true);
  assert.equal(s.ai.authorize[0].q.ext_agent_host_id, s.ai.authorize[1].q.ext_agent_host_id, 'the host stays the same');
  s.protect.key = randomBytes(32);
  assert.deepEqual(await s.login.signOut(), { revoked: false });
  assert.equal(await exists(s.file), false);
});

test('damaged contents count as signed out', async (t) => {
  const s = await setup(t);
  await s.login.start();
  for (const text of ['', 'not json', '[]', '{"version":1,"accounts":[{"key":1}]}', '{"version":2,"accounts":[]}']) {
    await fsp.writeFile(s.file, await s.protect.encrypt(text));
    assert.equal((await s.login.status()).signedIn, false, text);
  }
  await fsp.writeFile(path.join(s.folder, 'host.json'), 'broken');
  await s.login.start();
  assert.equal((await s.login.status()).signedIn, true);
});

test('a keychain that is busy is an error to try again, not a sign-out', async (t) => {
  const s = await setup(t);
  await s.login.start();
  const before = await fsp.readFile(s.file);
  s.protect.busy = true;
  s.clock = 55 * MIN;
  for (const call of ['status', 'accessToken', 'start']) await assert.rejects(s.login[call](), code('safe-place-busy'), call);
  assert.deepEqual(await fsp.readFile(s.file), before);
  assert.equal(s.opened.length, 1, 'no browser');
  s.protect.busy = false;
  assert.equal((await s.login.status()).signedIn, true);
  // Someone who asks to sign out is signed out here all the same, and told it was not confirmed.
  s.protect.busy = true;
  assert.deepEqual(await s.login.signOut(), { revoked: false });
  assert.equal(await exists(s.file), false);
});

test('when the system asks for it, the file is encrypted again', async (t) => {
  const s = await setup(t);
  await s.login.start();
  const before = await fsp.readFile(s.file);
  s.protect.renew = true;
  const { token } = await s.login.accessToken();
  assert.notDeepEqual(await fsp.readFile(s.file), before);
  assert.equal((await stored(s)).accounts[0].access_token, token);
  assert.equal(refreshes(s).length, 0);
});

test('a crash between encrypting and renaming leaves no plain text, and the rest is removed', async (t) => {
  const s = await setup(t);
  const { rename, rm } = fsp;
  fsp.rename = async (from, to) => { if (to === s.file) throw new Error('crash'); return rename(from, to); };
  fsp.rm = async (p, o) => { if (String(p).endsWith('.tmp')) return undefined; return rm(p, o); };
  try {
    await assert.rejects(s.login.start(), code('chatgpt-files'));
  } finally { Object.assign(fsp, { rename, rm }); }
  assert.equal((await files(s)).filter((f) => f.startsWith('signin.bin.')).length, 1);
  await noSecretsOnDisk(s);
  await s.login.start();
  assert.deepEqual((await files(s)).sort(), ['host.json', 'signin.bin']);
});

test('a link in place of the folder or a file is refused', { skip: windows && 'links need rights on Windows' }, async (t) => {
  const s = await setup(t);
  await s.login.start();
  const real = path.join(s.base, 'elsewhere');
  await fsp.rename(s.folder, real);
  await fsp.symlink(real, s.folder);
  for (const call of ['status', 'start', 'accessToken', 'signOut']) await assert.rejects(s.login[call](), code('chatgpt-files'), call);
  await fsp.rm(s.folder);
  await fsp.rename(real, s.folder);
  for (const name of ['signin.bin', 'host.json']) {
    const moved = path.join(s.base, name);
    await fsp.rename(path.join(s.folder, name), moved);
    await fsp.symlink(moved, path.join(s.folder, name));
    const before = await fsp.readFile(moved);
    await assert.rejects(s.login.start(), code('chatgpt-files'), name);
    assert.deepEqual(await fsp.readFile(moved), before);
    await fsp.rm(path.join(s.folder, name));
    await fsp.rename(moved, path.join(s.folder, name));
  }
  assert.equal((await s.login.status()).signedIn, true);
});
