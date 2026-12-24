// What the engine's test files (test/engine-*.test.mjs) share: a world of clones with an engine each, and
// the small helpers more than one of them needs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './world.mjs';
import './fast-git.mjs';
import { foldsNames } from '../../src/names.mjs';
import { git, headSha, gitStats } from '../../src/git.mjs';
import { dataDir, refresh, update } from '../../src/store.mjs';
import * as rules from '../../src/rules.mjs';
import { claudeStats } from '../../src/claude.mjs';
import { Engine } from '../../src/engine.mjs';

export const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
// All the shared log says of a turn that Claude Code's sign-in kept from running.
export const NOT_RUN_HERE = 'Claude could not run on this computer.';

// A monotonic clock (ms) the tests move by hand: Engine's `monotonic`.
export function monotonicClock() {
  let t = 1000;
  const clock = () => t;
  clock.advance = (ms) => { t += ms; };
  return clock;
}

// What `fn` cost: git processes and network commands (gitStats) and Claude starts (claudeStats).
export async function cost(fn) {
  const g = gitStats();
  const c = claudeStats();
  const value = await fn();
  const g2 = gitStats();
  return { value, git: g2.started - g.started, network: g2.network - g.network, claude: claudeStats().started - c.started };
}

// A clock the tests move by hand; shared by every engine of a world.
export function makeClock(start = '2026-12-10T10:00:00.000Z') {
  let t = Date.parse(start);
  const now = () => new Date(t);
  now.advance = (ms) => { t += ms; };
  return now;
}

// A world of clones, each with an engine running the fake Claude and logging its calls.
// personal: stands in for this computer's user and computer name in every engine's runs. Never the real ones:
// on the computer of somebody called tobias that word would be taken out of the tests' own texts.
// monotonic: stands in for every engine's monotonic clock (Engine's `monotonic`), when given.
// engine: more options for every Engine (its constructor's).
export async function setup(names = ['Karl', 'Tobias'], { env = {}, personal = { user: 'here-user', host: 'here-host' }, monotonic, engine: options = {} } = {}) {
  const world = await makeWorld(names);
  const now = makeClock();
  const logs = world.clones.map((_, i) => path.join(world.base, `claude-${i}.jsonl`));
  const envs = world.clones.map((_, i) => ({ ...process.env, FAKE_CLAUDE_LOG: logs[i], ...env }));
  const clock = monotonic ? { monotonic } : {};
  const engines = world.clones.map((root, i) => new Engine({ root, claudePath: FAKE, now, env: envs[i], personal, ...clock, ...options }));
  const extra = [];
  return {
    world, now, logs, envs, engines,
    // Another engine on clone i (a restart of Conflab there).
    engine(i, opts = {}) {
      const e = new Engine({ root: world.clones[i], claudePath: FAKE, now, env: envs[i], personal, ...clock, ...options, ...opts });
      extra.push(e);
      return e;
    },
    async close() {
      for (const e of [...engines, ...extra]) e.close();
      for (const e of [...engines, ...extra]) await e.idle().catch(() => {});
      await world.cleanup();
    },
  };
}

