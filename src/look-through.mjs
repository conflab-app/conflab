// Finds every .git in a project, for contain.mjs. ChatGPT may have made what is there, also so that it
// cannot be seen: a closed folder, a name that is no text, a path too long to use. So every place is
// either seen for certain or in `unseen`, and is never taken for empty because of an error.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fsp, { constants } from 'node:fs/promises';
import path from 'node:path';
import { gitFolders } from './git-settings.mjs';

const mac = process.platform === 'darwin';
const windows = process.platform === 'win32';

// The names a file system may take for .git: any letter case; HFS+ leaves out some invisible
// characters, Windows dots and spaces at the end, and it has a short name for it.
const INVISIBLE = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;
const isGit = (name) => /^(?:\.git[. ]*|git~\d)$/i.test(name.length > 4 ? toText(name).replace(INVISIBLE, '') : name);

// A name on Linux can be any bytes. In here a path is a string with one character for each byte, so that
// none is changed on the way; only toText() makes it readable. Windows has names in text only.
const encoding = windows ? 'utf8' : 'buffer';
export const rawPath = (p) => (windows ? p : Buffer.from(p, 'latin1'));
const fromText = (p) => (windows ? p : Buffer.from(p).toString('latin1'));
const toText = (p) => (windows ? p : Buffer.from(p, 'latin1').toString('utf8'));

const AT_ONCE = 16;       // folders read at the same time
const TRIES = 5;
const ROUNDS = 10;        // of looking again at what changed meanwhile
const TICK = 20;          // ms: some file systems keep times no finer than this
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const start = (file, args) => new Promise((resolve) => { execFile(file, args, (err, stdout) => resolve(err ? '' : stdout)); });
const mine = (st) => windows || Number(st.uid) === process.getuid();
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const inode = (st) => `${st.dev}:${st.ino}:${st.birthtimeNs}`;   // a number alone is used again on some file systems
const stat = (p) => fsp.lstat(rawPath(p), { bigint: true });
const can = (p, what) => fsp.access(rawPath(p), what).then(() => true, () => false);

async function each(list, fn) {
  const waiting = [...list];
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, waiting.length) }, async () => { while (waiting.length) await fn(waiting.pop()); }));
}

// Takes off the entries of an access list that deny something, or, when they cannot be read, the list.
// chmod -h cannot do it for a folder that may not be listed; without it a link is followed, and what it
// leads to can be outside the project. readlink tells them apart also when nothing else may be read.
async function removeDenials(p) {
  const link = await fsp.readlink(rawPath(p)).then(() => true, (err) => err.code !== 'EINVAL');
  const h = link ? ['-h'] : [];
  const list = (await start('/bin/ls', ['-lde', toText(p)])).split('\n').map((l) => /^ (\d+): .* deny /.exec(l)?.[1]).filter(Boolean);
  if (!list.length) await start('/bin/chmod', [...h, '-N', toText(p)]);
  for (const n of list.reverse()) await start('/bin/chmod', [...h, '-a#', n, toText(p)]);
}

export const takeOffDenials = (file) => removeDenials(fromText(file));

