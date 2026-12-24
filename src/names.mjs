// Names of files that this computer cannot hold as Git has them.
// - Two names that are one file here ("Notes.txt" and "notes.txt" on a Mac and on Windows; on a Mac also two
//   ways to store an accent). Nobody can work on such a commit here: whatever Git is told about one name is done
//   to the file of both. So Conflab looks for them in the commit itself, and then leaves the folder alone.
// - An accent stored as a character of its own ("e" and an accent). A Mac takes both ways for one file, but Git
//   on a Mac reads every name the usual way and then sees a new file. Conflab's own git calls read the names as
//   they are in a project that has one (codesync.changedPaths, readNamesAsStored).
// - A name that is too long. Git then brings in nothing at all.
// The person's own git knows nothing of this. When it takes the folder past such a commit, it can delete one name and
// with it the file of both: what is missing then is put back, and is no deletion of the person's (putTwinsBack).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { git } from './git.mjs';
import { gitFolders } from './git-settings.mjs';

const nulList = (out) => out.split('\0').filter(Boolean);
const nul = (names) => names.map((n) => `${n}\0`).join('');
const inFolder = (root, p) => path.join(root, ...p.split('/'));
const there = (file) => fsp.lstat(file).catch(() => null);
const plain = (p) => /^[\x00-\x7f]*$/.test(p);
const usual = (p) => (plain(p) ? p : p.normalize('NFC'));
// The same for all names that may be one file, and for some that are not ("\u00df" and "ss"): the disk has the last word
// (oneFile).
export const fold = (p) => (plain(p) ? p.toLowerCase() : p.normalize('NFD').toLowerCase().toUpperCase().toLowerCase().normalize('NFC'));

// What stands at `p` in the folder, or undefined: also when a folder on its way is a file by now (ENOTDIR, which
// throwIfNoEntry does not cover).
export function lookAt(root, p) {
  try {
    return fs.lstatSync(path.join(root, ...p.split('/')), { throwIfNoEntry: false });
  } catch (err) {
    if (err.code === 'ENOTDIR') return undefined;
    throw err;
  }
}

// The folders that the file `p` is in, the nearest first.
export function foldersOf(p) {
  const out = [];
  for (let end = p.lastIndexOf('/'); end > 0; end = p.lastIndexOf('/', end - 1)) out.push(p.slice(0, end));
  return out;
}

// Conflab's own places in the git folder: all of it, and for what is set aside here.
const ours = (root) => path.join(gitFolders(root)?.own ?? path.join(root, '.git'), 'conflab');
const place = (root) => path.join(ours(root), 'apart');

// The names in `names` that fold to the same as `p`: nearly always one or none. And whether `p` itself is one.
const alike = (names, p) => [names.by?.get(fold(p)) ?? []].flat();
const has = (names, p) => alike(names, p).includes(p);

// Whether two names can be one file in this folder at all. If not (Linux), nothing here costs anything.
const disks = new Map();
export function foldsNames(root) {
  if (!disks.has(root)) {
    const id = (name) => { try { return fs.statSync(path.join(root, name), { bigint: true }).ino; } catch { return null; } };
    const at = id('.git');
    disks.set(root, process.platform === 'darwin' || (at !== null && at === id('.GIT')));
  }
  return disks.get(root);
}

