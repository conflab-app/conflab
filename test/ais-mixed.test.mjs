// A session where each person chooses their AI: the engine with the stand-ins for Claude and Codex.
// No sign-in is real, nothing here opens a browser or talks to a server.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { claudeStats } from '../src/claude.mjs';
import { codexStats } from '../src/codex.mjs';
import { ConflabError } from '../src/errors.mjs';
import { git, gitStats } from '../src/git.mjs';
import { liveRef } from '../src/live.mjs';
import { foldsNames } from '../src/names.mjs';
import { update } from '../src/store.mjs';
import {
  HERE, CODEX, WITH_CHATGPT, fakeChecker, lines, until, setup, start, choose, prompt, items, last, code, textOf, dataText,
} from './helpers/ais.mjs';

describe('a mixed session', WITH_CHATGPT, () => {
  test('two people on two AIs pass control both ways: each AI is told who wrote what, and never resumes the other', { timeout: 120000 }, async (t) => {
    const w = await setup(t);
    const [karl, tobias] = w.people;
    const [A, B] = w.engines;
    const id = await start(w);
    const v = await choose(B, 'chatgpt');
    assert.deepEqual([v.ai.tool, v.ai.problem, v.ai.chatgpt.ready, v.ai.chatgpt.found, v.ai.chatgpt.label], ['chatgpt', null, true, true, 'one@example.com']);
    assert.ok(v.models.length > 1 && v.models.every((m) => Object.keys(m).join() === 'id,name'));

    await prompt(A, 'one [[write a.txt one]]');
    await A.pass('tobias');
    await B.tick();
    await prompt(B, 'two [[write b.txt two]]');
    assert.equal(fs.readFileSync(path.join(tobias.root, 'b.txt'), 'utf8'), 'two');
    await prompt(B, 'three');
    await A.tick();
    const seen = items(A).filter((e) => ['prompt', 'reply'].includes(e.kind)).map((e) => [e.kind, e.by, e.tool]);
    assert.deepEqual(seen, [['prompt', 'karl', undefined], ['reply', 'karl', undefined],
      ...[1, 2].flatMap(() => [['prompt', 'tobias', 'chatgpt'], ['reply', 'tobias', 'chatgpt']])]);
    assert.deepEqual(last(B).error, '');
    assert.deepEqual(items(B).filter((e) => e.kind === 'reply').map((e) => e.files), [['a.txt'], ['b.txt'], []]);

    const turns = tobias.codex('turn/start');
    assert.match(textOf(turns[0]), /^Claude \(on Karl's turn\) replied:$/m);
    assert.equal(textOf(turns[1]), 'three', 'the same conversation goes on');
    assert.equal(tobias.codex('thread/resume').length, 1);
    const [{ developerInstructions: told, model }] = tobias.codex('thread/start');
    assert.equal(model, undefined);
    assert.match(told, /shared coding session called "Mixed"/);
    for (const word of [/network/, /search/, /private folders|on a port/, /\.git/, /Do not run git commit/]) assert.match(told, word);
    assert.equal(tobias.claude().length, 0);

    await B.pass('karl');
    await A.tick();
    await prompt(A, 'four');
    const run = karl.claude().at(-1);
    assert.equal(run.argv.includes('--resume'), false);
    assert.match(run.stdin, /^ChatGPT \(on Tobias's turn\) replied:$/m);
    assert.match(run.stdin, /^Claude \(on Karl's turn\) replied:$/m);
    assert.equal(lines(karl.logs.codex).length, 0);

    await A.pass('tobias');
    await B.tick();
    await prompt(B, 'five');
    assert.equal(tobias.codex('thread/resume').length, 1, 'a new stretch of control is a new conversation');
    assert.equal(await git(w.world.remote, ['rev-parse', 'refs/heads/conflab/mixed']).then((r) => r.code), 0);
    assert.match(await dataText(karl.root, id), /"tool": ?"chatgpt"/);
  });

  test('one person changes between the two: the conversation of the first is not resumed, its replies are told', { timeout: 120000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await prompt(A, 'one');
    await choose(A, 'chatgpt');
    await prompt(A, 'two');
    assert.match(textOf(karl.codex('turn/start')[0]), /^Claude \(on Karl's turn\) replied:$/m);
    await choose(A, 'claude');
    await prompt(A, 'three');
    assert.equal(karl.claude().at(-1).argv.includes('--resume'), false);
    assert.match(karl.claude().at(-1).stdin, /^ChatGPT \(on Karl's turn\) replied:$/m);
    await prompt(A, 'four');
    assert.equal(karl.claude().at(-1).argv.includes('--resume'), true);
    assert.equal(A.view().auth, 'subscription');
  });
});

describe('a key store that does not answer', WITH_CHATGPT, () => {
  const deaf = async (t, options) => {
    const w = await setup(t, ['Karl'], options);
    const [karl] = w.people;
    const works = karl.login.chatgpt.status;
    let answer;
    const silent = () => { karl.login.chatgpt.status = () => new Promise((resolve) => { answer = () => resolve(karl.login.status); }); };
    return { w, karl, A: w.engines[0], silent, works, answer: () => answer() };
  };
  const phase = (A) => A.view().session?.sending?.phase;

  test('Stop ends the wait, and the stopped prompt never runs', { timeout: 60000 }, async (t) => {
    const { w, karl, A, silent, works, answer } = await deaf(t);
    await start(w);
    await choose(A, 'chatgpt');
    silent();
    const sent = assert.rejects(A.sendPrompt('one'), code('stopped', /^Stopped\. Your prompt was not sent\.$/));
    await until(() => phase(A) === 'sign-in', 'the wait');
    await A.stop();
    await sent;
    answer();
    await A.idle();
    assert.deepEqual([items(A).length, A.view().session.sending, A.view().session.canPrompt], [0, null, true]);
    // Stopped twice, and one just before the answer.
    const again = assert.rejects(A.sendPrompt('two'), code('stopped'));
    await until(() => phase(A) === 'sign-in', 'the wait');
    answer();
    await Promise.all([A.stop(), A.stop()]);
    await again;
    await A.idle();
    assert.equal(karl.codex('turn/start').length, 0);
    karl.login.chatgpt.status = works;
    await prompt(A, 'three');
    assert.deepEqual([items(A).map((e) => e.kind), textOf(karl.codex('turn/start')[0])], [['prompt', 'reply'], 'three']);
  });

  for (const tool of ['claude', 'chatgpt']) {
    test(`the first prompt of a start, ${tool}: Stop leaves nothing behind, and the same start works after it`, { timeout: 60000 }, async (t) => {
      let ahead = 0;
      const { w, karl, A, silent, works } = await deaf(t, { engine: { monotonic: () => performance.now() + ahead } });
      await A.init();
      const branch = async () => (await git(karl.root, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
      const before = await branch();
      if (tool === 'chatgpt') {
        await choose(A, 'chatgpt');
        silent();
      } else {
        ahead += 400000;
        w.advance(400000);
        karl.env.FAKE_CLAUDE_AUTH_SLEEP = '60000';
      }
      assert.equal(A.view().startWaits, false);
      const started = assert.rejects(A.startSession('First', 'hello'), code('stopped', /^Stopped\. Your prompt was not sent\.$/));
      await until(() => A.view().startWaits, 'the wait');
      A.stopStart();
      await started;
      A.stopStart();      // with nothing to stop
      await A.idle();
      const v = A.view();
      assert.deepEqual([v.session, v.startWaits, await branch()], [null, false, before]);
      assert.equal((await git(w.world.remote, ['branch', '--list', 'conflab*'])).stdout.trim(), '');
      assert.equal(karl.codex('turn/start').length + karl.claude().length, 0);
      delete karl.env.FAKE_CLAUDE_AUTH_SLEEP;
      karl.login.chatgpt.status = works;
      await A.startSession('First', 'hello');
      await A.idle();
      assert.deepEqual(items(A).map((e) => [e.kind, e.error ?? '']), [['prompt', ''], ['reply', '']]);
    });
  }

  test('without Stop it ends by itself, and says what to look for; an answer that comes later is taken', { timeout: 60000 }, async (t) => {
    const { w, A, silent, answer } = await deaf(t);
    await start(w);
    await choose(A, 'chatgpt');
    A.gpt.readyMs = 300;
    silent();
    await assert.rejects(A.sendPrompt('one'), code('chatgpt-sign-in', /key store.*does not answer/));
    assert.match(A.view().ai.problem, /does not answer/);
    assert.equal(A.view().ai.chatgpt.ready, false);
    answer();
    await until(() => A.view().ai.problem === null, 'the answer');
  });
});

describe('the budget of a prompt', WITH_CHATGPT, () => {
  for (const tool of ['claude', 'chatgpt']) {
    test(`${tool}: at most 7 git processes, 1 network command, and one start of it alone`, { timeout: 120000 }, async (t) => {
      const w = await setup(t, ['Karl']);
      const [A] = w.engines;
      await start(w);
      await choose(A, tool);
      await prompt(A, 'warm up');
      const before = [gitStats(), claudeStats().started, codexStats().started];
      await A.sendPrompt('one');
      await until(() => A.timings && !A.view().session?.starting, 'its first line');
      const { gitProcesses, networkCommands, claudeStarts, codexStarts, preStarted } = A.view().timings;
      const cost = { git: gitProcesses, network: networkCommands, claude: claudeStats().started - before[1], codex: codexStats().started - before[2] };
      t.diagnostic(`${tool}: ${JSON.stringify(cost)}`);
      assert.ok(cost.git <= 7 && cost.network <= 1, JSON.stringify(cost));
      assert.deepEqual([cost.claude, cost.codex], tool === 'claude' ? [1, 0] : [0, 1]);
      assert.deepEqual([claudeStarts, codexStarts, preStarted], tool === 'claude' ? [1, undefined, true] : [0, 1, true]);
      await A.idle();
    });
  }

  test('a start with its first prompt on ChatGPT: at most 11 git processes, 2 network commands, one Codex', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await A.init();
    await choose(A, 'chatgpt');
    const before = [claudeStats().started, codexStats().started];
    await A.startSession('First', 'hello');
    const { gitProcesses, networkCommands, preStarted } = A.view().timings;
    t.diagnostic(JSON.stringify(A.view().timings));
    assert.ok(gitProcesses <= 11 + (foldsNames(karl.root ?? w.world.clones[0]) ? 1 : 0) && networkCommands <= 2, `${gitProcesses} git, ${networkCommands} network`);
    await A.idle();
    assert.deepEqual([claudeStats().started - before[0], codexStats().started - before[1], preStarted], [0, 1, true]);
    assert.deepEqual(items(A).map((e) => [e.kind, e.tool]), [['prompt', 'chatgpt'], ['reply', 'chatgpt']]);
    assert.equal(textOf(karl.codex('turn/start')[0]), 'hello');
  });
});

describe('a person who uses Claude', WITH_CHATGPT, () => {
  test('no Codex, no question to the app, and the arguments of Claude are what they were', { timeout: 60000 }, async (t) => {
    const w = await setup(t);
    const [karl] = w.people;
    const [A, B] = w.engines;
    const before = codexStats().started;
    await start(w);
    A.startPolling();
    await prompt(A, 'one');
    await A.setModel('opus');
    await prompt(A, 'two');
    await A.setTool('claude');
    await A.pass('tobias');
    assert.equal(codexStats().started, before);
    for (const p of w.people) assert.deepEqual([p.login.asked, fs.existsSync(p.login.home)], [[], false]);
    const { chatgpt } = A.view().ai;
    assert.deepEqual([chatgpt.offered, chatgpt.found, chatgpt.signedIn, chatgpt.ready], [true, null, false, false]);
    // The same prompts with no ChatGPT anywhere: a terminal.
    const plain = await setup(t, ['Karl'], { engine: { chatgpt: null } });
    const [C] = plain.engines;
    await start(plain);
    await prompt(C, 'one');
    await C.setModel('opus');
    await prompt(C, 'two');
    const shape = (p) => p.claude().map(({ argv, stdin }) => ({ stdin, argv: argv.map((a) => a.replace(/^.*(conflab-)[^/\\]+(.)system-prompt\.md$/, 'FILE').replace(/^[0-9a-f]{8}-[0-9a-f-]{27}$/, 'ID')) }));
    assert.deepEqual(shape(karl), shape(plain.people[0]));
    assert.equal(B.view().ai.tool, 'claude');
  });

  test('a push from the app is taken in, and asks nothing', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await A.init();
    for (const tell of karl.login.listeners) tell(karl.login.status);
    assert.equal(A.view().ai.chatgpt.label, 'one@example.com');
    A.focused();
    assert.deepEqual(karl.login.asked, []);
    A.close();
    assert.equal(karl.login.listeners.size, 0);
  });
});

describe('Claude\'s sign-in check beside ChatGPT', WITH_CHATGPT, () => {
  test('a prompt on ChatGPT does not wait for it, and the page in view again starts no Claude', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    const before = claudeStats().started;
    w.advance(60000);
    A.focused();
    assert.deepEqual([A.signInTask, claudeStats().started - before], [null, 0]);
    // One still going from when Claude was the choice.
    let answer;
    A.signInTask = new Promise((r) => { answer = r; });
    await A.sendPrompt('one');
    await A.runDone;
    assert.deepEqual([last(A).kind, last(A).error, karl.codex('turn/start').length], ['reply', '', 1]);
    answer();
    A.signInTask = null;
  });

  test('a check begun before the sign-in was done does not make a good one fail', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    const file = (name) => path.join(w.world.base, name);
    karl.env.FAKE_CLAUDE_AUTH_FILE = file('auth');
    fs.writeFileSync(file('auth'), '{"loggedIn":false,"authMethod":"none"}');
    await start(w);
    karl.env.FAKE_CLAUDE_LOGIN = file('answer');
    await A.startSignIn('claude');
    let answer;
    A.signInTask = new Promise((r) => { answer = r; }).then(() => { A.signInTask = null; return 'Not signed in.'; });
    fs.writeFileSync(file('auth'), '{"loggedIn":true,"authMethod":"claude.ai"}');
    fs.writeFileSync(file('answer'), '0');
    await A.claudeLogin.done;
    answer();
    await until(() => A.view().ai.claude.signIn.state !== 'waiting', 'the end');
    assert.deepEqual([A.view().ai.claude.signIn.state, A.view().ai.problem], ['idle', null]);
  });
});

describe('choosing', WITH_CHATGPT, () => {
  test('in every state: refused during a turn, waits behind a prompt being sent, kept over a restart', { timeout: 120000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await assert.rejects(A.setTool('chatgpt'), code('no-session'));
    await start(w);
    for (const bad of ['codex', null, 7, ['chatgpt']]) await assert.rejects(A.setTool(bad), code('bad-input'));

    const go = karl.gate('claude');
    const sent = A.sendPrompt('one');
    const during = assert.rejects(A.setTool('chatgpt'), code('not-allowed', /^Claude is still working on the last prompt\.$/));
    await sent;
    await during;
    await assert.rejects(A.signOut(), code('not-allowed', /^Claude is still working/));
    await A.setTool('claude');      // "look again" is not a change
    go();
    await A.idle();
    assert.deepEqual([last(A).kind, last(A).tool], ['reply', undefined]);

    await choose(A, 'chatgpt');
    const goOn = karl.gate('codex');
    await A.sendPrompt('two');
    await assert.rejects(A.setTool('claude'), code('not-allowed', /^ChatGPT is still working on the last prompt\.$/));
    await A.setTool('chatgpt');
    goOn();
    await A.idle();
    assert.equal(last(A).tool, 'chatgpt');

    // With a session open, and somebody else in control or not: only the next prompt is touched.
    A.close();
    await A.idle();
    const claudes = claudeStats().started;
    const again = karl.open();
    await again.init();
    assert.equal(again.view().ai.tool, 'chatgpt');
    const { problem, chatgpt } = again.view().ai;
    assert.deepEqual([problem, chatgpt.ready, chatgpt.known], [null, false, false], 'not known yet');
    again.startPolling();
    await again.gpt.looking;
    assert.deepEqual([again.view().ai.chatgpt.ready, again.view().ai.chatgpt.known], [true, true]);
    assert.equal(claudeStats().started, claudes, 'Claude is not looked at');
    assert.equal(again.view().ai.claude.found, null);
    await again.setTool('claude');
    assert.deepEqual([again.view().ai.claude.found, again.view().ai.claude.ready], [true, true]);
  });

  test('a held start of the other AI is never given the prompt', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await A.gpt.look();
    // The queue keeps a choice out of a send; this is the check behind it.
    const { holdStart } = A;
    A.holdStart = async (...args) => {
      const held = await holdStart.apply(A, args);
      A.local.tool = 'chatgpt';
      return held;
    };
    await prompt(A, 'one');
    assert.equal(karl.claude().filter((c) => c.stdin).length, 0);
    assert.equal(karl.codex('turn/start').length, 1);
    assert.equal(last(A).tool, 'chatgpt');
  });

  test('a model for each AI', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    assert.deepEqual(A.view().models.map((m) => m.name), ['Opus', 'Sonnet', 'Haiku', 'Fable']);
    await A.setModel('haiku');
    const v = await choose(A, 'chatgpt');
    assert.equal(v.model, null);
    for (const bad of ['haiku', 'gpt-x', 7]) await assert.rejects(A.setModel(bad), code('bad-input'));
    const { id } = v.models[1];
    assert.equal((await A.setModel(id)).model, id);
    await prompt(A, 'one');
    assert.equal(karl.codex('thread/start')[0].model, id);
    // Back to the default: Codex keeps the model of a conversation unless it is told another.
    await A.setModel(null);
    await prompt(A, 'two');
    assert.equal(karl.codex('thread/resume')[0].model, 'gpt-6.3-astra');
    await A.setModel(id);
    assert.equal((await choose(A, 'claude')).model, 'haiku');
    assert.deepEqual([A.local.model, A.local.chatgptModel], ['haiku', id]);
    // One that Codex no longer lists is not asked for.
    A.local.chatgptModel = 'gone';
    assert.equal((await choose(A, 'chatgpt')).model, null);
  });

  test('looked for once at a time, and again on request', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl'], { env: { CONFLAB_CODEX: path.join(HERE, 'no-codex') } });
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    const before = codexStats().started;
    await Promise.all([A.setTool('chatgpt'), A.setTool('chatgpt'), A.setTool('chatgpt')]);
    await A.gpt.looking;
    assert.ok(karl.login.asked.length < 3);
    assert.equal(A.view().ai.chatgpt.found, false);
    assert.match(A.view().ai.problem, /not a program that can be run/);
    await assert.rejects(A.sendPrompt('one'), code('codex-not-found'));
    karl.env.CONFLAB_CODEX = CODEX;
    const v = await choose(A, 'chatgpt');
    assert.deepEqual([v.ai.chatgpt.found, v.ai.problem, codexStats().started - before], [true, null, 1]);
  });

  test('where ChatGPT is not offered: a terminal, a computer with no safe place', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl'], { login: { status: { signedIn: false, unavailable: true } } });
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    const v = await choose(A, 'chatgpt');
    assert.equal(v.ai.chatgpt.offered, false);
    assert.match(v.ai.chatgpt.why, /no safe place/);
    assert.equal(v.ai.problem, v.ai.chatgpt.why);
    await assert.rejects(A.startSignIn('chatgpt'), code('not-allowed', /no safe place/));
    A.close();
    await A.idle();
    // The same project from a terminal: the choice stays, and says why nothing runs.
    const terminal = karl.open({ chatgpt: null });
    await terminal.init();
    terminal.startPolling();
    assert.deepEqual([terminal.view().ai.tool, terminal.view().ai.chatgpt.offered], ['chatgpt', false]);
    await assert.rejects(terminal.sendPrompt('one'), code('chatgpt-sign-in', /needs the Conflab app/));
    await terminal.setTool('claude');
    await assert.rejects(terminal.setTool('chatgpt'), code('not-allowed', /needs the Conflab app/));
    await assert.rejects(terminal.signOut(), code('not-allowed'));
    await prompt(terminal, 'one');
    assert.equal(last(terminal).error, '');
  });
});

describe('on Windows, where ChatGPT needs a check of the computer first', () => {
  // As on a computer that was not checked, unless the test says so. On a real Windows it is seen by itself.
  const windows = (checker = fakeChecker()) => ({ engine: { checker, ...(process.platform === 'win32' ? {} : { platform: 'win32' }) } });
  const PASSED = { passed: true, why: null, result: 'PASSED', pass: 'this computer' };
  const mine = (e) => e.view().ai.chatgpt;

  test('a sign-in from before is said and can be ended, before any check and whichever AI is chosen', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl'], windows());
    const [karl] = w.people;
    const [A] = w.engines;
    const { login } = karl;
    login.status = { ...login.status, accounts: [...login.status.accounts, { key: 'k2', label: 'two@example.com', active: false, signedIn: true }] };
    login.chatgpt.signOut = async ({ account }) => {
      login.asked.push(['signOut', account]);
      const accounts = login.status.accounts.filter((a) => a.key !== account);
      login.status = accounts.length ? { ...login.status, accounts } : login.out;
      return { revoked: true };
    };
    await A.init();
    A.startPolling();
    await until(() => mine(A).kept, 'the sign-in from before');
    assert.deepEqual([A.view().ai.tool, mine(A).offered, mine(A).ready, mine(A).check.state, A.gpt.models], ['claude', false, false, 'needed', []]);
    await assert.rejects(A.startSignIn('chatgpt', 'k1'), code('not-allowed', /has to check this computer/));
    const out = (await A.signOut()).ai.chatgpt;
    assert.deepEqual([out.kept, out.offered, out.signOutNote], [false, false, null]);
    assert.deepEqual(login.asked, ['status', ['signOut', 'k1'], ['signOut', 'k2'], 'status'], 'every account, and no token was asked for');
    assert.equal(lines(karl.logs.codex).length, 0);
  });

  test('one that cannot be read can be ended too', async (t) => {
    for (const status of [new ConflabError('safe-place-busy', 'Busy.'), { signedIn: false, unavailable: true }, { signedIn: false, label: null, needsSignIn: true, planUse: false, accounts: [] }]) {
      const w = await setup(t, ['Karl'], windows());
      const [A] = w.engines;
      w.people[0].login.status = status;
      await A.init();
      await A.gpt.look();
      assert.equal(mine(A).kept, true);
      assert.equal((await A.signOut()).ai.chatgpt.kept, false);
    }
  });

  test('wherever ChatGPT could be started nothing is, until the check: opening, models, a prompt, a start, an outside chat', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl'], windows());
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await A.setTool('chatgpt');
    await A.gpt.look();
    A.focused();
    assert.deepEqual([A.view().ai.tool, A.view().models, A.view().ai.problem], ['chatgpt', [], mine(A).why]);
    const { id, items: had } = A.view().session;
    const no = code('chatgpt-sign-in', /has to check this computer.*Use Claude/);
    await assert.rejects(A.sendPrompt('one'), no);
    await assert.rejects(A.readOutside({ sessionId: id, text: 'We decided to use tabs.' }), no);
    assert.equal(A.view().session.items.length, had.length, 'nothing was shared');
    const { firstPrompt } = await A.startSession('Another', 'two');
    assert.deepEqual([firstPrompt.ok, firstPrompt.code], [false, 'chatgpt-sign-in']);
    assert.deepEqual([lines(karl.logs.codex), karl.claude()], [[], []], 'no program was started');
    assert.ok(karl.login.asked.every((a) => a === 'status'), 'no token was asked for');
    await A.setTool('claude');
    await prompt(A, 'one');
    assert.equal(last(A).error, '');
  });

  test('the check: how far it is, a no with its result, then a pass that is kept; after it a prompt and an outside chat', { timeout: 60000 }, async (t) => {
    const checker = fakeChecker();
    const w = await setup(t, ['Karl'], windows(checker));
    const [karl] = w.people;
    const [A] = w.engines;
    const id = await start(w);
    await A.setTool('chatgpt');
    assert.equal((await A.checkForChatGPT()).ai.chatgpt.check.state, 'running');
    await A.checkForChatGPT();
    await until(() => checker.ran, 'the check');
    checker.step('Try 3 of 47');
    assert.equal(mine(A).check.step, 'Try 3 of 47');
    await assert.rejects(A.sendPrompt('one'), code('chatgpt-sign-in', /has to check/));
    karl.login.pass = 'an older pass';
    checker.end({ passed: false, why: 'Windows did not stop it.', result: 'NO' });
    await A.gpt.checking;
    assert.deepEqual([checker.ran, mine(A).check, mine(A).offered, karl.login.pass], [1, { state: 'no', step: null, why: 'Windows did not stop it.', result: 'NO' }, false, null]);
    await A.gpt.look();
    assert.equal(mine(A).check.state, 'no', 'it stays to be read');

    await A.checkForChatGPT();
    await until(() => checker.ran === 2, 'the second check');
    checker.end(PASSED);
    await until(() => mine(A).ready, 'ChatGPT');
    assert.deepEqual([mine(A).check.state, mine(A).check.result, karl.login.pass], ['passed', 'PASSED', 'this computer']);
    if (process.platform === 'win32') return;    // the stand-in is for a Unix shell
    await prompt(A, 'two');
    assert.equal(last(A).error, '');
    karl.env.FAKE_OUTSIDE = JSON.stringify({ entries: [{ kind: 'decided', text: 'Tabs', reason: '', clear: true }] });
    assert.equal((await A.readOutside({ sessionId: id, text: 'We decided to use tabs.' })).entries.length, 1);
    // The sandbox is asked for before every run, also after a pass.
    karl.env.FAKE_CODEX_READINESS = 'notConfigured';
    delete karl.env.FAKE_OUTSIDE;
    const turns = karl.codex('turn/start').length;
    await prompt(A, 'three');
    assert.match(last(A).error || A.view().error, /did not give ChatGPT the sandbox|could not run it/);
    assert.equal(karl.codex('turn/start').length, turns);
  });

  test('a pass is for one computer as it is: with a new Codex, Windows or check it has to be checked again', { timeout: 60000 }, async (t) => {
    const checker = fakeChecker();
    const w = await setup(t, ['Karl'], windows(checker));
    const [karl] = w.people;
    const [A] = w.engines;
    karl.login.pass = 'this computer';
    await start(w);
    await choose(A, 'chatgpt');
    assert.deepEqual([mine(A).offered, mine(A).check.state, checker.ran], [true, 'passed', 0]);
    checker.now = 'after an update';
    await assert.rejects(A.sendPrompt('one'), code('chatgpt-sign-in', /has to check this computer/));
    assert.deepEqual([mine(A).offered, mine(A).check.state], [false, 'needed']);
    for (const wrong of [null, '', 'made up', 7]) {
      karl.login.pass = wrong;
      await A.gpt.look();
      assert.equal(mine(A).offered, false, String(wrong));
    }
    checker.thisComputer = async () => { throw new Error('unknown'); };
    karl.login.pass = 'after an update';
    await A.gpt.look();
    assert.equal(mine(A).offered, false, 'not known what this computer is');
  });

  test('Conflab closes: a check that runs is told to end, and keeps no pass', async (t) => {
    const checker = fakeChecker();
    const w = await setup(t, ['Karl'], windows(checker));
    const [A] = w.engines;
    await A.init();
    await A.setTool('chatgpt');
    await A.checkForChatGPT();
    await until(() => checker.ran, 'the check');
    A.close();
    assert.equal(checker.signal.aborted, true);
    checker.end(PASSED);
    await A.idle();
    assert.equal(w.people[0].login.pass, null);
  });

  test('elsewhere there is nothing to check', async (t) => {
    const w = await setup(t, ['Karl'], { engine: { platform: 'darwin' } });
    const [A] = w.engines;
    await A.init();
    assert.equal(mine(A).check, null);
    await assert.rejects(A.checkForChatGPT(), code('not-allowed', /Only a Windows computer/));
  });
});

describe('signing in', WITH_CHATGPT, () => {
  test('with ChatGPT: waiting, done with OpenAI\'s first notice, another account, cancelled, refused, an error', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    const { login } = karl;
    const works = login.status;
    login.status = login.out;
    await start(w);
    await choose(A, 'chatgpt');
    const gpt = () => A.view().ai.chatgpt;
    assert.match(A.view().ai.problem, /not signed in/);
    const settled = () => until(() => gpt().signIn.state !== 'waiting', 'the sign-in');

    await A.startSignIn('chatgpt');
    assert.deepEqual(gpt().signIn, { state: 'waiting', text: null });
    await A.startSignIn('chatgpt');
    assert.equal(login.asked.filter((a) => a === 'start').length, 1);
    login.status = works;
    login.answer({ outcome: 'signed-in', planUse: true, firstTime: true });
    await settled();
    assert.deepEqual([gpt().signIn, gpt().firstTime, gpt().ready], [{ state: 'idle', text: null }, true, true]);
    assert.equal(A.firstTimeSeen().ai.chatgpt.firstTime, false);

    for (const [end, state, text] of [
      [() => A.cancelSignIn('chatgpt'), 'cancelled', null],
      [() => login.answer({ outcome: 'refused' }), 'failed', /not allowed/],
      [() => login.answer({ outcome: 'timed-out' }), 'failed', /too long/],
      [() => login.refuse(new ConflabError('chatgpt-offline', 'Offline.')), 'failed', /^Offline\.$/],
      [() => login.refuse(new Error('/Users/someone/secret')), 'failed', /could not ask/],
    ]) {
      await A.startSignIn('chatgpt', 'new');
      end();
      await settled();
      assert.equal(gpt().signIn.state, state);
      if (text) assert.match(gpt().signIn.text, text); else assert.equal(gpt().signIn.text, null);
      assert.equal(gpt().ready, true, 'the account in use still works');
    }
  });

  test('signing out: a note when OpenAI did not confirm it, until it is read', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl'], { login: { revoked: false } });
    const [karl] = w.people;
    const [A] = w.engines;
    const works = karl.login.status;
    await start(w);
    await choose(A, 'chatgpt');
    const out = (await A.signOut('k1')).ai.chatgpt;
    assert.deepEqual([out.signedIn, out.signIn.state], [false, 'idle']);
    const note = 'Your sign-in is deleted on this computer, but OpenAI did not confirm that it has ended. To end it yourself, go in ChatGPT to '
      + 'Settings > Security and login > Login connections > Sign in with ChatGPT > Conflab > Manage connection > Disconnect.';
    assert.equal(out.signOutNote, note);
    // Nothing else takes it away: the other AI, a new sign-in, a later sign-out that was confirmed.
    assert.equal((await choose(A, 'claude')).ai.chatgpt.signOutNote, note);
    await choose(A, 'chatgpt');
    karl.login.status = works;
    await A.startSignIn('chatgpt');
    karl.login.answer({ outcome: 'signed-in', planUse: true, firstTime: false });
    await until(() => A.view().ai.chatgpt.signedIn, 'the sign-in');
    assert.equal(A.view().ai.chatgpt.signOutNote, note);
    karl.login.revoked = true;
    assert.equal((await A.signOut()).ai.chatgpt.signOutNote, note);
    assert.equal(A.signOutNoteSeen().ai.chatgpt.signOutNote, null);
    assert.equal(A.view().ai.chatgpt.signOutNote, null);
  });

  test('another account does not go on with the conversation of the first', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    await choose(A, 'chatgpt');
    await prompt(A, 'one');
    karl.login.status = { ...karl.login.status, label: 'two@example.com', accounts: [{ key: 'k2', label: 'two@example.com', active: true, signedIn: true }] };
    await prompt(A, 'two');
    assert.equal(karl.codex('thread/resume').length, 0);
  });

  test('closing while the app is asked: nothing is thrown, nothing goes on', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl']);
    const [karl] = w.people;
    const [A] = w.engines;
    await start(w);
    const { chatgpt } = karl.login;
    const refusals = [];
    chatgpt.status = () => new Promise((resolve, reject) => { refusals.push(reject); });
    chatgpt.cancel = async () => { throw new ConflabError('chatgpt-closing', 'Conflab is closing.'); };
    await A.setTool('chatgpt');
    await A.startSignIn('chatgpt');
    const { looking } = A.gpt;
    A.close();
    const closing = new ConflabError('chatgpt-closing', 'Conflab is closing.');
    for (const refuse of [...refusals, karl.login.refuse]) refuse(closing);
    await looking;
    await A.idle();
    await new Promise((r) => { setTimeout(r, 50); });
  });

  // `claude auth login` of the stand-in waits for a file and opens no browser.
  test('to Claude Code: slow, cancelled, failed, done; its address is nowhere', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl'], { engine: { signInTimes: { slowMs: 300 } } });
    const [karl] = w.people;
    const [A] = w.engines;
    const file = (name) => path.join(w.world.base, name);
    karl.env.FAKE_CLAUDE_AUTH_FILE = file('auth');
    fs.writeFileSync(file('auth'), '{"loggedIn":false,"authMethod":"none"}');
    await start(w);
    const claude = () => A.view().ai.claude;
    const logins = () => lines(karl.logs.claude).filter((c) => c.argv[1] === 'login').map((c) => c.argv.join(' '));
    assert.deepEqual([claude().found, claude().ready], [true, false]);
    assert.equal(A.view().ai.problem, A.view().claudeProblem);
    assert.match(A.view().ai.problem, /not signed in/);

    await A.startSignIn('claude');
    assert.equal(claude().signIn.state, 'waiting');
    await A.startSignIn('claude');
    await until(() => claude().signIn.state === 'slow', 'slow');
    assert.equal(claude().signIn.text, 'Still waiting for your sign-in in the browser.', 'the command is shown beside it');
    A.cancelSignIn('claude');
    await until(() => claude().signIn.state === 'cancelled', 'the cancel');
    assert.deepEqual(logins(), ['auth login'], 'one at a time');

    for (const [answer, state] of [['1', 'failed'], ['0', 'idle']]) {
      karl.env.FAKE_CLAUDE_LOGIN = file(`answer-${answer}`);
      await A.startSignIn('claude');
      if (answer === '0') fs.writeFileSync(file('auth'), '{"loggedIn":true,"authMethod":"claude.ai"}');
      fs.writeFileSync(karl.env.FAKE_CLAUDE_LOGIN, answer);
      await until(() => !['waiting', 'slow'].includes(claude().signIn.state), 'the end');
      assert.equal(claude().signIn.state, state);
    }
    assert.deepEqual([claude().ready, A.view().ai.problem], [true, null]);

    // My API account; ended when Conflab closes.
    fs.writeFileSync(file('auth'), '{"loggedIn":false,"authMethod":"none"}');
    delete karl.env.FAKE_CLAUDE_LOGIN;
    await A.setClaudePay('api');
    await A.startSignIn('claude');
    await until(() => logins().length === 4, 'the last one');
    assert.equal(logins().at(-1), 'auth login --console');
    // Signed in from a terminal meanwhile: the next look ends the wait.
    fs.writeFileSync(file('auth'), '{"loggedIn":true,"authMethod":"api_key","apiKeySource":"/login managed key"}');
    await A.setTool('claude');
    await until(() => claude().signIn.state === 'idle', 'the wait to end');
    A.close();
    await A.idle();
    assert.equal(karl.views.some((v) => v.includes('LOGIN-SECRET')), false);
  });
});

