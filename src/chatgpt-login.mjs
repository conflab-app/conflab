// "Sign in with ChatGPT" for open-source apps, as OpenAI's pages describe it:
// https://developers.openai.com/siwc/token-sharing-open-source
// The sign-in is one file in Conflab's own data folder, outside every project. It holds only what
// `protect` (the operating system's key store, given by the desktop app) encrypted: without a
// `protect` that works, nothing is written. Beside it are the host id, which is not a secret, and
// a lock, so that two Conflabs never renew at the same moment.
// No token, code, id, address or answer of OpenAI's is ever put in an error or a log: errors carry
// a fixed text and at most an HTTP status or a file error's code.
import crypto from 'node:crypto';
import fsp, { constants } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { renameWithRetry } from './local.mjs';

const ISSUER = 'https://auth.openai.com';
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const JWKS = `${ISSUER}/.well-known/jwks.json`;
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const RESOURCE = 'https://api.openai.com/v1';
const NEW_CLIENT = 'dynamic_agent_client';
const PLAN = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN}`;
// Only the port may differ between sign-ins, so this path must never change.
const CALLBACK = '/auth/callback';
// OpenAI asks for the same name everywhere: Codex's clientInfo.name has to match it.
export const AGENT_NAME = 'Conflab';
// The sign-in's file in the data folder. The app looks whether it is there before it asks the key store.
export const SIGN_IN_FILE = 'signin.bin';

const MIN_LEFT_MS = 10 * 60000;
const SIGN_IN_MS = 10 * 60000;
const TOKEN_SECONDS = 3600;                   // when an answer does not say
const REFRESH_LIFE_MS = 30 * 24 * 3600000;
const SKEW_S = 5;
const FETCH_MS = 5000;
// A renewal ends the old refresh token at OpenAI, so an answer given up on costs the person their
// sign-in. Well under LOCK_STALE_MS, so that no one takes the lock over while its holder waits.
const TOKEN_MS = 30000;
const MAX_BYTES = 256 * 1024;
const LOCK_STALE_MS = 60000;
const LOCK_WAIT_MS = 75000;                   // longer than a lock left by a crash lasts
const LOCK_POLL_MS = 50;
const REVOKE_WAITS_MS = [0, 500, 1500];

const REFRESH_ENDED = ['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
  'refresh_token_invalidated', 'refresh_token_reused'];

export const TEXT = {
  'no-safe-place': 'Conflab found no safe place on this computer to keep a ChatGPT sign-in.',
  'safe-place-busy': "Conflab could not open this computer's key store, where your ChatGPT sign-in is kept. Restart Conflab, and allow it when your computer asks.",
  'chatgpt-signed-out': 'You are not signed in with ChatGPT.',
  'chatgpt-sign-in-again': 'Your ChatGPT sign-in has ended. Sign in with ChatGPT again.',
  'chatgpt-plan-off': 'Conflab may not use your ChatGPT plan yet. Sign in with ChatGPT again and allow it.',
  'chatgpt-offline': 'Conflab could not reach OpenAI. Check your internet connection and try again.',
  'chatgpt-failed': 'The sign-in at OpenAI did not work. Try again in a few minutes.',
  'chatgpt-not-confirmed': 'Conflab could not confirm that this sign-in came from OpenAI, so nothing was saved. Try again.',
  'chatgpt-other-account': 'You signed in with a different ChatGPT account, so nothing was changed. To use that one, add it as another account.',
  'chatgpt-no-account': 'That ChatGPT account is not saved on this computer.',
  'chatgpt-in-use': 'ChatGPT is working in another project that is open in Conflab. Wait until it is done or stop it there, then sign out.',
  'chatgpt-busy': 'A sign-in with ChatGPT is already open in your browser.',
  'chatgpt-no-browser': 'Conflab could not open your browser to sign in.',
  'chatgpt-no-port': 'Conflab could not get ready for the answer from your browser. Try again.',
  'chatgpt-files': 'Conflab could not use the folder where it keeps the ChatGPT sign-in. Check that you may write to it and that it is not a link.',
};
const CLOCK = "The sign-in from OpenAI is already out of date. Check this computer's date and time, then try again.";
const fail = (code, detail) => new ConflabError(code, TEXT[code], detail);

const PAGE = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Conflab</title>'
  + '<p>You can close this window. Conflab shows whether the sign-in worked.</p></html>';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v !== '';
// A token goes into a header and an environment variable: visible ASCII only.
const isToken = (v) => typeof v === 'string' && /^[\x21-\x7e]+$/.test(v);
const isClientId = (v) => typeof v === 'string' && /^[\w.-]{1,256}$/.test(v) && v !== NEW_CLIENT;
const HOST = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function dataFolder({ env = process.env, platform = process.platform } = {}) {
  if (platform === 'win32') {
    const { join } = path.win32;
    const local = env.LOCALAPPDATA || join(env.USERPROFILE || os.homedir(), 'AppData', 'Local');
    return join(local, 'Conflab', 'chatgpt');
  }
  const { join, isAbsolute } = path.posix;
  const home = env.HOME || os.homedir();
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Conflab', 'chatgpt');
  const xdg = env.XDG_DATA_HOME;
  // A relative path there is to be ignored, says the XDG specification.
  return join(xdg && isAbsolute(xdg) ? xdg : join(home, '.local', 'share'), 'conflab', 'chatgpt');
}

// ---- The ID token ----------------------------------------------------------------------------

function part(text) {
  if (!/^[\w-]+$/.test(text)) return null;
  try {
    const v = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    return isObject(v) ? v : null;
  } catch { return null; }
}

function signedBy(jwks, header, data, signature) {
  const keys = (Array.isArray(jwks?.keys) ? jwks.keys : []).filter((k) => isObject(k) && k.kid === header.kid);
  const [jwk] = keys;
  if (keys.length !== 1 || !isText(header.kid)) return false;
  if ((jwk.use ?? 'sig') !== 'sig' || (jwk.alg ?? header.alg) !== header.alg) return false;
  try {
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const d = key.asymmetricKeyDetails;
    if (header.alg === 'RS256' && key.asymmetricKeyType === 'rsa' && d.modulusLength >= 2048) {
      return crypto.verify('sha256', data, key, signature);
    }
    if (header.alg === 'ES256' && key.asymmetricKeyType === 'ec' && d.namedCurve === 'prime256v1') {
      return crypto.verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
    }
  } catch { /* not a usable key: not confirmed */ }
  return false;
}

// The claims of an ID token that is OpenAI's, for this client and this attempt; else throws.
function verifyIdToken(idToken, { jwks, clientId, nonce, accessToken, nowMs }) {
  const no = () => fail('chatgpt-not-confirmed');
  const parts = typeof idToken === 'string' ? idToken.split('.') : [];
  if (parts.length !== 3 || !/^[\w-]+$/.test(parts[2])) throw no();
  const header = part(parts[0]);
  const c = part(parts[1]);
  if (!header || !c || 'crit' in header) throw no();
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  if (!signedBy(jwks, header, data, Buffer.from(parts[2], 'base64url'))) throw no();
  const audience = Array.isArray(c.aud) ? c.aud : [c.aud];
  const now = nowMs / 1000;
  if (c.iss !== ISSUER || !audience.includes(clientId) || c.nonce !== nonce || !isText(c.sub)) throw no();
  if ((audience.length > 1 || c.azp !== undefined) && c.azp !== clientId) throw no();
  if (!Number.isFinite(c.exp) || !Number.isFinite(c.iat)) throw no();
  if (c.sid !== undefined && (typeof c.sid !== 'string' || !c.sid.trim())) throw no();
  if (c.nbf !== undefined && !(c.nbf <= now + SKEW_S)) throw no();
  if (c.at_hash !== undefined) {
    const half = crypto.createHash('sha256').update(accessToken).digest().subarray(0, 16).toString('base64url');
    if (c.at_hash !== half) throw no();
  }
  if (c.exp <= now - SKEW_S) throw new ConflabError('chatgpt-not-confirmed', CLOCK);
  return c;
}

// ---- The record ------------------------------------------------------------------------------

// { version: 1, active: key, accounts: [...] }: one entry for each client OpenAI issued, with the
// account that approved it. `key` is Conflab's own name for it. After signing out the entry stays,
// without tokens, so that the next sign-in uses the same client. `ended` says why there are no
// tokens when the person did not sign out: 'session', or 'client' (OpenAI no longer knows it).
function cleanAccount(a) {
  if (!isObject(a) || !isText(a.key) || !isText(a.subject) || !isClientId(a.client_id)) return null;
  const has = isToken(a.access_token) && Number.isFinite(a.expires_at) && Number.isFinite(a.saved_at);
  return {
    key: a.key,
    email: isText(a.email) ? a.email : null,
    issuer: ISSUER,
    subject: a.subject,
    client_id: a.client_id,
    scopes: Array.isArray(a.scopes) ? a.scopes.filter(isText) : [],
    access_token: has ? a.access_token : null,
    refresh_token: has && isToken(a.refresh_token) ? a.refresh_token : null,
    expires_at: has ? a.expires_at : null,
    saved_at: has ? a.saved_at : null,
    ended: ['session', 'client'].includes(a.ended) ? a.ended : null,
    welcomed: a.welcomed === true,
  };
}
function cleanData(v) {
  if (!isObject(v) || v.version !== 1 || !Array.isArray(v.accounts)) return null;
  const accounts = v.accounts.map(cleanAccount);
  return accounts.includes(null) ? null : { version: 1, active: isText(v.active) ? v.active : null, accounts };
}
const EMPTY = () => ({ version: 1, active: null, accounts: [] });
const NO_TOKENS = { access_token: null, refresh_token: null, expires_at: null, saved_at: null };
const activeOf = (data) => data.accounts.find((a) => a.key === data.active) ?? null;
const hasPlan = (a) => a.scopes.includes(PLAN);

const cleanEmail = (v) => (typeof v === 'string' && v.length <= 254 && /^[^\s\p{C}]+@[^\s\p{C}]+$/u.test(v) ? v : null);
// OpenAI asks for a label that tells registrations with the same email apart.
function labels(accounts) {
  const seen = new Map();
  return accounts.map((a) => {
    const name = a.email ?? 'ChatGPT account';
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name} (${n})`;
  });
}

