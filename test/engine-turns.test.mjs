// The engine: the story of a session, memory across a handover, and one person in two Conflabs.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git, headSha, originUrl } from '../src/git.mjs';
import { refresh, update } from '../src/store.mjs';
import * as rules from '../src/rules.mjs';
import { standingInstructions } from '../src/claude.mjs';
import { loadLocal, localPath } from '../src/local.mjs';
import { bannerFor } from '../public/render.js';
import { displayRemote, peopleView } from '../src/engine.mjs';
import { ConflabError } from '../src/errors.mjs';
import { NAME_MAX } from '../src/colours.mjs';
import {
  setup, calls, runs, argAfter, dataText, has, until, gate, exists, items, lastItem, colours, prompt,
  startAll, kinds, claudeTimes, runStarts, heldStartsFirst, runInputs, alive,
} from './helpers/engine.mjs';

const DENIED = 'Ran curl https://example.com';
const person = (e, id) => e.view().session.people.find((p) => p.id === id);

describe('displayRemote and colours (pure)', () => {
  test('displayRemote never shows credentials', () => {
    assert.equal(displayRemote('https://karl:secret@example.test/o/r.git'), 'o/r');
    assert.equal(displayRemote('git@github.com:o/r.git'), 'o/r');
    assert.equal(displayRemote('https://github.com/o/r'), 'o/r');
    assert.equal(displayRemote('ssh://git@github.com:22/o/r.git'), 'o/r');
    assert.equal(displayRemote('https://tok@github.com/team/sub/r.git/'), 'sub/r');
    assert.equal(displayRemote(path.join(os.tmpdir(), 'x', 'remote.git')), 'remote.git');
    assert.equal(displayRemote('C:\\Users\\Karl\\proj'), 'proj');
    assert.equal(displayRemote(null), '');
    assert.equal(displayRemote(''), '');
  });

  test('peopleView keeps the join order and takes each colour from the project list (K8)', () => {
    const at = (s) => `2026-12-10T10:00:0${s}.000Z`;
    const snapshot = {
      state: { stint: 1, holder: 'b', declined: [] },
      people: [
        { id: 'z', name: 'Z', joinedAt: at(0) }, { id: 'a', name: 'A', joinedAt: at(1) },
        { id: 'b', name: 'B', joinedAt: at(2) }, { id: 'c', name: 'C', joinedAt: at(3) },
      ],
      requests: [{ person: 'c', stint: 1, at: at(4) }],
      log: [],
    };
    const colours = new Map([['a', 0], ['z', 1], ['b', 2], ['c', null]]);
    for (const me of ['z', 'a', 'b', 'c']) {
      const people = peopleView(snapshot, me, colours);
      assert.deepEqual(people.map((p) => [p.id, p.colour]), [['z', 1], ['a', 0], ['b', 2], ['c', null]]);
      assert.deepEqual(people.filter((p) => p.isMe).map((p) => p.id), [me]);
    }
    const people = peopleView(snapshot, 'z', colours);
    assert.deepEqual(people.find((p) => p.id === 'b'), { id: 'b', name: 'B', colour: 2, isMe: false, hasControl: true, requesting: false });
    assert.equal(people.find((p) => p.id === 'c').requesting, true);
    assert.deepEqual(peopleView(snapshot, 'z').map((p) => p.colour), [null, null, null, null]);
  });

  test('peopleView shows each name cleaned and cut as the Project screen does; ids stay exact (G5)', () => {
    const snapshot = {
      state: { stint: 1, holder: 'karl', declined: [] },
      people: [
        { id: 'karl', name: 'Karl\u202e lrt' }, { id: 'ann', name: `\u0007Ann\u2066\u0000${'n'.repeat(300)}` },
        { id: 'bob', name: '\u202e\u200f' }, { id: 'cy', name: '' },
      ],
      requests: [],
      log: [],
    };
    const people = peopleView(snapshot, 'karl');
    assert.deepEqual(people.map((p) => p.id), ['karl', 'ann', 'bob', 'cy']);
    assert.equal(people[0].name, 'Karl lrt');
    assert.equal(people[1].name, `Ann ${'n'.repeat(NAME_MAX - 4)}`);
    assert.deepEqual(people.slice(2).map((p) => p.name), ['bob', 'cy'], 'nothing left: the id stands in');
    assert.equal(people[0].hasControl, true);
  });
});

