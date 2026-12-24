import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCatchUp } from '../src/catchup.mjs';

const AT = '2026-12-10T10:05:00.000Z';
const PEOPLE = [
  { id: 'karl', name: 'Karl', joinedAt: AT },
  { id: 'tobias', name: 'Tobias', joinedAt: AT },
  { id: 'ana', name: 'Ana', joinedAt: AT },
];

const reply = (seq, by, summary, files = []) => ({
  seq, kind: 'reply', by, text: 't', summary, files, actions: [], denials: [], commit: '', error: '', at: AT, stint: 1,
});
const promptE = (seq, by) => ({ seq, kind: 'prompt', by, text: 'p', at: AT, stint: 1 });

test('one unseen reply is enough', () => {
  const log = [promptE(1, 'tobias'), reply(2, 'tobias', 'one', ['a.txt'])];
  assert.deepEqual(buildCatchUp(log, 0, 'karl', PEOPLE), {
    count: 1, upTo: 2, people: [{ id: 'tobias', name: 'Tobias', lines: ['one'], files: ['a.txt'] }],
  });
  assert.equal(buildCatchUp(log, 2, 'karl', PEOPLE), null);
});

test('three unseen replies from two people give a card with two groups in order of first appearance', () => {
  const log = [
    reply(1, 'tobias', 'seen already', ['old.txt']),
    reply(2, 'ana', 'ana one', ['z.txt', 'b.txt']),
    reply(3, 'tobias', 'tobias one', ['c.txt']),
    reply(4, 'ana', '', ['b.txt', 'a.txt']),
    { seq: 5, kind: 'pass', from: 'ana', to: 'karl', note: '', at: AT },
  ];
  assert.deepEqual(buildCatchUp(log, 1, 'karl', PEOPLE), {
    count: 3,
    upTo: 5,
    people: [
      { id: 'ana', name: 'Ana', lines: ['ana one'], files: ['a.txt', 'b.txt', 'z.txt'] },
      { id: 'tobias', name: 'Tobias', lines: ['tobias one'], files: ['c.txt'] },
    ],
  });
});

test('my own replies are never counted', () => {
  const log = [reply(1, 'karl', 'k1'), reply(2, 'karl', 'k2'), reply(3, 'tobias', 't1'), reply(4, 'karl', 'k3')];
  const card = buildCatchUp(log, 0, 'karl', PEOPLE);
  assert.equal(card.count, 1);
  assert.deepEqual(card.people.map((p) => p.id), ['tobias']);
  assert.equal(buildCatchUp([reply(1, 'karl', 'k1')], 0, 'karl', PEOPLE), null);
});

test('lastSeenSeq beyond the log gives no card', () => {
  const log = [reply(1, 'tobias', 'a'), reply(2, 'tobias', 'b'), reply(3, 'tobias', 'c')];
  assert.equal(buildCatchUp(log, 99, 'karl', PEOPLE), null);
  assert.equal(buildCatchUp([], 0, 'karl', PEOPLE), null);
});

test('files are de-duplicated and sorted; an unknown person falls back to the id', () => {
  const log = [reply(1, 'zed', 'x', ['b', 'a']), reply(2, 'zed', 'y', ['a', 'c', 'b']), reply(3, 'zed', 'z', ['a'])];
  assert.deepEqual(buildCatchUp(log, 0, 'karl', PEOPLE).people, [{ id: 'zed', name: 'zed', lines: ['x', 'y', 'z'], files: ['a', 'b', 'c'] }]);
});

test('hostile entries do not break the card', () => {
  const log = [
    null,
    reply(1, 'tobias', { not: 'a string' }, 'not-an-array'),
    reply(2, 'tobias', 'fine', [3, null, 'ok.txt']),
    reply(3, 'tobias', 'also fine'),
  ];
  assert.deepEqual(buildCatchUp(log, 0, 'karl', PEOPLE), {
    count: 3, upTo: 3, people: [{ id: 'tobias', name: 'Tobias', lines: ['fine', 'also fine'], files: ['ok.txt'] }],
  });
});
