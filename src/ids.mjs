import { createHash } from 'node:crypto';
import { RESERVED, slugify } from '../public/session.js';
export { slugify } from '../public/session.js';

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function isValidId(s) {
  return typeof s === 'string' && ID.test(s) && !RESERVED.test(s);
}

// A person's id, from their name. One without a letter from a to z (李明) gets a number made from it, as two such
// names would otherwise be one person.
export function personId(name) {
  return slugify(name, '') || `person-${createHash('sha256').update(String(name).normalize('NFKC')).digest('hex').slice(0, 8)}`;
}

// The ids for someone whose own is taken in a session by another name: "sam", then "sam-2" to "sam-9".
export const personIds = (id) => [id, ...Array.from({ length: 8 }, (_, i) => `${id.slice(0, 38).replace(/-+$/, '')}-${i + 2}`)];

// Whether two names are one to whoever reads them.
export const sameName = (a, b) => [a, b].map((n) => String(n).normalize('NFKC').trim().toLowerCase()).every((n, _, [first]) => n === first);

// The copy of Conflab that sent a prompt (a log entry's `origin`): lowercase letters and digits.
// Read from the data branch, so only ever compared, never shown or used in a path.
const ORIGIN = /^[a-z0-9]{1,32}$/;

export function isValidOrigin(s) {
  return typeof s === 'string' && ORIGIN.test(s);
}

// Characters nobody sees: an AI reads them and a person does not. Tag characters, zero-width ones, blank
// fillers, variation selectors, and bidirectional controls, which could also reorder what is around them.
const { raw } = String;
const HIDDEN = raw`[\p{Default_Ignorable_Code_Point}\u{fff9}-\u{fffc}\u{16fe4}\u{1d159}]`;
const tags = (s) => Array.from(s, (c) => raw`\u{${(0xe0000 + c.codePointAt(0)).toString(16)}}`).join('');
const EMOJI = raw`\p{Extended_Pictographic}`;
const JOINED = raw`[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}]`;
const VOWELS = raw`[\u{64b}-\u{655}\u{670}]*`;
const VIRAMA = raw`[\u{94d}\u{9cd}\u{a4d}\u{acd}\u{b4d}\u{bcd}\u{c4d}\u{ccd}\u{d4d}\u{dca}]`;
// Where one has a job, and stays:
const NEEDED = [
  raw`(?<=\u{1f3f4})\u{e0067}\u{e0062}(?:${['eng', 'sct', 'wls'].map(tags).join('|')})\u{e007f}`,   // the flags of England, Scotland and Wales
  raw`(?<=${EMOJI})[\u{fe0e}\u{fe0f}]`, raw`(?<=[0-9#*])\u{fe0f}(?=\u{20e3})`,                         // an emoji as a picture or as text, a keycap
  raw`(?<=${EMOJI}[\u{fe0f}\p{Emoji_Modifier}]?)\u{200d}(?=${EMOJI})`,                             // a family, a flag of two emoji
  raw`(?<=${JOINED}${VOWELS})\u{200c}(?=${JOINED})`, raw`(?<=${JOINED}${VOWELS})\u{200d}(?!${HIDDEN}*${JOINED})`,   // Persian and the like
  raw`(?<=${VIRAMA})[\u{200c}\u{200d}]`, raw`(?<=[\p{Script=Bengali}\p{Script=Telugu}\p{Script=Kannada}])\u{200d}(?=[\u{9cd}\u{c4d}\u{ccd}])`,   // Hindi and the like
  raw`(?<=[\u{1820}-\u{18aa}])[\u{180b}-\u{180f}]`, raw`(?<=\p{Unified_Ideograph})[\u{fe00}-\u{fe02}\u{e0100}-\u{e010f}]`,   // Mongolian, names in Chinese characters
];
const HIDDEN_OR_NEEDED = new RegExp(`(${NEEDED.join('|')})|${HIDDEN}`, 'gu');

// Text another person or an AI wrote, without what nobody can see. What it gives, it leaves as it is.
export const withoutHidden = (s) => s.replace(HIDDEN_OR_NEEDED, (_, needed) => needed ?? '').replaceAll('\u2800', ' ');

// Text another person wrote, as Conflab may show it: what nobody can see is dropped, control
// characters (C0, DEL, C1) become a space, the ends are trimmed, and it is cut to `max` code
// points (as `subject()` in codesync.mjs).
export function cleanText(s, max) {
  const clean = withoutHidden(String(s ?? '')).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
  return Array.from(clean).slice(0, max).join('');
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

// An ISO time as Conflab writes it (toISOString), and one Date.parse reads.
export function isIsoTime(s) {
  return typeof s === 'string' && ISO_TIME.test(s) && Number.isFinite(Date.parse(s));
}
