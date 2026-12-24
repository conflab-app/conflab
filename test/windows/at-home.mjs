// The suite on somebody's own computer (started by home.mjs). Not like on a rented one (check.mjs):
// - The tests get a made-up home and few variables, so they do not see the person's settings, sign-ins, keys
//   or programs: on PATH are Windows and Git only, no Claude, no Codex.
// - All they write is in one folder under TEMP, which is removed at the end, also after Ctrl+C.
// - What is still running then is ended by its number: only what this started.
// - LEFT_OUT are not run at all.
// Kept in the clone, both ignored by Git: windows-check/home.json (what is done) and conflab-result.txt.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GIT_NEEDED } from '../../src/check.mjs';
import { parseGitVersion } from '../../src/git.mjs';
import { inOrder, minutesOf, partNames, PART_MINUTES, runPart } from './parts.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
const MINUTE = 60000;
export const LEFT_OUT = {
  'windows-check': 'makes a registry key, a scheduled task and small programs, which a virus scanner may report',
  'git-start': 'asks the sign-in helper of Git',
};

// --- may it run here ---------------------------------------------------------------------

// -> why not and what to do, or null. status: what `git status --porcelain` says, null when it failed.
export function refusal({ platform, anywhere = false, gitVersion, status, clone, env = {} }) {
  if (platform !== 'win32' && !anywhere) return 'This is for Windows. On other computers: npm test';
  const git = parseGitVersion(gitVersion);
  const needed = GIT_NEEDED.join('.');
  if (!git) return 'Git was not found. Get it from https://git-scm.com/downloads, open a new terminal and start this again.';
  if (git[0] < GIT_NEEDED[0] || (git[0] === GIT_NEEDED[0] && git[1] < GIT_NEEDED[1])) return `Git ${git.join('.')} is too old: ${needed} or newer is needed. Get it from https://git-scm.com/downloads and start this again.`;
  const flat = (p) => `${p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()}/`;
  const drives = Object.entries(env).filter(([k, v]) => /^OneDrive/i.test(k) && v).map(([, v]) => flat(v));
  if (/\/onedrive( - [^/]+)?\//.test(flat(clone)) || drives.some((d) => flat(clone).startsWith(d))) {
    return 'This clone is in OneDrive, which would copy files while they are tested. Clone it to a folder outside, such as C:\\dev, and start this there.';
  }
  if (status === null) return 'This folder is not a Git clone, or Git may not read it ("git status" says why). Clone the project with git clone and start this there.';
  if (status.trim()) return `There are changes in this clone, so the result would not be about the commit:\n${status.trimEnd().split('\n').slice(0, 10).join('\n')}\nCommit them or put them away (git stash -u), or take a fresh clone, and start this again.`;
  return null;
}

// --- what the tests are given --------------------------------------------------------------

const KEPT = ['SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'PROGRAMDATA', 'ALLUSERSPROFILE', 'PUBLIC', 'TZ', 'LANG'];
const keep = (k) => KEPT.includes(k.toUpperCase()) || /^PROCESSOR_/i.test(k);

// base: the one folder. gitFolders: where git.exe is. Nothing else of `env` is handed on.
export function testEnv(base, { env = process.env, platform = process.platform, gitFolders = [] } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const [home, temp] = [p.join(base, 'home'), p.join(base, 't')];
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => keep(k)));
  Object.assign(out, {
    HOME: home, TMPDIR: temp, TEMP: temp, TMP: temp,
    // Not Git's settings for all of this computer: they name the sign-in helper.
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
  });
  // The tests with the person's own Codex and Claude are for a Mac.
  if (platform !== 'win32') return { ...out, PATH: env.PATH, CONFLAB_TEST_CODEX: '0', CONFLAB_TEST_CLAUDE: '0' };
  const windows = Object.entries(env).find(([k]) => k.toUpperCase() === 'SYSTEMROOT')?.[1] ?? 'C:\\Windows';
  const system = p.join(windows, 'System32');
  return {
    ...out, USERPROFILE: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2),
    APPDATA: p.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: p.join(home, 'AppData', 'Local'),
    Path: [...gitFolders, system, windows, p.join(system, 'Wbem'), p.join(system, 'WindowsPowerShell', 'v1.0')].join(';'),
  };
}

