// "Ask a friend to check": one person asks another to try something, at one version of the code, and gets back
// "Looks good", "Needs fixing" or "I can't check" with a few words. Like suggestions, they lie beside the
// conversation in the shared data, one file for each person who asks (`checks/<person>.json`), and are no part of
// what any AI is told: the person in control may put a result in their own prompt. No I/O.
import { isIsoTime, isValidId, withoutHidden } from './ids.mjs';

// open: not answered, of one person who asks. kept: answered ones, the oldest go first. bytes: of a file.
export const CHECK = { text: 500, note: 1000, open: 3, kept: 20, bytes: 128 * 1024 };
export const RESULTS = ['good', 'fix', 'cannot'];
const LAST = 1e9;

const isNumber = (n) => Number.isSafeInteger(n) && n >= 1 && n <= LAST;
export const isVersion = (v) => typeof v === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(v);

// Words another person wrote: without what nobody can see, its lines kept. null: too long, or none.
export function cleanWords(text, max) {
  if (typeof text !== 'string') return null;
  const clean = withoutHidden(text.replace(/\r\n?|[\u2028\u2029]/g, '\n')).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ').trim();
  return clean && clean.length <= max ? clean : null;
}

function cleanResult(r) {
  if (!r || typeof r !== 'object') return null;
  if (!RESULTS.includes(r.how) || !isVersion(r.commit) || !isIsoTime(r.at)) return null;
  return { how: r.how, note: cleanWords(r.note, CHECK.note) ?? '', commit: r.commit, at: r.at };
}

// A person's file as Conflab may use it: { last, items }, oldest first. result: null while it waits. closed: nobody
// needs to see it above the message box any more.
export function cleanChecks(value) {
  const seen = new Set();
  const items = (Array.isArray(value?.items) ? value.items : []).flatMap((c) => {
    const text = cleanWords(c?.text, CHECK.text);
    if (!text || !isNumber(c.n) || seen.has(c.n) || !isValidId(c.to) || !isVersion(c.commit) || !isIsoTime(c.at)) return [];
    seen.add(c.n);
    const result = cleanResult(c.result);
    if (c.result && !result) return [];
    return [{ n: c.n, to: c.to, text, commit: c.commit, at: c.at, result, closed: result !== null && c.closed === true }];
  }).sort((a, b) => a.n - b.n);
  return { last: Math.max(isNumber(value?.last) ? value.last : 0, ...seen), items: trim(items) };
}

// No more than is kept: the newest of the open ones, and the answers nobody has put away yet, then the latest.
function trim(items) {
  const open = new Set(items.filter((c) => !c.result).slice(-CHECK.open));
  const done = new Set(items.filter((c) => c.result)
    .sort((a, b) => a.closed - b.closed || Date.parse(b.result.at) - Date.parse(a.result.at) || b.n - a.n).slice(0, CHECK.kept));
  return items.filter((c) => open.has(c) || done.has(c));
}

const fileOf = (s, person) => cleanChecks(s.checks?.find((f) => f.person === person));
const isIn = (s, id) => s.people.some((p) => p.id === id);
const refuse = (reason) => ({ ok: false, reason });
const write = (person, file) => ({ ok: true, writes: { [`checks/${person}.json`]: { last: file.last, items: trim(file.items) } }, append: [] });
const none = { ok: true, writes: {}, append: [] };

// Anyone in the session may ask, whoever has control and while an AI works. It is about the session's code now.
export function askCheck(s, me, { to, text } = {}, now) {
  if (!isIn(s, me) || !isValidId(to) || !isIn(s, to) || to === me) return refuse('unknown-person');
  const clean = cleanWords(text, CHECK.text);
  if (!clean) return refuse('bad-check');
  const commit = s.state.codeCommit;
  if (!isVersion(commit)) return refuse('no-version');
  const file = fileOf(s, me);
  const open = file.items.filter((c) => !c.result);
  // Pressed twice, as the answer to the first was lost.
  if (open.some((c) => c.to === to && c.text === clean && c.commit === commit)) return none;
  if (open.length >= CHECK.open) return refuse('many-checks');
  if (file.last >= LAST) return refuse('bad-check');
  const n = file.last + 1;
  return write(me, { last: n, items: [...file.items, { n, to, text: clean, commit, at: now.toISOString(), result: null, closed: false }] });
}

// The version somebody says they tried must be one of this session: the code now, the one asked about, or what an
// answer made in between.
export function knownVersion(s, item, commit) {
  return isVersion(commit) && (commit === s.state.codeCommit || commit === item.commit
    || s.log.some((e) => e.kind === 'reply' && typeof e.commit === 'string' && e.commit.length >= 7 && commit.startsWith(e.commit)));
}

export function answerCheck(s, me, { person, n, how, note, commit } = {}, now) {
  if (!isValidId(person) || !isIn(s, person) || !isIn(s, me)) return refuse('unknown-person');
  const file = fileOf(s, person);
  const item = file.items.find((c) => c.n === n);
  if (!item || item.to !== me) return refuse('no-check');
  if (item.result) return item.result.how === how && item.result.commit === commit ? none : refuse('check-answered');
  if (!RESULTS.includes(how)) return refuse('bad-check');
  const words = typeof note === 'string' && note.trim() ? cleanWords(note, CHECK.note) : '';
  if (words === null) return refuse('long-note');
  if (how === 'fix' && !words) return refuse('no-note');
  if (!knownVersion(s, item, commit)) return refuse('no-version');
  const result = { how, note: words, commit, at: now.toISOString() };
  return write(person, { ...file, items: file.items.map((c) => (c === item ? { ...c, result } : c)) });
}

// Whoever asked takes an open one back, or puts a result away: it stays on the list of checks.
// answered: whether they saw an answer. One that came in meanwhile is not put away unread.
export function closeCheck(s, me, { person, n, answered } = {}) {
  if (!isIn(s, me)) return refuse('unknown-person');
  const file = fileOf(s, me);
  const item = person === me ? file.items.find((c) => c.n === n) : null;
  if (!item) return refuse('no-check');
  if (item.closed) return none;
  if (item.result && answered !== true) return refuse('check-answered');
  return write(me, { ...file, items: item.result ? file.items.map((c) => (c === item ? { ...c, closed: true } : c)) : file.items.filter((c) => c !== item) });
}

// For the page: all of them, oldest first. current: whether its version is still the session's code. asked: the
// version asked about, when another one was checked.
export function checksView(s) {
  const joined = new Set(s.people.map((p) => p.id));
  return (s.checks ?? []).filter((f) => joined.has(f.person))
    .flatMap((f) => cleanChecks(f).items.map((c) => {
      const commit = c.result?.commit ?? c.commit;
      return { person: f.person, n: c.n, to: c.to, text: c.text, at: c.result?.at ?? c.at, commit: commit.slice(0, 7),
        asked: commit === c.commit ? null : c.commit.slice(0, 7), current: commit === s.state.codeCommit,
        how: c.result?.how ?? null, note: c.result?.note ?? '', closed: c.closed };
    }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.person.localeCompare(b.person) || a.n - b.n);
}
