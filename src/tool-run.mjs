// What the two tools Conflab can run (Claude Code and Codex) have in common: finding a program,
// starting and ending it with everything it started, and cleaning the text a run shares.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LIMITS, WHY_NOT, summaryIn, takeDecisions } from './decisions.mjs';
import { cleanOutput } from './trail.mjs';

// 'none' (no such file), 'file' (a file that cannot be run) or 'exe'.
export function defaultProbe(platform) {
  return async (p) => {
    try { if (!(await fsp.stat(p)).isFile()) return 'none'; } catch { return 'none'; }
    if (platform === 'win32') return 'exe';
    try { await fsp.access(p, fs.constants.X_OK); return 'exe'; } catch { return 'file'; }
  };
}

// Windows environment names are case-insensitive, but a copied env object is not.
export function envValue(env, name, platform) {
  if (env[name] !== undefined || platform !== 'win32') return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

// clean: applied to the text and the summary once the SUMMARY line is found (cleaning first
// could blank that line inside a key block), and before the summary is cut (a cut key would
// no longer look like one).
export function parseSummary(text, clean = (s) => s) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const said = summaryIn(lines[i]);
    if (said !== null) {
      lines.splice(i, 1);
      return { text: clean(lines.join('\n')).trim(), summary: clean(said.trim()).trim().slice(0, 200) };
    }
  }
  text = clean(text);
  const first = text.trim().match(/^[^.!?\n]*[.!?]?/)[0];
  return { text, summary: first.trim().slice(0, 140) };
}

// Whether the AI wrote a SUMMARY line: without one, the summary is its first sentence.
export const hasSummary = (text) => text.split('\n').some((l) => summaryIn(l) !== null);

const tooLong = (e) => [[e.text, LIMITS.text], [e.reason ?? '', LIMITS.reason]].some(([s, max]) => Array.from(s).length > max);

// A finished answer, and what it and the notes before it have for the Decisions list. decisions: the entries,
// cleaned but not cut (cleanChange cuts), only when there are some; same: cleaning changed nothing, so each is
// what the AI itself wrote. Their lines are not in the text, but for one that is cut on the list.
// whole: the text with all of them, for a list that takes no more. left: what is no entry (takeDecisions).
export function readAnswer(answer, notes, clean) {
  const { entries, left } = takeDecisions(answer);
  const { text: whole, summary } = parseSummary(answer, clean);
  const on = new Set(entries.map((e) => e.text));
  const others = new Map([...writtenIn(notes, WHY_NOT.notLast), ...left].filter((e) => !on.has(e.text)).map((e) => [e.text, { ...e, text: clean(e.text) }]));
  const more = { summary, left: [...others.values()] };
  if (!entries.length) return { text: whole, ...more };
  const gone = new Set();
  const decisions = entries.map(({ line, ...e }) => {
    const text = clean(e.text);
    const reason = e.reason && clean(e.reason);
    if (!tooLong({ text, reason })) gone.add(line);
    return { ...e, text, reason, same: text === e.text && reason === e.reason };
  });
  return { ...more, text: parseSummary(answer.split('\n').filter((_, i) => !gone.has(i)).join('\n'), clean).text, whole, decisions };
}

// The same of an answer that failed or was stopped, of which nothing gets on the list. parts: all it said.
export function readFailed(parts, clean) {
  const left = new Map(writtenIn(parts, WHY_NOT.failed).map((e) => [e.text, { text: clean(e.text), why: WHY_NOT.failed }]));
  return { ...parseSummary(parts.join('\n\n').trim(), clean), left: [...left.values()] };
}

// Every line for the list in some texts; why: why an entry that is right in itself is none there.
const writtenIn = (texts, why) => texts.flatMap((t) => {
  const { entries, left } = takeDecisions(t);
  return [...entries.map((e) => ({ text: e.text, why })), ...left];
});

