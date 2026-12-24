// The engine: one colour per person across the project, the project picture, and whether the project is public.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git, GitError } from '../src/git.mjs';
import { claudeStats } from '../src/claude.mjs';
import { localPath } from '../src/local.mjs';
import { PEOPLE_FETCH_MAX } from '../src/engine.mjs';
import { ConflabError } from '../src/errors.mjs';
import { checkProject } from '../src/overview.mjs';
import {
  monotonicClock, cost, setup, calls, dataText, until, gate, gitTrace, replies, lastItem, colours,
  prompt, JOIN_GIT_MAX, remoteRefs, hereLeft,
} from './helpers/engine.mjs';

// The session ids whose data branch the fetches among `lines` name, once per fetch.
const fetchedData = (lines) => lines.filter((l) => / built-in: git fetch /.test(l))
  .flatMap((l) => [...l.matchAll(/refs\/heads\/conflab-data\/([a-z0-9-]+):/g)].map((m) => m[1]));

// Karl starts "first" and Tobias joins; then Tobias starts "second" and Karl joins, each a second
// apart: the per-session rule would give Tobias colour 0 in "second". Both end on "second".
async function twoSessions(w) {
  const [A, B] = w.engines;
  await A.init();
  await A.startSession('First');
  w.now.advance(1000);
  await B.init();
  await B.joinSession('first');
  for (const e of [A, B]) await e.tick();
  w.now.advance(1000);
  await B.startSession('Second');
  w.now.advance(1000);
  await A.joinSession('second');
  for (const e of [A, B]) await e.tick();
}

