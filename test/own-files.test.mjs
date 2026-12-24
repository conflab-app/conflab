// Starting or joining from a folder that has files of the person's own: they are asked about, never shared, never lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './helpers/world.mjs';
import './helpers/fast-git.mjs';
import { Engine } from '../src/engine.mjs';
import { git, headSha, remoteSha } from '../src/git.mjs';
import * as codesync from '../src/codesync.mjs';
import { broughtText, keptNote, ownFilesWords, withLinks } from '../public/render.js';

const fake = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url));

async function fixture(t) {
  const world = await makeWorld(['Avery', 'Morgan']);
  const engines = world.clones.map((root) => new Engine({ root, claudePath: fake }));
  t.after(async () => {
    for (const e of engines) e.close();
    await Promise.all(engines.map((e) => e.idle()));
    await world.cleanup();
  });
  await Promise.all(engines.map((e) => e.init()));
  const at = (root) => ({
    write: async (p, text) => { await fsp.mkdir(path.dirname(path.join(root, p)), { recursive: true }); await fsp.writeFile(path.join(root, p), text); },
    read: (p) => fsp.readFile(path.join(root, p), 'utf8').catch(() => null),
    status: async () => (await git(root, ['status', '--porcelain', '-uall'])).stdout.trimEnd().split('\n').filter(Boolean).sort(),
    exclude: () => fsp.readFile(path.join(root, '.git/info/exclude'), 'utf8').catch(() => ''),
    branch: async () => (await git(root, ['branch', '--show-current'])).stdout.trim(),
    stashes: async () => (await git(root, ['stash', 'list'])).stdout.trim(),
  });
  const [a, b] = world.clones;
  return { A: engines[0], B: engines[1], a, b, fa: at(a), fb: at(b), remote: world.remote };
}
const onRemote = async (remote, branch) => (await git(remote, ['ls-tree', '-r', '--name-only', branch])).stdout.trim().split('\n').sort();
const refusal = (p) => p.then(() => assert.fail('it was not refused'), (err) => err);

test('start: new files stay in the folder, on this computer only, and the session starts', async (t) => {
  const { A, fa, remote } = await fixture(t);
  await fa.write('audit/one.png', '1');
  await fa.write('audit/two [x].png', '2');
  await fa.write('note.txt', 'mine');
  const err = await refusal(A.startSession('demo', 'Describe the project'));
  assert.equal(err.code, 'dirty');
  assert.equal(err.message, 'This folder has 3 new files that are not saved in Git yet: "audit/", "note.txt".');
  const { own } = err.detail;
  assert.deepEqual({ ...own, id: null }, { id: null, fresh: 3, changed: 0, rows: [{ name: 'audit/', files: 2 }, { name: 'note.txt', files: 1 }], more: 0 });
  assert.equal(await fa.branch(), 'main');
  const view = await A.startSession('demo', 'Describe the project', { mine: own.id });
  assert.deepEqual([...view.kept].sort(), ['audit/one.png', 'audit/two [x].png', 'note.txt']);
  await A.idle();
  assert.equal(A.view().session.step.inStep, true);
  assert.equal(A.view().session.aside, null);
  assert.equal(await fa.read('audit/two [x].png'), '2');
  assert.deepEqual(await fa.status(), []);
  assert.deepEqual(await onRemote(remote, 'conflab/demo'), ['README.md']);
  // Only those very files: a new one beside them is seen as ever.
  await fa.write('audit/three.png', '3');
  assert.deepEqual(await fa.status(), ['?? audit/three.png']);
});

test('start: changed files are put away, the AI starts from the saved version, and they come back in the session', async (t) => {
  const { A, a, fa, remote } = await fixture(t);
  const saved = await fa.read('README.md');
  await fa.write('README.md', `${saved}my line\n`);
  await fa.write('new.txt', 'new');
  const { own } = (await refusal(A.startSession('demo', 'Describe the project'))).detail;
  assert.deepEqual([own.fresh, own.changed], [1, 1]);
  await A.startSession('demo', 'Describe the project', { mine: own.id });
  await A.idle();
  assert.equal(await fa.read('README.md'), saved);
  assert.ok(A.view().session.aside, 'the page offers to bring them back');
  assert.equal((await git(remote, ['show', 'conflab/demo:README.md'])).stdout, saved);
  await A.bringBack();
  assert.equal(await fa.read('README.md'), `${saved}my line\n`);
  assert.equal(await fa.read('new.txt'), 'new');
  assert.equal(await headSha(a), await remoteSha(a, 'conflab/demo'));
  assert.equal(await fa.stashes(), '');
});

