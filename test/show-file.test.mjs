// "Show in folder": a file of an answer is pointed at in the computer's own file window, never opened or run.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { showCommand, inFolder, startShow } from '../src/show-file.mjs';
import { setup, startAll, prompt, lastItem } from './helpers/engine.mjs';

const NOT_HERE = { code: 'no-file', message: 'That file is not in this folder.' };

describe('the command', () => {
  test('macOS: Finder points at the file', () => {
    assert.deepEqual(showCommand('/p/a b/$(x).html', 'darwin'), { file: '/usr/bin/open', args: ['-R', '/p/a b/$(x).html'], options: {} });
  });
  test('Windows: Explorer points at the file; "/select," is what keeps it from opening it', () => {
    const c = showCommand('C:\\p\\a, b & c.html', 'win32', { SystemRoot: 'D:\\Win' });
    assert.deepEqual(c, { file: 'D:\\Win\\explorer.exe', args: ['/select,"C:\\p\\a, b & c.html"'], options: { windowsVerbatimArguments: true } });
    assert.equal(showCommand('C:\\p\\a', 'win32', {}).file, 'C:\\Windows\\explorer.exe');
  });
  test('Linux: the folder it is in, as there is no one way to point at a file', () => {
    assert.deepEqual(showCommand('/p/notes/run.desktop', 'linux'), { file: 'xdg-open', args: ['/p/notes'], options: {} });
  });
});

describe('starting it', () => {
  const start = (platform, happens) => {
    const calls = [];
    const child = Object.assign(new EventEmitter(), { unref() { calls.push('unref'); } });
    const done = startShow('/p/a.txt', { platform, env: {}, waitMs: 40, spawn: (...a) => { calls.push(a); setImmediate(() => happens(child)); return child; } });
    return { done, calls };
  };
  test('no shell, nothing of Conflab\'s held open, and it outlives Conflab', async () => {
    const { done, calls } = start('darwin', (c) => c.emit('exit', 0));
    await done;
    const [, , options] = calls[0];
    assert.equal(options.shell, false);
    assert.equal(options.stdio, 'ignore');
    assert.equal(options.detached, true);
    assert.notEqual(options.windowsHide, true, 'it would hide the window asked for');
    assert.ok(calls.includes('unref'));
  });
  test('a file window that stays open is fine', async () => { await start('linux', () => {}).done; });
  test('no such program, or it failed: where the file is, in words', async () => {
    const said = { code: 'no-show', message: 'This computer could not show the folder. The file is here: /p/a.txt' };
    await assert.rejects(start('linux', (c) => c.emit('error', new Error('ENOENT'))).done, said);
    await assert.rejects(start('linux', (c) => c.emit('exit', 3)).done, said);
    await start('win32', (c) => c.emit('exit', 1)).done; // Explorer ends with 1 when all went well
  });
});

describe('a file in the folder', () => {
  test('its path; null for anything else', async () => {
    const base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-show-')));
    try {
      const root = path.join(base, 'project');
      await fsp.mkdir(path.join(root, 'notes'), { recursive: true });
      await fsp.writeFile(path.join(root, 'notes', 'a b.txt'), 'a');
      await fsp.writeFile(path.join(root, '-R'), 'a');
      await fsp.writeFile(path.join(base, 'secret.txt'), 's');
      assert.equal(await inFolder(root, 'notes/a b.txt'), path.join(root, 'notes', 'a b.txt'));
      assert.equal(await inFolder(root, '-R'), path.join(root, '-R'));
      assert.equal(await inFolder(root, 'notes/'), path.join(root, 'notes'), 'a folder, named as one');
      for (const bad of ['', '.', '..', 'notes', '/', 'notes//', '../', 'gone/', '-R/', 'gone.txt', '../secret.txt', 'notes/../../secret.txt', 'notes/../notes/a b.txt', './-R', 'notes//a b.txt',
        path.join(base, 'secret.txt'), 'notes/a b.txt\0', 'notes/a b.txt\n', 'notes/a b.txt/x', null, undefined, 3, ['-R']]) {
        assert.equal(await inFolder(root, bad), null, JSON.stringify(bad));
      }
    } finally { await fsp.rm(base, { recursive: true, force: true }); }
  });
  test('Windows: no other way to write a path', async () => {
    for (const bad of ['a\\b', 'C:a', 'a.txt:stream', 'a"b', 'a*', 'a?', 'a|b', 'a.', 'a ', 'a./b']) assert.equal(await inFolder('C:\\p', bad, 'win32'), null, bad);
  });
  test('no link, neither to a file nor to a folder on the way', async (t) => {
    const base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-show-')));
    try {
      const root = path.join(base, 'project');
      await fsp.mkdir(path.join(base, 'other'));
      await fsp.mkdir(root);
      await fsp.writeFile(path.join(base, 'other', 'a.txt'), 'a');
      await fsp.symlink(path.join(base, 'other'), path.join(root, 'out'), 'junction');
      assert.equal(await inFolder(root, 'out/a.txt'), null);
      try { await fsp.symlink(path.join(base, 'other', 'a.txt'), path.join(root, 'a.txt')); } catch { t.diagnostic('links to files are not allowed here'); return; }
      assert.equal(await inFolder(root, 'a.txt'), null);
    } finally { await fsp.rm(base, { recursive: true, force: true }); }
  });
});

test('the engine: only files of this session\'s answers that are here now', async () => {
  const shown = [];
  const w = await setup(['Karl', 'Tobias'], { engine: { startShow: async (p) => { shown.push(p); } } });
  try {
    const [A, B] = w.engines;
    assert.deepEqual(await A.filesHere(), []);
    await startAll(w, 'Show');
    await prompt(A, 'write it [[write notes/a.txt hello]]');
    const { commit } = lastItem(A);
    const root = w.world.clones[0];
    assert.deepEqual(await A.filesHere(), ['notes/a.txt']);
    assert.deepEqual(await B.filesHere(), [], 'not here yet');
    await A.showFile({ commit, file: 'notes/a.txt' });
    assert.deepEqual(shown, [path.join(root, 'notes', 'a.txt')]);
    for (const [c, file] of [[commit, 'README.md'], [commit, '../x'], [commit, undefined], [commit, path.join(root, 'notes', 'a.txt')], ['0000000', 'notes/a.txt'], [undefined, 'notes/a.txt'], ['HEAD', 'notes/a.txt']]) {
      await assert.rejects(A.showFile({ commit: c, file }), { code: 'bad-input' });
    }
    await assert.rejects(A.showFile(), { code: 'bad-input' });
    await fsp.rm(path.join(root, 'notes', 'a.txt'));
    await assert.rejects(A.showFile({ commit, file: 'notes/a.txt' }), NOT_HERE);
    assert.deepEqual(await A.filesHere(), []);
    assert.equal(shown.length, 1);
    await B.tick();
    assert.deepEqual(await B.filesHere(), ['notes/a.txt']);
  } finally { await w.close(); }
});
