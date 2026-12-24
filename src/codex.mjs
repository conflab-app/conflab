// Finds and runs OpenAI's Codex (`codex app-server`) for a person who uses ChatGPT, and turns what
// it reports into the events and the one result that runClaude gives (src/claude.mjs).
//
// Codex runs with a home folder of Conflab's own, so nothing under ~/.codex is read or written, and
// inside a sandbox: only the project can be written, private folders are closed, and on Windows the network is off.
// Searching the web and opening a page is no command: OpenAI's service does it (learn.chatgpt.com/docs/web-search).
// What is in force is read back before the prompt is sent; a run that differs is ended without it.
//
// The ChatGPT token goes to Codex in one message on its standard input. OpenAI's page has it in a
// variable (developers.openai.com/siwc/token-sharing-open-source/codex-app-server), but on macOS a
// command inside the sandbox can read the environment its parent process was started with
// (sysctl KERN_PROCARGS2, seen with Codex 0.179.0), whatever shell_environment_policy leaves out.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { cleanEnv } from './claude.mjs';
import { containRun } from './contain.mjs';
import { programPath } from './git.mjs';
import { gitFolders } from './git-settings.mjs';
import { descendants, endLeftovers } from './leftovers.mjs';
import { privateFiles } from './private-files.mjs';
import { createTrail, dropFinalNote } from './trail.mjs';
import {
  defaultProbe, envValue, parseSummary, withoutSummaryLine, readAnswer, readFailed, EXIT_GRACE_MS, UUID_RE, startProgram, running, killTree,
  homes, withRealPaths, errorText, personalNames, createCleaner, shortPath, hasSummary,
} from './tool-run.mjs';
import { watchFiles } from './turn-files.mjs';

const APP_URL = 'https://chatgpt.com/download';
const CLI_URL = 'https://learn.chatgpt.com/docs/codex/cli';
const IN_APP = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';

export async function findCodex({ env = process.env, platform = process.platform, probe } = {}) {
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const check = probe ?? defaultProbe(platform);
  const shim = () => new ConflabError('codex-cmd-shim',
    `Conflab needs the Codex program itself, not the npm command. Install the ChatGPT app: ${APP_URL}`);

  if (env.CONFLAB_CODEX) {
    const p = P.resolve(env.CONFLAB_CODEX);
    const kind = await check(p);
    // A .mjs or .js file is run with node, so it need not be executable itself.
    if (kind === 'none' || (kind === 'file' && !/\.(mjs|js)$/i.test(p))) {
      throw new ConflabError('codex-not-found', `CONFLAB_CODEX points at ${p}, which is not a program that can be run.`);
    }
    // Node cannot start a .cmd or .bat file without a shell.
    if (win && /\.(cmd|bat)$/i.test(p)) throw shim();
    return p;
  }

  const name = win ? 'codex.exe' : 'codex';
  // Where npm install -g puts the program that its codex.cmd starts, with the same options (codex-cli/bin/codex.js, 0.179.0).
  const ofNpm = (dir) => [['x64', 'x86_64'], ['arm64', 'aarch64']].flatMap(([cpu, triple]) => [['@openai', 'codex', 'node_modules'], []]
    .map((nested) => P.join(dir, 'node_modules', ...nested, '@openai', `codex-win32-${cpu}`, 'vendor', `${triple}-pc-windows-msvc`, 'bin', name)));
  let sawShim = false;
  const dirs = (envValue(env, 'PATH', platform) ?? '').split(P.delimiter)
    .map((d) => (win ? d.replace(/^"(.*)"$/, '$1') : d))
    .filter((d) => P.isAbsolute(d));   // a relative one means the folder Conflab was started in: a project's
  for (const dir of dirs) {
    const candidate = P.resolve(dir, name);
    if (await check(candidate) === 'exe') return candidate;
    if (win && await check(P.join(dir, 'codex.cmd')) !== 'none') {
      for (const p of ofNpm(dir)) if (await check(p) === 'exe') return p;
      sawShim = true;
    }
  }
  const home = win ? envValue(env, 'USERPROFILE', platform) : env.HOME;
  const local = win ? envValue(env, 'LOCALAPPDATA', platform) : null;
  const others = [
    home && P.join(home, '.local', 'bin', name),
    local && P.join(local, 'Programs', 'OpenAI', 'Codex', 'bin', name),
    // The Codex inside the ChatGPT app.
    !win && IN_APP,
    !win && home && P.join(home, IN_APP),
  ];
  for (const p of others) if (p && await check(p) === 'exe') return p;
  if (sawShim) throw shim();
  // No page of OpenAI's says where the ChatGPT app for Windows keeps its Codex, or that others may start it.
  throw new ConflabError('codex-not-found', win ? `Codex was not found. Install it as OpenAI's page says, under "Windows": ${CLI_URL}` : `Codex was not found. It comes with the ChatGPT app: ${APP_URL}`);
}

// What ChatGPT is told about its sandbox, after the standing instructions (claude.mjs): what is refused
// there, so that it says so instead of trying again and again.
export const sandboxNote = (platform = process.platform) => [
  ...(platform === 'win32' ? [
    'Your commands run in a sandbox on this person\'s computer. Refused to them: the network (downloads, installs, web',
    'requests), opening or listening on a port, making a Git repository in this project, and writing to .git, to the',
    'project\'s Git hooks or anywhere outside this project. Your own web search is no command: it works.',
  ] : [
    'You can search the web, and your commands can use the network: install packages, download, start a local server.',
    'They run in a sandbox on this person\'s computer. Refused to them: private folders, making a Git repository in this',
    'project, and writing to .git, to the project\'s Git hooks or anywhere outside this project, so nothing can be',
    'installed for the whole computer (npm install -g, brew). The network is reached through the proxy that the environment',
    'names. If npm ends with "reading \'protocol\'", put NODE_USE_ENV_PROXY= before the command.',
  ]),
  'Commands you leave running are ended with your reply.',
  'Do not try to get around the sandbox. Say what you could not do, and which command the person can run for it.',
  '',
].join('\n');