// Runs `fn` with a new empty folder on the disk the project's files are on. In the git folder nothing sees it; when that
// is on another disk (a worktree), it is in the project, and Git is told to pass over it.
const PASS_OVER = '# A folder of Conflab\'s, in use for a moment.\n*\n';
const oneDisk = (root) => {
  const own = gitFolders(root)?.own;
  return !own || fs.statSync(root).dev === fs.statSync(own).dev;
};
const mine = new Set();   // folders this process is at
export async function onItsDisk(root, fn) {
  const inside = !oneDisk(root);
  if (!inside) await fsp.mkdir(place(root), { recursive: true });
  const dir = await fsp.mkdtemp(inside ? path.join(root, '.conflab-') : path.join(place(root), 'try-'));
  mine.add(dir);
  try {
    if (inside) await fsp.writeFile(path.join(dir, '.gitignore'), PASS_OVER);
    return await fn(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
    mine.delete(dir);
  }
}

// Whether `a` and `b`, paths that fold to the same, are one file: asked of the disk with two names, once.
const asked = new Map();
async function oneFile(root, a, b) {
  const [x, y] = [a.split('/'), b.split('/')];
  for (let i = 0; i < x.length; i++) {
    if (x[i] === y[i]) continue;
    const key = [root, ...[x[i], y[i]].sort()].join('\0');
    if (!asked.has(key)) {
      asked.set(key, await onItsDisk(root, async (dir) => {
        await fsp.writeFile(path.join(dir, x[i]), '');
        return !!await there(path.join(dir, y[i]));
      }));
    }
    if (!asked.get(key)) return false;
  }
  return true;
}

// What there is to know about the names of a commit:
// clash: two names (files or folders) that are one here, or null.
// groups: the files among them, as lists of names. accents: an accent is stored as a character of its own.
// by: every name, folders too, by its fold (a list when there are several); null when this computer keeps all names
// apart. folders: the names that are folders. longest: the longest name.
const NOTHING = { clash: null, groups: [], accents: false, by: null, folders: null, longest: '' };
const longest = (names) => names.reduce((a, b) => (b.length > a.length ? b : a), '');

// Adds `p` and the folders it is in to `by` and `folders`.
function add(by, folders, p) {
  for (let end = p.length; end > 0; end = p.lastIndexOf('/', end - 1)) {
    const name = p.slice(0, end);
    if (end < p.length) folders.add(name);
    const f = fold(name);
    const had = by.get(f);
    if (had === undefined) by.set(f, name);
    else if ([had].flat().includes(name)) break;   // so its folders are known too
    else by.set(f, [had, name].flat());
  }
}

async function sortOut(root, files) {
  const by = new Map();
  const folders = new Set();
  let accents = false;
  for (const p of files) {
    if (p !== usual(p)) accents = true;
    add(by, folders, p);
  }
  const same = [];
  for (const names of by.values()) {
    if (!Array.isArray(names)) continue;
    const sets = [];
    for (const n of names) {
      let set = null;
      for (const s of sets) if (await oneFile(root, s[0], n)) { set = s; break; }
      if (set) set.push(n);
      else sets.push([n]);
    }
    same.push(...sets.filter((s) => s.length > 1));
  }
  const isFile = same.length ? new Set(files) : null;
  return {
    clash: same.sort((a, b) => a[0].length - b[0].length)[0]?.slice(0, 2) ?? null,
    groups: same.map((s) => s.filter((n) => isFile.has(n))).filter((s) => s.length > 1),
    accents, by, folders, longest: longest(files),
  };
}

const KEPT = 4;
const known = new Map();   // root -> commit -> what is known about its names
function keep(root, sha, names) {
  if (!known.has(root)) known.set(root, new Map());
  const of = known.get(root);
  of.delete(sha);
  of.set(sha, names);
  if (of.size > KEPT) of.delete(of.keys().next().value);
  return names;
}

// The names of the commit (or tree) `sha`: one git process, once per commit. A commit that is not here yet has none.
export async function namesAt(root, sha) {
  if (!foldsNames(root)) return NOTHING;
  const had = known.get(root)?.get(sha);
  if (had) return had;
  const r = await git(root, ['ls-tree', '-r', '-z', '--name-only', sha, '--'], { allowFail: true });
  return r.code === 0 ? keep(root, sha, await sortOut(root, nulList(r.stdout))) : NOTHING;
}

// Whether one of `files` is a name that `names` has in another spelling: rare, and only then is Git asked again.
const doubtful = (names, files) => files.some((p) => {
  for (let end = p.length; end > 0; end = p.lastIndexOf('/', end - 1)) {
    const had = alike(names, p.slice(0, end));
    if (had.includes(p.slice(0, end))) return false;
    if (had.length) return true;
  }
  return false;
});

// The names that `next` brings and `names` does not have, where something is on the disk already that is not the same
// kind of thing: for the caller to compare the spelling.
export async function spelledOtherwise(root, names, next) {
  const out = [];
  const on = new Map([['', true]]);   // folders: whether they are there
  const isThere = async (p) => {
    if (!on.has(p)) on.set(p, await isThere(p.slice(0, Math.max(p.lastIndexOf('/'), 0))) && !!await there(inFolder(root, p)));
    return on.get(p);
  };
  for (const n of [...next.by?.values() ?? []].flat()) {
    if (alike(names, n).length && (has(names, n) || await oneFile(root, alike(names, n)[0], n))) continue;
    if (!await isThere(n)) continue;
    if (!next.folders.has(n) || !(await there(inFolder(root, n)))?.isDirectory()) out.push(n);
  }
  return out;
}

// Two names in the index that are one file here, or null, when `files` were just added on top of a commit with `names`.
export async function clashInIndex(root, names, files) {
  if (!names.by || !doubtful(names, files)) return null;
  return (await sortOut(root, nulList((await git(root, ['ls-files', '-z', '--cached'])).stdout))).clash;
}

// The names of `sha`, a commit whose `files` differ from the one with `names`: no git process in the usual case. One that
// was deleted stays among them.
export async function namesAfter(root, sha, names, files) {
  if (!names.by) return NOTHING;
  if (doubtful(names, files)) return namesAt(root, sha);
  const [by, folders] = [new Map(names.by), new Set(names.folders)];
  for (const p of files) add(by, folders, p);
  return keep(root, sha, { ...names, by, folders, longest: longest([names.longest, ...files]), accents: names.accents || files.some((p) => p !== usual(p)) });
}

// Two names that are one file here once the commits `a` and `b` are put together, or null. Only when a name of one is in
// the other in another spelling is Git asked for the commit both come from: a renamed file is one name.
export async function clashTogether(root, a, b) {
  const [x, y] = [await namesAt(root, a), await namesAt(root, b)];
  if (!x.by || !y.by) return null;
  if (x.clash || y.clash) return x.clash ?? y.clash;
  const files = (n) => [...n.by.values()].flat().filter((p) => !n.folders.has(p));
  if (!doubtful(y, files(x).filter((p) => !has(y, p)))) return null;
  const from = await namesAt(root, (await git(root, ['merge-base', a, b], { allowFail: true })).stdout.trim() || a);
  const stays = (n, other) => files(n).filter((p) => has(other, p) || !has(from, p));
  return (await sortOut(root, [...new Set([...stays(x, y), ...stays(y, x)])].sort())).clash;
}

// ---- accents ----------------------------------------------------------------------------------

// A Mac program may store an accent its own way in the name of a file it makes. Git usually reads past that, but
// not while the names are read as they are. So such a name is stored here as Git has it, or the usual way when it
// is new. Only the name of the same file is written: nothing is copied, taken away or written over. A second
// spelling that was marked for the next commit loses the mark. -> whether anything was done.
export async function respell(root, entries, names) {
  let done = false;
  const marked = [];
  for (const { xy, path: p } of entries) {
    if (plain(p) || (xy !== '??' && xy !== 'A ')) continue;
    let at = '';
    for (const part of p.split('/')) {
      const want = alike(names, at + part).find((n) => usual(n) === usual(at + part)) ?? at + usual(part);
      if (xy === '??' && want !== at + part && await sameFile(inFolder(root, at + part), inFolder(root, want))) {
        await fsp.rename(inFolder(root, at + part), inFolder(root, want)).then(() => { done = true; }, () => {});
      }
      at = `${want}/`;
    }
    if (xy === 'A ' && at !== `${p}/` && await sameFile(inFolder(root, p), inFolder(root, at.slice(0, -1)))) marked.push(p);
  }
  if (marked.length) await git(root, ['update-index', '--force-remove', '-z', '--stdin'], { input: nul(marked) });
  return done || marked.length > 0;
}

async function sameFile(a, b) {
  const [x, y] = await Promise.all([a, b].map((f) => fsp.lstat(f, { bigint: true }).catch(() => null)));
  return !!x && !!y && x.dev === y.dev && x.ino === y.ino;
}

// ---- leaving a commit with two names for one file ---------------------------------------------

const CHANGED = 'A file in this folder changed just now. Conflab left it as it is, and tries again.';

// Of the files of `names.groups` in the folder at the commit `head`: `left`, the ones that nobody changed (exactly
// what Git has for one of the names, and nothing said to Git about any of them), as [{ names, blobs, at }]; and
// `own`, all names of the others. Those are the person's.
export async function sortFiles(root, head, names) {
  if (!names.groups.length) return { left: [], own: [] };
  const all = new Set(names.groups.flat());
  const read = async (args, field) => {
    const found = new Map();
    for (const line of nulList((await git(root, args)).stdout)) {
      const name = line.slice(line.indexOf('\t') + 1);
      if (all.has(name)) found.set(name, field(line.slice(0, line.indexOf('\t')).split(' ')));
    }
    return found;
  };
  // "<mode> blob <id>" and "<H, or a letter for a file Git was told not to look at> <mode> <id> <stage>".
  const saved = await read(['ls-tree', '-r', '-z', head, '--'], ([mode, , id]) => `H ${mode} ${id} 0`);
  const index = await read(['ls-files', '-s', '-v', '-z'], (f) => f.join(' '));
  const out = { left: [], own: [] };
  for (const group of names.groups.filter((g) => saved.has(g[0]))) {   // the others are folders
    const blobs = group.map((n) => ({ name: n, id: saved.get(n)?.split(' ')[2] }));
    const file = inFolder(root, group[0]);
    if (group.every((n) => index.get(n) === saved.get(n)) && await isOneOf(root, file, blobs)) out.left.push({ names: group, blobs, at: await onDisk(root, group) });
    else out.own.push(...group);
  }
  return out;
}

// Whether `file` holds exactly what Git has for one of `blobs` (with what Git does to line ends, by the name).
async function isOneOf(root, file, blobs) {
  const st = await there(file);
  if (!st?.isFile() && !st?.isSymbolicLink()) return false;
  for (const { name, id } of blobs) {
    const r = st.isFile() ? await git(root, ['hash-object', `--path=${name}`, '--', file], { allowFail: true })
      : await git(root, ['hash-object', '--stdin'], { input: await fsp.readlink(file), allowFail: true });
    if (r.stdout.trim() === id) return true;
  }
  return false;
}

// The one of `group` that the disk shows.
async function onDisk(root, group) {
  for (const n of group) {
    if ((await fsp.readdir(path.dirname(inFolder(root, n))).catch(() => [])).includes(n.split('/').at(-1))) return n;
  }
  return group[0];
}

// Moves a file, never over another. To another disk it is copied, and taken away here only once the copy is on that disk
// and the same byte for byte. A half made copy never has the name `to`.
async function move(root, from, to) {
  if (await there(to)) return;
  await fsp.mkdir(path.dirname(to), { recursive: true });
  if (oneDisk(root)) { await fsp.rename(from, to); return; }
  const link = (await fsp.lstat(from)).isSymbolicLink();
  const copy = async (dir) => {
    const made = path.join(dir, 'copy');
    await fsp.rm(made, { force: true });
    if (link) await fsp.symlink(await fsp.readlink(from), made);
    else {
      await fsp.copyFile(from, made);
      const file = await fsp.open(made, 'r');
      try { await file.sync(); } finally { await file.close(); }
    }
    await fsp.rename(made, to);
  };
  await (to.startsWith(ours(root)) ? copy(path.dirname(to)) : onItsDisk(root, copy));
  const text = (f) => (link ? fsp.readlink(f, 'buffer') : fsp.readFile(f));
  if (!(await text(to)).equals(await text(from))) throw new ConflabError('conflict', CHANGED);
  await fsp.rm(from);
}

// Runs `run`, a git command that takes the folder from the commit `head` with `names` to another with the names
// `next` ({ allowFail: true }). Git would see a change in the files that nobody changed, delete one name and with
// it the file of both, or stop at a file whose accent is stored the other way from now on. So those files are
// first moved to Conflab's own place, where they stay. putBack ends it, also after a crash.
export async function leave(root, head, names, next, run) {
  const groups = [...names.groups];
  if (next.by && (names.accents || next.accents)) {
    const have = new Set(groups.flat());
    for (const n of [...names.by.values()].flat()) {
      const to = plain(n) || have.has(n) ? [] : alike(next, n);
      if (!to.includes(n) && to.some((t) => usual(t) === usual(n))) groups.push([n]);
    }
  }
  if (!groups.length) return run();
  const { left } = await sortFiles(root, head, { groups });
  if (!left.length) return run();
  await fsp.mkdir(place(root), { recursive: true });
  const dir = await fsp.mkdtemp(path.join(place(root), `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-`));
  mine.add(dir);
  try {
    await fsp.writeFile(path.join(dir, 'new.json'), JSON.stringify({ files: left.map(({ names: n, at }) => ({ names: n, at })) }));
    await fsp.rename(path.join(dir, 'new.json'), path.join(dir, 'moved.json'));
    try {
      for (const [i, f] of left.entries()) {
        await move(root, inFolder(root, f.at), path.join(dir, String(i)));
        if (!await isOneOf(root, path.join(dir, String(i)), f.blobs)) throw new ConflabError('conflict', CHANGED);
      }
      return await run();
    } finally {
      await putBack(root, dir);
    }
  } finally {
    mine.delete(dir);
  }
}

// Git's index still has all the names, so the folder is still at the commit it was to leave: the files go back,
// never over one that is there. It has left: the names Git still has get their files, never over one that is
// there, and what was moved stays where it is.
async function putBack(root, dir) {
  const { files } = JSON.parse(await fsp.readFile(path.join(dir, 'moved.json'), 'utf8'));
  const index = new Set(nulList((await git(root, ['ls-files', '-z', '--cached'])).stdout));
  if (files.every((f) => f.names.every((n) => index.has(n)))) {
    for (const [i, f] of files.entries()) {
      if (await there(path.join(dir, String(i)))) await move(root, path.join(dir, String(i)), inFolder(root, f.at));
    }
  } else {
    await writeMissing(root, files.flatMap((f) => f.names));
  }
  await fsp.rename(path.join(dir, 'moved.json'), path.join(dir, 'done.json'));
}

// Writes those of `names` that Git's index has and the folder has not.
async function writeMissing(root, names) {
  // Its exit code also tells of names that are there, or gone from Git.
  await git(root, ['checkout-index', '-q', '-z', '--stdin'], { input: nul(names), allowFail: true });
  // One still missing would look like a file that the person deleted.
  const missing = nulList((await git(root, ['ls-files', '-z', '--deleted'])).stdout).filter((n) => names.includes(n));
  if (missing.length) throw new ConflabError('git', `Conflab could not write "${missing[0]}" in this folder. It tries again.`);
}

// Ends what a crash left half done. One look at a folder that is hardly ever there. No other Conflab is at it:
// there is one per folder (lock.mjs).
export async function mendCrash(root) {
  if (!oneDisk(root)) {
    for (const name of (await fsp.readdir(root)).filter((n) => /^\.conflab-\w{6}$/.test(n))) {
      const dir = path.join(root, name);
      if (!mine.has(dir) && await fsp.readFile(path.join(dir, '.gitignore'), 'utf8').catch(() => null) === PASS_OVER) await fsp.rm(dir, { recursive: true, force: true });
    }
  }
  for (const name of await fsp.readdir(place(root)).catch(() => [])) {
    const dir = path.join(place(root), name);
    // What onItsDisk was given: never the only copy of anything.
    if (name.startsWith('try-') && !mine.has(dir)) await fsp.rm(dir, { recursive: true, force: true });
    if (mine.has(dir) || !await there(path.join(dir, 'moved.json'))) continue;
    // The git command of a Conflab that was ended goes on by itself, and is not to be disturbed.
    const lock = path.join(gitFolders(root).own, 'index.lock');
    if (await there(lock)) throw new ConflabError('busy', `A Git command is still at work in this folder, or was cut short. Wait a moment. If this stays, close other programs that use this folder and delete the file ${lock}`);
    await putBack(root, dir);
  }
}

// ---- a name that went with the other one ------------------------------------------------------

// Where HEAD is on its way: the end of Git's own list of its moves (the reflog), as its size and last line. Where Git
// keeps none: the times of the files it writes when HEAD moves. null on a computer that keeps all names apart.
const moves = (root) => fsp.readFile(path.join(gitFolders(root).own, 'logs', 'HEAD'), 'latin1').catch(() => null);
const endOf = (list) => `${list.length} ${list.trimEnd().split('\n').at(-1)}`;
export async function placeOf(root) {
  if (!foldsNames(root)) return null;
  const list = await moves(root);
  if (list !== null) return endOf(list);
  const { own, common } = gitFolders(root);
  const head = await fsp.readFile(path.join(own, 'HEAD'), 'utf8').catch(() => '');
  const branch = /^ref: (.+)$/m.exec(head)?.[1] ?? 'HEAD';
  const files = [path.join(own, 'HEAD'), path.join(common, branch), path.join(own, 'reftable', 'tables.list')];
  const times = await Promise.all(files.map((f) => fsp.stat(f, { bigint: true }).then((s) => `${s.ino}.${s.ctimeNs}`, () => '-')));
  return `no list ${times.join(' ')}`;
}

// The note of the place at the last look. Whatever was missing then is known for what it is.
const noteAt = (root) => path.join(ours(root), 'looked-at');
const note = (root) => fsp.readFile(noteAt(root), 'latin1').catch(() => '');
export const isLookedAt = async (root, at) => at === null || await note(root) === at;
export async function looked(root, at) {
  if (await isLookedAt(root, at)) return;
  await fsp.mkdir(ours(root), { recursive: true });
  await fsp.writeFile(`${noteAt(root)}.new`, at, 'latin1');
  await fsp.rename(`${noteAt(root)}.new`, noteAt(root));
}

// The commits HEAD stood on since the last look, the one at that look too. When the note does not say: all in Git's
// list, or, where there is none, all of the project's history.
async function stoodOn(root) {
  const ids = (text) => [...text.matchAll(/^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) /gm)].flatMap((m) => [m[1], m[2]]);
  const [last, list] = [await note(root), await moves(root) ?? ''];
  const size = parseInt(last, 10) || 0;
  const known = size > 0 && endOf(list.slice(0, size)) === last;
  const found = known ? [ids(last.slice(last.indexOf(' ') + 1)).at(-1), ...ids(list.slice(size))] : ids(list);
  const commits = [...new Set(found)].filter((id) => id && !/^0+$/.test(id));
  if (commits.length) return commits;
  const r = await git(root, ['rev-list', 'HEAD', '--exclude=conflab-data/*', '--branches', '--exclude=*/conflab-data/*', '--remotes'], { allowFail: true });
  return r.stdout.split('\n').filter(Boolean);
}

