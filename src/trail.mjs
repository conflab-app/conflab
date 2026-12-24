// The trail of one turn: Claude's notes and the steps it took, in order, with what its
// commands printed. Pure: no git, no files. Text that leaves this computer is cleaned here.

export const OUT_LINES = 40;
export const OUT_CHARS = 4000;
export const RAW_CHARS = 200000;   // how much of one command's raw output is looked at
export const NOTE_CHARS = 8000;
export const TRAIL_ITEMS = 400;
export const SAVED_CHARS = 150000;
export const LIVE_CHARS = 60000;
const LABEL_CHARS = 200;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// Everything below space except tab and newline, and the C1 block.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Names that are also ordinary words would shred the output if replaced.
const GENERIC = new Set(['root', 'admin', 'administrator', 'user', 'users', 'dev', 'test', 'tests',
  'runner', 'ubuntu', 'guest', 'home', 'owner', 'staff', 'local', 'localhost']);
const wordRe = (word) => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(word)}(?![\\p{L}\\p{N}_])`, 'giu');

// shared: the words of this person's own name, which everyone in the session already sees. Such
// a word is not personal, also when it is this computer's user name or short name. Any case.
function personalWords(user, host, shared = []) {
  const out = [];
  const known = new Set(shared.map((w) => String(w).toLowerCase()));
  const add = (word, to) => {
    const w = String(word ?? '').trim();
    if (w.length >= 3 && !GENERIC.has(w.toLowerCase()) && !known.has(w.toLowerCase())) out.push([w, to]);
  };
  const h = String(host ?? '');
  add(h, '<computer>');                 // the full name first: it contains the short one
  add(h.split('.')[0], '<computer>');
  add(user, '<user>');
  return out;
}

// The words of people's names, in small letters: each word as written between spaces (its
// punctuation at either end taken off), and its parts between punctuation (Jean-Luc: jean-luc,
// jean, luc).
export function nameWords(names) {
  const out = new Set();
  for (const name of Array.isArray(names) ? names : []) {
    if (typeof name !== 'string') continue;
    for (const token of name.toLowerCase().split(/\s+/)) {
      const word = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (word) out.add(word);
      for (const part of word.split(/[^\p{L}\p{N}]+/u)) if (part) out.add(part);
    }
  }
  return [...out];
}

// A value that is exactly one of these words, as written, is code (a type, or an empty value),
// not a secret: `password: string`. Punctuation that can follow it in code may come after,
// and a colon only right after a closing bracket: `def f(token: str = None):`.
const WORDS = '(?:string|number|boolean|bool|str|int|float|bytes|object|any|unknown|void|never|null|undefined|None|nil|true|false|String|Number|Boolean|Buffer)[)?|]*(?:(?<=\\)):)?';
const NOT_SECRET = new RegExp(`^${WORDS}$`);
// Such a word is only the whole value when the text goes on with nothing, whitespace, or a
// comma or semicolon and then whitespace or nothing: `true,abc123` is one value.
const ENDS_VALUE = /$|\s|[,;](?:\s|$)/y;
const endsValue = (text, at) => {
  ENDS_VALUE.lastIndex = at;
  return ENDS_VALUE.test(text);
};
// The backticks that end a blanked value close a code span around it: they are kept, unless
// the value starts with one (it is in backticks itself). Any other character may be part of
// the secret.
const blank = (value) => `<secret>${value.startsWith('`') ? '' : /`*$/.exec(value)[0]}`;
// The value of a secret-like name: quoted, or a run up to whitespace, a quote, `,` or `;`.
// A run is matched whole (it cannot stop early and leave the rest for later).
const VALUE = `"[^"\\n]*"|'[^'\\n]*'|[^\\s"',;]+(?![^\\s"',;])`;
// The part of a name that makes it secret-like.
const SECRET_NAME = '(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)';
// name, then either a listed word (word), optionally followed by `= value` (eq, then), or any
// other value (other). The `= value` is not taken when it is itself a secret-like name being
// set (`= mytoken= xyz`, `= token="xyz"`, `=\ntoken: xyz`), or when another name is set right
// after it (`= mytoken = xyz`, `= "a"token=xyz`): that name is then found by the next match.
// Its spaces are bounded so one long line is not rescanned from every position.
const KEY_VALUE = new RegExp(
  `((?:^|[^A-Za-z0-9])[A-Za-z0-9_.-]{0,64}${SECRET_NAME}[A-Za-z0-9_.-]{0,64}["']?\\s*[=:]\\s*)`
  + `(?:(${WORDS})(?![^\\s"',;])(?:(\\s{0,64}=\\s{0,64})(${VALUE})`
  + `(?<!${SECRET_NAME}[A-Za-z0-9_.-]{0,64}[=:])(?!["']?\\s*[=:]|[A-Za-z0-9_.-]))?|(${VALUE}))`,
  'gi',
);
function keyValue(match, name, word, eq, then, other, offset, text) {
  if (word === undefined) return name + blank(other);
  const wordEnd = offset + name.length + word.length;
  const first = NOT_SECRET.test(word) && endsValue(text, wordEnd) ? word : blank(word);
  if (eq === undefined) return name + first;
  const keep = NOT_SECRET.test(then) && endsValue(text, offset + match.length);
  return name + first + eq + (keep ? then : blank(then));
}

// Each is [pattern, replacement]. Common shapes only: this cannot catch everything.
// A run that may come before the part that decides a match is bounded ({0,30}, {0,256},
// {0,64}): one long line of name characters would otherwise be rescanned from every position.
const SECRETS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '<private key>'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|A[KS]IA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35}|sk-[A-Za-z0-9_-]{20,})/g, '<secret>'],
  [/\b(authorization\s*:\s*)(?:(?:bearer|basic|token)\s+)?([^\s"']+)/gi, (_, name, value) => name + blank(value)],
  [/\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1<secret>'],
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@]{0,256}:)[^\s/@]+@/gi, '$1<secret>@'],   // the user may be empty
  [KEY_VALUE, keyValue],
];

