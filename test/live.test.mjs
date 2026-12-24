// The temporary ref that carries a running turn's progress.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { git } from '../src/git.mjs';
import { liveRef, liveDir, publish, remove, remoteShas, read, forget, forgetAll, liveWorksWith } from '../src/live.mjs';
import { LIVE_CHARS } from '../src/trail.mjs';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'live.mjs');

// What the live view must never change in a clone: its objects, loose and packed, and its refs.
async function footprint(clone) {
  const counts = (await git(clone, ['count-objects', '-v'])).stdout;
  const refs = (await git(clone, ['for-each-ref', '--format=%(objectname) %(refname)'])).stdout;
  return { counts, refs, fetchHead: fs.existsSync(path.join(clone, '.git', 'FETCH_HEAD')) };
}
const localLiveRefs = async (clone) => (await git(clone, ['for-each-ref', '--format=%(refname)'])).stdout
  .split('\n').filter((r) => r.includes('conflab-live'));

test('publish, read from another clone, publish again on top, then remove', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    const ref = liveRef('s1');
    assert.equal(ref, 'refs/conflab-live/s1');
    assert.equal((await remoteShas(B, [ref])).get(ref), undefined);
    assert.equal(await read(B, 's1'), null);

    const first = await publish(A, 's1', { v: 1, n: 1 }, null);
    assert.match(first, /^[0-9a-f]{40}$/);
    assert.equal((await remoteShas(B, [ref, 'refs/heads/main'])).get(ref), first);
    assert.deepEqual(await read(B, 's1'), { v: 1, n: 1 });
    assert.deepEqual(await read(B, 's1', first), { v: 1, n: 1 });

    const second = await publish(A, 's1', { v: 1, n: 2 }, first);
    assert.equal((await git(world.remote, ['rev-parse', `${second}^`])).stdout.trim(), first);
    assert.deepEqual(await read(B, 's1', second), { v: 1, n: 2 });

    // Not a branch: a plain fetch does not bring it, and nothing shows under refs/heads.
    assert.equal((await git(B, ['ls-remote', '--heads', 'origin'])).stdout.includes('conflab-live'), false);

    await remove(A, 's1');
    assert.equal((await remoteShas(B, [ref])).get(ref), undefined);
    await remove(A, 's1');   // already gone: no error
    await forget(B, 's1');
    assert.deepEqual(await localLiveRefs(B), []);
    await forget(B, 's1');   // already gone: no error
  } finally { await world.cleanup(); }
});

// Throwaway commits kept in a clone's own object store pile up until git warns about them on
// every automatic gc, so the live view keeps its objects in a folder of its own.
test('publishing and reading leave no object and no ref in either clone, and the folders go with the turn', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    const before = [await footprint(A), await footprint(B)];
    let parent = null;
    for (let n = 1; n <= 10; n++) {
      const sha = await publish(A, 's1', { v: 1, n, pad: 'x'.repeat(n * 100) }, parent);
      // A fast-forward chain on the remote, each commit on top of the last.
      assert.equal((await git(world.remote, ['rev-parse', '--verify', '--quiet', `${sha}^`], { allowFail: true })).stdout.trim() || null, parent);
      assert.equal((await remoteShas(B, [liveRef('s1')])).get(liveRef('s1')), sha);
      assert.deepEqual(await read(B, 's1', sha), { v: 1, n, pad: 'x'.repeat(n * 100) });
      parent = sha;
    }
    assert.deepEqual([await footprint(A), await footprint(B)], before);
    assert.deepEqual(await localLiveRefs(A), []);
    assert.deepEqual(await localLiveRefs(B), []);
    assert.equal(fs.existsSync(await liveDir(A, 'publish', 's1')), true);
    assert.equal(fs.existsSync(await liveDir(B, 'read', 's1')), true);

    await remove(A, 's1');
    await forget(B, 's1');
    assert.equal(fs.existsSync(await liveDir(A, 'publish', 's1')), false);
    assert.equal(fs.existsSync(await liveDir(B, 'read', 's1')), false);
    assert.deepEqual([await footprint(A), await footprint(B)], before);
    // What is left is whole: nothing in either clone names an object that is gone.
    for (const clone of [A, B]) await git(clone, ['fsck', '--no-progress', '--connectivity-only']);
  } finally { await world.cleanup(); }
});

