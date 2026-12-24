// "Ask a friend to check": asked and answered without control, each about one version of the code, and never told to an AI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { alertsBetween } from '../src/alerts.mjs';
import { CHECK, answerCheck, askCheck, cleanChecks, closeCheck } from '../src/checks.mjs';
import { dataDir } from '../src/store.mjs';
import { checkDraft, checkRows, checkVersion, checkedWords, checksList, lostWords } from '../public/render.js';
import { setup, startAll, prompt, cost, calls } from './helpers/engine.mjs';

const A1 = 'a'.repeat(40);
const B2 = 'b'.repeat(40);
const now = new Date('2026-12-23T10:00:00.000Z');
const snap = (more = {}) => ({ session: { id: 's' }, people: ['sam', 'jo', 'ana'].map((id) => ({ id, name: id })), requests: [], log: [],
  state: { stint: 1, holder: 'sam', codeCommit: A1, declined: [] }, checks: [], ...more });
const after = (s, r) => ({ ...s, checks: [...s.checks.filter((f) => !r.writes[`checks/${f.person}.json`]),
  ...Object.entries(r.writes).map(([k, v]) => ({ person: k.slice(7, -5), ...v }))] });

test('one asks, the other answers about the code they have, and the AI hears nothing of it', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'Check');
    const c = await cost(() => A.askCheck({ sessionId, to: 'tobias', text: ' The secret-word quiz\nto the end ' }));
    assert.deepEqual([c.network, c.claude], [1, 0]);
    await A.askCheck({ sessionId, to: 'tobias', text: 'The secret-word quiz\nto the end' });   // pressed twice
    await B.tick();
    const [row, ...none] = checkRows(B.view());
    assert.equal(none.length, 0);
    assert.deepEqual([row.what, row.title, row.text], ['answer', 'Karl asked you to check', 'The secret-word quiz\nto the end']);
    assert.equal(checkVersion(row, B.view()).try, true);
    const { commit } = B.view().session;
    const answer = (more) => B.answerCheck({ sessionId, person: 'karl', n: 1, how: 'fix', note: 'No score', seen: commit, ...more });
    await assert.rejects(answer({ note: ' ' }), { message: 'Say what needs fixing.' });
    await assert.rejects(answer({ seen: 'abcdef0' }), /changed meanwhile/);
    await assert.rejects(A.answerCheck({ sessionId, person: 'karl', n: 1, how: 'good', seen: commit }), /not there any more/);
    await answer();
    await answer();   // the answer to the first got lost
    await assert.rejects(answer({ how: 'good' }), /answered already/);
    assert.deepEqual(checkRows(B.view()), []);

    // After control changed hands it is still there; a new turn makes it an old result.
    await A.tick();
    assert.equal(checkRows(A.view())[0].title, 'Tobias says it needs fixing');
    await prompt(A, 'go on [[write score.txt 1]]');
    await A.pass('tobias');
    await B.tick();
    const [old] = checkRows(A.view());
    assert.deepEqual([old.current, old.commit, old.note], [false, commit, 'No score']);
    assert.match(checkedWords(old, Date.now()), /The code changed since, so this may no longer be true\.$/);
    await prompt(B, 'and on');
    assert.ok(![0, 1].some((i) => JSON.stringify(calls(w.logs[i])).includes('secret-word')), 'no AI was told');
    await A.tick();
    await A.closeCheck({ sessionId, person: 'karl', n: 1, answered: true });
    assert.deepEqual([checkRows(A.view()), checksList(A.view()).length], [[], 1]);
  } finally { await w.close(); }
});

test('with changes of one\'s own in the folder one can only say "I can\'t check"', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const sessionId = await startAll(w, 'Check');
    await A.askCheck({ sessionId, to: 'tobias', text: 'Try it' });
    await B.tick();
    const { commit } = B.view().session;
    assert.equal(B.view().session.checkHere, true);
    await fsp.writeFile(path.join(w.world.clones[1], 'mine.txt'), 'mine');   // no tick has seen it
    await assert.rejects(B.answerCheck({ sessionId, person: 'karl', n: 1, how: 'good', seen: commit }), { code: 'not-in-step' });
    await B.answerCheck({ sessionId, person: 'karl', n: 1, how: 'cannot' });
    assert.equal(B.view().session.checks[0].how, 'cannot');
  } finally { await w.close(); }
});

