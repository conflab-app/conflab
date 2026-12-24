// The engine: what a send, a start and a pass cost and the races they can lose; ticks beside a send; more than
// one person or Conflab sending; trouble on the way (offline, local edits, a sign-in on a key).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git } from '../src/git.mjs';
import { refresh, update } from '../src/store.mjs';
import * as rules from '../src/rules.mjs';
import { loadLocal } from '../src/local.mjs';
import { ConflabError } from '../src/errors.mjs';
import {
  NOT_RUN_HERE, monotonicClock, cost, setup, calls, runs, argAfter, outsideCommit, dataText, until,
  gate, gitTrace, moveCode, items, lastItem, colours, prompt, startAll, kinds, START_GIT_MAX,
  claudeTimes, runStarts, runInputs, dataHook, tip, parentsOf,
} from './helpers/engine.mjs';

// ---- a fast start (plan 2026-12-17, Task 1) ---------------------------------------------

// The budget of a prompt sent while idle, holder, in step, with the sign-in checked within five
// minutes, from sendPrompt to the prompt being handed to Claude (its input ended; Claude itself is
// started earlier, while the prompt is pushed): git processes, network commands, Claude starts.
const PROMPT_GIT_MAX = 7;
test('the budget: a prompt starts at most 7 git processes, 1 network command and 1 Claude before Claude has it', async (tc) => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Budget');
    for (const [i, text] of ['first [[write a.txt 1]]', 'second [[write b.txt 2]]'].entries()) {
      const g = gate(w, 0, `budget-${i}`);
      // Counted while the run waits at its gate: everything up to the hand-over, nothing after.
      const c = await cost(() => A.sendPrompt(text));
      tc.diagnostic(`${text}: ${c.git} git processes, ${c.network} network, ${c.claude} Claude`);
      assert.ok(c.git <= PROMPT_GIT_MAX, `${text}: ${c.git} git processes`);
      assert.equal(c.network, 1, `${text}: the push of the prompt only`);
      assert.equal(c.claude, 1, `${text}: the run only`);
      assert.equal(A.view().session.running, true);
      await until(() => A.view().timings?.sendToFirstLineMs != null, 'Claude\'s first line');
      const t = A.view().timings;
      assert.deepEqual([t.gitProcesses, t.networkCommands, t.claudeStarts], [c.git, c.network, c.claude], 'the page gets the same counts');
      assert.equal(t.preStarted, true, `${text}: the held Claude ran it`);
      g.open();
      await A.idle();
      assert.equal(lastItem(A).kind, 'reply');
    }
    assert.deepEqual(kinds((await refresh(w.world.clones[1], id)).log), ['prompt/karl', 'reply/karl', 'prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});
test('the budget: a start with a prompt makes 2 network commands, 1 Claude start and at most 11 git processes before Claude has it', async (tc) => {
  const w = await setup(['Karl', 'Tobias']);
  try {
    const [A, B] = w.engines;
    await A.init();
    const g = gate(w, 0, 'start-budget');
    const c = await cost(() => A.startSession('Budget start', 'first [[write a.txt 1]]'));
    assert.equal(A.view().session.running, true);
    await until(() => A.view().timings?.sendToFirstLineMs != null, 'Claude\'s first line');
    const t = A.view().timings;
    tc.diagnostic(`start with a prompt: ${t.gitProcesses} git processes, ${t.networkCommands} network, ${t.claudeStarts} Claude until the hand-over; ${c.git} git processes in all`);
    assert.ok(t.gitProcesses <= START_GIT_MAX, `${t.gitProcesses} git processes`);
    assert.equal(t.networkCommands, 2, 'the look and the push');
    assert.equal(t.claudeStarts, 1, 'the run only');
    assert.deepEqual([c.git, c.network, c.claude], [t.gitProcesses + 1, 2, 1], 'the whole call: local.json saved after the hand-over');
    assert.equal(t.preStarted, true, 'the held Claude ran it');
    g.open();
    await A.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[1], 'budget-start')).log), ['prompt/karl', 'reply/karl']);

    // Without a prompt: the look and the push.
    await B.init();
    const d = await cost(() => B.startSession('Budget bare'));
    tc.diagnostic(`start without a prompt: ${d.git} git processes, ${d.network} network, ${d.claude} Claude`);
    assert.ok(d.git <= START_GIT_MAX + 1, `${d.git} git processes`);
    assert.equal(d.network, 2);
    assert.equal(d.claude, 0);
    assert.equal(B.view().session.step.inStep, true);
  } finally { await w.close(); }
});

// The budget of a Pass, from the call to its answer: one fetch of the session's data and code
// branches (with the data worktree's reset and clean), one rev-parse for where the folder, the
// data and the remote code branch are, the folder's status, and the pass shared from what was
// just fetched (add, commit, push, and the new data head).
const PASS_GIT_MAX = 9;
test('the budget: a pass makes 2 network commands and at most 9 git processes', async (tc) => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Pass budget');
    await prompt(A, 'first [[write a.txt 1]]');
    const c = await cost(() => A.pass('tobias', 'yours'));
    tc.diagnostic(`pass: ${c.git} git processes, ${c.network} network, ${c.claude} Claude`);
    assert.ok(c.git <= PASS_GIT_MAX, `${c.git} git processes`);
    assert.equal(c.network, 2, 'one fetch of the session and its code branch, the push of the pass');
    assert.equal(c.claude, 0);
    await B.tick();
    assert.equal(B.view().session.iAmHolder, true);
    assert.equal((await refresh(w.world.clones[1], id)).log.at(-1).kind, 'pass');
  } finally { await w.close(); }
});