test('a viewer fetches only what is new since its last read', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    let parent = null;
    for (let n = 1; n <= 5; n++) parent = await publish(A, 's1', { v: 1, n }, parent);
    assert.deepEqual(await read(B, 's1', parent), { v: 1, n: 5 });
    const next = await publish(A, 's1', { v: 1, n: 6 }, parent);
    const trace = path.join(world.base, 'trace');
    process.env.GIT_TRACE_PACKET = trace;
    try {
      assert.deepEqual(await read(B, 's1', next), { v: 1, n: 6 });
    } finally { delete process.env.GIT_TRACE_PACKET; }
    // The last commit read is offered as one the viewer has, so only the new commit is sent.
    assert.match(fs.readFileSync(trace, 'utf8'), new RegExp(`fetch> have ${parent}`));
  } finally { await world.cleanup(); }
});

// Every ref of the remote mapped to a remote-tracking ref, as some people set it up.
const ALL_REFS = '+refs/*:refs/remotes/origin/all/*';

// Every ref update in `clone`, as its reference-transaction hook sees it: "<state> <new> <ref>".
function logRefUpdates(clone) {
  const log = path.join(clone, '.git', 'ref-updates');
  fs.writeFileSync(path.join(clone, '.git', 'hooks', 'reference-transaction'),
    `#!/bin/sh\nwhile read old new ref; do echo "$1 $new $ref" >> '${log}'; done\n`, { mode: 0o755 });
  return () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
}

test('a push or fetch never writes a remote-tracking ref for the live ref, whatever the fetch refspecs', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    for (const clone of [A, B]) await git(clone, ['config', '--add', 'remote.origin.fetch', ALL_REFS]);
    const updates = [logRefUpdates(A), logRefUpdates(B)];
    const first = await publish(A, 's1', { v: 1 }, null);
    assert.deepEqual(await read(B, 's1', first), { v: 1 });
    const second = await publish(A, 's1', { v: 2 }, first);
    assert.deepEqual(await read(B, 's1', second), { v: 2 });
    await remove(A, 's1');
    // Not even for a moment: no update gave any ref a value.
    for (const log of updates) assert.doesNotMatch(log(), /^\w+ 0*[1-9a-f][0-9a-f]* /m);
    assert.deepEqual(await localLiveRefs(A), []);
    assert.deepEqual(await localLiveRefs(B), []);
  } finally { await world.cleanup(); }
});

test('with a remote of the name Conflab pushes under already set up, it pushes to origin and deletes the tracking ref at once', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    await git(A, ['config', '--add', 'remote.origin.fetch', ALL_REFS]);
    const elsewhere = path.join(world.base, 'elsewhere.git');
    await git(world.base, ['init', '--bare', elsewhere]);
    await git(A, ['remote', 'add', 'conflab-live', elsewhere]);
    const sha = await publish(A, 's1', { v: 1 }, null);
    assert.equal((await remoteShas(A, [liveRef('s1')])).get(liveRef('s1')), sha);
    assert.equal((await git(elsewhere, ['for-each-ref'])).stdout, '', 'nothing pushed to that remote');
    assert.deepEqual(await localLiveRefs(A), []);
  } finally { await world.cleanup(); }
});

test('the live push goes where a push to origin goes: through URL rewrites, to its push URLs', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    const pushTo = [path.join(world.base, 'push-a.git'), path.join(world.base, 'push-b.git')];
    for (const dir of pushTo) await git(world.base, ['init', '--bare', dir]);
    await git(A, ['config', 'url.' + world.base + path.sep + '.insteadOf', 'shared:']);
    await git(A, ['config', 'remote.origin.url', 'shared:remote.git']);
    const sha = await publish(A, 's1', { v: 1 }, null);
    assert.deepEqual(await read(B, 's1', sha), { v: 1 });
    await git(A, ['config', 'remote.origin.pushurl', 'shared:push-a.git']);
    await git(A, ['config', '--add', 'remote.origin.pushurl', 'shared:push-b.git']);
    const other = await publish(A, 's2', { v: 2 }, null);
    for (const dir of pushTo) assert.equal((await git(dir, ['rev-parse', liveRef('s2')])).stdout.trim(), other);
    assert.equal((await remoteShas(B, [liveRef('s2')])).size, 0);
  } finally { await world.cleanup(); }
});

