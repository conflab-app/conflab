// On a Mac /usr/bin/git only looks up Apple's real git and starts that, which doubles the time of every
// git command. The tests that start thousands (fast-git.mjs) take the real one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SHIM = '/usr/bin';

// test/run.mjs looks once and hands the answer ('' for none) to every test file in this variable.
export const REAL_GIT = 'CONFLAB_TEST_REAL_GIT';

// -> the folder of the git that /usr/bin/git would start, or ''.
export function realGitFolder(platform = process.platform) {
  if (platform !== 'darwin') return '';
  try {
    const file = execFileSync('/usr/bin/xcrun', ['-f', 'git'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return path.isAbsolute(file) && fs.existsSync(file) ? path.dirname(file) : '';
  } catch { return ''; }
}

// `value` (a PATH) with `folder` just in front of /usr/bin, when git would come from there.
export function withRealGit(value, folder) {
  const dirs = value.split(path.delimiter);
  const first = dirs.findIndex((d) => fs.existsSync(path.join(d, 'git')));
  if (!folder || first < 0 || path.resolve(dirs[first]) !== SHIM) return value;
  return dirs.toSpliced(first, 0, folder).join(path.delimiter);
}
