import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { makeWorld } from './helpers/world.mjs';
import { git, gitDir } from '../src/git.mjs';
import { DEFAULT_ALLOWED_TOOLS } from '../src/claude.mjs';
import { loadLocal, saveLocal, resolveIdentity, localPath, sessionRecord, ensureSessionRecord } from '../src/local.mjs';

let world;
let A;
let B;
before(async () => {
  world = await makeWorld(['Karl', 'Tobias Müller']);
  [A, B] = world.clones;
});
after(async () => { await world.cleanup(); });

test('local.json lives in the git folder', async () => {
  assert.equal(await localPath(A), path.join(await gitDir(A), 'conflab', 'local.json'));
});

test('defaults when there is no file', async () => {
  const { copy, ...local } = await loadLocal(B);
  assert.match(copy, /^[0-9a-f]{12}$/);
  assert.deepEqual({ ...local, sessions: { ...local.sessions } }, {
    version: 1, me: null, allowedTools: DEFAULT_ALLOWED_TOOLS,
    takeoverAfterMs: 120000, pollMs: 4000, tool: 'claude', chatgptModel: null, model: null, claudePay: 'subscription',
    visibility: { of: null, last: null, accepted: false, told: false }, trustTold: false, sessions: {},
  });
  assert.equal(Object.getPrototypeOf(local.sessions), null);
});

test('saved values survive a reload; defaults fill what is missing or damaged', async () => {
  const local = await loadLocal(A);
  local.me = { id: 'karl', name: 'Karl' };
  local.pollMs = 1000;
  ensureSessionRecord(local, 's1').lastSeenSeq = 7;
  local.sessions.s1.claude = { stint: 2, sessionId: '0b5c8a7e-1111-4222-8333-944445555666' };
  await saveLocal(A, local);
  const again = await loadLocal(A);
  assert.deepEqual(again.me, { id: 'karl', name: 'Karl' });
  assert.equal(again.pollMs, 1000);
  assert.equal(again.takeoverAfterMs, 120000);
  assert.deepEqual(again.allowedTools, DEFAULT_ALLOWED_TOOLS);
  assert.deepEqual({ ...again.sessions.s1 }, { lastSeenSeq: 7, claude: { stint: 2, sessionId: '0b5c8a7e-1111-4222-8333-944445555666' } });
  // No temp files left behind.
  const names = await fsp.readdir(path.dirname(await localPath(A)));
  assert.deepEqual(names.filter((n) => n.startsWith('local.json')), ['local.json']);

  // Damaged values and invalid session ids fall back or are dropped.
  await fsp.writeFile(await localPath(A), JSON.stringify({
    version: 1, me: { id: '../x', name: 3 }, pollMs: 'soon', takeoverAfterMs: -1, allowedTools: 'all',
    sessions: {
      'Bad..Id': { lastSeenSeq: 1 }, ok: { lastSeenSeq: 'x', claude: { stint: 'a' }, taken: { stint: '2' } },
      kept: { lastSeenSeq: 3, taken: { stint: 2, more: 'x' } },
    },
  }));
  const fixed = await loadLocal(A);
  assert.equal(fixed.me, null);
  assert.equal(fixed.pollMs, 4000);
  assert.equal(fixed.takeoverAfterMs, 120000);
  assert.deepEqual(fixed.allowedTools, DEFAULT_ALLOWED_TOOLS);
  assert.deepEqual(Object.keys(fixed.sessions), ['ok', 'kept']);
  assert.deepEqual({ ...fixed.sessions.ok }, { lastSeenSeq: 0, claude: null });
  // The mark of a turn ended before its work was shared (the engine's controlTaken).
  assert.deepEqual({ ...fixed.sessions.kept }, { lastSeenSeq: 3, claude: null, taken: { stint: 2 } });

  // A file that does not parse gives the defaults.
  // Polling faster than once a second is not allowed.
  await fsp.writeFile(await localPath(A), JSON.stringify({ version: 1, pollMs: 10 }));
  assert.equal((await loadLocal(A)).pollMs, 1000);

  await fsp.writeFile(await localPath(A), '{ not json');
  assert.equal((await loadLocal(A)).me, null);
});

