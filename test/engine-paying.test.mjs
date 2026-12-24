// The engine: how Claude is paid for, its sign-in checks, and what a reply cost.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from '../src/git.mjs';
import { refresh, update } from '../src/store.mjs';
import { loadLocal } from '../src/local.mjs';
import { Engine } from '../src/engine.mjs';
import { liveRef, read as readLiveRef } from '../src/live.mjs';
import {
  NOT_RUN_HERE, monotonicClock, cost, setup, calls, runs, argAfter, dataText, has, until, gate, items,
  lastItem, prompt, startAll,
} from './helpers/engine.mjs';

const LIMIT_HERE = 'Claude reached a usage limit on this computer.';

const ON_API = 'Claude Code is signed in to an API account, which Anthropic charges for every prompt. To use it, choose My API account.';
const ON_SUBSCRIPTION = 'Claude Code is signed in with a Claude subscription. To use it, choose My Claude subscription.';
const CANNOT_TELL = 'Conflab cannot tell how Claude Code is paid for. Choose My API account if it is signed in to one.';
const API_AUTH = '{"authMethod":"api_key","apiKeySource":"/login managed key"}';
const KEY_IN_SETTINGS = 'Claude Code has an API key in its own settings (ANTHROPIC_API_KEY). Code in the project could read it there, so Conflab does not use it. '
  + 'Remove it from those settings. To pay with your API account, sign in to Claude Code with it.';