// --- what Codex is allowed --------------------------------------------------

const PROVIDER = 'openai_chatgpt_plan';
const PROFILE = 'conflab';
const TOKEN_KEY = `model_providers.${PROVIDER}.experimental_bearer_token`;
const OFF = ['hooks', 'plugins', 'apps', 'memories', 'goals', 'image_generation', 'browser_use', 'computer_use'];

const real = (p) => {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
};

// The folders Codex could take settings from: the project, by its real path (Codex does not match
// a path through a link), and for a worktree the repository it belongs to, whose trust it inherits.
export function projectFolders(root) {
  const project = real(root);
  try {
    const dotGit = path.join(project, '.git');
    if (!fs.statSync(dotGit).isFile()) return [project];
    const gitDir = path.resolve(project, fs.readFileSync(dotGit, 'utf8').match(/^gitdir: (.+)$/m)[1]);
    const common = real(path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()));
    return [project, path.basename(common) === '.git' ? path.dirname(common) : common];
  } catch {
    return [project];
  }
}

// more: rules of this run (contain.mjs).
function filesystem(home, env, roots, more) {
  const git = gitFolders(roots[0]);
  const open = git ? [git.own, git.common] : [];
  return { ':root': 'read', ...privateFiles({ home, env, open }), ...more, ':slash_tmp': 'deny', ':tmpdir': 'deny' };
}

// The whole internet, and ports of this computer, through Codex's own proxy. Without the proxy a command could also
// use every socket file there is: Docker's and the SSH agent's, which would do for it what the sandbox does not let it.
const NETWORK = { enabled: true, allow_local_binding: true, domains: { '*': 'allow' } };

// The folder npm keeps its downloads in for one run, or null: npm then installs nothing, the rest works. npx wants to
// read the folders above it, which the closed temp folder does not allow, so it is among the person's other caches.
const CACHE = 'conflab-npm-';
const DAY = 24 * 60 * 60 * 1000;
async function cacheFolder(env) {
  for (const dir of [env.HOME && path.join(env.HOME, ...(process.platform === 'darwin' ? ['Library', 'Caches'] : ['.cache'])), os.tmpdir()]) {
    try {
      const at = real(dir);
      if (/[*?[\]]/.test(at)) continue;                // a pattern, to Codex
      // Of a run that Conflab did not see the end of.
      for (const name of await fs.promises.readdir(at)) {
        const old = path.join(at, name);
        if (name.startsWith(CACHE) && Date.now() - (await fs.promises.lstat(old)).mtimeMs > DAY) await removeCache(old);
      }
      return await fs.promises.mkdtemp(path.join(at, CACHE));
    } catch { /* the next one */ }
  }
  return null;
}
async function removeCache(dir) {
  const rm = () => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  // A folder in it that nobody may write in keeps its files.
  const open = async (at) => {
    await fs.promises.chmod(at, 0o700);
    for (const e of await fs.promises.readdir(at, { withFileTypes: true })) if (e.isDirectory()) await open(path.join(at, e.name));
  };
  await rm().catch(() => open(dir).then(rm)).catch(() => {});
}

