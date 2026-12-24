// The suite on somebody's own Windows computer (test/windows/at-home.mjs): what the tests are given, what is
// ended, when it refuses, and that nothing of the person is in the one file they send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleaner, LEFT_OUT, minutesLeft, ours, refusal, report, testEnv } from './windows/at-home.mjs';

const HOME = 'C:\\Users\\Zoë Zedkarl';
const clean = cleaner({
  folders: [[`${HOME}\\AppData\\Local\\Temp\\conflab-aB3dE6`, '<temp>'], [`${HOME}\\AppData\\Local\\Temp`, '<temp>'], ['D:\\Private Work\\zed\\conflab', '<clone>'], [HOME, '<home>']],
  names: ['zoezed', 'Zoë Zedkarl', 'ZEDBOX-77', 'ZEDCORP', undefined, 'Zoë Q. Zedkarl', 'zz-codes'], emails: ['z.zedkarl@corp.example'],
});

test('nothing of the person is in the result, however it is written', () => {
  const told = [
    `${HOME}\\notes`, `${HOME.toUpperCase()}\\X`, 'c:/users/zoë zedkarl/x', '/c/Users/Zoë Zedkarl/x', '/cygdrive/c/Users/zoezed', JSON.stringify({ at: `${HOME}\\x` }), JSON.stringify(JSON.stringify(`${HOME}\\x`)),
    'file:///C:/Users/Zo%C3%AB%20Zedkarl/x.mjs:3:1', `\\\\?\\${HOME}\\x`, HOME.normalize('NFD'),
    // Windows' short names, of the home folder, of the clone, and as they are where many are alike.
    'C:\\Users\\ZOËZED~1\\AppData', 'C:\\Users\\ZOEZED~2', 'c:\\users\\zo1f3a~1\\x', 'D:\\PRIVAT~1\\zed\\conflab\\test\\a.mjs', 'ZEDBOX~1',
    'ZOEZED, Zoe Zedkarl, zoezed@ZEDBOX-77, ZEDCORP\\zoezed', 'zedbox-77.local', 'Author: Zoë Zedkarl <Z.Zedkarl@corp.example>', 'by zedkarl', 'zz-codes/conflab', 'C--Users-zoezed-conflab',
    'C:\\Users\\somebody.else\\x', '\\\\localhost\\C$\\Users\\another\\x',
  ];
  const out = clean(told.join('\n'));
  assert.doesNotMatch(out.normalize('NFC'), /zo[eë]|zed|private|corp|somebody|another|privat~|zo1f|zz-codes/iu);
  assert.equal(clean(`${HOME}\\AppData\\Local\\Temp\\conflab-aB3dE6\\t\\x`), '<temp>\\t\\x');
  assert.equal(clean('at file:///D:/Private%20Work/zed/conflab/test/a.test.mjs:12:3'), 'at file:///<clone>/test/a.test.mjs:12:3');
  assert.equal(clean('D:\\Private Work\\zed\\conflab\\test\\a.mjs'), '<clone>\\test\\a.mjs');
});

test('what is not of the person stays readable', () => {
  for (const s of ['HEAD~1 and HEAD~10', 'expected 3, got 4', 'C:\\Windows\\System32', 'karl@example.test', 'the test user has no home']) assert.equal(clean(s), s);
  // Short or everyday names are taken out only where they stand for themselves.
  const short = cleaner({ folders: [['C:\\Users\\mat', '<home>'], ['C:\\', '<never>'], ['/', '<never>']], names: ['mat', 'test', 'DESKTOP-7QK2'], emails: [] });
  assert.equal(short('the format of C:\\Users\\mat\\x, by mat: 3 tests on desktop-7qk2 of C:\\dev'), 'the format of <home>\\x, by <name>: 3 tests on <name> of C:\\dev');
});

test('the tests are given a home of their own, Windows and Git, and nothing else of the person', () => {
  const env = testEnv('C:\\T\\conflab-1', {
    platform: 'win32', gitFolders: ['C:\\Git\\cmd'],
    env: { SystemRoot: 'C:\\Windows', Path: 'C:\\Users\\zed\\AppData\\Roaming\\npm;C:\\Git\\cmd', USERPROFILE: 'C:\\Users\\zed', USERNAME: 'zed', APPDATA: 'C:\\Users\\zed\\AppData\\Roaming', ANTHROPIC_API_KEY: 'secret',
      GIT_ASKPASS: 'x', NODE_OPTIONS: '--x', OneDrive: 'C:\\Users\\zed\\OneDrive', CODEX_HOME: 'x', PROCESSOR_ARCHITECTURE: 'AMD64', 'ProgramFiles(x86)': 'C:\\P' },
  });
  assert.doesNotMatch(JSON.stringify(env), /zed|secret/);
  assert.equal(env.Path, 'C:\\Git\\cmd;C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Windows\\System32\\WindowsPowerShell\\v1.0');
  for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) assert.ok(env[k].startsWith('C:\\T\\conflab-1\\'), k);
  assert.equal(env.HOMEDRIVE + env.HOMEPATH, env.USERPROFILE);
  assert.deepEqual([env.SystemRoot, env['ProgramFiles(x86)'], env.NODE_OPTIONS, env.GIT_ASKPASS, env.CODEX_HOME, env.OneDrive], ['C:\\Windows', 'C:\\P', undefined, undefined, undefined, undefined]);
  assert.equal(testEnv('/t/conflab-1', { platform: 'linux', env: { PATH: '/bin' } }).PATH, '/bin');
});