test('init in a repo without origin rejects no-remote', async () => {
  const w = await setup(['Karl']);
  try {
    await git(w.world.clones[0], ['remote', 'remove', 'origin']);
    await assert.rejects(w.engines[0].init(), { code: 'no-remote' });
  } finally { await w.close(); }
});

describe('the story', () => {
  let w;
  let A;
  let B;
  let id;
  before(async () => {
    w = await setup();
    [A, B] = w.engines;
  });
  after(async () => { await w.close(); });

  test('start, join, prompt, request, decline, pass, prompt', async () => {
    // 1
    await A.init();
    await A.startSession('Offline queue');
    id = A.view().session.id;
    assert.equal(id, 'offline-queue');
    assert.equal(A.view().session.iAmHolder, true);
    assert.equal(A.view().session.canPrompt, true);
    assert.equal(A.view().session.title, 'Offline queue');

    // 2
    await B.init();
    assert.deepEqual(B.view().sessions, [{ id: 'offline-queue', title: 'Offline queue', active: false, newer: false }]);
    await B.joinSession('offline-queue');
    await A.tick();
    assert.equal(A.view().session.people.length, 2);
    assert.deepEqual(colours(A), { karl: 0, tobias: 1 });
    assert.deepEqual(colours(B), colours(A));
    assert.equal(person(A, 'karl').isMe, true);
    assert.equal(person(B, 'tobias').isMe, true);
    assert.equal(person(B, 'karl').hasControl, true);

    // 3
    await A.sendPrompt('add notes [[write notes.txt hello]] [[sleep 1500]]');
    assert.equal(A.view().session.running, true);
    assert.equal(A.view().session.canPrompt, false);
    await B.tick();
    assert.equal(lastItem(B).kind, 'prompt');
    assert.equal(lastItem(B).by, 'karl');
    assert.ok(!items(B).some((e) => e.kind === 'reply'));
    await A.idle();
    assert.equal(A.view().session.running, false);
    assert.equal(A.view().session.canPrompt, true);
    await B.tick();
    const reply = lastItem(B);
    assert.equal(reply.kind, 'reply');
    assert.equal(reply.by, 'karl');
    assert.deepEqual(reply.files, ['notes.txt']);
    assert.equal(reply.summary, 'fake summary');
    assert.equal(reply.error, '');
    assert.match(reply.commit, /^[0-9a-f]{7}$/);
    assert.equal(fs.readFileSync(path.join(w.world.clones[1], 'notes.txt'), 'utf8'), 'hello');
    assert.equal(B.view().session.step.inStep, true);
    assert.equal(B.view().session.commit, reply.commit);

    // 4
    await assert.rejects(B.sendPrompt('x'), { code: 'not-allowed' });

    // 5
    await B.request();
    await A.tick();
    assert.equal(person(A, 'tobias').requesting, true);
    await A.decline('tobias');
    await B.tick();
    assert.ok(B.view().session.myRequest);
    assert.equal(B.view().session.myRequest.declined, true);
    assert.equal(person(B, 'tobias').requesting, false);
    w.now.advance(121000);
    await assert.rejects(B.takeControl(), { code: 'not-allowed' });

    // 6
    await B.cancelRequest();
    assert.equal(B.view().session.myRequest, null);
    await B.request();
    assert.equal(B.view().session.myRequest.declined, false);
    await A.pass('tobias', 'your go');
    await B.tick();
    assert.equal(B.view().session.iAmHolder, true);
    assert.equal(B.view().session.canPrompt, true);
    const passed = lastItem(B);
    assert.equal(passed.kind, 'pass');
    assert.equal(passed.from, 'karl');
    assert.equal(passed.to, 'tobias');
    assert.equal(passed.note, 'your go');
    await A.tick();
    assert.equal(A.view().session.iAmHolder, false);
    assert.equal(A.view().session.canPrompt, false);

    // 7
    await prompt(B, 'second [[write b.txt two]]');
    await A.tick();
    assert.equal(fs.readFileSync(path.join(w.world.clones[0], 'b.txt'), 'utf8'), 'two');
    assert.equal(await headSha(w.world.clones[0]), await headSha(w.world.clones[1]));
    assert.equal(A.view().session.step.inStep, true);
  });

  test('after the story: colours stay put in a fresh engine', async () => {
    const A2 = w.engine(0);
    await A2.init();
    await A2.tick();
    assert.equal(A2.view().session.id, id);
    assert.deepEqual(colours(A2), { karl: 0, tobias: 1 });
  });

  test('after the story: no credentials, home folder or email address leaves the clone', async () => {
    const view = JSON.stringify(A.view());
    assert.equal(A.view().project.remote, 'remote.git');
    assert.equal(A.view().project.name, path.basename(w.world.clones[0]));
    assert.ok(!has(view, await originUrl(w.world.clones[0])));
    const data = await dataText(w.world.clones[0], id);
    assert.ok(!has(data, os.homedir()));
    assert.ok(!data.includes('@example.test'));
  });
});

