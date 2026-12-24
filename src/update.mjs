// Whether GitHub has a newer Conflab than this one (the desktop app asks; the conflab command
// does not). It only looks: nothing is downloaded. The request names the app and its version,
// no account and no project.
export const RELEASES_REPO = 'conflab-app/conflab';

const TIMEOUT_MS = 5000;
const MAX_BYTES = 256 * 1024;
// A release takes about 1.5 KB of the answer and as much again for each of its files, so ten
// stay well under MAX_BYTES.
const RELEASES_ASKED = 10;

// v1.2.3 or 1.2.3, with or without a suffix such as -beta.1, as semver.org writes them. None of
// the characters it lets through means anything in an address.
const TAG_MAX = 60;
const NUMBER = '(?:0|[1-9]\\d*)';
const PART = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const TAG = new RegExp(`^v?(${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${PART}(?:\\.${PART})*)?)$`);

// The release a tag names -> { version, url }, or null when the tag is no version. The address
// is made here, never taken from an answer or a file.
export function releaseOf(tag) {
  const version = typeof tag === 'string' && tag.length <= TAG_MAX ? tag.match(TAG)?.[1] : null;
  return version ? { version, url: `https://github.com/${RELEASES_REPO}/releases/tag/${tag}` } : null;
}

// '1.2.3-beta.1' -> [['1', '2', '3'], ['beta', '1']]
function split(version) {
  const dash = version.indexOf('-');
  return dash < 0 ? [version.split('.'), []] : [version.slice(0, dash).split('.'), version.slice(dash + 1).split('.')];
}

// Below 0, 0 or above 0. Numbers come before words; numbers may be too long for a Number.
function comparePart(a, b) {
  const numbers = [a, b].map((part) => /^\d+$/.test(part));
  if (numbers[0] !== numbers[1]) return numbers[0] ? -1 : 1;
  const [x, y] = numbers[0] ? [BigInt(a), BigInt(b)] : [a, b];
  return x < y ? -1 : Number(x > y);
}

function compareParts(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = comparePart(a[i], b[i]);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

// Whether version `a` comes after version `b` (semver.org, "Precedence").
export function isNewer(a, b) {
  const [[coreA, suffixA], [coreB, suffixB]] = [split(a), split(b)];
  const core = compareParts(coreA, coreB);
  if (core !== 0) return core > 0;
  if (!suffixA.length || !suffixB.length) return suffixA.length === 0 && suffixB.length > 0;
  return compareParts(suffixA, suffixB) > 0;
}

async function readText(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('too much to read');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// The newest release above version `current` -> { version, url }, null when there is none (a
// repository that is missing or private has none), or undefined when GitHub gave no answer that
// can be used. Never rejects. Drafts never count; pre-releases count only while
// this copy is one itself or a 0.x version.
export async function newestRelease({ current, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
  if (!releaseOf(current)) return null;
  const early = current.startsWith('0.') || current.includes('-');
  try {
    const res = await fetch(`https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=${RELEASES_ASKED}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Conflab/${current}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return res.status === 404 ? null : undefined;
    }
    let newest = null;
    for (const entry of JSON.parse(await readText(res))) {
      const found = releaseOf(entry?.tag_name);
      if (!found || entry.draft !== false) continue;
      if (!early && (entry.prerelease !== false || found.version.includes('-'))) continue;
      if (isNewer(found.version, newest?.version ?? current)) newest = found;
    }
    return newest;
  } catch {
    return undefined; // offline, too slow, too long, or not what GitHub answers
  }
}
