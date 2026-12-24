// What "Set my changes aside" put away comes back, and so does a folder that a "git stash pop" or a merge by hand left
// half done. Git would write two versions of one place into a file, or stop. Here nothing is combined:
// - A file that the session has not changed since comes back as it was.
// - Where both have changed it, the session's stays, and the person's is put beside it under a name of its own.
// - A file on the disk that is neither of the two is never written over or deleted.
// Each file is written whole, somewhere else first. All of it can be done again from the start after a crash: what is
// back already is found by its content. What was put away goes only once every file was read back and compared.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { git, runWithoutHooks } from './git.mjs';
import { gitFolders } from './git-settings.mjs';
import { fold, foldersOf, onItsDisk } from './names.mjs';

export const nulList = (out) => out.split('\0').filter(Boolean);
export const nul = (names) => names.map((n) => `${n}\0`).join('');
export const inFolder = (root, p) => path.join(root, ...p.split('/'));
const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };
const LINK = '120000';
export const PROJECT = '160000';   // a project of its own (a submodule): its files are not in this one's Git

// ---- what was put away -------------------------------------------------------------------------

export const asideMessage = (id, now) => `conflab: set aside ${id} ${now.toISOString()}`;
const OURS = /\bconflab: set aside (\S+) (\d{4}-\d\d-\d\dT[\d:.]+Z)$/;

// The last changes of session `id` that Conflab put away here and that are still there: { sha, at }, or null. From the
// file in which Git lists what is put away: this is asked at every look, and starts no program.
export async function latestAside(root, id) {
  const common = gitFolders(root)?.common;
  if (!common) return null;
  let list = await fsp.readFile(path.join(common, 'logs', 'refs', 'stash'), 'utf8').catch(() => null);
  // Git can keep all its names in tables instead.
  if (list === null && fs.existsSync(path.join(common, 'reftable'))) {
    list = (await git(root, ['reflog', 'show', '--reverse', '--format=x %H%x09%gs', 'refs/stash', '--'], { allowFail: true })).stdout;
  }
  for (const line of (list ?? '').split('\n').reverse()) {
    const [ids, message = ''] = line.split('\t');
    const [, of, at] = OURS.exec(message.trim()) ?? [];
    if (of === id) return { sha: ids.split(' ')[1], at };
  }
  return null;
}

// Takes the put away changes `sha` off Git's list, and only them: the list can change at any moment.
async function drop(root, sha) {
  const all = (await git(root, ['stash', 'list', '--format=%H'])).stdout.split(/\r?\n/).filter(Boolean);
  const n = all.indexOf(sha);
  if (n < 0) return;
  const { stdout } = await git(root, ['stash', 'drop', `stash@{${n}}`]);
  const gone = /\(([0-9a-f]{40,64})\)/.exec(stdout)?.[1];
  if (gone && gone !== sha) {
    const message = (await git(root, ['show', '-s', '--format=%s', gone])).stdout.trim();
    await git(root, ['stash', 'store', '-m', message, gone]);
  }
}

// ---- versions of files -------------------------------------------------------------------------

// A version of a file is { p, mode, id }: its name, and what Git has of it.
export const sameVersion = (a, b) => a?.id === b?.id && a?.mode === b?.mode;

// "git ls-tree -r -z" -> name -> version.
export async function filesOf(root, tree) {
  const out = new Map();
  for (const line of nulList((await git(root, ['ls-tree', '-r', '-z', tree, '--'])).stdout)) {
    const [mode, , id] = line.slice(0, line.indexOf('\t')).split(' ');
    const p = line.slice(line.indexOf('\t') + 1);
    out.set(p, { p, mode, id });
  }
  return out;
}