// A value as TOML on one line. A JSON string is a TOML string; the keys of a table are quoted.
function toml(v) {
  if (Array.isArray(v)) return `[${v.map(toml).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}=${toml(x)}`).join(',')}}`;
  return JSON.stringify(v);
}

// roots: projectFolders(). home: Conflab's own ChatGPT folder, closed to every command. files: more file
// rules, of this run. cache: the one folder outside the project that its commands may write in.
// -> { args, differs(threadAnswer, configAnswer) }: the options that set the limits, and whether
// what Codex then says is in force is anything else.
export function codexSettings({ roots, home, env = process.env, files = {}, cache = null, baseUrl = 'https://api.openai.com/v1', platform = process.platform }) {
  // For commands. On Windows what the sandbox holds back was only ever checked without it (windows-tries.mjs).
  const online = platform !== 'win32';
  const settings = {
    model_provider: PROVIDER,
    [`model_providers.${PROVIDER}`]: {
      name: 'ChatGPT plan', base_url: baseUrl, wire_api: 'responses', requires_openai_auth: false, supports_websockets: false,
      supports_standalone_web_search: true,
    },
    // Codex saves trust for a folder it may write in, and a trusted project's .codex folder can
    // start programs outside the sandbox.
    projects: Object.fromEntries(roots.map((r) => [r, { trust_level: 'untrusted' }])),
    default_permissions: PROFILE,
    // The parent, ":workspace", makes the project writable, without its .git, .codex and .agents.
    permissions: { [PROFILE]: { extends: ':workspace', filesystem: { ...filesystem(home, env, roots, files), ...(cache ? { [cache]: 'write' } : {}) }, network: online ? NETWORK : { enabled: false } } },
    approval_policy: 'never',
    web_search: 'live',
    project_doc_max_bytes: 0,
    'skills.include_instructions': false,
    'agents.enabled': false,
    ...(online ? { 'features.network_proxy': true } : {}),
    mcp_servers: {},
    notify: [],
    'analytics.enabled': false,
    check_for_update_on_startup: false,
    // Windows' own sandbox (MXC), where there is one. Without it Codex runs no command here. "windows.sandbox" would
    // choose it too, but then Codex calls it ready on any Windows (0.179.0).
    ...(platform === 'win32' ? { 'features.prefer_mxc': true } : {}),
  };
  const args = [
    ...Object.entries(settings).flatMap(([k, v]) => ['-c', `${k}=${toml(v)}`]),
    ...OFF.flatMap((f) => ['--disable', f]),
  ];

  const differs = (thread, answer) => {
    const sandbox = thread?.sandbox;
    const limited = thread?.approvalPolicy === 'never' && thread.modelProvider === PROVIDER
      && thread.activePermissionProfile?.id === PROFILE && thread.activePermissionProfile.extends === ':workspace'
      && sandbox?.type === 'workspaceWrite' && sandbox.networkAccess === online && same(sandbox.writableRoots, cache ? [cache] : [])
      && sandbox.excludeSlashTmp === true && sandbox.excludeTmpdirEnvVar === true
      && thread.cwd === roots[0] && thread.runtimeWorkspaceRoots?.length === 1 && thread.runtimeWorkspaceRoots[0] === roots[0]
      && thread.instructionSources?.length === 0;
    if (!limited) return true;
    const config = answer?.config;
    const at = (key) => key.split('.').reduce((o, k) => o?.[k], config);
    // Other projects may be listed; these must be untrusted. The rest is exactly as it was set.
    const { projects, ...exact } = settings;
    if (!config || Object.keys(projects).some((r) => config.projects?.[r]?.trust_level !== 'untrusted')) return true;
    if (platform === 'win32' && !unset(config.windows?.sandbox)) return true;   // one of the others
    if (Object.entries(exact).some(([k, v]) => !same(at(k), v)) || OFF.some((f) => at(`features.${f}`) !== false)) return true;
    return !Array.isArray(answer.layers) || answer.layers.some((l) => l?.name?.type === 'project' && !l.disabledReason);
  };
  return { args, differs };
}

// Codex fills a table up with every setting it knows, unset ones as null or false: those do not count.
const unset = (v) => v === null || v === undefined || v === false
  || (typeof v === 'object' && Object.values(v).every(unset));
function same(have, want) {
  if (want === null || typeof want !== 'object') return have === want;
  if (unset(want)) return unset(have);
  if (have === null || typeof have !== 'object') return false;
  return Object.entries(want).every(([k, v]) => same(have[k], v)) && Object.entries(have).every(([k, v]) => k in want || unset(v));
}

// --- the program --------------------------------------------------------------

let codexStarted = 0;
// How many times this process has started codex, as claudeStats() for claude.
export function codexStats() {
  return { started: codexStarted };
}

// cleanEnv takes out what a Claude run must not see. A Codex run also gets nothing of OpenAI's, of
// another Codex's, or of the person's Claude sign-in.
const PRIVATE_ENV = /^(OPENAI|CODEX|ANTHROPIC|CLAUDE)/i;

// Starts `codex app-server` and speaks its protocol: a JSON message per line. onMessage gets what
// is not an answer to a request. mark: the run's (contain.mjs).
function startCodex(codexPath, { args, cwd, env, home, mark, onMessage }) {
  const codexHome = path.join(home, 'codex');
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  codexStarted += 1;
  const given = Object.fromEntries(Object.entries(cleanEnv(env)).filter(([k]) => !PRIVATE_ENV.test(k)));
  // Codex starts git itself, outside the sandbox: never one from the project.
  const pathName = Object.keys(given).find((k) => k.toUpperCase() === 'PATH');
  if (pathName) given[pathName] = programPath(given[pathName]);
  const child = startProgram(codexPath, ['app-server', '--listen', 'stdio://', ...args], {
    cwd, env: { ...given, CODEX_HOME: codexHome, ...(mark ? { CONFLAB_RUN: mark } : {}) },
  });
  const waiting = new Map();
  let id = 0;
  const write = (msg) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify(msg)}\n`); };
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (s) => {
    const lines = (buf + s).split('\n');
    buf = lines.pop();
    for (const line of lines) {
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (!msg || typeof msg !== 'object') continue;
      if (typeof msg.method === 'string') onMessage?.(msg);
      else {
        waiting.get(msg.id)?.(msg);
        waiting.delete(msg.id);
      }
    }
  });
  child.stdin.on('error', () => {}); // Codex may end before reading everything
  return {
    child,
    write,
    // -> the answer { result } or { error }. Never settles when Codex ends first.
    request: (method, params) => new Promise((resolve) => {
      waiting.set(++id, resolve);
      write({ id, method, params });
    }),
  };
}

const CLIENT = { name: 'conflab', title: 'Conflab', version: '1' };
async function introduce(codex) {
  await codex.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true } });
  codex.write({ method: 'initialized' });
}

// Whether Windows' own sandbox is there, asked before every run. Codex must have been started with
// features.prefer_mxc: it then says "ready" only where Windows really has it (0.179.0).
const askSandbox = async (codex) => (await codex.request('windowsSandbox/readiness')).result?.status ?? 'no answer';
const hasSandbox = async (codex) => await askSandbox(codex) === 'ready';

// The same for the check of a computer. -> Codex's word for it, or null when it did not answer.
export async function readiness({ codexPath, home, env = process.env, timeoutMs, signal }) {
  fs.mkdirSync(home, { recursive: true });
  const codex = startCodex(codexPath, { args: ['-c', 'features.prefer_mxc=true'], cwd: home, env, home });
  const { child } = codex;
  child.stderr.resume();
  const ended = new Promise((resolve) => { child.on('close', resolve); child.on('error', resolve); });
  const stopped = new Promise((resolve) => { signal?.addEventListener('abort', resolve, { once: true }); });
  try {
    return await soon(Promise.race([introduce(codex).then(() => askSandbox(codex)), ended.then(() => null), stopped.then(() => null)]), timeoutMs) ?? null;
  } finally {
    child.stdin.end();
    await soon(ended, TERM_AFTER_MS);
    if (running(child)) await endByForce(child, env);
    await soon(ended, EXIT_GRACE_MS);
  }
}

