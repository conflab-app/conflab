// This person's own settings for this clone. Never shared: the file lives in the clone's
// git folder (<git dir>/conflab/local.json), next to the private data worktrees.
// It is the only place the AI's own conversation id (sessions[id].claude.sessionId, or
// sessions[id].chatgpt.sessionId) is kept.
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { toolOf } from './ai.mjs';
import { ConflabError } from './errors.mjs';
import { git, gitDir, isSha } from './git.mjs';
import { isValidId, personId } from './ids.mjs';
import { LIMITS } from './decisions.mjs';
import { CLAUDE_PAY, DEFAULT_ALLOWED_TOOLS, MODELS } from './claude.mjs';

const TAKEOVER_AFTER_MS = 120000;
const POLL_MS = 4000;
const POLL_MIN_MS = 1000;
// How many replies of a session keep what they cost, and why they failed.
const COSTS_KEPT = 200;
const ERROR_KEPT = 2000;

export async function localPath(root) {
  return path.join(await gitDir(root), 'conflab', 'local.json');
}

// This clone's own copy of Conflab, as its prompts name it (a log entry's `origin`): random,
// never made from anything about the computer, the person or the folder.
const COPY = /^[0-9a-f]{12}$/;
const newCopy = () => crypto.randomBytes(6).toString('hex');

const MODEL_ID = /^[\w.:/-]{1,100}$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v, fallback) => (Number.isFinite(v) && v >= 0 ? v : fallback);

function cleanMe(me) {
  if (!isObject(me) || !isValidId(me.id) || typeof me.name !== 'string' || !me.name.trim()) return null;
  return { id: me.id, name: me.name };
}

// Claude Code's own conversation. `pay` ('api', left out for a subscription) is how it is paid for,
// `totalUsd` what it had cost by its last reply, when that is known.
function cleanClaude(c) {
  if (!isObject(c) || !Number.isInteger(c.stint) || typeof c.sessionId !== 'string' || !c.sessionId) return null;
  const paid = c.pay === 'api' ? { pay: 'api', ...(count(c.totalUsd, null) === null ? {} : { totalUsd: c.totalUsd }) } : {};
  return { stint: c.stint, sessionId: c.sessionId, ...paid, ...cleanTold(c) };
}

const LEFT_MAX = 2000;

// `told`: the number of the last change to the Decisions list that this conversation knows. Without it,
// it is told the list again. `own`: the numbers of the entries it wrote last, and `left`: a sentence about
// those that were not added, until it was told them.
function cleanTold({ told, own, left }) {
  const upTo = (n, max) => Number.isInteger(n) && n >= 1 && n <= max;
  const more = typeof left === 'string' && left && left.length <= LEFT_MAX ? { left } : {};
  if (!upTo(told, Infinity)) return more;
  return { told, ...(Array.isArray(own) && own.length && own.length <= LIMITS.perAnswer && own.every((n) => upTo(n, told)) ? { own } : {}), ...more };
}

// Codex's own conversation: only there after a reply of ChatGPT. `account`: which of the person's
// accounts it ran on (the sign-in's own key for it, never a name).
function cleanChatgpt(c) {
  if (!isObject(c) || !Number.isInteger(c.stint) || typeof c.sessionId !== 'string' || !c.sessionId) return {};
  const account = typeof c.account === 'string' && c.account ? { account: c.account } : {};
  return { chatgpt: { stint: c.stint, sessionId: c.sessionId, ...account, ...cleanTold(c) } };
}

// What my own replies cost in US dollars, by their number in the log: Claude Code's estimate. It is
// kept here only, never on the data branch. Only there once a reply was paid with an API account.
function cleanCosts(costs) {
  const kept = Object.entries(isObject(costs) ? costs : {})
    .filter(([seq, usd]) => /^[1-9]\d*$/.test(seq) && count(usd, null) !== null)
    .sort(([a], [b]) => a - b).slice(-COSTS_KEPT);
  return kept.length ? { costs: Object.fromEntries(kept) } : {};
}

// Why my own replies failed, as Claude Code said it here (the log has a neutral sentence): kept as
// the costs are.
function cleanErrors(errors) {
  const kept = Object.entries(isObject(errors) ? errors : {})
    .filter(([seq, text]) => /^[1-9]\d*$/.test(seq) && typeof text === 'string' && text)
    .sort(([a], [b]) => a - b).slice(-COSTS_KEPT).map(([seq, text]) => [seq, text.slice(0, ERROR_KEPT)]);
  return kept.length ? { errors: Object.fromEntries(kept) } : {};
}

