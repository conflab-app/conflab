// The engine: Claude started while the prompt is still being pushed, held, and used or dropped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { refresh, update } from '../src/store.mjs';
import * as rules from '../src/rules.mjs';
import { claudeStats } from '../src/claude.mjs';
import { loadLocal } from '../src/local.mjs';
import {
  FAKE, monotonicClock, setup, runs, argAfter, until, gate, exists, lastItem, prompt, startAll, kinds,
  claudeTimes, runStarts, heldStartsFirst, runInputs, alive, dataHook,
} from './helpers/engine.mjs';

test('Claude is started while the prompt is pushed, and is given the prompt only once the push has succeeded', async () => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Held');
    const times = claudeTimes(w, 0);
    const g = gate(w, 0);
    // The end of the push, as the engine sees it: the phase after 'sharing'.
    let pushed = null;
    A.on('change', (v) => { if (pushed === null && v.session?.sending?.phase === 'starting') pushed = Date.now(); });
    hook.hold();
    const sending = A.sendPrompt('held [[write h.txt 1]]');
    await until(() => hook.held() && runStarts(times).length === 1, 'Claude started while the push waits', 5000);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(runInputs(times), [], 'nothing written to it yet');
    assert.equal(runs(w.logs[0]).length, 0);
    assert.equal(A.view().session.running, false, 'no run yet');
    assert.equal(A.view().session.sending.phase, 'sharing');

    const released = Date.now();
    hook.release();
    await sending;
    await until(() => runInputs(times).length === 1, 'the prompt reached Claude');
    assert.ok(runStarts(times)[0].at < released, 'started before the push ended');
    assert.ok(pushed !== null && runInputs(times)[0].at >= pushed, 'given the prompt after the push had ended');
    assert.equal(runInputs(times)[0].pid, runStarts(times)[0].pid, 'the same Claude');
    assert.equal(A.view().timings.claudeStarts, 1);
    g.open();
    await A.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl']);
    assert.equal(runStarts(times).length, 1);
    assert.equal(lastItem(A).error, '');
  } finally {
    hook.release();
    await w.close();
  }
});

test('a lost race while Claude waits: it is stopped having been given nothing, the other person\'s prompt is the one logged, no run', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Lost race');
    const times = claudeTimes(w, 0);
    heldStartsFirst(A, times);
    await update(w.world.clones[1], id, (s) => rules.pass(s, 'karl', 'tobias', '', s.state.codeCommit, w.now()), { author: { id: 'karl', name: 'Karl' } });
    await B.tick();
    const g = gate(w, 1);
    await B.sendPrompt('from Tobias');
    assert.equal(A.view().session.iAmHolder, true, 'Karl has not seen it yet');
    await assert.rejects(A.sendPrompt('from Karl'), { message: 'You do not have control.' });
    const [held] = runStarts(times);
    assert.ok(held, 'Claude was started for it');
    await until(() => !alive(held.pid), 'the held Claude to end');
    assert.deepEqual(runInputs(times), [], 'it was given nothing');
    assert.equal(runs(w.logs[0]).length, 0);
    assert.equal(A.view().session.running, false);
    assert.equal(A.view().session.sending, null);
    assert.equal(A.view().timings, null, 'no run as far as the page knows');
    g.open();
    await B.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['pass/undefined', 'prompt/tobias', 'reply/tobias']);
    assert.equal(runStarts(times).length, 1, 'not started again');
  } finally { await w.close(); }
});

