// The lock that keeps one Conflab per clone, when its file or folder cannot be read or written for a moment or
// at all (lock.test.mjs has the rest).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { makeWorld } from './helpers/world.mjs';
import { DEAD_PID, leftoversOf, refusedRunning } from './helpers/lock.mjs';
import { ConflabError } from '../src/errors.mjs';
import { takeLock, lockPath, LOCK_WRITE } from '../src/lock.mjs';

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

const exists = (p) => fsp.access(p).then(() => true, () => false);
const read = async () => JSON.parse(await fsp.readFile(file, 'utf8'));
const fault = (code) => Object.assign(new Error(`${code}: operation failed`), { code });
const leftovers = () => leftoversOf(file);

// Windows: a scanner or another program may hold the lock file for a moment. None of these ran on
// Windows; the failing calls are put in as Windows reports them.
test('a lock read that fails with EBUSY, EPERM or EACCES for a while is read again; setPort still works', async () => {
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    const lock = await takeLock(root);
    const realRead = fsp.readFile;
    let failures = 4;
    fsp.readFile = async (p, ...rest) => {
      if (p === file && failures > 0) { failures -= 1; throw fault(code); }
      return realRead(p, ...rest);
    };
    try {
      await lock.setPort(7000);
    } finally {
      fsp.readFile = realRead;
    }
    assert.equal(failures, 0);
    assert.equal((await read()).port, 7000, code);
    await lock.release();
    assert.equal(await exists(file), false, `${code}: released`);
  }
});

// The lock file failing to read with `code` for the next `times` reads (Infinity: always).
function failReads(code, times) {
  const realRead = fsp.readFile;
  let left = times;
  fsp.readFile = async (p, ...rest) => {
    if (p === file && left > 0) { left -= 1; throw fault(code); }
    return realRead(p, ...rest);
  };
  return { restore: () => { fsp.readFile = realRead; }, left: () => left };
}
const isLockWrite = (err) => {
  assert.ok(err instanceof ConflabError, String(err?.stack ?? err));
  assert.equal(err.code, 'lock-write');
  assert.equal(err.message, LOCK_WRITE);
  return true;
};

test('a lock read is tried ten times: nine failures then a read work, ten failures make it unreadable', async () => {
  const lock = await takeLock(root);
  let f = failReads('EBUSY', 9);
  try {
    await lock.setPort(7003);
  } finally { f.restore(); }
  assert.equal(f.left(), 0);
  assert.equal((await read()).port, 7003, 'nine failed reads, then read: it is mine');
  f = failReads('EBUSY', 10);
  try {
    await assert.rejects(lock.setPort(7004), isLockWrite);
  } finally { f.restore(); }
  assert.equal(f.left(), 0);
  assert.equal((await read()).port, 7003, 'unreadable after ten reads: not written over');
  await lock.release();
  assert.equal(await exists(file), false);
});

test('a lock that cannot be read at all is never written over: setPort fails with lock-write, release leaves it', async () => {
  const lock = await takeLock(root);
  const before = await fsp.readFile(file, 'utf8');
  const f = failReads('EBUSY', Infinity);
  try {
    await assert.rejects(lock.setPort(7001), isLockWrite);
    await lock.release();
  } finally { f.restore(); }
  assert.equal(await fsp.readFile(file, 'utf8'), before, 'not written over');
  assert.equal(await exists(file), true, 'not removed without knowing it is this start\'s');
  await fsp.rm(file);
});

test('a lock that cannot be read is never replaced: takeLock stops with lock-write within 3 seconds', async () => {
  for (const owner of ['live', 'gone']) {
    const pid = owner === 'live' ? process.pid : DEAD_PID;
    const text = JSON.stringify({ pid, port: null, startedAt: new Date().toISOString() });
    await fsp.writeFile(file, text);
    // A claim on that lock is already there, as left by another start.
    const claim = `${file}.${createHash('sha256').update(text).digest('hex').slice(0, 12)}.claim`;
    await fsp.writeFile(claim, '');
    const f = failReads('EBUSY', Infinity);
    const started = Date.now();
    try {
      await assert.rejects(takeLock(root), isLockWrite);
    } finally { f.restore(); }
    assert.ok(Date.now() - started < 3000, `${owner}: gave up after ${Date.now() - started} ms`);
    assert.equal(await fsp.readFile(file, 'utf8'), text, `${owner}: not replaced`);
    await fsp.rm(claim);
    await fsp.rm(file);
  }
});

test('a lock create that fails with EPERM or EACCES and no lock there ends as lock-write after its waits', async () => {
  for (const code of ['EPERM', 'EACCES']) {
    const realWrite = fsp.writeFile;
    let creates = 0;
    fsp.writeFile = async (p, ...rest) => {
      if (p === file && rest[1]?.flag === 'wx') { creates += 1; throw fault(code); }
      return realWrite(p, ...rest);
    };
    const started = Date.now();
    try {
      await assert.rejects(takeLock(root), isLockWrite);
    } finally {
      fsp.writeFile = realWrite;
    }
    const took = Date.now() - started;
    assert.ok(creates > 1, `${code}: tried again`);
    assert.ok(took >= 500 && took < 3000, `${code}: waited between tries (${took} ms)`);
  }
  assert.equal(await exists(file), false);
});

