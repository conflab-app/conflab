// Which changed files a turn may share without asking. A file that somebody made or changed by hand
// while the AI worked is not the AI's, and may hold what nobody else should read. So a change goes out
// by itself only when the AI's own edit tool reported writing the file, or when Git had the file
// already and it changed while one of the AI's commands ran. A new file that no edit tool reported is
// always asked about, also when a command may have made it, unless the turn only moved it there
// (codesync.sortMoves).
import fs from 'node:fs';
import path from 'node:path';
import { fold, foldersOf, foldsNames, lookAt } from './names.mjs';
import { withRealPaths } from './tool-run.mjs';

// The clock of a file system can be this much coarser than ours (FAT: 2 s), and a line of the AI's
// can be read a moment after it was written.
const COARSE_MS = 2000;
const FINER_MS = 10;            // and finer: our own times are whole milliseconds

// Notes what an AI's run did to files. roots: the project folder in every spelling. edit(id, files) and
// command(id) when a tool starts, over(id, { failed, refused }) with its result.
export function watchFiles(roots, now = Date.now) {
  const edits = new Map();      // id -> paths
  const wrote = new Map();      // id -> paths, once reported as written
  const commands = new Map();   // id -> { from, to }
  return {
    edit(id, files) { if (!edits.has(id)) edits.set(id, files); },
    // One left running in the background has its result at once, and counts until then: what is changed later can
    // be the person's as well.
    command(id) { if (!commands.has(id)) commands.set(id, { from: now(), to: null }); },
    over(id, { failed = false, refused = false } = {}) {
      if (refused) wrote.delete(id);
      else if (edits.has(id) && !failed) wrote.set(id, edits.get(id).flatMap((f) => inProject(roots, f)));
      const c = commands.get(id);
      if (c && refused) commands.delete(id);
      else if (c) c.to ??= now();
    },
    result() {
      const end = now();
      return {
        wrote: [...new Set([...wrote.values()].flat())],
        commands: [...commands.values()].map(({ from, to }) => ({ from, to: to ?? end })),
      };
    },
  };
}

// The names, as Git writes them, that `file` can have in the project: as given, and where a link leads to.
function inProject(roots, file) {
  const names = new Set();
  for (const p of withRealPaths([path.resolve(roots[0], file)])) {
    for (const root of roots) {
      const rel = path.relative(root, p);
      if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) names.add(rel.split(path.sep).join('/'));
    }
  }
  return [...names];
}

// entries: [{ path, isNew, gone }] (codesync.changedEntries). made: { wrote, commands } (watchFiles) and
// began, when the turn started. -> the paths to ask about, in the order of the entries.
export function heldBack(root, entries, { wrote = [], commands = [], began = 0 }) {
  const reported = reportedIn(root, wrote);
  const whileOneRan = (ms) => commands.some(({ from, to }) => ms >= from - COARSE_MS && ms <= to + FINER_MS);
  // A command can give a file an old time (unpacking, copying); when that happened is in ctime.
  const inOne = (st) => whileOneRan(st.mtimeMs) || (st.mtimeMs < began && whileOneRan(st.ctimeMs));
  // A deletion has no time of its own: it is that of the folder it was in, unless the AI wrote in there later.
  const folders = new Map();
  const goneInOne = (p) => {
    const at = foldersOf(p).find((dir) => lookAt(root, dir)?.isDirectory()) ?? '';
    if (!folders.has(at)) folders.set(at, inOne(lookAt(root, at)) || wrote.some((f) => !at || f.startsWith(`${at}/`)));
    return folders.get(at);
  };
  return entries.filter(({ path: p, isNew, gone }) => {
    if (reported(p)) return false;
    if (isNew || !commands.length) return true;
    if (gone) return !goneInOne(p);
    const st = lookAt(root, p);
    // The time of a folder (a project of its own) says nothing.
    return !!st && !st.isDirectory() && !inOne(st);
  }).map((e) => e.path);
}

// Whether a path is among those the AI's edit tools reported.
export function reportedIn(root, wrote = []) {
  const key = foldsNames(root) ? fold : (p) => p;
  const reported = new Set(wrote.map(key));
  return (p) => reported.has(key(p));
}

// names: paths, and whole folders as "dir/". -> whether a path is one of them or inside one.
export function among(names) {
  const set = new Set(names);
  return (p) => {
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) if (set.has(p.slice(0, i + 1))) return true;
    return set.has(p);
  };
}

// The changed files as a person is asked about them: a folder with nothing but new files in it is one, named
// "dir/". inCommit(dir): whether the commit has that folder. apart(path): never in a folder's line.
// -> [{ name, files (how many), keep (it can be kept out of Git) }]
export function inFolders(entries, inCommit, apart = () => false) {
  const folders = new Map();   // "dir/" -> { files, whole }
  const topOf = (e) => {
    if (e.isNew) for (let i = e.path.indexOf('/'); i >= 0 && i < e.path.length - 1; i = e.path.indexOf('/', i + 1)) if (!inCommit(e.path.slice(0, i))) return e.path.slice(0, i + 1);
    return null;
  };
  const files = [...new Map(entries.map((e) => [e.path, e])).values()].map((e) => ({ path: e.path, top: topOf(e), keep: !!e.fresh && !apart(e.path) }));
  for (const { top, keep } of files) {
    if (!top) continue;
    const f = folders.get(top) ?? { files: 0, whole: true };
    folders.set(top, { files: f.files + 1, whole: f.whole && keep });
  }
  const rows = new Map();
  for (const { path: p, top, keep } of files) {
    const f = top && folders.get(top);
    const name = f?.whole && f.files > 1 ? top : p;
    if (!rows.has(name)) rows.set(name, { name, files: name === p ? 1 : f.files, keep });
  }
  return [...rows.values()];
}
