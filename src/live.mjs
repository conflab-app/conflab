// A running turn's progress, for the others to watch. It lives in one ref per session that
// is not a branch, as a chain of small commits holding one file. Every push adds a commit on
// top of the last one; nothing is ever forced. The ref is removed when the turn ends.
//
// Those commits never enter this clone's own object store, on either side. Each publish and
// each read keeps its objects in a folder of its own (<git dir>/conflab/live/<use>/<id>),
// which git is told to write to for that one command, with the clone's own store behind it to
// read from; no local ref, and no FETCH_HEAD, is ever written. The folder goes when the turn
// ends (remove) or the watch does (forget), and start-up sweeps what a crash left (forgetAll).
// Kept in the clone, every snapshot would stay there for two weeks as an unreachable object,
// and enough of them make git warn about them on every automatic gc.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { git, gitDir, parseGitVersion } from './git.mjs';
import { isValidId } from './ids.mjs';

// Publishing passes settings in the environment (GIT_CONFIG_COUNT, git 2.31); reading needs
// fetch --no-write-fetch-head (git 2.29). On an older git the live view is off both ways.
// `version` is what `git --version` printed; one that cannot be read counts as new enough.
const LIVE_GIT = [2, 31];
export function liveWorksWith(version) {
  const v = parseGitVersion(version);
  return !v || v[0] > LIVE_GIT[0] || (v[0] === LIVE_GIT[0] && v[1] >= LIVE_GIT[1]);
}

// Only a session id becomes part of the ref, so nothing else can name another ref or a pattern.
export const liveRef = (id) => {
  if (!isValidId(id)) throw new TypeError(`invalid id: ${JSON.stringify(id)}`);
  return `refs/conflab-live/${id}`;
};
// The commits name Conflab only. The environment's GIT_AUTHOR_*/GIT_COMMITTER_* would win
// over -c user.name/user.email, so the names are set there. So is the time, now, in UTC: the
// offset git writes by default says where the person is.
const who = () => {
  const date = `${Math.floor(Date.now() / 1000)} +0000`;
  return {
    GIT_AUTHOR_NAME: 'Conflab', GIT_AUTHOR_EMAIL: 'conflab@conflab.invalid', GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: 'Conflab', GIT_COMMITTER_EMAIL: 'conflab@conflab.invalid', GIT_COMMITTER_DATE: date,
  };
};
const TIMEOUT = { timeoutMs: 20000 };
// Far above any snapshot this version writes (60,000 characters of trail, even with every
// character escaped), small enough that someone else's file cannot fill this computer's memory.
const READ_MAX = 1024 * 1024;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
// No automatic gc or maintenance: a fetch starts one, and so does the fetch git makes by itself
// for a missing object in a partial clone. Commands that git starts get these settings too.
const QUIET = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];
// A git command of ours may still hold a file there (Windows refuses to delete it meanwhile).
const RM = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };

const folderIn = (dir, use, id) => path.join(dir, 'conflab', 'live', use, id);

// The folder that publishing ('publish') or reading ('read') the live ref of session `id`
// keeps its objects in. Built from a valid session id only.
export async function liveDir(root, use, id) {
  if (!isValidId(id)) throw new TypeError(`invalid id: ${JSON.stringify(id)}`);
  return folderIn(await gitDir(root), use, id);
}

// Makes the folder ready and gives a git runner whose new objects go there. The clone's own
// store is named in the folder's info/alternates, as `git clone --shared` does, rather than in
// GIT_ALTERNATE_OBJECT_DIRECTORIES, whose list splits on ':' (';' on Windows) and so breaks on a
// path holding one. Git reads from an alternate and never writes to it.
async function objectStore(root, use, id) {
  const lines = (await git(root, ['rev-parse', '--absolute-git-dir', '--git-path', 'objects'])).stdout.split(/\r?\n/);
  // One line each: a path holding a line break could not be named in info/alternates.
  if (lines.length !== 3 || lines[2] !== '') throw new Error('a git folder path with a line break');
  const folder = folderIn(lines[0], use, id);
  const objects = path.join(folder, 'objects');
  await fsp.mkdir(path.join(objects, 'info'), { recursive: true });
  await fsp.writeFile(path.join(objects, 'info', 'alternates'), `${path.resolve(root, lines[1])}\n`);
  const run = (args, opts = {}) => git(root, [...QUIET, ...args], { ...opts, env: { ...opts.env, GIT_OBJECT_DIRECTORY: objects } });
  return { folder, run };
}

