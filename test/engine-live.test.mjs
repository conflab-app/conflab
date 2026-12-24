// The engine: watching a turn live.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from '../src/git.mjs';
import { update } from '../src/store.mjs';
import * as rules from '../src/rules.mjs';
import { publish, liveRef, liveDir, read as readLiveRef } from '../src/live.mjs';
import { LIVE_CHARS, TRAIL_ITEMS } from '../src/trail.mjs';
import { setup, runs, has, until, gate, lastItem, startAll, ZED } from './helpers/engine.mjs';

// ---- the live view: a running turn, published and watched ------------------------------

// The live ref of session `id` as the remote lists it ('' for none); whether clone `root` holds
// what it fetched of it (only ever in a folder of the live view's own); and the live refs in
// clone `root`, of which there are never any.
const liveOnRemote = async (clone, id) => (await git(clone, ['ls-remote', 'origin', liveRef(id)])).stdout.trim();
const liveSha = async (clone, id) => (await liveOnRemote(clone, id)).split(/\s+/)[0] || null;
const liveHere = async (root, id) => fs.existsSync(await liveDir(root, 'read', id));
const liveRefsHere = async (root) => (await git(root, ['for-each-ref', '--format=%(refname)'])).stdout.split('\n').filter((r) => r.includes('conflab-live'));
// Longer than any wait after failed publishes.
const BACK_OFF = 30000;

// A hook on the shared repository for live refs only: while the file `refuse-delete` is in the
// remote, the next deletion is refused; while `hold` is, an update writes `held` and waits for
// `release`; while `hold-delete` is, the next deletion writes `held-delete`, waits for
// `release-delete`, then is refused. A wait ends after about a minute whatever happens, so a
// failed test leaves no shell behind (on Windows it would keep the test folder from going).
function liveHook(w) {
  fs.writeFileSync(path.join(w.world.remote, 'hooks', 'pre-receive'), `#!/bin/sh
wait_for() {
  i=0
  while [ ! -f "$1" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
}
while read old new ref; do
  case "$ref" in
    refs/conflab-live/*)
      case "$new" in
        *[!0]*)
          if [ -f hold ]; then
            : > held
            wait_for release
          fi;;
        *)
          if [ -f hold-delete ]; then rm -f hold-delete; : > held-delete; wait_for release-delete; echo refused >&2; exit 1; fi
          if [ -f refuse-delete ]; then rm -f refuse-delete; echo refused >&2; exit 1; fi;;
      esac;;
  esac
done
exit 0
`, { mode: 0o755 });
  return (name) => path.join(w.world.remote, name);
}

test('someone else can watch a turn while it runs, and the live ref is gone afterwards', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Live');
    const id = A.view().session.id;
    const rootB = w.world.clones[1];
    assert.equal(B.view().session.watch, null);
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.[1]?.out === 'one.txt', 'the live trail');
    assert.equal(await A.publishLive(), true);
    assert.equal(await A.publishLive(), false, 'nothing new to send');
    await B.tick();
    const watch = B.view().session.watch;
    assert.equal(watch.by, 'karl');
    assert.equal(watch.status, null);
    assert.equal(watch.at, w.now().toISOString());
    assert.deepEqual(watch.trail, [
      { k: 'note', text: 'About to run ls' },
      { k: 'step', label: 'Ran ls', out: 'one.txt', ended: true },
    ]);
    assert.equal(A.view().session.watch, null, 'the one running Claude does not watch');
    assert.notEqual(await liveOnRemote(rootB, id), '');
    assert.equal(await liveHere(rootB, id), true);
    assert.equal(fs.existsSync(await liveDir(w.world.clones[0], 'publish', id)), true);
    g.open();
    await A.idle();
    assert.equal(await liveOnRemote(rootB, id), '');
    assert.equal(fs.existsSync(await liveDir(w.world.clones[0], 'publish', id)), false, 'what was published goes with the turn');
    await B.tick();
    assert.equal(B.view().session.watch, null);
    assert.equal(lastItem(B).kind, 'reply');
    assert.equal(await liveHere(rootB, id), false, 'the viewer forgets what it fetched of a turn that ended');
    for (const root of w.world.clones) assert.deepEqual(await liveRefsHere(root), []);
  } finally { await w.close(); }
});