describe('one colour per person across the project (T9)', () => {
  test('the same colour in two sessions joined in opposite order, on both computers; a later joiner moves no one', async () => {
    const w = await setup(['Karl', 'Tobias', 'Ann']);
    try {
      const [A, B, C] = w.engines;
      await twoSessions(w);
      assert.equal(A.view().session.id, 'second');
      assert.deepEqual(colours(A), { karl: 0, tobias: 1 });
      assert.deepEqual(colours(B), { karl: 0, tobias: 1 });
      // A listing round: two computers with the same information agree.
      for (let i = 0; i < 5; i++) for (const e of [A, B]) await e.tick();
      assert.deepEqual(Object.fromEntries(A.colourMap), Object.fromEntries(B.colourMap));

      w.now.advance(1000);
      await C.init();
      await C.joinSession('second');
      for (let i = 0; i < 5; i++) for (const e of [A, B, C]) await e.tick();
      for (const e of [A, B, C]) {
        assert.deepEqual(colours(e), { karl: 0, tobias: 1, ann: 2 });
        assert.deepEqual(Object.fromEntries(e.colourMap), { karl: 0, tobias: 1, ann: 2 });
      }
    } finally { await w.close(); }
  });

  test('a restarted Conflab has the project colours in its first view (Review Focus 5)', async () => {
    const w = await setup(['Karl', 'Tobias']);
    try {
      await twoSessions(w);
      const B2 = w.engine(1);
      const seen = [];
      B2.on('change', (v) => seen.push(v));
      await B2.init();
      assert.ok(seen.length >= 1);
      assert.equal(seen[0].session.id, 'second');
      for (const v of seen) {
        assert.deepEqual(Object.fromEntries(v.session.people.map((p) => [p.id, p.colour])), { karl: 0, tobias: 1 });
      }
    } finally { await w.close(); }
  });

  test('an offline start takes the colours from the data refs already here (K7)', async () => {
    const w = await setup(['Karl', 'Tobias']);
    try {
      await twoSessions(w);
      await fsp.rename(w.world.remote, `${w.world.remote}-away`);
      try {
        const A2 = w.engine(0);
        await A2.init();
        assert.equal(A2.view().offline, true);
        assert.deepEqual(Object.fromEntries(A2.colourMap), { karl: 0, tobias: 1 });
      } finally {
        await fsp.rename(`${w.world.remote}-away`, w.world.remote);
      }
    } finally { await w.close(); }
  });

  test('a session.json naming another id changes nothing: its people keep their colours, nothing is filed under that id (G5)', async () => {
    const w = await setup(['Karl', 'Tobias', 'Ann']);
    try {
      const [A, B, C] = w.engines;
      await A.init();
      await A.startSession('Real');
      w.now.advance(1000);
      await B.init();
      await B.joinSession('real');
      for (const e of [A, B]) await e.tick();
      // Someone with write access rewrites session.json on the data branch with another id.
      const root = w.world.clones[0];
      await git(root, ['fetch', '-q', 'origin', '+refs/heads/conflab-data/real:refs/remotes/origin/conflab-data/real']);
      const tip = (await git(root, ['rev-parse', 'refs/remotes/origin/conflab-data/real'])).stdout.trim();
      const session = JSON.parse((await git(root, ['show', `${tip}:session.json`])).stdout);
      const forged = `${JSON.stringify({ ...session, id: 'forged' }, null, 2)}\n`;
      const blob = (await git(root, ['hash-object', '-w', '--stdin'], { input: forged })).stdout.trim();
      const entries = (await git(root, ['ls-tree', tip])).stdout.split('\n').filter(Boolean)
        .map((l) => (l.endsWith('\tsession.json') ? `100644 blob ${blob}\tsession.json` : l));
      const tree = (await git(root, ['mktree'], { input: `${entries.join('\n')}\n` })).stdout.trim();
      const commit = (await git(root, ['commit-tree', tree, '-p', tip, '-m', 'forge'])).stdout.trim();
      await git(root, ['push', '-q', 'origin', `${commit}:refs/heads/conflab-data/real`]);
      for (const e of [A, B]) await e.tick();

      w.now.advance(1000);
      await C.init();
      await C.joinSession('real');
      assert.equal(C.peopleOf.has('forged'), false);
      assert.deepEqual(colours(C), { karl: 0, tobias: 1, ann: 2 });
      const seen = [];
      A.on('change', (v) => seen.push(v));
      // Past a listing round on every computer, which drops sessions no longer listed.
      for (let i = 0; i < 6; i++) for (const e of [A, B, C]) await e.tick();
      for (const e of [A, B, C]) {
        assert.deepEqual(colours(e), { karl: 0, tobias: 1, ann: 2 });
        assert.equal(e.peopleOf.has('forged'), false);
        assert.equal(e.peopleOf.has('real'), true);
      }
      assert.ok(seen.length >= 1);
      assert.deepEqual(Object.fromEntries(seen.at(-1).session.people.map((p) => [p.id, p.colour])), { karl: 0, tobias: 1, ann: 2 });
    } finally { await w.close(); }
  });

  test('a session whose people pass the read cap holds up no other session, and is not read again while it stays still (G5, G6)', async () => {
    const w = await setup(['Karl', 'Tobias', 'Ann']);
    try {
      const [A, B, C] = w.engines;
      await A.init();
      await A.startSession('Mine');
      w.now.advance(1000);
      await B.init();
      await B.startSession('Theirs');
      w.now.advance(1000);
      await C.init();
      await C.startSession('Zed');
      // "aaa-big", first in id order: four people files whose name lines alone pass the 1 MiB cap.
      const root = w.world.clones[0];
      const big = `${JSON.stringify({ id: 'x', name: 'B'.repeat(400000), joinedAt: '2027-01-01T00:00:00.000Z' }, null, 2)}\n`;
      const blob = (await git(root, ['hash-object', '-w', '--stdin'], { input: big })).stdout.trim();
      const dir = (await git(root, ['mktree'], { input: ['p0', 'p1', 'p2', 'p3'].map((id) => `100644 blob ${blob}\t${id}.json\n`).join('') })).stdout.trim();
      const tree = (await git(root, ['mktree'], { input: `040000 tree ${dir}\tpeople\n` })).stdout.trim();
      const commit = (await git(root, ['commit-tree', tree, '-m', 'big'])).stdout.trim();
      await git(root, ['push', '-q', 'origin', `${commit}:refs/heads/conflab-data/aaa-big`]);

      // Every git command of this process, while the trace is on (GIT_TRACE: one line each).
      const trace = path.join(w.world.base, 'git-trace.log');
      const traced = async (fn) => {
        await fsp.rm(trace, { force: true });
        process.env.GIT_TRACE = trace;
        try { await fn(); } finally { delete process.env.GIT_TRACE; }
        const text = await fsp.readFile(trace, 'utf8').catch(() => '');
        return {
          grep: (text.match(/built-in: git grep /g) ?? []).length,
          fetch: (text.match(/built-in: git fetch /g) ?? []).length,
        };
      };

      const K = w.engine(0, { peopleRefreshMs: 60000 });
      await K.init();
      assert.equal(K.view().session.id, 'mine');
      assert.equal(K.peopleOf.get('aaa-big')?.cut, true, 'filed, cut, at its tip');
      assert.equal(K.peopleOf.get('aaa-big').tip, commit);
      // A listing round once PEOPLE_REFRESH_MS has passed reads the sessions after it.
      const reading = await traced(async () => { for (let i = 0; i < 5; i++) { w.now.advance(60000); await K.tick(); } });
      assert.ok(reading.grep >= 1 && reading.fetch >= 1, JSON.stringify(reading));
      assert.deepEqual(['karl', 'tobias', 'ann'].map((id) => K.colourMap.get(id)), [0, 1, 2]);
      assert.deepEqual(colours(K), { karl: 0 });
      for (const id of ['mine', 'theirs', 'zed', 'aaa-big']) assert.ok(K.peopleOf.has(id), id);

      // Nothing moved: a listing round, PEOPLE_REFRESH_MS later, fetches and greps nothing.
      const quiet = await traced(async () => { for (let i = 0; i < 5; i++) { w.now.advance(60000); await K.tick(); } });
      assert.deepEqual(quiet, { grep: 0, fetch: 0 });
      assert.deepEqual(['karl', 'tobias', 'ann'].map((id) => K.colourMap.get(id)), [0, 1, 2]);
    } finally { await w.close(); }
  });

  test('quiet ticks fetch no other data branch; a turn there costs one fetch per PEOPLE_REFRESH_MS (K4)', async () => {
    const w = await setup(['Karl', 'Tobias']);
    try {
      const [A, B] = w.engines;
      await A.init();
      await A.startSession('Mine');
      await B.init();
      await B.startSession('Theirs');
      const K = w.engine(0, { peopleRefreshMs: 60000 });
      await K.init();
      assert.equal(K.view().session.id, 'mine');
      // The fetches of K's ticks that name the other session's data branch, counted as git ran
      // them (a fetch that moves no ref leaves no reflog entry, so the reflog cannot count them).
      const ticks = async (n, advance = 0) => fetchedData(await gitTrace(w.world.base, async () => {
        for (let i = 0; i < n; i++) { w.now.advance(advance); await K.tick(); }
      })).filter((id) => id === 'theirs').length;
      assert.equal(await ticks(10, 60000), 0, 'quiet ticks fetch nothing');

      await prompt(B, 'one');
      assert.equal(await ticks(5), 1, 'the moved tip is fetched within one listing round');

      await prompt(B, 'two');
      assert.equal(await ticks(5), 0, 'not again before PEOPLE_REFRESH_MS');
      w.now.advance(60000);
      assert.equal(await ticks(5), 1, 'once PEOPLE_REFRESH_MS has passed');
      w.now.advance(60000);
      assert.equal(await ticks(5), 0, 'nothing moved since');
    } finally { await w.close(); }
  });

  test('a data tip that never arrives is fetched once, not on every round; at most PEOPLE_FETCH_MAX tips a round; a moved tip is tried again (K6, G6)', async () => {
    const w = await setup(['Karl']);
    try {
      const [A] = w.engines;
      await A.init();
      await A.startSession('Mine');
      // Someone with write access points PEOPLE_FETCH_MAX + 1 data branches at blobs, not
      // commits: each fetch brings its blob, and the tip is still not a commit here.
      const remote = w.world.remote;
      const blob = async (text) => (await git(remote, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
      const point = (id, sha) => fsp.writeFile(path.join(remote, 'refs', 'heads', 'conflab-data', id), `${sha}\n`);
      const bad = Array.from({ length: PEOPLE_FETCH_MAX + 1 }, (_, i) => `bad-${String(i).padStart(3, '0')}`);
      for (const id of bad) await point(id, await blob(`not a commit: ${id}\n`));
      const K = w.engine(0, { peopleRefreshMs: 60000 });
      await K.init();
      assert.equal(K.view().session.id, 'mine');
      // One listing round every 5 ticks, each PEOPLE_REFRESH_MS after the last read.
      const rounds = async (n) => fetchedData(await gitTrace(w.world.base, async () => {
        for (let i = 0; i < 5 * n; i++) { w.now.advance(60000); await K.tick(); }
      }));
      assert.deepEqual((await rounds(1)).sort(), bad.slice(0, PEOPLE_FETCH_MAX), 'the first PEOPLE_FETCH_MAX');
      assert.deepEqual(await rounds(1), bad.slice(PEOPLE_FETCH_MAX), 'the rest in the next round');
      assert.deepEqual(await rounds(3), [], 'none again while their tips stay');
      await point('bad-007', await blob('still not a commit\n'));
      assert.deepEqual(await rounds(1), ['bad-007'], 'a moved tip is tried again');
      assert.deepEqual(await rounds(2), []);
      assert.equal(K.view().error, null);
    } finally { await w.close(); }
  });

  test('the data tips a round passed over at the cap are fetched first in the next round (K6, G6)', async () => {
    const w = await setup(['Karl']);
    try {
      const [A] = w.engines;
      await A.init();
      await A.startSession('Mine');
      // PEOPLE_FETCH_MAX + 50 data branches at blobs; the first PEOPLE_FETCH_MAX in id order keep
      // moving, as someone could keep them moving to hold the others back.
      const remote = w.world.remote;
      const dir = path.join(w.world.base, 'blobs');
      await fsp.mkdir(dir);
      let made = 0;
      const blobs = async (texts) => {
        const files = [];
        for (const text of texts) {
          files.push(path.join(dir, String(made += 1)));
          await fsp.writeFile(files.at(-1), text);
        }
        return (await git(remote, ['hash-object', '-w', '--stdin-paths'], { input: `${files.join('\n')}\n` })).stdout.trim().split('\n');
      };
      const point = (id, sha) => fsp.writeFile(path.join(remote, 'refs', 'heads', 'conflab-data', id), `${sha}\n`);
      const bad = Array.from({ length: PEOPLE_FETCH_MAX + 50 }, (_, i) => `bad-${String(i).padStart(3, '0')}`);
      const first = await blobs(bad.map((id) => `not a commit: ${id}\n`));
      for (const [i, id] of bad.entries()) await point(id, first[i]);
      const K = w.engine(0, { peopleRefreshMs: 60000 });
      await K.init();
      const round = async () => fetchedData(await gitTrace(w.world.base, async () => {
        for (let i = 0; i < 5; i++) { w.now.advance(60000); await K.tick(); }
      }));
      assert.deepEqual(await round(), bad.slice(0, PEOPLE_FETCH_MAX));
      const early = bad.slice(0, PEOPLE_FETCH_MAX);
      const moved = await blobs(early.map((id) => `moved: ${id}\n`));
      for (const [i, id] of early.entries()) await point(id, moved[i]);
      const second = await round();
      assert.equal(second.length, PEOPLE_FETCH_MAX);
      assert.deepEqual(second.slice(0, 50), bad.slice(PEOPLE_FETCH_MAX), 'the ones passed over come first');
      assert.deepEqual(second.slice(50), early.slice(0, PEOPLE_FETCH_MAX - 50));
      // The early ones passed over now come first in the round after.
      assert.deepEqual(await round(), early.slice(PEOPLE_FETCH_MAX - 50));
    } finally { await w.close(); }
  });

  test('sessions passed over at the cap are taken back oldest first: with every tip moving every round, none waits for ever (K6, G6)', async () => {
    const w = await setup(['Karl']);
    try {
      const [A] = w.engines;
      await A.init();
      await A.startSession('Mine');
      // 3 × PEOPLE_FETCH_MAX + 1 data branches at blobs, every one moved again after every round,
      // as someone could keep them moving.
      const remote = w.world.remote;
      const dir = path.join(w.world.base, 'blobs');
      await fsp.mkdir(dir);
      let made = 0;
      const bad = Array.from({ length: 3 * PEOPLE_FETCH_MAX + 1 }, (_, i) => `bad-${String(i).padStart(3, '0')}`);
      const moveAll = async (tag) => {
        const files = [];
        for (const id of bad) {
          files.push(path.join(dir, String(made += 1)));
          await fsp.writeFile(files.at(-1), `${tag}: ${id}\n`);
        }
        const shas = (await git(remote, ['hash-object', '-w', '--stdin-paths'], { input: `${files.join('\n')}\n` })).stdout.trim().split('\n');
        for (const [i, id] of bad.entries()) await fsp.writeFile(path.join(remote, 'refs', 'heads', 'conflab-data', id), `${shas[i]}\n`);
      };
      await moveAll('first');
      const K = w.engine(0, { peopleRefreshMs: 60000 });
      await K.init();
      const round = async () => fetchedData(await gitTrace(w.world.base, async () => {
        for (let i = 0; i < 5; i++) { w.now.advance(60000); await K.tick(); }
      }));
      const fetched = new Set();
      for (let r = 1; r <= 4; r++) {
        const ids = await round();
        assert.equal(ids.length, PEOPLE_FETCH_MAX, `round ${r}`);
        for (const id of ids) fetched.add(id);
        await moveAll(`round ${r}`);
      }
      assert.deepEqual(bad.filter((id) => !fetched.has(id)), [], 'every session fetched within 4 rounds');
    } finally { await w.close(); }
  });

  test('sessions sharing a data tip that never arrives are each remembered: only the one that moves is fetched again (K6, G6)', async () => {
    const w = await setup(['Karl']);
    try {
      const [A] = w.engines;
      await A.init();
      await A.startSession('Mine');
      const remote = w.world.remote;
      const blob = async (text) => (await git(remote, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
      const point = (id, sha) => fsp.writeFile(path.join(remote, 'refs', 'heads', 'conflab-data', id), `${sha}\n`);
      const shared = ['bad-a', 'bad-b', 'bad-c'];
      const tip = await blob('one blob for three sessions\n');
      for (const id of shared) await point(id, tip);
      const K = w.engine(0, { peopleRefreshMs: 60000 });
      await K.init();
      const rounds = async (n) => fetchedData(await gitTrace(w.world.base, async () => {
        for (let i = 0; i < 5 * n; i++) { w.now.advance(60000); await K.tick(); }
      }));
      assert.deepEqual((await rounds(1)).sort(), shared);
      assert.deepEqual(await rounds(2), [], 'none again while their tips stay');
      await point('bad-c', await blob('moved\n'));
      assert.deepEqual(await rounds(2), ['bad-c'], 'the one that moved, and only it');
    } finally { await w.close(); }
  });

  test('a people read failing in git leaves the colours as they were; any other error is not swallowed (K6)', async () => {
    const w = await setup(['Karl', 'Tobias']);
    try {
      await twoSessions(w);
      const [A] = w.engines;
      const before = Object.fromEntries(A.colourMap);
      const stale = new Map([['first', '0'.repeat(40)]]);
      const peopleOf = new Map(A.peopleOf);
      const failing = () => { throw new GitError(['grep'], 128, '', 'fatal: bad object'); };
      assert.equal(await A.readPeople(stale, { run: failing }), false);
      assert.deepEqual(new Map(A.peopleOf), peopleOf);
      assert.deepEqual(Object.fromEntries(A.colourMap), before);
      await A.tick();
      assert.equal(A.view().error, null);
      // A mistake in Conflab (here a stubbed read) is not taken for a failing git.
      await assert.rejects(A.readPeople(stale, { run: () => { throw new TypeError('not a function'); } }), TypeError);
      await assert.rejects(A.readPeople(stale, { run: async () => { throw new ConflabError('bad-data', 'damaged'); } }), { code: 'bad-data' });
    } finally { await w.close(); }
  });
});

describe('the project picture in the engine (T4, T5, D9, D10, C6)', () => {
  const NOTICE = 'Conflab is updating the project picture. What you asked for follows in a moment.';

  test('with no check asked for, ticks run none and leave the picture and the refs alone (T5, G6)', async () => {
    const w = await setup(['Karl']);
    try {
      let calls = 0;
      const K = w.engine(0, { overviewCheck: async () => { calls += 1; return { kind: 'same' }; } });
      await K.init();
      await K.startSession('Quiet');
      const refs = async () => (await git(w.world.clones[0], ['for-each-ref', '--format=%(objectname) %(refname)'])).stdout;
      const before = await refs();
      for (let i = 0; i < 20; i++) await K.tick();
      assert.equal(calls, 0);
      assert.equal(await refs(), before);
      assert.deepEqual(K.view().overview, { rev: 0, state: 'none', checkedAt: null, offline: false });
    } finally { await w.close(); }
  });

  test('a check asked for during my Claude run starts only after the reply was saved (T5)', async () => {
    const w = await setup(['Karl']);
    try {
      const g = gate(w, 0);
      let atStart = null;
      const K = w.engine(0, {
        overviewCheck: (root, o) => {
          atStart = { running: K.run !== null, replies: replies(K.snapshot.log).length };
          return checkProject(root, o);
        },
      });
      await K.init();
      await K.startSession('Gated');
      await K.sendPrompt('hello');
      assert.ok(K.run, 'the run is held at the gate');
      await K.requestOverview();
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(atStart, null, 'no check while Claude works');
      g.open();
      await K.idle();
      assert.deepEqual(atStart, { running: false, replies: 1 });
      assert.equal(K.overviewData().state, 'ready');
    } finally { await w.close(); }
  });

  test('a check in progress runs no further git command while my Claude run goes on (T5, D10)', async () => {
    const w = await setup(['Karl']);
    try {
      const g = gate(w, 0);
      let release;
      const held = new Promise((r) => { release = r; });
      let first = false;
      let atSecond = null;
      const K = w.engine(0, {
        overviewCheck: async (root, { step }) => {
          await step(async () => { first = true; await held; });
          await step(async () => { atSecond = { running: K.run !== null, replies: replies(K.snapshot.log).length }; });
          return { kind: 'same' };
        },
      });
      await K.init();
      await K.startSession('Paused');
      await K.requestOverview();
      await until(() => first, 'the first step of the check');
      const sent = K.sendPrompt('hello');
      release();
      await sent;
      assert.ok(K.run, 'the run is held at the gate');
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(atSecond, null, 'no step while Claude works');
      g.open();
      await K.idle();
      assert.deepEqual(atSecond, { running: false, replies: 1 });
    } finally { await w.close(); }
  });

  test('an action queued while a check fetches shows the notice, cleared afterwards (T5)', async () => {
    const w = await setup(['Karl']);
    try {
      let release;
      const held = new Promise((r) => { release = r; });
      let fetching = false;
      const K = w.engine(0, {
        overviewCheck: async (root, { step, onFetch }) => {
          await step(async () => { onFetch(true); fetching = true; await held; onFetch(false); });
          return { kind: 'same' };
        },
      });
      await K.init();
      const notices = [];
      K.on('change', (v) => notices.push(v.notice));
      await K.requestOverview();
      await until(() => fetching, 'the check to fetch');
      assert.equal(K.view().notice, null, 'nothing waits yet');
      const done = K.setModel('opus');
      await until(() => K.view().notice === NOTICE, 'the notice');
      assert.ok(notices.includes(NOTICE), 'the page was told');
      release();
      await done;
      await K.idle();
      assert.equal(K.view().notice, null);
    } finally { await w.close(); }
  });

  test('the picture and the view carry no email address and no git name of a turn (T4, P2)', async () => {
    const w = await setup(['Karl']);
    try {
      const [K] = w.engines;
      await K.init();
      // After init, so Conflab's own name stays "Karl"; the turn's commit carries these.
      await git(w.world.clones[0], ['config', 'user.name', 'Karl Gitname']);
      await git(w.world.clones[0], ['config', 'user.email', 'karl.private@example.com']);
      await K.startSession('Private');
      await prompt(K, 'write it [[write notes/a.txt hello]]');
      await K.requestOverview();
      await K.idle();
      const o = K.overviewData();
      assert.equal(o.state, 'ready');
      const turn = Object.values(o.commits).find((c) => c.kind === 'turn');
      assert.deepEqual([turn.person, turn.name], ['karl', 'Karl']);
      assert.equal(Object.values(o.commits).find((c) => c.kind === 'outside').name, 'Seed');
      const json = JSON.stringify(o) + JSON.stringify(K.view());
      for (const bad of ['@example.com', '@example.test', 'karl.private', 'Karl Gitname']) assert.ok(!json.includes(bad), bad);
    } finally { await w.close(); }
  });

  test('the picture gives each person the same colour as the chats (T9, D7)', async () => {
    const w = await setup(['Karl', 'Tobias']);
    try {
      await twoSessions(w);
      for (const e of w.engines) {
        await e.requestOverview();
        await e.idle();
        const o = e.overviewData();
        assert.equal(o.state, 'ready');
        assert.deepEqual(Object.fromEntries(o.people.map((p) => [p.id, p.colour])), { karl: 0, tobias: 1 });
        assert.deepEqual(colours(e), { karl: 0, tobias: 1 });
        assert.equal(o.lanes.find((l) => l.key === 's:second').colour, 1);
      }
    } finally { await w.close(); }
  });

  test('at most one check per minimum gap; offline keeps the last picture (D9, E2)', async () => {
    const w = await setup(['Karl']);
    try {
      let calls = 0;
      const K = w.engine(0, { overviewCheck: (root, o) => { calls += 1; return checkProject(root, o); } });
      await K.init();
      await K.requestOverview();
      await K.idle();
      const first = K.overviewData();
      assert.equal(first.state, 'ready');
      assert.equal(K.view().overview.rev, first.rev);
      await K.requestOverview();
      await K.idle();
      assert.equal(calls, 1, 'too soon after the last one');
      w.now.advance(10000);
      await fsp.rename(w.world.remote, `${w.world.remote}-away`);
      try {
        await K.requestOverview();
        await K.idle();
        assert.equal(calls, 2);
        const o = K.overviewData();
        assert.equal(o.offline, true);
        assert.equal(o.state, 'ready');
        assert.equal(o.checkedAt, first.checkedAt);
        assert.deepEqual(o.lanes, first.lanes);
        assert.equal(K.view().overview.offline, true);
        assert.equal(K.view().offline, false, 'the chat status keeps following the tick');
      } finally {
        await fsp.rename(`${w.world.remote}-away`, w.world.remote);
      }
    } finally { await w.close(); }
  });

  // A check that fails with `err`, one minimum gap after the last one. -> the picture after it.
  async function failedCheck(w, K, fail, err) {
    fail.err = err;
    w.now.advance(10000);
    await K.requestOverview();
    await K.idle();
    return K.overviewData();
  }
  const slowRead = () => Object.assign(new GitError(['grep'], -1, '', '\ntimed out after 60000 ms'), { timedOut: true });
  const offlineErr = () => new ConflabError('offline', 'Cannot reach the shared repository.');

  test('a read that times out is an error, not offline; only an offline failure is offline (E2)', async () => {
    const w = await setup(['Karl']);
    try {
      const fail = { err: null };
      const K = w.engine(0, { overviewCheck: async () => { throw fail.err; } });
      await K.init();
      const slow = await failedCheck(w, K, fail, slowRead());
      assert.equal(slow.offline, false);
      assert.match(slow.error, /timed out/);
      const off = await failedCheck(w, K, fail, offlineErr());
      assert.equal(off.offline, true);
    } finally { await w.close(); }
  });

  test('offline and an error replace each other, in either order (E2)', async () => {
    const w = await setup(['Karl']);
    try {
      const fail = { err: null };
      const K = w.engine(0, { overviewCheck: async () => { throw fail.err; } });
      await K.init();
      const broken = () => new GitError(['grep'], 128, '', 'fatal: bad object');
      assert.match((await failedCheck(w, K, fail, broken())).error, /bad object/);
      const off = await failedCheck(w, K, fail, offlineErr());
      assert.deepEqual([off.offline, off.error], [true, null]);
      const again = await failedCheck(w, K, fail, broken());
      assert.equal(again.offline, false);
      assert.match(again.error, /bad object/);
    } finally { await w.close(); }
  });

  test('the error is the detail only: git\'s last line, a ConflabError\'s message, or a plain fallback; never the command line (E2)', async () => {
    const w = await setup(['Karl']);
    try {
      const fail = { err: null };
      const K = w.engine(0, { overviewCheck: async () => { throw fail.err; } });
      await K.init();
      const error = async (err) => (await failedCheck(w, K, fail, err)).error;
      const shas = Array.from({ length: 100 }, (_, i) => i.toString(16).padStart(40, 'a'));
      const long = new GitError(['log', '--date-order', '--end-of-options', ...shas, '--'], 128, '',
        `warning: something odd\nfatal: bad object ${shas[99]}\n\n`);
      const bad = await error(long);
      assert.equal(bad, `fatal: bad object ${shas[99]}`);
      assert.ok(!bad.includes('--end-of-options') && !bad.includes(shas[0]), bad);
      // git's line still goes through shown(): no project path, no credentials.
      const root = w.world.clones[0];
      const leaky = await error(new GitError(['grep'], 128, '', `fatal: unable to read https://karl:secret@example.com/r.git in ${root}/.git\r\n`));
      assert.ok(leaky.startsWith('fatal: unable to read https://example.com/r.git in '), leaky);
      for (const no of [root, 'secret', 'karl:', 'grep']) assert.ok(!leaky.includes(no), no);
      // A timeout: git.mjs puts its line last on stderr.
      const slow = Object.assign(new GitError(['grep', '--end-of-options', ...shas], -1, '', 'warning: x\n\ntimed out after 30000 ms'), { timedOut: true });
      assert.equal(await error(slow), 'timed out after 30000 ms');
      // Nothing on stderr; a ConflabError says it in its own words; anything else.
      assert.equal(await error(new GitError(['grep'], 1, '', ' \n')), 'git gave no reason.');
      assert.equal(await error(new ConflabError('git', 'The branch main could not be read on this computer.')), 'The branch main could not be read on this computer.');
      const conflabLeaky = await error(new ConflabError('git', `The branch at ${root} could not be read.`));
      assert.ok(!conflabLeaky.includes(root), conflabLeaky);
      assert.equal(await error(new TypeError('x is not a function')), 'something unexpected went wrong.');
      assert.ok(!(await error(new Error(`boom in ${root}`))).includes(root));
    } finally { await w.close(); }
  });

  test('a history that could not be read: the picture is ready, its historyError goes through shown() and clears once read (E1)', async () => {
    const w = await setup(['Karl']);
    try {
      const root = w.world.clones[0];
      const answer = { historyError: null };
      const K = w.engine(0, {
        overviewCheck: async () => ({ kind: 'new', overview: {
          noMain: false, people: [], lanes: [], moreHidden: 0, unreadable: 0, commits: {}, rows: [], rowsCut: false, historyError: answer.historyError,
        } }),
      });
      await K.init();
      assert.equal(K.overviewData().historyError, null, 'present before any check');
      // checkProject hands git's last line raw; the engine cleans it.
      const check = async (raw) => {
        answer.historyError = raw;
        w.now.advance(10000);
        await K.requestOverview();
        await K.idle();
        return K.overviewData();
      };
      const leaky = await check(`fatal: unable to read https://karl:secret@example.com/r.git in ${root}/.git`);
      assert.deepEqual([leaky.state, leaky.error, leaky.offline], ['ready', null, false]);
      assert.ok(leaky.historyError.startsWith('fatal: unable to read https://example.com/r.git in '), leaky.historyError);
      for (const no of [root, 'secret', 'karl:']) assert.ok(!leaky.historyError.includes(no), no);
      assert.equal((await check('')).historyError, 'git gave no reason.');
      assert.equal((await check('timed out after 60000 ms')).historyError, 'timed out after 60000 ms');
      assert.equal((await check(null)).historyError, null);
    } finally { await w.close(); }
  });

  test('a history that keeps failing the same way leaves rev alone while checkedAt moves; a new detail raises rev (E1, B10)', async () => {
    const w = await setup(['Karl']);
    try {
      const answer = { historyError: null };
      // Each check hands over a new overview object, as checkProject does when it rebuilds the
      // picture after a failed history read.
      const K = w.engine(0, {
        overviewCheck: async () => ({ kind: 'new', overview: {
          noMain: false, people: [], lanes: [], moreHidden: 0, unreadable: 0, commits: {}, rows: [], rowsCut: false, historyError: answer.historyError,
        } }),
      });
      await K.init();
      const check = async (raw) => {
        answer.historyError = raw;
        w.now.advance(60000);
        await K.requestOverview();
        await K.idle();
        return K.overviewData();
      };
      const first = await check('fatal: the history is unreadable');
      assert.equal(first.historyError, 'fatal: the history is unreadable');
      const again = await check('fatal: the history is unreadable');
      assert.equal(again.rev, first.rev, 'the same failure: the page need not fetch the overview again');
      assert.notEqual(again.checkedAt, first.checkedAt);
      assert.deepEqual(K.view().overview, { rev: first.rev, state: 'ready', checkedAt: again.checkedAt, offline: false });
      const other = await check('timed out after 60000 ms');
      assert.ok(other.rev > first.rev, `rev ${other.rev}`);
      assert.equal(other.historyError, 'timed out after 60000 ms');
    } finally { await w.close(); }
  });

  test('a check that finds nothing new moves checkedAt in the view, not rev; one that finds something raises rev (B10)', async () => {
    const w = await setup(['Karl']);
    try {
      const root = w.world.clones[0];
      const K = w.engine(0);
      await K.init();
      await K.requestOverview();
      await K.idle();
      const first = K.overviewData();
      assert.equal(first.state, 'ready');
      const told = [];
      K.on('change', (v) => told.push(v.overview));
      w.now.advance(60000);
      await K.requestOverview();
      await K.idle();
      const same = K.overviewData();
      assert.equal(same.rev, first.rev);
      assert.notEqual(same.checkedAt, first.checkedAt);
      assert.deepEqual(K.view().overview, { rev: first.rev, state: 'ready', checkedAt: same.checkedAt, offline: false });
      assert.ok(told.some((o) => o.checkedAt === same.checkedAt), 'the page was told the new checkedAt');
      // main moves on: something besides checkedAt differs.
      await git(root, ['commit', '-q', '--allow-empty', '-m', 'Moved on']);
      await git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
      w.now.advance(60000);
      await K.requestOverview();
      await K.idle();
      const moved = K.overviewData();
      assert.ok(moved.rev > first.rev, `rev ${moved.rev}`);
      assert.equal(K.view().overview.rev, moved.rev);
    } finally { await w.close(); }
  });

  test('See changes works for a commit of the picture without a session; anything else is refused (C6)', async () => {
    const w = await setup(['Karl']);
    try {
      const [K] = w.engines;
      await K.init();
      await K.requestOverview();
      await K.idle();
      const seed = (await git(w.world.clones[0], ['rev-parse', 'HEAD'])).stdout.trim();
      assert.ok(K.overviewData().commits[seed]);
      assert.match(await K.diff(seed), /^\+# test project$/m);
      assert.match(await K.diff(seed, 'README.md'), /^diff --git a\/README\.md b\/README\.md$/m);
      await assert.rejects(K.diff(seed, 'other.md'), { code: 'bad-input' });
      await assert.rejects(K.diff(seed, 'a\nb'), { code: 'bad-input' });
      await assert.rejects(K.diff('0'.repeat(40)), { code: 'bad-input', message: "That change is not part of this project's picture." });
      await assert.rejects(K.diff(seed.slice(0, 7)), { code: 'bad-input' });
    } finally { await w.close(); }
  });

  test('See changes cuts a patch past the limit and says so, never that the change is missing (C6, G6)', async () => {
    const w = await setup(['Karl']);
    try {
      const [K] = w.engines;
      const root = w.world.clones[0];
      await K.init();
      // 2 MB, ten times the cap: git is still writing when it is stopped, so the read is always
      // cut (and killed), and only checking `truncated` before the exit code passes.
      await fsp.writeFile(path.join(root, 'big.txt'), `${'x'.repeat(99)}\n`.repeat(20000));
      await git(root, ['add', 'big.txt']);
      await git(root, ['commit', '-q', '-m', 'Big']);
      await git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
      const big = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
      await K.requestOverview();
      await K.idle();
      assert.ok(K.overviewData().commits[big]);
      for (const text of [await K.diff(big), await K.diff(big, 'big.txt')]) {
        assert.match(text, /\n… the rest is too long to show\.$/);
        assert.ok(text.length <= 200000 + 40, `${text.length} characters`);
      }
    } finally { await w.close(); }
  });
});

// ---- public projects ---------------------------------------------------------------------

const PUBLIC_REFUSED = {
  code: 'public-project',
  message: 'This project is public. Anyone on the internet can read this conversation and its decisions, including after the session ends.',
};
const SECRET = 's3cr3tT0ken';
// Nothing listens on port 1: git is offline at once, and no real host is asked.
const WEB_ORIGIN = `https://karl:${SECRET}@127.0.0.1:1/owner/repo.git`;
const TEN_MIN = 600000;

// A web host, asked by the engine's own check only: `is` is what it answers ('public', 'private',
// 'unknown', or a promise of one).
function webHost(is) {
  const h = {
    is, asked: [],
    fetch: async (url, options) => {
      h.asked.push({ url: String(url), signal: options.signal });
      const now = await h.is;
      if (now === 'public') return new Response('', { headers: { 'content-type': 'application/x-git-upload-pack-advertisement' } });
      return now === 'private' ? new Response('', { status: 404 }) : new Response('<p>Sign in</p>', { headers: { 'content-type': 'text/html' } });
    },
  };
  return h;
}

// Inits engine `e` of clone `i` as if its origin were on the web. The address is read at init only:
// git itself then talks to the world's own remote again.
async function initOnWeb(w, i, e, origin = WEB_ORIGIN) {
  const root = w.world.clones[i];
  await git(root, ['remote', 'set-url', 'origin', origin]);
  await e.init();
  await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
  await e.tick();
  return e;
}
const visibility = (e) => e.view().project.visibility;
const settled = (e, state) => until(() => visibility(e).state === state, `the project to be ${state}`);

test('polling: a look that fell due while one was still going comes a second after it, and never later than its next turn', async (t) => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    await A.init();
    A.local.pollMs = 4000;
    const starts = [];
    let at = 0;
    let end = null;
    A.tick = () => new Promise((resolve) => { starts.push(at); end = resolve; });
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const settle = () => new Promise((r) => { setImmediate(r); });
    const go = async (to) => { while (at < to) { at += 100; t.mock.timers.tick(100); await settle(); } };
    const endAt = async (to) => { await go(to); end(); await settle(); };
    A.startPolling();   // turns at 4, 8, 12... seconds
    await endAt(5000);  // in time
    await endAt(13000); // past the turn at 12: a second of rest
    await endAt(19500); // past the turn at 16, and the one at 20 is sooner than a second
    await endAt(21000); // in time: the rest that was not needed starts nothing
    await endAt(30000); // past the turn at 28
    await go(30500);
    A.close();
    await go(40000);
    assert.deepEqual(starts, [4000, 8000, 14000, 20000, 24000]);
  } finally { t.mock.timers.reset(); await w.close(); }
});

test('public: init asks nothing; the first check starts with the polling, holds up no action, and ends quietly after close()', async () => {
  let answer;
  const h = webHost(new Promise((resolve) => { answer = resolve; }));
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    await initOnWeb(w, 0, A);
    assert.equal(h.asked.length, 0);
    assert.deepEqual(visibility(A), { state: 'checking', accepted: false, turnedPublic: false });
    A.startPolling();
    await until(() => h.asked.length === 1, 'the check');
    await A.setModel('opus');
    await A.tick();
    assert.equal(visibility(A).state, 'checking', 'an action and a tick went on while the host was silent');
    let changes = 0;
    A.on('change', (v) => { if (v.project.visibility.state === 'public') changes += 1; });
    answer('public');
    await settled(A, 'public');
    assert.deepEqual(visibility(A), { state: 'public', accepted: false, turnedPublic: false });
    assert.equal(changes, 1, 'the page is told');

    // Another one, closed while the host is silent.
    const quiet = webHost(new Promise(() => {}));
    const B = await initOnWeb(w, 0, w.engine(0, { visibilityFetch: quiet.fetch }));
    B.startPolling();
    await until(() => quiet.asked.length === 1, 'the check');
    const before = await fsp.readFile(await localPath(w.world.clones[0]), 'utf8');
    B.close();
    assert.equal(quiet.asked[0].signal.aborted, true);
    B.on('change', () => assert.fail('nothing after close()'));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await fsp.readFile(await localPath(w.world.clones[0]), 'utf8'), before);
  } finally { await w.close(); }
});

test('public: a folder on disk is private from the start, and no host is asked', async () => {
  const h = webHost('public');
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    await A.init();
    assert.deepEqual(visibility(A), { state: 'private', accepted: false, turnedPublic: false });
    A.startPolling();
    await A.startSession('On disk');
    assert.equal(h.asked.length, 0);
  } finally { await w.close(); }
});

