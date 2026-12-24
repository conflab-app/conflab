// Device names Windows will not use as a file name, whatever the extension.
export const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

export function slugify(text, fallback = 'x') {
  const slug = String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  const out = slug || fallback;
  return RESERVED.test(out) ? `${out}-x` : out;
}

// Shared by the desktop host, HTTP server and browser. A branch is determined
// by the first 40 slug characters, including when the title is longer.
export function sessionPreview(title, taken) {
  const id = slugify(title, 'session');
  if (!taken.has(id)) return { id, suggestion: null };
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = id.slice(0, 40 - suffix.length).replace(/-+$/, '') + suffix;
    if (!taken.has(candidate)) return { id, suggestion: candidate };
  }
}

export const PAGE_SIZE = 60;

export function cursor(session) {
  if (!session) return null;
  return { id: session.id, version: session.historyVersion, seq: session.items?.at(-1)?.seq };
}

function sameHistory(a, b) {
  return a && b && a.id === b.id && a.historyVersion === b.historyVersion;
}

// A new connection, switched session, rewritten log, or gap always gets
// a self-contained page. Otherwise only send entries after the known cursor.
export function changeFor(view, previous) {
  const s = view.session;
  if (!s || s.id !== previous?.id || s.historyVersion !== previous.version || !previous.seq) return view;
  const index = s.items.findIndex((item) => item.seq === previous.seq);
  if (index < 0) return view;
  return { ...view, session: { ...s, afterSeq: previous.seq, items: s.items.slice(index + 1) } };
}

// POST responses can overtake events. Reuse an overlapping prefix (including
// pages the reader requested) and never join across a gap or rewrite.
export function mergeSession(current, next, keepEarlier) {
  const delta = next?.afterSeq != null;
  if (!sameHistory(current, next)) return delta ? null : next;
  const base = delta ? next.afterSeq : next.items[0]?.seq;
  const index = current.items.findLastIndex((item) => item.seq === base);
  if (index < 0) return delta ? null : next;
  const { afterSeq, ...merged } = next;
  let items = current.items.slice(0, index + Number(delta)).concat(next.items);
  const trim = !keepEarlier && items.length > PAGE_SIZE;
  if (trim) items = items.slice(-PAGE_SIZE);
  return { ...merged, items, hasOlder: trim || current.hasOlder };
}
