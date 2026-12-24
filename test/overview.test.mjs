// The overview from throwaway projects (spec T1, T2, T3): a bare remote, clones, plain git, and
// data branches written as Conflab writes them (JSON.stringify(v, null, 2)).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { makeWorld, NOT_HERE, skipWithoutNoLazyFetch } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { git, headSha, gitDir, GitError } from '../src/git.mjs';
import { checkProject, newCache, LANE_DOTS, LANE_SCAN_MAX } from '../src/overview.mjs';
import {
  iso, as, KARL, STRANGER, commit, push, pushData, reply, PEOPLE, opts, traced,
} from './helpers/overview.mjs';

const TOBIAS = ['Tobias', 'tobias@example.com'];
async function merge(dir, [name, email], branch, message, extra = ['--no-ff']) {
  await git(dir, ['merge', '-q', ...extra, '-m', message, branch], { env: as(name, email) });
  return headSha(dir);
}

describe('the overview of a project with sessions, merges and outside work (T1)', () => {
  let world;
  let K;      // the clone that builds the project
  let R;      // the clone that reads it (never used to make anything)
  const c = {};
  let result;
  let cache;

  before(async () => {
    world = await makeWorld(['Karl', 'Reader']);
    [K, R] = world.clones;
    c.seed = await headSha(K);
    await git(K, ['checkout', '-q', '-b', 'develop']);
    c.d1 = await commit(K, KARL, 'dev.txt');
    await push(K, 'develop');
    // Session "login" (title "Login page", by Karl): three turns and one hand commit by Karl.
    await git(K, ['checkout', '-q', '-b', 'conflab/login', 'develop']);
    c.t1 = await commit(K, KARL, 'login/a.txt', 'conflab: form');
    c.t2 = await commit(K, TOBIAS, 'login/b.txt', 'conflab: check');
    c.t3 = await commit(K, KARL, 'login/c.txt', 'conflab: style');
    c.o1 = await commit(K, KARL, 'login/d.txt', 'by hand');
    await push(K, 'conflab/login');
    // Session "merged": one turn, merged into develop with --no-ff by Karl (outside, hollow).
    await git(K, ['checkout', '-q', '-b', 'conflab/merged', 'develop']);
    c.u1 = await commit(K, TOBIAS, 'merged/a.txt', 'conflab: merged work');
    await push(K, 'conflab/merged');
    await git(K, ['checkout', '-q', 'develop']);
    c.m2 = await merge(K, KARL, 'conflab/merged', 'Merge merged');
    // Session "squashed": two turns, squash-merged into develop.
    await git(K, ['checkout', '-q', '-b', 'conflab/squashed', 'develop']);
    c.v1 = await commit(K, KARL, 'sq/a.txt', 'conflab: one');
    c.v2 = await commit(K, KARL, 'sq/b.txt', 'conflab: two');
    await push(K, 'conflab/squashed');
    await git(K, ['checkout', '-q', 'develop']);
    await git(K, ['merge', '-q', '--squash', 'conflab/squashed']);
    await git(K, ['commit', '-q', '-m', 'Squash squashed'], { env: as(...KARL) });
    c.s3 = await headSha(K);
    await push(K, 'develop');
    // A hand commit on main by someone who never used Conflab, and a feature branch.
    await git(K, ['checkout', '-q', 'main']);
    c.h1 = await commit(K, STRANGER, 'main.txt', 'Hand fix on main');
    await push(K, 'main');
    await git(K, ['checkout', '-q', '-b', 'feature/x']);
    c.f1 = await commit(K, STRANGER, 'feature.txt', 'Feature work');
    await push(K, 'feature/x');
    // A GitHub-style merge of feature/x into develop: Tobias's git name, a noreply address.
    await git(K, ['checkout', '-q', 'develop']);
    c.gh = await merge(K, ['Tobias', '123+tobias@users.noreply.example.com'], 'feature/x', 'Merge pull request #1');
    await push(K, 'develop');

    const people = [{ id: 'karl', name: 'Karl', joinedAt: iso(0) }, { id: 'tobias', name: 'Tobias', joinedAt: iso(1) }];
    await pushData(K, 'login', { title: 'Login page', createdBy: 'karl', people, log: [
      { kind: 'prompt', by: 'karl', text: 'go', at: iso(10), stint: 1 },
      reply('karl', c.t1, iso(11), 'Added the form'), reply('tobias', c.t2, iso(12)), reply('karl', c.t3, iso(50)),
      { ...reply('karl', c.t3, iso(13)), commit: '' },
    ] });
    await pushData(K, 'merged', { title: 'Merged', createdBy: 'tobias', people, log: [reply('tobias', c.u1, iso(30))] });
    await pushData(K, 'squashed', { title: 'Squashed', createdBy: 'karl', people, log: [reply('karl', c.v1, iso(39)), reply('karl', c.v2, iso(40))] });

    cache = newCache();
    result = await checkProject(R, opts(cache));
  });
  after(async () => { await world?.cleanup(); });

  const lane = (key) => result.overview.lanes.find((l) => l.key === key);

  test('lanes: main, develop, sessions by latest activity, the other branch folded (L1, L2, L3)', () => {
    assert.equal(result.kind, 'new');
    const o = result.overview;
    assert.equal(o.noMain, false);
    assert.deepEqual(o.lanes.map((l) => [l.key, l.kind, l.branch, l.label, l.base, l.folded]), [
      ['main', 'main', 'main', 'main', null, false],
      ['develop', 'develop', 'develop', 'develop', 'main', false],
      ['s:login', 'session', 'conflab/login', 'Login page', 'develop', false],
      ['s:squashed', 'session', 'conflab/squashed', 'Squashed', 'develop', false],
      ['s:merged', 'session', 'conflab/merged', 'Merged', 'develop', false],
      ['b:feature/x', 'other', 'feature/x', 'feature/x', 'develop', true],
    ]);
    assert.equal(o.moreHidden, 0);
    assert.equal(o.unreadable, 0);
    assert.equal(lane('s:login').activeAt, iso(50));
    assert.equal(lane('s:login').colour, 0);
    assert.equal(lane('s:merged').colour, 1);
  });

  test('a session lane: fork, waiting, turns, byPerson and dots (L4, L5)', () => {
    const l = lane('s:login');
    assert.equal(l.fork, c.d1);
    assert.equal(l.waiting, 4);
    assert.equal(l.waitingCapped, false);
    assert.equal(l.turns, 3);
    assert.deepEqual(l.byPerson, [{ person: 'karl', turns: 2 }, { person: 'tobias', turns: 1 }]);
    assert.deepEqual(l.dots, [c.t1, c.t2, c.t3, c.o1]);
    assert.equal(l.earlier, 0);
    assert.equal(l.inMain, false);
    assert.equal(l.tip, c.o1);
  });

  test('merged, squashed and other lanes, and main (L5, L6)', () => {
    assert.equal(lane('s:merged').waiting, 0);
    assert.equal(lane('s:merged').inMain, false);
    assert.deepEqual(lane('s:merged').dots, []);
    // "Not in main yet" is worked out from the history: the squash-merged session still waits.
    assert.equal(lane('s:squashed').waiting, 2);
    assert.equal(lane('s:squashed').turns, 2);
    assert.equal(lane('b:feature/x').waiting, 0);
    const main = lane('main');
    assert.deepEqual(main.dots, [c.seed, c.h1]);
    assert.equal(main.earlier, 0);
    const dev = lane('develop');
    assert.equal(dev.dots.at(-1), c.gh);
    assert.equal(dev.waiting, dev.dots.length);
    assert.equal(dev.turns, 1);
  });

  test('turns are filled, outside work is matched by email or git name, or grey (D6)', () => {
    const k = result.overview.commits;
    assert.equal(k[c.t1].kind, 'turn');
    assert.equal(k[c.t1].text, 'Added the form');
    assert.equal(k[c.t1].session, 'login');
    assert.equal(k[c.t1].seq, 2);
    assert.equal(k[c.t1].at, iso(11));
    assert.equal(k[c.t2].kind, 'turn');
    assert.equal(k[c.t2].text, 'check');
    assert.deepEqual([k[c.o1].kind, k[c.o1].person, k[c.o1].name], ['outside', 'karl', 'Karl']);
    assert.deepEqual([k[c.m2].kind, k[c.m2].person, k[c.m2].merge], ['outside', 'karl', true]);
    assert.deepEqual([k[c.gh].kind, k[c.gh].person], ['outside', 'tobias']);
    assert.deepEqual([k[c.h1].kind, k[c.h1].person, k[c.h1].name, k[c.h1].text], ['outside', null, 'Stranger', 'Hand fix on main']);
    assert.equal(k[c.seed].person, null);
  });

  test('merges list their paths against the first parent (D12)', () => {
    const k = result.overview.commits;
    assert.deepEqual(k[c.m2].files, ['merged/a.txt']);
    assert.deepEqual([...k[c.gh].files].sort(), ['feature.txt', 'main.txt']);
    assert.equal(k[c.gh].fileCount, 2);
  });

  test('people: me first, then those named, with their project colours; no email anywhere (D7, P2)', () => {
    assert.deepEqual(result.overview.people, [
      { id: 'karl', name: 'Karl', colour: 0, isMe: true }, { id: 'tobias', name: 'Tobias', colour: 1, isMe: false },
    ]);
    const json = JSON.stringify(result.overview);
    assert.doesNotMatch(json, /@|example\.|noreply/, 'no email address');
  });

  test('the history: every commit of every lane, newest first, a commit after its children (D8, H1)', () => {
    const { rows, rowsCut, commits } = result.overview;
    assert.equal(rowsCut, false);
    assert.deepEqual(new Set(rows), new Set([c.seed, c.d1, c.t1, c.t2, c.t3, c.o1, c.u1, c.m2, c.v1, c.v2, c.s3, c.h1, c.f1, c.gh]));
    assert.equal(rows.length, 14);
    assert.equal(rows[0], c.gh);
    rows.forEach((s, i) => {
      for (const p of commits[s].parents) if (rows.includes(p)) assert.ok(rows.indexOf(p) > i, `${s} before its parent`);
    });
    // A turn shows in the history as it does on a lane.
    assert.equal(commits[c.u1].kind, 'turn');
  });

  test('which lane owns each commit (H3)', () => {
    const lane = (s) => result.overview.commits[s].lane;
    assert.deepEqual([c.h1, c.seed].map(lane), ['main', 'main']);
    assert.deepEqual([c.gh, c.s3, c.m2, c.d1].map(lane), ['develop', 'develop', 'develop', 'develop']);
    assert.deepEqual([c.o1, c.t3, c.t2, c.t1].map(lane), ['s:login', 's:login', 's:login', 's:login']);
    assert.deepEqual([c.v2, c.v1].map(lane), ['s:squashed', 's:squashed']);
    // Reached from develop only through a merge's second parent: its own lane walks to it.
    assert.equal(lane(c.u1), 's:merged');
    assert.equal(lane(c.f1), 'b:feature/x');
  });

  test('rowsCut at a small HISTORY_MAX (T1, E7)', async () => {
    const r = await checkProject(R, opts(newCache(), { historyMax: 5 }));
    assert.equal(r.overview.rows.length, 5);
    assert.equal(r.overview.rowsCut, true);
    assert.equal(r.overview.rows[0], c.gh);
  });

  test('nothing moved but the people list: names and colours follow it, and no git log runs (D7)', async () => {
    // A people read that failed before and succeeded since: Karl's colour and Tobias's name moved.
    const later = [{ ...PEOPLE[0], colour: 5 }, { ...PEOPLE[1], name: 'Tobi' }];
    const { result: r, logs } = await traced(() => checkProject(R, opts(cache, { people: () => later })));
    assert.equal(logs, 0);
    assert.equal(r.kind, 'new');
    const o = r.overview;
    assert.deepEqual(o.people, [{ id: 'karl', name: 'Karl', colour: 5, isMe: true }, { id: 'tobias', name: 'Tobi', colour: 1, isMe: false }]);
    assert.equal(o.lanes.find((l) => l.key === 's:login').colour, 5);
    assert.equal(o.lanes.find((l) => l.key === 's:merged').colour, 1);
    assert.deepEqual([o.commits[c.t2].person, o.commits[c.t2].name], ['tobias', 'Tobi']);
    assert.deepEqual([o.commits[c.t1].person, o.commits[c.t1].name], ['karl', 'Karl']);
    // Outside work keeps its git name and its person.
    assert.deepEqual([o.commits[c.gh].person, o.commits[c.gh].name], ['tobias', 'Tobias']);
    // The rest of the picture is the one already drawn.
    const { people, lanes, commits, ...rest } = o;
    const { people: p0, lanes: l0, commits: k0, ...rest0 } = result.overview;
    assert.deepEqual(rest, rest0);
    assert.deepEqual(lanes.map(({ colour, ...l }) => l), l0.map(({ colour, ...l }) => l));
    assert.deepEqual(Object.keys(commits), Object.keys(k0));
    // The first picture is not changed under the engine's feet.
    assert.equal(result.overview.commits[c.t2].name, 'Tobias');
    assert.equal(result.overview.lanes.find((l) => l.key === 's:login').colour, 0);
    // The same list again is nothing new; the first list again is.
    assert.deepEqual(await checkProject(R, opts(cache, { people: () => later })), { kind: 'same' });
    const back = await checkProject(R, opts(cache));
    assert.equal(back.kind, 'new');
    assert.deepEqual(back.overview, result.overview);
  });

  test('nothing moved: same; a branch deleted on the remote is not drawn and its ref stays here (D4)', async () => {
    assert.deepEqual(await checkProject(R, opts(cache)), { kind: 'same' });
    await git(K, ['push', '-q', 'origin', '--delete', 'feature/x']);
    const again = await checkProject(R, opts(cache));
    assert.equal(again.kind, 'new');
    assert.equal(again.overview.lanes.some((l) => l.branch === 'feature/x'), false);
    assert.equal((await git(R, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/feature/x'], { allowFail: true })).code, 0);
  });

  test('main moving under an unchanged develop: a lane read from the cache is in main (L6)', async () => {
    const before = await checkProject(R, opts(cache));
    assert.equal(before.kind, 'same');
    // develop's work, the merged session with it, comes into main; develop does not move.
    await git(K, ['push', '-q', 'origin', 'refs/heads/develop:refs/heads/main']);
    const after = await checkProject(R, opts(cache));
    assert.equal(after.kind, 'new');
    const merged = after.overview.lanes.find((l) => l.key === 's:merged');
    assert.equal(merged.waiting, 0);
    assert.equal(merged.inMain, true);
  });

  test('the history is read again when, and only when, the set of lane tips changes (D8, D10)', async () => {
    // Nothing moved: no read at all.
    const same = await traced(() => checkProject(R, opts(cache)));
    assert.deepEqual([same.result, same.historyReads], [{ kind: 'same' }, 0]);
    // main moves on by a commit of its own: the rows start with it.
    const onMain = (await git(K, ['commit-tree', `${c.gh}^{tree}`, '-p', c.gh, '-m', 'On main'], { env: as(...KARL) })).stdout.trim();
    await git(K, ['push', '-q', 'origin', `${onMain}:refs/heads/main`]);
    const moved = await traced(() => checkProject(R, opts(cache)));
    assert.equal(moved.result.overview.rows[0], onMain);
    assert.equal(moved.historyReads, 1);
    // Only a data tip moves, no lane tip: the check runs, the history is not read, its rows stay.
    await pushData(K, 'merged', { title: 'Merged', createdBy: 'tobias', people: [], log: [
      reply('tobias', c.u1, iso(30)), { kind: 'prompt', by: 'karl', text: 'more', at: iso(60), stint: 2 },
    ] });
    const data = await traced(() => checkProject(R, opts(cache)));
    assert.equal(data.result.kind, 'new');
    assert.equal(data.historyReads, 0);
    assert.deepEqual(data.result.overview.rows, moved.result.overview.rows);
  });
});

describe('main and develop by their real names (D2)', () => {
  test('HEAD naming "development" with main present: the git-flow case', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      await git(K, ['checkout', '-q', '-b', 'development']);
      await commit(K, KARL, 'dev.txt');
      await push(K, 'development');
      await git(world.remote, ['symbolic-ref', 'HEAD', 'refs/heads/development']);
      const r = await checkProject(R, opts(newCache()));
      assert.deepEqual(r.overview.lanes.map((l) => [l.key, l.branch, l.base]), [['main', 'main', null], ['develop', 'development', 'main']]);
    } finally { await world.cleanup(); }
  });

  test('no main branch at all: noMain', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      await git(K, ['checkout', '-q', '-b', 'trunk2']);
      await push(K, 'trunk2');
      await git(world.remote, ['symbolic-ref', 'HEAD', 'refs/heads/nowhere']);
      await git(K, ['push', '-q', 'origin', '--delete', 'main']);
      const r = await checkProject(R, opts(newCache()));
      assert.equal(r.overview.noMain, true);
      assert.deepEqual(r.overview.lanes, []);
    } finally { await world.cleanup(); }
  });
});