test('start: a list that changed after it was shown is asked about again', async (t) => {
  const { A, fa } = await fixture(t);
  await fa.write('one.txt', '1');
  const first = (await refusal(A.startSession('demo'))).detail.own;
  await fa.write('two.txt', '2');
  const again = await refusal(A.startSession('demo', undefined, { mine: first.id }));
  assert.equal(again.code, 'dirty');
  assert.notEqual(again.detail.own.id, first.id);
  assert.deepEqual(await fa.status(), ['?? one.txt', '?? two.txt']);
  assert.ok(!(await fa.exclude()).includes('/one.txt'));
});

test('start: when it fails, everything is as it was before', async (t) => {
  const { A, B, a, fa } = await fixture(t);
  await B.startSession('taken');
  await fa.write('.git/info/exclude', '# mine\n/old.log\n');
  await fa.write('README.md', 'edited');
  await fa.write('gone/away.txt', 'x');
  const { own } = (await refusal(A.startSession('demo'))).detail;
  const before = await fa.status();
  // The name is taken: nothing is touched. Then: the shared copy cannot be reached when the push is made.
  assert.equal((await refusal(A.startSession('taken', undefined, { mine: own.id }))).code, 'session-exists');
  assert.deepEqual(await fa.status(), before);
  await git(a, ['config', 'remote.origin.pushurl', path.join(a, 'nowhere.git')]);
  await refusal(A.startSession('demo', undefined, { mine: own.id }));
  assert.deepEqual(await fa.status(), before);
  assert.equal(await fa.read('README.md'), 'edited');
  assert.equal(await fa.read('gone/away.txt'), 'x');
  assert.equal(await fa.exclude(), '# mine\n/old.log\n');
  assert.equal(await fa.stashes(), '');
  assert.equal(await fa.branch(), 'main');
  assert.equal(A.view().session, null);
});

test('start: a deleted file with a new folder in its place, a file marked for the next save, and one moved', async (t) => {
  const { A, a, fa } = await fixture(t);
  await fa.write('data', 'a file');
  await fa.write('old-name.txt', 'a long enough text to be seen as the same file\n'.repeat(5));
  await git(a, ['add', '.']);
  await git(a, ['commit', '-m', 'more']);
  await git(a, ['push', 'origin', 'main']);
  await fsp.rm(path.join(a, 'data'));
  await fa.write('data/inner.txt', 'in a folder now');
  await git(a, ['mv', 'old-name.txt', 'new-name.txt']);
  await fa.write('marked.txt', 'marked');
  await git(a, ['add', 'marked.txt']);
  const { own } = (await refusal(A.startSession('demo'))).detail;
  await A.startSession('demo', undefined, { mine: own.id });
  assert.deepEqual(await fa.status(), []);
  assert.equal(await fa.read('data'), 'a file');
  assert.equal(await fa.read('marked.txt'), 'marked');
  await A.bringBack();
  assert.equal(await fa.read('data/inner.txt'), 'in a folder now');
  assert.equal(await fa.read('old-name.txt'), null);
  assert.ok((await fa.read('new-name.txt')).startsWith('a long enough'));
});

test('clearFolder: too many new files to name one by one are kept as whole folders, or refused with nothing changed', async (t) => {
  const { a, fa } = await fixture(t);
  for (let i = 0; i < 5; i++) await fa.write(`many/${i}.txt`, String(i));
  const head = await headSha(a);
  const opts = { head, branch: 'main', who: 'Avery', most: 3 };
  const cleared = await codesync.clearFolder(a, 'demo', new Date(), await codesync.changedEntries(a, head), opts);
  assert.deepEqual(cleared.kept, ['many/']);
  await cleared.undo();
  for (let i = 0; i < 5; i++) await fa.write(`${i}.txt`, String(i));
  const before = [await fa.status(), await fa.exclude()];
  const err = await refusal(codesync.clearFolder(a, 'demo', new Date(), await codesync.changedEntries(a, head), opts));
  assert.match(err.message, /^This folder has 10 new files that are not saved in Git: too many/);
  assert.deepEqual([await fa.status(), await fa.exclude()], before);
});

