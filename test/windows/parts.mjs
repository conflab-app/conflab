// The whole suite, one test file at a time and as many side by side as there are processors. After each one
// result.txt is written anew, so a computer that ends early leaves all that was done until then (remote.mjs
// brings it back meanwhile). What failed on Windows before comes first, then the longest: a long file started
// last would run alone at the end.
// Several computers can share it (CircleCI's `parallelism`): each works out the same sharing out and takes its own.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { summary } from './summary.mjs';

const MINUTE = 60000;
export const PART_MINUTES = 25;
const FIRST = ['check', 'git', 'store', 'engine-hooks', 'engine-held', 'overview', 'ais-mixed', 'ais-turns'];
// How long each took on a rented Windows with four at once, 23 December 2026, from the list at the start of a
// result. Only the sharing out and the order need it: one that is not here counts as average.
const MINUTES = {
  'engine-project': 12.8, 'engine-stop': 12.7, 'bring-back-people': 12.2, 'engine-send': 11.8, 'engine-paying': 11.2, 'engine-outside': 10.7,
  'ask-before-sharing': 9.6, 'engine-start': 9.5, 'bring-back': 9.1, 'engine-live': 9, 'decisions-old-versions': 8.9, 'engine-turns': 8.7,
  'windows-check': 8.2, 'file-names-git': 7.8, codesync: 6.8, 'file-names-own': 5.3, 'file-names-people': 4.6, 'engine-hooks': 4.2,
  'engine-held': 3.5, 'git-start': 3, store: 2.9, live: 2.9, 'file-names': 2.8, 'decisions-actions': 2.8, 'decisions-tell': 2.5,
  'file-names-crash': 1.7, 'decisions-turns': 1.4, 'decisions-budget': 1.4, overview: 1.3, regressions: 1.2, claude: 1.1, server: 1,
  'decisions-store': 0.9, 'chatgpt-login': 0.7, launch: 0.7, local: 0.5, 'show-file': 0.5, check: 0.4, lock: 0.4, 'lock-errors': 0.4,
  'ais-mixed': 0.3, contain: 0.3, git: 0.2, 'engine-reading': 0.2, 'claude-login': 0.1, codex: 0.1, decisions: 0.1, 'history-timeouts': 0.1,
  page: 0.1, 'page-text': 0.1, desktop: 0.1, 'ais-turns': 0, catchup: 0, 'chatgpt-safe': 0, colours: 0, ids: 0, memory: 0, 'outside-chat': 0,
  'overview-parse': 0, 'overview-timeouts': 0, 'page-decisions': 0, rules: 0, sandbox: 0, session: 0, 'windows-parts': 0, 'at-home': 0,
};
const known = Object.values(MINUTES);
const AVERAGE = known.reduce((a, b) => a + b) / known.length;
const ALONE = 'git-start';   // nothing beside it, so it takes the time of four
export const minutesOf = (name) => (MINUTES[name] ?? AVERAGE) * (name === ALONE ? 4 : 1);
const longestFirst = (a, b) => minutesOf(b) - minutesOf(a) || (a < b ? -1 : 1);

export function inOrder(names) {
  const place = (n) => (n === ALONE ? -1 : FIRST.includes(n) ? FIRST.indexOf(n) : Infinity);
  return [...names].sort((a, b) => (place(a) === place(b) ? longestFirst(a, b) : place(a) - place(b)));
}

// -> the names for each of so many computers: the longest first, each to the one that has least until then.
export function shareOut(names, computers) {
  const shares = Array.from({ length: computers }, () => ({ names: [], minutes: 0 }));
  for (const name of [...names].sort(longestFirst)) {
    const least = shares.reduce((a, b) => (b.minutes < a.minutes ? b : a));
    least.names.push(name);
    least.minutes += minutesOf(name);
  }
  return shares.map((s) => inOrder(s.names));
}

// The parts there are: every test file without its .test.mjs, "desktop", and on Windows "git-start".
export const partNames = (root, windows = process.platform === 'win32') => [
  ...fs.readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.mjs')).map((f) => f.replace('.test.mjs', '')),
  'desktop', ...(windows ? [ALONE] : [])];

// -> the names for computer number `computer` (from 0) of `computers`. only: see runParts; the first does those alone.
export function ownNames(all, { only = '', computer = 0, computers = 1 } = {}) {
  if (!(computer >= 0 && computer < computers)) throw new Error(`There is no computer ${computer} of ${computers}.`);
  // CircleCI writes an empty value as <nil>.
  const wanted = only.replace('<nil>', '').split(/[\s,]+/).filter(Boolean).map((n) => n.replace(/\.test\.mjs$/, ''));
  const unknown = wanted.filter((n) => !all.includes(n));
  if (unknown.length) throw new Error(`No such part: ${unknown.join(', ')}. There are: ${all.join(' ')}`);
  if (wanted.length) return computer === 0 ? inOrder(new Set(wanted)) : [];
  return shareOut(all, computers)[computer];
}