describe('what a check leaves behind, and what it does with odd projects', () => {
  let world;
  let K;
  let R;
  let turn;
  before(async () => {
    world = await makeWorld(['Karl', 'Reader']);
    [K, R] = world.clones;
    await git(K, ['checkout', '-q', '-b', 'conflab/one']);
    turn = await commit(K, KARL, 'one.txt', 'conflab: one');
    await push(K, 'conflab/one');
    await pushData(K, 'one', { title: 'One', createdBy: 'karl', people: [{ id: 'karl', name: 'Karl', joinedAt: iso(0) }], log: [reply('karl', turn, iso(5), 'First turn')] });
  });
  after(async () => { await world?.cleanup(); });

  // Every file in the git folder with its content hash, except objects.
  async function gitFiles(dir) {
    const root = await gitDir(dir);
    const out = new Map();
    for (const name of await fsp.readdir(root, { recursive: true })) {
      const rel = name.split(path.sep).join('/');
      if (rel.startsWith('objects/')) continue;
      const p = path.join(root, name);
      if (!(await fsp.lstat(p)).isFile()) continue;
      out.set(rel, crypto.createHash('sha1').update(await fsp.readFile(p)).digest('hex'));
    }
    return out;
  }
  const state = async (dir) => ({
    head: (await git(dir, ['symbolic-ref', '-q', 'HEAD'], { allowFail: true })).stdout + (await git(dir, ['rev-parse', 'HEAD'])).stdout,
    status: (await git(dir, ['status', '--porcelain'])).stdout,
    index: (await git(dir, ['ls-files', '-s'])).stdout,
    stash: (await git(dir, ['stash', 'list'], { allowFail: true })).stdout,
    config: (await git(dir, ['config', '--list', '--local'])).stdout,
    localRefs: (await git(dir, ['for-each-ref', '--format=%(objectname) %(refname)'])).stdout
      .split('\n').filter((l) => l && !l.includes(' refs/remotes/origin/')).join('\n'),
  });

  test('the footprint: only remote-tracking refs and objects change (T2, G4, Review Focus 4)', async () => {
    // The reader's own branches and tags, named like the shared ones, and an unpushed commit:
    // a local develop, a tag main, a conflab/one of its own, and a branch named like the turn's
    // 7-character prefix. A stash, a staged change and an untracked file.
    await git(R, ['checkout', '-q', '-b', 'develop']);
    const mine = await commit(R, KARL, 'mine.txt', 'mine, not pushed');
    await git(R, ['tag', 'main']);
    await git(R, ['branch', 'conflab/one', 'HEAD']);
    await git(R, ['branch', turn.slice(0, 7), mine]);
    await fsp.writeFile(path.join(R, 'mine.txt'), 'stashed\n');
    await git(R, ['stash', 'push', '-q', '-m', 'mine']);
    await fsp.writeFile(path.join(R, 'mine.txt'), 'staged\n');
    await git(R, ['add', 'mine.txt']);
    await fsp.writeFile(path.join(R, 'untracked.txt'), 'mine\n');
    const before = await state(R);
    assert.match(before.stash, /mine/);
    const filesBefore = await gitFiles(R);
    const r = await checkProject(R, opts(newCache()));
    // Before anything else runs git here (git status may refresh the index file).
    const filesAfter = await gitFiles(R);
    assert.equal(r.kind, 'new');
    // Read from the shared tips, never from the reader's own names: no develop lane, although
    // the reader has a local develop.
    assert.equal(r.overview.lanes.some((l) => l.key === 'develop'), false);
    const one = r.overview.lanes.find((l) => l.key === 's:one');
    assert.equal(one.tip, turn);
    assert.equal(one.waiting, 1);
    assert.deepEqual(one.dots, [turn]);
    assert.equal(r.overview.commits[turn].text, 'First turn');
    assert.equal(r.overview.commits[mine], undefined);
    assert.deepEqual(await state(R), before);
    const allowed = (rel) => rel.startsWith('refs/remotes/origin/') || rel.startsWith('logs/refs/remotes/origin/');
    const changed = [...new Set([...filesBefore.keys(), ...filesAfter.keys()])]
      .filter((rel) => filesBefore.get(rel) !== filesAfter.get(rel) && !allowed(rel));
    assert.deepEqual(changed, []);
    assert.equal(fs.existsSync(path.join(await gitDir(R), 'FETCH_HEAD')), false);
    const fsck = await git(R, ['fsck']);
    assert.doesNotMatch(fsck.stdout + fsck.stderr, /warning|error/i);
    const gc = await git(R, ['gc', '-q']);
    assert.doesNotMatch(gc.stdout + gc.stderr, /warning|error/i);
  });

  test('turns are read although the project marks JSON as binary (Review Focus 1)', async () => {
    const attributes = path.join(await gitDir(R), 'info', 'attributes');
    await fsp.mkdir(path.dirname(attributes), { recursive: true });
    await fsp.writeFile(attributes, '*.json binary\n* -diff\n');
    try {
      const r = await checkProject(R, opts(newCache()));
      const tip = r.overview.lanes.find((l) => l.key === 's:one').tip;
      assert.equal(r.overview.commits[tip].kind, 'turn');
    } finally {
      await fsp.rm(attributes, { force: true });
    }
  });

  test('a remote that does not answer within the timeout is offline (Review Focus 3)', async () => {
    // The stand-in upload-pack notes its pid and sleeps. Only git is stopped at the timeout, so
    // the sleep outlives it and is stopped here.
    // The clean-up in `finally` only cleans up, so a failure in the check is the one reported.
    const pids = path.join(world.base, 'upload-pack.pids');
    await git(R, ['config', 'remote.origin.uploadpack', `echo $$ >> '${pids}'; exec sleep 30 #`]);
    let ran = [];
    try {
      const started = Date.now();
      await assert.rejects(checkProject(R, opts(newCache(), { timeouts: { read: 300, fetch: 300 } })), { code: 'offline' });
      assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
    } finally {
      await git(R, ['config', '--unset', 'remote.origin.uploadpack']);
      ran = fs.existsSync(pids) ? (await fsp.readFile(pids, 'utf8')).split('\n').filter((p) => /^\d+$/.test(p)) : [];
      for (const pid of ran) {
        try { process.kill(Number(pid)); } catch { /* already gone */ }
      }
    }
    assert.ok(ran.length > 0, 'the stand-in upload-pack ran');
  });

  test('every step is one git command; onFetch brackets the fetch; onDataTips gets the data tips', async () => {
    const world2 = await makeWorld(['Karl', 'Reader']);
    try {
      const [K2, R2] = world2.clones;
      await git(K2, ['checkout', '-q', '-b', 'conflab/two']);
      const t = await commit(K2, KARL, 'two.txt', 'conflab: two');
      await push(K2, 'conflab/two');
      const dataTip = await pushData(K2, 'two', { title: 'Two', createdBy: 'karl', people: [], log: [reply('karl', t, iso(5))] });
      const events = [];
      let steps = 0;
      const r = await checkProject(R2, opts(newCache(), {
        step: (fn) => { steps += 1; return fn(); },
        onFetch: (on) => events.push(on ? 'fetch on' : 'fetch off'),
        onDataTips: async (tips) => { events.push(`tips ${[...tips].join(',')}`); },
      }));
      assert.equal(r.kind, 'new');
      assert.deepEqual(events, ['fetch on', 'fetch off', `tips two,${dataTip}`]);
      assert.ok(steps >= 8, `steps: ${steps}`);
    } finally { await world2.cleanup(); }
  });
});

