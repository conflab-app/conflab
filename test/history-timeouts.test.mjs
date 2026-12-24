// The overview when the read of the history fails or runs into its time limit: 10 seconds, so it has a file of
// its own, with a name that does not come last (overview-timeouts.test.mjs has the other read).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { git, headSha } from '../src/git.mjs';
import { checkProject, newCache, HISTORY_MAX } from '../src/overview.mjs';
import { STRANGER, commit, push, opts, traced } from './helpers/overview.mjs';

describe('a history read that fails (D8, E1)', () => {
  test('the lanes are still drawn, with historyError and no rows; the next check reads the history again, though no lane tip moved', {
    skip: process.platform === 'win32'
      && 'needs a shell script named git first on PATH; without a shell, Windows only starts git.exe',
  }, async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    const was = process.env.PATH;
    try {
      const [K, R] = world.clones;
      await git(K, ['checkout', '-q', '-b', 'feature/y']);
      const f = await commit(K, STRANGER, 'y.txt', 'Feature y');
      await push(K, 'feature/y');
      // A stand-in for git, first on PATH: the history read (the only command with
      // --max-count=HISTORY_MAX) fails or hangs as the mode file says; every other command runs git.
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      const mode = path.join(world.base, 'history-mode');
      const bin = path.join(world.base, 'history-bin');
      await fsp.mkdir(bin);
      await fsp.writeFile(path.join(bin, 'git'), [
        '#!/bin/sh',
        `case " $* " in *" --max-count=${HISTORY_MAX} "*)`,
        `  case "$(cat '${mode}' 2>/dev/null)" in`,
        "    fail) printf 'warning: something odd\\nfatal: the history is unreadable\\n\\n' >&2; exit 128;;",
        '    slow) exec sleep 30;;',
        '  esac;;',
        'esac',
        `exec '${real}' "$@"`, '',
      ].join('\n'), { mode: 0o755 });
      process.env.PATH = `${bin}${path.delimiter}${was}`;
      const check = (cache) => checkProject(R, opts(cache, { timeouts: { read: 10000 } }));
      const keys = (o) => o.lanes.map((l) => l.key);

      const cache = newCache();
      await fsp.writeFile(mode, 'fail');
      const failed = await check(cache);
      assert.equal(failed.kind, 'new');
      assert.deepEqual(keys(failed.overview), ['main', 'b:feature/y']);
      assert.deepEqual(failed.overview.lanes[1].dots, [f]);
      assert.equal(failed.overview.historyError, 'fatal: the history is unreadable');
      assert.deepEqual([failed.overview.rows, failed.overview.rowsCut], [[], false]);
      // Nothing moved; the failure is not kept, so this is no "same": the history is tried again.
      await fsp.writeFile(mode, 'slow');
      const slow = await check(cache);
      assert.equal(slow.kind, 'new');
      assert.deepEqual(keys(slow.overview), ['main', 'b:feature/y']);
      assert.equal(slow.overview.historyError, 'timed out after 10000 ms');
      assert.deepEqual(slow.overview.rows, []);
      // The read works again: the rows are back and the error is gone, still without a tip moving.
      await fsp.rm(mode);
      const { result: back, historyReads } = await traced(() => check(cache));
      assert.equal(historyReads, 1);
      assert.equal(back.kind, 'new');
      assert.equal(back.overview.historyError, null);
      assert.deepEqual(back.overview.rows, [f, await headSha(R)]);
      assert.deepEqual(keys(back.overview), ['main', 'b:feature/y']);
      // Only now is nothing new.
      assert.deepEqual(await check(cache), { kind: 'same' });
    } finally {
      process.env.PATH = was;
      await world.cleanup();
    }
  });

  test('an error that is not git\'s still fails the whole check', async () => {
    const world = await makeWorld(['Karl', 'Reader']);
    try {
      const [, R] = world.clones;
      // A step is not told which command it runs, so the stand-in counts them. With main alone
      // and nothing to fetch: ls-remote, the tips check, the tip times, main's count and log, then
      // the history read, last (no merge, so no D12 read after it).
      const boom = new TypeError('a mistake in Conflab');
      let steps = 0;
      const plain = await checkProject(R, opts(newCache(), { step: (fn) => { steps += 1; return fn(); } }));
      assert.equal(plain.overview.historyError, null);
      assert.equal(steps, 6);
      let n = 0;
      await assert.rejects(checkProject(R, opts(newCache(), {
        step: (fn) => { n += 1; if (n === 6) throw boom; return fn(); },
      })), (err) => err === boom);
    } finally { await world.cleanup(); }
  });
});
