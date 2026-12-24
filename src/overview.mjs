// The Project screen's picture of the shared project (spec Part B): which branch has which work,
// whose, and the history. This first part is pure: it turns git's output into the overview.
// Nothing here is trusted: names, subjects, branch and file names come from other people, so
// every text is cleaned and cut, and only commit ids (isSha) are ever passed back to git.
import { randomBytes } from 'node:crypto';
import { git, isSha, knownCommits, GitError } from './git.mjs';
import { ConflabError } from './errors.mjs';
import { isValidId, cleanText, isIsoTime } from './ids.mjs';
import { NAME_MAX } from './colours.mjs';
import { codeBranch, dataBranch, grepDataTips, asOffline } from './store.mjs';

export { NAME_MAX };
export const LANE_DOTS = 30;
export const LANE_SCAN_MAX = 1000;
export const SESSION_LANES_MAX = 30;
export const OTHER_LANES_MAX = 20;
export const BRANCHES_MAX = 5000;
export const HISTORY_MAX = 2000;
export const FILES_SHOWN = 10;
export const PARENTS_MAX = 8;
export const PEOPLE_MAX = 100;
export const TEXT_MAX = 200;
export const FILE_NAME_MAX = 300;
export const BRANCH_MAX = 200;
const MiB = 1024 * 1024;
export const LS_REMOTE_BYTES_MAX = 4 * MiB;
export const CHECK_BYTES_MAX = MiB;
export const DATA_GREP_BYTES_MAX = 16 * MiB;
export const LANE_BYTES_MAX = 2 * MiB;
export const HISTORY_BYTES_MAX = 16 * MiB;
export const MERGE_FILES_BYTES_MAX = 4 * MiB;
export const READ_TIMEOUT_MS = 60000;
export const FETCH_TIMEOUT_MS = 60000;
export const DEVELOP_NAMES = ['develop', 'development', 'dev'];

const CODE_PREFIX = codeBranch('');
const DATA_PREFIX = dataBranch('');
// The last second a JavaScript Date can hold (8.64e15 ms): a later committer time is a bad time,
// or toISOString would throw for it.
const SECONDS_MAX = 8640000000000;

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// A committer time in seconds as git printed it, or null.
const secondsOf = (ct) => {
  if (typeof ct !== 'string' || !/^\d+$/.test(ct)) return null;
  const n = Number(ct);
  return n <= SECONDS_MAX ? n : null;
};
const lines = (text, truncated) => {
  const out = String(text).split(/\r?\n/);
  if (truncated) out.pop();
  return out;
};

// What git said last on stderr: its last non-empty line, trimmed, or '' when it said nothing. A
// timeout's is git.mjs's "timed out after N ms". Never the command line, which can name hundreds
// of commits. Raw: the engine passes it through shown() before the page sees it.
export const lastLine = (stderr) => String(stderr ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? '';

// D1. `ls-remote --symref origin HEAD refs/heads/*`. Data branches are kept apart (sessions,
// D3); `conflab-aside/*` and everything outside refs/heads/ never count. A cut output's last
// line is never read.
// ls-remote lists by name, so a plain cap could drop `main` behind thousands of `feature/*`.
// The cap never drops a branch the picture is built from: HEAD's, main, master and the develop
// names are always kept, then session branches (`conflab/*`, at most BRANCHES_MAX), then the
// others fill what is left of BRANCHES_MAX. The kept ones stay in listed order; the rest are
// counted in `over`.
export function parseLsRemote(text, { truncated = false } = {}) {
  let head = null;
  const listed = new Map();
  const data = new Map();
  for (const line of lines(text, truncated)) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const left = line.slice(0, tab);
    const ref = line.slice(tab + 1);
    if (left.startsWith('ref: ')) {
      const target = left.slice(5);
      if (ref === 'HEAD' && target.startsWith('refs/heads/')) head = target.slice(11);
      continue;
    }
    if (!isSha(left) || !ref.startsWith('refs/heads/')) continue;
    const name = ref.slice(11);
    if (!name) continue;
    if (name.startsWith(DATA_PREFIX)) {
      const id = name.slice(DATA_PREFIX.length);
      if (isValidId(id) && !data.has(id) && data.size < BRANCHES_MAX) data.set(id, left);
      continue;
    }
    if (name.startsWith('conflab-aside/') || listed.has(name)) continue;
    listed.set(name, left);
  }
  const named = new Set([head, 'main', 'master', ...DEVELOP_NAMES]);
  const keep = new Set([...listed.keys()].filter((n) => named.has(n)));
  let sessions = 0;
  for (const n of listed.keys()) {
    if (sessions >= BRANCHES_MAX) break;
    if (n.startsWith(CODE_PREFIX) && !keep.has(n)) { keep.add(n); sessions += 1; }
  }
  for (const n of listed.keys()) {
    if (keep.size >= BRANCHES_MAX) break;
    keep.add(n);
  }
  const branches = new Map([...listed].filter(([n]) => keep.has(n)));
  return { head, branches, data, over: listed.size - branches.size };
}