test('start: in the middle of a merge nothing is put away, and the message says how to end it', async (t) => {
  const { A, a, fa } = await fixture(t);
  await git(a, ['checkout', '-q', '-b', 'other']);
  await fa.write('README.md', 'theirs');
  await git(a, ['commit', '-qam', 'theirs']);
  await git(a, ['checkout', '-q', 'main']);
  await fa.write('README.md', 'ours');
  await git(a, ['commit', '-qam', 'ours']);
  await git(a, ['merge', 'other'], { allowFail: true });
  const err = await refusal(A.startSession('demo'));
  assert.equal(err.code, 'dirty');
  assert.equal(err.detail?.own, undefined);
  assert.match(err.message, /still combining changes.*then start again\.$/i);
});

test('join: the same question, and the person\'s files are neither shared nor written over', async (t) => {
  const { A, B, b, fb, remote } = await fixture(t);
  await A.startSession('demo', 'Add a file [[write shared.txt from A]]');
  await A.idle();
  const saved = await fb.read('README.md');
  await fb.write('README.md', `${saved}B's line\n`);
  await fb.write('mine/draft.txt', 'draft');
  const { own } = (await refusal(B.joinSession('demo'))).detail;
  const view = await B.joinSession('demo', { mine: own.id });
  assert.deepEqual(view.kept, ['mine/draft.txt']);
  assert.equal(view.session.step.inStep, true);
  assert.ok(view.session.aside);
  assert.equal(await fb.read('shared.txt'), 'from A');
  assert.equal(await fb.read('mine/draft.txt'), 'draft');
  assert.equal(await fb.read('README.md'), saved);
  assert.deepEqual(await onRemote(remote, 'conflab/demo'), ['README.md', 'shared.txt']);
  await B.bringBack();
  assert.equal(await fb.read('README.md'), `${saved}B's line\n`);
  assert.equal(await headSha(b), await remoteSha(b, 'conflab/demo'));
});

test('join: a file of mine that the session has too is not written over, and all is as it was', async (t) => {
  const { A, B, fb } = await fixture(t);
  await A.startSession('demo', 'Add a file [[write shared.txt from A]]');
  await A.idle();
  await fb.write('shared.txt', 'my own');
  await fb.write('README.md', 'edited');
  const { own } = (await refusal(B.joinSession('demo'))).detail;
  const err = await refusal(B.joinSession('demo', { mine: own.id }));
  assert.equal(err.code, 'not-switched');
  assert.match(err.message, /shared\.txt/);
  assert.equal(await fb.read('shared.txt'), 'my own');
  assert.equal(await fb.read('README.md'), 'edited');
  assert.deepEqual(await fb.status(), [' M README.md', '?? shared.txt']);
  assert.equal(await fb.branch(), 'main');
});

test('in a session with changes not shared yet, another one is not started over them', async (t) => {
  const { A, fa } = await fixture(t);
  await A.startSession('demo');
  await fa.write('x.txt', 'x');
  const err = await refusal(A.startSession('other'));
  assert.equal(err.code, 'dirty');
  assert.equal(err.detail?.own, undefined);
  assert.match(err.message, /not shared with the open session yet\. Share them, or set them aside, before starting another session\.$/);
});

test('the words of the question', () => {
  const texts = (own, joining) => { const w = ownFilesWords(own, joining); return [w.button, ...w.lines.map((l) => l.text ?? l.items)]; };
  assert.deepEqual(texts({ fresh: 66, changed: 0, rows: [{ name: 'audit/', files: 63 }, { name: 'a.md', files: 1 }], more: 1 }), [
    'Keep them on this computer and start', 'This folder has 66 new files that are not saved in Git yet:', ['audit/ (63 files)', 'a.md', 'and 1 more'],
    'The new files stay in this folder, on this computer only. The others do not get them. Git no longer looks after them: if the project gets a file of the same name later, "git pull" can write over yours.',
    'Do you want to share them instead? Save them in Git first (commit), then start.',
  ]);
  const one = texts({ fresh: 0, changed: 1, rows: [{ name: 'a.md', files: 1 }], more: 0 }, true);
  assert.equal(one[0], 'Keep it on this computer and join');
  assert.equal(one[1], 'This folder has 1 changed file that is not saved in Git yet:');
  assert.match(one[3], /^Your changes to files the project already has are put away safely/);
});

