import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEAD_PID } from './helpers/lock.mjs';
import { makeWorld } from './helpers/world.mjs';
import { git, gitDir } from '../src/git.mjs';
import { ConflabError } from '../src/errors.mjs';
import { launch, CLOSE_WAIT_MS } from '../src/launch.mjs';
import { Engine } from '../src/engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'helpers', 'fake-claude.mjs');

const ALREADY = 'Conflab is already running for this folder. Use the Conflab that is already open (a Conflab window, '
  + 'or the terminal window that says "Conflab is running"), or close it first.';
const lockFile = async (root) => path.join(await gitDir(root), 'conflab', 'running.json');
const exists = (file) => fsp.access(file).then(() => true, () => false);
const state = (app) => fetch(`http://127.0.0.1:${app.server.port}/api/state`, {
  headers: { 'X-Conflab-Token': app.server.token },
});

describe('launch', () => {
  let world;
  let base;
  const ceiling = process.env.GIT_CEILING_DIRECTORIES;

  before(async () => {
    world = await makeWorld(['Karl']);
    base = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab launch é '));
    // A temp folder inside some other repository must not count as a git project.
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(base);
  });
  after(async () => {
    if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = ceiling;
    await world.cleanup();
    await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test('CLOSE_WAIT_MS is the 10 seconds the command has always allowed', () => {
    assert.equal(CLOSE_WAIT_MS, 10000);
  });

  test('starts the engine and the server, and stop() shuts both down', { timeout: 30000 }, async () => {
    const app = await launch({ cwd: world.clones[0], name: 'Karl Test', port: 0, claudePath: FAKE });
    try {
      assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]{48}$/);
      assert.equal(app.url, app.server.url);
      assert.equal(app.projectName, 'Karl');
      assert.equal(await fsp.realpath(app.root), await fsp.realpath(world.clones[0]));
      const res = await state(app);
      assert.equal(res.status, 200);
      const { view } = await res.json();
      assert.equal(view.me.name, 'Karl Test');
      assert.equal(view.project.name, 'Karl');
    } finally {
      const first = app.stop();
      assert.equal(app.stop(), first, 'a second stop() is the same shutdown');
      await first;
    }
    assert.equal(app.engine.closed, true);
    await assert.rejects(state(app), 'the server no longer answers');
  });

  test('the engine gets the ChatGPT sign-in it was started with, and none by default', { timeout: 30000 }, async () => {
    // On Windows ChatGPT is refused: it is not offered, and the sign-in is asked for once, only so that one
    // still stored there can be ended.
    const refused = process.platform === 'win32';
    let asked = 0;
    const chatgpt = { status: async () => { asked += 1; return { signedIn: false }; } };
    for (const [options, expected] of [[{ chatgpt }, chatgpt], [{}, null]]) {
      const app = await launch({ cwd: world.clones[0], port: 0, claudePath: FAKE, ...options });
      try {
        assert.equal(app.engine.chatgpt, expected);
        const { ai } = app.engine.view();
        if (refused) await app.engine.gpt.looking;   // asked in the background, once Codex was looked for
        assert.deepEqual([ai.tool, ai.chatgpt.offered, ai.chatgpt.signedIn, asked], ['claude', expected !== null && !refused, false, refused ? 1 : 0], 'nothing more is asked for a person who uses Claude');
      } finally {
        await app.stop();
      }
    }
  });

  test('one Conflab per clone: a second launch is refused while the first runs, and works once it stopped', { timeout: 60000 }, async () => {
    const root = world.clones[0];
    const file = await lockFile(root);
    const first = await launch({ cwd: root, port: 0, claudePath: FAKE });
    let second = null;
    try {
      const lock = JSON.parse(await fsp.readFile(file, 'utf8'));
      assert.deepEqual(Object.keys(lock).sort(), ['pid', 'port', 'startedAt']);
      assert.equal(lock.pid, process.pid);
      assert.equal(lock.port, first.server.port);
      assert.ok(Number.isFinite(Date.parse(lock.startedAt)));
      // Also from a folder inside the project: it is the same clone.
      for (const cwd of [root, path.join(root, 'deep')]) {
        await fsp.mkdir(path.join(root, 'deep'), { recursive: true });
        await assert.rejects(launch({ cwd, port: 0, claudePath: FAKE }), (err) => {
          assert.ok(err instanceof ConflabError);
          assert.equal(err.code, 'already-running');
          assert.equal(err.message, ALREADY);
          assert.equal(err.detail.root, first.root);
          return true;
        });
      }
      assert.deepEqual(JSON.parse(await fsp.readFile(file, 'utf8')), lock, 'a refused launch leaves the lock alone');
      assert.equal((await state(first)).status, 200, 'the first one runs on');
    } finally {
      await first.stop();
    }
    assert.equal(await exists(file), false, 'stop() removes the lock');
    try {
      second = await launch({ cwd: root, port: 0, claudePath: FAKE });
      assert.equal((await state(second)).status, 200);
    } finally {
      await second?.stop();
    }
    assert.equal(await exists(file), false);
  });

  test('a lock left by a Conflab that is gone, or one that cannot be read, is replaced', { timeout: 60000 }, async () => {
    const root = world.clones[0];
    const file = await lockFile(root);
    const now = new Date().toISOString();
    const stale = [
      JSON.stringify({ pid: DEAD_PID, port: 4747, startedAt: now }),
      JSON.stringify({ pid: DEAD_PID, port: null, startedAt: now }),
      // Alive, but nothing answers on its port: a Conflab of this process that crashed while serving.
      JSON.stringify({ pid: process.pid, port: 1, startedAt: now }),
      // Alive, no port yet, but older than the two minutes a start may take: it never got going.
      JSON.stringify({ pid: process.pid, port: null, startedAt: new Date(Date.now() - 121000).toISOString() }),
      '{ not json', '', JSON.stringify([1, 2]), JSON.stringify({ pid: 'x' }), JSON.stringify({ pid: -1, port: 4747 }),
    ];
    for (const text of stale) {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, text);
      const app = await launch({ cwd: root, port: 0, claudePath: FAKE });
      try {
        const lock = JSON.parse(await fsp.readFile(file, 'utf8'));
        assert.equal(lock.pid, process.pid, text);
        assert.equal(lock.port, app.server.port, text);
      } finally {
        await app.stop();
      }
      assert.equal(await exists(file), false, text);
    }
    // No leftovers next to it.
    const names = await fsp.readdir(path.dirname(file));
    assert.deepEqual(names.filter((n) => n.startsWith('running.json')), []);
  });

  test('a lock still starting (no port yet, alive, under two minutes old) counts as running', async () => {
    const root = world.clones[0];
    const file = await lockFile(root);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const lock = JSON.stringify({ pid: process.pid, port: null, startedAt: new Date(Date.now() - 90000).toISOString() });
    await fsp.writeFile(file, lock);
    try {
      await assert.rejects(launch({ cwd: root, port: 0, claudePath: FAKE }), { code: 'already-running' });
      assert.equal(await fsp.readFile(file, 'utf8'), lock, 'not removed: it is not the refused launch\'s');
    } finally {
      await fsp.rm(file, { force: true });
    }
  });

  test('a start whose lock was taken over while it started (judged gone) fails with already-running, not runs unlocked', { timeout: 60000 }, async () => {
    const root = world.clones[0];
    const file = await lockFile(root);
    const theirs = JSON.stringify({ pid: process.pid, port: null, startedAt: '2001-01-01T00:00:00.000Z' });
    // After this start has its lock, before its server listens, another start replaces it.
    const realInit = Engine.prototype.init;
    Engine.prototype.init = async function (...args) {
      await fsp.writeFile(file, theirs);
      return realInit.apply(this, args);
    };
    const started = launch({ cwd: root, port: 0, claudePath: FAKE });
    const result = await started.then((app) => app, (err) => err);
    Engine.prototype.init = realInit;
    try {
      assert.ok(result instanceof ConflabError, 'launch must not run without its lock');
      assert.equal(result.code, 'already-running');
      assert.equal(await fsp.readFile(file, 'utf8'), theirs, 'the other start\'s lock is left alone');
    } finally {
      if (!(result instanceof Error)) await result.stop();
      await fsp.rm(file, { force: true });
    }
  });

  test('a lock that cannot be written (a program holds the folder on Windows): launch fails with lock-write, plain words', { timeout: 60000 }, async () => {
    const root = world.clones[0];
    const file = await lockFile(root);
    const realInit = Engine.prototype.init;
    const realRename = fsp.rename;
    Engine.prototype.init = async function (...args) {
      const r = await realInit.apply(this, args);
      fsp.rename = async (from, to) => {
        if (to === file) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        return realRename(from, to);
      };
      return r;
    };
    const result = await launch({ cwd: root, port: 0, claudePath: FAKE }).then((app) => app, (err) => err);
    Engine.prototype.init = realInit;
    fsp.rename = realRename;
    try {
      assert.ok(result instanceof ConflabError, String(result?.stack ?? result));
      assert.equal(result.code, 'lock-write');
      assert.equal(result.message, "Conflab could not write its lock file in this project's .git folder. Close other programs "
        + 'that are using the folder and try again.');
      assert.equal(await exists(file), false, 'its lock is released');
    } finally {
      if (!(result instanceof Error)) await result.stop();
      await fsp.rm(file, { force: true });
    }
  });

  test('two launches at the same moment: exactly one wins', { timeout: 60000 }, async () => {
    const root = world.clones[0];
    const results = await Promise.allSettled([1, 2, 3].map(() => launch({ cwd: root, port: 0, claudePath: FAKE })));
    const won = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    try {
      assert.equal(won.length, 1);
      for (const r of results.filter((x) => x.status === 'rejected')) assert.equal(r.reason.code, 'already-running');
    } finally {
      for (const app of won) await app.stop();
    }
    assert.equal(await exists(await lockFile(root)), false);
  });

  test('a folder inside the project starts the project', { timeout: 30000 }, async () => {
    const sub = path.join(world.clones[0], 'deep', 'er');
    await fsp.mkdir(sub, { recursive: true });
    const app = await launch({ cwd: sub, port: 0, claudePath: FAKE });
    try {
      assert.equal(app.projectName, 'Karl');
    } finally {
      await app.stop();
    }
  });

  test('a folder that is not a git project rejects with the plain message', async () => {
    const dir = path.join(base, 'plain');
    await fsp.mkdir(dir);
    await assert.rejects(launch({ cwd: dir, port: 0, claudePath: FAKE }), (err) => {
      assert.ok(err instanceof ConflabError);
      assert.equal(err.code, 'not-a-repo');
      assert.equal(err.message, 'This folder is not inside a git repository.');
      return true;
    });
  });

  test('a folder that does not exist rejects with a ConflabError, not a crash', async () => {
    await assert.rejects(launch({ cwd: path.join(base, 'gone'), port: 0, claudePath: FAKE }), (err) => {
      assert.ok(err instanceof ConflabError, String(err?.stack ?? err));
      assert.equal(err.code, 'folder-missing');
      assert.equal(err.message, 'The project folder is unavailable. Check its location.');
      return true;
    });
  });

  test('a project without origin rejects and leaves the engine closed', async () => {
    const dir = path.join(base, 'no-origin');
    await fsp.mkdir(dir);
    await git(dir, ['init', '-b', 'main']);
    await assert.rejects(launch({ cwd: dir, port: 0, claudePath: FAKE }), (err) => {
      assert.ok(err instanceof ConflabError);
      assert.equal(err.code, 'no-remote');
      return true;
    });
    assert.equal(await exists(await lockFile(dir)), false, 'a failed launch leaves no lock');
  });
});