// D2. Names compared exactly, case included.
export function chooseMain(head, branches) {
  const has = (n) => branches.has(n);
  const fallback = () => (has('main') ? 'main' : has('master') ? 'master' : null);
  if (head && DEVELOP_NAMES.includes(head) && has(head)) {
    const main = fallback();
    if (main) return { main, develop: head };
  }
  const main = head && has(head) ? head : fallback();
  if (!main) return { main: null, develop: null };
  return { main, develop: DEVELOP_NAMES.find((n) => n !== main && has(n)) ?? null };
}

// A nonce for one read of format F: 32 lowercase hex characters, made fresh for every read.
export function newNonce() {
  return randomBytes(16).toString('hex');
}
const isNonce = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);

// Format F: `--root --no-renames --name-only -z` with this `--format=`. Each record starts with
// \x1e, the read's nonce and \x1f. A subject or file name another person wrote can hold \x1e
// and \x1f, but not a nonce made after it was written, so it can never start a record of its
// own nor take another commit's sha.
export function commitFormat(nonce) {
  if (!isNonce(nonce)) throw new Error('commitFormat: a nonce is 32 lowercase hex characters');
  return `--format=%x1e${nonce}%x1f%H%x1f%P%x1f%an%x1f%ae%x1f%ct%x1f%s`;
}

// Records are split on the whole separator only, never on a bare \x1e. A record whose sha,
// parents or time do not check out is dropped (a name or email holding \x1f shifts the
// fields); so is a later record of a sha already read. A wrong nonce gives no records. In a cut
// output, the last record is dropped when its header (up to its NUL) is cut; when only its file
// list is, it is kept with `filesCut: true` and the paths before the last one read, which may go
// on past the cut. So one commit listing more paths than the byte cap never empties a read.
export function parseCommits(text, nonce, { truncated = false } = {}) {
  if (!isNonce(nonce)) return [];
  const parts = String(text).split(`\x1e${nonce}\x1f`);
  parts.shift();
  const out = [];
  const seen = new Set();
  for (const [i, part] of parts.entries()) {
    const nul = part.indexOf('\0');
    if (nul < 0) continue;
    const cut = truncated && i === parts.length - 1;
    const f = part.slice(0, nul).split('\x1f');
    if (f.length < 6) continue;
    const [sha, parentText, an, ae, ctText] = f;
    const parents = parentText === '' ? [] : parentText.split(' ');
    const ct = secondsOf(ctText);
    if (!isSha(sha) || !parents.every(isSha) || ct === null || seen.has(sha)) continue;
    seen.add(sha);
    let rest = part.slice(nul + 1);
    if (rest.startsWith('\n')) rest = rest.slice(1);
    const pieces = rest.split('\0');
    if (cut) pieces.pop();
    const paths = pieces.filter((p) => p !== '' && p !== '\n');
    const r = { sha, parents, an, ae, ct, subject: f.slice(5).join('\x1f'), paths };
    if (cut) r.filesCut = true;
    out.push(r);
  }
  return out;
}

// D12. `diff-tree --stdin --always -r -z --name-only --no-renames` given `<merge> <first parent>`
// lines: per merge, its sha then its paths, each ended by NUL. A block cut by the byte cap is
// left out (its merge shows no files), as is every later one.
export function parseMergeFiles(text, merges, { truncated = false } = {}) {
  const tokens = String(text).split('\0').map((t) => (t.startsWith('\n') ? t.slice(1) : t));
  tokens.pop();   // the cut piece, or the empty one after the last NUL
  const at = new Map(merges.map((m, i) => [m, i]));
  const out = new Map();
  let next = 0;
  let cur = null;
  for (const tok of tokens) {
    const i = at.get(tok);
    if (i !== undefined && i >= next) {
      if (cur) out.set(cur.sha, cur.paths);
      cur = { sha: tok, paths: [] };
      next = i + 1;
      continue;
    }
    if (cur && tok !== '') cur.paths.push(tok);
  }
  if (cur && !truncated) out.set(cur.sha, cur.paths);
  return out;
}

// `log --no-walk=unsorted --format=%H%x1f%ct --stdin`: sha -> committer time in seconds.
export function parseTimes(text, { truncated = false } = {}) {
  const out = new Map();
  for (const line of lines(text, truncated)) {
    const [sha, ctText] = line.split('\x1f');
    const ct = secondsOf(ctText);
    if (isSha(sha) && ct !== null) out.set(sha, ct);
  }
  return out;
}

