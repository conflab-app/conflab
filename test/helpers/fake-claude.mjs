// Stand-in for the claude program, run with node. Reads the prompt from standard
// input and answers in stream-json, steered by [[directives]] near the end of it.
// When standard input holds the shared conversation (composeStdin's header), only the
// new prompt after it counts: directives quoted in the history are not obeyed.
// It never calls process.exit, so everything it printed reaches the pipe on every
// system before it ends (FAKE_CLAUDE_EXIT_ONCE and FAKE_CLAUDE_STDIN_WAIT_MS, which print
// nothing on stdout, are the exceptions).
// With --input-format stream-json (a held start, Engine.holdStart) its input is one JSON line,
// a user message; the prompt is that message's text. Otherwise its input is the prompt itself.
// [[run <command> | <output>]] prints a note, a Bash command and its output, before the gate.
// [[runfail <command> | <output>]] is the same with the output marked as an error.
// [[say <text>]] prints a note on its own, after any [[run]], before the gate.
// [[many <n>]] prints n items after those, before the gate: the note "Note <i>" for an even i,
// for an odd one the Bash command "echo <i>" printing "out <i>".
// [[write <file> <text>]] writes a file with the Write tool; [[cmdwrite <file> <text>]] and
// [[cmdrm <file>]] write or delete one by a Bash command; [[cmdmv <file> <to>]] moves a file or a folder.
// [[sh <command>]] and [[shbg <command>]] really run one after those, the second in the background; then
// [[after <file> <text>]] writes a file with the Write tool.
// [[compact]] says that it shortened its own conversation, as Claude Code does.
// [[decide <lines>]] puts those lines ('\n' written out is a line break) right above the SUMMARY line, and the
// last message then has both, as the real one's does.
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const format = argv.includes('--input-format') ? argv[argv.indexOf('--input-format') + 1] : 'text';

// FAKE_CLAUDE_TIMES=<file>: a line when it starts, when its standard input has ended, and on
// SIGTERM when it is told to stop ('term') and when it then ends ('exit'):
// { event, pid, auth, format, at } (at: ms since 1970), so a test can see when Claude was
// started, with which input format, when it was given the prompt, and when it was ended.
// 'stdin-end' also has `bytes`, how much input came: 0 when its input was ended with nothing.
// A run's 'start' also has `head`: the working folder's .git/HEAD as it found it (the branch
// it started on), null when there is none.
// FAKE_CLAUDE_TERM_DELAY_MS: how long it takes to end after a SIGTERM (default 0).
// FAKE_CLAUDE_STUBBORN=1: a run (not `auth status`) ignores SIGTERM, and an input ended with
// nothing in it, and goes on until it is killed outright.
const mark = (event, more = {}) => {
  if (!process.env.FAKE_CLAUDE_TIMES) return;
  fs.appendFileSync(process.env.FAKE_CLAUDE_TIMES,
    JSON.stringify({ event, pid: process.pid, auth: argv[0] === 'auth', format, at: Date.now(), ...more }) + '\n');
};
const headHere = () => {
  try {
    return fs.readFileSync(path.join(process.cwd(), '.git', 'HEAD'), 'utf8').trim();
  } catch {
    return null;
  }
};
mark('start', argv[0] === 'auth' ? {} : { head: headHere() });
const stubborn = process.env.FAKE_CLAUDE_STUBBORN === '1' && argv[0] !== 'auth';
let ignoreTerm = false;
if (stubborn) process.on('SIGTERM', () => mark('term'));
else if (process.env.FAKE_CLAUDE_TIMES) {
  process.on('SIGTERM', () => {
    if (ignoreTerm) return;
    mark('term');
    const end = () => {
      mark('exit');
      process.removeAllListeners('SIGTERM');
      process.kill(process.pid, 'SIGTERM');
    };
    const delay = Number(process.env.FAKE_CLAUDE_TERM_DELAY_MS ?? 0);
    if (delay > 0) setTimeout(end, delay);
    else end();
  });
}
// FAKE_CLAUDE_EXIT_ONCE=<file>: the first run (not `auth status`) to find no such file makes it
// and ends at once with code 3, reading nothing and printing nothing; later runs go on as usual.
if (process.env.FAKE_CLAUDE_EXIT_ONCE && argv[0] !== 'auth') {
  try {
    fs.writeFileSync(process.env.FAKE_CLAUDE_EXIT_ONCE, '', { flag: 'wx' });
    process.exit(3);
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
  }
}