test('links in a message: only pages of GitHub\'s', () => {
  assert.deepEqual(withLinks('Open https://github.com/settings/emails, then https://github.com.evil.example/x and https://example.com/y.'), [
    { text: 'Open ' }, { url: 'https://github.com/settings/emails' }, { text: ', then ' }, { url: 'https://github.com' }, { text: '.evil.example/x and https://example.com/y.' },
  ]);
  assert.deepEqual(withLinks('plain'), [{ text: 'plain' }]);
});

test('a project that is not on GitHub, or whose link has another name: what to do', async (t) => {
  const { A, a } = await fixture(t);
  await git(a, ['remote', 'rename', 'origin', 'upstream']);
  assert.match((await refusal(A.init())).message, /"upstream"\. Run "git remote rename upstream origin" in this folder/);
  await git(a, ['remote', 'remove', 'upstream']);
  assert.match((await refusal(A.init())).message, /only on this computer so far.*"Publish repository"/);
});

test('a file renamed in the folder is put away as a whole, and comes back as a whole', async (t) => {
  const { A, a, fa, remote } = await fixture(t);
  await fa.write('old é.txt', 'a long enough text to be seen as the same file\n'.repeat(5));
  await git(a, ['add', '.']);
  await git(a, ['commit', '-m', 'more']);
  await git(a, ['push', 'origin', 'main']);
  await fsp.rename(path.join(a, 'old é.txt'), path.join(a, 'new é.txt'));
  await fa.write('beside é.txt', 'mine');
  const { own } = (await refusal(A.startSession('demo'))).detail;
  assert.deepEqual([own.fresh, own.changed], [1, 2]);
  const view = await A.startSession('demo', undefined, { mine: own.id });
  assert.deepEqual(view.kept, ['beside é.txt']);
  assert.ok((await fa.read('old é.txt')).startsWith('a long'));
  const { brought } = await A.bringBack();
  assert.deepEqual(brought.out, ['beside é.txt'], 'and it is said which new files are still left out');
  assert.match(broughtText(brought), /This new file still stays on this computer only: "?beside é\.txt/);
  assert.deepEqual((await git(a, ['-c', 'core.quotepath=false', 'status', '--porcelain'])).stdout.trimEnd().split('\n').sort(), [' D "old é.txt"', '?? "new é.txt"']);
  assert.deepEqual(await onRemote(remote, 'conflab-data/demo').then((l) => l.filter((f) => f.includes('beside'))), []);
});

test('start: a failed one also puts back what was marked for the next save, and an older set of changes stays put away', async (t) => {
  const { A, a, fa } = await fixture(t);
  const saved = await fa.read('README.md');
  await fa.write('README.md', `${saved}older\n`);
  await fa.write('two.txt', 'older two');
  await codesync.clearFolder(a, 'demo', new Date(0), await codesync.changedEntries(a, await headSha(a)), { head: await headSha(a), branch: 'main', who: 'Avery', most: 1000 }).then((c) => c.done());
  assert.notEqual(await fa.stashes(), '');
  await fsp.rm(path.join(a, 'two.txt'));
  await fa.write('README.md', `${saved}marked\n`);
  await fa.write('s.txt', 'marked');
  await git(a, ['add', 'README.md', 's.txt']);
  await fa.write('README.md', `${saved}marked\nand more\n`);
  await fa.write('s.txt', 'marked, and more');
  const before = [await fa.status(), (await git(a, ['diff', '--cached'])).stdout, await fa.stashes(), (await fsp.readdir(a)).sort()];
  const { own } = (await refusal(A.startSession('demo'))).detail;
  await git(a, ['config', 'remote.origin.pushurl', path.join(a, 'nowhere.git')]);
  await refusal(A.startSession('demo', undefined, { mine: own.id }));
  assert.deepEqual([await fa.status(), (await git(a, ['diff', '--cached'])).stdout, await fa.stashes(), (await fsp.readdir(a)).sort()], before);
});

test('Conflab ends in the middle of a start: the next one puts all of it back', async (t) => {
  const { a, fa } = await fixture(t);
  await fa.write('README.md', 'edited');
  await fa.write('new é.txt', 'new');
  const before = [await fa.status(), await fa.exclude()];
  const head = await headSha(a);
  await codesync.clearFolder(a, 'demo', new Date(), await codesync.changedEntries(a, head), { head, branch: 'main', who: 'Avery', most: 1000 });
  assert.deepEqual(await fa.status(), []);
  const next = new Engine({ root: a, claudePath: fake });
  t.after(() => next.close());
  await next.init();
  assert.deepEqual([await fa.status(), await fa.exclude()], before);
  assert.equal(await fa.read('README.md'), 'edited');
  assert.equal(next.view().error, null);
  assert.equal(await codesync.notCleared(a), null);
});

test('Conflab ends in the middle of a start, and the folder is on another branch now: it says where the files are', async (t) => {
  const { a, fa } = await fixture(t);
  await fa.write('README.md', 'edited');
  await fa.write('new.txt', 'new');
  const head = await headSha(a);
  await codesync.clearFolder(a, 'demo', new Date(), await codesync.changedEntries(a, head), { head, branch: 'main', who: 'Avery', most: 1000 });
  await git(a, ['checkout', '-q', '-b', 'conflab/demo']);
  const next = new Engine({ root: a, claudePath: fake });
  t.after(() => next.close());
  await next.init();
  assert.match(next.view().error, /^Conflab was closed while it opened the session "demo"\. .*"git stash pop".*passes over them now: "new\.txt"/);
});

test('join: with no answer to the push, the folder is on the session: the files stay put away, and it is said where', async (t) => {
  const { A, B, b, fb } = await fixture(t);
  await A.startSession('demo');
  await fb.write('README.md', 'edited');
  await fb.write('private.txt', 'private');
  const { own } = (await refusal(B.joinSession('demo'))).detail;
  await git(b, ['config', 'remote.origin.pushurl', 'http://127.0.0.1:9/nowhere.git']);
  const err = await refusal(B.joinSession('demo', { mine: own.id }));
  if (await fb.branch() === 'conflab/demo') {
    assert.match(err.message, /put away safely.*passes over them now: "private\.txt"/);
    assert.deepEqual(await fb.status(), []);
  } else assert.deepEqual(await fb.status(), [' M README.md', '?? private.txt']);
  assert.equal(await codesync.notCleared(b), null);
});

test('join: where two names of the session are one file here, the folder is not switched and nothing is put away', async (t) => {
  const { A, B, a, b, fb } = await fixture(t);
  if (!codesync.foldsHere(b)) return t.skip('this disk keeps the two names apart');
  await A.startSession('demo');
  const blob = (await git(a, ['rev-parse', 'HEAD:README.md'])).stdout.trim();
  await git(a, ['update-index', '--add', '--cacheinfo', `100644,${blob},Notes.txt`, '--cacheinfo', `100644,${blob},notes.txt`]);
  await git(a, ['commit', '-q', '-m', 'two names']);
  await git(a, ['push', '-q', 'origin', 'conflab/demo']);
  await fb.write('README.md', 'edited');
  const { own } = (await refusal(B.joinSession('demo'))).detail;
  const view = await B.joinSession('demo', { mine: own.id });
  assert.equal(view.session.aside, null);
  assert.equal(await fb.read('README.md'), 'edited');
  assert.equal(await fb.branch(), 'main');
});

test('what a whole folder that is left out means is said', () => {
  assert.match(ownFilesWords({ fresh: 2000, changed: 0, rows: [], whole: true }).lines[2].text, /whole new folders are left out, with all that comes into them later/);
  assert.match(keptNote(['data/']), /^data\/ stays on this computer only, with all that comes into it\./);
});