// D5. One session's log from its data tip's grep fields (`parseDataGrep` in store.mjs).
// A turn candidate is a reply with a valid `by`, a 7-character `commit` and a valid `at`.
export function sessionLog(files) {
  let title = null;
  let createdBy = null;
  let activeAt = null;
  const candidates = [];
  for (const [file, v] of files ?? []) {
    if (file === 'session.json') {
      if (typeof v.title === 'string' && v.title.trim()) title = cleanText(v.title, BRANCH_MAX) || null;
      if (isValidId(v.createdBy)) createdBy = v.createdBy;
      continue;
    }
    const m = /^log\/(\d{6})\.json$/.exec(file);
    if (!m) continue;
    const at = isIsoTime(v.at) ? v.at : null;
    if (at && (activeAt === null || Date.parse(at) > Date.parse(activeAt))) activeAt = at;
    if (v.kind === 'reply' && isValidId(v.by) && typeof v.commit === 'string' && /^[0-9a-f]{7}$/.test(v.commit) && at) {
      candidates.push({
        seq: Number(m[1]), by: v.by, commit: v.commit, at,
        summary: typeof v.summary === 'string' ? cleanText(v.summary, TEXT_MAX) : '',
      });
    }
  }
  candidates.sort((a, b) => a.seq - b.seq);
  return { title, createdBy, activeAt, candidates };
}

// D6. A commit is a turn when exactly one candidate across all sessions has a `commit` its sha
// starts with, and exactly one commit read in this round starts with that prefix.
export function matchTurns(shas, logs) {
  const all = [...new Set(shas)];
  const prefixes = new Map();
  for (const s of all) prefixes.set(s.slice(0, 7), (prefixes.get(s.slice(0, 7)) ?? 0) + 1);
  const cands = new Map();
  for (const [session, log] of logs) {
    for (const c of log.candidates) {
      const list = cands.get(c.commit) ?? [];
      list.push({ ...c, session });
      cands.set(c.commit, list);
    }
  }
  const turns = new Map();
  for (const s of all) {
    const p = s.slice(0, 7);
    const list = cands.get(p);
    if (list?.length === 1 && prefixes.get(p) === 1) turns.set(s, list[0]);
  }
  return turns;
}

const normEmail = (s) => String(s ?? '').trim().toLowerCase();
const normName = (s) => String(s ?? '').trim().normalize('NFC').toLowerCase();

// D6. Email (trimmed, lower-cased) and git name (trimmed, NFC, lower-cased) of every turn whose
// commit was read, to the turn's person. A key two people used maps to no one (null). In memory
// for one check only, never sent anywhere (P2).
export function identityMaps(turns, records) {
  const email = new Map();
  const name = new Map();
  const add = (map, key, by) => {
    if (!key) return;
    const was = map.get(key);
    map.set(key, was === undefined || was === by ? by : null);
  };
  for (const [sha, t] of turns) {
    const r = records.get(sha);
    if (!r) continue;
    add(email, normEmail(r.ae), t.by);
    add(name, normName(r.an), t.by);
  }
  return { email, name };
}

export function personFor(rec, ids) {
  return ids.email.get(normEmail(rec.ae)) || ids.name.get(normName(rec.an)) || null;
}

const isoOf = (seconds) => new Date(seconds * 1000).toISOString();

