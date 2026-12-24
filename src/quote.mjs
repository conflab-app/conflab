// Other people's words in the text for an AI. No I/O.
// They come from the shared data branch and may be hostile. They are data: free text is quoted line
// by line ("> "), and what belongs on one line is flattened to one, so nothing in them can start a
// line of its own. Every line that starts without "> " is one Conflab wrote. What nobody can see on the
// page (ids.withoutHidden) is not told either.
import { withoutHidden } from './ids.mjs';

const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const CONTROL = /[\u0000-\u0008\u000e-\u001f\u007f-\u0084\u0086-\u009f]/g;

export const str = (v) => (typeof v === 'string' ? v : '');
export const oneLine = (v) => withoutHidden(str(v)).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
export const quote = (text) => withoutHidden(str(text)).split(LINE_BREAK).map((l) => (l ? `> ${l.replace(CONTROL, ' ')}` : '>')).join('\n');
export const cut = (s, n) => Array.from(s).slice(0, n).join('');
// At most n characters: cut at a word where there is one near, and it ends in "…".
export function shorten(s, n) {
  if (Array.from(s).length <= n) return s;
  const head = cut(s, n - 1);
  const word = cut(s, n).lastIndexOf(' ');
  return `${(word > head.length / 2 ? head.slice(0, word) : head).trim()}…`;
}