// paths: the caller's cleaner for the project and home folders (and email addresses).
// shared: nameWords() of this person's own name, never replaced as a user or computer name.
export function cleanOutput(str, { paths = (s) => s, user = '', host = '', shared = [] } = {}) {
  let out = String(str ?? '').replace(/\r\n?/g, '\n').replace(ANSI, '').replace(CONTROL, '');
  out = paths(out);
  for (const [word, to] of personalWords(user, host, shared)) out = out.replace(wordRe(word), to);
  for (const [re, to] of SECRETS) out = out.replace(re, to);
  return out;
}

export function tailOutput(str) {
  let lines = String(str ?? '').replace(/\n+$/, '').split('\n');
  let cut = lines.length > OUT_LINES;
  if (cut) lines = lines.slice(-OUT_LINES);
  let out = lines.join('\n');
  if (out.length > OUT_CHARS) {
    out = out.slice(-OUT_CHARS);
    cut = true;
  }
  return { out, cut };
}

// What a tool result holds as text: a string, or the text blocks of a list.
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

// Cleaned before it is shortened: a secret must not lose its first line to the cut. Output
// longer than RAW_CHARS is looked at from part-way through a line, whose start the patterns
// cannot see, and cleaning can shrink the rest until that piece reaches the shared tail. So
// the cut line is not shared: dropped to its end after cleaning (a key block that starts on
// it is still blanked whole), or, when the window is all one line, its first OUT_CHARS. A
// line break at the very end does not make a second line.
function cleanWindow(raw, cleanOut) {
  if (raw.length <= RAW_CHARS) return cleanOut(raw);
  const text = cleanOut(raw.slice(-RAW_CHARS)).replace(/\n+$/, '');
  const end = text.indexOf('\n');
  return end >= 0 ? text.slice(end + 1) : text.slice(OUT_CHARS);
}