test('memory across a handover; the resume id stays with its owner', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [rootA, rootB] = w.world.clones;
    const id = await startAll(w, 'Mem');

    await prompt(A, 'first question');
    const sid = (await loadLocal(rootA)).sessions[id].claude.sessionId;
    assert.match(sid, /^[0-9a-f-]{36}$/);
    await prompt(A, 'second question');
    const [r1, r2] = runs(w.logs[0]);
    assert.equal(argAfter(r1.argv, '--resume'), null);
    assert.equal(argAfter(r2.argv, '--resume'), sid);
    assert.equal(r2.stdin, 'second question');

    // The system prompt is the same for the whole stint and holds no prompt text.
    assert.equal(typeof r1.systemPrompt, 'string');
    assert.equal(r1.systemPrompt, r2.systemPrompt);
    assert.ok(!r1.systemPrompt.includes('first question'));
    assert.ok(!r1.systemPrompt.includes('second question'));

    await A.pass('tobias', '');
    await B.tick();
    await prompt(B, 'tobias here');
    const [t1] = runs(w.logs[1]);
    assert.equal(argAfter(t1.argv, '--resume'), null);
    assert.ok(t1.stdin.includes('first question'));
    assert.ok(t1.stdin.includes('second question'));
    assert.ok(t1.stdin.endsWith('tobias here'));

    // Back to Karl in a later stint: a fresh conversation.
    await B.pass('karl', 'back to you');
    await A.tick();
    await prompt(A, 'third question');
    const r3 = runs(w.logs[0])[2];
    assert.equal(argAfter(r3.argv, '--resume'), null);
    assert.ok(r3.stdin.includes('tobias here'));

    for (const r of [...runs(w.logs[0]), ...runs(w.logs[1])]) {
      assert.ok(r.argv.includes('--safe-mode'));
      assert.equal(argAfter(r.argv, '--setting-sources'), 'user');
      for (const a of r.argv) {
        assert.ok(!/question|tobias here/.test(a), a);
        assert.ok(!a.startsWith('--system-prompt-snapshot'));
        assert.notEqual(a, '--allow-account-switch');
      }
    }

    // Karl's Claude session ids are in A's local.json and nowhere else.
    const latest = (await loadLocal(rootA)).sessions[id].claude.sessionId;
    assert.ok(latest && latest !== sid);
    assert.ok(fs.readFileSync(await localPath(rootA), 'utf8').includes(latest));
    const data = await dataText(rootA, id);
    for (const k of [sid, latest]) {
      assert.ok(!data.includes(k));
      assert.ok(!JSON.stringify(A.view()).includes(k));
      assert.ok(!JSON.stringify(B.view()).includes(k));
      assert.ok(!fs.readFileSync(await localPath(rootB), 'utf8').includes(k));
      for (const c of calls(w.logs[1])) assert.ok(!c.argv.includes(k) && !c.stdin.includes(k));
    }
  } finally { await w.close(); }
});