test('while Claude is quiet a sign of life goes out every 20 seconds, and the watcher dates each new snapshot by its own clock', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Quiet live');
    const rootB = w.world.clones[1];
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.[1]?.out === 'one.txt', 'the live trail');
    assert.equal(await A.publishLive(), true);
    const first = await liveSha(rootB, id);
    await B.tick();
    const seen = B.view().session.watch.seen;
    assert.equal(seen, w.now().toISOString());

    // Nothing new: nothing is sent before 20 s, and the watcher's `seen` stays where it was.
    w.now.advance(19999);
    assert.equal(await A.publishLive(), false, 'not yet');
    await B.tick();
    assert.equal(B.view().session.watch.seen, seen, 'nothing new was read');
    w.now.advance(1);
    assert.equal(await A.publishLive(), true, 'a sign of life');
    assert.notEqual(await liveSha(rootB, id), first);
    assert.equal(await A.publishLive(), false, 'one only');
    await B.tick();
    const watch = B.view().session.watch;
    assert.equal(watch.seen, w.now().toISOString(), 'read again, at this computer\'s time');
    assert.equal(watch.at, w.now().toISOString(), 'the same content with a new time');
    assert.deepEqual(watch.trail, [
      { k: 'note', text: 'About to run ls' },
      { k: 'step', label: 'Ran ls', out: 'one.txt', ended: true },
    ]);
    // Counted from the last publish, whatever it carried.
    w.now.advance(10000);
    assert.equal(await A.publishLive(), false);
    w.now.advance(10000);
    assert.equal(await A.publishLive(), true);

    g.open();
    await A.idle();
    w.now.advance(20000);
    assert.equal(await A.publishLive(), false, 'the beat stops with the turn');
    assert.equal(await liveOnRemote(rootB, id), '');
  } finally { await w.close(); }
});

test('with git older than 2.31 the live view is off in both directions, and the turn is saved as usual', async () => {
  const w = await setup();
  try {
    // Both computers on old git (as `git --version` prints it there).
    w.engines.splice(0, 2, w.engine(0, { gitVersion: 'git version 2.30.2' }), w.engine(1, { gitVersion: 'git version 2.25.1\n' }));
    const [A, B] = w.engines;
    const id = await startAll(w, 'Old git');
    const rootB = w.world.clones[1];
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.[1]?.out === 'one.txt', 'the live trail');
    assert.equal(await A.publishLive(), false, 'nothing is published');
    assert.equal(await liveOnRemote(rootB, id), '');
    // Someone on newer git could still publish a turn; this computer does not read it.
    const { seq } = lastItem(A);
    const { stint } = A.view().session;
    await publish(w.world.clones[0], id, { v: 1, promptSeq: seq, stint, by: 'karl', at: w.now().toISOString(), status: null, trail: [] }, null);
    await B.tick();
    assert.equal(B.view().session.watch, null);
    assert.equal(await liveHere(rootB, id), false, 'nothing fetched');
    g.open();
    await A.idle();
    assert.equal(lastItem(A).kind, 'reply');
    assert.equal(lastItem(A).error, '');
    assert.equal(lastItem(A).trail.length, 2);
    assert.notEqual(await liveOnRemote(rootB, id), '', 'and no removal was pushed');
    assert.equal(A.view().error, null);
    await B.tick();
    assert.equal(lastItem(B).kind, 'reply');
    assert.equal(B.view().error, null);
    for (const root of w.world.clones) assert.deepEqual(await liveRefsHere(root), []);
  } finally { await w.close(); }
});

