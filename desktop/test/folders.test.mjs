import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { folderKey, openArg, requestedFolder, projectFor } from '../lib/folders.mjs';

test('folderKey: the resolved path as it is on POSIX', () => {
  assert.equal(folderKey('/home/k/proj/', 'linux'), '/home/k/proj');
  assert.equal(folderKey('/home/k/a/../proj', 'darwin'), '/home/k/proj');
  assert.notEqual(folderKey('/home/k/Proj', 'linux'), folderKey('/home/k/proj', 'linux'));
});

test('folderKey on Windows: letter case and either slash make no difference', () => {
  // git gives the root with forward slashes; the folder dialog gives backslashes.
  assert.equal(folderKey('C:/Users/Karl/Proj', 'win32'), folderKey('c:\\users\\karl\\proj\\', 'win32'));
  assert.notEqual(folderKey('C:\\Users\\Karl\\Proj', 'win32'), folderKey('C:\\Users\\Karl\\Other', 'win32'));
});

test('openArg: the folder after --open, or null', () => {
  assert.equal(openArg(['conflab', '--open', '/p']), '/p');
  assert.equal(openArg(['conflab']), null);
  assert.equal(openArg(['conflab', '--open']), null);
  assert.equal(openArg(['conflab', '--open', '']), null);
  assert.equal(openArg(['conflab', '--open', '--no-sandbox']), null);
});

test('requestedFolder: what a second start asked for, against its own working folder', () => {
  assert.equal(requestedFolder({ open: 'docs', cwd: '/home/k/proj' }), path.resolve('/home/k/proj', 'docs'));
  assert.equal(requestedFolder({ open: path.resolve('/abs/proj'), cwd: '/elsewhere' }), path.resolve('/abs/proj'));
  assert.equal(requestedFolder({ open: null, cwd: '/home/k' }), null);
  assert.equal(requestedFolder({ open: 'docs' }), null, 'no working folder to resolve against');
  assert.equal(requestedFolder(null), null);
  assert.equal(requestedFolder({ open: 5, cwd: '/x' }), null);
});

test('projectFor: the open project with that root, never the window being reused; null for none', () => {
  const a = { win: 'wa', root: '/p/demo' };
  const b = { win: 'wb', root: '/p/other' };
  const projects = new Map([[1, a], [2, b]]);
  assert.equal(projectFor(projects.values(), '/p/demo/', { platform: 'darwin' }), a);
  assert.equal(projectFor(projects.values(), '/p/other', { platform: 'darwin' }), b);
  assert.equal(projectFor(projects.values(), '/p/demo', { except: 'wa', platform: 'darwin' }), null);
  assert.equal(projectFor(projects.values(), '/p/none', { platform: 'darwin' }), null);
  assert.equal(projectFor(projects.values(), null, { platform: 'darwin' }), null);
  assert.equal(projectFor(projects.values(), '', { platform: 'darwin' }), null);
  // A project still without a root (it never started) matches nothing.
  assert.equal(projectFor([{ win: 'wc', root: '' }], '', { platform: 'darwin' }), null);
  // On Windows git gives C:/…, the app may hold C:\…, in another letter case.
  const win = { win: 'ww', root: 'C:\\Users\\Karl\\Demo' };
  assert.equal(projectFor([win], 'c:/users/karl/demo', { platform: 'win32' }), win);
});
