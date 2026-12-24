// The lock that keeps one Conflab per clone (src/lock.mjs), on its own. launch.test.mjs covers it
// through launch(), lock-errors.test.mjs the lock file that cannot be read or written.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { makeWorld } from './helpers/world.mjs';
import { DEAD_PID, leftoversOf, refusedRunning } from './helpers/lock.mjs';
import { takeLock, lockPath, STARTING_MS } from '../src/lock.mjs';

let world;
let root;
let file;
before(async () => {
  world = await makeWorld(['Karl']);
  [root] = world.clones;
  file = await lockPath(root);
  await fsp.mkdir(path.dirname(file), { recursive: true });
});
after(async () => { await world.cleanup(); });

const read = async () => JSON.parse(await fsp.readFile(file, 'utf8'));
const leftovers = () => leftoversOf(file);

test('a start may take up to two minutes before its port is known: STARTING_MS', () => {
  assert.equal(STARTING_MS, 120000);
});

test('a start still without a port after 31 seconds keeps its lock; after STARTING_MS it is stale', async () => {
  const first = await takeLock(root, { now: () => Date.now() - 31000 });
  await assert.rejects(takeLock(root), refusedRunning);
  await first.release();
  const old = await takeLock(root, { now: () => Date.now() - STARTING_MS - 1000 });
  const second = await takeLock(root);
  assert.equal((await read()).pid, process.pid);
  await assert.rejects(old.setPort(5555), refusedRunning);
  await second.release();
  assert.deepEqual(await leftovers(), []);
});

test('the lock of a program that has just ended is replaced', async () => {
  // Its number may be taken again at once (Windows), and then the lock counts as held: a few tries.
  for (let left = 5; ; left -= 1) {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await once(child, 'exit');
    await fsp.writeFile(file, JSON.stringify({ pid: child.pid, port: null, startedAt: new Date().toISOString() }));
    const lock = await takeLock(root).catch((err) => { if (!left) throw err; return refusedRunning(err) && null; });
    if (!lock) continue;
    assert.equal((await read()).pid, process.pid);
    await lock.release();
    return;
  }
});

const STARTS = 6;
// Many starts at once on one stale lock, many times over. Each start's first look at the lock is
// held until every start has had it, so all of them find the same stale lock before any replaces it.
test('starts that find the same stale lock: exactly one wins, every time', async () => {
  const realRead = fsp.readFile;
  let waiting = [];
  fsp.readFile = async (p, ...rest) => {
    const text = await realRead(p, ...rest);
    if (p === file && waiting !== null) {
      await new Promise((resolve) => {
        waiting.push(resolve);
        if (waiting.length === STARTS) { for (const go of waiting) go(); waiting = null; }
      });
    }
    return text;
  };
  try {
    for (let round = 0; round < 40; round++) {
      await fsp.writeFile(file, JSON.stringify({ pid: DEAD_PID, port: null, startedAt: new Date().toISOString() }));
      waiting = [];
      const results = await Promise.allSettled(Array.from({ length: STARTS }, () => takeLock(root)));
      const won = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
      // A loser may have been told "already running" only after the winner had the lock.
      const held = [];
      for (const lock of won) held.push(await lock.setPort(5000 + round).then(() => lock, () => null));
      const holders = held.filter(Boolean);
      assert.equal(won.length, 1, `round ${round}: ${won.length} starts took the lock`);
      assert.equal(holders.length, 1);
      for (const r of results) if (r.status === 'rejected') refusedRunning(r.reason);
      assert.equal((await read()).port, 5000 + round, 'the winner holds the lock');
      await holders[0].release();
    }
  } finally {
    fsp.readFile = realRead;
  }
  assert.deepEqual(await leftovers(), []);
});

test('a start that read the stale lock and gets its claim only after the winner is done does not replace the winner', async () => {
  await fsp.writeFile(file, JSON.stringify({ pid: DEAD_PID, port: null, startedAt: new Date().toISOString() }));
  const realRead = fsp.readFile;
  let blocked;
  const isBlocked = new Promise((resolve) => { blocked = resolve; });
  let go;
  const gate = new Promise((resolve) => { go = resolve; });
  let first = true;
  fsp.readFile = async (p, ...rest) => {
    const text = await realRead(p, ...rest);
    if (p === file && first) {
      first = false;
      blocked();
      await gate;   // holding the stale text
    }
    return text;
  };
  let late;
  let winner;
  try {
    late = takeLock(root).then((lock) => lock, (err) => err);
    await isBlocked;
    winner = await takeLock(root);   // claims, replaces, and lets go of its claim
    go();
    const result = await late;
    refusedRunning(result);
    await winner.setPort(6001);
    assert.equal((await read()).port, 6001, 'the winner still holds the lock');
  } finally {
    go();
    fsp.readFile = realRead;
    await winner?.release();
  }
  assert.deepEqual(await leftovers(), []);
});

test('setPort on a lock another start has taken over fails with already-running and leaves that lock alone', async () => {
  const mine = await takeLock(root);
  const theirs = JSON.stringify({ pid: process.pid, port: null, startedAt: new Date(Date.now() + 5).toISOString() });
  await fsp.writeFile(file, theirs);
  await assert.rejects(mine.setPort(5555), refusedRunning);
  assert.equal(await fsp.readFile(file, 'utf8'), theirs);
  await mine.release();
  assert.equal(await fsp.readFile(file, 'utf8'), theirs, 'release leaves another start\'s lock alone');
  await fsp.rm(file);
});

test('when the tries are used up the start is refused with already-running, not a raw EEXIST', async () => {
  await fsp.writeFile(file, JSON.stringify({ pid: DEAD_PID, port: null, startedAt: new Date().toISOString() }));
  // Another start is replacing this stale lock and never finishes: its claim stays.
  const seen = await fsp.readFile(file, 'utf8');
  const claim = `${file}.${createHash('sha256').update(seen).digest('hex').slice(0, 12)}.claim`;
  await fsp.writeFile(claim, '');
  try {
    await assert.rejects(takeLock(root), refusedRunning);
  } finally {
    await fsp.rm(claim, { force: true });
    await fsp.rm(file, { force: true });
  }
});

test('leftover temp files of the lock older than two minutes are removed when the lock is taken; others are kept', async () => {
  const dir = path.dirname(file);
  const old = new Date(Date.now() - 3 * 60000);
  const names = {
    oldTmp: `running.json.${process.pid}.0123456789ab.tmp`,
    oldClaim: 'running.json.ba9876543210.claim',
    newTmp: `running.json.${process.pid}.aaaaaaaaaaaa.tmp`,
    other: 'running.json.notes',
    local: 'local.json.123.abcdefabcdef.tmp',
  };
  for (const n of Object.values(names)) await fsp.writeFile(path.join(dir, n), '');
  for (const n of [names.oldTmp, names.oldClaim, names.other, names.local]) await fsp.utimes(path.join(dir, n), old, old);
  const lock = await takeLock(root);
  const left = await fsp.readdir(dir);
  assert.equal(left.includes(names.oldTmp), false);
  assert.equal(left.includes(names.oldClaim), false);
  assert.equal(left.includes(names.newTmp), true, 'a young one may belong to a start under way');
  assert.equal(left.includes(names.other), true, 'only names of the lock\'s own temp files');
  assert.equal(left.includes(names.local), true);
  await lock.release();
  for (const n of [names.newTmp, names.other, names.local]) await fsp.rm(path.join(dir, n));
});
