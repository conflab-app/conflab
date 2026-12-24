// "Check this computer" and write access (src/check.mjs), `conflab --check`, and the engine's
// one question about write access. No test here talks to a real server or the real Claude Code.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeWorld } from './helpers/world.mjs';
import { git } from '../src/git.mjs';
import { ConflabError } from '../src/errors.mjs';
import { Engine } from '../src/engine.mjs';
import { accessFrom, checkComputer, checkWriteAccess, LINE_MS } from '../src/check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'helpers', 'fake-claude.mjs');
const BIN = path.join(HERE, '..', 'bin', 'conflab.mjs');
const POSIX_ONLY = process.platform === 'win32' ? 'uses shell scripts as stand-ins' : false;

const GIT_PAGE = { url: 'https://git-scm.com/downloads' };
const CLAUDE_PAGE = { url: 'https://code.claude.com/docs/en/setup' };
const SIGN_IN = { command: 'claude auth login' };
const GIT_READY = { id: 'git', ok: true, text: 'Git is ready', fix: null };
const CLAUDE_READY = { id: 'claude', ok: true, text: 'Claude Code is ready', fix: null };
const SIGNED_IN = { id: 'sign-in', ok: true, text: 'Claude Code is signed in', fix: null };
const NOT_CHECKED = { id: 'sign-in', ok: null, text: 'The sign-in is checked once Claude Code is ready', fix: null };

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  while (!await check()) {
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// A computer that is not this one: the programs in `files` can be run, and answers[<command
// line>] is what each prints. Everything run is kept in `ran`.
function computer(platform, { files = [], answers = {}, signedIn = true, env } = {}) {
  const ran = [];
  return {
    ran,
    options: {
      platform,
      env: env ?? (platform === 'win32' ? { Path: 'C:\\Git\\cmd;C:\\bin', USERPROFILE: 'C:\\Users\\k' } : { PATH: '/usr/bin:/opt/bin', HOME: '/h' }),
      probe: async (p) => (files.includes(p) ? 'exe' : 'none'),
      run: async (file, args) => {
        const line = [file, ...args].join(' ');
        ran.push(line);
        return { code: null, stdout: '', missing: false, timedOut: false, ...(answers[line] ?? { missing: true }) };
      },
      status: async () => {
        ran.push('claude auth status');
        if (signedIn instanceof Error) throw signedIn;
        return { signedIn };
      },
    },
  };
}
const MAC = {
  files: ['/usr/bin/git', '/Library/Developer/CommandLineTools/usr/bin/git', '/opt/bin/claude'],
  answers: {
    '/usr/bin/xcode-select -p': { code: 0, stdout: '/Library/Developer/CommandLineTools\n' },
    'git --version': { code: 0, stdout: 'git version 2.50.1 (Apple Git-155)\n' },
  },
};
const WINDOWS = {
  files: ['C:\\bin\\claude.exe'],
  answers: { 'git --version': { code: 0, stdout: 'git version 2.50.0.windows.1\r\n' } },
};

describe('checkComputer', () => {
  test('a line takes at most 15 seconds', () => assert.equal(LINE_MS, 15000));

  for (const [platform, ready] of [['darwin', MAC], ['win32', WINDOWS]]) {
    test(`${platform}: everything ready`, async () => {
      assert.deepEqual(await checkComputer(computer(platform, ready).options), [GIT_READY, CLAUDE_READY, SIGNED_IN]);
    });

    test(`${platform}: no Claude Code, and so no question about the sign-in`, async () => {
      const c = computer(platform, { ...ready, files: ready.files.filter((f) => !f.includes('claude')) });
      assert.deepEqual(await checkComputer(c.options),
        [GIT_READY, { id: 'claude', ok: false, text: 'Claude Code is not installed', fix: CLAUDE_PAGE }, NOT_CHECKED]);
      assert.ok(!c.ran.includes('claude auth status'));
    });

    test(`${platform}: not signed in, and a sign-in that cannot be read`, async () => {
      assert.deepEqual((await checkComputer(computer(platform, { ...ready, signedIn: false }).options))[2],
        { id: 'sign-in', ok: false, text: 'Claude Code is not signed in', fix: SIGN_IN });
      const failed = new ConflabError('claude-status-failed', 'x');
      assert.deepEqual((await checkComputer(computer(platform, { ...ready, signedIn: failed }).options))[2],
        { id: 'sign-in', ok: false, text: 'Claude Code did not say whether it is signed in', fix: SIGN_IN });
    });

    test(`${platform}: Git that does not start`, async () => {
      const c = computer(platform, { ...ready, answers: { ...ready.answers, 'git --version': { code: 69 } } });
      assert.deepEqual((await checkComputer(c.options))[0],
        { id: 'git', ok: false, text: 'Git is installed but does not start', fix: GIT_PAGE });
    });
  }

  test('a Git older than 2.29 is not ready, and the line names both versions', async () => {
    const at = async (stdout) => (await checkComputer(computer('win32', { ...WINDOWS, answers: { 'git --version': { code: 0, stdout } } }).options))[0];
    for (const [said, found] of [['git version 2.28.1.windows.1', '2.28.1'], ['git version 1.9.5', '1.9.5'], ['git version 2.5', '2.5.0']]) {
      assert.deepEqual(await at(said), { id: 'git', ok: false, text: `Git ${found} is too old: Conflab needs 2.29 or later`, fix: GIT_PAGE });
    }
    for (const said of ['git version 2.29.0', 'git version 3.0.1', 'git version 2.100.0', 'something else']) assert.deepEqual(await at(said), GIT_READY, said);
  });

  test('only an API key in the environment: told that Conflab does not use it, and what to run', async () => {
    const line = { id: 'sign-in', ok: false, text: 'Claude Code is not signed in, and Conflab does not use the API key in ANTHROPIC_API_KEY', fix: { command: 'claude auth login --console' } };
    const at = async (key, signedIn, kind) => {
      const { options } = computer('win32', { ...WINDOWS, signedIn });
      const status = async () => ({ signedIn, kind });
      return (await checkComputer({ ...options, env: { ...options.env, anthropic_api_key: key }, status }))[2];
    };
    assert.deepEqual(await at('not-a-real-key', false, null), line);
    assert.deepEqual(await at(' ', false, null), { id: 'sign-in', ok: false, text: 'Claude Code is not signed in', fix: SIGN_IN });
    assert.deepEqual(await at('not-a-real-key', true, 'subscription'), SIGNED_IN);
    assert.deepEqual(await at('', true, 'settings-key'), { id: 'sign-in', ok: false,
      text: 'Claude Code has an API key in its own settings (ANTHROPIC_API_KEY), which Conflab does not use', fix: { command: 'claude auth login --console' } });
  });

  test('Windows: no Git, and a Claude Code from npm', async () => {
    const c = computer('win32', { files: ['C:\\bin\\claude.cmd'] });
    assert.deepEqual(await checkComputer(c.options), [
      { id: 'git', ok: false, text: 'Git is not installed', fix: GIT_PAGE },
      { id: 'claude', ok: false, text: 'Conflab needs the native Claude Code install', fix: CLAUDE_PAGE },
      NOT_CHECKED,
    ]);
  });

  // /usr/bin/git is on every Mac; without the developer tools, running it opens an install window.
  test('a Mac without the developer tools: Apple\'s git is never run', async () => {
    const line = { id: 'git', ok: false, text: 'Git is not installed', fix: { command: 'xcode-select --install' } };
    const none = computer('darwin', { ...MAC, answers: { ...MAC.answers, '/usr/bin/xcode-select -p': { code: 2 } } });
    assert.deepEqual((await checkComputer(none.options))[0], line);
    assert.ok(!none.ran.includes('git --version'));
    // The folder is still set, but its tools have gone (as after a macOS upgrade).
    const gone = computer('darwin', { ...MAC, files: ['/usr/bin/git', '/opt/bin/claude'] });
    assert.deepEqual((await checkComputer(gone.options))[0], line);
    assert.ok(!gone.ran.includes('git --version'));
  });

  test('a Mac with its own git first on the PATH: the developer tools do not matter', async () => {
    const c = computer('darwin', {
      files: ['/opt/bin/git', '/usr/bin/git', '/opt/bin/claude'], answers: { 'git --version': { code: 0, stdout: 'git version 2.29.0\n' } },
      env: { PATH: '/opt/bin:/usr/bin', HOME: '/h' },
    });
    assert.deepEqual((await checkComputer(c.options))[0], GIT_READY);
    assert.deepEqual(c.ran.filter((l) => l.includes('xcode')), []);
  });

  test('ChatGPT beside Claude: one of the two is enough, the other is optional, and only the app asks', async () => {
    const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-check-chatgpt-'));
    const line = (id, text, ok = null) => ({ id, ok, text, fix: null });
    const READY = line('chatgpt', 'ChatGPT is ready', true);
    const check = (files, more = {}) => checkComputer({ ...computer('darwin', { ...MAC, files: [...MAC.files.filter((f) => !f.endsWith('claude')), ...files], ...more }).options, chatgptHome: home });
    try {
      // No sign-in is saved yet.
      assert.deepEqual(await check(['/opt/bin/claude']), [GIT_READY, CLAUDE_READY, SIGNED_IN, line('chatgpt', 'The ChatGPT app is not installed (optional)')]);
      assert.deepEqual((await check(['/opt/bin/claude', '/opt/bin/codex']))[3], line('chatgpt', 'ChatGPT is not signed in (optional)'));
      // With neither ready, ChatGPT is a way to start and not an extra: how it is chosen is said here.
      const neither = await check([]);
      assert.deepEqual(neither.map((l) => l.ok), [true, false, null, null]);
      assert.deepEqual(neither[3], { ...line('chatgpt', 'Or use ChatGPT: get the ChatGPT app, then open your project and choose ChatGPT under "Your AI"'), fix: { url: 'https://chatgpt.com/download' } });
      const other = line('chatgpt', 'Or use ChatGPT: open your project and choose it under "Your AI"');
      assert.deepEqual((await check(['/opt/bin/codex']))[3], other);
      assert.deepEqual((await check(['/opt/bin/claude', '/opt/bin/codex'], { signedIn: false }))[3], other);
      // That there is a file is all that is asked: it is never opened.
      await fsp.writeFile(path.join(home, 'signin.bin'), 'not readable');
      assert.deepEqual(await check(['/opt/bin/codex']), [GIT_READY, line('claude', 'Claude Code is not installed (optional)'), READY]);
      assert.deepEqual(await check(['/opt/bin/claude', '/opt/bin/codex'], { signedIn: false }),
        [GIT_READY, CLAUDE_READY, line('sign-in', 'Claude Code is not signed in (optional)'), READY]);
      assert.deepEqual(await check(['/opt/bin/claude', '/opt/bin/codex']), [GIT_READY, CLAUDE_READY, SIGNED_IN, READY]);
    } finally {
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  test('never rejects and never waits longer than its limit, whatever goes wrong', async () => {
    const { options } = computer('linux', MAC);
    const broken = await checkComputer({ ...options, probe: async () => { throw new Error('x'); }, run: async () => { throw new Error('x'); } });
    assert.deepEqual(broken.map((l) => l.ok), [false, false, null]);
    const never = () => new Promise(() => {});
    const stuck = await checkComputer({ ...options, probe: never, run: never, timeoutMs: 100 });
    assert.deepEqual(stuck.map((l) => l.ok), [false, false, null]);
  });
});

describe('the programs a check starts', () => {
  let base;
  before(async () => { base = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab check é ')); });
  after(() => fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const fakeClaude = (more) => ({ ...process.env, CONFLAB_CLAUDE: FAKE, ...more });
  const pidsIn = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

  test('the real git here and the stand-in Claude: signed in, and not', async () => {
    assert.deepEqual((await checkComputer({ env: fakeClaude() })).slice(1), [CLAUDE_READY, SIGNED_IN]);
    const out = await checkComputer({ env: fakeClaude({ FAKE_CLAUDE_AUTH: '{"authMethod":"none","email":"who@example.test"}', FAKE_CLAUDE_AUTH_EXIT: '1' }) });
    assert.equal(out[2].text, 'Claude Code is not signed in');
    assert.ok(!JSON.stringify(out).includes('who@'), 'nothing else from the status is kept');
  });

  test('a git that hangs is ended with everything it started', { skip: POSIX_ONLY }, async () => {
    const dir = path.join(base, 'hangs');
    const pids = path.join(base, 'git.pids');
    await fsp.mkdir(dir);
    await fsp.writeFile(path.join(dir, 'git'), `#!/bin/sh\n/bin/sleep 60 &\necho $! >> "${pids}"\necho $$ >> "${pids}"\nwait\n`, { mode: 0o755 });
    const [line] = await checkComputer({ env: { ...fakeClaude(), PATH: dir }, platform: 'linux', timeoutMs: 1500 });
    assert.equal(line.text, 'Git is installed but does not start');
    const started = pidsIn(pids).map(Number);
    assert.equal(started.length, 2);
    await until(() => started.every((pid) => !alive(pid)), 'both have ended');
  });

  test('a sign-in question that hangs is ended at the limit, or as soon as the check is called off', async () => {
    const claude = (file) => pidsIn(file).map((l) => JSON.parse(l)).filter((l) => l.event === 'start').map((l) => l.pid);
    const first = path.join(base, 'limit.jsonl');
    const out = await checkComputer({ env: fakeClaude({ FAKE_CLAUDE_AUTH_SLEEP: '60000', FAKE_CLAUDE_TIMES: first }), timeoutMs: 2000 });
    assert.equal(out[2].text, 'Claude Code did not say whether it is signed in');
    await until(() => claude(first).every((pid) => !alive(pid)), 'Claude has ended');

    const second = path.join(base, 'off.jsonl');
    const off = new AbortController();
    const check = checkComputer({ env: fakeClaude({ FAKE_CLAUDE_AUTH_SLEEP: '60000', FAKE_CLAUDE_TIMES: second }), signal: off.signal });
    await until(() => claude(second).length === 1, 'Claude was asked');
    off.abort();
    await until(() => !alive(claude(second)[0]), 'Claude has ended');
    const called = Date.now();
    await check;
    assert.ok(Date.now() - called < 5000, 'and the answer does not wait for the limit');
  });

  // On Windows a program is ended by another one, taskkill, which is announced as a started program too:
  // ending that as well started the next, without end. Tried on every system, in a process that says it is
  // Windows and can be ended when it never stops. The stand-in for taskkill is a file of that whole name.
  test('Windows: a check that is called off starts one taskkill for each program, and comes back', { skip: process.platform === 'win32' && 'the test above does it with the real one' }, async () => {
    const dir = path.join(base, 'taskkill');
    const asked = path.join(base, 'taskkill.txt');
    await fsp.mkdir(dir);
    await fsp.writeFile(path.join(dir, 'C:\\Windows\\System32\\taskkill.exe'), `#!/bin/sh\necho "$2" >> "${asked}"\nkill -9 "$2"\n`, { mode: 0o755 });
    const times = path.join(base, 'called-off.jsonl');
    const script = `
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const { checkComputer } = await import(${JSON.stringify(pathToFileURL(path.join(path.dirname(BIN), '..', 'src', 'check.mjs')).href)});
      const { existsSync } = await import('node:fs');
      const off = new AbortController();
      const check = checkComputer({ platform: 'linux', signal: off.signal });
      while (!existsSync(process.env.FAKE_CLAUDE_TIMES)) await new Promise((r) => setTimeout(r, 20));
      off.abort();
      await check;
      console.log('back');`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...fakeClaude({ FAKE_CLAUDE_AUTH_SLEEP: '60000', FAKE_CLAUDE_TIMES: times }), SYSTEMROOT: 'C:\\Windows', PATH: `${dir}:${process.env.PATH}` },
      stdio: ['ignore', 'pipe', 'inherit'], timeout: 30000, killSignal: 'SIGKILL',
    });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    const code = await new Promise((resolve) => { child.on('close', resolve); });
    assert.deepEqual([code, out], [0, 'back\n']);
    const claude = pidsIn(times).map((l) => JSON.parse(l).pid);
    await until(() => pidsIn(asked).length > 0, 'taskkill ran');
    assert.deepEqual(pidsIn(asked).map(Number), [claude[0]]);
    await until(() => !alive(claude[0]), 'Claude has ended');
  });

  const command = (env, args = ['--check']) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: base, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
  });

  test('conflab --check, outside a project: the lines, and 0 or 1', async () => {
    const good = await command(fakeClaude());
    assert.deepEqual(good, { code: 0, out: '✓ Git is ready\n✓ Claude Code is ready\n✓ Claude Code is signed in\n' });
    const bad = await command(fakeClaude({ FAKE_CLAUDE_AUTH_EXIT: '1' }));
    assert.deepEqual(bad, {
      code: 1,
      out: '✓ Git is ready\n✓ Claude Code is ready\n! Claude Code is not signed in\n'
        + '  Run this in a terminal and follow the steps: claude auth login\n',
    });
    const missing = await command(fakeClaude({ CONFLAB_CLAUDE: path.join(base, 'none') }));
    assert.equal(missing.code, 1);
    assert.match(missing.out, /! Claude Code is not installed\n {2}Install it from https:\/\/code\.claude\.com\/docs\/en\/setup\n- The sign-in is checked/);
    assert.match((await command(fakeClaude(), ['--help'])).out, /--check /);
  });
});

describe('write access', () => {
  let world;
  before(async () => { world = await makeWorld(['Karl', 'Tobias']); });
  after(() => world.cleanup());

  test('what git says, and what it means', () => {
    const said = (stderr, code = 128) => accessFrom({ code, stderr });
    assert.equal(said('', 0), 'yes');
    for (const no of [
      'remote: Permission to o/p.git denied to someone.\nfatal: unable to access \'https://github.com/o/p.git/\': The requested URL returned error: 403',
      'fatal: unable to access \'https://git.example.test/p.git/\': The requested URL returned error: 403',
      'ERROR: Permission to o/p.git denied to someone.\nfatal: Could not read from remote repository.',
      'ERROR: The key you are authenticating with has been marked as read only.\nfatal: Could not read from remote repository.',
      'remote: ERROR: You are not allowed to push code to this project.\nfatal: Could not read from remote repository.',
    ]) assert.equal(said(no), 'no', no);
    for (const unknown of [
      'fatal: unable to access \'https://github.com/o/p.git/\': Could not resolve host: github.com',
      'fatal: could not read Username for \'https://github.com\': terminal prompts disabled',
      'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.',
      'fatal: Authentication failed for \'https://github.com/o/p.git/\'',
      'fatal: unable to access \'https://github.com/o/p.git/\': Received HTTP code 403 from proxy after CONNECT',
      // Refused, but being added as a collaborator would not help.
      'remote: This repository was archived so it is read-only.\nfatal: unable to access \'https://github.com/o/p.git/\': The requested URL returned error: 403',
      'remote: The \'o\' organization has enabled or enforced SAML SSO.\nfatal: unable to access \'https://github.com/o/p.git/\': The requested URL returned error: 403',
      'error: src refspec HEAD does not match any',
      'error: failed to push some refs',
      '',
    ]) assert.equal(said(unknown, 1), 'unknown', unknown);
  });

  test('yes for a project that takes pushes: nothing is created there, and no hook runs', async () => {
    const [root] = world.clones;
    const ran = path.join(world.base, 'hook-ran');
    const hook = path.join(root, '.git', 'hooks', 'pre-push');
    await fsp.mkdir(path.dirname(hook), { recursive: true });
    await fsp.writeFile(hook, `#!/bin/sh\ntouch "${ran}"\nexit 1\n`, { mode: 0o755 });
    const refs = async () => (await git(world.remote, ['for-each-ref'])).stdout;
    const before = await refs();
    assert.equal(await checkWriteAccess(root), 'yes');
    assert.equal(await refs(), before);
    assert.equal(fs.existsSync(ran), false);
    await fsp.rm(hook);
  });

  test('no when the server refuses the push, over https and over ssh', async () => {
    const root = world.clones[1];
    const asked = [];
    const server = http.createServer((req, res) => {
      asked.push(req.url);
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Permission to o/p.git denied to someone.');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await git(root, ['config', 'http.proxy', '']);
      await git(root, ['config', 'remote.origin.pushurl', `http://127.0.0.1:${server.address().port}/o/p.git`]);
      assert.equal(await checkWriteAccess(root), 'no');
      assert.deepEqual(asked, ['/o/p.git/info/refs?service=git-receive-pack']);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    // The server has gone: nothing to tell.
    assert.equal(await checkWriteAccess(root), 'unknown');
    await git(root, ['config', 'remote.origin.pushurl', 'ssh://git.example.test/o/p.git']);
    await git(root, ['config', 'core.sshCommand', 'echo "ERROR: Permission to o/p.git denied to someone." >&2; exit 1; :']);
    await git(root, ['config', 'ssh.variant', 'ssh']);
    assert.equal(await checkWriteAccess(root), 'no');
    // The tests below push from this clone. The next one that sets these is not run on Windows.
    for (const key of ['http.proxy', 'remote.origin.pushurl', 'core.sshCommand', 'ssh.variant']) await git(root, ['config', '--unset', key]);
  });

  test('unknown for a branch with no commit yet, and for a folder that is no project', async () => {
    const empty = path.join(world.base, 'empty');
    await git(world.base, ['init', '-q', empty]);
    await git(empty, ['remote', 'add', 'origin', world.remote]);
    assert.equal(await checkWriteAccess(empty), 'unknown');
    assert.equal(await checkWriteAccess(path.join(world.base, 'nowhere')), 'unknown');
  });

  test('ended from outside: the push is ended at once, and there is no answer', { skip: POSIX_ONLY }, async () => {
    const root = world.clones[1];
    const file = path.join(world.base, 'push.pid');
    await git(root, ['config', 'remote.origin.pushurl', 'ssh://git.example.test/o/p.git']);
    await git(root, ['config', 'core.sshCommand', `echo $PPID > "${file}"; exec sleep 5; :`]);
    await git(root, ['config', 'ssh.variant', 'ssh']);
    const off = new AbortController();
    const asked = checkWriteAccess(root, { signal: off.signal });
    await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim(), 'the push is running');
    const pid = Number(fs.readFileSync(file, 'utf8'));
    assert.ok(alive(pid));
    const called = Date.now();
    off.abort();
    assert.equal(await asked, 'unknown');
    await until(() => !alive(pid), 'git has ended');
    assert.ok(Date.now() - called < 3000);
    assert.equal(await checkWriteAccess(root, { signal: off.signal }), 'unknown', 'ended before it began');
    for (const key of ['remote.origin.pushurl', 'core.sshCommand', 'ssh.variant']) await git(root, ['config', '--unset', key]);
  });

  test('the engine: close() ends the question', async () => {
    let signal;
    const engine = new Engine({ root: world.clones[0], claudePath: FAKE, checkAccess: (root, options) => { signal = options.signal; return new Promise(() => {}); } });
    engine.startPolling();
    assert.equal(signal.aborted, false);
    engine.close();
    assert.equal(signal.aborted, true);
  });

  test('the engine: a push that went through answers it; after a no, it is asked again when the page is in view, at most once a minute', async () => {
    let t = 1000;
    let said = 'no';
    let asked = 0;
    const engine = new Engine({
      root: world.clones[0], claudePath: FAKE, monotonic: () => t, now: () => new Date(Date.parse('2026-12-22T10:00:00Z') + t),
      checkAccess: async () => { asked += 1; return said; },
    });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const focus = async () => { for (let i = 0; i < 5; i++) engine.focused(); await settle(); };
    try {
      await engine.init();
      await focus();
      assert.equal(asked, 0, 'nothing known yet');
      engine.startPolling();
      await settle();
      assert.equal(engine.view().project.canWrite, false);
      t += 59999;
      await focus();
      assert.equal(asked, 1);
      t += 1;
      await focus();
      assert.equal(asked, 2);
      said = 'unknown';
      t += 60000;
      await focus();
      assert.deepEqual([asked, engine.view().project.canWrite], [3, false], 'no answer changes nothing');
      await engine.startSession('Goes through');
      assert.equal(engine.view().project.canWrite, true);
      t += 60000;
      await focus();
      assert.equal(asked, 3, 'nothing to ask');
    } finally {
      engine.close();
      await engine.idle();
    }
  });

  test('the engine: joining, or a change that is pushed, takes the no back too; a change that was not needed does not; an older no does not come back', async () => {
    let answer;
    const engine = new Engine({ root: world.clones[1], claudePath: FAKE, checkAccess: () => new Promise((resolve) => { answer = resolve; }) });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    try {
      await engine.init();
      engine.startPolling();
      await engine.joinSession('goes-through');
      assert.equal(engine.view().project.canWrite, true);
      answer('no');
      await settle();
      assert.equal(engine.view().project.canWrite, true, 'asked before that push');
      engine.canWrite = false;
      await engine.joinSession('goes-through');   // in it already: nothing is pushed
      assert.equal(engine.view().project.canWrite, false);
      await engine.request();
      assert.equal(engine.view().project.canWrite, true);
    } finally {
      engine.close();
      await engine.idle();
    }
  });

  test('the engine asks once, from startPolling, and the view says so', async () => {
    let answer;
    const asked = [];
    const engine = new Engine({
      root: world.clones[0], claudePath: FAKE,
      checkAccess: (root) => { asked.push(root); return new Promise((resolve) => { answer = resolve; }); },
    });
    try {
      await engine.init();
      assert.deepEqual(asked, [], 'not from init()');
      assert.equal(engine.view().project.canWrite, null);
      engine.startPolling();
      engine.startPolling();
      assert.deepEqual(asked, [world.clones[0]]);
      await engine.idle(); // the question is not in the action queue
      const changed = new Promise((resolve) => engine.once('change', resolve));
      answer('no');
      assert.equal((await changed).project.canWrite, false);
    } finally {
      engine.close();
      await engine.idle();
    }
  });

  for (const [said, canWrite] of [['yes', true], ['unknown', null]]) {
    test(`the engine: '${said}' is ${canWrite}`, async () => {
      const engine = new Engine({ root: world.clones[0], claudePath: FAKE, checkAccess: async () => said });
      engine.startPolling();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(engine.canWrite, canWrite);
      engine.close();
    });
  }

  test('the engine: an answer after close() changes nothing', async () => {
    let answer;
    const engine = new Engine({ root: world.clones[0], claudePath: FAKE, checkAccess: () => new Promise((resolve) => { answer = resolve; }) });
    engine.on('change', () => assert.fail('no change after close()'));
    engine.startPolling();
    engine.close();
    answer('no');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(engine.canWrite, null);
  });
});
