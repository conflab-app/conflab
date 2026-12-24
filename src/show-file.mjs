// "Show in folder" for a file of an answer: the computer's own file window opens and points at it. The file
// itself is never opened or run: an AI may have written it.
import { spawn as spawnProcess } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { envValue } from './tool-run.mjs';

const WAIT_MS = 1500;

// What to start for the file at `abs`: { file, args, options }.
export function showCommand(abs, platform = process.platform, env = process.env) {
  if (platform === 'darwin') return { file: '/usr/bin/open', args: ['-R', abs], options: {} };
  if (platform === 'win32') {
    // Explorer reads its own command line: the quotes go round the path only. A path it was given without
    // "/select," it would open. No path has a quote in it (inFolder).
    const explorer = path.win32.join(envValue(env, 'SYSTEMROOT', 'win32') || 'C:\\Windows', 'explorer.exe');
    return { file: explorer, args: [`/select,"${abs}"`], options: { windowsVerbatimArguments: true } };
  }
  return { file: 'xdg-open', args: [path.posix.dirname(abs)], options: {} };
}

// The full path of a file an answer names, if it is in the folder `root` now, else null. The name comes from
// other people's computers: it must be a plain path below root, with no link anywhere on the way.
// "dir/" is a folder.
export async function inFolder(root, file, platform = process.platform) {
  if (typeof file !== 'string' || /[\0\n\r]/.test(file)) return null;
  const folder = file.endsWith('/');
  const parts = (folder ? file.slice(0, -1) : file).split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  if (platform === 'win32' && parts.some((p) => /[\\:"*?<>|]|[. ]$/.test(p))) return null;
  let at = root;
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part);
    const stat = await fsp.lstat(at).catch(() => null);
    if (!(i === parts.length - 1 && !folder ? stat?.isFile() : stat?.isDirectory())) return null;
  }
  return at;
}

// Starts it. Some file windows run on until they are closed, so after waitMs all is taken to be well.
export function startShow(abs, { platform = process.platform, env = process.env, spawn = spawnProcess, waitMs = WAIT_MS } = {}) {
  const { file, args, options } = showCommand(abs, platform, env);
  return new Promise((resolve, reject) => {
    const failed = () => reject(new ConflabError('no-show', `This computer could not show the folder. The file is here: ${abs}`));
    // Not hidden (windowsHide): that would hide the window that was asked for. Not in the project's folder,
    // where a program of the same name could lie.
    const child = spawn(file, args, { ...options, cwd: path.parse(abs).root, env, shell: false, stdio: 'ignore', detached: true });
    const timer = setTimeout(resolve, waitMs);
    child.on('error', () => { clearTimeout(timer); failed(); });
    // Explorer ends with 1 also when all went well.
    child.on('exit', (code) => { clearTimeout(timer); if (code === 0 || platform === 'win32') resolve(); else failed(); });
    child.unref();
  });
}
