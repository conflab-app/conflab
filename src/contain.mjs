// What keeps ChatGPT's work inside its sandbox once Conflab itself touches it.
//
// THE RULE: nothing ChatGPT can write is ever started by Conflab outside the sandbox: not while a prompt
// runs, not when its work is saved and pushed, not by a later background check.
//
// ChatGPT may write everywhere in the project but its .git. Conflab then runs git there, unsandboxed, and
// git starts programs that a .git folder, a hooks folder or a settings file names. So, for each run:
//   1. before it: a project whose git settings start one of its own files gets no prompt
//      (git-settings.mjs); what git reads settings and hooks from is read-only (containRun: rules);
//   2. during it: no git command goes into the project's files (git.mjs: holdFolder);
//   3. after it, also a stopped or failed one: its processes are ended (leftovers.mjs), and every .git
//      that was not there before is moved out of the project (after), but the person's own: a worktree or
//      a submodule that the project's git folder, where ChatGPT cannot write, knows of. Only then git may
//      go in again. What the look cannot see for certain (look-through.mjs) keeps git out, and is never
//      moved or taken for empty;
//   4. saving, pushing and the background check run no hooks (withoutHooks).
// A Conflab that was killed in between does 3 at its next start (finishLeftover). By then the person may
// have made repositories of their own, so nothing is moved before they have chosen (answerLeftover).
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { git, guardProject, heldFolder, holdFolder, isIn, noteHooks, realPlace, releaseFolder, runWithoutHooks } from './git.mjs';
import { gitFolders, readSettings } from './git-settings.mjs';
import { endLeftovers } from './leftovers.mjs';
import { lookThrough, rawPath, takeOffDenials } from './look-through.mjs';

export { heldFolder };

const mac = process.platform === 'darwin';
const ownFolder = (root, ...names) => {
  const of = gitFolders(realPlace(root));
  return of && path.join(of.own, 'conflab', ...names);
};

// Conflab's empty hooks folder, as store.mjs has it.
const hooksFolder = (project) => ownFolder(project, 'hooks') ?? path.join(project, '.git', 'conflab', 'hooks');

// --- looking for .git -------------------------------------------------------