// A ref naming the newest live commit, as the push itself wrote it with an all-refs mapping
// in versions before this one (or when Conflab stopped before its clean-up).
async function leaveTrackingRef(clone, id, sha) {
  const objects = path.join(await liveDir(clone, 'publish', id), 'objects');
  await git(clone, ['update-ref', `refs/remotes/origin/all/conflab-live/${id}`, sha], { env: { GIT_OBJECT_DIRECTORY: objects } });
}
// The person's own git still works in `clone`.
async function stillWhole(clone) {
  for (const args of [['fsck', '--no-progress'], ['gc', '--quiet'], ['fetch', '--quiet', 'origin']]) {
    const r = await git(clone, args, { allowFail: true });
    assert.equal(r.code, 0, `git ${args[0]}: ${r.stderr}`);
  }
}

test('no local ref is left naming an object of a folder that is deleted: at start-up, and after a refused removal', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    await git(A, ['config', '--add', 'remote.origin.fetch', ALL_REFS]);
    await leaveTrackingRef(A, 'c1', await publish(A, 'c1', { v: 1 }, null));
    await forgetAll(A);
    assert.deepEqual(await localLiveRefs(A), []);
    // Gone from the remote too, or the person's own fetch below would rightly bring it.
    await remove(A, 'c1');
    await stillWhole(A);

    // The remote refuses the deletion, as a lost connection would end it.
    fs.writeFileSync(path.join(world.remote, 'hooks', 'pre-receive'),
      '#!/bin/sh\nwhile read old new ref; do case "$new" in *[!0]*) ;; *) echo refused >&2; exit 1;; esac; done\n', { mode: 0o755 });
    await leaveTrackingRef(A, 'c2', await publish(A, 'c2', { v: 1 }, null));
    await remove(A, 'c2');
    assert.notEqual((await remoteShas(A, [liveRef('c2')])).get(liveRef('c2')), undefined, 'still on the remote');
    assert.equal(fs.existsSync(await liveDir(A, 'publish', 'c2')), false);
    assert.deepEqual(await localLiveRefs(A), []);
    await stillWhole(A);
  } finally { await world.cleanup(); }
});

test('a folder whose objects a ref names, and the ref cannot be deleted, is kept for the next start-up', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    await git(A, ['config', '--add', 'remote.origin.fetch', ALL_REFS]);
    await leaveTrackingRef(A, 'c1', await publish(A, 'c1', { v: 1 }, null));
    // Held by another git command of the person's, for example their own fetch.
    const lock = path.join(A, '.git', 'refs', 'remotes', 'origin', 'all', 'conflab-live', 'c1.lock');
    fs.writeFileSync(lock, '');
    await remove(A, 'c1');
    assert.equal(fs.existsSync(await liveDir(A, 'publish', 'c1')), true, 'kept by remove');
    await forgetAll(A);
    assert.equal(fs.existsSync(await liveDir(A, 'publish', 'c1')), true, 'kept at start-up');
    fs.rmSync(lock);
    await forgetAll(A);
    assert.equal(fs.existsSync(await liveDir(A, 'publish', 'c1')), false);
    assert.deepEqual(await localLiveRefs(A), []);
    await stillWhole(A);
  } finally { await world.cleanup(); }
});

