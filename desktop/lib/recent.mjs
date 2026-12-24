// The recently opened project folders: a JSON array of paths, newest first, in the app's
// own data folder. Nothing but folder paths is ever stored.
import fsp from 'node:fs/promises';
import path from 'node:path';

export const MAX_RECENT = 8;

// The list with `folder` first, once, and at most MAX_RECENT entries.
export function addRecent(list, folder) {
  return [folder, ...list.filter((f) => f !== folder)].slice(0, MAX_RECENT);
}

async function isFolder(p) {
  try { return (await fsp.stat(p)).isDirectory(); } catch { return false; }
}

// The saved list, without anything that is not a path to a folder that still exists.
// A missing or damaged file is an empty list.
export async function loadRecent(file, { exists = isFolder } = {}) {
  let value;
  try {
    value = JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const f of value) {
    if (typeof f !== 'string' || f === '' || out.includes(f)) continue;
    if (await exists(f)) out.push(f);
    if (out.length === MAX_RECENT) break;
  }
  return out;
}

// Written to a temporary file first, so a crash never leaves half a file.
export async function writeJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`);
  await fsp.rename(tmp, file);
}

export const saveRecent = (file, list) => writeJson(file, list.slice(0, MAX_RECENT));

// A save function for `file` that writes one list (or other value) at a time, in the order it was called,
// so two saves close together never share the temporary file. Each call's promise settles
// when its own write has; a failed write does not stop the next. `idle()` settles once
// every save started so far has finished.
export function savesInTurn(file, save = saveRecent) {
  let last = Promise.resolve();
  const saveInTurn = (list) => {
    const next = last.then(() => save(file, list));
    last = next.catch(() => {});
    return next;
  };
  saveInTurn.idle = () => last;
  return saveInTurn;
}
