// The text of answers, notes and decisions: the marks AIs write (Markdown) as blocks and spans, which app.js
// draws as elements it builds itself. No DOM and no HTML here: a tag in the text is text.
// AIs and other people write this text, so it is taken as hostile: every loop goes forward only, nothing is
// nested deeper than the limits below, and a link is http or https or no link at all.
const DEEP = 6;          // quotes and lists within each other
const OPEN = 8;          // marks open at once within a line
const LINK_WORDS = 500;
const LINK_MAX = 2000;
const COLUMNS = 50;

const FENCE = /^ *(`{3,}|~{3,})([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6}) +(\S.*)$/;
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const QUOTE = /^ {0,3}> ?/;
const POINT = /^( *)([-*+]|\d{1,9}[.)])( +)(\S.*)$/;
// The start of a mark at the end of text that is still being written: not shown until it is known what it is.
const HALF = /^ *(?:[-*+_>#|`~]+|\d{1,9}[.)]?) *$/;
const ALNUM = /[\p{L}\p{N}]/u;
const TYPE = { 1: 'em', 2: 'strong' };

const str = (v) => (typeof v === 'string' ? v : '');
const blank = (line) => line.trim() === '';
const indentOf = (line) => line.length - line.trimStart().length;

// ---- links ----------------------------------------------------------------------------------
// The address as the browser goes to it (a look-alike letter shows as "xn--"), or null: not http or https,
// or with a name and password in front, which can look like the address itself.
export function linkOf(address) {
  const s = str(address);
  if (s.length > LINK_MAX || !/^https?:\/\/[^/\\]/i.test(s) || /[\s\u0000-\u001f\u007f]/.test(s)) return null;
  let url;
  try { url = new URL(s); } catch { return null; }
  return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
}
const hostOf = (address) => { try { return new URL(address).host.replace(/^www\./, ''); } catch { return null; } };
const link = (href, spans) => {
  // Words that name an address other than the link's own: the real one is said too.
  const host = hostOf(href);
  const other = words(spans).split(/\s+/).some((w) => /^(?:https?:\/\/)?[^\s/]+\.[^\s/.]{2,}(?:\/.*)?$/i.test(w) && hostOf(/^https?:/i.test(w) ? w : `https://${w}`) !== host);
  return { type: 'link', href, spans: other ? [...spans, ` (${host})`] : spans };
};