describe('how Claude is paid for', () => {
  // [the choice, what `claude auth status` says, the environment, the problem, its code]
  for (const [pay, auth, env, problem, mismatch] of [
    ['subscription', '{"authMethod":"claude.ai"}', {}, null, null],
    ['subscription', '{"authMethod":"oauth_token"}', { CLAUDE_CODE_OAUTH_TOKEN: 'x' }, null, null],
    ['subscription', API_AUTH, {}, ON_API, 'claude-on-api'],
    ['subscription', '{"authMethod":"claude.ai","apiKeySource":"apiKeyHelper"}', {}, ON_API, 'claude-on-api'],
    ['subscription', '{"authMethod":"oauth_token"}', {}, CANNOT_TELL, 'claude-unknown'],
    ['subscription', '{"authMethod":"oauth_token"}', { CLAUDE_CODE_OAUTH_TOKEN: ' ' }, CANNOT_TELL, 'claude-unknown'],
    ['subscription', '{"authMethod":"api_key","apiKeySource":"ANTHROPIC_API_KEY"}', {}, KEY_IN_SETTINGS, null],
    ['subscription', '{"authMethod":"third_party"}', {}, /another provider/, null],
    ['api', API_AUTH, {}, null, null],
    ['api', '{"authMethod":"api_key_helper","apiKeySource":"apiKeyHelper"}', {}, null, null],
    ['api', '{"authMethod":"api_key","apiKeySource":"ANTHROPIC_API_KEY"}', {}, KEY_IN_SETTINGS, null],
    ['api', '{"authMethod":"oauth_token"}', {}, null, null],
    ['api', '{"authMethod":"something new"}', {}, null, null],
    ['api', '{"authMethod":"claude.ai"}', {}, ON_SUBSCRIPTION, 'claude-on-subscription'],
    ['api', '{"authMethod":"third_party"}', {}, /another provider/, null],
    ['api', 'not json', {}, /could not check/, null],
  ]) {
    test(`${pay} chosen, ${auth}${env.CLAUDE_CODE_OAUTH_TOKEN ? ' with its token' : ''}: ${mismatch ?? (problem ? 'a problem' : 'runs')}`, async () => {
      const w = await setup(['Robin'], { env: { CLAUDE_CODE_OAUTH_TOKEN: '', ...env } });
      try {
        const [A] = w.engines;
        await startAll(w, 'Pay');
        w.envs[0].FAKE_CLAUDE_AUTH = auth;
        await A.setClaudePay(pay);
        const before = items(A).length;
        for (let i = 0; i < 2; i++) {
          const v = A.view();
          assert.equal(v.claudePay, pay);
          assert.equal(v.claudeMismatch, mismatch);
          if (problem instanceof RegExp) assert.match(v.claudeProblem, problem);
          else assert.equal(v.claudeProblem, problem);
          if (problem) await assert.rejects(A.sendPrompt('hello'), { code: 'claude-sign-in' });
        }
        if (problem) {
          assert.equal(runs(w.logs[0]).length, 0);
          assert.equal(items(A).length, before);
        } else {
          await prompt(A, 'hello');
          assert.equal(lastItem(A).error, '');
        }
      } finally { await w.close(); }
    });
  }

  for (const [pay, said] of [
    ['api', 'Conflab does not use the API key in ANTHROPIC_API_KEY. Sign in to Claude Code with your API account.'],
    ['subscription', 'Conflab does not use the API key in ANTHROPIC_API_KEY. Sign in to Claude Code with your Claude subscription, or choose My API account and sign in with that.'],
  ]) {
    test(`${pay} chosen, and only a key in the environment: told that it is not used, and what to do`, async () => {
      const w = await setup(['Robin'], { env: { ANTHROPIC_API_KEY: 'not-a-real-key-0451', FAKE_CLAUDE_AUTH: '{"authMethod":"none"}', FAKE_CLAUDE_AUTH_EXIT: '1' } });
      try {
        const [A] = w.engines;
        await startAll(w, 'Only a key');
        await A.setClaudePay(pay);
        assert.deepEqual([A.view().claudeProblem, A.view().claudeMismatch], [said, null]);
        await assert.rejects(A.sendPrompt('hello'), { code: 'claude-sign-in', message: said });
        assert.ok(calls(w.logs[0]).length && calls(w.logs[0]).every((c) => !c.keyVars.length), 'Claude Code never had it');
        // A blank one is no key.
        w.envs[0].ANTHROPIC_API_KEY = ' ';
        assert.match((await A.setClaudePay(pay)).claudeProblem, /^Claude Code is not signed in with your (API account|Claude subscription)\.$/);
      } finally { await w.close(); }
    });
  }

  // Words that would tell the others how someone pays for Claude, or signs in to it.
  const TELLS = /subscription|api account|api key|console|\/login|auth|sign|credit/i;
  for (const pay of ['subscription', 'api']) {
    test(`${pay} chosen: nothing the others can read says so, whatever goes wrong with the sign-in`, async () => {
      const w = await setup(['Robin', 'Alex']);
      try {
        const [A, B] = w.engines;
        const env = w.envs[0];
        const id = await startAll(w, 'Quiet');
        const good = pay === 'api' ? API_AUTH : '{"authMethod":"claude.ai"}';
        env.FAKE_CLAUDE_AUTH = good;
        await A.setClaudePay(pay);
        const check = (what) => {
          const { text, summary, error, trail, kind } = lastItem(A);
          assert.doesNotMatch(JSON.stringify({ text, summary, error, trail }), TELLS, what);
          return { kind, error };
        };
        for (const [text, detail] of [
          ['[[synthetic Not logged in · Please run /login]]\n[[failwith Not logged in · Please run /login]]\ngo', /Please run \/login/],
          ['[[synthetic Invalid API key]]\n[[failwith Invalid API key]]\ngo', /Invalid API key/],
          ['[[synthetic Credit balance is too low]]\n[[failwith Credit balance is too low]]\ngo', /Credit balance/],
          ['[[initnokey]]\ngo', /did not say how it is signed in/],
          [`[[apikey ${pay === 'api' ? 'ANTHROPIC_API_KEY' : 'apiKeyHelper'}]]\ngo`, pay === 'api' ? /own settings/ : /API account/],
        ]) {
          await prompt(A, text);
          assert.deepEqual(check(text), { kind: 'reply', error: NOT_RUN_HERE });
          assert.match(A.view().claudeProblem, detail, 'the detail is on this page');
        }
        // A refused resume, with the sign-in gone by then.
        await prompt(A, 'plain');
        env.FAKE_CLAUDE_REFUSE_RESUME = '1';
        const g = gate(w, 0);
        const before = runs(w.logs[0]).length;
        await A.sendPrompt('again');
        await until(() => runs(w.logs[0]).length > before, 'the resumed run');
        Object.assign(env, { FAKE_CLAUDE_AUTH: '{"authMethod":"none"}', FAKE_CLAUDE_AUTH_EXIT: '1' });
        g.open();
        await A.idle();
        assert.deepEqual(check('a refused resume'), { kind: 'reply', error: NOT_RUN_HERE });
        assert.match(A.view().claudeProblem, /not signed in/);
        // While it runs, and stopped.
        for (const k of ['FAKE_CLAUDE_REFUSE_RESUME', 'FAKE_CLAUDE_AUTH_EXIT']) delete env[k];
        env.FAKE_CLAUDE_AUTH = good;
        gate(w, 0, 'second-gate');
        await A.sendPrompt('[[say working]]\n[[synthetic Not logged in · Please run /login]]\ngo');
        await until(() => A.view().session.live?.trail.length > 0, 'the first note');
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(await A.publishLive(), true);
        const live = JSON.stringify(await readLiveRef(w.world.clones[1], id, (await git(w.world.remote, ['rev-parse', liveRef(id)])).stdout.trim()));
        assert.ok(live.includes('working'));
        assert.doesNotMatch(live, TELLS);
        await A.stop();
        await A.idle();
        assert.equal(check('stopped').kind, 'stopped');
        await B.tick();
        assert.doesNotMatch(JSON.stringify(B.view().session.items.filter((i) => i.kind !== 'prompt')), TELLS);
      } finally { await w.close(); }
    });
  }

  test('the page in view again: a sign-in changed meanwhile is found, a prompt waits for the answer, and starts never pile up', async () => {
    const mono = monotonicClock();
    const w = await setup(['Robin'], { monotonic: mono });
    try {
      const [A] = w.engines;
      await startAll(w, 'Back');
      const env = w.envs[0];
      const later = (ms) => { mono.advance(ms); w.now.advance(ms); };
      const focus = () => { for (let i = 0; i < 20; i++) A.focused(); };
      later(9999);
      assert.equal((await cost(async () => { focus(); await A.idle(); })).claude, 0, 'checked less than 10 seconds ago');
      later(1);
      env.FAKE_CLAUDE_AUTH_SLEEP = '300';
      const passed = await cost(async () => { focus(); await prompt(A, 'hello'); });
      assert.equal(passed.claude, 2, 'one check for them all, which the prompt waited for, and the run');
      assert.equal(lastItem(A).error, '');

      // Signed in to an API account in a terminal: well within the five minutes of the last check.
      later(10000);
      env.FAKE_CLAUDE_AUTH = API_AUTH;
      const n = runs(w.logs[0]).length;
      const caught = await cost(async () => {
        focus();
        await assert.rejects(A.sendPrompt('and now'), { code: 'claude-sign-in', message: ON_API });
      });
      assert.deepEqual([caught.claude, runs(w.logs[0]).length], [1, n]);
      assert.equal((await cost(async () => { focus(); await A.idle(); })).claude, 0);

      // Without a prompt, the page is told all the same.
      later(10000);
      delete env.FAKE_CLAUDE_AUTH;
      const told = new Promise((resolve) => A.on('change', (v) => { if (v.claudeProblem === null) resolve(); }));
      focus();
      await told;

      // Never beside a run of mine, and not after close().
      const g = gate(w, 0);
      await A.sendPrompt('long');
      later(10000);
      assert.equal((await cost(async () => focus())).claude, 0);
      g.open();
      await A.idle();
      later(10000);
      A.close();
      assert.equal((await cost(async () => focus())).claude, 0);
    } finally { await w.close(); }
  });

  for (const [pay, start, then, said] of [
    ['subscription', '{"authMethod":"claude.ai"}', '{"authMethod":"oauth_token"}', CANNOT_TELL],
    ['api', API_AUTH, '{"authMethod":"claude.ai"}', ON_SUBSCRIPTION],
  ]) {
    test(`${pay} chosen: a sign-in changed during a run, with the page in view again, is checked when the run ends, and the next prompt does not run`, async () => {
      const mono = monotonicClock();
      const w = await setup(['Robin'], { monotonic: mono, env: { FAKE_CLAUDE_AUTH: start } });
      try {
        const [A] = w.engines;
        await startAll(w, 'During');
        await A.setClaudePay(pay);
        const g = gate(w, 0);
        await A.sendPrompt('long');
        mono.advance(60000);
        w.now.advance(60000);
        w.envs[0].FAKE_CLAUDE_AUTH = then;
        const c = await cost(async () => {
          for (let i = 0; i < 30; i++) A.focused();
          g.open();
          await A.idle();
        });
        assert.equal(c.claude, 1, 'one check for them all, once the run has ended');
        assert.equal(A.view().claudeProblem, said);
        const n = runs(w.logs[0]).length;
        await assert.rejects(A.sendPrompt('next'), { code: 'claude-sign-in', message: said });
        assert.equal(runs(w.logs[0]).length, n);
      } finally { await w.close(); }
    });
  }

  test('the page in view again less than 10 seconds after a check: the next prompt checks, and without one it is made up after the 10 seconds', async () => {
    const mono = monotonicClock();
    const w = await setup(['Robin'], { monotonic: mono });
    try {
      const [A] = w.engines;
      await startAll(w, 'Soon');
      const env = w.envs[0];
      const later = (ms) => { mono.advance(ms); w.now.advance(ms); };
      const focus = () => { for (let i = 0; i < 30; i++) A.focused(); };
      later(9000);
      focus();
      assert.equal((await cost(() => prompt(A, 'one'))).claude, 2, 'the check and the run');
      assert.equal((await cost(() => prompt(A, 'two'))).claude, 1, 'no focus since: nothing extra');
      env.FAKE_CLAUDE_AUTH = API_AUTH;
      focus();
      const caught = await cost(() => assert.rejects(A.sendPrompt('three'), { code: 'claude-sign-in', message: ON_API }));
      assert.equal(caught.claude, 1);
      // No prompt: found out all the same.
      later(9950);
      delete env.FAKE_CLAUDE_AUTH;
      // until(), not an event: the engine's timer alone does not keep the program running, and
      // older Node versions end the whole file then. In the app the page's server does.
      const made = await cost(async () => {
        focus();
        await A.idle();
        later(100);
        await until(() => A.view().claudeProblem === null, 'the made-up check to clear the problem');
        await A.idle();
      });
      assert.equal(made.claude, 1);
    } finally { await w.close(); }
  });

  test('the page in view again during a check: a prompt waits for one that started after it, two starts at most', async () => {
    const mono = monotonicClock();
    const w = await setup(['Robin'], { monotonic: mono });
    try {
      const [A] = w.engines;
      await startAll(w, 'Overlap');
      const env = w.envs[0];
      mono.advance(20000);
      w.now.advance(20000);
      env.FAKE_CLAUDE_AUTH_SLEEP = '400';
      const n = runs(w.logs[0]).length;
      const c = await cost(async () => {
        A.focused();
        // The first check has its answer already when the sign-in changes.
        await new Promise((r) => setTimeout(r, 250));
        Object.assign(env, { FAKE_CLAUDE_AUTH: API_AUTH });
        for (let i = 0; i < 29; i++) A.focused();
        await assert.rejects(A.sendPrompt('hello'), { code: 'claude-sign-in', message: ON_API });
        await A.idle();
      });
      assert.deepEqual([c.claude, runs(w.logs[0]).length], [2, n]);
    } finally { await w.close(); }
  });

  test('a prompt that waits for the sign-in check says so; Stop ends it with nothing shared, and the next one checks anew', async () => {
    const mono = monotonicClock();
    const w = await setup(['Robin'], { monotonic: mono });
    try {
      const [A] = w.engines;
      await startAll(w, 'Hung');
      const env = w.envs[0];
      mono.advance(20000);
      w.now.advance(20000);
      env.FAKE_CLAUDE_AUTH_SLEEP = '60000';
      const before = items(A).length;
      const { sessionId, stint } = A.sessionScope();
      A.focused();
      const sent = assert.rejects(A.sendPrompt('hello'), { code: 'stopped' });
      await until(() => A.view().session.sending?.phase === 'sign-in', 'the words for the check');
      const at = Date.now();
      await A.stop({ sessionId, stint });
      await sent;
      assert.ok(Date.now() - at < 3000, 'not after the time limit');
      assert.equal(A.view().session.sending, null);
      await A.tick();
      assert.equal(items(A).length, before);
      assert.equal(A.view().claudeProblem, null, 'nothing was found out');
      delete env.FAKE_CLAUDE_AUTH_SLEEP;
      await prompt(A, 'again');
      assert.equal(lastItem(A).error, '');
    } finally { await w.close(); }
  });

  test('a sign-in check that never answers: the refusal says so and that sending again tries again', async () => {
    const mono = monotonicClock();
    const w = await setup(['Robin'], { monotonic: mono, engine: { signInMs: 2000 } });
    try {
      const [A] = w.engines;
      await startAll(w, 'No answer');
      const env = w.envs[0];
      mono.advance(20000);
      w.now.advance(20000);
      env.FAKE_CLAUDE_AUTH_SLEEP = '60000';
      const said = 'Conflab could not check your Claude sign-in: Claude Code did not answer within 2 seconds. Conflab tries again when you send a prompt.';
      A.focused();
      await new Promise((r) => setTimeout(r, 250));
      A.focused();
      const c = await cost(() => assert.rejects(A.sendPrompt('hello'), { code: 'claude-sign-in', message: said }));
      assert.equal(c.claude, 0, 'the one in progress; no second wait');
      delete env.FAKE_CLAUDE_AUTH_SLEEP;
      assert.equal((await cost(() => prompt(A, 'hello'))).claude, 2);
      assert.deepEqual([lastItem(A).error, A.view().claudeProblem], ['', null]);
    } finally { await w.close(); }
  });

  test('close() ends a sign-in check, also for a prompt that waits for it', async () => {
    for (const waiting of [false, true]) {
      const mono = monotonicClock();
      const w = await setup(['Robin'], { monotonic: mono });
      try {
        const [A] = w.engines;
        const id = await startAll(w, 'Closing');
        mono.advance(20000);
        w.now.advance(20000);
        w.envs[0].FAKE_CLAUDE_AUTH_SLEEP = '8000';
        A.focused();
        const sent = waiting ? assert.rejects(A.sendPrompt('hello'), { code: 'closed' }) : null;
        await new Promise((r) => setTimeout(r, 300));
        let changes = 0;
        A.on('change', () => { changes += 1; });
        const at = Date.now();
        A.close();
        await sent;
        await A.idle();
        assert.ok(Date.now() - at < 3000, `${Date.now() - at} ms`);
        if (!waiting) assert.equal(changes, 0);
        assert.equal((await refresh(w.world.clones[0], id)).log.length, 0);
      } finally { await w.close(); }
    }
  });

  test('an error Claude Code ends with is never shared as it is; the person who sent the prompt sees it, also after a restart', async () => {
    const w = await setup(['Robin', 'Alex']);
    try {
      const [A, B] = w.engines;
      const id = await startAll(w, 'Errors');
      const both = (t) => `[[synthetic ${t}]]\n[[failwith ${t}]]\ngo`;
      const texts = [
        ['Your credit balance is too low', NOT_RUN_HERE], ['Your organization has been disabled', NOT_RUN_HERE],
        ['apiKeyHelper failed: exited 1', NOT_RUN_HERE], ['Login expired · Run `claude auth login`', NOT_RUN_HERE],
        ['Failed to authenticate: this login reached its time limit and cannot be renewed', NOT_RUN_HERE],
        ['Server is temporarily limiting requests (not your usage limit)', NOT_RUN_HERE],
        ["You've hit your session limit · resets 3pm", LIMIT_HERE], ["You've hit your org's monthly usage limit", LIMIT_HERE],
        ['Claude usage limit reached. Your limit will reset at 3pm', LIMIT_HERE],
      ];
      const seen = [];
      for (const [text, shared] of texts) {
        await prompt(A, both(text));
        await B.tick();
        assert.equal(lastItem(B).error, shared, text);
        assert.ok(!JSON.stringify({ ...lastItem(B), seq: 0 }).includes(text));
        const own = lastItem(A).error;
        assert.ok(own.startsWith(text) || A.view().claudeProblem?.startsWith(text), `${text} => ${own}`);
        if (own !== shared) seen.push([lastItem(A).seq, own]);
      }
      assert.ok(seen.length >= 7);
      const { log } = await refresh(w.world.clones[1], id);
      assert.doesNotMatch(JSON.stringify(log.filter((e) => e.kind === 'reply')), /credit|organization|apiKeyHelper|login|resets|session limit/i);

      // The same words from a message that is not marked as Claude Code's own; what Claude wrote before stays.
      await prompt(A, '[[say Looking at the file]]\n[[say apiKeyHelper failed: exited 2]]\n[[failwith apiKeyHelper failed: exited 2]]\ngo');
      await B.tick();
      assert.equal(lastItem(B).error, NOT_RUN_HERE);
      assert.match(lastItem(B).text, /Looking at the file/);
      assert.match(JSON.stringify(lastItem(B).trail), /Looking at the file/);
      assert.doesNotMatch(JSON.stringify(lastItem(B)), /apiKeyHelper/);
      assert.equal(lastItem(A).error, 'apiKeyHelper failed: exited 2');

      A.close();
      const again = w.engine(0);
      await again.init();
      for (const [seq, own] of seen) assert.equal(items(again).find((i) => i.seq === seq)?.error, own);
    } finally { await w.close(); }
  });

  test('a sign-in lost during a run is no longer told once a check finds it back; a login that is refused though it is there still is', async () => {
    const mono = monotonicClock();
    const w = await setup(['Robin'], { monotonic: mono });
    try {
      const [A] = w.engines;
      await startAll(w, 'Found again');
      const env = w.envs[0];
      const focus = async () => { mono.advance(10000); A.focused(); await A.idle(); };
      await prompt(A, '[[failwith Invalid API key]]\ngo');
      await focus();
      assert.match(A.view().claudeProblem, /Invalid API key/, 'the sign-in is as it was');
      env.FAKE_CLAUDE_AUTH_EXIT = '1';
      await prompt(A, '[[failwith Not logged in]]\ngo');
      assert.match(A.view().claudeProblem, /Not logged in/);
      delete env.FAKE_CLAUDE_AUTH_EXIT;
      await focus();
      assert.equal(A.view().claudeProblem, null);
    } finally { await w.close(); }
  });

  test('the choice: kept for this project on this computer, asked for by name, and checked at once', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      await assert.rejects(A.setClaudePay('api'), { code: 'no-session' });
      await startAll(w, 'Choice');
      assert.equal(A.view().claudePay, 'subscription');
      for (const bad of ['API', '', null, undefined, true, {}]) await assert.rejects(A.setClaudePay(bad), { code: 'bad-input' });
      assert.equal(A.view().claudePay, 'subscription');
      const asked = calls(w.logs[0]).length;
      const v = await A.setClaudePay('api');
      assert.equal(calls(w.logs[0]).length, asked + 1, 'the last check, though fresh, was for the other choice');
      assert.equal(v.claudeMismatch, 'claude-on-subscription');
      assert.equal((await loadLocal(w.world.clones[0])).claudePay, 'api');
      const again = w.engine(0);
      await again.init();
      assert.equal(again.view().claudePay, 'api');
      assert.equal((await A.setClaudePay('subscription')).claudeProblem, null);
    } finally { await w.close(); }
  });

  test('a choice that could not be saved is not taken', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      await startAll(w, 'Unsaved');
      A.persist = () => Promise.reject(new Error('disk full'));
      await assert.rejects(A.setClaudePay('api'));
      delete A.persist;
      assert.equal(A.view().claudePay, 'subscription');
    } finally { await w.close(); }
  });

  test('refused while a run of mine is going', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      await startAll(w, 'Busy');
      const g = gate(w, 0);
      await A.sendPrompt('one');
      await assert.rejects(A.setClaudePay('api'), { code: 'not-allowed' });
      assert.equal(A.view().claudePay, 'subscription');
      g.open();
      await A.idle();
    } finally { await w.close(); }
  });

  test('a run found to be on a key under "subscription" is stopped, and offers the switch', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      await startAll(w, 'Found');
      await prompt(A, 'go [[apikey /login managed key]] [[write spent.txt x]]');
      assert.equal(lastItem(A).error, NOT_RUN_HERE);
      assert.deepEqual([A.view().claudeProblem, A.view().claudeMismatch], [ON_API, 'claude-on-api']);
      assert.equal(fs.existsSync(path.join(w.world.clones[0], 'spent.txt')), false);
      w.envs[0].FAKE_CLAUDE_AUTH = API_AUTH;
      const v = await A.setClaudePay('api');
      assert.deepEqual([v.claudeProblem, v.claudeMismatch], [null, null]);
      await prompt(A, 'again');
      assert.equal(lastItem(A).error, '');
      assert.equal(A.view().auth, 'api-key');
    } finally { await w.close(); }
  });

  test('a conversation is not carried over to the other way of paying', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      await startAll(w, 'Apart');
      await prompt(A, 'one');
      w.envs[0].FAKE_CLAUDE_AUTH = API_AUTH;
      await A.setClaudePay('api');
      await prompt(A, 'two');
      await prompt(A, 'three');
      const resumed = runs(w.logs[0]).map((r) => !!argAfter(r.argv, '--resume'));
      assert.deepEqual(resumed, [false, false, true]);
      assert.ok(runs(w.logs[0])[1].stdin.includes('Robin asked:'), 'it is told what was said');
      delete w.envs[0].FAKE_CLAUDE_AUTH;
      await A.setClaudePay('subscription');
      await prompt(A, 'four');
      assert.equal(argAfter(runs(w.logs[0]).at(-1).argv, '--resume'), null);
    } finally { await w.close(); }
  });

  test('the budget is the same with an API account', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      await startAll(w, 'Same');
      w.envs[0].FAKE_CLAUDE_AUTH = API_AUTH;
      await A.setClaudePay('api');
      await prompt(A, 'one [[cost 0.1]]');
      await prompt(A, 'two [[cost 0.2]]');
      const t = A.view().timings;
      assert.deepEqual([t.networkCommands, t.claudeStarts, t.preStarted], [1, 1, true]);
      assert.ok(t.gitProcesses <= 7, String(t.gitProcesses));
    } finally { await w.close(); }
  });
});

