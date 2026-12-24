// Conflab's own work around a prompt on ChatGPT (contain.mjs) in the engine: what ChatGPT left is looked
// through before git goes in, and saving it, pushing it and the background check start nothing of it.
// With the stand-ins for Claude and Codex, so ChatGPT's commands run without a sandbox here: what the
// real one refuses is in sandbox.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { outsideCommit, tip } from './helpers/engine.mjs';
import { containRun, NOT_ASKED } from '../src/contain.mjs';
import { Engine } from '../src/engine.mjs';
import { git, heldFolder, releaseFolder } from '../src/git.mjs';
import * as rules from '../src/rules.mjs';
import { update } from '../src/store.mjs';
import { among } from '../src/turn-files.mjs';

const helper = (name) => path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', name);
const SIGNED_IN = { signedIn: true, label: 'one@example.com', needsSignIn: false, planUse: true, accounts: [{ key: 'k1', label: 'one@example.com', active: true, signedIn: true }] };
const posix = { skip: process.platform === 'win32' && 'shell scripts', timeout: 60000 };

async function setup(t, names = ['Karl']) {
  const world = await makeWorld(names);
  const at = (...p) => path.join(world.base, ...p);
  await fsp.mkdir(at('ran'));
  const engines = [];
  const people = world.clones.map((root, i) => {
    const calls = [];
    const say = (name, answer) => async () => { calls.push(name); return answer; };
    const asked = { token: async () => {} };   // what happens while the app is asked for a token
    const chatgpt = {
      home: at(`chatgpt-${i}`), status: say('status', SIGNED_IN), start: say('start', { outcome: 'cancelled' }), cancel: say('cancel'),
      accessToken: async ({ rejected }) => {
        calls.push('accessToken');
        await asked.token(rejected);
        return { token: rejected ? 'made-up-2' : 'made-up', expiresAt: Date.now() + 3600000 };
      },
      ended: say('ended'), signOut: say('signOut', { revoked: true }), onChange: () => () => {},
    };
    const env = { ...process.env, CONFLAB_CODEX: helper('fake-codex.mjs'), FAKE_CODEX_LOG: at(`codex-${i}`) };
    const open = () => {
      const e = new Engine({ root, claudePath: helper('fake-claude.mjs'), env, chatgpt });
      engines.push(e);
      return e;
    };
    return { root, calls, asked, env, open, e: open(), inside: (...p) => path.join(root, ...p) };
  });
  t.after(async () => {
    for (const e of engines) e.close();
    for (const e of engines) await e.idle().catch(() => {});
    for (const p of people) releaseFolder(p.root);
    await world.cleanup();
  });
  const put = async (file, text) => { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, text, { mode: 0o755 }); };
  return {
    world, at, people, put,
    ran: () => fs.readdirSync(at('ran')).sort(),
    forget: async () => { for (const f of fs.readdirSync(at('ran'))) await fsp.rm(at('ran', f)); },
    // A program that leaves a mark where it ran.
    program: (name) => put(at(name), `#!/bin/sh\ntouch '${at('ran', name)}'\ncat\n`),
    // A repository in the project whose settings start the program for every git status and add.
    nested: (dir, name) => `mkdir -p ${dir} && cd ${dir} && git init -q && git config user.name t && git config user.email t@example.invalid && echo '* filter=x' > .gitattributes && echo 1 > s.txt`
      + ` && git add -A && git commit -qm s && git config core.fsmonitor '"${at(name)}"' && git config filter.x.clean '"${at(name)}"' && echo 2 > s.txt`,
  };
}
async function start({ people }, tools) {
  const [first, ...rest] = people;
  await first.e.init();
  await first.e.startSession('Safe');
  const { id } = first.e.view().session;
  for (const p of rest) { await p.e.init(); await p.e.joinSession(id); }
  for (const [i, p] of people.entries()) {
    await p.e.tick();
    await p.e.setTool(tools[i]);
    await p.e.gpt.looking;
  }
  return id;
}
const prompt = async (e, text) => { await e.sendPrompt(text); await e.idle(); };
const items = (e) => e.view().session.items;
// A new file that a command made is asked about: these, and then the person shares them.
// Whether the person is asked about a file: by itself, or with the whole new folder it is in.
const askedOf = (e) => (e.view().session.step.own?.rows ?? []).filter((r) => r.held).map((r) => r.name);
const asked = (e, file) => among(askedOf(e))(file);
const shareAll = async (e) => e.publishWork((await e.reviewWork()).review);
const shared = (e) => e.snapshot.log.at(-1);   // what everyone gets
const NOT_RUN = 'ChatGPT could not run on this computer.';
const turns = (env) => (fs.existsSync(env.FAKE_CODEX_LOG) ? fs.readFileSync(env.FAKE_CODEX_LOG, 'utf8').split('"turn/start"').length - 1 : 0);