// What a live commit, and the deletion of the live ref, is pushed to: origin, under a name of
// Conflab's own that has every one of origin's settings but its fetch refspecs and `mirror`
// (with which git refuses any push naming a ref). A push to `origin` also writes a
// remote-tracking ref for the live ref wherever a fetch refspec maps it
// (+refs/*:refs/remotes/origin/all/*), and that ref would name an object only the folder holds;
// a remote with no fetch refspec gets none. The
// same URL, rewrites (insteadOf, pushInsteadOf), push URLs and so credentials as origin. Given in
// the environment (GIT_CONFIG_COUNT, git 2.31), not with -c, so a URL holding a token is never on
// a command line or in an error message. `origin` itself when its settings name no URL, or when a
// remote of that name is set up already; the clean-up after the push covers that case.
const OWN_REMOTE = 'conflab-live';
async function pushTarget(root) {
  const plain = { name: 'origin', env: {} };
  const found = await git(root, ['config', '-z', '--get-regexp', `^remote\\.(origin|${OWN_REMOTE})\\.[^.]+$`], { allowFail: true });
  const first = /^\d+$/.test(process.env.GIT_CONFIG_COUNT ?? '') ? Number(process.env.GIT_CONFIG_COUNT) : 0;
  const env = {};
  let n = first;
  let url = false;
  for (const entry of found.code === 0 ? found.stdout.split('\0').filter(Boolean) : []) {
    const at = entry.indexOf('\n');
    const key = at < 0 ? entry : entry.slice(0, at);
    if (!key.startsWith('remote.origin.')) return plain;
    const name = key.slice('remote.origin.'.length);
    // `mirror` would make every push a mirror push, which git refuses with a refspec.
    if (name === 'fetch' || name === 'mirror') continue;
    url ||= name === 'url';
    env[`GIT_CONFIG_KEY_${n}`] = `remote.${OWN_REMOTE}.${name}`;
    env[`GIT_CONFIG_VALUE_${n}`] = at < 0 ? 'true' : entry.slice(at + 1);   // a key with no value means true
    n += 1;
  }
  return url ? { name: OWN_REMOTE, env: { ...env, GIT_CONFIG_COUNT: String(n) } } : plain;
}

// Deletes every local ref that can only mirror a live ref, so that no folder is deleted while a
// ref here still names one of its objects, for session `id` or for any: the refs under
// refs/conflab-live/ that versions before this one fetched into, and, outside refs/heads/ and
// refs/tags/, a ref whose name ends in /conflab-live/<session id> (a remote-tracking ref an
// all-refs mapping wrote) and that names an object missing from this clone's own store. Such a
// ref breaks the person's own fetch and gc; one naming an object of theirs (their notes, a
// branch of that name on another remote) is theirs and stays. Resolves true when none of ours
// is left. Never rejects.
async function dropMirrors(root, id = null) {
  try {
    const found = await git(root, ['for-each-ref', '--format=%(objectname) %(refname)'], { allowFail: true });
    if (found.code !== 0) return false;
    const refs = [];
    const named = [];   // [sha, ref]: deleted only when the object is missing
    for (const line of found.stdout.split('\n').filter(Boolean)) {
      const at = line.indexOf(' ');
      const [sha, ref] = [line.slice(0, at), line.slice(at + 1)];
      if (ref.startsWith('refs/conflab-live/')) {
        if (id === null || ref === `refs/conflab-live/${id}`) refs.push(ref);
        continue;
      }
      const end = /\/conflab-live\/([^/]+)$/.exec(ref)?.[1];
      if (end !== undefined && !ref.startsWith('refs/heads/') && !ref.startsWith('refs/tags/')
        && (id === null ? isValidId(end) : end === id)) named.push([sha, ref]);
    }
    if (named.length) {
      // This clone's own store only: no live folder's object directory, and in a partial clone
      // no fetch of what is missing.
      const have = await git(root, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
        input: named.map(([sha]) => `${sha}\n`).join(''), env: { GIT_NO_LAZY_FETCH: '1' }, allowFail: true,
      });
      if (have.code !== 0) return false;
      const answers = have.stdout.split('\n');
      named.forEach(([sha, ref], i) => { if (answers[i] === `${sha} missing`) refs.push(ref); });
    }
    if (!refs.length) return true;
    const r = await git(root, ['update-ref', '--stdin'], { input: refs.map((ref) => `delete ${ref}\n`).join(''), allowFail: true });
    return r.code === 0;
  } catch {
    return false;
  }
}

export async function publish(root, id, snapshot, parent = null) {
  const ref = liveRef(id);
  // The parent is the sha the last publish gave; a ref name would be resolved to whatever it names now.
  if (parent !== null && !SHA.test(parent)) throw new TypeError(`invalid parent: ${JSON.stringify(parent)}`);
  const { run } = await objectStore(root, 'publish', id);
  const blob = (await run(['hash-object', '-w', '--stdin'], { input: JSON.stringify(snapshot) })).stdout.trim();
  const tree = (await run(['mktree'], { input: `100644 blob ${blob}\tlive.json\n` })).stdout.trim();
  // UTF-8 whatever this person set for their own commits: their setting never reaches the push.
  const commit = (await run([
    '-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'conflab: live',
  ], { env: who() })).stdout.trim();
  const target = await pushTarget(root);
  await run(['-c', 'push.gpgSign=false', 'push', '--no-verify', target.name, `${commit}:${ref}`], { ...TIMEOUT, env: target.env });
  // Pushed to `origin` (see pushTarget), an all-refs mapping makes the push write a
  // remote-tracking ref naming a commit only the folder holds: it is deleted at once.
  const tracking = (await run(['for-each-ref', `--points-at=${commit}`, '--format=%(refname)'])).stdout.split('\n').filter(Boolean);
  if (tracking.length) await run(['update-ref', '--stdin'], { input: tracking.map((r) => `delete ${r} ${commit}\n`).join('') });
  return commit;
}

