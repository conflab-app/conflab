// What an AI is told of the Decisions list and of how the last answers were reached: once, and again
// only when it changed. Both AIs, with their stand-ins.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { update } from '../src/store.mjs';
import { cleanChange, fold, listForAi } from '../src/decisions.mjs';
import { composeStdin, renderLog, sharedLog } from '../src/memory.mjs';
import { WITH_CHATGPT, choose, last, prompt, setup, start, textOf } from './helpers/ais.mjs';

const AT = '2026-12-10T10:00:00.000Z';
const ME = { id: 'karl', name: 'Karl' };
const tobias = { id: 'tobias', name: 'Tobias' };
const change = (over) => cleanChange({ do: 'add', kind: 'decided', by: 'tobias', at: AT, ...over });
const LIST = 'What was decided and what was ruled out in this session so far.';
const AGAIN = 'The list of decisions has changed.';
const NOW = 'The list of decisions as it is now, all of it, in place of any you had.';
const LOG = 'This is the shared conversation so far in this Conflab session:';
const HOW = 'How the last answers were reached';

// ---- the text ------------------------------------------------------------------------------------

const snap = (over = {}) => ({
  session: { id: 'demo' }, state: { stint: 3, holder: 'karl' }, people: [ME, tobias],
  log: [{ seq: 1, kind: 'prompt', by: 'karl', text: 'hi' }, { seq: 2, kind: 'reply', by: 'karl', text: 'hello', trail: [{ k: 'note', text: 'looked around' }] }],
  decisions: [{ seq: 1, ...change({ text: 'Use tabs' }) }], ...over,
});
const resumed = (told) => ({ sessions: { demo: { lastSeenSeq: 0, claude: { stint: 3, sessionId: 'abc', ...(told ? { told } : {}) } } } });

test('a new conversation gets the list, the conversation, how it got there and the prompt, in that order', () => {
  const s = snap();
  const { resumeId, ...given } = sharedLog.prepare({ snapshot: s, me: ME, local: {} });
  assert.equal(resumeId, null);
  const text = composeStdin({ ...given, me: ME, text: 'go on' });
  const at = [LIST, '> 1. Decided: Use tabs (Tobias)', LOG, renderLog(s), HOW, '> Note: looked around', '\n\n---\n\nNew prompt from Karl:\ngo on'].map((part) => text.indexOf(part));
  assert.ok(at.every((n, i) => n > (at[i - 1] ?? -1)), at.join());
  assert.ok(text.startsWith(LIST) && text.endsWith('go on'));
  // Nothing was said yet: only the list.
  const first = sharedLog.prepare({ snapshot: snap({ log: [] }), me: ME, local: {} });
  assert.equal(composeStdin({ ...first, me: ME, text: 'go' }), `${listForAi(fold(s.decisions), { people: s.people })}\n\n---\n\nNew prompt from Karl:\ngo`);
});

test('a conversation that goes on gets the list only when it changed since it was told', () => {
  const given = (local, s = snap()) => sharedLog.prepare({ snapshot: s, me: ME, local });
  assert.deepEqual(given(resumed(1)), { resumeId: 'abc', preamble: '' });
  assert.ok(given(resumed(0)).list.startsWith(NOW), 'one that does not say what it knows is told all of it');
  assert.deepEqual(given(resumed(0), snap({ decisions: [] })), { resumeId: 'abc', preamble: '' });
  const gone = snap({ decisions: [...snap().decisions, { seq: 2, ...change({ do: 'remove', entry: 1 }) }] });
  assert.equal(given(resumed(1), gone).list, 'The list of decisions has changed: there is nothing on it now.');
  assert.equal(given(resumed(0), gone).list, 'The list of decisions as it is now: there is nothing on it.');
  const gpt = { sessions: { demo: { chatgpt: { stint: 3, sessionId: 'g', told: 1 } } } };
  assert.deepEqual(sharedLog.prepare({ snapshot: snap(), me: ME, local: gpt, tool: 'chatgpt' }), { resumeId: 'g', preamble: '' });
});

