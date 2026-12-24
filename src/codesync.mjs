// The code branch `conflab/<id>`: the project's own files, in the clone's normal
// work tree. The person in control saves and pushes each turn; everyone else
// catches up by fast-forward, or sets their own work aside on a click.
// Unlike the data branch, these commits and pushes run the clone's own hooks and
// signing settings: this is the person's real project history. Except for a turn of ChatGPT's and the
// background check after one: the engine runs those without hooks (contain.mjs: withoutHooks).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { bringBack as bringBackAside, changes, filesOf, isFrom, latestAside, nul, nulList, PROJECT, settle } from './bring-back.mjs';
import { ConflabError } from './errors.mjs';
import { cleanText, isValidId } from './ids.mjs';
import { known, OFFLINE, TOO_SLOW } from './git-words.mjs';
import { git, GitError, gitDir, headSha, currentBranch, remoteSha, isRejectedPush, isRefLockRace, isOfflineError, readNamesAsStored } from './git.mjs';
import { renameWithRetry } from './local.mjs';
import {
  clashInIndex, clashText, clashTogether, fold, foldersOf, foldsNames, goneBetween, isLookedAt, leave, lookAt, looked, mendCrash, namesAfter, namesAt, onItsDisk, placeOf, putTwinsBack,
  respell, secondText, sortFiles, spelledOtherwise, takeLongPaths, togetherText, tooLong, tooLongText,
} from './names.mjs';
import { notLookedAt, putAway } from './put-away.mjs';
import { codeBranch, dataBranch, titleAndVersion } from './store.mjs';
import { among, heldBack, inFolders, reportedIn } from './turn-files.mjs';

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
// Commit, push, fetch and merge run the clone's own hooks and may move a big
// project: they get far longer than git()'s default minute.
const LONG = 10 * 60 * 1000;
const remoteRef = (id) => `refs/remotes/origin/${codeBranch(id)}`;
const fetchSpec = (id) => `+refs/heads/${codeBranch(id)}:${remoteRef(id)}`;

function checkId(id) {
  if (!isValidId(id)) throw new ConflabError('bad-input', 'Not a valid session id.', { id });
}

// codeCommit comes from the data branch; it must never reach git as an option.
function checkSha(sha) {
  if (typeof sha !== 'string' || !SHA.test(sha)) {
    throw new ConflabError('bad-data', 'The session\'s record of where its code is cannot be read: it is not a name Git gives to saved changes.', { sha });
  }
}

async function checkOnBranch(root, id) {
  const branch = await currentBranch(root);
  if (branch !== codeBranch(id)) {
    throw new ConflabError('wrong-branch', `This folder has switched away from the session's code (${codeBranch(id)}). Join the session again from the list.`, { branch });
  }
}

// A git call that ran out of time becomes ConflabError('timeout'): the command
// may have done part of its work (a push may even have landed), so it is never
// treated as a plain offline failure that is safe to repeat blindly.
async function timed(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err?.timedOut) {
      throw new ConflabError('timeout', TOO_SLOW, { args: err.args, stderr: err.stderr });
    }
    throw err;
  }
}

// Network calls: an unreachable remote becomes ConflabError('offline'); anything
// else (auth refused included) stays a GitError.
async function net(fn) {
  return timed(async () => {
    try {
      return await fn();
    } catch (err) {
      if (!err?.timedOut && isOfflineError(err)) {
        throw new ConflabError('offline', known(err.stderr) ?? OFFLINE, { stderr: err.stderr });
      }
      throw err;
    }
  });
}

const fetchCode = (root, id) => net(() => git(root, ['fetch', 'origin', fetchSpec(id)], { timeoutMs: LONG }));

async function isAncestor(root, a, b) {
  const r = await git(root, ['merge-base', '--is-ancestor', a, b], { allowFail: true });
  if (r.code === 0) return true;
  if (r.code === 1) return false;
  throw new ConflabError('git', 'Git could not compare two saved versions of this project. Try again. If it stays, run "git fsck" in this folder: it says whether something in the project\'s Git folder is damaged.', { stderr: r.stderr });
}

async function hasCommit(root, sha) {
  return (await git(root, ['cat-file', '-e', `${sha}^{commit}`], { allowFail: true })).code === 0;
}

