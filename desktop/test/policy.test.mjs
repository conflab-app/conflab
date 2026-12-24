import { test } from 'node:test';
import assert from 'node:assert/strict';
import { originOf, navigationAllowed, externalAction } from '../lib/policy.mjs';

const ORIGIN = 'http://127.0.0.1:4747';

test('originOf gives the origin of a web address and null for everything else', () => {
  assert.equal(originOf('http://127.0.0.1:4747/?t=abc'), ORIGIN);
  assert.equal(originOf('https://github.com/conflab-app/conflab'), 'https://github.com');
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'not a url', '', null, undefined, 'mailto:a@b.c']) {
    assert.equal(originOf(bad), null, String(bad));
  }
});

test('a project window may load its own server and nothing else', () => {
  assert.equal(navigationAllowed('http://127.0.0.1:4747/', ORIGIN), true);
  assert.equal(navigationAllowed('http://127.0.0.1:4747/?t=abc#x', ORIGIN), true);
  for (const url of [
    'http://127.0.0.1:4748/',             // another project's server
    'http://localhost:4747/',             // same server, another name: not the page's origin
    'https://127.0.0.1:4747/',
    'http://127.0.0.1:4747.evil.example/',
    'http://evil.example/?http://127.0.0.1:4747/',
    'file:///Users/karl/secret.txt',
    'javascript:alert(1)',
    'about:blank',
    'nonsense',
  ]) assert.equal(navigationAllowed(url, ORIGIN), false, url);
});

test('with no origin (the "Conflab stopped" page) nothing may be loaded', () => {
  assert.equal(navigationAllowed('http://127.0.0.1:4747/', null), false);
  assert.equal(navigationAllowed('http://127.0.0.1:4747/', ''), false);
  assert.equal(navigationAllowed('file:///x', undefined), false);
});

test('links that open a new window: web links go to the browser, everything else is dropped', () => {
  assert.equal(externalAction('https://github.com/conflab-app/conflab'), 'browser');
  assert.equal(externalAction('http://example.com/a?b=c'), 'browser');
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.c', 'vscode://open', 'smb://server/share', '', 'x'])
    assert.equal(externalAction(url), 'drop', url);
});
