// What test/ais-*.test.mjs share: people with an engine each, both stand-ins and a sign-in that works.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './world.mjs';
import './fast-git.mjs';
import { Engine } from '../../src/engine.mjs';
import { dataDir, refresh } from '../../src/store.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CLAUDE = path.join(HERE, 'fake-claude.mjs');
// The stand-ins are for a Unix shell. What is different on Windows is tried in ais-mixed.test.mjs, everywhere.
export const WITH_CHATGPT = { skip: process.platform === 'win32' && 'no ChatGPT on Windows' };
export const CODEX = path.join(HERE, 'fake-codex.mjs');

// The desktop app's side of the ChatGPT sign-in. `asked` is every call but onChange.
export function fakeLogin(home, more = {}) {
  const l = {
    home, asked: [], token: 'at_FIRST-SECRET', next: 'at_SECOND-SECRET', listeners: new Set(),
    status: { signedIn: true, label: 'one@example.com', needsSignIn: false, planUse: true, accounts: [{ key: 'k1', label: 'one@example.com', active: true, signedIn: true }] },
    out: { signedIn: false, label: null, needsSignIn: false, planUse: false, accounts: [] },
    revoked: true, pass: null, ...more,
  };
  const ask = (name, fn) => async (options = {}) => {
    l.asked.push(options.rejected ? [name, options.rejected] : name);
    return fn(options);
  };
  l.chatgpt = {
    home,
    status: ask('status', async () => { if (l.status instanceof Error) throw l.status; return l.status; }),
    start: ask('start', () => new Promise((resolve, reject) => { l.answer = resolve; l.refuse = reject; })),
    cancel: ask('cancel', async () => { l.answer?.({ outcome: 'cancelled' }); }),
    accessToken: ask('accessToken', async ({ rejected }) => {
      if (l.tokenError) throw l.tokenError;
      if (rejected && rejected === l.token) l.token = l.next;
      return { token: l.token, expiresAt: Date.now() + 3600000 };
    }),
    signOut: ask('signOut', async () => { l.status = l.out; return { revoked: l.revoked }; }),
    pass: async () => ({ text: l.pass }),
    keepPass: async ({ text }) => { l.pass = text; },
    onChange(listener) { l.listeners.add(listener); return () => l.listeners.delete(listener); },
  };
  return l;
}

// The check of a Windows computer, answered by hand: end(result) ends the one that runs.
export function fakeChecker(more = {}) {
  const c = {
    now: 'this computer', ran: 0,
    finishChecks: async () => {}, thisComputer: async () => c.now, passFor: (x) => x,
    checkComputer: ({ step, signal }) => { c.ran += 1; c.step = step; c.signal = signal; return new Promise((resolve) => { c.end = resolve; }); },
    ...more,
  };
  return c;
}

export const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
export async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => { setTimeout(r, 20); });
  }
}

// Karl and Tobias, each with an engine, both stand-ins and a sign-in that works. Every view is kept.
export async function setup(t, names = ['Karl', 'Tobias'], { env = {}, login = {}, engine: options = {} } = {}) {
  const world = await makeWorld(names);
  let ms = Date.parse('2026-12-10T10:00:00.000Z');
  const now = () => new Date(ms);
  const people = world.clones.map((root, i) => {
    const file = (name) => path.join(world.base, `${name}-${i}`);
    const p = {
      root, logs: { claude: file('claude'), codex: file('codex') }, views: [], login: fakeLogin(file('chatgpt'), login),
      env: { ...process.env, CONFLAB_CODEX: CODEX, FAKE_CLAUDE_LOG: file('claude'), FAKE_CODEX_LOG: file('codex'), ...env },
      engines: [],
      open(more = {}) {
        const e = new Engine({ root, claudePath: CLAUDE, env: p.env, now, chatgpt: p.login.chatgpt, ...options, ...more });
        e.on('change', (v) => p.views.push(JSON.stringify(v)));
        e.on('live', (v) => p.views.push(JSON.stringify(v)));
        p.engines.push(e);
        return e;
      },
      claude: () => lines(p.logs.claude).filter((c) => c.argv[0] !== 'auth'),
      // What Codex was sent, by method; and how often it was started for a prompt.
      codex: (method) => lines(p.logs.codex).map((l) => l.got).filter((m) => m?.method === method).map((m) => m.params),
      gate(tool) {
        const g = file(`gate-${tool}`);
        p.env[`FAKE_${tool.toUpperCase()}_GATE`] = g;
        return () => fs.writeFileSync(g, '');
      },
    };
    p.e = p.open();
    return p;
  });
  t.after(async () => {
    for (const p of people) for (const e of p.engines) e.close();
    for (const p of people) for (const e of p.engines) await e.idle().catch(() => {});
    await world.cleanup();
  });
  return { world, people, engines: people.map((p) => p.e), advance: (by) => { ms += by; } };
}
export async function start(w, title = 'Mixed') {
  const [A, ...rest] = w.engines;
  await A.init();
  await A.startSession(title);
  const { id } = A.view().session;
  for (const e of rest) { await e.init(); await e.joinSession(id, { same: true }); }
  for (const e of w.engines) await e.tick();
  return id;
}
export async function choose(e, tool) {
  await e.setTool(tool);
  await e.gpt.looking;
  return e.view();
}
export async function prompt(e, text) {
  await e.sendPrompt(text);
  await e.idle();
}
export const items = (e) => e.view().session.items;
export const last = (e) => items(e).at(-1);
export const code = (c, text = /./) => (err) => { assert.equal(err.code, c, err.message); assert.match(err.message, text); return true; };
export const textOf = (turn) => turn.input[0].text;

export async function dataText(root, id) {
  await refresh(root, id);
  const dir = await dataDir(root, id);
  const out = [];
  for (const name of await fsp.readdir(dir, { recursive: true })) {
    const p = path.join(dir, name);
    if (!name.startsWith('.git') && (await fsp.lstat(p)).isFile()) out.push(await fsp.readFile(p, 'utf8'));
  }
  return out.join('\n');
}