// The files that differ: [{ p, was, is }], versions or null. `what`: diff-tree or diff-index, with what to compare.
export async function changes(root, [what, ...which]) {
  const f = nulList((await git(root, [what, '-r', '-z', '--raw', '--no-renames', '--no-abbrev', ...which, '--'])).stdout);
  const out = [];
  for (let i = 0; i + 1 < f.length; i += 2) {
    const [a, b, idA, idB] = f[i].slice(1).split(' ');
    const version = (mode, id) => (/^0+$/.test(mode) ? null : { p: f[i + 1], mode, id });
    out.push({ p: f[i + 1], was: version(a, idA), is: version(b, idB) });
  }
  return out;
}

// Runs git with an index of its own in `dir`, made of the files of HEAD (what they say about line ends counts).
export async function ownIndex(root, dir, name) {
  const env = { GIT_INDEX_FILE: path.join(dir, name) };
  await git(root, ['read-tree', 'HEAD'], { env });
  return env;
}

// What Set aside puts away has its files a second time, as they are on the disk: Git would give them other line ends, and
// whatever else the project's settings say. This is for that: git with an index of its own in `dir`, and with a Git folder
// of its own that has none of those settings, on the project's own store of files. `length`: of a name Git gives.
export async function asTheyAre(root, dir, length, name) {
  const own = path.join(dir, `${name}.git`);
  if (!fs.existsSync(own)) {
    for (const d of ['refs', 'info']) await fsp.mkdir(path.join(own, d), { recursive: true });
    await fsp.writeFile(path.join(own, 'HEAD'), 'ref: refs/heads/none\n');
    await fsp.writeFile(path.join(own, 'info', 'attributes'), '* -text -ident !eol !filter !working-tree-encoding\n');
    await fsp.writeFile(path.join(own, 'config'), `[core]\n\trepositoryformatversion = ${length > 40 ? 1 : 0}\n\tbare = false\n\tautocrlf = false\n\tsafecrlf = false\n`
      + `\tignorecase = false\n\tfsmonitor = false\n\tsymlinks = true\n\tfilemode = ${process.platform !== 'win32'}\n${length > 40 ? '[extensions]\n\tobjectformat = sha256\n' : ''}`);
  }
  return { GIT_DIR: own, GIT_WORK_TREE: root, GIT_OBJECT_DIRECTORY: path.join(gitFolders(root).common, 'objects'), GIT_INDEX_FILE: path.join(dir, name) };
}

// The commits of a stash. bytes: the one with the files as they were on the disk, only in what putAway made.
export async function stashParts(root, sha) {
  const [, base, index, own, bytes] = (await git(root, ['rev-list', '--parents', '-n', '1', sha, '--'])).stdout.trim().split(' ');
  return { base, index, own, bytes };
}

// Lets Git write `versions` into the new folder `dir`, as it would write them into the project, or with `exact` (a
// name for it) byte by byte. -> a Map: version -> file
export async function written(root, dir, versions, exact = null) {
  const out = new Map();
  // Two names that can be one file go into two rounds.
  const rounds = [];
  for (const v of versions) {
    const files = [fold(v.p), ...foldersOf(v.p).map(fold)];
    let round = rounds.find((r) => !r.files.has(files[0]) && !r.folders.has(files[0]) && !files.slice(1).some((f) => r.files.has(f)));
    if (!round) rounds.push(round = { files: new Set(), folders: new Set(), versions: [] });
    round.files.add(files[0]);
    for (const f of files.slice(1)) round.folders.add(f);
    round.versions.push(v);
  }
  for (const [i, round] of rounds.entries()) {
    const env = exact ? await asTheyAre(root, dir, round.versions[0].id.length, `${exact}-${i}`) : await ownIndex(root, dir, `index-${i}`);
    // Out first: a name can be a folder's in HEAD.
    const gone = exact ? '' : nul([...await filesOf(root, 'HEAD')].map(([p]) => p).filter((p) => round.files.has(fold(p)) || round.folders.has(fold(p)) || foldersOf(p).some((f) => round.files.has(fold(f)))));
    if (gone) await git(root, ['update-index', '--force-remove', '-z', '--stdin'], { env, input: gone });
    await git(root, ['update-index', '-z', '--index-info'], { env, input: nul(round.versions.map((v) => `${v.mode} ${v.id} 0\t${v.p}`)) });
    const to = path.join(dir, exact ? `${exact}-files-${i}` : String(i));
    await fsp.mkdir(to);
    await git(root, ['checkout-index', '-q', '-z', '--stdin', `--prefix=${to.split(path.sep).join('/')}/`], { env, input: nul(round.versions.map((v) => v.p)), timeoutMs: 600000 });
    for (const v of round.versions) out.set(v, inFolder(to, v.p));
  }
  return out;
}