test('a live snapshot is shown only when well-formed, for the prompt now waiting, from the person who sent it', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Untrusted live');
    const g = gate(w, 0);
    await A.sendPrompt('go');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    const { seq } = lastItem(A);
    const { stint } = A.view().session;
    // Pushed by hand, as anyone with access to the shared repository could.
    let parent = null;
    const shown = async (snapshot) => {
      parent = await publish(w.world.clones[0], id, snapshot, parent);
      await B.tick();
      return B.view().session.watch;
    };
    const good = { v: 1, promptSeq: seq, stint, by: 'karl', at: '2026-12-10T10:00:05.000Z', status: 'Retrying', trail: [{ k: 'note', text: 'ok' }] };
    // `seen` is this computer's own time of reading it, whatever the snapshot's `at` says.
    const seen = () => w.now().toISOString();
    assert.deepEqual(await shown(good), { by: 'karl', at: good.at, seen: seen(), status: 'Retrying', trail: [{ k: 'note', text: 'ok' }] });
    for (const bad of [
      { promptSeq: seq + 50 }, { promptSeq: String(seq) }, { stint: stint + 1 }, { stint: undefined }, { v: 2 }, { v: undefined },
      { by: 'tobias' }, { by: 'someone-else' }, { at: 'yesterday' }, { at: 7 }, { at: undefined },
      { status: { x: 1 } }, { status: 3 }, { trail: 'not a list' }, { trail: undefined },
    ]) {
      assert.equal(await shown({ ...good, ...bad }), null, JSON.stringify(bad));
    }
    // What is not well-formed is dropped; anything else in the object is left out.
    assert.deepEqual(await shown({
      ...good, extra: '<b>x</b>', status: 'x'.repeat(5000),
      trail: [{ k: 'note', text: { evil: 1 } }, { k: 'note', text: 'fine' }, 7, { k: 'step', label: 'Ran ls', html: '<b>x</b>' }],
    }), { by: 'karl', at: good.at, seen: seen(), status: 'x'.repeat(200), trail: [{ k: 'note', text: 'fine' }, { k: 'step', label: 'Ran ls' }] });

    // The reply arriving ends the watch, even though the ref is still on the remote (Karl's
    // engine never published it, so it does not remove it): first through an action that
    // reads the data branch, then through the tick.
    g.open();
    await A.idle();
    assert.notEqual(await liveOnRemote(w.world.clones[1], id), '');
    await B.request();
    assert.equal(lastItem(B).kind, 'reply');
    assert.equal(B.view().session.watch, null);
    await B.tick();
    assert.equal(B.view().session.watch, null);
    assert.equal(await liveHere(w.world.clones[1], id), false);
  } finally { await w.close(); }
});

test('a live publish that fails does not change the turn, shows nothing, and waits before trying again', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Offline live');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    const url = (await git(root, ['remote', 'get-url', 'origin'])).stdout.trim();
    await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    assert.equal(await A.publishLive(), false);
    assert.equal(A.view().error, null);
    assert.equal(A.view().offline, false);
    assert.equal(await A.publishLive(), false, 'waits before trying again');
    await git(root, ['remote', 'set-url', 'origin', url]);
    assert.equal(await A.publishLive(), false, 'still waiting');
    w.now.advance(BACK_OFF);
    assert.equal(await A.publishLive(), true);
    assert.notEqual(await liveOnRemote(root, id), '');
    g.open();
    await A.idle();
    assert.equal(lastItem(A).kind, 'reply');
    assert.equal(lastItem(A).error, '');
    assert.equal(lastItem(A).trail.length, 2);
    assert.equal(await liveOnRemote(root, id), '');
  } finally { await w.close(); }
});

test('a live ref left on the remote by an earlier turn does not stop the next turn\'s live view', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Leftover');
    const file = liveHook(w);
    await publish(w.world.clones[1], id, { v: 1, promptSeq: 0, trail: [] }, null);
    // The first deletion fails, as it would on a lost connection; `remove` cannot tell.
    fs.writeFileSync(file('refuse-delete'), '');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), false, 'the old ref is still there');
    assert.equal(fs.existsSync(file('refuse-delete')), false);
    w.now.advance(BACK_OFF);
    assert.equal(await A.publishLive(), true, 'removed, then a new chain');
    await B.tick();
    assert.equal(B.view().session.watch?.trail.length, 2);
    g.open();
    await A.idle();
    assert.equal(await liveOnRemote(w.world.clones[0], id), '');
  } finally { await w.close(); }
});