// Runs fn once, just before the next change() of the engine (the data update of an action).
function beforeChange(engine, fn) {
  const change = engine.change;
  engine.change = async function (...args) {
    engine.change = change;
    await fn();
    return change.apply(this, args);
  };
}

test('a pass that loses the race for the data branch is made again on what is there: it lands after the other change, or is refused when that change was a prompt', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const [, rootB] = w.world.clones;
    const id = await startAll(w, 'Pass race');
    // Between the pass's read and its push, Tobias asks for control from his copy.
    beforeChange(A, () => update(rootB, id, (s) => rules.request(s, 'tobias', w.now()), { author: { id: 'tobias', name: 'Tobias' } }));
    await A.pass('tobias', 'yours');
    // The pass sits on Tobias's request: nothing of it was pushed over.
    const authors = (await git(w.world.remote, ['log', '-2', '--format=%an', `conflab-data/${id}`])).stdout.trim().split('\n');
    assert.deepEqual(authors, ['Karl', 'Tobias']);
    assert.equal((await refresh(rootB, id)).log.at(-1).kind, 'pass');
    await B.tick();
    assert.equal(B.view().session.iAmHolder, true);

    // Now a prompt is sent from elsewhere between Tobias's read and his push: the pass is refused,
    // and nothing of it is on the remote.
    beforeChange(B, () => update(w.world.clones[0], id, (s) => rules.prompt(s, 'tobias', 'sent elsewhere', w.now(), B.copy), { author: { id: 'tobias', name: 'Tobias' } }));
    await assert.rejects(B.pass('karl', 'back'), { code: 'not-allowed' });
    const after = (await refresh(rootB, id)).log;
    assert.equal(after.at(-1).kind, 'prompt');
    assert.equal(after.filter((e) => e.kind === 'pass').length, 1);
  } finally { await w.close(); }
});

test('a pass is refused while the remote code branch is not where this copy thinks it is, and nothing is shared', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const [rootA] = w.world.clones;
    const id = await startAll(w, 'Pass outside');
    const other = await outsideCommit(w, id, { 'outside.txt': 'from the website' });
    await assert.rejects(A.pass('tobias', 'yours'), { code: 'conflict' });
    assert.equal(A.view().session.iAmHolder, true);
    assert.equal((await refresh(rootA, id)).log.filter((e) => e.kind === 'pass').length, 0);
    assert.equal((await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim(), other);
  } finally { await w.close(); }
});

test('a pass refused because the session code was replaced or removed on the remote says so, never "wait a moment"; the command it gives for a removed one puts it back', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const [rootA] = w.world.clones;
    const id = await startAll(w, 'Pass replaced');
    await prompt(A, 'seed [[write a.txt 1]]');
    const seeded = await tip(w, id);
    const [older] = await parentsOf(w.world.remote, seeded);
    // Replaced: what is there now does not include the session's code.
    await outsideCommit(w, id, { 'x.txt': 'x' }, { parent: older });
    await A.tick();
    await assert.rejects(A.pass('tobias', ''), (err) => err.code === 'conflict' && !/Wait a moment/.test(err.message)
      && /Someone replaced the session's code in the shared repository \(conflab\/pass-replaced\) from outside Conflab.*Waiting will not help/.test(err.message));
    // Removed: the message gives the command that puts it back, and it does.
    await git(w.world.remote, ['update-ref', '-d', `refs/heads/conflab/${id}`]);
    let said = '';
    await assert.rejects(A.pass('tobias', ''), (err) => { said = err.message; return err.code === 'conflict'; });
    assert.doesNotMatch(said, /Wait a moment/);
    assert.match(said, /^The session's code was removed from the shared repository \(conflab\/pass-replaced is not there any more\), so waiting will not help\./);
    const [command] = [...said.matchAll(/"(git [^"]+)"/g)].map((m) => m[1]);
    assert.equal(command, `git push origin ${seeded}:refs/heads/conflab/${id}`);
    await git(rootA, command.split(' ').slice(1));
    await A.pass('tobias', 'yours');
    assert.equal(A.view().session.iAmHolder, false);
  } finally { await w.close(); }
});