test('project instructions from CLAUDE.md go into the system prompt file', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    await startAll(w, 'Docs');
    await prompt(A, 'one');
    const standing = standingInstructions({ sessionTitle: 'Docs', people: [{ id: 'karl', name: 'Karl' }], me: { id: 'karl', name: 'Karl' } });
    assert.equal(runs(w.logs[0])[0].systemPrompt, standing);

    await fsp.appendFile(path.join(root, '.git/info/exclude'), '\nCLAUDE.md\n');
    await fsp.writeFile(path.join(root, 'CLAUDE.md'), 'Say the codeword PINEAPPLE.\n');
    await prompt(A, 'two');
    const sp = runs(w.logs[0])[1].systemPrompt;
    assert.ok(sp.startsWith(standing));
    assert.match(sp, /\nProject instructions \(from CLAUDE\.md\), up to the line "(End of CLAUDE\.md [0-9a-f]+)":\n[^]*\n\1\n$/);
    assert.ok(sp.includes('codeword PINEAPPLE'));
    // The temp folder is gone after the run.
    assert.equal(fs.existsSync(argAfter(runs(w.logs[0])[1].argv, '--append-system-prompt-file')), false);
  } finally { await w.close(); }
});

test('a pasted image is saved locally; only its marker is shared, and Claude is told where it is', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    await startAll(w, 'Pictures');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const name = await A.saveImage('image/png', png.toString('base64'));
    assert.match(name, /^[0-9a-f]{16}\.png$/);
    await assert.rejects(A.saveImage('image/svg+xml', png.toString('base64')), { code: 'bad-input' });
    await assert.rejects(A.saveImage('image/png', ''), { code: 'bad-input' });

    await prompt(A, `look at [image: ${name}] please`);
    const run = runs(w.logs[0])[0];
    const dir = argAfter(run.argv, '--add-dir');
    assert.ok(dir && fs.readFileSync(path.join(dir, name)).equals(png));
    assert.ok(run.stdin.includes(`[image: ${name}] is ${path.join(dir, name)}`));
    const shared = items(A).find((i) => i.kind === 'prompt');
    assert.equal(shared.text, `look at [image: ${name}] please`);

    // a marker with no file behind it adds nothing
    await prompt(A, 'and [image: 0000000000000000.png]');
    assert.equal(runs(w.logs[0])[1].argv.includes('--add-dir'), false);
  } finally { await w.close(); }
});

test('a refused resume falls back to a fresh conversation, also when it reads like a sign-in error', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Resume');
    await prompt(A, 'first ask');
    const sid = (await loadLocal(root)).sessions[id].claude.sessionId;

    let n = 1;
    for (const refusal of ['1', 'Not logged in · Please run /login']) {
      w.envs[0].FAKE_CLAUDE_REFUSE_RESUME = refusal;
      const before = runs(w.logs[0]).length;
      const resumeId = (await loadLocal(root)).sessions[id].claude.sessionId;
      await prompt(A, `ask number ${++n}`);
      const [first, second, ...more] = runs(w.logs[0]).slice(before);
      assert.equal(more.length, 0);
      assert.equal(argAfter(first.argv, '--resume'), resumeId);
      assert.equal(argAfter(second.argv, '--resume'), null);
      assert.ok(second.stdin.includes('first ask'));
      assert.ok(second.stdin.endsWith(`ask number ${n}`));

      const log = items(A);
      const at = log.findIndex((e) => e.kind === 'prompt' && e.text === `ask number ${n}`);
      const after = log.slice(at + 1);
      assert.equal(after.length, 1);
      assert.equal(after[0].kind, 'reply');
      assert.equal(after[0].error, '');
      const now = (await loadLocal(root)).sessions[id].claude;
      assert.ok(now.sessionId && now.sessionId !== resumeId && now.sessionId !== sid);
      assert.equal(A.view().claudeProblem, null);
    }
  } finally { await w.close(); }
});

test('after a stop, the next prompt starts fresh', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Stop');
    await prompt(A, 'warm up');
    await A.sendPrompt('long one [[sleep 20000]]');
    await until(() => runs(w.logs[0]).length === 2, 'the second run');
    assert.ok(argAfter(runs(w.logs[0])[1].argv, '--resume'));
    await A.stop();
    await A.idle();
    assert.equal(lastItem(A).kind, 'stopped');
    assert.equal(lastItem(A).by, 'karl');
    assert.equal((await loadLocal(root)).sessions[id].claude, null);
    assert.equal(A.view().session.canPrompt, true);

    // The fake obeys directives in the new prompt only, not in the history before it.
    const next = 'next one';
    await prompt(A, next);
    const r = runs(w.logs[0])[2];
    assert.equal(argAfter(r.argv, '--resume'), null);
    assert.ok(r.stdin.includes('long one [[sleep 20000]]'));
    assert.ok(r.stdin.endsWith(next));
  } finally { await w.close(); }
});