test('a lock create that fails with EBUSY counts as "there": a live lock refuses, a free one is taken on a later try', async () => {
  const realWrite = fsp.writeFile;
  let busy = 0;
  fsp.writeFile = async (p, ...rest) => {
    if (p === file && rest[1]?.flag === 'wx' && busy > 0) { busy -= 1; throw fault('EBUSY'); }
    return realWrite(p, ...rest);
  };
  try {
    const live = JSON.stringify({ pid: process.pid, port: null, startedAt: new Date().toISOString() });
    await fsp.writeFile(file, live);
    busy = 1;
    await assert.rejects(takeLock(root), refusedRunning);
    assert.equal(await fsp.readFile(file, 'utf8'), live);
    await fsp.rm(file);
    busy = 2;
    const lock = await takeLock(root);
    assert.equal(busy, 0);
    assert.equal((await read()).pid, process.pid);
    await lock.release();
  } finally {
    fsp.writeFile = realWrite;
  }
});

test('a lock folder that cannot be written to ends as lock-write, never already-running', { skip: process.platform === 'win32' && 'chmod does not make a folder read-only on Windows' }, async () => {
  const dir = path.dirname(file);
  await fsp.rm(file, { force: true });
  await fsp.chmod(dir, 0o555);
  try {
    await assert.rejects(takeLock(root), isLockWrite);
  } finally {
    await fsp.chmod(dir, 0o755);
  }
  assert.equal(await exists(file), false);
});

test('a lock that cannot be renamed into place: a plain lock-write error, not a raw one', async () => {
  const realRename = fsp.rename;
  const failRename = () => {
    fsp.rename = async (from, to) => {
      if (to === file) throw fault('EPERM');
      return realRename(from, to);
    };
  };
  try {
    // Replacing a stale lock.
    await fsp.writeFile(file, JSON.stringify({ pid: DEAD_PID, port: null, startedAt: new Date().toISOString() }));
    failRename();
    await assert.rejects(takeLock(root), isLockWrite);
    fsp.rename = realRename;
    await fsp.rm(file);
    // Writing the port.
    const lock = await takeLock(root);
    failRename();
    await assert.rejects(lock.setPort(7002), isLockWrite);
    fsp.rename = realRename;
    await lock.release();
  } finally {
    fsp.rename = realRename;
  }
  assert.equal(LOCK_WRITE, 'Conflab could not write its lock file in this project\'s .git folder. Close other programs '
    + 'that are using the folder and try again.');
  assert.deepEqual(await leftovers(), []);
});

const staleText = () => JSON.stringify({ pid: DEAD_PID, port: null, startedAt: new Date().toISOString() });

test('a stale lock in a lock folder that cannot be written to ends as lock-write, never already-running', { skip: process.platform === 'win32' && 'chmod does not make a folder read-only on Windows' }, async () => {
  const dir = path.dirname(file);
  const text = staleText();
  await fsp.writeFile(file, text);
  await fsp.chmod(dir, 0o555);
  try {
    await assert.rejects(takeLock(root), isLockWrite);
  } finally {
    await fsp.chmod(dir, 0o755);
  }
  assert.equal(await fsp.readFile(file, 'utf8'), text, 'not replaced');
  await fsp.rm(file);
  assert.deepEqual(await leftovers(), []);
});

test('a claim on a stale lock that fails with EPERM, EACCES or EBUSY is kept as the create error: lock-write', async () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const text = staleText();
    await fsp.writeFile(file, text);
    const realWrite = fsp.writeFile;
    let claims = 0;
    fsp.writeFile = async (p, ...rest) => {
      if (String(p).endsWith('.claim') && rest[1]?.flag === 'wx') { claims += 1; throw fault(code); }
      return realWrite(p, ...rest);
    };
    try {
      await assert.rejects(takeLock(root), isLockWrite, code);
    } finally {
      fsp.writeFile = realWrite;
    }
    assert.ok(claims > 0, `${code}: a claim was tried`);
    assert.equal(await fsp.readFile(file, 'utf8'), text, `${code}: not replaced`);
    await fsp.rm(file);
  }
  assert.deepEqual(await leftovers(), []);
});

test('a lock folder that cannot be made ends as lock-write', async () => {
  const realMkdir = fsp.mkdir;
  fsp.mkdir = async (p, ...rest) => {
    if (p === path.dirname(file)) throw fault('EACCES');
    return realMkdir(p, ...rest);
  };
  try {
    await assert.rejects(takeLock(root), isLockWrite);
  } finally {
    fsp.mkdir = realMkdir;
  }
});

test('a zero-byte stale lock whose second read fails is not replaced', async () => {
  await fsp.writeFile(file, '');
  const realRead = fsp.readFile;
  let reads = 0;
  fsp.readFile = async (p, ...rest) => {
    if (p === file && ++reads > 1) throw fault('EBUSY');
    return realRead(p, ...rest);
  };
  try {
    await assert.rejects(takeLock(root), isLockWrite);
  } finally {
    fsp.readFile = realRead;
  }
  assert.ok(reads > 1, 'read again before replacing');
  assert.equal(await fsp.readFile(file, 'utf8'), '', 'not replaced');
  await fsp.rm(file);
  assert.deepEqual(await leftovers(), []);
});