test('the sign-in check: skipped within five minutes of one that passed; made again when older, after a failed one, and after a run that met a sign-in problem', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl'], { monotonic: mono });
  try {
    const [A] = w.engines;
    await startAll(w, 'Fresh');
    const env = w.envs[0];
    const claudeStarts = async (text) => (await cost(() => prompt(A, text))).claude;
    mono.advance(299000);
    assert.equal(await claudeStarts('fresh'), 1, 'checked 299 s ago: not again');
    mono.advance(301000);
    assert.equal(await claudeStarts('older'), 2, 'older than five minutes: checked again');
    assert.equal(await claudeStarts('just checked'), 1);

    mono.advance(301000);
    env.FAKE_CLAUDE_AUTH_EXIT = '1';
    await assert.rejects(A.sendPrompt('not signed in'), { code: 'claude-sign-in' });
    delete env.FAKE_CLAUDE_AUTH_EXIT;
    assert.equal(await claudeStarts('after a failed check'), 2, 'a failed check is never fresh');

    // A run that reports an API key at its first line: the next prompt checks again.
    await prompt(A, 'key [[apikey apiKeyHelper]]');
    assert.equal(lastItem(A).kind, 'reply');
    assert.equal(lastItem(A).error, NOT_RUN_HERE);
    assert.match(A.view().claudeProblem, /API account/);
    assert.equal(await claudeStarts('after a sign-in problem'), 2);
    assert.equal(A.view().claudeProblem, null);

    // A clock that jumps back does not make an old check fresh.
    mono.advance(301000);
    w.now.advance(-3600000);
    assert.equal(await claudeStarts('wall clock turned back'), 2);
    // Fresh only while both clocks say so: a monotonic clock that stood still while the computer
    // slept, and a wall clock turned back within the five minutes, both check again.
    assert.equal(await claudeStarts('just checked again'), 1);
    w.now.advance(360000);
    assert.equal(await claudeStarts('six minutes by the wall clock, none by the monotonic one'), 2);
    mono.advance(1000);
    w.now.advance(-3600000);
    assert.equal(await claudeStarts('wall clock turned back a second after a check'), 2);
  } finally { await w.close(); }
});

test('control passed away just before I send (my copy of the session is stale): refused, nothing logged, no run', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Stale');
    // Karl passes control from another Conflab: this one has not seen it yet.
    await update(w.world.clones[1], id, (s) => rules.pass(s, 'karl', 'tobias', '', s.state.codeCommit, w.now()), { author: { id: 'karl', name: 'Karl' } });
    assert.equal(A.view().session.iAmHolder, true, 'not seen yet');
    await assert.rejects(A.sendPrompt('too late'), { code: 'not-allowed', message: 'You do not have control.' });
    assert.equal(A.view().session.iAmHolder, false, 'the page now shows who has control');
    assert.equal(A.view().session.sending, null);
    assert.equal(runs(w.logs[0]).length, 0);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['pass/undefined']);
    await B.tick();
    await prompt(B, 'mine now');
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['pass/undefined', 'prompt/tobias', 'reply/tobias']);
  } finally { await w.close(); }
});

test('a stale holder racing the new holder, each seeing control as theirs: the new holder\'s prompt is logged, the stale one is refused as before', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Both mine');
    await update(w.world.clones[1], id, (s) => rules.pass(s, 'karl', 'tobias', '', s.state.codeCommit, w.now()), { author: { id: 'karl', name: 'Karl' } });
    await B.tick();
    assert.equal(A.view().session.iAmHolder, true);
    assert.equal(B.view().session.iAmHolder, true);
    const gates = [gate(w, 0, 'ga'), gate(w, 1, 'gb')];
    const sent = await Promise.allSettled([A.sendPrompt('from Karl'), B.sendPrompt('from Tobias')]);
    assert.deepEqual(sent.map((r) => r.status), ['rejected', 'fulfilled']);
    assert.equal(sent[0].reason.message, 'You do not have control.');
    for (const g of gates) g.open();
    for (const e of w.engines) await e.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['pass/undefined', 'prompt/tobias', 'reply/tobias']);
    assert.deepEqual([runs(w.logs[0]).length, runs(w.logs[1]).length], [0, 1]);
  } finally { await w.close(); }
});

test('the code moved just before I send: the prompt is checked again against it, and refused while this folder is behind', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Moved');
    const moved = await moveCode(w.world.clones[1], id, 'elsewhere.txt');
    await assert.rejects(A.sendPrompt('on old code'), { code: 'not-allowed', message: 'Your copy of the code is not in step with the session yet.' });
    assert.equal(A.view().session.commit, moved.slice(0, 7), 'the page shows the moved code');
    assert.equal(runs(w.logs[0]).length, 0);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), []);
    await A.tick();
    await prompt(A, 'on new code');
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});

test('control went away and came back just before I send: the stale prompt needs confirmation in the new stint', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Back');
    const times = claudeTimes(w, 0);
    const karl = { id: 'karl', name: 'Karl' };
    await update(w.world.clones[1], id, (s) => rules.pass(s, 'karl', 'tobias', '', s.state.codeCommit, w.now()), { author: karl });
    await update(w.world.clones[1], id, (s) => rules.pass(s, 'tobias', 'karl', '', s.state.codeCommit, w.now()), { author: { id: 'tobias', name: 'Tobias' } });
    assert.equal(A.view().session.stint, 1);
    await assert.rejects(A.sendPrompt('still mine'), { code: 'session-changed' });
    await A.idle();
    assert.deepEqual(runInputs(times), []);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['pass/undefined', 'pass/undefined']);
    assert.equal(A.view().session.stint, 3);
    await prompt(A, 'confirmed');
    assert.equal(runs(w.logs[0]).length, 1);
    assert.equal(runInputs(times).length, 1);
    assert.equal(items(A).at(-2).text, 'confirmed');
  } finally { await w.close(); }
});

