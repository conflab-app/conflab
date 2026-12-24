// The project people list and colours (spec B19): pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  projectPeople, colourMap, personRecord, snapshotPeople, PROJECT_PEOPLE_MAX, NAME_MAX,
} from '../src/colours.mjs';
import { parseDataGrep, peopleIn } from '../src/store.mjs';
import { cleanText, isIsoTime } from '../src/ids.mjs';

const at = (s) => `2026-12-10T10:00:${String(s).padStart(2, '0')}.000Z`;
const p = (id, name, joinedAt) => ({ id, name, joinedAt });
const pairs = (list) => list.map((x) => [x.id, x.colour]);

test('a person keeps the colour of their earliest join in any session', () => {
  const sessions = new Map([
    ['s1', [p('karl', 'Karl', at(0)), p('tobias', 'Tobias', at(1))]],
    ['s2', [p('tobias', 'Tobias', at(2)), p('karl', 'Karl', at(3))]],
  ]);
  const list = projectPeople(sessions);
  assert.deepEqual(pairs(list), [['karl', 0], ['tobias', 1]]);
  assert.equal(list[0].firstJoined, at(0));
  assert.deepEqual(list[1], { id: 'tobias', name: 'Tobias', firstJoined: at(1), colour: 1 });
});

test('a later joiner moves no one; a fourth person shares the first colour', () => {
  const sessions = new Map([
    ['s1', [p('karl', 'Karl', at(0)), p('tobias', 'Tobias', at(1))]],
    ['s2', [p('ann', 'Ann', at(5)), p('karl', 'Karl', at(6))]],
    ['s3', [p('mia', 'Mia', at(9))]],
  ]);
  assert.deepEqual(pairs(projectPeople(sessions)), [['karl', 0], ['tobias', 1], ['ann', 2], ['mia', 0]]);
});

test('times are compared as times, not strings; equal times go by id', () => {
  // As strings ".500Z" sorts before "Z"; as times it is later.
  const sessions = new Map([['s1', [p('zed', 'Zed', '2026-12-10T10:00:00.500Z'), p('bob', 'Bob', '2026-12-10T10:00:00Z')]]]);
  assert.deepEqual(pairs(projectPeople(sessions)), [['bob', 0], ['zed', 1]]);
  const tie = new Map([['s1', [p('zed', 'Zed', at(0)), p('amy', 'Amy', at(0))]]]);
  assert.deepEqual(pairs(projectPeople(tie)), [['amy', 0], ['zed', 1]]);
});

test('a person with no readable joinedAt comes after everyone with one (old people files)', () => {
  const sessions = new Map([['s1', [p('aaron', 'Aaron', undefined), p('karl', 'Karl', at(3)), p('bea', 'Bea', 'yesterday')]]]);
  const list = projectPeople(sessions);
  assert.deepEqual(pairs(list), [['karl', 0], ['aaron', 1], ['bea', 2]]);
  assert.equal(list[1].firstJoined, null);
});

test('the name is the one of the session where the earliest join was found; ties take the first session id', () => {
  const sessions = new Map([
    ['b-session', [p('karl', 'Karl B', at(0))]],
    ['a-session', [p('karl', 'Karl A', at(0))]],
    ['c-session', [p('karl', 'Karl C', at(9))]],
  ]);
  assert.equal(projectPeople(sessions)[0].name, 'Karl A');
});

test('me, in no session yet, comes last on my own computer; once in a session, at my place', () => {
  const sessions = new Map([['s1', [p('karl', 'Karl', at(0)), p('tobias', 'Tobias', at(1))]]]);
  const mine = projectPeople(sessions, PROJECT_PEOPLE_MAX, { id: 'ann', name: 'Ann' });
  assert.deepEqual(pairs(mine), [['karl', 0], ['tobias', 1], ['ann', 2]]);
  assert.equal(mine[2].firstJoined, null);
  const joined = projectPeople(sessions, PROJECT_PEOPLE_MAX, { id: 'karl', name: 'Karl' });
  assert.deepEqual(pairs(joined), [['karl', 0], ['tobias', 1]]);
});