// Names of the project as people read them.
const shown = (name) => {
  const clean = name.split(path.sep).join('/').replace(/[\p{C}"]/gu, '?');
  return `"${clean.length > 120 ? `${clean.slice(0, 117)}...` : clean}"`;
};
const listed = (names) => names.slice(0, 5).map(shown).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');

// Why a look is not certain, and what helps.
const UNSEEN = {
  closed: (n) => `Conflab cannot look into ${n}. Give yourself the right to open it, or delete it.`,
  deep: (n) => `There are so many folders inside each other in this project that Conflab cannot look through them. They begin at ${n}: shorten or delete them.`,
  disk: (n) => `A disk is attached at ${n} since ChatGPT started, and Conflab cannot see what is under it. Eject it.`,
  busy: (n) => `Files in this project keep changing (in ${n}, for one), so Conflab cannot look through it. Stop the program that changes them.`,
};
const notSeen = ([{ path: at, why }]) => UNSEEN[why](shown(why === 'deep' ? at.split(path.sep)[0] : at));

// Every .git below the project but its own: [{ path, id }].
export async function nestedGit(root) {
  return (await lookThrough(realPlace(root))).found;
}

// --- Git LFS ----------------------------------------------------------------

// git-lfs puts a pointer in the commit and uploads the file in a pre-push hook. Conflab runs no hooks for
// ChatGPT's work, so the others would get pointers to files that are nowhere.
const NO_LFS = 'This project keeps large files with Git LFS. Conflab can only do that with Claude for now. Choose Claude under "Your AI".';

// Whether a line of an attributes file gives filter=lfs, to files or to a name for several attributes.
// git-lfs in the person's own settings, without such a line, does nothing here.
const givesLfs = (text) => text.replace(/^\ufeff/, '').split('\n').some((l) => /^[ \t]*[^#\s].*[ \t]filter=lfs(?=[ \t\r]|$)/.test(l));

// attributes: from a look. ChatGPT cannot write the one in the git folder.
async function lfsIn(project, attributes) {
  const of = gitFolders(project);
  const own = of ? await fsp.readFile(path.join(of.common, 'info', 'attributes'), 'utf8').catch(() => '') : '';
  return [own, ...attributes].some(givesLfs);
}

export async function usesLfs(root) {
  const project = realPlace(root);
  const { attributes, unseen } = await lookThrough(project);
  if (unseen.length) throw new ConflabError('folder-held', held(notSeen(unseen)));
  return lfsIn(project, attributes);
}

// --- before a run -----------------------------------------------------------

const repositories = (nested) => nested.map((n) => path.dirname(n.path));

const known = new Set();   // projects whose hooks in git's settings are known (git.mjs: noteHooks)
async function settingsFor(root, repos) {
  const settings = await readSettings(root, repos);
  known.add(realPlace(root));
  return settings;
}

const cannotLook = (unseen) => new ConflabError('project-settings', `${notSeen(unseen)} Until then Conflab does not send prompts to ChatGPT here.`);

// What there is to know before a run. -> { before: the look, rules: paths that ChatGPT may only read }.
// Rejects with the reason when ChatGPT gets no prompt in this project: git's settings would start its files,
// say.
async function prepare(project) {
  guardProject(project);
  const before = await lookThrough(project);
  if (before.unseen.length) throw cannotLook(before.unseen);
  // On Linux a name can be no text (look-through.mjs); neither git nor the sandbox can be given it.
  const noText = before.found.find((n) => n.path.includes('\ufffd'));
  if (noText) throw badName(project, noText.path);
  if (await lfsIn(project, before.attributes)) throw new ConflabError('project-settings', NO_LFS);
  const settings = await settingsFor(project, repositories(before.found));
  if (settings.problem) throw settings.problem;
  return { before, rules: readOnly(project, before.found, settings) };
}

// The same, only asked: a ConflabError, or null.
export async function settingsProblem(root) {
  try {
    await prepare(realPlace(root));
    return null;
  } catch (err) {
    if (err instanceof ConflabError) return err;
    throw err;
  }
}

const HOOKS = ['applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit',
  'pre-rebase', 'post-checkout', 'post-merge', 'pre-push', 'reference-transaction', 'pre-auto-gc', 'post-rewrite', 'post-index-change', 'fsmonitor-watchman'];

const badName = (project, p) => new ConflabError('project-settings', `ChatGPT's sandbox cannot protect ${shown(path.relative(project, p))}, which Git uses, because of the characters in its name. `
  + 'So Conflab does not send prompts to ChatGPT here. Rename it, or use Claude.');

// What git takes settings, hooks or whole repositories from, in the project: paths that ChatGPT may only read.
function readOnly(project, nested, { protect, hooks, ours }) {
  const list = new Set();
  const add = (p) => {
    for (const q of [path.resolve(p), realPlace(p)]) {
      if (!ours(q)) continue;
      if (q === project) throw new ConflabError('project-settings', 'Git\'s settings lead to this project\'s own folder in a way ChatGPT\'s sandbox cannot protect, so Conflab does not send prompts to ChatGPT here.');
      if (/[*?[]/.test(q)) throw badName(project, q);
      list.add(q);
    }
  };
  for (const { path: p } of nested) add(p);
  protect.forEach(add);
  for (const dir of hooks) {
    // husky keeps its own start-up files in "_" and the hooks that they start next to it.
    if (path.basename(dir) === '_' && path.dirname(dir) !== project) add(path.dirname(dir));
    else if (dir === project) HOOKS.forEach((h) => add(path.join(dir, h)));
    else add(dir);
  }
  // Where a .git leads, and links out of a git folder into the project.
  for (const dir of [project, ...repositories(nested)]) {
    const of = gitFolders(dir);
    if (!of) continue;
    for (const folder of new Set([of.own, of.common])) {
      add(folder);
      for (const name of ['config', 'config.worktree', 'hooks', 'info', 'objects', 'refs', 'modules', 'worktrees']) add(path.join(folder, name));
      for (const sub of ['hooks', 'info']) {
        let names = [];
        try { names = fs.readdirSync(path.join(folder, sub)); } catch { /* there is none */ }
        for (const n of names) add(path.join(folder, sub, n));
      }
    }
  }
  return [...list].filter((p) => ![...list].some((q) => q !== p && isIn(q, p)));
}

// macOS: refuses a new .git anywhere below the project, also by moving one there. The sandbox refuses to
// move or remove a folder that a pattern could match something in, so the usual pattern, with "/" in it,
// would stop ChatGPT from removing any folder. Here each "/" is a class of characters that only "/" is
// not excluded from, and the whole path is one name to the program that reads the pattern. Characters that
// mean something in a pattern are a "*". Letters like "é" stay, as the class takes a part of one for a "/": a
// "*" at the end of the project's name would close the project's own .git. Only "deny" takes a pattern, and
// that closes reading too: with a repository in the project already, git in it would fail, so then only the
// look after the run is left.
const SLASH = '[! -.0-~]';
export const newGitPattern = (project) => `/${project.split('/').slice(1).map((c) => c.replace(/[^A-Za-z0-9 _.\u0080-\uffff-]+/g, '*')).join(SLASH)}${SLASH}**${SLASH}.git`;
const literal = (p) => p.replace(/[*?[\]{}\\]/g, '?');   // macOS: a "deny" is read as a pattern

// Makes a run of ChatGPT in the project at `root` ready. Rejects with a plain reason when none may run.
// -> { rules: more of the sandbox's file rules, mark: the run's own, changed(), begin(), after() }.
export async function containRun({ root }) {
  const project = realPlace(root);
  // The run before this one left something that is still there.
  if (heldFolder(project)) throw new ConflabError('folder-held', heldFolder(project));
  const { before, rules: only } = await prepare(project);
  const rules = Object.fromEntries(only.map((p) => [p, 'read']));
  if (mac && !before.found.length) rules[newGitPattern(project)] = 'deny';

  const mark = randomUUID();
  const dir = ownFolder(project, 'run', mark);
  let begun = false;
  const record = { mark, before: before.found.map((n) => n.id), closed: before.closed, disks: before.disks };
  if (dir) {
    await fsp.mkdir(dir, { recursive: true });
    await Promise.all(['open', 'closed'].map((n) => fsp.writeFile(path.join(dir, n), '')));
    if (mac) rules[literal(path.join(dir, 'closed'))] = 'deny';   // only asked about there (leftovers.mjs)
  }
  return {
    rules,
    mark,
    // Whether something is there now that the rules know nothing of. Asked right before the prompt is sent.
    changed: async () => {
      const now = await lookThrough(project);
      return now.unseen.length > 0 || now.found.some((n) => !record.before.includes(n.id));
    },
    // Right before the prompt is sent: written down first, for a Conflab that is killed.
    begin: async () => {
      if (dir) await fsp.writeFile(path.join(dir, 'before.json'), JSON.stringify(record));
      begun = true;
      holdFolder(project, hooksFolder(project));
    },
    // Once Codex has ended. ran: whether it was given the prompt; seen: processes that were below it.
    // asker: for tests. -> { note: a line for the reply, which everyone reads, own: one for this person's page
    // only, left: why git still may not go into the project (each null when there is none), ask: as finishLeftover }.
    after: async ({ ran, seen = [], asker }) => {
      if (ran) return look(project, dir, record, seen, { asker });
      await endLeftovers(null, seen);
      if (begun) releaseFolder(project);
      if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      return { ...NOTHING, ask: [] };
    },
  };
}

// --- after a run ------------------------------------------------------------

const NOTHING = { note: null, own: null, left: null };

const run = (file, args) => new Promise((resolve) => { execFile(file, args, () => resolve()); });

// Takes off what keeps a file from being moved: permissions and, on macOS, locks and access lists.
async function unlock(p) {
  if (mac) {
    await run('/usr/bin/chflags', ['-h', 'nouchg,nouappnd', p]);
    await takeOffDenials(p);
  }
  const st = await fsp.lstat(p).catch(() => null);
  if (st?.isDirectory()) await fsp.chmod(p, (st.mode & 0o7777) | 0o700).catch(() => {});
}

// Moves the .git at `from` (as in a look) out. What closed it goes, so that the person can use it.
async function move({ path: from, raw }, to) {
  const bytes = rawPath(raw);
  try { await fsp.rename(bytes, to); } catch { /* locked, or another disk */
    const up = path.dirname(from);
    const mode = (await fsp.lstat(up)).mode & 0o7777;
    await unlock(up);
    await unlock(from);
    try {
      await fsp.rename(bytes, to).catch(async (err) => {
        if (err.code !== 'EXDEV') throw err;
        await fsp.cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
        await fsp.rm(from, { recursive: true, force: true });
      });
    } finally {
      await fsp.chmod(up, mode).catch(() => {});
    }
  }
  await unlock(to);
}

// Whether the new .git at `file` is a worktree or a submodule of this project's. Then it is a file, it leads
// into the project's git folder, and what is registered there leads back to it. ChatGPT can write none of
// that, so the person made it (or the same thing was put back). -> false, true, or why git's settings for
// it keep git out all the same (a text).
async function ofThisProject(project, file) {
  const of = gitFolders(project);
  const dir = path.dirname(file);
  const st = await fsp.lstat(file).catch(() => null);
  const to = path.basename(file) === '.git' && st?.isFile() ? gitFolders(dir) : null;
  if (!of || !to) return false;
  let back;
  if (path.dirname(to.own) === path.join(of.common, 'worktrees') && to.common === of.common) {
    back = path.resolve(to.own, (await fsp.readFile(path.join(to.own, 'gitdir'), 'utf8').catch(() => '')).trim());
    if (path.basename(back) !== '.git') return false;
    back = path.dirname(back);
  } else if (to.own === to.common && [of.own, of.common].some((f) => to.own !== path.join(f, 'modules') && isIn(path.join(f, 'modules'), to.own))) {
    const r = await git(project, ['config', '--file', path.join(to.own, 'config'), '--get', 'core.worktree'], { allowFail: true });
    if (r.code !== 0) return false;
    back = path.resolve(to.own, r.stdout.trim());
  } else return false;
  if (realPlace(back) !== realPlace(dir)) return false;
  // Nothing in there is a link back to where ChatGPT can write.
  const writable = (p) => isIn(project, realPlace(p)) && !isIn(path.join(project, '.git'), realPlace(p));
  const names = await fsp.readdir(to.own).catch(() => null);
  if (!names || [to.own, to.common, ...names.map((n) => path.join(to.own, n))].some(writable)) return false;
  for (const sub of ['hooks', 'info']) {
    const more = await fsp.readdir(path.join(to.own, sub)).catch(() => []);
    if (more.some((n) => writable(path.join(to.own, sub, n)))) return false;
  }
  return (await settingsFor(project, [dir])).problem?.message ?? true;
}

// Settings of a repository that start nothing. A short list on purpose: any other may, now or in a later git.
const HARMLESS = new RegExp(`^(?:${[
  'core\\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf)',
  'extensions\\.(?:objectformat|refstorage|worktreeconfig)', 'remote\\..+\\.(?:url|pushurl|fetch)', 'branch\\..+\\.(?:remote|merge|rebase)',
  'user\\.(?:name|email)', 'submodule\\..+\\.(?:url|active)', 'init\\.defaultbranch',
].join('|')})$`, 'is');

// Whether the new .git at `file` is a plain repository that can start nothing, so that the person may keep it.
// Its settings are read as files: git run in it would already use them. What it borrows (alternates) and
// info/attributes start nothing by themselves: that takes a setting.
async function canBeKept(project, file) {
  try {
    const st = await fsp.lstat(file);
    // One line only: with more, git and gitFolders could each read another place.
    if (!st.isDirectory() && !(st.isFile() && /^gitdir: [^\r\n]+\n?$/.test(await fsp.readFile(file, 'utf8')))) return false;
    const dir = st.isDirectory() ? file : gitFolders(path.dirname(file)).own;
    const inIt = await fsp.readdir(dir, { withFileTypes: true });
    const is = (name, kind) => inIt.some((e) => e.name === name && e[kind]());
    if (!is('HEAD', 'isFile') || !is('objects', 'isDirectory') || !is('refs', 'isDirectory')) return false;
    // A link, or a common folder, leads to settings and hooks somewhere else; modules/ has repositories of its own.
    if (inIt.some((e) => e.isSymbolicLink() || /^(?:commondir|modules)$/i.test(e.name))) return false;
    if (inIt.some((e) => /^hooks$/i.test(e.name)) && (await fsp.readdir(path.join(dir, 'hooks'))).some((n) => !n.endsWith('.sample'))) return false;
    for (const { name } of inIt.filter((e) => /^config(?:\.worktree)?$/i.test(e.name))) {
      const { stdout } = await git(project, ['config', '--file', path.join(dir, name), '--no-includes', '-z', '--list']);
      for (const entry of stdout.split('\0').filter(Boolean)) {
        const [key, ...value] = entry.split('\n');
        // "ext::command", and any other name before "::", is a program that git starts.
        if (!HARMLESS.test(key) || (/url$/i.test(key) && /^\s*[^/]*::/.test(value.join('\n')))) return false;
      }
    }
    return true;
  } catch { return false; }
}

// For everyone, and for the person whose computer it is.
export const NOT_ASKED = 'Conflab could not check whether every command of this turn has ended.';
const NOT_ASKED_HERE = 'Conflab could not check whether a command ChatGPT started is still running on this computer.';
const held = (why) => `${why} Until then Conflab does not use Git in this folder, and ChatGPT's changes are not saved.`;

const names = (list) => listed(list.map((n) => n.name));

const asking = new Set();   // projects whose last run a killed Conflab had started

// Ends what is left of the run, moves every new .git out of the project but the person's own, and lets git
// in again, or says why not. ask: nothing is moved before the person has chosen. -> as finishLeftover().
async function look(project, dir, record, seen, { asker, ask = false } = {}) {
  const moved = [];
  let place = null;
  const keep = (why, more = {}) => {
    holdFolder(project, hooksFolder(project), held(why));
    if (ask) asking.add(project);
    return { note: noteOf(project, moved, place), own: null, left: held(why), ask: [], ...more };
  };
  const of = dir && { mark: record.mark, open: path.join(dir, 'open'), closed: path.join(dir, 'closed') };
  const ended = await endLeftovers(of, seen, { asker });
  if (ended === false) return keep('A command ChatGPT started is still running and cannot be ended. Restart this computer.');
  for (let round = 0; ; round++) {
    const now = await lookThrough(project, record);
    const [failed, open] = [[], []];
    let reason = null;
    let again = false;
    for (const n of now.found) {
      if (record.before.includes(n.id)) continue;
      const item = { id: n.id, name: path.relative(project, n.path).split(path.sep).join('/'), path: n.path, raw: n.raw };
      const known = await ofThisProject(project, n.path);
      if (known === true) continue;
      if (known) reason ??= known;
      else if (ask && !record.move?.includes(n.id)) {
        // Asked each time until git goes in, so also at the click.
        const can = await canBeKept(project, n.path);
        if (!can || !record.kept?.includes(n.id)) open.push({ ...item, keep: can });
      }
      else {
        try {
          place ??= await newPlace(project);
          await move(item, path.join(place, String(moved.length + 1)));
          moved.push(item);
          again = true;
        } catch { failed.push(item); }
      }
    }
    if (place && moved.length) await fsp.writeFile(path.join(place, 'where.txt'), moved.map((m, i) => `${i + 1}  was  ${m.name}\n`).join('')).catch(() => {});
    if (failed.length) return keep(`Conflab could not move ${names(failed)} out of this project. Delete it yourself.`);
    if (again && round < 10) continue;
    if (again) return keep(`New Git folders keep appearing in this project (${names(moved.slice(-1))}, for one). Stop the program that makes them.`);
    if (now.unseen.length) return keep(notSeen(now.unseen));
    if (open.length) {
      const [bad, many] = [open.filter((o) => !o.keep), open.length > 1];
      const why = `${bad.length > 1 ? 'hold' : 'holds'} settings that can start programs, or that Conflab does not know`;
      const them = bad.length > 1 ? 'them' : 'it';
      return keep(`Conflab was closed while ChatGPT worked here, and ${names(open)} ${many ? 'are' : 'is'} new since then. ${
        !bad.length ? `What ChatGPT makes there could start programs outside its sandbox, so choose what Conflab does with ${many ? 'them' : 'it'}.`
          : bad.length === open.length ? `${many ? 'They' : 'It'} ${why}. You can put ${them} back yourself later, but first let Conflab move ${them} out of the project.`
            : `${names(bad)} ${why}, so ${bad.length > 1 ? 'they' : 'it'} can only be moved out; you can put ${them} back yourself later. Choose what Conflab does with each.`}`,
      { ask: open.map(({ id, name, keep: can }) => ({ id, name: shown(name).slice(1, -1), keep: can })) });
    }
    if (reason) return keep(reason);
    break;
  }
  releaseFolder(project);
  asking.delete(project);
  if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  const unsure = ended === null;
  return { note: [unsure ? NOT_ASKED : null, noteOf(project, moved, place)].filter(Boolean).join(' ') || null, own: unsure ? NOT_ASKED_HERE : null, left: null, ask: [] };
}

function noteOf(project, moved, place) {
  if (!moved.length) return null;
  const folder = path.relative(gitFolders(project).own, place).split(path.sep).join('/');
  return `Conflab moved ${names(moved)} out of this project: Git settings that ChatGPT makes could start programs outside its sandbox. `
    + `Nothing was deleted. It is in the folder "${folder}", in the project's Git folder. `
    + (moved.length === 1 ? `To bring it back, move "1" from there to ${names(moved)}.` : 'To bring one back, move it from there to its old place, which "where.txt" there names.');
}

async function newPlace(project) {
  const parent = ownFolder(project, 'set-aside');
  await fsp.mkdir(parent, { recursive: true });
  return fsp.mkdtemp(path.join(parent, `${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}-`));
}

// --- a run that was not looked after -----------------------------------------

async function records(project) {
  const dir = ownFolder(project, 'run');
  const names = dir ? await fsp.readdir(dir).catch(() => []) : [];
  return Promise.all(names.map(async (name) => ({
    dir: path.join(dir, name), text: await fsp.readFile(path.join(dir, name, 'before.json'), 'utf8').catch(() => null),
  })));
}

// Whether the last run of ChatGPT here was cut off before its look.
export async function unfinished(root) {
  return (await records(realPlace(root))).some((r) => r.text !== null);
}

const parse = (text) => {
  try {
    const r = JSON.parse(text);
    return Array.isArray(r?.before) ? { closed: [], disks: [], ...r } : null;
  } catch { return null; }   // cut off while it was written: then no prompt was sent
};

// Does the look of such runs, and the one that kept git out, again. -> { note, own, left } as after(), and
// ask: [{ id, name, keep }], the .git that the person has to choose about: only after a Conflab that was
// killed. keep: whether they may keep it (canBeKept).
export async function finishLeftover(root) {
  const project = realPlace(root);
  const out = { ...NOTHING, ask: [] };
  const ask = asking.has(project) || !heldFolder(project);
  for (const { dir, text } of await records(project)) {
    const record = text === null ? null : parse(text);
    if (!record) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      continue;
    }
    const { note, own, left, ask: open } = await look(project, dir, record, [], { ask });
    out.note = [out.note, note].filter(Boolean).join(' ') || null;
    out.own = own ?? out.own;
    out.left = left ?? out.left;
    out.ask.push(...open);
  }
  // With two of them, one that is done must not let git in while the other cannot be.
  if (out.left) {
    holdFolder(project, hooksFolder(project), out.left);
    if (ask) asking.add(project);
  }
  return out;
}

// The person's choice about one of `ask`: it is theirs and stays, or it goes. Done by the next finishLeftover(),
// which keeps only what may be kept then.
export async function answerLeftover(root, id, theirs) {
  if (!/^[0-9a-f]{32}$/.test(id)) return;
  for (const { dir, text } of await records(realPlace(root))) {
    const record = text === null ? null : parse(text);
    if (!record) continue;
    const to = theirs ? 'kept' : 'move';
    record[to] = [...(record[to] ?? []), id];
    const file = path.join(dir, 'before.json');
    await fsp.writeFile(`${file}.new`, JSON.stringify(record));
    await fsp.rename(`${file}.new`, file);
  }
}

// --- saving, pushing, background checks -------------------------------------

// Runs fn: git commands started in it run no hooks, wherever git's settings say those are.
export async function withoutHooks(root, fn) {
  const project = realPlace(root);
  guardProject(project);
  if (!known.has(project)) {
    const r = await git(project, ['config', '-z', '--name-only', '--get-regexp', '^hook\\..*\\.(command|event)$'], { allowFail: true }).catch(() => null);
    noteHooks((r?.stdout ?? '').split('\0').map((k) => /^hook\.(.+)\.\w+$/is.exec(k)?.[1]).filter(Boolean));
    known.add(project);
  }
  return runWithoutHooks(hooksFolder(project), fn);
}