test('the page sees the send from the first instant: checking, sharing, starting, then a run waiting for Claude\'s first line', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Phases');
    const seen = [];
    A.on('change', (v) => {
      const s = v.session;
      const at = s?.sending ? `sending:${s.sending.phase}:${s.sending.text}` : s?.running ? `running:${s.starting ? 'starting' : 'started'}` : 'idle';
      if (seen.at(-1) !== at) seen.push(at);
    });
    const g = gate(w, 0);
    const sending = A.sendPrompt('hello there');
    assert.deepEqual(A.view().session.sending, { text: 'hello there', phase: 'checking' }, 'at once, before any git work');
    assert.equal(A.view().session.canPrompt, false);
    await sending;
    await until(() => !A.view().session.starting, 'Claude\'s first line');
    g.open();
    await A.idle();
    assert.deepEqual(seen.slice(0, 5), [
      'sending:checking:hello there', 'sending:sharing:hello there', 'sending:starting:hello there',
      'running:starting', 'running:started',
    ]);
    assert.equal(A.view().session.sending, null);
    assert.equal(A.view().session.starting, false);

    // A send that fails clears it too.
    await assert.rejects(B.sendPrompt('not mine'));
    assert.equal(B.view().session.sending, null);
  } finally { await w.close(); }
});

test('timings of the last prompt: numbers only, on this computer only', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Timings');
    assert.equal(A.view().timings, null, 'none before a prompt');
    await prompt(A, 'time me');
    const t = A.view().timings;
    assert.deepEqual(Object.keys(t).sort(), [
      'checksMs', 'claudeStarts', 'gitProcesses', 'handedToFirstLineMs', 'networkCommands', 'preStarted', 'queueMs', 'sendToFirstLineMs', 'shareMs',
    ]);
    const { preStarted, ...counts } = t;
    assert.equal(preStarted, true);
    for (const [k, v] of Object.entries(counts)) assert.ok(Number.isInteger(v) && v >= 0, `${k}: ${v}`);
    assert.ok(t.sendToFirstLineMs >= t.handedToFirstLineMs);
    assert.equal(w.engines[1].view().timings, null, 'not on the other computer');
    assert.ok(!(await dataText(w.world.clones[0], id)).includes('sendToFirstLineMs'), 'not on the data branch');
  } finally { await w.close(); }
});

// ---- a failed or lost data push does not cost the next prompt its held Claude (final fix wave)

// The timings of A's prompt `text`, counted up to Claude's first line, its run held at a gate.
// Read from the run of `text`: the page keeps showing the timings of the prompt before until then.
async function timedPrompt(w, A, text, gateName) {
  const g = gate(w, 0, gateName);
  const c = await cost(() => A.sendPrompt(text));
  await until(() => A.run?.text === text && A.run.timings?.sendToFirstLineMs != null, 'Claude\'s first line');
  const t = { ...A.run.timings };
  assert.deepEqual(A.view().timings, t);
  g.open();
  await A.idle();
  return { c, t };
}

test('a data push of mine that loses a race (the save of a reply): my next prompt is back to the budget, with the held Claude', async (tc) => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Lost save');
    const g = gate(w, 0, 'g0');
    await A.sendPrompt('first [[write a.txt 1]]');
    hook.lose();
    g.open();
    await A.idle();
    assert.equal(hook.lost(), true, 'the save\'s data push lost once');

    // (The shared log is read only at the end: a read in this process would itself count as a fetch.)
    const { c, t } = await timedPrompt(w, A, 'second [[write b.txt 2]]', 'g1');
    tc.diagnostic(`next prompt: ${c.git} git, ${c.network} network, ${c.claude} Claude`);
    assert.ok(c.git <= PROMPT_GIT_MAX, `${c.git} git processes`);
    assert.equal(c.network, 1);
    assert.equal(c.claude, 1);
    assert.equal(t.preStarted, true);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl', 'prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});