// Removes the live ref from the remote, and what was published from here. Pushed where publish
// pushes (pushTarget), so neither an origin set up as a mirror nor its fetch refspecs get in the
// way, and no ref of this clone is touched by the push. The folder stays while a local ref may
// still name one of its objects (start-up tries again). Never rejects.
export async function remove(root, id) {
  if (!isValidId(id)) return;
  await pushTarget(root).then((target) => git(root, [
    '-c', 'push.gpgSign=false', 'push', '--no-verify', target.name, '--delete', liveRef(id),
  ], { allowFail: true, ...TIMEOUT, env: target.env })).catch(() => {});
  if (!(await dropMirrors(root, id))) return;
  await liveDir(root, 'publish', id).then((dir) => fsp.rm(dir, RM)).catch(() => {});
}

// The shas of the given full ref names on the remote, in one call. Missing refs are absent.
// ls-remote matches a name by its end, so the map can also hold other refs whose names end the
// same way (refs/tags/refs/conflab-live/<id>): callers look up the exact name with .get().
export async function remoteShas(root, refs, { timeoutMs = TIMEOUT.timeoutMs } = {}) {
  if (!refs.length) return new Map();   // ls-remote with no names would list every ref
  const r = await git(root, ['ls-remote', 'origin', ...refs], { timeoutMs });
  const out = new Map();
  for (const line of r.stdout.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (sha && ref) out.set(ref, sha);
  }
  return out;
}

// The snapshot in commit `sha` of the live ref, as remoteShas gave it (looked up when not
// given). It was written by someone else: the caller still checks every field. Never rejects.
// Resolves to the snapshot, a plain object; to null when there is none or that commit holds
// none (asking again about the same commit gives the same answer); or to undefined when it
// could not be fetched now (offline, or the ref has moved on to a new chain): ask again later.
export async function read(root, id, sha = null) {
  if (!isValidId(id) || (sha !== null && !SHA.test(sha))) return null;
  const ref = liveRef(id);
  try {
    if (sha === null) {
      sha = (await remoteShas(root, [ref])).get(ref);
      if (!sha) return null;
    }
    const { folder, run } = await objectStore(root, 'read', id);
    // The commit read last is offered to the remote as one this side has, so only what is new
    // is sent. Only while it is still here: git gives up on a tip it does not have.
    const lastFile = path.join(folder, 'last');
    const last = (await fsp.readFile(lastFile, 'utf8').catch(() => '')).trim();
    const known = SHA.test(last) && (await run(['cat-file', '-e', `${last}^{commit}`], { allowFail: true, ...TIMEOUT })).code === 0;
    // By name, into no ref: no local ref, no FETCH_HEAD, no remote-tracking ref (--refmap=).
    const fetched = await run([
      'fetch', '--no-tags', '--no-write-fetch-head', '--refmap=', '--no-recurse-submodules', '--no-write-commit-graph',
      ...(known ? [`--negotiation-tip=${last}`] : []), 'origin', ref,
    ], { allowFail: true, ...TIMEOUT });
    if (fetched.code !== 0) return undefined;
    // cat-file, not show: the bytes as written, never through a textconv of this project's.
    // The name is resolved once, so the size checked and the content read are the same blob.
    const found = await run(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], {
      input: `${sha}\n${sha}:live.json\n`, allowFail: true, ...TIMEOUT,
    });
    if (found.code !== 0) return undefined;
    const [commit, file] = found.stdout.split('\n').map((line) => line.trim().split(' '));
    if (commit[1] === 'missing') return undefined;   // not sent: the ref has moved on to a new chain
    if (commit[1] !== 'commit') return null;
    await fsp.writeFile(lastFile, sha);
    const [blobSha, type, size] = file ?? [];
    if (!SHA.test(blobSha ?? '') || type !== 'blob' || !(Number(size) <= READ_MAX)) return null;
    const blob = await run(['cat-file', 'blob', blobSha], { allowFail: true, ...TIMEOUT });
    if (blob.code !== 0) return undefined;
    let value;
    try {
      value = JSON.parse(blob.stdout);
    } catch {
      return null;
    }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return undefined;
  }
}

// Forgets what reading the live ref of session `id` fetched here. Never rejects.
export async function forget(root, id) {
  if (!isValidId(id)) return;
  await liveDir(root, 'read', id).then((dir) => fsp.rm(dir, RM)).catch(() => {});
}

// Everything the live view may have left here: the folders of an earlier run of Conflab that
// ended mid-turn, and the local refs that mirror a live ref (see dropMirrors). The refs go
// first; while one cannot be deleted, the folders stay too, for the next start-up. Never rejects.
export async function forgetAll(root) {
  const dir = await gitDir(root).catch(() => null);
  if (!dir) return;   // not a repository (any more): nothing to sweep
  if (!(await dropMirrors(root))) return;
  await fsp.rm(path.join(dir, 'conflab', 'live'), RM).catch(() => {});
}
