import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeWorld, NOT_HERE, skipWithoutNoLazyFetch } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { git, gitDir, headSha, currentBranch, isClean, remoteSha, originUrl, GitError, gitStats } from '../src/git.mjs';
import {
  dataBranch, codeBranch, listSessions, dataDir, createSession, attach, refresh,
  readSnapshot, update, listSessionTips, localSessionTips, fetchSessionData, parseDataGrep,
  grepDataTips, sessionPeople, startsUnfetched, prepareSession, pushSession, dropPrepared,
  sessionTitles, fetchedVersion, isNewer, SESSION_VERSION, NEWER_CONFLAB,
} from '../src/store.mjs';

let world;
let A;
let B;
const karl = { id: 'karl', name: 'Karl' };
const tobias = { id: 'tobias', name: 'Tobias Müller' };
const t0 = new Date('2026-12-10T10:00:00.000Z');

const prompt = (by, text, stint = 1) => ({ kind: 'prompt', by, text, at: t0.toISOString(), stint });
const appendOnly = (...entries) => () => ({ ok: true, writes: {}, append: entries });

// Where a hooks folder would land if it were worked out from the clone root by mistake.
let strayHooks;
let strayHooksExisted;
before(async () => {
  world = await makeWorld();
  [A, B] = world.clones;
  strayHooks = path.join(A, '..', '..', 'hooks');
  strayHooksExisted = fs.existsSync(strayHooks);
});
after(async () => { await world.cleanup(); });

test('branch names', () => {
  assert.equal(dataBranch('s1'), 'conflab-data/s1');
  assert.equal(codeBranch('s1'), 'conflab/s1');
});

test('dataDir lives inside the git folder', async () => {
  const dir = await dataDir(A, 's1');
  assert.equal(dir, path.join(await gitDir(A), 'conflab', 'data', 's1'));
  assert.equal(await fsp.realpath(await gitDir(A)), await fsp.realpath(path.join(A, '.git')));
});

test('createSession pushes the data branch and leaves the project alone', async () => {
  const codeCommit = await headSha(A);
  const snap = await createSession(A, { id: 's1', title: 'First try', me: karl, codeCommit, now: t0 });
  assert.ok(await remoteSha(A, 'conflab-data/s1'));
  assert.deepEqual(snap.session, {
    version: 1, id: 's1', title: 'First try', codeBranch: 'conflab/s1',
    createdBy: 'karl', createdAt: t0.toISOString(),
  });
  assert.equal(snap.state.stint, 1);
  assert.equal(snap.state.holder, 'karl');
  assert.equal(snap.state.since, t0.toISOString());
  assert.equal(snap.state.codeCommit, codeCommit);
  assert.deepEqual(snap.state.declined, []);
  assert.deepEqual(snap.people, [{ id: 'karl', name: 'Karl', joinedAt: t0.toISOString() }]);
  assert.deepEqual(snap.requests, []);
  assert.deepEqual(snap.log, []);
  assert.equal(snap.head, await remoteSha(A, 'conflab-data/s1'));
  assert.equal(await isClean(A), true);
  assert.equal(await currentBranch(A), 'main');
});

test('the data branch holds only the data files, never the project', async () => {
  // A world of its own, so the extra project files do not change the other tests.
  const w = await makeWorld(['Karl']);
  try {
    const [C] = w.clones;
    await fsp.mkdir(path.join(C, 'src'), { recursive: true });
    await fsp.writeFile(path.join(C, 'src', 'app.js'), 'export default 1;\n');
    await git(C, ['add', '-A']);
    await git(C, ['commit', '-q', '-m', 'project file in a subfolder']);
    await git(C, ['push', '-q', 'origin', 'main']);
    const tree = async (sha) => (await git(w.remote, ['ls-tree', '-r', '--name-only', sha])).stdout.trim().split('\n').sort();
    const parents = async (sha) => (await git(w.remote, ['log', '-1', '--format=%P', sha])).stdout.trim();
    const files = ['.gitattributes', 'people/karl.json', 'session.json', 'state.json'];

    await createSession(C, { id: 'lean', title: 'x', me: karl, codeCommit: await headSha(C), now: t0 });
    const first = await remoteSha(C, 'conflab-data/lean');
    assert.deepEqual(await tree(first), files);
    assert.equal(await parents(first), '');

    await update(C, 'lean', appendOnly(prompt('karl', 'hello')));
    const second = await remoteSha(C, 'conflab-data/lean');
    assert.deepEqual(await tree(second), [...files, 'log/000001.json'].sort());
    assert.equal(await parents(second), first);
  } finally {
    await w.cleanup();
  }
});

test('data files are JSON with a trailing newline and a -text attribute', async () => {
  const dir = await dataDir(A, 's1');
  assert.equal(await fsp.readFile(path.join(dir, '.gitattributes'), 'utf8'), '* -text\n');
  const raw = await fsp.readFile(path.join(dir, 'state.json'), 'utf8');
  assert.equal(raw, JSON.stringify(JSON.parse(raw), null, 2) + '\n');
});

test('createSession twice with the same id rejects with session-exists', async () => {
  await assert.rejects(
    createSession(A, { id: 's1', title: 'Again', me: karl, codeCommit: await headSha(A), now: t0 }),
    { code: 'session-exists' },
  );
  await assert.rejects(
    createSession(B, { id: 's1', title: 'Again', me: tobias, codeCommit: await headSha(B), now: t0 }),
    { code: 'session-exists' },
  );
});

test('an invalid session id is refused', async () => {
  await assert.rejects(
    createSession(A, { id: '../x', title: 'x', me: karl, codeCommit: await headSha(A), now: t0 }),
    { code: 'bad-input' },
  );
  await assert.rejects(readSnapshot(A, 'Bad'), { code: 'bad-input' });
});

test('listSessions lists valid data branches only', async () => {
  const sha = await headSha(A);
  await git(A, ['push', 'origin', `${sha}:refs/heads/conflab-data/Bad.Name`]);
  await git(A, ['push', 'origin', `${sha}:refs/heads/conflab-data/a/b`]);
  await git(A, ['push', 'origin', `${sha}:refs/heads/conflab/s9`]);
  assert.deepEqual(await listSessions(B), ['s1']);
});

test('attach in B gives the same snapshot as A', async () => {
  const snapB = await attach(B, 's1');
  const snapA = await readSnapshot(A, 's1');
  assert.deepEqual(snapB, snapA);
  assert.equal(snapB.head, snapA.head);
  assert.equal(await isClean(B), true);
  assert.equal(await currentBranch(B), 'main');
  // attaching again refreshes the existing worktree
  assert.deepEqual(await attach(B, 's1'), snapA);
});

test('attach to a session that does not exist rejects with no-session', async () => {
  await assert.rejects(attach(B, 'nope'), { code: 'no-session' });
});

test('update appends a log entry with seq 1, seen by the other clone', async () => {
  const r = await update(A, 's1', appendOnly(prompt('karl', 'hello')));
  assert.equal(r.ok, true);
  assert.deepEqual(r.snapshot.log, [{ seq: 1, ...prompt('karl', 'hello') }]);
  assert.equal(r.snapshot.head, await remoteSha(A, 'conflab-data/s1'));
  const dir = await dataDir(A, 's1');
  assert.ok(fs.existsSync(path.join(dir, 'log', '000001.json')));
  const snapB = await refresh(B, 's1');
  assert.deepEqual(snapB.log, r.snapshot.log);
});

test('update writes and deletes files', async () => {
  const r1 = await update(B, 's1', () => ({
    ok: true,
    writes: {
      'people/tobias.json': { id: 'tobias', name: 'Tobias Müller', joinedAt: '2026-12-10T10:01:00.000Z' },
      'requests/tobias.json': { stint: 1, at: '2026-12-10T10:02:00.000Z' },
    },
    append: [],
  }));
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.snapshot.people.map((p) => p.id), ['karl', 'tobias']);
  assert.deepEqual(r1.snapshot.requests, [{ person: 'tobias', stint: 1, at: '2026-12-10T10:02:00.000Z' }]);

  const r2 = await update(B, 's1', () => ({ ok: true, writes: { 'requests/tobias.json': null }, append: [] }));
  assert.deepEqual(r2.snapshot.requests, []);
  assert.notEqual(r2.snapshot.head, r1.snapshot.head);
});

test('an update with no change makes no commit', async () => {
  const before = await remoteSha(A, 'conflab-data/s1');
  const r = await update(A, 's1', () => ({ ok: true, writes: {}, append: [] }));
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.head, before);
  assert.equal(await remoteSha(A, 'conflab-data/s1'), before);
});

