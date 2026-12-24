// The Decisions list through turns: what an answer adds, and what the next prompt tells the AI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refresh } from '../src/store.mjs';
import { listOf } from '../src/decisions.mjs';
import { setup, startAll, prompt, items, lastItem, gate, cost, dataHook } from './helpers/engine.mjs';

const inForce = async (w, id) => listOf(await refresh(w.world.clones[1], id)).inForce;

test('an answer adds its entries in the same push, with its number, and they are in none of its text', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Adds');
    await prompt(A, 'first [[write a.txt 1]]');
    const plain = await cost(() => prompt(A, 'plain [[write b.txt 1]]'));
    const five = await cost(() => prompt(A, 'five [[write b.txt 2]] [[decide DECIDED: Use tabs | WHY: short\\nRULED OUT: two\\nDECIDED: three\\nDECIDED: four\\nDECIDED: five]]'));
    assert.deepEqual([five.git, five.network, five.claude], [plain.git, plain.network, plain.claude]);
    const seq = lastItem(A).seq;
    const list = await inForce(w, id);
    assert.deepEqual(list.map((e) => [e.id, e.text, e.by, e.tool, e.reply]), ['Use tabs', 'two', 'three', 'four', 'five'].map((t, i) => [i + 1, t, 'karl', 'claude', seq]));
    assert.deepEqual([list[0].reason, list[1].kind], ['short', 'ruled-out']);
    assert.ok(!/^(DECIDED|RULED OUT)/m.test(lastItem(A).text));
    await B.tick();
    assert.equal(lastItem(B).seq, seq);
    assert.equal(lastItem(B).summary, 'fake summary');
  } finally { await w.close(); }
});

test('a failed answer and a stopped one add nothing', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Nothing');
    await prompt(A, 'x [[decide DECIDED: no]] [[fail]]');
    assert.ok(lastItem(A).error);
    assert.match(lastItem(A).text, /^DECIDED: no$/m, 'what is not on the list stays in the text');
    const g = gate(w, 0);
    await A.sendPrompt('[[say DECIDED: no]] [[decide DECIDED: no]]');
    await A.stop();
    g.open();
    await A.idle();
    assert.equal(lastItem(A).kind, 'stopped');
    assert.deepEqual((await refresh(w.world.clones[1], id)).decisions, []);
  } finally { await w.close(); }
});

test('an answer whose push loses a race adds its entries once', async () => {
  const w = await setup();
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Once');
    const g = gate(w, 0);
    await A.sendPrompt('go [[decide DECIDED: one]]');
    hook.lose();
    g.open();
    await A.idle();
    assert.equal(hook.lost(), true);
    assert.deepEqual((await inForce(w, id)).map((e) => [e.text, e.reply]), [['one', lastItem(A).seq]]);
  } finally { await w.close(); }
});
