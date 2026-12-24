// How the suite is shared out when several rented computers run it (test/windows/parts.mjs): every part runs
// exactly once, whatever each of them works out by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { minutesOf, ownNames, partNames } from './windows/parts.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const all = partNames(root, true);
const shares = (names, computers, only) => Array.from({ length: computers }, (_, computer) => ownNames(names, { only, computer, computers }));
const sum = (names) => names.reduce((n, name) => n + minutesOf(name), 0);

test('every test file, the desktop tests and git-start run exactly once', () => {
  const files = fs.readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.test.mjs')).map((f) => f.replace('.test.mjs', ''));
  assert.ok(files.includes('windows-parts'));
  for (const computers of [1, 2, 3, 4, 100]) {
    // Another order of the same files changes nothing.
    const own = shares(all, computers).map((names, i) => { assert.deepEqual(names, shares([...all].reverse(), computers)[i]); return names; });
    assert.deepEqual(own.flat().sort(), [...files, 'desktop', 'git-start'].sort(), `${computers} computers`);
  }
});

test('three computers have about the same to do, and what runs alone comes first', () => {
  const own = shares(all, 3);
  const minutes = own.map(sum);
  assert.ok(Math.max(...minutes) - Math.min(...minutes) < 5, String(minutes));
  for (const names of own) assert.ok(!names.includes('git-start') || names[0] === 'git-start');
  // A new file is not taken for a short one.
  assert.ok(minutesOf('a new one') > 2);
});

test('with `only` the first does those and the others nothing; a wrong name is said', () => {
  for (const only of ['page lock-errors', 'lock-errors.test.mjs, page', 'page page lock-errors']) assert.deepEqual(shares(all, 3, only).map((n) => n.sort()), [['lock-errors', 'page'], [], []]);
  assert.deepEqual(shares(all, 3, '<nil>'), shares(all, 3));
  assert.throws(() => shares(all, 3, 'page pge'), /No such part: pge\. There are: .*page/);
  assert.throws(() => ownNames(all, { computer: 3, computers: 3 }), /no computer 3 of 3/);
});