test('a refused command shows live and is saved as a denial; a retry shows as status', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    await startAll(w, 'Live');
    const live = [];
    A.on('live', (e) => live.push(e));
    await A.sendPrompt('try [[deny]] [[retry]] [[sleep 800]]');
    await until(() => live.some((e) => e.type === 'status' && e.text), 'a status event');
    assert.ok(live.some((e) => e.type === 'denied' && e.label === DENIED));
    const during = A.view().session.live;
    assert.deepEqual(during.denials, [DENIED]);
    assert.equal(during.status, 'Claude is busy. Trying again (2 of 10).');
    await A.idle();
    assert.equal(A.view().session.live, null);
    const reply = lastItem(A);
    assert.equal(reply.kind, 'reply');
    assert.deepEqual(reply.denials, [DENIED]);
    assert.ok(!reply.actions.includes(DENIED));
    assert.equal(reply.error, '');
    assert.equal(A.view().auth, 'subscription');
  } finally { await w.close(); }
});

test('take control after the wait, not before', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Take');
    await B.request();
    w.now.advance(119000);
    await assert.rejects(B.takeControl(), { code: 'not-allowed' });
    assert.equal(B.view().session.iAmHolder, false);
    w.now.advance(2000);
    await B.takeControl();
    assert.equal(B.view().session.iAmHolder, true);
    assert.equal(B.view().session.canPrompt, true);
    assert.equal(lastItem(B).kind, 'takeover');
    await A.tick();
    assert.equal(A.view().session.iAmHolder, false);
    assert.equal(A.view().session.stint, 2);
  } finally { await w.close(); }
});

test('control taken mid-run: the run is stopped and its work is not shared', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Taken');
    await A.sendPrompt('slow [[write late.txt x]] [[sleep 20000]]');
    await B.request();
    w.now.advance(121000);
    await B.takeControl();
    await A.tick();
    await A.idle();
    const log = items(A);
    const at = log.findIndex((e) => e.kind === 'prompt');
    assert.deepEqual(log.slice(at + 1).map((e) => e.kind), ['takeover']);
    const onRemote = await git(w.world.remote, ['cat-file', '-e', `conflab/${id}:late.txt`], { allowFail: true });
    assert.notEqual(onRemote.code, 0);
    assert.equal(A.view().session.controlTaken, true);
    assert.equal(A.view().session.iAmHolder, false);
    const rootA = w.world.clones[0];
    assert.equal(await exists(rootA, 'HEAD:late.txt'), true);

    // Control comes back with nothing new: the stopped run's commit is not pushed.
    await B.pass('karl', '');
    await A.tick();
    assert.equal(A.view().session.iAmHolder, true);
    assert.equal(A.view().session.step.reason, 'local-commits');
    assert.equal(A.view().session.canPrompt, false);
    assert.equal(await exists(w.world.remote, `conflab/${id}:late.txt`), false);

    const r = await A.setAside();
    assert.equal(r.session.id, id);
    assert.match(r.aside.branch, /^conflab-aside\//);
    assert.equal(await exists(rootA, `${r.aside.branch}:late.txt`), true);
    assert.equal(await exists(rootA, 'HEAD:late.txt'), false);
    assert.equal(A.view().session.step.inStep, true);
    assert.equal(A.view().session.controlTaken, false);
    assert.equal(A.view().session.canPrompt, true);
  } finally { await w.close(); }
});

test('closed mid-turn: the next start logs stopped and unlocks the prompt', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Crash');
    await prompt(A, 'before the crash');
    assert.ok((await loadLocal(root)).sessions[id].claude);
    A.close();
    await update(root, id, (s) => rules.prompt(s, 'karl', 'never answered', w.now(), A.copy), { author: { id: 'karl', name: 'Karl' } });
    const A2 = w.engine(0);
    await A2.init();
    await A2.tick();
    assert.deepEqual(items(A2).map((e) => e.kind), ['prompt', 'reply', 'prompt', 'stopped']);
    assert.equal(A2.view().session.canPrompt, true);
    // The conversation that was cut short is forgotten: the next prompt starts fresh.
    assert.equal((await loadLocal(root)).sessions[id].claude, null);
    await prompt(A2, 'after the crash');
    const r = runs(w.logs[0]).at(-1);
    assert.equal(argAfter(r.argv, '--resume'), null);
    assert.ok(r.stdin.includes('never answered'));
  } finally { await w.close(); }
});