// Codex puts each command in a group of its own, so ending Codex's group by force would leave them running.
async function endByForce(child, env) {
  const below = await descendants(child.pid);
  if (!running(child)) return;
  killTree(child, 'SIGKILL', env);
  await endLeftovers(null, below);
}

const TERM_AFTER_MS = 1500;    // after its input ended, when Codex is told to stop
const KILL_AFTER_MS = 5000;    // and when it is ended by force
const START_TIMEOUT_MS = 30000;
const UNREACHABLE_MS = 180000; // how long OpenAI may be out of reach in a turn (its text says 3 minutes)
const ANSWER_MS = 1000;        // how long a stop waits for each answer
const NOT_SURE = 'ChatGPT could not be limited to this project, so Conflab stopped it.';
const CHANGED = 'The project\'s files changed while ChatGPT was starting, so Conflab did not send the prompt. Send it again.';
const NOT_SIGNED_IN = 'ChatGPT is not signed in. Sign in with ChatGPT again.';
// Of Codex's sandboxes on Windows only Windows' own (mxc) is used, and only on a computer where the check
// passed (windows-check.mjs): "unelevated" runs no command under Conflab's rules, and "elevated" lets ChatGPT
// end the person's programs (test/windows/protection.mjs).
const NO_SANDBOX = 'Windows did not give ChatGPT the sandbox that keeps it inside your project, so Conflab sent nothing. Restart Windows and try again, or use Claude.';
export const NOT_CHECKED = 'Conflab has to check this computer before ChatGPT can be used on it. Use Claude until then.';
// Why nothing of ChatGPT is started on this computer, or null. Asked wherever Codex would be started with a text.
export const refusedHere = (platform = process.platform, checked = false) => (platform === 'win32' && checked !== true ? NOT_CHECKED : null);

const soon = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((r) => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer));
};

// The models a person can pick, as Codex lists them. It is a catalogue: whether the plan has one
// shows only when it is used. [] when Codex does not answer: then only its default can be used.
// Codex has no token here, and given OpenAI's address it asks there again and again before it falls
// back on the list it carries (0.179.0). So it is given an address where nothing answers.
export async function codexModels({ codexPath, home, env = process.env, timeoutMs = 15000 }) {
  const baseUrl = 'http://127.0.0.1:9/v1';
  let codex = null;
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    codex = startCodex(codexPath, { args: codexSettings({ roots: [real(home)], home, env, baseUrl }).args, cwd: home, env, home });
    const closed = new Promise((r) => { codex.child.on('close', r); codex.child.on('error', r); });
    const answer = await soon(Promise.race([closed.then(() => null), introduce(codex).then(() => codex.request('model/list', { limit: 100 }))]), timeoutMs);
    codex.child.stdin.end();
    await soon(closed, TERM_AFTER_MS);
    if (running(codex.child)) await endByForce(codex.child, env);
    return (answer?.result?.data ?? []).filter((m) => typeof m?.model === 'string' && m.hidden !== true)
      .map((m) => ({ id: m.model, name: typeof m.displayName === 'string' ? m.displayName : m.model, isDefault: m.isDefault === true }));
  } catch {
    return [];
  }
}

// For a run without a project (outside-chat.mjs).
export { PROVIDER, TOKEN_KEY, TERM_AFTER_MS, toml, same, startCodex, introduce, hasSandbox, NO_SANDBOX, endByForce, soon, problem, outOfReach };

// --- reading what it reports ------------------------------------------------

