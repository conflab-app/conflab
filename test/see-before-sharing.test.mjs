// Review changes: each file and each saved change listed can be looked at before it is shared, as it was reviewed.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git } from '../src/git.mjs';
import { setup, startAll, prompt, remoteRefs } from './helpers/engine.mjs';

const refused = { code: 'bad-input', message: 'That is not part of the review that is open.' };

describe('what a review shows', () => {
  let w; let A; let root; let review; let shown;
  const put = (name, data) => fsp.writeFile(path.join(root, name), data);
  const see = (what) => A.reviewDiff({ tree: review.tree, ...what });
  before(async () => {
    shown = [];
    w = await setup(['Karl', 'Tobias'], { engine: { startShow: async (p) => { shown.push(p); } } });
    [A] = w.engines;
    root = w.world.clones[0];
    await startAll(w, 'Review');
    await prompt(A, 'write it [[write old.txt one]]');
    await A.tick();
    await put('key.txt', 'secret 1\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'Added <b>the key</b>']);
    await fsp.rm(path.join(root, 'key.txt'));
    await git(root, ['commit', '-qam', 'Took it out']);
    await put('README.md', '# other\n');
    await fsp.rm(path.join(root, 'old.txt'));
    await put('new & $(x).html', '<script>alert(1)</script>\n');
    await put('--output=x', 'an odd name\n');
    await put('a.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
    await put('big.txt', 'line\n'.repeat(60000));
    await put('hidden.txt', 'plain text\n');
    await put('.gitattributes', 'hidden.txt -diff\n*.html diff=mine filter=mine\n');
    review = (await A.reviewWork()).review;
  });
  after(() => w.close());

  test('lines added and removed, new and deleted files, odd names', async () => {
    assert.match(await see({ file: 'README.md' }), /^-# test project$[^]*^\+# other$/m);
    assert.match(await see({ file: 'old.txt' }), /^deleted file mode [^]*^-one$/m);
    assert.match(await see({ file: 'new & $(x).html' }), /^new file mode [^]*^\+<script>alert\(1\)<\/script>$/m);
    assert.match(await see({ file: '--output=x' }), /^\+an odd name$/m);
    assert.match(await see({ file: 'big.txt' }), /… the rest is too long to show\.$/);
  });
  test('a picture: that it is no text, and its size', async () => {
    assert.equal(await see({ file: 'a.png' }), 'This file cannot be shown as text. New file, 8 bytes.');
  });
  test('the project cannot call a text file a picture', async () => {
    assert.match(await see({ file: 'hidden.txt' }), /^\+plain text$/m);
  });
  test('the saved changes, with what a later one took out again', async () => {
    assert.deepEqual(review.log.map((c) => c.title.replace(/^[0-9a-f]+ /, '')), ['Took it out', 'Added <b>the key</b>']);
    assert.equal(review.commits, review.log.map((c) => c.title).join('\n'));
    assert.match(await see({ commit: review.log[1].sha }), /^\+secret 1$/m);
    assert.match(await see({ commit: review.log[0].sha }), /^-secret 1$/m);
    assert.equal(await see({ file: 'key.txt' }), 'In the end nothing is different in this file. It was changed and changed back: see the changes saved earlier.');
  });
  test('what was reviewed, not what is in the folder by now', async () => {
    await put('README.md', '# later\n');
    try { assert.match(await see({ file: 'README.md' }), /^\+# other$/m); } finally { await put('README.md', '# other\n'); }
  });
  test('no program that the project names is run', async () => {
    const mark = path.join(w.world.base, 'ran');
    const run = `sh -c 'echo x >> "${mark.replaceAll('\\', '/')}"; cat'`;
    const keys = ['diff.mine.textconv', 'diff.mine.command', 'diff.external', 'filter.mine.clean', 'filter.mine.smudge'];
    for (const key of keys) await git(root, ['config', key, run]);
    try {
      assert.match(await see({ file: 'new & $(x).html' }), /^\+<script>/m);
      await see({ commit: review.log[0].sha });
    } finally { for (const key of keys) await git(root, ['config', '--unset', key]); }
    await assert.rejects(fsp.stat(mark), { code: 'ENOENT' });
  });
  test('Show in folder, for a file that is there', async () => {
    const here = await A.filesHere();
    assert.ok(here.includes('a.png') && !here.includes('old.txt') && !here.includes('key.txt'), here.join());
    await A.showFile({ review: review.tree, file: 'a.png' });
    assert.deepEqual(shown, [path.join(root, 'a.png')]);
    await assert.rejects(A.showFile({ review: review.tree, file: 'package.json' }), refused);
    await assert.rejects(A.showFile({ review: review.base, file: 'a.png' }), refused);
  });
  test('nothing else, and nothing of it leaves this computer', async () => {
    const refs = await remoteRefs(w);
    const { tree, base, head } = review;
    for (const bad of [{}, { file: 'gone.txt' }, { file: '../a.png' }, { file: '' }, { file: ['a.png'] }, { commit: base }, { commit: 'HEAD' }, { commit: '--all' }, { commit: review.log[0].sha.slice(0, 7) },
      { file: 'a.png', commit: review.log[0].sha }, { tree: head, file: 'a.png' }, { tree: base, file: 'a.png' }, { tree: `${tree}^{tree}`, file: 'a.png' }, { tree: undefined, file: 'a.png' }]) {
      await assert.rejects(A.reviewDiff({ tree, ...bad }), refused, JSON.stringify(bad));
    }
    await assert.rejects(A.reviewDiff(), refused);
    await assert.rejects(w.engines[1].reviewDiff({ tree, file: 'a.png' }), refused);
    assert.deepEqual(await remoteRefs(w), refs);
  });
  test('closed: refused, too; another review leaves the open one as it is', async () => {
    A.closeReview({ tree: review.base });   // of another page: not this one
    await see({ file: 'a.png' });
    A.closeReview({ tree: review.tree });
    await assert.rejects(see({ file: 'a.png' }), refused);
    await assert.rejects(A.showFile({ review: review.tree, file: 'a.png' }), refused);
    const old = review;
    review = (await A.reviewWork()).review;
    await put('more.txt', 'more\n');
    review = (await A.reviewWork()).review;
    assert.match(await see({ file: 'more.txt' }), /^\+more$/m);
    // One of them closed, the other is still there; so it is when both pinned the same.
    await A.reviewDiff({ tree: old.tree, file: 'a.png' });
    A.closeReview({ tree: old.tree });
    await assert.rejects(A.reviewDiff({ tree: old.tree, file: 'a.png' }), refused);
    await A.reviewWork();
    A.closeReview({ tree: review.tree });
    assert.match(await see({ file: 'more.txt' }), /^\+more$/m);
  });
  test('two versions put together: what that brought in', async () => {
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'All of it']);
    await git(root, ['checkout', '-qb', 'side', 'HEAD~1']);
    await put('side.txt', 'side\n');
    await git(root, ['add', 'side.txt']);
    await git(root, ['commit', '-qm', 'Side']);
    await git(root, ['checkout', '-q', '-']);
    await git(root, ['merge', '-q', '--no-edit', 'side']);
    review = (await A.reviewWork()).review;
    assert.match(review.log[0].title, /Merge/);
    assert.match(await see({ commit: review.log[0].sha }), /^\+side$/m);
  });
});
