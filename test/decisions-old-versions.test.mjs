// Conflab 0.3.0 in a session whose data branch has the files of the Decisions list. It must open such a
// session unharmed, not see the list, and never change or remove one of its files. The files are
// decisions/000001.json and on: one per change, numbered like the log, never rewritten.
// The 0.3.0 engines are the released sources (helpers/old-conflab.mjs). The files of the list are
// written straight into the remote's data branch, so this test does not depend on what writes them.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git } from '../src/git.mjs';
import { FAKE, calls, dataHook, kinds, prompt, setup, until } from './helpers/engine.mjs';
import { frozenFiles, loadOldConflab, releasedFiles } from './helpers/old-conflab.mjs';

const MARK = 'zebra-crossing';   // in every file of the list, so that it can be looked for elsewhere
let old;
before(async () => { old = await loadOldConflab(); });

const added = (n, more = {}) => `${JSON.stringify({
  do: 'add', kind: 'decided', text: `Keep the ${MARK} ${n}`, reason: 'It was faster', by: 'karl', at: '2026-12-10T10:00:00.000Z', ...more,
}, null, 2)}\n`;
const nth = (n) => `decisions/${String(n).padStart(6, '0')}.json`;

// One commit on session `id`'s data branch, made in the remote itself by the name "List". `files`: path ->
// text, or { mode, text } or { mode, sha } for anything but a plain file, or null to remove what is there.
async function listCommit(w, id, files) {
  const { remote } = w.world;
  const ref = `refs/heads/conflab-data/${id}`;
  const env = {
    GIT_INDEX_FILE: `${w.world.base}/list.index`,
    GIT_AUTHOR_NAME: 'List', GIT_AUTHOR_EMAIL: 'list@example.test', GIT_COMMITTER_NAME: 'List', GIT_COMMITTER_EMAIL: 'list@example.test',
  };
  const parent = (await git(remote, ['rev-parse', ref])).stdout.trim();
  await git(remote, ['read-tree', parent], { env });
  // Every text is written as a file first, so that git is started once for all of them.
  const dir = path.join(w.world.base, 'list.files');
  await fsp.mkdir(dir);
  const texts = [];
  const entries = [];
  for (const [file, value] of Object.entries(files)) {
    if (value === null) {
      const names = (await git(remote, ['ls-tree', '-r', '-z', '--name-only', parent, file])).stdout.split('\0').filter(Boolean);
      await git(remote, ['update-index', '-z', '--index-info'], { env, input: names.map((n) => `0 ${'0'.repeat(40)}\t${n}\0`).join('') });
      continue;
    }
    const { mode = '100644', text = value, sha = null } = value;
    const entry = { mode, sha, file };
    entries.push(entry);
    if (sha) continue;
    const at = path.join(dir, String(texts.length));
    await fsp.writeFile(at, text);
    texts.push({ entry, at });
  }
  if (texts.length) {
    const blobs = (await git(remote, ['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: texts.map((t) => `${t.at}\n`).join('') })).stdout.trim().split('\n');
    texts.forEach((t, i) => { t.entry.sha = blobs[i]; });
  }
  await git(remote, ['update-index', '-z', '--add', '--replace', '--index-info'], { env, input: entries.map((e) => `${e.mode} ${e.sha}\t${e.file}\0`).join('') });
  const tree = (await git(remote, ['write-tree'], { env })).stdout.trim();
  const sha = (await git(remote, ['commit-tree', tree, '-p', parent, '-m', 'conflab: list'], { env })).stdout.trim();
  await git(remote, ['update-ref', ref, sha, parent]);
  await fsp.rm(env.GIT_INDEX_FILE, { force: true });
  await fsp.rm(dir, { recursive: true });
}

// What the data branch has at decisions: mode, type, sha and name of every file, and of `decisions` itself.
const listed = async (w, id) => (await git(w.world.remote, ['ls-tree', '-r', '-t', '-z', `refs/heads/conflab-data/${id}`, 'decisions'])).stdout;
// Who made each commit that touched the list, on the whole branch.
const touchedBy = async (w, id) => [...new Set((await git(w.world.remote,
  ['log', '-m', '--format=%an', `refs/heads/conflab-data/${id}`, '--', 'decisions'])).stdout.split('\n').filter(Boolean))];

// Karl starts session `id` on 0.3.0's own files; `people` are the 0.3.0 engines, one per clone, and each
// `restart(i)` is a new one on the same clone.
async function world(names = ['Karl', 'Tobias']) {
  const w = await setup(names);
  const made = [];
  const start = (i) => {
    const e = new old.Engine({ root: w.world.clones[i], claudePath: FAKE, now: w.now, env: w.envs[i] });
    made.push(e);
    return e;
  };
  const people = names.map((_, i) => start(i));
  return {
    ...w, people, restart: start,
    async close() {
      for (const e of made) e.close();
      for (const e of made) await e.idle().catch(() => {});
      await w.close();
    },
  };
}
// `e` is in session `id` with nothing wrong, and neither its page nor its AI has seen anything of the list.
function unharmed(e, id, w, i) {
  const v = e.view();
  assert.equal(v.error, null);
  assert.equal(v.offline, false);
  assert.equal(v.session?.id, id);
  assert.equal(v.session.step.inStep, true);
  assert.ok(!JSON.stringify(v).includes(MARK), 'the page got something of the list');
  assert.ok(!JSON.stringify(calls(w.logs[i])).includes(MARK), 'the AI got something of the list');
}

// Two engines and very many starts of git: with little of the computer left for them, minutes.
const LONG = { timeout: 300000 };

test('the frozen 0.3.0 is the released one', (t) => {
  const released = releasedFiles();
  if (!released) return t.skip('the released commit is not in this copy');
  assert.deepEqual(frozenFiles(), released);
});

test('0.3.0 joins, reads, prompts, requests, passes, takes over, restarts and catches up while the list grows; it changes nothing of it', LONG, async () => {
  const w = await world();
  try {
    let [A, B] = w.people;
    await A.init();
    await A.startSession('Grows');
    const id = 'grows';
    let n = 0;
    const grow = async () => {
      n += 1;
      await listCommit(w, id, { [nth(n)]: added(n) });
    };
    // Each step is taken on a copy that does not have the newest file yet: the first push of it is refused.
    const steps = [
      ['join', async () => { await B.init(); await B.joinSession(id); }],
      ['a tick', () => B.tick()],
      ['prompt', () => prompt(A, 'one [[write a.txt 1]]')],
      ['the other sees it', async () => { await B.tick(); assert.equal(B.view().session.items.at(-1).kind, 'reply'); }],
      ['request', () => B.request()],
      ['decline', async () => { await A.tick(); await A.decline('tobias'); }],
      ['cancel', () => B.cancelRequest()],
      ['pass', () => A.pass('tobias', 'Your turn')],
      ['catch up', async () => {
        await B.tick();
        assert.equal(B.view().session.iAmHolder, true);
        assert.equal(B.view().session.catchUp.count, 1);
        await B.markSeen(B.view().session.catchUp.upTo);
      }],
      ['prompt after the pass', () => prompt(B, 'two [[write b.txt 2]]')],
      ['prompt that goes on', () => prompt(B, 'three')],
      ['restart', async () => { B.close(); await B.idle(); B = w.restart(1); await B.init(); await B.tick(); }],
      ['prompt after the restart', () => prompt(B, 'four [[write b.txt 4]]')],
      ['takeover', async () => {
        await A.tick();
        await A.request();
        w.now.advance(60 * 60 * 1000);
        await A.takeControl();
        assert.equal(A.view().session.iAmHolder, true);
      }],
      ['the data folder gone', async () => {
        const dir = await old.store.dataDir(w.world.clones[1], id);
        B.close();
        await B.idle();
        await fsp.rm(dir, { recursive: true });
        B = w.restart(1);
        await B.init();
      }],
    ];
    for (const [name, step] of steps) {
      await grow();
      const before = await listed(w, id);
      await assert.doesNotReject(async () => step(), name);
      assert.equal(await listed(w, id), before, name);
      assert.deepEqual(await touchedBy(w, id), ['List'], name);
    }
    for (const e of [A, B]) await e.tick();
    [A, B].forEach((e, i) => unharmed(e, id, w, i));
    const snap = await old.store.refresh(w.world.clones[1], id);
    assert.deepEqual(Object.keys(snap).sort(), ['head', 'log', 'people', 'requests', 'session', 'state']);
    assert.deepEqual(kinds(snap.log), [
      'prompt/karl', 'reply/karl', 'pass/undefined', 'prompt/tobias', 'reply/tobias', 'prompt/tobias', 'reply/tobias',
      'prompt/tobias', 'reply/tobias', 'takeover/karl',
    ]);
    assert.deepEqual(snap.log.map((e) => e.seq), snap.log.map((_, i) => i + 1));
    // The Project screen reads the same branches.
    await A.requestOverview();
    await A.idle();
    assert.equal(A.overviewData().state, 'ready');
    assert.ok(!JSON.stringify(A.overviewData()).includes(MARK));
  } finally { await w.close(); }
});

test('an answer and its entries in one commit: 0.3.0 shows the answer, and its own turn goes on from there', LONG, async () => {
  const w = await world();
  try {
    const [A, B] = w.people;
    await A.init();
    await A.startSession('Together');
    const id = 'together';
    await B.init();
    await B.joinSession(id);
    const at = '2026-12-10T10:01:00.000Z';
    const entry = (seq, more) => `${JSON.stringify({ seq, by: 'karl', at, stint: 1, ...more }, null, 2)}\n`;
    await listCommit(w, id, { 'log/000001.json': entry(1, { kind: 'prompt', text: 'Which way?' }) });
    await B.tick();
    await listCommit(w, id, {
      'log/000002.json': entry(2, {
        kind: 'reply', text: 'This way.', summary: 'Chose a way', files: [], actions: [], denials: [], commit: '', error: '',
      }),
      [nth(1)]: added(1, { reply: 2 }), [nth(2)]: added(2, { reply: 2, kind: 'ruled-out' }),
    });
    await B.tick();
    assert.deepEqual(B.view().session.items.map((i) => i.text), ['Which way?', 'This way.']);
    unharmed(B, id, w, 1);
    await A.tick();
    await A.pass('tobias', '');
    await B.tick();
    await prompt(B, 'Go on [[write c.txt 1]]');
    unharmed(B, id, w, 1);
    const told = calls(w.logs[1]).map((c) => c.stdin ?? '').join('\n');
    assert.match(told, /This way\./);
    assert.deepEqual(await touchedBy(w, id), ['List']);
  } finally { await w.close(); }
});

// A change to the list that lands between 0.3.0's commit and its push: refused at the server, made again.
test('a file that arrives during a push of 0.3.0 stays, and the prompt is sent once', LONG, async () => {
  const w = await world();
  try {
    const [A, B] = w.people;
    await A.init();
    await A.startSession('Race');
    await B.init();
    await B.joinSession('race');
    const hook = dataHook(w);
    hook.hold();
    const sent = prompt(A, 'One [[write a.txt 1]]');
    await until(() => hook.held(), 'the push to reach the server');
    await listCommit(w, 'race', { [nth(1)]: added(1) });
    hook.release();
    await sent;
    for (const e of [A, B]) await e.tick();
    assert.deepEqual(kinds((await old.store.refresh(w.world.clones[1], 'race')).log), ['prompt/karl', 'reply/karl']);
    assert.match(await listed(w, 'race'), /decisions\/000001\.json/);
    assert.deepEqual(await touchedBy(w, 'race'), ['List']);
    [A, B].forEach((e, i) => unharmed(e, 'race', w, i));
  } finally { await w.close(); }
});

describe('hostile files where the list is', () => {
  // Each: what is put on the data branch. `decisions` is cleared first. Names are ones every computer can
  // hold: one it cannot (too long, say) stops git's checkout in any folder of the data branch, not only here.
  // Not covered: a .gitattributes there can make git save a file with line ends of CR LF, or one a filter
  // of that computer changes, in another form. Whoever can put it there can change the file as well.
  const NESTED = `${'d/'.repeat(30)}${MARK}`;
  const shapes = {
    'a huge file': { [nth(1)]: `{ "text": "${MARK} ${'x'.repeat(8 * 1024 * 1024)}" }` },
    'files that are not what they say': {
      [nth(1)]: `{ "text": "${MARK}`, [nth(2)]: '', [nth(3)]: `["${MARK}"]`, [nth(4)]: 'null', [nth(5)]: `\u0000\u0001\ufeff${MARK}\r\n\r`,
      [nth(6)]: `{ "__proto__": { "holder": "${MARK}" } }`,
      [nth(7)]: added(7, { kind: 'reply', stint: 99, seq: 1, holder: 'tobias' }),
    },
    'odd names': {
      'decisions/-rf': MARK, 'decisions/ spaced name .json': MARK, 'decisions/$(id).json': MARK, 'decisions/é.json': MARK,
      'decisions/session.json': '{ "version": 99 }', 'decisions/state.json': '{}', 'decisions/log/000001.json': added(1),
      'decisions/999999.json': added(1), 'decisions/1000000.json': added(1), [`decisions/${NESTED}`]: MARK,
    },
    'files git itself reads': {
      'decisions/.gitignore': '*\n', 'decisions/.gitattributes': '* text eol=crlf\n', 'decisions/.gitmodules': '[submodule "x"]\n\tpath = x\n\turl = ../x\n',
      [nth(1)]: added(1),
    },
    'a link for a file, a program, and a folder for a file': {
      [nth(1)]: { mode: '120000', text: '../../../../../config' }, [nth(2)]: { mode: '100755', text: `#!/bin/sh\necho ${MARK}\n` },
      [`${nth(3)}/000001.json`]: added(3),
    },
    'a link for the folder': { decisions: { mode: '120000', text: '../../../..' } },
    'a file for the folder': { decisions: MARK },
    'a repository for the folder': { decisions: { mode: '160000', sha: 'a'.repeat(40) } },
    'two thousand files': Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [nth(i + 1), added(i + 1)])),
  };

  // One world for all, one after the other; a test for each, so that the limit is for one of them.
  const id = 'hostile';
  let w; let A; let B;
  before(async () => {
    w = await world();
    [A, B] = w.people;
    await A.init();
    await A.startSession('Hostile');
    await B.init();
    await B.joinSession(id);
  }, LONG);
  after(() => w?.close());

  for (const [name, files] of Object.entries(shapes)) {
    test(`${name} arrives while 0.3.0 is open: it goes on, a restart opens it, and it stays as it was put`, LONG, async () => {
      await listCommit(w, id, { decisions: null });
      await listCommit(w, id, files);
      const put = await listed(w, id);
      assert.notEqual(put, '');
      await A.tick();
      await prompt(A, `${name} [[write ${Object.keys(shapes).indexOf(name)}.txt 1]]`);
      assert.equal(A.view().session.items.at(-1).kind, 'reply');
      B.close();
      await B.idle();
      await fsp.rm(await old.store.dataDir(w.world.clones[1], id), { recursive: true });
      B = w.restart(1);
      await B.init();
      await B.tick();
      await B.request();
      await A.tick();
      await A.pass('tobias', '');
      await B.tick();
      await B.pass('karl', '');
      for (const e of [A, B]) await e.tick();
      [A, B].forEach((e, i) => unharmed(e, id, w, i));
      assert.equal(await listed(w, id), put);
      assert.deepEqual(await touchedBy(w, id), ['List']);
    });
  }
});
