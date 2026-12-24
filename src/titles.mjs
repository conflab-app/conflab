// The titles of the commits Conflab makes on a session's code branch. They stay in the project's history.
import { cleanText } from './ids.mjs';

const MAX = 72 - 'conflab: '.length;   // codesync.subject puts that in front
export const NEUTRAL = 'Save session changes';

// What Git, GitHub or a build service would act on: a commit to fold into another, a merge, a build to
// leave out, an issue to close or to mention, a person to notify.
const ACTED_ON = [
  /^(?:fixup|squash|amend)!/i, /^(?:merge|revert|reapply)\b/i, /\[[^\]]*\b(?:skip|no)\b[^\]]*\]/i, /\*{3} ?no_ci/i, /skip-checks/i,
  /#\d/, /\bGH-\d/i, /(?:^|\s)!\d/, /\/(?:issues|pull|merge_requests)\/\d/, /(?:^|[^\p{L}\p{N}_])@[\p{L}\p{N}]/u,
];
const fit = (text) => (Array.from(text).length <= MAX ? text : `${Array.from(text).slice(0, MAX - 1).join('').replace(/\s+\S*$/, '')}…`);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Case counts, or a person called Mark would be found in "mark as read".
function withoutNames(text, names) {
  const words = names.flatMap((n) => [n.trim(), ...n.split(/\s+/)]).filter((w) => Array.from(w).length > 1);
  const all = [...new Set(words.flatMap((w) => [w, w[0].toUpperCase() + w.slice(1)]))].sort((a, b) => b.length - a.length);
  if (!all.length) return text;
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${all.map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`, 'gu'), 'someone')
    .replace(/\bsomeone(?:\s+someone)+\b/g, 'someone');
}

// said: the AI's own SUMMARY line, already cleaned as everything it shares, or ''. names: the people in the session.
export function turnTitle(said, names) {
  const text = withoutNames(cleanText(said, 1000).replace(/\s+/g, ' '), names);
  return !text || ACTED_ON.some((re) => re.test(text)) ? NEUTRAL : fit(text);
}

// The title of files a person shared after a review.
export function shareTitle(files) {
  const [a, b, ...more] = files.map((f) => cleanText(f, 1000));
  const text = `Share ${more.length ? `${a}, ${b} and ${more.length} more` : b ? `${a} and ${b}` : a}`;
  return Array.from(text).length > MAX || ACTED_ON.some((re) => re.test(text)) ? `Share ${files.length === 1 ? 'one file' : `${files.length} files`}` : text;
}
