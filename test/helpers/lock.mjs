// What the two files with tests of src/lock.mjs share (lock.test.mjs, lock-errors.test.mjs).
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ConflabError } from '../../src/errors.mjs';
import { ALREADY_RUNNING } from '../../src/lock.mjs';

// The number of a program that is gone. Not that of one that has just ended: Windows soon gives it to the next
// program, and then the lock counts as held. No system gives out one as high as this.
export const DEAD_PID = 2 ** 31 - 4;
export const refusedRunning = (err) => {
  assert.ok(err instanceof ConflabError, String(err?.stack ?? err));
  assert.equal(err.code, 'already-running');
  assert.equal(err.message, ALREADY_RUNNING);
  return true;
};
// The temp files of the lock that are still next to it.
export const leftoversOf = async (file) => (await fsp.readdir(path.dirname(file))).filter((n) => n.startsWith('running.json.'));