const AT_ONCE = 200;   // commits asked of one git process: the answer can be long

// Puts back those of the files `gone`, all in `commit`, that are missing in this folder and had their other name in a
// commit that HEAD stood on since the last look: only then can Git have taken the file of both away. The other name can
// be a folder's ("lib/a" beside a file "Lib"), and the missing file can be in a folder whose other name was a file. The
// caller notes the place `at` (looked), so the next deletion is the person's. -> whether anything was put back.
export async function putTwinsBack(root, at, commit, gone) {
  if (!gone.length || await isLookedAt(root, at)) return false;
  const missing = [];
  for (const p of gone) if (!await there(inFolder(root, p))) missing.push(p);
  if (!missing.length) return false;
  const others = new Map(missing.flatMap((p) => [p, ...foldersOf(p)]).map((p) => [fold(p), new Set()]));
  const commits = await stoodOn(root);
  for (let i = 0; i < commits.length; i += AT_ONCE) {
    // The names each of them has and `commit` has not. One that is gone from Git is passed over.
    const { stdout } = await git(root, ['diff-tree', '--stdin', '-r', '-z', '--no-commit-id', '--name-only', '--no-renames', '--diff-filter=A'],
      { input: commits.slice(i, i + AT_ONCE).map((c) => `${c} ${commit}\n`).join(''), allowFail: true });
    for (const n of new Set(nulList(stdout))) {
      others.get(fold(n))?.add(n);
      for (const at of foldersOf(n)) others.get(fold(at))?.add(`${at}/`);
    }
  }
  const other = async (p, names) => {
    for (const n of names) if (n !== p && await oneFile(root, n, p)) return true;
    return false;
  };
  // A file that is still in the place of a folder did not go: the person can have put it there.
  const wasFile = new Map();
  for (const at of new Set(missing.flatMap(foldersOf))) {
    const st = await there(inFolder(root, at));
    wasFile.set(at, (!st || st.isDirectory()) && await other(at, [...others.get(fold(at))].filter((n) => !n.endsWith('/'))));
  }
  const back = [];
  for (const p of missing) {
    if (foldersOf(p).some((at) => wasFile.get(at)) || await other(p, [...others.get(fold(p))].map((n) => n.replace(/\/$/, '')))) back.push(p);
  }
  if (!back.length) return false;
  await git(root, ['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul', commit], { input: nul(back), env: { GIT_LITERAL_PATHSPECS: '1' } });
  await writeMissing(root, back);
  return true;
}