test('copy: a random id of this clone, made once, kept through save and load; a bad one is replaced', async () => {
  // Made when missing, and stored by resolveIdentity (which every start runs).
  await resolveIdentity(B, null);
  const { copy } = await loadLocal(B);
  assert.match(copy, /^[0-9a-f]{12}$/);
  assert.equal((await loadLocal(B)).copy, copy, 'the same on every load');
  await resolveIdentity(B, null);
  const local = await loadLocal(B);
  local.pollMs = 2000;
  await saveLocal(B, local);
  assert.equal((await loadLocal(B)).copy, copy, 'kept by saveLocal');
  // Random, not made from anything about this computer: another clone gets another one.
  await resolveIdentity(A, null);
  assert.notEqual((await loadLocal(A)).copy, copy);
  for (const bad of ['ABCDEF012345', 'abc', '0123456789abc', '../../x', 12, null, {}, ['0123456789ab']]) {
    await fsp.writeFile(await localPath(B), JSON.stringify({ version: 1, copy: bad }));
    const fixed = await loadLocal(B);
    assert.match(fixed.copy, /^[0-9a-f]{12}$/, JSON.stringify(bad));
    assert.notEqual(fixed.copy, bad);
  }
  await fsp.rm(await localPath(B));
});

test('how Claude is paid for: a subscription unless "api" was stored', async () => {
  const local = await loadLocal(B);
  local.claudePay = 'api';
  await saveLocal(B, local);
  assert.equal((await loadLocal(B)).claudePay, 'api');
  for (const bad of ['API', 'subscription', '', true, 1, null, ['api'], { api: 1 }]) {
    await fsp.writeFile(await localPath(B), JSON.stringify({ version: 1, claudePay: bad }));
    assert.equal((await loadLocal(B)).claudePay, 'subscription', JSON.stringify(bad));
  }
  await fsp.rm(await localPath(B));
});

test('a conversation remembers how it is paid for and its cost so far; replies keep theirs, the newest 200', async () => {
  const claude = { stint: 1, sessionId: 'x' };
  const load = async (session) => {
    await fsp.writeFile(await localPath(B), JSON.stringify({ version: 1, sessions: { s: { lastSeenSeq: 0, ...session } } }));
    const { lastSeenSeq: _seen, ...rest } = (await loadLocal(B)).sessions.s;
    return rest;
  };
  assert.deepEqual(await load({ claude: { ...claude, pay: 'api', totalUsd: 0.5 } }), { claude: { ...claude, pay: 'api', totalUsd: 0.5 } });
  assert.deepEqual(await load({ claude: { ...claude, pay: 'api', totalUsd: -1 } }), { claude: { ...claude, pay: 'api' } });
  // Without the word it is a subscription's, which has no cost.
  assert.deepEqual(await load({ claude: { ...claude, pay: 'other', totalUsd: 0.5 } }), { claude });
  assert.deepEqual(await load({ costs: { 3: 0.12, 4: 0, x: 1, '-1': 1, 5: 'a', 6: null, 7: -1 } }), { claude: null, costs: { 3: 0.12, 4: 0 } });
  for (const bad of [[], 'x', 3, {}, { x: 1 }]) assert.deepEqual(await load({ costs: bad }), { claude: null });
  const { costs } = await load({ costs: Object.fromEntries(Array.from({ length: 250 }, (_, i) => [i + 1, 1])) });
  assert.equal(Object.keys(costs).length, 200);
  assert.deepEqual([costs[50], costs[51], costs[250]], [undefined, 1, 1]);
  // Why my own replies failed, as this computer was told: kept in the same way.
  assert.deepEqual(await load({ errors: { 3: 'why', 4: '', x: 'a', 5: 7 } }), { claude: null, errors: { 3: 'why' } });
  for (const bad of [[], 'x', 3, {}]) assert.deepEqual(await load({ errors: bad }), { claude: null });
  const { errors } = await load({ errors: Object.fromEntries(Array.from({ length: 250 }, (_, i) => [i + 1, 'e'.repeat(5000)])) });
  assert.deepEqual([Object.keys(errors).length, errors[50], errors[250].length], [200, undefined, 2000]);
  await fsp.rm(await localPath(B));
});