// Something shaped like an email address, and the part before its @.
const EMAIL = /([^\s@<>()[\]"',;:]*)@[^\s@<>()[\]"',;:]+\.[^\s@<>()[\]"',;:]+/;

// A git author name as the picture shows it (P2): cleaned, and when it holds an email address,
// only the part before that address's @ (none when nothing is left). The address is looked for in
// the first GIT_NAME_SCAN characters only: nobody bounds a git name, and the match costs more than
// linear time on a long one (G6). The result is cut to NAME_MAX after that, so a cut never leaves
// part of an address that starts within what is shown.
const GIT_NAME_SCAN = 1024;
function gitName(an) {
  const name = cleanText(an, GIT_NAME_SCAN);
  const email = EMAIL.exec(name);
  return cleanText(email ? email[1] : name, NAME_MAX);
}

// A turn's name: the person's name in the project list, else their id.
const turnName = (personName, by) => cleanText(personName || by, NAME_MAX);

// A Commit as the overview holds it (B4). `files`: the paths as git listed them (a merge's
// against its first parent, from D12). `filesCut`: a byte cap cut the list, so `fileCount` counts
// only the paths read; the field is there only then. No email address is kept; a git author name
// only as an outside commit's own `name`, without any email address it holds.
export function commitView(rec, {
  turn = null, person = null, personName = null, files = rec.paths, filesCut = rec.filesCut === true,
} = {}) {
  const gitAt = isoOf(rec.ct);
  const list = files ?? [];
  return {
    sha: rec.sha,
    parents: rec.parents.slice(0, PARENTS_MAX),
    gitAt,
    at: turn ? turn.at : gitAt,
    kind: turn ? 'turn' : 'outside',
    person: turn ? turn.by : person ?? null,
    name: turn ? turnName(personName, turn.by) : gitName(rec.an),
    text: turn
      ? (turn.summary || cleanText(String(rec.subject).replace(/^conflab: /, ''), TEXT_MAX))
      : cleanText(rec.subject, TEXT_MAX),
    files: list.slice(0, FILES_SHOWN).map((p) => cleanText(p, FILE_NAME_MAX)),
    fileCount: list.length,
    ...(filesCut ? { filesCut: true } : {}),
    merge: rec.parents.length > 1,
    session: turn ? turn.session : null,
    seq: turn ? turn.seq : null,
    lane: null,
  };
}

// D7. Me first (always, when in the list), then the people of the project list that a lane or a
// commit names, in the list's order, at most PEOPLE_MAX.
export function pickPeople(list, named, meId) {
  const out = [];
  const me = list.find((p) => p.id === meId);
  if (me) out.push({ id: me.id, name: me.name, colour: me.colour, isMe: true });
  for (const p of list) {
    if (out.length >= PEOPLE_MAX) break;
    if (p.id !== meId && named.has(p.id)) out.push({ id: p.id, name: p.name, colour: p.colour, isMe: false });
  }
  return out;
}

export { byText };

// ---- the git part (D1, D4, D5, D12, L1–L6) ---------------------------------------------------

// Format F's other flags; each read adds commitFormat() with a nonce of its own. --root: a
// person's `log.showRoot=false` would otherwise list no files for a root commit.
const F = ['--root', '--no-renames', '--name-only', '-z'];
const QUIET = ['--no-color', '--no-show-signature'];
// One pattern, not two `-e`: with two, git grep (2.47.1) looks ahead for each one separately and
// rescans the rest of a file for the one that matches rarely, so a log file of a few MiB of list
// lines takes minutes; one alternation reads it once.
const D5_PATTERNS = ['^(  "(kind|by|summary|files|actions|denials|commit|at|title|createdBy)": |    ")'];

// What a check keeps between checks, in memory only (B10): session logs by data tip, lane
// results by `<tip>:<base tip>:<main tip>`, commit records and merge paths by sha, the history's
// rows by the set of lane tips, the last answer's key, and the last picture before paint().
export function newCache() {
  return { key: null, logs: new Map(), lanes: new Map(), records: new Map(), mergeFiles: new Map(), history: null, picture: null };
}

// A read: by sha only, never downloading anything in a partial clone.
const read = (root, args, opts) => git(root, args, { env: { GIT_NO_LAZY_FETCH: '1' }, ...opts });

// A sha's record is the same in every read, except that a byte cap may cut its file list (D8's
// cap is larger than the lanes'): a record read whole replaces a cut one, never the reverse.
function keepRecord(cache, rec) {
  const had = cache.records.get(rec.sha);
  if (!had || (had.filesCut && !rec.filesCut)) cache.records.set(rec.sha, rec);
}

// Loads the F records of `shas` not yet in the cache: one `log --no-walk=unsorted`, the shas on
// stdin (no command-line length limit).
async function loadRecords(root, shas, ctx) {
  const missing = [...new Set(shas)].filter((s) => isSha(s) && !ctx.cache.records.has(s));
  if (!missing.length) return;
  const nonce = newNonce();
  const args = ['log', '--no-walk=unsorted', ...QUIET, ...F, commitFormat(nonce), '--stdin'];
  const r = await ctx.step(() => read(root, args, { input: `${missing.join('\n')}\n`, maxBytes: LANE_BYTES_MAX, timeoutMs: ctx.readMs }));
  for (const rec of parseCommits(r.stdout, nonce, { truncated: r.truncated })) keepRecord(ctx.cache, rec);
}

// L5 for main: how many commits it has, and its latest LANE_DOTS, oldest first.
async function readMain(root, tip, ctx) {
  const countArgs = ['rev-list', '--count', '--end-of-options', tip, '--'];
  const count = await ctx.step(() => read(root, countArgs, { maxBytes: LANE_BYTES_MAX, timeoutMs: ctx.readMs }));
  const nonce = newNonce();
  const logArgs = ['log', '--date-order', `--max-count=${LANE_DOTS}`, ...QUIET, ...F, commitFormat(nonce), '--end-of-options', tip, '--'];
  const log = await ctx.step(() => read(root, logArgs, { maxBytes: LANE_BYTES_MAX, timeoutMs: ctx.readMs }));
  const recs = parseCommits(log.stdout, nonce, { truncated: log.truncated });
  for (const rec of recs) keepRecord(ctx.cache, rec);
  const dots = recs.map((x) => x.sha).reverse();
  const total = Number.parseInt(count.stdout.trim(), 10);
  return { fork: null, waiting: [], dots, earlier: Math.max(0, (Number.isFinite(total) ? total : dots.length) - dots.length), inMain: false };
}

// L4–L6 for every other lane: the fork point, the commits not on its base (at most
// LANE_SCAN_MAX + 1, newest first), the newest LANE_DOTS of them as dots, and whether a lane with
// nothing waiting is in main.
async function readLane(root, tip, baseTip, mainTip, ctx) {
  const mbArgs = ['merge-base', '--end-of-options', baseTip, tip];
  const mb = await ctx.step(() => read(root, mbArgs, { allowFail: true, maxBytes: LANE_BYTES_MAX, timeoutMs: ctx.readMs }));
  if (mb.code !== 0 && mb.code !== 1) throw new GitError(mbArgs, mb.code, mb.stdout, mb.stderr);
  const fork = mb.code === 0 && isSha(mb.stdout.trim()) ? mb.stdout.trim() : null;
  const rlArgs = ['rev-list', `--max-count=${LANE_SCAN_MAX + 1}`, '--end-of-options', tip, `^${baseTip}`, '--'];
  const rl = await ctx.step(() => read(root, rlArgs, { maxBytes: LANE_BYTES_MAX, timeoutMs: ctx.readMs }));
  const waiting = lines(rl.stdout, rl.truncated).filter(isSha);
  const wanted = waiting.slice(0, LANE_DOTS).reverse();
  await loadRecords(root, wanted, ctx);
  const dots = wanted.filter((s) => ctx.cache.records.has(s));
  let inMain = false;
  if (waiting.length === 0) {
    const args = ['merge-base', '--is-ancestor', '--end-of-options', tip, mainTip];
    const r = await ctx.step(() => read(root, args, { allowFail: true, maxBytes: CHECK_BYTES_MAX, timeoutMs: ctx.readMs }));
    if (r.code !== 0 && r.code !== 1) throw new GitError(args, r.code, r.stdout, r.stderr);
    inMain = r.code === 0;
  }
  return { fork, waiting, dots, earlier: waiting.length - dots.length, inMain };
}

// D12: the paths of the merges among `shas` not yet known, against their first parent.
async function loadMergeFiles(root, shas, ctx) {
  const merges = [...new Set(shas)].filter((s) => (ctx.cache.records.get(s)?.parents.length ?? 0) > 1 && !ctx.cache.mergeFiles.has(s));
  if (!merges.length) return;
  const input = merges.map((s) => `${s} ${ctx.cache.records.get(s).parents[0]}\n`).join('');
  // --always: an empty merge (made with -s ours) still prints its sha, so the blocks stay in step.
  const args = ['diff-tree', '--stdin', '--always', '-r', '-z', '--name-only', '--no-renames', '--no-color'];
  const r = await ctx.step(() => read(root, args, { input, maxBytes: MERGE_FILES_BYTES_MAX, timeoutMs: ctx.readMs }));
  for (const [sha, paths] of parseMergeFiles(r.stdout, merges, { truncated: r.truncated })) ctx.cache.mergeFiles.set(sha, paths);
}

const newestFirst = (a, b) => (Date.parse(b.activeAt) || 0) - (Date.parse(a.activeAt) || 0) || byText(a.key, b.key);

// One check (D10 steps 1–3). Every git command runs through `step`, so the engine can queue each
// one on its own. Reads are by sha only (G5); the only write is the fetch of D4 (G4, P4).
// Only git itself is stopped at a timeout or byte cap: a helper it started (ssh, a remote helper)
// may outlive it, but writes nothing here, so nothing below waits for it or relies on it.
export async function checkProject(root, {
  cache, meId = null, people = () => [], onDataTips = async () => {}, onFetch = () => {},
  step = (fn) => fn(), timeouts = {}, historyMax = HISTORY_MAX, historyBytes = HISTORY_BYTES_MAX,
} = {}) {
  const readMs = timeouts.read ?? READ_TIMEOUT_MS;
  const fetchMs = timeouts.fetch ?? FETCH_TIMEOUT_MS;
  const ctx = { cache, step, readMs };

  // 1. D1: what the shared repository has.
  const lsArgs = ['ls-remote', '--symref', 'origin', 'HEAD', 'refs/heads/*'];
  const ls = await step(() => asOffline(git(root, lsArgs, { maxBytes: LS_REMOTE_BYTES_MAX, timeoutMs: readMs })));
  const remote = parseLsRemote(ls.stdout, { truncated: ls.truncated });
  const { main, develop } = chooseMain(remote.head, remote.branches);

  // 2. Nothing moved since the last picture. The people list may have (a people read that failed
  // before and worked since): then the last picture is painted again with it, without git.
  const key = JSON.stringify([main, develop, [...remote.branches], [...remote.data]]);
  if (cache.key === key) {
    const list = people();
    const listKey = peopleKey(list, meId);
    if (!cache.picture || cache.picture.peopleKey === listKey) return { kind: 'same' };
    cache.picture.peopleKey = listKey;
    return { kind: 'new', overview: paint(cache.picture, list, meId) };
  }
  if (main === null) {
    cache.key = key;
    cache.picture = null;
    return { kind: 'new', overview: { noMain: true, people: [], lanes: [], moreHidden: remote.over, unreadable: 0, commits: {}, rows: [], rowsCut: false, historyError: null } };
  }

  // 3. D4: every tip that will be read must be here; one fetch when any is not.
  const tips = [...new Set([...remote.branches.values(), ...remote.data.values()])];
  const check = () => step(() => knownCommits(root, tips, { maxBytes: CHECK_BYTES_MAX, timeoutMs: readMs }));
  let here = await check();
  if (tips.some((t) => !here.has(t))) {
    await step(async () => {
      onFetch(true);
      try {
        await asOffline(git(root, [
          '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head',
          '--no-recurse-submodules', '--no-prune', 'origin', '+refs/heads/*:refs/remotes/origin/*',
        ], { maxBytes: CHECK_BYTES_MAX, timeoutMs: fetchMs }));
      } catch (err) {
        // A fetch that failed for another reason than being offline (two names differing only
        // in case) is not fatal: the check below leaves out what is still missing.
        if (!(err instanceof GitError)) throw err;
      } finally {
        onFetch(false);
      }
    });
    here = await check();
  }
  const branches = new Map();
  let unreadable = 0;
  for (const [name, sha] of remote.branches) {
    if (here.has(sha)) branches.set(name, sha);
    else unreadable += 1;
  }
  if (!branches.has(main)) {
    throw new ConflabError('git', `The branch ${cleanText(main, BRANCH_MAX)} could not be read on this computer.`);
  }
  const dev = develop && branches.has(develop) ? develop : null;
  const dataTips = new Map([...remote.data].filter(([, sha]) => here.has(sha)));
  // A data tip still missing after the fetch is a log not read: the key is not kept (below).
  let allLogsRead = dataTips.size === remote.data.size;

  // K6: the caller reads the people of every data tip that changed.
  await onDataTips(dataTips);

  // D5: the logs of sessions whose data tip changed, in one read. A log cut in the first tip of
  // the read keeps the files read before the cut, less the last one read (it may go on past the
  // cut, so it is dropped even when it was whole), and is not read again until its tip
  // moves, so one oversized log never holds up the sessions after it (G6, as sessionPeople).
  // A log not reached (after a cut) leaves the picture unfinished: its key is not kept, so the
  // next check reads on, even when nothing on the remote moved. The first tip of every read is
  // kept, so this ends.
  // A log whose own read runs out of time (grepDataTips' `timedOut`) is kept as one cut before its
  // first file, and counted as unreadable until its tip moves: its turns show as outside work, and
  // one slow log never stops the picture. The logs after it are not reached.
  const logs = new Map();
  const needed = [...dataTips].filter(([id, tip]) => cache.logs.get(id)?.tip !== tip);
  if (needed.length) {
    const { files, complete, cut, timedOut } = await step(() => grepDataTips(root, needed.map(([, tip]) => tip), D5_PATTERNS, ['log/', 'session.json'], {
      maxBytes: DATA_GREP_BYTES_MAX, timeoutMs: readMs, timeoutCuts: true,
    }));
    for (const [id, tip] of needed) {
      if (timedOut === tip) {
        const log = sessionLog(null);
        logs.set(id, log);
        cache.logs.set(id, { tip, log, unreadable: true });
        continue;
      }
      let found = files.get(tip);
      if (cut?.tip === tip) {
        found = new Map(found);
        found.delete(cut.file);
      }
      const log = sessionLog(found);
      logs.set(id, log);
      if (complete.has(tip) || cut?.tip === tip) cache.logs.set(id, { tip, log });
      else {
        cache.logs.delete(id);
        allLogsRead = false;
      }
    }
  }
  for (const [id, tip] of dataTips) {
    const had = cache.logs.get(id);
    if (had?.tip !== tip) continue;
    if (!logs.has(id)) logs.set(id, had.log);
    if (had.unreadable) unreadable += 1;
  }
  for (const id of [...cache.logs.keys()]) if (!dataTips.has(id)) cache.logs.delete(id);

  // L2: which branches get a lane, in which order. Other branches are ordered by their tip's time.
  const defs = [{ key: 'main', kind: 'main', branch: main, label: main, session: null, tip: branches.get(main) }];
  if (dev) defs.push({ key: 'develop', kind: 'develop', branch: dev, label: dev, session: null, tip: branches.get(dev) });
  const sessionDefs = [];
  const otherDefs = [];
  const keys = new Set(['main', 'develop']);
  for (const [name, tip] of branches) {
    if (name === main || name === dev) continue;
    const id = name.startsWith(CODE_PREFIX) ? name.slice(CODE_PREFIX.length) : null;
    if (id !== null && remote.data.has(id)) {
      sessionDefs.push({ key: `s:${id}`, kind: 'session', branch: name, label: logs.get(id)?.title || id, session: id, tip });
      continue;
    }
    const shown = cleanText(name, BRANCH_MAX);
    let k = `b:${shown}`;
    for (let n = 2; keys.has(k); n++) k = `b:${shown}~${n}`;
    keys.add(k);
    otherDefs.push({ key: k, kind: 'other', branch: name, label: name, session: null, tip });
  }
  const timeShas = [...new Set([...branches.values()])];
  const timesArgs = ['log', '--no-walk=unsorted', ...QUIET, '--format=%H%x1f%ct', '--stdin'];
  const timesOut = await step(() => read(root, timesArgs, { input: `${timeShas.join('\n')}\n`, maxBytes: LANE_BYTES_MAX, timeoutMs: readMs }));
  const times = parseTimes(timesOut.stdout, { truncated: timesOut.truncated });
  const tipTime = (tip) => (times.has(tip) ? isoOf(times.get(tip)) : null);
  for (const d of [...defs, ...otherDefs]) d.activeAt = tipTime(d.tip);
  for (const d of sessionDefs) d.activeAt = logs.get(d.session)?.activeAt ?? tipTime(d.tip);
  sessionDefs.sort(newestFirst);
  const folded = [...sessionDefs.slice(SESSION_LANES_MAX), ...otherDefs].sort(newestFirst);
  const shownFolded = folded.slice(0, OTHER_LANES_MAX);
  const moreHidden = remote.over + folded.length - shownFolded.length;
  const plan = [...defs, ...sessionDefs.slice(0, SESSION_LANES_MAX), ...shownFolded.map((d) => ({ ...d, folded: true }))];

  // L3–L6, each lane cached by `<tip>:<base tip>:<main tip>`: `inMain` is read against main's
  // tip, which can move while the base (develop) does not.
  const mainTip = branches.get(main);
  const tipOf = new Map(plan.map((d) => [d.key, d.tip]));
  const usedLanes = new Set();
  const read1 = [];
  for (const d of plan) {
    const base = d.kind === 'main' ? null : d.kind === 'develop' ? 'main' : dev ? 'develop' : 'main';
    const baseTip = base ? tipOf.get(base) : null;
    const laneKey = d.kind === 'main' ? `${d.tip}::` : `${d.tip}:${baseTip}:${mainTip}`;
    let r = cache.lanes.get(laneKey);
    if (!r) {
      r = d.kind === 'main' ? await readMain(root, d.tip, ctx) : await readLane(root, d.tip, baseTip, mainTip, ctx);
      cache.lanes.set(laneKey, r);
    }
    await loadRecords(root, r.dots, ctx);
    usedLanes.add(laneKey);
    read1.push({ d, base, r });
  }

  // D8: the history of every lane's tip, read again only when the set of lane tips changed. It
  // is kept only once read: a cut one is complete as far as it goes (rowsCut), so reading it again
  // would give the same. A read git fails (a timeout too) costs the list, not the lanes: the
  // picture has `historyError` (git's last line, raw) and no rows, and neither it nor the picture's
  // key is kept, so the next check reads the history again even when nothing moved.
  const laneTips = [...new Set(plan.map((d) => d.tip))].sort();
  const historyKey = JSON.stringify([laneTips, historyMax, historyBytes]);
  let historyError = null;
  if (cache.history?.key !== historyKey) {
    cache.history = null;
    const nonce = newNonce();
    const args = ['log', '--date-order', `--max-count=${historyMax}`, ...QUIET, ...F, commitFormat(nonce), '--end-of-options', ...laneTips, '--'];
    try {
      const r = await step(() => read(root, args, { maxBytes: historyBytes, timeoutMs: readMs }));
      const recs = parseCommits(r.stdout, nonce, { truncated: r.truncated });
      for (const rec of recs) keepRecord(cache, rec);
      cache.history = { key: historyKey, rows: recs.map((x) => x.sha), rowsCut: r.truncated || recs.length >= historyMax };
    } catch (err) {
      if (!(err instanceof GitError)) throw err;
      historyError = lastLine(err.stderr);
    }
  }
  const history = cache.history ?? { rows: [], rowsCut: false };
  const rows = history.rows.filter((s) => cache.records.has(s));

  // D12 for every dot drawn and every row.
  const drawn = [...new Set([...read1.flatMap(({ r }) => r.dots), ...rows])].filter((s) => cache.records.has(s));
  await loadMergeFiles(root, drawn, ctx);

  // D6 over every commit read in this round (dots and rows, and the lanes' waiting commits for
  // the turn prefixes), then D7. The identity maps come from every turn whose record was read,
  // rows included. They and the cached records hold email addresses; neither leaves this
  // function (P2).
  // What comes from the people list (a turn's name, a lane's colour, `people`) is painted last,
  // by paint(), so a picture can be painted again with a newer list (step 2).
  const readShas = new Set([...drawn, ...read1.flatMap(({ r }) => r.waiting)]);
  const turns = matchTurns(readShas, logs);
  const ids = identityMaps(turns, cache.records);
  const named = new Set();
  const commits = {};
  for (const sha of drawn) {
    const rec = cache.records.get(sha);
    const turn = turns.get(sha) ?? null;
    // A merge's paths come from D12, which has a cut of its own; its log record lists none.
    const merge = rec.parents.length > 1;
    const files = merge ? (cache.mergeFiles.get(sha) ?? []) : rec.paths;
    const c = commitView(rec, {
      turn, person: turn ? null : personFor(rec, ids), files, filesCut: !merge && rec.filesCut === true,
    });
    commits[sha] = c;
    if (c.person) named.add(c.person);
  }
  // H3.
  for (const [sha, key] of laneMarks(plan, commits)) commits[sha].lane = key;
  const creators = new Map();
  const lanes = read1.map(({ d, base, r }) => {
    const per = new Map();
    let turnCount = 0;
    for (const s of r.waiting) {
      const t = turns.get(s);
      if (!t) continue;
      turnCount += 1;
      per.set(t.by, (per.get(t.by) ?? 0) + 1);
    }
    const byPerson = [...per].map(([person, n]) => ({ person, turns: n }))
      .sort((a, b) => b.turns - a.turns || byText(a.person, b.person)).slice(0, PEOPLE_MAX);
    for (const b of byPerson) named.add(b.person);
    const creator = d.session ? logs.get(d.session)?.createdBy ?? null : null;
    if (creator) {
      named.add(creator);
      creators.set(d.key, creator);
    }
    return {
      key: d.key, kind: d.kind, branch: cleanText(d.branch, BRANCH_MAX), label: cleanText(d.label, BRANCH_MAX),
      session: d.session, colour: null, tip: d.tip, base, fork: r.fork,
      waiting: r.waiting.length, waitingCapped: r.waiting.length > LANE_SCAN_MAX, turns: turnCount, byPerson,
      inMain: r.inMain, dots: r.dots.filter((s) => commits[s]), earlier: r.earlier, activeAt: d.activeAt, folded: d.folded === true,
    };
  });

  // The caches keep only what this picture uses.
  for (const k of [...cache.lanes.keys()]) if (!usedLanes.has(k)) cache.lanes.delete(k);
  for (const s of [...cache.records.keys()]) if (!commits[s]) cache.records.delete(s);
  for (const s of [...cache.mergeFiles.keys()]) if (!commits[s]) cache.mergeFiles.delete(s);
  cache.key = allLogsRead && historyError === null ? key : null;
  const list = people();
  cache.picture = {
    overview: { noMain: false, lanes, moreHidden, unreadable, commits, rows, rowsCut: history.rowsCut, historyError },
    named, creators, peopleKey: peopleKey(list, meId),
  };
  return { kind: 'new', overview: paint(cache.picture, list, meId) };
}

// What of the people list a picture shows: the ids, names and colours, and who is me.
const peopleKey = (list, meId) => JSON.stringify([meId, list.map((p) => [p.id, p.name, p.colour])]);

// The overview of `picture` (checkProject's, without anything from the people list) with what
// comes from `list` (D7): `people`, each turn's name, each session lane's colour (its creator's).
// New objects throughout: an overview already handed out is never changed.
function paint(picture, list, meId) {
  const names = new Map(list.map((p) => [p.id, p.name]));
  const colours = new Map(list.map((p) => [p.id, p.colour]));
  const o = picture.overview;
  const commits = {};
  for (const [sha, c] of Object.entries(o.commits)) commits[sha] = c.kind === 'turn' ? { ...c, name: turnName(names.get(c.person), c.person) } : c;
  const colourOf = (key) => (picture.creators.has(key) ? colours.get(picture.creators.get(key)) ?? null : null);
  return {
    noMain: o.noMain,
    people: pickPeople(list, picture.named, meId),
    lanes: o.lanes.map((l) => ({ ...l, colour: colourOf(l.key) })),
    moreHidden: o.moreHidden, unreadable: o.unreadable, commits, rows: o.rows, rowsCut: o.rowsCut, historyError: o.historyError,
  };
}

// H3. Lanes in drawing order (folded ones included): from each lane's tip, first parents through
// the commits read, marking each unmarked commit with the lane's key. A walk stops at the first
// commit already marked or not read.
export function laneMarks(lanes, commits) {
  const marks = new Map();
  for (const lane of lanes) {
    let s = lane.tip;
    while (s && Object.hasOwn(commits, s) && !marks.has(s)) {
      marks.set(s, lane.key);
      s = commits[s].parents[0];
    }
  }
  return marks;
}
