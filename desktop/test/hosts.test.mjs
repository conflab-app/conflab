import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { KILL_AFTER_MS, START_TIMEOUT_MS, HostError, emptyGitValues, restoreGitValues, hostEnv, startHost, refusedRoot } from '../lib/hosts.mjs';

// What utilityProcess.fork() returns, as far as hosts.mjs uses it.
function fakeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.sent = [];
  child.kills = 0;
  child.postMessage = (m) => { child.sent.push(m); };
  child.kill = () => { child.kills += 1; return true; };
  return child;
}
const READY = { type: 'ready', url: 'http://127.0.0.1:5000/?t=abc', root: '/p/demo', projectName: 'demo' };
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test('the limits: 12 seconds to stop (the host allows itself 10), 2 minutes to start', () => {
  assert.equal(KILL_AFTER_MS, 12000);
  assert.equal(START_TIMEOUT_MS, 120000);
});

test('hostEnv sets the PATH and removes every ELECTRON_ variable, in any letter case', () => {
  const env = { PATH: '/usr/bin', HOME: '/h', ELECTRON_RUN_AS_NODE: '1', electron_no_asar: '1', ELECTRONIC: 'kept', GONE: undefined };
  assert.deepEqual(hostEnv(env, '/a:/b', 'darwin'), { PATH: '/a:/b', HOME: '/h', ELECTRONIC: 'kept' });
  assert.deepEqual(env.PATH, '/usr/bin', 'the env it was given is not changed');
});

test('hostEnv on Windows leaves the PATH alone, whatever its letter case', () => {
  assert.deepEqual(hostEnv({ Path: 'C:\\Windows', ELECTRON_ENABLE_LOGGING: '1' }, 'ignored', 'win32'), { Path: 'C:\\Windows' });
});

test('ready resolves with the link, the folder and the project name', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child });
  assert.equal(host.pid, 4242);
  child.emit('message', READY);
  assert.deepEqual(await host.ready, { url: READY.url, root: '/p/demo', projectName: 'demo' });
  child.emit('exit', 0);
  await host.exited;
});

test('a host that says it failed rejects ready with its code and message, and is ended', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child });
  child.emit('message', { type: 'failed', code: 'not-a-repo', message: 'This folder is not inside a git repository.' });
  await assert.rejects(host.ready, (err) => {
    assert.ok(err instanceof HostError);
    assert.equal(err.code, 'not-a-repo');
    assert.equal(err.message, 'This folder is not inside a git repository.');
    return true;
  });
  assert.equal(child.kills, 1);
  child.emit('exit', 1);
  assert.deepEqual(await host.exited, { code: 1, expected: false, message: null });
});

test('a host refused because Conflab already runs for the project carries that project\'s root', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child });
  child.emit('message', { type: 'failed', code: 'already-running', message: 'Conflab is already running for this folder.', root: '/p/demo' });
  await assert.rejects(host.ready, (err) => {
    assert.ok(err instanceof HostError);
    assert.equal(err.code, 'already-running');
    assert.equal(err.root, '/p/demo');
    assert.equal(refusedRoot(err), '/p/demo');
    return true;
  });
  child.emit('exit', 1);
  await host.exited;
});

test('refusedRoot: the root only of an already-running refusal that names one', () => {
  assert.equal(refusedRoot(new HostError('already-running', 'x', '/p/demo')), '/p/demo');
  assert.equal(refusedRoot(new HostError('already-running', 'x')), null);
  assert.equal(refusedRoot(new HostError('already-running', 'x', '')), null);
  assert.equal(refusedRoot(new HostError('not-a-repo', 'x', '/p/demo')), null);
  assert.equal(refusedRoot(null), null);
  // A root that is not text is not taken from the host's message.
  const child = fakeChild();
  const host = startHost({ fork: () => child });
  child.emit('message', { type: 'failed', code: 'already-running', message: 'x', root: { evil: 1 } });
  return assert.rejects(host.ready, (err) => err.root === null && refusedRoot(err) === null);
});

test('a host that exits before it is ready rejects ready', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child });
  child.emit('exit', 9);
  await assert.rejects(host.ready, (err) => err instanceof HostError && err.code === 'host-exited');
  assert.deepEqual(await host.exited, { code: 9, expected: false, message: null });
});

test('a host that never answers is ended after the start limit', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child, startTimeoutMs: 30 });
  await assert.rejects(host.ready, (err) => err instanceof HostError && err.code === 'start-timeout');
  assert.equal(child.kills, 1);
  child.emit('message', READY); // too late: ignored
  child.emit('exit', null);
  assert.deepEqual(await host.exited, { code: null, expected: false, message: null });
});

test('stop() sends "stop" once and resolves when the host has exited; no force is used', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child, killAfterMs: 50 });
  child.emit('message', READY);
  await host.ready;
  const first = host.stop();
  assert.equal(host.stop(), first);
  assert.deepEqual(child.sent, [{ type: 'stop' }]);
  child.emit('exit', 0);
  assert.deepEqual(await first, { code: 0, expected: true, message: null });
  await tick(80);
  assert.equal(child.kills, 0, 'the kill timer was cancelled');
});