// cleanOut: makes a command's output safe to share. onChange(index, item): an item was added
// or changed; index is its place in items(). onDrop(items): the oldest were dropped, so every
// index moved: items() as it is now.
// The newest are kept: at twice TRAIL_ITEMS the oldest TRAIL_ITEMS are dropped at once, so
// what is held stays bounded, the newest TRAIL_ITEMS (all that is saved or published) are
// always there, and the indexes move once in TRAIL_ITEMS items. items() then starts with one
// gap item that counts every item dropped.
export function createTrail({ cleanOut = (s) => s, onChange, onDrop } = {}) {
  const list = [];
  const ids = [];           // the tool_use_id of each item in list, or undefined
  // tool_use_id -> { at, output }, for the items in list only. at counts every item since the
  // start, so its place in list is at - dropped.
  const byId = new Map();
  let dropped = 0;
  const call = (fn, ...args) => { try { fn?.(...args); } catch { /* the listener's problem */ } };
  const items = () => [...(dropped ? [{ k: 'gap', n: dropped }] : []), ...list.map((i) => ({ ...i }))];
  // n: a place in list. Its index in items() is one more once there is a gap first.
  const tell = (n) => call(onChange, n + (dropped ? 1 : 0), { ...list[n] });
  const add = (item, id, output) => {
    let moved = false;
    if (list.length >= TRAIL_ITEMS * 2) {
      list.splice(0, TRAIL_ITEMS);
      for (const gone of ids.splice(0, TRAIL_ITEMS)) {
        if (gone != null && byId.get(gone)?.at < dropped + TRAIL_ITEMS) byId.delete(gone);
      }
      dropped += TRAIL_ITEMS;
      moved = true;
    }
    if (id != null) byId.set(id, { at: dropped + list.length, output });
    list.push(item);
    ids.push(id);
    if (moved) call(onDrop, items());
    else tell(list.length - 1);
  };
  return {
    note(text) {
      const t = String(text ?? '').trim();
      if (!t) return;
      // A note cut at NOTE_CHARS says so, as a step whose output was cut does.
      add(t.length > NOTE_CHARS ? { k: 'note', text: t.slice(0, NOTE_CHARS), cut: true } : { k: 'note', text: t });
    },
    step(id, label, { output = false } = {}) {
      if (typeof label !== 'string' || !label) return;
      add({ k: 'step', label }, id, output);
    },
    result(id, content, isError) {
      const at = id != null ? byId.get(id) : undefined;
      if (!at) return;
      const n = at.at - dropped;
      const item = list[n];
      let changed = false;
      if (at.output && item.out === undefined) {
        const raw = textOf(content);
        if (raw.trim()) {
          const { out, cut } = tailOutput(cleanWindow(raw, cleanOut));
          if (out) item.out = out;
          // Also when nothing is left to share: the step still says its output was cut.
          if ((out && cut) || raw.length > RAW_CHARS) item.cut = true;
          changed = Boolean(out) || item.cut === true;
        }
      }
      if (isError === true && !item.failed) {
        item.failed = true;
        changed = true;
      }
      // Any result ends the step, also one that printed nothing: the page stops saying it runs.
      if (item.ended !== true) {
        item.ended = true;
        changed = true;
      }
      if (changed) tell(n);
    },
    denied(id) {
      const at = id != null ? byId.get(id) : undefined;
      if (!at) return;
      const n = at.at - dropped;
      if (list[n].denied) return;
      list[n].denied = true;
      tell(n);
    },
    items,
  };
}