test('a prompt whose own push loses a race: 2 Claude starts and 3 network commands for it; the next prompt is back to the budget', async (tc) => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Lost prompt');
    await prompt(A, 'warm up');
    hook.lose();
    const lost = await timedPrompt(w, A, 'raced [[write r.txt 1]]', 'g0');
    assert.equal(hook.lost(), true);
    tc.diagnostic(`the prompt that lost: ${JSON.stringify(lost.t)}`);
    // Its first, unfetched round lost: the fetched round shared it, so the held Claude was not used.
    assert.equal(lost.t.claudeStarts, 2);
    assert.equal(lost.t.networkCommands, 3, 'the lost push, the fetch, the push');
    assert.equal(lost.t.preStarted, false);

    const { c, t } = await timedPrompt(w, A, 'after [[write s.txt 2]]', 'g1');
    tc.diagnostic(`next prompt: ${c.git} git, ${c.network} network, ${c.claude} Claude`);
    assert.ok(c.git <= PROMPT_GIT_MAX);
    assert.deepEqual([c.network, c.claude, t.preStarted], [1, 1, true]);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log).slice(-4), ['prompt/karl', 'reply/karl', 'prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});

test('a prompt sent while the data folder is not known to be in step (after a failed push): one Claude, started the normal way', async (tc) => {
  const w = await setup(['Karl']);
  const hook = dataHook(w);
  try {
    const [A] = w.engines;
    await startAll(w, 'After a failure');
    await prompt(A, 'warm up');
    hook.refuse();
    await assert.rejects(A.sendPrompt('refused'), { code: 'git' });
    fs.rmSync(path.join(w.world.remote, 'refuse-data'));
    await A.tick();
    const times = claudeTimes(w, 0);
    const { c, t } = await timedPrompt(w, A, 'after the failure', 'g0');
    tc.diagnostic(`${c.git} git, ${c.network} network, ${c.claude} Claude`);
    assert.equal(c.claude, 1, 'one Claude start');
    assert.equal(t.preStarted, false);
    assert.equal(c.network, 2, 'the fetch, then the push');
    assert.deepEqual(runStarts(times).map((s) => s.format), ['text'], 'started after the share, not held');

    const next = await timedPrompt(w, A, 'and the one after', 'g1');
    assert.deepEqual([next.c.network, next.c.claude, next.t.preStarted], [1, 1, true]);
  } finally { await w.close(); }
});

test('a prompt sent from a stale view of control refreshes the session and waits for a fresh send', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Back to me');
    const by = (who) => ({ author: { id: who, name: who } });
    await update(w.world.clones[1], id, (s) => rules.pass(s, 'karl', 'tobias', '', s.state.codeCommit, w.now()), by('karl'));
    await A.tick();
    assert.equal(A.view().session.iAmHolder, false);
    await update(w.world.clones[1], id, (s) => rules.pass(s, 'tobias', 'karl', '', s.state.codeCommit, w.now()), by('tobias'));
    const times = claudeTimes(w, 0);
    const stale = await cost(() => assert.rejects(A.sendPrompt('stale'), { code: 'session-changed' }));
    assert.deepEqual([stale.claude, stale.network], [0, 1]);
    assert.equal(A.view().session.iAmHolder, true);
    const { t } = await timedPrompt(w, A, 'mine again', 'g0');
    assert.deepEqual([t.claudeStarts, t.networkCommands, t.preStarted], [1, 1, true]);
    assert.deepEqual(runStarts(times).map((s) => s.format), ['stream-json']);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log).slice(-2), ['prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});

// ---- the poll tick does not hold up a prompt (plan 2026-12-17, Task 2) --------------------

// Holds engine `e`'s next look at the remote (Engine.remoteLook) open until release(); the look
// itself is made at once, so what it returns is what the remote had then. `result` replaces it.
function holdLook(e, { result } = {}) {
  const real = e.remoteLook;
  let release;
  const held = new Promise((r) => { release = r; });
  const state = { started: false, release: () => release() };
  e.remoteLook = async function (...args) {
    e.remoteLook = real;
    const found = result ? null : await real.apply(this, args);
    state.started = true;
    await held;
    if (result) return result();
    return found;
  };
  return state;
}

const TICK_GIT_MAX = 4;
test('an idle tick as holder: at most 4 git processes, 1 of them network, each local question asked once', async (tc) => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Idle ticks');
    // Every SESSION_LIST_EVERY-th round also lists the sessions: those are left out here.
    const idleTick = async (e) => {
      while ((e.rounds + 1) % 5 === 0) await e.tick();
      return cost(() => e.tick());
    };
    for (let i = 0; i < 3; i++) {
      const c = await idleTick(A);
      tc.diagnostic(`holder: ${c.git} git processes, ${c.network} network`);
      assert.ok(c.git <= TICK_GIT_MAX, `${c.git} git processes`);
      assert.equal(c.network, 1);
      assert.equal(c.claude, 0);
    }
    const b = await idleTick(B);
    tc.diagnostic(`not holder: ${b.git} git processes, ${b.network} network`);
    assert.equal(b.network, 1);
    while ((A.rounds + 1) % 5 === 0) await A.tick();
    const lines = await gitTrace(w.world.base, () => A.tick());
    assert.equal(lines.filter((l) => / symbolic-ref /.test(l)).length, 1, lines.join('\n'));
    assert.equal(lines.filter((l) => / rev-parse HEAD/.test(l)).length, 1, lines.join('\n'));
  } finally { await w.close(); }
});

test('a prompt sent while a tick waits for the remote is shared before that look returns; the look is then dropped', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Held tick');
    const look = holdLook(A);
    const ticking = A.tick();
    await until(() => look.started, 'the tick\'s look');
    const g = gate(w, 0);
    await A.sendPrompt('while the tick waits');
    assert.deepEqual(kinds((await refresh(w.world.clones[1], id)).log), ['prompt/karl'], 'shared while the look is still open');
    // The look saw the data branch before the prompt: applying it now would read the session again.
    const c = await cost(async () => {
      look.release();
      await ticking;
    });
    assert.deepEqual([c.git, c.network], [0, 0], 'dropped: nothing more was run');
    g.open();
    await A.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[1], id)).log), ['prompt/karl', 'reply/karl']);
  } finally { await w.close(); }
});

