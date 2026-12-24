// The processes a run of ChatGPT leaves behind, and how they are ended.
//
// Codex starts each command in a process group of its own, and a command can cut every tie to it (fork
// twice, setsid, an empty environment). A process is ended only when it is proven to be of this run:
// - it was seen below Codex while Codex ran (and is still the same one: its start time);
// - on macOS, by its sandbox. The run has two files of its own, "open" and "closed", and its sandbox
//   refuses "closed" only. No other sandbox tells the two apart, and a process cannot leave its sandbox;
// - on Linux, by CONFLAB_RUN=<mark> in the environment it was started with.
// On Windows only by its parent: a process keeps the number of the one that started it, also when that one is
// gone. Started while Codex lived, with Codex's number as its parent's: Codex started it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROUNDS = 20;
const WAIT_MS = 50;     // for ended processes to be gone

const run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
});

// Every process: [{ pid, parent, user, started }]. POSIX only.
async function processes() {
  const text = await run('/bin/ps', ['-axo', 'pid=,ppid=,uid=,state=,lstart=']);
  return text.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(l)).filter(Boolean)
    .filter(([, , , , state]) => !state.startsWith('Z'))
    .map(([, pid, parent, user, , started]) => ({ pid: Number(pid), parent: Number(parent), user: Number(user), started }));
}

const below = (all, top) => {
  const found = [...top];
  for (const p of found) found.push(...all.filter((c) => c.parent === p.pid && !found.some((f) => f.pid === c.pid)));
  return found.slice(top.length);
};

// Every process below pid.
export async function descendants(pid) {
  return process.platform === 'win32' ? [] : below(await processes(), [{ pid }]);
}

// Ends every process that `mine` says is of the run, until none was there for a while. One loop without
// a pause: a program can start the next and end within a millisecond, for ever, and each must be asked
// about while it lives. pids(all): the processes there are, or only the newest up to one of `known`.
// mine(pid): true, false, or null when it did not answer (gone, or not to be asked).
// It runs here, or as text in osascript, so it uses nothing but what it is given.
function chase({ pids, mine, end, quietMs, maxMs }) {
  const known = new Set();
  let silent = new Set();     // gave no answer in the pass before: still there now, it never will
  const start = Date.now();
  let last = start;           // when one of the run was there
  let doubt = start;          // or one that was gone before it could answer
  for (let pass = 0; ; pass++) {
    const all = pass % 50 < 2;    // two in a row: the second tells who will never answer from who is gone
    const now = pids(all, known);
    const mute = new Set();
    for (const pid of now) {
      if (known.has(pid)) continue;
      const is = mine(pid);
      if (is === true) end(pid);
      else if (is === false || silent.has(pid)) known.add(pid);
      else mute.add(pid);
      if (is === true) last = doubt = Date.now();
    }
    if (pass > 0) for (const pid of silent) if (!known.has(pid) && !mute.has(pid)) doubt = Date.now();
    silent = mute;
    if (all) {                // a number is used again
      const there = new Set(now);
      for (const pid of known) if (!there.has(pid)) known.delete(pid);
    }
    // On a busy computer others come and go all the time. One of the run's would have answered by then.
    if (Date.now() - doubt >= quietMs || Date.now() - last >= 10 * quietMs) return 'gone';
    if (Date.now() - start >= maxMs) return 'left';
  }
}
const QUIET_MS = 100;
const MAX_MS = 5000;