// The parts of a token answer Conflab keeps, or null when it holds no usable access token.
// `askedAt` is before the request, so a slow answer never makes a token look younger.
function tokensFrom(json, askedAt, old = null) {
  if (!isObject(json) || !isToken(json.access_token)) return null;
  if (json.token_type !== undefined && !/^bearer$/i.test(json.token_type)) return null;
  const seconds = Number.isFinite(json.expires_in) && json.expires_in > 0 ? json.expires_in : TOKEN_SECONDS;
  return {
    access_token: json.access_token,
    refresh_token: isToken(json.refresh_token) ? json.refresh_token : old?.refresh_token ?? null,
    expires_at: askedAt + seconds * 1000,
    saved_at: askedAt,
    scopes: typeof json.scope === 'string' ? json.scope.split(' ').filter(Boolean) : old?.scopes ?? [],
  };
}

// The error codes OpenAI may give, in any of the places it puts them. Used only to compare.
const errorCodes = (json) => [json?.error, json?.error?.code, json?.code].filter(isText);

// ---- The login -------------------------------------------------------------------------------

// `protect`: { available(): Promise<boolean>, encrypt(text): Promise<Buffer>,
//   decrypt(buffer): Promise<{ text, renew }> }. `available` and `decrypt` reject with an error that
//   has isTemporarilyUnavailable: true when the key store may answer later (the person refused it: a
//   Mac asks again only after a restart); any other rejection means there is none, or that this file
//   cannot be read on this computer.
// `openBrowser(url)` opens the person's own browser. `listen(server)` starts it on 127.0.0.1 and
// resolves to the port.
export function chatgptLogin({
  folder = dataFolder(), protect = null, fetch = globalThis.fetch, now = () => Date.now(),
  listen = listenOnLoopback, openBrowser, timeoutMs = SIGN_IN_MS,
}) {
  const file = path.join(folder, SIGN_IN_FILE);
  const hostFile = path.join(folder, 'host.json');
  const lockFile = path.join(folder, 'signin.lock');
  let running = null;         // the sign-in under way: { signal, end(outcome), outcome, done }
  let unfinished = null;      // a client OpenAI issued in a try that then failed: used by the next
  // A renewed sign-in that could not be saved, { data, over }: the one on disk (`over`, its bytes) is
  // spent, so this one is used until a save works.
  let kept = null;

  async function safePlace() {
    try {
      return Boolean(protect) && (await protect.available()) === true;
    } catch (err) {
      if (err?.isTemporarilyUnavailable === true) throw fail('safe-place-busy');
      return false;
    }
  }
  async function needSafePlace() {
    if (!(await safePlace())) throw fail('no-safe-place');
  }

  // -- Files. Every raw error becomes 'chatgpt-files' (they carry paths).
  async function onDisk(work) {
    try {
      return await work();
    } catch (err) {
      if (err instanceof ConflabError) throw err;
      throw fail('chatgpt-files', { code: typeof err?.code === 'string' ? err.code : null });
    }
  }
  async function kind(p) {
    try {
      const st = await fsp.lstat(p);
      return st.isDirectory() ? 'folder' : st.isFile() ? 'file' : 'other';
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }
  // A link, or anything else that is not a plain file, is refused, never followed.
  async function readBytes(p) {
    const dir = await kind(folder);
    if (dir === null) return null;
    if (dir !== 'folder') throw fail('chatgpt-files');
    for (let i = 0; ; i++) {
      const what = await kind(p);
      if (what === null) return null;
      if (what !== 'file') throw fail('chatgpt-files');
      let fh;
      try {
        fh = await fsp.open(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        return await fh.readFile();
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        // Windows: held for a moment by another program.
        if (i >= 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(err?.code)) throw err;
      } finally {
        await fh?.close();
      }
      await sleep(LOCK_POLL_MS);
    }
  }
  // Temp file, then rename: a crash leaves the old file or the new one. `bytes` is what may be on
  // disk for good, so for the sign-in it is always the encrypted form.
  async function writeBytes(p, bytes) {
    const tmp = `${p}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      const fh = await fsp.open(tmp, 'wx', 0o600);
      try {
        await fh.writeFile(bytes);
        await fh.sync();
      } finally { await fh.close(); }
      await renameWithRetry(tmp, p);
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => {});
    }
  }

  // -> { data, renew }; data is null when there is no sign-in to read: no file (`there` false),
  // or one that cannot be decrypted or is damaged.
  async function read() {
    const bytes = await onDisk(() => readBytes(file));
    // Another file, or none: another Conflab signed in, renewed or signed out since.
    if (kept && !(bytes && kept.over.equals(bytes))) kept = null;
    if (kept) return { there: true, data: kept.data, renew: false };
    if (bytes === null) return { there: false, data: null, renew: false };
    let plain;
    try {
      plain = await protect.decrypt(bytes);
    } catch (err) {
      if (err?.isTemporarilyUnavailable === true) throw fail('safe-place-busy');
      return { there: true, data: null, renew: false };
    }
    let data = null;
    try { data = cleanData(JSON.parse(plain.text)); } catch { /* damaged */ }
    return { there: true, data, renew: plain.renew === true };
  }
  async function save(data) {
    let bytes;
    try { bytes = await protect.encrypt(JSON.stringify(data)); } catch { throw fail('safe-place-busy'); }
    await onDisk(() => writeBytes(file, bytes));
    kept = null;
  }
  // For what OpenAI has changed already: a disk that is full must not cost the person their sign-in.
  async function saveOrKeep(data) {
    const over = await onDisk(() => readBytes(file)).catch(() => null);
    await save(data).catch((err) => {
      if (!over) throw err;
      kept = { data, over };
    });
  }
  async function saveKept() {
    if (kept) await locked(async () => { await read(); if (kept) await save(kept.data); });
  }
  const unsaved = () => kept !== null;
  // Before the app ends. -> false when a renewed sign-in is lost with it.
  async function close() {
    await saveKept().catch(() => {});
    return !unsaved();
  }

  // -- The lock: a file made with 'wx' that names its holder. One older than LOCK_STALE_MS was
  // left by a crash: whoever gets the claim on it (another 'wx' file, as in lock.mjs) renames a
  // new one over it. The requests made under it end well before that. A question from the key
  // store may not, so renew() looks again before it deletes anything.
  async function takeLock() {
    const mine = random(16);
    const until = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        await fsp.writeFile(lockFile, mine, { flag: 'wx', mode: 0o600 });
        return mine;
      } catch (err) {
        if (!['EEXIST', 'EBUSY', 'EPERM', 'EACCES'].includes(err?.code)) {
          // On a full disk the file is made and stays empty. Left there, it would lock for a minute.
          if (await lockText() === '') await fsp.rm(lockFile, { force: true }).catch(() => {});
          throw err;
        }
        // Not there, yet it cannot be made: the folder cannot be written to.
        if (err.code !== 'EEXIST' && await kind(lockFile) === null && process.platform !== 'win32') throw err;
        if (Date.now() > until) throw err;
      }
      if (await replaceStaleLock(mine)) return mine;
      await sleep(LOCK_POLL_MS);
    }
  }
  const lockText = () => fsp.readFile(lockFile, 'utf8').catch(() => null);
  async function replaceStaleLock(mine) {
    const st = await fsp.lstat(lockFile).catch(() => null);
    if (!st || Math.abs(Date.now() - st.mtimeMs) < LOCK_STALE_MS) return false;
    const seen = await lockText();
    if (seen === null) return false;
    const claim = `${lockFile}.${crypto.createHash('sha256').update(seen).digest('hex').slice(0, 12)}.claim`;
    try { await fsp.writeFile(claim, '', { flag: 'wx', mode: 0o600 }); } catch { return false; }
    try {
      if (await lockText() !== seen) return false;
      await writeBytes(lockFile, mine);
      return await lockText() === mine;
    } finally {
      await fsp.rm(claim, { force: true }).catch(() => {});
    }
  }
  async function locked(work) {
    const mine = await onDisk(async () => {
      await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
      if (await kind(folder) !== 'folder') throw fail('chatgpt-files');
      await fsp.chmod(folder, 0o700);
      const taken = await takeLock();
      // Only the lock's holder writes here, so any other temp file was left by a crash.
      for (const name of await fsp.readdir(folder)) {
        if (/^(?:signin\.bin|host\.json)\..+\.tmp$/.test(name)) await fsp.rm(path.join(folder, name), { force: true });
      }
      return taken;
    });
    try {
      return await work();
    } finally {
      if (await lockText() === mine) await fsp.rm(lockFile, { force: true }).catch(() => {});
    }
  }

  // This installation's name at OpenAI: made once, before the first sign-in, and kept.
  async function hostId() {
    const bytes = await readBytes(hostFile);
    try {
      const { host } = JSON.parse(bytes?.toString('utf8') ?? '');
      if (HOST.test(host)) return host;
    } catch { /* none yet, or damaged */ }
    const host = `urn:uuid:${crypto.randomUUID()}`;
    await writeBytes(hostFile, `${JSON.stringify({ host })}\n`);
    return host;
  }

  // -- Requests. -> { status, json }; status 0 when there was no complete answer in time.
  async function ask(url, { form = null, signal = null, ms = FETCH_MS } = {}) {
    const stop = new AbortController();
    const abort = () => stop.abort();
    const timer = setTimeout(abort, ms);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    try {
      const res = await fetch(url, {
        method: form ? 'POST' : 'GET',
        headers: { accept: 'application/json', ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
        ...(form ? { body: new URLSearchParams(form).toString() } : {}),
        redirect: 'error', credentials: 'omit', cache: 'no-store',
        signal: stop.signal,
      });
      const parts = [];
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.length;
        if (size > MAX_BYTES) return { status: res.status, json: null };   // leaving the loop cancels the rest
        parts.push(chunk);
      }
      let json = null;
      try { json = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { /* an empty or odd answer */ }
      return { status: res.status, json };
    } catch {
      return { status: 0, json: null };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  const refused = ({ status }) => (status === 0 ? fail('chatgpt-offline') : fail('chatgpt-failed', { status }));

  // -- status
  const live = (a) => a.access_token !== null && now() < a.saved_at + REFRESH_LIFE_MS;
  async function status() {
    if (!(await safePlace())) return { signedIn: false, unavailable: true };
    const { there, data } = await read();
    if (!data) return { signedIn: false, label: null, needsSignIn: there, planUse: false, accounts: [] };
    const names = labels(data.accounts);
    const a = activeOf(data);
    const signedIn = a !== null && live(a);
    const needsSignIn = a !== null && !signedIn && (a.ended !== null || a.access_token !== null);
    return {
      signedIn,
      label: signedIn || needsSignIn ? names[data.accounts.indexOf(a)] : null,
      needsSignIn,
      planUse: signedIn && hasPlan(a),
      accounts: data.accounts.map((x, i) => ({ key: x.key, label: names[i], active: x === a, signedIn: live(x) })),
    };
  }

  // -- start
  async function start({ account = null } = {}) {
    if (running) throw fail('chatgpt-busy');
    const stop = new AbortController();
    const run = running = {
      signal: stop.signal,
      outcome: null,
      end(outcome) { run.outcome ??= outcome; stop.abort(); },
    };
    let finished;
    run.done = new Promise((resolve) => { finished = resolve; });
    const timer = setTimeout(() => run.end('timed-out'), timeoutMs);
    try {
      return await signIn(run, account);
    } catch (err) {
      if (run.outcome) return { outcome: run.outcome };
      throw err;
    } finally {
      clearTimeout(timer);
      running = null;
      finished();
    }
  }
  function cancel() {
    running?.end('cancelled');
  }

  async function signIn(run, account) {
    await needSafePlace();
    const { data, host } = await locked(async () => ({ data: (await read()).data ?? EMPTY(), host: await onDisk(hostId) }));
    let chosen = null;
    if (account !== 'new') {
      chosen = account === null ? activeOf(data) : data.accounts.find((a) => a.key === account);
      if (chosen === undefined) throw fail('chatgpt-no-account');
    }
    const known = chosen && chosen.ended !== 'client' ? chosen : null;
    const clientId = known?.client_id ?? unfinished;
    unfinished = null;

    const state = random();
    const nonce = random();
    const verifier = random(64);
    const way = await openWayBack(listen, state);
    let answer;
    try {
      const url = new URL(AUTHORIZE);
      url.search = new URLSearchParams({
        client_id: clientId ?? NEW_CLIENT,
        ...(clientId ? {} : { agent_name_hint: AGENT_NAME }),
        ext_agent_host_id: host,
        response_type: 'code',
        redirect_uri: way.address,
        scope: SCOPE,
        resource: RESOURCE,
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
        // Signing in again shows no consent page by itself, so without this a plan permission that
        // was declined could never be given.
        ...(known && !hasPlan(known) ? { prompt: 'consent' } : {}),
        // id_token_hint and login_hint are left out: OpenAI makes them optional, and they would put
        // an ID token and an email in an address that other programs may see.
      }).toString();
      answer = await firstOf(run, way.answer, () => openBrowser(url.toString()));
    } finally {
      way.close();
    }

    const one = (name) => { const all = answer.getAll(name); return all.length > 1 ? undefined : all[0] ?? null; };
    if (answer.has('error')) {
      if (one('error') === 'access_denied') return { outcome: 'refused' };
      throw fail('chatgpt-failed');
    }
    const issued = one('client_id');
    if (clientId && issued !== null && issued !== clientId) throw fail('chatgpt-not-confirmed');
    const client = clientId ?? issued;
    const code = one('code');
    if (!isClientId(client) || !isText(code)) throw fail('chatgpt-failed');

    const askedAt = now();
    const got = await ask(TOKEN, {
      signal: run.signal,
      ms: TOKEN_MS,
      form: { grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri: way.address, resource: RESOURCE },
    });
    // OpenAI has registered this client: the next try goes on with it, unless it was the trouble.
    const keepClient = () => { if (!known && !errorCodes(got.json).includes('invalid_client')) unfinished = client; };
    const tokens = got.status === 200 ? tokensFrom(got.json, askedAt) : null;
    if (!tokens) { keepClient(); throw refused(got); }
    const keys = await ask(JWKS, { signal: run.signal });
    if (keys.status !== 200) { keepClient(); throw refused(keys); }
    const claims = verifyIdToken(got.json.id_token, {
      jwks: keys.json, clientId: client, nonce, accessToken: tokens.access_token, nowMs: now(),
    });
    if (known && claims.sub !== known.subject) throw fail('chatgpt-other-account');

    return locked(async () => {
      const latest = (await read()).data ?? EMPTY();
      if (run.outcome) return { outcome: run.outcome };
      const same = latest.accounts.find((a) => a.client_id === client && a.subject === claims.sub);
      const entry = {
        ...NO_TOKENS,
        key: same?.key ?? crypto.randomBytes(6).toString('hex'),
        email: cleanEmail(claims.email),
        issuer: ISSUER,
        subject: claims.sub,
        client_id: client,
        ...tokens,
        ended: null,
      };
      const planUse = hasPlan(entry);
      entry.welcomed = planUse || same?.welcomed === true;
      const accounts = same ? latest.accounts.map((a) => (a === same ? entry : a))
        // The entry whose client OpenAI no longer knows is replaced by its new registration.
        : [...latest.accounts.filter((a) => !(a.ended === 'client' && a.key === chosen?.key)), entry];
      await save({ version: 1, active: entry.key, accounts });
      return { outcome: 'signed-in', planUse, firstTime: planUse && same?.welcomed !== true };
    });
  }

  // -- accessToken
  // A clock that was set back makes a token look younger than it is: then it is renewed.
  const goodFor = (a) => a.access_token !== null && a.expires_at - now() >= MIN_LEFT_MS && now() >= a.saved_at - 60000;
  const give = (a) => {
    if (!hasPlan(a)) throw fail('chatgpt-plan-off');
    return { token: a.access_token, expiresAt: a.expires_at };
  };
  function usable({ there, data }) {
    const a = data && activeOf(data);
    if (a?.access_token) return a;
    throw fail(a ? (a.ended ? 'chatgpt-sign-in-again' : 'chatgpt-signed-out') : there && !data ? 'chatgpt-sign-in-again' : 'chatgpt-signed-out');
  }

  // `rejected`: a token OpenAI refused although its time was not over. It is never given again: the
  // stored one is, when it is another, else a renewed one. Whether that one works is for the caller
  // to see; there is no second try here.
  async function accessToken({ rejected = null } = {}) {
    const good = (x) => goodFor(x) && x.access_token !== rejected;
    await needSafePlace();
    const first = await read();
    const a = usable(first);
    if (!hasPlan(a)) throw fail('chatgpt-plan-off');
    if (good(a) && kept) await saveKept().catch(() => {});
    if (good(a) && !first.renew) return give(a);
    return locked(async () => {
      const seen = await read();            // another Conflab may have renewed it meanwhile
      const b = usable(seen);
      if (!good(b)) return renew(seen.data, b);
      // The system has a newer key. If this fails the old file still works, and the next call tries again.
      if (seen.renew) await save(seen.data).catch(() => {});
      return give(b);
    });
  }

  // Under the lock. The new tokens are on disk before anyone gets them, or at least in `kept`: the
  // old refresh token no longer works.
  async function renew(data, a) {
    const askedAt = now();
    const got = a.refresh_token
      ? await ask(TOKEN, { ms: TOKEN_MS, form: { grant_type: 'refresh_token', client_id: a.client_id, refresh_token: a.refresh_token, resource: RESOURCE } })
      : { status: 400, json: { error: 'invalid_grant' } };
    const put = (change) => saveOrKeep({ ...data, accounts: data.accounts.map((x) => (x === a ? { ...a, ...change } : x)) });
    if (got.status === 200) {
      const tokens = tokensFrom(got.json, askedAt, a);
      if (!tokens) throw refused(got);
      await put(tokens);
      return give({ ...a, ...tokens });
    }
    const codes = errorCodes(got.json);
    const ended = codes.includes('invalid_client') ? 'client' : codes.some((c) => REFRESH_ENDED.includes(c)) ? 'session' : null;
    if (got.status < 400 || got.status >= 500 || !ended) throw refused(got);
    // Another Conflab took over the lock and renewed first: its tokens stay, and are the good ones.
    const latest = (await read()).data?.accounts.find((x) => x.key === a.key);
    if (latest?.access_token && latest.refresh_token !== a.refresh_token && goodFor(latest)) return give(latest);
    await put({ ...NO_TOKENS, ended });
    throw fail('chatgpt-sign-in-again');
  }

  // -- signOut
  // -> { revoked }: whether OpenAI confirmed that the sign-in is over. The tokens are deleted here
  // either way. Of the active account, unless `account` names another. With the last one the file
  // goes too: that it is there means that somebody is signed in, and that the key store is asked.
  async function signOut({ account = null } = {}) {
    const open = running;
    cancel();
    await open?.done;           // it may be saving already: then that is what gets signed out
    if (await onDisk(() => readBytes(file)) === null) { kept = null; return { revoked: true }; }
    return locked(async () => {
      const readable = await safePlace().catch(() => false) ? await read().catch((err) => {
        if (err.code === 'safe-place-busy') return { data: null };
        throw err;
      }) : { data: null };
      const { data } = readable;
      const remove = async () => { await onDisk(() => fsp.rm(file, { force: true })); kept = null; };
      if (!data) {
        await remove();
        return { revoked: false };
      }
      const a = account === null ? activeOf(data) : data.accounts.find((x) => x.key === account);
      if (!a) {
        if (account !== null) throw fail('chatgpt-no-account');
        return { revoked: true };
      }
      let revoked = false;
      try {
        revoked = a.access_token === null || await revoke(a);
      } finally {
        const accounts = data.accounts.map((x) => (x === a ? { ...a, ...NO_TOKENS, ended: null } : x));
        if (accounts.every((x) => x.access_token === null)) {
          await remove();
          // Else the next sign-in would register Conflab at OpenAI once more.
          if (a.ended !== 'client') unfinished = a.client_id;
        } else {
          // Without the file the next sign-in registers again; with the tokens still in it, the
          // person would not be signed out.
          await save({ ...data, accounts }).catch(remove);
        }
      }
      return { revoked };
    });
  }

  async function revoke(a) {
    if (!a.refresh_token) return false;
    let endpoint = null;
    for (const wait of REVOKE_WAITS_MS) {
      await sleep(wait);
      if (!endpoint) {
        const found = await ask(DISCOVERY);
        if (found.status !== 200) continue;
        endpoint = openaiAddress(found.json?.revocation_endpoint);
        if (!endpoint) return false;
      }
      const { status: s } = await ask(endpoint, { form: { token: a.refresh_token, token_type_hint: 'refresh_token', client_id: a.client_id } });
      if (s === 200) return true;
      if (s !== 0 && s !== 429 && s < 500) return false;
    }
    return false;
  }

  return { status, start, cancel, accessToken, signOut, unsaved, close };
}

// The refresh token goes only to an https address of OpenAI's, whatever the discovery answer says.
function openaiAddress(v) {
  let url;
  try { url = new URL(v); } catch { return null; }
  const ours = url.hostname === 'openai.com' || url.hostname.endsWith('.openai.com');
  return url.protocol === 'https:' && ours && !url.port && !url.username && !url.password ? url.href : null;
}

// ---- The way back from the browser -------------------------------------------------------------

function listenOnLoopback(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => resolve(server.address().port));
  });
}

// A server for one request to exactly CALLBACK with this sign-in's `state`. `answer` resolves to its
// parameters, otherwise unchecked. It stops listening as soon as that request is there. Any page and
// any program on this computer can send another one: that is ignored, and must not end the sign-in.
async function openWayBack(listen, state) {
  let port = null;
  let take;
  const answer = new Promise((resolve) => { take = resolve; });
  let taken = false;
  const server = http.createServer((req, res) => {
    const [at, query = ''] = req.url.split(/\?(.*)/s);
    const params = new URLSearchParams(query);
    const mine = !taken && req.method === 'GET' && at === CALLBACK && req.headers.host === `127.0.0.1:${port}`
      && params.getAll('state').length === 1 && params.get('state') === state;
    res.writeHead(mine ? 200 : 404, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      connection: 'close',
    });
    if (!mine) return res.end();
    taken = true;
    // A browser may hold a second, unused connection open: it goes once the page is delivered.
    res.on('close', () => server.closeAllConnections());
    res.end(PAGE);
    server.close();
    take(params);
  });
  try {
    port = await listen(server);
  } catch {
    server.close();
    throw fail('chatgpt-no-port');
  }
  return {
    address: `http://127.0.0.1:${port}${CALLBACK}`,
    answer,
    close() {
      if (taken) return;
      server.close();
      server.closeAllConnections();
    },
  };
}

// The answer, unless the run is ended or the browser cannot be opened first.
function firstOf(run, answer, open) {
  return new Promise((resolve, reject) => {
    const ended = () => reject(fail('chatgpt-failed'));   // start() gives the run's outcome instead
    if (run.outcome) return ended();
    run.signal.addEventListener('abort', ended, { once: true });
    answer.then(resolve);
    Promise.resolve().then(open).catch(() => reject(fail('chatgpt-no-browser')));
  });
}
