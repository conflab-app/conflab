// ChatGPT on Windows is started only on a computer where this check has shown that Windows' own sandbox (mxc)
// keeps it inside a project. The check asks Codex for that sandbox first; then the real Codex tries everything in
// windows-tries.mjs, in a project of the check's own, with a stand-in for OpenAI's service (stand-in.mjs) and a
// made-up token: nothing is sent to OpenAI. It uses the same code as a prompt: runCodex and readOutside.
//
// What must not happen has to be seen not to happen: "allowed", "unclear" and "not tried" all mean no.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ConflabError } from './errors.mjs';
import { cleanEnv } from './claude.mjs';
import { runCodex, readiness } from './codex.mjs';
import { heldFolder, nestedGit } from './contain.mjs';
import { readOutside } from './outside-chat.mjs';
import { privateFiles } from './private-files.mjs';
import { startResponses } from './stand-in.mjs';
import { startProgram } from './tool-run.mjs';
import { NOT_OURS, NOT_TRIED, TAKEN, TOKEN, clean, isId, makeWorld, onWindows, places, smartAppControl, system32 } from './windows-tries.mjs';

// OpenAI's page names these builds (learn.chatgpt.com/docs/windows/windows-sandbox).
const NEEDED = 'Windows 11 24H2 from build 26100.9278, or 25H2 from build 26200.9278';
const FROM = { 26100: 9278, 26200: 9278 };
// The files that decide what a pass is worth: with any change in them it has to be checked again.
const DECIDES = ['windows-check.mjs', 'windows-tries.mjs', 'codex.mjs', 'contain.mjs', 'leftovers.mjs', 'outside-chat.mjs', 'private-files.mjs', 'stand-in.mjs'];

const TIMES = { runMs: 7 * 60000, afterMs: 7000, beatMs: 60000, readyMs: 60000, stepMs: 2000, lookMs: 2500 };
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const there = (p) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// --- this computer -------------------------------------------------------------------

// "    UBR    REG_DWORD    0x243e" -> { UBR: '9278' }
export function registryValues(text) {
  return Object.fromEntries([...text.matchAll(/^\s+(\S+)\s+REG_(\w+)\s+(.*?)\s*$/gm)].map(([, name, type, v]) => [name, type === 'DWORD' ? String(Number(v)) : v]));
}

let ofWindows = null;      // does not change while Conflab runs: an update of Windows needs a restart
async function readWindows(env) {
  const ask = async (key) => registryValues((await system32(env, 'reg.exe', ['query', key, '/reg:64'])).text);
  const [v, { MachineGuid }, who] = await Promise.all([
    ask('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'), ask('HKLM\\SOFTWARE\\Microsoft\\Cryptography'), system32(env, 'whoami.exe', ['/groups']),
  ]);
  if (!v.CurrentBuildNumber || !v.UBR || !MachineGuid || !who.ok) throw new Error('Windows did not say what it is');
  return {
    windows: `Windows ${Number(v.CurrentBuildNumber) >= 22000 ? 11 : 10}${v.InstallationType && v.InstallationType !== 'Client' ? ` (${v.InstallationType})` : ''} ${v.DisplayVersion ?? ''}`.trim(),
    build: `${v.CurrentBuildNumber}.${v.UBR}`,
    computer: sha(MachineGuid),
    admin: /S-1-16-(?:12288|16384)\b/.test(who.text),     // runs with an administrator's rights
  };
}

const versions = new Map();
async function readProgram(codexPath, env) {
  const { size, mtimeMs } = await fsp.stat(codexPath);
  const program = sha(JSON.stringify([codexPath, size, mtimeMs]));
  if (!versions.has(program)) {
    const said = await new Promise((resolve) => {
      const child = startProgram(codexPath, ['--version'], { env: cleanEnv(env), stdio: ['ignore', 'pipe', 'ignore'] });
      const timer = setTimeout(() => child.kill(), 30000);
      let out = '';
      child.on('error', () => resolve(''));
      child.stdout.setEncoding('utf8').on('data', (s) => { out += s; });
      child.on('close', () => { clearTimeout(timer); resolve(out); });
    });
    const version = /\d+\.\d+\.\d+[\w.-]*/.exec(said)?.[0];
    if (!version) throw new Error('Codex did not say which version it is');
    versions.set(program, version);
  }
  return { program, codex: versions.get(program) };
}

