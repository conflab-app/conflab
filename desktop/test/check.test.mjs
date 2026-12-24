import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { CHECK_LIMIT_MS, fixOf, startCheck } from '../lib/check.mjs';

// What utilityProcess.fork() returns, as far as check.mjs uses it.
function fakeChild() {
  const child = new EventEmitter();
  child.sent = [];
  child.postMessage = (m) => { child.sent.push(m); };
  return child;
}
const start = (more) => {
  const child = fakeChild();
  let killed = 0;
  const check = startCheck({ fork: () => child, forceKill: () => { killed += 1; }, ...more });
  return { child, check, killed: () => killed };
};
const LINES = [
  { id: 'git', ok: false, text: 'Git is not installed', fix: { url: 'https://git-scm.com/downloads' } },
  { id: 'claude', ok: true, text: 'Claude Code is ready', fix: null },
  { id: 'sign-in', ok: false, text: 'Claude Code is not signed in', fix: { command: 'claude auth login' } },
];

test('the lines the check found, and its process is ended', async () => {
  const { child, check, killed } = start();
  child.emit('message', { type: 'checked', lines: LINES });
  assert.deepEqual(await check.lines, LINES);
  assert.equal(killed(), 1);
  child.emit('exit', 0);
  await check.exited;
});

test('no lines when the process ends without an answer, or never gives one', async () => {
  const gone = start();
  gone.child.emit('exit', 1);
  assert.deepEqual(await gone.check.lines, []);
  const silent = start({ limitMs: 20 });
  assert.deepEqual(await silent.check.lines, []);
  assert.equal(silent.killed(), 1);
  assert.ok(CHECK_LIMIT_MS > 30000, 'the check\'s own limits, 15 seconds a line, come first');
});

test('stop() asks first, so that the check ends what it started, then ends it by force', async () => {
  const { child, check, killed } = start({ killAfterMs: 20 });
  const exited = check.stop();
  assert.deepEqual(child.sent, [{ type: 'stop' }]);
  assert.equal(killed(), 0);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(killed(), 1);
  child.emit('exit', 0);
  await exited;
  assert.equal(check.stop(), exited, 'stopping again is the same');
  assert.equal(child.sent.length, 1);
});

test('a fix is looked up by the line\'s id; anything else from the page is refused', () => {
  assert.equal(fixOf(LINES, 'sign-in', 'command'), 'claude auth login');
  assert.equal(fixOf(LINES, 'git', 'url'), 'https://git-scm.com/downloads');
  for (const id of ['claude', 'git', 'rm -rf /', '__proto__', '', null, undefined, 3, ['sign-in'], { id: 'sign-in' }]) {
    assert.equal(fixOf(LINES, id, 'command'), null, String(id));
  }
  assert.equal(fixOf(LINES, 'sign-in', 'url'), null);
  assert.equal(fixOf(LINES, 'https://example.com/', 'url'), null);
  assert.equal(fixOf([], 'git', 'url'), null, 'nothing before a check');
});

test('the check\'s process is packed into the app', () => {
  const { build } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(build.files.includes('check-host.mjs'));
});