test('a live chain the remote has moved past is started again, not forced', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Moved past');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    // A commit on top of Karl's, as a push of his that landed after he stopped waiting would be.
    const other = await publish(w.world.clones[0], id, { v: 1, promptSeq: 0, trail: [] }, await liveSha(w.world.clones[0], id));
    A.onRunEvent(A.run, { type: 'status', text: 'Retrying' });
    assert.equal(await A.publishLive(), false, 'refused: not on top of what is there');
    assert.equal(await liveSha(w.world.clones[0], id), other);
    w.now.advance(BACK_OFF);
    assert.equal(await A.publishLive(), true);
    await B.tick();
    assert.equal(B.view().session.watch?.status, 'Retrying');
    g.open();
    await A.idle();
    assert.equal(await liveOnRemote(w.world.clones[0], id), '');
  } finally { await w.close(); }
});

test('a huge live trail is sent cut to the live limit, well under what a viewer reads', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Huge');
    const g = gate(w, 0);
    await A.sendPrompt('go');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    for (let i = 0; i < 800; i++) A.onRunEvent(A.run, { type: 'trail', index: i, item: { k: 'note', text: `${i} ${'é'.repeat(7990)}` } });
    assert.equal(await A.publishLive(), true);
    const snapshot = await readLiveRef(w.world.clones[1], id);
    assert.ok(snapshot, 'reads back');
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) < 1024 * 1024);
    assert.ok(JSON.stringify(snapshot.trail).length <= LIVE_CHARS);
    assert.equal(snapshot.trail[0].k, 'gap');
    assert.equal(snapshot.trail.at(-1).text.slice(0, 4), '799 ');
    await B.tick();
    assert.deepEqual(B.view().session.watch.trail, snapshot.trail);
    g.open();
    await A.idle();
  } finally { await w.close(); }
});

test('a very long turn keeps its newest notes and steps on the page, live and saved, after one gap that counts the rest', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Long turn');
    // The page's copy, kept as public/app.js keeps it.
    let page = null;
    A.on('change', (v) => { page = v.session?.live ? structuredClone(v.session.live) : null; });
    A.on('live', (e) => {
      page ??= { text: '', actions: [], denials: [], status: null, trail: [] };
      if (e.type === 'trail') page.trail[e.index] = e.item;
    });
    const nth = (i) => (i % 2 ? { k: 'step', label: `Ran echo ${i}`, out: `out ${i}`, ended: true } : { k: 'note', text: `Note ${i}` });
    const newest = (n) => [{ k: 'gap', n: 2000 - n }, ...Array.from({ length: n }, (_, i) => nth(2000 - n + i))];
    const g = gate(w, 0);
    await A.sendPrompt('go [[many 2000]]');
    await until(() => A.view().session.live?.trail?.at(-1)?.out === 'out 1999', 'the whole live trail', 60000);
    const live = A.view().session.live.trail;
    assert.equal(live[0].k, 'gap');
    assert.deepEqual(live, newest(live.length - 1));
    assert.deepEqual(page.trail.filter(Boolean), live, 'the page holds the same');

    assert.equal(await A.publishLive(), true);
    const snapshot = await readLiveRef(w.world.clones[1], id);
    assert.deepEqual(snapshot.trail, newest(TRAIL_ITEMS));
    await B.tick();
    assert.deepEqual(B.view().session.watch.trail, newest(TRAIL_ITEMS));

    g.open();
    await A.idle();
    await B.tick();
    for (const e of [A, B]) assert.deepEqual(lastItem(e).trail, newest(TRAIL_ITEMS));
  } finally { await w.close(); }
});