// Every call the fake recorded; runs leaves out `claude auth status`.
export function calls(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
export const runs = (file) => calls(file).filter((c) => c.argv[0] !== 'auth');
export const argAfter = (argv, flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);

// A commit pushed straight to session `id`'s code branch from outside Conflab (by hand, from an
// editor, from the GitHub website), made in the remote itself: `files` maps a path to its new
// text, or to null to delete it. `parents`: the new commit's parents (default: the branch's tip;
// two make a merge, with the first one's files). `move`: false leaves the branch where it is.
// -> the new commit's sha.
export async function outsideCommit(w, id, files, { message = 'Edited on the website', name = 'Robin Web', parent = null, parents = null, move = true } = {}) {
  const remote = w.world.remote;
  const ref = `refs/heads/conflab/${id}`;
  const base = parents?.[0] ?? parent ?? (await git(remote, ['rev-parse', ref])).stdout.trim();
  const env = {
    GIT_INDEX_FILE: path.join(w.world.base, `outside-${Date.now()}-${Math.random().toString(16).slice(2)}.index`),
    GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: 'robin@example.com', GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: 'robin@example.com',
  };
  await git(remote, ['read-tree', base], { env });
  for (const [file, text] of Object.entries(files)) {
    if (text === null) await git(remote, ['update-index', '--index-info'], { env, input: `0 ${'0'.repeat(40)}\t${file}\n` });
    else {
      const blob = (await git(remote, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
      // On the input, not as an argument: on a Mac git writes the accents of an argument its own way.
      await git(remote, ['update-index', '--index-info'], { env, input: `100644 ${blob}\t${file}\n` });
    }
  }
  const tree = (await git(remote, ['write-tree'], { env })).stdout.trim();
  const sha = (await git(remote, ['commit-tree', tree, ...(parents ?? [base]).flatMap((p) => ['-p', p]), '-m', message], { env })).stdout.trim();
  if (move) await git(remote, ['update-ref', ref, sha]);
  await fsp.rm(env.GIT_INDEX_FILE, { force: true });
  return sha;
}

// Everything on the data branch of session `id`, as seen from clone `root`.
export async function dataText(root, id) {
  await refresh(root, id);
  const dir = await dataDir(root, id);
  const out = [];
  for (const name of await fsp.readdir(dir, { recursive: true })) {
    if (name === '.git') continue;
    const p = path.join(dir, name);
    if ((await fsp.lstat(p)).isFile()) out.push(await fsp.readFile(p, 'utf8'));
  }
  return out.join('\n');
}
// A string as written, or as it appears inside JSON (backslashes doubled on Windows).
export const has = (hay, needle) => hay.includes(needle) || hay.includes(JSON.stringify(needle).slice(1, -1));

// Longer on Windows, where a few git commands in a row can take that long on a busy computer.
export async function until(check, what, ms = process.platform === 'win32' ? 60000 : 20000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

// A file whose existence lets the fake answer (FAKE_CLAUDE_GATE), so a test can act while a
// run is known to be in progress.
export function gate(w, i, name = 'gate') {
  const file = path.join(w.world.base, `${name}-${i}`);
  w.envs[i].FAKE_CLAUDE_GATE = file;
  return { open: () => fs.writeFileSync(file, '') };
}

// The git commands this process ran while `fn` ran, from git's own trace (GIT_TRACE: a line each).
export async function gitTrace(dir, fn) {
  const file = path.join(dir, 'git-trace.log');
  await fsp.rm(file, { force: true });
  process.env.GIT_TRACE = file;
  try { await fn(); } finally { delete process.env.GIT_TRACE; }
  return (await fsp.readFile(file, 'utf8').catch(() => '')).split('\n').filter((l) => / built-in: git /.test(l));
}

export const exists = async (repo, spec) => (await git(repo, ['cat-file', '-e', spec], { allowFail: true })).code === 0;
export const replies = (log) => log.filter((e) => e.kind === 'reply');

// A commit pushed straight to the code branch by clone `root` and recorded as the agreed
// code commit, as a reply would (Karl holds control).
export async function moveCode(root, id, file) {
  await fsp.writeFile(path.join(root, file), file);
  await git(root, ['add', file]);
  await git(root, ['commit', '-m', file]);
  const sha = await headSha(root);
  await git(root, ['push', 'origin', `${sha}:refs/heads/conflab/${id}`]);
  const r = await update(root, id, (s) => rules.advance(s, s.state.holder, s.state.stint, sha), { author: { id: 'karl', name: 'Karl' } });
  assert.equal(r.ok, true);
  return sha;
}

export const items = (e) => e.view().session.items;
export const lastItem = (e) => items(e).at(-1);
export const colours = (e) => Object.fromEntries(e.view().session.people.map((p) => [p.id, p.colour]));

export async function prompt(e, text) {
  await e.sendPrompt(text);
  await e.idle();
}

// A started by Karl, joined by everyone else, everyone ticked once.
export async function startAll(w, title = 'Offline queue') {
  const [A, ...rest] = w.engines;
  await A.init();
  await A.startSession(title);
  const id = A.view().session.id;
  for (const e of rest) {
    await e.init();
    await e.joinSession(id, { same: true });   // where the test has two of one name: one person, twice
  }
  for (const e of w.engines) await e.tick();
  return id;
}
export const kinds = (log) => log.map((e) => `${e.kind}/${e.by}`);

// The budget of a session start with its first prompt, on a fresh clone, the name free, the sign-in
// checked within five minutes: from the call to the prompt being handed to Claude (its input
// ended). Before (0.2.0: start, then send): 29 git processes, 5 network commands, 1 Claude start.
// After the hand-over the call saves local.json: one more git process (its folder) before it answers.
// The check that the folder has no changes of its own (git status) runs beside the one read of
// where the folder is and which of the session's branches it has (one rev-parse): it adds none.
// Where two names can be one file (a Mac, Windows), one more: the names of the commit are read, once per commit.
export const NAMES_GIT = foldsNames(fileURLToPath(new URL('../..', import.meta.url))) ? 1 : 0;
export const START_GIT_MAX = 11 + NAMES_GIT;

// ---- Claude is started while the prompt is shared (plan 2026-12-17, Task 4) --------------

// What the fake Claude of clone i records from now on (FAKE_CLAUDE_TIMES): -> a function giving
// [{ event: 'start' | 'stdin-end', pid, auth, at }], `auth` for `claude auth status`.
export function claudeTimes(w, i) {
  const file = path.join(w.world.base, `times-${i}.jsonl`);
  w.envs[i].FAKE_CLAUDE_TIMES = file;
  return () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
}
export const runStarts = (times) => times().filter((t) => !t.auth && t.event === 'start');
// A held stand-in Claude writes its start line only once its Node process is up (tens of ms),
// and a push that fails sooner ends it before then. A test that looks for that line after a push
// made to fail lets the push go on only once the line is there: a condition, never a sleep. The
// push refused before Claude has started is its own test (with a slowed stand-in).
export function heldStartsFirst(engine, times) {
  const holdStart = engine.holdStart.bind(engine);
  engine.holdStart = async (...args) => {
    const before = runStarts(times).length;
    const held = await holdStart(...args);
    if (held?.handle) await until(() => runStarts(times).length > before, 'the held Claude to write its start', 5000);
    return held;
  };
}
// Given input: an input ended with nothing in it (a held Claude dropped, endHeld) is not.
export const runInputs = (times) => times().filter((t) => !t.auth && t.event === 'stdin-end' && t.bytes > 0);
export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

// The remote holds every push to a data branch while `hold()` is in force (held() is true once one
// waits), and refuses them after `refuse()`. A wait ends after about a minute whatever happens, so a
// failed test leaves no shell behind.
export function dataHook(w) {
  const at = (name) => path.join(w.world.remote, name);
  fs.writeFileSync(at(path.join('hooks', 'pre-receive')), `#!/bin/sh
while read old new ref; do
  case "$ref" in
    refs/heads/conflab-data/*)
      if [ -f lose-data ]; then
        rm -f lose-data
        : > lost-data
        echo "error: cannot lock ref '$ref': is at $new but expected $old" >&2
        exit 1
      fi
      if [ -f hold-data ]; then
        : > held-data
        i=0
        while [ -f hold-data ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
      fi
      if [ -f refuse-data ]; then echo "refused by the test" >&2; exit 1; fi;;
  esac
done
exit 0
`, { mode: 0o755 });
  return {
    hold: () => fs.writeFileSync(at('hold-data'), ''),
    release: () => fs.rmSync(at('hold-data'), { force: true }),
    held: () => fs.existsSync(at('held-data')),
    refuse: () => fs.writeFileSync(at('refuse-data'), ''),
    // The next data push loses as a race at the server does (a ref lock): once.
    lose: () => fs.writeFileSync(at('lose-data'), ''),
    lost: () => fs.existsSync(at('lost-data')),
  };
}

// ---- changes that come in from outside Conflab on the session's code branch ----------------

export const tip = async (w, id) => (await git(w.world.remote, ['rev-parse', `conflab/${id}`])).stdout.trim();
export const parentsOf = async (repo, sha) => (await git(repo, ['show', '-s', '--format=%P', sha])).stdout.trim().split(' ');

export const ZED = { user: 'zedkarl', host: 'zedbox.local' };

// ---- a fast session start (plan 2026-12-17 fast-session-start) ---------------------------

// What a start of session `id` left in clone `root`: the branch the folder is on, the local
// branches of the session, its private data folder, its worktree and the code branch's upstream.
export async function startLeft(root, id) {
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', `refs/heads/conflab/${id}`, `refs/heads/conflab-data/${id}`])).stdout.trim();
  const upstream = (await git(root, ['config', '--get', `branch.conflab/${id}.remote`], { allowFail: true })).stdout.trim();
  const worktrees = (await git(root, ['worktree', 'list', '--porcelain'])).stdout;
  return {
    branch: (await git(root, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(),
    refs, upstream,
    dataFolder: fs.existsSync(await dataDir(root, id)),
    worktree: worktrees.includes(`conflab-data/${id}`) || worktrees.includes(path.join('conflab', 'data', id)),
  };
}
export const leftNothing = { branch: 'main', refs: '', upstream: '', dataFolder: false, worktree: false };
// The session branches on the remote: name -> sha.
export async function remoteSession(w, id) {
  const out = (await git(w.world.remote, ['for-each-ref', '--format=%(objectname) %(refname)', `refs/heads/conflab/${id}`, `refs/heads/conflab-data/${id}`])).stdout;
  return Object.fromEntries(out.split('\n').filter(Boolean).map((l) => l.split(' ').reverse()));
}
// The prompt box text of a prompt that waits for Claude (the fake answers once its gate is open).
export const startText = (word) => `${word} [[write ${word}.txt 1]]`;

// ---- a fast join (plan 2026-12-17 fast-session-start, Task 2) ----------------------------

// Every ref of clone `root`, the session's private data folder and the worktree list: what a join
// that was refused before it began must leave as it was.
export async function joinLeft(root, id) {
  return {
    branch: (await git(root, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(),
    refs: (await git(root, ['for-each-ref', '--format=%(objectname) %(refname)'])).stdout,
    dataFolder: fs.existsSync(await dataDir(root, id)),
    worktrees: (await git(root, ['worktree', 'list', '--porcelain'])).stdout,
  };
}
export const peopleOnRemote = async (w, id) => (await git(w.world.remote, ['ls-tree', '--name-only', `refs/heads/conflab-data/${id}`, 'people/'])).stdout
  .split('\n').filter(Boolean).map((p) => path.basename(p, '.json')).sort();
export const branchOf = async (root) => (await git(root, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim();

export const JOIN_GIT_MAX = 12 + NAMES_GIT;
export const remoteRefs = async (w) => (await git(w.world.remote, ['for-each-ref', '--format=%(objectname) %(refname)'])).stdout;
// What a refusal must leave as it was here: joinLeft, the commit, and the files with their state.
export const hereLeft = async (root, id) => ({
  ...(await joinLeft(root, id)), head: await headSha(root), files: (await fsp.readdir(root)).sort(),
  status: (await git(root, ['status', '--porcelain'])).stdout,
});