test('a host that ignores "stop" is ended by force after the limit', async () => {
  const child = fakeChild();
  child.kill = () => { child.kills += 1; setImmediate(() => child.emit('exit', null)); return true; };
  const host = startHost({ fork: () => child, killAfterMs: 30 });
  child.emit('message', READY);
  await host.ready;
  assert.deepEqual(await host.stop(), { code: null, expected: true, message: null });
  assert.equal(child.kills, 1);
});

test('stop() while still starting ends the wait for ready too', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child });
  const stopped = host.stop();
  child.emit('exit', 0);
  await assert.rejects(host.ready, (err) => err.code === 'host-exited');
  assert.equal((await stopped).expected, true);
});

test('stop() after the host has gone resolves at once and sends nothing', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child });
  child.emit('message', READY);
  await host.ready;
  child.emit('exit', 3);
  assert.deepEqual(await host.stop(), { code: 3, expected: false, message: null });
  assert.deepEqual(child.sent, []);
});

test('a crash is reported with what the host said before it went', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child });
  child.emit('message', READY);
  await host.ready;
  child.emit('message', { type: 'crashed', message: 'TypeError: boom' });
  child.emit('exit', 1);
  assert.deepEqual(await host.exited, { code: 1, expected: false, message: 'TypeError: boom' });
});

test('messages that make no sense are ignored', async () => {
  const child = fakeChild();
  const host = startHost({ fork: () => child, startTimeoutMs: 40 });
  for (const m of [null, 'ready', 7, {}, { type: 'ready' }, { type: 'ready', url: 5 }, { type: 'other' }]) child.emit('message', m);
  await assert.rejects(host.ready, (err) => err.code === 'start-timeout');
  child.emit('exit', null);
});

test('a postMessage or kill that throws (the process is already gone) does not escape', async () => {
  const child = fakeChild();
  child.postMessage = () => { throw new Error('gone'); };
  child.kill = () => { throw new Error('gone'); };
  const host = startHost({ fork: () => child, killAfterMs: 10 });
  child.emit('message', READY);
  await host.ready;
  const stopped = host.stop();
  await tick(40);
  child.emit('exit', 0);
  assert.equal((await stopped).expected, true);
});

test('forceKill, when given, is what ends a host that ignores "stop"', async () => {
  const child = fakeChild();
  const killed = [];
  const forceKill = (c) => { killed.push(c); setImmediate(() => c.emit('exit', null)); };
  const host = startHost({ fork: () => child, killAfterMs: 20, forceKill });
  child.emit('message', READY);
  await host.ready;
  await host.stop();
  assert.deepEqual(killed, [child]);
  assert.equal(child.kills, 0);
});

test('only explicitly empty Git settings survive as empty in the host', () => {
  const env = hostEnv({ GIT_CONFIG_COUNT: '3', GIT_CONFIG_VALUE_0: '', GIT_CONFIG_VALUE_1: 'keep', OTHER: '' }, '/bin');
  const names = emptyGitValues(env);
  assert.deepEqual(names, ['GIT_CONFIG_VALUE_0']);
  delete env.GIT_CONFIG_VALUE_0;
  restoreGitValues(env, [...names, 'GIT_CONFIG_VALUE_1', 'HOME']);
  assert.equal(env.GIT_CONFIG_VALUE_0, '');
  assert.equal(env.GIT_CONFIG_VALUE_1, 'keep');
  assert.equal(env.GIT_CONFIG_VALUE_2, undefined);
  assert.equal(env.HOME, undefined);
});

test('the update line: told to a running host only, and a dismiss in its window comes back', async () => {
  const child = fakeChild();
  const dismissed = [];
  const host = startHost({ fork: () => child, onUpdateDismissed: (version) => dismissed.push(version) });
  const update = { version: '0.3.1', url: 'https://example.com/v0.3.1' };
  host.showUpdate(update);
  assert.deepEqual(child.sent, [], 'not before it has started');
  child.emit('message', READY);
  await host.ready;
  host.showUpdate(update);
  host.showUpdate(null);
  assert.deepEqual(child.sent, [{ type: 'update', update }, { type: 'update', update: null }]);
  child.emit('message', { type: 'update-dismissed', version: '0.3.1' });
  assert.deepEqual(dismissed, ['0.3.1']);
  child.postMessage = () => { throw new Error('gone'); };
  host.showUpdate(update); // a host just gone is no error
  child.emit('exit', 0);
  await host.exited;
});

test('an alert of a host is passed on, as text', async () => {
  const child = fakeChild();
  const alerts = [];
  const host = startHost({ fork: () => child, onAlert: (alert) => alerts.push(alert) });
  child.emit('message', READY);
  await host.ready;
  child.emit('message', { type: 'alert', title: 'You have control', body: 'x', more: 1 });
  child.emit('message', { type: 'alert' });
  assert.deepEqual(alerts, [{ title: 'You have control', body: 'x' }, { title: '', body: '' }]);
  child.emit('exit', 0);
  await host.exited;
});