describe('a session log too big to read whole (G6)', () => {
  test('is read once up to the cap, and the sessions after it are still read', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      await git(K, ['checkout', '-q', '-b', 'conflab/aaa-big']);
      const big = await commit(K, KARL, 'big.txt', 'conflab: big');
      await push(K, 'conflab/aaa-big');
      await git(K, ['checkout', '-q', '-b', 'conflab/bbb', 'main']);
      const small = await commit(K, KARL, 'small.txt', 'conflab: small');
      await push(K, 'conflab/bbb');
      // About 18 MiB of matching lines, over DATA_GREP_BYTES_MAX (16 MiB), in a log file
      // after the session's turn.
      const huge = `{\n  "files": [\n${`    "${'x'.repeat(1000)}",\n`.repeat(18000)}    "end"\n  ]\n}\n`;
      await pushData(K, 'aaa-big', { title: 'Big', createdBy: 'karl', people: [], log: [reply('karl', big, iso(5), 'Big turn')], logFiles: [['000002.json', huge]] });
      await pushData(K, 'bbb', { title: 'Small', createdBy: 'karl', people: [], log: [reply('karl', small, iso(6), 'Small turn')] });
      // Nothing moves on the remote between the checks.
      const cache = newCache();
      const first = await checkProject(R, opts(cache));
      assert.equal(first.kind, 'new');
      assert.equal(first.overview.commits[big].text, 'Big turn');
      assert.equal(first.overview.commits[small].kind, 'outside');
      // The session after the cut was not read, so the next check is not "same": the big log is
      // not read again, and the session after it is. No lane tip moved, so neither is the history.
      const { result: second, historyReads } = await traced(() => checkProject(R, opts(cache)));
      assert.equal(historyReads, 0);
      assert.equal(second.kind, 'new');
      assert.equal(second.overview.commits[big].text, 'Big turn');
      assert.equal(second.overview.commits[small].kind, 'turn');
      assert.equal(second.overview.commits[small].text, 'Small turn');
      // Every log is read now: only then is nothing new.
      assert.deepEqual(await checkProject(R, opts(cache)), { kind: 'same' });
    } finally { await world.cleanup(); }
  });

  test('a data tip still missing after the fetch is not kept: the next check reads it', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      await git(K, ['checkout', '-q', '-b', 'conflab/one']);
      const turn = await commit(K, KARL, 'one.txt', 'conflab: one');
      await push(K, 'conflab/one');
      await git(R, ['fetch', '-q', 'origin']);
      await pushData(K, 'one', { title: 'One', createdBy: 'karl', people: [], log: [reply('karl', turn, iso(5), 'First turn')] });
      // The first check's fetch reaches a repository without the data branch, so its tip stays
      // missing here; the remote itself does not move between the checks.
      const empty = path.join(world.base, 'empty.git');
      await git(world.base, ['init', '-q', '--bare', empty]);
      const url = (await git(R, ['config', 'remote.origin.url'])).stdout.trim();
      const cache = newCache();
      const first = await checkProject(R, opts(cache, {
        onFetch: (on) => execFileSync('git', ['-C', R, 'config', 'remote.origin.url', on ? empty : url]),
      }));
      assert.equal(first.kind, 'new');
      assert.equal(first.overview.commits[turn].kind, 'outside');
      assert.equal(cache.key, null);
      const second = await checkProject(R, opts(cache));
      assert.equal(second.kind, 'new');
      assert.equal(second.overview.commits[turn].text, 'First turn');
    } finally { await world.cleanup(); }
  });
});

