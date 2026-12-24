// The button "Sign in to Claude Code" (src/claude-login.mjs), with the stand-in Claude: no browser.
import { spawnSync } from 'node:child_process';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { claudeLogin } from '../src/claude-login.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'fake-claude.mjs');
let base;
before(async () => { base = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-claude-login-')); });
after(() => fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

let n = 0;
function start(more = {}, env = {}) {
  n += 1;
  const [log, times, answer] = ['log', 'times', 'answer'].map((name) => path.join(base, `${name}-${n}`));
  const slow = [];
  const login = claudeLogin({
    claudePath: FAKE, root: base, onSlow: () => slow.push(1),
    env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_TIMES: times, FAKE_CLAUDE_LOGIN: answer, ...env }, ...more,
  });
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { login, slow, calls: () => read(log), pid: () => read(times)[0]?.pid, answer: (code) => fs.writeFileSync(answer, String(code)) };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check) {
  const end = Date.now() + 10000;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => { setTimeout(r, 20); });
  }
}

test('it is started as the person pays, without a key Conflab takes out, and ends as it ended', async () => {
  const keys = { ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't' };
  for (const [pay, argv, code, outcome] of [
    ['subscription', ['auth', 'login'], 0, 'signed-in'], ['api', ['auth', 'login', '--console'], 0, 'signed-in'], ['subscription', ['auth', 'login'], 1, 'failed'],
  ]) {
    const s = start({ pay }, keys);
    await until(() => s.calls().length);
    assert.deepEqual(s.calls()[0].argv, argv);
    assert.equal(s.calls()[0].stdin, '', 'its input is closed');
    assert.equal(s.calls()[0].keyVars.includes('ANTHROPIC_AUTH_TOKEN'), false);
    s.answer(code);
    assert.equal(await s.login.done, outcome);
    assert.deepEqual(s.slow, []);
  }
});

test('nothing it prints is given on or shown', () => {
  const answer = path.join(base, 'at-once');
  fs.writeFileSync(answer, '0');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { claudeLogin } = await import(process.argv[1]);
    const login = claudeLogin({ claudePath: process.argv[2], root: process.cwd() });
    console.log(JSON.stringify([await login.done, Object.keys(login)]));
  `, pathToFileURL(path.join(path.dirname(FAKE), '..', '..', 'src', 'claude-login.mjs')).href, FAKE], {
    cwd: base, encoding: 'utf8', env: { ...process.env, FAKE_CLAUDE_LOGIN: answer },
  });
  assert.deepEqual([r.stdout.trim(), r.stderr], ['["signed-in",["done","cancel"]]', '']);
});

test('slow after a while; a cancel or the limit ends the program', async () => {
  const s = start({ slowMs: 30 });
  await until(() => s.slow.length === 1 && s.pid());
  s.login.cancel();
  assert.equal(await s.login.done, 'cancelled');
  await until(() => !alive(s.pid()));
  s.login.cancel();

  const late = start({ limitMs: 1500 });
  await until(() => late.pid());
  assert.equal(await late.login.done, 'timed-out');
  await until(() => !alive(late.pid()));
});

test('a program that does not start is a sign-in that failed', async () => {
  assert.equal(await claudeLogin({ claudePath: path.join(base, 'none'), root: base }).done, 'failed');
});
