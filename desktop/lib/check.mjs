// "This computer" on the welcome window: the check runs in a process of its own
// (check-host.mjs). This file starts one, waits for its lines and stops it, and looks up what
// a line's Copy or link button stands for; it knows nothing about windows.

export const CHECK_LIMIT_MS = 40000;  // the check allows itself 15 seconds a line, two one after the other
const KILL_AFTER_MS = 2000;

// Starts a check with fork() and returns:
//   lines   resolves with checkComputer's lines, or [] when the check itself failed
//   exited  resolves when the process has ended
//   stop()  asks it to end what it started and leave, ends it by force after killAfterMs;
//           returns exited
export function startCheck({ fork, forceKill, limitMs = CHECK_LIMIT_MS, killAfterMs = KILL_AFTER_MS }) {
  const child = fork();
  let resolveLines;
  let stopping = false;
  let gone = false;
  let killTimer = null;
  const lines = new Promise((resolve) => { resolveLines = resolve; });
  const kill = () => { if (!gone) forceKill(child); };
  const finish = (found) => {
    clearTimeout(limit);
    resolveLines(found);
  };
  const limit = setTimeout(() => { finish([]); kill(); }, limitMs);
  child.on('message', (m) => {
    if (m?.type !== 'checked' || !Array.isArray(m.lines)) return;
    finish(m.lines);
    kill();
  });
  const exited = new Promise((resolve) => {
    child.on('exit', () => {
      gone = true;
      clearTimeout(killTimer);
      finish([]);
      resolve();
    });
  });
  const stop = () => {
    if (gone || stopping) return exited;
    stopping = true;
    try { child.postMessage({ type: 'stop' }); } catch { /* it may be gone already */ }
    killTimer = setTimeout(kill, killAfterMs);
    return exited;
  };
  return { lines, exited, stop };
}

// The command ('command') or address ('url') that fixes line `id` of the last check, or null.
// The page only ever sends an id.
export function fixOf(lines, id, kind) {
  return lines.find((line) => line.id === id)?.fix?.[kind] ?? null;
}