// ---- two Conflabs under one name ----------------------------------------------------------

const ELSEWHERE = 'Claude is still working on your last prompt in another Conflab. Wait for it, or stop that turn.';
const ENDED_ELSEWHERE = 'This turn was marked as stopped from another Conflab under your name, so Claude was stopped here '
  + 'and its reply was not shared. File changes it had already made are kept. If you did not do that, another Conflab is '
  + 'running for this project, maybe an older version: close it.';

// Karl twice: two clones under the same name (two computers, or the command on one clone and the
// app on another). A started the session, B joined it; both ticked once.
async function twoOfMe() {
  const w = await setup(['Karl', 'Karl again']);
  await git(w.world.clones[1], ['config', 'user.name', 'Karl']);
  const id = await startAll(w, 'Twice');
  const [A, B] = w.engines;
  assert.equal(B.me.id, A.me.id);
  assert.notEqual(B.copy, A.copy);
  return { w, A, B, id };
}

test('two Conflabs under one name: the one that did not send the prompt leaves the turn alone and watches it', async () => {
  const { w, A, B, id } = await twoOfMe();
  try {
    const g = gate(w, 0);
    await A.sendPrompt('build it [[say First part]]');
    await until(() => A.view().session.live?.trail?.length > 0, 'the run to say something');
    for (let i = 0; i < 4; i++) await B.tick();
    const log = (await refresh(w.world.clones[1], id)).log;
    assert.deepEqual(kinds(log), ['prompt/karl'], 'no stopped entry');
    assert.equal(log[0].origin, A.copy);
    const v = B.view().session;
    assert.equal(v.elsewhere, true);
    assert.equal(v.canPrompt, false);
    assert.equal(v.running, false);
    await assert.rejects(B.sendPrompt('me too'), (err) => {
      assert.ok(err instanceof ConflabError);
      assert.equal(err.code, 'running-elsewhere');
      assert.equal(err.message, ELSEWHERE);
      return true;
    });
    assert.deepEqual(kinds((await refresh(w.world.clones[1], id)).log), ['prompt/karl'], 'nothing was sent');
    assert.equal(A.view().session.elsewhere, false, 'the copy running Claude is not "elsewhere"');
    assert.equal(A.view().claudeProblem, null);

    // B watches the turn as it would another person's.
    assert.equal(await A.publishLive(), true);
    await B.tick();
    assert.equal(B.view().session.watch?.by, 'karl');
    assert.deepEqual(B.view().session.watch.trail, [{ k: 'note', text: 'First part' }]);

    g.open();
    await A.idle();
    assert.deepEqual(kinds(items(A)), ['prompt/karl', 'reply/karl']);
    await B.tick();
    assert.deepEqual(kinds(items(B)), ['prompt/karl', 'reply/karl']);
    assert.equal(B.view().session.elsewhere, false);
    assert.equal(B.view().session.watch, null);
    assert.equal(B.view().session.canPrompt, true);
    assert.equal(A.view().claudeProblem, null);
  } finally { await w.close(); }
});