// A note without the SUMMARY line that ends it, which only the reply's summary needs. A
// SUMMARY line further up is part of what Claude wrote, and stays.
export function withoutSummaryLine(text) {
  const lines = text.trimEnd().split('\n');
  return summaryIn(lines[lines.length - 1]) !== null ? lines.slice(0, -1).join('\n') : text;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A filesystem root ("/", "C:\") is never replaced: that would touch every path.
const usable = (p) => typeof p === 'string' && p.replace(/[\\/]+$/, '').replace(/^[A-Za-z]:$/, '') !== '';

// The spellings of one folder that may turn up in text: as given, with the other slash, and
// for a Windows drive path the Git Bash form (C:\Users\k -> /c/Users/k).
function spellings(p) {
  const trimmed = p.replace(/[\\/]+$/, '');
  const out = [trimmed, trimmed.replaceAll('\\', '/')];
  const drive = trimmed.match(/^([A-Za-z]):[\\/](.*)$/);
  if (drive || trimmed.includes('\\')) out.push(trimmed.replaceAll('/', '\\'));
  if (drive) out.push(`/${drive[1].toLowerCase()}/${drive[2].replaceAll('\\', '/')}`);
  return out;
}

// A match must start where a path can start (not inside a longer name or path such as
// /mnt/h/k for /h/k) and end where the path ends: a separator, a quote, whitespace,
// punctuation, or the end of the text (so /h/k/proj.bak is not /h/k/proj).
const NAME_CHAR = '[\\p{L}\\p{N}_.~-]';
const BEFORE = `(?<!${NAME_CHAR})`;
const AFTER = `(?=[\\\\/\\s'"\`),;:!?\\]}>]|\\.(?!${NAME_CHAR})|$)`;

// root and home may each be one path or several spellings of it (as given, real path).
export function cleanPaths(str, { root, home, platform = process.platform }) {
  const pairs = [];
  for (const [list, to] of [[root, '.'], [home, '~']]) {
    for (const from of [list].flat()) {
      if (!usable(from)) continue;
      const fold = platform === 'win32' || /^[A-Za-z]:/.test(from);
      for (const sp of spellings(from)) pairs.push([sp, to, fold]);
    }
  }
  pairs.sort((a, b) => b[0].length - a[0].length);
  let out = String(str ?? '');
  const seen = new Set();
  for (const [from, to, fold] of pairs) {
    const key = `${fold ? from.toLowerCase() : from}\0${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out = out.replace(new RegExp(BEFORE + escapeRe(from) + AFTER, fold ? 'giu' : 'gu'), () => to);
  }
  return out;
}

// Email addresses and API key fragments never go into a shared error line. An address in
// angle brackets (Name <a@b.com>) reads Name <email>, not Name <<email>>, and the backticks
// that open a code span right before an address are kept.
export function maskSecrets(str) {
  return String(str ?? '')
    .replace(/(<?)(`*)[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.[A-Za-z]{2,}(>?)/g,
      (_, open, ticks, close) => (open && close ? `${ticks}<email>` : `${open}${ticks}<email>${close}`))
    .replace(/sk-ant-[A-Za-z0-9_-]*/g, 'sk-ant-…')
    .replace(/\b(gh[pousr]_|github_pat_|glpat-)[A-Za-z0-9_-]{8,}/g, '$1…');
}

// Relative to the project, with '/' on every system; outside it, the base name only.
// root may be one path or several spellings of it.
export function shortPath(p, root) {
  const roots = [root].flat();
  const abs = path.resolve(roots[0], p);
  for (const r of roots) {
    const rel = path.relative(r, abs);
    if (rel === '') return '.';
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
    return rel.split(path.sep).join('/');
  }
  return path.basename(abs);
}

const LABEL_MAX = 200;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;

export function describeTool(name, input, { root, home }) {
  if (!name) return null;
  input = input ?? {};
  const file = [input.file_path, input.notebook_path].find((f) => typeof f === 'string' && f !== '');
  let label;
  if (['Edit', 'MultiEdit', 'NotebookEdit'].includes(name) && file) label = `Edited ${shortPath(file, root)}`;
  else if (name === 'Write' && file) label = `Wrote ${shortPath(file, root)}`;
  else if (name === 'Read' && file) label = `Read ${shortPath(file, root)}`;
  else if ((name === 'Bash' || name === 'PowerShell') && typeof input.command === 'string' && input.command.trim()) {
    label = `Ran ${input.command.trim().split(/\r?\n/)[0].slice(0, 120)}`;
  } else if ((name === 'Glob' || name === 'Grep') && input.pattern) label = `Searched for ${input.pattern}`;
  else if (name === 'WebSearch' && input.query) label = `Searched the web for ${input.query}`;
  else if (name === 'WebFetch' && typeof input.url === 'string' && /^https?:\/\/[^/?#]/i.test(input.url)) label = `Opened ${input.url.replace(/^https?:\/\/(?:[^/?#@]*@)?/i, '').replace(/[?#].*$/s, '')}`;
  else label = `Used ${name}`;
  return cleanPaths(label, { root, home }).replace(CONTROL, ' ').slice(0, LABEL_MAX);
}

const ERROR_MAX = 500;
export const EXIT_GRACE_MS = 1000;   // after exit, how long to wait for the pipes to close
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// taskkill from the Windows folder itself, never whatever "taskkill" is first on PATH.
export function taskkillPath(env = process.env) {
  const sysRoot = envValue(env, 'SYSTEMROOT', 'win32') || 'C:\\Windows';
  return path.win32.join(sysRoot, 'System32', 'taskkill.exe');
}

// A .mjs or .js stand-in is run with this program's own Node. Inside the desktop app that
// program is Electron, which only behaves as plain Node when ELECTRON_RUN_AS_NODE is set.
export function scriptEnv(env, versions = process.versions) {
  return versions.electron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env;
}

// Starts a program (or a .mjs/.js stand-in with node). On POSIX it gets a process group of its
// own, so that everything it starts can be ended with it.
export function startProgram(file, args, options) {
  const script = /\.(mjs|js)$/i.test(file);
  return spawn(script ? process.execPath : file, script ? [file, ...args] : args, {
    shell: false, windowsHide: true, detached: process.platform !== 'win32', ...options,
    ...(script ? { env: scriptEnv(options.env ?? process.env) } : {}),
  });
}

export const running = (child) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

// Ends the child and everything it started. POSIX: signal the whole process group.
// Windows: taskkill /T /F (a tree kill has no polite form); if that fails, end the child alone.
export function killTree(child, signal, env) {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    if (!running(child)) return;
    const fallback = () => { try { child.kill(); } catch {} };
    try {
      const tk = spawn(taskkillPath(env), ['/pid', String(child.pid), '/T', '/F'], {
        shell: false, windowsHide: true, stdio: 'ignore',
      });
      tk.on('error', fallback);
      tk.on('exit', (code) => { if (code !== 0 && running(child)) fallback(); });
    } catch { fallback(); }
    return;
  }
  try { process.kill(-child.pid, signal); } catch {
    try { if (running(child)) child.kill(signal); } catch {}
  }
}

export function homes(env) {
  const list = [os.homedir(), env.HOME, env.USERPROFILE].filter((h) => typeof h === 'string' && h !== '');
  return withRealPaths(list);
}
export function withRealPaths(list) {
  const out = new Set();
  for (const p of list) {
    out.add(path.resolve(p));
    try { out.add(fs.realpathSync.native(p)); } catch {}
    try { out.add(fs.realpathSync(p)); } catch {}
  }
  return [...out];
}

const PATH_INPUTS = new Set(['file_path', 'notebook_path', 'url']);

export const errorText = (s, clean) => clean(s).trim().slice(0, ERROR_MAX);

// This computer's user name and host name, which a command's output can carry (ls -la, hostname).
export function personalNames() {
  let user = '';
  try { user = os.userInfo().username; } catch { /* no user database entry */ }
  return { user, host: os.hostname() };
}

// What a run uses to clean and label the text it shares. mask: applied to that text first (it
// takes out a secret the run itself knows).
export function createCleaner({ root, env, personal, shared, mask = (s) => s }) {
  const tidy = { root: withRealPaths([root]), home: homes(env) };
  // One cleaner for all the text a run shares: command output, notes, step labels, the reply,
  // its summary, the live text and errors.
  const clean = (s) => cleanOutput(mask(String(s ?? '')), {
    paths: (t) => maskSecrets(cleanPaths(t, tidy)), user: personal?.user, host: personal?.host, shared,
  });
  // A tool's string inputs are cleaned before describeTool shortens them, so a cut cannot
  // leave part of a secret behind; the event's own input is not changed. File paths are left
  // to describeTool, which makes them project-relative or a base name (cleaned first, a file
  // under the home folder would read as ~/… inside the project), and so are addresses: a sign-in in
  // one is cut off whole, before anything else could take it for an email. The finished label is
  // cleaned too, so the trail, actions and denials share the same label.
  const cleanInput = (input) => (input && typeof input === 'object' && !Array.isArray(input)
    ? Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === 'string' && !PATH_INPUTS.has(k) ? clean(v) : v]))
    : input);
  const label = (name, input) => {
    const l = describeTool(name, cleanInput(input), tidy);
    return l == null ? l : clean(l);
  };
  return { clean, label, tidy };
}
