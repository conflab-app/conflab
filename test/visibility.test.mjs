// Whether a stranger can read the project (src/visibility.mjs). Every answer here is a fake: no
// test asks a real host.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { webAddress, checkVisibility, isOnDisk } from '../src/visibility.mjs';

const GIT_TYPE = 'application/x-git-upload-pack-advertisement';
const TOKEN = 'ghp_s3cr3tT0ken';

// A fetch that answers from `table` (address -> a Response, or a function making one), and keeps
// what it was asked.
function host(answer) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    const a = typeof answer === 'function' ? await answer(String(url), options) : answer;
    if (a instanceof Error) throw a;
    return a;
  };
  return { fetch, calls };
}
const reply = (status, type, body = '', headers = {}) => new Response(body, { status, headers: { ...(type ? { 'content-type': type } : {}), ...headers } });
const redirect = (location, status = 302) => reply(status, null, null, { location });
const REPO = 'https://example.test/owner/repo.git';

describe('webAddress', () => {
  for (const [origin, want] of [
    ['https://example.test/owner/repo.git', REPO],
    ['https://example.test/owner/repo', 'https://example.test/owner/repo'],
    ['https://example.test/owner/repo/', 'https://example.test/owner/repo'],
    ['  HTTPS://Example.test/owner/repo.git//  ', REPO],
    ['http://example.test:8080/owner/repo.git', 'http://example.test:8080/owner/repo.git'],
    [`https://karl:${TOKEN}@example.test/owner/repo.git`, REPO],
    [`https://${TOKEN}@example.test/owner/repo.git`, REPO],
    [`https://example.test/owner/repo.git?private_token=${TOKEN}#${TOKEN}`, REPO],
    ['git@example.test:owner/repo.git', REPO],
    ['example.test:owner/repo.git', REPO],
    ['git@example.test:/owner/repo.git/', REPO],
    [`karl:${TOKEN}@example.test:owner/repo.git`, REPO],
    ['git@[2001:db8::1]:owner/repo.git', 'https://[2001:db8::1]/owner/repo.git'],
    ['ssh://git@example.test/owner/repo.git', REPO],
    ['ssh://git@example.test:22/owner/repo', 'https://example.test/owner/repo'],
    [`ssh://git:${TOKEN}@example.test:2222/owner/repo.git`, REPO],
    ['git+ssh://git@example.test/owner/repo.git', REPO],
    ['git://example.test/owner/repo.git', REPO],
    ['git@example.test:team/sub/repo.git', 'https://example.test/team/sub/repo.git'],
    ['git@example.test:owner/a?b#c.git', 'https://example.test/owner/a%3Fb%23c.git'],
  ]) test(`${origin.replaceAll(TOKEN, '<token>')} -> ${want}`, () => assert.equal(webAddress(origin), want));

  for (const origin of [
    '/srv/git/repo.git', '../repo.git', './a:b/repo.git', 'repo.git', '~/repo.git', '/srv/a:b/repo.git',
    'file:///srv/git/repo.git', 'C:\\Users\\Someone\\repo', 'C:/Users/Someone/repo', 'd:repo', '\\\\server\\share\\repo.git',
    '//server/share/repo.git', 'ext::sh -c true', 'ftp://example.test/owner/repo.git', 'https://', 'https://example.test:port/x',
    '', '   ', null, undefined, 7,
  ]) test(`${JSON.stringify(origin)} has none`, () => assert.equal(webAddress(origin), null));

  test('an address it made is itself', () => assert.equal(webAddress(webAddress('git@example.test:owner/repo.git')), REPO));
});

