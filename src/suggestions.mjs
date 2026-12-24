// Suggestions: what someone without control would ask the AI next. They lie beside the conversation in
// the shared data, one file for each person (`suggestions/<person>.json`), and are no part of what any AI
// is told: the person in control puts one in their own prompt, or dismisses it. No I/O.
import { isIsoTime, isValidId, withoutHidden } from './ids.mjs';

// waiting: of one person at a time. bytes: of a person's file, which others can write.
export const SUGGEST = { text: 2000, waiting: 5, bytes: 64 * 1024 };
export const HOW = ['added', 'dismissed', 'withdrawn'];

// Text another person wrote and I may send to my AI: without what nobody can see, its lines kept.
// null when nothing is left, or it is too long.
export function cleanSuggestion(text) {
  if (typeof text !== 'string') return null;
  const clean = withoutHidden(text.replace(/\r\n?|[\u2028\u2029]/g, '\n')).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ').trim();
  return clean && clean.length <= SUGGEST.text ? clean : null;
}

// A suggestion can be a note on a spot of a preview. Its text says where, in words, so it is whole without
// this: an earlier Conflab drops it. file: of the project, or an address in the running project ("/about"); place: a CSS selector; x, y: 0 to 1 within that.
export function cleanSpot(spot) {
  const line = (v, max) => typeof v === 'string' && v.length <= max && v.trim() !== '' && withoutHidden(v) === v && !/[\u0000-\u001f\u007f-\u009f]/.test(v);
  const part = (n) => typeof n === 'number' && n >= 0 && n <= 1;
  if (!spot || !line(spot.file, 1000) || !line(spot.place, 1000) || !part(spot.x) || !part(spot.y)) return null;
  // line: what was drawn there, in parts of the place's own width and height.
  const near = (n) => typeof n === 'number' && Math.abs(n) <= 1000;
  const drawn = Array.isArray(spot.line) && spot.line.length > 1 && spot.line.length <= 60 && spot.line.every((p) => Array.isArray(p) && p.length === 2 && p.every(near));
  return { file: spot.file, place: spot.place, x: spot.x, y: spot.y, ...(drawn ? { line: spot.line.map(([x, y]) => [x, y]) } : {}) };
}
export function withSpot(value) {
  const spot = cleanSpot(value);
  return spot ? { spot } : {};
}

const LAST = 1e9;
const isNumber = (n) => Number.isSafeInteger(n) && n >= 1 && n <= LAST;

// The number of a person's next one. Only a file that somebody wrote by hand ever gets to the last.
export const nextNumber = ({ last, waiting }) => (last < LAST ? last + 1
  : Array.from({ length: waiting.length + 1 }, (_, i) => i + 1).find((n) => !waiting.some((w) => w.n === n)));

// A person's file as Conflab may use it. last: the last number given, so that none is used twice.
// ended: the one that was answered last: how, by whom, and the last entry of the log at that time.
export function cleanRecord(value) {
  const seen = new Set();
  const waiting = (Array.isArray(value?.waiting) ? value.waiting : []).flatMap((s) => {
    const text = cleanSuggestion(s?.text);
    if (!text || !isNumber(s.n) || seen.has(s.n) || !isIsoTime(s.at)) return [];
    seen.add(s.n);
    return [{ n: s.n, text, at: s.at, ...withSpot(s.spot) }];
  }).sort((a, b) => a.n - b.n).slice(-SUGGEST.waiting);
  const e = value?.ended;
  const text = cleanSuggestion(e?.text);
  const ended = text && HOW.includes(e.how) && isValidId(e.by) && Number.isSafeInteger(e.after) && e.after >= 0
    ? { text, how: e.how, by: e.by, after: e.after } : null;
  return { last: Math.max(isNumber(value?.last) ? value.last : 0, ...seen), waiting, ended };
}

// What the page shows: all that wait, oldest first, and how my own last one was answered, until the next
// prompt or change of control.
export function suggestionsView(s, meId) {
  const joined = new Set(s.people.map((p) => p.id));
  const files = (s.suggestions ?? []).filter((f) => joined.has(f.person));
  const ended = files.find((f) => f.person === meId)?.ended ?? null;
  const over = !ended || ended.how === 'withdrawn' || ended.by === meId
    || s.log.some((e) => e.seq > ended.after && ['prompt', 'pass', 'takeover'].includes(e.kind));
  return {
    waiting: files.flatMap((f) => f.waiting.map((w) => ({ person: f.person, ...w })))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.person.localeCompare(b.person) || a.n - b.n),
    ended: over ? null : { text: ended.text, how: ended.how, by: ended.by },
  };
}