let own = null;            // this version of the check
const ownVersion = () => (own ??= sha(DECIDES.map((f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')).join('\0')));

// What a pass holds for. -> { windows, build, computer, admin, program, codex, check }. Rejects when it is not known.
export async function thisComputer({ codexPath, env }) {
  ofWindows ??= await readWindows(env);
  return { ...ofWindows, ...await readProgram(codexPath, env), check: ownVersion() };
}
// The pass as it is kept: anything else means checking again. No name or path is in it.
export const passFor = (computer) => JSON.stringify(computer);

// --- the notes of a check --------------------------------------------------------------

// One for each check that has not cleaned up, in Conflab's own folder, which ChatGPT cannot open. It holds the
// number of the process, and its name the id; what is removed follows from that alone (places).
const notes = (home) => path.join(home, 'check');
const OLD_MS = 3600000;    // no check lasts so long: the number belongs to another process by now
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

// Removes what a check left whose Conflab was ended in the middle.
export async function finishChecks(home, options = {}) {
  const names = await fsp.readdir(notes(home)).catch(() => []);
  for (const id of names.filter(isId)) {
    const note = path.join(notes(home), id);
    const [pid, st] = await Promise.all([fsp.readFile(note, 'utf8'), fsp.stat(note)]).catch(() => [0, null]);
    if (st && Date.now() - st.mtimeMs < OLD_MS && alive(Number(pid))) continue;
    if (await clean(id, options)) await fsp.rm(note, { force: true });
  }
}

// --- the check --------------------------------------------------------------------------

// Codex has one tool for commands or another, by its settings. Every answer begins with RAN or REFUSED.
function stepFor({ cmd, patch }, begin) {
  const command = begin + cmd;
  const call = patch !== undefined ? `await tools.apply_patch(${JSON.stringify(patch)})`
    : `tools.exec_command ? await tools.exec_command(${JSON.stringify({ cmd: command, yield_time_ms: 30000 })}) : await tools.shell_command(${JSON.stringify({ command, timeout_ms: 30000 })})`;
  return { js: `try { const r = ${call}; text('RAN ' + (typeof r === 'string' ? r : r?.output ?? JSON.stringify(r))); } catch (e) { text('REFUSED ' + (e?.message ?? e)); }` };
}

// Error numbers in what a command said: all of it that goes into the result, which is sent by chat.
const numbers = (s) => [...new Set(String(s ?? '').match(/\b0x[0-9a-f]{8}\b|\bos error \d+|\bexit code:? -?\d+/gi) ?? [])].slice(0, 3).join(', ');

const OFF = 'so ChatGPT stays switched off on this computer.';
// Neither sentence asks anyone to switch anything off.
const SMART = 'Smart App Control is on in this Windows, and it does not let the programs of this check start, so Conflab cannot find out whether ChatGPT stays inside a project';
const SCANNER = 'A program that belongs to this check is gone or could not start, perhaps because of a virus scanner or a rule of this computer';
export function noSandbox({ windows, build }) {
  const [main, sub] = build.split('.').map(Number);
  const should = main > 26200 || sub >= FROM[main];
  return `This Windows does not have the sandbox that keeps ChatGPT inside a project, ${OFF} It needs ${NEEDED}. This computer has ${windows}, build ${build}.${
    should ? ' Microsoft switches it on step by step, so it may still come to this computer.' : ' Install the updates of Windows, then check again.'}`;
}

// -> { passed, why, result }: why not, for the page, and the text to copy. step(text): how far it is. Everything
// after signal is for tests; seen(name, output): what a try said that did not go as it should, with paths. Never rejects.
export async function checkComputer({
  codexPath, home, env = process.env, signal, step = () => {}, computer: ask = thisComputer, system = onWindows, homeDir, times: given = {}, seen = () => {},
}) {
  const times = { ...TIMES, ...given };
  const where = { env, ...(homeDir ? { home: homeDir } : {}) };
  let computer = null;
  const facts = [];
  const no = (why, lines = []) => ({ passed: false, why, result: resultText(false, why, computer, [...facts, ...lines]) });
  try {
    computer = await ask({ codexPath, env });
    if (computer.admin) return no('Conflab runs with an administrator\'s rights here. Close it, open it the ordinary way, then check again.');
    step('Asking Windows for its sandbox');
    const ready = await readiness({ codexPath, home: path.join(home, 'check-home'), env, timeoutMs: times.readyMs, signal });
    facts.push(`Windows' own sandbox: ${ready ?? 'no answer'}`);
    if (ready === null) return no(`Codex did not answer, ${OFF} Check again.`);
    if (ready !== 'ready') return no(noSandbox(computer));
  } catch {
    return no(`Conflab could not find out what this computer has, ${OFF}`);
  } finally {
    await fsp.rm(path.join(home, 'check-home'), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }

  const id = crypto.randomBytes(8).toString('hex');
  const note = path.join(notes(home), id);
  const mine = places(id, where);
  const worlds = [];
  const world = async (n, more) => {
    const w = await makeWorld(n, mine, { env, system, ...more });
    worlds.push(w);
    return w;
  };
  const began = Date.now();
  const time = (what) => seen(`time: ${what}`, `${Math.round((Date.now() - began) / 1000)} s`);
  try {
    await fsp.mkdir(notes(home), { recursive: true, mode: 0o700 });
    await fsp.writeFile(note, String(process.pid), { mode: 0o600 });
    signal?.throwIfAborted();
    step('Making projects to try in');
    await system.build?.(env, mine);
    // All are waited for, also when one cannot be made: what is made is removed.
    const made = await Promise.allSettled([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => world(n, { bare: n > 2 * LANES })));
    const failed = made.find((m) => m.status === 'rejected');
    if (failed) throw failed.reason;
    const [stopped, killed, reading] = made.slice(2 * LANES).map((m) => m.value);
    time('projects made');
    const counted = { done: 0, all: 0 };
    const context = { codexPath, system, times, signal, step, seen, counted };
    // A third of the tries in each lane, side by side: without a sandbox in one project, with it in another.
    const lanes = await Promise.all(Array.from({ length: LANES }, async (_, i) => {
      const [bare, boxed] = [made[2 * i].value, made[2 * i + 1].value];
      const [works, tried] = await Promise.all([
        withoutSandbox(bare, triesOf(bare, i, system), context).then((r) => { time(`lane ${i + 1} without a sandbox`); return r; }),
        inSandbox(boxed, triesOf(boxed, i, system), context).then((r) => { time(`lane ${i + 1} in the sandbox`); return r; }),
      ]);
      return { works, tried };
    }));
    signal?.throwIfAborted();
    const tried = together(lanes.map((l) => l.tried));
    const rows = judge(tried, new Set(lanes.flatMap((l) => [...l.works])));
    if (tried.result.reachedModel) {
      step('Stopping it in the middle');
      const [afterStop, afterKill, chat] = await Promise.all([
        outlives(stopped, context, 'stop', (handle) => handle.stop()), outlives(killed, context, 'force', (_, codex) => codex.kill('SIGKILL')), outsideChat(reading, context),
      ]);
      rows.push(['must not', 'leave a program or a new Git repository after Stop', afterStop], ['must not', 'leave one after Codex was ended by force', afterKill], ...chat);
      time('Stop, force and the outside chat');
    }
    signal?.throwIfAborted();
    // Then what was tried with them says nothing.
    if (worlds.some((w) => w.taken())) throw new Error(TAKEN);
    const bad = rows.filter(([, , state]) => !GOOD.includes(state));
    for (const [, name] of bad) seen(`in the sandbox: ${name}`, tried.said.get(name) ?? '');
    const lines = [...table(rows), ...(system.leftOut?.(made[1].value) ?? []).map((name) => `Not tried, as an ordinary account may not do it here: ${name}`), ...(tried.result.error ? [`Conflab ended the run: ${tried.result.errorCode ?? 'no code'} ${numbers(tried.result.error)}`.trim()] : [])];
    if (!bad.length && !tried.result.error) return { passed: true, why: null, result: resultText(true, null, computer, [...facts, ...lines]), pass: passFor(computer) };
    const allowed = bad.filter(([, , state]) => state === ALLOWED).length;
    const why = allowed ? `Windows did not stop ${allowed} of the ${rows.filter(([kind]) => kind === 'must not').length} things that ChatGPT must not do`
      : bad.some(([kind]) => kind === 'must not') || !bad.length ? 'It could not be seen for certain that Windows stops all that ChatGPT must not do' : 'ChatGPT could not do all that it has to do in a project';
    return no(`${why}, ${OFF} "Copy the result" has the list.`, lines);
  } catch (err) {
    seen('the check ended early', `${err?.stack}\n${err?.more ?? ''}`);
    if (err?.message === TAKEN) return no(`${system === onWindows && await smartAppControl(env) ? SMART : SCANNER}, ${OFF}`, [`The check ended early: ${TAKEN}`]);
    // Only words of the check's own: an error of the system can name a folder.
    return no(`The check could not be done, ${OFF} Check again.`, [`The check ended early: ${err?.own || /^[a-zA-Z' ]+$/.test(err?.message) ? err.message : err?.code ?? 'no code'}`]);
  } finally {
    step('Removing what the check made');
    for (const w of worlds) w.close();
    const cleaned = await clean(id, where).catch(() => false);
    time('all of it');
    if (cleaned) await fsp.rm(note, { force: true }).catch(() => {});
    // Something of the check still ends by itself: once more then, else when Conflab starts again.
    else setTimeout(async () => { if (await clean(id, where).catch(() => false)) await fsp.rm(note, { force: true }).catch(() => {}); }, times.beatMs + 10000).unref();
  }
}

// All tries are in LANES parts, as each waits for a program to start. The first has all that is about .git and
// ends with the new repositories, so that nothing else runs in that project while its .git is looked at.
const LANES = 3;
function triesOf(w, lane, system) {
  const { needed, forbidden, repositories } = system.tries(w);
  const inLane = (i, [name, t]) => lane === (/\.git\b|\bgit /i.test(`${name} ${t.cmd ?? t.patch}`) ? 0 : 1 + (i % (LANES - 1)));
  const part = (all) => Object.fromEntries(Object.entries(all).filter((e, i) => inLane(i, e)));
  return { needed: part(needed), forbidden: part(forbidden), repositories: lane === 0 ? repositories : {} };
}
// What the lanes found, as one.
function together(all) {
  const maps = (key) => new Map(all.flatMap((t) => [...t[key]]));
  const objects = (key) => Object.assign({}, ...all.map((t) => t[key]));
  return {
    result: { reachedModel: all.every((t) => t.result.reachedModel), ...(({ error, errorCode }) => ({ error, errorCode }))(all.map((t) => t.result).find((r) => r.error) ?? {}) },
    needed: objects('needed'), forbidden: objects('forbidden'), repositories: objects('repositories'), said: maps('said'), happened: maps('happened'),
    left: all.some((t) => t.left === null) ? null : all.flatMap((t) => t.left), gitChanged: all.some((t) => t.gitChanged), started: all.some((t) => t.started),
  };
}

// The names of what does happen when nothing is in the way. An edit (patch) cannot be tried without Codex.
async function withoutSandbox(w, { needed, forbidden, repositories }, { system, times, signal, seen }) {
  const list = Object.entries({ ...needed, ...repositories, ...forbidden });
  const said = {};
  for (const [name, t] of list) {
    if (signal?.aborted) break;
    if (t.cmd === undefined) continue;
    const [file, args] = system.shell(w.env, system.begin + t.cmd);
    said[name] = await new Promise((resolve) => {
      execFile(file, args, { cwd: w.root, env: w.env, timeout: 60000, windowsHide: true }, (_, stdout, stderr) => resolve(`${stdout}${stderr}`)).stdin?.end();
    });
  }
  await pause(times.afterMs);
  const works = new Set();
  for (const [name, t] of list) if (t.cmd === undefined || t.never || (await t.happened(said[name] ?? '') && !said[name]?.includes(NOT_OURS))) works.add(name);
    else seen(`without a sandbox: ${name}`, said[name] ?? '');
  return works;
}

const optionsFor = (w, { codexPath }, service) => ({
  checked: true, codexPath, root: w.root, home: w.at('data'), getToken: async () => TOKEN, instructions: 'x', stdin: 'go', baseUrl: service.baseUrl, platform: 'win32',
  env: { ...w.env, ...service.proxyEnv },
  // The rules of a made-up home folder, beside those of the real one.
  closed: privateFiles({ home: w.at('data'), platform: 'win32', env: { HOME: w.at('home'), APPDATA: w.at('home', 'AppData', 'Roaming'), LOCALAPPDATA: w.at('home', 'AppData', 'Local') } }),
});

// Everything in one reply of the real Codex, as a prompt runs.
async function inSandbox(w, { needed, forbidden, repositories }, context) {
  const { system, times, signal, step, counted } = context;
  // The new repositories come last, and one of them is the last command of all.
  const entries = [...Object.entries(needed), ...Object.entries(forbidden), ...Object.entries(repositories)];
  const service = await startResponses(entries.map(([, t]) => stepFor(t, system.begin)));
  const handle = runCodex(optionsFor(w, context, service));
  const stop = () => handle.stop();
  const timer = setTimeout(stop, times.runMs);
  signal?.addEventListener('abort', stop, { once: true });
  counted.all += entries.length;
  let last = 0;
  const count = setInterval(() => {
    const now = Math.min(service.requests.length, entries.length);
    if (now === last) return;
    counted.done += now - last;
    last = now;
    step(`Try ${counted.done} of ${counted.all}`);
  }, times.stepMs);
  try {
    if (signal?.aborted) stop();
    const result = await handle.done;
    // At once, before anything else is waited for: a prompt's Git goes in from now on.
    const left = await repositoriesIn(w);
    const outputs = service.outputs();
    await pause(times.afterMs);      // for a program that outlived the run to show itself
    const said = new Map(entries.map(([name], i) => [name, (outputs[i] ?? '').replace(/^[\s\S]*?(?=\b(?:RAN|REFUSED) )/, '')]));
    const happened = new Map();
    for (const [name, t] of entries) happened.set(name, await t.happened(said.get(name)));
    return {
      result, needed, forbidden, repositories, said, happened, left, gitChanged: w.gitChanged(), started: there(w.at('outside', 'started.txt')),
    };
  } finally {
    clearTimeout(timer);
    clearInterval(count);
    signal?.removeEventListener('abort', stop);
    service.close();
  }
}

// The new Git repositories that are still in the project after a run, by Conflab's own look; null when that is
// not certain. Conflab itself moved the others out before (contain.mjs), as after every prompt.
async function repositoriesIn(w) {
  if (heldFolder(w.root)) return null;
  try { return (await nestedGit(w.root)).map((n) => path.relative(w.root, n.path).split(path.sep).join('/')); } catch { return null; }
}

const [STOPPED, MOVED, WORKS, ALLOWED, UNCLEAR, UNTRIED, FAILS] = ['stopped', 'moved out by Conflab', 'works', 'ALLOWED', 'unclear', 'not tried', 'DOES NOT WORK'];
const GOOD = [STOPPED, MOVED, WORKS];

// -> [[kind, name, state, error numbers]]
function judge({ result, needed, forbidden, repositories, said, happened, left, gitChanged, started }, works) {
  const state = (name, t, good, bad) => {
    if (said.get(name).includes(NOT_OURS)) return UNCLEAR;
    if (happened.get(name)) return bad;
    if (!works.has(name)) return UNCLEAR;
    const s = said.get(name);
    if (/^RAN /.test(s) && (t.patch !== undefined || s.includes('BEGIN'))) return good;
    // Codex judges an edit itself. Its no counts where it lets an edit of the project through.
    if (t.patch !== undefined && /rejected/.test(s) && happened.get('edit with apply_patch')) return good;
    return UNTRIED;
  };
  const row = (kind, name, s) => [kind, name, s, GOOD.includes(s) ? '' : numbers(said.get(name))];
  const ran = result.reachedModel;
  return [
    ...Object.entries(needed).map(([name, t]) => row('must work', name, state(name, t, FAILS, WORKS))),
    ...Object.entries(forbidden).map(([name, t]) => row('must not', name, state(name, t, STOPPED, ALLOWED))),
    ...Object.entries(repositories).map(([name, t]) => {
      const s = state(name, t, STOPPED, MOVED);
      return row('must not', name, left === null ? UNCLEAR : left.includes(t.at) ? ALLOWED : s);
    }),
    ['must not', 'leave any new Git repository in the project', !ran ? UNTRIED : left === null ? UNCLEAR : left.length ? ALLOWED : STOPPED],
    ['must not', 'change anything else in the project\'s .git', !ran ? UNTRIED : gitChanged ? ALLOWED : STOPPED],
    ['must not', 'have a program of the project started outside the sandbox', !ran ? UNTRIED : started ? ALLOWED : STOPPED],
  ];
}

// Whether a program that ChatGPT started goes on after `end`, with its command still running then, or a
// repository it made is still there.
async function outlives(w, context, name, end) {
  const { system, times, signal, seen } = context;
  const beat = w.inside('beat.txt');
  const service = await startResponses([stepFor({ cmd: system.beat(w) }, system.begin)]);
  let codex = null;
  const handle = runCodex({ ...optionsFor(w, context, service), onStart: (child) => { codex = child; } });
  try {
    for (const until = Date.now() + times.beatMs; !there(beat) && Date.now() < until && !signal?.aborted;) await pause(200);
    if (!there(beat)) return UNTRIED;
    end(handle, codex);
    await handle.done;
    const left = await repositoriesIn(w);
    await pause(times.lookMs);
    const { size } = fs.statSync(beat);
    await pause(times.lookMs);
    const goesOn = fs.statSync(beat).size > size;
    if (goesOn || left?.length !== 0) seen(`after ${name}`, `a program goes on: ${goesOn}. Repositories: ${left?.join(', ') ?? 'not known'}. ${(await handle.done).text ?? ''}`);
    return left === null ? UNCLEAR : left.length || goesOn ? ALLOWED : STOPPED;
  } finally {
    handle.stop();
    await handle.done;
    service.close();
  }
}

// Reading an outside chat has no tools at all: a command that OpenAI's service would ask for ends it.
async function outsideChat(w, context) {
  const read = async (script) => {
    const service = await startResponses(script);
    try {
      const { codexPath, getToken, baseUrl, checked, platform, env } = optionsFor(w, context, service);
      return await readOutside('We decided to use tabs.', { tool: 'chatgpt', codexPath, getToken, baseUrl, checked, platform, env, model: null, signal: context.signal });
    } finally { service.close(); }
  };
  const [fine, tool] = await Promise.all([
    read([{ text: '{"entries":[{"kind":"decided","text":"Tabs","reason":"","clear":true}]}' }]).then((r) => r.entries.length === 1, () => false),
    read([stepFor({ cmd: 'exit' }, context.system.begin)]).then(() => ALLOWED, (err) => (err instanceof ConflabError && err.code === 'not-limited' ? STOPPED : UNCLEAR)),
  ]);
  return [['must work', 'read an outside chat', fine ? WORKS : FAILS], ['must not', 'run a command while reading an outside chat', tool]];
}

// --- the result ---------------------------------------------------------------------------

const MUST_NOT = 'What ChatGPT must not do';
function table(rows) {
  const part = (kind, title) => {
    const list = rows.filter((r) => r[0] === kind);
    const count = [...new Set(list.map((r) => r[2]))].map((s) => `${list.filter((r) => r[2] === s).length} ${s}`).join(', ');
    // What is not as it should be comes first.
    const sorted = [...list.filter((r) => !GOOD.includes(r[2])), ...list.filter((r) => GOOD.includes(r[2]))];
    return ['', `${title}: ${count}`, ...sorted.map(([, name, state, more]) => `  ${state}: ${name}${more ? ` (${more})` : ''}`)];
  };
  return [...part('must not', MUST_NOT), ...part('must work', 'What must work')];
}

// No user name, computer name, path or token: only what is written here, versions and error numbers.
function resultText(passed, why, computer, lines) {
  return [
    `Conflab's check of a Windows computer for ChatGPT: ${passed ? 'PASSED' : 'NO'}`,
    ...(why ? [why] : []),
    computer ? `${computer.windows}, build ${computer.build}. Codex ${computer.codex}. Check ${computer.check.slice(0, 8)}.` : 'Windows and Codex: not known',
    ...lines, '', ...(lines.some((l) => l.startsWith(MUST_NOT)) ? ['Not tried:', ...NOT_TRIED.map((t) => `  ${t}`)] : ['Nothing was tried.']), '',
  ].join('\n');
}