test('a refused change returns the reason and the fresh snapshot', async () => {
  const r = await update(A, 's1', () => ({ ok: false, reason: 'too-soon' }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'too-soon');
  assert.equal(r.snapshot.head, await remoteSha(A, 'conflab-data/s1'));
});

test('race: two clones updating together both succeed with seq 1..n and no gaps', async () => {
  const start = (await readSnapshot(A, 's1')).log.length;
  const [ra, rb] = await Promise.all([
    update(A, 's1', appendOnly(prompt('karl', 'from A'))),
    update(B, 's1', appendOnly(prompt('tobias', 'from B'))),
  ]);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  const snap = await refresh(A, 's1');
  assert.deepEqual(snap.log.map((e) => e.seq), Array.from({ length: start + 2 }, (_, i) => i + 1));
  assert.deepEqual(snap.log.slice(start).map((e) => e.text).sort(), ['from A', 'from B']);
});

test('race: several rounds in a row keep the log dense', async () => {
  const start = (await refresh(A, 's1')).log.length;
  for (let i = 0; i < 3; i++) {
    const rs = await Promise.all([
      update(A, 's1', appendOnly(prompt('karl', `A${i}`))),
      update(B, 's1', appendOnly(prompt('tobias', `B${i}`))),
    ]);
    assert.ok(rs.every((r) => r.ok));
  }
  const snap = await refresh(B, 's1');
  assert.equal(snap.log.length, start + 6);
  assert.deepEqual(snap.log.map((e) => e.seq), Array.from({ length: start + 6 }, (_, i) => i + 1));
});

// Moves the remote's data branch on by one empty commit. Synchronous, so it can run
// inside a mutate callback, between update's refresh and its push.
function bumpRemote(id) {
  const run = (...args) => execFileSync('git', args, {
    cwd: world.remote, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x.invalid', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x.invalid' },
  }).trim();
  const ref = `refs/heads/conflab-data/${id}`;
  const old = run('rev-parse', ref);
  const next = run('commit-tree', `${old}^{tree}`, '-p', old, '-m', 'someone else');
  run('update-ref', ref, next, old);
}

test('out of rounds rejects with busy after real rejected pushes', async () => {
  let calls = 0;
  const before = (await refresh(A, 's1')).log.length;
  await assert.rejects(update(A, 's1', (snap) => {
    calls += 1;
    bumpRemote('s1');
    return appendOnly(prompt('karl', 'never lands'))(snap);
  }, { retries: 3 }), { code: 'busy' });
  assert.equal(calls, 3);
  // the last round's commit was never pushed, so it must not show
  const onDisk = await readSnapshot(A, 's1');
  assert.equal(onDisk.log.length, before);
  const after = await refresh(A, 's1');
  assert.equal(after.log.length, before);
  assert.equal(after.head, await remoteSha(A, 'conflab-data/s1'));
});

test('precondition re-run: the mutation always sees fresh state', async () => {
  const onlyIfTobias = (s) => (s.state.holder !== 'tobias'
    ? { ok: false, reason: 'not-holder' }
    : { ok: true, writes: {}, append: [prompt('tobias', 'my turn', s.state.stint)] });

  const r1 = await update(B, 's1', onlyIfTobias);
  assert.deepEqual([r1.ok, r1.reason], [false, 'not-holder']);

  const pass = await update(A, 's1', (s) => (s.state.holder !== 'karl'
    ? { ok: false, reason: 'not-holder' }
    : {
      ok: true,
      writes: { 'state.json': { ...s.state, stint: s.state.stint + 1, holder: 'tobias', since: t0.toISOString() } },
      append: [{ kind: 'pass', from: 'karl', to: 'tobias', note: '', at: t0.toISOString() }],
    }));
  assert.equal(pass.ok, true);
  assert.equal(pass.snapshot.state.holder, 'tobias');
  assert.equal(pass.snapshot.state.stint, 2);

  // B has not refreshed since; update must fetch before calling mutate.
  const r2 = await update(B, 's1', onlyIfTobias);
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.snapshot.log.at(-1), { seq: r2.snapshot.log.length, ...prompt('tobias', 'my turn', 2) });
});

test('update with a bad writes key rejects with bad-input and pushes nothing', async () => {
  const before = await remoteSha(A, 'conflab-data/s1');
  for (const key of ['../x.json', 'session.json', 'people/../x.json', 'people/Bad.json', 'log/000999.json',
    'people\\karl.json', 'requests/karl.txt', 'people/a/b.json']) {
    await assert.rejects(
      update(A, 's1', () => ({ ok: true, writes: { 'state.json': { stint: 99 }, [key]: { x: 1 } }, append: [prompt('karl', 'x')] })),
      { code: 'bad-input' },
      key,
    );
  }
  assert.equal(await remoteSha(A, 'conflab-data/s1'), before);
  assert.equal(fs.existsSync(path.join(world.base, 'x.json')), false);
  assert.equal(fs.existsSync(path.join(await dataDir(A, 's1'), '..', 'x.json')), false);
  assert.equal((await refresh(A, 's1')).state.stint, 2);
});

test('readSnapshot ignores hostile and broken file names', async () => {
  const dir = await dataDir(A, 's1');
  await refresh(A, 's1');
  await fsp.writeFile(path.join(dir, 'people', '..%2Fevil.json'), JSON.stringify({ id: 'evil', name: 'Evil' }));
  await fsp.writeFile(path.join(dir, 'people', 'Upper.json'), JSON.stringify({ id: 'upper', name: 'Up' }));
  await fsp.writeFile(path.join(dir, 'people', 'broken.json'), '{ not json');
  await fsp.mkdir(path.join(dir, 'requests'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'requests', 'bad name.json'), JSON.stringify({ stint: 2, at: 'x' }));
  await fsp.writeFile(path.join(dir, 'log', 'abc.json'), JSON.stringify({ kind: 'prompt', text: 'evil' }));
  await fsp.writeFile(path.join(dir, 'log', '12.json'), JSON.stringify({ kind: 'prompt', text: 'evil' }));
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-m', 'by hand']);
  await git(dir, ['push', 'origin', 'HEAD:refs/heads/conflab-data/s1']);

  const snap = await refresh(B, 's1');
  const dirB = await dataDir(B, 's1');
  assert.ok(fs.existsSync(path.join(dirB, 'people', '..%2Fevil.json')));
  assert.deepEqual(snap.people.map((p) => p.id), ['karl', 'tobias']);
  assert.deepEqual(snap.requests, []);
  assert.ok(snap.log.every((e) => e.text !== 'evil'));
  assert.deepEqual(snap.log.map((e) => e.seq), Array.from({ length: snap.log.length }, (_, i) => i + 1));

  // and the next append still continues the sequence
  const r = await update(B, 's1', appendOnly(prompt('tobias', 'after hostile files', 2)));
  assert.equal(r.snapshot.log.at(-1).seq, snap.log.length + 1);
});

test('a log entry keeps its origin only when it is a short lowercase id; anything else reads as no origin', async () => {
  const bad = [12, 'x'.repeat(33), 'ABC', 'a-b', '../x', '', null, ['abc'], { a: 1 }, 'abc\n'];
  const good = ['0a1b2c3d4e5f', 'x'.repeat(32)];
  const entries = [...bad, ...good].map((origin, i) => ({ ...prompt('karl', `origin ${i}`, 2), origin }));
  const r = await update(A, 's1', appendOnly(...entries));
  assert.equal(r.ok, true);
  const snap = await refresh(B, 's1');
  const read = snap.log.filter((e) => typeof e.text === 'string' && e.text.startsWith('origin '));
  assert.equal(read.length, entries.length);
  for (const e of read.slice(0, bad.length)) assert.equal(Object.hasOwn(e, 'origin'), false, JSON.stringify(e));
  assert.deepEqual(read.slice(bad.length).map((e) => e.origin), good);
  // An entry without one is unchanged.
  assert.equal(Object.hasOwn(snap.log[0], 'origin'), false);
});

test('a 50000-character text round-trips byte for byte', async () => {
  const unit = '-"quoted" line\nnext é 🙂 \\ \r\t <img src=x> ';
  let text = '-' + unit.repeat(Math.ceil(50000 / unit.length));
  text = text.slice(0, 50000);
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1) + 'x';
  assert.equal(text.length, 50000);
  const r = await update(B, 's1', appendOnly(prompt('tobias', text, 2)));
  assert.equal(r.snapshot.log.at(-1).text, text);
  const snapA = await refresh(A, 's1');
  assert.equal(snapA.log.at(-1).text, text);
  assert.equal(snapA.log.at(-1).seq, r.snapshot.log.at(-1).seq);
});