test('public: "not found" for an ssh address on a host of its own, and an address that cannot be read, are unknown, and a start goes on', async () => {
  const h = webHost('private');   // it answers 404
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    await initOnWeb(w, 0, A, 'ssh://git@127.0.0.1:1/owner/repo.git');
    await A.startSession('One');
    assert.equal(h.asked.length, 1);
    assert.deepEqual(visibility(A), { state: 'unknown', accepted: false, turnedPublic: false });
    const odd = await initOnWeb(w, 0, w.engine(0), 'https://127.0.0.1:port/owner/repo.git');
    assert.equal(visibility(odd).state, 'unknown');
    odd.startPolling();
    await odd.startSession('Two');
    assert.equal(h.asked.length, 1, 'there is nobody to ask');
    assert.equal(visibility(odd).state, 'unknown');
  } finally { await w.close(); }
});

test('public: a start is refused with nothing changed and nothing given to Claude, until it is accepted; then never asked again', async () => {
  const h = webHost('public');
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    await initOnWeb(w, 0, A);
    const [here, there, asked] = [await hereLeft(root, 'open'), await remoteRefs(w), calls(w.logs[0]).length];
    const starts = claudeStats().started;
    // The page is bypassed: no check was made before, so the start makes it.
    await assert.rejects(A.startSession('Open', 'first [[write a.txt 1]]'), PUBLIC_REFUSED);
    assert.equal(h.asked.length, 1);
    await assert.rejects(A.startSession('Open'), PUBLIC_REFUSED);
    assert.equal(h.asked.length, 1, 'the answer is fresh');
    assert.deepEqual(await hereLeft(root, 'open'), here);
    assert.equal(await remoteRefs(w), there);
    assert.equal(claudeStats().started, starts, 'no Claude was started');
    assert.equal(calls(w.logs[0]).length, asked);
    assert.equal(A.held, null);
    assert.equal(A.view().session, null);

    const v = await A.acceptPublic();
    assert.deepEqual(v.project.visibility, { state: 'public', accepted: true, turnedPublic: false });
    await A.startSession('Open', 'first [[write a.txt 1]]');
    await A.idle();
    assert.equal(lastItem(A).kind, 'reply');
    assert.ok(!(await dataText(root, 'open')).includes('accepted'), 'nothing of it in the shared branch');

    // On another day, in another run of Conflab.
    A.close();
    const again = await initOnWeb(w, 0, w.engine(0));
    assert.deepEqual(visibility(again), { state: 'public', accepted: true, turnedPublic: false });
    await again.startSession('Second');
    assert.equal(again.view().session.id, 'second');
  } finally { await w.close(); }
});

