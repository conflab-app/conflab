// Stand-in for `codex app-server`, run with node: JSON lines on standard input and output.
// It answers from recorded streams (FAKE_CODEX_FIXTURES), or by itself, steered by [[directives]]
// in the prompt. The settings it says are in force are the ones it was given with -c and
// --disable, so a setting that is not passed is a setting that is not in force.
//
// FAKE_CODEX_FIXTURES=<a,b>: names in test/fixtures/codex. A request is answered with what came
// after the first recorded request of that method, up to the next one; anything not in the
// recording is answered by itself. /work/project becomes the real folder.
// FAKE_CODEX_LOG=<file>: a line at the start { argv, env, cwd, pid }, one per message it is sent
// { got }, and { event: 'end' } when its input ended.
// FAKE_CODEX_THREAD / FAKE_CODEX_CONFIG=<json>: laid over the thread/start answer / the config.
// FAKE_CODEX_LAYERS=<json>: more layers for config/read. FAKE_CODEX_SKILLS=<json>: skills/list's skills.
// FAKE_CODEX_NO_RESUME=1: thread/resume is refused. FAKE_CODEX_THREAD_ID: the id of a new thread.
// FAKE_CODEX_CHUNK=<n>: output leaves in pieces of n bytes. FAKE_CODEX_DIE=start|turn: ends with
// code 3 and a line on stderr when it is asked for a thread / once a turn has started.
// FAKE_CODEX_SILENT=<method>: that request is never answered.
// FAKE_CODEX_STUBBORN=<file>: ignores a stop, SIGTERM and the end of its input, and has started a
// program in a group of its own that writes "alive" to the file after 2500 ms.
// FAKE_CODEX_DEAF=<file>: the same, but SIGTERM ends it, and its program writes after 6000 ms.
// FAKE_CODEX_READINESS=<word>: what it says of the sandbox on Windows, else "ready".
// FAKE_CODEX_LATE_SKILLS=<json>: what skills/list gives from the second time on.
// FAKE_CODEX_GATE=<file>: a turn waits, once it has begun, until that file exists.
// FAKE_CODEX_STOPS=<json>: words. A turn then asks the service at its base_url, as the real one, and does what
// that hands out, in the shell of this system: but not a command or an edit that has one of the words in it.
// FAKE_CODEX_HOLD=<file>: on Windows, the program that holds a command's job (hold.mjs).
// FAKE_CODEX_REJECT=<a,b>: with one of these tokens a turn is answered with status 401.
// FAKE_CODEX_ANSWER=<text>: the final answer of every turn, as it is.
// FAKE_OUTSIDE=<answer>: what a run that reads an outside chat says, once FAKE_OUTSIDE_GATE=<file> is
// there. Every other run goes on as it does without.
// Only the new prompt is obeyed when the input starts with the shared conversation (composeStdin).
// Directives: [[write <file> <text>]], [[run <command> | <output>]], [[runfail <command> | <output>]],
// [[cmdwrite <file> <text>]] and [[cmdrm <file>]] (a command writes or deletes it), [[cmdmv <file> <to>]] (moves it), [[sh <command>]] (runs it, saying nothing), [[say <text>]], [[sleep <ms>]], [[approve <command>]] (asks for approval and reports the answer),
// [[compact]] (it shortens its own conversation),
// [[decide <lines>]] (those lines, '\n' written out as a line break, right above the SUMMARY line),
// [[ask <method>]] (any other question to the client), [[status <n>]] (the model service answers
// with that status), [[limit <word>]] (the plan has no more: codexErrorInfo is that word), [[unreachable <ms>]]
// (no answer from the service for so long, then on), [[fail <text>]], [[nosummary]], [[envdump]], [[leak]] (a command prints the token, and a note and the error say it).
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const argv = process.argv.slice(2);
const json = (name, or) => (env[name] ? JSON.parse(env[name]) : or);
const log = (o) => { if (env.FAKE_CODEX_LOG) fs.appendFileSync(env.FAKE_CODEX_LOG, JSON.stringify(o) + '\n'); };
log({ argv, env: { ...env }, cwd: process.cwd(), pid: process.pid });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- output, in order, whole or in pieces
let out = Promise.resolve();
const print = (msg) => {
  const bytes = Buffer.from(JSON.stringify(msg) + '\n');
  const size = Number(env.FAKE_CODEX_CHUNK ?? 0) || bytes.length;
  out = out.then(async () => {
    for (let i = 0; i < bytes.length; i += size) {
      await new Promise((r) => process.stdout.write(bytes.subarray(i, i + size), r));
      if (size < bytes.length && i % 200 === 0) await sleep(1);
    }
  });
};