test('the model is kept only when it is on the list', async () => {
  const local = await loadLocal(B);
  local.model = 'sonnet';
  await saveLocal(B, local);
  assert.equal((await loadLocal(B)).model, 'sonnet');
  for (const bad of ['claude-opus-5-5', 'Opus', 'opus --dangerously', 3, {}, '']) {
    await fsp.writeFile(await localPath(B), JSON.stringify({ version: 1, model: bad }));
    assert.equal((await loadLocal(B)).model, null);
  }
  await fsp.rm(await localPath(B));
});

test('visibility: kept as saved; a damaged value becomes the default, and only a public project can be accepted', async () => {
  const none = { of: null, last: null, accepted: false, told: false };
  const local = await loadLocal(B);
  local.visibility = { of: 'example.test/o/r', last: 'public', accepted: true, told: true };
  await saveLocal(B, local);
  assert.deepEqual((await loadLocal(B)).visibility, { of: 'example.test/o/r', last: 'public', accepted: true, told: true });
  for (const [bad, want] of [
    ['public', none], [null, none], [[], none], [{}, none],
    [{ of: 7, last: 'public', accepted: true, told: true }, none],
    [{ of: '', last: 'public', accepted: true }, none],
    [{ of: 'x', last: 'unknown', accepted: true, told: true }, { ...none, of: 'x' }],
    [{ of: 'x', last: 'private', accepted: true, told: true }, { ...none, of: 'x', last: 'private' }],
    [{ of: 'x', last: 'public', accepted: 'yes', told: 1, more: 'y' }, { ...none, of: 'x', last: 'public' }],
  ]) {
    await fsp.writeFile(await localPath(B), JSON.stringify({ version: 1, visibility: bad }));
    assert.deepEqual((await loadLocal(B)).visibility, want, JSON.stringify(bad));
  }
  await fsp.rm(await localPath(B));
});

