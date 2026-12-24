// Makes every logo and icon file from the drawing below, and copies the ones the page and the desktop app use.
// Needs Google Chrome, Python with Pillow, and the desktop app's packages (npm ci in desktop/).
// node assets/brand/src/build.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BRAND = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(BRAND, '..', '..');

// The drawing, on a 100 by 100 canvas. public/index.html has it too (#i-mark).
const A = 'M28 18h30a14 14 0 0 1 14 14v12a14 14 0 0 1-14 14H30l-10 9v-10.5A14 14 0 0 1 14 44V32a14 14 0 0 1 14-14z';
const B = 'M42 38h30a14 14 0 0 1 14 14v12a14 14 0 0 1-6 11.5V86l-10-9H42a14 14 0 0 1-14-14V52a14 14 0 0 1 14-14z';
const LINE = 4;
// On dark the ink outline has a thin cream edge around it.
const EDGE = 2.5;
const LIGHT = { a: '#3453F5', b: '#FFBF32', both: '#181813', line: '#181813', edge: 'none' };
const DARK = { a: '#5B75FF', b: '#FFBF32', both: '#181813', line: '#181813', edge: '#FFFBF1' };
const TILE = '#FFFBF1';
const WORD = { light: '#141B24', dark: '#F6F4EF' };

const parts = (fill) => `<defs><clipPath id="c"><path d="${A}"/></clipPath></defs>`
  + `<g ${fill('edge')} stroke-width="${LINE + 2 * EDGE}" stroke-linejoin="round"><path d="${A}"/><path d="${B}"/></g>`
  + `<path d="${A}" ${fill('a')}/><path d="${B}" ${fill('b')}/><path d="${B}" ${fill('both')} clip-path="url(#c)"/>`
  + `<g ${fill('line')} stroke-width="${LINE}" stroke-linejoin="round"><path d="${A}"/><path d="${B}"/></g>`;
const mark = (c) => parts((k) => (k === 'line' || k === 'edge' ? `fill="none" stroke="${c[k]}"` : `fill="${c[k]}"`))
  .replace(/<g fill="none" stroke="none".*?<\/g>/, '');
// One colour: the overlap is left open, with the outline between.
const mono = (c) => `<defs><clipPath id="c"><path d="${A}"/></clipPath><mask id="m"><rect width="100" height="100" fill="#fff"/><path d="${B}" fill="#000" clip-path="url(#c)"/></mask></defs>`
  + `<g fill="${c}" mask="url(#m)"><path d="${A}"/><path d="${B}"/></g><g fill="none" stroke="${c}" stroke-width="${LINE}" stroke-linejoin="round"><path d="${A}"/><path d="${B}"/></g>`;
const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>\n`;
const centred = (size, scale, body) => `<g transform="translate(${size / 2} ${size / 2}) scale(${scale}) translate(-50 -52)">${body}</g>`;
const write = (name, text) => fs.writeFileSync(path.join(BRAND, name), text);
const read = (name) => fs.readFileSync(path.join(BRAND, name));

// The name is Inter SemiBold as outlines, kept in wordmark-light.svg.
const name = String(read('wordmark-light.svg')).match(/ d="([^"]+)"/)[1];
for (const [mode, c] of [['light', LIGHT], ['dark', DARK]]) {
  write(`logo-${mode}.svg`, svg(193, 48, `<g transform="translate(-4 -1) scale(.52)">${mark(c)}</g><path transform="translate(52 0)" fill="${WORD[mode]}" d="${name}"/>`));
}
write('mark.svg', svg(100, 100, mark(LIGHT)));
write('mark-on-dark.svg', svg(100, 100, mark(DARK)));
write('mark-mono-ink.svg', svg(100, 100, mono(WORD.light)));
write('mark-mono-white.svg', svg(100, 100, mono('#fff')));
// Switches with the browser's dark mode.
const css = (c) => `.a{fill:${c.a}}.b{fill:${c.b}}.both{fill:${c.both}}.line{fill:none;stroke:${c.line}}.edge{fill:none;stroke:${c.edge}}`;
write('favicon.svg', svg(100, 100, `<style>${css(LIGHT)}@media (prefers-color-scheme:dark){${css(DARK)}}</style>${centred(100, 1.18, parts((k) => `class="${k}"`))}`));
// Apple's grid: a tile of 824 on a canvas of 1024, with a soft shadow.
write('icon-macos.svg', svg(1024, 1024, `<defs><filter id="s" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000" flood-opacity=".28"/></filter></defs>`
  + `<rect x="100" y="100" width="824" height="824" rx="185" fill="${TILE}" filter="url(#s)"/>${centred(1024, 7.6, mark(LIGHT))}`));