// --- the settings in force: -c key=<TOML>, with inline tables whose keys are all quoted
const config = {};
const put = (key, value) => {
  const parts = key.split('.');
  let at = config;
  for (const p of parts.slice(0, -1)) at = at[p] ??= {};
  at[parts.at(-1)] = value;
};
argv.forEach((a, i) => {
  if (a === '--disable') put(`features.${argv[i + 1]}`, false);
  if (a !== '-c') return;
  const eq = argv[i + 1].indexOf('=');
  put(argv[i + 1].slice(0, eq), JSON.parse(argv[i + 1].slice(eq + 1).replace(/("(?:[^"\\]|\\.)*")(\s*=)?/g, (_, s, e) => s + (e ? ':' : ''))));
});
const lay = (base, over) => {
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') lay(base[k], v);
    else base[k] = v;
  }
  return base;
};

// --- recorded streams
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'codex');
const recorded = (env.FAKE_CODEX_FIXTURES ?? '').split(',').filter(Boolean)
  .flatMap((name) => fs.readFileSync(path.join(dir, `${name}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
const isRequest = (r) => r.dir === 'out' && r.msg.id !== undefined;
function replay(method) {
  const at = recorded.findIndex((r) => isRequest(r) && r.msg.method === method);
  if (at < 0) return null;
  let end = at + 1;
  while (end < recorded.length && !isRequest(recorded[end])) end++;
  return recorded.splice(0, end).slice(at + 1).filter((r) => r.dir === 'in').map((r) => r.msg);
}

let cwd = process.cwd();
let threadId = null;
let token = null;
let turnId = null;
let asked = 0;
let outside = false;             // this run reads an outside chat (FAKE_OUTSIDE)
const questions = new Map();
const tell = (method, params) => print({ method, params });
const item = (when, it) => tell(`item/${when}`, { item: it, threadId, turnId });

// What the profile it was started with lets a command do. The recordings are older than that.
const limits = () => {
  const { filesystem = {}, network } = config.permissions?.[config.default_permissions] ?? {};
  return { writableRoots: Object.keys(filesystem).filter((p) => filesystem[p] === 'write'), networkAccess: network?.enabled === true };
};
const threadAnswer = (params, id) => lay({
  thread: { id, name: null, preview: '', turns: [] },
  model: params.model ?? 'gpt-6.3-astra', modelProvider: config.model_provider,
  cwd: params.cwd, runtimeWorkspaceRoots: [params.cwd], instructionSources: [], approvalPolicy: params.approvalPolicy,
  sandbox: { type: 'workspaceWrite', ...limits(), excludeTmpdirEnvVar: true, excludeSlashTmp: true },
  activePermissionProfile: { id: params.permissions, extends: ':workspace' },
}, outside ? {
  isolatedDynamicTools: true, runtimeWorkspaceRoots: [], thread: { ephemeral: true }, sandbox: { type: 'readOnly' }, activePermissionProfile: { extends: ':read-only' },
} : json('FAKE_CODEX_THREAD', {}));

// Runs a command, and ends all it started when this program ends or stops it, as Windows' own sandbox does.
// There (Codex's mxc-sandbox/README.md) a program between Codex and the command holds a job that ends everything
// in it. When Codex is ended by force, that program goes on. On Windows it is hold.exe (hold.mjs).
const HOLD = `const c = require('child_process').spawn(process.argv[1], process.argv.slice(2), { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
c.on('exit', () => process.exit());
process.stdin.resume().on('end', () => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} process.exit(); });`;
const quoted = (a) => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
// The real loop: ask, do, ask again with what came out.
let stopCommand = () => {};
async function byService() {
  const stops = json('FAKE_CODEX_STOPS', []);
  const windows = process.platform === 'win32';
  const input = [];
  const texts = [];
  const no = (what) => stops.some((s) => what.includes(s));
  const tools = {
    exec_command: ({ cmd }) => new Promise((resolve) => {
      if (no(cmd)) { resolve('BEGIN Access is denied. (os error 5)'); return; }
      const [file, args] = windows ? [path.join(env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', cmd]] : ['/bin/sh', ['-c', cmd]];
      const child = windows ? spawn(env.FAKE_CODEX_HOLD, [], { cwd, stdio: 'pipe', windowsHide: true, detached: true, env: { ...env, HOLD_LINE: [file, ...args].map(quoted).join(' ') } })
        : spawn(process.execPath, ['-e', HOLD, file, ...args], { cwd, stdio: 'pipe' });
      let said = '';
      child.stdout.on('data', (d) => { said += d; });
      child.stderr.on('data', (d) => { said += d; });
      child.on('exit', () => setTimeout(() => resolve(said), 100));
      child.on('error', (err) => resolve(String(err)));
      stopCommand = () => { if (windows) child.kill(); else child.stdin.end(); };
    }),
    apply_patch: async (patch) => {
      const [, name] = /Add File: (.+)/.exec(patch);
      if (no(name)) throw new Error('patch rejected');
      fs.mkdirSync(path.dirname(path.resolve(cwd, name)), { recursive: true });
      fs.writeFileSync(path.resolve(cwd, name), 'x\n');
      return 'done';
    },
  };
  for (;;) {
    const res = await fetch(`${config.model_providers[config.model_provider].base_url}/responses`, { method: 'POST', body: JSON.stringify({ input }) });
    const events = (await res.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    if (turnId === null) return;
    const { item: it } = events.find((e) => e.item);
    if (outside) tell('rawResponseItem/completed', { threadId, turnId, item: it });
    if (it.type === 'message') {
      item('completed', { type: 'agentMessage', id: it.id, text: it.content[0].text, phase: 'final_answer' });
      return void tell('turn/completed', { threadId, turn: { id: turnId, items: [], status: 'completed', error: null } });
    }
    texts.length = 0;
    if (!outside) await new (Object.getPrototypeOf(async () => {}).constructor)('tools', 'text', it.input)(tools, (t) => texts.push(t));
    if (turnId === null) return;
    input.push({ type: 'custom_tool_call_output', call_id: it.call_id, output: texts.join('\n') });
  }
}

const HEADER = /^(This is the shared conversation so far in|What was decided and what was ruled out in|The list of decisions|Your last entr|Not added to the list)/;
async function turn(input) {
  const given = input.find((i) => i.type === 'text')?.text ?? '';
  const refused = (env.FAKE_CODEX_REJECT ?? '').split(',').includes(token);
  const text = refused ? '[[status 401]]' : HEADER.test(given) ? given.slice(given.indexOf('\n---\n') + 5) : given;
  const over = (status, error = null) => tell('turn/completed', { threadId, turn: { id: turnId, items: [], status, error } });
  tell('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } });
  if (env.FAKE_CODEX_DIE === 'turn') {
    await out;
    process.stderr.write('boom in the turn\n', () => process.exit(3));
    return;
  }
  if (env.FAKE_CODEX_STOPS) return byService();
  const gate = outside ? env.FAKE_OUTSIDE_GATE : env.FAKE_CODEX_GATE;
  while (gate && turnId !== null && !fs.existsSync(gate)) await sleep(20);
  if (turnId === null) return;
  let n = 0;
  const command = async (cmd, output, exitCode, work = null) => {
    const it = { type: 'commandExecution', id: `exec-${++n}`, command: `/bin/zsh -lc '${cmd.replaceAll("'", `'"'"'`)}'`, cwd, commandActions: [] };
    item('started', { ...it, status: 'inProgress', aggregatedOutput: null, exitCode: null });
    work?.();
    item('completed', { ...it, status: exitCode ? 'failed' : 'completed', aggregatedOutput: output, exitCode });
  };
  const say = (t, phase) => item('completed', { type: 'agentMessage', id: `msg-${++n}`, text: t, phase });
  for (const m of text.matchAll(/\[\[(web|open|write|cmdwrite|cmdrm|cmdmv|runfail|run|sh|say|compact|sleep|approve|ask|status|limit|unreachable|fail|envdump|leak) ?([\s\S]*?)\]\]/g)) {
    if (turnId === null) return;
    const [, what, rest] = m;
    if (what === 'web' || what === 'open') {
      const it = { type: 'webSearch', id: `web-${++n}`, query: '', action: null };
      item('started', it);
      item('completed', { ...it, ...(what === 'web' ? { query: rest, action: { type: 'search', query: rest, queries: null } } : { action: rest ? { type: 'openPage', url: rest } : { type: 'other' } }) });
    } else if (what === 'sh') {
      execFileSync('/bin/sh', ['-c', rest], { stdio: 'ignore' });
    } else if (what === 'write') {
      const [, name, body] = rest.match(/^(\S+) ?([\s\S]*)$/);
      const file = path.resolve(cwd, name);
      const kind = { type: fs.existsSync(file) ? 'update' : 'add' };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
      const it = { type: 'fileChange', id: `patch-${++n}`, changes: [{ path: file, kind, diff: '' }] };
      item('started', { ...it, status: 'inProgress' });
      item('completed', { ...it, status: 'completed' });
    } else if (what === 'cmdwrite' || what === 'cmdrm' || what === 'cmdmv') {
      const [, name, body] = rest.match(/^(\S+) ?([\s\S]*)$/);
      const file = path.resolve(cwd, name);
      await command(`${{ cmdrm: 'rm', cmdmv: 'mv', cmdwrite: 'generate' }[what]} ${name}`, '', 0, () => {
        if (what === 'cmdrm') return fs.rmSync(file, { force: true });
        if (what === 'cmdmv') {
          fs.mkdirSync(path.dirname(path.resolve(cwd, body)), { recursive: true });
          return fs.renameSync(file, path.resolve(cwd, body));
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body);
      });
    } else if (what === 'run' || what === 'runfail') {
      const [cmd, output = ''] = rest.split('|').map((s) => s.trim());
      await command(cmd, output.replaceAll('\\n', '\n'), what === 'run' ? 0 : 1);
    } else if (what === 'say') say(rest, 'commentary');
    else if (what === 'compact') for (const when of ['started', 'completed']) item(when, { type: 'contextCompaction', id: 'compact-1' });
    else if (what === 'sleep') await sleep(Number(rest));
    else if (what === 'approve') {
      const it = { type: 'commandExecution', id: `exec-${++n}`, command: rest, cwd, commandActions: [] };
      item('started', { ...it, status: 'inProgress', aggregatedOutput: null, exitCode: null });
      const answer = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: it.id, command: rest });
      const declined = answer.result?.decision === 'decline';
      item('completed', { ...it, status: declined ? 'declined' : 'completed', aggregatedOutput: '', exitCode: null });
    } else if (what === 'ask') await ask(rest, { threadId, turnId, itemId: 'none', serverName: 'a server' });
    else if (what === 'envdump') await command('env', Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n'), 0);
    else if (what === 'leak') {
      await command('show', `the token is ${token}`, 0);
      say(`the token is ${token}`, 'commentary');
      if (rest) return void over('failed', { message: `it was ${token}`, codexErrorInfo: 'other', additionalDetails: null });
    } else if (what === 'status') {
      const code = Number(rest);
      const info = (kind) => ({ [kind]: { httpStatusCode: code } });
      const details = `unexpected status ${code}, url: http://127.0.0.1/v1/responses, request id: abc`;
      tell('error', { error: { message: 'Reconnecting... 1/5', codexErrorInfo: info('responseStreamDisconnected'), additionalDetails: details }, willRetry: true, threadId, turnId });
      await sleep(300);
      return void over('failed', { message: details, codexErrorInfo: info('httpConnectionFailed'), additionalDetails: null });
    } else if (what === 'limit') {
      return void over('failed', { message: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 5:01 PM.", codexErrorInfo: rest, additionalDetails: null });
    } else if (what === 'unreachable') {
      // As the real one: again and again, without a status and without a count.
      for (const end = Date.now() + Number(rest); Date.now() < end && turnId !== null; await sleep(50)) {
        tell('error', { error: { message: 'Reconnecting... waiting for network', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: 'Connection failed: error sending request' }, willRetry: true, threadId, turnId });
      }
    } else if (what === 'fail') return void over('failed', { message: rest, codexErrorInfo: 'other', additionalDetails: null });
  }
  if (turnId === null) return;
  const answer = outside ? env.FAKE_OUTSIDE : env.FAKE_CODEX_ANSWER;
  if (answer !== undefined) {
    say(answer, 'final_answer');
    return void over('completed');
  }
  const lastLine = text.split(/\r?\n/).filter((l) => l.trim() !== '').pop() ?? '';
  const decide = text.match(/\[\[decide ([^\]]*)\]\]/);
  const reply = `Done: ${lastLine.slice(0, 60)}${decide ? `\n${decide[1].replaceAll('\\n', '\n')}` : ''}`;
  say(text.includes('[[nosummary]]') ? reply : `${reply}\nSUMMARY: fake summary`, 'final_answer');
  over('completed');
}