// The words of a POSIX command line, or null when it is not one that can be read.
function shellWords(line) {
  const words = [];
  let word = null;
  for (const m of line.matchAll(/'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])|(\s+)|([^\s'"\\]+)|([\s\S])/g)) {
    const [, single, double, escaped, space, plain, odd] = m;
    if (odd !== undefined) return null;
    if (space !== undefined) {
      if (word !== null) words.push(word);
      word = null;
    } else word = (word ?? '') + (single ?? double?.replace(/\\([$`"\\\n])/g, '$1') ?? escaped ?? plain);
  }
  return word === null ? words : [...words, word];
}

// Codex reports `/bin/zsh -lc '<command>'`; what was meant is the command.
function commandOf(item) {
  const line = typeof item.command === 'string' ? item.command : '';
  const words = shellWords(line);
  if (words?.length === 3 && /(^|[\\/])\w*sh(\.exe)?$/i.test(words[0]) && /^-(l?c|command)$/i.test(words[1])) return words[2];
  const [only, more] = Array.isArray(item.commandActions) ? item.commandActions : [];
  return !more && typeof only?.command === 'string' ? only.command : line;
}

// How each question to the client is answered: always no.
const DECLINE = {
  'item/commandExecution/requestApproval': { decision: 'decline' },
  'item/fileChange/requestApproval': { decision: 'decline' },
  'item/permissions/requestApproval': { permissions: {} },
  'mcpServer/elicitation/request': { action: 'decline', content: null },
  'item/tool/requestUserInput': { answers: {} },
  applyPatchApproval: { decision: 'denied' },
  execCommandApproval: { decision: 'denied' },
};

// What went wrong, from Codex's TurnError. codexErrorInfo is a word, or an object with the HTTP
// status of the model service: null in there when no answer came at all.
const NO_MORE = ['usageLimitExceeded', 'rateLimitExceeded'];
const httpStatus = (error) => {
  const info = error?.codexErrorInfo;
  return info && typeof info === 'object' ? Object.values(info)[0]?.httpStatusCode : undefined;
};
const outOfReach = (error) => httpStatus(error) === null;
// What the shared log says instead: how someone signs in, what their plan is and what is left of it is
// not for the others, and neither are Codex's own words. The detail stays on the person's own page.
const NOT_RUN_HERE = 'ChatGPT could not run on this computer.';
const LIMIT_HERE = 'ChatGPT reached a usage limit on this computer.';
const NOT_REACHED = 'OpenAI could not be reached, so ChatGPT stopped.';
export const ENDED_EARLY = 'ChatGPT stopped before it was done.';
const notReached = (how) => `OpenAI could not be reached${how} this turn. Anything done until then is saved. `
  + 'Check the internet connection, then send the next prompt.';
// Codex's own words are for people who know it: a plain sentence goes first.
const OPENAI_TROUBLE = 'OpenAI had a problem. Try again in a few minutes.';
const withDetails = (raw, plain = 'ChatGPT stopped with an error.') => (raw ? `${plain} Details: ${raw}` : plain);
function problem(error) {
  const info = error?.codexErrorInfo;
  const status = httpStatus(error);
  if (status === 401 || info === 'unauthorized') {
    return { error: 'OpenAI did not accept the sign-in. Sign in with ChatGPT again.', sharedError: NOT_RUN_HERE, errorCode: 'not-signed-in' };
  }
  if (status === 403) {
    return { error: 'OpenAI does not let Conflab use the plan of this ChatGPT account. Use another account, or ask whoever manages this one '
      + '(at work or school, say) to allow Conflab.', sharedError: NOT_RUN_HERE, errorCode: 'plan-refused' };
  }
  if (outOfReach(error)) return { error: notReached(', so Conflab ended'), sharedError: NOT_REACHED, errorCode: null };
  // Codex's own words for these offer a dearer plan.
  if (status === 429 || NO_MORE.includes(info)) {
    return { error: 'ChatGPT takes no more prompts from you for now: too many at once, or the limit of your plan. Try again later.', sharedError: LIMIT_HERE, errorCode: 'usage-limit' };
  }
  // Without the address and the request numbers that follow.
  const raw = String(error?.message ?? '').replace(/, url: [\s\S]*$/, '').trim();
  const theirs = status >= 500 || ['serverOverloaded', 'internalServerError'].includes(info);
  return { error: withDetails(raw, theirs ? OPENAI_TROUBLE : undefined), sharedError: NOT_RUN_HERE, errorCode: null };
}

// As runClaude: -> { done, stop, send, endInput }, the same events, the same result.
// getToken: async () => the ChatGPT access token. home: Conflab's own ChatGPT folder; Codex's home
// is the folder "codex" in it. instructions: the text of the standing instructions. images: paths
// of pictures given with the prompt; send(text, { images }) for a run started with holdStdin.
// With holdStdin Codex is started and its limits are checked, and the model is asked nothing until
// send(). checked: this Windows computer passed the check (windows-check.mjs); without it nothing is started
// there. closed: more file rules, and onStart(Codex's process): for that check. baseUrl, platform and the times are
// for tests.
//
// Nothing ChatGPT made may reach git before contain.mjs has looked at it: `done` settles after that look,
// however the run ended. The rules for it are made before Codex is started.
export function runCodex(options) {
  let run = null;
  let given = null;               // what came before there was a run
  let over = false;
  const refused = (error, errorCode, sharedError = error && NOT_RUN_HERE) => ({
    ok: false, text: '', summary: '', actions: [], denials: [], error, sharedError, errorCode, sessionId: null, apiKeySource: null, initSeen: false,
    stopped: given === 'stop', reachedModel: false, trail: [],
  });
  const done = (async () => {
    const never = refusedHere(options.platform, options.checked);
    if (never) {
      over = true;
      return refused(never, 'no-sandbox');
    }
    let guard;
    try { guard = await containRun({ root: options.root }); } catch (err) {
      over = true;
      if (err instanceof ConflabError) return refused(err.message, err.code);
      return refused(NOT_SURE, 'sandbox-not-sure', NOT_SURE);
    }
    if (given === 'stop' || given === 'end') {
      over = true;
      await guard.after({ ran: false });
      return refused(null, null);
    }
    let result;
    const seen = new Map();
    // npm installs nothing without a cache it can write, and the home folder is not for ChatGPT to write in. One per
    // run: what a run leaves in it could end up in the next install, of another project too.
    let cache = null;
    try {
      if ((options.platform ?? process.platform) !== 'win32') cache = await cacheFolder(options.env ?? process.env);
      run = startRun(options, guard, cache, (list) => { for (const p of list) seen.set(`${p.pid} ${p.started ?? p.from}`, p); });
      if (given) run.send(...given);
      result = await run.done;
    } finally {
      over = true;
      const { note, own, left } = await guard.after({ ran: result ? result.reachedModel : !!run, seen: [...seen.values()] });
      if (cache && !left) await removeCache(cache);   // left: something of the run may still be writing in it
      if (result && note) {
        if (result.stopped) result.trail = [...result.trail, { k: 'note', text: note }];
        else result.text = [result.text, note].filter(Boolean).join('\n\n');
      }
      if (result && own) result.own = own;
      // beforeHeld: how the run itself ended, for when the folder is free again.
      if (result && left) {
        const { ok, error, sharedError, errorCode } = result;
        Object.assign(result, { ok: false, error: left, sharedError: NOT_RUN_HERE, errorCode: 'folder-held', beforeHeld: { ok, error, sharedError, errorCode } });
      }
    }
    return result;
  })();
  return {
    done,
    stop() {
      if (run) run.stop();
      else given = 'stop';
    },
    // For a run started with holdStdin: gives it the prompt, once. -> false, giving nothing, when Codex
    // has ended (or is being ended) by then.
    send(text, more = {}) {
      if (run) return run.send(text, more);
      if (over || given || !options.holdStdin) return false;
      given = [text, more];
      return true;
    },
    // For a run started with holdStdin that is given nothing: ends it, once.
    endInput() {
      if (run) run.endInput();
      else if (options.holdStdin) given ??= 'end';
    },
  };
}

// guard: containRun(). note(processes): what was below Codex.
function startRun({
  codexPath, root, home, getToken, instructions, resumeId = null, model = null, stdin, images = [], onEvent, env = process.env,
  personal = personalNames(), shared = [], holdStdin = false, baseUrl, startTimeoutMs = START_TIMEOUT_MS, killAfterMs = KILL_AFTER_MS,
  unreachableMs = UNREACHABLE_MS, platform = process.platform, closed = {}, onStart,
}, guard, cache, note) {
  const roots = projectFolders(root);
  const { args, differs } = codexSettings({ roots, home, env, files: { ...guard.rules, ...closed }, cache, baseUrl, platform });
  let token = null;
  const { clean, label, tidy } = createCleaner({
    root, env, personal, shared, mask: (s) => (token ? s.replaceAll(token, '<secret>') : s),
  });
  const files = watchFiles(tidy.root);
  const emit = (e) => { try { onEvent?.(e); } catch {} };
  const trail = createTrail({
    cleanOut: clean,
    onChange: (index, item) => emit({ type: 'trail', index, item }),
    onDrop: (items) => emit({ type: 'trail', items }),
  });

  let threadId = null;
  let turnId = null;
  let turnSent = false;
  let turnOver = null;            // Codex's turn, once it is over
  let ready = false;              // the limits in force have been read back
  let failure = null;             // { error, sharedError, errorCode }: why Conflab, or Codex, ended the run
  let stopped = false;
  let retryShowing = false;
  let compacted = false;
  let prompt = holdStdin ? null : { text: stdin ?? '', images };
  const texts = [];               // [{ text, final }]
  const seen = new Map();         // item id -> its labels
  const actions = [];             // [{ label, ids: [] }]
  const denied = new Map();       // id -> label, in order seen
  const stderr = [];

  const codex = startCodex(codexPath, { args, cwd: roots[0], env: cache ? { ...env, npm_config_cache: cache } : env, home, mark: guard.mark, onMessage: handle });
  const { child, request, write } = codex;
  onStart?.(child);
  child.stderr.on('data', (b) => stderr.push(b));

  const labelsOf = (item) => {
    if (item.type === 'commandExecution') return [label('Bash', { command: commandOf(item) })];
    if (item.type === 'fileChange') {
      return (item.changes ?? []).filter((c) => typeof c?.path === 'string').map((c) => {
        if (c.kind?.type === 'delete') return clean(`Deleted ${shortPath(c.path, tidy.root)}`);
        return label(c.kind?.type === 'add' ? 'Write' : 'Edit', { file_path: c.path });
      });
    }
    if (item.type === 'imageView') return [label('Read', { file_path: item.path })];
    if (item.type === 'webSearch') {
      const { type, url, query, queries } = item.action ?? {};
      if (type === 'openPage') return url ? [label('WebFetch', { url })] : [];
      const words = queries?.join(', ') || item.query || query;
      if (words && type !== 'findInPage') return [label('WebSearch', { query: words })];
      // A result opened by its number, or a link in a page: Codex does not say which page.
      return type === 'other' ? ['Opened a page from the search results'] : [];
    }
    if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') return [label(String(item.tool), {})];
    return [];
  };
  // A file change can hold several files: each is a step of its own.
  const stepIds = (id) => (seen.get(id) ?? []).map((_, i) => `${id}:${i}`);

  function step(item) {
    if (seen.has(item.id)) return;
    const labels = labelsOf(item);
    if (item.type === 'webSearch' && !labels.length) return;   // what it looks for comes when it is done
    seen.set(item.id, labels);
    if (item.type === 'commandExecution') files.command(item.id);
    // A file that is moved has a new name, too.
    if (item.type === 'fileChange') files.edit(item.id, (item.changes ?? []).flatMap((c) => [c?.path, c?.kind?.move_path]).filter((p) => typeof p === 'string' && p));
    seen.get(item.id).forEach((l, i) => {
      const id = `${item.id}:${i}`;
      trail.step(id, l, { output: item.type === 'commandExecution' });
      const last = actions.at(-1);
      if (last?.label === l) last.ids.push(id);
      else {
        actions.push({ label: l, ids: [id] });
        emit({ type: 'action', label: l });
      }
    });
  }
  function deny(id, l) {
    if (denied.has(id)) return;
    denied.set(id, l);
    trail.denied(id);
    emit({ type: 'denied', label: l });
  }

  function handle(msg) {
    const { method, params } = msg;
    if (msg.id !== undefined) {
      const result = DECLINE[method];
      write(result ? { id: msg.id, result } : { id: msg.id, error: { code: -32601, message: 'Conflab does not do this.' } });
      if (!result) return;
      const ids = stepIds(params?.itemId);
      if (ids.length) ids.forEach((id, i) => deny(id, seen.get(params.itemId)[i]));
      else deny(`question-${msg.id}`, label(params?.command ? 'Bash' : 'a permission request', { command: params?.command }));
      return;
    }
    if (!turnSent || turnOver || failure || params?.threadId !== threadId) return;
    if (method === 'turn/started') turnId ??= params.turn?.id;
    if ((params.turnId ?? params.turn?.id) !== turnId) return;
    if (method.startsWith('item/')) answered();
    if (retryShowing && method.startsWith('item/')) {
      retryShowing = false;
      emit({ type: 'status', text: '' });
    }
    const item = params.item;
    // Codex shortened its own conversation.
    if (item?.type === 'contextCompaction') { compacted = true; return; }
    if (method === 'item/started') step(item);
    else if (method === 'item/completed' && item.type === 'agentMessage') {
      if (typeof item.text !== 'string' || !item.text.trim()) return;
      // Kept as written, for the SUMMARY line to be found in; shared only cleaned.
      texts.push({ text: item.text, final: item.phase === 'final_answer' });
      const text = clean(item.text);
      if (!text) return;
      emit({ type: 'text', text });
      trail.note(withoutSummaryLine(text));
    } else if (method === 'item/completed') {
      step(item);
      files.over(item.id, { failed: item.status === 'failed', refused: item.status === 'declined' });
      for (const [i, id] of stepIds(item.id).entries()) {
        if (item.status === 'declined') deny(id, seen.get(item.id)[i]);
        trail.result(id, item.aggregatedOutput ?? '', item.status === 'failed');
      }
    } else if (method === 'error' && params.willRetry) {
      const why = problem(params.error);
      // More tries cannot help: the account and the token are the same. A limit can be one of a moment.
      if (why.errorCode && why.errorCode !== 'usage-limit') { fail(why.error, why.errorCode); return; }
      retryShowing = true;
      if (outOfReach(params.error)) {
        // Codex waits for the network without end.
        giveUp ??= setTimeout(() => fail(notReached(' for 3 minutes, so Conflab ended'), null, NOT_REACHED), unreachableMs);
        emit({ type: 'status', text: 'OpenAI cannot be reached. Trying again.' });
        return;
      }
      answered();
      const count = /(\d+)\/(\d+)/.exec(params.error?.message ?? '');
      emit({ type: 'status', text: `ChatGPT is busy. Trying again${count ? ` (${count[1]} of ${count[2]})` : ''}.` });
    } else if (method === 'turn/completed') {
      turnOver = params.turn;
      endTurn();
      shutdown();
    }
  }

  let giveUp = null;              // runs while nothing comes from OpenAI
  function answered() {
    clearTimeout(giveUp);
    giveUp = null;
  }

  let endTurn;
  const turnEnded = new Promise((resolve) => { endTurn = resolve; });

  // sharedError: for the log. The neutral one unless said otherwise.
  function fail(error, errorCode = null, sharedError = NOT_RUN_HERE) {
    if (failure || turnOver || stopped) return;
    failure = { error, sharedError, errorCode };
    shutdown();
  }

  // Ends the turn, then the commands still running (Codex keeps them after an interrupt), then
  // Codex, by ending its input. One that does not listen is ended with everything below it.
  let ending = false;
  let startTimer = null;
  async function shutdown() {
    if (ending) return;
    ending = true;
    clearTimeout(startTimer);
    answered();
    // What runs below Codex is listed each time before Codex can end: then its commands belong to nobody.
    const list = async () => note(await descendants(child.pid));
    const force = setTimeout(async () => {
      await list();
      killTree(child, 'SIGKILL', env);
    }, killAfterMs);
    exited.then(() => clearTimeout(force));
    if (turnSent && !turnOver) {
      await soon(turnStarted, ANSWER_MS);
      request('turn/interrupt', { threadId, turnId });
      await soon(turnEnded, ANSWER_MS);
    }
    if (turnSent) await soon(request('thread/backgroundTerminals/clean', { threadId }), ANSWER_MS);
    if (turnSent) await list();
    child.stdin.end();
    // Nothing of the person's was asked for yet, so there is nothing to wait for.
    if (failure && !turnSent) killTree(child, 'SIGTERM', env);
    else {
      const term = setTimeout(async () => {
        await list();
        killTree(child, 'SIGTERM', env);
      }, TERM_AFTER_MS);
      exited.then(() => clearTimeout(term));
    }
  }

  let asking = false;
  const skills = new Set();       // the paths of those that are switched off
  let markStarted;
  const turnStarted = new Promise((resolve) => { markStarted = resolve; });
  // Once both are there: a Codex whose limits are known, and the prompt.
  async function ask() {
    if (!ready || !prompt || turnSent || ending || asking) return;
    asking = true;
    // A held prompt can wait for long. What the limits were made for must still be all there is.
    const [again, more] = await Promise.all([request('skills/list', { cwds: [roots[0]], forceReload: true }), guard.changed()]);
    const now = again.result?.data?.flatMap((d) => d.skills);
    if (ending) return;
    if (!now) { fail(NOT_SURE, 'sandbox-not-sure', NOT_SURE); return; }
    if (more || now.some((s) => !skills.has(s.path))) { fail(CHANGED, 'project-changed'); return; }
    await guard.begin();
    if (ending) return;
    turnSent = true;
    const { result, error } = await request('turn/start', {
      threadId, input: [{ type: 'text', text: prompt.text.toWellFormed() }, ...prompt.images.map((p) => ({ type: 'localImage', path: p }))],
    });
    if (error) fail(withDetails(errorText(error.message, clean) || 'Codex did not take the prompt.'));
    else turnId ??= result?.turn?.id;
    markStarted();
  }

  async function prepare() {
    const [found, given] = await Promise.all([
      introduce(codex).then(async () => {
        if (platform === 'win32' && !await hasSandbox(codex)) fail(NO_SANDBOX, 'no-sandbox');
        return request('skills/list', { cwds: [roots[0]] });
      }),
      // Its own words only when they are meant for people.
      Promise.resolve().then(getToken).then((t) => {
        // Only now is it Codex alone that is waited for: a new token comes from OpenAI, over the
        // network, and the person may first have to let Conflab at the key store.
        if (!ending) startTimer = setTimeout(() => fail('Codex did not answer in time.', null, 'Codex did not answer in time.'), startTimeoutMs);
        return t;
      }, (err) => {
        if (err instanceof ConflabError) fail(err.message, err.code, err.code === 'chatgpt-offline' ? NOT_REACHED : NOT_RUN_HERE);
        else fail(NOT_SIGNED_IN, 'not-signed-in');
      }),
    ]);
    if (ending) return;
    if (typeof given !== 'string' || !given) { fail(NOT_SIGNED_IN, 'not-signed-in'); return; }
    token = given;
    // A skill can be called by name from a prompt even when none is offered to the model.
    const all = found.result?.data?.flatMap((d) => d.skills);
    if (!all) { fail(NOT_SURE, 'sandbox-not-sure', NOT_SURE); return; }
    for (const { path: p } of all) skills.add(p);
    const { result: thread, error } = await request(resumeId ? 'thread/resume' : 'thread/start', {
      ...(resumeId ? { threadId: resumeId } : {}),
      cwd: roots[0], permissions: PROFILE, approvalPolicy: 'never', developerInstructions: instructions,
      ...(model ? { model } : {}),
      config: { 'skills.config': [...skills].map((p) => ({ path: p, enabled: false })), [TOKEN_KEY]: token },
    });
    if (ending) return;
    if (resumeId && (error || thread?.thread?.id !== resumeId)) { fail('Codex could not go on with this conversation.'); return; }
    if (error) { fail(withDetails(errorText(error.message, clean) || 'Codex did not start a conversation.')); return; }
    const inForce = await request('config/read', { cwd: roots[0], includeLayers: true });
    if (ending) return;
    if (typeof thread?.thread?.id !== 'string' || differs(thread, inForce.result)) { fail(NOT_SURE, 'sandbox-not-sure', NOT_SURE); return; }
    threadId = thread.thread.id;
    ready = true;
    clearTimeout(startTimer);
    // 'none', as Claude Code says it: no API key, so the person's own plan.
    emit({ type: 'init', apiKeySource: 'none' });
    askSafely();
  }
  // When the prompt could not be written down as sent, it is not sent.
  function askSafely() { ask().catch(() => fail(NOT_SURE, 'sandbox-not-sure', NOT_SURE)); }

  function build(exitCode, spawnError) {
    const notSure = failure?.errorCode === 'sandbox-not-sure';
    const last = texts.findLast((t) => t.final) ?? texts.at(-1);
    const ok = !stopped && !failure && turnOver?.status === 'completed';
    const said = (list) => list.map((t) => t.text);
    const { text, summary, ...list } = ok ? readAnswer(last?.text ?? '', said(texts.filter((t) => t !== last)), clean) : readFailed(said(texts), clean);
    let error = null;
    let sharedError = null;         // for the log: always there when `error` is
    let errorCode = null;
    if (!ok && !stopped) {
      sharedError = NOT_RUN_HERE;
      if (spawnError) error = sharedError = `Codex could not be started (${spawnError.code ?? 'unknown error'}).`;
      else if (failure) ({ error, sharedError, errorCode } = failure);
      else if (turnOver?.status === 'failed') ({ error, sharedError, errorCode } = problem(turnOver.error));
      else if (turnOver) error = sharedError = ENDED_EARLY;
      else error = withDetails(Buffer.concat(stderr).toString('utf8').trim() || `Codex stopped unexpectedly (exit ${exitCode}).`);
      error = errorText(error, clean);
    }
    return {
      ok, text, summary, title: ok && hasSummary(last?.text ?? '') ? summary : '', ...files.result(), ...list, compacted,
      actions: actions.filter((a) => !a.ids.every((id) => denied.has(id))).map((a) => a.label).slice(0, 50),
      denials: [...denied.values()], error, sharedError, errorCode,
      sessionId: UUID_RE.test(threadId ?? '') ? threadId : null,
      apiKeySource: ready ? 'none' : null, initSeen: ready, stopped, reachedModel: turnSent,
      trail: notSure ? [] : ok ? dropFinalNote(trail.items(), list.whole ?? text, (t) => parseSummary(t, clean).text) : trail.items(),
    };
  }

  let settle;
  let settled = false;
  const from = Date.now();       // of a process that has just been started, so a little late
  let markExited;
  const exited = new Promise((resolve) => { markExited = resolve; });
  const done = new Promise((resolve) => { settle = resolve; });
  const finish = (exitCode, spawnError) => {
    if (settled) return;
    settled = true;
    clearTimeout(startTimer);
    answered();
    markExited();
    settle(build(exitCode, spawnError));
  };
  child.on('error', (e) => { if (child.pid === undefined) finish(null, e); });
  // As in runClaude: once it has exited, wait only a short while for pipes held by something else.
  child.on('exit', (code, signal) => {
    markExited();
    if (process.platform === 'win32') note([{ pid: child.pid, from, to: Date.now() }]);     // leftovers.mjs
    const grace = setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
    }, EXIT_GRACE_MS);
    child.on('close', () => clearTimeout(grace));
  });
  child.on('close', (code, signal) => finish(code ?? signal));

  prepare().catch(() => fail(NOT_SURE, 'sandbox-not-sure', NOT_SURE));

  function stop() {
    // Already over, already stopping, or already being ended for a problem.
    if (settled || stopped || failure || turnOver || !running(child)) return;
    stopped = true;
    shutdown();
  }

  // For a run started with holdStdin: gives it the prompt, once. -> false, giving nothing, when
  // Codex has ended (or is being ended) by then.
  function send(text, { images: pictures = [] } = {}) {
    if (prompt || settled || ending || !running(child)) return false;
    prompt = { text, images: pictures };
    askSafely();
    return true;
  }

  // For a run started with holdStdin that is given nothing: ends it, once.
  function endInput() {
    if (!prompt) shutdown();
  }

  return { done, stop, send, endInput };
}
