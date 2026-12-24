// The welcome and "stopped" pages: their own files, drawn like the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p));

test('the pages carry the app\'s own typeface and logo, and may load them', () => {
  for (const f of ['dm-sans.woff2', 'logo-light.svg', 'logo-dark.svg']) {
    assert.ok(read('public', f).equals(read('desktop', 'welcome', f)), f);
  }
  for (const f of ['index.html', 'stopped.html']) assert.match(String(read('desktop', 'welcome', f)), /font-src 'self'/, f);
});

test('the pages use the app\'s colours, in light and in dark', () => {
  // A later value for the same name wins, as it does on the page.
  const tokens = (css, dark) => {
    const blocks = [...css.matchAll(/:root \{([\s\S]*?)\n\s*\}/g)];
    assert.equal(blocks.length, 2);
    return new Map([...blocks[dark ? 1 : 0][1].matchAll(/(--[\w-]+): (#[0-9a-fA-F]{6});/g)].map((m) => [m[1], m[2].toLowerCase()]));
  };
  const app = String(read('public', 'style.css'));
  const pages = String(read('desktop', 'welcome', 'pages.css'));
  for (const dark of [false, true]) {
    const [a, p] = [tokens(app, dark), tokens(pages, dark)];
    for (const name of ['--side', '--surface', '--ink', '--muted', '--line', '--danger', '--danger-tint', '--focus', '--bg', '--ok', '--warn', '--sunk', '--pencil', '--stamp']) {
      assert.equal(p.get(name), a.get(name), `${name}${dark ? ' in dark' : ''}`);
    }
  }
});
