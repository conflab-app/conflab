import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { RELEASES_REPO, isNewer, newestRelease, releaseOf } from '../src/update.mjs';

const PAGE = `https://github.com/${RELEASES_REPO}/releases/tag/`;
const release = (tag, more = {}) => ({ tag_name: tag, draft: false, prerelease: false, ...more });
// A fetch that answers with `body` and keeps what it was asked.
function answering(body, status = 200) {
  const asked = [];
  const fetch = async (url, options) => {
    asked.push({ url, headers: options.headers });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { asked, fetch };
}
const newest = (current, list) => newestRelease({ current, fetch: answering(list).fetch });

describe('the order of versions', () => {
  test('as semver.org puts them, suffixes included', () => {
    const inOrder = ['0.2.2', '0.2.10', '0.10.0', '1.0.0-1', '1.0.0-2', '1.0.0-10', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta',
      '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '2.0.0', '10.0.0', '99999999999999999998.0.0', '99999999999999999999.0.0'];
    for (const [i, a] of inOrder.entries()) {
      for (const [j, b] of inOrder.entries()) assert.equal(isNewer(a, b), i > j, `${a} newer than ${b}`);
    }
  });

  test('releaseOf takes v1.2.3 and 1.2.3, with or without a suffix, and nothing else', () => {
    assert.deepEqual(releaseOf('v0.3.1'), { version: '0.3.1', url: `${PAGE}v0.3.1` });
    assert.deepEqual(releaseOf('1.2.3-rc.1'), { version: '1.2.3-rc.1', url: `${PAGE}1.2.3-rc.1` });
    for (const tag of ['', 'v', '1.2', '1.2.3.4', 'V1.2.3', 'vv1.2.3', ' 1.2.3', '1.2.3\n', '01.2.3', '1.2.3-', '1.2.3-a..b', '1.2.3-01', '1.2.3+build',
      '1.2.3/../../../../evil', '1.2.3-<b>', '1.2.3-é', '1.2.3?x=1', '1.2.3#x', `1.2.3-${'a'.repeat(100)}`, null, undefined, 123, ['1.2.3'], {}]) {
      assert.equal(releaseOf(tag), null, JSON.stringify(tag));
    }
  });
});

describe('newestRelease', () => {
  test('asks GitHub for the releases, naming only the app and its version', async () => {
    const { asked, fetch } = answering([release('v0.3.1')]);
    assert.deepEqual(await newestRelease({ current: '0.2.2', fetch }), { version: '0.3.1', url: `${PAGE}v0.3.1` });
    assert.deepEqual(asked, [{
      url: 'https://api.github.com/repos/conflab-app/conflab/releases?per_page=10',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Conflab/0.2.2' },
    }]);
  });

  test('the highest version, whatever the order of the answer; null when this one is the newest', async () => {
    const list = [release('v1.2.0'), release('1.10.0'), release('v1.9.9'), release('nightly'), release('v2')];
    assert.equal((await newest('1.0.0', list)).version, '1.10.0');
    assert.equal(await newest('1.10.0', list), null);
    assert.equal(await newest('3.0.0', list), null);
    assert.equal(await newest('1.0.0', []), null);
  });

  test('a draft never counts', async () => {
    assert.equal(await newest('0.2.2', [release('v0.9.0', { draft: true })]), null);
    assert.equal(await newest('0.2.2', [release('v0.9.0', { draft: undefined })]), null);
  });

  test('a pre-release, by its mark or by its suffix, counts only for a 0.x version or a pre-release', async () => {
    for (const list of [[release('v2.0.0', { prerelease: true })], [release('v2.0.0-beta.1')]]) {
      assert.equal(await newest('1.0.0', list), null);
      assert.equal((await newest('0.2.2', list)).version, list[0].tag_name.slice(1));
      assert.equal((await newest('1.0.0-rc.1', list)).version, list[0].tag_name.slice(1));
    }
  });

  test('a private or missing repository is an answer (null); a refusal or no network is none (undefined)', async () => {
    assert.equal(await newestRelease({ current: '0.2.2', fetch: answering({ message: 'Not Found' }, 404).fetch }), null);
    for (const status of [403, 429, 500, 503]) {
      assert.equal(await newestRelease({ current: '0.2.2', fetch: answering([release('v9.0.0')], status).fetch }), undefined, String(status));
    }
    assert.equal(await newestRelease({ current: '0.2.2', fetch: async () => { throw new TypeError('fetch failed'); } }), undefined);
  });

  test('a hostile answer: none, or only what is a proper tag, and never an address from it', async () => {
    for (const body of ['', '<html>', 'null', '7', '{"tag_name":"v9.0.0"}']) {
      assert.equal(await newest('0.2.2', body), undefined, body);
    }
    assert.equal(await newest('0.2.2', '[null, 7, "v9.0.0", [], {}]'), null);
    const evil = { html_url: 'https://evil.example/', url: 'https://evil.example/', name: '<img src=x>' };
    assert.deepEqual(await newest('0.2.2', [
      release('v9.0.0/../../../../../evil', evil), release('v9.0.0"onclick="x', evil), release({ toString: 'v9.0.0' }, evil), release('v0.3.0', evil),
    ]), { version: '0.3.0', url: `${PAGE}v0.3.0` });
  });

  test('a version of this copy that is no version: nothing is asked', async () => {
    const { asked, fetch } = answering([release('v9.0.0')]);
    assert.equal(await newestRelease({ current: 'dev', fetch }), null);
    assert.deepEqual(asked, []);
  });

  test('an answer over 256 KB is dropped, and one that never ends is given up', async () => {
    const padded = (bytes) => { const text = JSON.stringify([release('v9.0.0')]); return text + ' '.repeat(bytes - text.length); };
    assert.equal((await newest('0.2.2', padded(256 * 1024))).version, '9.0.0');
    assert.equal(await newest('0.2.2', padded(256 * 1024 + 1)), undefined);

    const server = http.createServer((_req, res) => { res.write('['); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const local = (_url, options) => fetch(`http://127.0.0.1:${server.address().port}/`, options);
      assert.equal(await newestRelease({ current: '0.2.2', fetch: local, timeoutMs: 100 }), undefined);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