test('the rules: who may ask, how many, and which version', () => {
  let s = snap();
  const ask = (me, to, text) => askCheck(s, me, { to, text }, now);
  assert.equal(ask('sam', 'sam', 'x').reason, 'unknown-person');
  assert.equal(ask('sam', 'nobody', 'x').reason, 'unknown-person');
  assert.equal(ask('sam', '../x', 'x').reason, 'unknown-person');
  assert.equal(ask('sam', 'jo', ' \u200b ').reason, 'bad-check');
  assert.equal(ask('sam', 'jo', 'x'.repeat(CHECK.text + 1)).reason, 'bad-check');
  for (let i = 0; i < CHECK.open; i++) s = after(s, ask('jo', i % 2 ? 'sam' : 'ana', `try ${i}`));
  assert.equal(ask('jo', 'sam', 'one more').reason, 'many-checks');
  const answer = (me, more) => answerCheck(s, me, { person: 'jo', n: 1, how: 'good', commit: A1, ...more }, now);
  assert.equal(answer('sam').reason, 'no-check');
  assert.equal(answer('ana', { how: 'great' }).reason, 'bad-check');
  assert.equal(answer('ana', { commit: B2 }).reason, 'no-version');
  assert.equal(answer('ana', { note: 'x'.repeat(CHECK.note + 1) }).reason, 'long-note');
  assert.equal(closeCheck(s, 'ana', { person: 'jo', n: 1 }).reason, 'no-check');
  s = { ...after(s, answer('ana')), state: { ...s.state, codeCommit: B2 } };
  assert.equal(closeCheck(s, 'jo', { person: 'jo', n: 1 }).reason, 'check-answered', 'an answer that came in while it was taken back');
  assert.equal(closeCheck(s, 'jo', { person: 'jo', n: 1, answered: true }).writes['checks/jo.json'].items[0].closed, true);
  assert.equal(closeCheck(s, 'jo', { person: 'jo', n: 2 }).writes['checks/jo.json'].items.length, CHECK.open - 1);
  // Only the newest answers are kept, and a number is never used again.
  for (let i = 0; i < CHECK.kept + 3; i++) {
    s = after(s, askCheck(s, 'sam', { to: 'jo', text: `t${i}` }, now));
    s = after(s, answerCheck(s, 'jo', { person: 'sam', n: i + 1, how: 'good', commit: B2 }, now));
  }
  const file = s.checks.find((f) => f.person === 'sam');
  assert.deepEqual([file.last, file.items.length, file.items[0].n], [CHECK.kept + 3, CHECK.kept, 4]);
});

test('an answer that comes late is not the first to go', () => {
  let s = after(snap(), askCheck(snap(), 'sam', { to: 'jo', text: 'first' }, now));
  const later = (i) => new Date(now.getTime() + i * 1000);
  for (let i = 1; i <= CHECK.kept; i++) {
    s = after(s, askCheck(s, 'sam', { to: 'ana', text: `t${i}` }, later(i)));
    s = after(s, answerCheck(s, 'ana', { person: 'sam', n: i + 1, how: 'good', commit: A1 }, later(i)));
  }
  s = after(s, answerCheck(s, 'jo', { person: 'sam', n: 1, how: 'fix', note: 'late', commit: A1 }, later(99)));
  assert.equal(s.checks[0].items.find((c) => c.n === 1)?.result.note, 'late');
  assert.equal(s.checks[0].items.length, CHECK.kept);
});

test('what others wrote into the shared data is cleaned or left out', () => {
  const good = { n: 1, to: 'jo', text: 'a\r\nb\u202e', commit: A1, at: now.toISOString() };
  assert.deepEqual(cleanChecks({ last: 1, items: [good] }).items, [{ ...good, text: 'a\nb', result: null, closed: false }]);
  for (const bad of [null, 5, { ...good, n: 0 }, { ...good, to: '../x' }, { ...good, commit: 'main' }, { ...good, at: 'soon' }, { ...good, text: {} },
    { ...good, result: { how: 'good', commit: 'x', at: good.at } }]) {
    assert.deepEqual(cleanChecks({ items: [bad] }).items, [], JSON.stringify(bad));
  }
  for (const bad of [undefined, null, [], { items: 'x' }, { last: -1 }]) assert.deepEqual(cleanChecks(bad), { last: 0, items: [] });
});

test('alerts for a check: who, and nothing of what it is about', () => {
  const none = snap();
  const asked = after(none, askCheck(none, 'sam', { to: 'jo', text: 'the secret' }, now));
  const answered = after(asked, answerCheck(asked, 'jo', { person: 'sam', n: 1, how: 'fix', note: 'secret too', commit: A1 }, now));
  assert.deepEqual(alertsBetween(none, asked, 'jo').map((a) => a.title), ['jo', 'sam'].slice(1).map((n) => `${n} asked you to check something`));
  assert.deepEqual([alertsBetween(none, asked, 'sam'), alertsBetween(none, asked, 'ana'), alertsBetween(asked, asked, 'jo')], [[], [], []]);
  const [alert] = alertsBetween(asked, answered, 'sam');
  assert.equal(alert.title, 'jo answered your check');
  assert.doesNotMatch(JSON.stringify(alert), /secret/);
});

test('words of a result for the prompt', () => {
  const view = { me: { id: 'sam' }, session: { people: [{ id: 'jo', name: 'Jo' }] } };
  assert.equal(checkDraft({ to: 'jo', commit: 'abc1234', how: 'fix', text: 'The quiz', note: 'No score' }, view),
    'Jo checked version abc1234 and says it needs fixing.\nAsked to check: The quiz\nJo wrote: No score');
});

test('messages whose record cannot be read are said to be missing, where they were', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const sessionId = await startAll(w, 'Lost');
    for (const text of ['one', 'two', 'three']) await prompt(A, text);
    const items = () => A.view().session.items;
    assert.ok(items().every((i) => i.lost === undefined) && A.view().session.lostAtEnd === 0);
    const log = path.join(await dataDir(w.world.clones[0], sessionId), 'log');
    const names = (await fsp.readdir(log)).sort();
    const { readSnapshot } = await import('../src/store.mjs');
    await fsp.writeFile(path.join(log, names[1]), '{ "kind": "prom');
    await fsp.rm(path.join(log, names[2]));
    await fsp.writeFile(path.join(log, names.at(-1)), '');
    A.setSnapshot(await readSnapshot(w.world.clones[0], sessionId), sessionId);
    assert.deepEqual(items().filter((i) => i.lost).map((i) => [i.seq, i.lost]), [[4, 2]]);
    assert.equal(A.view().session.lostAtEnd, 1);
    assert.match(lostWords(1), /^A message is missing here/);
    assert.match(lostWords(2), /^2 messages are missing here/);
    assert.equal(lostWords(0), null);
  } finally { await w.close(); }
});