test('a push refused before the held Claude has started at all: it is ended, never given anything, nothing is run or logged, and no process is left', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Refused first');
    const times = claudeTimes(w, 0);
    // The stand-in cannot write a line until the test lets it: the refusal surely comes first.
    const release = path.join(w.world.base, 'slow-start-release');
    w.envs[0].NODE_OPTIONS = `--import=${pathToFileURL(path.join(path.dirname(FAKE), 'slow-start.mjs')).href}`;
    w.envs[0].SLOW_START_RELEASE = release;
    let held = null;
    const holdStart = A.holdStart.bind(A);
    A.holdStart = async (...args) => { held = await holdStart(...args); return held; };
    const before = claudeStats().started;
    dataHook(w).refuse();
    await assert.rejects(A.sendPrompt('never shared'), { code: 'git' });
    assert.equal(claudeStats().started - before, 1, 'one start');
    assert.ok(held?.handle, 'a held Claude was started for the push');
    // Ended: its process is gone (a timeout here means it was left running).
    let ended = false;
    held.handle.done.then(() => { ended = true; }, () => { ended = true; });
    await until(() => ended, 'the held Claude to end', 10000);
    fs.writeFileSync(release, '');
    assert.deepEqual(times().filter((t) => !t.auth), [], 'it never wrote a line: never started its work, given nothing');
    assert.deepEqual(runInputs(times), []);
    assert.equal(runs(w.logs[0]).length, 0, 'no run');
    assert.equal(A.view().session.running, false);
    assert.equal(A.view().timings, null);
    assert.equal((await loadLocal(w.world.clones[0])).sessions[id].claude, null, 'no conversation kept');
    fs.rmSync(path.join(w.world.remote, 'refuse-data'));
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), [], 'nothing logged');
  } finally { await w.close(); }
});

test('a push that fails while Claude waits: nothing is logged, no run, no Claude left running', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Failed push');
    const times = claudeTimes(w, 0);
    const hook = dataHook(w);
    // The push is refused once Claude has started: a push refused sooner would end Claude before
    // the stand-in had written down that it started.
    hook.hold();
    hook.refuse();
    const sending = A.sendPrompt('never shared');
    await until(() => hook.held() && runStarts(times).length === 1, 'Claude started while the push waits', 5000);
    hook.release();
    await assert.rejects(sending, { code: 'git' });
    const [held] = runStarts(times);
    await until(() => !alive(held.pid), 'the held Claude to end');
    assert.deepEqual(runInputs(times), []);
    assert.equal(runs(w.logs[0]).length, 0);
    assert.equal(A.view().session.running, false);
    assert.equal(A.view().timings, null);
    assert.equal((await loadLocal(w.world.clones[0])).sessions[id].claude, null, 'no conversation kept');
    fs.rmSync(path.join(w.world.remote, 'refuse-data'));
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), []);
  } finally { await w.close(); }
});

test('a waiting Claude that ends by itself before the push succeeds is dropped quietly: Claude is started again, the prompt runs once, and holding is off from then on', async () => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Ended early');
    const times = claudeTimes(w, 0);
    w.envs[0].FAKE_CLAUDE_EXIT_ONCE = path.join(w.world.base, 'exit-once');
    hook.hold();
    const sending = A.sendPrompt('after all [[write e.txt 1]]');
    await until(() => hook.held() && runStarts(times).length === 1, 'Claude started while the push waits', 5000);
    // Until Conflab has seen it end: then it can no longer be given the prompt.
    await A.held.handle.done;
    hook.release();
    await sending;
    await A.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl']);
    assert.equal(lastItem(A).error, '');
    assert.equal(A.view().error, null);
    assert.equal(runStarts(times).length, 2);
    assert.equal(runInputs(times).length, 1);
    assert.equal(runs(w.logs[0]).length, 1, 'the prompt reached Claude once');
    assert.equal(runs(w.logs[0])[0].inputFormat, 'text');
    assert.equal(await exists(w.world.remote, `conflab/${id}:e.txt`), true);
    assert.equal(A.view().timings.preStarted, false);
    assert.equal(A.holding, false);

    await prompt(A, 'next one');
    assert.equal(runStarts(times).length, 3, 'the next prompt: one start');
    assert.equal(runStarts(times).at(-1).format, 'text', 'not held');
    assert.equal(runs(w.logs[0]).at(-1).received, 'next one', 'plain text, byte for byte');
  } finally {
    hook.release();
    await w.close();
  }
});