test('a live snapshot carries nothing personal: only the cleaned trail, ids, numbers and a time', async () => {
  const w = await setup(['Karl', 'Tobias'], { personal: ZED });
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Personal live');
    const g = gate(w, 0);
    await A.sendPrompt('look [[run cat zedbox.local/zedkarl.txt | zedkarl on zedbox.local API_TOKEN=abc123notreal]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    const snapshot = await readLiveRef(w.world.clones[1], id);
    assert.deepEqual(Object.keys(snapshot).sort(), ['at', 'by', 'promptSeq', 'status', 'stint', 'trail', 'v']);
    assert.deepEqual(snapshot.trail[1], { k: 'step', label: 'Ran cat <computer>/<user>.txt', out: '<user> on <computer> API_TOKEN=<secret>', ended: true });
    // From the shared repository: the live commit is in neither clone's own object store.
    const commit = (await git(w.world.remote, ['cat-file', 'commit', await liveSha(w.world.clones[1], id)])).stdout;
    for (const text of [JSON.stringify(snapshot), commit]) {
      for (const word of ['zedkarl', 'zedbox', 'abc123notreal', 'example.test', os.homedir(), w.world.base]) {
        assert.ok(!has(text.toLowerCase(), word.toLowerCase()), word);
      }
    }
    g.open();
    await A.idle();
  } finally { await w.close(); }
});

test('a publish in flight holds up neither the queue nor the turn\'s save; the ref is removed once it lands', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Slow live');
    const file = liveHook(w);
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    fs.writeFileSync(file('hold'), '');
    let landed = false;
    const pushing = A.publishLive().then((v) => { landed = true; return v; });
    await until(() => fs.existsSync(file('held')), 'the push to wait on the remote');
    await A.tick();
    g.open();
    await until(() => lastItem(A).kind === 'reply', 'the reply saved');
    assert.equal(landed, false);
    fs.writeFileSync(file('release'), '');
    assert.equal(await pushing, true);
    await A.idle();
    assert.equal(await liveOnRemote(w.world.clones[0], id), '');
  } finally { await w.close(); }
});

test('the live ref is removed however the turn ends: stopped, failed, never started, Conflab closed', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Ends');
    const sent = async (text, name) => {
      const g = gate(w, 0, name);
      await A.sendPrompt(text);
      await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
      assert.equal(await A.publishLive(), true);
      assert.notEqual(await liveOnRemote(root, id), '');
      return g;
    };
    await sent('go [[run ls | one.txt]]', 'stop');
    await A.stop();
    await A.idle();
    assert.equal(lastItem(A).kind, 'stopped');
    assert.equal(await liveOnRemote(root, id), '');

    (await sent('go [[run ls | one.txt]] [[fail]]', 'fail')).open();
    await A.idle();
    assert.equal(lastItem(A).kind, 'reply');
    assert.ok(lastItem(A).error);
    assert.equal(await liveOnRemote(root, id), '');

    const tools = A.local.allowedTools;
    A.local.allowedTools = ['Bash(bad\0 *)'];
    await A.sendPrompt('will not start');
    assert.equal(await A.publishLive(), false);
    await A.idle();
    assert.match(lastItem(A).error, /could not be started/);
    assert.equal(await liveOnRemote(root, id), '');
    A.local.allowedTools = tools;

    await sent('go [[run ls | one.txt]]', 'close');
    A.close();
    await A.idle();
    assert.equal(lastItem(A).kind, 'stopped');
    assert.equal(await liveOnRemote(root, id), '');
  } finally { await w.close(); }
});

test('a live ref left by a Conflab that ended mid-turn is removed when the turn is logged as stopped', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Killed');
    A.close();
    await update(root, id, (s) => rules.prompt(s, 'karl', 'never answered', w.now(), A.copy), { author: { id: 'karl', name: 'Karl' } });
    await publish(root, id, { v: 1, promptSeq: 2, trail: [] }, null);
    const A2 = w.engine(0);
    await A2.init();
    await A2.tick();
    assert.equal(lastItem(A2).kind, 'stopped');
    assert.equal(await liveOnRemote(root, id), '');
  } finally { await w.close(); }
});