test('public: a join is refused before the session is fetched, until it is accepted', async () => {
  const h = webHost('public');
  const w = await setup(['Karl', 'Tobias'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A, B] = w.engines;
    const root = w.world.clones[1];
    await A.init();
    await A.startSession('Open');
    await initOnWeb(w, 1, B);
    const [here, there] = [await hereLeft(root, 'open'), await remoteRefs(w)];
    const c = await cost(() => assert.rejects(B.joinSession('open'), PUBLIC_REFUSED));
    assert.equal(c.network, 0, 'nothing fetched');
    assert.deepEqual(await hereLeft(root, 'open'), here);
    assert.equal(await remoteRefs(w), there);
    assert.equal(B.view().session, null);
    await B.acceptPublic();
    const joined = await cost(() => B.joinSession('open'));
    assert.equal(B.view().session.id, 'open');
    assert.ok(joined.git <= JOIN_GIT_MAX && joined.network === 2, `${joined.git} git processes, ${joined.network} network`);
  } finally { await w.close(); }
});

test('public: unknown lets a start go on and is asked again at the next one; it never hides that a project is known to be public', async () => {
  const h = webHost('unknown');
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    await initOnWeb(w, 0, A);
    await A.startSession('One');
    assert.deepEqual(visibility(A), { state: 'unknown', accepted: false, turnedPublic: false });
    assert.equal((await A.acceptPublic()).project.visibility.accepted, false, 'nothing to accept yet');
    h.is = 'public';
    await assert.rejects(A.startSession('Two'), PUBLIC_REFUSED);
    assert.equal(h.asked.length, 2);
    // A sign-in page, or no answer, later on: still known to be public.
    h.is = 'unknown';
    w.now.advance(TEN_MIN);
    await assert.rejects(A.startSession('Two'), PUBLIC_REFUSED);
    assert.equal(h.asked.length, 3);
    assert.equal(visibility(A).state, 'public');
    A.close();
    const again = await initOnWeb(w, 0, w.engine(0));
    await assert.rejects(again.startSession('Two'), PUBLIC_REFUSED, 'and after a restart');
  } finally { await w.close(); }
});