describe('what a reply cost', () => {
  const costs = (e) => items(e).filter((i) => i.kind === 'reply').map((i) => i.costUsd);
  async function paying(w) {
    const id = await startAll(w, 'Cost');
    w.envs[0].FAKE_CLAUDE_AUTH = API_AUTH;
    await w.engines[0].setClaudePay('api');
    return id;
  }

  test('each reply of mine has its own, also after a restart and in earlier pages', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      await paying(w);
      const seen = [];
      A.on('change', (v) => { for (const i of v.session?.items ?? []) if (i.kind === 'reply' && !('costUsd' in i)) seen.push(i.seq); });
      await prompt(A, 'one [[cost 0.1]]');
      await prompt(A, 'two [[cost 0.35]]');
      assert.deepEqual(costs(A), [0.1, 0.25]);
      assert.deepEqual(seen, [], 'the reply never reached the page without it: the page is only sent new entries');
      await prompt(A, 'three');                      // it did not say
      await prompt(A, 'four [[cost 0.5]]');          // so this has both in it
      await prompt(A, 'five [[fail]] [[cost 0.6]]'); // a turn that failed was paid for as well
      await prompt(A, 'six [[cost 0.05]]');          // it started to count again
      const all = [0.1, 0.25, undefined, 0.15, 0.1, 0.05];
      assert.deepEqual(costs(A), all);
      const again = w.engine(0);
      await again.init();
      assert.deepEqual(costs(again), all);
      const { historyVersion } = again.view().session;
      const page = again.history('cost', historyVersion, items(again).at(-1).seq);
      assert.deepEqual(page.items.filter((i) => i.kind === 'reply').map((i) => i.costUsd), all.slice(0, -1));
      // Kept when the choice changes; nothing new is counted then.
      delete w.envs[0].FAKE_CLAUDE_AUTH;
      await A.setClaudePay('subscription');
      await prompt(A, 'seven [[cost 9]]');
      assert.deepEqual(costs(A), [...all, undefined]);
    } finally { await w.close(); }
  });

  test('a new conversation counts from nothing: after a stop, and after a refused resume', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      await paying(w);
      await prompt(A, 'one [[cost 0.1]]');
      const g = gate(w, 0);
      await A.sendPrompt('two [[cost 5]]');
      await until(() => A.view().session.running && !A.view().session.starting, 'the run to start');
      await A.stop();
      await A.idle();
      g.open();
      await prompt(A, 'three [[cost 0.2]]');
      assert.deepEqual(costs(A), [0.1, 0.2]);
      w.envs[0].FAKE_CLAUDE_REFUSE_RESUME = '1';
      await prompt(A, 'four [[cost 0.3]]');
      assert.deepEqual(costs(A), [0.1, 0.2, 0.3]);
    } finally { await w.close(); }
  });

  test('only the person who paid sees it, and no key and no cost leaves this computer', async () => {
    const KEY = 'not-a-real-key-0451';
    const w = await setup(['Robin', 'Alex'], { env: { ANTHROPIC_API_KEY: KEY } });
    const printed = [];
    const real = ['log', 'info', 'warn', 'error'].map((k) => [k, console[k]]);
    try {
      const [A, B] = w.engines;
      const id = await paying(w);
      const root = w.world.clones[0];
      for (const [k] of real) console[k] = (...a) => { printed.push(a.join(' ')); };
      const views = [];
      const lives = [];
      A.on('change', (v) => views.push(v));
      A.on('live', (e) => lives.push(e));
      B.on('change', (v) => views.push(v));
      const g = gate(w, 0);
      w.envs[0].FAKE_CLAUDE_COST = '0.4321';
      await A.sendPrompt('one [[say working]]');
      await until(() => A.view().session.live?.trail.length > 0, 'the first note');
      assert.equal(await A.publishLive(), true);
      const live = JSON.stringify(await readLiveRef(w.world.clones[1], id, (await git(w.world.remote, ['rev-parse', liveRef(id)])).stdout.trim()));
      assert.ok(live.includes('working'));
      g.open();
      await A.idle();
      w.envs[0].FAKE_CLAUDE_COST = '0.5';
      await prompt(A, 'two [[fail]]');
      await B.tick();
      assert.deepEqual(costs(A), [0.4321, 0.0679]);
      assert.deepEqual(costs(B), [undefined, undefined]);
      assert.ok(calls(w.logs[0]).every((c) => !c.keyVars.length), 'the key never reached Claude Code');

      const data = await dataText(w.world.clones[1], id);
      for (const text of [data, live, printed.join('\n'), JSON.stringify(lives), JSON.stringify(B.view())]) {
        for (const no of [KEY, '0.4321', '0.0679', 'costUsd', 'totalUsd', 'claudePay":"api']) assert.ok(!text.includes(no), no);
      }
      assert.ok(!JSON.stringify(views).includes(KEY));
      // Nor in any file here: the project, its git folder (local.json with it) and the remote.
      for (const dir of [root, w.world.remote]) {
        for (const name of await fsp.readdir(dir, { recursive: true })) {
          const file = path.join(dir, name);
          if ((await fsp.lstat(file)).isFile()) assert.ok(!(await fsp.readFile(file)).includes(KEY), name);
        }
      }
    } finally {
      for (const [k, fn] of real) console[k] = fn;
      await w.close();
    }
  });

  test('a cost written into the shared log by someone else is not shown', async () => {
    const w = await setup(['Robin']);
    try {
      const [A] = w.engines;
      const id = await startAll(w, 'Faked');
      await A.sendPrompt('one');
      await A.idle();
      await update(w.world.clones[0], id, (s) => ({ ok: true, writes: {}, append: [{ kind: 'reply', by: 'robin', at: w.now().toISOString(), text: 'x', costUsd: 99 }] }), { author: { id: 'robin', name: 'Robin' } });
      await A.tick();
      assert.equal(lastItem(A).text, 'x');
      assert.deepEqual(costs(A), [undefined, undefined]);
    } finally { await w.close(); }
  });
});