test('a viewer forgets the live ref when it leaves the session, and old ones are swept at start-up', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    const id = await startAll(w, 'Leaving');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    await B.tick();
    assert.ok(B.view().session.watch);
    assert.equal(await liveHere(rootB, id), true);
    await B.startSession('Elsewhere');
    assert.equal(B.view().session.watch, null);
    assert.equal(await liveHere(rootB, id), false);

    // Left behind on Tobias's computer: a folder by a run of Conflab that ended mid-watch, and
    // refs by a version that fetched the live ref into one.
    assert.ok(await readLiveRef(rootB, id));
    assert.equal(await liveHere(rootB, id), true);
    const head = (await git(rootB, ['rev-parse', 'HEAD'])).stdout.trim();
    await git(rootB, ['update-ref', liveRef(id), head]);
    await git(rootB, ['update-ref', liveRef('old-session'), head]);
    const B2 = w.engine(1);
    await B2.init();
    assert.deepEqual(await liveRefsHere(rootB), []);
    assert.equal(fs.existsSync(path.dirname(path.dirname(await liveDir(rootB, 'read', id)))), false);
    g.open();
    await A.idle();
  } finally { await w.close(); }
});

test('a turn whose save waits offline removes its live ref once it is saved', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Offline end');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    g.open();
    await A.idle();
    assert.match(A.view().notice, /Waiting to save/);
    assert.notEqual(await liveOnRemote(w.world.clones[1], id), '', 'could not be removed offline');
    await B.tick();
    assert.ok(B.view().session.watch, 'the last progress stays in view until the reply arrives');

    await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
    await A.tick();
    assert.equal(A.view().notice, null);
    assert.equal(await liveOnRemote(w.world.clones[1], id), '');
    await B.tick();
    assert.equal(B.view().session.watch, null);
    assert.equal(lastItem(B).kind, 'reply');
  } finally { await w.close(); }
});

test('a live ref still being removed when the waiting save lands is removed again by the save', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Late removal');
    const file = liveHook(w);
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    // A second publish waits on the remote while the turn ends and its save fails offline.
    A.onRunEvent(A.run, { type: 'status', text: 'Retrying' });
    fs.writeFileSync(file('hold'), '');
    const pushing = A.publishLive();
    await until(() => fs.existsSync(file('held')), 'the push to wait on the remote');
    await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    g.open();
    await until(() => /Waiting to save/.test(A.view().notice ?? ''), 'the save to wait');
    // Back online. The removal at the end of the turn waits on the remote and is then refused,
    // as one cut off by a lost connection would be; meanwhile a tick saves the turn.
    await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
    fs.writeFileSync(file('hold-delete'), '');
    fs.writeFileSync(file('release'), '');
    assert.equal(await pushing, true);
    await until(() => fs.existsSync(file('held-delete')), 'the removal to wait on the remote');
    await A.tick();
    assert.equal(A.view().notice, null);
    fs.writeFileSync(file('release-delete'), '');
    await A.idle();
    assert.equal(await liveOnRemote(root, id), '');
  } finally { await w.close(); }
});

test('the next turn\'s first publish waits for the last turn\'s live ref to be removed, then lands', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Back to back');
    const file = liveHook(w);
    const g1 = gate(w, 0, 'one');
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    const first = await liveSha(root, id);
    // The removal at the end of the turn waits on the remote (then is refused, as one cut off
    // by a lost connection would be); meanwhile the next turn starts.
    fs.writeFileSync(file('hold-delete'), '');
    g1.open();
    await until(() => fs.existsSync(file('held-delete')), 'the removal to wait on the remote');
    const g2 = gate(w, 0, 'two');
    await A.sendPrompt('again [[run ls | two.txt]]');
    await until(() => A.view().session.live?.trail?.[1]?.out === 'two.txt', 'the next live trail');
    let landed = false;
    const pushing = A.publishLive().then((v) => { landed = true; return v; });
    await Promise.race([pushing, new Promise((r) => setTimeout(r, 3000))]);
    assert.equal(landed, false, 'waits for the removal');
    assert.equal(await liveSha(root, id), first);
    fs.writeFileSync(file('release-delete'), '');
    assert.equal(await pushing, true);
    const snapshot = await readLiveRef(root, id);
    assert.equal(snapshot.promptSeq, lastItem(A).seq);
    assert.equal(snapshot.trail[1].out, 'two.txt');
    // The chain goes on from there: the removal did not take what it was published from.
    A.onRunEvent(A.run, { type: 'status', text: 'Retrying' });
    assert.equal(await A.publishLive(), true);
    assert.equal((await readLiveRef(root, id)).status, 'Retrying');
    g2.open();
    await A.idle();
    assert.equal(await liveOnRemote(root, id), '');
  } finally { await w.close(); }
});

