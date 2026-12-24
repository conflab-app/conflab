// One Conflab per clone. Two Conflabs on one clone (the command and the desktop app, or two
// commands) would both act for the same person on the same folder. The lock is a file next to
// local.json (<git dir>/conflab/running.json) holding { pid, port, startedAt }: nothing personal.
// It is made with 'wx', so of two starts at the same moment only one gets it. A lock whose
// Conflab is gone (a crash) is replaced by the next start: a whole new lock is renamed over it,
// by the one start that holds the claim on that stale lock (another 'wx' file), so of two starts
// that find the same stale lock only one replaces it.
import { createHash, randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { gitDir } from './git.mjs';
import { renameWithRetry } from './local.mjs';

const CONNECT_MS = 500;
// A lock without a port yet is a Conflab still starting, for at most this long: as long as the
// desktop app waits for a start (START_TIMEOUT_MS in desktop/lib/hosts.mjs). A crash is caught
// sooner by the pid check.
export const STARTING_MS = 120000;
const TRIES = 50;
const WAIT_MS = 20;
// Temp and claim files of the lock (tmpName, claimName) left by a crash are removed after this.
const LEFTOVER_MS = 120000;
const LEFTOVER = /^running\.json\.(?:\d+\.[0-9a-f]{12}\.tmp|[0-9a-f]{12}\.claim)$/;
// Windows: a scanner or another program may hold the lock file for a moment. Reads failing so
// are tried again READ_TRIES times, READ_WAIT_MS apart; a create failing so counts as "there".
const BUSY = ['EBUSY', 'EPERM', 'EACCES'];
const READ_TRIES = 10;
const READ_WAIT_MS = 50;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const tmpName = (file) => `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
const claimName = (file, seen) => `${file}.${createHash('sha256').update(seen).digest('hex').slice(0, 12)}.claim`;

export const LOCK_WRITE = "Conflab could not write its lock file in this project's .git folder. Close other programs "
  + 'that are using the folder and try again.';

export const ALREADY_RUNNING = 'Conflab is already running for this folder. Use the Conflab that is already open '
  + '(a Conflab window, or the terminal window that says "Conflab is running"), or close it first.';

export async function lockPath(root) {
  return path.join(await gitDir(root), 'conflab', 'running.json');
}

// No error, or EPERM (it runs, as another user), means the process exists.
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

// Whether something on this computer accepts a connection on `port` within CONNECT_MS.
function accepts(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (ok) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), CONNECT_MS);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

const isPort = (p) => Number.isInteger(p) && p > 0 && p <= 65535;

// A lock as read from disk, or null when it is not one (garbage).
function parse(text) {
  let v;
  try { v = JSON.parse(text); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v) || !Number.isInteger(v.pid) || v.pid <= 0) return null;
  return v;
}

// Live: its process runs and its server answers; or, with no port yet, it is still starting.
async function isLive(lock, nowMs) {
  if (!lock || !pidAlive(lock.pid)) return false;
  if (isPort(lock.port)) return accepts(lock.port);
  const age = nowMs - Date.parse(lock.startedAt);
  return lock.port == null && Math.abs(age) < STARTING_MS;
}

// A complete lock written to a temp file in the same folder and renamed over `file`. Failing (on
// Windows, a program holding the folder past renameWithRetry's tries): ConflabError 'lock-write'.
async function writeOver(file, value) {
  const tmp = tmpName(file);
  try {
    await fsp.writeFile(tmp, `${JSON.stringify(value)}\n`, 'utf8');
    await renameWithRetry(tmp, file);
  } catch (err) {
    throw lockWrite(err);
  } finally {
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

const lockWrite = (err) => new ConflabError('lock-write', LOCK_WRITE, { code: err?.code ?? null });

// The lock file's text; null when there is none; UNREADABLE when it cannot be read even after
// READ_TRIES tries: such a lock is never replaced or written over (lock-write instead).
const UNREADABLE = Symbol('unreadable');
async function readLock(file) {
  for (let i = 0; ; i++) {
    try {
      return await fsp.readFile(file, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      if (!BUSY.includes(err?.code) || i >= READ_TRIES - 1) return UNREADABLE;
      await sleep(READ_WAIT_MS);
    }
  }
}

// Whose the lock is: 'mine' (same pid and startedAt), 'other' (read, and naming someone else; or
// still gone after a few reads, as a rename on Windows can leave it for a moment), or 'unknown'
// (it could not be read): never taken as someone else's, or as mine, from a read error alone.
async function owner(file, mine) {
  for (let i = 0; ; i++) {
    const text = await readLock(file);
    if (text === UNREADABLE) return 'unknown';
    if (text === null && i < 3) { await sleep(WAIT_MS); continue; }
    const held = parse(text ?? '');
    return held?.pid === mine.pid && held.startedAt === mine.startedAt ? 'mine' : 'other';
  }
}
const holds = async (file, mine) => (await owner(file, mine)) === 'mine';

// Replaces the stale lock whose text is `seen` with `mine`, when this start gets the claim on it
// and the lock is still that one (read again, and readable). -> { mine, createError }: mine is true
// when the lock is now mine; createError is the claim's own create error when it failed with
// EPERM, EACCES or EBUSY (another start replacing it, or a folder that cannot be written to:
// takeLock keeps it as its create error), else null.
async function replaceStale(file, seen, mine) {
  const claim = claimName(file, seen);
  try {
    await fsp.writeFile(claim, '', { flag: 'wx' });
  } catch (err) {
    if (err?.code === 'EEXIST') return { mine: false, createError: null };   // another start is replacing it
    if (BUSY.includes(err?.code)) return { mine: false, createError: err };
    throw err;
  }
  try {
    // replaced, removed, or unreadable meanwhile
    if (await readLock(file) !== seen) return { mine: false, createError: null };
    await writeOver(file, mine);
  } finally {
    await fsp.rm(claim, { force: true }).catch(() => {});
  }
  // written: unless it reads as someone else's, it is mine
  return { mine: (await owner(file, mine)) !== 'other', createError: null };
}

// Temp and claim files of the lock that a crash left, once they are older than LEFTOVER_MS.
async function removeLeftovers(dir, nowMs) {
  const names = await fsp.readdir(dir).catch(() => []);
  for (const name of names.filter((n) => LEFTOVER.test(n))) {
    const p = path.join(dir, name);
    const st = await fsp.lstat(p).catch(() => null);
    if (st?.isFile() && nowMs - st.mtimeMs > LEFTOVER_MS) await fsp.rm(p, { force: true }).catch(() => {});
  }
}

// Each lock this process takes has its own startedAt, so two starts in one process (tests) are
// told apart.
const stamps = new Set();
function stampOf(ms) {
  let t = ms;
  while (stamps.has(t)) t += 1;
  stamps.add(t);
  return new Date(t).toISOString();
}

// Takes the lock of the clone at `root`, or rejects with ConflabError 'already-running' (its
// detail carries the root), or 'lock-write' when the lock cannot be read, or its folder cannot be
// made or written to (a stale lock there included). Resolves with { setPort(port), release() }; only this lock's owner (same pid and
// startedAt) is ever changed or removed by them.
export async function takeLock(root, { now = () => Date.now() } = {}) {
  const file = await lockPath(root);
  const refused = () => new ConflabError('already-running', ALREADY_RUNNING, { root });
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
  } catch (err) {
    throw lockWrite(err);
  }
  await removeLeftovers(path.dirname(file), Date.now());
  const mine = { pid: process.pid, port: null, startedAt: stampOf(now()) };
  // The last create's error when it was not EEXIST: of the lock itself, or of the claim on a stale one.
  let createFailed = null;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    try {
      await fsp.writeFile(file, `${JSON.stringify(mine)}\n`, { encoding: 'utf8', flag: 'wx' });
      return ownLock(file, mine, refused);
    } catch (err) {
      // EPERM/EACCES/EBUSY on Windows: a lock deleted while still open somewhere, or held by a
      // scanner; or a folder that cannot be written to.
      if (err?.code !== 'EEXIST' && !BUSY.includes(err?.code)) throw err;
      createFailed = err?.code === 'EEXIST' ? null : err;
    }
    const seen = await readLock(file);
    if (seen === UNREADABLE) throw lockWrite(null);   // never replaced without reading it
    if (seen === null) {
      if (createFailed) await sleep(WAIT_MS);   // nothing there, yet it could not be made
      continue;
    }
    if (await isLive(parse(seen), now())) throw refused();
    const replaced = await replaceStale(file, seen, mine);
    if (replaced.mine) return ownLock(file, mine, refused);
    createFailed = replaced.createError ?? createFailed;
    await sleep(WAIT_MS);
  }
  throw createFailed ? lockWrite(createFailed) : refused();
}

function ownLock(file, mine, refused) {
  return {
    // Written to a temp file and renamed over the lock, so no one ever reads half a lock. A lock
    // that another start has taken over meanwhile (this start was judged gone) is not this
    // Conflab's any more: it must not run on without one. One that cannot be read is not written over.
    async setPort(port) {
      const whose = await owner(file, mine);
      if (whose === 'other') throw refused();
      if (whose === 'unknown') throw lockWrite(null);
      await writeOver(file, { ...mine, port });
    },
    async release() {
      if (await holds(file, mine)) await fsp.rm(file, { force: true });
    },
  };
}