test('a ref of the person\'s own whose name merely ends like a live ref is kept; only one naming a missing object goes', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    await git(A, ['config', '--add', 'remote.origin.fetch', ALL_REFS]);
    // A note of their own, and a branch of that name on another remote, fetched as usual.
    await git(A, ['notes', '--ref=conflab-live/s9', 'add', '-m', 'mine', 'HEAD']);
    const upstream = path.join(world.base, 'upstream.git');
    await git(world.base, ['init', '--bare', upstream]);
    await git(A, ['push', '--quiet', upstream, 'HEAD:refs/heads/conflab-live/feature']);
    await git(A, ['remote', 'add', 'upstream', upstream]);
    await git(A, ['fetch', '--quiet', 'upstream']);
    const own = ['refs/notes/conflab-live/s9', 'refs/remotes/upstream/conflab-live/feature'];
    const shas = async () => Promise.all(own.map(async (ref) => (await git(A, ['rev-parse', '--verify', ref], { allowFail: true })).stdout.trim()));
    const before = await shas();
    assert.ok(before.every(Boolean), 'set up');
    // And a mirror naming a live commit that only the publish folder holds.
    await leaveTrackingRef(A, 'c1', await publish(A, 'c1', { v: 1 }, null));

    await remove(A, 's9');
    await remove(A, 'feature');
    await forgetAll(A);
    assert.deepEqual(await shas(), before, 'their own refs are untouched');
    assert.deepEqual((await localLiveRefs(A)).filter((r) => !own.includes(r)), [], 'the mirror is gone');
    await remove(A, 'c1');
    await stillWhole(A);
    assert.deepEqual(await shas(), before, 'and still there after their own fetch and gc');
  } finally { await world.cleanup(); }
});

test('read tells a snapshot that is not usable from one that could not be fetched', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    const first = await publish(A, 's1', { v: 1, n: 1 }, null);
    // A new chain replaces the first commit: it can no longer be fetched, so try again later.
    await remove(A, 's1');
    const other = await publish(A, 's1', { v: 1, n: 2 }, null);
    assert.equal(await read(B, 's1', first), undefined);
    assert.deepEqual(await read(B, 's1', other), { v: 1, n: 2 });
    // A ref that names a file, not a commit: never a snapshot.
    const blob = (await git(A, ['hash-object', '-w', '--stdin'], { input: '{"v":1}' })).stdout.trim();
    await git(A, ['push', 'origin', `${blob}:${liveRef('s2')}`]);
    assert.equal(await read(B, 's2', blob), null);
    assert.equal(await read(B, 's1', 'not-a-sha'), null);
  } finally { await world.cleanup(); }
});

test('publish is refused when it would not be a plain addition, and never forces', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    await publish(A, 's1', { v: 1, from: 'a' }, null);
    await assert.rejects(publish(B, 's1', { v: 1, from: 'b' }, null));
    assert.deepEqual(await read(B, 's1'), { v: 1, from: 'a' });
  } finally { await world.cleanup(); }
});

test('read gives null for a snapshot that is not JSON', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    const blob = (await git(A, ['hash-object', '-w', '--stdin'], { input: 'not json' })).stdout.trim();
    const tree = (await git(A, ['mktree'], { input: `100644 blob ${blob}\tlive.json\n` })).stdout.trim();
    const commit = (await git(A, ['-c', 'user.name=T', '-c', 'user.email=t@conflab.invalid', 'commit-tree', tree, '-m', 'x'])).stdout.trim();
    await git(A, ['push', 'origin', `${commit}:${liveRef('s1')}`]);
    assert.equal(await read(A, 's1'), null);
  } finally { await world.cleanup(); }
});

// Pushes a live ref whose live.json is `content` as written, as another person's computer could.
async function pushRaw(clone, id, content, { asTree = false } = {}) {
  const blob = (await git(clone, ['hash-object', '-w', '--stdin'], { input: content })).stdout.trim();
  let entry = `100644 blob ${blob}\tlive.json\n`;
  if (asTree) {
    const inner = (await git(clone, ['mktree'], { input: `100644 blob ${blob}\tx\n` })).stdout.trim();
    entry = `040000 tree ${inner}\tlive.json\n`;
  }
  const tree = (await git(clone, ['mktree'], { input: entry })).stdout.trim();
  const commit = (await git(clone, ['-c', 'user.name=T', '-c', 'user.email=t@conflab.invalid', 'commit-tree', tree, '-m', 'x'])).stdout.trim();
  await git(clone, ['push', 'origin', `${commit}:${liveRef(id)}`]);
}

