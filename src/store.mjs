// The data branch `conflab-data/<id>`: the shared conversation and turn state.
// It lives in a private worktree inside the clone's git folder and is only ever
// changed by compare-and-swap: refresh, apply a change, push; retry if beaten.
import { known, OFFLINE, TOO_SLOW } from './git-words.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { isValidId, isValidOrigin } from './ids.mjs';
import {
  git, gitDir, hooksOffEnv, remoteSha, isRejectedPush, isRefLockRace, isOfflineError, GitError, isSha, knownCommits,
} from './git.mjs';
import { personRecord } from './colours.mjs';
import { LIMITS, cleanChange } from './decisions.mjs';
import { CHECK, cleanChecks } from './checks.mjs';
import { SUGGEST, cleanRecord } from './suggestions.mjs';

export const dataBranch = (id) => `conflab-data/${id}`;
export const codeBranch = (id) => `conflab/${id}`;

const remoteRef = (id) => `refs/remotes/origin/${dataBranch(id)}`;
const fetchSpec = (id) => `+refs/heads/${dataBranch(id)}:${remoteRef(id)}`;
const codeFetchSpec = (id) => `+refs/heads/${codeBranch(id)}:refs/remotes/origin/${codeBranch(id)}`;
const pushSpec = (id) => `HEAD:refs/heads/${dataBranch(id)}`;
const LOG_NAME = /^\d{6}$/;

// The number in session.json that this Conflab writes, and the highest it can read. It goes up only
// when an older Conflab would damage or misread the data: a field old versions ignore does not
// raise it. An older session is opened as it is, and keeps its number.
export const SESSION_VERSION = 1;
export const NEWER_CONFLAB = 'This session was made with a newer Conflab. Update Conflab to open it.';
export const newerConflab = () => new ConflabError('newer-conflab', NEWER_CONFLAB);
// `session`: session.json, or anything with its `version`. A number that is no integer, or missing,
// is read as before there was this check.
export const isNewer = (session) => Number.isInteger(session?.version) && session.version > SESSION_VERSION;

function checkId(id) {
  if (!isValidId(id)) throw new ConflabError('bad-input', 'Not a valid session id.', { id });
}

function offline(err) {
  return new ConflabError('offline', known(err.stderr) ?? OFFLINE, { stderr: err.stderr });
}

// A data worktree is <git dir>/conflab/data/<id>; Conflab's empty hooks folder is
// <git dir>/conflab/hooks.
const hooksDirOf = (dir) => path.join(dir, '..', '..', 'hooks');

// Data worktrees this process has found healthy (ensureWorktree) and has kept in step with origin
// since: the worktree checks are not repeated for them, and an optimistic update may start from
// what is on disk. Healthy promises two things: the links between the clone and the worktree were
// found intact, and the worktree holds exactly what was last fetched or pushed (no unpushed
// change). Any git failure in the folder forgets it, so the next call checks and repairs as on a
// first call; a fetch and reset after the checks makes it healthy again (refreshIn). In memory
// only, per process.
const healthy = new Set();
// The git folder of each clone root, as `rev-parse --absolute-git-dir` gave it; forgotten with
// the data worktrees on any git failure in one.
const gitDirs = new Map();
function forget(dir) {
  healthy.delete(dir);
  gitDirs.clear();
}

// Every git call that touches the data branch or its worktree goes through here.
// The clone's own hooks, commit signing and symbolic links never apply to it: the
// hooks folder is an empty one of Conflab's own, and links are checked out as plain
// files. Nor does automatic maintenance or gc, which a commit or a fetch would start: one more
// process each time, and a long one now and then, for a folder that stays small.
// Commits are made in the name of a Conflab person with a made-up address
// (`<id>@conflab.invalid`), because email addresses are never saved.
// `dir` is the data worktree; `cwd` defaults to it (the clone root for worktree
// add/remove/repair, prune, branch -D and the first fetch).
async function dgit(dir, args, { author, cwd = dir, ...opts } = {}) {
  const hooks = hooksDirOf(dir);
  await fsp.mkdir(hooks, { recursive: true });
  const who = author && isValidId(author.id) ? author : { id: 'conflab', name: 'Conflab' };
  // git refuses a name made only of <, > and line breaks, so those go.
  const name = String(who.name ?? '').replace(/[<>\r\n]/g, '').trim() || who.id;
  const email = `${who.id}@conflab.invalid`;
  try {
    return await git(cwd, [
      '-c', `core.hooksPath=${hooks}`,
      '-c', 'core.symlinks=false',
      '-c', 'core.fsmonitor=false',
      '-c', 'commit.gpgsign=false',
      '-c', 'push.gpgSign=false',
      '-c', 'maintenance.auto=false',
      '-c', 'gc.auto=0',
      ...args,
    ], {
      ...opts,
      env: {
        GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email,
        ...hooksOffEnv(),
        ...opts.env,
      },
    });
  } catch (err) {
    forget(dir);
    throw err;
  }
}

// Network failures of a git call that talks to origin become ConflabError('offline').
export async function asOffline(run) {
  try {
    return await run;
  } catch (err) {
    if (isOfflineError(err)) throw offline(err);
    throw err;
  }
}
const net = (dir, args, opts) => asOffline(dgit(dir, args, opts));

// As asOffline, but a command that ran out of time stays the GitError (err.timedOut): a start's
// push or a join's fetch may have done its work, and is told as a timeout, never as offline.
async function asOfflineOrTimedOut(run) {
  try {
    return await run;
  } catch (err) {
    if (err?.timedOut) throw err;
    if (isOfflineError(err)) throw offline(err);
    throw err;
  }
}

// Someone else's push got there first: a plain rejection, or the server losing a ref
// lock race when two pushes land at the same moment.
const lostRace = (err) => isRejectedPush(err) || isRefLockRace(err);

function badData(what) {
  return new ConflabError('bad-data', 'What GitHub has of this session is damaged, so Conflab cannot open it. The project\'s code is not touched. Start a new session, or join another one.', { what });
}

const toJson = (value) => JSON.stringify(value, null, 2) + '\n';