test('the chosen AI, its model and its conversation: kept as saved; a damaged value becomes the default', async () => {
  const local = await loadLocal(B);
  Object.assign(local, { tool: 'chatgpt', chatgptModel: 'gpt-6.3-astra', model: 'opus' });
  ensureSessionRecord(local, 's1').chatgpt = { stint: 2, sessionId: 'g-1', account: 'k1' };
  await saveLocal(B, local);
  const again = await loadLocal(B);
  assert.deepEqual([again.tool, again.chatgptModel, again.model], ['chatgpt', 'gpt-6.3-astra', 'opus']);
  assert.deepEqual({ ...again.sessions.s1 }, { lastSeenSeq: 0, claude: null, chatgpt: { stint: 2, sessionId: 'g-1', account: 'k1' } });
  // What each conversation was told of the Decisions list.
  for (const [told, kept] of [[7, { told: 7 }], [0, {}], [-1, {}], ['7', {}], [1.5, {}]]) {
    Object.assign(ensureSessionRecord(local, 's1'), { claude: { stint: 2, sessionId: 'c-1', told }, chatgpt: { stint: 2, sessionId: 'g-1', told } });
    await saveLocal(B, local);
    const { claude, chatgpt } = (await loadLocal(B)).sessions.s1;
    assert.deepEqual([claude, chatgpt], [{ stint: 2, sessionId: 'c-1', ...kept }, { stint: 2, sessionId: 'g-1', ...kept }], String(told));
  }
  for (const [own, kept] of [[[6, 7], { own: [6, 7] }], [[], {}], ['7', {}], [[0], {}], [[7, 'x'], {}], [[8], {}], [[1, 2, 3, 4, 5, 6], {}]]) {
    ensureSessionRecord(local, 's1').claude = { stint: 2, sessionId: 'c-1', told: 7, own };
    await saveLocal(B, local);
    assert.deepEqual((await loadLocal(B)).sessions.s1.claude, { stint: 2, sessionId: 'c-1', told: 7, ...kept }, JSON.stringify(own));
  }
  for (const [left, kept] of [['Not added: x', { left: 'Not added: x' }], ['', {}], [7, {}], ['x'.repeat(3000), {}]]) {
    ensureSessionRecord(local, 's1').claude = { stint: 2, sessionId: 'c-1', left };
    await saveLocal(B, local);
    assert.deepEqual((await loadLocal(B)).sessions.s1.claude, { stint: 2, sessionId: 'c-1', ...kept }, String(left).slice(0, 20));
  }
  for (const [tool, chatgptModel, chatgpt] of [['ChatGPT', '', null], [['chatgpt'], 'a b', { stint: 1 }], [7, 'x'.repeat(200), { stint: '1', sessionId: 'x' }], [undefined, 5, 'x']]) {
    await fsp.writeFile(await localPath(B), JSON.stringify({ version: 1, tool, chatgptModel, sessions: { s1: { chatgpt } } }));
    const got = await loadLocal(B);
    assert.deepEqual([got.tool, got.chatgptModel, { ...got.sessions.s1 }], ['claude', null, { lastSeenSeq: 0, claude: null }]);
  }
  await fsp.rm(await localPath(B));
});

test("a session called 'constructor' is an ordinary session", async () => {
  const local = await loadLocal(B);
  for (const id of ['constructor', 'hasownproperty', 'tostring', 'valueof']) {
    assert.deepEqual(sessionRecord(local, id), { lastSeenSeq: 0, claude: null });
  }
  assert.equal(local.sessions.constructor, undefined);
  ensureSessionRecord(local, 'constructor').lastSeenSeq = 4;
  assert.equal(sessionRecord(local, 'tostring').lastSeenSeq, 0);
  await saveLocal(B, local);
  const again = await loadLocal(B);
  assert.equal(Object.getPrototypeOf(again.sessions), null);
  assert.deepEqual({ ...sessionRecord(again, 'constructor') }, { lastSeenSeq: 4, claude: null });
  assert.deepEqual(sessionRecord(again, 'valueof'), { lastSeenSeq: 0, claude: null });
  await fsp.rm(await localPath(B));
});

test('resolveIdentity uses git user.name, then the override, and stores it', async () => {
  const me = await resolveIdentity(B, null);
  assert.deepEqual(me, { id: 'tobias-muller', name: 'Tobias Müller' });
  assert.deepEqual((await loadLocal(B)).me, me);
  const other = await resolveIdentity(B, 'Tobi');
  assert.deepEqual(other, { id: 'tobi', name: 'Tobi' });
  assert.deepEqual((await loadLocal(B)).me, other);
  // Without an override the stored name now wins over git's.
  assert.deepEqual(await resolveIdentity(B, null), other);
  await fsp.rm(await localPath(B));
});

test('resolveIdentity without any name rejects no-name', async () => {
  await git(B, ['config', '--unset', 'user.name']);
  try {
    await assert.rejects(resolveIdentity(B, null), { code: 'no-name' });
    assert.deepEqual(await resolveIdentity(B, '🙂'), { id: 'person-d06f1525', name: '🙂' });
  } finally {
    await git(B, ['config', 'user.name', 'Tobias Müller']);
    await fsp.rm(await localPath(B), { force: true });
  }
});