test('read gives null for a snapshot that is too big, not an object, or not a file', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    await pushRaw(A, 'big', JSON.stringify({ v: 1, pad: 'x'.repeat(2 * 1024 * 1024) }));
    assert.ok(await read(B, 'big') === null, 'a snapshot over the size limit reads as null');
    await pushRaw(A, 'list', '[1, 2]');
    assert.equal(await read(B, 'list'), null);
    await pushRaw(A, 'text', '"hello"');
    assert.equal(await read(B, 'text'), null);
    await pushRaw(A, 'nothing', 'null');
    assert.equal(await read(B, 'nothing'), null);
    await pushRaw(A, 'folder', '{"v":1}', { asTree: true });
    assert.equal(await read(B, 'folder'), null);
    // A full-size snapshot, every character escaped in JSON, still reads.
    const full = { v: 1, trail: [{ k: 'note', text: '\u0001'.repeat(LIVE_CHARS) }] };
    await publish(A, 'full', full, null);
    assert.deepEqual(await read(B, 'full'), full);
  } finally { await world.cleanup(); }
});

test('ids that are not session ids never reach git', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    const before = (await git(A, ['ls-remote', 'origin'])).stdout;
    for (const id of ['x:refs/heads/main', '../heads/main', '*', '-x', '', 'S1', null]) {
      assert.throws(() => liveRef(id), TypeError);
      await assert.rejects(publish(A, id, { v: 1 }, null), TypeError);
      assert.equal(await read(B, id), null);
      await remove(A, id);
      await forget(B, id);
    }
    assert.equal((await git(A, ['ls-remote', 'origin'])).stdout, before);
  } finally { await world.cleanup(); }
});

test('publish takes only a commit id as the parent, and the commit names Conflab only', async () => {
  const world = await makeWorld(['Karl']);
  const saved = { a: process.env.GIT_AUTHOR_EMAIL, c: process.env.GIT_COMMITTER_EMAIL };
  try {
    const [A] = world.clones;
    await assert.rejects(publish(A, 's1', { v: 1 }, 'refs/heads/main'), TypeError);
    await assert.rejects(publish(A, 's1', { v: 1 }, 'HEAD'), TypeError);
    assert.equal((await remoteShas(A, [liveRef('s1')])).size, 0);

    process.env.GIT_AUTHOR_EMAIL = 'someone@example.test';
    process.env.GIT_COMMITTER_EMAIL = 'someone@example.test';
    const sha = await publish(A, 's1', { v: 1 }, null);
    const body = (await git(world.remote, ['cat-file', 'commit', sha])).stdout;
    assert.match(body, /^author Conflab <conflab@conflab\.invalid> /m);
    assert.match(body, /^committer Conflab <conflab@conflab\.invalid> /m);
    assert.doesNotMatch(body, /example\.test/);
  } finally {
    for (const [k, v] of [['GIT_AUTHOR_EMAIL', saved.a], ['GIT_COMMITTER_EMAIL', saved.c]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await world.cleanup();
  }
});

test('a live commit carries its time in UTC, not the offset of where the person is', async () => {
  const world = await makeWorld(['Karl']);
  const saved = process.env.TZ;
  try {
    const [A] = world.clones;
    process.env.TZ = 'Asia/Kolkata';   // +0530, a zone git would otherwise write down
    let sha;
    try {
      sha = await publish(A, 's1', { v: 1 }, null);
    } finally {
      if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
    }
    const body = (await git(world.remote, ['cat-file', 'commit', sha])).stdout;
    assert.match(body, /^author Conflab <conflab@conflab\.invalid> \d+ \+0000$/m);
    assert.match(body, /^committer Conflab <conflab@conflab\.invalid> \d+ \+0000$/m);
  } finally { await world.cleanup(); }
});

test('an origin set up as a mirror still gets the live push, on the live ref only', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    await git(A, ['config', 'remote.origin.mirror', 'true']);
    const refs = async () => (await git(world.remote, ['for-each-ref', '--format=%(objectname) %(refname)'])).stdout
      .split('\n').filter(Boolean).sort();
    const before = await refs();
    const sha = await publish(A, 's1', { v: 1 }, null);
    assert.deepEqual(await refs(), [...before, `${sha} ${liveRef('s1')}`].sort());
    assert.deepEqual(await read(B, 's1', sha), { v: 1 });
  } finally { await world.cleanup(); }
});