const ask = (method, params) => new Promise((resolve) => {
  const id = `q${++asked}`;
  questions.set(id, resolve);
  print({ id, method, params });
});

const stubborn = env.FAKE_CODEX_STUBBORN ?? env.FAKE_CODEX_DEAF;
if (stubborn) {
  if (env.FAKE_CODEX_STUBBORN) process.on('SIGTERM', () => {});
  spawn(process.execPath, ['-e', "setTimeout(() => require('fs').writeFileSync(process.argv[1], 'alive'), Number(process.argv[2]))", stubborn, env.FAKE_CODEX_STUBBORN ? '2500' : '6000'],
    { stdio: 'ignore', detached: true, windowsHide: true });
}

let listed = 0;
const answers = {
  'windowsSandbox/readiness': () => ({ status: env.FAKE_CODEX_READINESS ?? 'ready' }),
  initialize: () => ({ userAgent: 'conflab/0.179.0', codexHome: env.CODEX_HOME }),
  'skills/list': ({ cwds }) => ({ data: [{ cwd: cwds[0], skills: json(listed++ && env.FAKE_CODEX_LATE_SKILLS ? 'FAKE_CODEX_LATE_SKILLS' : 'FAKE_CODEX_SKILLS', []), errors: [] }] }),
  'config/read': () => ({
    config: lay(structuredClone(config), json('FAKE_CODEX_CONFIG', {})), origins: {},
    layers: [{ name: { type: 'sessionFlags' }, version: '1', config }, ...json('FAKE_CODEX_LAYERS', [])],
  }),
  'model/list': () => JSON.parse(fs.readFileSync(path.join(dir, 'model-list.json'), 'utf8')),
  'thread/start': (p) => threadAnswer(p, threadId = env.FAKE_CODEX_THREAD_ID ?? crypto.randomUUID()),
  'thread/resume': (p) => (env.FAKE_CODEX_NO_RESUME ? null : threadAnswer(p, threadId = p.threadId)),
  'thread/backgroundTerminals/clean': () => ({}),
};