// What Git writes when it combines two versions, for `sets` of { p, base, ours, theirs }: p -> its text, with or
// without the lines that start with <<<<<<<. Not for files that Git cannot combine.
async function combined(root, dir, sets) {
  const out = new Map();
  const files = sets.filter((s) => [s.base, s.ours, s.theirs].every((v) => v && v.mode !== LINK && v.mode !== PROJECT));
  if (!files.length) return out;
  const env = await ownIndex(root, dir, 'index-c');
  const input = nul(files.flatMap(({ p, base, ours, theirs }) => [`0 ${'0'.repeat(base.id.length)}\t${p}`,
    ...[base, ours, theirs].map((v, i) => `${v.mode} ${v.id} ${i + 1}\t${p}`)]));
  await git(root, ['update-index', '-z', '--index-info'], { env, input });
  const to = path.join(dir, 'c');
  await fsp.mkdir(to);
  const none = path.join(dir, 'no-hooks');
  await fsp.mkdir(none);
  await runWithoutHooks(none, () => git(root, [`--work-tree=${to}`, 'checkout', '-q', '-m', '--pathspec-from-file=-', '--pathspec-file-nul'],
    { env: { ...env, ...LITERAL }, input: nul(files.map((f) => f.p)), allowFail: true }));
  for (const { p } of files) {
    const text = await fsp.readFile(inFolder(to, p), 'latin1').catch(() => null);
    if (text !== null) out.set(p, text);
  }
  return out;
}
const MARKS = /^(<{7}|\|{7}|>{7})(?: [^\r\n]*)?(?=\r?$)/gm;
const plainMarks = (text) => text.replace(MARKS, '$1');
const hasMarks = (text) => /^<{7}(?: |\r?$)/m.test(text) && /^>{7}(?: |\r?$)/m.test(text);

// ---- the disk ----------------------------------------------------------------------------------

// One go at the files of a folder. On Windows each look at a file and each opening of one takes long, so nothing is asked
// twice: folders: the names found to be folders (they are looked at again at the end, see `check`); files: what lstat says
// of Git's files in `dir`, which nobody else changes.
export const oneGo = (root, dir) => ({ root, dir, folders: new Set(), files: new Map(), n: 0 });

// fn for each of `list`, some at a time. All have ended when this does, also when one of them fails.
export async function each(list, fn) {
  const [out, todo] = [[], list.entries()];
  let failed = null;
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (const [i, x] of todo) {
      try {
        out[i] = await fn(x);
      } catch (err) { failed ??= { err }; }
      if (failed) return;
    }
  }));
  if (failed) throw failed.err;
  return out;
}

// What is at the name `p`: { st } (a file or a link), {} when nothing is there, or { blocked }: the place, counted in
// `p`, of the part of the name that is taken by something else (a folder, or a file or a link where a folder belongs).
export async function look({ root, folders }, p) {
  const parts = p.split('/');
  for (let i = 0; i < parts.length; i++) {
    const name = parts.slice(0, i + 1).join('/');
    if (i < parts.length - 1 && folders.has(name)) continue;
    const st = await fsp.lstat(inFolder(root, name), { bigint: true }).catch((err) => {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    });
    if (!st) return {};
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile() && !st.isSymbolicLink()) return { blocked: i };
    if (i === parts.length - 1) return { st };
    folders.add(name);
  }
  return {};
}