test('with an origin set up as a mirror, a chain is published and removed, and the next chain published, touching no other ref', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    await git(A, ['config', 'remote.origin.mirror', 'true']);
    const refs = async () => (await git(world.remote, ['for-each-ref', '--format=%(objectname) %(refname)'])).stdout;
    const before = await refs();
    const first = await publish(A, 's1', { v: 1, n: 1 }, null);
    const second = await publish(A, 's1', { v: 1, n: 2 }, first);
    assert.equal((await remoteShas(B, [liveRef('s1')])).get(liveRef('s1')), second);
    await remove(A, 's1');
    assert.equal(await refs(), before, 'the live ref is gone, and nothing else changed');
    const next = await publish(A, 's1', { v: 1, n: 3 }, null);
    assert.deepEqual(await read(B, 's1', next), { v: 1, n: 3 });
    await remove(A, 's1');
    assert.equal(await refs(), before);
  } finally { await world.cleanup(); }
});

test('remove changes no ref in the clone, whatever the fetch refspecs; a copy the person\'s own fetch made stays whole', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    for (const clone of [A, B]) await git(clone, ['config', '--add', 'remote.origin.fetch', ALL_REFS]);
    const updates = logRefUpdates(A);
    await publish(A, 's1', { v: 1 }, null);
    await remove(A, 's1');
    assert.equal((await remoteShas(A, [liveRef('s1')])).get(liveRef('s1')), undefined);
    assert.equal(updates(), '', 'no ref written or deleted');

    // Tobias's own fetch copies the live ref, objects and all, into his clone while it is there.
    const other = await publish(A, 's2', { v: 1 }, null);
    await git(B, ['fetch', '--quiet', 'origin']);
    const copy = 'refs/remotes/origin/all/conflab-live/s2';
    assert.equal((await git(B, ['rev-parse', copy])).stdout.trim(), other);
    await remove(A, 's2');
    // His copy is his: it stays, naming an object in his own store, until his own fetch prunes it.
    await remove(B, 's2');
    await forgetAll(B);
    assert.equal((await git(B, ['rev-parse', copy])).stdout.trim(), other);
    assert.equal((await git(B, ['cat-file', '-t', other], { env: { GIT_NO_LAZY_FETCH: '1' } })).stdout.trim(), 'commit');
    await stillWhole(B);
    await git(B, ['fetch', '--quiet', '--prune', 'origin']);
    assert.deepEqual(await localLiveRefs(B), []);
  } finally { await world.cleanup(); }
});

test('read, remove and forget never reject: no remote, no ref, no folder', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    const gone = path.join(world.base, 'not here');
    // undefined: nothing could be fetched, so the caller tries again later.
    assert.equal(await read(gone, 's1'), undefined);
    await remove(gone, 's1');
    await forget(gone, 's1');
    await git(A, ['remote', 'set-url', 'origin', path.join(world.base, 'no-such-remote.git')]);
    assert.equal(await read(A, 's1'), undefined);
    assert.equal(await read(A, 's1', 'a'.repeat(40)), undefined);
    await remove(A, 's1');
    await forget(A, 's1');
  } finally { await world.cleanup(); }
});

test('a live commit is written in UTF-8 whatever encoding the person set for their own commits', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    await git(A, ['config', 'i18n.commitEncoding', 'ISO-8859-1']);
    const sha = await publish(A, 's1', { v: 1 }, null);
    assert.doesNotMatch((await git(world.remote, ['cat-file', 'commit', sha])).stdout, /^encoding /m);
  } finally { await world.cleanup(); }
});

