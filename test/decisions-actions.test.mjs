// What people do with the Decisions list themselves, and what the page is given of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git } from '../src/git.mjs';
import { dataDir, refresh } from '../src/store.mjs';
import { LIMITS, listOf } from '../src/decisions.mjs';
import { PREAMBLE_LIMIT, toldInShort } from '../src/memory.mjs';
import { setup, startAll, prompt, items, lastItem, gate, cost, dataHook, dataText, runs, ZED } from './helpers/engine.mjs';

const typed = (text, over = {}) => ({ kind: 'decided', text, ...over });
const view = (e) => e.view().session.decisions;
const texts = (list) => list.map((e) => e.text);
const many = (n, from = 1) => Array.from({ length: n }, (_, i) => typed(`entry ${from + i}`));

test('add, edit, remove and bring back: without control, seen by the others, one push each', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'By hand');
    assert.deepEqual(view(B), { inForce: [], replaced: [], removed: [], waiting: [], max: 40, nearlyFull: false, full: false, closed: false });
    assert.equal(B.view().session.iAmHolder, false);

    const c = await cost(() => B.addDecisions({ sessionId, entries: [typed(' Use tabs ', { reason: 'short' }), typed('Spaces', { kind: 'ruled-out' })] }));
    assert.deepEqual([c.network, c.claude], [1, 0]);
    assert.deepEqual(c.value.session.decisions, view(B));
    assert.deepEqual(view(B).inForce, [
      { id: 1, kind: 'decided', text: 'Use tabs', reason: 'short', by: 'tobias', tool: null, at: w.now().toISOString(), reply: null, editedBy: null, replaces: null, replacedBy: null },
      { id: 2, kind: 'ruled-out', text: 'Spaces', reason: null, by: 'tobias', tool: null, at: w.now().toISOString(), reply: null, editedBy: null, replaces: null, replacedBy: null },
    ]);
    // A's copy is behind: the push is refused once, and goes on from the fetched one.
    await A.editDecision({ sessionId, id: 1, kind: 'ruled-out', text: 'Tabs', reason: '' });
    assert.deepEqual([view(A).inForce[0].text, view(A).inForce[0].kind, view(A).inForce[0].reason, view(A).inForce[0].editedBy], ['Tabs', 'ruled-out', null, 'karl']);
    await B.tick();
    await B.removeDecision({ sessionId, id: 1 });
    assert.deepEqual([texts(view(B).inForce), texts(view(B).removed)], [['Spaces'], ['Tabs']]);
    await B.restoreDecision({ sessionId, id: 1 });
    await B.addDecisions({ sessionId, entries: [typed('Two spaces', { replaces: 2 })] });
    assert.deepEqual([texts(view(B).inForce), view(B).replaced.map((e) => [e.id, e.replacedBy])], [['Tabs', 'Two spaces'], [[2, 6]]]);
    await A.tick();
    assert.deepEqual(view(A), view(B));
  } finally { await w.close(); }
});

test('what is there already is no change: nothing is written', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const sessionId = await startAll(w, 'Same');
    await A.addDecisions({ sessionId, entries: [typed('one', { reason: 'why' })] });
    await A.editDecision({ sessionId, id: 1, kind: 'decided', text: ' one ', reason: 'why' });
    await A.restoreDecision({ sessionId, id: 1 });
    await A.admitDecision({ sessionId, id: 1 });
    await A.removeDecision({ sessionId, id: 1 });
    await A.removeDecision({ sessionId, id: 1 });
    assert.equal((await refresh(w.world.clones[1], sessionId)).decisions.length, 2);
  } finally { await w.close(); }
});