// FAKE_CLAUDE_STDIN_WAIT_MS=<n>: like the real one with text input, it gives up when no input
// came within n ms: two lines on stderr, nothing on stdout, exit code 1. Not with stream-json.
const chunks = [];
const waitMs = format === 'stream-json' ? 0 : Number(process.env.FAKE_CLAUDE_STDIN_WAIT_MS ?? 0);
const giveUp = waitMs > 0 && argv[0] !== 'auth' ? setTimeout(() => {
  fs.writeSync(2, 'Warning: no stdin data received in 3s, proceeding without it.\n');
  fs.writeSync(2, 'Error: Input must be provided either through stdin or as a prompt argument when using --print\n');
  process.exit(1);
}, waitMs) : null;
for await (const c of process.stdin) {
  clearTimeout(giveUp);
  chunks.push(c);
}
clearTimeout(giveUp);
const received = Buffer.concat(chunks).toString('utf8');
mark('stdin-end', { bytes: chunks.reduce((n, c) => n + c.length, 0) });
if (stubborn && received === '') await new Promise(() => setInterval(() => {}, 1 << 30));
// stream-json: one newline-terminated JSON line, {type:'user', message:{role:'user', content}}.
// Anything else ends it as a bad input does (exit 1, nothing on stdout).
let stdin = received;
if (format === 'stream-json' && argv[0] !== 'auth') {
  let msg = null;
  const lines = received.split('\n');
  try { msg = lines.length === 2 && lines[1] === '' ? JSON.parse(lines[0]) : null; } catch {}
  if (msg?.type !== 'user' || msg.message?.role !== 'user' || typeof msg.message.content !== 'string'
      || msg.parent_tool_use_id !== null) {
    fs.writeSync(2, 'Error: bad stream-json input\n');
    mark('exit');
    process.exit(1);
  }
  stdin = msg.message.content;
}
// FAKE_CLAUDE_DIE_ONCE=<file>: the first run (not `auth status`) to find no such file makes it
// and, once given its input, ends with code 1 before its first line, printing nothing and
// logging nothing (FAKE_CLAUDE_LOG).
// FAKE_CLAUDE_DIE=1: every such run does.
if (argv[0] !== 'auth' && (process.env.FAKE_CLAUDE_DIE === '1' || (process.env.FAKE_CLAUDE_DIE_ONCE && (() => {
  try {
    fs.writeFileSync(process.env.FAKE_CLAUDE_DIE_ONCE, '', { flag: 'wx' });
    return true;
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    return false;
  }
})()))) {
  process.exit(1);
}

// The new prompt: after the first line that is exactly '---' and the 'New prompt from …:'
// line under it, when stdin starts with the shared-conversation header; else all of stdin.
const HEADER = /^(This is the shared conversation so far in|What was decided and what was ruled out in|The list of decisions|Your last entr|Not added to the list)/;
function newPrompt(text) {
  if (!HEADER.test(text)) return text;
  const lines = text.split('\n');
  const rule = lines.indexOf('---');
  if (rule < 0) return text;
  let i = rule + 1;
  while (i < lines.length && lines[i] === '') i++;
  if (i < lines.length && lines[i].startsWith('New prompt from ')) i++;
  return lines.slice(i).join('\n');
}
const tail = newPrompt(stdin).slice(-2000);

