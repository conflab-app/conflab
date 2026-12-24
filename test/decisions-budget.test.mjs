// What the Decisions list may cost: a prompt whose answer has five entries costs what a prompt cost
// without the list. And what it is for: an early decision reaches the last AI word for word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LIMITS } from '../src/decisions.mjs';
import { cost } from './helpers/engine.mjs';
import { WITH_CHATGPT, choose, last, prompt, setup, start, textOf } from './helpers/ais.mjs';

const FIVE = '[[decide DECIDED: one | WHY: a\\nDECIDED: two\\nRULED OUT: three\\nDECIDED: four\\nDECIDED: five]]';
const MAX = { git: 7, network: 1 };     // of a prompt until the AI has it (engine-send.test.mjs)

for (const tool of ['claude', 'chatgpt']) {
  const here = tool === 'chatgpt' ? WITH_CHATGPT : {};
  const open = async (t, names) => {
    const w = await setup(t, names);
    const sessionId = await start(w);
    if (tool === 'chatgpt') for (const e of w.engines) await choose(e, tool);
    return { w, sessionId };
  };
  const given = (p) => (tool === 'claude' ? p.claude().at(-1).stdin : textOf(p.codex('turn/start').at(-1)));
  const starts = (p) => (tool === 'claude' ? p.claude().length : p.codex('initialize').length);

  test(`${tool}: a prompt whose answer has five entries: the same git processes and network commands as without, one start`, here, async (t) => {
    const { w } = await open(t, ['Karl']);
    const [karl] = w.people;
    await prompt(karl.e, 'warm up');
    const send = async (text) => {
      // It waits at a gate, so what is counted ends where the AI has the prompt.
      const go = karl.gate(tool === 'claude' ? 'claude' : 'codex');
      fs.rmSync(karl.env[`FAKE_${tool === 'claude' ? 'CLAUDE' : 'CODEX'}_GATE`], { force: true });
      const before = starts(karl);
      const sent = await cost(() => karl.e.sendPrompt(text));
      const saved = await cost(async () => { go(); await karl.e.idle(); });
      assert.equal(last(karl.e).error, '');
      return { sent: [sent.git, sent.network], saved: [saved.git, saved.network], starts: starts(karl) - before };
    };
    const plain = await send('plain [[write a.txt 1]]');
    const five = await send(`five [[write a.txt 2]] ${FIVE}`);
    assert.equal(karl.e.view().session.decisions.inForce.length, 5);
    assert.deepEqual(five, plain);
    assert.ok(five.sent[0] <= MAX.git, `${five.sent[0]} git processes`);
    assert.deepEqual([five.sent[1], five.starts], [MAX.network, 1]);
    // And the prompt after it, which has the list to look at.
    const after = await send('after [[write a.txt 3]]');
    assert.deepEqual(after, plain);
  });

  test(`${tool}: a long session: a decision from its first answer reaches the last AI word for word, though the conversation is cut`, here, async (t) => {
    const { w, sessionId } = await open(t, ['Karl', 'Tobias']);
    const [karl, tob] = w.people;
    const text = `Every date is written as 2026-12-10 ${'and never in another way '.repeat(6)}`.trim();
    const reason = `because ${'the reports are sorted by it '.repeat(6)}`.trim();
    assert.ok(text.length <= LIMITS.text && reason.length <= LIMITS.reason);
    await prompt(karl.e, `EARLY PROMPT [[decide DECIDED: ${text} | WHY: ${reason}]]`);
    const c = await cost(() => karl.e.addDecisions({ sessionId, entries: [{ kind: 'ruled-out', text: 'Times' }] }));
    assert.equal(c.network, 1, 'one push for a change by hand');
    for (let i = 0; i < 4; i++) await prompt(karl.e, `${i} ${'x'.repeat(30000)}`);
    await karl.e.pass('tobias');
    await tob.e.tick();
    await prompt(tob.e, 'now');
    const got = given(tob);
    assert.ok(got.includes(`> 1. Decided: ${text} | Why: ${reason} (Karl's ${tool === 'claude' ? 'Claude' : 'ChatGPT'})`));
    assert.ok(got.includes('> 2. Ruled out: Times (Karl)'));
    assert.ok(got.length < 80000, `${got.length} characters`);
    assert.notEqual(karl.e.view().session.passing.shortBefore, null);
  });
}