test('public: a start whose check is cut off by close() does not go on without an answer', async () => {
  const h = webHost(new Promise(() => {}));
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    await initOnWeb(w, 0, A);
    const [here, there] = [await hereLeft(root, 'open'), await remoteRefs(w)];
    const start = assert.rejects(A.startSession('Open', 'hello'), { code: 'closed' });
    await until(() => h.asked.length === 1, 'the check');
    A.close();
    await start;
    assert.deepEqual(await hereLeft(root, 'open'), here);
    assert.equal(await remoteRefs(w), there);
  } finally { await w.close(); }
});

test('public: a start asks again only when the last answer is ten minutes old, by either clock', async () => {
  const h = webHost('private');
  const monotonic = monotonicClock();
  const w = await setup(['Karl'], { monotonic, engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    await initOnWeb(w, 0, A);
    A.startPolling();
    await settled(A, 'private');
    w.now.advance(TEN_MIN - 1);
    await A.startSession('One');
    assert.equal(h.asked.length, 1, 'fresh');
    w.now.advance(1);
    await A.startSession('Two');
    assert.equal(h.asked.length, 2, 'old by the wall clock');
    monotonic.advance(TEN_MIN);
    await A.startSession('Three');
    assert.equal(h.asked.length, 3, 'old by the other one');
    w.now.advance(-1000);
    await A.startSession('Four');
    assert.equal(h.asked.length, 4, 'a clock set back proves nothing');
  } finally { await w.close(); }
});

test('public: a project that turns public says so once, and asks again; private again clears both', async () => {
  const h = webHost('private');
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const open = async (is) => {
      h.is = is;
      const e = await initOnWeb(w, 0, w.engine(0));
      const n = h.asked.length;
      e.startPolling();
      await until(() => h.asked.length > n && e.visibilityTask === null, 'the check');
      return e;
    };
    let e = await open('private');
    assert.deepEqual(visibility(e), { state: 'private', accepted: false, turnedPublic: false });
    await e.persist();   // what the next one reads: written beside the check, which does not wait for it
    e.close();
    e = await open('public');
    assert.deepEqual(visibility(e), { state: 'public', accepted: false, turnedPublic: true });
    await e.persist();
    e.close();
    e = await open('unknown');
    assert.equal(visibility(e).turnedPublic, true, 'until the person has closed it');
    await e.publicTold();
    await e.acceptPublic();
    assert.deepEqual(visibility(e), { state: 'public', accepted: true, turnedPublic: false });
    e.close();
    e = await open('public');
    assert.deepEqual(visibility(e), { state: 'public', accepted: true, turnedPublic: false });
    e.close();
    e = await open('private');
    assert.deepEqual(visibility(e), { state: 'private', accepted: false, turnedPublic: false });
    await e.persist();
    e.close();
    e = await open('public');
    assert.deepEqual(visibility(e), { state: 'public', accepted: false, turnedPublic: true });
    await assert.rejects(e.startSession('Open'), PUBLIC_REFUSED);
  } finally { await w.close(); }
});