// What lstat says of Git's file `file`.
async function ofGit({ files }, file) {
  if (!files.has(file)) files.set(file, await fsp.lstat(file, { bigint: true }));
  return files.get(file);
}

// Whether two files are the same: a link or not, may be run or not, and every byte. x, y: what lstat says of them.
export async function same(a, b, x, y) {
  x ??= await fsp.lstat(a, { bigint: true });
  y ??= await fsp.lstat(b, { bigint: true });
  if (x.isSymbolicLink() || y.isSymbolicLink()) return x.isSymbolicLink() && y.isSymbolicLink() && await fsp.readlink(a) === await fsp.readlink(b);
  if (!x.isFile() || !y.isFile() || x.size !== y.size) return false;
  if (process.platform !== 'win32' && !!(x.mode & 0o100n) !== !!(y.mode & 0o100n)) return false;
  const files = [];
  try {
    for (const f of [a, b]) files.push(await fsp.open(f));
    const [p, q] = [0, 0].map(() => Buffer.allocUnsafe(Math.max(1, Math.min(1 << 20, Number(x.size)))));
    for (let at = 0; at < x.size;) {
      const [m, n] = await Promise.all([files[0].read(p, 0, p.length, at), files[1].read(q, 0, q.length, at)]);
      const size = Math.min(m.bytesRead, n.bytesRead);
      if (!size || p.compare(q, 0, size, 0, size) !== 0) return false;
      at += size;
    }
    return true;
  } finally { for (const f of files) await f.close(); }
}
// The same for the file `p` of the folder, where `st` was seen, and Git's file `file`.
export const isGits = async (go, p, st, file) => same(inFolder(go.root, p), file, st, await ofGit(go, file));

