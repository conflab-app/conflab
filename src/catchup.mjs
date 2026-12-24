// The "while you were away" card: the replies of others that were not seen here yet. No I/O.
// Names, summaries and file names come from the shared data branch: they are passed on as plain strings
// for the page to show as text.

export function buildCatchUp(log, lastSeenSeq, meId, people) {
  const entries = (Array.isArray(log) ? log : []).filter((e) => e && typeof e === 'object');
  const seen = lastSeenSeq ?? 0;
  const replies = entries.filter((e) => e.kind === 'reply' && e.seq > seen && e.by !== meId);
  if (replies.length === 0) return null;

  const list = Array.isArray(people) ? people : [];
  const nameOf = (id) => {
    const name = list.find((p) => p && p.id === id)?.name;
    return typeof name === 'string' && name ? name : String(id);
  };
  const groups = new Map();
  for (const r of replies) {
    if (!groups.has(r.by)) groups.set(r.by, { id: r.by, name: nameOf(r.by), lines: [], files: new Set() });
    const g = groups.get(r.by);
    if (typeof r.summary === 'string' && r.summary.trim()) g.lines.push(r.summary);
    for (const f of Array.isArray(r.files) ? r.files : []) if (typeof f === 'string' && f) g.files.add(f);
  }
  const upTo = entries.reduce((m, e) => (Number.isFinite(e.seq) && e.seq > m ? e.seq : m), 0);
  return {
    count: replies.length,
    upTo,
    people: [...groups.values()].map((g) => ({ ...g, files: [...g.files].sort() })),
  };
}
