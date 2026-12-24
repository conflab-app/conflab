import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DAY_MS, HOUR_MS, watchUpdates } from '../lib/updates.mjs';
import * as release from '../../src/update.mjs';

const NEW = release.releaseOf('v0.3.1');
const NOON = Date.parse('2026-12-22T12:00:00Z');

// The app's side of the update line, with a clock and an answer the test sets. start() is a
// start of the app: what the file holds, read anew. The newest timer waits in `timer`.
async function setUp(t, { saved } = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-updates-'));
  const started = [];
  const written = () => Promise.all(started.map((updates) => updates.idle()));
  t.after(async () => { await written(); await fsp.rm(dir, { recursive: true, force: true }); });
  const world = { file: path.join(dir, 'data', 'updates.json'), now: NOON, answer: NEW, asked: 0, changes: [], timer: null };
  if (saved !== undefined) {
    await fsp.mkdir(path.dirname(world.file));
    await fsp.writeFile(world.file, typeof saved === 'string' ? saved : JSON.stringify(saved));
  }
  world.start = async ({ current = '0.2.2', packaged = true } = {}) => {
    await written();
    const updates = watchUpdates({
      file: world.file, current, packaged, now: () => world.now,
      later: (fn, ms) => { world.timer = { fn, ms }; },
      release: { ...release, newestRelease: async (options) => { world.asked += 1; assert.deepEqual(options, { current }); return world.answer; } },
      onChange: () => world.changes.push(updates.shown()?.version ?? null),
    });
    await updates.load();
    started.push(updates);
    return updates;
  };
  world.saved = async (updates) => { await updates.idle(); return JSON.parse(await fsp.readFile(world.file, 'utf8')); };
  return world;
}

test('a newer version is shown, kept in the file, and shown again at the next start without asking', async (t) => {
  const world = await setUp(t);
  const updates = await world.start();
  assert.equal(updates.auto, true);
  assert.equal(updates.shown(), null);
  await updates.check();
  assert.deepEqual(updates.shown(), NEW);
  assert.deepEqual(world.changes, ['0.3.1']);
  assert.deepEqual(await world.saved(updates), { auto: true, checkedAt: NOON, answered: true, latest: NEW, dismissed: null });
  assert.deepEqual((await fsp.readdir(path.dirname(world.file))), ['updates.json'], 'no temporary file is left');

  const again = await world.start();
  assert.deepEqual(again.shown(), NEW);
  await again.check();
  assert.equal(world.asked, 1);
});

test('at most once in 24 hours, a check that found nothing included', async (t) => {
  const world = await setUp(t);
  world.answer = null;
  const updates = await world.start();
  await updates.check();
  await updates.check();
  world.now = NOON + DAY_MS - 1;
  await updates.check();
  await (await world.start()).check();
  assert.equal(world.asked, 1);
  assert.deepEqual(world.changes, []);
  world.now = NOON + DAY_MS;
  await updates.check();
  assert.equal(world.asked, 2);
  assert.equal(world.timer, null, 'an answer is never followed by a try of its own');
});

test('no answer: the line stays, and it is tried again after an hour, while the app is open or at a later start', async (t) => {
  const world = await setUp(t);
  await (await world.start()).check();
  world.now += DAY_MS;
  world.answer = undefined;
  const updates = await world.start();
  await updates.check();
  assert.equal(world.asked, 2);
  assert.deepEqual(updates.shown(), NEW);
  assert.deepEqual(world.changes, ['0.3.1'], 'the line did not go away in between');
  assert.equal(world.timer.ms, HOUR_MS);

  // A start within the hour asks nothing, and waits for what is left of it.
  world.now += HOUR_MS - 1000;
  const later = await world.start();
  await later.check();
  assert.equal(world.asked, 2);
  assert.equal(world.timer.ms, 1000);
  // Still no answer: another hour. Then one that says the repository is gone: the line goes too.
  world.now += 1000;
  await world.timer.fn();
  assert.equal(world.asked, 3);
  assert.equal(world.timer.ms, HOUR_MS);
  assert.deepEqual(later.shown(), NEW);
  world.now += HOUR_MS;
  world.answer = null;
  const { fn } = world.timer;
  world.timer = null;
  await fn();
  assert.equal(world.asked, 4);
  assert.equal(later.shown(), null);
  assert.equal(world.timer, null);
  world.now += DAY_MS - 1;
  await later.check();
  assert.equal(world.asked, 4, 'that answer counts for the day');
});