const CHANGED = 'A file in this folder changed just now. Nothing of it was touched. Try again.';
const unchanged = (now, was) => (was ? !!now && now.ino === was.ino && now.size === was.size && now.mtimeNs === was.mtimeNs : !now);
// `fn` changes the file `p`; `was`: how it was when it was compared.
export async function changing(go, p, was, fn) {
  const at = await look(go, p);
  if (at.blocked !== undefined || !unchanged(at.st, was)) throw new ConflabError('conflict', CHANGED);
  try {
    return await fn(inFolder(go.root, p));
  } catch (err) {
    if (!['EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) throw err;
    throw new ConflabError('in-use', `"${p}" could not be written: it may be open in another program. Close it there, then try again. Nothing is lost.`, { technical: err.message });
  }
}

// Gives Git's file `from` the name `p` as well: nothing is copied, and what is at that name is never written over. Not
// every disk can do that. -> whether it was done
async function place(go, from, p) {
  if ((await ofGit(go, from)).isSymbolicLink()) return false;
  const [dir] = foldersOf(p);
  if (dir && !go.folders.has(dir)) {
    const { st, blocked } = await look(go, dir);   // a folder is no file: its own place is "blocked"
    if (st || (blocked !== undefined && blocked < foldersOf(dir).length)) return false;
    if (blocked === undefined && !await fsp.mkdir(inFolder(go.root, dir), { recursive: true }).then(() => true, () => false)) return false;
    go.folders.add(dir);
  }
  return fsp.link(from, inFolder(go.root, p)).then(() => true, () => false);
}

// Writes Git's file `from` to the name `p` in one go. `from` stays, to compare with.
export async function put(go, from, p, was) {
  if (!was && await place(go, from, p)) return;
  const ready = path.join(go.dir, `ready-${++go.n}`);
  if ((await ofGit(go, from)).isSymbolicLink()) await fsp.symlink(await fsp.readlink(from), ready);
  else await fsp.link(from, ready).catch(() => fsp.copyFile(from, ready, fs.constants.COPYFILE_FICLONE));
  await changing(go, p, was, async (file) => {
    if (!was) await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.rename(ready, file);
  });
}

// Whether the file `p`, which `put` wrote or which was there, is Git's file `from`, byte by byte. Where it is that very
// file and nobody has written to it, there is nothing to read.
async function check(go, p, from) {
  const [st, own] = [(await look(go, p)).st, await ofGit(go, from)];
  if (st && own.ino && st.ino === own.ino && st.dev === own.dev) return unchanged(st, own);
  return !!st && isGits(go, p, st, from);
}

// Deletes files, [name, how it was when it was compared], and the folders that are empty then.
export async function take(go, files) {
  await each(files, ([p, was]) => changing(go, p, was, (file) => fsp.unlink(file)));
  const left = new Set();   // these are not empty
  for (const f of [...new Set(files.flatMap(([p]) => foldersOf(p)))].sort((a, b) => b.split('/').length - a.split('/').length)) {
    if (!left.has(f) && await fsp.rmdir(inFolder(go.root, f)).then(() => true, () => false)) go.folders.delete(f);
    else for (const at of foldersOf(f)) left.add(at);
  }
}

// Deletes the folder `p` where a file belongs, when no file is in it, nor in the folders in it: Git does not know them,
// and nothing is lost with them.
export async function clear(go, p) {
  const empty = async (dir) => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await empty(path.join(dir, e.name));
    await fsp.rmdir(dir).catch(() => {});
  };
  await empty(inFolder(go.root, p)).catch(() => {});
  for (const f of [...go.folders]) if (f === p || f.startsWith(`${p}/`)) go.folders.delete(f);
}

// A copy of the person's file `file`, to put beside it: it must not be the same file under two names.
async function copyOf(go, file) {
  const to = path.join(go.dir, `copy-${++go.n}`);
  await fsp.copyFile(file, to, fs.constants.COPYFILE_FICLONE);
  return to;
}

// ---- the name of a copy ------------------------------------------------------------------------

// The first name of a person, as a part of a file's name that every computer takes.
export function nameForFile(name) {
  const first = String(name ?? '').normalize('NFC').replace(/[<>:"/\\|?*()\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().split(/\s+/)[0];
  return [...first].slice(0, 40).join('').replace(/[.,;\s]+$/, '') || 'mine';
}

// "Kitchen trial.pptx" -> "Kitchen trial (Jonas).pptx", and with n = 2 "Kitchen trial (Jonas 2).pptx".
export function besideName(part, who, n = 1, folder = false) {
  const dot = folder ? -1 : part.lastIndexOf('.');
  const [base, end] = dot > 0 && part.length - dot <= 20 ? [part.slice(0, dot), part.slice(dot)] : [part, ''];
  const own = base.replace(/ \(([^()]*?)(?: \d+)?\)$/, (all, name) => (name === who ? '' : all));
  const mark = ` (${who}${n > 1 ? ` ${n}` : ''})`;
  let letters = [...own];
  while (letters.length && Buffer.byteLength(letters.join('') + mark + end) > 255) letters = letters.slice(0, -1);
  return letters.join('').trimEnd() + mark + end;
}

// Puts the file `from` beside `p` under a free name, or finds the copy that is there already. `taken`: the names (fold)
// that are not free although nothing may be there. -> the copy's name
async function beside(go, from, p, who, taken) {
  const parts = p.split('/');
  const { blocked = parts.length - 1 } = await look(go, p);
  for (let n = 1; ; n++) {
    const name = parts.with(blocked, besideName(parts[blocked], who, n, blocked < parts.length - 1)).join('/');
    if (taken.has(fold(name))) continue;
    const at = await look(go, name);
    if (at.blocked !== undefined || (at.st && !await same(inFolder(go.root, name), from, at.st))) continue;
    if (!at.st) await put(go, from, name, undefined);
    taken.add(fold(name));
    return name;
  }
}

// ---- both together -----------------------------------------------------------------------------

// What the index says that is not settled: p -> [, base, ours, theirs], versions.
async function unsettled(root) {
  const out = new Map();
  for (const line of nulList((await git(root, ['ls-files', '-u', '-z'])).stdout)) {
    const [mode, id, stage] = line.slice(0, line.indexOf('\t')).split(' ');
    const p = line.slice(line.indexOf('\t') + 1);
    if (!out.has(p)) out.set(p, []);
    out.get(p)[stage] = { p, mode, id };
  }
  return out;
}

const HALF_DONE = 'conflab/half-done';   // a folder in the project's Git folder
const NOTHING = () => ({ back: [], copies: [], stays: [], kept: null });

// Ends what a "git stash pop" or a merge by hand left half done: the session's version of each such file is in its
// place, and the person's beside it. The caller has looked that Git is not in the middle of a merge or a rebase.
// -> { copies, stays, kept, theirs: p -> the version that was to come in }, or null when nothing is half done.
export async function settle(root, who) {
  const open = await unsettled(root);
  for (const [p, v] of open) if (v.some((x) => x?.mode === PROJECT)) open.delete(p);
  if (!open.size) return null;
  const head = await filesOf(root, 'HEAD');
  const out = { ...NOTHING(), theirs: new Map([...open].map(([p, v]) => [p, v[3]])) };
  const taken = new Set([...head.keys(), ...open.keys()].map(fold));
  await onItsDisk(root, async (dir) => {
    const go = oneGo(root, dir);
    const mine = (p, v) => [v[2], v[3]].filter((x) => x && !sameVersion(x, head.get(p)));
    const files = await written(root, dir, [...open].flatMap(([p, v]) => [...mine(p, v), ...(head.has(p) ? [head.get(p)] : [])]));
    const texts = await combined(root, dir, [...open].map(([p, [, base, ours, theirs]]) => ({ p, base, ours, theirs })));
    // All copies first: until they are there, nothing of the folder is touched.
    const seen = new Map();
    for (const [p, v] of open) {
      if (v[1] && !v[3] && head.has(p)) out.stays.push(p);
      const at = await look(go, p);
      seen.set(p, at);
      const [here, versions] = [inFolder(root, p), mine(p, v).map((x) => files.get(x))];
      for (const f of versions) out.copies.push({ of: p, name: await beside(go, f, p, who, taken) });
      if (!at.st || (head.has(p) && await same(here, files.get(head.get(p))))) continue;
      let known = false;
      for (const f of versions) known ||= await same(here, f);
      const text = known ? '' : await fsp.readFile(here, 'latin1');
      if (known || plainMarks(text) === plainMarks(texts.get(p) ?? '\0')) continue;
      // The person was at it by hand. With Git's lines still in it, it is no file for the project.
      if (!hasMarks(text)) out.copies.push({ of: p, name: await beside(go, await copyOf(go, here), p, who, taken) });
      else {
        const place = path.join(gitFolders(root).own, ...HALF_DONE.split('/'));
        await fsp.mkdir(place, { recursive: true });
        const to = path.join(place, `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${path.basename(here)}`);
        await fsp.copyFile(here, to);
        if (!await same(here, to)) throw new ConflabError('conflict', CHANGED);
        out.kept = HALF_DONE;
      }
    }
    for (const p of open.keys()) {
      const { st, blocked } = seen.get(p);
      if (blocked !== undefined) continue;   // something of the person's own is there
      if (head.has(p)) {
        if (!st || !await same(inFolder(root, p), files.get(head.get(p)))) await put(go, files.get(head.get(p)), p, st);
      } else if (st) await take(go, [[p, st]]);
    }
    // Last, so that a crash before this leaves it to be done again.
    await git(root, ['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: nul([...open.keys()]), env: LITERAL });
  });
  return out;
}

// Brings back the changes `sha` that were put away. -> { back, copies: [{ of, name, kept, shown }], stays, kept }: the names
// of files that are as the person had them, of the copies, and of those that the person had deleted and the session
// changed. Where Git was told to pass over the person's file, the copy is kept back too: `keep` (codesync.keepHere) does
// that. kept: it did; shown: it could not. asItWas: what was marked for the next save is put back by the one who asks.
export async function bringBack(root, sha, who, keep, { asItWas = false } = {}) {
  const { base, index, own, bytes } = await stashParts(root, sha);
  if (!index) throw new ConflabError('git', 'What was put away cannot be read.', { technical: `${sha} is no stash` });
  const head = await filesOf(root, 'HEAD');
  const isFile = (v) => v?.mode !== PROJECT;
  const mine = (await changes(root, ['diff-tree', base, sha])).filter(({ was, is }) => isFile(was) && isFile(is));
  const marked = new Map((await changes(root, ['diff-tree', base, index])).map(({ p, is }) => [p, is]));
  const news = new Set();     // the versions of files that Git did not have
  const unknown = [];         // the copies of those
  if (own) {
    const [had, files] = [await filesOf(root, sha), await filesOf(root, own)];
    // Git does not note that a file was deleted when a folder of new files is in its place.
    for (const p of new Set([...files.keys()].flatMap(foldersOf))) if (had.has(p) && isFile(had.get(p))) mine.push({ p, was: had.get(p), is: null });
    for (const v of files.values()) { mine.push({ p: v.p, was: null, is: v }); news.add(v); }
  }
  const exact = bytes ? await filesOf(root, bytes) : new Map();
  if (bytes) {
    // For Git these had not changed: only the line ends had.
    const [known, had] = [new Set(mine.map((m) => m.p)), await filesOf(root, base)];
    for (const p of exact.keys()) if (!known.has(p) && had.has(p)) mine.push({ p, was: had.get(p), is: { ...had.get(p) } });
  }
  // A version that was marked for the next save and then changed again is only there.
  const between = asItWas ? [] : (await changes(root, ['diff-tree', index, sha])).filter(({ p, was }) => was && isFile(was) && marked.has(p) && !sameVersion(was, head.get(p))).map(({ was }) => was);
  const out = NOTHING();
  const taken = new Set([...head.keys(), ...mine.filter((m) => m.is).map((m) => m.p)].map(fold));
  await onItsDisk(root, async (dir) => {
    const go = oneGo(root, dir);
    const asIs = ({ p, was }) => !!was && sameVersion(was, head.get(p));   // the session has not changed it
    // Changed on both sides since then: a "git stash pop" can have put the two together already.
    const twice = mine.filter((m) => m.is && m.was && head.has(m.p) && !asIs(m));
    const files = await written(root, dir, [...mine.flatMap((m) => [exact.has(m.p) ? null : m.is, asIs(m) ? m.was : null]), ...twice.map((m) => head.get(m.p)), ...between].filter(Boolean));
    if (exact.size) {
      const disk = await written(root, dir, [...exact.values()], 'exact');
      const { modes } = JSON.parse((await git(root, ['cat-file', 'commit', bytes])).stdout.split('\n\n').slice(1).join('\n\n'));
      for (const [p, mode] of Object.entries(modes)) await fsp.chmod(disk.get(exact.get(p)), mode);   // put keeps it
      for (const m of mine) if (m.is && exact.has(m.p)) files.set(m.is, disk.get(exact.get(m.p)));
    }
    // What is at each name, and `was`: whether that is the session's file. It can be on the disk from before the project's
    // line ends were others: then it is what Git has, byte by byte.
    const see = async (m) => {
      const at = await look(go, m.p);
      return { ...at, was: !!at.st && asIs(m) && await isGits(go, m.p, at.st, files.get(m.was)) };
    };
    const seen = new Map();
    await each(mine.filter((m) => m.was), async (m) => { seen.set(m, await see(m)); });
    const older = mine.filter((m) => asIs(m) && seen.get(m).st && !seen.get(m).was);
    if (older.length) {
      const disk = await written(root, dir, older.map((m) => m.was), 'older');
      await each(older, async (m) => { seen.get(m).was = await isGits(go, m.p, seen.get(m).st, disk.get(m.was)); });
    }
    const compare = [];   // [name, the file it must be the same as]
    const copy = async (v) => {
      const name = await beside(go, files.get(v), v.p, who, taken);
      compare.push([name, files.get(v)]);
      out.copies.push({ of: v.p, name });
      if (news.has(v)) unknown.push(out.copies.at(-1));
    };
    // What was deleted first: a folder can be in the place of a file.
    const away = [];
    for (const m of mine.filter(({ is }) => !is)) {
      const { st, was } = seen.get(m);
      if (!st && asIs(m)) out.back.push(m.p);   // it is gone already
      if (!st || !head.has(m.p)) continue;
      if (was) { away.push([m.p, st]); out.back.push(m.p); } else out.stays.push(m.p);
    }
    await take(go, away);
    const texts = await combined(root, dir, twice.map((m) => ({ p: m.p, base: m.was, ours: head.get(m.p), theirs: m.is })));
    const isBoth = async (p, st) => texts.has(p) && !hasMarks(texts.get(p)) && !await isGits(go, p, st, files.get(head.get(p))) && await fsp.readFile(inFolder(root, p), 'latin1') === texts.get(p);
    // -> 'back', 'copy', or null: the session has it.
    const bring = async (m) => {
      const { p, is } = m;
      const file = files.get(is);
      if (!m.was && !head.has(p) && await place(go, file, p)) {
        compare.push([p, file]);
        return 'back';
      }
      let { st, blocked, was } = seen.get(m) ?? await look(go, p);
      if (blocked === p.split('/').length - 1) {
        await clear(go, p);
        ({ st, blocked } = await look(go, p));
      }
      const isIt = !!st && await isGits(go, p, st, file);
      // Where only the line ends are others, the session does not have all of it.
      if (sameVersion(is, head.get(p)) && !asIs(m) && (sameVersion(is, exact.get(p) ?? is) || isIt)) return null;
      if (!isIt) {
        const free = blocked === undefined && !st && (!m.was && !head.has(p) || asIs(m));
        if (!free && !was) return st && await isBoth(p, st) ? 'back' : 'copy';
        await put(go, file, p, st);
      }
      compare.push([p, file]);
      return 'back';
    };
    // Two names that can be one file go one after the other, each with a new look.
    const groups = new Map();
    const coming = mine.filter(({ is }) => is);
    for (const m of coming) groups.set(fold(m.p), [...(groups.get(fold(m.p)) ?? []), m]);
    const did = new Map();
    await each([...groups.values()], async (list) => {
      for (const m of list) {
        if (m !== list[0] && m.was) seen.set(m, await see(m));
        did.set(m, await bring(m));
      }
    });
    for (const m of coming) {
      if (did.get(m) === 'back') out.back.push(m.p);
      if (did.get(m) === 'copy') await copy(m.is);
    }
    for (const v of between) await copy(v);
    // Each file, and once more each folder that a file is in.
    const folders = [...go.folders];
    go.folders.clear();
    const sure = [...await each(folders, async (f) => (await look(go, f)).blocked === foldersOf(f).length), ...await each(compare, ([name, file]) => check(go, name, file))];
    if (sure.includes(false)) throw new ConflabError('conflict', CHANGED);
  });
  await keepBack(root, unknown, keep);
  await drop(root, sha);
  return out;
}

// Whether the changes `sha` that were put away are the ones that were to come in where `theirs` (settle) says.
export async function isFrom(root, sha, theirs) {
  const files = await filesOf(root, sha);
  return [...theirs].some(([p, v]) => sameVersion(v, files.get(p)));
}

async function keepBack(root, copies, keep) {
  if (!copies.length) return;
  const left = new Set(nulList((await git(root, ['check-ignore', '--no-index', '-z', '--stdin'], { input: nul(copies.flatMap((c) => [c.of, c.name])), allowFail: true })).stdout));
  const open = copies.filter((c) => left.has(c.of) && !left.has(c.name));
  if (!open.length) return;
  const kept = await keep(open.map((c) => c.name)).then(() => true, (err) => { if (err instanceof ConflabError) return false; throw err; });
  for (const c of open) c[kept ? 'kept' : 'shown'] = true;
}