async function handle(m) {
  log({ got: m });
  if (m.method === undefined) {
    questions.get(m.id)?.(m);
    return;
  }
  if (m.id === undefined || m.method === env.FAKE_CODEX_SILENT) return;
  if (env.FAKE_CODEX_DIE === 'start' && /^thread\//.test(m.method)) {
    process.stderr.write('boom at the start\n', () => process.exit(3));
    return;
  }
  if (typeof m.params?.cwd === 'string') cwd = m.params.cwd;
  outside ||= !!(env.FAKE_OUTSIDE || env.FAKE_CODEX_STOPS) && m.params?.isolatedDynamicTools === true;
  token = Object.entries(m.params?.config ?? {}).find(([k]) => k.endsWith('bearer_token'))?.[1] ?? token;
  const rows = replay(m.method);
  if (rows) {
    for (const row of rows) {
      const msg = JSON.parse(JSON.stringify(row).replaceAll('/work/project', JSON.stringify(cwd).slice(1, -1)));
      if (msg.method === undefined) msg.id = m.id;
      if (msg.result?.thread) {
        threadId = msg.result.thread.id;
        lay(msg.result, lay({ modelProvider: config.model_provider, sandbox: limits() }, json('FAKE_CODEX_THREAD', {})));
      }
      print(msg);
    }
    return;
  }
  if (m.method === 'turn/start') {
    turnId = crypto.randomUUID();
    print({ id: m.id, result: { turn: { id: turnId, status: 'inProgress' } } });
    turn(m.params.input);
  } else if (m.method === 'turn/interrupt') {
    if (stubborn) return;
    print({ id: m.id, result: {} });
    const id = turnId;
    turnId = null;
    stopCommand();
    tell('turn/completed', { threadId, turn: { id, items: [], status: 'interrupted', error: null } });
  } else {
    const result = answers[m.method]?.(m.params);
    print(result ? { id: m.id, result } : { id: m.id, error: { code: -32600, message: `no rollout found for ${m.method}` } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
for await (const s of process.stdin) {
  buf += s;
  const lines = buf.split('\n');
  buf = lines.pop();
  for (const l of lines) if (l.trim()) await handle(JSON.parse(l));
}
log({ event: 'end' });
if (stubborn) setInterval(() => {}, 1 << 30);
else out.then(() => process.exit(0));