test('nearly full, full, waiting and let in; what cannot be done says why', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'Full');
    const no = (promise, message) => assert.rejects(promise, { code: 'not-allowed', message });
    const FULL = `The list is full: ${LIMITS.inForce} entries count at most. Remove one first.`;
    const GONE = 'That entry is not on the list any more.';
    await A.addDecisions({ sessionId, entries: many(34) });
    assert.deepEqual([view(A).nearlyFull, view(A).full], [false, false]);
    await A.addDecisions({ sessionId, entries: many(1, 35) });
    assert.deepEqual([view(A).nearlyFull, view(A).full], [true, false]);
    await A.addDecisions({ sessionId, entries: many(6, 36) });
    assert.deepEqual([view(A).nearlyFull, view(A).full, view(A).inForce.length, texts(view(A).waiting)], [true, true, 40, ['entry 41']]);
    await no(A.admitDecision({ sessionId, id: 41 }), FULL);
    await A.removeDecision({ sessionId, id: 1 });
    await no(A.admitDecision({ sessionId, id: 1 }), GONE);
    await A.admitDecision({ sessionId, id: 41 });
    assert.equal(view(A).inForce.at(-1).text, 'entry 41');
    await no(A.restoreDecision({ sessionId, id: 1 }), FULL);
    // One that waits can be removed too, and brought back once there is room.
    await A.addDecisions({ sessionId, entries: [typed('entry 42')] });
    const [{ id: waits }] = view(A).waiting;
    await A.removeDecision({ sessionId, id: waits });
    assert.deepEqual([texts(view(A).waiting), texts(view(A).removed), view(A).inForce.length], [[], ['entry 1', 'entry 42'], 40]);
    await no(A.restoreDecision({ sessionId, id: waits }), FULL);
    await B.tick();
    assert.deepEqual(view(B), view(A));
    // Every id that is none: rules.test.mjs.
    for (const what of ['editDecision', 'removeDecision', 'restoreDecision', 'admitDecision']) await no(A[what]({ sessionId, id: 99, ...typed('x') }), GONE);
    await no(A.addDecisions({ sessionId, entries: [typed('x', { replaces: 99 })] }), GONE);
    await assert.rejects(A.addDecisions({ sessionId, entries: many(41) }), { code: 'bad-input' });
    await assert.rejects(A.editDecision({ sessionId, id: 2, kind: 'decided', text: '' }), { code: 'bad-input' });
    assert.equal(view(A).inForce.length, 40);
    // The others' and this session only.
    await assert.rejects(B.removeDecision({ sessionId: 'another', id: 2 }), { code: 'session-changed' });
    await assert.rejects(B.removeDecision({ id: 2 }), { code: 'session-changed' });
    await assert.rejects(B.removeDecision(), { code: 'session-changed' });
  } finally { await w.close(); }
});

test('the list can be changed while an AI works, by the others and by the one it works for, and the answer adds its own', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'While working');
    const g = gate(w, 0);
    await A.sendPrompt('go [[write a.txt 1]] [[decide DECIDED: by Claude]]');
    await B.addDecisions({ sessionId, entries: [typed('by Tobias')] });
    await A.addDecisions({ sessionId, entries: [typed('by Karl')] });
    assert.equal(A.view().session.running, true);
    g.open();
    await A.idle();
    assert.equal(lastItem(A).kind, 'reply');
    assert.deepEqual(view(A).inForce.map((e) => [e.text, e.by, e.tool, e.reply]), [['by Tobias', 'tobias', null, null], ['by Karl', 'karl', null, null], ['by Claude', 'karl', 'claude', lastItem(A).seq]]);
  } finally { await w.close(); }
});

test('typed words are cleaned as an answer is: no key, no path, no name of this computer', async () => {
  const w = await setup(['Karl'], { personal: ZED });
  try {
    const [A] = w.engines;
    const sessionId = await startAll(w, 'Clean');
    const key = 'sk-abc123def456ghi789jkl012mno';
    await A.addDecisions({ sessionId, entries: [typed(`Key ${key} of ${ZED.user}`, { reason: `it is in ${w.world.clones[0]}/a.txt`, by: 'tobias', tool: 'claude', reply: 5, do: 'remove' })] });
    await A.editDecision({ sessionId, id: 1, kind: 'decided', text: `Still ${key}`, reason: `on ${ZED.host}` });
    const [entry] = view(A).inForce;
    assert.deepEqual([entry.by, entry.tool, entry.reply], ['karl', null, null], 'whose it is comes from here, not from the page');
    const all = await dataText(w.world.clones[0], sessionId);
    for (const word of [key, ZED.user, ZED.host, w.world.clones[0]]) assert.ok(!all.includes(word), word);
    assert.match(all, /Still <secret>/);
  } finally { await w.close(); }
});

