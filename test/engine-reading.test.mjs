// Reading an outside chat from the engine (src/outside-chat.mjs has the reading itself): whose AI does it,
// beside a turn, one at a time, and what ends it. Both AIs, with their stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ConflabError } from '../src/errors.mjs';
import { choose, code, dataText, last, prompt, setup, start, until } from './helpers/ais.mjs';

const ENTRY = { kind: 'decided', text: 'Use SQLite.', reason: 'It is one file.', clear: true };
const CHAT = 'PASTEDMARK Ada: SQLite?\nBen: Yes, it is one file.';
const posix = process.platform === 'win32' ? { skip: 'no Codex stand-in there' } : {};

for (const tool of ['claude', 'chatgpt']) {
  const open = async (t, options = {}) => {
    const w = await setup(t, ['Karl'], { ...options, env: { FAKE_OUTSIDE: JSON.stringify({ entries: [ENTRY] }), ...options.env } });
    const sessionId = await start(w);
    const [karl] = w.people;
    if (tool === 'chatgpt') await choose(karl.e, tool);
    const read = (text = CHAT) => karl.e.readOutside({ sessionId, text });
    // Readings that have the text by now.
    const reading = () => (tool === 'claude' ? karl.claude().filter((c) => c.argv.includes('--no-session-persistence')) : karl.codex('thread/start').filter((p) => p.isolatedDynamicTools));
    const hold = (name = 'outside') => {
      const file = path.join(w.world.base, name);
      karl.env.FAKE_OUTSIDE_GATE = file;
      return () => fs.writeFileSync(file, '');
    };
    return { w, sessionId, karl, A: karl.e, read, reading, hold };
  };
  const stopped = code('outside-stopped', /^Stopped\. Nothing was added\.$/);

  test(`${tool}: a text is read with the person's own AI and model, and is nowhere in what Conflab keeps or shows`, posix, async (t) => {
    const { w, karl, A, sessionId, read, reading } = await open(t);
    const model = tool === 'claude' ? 'haiku' : 'gpt-6.3-astra';
    await A.setModel(model);
    assert.deepEqual(await read(), { entries: [ENTRY] });
    assert.equal(reading().length, 1);
    assert.match(JSON.stringify(reading()[0]), new RegExp(model));
    if (tool === 'chatgpt') assert.equal(karl.login.asked.filter((a) => a === 'accessToken').length, 1);
    assert.doesNotMatch(JSON.stringify([A.view(), karl.views, A.local]) + await dataText(w.world.clones[0], sessionId), /PASTEDMARK/);
    await assert.rejects(read(' '), code('outside-empty'));
    await assert.rejects(A.readOutside({ sessionId: 'another', text: CHAT }), code('session-changed'));
    await assert.rejects(A.readOutside(), code('session-changed'));
  });

  test(`${tool}: a reading and a turn do not wait for each other`, posix, async (t) => {
    const { karl, A, read, reading, hold } = await open(t);
    const go = hold();
    const first = read();
    await until(() => reading().length === 1, 'the reading');
    await prompt(A, 'meanwhile [[write a.txt 1]]');
    assert.deepEqual([last(A).kind, last(A).error, last(A).files], ['reply', '', ['a.txt']]);
    go();
    assert.deepEqual((await first).entries, [ENTRY]);

    const finish = karl.gate(tool === 'claude' ? 'claude' : 'codex');
    await A.sendPrompt('long');
    assert.deepEqual((await read()).entries, [ENTRY]);
    assert.equal(A.view().session.running, true);
    finish();
    await A.idle();
    assert.equal(last(A).error, '');
  });

  test(`${tool}: one at a time; Stop ends it and only it, and the next can start at once`, posix, async (t) => {
    const { karl, A, sessionId, read, reading, hold } = await open(t);
    hold();
    const finish = karl.gate(tool === 'claude' ? 'claude' : 'codex');
    await A.sendPrompt('long');
    const first = assert.rejects(read(), stopped);
    await assert.rejects(read('another'), code('not-allowed', /already/));
    await until(() => reading().length === 1, 'the reading');
    await A.stopOutside({ sessionId: 'another' });
    assert.ok(A.reading, 'a page that shows another session does not end it');
    const { session } = await A.stopOutside({ sessionId });
    assert.equal(session.running, true, 'the turn goes on');
    await first;
    await A.stopOutside({ sessionId });      // nothing to stop
    delete karl.env.FAKE_OUTSIDE_GATE;
    assert.deepEqual((await read()).entries, [ENTRY]);
    finish();
    await A.idle();
    assert.equal(last(A).kind, 'reply');
  });

  test(`${tool}: another session and the end of Conflab end it`, posix, async (t) => {
    const { A, read, reading, hold } = await open(t);
    hold();
    const first = assert.rejects(read(), stopped);
    await until(() => reading().length === 1, 'the reading');
    await A.startSession('Another');
    await first;
    const sessionId = A.view().session.id;
    const second = assert.rejects(A.readOutside({ sessionId, text: CHAT }), stopped);
    await until(() => reading().length === 2, 'the second reading');
    A.close();
    await A.idle();
    assert.equal(A.reading, null, 'idle() waits for it');
    await second;
    await assert.rejects(A.readOutside({ sessionId, text: CHAT }), code('closed'));
  });

  test(`${tool}: not signed in: told before anything starts`, posix, async (t) => {
    const { karl, A, read, reading } = await open(t);
    if (tool === 'claude') {
      karl.env.FAKE_CLAUDE_AUTH = JSON.stringify({ loggedIn: false });
      A.signInOkAt = null;
    } else karl.login.status = karl.login.out;
    await assert.rejects(read(), code(tool === 'claude' ? 'claude-sign-in' : 'chatgpt-sign-in', /sign/i));
    assert.equal(reading().length, 0);
  });
}