write('icon-windows.svg', svg(256, 256, `<rect x="8" y="8" width="240" height="240" rx="52" fill="${TILE}"/>${centred(256, 2.35, mark(LIGHT))}`));
write('apple-touch-icon.svg', svg(180, 180, `<rect width="180" height="180" fill="${TILE}"/>${centred(180, 1.6, mark(LIGHT))}`));

const { chromium } = createRequire(path.join(ROOT, 'desktop', 'package.json'))('playwright-core');
const browser = await chromium.launch({ channel: 'chrome' });
// One size for all: Chrome repeats parts of a picture when the page changes size between two.
const page = await browser.newPage({ colorScheme: 'light', viewport: { width: 1100, height: 1100 } });
const image = (file) => `data:image/svg+xml;base64,${read(file).toString('base64')}`;
for (const [file, sizes, out] of [
  ['icon-macos.svg', [16, 32, 64, 128, 256, 512, 1024], 'macos/icon_'],
  ['icon-windows.svg', [16, 24, 32, 48, 64, 128, 256], 'windows/icon_'],
  ['favicon.svg', [16, 32, 48], 'web/favicon_'],
  ['apple-touch-icon.svg', [192, 512], 'web/icon-'],
  ['apple-touch-icon.svg', [180], 'web/apple-touch-icon'],
]) {
  for (const size of sizes) {
    await page.setContent(`<style>body{margin:0}img{display:block}</style><img src="${image(file)}" width="${size}" height="${size}">`);
    await page.screenshot({ path: path.join(BRAND, 'png', `${out}${size === 180 ? '' : size}.png`), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  }
}
const row = (files, back) => `<div style="background:${back}">${files.map(([f, h]) => `<img src="${image(f)}" height="${h}">`).join('')}</div>`;
await page.setContent(`<style>body{margin:0}div{display:flex;align-items:center;gap:32px;width:900px;height:220px;padding:0 40px;box-sizing:border-box}</style>${
  row([['logo-light.svg', 64], ['mark.svg', 120], ['mark-mono-ink.svg', 80], ['mark.svg', 32], ['mark.svg', 16]], '#FFFBF1')}${
  row([['logo-dark.svg', 64], ['mark-on-dark.svg', 120], ['mark-mono-white.svg', 80], ['mark-on-dark.svg', 32], ['mark-on-dark.svg', 16]], '#141B24')}${
  row([['icon-macos.svg', 160], ['icon-windows.svg', 128], ['icon-windows.svg', 48], ['icon-windows.svg', 32], ['icon-windows.svg', 16]], '#C9D3DF')}`);
await page.screenshot({ path: path.join(BRAND, 'preview.png'), clip: { x: 0, y: 0, width: 900, height: 660 } });
await browser.close();

execFileSync('python3', ['-c', `
from PIL import Image
at = lambda f: Image.open('png/' + f)
def ico(out, name, sizes):
    at(name % sizes[-1]).save(out, sizes=[(s, s) for s in sizes], append_images=[at(name % s) for s in sizes[:-1]])
ico('conflab.ico', 'windows/icon_%d.png', [16, 24, 32, 48, 64, 128, 256])
ico('favicon.ico', 'web/favicon_%d.png', [16, 32, 48])
at('macos/icon_1024.png').save('conflab.icns')
`], { cwd: BRAND, stdio: 'inherit' });

for (const f of ['logo-light.svg', 'logo-dark.svg', 'favicon.svg', 'favicon.ico']) fs.copyFileSync(path.join(BRAND, f), path.join(ROOT, 'public', f));
for (const f of ['logo-light.svg', 'logo-dark.svg']) fs.copyFileSync(path.join(BRAND, f), path.join(ROOT, 'desktop', 'welcome', f));
