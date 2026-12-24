// Takes the picture in the README, assets/session.png: node test/readme-picture.mjs
// The real page with a stand-in for Claude (helpers/picture-claude.mjs) and two invented people, on a practice
// project in a temporary folder. Take it again when the page looks different, and look at it before you commit it.
// It needs `npm install` in desktop/ (for playwright-core) and Google Chrome.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODEX, fakeLogin } from './helpers/ais.mjs';
import { makeWorld } from './helpers/world.mjs';
import { git } from '../src/git.mjs';
import { launch } from '../src/launch.mjs';

const at = (...names) => fileURLToPath(new URL(path.posix.join(...names), import.meta.url));
const { chromium } = createRequire(at('../desktop/package.json'))('playwright-core');
const PICTURE = at('../assets/session.png');
const KB_MAX = 300;

const world = await makeWorld(['Mia', 'Leo']);
const apps = [];
let browser;
try {
  // The page shows this name.
  const remote = path.join(world.base, 'village-fair');
  fs.renameSync(world.remote, remote);
  for (const cwd of world.clones) {
    await git(cwd, ['remote', 'set-url', 'origin', remote]);
    // With a sign-in to ChatGPT the page offers both AIs, as it does in the app on a Mac.
    const { chatgpt } = fakeLogin(`${cwd}-chatgpt`);
    apps.push(await launch({ cwd, chatgpt, claudePath: at('helpers/picture-claude.mjs'), env: { ...process.env, CONFLAB_CODEX: CODEX } }));
  }
  const [mia, leo] = apps.map((app) => app.engine);
  const prompt = async (engine, text) => { await engine.sendPrompt(text); await engine.idle(); await engine.tick(); };

  await mia.startSession('Village fair website');
  await prompt(mia, 'Put the opening hours on the front page.');
  await leo.joinSession(mia.view().session.id);
  await mia.tick();
  await mia.pass(leo.me.id);
  await leo.tick();
  await prompt(leo, 'Add a page for the people who want a stall.');

  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 878 }, deviceScaleFactor: 1.4, colorScheme: 'light' });
  await page.goto(apps[1].url);
  await page.getByRole('button', { name: 'Got it' }).click();
  await page.getByRole('button', { name: /^Decisions/ }).click();
  await page.getByText('It covers the page on a phone').last().waitFor();
  await page.locator('#scroller').evaluate((el) => { el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }); });
  await page.screenshot({ path: PICTURE, animations: 'disabled' });
} finally {
  await browser?.close();
  for (const app of apps) await app.stop();
  await world.cleanup();
}
const kb = Math.round(fs.statSync(PICTURE).size / 1024);
console.log(`${PICTURE}: ${kb} KB`);
if (kb > KB_MAX) { console.log(`That is more than ${KB_MAX} KB.`); process.exitCode = 1; }