// project: its real place. run: what containRun wrote down before a run, for the look after it. Then a
// folder that has been closed since is opened for good; any other is closed again after the look.
// -> { found: [{ path, raw, id }] (every .git but the project's own; id: what it is, or leads to),
// unseen: [{ path, why: 'closed', 'deep', 'disk' or 'busy' }], closed: [{ id, mode }] (this person's folders
// that had to be opened), disks: folders on another disk, attributes: the text of every .gitattributes
// but those of packages in a node_modules folder }.
export async function lookThrough(project, run = null) {
  const top = fromText(project);
  const unseen = [];
  const opened = [];
  const disks = [];
  const seen = new Map();   // folder -> { stamp, dev (of the folder it is in), git, attributes }
  const inside = (p) => toText(path.relative(top, p));
  const missed = (p, why) => { unseen.push({ path: inside(p) || '.', why }); };

  // Opens the way to p, a folder or file. -> whether something is different now; 'shut': another person's
  // folder that lets nobody of this account in, so neither ChatGPT nor git.
  async function letIn(p) {
    let changed = false;
    let at = top;
    const names = p === top ? [] : p.slice(top.length + 1).split(path.sep);
    for (let i = 0; i <= names.length; i++) {
      if (i) at += path.sep + names[i - 1];
      let st = await stat(at).catch((err) => err);
      if (st instanceof Error && run && mac && /^E(?:ACCES|PERM)$/.test(st.code)) {
        await removeDenials(at);   // one can deny even this
        st = await stat(at).catch((err) => err);
        changed = true;
      }
      if (st instanceof Error) return ['ENOENT', 'ENOTDIR'].includes(st.code);
      if (st.isSymbolicLink()) return changed;
      const folder = st.isDirectory();
      const need = folder ? constants.R_OK | constants.X_OK : constants.R_OK;
      if (await can(at, need)) continue;
      if (!mine(st)) {
        if (!await can(at, folder ? constants.X_OK : constants.R_OK)) return 'shut';
        if (i === names.length) return false;
        continue;
      }
      const was = run?.closed.find((c) => c.id === inode(st));
      const mode = Number(st.mode) & 0o7777;
      const forGood = !!run && !was;
      opened.push({ at, id: inode(st), mode: was?.mode ?? mode, forGood });
      const open = async () => {
        await fsp.chmod(rawPath(at), mode | (folder ? 0o700 : 0o600)).catch(() => {});
        return can(at, need);
      };
      let done = await open();
      if (!done && forGood && mac) {
        await start('/usr/bin/chflags', ['-h', 'nouchg,nouappnd', toText(at)]);
        await removeDenials(at);
        done = await open();
      }
      if (!done) return false;
      changed = true;
    }
    return changed;
  }

  // act(), tried again when an error may pass or could be put right. -> null when p is gone or shut, or
  // could not be seen: then it is in `unseen`.
  async function sure(p, act) {
    for (let i = 0; ; i++) {
      try { return await act(); } catch (err) {
        if (['ENOENT', 'ENOTDIR'].includes(err.code) && p !== top) return null;
        if (err.code === 'ENAMETOOLONG') { missed(p, 'deep'); return null; }
        const denied = /^E(?:ACCES|PERM)$/.test(err.code) && await letIn(p);
        if (denied === 'shut') return null;
        if (i === TRIES || (/^E(?:ACCES|PERM)$/.test(err.code) && !denied)) { missed(p, 'closed'); return null; }
        if (!denied) await pause(20 << i);
      }
    }
  }

  async function visit([dir, dev], waiting) {
    const got = await sure(dir, async () => {
      const st = await stat(dir);
      // A link is not followed; git does not either.
      return st.isDirectory() ? [st, await fsp.readdir(rawPath(dir), { withFileTypes: true, encoding })] : null;
    });
    if (!got) return;
    let [st, all] = got;
    if (dir !== top && st.dev !== dev) {
      disks.push(inside(dir));
      // It can cover something, and this look cannot see under it.
      if (run && !run.disks.includes(inside(dir))) { missed(dir, 'disk'); return; }
    }
    // Its names can be read and still nobody can go in: then git would leave out what was done in it.
    if (mine(st) && !await can(dir, constants.R_OK | constants.X_OK)) {
      if (!await letIn(dir) && run) { missed(dir, 'closed'); return; }
      st = await stat(dir).catch(() => st);
    }
    // Changed just now: another change in the same tick would not show, so it is read again.
    const fresh = Date.now() - Number(st.ctimeMs) < TICK;
    const here = { stamp: fresh ? null : `${inode(st)}:${st.ctimeNs}`, dev, git: [], attributes: [] };
    seen.set(dir, here);
    for (const e of all) {
      const name = e.name.toString('latin1');   // on Windows a string already, which this leaves alone
      const p = dir + path.sep + name;
      if (isGit(name)) {
        if (dir !== top || name !== '.git') here.git.push(p);
      } else if (e.isDirectory()) {
        if (!seen.has(p)) waiting.push([p, st.dev]);
      } else if (e.isFile() && name.toLowerCase() === '.gitattributes' && !inside(dir).split(path.sep).includes('node_modules')) here.attributes.push(p);
    }
  }
  const walk = (start) => new Promise((resolve, reject) => {
    const waiting = [...start];
    let busy = 0;
    const next = () => {
      if (!waiting.length && !busy) resolve();
      while (waiting.length && busy < AT_ONCE) {
        busy += 1;
        visit(waiting.pop(), waiting).then(() => { busy -= 1; next(); }).catch(reject);
      }
    };
    next();
  });
  await walk([[top, null]]);

  // A folder can go from a place not read yet to one that was. Every change of place changes the time of
  // both folders it is in, which nobody can set back, so those are read again. A single one that changes
  // all the time (a data base in use) has nowhere to hide a folder: that takes two.
  if (run) {
    for (let round = 0; !unseen.length; round++) {
      const changed = [];
      await each(seen.keys(), async (dir) => {
        const st = await stat(dir).catch(() => null);
        if (!st || `${inode(st)}:${st.ctimeNs}` !== seen.get(dir).stamp) changed.push([dir, seen.get(dir).dev]);
      });
      if (!changed.length || (round === ROUNDS && changed.length === 1)) break;
      if (round === ROUNDS) { missed(changed[0][0], 'busy'); break; }
      for (const [dir] of changed) seen.delete(dir);
      await pause(TICK);
      await walk(changed);
    }
  }

  const found = [];
  const own = await stat(top + path.sep + '.git').then(inode, () => null);
  const attributes = [];
  await each(seen.values(), async (here) => {
    for (const p of here.git) {
      const st = await sure(p, () => stat(p));
      // The project's own by another letter case.
      if (!st || (path.dirname(p) === top && inode(st) === own)) continue;
      const id = await sure(p, () => identity(p, st));
      if (id) found.push({ path: toText(p), raw: p, id });
    }
    // Read here: later its folder may be closed again.
    for (const p of here.attributes) attributes.push(await sure(p, () => fsp.readFile(rawPath(p), 'utf8')) ?? '');
  });
  // What is in a folder first, or the way to it is closed again.
  for (const { at, mode, forGood } of opened.reverse()) if (!forGood) await fsp.chmod(rawPath(at), mode).catch(() => {});
  found.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { found, unseen, closed: opened.filter((o) => !o.forGood).map(({ id, mode }) => ({ id, mode })), disks, attributes };

  // A folder is itself. A file or a link is what it says, where, and the repository that this leads to,
  // which may be there only later; its times say nothing.
  async function identity(p, st) {
    if (st.isDirectory()) return hash(inode(st));
    if (!st.isFile() && !st.isSymbolicLink()) return hash(inode(st));
    const says = st.isFile() ? (st.size > 65536n ? inode(st) : await fsp.readFile(rawPath(p), 'latin1')) : await fsp.readlink(rawPath(p), 'latin1');
    const of = gitFolders(toText(path.dirname(p)));
    const ids = await Promise.all([of?.own, of?.common].map((f) => (f ? fsp.stat(f, { bigint: true }).then(inode, () => null) : null)));
    return hash(JSON.stringify([inside(p), st.isFile(), says, ids]));
  }
}