test('a turn that ends while its first publish waits for the last turn\'s removal publishes nothing', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Ends while waiting');
    const file = liveHook(w);
    const g1 = gate(w, 0, 'one');
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    fs.writeFileSync(file('hold-delete'), '');
    g1.open();
    await until(() => fs.existsSync(file('held-delete')), 'the removal to wait on the remote');
    const g2 = gate(w, 0, 'two');
    await A.sendPrompt('again [[run ls | two.txt]]');
    await until(() => A.view().session.live?.trail?.[1]?.out === 'two.txt', 'the next live trail');
    const pushing = A.publishLive();
    // The second turn ends and its reply is saved while its first publish still waits.
    g2.open();
    await until(() => lastItem(A).kind === 'reply' && lastItem(A).trail?.[1]?.out === 'two.txt', 'the second reply saved');
    // Any live ref written from here on would wait on the remote and say so.
    fs.writeFileSync(file('hold'), '');
    fs.writeFileSync(file('release-delete'), '');
    try {
      // `ended`: no longer looked for once the publish has answered, which kept this file running for 20 s.
      let ended = false;
      const seen = until(() => ended || fs.existsSync(file('held')), 'a publish').then(() => 'published');
      assert.equal(await Promise.race([pushing.finally(() => { ended = true; }), seen]), false);
    } finally {
      fs.writeFileSync(file('release'), '');
    }
    await A.idle();
    assert.equal(fs.existsSync(file('held')), false, 'no live ref was written for the turn that had ended');
    assert.equal(await liveOnRemote(root, id), '');
  } finally { await w.close(); }
});

test('control taken mid-turn by the one watching ends the watch, and the old holder\'s turn does not bring it back', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    const id = await startAll(w, 'Taken live');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    await B.tick();
    assert.ok(B.view().session.watch);
    await B.request();
    w.now.advance(121000);
    await B.takeControl();
    assert.equal(B.view().session.watch, null, 'gone at once');
    // Karl's Conflab has not heard yet: it still publishes, and the ref is still there.
    A.onRunEvent(A.run, { type: 'status', text: 'Retrying' });
    assert.equal(await A.publishLive(), true);
    await B.tick();
    assert.equal(B.view().session.watch, null);
    assert.equal(await liveHere(rootB, id), false, 'what was fetched is forgotten');
    await A.tick();
    g.open();
    await A.idle();
    assert.equal(A.view().session.iAmHolder, false);
    assert.equal(lastItem(A).kind, 'takeover', 'the stopped turn is not logged');
    assert.equal(await liveOnRemote(rootB, id), '');
    await B.tick();
    assert.equal(lastItem(B).kind, 'takeover');
    assert.equal(B.view().session.watch, null);
  } finally { await w.close(); }
});

test('a waiting prompt from someone who does not hold control gives no watch', async () => {
  const w = await setup(['Karl', 'Tobias', 'Mia']);
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Not the holder');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    await B.tick();
    assert.ok(B.view().session.watch, 'shown while Karl holds control');
    // The data branch names Mia as the holder with Karl's prompt still the last entry, as an
    // edit by hand could leave it.
    await update(w.world.clones[1], id, (s) => ({ ok: true, writes: { 'state.json': { ...s.state, holder: 'mia' } }, append: [] }),
      { author: { id: 'tobias', name: 'Tobias' } });
    await B.tick();
    assert.equal(lastItem(B).kind, 'prompt');
    assert.notEqual(await liveOnRemote(w.world.clones[1], id), '');
    assert.equal(B.view().session.watch, null);
    g.open();
    await A.idle();
  } finally { await w.close(); }
});

