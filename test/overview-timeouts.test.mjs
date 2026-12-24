// The overview when a read of git fails or runs into its time limit (history-timeouts.test.mjs has the
// read of the history, overview.test.mjs the rest).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { git } from '../src/git.mjs';
import { checkProject, newCache } from '../src/overview.mjs';
import { iso, KARL, commit, push, pushData, reply, opts } from './helpers/overview.mjs';

describe('a session log whose read keeps timing out (G6)', () => {
  test('is unreadable, its turns show as outside work, it holds up no other session and is not read again until it moves', {
    skip: process.platform === 'win32'
      && 'needs a shell script named git first on PATH; without a shell, Windows only starts git.exe',
  }, async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    const was = process.env.PATH;
    try {
      const [K, R] = world.clones;
      const turns = {};
      const tips = {};
      for (const id of ['aaa', 'bbb-slow', 'ccc']) {
        await git(K, ['checkout', '-q', '-b', `conflab/${id}`, 'main']);
        turns[id] = await commit(K, KARL, `${id}.txt`, `conflab: ${id}`);
        await push(K, `conflab/${id}`);
        tips[id] = await pushData(K, id, { title: id, createdBy: 'karl', people: [], log: [reply('karl', turns[id], iso(5), `Turn ${id}`)] });
      }
      // A stand-in for git, first on PATH: a command naming the slow session's data tip (only the
      // log read names a data tip) notes the call and sleeps; every other command runs git.
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      const calls = path.join(world.base, 'slow-calls');
      const bin = path.join(world.base, 'slow-bin');
      await fsp.mkdir(bin);
      await fsp.writeFile(path.join(bin, 'git'), [
        '#!/bin/sh',
        `case " $* " in *" ${tips['bbb-slow']} "*) echo x >> '${calls}'; exec sleep 30;; esac`,
        `exec '${real}' "$@"`, '',
      ].join('\n'), { mode: 0o755 });
      process.env.PATH = `${bin}${path.delimiter}${was}`;
      const slowReads = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0);
      const check = (cache) => checkProject(R, opts(cache, { timeouts: { read: 3000 } }));
      const kinds = (o) => ['aaa', 'bbb-slow', 'ccc'].map((id) => o.commits[turns[id]].kind);

      // One read of the three logs times out; read one by one, the first is read, the slow one
      // times out again and the read stops there. The check completes.
      const cache = newCache();
      const first = await check(cache);
      assert.equal(first.kind, 'new');
      assert.equal(slowReads(), 2);
      assert.equal(first.overview.unreadable, 1);
      assert.deepEqual(kinds(first.overview), ['turn', 'outside', 'outside']);
      assert.equal(first.overview.lanes.find((l) => l.key === 's:bbb-slow').label, 'bbb-slow');
      assert.equal(cache.key, null, 'a log not reached: the next check reads on');
      // The next check reads the log after it, and not the slow one again.
      const second = await check(cache);
      assert.equal(slowReads(), 2);
      assert.equal(second.overview.unreadable, 1);
      assert.deepEqual(kinds(second.overview), ['turn', 'outside', 'turn']);
      assert.deepEqual(await check(cache), { kind: 'same' });
      assert.equal(slowReads(), 2);
      // Its tip moves: its log is read again.
      await pushData(K, 'bbb-slow', { title: 'Moved', createdBy: 'karl', people: [], log: [reply('karl', turns['bbb-slow'], iso(6), 'Moved on')] });
      const moved = await check(cache);
      assert.equal(moved.overview.unreadable, 0);
      assert.deepEqual(kinds(moved.overview), ['turn', 'turn', 'turn']);
    } finally {
      process.env.PATH = was;
      await world.cleanup();
    }
  });
});