test('record: what the conversation knows of the list is kept with it, for both AIs', () => {
  const local = { sessions: {} };
  sharedLog.record({ local, sessionId: 'demo', stint: 3, claudeSessionId: 'c', told: 4 });
  assert.deepEqual(local.sessions.demo.claude, { stint: 3, sessionId: 'c', told: 4 });
  sharedLog.record({ local, sessionId: 'demo', stint: 3, claudeSessionId: 'g', tool: 'chatgpt', told: 5, own: [4, 5] });
  assert.deepEqual(local.sessions.demo.chatgpt, { stint: 3, sessionId: 'g', told: 5, own: [4, 5] });
  sharedLog.record({ local, sessionId: 'demo', stint: 3, claudeSessionId: 'c', told: 0, left: 'Not added: x' });
  assert.deepEqual(local.sessions.demo.claude, { stint: 3, sessionId: 'c', left: 'Not added: x' });
});

test('a conversation learns the numbers of its own new entries, in one line and not the whole list', () => {
  const decisions = [1, 2, 3].map((seq) => ({ seq, ...change({ text: `entry ${seq}` }) }));
  const given = (own, told = 3) => {
    const local = resumed(told);
    local.sessions.demo.claude.own = own;
    return sharedLog.prepare({ snapshot: snap({ decisions }), me: ME, local });
  };
  assert.equal(given([3]).list, 'Your last entries on the list of decisions: 3 "entry 3".');
  assert.equal(given([2, 3]).list, 'Your last entries on the list of decisions: 2 "entry 2", 3 "entry 3".');
  const local = resumed(3);
  Object.assign(local.sessions.demo.claude, { own: [3], left: 'Not added: x' });
  assert.equal(sharedLog.prepare({ snapshot: snap({ decisions }), me: ME, local }).list, 'Your last entries on the list of decisions: 3 "entry 3".\nNot added: x');
  local.sessions.demo.claude.told = 2;
  const { list } = sharedLog.prepare({ snapshot: snap({ decisions }), me: ME, local });
  assert.ok(list.startsWith(AGAIN) && list.endsWith('\n\nNot added: x'), list);
  assert.match(given([2], 2).list, /^The list of decisions has changed\./, 'the whole list has them too');
  const all = sharedLog.prepare({ snapshot: snap({ decisions, state: { stint: 4 } }), me: ME, local: resumed(3) });
  assert.ok(all.list.startsWith(LIST));
});

// ---- through turns -------------------------------------------------------------------------------