test('a session with no room for more changes is closed: people are told, and an AI\'s entries stay in its answer', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const sessionId = await startAll(w, 'Closed');
    await A.addDecisions({ sessionId, entries: many(2) });
    await A.removeDecision({ sessionId, id: 1 });
    // The last number there is, used up.
    await refresh(w.world.clones[1], sessionId);
    const dir = await dataDir(w.world.clones[1], sessionId);
    await fsp.writeFile(path.join(dir, 'decisions', `00${LIMITS.changes}.json`), '{}');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-q', '-m', 'x']);
    await git(dir, ['push', '-q', 'origin', `HEAD:refs/heads/conflab-data/${sessionId}`]);
    await A.tick();
    assert.deepEqual([view(A).closed, texts(view(A).inForce)], [true, ['entry 2']]);
    await assert.rejects(A.addDecisions({ sessionId, entries: [typed('x')] }), { code: 'not-allowed', message: 'This session has no room for more changes to its decisions. Start a new session to go on with them.' });
    await assert.rejects(A.restoreDecision({ sessionId, id: 1 }), { code: 'not-allowed' });
    await prompt(A, 'go [[decide DECIDED: too late | WHY: closed]]');
    assert.match(lastItem(A).text, /\nDECIDED: too late \| WHY: closed$/);
    await prompt(A, 'and');
    assert.ok(runs(w.logs[0]).at(-1).stdin.startsWith('Not added to the list of decisions: "too late" (no more room in this session).\n\n---\n'), runs(w.logs[0]).at(-1).stdin);
    assert.equal(listOf(await refresh(w.world.clones[0], sessionId)).last, LIMITS.changes);
  } finally { await w.close(); }
});

test('two people at once: both changes are there; a lost push is made once', async () => {
  const w = await setup();
  const hook = dataHook(w);
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'At once');
    await Promise.all([A.addDecisions({ sessionId, entries: [typed('a')] }), B.addDecisions({ sessionId, entries: [typed('b')] })]);
    hook.lose();
    await A.addDecisions({ sessionId, entries: [typed('c')] });
    assert.equal(hook.lost(), true);
    assert.deepEqual(texts(view(A).inForce).sort(), ['a', 'b', 'c']);
  } finally { await w.close(); }
});

test('what goes along when control is passed: the entries, whether there are notes, and what was shortened', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const sessionId = await startAll(w, 'Passing');
    const passing = () => A.view().session.passing;
    assert.deepEqual(passing(), { decisions: 0, how: false, shortBefore: null, leftOut: 0 });
    await prompt(A, 'one [[write a.txt 1]]');
    await A.addDecisions({ sessionId, entries: many(2) });
    assert.deepEqual(passing(), { decisions: 2, how: true, shortBefore: null, leftOut: 0 });
    w.now.advance(60000);
    await prompt(A, `long ${'x'.repeat(45000)}`);
    assert.deepEqual(passing(), { decisions: 2, how: true, shortBefore: items(A).at(-1).at, leftOut: 0 });
  } finally { await w.close(); }
});

test('shortBefore: the time of the first entry that the next AI gets in full', () => {
  const at = (i) => `2026-12-10T10:0${i}:00.000Z`;
  const log = (...sizes) => sizes.map((n, i) => ({ kind: 'prompt', by: 'karl', text: 'x'.repeat(n), at: at(i) }));
  assert.equal(toldInShort({ people: [], log: [] }).shortBefore, null);
  assert.equal(toldInShort({ people: [], log: log(10, 10) }).shortBefore, null);
  assert.equal(toldInShort({ people: [], log: log(PREAMBLE_LIMIT, 10, 10) }).shortBefore, at(1));
  assert.equal(toldInShort({ people: [], log: log(10, PREAMBLE_LIMIT) }).shortBefore, at(1), 'not even the last one');
  assert.equal(toldInShort({ people: [], log: [...log(PREAMBLE_LIMIT), { kind: 'prompt', text: 'x', at: '<b>' }] }).shortBefore, null);
});