test('a live snapshot that cannot be used is fetched once, not again on every tick', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const id = await startAll(w, 'Unusable live');
    const g = gate(w, 0);
    await A.sendPrompt('go');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    const { seq } = lastItem(A);
    const { stint } = A.view().session;
    // Not JSON, pushed by hand, as anyone with access to the shared repository could.
    const blob = (await git(rootA, ['hash-object', '-w', '--stdin'], { input: 'not json' })).stdout.trim();
    const tree = (await git(rootA, ['mktree'], { input: `100644 blob ${blob}\tlive.json\n` })).stdout.trim();
    const bad = (await git(rootA, ['commit-tree', tree, '-m', 'x'])).stdout.trim();
    await git(rootA, ['push', 'origin', `${bad}:${liveRef(id)}`]);
    await B.tick();
    assert.equal(B.view().session.watch, null);
    assert.equal(await liveHere(rootB, id), true, 'fetched');
    // A tick that fetched it again would bring back what is taken away here.
    fs.rmSync(await liveDir(rootB, 'read', id), { recursive: true, force: true });
    await B.tick();
    assert.equal(await liveHere(rootB, id), false, 'not fetched again');
    assert.equal(B.view().session.watch, null);
    // A new snapshot is fetched.
    await publish(rootA, id, { v: 1, promptSeq: seq, stint, by: 'karl', at: '2026-12-10T10:00:05.000Z', status: null, trail: [] }, bad);
    await B.tick();
    assert.equal(B.view().session.watch?.by, 'karl');
    g.open();
    await A.idle();
  } finally { await w.close(); }
});

// Makes every read of the live ref fail in clone `root`: a file stands where its folder goes.
async function blockLiveReads(root, id) {
  const dir = await liveDir(root, 'read', id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.writeFileSync(dir, '');
  return () => fs.rmSync(dir);
}

test('a live snapshot that cannot be fetched is asked for three times, then not again until there is a new one', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    const id = await startAll(w, 'Unreadable live');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    const unblock = await blockLiveReads(rootB, id);
    for (let i = 0; i < 3; i++) {
      await B.tick();
      assert.equal(B.view().session.watch, null);
    }
    unblock();
    await B.tick();
    assert.equal(await liveHere(rootB, id), false, 'not asked a fourth time');
    assert.equal(B.view().session.watch, null);
    A.onRunEvent(A.run, { type: 'status', text: 'Retrying' });
    assert.equal(await A.publishLive(), true);
    await B.tick();
    assert.equal(B.view().session.watch?.status, 'Retrying');
    g.open();
    await A.idle();
  } finally { await w.close(); }
});

test('a live read that fails for a moment keeps the progress already shown', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const rootB = w.world.clones[1];
    const id = await startAll(w, 'Flaky live');
    const g = gate(w, 0);
    await A.sendPrompt('go [[run ls | one.txt]]');
    await until(() => A.view().session.live?.trail?.length === 2, 'the live trail');
    assert.equal(await A.publishLive(), true);
    await B.tick();
    assert.equal(B.view().session.watch?.trail.length, 2);
    A.onRunEvent(A.run, { type: 'status', text: 'Retrying' });
    assert.equal(await A.publishLive(), true);
    const unblock = await blockLiveReads(rootB, id);
    await B.tick();
    assert.equal(B.view().session.watch?.trail.length, 2, 'still shown');
    assert.equal(B.view().session.watch.status, null);
    unblock();
    await B.tick();
    assert.equal(B.view().session.watch?.status, 'Retrying');
    g.open();
    await A.idle();
    await B.tick();
    assert.equal(B.view().session.watch, null, 'gone with the turn');
  } finally { await w.close(); }
});
