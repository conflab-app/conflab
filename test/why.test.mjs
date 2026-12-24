// "Why this changed": the message and the answer behind a change, from the record only, never a guess.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup, startAll, prompt, lastItem, items, outsideCommit } from './helpers/engine.mjs';
import { whyWords } from '../public/render.js';

const picture = async (e) => { await e.requestOverview(); await e.idle(); return e.overviewData().commits; };

describe('the message behind a change', () => {
  test('two like messages change one file: each change has its own, also after many more messages, and for the other person', async () => {
    const w = await setup();
    try {
      const [K, T] = w.engines;
      const id = await startAll(w);
      await prompt(K, 'Change the notes [[write notes.txt one]]');
      const first = lastItem(K);
      await prompt(K, 'Change the notes [[write notes.txt two]]');
      const second = lastItem(K);
      await T.tick();
      for (const e of [K, T]) {
        const [a, b] = [await e.why(first.commit), await e.why(second.commit)];
        assert.deepEqual([a.linked, a.session, a.by, a.tool, a.reply.seq], [true, id, 'karl', 'claude', first.seq]);
        assert.match(a.prompt.text, /one\]\]$/);
        assert.match(b.prompt.text, /two\]\]$/);
        assert.ok(a.prompt.seq < first.seq && b.prompt.seq > first.seq);
      }
      // Out of the messages the page has loaded: the lookup is over the whole record.
      const log = K.snapshot.log;
      const at = log.at(-1).seq;
      K.snapshot = { ...K.snapshot, log: [...log, ...Array.from({ length: 400 }, (_, i) => ({ seq: at + 1 + i, kind: 'prompt', by: 'karl', at: log[0].at, text: 'more' }))] };
      assert.ok(!items(K).some((i) => i.seq === first.seq));
      assert.match((await K.why(first.commit)).prompt.text, /one\]\]$/);
    } finally { await w.close(); }
  });

  test('a change on the Project screen: a turn of another session, and one made outside Conflab', async () => {
    const w = await setup(['Karl']);
    try {
      const [K] = w.engines;
      const id = await startAll(w, 'First');
      await prompt(K, 'Write it [[write a.txt 1]]');
      const { commit } = lastItem(K);
      await outsideCommit(w, id, { 'web.txt': 'x' });
      await K.tick();
      w.now.advance(1000);
      await K.startSession('Second');
      w.now.advance(60000);
      const commits = Object.values(await picture(K));
      const turn = commits.find((c) => c.sha.startsWith(commit));
      assert.equal(K.view().session.id, 'second');
      const why = await K.why(turn.sha);
      assert.deepEqual([why.linked, why.session, why.by], [true, 'first', 'karl']);
      assert.match(why.prompt.text, /^Write it/);
      const outside = commits.find((c) => c.files.includes('web.txt'));
      assert.deepEqual(await K.why(outside.sha), { linked: false, outside: true });
    } finally { await w.close(); }
  });

  test('not certain, so not said: two answers with one change, a record that is missing, a message of somebody else', async () => {
    const w = await setup(['Karl']);
    try {
      const [K] = w.engines;
      await startAll(w);
      await prompt(K, 'Write it [[write a.txt 1]]');
      const reply = K.snapshot.log.at(-1);
      const { log } = K.snapshot;
      const withLog = (l) => { K.snapshot = { ...K.snapshot, log: l }; return K.why(reply.commit); };
      assert.deepEqual(await withLog([...log, { ...reply, seq: reply.seq + 1 }]), { linked: false, outside: false });
      const asked = log.find((e) => e.kind === 'prompt');
      for (const l of [log.filter((e) => e !== asked), log.map((e) => (e === asked ? { ...e, by: 'tobias' } : e)),
        log.map((e) => (e === asked ? { ...e, kind: 'stopped' } : e))]) {
        const why = await withLog(l);
        assert.deepEqual([why.linked, why.prompt, why.reply.seq], [true, null, reply.seq]);
      }
      K.snapshot = { ...K.snapshot, log };
      for (const bad of [undefined, '', '--output=x', '0000000', '0'.repeat(40)]) await assert.rejects(K.why(bad), { code: 'bad-input' });
    } finally { await w.close(); }
  });
});

describe('in words', () => {
  const why = { linked: true, session: 's', by: 'jo', tool: 'chatgpt', prompt: { seq: 4, text: 'Make it blue' }, reply: { seq: 6, text: 'It is blue now.' } };
  test('this session: who, what, the answer, and where to go', () => {
    assert.deepEqual(whyWords(why, { name: 'Jo', here: 's' }), {
      linked: true, meta: 'Jo · ChatGPT', asked: 'Jo asked ChatGPT', prompt: 'Make it blue', noPrompt: false, replied: 'ChatGPT replied: It is blue now.', from: '', open: 4,
    });
  });
  test('another session is named, and is not opened from here; without the message, the answer is opened', () => {
    const other = whyWords(why, { name: 'You', here: 'x', from: 'Colours' });
    assert.deepEqual([other.open, other.from], [null, 'In the session “Colours”.']);
    const without = whyWords({ ...why, prompt: null, reply: { seq: 6, text: '' } }, { name: 'Jo', here: 's' });
    assert.deepEqual([without.prompt, without.replied, without.open], ['The message is not on this computer.', '', 6]);
  });
  test('no linked conversation', () => {
    assert.equal(whyWords({ linked: false, outside: true }).text, 'No linked conversation. Conflab has no message on record for this change.');
    assert.match(whyWords({ linked: false, outside: false }).text, /^No linked conversation\. Conflab cannot tell/);
  });
});