test('chatgpt: signing out ends the reading first', posix, async (t) => {
  const w = await setup(t, ['Karl'], { env: { FAKE_OUTSIDE: '{"entries":[]}', FAKE_OUTSIDE_GATE: '/nowhere/gate' } });
  const [karl] = w.people;
  const sessionId = await start(w);
  await choose(karl.e, 'chatgpt');
  let over = false;
  const read = assert.rejects(karl.e.readOutside({ sessionId, text: CHAT }), code('outside-stopped')).then(() => { over = true; });
  await until(() => karl.codex('turn/start').length === 1, 'the reading');
  const { signOut } = karl.login.chatgpt;
  karl.login.chatgpt.signOut = async (o) => { assert.equal(karl.e.gpt.runs, 0, 'no Codex has the sign-in any more'); return signOut(o); };
  await karl.e.signOut();
  await read;
  assert.equal(over, true);
  assert.equal(karl.e.view().ai.chatgpt.signedIn, false);
});

test('chatgpt: a token OpenAI does not take twice makes the page ask for a sign-in; Git settings that keep prompts away do not matter here', posix, async (t) => {
  const w = await setup(t, ['Karl'], { env: { FAKE_OUTSIDE: '{"entries":[]}' } });
  const [karl] = w.people;
  const sessionId = await start(w);
  await choose(karl.e, 'chatgpt');
  karl.e.gpt.check = async () => { karl.e.gpt.settings = 'This project starts programs.'; };
  assert.deepEqual(await karl.e.readOutside({ sessionId, text: CHAT }), { entries: [] });
  karl.env.FAKE_CODEX_REJECT = 'at_FIRST-SECRET,at_SECOND-SECRET';
  await assert.rejects(karl.e.readOutside({ sessionId, text: CHAT }), code('not-signed-in'));
  assert.equal(karl.e.view().ai.chatgpt.trouble, 'sign-in');
});

test('claude: a check of the sign-in that a prompt\'s Stop ends does not end the reading that waits for it too', async (t) => {
  const w = await setup(t, ['Karl'], { env: { FAKE_OUTSIDE: '{"entries":[]}' } });
  const [karl] = w.people;
  const sessionId = await start(w);
  karl.env.FAKE_CLAUDE_AUTH_SLEEP = '300';
  karl.e.signInOkAt = null;
  const read = karl.e.readOutside({ sessionId, text: CHAT });
  await until(() => karl.e.signInAbort, 'the check');
  karl.e.signInAbort.abort(new ConflabError('stopped', 'Stopped. Your prompt was not sent.'));
  assert.deepEqual(await read, { entries: [] });
});