test('a tick\'s look that comes back after the session changed, or after a newer tick, is not applied', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    await startAll(w, 'First');
    const offline = () => { throw new ConflabError('offline', 'Cannot reach the shared repository.'); };

    // The session changed meanwhile.
    let look = holdLook(A, { result: offline });
    let ticking = A.tick();
    await until(() => look.started, 'the tick\'s look');
    await A.startSession('Second');
    look.release();
    await ticking;
    assert.equal(A.view().offline, false, 'the old session\'s look was dropped');
    assert.equal(A.view().session.id, 'second');

    // A newer tick finished first.
    look = holdLook(A, { result: offline });
    ticking = A.tick();
    await until(() => look.started, 'the tick\'s look');
    await A.tick();
    look.release();
    await ticking;
    assert.equal(A.view().offline, false, 'the older look was dropped');

    // Closed meanwhile.
    look = holdLook(A, { result: offline });
    ticking = A.tick();
    await until(() => look.started, 'the tick\'s look');
    A.close();
    look.release();
    await ticking;
    assert.equal(A.view().offline, false, 'dropped after close');

    // A look that is not stale is applied as before.
    const B = w.engine(0);
    await B.init();
    look = holdLook(B, { result: offline });
    ticking = B.tick();
    await until(() => look.started, 'the tick\'s look');
    look.release();
    await ticking;
    assert.equal(B.view().offline, true);
  } finally { await w.close(); }
});

test('a tick whose look came back before close(), but whose body was still queued behind an action, does nothing once closed', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    await startAll(w, 'Closed in the queue');
    let release;
    const blocker = A.enqueue(() => new Promise((r) => { release = r; }));
    const real = A.lookAtRemote;
    let looked = false;
    A.lookAtRemote = async function (...args) {
      const look = await real.apply(this, args);
      looked = true;
      return look;
    };
    const rounds = A.rounds;
    const ticking = A.tick();
    await until(() => looked, 'the tick\'s look');
    await new Promise((r) => setImmediate(r));
    A.close();
    const c = await cost(async () => {
      release();
      await blocker;
      await ticking;
    });
    assert.equal(A.rounds, rounds, 'the queued body did not run');
    assert.deepEqual([c.git, c.network], [0, 0]);
  } finally { await w.close(); }
});

test('a tick that falls due while a send is in progress or waiting is skipped, not queued in front of it', async () => {
  const w = await setup();
  try {
    const [A] = w.engines;
    await startAll(w, 'Skipped tick');
    let looks = 0;
    const real = A.remoteLook;
    A.remoteLook = function (...args) { looks += 1; return real.apply(this, args); };
    const g = gate(w, 0);
    const sending = A.sendPrompt('first');
    await A.tick();
    assert.equal(looks, 0, 'skipped');
    await sending;
    g.open();
    await A.idle();
    await A.tick();
    assert.equal(looks, 1, 'ticks again once the send has ended');
  } finally { await w.close(); }
});

const noSpace = () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });

test('a failure while Claude is made ready, before the push: nothing is shared and no Claude is started', async () => {
  const w = await setup(['Karl']);
  const realMkdtemp = fsp.mkdtemp;
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Not ready');
    const times = claudeTimes(w, 0);
    fsp.mkdtemp = async () => { fsp.mkdtemp = realMkdtemp; throw noSpace(); };
    await assert.rejects(A.sendPrompt('first'), /ENOSPC/);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), []);
    assert.deepEqual(runStarts(times), []);
    await prompt(A, 'second');
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl']);
  } finally {
    fsp.mkdtemp = realMkdtemp;
    await w.close();
  }
});

test('one Conflab: a prompt shared but never run is not blamed on another Conflab', async () => {
  const w = await setup();
  const realMkdtemp = fsp.mkdtemp;
  try {
    const [A] = w.engines;
    const id = await startAll(w, 'Alone');
    // A request moves the data branch without changing the stint. The held
    // Claude is discarded and starting it again after the push fails.
    await w.engines[1].request();
    let made = 0;
    fsp.mkdtemp = async (...args) => {
      made += 1;
      if (made < 2) return realMkdtemp(...args);
      fsp.mkdtemp = realMkdtemp;
      throw noSpace();
    };
    await assert.rejects(A.sendPrompt('first'), /ENOSPC/);
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log).slice(-1), ['prompt/karl'], 'shared');
    assert.equal(runs(w.logs[0]).length, 0);
    const second = await A.sendPrompt('second').then(() => null, (err) => err);
    assert.ok(second, 'refused while the first prompt still waits');
    assert.notEqual(second.code, 'running-elsewhere');
    assert.equal(second.message, 'Claude is still working on the last prompt.');
    await A.tick();
    await prompt(A, 'third');
    assert.equal(runs(w.logs[0]).length, 1);
  } finally {
    fsp.mkdtemp = realMkdtemp;
    await w.close();
  }
});

