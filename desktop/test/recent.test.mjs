import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_RECENT, addRecent, loadRecent, saveRecent, savesInTurn } from '../lib/recent.mjs';

test('MAX_RECENT is 8', () => {
  assert.equal(MAX_RECENT, 8);
});

test('addRecent puts the folder first and does not change the list it was given', () => {
  const list = ['/a', '/b'];
  assert.deepEqual(addRecent(list, '/c'), ['/c', '/a', '/b']);
  assert.deepEqual(list, ['/a', '/b']);
});

test('addRecent moves a folder that is already listed to the front, once', () => {
  assert.deepEqual(addRecent(['/a', '/b', '/c'], '/b'), ['/b', '/a', '/c']);
});

test('addRecent keeps the newest 8', () => {
  const nine = ['/1', '/2', '/3', '/4', '/5', '/6', '/7', '/8'];
  assert.deepEqual(addRecent(nine, '/new'), ['/new', '/1', '/2', '/3', '/4', '/5', '/6', '/7']);
});

describe('loadRecent and saveRecent', () => {
  let dir;
  before(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab recent é ')); });
  after(async () => { await fsp.rm(dir, { recursive: true, force: true }); });

  test('a missing file is an empty list', async () => {
    assert.deepEqual(await loadRecent(path.join(dir, 'nope.json')), []);
  });

  test('a damaged file, or one that is not a list, is an empty list', async () => {
    const file = path.join(dir, 'bad.json');
    await fsp.writeFile(file, '{ not json');
    assert.deepEqual(await loadRecent(file), []);
    await fsp.writeFile(file, '{"a":1}');
    assert.deepEqual(await loadRecent(file), []);
  });

  test('saveRecent makes the folder, and loadRecent reads the list back in order', async () => {
    const a = path.join(dir, 'proj a');
    const b = path.join(dir, 'proj b');
    await fsp.mkdir(a);
    await fsp.mkdir(b);
    const file = path.join(dir, 'new folder', 'recent.json');
    await saveRecent(file, [b, a]);
    assert.deepEqual(await loadRecent(file), [b, a]);
    assert.deepEqual(JSON.parse(await fsp.readFile(file, 'utf8')), [b, a]);
    assert.deepEqual((await fsp.readdir(path.dirname(file))).sort(), ['recent.json'], 'no temporary file is left');
  });

  test('loadRecent drops folders that no longer exist, files, repeats and anything that is not text', async () => {
    const keep = path.join(dir, 'keep');
    await fsp.mkdir(keep);
    const aFile = path.join(dir, 'a-file.txt');
    await fsp.writeFile(aFile, 'x');
    const file = path.join(dir, 'mixed.json');
    await fsp.writeFile(file, JSON.stringify([path.join(dir, 'gone'), keep, aFile, 7, null, '', keep, { a: 1 }]));
    assert.deepEqual(await loadRecent(file), [keep]);
  });

  test('loadRecent returns at most 8', async () => {
    const file = path.join(dir, 'many.json');
    const many = Array.from({ length: 12 }, (_, i) => `/p${i}`);
    await fsp.writeFile(file, JSON.stringify(many));
    assert.deepEqual(await loadRecent(file, { exists: async () => true }), many.slice(0, 8));
  });

  test('savesInTurn: saves started together are written one at a time, and the last list wins', async () => {
    const file = path.join(dir, 'turns', 'recent.json');
    const save = savesInTurn(file);
    const lists = Array.from({ length: 10 }, (_, i) => Array.from({ length: i + 1 }, (_, j) => `/p${i}-${j}`));
    await Promise.all(lists.map((list) => save(list)));
    assert.deepEqual(JSON.parse(await fsp.readFile(file, 'utf8')), lists.at(-1).slice(0, MAX_RECENT));
    assert.deepEqual(await fsp.readdir(path.dirname(file)), ['recent.json'], 'no temporary file is left');
  });

  test('savesInTurn: a save that fails does not stop the next one', async () => {
    const calls = [];
    const save = savesInTurn('/x.json', async (file, list) => {
      calls.push(list);
      if (calls.length === 1) throw new Error('disk full');
    });
    await assert.rejects(save(['/a']), /disk full/);
    await save(['/b']);
    assert.deepEqual(calls, [['/a'], ['/b']]);
  });

  test('savesInTurn: idle() settles once every save started so far is on disk', async () => {
    const file = path.join(dir, 'idle', 'recent.json');
    const save = savesInTurn(file);
    save(['/first']).catch(() => {});
    save(['/second']).catch(() => {});
    await save.idle();
    assert.deepEqual(JSON.parse(await fsp.readFile(file, 'utf8')), ['/second']);
  });
});
