// What the files of report.mjs say, in words: every failed test with its error, every skipped one with its
// reason. A file that is not there is a run that never began.
import fs from 'node:fs';
import path from 'node:path';

const group = (list, by) => list.reduce((m, t) => m.set(by(t), [...m.get(by(t)) ?? [], t]), new Map());

// -> { text, ok, counts }: ok only when all of it ran and nothing failed. counts: one line, how many.
export function summary(title, file) {
  const out = [];
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { /* said below */ }
  const all = lines.flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });   // the last line can be cut
  const tests = all.filter((t) => t.name !== undefined);
  const failed = tests.filter((t) => t.failed !== undefined);
  const skipped = tests.filter((t) => t.skipped !== undefined);
  const ended = all.some((t) => t.end);
  const done = new Set(tests.map((t) => t.file));
  const open = [...new Set(all.map((t) => t.started).filter((f) => f && !done.has(f)))];
  // What began and is not over; a test inside others comes after them.
  const going = new Map();
  for (const t of all) {
    if (t.began) going.set(t.began, t.nesting);
    if (t.over) going.delete(t.over);
  }
  const counts = `${tests.length - failed.length - skipped.length} passed, ${failed.length} FAILED, ${skipped.length} SKIPPED (not run)`;
  out.push(`## ${title}: ${counts}`);
  if (!all.length) out.push('NEVER BEGAN');
  else if (!ended) {
    out.push(`CUT SHORT. Not finished: ${open.join(', ') || path.basename(file, '.jsonl')}. Going on then:${going.size ? '' : ' nothing that is known'}`,
      ...[...going].map(([at, nesting]) => `${'  '.repeat(nesting + 1)}- ${at.slice(at.indexOf(' ') + 1)}`));
  }
  for (const [reason, list] of group(skipped, (t) => t.skipped)) {
    out.push('', `skipped, ${reason}: ${list.length}`, ...list.map((t) => `  - ${t.file}: ${t.name}`));
  }
  const slow = [...group(tests, (t) => t.file)].map(([f, list]) => [f, list.reduce((n, t) => n + t.ms, 0)]).sort((a, b) => b[1] - a[1]).slice(0, 5);
  out.push('', `slowest files: ${slow.map(([f, ms]) => `${f} ${Math.round(ms / 1000)} s`).join(', ') || 'none'}`);
  failed.forEach((t, i) => out.push('', `FAILED ${i + 1} of ${failed.length}: ${t.file}: ${t.name}`, ...t.failed.split('\n').map((l) => `    ${l}`)));
  for (const t of all) if (t.says) out.push('', `SAID by ${t.from}:`, ...t.says.split('\n').map((l) => `    ${l}`));
  return { text: out.join('\n'), ok: ended && failed.length === 0, counts };
}