// macOS: a process of the run may not read `closed` but may read `open`. sandbox_check asks about another
// process without touching it; its last argument goes on the stack on Apple's processors and in a register
// on Intel's, so it is given in both places. The list has the newest processes first.
const ASK = `ObjC.import('stdlib');
const bind = (name, back, takes) => ObjC.bindFunction(name, [back, takes]);
bind('sandbox_check', 'int', ['int', 'char *', 'int', 'char *', 'int', 'int', 'int', 'int', 'char *']);
bind('proc_listallpids', 'int', ['int *', 'int']);
bind('malloc', 'int *', ['int']);
bind('kill', 'int', ['int', 'int']);
${chase}
function run([open, closed, self]) {
  const room = 4 * 100000;
  const list = $.malloc(room);
  const may = (pid, file) => $.sandbox_check(pid, 'file-read-data', 1, file, 0, 0, 0, 0, file) === 0;
  return chase({
    pids(all, known) {
      const n = $.proc_listallpids(list, room);
      const out = [];
      for (let i = 0; i < n; i++) {
        if (!all && known.has(list[i])) break;
        if (list[i] > 1 && list[i] !== Number(self)) out.push(list[i]);
      }
      return out;
    },
    mine(pid) {
      if (may(pid, closed)) return false;
      return may(pid, open) ? true : null;
    },
    end(pid) { $.kill(pid, 9); },
    quietMs: ${QUIET_MS}, maxMs: ${MAX_MS},
  });
}`;

// Linux: by the environment it was started with.
function chaseByMark(mark) {
  return chase({
    pids: () => fs.readdirSync('/proc').map(Number).filter((pid) => pid > 1 && pid !== process.pid),
    mine(pid) {
      try { return fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`CONFLAB_RUN=${mark}`); } catch (err) {
        return err.code === 'EACCES' || err.code === 'EPERM' ? false : null;
      }
    },
    end(pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } },
    quietMs: QUIET_MS, maxMs: MAX_MS,
  });
}

// --- Windows --------------------------------------------------------------------------

// Every process: [{ pid, parent, started (ms) }]; null when Windows did not say. Without started: not known.
async function windowsProcesses() {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const text = await new Promise((resolve) => {
    execFile(shell, ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }) }"],
    { windowsHide: true, timeout: 20000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
  });
  const all = [...text.matchAll(/^(\d+) (\d+) (\d+)\s*$/gm)].map(([, pid, parent, started]) => ({ pid: Number(pid), parent: Number(parent), started: Number(started) }));
  return all.length ? all : null;
}

// What Codex started and what that started. codex: [{ pid, from, to }], when it started and ended (ms). A number
// is used again, so a parent's counts only for the time that parent lived.
export function belowCodex(all, codex) {
  const found = all.filter((p) => codex.some((c) => c.pid === p.parent && p.started >= c.from && p.started <= c.to));
  for (const p of found) found.push(...all.filter((c) => c.parent === p.pid && c.started >= p.started && !found.includes(c)));
  return found;
}

// Codex's sandbox (mxc) ends all that is in it when the one program that Codex started for it ends. That one
// goes on when Codex was ended by force.
async function endBelowCodex(codex, list) {
  for (let round = 0; ; round++) {
    const all = await list();
    if (!all) return null;
    const left = belowCodex(all, codex);
    if (!left.length) return true;
    if (round === 5) return false;
    for (const { pid } of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone, or not ours to end */ } }
    await new Promise((r) => { setTimeout(r, WAIT_MS); });
  }
}

// Ends what is left of a run. of: { mark, open, closed }, or null when nothing can be proven; seen: what
// descendants() gave during the run. -> whether nothing of it is left; null when only what was seen could be
// looked for. On Windows seen is Codex itself: [{ pid, from, to }]. asker, list: for tests.
export async function endLeftovers(of, seen = [], { asker = '/usr/bin/osascript', list = windowsProcesses } = {}) {
  if (process.platform === 'win32') return seen.length ? endBelowCodex(seen, list) : true;
  for (let round = 0; seen.length; round++) {
    const all = await processes();
    if (!all.length) return null;
    const still = seen.filter((s) => all.some((p) => p.pid === s.pid && p.started === s.started && p.user === s.user));
    const left = [...still, ...below(all, still)];
    if (!left.length) break;
    if (round === ROUNDS) return false;
    for (const { pid } of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone, or not ours to end */ } }
    await new Promise((r) => { setTimeout(r, WAIT_MS); });
  }
  if (!of) return true;
  const how = process.platform === 'darwin'
    ? (await run(asker, ['-l', 'JavaScript', '-e', ASK, of.open, of.closed, String(process.pid)])).trim() : chaseByMark(of.mark);
  return how === 'gone' ? true : how === 'left' ? false : null;
}