test('no answer, then switched off: the hour passes without a request', async (t) => {
  const world = await setUp(t);
  world.answer = undefined;
  const updates = await world.start();
  await updates.check();
  updates.setAuto(false);
  world.now += HOUR_MS;
  await world.timer.fn();
  assert.equal(world.asked, 1);
});

test('a clock set back: the wait starts anew by the clock as it is now, across starts', async (t) => {
  for (const [answered, wait] of [[true, DAY_MS], [false, HOUR_MS]]) {
    const world = await setUp(t, { saved: { checkedAt: NOON + 400 * DAY_MS, answered } });
    const updates = await world.start();
    await updates.check();
    assert.equal(world.asked, 0, 'the last request may be only minutes old');
    assert.equal((await world.saved(updates)).checkedAt, NOON);
    world.now = NOON + wait - 1;
    await (await world.start()).check();
    assert.equal(world.asked, 0);
    world.now = NOON + wait;
    await (await world.start()).check();
    assert.equal(world.asked, 1);
  }
});

test('switched off: no request and no line; switched on again: the line is back', async (t) => {
  const world = await setUp(t);
  const updates = await world.start();
  await updates.check();
  updates.setAuto(false);
  assert.equal(updates.shown(), null);
  assert.equal((await world.saved(updates)).auto, false);
  world.now += 2 * DAY_MS;
  const later = await world.start();
  assert.equal(later.auto, false);
  assert.equal(later.shown(), null);
  await later.check();
  assert.equal(world.asked, 1);
  later.setAuto(true);
  assert.deepEqual(later.shown(), NEW);
  assert.deepEqual(world.changes, ['0.3.1', null, '0.3.1']);
});

test('switched off while GitHub is being asked: the answer shows no line', async (t) => {
  const world = await setUp(t);
  const updates = await world.start();
  const checking = updates.check();
  updates.setAuto(false);
  await checking;
  assert.equal(updates.shown(), null);
  assert.deepEqual(world.changes, []);
});

test('a dismiss holds for the version shown, at later starts too, and not for a newer one', async (t) => {
  const world = await setUp(t);
  const updates = await world.start();
  await updates.check();
  for (const other of ['0.9.9', '', null, undefined, { version: '0.3.1' }]) updates.dismiss(other);
  assert.deepEqual(updates.shown(), NEW, 'only the version shown can be dismissed');
  updates.dismiss('0.3.1');
  assert.equal(updates.shown(), null);
  world.now += DAY_MS;
  const later = await world.start();
  await later.check();
  assert.equal(world.asked, 2);
  assert.equal(later.shown(), null);
  world.now += DAY_MS;
  world.answer = release.releaseOf('v0.3.2');
  await later.check();
  assert.equal(later.shown().version, '0.3.2');
});

test('no line once this copy is the version it named, or when the release has gone', async (t) => {
  const world = await setUp(t);
  await (await world.start()).check();
  assert.equal((await world.start({ current: '0.3.1' })).shown(), null);
  world.now += DAY_MS;
  world.answer = null;
  const updates = await world.start();
  await updates.check();
  assert.equal(updates.shown(), null);
});

test('the app run from source never asks', async (t) => {
  const world = await setUp(t);
  await (await world.start({ packaged: false })).check();
  assert.equal(world.asked, 0);
});

test('a damaged file, or one somebody changed: the defaults, and never an address from it', async (t) => {
  const evil = { version: '9.0.0', url: 'https://evil.example/releases/tag/v9.0.0' };
  for (const saved of ['', '{', 'null', '[]', '7', { auto: 'no', checkedAt: 'x', latest: 7, dismissed: {} }, { latest: { url: 'v9.0.0/../evil' } }]) {
    const world = await setUp(t, { saved });
    const updates = await world.start();
    assert.equal(updates.auto, true);
    assert.equal(updates.shown(), null);
    await updates.check();
    assert.equal(world.asked, 1);
    assert.deepEqual(updates.shown(), NEW);
  }
  const world = await setUp(t, { saved: { latest: evil } });
  assert.deepEqual((await world.start()).shown(), release.releaseOf('v9.0.0'));
});

test('a file that cannot be written: the line works all the same', async (t) => {
  const world = await setUp(t);
  await fsp.writeFile(path.dirname(world.file), 'a file where the folder should be');
  const updates = await world.start();
  await updates.check();
  assert.deepEqual(updates.shown(), NEW);
});
