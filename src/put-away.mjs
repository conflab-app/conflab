// "Set my changes aside": the person's changes go into one of Git's own stashes, and the folder is as its last saved
// changes are. "git stash push" is not asked to do it: it stops half way where a folder became a file, passes over files
// that Git was told not to look at, and keeps line ends as Git has them, not as they were. So the stash is made here.
// Git's own commands can use it ("git stash pop"), and one more commit in it has every file byte by byte (bring-back.mjs).
// The folder is changed only when all of it is in the stash, one whole file after the other: after a crash the next try
// finds the stash, and goes on.
import path from 'node:path';
import { asideMessage, asTheyAre, changes, changing, clear, each, filesOf, isGits, latestAside, look, nul, nulList, oneGo, ownIndex, PROJECT, put, sameVersion, stashParts, take, written } from './bring-back.mjs';
import { ConflabError } from './errors.mjs';
import { git, GitError } from './git.mjs';
import { fold, foldsNames, onItsDisk } from './names.mjs';

const LONG = 10 * 60 * 1000;
// Who made it, as "git stash" says it for a person without a name: it is never shared.
const WHO = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((k) => [[`GIT_${k}_NAME`, 'git stash'], [`GIT_${k}_EMAIL`, 'git@stash']]));

const treeOf = async (root, env) => (await git(root, ['write-tree'], { env })).stdout.trim();
const commit = async (root, tree, parents, message) => (
  await git(root, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-F', '-'], { env: WHO, input: message })).stdout.trim();
// Adds the files of the folder with these names to an index.
const add = async (root, names, env) => {
  if (names.length) await git(root, ['update-index', '--add', '--replace', '-z', '--stdin'], { env, input: nul(names), timeoutMs: LONG });
};

// The names of the files that Git was told not to look at (skip-worktree, assume-unchanged).
export const notLookedAt = async (root) => new Set(nulList((await git(root, ['ls-files', '-v', '-z'])).stdout).filter((l) => /^[a-zS] /.test(l)).map((l) => l.slice(2)));

// Puts `files` away for session `id`: { path, gone } (codesync.changedEntries), and files that Git does not list as
// changes. A project inside the project stays as it is. onStored() is called when all of it is in the stash.
// anew: always in a stash of its own.
export async function putAway(root, id, now, files, onStored, { anew = false } = {}) {
  const [base, head] = [(await git(root, ['rev-parse', 'HEAD'])).stdout.trim(), await filesOf(root, 'HEAD')];
  const key = foldsNames(root) ? fold : (p) => p;
  const at = new Map();   // name -> what was there: a file or a link, or undefined
  const own = files.filter((f) => !f.path.endsWith('/') && head.get(f.path)?.mode !== PROJECT);
  if (!own.length) return;
  const looks = oneGo(root, null);
  const found = await each(own, async (f) => (f.gone ? undefined : (await look(looks, f.path)).st));
  for (const [n, f] of own.entries()) at.set(f.path, found[n]);
  // On this disk a new file can have the name of a saved one, in another spelling.
  const taken = [...at].filter(([p, st]) => st && !head.has(p)).map(([p]) => p);
  const keys = new Set(taken.map(key));
  const saved = [...head.values()].filter((v) => v.mode !== PROJECT && (at.has(v.p) || keys.has(key(v.p))));
  // Nothing is begun while another program has Git's lock on this folder.
  const free = await git(root, ['update-index', '--refresh', '--force-write-index'], { allowFail: true, timeoutMs: LONG });
  if (free.code !== 0 && free.code !== 1) throw new GitError(['update-index', '--refresh'], free.code, free.stdout, free.stderr);
  const staged = (await changes(root, ['diff-index', '--cached', 'HEAD'])).filter(({ was, is }) => (was ?? is) && was?.mode !== PROJECT && is?.mode !== PROJECT);

  await onItsDisk(root, async (dir) => {
    const first = await written(root, dir, saved);
    const go = oneGo(root, dir);
    const there = [...at].filter(([, st]) => st).map(([p]) => p);
    const saves = await each(there, async (p) => head.has(p) && isGits(go, p, at.get(p), first.get(head.get(p))));
    const mine = there.filter((p, n) => !saves[n]);   // those that differ from the saved ones
    const inGit = new Set([...head.keys(), ...staged.map((s) => s.p)]);
    const index = await ownIndex(root, dir, 'marked');
    // Out first: a name can be a folder's. An entry made so has no time and no size of a file, so Git looks at the file.
    const note = async (list, env) => {
      const lines = [...list.filter(([, v]) => !v).map(([p]) => `0 ${'0'.repeat(base.length)}\t${p}`), ...list.filter(([, v]) => v).map(([p, v]) => `${v.mode} ${v.id} 0\t${p}`)];
      if (lines.length) await git(root, ['update-index', '-z', '--index-info'], { env, input: nul(lines), timeoutMs: LONG });
    };
    await note(staged.map((s) => [s.p, s.is]), index);
    const work = await ownIndex(root, dir, 'work');
    const gone = [...at].filter(([p, st]) => !st && head.has(p)).map(([p]) => p);
    if (gone.length) await git(root, ['update-index', '--force-remove', '-z', '--stdin'], { env: work, input: nul(gone) });
    const fresh = { GIT_INDEX_FILE: path.join(dir, 'fresh') };
    const bytes = await asTheyAre(root, dir, base.length, 'bytes');
    try {
      await add(root, there.filter((p) => inGit.has(p)), work);
      await add(root, there.filter((p) => !inGit.has(p)), fresh);
      await add(root, mine, bytes);
    } catch (err) {
      for (const p of there) await changing(go, p, at.get(p), () => {});   // it changed just now
      throw err;
    }
    const [i, w, u, b] = [await treeOf(root, index), await treeOf(root, work), await treeOf(root, fresh), await treeOf(root, bytes)];

    const [marked, kept, exact] = [await filesOf(root, i), await filesOf(root, w), await filesOf(root, b)];
    if (mine.length || gone.length || staged.some((s) => s.is && !sameVersion(s.is, kept.get(s.p)))) {
      // What a try that did not end has put away already is not put away twice.
      const last = anew ? null : await latestAside(root, id);
      const old = last && await stashParts(root, last.sha);
      const has = old?.bytes && old.base === base && await (async () => {
        const [m, t, e] = [await filesOf(root, old.index), await filesOf(root, last.sha), await filesOf(root, old.bytes)];
        return mine.every((p) => sameVersion(exact.get(p), e.get(p))) && gone.every((p) => !t.has(p))
          && staged.every((s) => !s.is || sameVersion(s.is, m.get(s.p)) || sameVersion(s.is, kept.get(s.p)));
      })();
      if (!has) {
        // Git notes of a mode only whether a file can be run.
        const modes = process.platform === 'win32' ? {} : Object.fromEntries(mine.filter((p) => at.get(p).isFile())
          .map((p) => [p, Number(at.get(p).mode & 0o777n)]).filter(([, m]) => m !== 0o644 && m !== 0o755));
        const message = asideMessage(id, now);
        const parents = [base, await commit(root, i, [base], `index: ${message}`), await commit(root, u, [], `new files: ${message}`), await commit(root, b, [], JSON.stringify({ modes }))];
        await git(root, ['stash', 'store', '-q', '-m', message, await commit(root, w, parents, message)], { env: WHO });
      }
      onStored();
    }

    // From here on the folder changes. The index first: then a crash leaves files that are in the stash. Where Git was told
    // not to look at a file, it looks again.
    await note([...at.keys()].map((p) => [p, head.get(p)]));
    // By `key`: two names can be one file, and it changes once.
    const onDisk = new Map([...at].filter(([, st]) => st).map(([p, st]) => [key(p), st]));
    const out = new Map(taken.map((p) => [key(p), [p, onDisk.get(key(p))]]));
    await take(go, [...out.values()]);
    const others = new Set(mine);
    const back = new Map(saved.map((v) => [key(v.p), v]));
    await each([...back.values()], async (v) => {
      const st = out.has(key(v.p)) ? undefined : onDisk.get(key(v.p));
      if (st && at.get(v.p) && !others.has(v.p)) return;   // it is as it was saved
      if ((await look(go, v.p)).blocked !== undefined) {
        await clear(go, v.p);
        if ((await look(go, v.p)).blocked !== undefined) throw new ConflabError('dirty', `The file "${v.p}" cannot be written here: something of yours is in its place. Move that out of this folder, then try again. Nothing is lost.`);
      }
      await put(go, first.get(v), v.p, st);
    });
  });
}