// FAKE_CLAUDE_GATE=<file>: before it answers (or refuses a resume), waits until that file exists.
async function gate() {
  const file = process.env.FAKE_CLAUDE_GATE;
  if (!file) return;
  while (!fs.existsSync(file)) await sleep(20);
}

function argAfter(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

if (process.env.FAKE_CLAUDE_LOG) {
  let systemPrompt = null;
  try { systemPrompt = fs.readFileSync(argAfter('--append-system-prompt-file'), 'utf8'); } catch {}
  fs.appendFileSync(process.env.FAKE_CLAUDE_LOG,
    JSON.stringify({ argv, stdin, inputFormat: format, received, cwd: process.cwd(), systemPrompt,
      keyVars: Object.keys(process.env).filter((k) => /^anthropic_(api_key|auth_token)$/i.test(k)).sort(),
      // every sign-in related name it can see, so tests can check what was removed and what kept
      authVars: Object.keys(process.env)
        .filter((k) => /^(anthropic_|claude_code_|claude_config_dir$|aws_bearer_token_bedrock$)/i.test(k)).sort(),
    }) + '\n');
}

// [[ignoreterm]] anywhere in the prompt: a polite SIGTERM is ignored, only a hard kill works.
if (tail.includes('[[ignoreterm]]')) {
  ignoreTerm = true;
  process.on('SIGTERM', () => {});
}

const resumeId = argv.includes('--resume') ? argAfter('--resume') : null;

const print = (event) => process.stdout.write(JSON.stringify(event) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toolUse = (block) => print({
  type: 'assistant', parent_tool_use_id: null, session_id,
  message: { role: 'assistant', content: [{ type: 'tool_use', ...block }] },
});
const say = (text, parent = null) => print({
  type: 'assistant', parent_tool_use_id: parent, session_id,
  message: { role: 'assistant', content: [{ type: 'text', text }] },
});

let session_id;
if (argv[0] === 'auth' && argv[1] === 'status') {
  // `claude auth status`: waits FAKE_CLAUDE_AUTH_SLEEP ms, prints FAKE_CLAUDE_AUTH as it is,
  // exits with FAKE_CLAUDE_AUTH_EXIT. FAKE_CLAUDE_AUTH_KILLED=1: it is ended by a signal instead.
  if (process.env.FAKE_CLAUDE_AUTH_SLEEP) await sleep(Number(process.env.FAKE_CLAUDE_AUTH_SLEEP));
  if (process.env.FAKE_CLAUDE_AUTH_KILLED === '1') {
    process.kill(process.pid, 'SIGKILL');
    await new Promise(() => setInterval(() => {}, 1 << 30));
  }
  // FAKE_CLAUDE_AUTH_FILE=<file>: what that file holds is printed, once it is there, with the
  // exit code that goes with it.
  const now = process.env.FAKE_CLAUDE_AUTH_FILE && fs.existsSync(process.env.FAKE_CLAUDE_AUTH_FILE)
    ? fs.readFileSync(process.env.FAKE_CLAUDE_AUTH_FILE, 'utf8') : null;
  process.stdout.write((now ?? process.env.FAKE_CLAUDE_AUTH ?? '{"authMethod":"claude.ai"}') + '\n');
  process.exitCode = now !== null ? Number(/"none"/.test(now)) : Number(process.env.FAKE_CLAUDE_AUTH_EXIT ?? 0);
} else if (argv[0] === 'auth' && argv[1] === 'login') {
  // `claude auth login`: prints an address with a secret in it, on both outputs, opens no browser,
  // and waits for the file FAKE_CLAUDE_LOGIN, whose text is its exit code.
  const address = 'https://claude.example/oauth/authorize?code_challenge=LOGIN-SECRET&state=LOGIN-SECRET';
  process.stdout.write(`Opening browser to sign in…\nIf the browser didn't open, visit: ${address}\nPaste code here if prompted > `);
  process.stderr.write(`${address}\n`);
  while (!process.env.FAKE_CLAUDE_LOGIN || !fs.existsSync(process.env.FAKE_CLAUDE_LOGIN)) await sleep(20);
  process.exitCode = Number(fs.readFileSync(process.env.FAKE_CLAUDE_LOGIN, 'utf8') || 0);
} else if (process.env.FAKE_CLAUDE_RAW) {
  // Raw mode: writes the bytes of the file FAKE_CLAUDE_RAW to stdout as they are, in pieces of
  // FAKE_CLAUDE_CHUNK bytes (default: all at once) with a short pause between, then exits
  // with FAKE_CLAUDE_EXIT (default 0). For testing how output split anywhere is read.
  const bytes = fs.readFileSync(process.env.FAKE_CLAUDE_RAW);
  const size = Number(process.env.FAKE_CLAUDE_CHUNK ?? bytes.length) || bytes.length;
  for (let i = 0; i < bytes.length; i += size) {
    await new Promise((r) => process.stdout.write(bytes.subarray(i, i + size), r));
    if (size < bytes.length) await sleep(2);
  }
  process.exitCode = Number(process.env.FAKE_CLAUDE_EXIT ?? 0);
} else if (process.env.FAKE_OUTSIDE && argv.includes('--no-session-persistence')) {
  // FAKE_OUTSIDE=<answer>: what a run that reads an outside chat says, once FAKE_OUTSIDE_GATE=<file> is there.
  // Every other run goes on as it does without.
  const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  say({ type: 'system', subtype: 'init', apiKeySource: 'none', permissionMode: 'dontAsk', tools: [], mcp_servers: [] });
  while (process.env.FAKE_OUTSIDE_GATE && !fs.existsSync(process.env.FAKE_OUTSIDE_GATE)) await sleep(20);
  say({ type: 'result', subtype: 'success', is_error: false, session_id: crypto.randomUUID(), result: process.env.FAKE_OUTSIDE });
} else if (process.env.FAKE_CLAUDE_REFUSE_RESUME && resumeId !== null) {
  // FAKE_CLAUDE_REFUSE_RESUME=1 gives the standard text; any other value is used as the text.
  const v = process.env.FAKE_CLAUDE_REFUSE_RESUME;
  await gate();
  process.stderr.write((v === '1' ? 'This session belongs to another account.' : v) + '\n');
  process.exitCode = 1;
} else {
  session_id = resumeId ?? crypto.randomUUID();
  await main();
}

async function main() {
  const has = (name) => tail.includes(`[[${name}]]`);
  // [[apikey <source>]] reports an API key in use, then takes a moment as if starting up.
  // FAKE_CLAUDE_KEY_SOURCE: what every init says instead of 'none', without the wait.
  // [[initnokey]] sends an init without apiKeySource; [[noinit]] sends no init at all.
  const key = tail.match(/\[\[apikey ([^\]]+)\]\]/);
  // [[permmode <mode>]] reports that permission mode on the init, then takes a moment too.
  const mode = tail.match(/\[\[permmode ([^\]]+)\]\]/);
  if (!has('noinit')) {
    const init = { type: 'system', subtype: 'init', session_id, cwd: process.cwd(), apiKeySource: key ? key[1] : process.env.FAKE_CLAUDE_KEY_SOURCE ?? 'none', tools: ['Bash'], mcp_servers: [] };
    if (has('initnokey')) delete init.apiKeySource;
    if (mode) init.permissionMode = mode[1];
    print(init);
  }
  if (key || mode) await sleep(1500);
  // FAKE_CLAUDE_GRANDCHILD=<file>: starts a program of its own that does not hold the pipes
  // and writes "alive" to that file after 1500 ms unless it has been ended by then.
  if (process.env.FAKE_CLAUDE_GRANDCHILD) {
    spawn(process.execPath, ['-e', "setTimeout(() => require('fs').writeFileSync(process.argv[1], 'alive'), 1500)",
      process.env.FAKE_CLAUDE_GRANDCHILD], { stdio: 'ignore', windowsHide: true });
  }
  const permission_denials = [];

  if (has('deny')) {
    const input = { command: 'curl https://example.com' };
    toolUse({ id: 'toolu_deny1', name: 'Bash', input });
    print({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 'toolu_deny1', message: 'denied', session_id });
    permission_denials.push({ tool_name: 'Bash', tool_use_id: 'toolu_deny1', tool_input: input });
  }
  if (has('denyquiet')) {
    const input = { command: 'npm publish' };
    toolUse({ id: 'toolu_deny2', name: 'Bash', input });
    permission_denials.push({ tool_name: 'Bash', tool_use_id: 'toolu_deny2', tool_input: input });
  }
  if (has('retry')) {
    print({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 10, error_status: 529, error: 'overloaded', session_id });
  }
  let n = 0;
  for (const m of tail.matchAll(/\[\[write (\S+) ([\s\S]*?)\]\]/g)) {
    const file = path.resolve(process.cwd(), m[1]);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, m[2]);
    const id = `toolu_write${++n}`;
    toolUse({ id, name: 'Write', input: { file_path: file } });
    print({ type: 'user', parent_tool_use_id: null, session_id,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '', is_error: false }] } });
  }
  // [[cmdwrite <file> <text>]] and [[cmdrm <file>]]: a file written or deleted by a Bash command
  // (as `npm install` or `rm` would), not by an edit tool.
  let b = 0;
  for (const m of tail.matchAll(/\[\[(cmdwrite|cmdrm|cmdmv) ([^\s\]]+)(?: ([\s\S]*?))?\]\]/g)) {
    const file = path.resolve(process.cwd(), m[2]);
    const id = `toolu_bash${++b}`;
    // As the real one: the command is told of before it runs, and its result after.
    toolUse({ id, name: 'Bash', input: { command: { cmdrm: `rm ${m[2]}`, cmdmv: `mv ${m[2]} ${m[3]}`, cmdwrite: `generate ${m[2]}` }[m[1]] } });
    if (m[1] === 'cmdrm') fs.rmSync(file, { force: true });
    else if (m[1] === 'cmdmv') {
      const to = path.resolve(process.cwd(), m[3]);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(file, to);
    }
    else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, m[3] ?? '');
    }
    print({ type: 'user', parent_tool_use_id: null, session_id,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '', is_error: false }] } });
  }
  // [[sh <command>]]: a Bash command that really runs. [[shbg <command>]]: with run_in_background, so its result
  // comes at once and it goes on.
  let q = 0;
  for (const m of tail.matchAll(/\[\[(sh|shbg) ([\s\S]*?)\]\]/g)) {
    const id = `toolu_sh${++q}`;
    toolUse({ id, name: 'Bash', input: { command: m[2], ...(m[1] === 'shbg' && { run_in_background: true }) } });
    if (m[1] === 'shbg') spawn('sh', ['-c', m[2]], { stdio: 'ignore', detached: true }).unref();
    const done = m[1] === 'sh' ? spawnSync('sh', ['-c', m[2]], { encoding: 'utf8' }) : { stdout: 'Command running in background', status: 0 };
    print({ type: 'user', parent_tool_use_id: null, session_id,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `${done.stdout ?? ''}${done.stderr ?? ''}`, is_error: done.status !== 0 }] } });
  }
  // [[after <file> <text>]]: the Write tool, after those commands.
  let late = 0;
  for (const m of tail.matchAll(/\[\[after (\S+) ([\s\S]*?)\]\]/g)) {
    const id = `toolu_after${++late}`;
    const file = path.resolve(process.cwd(), m[1]);
    toolUse({ id, name: 'Write', input: { file_path: file } });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, m[2]);
    print({ type: 'user', parent_tool_use_id: null, session_id,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '', is_error: false }] } });
  }
  // [[run <command> | <output>]]: a note, a Bash command and what it printed. [[runfail …]]
  // marks the result as an error. "\n" written out in <output> is a line break.
  let r = 0;
  for (const m of tail.matchAll(/\[\[(run|runfail) ([^|\]]*)\|([\s\S]*?)\]\]/g)) {
    const id = `toolu_run${++r}`;
    const command = m[2].trim();
    say(`About to run ${command}`);
    toolUse({ id, name: 'Bash', input: { command } });
    print({
      type: 'user', parent_tool_use_id: null, session_id,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: m[3].trim().replaceAll('\\n', '\n'), is_error: m[1] === 'runfail' }] },
    });
  }
  for (const m of tail.matchAll(/\[\[say ([^\]]*)\]\]/g)) say(m[1].trim());
  // [[synthetic <text>]]: a message of Claude Code's own, as it writes one about the sign-in.
  for (const m of tail.matchAll(/\[\[synthetic ([^\]]*)\]\]/g)) {
    print({ type: 'assistant', parent_tool_use_id: null, session_id,
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: m[1] }] } });
  }
  const many = tail.match(/\[\[many (\d+)\]\]/);
  for (let i = 0; i < Number(many?.[1] ?? 0); i++) {
    if (i % 2 === 0) { say(`Note ${i}`); continue; }
    const id = `toolu_many${i}`;
    toolUse({ id, name: 'Bash', input: { command: `echo ${i}` } });
    print({
      type: 'user', parent_tool_use_id: null, session_id,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `out ${i}`, is_error: false }] },
    });
  }
  const s = tail.match(/\[\[sleep (\d+)\]\]/);
  if (s) await sleep(Number(s[1]));
  await gate();

  if (has('crash')) {
    process.stderr.write('boom\n');
    process.exitCode = 3;
    return;
  }
  if (has('compact')) print({ type: 'system', subtype: 'compact_boundary', session_id, compact_metadata: { trigger: 'auto', pre_tokens: 150000 } });
  if (has('noise')) {
    print({ type: 'system', subtype: 'something_new', session_id });
    say('subagent talking', 'toolu_x');
  }

  const lastLine = stdin.split(/\r?\n/).filter((l) => l.trim() !== '').pop() ?? '';
  let reply = `Done: ${lastLine.slice(0, 60)}`;
  // [[whereami]]: the reply and the summary name the working folder and the home folder.
  const where = has('whereami');
  if (where) reply += `\nWorking in ${process.cwd()} (home ${os.homedir()})`;
  const decide = tail.match(/\[\[decide ([^\]]*)\]\]/);
  if (decide) reply += `\n${decide[1].replaceAll('\\n', '\n')}`;
  say(decide ? `${reply}\nSUMMARY: fake summary` : reply);
  // [[cost <usd>]]: the result's total_cost_usd, the conversation's whole total as Claude Code gives it.
  // FAKE_CLAUDE_COST: the same, for a test that looks for the number where the prompt also is.
  const spent = tail.match(/\[\[cost ([\d.]+)\]\]/);
  const usd = spent?.[1] ?? process.env.FAKE_CLAUDE_COST;
  const cost = usd ? { total_cost_usd: Number(usd) } : {};
  const failWith = tail.match(/\[\[failwith ([^\]]*)\]\]/);
  if (has('fail') || failWith) {
    const text = failWith ? failWith[1] : (where ? `Something went wrong in ${process.cwd()}` : 'Something went wrong');
    print({ type: 'result', subtype: 'error_during_execution', is_error: true, result: text, session_id, permission_denials, ...cost });
    process.exitCode = 1;
    return;
  }
  // [[summary <text>]]: what the SUMMARY line says.
  const summary = where ? `worked in ${process.cwd()}` : tail.match(/\[\[summary ([^\n]*?)\]\]/)?.[1] ?? 'fake summary';
  const result = has('nosummary') ? reply : `${reply}\nSUMMARY: ${summary}`;
  print({ type: 'result', subtype: 'success', is_error: false, result, session_id, permission_denials, ...cost });
}
