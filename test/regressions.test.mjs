// All Git operations use disposable clones and a temporary bare remote. No real Claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { Engine } from '../src/engine.mjs';
import { git, headSha, remoteSha } from '../src/git.mjs';
import { headerStatus } from '../public/render.js';

const fake = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url));

async function fixture(t) {
  const world = await makeWorld(['Avery', 'Morgan']);
  const [a, b] = world.clones;
  const [A, B] = world.clones.map(root => new Engine({ root, claudePath: fake }));
  t.after(async () => {
    A.close();
    B.close();
    await Promise.all([A.idle(), B.idle()]);
    await world.cleanup();
  });
  await Promise.all([A.init(), B.init()]);
  return { A, B, a, b, remote: world.remote };
}

const branch = 'conflab/demo';
const files = async remote => (await git(remote, ['ls-tree', '-r', '--name-only', branch])).stdout.trim().split('\n');
test('Joining keeps an ignored local file even when the target tracks its name', async t => {
  const { A, B, b } = await fixture(t);
  await appendFile(join(b, '.git/info/exclude'), '\nlocal.cfg\n');
  await writeFile(join(b, 'local.cfg'), 'personal settings');
  await A.startSession('demo', 'Add a sample file [[write local.cfg shared version]]');
  await A.idle();
  assert.equal((await git(b, ['status', '--porcelain'])).stdout, '');
  await assert.rejects(B.joinSession('demo'), { code: 'not-switched', message: /local\.cfg/ });
  assert.equal((await git(b, ['branch', '--show-current'])).stdout.trim(), 'main');
  assert.equal(await readFile(join(b, 'local.cfg'), 'utf8'), 'personal settings');
});

test('A no-edit prompt keeps a teammate’s independent remote commit on the branch', async t => {
  const { A, B, a, b } = await fixture(t);
  await A.startSession('demo');
  await B.joinSession('demo');
  await writeFile(join(b, 'manual.md'), 'work made outside the app');
  await git(b, ['add', 'manual.md']);
  await git(b, ['commit', '-m', 'Manual work']);
  await git(b, ['push', 'origin', 'HEAD:refs/heads/' + branch]);
  const manual = await headSha(b);
  assert.equal(await remoteSha(a, branch), manual);
  await A.sendPrompt('Describe the project');
  await A.idle();
  assert.equal(await remoteSha(a, branch), manual, 'The remote tip moved despite no new edits');
  // The commit pushed from outside Conflab is the session's code now: the turn is not blocked.
  assert.equal(A.view().error, null);
  assert.equal(A.view().session.saveFailed, false);
  const kinds = A.view().session.items.map((i) => i.kind);
  assert.deepEqual(kinds.slice(-3), ['prompt', 'outside', 'reply']);
  assert.deepEqual(A.view().session.items.at(-2).commits, [{ name: 'Morgan', subject: 'Manual work' }]);
  assert.equal(await headSha(a), manual, 'this folder moved on to it');
  assert.equal(A.view().session.step.inStep, true);
  await B.tick();
  assert.equal(B.view().session.step.inStep, true, 'the copy that pushed it is in step');
  assert.equal(await remoteSha(a, branch), manual);
});

test('Start requires a decision before publishing existing edits and new files', async t => {
  const { A, a } = await fixture(t);
  await appendFile(join(a, 'README.md'), 'unrelated edit');
  await writeFile(join(a, 'draft.txt'), 'personal draft');
  await assert.rejects(A.startSession('demo', 'Describe the project'), { code: 'dirty', message: /draft.txt/ });
  assert.equal(await remoteSha(a, branch), null);
  assert.equal(await readFile(join(a, 'draft.txt'), 'utf8'), 'personal draft');
  assert.equal(await remoteSha(a, 'conflab-data/demo'), null);
});

test('Pass requires a decision before publishing outstanding files', async t => {
  const { A, B, a, remote } = await fixture(t);
  await A.startSession('demo');
  await B.joinSession('demo');
  await writeFile(join(a, 'notes.txt'), 'unrelated notes');
  await assert.rejects(A.pass('morgan', 'your turn'), { code: 'not-allowed', message: /notes.txt/ });
  assert.equal(A.view().session.iAmHolder, true);
  assert.deepEqual(await files(remote), ['README.md']);
});

test('A local green check never claims all participants have the same commit without evidence', async t => {
  const { A, B, a, b, remote } = await fixture(t);
  await A.startSession('demo');
  await B.joinSession('demo');
  assert.equal(A.view().session.step.head, B.view().session.step.head);
  await writeFile(join(b, 'working.txt'), 'local draft');
  await A.sendPrompt('Add a file [[write change.md example]]');
  await A.idle();
  await B.tick();
  await A.tick();
  assert.notEqual(await headSha(a), await headSha(b));
  assert.equal(B.view().session.step.inStep, false);
  assert.doesNotMatch(headerStatus(A.view()), /everyone is on/i);
  assert.equal(B.view().session.step.head, (await headSha(b)).slice(0, 7));
  assert.equal(B.view().session.commit, (await headSha(a)).slice(0, 7));
  await git(b, ['remote', 'set-url', 'origin', join(b, 'disconnected.git')]);
  await B.tick();
  assert.equal(B.view().offline, true);
  assert.equal(B.view().session.step.reason, 'local-changes');
  assert.equal(headerStatus(B.view()), 'Cannot reach GitHub');
  await git(b, ['remote', 'set-url', 'origin', remote]);
  await B.setAside();
  await B.tick();
  assert.equal(await headSha(b), await headSha(a));
  assert.equal(headerStatus(B.view()), `Your copy is on ${B.view().session.step.head}`);
});

test('A prompt queued during another session’s join cannot land in that session', async t => {
  const { A, a } = await fixture(t);
  await A.startSession('first');
  await A.startSession('second');
  await A.joinSession('first');
  const intended = A.view().session.id;
  assert.equal(intended, 'first');
  const joining = A.joinSession('second');
  const sending = assert.rejects(A.sendPrompt('Only for first'), { code: 'session-changed' });
  await Promise.all([joining, sending]);
  await A.idle();
  assert.equal(A.view().session.id, 'second');
  assert.equal((await git(a, ['branch', '--show-current'])).stdout.trim(), 'conflab/second');
  assert.equal(A.view().session.items.some(i => i.kind === 'prompt' && i.text === 'Only for first'), false);
});
