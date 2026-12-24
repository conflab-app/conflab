// Whether anyone on the internet can read the project: asked the way a stranger would, with one
// plain web request for the listing git itself asks for. Git is not used for it, as a stored
// sign-in or an address rule in someone's git settings could make a private project look public.
// Nothing goes to any host but the one that has the project, and no part of a sign-in in the
// origin address ever leaves this file.

const TIMEOUT_MS = 5000;
const REDIRECTS_MAX = 5;
// Hosts whose "not found" to a stranger is known to mean private, whatever way the address was given.
const KNOWN_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);
const GIT_LISTING = 'application/x-git-upload-pack-advertisement';
const WEB = new Set(['https:', 'http:']);
// Other ways to the same host: asked there over https, on its usual port.
const OTHER = new Set(['ssh:', 'git+ssh:', 'ssh+git:', 'git:']);

// The project's web address, with no user, password, query or fragment; null for a folder on
// disk, or anything else that is on no web host.
export function webAddress(originUrl) {
  const s = typeof originUrl === 'string' ? originUrl.trim() : '';
  try {
    let url;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      const given = new URL(s);
      if (WEB.has(given.protocol)) url = given;
      else if (OTHER.has(given.protocol) && given.hostname) {
        url = new URL(`https://${given.hostname}`);
        url.pathname = given.pathname;
      }
    } else if (!/^[a-z]:/i.test(s)) {   // not a Windows drive
      // git's short form, `user@host:path`. Everything up to the last @ before the host is dropped.
      const [, host, path] = /^(?:[^/\\\s]*@)?(\[[0-9a-f:.]+\]|[^:/\\\s@[\]]+):(?!:)(.+)$/i.exec(s) ?? [];
      if (host) {
        url = new URL(`https://${host}`);
        url.pathname = path;
      }
    }
    return url ? `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}` : null;
  } catch {
    return null;
  }
}

// The project's own page on github.com, given its webAddress; null for a project that is anywhere else.
export function githubAddress(web) {
  const [, owner, repo] = /^https?:\/\/(?:www\.|ssh\.)?github\.com(?::\d+)?\/+([\w.-]+)\/+([\w.-]+)$/i.exec(web ?? '') ?? [];
  const name = repo?.replace(/\.git$/i, '');
  return name && ![owner, name].some((part) => /^\.+$/.test(part)) ? `https://github.com/${owner}/${name}` : null;
}

// Whether the origin is a folder this computer reaches by its path, not a host: a file: address, or
// a path as git tells it from its short form (no colon before the first slash), Windows' own too.
export function isOnDisk(originUrl) {
  const s = typeof originUrl === 'string' ? originUrl.trim() : '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return /^file:/i.test(s);
  return s !== '' && (/^[a-z]:(?!:)/i.test(s) || !/^[^/\\]*:/.test(s));
}

// Where a redirect may be followed to: the same host, never from https down to http. Else null.
function redirected(location, from) {
  if (!location || !URL.canParse(location, from)) return null;
  const [to, was] = [new URL(location, from), new URL(from)];
  if (!WEB.has(to.protocol) || to.hostname !== was.hostname) return null;
  if (was.protocol === 'https:' && to.protocol !== 'https:') return null;
  to.username = to.password = to.hash = '';
  return to.href;
}

// `missing`: what "not found" says of this project.
async function ask(address, missing, fetch, signal) {
  let at = `${address}/info/refs?service=git-upload-pack`;
  for (let hop = 0; at && hop <= REDIRECTS_MAX; hop++) {
    const res = await fetch(at, { credentials: 'omit', redirect: 'manual', signal });
    // The status and the type say it all: the listing itself can be large, and is not read.
    res.body?.cancel().catch(() => {});
    if (res.status === 200) {
      const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      return type === GIT_LISTING ? 'public' : 'unknown';
    }
    if (res.status === 401) return 'private';
    if (res.status === 404) return missing;
    // A 403 is no answer about the project: a proxy or a rate limit gives it too.
    if (![301, 302, 303, 307, 308].includes(res.status)) return 'unknown';
    at = redirected(res.headers.get('location'), at);
  }
  return 'unknown';
}

// -> 'public' (git's own answer, to someone not signed in), 'private' (asked to sign in, or a folder on
// disk: nothing is asked) or 'unknown' (a sign-in page, no answer, an address that cannot be read,
// anything else). Not found is private where the project is known to be served from that address:
// given as a web address, or on a KNOWN_HOSTS host. Another ssh host may have its pages elsewhere.
// Never rejects. `signal` ends it early.
export async function checkVisibility(originUrl, { fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS, signal } = {}) {
  const address = webAddress(originUrl);
  if (!address) return isOnDisk(originUrl) ? 'private' : 'unknown';
  const missing = /^https?:/i.test(originUrl.trim()) || KNOWN_HOSTS.has(new URL(address).hostname) ? 'private' : 'unknown';
  if (signal?.aborted) return 'unknown';
  const request = new AbortController();
  let timer;
  let stop;
  const cut = new Promise((resolve) => {
    stop = () => { request.abort(); resolve('unknown'); };
    timer = setTimeout(stop, timeoutMs);
  });
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([cut, ask(address, missing, fetch, request.signal).catch(() => 'unknown')]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