// What the AI wrote in my turns that is kept on this computer: { seq: [{ file, by }] } (codesync.saveWork). Names only.
function cleanWroteKept(wrote) {
  const name = (x) => typeof x === 'string' && x;
  const kept = Object.entries(isObject(wrote) ? wrote : {})
    .map(([seq, list]) => [seq, (Array.isArray(list) ? list : []).filter((x) => isObject(x) && name(x.file) && name(x.by)).slice(0, 100).map(({ file, by }) => ({ file, by }))])
    .filter(([seq, list]) => /^[1-9]\d*$/.test(seq) && list.length).sort(([a], [b]) => a - b).slice(-20);
  return kept.length ? { wroteKept: Object.fromEntries(kept) } : {};
}

function cleanRecord(rec) {
  const r = isObject(rec) ? rec : {};
  // `taken`: a turn of mine in this stint was ended before its work was shared, and its files
  // may still be in the folder (the engine's controlTaken). Only there while it is so.
  const taken = isObject(r.taken) && Number.isInteger(r.taken.stint) ? { taken: { stint: r.taken.stint } } : {};
  const save = r.pendingCommit;
  // `outside`: what came in from outside Conflab when the save was put on top of it (the engine's
  // pushTurn), for the line a restart writes with it. Names and first lines only.
  const out = isObject(save?.outside) && Array.isArray(save.outside.commits)
    ? { outside: {
      commits: save.outside.commits.filter(isObject).slice(0, 5).map((c) => ({ name: String(c.name ?? ''), subject: String(c.subject ?? '') })),
      count: Number.isInteger(save.outside.count) ? save.outside.count : 0,
    } } : {};
  const pending = isObject(save) && isSha(save.sha) && isSha(save.base)
      && Number.isInteger(save.stint) && Number.isInteger(save.seq)
    ? { pendingCommit: { sha: save.sha, base: save.base, stint: save.stint, seq: save.seq, ...out } } : {};
  // `saving`: a save that began and is not noted yet (codesync.undoSave).
  const mark = (m) => isObject(m) && typeof m.path === 'string' && m.path && /^[0-7]{6}$/.test(m.mode) && isSha(m.blob);
  const saving = isObject(r.saving) && isSha(r.saving.since) && Number.isInteger(r.saving.at)
    ? { saving: { since: r.saving.since, at: r.saving.at, marks: (Array.isArray(r.saving.marks) ? r.saving.marks : []).filter(mark).map(({ path, mode, blob }) => ({ path, mode, blob })) } } : {};
  // `held`: the files a turn of that AI held back, to be asked about (the engine's saveTurn): names, a whole new
  // folder as "dir/". `moved`: [old name, new name] of those that were moved and changed.
  const names = isObject(r.held) && Array.isArray(r.held.files) ? r.held.files.filter((f) => typeof f === 'string' && f) : [];
  const moved = names.length && Array.isArray(r.held.moved) ? r.held.moved.filter((m) => Array.isArray(m) && m.length === 2 && m.every((f) => typeof f === 'string' && f)) : [];
  const held = names.length ? { held: { tool: toolOf(r.held.tool), files: names, ...(moved.length && { moved }) } } : {};
  // `me`: who I am in this session: maybe not who I am in the project (the engine's joinSession).
  const me = cleanMe(r.me);
  return {
    ...(me ? { me } : {}),
    lastSeenSeq: Number.isInteger(r.lastSeenSeq) && r.lastSeenSeq >= 0 ? r.lastSeenSeq : 0,
    claude: cleanClaude(r.claude), ...cleanChatgpt(r.chatgpt), ...taken, ...pending, ...saving, ...held, ...cleanCosts(r.costs), ...cleanErrors(r.errors), ...cleanWroteKept(r.wroteKept),
  };
}

// Session ids such as "constructor" or "tostring" are valid, so `sessions` has no prototype:
// a lookup never finds something inherited.
function cleanSessions(sessions) {
  const out = Object.create(null);
  if (!isObject(sessions)) return out;
  for (const [id, rec] of Object.entries(sessions)) {
    if (isValidId(id)) out[id] = cleanRecord(rec);
  }
  return out;
}

