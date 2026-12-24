// "Conflab 0.3.1 is available": when to ask GitHub, what is kept between starts (updates.json
// in the app's own data folder) and what the line shows. It knows nothing about windows.
import fsp from 'node:fs/promises';
import { savesInTurn, writeJson } from './recent.mjs';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

// The saved state; what is missing or damaged is the default. The file only says which release
// was found: its address is made from the tag again.
async function loadState(file, { releaseOf }) {
  let value = null;
  try { value = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { /* the defaults */ }
  const { auto, checkedAt, answered, latest, dismissed } = value ?? {};
  return {
    auto: auto !== false,
    checkedAt: Number.isFinite(checkedAt) ? checkedAt : null, // the last request
    answered: answered === true,                                // and whether GitHub answered it
    latest: releaseOf(String(latest?.url ?? '').split('/').pop()),
    dismissed: typeof dismissed === 'string' ? dismissed : null,
  };
}

// release: src/update.mjs, which the app loads from its own copy of Conflab. onChange() is
// called each time shown() differs from before. load() comes first.
export function watchUpdates({ file, current, packaged, release, now = Date.now, later = setTimeout, onChange }) {
  let state = null;
  let retry;
  const save = savesInTurn(file, writeJson);

  // The release to show a line for, { version, url }, or null.
  const shown = () => {
    const { auto, latest, dismissed } = state;
    return auto && latest && latest.version !== dismissed && release.isNewer(latest.version, current) ? latest : null;
  };
  const change = (more) => {
    const before = shown()?.version;
    state = { ...state, ...more };
    save(state).catch(() => {}); // as for the recent list: it then holds until the app quits
    if (shown()?.version !== before) onChange();
  };
  // At most one request in 24 hours once GitHub answered, and one an hour while it did not: then
  // the known release stays, and it is tried again while the app is open. Only the packaged app asks.
  const check = async () => {
    clearTimeout(retry);
    if (!packaged || !state.auto) return;
    // A last request in the future means the clock was set back: nobody knows how old it is, so
    // the wait starts anew.
    if (state.checkedAt > now()) change({ checkedAt: now() });
    const wait = () => (state.checkedAt ?? -Infinity) + (state.answered ? DAY_MS : HOUR_MS) - now();
    if (wait() <= 0) {
      change({ checkedAt: now(), answered: false });
      const latest = await release.newestRelease({ current });
      if (latest !== undefined) change({ latest, answered: true });
    }
    clearTimeout(retry); // another check may have set it meanwhile
    if (!state.answered) retry = later(check, wait());
  };

  return {
    async load() { state = await loadState(file, release); },
    get auto() { return state.auto; },
    shown,
    check,
    setAuto(on) { change({ auto: on }); },
    // Only the version shown, so that a late click never hides a newer one.
    dismiss(version) { if (version === shown()?.version) change({ dismissed: version }); },
    idle: save.idle,
  };
}