async function refSha(root, ref) {
  const r = await git(root, ['rev-parse', '--verify', '--quiet', ref], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

const localBranchSha = (root, branch) => refSha(root, `refs/heads/${branch}`);


// Entries from `git status`, untracked files always included,
// whatever status.showUntrackedFiles says. A rename entry carries its old path
// in the next field; both are listed ("  ": gone from the index, " D": from the folder only).
// A project inside the project (a submodule) is a change when it is at another commit. Changed files in it are not: they
// cannot be shared from here. The settings of the project can ask Git to pass over more.
const FIELDS = { 1: 8, 2: 9, u: 10 };   // before the name, in a line of --porcelain=v2
async function statusEntries(root, ...more) {
  const lines = nulList((await git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', ...more])).stdout);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const kind = lines[i][0];
    if (!FIELDS[kind]) {
      entries.push({ xy: kind.repeat(2), path: lines[i].slice(2) });
      continue;
    }
    const f = lines[i].split(' ');
    let xy = f[1].replaceAll('.', ' ');
    if (/^S\./.test(f[2]) && xy[1] === 'M') xy = `${xy[0]} `;
    if (xy !== '  ') entries.push({ xy, path: f.slice(FIELDS[kind]).join(' ') });
    if (kind === '2') i += 1;
    if (xy.includes('R')) entries.push({ xy: xy[0] === 'R' ? '  ' : ' D', path: lines[i] });
  }
  return entries;
}

// The paths changed in this folder, which is at the commit `head` (namesAt: its names are asked once per commit).
// Without `head`, and on a computer that keeps all names apart, it is the plain list of `git status`.
export async function changedPaths(root, head = null) {
  return (await changedEntries(root, head)).map((e) => e.path);
}

const HALF = /^(?:DD|AU|UD|UA|DU|AA|UU)$/;
// The same, each with what Git says of it: { path, isNew (the commit does not have it), gone (it is
// deleted), outOfIndex (that is marked already), fresh (new, and nothing of it is in the index only:
// it can be kept out of Git), marked (new, and in the index), named (by "git add -N": its name only),
// half (a "git stash pop" or a merge left it half done) }.
export async function changedEntries(root, head = null) {
  const entries = await changedNow(root, head);
  const pick = (test) => new Set(entries.filter((e) => test(e.xy)).map((e) => e.path));
  const known = pick((xy) => !/[?ARC]/.test(xy));
  const untracked = pick((xy) => xy === '??');
  return entries.map(({ xy, path: p }) => {
    // Deleted in the index and still in the folder, it is listed twice: the commit has it all the same.
    const isNew = !known.has(p);
    const gone = !isNew && !untracked.has(p) && (xy === '  ' || xy.includes('D'));
    return { path: p, isNew, gone, outOfIndex: gone && xy !== ' D', fresh: isNew && (xy === '??' || xy === 'A ' || xy === ' A'),
      marked: isNew && xy !== '??', named: xy === ' A', half: HALF.test(xy) };
  });
}

// Whether the commit `sha` has a folder. One git process, once per commit.
const commitFolders = new Map();   // root -> { sha, has }
export async function foldersAt(root, sha) {
  const known = commitFolders.get(root);
  if (known?.sha === sha) return known.has;
  const key = foldsNames(root) ? fold : (p) => p;
  const dirs = new Set(nulList((await git(root, ['ls-tree', '-r', '-d', '-z', '--name-only', sha])).stdout).map(key));
  const has = (dir) => dirs.has(key(dir));
  commitFolders.set(root, { sha, has });
  return has;
}
const inNewFolder = (entries) => entries.some((e) => e.isNew && e.path.includes('/'));

async function changedNow(root, head) {
  await mendCrash(root);   // before anything else: what a crash left away looks like deleted
  const names = head ? await namesAt(root, head) : null;
  if (!names?.by) return statusEntries(root);
  readNamesAsStored(root, names.accents);
  const at = await placeOf(root);
  let entries = await statusEntries(root);
  if (names.accents && await respell(root, entries, names)) entries = await statusEntries(root);
  // "  " is the old name of a renamed file.
  const gone = entries.filter(({ xy }) => /^(?:[ MT]D|D |  )$/.test(xy)).map((e) => e.path);
  if (!names.clash && await putTwinsBack(root, at, head, gone)) {
    await looked(root, at);
    entries = await statusEntries(root);
  }
  if (!names.groups.length) return entries;
  // Two names for one file: Git shows a change that nobody made, or none where it was told not to look.
  const { left, own } = await sortFiles(root, head, names);
  const nobodys = new Set(left.flatMap((f) => f.names));
  const theirs = entries.filter((e) => !nobodys.has(e.path));
  const there = new Set(theirs.map((e) => e.path));
  return [...theirs, ...own.filter((p) => !there.has(p)).map((p) => ({ xy: ' M', path: p }))];
}

// `found`: changedEntries without `head`, read beside other things. -> what it is with `head`.
export async function lookAgain(root, head, found) {
  if (!found.length) return found;
  const { accents, groups } = await namesAt(root, head);
  return accents || groups.length ? changedEntries(root, head) : found;
}

// Files of the person's own that the way from the commit `from` to `target` would write over, because they are on the
// disk in another spelling: `git reset` does not look at them, and none of Git's commands knows all spellings.
async function inAnotherSpelling(root, from, target) {
  const names = [];
  const read = new Map();
  for (const n of await spelledOtherwise(root, await namesAt(root, from), await namesAt(root, target))) {
    const disk = await diskSpelling(root, n.split('/'), read);
    if (disk !== n) names.push(disk);
  }
  return names;
}
const notOver = (files) => new ConflabError('dirty', `These files of yours are in the way and would be overwritten: ${files.join(', ')}. Move them out of this folder, then try again.`, { files });

// Runs `run`, which takes the folder from the commit it is at (`head`, when known) to `target` (names.mjs: leave). A file
// of the person's in the way is told as Git tells it (inTheWay), and nothing is run.
async function leaving(root, head, target, run) {
  if (!foldsNames(root)) return run();
  const from = head ?? await headSha(root);
  const to = SHA.test(target) ? target : await refSha(root, target);
  const long = await takeLongPaths(root, to);
  if (long) return { code: 1, stdout: '', stderr: `error: unable to create file ${long}: Filename too long` };
  const own = await inAnotherSpelling(root, from, to);
  if (own.length) return { code: 1, stdout: '', stderr: `error: The following untracked working tree files would be overwritten:\n${own.map((f) => `\t${f}\n`).join('')}` };
  return leave(root, from, await namesAt(root, from), await namesAt(root, to), run);
}

// Throws when `r`, what leaving gave, says that a name is too long for this computer.
function refuseTooLong(r, branch) {
  const long = tooLong(r.stderr);
  if (long) throw new ConflabError('name-too-long', tooLongText(long, branch));
}

// Whether this computer cannot work on the commit `sha`: two of its names are one file here. -> the two, or null.
export const clashAt = async (root, sha) => (await namesAt(root, sha)).clash;

// Ignored files that a switch or reset to one of `targets` would silently overwrite: it has a file of that name, a folder
// of that name, or a file in the place of a folder they are in. A folder that is a project of its own is one name, "dir/".
// `more`: names to look at as well.
async function inTheWayOf(root, targets, more) {
  const ignored = [...nulList((await git(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard'])).stdout), ...more];
  if (!ignored.length) return [];
  // Git can give one name in two spellings here: the accents of a file on a Mac's disk, and those of a commit.
  const key = foldsNames(root) ? fold : (p) => p;
  const [files, folders, plain] = [new Set(), new Set(), new Set()];   // plain: files that are no project of their own
  for (const t of targets) {
    for (const line of nulList((await git(root, ['ls-tree', '-r', '-z', t])).stdout)) {
      const p = line.slice(line.indexOf('\t') + 1);
      files.add(key(p));
      if (!line.startsWith('160000')) plain.add(key(p));
      for (const at of foldersOf(p)) folders.add(key(at));
    }
  }
  return ignored.filter((p) => {
    const name = p.replace(/\/$/, '');
    return (name === p ? files : plain).has(key(name)) || folders.has(key(name)) || foldersOf(name).some((at) => files.has(key(at)));
  });
}

// Files and folders of the person's own in this folder (on the disk, not in the index: untracked or
// ignored) that the session's code at `target` (a commit) has and this folder's last saved changes
// (HEAD) do not. Combining it by hand (combineSteps) writes over the ignored ones (no option of
// "git pull" or "git merge" stops that; only a fast-forward honours --no-overwrite-ignore, probed
// on git 2.47 and 2.54) and stops at the others. -> { files, ignored }: the names as this disk
// spells them, and whether any of them is ignored.
// One git process (a diff, none when HEAD and `target` were compared before: two commits always
// differ the same way), then a look at the disk; two more only when something is there: the index
// (a file Git has just written mid-combine is the session's, not the person's) and which of them
// are ignored. `head`: HEAD's sha when the caller has just read it.
const addedCache = new Map();
export async function ownFilesInTheWay(root, target, { head: knownHead } = {}) {
  checkSha(target);
  const head = knownHead ?? await headSha(root);
  const key = `${root}\0${head}\0${target}`;
  let added = addedCache.get(key);
  if (!added) {
    added = nulList((await git(root, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', head, target, '--'])).stdout);
    addedCache.clear();
    addedCache.set(key, added);
  }
  const there = new Map(); // the path as Git has it -> as this disk spells it
  const read = new Map();
  for (const p of added) {
    // The file itself, or a file of the person's where the session's code has a folder above it.
    const parts = p.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const st = await fsp.lstat(path.join(root, ...parts.slice(0, i))).catch(() => null);
      if (!st) break;
      if (i === parts.length || !st.isDirectory()) {
        const at = parts.slice(0, i).join('/');
        if (!there.has(at)) there.set(at, await diskSpelling(root, parts.slice(0, i), read));
        break;
      }
    }
  }
  if (!there.size) return { files: [], ignored: false };
  // A path is in the index as a file, or as a folder with files in it.
  const indexed = new Set();
  for (const f of nulList((await git(root, ['ls-files', '-z', '--cached'])).stdout)) {
    for (let at = f.indexOf('/'); at > 0; at = f.indexOf('/', at + 1)) indexed.add(f.slice(0, at));
    indexed.add(f);
  }
  const inIndex = (p) => indexed.has(p);
  const own = [...there].filter(([p, disk]) => !inIndex(p) && !inIndex(disk)).map(([, disk]) => disk);
  if (!own.length) return { files: [], ignored: false };
  const r = await git(root, ['check-ignore', '-z', '--stdin'], { input: own.map((p) => `${p}\0`).join(''), allowFail: true });
  return { files: own, ignored: nulList(r.stdout).length > 0 };
}

// `parts` of a path that is on the disk, spelled as the disk has them (a disk that ignores case
// finds "Upper.secret" for "upper.secret"). `read`: a Map of the folders read already.
async function diskSpelling(root, parts, read) {
  const out = [];
  for (const part of parts) {
    const dir = out.join('/');
    if (!read.has(dir)) {
      const names = await fsp.readdir(path.join(root, ...out)).catch(() => []);
      read.set(dir, { names: new Set(names), byFold: new Map(names.map((n) => [fold(n), n])) });
    }
    const { names, byFold } = read.get(dir);
    out.push(names.has(part) ? part : (byFold.get(fold(part)) ?? part));
  }
  return out.join('/');
}

// Names of files for a message: each in quotes (a comma in a name stays readable), the first ten,
// then how many more.
export const NAMES_SHOWN = 10;
export function nameList(files) {
  const shown = files.slice(0, NAMES_SHOWN).map((f) => `"${f}"`).join(', ');
  return files.length > NAMES_SHOWN ? `${shown} and ${files.length - NAMES_SHOWN} more` : shown;
}

// What a checkout or merge that Git refused lists as in the way, from its messages (LC_ALL=C): the
// person's changes to files Git tracks (`changed`), and files and folders of their own that Git
// does not track, ignored ones included (`own`). Every list Git gives, each one path per
// tab-indented line. null when Git named nothing in the way.
function inTheWay(stderr) {
  const lines = String(stderr ?? '').split(/\r?\n/);
  const found = { changed: [], own: [] };
  let into = null;
  for (const l of lines) {
    if (l.startsWith('\t')) {
      if (into) into.push(l.slice(1));
      continue;
    }
    if (/Your local changes to the following files would be overwritten/.test(l)) into = found.changed;
    else if (/untracked working tree files would be (overwritten|removed)/.test(l)
      || /Updating the following directories would lose untracked files/.test(l)) into = found.own;
    else into = null;
  }
  return found.changed.length || found.own.length ? found : null;
}

// Every path inTheWay found, of both kinds, or null.
function overwrittenPaths(stderr) {
  const found = inTheWay(stderr);
  return found ? [...found.changed, ...found.own] : null;
}

// How to cancel what inProgress found, for a message.
const ABORT = {
  'rebase-merge': 'git rebase --abort', 'rebase-apply': 'git rebase --abort', MERGE_HEAD: 'git merge --abort',
  CHERRY_PICK_HEAD: 'git cherry-pick --abort', REVERT_HEAD: 'git revert --abort',
};

// What to do about what inProgress found, before `then` ("review again"): finish combining the
// changes, or cancel; for anything else Git stopped half way through, cancel.
export function busyText(busy, then) {
  if (busy === 'MERGE_HEAD') {
    return 'Git is still combining changes in this folder. When the files are as they should be (no places marked with <<<<<<< and >>>>>>> left), '
      + 'run "git commit -a --no-edit" in this folder: it saves the combined files. '
      + `Or run "${ABORT[busy]}": it puts the folder back as it was before. Then ${then}.`;
  }
  return `An earlier Git command in this folder stopped half way. Run "${ABORT[busy]}" in this folder (it puts the folder back as it was before), then ${then}.`;
}

// The person's files in the way of combining by hand (`way`: ownFilesInTheWay), to move out first.
const moveFirst = (way) => (way?.files?.length
  ? `first move these files of yours out of this folder: ${nameList(way.files)}. They are not part of the session's code here, `
    + 'but the session\'s shared code now has files with the same names, and '
    + (way.ignored ? 'the next command will write over yours. ' : 'the next command stops while they are there. ')
    + 'Keep them outside this folder or under other names: put back, a file shows as a change to the session\'s copy, and Review would share it with everyone. Then '
  : '');

// How to put the session's shared code and the changes in this folder (`whose`: "your", "Claude's")
// together by hand, as a sentence that starts in the middle ("To share them, …"): each command in
// full, and what it does, after moving out any files of the person's in the way (`way`,
// ownFilesInTheWay). Ends with the combined changes saved in this folder, ahead of the
// session's code, where Review changes picks them up.
export const combineSteps = (id, whose = 'your', way = null) => `${moveFirst(way)}run "git pull --no-rebase --no-edit origin ${codeBranch(id)}" in this folder: `
  + `it brings in the session's shared code and combines it with ${whose} changes. `
  + 'If Git answers "Automatic merge failed", open the files it names after "CONFLICT", fix the places marked with <<<<<<< and >>>>>>>, '
  + 'then run "git commit -a --no-edit": it saves the combined files.';

// The name Set aside gives the changes it keeps, as a person can find it: asideName's pattern.
export const asidePattern = (id) => `conflab-aside/${id}-<date and time>`;

// The session's code in the shared repository and this folder each have changes the other does not:
// nothing is shared, and the way to put them together is given in full (`way`: as combineSteps).
const notCombined = (id, way = null) => new ConflabError('conflict',
  `The session's code in the shared repository (${codeBranch(id)}) has changes this folder does not have, so yours were not shared. `
  + `They are still on this computer. To put the two together, ${combineSteps(id, 'your', way)} Then review and share again.`,
  { branch: codeBranch(id), inTheWay: way?.files ?? [] });

// What Git is in the middle of in this folder, in one process: the name of its marker
// ('MERGE_HEAD': combining changes), or null.
async function inProgress(root) {
  const names = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];
  const out = (await git(root, ['rev-parse', ...names.flatMap((n) => ['--git-path', n])])).stdout.split(/\r?\n/);
  return names.find((n, i) => out[i] && fs.existsSync(path.resolve(root, out[i].trim()))) ?? null;
}

function subject(message) {
  const first = String(message ?? '').split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  // NUL and other control characters (C0, DEL, C1) do not belong in a subject line.
  const clean = first.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  return `conflab: ${Array.from(clean).slice(0, 72).join('')}`;
}

// UTC yyyymmddhhmmss
const stamp = (now) => now.toISOString().replace(/[-:T]/g, '').slice(0, 14);

async function asideName(root, id, now) {
  const base = `conflab-aside/${id}-${stamp(now)}`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!(await localBranchSha(root, name))) return name;
  }
}

// Switch to conflab/<id>: the local branch when there is one, otherwise a new one
// from the fetched remote ref (named in full, so single-branch and shallow
// clones, whose fetch settings do not cover it, work too). `localCode`: the local branch's sha
// (null: there is none) when the caller has just read it (sessionRefs), so it is not read again.
export async function switchToCodeBranch(root, id, { localCode, remoteCode, head } = {}) {
  checkId(id);
  const branch = codeBranch(id);
  const local = localCode === undefined ? await localBranchSha(root, branch) : localCode;
  const args = local ? [branch, '--'] : ['-b', branch, remoteRef(id)];
  const r = await leaving(root, head, local ?? remoteCode ?? remoteRef(id), () => git(root, ['checkout', '--no-overwrite-ignore', ...args], { allowFail: true }));
  if (r.code !== 0) {
    refuseTooLong(r, branch);
    const files = overwrittenPaths(r.stderr);
    if (!files?.length) throw new GitError(['checkout', ...args], r.code, r.stdout, r.stderr);
    throw notOver(files);
  }
}

// The folder as it is, in one read: { head, branch, gitDir, prePushPath }: the commit it is at,
// the branch it is on (null when detached), its git folder (as gitDir() gives it), and where git
// looks for the clone's pre-push hook (core.hooksPath counts), whether one is there or not.
// What a start would share that is on no branch of the shared copy yet, as far as this computer knows: the first
// lines of those commits, newest first, how many there are, and the files that were added and deleted again in them,
// which stay readable in the history. null: nothing.
const UNSHARED_READ = 200;
const UNSHARED_NAMED = 20;
const UNSHARED_BYTES_MAX = 4 * 1024 * 1024;
export async function unshared(root) {
  const { stdout } = await git(root, ['-c', 'core.quotePath=false', 'log', `--max-count=${UNSHARED_READ + 1}`, '--format=%x01%H %s',
    '--name-status', '--no-renames', '-m', 'HEAD', '--not', '--remotes=origin'], { maxBytes: UNSHARED_BYTES_MAX });
  const commits = new Map();   // -m: a merge is there once for each parent, so that what it leaves out is seen
  const last = new Map();
  const added = new Set();
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('\x01')) { commits.set(line.slice(1, line.indexOf(' ')), cleanText(line.slice(line.indexOf(' ')), 120)); continue; }
    const [, how, file] = /^([A-Z])\d*\t(.+)$/.exec(line) ?? [];
    if (!file) continue;
    if (!last.has(file)) last.set(file, how);
    if (how === 'A') added.add(file);
  }
  if (!commits.size) return null;
  const gone = [...last].filter(([file, how]) => how === 'D' && added.has(file)).map(([file]) => cleanText(file, 200));
  return {
    commits: [...commits.values()].slice(0, UNSHARED_NAMED), count: Math.min(commits.size, UNSHARED_READ), more: commits.size > UNSHARED_READ || Buffer.byteLength(stdout) >= UNSHARED_BYTES_MAX,
    gone: gone.slice(0, UNSHARED_NAMED), goneCount: gone.length,
  };
}

// Whether nothing was ever committed here, as in the copy of an empty project.
export const isEmpty = async (root) => (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true })).code !== 0;

// Whether git knows who saves work here: without a name and an address it refuses every commit.
export const canCommit = async (root) => (await git(root, ['var', 'GIT_COMMITTER_IDENT'], { allowFail: true })).code === 0;

export async function herePoint(root) {
  const at = await git(root, ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD', '--absolute-git-dir', '--git-path', 'hooks/pre-push']);
  const [head, full = '', gitDir = '', hook = ''] = at.stdout.split(/\r?\n/).map((l) => l.trim());
  return {
    head, branch: full.startsWith('refs/heads/') ? full.slice('refs/heads/'.length) : null, gitDir,
    prePushPath: hook ? path.resolve(root, hook) : null,
  };
}

// Where a Pass stands, in one process, after store.refreshWithCode fetched session `id`'s data and
// code branches: { head, branch } of the folder as herePoint gives them, and { remoteCode,
// remoteData }: the two branches on the remote as just fetched.
export async function passPoint(root, id) {
  checkId(id);
  const r = await git(root, ['rev-parse', 'HEAD', remoteRef(id), `refs/remotes/origin/${dataBranch(id)}`, '--symbolic-full-name', 'HEAD']);
  const [head, remoteCode, remoteData, full = ''] = r.stdout.split(/\r?\n/).map((l) => l.trim());
  if (![head, remoteCode, remoteData].every((x) => SHA.test(x))) {
    throw new ConflabError('git', 'Conflab could not work out where this folder is. Try again.', { stdout: r.stdout });
  }
  return { head, branch: full.startsWith('refs/heads/') ? full.slice('refs/heads/'.length) : null, remoteCode, remoteData };
}

// Whether git would run the hook at `file` (herePoint's prePushPath): as git looks for one, a
// file it may run; on Windows, where nothing is marked runnable, one that is there (or `.exe`).
// No process: one or two looks at the disk.
export async function hookThere(file) {
  if (!file) return false;
  const windows = process.platform === 'win32';
  for (const f of windows ? [file, `${file}.exe`] : [file]) {
    const ok = await fsp.access(f, windows ? fs.constants.F_OK : fs.constants.X_OK).then(() => true, () => false);
    if (ok && (await fsp.stat(f).catch(() => null))?.isFile()) return true;
  }
  return false;
}

// The shas of session `id`'s branches here, in one read: { localCode, localData } of the local
// branches conflab/<id> and conflab-data/<id>, and with `remote` also { remoteCode, remoteData }
// as last fetched (refs/remotes/origin/...) and `version`, the number in the session.json fetched
// with them; null for each that is not there.
function nameIn(text) {
  try { return String(JSON.parse(text)?.name ?? ''); } catch { return ''; }
}
// people: ids whose files on the remote's data branch are read with it -> `people`, a Map of those that are there: id -> name.
export async function sessionRefs(root, id, { remote = false, people = [] } = {}) {
  checkId(id);
  const names = {
    localCode: `refs/heads/${codeBranch(id)}`,
    localData: `refs/heads/${dataBranch(id)}`,
    ...(remote ? { remoteCode: remoteRef(id), remoteData: `refs/remotes/origin/${dataBranch(id)}` } : {}),
  };
  const wanted = [...Object.values(names), ...(remote ? [`${names.remoteData}:session.json`] : []), ...people.map((p) => `${names.remoteData}:people/${p}.json`)];
  // For each, in order: "<sha> <type> <size>", the object itself and a line end, or "<name> missing".
  let { stdout: rest } = await git(root, ['cat-file', '--batch'], { input: `${wanted.join('\n')}\n`, raw: true });
  const found = wanted.map(() => {
    const end = rest.indexOf('\n');
    const [sha, , size] = rest.toString('utf8', 0, end).split(' ');
    const text = size === undefined ? null : rest.toString('utf8', end + 1, end + 1 + Number(size));
    rest = rest.subarray(text === null ? end + 1 : end + 2 + Number(size));
    return text === null ? null : { sha, text };
  });
  return {
    ...Object.fromEntries(Object.keys(names).map((k, i) => [k, found[i]?.sha ?? null])),
    ...(remote ? { version: titleAndVersion(found[Object.keys(names).length]?.text ?? '').version } : {}),
    ...(people.length ? { people: new Map(people.flatMap((p, i) => {
      const there = found[found.length - people.length + i];
      return there ? [[p, nameIn(there.text)]] : [];
    })) } : {}),
  };
}

// A rev-parse --glob pattern that matches the branch `ref` and nothing else: with a bracket in it,
// git takes the pattern as it is (without one it would add `/*` and match only refs below it).
// Session ids are made of a-z, 0-9 and '-' only, none of them special in a pattern.
const exactly = (ref) => `${ref.slice(0, -1)}[${ref.slice(-1)}]`;

// Where this folder starts session `id` from, in ONE git process: { head, branch, gitDir } as
// herePoint gives them, { localCode, localData } as sessionRefs gives them, and `prePush`: whether
// the clone has a pre-push hook (hookThere). rev-parse prints HEAD and the session's local
// branches that exist (by sha), then, from --symbolic-full-name on, HEAD and those branches by
// name, then the git folder and the hook's path.
export async function startPoint(root, id) {
  checkId(id);
  const names = { localCode: `refs/heads/${codeBranch(id)}`, localData: `refs/heads/${dataBranch(id)}` };
  const globs = Object.values(names).map((n) => `--glob=${exactly(n)}`);
  const r = await git(root, ['rev-parse', 'HEAD', ...globs, '--symbolic-full-name', 'HEAD', ...globs,
    '--absolute-git-dir', '--git-path', 'hooks/pre-push']);
  const lines = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const n = (lines.length - 4) / 2;
  const found = lines.slice(n + 2, 2 * n + 2);
  if (!Number.isInteger(n) || n < 0 || found.some((f) => !Object.values(names).includes(f))) {
    throw new ConflabError('git', 'Conflab could not work out where this folder is. Try again.', { stdout: r.stdout });
  }
  const shas = new Map(found.map((ref, i) => [ref, lines[1 + i]]));
  const [head, full, gitDir, hook] = [lines[0], lines[n + 1], lines[2 * n + 2], lines[2 * n + 3]];
  return {
    head, branch: full.startsWith('refs/heads/') ? full.slice('refs/heads/'.length) : null, gitDir,
    localCode: shas.get(names.localCode) ?? null, localData: shas.get(names.localData) ?? null,
    prePush: await hookThere(path.resolve(root, hook)),
  };
}

// Whether session `id` can be started at `head`, given the remote's code and data branches of
// that name (shas or null) and the local code branch: null when it can, else the error.
// A remote code branch at HEAD with no data branch beside it is left by a start whose data
// branch could not be made (or by a start from the same commit racing ours): it is reused, so a
// failed start does not use up the name. Nothing is deleted on the remote; the push decides who
// gets the session. A local code branch left at HEAD by an earlier try is reused too.
export function nameTaken(id, { head, remoteCode, remoteData, localCode }) {
  const branch = codeBranch(id);
  if (remoteCode && (remoteCode !== head || remoteData)) {
    return new ConflabError('session-exists', `The name ${branch} is taken on GitHub already. Pick another name for the session.`, { branch });
  }
  if (remoteData) return new ConflabError('session-exists', 'A session with this name already exists.', { id });
  if (localCode && localCode !== head) {
    return new ConflabError('session-exists', `This folder already has changes saved under the name ${branch}. Pick another name for the session.`, { branch });
  }
  return null;
}

// Switches the folder to conflab/<id> at HEAD: made now, or the one left at HEAD by an earlier try
// (`localCode`). -> whether it was made here.
export async function switchToNew(root, id, { localCode }) {
  checkId(id);
  const args = localCode ? [codeBranch(id), '--'] : ['-b', codeBranch(id)];
  await git(root, ['checkout', '--no-overwrite-ignore', ...args]);
  return !localCode;
}

// How long undoSwitch waits before its second try: long enough for another program's short hold
// on the folder (an editor's `git status` holding the index lock) to end.
const SWITCH_BACK_RETRY_MS = 300;

// Puts the folder back as it was before switchToNew, so the next try starts clean: on the branch
// it was on (`before`), or detached at `head`; a branch made by switchToNew is deleted. A switch
// back that fails is tried once more after a short wait. -> whether the folder is back (only
// when both tries failed is git asked where it is: a checkout can fail after it moved HEAD).
export async function undoSwitch(root, id, { before, head, created }) {
  checkId(id);
  const branch = codeBranch(id);
  if (before === branch) return true;
  // `--`: a branch that is gone by now is an error, never a file of that name restored.
  const args = before ? [before, '--'] : ['--detach', head, '--'];
  const back = () => git(root, ['checkout', '--no-overwrite-ignore', ...args], { allowFail: true });
  let ok = (await back()).code === 0;
  if (!ok) {
    await new Promise((resolve) => setTimeout(resolve, SWITCH_BACK_RETRY_MS));
    ok = (await back()).code === 0;
  }
  if (!ok) {
    const at = await git(root, ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'], { allowFail: true });
    const [sha = '', full = ''] = at.stdout.split(/\r?\n/).map((l) => l.trim());
    ok = at.code === 0 && (before ? full === `refs/heads/${before}` : full === 'HEAD' && sha === head);
  }
  if (ok && created) await git(root, ['branch', '-D', branch], { allowFail: true });
  return ok;
}

// The code branch of a new session on its own: made and pushed with the clone's own hooks. The
// engine starts a session with one push of both branches instead (store.pushSession).
export async function startCodeBranch(root, id) {
  checkId(id);
  const branch = codeBranch(id);
  const { head, branch: before, localCode } = await startPoint(root, id);
  const remoteCode = await net(() => remoteSha(root, branch));
  // The data branch matters here only beside a code branch at HEAD (createSession looks at it too).
  const remoteData = remoteCode === head ? await net(() => remoteSha(root, dataBranch(id))) : null;
  const taken = nameTaken(id, { head, remoteCode, remoteData, localCode });
  if (taken) throw taken;
  const created = await switchToNew(root, id, { localCode });
  try {
    await net(() => git(root, ['push', '-u', 'origin', branch], { timeoutMs: LONG }));
  } catch (err) {
    await undoSwitch(root, id, { before, head, created });
    throw err;
  }
  return head;
}

export async function checkoutCodeBranch(root, id) {
  checkId(id);
  if ((await changedPaths(root, await headSha(root))).length) {
    throw new ConflabError('dirty', 'This copy has changes of its own. Set them aside first.');
  }
  await fetchCode(root, id);
  await switchToCodeBranch(root, id);
  return headSha(root);
}

// What helps when a turn's save cannot work: once it is stopped, a review is refused (Engine.prepareReview).
export const AFTER_STOP = 'stop the turn, then choose "Set my changes aside and catch up". That keeps them on this computer.';

// Git's name for the content of an empty file (SHA-1, SHA-256).
const EMPTY = new Set(['e69de29bb2d1d6434b8b29ae775ad8c2e48c5391', '473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813']);

// A turn's command can have moved a file: then the old name is a deletion, which would go out, and the new one a
// file nobody told of, which would stay, and everyone else would be left without the file. Content that the
// commit `since` has in a file deleted by this turn is shared already: that new file goes out too. For any other
// new file it may have been moved and changed, so the deletions left over wait together with it.
// entries: changedEntries; held: heldBack's. -> { held, moved: [[old name, new name]] } where that can be told.
async function sortMoves(root, since, entries, held, { wrote, commands = [] }) {
  const back = new Set(held);
  const reported = reportedIn(root, wrote);
  // Where a command ran, a deletion can be held only because somebody touched its folder later: the content tells more.
  const gone = [...new Set(entries.filter((e) => e.gone && (commands.length || !back.has(e.path))).map((e) => e.path))];
  const news = entries.filter((e) => e.isNew && back.has(e.path)).map((e) => e.path);
  if (!gone.length || !news.length) return { held, moved: [] };
  const was = new Map();   // name -> blob, of the deleted files
  const wanted = new Set(gone);
  for (const line of nulList((await git(root, ['ls-tree', '-r', '-z', since])).stdout)) {
    const [info, name] = line.split(/\t(.*)/s);
    if (wanted.has(name)) was.set(name, info.split(' ')[2]);
  }
  // A link is followed by hash-object, and a line cannot hold every name: those count as changed.
  const plain = news.filter((p) => !/^"|[\r\n]/.test(p) && lookAt(root, p)?.isFile());
  const hashed = plain.length ? await git(root, ['hash-object', '--stdin-paths'], { input: plain.map((p) => `${p}\n`).join(''), allowFail: true }) : null;
  const now = hashed?.code === 0 ? hashed.stdout.trim().split('\n') : [];
  const blobs = new Set(was.values());
  // Empty files are all alike: there the name has to be the same too, or it would be told to everyone.
  const last = (p) => p.slice(p.lastIndexOf('/') + 1);
  const empty = new Set(gone.filter((p) => EMPTY.has(was.get(p))).map(last));
  const same = new Map(plain.flatMap((p, i) => (blobs.has(now[i]) && (!EMPTY.has(now[i]) || empty.has(last(p))) ? [[p, now[i]]] : [])));
  const taken = new Set(same.values());
  const left = news.filter((p) => !same.has(p));
  const waits = left.length ? gone.filter((p) => !taken.has(was.get(p)) && !reported(p)) : [];
  const went = new Set(gone.filter((p) => taken.has(was.get(p))));
  return { held: [...new Set([...held.filter((p) => !same.has(p) && !went.has(p)), ...waits])], moved: waits.length ? await movedAndChanged(root, since, left) : [] };
}

// Which of the new files is one that is gone since the commit, by Git's own measure (half of it is the same). In a
// copy of the index that knows the new names only: no content is stored.
async function movedAndChanged(root, since, news) {
  const files = news.filter((p) => !p.endsWith('/'));   // not a git repository of its own
  if (!files.length || files.length > 2000) return [];   // Git reads them all: 10,000 take 1.5 s
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-moved-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index'), GIT_LITERAL_PATHSPECS: '1' };
    const index = path.resolve(root, (await git(root, ['rev-parse', '--git-path', 'index'])).stdout.replace(/\r?\n$/, ''));
    await fsp.copyFile(index, env.GIT_INDEX_FILE);
    const add = await git(root, ['add', '-N', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: files.map((p) => `${p}\0`).join(''), allowFail: true });
    const found = add.code === 0 && await git(root, ['diff', '-M', '--no-rename-empty', '--no-ext-diff', '--name-status', '--diff-filter=R', '-z', since], { env, allowFail: true });
    const f = found && found.code === 0 ? nulList(found.stdout) : [];
    const pairs = Array.from({ length: Math.floor(f.length / 3) }, (_, i) => [f[i * 3 + 1], f[i * 3 + 2]]);
    const of = new Set(files);
    return pairs.filter(([, name]) => of.has(name));
  } finally {
    await fsp.rm(dir, { force: true, recursive: true });
  }
}

// A held deletion goes out all the same when what this save shares takes its place (a file that became a folder, or
// the reverse): no commit can hold both. And what is held in the very place of a deletion holds that back.
function withItsPlace(mine, held) {
  const back = new Set(held);
  const plain = (p) => p.replace(/\/$/, '');
  const shared = new Set(mine.filter((e) => !e.gone && !back.has(e.path)).map((e) => plain(e.path)));
  const above = new Set([...shared].flatMap((p) => foldersOf(p)));
  const waiting = new Set(mine.filter((e) => !e.gone && back.has(e.path)).map((e) => plain(e.path)));
  for (const { path: p, gone } of mine) {
    if (!gone) continue;
    if (shared.has(p) || above.has(p) || foldersOf(p).some((dir) => shared.has(dir))) back.delete(p);
    else if (waiting.has(p)) back.add(p);
  }
  return [...new Set(mine.map((e) => e.path))].filter((p) => back.has(p));
}

const NAMES = ['--pathspec-from-file=-', '--pathspec-file-nul'];
const named = (list) => ({ env: { GIT_LITERAL_PATHSPECS: '1' }, input: list.map((p) => `${p}\0`).join('') });
// Takes the marks of these files out of the index (it is as the last commit there); the files stay as they are.
const unmark = (root, files) => git(root, ['reset', '-q', ...NAMES], named(files));

// What differs, from `git diff --raw -z`: [{ path, mode, blob (as they were; mode 000000: not there), now: { mode, blob } }].
function rawEntries(out) {
  const f = nulList(out);
  return Array.from({ length: f.length / 2 }, (_, i) => {
    const [mode, nowMode, blob, nowBlob] = f[i * 2].slice(1).split(' ');
    return { path: f[i * 2 + 1], mode, blob, now: { mode: nowMode, blob: nowBlob } };
  });
}
const NOT_THERE = '000000';
// A file's name as the bytes of a message, plain and as Git shows it ("\\303\\274").
const inBytes = (p) => Buffer.from(p).toString('latin1');
const inOctal = (p) => inBytes(p).replace(/[\x80-\xff]/g, (c) => `\\${c.charCodeAt(0).toString(8)}`);
const indexLines = (list) => list.map(({ path: p, mode, blob }) => `${mode} ${blob}\t${p}\0`).join('');

// The commit `sha` made again without the changes `out` (rawEntries), with its words and its writer, on `since`; the
// branch moves to it, and the folder's files stay as they are. -> its sha, or `since` when nothing is left. No hook has
// a say in it, and it is made before anything is pushed: the first one was never anywhere else.
async function commitWithout(root, { sha, since, out, action }) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-commit-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    await git(root, ['read-tree', sha], { env });
    // What goes first: where a file stood in the place of a folder, both cannot be there at once.
    const gone = out.filter((e) => e.mode === NOT_THERE);
    await git(root, ['update-index', '-z', '--index-info'], { env, input: indexLines([...gone, ...out.filter((e) => e.mode !== NOT_THERE)]) });
    const tree = (await git(root, ['write-tree'], { env })).stdout.trim();
    let made = since;
    if (tree !== (await git(root, ['rev-parse', `${since}^{tree}`])).stdout.trim()) {
      const { author, message, signed } = commitParts((await git(root, ['cat-file', 'commit', sha], { raw: true })).stdout);
      // A hook can have written the names of its files into the message.
      const names = out.flatMap((e) => [inBytes(e.path), inOctal(e.path)]);
      const input = message.toString('latin1').split('\n').filter((l) => !names.some((n) => l.includes(n))).join('\n');
      const r = await git(root, ['commit-tree', ...(signed ? ['-S'] : []), tree, '-p', since, '-F', '-'], { env: author, input: Buffer.from(input, 'latin1'), timeoutMs: LONG, allowFail: true });
      if (r.code !== 0) {
        throw new ConflabError('git', signed ? 'Git could not sign the change to be shared, so nothing was shared. Your files are still in this folder.'
          : 'Git could not save the change to be shared, so nothing was shared. Your files are still in this folder.', { stderr: r.stderr });
      }
      made = r.stdout.trim();
    }
    await git(root, ['update-ref', '-m', `${action}: without files that are not shared`, 'HEAD', made, sha]);
    return made;
  } finally {
    await fsp.rm(dir, { force: true, recursive: true });
  }
}

// How Git's own record of the branch (its reflog) names the commit of a save begun at that time: no other commit has it.
const saveAction = (at) => `conflab save ${at}`;

// Takes back a save that ended after its commit and before that was looked at and noted: it can hold what nobody chose
// to share. The branch goes back to `since`; the files stay, and the commit stays in the reflog. Only a commit that this
// save made, straight on `since`, that is on no remote branch: anyone else's stays. The person's `marks` (saveWork) come
// back. -> true when the folder is as before the save, false when what is there is not that save's, null when it
// cannot be told now (another branch, or Git is in the middle of something).
export async function undoSave(root, id, { since, at, marks = [] }) {
  checkId(id);
  checkSha(since);
  if (await currentBranch(root) !== codeBranch(id) || await inProgress(root)) return null;
  const head = await headSha(root);
  if (head !== since) {
    const last = (await git(root, ['log', '-g', '-1', '--no-show-signature', '--format=%H %P%x09%gs', `refs/heads/${codeBranch(id)}`, '--'], { allowFail: true })).stdout;
    if (!last.startsWith(`${head} ${since}\t${saveAction(at)}:`)) return false;
    if ((await git(root, ['for-each-ref', '--contains', head, 'refs/remotes'])).stdout) return false;
    await git(root, ['reset', '-q', since]);
  }
  if (marks.length) {
    // Not over what the person marked since.
    const now = new Set(nulList((await git(root, ['diff', '--cached', '--no-renames', '--name-only', '-z'])).stdout));
    await markAgain(root, marks.filter((e) => !now.has(e.path)));
  }
  return true;
}
const markAgain = (root, marks) => git(root, ['update-index', '-z', '--index-info'], { input: indexLines(marks), allowFail: true });

// Commits the folder's changes on the session branch, on `since` (null: wherever HEAD is).
// A turn's save gives `keep`, the paths that were already changed when the turn began, and `made`,
// what the AI did to files (turn-files.mjs): a change that is not known to be the AI's is held back
// (`held` in the answer). Every other change in the folder goes into one commit (ignored files never,
// as git leaves them out). The kept and held paths stay as they are; a held new file is out of the index.
// A review gives `paths` instead: only those are committed. Either way HEAD must still be at `since`.
// Without either, everything in the folder is committed.
// What the commit then holds is up to Git and the hooks: it is compared with what may go out, and
// made again without the rest (commitWithout). What a hook changed in the project's files counts like
// a change by one of the AI's commands; a new file of a hook is held.
// tree: what the folder's files must be for these paths (reviewWork), before the hooks run.
// noting({ since, at, marks }): called before the index and the branch are touched, to be kept until the save is noted:
// it is for undoSave, should Conflab end meanwhile. When the save fails here, that is done here.
export async function saveWork(root, id, { message, since, paths, keep, made, tree, noting, who = 'Claude', timeoutMs = LONG } = {}) {
  checkId(id);
  if (since != null) checkSha(since);
  await checkOnBranch(root, id);
  const conflict = () => new ConflabError('conflict', `Something other than Conflab saved changes in this folder while ${who} worked, so this turn was not shared. `
    + `The changes are still in this folder: ${AFTER_STOP}`);
  const env = { GIT_LITERAL_PATHSPECS: '1' };
  const scoped = paths != null || keep != null;
  // A folder that is a git repository of its own is `dir/` in the status list and `dir` in a commit.
  const plain = (p) => p.replace(/\/$/, '');
  const picked = paths ? new Set(paths.map(plain)) : null;
  const kept = new Set((keep ?? []).map(plain));
  let only = [];
  let held = [];
  let moved = [];
  let entries = [];
  let wroteKept = [];
  const hold = (list) => {
    held = [...new Set([...held, ...list.map((e) => e.path)])];
    entries = [...entries, ...list.map((e) => ({ path: e.path, isNew: e.mode === NOT_THERE, gone: e.now.mode === NOT_THERE, fresh: e.mode === NOT_THERE }))];
  };
  // A whole new folder that is held back is one name; what this save shares is in the commit then.
  const heldNames = async (files) => {
    const back = new Set(held);
    const list = entries.filter((e) => back.has(e.path));
    if (!inNewFolder(list)) return held;
    const before = await foldersAt(root, since);
    const inIt = new Set(files.flatMap((f) => foldersOf(f)));
    const apart = new Set(moved.map(([, name]) => name));
    return inFolders(list, (dir) => inIt.has(dir) || before(dir), (p) => apart.has(p)).map((r) => r.name);
  };
  const answer = async (r) => (made ? { ...r, held: await heldNames(r.files), moved, wroteKept } : r);
  // Only some of the changed paths are taken: they are named to git, on its input (there is no limit to
  // how many). Otherwise (a turn that kept nothing back, the usual case) git is given none.
  let some = false;
  let outOfIndex = new Set();
  const from = since ?? (foldsNames(root) ? await headSha(root) : null);
  if (from && await clashAt(root, from)) throw new ConflabError('names', clashText(await clashAt(root, from), codeBranch(id)));
  if (scoped) {
    if (await headSha(root) !== since) throw conflict();
    const changed = await changedEntries(root, since);
    const mine = changed.filter(({ path: p }) => (picked ? picked.has(plain(p)) : !kept.has(plain(p))));
    entries = mine;
    if (made) {
      ({ held, moved } = await sortMoves(root, since, mine, [...new Set(heldBack(root, mine, made))], made));
      if (held.length) held = withItsPlace(mine, held);
      const back = new Set(held);
      moved = moved.filter(([was, name]) => back.has(was) && back.has(name));
      const marked = mine.filter((e) => e.marked && back.has(e.path)).map((e) => e.path);
      if (marked.length) await unmark(root, marked);
      wroteKept = await keptAmong(root, made.wrote ?? [], changed);
    }
    const back = new Set(held);
    only = [...new Set(mine.map((e) => e.path))].filter((p) => !back.has(p));
    if (!only.length && tree && paths.length) throw changedSinceReview();
    if (!only.length) return answer({ sha: since, committed: false, files: [] });
    outOfIndex = new Set(mine.filter((e) => e.outOfIndex).map((e) => e.path));
    some = !!picked || mine.length < changed.length || held.length > 0;
  }
  if (some) {
    // A deletion already staged is neither in the index nor on disk, so `git add` would refuse its path.
    const add = only.filter((p) => !outOfIndex.has(p));
    if (add.length) await git(root, ['add', '-A', ...NAMES], named(add));
  } else await git(root, ['add', '-A'], { env });
  const diff = await git(root, ['diff', '--cached', '--no-renames', '--raw', '--no-abbrev', '-z'], { env, allowFail: true });
  if (diff.code !== 0) throw new ConflabError('git', 'Git could not look for changes in this folder. Your files are as they were. Try again.', { stderr: diff.stderr });
  const taken = new Set(only.map(plain));
  let staged = rawEntries(diff.stdout);
  // Marked in the index, and not to go out: by the person before (the marks are put back afterwards), or by the
  // `git add` above, as they came since the look: nobody knows whose they are.
  let marks = [];
  const others = scoped ? staged.filter((e) => !taken.has(e.path)) : [];
  if (others.length) {
    const back = new Set(held);
    hold(made ? others.filter((e) => !kept.has(e.path) && !back.has(e.path) && (!some || e.mode === NOT_THERE)) : []);
    if (some) marks = others.filter((e) => !(made && e.mode === NOT_THERE && !kept.has(e.path))).map((e) => ({ path: e.path, ...e.now }));
    staged = staged.filter((e) => taken.has(e.path));
  }
  const putMarksBack = async () => { if (marks.length) await markAgain(root, marks); };
  let committed = false;
  const began = Date.now();
  if (scoped) await noting?.({ since, at: began, marks });
  try {
    if (others.length) await unmark(root, others.map((e) => e.path));
    if (tree && (await git(root, ['write-tree'])).stdout.trim() !== tree) {
      await unmark(root, only);
      throw changedSinceReview();
    }
    if (staged.length) {
      // Nothing is committed that this computer could not hold.
      const clash = from && await clashInIndex(root, await namesAt(root, from), staged.map((e) => e.path));
      if (clash) throw new ConflabError('conflict', `${secondText(clash)} The changes are still in this folder: ${AFTER_STOP}`);
      await timed(() => git(root, ['commit', '-F', '-'], { env: { ...env, GIT_REFLOG_ACTION: saveAction(began) }, input: `${subject(message)}\n`, timeoutMs }));
      committed = true;
    }
    return await lookedOver();
  } catch (err) {
    // What failed can fail again: then `noting`'s record is there for the next try.
    if (scoped) await undoSave(root, id, { since, at: began }).catch(() => {});
    await putMarksBack();
    if (marks.length) await noting?.({ since, at: began, marks: [] });
    throw err;
  }

  async function lookedOver() {
    const ended = Date.now();
    let sha = await headSha(root);
    if (since == null || since === sha) {
      await putMarksBack();
      return answer({ sha, committed, files: [] });
    }
    const inIt = rawEntries((await git(root, ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', since, sha])).stdout);
    if (scoped) {
      // Another commit: the person's own, or the AI's.
      if (!committed) throw conflict();
      if ((await git(root, ['show', '-s', '--format=%P', sha])).stdout.trim() !== since) throw conflict();
    }
    let out = scoped ? inIt.filter((e) => !taken.has(e.path)) : [];
    if (out.length && !picked) {
      const back = new Set([...held.map(plain), ...kept]);
      const byHook = { commands: [{ from: began, to: ended }], began };
      out = out.filter((e) => back.has(e.path) || (made && (e.mode === NOT_THERE
        || heldBack(root, [{ path: e.path, isNew: false, gone: e.now.mode === NOT_THERE }], byHook).length > 0)));
    }
    if (out.length) {
      // What cannot be there together with what comes back goes with it.
      const comes = new Set(out.filter((e) => e.mode !== NOT_THERE).map((e) => e.path));
      const above = new Set([...comes].flatMap((p) => foldersOf(p)));
      const leaves = new Set(out.map((e) => e.path));
      for (const e of inIt) if (!leaves.has(e.path) && e.now.mode !== NOT_THERE && (above.has(e.path) || foldersOf(e.path).some((dir) => comes.has(dir)))) leaves.add(e.path);
      out = inIt.filter((e) => leaves.has(e.path));
      sha = await commitWithout(root, { sha, since, out, action: saveAction(began) });
      committed = sha !== since;
      if (made) hold(out.filter((e) => !kept.has(e.path)));
      // The index is as the commit, for all of these: held new files are not in it.
      // Another program can have the index just now: then they are marked in it, which Keep and Share can do with.
      await unmark(root, inIt.map((e) => e.path)).catch(() => {});
    }
    await putMarksBack();
    const leftOut = new Set(out.map((e) => e.path));
    const files = inIt.map((e) => e.path).filter((p) => !leftOut.has(p));
    // A hook, or a commit made during the turn, may have brought a second name in.
    const { clash } = await namesAfter(root, sha, await namesAt(root, since), files);
    if (clash) throw new ConflabError('conflict', `${secondText(clash)} The changes are still in this folder: ${AFTER_STOP}`);
    return answer({ sha, committed, files });
  }
}

// A review must not disturb the real index. The tree id pins the *contents*
// of the working files, the head pins the complete history being published.
// Files whose changes from `base` to `tree` (the folder as it is, which `tree` was just made from)
// add both lines Git puts around two versions of one place when it cannot combine them: a line that
// starts with <<<<<<< and one that starts with >>>>>>> (each followed by a space or the end of the
// line). A ======= line alone (a heading's underline) or one mark alone is never a reason. One
// process: "git diff --check" gives the number of every added line that looks like a mark; the
// line itself is read from the file on the disk.
const OPENS = /^<{7}(?: |$)/;
const CLOSES = /^>{7}(?: |$)/;
async function markedFiles(root, base, tree) {
  const r = await git(root, ['-c', 'core.quotePath=false', 'diff', '--check', '--no-color', '--no-renames', '--no-ext-diff', base, tree, '--'], { allowFail: true });
  const flagged = new Map();
  for (const line of r.stdout.split('\n')) {
    const m = /^(.*):(\d+): leftover conflict marker$/.exec(line);
    if (m) flagged.set(m[1], [...(flagged.get(m[1]) ?? []), Number(m[2])]);
  }
  const files = [];
  for (const [file, numbers] of flagged) {
    const text = await fsp.readFile(path.join(root, ...file.split('/')), 'latin1').catch(() => '');
    const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
    const at = numbers.map((n) => lines[n - 1] ?? '');
    if (at.some((l) => OPENS.test(l)) && at.some((l) => CLOSES.test(l))) files.push(file);
  }
  return files;
}

// only: the changed files to review, with the commits there are; without it, all of them.
export async function reviewWork(root, id, base, only = null) {
  checkId(id);
  checkSha(base);
  await checkOnBranch(root, id);
  const clash = await clashAt(root, base);
  if (clash) throw new ConflabError('names', clashText(clash, codeBranch(id)));
  const head = await headSha(root);
  const busy = await inProgress(root);
  if (busy) throw new ConflabError('conflict', busyText(busy, 'review again'), { busy });
  if (!(await isAncestor(root, base, head))) {
    const both = await clashTogether(root, head, base);
    if (both) throw new ConflabError('names', togetherText(both));
    throw notCombined(id, await ownFilesInTheWay(root, base, { head }));
  }
  const at = await placeOf(root);
  const names = await namesAt(root, head);
  if (names.accents || !await isLookedAt(root, at)) {
    // What the person's own commits deleted, too.
    if (head !== base && !names.clash) await putTwinsBack(root, at, base, await goneBetween(root, base, head));
    await changedPaths(root, head);   // stores the names as Git has them, too
    await looked(root, at);
  }
  const chosen = only && among(only);
  const status = (await statusEntries(root, '--no-renames')).filter((e) => !only || chosen(e.path));
  const there = status.map((e) => e.path);
  if (only?.some((p) => !there.some((f) => (p.endsWith('/') ? f.startsWith(p) : f === p)))) throw changedSince();
  if (status.some(({ xy }) => xy[0] !== '?' && xy[0] !== ' ' && xy[1] !== ' ')) {
    throw new ConflabError('dirty', 'Some files have changes marked in Git for the next save and other changes not marked, so Conflab cannot show them as one. '
      + 'Run "git reset" in this folder (it removes the marks and keeps every change), then review again.');
  }
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-review-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    await git(root, ['read-tree', head], { env });
    if (only) {
      const r = await git(root, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
        { env: { ...env, GIT_LITERAL_PATHSPECS: '1' }, input: only.map((p) => `${p}\0`).join(''), allowFail: true });
      if (r.code !== 0) throw changedSince();
    } else await git(root, ['add', '-A'], { env });
    const tree = (await git(root, ['write-tree'], { env })).stdout.trim();
    const second = await clashAt(root, tree);
    if (second) throw new ConflabError('names', `${secondText(second)} Take one of them out of this folder's saved and marked changes, or choose Set my changes aside and catch up.`);
    // Lines Git left around two versions it could not combine, saved by mistake before the place was
    // fixed, would reach everyone (markedFiles). Claude's turns are not checked.
    const marked = await markedFiles(root, base, tree);
    if (marked.length) {
      throw new ConflabError('conflict', `These files still have the lines Git puts around two versions of the same place, lines starting with <<<<<<< and >>>>>>>: ${nameList(marked)}. `
        + 'Open each file, keep the version you want, delete those lines, then review again.', { marked });
    }
    const paths = nulList((await git(root, ['diff', '--no-renames', '--name-only', '-z', head, tree])).stdout);
    const range = `${base}..${head}`;
    // Each saved change: { sha, first (the parent to show a merge against, else null), title }.
    const log = (await git(root, ['log', '--no-show-signature', '--format=%H%x09%P%x09%h %s', range])).stdout.split('\n').filter(Boolean).map((l) => {
      const [sha, parents, ...title] = l.split('\t');
      return { sha, first: parents.includes(' ') ? parents.split(' ')[0] : null, title: title.join('\t') };
    });
    const commits = log.map((c) => c.title).join('\n');
    const history = (await git(root, ['log', '-m', '--format=', '--name-only', '--no-renames', '-z', range])).stdout;
    const files = [...new Set([...nulList(history), ...paths])];
    if (!paths.length && head === base) throw new ConflabError('dirty', 'There is nothing new in this folder to share.');
    return { base, head, tree, paths, commits, log, files, only };
  } finally {
    await fsp.rm(dir, { force: true, recursive: true });
  }
}
const changedSinceReview = () => new ConflabError('conflict', 'The files changed after you reviewed them. Review the changes again before sharing.');
const changedSince = () => new ConflabError('conflict', 'The files in this folder changed just now. Look at the list again.');

// The clone's own list of files Git passes over, as bytes: it need not be UTF-8.
async function excludeFile(root) {
  const file = path.resolve(root, (await git(root, ['rev-parse', '--git-path', 'info/exclude'])).stdout.replace(/\r?\n$/, ''));
  const text = await fsp.readFile(file, 'latin1').catch((err) => (err.code === 'ENOENT' ? null : cannotKeep(err)));
  return { file, text };
}
const cannotKeep = (err) => { throw new ConflabError('in-use', 'Git\'s own list of files to pass over (.git/info/exclude) cannot be changed in this project, so nothing was changed. Allow writing to it, then try again.', { technical: err.message }); };
// All of a file or none of it, also when Conflab or the computer stops in the middle: with half of the lines, Git would see
// files that were to stay here.
async function writeWhole(file, text, encoding = 'utf8') {
  const at = await fsp.realpath(file).catch(() => file);
  const mode = (await fsp.stat(at).catch(() => null))?.mode;
  if (mode !== undefined) await fsp.access(at, fs.constants.W_OK);
  const tmp = `${at}.conflab-${process.pid}.tmp`;
  try {
    await fsp.writeFile(tmp, text, { encoding, mode });
    await renameWithRetry(tmp, at);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}
const writeExclude = (file, text) => writeWhole(file, text, 'latin1').catch(cannotKeep);
// The line in it for a file, or for a whole folder as "dir/", as `text` has it.
const keepLine = (p) => Buffer.from(`/${p.replace(/[\\*?[]/g, '\\$&').replace(/ (?=\/?$)/, '\\ ')}`).toString('latin1');

// Installed packages are nobody's work: in a project that does not say so itself, this clone's own list does, before
// they are there. Otherwise the next answer would share thousands of files.
export async function passOverPackages(root, dir) {
  const { code } = await git(root, ['check-ignore', '-q', '--', path.posix.join(dir, 'node_modules/x')], { allowFail: true });
  if (code !== 1) return;
  const { file, text } = await excludeFile(root);
  await fsp.mkdir(path.dirname(file), { recursive: true }).catch(cannotKeep);
  await writeExclude(file, `${text ?? ''}${text && !text.endsWith('\n') ? '\n' : ''}node_modules/\n`);
}

// Which of the files the AI wrote are kept on this computer: -> [{ file, by (the file or folder that is kept) }].
// `changed`: what Git sees, so none of those is. Nothing is asked of Git when it sees all of them, as in most turns.
async function keptAmong(root, wrote, changed) {
  const seen = reportedIn(root, changed.map((e) => e.path));
  const files = wrote.filter((p) => !seen(p));
  if (!files.length) return [];
  const lines = new Set(((await excludeFile(root).catch(() => null))?.text ?? '').split(/\r?\n/));
  return files.flatMap((file) => {
    const by = [file, ...foldersOf(file).map((dir) => `${dir}/`)].find((p) => lines.has(keepLine(p)));
    return by ? [{ file, by }] : [];
  });
}

// Ends that for one of them: its line goes, and the file is a new file like any other. -> whether there was one.
export async function stopKeeping(root, name) {
  const { file, text } = await excludeFile(root);
  const lines = (text ?? '').split('\n');
  const left = lines.filter((l) => l.replace(/\r$/, '') !== keepLine(name));
  if (left.length === lines.length) return false;
  await writeExclude(file, left.join('\n'));
  return true;
}

// Keeps new files on this computer: a line with each one's exact name in this clone's own list of what
// Git passes over (.git/info/exclude), which is never shared. The files are not touched.
// files: `fresh` ones (changedEntries), or whole new folders as "dir/".
export async function keepHere(root, files) {
  const bad = files.filter((f) => /[\r\n]/.test(f));
  if (bad.length) throw new ConflabError('bad-input', `Git cannot be told to pass over a file with a line break in its name: ${nameList(bad)}. Rename it, or move it out of this folder.`);
  const { file, text: before } = await excludeFile(root);
  const lines = files.map((p) => `${keepLine(p)}\n`).join('');
  await fsp.mkdir(path.dirname(file), { recursive: true }).catch(cannotKeep);
  await writeExclude(file, `${before ?? ''}${before && !before.endsWith('\n') ? '\n' : ''}${lines}`);
  // A mark in the index goes: Git passes over nothing that is there. The file itself stays.
  const undo = () => (before === null ? fsp.rm(file, { force: true }) : writeExclude(file, before));
  await unmark(root, files).catch(async (err) => { await undo(); throw err; });
  const still = (await changedEntries(root, await headSha(root))).map((e) => e.path).filter(among(files));
  if (!still.length) return;
  await undo();
  throw new ConflabError('conflict', `This project's .gitignore asks Git to take ${nameList(still)}, so Conflab cannot keep it back. Move it out of this folder, or share it.`);
}

// ---- Code that came in from outside Conflab ---------------------------------------------------

// The commits on session `id`'s code branch on the remote after `base`: pushed straight to it from
// outside Conflab (by hand, from an editor, from the GitHub website). Fetches the branch first.
// -> { tip, commits: [{ name, subject }] (newest first), count } when the remote branch has moved on
// from `base` (`base` is an ancestor of its tip), else null: it is at `base`, or its history was
// rewritten (that is never taken as shared code here).
const OUTSIDE_LISTED = 5;
export async function outsideCommits(root, id, base) {
  checkId(id);
  checkSha(base);
  await fetchCode(root, id);
  const tip = await refSha(root, remoteRef(id));
  if (!tip || tip === base || !(await hasCommit(root, base)) || !(await isAncestor(root, base, tip))) return null;
  const out = await git(root, ['log', '-z', '--format=%an%x1f%s', `${base}..${tip}`, '--']);
  const rows = nulList(out.stdout).map((r) => {
    const [name = '', subject = ''] = r.split('\x1f');
    return { name, subject };
  });
  return { tip, commits: rows.slice(0, OUTSIDE_LISTED), count: rows.length };
}

// Whether `tip` (session `id`'s code branch on the remote, as fetched) builds on the session's
// code `sha`: changes from outside on top of it, which the holder takes in, rather than a branch
// rewritten without it.
export async function buildsOn(root, tip, sha) {
  checkSha(tip);
  checkSha(sha);
  return (await hasCommit(root, sha)) && isAncestor(root, sha, tip);
}

// The turn's one commit `sha` (on `base`) put on top of `onto`, without touching the folder, its
// index or any branch: its changes, as a patch with context, applied to `onto`'s files in a
// private index, and committed with the turn's message (byte for byte) and author. The patch and
// the message travel as bytes, never decoded: files and messages need not be UTF-8. -> the new
// commit's sha, or null when the patch does not apply: the same place was changed on both sides
// (also a file the turn changed that was deleted or renamed, or a file both added). Nothing is
// left behind either way.
export async function replayOnto(root, id, { base, sha, onto }) {
  checkId(id);
  for (const s of [base, sha, onto]) checkSha(s);
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-replay-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    await git(root, ['read-tree', onto], { env });
    const patch = await git(root, ['diff', '--binary', '--full-index', '--no-renames', '--no-color', '--no-ext-diff',
      '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', base, sha, '--'], { raw: true });
    if (patch.stdout.length) {
      const applied = await git(root, ['apply', '--cached', '--whitespace=nowarn', '-'], { env, input: patch.stdout, allowFail: true });
      if (applied.code !== 0) return null;
    }
    const tree = (await git(root, ['write-tree'], { env })).stdout.trim();
    const { author, message } = commitParts((await git(root, ['cat-file', 'commit', sha], { raw: true })).stdout);
    const made = await git(root, ['commit-tree', tree, '-p', onto, '-F', '-'], { env: author, input: message });
    return made.stdout.trim();
  } finally {
    await fsp.rm(dir, { force: true, recursive: true });
  }
}

// A commit object as `git cat-file commit` gives it: its author, as the environment that makes
// git write the same author line, and its message, the bytes after the headers, as they are.
function commitParts(raw) {
  const end = raw.indexOf('\n\n');
  const head = (end < 0 ? raw : raw.subarray(0, end)).toString('utf8').split('\n');
  const line = head.find((l) => l.startsWith('author ')) ?? '';
  const m = /^author (.*) <([^>]*)> (\d+ [+-]\d{4})$/.exec(line);
  if (!m) throw new ConflabError('git', 'Git gave an answer Conflab could not read about a saved change.', { line });
  return {
    author: { GIT_AUTHOR_NAME: m[1], GIT_AUTHOR_EMAIL: m[2], GIT_AUTHOR_DATE: m[3] },
    message: end < 0 ? Buffer.alloc(0) : raw.subarray(end + 2),
    signed: head.some((l) => l.startsWith('gpgsig')),
  };
}

// Moves the folder, on conflab/<id> at `from`, to `to`, as switching to `to` would: only the files
// that differ between the two are written, and the person's own changes to other files (staged
// ones included) stay as they are. Git stops, changing nothing, when a file it would write has
// changes of the person's own, or is a file or folder of theirs it does not track (an ignored one
// included). -> { moved }, and when it did not move: `own`, the person's untracked or ignored
// files and folders in the way; `changed`, the tracked files they changed that are in the way;
// `busy`, what inProgress found (the folder is no longer where the turn left it when all are empty).
export async function moveTo(root, id, { from, to }) {
  checkId(id);
  checkSha(from);
  checkSha(to);
  await checkOnBranch(root, id);
  const stay = (more = {}) => ({ moved: false, own: [], changed: [], busy: null, ...more });
  if (await headSha(root) !== from) return stay();
  const busy = await inProgress(root);
  if (busy) return stay({ busy });
  const r = await timed(() => leaving(root, from, to, () => git(root, ['checkout', '-q', '--no-overwrite-ignore', '-B', codeBranch(id), to, '--'],
    { allowFail: true, timeoutMs: LONG })));
  if (r.code === 0) return { moved: true, own: [], changed: [], busy: null };
  refuseTooLong(r, codeBranch(id));
  const found = inTheWay(r.stderr);
  if (!found) throw new ConflabError('git', 'Could not move this folder on to the session\'s code.', { stderr: r.stderr });
  return stay(found);
}

// Pushes the head as read at the start, by sha, so a commit made meanwhile is
// never sent by accident.
// A lost race on the server's ref lock is retried as a plain push: by then the
// other push has landed, and the retry either succeeds or is a normal rejection.
// A rejected push is never permission to replace the remote tip, even when
// we still hold control. The caller pins the commit that it saved or reviewed.
// explain: a refusal fetches the session's code once more to name the person's files that
// combining it by hand would write over (notCombined, ownFilesInTheWay), for a refusal the person
// reads as it is.
export async function pushCode(root, id, { codeCommit, expectedHead, timeoutMs = LONG, explain = false } = {}) {
  checkId(id);
  checkSha(codeCommit);
  await checkOnBranch(root, id);
  const sha = await headSha(root);
  if (expectedHead != null && sha !== expectedHead) {
    throw new ConflabError('conflict', 'Something saved changes in this folder just now. Review the changes again before sharing.');
  }
  const conflict = async () => {
    let way = null;
    if (explain) {
      try {
        await fetchCode(root, id);
        const tip = await refSha(root, remoteRef(id));
        const clash = tip && await clashAt(root, tip);
        if (clash) return new ConflabError('conflict', `${clashText(clash, codeBranch(id))} Your changes were not shared. They are saved on this computer.`);
        const both = tip && await clashTogether(root, sha, tip);
        if (both) return new ConflabError('conflict', togetherText(both));
        if (tip) way = await ownFilesInTheWay(root, tip);
      } catch { /* the refusal stands without the names */ }
    }
    return notCombined(id, way);
  };
  if (sha === codeCommit) {
    // A read-only turn must never update or re-create the branch.
    if (await net(() => remoteSha(root, codeBranch(id))) !== sha) throw await conflict();
    return { sha, forced: false };
  }
  const spec = `${sha}:refs/heads/${codeBranch(id)}`;
  for (let attempt = 0; ; attempt++) {
    try {
      await net(() => git(root, ['push', 'origin', spec], { timeoutMs }));
      return { sha, forced: false };
    } catch (err) {
      if (isRefLockRace(err) && attempt < 2) continue;
      if (!isRejectedPush(err) && !isRefLockRace(err)) throw err;
      throw await conflict();
    }
  }
}

// `head` and `branch` (the current branch, null when detached), when given, are taken as known: a
// caller that has just asked git for them saves asking again.
export async function stepStatus(root, id, codeCommit, { head: knownHead, branch: knownBranch } = {}) {
  checkId(id);
  checkSha(codeCommit);
  const head = knownHead ?? await headSha(root);
  const notInStep = (reason, files = []) => ({ inStep: false, head, reason, files });
  // entries: what each file is, and inCommit: whether the commit has a folder, for the question about them.
  // half: those that are half done; busy: Git is still in the middle of that.
  const changes = async (entries) => {
    const half = [...new Set(entries.filter((e) => e.half).map((e) => e.path))];
    return {
      ...notInStep('local-changes', [...new Set(entries.map((e) => e.path))]), entries, inCommit: inNewFolder(entries) ? await foldersAt(root, head) : () => false,
      ...(half.length ? { half, busy: await inProgress(root) } : {}),
    };
  };
  await mendCrash(root);
  // Whatever is in the folder: nobody can work on this commit here.
  const clash = await clashAt(root, codeCommit);
  if (clash) return { ...notInStep('names'), clash };
  const inStep = { inStep: true, head, reason: null, files: [] };

  const branch = knownBranch === undefined ? await currentBranch(root) : knownBranch;
  if (branch !== codeBranch(id)) return notInStep('wrong-branch');
  if (head === codeCommit) {
    await takeLongPaths(root, head);   // a turn can have made one
    const at = await placeOf(root);
    const files = await changedEntries(root, head);
    await looked(root, at);
    return files.length ? changes(files) : inStep;
  }
  const known = await hasCommit(root, codeCommit);
  if (!known || await isAncestor(root, head, codeCommit)) {
    const files = await changedEntries(root, head);
    return files.length ? changes(files) : notInStep('behind');
  }
  if (await isAncestor(root, codeCommit, head)) return notInStep('ahead');
  // The banner prints the way to combine the two by hand, with the person's files in its way; while
  // Git is in the middle of that (or of anything else), how to finish or cancel it instead.
  const busy = await inProgress(root);
  if (busy) return { ...notInStep('local-commits'), busy };
  const together = await clashTogether(root, head, codeCommit);
  if (together) return { ...notInStep('local-commits'), together };
  return { ...notInStep('local-commits'), way: await ownFilesInTheWay(root, codeCommit, { head }) };
}

// Fast-forward only, and never over an ignored file of the person's own: that
// shows as 'local-changes' listing the files in the way.
export async function catchUp(root, id, codeCommit) {
  checkId(id);
  checkSha(codeCommit);
  // Known already: nothing to fetch, and the folder stays as it is.
  if (await clashAt(root, codeCommit)) return stepStatus(root, id, codeCommit);
  await fetchCode(root, id);
  const status = await stepStatus(root, id, codeCommit);
  if (status.reason === 'behind' && await hasCommit(root, codeCommit)) {
    const r = await timed(() => leaving(root, status.head, codeCommit, () => git(root, ['merge', '--ff-only', '--no-overwrite-ignore', codeCommit],
      { allowFail: true, timeoutMs: LONG })));
    if (r.code !== 0) {
      const long = tooLong(r.stderr);
      if (long) return { ...status, tooLong: long };
      const files = overwrittenPaths(r.stderr);
      if (files) return { ...status, reason: 'local-changes', files };
      throw new ConflabError('git', known(r.stderr) ?? 'This folder could not be brought up to date with the session. Your files are as they were, and Conflab tries again.', { stderr: r.stderr });
    }
    return stepStatus(root, id, codeCommit);
  }
  return status;
}

// Files that Git was told not to look at, and that one of `targets` has otherwise than this folder's last saved changes:
// Git would stop at them for ever, so they are put away with the rest.
async function hiddenInTheWay(root, targets) {
  const hidden = await notLookedAt(root);
  if (!hidden.size) return [];
  const names = new Set();
  for (const t of targets) for (const p of nulList((await git(root, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', t, '--'])).stdout)) names.add(p);
  return [...names].filter((p) => hidden.has(p) && lookAt(root, p));
}

// Only on the person's click. Nothing is deleted: uncommitted work (ignored files
// that would be overwritten included) goes to the stash, local commits to a new
// local branch, and only `conflab/<id>` is moved, with `reset --keep`, which stops
// rather than overwrite anything. If a step after the stash fails, the error
// carries `aside: { stashed, branch, branches }` so the page can say where the work went.
// What a "git stash pop" or a merge by hand left half done is ended first (settle), with both versions kept: `who`,
// the person's name, is in the name of a copy. kept: the folder, in the Git folder, with a file that still had Git's lines
// in it, or null.
export async function setAside(root, id, now, who) {
  checkId(id);
  const busy = await inProgress(root);
  if (busy) {
    throw new ConflabError('in-progress', busyText(busy, 'set your changes aside again'), { busy });
  }
  await fetchCode(root, id);
  const branch = codeBranch(id);
  const target = remoteRef(id);
  const clash = foldsNames(root) ? await clashAt(root, await refSha(root, target)) : null;
  if (clash) throw new ConflabError('names', clashText(clash, branch));
  // `branch` is the first aside branch made; `branches` lists every one (a detached
  // head and an unpushed local conflab/<id> can each need one).
  const result = { stashed: false, branch: null, branches: [], kept: null };
  const keep = async () => {
    const name = await asideName(root, id, now);
    await git(root, ['branch', name, 'HEAD']);
    result.branch ??= name;
    result.branches.push(name);
  };
  try {
    result.kept = (await settle(root, who))?.kept ?? null;
    const current = await currentBranch(root);
    // Commits made on a detached head belong to no branch: keep them before switching.
    if (current === null && !(await isAncestor(root, 'HEAD', target))) await keep();

    const targets = [target];
    const local = current !== branch ? await localBranchSha(root, branch) : null;
    if (local) targets.push(local);
    const head = foldsNames(root) ? await headSha(root) : null;
    if (head) {
      const own = [];
      for (const t of targets) own.push(...await inAnotherSpelling(root, head, SHA.test(t) ? t : await refSha(root, t)));
      if (own.length) throw notOver(own);
    }
    const entries = await changedEntries(root, head);
    // Git lists a project that is in the place of a file under the file's name.
    const isProject = (e) => fs.existsSync(path.join(root, ...e.path.split('/'), '.git'));
    const own = await inTheWayOf(root, [...targets, 'HEAD'], entries.filter(isProject).map((e) => (e.path.endsWith('/') ? e.path : `${e.path}/`)));
    // The stash takes no folder that is a project of its own.
    const projects = own.filter((p) => p.endsWith('/'));
    if (projects.length) throw notOver(projects);
    const files = [...entries, ...[...own, ...await hiddenInTheWay(root, targets)].map((p) => ({ path: p }))];
    // Only the name of these new files is in the index ("git add -N"): marked they would be put away as empty ones.
    const names = entries.filter((e) => e.named).map((e) => e.path);
    if (names.length) await unmark(root, names);
    if (files.length) await putAway(root, id, now, files, () => { result.stashed = true; });
    // Git must know what the files are like now, also after a try that did not end: "reset --keep" does not look.
    await git(root, ['update-index', '-q', '--refresh'], { allowFail: true, timeoutMs: LONG });

    // Never reset whatever other branch the clone happens to be on.
    if (current !== branch) await switchToCodeBranch(root, id);
    if (!(await isAncestor(root, 'HEAD', target))) await keep();
    const r = await leaving(root, null, target, () => git(root, ['reset', '--keep', target], { allowFail: true }));
    if (r.code !== 0) refuseTooLong(r, branch);
    if (r.code !== 0) throw new GitError(['reset', '--keep', target], r.code, r.stdout, r.stderr);
  } catch (err) {
    err.aside = { ...result, branches: [...result.branches] };
    throw err;
  }
  return result;
}

export { latestAside };
export { foldsNames as foldsHere };

// ---- A person's own files, before a session is started or joined ------------------------------

// The new files that were files of the project under another name, renamed or moved in the folder: Git sees a deleted file
// and a new one. The two belong together: only with both of them is nothing missing from the project.
async function movedHere(root, entries) {
  const gone = entries.filter((e) => e.gone).map((e) => e.path);
  const fresh = entries.filter((e) => e.fresh && !e.path.endsWith('/')).map((e) => e.path);
  if (!gone.length || !fresh.length) return new Set();
  const head = await filesOf(root, 'HEAD');
  return onItsDisk(root, async (dir) => {
    const env = { GIT_INDEX_FILE: path.join(dir, 'moved'), GIT_LITERAL_PATHSPECS: '1' };
    await git(root, ['update-index', '-z', '--index-info'], { env, input: nul(gone.filter((p) => head.has(p)).map((p) => `${head.get(p).mode} ${head.get(p).id} 0\t${p}`)) });
    await git(root, ['add', '-f', '-N', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: nul(fresh) });
    const f = nulList((await git(root, ['diff', '--no-ext-diff', '--no-textconv', '-M', '--diff-filter=R', '--name-status', '-z'], { env, timeoutMs: LONG })).stdout);
    return new Set(f.filter((_, n) => n % 3 === 2));   // R100, old name, new name
  });
}

async function ownKinds(root, entries) {
  const moved = await movedHere(root, entries);
  // A new file in a folder that takes the place of a deleted file cannot stay: that file comes back.
  const gone = new Set(entries.filter((e) => e.gone).map((e) => e.path));
  const stays = (e) => e.fresh && !moved.has(e.path) && !foldersOf(e.path).some((dir) => gone.has(dir));
  return { fresh: entries.filter(stays), changed: entries.filter((e) => !stays(e)) };
}

// The person's own files in this folder (`entries`: changedEntries at the commit `head`), to ask them about before a
// session is started or joined: { id (of this very list: the answer names it), fresh (how many new files, which can
// stay here), changed (how many others, which are put away), rows (the first ones: { name ("dir/": a whole new
// folder), files }), more (how many lines are left), whole (only when true: too many to name, so whole folders stay) }.
const OWN_ROWS = 6;
export async function ownFiles(root, head, entries, most) {
  const { fresh, changed } = await ownKinds(root, entries);
  const list = inFolders(entries, inNewFolder(entries) ? await foldersAt(root, head) : () => false);
  const id = createHash('sha256').update(JSON.stringify([fresh, changed].map((l) => l.map((e) => e.path).sort()))).digest('hex').slice(0, 32);
  return {
    id, fresh: fresh.length, changed: changed.length,
    rows: list.slice(0, OWN_ROWS).map(({ name, files }) => ({ name, files })), more: Math.max(0, list.length - OWN_ROWS),
    ...(fresh.length > most && { whole: true }),
  };
}

// Whether Git is in the middle of something here, or left a file half done: nothing is put away then. -> why, or null.
export async function halfDone(root, entries, then) {
  const busy = await inProgress(root);
  if (busy) return busyText(busy, then);
  return entries.some((e) => e.half)
    ? 'Two versions of a file are only half combined in this folder (Git marks the places with <<<<<<< and >>>>>>>). '
      + `Finish that in your editor and save it with "git add" and "git commit", then ${then}.` : null;
}

// What clearFolder is doing is noted in Conflab's own folder until the session is open: after a crash the next start of
// Conflab finds it there, and puts all of it back. -> the note, or null.
const noteFile = async (root, name) => path.join(await gitDir(root), 'conflab', name);
const CLEARING = 'clearing.json';
const KEPT = 'kept-files.json';
const readNote = async (root, name) => {
  try { return JSON.parse(await fsp.readFile(await noteFile(root, name), 'utf8')); } catch { return null; }
};
const writeNote = async (root, name, value) => {
  const file = await noteFile(root, name);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await writeWhole(file, JSON.stringify(value));
};
const dropNote = async (root, name) => fsp.rm(await noteFile(root, name), { force: true });
export async function notCleared(root) {
  const note = await readNote(root, CLEARING);
  return note && isValidId(note.id) && Array.isArray(note.kept) && Array.isArray(note.staged) ? note : null;
}

export const clearingTold = (root) => dropNote(root, CLEARING);

// All of what clearFolder did as `note` says, undone: only while the folder is on the same branch and commit as then.
export async function undoClearing(root, note, who) {
  const aside = await latestAside(root, note.id);
  // The changed files first: a copy that has to be made of one is kept back too.
  if (aside && aside.sha !== note.last) await bringBackAside(root, aside.sha, who, (files) => keepHere(root, files), { asItWas: true });
  if (note.kept.length) {
    const mine = new Set(note.kept.map(keepLine));
    const { file, text } = await excludeFile(root);
    if (text !== null) await writeExclude(file, text.split('\n').filter((l) => !mine.has(l)).join('\n'));
  }
  // What was marked for the next save.
  if (note.staged.length) {
    const lines = [...note.staged.filter((s) => !s.is).map((s) => `0 ${'0'.repeat(note.head.length)}\t${s.p}`), ...note.staged.filter((s) => s.is).map((s) => `${s.is.mode} ${s.is.id} 0\t${s.p}`)];
    await git(root, ['update-index', '-z', '--index-info'], { input: nul(lines), timeoutMs: LONG });
    await git(root, ['update-index', '-q', '--refresh'], { allowFail: true, timeoutMs: LONG });
  }
  await dropNote(root, CLEARING);
}

// Where a person's own files are that could not be put back. note: { away, kept }
export const whereTheyAre = ({ away, kept }) => [
  away ? 'The files you had changed are put away safely on this computer: "git stash pop" in this folder brings them back, and so does "Bring my changes back" once you are in the session.' : '',
  kept.length ? `Your new files are still in this folder, and Git passes over them now: ${nameList(kept)}.` : '',
].filter(Boolean).join(' ');

// Only on the person's click: makes the folder clean for session `id`. New files stay where they are and are kept out of
// Git here (keepHere); everything else is put away (putAway), where bringBack finds it in that session. Nothing is
// deleted. most: how many names are kept one by one; above that, whole new folders are.
// -> { kept: [names], away (whether something was put away), undo() (all of it as it was before), done() (the session is
// open, or the person was told where their files are) }. When it cannot be done, that is undone already.
export async function clearFolder(root, id, now, entries, { head, branch, who, most }) {
  checkId(id);
  const { fresh, changed } = await ownKinds(root, entries);
  let kept = fresh.map((e) => e.path);
  if (kept.length > most) kept = inFolders(fresh, await foldersAt(root, head)).map((r) => r.name);
  if (kept.length > most) {
    throw new ConflabError('dirty', `This folder has ${fresh.length} new files that are not saved in Git: too many to leave out one by one. `
      + 'Name their folders in a file called .gitignore and save that in Git, or move them out of this folder. Then try again.');
  }
  const had = new Set((kept.length ? (await excludeFile(root)).text ?? '' : '').split(/\r?\n/));
  const staged = (await changes(root, ['diff-index', '--cached', 'HEAD'])).filter(({ was, is }) => was?.mode !== PROJECT && is?.mode !== PROJECT).map(({ p, is }) => ({ p, is }));
  const note = { id, head, branch, last: (await latestAside(root, id))?.sha ?? null, kept: kept.filter((p) => !had.has(keepLine(p))), staged };
  const out = { kept: [], away: false };
  out.undo = () => undoClearing(root, note, who);
  out.done = async () => {
    if (out.away && out.kept.length) await writeNote(root, KEPT, { id, kept: out.kept });
    await dropNote(root, CLEARING);
  };
  await writeNote(root, CLEARING, note);
  try {
    if (changed.length) {
      const names = changed.filter((e) => e.named).map((e) => e.path);
      if (names.length) await unmark(root, names);
      await putAway(root, id, now, changed, () => { out.away = true; }, { anew: true });
    }
    if (kept.length) {
      await keepHere(root, kept);
      out.kept = kept;
    }
    const left = await changedEntries(root, head);
    if (left.length) {
      throw new ConflabError('dirty', `Conflab cannot put these away for you: ${nameList(left.map((e) => e.path))}. `
        + 'They changed just now, or are a Git project of their own inside this one. Save them in Git, or move them out of this folder, then try again.');
    }
    return out;
  } catch (err) {
    try {
      await out.undo();
    } catch (again) {
      await dropNote(root, CLEARING);
      throw new ConflabError('dirty', `Conflab could not make this folder ready, nor put everything back as it was. ${whereTheyAre(out)}`, { technical: `${err.message}\n${again.message}` });
    }
    throw err;
  }
}

// Only on the person's click: what Set aside put away last comes back (bring-back.mjs), and what a "git stash pop" or a
// merge by hand left half done is ended, with both versions kept. A merge or rebase that the person is in the middle of
// is left alone. `who`: the person's name, for the names of copies. -> { back, copies, stays, kept, out (new files that
// clearFolder kept when it put these away, and that Git still passes over) }
export async function bringBack(root, id, who) {
  checkId(id);
  await checkOnBranch(root, id);
  const busy = await inProgress(root);
  if (busy) throw new ConflabError('in-progress', busyText(busy, 'bring your changes back'), { busy });
  await mendCrash(root);
  const clash = foldsNames(root) ? await clashAt(root, await headSha(root)) : null;
  if (clash) throw new ConflabError('names', clashText(clash, codeBranch(id)));
  const half = await settle(root, who);
  const aside = await latestAside(root, id);
  if (!half && !aside) throw new ConflabError('nothing-aside', 'There are no changes of yours to bring back here.');
  // Half done was the way back of something else: what Conflab put away stays there.
  if (half && !(aside && await isFrom(root, aside.sha, half.theirs))) return { back: [], copies: half.copies, stays: half.stays, kept: half.kept };
  const r = await bringBackAside(root, aside.sha, who, (files) => keepHere(root, files));
  const copies = [...r.copies, ...(half?.copies ?? []).filter((c) => !r.copies.some((x) => x.name === c.name))];
  const note = await readNote(root, KEPT);
  let out = [];
  if (note?.id === id && Array.isArray(note.kept)) {
    const lines = new Set(((await excludeFile(root).catch(() => null))?.text ?? '').split(/\r?\n/));
    out = note.kept.filter((p) => lines.has(keepLine(p)));
    await dropNote(root, KEPT);
  }
  return { ...r, copies, kept: half?.kept ?? null, ...(out.length && { out }) };
}
