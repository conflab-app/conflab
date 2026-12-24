// Three people in one session, the most the README promises: whole rounds, and what happens when two or
// all three of them do something at the same moment. Every test ends with `agree`: all three copies, and
// the shared repository, hold the same conversation, decisions, people, person in control and code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, headSha } from '../src/git.mjs';
import { listOf } from '../src/decisions.mjs';
import { setup, prompt, startAll, items, lastItem, colours, gate, until, runs, tip, cost } from './helpers/engine.mjs';

const NAMES = ['Karl', 'Tobias', 'Ann'];
const together = (...actions) => Promise.all(actions.map((act) => act()));
const tickAll = (w) => Promise.all(w.engines.map((e) => e.tick()));
const requesting = (e) => e.view().session.people.filter((p) => p.requesting).map((p) => p.id).sort();
const fileIn = (w, i, name) => fs.existsSync(path.join(w.world.clones[i], name)) && fs.readFileSync(path.join(w.world.clones[i], name), 'utf8');
const decide = (e, text) => e.addDecisions({ sessionId: e.view().session.id, entries: [{ kind: 'decided', text }] });
const ran = (turn) => turn?.trail?.some((i) => i.out === 'one.txt');
// What a reply cost is on its writer's page only.
const shared = (e) => items(e).map(({ costUsd: _own, ...rest }) => rest);

async function agree(w, id, { holder }) {
  await tickAll(w);
  const onRemote = (await git(w.world.remote, ['rev-parse', `conflab-data/${id}`])).stdout.trim();
  const code = await tip(w, id);
  const [first] = w.engines;
  for (const [i, e] of w.engines.entries()) {
    const root = w.world.clones[i];
    const s = e.view().session;
    assert.equal(e.view().error, null, NAMES[i]);
    assert.equal(e.view().offline, false, NAMES[i]);
    assert.equal(s.holder, holder, `${NAMES[i]} sees who has control`);
    assert.equal(s.iAmHolder, e.me.id === holder);
    assert.equal(s.canPrompt, e.me.id === holder, `${NAMES[i]} can prompt only with control`);
    assert.equal(e.dataHead, onRemote, `${NAMES[i]} has the shared data`);
    assert.deepEqual(shared(e), shared(first), `${NAMES[i]} has the same conversation`);
    assert.deepEqual(listOf(e.snapshot), listOf(first.snapshot), `${NAMES[i]} has the same decisions`);
    assert.deepEqual(s.people.map((p) => p.id), first.view().session.people.map((p) => p.id));
    assert.equal(await headSha(root), code, `${NAMES[i]} has the shared code`);
    assert.equal(s.step.inStep, true);
    assert.equal((await git(root, ['status', '--porcelain'])).stdout, '', `${NAMES[i]}'s folder is clean`);
  }
}

test('a round of three: each prompts once, and every answer and its files reach the two others', async () => {
  const w = await setup(NAMES);
  try {
    const id = await startAll(w, 'Three');
    const order = [0, 1, 2, 0];
    for (const [turn, i] of order.slice(0, 3).entries()) {
      const e = w.engines[i];
      assert.equal(e.view().session.canPrompt, true, `${NAMES[i]} can prompt`);
      await prompt(e, `turn ${turn} [[write ${NAMES[i]}.txt by ${NAMES[i]}]] [[decide DECIDED: rule ${turn}]]`);
      const others = [0, 1, 2].filter((x) => x !== i);
      await Promise.all(others.map((x) => w.engines[x].tick()));
      for (const x of others) {
        assert.equal(lastItem(w.engines[x]).by, e.me.id);
        assert.equal(fileIn(w, x, `${NAMES[i]}.txt`), `by ${NAMES[i]}`, `${NAMES[x]} has the file`);
        await assert.rejects(w.engines[x].sendPrompt('not mine'), { code: 'not-allowed' });
      }
      await e.pass(w.engines[order[turn + 1]].me.id, `over to you, ${turn}`);
      await tickAll(w);
    }
    await agree(w, id, { holder: 'karl' });
    assert.deepEqual(items(w.engines[1]).map((x) => `${x.kind}/${x.by ?? x.from}`), ['karl', 'tobias', 'ann'].flatMap((p) => [`prompt/${p}`, `reply/${p}`, `pass/${p}`]));
    assert.deepEqual(listOf(w.engines[2].snapshot).inForce.map((d) => [d.text, d.by]), [['rule 0', 'karl'], ['rule 1', 'tobias'], ['rule 2', 'ann']]);
    // The third person's AI was told what both others said and decided.
    const told = runs(w.logs[2])[0].stdin;
    for (const said of ['turn 0', 'turn 1', 'rule 0', 'rule 1']) assert.ok(told.includes(said), said);
  } finally { await w.close(); }
});

test('two join at the same moment: both are in, with colours of their own', async () => {
  const w = await setup(NAMES);
  try {
    const [A, B, C] = w.engines;
    await A.init();
    await A.startSession('Both at once');
    const id = A.view().session.id;
    await together(() => B.init(), () => C.init());
    await together(() => B.joinSession(id), () => C.joinSession(id));
    await agree(w, id, { holder: 'karl' });
    assert.deepEqual(A.view().session.people.map((p) => p.id).sort(), ['ann', 'karl', 'tobias']);
    for (const e of w.engines) {
      assert.deepEqual(colours(e), colours(A));
      assert.deepEqual(Object.values(colours(e)).sort(), [0, 1, 2]);
    }
  } finally { await w.close(); }
});