test('remoteShas of no refs asks nothing; of some, the remote also lists other refs that end the same way', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    const sha = (await git(A, ['rev-parse', 'HEAD'])).stdout.trim();
    // ls-remote matches by the end of the name, so a caller must look up the exact name.
    await git(A, ['push', 'origin', `${sha}:refs/tags/refs/conflab-live/s1`]);
    const shas = await remoteShas(A, [liveRef('s1')]);
    assert.equal(shas.get(liveRef('s1')), undefined);
    assert.equal(shas.get('refs/tags/refs/conflab-live/s1'), sha);
    await git(A, ['remote', 'set-url', 'origin', path.join(world.base, 'no-such-remote.git')]);
    assert.deepEqual(await remoteShas(A, []), new Map());
    await assert.rejects(remoteShas(A, [liveRef('s1')]));
  } finally { await world.cleanup(); }
});

test('remoteShas waits as long as the caller says', async () => {
  const world = await makeWorld(['Karl']);
  try {
    const [A] = world.clones;
    // A remote that takes two seconds to answer.
    await git(A, ['config', 'remote.origin.uploadpack', 'sleep 2; git upload-pack']);
    await assert.rejects(remoteShas(A, ['refs/heads/main'], { timeoutMs: 300 }), (err) => err.timedOut === true);
    // Also outlasts the first call's remote, so nothing is left running when the folder goes.
    assert.ok((await remoteShas(A, ['refs/heads/main'], { timeoutMs: 20000 })).get('refs/heads/main'));
  } finally { await world.cleanup(); }
});

test('forgetAll removes every live folder and every local live ref an earlier version left, and nothing else; it never rejects', async () => {
  const world = await makeWorld(['Karl', 'Tobias']);
  try {
    const [A, B] = world.clones;
    const sha = (await git(A, ['rev-parse', 'HEAD'])).stdout.trim();
    for (const ref of [liveRef('s1'), liveRef('s2'), 'refs/conflab-live/Not-An-Id', 'refs/heads/keep', 'refs/conflab-other/s1']) {
      await git(A, ['update-ref', ref, sha]);
    }
    // Folders left by a Conflab that crashed mid-turn: one it published from, one it read into.
    const published = await publish(B, 's3', { v: 1 }, null);
    assert.deepEqual(await read(A, 's3', published), { v: 1 });
    await publish(A, 's4', { v: 1 }, null);
    const local = path.join(path.dirname(await liveDir(A, 'read', 's3')), '..', '..', 'local.json');
    fs.writeFileSync(local, '{}');
    await forgetAll(A);
    assert.equal(fs.existsSync(await liveDir(A, 'read', 's3')), false);
    assert.equal(fs.existsSync(await liveDir(A, 'publish', 's4')), false);
    assert.equal(fs.existsSync(local), true, 'the rest of the conflab folder stays');
    const left = (await git(A, ['for-each-ref', '--format=%(refname)'])).stdout.split('\n').filter(Boolean);
    assert.deepEqual(left.filter((r) => r.includes('conflab')), ['refs/conflab-other/s1']);
    assert.ok(left.includes('refs/heads/keep'));
    await forgetAll(A);   // none left: no error
    await forgetAll(path.join(world.base, 'not here'));
  } finally { await world.cleanup(); }
});

test('the live view needs git 2.31; a version that cannot be read counts as new enough', () => {
  for (const v of ['git version 2.31.0', 'git version 2.31', 'git version 2.47.1', 'git version 2.39.3 (Apple Git-146)', 'git version 2.45.1.windows.1', 'git version 3.0.0']) {
    assert.equal(liveWorksWith(v), true, v);
  }
  for (const v of ['git version 2.30.9', 'git version 2.29.0', 'git version 1.99.9']) assert.equal(liveWorksWith(v), false, v);
  for (const v of ['', 'something else', null]) assert.equal(liveWorksWith(v), true, String(v));
});

test('no command in live.mjs can force a push', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  assert.doesNotMatch(src, /--force|'-f'|"-f"/);
  for (const line of src.split('\n').filter((l) => l.includes("'push'"))) assert.doesNotMatch(line, /\+/, line);
});