for (const how of ['Stop', 'close()']) {
  test(`${how} while Claude waits for the push: it is ended at once having been given nothing, and the shared turn ends as stopped`, async () => {
    const w = await setup(['Karl']);
    const hook = dataHook(w);
    try {
      const [A] = w.engines;
      const id = await startAll(w, 'Stopped early');
      const times = claudeTimes(w, 0);
      hook.hold();
      const sending = A.sendPrompt('stop me [[write s.txt 1]]');
      await until(() => hook.held() && runStarts(times).length === 1, 'Claude started while the push waits', 5000);
      const [held] = runStarts(times);
      if (how === 'Stop') await A.stop();
      else A.close();
      await until(() => !alive(held.pid), 'the held Claude to end', 5000);
      assert.deepEqual(runInputs(times), [], 'given nothing');
      hook.release();
      await sending.catch(() => {});
      await A.idle();
      assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'stopped/karl']);
      assert.equal(runStarts(times).length, 1, 'not started again');
      assert.equal(runs(w.logs[0]).length, 0);
      assert.equal(A.view().session.running, false);
    } finally {
      hook.release();
      await w.close();
    }
  });
}

test('a sign-in check that is not fresh still runs before Claude is started; a failed one starts nothing', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl'], { monotonic: mono });
  try {
    const [A] = w.engines;
    await startAll(w, 'Checked first');
    const times = claudeTimes(w, 0);
    mono.advance(301000);
    w.envs[0].FAKE_CLAUDE_AUTH_SLEEP = '300';
    await prompt(A, 'checked');
    const [auth, run] = times().filter((t) => t.event === 'start');
    assert.equal(auth.auth, true, 'the check first');
    assert.equal(run.auth, false);
    assert.ok(run.at - auth.at >= 300, 'Claude started after the check ended');

    mono.advance(301000);
    w.envs[0].FAKE_CLAUDE_AUTH_EXIT = '1';
    await assert.rejects(A.sendPrompt('not checked'), { code: 'claude-sign-in' });
    assert.equal(runStarts(times).length, 1, 'no Claude started for it');
  } finally { await w.close(); }
});

// ---- a held Claude takes its prompt as stream-json; one that ends too early (Task 4, fix round 1)

