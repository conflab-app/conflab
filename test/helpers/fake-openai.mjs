// A stand-in for OpenAI's sign-in on 127.0.0.1, for chatgpt-login.test.mjs. `fetch` is what the
// code under test gets: it sends OpenAI's own addresses here and refuses every other address, so
// no test can reach the real servers.
import { createCipheriv, createDecipheriv, createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import http from 'node:http';

export const REAL = 'https://auth.openai.com';
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const rnd = (prefix) => `${prefix}_${randomBytes(18).toString('base64url')}`;
export const ALL_SCOPES = 'chatgpt.tokens.use.direct email offline_access openid profile resource.invoke';

// fetch for a fake on `port`; `seen` gets every address asked for.
export function bridge(port, seen = []) {
  return (url, options) => {
    const u = new URL(url);
    seen.push(String(url));
    if (u.origin !== REAL) throw new Error(`a test asked for an address outside the fake: ${u.origin}`);
    return fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, options);
  };
}

// What Electron's safeStorage gives, with a key the test holds.
export function fakeProtect(key = randomBytes(32)) {
  const p = {
    key,
    ok: true,
    renew: false,
    busy: false,
    encrypts: 0,
    async available() { return p.ok; },
    async encrypt(text) {
      p.encrypts += 1;
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', p.key, iv);
      const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    async decrypt(buffer) {
      if (p.busy) throw Object.assign(new Error('locked'), { isTemporarilyUnavailable: true });
      const d = createDecipheriv('aes-256-gcm', p.key, buffer.subarray(0, 12));
      d.setAuthTag(buffer.subarray(12, 28));
      return { text: Buffer.concat([d.update(buffer.subarray(28)), d.final()]).toString('utf8'), renew: p.renew };
    },
  };
  return p;
}

export async function fakeOpenAI() {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const f = {
    secrets: new Set(),
    asked: [],            // [path, form] of each POST
    authorize: [],        // the parameters of each authorization request
    user: { sub: rnd('sub'), email: 'user@example.com' },
    scope: ALL_SCOPES,
    alg: 'RS256',
    claims: (c) => c,     // changes the id token's claims before signing
    header: (h) => h,
    signWith: null,       // another private key
    callback: (p) => p,   // changes the callback's parameters
    tokenAnswer: null,    // (form) => { status, body } instead of the normal answer
    revokeAnswer: null,
    delay: 0,
    revocationEndpoint: `${REAL}/api/accounts/oauth/revoke`,
    live: new Set(),      // refresh tokens that still work
    revoked: [],
    seen: [],
    other,
  };
  const secret = (v) => { f.secrets.add(v); return v; };
  secret(f.user.sub);
  const codes = new Map();

  function idToken(clientId, nonce, accessToken) {
    const now = Math.floor(Date.now() / 1000);
    const header = f.header({ alg: f.alg, kid: f.alg === 'ES256' ? 'ec1' : 'rsa1', typ: 'JWT' });
    const claims = f.claims({
      iss: REAL, sub: f.user.sub, aud: [clientId], nonce, email: f.user.email, email_verified: true,
      sid: rnd('sid'), iat: now, exp: now + 3600, jti: rnd('jti'),
      at_hash: createHash('sha256').update(accessToken).digest().subarray(0, 16).toString('base64url'),
    });
    const data = `${b64(header)}.${b64(claims)}`;
    const key = f.signWith ?? (f.alg === 'ES256' ? ec.privateKey : rsa.privateKey);
    const sig = header.alg === 'none' ? '' : sign('sha256', Buffer.from(data), f.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key).toString('base64url');
    return secret(`${data}.${sig}`);
  }
  function tokens(extra = {}) {
    const refresh = secret(rnd('rt'));
    f.live.add(refresh);
    return {
      access_token: secret(rnd('at')), refresh_token: refresh, token_type: 'Bearer', expires_in: 3600,
      scope: f.scope, earliest_refresh_at: Math.floor(Date.now() / 1000) + 60, ...extra,
    };
  }
  function token(form) {
    if (f.tokenAnswer) { const a = f.tokenAnswer(form); if (a) return a; }
    if (form.resource !== 'https://api.openai.com/v1') return { status: 400, body: { error: 'invalid_target' } };
    if (form.grant_type === 'authorization_code') {
      const c = codes.get(form.code);
      codes.delete(form.code);
      const challenge = createHash('sha256').update(form.code_verifier ?? '').digest('base64url');
      if (!c || c.challenge !== challenge || c.redirect !== form.redirect_uri || c.clientId !== form.client_id) {
        return { status: 400, body: { error: 'invalid_grant', error_description: `bad code ${form.code}` } };
      }
      secret(form.code_verifier);
      const t = tokens();
      return { status: 200, body: { ...t, id_token: idToken(form.client_id, c.nonce, t.access_token) } };
    }
    if (form.grant_type === 'refresh_token') {
      if (!f.live.delete(form.refresh_token)) {
        return { status: 401, body: { error: { code: 'refresh_token_reused', message: `reused ${form.refresh_token}` } } };
      }
      return { status: 200, body: tokens() };
    }
    return { status: 400, body: { error: 'unsupported_grant_type' } };
  }

  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    const form = Object.fromEntries(new URLSearchParams(text));
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST') f.asked.push([url.pathname, form]);
    if (f.delay) await new Promise((r) => { setTimeout(r, f.delay); });
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/jwks.json') {
      return json(200, { keys: [
        { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa1', use: 'sig', alg: 'RS256' },
        { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec1', use: 'sig', alg: 'ES256' },
      ] });
    }
    if (url.pathname === '/.well-known/openid-configuration') return json(200, { issuer: REAL, revocation_endpoint: f.revocationEndpoint });
    if (url.pathname === '/api/accounts/oauth/token') { const a = token(form); return json(a.status, a.body); }
    if (url.pathname === '/api/accounts/oauth/revoke') {
      const a = f.revokeAnswer?.(form);
      if (a) return json(a.status, a.body);
      f.live.delete(form.token);
      f.revoked.push(form.token);
      res.writeHead(200);
      return res.end();
    }
    return json(404, {});
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  f.port = server.address().port;
  f.fetch = bridge(f.port, f.seen);

  // The person's browser: signs in and follows the way back to Conflab. `f.page` is what it shows.
  f.browser = async (address) => {
    const url = new URL(address);
    const q = Object.fromEntries(url.searchParams);
    f.authorize.push({ at: url.origin + url.pathname, q });
    for (const k of ['state', 'nonce', 'code_challenge']) secret(q[k]);
    const isNew = q.client_id === 'dynamic_agent_client';
    const clientId = isNew ? secret(rnd('oaiapp')) : q.client_id;
    const code = secret(rnd('ac'));
    codes.set(code, { challenge: q.code_challenge, nonce: q.nonce, redirect: q.redirect_uri, clientId });
    const params = f.callback({ code, scope: f.scope, state: q.state, ...(isNew ? { client_id: clientId } : {}) });
    const back = new URL(q.redirect_uri);
    back.search = typeof params === 'string' ? params : new URLSearchParams(params).toString();
    const res = await fetch(back);
    f.page = { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
  };
  f.close = () => new Promise((r) => { server.close(r); server.closeAllConnections(); });
  return f;
}