test('two Conflabs under one name: Stop in the other one ends the turn; the one running Claude stops it and says why', async () => {
  const { w, A, B, id } = await twoOfMe();
  try {
    await A.sendPrompt('long one [[say Working]] [[sleep 20000]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await B.tick();
    assert.equal(B.view().session.elsewhere, true);
    await B.stop();
    assert.deepEqual(kinds((await refresh(w.world.clones[1], id)).log), ['prompt/karl', 'stopped/karl']);
    assert.equal(B.view().session.elsewhere, false);
    assert.equal(B.view().session.canPrompt, true);

    assert.equal(A.view().session.running, true);
    const started = Date.now();
    await A.tick();
    await A.idle();
    assert.ok(Date.now() - started < 15000, 'stopped, not waited for');
    assert.equal(A.view().session.running, false);
    assert.equal(A.view().claudeProblem, ENDED_ELSEWHERE);
    assert.equal(A.view().problemFrom, 'elsewhere');
    assert.equal(A.view().session.controlTaken, false);
    const log = (await refresh(w.world.clones[0], id)).log;
    assert.deepEqual(kinds(log), ['prompt/karl', 'stopped/karl'], 'no reply is logged');

    // The notice goes once A sends its next prompt, which runs as usual.
    await prompt(A, 'next one');
    assert.equal(A.view().claudeProblem, null);
    assert.deepEqual(kinds(items(A)), ['prompt/karl', 'stopped/karl', 'prompt/karl', 'reply/karl']);
    assert.equal(argAfter(runs(w.logs[0]).at(-1).argv, '--resume'), null, 'the cut conversation is not resumed');
  } finally { await w.close(); }
});

test('two Conflabs under one name: a reply that finds its turn stopped from elsewhere is not dropped silently', async () => {
  const { w, A, B, id } = await twoOfMe();
  try {
    const g = gate(w, 0);
    await A.sendPrompt('answer me');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await B.tick();
    await B.stop();
    // Claude finishes before A's next tick has seen the stop.
    g.open();
    await A.idle();
    assert.equal(A.view().claudeProblem, ENDED_ELSEWHERE);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'stopped/karl']);
    // That conversation is not resumed: it holds a reply nobody else saw.
    await prompt(A, 'again');
    assert.equal(argAfter(runs(w.logs[0]).at(-1).argv, '--resume'), null);
    assert.equal(A.view().claudeProblem, null);
  } finally { await w.close(); }
});

test('two Conflabs under one name: a prompt sent after a stop from elsewhere never gets the old run\'s reply', async () => {
  const { w, A, B, id } = await twoOfMe();
  try {
    const g = gate(w, 0);
    await A.sendPrompt('first');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await B.tick();
    await B.stop();
    await prompt(B, 'from B');
    g.open();
    await A.idle();
    const log = (await refresh(w.world.clones[0], id)).log;
    assert.deepEqual(kinds(log), ['prompt/karl', 'stopped/karl', 'prompt/karl', 'reply/karl']);
    assert.equal(log[2].origin, B.copy);
    assert.match(log[3].text, /from B/);
    assert.equal(A.view().claudeProblem, ENDED_ELSEWHERE);
  } finally { await w.close(); }
});

