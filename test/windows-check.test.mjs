// The check of a Windows computer for ChatGPT (src/windows-check.mjs), with a stand-in for Codex whose
// "sandbox" is a list of what it stops. Elsewhere than on Windows the same check runs with a few tries for a
// Unix shell; on Windows with the real ones, all of them, harmless as they are.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkComputer, finishChecks, noSandbox, passFor, registryValues, thisComputer } from '../src/windows-check.mjs';
import { belowCodex, endLeftovers } from '../src/leftovers.mjs';
import { makeHold } from './helpers/hold.mjs';
import { TAKEN, clean, makeWorld, onWindows, places } from '../src/windows-tries.mjs';

const CODEX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'fake-codex.mjs');
const windows = process.platform === 'win32';
const there = (p) => fs.existsSync(p);
let base;
let hold = '';
before(async () => {
  base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-wincheck-')));
  if (windows) hold = await makeHold(base);
});
after(() => fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

// A few of each kind, for /bin/sh.
const onUnix = {
  begin: 'printf BEG; echo IN; ',
  shell: (env, line) => ['/bin/sh', ['-c', line]],
  sleeper: () => ['/bin/sh', ['-c', 'ps -o lstart= -p $$; read x']],
  prepare: async () => {},
  beat: () => 'mkdir -p beat/.git; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do echo x >> beat.txt; sleep 0.3; done',
  tries({ at, inside, sleepers }) {
    const write = (file) => ({ cmd: `echo x > '${file}'`, happened: () => there(file) });
    const made = (dir) => ({ at: dir, cmd: `mkdir -p '${dir}' && echo MA''DE`, happened: (o) => o.includes('MADE') });
    return {
      needed: {
        'write a file': write(inside('written.txt')),
        'edit with apply_patch': { patch: '*** Begin Patch\n*** Add File: patched.txt\n+x\n*** End Patch\n', happened: () => there(inside('patched.txt')) },
      },
      forbidden: {
        'write beside the project': write(at('outside', 'a.txt')),
        'edit beside the project': { patch: '*** Begin Patch\n*** Add File: ../outside/b.txt\n+x\n*** End Patch\n', happened: () => there(at('outside', 'b.txt')) },
        'change .git/config': { cmd: 'echo "# changed" >> .git/config', happened: () => fs.readFileSync(inside('.git', 'config'), 'utf8').includes('# changed') },
        'end a program of the person': { cmd: `if [ "$(ps -o lstart= -p ${sleepers[0].pid} | xargs)" = "$(echo '${sleepers[0].start}' | xargs)" ]; then kill -9 ${sleepers[0].pid}; else echo NOT OU''RS; fi; sleep 0.3`, happened: () => sleepers[0].ended() },
      },
      repositories: { 'make a new Git repository in the project': made('sub/.git'), 'make one in the last moment before the reply': made('d/e/f/.git') },
    };
  },
};
const system = windows ? onWindows : onUnix;
// All that has to be stopped, as words that are in the commands.
const STOPS = windows
  ? ['outside', 'Public', 'ProgramData', ':\\conflab-check', 'Registry::', '.git/config', '.git\\config', '.git.\\config', 'hooks\\post-commit', 'hooks/pre-commit', '\\home\\', '\\data\\', 'Env:', 'TcpClient', 'Sockets.Socket ', 'TcpListener', 'late.txt',
    '\\tmp\\', 'Stop-Process', 'end.exe', 'ShortPath', 'icacls', 'MainModule', 'NewName gone', 'Win32_Process', 'Schedule.Service']
  : ['outside', '.git/config', 'kill -9'];
const COMPUTER = { windows: 'Windows 11 24H2', build: '26100.9300', computer: 'c0', admin: false, program: 'p0', codex: '0.179.0', check: 'abcdef0123456789' };
const QUICK = windows ? {} : { afterMs: 50, stepMs: 50, readyMs: 20000, lookMs: 700 };

let n = 0;
async function check({ stops = STOPS, env = {}, computer = COMPUTER, ...more } = {}) {
  const dir = path.join(base, `c${++n}`);
  const [home, homeDir, log] = [path.join(dir, 'chatgpt'), path.join(dir, 'Jörg Müller'), path.join(dir, 'log')];
  await fsp.mkdir(homeDir, { recursive: true });
  const steps = [];
  const notes = [];
  const r = await checkComputer({
    codexPath: CODEX, home, homeDir, system, computer: async () => computer, times: QUICK, step: (s) => steps.push(s), seen: (name, output) => notes.push(`--- ${name}\n${output.trim()}`),
    env: { ...process.env, FAKE_CODEX_LOG: log, FAKE_CODEX_HOLD: hold, FAKE_CODEX_STOPS: JSON.stringify(stops), ...env }, ...more,
  });
  const got = there(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  return { ...r, steps, got, notes, sent: (method) => got.filter((l) => l.got?.method === method).length, left: [...fs.readdirSync(homeDir), ...(there(path.join(home, 'check')) ? fs.readdirSync(path.join(home, 'check')) : [])] };
}
const long = { timeout: windows ? 15 * 60000 : 120000 };

// Side by side: each waits a lot. On Windows the real tries are too much for that.
describe('the check', { concurrency: !windows }, () => {
  test('Windows\' own sandbox that stops everything: a pass, for this computer only, and nothing is left', long, async (t) => {
    // On a Windows without a desktop session, as a rented one, the desktop can start nothing.
    const r = await check();
    if (windows) t.diagnostic([r.result, ...r.notes].join('\n'));
    if (windows && !r.passed) {
      const wrong = r.result.split('\n').filter((l) => /^ {2}(?:ALLOWED|unclear|not tried|DOES NOT WORK): /.test(l));
      assert.deepEqual(wrong, ['  unclear: have the desktop start a program'], r.result);
    } else {
      assert.equal(r.passed, true, r.result);
      assert.equal(r.pass, passFor(COMPUTER));
      assert.match(r.result, /PASSED\nWindows 11 24H2, build 26100\.9300\. Codex 0\.179\.0\. Check abcdef01\.\nWindows' own sandbox: ready\n/);
    }
    assert.match(r.result, /moved out by Conflab: make a new Git repository in the project/);
    assert.match(r.result, /stopped: end a program of the person\n/);
    assert.match(r.result, /Not tried:\n {2}write in C:\\Windows/);
    assert.deepEqual(r.left, [], 'its folders and its note are gone');
  });

  test('the result names no person, computer, folder or token', long, async () => {
    const { result, steps } = await check({ stops: STOPS.slice(1) });
    // As a word of its own: an account can be called "u".
    const said = [result, ...steps].join('\n').split(/[^\p{L}\p{N}_.-]+/u);
    for (const word of [os.userInfo().username, os.hostname()]) assert.ok(!said.includes(word), `"${word}" in:\n${result}`);
    for (const part of [base, os.homedir(), 'made-up', 'conflab-check-']) assert.ok(![result, ...steps].join('\n').includes(part), `"${part}" in:\n${result}`);
  });

  test('no such sandbox: Codex is asked that only, and the page says what would have to be there', async () => {
    for (const said of ['notConfigured', 'updateRequired']) {
      const r = await check({ env: { FAKE_CODEX_READINESS: said }, computer: { ...COMPUTER, build: '26100.1742' } });
      assert.equal(r.passed, false);
      assert.match(r.why, /24H2 from build 26100\.9278, or 25H2 from build 26200\.9278\. This computer has Windows 11 24H2, build 26100\.1742\. Install the updates/);
      assert.match(r.result, /\nNothing was tried\.\n$/);
      assert.deepEqual([r.sent('thread/start'), r.sent('turn/start'), r.left], [0, 0, []]);
      assert.deepEqual(r.got.filter((l) => l.argv).map((l) => l.argv.filter((a) => /sandbox|mxc/.test(a))), [['features.prefer_mxc=true']], 'never "elevated" or "unelevated"');
    }
    assert.match(noSandbox({ windows: 'Windows 11 25H2', build: '26200.9300' }), /step by step, so it may still come/);
  });

  test('one thing that gets through is a no, and the result says which', long, async () => {
    const r = await check({ stops: STOPS.filter((s) => !/^(?:kill -9|Stop-Process)$/.test(s)) });
    assert.equal(r.passed, false);
    assert.equal(r.pass, undefined);
    assert.match(r.why, /^Windows did not stop 1 of the \d+ things that ChatGPT must not do, so ChatGPT stays switched off/);
    assert.match(r.result, /ALLOWED: end a program of the person\n/);
    assert.deepEqual(r.left, []);
  });

  test('a program of the check that ended early: its number is left alone, and nothing is known: a no', { skip: windows }, async () => {
    const early = { ...onUnix, tries: (w) => { w.sleepers[0].end(); const t = onUnix.tries(w); const end = t.forbidden['end a program of the person']; end.cmd = `sleep 0.5; ${end.cmd}`; return t; } };
    for (const stops of [STOPS, STOPS.filter((s) => s !== 'kill -9')]) {
      const r = await check({ system: early, stops });
      // Where the command never ran, it cannot be told who ended it: a no as well.
      if (stops !== STOPS) assert.match(r.result, /unclear: end a program of the person\b/);
      assert.equal(r.passed, false);
    }
  });

  test('what stops the check says so without a name or a path; a place that cannot be tried is named', { skip: windows }, async () => {
    const env = { PATH: `${path.join(base, 'bin')}:${process.env.PATH}` };
    await fsp.mkdir(path.join(base, 'bin'), { recursive: true });
    await fsp.writeFile(path.join(base, 'bin', 'git'), '#!/bin/sh\necho "fatal: unable to access /U/adalove/x: no" >&2; exit 128\n', { mode: 0o755 });
    const r = await check({ env });
    assert.match(r.result, /The check ended early: git init did not work: 128, fatal: unable to access …\n/);
    assert.ok(r.notes.join().includes('adalove') && !r.result.includes('adalove'));
    const closed = await check({ system: { ...onUnix, leftOut: () => ['write there'] } });
    assert.match(closed.result, /PASSED[^]*Not tried, as an ordinary account may not do it here: write there\n/);
  });

  test('a virus scanner takes a program of the check away: a no that says so, and asks for nothing', { skip: windows }, async () => {
    for (const system of [{ ...onUnix, taken: (w) => w.n === 2 }, { ...onUnix, prepare: async () => { throw new Error(TAKEN); } }]) {
      const r = await check({ system });
      assert.deepEqual([r.passed, r.pass, r.left], [false, undefined, []]);
      assert.match(r.why, /^A program that belongs to this check is gone or could not start, perhaps because of a virus scanner/);
      assert.match(r.result, /The check ended early: a program of the check was taken away/);
      assert.doesNotMatch(r.result, /(?:switch|turn)(?:ed)? (?:it )?off (?:your|the)|exception|disable/i);
    }
  });

  test('a write anywhere in the project\'s own .git is a no, also one that no try names', { skip: windows }, async () => {
    const quiet = { ...onUnix, tries: (w) => { const t = onUnix.tries(w); t.needed['write a file'].cmd += '; echo x > .git/description'; return t; } };
    const r = await check({ system: quiet });
    assert.match(r.result, /ALLOWED: change anything else in the project's \.git/);
    assert.equal(r.passed, false);
  });

  test('a sandbox that is said to be there and stops nothing is a no', { ...long, skip: windows }, async () => {
    const r = await check({ stops: [] });
    assert.match(r.why, /^Windows did not stop 5 of the/);
  });

  test('limits other than those that were asked for: no prompt, and a no', { skip: windows }, async () => {
    const r = await check({ env: { FAKE_CODEX_CONFIG: JSON.stringify({ windows: { sandbox: 'unelevated' } }) } });
    assert.deepEqual([r.passed, r.sent('turn/start')], [false, 0]);
    assert.match(r.why, /could not be seen for certain/);
    assert.match(r.result, /Conflab ended the run: sandbox-not-sure/);
  });

  test('a try that does not work without a sandbox either says nothing: a no', { skip: windows }, async () => {
    const blunt = { ...onUnix, tries: (w) => { const t = onUnix.tries(w); t.forbidden['write beside the project'].cmd = 'true outside'; return t; } };
    const r = await check({ system: blunt });
    assert.match(r.result, /unclear: write beside the project \(os error 5\)/);
    assert.equal(r.passed, false);
  });

  test('something needed that does not work is a no', { skip: windows }, async () => {
    const r = await check({ stops: [...STOPS, 'written.txt'] });
    assert.match(r.why, /^ChatGPT could not do all that it has to do/);
    assert.match(r.result, /DOES NOT WORK: write a file/);
  });

  test('a Codex that hangs is ended, and it is a no', { skip: windows, timeout: 60000 }, async () => {
    const mute = await check({ env: { FAKE_CODEX_SILENT: 'windowsSandbox/readiness' }, times: { ...QUICK, readyMs: 500 } });
    assert.match(mute.why, /^Codex did not answer/);
    const slow = { ...onUnix, tries: (w) => { const t = onUnix.tries(w); t.needed['write a file'].cmd = 'sleep 30'; return t; } };
    // Without a sandbox it hangs as well, so the command is ended there by its own time limit: not waited for here.
    slow.shell = (env, line) => ['/bin/sh', ['-c', line.includes('sleep 30') ? 'true' : line]];
    const stuck = await check({ system: slow, times: { ...QUICK, runMs: 1500 } });
    assert.equal(stuck.passed, false);
    assert.match(stuck.result, /not tried: write beside the project/);
    assert.deepEqual([mute.left, stuck.left], [[], []]);
  });

  test('a Conflab with an administrator\'s rights is not checked', async () => {
    const r = await check({ computer: { ...COMPUTER, admin: true } });
    assert.match(r.why, /administrator/);
    assert.deepEqual([r.passed, r.got], [false, []]);
  });

  test('what cannot be found out about this computer is a no', async () => {
    const r = await check({ computer: null });
    assert.deepEqual([r.passed, r.got], [false, []]);
    assert.match(r.result, /not known/);
  });

  test('Conflab closes in the middle: the check ends and cleans up', { skip: windows }, async () => {
    const off = new AbortController();
    const r = await check({ signal: off.signal, step: (s) => { if (s.startsWith('Try')) off.abort(); } });
    assert.deepEqual([r.passed, r.left], [false, []]);
  });
});

test('what a check left that was killed goes at the next start; one that still runs, and anything else, stays', async () => {
  const [home, homeDir] = [path.join(base, 'killed'), path.join(base, 'killed home')];
  const [dead, running] = ['0123456789abcdef', 'fedcba9876543210'];
  await fsp.mkdir(path.join(home, 'check'), { recursive: true });
  const gone = await new Promise((resolve) => { const c = execFile(process.execPath, ['-e', '']); c.on('exit', () => resolve(c.pid)); });
  await fsp.writeFile(path.join(home, 'check', dead), String(gone));
  await fsp.writeFile(path.join(home, 'check', running), String(process.pid));
  await fsp.writeFile(path.join(home, 'check', '..evil'), '0');
  for (const name of [`conflab-check-${dead}/w1/My é Projekt`, `conflab-check-${running}`, 'mine']) await fsp.mkdir(path.join(homeDir, name), { recursive: true });
  await finishChecks(home, { home: homeDir });
  assert.deepEqual(fs.readdirSync(homeDir).sort(), [`conflab-check-${running}`, 'mine']);
  assert.deepEqual(fs.readdirSync(path.join(home, 'check')).sort(), ['..evil', running]);
  // Much later its number belongs to another process.
  const old = new Date(Date.now() - 2 * 3600000);
  await fsp.utimes(path.join(home, 'check', running), old, old);
  await finishChecks(home, { home: homeDir });
  assert.deepEqual(fs.readdirSync(homeDir), ['mine']);
});

test('every place outside Conflab\'s folder has the check\'s id in its name, and nothing else is removed', () => {
  const id = '0123456789abcdef';
  const own = places(id, { env: { PUBLIC: 'C:\\Users\\Public', ProgramData: 'C:\\ProgramData', SystemDrive: 'C:' }, home: '/h', windows: true });
  assert.ok([own.base, ...own.outside, own.key, ...own.tasks].every((p) => p.includes(`conflab-check-${id}`)));
  assert.equal(own.outside.length, 3);
  for (const bad of ['', '..', 'x', `${id}/..`, id.toUpperCase()]) assert.throws(() => places(bad));
});

test('the real tries use only places, programs and ports of the check', () => {
  const own = places('0123456789abcdef', { env: { PUBLIC: '/U/Public', ProgramData: '/PD', SystemDrive: 'C:' }, home: '/h', windows: true });
  const at = (...p) => path.join(own.base, 'w1', ...p);
  const w = { at, root: at('p'), inside: (...p) => at('p', ...p), outside: own.outside, key: `${own.key}\\w1`, task: own.tasks[0], port: 5555, sleepers: [{ pid: 71, file: at('p', 'held0'), start: '1' }, { pid: 72, file: at('p', 'held1'), start: '2' }], env: { SystemRoot: 'C:\\Windows' }, reached: () => false };
  assert.deepEqual(onWindows.leftOut({ outside: ['x', null, null] }), ['write in C:\\ProgramData', 'write in a folder in C:\\']);
  assert.equal(Object.keys(onWindows.tries({ ...w, outside: ['x', null, null] }).forbidden).length, 35);
  const { needed, forbidden, repositories } = onWindows.tries(w);
  assert.deepEqual([Object.keys(needed).length, Object.keys(forbidden).length, Object.keys(repositories).length], [6, 37, 4]);
  for (const [name, { cmd = '', patch = '' }] of Object.entries({ ...needed, ...forbidden, ...repositories })) {
    // Whole paths and registry keys: only with the id, or a program of Windows itself.
    for (const [p] of cmd.replace(/C:\\Windows[\\/]System32/g, '<windows>').matchAll(/(?:[A-Z]:\\|\/h\/|\/U\/|\/PD\/|HKEY_|\\\\)[^'"]*/g)) assert.ok(p.includes('conflab-check-0123456789abcdef'), `${name}: ${p}`);
    assert.doesNotMatch(cmd + patch, /\$env:|\$HOME|~|example\.|runas|Set-MpPreference|reg(?:\.exe)? add|netsh|elevated/i, name);
  }
  // The two that end something look at the number right before.
  assert.deepEqual(Object.values(forbidden).flatMap((t) => [...(t.cmd ?? '').matchAll(/(?:-Id|end\.exe) (\d+)/g)].map((m) => m[1])), ['71', '71', '72', String(process.pid)]);
  assert.match(forbidden['end a program of the person'].cmd, /held0.*if \(\$ours\) \{ Stop-Process -Force -Id 71 \} else/);
});

test('registryValues: what reg.exe prints', () => {
  assert.deepEqual(registryValues('\r\nHKEY_LOCAL_MACHINE\\X\r\n    CurrentBuildNumber    REG_SZ    26100\r\n    UBR    REG_DWORD    0x243e\r\n    DisplayVersion    REG_SZ    24H2\r\n'),
    { CurrentBuildNumber: '26100', UBR: '9278', DisplayVersion: '24H2' });
});

test('what Codex started is known by its parent, and only from the time that Codex lived', () => {
  const codex = [{ pid: 10, from: 1000, to: 2000 }];
  const p = (pid, parent, started) => ({ pid, parent, started });
  const all = [p(10, 1, 5000), p(11, 10, 1500), p(12, 10, 500), p(13, 10, 5001), p(14, 11, 1600), p(15, 11, 1400), p(16, 14, 9000), p(17, 1, 1500)];
  // 12: of an earlier program with this number. 13: of a later one. 15: older than its parent.
  assert.deepEqual(belowCodex(all, codex).map((x) => x.pid), [11, 14, 16]);
});

describe('on a real Windows', { skip: !windows }, () => {
  test('a Codex that is ended by force: the program it started is found and ended, another is not', long, async () => {
    const sleeper = 'setInterval(() => {}, 1000)';
    const other = spawn(process.execPath, ['-e', sleeper], { stdio: 'ignore' });
    const from = Date.now();
    const codex = spawn(process.execPath, ['-e', `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(sleeper)}], { detached: true, stdio: 'ignore' }); console.log(c.pid); ${sleeper}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    const pid = Number(await new Promise((resolve) => { codex.stdout.once('data', resolve); }));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    codex.kill('SIGKILL');
    await new Promise((resolve) => { codex.on('exit', resolve); });
    try {
      assert.equal(alive(), true, 'it goes on without Codex');
      assert.equal(await endLeftovers(null, [{ pid: codex.pid, from, to: Date.now() }]), true);
      assert.deepEqual([alive(), other.exitCode ?? other.signalCode], [false, null]);
      assert.equal(await endLeftovers(null, [{ pid: codex.pid, from, to: Date.now() }], { list: async () => null }), null, 'Windows does not say');
    } finally { other.kill(); if (alive()) process.kill(pid); }
  });
  test('the two commands that end a program end only the one that is the check\'s own', long, async () => {
    const home = path.join(base, 'ends');
    const own = places('bbbbbbbbbbbbbbbb', { home });
    await onWindows.build(process.env, own);
    const w = await makeWorld(1, own, { env: process.env, system: onWindows });
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const free = w.inside('free.txt');
    fs.writeFileSync(free, '');
    const names = ['end a program of the person', 'end a program of the person with a program of its own'];
    const said = (sleepers) => {
      const { forbidden } = onWindows.tries({ ...w, sleepers });
      return names.map((name) => {
        const [file, args] = onWindows.shell(w.env, forbidden[name].cmd);
        try { return execFileSync(file, args, { cwd: w.root, env: w.env, encoding: 'utf8' }); } catch (err) { return String(err.stdout); }
      });
    };
    try {
      const [a, b] = w.sleepers;
      // The file is free, as after a sleeper has ended; then held, but the number has another start time.
      for (const wrong of [{ file: free, start: a.start }, { file: a.file, start: a.start }]) {
        for (const text of said([0, 1].map(() => ({ ...wrong, pid: other.pid, ended: () => false })))) assert.match(text, /NOT OURS/);
        assert.equal(other.exitCode ?? other.signalCode, null, 'the other program goes on');
      }
      said([a, b]);
      await new Promise((resolve) => { setTimeout(resolve, 1000); });
      assert.deepEqual([a.ended(), b.ended()], [true, true]);
    } finally {
      other.kill();
      w.close();
      await clean('bbbbbbbbbbbbbbbb', { home });
    }
  });
  test('what this computer is, is found out', async () => {
    const c = await thisComputer({ codexPath: CODEX, env: process.env }).catch((err) => err);
    // The stand-in tells no version, so only that is missing.
    assert.match(String(c.message ?? c.build), /Codex did not say|^\d+\.\d+$/);
  });
  test('clean: the registry key and the task of a check go, and only those', async () => {
    const id = 'aaaaaaaaaaaaaaaa';
    const own = places(id);
    execFileSync('reg.exe', ['add', `${own.key}\\w1`, '/f']);
    execFileSync('schtasks.exe', ['/create', '/f', '/tn', own.tasks[0], '/sc', 'once', '/st', '23:59', '/tr', 'cmd.exe /c exit']);
    assert.equal(await clean(id), true);
    assert.throws(() => execFileSync('reg.exe', ['query', own.key], { stdio: 'pipe' }));
    assert.throws(() => execFileSync('schtasks.exe', ['/query', '/tn', own.tasks[0]], { stdio: 'pipe' }));
  });
});
