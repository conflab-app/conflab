import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MARK, SCRIPT, parseMarked, extraDirs, mergePath, runShell, resolvePath } from '../lib/shell-path.mjs';

const posixOnly = process.platform === 'win32' ? 'needs a POSIX shell' : false;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('parseMarked returns what is between the markers and ignores shell chatter', () => {
  assert.equal(parseMarked(`Welcome back!\n${MARK}\n/a/bin:/b/bin\n${MARK}\nbye\n`), '/a/bin:/b/bin');
  assert.equal(parseMarked(`${MARK}/a/bin${MARK}`), '/a/bin');
});

test('parseMarked returns null without two markers, for an empty value, or for more than one line', () => {
  assert.equal(parseMarked(''), null);
  assert.equal(parseMarked(null), null);
  assert.equal(parseMarked('/a/bin:/b/bin'), null);
  assert.equal(parseMarked(`${MARK}/a/bin`), null);
  assert.equal(parseMarked(`${MARK}\n\n${MARK}`), null);
  assert.equal(parseMarked(`${MARK}\n/a/bin\nprintenv: oops\n${MARK}`), null);
});

test('the script prints PATH with printenv, so fish gives colons too', () => {
  assert.equal(SCRIPT, `echo ${MARK}; /usr/bin/printenv PATH; echo ${MARK}`);
});

test('extraDirs: the native Claude Code folder and both Homebrew folders', () => {
  assert.deepEqual(extraDirs('/Users/karl'), ['/Users/karl/.local/bin', '/opt/homebrew/bin', '/usr/local/bin']);
});

test('mergePath adds only what is missing, at the end, and drops empties and repeats', () => {
  assert.equal(mergePath('/usr/bin:/bin', ['/opt/homebrew/bin', '/usr/bin']), '/usr/bin:/bin:/opt/homebrew/bin');
  assert.equal(mergePath('/a::/b:/a', []), '/a:/b');
  assert.equal(mergePath('', ['/x']), '/x');
  assert.equal(mergePath(undefined, ['/x']), '/x');
});

test('resolvePath uses the login shell\'s PATH and adds the extra folders', async () => {
  const calls = [];
  const run = async (shell, script, opts) => {
    calls.push({ shell, script, timeoutMs: opts.timeoutMs });
    return `motd\n${MARK}\n/opt/homebrew/bin:/usr/bin:/Users/karl/bin\n${MARK}\n`;
  };
  const got = await resolvePath({
    env: { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' }, platform: 'darwin', home: '/Users/karl', run,
  });
  assert.equal(got, '/opt/homebrew/bin:/usr/bin:/Users/karl/bin:/Users/karl/.local/bin:/usr/local/bin');
  assert.deepEqual(calls, [{ shell: '/bin/zsh', script: SCRIPT, timeoutMs: 5000 }]);
});

test('resolvePath falls back to the current PATH plus the extras when the shell fails, times out or throws', async () => {
  const want = '/usr/bin:/bin:/home/k/.local/bin:/opt/homebrew/bin:/usr/local/bin';
  const base = { env: { SHELL: '/bin/bash', PATH: '/usr/bin:/bin' }, platform: 'linux', home: '/home/k' };
  assert.equal(await resolvePath({ ...base, run: async () => null }), want);
  assert.equal(await resolvePath({ ...base, run: async () => 'no markers here' }), want);
  assert.equal(await resolvePath({ ...base, run: async () => { throw new Error('boom'); } }), want);
});

test('resolvePath picks zsh on a Mac and sh elsewhere when SHELL is not set', async () => {
  const shells = [];
  const run = async (shell) => { shells.push(shell); return null; };
  await resolvePath({ env: { PATH: '/usr/bin' }, platform: 'darwin', home: '/h', run });
  await resolvePath({ env: { PATH: '/usr/bin' }, platform: 'linux', home: '/h', run });
  assert.deepEqual(shells, ['/bin/zsh', '/bin/sh']);
});

test('resolvePath on Windows returns the PATH as it is, whatever its letter case, and asks no shell', async () => {
  const run = async () => { throw new Error('must not be called'); };
  assert.equal(await resolvePath({ env: { Path: 'C:\\Windows;C:\\Git\\cmd' }, platform: 'win32', run }), 'C:\\Windows;C:\\Git\\cmd');
  assert.equal(await resolvePath({ env: {}, platform: 'win32', run }), '');
});

test('runShell returns what a real shell prints', { skip: posixOnly }, async () => {
  const out = await runShell('/bin/sh', 'echo hello', { env: { PATH: process.env.PATH } });
  assert.match(out, /hello/);
});

test('runShell gives up after the time limit and resolves with what was printed so far', { skip: posixOnly, timeout: 5000 }, async () => {
  const started = Date.now();
  const out = await runShell('/bin/sh', 'echo partial; sleep 30', { env: { PATH: process.env.PATH }, timeoutMs: 300 });
  assert.match(out, /partial/);
  assert.ok(Date.now() - started < 3000);
});

test('runShell returns as soon as the closing marker is printed and ends what a start-up file left running', { skip: posixOnly, timeout: 10000 }, async () => {
  // A start-up file that leaves a background process holding stdout: 'close' would only
  // come when that process ends. It is started from ~/.profile, as in real life, and not
  // from the -c script: there an interactive bash (macOS's /bin/sh) puts a background job
  // in a process group of its own, which a start-up file does not do.
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-shell-'));
  const pidFile = path.join(dir, 'pid');
  try {
    await fsp.writeFile(path.join(dir, '.profile'), `sleep 30 &\necho $! > '${pidFile}'\n`);
    const started = Date.now();
    const out = await runShell('/bin/sh', SCRIPT, { env: { PATH: process.env.PATH, HOME: dir }, timeoutMs: 8000 });
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
    assert.ok(parseMarked(out), out);
    const pid = Number(await fsp.readFile(pidFile, 'utf8'));
    const end = Date.now() + 3000;
    while (alive(pid) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(alive(pid), false, 'the background process was ended');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('resolvePath parses what a timed-out shell printed before falling back', async () => {
  const base = { env: { SHELL: '/bin/bash', PATH: '/usr/bin' }, platform: 'linux', home: '/h' };
  // A run that hit its time limit hands back what it had; the markers may already be in it.
  const got = await resolvePath({ ...base, run: async () => `${MARK}\n/x/bin\n${MARK}\n(then it hung)` });
  assert.equal(got, '/x/bin:/h/.local/bin:/opt/homebrew/bin:/usr/local/bin');
});

test('runShell resolves with null for a shell that does not exist', async () => {
  assert.equal(await runShell('/no/such/shell', 'echo hi', { timeoutMs: 2000 }), null);
});

test('resolvePath with the real shell gives a usable PATH', { skip: posixOnly, timeout: 15000 }, async () => {
  const got = await resolvePath({ env: { SHELL: '/bin/sh', PATH: '/usr/bin:/bin', HOME: '/tmp' }, home: '/tmp' });
  const dirs = got.split(':');
  assert.ok(dirs.includes('/usr/bin'), got);
  assert.ok(dirs.includes('/tmp/.local/bin'), got);
});
