// Runs every test/*.test.mjs file with node's built-in test runner.
// `node --test test/` only works on Node 20 (Node 22 treats it as a file path),
// and shell globs do not expand on Windows, so the file list is built here.
// Helpers in test/helpers/ are never run as tests.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REAL_GIT, realGitFolder } from './helpers/git-path.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => path.join(dir, f));
// Files side by side, never more than the cores: they mostly wait for the programs they start, git above all.
// Ten, not Node's own choice (all cores but one), leaves room for the tests with a time limit when the computer
// is busy with other work. Another number: npm test -- --test-concurrency=4. Node starts the files in the order
// of their names, so a long file late in the alphabet runs alone at the end: split it, or name it earlier.
const atOnce = `--test-concurrency=${Math.min(10, availableParallelism())}`;
// A file that is not done after ten minutes is ended and named, and the others are still reported: a test's own
// time limit does not end a file in which a program still runs. With one and a half cores for all of them the
// longest takes some three. Node before 20.11 does not know the option.
const [major, minor] = process.versions.node.split('.').map(Number);
const limit = major > 20 || minor >= 11 ? ['--test-timeout=600000'] : [];
const { status } = spawnSync(process.execPath, ['--test', atOnce, ...limit, ...process.argv.slice(2), ...files], {
  stdio: 'inherit', shell: false, windowsHide: true, env: { ...process.env, [REAL_GIT]: realGitFolder() },
});
process.exit(status ?? 1);
