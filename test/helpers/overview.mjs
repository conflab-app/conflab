// What test/overview*.test.mjs share: commits in a chosen name, and session data as Conflab writes it.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git, headSha } from '../../src/git.mjs';
import { HISTORY_MAX } from '../../src/overview.mjs';

export const toJson = (v) => `${JSON.stringify(v, null, 2)}\n`;
export const T0 = Date.UTC(2026, 11, 10, 10, 0, 0);
export const iso = (n) => new Date(T0 + n * 60000).toISOString();
let tick = 0;

// Who makes a commit, at a time one minute after the last one.
export function as(name, email) {
  tick += 1;
  const date = `@${Math.floor((T0 + tick * 60000) / 1000)} +0000`;
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
}
export const KARL = ['Karl', 'karl@example.com'];
export const STRANGER = ['Stranger', 'stranger@example.com'];

export async function commit(dir, [name, email], file, message = `change ${file}`) {
  await fsp.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
  await fsp.writeFile(path.join(dir, file), `${file} ${tick}\n`);
  await git(dir, ['add', file]);
  await git(dir, ['commit', '-q', '-m', message], { env: as(name, email) });
  return headSha(dir);
}
export const push = (dir, ref) => git(dir, ['push', '-q', '-f', 'origin', `HEAD:refs/heads/${ref}`]);

// A data branch conflab-data/<id> built with plumbing (no worktree), pushed to origin.
// `logFiles`: extra files for log/, as [name, text].
export async function pushData(dir, id, { title, createdBy, people, log, logFiles = [] }) {
  const blob = async (text) => (await git(dir, ['hash-object', '-w', '--stdin'], { input: text })).stdout.trim();
  const tree = async (entries) => (await git(dir, ['mktree'], { input: entries.map(([m, t, s, n]) => `${m} ${t} ${s}\t${n}\n`).join('') })).stdout.trim();
  const peopleTree = await tree(await Promise.all(people.map(async (p) => ['100644', 'blob', await blob(toJson(p)), `${p.id}.json`])));
  const top = [
    ['100644', 'blob', await blob('* -text\n'), '.gitattributes'],
    ['100644', 'blob', await blob(toJson({ version: 1, id, title, codeBranch: `conflab/${id}`, createdBy, createdAt: iso(0) })), 'session.json'],
    ['040000', 'tree', peopleTree, 'people'],
  ];
  if (log.length || logFiles.length) {
    const entries = await Promise.all(log.map(async (e, i) => ['100644', 'blob', await blob(toJson({ seq: i + 1, ...e })), `${String(i + 1).padStart(6, '0')}.json`]));
    for (const [name, text] of logFiles) entries.push(['100644', 'blob', await blob(text), name]);
    top.push(['040000', 'tree', await tree(entries), 'log']);
  }
  const sha = (await git(dir, ['commit-tree', await tree(top), '-m', 'data'], { env: as('Conflab', 'data@example.invalid') })).stdout.trim();
  await git(dir, ['push', '-q', '-f', 'origin', `${sha}:refs/heads/conflab-data/${id}`]);
  return sha;
}
export const reply = (by, sha, at, summary = '') => ({ kind: 'reply', by, text: 'done', summary, files: ['x'], actions: [], denials: [], commit: sha.slice(0, 7), error: null, at, stint: 1 });
export const PEOPLE = [{ id: 'karl', name: 'Karl', colour: 0, firstJoined: iso(0) }, { id: 'tobias', name: 'Tobias', colour: 1, firstJoined: iso(1) }];
export const opts = (cache, extra = {}) => ({ cache, meId: 'karl', people: () => PEOPLE, step: (fn) => fn(), ...extra });

// Runs `run` with git's own trace written to a file: its result, how many history reads (D8) it
// ran, and how many `git log` commands of any kind. The history read is the only `git log` with
// --max-count=HISTORY_MAX.
export async function traced(run) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-trace-'));
  const file = path.join(dir, 'trace.txt');
  const was = process.env.GIT_TRACE;
  process.env.GIT_TRACE = file;
  try {
    const result = await run();
    const text = fs.existsSync(file) ? await fsp.readFile(file, 'utf8') : '';
    const history = new RegExp(` log .*--max-count=${HISTORY_MAX}(?!\\d)`);
    const traces = text.split('\n');
    return { result, historyReads: traces.filter((l) => history.test(l)).length, logs: traces.filter((l) => / built-in: git log /.test(l)).length };
  } finally {
    if (was === undefined) delete process.env.GIT_TRACE;
    else process.env.GIT_TRACE = was;
    await fsp.rm(dir, { recursive: true, force: true });
  }
}