describe('checkVisibility', () => {
  test('one plain request, as a stranger: no sign-in, no token, the listing git asks for', async () => {
    const h = host(() => reply(200, GIT_TYPE));
    assert.equal(await checkVisibility(`https://karl:${TOKEN}@example.test/owner/repo.git?x=${TOKEN}`, h), 'public');
    assert.equal(h.calls.length, 1);
    const [{ url, options }] = h.calls;
    assert.equal(url, `${REPO}/info/refs?service=git-upload-pack`);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.method ?? 'GET', 'GET');
    assert.ok(!JSON.stringify(options.headers ?? {}).toLowerCase().includes('authorization'));
    assert.ok(!JSON.stringify(h.calls).includes(TOKEN));
  });

  for (const [what, answer, want] of [
    ["git's own format", () => reply(200, GIT_TYPE), 'public'],
    ["git's own format, with a charset and in capitals", () => reply(200, 'Application/X-Git-Upload-Pack-Advertisement; charset=utf-8'), 'public'],
    ['sign in first', () => reply(401, GIT_TYPE), 'private'],
    ['refused, which a proxy or a rate limit also says', () => reply(403, 'text/plain'), 'unknown'],
    ['not found', () => reply(404, 'text/html'), 'private'],
    ['a company sign-in page', () => reply(200, 'text/html; charset=utf-8', `<p>${GIT_TYPE}</p>`), 'unknown'],
    ['plain text (the old protocol, or a proxy)', () => reply(200, 'text/plain'), 'unknown'],
    ['a type that only contains it', () => reply(200, `text/html; x=${GIT_TYPE}`), 'unknown'],
    ['no type', () => reply(200, null), 'unknown'],
    ['203 from a proxy', () => reply(203, GIT_TYPE), 'unknown'],
    ['too many requests', () => reply(429, GIT_TYPE), 'unknown'],
    ['a server error', () => reply(500, GIT_TYPE), 'unknown'],
    ['no answer', () => new TypeError('fetch failed'), 'unknown'],
  ]) test(`${what}: ${want}`, async () => assert.equal(await checkVisibility(REPO, host(answer)), want));

  test('a folder on disk is private, an address that cannot be read is unknown, and nothing is asked', async () => {
    const h = host(() => reply(200, GIT_TYPE));
    for (const origin of ['/srv/git/repo.git', '../repo.git', './a:b/repo.git', '~/repo.git', 'C:\\repo', 'd:repo', '\\\\server\\share\\repo.git', '//server/share/repo.git', 'file:///srv/repo.git']) {
      assert.equal(await checkVisibility(origin, h), 'private', origin);
      assert.equal(isOnDisk(origin), true, origin);
    }
    for (const origin of ['https://', 'https://example.test:port/x', 'ftp://example.test/owner/repo.git', 'ext::sh -c true', 'https::https://example.test/o/r', '[example.test:22]:o/r.git', '', null]) {
      assert.equal(await checkVisibility(origin, h), 'unknown', String(origin));
      assert.equal(isOnDisk(origin), false, String(origin));
    }
    assert.equal(h.calls.length, 0);
  });

  test('"not found" is private only where a project is known to be behind that address', async () => {
    const notFound = host(() => reply(404));
    for (const origin of [
      REPO, 'HTTP://example.test/owner/repo', 'git@github.com:owner/repo.git', 'ssh://git@gitlab.com/owner/repo.git',
      'git@bitbucket.org:owner/repo.git', 'git@GitHub.com:owner/repo.git', 'git://github.com/owner/repo.git',
    ]) assert.equal(await checkVisibility(origin, notFound), 'private', origin);
    for (const origin of [
      'git@example.test:owner/repo.git', 'ssh://git@example.test/srv/git/repo.git', 'git@github-work:owner/repo.git',
      'git@notgithub.com:owner/repo.git', 'git@ssh.dev.azure.com:v3/org/project/repo', 'git://example.test/repo.git',
    ]) assert.equal(await checkVisibility(origin, notFound), 'unknown', origin);
    // Asked to sign in: something is there, and strangers are kept out.
    assert.equal(await checkVisibility('git@example.test:owner/repo.git', host(() => reply(401))), 'private');
  });

  test('the body is dropped, not read', async () => {
    let cancelled = 0;
    let read = 0;
    const body = new ReadableStream({ pull() { read += 1; return new Promise(() => {}); }, cancel() { cancelled += 1; } }, { highWaterMark: 0 });
    assert.equal(await checkVisibility(REPO, host(() => reply(200, GIT_TYPE, body))), 'public');
    assert.deepEqual([cancelled, read], [1, 0]);
  });

  test('a redirect on the same host is followed (a renamed project, a missing .git)', async () => {
    const h = host((url) => (url.includes('.git/') ? reply(200, GIT_TYPE) : redirect('/owner/repo.git/info/refs?service=git-upload-pack', 301)));
    assert.equal(await checkVisibility('https://example.test/owner/repo', h), 'public');
    assert.equal(h.calls.length, 2);
    assert.ok(h.calls.every((c) => c.options.redirect === 'manual' && c.options.credentials === 'omit'));
    const up = host((url) => (url.startsWith('https:') ? reply(404) : redirect(url.replace('http:', 'https:'))));
    assert.equal(await checkVisibility('http://example.test/owner/repo', up), 'private', 'http to https is fine');
  });

  for (const [what, location] of [
    ['from https to http', 'http://example.test/owner/repo.git/info/refs?service=git-upload-pack'],
    ['to another host, which is not asked', 'https://login.example.org/owner/repo.git/info/refs?service=git-upload-pack'],
    ['to something that is not a web address', 'file:///etc/passwd'],
    ['that cannot be read', 'https://'],
    ['to nowhere', ''],
  ]) {
    test(`a redirect ${what}: unknown`, async () => {
      const h = host((url) => (url.startsWith(REPO) ? redirect(location) : reply(200, GIT_TYPE)));
      assert.equal(await checkVisibility(REPO, h), 'unknown');
      assert.equal(h.calls.length, 1);
    });
  }

  test('a sign-in page on the same host, reached by a redirect: unknown', async () => {
    const h = host((url) => (url.endsWith('/sign_in') ? reply(200, 'text/html') : redirect('/users/sign_in')));
    assert.equal(await checkVisibility(REPO, h), 'unknown');
  });

  test('redirects without end: unknown, after a few', async () => {
    const h = host((url) => redirect(url));
    assert.equal(await checkVisibility(REPO, h), 'unknown');
    assert.ok(h.calls.length <= 6, String(h.calls.length));
  });

  test('a host that never answers: unknown after the time limit, and the request is ended', async () => {
    let signal;
    const h = host((_, options) => { signal = options.signal; return new Promise(() => {}); });
    assert.equal(await checkVisibility(REPO, { ...h, timeoutMs: 20 }), 'unknown');
    assert.equal(signal.aborted, true);
  });

  test('ended from outside: unknown at once', async () => {
    const stop = new AbortController();
    const h = host(() => new Promise(() => {}));
    const asked = checkVisibility(REPO, { ...h, signal: stop.signal });
    stop.abort();
    assert.equal(await asked, 'unknown');
    assert.equal(await checkVisibility(REPO, { ...h, signal: stop.signal }), 'unknown');
    assert.equal(h.calls.length, 1, 'ended before it began: nothing is asked');
  });
});