// Nothing on the data branch is trusted to be what its name says. Every read and
// write first looks at the path itself (lstat, never following a link): files must
// be regular files and the people/requests/log/decisions folders real folders.
const lstat = (p) => fsp.lstat(p).catch((err) => {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
  throw err;
});
const isRealDir = async (p) => (await lstat(p))?.isDirectory() === true;

// A real folder at `dir`, replacing a file or link that is in the way.
async function ensureRealDir(dir) {
  const st = await lstat(dir);
  if (st?.isDirectory()) return;
  if (st) await fsp.rm(dir, { force: true, recursive: true });
  await fsp.mkdir(dir);
}

// `file` is a direct child of a folder in the worktree. Whatever is at `file` (a
// link, a folder) is removed, not followed, and the new file is created fresh.
async function writeJson(file, value) {
  await ensureRealDir(path.dirname(file));
  await fsp.rm(file, { force: true, recursive: true });
  await fsp.writeFile(file, toJson(value), { encoding: 'utf8', flag: 'wx' });
}

async function removeFile(file) {
  if (!(await isRealDir(path.dirname(file)))) return;
  await fsp.rm(file, { force: true, recursive: true });
}

async function readJson(file) {
  if (!(await lstat(file))?.isFile()) return null;
  try {
    const value = JSON.parse(await fsp.readFile(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// [baseName, parsed] for each `<dir>/<name>.json` whose base name passes `accept`, that is no bigger than
// maxBytes and that parses.
async function readFolder(dir, accept, maxBytes = Infinity) {
  if (!(await isRealDir(dir))) return [];
  const names = await fsp.readdir(dir, { withFileTypes: true });
  const out = [];
  for (const d of names) {
    if (!d.isFile() || !d.name.endsWith('.json')) continue;
    const base = d.name.slice(0, -'.json'.length);
    if (!accept(base)) continue;
    const file = path.join(dir, d.name);
    if (maxBytes < Infinity && !((await lstat(file))?.size <= maxBytes)) continue;
    const value = await readJson(file);
    if (value) out.push([base, value]);
  }
  return out;
}

// Per-worktree queue so that two calls in one process never run git in the same
// private worktree at the same time.
const queues = new Map();
function serial(key, fn) {
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

// Every session on origin with the tip of its data branch, from one `ls-remote` (K6): the tips
// cost nothing new and tell the engine which sessions changed. Sorted by id.
export async function listSessionTips(root) {
  const { stdout } = await asOffline(git(root, ['ls-remote', 'origin', 'refs/heads/conflab-data/*']));
  const prefix = 'refs/heads/conflab-data/';
  const tips = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!ref || !ref.startsWith(prefix) || !isSha(sha)) continue;
    const id = ref.slice(prefix.length);
    if (isValidId(id) && !tips.has(id)) tips.set(id, sha);
  }
  return new Map([...tips].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export async function listSessions(root) {
  return [...(await listSessionTips(root)).keys()];
}

// The data branches of `ids` from origin into refs/remotes/origin/conflab-data/<id>. Ids go
// 100 to a fetch, so the command line stays short on Windows.
const FETCH_CHUNK = 100;
export async function fetchSessionData(root, ids) {
  const want = [...new Set(ids)].filter(isValidId);
  for (let i = 0; i < want.length; i += FETCH_CHUNK) {
    const chunk = want.slice(i, i + FETCH_CHUNK);
    await asOffline(git(root, ['fetch', '--no-tags', '--no-write-fetch-head', 'origin', ...chunk.map(fetchSpec)]));
  }
}

// { title, version } from the text of a session.json: each null when it is not there or not of its
// kind. Titles are shared data: text only, at most 200 characters.
export function titleAndVersion(text) {
  let v = null;
  try { v = JSON.parse(text); } catch { /* not JSON: listed under its id */ }
  return {
    title: typeof v?.title === 'string' && v.title.trim() ? v.title.trim().slice(0, 200) : null,
    version: Number.isInteger(v?.version) ? v.version : null,
  };
}

// The title and version of each session in `ids`, read from its session.json on origin: one fetch
// for all of them, then one small read each. -> Map id -> { title, version }, both null when
// session.json is missing, too big or not readable.
const TITLE_FILE_MAX = 64 * 1024;
export async function sessionTitles(root, ids) {
  const want = [...new Set(ids)].filter(isValidId);
  const out = new Map();
  if (!want.length) return out;
  await fetchSessionData(root, want);
  for (const id of want) {
    const spec = `${remoteRef(id)}:session.json`;
    const size = await git(root, ['cat-file', '-s', spec], { allowFail: true });
    if (size.code !== 0 || !(Number(size.stdout.trim()) <= TITLE_FILE_MAX)) { out.set(id, titleAndVersion('')); continue; }
    const blob = await git(root, ['cat-file', 'blob', spec], { allowFail: true });
    out.set(id, titleAndVersion(blob.code === 0 ? blob.stdout : ''));
  }
  return out;
}

// The version of session `id` as last fetched (fetchSession, fetchSessionData), or null: one git
// process, for a session whose number is not known yet and must be before anything of it is made here.
export async function fetchedVersion(root, id) {
  checkId(id);
  const blob = await git(root, ['cat-file', 'blob', `${remoteRef(id)}:session.json`], { allowFail: true });
  return titleAndVersion(blob.code === 0 ? blob.stdout : '').version;
}

// One log entry of session `id` as last fetched, or null: for a session this computer may not be in.
const ENTRY_MAX = 4 * 1024 * 1024;
export async function fetchedEntry(root, id, seq) {
  checkId(id);
  const blob = await git(root, ['cat-file', 'blob', `${remoteRef(id)}:log/${String(seq).padStart(6, '0')}.json`], { allowFail: true, maxBytes: ENTRY_MAX });
  if (blob.code !== 0 || blob.truncated) return null;
  try {
    const value = JSON.parse(blob.stdout);
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...value, seq } : null;
  } catch {
    return null;
  }
}

// The data refs already on this computer (an offline start, K7): id -> sha.
export async function localSessionTips(root) {
  const prefix = 'refs/remotes/origin/conflab-data/';
  const r = await git(root, ['for-each-ref', '--format=%(objectname) %(refname)', prefix], { maxBytes: PEOPLE_BYTES_MAX });
  const lines = r.stdout.split(/\r?\n/);
  if (r.truncated) lines.pop();
  const tips = new Map();
  for (const line of lines) {
    const [sha, ref] = line.split(' ');
    if (!isSha(sha) || !ref || !ref.startsWith(prefix)) continue;
    const id = ref.slice(prefix.length);
    if (isValidId(id)) tips.set(id, sha);
  }
  return tips;
}

// What `git grep -z` prints for data trees: `<tip>:<path>\0<line>\n` per matching line. Data
// files are written with JSON.stringify(v, null, 2), so a top-level key is a line of exactly two
// spaces and a quote, and an element of a top-level list a line of four spaces and a quote. A
// newline inside a JSON string is written as \n, so nothing a person types can start a line.
// -> Map<tip, Map<path, fields>>, fields in a null-prototype object. A value that does not parse
// is skipped; `[` opens a list for that key; the last line (cut, or the empty one after the final
// newline) is never read. Later lines of the same key win, as with JSON.parse.
export function parseDataGrep(text) {
  const out = new Map();
  const open = new Map();   // fields object -> key of the list being read, or null
  const lines = String(text).split('\n');
  lines.pop();
  for (const raw of lines) {
    const nul = raw.indexOf('\0');
    if (nul < 0) continue;
    const where = raw.slice(0, nul);
    let line = raw.slice(nul + 1);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    const colon = where.indexOf(':');
    const tip = where.slice(0, colon);
    if (colon < 0 || !isSha(tip)) continue;
    const file = where.slice(colon + 1);
    let files = out.get(tip);
    if (!files) out.set(tip, (files = new Map()));
    let fields = files.get(file);
    if (!fields) files.set(file, (fields = Object.create(null)));
    const key = /^ {2}"([A-Za-z]+)": (.*)$/.exec(line);
    if (key) {
      const value = key[2].replace(/,$/, '');
      if (value === '[') {
        fields[key[1]] = [];
        open.set(fields, key[1]);
        continue;
      }
      open.set(fields, null);
      try { fields[key[1]] = JSON.parse(value); } catch { /* not a value: skipped */ }
      continue;
    }
    const item = /^ {4}(".*)$/.exec(line);
    const list = open.get(fields);
    if (item && list) {
      try {
        const v = JSON.parse(item[1].replace(/,$/, ''));
        if (typeof v === 'string') fields[list].push(v);
      } catch { /* not a string: skipped */ }
    }
  }
  return out;
}

// Reads the lines matching `patterns` in the files under `paths` at each data tip, by sha only,
// without a worktree: `git grep` over trees, 100 tips to a command. --text: a project's own
// attributes (`*.json -diff`, `binary`) must not turn the lines into "Binary file … matches".
// `maxBytes` bounds the whole read. -> { files, complete, cut }: `complete` holds the tips read
// whole; when the output was cut, the tip it stopped in and every later tip are not complete.
// `cut` is { tip, file } when the cut fell in the first tip of the whole read, else null: then
// the output up to the cut depends only on that tip's tree and `maxBytes`, so every computer reads
// the same part of it. `file` is the last file read from it (it may go on past the cut), or null.
// With `timeoutCuts`, a read that runs out of time does not throw: a read of several tips is
// done again one tip at a time, and the first tip whose own read runs out of time ends the whole
// read as `timedOut` (else null); it and every later tip are not complete. So a read costs at most
// two timeouts, and never takes a tip it did not read alone for a slow one.
const GREP_CHUNK = 100;
export async function grepDataTips(root, tips, patterns, paths, { maxBytes = PEOPLE_BYTES_MAX, timeoutMs = 60000, timeoutCuts = false } = {}) {
  const shas = [...new Set(tips)].filter(isSha);
  const files = new Map();
  const complete = new Set();
  let cut = null;
  let timedOut = null;
  let budget = maxBytes;
  const chunks = [];
  for (let i = 0; i < shas.length; i += GREP_CHUNK) chunks.push(shas.slice(i, i + GREP_CHUNK));
  while (chunks.length && budget > 0) {
    const chunk = chunks.shift();
    const args = [
      '-c', 'grep.lineNumber=false', '-c', 'grep.column=false', 'grep', '--no-color', '--text', '-z', '-E',
      // No --end-of-options: git grep before 2.43 reads it as a revision. Patterns go after -e,
      // the tips are full commit ids (isSha above), and the paths come after --.
      ...patterns.flatMap((p) => ['-e', p]), ...chunk, '--', ...paths,
    ];
    const r = await git(root, args, { env: { GIT_NO_LAZY_FETCH: '1' }, allowFail: true, maxBytes: budget, timeoutMs });
    // 0 or 1 (no line matched) is a read, unless stderr has an `error:` or `fatal:` line: in a
    // partial clone a file whose content is not here is reported so, with 0 or 1, and maybe before
    // a cut. A warning is not.
    if (/^(error|fatal):/m.test(r.stderr)) throw new GitError(args, r.code, r.stdout, r.stderr);
    if (timeoutCuts && r.timedOut && !r.truncated) {
      if (chunk.length > 1) {
        chunks.unshift(...chunk.map((tip) => [tip]));
        continue;
      }
      timedOut = chunk[0];
      break;
    }
    if (!r.truncated && r.code !== 0 && r.code !== 1) throw new GitError(args, r.code, r.stdout, r.stderr);
    budget -= Buffer.byteLength(r.stdout);
    const parsed = parseDataGrep(r.stdout);
    for (const [tip, f] of parsed) files.set(tip, f);
    if (!r.truncated) {
      for (const tip of chunk) complete.add(tip);
      continue;
    }
    // The cut fell in the line after the last whole one. As far as that line got, it names its tip;
    // when it is too short to tell, the tip of the last whole line (or the chunk's first) is taken.
    const tail = r.stdout.slice(r.stdout.lastIndexOf('\n') + 1);
    const last = [...parsed.keys()].at(-1);
    const from = Math.max(0, chunk.indexOf(last));
    const named = chunk.slice(from).find((tip) => tail.startsWith(`${tip}:`));
    const stop = named === undefined ? from : chunk.indexOf(named);
    for (const tip of chunk.slice(0, stop)) complete.add(tip);
    if (chunk[0] === shas[0] && stop === 0) cut = { tip: chunk[0], file: [...(files.get(chunk[0])?.keys() ?? [])].at(-1) ?? null };
    break;
  }
  return { files, complete, cut, timedOut };
}

// One people read (K6): the people of each session in `tips` (id -> data tip) whose tip is on
// this computer. A tip that is not here, or that was cut or not reached, is left out: it stays
// stale and comes nearer the front of the next read. The first tip of the read, when cut, is kept
// with `cut: true` and the files read before the cut, less the last one read: that one may go on
// past the cut, so it is dropped even when it was whole. This is the same on every computer (K2),
// and it is not read again until it moves, so it can never hold up the sessions after it (G6).
export const PEOPLE_BYTES_MAX = 1024 * 1024;
export async function sessionPeople(root, tips, { maxBytes = PEOPLE_BYTES_MAX, timeoutMs = 60000 } = {}) {
  const here = await knownCommits(root, [...tips.values()], { timeoutMs });
  const want = [...tips].filter(([id, sha]) => isValidId(id) && here.has(sha));
  const out = new Map();
  if (!want.length) return out;
  const { files, complete, cut } = await grepDataTips(root, want.map(([, sha]) => sha), ['^  "(name|joinedAt)": '], ['people/'], { maxBytes, timeoutMs });
  for (const [id, sha] of want) {
    if (complete.has(sha)) out.set(id, { tip: sha, people: peopleIn(files.get(sha)) });
    else if (cut?.tip === sha) {
      const whole = new Map(files.get(sha));
      whole.delete(cut.file);
      out.set(id, { tip: sha, people: peopleIn(whole), cut: true });
    }
  }
  return out;
}

// The people in one tip's grep result (parseDataGrep), by the same rule as the active session's
// snapshot (personRecord). Exported for the test that the two reads agree.
export function peopleIn(files) {
  const people = [];
  for (const [file, v] of files ?? []) {
    const m = /^people\/([^/]+)\.json$/.exec(file);
    const person = m && personRecord({ id: m[1], name: v.name, joinedAt: v.joinedAt });
    if (person) people.push(person);
  }
  return people.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export async function dataDir(root, id) {
  checkId(id);
  let dir = gitDirs.get(root);
  if (!dir) {
    dir = await gitDir(root);
    gitDirs.set(root, dir);
  }
  return path.join(dir, 'conflab', 'data', id);
}

const sessionExists = (id) => new ConflabError('session-exists', 'A session with this name already exists.', { id });

// A new session's data branch on its own: the name is looked up first, and only the data branch
// is pushed. The engine starts a session with prepareSession and pushSession instead.
export async function createSession(root, { id, title, me, codeCommit, now }) {
  checkId(id);
  let exists;
  try {
    exists = await remoteSha(root, dataBranch(id));
  } catch (err) {
    if (isOfflineError(err)) throw offline(err);
    throw err;
  }
  if (exists !== null) throw sessionExists(id);
  // No session of this id exists on origin, so anything local by that name is a leftover (an
  // earlier attempt that failed) and is cleared away first.
  const { after } = await prepareSession(root, { id, title, me, codeCommit, now, leftover: true });
  await pushSession(root, id, after.head, { withCode: false });
  return after;
}

// A new session as its first commit has it before any first prompt (as readSnapshot reads it,
// without `head`): the one source of those files, for prepareSession, and for a Claude started
// before they are written (Engine.begin).
export function firstSession({ id, title, me, codeCommit, now }) {
  const at = now.toISOString();
  return {
    session: { version: SESSION_VERSION, id, title, codeBranch: codeBranch(id), createdBy: me.id, createdAt: at },
    state: { stint: 1, holder: me.id, since: at, codeCommit, declined: [] },
    people: [{ id: me.id, name: me.name, joinedAt: at }],
    requests: [], log: [], decisions: [], head: null,
  };
}

// The first commit of session `id`'s data branch, made in its private worktree and not pushed:
// nothing of it shows outside the clone's git folder, so it can be made while the remote is asked
// whether the name is free (Engine.startSession). `leftover`: a local data branch or worktree of
// that id is known to be there (an earlier start that failed): it is cleared away first. A folder
// left at the worktree's place is cleared too; with neither, nothing is run to clean up.
// `first(before)`, when given, is called with the session as its first commit has it so far and
// may answer with a change (rules.prompt) whose log entries go into the same commit: so a first
// prompt is in the session from its first commit on. It may take its time (the sign-in check).
// -> { before, after }: the snapshot without and with those entries; only `after` has `head`.
// On any failure nothing is left behind. `gitDir`: the clone's git folder when the caller has just
// asked git for it (codesync.startPoint), so it is not asked again.
export async function prepareSession(root, { id, title, me, codeCommit, now, leftover = false, first = null, gitDir: known = null }) {
  checkId(id);
  if (!isValidId(me?.id)) throw new ConflabError('bad-input', 'Not a valid person id.', { id: me?.id });
  if (known) gitDirs.set(root, known);
  const dir = await dataDir(root, id);
  return serial(dir, async () => {
    healthy.delete(dir);
    if (leftover || await lstat(dir)) await removeLocal(root, dir, id);
    try {
      // An empty worktree on a new branch with no history: the first commit holds the data files
      // only. Not `checkout --orphan`, which would put the project's files into the folder, and
      // `add -A` would then commit them. With --no-checkout, git writes no index: it starts empty.
      const add = () => dgit(dir, ['worktree', 'add', '--no-checkout', '--detach', dir], { cwd: root });
      await add().catch(async () => {
        // A worktree git still has on its list after its folder was removed by hand: cleared, once.
        await removeLocal(root, dir, id);
        await add();
      });
      await dgit(dir, ['symbolic-ref', 'HEAD', `refs/heads/${dataBranch(id)}`]);

      const made = firstSession({ id, title, me, codeCommit, now });
      await fsp.writeFile(path.join(dir, '.gitattributes'), '* -text\n', 'utf8');
      await writeJson(path.join(dir, 'session.json'), made.session);
      await writeJson(path.join(dir, 'state.json'), made.state);
      await writeJson(path.join(dir, 'people', `${me.id}.json`), made.people[0]);
      const before = await readSnapshotIn(dir, { head: false });
      const change = first ? await first(before) : null;
      if (change?.ok) {
        // As any change is made (writeCommitPush): its files, then its log entries.
        for (const [key, value] of Object.entries(change.writes ?? {})) {
          const file = writePath(dir, key);
          if (value === null) await removeFile(file);
          else await writeJson(file, value);
        }
        await writeEntries(dir, 0, change.append ?? []);
      }

      await dgit(dir, ['add', '-A', '-f']);
      await dgit(dir, ['commit', '--no-verify', '-q', '-m', `conflab: start session ${id}`], { author: me });
      const head = (await dgit(dir, ['rev-parse', 'HEAD'])).stdout.trim();
      return { before, after: { ...(await readSnapshotIn(dir, { head: false })), head } };
    } catch (err) {
      await removeLocal(root, dir, id).catch(() => {});
      throw err;
    }
  });
}

// Servers (or a git) that refuse an all-or-nothing push, by clone root: there a session start
// pushes its two branches one after the other, for the rest of this process's run.
const noAtomic = new Set();
const atomicRefused = (err) => /does not support --atomic|unknown option [`']?atomic/i.test(err?.stderr ?? '');
// Pushing a new code branch, or fetching one, may move the project's own commits: as long as
// codesync's pushes and fetches.
const LONG_MS = 10 * 60 * 1000;

// Pushes what prepareSession made (its data commit `sha`) and, withCode, the code branch
// `conflab/<id>` already made in the clone, in ONE all-or-nothing push (--atomic): both
// branches are created on the remote or neither is. It runs in the private worktree, so the
// clone's own hooks never run (as for every data push); -u makes the code branch track
// origin/conflab/<id>, as `git push -u` always did, and leaves the data branch's settings alone
// (it is pushed by commit id). A clone with a pre-push hook (`hooks`: codesync.startPoint's
// prePush), and one where git or the server refuses --atomic, gets the two pushes of Conflab 0.2
// instead, in its order: the code branch with -u and the clone's own hooks, then the data branch.
// Someone else's push of the same name first: 'session-exists'. A push that ran out of time
// (`timeoutMs`) may still have landed: the remote is asked once, and if the data branch there is
// `sha` the start went through (landed); else, or if that cannot be asked, 'timeout'. On any
// failure the private worktree and the local data branch are removed again; the code branch is
// the caller's.
export async function pushSession(root, id, sha, { withCode = true, hooks = false, timeoutMs = LONG_MS } = {}) {
  checkId(id);
  const dir = await dataDir(root, id);
  const data = `${sha}:refs/heads/${dataBranch(id)}`;
  const code = `refs/heads/${codeBranch(id)}`;
  return serial(dir, async () => {
    try {
      if (!withCode) {
        await net(dir, ['push', '--no-verify', 'origin', data]);
      } else {
        let done = false;
        if (!hooks && !noAtomic.has(root)) {
          try {
            await asOfflineOrTimedOut(dgit(dir, ['push', '-u', '--atomic', '--no-verify', 'origin', `${code}:${code}`, data], { timeoutMs }));
            done = true;
          } catch (err) {
            if (!atomicRefused(err)) throw err;
            noAtomic.add(root);
          }
        }
        if (!done) {
          await asOfflineOrTimedOut(git(root, ['push', '-u', 'origin', codeBranch(id)], { timeoutMs }));
          await asOfflineOrTimedOut(dgit(dir, ['push', '--no-verify', 'origin', data], { timeoutMs }));
        }
      }
    } catch (err) {
      if (!(withCode && err?.timedOut && await landed(root, dir, id, sha))) {
        await removeLocal(root, dir, id).catch(() => {});
        // Not seen by the one look, but the server may still be applying it.
        if (err?.timedOut) {
          throw new ConflabError('timeout', 'GitHub took too long to answer, so Conflab stopped waiting. The session may still have reached GitHub: if it shows in the list, join it. If not, start it again.', { stderr: err.stderr });
        }
        if (lostRace(err)) throw sessionExists(id);
        throw err;
      }
    }
    healthy.add(dir);
  });
}

const tookTooLong = (err) => new ConflabError('timeout', TOO_SLOW, { stderr: err?.stderr });

// After a start's push of session `id` ran out of time: whether it landed, by one look at the
// remote. When the data branch there is `sha` (both branches were pushed), the clone is left as
// a finished `push -u` leaves it: the remote-tracking refs of both branches, and the code branch's
// upstream. -> false when it did not land or the remote cannot be asked.
async function landed(root, dir, id, sha) {
  const refs = [`refs/heads/${codeBranch(id)}`, `refs/heads/${dataBranch(id)}`];
  const r = await dgit(dir, ['ls-remote', 'origin', ...refs], { cwd: root }).catch(() => null);
  const there = new Map((r?.stdout ?? '').split(/\r?\n/).filter(Boolean).map((l) => l.split(/\s+/).reverse()));
  const codeSha = there.get(refs[0]);
  if (there.get(refs[1]) !== sha || !codeSha) return false;
  try {
    await git(root, ['update-ref', '--stdin'], {
      input: `update refs/remotes/origin/${codeBranch(id)} ${codeSha}\nupdate ${remoteRef(id)} ${sha}\n`,
    });
    await git(root, ['branch', `--set-upstream-to=origin/${codeBranch(id)}`, codeBranch(id)]);
  } catch {
    // The session is started all the same; only `git status` does not name its remote branch.
  }
  return true;
}

// Removes what prepareSession made, when the session is not started after all.
export async function dropPrepared(root, id) {
  const dir = await dataDir(root, id);
  return serial(dir, () => removeLocal(root, dir, id));
}

// Removes the private worktree and the local data branch of `id`, whatever state they are in.
async function removeLocal(root, dir, id) {
  forget(dir);
  await dgit(dir, ['worktree', 'remove', '--force', dir], { cwd: root, allowFail: true });
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  await dgit(dir, ['worktree', 'prune'], { cwd: root });
  await dgit(dir, ['branch', '-D', dataBranch(id)], { cwd: root, allowFail: true });
}

// withCode: the code branch comes down in the same fetch (a join): it may bring the project's own
// commits, so it gets as long as codesync's fetches (`timeoutMs`), and running out of time is told
// as a timeout, as codesync tells it. A missing data branch is 'no-session'; a missing code branch
// beside it stays the GitError a fetch of it alone gives.
async function fetchData(dir, id, cwd = dir, { withCode = false, timeoutMs = LONG_MS } = {}) {
  const specs = withCode ? [fetchSpec(id), codeFetchSpec(id)] : [fetchSpec(id)];
  try {
    if (withCode) await asOfflineOrTimedOut(dgit(dir, ['fetch', 'origin', ...specs], { cwd, timeoutMs }));
    else await net(dir, ['fetch', 'origin', ...specs], { cwd });
  } catch (err) {
    if (err?.timedOut) throw tookTooLong(err);
    if (/couldn't find remote ref (refs\/heads\/)?conflab-data\//i.test(err?.stderr ?? '')) {
      throw new ConflabError('no-session', 'This session is not on GitHub any more. Someone may have removed it there.', { id });
    }
    throw err;
  }
}

// Session `id`'s data and code branches from origin in ONE fetch, into their remote-tracking refs
// (refs/remotes/origin/...), named in full: single-branch and shallow clones get them too. Run
// from the clone root, with the data branch's settings (see dgit). `gitDir`: as for prepareSession.
// `timeoutMs`: for the fetch (default: as long as codesync's fetches).
export async function fetchSession(root, id, { gitDir: known = null, timeoutMs = LONG_MS } = {}) {
  checkId(id);
  if (known) gitDirs.set(root, known);
  const dir = await dataDir(root, id);
  return serial(dir, () => fetchData(dir, id, root, { withCode: true, timeoutMs }));
}

// Whether something of session `id`'s private data folder is on this computer (no process: one
// look at the disk): a start must then hear from the remote that the name is free before it
// touches it (prepareSession's `leftover`). `gitDir`: as for prepareSession.
export async function hasDataFolder(root, id, { gitDir: known = null } = {}) {
  checkId(id);
  if (known) gitDirs.set(root, known);
  return (await lstat(await dataDir(root, id))) !== null;
}

// The join of session `id` just fetched (fetchSession), as `update` makes any change, but without
// a fetch of its own: the private worktree is made at, or reset to, what was fetched, and the
// first round reads it as fetched (`head`: the data branch's sha as fetched). A refused push takes
// a fetched round, as always.
export async function joinFetched(root, id, mutate, { head, ...opts } = {}) {
  const dir = await dataDir(root, id);
  return serial(dir, async () => {
    if (!(await ensureWorktree(root, dir, id, { fetched: true }))) await resetToRemote(dir, id);
    return rounds(dir, id, mutate, { ...opts, start: { head } });
  });
}

const isWorktree = (dir) => fs.existsSync(path.join(dir, '.git'));

async function isHealthyWorktree(dir) {
  const r = await dgit(dir, ['rev-parse', '--show-toplevel'], { allowFail: true }).catch(() => null);
  if (!r || r.code !== 0) return false;
  const [a, b] = await Promise.all([fsp.realpath(r.stdout.trim()), fsp.realpath(dir)]).catch(() => [1, 2]);
  return a === b;
}

// A path that a link file of git's worktrees names: absolute, or relative to the file's folder.
async function linkTarget(file) {
  const text = await fsp.readFile(file, 'utf8').catch(() => null);
  const m = text === null ? null : /^(?:gitdir: )?(.+?)\s*$/.exec(text.split(/\r?\n/)[0]);
  return m ? path.resolve(path.dirname(file), m[1]) : null;
}

// Whether the two links between the clone and the worktree `dir` still point at each other, by
// reading them (no git process): `dir/.git` names the worktree's folder in the clone's git
// folder, and that folder's `gitdir` names `dir/.git` back. A moved project folder breaks both.
async function linksIntact(dir) {
  const own = path.join(dir, '.git');
  const admin = await linkTarget(own);
  const back = admin && await linkTarget(path.join(admin, 'gitdir'));
  if (!back) return false;
  const [a, b] = await Promise.all([fsp.realpath(back), fsp.realpath(own)]).catch(() => [1, 2]);
  return a === b;
}

// Makes sure `dir` is a working private worktree of `root`. When the project folder
// has been moved or renamed, the links between the clone and the worktree point at
// the old place: `worktree repair` fixes them, and if that is not enough the
// worktree is made again from origin. -> true when it was just made (and so is fresh).
// Once found healthy, a folder is only checked again after a git failure in it, or when its
// links no longer point at each other.
// `fetched`: the data branch was just fetched (fetchSession), so a worktree to be made is made from
// that, and git's list of worktrees is pruned only when the add fails (a folder removed by hand).
async function ensureWorktree(root, dir, id, { fetched = false } = {}) {
  if (healthy.has(dir) && await linksIntact(dir)) return false;
  forget(dir);
  if (isWorktree(dir)) {
    await dgit(dir, ['worktree', 'repair', dir], { cwd: root, allowFail: true });
    if (await isHealthyWorktree(dir)) {
      healthy.add(dir);
      return false;
    }
  }
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  const prune = () => dgit(dir, ['worktree', 'prune'], { cwd: root });
  // No upstream for the data branch (branch.autoSetupMerge would set one from the remote-tracking
  // start point): so the add writes nothing to the clone's config, which a join may be changing
  // at the same moment (switchToCodeBranch), and git does not wait for a config that is locked.
  const add = () => dgit(dir, ['-c', 'branch.autoSetupMerge=false', 'worktree', 'add', '-B', dataBranch(id), dir, remoteRef(id)], { cwd: root });
  if (fetched) {
    await add().catch(async () => {
      await prune();
      await add();
    });
  } else {
    await prune();
    await fetchData(dir, id, root);
    await add();
  }
  healthy.add(dir);
  return true;
}

const ensureFresh = async (root, dir, id) => (
  (await ensureWorktree(root, dir, id)) ? readSnapshotIn(dir) : refreshIn(dir, id));

export async function attach(root, id) {
  const dir = await dataDir(root, id);
  return serial(dir, () => ensureFresh(root, dir, id));
}

// Resets the worktree to what is on origin. -x: files the clone's ignore rules would
// hide are removed too.
// Links left in the worktree (on Windows, junctions) are removed first: git on Windows
// does not replace a junction with the real folder on reset.
async function resetToRemote(dir, id) {
  for (const name of await fsp.readdir(dir)) {
    if (name === '.git') continue;
    const p = path.join(dir, name);
    if ((await lstat(p))?.isSymbolicLink()) await fsp.rm(p, { force: true });
  }
  await dgit(dir, ['reset', '-q', '--hard', remoteRef(id)]);
  await dgit(dir, ['clean', '-fdxq']);
}

// Always called after ensureWorktree in the same serial call: the links were just found intact,
// and the reset makes the worktree what was just fetched. So the folder is healthy again, also
// after a failed push earlier in the call (a lost race forgets it: see dgit).
async function refreshIn(dir, id) {
  await fetchData(dir, id);
  await resetToRemote(dir, id);
  healthy.add(dir);
  return readSnapshotIn(dir);
}

export async function refresh(root, id) {
  const dir = await dataDir(root, id);
  return serial(dir, () => ensureFresh(root, dir, id));
}

// refresh, with session `id`'s code branch in the same fetch (into refs/remotes/origin/conflab/<id>),
// for an action that must know where both are on the remote now (Pass). The snapshot has no head
// (null): the data worktree is at refs/remotes/origin/conflab-data/<id> as just fetched, which the
// caller reads with the folder's own refs in one process (codesync.passPoint). A worktree that has
// to be made first is made as refresh makes it, and the fetch then brings both branches again.
export async function refreshWithCode(root, id) {
  const dir = await dataDir(root, id);
  return serial(dir, async () => {
    await ensureWorktree(root, dir, id);
    await fetchData(dir, id, dir, { withCode: true });
    await resetToRemote(dir, id);
    healthy.add(dir);
    return readSnapshotIn(dir, { head: false });
  });
}

// A log entry's `origin` (which copy of Conflab sent a prompt) is only ever compared: one that
// is not a short lowercase id is dropped, so it reads as an entry with none.
function withCleanOrigin(entry) {
  if (!Object.hasOwn(entry, 'origin') || isValidOrigin(entry.origin)) return entry;
  const { origin: _dropped, ...rest } = entry;
  return rest;
}

// `head: false` leaves out the commit id (null): one git process less, for a snapshot that only a
// mutate reads.
async function readSnapshotIn(dir, { head: withHead = true } = {}) {
  const session = await readJson(path.join(dir, 'session.json'));
  if (!session) throw badData('session.json');
  // Before anything else is read: what follows may mean something else there, and no mutate runs.
  if (isNewer(session)) throw newerConflab();
  const state = await readJson(path.join(dir, 'state.json'));
  if (!state || !Array.isArray(state.declined)) throw badData('state.json');

  const people = (await readFolder(path.join(dir, 'people'), isValidId))
    .map(([base, v]) => ({ ...v, id: base }))
    .sort((a, b) => String(a.joinedAt ?? '').localeCompare(String(b.joinedAt ?? '')) || a.id.localeCompare(b.id));

  const requests = (await readFolder(path.join(dir, 'requests'), isValidId))
    .map(([base, v]) => ({ ...v, person: base }))
    .sort((a, b) => a.person.localeCompare(b.person));

  const log = (await readFolder(path.join(dir, 'log'), (b) => LOG_NAME.test(b)))
    .map(([base, v]) => withCleanOrigin({ ...v, seq: Number(base) }))
    .sort((a, b) => a.seq - b.seq);

  const decisions = await readChanges(path.join(dir, 'decisions'));
  const suggestions = (await readFolder(path.join(dir, 'suggestions'), isValidId, SUGGEST.bytes))
    .map(([person, v]) => ({ person, ...cleanRecord(v) }));
  const checks = (await readFolder(path.join(dir, 'checks'), isValidId, CHECK.bytes))
    .map(([person, v]) => ({ person, ...cleanChecks(v) }));
  const head = withHead ? (await dgit(dir, ['rev-parse', 'HEAD'])).stdout.trim() : null;
  // logEnd: the number of the last entry, also when it cannot be read and so is not in `log`.
  return { session, state, people, requests, log, logEnd: await lastSeq(dir), decisions, suggestions, checks, head };
}

// The numbers of the files in the decisions folder that can be a change to the list, whatever they
// hold. A number past the last one there can be is not Conflab's, so it uses up none.
async function changeNumbers(dir) {
  if (!(await isRealDir(dir))) return [];
  return (await fsp.readdir(dir)).map((name) => Number(/^(\d{6})\.json$/.exec(name)?.[1]))
    .filter((n) => n >= 1 && n <= LIMITS.changes).sort((a, b) => a - b);
}

// The changes to the Decisions list, by number: { seq, ...cleanChange() }, with `do: null` for a file
// that is none (not a file, too big, damaged), as its number is used up all the same.
async function readChanges(dir) {
  const out = [];
  for (const seq of await changeNumbers(dir)) {
    const file = path.join(dir, `${String(seq).padStart(6, '0')}.json`);
    const change = (await lstat(file))?.size <= LIMITS.bytes ? cleanChange(await readJson(file)) : null;
    out.push({ seq, ...(change ?? { do: null }) });
  }
  return out;
}

export async function readSnapshot(root, id) {
  return readSnapshotIn(await dataDir(root, id));
}

// New log entries, numbered on from `seq`, the last number in the log.
async function writeEntries(dir, seq, entries) {
  for (const entry of entries) {
    seq += 1;
    const { seq: _ignored, ...rest } = entry;
    await writeJson(path.join(dir, 'log', `${String(seq).padStart(6, '0')}.json`), { seq, ...rest });
  }
}

// New changes to the Decisions list, numbered on. reply: the number in the log of the answer they came with.
async function writeChanges(dir, changes, reply) {
  let seq = (await changeNumbers(path.join(dir, 'decisions'))).at(-1) ?? 0;
  for (const change of changes) {
    seq += 1;
    await writeJson(path.join(dir, 'decisions', `${String(seq).padStart(6, '0')}.json`), { ...change, reply });
  }
}

// `change`: { append, decisions } as `mutate` gave them, with `writes` made into files.
// -> 'unchanged' (nothing to commit), 'lost' (someone pushed first) or 'pushed'.
async function writeCommitPush(dir, id, { writes, append = [], decisions = [] }, message, author) {
  // Nothing to write (a join of someone already in the session): nothing to ask git either.
  if (!writes.length && !append.length && !decisions.length) return 'unchanged';
  for (const [file, value] of writes) {
    if (value === null) await removeFile(file);
    else await writeJson(file, value);
  }
  const seq = await lastSeq(dir);
  await writeEntries(dir, seq, append);
  const answer = append.findIndex((e) => e.kind === 'reply');
  if (decisions.length) await writeChanges(dir, decisions, answer < 0 ? null : seq + answer + 1);

  // -f: the clone's ignore rules (info/exclude, core.excludesFile) must not hide data files.
  await dgit(dir, ['add', '-A', '-f']);
  // A new log entry or change to the list is a new file, so the tree always changes: only writes alone
  // need the check.
  if (!append.length && !decisions.length) {
    const diff = await dgit(dir, ['diff', '--cached', '--quiet'], { allowFail: true });
    if (diff.code === 0) return 'unchanged';
  }

  await dgit(dir, ['commit', '--no-verify', '-q', '-m', message], { author });
  try {
    await net(dir, ['push', '--no-verify', 'origin', pushSpec(id)]);
  } catch (err) {
    if (lostRace(err)) return 'lost';
    throw err;
  }
  return 'pushed';
}

// Maps an allowed `writes` key to a file in the worktree, or throws bad-input.
function writePath(dir, key) {
  if (key === 'state.json') return path.join(dir, 'state.json');
  const m = /^(people|requests|suggestions|checks)\/([^/\\]+)\.json$/.exec(key);
  if (!m || !isValidId(m[2])) throw new ConflabError('bad-input', 'Not a file Conflab may write.', { key });
  return path.join(dir, m[1], `${m[2]}.json`);
}

async function lastSeq(dir) {
  if (!(await isRealDir(path.join(dir, 'log')))) return 0;
  const names = await fsp.readdir(path.join(dir, 'log'));
  let max = 0;
  for (const name of names) {
    const m = /^(\d{6})\.json$/.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

// Whether an optimistic update of session `id` would start from the worktree as it is, without
// a fetch: this process keeps the folder in step with origin. Changes nothing. Runs git only when
// the clone's git folder is not known (after a git failure), which the update would run anyway.
export async function startsUnfetched(root, id) {
  return healthy.has(await dataDir(root, id));
}

// `author` ({ id, name }) names the person in the data commit; see dgit.
// optimistic: the first round starts from the worktree as it is, without a fetch, when this
// process has kept it in step with origin (it never holds an unpushed change: see the resets
// below). The push is the check: if someone else pushed first it is refused, and the next round
// fetches as always. Only a push decides on such a snapshot: when `mutate` refuses it, or it
// changes nothing, one fetched round gives the answer.
export async function update(root, id, mutate, { optimistic = false, ...opts } = {}) {
  const dir = await dataDir(root, id);
  return serial(dir, async () => {
    const fromDisk = optimistic && healthy.has(dir);
    await ensureWorktree(root, dir, id);
    return rounds(dir, id, mutate, { ...opts, start: fromDisk ? 'disk' : 'fetch' });
  });
}

// The rounds of an update, in its serial call, the worktree made. `start`, for the first round:
// 'fetch'; 'disk' (the worktree as it is, unfetched: see update); or { head }: the worktree as
// just fetched, data branch at `head` (joinFetched). Every later round fetches.
async function rounds(dir, id, mutate, { message = 'conflab: update', retries = 5, author, start = 'fetch' } = {}) {
  for (let round = 0; round < retries; round++) {
    const first = round === 0 ? start : 'fetch';
    // A worktree that cannot be read as it is: read after the fetch instead.
    const snapshot = first?.head
      ? { ...(await readSnapshotIn(dir, { head: false })), head: first.head }
      : (first === 'disk' && await readSnapshotIn(dir, { head: false }).catch(() => null)) || await refreshIn(dir, id);
    const fetched = snapshot.head !== null;
    const change = mutate(snapshot);
    if (!change?.ok) {
      if (!fetched) continue;
      return { ok: false, reason: change?.reason, snapshot };
    }

    const writes = Object.entries(change.writes ?? {}).map(([key, value]) => [writePath(dir, key), value]);
    let pushed;
    try {
      pushed = await writeCommitPush(dir, id, { ...change, writes }, message, author);
    } catch (err) {
      // Never leave an unpushed change behind where readSnapshot would show it. Whatever step
      // failed, the folder is no longer trusted as it is: the next update fetches first.
      forget(dir);
      await resetToRemote(dir, id).catch(() => {});
      throw err;
    }
    if (pushed === 'unchanged') {
      if (!fetched) continue;
      return { ok: true, snapshot };
    }
    if (pushed === 'lost') continue;
    return { ok: true, pushed: true, snapshot: await readSnapshotIn(dir) };
  }
  forget(dir);
  await resetToRemote(dir, id).catch(() => {});
  throw new ConflabError('busy', 'The session is changing too fast. Try again.');
}