// Whether this project (`of`: its web address, never with a sign-in in it) could be read by anyone
// at the last answer, and what the person here said to it: `accepted` it, and was `told` that it
// turned public. Only a public project has either.
function cleanVisibility(v) {
  const of = isObject(v) && typeof v.of === 'string' && v.of ? v.of : null;
  const last = of && ['public', 'private'].includes(v.last) ? v.last : null;
  const known = last === 'public';
  return { of, last, accepted: known && v.accepted === true, told: known && v.told === true };
}

function withDefaults(disk) {
  const d = isObject(disk) ? disk : {};
  const tools = Array.isArray(d.allowedTools) && d.allowedTools.every((t) => typeof t === 'string')
    ? [...d.allowedTools]
    : [...DEFAULT_ALLOWED_TOOLS];
  return {
    version: 1,
    copy: typeof d.copy === 'string' && COPY.test(d.copy) ? d.copy : newCopy(),
    me: cleanMe(d.me),
    allowedTools: tools,
    takeoverAfterMs: count(d.takeoverAfterMs, TAKEOVER_AFTER_MS),
    pollMs: d.pollMs > 0 && Number.isFinite(d.pollMs) ? Math.max(POLL_MIN_MS, d.pollMs) : POLL_MS,
    // Whose prompts run here: this person's choice, for this project.
    tool: toolOf(d.tool),
    // ChatGPT's model, as Codex names it. It is only used while Codex lists it (chatgpt.mjs).
    chatgptModel: typeof d.chatgptModel === 'string' && MODEL_ID.test(d.chatgptModel) ? d.chatgptModel : null,
    // Only a name from the list ever reaches Claude's command line.
    model: MODELS.includes(d.model) ? d.model : null,
    // How this person pays for Claude in this project. By use only when they said so.
    claudePay: CLAUDE_PAY.includes(d.claudePay) ? d.claudePay : 'subscription',
    visibility: cleanVisibility(d.visibility),
    // Has read what working with others on one project means (the page's trust notice).
    trustTold: d.trustTold === true,
    sessions: cleanSessions(d.sessions),
  };
}

export async function loadLocal(root) {
  let disk = null;
  try {
    disk = JSON.parse(await fsp.readFile(await localPath(root), 'utf8'));
  } catch (err) {
    if (err?.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
  }
  return withDefaults(disk);
}

// Windows can refuse a rename for a moment while another program (a virus scanner, an
// indexer) has the file open.
export async function renameWithRetry(from, to) {
  for (let i = 0; ; i++) {
    try {
      return await fsp.rename(from, to);
    } catch (err) {
      if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err?.code)) throw err;
      await new Promise((r) => setTimeout(r, 20 * (i + 1)));
    }
  }
}

// Written to a temp file in the same folder, then renamed over the old one, so a crash
// never leaves half a file.
export async function saveLocal(root, local) {
  const file = await localPath(root);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const value = withDefaults(local);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
    await renameWithRetry(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// The record of session `id`, or a fresh default that is not stored.
export function sessionRecord(local, id) {
  const sessions = local?.sessions;
  if (sessions && Object.hasOwn(sessions, id)) return sessions[id];
  return { lastSeenSeq: 0, claude: null };
}

// The stored record of session `id`, made when missing.
export function ensureSessionRecord(local, id) {
  if (!isValidId(id)) throw new TypeError(`invalid id: ${JSON.stringify(id)}`);
  if (!local.sessions || Object.getPrototypeOf(local.sessions) !== null) {
    local.sessions = Object.assign(Object.create(null), local.sessions ?? {});
  }
  if (!Object.hasOwn(local.sessions, id)) local.sessions[id] = { lastSeenSeq: 0, claude: null };
  return local.sessions[id];
}

export async function resolveIdentity(root, nameOverride) {
  const local = await loadLocal(root);
  let name = typeof nameOverride === 'string' ? nameOverride.trim() : '';
  if (!name) name = local.me?.name ?? '';
  if (!name) {
    const r = await git(root, ['config', 'user.name'], { allowFail: true });
    name = r.code === 0 ? r.stdout.trim() : '';
  }
  if (!name) {
    throw new ConflabError('no-name', 'Conflab needs your name. Set it with git config user.name "Your Name", or start Conflab with --name "Your Name".');
  }
  // The id they had stays theirs: the sessions they are in know them by it.
  const me = { id: local.me?.name === name ? local.me.id : personId(name), name };
  // Records from before 0.5 do not say who I am in their session: whoever I was then.
  if (local.me) for (const rec of Object.values(local.sessions)) rec.me ??= local.me;
  local.me = me;
  await saveLocal(root, local);
  return me;
}
