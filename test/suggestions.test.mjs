// Suggestions: written without control, answered by the person who has it, and never told to an AI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from '../src/store.mjs';
import { newConversation } from '../src/memory.mjs';
import { SUGGEST, cleanRecord, cleanSuggestion, suggestionsView } from '../src/suggestions.mjs';
import { alertsBetween } from '../src/alerts.mjs';
import { endSuggestion, suggest } from '../src/rules.mjs';
import { setup, startAll, prompt, cost, runs } from './helpers/engine.mjs';

const view = (e) => e.view().session.suggestions;
const texts = (e) => view(e).waiting.map((s) => s.text);

test('one person suggests, the other uses one and dismisses one', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'Suggest');
    assert.deepEqual(view(A), { waiting: [], ended: null });

    const c = await cost(() => B.suggest({ sessionId, text: '  Add a score\nper team  ' }));
    assert.deepEqual([c.network, c.claude], [1, 0]);
    await B.suggest({ sessionId, text: 'Nice work!' });
    await B.suggest({ sessionId, text: 'Nice work!' });   // pressed twice
    await A.tick();
    assert.deepEqual(view(A).waiting.map(({ person, n, text }) => [person, n, text]), [['tobias', 1, 'Add a score\nper team'], ['tobias', 2, 'Nice work!']]);
    assert.deepEqual(view(A), view(B));

    await A.endSuggestion({ sessionId, person: 'tobias', n: 1, how: 'added' });
    assert.deepEqual([texts(A), view(A).ended], [['Nice work!'], null]);
    await B.tick();
    assert.deepEqual(view(B).ended, { text: 'Add a score\nper team', how: 'added', by: 'karl' });
    await A.endSuggestion({ sessionId, person: 'tobias', n: 2, how: 'dismissed' });
    await assert.rejects(A.endSuggestion({ sessionId, person: 'tobias', n: 2, how: 'added' }), { message: 'That suggestion is not waiting any more.' });
    await B.tick();
    assert.equal(view(B).ended.how, 'dismissed');

    // The next prompt ends the word about it, and a new one gets a new number.
    await prompt(A, 'go on');
    await B.tick();
    assert.equal(view(B).ended, null);
    await B.suggest({ sessionId, text: 'Another' });
    assert.equal(view(B).waiting[0].n, 3);
  } finally { await w.close(); }
});

test('no AI is told of a suggestion that nobody sent, and it waits when control is passed', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'Untold');
    await B.suggest({ sessionId, text: 'SECRET-IDEA' });
    await prompt(A, 'first');
    await A.tick();
    assert.doesNotMatch(JSON.stringify(newConversation(A.snapshot)), /SECRET-IDEA/);
    assert.doesNotMatch(JSON.stringify([...runs(w.logs[0]), ...runs(w.logs[1])]), /SECRET-IDEA/);
    await A.pass('tobias', '');
    await B.tick();
    assert.deepEqual(texts(B), ['SECRET-IDEA']);
    await prompt(B, 'second');
    assert.doesNotMatch(JSON.stringify([...runs(w.logs[0]), ...runs(w.logs[1])]), /SECRET-IDEA/);
    // Now mine and in my control: I can use it too.
    await B.endSuggestion({ sessionId, person: 'tobias', n: 1, how: 'added' });
    assert.deepEqual(texts(B), []);
  } finally { await w.close(); }
});

test('who may do what, and how many', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'Rules');
    await assert.rejects(A.suggest({ sessionId, text: 'x' }), { message: 'You have control now, so you can send it yourself.' });
    for (const text of ['', ' \n ', '\u200b', 'x'.repeat(SUGGEST.text + 1), 7, undefined]) {
      await assert.rejects(B.suggest({ sessionId, text }), { message: /at most 2000 characters/ });
    }
    await assert.rejects(B.suggest({ sessionId: 'other', text: 'x' }));
    for (let i = 1; i <= SUGGEST.waiting; i++) await B.suggest({ sessionId, text: `idea ${i}` });
    await assert.rejects(B.suggest({ sessionId, text: 'one more' }), { message: /5 of your suggestions are waiting already/ });
    await assert.rejects(B.endSuggestion({ sessionId, person: 'tobias', n: 1, how: 'added' }), { message: 'You do not have control.' });
    await assert.rejects(A.endSuggestion({ sessionId, person: 'tobias', n: 1, how: 'withdrawn' }), { message: 'You do not have control.' });
    await assert.rejects(A.endSuggestion({ sessionId, person: 'tobias', n: 1, how: 'other' }));
    await assert.rejects(A.endSuggestion({ sessionId, person: '../state', n: 1, how: 'added' }), { message: 'That person has not joined this session.' });
    await B.endSuggestion({ sessionId, person: 'tobias', n: 1, how: 'withdrawn' });
    assert.deepEqual([texts(B).length, view(B).ended], [4, null]);
  } finally { await w.close(); }
});