test('two Conflabs under one name: a late reply after the other stopped the turn and ran one that changed the code', async () => {
  const { w, A, B, id } = await twoOfMe();
  const [rootA] = w.world.clones;
  try {
    const g = gate(w, 0);
    await A.sendPrompt('first [[write a.txt from-A]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await B.tick();
    await B.stop();
    await prompt(B, 'from B [[write b.txt from-B]]');
    // A was asleep meanwhile: its Claude finishes only now, after the agreed commit moved on.
    g.open();
    await A.idle();
    assert.equal(A.pending, null, 'nothing left waiting to save');
    assert.equal(A.view().notice, null);
    assert.equal(A.view().error, null);
    assert.equal(A.view().claudeProblem, ENDED_ELSEWHERE);
    const log = (await refresh(rootA, id)).log;
    assert.deepEqual(kinds(log), ['prompt/karl', 'stopped/karl', 'prompt/karl', 'reply/karl']);
    assert.match(log[3].text, /from B/);
    assert.equal(await exists(w.world.remote, `conflab/${id}:a.txt`), false, 'A\'s work is not pushed');
    for (let i = 0; i < 2; i++) await A.tick();
    assert.equal(A.view().error, null);
    // A's commit is kept here, as after control was taken: out of step until it is set aside.
    assert.equal(A.view().session.step.reason, 'local-commits');
    assert.equal(A.view().session.canPrompt, false);
    const r = await A.setAside();
    assert.equal(await exists(rootA, `${r.aside.branch}:a.txt`), true);
    assert.equal(A.view().session.canPrompt, true);
    await prompt(A, 'after setting it aside');
    assert.deepEqual(kinds((await refresh(rootA, id)).log).slice(-2), ['prompt/karl', 'reply/karl']);
    assert.equal(argAfter(runs(w.logs[0]).at(-1).argv, '--resume'), null, 'the cut conversation is not resumed');
  } finally { await w.close(); }
});

test('two Conflabs under one name: file changes of a turn stopped from the other stay here, as after a takeover', async () => {
  const { w, A, B, id } = await twoOfMe();
  const [rootA] = w.world.clones;
  try {
    const g = gate(w, 0);
    await A.sendPrompt('change it [[write a.txt from-A]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await B.tick();
    await B.stop();
    g.open();
    await A.idle();
    for (let i = 0; i < 2; i++) await A.tick();
    assert.equal(A.view().claudeProblem, ENDED_ELSEWHERE);
    assert.deepEqual(kinds((await refresh(rootA, id)).log), ['prompt/karl', 'stopped/karl'], 'nothing more is logged');
    assert.equal(await exists(w.world.remote, `conflab/${id}:a.txt`), false, 'nor pushed');
    assert.equal(A.view().session.canPrompt, false);
    assert.equal(bannerFor(A.view())?.setAside, true);
    const r = await A.setAside();
    assert.equal(await exists(rootA, `${r.aside.branch}:a.txt`), true);
    assert.equal(A.view().session.canPrompt, true);
  } finally { await w.close(); }
});

test('a commit rewritten by hand while I hold control: out of step, and the banner does not speak of an ended turn', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    await startAll(w, 'By hand');
    await prompt(A, 'make it [[write m.txt 1]]');
    await git(root, ['commit', '--amend', '-q', '-m', 'reworded by hand']);
    await A.tick();
    const s = A.view().session;
    assert.equal(s.holder, A.me.id);
    assert.equal(s.controlTaken, false);
    assert.equal(s.step.reason, 'local-commits');
    assert.equal(bannerFor(A.view()).text, 'This folder has saved changes that are not in the session\'s shared code, and the session has '
      + 'changes this folder does not have. They are on this computer only; Conflab will not overwrite them. To share them, run '
      + `"git pull --no-rebase --no-edit origin conflab/${A.view().session.id}" in this folder: it brings in the session's shared code `
      + 'and combines it with these changes. If Git answers "Automatic merge failed", open the files it names after "CONFLICT", fix '
      + 'the places marked with <<<<<<< and >>>>>>>, then run "git commit -a --no-edit": it saves the combined files. Then choose Review changes.');
    assert.equal(bannerFor(A.view()).setAside, true);
  } finally { await w.close(); }
});

test('two Conflabs under one name sending at the same moment: one prompt, one Claude, the other is refused', async () => {
  const { w, A, B, id } = await twoOfMe();
  try {
    const times = [claudeTimes(w, 0), claudeTimes(w, 1)];
    heldStartsFirst(A, times[0]);
    heldStartsFirst(B, times[1]);
    const gates = [gate(w, 0, 'ga'), gate(w, 1, 'gb')];
    const sent = await Promise.allSettled([A.sendPrompt('from A'), B.sendPrompt('from B')]);
    const won = sent.findIndex((r) => r.status === 'fulfilled');
    const lost = 1 - won;
    assert.ok(won >= 0 && sent[lost].status === 'rejected', JSON.stringify(sent.map((r) => r.status)));
    assert.equal(sent[lost].reason.code, 'running-elsewhere');
    assert.equal(sent[lost].reason.message, ELSEWHERE);
    const [held, ...more] = runStarts(times[lost]);
    assert.ok(held, 'the other started a held Claude too');
    assert.deepEqual(more, []);
    await until(() => !alive(held.pid), 'its held Claude to end');
    assert.deepEqual(runInputs(times[lost]), [], 'ended having been given nothing');
    for (const g of gates) g.open();
    for (const e of w.engines) await e.idle();
    const log = (await refresh(w.world.clones[0], id)).log;
    assert.deepEqual(kinds(log), ['prompt/karl', 'reply/karl']);
    assert.equal(log[0].origin, w.engines[won].copy);
    assert.equal(runs(w.logs[won]).length, 1, 'one Claude ran');
    assert.equal(runs(w.logs[lost]).length, 0, 'the other never started');
    assert.equal((await loadLocal(w.world.clones[lost])).sessions[id].claude, null, 'no conversation kept for the loser');
    await w.engines[lost].tick();
    assert.equal(w.engines[lost].view().claudeProblem, null);
    assert.equal(w.engines[lost].view().session.canPrompt, true);
  } finally { await w.close(); }
});