test('two different people sending at the same moment: the one in control runs, the other is refused as before', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    const id = await startAll(w, 'Both');
    const sent = await Promise.allSettled([A.sendPrompt('from Karl'), B.sendPrompt('from Tobias')]);
    assert.equal(sent[0].status, 'fulfilled');
    assert.equal(sent[1].status, 'rejected');
    assert.equal(sent[1].reason.code, 'not-allowed');
    assert.equal(sent[1].reason.message, 'You do not have control.');
    await A.idle();
    assert.deepEqual(kinds((await refresh(w.world.clones[0], id)).log), ['prompt/karl', 'reply/karl']);
    assert.equal(runs(w.logs[1]).length, 0);
  } finally { await w.close(); }
});

test('an unanswered prompt of mine from an older Conflab (no origin) is not ended by itself; Stop ends it', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Older');
    // Written as an older Conflab writes a prompt: no origin.
    await update(root, id, (s) => rules.prompt(s, 'karl', 'from an older Conflab', w.now()), { author: { id: 'karl', name: 'Karl' } });
    for (let i = 0; i < 3; i++) await A.tick();
    assert.deepEqual(kinds(items(A)), ['prompt/karl']);
    assert.equal(A.view().session.elsewhere, true);
    assert.equal(A.view().session.canPrompt, false);
    await assert.rejects(A.sendPrompt('mine'), { code: 'running-elsewhere' });
    // A prompt of mine from another copy that is gone: the same.
    await A.stop();
    assert.deepEqual(kinds(items(A)), ['prompt/karl', 'stopped/karl']);
    assert.deepEqual(kinds((await refresh(root, id)).log), ['prompt/karl', 'stopped/karl']);
    assert.equal(A.view().session.elsewhere, false);
    assert.equal(A.view().session.canPrompt, true);
    assert.equal(A.view().claudeProblem, null, 'stopping it by hand needs no notice');
    await A.stop();
    assert.deepEqual(kinds(items(A)), ['prompt/karl', 'stopped/karl'], 'a second Stop writes nothing');
    await update(root, id, (s) => rules.prompt(s, 'karl', 'from a copy that is gone', w.now(), 'f00d'), { author: { id: 'karl', name: 'Karl' } });
    await A.tick();
    assert.equal(A.view().session.elsewhere, true);
    await A.stop();
    assert.deepEqual(kinds(items(A)).slice(-2), ['prompt/karl', 'stopped/karl']);
  } finally { await w.close(); }
});

test('local edits block following until they are set aside', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Edits');
    await fsp.writeFile(path.join(w.world.clones[1], 'README.md'), '# mine\n');
    await prompt(A, 'turn [[write a.txt 1]]');
    await B.tick();
    assert.equal(B.view().session.step.reason, 'local-changes');
    assert.deepEqual(B.view().session.step.files, ['README.md']);
    await A.pass('tobias', '');
    await B.tick();
    assert.equal(B.view().session.iAmHolder, true);
    assert.equal(B.view().session.canPrompt, false);
    await assert.rejects(B.sendPrompt('hi'), { code: 'not-allowed' });
    await B.setAside();
    assert.equal(B.view().session.canPrompt, true);
    assert.equal(fs.readFileSync(path.join(w.world.clones[1], 'a.txt'), 'utf8'), '1');
  } finally { await w.close(); }
});

test('offline save: the reply waits in memory and is saved on a later tick', async () => {
  const w = await setup(['Karl']);
  try {
    const [A] = w.engines;
    const root = w.world.clones[0];
    const id = await startAll(w, 'Offline');
    const g = gate(w, 0);
    await A.sendPrompt('save me [[write o.txt 1]]');
    await until(() => runs(w.logs[0]).length === 1, 'the run');
    await git(root, ['remote', 'set-url', 'origin', path.join(w.world.base, 'missing.git')]);
    g.open();
    await A.idle();
    assert.match(A.view().notice, /Waiting to save the last reply/);
    assert.equal(A.view().session.canPrompt, false);
    await assert.rejects(A.sendPrompt('more'), { code: 'not-allowed' });
    await A.tick();
    assert.equal(A.view().offline, true);
    assert.equal(A.view().session.canPrompt, false);

    await git(root, ['remote', 'set-url', 'origin', w.world.remote]);
    await A.tick();
    assert.equal(A.view().offline, false);
    assert.equal(A.view().notice, null);
    assert.equal(lastItem(A).kind, 'reply');
    assert.deepEqual(lastItem(A).files, ['o.txt']);
    assert.equal(A.view().session.canPrompt, true);
    const onRemote = await git(w.world.remote, ['cat-file', '-e', `conflab/${id}:o.txt`], { allowFail: true });
    assert.equal(onRemote.code, 0);
  } finally { await w.close(); }
});

test('catch-up card after three replies, gone once seen', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Card');
    for (const n of [1, 2, 3]) await prompt(A, `turn ${n} [[write t${n}.txt ${n}]]`);
    await B.tick();
    const card = B.view().session.catchUp;
    assert.equal(card.count, 3);
    assert.equal(card.upTo, items(B).at(-1).seq);
    assert.deepEqual(card.people.map((p) => p.id), ['karl']);
    await B.markSeen(card.upTo);
    assert.equal(B.view().session.catchUp, null);
    assert.equal(B.view().session.lastSeenSeq, card.upTo);
    await B.markSeen(1);
    assert.equal(B.view().session.lastSeenSeq, card.upTo);
    // Never past the last entry, so later entries are not counted as seen.
    await B.markSeen(999999);
    assert.equal(B.view().session.lastSeenSeq, card.upTo);
    assert.equal((await loadLocal(w.world.clones[1])).sessions.card.lastSeenSeq, card.upTo);
  } finally { await w.close(); }
});