test('beyond the cap, no colour; names are cleaned and cut; bad ids are skipped', () => {
  const many = new Map([['s1', Array.from({ length: 5 }, (_, i) => p(`p${i}`, `P${i}`, at(i)))]]);
  assert.deepEqual(pairs(projectPeople(many, 3)), [['p0', 0], ['p1', 1], ['p2', 2], ['p3', null], ['p4', null]]);
  const odd = new Map([['s1', [
    p('karl', `K\u0000a\u007fr\u0085l${'x'.repeat(10000)}`, at(0)), p('Bad Id', 'X', at(1)), p('nameless', '', at(2)), null,
  ]]]);
  const list = projectPeople(odd);
  assert.deepEqual(list.map((x) => x.id), ['karl', 'nameless']);
  assert.equal(Array.from(list[0].name).length, NAME_MAX);
  assert.ok(list[0].name.startsWith('K a r l'));
  assert.equal(list[1].name, 'nameless');
});

test('colourMap', () => {
  const list = projectPeople(new Map([['s1', [p('karl', 'Karl', at(0)), p('tobias', 'Tobias', at(1))]]]));
  assert.deepEqual([...colourMap(list)], [['karl', 0], ['tobias', 1]]);
});

test('cleanText and isIsoTime', () => {
  assert.equal(cleanText('  a\r\n\tb\u0000\u0000c  ', 100), 'a b c');
  assert.equal(cleanText('😀😀😀', 2), '😀😀');
  assert.equal(cleanText(undefined, 5), '');
  assert.equal(isIsoTime('2026-12-10T10:00:00.000Z'), true);
  assert.equal(isIsoTime('2026-12-10T10:00:00Z'), true);
  for (const bad of ['2026-12-10', '2026-13-45T10:00:00Z', 'yesterday', null, 5]) assert.equal(isIsoTime(bad), false, String(bad));
});

test('a hand-edited people file means the same whichever way it was read (K2)', () => {
  const files = {
    karl: { id: 'karl', name: 'Karl', joinedAt: at(0) },
    odd: { id: 'odd', name: 12345, joinedAt: 'March 3, 2026' },   // Date.parse reads it; not ISO
    long: { id: 'long', name: `L${'o'.repeat(9999)}`, joinedAt: at(1) },
    bare: { id: 'bare' },   // neither key: the read of other sessions (git grep) never sees it
  };
  // The active session's shape: each file parsed whole, its base name as the id (store.readSnapshot).
  const snapshot = Object.entries(files).map(([id, v]) => ({ ...JSON.parse(JSON.stringify(v)), id }));
  // sessionPeople's shape: the lines `git grep` prints for the same files, read as the store reads them.
  const tip = 'c'.repeat(40);
  const text = `${Object.entries(files).flatMap(([id, v]) => JSON.stringify(v, null, 2).split('\n')
    .filter((l) => /^ {2}"(name|joinedAt)": /.test(l)).map((l) => `${tip}:people/${id}.json\0${l}`)).join('\n')}\n`;
  const grepped = peopleIn(parseDataGrep(text).get(tip));
  // The same records (each read keeps its own order, which the colours do not depend on).
  const byId = (list) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
  assert.deepEqual(byId(snapshotPeople(snapshot)), byId(grepped));
  const fromSnapshot = projectPeople(new Map([['s1', snapshotPeople(snapshot)]]));
  assert.deepEqual(fromSnapshot, projectPeople(new Map([['s1', grepped]])));
  assert.deepEqual(pairs(fromSnapshot), [['karl', 0], ['long', 1], ['odd', 2]]);
  assert.deepEqual(fromSnapshot[2], { id: 'odd', name: 'odd', firstJoined: null, colour: 2 });
  assert.equal(Array.from(fromSnapshot[1].name).length, NAME_MAX);
  // projectPeople applies the same rule to whatever it is given.
  assert.deepEqual(projectPeople(new Map([['s1', snapshot.filter((p) => p.id !== 'bare')]])), fromSnapshot);
});

test('personRecord: one rule for a people record', () => {
  assert.deepEqual(personRecord({ id: 'ann', name: ' A\u0000nn ', joinedAt: at(2) }), { id: 'ann', name: 'A nn', joinedAt: at(2) });
  assert.deepEqual(personRecord({ id: 'ann', name: null, joinedAt: '2026-12-10' }), { id: 'ann', name: 'ann', joinedAt: null });
  assert.equal(personRecord({ id: 'Bad Id', name: 'X' }), null);
  assert.equal(personRecord(null), null);
});