test('it refuses, and says what to do', () => {
  const good = { platform: 'win32', gitVersion: 'git version 2.45.1.windows.1', status: '', clone: 'C:\\dev\\conflab' };
  assert.equal(refusal(good), null);
  assert.match(refusal({ ...good, platform: 'darwin' }), /for Windows.*npm test/);
  assert.equal(refusal({ ...good, platform: 'darwin', anywhere: true }), null);
  assert.match(refusal({ ...good, gitVersion: null }), /not found.*git-scm/);
  assert.match(refusal({ ...good, gitVersion: 'git version 2.28.0.windows.1' }), /2\.28\.0 is too old: 2\.29/);
  assert.match(refusal({ ...good, status: null }), /not a Git clone/);
  assert.match(refusal({ ...good, status: ' M src/a.mjs\n?? b\n' }), /changes in this clone[^]* M src\/a\.mjs\n\?\? b\n.*start this again/);
  for (const clone of ['C:\\Users\\k\\OneDrive\\conflab', 'c:/users/k/onedrive - Firm/dev/conflab']) assert.match(refusal({ ...good, clone }), /OneDrive.*outside/, clone);
  assert.match(refusal({ ...good, clone: 'D:\\Cloud\\conflab', env: { OneDriveCommercial: 'd:\\cloud\\' } }), /OneDrive/);
  assert.equal(refusal({ ...good, clone: 'D:\\Cloud2\\onedriver\\conflab', env: { OneDrive: 'D:\\Cloud' } }), null);
});

test('only what it started is ended', () => {
  const N = 1e8;   // far from real numbers: in a container this test itself can be number 30
  const p = (pid, parent, started, marked = false) => ({ pid: pid + N, parent: parent > 1 ? parent + N : parent, started, marked });
  const all = [p(1, 0, 0), p(10, 1, 100), p(11, 10, 110), p(12, 11, 120),
    p(20, 10, 50),              // older than 10: its parent had that number before
    p(30, 99, 130, true),       // its parent is gone, our folder is in its command line
    p(31, 99, 130), p(32, 99, 90, true),   // not our folder, or older than this
    p(33, 1, 130), p(34, 40, 130, true), p(40, 2, 5)];   // another's program that looks at our folder, as a virus scanner does
  assert.deepEqual(ours(all, [{ pid: 10 + N, from: 95, to: Infinity }]).map((x) => x.pid - N).sort(), [11, 12, 30]);
  assert.deepEqual(ours(all, [{ pid: 10 + N, too: true, from: 95, to: Infinity }]).map((x) => x.pid - N).sort(), [10, 11, 12, 30]);
  assert.deepEqual(ours(all, [{ pid: 99 + N, from: 100, to: 125 }]).map((x) => x.pid - N), [30], 'started when that one had ended');
  assert.deepEqual(ours([{ pid: process.pid, parent: 5, started: 10 }], [{ pid: 5, from: 0, to: Infinity }]), []);
});

test('the time left, and the report', () => {
  const at = (more) => minutesLeft({ done: [], going: [], waiting: [], atOnce: 4, now: 0, ...more });
  assert.equal(at({}), 0);
  assert.equal(at({ waiting: ['engine-stop'] }), 12.7, 'not less than the longest');
  const slow = [{ name: 'engine-send', minutes: '23.6' }, { name: 'engine-start', minutes: '19' }];
  assert.ok(at({ waiting: ['engine-stop'], done: slow }) > 18);
  const said = { a: { ok: true, counts: '3 passed, 0 FAILED, 1 SKIPPED (not run)', minutes: '0.1' }, b: { ok: false, counts: '2 passed, 1 FAILED, 0 SKIPPED (not run)', minutes: '2.0', text: 'why' } };
  const text = report({ here: ['one'], names: ['a', 'b'], said, tookMinutes: 2.2 });
  assert.match(text, /^one\n\n2 files: 1 passed, 1 FAILED\. 5 tests passed, 1 failed, 1 not run here\./);
  assert.match(text, /FAILED {2}b: .*\nok {6}a: .*\n\n=+\nwhy\n$/);
  assert.ok(LEFT_OUT['windows-check'] && LEFT_OUT['git-start']);
});