// The files of the commit `a` that `b` has not.
export async function goneBetween(root, a, b) {
  const [was, now] = [await namesAt(root, a), await namesAt(root, b)];
  return [...was.by?.values() ?? []].flat().filter((p) => !was.folders.has(p) && !has(now, p));
}

// ---- paths longer than Windows allows ----------------------------------------------------------

// Conflab's own git calls take them (git.mjs: longPaths). The person's own git does not unless it is told: it then takes
// such a file for deleted, and "git add -A" would delete it for everyone. So it is told, in this clone only, once the
// session's commit `sha` has one, and before the file is written. A setting the person has is left alone.
// No setting helps a name of over 255 characters: Git finds that out only after it has written other files of the commit.
// -> the name that is too long, for Windows or while that setting is no; or null.
export async function takeLongPaths(root, sha, platform = process.platform) {
  if (platform !== 'win32') return null;
  const names = await namesAt(root, sha);
  if (names.longest.length > 255) {
    for (const name of [...names.by.values()].flat()) {
      if (!names.folders.has(name) && name.split('/').some((part) => part.length > 255)) return name;
    }
  }
  const full = inFolder(root, names.longest);
  if (names.askedLong || (full.length < 260 && path.dirname(full).length < 248)) return null;
  // Without what Conflab itself says on the command line.
  const { stdout } = await git(root, ['config', '--type=bool', '--show-scope', '--get-all', 'core.longpaths'], { allowFail: true });
  const set = stdout.split(/\r?\n/).filter((l) => l && !l.startsWith('command\t')).at(-1);
  if (set?.endsWith('\tfalse')) return names.longest;
  if (!set) await git(root, ['config', '--local', 'core.longpaths', 'true']);
  names.askedLong = true;
  return null;
}

