// Turns that run on ChatGPT: the engine with the stand-in for Codex (ais-mixed.test.mjs has the rest).
// No sign-in is real, nothing here opens a browser or talks to a server.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { claudeStats } from '../src/claude.mjs';
import { ConflabError } from '../src/errors.mjs';
import { loadLocal, saveLocal } from '../src/local.mjs';
import { refresh } from '../src/store.mjs';
import { WITH_CHATGPT, until, setup, start, choose, prompt, items, last, code, textOf, dataText } from './helpers/ais.mjs';

// What the log says, for everyone: my own page can say more about my own reply.
const shared = (e) => e.snapshot.log.at(-1).error;

describe('a turn of ChatGPT', WITH_CHATGPT, () => {
  test('stop, from the page and before it began; the log says that ChatGPT was stopped', { timeout: 120000 }, async (t) => {
    const w = await setup(t);
    const [karl] = w.people;
    const [A, B] = w.engines;
    const id = await start(w);
    await choose(A, 'chatgpt');
    karl.gate('codex');
    await A.sendPrompt('[[write a.txt x]]');
    await until(() => karl.codex('turn/start').length === 1, 'the turn');
    assert.equal(A.view().session.live.tool, 'chatgpt');
    assert.equal((await A.publishLive()), false, 'nothing has changed yet');
    await A.stop();
    await A.idle();
    assert.deepEqual([last(A).kind, last(A).tool, 'error' in last(A)], ['stopped', 'chatgpt', false]);
    assert.equal(fs.existsSync(path.join(karl.root, 'a.txt')), false);
    assert.equal((await loadLocal(karl.root)).sessions[id].chatgpt, undefined);
    await B.tick();
    assert.equal(last(B).tool, 'chatgpt');
    // The next one starts from the shared log.
    delete karl.env.FAKE_CODEX_GATE;
    await prompt(A, 'go on');
    assert.match(textOf(karl.codex('turn/start').at(-1)), /^Karl stopped ChatGPT\.$/m);
    assert.equal(last(A).kind, 'reply');
  });

  test('pictures are given as pictures, by their path, and only their mark is shared', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    const id = await start(w);
    await choose(A, 'chatgpt');
    const name = await A.saveImage('image/png', Buffer.from('not really a picture').toString('base64'));
    await prompt(A, `look at [image: ${name}]`);
    const { input } = karl.codex('turn/start')[0];
    assert.deepEqual([input.length, input[1].type, path.basename(input[1].path)], [2, 'localImage', name]);
    assert.equal(fs.readFileSync(input[1].path, 'utf8'), 'not really a picture');
    assert.doesNotMatch(input[0].text, /Read tool/);
    assert.equal((await dataText(karl.root, id)).includes(path.dirname(input[1].path)), false);
  });

  test('a crash at the start, and one in the turn: an error in the log, what was changed is saved, the next prompt works', { timeout: 120000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    for (const when of ['start', 'turn']) {
      karl.env.FAKE_CODEX_DIE = when;
      await prompt(A, `now ${when}`);
      assert.deepEqual([last(A).kind, last(A).tool, last(A).error], ['reply', 'chatgpt', `ChatGPT stopped with an error. Details: boom ${when === 'start' ? 'at the start' : 'in the turn'}`]);
      assert.equal(shared(A), 'ChatGPT could not run on this computer.');
    }
    delete karl.env.FAKE_CODEX_DIE;
    await prompt(A, 'again [[write a.txt x]]');
    assert.deepEqual([last(A).error, last(A).files], ['', ['a.txt']]);
    assert.equal(A.view().ai.problem, null);
    // Only the held start is given up on for Claude (Engine.holding): a Codex that fails says nothing about it.
    assert.equal(A.holding, true);
  });

  test('why a turn failed: a neutral sentence for the others, the full one for the person, also after a restart', { timeout: 120000 }, async (t) => {
    const w = await setup(t);
    const [karl] = w.people;
    const [A, B] = w.engines;
    const id = await start(w);
    await choose(A, 'chatgpt');
    const NOT_RUN = 'ChatGPT could not run on this computer.';
    const offline = new ConflabError('chatgpt-offline', 'Conflab could not reach OpenAI. Check your internet connection and try again.');
    const seen = [];
    for (const [text, said, own, tokenError = null] of [
      ['[[limit usageLimitExceeded]]', 'ChatGPT reached a usage limit on this computer.', /the limit of your plan\. Try again later\.$/],
      ['[[status 403]]', NOT_RUN, /^OpenAI does not let Conflab use the plan of this ChatGPT account\./],
      ['[[write a.txt x]] [[status 401]]', 'ChatGPT stopped before it was done.', /^The ChatGPT sign-in ran out during this turn\./],
      ['[[fail Your Plus plan of one@example.com]]', NOT_RUN, /^ChatGPT stopped with an error\. Details: Your Plus plan/],
      ['hello', 'OpenAI could not be reached, so ChatGPT stopped.', /^Conflab could not reach OpenAI\./, offline],
    ]) {
      karl.login.tokenError = tokenError;
      await prompt(A, text);
      await B.tick();
      assert.equal(last(B).error, said, text);
      assert.match(last(A).error, own, text);
      seen.push([last(A).seq, last(A).error]);
    }
    const replies = (await refresh(w.people[1].root, id)).log.filter((e) => e.kind === 'reply');
    assert.doesNotMatch(JSON.stringify(replies), /plan|sign-in|account|example\.com|limitExceeded/i);
    A.close();
    const again = karl.open();
    await again.init();
    for (const [seq, own] of seen) assert.equal(items(again).find((i) => i.seq === seq)?.error, own);
  });

  test('a prompt for ChatGPT never waits for Claude\'s sign-in check, and one in progress ends when ChatGPT is chosen', { timeout: 60000 }, async (t) => {
    let ahead = 0;
    const w = await setup(t, ['Karl'], { engine: { monotonic: () => performance.now() + ahead } });
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    ahead += 20000;
    w.advance(20000);
    karl.env.FAKE_CLAUDE_AUTH_SLEEP = '60000';
    A.focused();
    await new Promise((r) => { setTimeout(r, 300); });
    assert.ok(A.signInTask, 'the check goes on');
    await choose(A, 'chatgpt');
    await until(() => A.signInTask === null, 'its end', 3000);
    const before = claudeStats().started;
    A.focused();
    await prompt(A, 'one');
    assert.deepEqual([last(A).error, claudeStats().started], ['', before]);
    // It is still owed to a prompt for Claude.
    delete karl.env.FAKE_CLAUDE_AUTH_SLEEP;
    await A.setTool('claude');
    assert.deepEqual([claudeStats().started, A.view().ai.claude.ready], [before + 1, true]);
  });

  test('a conversation Codex no longer has is begun anew from the shared log', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    await prompt(A, 'one');
    karl.env.FAKE_CODEX_NO_RESUME = '1';
    await prompt(A, 'two');
    assert.equal(last(A).error, '');
    assert.match(textOf(karl.codex('turn/start').at(-1)), /^ChatGPT \(on Karl's turn\) replied:$/m);
  });

  test('a token OpenAI turns away is renewed once and the prompt repeated; twice is an error that asks for a sign-in', { timeout: 120000 }, async (t) => {
    const w = await setup(t, ['Karl'], { env: { FAKE_CODEX_REJECT: 'at_FIRST-SECRET' } });
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    await prompt(A, 'one [[write a.txt x]]');
    assert.deepEqual([last(A).error, last(A).files], ['', ['a.txt']]);
    assert.deepEqual(karl.login.asked.filter((a) => a !== 'status'), ['accessToken', ['accessToken', 'at_FIRST-SECRET']]);

    karl.env.FAKE_CODEX_REJECT = 'at_FIRST-SECRET,at_SECOND-SECRET';
    await prompt(A, 'two');
    assert.equal(shared(A), 'ChatGPT could not run on this computer.', 'how someone signs in is not for the others');
    assert.equal(karl.login.asked.filter((a) => a[0] === 'accessToken').length, 2);
    const { ai } = A.view();
    assert.match(ai.problem, /Sign in with ChatGPT again/);
    assert.deepEqual([ai.chatgpt.ready, ai.chatgpt.trouble], [false, 'sign-in']);
    // It keeps no prompt from being tried again.
    delete karl.env.FAKE_CODEX_REJECT;
    await prompt(A, 'three');
    assert.deepEqual([last(A).error, A.view().ai.problem, A.view().ai.chatgpt.ready], ['', null, true]);
  });

  test('a conversation that goes on: the prompt repeated with a renewed token is there once', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    await prompt(A, 'one');
    karl.env.FAKE_CODEX_REJECT = 'at_FIRST-SECRET';
    await prompt(A, 'two');
    assert.equal(last(A).error, '');
    // The turn OpenAI turned away has left its prompt in that conversation, so it is not gone on with.
    const [, refused, repeated] = karl.codex('turn/start');
    assert.equal(textOf(refused), 'two');
    assert.notEqual(repeated.threadId, refused.threadId);
    assert.match(textOf(repeated), /^ChatGPT \(on Karl's turn\) replied:$/m);
    assert.equal(textOf(repeated).split('two').length, 2, 'once');
    await prompt(A, 'three');
    assert.equal(karl.codex('thread/resume').at(-1).threadId, repeated.threadId, 'the new conversation is the one that goes on');
  });

  test('a sign-in in another window ends "Sign in again" here: told by the app, or found when the page is in view again', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl'], { env: { FAKE_CODEX_REJECT: 'at_FIRST-SECRET,at_SECOND-SECRET' } });
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    const refused = () => A.view().ai.chatgpt.trouble;
    await prompt(A, 'one');
    assert.equal(refused(), 'sign-in');
    for (const tell of karl.login.listeners) tell(karl.login.status);
    assert.deepEqual([refused(), A.view().ai.problem], [null, null]);

    await prompt(A, 'two');
    A.focused();
    await A.idle();
    assert.equal(refused(), 'sign-in', 'still the same sign-in');
    // The same account again: nothing the app shows has changed, so it does not tell.
    karl.login.token = 'at_THIRD-SECRET';
    A.focused();
    await until(() => refused() === null, 'the new sign-in');
    assert.equal(A.view().ai.problem, null);
  });

  test('an account whose plan may not be used: said on this page only, until another try', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    await prompt(A, '[[status 403]]');
    assert.equal(shared(A), 'ChatGPT could not run on this computer.');
    const { problem, chatgpt } = A.view().ai;
    assert.match(problem, /the plan of this ChatGPT account/);
    assert.deepEqual([chatgpt.ready, chatgpt.trouble], [false, 'plan']);
    await prompt(A, 'two');
    assert.deepEqual([last(A).error, A.view().ai.problem], ['', null]);
  });

  test('the sign-in runs out during the turn: the work is kept, and the next prompt renews it', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    await prompt(A, '[[write a.txt x]] [[status 401]]');
    assert.deepEqual([last(A).files, karl.codex('turn/start').length], [['a.txt'], 1], 'not repeated');
    assert.equal(last(A).error, 'The ChatGPT sign-in ran out during this turn. The work so far is saved. Send the next prompt to go on.');
    const { problem, chatgpt } = A.view().ai;
    assert.deepEqual([problem, chatgpt.ready, chatgpt.trouble], [null, true, null], 'nothing to sign in for');
    karl.env.FAKE_CODEX_REJECT = 'at_FIRST-SECRET';
    await prompt(A, 'two');
    assert.deepEqual([last(A).error, karl.codex('turn/start').length], ['', 2], 'asked for a new token at once');
    assert.deepEqual(karl.login.asked.filter((a) => a !== 'status'), ['accessToken', ['accessToken', 'at_FIRST-SECRET']]);
  });

  test('the sign-in ends while the prompt is shared: its own words on this page only, and it asks for it', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    const text = 'Your ChatGPT sign-in has ended. Sign in with ChatGPT again.';
    karl.login.tokenError = new ConflabError('chatgpt-sign-in-again', text);
    await prompt(A, 'one');
    assert.deepEqual([last(A).error, shared(A)], [text, 'ChatGPT could not run on this computer.']);
    karl.login.status = { ...karl.login.status, signedIn: false, needsSignIn: true };
    await A.gpt.read();
    assert.equal(A.view().ai.problem, text);
    await assert.rejects(A.sendPrompt('two'), code('chatgpt-sign-in', /has ended/));
    assert.equal(last(A).kind, 'reply', 'nothing was shared');
  });

  test('cut short by a restart: ended under the AI it ran on, whatever is chosen by then', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    const id = await start(w);
    await choose(A, 'chatgpt');
    karl.gate('codex');
    await A.sendPrompt('one');
    await until(() => karl.codex('turn/start').length === 1, 'the turn');
    // The computer went off: the prompt is there, its run is gone.
    A.run.stopRequested = true;
    const saved = A.finishRun;
    A.finishRun = async () => {};
    A.close();
    await A.idle();
    A.finishRun = saved;
    const local = await loadLocal(karl.root);
    await saveLocal(karl.root, { ...local, tool: 'claude' });
    const again = karl.open();
    await again.init();
    await again.tick();
    assert.deepEqual([last(again).kind, last(again).tool, again.view().session.id], ['stopped', 'chatgpt', id]);
  });
});