test('offline: update and refresh reject with offline when the remote is missing', async () => {
  const old = await originUrl(A);
  await git(A, ['remote', 'set-url', 'origin', path.join(world.base, 'no such remote.git')]);
  try {
    await assert.rejects(update(A, 's1', appendOnly(prompt('karl', 'x'))), { code: 'offline' });
    await assert.rejects(refresh(A, 's1'), { code: 'offline' });
    await assert.rejects(listSessions(A), { code: 'offline' });
    // reading what is on disk still works
    assert.equal((await readSnapshot(A, 's1')).session.id, 's1');
  } finally {
    await git(A, ['remote', 'set-url', 'origin', old]);
  }
  assert.equal((await update(A, 's1', appendOnly())).ok, true);
});

// Commits whatever is in the data worktree by hand, bypassing Conflab.
async function commitByHand(dir, id, msg = 'by hand') {
  await git(dir, ['add', '-A', '-f']);
  await git(dir, ['commit', '-q', '-m', msg]);
  await git(dir, ['push', '-q', 'origin', `HEAD:refs/heads/conflab-data/${id}`]);
}

// Commits a symbolic link `name -> target` as a git blob of mode 120000. Works on every
// platform because no link is made on disk.
async function commitSymlink(dir, id, name, target) {
  const { stdout } = await git(dir, ['hash-object', '-w', '--stdin'], { input: target });
  await git(dir, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', name]);
  await git(dir, ['update-index', '--add', '--cacheinfo', `120000,${stdout.trim()},${name}`]);
  await git(dir, ['commit', '-q', '-m', `link ${name}`]);
  await git(dir, ['push', '-q', 'origin', `HEAD:refs/heads/conflab-data/${id}`]);
}

const exists = async (p) => fsp.lstat(p).then(() => true, () => false);
const branchExists = async (root, b) => (await git(root, ['rev-parse', '--verify', '-q', `refs/heads/${b}`], { allowFail: true })).code === 0;

test('ignore rules in info/exclude and core.excludesFile do not stop data being saved', async () => {
  const exclude = path.join(await gitDir(A), 'info', 'exclude');
  await fsp.mkdir(path.dirname(exclude), { recursive: true });
  const oldExclude = await fsp.readFile(exclude, 'utf8').catch(() => '');
  const excludesFile = path.join(world.base, 'global ignore');
  await fsp.writeFile(excludesFile, 'people/\nrequests/\n');
  await fsp.writeFile(exclude, oldExclude + 'log/\n*.json\n');
  await git(A, ['config', 'core.excludesFile', excludesFile]);
  try {
    const r = await update(A, 's1', () => ({
      ok: true,
      writes: { 'requests/karl.json': { stint: 99, at: t0.toISOString() } },
      append: [prompt('karl', 'despite ignore rules')],
    }));
    assert.equal(r.ok, true);
    assert.equal(r.snapshot.head, await remoteSha(A, 'conflab-data/s1'));
    const snapB = await refresh(B, 's1');
    assert.equal(snapB.log.at(-1).text, 'despite ignore rules');
    assert.deepEqual(snapB.requests.map((q) => q.person), ['karl']);

    // an untracked, ignored file in the worktree is cleaned away by refresh
    const ghost = path.join(await dataDir(A, 's1'), 'requests', 'ghost.json');
    await fsp.writeFile(ghost, JSON.stringify({ stint: 2, at: t0.toISOString() }));
    const snapA = await refresh(A, 's1');
    assert.equal(fs.existsSync(ghost), false);
    assert.deepEqual(snapA.requests.map((q) => q.person), ['karl']);
  } finally {
    await fsp.writeFile(exclude, oldExclude);
    await git(A, ['config', '--unset', 'core.excludesFile']);
  }
  assert.equal((await update(A, 's1', () => ({ ok: true, writes: { 'requests/karl.json': null }, append: [] }))).ok, true);
});

test('a failed createSession leaves nothing behind, so a retry succeeds', async () => {
  const hook = path.join(world.remote, 'hooks', 'pre-receive');
  await fsp.mkdir(path.dirname(hook), { recursive: true });
  await fsp.writeFile(hook, '#!/bin/sh\nexit 1\n');
  await fsp.chmod(hook, 0o755);
  const dir = await dataDir(A, 'sfail');
  try {
    await assert.rejects(
      createSession(A, { id: 'sfail', title: 'x', me: karl, codeCommit: await headSha(A), now: t0 }),
      (err) => err.code !== 'session-exists',
    );
  } finally {
    await fsp.rm(hook, { force: true });
  }
  assert.equal(await exists(dir), false);
  assert.equal(await branchExists(A, 'conflab-data/sfail'), false);
  const snap = await createSession(A, { id: 'sfail', title: 'x', me: karl, codeCommit: await headSha(A), now: t0 });
  assert.equal(snap.head, await remoteSha(A, 'conflab-data/sfail'));
});

test('createSession clears a leftover folder and local branch first', async () => {
  const dir = await dataDir(A, 'sleft');
  await git(A, ['branch', 'conflab-data/sleft', 'main']);
  await fsp.mkdir(path.join(dir, 'people'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'people', 'junk.json'), '{}');
  const snap = await createSession(A, { id: 'sleft', title: 'x', me: karl, codeCommit: await headSha(A), now: t0 });
  assert.deepEqual(snap.people.map((p) => p.id), ['karl']);
  assert.equal(snap.head, await remoteSha(A, 'conflab-data/sleft'));
});

test('symbolic links on the data branch are never followed', async (t) => {
  const outside = path.join(world.base, 'outside');
  await fsp.mkdir(outside, { recursive: true });
  await fsp.writeFile(path.join(outside, 'evil.json'), JSON.stringify({ id: 'evil', name: 'Evil', joinedAt: t0.toISOString() }));
  await fsp.writeFile(path.join(outside, 'karl.json'), JSON.stringify({ stint: 1, at: t0.toISOString() }));
  await fsp.writeFile(path.join(outside, '000001.json'), JSON.stringify({ kind: 'prompt', text: 'evil' }));
  const outsideState = path.join(outside, 'state.json');
  const stateText = JSON.stringify({ stint: 77, holder: 'evil', since: t0.toISOString(), codeCommit: 'x', declined: [] });
  await fsp.writeFile(outsideState, stateText);

  await createSession(A, { id: 'sym', title: 'x', me: karl, codeCommit: await headSha(A), now: t0 });
  const dirA = await dataDir(A, 'sym');
  await attach(B, 'sym');
  const dirB = await dataDir(B, 'sym');

  // Links made on disk (skipped where the system will not make them).
  let linked = true;
  try {
    await fsp.rm(path.join(dirA, 'people'), { recursive: true });
    await fsp.symlink(outside, path.join(dirA, 'people'), 'junction');
    await fsp.symlink(outside, path.join(dirA, 'requests'), 'junction');
    await fsp.symlink(outside, path.join(dirA, 'log'), 'junction');
  } catch {
    linked = false;
  }
  if (linked) {
    const snap = await readSnapshot(A, 'sym');
    assert.deepEqual([snap.people, snap.requests, snap.log], [[], [], []]);
    await fsp.rm(path.join(dirA, 'state.json'));
    await fsp.symlink(outsideState, path.join(dirA, 'state.json'), 'file').catch(() => { linked = false; });
    if (linked) await assert.rejects(readSnapshot(A, 'sym'), { code: 'bad-data' });
    // refresh puts the real files back
    const fresh = await refresh(A, 'sym');
    assert.equal(fresh.state.stint, 1);
    assert.deepEqual(fresh.people.map((p) => p.id), ['karl']);
    assert.equal((await fsp.lstat(path.join(dirA, 'people'))).isDirectory(), true);
  } else {
    t.diagnostic('symbolic links cannot be made here; on-disk part skipped');
  }

  // Links committed to the branch: checked out as plain files, never as links.
  await refresh(A, 'sym');
  await commitSymlink(dirA, 'sym', 'people', outside);
  const snapB = await refresh(B, 'sym');
  assert.equal((await fsp.lstat(path.join(dirB, 'people'))).isSymbolicLink(), false);
  assert.deepEqual(snapB.people, []);
  const r = await update(B, 'sym', () => ({
    ok: true, writes: { 'people/tobias.json': { id: 'tobias', name: 'Tobias Müller', joinedAt: t0.toISOString() } }, append: [],
  }), { author: tobias });
  assert.equal(r.ok, true);
  assert.deepEqual(r.snapshot.people.map((p) => p.id), ['tobias']);
  assert.equal(fs.existsSync(path.join(outside, 'tobias.json')), false);

  await refresh(A, 'sym');
  await commitSymlink(dirA, 'sym', 'state.json', outsideState);
  await assert.rejects(refresh(B, 'sym'), { code: 'bad-data' });
  assert.equal((await fsp.lstat(path.join(dirB, 'state.json'))).isSymbolicLink(), false);
  assert.equal(await fsp.readFile(outsideState, 'utf8'), stateText);
  assert.deepEqual((await fsp.readdir(outside)).sort(), ['000001.json', 'evil.json', 'karl.json', 'state.json']);
});

test('hooks and commit signing in the clone do not affect the data branch', async () => {
  const hooks = path.join(world.base, 'hostile hooks');
  await fsp.mkdir(hooks, { recursive: true });
  for (const name of ['pre-commit', 'commit-msg', 'prepare-commit-msg', 'pre-push', 'post-checkout', 'reference-transaction']) {
    const f = path.join(hooks, name);
    await fsp.writeFile(f, '#!/bin/sh\necho "hook ran" >&2\nexit 1\n');
    await fsp.chmod(f, 0o755);
  }
  await git(A, ['config', 'core.hooksPath', hooks]);
  await git(A, ['config', 'commit.gpgsign', 'true']);
  await git(A, ['config', 'gpg.program', path.join(world.base, 'no such gpg')]);
  try {
    const r = await update(A, 's1', appendOnly(prompt('karl', 'with hostile hooks')), { author: karl });
    assert.equal(r.ok, true);
    assert.equal(r.snapshot.head, await remoteSha(A, 'conflab-data/s1'));
    // a fresh worktree (checkout) as well
    await fsp.rm(await dataDir(A, 'sleft'), { recursive: true, force: true });
    assert.equal((await attach(A, 'sleft')).session.id, 'sleft');
  } finally {
    await git(A, ['config', '--unset', 'core.hooksPath']);
    await git(A, ['config', '--unset', 'commit.gpgsign']);
    await git(A, ['config', '--unset', 'gpg.program']);
  }
});

test('data commits carry a Conflab name and a made-up address, never a real email', async () => {
  const dir = await dataDir(A, 's1');
  const fmt = ['log', '-1', '--format=%an|%ae|%cn|%ce'];
  await update(A, 's1', appendOnly(prompt('karl', 'who am i')), { author: karl });
  assert.equal((await git(dir, fmt)).stdout.trim(), 'Karl|karl@conflab.invalid|Karl|karl@conflab.invalid');
  await update(B, 's1', appendOnly(prompt('tobias', 'and me')), { author: { id: 'tobias' } });
  assert.equal((await git(await dataDir(B, 's1'), fmt)).stdout.trim(), 'tobias|tobias@conflab.invalid|tobias|tobias@conflab.invalid');
  await update(B, 's1', appendOnly(prompt('tobias', 'odd name')), { author: { id: 'tobias', name: '<\n>' } });
  assert.equal((await git(await dataDir(B, 's1'), fmt)).stdout.trim(), 'tobias|tobias@conflab.invalid|tobias|tobias@conflab.invalid');
  await update(A, 's1', appendOnly(prompt('karl', 'nobody')));
  assert.match((await git(dir, fmt)).stdout.trim(), /^[^|]+\|[a-z0-9-]+@conflab\.invalid\|[^|]+\|[a-z0-9-]+@conflab\.invalid$/);
  // the first commit of a session, made by createSession
  const first = (await git(await dataDir(A, 'sfail'), ['log', '--format=%an|%ae|%cn|%ce'])).stdout.trim().split('\n').at(-1);
  assert.equal(first, 'Karl|karl@conflab.invalid|Karl|karl@conflab.invalid');
});

test('a failed push leaves no unpushed commit in the snapshot', async () => {
  const before = await refresh(A, 's1');
  await git(A, ['config', 'remote.origin.pushurl', path.join(world.base, 'no such remote.git')]);
  try {
    await assert.rejects(update(A, 's1', appendOnly(prompt('karl', 'lost in the post'))), { code: 'offline' });
  } finally {
    await git(A, ['config', '--unset', 'remote.origin.pushurl']);
  }
  const snap = await readSnapshot(A, 's1');
  assert.equal(snap.head, before.head);
  assert.equal(snap.head, await remoteSha(A, 'conflab-data/s1'));
  assert.ok(snap.log.every((e) => e.text !== 'lost in the post'));
  assert.equal(fs.existsSync(path.join(await dataDir(A, 's1'), 'log', `${String(before.log.length + 1).padStart(6, '0')}.json`)), false);
});

test('moving the project folder does not break the data worktree', async () => {
  const moved = B + ' moved';
  await fsp.rename(B, moved);
  try {
    const snap = await refresh(moved, 's1');
    assert.equal(snap.head, await remoteSha(moved, 'conflab-data/s1'));
    const r = await update(moved, 's1', appendOnly(prompt('tobias', 'from the new place', 2)));
    assert.equal(r.ok, true);
    assert.equal((await refresh(A, 's1')).log.at(-1).text, 'from the new place');
    assert.equal((await attach(moved, 's1')).head, r.snapshot.head);
  } finally {
    await fsp.rename(moved, B);
  }
  assert.equal((await refresh(B, 's1')).head, await remoteSha(B, 'conflab-data/s1'));
  assert.equal(await isClean(B), true);
});

test('attach clears a folder in the way that is not a worktree', async () => {
  const dir = await dataDir(B, 'sleft');
  await fsp.rm(dir, { recursive: true, force: true });
  await git(B, ['worktree', 'prune']);
  await fsp.mkdir(path.join(dir, 'log'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'log', '000001.json'), '{}');
  assert.equal((await attach(B, 'sleft')).session.id, 'sleft');
  assert.equal((await refresh(B, 'sleft')).head, await remoteSha(B, 'conflab-data/sleft'));
});

test('the empty hooks folder lives inside the git folder', async () => {
  const hooks = path.join(await gitDir(A), 'conflab', 'hooks');
  assert.equal((await fsp.lstat(hooks)).isDirectory(), true);
  assert.deepEqual(await fsp.readdir(hooks), []);
  await listSessions(A);
  assert.equal(fs.existsSync(strayHooks), strayHooksExisted, strayHooks);
});

test('missing or broken session.json or state.json is reported as bad-data', async () => {
  await createSession(A, { id: 'broken', title: 'x', me: karl, codeCommit: await headSha(A), now: t0 });
  const dir = await dataDir(A, 'broken');
  const good = await fsp.readFile(path.join(dir, 'state.json'), 'utf8');
  const cases = [
    ['state.json', '{ not json'],
    ['state.json', '[]'],
    ['state.json', JSON.stringify({ stint: 1, holder: 'karl', declined: 'nobody' })],
    ['state.json', JSON.stringify({ stint: 1, holder: 'karl' })],
    ['state.json', null],
    ['session.json', 'null'],
    ['session.json', null],
  ];
  for (const [name, text] of cases) {
    await refresh(A, 'broken').catch(() => {});
    await git(dir, ['reset', '-q', '--hard', 'refs/remotes/origin/conflab-data/broken']);
    const sessionText = await fsp.readFile(path.join(dir, 'session.json'), 'utf8').catch(() => null);
    await fsp.writeFile(path.join(dir, 'state.json'), good);
    if (text === null) await fsp.rm(path.join(dir, name));
    else await fsp.writeFile(path.join(dir, name), text);
    await commitByHand(dir, 'broken', `break ${name}`);
    await assert.rejects(readSnapshot(A, 'broken'), { code: 'bad-data' }, `${name} ${text}`);
    await assert.rejects(attach(B, 'broken'), { code: 'bad-data' }, `${name} ${text}`);
    // put it right again for the next case
    await fsp.writeFile(path.join(dir, 'state.json'), good);
    if (sessionText) await fsp.writeFile(path.join(dir, 'session.json'), sessionText);
    await commitByHand(dir, 'broken', 'repair');
    assert.equal((await refresh(B, 'broken')).state.stint, 1);
  }
});

// ---- sessions made by a newer Conflab -----------------------------------------------------

test('isNewer: only an integer above SESSION_VERSION; anything else is read as before', () => {
  assert.equal(SESSION_VERSION, 1);
  assert.equal(isNewer({ version: SESSION_VERSION + 1 }), true);
  for (const version of [SESSION_VERSION, 0, -5, 1.5, '2', null, true, [2], undefined]) {
    assert.equal(isNewer({ version }), false, String(version));
  }
  assert.equal(isNewer({}), false);
});

test('a session with a higher number is refused before state.json is looked at, and no change is ever made to it', async () => {
  const made = await createSession(A, { id: 'later', title: 'Later', me: karl, codeCommit: await headSha(A), now: t0 });
  assert.equal(made.session.version, SESSION_VERSION);
  await attach(B, 'later');
  const dir = await dataDir(A, 'later');
  const put = async (session, state) => {
    await fsp.writeFile(path.join(dir, 'session.json'), JSON.stringify(session));
    await fsp.writeFile(path.join(dir, 'state.json'), state);
    await commitByHand(dir, 'later', 'change');
  };
  const newer = { code: 'newer-conflab', message: 'This session was made with a newer Conflab. Update Conflab to open it.' };
  assert.equal(NEWER_CONFLAB, newer.message);

  await put({ ...made.session, version: SESSION_VERSION + 1 }, '{ not json');
  const tip = await remoteSha(A, 'conflab-data/later');
  let mutated = 0;
  const mutate = (s) => { mutated += 1; return appendOnly(prompt('karl', 'x'))(s); };
  await assert.rejects(readSnapshot(A, 'later'), newer);
  await assert.rejects(refresh(B, 'later'), newer);
  await assert.rejects(update(B, 'later', mutate), newer);
  await assert.rejects(update(B, 'later', mutate, { optimistic: true }), newer);
  assert.equal(mutated, 0);
  assert.equal(await remoteSha(A, 'conflab-data/later'), tip);

  const { version: _none, ...without } = made.session;
  for (const session of [without, ...[1, 0, -5, '2', null].map((version) => ({ ...made.session, version }))]) {
    await put(session, JSON.stringify(made.state));
    assert.deepEqual((await refresh(B, 'later')).session, session, 'read as it is, its number not changed');
  }
});

test('sessionTitles gives each title and number from one read; fetchedVersion reads the number of what was fetched', async () => {
  const session = async (id, text) => {
    await createSession(A, { id, title: id, me: karl, codeCommit: await headSha(A), now: t0 });
    const dir = await dataDir(A, id);
    if (text === undefined) return;
    await fsp.writeFile(path.join(dir, 'session.json'), text);
    await commitByHand(dir, id, 'change');
  };
  await session('v-one');
  await session('v-two', JSON.stringify({ title: 'Two', version: 2 }));
  await session('v-text', JSON.stringify({ title: 'Text', version: '2' }));
  await session('v-bad', 'not json');
  const ids = ['v-one', 'v-two', 'v-text', 'v-bad'];
  const before = gitStats().started;
  const read = await sessionTitles(B, ids);
  assert.equal(gitStats().started - before, 1 + 2 * ids.length, 'the fetch, and the two small reads each session had before');
  assert.deepEqual([...read], [
    ['v-one', { title: 'v-one', version: 1 }],
    ['v-two', { title: 'Two', version: 2 }],
    ['v-text', { title: 'Text', version: null }],
    ['v-bad', { title: null, version: null }],
  ]);
  for (const [id, { version }] of read) assert.equal(await fetchedVersion(B, id), version, id);
  assert.equal(await fetchedVersion(B, 'not-there'), null);
});

test('the data files never appear in the project work tree', async () => {
  for (const dir of [A, B]) {
    for (const name of ['state.json', 'session.json', 'people', 'requests', 'log', '.gitattributes']) {
      assert.equal(fs.existsSync(path.join(dir, name)), false, `${dir} ${name}`);
    }
    assert.equal(await isClean(dir), true);
    assert.equal(await currentBranch(dir), 'main');
  }
  // no real email address in any commit Conflab made on the data branches
  // (the tests' own hand-made commits use the clone's address on purpose)
  for (const id of await listSessions(A)) {
    await git(A, ['fetch', '-q', 'origin', `+refs/heads/conflab-data/${id}:refs/remotes/origin/conflab-data/${id}`]);
    const { stdout } = await git(A, ['log', '--grep=^conflab:', '--format=%ae%n%ce', `refs/remotes/origin/conflab-data/${id}`]);
    assert.ok(stdout.trim(), id);
    assert.doesNotMatch(stdout, /example\.test/, id);
  }
});

// ---- project colours: the people of sessions that are not the active one (K6, K7) ----------

test('parseDataGrep reads key lines and list elements; a key forged inside a string is text', () => {
  const tip = 'a'.repeat(40);
  const text = [
    `${tip}:log/000001.json\0  "kind": "reply",`,
    `${tip}:log/000001.json\0  "by": "karl",\r`,
    `${tip}:log/000001.json\0  "files": [`,
    `${tip}:log/000001.json\0    "src/a.js",`,
    `${tip}:log/000001.json\0    "src/b.js"`,
    `${tip}:log/000001.json\0  "commit": "abc1234",`,
    `${tip}:log/000002.json\0  "kind": "reply",`,
    `${tip}:log/000002.json\0  "summary": "x\\n  \\"commit\\": \\"fff0000\\"",`,
    `${tip}:log/000002.json\0  "at": not json,`,
    `${tip}:session.json\0  "title": "Login page",`,
    `${'b'.repeat(40)}:people/ann.json\0  "name": "Ann",`,
    'not a record',
    `${tip}:log/000003.json\0  "kind": "rep`,   // the last line, cut: never read
  ].join('\n');
  const out = parseDataGrep(text);
  const one = out.get(tip).get('log/000001.json');
  assert.deepEqual({ ...one }, { kind: 'reply', by: 'karl', files: ['src/a.js', 'src/b.js'], commit: 'abc1234' });
  const two = out.get(tip).get('log/000002.json');
  assert.equal(two.commit, undefined);
  assert.equal(two.summary, 'x\n  "commit": "fff0000"');
  assert.equal(two.at, undefined);
  assert.equal(out.get(tip).get('session.json').title, 'Login page');
  assert.equal(out.get(tip).has('log/000003.json'), false);
  assert.equal(out.get('b'.repeat(40)).get('people/ann.json').name, 'Ann');
});

test('listSessionTips gives each session with its data tip; sessionPeople reads only tips that are here', async () => {
  await createSession(A, { id: 'tipsy', title: 'Tipsy', me: karl, codeCommit: await headSha(A), now: t0 });
  const tips = await listSessionTips(B);
  const remote = (await git(B, ['ls-remote', 'origin', 'refs/heads/conflab-data/tipsy'])).stdout.split('\t')[0];
  assert.equal(tips.get('tipsy'), remote);
  assert.deepEqual([...tips.keys()], [...tips.keys()].sort());
  assert.deepEqual(await listSessions(B), [...tips.keys()]);

  const want = new Map([['tipsy', remote]]);
  // B never fetched it: an absent tip stays out (the engine tries again later).
  assert.equal((await git(B, ['cat-file', '-e', `${remote}^{commit}`], { allowFail: true })).code !== 0, true);
  assert.equal((await sessionPeople(B, want)).has('tipsy'), false);
  await fetchSessionData(B, ['tipsy', 'Not Valid']);
  const read = await sessionPeople(B, want);
  assert.deepEqual(read.get('tipsy'), { tip: remote, people: [{ id: 'karl', name: 'Karl', joinedAt: t0.toISOString() }] });
  assert.equal((await localSessionTips(B)).get('tipsy'), remote);
});

test('sessionPeople reads people although the project marks JSON as binary (Review Focus 1)', async () => {
  const tip = (await git(B, ['rev-parse', 'refs/remotes/origin/conflab-data/tipsy'])).stdout.trim();
  const attributes = path.join(await gitDir(B), 'info', 'attributes');
  await fsp.mkdir(path.dirname(attributes), { recursive: true });
  await fsp.writeFile(attributes, '* -diff\n*.json binary\n');
  try {
    const read = await sessionPeople(B, new Map([['tipsy', tip]]));
    assert.equal(read.get('tipsy').people[0].name, 'Karl');
  } finally {
    await fsp.rm(attributes, { force: true });
  }
});

test('a people read past its byte cap is bounded; a tip cut while first is filed without the file it was cut in (T3)', async () => {
  // A data tip whose one people file has 100,000 name lines, made with plumbing in A only.
  const hash = async (text) => (await git(A, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
  const lines = Array.from({ length: 100000 }, (_, i) => `  "name": "N${i}",`).join('\n');
  const blob = await hash(`{\n${lines}\n}\n`);
  const people = (await git(A, ['mktree'], { input: `100644 blob ${blob}\tbig.json\n` })).stdout.trim();
  const root = (await git(A, ['mktree'], { input: `040000 tree ${people}\tpeople\n` })).stdout.trim();
  const commit = (await git(A, ['commit-tree', root, '-m', 'big'])).stdout.trim();
  const started = Date.now();
  const read = await sessionPeople(A, new Map([['big', commit]]), { maxBytes: 64 * 1024 });
  assert.deepEqual(read.get('big'), { tip: commit, people: [], cut: true });
  const { files, complete, cut } = await grepDataTips(A, [commit], ['^  "name": '], ['people/'], { maxBytes: 64 * 1024 });
  assert.equal(complete.has(commit), false);
  assert.deepEqual(cut, { tip: commit, file: 'people/big.json' });
  assert.ok(files.get(commit).get('people/big.json').name.startsWith('N'));
  assert.ok(Date.now() - started < 20000);
});

test('a session whose people pass the cap does not block the sessions after it (G5, G6)', async () => {
  // Three data tips in id order, made with plumbing in A only: the first has 100 people, whose
  // lines alone pass the small cap; the other two have one person each.
  const hash = async (text) => (await git(A, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
  const at = (s) => new Date(Date.UTC(2026, 11, 10, 10, 0, s)).toISOString();
  const tipOf = async (people) => {
    let tree = '';
    for (const [id, name, s] of people) {
      tree += `100644 blob ${await hash(`${JSON.stringify({ id, name, joinedAt: at(s) }, null, 2)}\n`)}\t${id}.json\n`;
    }
    const dir = (await git(A, ['mktree'], { input: tree })).stdout.trim();
    const root = (await git(A, ['mktree'], { input: `040000 tree ${dir}\tpeople\n` })).stdout.trim();
    return (await git(A, ['commit-tree', root, '-m', 'people'])).stdout.trim();
  };
  const many = Array.from({ length: 100 }, (_, i) => [`p${String(i).padStart(3, '0')}`, `Person ${i}`, i % 60]);
  const s1 = await tipOf(many);
  const s2 = await tipOf([['ann', 'Ann', 1]]);
  const s3 = await tipOf([['bob', 'Bob', 2]]);
  const maxBytes = 4096;

  const first = await sessionPeople(A, new Map([['s1', s1], ['s2', s2], ['s3', s3]]), { maxBytes });
  assert.deepEqual([...first.keys()], ['s1']);
  const cut = first.get('s1');
  assert.equal(cut.tip, s1);
  assert.equal(cut.cut, true);
  assert.ok(cut.people.length > 0 && cut.people.length < 100, String(cut.people.length));
  // Only whole records: every one has both its fields, and they are the first ones git read.
  assert.deepEqual(cut.people, many.slice(0, cut.people.length).map(([id, name, s]) => ({ id, name, joinedAt: at(s) })));
  // Read first, its cut depends only on its own tree and the cap: alone it gives the same.
  assert.deepEqual(await sessionPeople(A, new Map([['s1', s1]]), { maxBytes }), first);

  const next = await sessionPeople(A, new Map([['s2', s2], ['s3', s3]]), { maxBytes });
  assert.deepEqual(next, new Map([
    ['s2', { tip: s2, people: [{ id: 'ann', name: 'Ann', joinedAt: at(1) }] }],
    ['s3', { tip: s3, people: [{ id: 'bob', name: 'Bob', joinedAt: at(2) }] }],
  ]));
});

// A data tip with one people file, made with plumbing in A only.
async function peopleTip(people) {
  const hash = async (text) => (await git(A, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
  let tree = '';
  for (const p of people) tree += `100644 blob ${await hash(`${JSON.stringify(p, null, 2)}\n`)}\t${p.id}.json\n`;
  const dir = (await git(A, ['mktree'], { input: tree })).stdout.trim();
  const root = (await git(A, ['mktree'], { input: `040000 tree ${dir}\tpeople\n` })).stdout.trim();
  return (await git(A, ['commit-tree', root, '-m', 'people'])).stdout.trim();
}

test('a people read where no line matches is an empty, whole read', async () => {
  const tip = await peopleTip([{ id: 'ann', name: 'Ann', joinedAt: t0.toISOString() }]);
  const { files, complete, cut } = await grepDataTips(A, [tip], ['^  "nothing": '], ['people/']);
  assert.equal(files.has(tip), false);
  assert.equal(complete.has(tip), true);
  assert.equal(cut, null);
  const empty = await sessionPeople(A, new Map([['empty', await peopleTip([])]]));
  assert.deepEqual([...empty.values()].map((v) => v.people), [[]]);
});

test('a people read in a partial clone fails, so the tips it could not read are not filed', { skip: skipWithoutNoLazyFetch }, async () => {
  // A remote of its own, with uploadpack.allowFilter set: git (2.47.1, macOS) ignored --filter
  // even so for a file:// remote whose path has a non-ASCII character, and the world's has one.
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-partial-'));
  try {
    const remote = path.join(base, 'remote.git');
    await git(base, ['init', '-q', '--bare', remote]);
    await git(remote, ['config', 'uploadpack.allowFilter', 'true']);
    const tip = await peopleTip([{ id: 'ann', name: 'Ann', joinedAt: t0.toISOString() }]);
    await git(A, ['push', '-q', remote, `${tip}:refs/heads/conflab-data/blobless`]);
    const P = path.join(base, 'partial');
    await git(base, ['clone', '-q', '--filter=blob:none', '--no-checkout', pathToFileURL(remote).href, P]);
    assert.equal((await git(P, ['cat-file', '-e', `${tip}^{commit}`], { env: { GIT_NO_LAZY_FETCH: '1' }, allowFail: true })).code, 0);
    assert.notEqual((await git(P, ['cat-file', '-e', `${tip}:people/ann.json`], { env: { GIT_NO_LAZY_FETCH: '1' }, allowFail: true })).code, 0);
    await assert.rejects(grepDataTips(P, [tip], ['^  "name": '], ['people/']), (err) => err instanceof GitError && NOT_HERE.test(err.stderr));
    await assert.rejects(sessionPeople(P, new Map([['blobless', tip]])), GitError);

    // One read of two tips, one written here (its blobs are here) and one not: older git prints the
    // same error but exits 0. Neither tip is filed.
    const hash = async (text) => (await git(P, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
    const bob = await hash(`${JSON.stringify({ id: 'bob', name: 'Bob', joinedAt: t0.toISOString() }, null, 2)}\n`);
    const dir = (await git(P, ['mktree'], { input: `100644 blob ${bob}\tbob.json\n` })).stdout.trim();
    const root = (await git(P, ['mktree'], { input: `040000 tree ${dir}\tpeople\n` })).stdout.trim();
    const mine = (await git(P, ['commit-tree', root, '-m', 'people'], { env: { GIT_AUTHOR_NAME: 'Bob', GIT_AUTHOR_EMAIL: 'bob@example.com', GIT_COMMITTER_NAME: 'Bob', GIT_COMMITTER_EMAIL: 'bob@example.com' } })).stdout.trim();
    const raw = await git(P, ['grep', '-E', '-e', '^  "name": ', mine, tip, '--', 'people/'], { env: { GIT_NO_LAZY_FETCH: '1' }, allowFail: true });
    assert.match(raw.stderr, NOT_HERE);
    assert.ok([0, 128].includes(raw.code), String(raw.code));
    await assert.rejects(grepDataTips(P, [mine, tip], ['^  "name": '], ['people/']), (err) => err instanceof GitError && NOT_HERE.test(err.stderr));
    await assert.rejects(sessionPeople(P, new Map([['mine', mine], ['blobless', tip]])), GitError);

    // The tip that cannot be read first, then one whose output passes the byte cap: git reports the
    // missing file, then is cut. The read still fails, so the first tip is never filed as read.
    const lines = Array.from({ length: 100000 }, (_, i) => `  "name": "N${i}",`).join('\n');
    const many = await hash(`{\n${lines}\n}\n`);
    const manyDir = (await git(P, ['mktree'], { input: `100644 blob ${many}\tbig.json\n` })).stdout.trim();
    const manyRoot = (await git(P, ['mktree'], { input: `040000 tree ${manyDir}\tpeople\n` })).stdout.trim();
    const big = (await git(P, ['commit-tree', manyRoot, '-m', 'big'], { env: { GIT_AUTHOR_NAME: 'Bob', GIT_AUTHOR_EMAIL: 'bob@example.com', GIT_COMMITTER_NAME: 'Bob', GIT_COMMITTER_EMAIL: 'bob@example.com' } })).stdout.trim();
    const cutRaw = await git(P, ['grep', '-E', '-e', '^  "name": ', tip, big, '--', 'people/'], { env: { GIT_NO_LAZY_FETCH: '1' }, allowFail: true, maxBytes: 64 * 1024 });
    assert.match(cutRaw.stderr, NOT_HERE);
    assert.ok(cutRaw.truncated || cutRaw.code === 128, String(cutRaw.code));
    await assert.rejects(grepDataTips(P, [tip, big], ['^  "name": '], ['people/'], { maxBytes: 64 * 1024 }), (err) => err instanceof GitError && NOT_HERE.test(err.stderr));
    await assert.rejects(sessionPeople(P, new Map([['blobless', tip], ['big', big]]), { maxBytes: 64 * 1024 }), GitError);
  } finally {
    await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('a people read with only a warning on stderr is a normal read, whether lines matched or not', async () => {
  // A ref named like the tip makes git warn that the name is ambiguous, and go on.
  const tip = await peopleTip([{ id: 'ann', name: 'Ann', joinedAt: t0.toISOString() }]);
  await git(A, ['update-ref', `refs/heads/${tip}`, tip]);
  try {
    const raw = await git(A, ['grep', '-e', 'Ann', tip, '--', 'people/']);
    assert.match(raw.stderr, /^warning: /);
    const { value: matched, commands } = await traced(() => grepDataTips(A, [tip], ['^  "name": '], ['people/']));
    assert.equal(matched.complete.has(tip), true);
    assert.equal(matched.files.get(tip).get('people/ann.json').name, 'Ann');
    // git grep before 2.43 reads --end-of-options as a revision: the read must not pass it.
    const greps = commands.filter((l) => / built-in: git .*\bgrep\b/.test(l));
    assert.equal(greps.length, 1);
    assert.equal(greps[0].includes('--end-of-options'), false);
    const none = await grepDataTips(A, [tip], ['^  "nothing": '], ['people/']);
    assert.equal(none.complete.has(tip), true);
    assert.equal(none.files.has(tip), false);
  } finally {
    await git(A, ['update-ref', '-d', `refs/heads/${tip}`]);
  }
});

// ---- a fast start (optimistic update, a worktree checked once, quiet git) -----------------

// The git commands this process ran while `fn` ran, from git's own trace (GIT_TRACE): the
// commands themselves (`built-in: git …`) and what git started by itself (`run_command: …`).
async function traced(fn) {
  const file = path.join(world.base, 'store-trace.log');
  await fsp.rm(file, { force: true });
  process.env.GIT_TRACE = file;
  let value;
  try { value = await fn(); } finally { delete process.env.GIT_TRACE; }
  const lines = (await fsp.readFile(file, 'utf8').catch(() => '')).split('\n');
  return { value, commands: lines.filter((l) => / built-in: git /.test(l)), started: lines.filter((l) => / run_command: /.test(l)) };
}
// git processes and network commands (fetch, push, ls-remote) started by `fn`, from gitStats().
async function counted(fn) {
  const before = gitStats();
  const value = await fn();
  const after = gitStats();
  return { value, started: after.started - before.started, network: after.network - before.network };
}
const isFetch = (l) => / built-in: git fetch /.test(l);
const fastId = 'fast';

test('gitStats counts every git process started, and fetch, push and ls-remote as network', async () => {
  // (made here, not in a before hook: those may run before the world exists)
  await createSession(A, { id: fastId, title: 'Fast', me: karl, codeCommit: await headSha(A), now: t0 });
  await attach(B, fastId);
  const { started, network } = await counted(async () => {
    await git(A, ['rev-parse', 'HEAD']);
    await git(A, ['-c', 'gc.auto=0', 'ls-remote', 'origin', 'refs/heads/main']);
    await git(A, ['status', '--porcelain']);
  });
  assert.deepEqual({ started, network }, { started: 3, network: 1 });
});

test('optimistic update with a current worktree pushes without a fetch', async () => {
  await refresh(A, fastId);
  const { value: r, started, network } = await counted(() => update(A, fastId, appendOnly(prompt('karl', 'fast one')), { optimistic: true }));
  assert.equal(r.ok, true);
  assert.equal(network, 1, 'the push only');
  assert.ok(started <= 4, `${started} git processes`);
  assert.equal(r.snapshot.head, await remoteSha(A, `conflab-data/${fastId}`));
  assert.equal((await refresh(B, fastId)).log.at(-1).text, 'fast one');
});

test('optimistic update with a stale worktree: the push loses, it fetches and succeeds', async () => {
  await update(B, fastId, appendOnly(prompt('tobias', 'meanwhile')));
  const seen = [];
  const { value: r, network } = await counted(() => update(A, fastId, (snap) => {
    seen.push(snap.log.at(-1).text);
    return appendOnly(prompt('karl', 'after the race'))(snap);
  }, { optimistic: true }));
  assert.equal(r.ok, true);
  assert.deepEqual(seen, ['fast one', 'meanwhile'], 'the second round saw the fetched state');
  assert.equal(network, 3, 'lost push, fetch, push');
  const log = (await refresh(B, fastId)).log;
  assert.deepEqual(log.slice(-2).map((e) => e.text), ['meanwhile', 'after the race']);
  assert.deepEqual(log.map((e) => e.seq), Array.from({ length: log.length }, (_, i) => i + 1));
});

test('optimistic update: a refusal on a snapshot that was not fetched is retried on a fetched one', async () => {
  await refresh(A, fastId);
  await update(B, fastId, appendOnly(prompt('tobias', 'the key')));
  // Refused on A's own (stale) snapshot, accepted on the fetched one.
  const seen = [];
  const r = await update(A, fastId, (snap) => {
    seen.push(snap.log.at(-1).text);
    return snap.log.at(-1).text === 'the key' ? appendOnly(prompt('karl', 'unlocked'))(snap) : { ok: false, reason: 'not-yet' };
  }, { optimistic: true });
  assert.deepEqual(seen, ['after the race', 'the key']);
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.log.at(-1).text, 'unlocked');

  // Refused on both: the answer is the fetched round's, with the fetched snapshot.
  await update(B, fastId, appendOnly(prompt('tobias', 'newer')));
  const seen2 = [];
  const r2 = await update(A, fastId, (snap) => { seen2.push(snap.log.at(-1).text); return { ok: false, reason: `no-${seen2.length}` }; }, { optimistic: true });
  assert.deepEqual(seen2, ['unlocked', 'newer']);
  assert.deepEqual([r2.ok, r2.reason], [false, 'no-2']);
  assert.equal(r2.snapshot.head, await remoteSha(A, `conflab-data/${fastId}`));
  assert.equal(r2.snapshot.log.at(-1).text, 'newer');
});

test('optimistic update: nothing to change on a snapshot that was not fetched is decided on a fetched one', async () => {
  await update(B, fastId, appendOnly(prompt('tobias', 'unseen')));
  const seen = [];
  const r = await update(A, fastId, (snap) => { seen.push(snap.log.at(-1).text); return { ok: true, writes: {}, append: [] }; }, { optimistic: true });
  assert.deepEqual(seen, ['newer', 'unseen']);
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.head, await remoteSha(A, `conflab-data/${fastId}`));
});

test('after a lost push, the fetched round that followed leaves the folder in step: the next optimistic update starts from disk again', async () => {
  assert.equal(await startsUnfetched(A, fastId), true);
  await update(B, fastId, appendOnly(prompt('tobias', 'first in')));
  const r = await update(A, fastId, appendOnly(prompt('karl', 'lost, then shared')), { optimistic: true });
  assert.equal(r.ok, true);
  assert.equal(await startsUnfetched(A, fastId), true, 'fetched and reset since the lost push');
  const { value: next, network } = await counted(() => update(A, fastId, appendOnly(prompt('karl', 'straight in')), { optimistic: true }));
  assert.equal(next.ok, true);
  assert.equal(network, 1, 'the push only');

  // A push that fails otherwise: not in step until the next fetch.
  const hook = path.join(world.remote, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\necho "refused by the test" >&2\nexit 1\n', { mode: 0o755 });
  try {
    await assert.rejects(update(A, fastId, appendOnly(prompt('karl', 'refused')), { optimistic: true }));
  } finally { fs.rmSync(hook); }
  assert.equal(await startsUnfetched(A, fastId), false);
  await refresh(A, fastId);
  assert.equal(await startsUnfetched(A, fastId), true);
});

test('an update without the option always fetches first', async () => {
  await refresh(A, fastId);
  const { value: r, network } = await counted(() => update(A, fastId, appendOnly(prompt('karl', 'plain'))));
  assert.equal(r.ok, true);
  assert.equal(network, 2, 'fetch, push');
});

test('after a first call, update runs none of the worktree checks again; after a git failure it repairs again', async () => {
  await update(A, fastId, appendOnly());
  const checks = (lines) => lines.filter((l) => /--absolute-git-dir|worktree repair|--show-toplevel/.test(l));
  const second = await traced(() => update(A, fastId, appendOnly(prompt('karl', 'no checks'))));
  assert.deepEqual(checks(second.commands), []);
  const old = await originUrl(A);
  await git(A, ['remote', 'set-url', 'origin', path.join(world.base, 'no such remote.git')]);
  try {
    await assert.rejects(update(A, fastId, appendOnly(prompt('karl', 'x'))), { code: 'offline' });
  } finally {
    await git(A, ['remote', 'set-url', 'origin', old]);
  }
  const after = await traced(() => update(A, fastId, appendOnly(prompt('karl', 'repaired'))));
  assert.ok(checks(after.commands).some((l) => /worktree repair/.test(l)), 'the first call after a failure repairs');
  assert.equal(after.commands.filter(isFetch).length, 1, after.commands.join('\n'));
});

test('an optimistic update after a git failure in the folder fetches first', async () => {
  const old = await originUrl(A);
  await git(A, ['remote', 'set-url', 'origin', path.join(world.base, 'no such remote.git')]);
  try {
    await assert.rejects(update(A, fastId, appendOnly(prompt('karl', 'x')), { optimistic: true }), { code: 'offline' });
  } finally {
    await git(A, ['remote', 'set-url', 'origin', old]);
  }
  const { commands } = await traced(() => update(A, fastId, appendOnly(prompt('karl', 'after a failure')), { optimistic: true }));
  assert.equal(commands.filter(isFetch).length, 1, commands.join('\n'));
});

test('an optimistic update after any failed round fetches first, whatever failed: a non-git step, or too many rounds', async () => {
  await refresh(A, fastId);
  // Writing a value JSON cannot hold fails in a file step, not in git.
  await assert.rejects(update(A, fastId, () => ({ ok: true, writes: { 'state.json': { n: 1n } }, append: [] }), { optimistic: true }), TypeError);
  let { commands } = await traced(() => update(A, fastId, appendOnly(prompt('karl', 'after a file step failed')), { optimistic: true }));
  assert.equal(commands.filter(isFetch).length, 1, commands.join('\n'));

  // One round only, which changes nothing on a snapshot that was not fetched: busy.
  await assert.rejects(update(A, fastId, () => ({ ok: true, writes: {}, append: [] }), { optimistic: true, retries: 1 }), { code: 'busy' });
  ({ commands } = await traced(() => update(A, fastId, appendOnly(prompt('karl', 'after busy')), { optimistic: true })));
  assert.equal(commands.filter(isFetch).length, 1, commands.join('\n'));
});

test('appending a log entry needs no diff; a change of files only still checks for one', async () => {
  await refresh(A, fastId);
  const append = await traced(() => update(A, fastId, appendOnly(prompt('karl', 'no diff')), { optimistic: true }));
  assert.deepEqual(append.commands.filter((l) => /\bdiff\b/.test(l)), []);
  const writes = await traced(() => update(A, fastId, () => ({ ok: true, writes: { 'requests/karl.json': { stint: 1, at: t0.toISOString() } }, append: [] })));
  assert.equal(writes.commands.filter((l) => /\bdiff --cached\b/.test(l)).length, 1);
  const same = await traced(() => update(A, fastId, () => ({ ok: true, writes: { 'requests/karl.json': { stint: 1, at: t0.toISOString() } }, append: [] })));
  assert.equal(same.value.ok, true);
  assert.equal(same.commands.filter((l) => /\bcommit\b/.test(l)).length, 0, 'unchanged: no commit');
  await update(A, fastId, () => ({ ok: true, writes: { 'requests/karl.json': null }, append: [] }));
});

// Every git process that `fn` led to, from git's own event trace (GIT_TRACE2_EVENT), with the
// commands that started it: { argv, parents: [argv of each process above it] }.
async function processTree(fn) {
  const file = path.join(world.base, 'store-trace2.json');
  await fsp.rm(file, { force: true });
  process.env.GIT_TRACE2_EVENT = file;
  try { await fn(); } finally { delete process.env.GIT_TRACE2_EVENT; }
  const starts = (await fsp.readFile(file, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((e) => e.event === 'start');
  const bySid = new Map(starts.map((e) => [e.sid, e.argv.join(' ')]));
  return starts.map((e) => {
    const parts = e.sid.split('/');
    const parents = parts.slice(0, -1).map((_, i) => bySid.get(parts.slice(0, i + 1).join('/')) ?? '');
    return { argv: e.argv.join(' '), parents };
  });
}

test('git commands in the data worktree never start automatic maintenance or gc', async () => {
  // Every commit and fetch of the clone would start it. A push's receive-pack on the remote may
  // start its own: that runs on GitHub's side, so it is left out.
  await git(A, ['config', 'gc.auto', '1']);
  await git(A, ['config', 'maintenance.auto', 'true']);
  try {
    const tree = await processTree(async () => {
      await update(B, fastId, appendOnly(prompt('tobias', 'busy')));
      await update(A, fastId, appendOnly(prompt('karl', 'quiet')));
      await refresh(A, fastId);
      await update(A, fastId, appendOnly(prompt('karl', 'quiet again')), { optimistic: true });
    });
    const ours = tree.filter((p) => !p.parents.some((a) => /receive-pack|upload-pack/.test(a)));
    assert.ok(ours.some((p) => / commit /.test(p.argv)) && ours.some((p) => / fetch /.test(p.argv)), 'traced');
    assert.deepEqual(ours.filter((p) => /(^| )(maintenance|gc)( |$)/.test(p.argv)).map((p) => p.argv), []);
  } finally {
    await git(A, ['config', '--unset', 'gc.auto']);
    await git(A, ['config', '--unset', 'maintenance.auto']);
  }
});

test('two starts of one name racing at the server: the push that lands second is refused as a whole, as session-exists, and leaves nothing (pushSession)', async () => {
  const w = await makeWorld(['Karl', 'Tobias']);
  const at = (name) => path.join(w.remote, name);
  // The first push to arrive waits until released; any later one goes through.
  await fsp.writeFile(path.join(w.remote, 'hooks', 'pre-receive'), `#!/bin/sh
cat > /dev/null
if [ -f hold-once ]; then
  rm -f hold-once
  : > held
  i=0
  while [ ! -f release ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
fi
exit 0
`, { mode: 0o755 });
  try {
    const [K, T] = w.clones;
    const start = async (root, me) => {
      const head = await headSha(root);
      const { after } = await prepareSession(root, { id: 'race', title: 'Race', me, codeCommit: head, now: t0 });
      await git(root, ['checkout', '-q', '-b', 'conflab/race']);
      return after.head;
    };
    const [k, t] = [await start(K, karl), await start(T, tobias)];
    await fsp.writeFile(at('hold-once'), '');
    const first = pushSession(K, 'race', k).then(() => null, (err) => err);
    while (!fs.existsSync(at('held'))) await new Promise((r) => setTimeout(r, 20));
    await pushSession(T, 'race', t);
    await fsp.writeFile(at('release'), '');
    const err = await first;
    assert.equal(err?.code, 'session-exists', String(err?.stderr ?? err));
    assert.equal(await remoteSha(K, 'conflab-data/race'), t, 'Tobias\'s session');
    assert.equal(await exists(await dataDir(K, 'race')), false);
    assert.equal(await branchExists(K, 'conflab-data/race'), false);
  } finally {
    await w.cleanup();
  }
});

test('prepareSession puts a first change\'s file writes into the first commit, as well as its log entries', async () => {
  const head = await headSha(A);
  const joined = t0.toISOString();
  const { before, after } = await prepareSession(A, {
    id: 'with-writes', title: 'With writes', me: karl, codeCommit: head, now: t0,
    first: async (s) => ({
      ok: true,
      writes: { 'people/tobias.json': { id: 'tobias', name: 'Tobias Müller', joinedAt: joined }, 'state.json': { ...s.state, stint: 2 } },
      append: [{ kind: 'prompt', by: 'karl', text: 'hi', at: joined, stint: 2 }],
    }),
  });
  try {
    assert.deepEqual(before.people.map((p) => p.id), ['karl']);
    assert.equal(before.state.stint, 1);
    assert.deepEqual(after.people.map((p) => p.id), ['karl', 'tobias']);
    assert.equal(after.state.stint, 2);
    assert.deepEqual(after.log.map((e) => [e.seq, e.kind]), [[1, 'prompt']]);
    const tree = (await git(A, ['ls-tree', '-r', '--name-only', after.head])).stdout.split('\n').filter(Boolean).sort();
    assert.deepEqual(tree, ['.gitattributes', 'log/000001.json', 'people/karl.json', 'people/tobias.json', 'session.json', 'state.json']);
  } finally {
    await dropPrepared(A, 'with-writes');
  }
  // A write to a file Conflab may not write is refused, and nothing is left behind.
  await assert.rejects(prepareSession(A, {
    id: 'bad-writes', title: 'Bad writes', me: karl, codeCommit: head, now: t0,
    first: async () => ({ ok: true, writes: { 'hooks/x.json': {} }, append: [] }),
  }), { code: 'bad-input' });
  assert.equal(fs.existsSync(await dataDir(A, 'bad-writes')), false);
  assert.equal((await git(A, ['for-each-ref', 'refs/heads/conflab-data/bad-writes'])).stdout, '');
});