describe('what others write, and what is written for them', WITH_CHATGPT, () => {
  test('a made-up `tool` in shared data only picks a name, and never what runs here', { timeout: 60000 }, async (t) => {
    const w = await setup(t);
    const [karl] = w.people;
    const [A, B] = w.engines;
    const id = await start(w);
    const before = codexStats().started;
    const evil = ['chatgpt', 'Codex', '<b>x</b>', ['chatgpt'], { toString: 'x' }, '__proto__', 7, null];
    await update(w.people[1].root, id, () => ({
      ok: true, writes: {},
      append: evil.flatMap((tool) => ['reply', 'stopped', 'pass', 'takeover', 'outside'].map((kind) => (
        { kind, by: 'tobias', from: 'tobias', to: 'karl', text: 'x', summary: 'x', at: '2026-12-10T10:00:00.000Z', stint: 1, tool }))),
    }), { author: { id: 'tobias', name: 'Tobias' } });
    await A.tick();
    const got = items(A);
    assert.equal(got.length, evil.length * 5);
    for (const e of got) assert.ok(!('tool' in e) || (e.tool === 'chatgpt' && ['reply', 'stopped'].includes(e.kind)));
    assert.equal(got.filter((e) => e.tool === 'chatgpt').length, 2);
    await prompt(A, 'one');
    assert.equal(karl.claude().length, 1);
    assert.deepEqual([codexStats().started, karl.login.asked, A.view().ai.tool], [before, [], 'claude']);
    assert.equal(karl.claude()[0].stdin.match(/^ChatGPT \(on/gm).length, 1);
    assert.equal(B.view().ai.tool, 'claude');
  });

  test('the token is in no data branch, live snapshot, view, error or file of the project; the others see ChatGPT at work', { timeout: 120000 }, async (t) => {
    const w = await setup(t);
    const [karl, tobias] = w.people;
    const [A, B] = w.engines;
    const id = await start(w);
    await choose(A, 'chatgpt');
    const secret = /SECRET/;
    const done = [];
    await A.sendPrompt('[[leak]] [[write a.txt x]] [[sleep 2500]] at the end');
    await until(() => A.run?.live.trail.length > 1, 'something to see');
    assert.equal(await A.publishLive(), true);
    await B.tick();
    const { watch } = B.view().session;
    assert.equal(watch.tool, 'chatgpt');
    done.push(JSON.stringify(watch), (await git(w.world.remote, ['log', '-p', '--format=%B', liveRef(id)])).stdout);
    await A.idle();
    assert.equal(last(A).error, '');
    await prompt(A, '[[leak then fail]]');
    assert.match(last(A).error, /it was/);
    karl.env.FAKE_CODEX_REJECT = 'at_FIRST-SECRET,at_SECOND-SECRET';
    await prompt(A, 'refused');
    await B.tick();
    const { stdout } = await git(w.world.remote, ['log', '-p', '--all', '--format=%B']);
    done.push(stdout, await dataText(tobias.root, id), ...karl.views, ...tobias.views, JSON.stringify([A.view(), B.view()]));
    done.push(fs.readFileSync(path.join((await git(karl.root, ['rev-parse', '--absolute-git-dir'])).stdout.trim(), 'conflab', 'local.json'), 'utf8'));
    for (const text of done) assert.doesNotMatch(text, secret);
    for (const l of lines(karl.logs.codex).filter((x) => x.argv)) {
      const { FAKE_CODEX_REJECT: _, ...env } = l.env;
      assert.doesNotMatch(JSON.stringify([l.argv, env]), secret);
    }
  });

  test('a turn in another Conflab under my name is named by its prompt', { timeout: 60000 }, async (t) => {
    const w = await setup(t, ['Karl', 'Tobias']);
    const [karl, other] = w.people;
    const [A] = w.engines;
    const B = other.open({ nameOverride: 'Karl' });
    w.engines[1] = B;
    await start(w);
    await choose(A, 'chatgpt');
    karl.gate('codex');
    await A.sendPrompt('one');
    await B.tick();
    await assert.rejects(B.sendPrompt('two'), code('running-elsewhere', /^ChatGPT is still working on your last prompt in another Conflab/));
    await B.stop();
    assert.deepEqual([last(B).kind, last(B).tool], ['stopped', 'chatgpt']);
    await A.tick();
    await A.idle();
    assert.match(A.view().claudeProblem, /so ChatGPT was stopped here/);
    assert.equal(A.view().ai.problem, null);
  });
});