test('while one works: both others watch it live, ask for control at the same moment and take it at the same moment: one gets it', async () => {
  const w = await setup(NAMES);
  try {
    const [A, B, C] = w.engines;
    const id = await startAll(w, 'Taken');
    gate(w, 0);
    await A.sendPrompt('long work [[run ls | one.txt]] [[write late.txt x]]');
    await until(() => ran(A.view().session.live) && fileIn(w, 0, 'late.txt'), 'the live trail and the file');
    assert.equal(await A.publishLive(), true);
    await tickAll(w);
    for (const e of [B, C]) {
      assert.equal(e.view().session.watch.by, 'karl');
      assert.deepEqual(e.view().session.watch.trail, B.view().session.watch.trail);
      assert.ok(ran(e.view().session.watch), 'the command and what it printed');
    }

    await together(() => B.request(), () => C.request());
    await tickAll(w);
    for (const e of w.engines) assert.deepEqual(requesting(e), ['ann', 'tobias'], 'everyone sees both');

    w.now.advance(121000);
    const took = await Promise.allSettled([B.takeControl(), C.takeControl()]);
    assert.deepEqual(took.map((r) => r.status).sort(), ['fulfilled', 'rejected'], 'exactly one has it');
    const lost = took.find((r) => r.status === 'rejected').reason;
    assert.ok(['session-changed', 'not-allowed'].includes(lost.code), `${lost.code}: ${lost.message}`);
    const winner = took[0].status === 'fulfilled' ? B : C;
    const loser = winner === B ? C : B;

    await A.tick();
    await A.idle();
    assert.equal(A.view().session.controlTaken, true);
    assert.equal(A.view().session.running, false, "the first one's AI was stopped");
    await A.setAside();
    await agree(w, id, { holder: winner.me.id });
    assert.equal(items(A).filter((x) => x.kind === 'takeover').length, 1);
    for (const i of [1, 2]) assert.equal(fileIn(w, i, 'late.txt'), false, 'work cut short is not shared');
    // A request is for one person's time in control: the other one asks again.
    assert.equal(loser.view().session.myRequest, null);
    await loser.request();
    await winner.tick();
    assert.deepEqual(requesting(winner), [loser.me.id]);
    await winner.pass(loser.me.id, '');
    await agree(w, id, { holder: loser.me.id });
  } finally { await w.close(); }
});

test('Stop, and decisions added at the same moment by all three', async () => {
  const w = await setup(NAMES);
  try {
    const [A, B, C] = w.engines;
    const id = await startAll(w, 'Stop and decide');
    gate(w, 0);
    await A.sendPrompt('never mind [[say thinking]]');
    await tickAll(w);
    // Each starts from the same copy, so only one push can be first: the others have to do theirs again.
    const c = await cost(() => together(() => decide(B, 'by Tobias'), () => decide(C, 'by Ann')));
    assert.ok(c.network >= 4, `one of the two lost the race (${c.network} network commands)`);
    await A.stop();
    await A.idle();
    await tickAll(w);
    for (const e of w.engines) assert.deepEqual(items(e).map((x) => x.kind), ['prompt', 'stopped']);
    await together(...w.engines.map((e) => () => decide(e, `also by ${e.me.id}`)));
    await agree(w, id, { holder: 'karl' });
    assert.deepEqual(listOf(A.snapshot).inForce.map((d) => d.text).sort(), ['also by ann', 'also by karl', 'also by tobias', 'by Ann', 'by Tobias']);
  } finally { await w.close(); }
});

test('one is offline for a while, one closes the app in the middle of a turn: all three agree afterwards', async () => {
  const w = await setup(NAMES);
  try {
    const [A, B, C] = w.engines;
    const id = await startAll(w, 'Away');
    // Ann's connection goes.
    await git(w.world.clones[2], ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    await C.tick();
    assert.equal(C.view().offline, true);
    await assert.rejects(decide(C, 'not now'));
    await prompt(A, 'one [[write one.txt 1]]');
    await A.pass('tobias', '');
    await B.tick();
    await prompt(B, 'two [[write two.txt 2]]');
    await decide(A, 'while Ann is away');
    assert.equal(fileIn(w, 2, 'one.txt'), false);

    // Back, Ann has all of it after one look.
    await git(w.world.clones[2], ['remote', 'set-url', 'origin', w.world.remote]);
    await C.tick();
    assert.equal(C.view().offline, false);
    assert.deepEqual([fileIn(w, 2, 'one.txt'), fileIn(w, 2, 'two.txt')], ['1', '2']);
    await agree(w, id, { holder: 'tobias' });

    // Tobias closes the app while his AI works, and opens it again.
    gate(w, 1);
    await B.sendPrompt('cut short [[write three.txt 3]]');
    await until(() => runs(w.logs[1]).length === 2, 'the run');
    B.close();
    await B.idle();
    delete w.envs[1].FAKE_CLAUDE_GATE;
    await together(() => A.tick(), () => C.tick());
    for (const e of [A, C]) assert.equal(lastItem(e).kind, 'stopped');
    const again = w.engine(1);
    await again.init();
    w.engines[1] = again;
    await agree(w, id, { holder: 'tobias' });
    await prompt(again, 'after [[write four.txt 4]]');
    await again.pass('ann', '');
    await agree(w, id, { holder: 'ann' });
    for (const i of [0, 1, 2]) assert.equal(fileIn(w, i, 'four.txt'), '4');
  } finally { await w.close(); }
});
