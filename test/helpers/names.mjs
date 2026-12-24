// What the tests of names of files (file-names*.test.mjs) share: a folder with names that another computer made, and
// a session of Karl and Sam with them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bannerFor } from '../../public/render.js';
import * as codesync from '../../src/codesync.mjs';
import { git } from '../../src/git.mjs';
import { outsideCommit, setup, startAll, tip } from './engine.mjs';

export const COMPOSED = 'caf\u00e9.txt';
export const APART = 'cafe\u0301.txt';   // e, then an accent
export const NOW = new Date('2026-12-22T10:00:00Z');

// Whether this disk takes the two names for one file.
export function oneFile(a, b) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-names-'));
  try {
    fs.writeFileSync(path.join(dir, a), '');
    return fs.existsSync(path.join(dir, b));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
export const [foldsAccents, foldsCases] = [oneFile(APART, COMPOSED), oneFile('Notes.txt', 'notes.txt')];
export const accents = { skip: foldsAccents ? false : 'this disk keeps the two names apart' };
export const cases = { skip: foldsCases ? false : 'this disk keeps the two names apart' };

export const SHARP = ['STRA\u1e9eE.txt', 'stra\u00dfe.txt'];
export const sharps = { skip: oneFile(...SHARP) ? false : 'this disk keeps the two names apart' };

export const list = (out) => out.split('\0').filter(Boolean);
// The files of a commit: name -> text.
export async function filesAt(repo, sha) {
  const out = {};
  for (const line of list((await git(repo, ['ls-tree', '-r', '-z', sha])).stdout)) {
    const [, , blob, name] = /^(\S+) blob (\S+)\t(.*)$/s.exec(line);
    out[name] = (await git(repo, ['cat-file', 'blob', blob])).stdout;
  }
  return out;
}

// ---- one folder on conflab/x, cloned by Git itself --------------------------------------------

export const README = { 'README.md': 'hi\n' };
export async function folder(files, fn) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-folder-')));
  try {
    const [remote, root] = [path.join(base, 'remote.git'), path.join(base, 'clone')];
    await git(base, ['init', '-q', '--bare', '-b', 'main', remote]);
    let n = 0;
    // A commit from another computer: `null` takes a file away.
    const outside = async (changes) => {
      const who = { NAME: 'other', EMAIL: 'other@example.com' };
      const env = { GIT_INDEX_FILE: path.join(base, `index${n++}`), ...Object.fromEntries(Object.entries(who).flatMap(([k, v]) => [[`GIT_AUTHOR_${k}`, v], [`GIT_COMMITTER_${k}`, v]])) };
      const on = (await git(remote, ['rev-parse', '-q', '--verify', 'refs/heads/conflab/x'], { allowFail: true })).stdout.trim();
      if (on) await git(remote, ['read-tree', on], { env });
      let input = '';
      for (const [f, text] of Object.entries(changes)) {
        input += text === null ? `0 ${'0'.repeat(40)}\t${f}\0`
          : `100644 ${(await git(remote, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim()}\t${f}\0`;
      }
      await git(remote, ['update-index', '-z', '--index-info'], { env, input });
      const tree = (await git(remote, ['write-tree'], { env })).stdout.trim();
      const sha = (await git(remote, ['commit-tree', tree, ...(on ? ['-p', on] : []), '-m', 'other'], { env })).stdout.trim();
      await git(remote, ['update-ref', 'refs/heads/conflab/x', sha]);
      return sha;
    };
    const first = await outside({ ...README, ...files });
    await git(base, ['clone', '-q', '-b', 'conflab/x', remote, root]);
    await git(root, ['config', 'user.name', 'Karl']);
    await git(root, ['config', 'user.email', 'karl@example.com']);
    const at = (p) => path.join(root, p);
    await fn({
      root, remote, first, outside, at,
      write: (p, text) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), text); },
      git: (...args) => git(root, args),
      head: async () => (await git(root, ['rev-parse', 'HEAD'])).stdout.trim(),
      save: async (more = {}) => codesync.saveWork(root, 'x', { message: 'save', since: (await git(root, ['rev-parse', 'HEAD'])).stdout.trim(), keep: [], ...more }),
      status: async () => list((await git(root, ['status', '--porcelain', '-z', '--untracked-files=all'])).stdout),
      onDisk: () => fs.readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((e) => !e.isDirectory() && !path.join(e.parentPath, e.name).startsWith(at('.git') + path.sep))
        .map((e) => [path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'), fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')]).sort(),
    });
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}

export const TWO = { 'Notes.txt': 'capital\n', 'notes.txt': 'small\n' };
export const RENAMED = { 'Notes.txt': null, 'capital.txt': 'capital\n' };

export const mended = (files, change) => Object.fromEntries(Object.entries({ ...README, ...files, ...change }).filter(([, text]) => text !== null));
export const sorted = (files) => Object.entries(files).sort();

// ---- Karl and Sam -----------------------------------------------------------------------------

// A session of the two, `files` then come from a third computer, and both have looked.
export async function world(files, fn) {
  const w = await setup(['Karl', 'Sam']);
  try {
    const id = await startAll(w, 'Names');
    const [K, S] = w.engines;
    const both = async () => { for (const e of [K, S, K, S]) await e.tick(); };
    await outsideCommit(w, id, files);
    await both();
    await fn({
      w, id, K, S, both, at: (i, name) => path.join(w.world.clones[i], name),
      shared: async () => filesAt(w.world.remote, await tip(w, id)),
      seed: { 'README.md': '# test project\n' },
      outside: async (more) => { await outsideCommit(w, id, more); await both(); },
    });
  } finally { await w.close(); }
}
export const inStep = (...engines) => engines.forEach((e) => {
  const { step } = e.view().session;
  assert.deepEqual([step.inStep, step.reason, step.files], [true, null, []]);
});
export const says = (e, id) => {
  const b = bannerFor(e.view());
  assert.equal(b.setAside, false);
  assert.match(b.text, /"Notes\.txt" and "notes\.txt"/);
  assert.match(b.text, new RegExp(`rename one of the two on GitHub, on the branch conflab/${id}`));
};