describe('root commits, commits with very many files, and turns only in the history', () => {
  // A commit made with plumbing: `files` as [name, text], on `parent` (none for a root).
  async function plumbingCommit(dir, who, files, message, parent = null) {
    const blobs = new Map();
    const lines = [];
    for (const [name, text] of files) {
      if (!blobs.has(text)) blobs.set(text, (await git(dir, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim());
      lines.push(`100644 blob ${blobs.get(text)}\t${name}\n`);
    }
    const tree = (await git(dir, ['mktree'], { input: lines.join('') })).stdout.trim();
    const args = ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message];
    return (await git(dir, args, { env: as(...who) })).stdout.trim();
  }

  test('a root commit lists its files in every read, although log.showRoot is false here', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      const seed = await headSha(K);
      // A branch with a history of its own: its root is a dot of its lane.
      const other = await plumbingCommit(K, STRANGER, [['other.txt', 'other\n']], 'Unrelated start');
      await git(K, ['push', '-q', 'origin', `${other}:refs/heads/other`]);
      await git(R, ['config', 'log.showRoot', 'false']);
      // The lanes' reads only: main's log and the dots of another lane.
      const lanesOnly = await checkProject(R, opts(newCache(), { historyMax: 0 }));
      assert.deepEqual(lanesOnly.overview.lanes.find((l) => l.key === 'main').dots, [seed]);
      assert.deepEqual(lanesOnly.overview.lanes.find((l) => l.key === 'b:other').dots, [other]);
      assert.deepEqual(lanesOnly.overview.commits[seed].files, ['README.md']);
      assert.deepEqual(lanesOnly.overview.commits[other].files, ['other.txt']);
      // main moves on by LANE_DOTS commits: its root is read by the history only.
      for (let i = 0; i < LANE_DOTS; i++) await git(K, ['commit', '-q', '--allow-empty', '-m', `step ${i}`], { env: as(...KARL) });
      await push(K, 'main');
      const r = await checkProject(R, opts(newCache()));
      assert.equal(r.overview.lanes.find((l) => l.key === 'main').dots.includes(seed), false);
      assert.ok(r.overview.rows.includes(seed));
      assert.deepEqual(r.overview.commits[seed].files, ['README.md']);
    } finally { await world.cleanup(); }
  });

  test('a commit listing more paths than a read may hold still shows, its file list marked cut', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      const seed = await headSha(K);
      // About 2.4 MiB of paths: over LANE_BYTES_MAX (2 MiB), under HISTORY_BYTES_MAX (16 MiB).
      const count = 23000;
      const names = Array.from({ length: count }, (_, i) => `${String(i).padStart(6, '0')}${'p'.repeat(94)}.txt`);
      const readme = await fsp.readFile(path.join(K, 'README.md'), 'utf8');
      const big = await plumbingCommit(K, KARL, [...names.map((n) => [n, 'x\n']), ['README.md', readme]], 'Add many files', seed);
      await git(K, ['push', '-q', 'origin', `${big}:refs/heads/main`]);
      // main's own read is cut in the commit's file list: the commit is still a dot, marked.
      const lanesOnly = await checkProject(R, opts(newCache(), { historyMax: 0 }));
      assert.deepEqual(lanesOnly.overview.lanes.find((l) => l.key === 'main').dots, [big]);
      const cut = lanesOnly.overview.commits[big];
      assert.equal(cut.filesCut, true);
      assert.ok(cut.fileCount > 0 && cut.fileCount < count, `fileCount ${cut.fileCount}`);
      assert.deepEqual(cut.files, names.slice(0, cut.files.length));
      // The history reads it whole, and a whole read wins over the cut one.
      const cache = newCache();
      const whole = await checkProject(R, opts(cache));
      assert.deepEqual(whole.overview.rows, [big, seed]);
      assert.equal(Object.hasOwn(whole.overview.commits[big], 'filesCut'), false);
      assert.equal(whole.overview.commits[big].fileCount, count);
      // A cut read never replaces a whole one: main moves on, main's own read cuts the commit
      // again, and the history reads nothing (historyMax 0), so only the cached record is whole.
      const next = (await git(K, ['commit-tree', `${big}^{tree}`, '-p', big, '-m', 'Next'], { env: as(...KARL) })).stdout.trim();
      await git(K, ['push', '-q', 'origin', `${next}:refs/heads/main`]);
      const again = await checkProject(R, opts(cache, { historyMax: 0 }));
      assert.deepEqual(again.overview.lanes.find((l) => l.key === 'main').dots, [big, next]);
      assert.equal(Object.hasOwn(again.overview.commits[big], 'filesCut'), false);
      assert.equal(again.overview.commits[big].fileCount, count);
    } finally { await world.cleanup(); }
  });

  test('a history read cut by its byte cap: rowsCut, and the last row kept has its file list marked cut (D8, D11)', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      const seed = await headSha(K);
      // About 100 KiB of paths in one commit, then LANE_DOTS empty commits on main, so the big one
      // is no dot (a lane's read would read it whole) and its record comes last in a cut history.
      const names = Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(4, '0')}${'p'.repeat(96)}.txt`);
      const readme = await fsp.readFile(path.join(K, 'README.md'), 'utf8');
      const big = await plumbingCommit(K, KARL, [...names.map((n) => [n, 'x\n']), ['README.md', readme]], 'Add many files', seed);
      await git(K, ['reset', '-q', '--hard', big]);
      for (let i = 0; i < LANE_DOTS; i++) await git(K, ['commit', '-q', '--allow-empty', '-m', `step ${i}`], { env: as(...KARL) });
      await push(K, 'main');
      const r = await checkProject(R, opts(newCache(), { historyBytes: 32 * 1024 }));
      const { rows, rowsCut, commits } = r.overview;
      assert.equal(rowsCut, true);
      assert.equal(rows.length, LANE_DOTS + 1);
      assert.equal(rows.at(-1), big);
      assert.equal(commits[big].filesCut, true);
      assert.ok(commits[big].fileCount > 0 && commits[big].fileCount < names.length, `fileCount ${commits[big].fileCount}`);
      assert.equal(rows.includes(seed), false);
    } finally { await world.cleanup(); }
  });

  test('outside work is matched to a person whose only turn is in the history, not a dot (D6)', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      await git(K, ['checkout', '-q', '-b', 'conflab/long']);
      // Tobias's one turn, then LANE_DOTS commits by Karl and one by hand by Tobias: the turn is
      // older than every dot of the lane.
      const first = await commit(K, TOBIAS, 'long/first.txt', 'conflab: first');
      for (let i = 0; i < LANE_DOTS; i++) await git(K, ['commit', '-q', '--allow-empty', '-m', `step ${i}`], { env: as(...KARL) });
      const hand = await commit(K, TOBIAS, 'long/hand.txt', 'by hand');
      await push(K, 'conflab/long');
      await pushData(K, 'long', { title: 'Long', createdBy: 'karl', people: [], log: [reply('tobias', first, iso(5))] });
      const r = await checkProject(R, opts(newCache()));
      const l = r.overview.lanes.find((x) => x.key === 's:long');
      assert.equal(l.dots.includes(first), false);
      assert.equal(l.dots.at(-1), hand);
      assert.deepEqual([r.overview.commits[hand].kind, r.overview.commits[hand].person], ['outside', 'tobias']);
      assert.equal(r.overview.commits[first].kind, 'turn');
    } finally { await world.cleanup(); }
  });
});

describe('a branch name holding a right-to-left override (G5)', () => {
  test('its lane label holds no bidirectional control; the lane is still found by its exact name and read', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      const name = 'fix-\u202eexe.txt';
      await git(K, ['checkout', '-q', '-b', name]);
      const sha = await commit(K, STRANGER, 'rtl.txt', 'Right to left');
      await push(K, name);
      const r = await checkProject(R, opts(newCache()));
      const lane = r.overview.lanes.find((l) => l.tip === sha);
      assert.ok(lane, 'the lane is drawn');
      assert.deepEqual([lane.key, lane.label, lane.branch], ['b:fix-exe.txt', 'fix-exe.txt', 'fix-exe.txt']);
      assert.equal(lane.waiting, 1);
      assert.deepEqual(lane.dots, [sha]);
      assert.equal(r.overview.commits[sha].text, 'Right to left');
      assert.doesNotMatch(JSON.stringify(r.overview), /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
    } finally { await world.cleanup(); }
  });
});

describe('what the screen is told about what it cannot draw whole (E6, L5)', () => {
  test('a branch whose tip cannot be fetched counts as unreadable and gets no lane', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      await git(K, ['checkout', '-q', '-b', 'feature/away']);
      const away = await commit(K, STRANGER, 'away.txt', 'Away');
      await push(K, 'feature/away');
      // The check's fetch reaches a repository without the branch, so its tip stays missing here.
      const empty = path.join(world.base, 'empty.git');
      await git(world.base, ['init', '-q', '--bare', empty]);
      const url = (await git(R, ['config', 'remote.origin.url'])).stdout.trim();
      const r = await checkProject(R, opts(newCache(), {
        onFetch: (on) => execFileSync('git', ['-C', R, 'config', 'remote.origin.url', on ? empty : url]),
      }));
      assert.equal(r.overview.unreadable, 1);
      assert.equal(r.overview.lanes.some((l) => l.tip === away), false);
      assert.deepEqual(r.overview.lanes.map((l) => l.key), ['main']);
    } finally { await world.cleanup(); }
  });

  test('a lane with more than LANE_DOTS commits waiting counts the rest as earlier; past LANE_SCAN_MAX it says so', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [K, R] = world.clones;
      const seed = await headSha(K);
      // LANE_SCAN_MAX + 5 empty commits on `long` in one fast-import, and LANE_DOTS + 3 on `short`.
      const stream = (ref, n) => Array.from({ length: n }, (_, i) => [
        `commit refs/heads/${ref}`,
        `committer Stranger <stranger@example.com> ${1765360800 + i} +0000`,
        `data ${`${ref} ${i}`.length}`, `${ref} ${i}`,
        ...(i === 0 ? [`from ${seed}`] : []), '',
      ].join('\n')).join('');
      await git(K, ['fast-import', '--quiet'], { input: stream('long', LANE_SCAN_MAX + 5) + stream('short', LANE_DOTS + 3) });
      await git(K, ['push', '-q', 'origin', 'refs/heads/long:refs/heads/long', 'refs/heads/short:refs/heads/short']);
      const r = await checkProject(R, opts(newCache()));
      const long = r.overview.lanes.find((l) => l.key === 'b:long');
      assert.deepEqual([long.waiting, long.waitingCapped, long.dots.length, long.earlier],
        [LANE_SCAN_MAX + 1, true, LANE_DOTS, LANE_SCAN_MAX + 1 - LANE_DOTS]);
      const short = r.overview.lanes.find((l) => l.key === 'b:short');
      assert.deepEqual([short.waiting, short.waitingCapped, short.dots.length, short.earlier], [LANE_DOTS + 3, false, LANE_DOTS, 3]);
      assert.equal(r.overview.commits[short.dots.at(-1)].text, `short ${LANE_DOTS + 2}`);
    } finally { await world.cleanup(); }
  });
});

describe('a partial clone (made with --filter)', () => {
  test('the session logs cannot be read: the check fails and keeps nothing', { skip: skipWithoutNoLazyFetch }, async () => {
    // A remote of its own, with uploadpack.allowFilter set: git (2.47.1, macOS) ignored --filter
    // even so for a file:// remote whose path has a non-ASCII character, and the world's has one.
    const world = await makeWorld(['Karl']);
    const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-partial-'));
    try {
      const [K] = world.clones;
      const remote = path.join(base, 'remote.git');
      await git(base, ['init', '-q', '--bare', remote]);
      await git(remote, ['config', 'uploadpack.allowFilter', 'true']);
      await git(K, ['remote', 'add', 'partial', remote]);
      await git(K, ['checkout', '-q', '-b', 'conflab/one']);
      const turn = await commit(K, KARL, 'one.txt', 'conflab: one');
      await git(K, ['push', '-q', 'partial', 'refs/heads/*:refs/heads/*']);
      const dataTip = await pushData(K, 'one', { title: 'One', createdBy: 'karl', people: [], log: [reply('karl', turn, iso(5), 'First turn')] });
      await git(K, ['push', '-q', 'partial', `${dataTip}:refs/heads/conflab-data/one`]);
      const P = path.join(base, 'partial');
      await git(base, ['clone', '-q', '--filter=blob:none', '--no-checkout', pathToFileURL(remote).href, P]);
      const cache = newCache();
      await assert.rejects(checkProject(P, opts(cache)), (err) => err instanceof GitError && NOT_HERE.test(err.stderr));
      assert.equal(cache.logs.has('one'), false);
      assert.equal(cache.key, null);

      // A session whose data was written here (its blobs are here) is read with the other one:
      // older git prints the error but exits 0. Neither log is kept.
      const mine = await pushData(P, 'mine', { title: 'Mine', createdBy: 'karl', people: [], log: [reply('karl', turn, iso(6), 'Mine')] });
      const raw = await git(P, ['grep', '-e', 'kind', mine, dataTip, '--'], { env: { GIT_NO_LAZY_FETCH: '1' }, allowFail: true });
      assert.match(raw.stderr, NOT_HERE);
      assert.ok([0, 128].includes(raw.code), String(raw.code));
      await assert.rejects(checkProject(P, opts(cache)), (err) => err instanceof GitError && NOT_HERE.test(err.stderr));
      assert.deepEqual([...cache.logs.keys()], []);
      assert.equal(cache.key, null);
    } finally {
      await world.cleanup();
      await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});