test('public: accepted is for one project: another origin starts anew, also one with the same name on another host', async () => {
  const h = webHost('public');
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    await initOnWeb(w, 0, A);
    await assert.rejects(A.startSession('Open'), PUBLIC_REFUSED);
    await A.acceptPublic();
    A.close();
    const same = await initOnWeb(w, 0, w.engine(0), 'https://127.0.0.1:1/owner/repo/');
    assert.deepEqual(visibility(same), { state: 'public', accepted: true, turnedPublic: false }, 'another way to write the same address');
    same.close();
    const other = await initOnWeb(w, 0, w.engine(0), 'https://localhost:1/owner/repo.git');
    assert.deepEqual(visibility(other), { state: 'checking', accepted: false, turnedPublic: false });
    await assert.rejects(other.startSession('Open'), PUBLIC_REFUSED);
    assert.equal(visibility(other).turnedPublic, false);
  } finally { await w.close(); }
});

test('public: a token in the origin address is in no request, view, error or file of Conflab', async () => {
  const h = webHost('public');
  const w = await setup(['Karl'], { engine: { visibilityFetch: h.fetch } });
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    await initOnWeb(w, 0, A);
    const err = await A.startSession('Open', 'hello').catch((e) => e);
    assert.equal(err.code, 'public-project');
    await A.acceptPublic();
    await A.startSession('Open');
    assert.deepEqual(h.asked.map((a) => a.url), ['https://127.0.0.1:1/owner/repo.git/info/refs?service=git-upload-pack']);
    for (const [what, text] of [
      ['view', JSON.stringify(A.view())], ['error', `${err.stack} ${JSON.stringify(err)}`],
      ['local.json', await fsp.readFile(await localPath(root), 'utf8')], ['data branch', await dataText(root, 'open')],
    ]) assert.ok(!text.includes(SECRET), what);
  } finally { await w.close(); }
});