// ---- within a line --------------------------------------------------------------------------
// -> spans: text, or { type: 'strong' | 'em' | 'del' | 'link', spans } (a link with `href`), or { type: 'code', text }.
// links: false where the text is on a button. live: more may follow, so what is open is drawn as if it were closed.
export function parseLine(source, { links = true, live = false } = {}) {
  let text = str(source);
  if (live) {
    let end = text.length;
    while (end > 0 && '*_~`'.includes(text[end - 1])) end--;
    text = text.slice(0, end);
  }
  const frames = [{ spans: [] }];
  const top = () => frames[frames.length - 1];
  const add = (span) => {
    const to = top().spans;
    if (typeof span === 'string' && typeof to[to.length - 1] === 'string') to[to.length - 1] += span;
    else if (span !== '') to.push(span);
  };
  // What was opened above `n` was never closed: its mark is text after all.
  const drop = (n) => {
    while (frames.length > n) {
      const f = frames.pop();
      add(f.ch.repeat(f.n));
      f.spans.forEach(add);
    }
  };
  const close = () => { const f = frames.pop(); add({ type: f.ch === '~' ? 'del' : TYPE[f.n], spans: f.spans }); };

  let ticks = null;   // length of a run of ` -> where such runs start, the next one last
  const codeEnd = (from, n) => {
    if (!ticks) {
      ticks = new Map();
      for (let i = 0; i < text.length; i++) {
        if (text[i] !== '`') continue;
        const at = i;
        while (text[i] === '`') i++;
        if (!ticks.has(i - at)) ticks.set(i - at, []);
        ticks.get(i - at).push(at);
      }
      for (const list of ticks.values()) list.reverse();
    }
    const list = ticks.get(n) ?? [];
    while (list.length && list[list.length - 1] < from) list.pop();
    return list.length ? list[list.length - 1] : -1;
  };

  // Where each "[" and "(" is closed, found once for all of them: a text can be nothing but such openings.
  let closed = null;
  const closeOf = (at) => {
    if (!closed) {
      closed = new Map();
      const pair = (open, shut, escapes) => {
        const opened = [];
        for (let i = 0; i < text.length; i++) {
          if (escapes && text[i] === '\\') i++;
          else if (text[i] === open) opened.push(i);
          else if (text[i] === shut && opened.length) closed.set(opened.pop(), i);
        }
      };
      pair('[', ']', true);
      pair('(', ')', false);
    }
    return closed.get(at) ?? Infinity;
  };
  // "[words](address)" from the "[" at `at`: { words, address, end }, or null. Unfinished at the end of live text: address null.
  const linkAt = (at) => {
    const shut = closeOf(at);
    if (shut - at >= LINK_WORDS || text[shut + 1] !== '(') return null;
    const inner = text.slice(at + 1, shut);
    const from = shut + 2;
    const end = closeOf(shut + 1);
    if (end === Infinity && live && text.length - from <= LINK_MAX) return { words: inner, address: null, end: text.length };
    if (end - from > LINK_MAX) return null;
    // A title after the address is left out.
    return { words: inner, address: text.slice(from, end).replace(/^<|>$/g, '').split(/ +["'(]/, 1)[0], end: end + 1 };
  };

  const bare = /https?:\/\/[^\s<>"`]+/iy;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length && '*_`[]#|~>'.includes(text[i + 1])) { add(text[i + 1]); i += 2; continue; }
    if (c === '`') {
      let n = 1;
      while (text[i + n] === '`') n++;
      const end = codeEnd(i + n, n);
      const code = (s) => ({ type: 'code', text: s.startsWith(' ') && s.endsWith(' ') && !blank(s) ? s.slice(1, -1) : s });
      if (end >= 0) { add(code(text.slice(i + n, end))); i = end + n; } else if (live && i + n < text.length) { add(code(text.slice(i + n))); i = text.length; } else { add('`'.repeat(n)); i += n; }
      continue;
    }
    if (c === '[' || (c === '!' && text[i + 1] === '[')) {
      const found = linkAt(c === '!' ? i + 1 : i);
      const href = found && linkOf(found.address);
      if (found && (href || found.address === null)) {
        const spans = parseLine(found.words, { links: false });
        const named = spans.length ? spans : [found.address ?? ''];
        if (href && links) add(link(href, named));
        else named.forEach(add);
        i = found.end;
        continue;
      }
    }
    if (c === '<' && links && /^h$/i.test(text[i + 1] ?? '')) {
      const end = text.slice(i, i + LINK_MAX + 2).search(/[\s>]/);
      const address = end > 0 && text[i + end] === '>' ? text.slice(i + 1, i + end) : null;
      const href = linkOf(address);
      if (href) { add(link(href, [address])); i += end + 1; continue; }
    }
    if ((c === 'h' || c === 'H') && links && !ALNUM.test(text[i - 1] ?? '')) {
      bare.lastIndex = i;
      const m = bare.exec(text)?.[0];
      if (m) {
        let end = m.length;
        let extra = 0;   // ")" without a "(" of its own
        for (const ch of m) extra += ch === ')' ? 1 : ch === '(' ? -1 : 0;
        while (end > 0 && ('.,;:!?\'*_~]'.includes(m[end - 1]) || (m[end - 1] === ')' && extra-- > 0))) end--;
        const address = m.slice(0, end);
        const href = linkOf(address);
        add(href ? link(href, [address]) : address);
        i += Math.max(end, 1);
        continue;
      }
    }
    if (c === '*' || c === '_' || c === '~') {
      let n = 1;
      while (text[i + n] === c) n++;
      const prev = text[i - 1] ?? ' ';
      const next = text[i + n] ?? ' ';
      i += n;
      let left = n;
      if (c === '~' ? n === 2 : n <= 3) {
        const whole = c === '_' || n === 1;   // not in the middle of a word
        const closes = !/[\s/]/.test(prev) && !(whole && ALNUM.test(next));
        const opens = !/\s/.test(next) && !/[A-Za-z0-9/\\]/.test(prev) && !(c === '_' && ALNUM.test(prev));
        while (left > 0 && closes) {
          const t = frames.length - 1;
          // "***a** b*": the one that ends first was opened last.
          if (left === 2 && t > 1 && frames[t].ch === c && frames[t].n === 1 && frames[t - 1].ch === c && frames[t - 1].n === 2 && !frames[t - 1].spans.length) {
            [frames[t].n, frames[t - 1].n] = [2, 1];
          }
          const at = frames.findLastIndex((f) => f.ch === c && f.n <= left);
          if (at < 1 || (at === t && !frames[at].spans.length)) break;
          left -= frames[at].n;
          drop(at + 1);
          close();
        }
        if (left > 0 && opens && frames.length + 1 < OPEN) {
          for (const size of left === 3 ? [2, 1] : [left]) frames.push({ ch: c, n: size, spans: [] });
          left = 0;
        }
      }
      add(c.repeat(left));
      continue;
    }
    // Everything up to the next character that can mean something.
    let end = i + 1;
    while (end < text.length && !'\\`[!<hH*_~'.includes(text[end])) end++;
    add(text.slice(i, end));
    i = end;
  }
  while (live && frames.length > 1 && top().spans.length && !/^\//.test(str(top().spans[0]))) close();
  drop(1);
  return frames[0].spans;
}

// ---- blocks ---------------------------------------------------------------------------------
// The cells of a row of a table; "\|" is no border.
function cells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out = [''];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { out[out.length - 1] += '\\|'; i++; } else if (s[i] === '|') out.push('');
    else out[out.length - 1] += s[i];
  }
  return out.map((c) => c.trim());
}
// The head of a table and how its columns stand, when lines `i` and the next one are that. Or null.
function tableAt(lines, i) {
  if (!lines[i].includes('|') || !/^[\s|:-]+$/.test(lines[i + 1] ?? '') || !lines[i + 1].includes('|')) return null;
  const head = cells(lines[i]);
  const under = cells(lines[i + 1]);
  if (head.length !== under.length || head.length > COLUMNS || !under.every((c) => /^:?-+:?$/.test(c))) return null;
  return { head, align: under.map((c) => (/^:.*:$/.test(c) ? 'center' : c.endsWith(':') ? 'right' : null)) };
}

function headingText(line) {
  const s = line.trimEnd();
  let end = s.length;
  while (s[end - 1] === '#') end--;
  return end < s.length && s[end - 1] === ' ' ? s.slice(0, end).trimEnd() : s;
}

function blocksOf(lines, live, depth) {
  const out = [];
  const last = lines.length - 1;
  const span = (text, isLast) => parseLine(text, { live: live && isLast });
  // Live text whose last line may yet become something else.
  const unsure = (i) => live && ((i === last && (HALF.test(lines[i]) || FENCE.test(lines[i]) || /^ *\|/.test(lines[i])))
    || (i === last - 1 && /^ *\|/.test(lines[i]) && /^[\s|:-]*$/.test(lines[last])));
  const startsBlock = (i) => {
    const line = lines[i];
    const point = POINT.exec(line);
    return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || (point && (/^[-*+]/.test(point[2]) || parseInt(point[2], 10) === 1))
      || tableAt(lines, i) !== null || unsure(i);
  };
  let i = 0;
  while (i <= last) {
    const line = lines[i];
    if (blank(line)) { i++; continue; }
    if (depth >= DEEP) { out.push({ type: 'p', spans: span(lines.slice(i).join('\n').trimEnd(), true) }); break; }
    const table = tableAt(lines, i);
    if (!table && unsure(i)) break;

    const fence = FENCE.exec(line);
    if (fence) {
      const indent = indentOf(line);
      const body = [];
      const ends = (l) => { const t = l.trim(); return t.length >= fence[1].length && t === fence[1][0].repeat(t.length); };
      for (i++; i <= last && !ends(lines[i]); i++) body.push(lines[i].slice(Math.min(indent, indentOf(lines[i]))));
      if (i > last) {
        if (live && /^\s*[`~]+$/.test(body.at(-1) ?? '')) body.pop();
        if (body.at(-1) === '') body.pop();
      }
      i++;
      out.push({ type: 'code', text: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({ type: 'heading', level: heading[1].length, spans: span(headingText(heading[2]), i === last) });
      i++;
      continue;
    }
    if (RULE.test(line)) { out.push({ type: 'rule' }); i++; continue; }
    if (QUOTE.test(line)) {
      const inner = [];
      for (; i <= last && QUOTE.test(lines[i]); i++) inner.push(lines[i].replace(QUOTE, ''));
      out.push({ type: 'quote', blocks: blocksOf(inner, live && i > last, depth + 1) });
      continue;
    }
    const point = POINT.exec(line);
    if (point) {
      const base = point[1].length;
      const ordered = /\d/.test(point[2]);
      const items = [];
      while (i <= last) {
        const m = POINT.exec(lines[i]);
        if (!m || Math.abs(m[1].length - base) > 1 || /\d/.test(m[2]) !== ordered || RULE.test(lines[i])) break;
        const width = m[1].length + m[2].length + Math.min(m[3].length, 4);
        const inner = [m[4]];
        for (i++; i <= last; i++) {
          let next = i;
          while (next <= last && blank(lines[next])) next++;
          if (next > last || indentOf(lines[next]) < base + 2) { if (next <= last && next > i && POINT.test(lines[next])) i = next; break; }
          for (; i < next; i++) inner.push('');
          inner.push(lines[i].slice(Math.min(width, indentOf(lines[i]))));
        }
        items.push(blocksOf(inner, live && i > last, depth + 1));
      }
      out.push({ type: 'list', ordered, start: ordered ? parseInt(point[2], 10) : 1, items });
      continue;
    }
    if (table) {
      const rows = [];
      for (i += 2; i <= last && lines[i].includes('|'); i++) {
        if (live && i === last && HALF.test(lines[i])) { i++; break; }
        rows.push(cells(lines[i]).slice(0, table.head.length).map((c) => span(c, i === last)));
      }
      out.push({ type: 'table', head: table.head.map((c) => parseLine(c)), align: table.align, rows });
      continue;
    }
    const from = i;
    for (i++; i <= last && !blank(lines[i]) && !startsBlock(i); i++);
    let after = i;
    while (after <= last && blank(lines[after])) after++;
    out.push({ type: 'p', spans: span(lines.slice(from, i).join('\n'), after > last || unsure(after)) });
  }
  return out;
}

// -> blocks: { type: 'p', spans }, { type: 'heading', level, spans }, { type: 'code', text }, { type: 'rule' },
// { type: 'quote', blocks }, { type: 'list', ordered, start, items: [blocks] }, { type: 'table', head: [spans], align, rows: [[spans]] }.
export function parseText(text, { live = false } = {}) {
  const lines = str(text).replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/^[ \t]+/, (s) => s.replaceAll('\t', '    ')));
  return blocksOf(lines, live, 0);
}

// What to copy of a block of code: commands without the "$ " some write before each, which no terminal takes.
export function commandText(text) {
  const lines = str(text).split('\n');
  return lines.every((l) => !l.trim() || /^\s*\$ /.test(l)) ? lines.map((l) => l.replace(/^\s*\$ /, '')).join('\n') : str(text);
}

// ---- the words alone ------------------------------------------------------------------------
const words = (spans) => spans.map((s) => (typeof s === 'string' ? s : s.text ?? words(s.spans))).join('');
const wordsOf = (b) => b.text ?? (b.spans ? words(b.spans) : (b.blocks ?? b.items ?? [b.head, ...(b.rows ?? [])].filter(Boolean))
  .map((x) => (Array.isArray(x) ? x.map((y) => (Array.isArray(y) ? words(y) : wordsOf(y))).join(' ') : wordsOf(x))).join('\n'));
// For a label or a line that is read out: nobody wants to hear "asterisk asterisk". plainLine: for a text that is
// drawn as one line (parseLine).
export const plainLine = (text) => words(parseLine(text));
export const plainText = (text) => parseText(text).map(wordsOf).filter(Boolean).join('\n');
