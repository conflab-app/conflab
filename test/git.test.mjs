import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeWorld } from './helpers/world.mjs';
import {
  git, repoRoot, headSha, currentBranch, isClean, remoteSha, originUrl,
  isRejectedPush, isOfflineError, isRefLockRace, isAuthError, parseGitVersion, isSha, knownCommits,
} from '../src/git.mjs';

let world;
before(async () => { world = await makeWorld(); });
after(async () => { await world.cleanup(); });

test('world paths have spaces and a non-ASCII character', () => {
  assert.match(world.base, / /);
  assert.match(world.base, /é/);
});

test('repoRoot finds the clone root from a subfolder', async () => {
  const [karl] = world.clones;
  const sub = path.join(karl, 'deep', 'er');
  await fs.mkdir(sub, { recursive: true });
  assert.equal(await fs.realpath(await repoRoot(sub)), await fs.realpath(karl));
});

test('repoRoot outside a repo rejects with not-a-repo', async () => {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'conflab outside '));
  try {
    await assert.rejects(repoRoot(outside), { code: 'not-a-repo' });
  } finally {
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test('headSha, currentBranch, isClean', async () => {
  const [, tobias] = world.clones;
  assert.match(await headSha(tobias), /^[0-9a-f]{40}$/);
  assert.equal(await currentBranch(tobias), 'main');
  assert.equal(await isClean(tobias), true);
  await fs.writeFile(path.join(tobias, 'new.txt'), 'hi\n');
  assert.equal(await isClean(tobias), false);
  await fs.rm(path.join(tobias, 'new.txt'));
});

test('remoteSha and originUrl', async () => {
  const [karl] = world.clones;
  assert.equal(await remoteSha(karl, 'main'), await headSha(karl));
  assert.equal(await remoteSha(karl, 'nope'), null);
  assert.ok(await originUrl(karl));
});

test('a push behind the remote is recognised as rejected', async () => {
  const [karl, tobias] = world.clones;
  await fs.writeFile(path.join(tobias, 't.txt'), 't\n');
  await git(tobias, ['add', 't.txt']);
  await git(tobias, ['commit', '-m', 'tobias']);
  await git(tobias, ['push', 'origin', 'main']);

  await fs.writeFile(path.join(karl, 'k.txt'), 'k\n');
  await git(karl, ['add', 'k.txt']);
  await git(karl, ['commit', '-m', 'karl']);
  const err = await git(karl, ['push', 'origin', 'main']).then(() => null, (e) => e);
  assert.ok(err, 'push should fail');
  assert.equal(isRejectedPush(err), true, err.stderr);
  assert.equal(isOfflineError(err), false, err.stderr);
});

test('a missing remote is recognised as offline', async () => {
  const [karl] = world.clones;
  const old = await originUrl(karl);
  await git(karl, ['remote', 'set-url', 'origin', path.join(world.base, 'does not exist.git')]);
  try {
    const err = await git(karl, ['fetch', 'origin']).then(() => null, (e) => e);
    assert.ok(err, 'fetch should fail');
    assert.equal(isOfflineError(err), true, err.stderr);
  } finally {
    await git(karl, ['remote', 'set-url', 'origin', old]);
  }
});

test('allowFail resolves with the exit code', async () => {
  const [karl] = world.clones;
  const ok = await git(karl, ['status'], { allowFail: true });
  assert.equal(ok.code, 0);
  const bad = await git(karl, ['rev-parse', 'no-such-ref'], { allowFail: true });
  assert.notEqual(bad.code, 0);
});

test('a failing command throws GitError with details', async () => {
  const [karl] = world.clones;
  await assert.rejects(git(karl, ['rev-parse', 'no-such-ref']), (e) => {
    assert.equal(e.name, 'GitError');
    assert.deepEqual(e.args, ['rev-parse', 'no-such-ref']);
    assert.notEqual(e.code, 0);
    return true;
  });
});

test('input is passed on standard input byte for byte', async () => {
  const [karl] = world.clones;
  const text = '-starts with dash "quotes" é 🙂\nline two\n';
  const { stdout } = await git(karl, ['hash-object', '-w', '--stdin'], { input: text });
  const { stdout: back } = await git(karl, ['cat-file', '-p', stdout.trim()]);
  assert.equal(back, text);
});

// Literal stderr from real git runs, so the classifiers can be checked without a network.
const STDERR = {
  rejected: ` ! [rejected]        HEAD -> conflab-data/s1 (fetch first)
error: failed to push some refs to 'https://github.com/o/r.git'
hint: Updates were rejected because the remote contains work that you do not
`,
  nonFastForward: ` ! [rejected]        main -> main (non-fast-forward)
error: failed to push some refs to '/tmp/remote.git'
`,
  lockRace: ` ! [remote rejected] HEAD -> conflab-data/s1 (cannot lock ref 'refs/heads/conflab-data/s1': is at 1111111111111111111111111111111111111111 but expected 2222222222222222222222222222222222222222)
error: failed to push some refs to '/tmp/remote.git'
`,
  lockRace2: ` ! [remote rejected] HEAD -> conflab-data/s1 (failed to update ref)
error: failed to push some refs to '/tmp/remote.git'
`,
  lockRace3: ` ! [remote rejected] HEAD -> conflab-data/s1 (incorrect old value provided)
`,
  lockRace4: `remote: error: cannot lock ref 'refs/heads/conflab/s1': Unable to create '/tmp/r/remote.git/./refs/heads/conflab/s1.lock': File exists.
remote:
remote: Another git process seems to be running in this repository, or the lock file may be stale
To /tmp/r/remote.git
 ! [remote rejected] a886edc8cd1d1ee9ecb8d9d6486f6f65accf5863 -> conflab/s1 (reference already exists)
error: failed to push some refs to '/tmp/r/remote.git'
`,
  hookDeclined: ` ! [remote rejected] HEAD -> conflab-data/s1 (pre-receive hook declined)
error: failed to push some refs to '/tmp/remote.git'
`,
  noHost: `fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com
`,
  refused: `fatal: unable to access 'https://example.test/o/r.git/': Failed to connect to example.test port 443 after 2 ms: Connection refused
`,
  sshDown: `ssh: connect to host github.com port 22: Connection timed out
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
`,
  http401: `remote: Invalid username or token. Password authentication is not supported for Git operations.
fatal: Authentication failed for 'https://github.com/o/r.git/'
`,
  http403: `remote: Permission to o/r.git denied to someone.
fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403
`,
  http401b: `fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 401
`,
  sshKey: `git@github.com: Permission denied (publickey).
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
`,
  noUser: `fatal: could not read Username for 'https://github.com': terminal prompts disabled
`,
};
const e = (stderr) => ({ stderr });

test('isRejectedPush is only a plain rejection, not a ref lock race', () => {
  assert.equal(isRejectedPush(e(STDERR.rejected)), true);
  assert.equal(isRejectedPush(e(STDERR.nonFastForward)), true);
  for (const k of ['lockRace', 'lockRace2', 'lockRace3', 'hookDeclined', 'noHost']) {
    assert.equal(isRejectedPush(e(STDERR[k])), false, k);
  }
});

test('isRefLockRace recognises a server-side ref lock failure only', () => {
  for (const k of ['lockRace', 'lockRace2', 'lockRace3', 'lockRace4']) assert.equal(isRefLockRace(e(STDERR[k])), true, k);
  for (const k of ['rejected', 'nonFastForward', 'hookDeclined', 'noHost', 'http403']) {
    assert.equal(isRefLockRace(e(STDERR[k])), false, k);
  }
  assert.equal(isRefLockRace(null), false);
});

test('isOfflineError: network failures yes, authentication failures no', () => {
  for (const k of ['noHost', 'refused', 'sshDown']) assert.equal(isOfflineError(e(STDERR[k])), true, k);
  for (const k of ['http401', 'http401b', 'http403', 'sshKey', 'noUser', 'rejected', 'lockRace']) {
    assert.equal(isOfflineError(e(STDERR[k])), false, k);
  }
  assert.equal(isOfflineError({ stderr: '', timedOut: true }), true);
  assert.equal(isOfflineError(undefined), false);
});

test('isAuthError recognises refused credentials', () => {
  for (const k of ['http401', 'http401b', 'http403', 'sshKey', 'noUser']) assert.equal(isAuthError(e(STDERR[k])), true, k);
  for (const k of ['noHost', 'refused', 'sshDown', 'rejected', 'lockRace']) assert.equal(isAuthError(e(STDERR[k])), false, k);
  assert.equal(isAuthError(null), false);
});

test('parseGitVersion reads what git --version prints, on every platform, and nothing else', () => {
  assert.deepEqual(parseGitVersion('git version 2.47.1\n'), [2, 47, 1]);
  assert.deepEqual(parseGitVersion('git version 2.39.3 (Apple Git-146)'), [2, 39, 3]);
  assert.deepEqual(parseGitVersion('git version 2.45.1.windows.1'), [2, 45, 1]);
  assert.deepEqual(parseGitVersion('git version 2.30'), [2, 30, 0]);
  assert.deepEqual(parseGitVersion('git version 3.0.0-rc1'), [3, 0, 0]);
  for (const bad of ['', 'git version', 'git version two', 'hello 2.30.1', null, undefined, 2.3]) {
    assert.equal(parseGitVersion(bad), null, String(bad));
  }
});

test('a git call that runs out of time is marked timedOut and counts as offline', async () => {
  const [karl] = world.clones;
  // `exec` replaces the shell, so killing the child stops the sleep too.
  const err = await git(karl, ['-c', 'alias.nap=!exec sleep 5', 'nap'], { timeoutMs: 200 }).then(() => null, (x) => x);
  assert.ok(err, 'should time out');
  assert.equal(err.name, 'GitError');
  assert.equal(err.timedOut, true);
  assert.equal(isOfflineError(err), true);
});

test('a timed-out git call settles promptly even when a grandchild keeps its pipes open', async () => {
  // No `exec`: the shell forks `sleep`, which outlives git and holds stdout and stderr.
  // It runs in the temp folder, so a sleep left behind never blocks removing a test folder.
  const started = Date.now();
  const err = await git(os.tmpdir(), ['-c', 'alias.nap=!sleep 3; true', 'nap'], { timeoutMs: 300 }).then(() => null, (x) => x);
  assert.ok(err, 'should time out');
  assert.equal(err.timedOut, true);
  assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
});

test('git runs with its messages in English, unless the caller overrides it', async () => {
  const [karl] = world.clones;
  const show = ['-c', 'alias.showlocale=!echo "[$LC_ALL][$LANGUAGE]"', 'showlocale'];
  const old = { LC_ALL: process.env.LC_ALL, LANGUAGE: process.env.LANGUAGE, LANG: process.env.LANG };
  Object.assign(process.env, { LC_ALL: 'de_DE.UTF-8', LANGUAGE: 'de', LANG: 'de_DE.UTF-8' });
  try {
    assert.equal((await git(karl, show)).stdout.trim(), '[C][]');
    assert.equal((await git(karl, show, { env: { LC_ALL: 'fr_FR.UTF-8' } })).stdout.trim(), '[fr_FR.UTF-8][]');
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('maxBytes keeps the first bytes and resolves with truncated (D11)', async () => {
  const [karl] = world.clones;
  const big = 'x'.repeat(300000);
  const sha = (await git(karl, ['hash-object', '-w', '--stdin'], { input: big })).stdout.trim();
  const cut = await git(karl, ['cat-file', 'blob', sha], { maxBytes: 1000 });
  assert.equal(cut.truncated, true);
  assert.equal(cut.stdout, 'x'.repeat(1000));
  const whole = await git(karl, ['cat-file', 'blob', sha]);
  assert.equal(whole.truncated, false);
  assert.equal(whole.stdout.length, 300000);
  // Exactly the cap is not past it.
  const exact = await git(karl, ['cat-file', 'blob', sha], { maxBytes: 300000 });
  assert.equal(exact.truncated, false);
  assert.equal(exact.stdout.length, 300000);
});

test('maxBytes stops a command that would never end, and does not reject although git was killed', async () => {
  const [karl] = world.clones;
  const started = Date.now();
  const r = await git(karl, ['-c', 'alias.flood=!exec yes conflab', 'flood'], { maxBytes: 5000, timeoutMs: 20000 });
  assert.equal(r.truncated, true);
  assert.equal(r.timedOut, false);
  assert.equal(r.stdout, 'conflab\n'.repeat(625));
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});

test('a command cut by maxBytes is gone once the call resolves', {
  skip: process.platform === 'win32'
    && 'under Git for Windows the pid the shell prints is an MSYS pid, not one Node can look up, so the test would prove nothing',
}, async () => {
  const [karl] = world.clones;
  // `exec` replaces the shell: the pid it prints is the flooding command's own.
  const r = await git(karl, ['-c', 'alias.flood=!echo $$ >&2; exec yes conflab', 'flood'], { maxBytes: 5000, timeoutMs: 20000 });
  assert.equal(r.truncated, true);
  const pid = Number(r.stderr.trim().split('\n')[0]);
  assert.ok(pid > 0, r.stderr);
  const alive = () => { try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; } };
  // git stops what it started once it is stopped itself; give that a moment.
  const end = Date.now() + 2000;
  while (alive() && Date.now() < end) await new Promise((res) => setTimeout(res, 20));
  assert.equal(alive(), false, `process ${pid} still runs`);
});

// A helper or a hook that outlives git goes on with a push, and on Windows keeps the folder it works in.
for (const [how, options] of [['runs out of time', { timeoutMs: 3000 }], ['is cut by maxBytes', { maxBytes: 5, timeoutMs: 30000 }]]) {
  test(`a git that ${how} is ended with what it started, and its folder can be removed`, async () => {
    const dir = path.join(world.base, `ends ${how}`);
    await git(world.base, ['init', '-q', dir]);
    const file = path.join(world.base, `pid ${how}`);
    const script = path.join(world.base, 'helper.mjs');
    await fs.writeFile(script, `import fs from 'node:fs';
fs.writeFileSync(process.argv[2], String(process.pid));
console.log('started');
setTimeout(() => {}, 60000);
`);
    const said = (p) => `"${p.split(path.sep).join('/')}"`;
    // Windows: the shell stays in between, as with a hook. Elsewhere git ends only what it started itself.
    const exec = process.platform === 'win32' ? '' : 'exec ';
    const r = await git(dir, ['-c', `alias.helper=!${exec}${said(process.execPath)} ${said(script)} ${said(file)}`, 'helper'], { ...options, allowFail: true });
    assert.equal(r.timedOut || r.truncated, true);
    const pid = Number(await fs.readFile(file, 'utf8'));
    const alive = () => { try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; } };
    const end = Date.now() + 2000;
    while (alive() && Date.now() < end) await new Promise((res) => { setTimeout(res, 20); });
    try { assert.equal(alive(), false, 'what git started still runs'); } finally { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    await fs.rm(dir, { recursive: true, maxRetries: 3, retryDelay: 100 });
  });
}

test('knownCommits never takes a record cut by maxBytes', async () => {
  const [karl] = world.clones;
  const head = await headSha(karl);
  const other = (await git(karl, ['commit-tree', `${head}^{tree}`, '-m', 'second'])).stdout.trim();
  // One whole line (`<sha> commit\n`, 48 bytes), then 10 bytes of the next.
  const found = await knownCommits(karl, [head, other], { maxBytes: 48 + 10 });
  assert.deepEqual([...found], [head]);
  // Cut just before the second line's newline: its sha and type are whole, so it counts.
  assert.deepEqual([...await knownCommits(karl, [head, other], { maxBytes: 48 + 47 })], [head, other]);
  // Cut inside the type: not a commit.
  assert.deepEqual([...await knownCommits(karl, [head, other], { maxBytes: 48 + 44 })], [head]);
});

test('isSha takes 40 or 64 lower-case hex characters only', () => {
  assert.equal(isSha('a'.repeat(40)), true);
  assert.equal(isSha('0123456789abcdef'.repeat(4)), true);
  assert.equal(isSha('a'.repeat(64)), true);
  for (const bad of ['A'.repeat(40), 'a'.repeat(39), 'a'.repeat(41), 'a'.repeat(63), 'a'.repeat(65), `${'a'.repeat(40)}\n`, '--all', 'main', null, 7]) {
    assert.equal(isSha(bad), false, String(bad));
  }
});

test('knownCommits names the commits this computer has, by sha only', async () => {
  const [karl] = world.clones;
  const head = await headSha(karl);
  const blob = (await git(karl, ['hash-object', '-w', '--stdin'], { input: 'not a commit' })).stdout.trim();
  const found = await knownCommits(karl, [head, blob, '0'.repeat(40), 'main', '--all', head]);
  assert.deepEqual([...found], [head]);
  assert.deepEqual([...await knownCommits(karl, [])], []);
});

test('repoRoot distinguishes missing Git and invalid overrides without exposing values', async () => {
  const [root] = world.clones;
  const saved = process.env;
  try {
    // Windows calls it "Path", and a copy of the environment can hold both.
    process.env = { ...Object.fromEntries(Object.entries(saved).filter(([k]) => k.toUpperCase() !== 'PATH')), PATH: world.base };
    await assert.rejects(repoRoot(root), { code: 'git-missing' });
    await assert.rejects(repoRoot(path.join(root, 'missing-folder')), { code: 'folder-missing' });
    process.env = { ...saved, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name' };
    delete process.env.GIT_CONFIG_VALUE_0;
    await assert.rejects(repoRoot(root), { code: 'git-config' });
    process.env.GIT_CONFIG_VALUE_0 = '';
    assert.equal(await fs.realpath(await repoRoot(root)), await fs.realpath(root));
    process.env.GIT_CONFIG_KEY_0 = 'invalid private-key';
    process.env.GIT_CONFIG_VALUE_0 = 'private-value';
    await assert.rejects(repoRoot(root), (err) => {
      assert.equal(err.code, 'git-config');
      assert.doesNotMatch(err.message, /private-key|private-value/);
      return true;
    });
  } finally {
    process.env = saved;
  }
});