// Side by side: each has a world of its own, and they mostly wait for git.
describe('through turns', { concurrency: 4 }, () => {
  for (const tool of ['claude', 'chatgpt']) {
    const here = tool === 'chatgpt' ? WITH_CHATGPT : {};
    const open = async (t, options) => {
      const w = await setup(t, ['Karl', 'Tobias'], options);
      const id = await start(w);
      const [karl, tob] = w.people;
      if (tool === 'chatgpt') for (const e of w.engines) await choose(e, tool);
      const given = (p = karl) => (tool === 'claude' ? p.claude().at(-1).stdin : textOf(p.codex('turn/start').at(-1)));
      const started = () => (tool === 'claude' ? karl.claude().length : karl.codex('initialize').length);
      const put = (...decisions) => update(tob.root, id, () => ({ ok: true, decisions }), { author: tobias });
      return { w, id, karl, tob, given, started, put };
    };

    test(`${tool}: told once, again after a change by someone else, and not of the entries it wrote itself`, here, async (t) => {
      const { karl, given, put } = await open(t);
      await prompt(karl.e, 'one');
      assert.equal(given(), 'one');
      await put(change({ text: 'Use tabs' }));
      await karl.e.tick();
      await prompt(karl.e, 'two');
      assert.ok(given().startsWith(NOW), given());
      assert.ok(given().endsWith('> 1. Decided: Use tabs (Tobias)\n\n---\n\nNew prompt from Karl:\ntwo'));
      await prompt(karl.e, 'three [[decide RULED OUT: spaces]]');
      assert.ok(given().startsWith('three'));
      await prompt(karl.e, 'four [[decide DECIDED (REPLACES 2): tabs only\\nDECIDED: more]]');
      assert.ok(given().startsWith('Your last entries on the list of decisions: 2 "spaces".\n\n---\n\nNew prompt from Karl:\nfour'), 'it wrote that entry itself');
      assert.deepEqual(karl.e.view().session.decisions.replaced.map((e) => [e.id, e.replacedBy]), [[2, 3]]);
      await prompt(karl.e, 'and');
      assert.ok(given().startsWith('Your last entries on the list of decisions: 3 "tabs only", 4 "more".'), given());
      await prompt(karl.e, 'on');
      assert.equal(given(), 'on', 'said once');
      // One of its own that others see in other words than it wrote is told.
      await prompt(karl.e, 'five [[decide DECIDED: keep sk-abc123def456ghi789jkl012mno]]');
      await prompt(karl.e, 'six');
      assert.ok(given().startsWith(AGAIN) && given().includes('Decided: keep <secret>'));
      await prompt(karl.e, 'seven');
      assert.equal(given(), 'seven');
      // Nor when someone changed the list while it worked.
      const go = karl.gate(tool === 'claude' ? tool : 'codex');
      await karl.e.sendPrompt('eight [[decide DECIDED: mine]]');
      await put(change({ do: 'remove', entry: 1 }));
      go();
      await karl.e.idle();
      await prompt(karl.e, 'nine');
      assert.ok(given().startsWith(AGAIN) && given().includes('mine') && !given().includes('Use tabs'));
    });

    test(`${tool}: what was not added is said, with the reason; it stays in the answer`, here, async (t) => {
      const { karl, given } = await open(t);
      const text = () => last(karl.e).text.split('\n').slice(1).join('\n');
      const PLACE = '(not directly above the last SUMMARY line)';
      await prompt(karl.e, `seven [[decide ${[1, 2, 3, 4, 5, 6, 7].map((n) => `- DECIDED: point ${n}`).join('\\n\\n')}]]`);
      assert.equal(text().trim(), '- DECIDED: point 1\n\n- DECIDED: point 2');
      await prompt(karl.e, 'note [[say DECIDED: never store passwords]] [[decide DECIDED three\\n**DECIDED:** last one]]');
      assert.ok(given().startsWith('Your last entries on the list of decisions: 1 "point 3", 2 "point 4", 3 "point 5", 4 "point 6", 5 "point 7".\n'
        + 'Not added to the list of decisions: "point 1", "point 2" (more than five in one answer).\n\n---\n'), given());
      assert.equal(text(), 'DECIDED three');
      assert.equal(last(karl.e).trail[0].text, 'DECIDED: never store passwords');
      await prompt(karl.e, 'bad [[decide DECIDED: no]] [[fail]]');
      assert.ok(given().startsWith('Your last entries on the list of decisions: 6 "last one".\n'
        + `Not added to the list of decisions: "never store passwords" ${PLACE}; "DECIDED three" (not in the form).\n\n---\n`), given());
      await prompt(karl.e, 'after');
      assert.ok(given().startsWith(NOW), given());
      if (tool === 'claude') assert.ok(given().includes('\n\nNot added to the list of decisions: "no" (the answer failed).\n\n---\n'), given());
      await prompt(karl.e, 'then');
      assert.equal(given(), 'then');
    });

    test(`${tool}: an entry that waits as the list is full is said, and the list is not told again`, here, async (t) => {
      const { karl, given, put } = await open(t);
      await put(...Array.from({ length: 40 }, (_, i) => change({ text: `entry ${i + 1}` })));
      await prompt(karl.e, 'one [[decide DECIDED (REPLACES 3): new three\\nDECIDED: too much]]');
      assert.deepEqual(karl.e.view().session.decisions.waiting.map((e) => e.text), ['too much']);
      assert.ok(!last(karl.e).text.includes('too much'));
      await prompt(karl.e, 'two');
      assert.ok(given().startsWith('Your last entries on the list of decisions: 41 "new three".\nNot added to the list of decisions: "too much" (the list is full).\n\n---\n'), given());
    });

    test(`${tool}: after the AI shortened its own conversation it is told the whole list again, once`, here, async (t) => {
      const { karl, given, put } = await open(t);
      await put(change({ text: 'Use tabs' }));
      await karl.e.tick();
      await prompt(karl.e, 'one');
      await prompt(karl.e, 'two [[compact]] [[decide DECIDED: mine]]');
      assert.ok(given().startsWith('two'));
      await prompt(karl.e, 'three');
      assert.ok(given().startsWith(NOW) && given().includes('Use tabs') && given().includes('> 2. Decided: mine'), given());
      await prompt(karl.e, 'four');
      assert.equal(given(), 'four');
      // Also when the last entry is gone by then, after either.
      for (const [entry, broke] of [[1, '[[compact]]'], [2, tool === 'claude' ? '[[fail]]' : '[[fail broke]]']]) {
        await prompt(karl.e, `five ${broke}`);
        await put(change({ do: 'remove', entry }));
        await karl.e.tick();
        await prompt(karl.e, 'six');
        if (entry === 1) assert.ok(given().startsWith(NOW) && !given().includes('Use tabs'), given());
        else assert.ok(given().startsWith('The list of decisions as it is now: there is nothing on it.\n\n---\n'), given());
      }
    });

    test(`${tool}: a list that changes while a prompt is sent starts no second AI, and the prompt goes with the new list`, here, async (t) => {
      const { karl, given, started, put } = await open(t);
      await prompt(karl.e, 'one');
      const before = started();
      await put(change({ text: 'Use tabs' }));
      await prompt(karl.e, 'two');           // on a copy from before the change
      assert.equal(started() - before, 1);
      assert.ok(given().startsWith(NOW) && given().includes('Use tabs'));
      assert.equal(last(karl.e).kind, 'reply');
    });

    test(`${tool}: a resume that is refused gets all that a new conversation gets`, here, async (t) => {
      const { karl, given, put } = await open(t);
      await put(change({ text: 'Use tabs' }));
      await prompt(karl.e, 'one [[run ls]]');
      if (tool === 'claude') karl.env.FAKE_CLAUDE_REFUSE_RESUME = '1'; else karl.env.FAKE_CODEX_NO_RESUME = '1';
      await prompt(karl.e, 'two');
      assert.ok(given().startsWith(LIST) && given().includes('Use tabs') && given().includes(LOG) && given().endsWith('two'), given());
      if (tool === 'chatgpt') assert.ok(given().includes(HOW), given());
    });

    test(`${tool}: who gets control has an AI that knows the list and how the last answers were reached; after a failed answer it is told again`, here, async (t) => {
      const { karl, tob, given, put } = await open(t);
      await put(change({ text: 'Use tabs' }));
      await karl.e.tick();
      await prompt(karl.e, 'one [[write a.txt 1]] [[decide DECIDED: two]]');
      await karl.e.pass('tobias');
      await tob.e.tick();
      await prompt(tob.e, 'mine');
      const text = given(tob);
      assert.ok(text.startsWith(LIST) && text.includes('> 1. Decided: Use tabs (Tobias)'), text);
      assert.ok(text.includes(`> 2. Decided: two (Karl's ${tool === 'claude' ? 'Claude' : 'ChatGPT'})`), text);
      assert.match(text, /^> Step: .*a\.txt/m);
      assert.ok(text.indexOf(LOG) < text.indexOf(HOW));
      await prompt(tob.e, 'again [[fail]]');
      assert.ok(given(tob).startsWith('again'));
      await prompt(tob.e, 'more');
      assert.ok(given(tob).startsWith(NOW), given(tob));
    });
  }
});