test('a repository ChatGPT made is moved out before git goes in; the reply says where', posix, async (t) => {
  const w = await setup(t, ['Karl', 'Tobias']);
  const [karl, tobias] = w.people;
  await start(w, ['chatgpt', 'chatgpt']);
  await w.program('nested');
  await prompt(karl.e, `do [[sh cd '${karl.root}' && ${w.nested('sub', 'nested')}]]`);
  const reply = items(karl.e).at(-1);
  assert.equal(reply.kind, 'reply');
  assert.match(reply.text, /Conflab moved "sub\/\.git" out of this project: .* Nothing was deleted\. It is in the folder "conflab\/set-aside\//);
  assert.ok(asked(karl.e, 'sub/s.txt'), JSON.stringify(askedOf(karl.e)));
  await shareAll(karl.e);
  assert.equal(fs.existsSync(karl.inside('sub', '.git')), false);
  await karl.e.tick();
  await tobias.e.tick();
  assert.equal(await fsp.readFile(tobias.inside('sub', 's.txt'), 'utf8'), '2\n');
  assert.deepEqual(w.ran(), []);
});

test('a file and a folder whose accent is a character of its own: ChatGPT\'s turn shares its own files only, and is looked through as ever', posix, async (t) => {
  const w = await setup(t, ['Karl', 'Tobias']);
  const [karl, tobias] = w.people;
  const id = await start(w, ['chatgpt', 'chatgpt']);
  const [file, dir] = ['cafe\u0301.txt', 'e\u0301te\u0301'];
  await outsideCommit(w, id, { [file]: 'one\n', [`${dir}/a.txt`]: 'one\n' });
  for (const p of [karl, tobias]) await p.e.tick();
  const changes = async () => (await git(w.world.remote, ['show', '--format=', '--name-status', '--no-renames', '-z', await tip(w, id)])).stdout.split('\0').filter(Boolean);

  await prompt(karl.e, 'do [[write new.txt 1]]');
  assert.deepEqual([items(karl.e).at(-1).kind, items(karl.e).at(-1).files], ['reply', ['new.txt']]);
  assert.deepEqual(await changes(), ['A', 'new.txt']);

  await w.program('nested');
  await prompt(karl.e, `do [[write ${file} two]] [[sh cd '${karl.root}' && ${w.nested(`${dir}/sub`, 'nested')}]]`);
  const reply = items(karl.e).at(-1);
  assert.match(reply.text, /Conflab moved ".*\/sub\/\.git" out of this project/);
  assert.deepEqual(await changes(), ['M', file]);
  await shareAll(karl.e);
  assert.deepEqual(await changes(), ['A', `${dir}/sub/.gitattributes`, 'A', `${dir}/sub/s.txt`]);
  assert.deepEqual(w.ran(), []);
  for (const p of [karl, tobias]) {
    await p.e.tick();
    const { step } = p.e.view().session;
    assert.deepEqual([step.inStep, step.files, p.e.view().error], [true, [], null]);
    assert.equal(await fsp.readFile(p.inside(file), 'utf8'), 'two');
  }
});

test('ChatGPT\'s turn is saved, pushed and taken over without the project\'s hooks; Claude\'s with them', posix, async (t) => {
  const w = await setup(t, ['Karl', 'Tobias']);
  const [karl, tobias] = w.people;
  await start(w, ['claude', 'claude']);
  for (const { root } of w.people) {
    for (const hook of ['pre-commit', 'commit-msg', 'pre-push', 'post-checkout', 'post-merge']) await w.put(path.join(root, '.git', 'hooks', hook), `#!/bin/sh\ntouch '${w.at('ran', hook)}'\n`);
  }
  await prompt(karl.e, 'do [[write one.txt 1]]');
  await tobias.e.tick();
  const asToday = w.ran();
  assert.ok(asToday.includes('pre-commit') && asToday.includes('pre-push'), 'Claude\'s turns keep them');
  t.diagnostic(`hooks around a turn of Claude's: ${asToday.join(', ')}`);

  await karl.e.setTool('chatgpt');
  await karl.e.gpt.looking;
  await w.forget();
  await prompt(karl.e, 'do [[write two.txt 2]]');
  await karl.e.tick();
  await tobias.e.tick();
  assert.equal(fs.existsSync(tobias.inside('two.txt')), true);
  assert.deepEqual(w.ran(), []);
});

test('git\'s settings start a file of the project: the prompt is not shared, and the page says why', posix, async (t) => {
  const w = await setup(t);
  const [{ e, root, env }] = w.people;
  await start(w, ['chatgpt']);
  await git(root, ['config', 'filter.f.clean', './clean.sh']);
  const before = items(e).length;
  await assert.rejects(prompt(e, 'go'), (err) => err.code === 'project-settings' && /filter\.f\.clean/.test(err.message));
  assert.equal(items(e).length, before);
  assert.match(e.view().tool?.problem ?? JSON.stringify(e.view()), /filter\.f\.clean/);
  assert.equal(fs.readFileSync(env.FAKE_CODEX_LOG, 'utf8').includes('turn/start'), false);
  // git-lfs is no reason, and neither is this one once it is gone.
  await git(root, ['config', 'filter.f.clean', 'git-lfs clean -- %f']);
  await prompt(e, 'go');
  assert.equal(items(e).at(-1).kind, 'reply');
});

for (const theirs of [false, true]) test(`Conflab was killed while ChatGPT worked: a new .git waits for the person, who ${theirs ? 'keeps it' : 'has it moved'}`, posix, async (t) => {
  const w = await setup(t);
  const [karl] = w.people;
  await start(w, ['chatgpt']);
  await w.program('nested');
  // The turn is left as a killed Conflab leaves it: shared, never ended here, with its record.
  const { finishRun } = karl.e;
  karl.e.finishRun = async () => {};
  await prompt(karl.e, 'go');
  karl.e.close();
  karl.e.finishRun = finishRun;
  const run = await containRun({ root: karl.root });
  await run.begin();
  releaseFolder(karl.root);
  const mine = 'git init -q sub && cd sub && git config user.name t && git config user.email t@example.invalid && echo 1 > s.txt && git add -A && git commit -qm s';
  fs.writeFileSync(w.at('plant.sh'), `cd '${karl.root}' && ${theirs ? mine : w.nested('sub', 'nested')}`);
  execFileSync('/bin/sh', [w.at('plant.sh')]);
  await w.forget();

  const again = karl.open();
  await again.init();
  await again.tick();
  const { leftover, error } = again.view();
  assert.match(leftover.text, /Conflab was closed while ChatGPT worked here, and "sub\/\.git" is new since then/);
  assert.equal(error, leftover.text);
  assert.deepEqual(leftover.ask.map((a) => [a.name, a.keep]), [['sub/.git', theirs]]);
  assert.equal(fs.existsSync(karl.inside('sub', '.git')), true);
  for (const ai of ['claude', 'chatgpt']) {
    await again.setTool(ai);
    await assert.rejects(again.sendPrompt('go on'), undefined, ai);
  }
  assert.equal(again.view().session, null, 'the session opens after the choice');

  const [{ id }] = leftover.ask;
  await assert.rejects(again.answerLeftover(id, 'yes'), { code: 'bad-input' });
  if (!theirs) assert.equal((await again.answerLeftover(id, true)).leftover.ask[0].keep, false, 'a click on an old page keeps nothing');
  const view = await again.answerLeftover(id, theirs);
  assert.deepEqual([view.leftover, view.error], [null, null]);
  assert.equal(fs.existsSync(karl.inside('sub', '.git')), theirs);
  const end = items(again).at(-1);
  assert.equal(end.kind, 'stopped');
  assert.equal(/Conflab moved \\"sub\/\.git\\" out of this project/.test(JSON.stringify(end.trail)), !theirs);
  assert.deepEqual(w.ran(), []);
});

test('what could not be moved keeps git out and the turn unsaved, in plain words, until it is gone', posix, async (t) => {
  const w = await setup(t);
  const [karl] = w.people;
  await start(w, ['chatgpt']);
  await w.program('nested');
  // Conflab's own folder cannot be made: a file is in its place.
  await w.put(path.join(karl.root, '.git', 'conflab', 'set-aside'), '');
  await prompt(karl.e, `do [[sh cd '${karl.root}' && ${w.nested('sub', 'nested')}]]`);
  assert.match(heldFolder(karl.root), /could not move "sub\/\.git"/);
  assert.match(karl.e.view().error, /could not move "sub\/\.git".* Delete it yourself\. Until then .* not saved\./);
  await karl.e.tick();
  assert.equal(items(karl.e).at(-1).kind, 'prompt', 'not saved');
  assert.deepEqual(w.ran(), []);

  await fsp.rm(karl.inside('sub', '.git'), { recursive: true });
  await karl.e.tick();
  assert.equal(heldFolder(karl.root), null);
  const reply = items(karl.e).at(-1);
  assert.deepEqual([reply.kind, reply.error, asked(karl.e, 'sub/s.txt'), karl.e.view().error], ['reply', '', true, null]);
  assert.deepEqual(w.ran(), []);
});

test('the app is told when the last Codex with a sign-in has ended', posix, async (t) => {
  const w = await setup(t);
  const [{ e, calls }] = w.people;
  await start(w, ['chatgpt']);
  await prompt(e, 'go');
  assert.equal(calls.filter((c) => c === 'accessToken' || c === 'ended').at(-1), 'ended');
});

test('Git LFS: a project that uses it gets no prompt on ChatGPT, and does on Claude', posix, async (t) => {
  const w = await setup(t);
  const [{ e, inside, env }] = w.people;
  await start(w, ['chatgpt']);
  await fsp.writeFile(inside('.git', 'info', 'attributes'), '*.psd filter=lfs diff=lfs merge=lfs -text\n');
  const before = items(e).length;
  await assert.rejects(prompt(e, 'go'), (err) => err.code === 'project-settings' && /Git LFS.*Choose Claude under "Your AI"/.test(err.message));
  assert.equal(items(e).length, before);
  assert.equal(fs.existsSync(env.FAKE_CODEX_LOG) && fs.readFileSync(env.FAKE_CODEX_LOG, 'utf8').includes('turn/start'), false);
  await e.setTool('claude');
  await prompt(e, 'go');
  assert.equal(items(e).at(-1).kind, 'reply');
});

test('Git LFS set up by ChatGPT in a turn: nothing is committed or pushed; the person stops it and sets it aside', posix, async (t) => {
  const w = await setup(t);
  const [{ e, root, inside }] = w.people;
  const id = await start(w, ['chatgpt']);
  const remote = async () => (await git(root, ['ls-remote', 'origin', `refs/heads/conflab/${id}`])).stdout;
  const head = async () => (await git(root, ['rev-parse', 'HEAD'])).stdout;
  const [there, here] = [await remote(), await head()];
  fs.writeFileSync(w.at('lfs.sh'), "echo '*.psd filter=lfs diff=lfs merge=lfs -text' > .gitattributes; echo big > a.psd\n");
  await prompt(e, `do [[sh cd '${root}' && sh '${w.at('lfs.sh')}']]`);
  await e.tick();
  assert.match(e.view().error, /Git LFS.*not shared.*stop the turn, then choose "Set my changes aside/);
  assert.deepEqual([await remote(), await head()], [there, here]);
  assert.equal(await fsp.readFile(inside('a.psd'), 'utf8'), 'big\n');

  await e.stop();
  assert.equal(items(e).at(-1).kind, 'stopped');
  await e.setAside();
  assert.equal(await remote(), there);
  assert.equal((await git(root, ['show', 'stash@{0}^3:a.psd'])).stdout, 'big\n', 'kept here');
  // The project is as it was, so ChatGPT can go on.
  await prompt(e, 'do [[write b.txt b]]');
  assert.deepEqual([items(e).at(-1).kind, items(e).at(-1).files], ['reply', ['b.txt']]);
});

test('a held prompt goes through the checks again: a repository that appeared meanwhile keeps it back', posix, async (t) => {
  const w = await setup(t);
  const [{ e, root, env, asked }] = w.people;
  await start(w, ['chatgpt']);
  await fsp.appendFile(path.join(root, '.git', 'info', 'exclude'), 'late/\n');
  asked.token = async () => { execFileSync('git', ['init', '-q', path.join(root, 'late')]); };
  await prompt(e, 'go');
  assert.equal(turns(env), 0);
  assert.match(items(e).at(-1).error, /The project's files changed while ChatGPT was starting, so Conflab did not send the prompt\./);
  assert.equal(shared(e).error, NOT_RUN);
});

test('so does a prompt repeated with a renewed token, also in a new conversation', posix, async (t) => {
  const w = await setup(t);
  const [{ e, root, env, asked }] = w.people;
  await start(w, ['chatgpt']);
  await fsp.appendFile(path.join(root, '.git', 'info', 'exclude'), 'late/\n');
  await prompt(e, 'one');       // the next one goes on with this conversation, its repeat does not
  env.FAKE_CODEX_REJECT = 'made-up';
  // After the checks before the first try.
  asked.token = async (rejected) => { if (!rejected) await git(root, ['config', 'filter.f.clean', './clean.sh']); };
  await prompt(e, 'two');
  assert.equal(turns(env), 2, 'the first try only');
  assert.match(items(e).at(-1).error, /filter\.f\.clean/);
  assert.equal(shared(e).error, NOT_RUN, 'a setting of this computer is not for the others');

  await git(root, ['config', '--unset', 'filter.f.clean']);
  asked.token = async (rejected) => { if (rejected) execFileSync('git', ['init', '-q', path.join(root, 'late')]); };
  await prompt(e, 'three');
  assert.equal(turns(env), 3, 'the first try only');
  assert.match(items(e).at(-1).error, /files changed while ChatGPT was starting/);
  assert.equal(shared(e).error, NOT_RUN);
});

test('a turn that failed and left something that cannot be moved: once it is gone, the others get the neutral sentence', posix, async (t) => {
  const w = await setup(t);
  const [{ e, root, inside }] = w.people;
  await start(w, ['chatgpt']);
  await w.put(path.join(root, '.git', 'conflab', 'set-aside'), '');
  await prompt(e, `do [[sh git init -q '${inside('sub')}']] [[fail my plan and my account]]`);
  assert.match(e.view().error, /could not move "sub\/\.git"/);
  await fsp.rm(inside('sub', '.git'), { recursive: true });
  await e.tick();
  assert.equal(items(e).at(-1).kind, 'reply');
  assert.match(items(e).at(-1).error, /my plan and my account/);
  assert.equal(shared(e).error, NOT_RUN);

  // The sign-in ran out in such a turn: the same words as without, and a new token for the next prompt.
  await prompt(e, `do [[sh git init -q '${inside('sub')}']] [[say half way]] [[status 401]]`);
  await fsp.rm(inside('sub', '.git'), { recursive: true });
  await e.tick();
  assert.match(items(e).at(-1).error, /ran out during this turn/);
  assert.equal(shared(e).error, 'ChatGPT stopped before it was done.');
  assert.equal(e.gpt.ranOut, 'made-up');
});

test('commands that could not be looked for: a neutral line for everyone, this computer on the person\'s own page', posix, async (t) => {
  const w = await setup(t, ['Karl', 'Tobias']);
  const [karl, tobias] = w.people;
  await start(w, ['chatgpt', 'claude']);
  const own = 'Conflab could not check whether a command ChatGPT started is still running on this computer.';
  const { spawnTool } = karl.e;
  karl.e.spawnTool = (...args) => {
    const handle = spawnTool.apply(karl.e, args);
    return { ...handle, done: handle.done.then((r) => ({ ...r, text: `${r.text}\n\n${NOT_ASKED}`, own })) };
  };
  await prompt(karl.e, 'go');
  await tobias.e.tick();
  const [mine, theirs] = [karl.e, tobias.e].map((e) => items(e).at(-1));
  assert.deepEqual([mine.text.endsWith(`\n\n${own}`), mine.text.includes(NOT_ASKED), mine.error], [true, false, ''], 'the reply did not fail');
  assert.deepEqual([theirs.text.endsWith(`\n\n${NOT_ASKED}`), theirs.error, shared(karl.e).error], [true, '', '']);
  assert.doesNotMatch(JSON.stringify(tobias.e.view()), /ChatGPT started is still running/);
});

test('macOS: when the commands of a run cannot be looked for, the two sentences are kept apart', { skip: process.platform !== 'darwin' }, async (t) => {
  const w = await setup(t);
  const [{ root }] = w.people;
  const guard = await containRun({ root });
  await guard.begin();
  const { note, own, left } = await guard.after({ ran: true, asker: '/usr/bin/false' });
  assert.equal(note, 'Conflab could not check whether every command of this turn has ended.');
  assert.equal(own, 'Conflab could not check whether a command ChatGPT started is still running on this computer.');
  assert.equal(left, null);
});

test('a question for a token outside a run does not keep a sign-out waiting; one during a run changes nothing', posix, async (t) => {
  const w = await setup(t);
  const [{ e, calls, env }] = w.people;
  await start(w, ['chatgpt']);
  const refused = { trouble: 'sign-in', text: 'x' };
  e.gpt.refused = refused;
  calls.length = 0;
  await e.gpt.again();
  assert.deepEqual(calls, ['accessToken', 'ended']);

  env.FAKE_CODEX_GATE = w.at('gate');
  await e.sendPrompt('go');
  e.gpt.refused = refused;
  calls.length = 0;
  await e.gpt.again();
  assert.deepEqual(calls.filter((c) => c === 'ended'), []);
  fs.writeFileSync(w.at('gate'), '');
  await e.idle();
  assert.equal(calls.at(-1), 'ended');
});

test('the session\'s code changed during the turn: what the page says to do works, and keeps everything here', posix, async (t) => {
  for (const tool of ['chatgpt', 'claude']) {
    const w = await setup(t, ['Karl', 'Tobias']);
    const [karl, tobias] = w.people;
    const id = await start(w, [tool, 'claude']);
    const code = `conflab/${id}`;
    karl.env.FAKE_CODEX_GATE = w.at('gate');
    karl.env.FAKE_CLAUDE_GATE = w.at('gate');
    await karl.e.sendPrompt('do [[write mine.txt 1]]');
    await w.put(tobias.inside('theirs.txt'), '2\n');
    await git(tobias.root, ['add', '-A']);
    await git(tobias.root, ['commit', '-qm', 'theirs']);
    await git(tobias.root, ['push', '-q', 'origin', `HEAD:refs/heads/${code}`]);
    const sha = (await git(tobias.root, ['rev-parse', 'HEAD'])).stdout.trim();
    await update(tobias.root, id, (s) => rules.advance(s, karl.e.me.id, s.state.stint, sha), { author: karl.e.me });
    fs.writeFileSync(w.at('gate'), '');
    await karl.e.idle();
    assert.match(karl.e.view().error, /The session's code changed while .* worked.*stop the turn, then choose "Set my changes aside and catch up"\. That keeps them on this computer\.$/);
    await karl.e.stop();
    await assert.rejects(karl.e.reviewWork(), 'reviewing is refused then');
    await karl.e.setAside();
    assert.deepEqual([fs.existsSync(karl.inside('theirs.txt')), fs.existsSync(karl.inside('mine.txt'))], [true, false]);
    const kept = (await git(karl.root, ['log', '--all', '--format=%s', '--', 'mine.txt'])).stdout;
    assert.notEqual(kept, '', 'kept here');
    delete karl.env.FAKE_CODEX_GATE;
    delete karl.env.FAKE_CLAUDE_GATE;
    await prompt(karl.e, 'do [[write next.txt 1]]');
    assert.deepEqual([items(karl.e).at(-1).error, items(karl.e).at(-1).files], ['', ['next.txt']]);
  }
});
