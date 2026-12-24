// What Git and GitHub say when they refuse, as the page tells it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMAIL_BLOCKED, gitWords, known, OFFLINE, reason } from '../src/git-words.mjs';
import { GitError } from '../src/git.mjs';
import { Engine } from '../src/engine.mjs';

const push = (stderr) => new GitError(['-c', 'gc.auto=0', 'push', '-u', '--atomic', 'origin', 'refs/heads/conflab/x:refs/heads/conflab/x'], 1, '', stderr);
// As GitHub answered on 2026-12-24, with the notice of a renamed account before it.
const MOVED = 'remote: This repository moved. Please use the new location:        \nremote:   https://github.com/someone/project.git        \n';
const GH007 = `${MOVED}remote: error: GH007: Your push would publish a private email address.        
remote: You can make your email public or disable this protection by visiting:        
remote: https://github.com/settings/emails        
To https://github.com/someone/project.git
 ! [remote rejected] conflab/x -> conflab/x (push declined due to email privacy restrictions)
error: failed to push some refs to 'https://github.com/someone/project.git'`;

test('a private email address that GitHub blocks: what it is and where to change it, never the command', () => {
  assert.equal(gitWords(push(GH007)), EMAIL_BLOCKED);
  assert.match(EMAIL_BLOCKED, /https:\/\/github\.com\/settings\/emails/);
});

test('every text fits on the page', () => {
  const said = [GH007, 'remote: error: GH009: Secrets detected!', 'remote: error: GH001: Large files detected.', 'remote: error: GH013: Repository rule violations found',
    'remote: Repository not found.\nfatal: repository \'https://github.com/a/b.git/\' not found', 'remote: Permission to a/b.git denied to c.\nfatal: unable to access \'https://github.com/a/b.git/\': The requested URL returned error: 403',
    'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.',
    'Host key verification failed.\nfatal: Could not read from remote repository.', 'remote: This repository was archived so it is read-only.',
    'fatal: could not read Username for \'https://github.com\': terminal prompts disabled', 'error: file write error: No space left on device',
    'fatal: unable to access \'https://github.com/a/b.git/\': The requested URL returned error: 502',
    'refusing to allow an OAuth App to create or update workflow `.github/workflows/a.yml` without `workflow` scope'];
  const texts = said.map((s) => { const text = known(s); assert.ok(text, s); return text; });
  assert.equal(new Set(texts).size, said.length, 'each its own');
  for (const text of texts) assert.ok(text.length <= 500, `${text.length}: ${text}`);
});

test('offline is told as offline', () => {
  assert.equal(known('fatal: unable to access \'https://github.com/a/b.git/\': Could not resolve host: github.com'), OFFLINE);
});

test('anything else: the line that says why, not the notice of a moved project and not the command', () => {
  const err = push(`${MOVED}To https://x\n ! [remote rejected] a -> a (pre-receive hook declined)\nerror: failed to push some refs to 'x'`);
  assert.equal(reason(err.stderr), 'pre-receive hook declined');
  assert.equal(gitWords(err), 'GitHub did not take the changes. It says: "pre-receive hook declined". Nothing in this folder is lost.');
  assert.equal(gitWords(new GitError(['checkout', 'x'], 128, '', 'fatal: something odd.\n')), 'Git could not do what Conflab asked of it in this folder. It says: "something odd". Nothing in this folder is lost.');
  assert.equal(reason('remote: \nremote: no data today\n ! [remote rejected] a -> a (pre-receive hook declined)'), 'no data today');
  assert.match(gitWords(push('')), /did not say why/);
  assert.equal(known('fatal: Authentication failed for \'https://github.com/a/b.git/\''), known('fatal: could not read Username for \'https://github.com\': terminal prompts disabled'));
  assert.match(gitWords({ stderr: 'timed out after 5 ms', args: ['push'], timedOut: true }), /took too long/);
});

test('the page gets the words, and what Git said apart from them', () => {
  const shown = Engine.prototype.shown.bind({ tidy: { project: '/p', home: '/h' } });
  const { code, message, detail } = Engine.prototype.asConflab.call({ shown }, push(GH007));
  assert.equal(code, 'git');
  assert.equal(message, EMAIL_BLOCKED);
  assert.equal(detail.stderr, GH007);
});

test('a file\'s name, or a word in it, is not taken for something GitHub said', () => {
  const local = (stderr) => gitWords(new GitError(['checkout', 'x'], 1, '', stderr));
  assert.match(local('error: unable to create file src/saml/login.js: Permission denied'), /It says: "unable to create file src\/saml\/login\.js: Permission denied"/);
  assert.match(local('error: cannot open GH001-notes.md: repository not found'), /^Git could not do/);
  assert.match(local('fatal: write error: No space left on device'), /disk is full/);
});

test('Details have no key, token or password in them', () => {
  const shown = (text) => Engine.prototype.shown.call({ tidy: { root: ['/p'], home: ['/h'] } }, new Error(text), 4000);
  const out = shown('https://me:pw@github.com/a ghp_abcdefghij0123456789 github_pat_11ABCDEFG0_abcdefgh https://x/y?access_token=abc123&z=1\nAuthorization: basic QWxhZGRpbg==\nend a@b.example');
  for (const secret of ['pw@', 'abcdefghij', '11ABCDEFG0', 'abc123', 'QWxh', 'a@b.example']) assert.ok(!out.includes(secret), `${secret}: ${out}`);
  assert.match(out, /&z=1\n.*\nend /);
});