test('colours: a third person joining later gets 2; the first two keep theirs everywhere', async () => {
  const w = await setup(['Karl', 'Tobias', 'Ann']);
  try {
    const [A, B, C] = w.engines;
    await A.init();
    await A.startSession('Three');
    await B.init();
    await B.joinSession('three');
    w.now.advance(1000);
    await C.init();
    await C.joinSession('three');
    for (const e of w.engines) await e.tick();
    for (const e of w.engines) assert.deepEqual(colours(e), { karl: 0, tobias: 1, ann: 2 });
  } finally { await w.close(); }
});

test('an odd prompt reaches the others unchanged', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await startAll(w, 'Odd');
    let text = '-';
    while (text.length < 50000) text += '"quoted" \'single\' --flag\nline é 🙂 ';
    text += 'end';
    await prompt(A, text);
    await B.tick();
    const p = items(B).find((e) => e.kind === 'prompt');
    assert.equal(p.text, text);
    await assert.rejects(A.sendPrompt('   '), { code: 'bad-input' });
    await assert.rejects(A.sendPrompt('x'.repeat(100001)), { code: 'bad-input' });
  } finally { await w.close(); }
});

test('never on an API key: no key reaches Claude, and a key or unknown sign-in is not retried', async () => {
  const w = await setup(['Karl'], { env: { ANTHROPIC_API_KEY: 'sk-ant-test', anthropic_auth_token: 'x' } });
  try {
    const [A] = w.engines;
    await startAll(w, 'Keys');
    await prompt(A, 'plain');
    assert.deepEqual(runs(w.logs[0])[0].keyVars, []);
    assert.equal(A.view().auth, 'subscription');

    for (const [directive, code] of [['[[apikey apiKeyHelper]]', 'API account'], ['[[initnokey]]', 'did not say']]) {
      const before = runs(w.logs[0]).length;
      await prompt(A, `go ${directive}`);
      assert.equal(runs(w.logs[0]).length, before + 1);
      if (directive.includes('apikey')) assert.ok(argAfter(runs(w.logs[0]).at(-1).argv, '--resume'));
      // A blocked run's conversation is not kept: [[initnokey]] runs fresh, with the earlier
      // [[apikey]] prompt quoted in its history, which the fake does not obey.
      else assert.ok(runs(w.logs[0]).at(-1).stdin.includes('[[apikey apiKeyHelper]]'));
      const reply = lastItem(A);
      assert.equal(reply.kind, 'reply');
      assert.equal(reply.error, NOT_RUN_HERE);
      assert.ok(A.view().claudeProblem.includes(code), A.view().claudeProblem);
      assert.equal(A.view().session.iAmHolder, true);
      assert.equal(A.view().session.canPrompt, true);
    }
    assert.equal(A.view().auth, 'api-key');
    // A later run that works clears the problem. (The directives in the history before it
    // are not obeyed by the fake: it reads only the new prompt.)
    await prompt(A, 'plain again');
    assert.equal(argAfter(runs(w.logs[0]).at(-1).argv, '--resume'), null);
    assert.ok(runs(w.logs[0]).at(-1).stdin.includes('[[apikey apiKeyHelper]]'));
    assert.equal(lastItem(A).error, '');
    assert.equal(A.view().claudeProblem, null);
  } finally { await w.close(); }
});

test('the subscription is checked before a run unless the last check passed less than five minutes ago', async () => {
  const mono = monotonicClock();
  const w = await setup(['Karl'], { monotonic: mono });
  try {
    const [A] = w.engines;
    await startAll(w, 'Sub');
    const env = w.envs[0];
    // The check at start-up passed; once it is older than five minutes the next prompt checks again,
    // and after a failed check every prompt does.
    mono.advance(300001);
    const variants = [
      { FAKE_CLAUDE_AUTH: '{"authMethod":"api_key"}' },
      { FAKE_CLAUDE_AUTH_EXIT: '1' },
      { FAKE_CLAUDE_AUTH: 'not json' },
    ];
    for (const v of variants) {
      Object.assign(env, v);
      const before = items(A).length;
      await assert.rejects(A.sendPrompt('hello'), { code: 'claude-sign-in' });
      assert.ok(A.view().claudeProblem);
      await A.tick();
      assert.equal(items(A).length, before);
      for (const k of Object.keys(v)) delete env[k];
    }
    assert.equal(runs(w.logs[0]).length, 0);
    assert.ok(calls(w.logs[0]).length >= 3);
    await prompt(A, 'hello');
    assert.equal(runs(w.logs[0]).length, 1);
    assert.equal(lastItem(A).kind, 'reply');
    assert.equal(A.view().claudeProblem, null);
  } finally { await w.close(); }
});
