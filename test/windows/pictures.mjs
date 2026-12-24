// Opens the installed Conflab (CONFLAB_APP_EXE; without it the app from the source) with the stand-ins for
// Claude and ChatGPT and takes pictures of it, into windows-check/. The project's path has a space and an é.
// It goes on after a picture that failed. On a computer that is thrown away the app keeps its data where it
// does for everybody, so that uninstall shows what stays; else in a temp folder.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld } from '../helpers/world.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.join(HERE, '..', '..', 'desktop');
const OUT = process.env.CONFLAB_CHECK_OUT;
const need = createRequire(path.join(DESKTOP, 'package.json'));
const { _electron: electron } = need('playwright-core');
const installed = process.env.CONFLAB_APP_EXE;
const helper = (name) => path.join(HERE, '..', 'helpers', name);

let failed = 0;
let n = 0;
async function picture(name, page, act) {
  const file = `${++n}-${name}`;
  try {
    await act();
    await page().screenshot({ path: path.join(OUT, `${file}.png`), animations: 'disabled' });
    console.log(`ok      ${file}`);
  } catch (err) {
    failed += 1;
    console.log(`FAILED  ${file}: ${String(err.message).split('\n').slice(0, 8).join('\n        ')}`);
    await page()?.screenshot({ path: path.join(OUT, `${file}-FAILED.png`) }).catch(() => {});
  }
}

const world = await makeWorld(['Zoe']);
const data = process.env.CONFLAB_CHECK_MACHINE === 'throwaway' ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-pictures-'));
const app = await electron.launch({
  executablePath: installed ?? need('electron'), args: installed ? [] : [DESKTOP], timeout: 60000,
  env: { ...process.env, CONFLAB_CLAUDE: helper('fake-claude.mjs'), CONFLAB_CODEX: helper('fake-codex.mjs'), ...(data ? { CONFLAB_USER_DATA: data } : {}) },
});
app.process().stderr.on('data', (d) => fs.appendFileSync(path.join(OUT, 'app-stderr.log'), d));
let page = await app.firstWindow();
page.setDefaultTimeout(30000);
const words = [];
const listen = (p) => {
  p.on('pageerror', (e) => words.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') words.push(m.text()); });
};
listen(page);
try {
  await picture('first-window', () => page, async () => {
    await page.waitForSelector('#open');
    await page.waitForFunction(() => !document.querySelector('#checks .waiting'));
  });
  // The whole screen: title bar and menu, which a picture of the page leaves out.
  if (process.platform === 'win32') {
    const png = await app.evaluate(async ({ desktopCapturer }) => {
      const [screen] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } });
      return screen?.thumbnail.toPNG().toString('base64') ?? '';
    }).catch(() => '');
    if (png) fs.writeFileSync(path.join(OUT, '1b-whole-screen.png'), Buffer.from(png, 'base64'));
    else console.log('no picture of the whole screen: there may be no desktop here');
  }

  const open = app.waitForEvent('window', { timeout: 60000 });
  page.evaluate((folder) => window.conflab.openRecent(folder), world.clones[0]).catch(() => {});
  page = await open;
  page.setDefaultTimeout(30000);
  listen(page);
  const first = page.getByRole('textbox', { name: /^First message to/ });
  const ai = (name) => page.locator('.ai-choice label').filter({ hasText: name });
  // On Windows ChatGPT is being tried out: it can be chosen, but does nothing before this computer was checked.
  if (process.platform === 'win32') await picture('chatgpt-not-checked', () => page, async () => {
    await first.waitFor();
    await page.locator('#ai-hint').getByText('ChatGPT: being tried out on Windows').waitFor();
    await ai('ChatGPT').click();
    await page.getByRole('button', { name: /^(Check this computer|Get Codex from OpenAI)$/ }).first().waitFor();
  });
  else await picture('choose-claude-or-chatgpt', () => page, async () => {
    await first.waitFor();
    await ai('ChatGPT').click();
    await page.waitForFunction(() => document.querySelector('.ai-choice input[value=chatgpt]').checked && !document.body.innerText.includes('Checking'));
  });
  await picture('session-with-an-answer', () => page, async () => {
    await ai('Claude').click();
    await page.waitForFunction(() => document.querySelector('.ai-choice input[value=claude]').checked);
    await first.fill('Write a hello note\n[[write hello.md Hello from Windows]]');
    await first.press('Control+Enter');
    await page.waitForFunction(() => !document.querySelector('.is-running') && document.body.innerText.includes('Done:'));
    await page.getByRole('button', { name: 'hello.md', exact: true }).waitFor();
  });
  await picture('project', () => page, async () => {
    await page.getByRole('button', { name: 'Project', exact: true }).click();
    await page.locator('.pv-name').first().waitFor();
  });
  await picture('small-window', () => page, async () => {
    // As small as a person can make it.
    await app.evaluate(({ BrowserWindow }) => { const [w] = BrowserWindow.getAllWindows(); w.setSize(...w.getMinimumSize()); });
    await page.waitForFunction(() => innerWidth <= 620);
    await page.getByRole('button', { name: 'Sessions', exact: true }).click();
    await page.locator('#sessions .session-btn').first().click();
    await page.getByRole('textbox', { name: 'Your next prompt' }).waitFor();
  });
} finally {
  if (words.length) console.log(`errors the pages reported:\n  ${words.join('\n  ')}`);
  await app.close().catch(() => {});
  await world.cleanup().catch((err) => console.log(`the project folder could not be removed: ${err.code}`));
  if (data) fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