test('no paths reach the shared log or the page', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Paths');
    await prompt(A, 'where [[whereami]]');
    const ok = lastItem(A);
    assert.ok(ok.text.includes('Working in .'), ok.text);
    assert.equal(ok.summary, 'worked in .');
    await prompt(A, 'where again [[whereami]] [[fail]]');
    assert.equal(lastItem(A).error, 'Something went wrong in .');
    const data = await dataText(root, id);
    const view = JSON.stringify(A.view());
    for (const p of [root, fs.realpathSync(root), os.homedir()]) {
      assert.ok(!has(data, p), p);
      assert.ok(!has(view, p), p);
    }
  } finally { await w.close(); }
});

test('sign-in status shows on the page only', async () => {
  const w = await setup(['Karl']);
  try {
    const env = w.envs[0];
    env.FAKE_CLAUDE_AUTH_EXIT = '1';
    const a = w.engine(0);
    await a.init();
    assert.match(a.view().claudeProblem, /not signed in/);
    assert.equal(a.view().signIn.signedIn, false);
    delete env.FAKE_CLAUDE_AUTH_EXIT;

    env.FAKE_CLAUDE_AUTH = '{"authMethod":"api_key"}';
    const b = w.engine(0);
    await b.init();
    assert.equal(b.view().claudeProblem, ON_API);

    env.FAKE_CLAUDE_AUTH = '{"authMethod":"claude.ai","email":"karl@example.test","loginExpiresAt":"2027-01-01T00:00:00Z"}';
    const [A] = w.engines;
    const id = await startAll(w, 'Who');
    assert.equal(A.view().claudeProblem, null);
    assert.deepEqual(A.view().signIn, { signedIn: true, method: 'claude.ai', kind: 'subscription', onSubscription: true, loginExpiresAt: '2027-01-01T00:00:00Z' });
    await prompt(A, 'hi');
    assert.ok(!JSON.stringify(A.view()).includes('karl@example.test'));
    assert.ok(!(await dataText(w.world.clones[0], id)).includes('karl@example.test'));

    const missing = new Engine({ root: w.world.clones[0], claudePath: path.join(w.world.base, 'no-claude.mjs'), now: w.now, env });
    await missing.init();
    assert.ok(missing.view().claudeProblem);
    await assert.rejects(missing.sendPrompt('hi'), { code: 'claude-not-found' });
    missing.close();
  } finally { await w.close(); }
});