// Git for Windows has its git.exe in cmd, as on most people's PATH; the hooks find their sh by themselves.
function gitFoldersHere() {
  const programs = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();   // …/mingw64/libexec/git-core
  const top = path.resolve(programs, '..', '..', '..');
  const found = ['cmd', 'bin'].map((d) => path.join(top, d)).find((d) => fs.existsSync(path.join(d, 'git.exe')));
  return [found ?? path.dirname(execFileSync('where.exe', ['git.exe'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0])];
}

// --- nothing of the person in the result -----------------------------------------------------

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const LETTER = '[\\p{L}\\p{N}]';
// Words that say nothing of anybody, and are all over the tests.
const PLAIN = new Set(['admin', 'administrator', 'user', 'users', 'test', 'tests', 'tester', 'home', 'node', 'git', 'dev', 'code', 'windows', 'desktop', 'conflab', 'the', 'and', 'von', 'van']);
// Every way a name is written: as it is, with its accents apart or left out, in an address, and Windows' short one (TOBIAS~1,
// or TO1F3A~1 where there are many alike).
function written(name) {
  const short = name.replace(/[\s.]/g, '').replace(/[+,;=[\]]/g, '_');
  const bare = name.normalize('NFD').replace(/\p{M}/gu, '');
  const ways = new Set([name, name.normalize('NFC'), name.normalize('NFD'), bare, encodeURIComponent(name), encodeURI(name)].map(escape));
  return [...ways, `${escape(short.slice(0, 6))}~\\d+`, `${escape(short.slice(0, 2))}[0-9a-f]{4}~\\d+`];
}
const wordRe = (name) => {
  const [any, apart] = [written(name).join('|'), `(?<!${LETTER})(?:${written(name).join('|')})(?!${LETTER})`];
  return new RegExp([...name].length < 5 ? apart : any, 'giu');
};
// A folder however it is written: slashes of both kinds, doubled in JSON, /c/ for C:, short names.
function folderRe(dir) {
  const [first, ...rest] = dir.split(/[\\/]+/);
  const drive = /^([a-z]):$/i.exec(first)?.[1];
  const start = drive ? `(?:${drive}(?::|%3A)|[\\\\/]+(?:cygdrive[\\\\/]+|mnt[\\\\/]+)?${drive}(?=[\\\\/]))` : escape(first);
  return new RegExp(`${start}${rest.filter(Boolean).map((c) => `[\\\\/]+(?:${written(c).join('|')})`).join('')}(?!${LETTER})`, 'giu');
}

// folders: [[folder, what to say], …]; names: of the person, the computer and in Git's settings; emails.
export function cleaner({ folders, names, emails }) {
  const steps = folders.filter(([dir]) => dir && !/^([a-z]:)?[\\/]*$/i.test(dir)).sort(([a], [b]) => b.length - a.length).map(([dir, to]) => [folderRe(dir), to]);
  for (const e of emails.filter(Boolean)) steps.push([new RegExp(escape(e), 'giu'), '<email>']);
  const words = new Set();
  for (const n of [...names, ...emails.map((e) => e.split('@')[0])]) {
    if (!n) continue;
    words.add(n);
    for (const w of n.split(/[\s.,_@-]+/)) if ([...w].length > 2) words.add(w);
  }
  for (const w of [...words].sort((a, b) => b.length - a.length)) if (!PLAIN.has(w.toLowerCase())) steps.push([wordRe(w), '<name>']);
  // Any other home folder, whoever's.
  steps.push([/([\\/]+Users[\\/]+)[^\\/\s"'`<>|:*?]+/giu, '$1<name>'], [/(?<![\w>])([\\/]home[\\/])[^\\/\s"'`<>|:*?]+/giu, '$1<name>']);
  return (text) => steps.reduce((t, [re, to]) => t.replace(re, to), text);
}

function whoIsHere(base) {
  const { env } = process;
  const ask = (key) => { try { return execFileSync('git', ['config', '--get-all', key], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).split(/\r?\n/).filter(Boolean); } catch { return []; } };
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  let user = '';
  try { user = os.userInfo().username; } catch { /* none */ }
  const homes = [os.homedir(), env.USERPROFILE, env.HOME].filter(Boolean);
  const host = os.hostname();
  return {
    folders: [[base, '<temp>'], [os.tmpdir(), '<temp>'], [ROOT, '<clone>'], ...homes.map((h) => [h, '<home>'])].flatMap(([d, to]) => [[d, to], [real(d), to]]),
    names: [user, env.USERNAME, env.USER, ...homes.map((h) => path.basename(h)), host, host.split('.')[0], env.COMPUTERNAME, env.USERDOMAIN, env.USERDNSDOMAIN, ...ask('user.name'), ...ask('github.user')],
    emails: ask('user.email'),
  };
}

// --- what this started, and only that ---------------------------------------------------------

const SHELL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
// No double quotes in it: they are lost on the way to PowerShell in some versions.
const LIST = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,CommandLine | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, "
  + '$(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }), [int]([string]$_.CommandLine).Contains($env:CONFLAB_MARK) }';
// Every program: [{ pid, parent, started (ms), marked }]. marked: `mark`, the name of our folder, is in its command line.
function programs(mark) {
  return new Promise((resolve) => {
    const windows = process.platform === 'win32';
    const child = execFile(windows ? SHELL : '/bin/ps', windows ? ['-NoProfile', '-NonInteractive', '-Command', LIST] : ['-axo', 'pid=,ppid=,lstart=,command='],
      { env: { ...process.env, LC_ALL: 'C', CONFLAB_MARK: mark }, windowsHide: true, timeout: 30000, maxBuffer: 1 << 26 }, (err, said) => {
        const all = String(said).split(/\r?\n/).flatMap((l) => {
          const m = windows ? /^(\d+) (\d+) (\d+) ([01])$/.exec(l) : /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s(.*)$/.exec(l);
          return m ? [{ pid: Number(m[1]), parent: Number(m[2]), started: windows ? Number(m[3]) : Date.parse(m[3]), marked: windows ? m[4] === '1' : m[4].includes(mark) }] : [];
        });
        resolve(all.filter((p) => p.pid !== child.pid));
      });
  });
}

// Of `all`: what is below one of `tops` ([{ pid, from, to, too }]; a number is used again, so it counts only from
// when to when that one lived; too: that one as well), and what has lost its parent but has our folder in its command line.
export function ours(all, tops) {
  const there = new Set(all.map((p) => p.pid));
  const first = Math.min(...tops.map((t) => t.from));
  const found = all.filter((p) => tops.some((t) => (t.pid === p.parent || (t.pid === p.pid && t.too)) && p.started >= t.from && p.started <= t.to)
    || (p.marked && p.started >= first && (!there.has(p.parent) || p.parent === 1)));
  for (const p of found) found.push(...all.filter((c) => c.parent === p.pid && c.started >= p.started && !found.includes(c)));
  return found.filter((p) => p.pid !== process.pid);
}

const children = new Set();   // the test files that run now

// Ends all below `top` ({ pid, from, too }). -> whether all is gone.
async function endAll(top, mark) {
  const tops = [{ ...top, to: Infinity }];
  for (let round = 0; round < 10; round++) {
    const all = await programs(mark);
    // Windows did not say (a company can forbid it): what is still below the test files is ended by Windows.
    if (!all.length) {
      for (const c of children) if (process.platform === 'win32' && (top.pid === process.pid || top.pid === c.pid)) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      return true;
    }
    const left = ours(all, tops);
    if (!left.length) return true;
    for (const { pid, started } of left) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      tops.push({ pid, from: started, to: Date.now() + 1000 });   // what it started a moment before
    }
    await new Promise((r) => { setTimeout(r, 200); });
  }
  return false;
}

// Something in it can be in use for some seconds more: a virus scanner, a hook that sleeps.
async function remove(dir) {
  for (let i = 0; i < 40; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* again */ }
    if (!fs.existsSync(dir)) return true;
    await new Promise((r) => { setTimeout(r, 500); });
  }
  return false;
}

// --- the run ------------------------------------------------------------------------------------

// Minutes left: what the files took on the rented Windows, by how fast this computer has been so far.
export function minutesLeft({ done, going, waiting, atOnce, now = Date.now() }) {
  const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);
  const expected = sum(done, (d) => minutesOf(d.name)) + sum(going, (g) => Math.min(minutesOf(g.name), (now - g.from) / MINUTE));
  const took = sum(done, (d) => Number(d.minutes)) + sum(going, (g) => (now - g.from) / MINUTE);
  const pace = (took + 5) / (expected + 5);   // little is known at first
  const rest = [...waiting.map((n) => minutesOf(n) * pace), ...going.map((g) => Math.max(0.2, minutesOf(g.name) * pace - (now - g.from) / MINUTE))];
  return Math.max(sum(rest, (m) => m) / atOnce, ...rest, 0);
}
const about = (minutes) => (minutes < 1.5 ? 'about a minute' : `about ${Math.round(minutes)} minutes`);

export function report({ here, names, said, tookMinutes }) {
  const [good, bad] = [names.filter((n) => said[n].ok), names.filter((n) => !said[n].ok)];
  const sum = names.map((n) => (/(\d+) passed, (\d+) FAILED, (\d+) SKIPPED/.exec(said[n].counts) ?? []).slice(1).map(Number)).reduce((a, b) => a.map((x, i) => x + (b[i] ?? 0)), [0, 0, 0]);
  return [...here, '',
    `${names.length} files: ${good.length} passed, ${bad.length} FAILED. ${sum[0]} tests passed, ${sum[1]} failed, ${sum[2]} not run here. This start took ${Math.round(tookMinutes)} min.`,
    `Left out on purpose: ${Object.entries(LEFT_OUT).map(([n, why]) => `${n} (${why})`).join('; ')}.`, '',
    ...[...bad, ...good].map((n) => `${said[n].ok ? 'ok     ' : 'FAILED '} ${n}: ${said[n].counts}, ${said[n].minutes} min`),
    ...bad.flatMap((n) => ['', '='.repeat(80), said[n].text]), ''].join('\n');
}

const plain = (args, cwd = ROOT) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
const tryGit = (args) => { try { return plain(args); } catch { return null; } };

export async function main(args) {
  const has = (flag) => args.includes(flag);
  const only = args.filter((a) => !a.startsWith('--')).map((a) => path.basename(a).replace(/\.test\.mjs$/, ''));
  const no = (text) => { console.error(text); process.exitCode = 2; };
  const strange = args.find((a) => a.startsWith('--') && !['--again', '--anywhere'].includes(a) && !/^--at-once=[1-9]\d*$/.test(a));
  if (strange) return no(`There is no ${strange}. There are: --again (everything anew) and names of test files.`);
  const why = refusal({ platform: process.platform, anywhere: has('--anywhere'), gitVersion: tryGit(['--version']), status: tryGit(['status', '--porcelain']), clone: ROOT, env: process.env });
  if (why) return no(why);
  const all = partNames(ROOT).filter((n) => !LEFT_OUT[n]);
  const wrong = only.find((n) => !all.includes(n));
  if (wrong) return no(LEFT_OUT[wrong] ? `${wrong} is left out here: it ${LEFT_OUT[wrong]}.` : `There is no test file ${wrong}.`);
  const names = inOrder(only.length ? new Set(only) : all);

  const commit = plain(['rev-parse', 'HEAD']).trim();
  const own = path.join(ROOT, 'windows-check');
  const notes = path.join(own, 'home.json');
  let state = {};
  try { state = JSON.parse(fs.readFileSync(notes, 'utf8')); } catch { /* the first time */ }
  if (state.pid && alive(state.pid)) return no(`It seems to be running already (program ${state.pid}). If it is not, delete the folder windows-check here and start this again.`);
  if (state.temp) {   // its window was closed, or the computer went off
    await endAll({ pid: -1, from: 0 }, path.basename(state.temp));
    await remove(state.temp);
  }
  const said = state.commit === commit && !has('--again') ? Object.fromEntries(Object.entries(state.said ?? {}).filter(([n, s]) => s.ok && all.includes(n))) : {};
  const before = names.filter((n) => said[n]).length;

  // Below normal, and so is all that this starts.
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* as it is */ }
  const atOnce = Number(args.find((a) => a.startsWith('--at-once='))?.slice(10) ?? Math.min(6, Math.max(2, Math.floor(os.availableParallelism() / 2))));
  // By its long name: tests compare paths, and TEMP can be a short one (TOBIAS~1).
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'conflab-'));
  const mark = path.basename(base);
  const save = (more) => {
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(`${notes}.new`, JSON.stringify({ commit, said, ...more }));
    fs.renameSync(`${notes}.new`, notes);
  };
  const running = { pid: process.pid, temp: base };
  save(running);

  const me = { pid: process.pid, from: Date.now() - process.uptime() * 1000 - 2000 };
  let stopping = false;
  const clear = async () => {
    const ended = await endAll(me, mark);
    const gone = await remove(base);
    save(gone ? {} : { temp: base });
    if (!ended) console.log('Something it started does not end. It is gone after the next start of the computer.');
    if (!gone) console.log(`This folder is still in use, and is removed the next time you start this: ${base}`);
  };
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\nStopping, and clearing away. A moment…');
    await clear();
    console.log('Stopped. The same command goes on from here.');
    process.exit(130);
  };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) try { process.on(s, stop); } catch { /* not on this system */ }

  const began = Date.now();
  const done = [];
  const going = new Map();
  const waiting = names.filter((n) => !said[n]);
  const left = () => about(minutesLeft({ done, going: [...going.values()], waiting, atOnce }));
  try {
    const folder = path.join(base, 'out');
    const env = testEnv(base, { gitFolders: process.platform === 'win32' ? gitFoldersHere() : [] });
    for (const d of [folder, env.HOME, env.TEMP, env.APPDATA, env.LOCALAPPDATA]) if (d) fs.mkdirSync(d, { recursive: true });
    if (before) console.log(`${before} of ${names.length} files passed before on this commit and are not run again (--again runs all).`);
    if (waiting.length) console.log(`${waiting.length} test file${waiting.length > 1 ? 's' : ''}, ${Math.min(atOnce, waiting.length)} at a time, ${left()}. You can go on working. Ctrl+C stops it, and the same command goes on from there.`);
    await Promise.all(Array.from({ length: atOnce }, async () => {
      while (waiting.length && !stopping) {
        const name = waiting.shift();
        let child;
        going.set(name, { name, from: Date.now() });
        const s = await runPart(name, { root: ROOT, folder, env, limit: PART_MINUTES * MINUTE, began: (c) => { child = c; children.add(c); }, end: () => endAll({ pid: child.pid, too: true, from: going.get(name).from - 2000 }, `${mark}-none`) });
        going.delete(name);
        children.delete(child);
        if (stopping) return;
        if (!s.ok && /NEVER BEGAN|CUT SHORT/.test(s.text)) s.text += `\nThe end of what it printed:\n${lastLines(folder, name)}`;
        said[name] = s;
        done.push({ name, minutes: s.minutes });
        save(running);
        const over = names.filter((n) => said[n]);
        console.log(`${over.length} of ${names.length}, ${over.filter((n) => !said[n].ok).length} failed${over.length < names.length ? `, ${left()} left` : ''}   ${name}${s.ok ? '' : ' FAILED'}`);
      }
    }));
    if (stopping) return await new Promise(() => {});   // stop() ends the program
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const here = [
      `Conflab ${version}, its tests on somebody's own computer, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, `Commit ${commit}`,
      `${os.version()}, ${os.release()}, ${os.arch()}`, `${os.availableParallelism()} processors (${os.cpus()[0]?.model.trim() ?? 'unknown'}), ${Math.round(os.totalmem() / 2 ** 30)} GB, ${atOnce} files at a time`,
      `Node ${process.version}, ${tryGit(['--version'])?.trim()}`];
    const file = path.join(ROOT, 'conflab-result.txt');
    fs.writeFileSync(file, cleaner(whoIsHere(base))(report({ here, names, said, tookMinutes: (Date.now() - began) / MINUTE })));
    const bad = names.filter((n) => !said[n].ok).length;
    stopping = true;   // from here on Ctrl+C would only be in the way
    await clear();
    console.log(`\nDone: ${bad ? `${bad} of ${names.length} files failed` : `all ${names.length} files passed`}. The result, one file:\n${file}\nIt is safe to send: your name, this computer's name, your folders and your email address are taken out.`);
    process.exit(bad ? 1 : 0);
  } catch (err) {
    if (!stopping) { stopping = true; await clear(); }
    throw err;
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}
function lastLines(folder, name) {
  try { return fs.readFileSync(path.join(folder, `${name === 'desktop' ? 'desktop tests' : `${name}.test.mjs`}.log`), 'utf8').trimEnd().split(/\r?\n/).slice(-30).join('\n'); } catch { return '(nothing)'; }
}