// The one line a held Claude is given: written out here, not taken from src/claude.mjs.
const jsonLine = (text) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null })}\n`;

test('a held Claude is started with stream-json input and given the prompt as one JSON line, intact', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    await startAll(w, 'Stream');
    const times = claudeTimes(w, 0);
    const text = 'Say "hi" to C:\\temp\\new\\x and \\n literally\nsecond line\twith a tab 😀 ünïcode\r\n'
      + '{"type":"user","message":{"role":"user","content":"not this"},"parent_tool_use_id":null}\n[[say ok]]';
    await prompt(A, text);
    const [start] = runStarts(times);
    assert.equal(start.format, 'stream-json');
    const [r] = runs(w.logs[0]);
    assert.equal(r.inputFormat, 'stream-json');
    assert.equal(r.received, jsonLine(text), 'exactly one newline-terminated JSON line');
    assert.equal(r.received.split('\n').length, 2);
    assert.equal(JSON.parse(r.received).message.content, text, 'the prompt intact');
    assert.equal(lastItem(A).kind, 'reply');
    assert.equal(A.view().timings.preStarted, true);
    assert.equal(A.view().timings.claudeStarts, 1);
  } finally { await w.close(); }
});

test('a held Claude survives a push slower than plain-text input is waited for', async () => {
  const w = await setup(['Karl'], { env: { FAKE_CLAUDE_STDIN_WAIT_MS: '300' } });
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Slow push');
    const times = claudeTimes(w, 0);
    hook.hold();
    const sending = A.sendPrompt('slow [[write s.txt 1]]');
    await until(() => hook.held() && runStarts(times).length === 1, 'Claude started while the push waits', 5000);
    await new Promise((r) => setTimeout(r, 700));
    hook.release();
    await sending;
    await A.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl']);
    assert.equal(runStarts(times).length, 1, 'the held one ran it');
    assert.equal(A.view().timings.preStarted, true);
  } finally {
    hook.release();
    await w.close();
  }
});

for (const resumed of [false, true]) {
  test(`a held Claude given the prompt that ends before its first line${resumed ? ', with a resume id' : ''}: Claude runs it once more the normal way, one reply, and holding is off from then on`, async () => {
    const w = await setup(['Karl']);
    try {
      const [A] = w.engines;
      const id = await startAll(w, 'Died');
      if (resumed) await prompt(A, 'first');
      const times = claudeTimes(w, 0);
      const before = runs(w.logs[0]).length;
      w.envs[0].FAKE_CLAUDE_DIE_ONCE = path.join(w.world.base, 'die-once');
      const g = gate(w, 0);
      await A.sendPrompt('again [[write d.txt 1]]');
      await until(() => A.view().timings?.sendToFirstLineMs != null, 'the second Claude\'s first line');
      const t = A.view().timings;
      g.open();
      await A.idle();
      const [held, normal, ...more] = runStarts(times);
      assert.deepEqual(more, [], 'one more start, never two');
      assert.equal(held.format, 'stream-json');
      assert.equal(normal.format, 'text');
      assert.deepEqual(runInputs(times).map((x) => x.pid), [held.pid, normal.pid]);
      const ran = runs(w.logs[0]).slice(before);
      assert.equal(ran.length, 1, 'the model was asked once');
      assert.equal(ran[0].inputFormat, 'text');
      if (resumed) {
        assert.equal(argAfter(ran[0].argv, '--resume'), null, 'the retry of a refused resume (4a): a fresh conversation');
        assert.ok(ran[0].received.includes('again [[write d.txt 1]]'));
      } else {
        assert.equal(ran[0].received, 'again [[write d.txt 1]]', 'plain text, byte for byte');
      }
      assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log).slice(-2), ['prompt/karl', 'reply/karl']);
      assert.equal(lastItem(A).error, '', 'no failed run shown for the one dropped');
      assert.equal(await exists(w.world.remote, `conflab/${id}:d.txt`), true);
      assert.equal(t.preStarted, false);
      assert.equal(t.claudeStarts, resumed ? 3 : 2, 'with 4a, its sign-in check (claude auth status) counts too');
      assert.equal(A.holding, false);

      const next = runStarts(times).length;
      await prompt(A, 'next one');
      assert.equal(runStarts(times).length, next + 1, 'the next prompt: one start');
      assert.equal(runStarts(times).at(-1).format, 'text', 'not held');
      assert.equal(runs(w.logs[0]).at(-1).received, 'next one', 'plain text, byte for byte');
      assert.equal(A.view().timings.preStarted, false);
    } finally { await w.close(); }
  });
}

test('a held Claude that ends before its first line, and the normal start fails too: the usual failed start, once', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Both fail');
    const times = claudeTimes(w, 0);
    w.envs[0].FAKE_CLAUDE_DIE = '1';
    await prompt(A, 'doomed');
    const [held, normal, ...more] = runStarts(times);
    assert.deepEqual(more, []);
    assert.deepEqual([held.format, normal.format], ['stream-json', 'text']);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl']);
    const failed = lastItem(A).error;
    assert.equal(failed, 'Claude Code stopped unexpectedly (exit 1).');
    assert.equal(A.holding, false);

    // The same as a failed start that was never held.
    await prompt(A, 'doomed again');
    assert.equal(runStarts(times).length, 3);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl', 'prompt/karl', 'reply/karl']);
    assert.equal(lastItem(A).error, failed);
  } finally { await w.close(); }
});

// Karl, with a conversation kept, sends while a request for control from Tobias that he has not
// fetched sits on the data branch: the first, unfetched round loses the push, the fetched round
// wins with the same start inputs (Probe 1 of review C).
// sendOnFetchedRound returns once 'second' is sent: its held Claude is not used and is being
// ended, and the run waits for it before Claude is started again.
async function sendOnFetchedRound(w) {
  const [A] = w.engines;
  const id = await startAll(w, 'Fetched round');
  await prompt(A, 'first');
  assert.ok((await loadLocal(w.world.clones[0])).sessions[id].claude, 'a resume id is kept');
  const times = claudeTimes(w, 0);
  heldStartsFirst(A, times);
  const r = await update(w.world.clones[1], id, (s) => rules.request(s, 'tobias', w.now()), { author: { id: 'tobias', name: 'Tobias' } });
  assert.equal(r.ok, true);
  await A.sendPrompt('second');
  return { id, times };
}
async function wonOnFetchedRound(w) {
  const { id, times } = await sendOnFetchedRound(w);
  await w.engines[0].idle();
  assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log).slice(-2), ['prompt/karl', 'reply/karl']);
  return times;
}

test('a prompt shared on the fetched round, with the same start inputs: the held Claude is not used, it is ended given nothing', async () => {
  const w = await setup();
  try {
    const times = await wonOnFetchedRound(w);
    const [held, normal, ...more] = runStarts(times);
    assert.ok(normal, 'Claude was started again');
    assert.deepEqual(more, []);
    assert.deepEqual(runInputs(times).map((t) => t.pid), [normal.pid], 'only the second was given the prompt');
    await until(() => !alive(held.pid), 'the held Claude to end');
    assert.equal(w.engines[0].view().timings.preStarted, false);
  } finally { await w.close(); }
});

test('a held Claude that is not used has exited before Claude is started again', async () => {
  const w = await setup(['Karl', 'Tobias'], { env: { FAKE_CLAUDE_TERM_DELAY_MS: '500' } });
  try {
    const times = await wonOnFetchedRound(w);
    const [held, normal] = runStarts(times);
    const ended = times().find((t) => t.event === 'exit' && t.pid === held.pid);
    assert.ok(ended, 'the held Claude was told to stop and ended');
    assert.ok(normal.at >= ended.at, `started ${normal.at - ended.at} ms after it ended`);
  } finally { await w.close(); }
});

// Windows ends a program outright (taskkill /F): none can go on, or note that it was told.
const WINDOWS = process.platform === 'win32';
test('a dropped held Claude that cannot be ended is waited for only so long: then Claude is started anyway', async () => {
  const w = await setup(['Karl', 'Tobias'], { env: { FAKE_CLAUDE_STUBBORN: '1' }, engine: { discardWaitMs: 300 } });
  try {
    const { id, times } = await sendOnFetchedRound(w);
    await w.engines[0].idle();
    const [held, normal, ...more] = runStarts(times);
    assert.ok(normal, 'Claude was started');
    assert.deepEqual(more, []);
    if (WINDOWS) await until(() => !alive(held.pid), 'the held Claude to end');
    else {
      const term = times().find((t) => t.event === 'term' && t.pid === held.pid);
      assert.ok(term, 'the held Claude was told to stop');
      assert.ok(times().some((t) => t.event === 'stdin-end' && t.pid === held.pid && t.bytes === 0), 'and its input was ended, empty');
      const waited = normal.at - term.at;
      assert.ok(waited >= 250 && waited < 4000, `started ${waited} ms after the stop: after the bound, before the kill`);
    }
    assert.deepEqual(runInputs(times).map((t) => t.pid), [normal.pid]);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log).slice(-2), ['prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});

for (const how of ['Stop', 'close()']) {
  test(`${how} while a dropped held Claude is waited for: the turn ends at once, nothing is started, no Claude is left`, async () => {
    const w = await setup(['Karl', 'Tobias'], { env: { FAKE_CLAUDE_STUBBORN: '1' } });
    try {
      const [A] = w.engines;
      const { id, times } = await sendOnFetchedRound(w);
      assert.equal(A.view().session.running, true, 'the run waits for the held Claude');
      const [held] = runStarts(times);
      const at = Date.now();
      if (how === 'Stop') await A.stop();
      else A.close();
      await until(() => A.run === null, 'the turn to end', 8000);
      assert.ok(Date.now() - at < 2000, `ended ${Date.now() - at} ms after ${how}`);
      await A.idle();
      assert.equal(runStarts(times).length, 1, 'nothing started');
      assert.equal(alive(held.pid), false, 'no Claude left');
      assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log).slice(-2), ['prompt/karl', 'stopped/karl']);
    } finally { await w.close(); }
  });
}

test('shareMs is the commit and the push only, not the start of the held Claude', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl'], { monotonic: mono });
  try {
    const [A] = w.engines;
    await startAll(w, 'Share time');
    const holdStart = A.holdStart.bind(A);
    A.holdStart = async (...args) => {
      const held = await holdStart(...args);
      mono.advance(5000);
      return held;
    };
    await prompt(A, 'timed');
    assert.equal(A.view().timings.shareMs, 0);
  } finally { await w.close(); }
});