// Runs one part. folder: for its output. limit: ms, after which end(child) ends it with all it started, and
// late says why. began(child). -> { ok, counts, text, minutes } as of summary.mjs
export function runPart(name, { root, folder, env, limit = PART_MINUTES * MINUTE, late = 'the limit for one part', end = endTree, began = () => {} }) {
  const title = titleOf(name);
  const log = path.join(folder, `${title}.log`);
  const lines = path.join(folder, `${title}.jsonl`);
  const reporters = ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=./test/windows/report.mjs', `--test-reporter-destination=${lines}`];
  const args = name === ALONE ? ['test/windows/git-start.mjs']   // it compares, and is over in three minutes
    : name === 'desktop' ? ['desktop/test/run.mjs', ...reporters] : ['--test', ...reporters, path.join('test', title)];
  const from = Date.now();
  const inMinutes = (ms) => (ms / MINUTE).toFixed(1);
  const to = fs.openSync(log, 'w');
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', to, to], windowsHide: true });
    let isLate = false;
    const timer = setTimeout(() => { isLate = true; end(child); }, limit);
    let over = false;
    const done = (code) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      fs.closeSync(to);
      const why = isLate ? `ended: out of time after ${inMinutes(limit)} min, ${late}` : `code ${code}`;
      let said;
      if (name === ALONE) said = { ok: code === 0, counts: why, text: `## ${title}\n${fs.readFileSync(log, 'utf8')}` };
      else {
        said = summary(title, lines);
        if (code !== 0 && said.ok) said = { ...said, ok: false, text: `${said.text}\n${why}` };
        if (isLate) said.counts += `, ${why}`;
      }
      resolve({ ...said, minutes: inMinutes(Date.now() - from) });
    };
    child.once('error', (err) => done(err.message));
    child.once('exit', (code, signal) => done(code ?? signal));
    began(child);
  });
}
const titleOf = (name) => (name === ALONE ? name : name === 'desktop' ? 'desktop tests' : `${name}.test.mjs`);
function endTree(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

// only: names of parts, with spaces or commas between them. Empty: all.
// computer, computers: which one this is, from 0, and how many share the suite.
// minutes: for all of it; what is not done by then is ended, or not begun, and the result says so.
// -> { text, ok } as of summary.mjs
export async function runParts({
  root, out, env, minutes = Number(process.env.CONFLAB_CHECK_MINUTES ?? 90), atOnce = Math.min(10, os.availableParallelism()),
  only = process.env.CONFLAB_CHECK_ONLY ?? '',
  computer = Number(process.env.CIRCLE_NODE_INDEX ?? 0), computers = Number(process.env.CIRCLE_NODE_TOTAL ?? 1),
}) {
  const folder = path.join(out, 'parts');
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  const began = Date.now();
  const until = began + minutes * MINUTE;
  const own = ownNames(partNames(root), { only, computer, computers });
  const parts = own.map((name) => ({ name: titleOf(name), run: name, alone: name === ALONE }));
  const which = computers > 1 ? `Computer ${computer + 1} of ${computers}. ` : '';
  if (which) console.log(`${which}Its own parts, ${own.length}: ${own.join(' ') || 'none, the first one does it all'}`);

  function result() {
    const line = (p) => `${p.said ? (p.said.ok ? 'ok     ' : 'FAILED ') : p.from ? 'running' : 'NOT RUN'} ${p.name}${p.said ? `: ${p.said.counts}, ${p.said.minutes} min` : ''}`;
    const bad = parts.filter((p) => p.said && !p.said.ok);
    const skips = parts.filter((p) => p.said?.ok && /^skipped,/m.test(p.said.text));
    const done = parts.filter((p) => p.said).length;
    return {
      text: [`## The suite: ${which}${done} of ${parts.length} parts done, ${bad.length} of them FAILED, after ${((Date.now() - began) / MINUTE).toFixed(1)} min`,
        ...parts.map(line), ...[...bad, ...skips].map((p) => `\n${p.said.text}`)].join('\n'),
      ok: done === parts.length && !bad.length,
    };
  }
  const save = () => fs.writeFileSync(path.join(out, 'result.txt'), `${result().text}\n`);

  async function run(part) {
    part.from = Date.now();
    save();
    const left = until - Date.now();
    const short = left < PART_MINUTES * MINUTE;
    part.said = await runPart(part.run, { root, folder, env, ...(short && { limit: Math.max(1000, left), late: `all that was left of the ${minutes} for the whole suite` }) });
    save();
    console.log(`${part.said.ok ? 'ok    ' : 'FAILED'} ${part.name}: ${part.said.counts}, ${part.said.minutes} min`);
  }

  const waiting = [...parts];
  while (waiting[0]?.alone) await run(waiting.shift());
  await Promise.all(Array.from({ length: atOnce }, async () => {
    while (waiting.length && Date.now() < until) await run(waiting.shift());
  }));
  save();
  return result();
}
