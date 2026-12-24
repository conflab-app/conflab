// The files of the Decisions list on the data branch: how the store writes and reads them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { makeWorld } from './helpers/world.mjs';
import { cost } from './helpers/engine.mjs';
import { git, headSha } from '../src/git.mjs';
import { attach, createSession, dataDir, firstSession, readSnapshot, refresh, update } from '../src/store.mjs';
import { LIMITS, cleanChange, listOf } from '../src/decisions.mjs';

const AT = '2026-12-10T10:00:00.000Z';
const karl = { id: 'karl', name: 'Karl' };
const tobias = { id: 'tobias', name: 'Tobias' };
const added = (text, over = {}) => cleanChange({ do: 'add', kind: 'decided', text, by: 'karl', at: AT, ...over });
const put = (...decisions) => () => ({ ok: true, writes: {}, append: [], decisions });
const texts = (snap) => listOf(snap).inForce.map((e) => e.text);
const reply = { kind: 'reply', by: 'karl', text: 'done', at: AT, stint: 1 };

let world;
let A;
let B;
let n = 0;
before(async () => {
  world = await makeWorld();
  [A, B] = world.clones;
});
after(async () => { await world.cleanup(); });
async function session() {
  const id = `list-${++n}`;
  await createSession(A, { id, title: 'List', me: karl, codeCommit: await headSha(A), now: new Date(AT) });
  return id;
}
const inTip = async (id) => (await git(world.remote, ['show', '--name-only', '--format=', `conflab-data/${id}`])).stdout.trim().split('\n').sort();

test('each change is a file of its own, numbered on, and every snapshot has them', async () => {
  const id = await session();
  assert.deepEqual((await readSnapshot(A, id)).decisions, []);
  assert.deepEqual(firstSession({ id, title: 'x', me: karl, codeCommit: 'c', now: new Date(AT) }).decisions, []);
  const r = await update(A, id, put(added('one', { reason: 'why' }), added('two')), { author: karl });
  assert.equal(r.pushed, true);
  assert.deepEqual(await inTip(id), ['decisions/000001.json', 'decisions/000002.json']);
  assert.equal(await fsp.readFile(path.join(await dataDir(A, id), 'decisions', '000001.json'), 'utf8'),
    `${JSON.stringify({ do: 'add', kind: 'decided', entry: null, text: 'one', reason: 'why', replaces: null, by: 'karl', tool: null, reply: null, at: AT }, null, 2)}\n`);
  await update(A, id, put(cleanChange({ do: 'remove', entry: 1, by: 'karl', at: AT })), { author: karl });
  const seen = await attach(B, id);
  assert.deepEqual(seen.decisions.map((c) => [c.seq, c.do]), [[1, 'add'], [2, 'add'], [3, 'remove']]);
  assert.deepEqual(texts(seen), ['two']);
});

test('the entries of an answer go in its commit, at no extra cost, with its number in the log also when another entry goes first or a race is lost', async () => {
  const id = await session();
  await update(A, id, () => ({ ok: true, append: [{ kind: 'prompt', by: 'karl', text: 'go', at: AT, stint: 1 }] }), { author: karl });
  const plain = await cost(() => update(A, id, () => ({ ok: true, append: [reply] }), { author: karl, optimistic: true }));
  await attach(B, id);
  await dataDir(A, id);     // asks git for A's folder again, which B's first look made it forget
  const answer = () => ({ ok: true, append: [{ kind: 'outside', by: 'karl', commits: [], count: 1, at: AT }, reply], decisions: [added('one', { tool: 'claude' }), added('two', { tool: 'claude' })] });
  const withList = await cost(() => update(A, id, answer, { author: karl, optimistic: true }));
  assert.deepEqual([withList.git, withList.network], [plain.git, plain.network]);
  assert.deepEqual(await inTip(id), ['decisions/000001.json', 'decisions/000002.json', 'log/000003.json', 'log/000004.json']);
  assert.deepEqual(withList.value.snapshot.decisions.map((c) => c.reply), [4, 4]);

  // B still has the copy from before: its push is refused, and both numbers move on.
  const r = await update(B, id, () => ({ ok: true, append: [{ ...reply, by: 'tobias' }], decisions: [added('three', { by: 'tobias' })] }), { author: tobias, optimistic: true });
  assert.deepEqual(r.snapshot.decisions.map((c) => [c.seq, c.reply]), [[1, 4], [2, 4], [3, 5]]);
});

test('two people changing the list at once both keep their change', async () => {
  const id = await session();
  await attach(B, id);
  await Promise.all([
    ...['a1', 'a2', 'a3'].map((t) => update(A, id, put(added(t)), { author: karl, optimistic: true })),
    ...['b1', 'b2', 'b3'].map((t) => update(B, id, put(added(t, { by: 'tobias' })), { author: tobias, optimistic: true })),
  ]);
  const [a, b] = [await refresh(A, id), await refresh(B, id)];
  assert.deepEqual(a.decisions, b.decisions);
  assert.deepEqual(texts(a).sort(), ['a1', 'a2', 'a3', 'b1', 'b2', 'b3']);
});

test('planted files are ignored: other names, links, folders, too big, not JSON, no change; none is written over', async () => {
  const id = await session();
  const file = (text, over) => JSON.stringify({ ...added(text), ...over });
  await update(A, id, put(added('real')), { author: karl });
  const dir = path.join(await dataDir(A, id), 'decisions');
  const planted = {
    '000002.json': '{"do": "add"', '000003.json': `${file('big')}${' '.repeat(LIMITS.bytes)}`, '000004.json': file('x', { by: '../../x' }),
    '999999.json': file('far'), '002001.json': file('past the end'), '2.json': file('short'), '0000005.json': file('long'), '000006.txt': file('no'), 'readme.md': 'hello',
  };
  for (const [name, text] of Object.entries(planted)) await fsp.writeFile(path.join(dir, name), text);
  await fsp.symlink(path.join('..', 'session.json'), path.join(dir, '000005.json'));
  await fsp.mkdir(path.join(dir, '000007.json'));
  await fsp.writeFile(path.join(dir, '000007.json', 'x'), 'x');
  const snap = await readSnapshot(A, id);
  assert.deepEqual(texts(snap), ['real']);
  assert.deepEqual(snap.decisions.map((c) => [c.seq, c.do]), [[1, 'add'], [2, null], [3, null], [4, null], [5, null], [7, null]]);
  // The same from the remote, and the next change comes after all of them.
  await git(dir, ['add', '-A']);
  await git(dir, ['-c', 'user.name=x', '-c', 'user.email=x@example.test', 'commit', '-q', '-m', 'planted']);
  await git(dir, ['push', '-q', 'origin', `HEAD:refs/heads/conflab-data/${id}`]);
  const r = await update(B, id, put(added('next', { by: 'tobias' })), { author: tobias });
  assert.deepEqual(await inTip(id), ['decisions/000008.json']);
  assert.deepEqual(texts(r.snapshot), ['real', 'next']);
});

test('a folder of that name that is something else is no list, and a change makes it one', async () => {
  const id = await session();
  const dir = await dataDir(A, id);
  await fsp.writeFile(path.join(dir, 'decisions'), 'a file');
  assert.deepEqual((await readSnapshot(A, id)).decisions, []);
  await assert.rejects(update(A, id, () => ({ ok: true, writes: { 'decisions/000001.json': {} } })), { code: 'bad-input' });
  assert.deepEqual(texts((await update(A, id, put(added('one')), { author: karl })).snapshot), ['one']);
});