test('a file someone else wrote: only well-formed suggestions of people in the session count', async () => {
  const at = '2026-12-23T10:00:00.000Z';
  assert.deepEqual(cleanRecord({ last: 2, waiting: [{ n: 9, text: 'a\u202eb\u0007\tc\r\nd', at }, { n: 9, text: 'twice', at }, { n: 0, text: 'x', at }, { n: 3, text: 'x', at: 'now' }, null, { n: 4, text: {}, at }], ended: { text: 'x', how: 'sent', by: 'karl', after: 1 } }),
    { last: 9, waiting: [{ n: 9, text: 'ab \tc\nd', at }], ended: null });
  for (const v of [null, {}, { waiting: 'x', ended: 4, last: 'x' }]) assert.deepEqual(cleanRecord(v), { last: 0, waiting: [], ended: null });
  assert.equal(cleanSuggestion('👩‍👩‍👧 ok'), '👩‍👩‍👧 ok');

  const w = await setup();
  try {
    const [A] = w.engines;
    const sessionId = await startAll(w, 'Damaged');
    const dir = path.join(await dataDir(w.world.clones[0], sessionId), 'suggestions');
    await fsp.mkdir(dir);
    const one = (text) => JSON.stringify({ last: 1, waiting: [{ n: 1, text, at }] });
    await fsp.writeFile(path.join(dir, 'tobias.json'), `${' '.repeat(SUGGEST.bytes)}${one('too big')}`);
    await fsp.writeFile(path.join(dir, 'nobody.json'), one('not in the session'));
    const { readSnapshot } = await import('../src/store.mjs');
    const snap = await readSnapshot(w.world.clones[0], sessionId);
    assert.deepEqual(snap.suggestions.map((s) => s.person), ['nobody']);
    assert.deepEqual(suggestionsView(snap, 'karl'), { waiting: [], ended: null });
    await fsp.rm(dir, { recursive: true });
  } finally { await w.close(); }
});

test('a session made before there were suggestions', () => {
  const s = { state: { stint: 1, holder: 'karl' }, people: [{ id: 'karl' }, { id: 'ana' }], log: [] };
  assert.deepEqual(suggestionsView(s, 'karl'), { waiting: [], ended: null });
  assert.equal(suggest(s, 'ana', 'x', new Date(0)).writes['suggestions/ana.json'].waiting[0].n, 1);
  assert.equal(endSuggestion(s, 'karl', 'ana', 1, 'added').reason, 'no-suggestion');
});

test('a last number that somebody wrote by hand does not make a suggestion vanish', () => {
  for (const last of [1e9, 2 ** 53 - 1]) {
    const s = { state: { stint: 1, holder: 'karl' }, people: [{ id: 'karl' }, { id: 'ana' }], log: [],
      suggestions: [{ person: 'ana', last, waiting: [{ n: 1, text: 'a', at: '2026-12-23T10:00:00.000Z' }] }] };
    const file = suggest(s, 'ana', 'b', new Date(0)).writes['suggestions/ana.json'];
    assert.deepEqual(cleanRecord(file).waiting.map((w) => w.text).sort(), ['a', 'b']);
  }
});

// ---- alerts ----

test('an alert when I get control and when someone asks me for it, once each, with nothing of the conversation', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const got = { A: [], B: [] };
    const sessionId = await startAll(w, 'Alerts');
    A.on('alert', (a) => got.A.push(a));
    B.on('alert', (a) => got.B.push(a));
    await B.suggest({ sessionId, text: 'an idea' });
    await B.request();
    await A.tick();
    await A.tick();
    assert.deepEqual(got.A, [{ title: 'Tobias is asking for control', body: 'You can pass it on in Conflab.' }]);
    await A.pass('tobias', 'a private note');
    await B.tick();
    await B.tick();
    assert.deepEqual(got, { A: got.A.slice(0, 1), B: [{ title: 'You have control', body: 'Karl passed it to you.' }] });
  } finally { await w.close(); }
});

test('no alert for a session just opened, another one, or control I took myself', () => {
  const s = (stint, holder, log = [], id = 'one') => ({ session: { id, title: 'T' }, state: { stint, holder, declined: [] }, people: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], requests: [], log });
  const passed = s(2, 'a', [{ kind: 'pass', from: 'b', to: 'a' }]);
  assert.equal(alertsBetween(s(1, 'b'), passed, 'a').length, 1);
  assert.deepEqual(alertsBetween(null, passed, 'a'), []);
  assert.deepEqual(alertsBetween(s(1, 'b', [], 'two'), passed, 'a'), []);
  assert.deepEqual(alertsBetween(s(1, 'b'), passed, 'b'), []);
  assert.deepEqual(alertsBetween(passed, passed, 'a'), []);
  assert.deepEqual(alertsBetween(s(3, 'b'), s(4, 'a', [{ kind: 'pass', from: 'b', to: 'a' }, { kind: 'takeover', by: 'a', from: 'b' }]), 'a'), []);
});

test('shared data that somebody damaged: no alert, and Conflab goes on', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'Damaged alerts');
    const got = [];
    A.on('alert', (a) => got.push(a));
    const odd = { toString: 1, valueOf: 1 };
    const s = A.snapshot;
    A.setSnapshot({ ...s, requests: [{ person: 'tobias', stint: s.state.stint, at: odd }], session: { ...s.session, codeBranch: '../../../evil/copy/compare/main' } }, sessionId);
    assert.deepEqual(got, []);
    assert.equal(A.view().session.codeBranch, `conflab/${sessionId}`);
    const named = { ...s, people: s.people.map((p) => ({ ...p, name: odd })), session: { ...s.session, title: odd },
      state: { ...s.state, stint: s.state.stint + 1 }, log: [...s.log, { kind: 'pass', from: odd, to: 'karl' }] };
    assert.deepEqual(alertsBetween(s, named, 'karl'), [{ title: 'You have control', body: 'Someone passed it to you.' }]);
    A.setSnapshot(s, sessionId);
    await prompt(A, 'still works');
    await B.tick();
  } finally { await w.close(); }
});
