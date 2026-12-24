// Which folder a start of the app asks for, and when two folders are the same one.
import path from 'node:path';

// The folder after --open on a command line, or null.
export function openArg(argv) {
  const i = argv.indexOf('--open');
  const value = i >= 0 ? argv[i + 1] : undefined;
  return typeof value === 'string' && value !== '' && !value.startsWith('--') ? value : null;
}

// The folder a second start of the app asked for, from the { open, cwd } it passed to the
// first: Chromium may reorder its command line, and a relative folder means one inside the
// second start's working folder, not the first's. Null when it asked for none.
export function requestedFolder(data) {
  if (!data || typeof data.open !== 'string' || data.open === '') return null;
  if (typeof data.cwd !== 'string' || data.cwd === '') return path.isAbsolute(data.open) ? data.open : null;
  return path.resolve(data.cwd, data.open);
}

// A folder in a form that compares equal for the same folder. Windows paths ignore letter
// case and take either slash (git gives the root as C:/…, the folder dialog as C:\…).
export function folderKey(folder, platform = process.platform) {
  if (platform !== 'win32') return path.posix.resolve(folder);
  return path.win32.resolve(folder).replace(/\\/g, '/').toLowerCase();
}

// The open project (of `projects`, each { win, root }) whose root is `root`, leaving out the
// window `except` (one being started again); null for none.
export function projectFor(projects, root, { except = null, platform = process.platform } = {}) {
  if (typeof root !== 'string' || root === '') return null;
  const key = folderKey(root, platform);
  for (const p of projects) {
    if (p.win !== except && typeof p.root === 'string' && p.root !== '' && folderKey(p.root, platform) === key) return p;
  }
  return null;
}