// The final answer is saved as the reply's text, so it is not kept twice. A note cut at
// NOTE_CHARS is the final answer when the answer starts with it. strip: takes out a line that the answer
// lost and the note may still have; one that quotes such a line must not lose that too.
export function dropFinalNote(items, finalText, strip = (s) => s) {
  const last = items[items.length - 1];
  if (last?.k !== 'note') return items;
  const text = String(finalText ?? '').trim();
  const same = [last.text, strip(last.text)].map((t) => t.trim())
    .some((note) => (last.text.length >= NOTE_CHARS ? note !== '' && text.startsWith(note) : note === text));
  return same ? items.slice(0, -1) : items;
}

// A copy that fits: the newest maxItems, then without the oldest outputs, then without the
// oldest steps, then without the oldest notes. One gap item at the front says how many went.
// A gap that ends the list stays at the end: an earlier Conflab stopped recording a very long
// turn and counted the rest there.
export function fitTrail(items, maxChars, maxItems = TRAIL_ITEMS) {
  const all = Array.isArray(items) ? items : [];
  const end = all.length && all[all.length - 1]?.k === 'gap' ? { k: 'gap', n: all[all.length - 1].n || 0 } : null;
  const body = end ? all.slice(0, -1) : all;
  let list = body.filter((i) => i?.k !== 'gap').map((i) => ({ ...i }));
  let dropped = body.filter((i) => i?.k === 'gap').reduce((n, g) => n + (g.n || 0), 0);
  if (list.length > maxItems) {
    dropped += list.length - maxItems;
    list = list.slice(-maxItems);
  }
  const gap = () => ({ k: 'gap', n: dropped });
  const after = end?.n ? [end] : [];
  // The JSON length of the whole list, kept as a running total: each item is measured once,
  // and again only when its output is taken off. Brackets, commas, items, and the gap items.
  const lengths = list.map((i) => JSON.stringify(i).length);
  let kept = list.length;
  let itemChars = lengths.reduce((n, l) => n + l, 0) + (after.length ? JSON.stringify(end).length : 0);
  const size = () => {
    const count = kept + (dropped ? 1 : 0) + after.length;
    return 2 + Math.max(count - 1, 0) + itemChars + (dropped ? JSON.stringify(gap()).length : 0);
  };
  for (let i = 0; i < list.length && size() > maxChars; i++) {
    if (list[i].k === 'step' && list[i].out !== undefined) {
      delete list[i].out;
      list[i].cut = true;
      const length = JSON.stringify(list[i]).length;
      itemChars += length - lengths[i];
      lengths[i] = length;
    }
  }
  const gone = new Set();
  for (const kind of ['step', 'note']) {
    for (let i = 0; i < list.length && size() > maxChars; i++) {
      if (list[i].k !== kind) continue;
      gone.add(i);
      kept -= 1;
      itemChars -= lengths[i];
      dropped += 1;
    }
  }
  const rest = list.filter((_, i) => !gone.has(i));
  return [...(dropped ? [gap()] : []), ...rest, ...after];
}

// A trail written by someone else: only well-formed items, within the limits. Gaps are not
// items: a saved trail has up to TRAIL_ITEMS of them plus a gap at each end.
export function sanitizeTrail(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  let items = 0;
  let gaps = 0;
  for (const i of value) {
    if (i?.k === 'gap') {
      if (gaps < 2 && Number.isInteger(i.n) && i.n > 0) {
        out.push({ k: 'gap', n: i.n });
        gaps += 1;
      }
      continue;
    }
    if (items >= TRAIL_ITEMS) continue;
    if (i?.k === 'note' && typeof i.text === 'string') {
      const note = { k: 'note', text: i.text.slice(0, NOTE_CHARS) };
      if (i.cut === true) note.cut = true;
      out.push(note);
    }
    else if (i?.k === 'step' && typeof i.label === 'string') {
      const step = { k: 'step', label: i.label.slice(0, LABEL_CHARS) };
      if (typeof i.out === 'string') step.out = i.out.slice(-OUT_CHARS);
      for (const flag of ['cut', 'failed', 'denied', 'ended']) if (i[flag] === true) step[flag] = true;
      out.push(step);
    } else continue;
    items += 1;
  }
  return out;
}