// ---- words ------------------------------------------------------------------------------------

const onGitHub = (what, branch) => `${what} on GitHub, on the branch ${branch}: anyone who can change this project can do that.`;
const two = ([a, b]) => `"${a}" and "${b}"${usual(a) === usual(b) ? ' (the accents are stored in two ways)' : ''}`;

export const clashText = (clash, branch) => `The session has ${two(clash)}. On this computer the two names are one file, so nobody can work on the session's code here, `
  + `and Conflab leaves this folder as it is. You can read along and pass control. ${onGitHub('To go on here, rename one of the two', branch)}`;

// The changes in this folder and the session's code cannot be put together here.
export const togetherText = (clash) => `This folder and the session's code together have both ${two(clash)}. On this computer the two names are one file, `
  + 'so they cannot be put together here. Choose "Set my changes aside and catch up": that keeps the changes in this folder on this computer.';

export const clashStartText = (clash) => `This project has ${two(clash)}. On this computer the two names are one file, so a session cannot be started here. `
  + 'Rename one of the two on GitHub, bring that into this folder, then start again. Or start the session on another computer.';

// A save or a review that would share a second name for a file.
export const secondText = (clash) => `These changes would give the session both ${two(clash)}. On this computer the two names are one file, so they were not shared.`;

// The name Git stopped at because this computer cannot hold one that long, from its messages, or null.
export function tooLong(stderr) {
  return /(?:cannot stat '|unable to create file '?)(.+?)'?: File ?name too long/i.exec(String(stderr ?? ''))?.[1] ?? null;
}

export function tooLongText(name, branch, platform = process.platform) {
  const letters = [...name];
  const shown = letters.length > 100 ? `${letters.slice(0, 60).join('')}…${letters.slice(-30).join('')}` : name;
  return `The session has a file whose name is too long for this computer: "${shown}". This folder catches up once it is gone. ${onGitHub('Give it a shorter name', branch)}`
    // No part of it is too long by itself: then it is a setting.
    + (platform === 'win32' && name.split('/').every((part) => part.length <= 255) ? ' Or let Git use long paths: run "git config core.longpaths true" in this folder.' : '');
}
