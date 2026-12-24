// Starts the real app with Playwright and a temporary git project. Needs `npm install`
// in desktop/ first. On Linux run it under a virtual screen: xvfb-run -a npm run test:smoke
// CONFLAB_APP_EXE=<path to a packaged Conflab program> tests that instead of the source.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { makeWorld } from '../../test/helpers/world.mjs';
import { Engine } from '../../src/engine.mjs';
import { git } from '../../src/git.mjs';
import { update } from '../../src/store.mjs';
import { PAGE_SIZE } from '../../public/session.js';
import { launch } from '../../src/launch.mjs';
import { ALREADY_RUNNING } from '../../src/lock.mjs';
import { RELEASES_REPO } from '../../src/update.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.join(HERE, '..');
const FAKE = path.join(APP_DIR, '..', 'test', 'helpers', 'fake-claude.mjs');
const FAKE_CODEX = path.join(APP_DIR, '..', 'test', 'helpers', 'fake-codex.mjs');
const packagedExe = process.env.CONFLAB_APP_EXE || null;
// Linux CI and containers have no usable Chromium sandbox; the flag is harmless elsewhere.
const FLAGS = process.platform === 'linux' ? ['--no-sandbox'] : [];

let world;
let userData;
let noSettings;   // an empty file: Git for Windows cannot open os.devNull (\\.\nul) as its settings
let executablePath;
let apps = [];

async function startApp(extraArgs = [], overrides = {}, preload = []) {
  // Use only the test project's settings, independent of the invoking shell.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_CONFIG(?:_|$)/i.test(key)));
  const args = packagedExe ? [...FLAGS, ...extraArgs] : [...FLAGS, ...preload, APP_DIR, ...extraArgs];
  const app = await electron.launch({
    executablePath, args, timeout: 60000,
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: noSettings, CONFLAB_CLAUDE: FAKE, CONFLAB_CODEX: FAKE_CODEX, ...overrides, CONFLAB_USER_DATA: userData },
  });
  apps.push(app);
  return app;
}

const RELEASE = { version: '99.1.0', url: `https://github.com/${RELEASES_REPO}/releases/tag/v99.1.0` };
const updatesFile = () => path.join(userData, 'updates.json');
const saveUpdates = (more) => fsp.writeFile(updatesFile(), JSON.stringify({ checkedAt: Date.now(), ...more }));
const savedUpdates = async () => JSON.parse(await fsp.readFile(updatesFile(), 'utf8'));

// The host processes the app is running right now.
const hostPids = (app) => app.evaluate(({ app: a }) => a.getAppMetrics()
  .filter((m) => m.type === 'Utility' && (m.serviceName === 'Conflab host' || m.name === 'Conflab host'))
  .map((m) => m.pid));

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Waits until check() is true; fails after `ms`.
async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const answers = (origin) => new Promise((resolve) => {
  const req = http.get(origin, (res) => { res.resume(); resolve(true); });
  req.on('error', () => resolve(false));
});

// The project window: the one that is not the welcome page.
async function projectWindow(app) {
  let page;
  await until(() => {
    page = app.windows().find((w) => w.url().startsWith('http://127.0.0.1:'));
    return Boolean(page);
  }, 'the project window shows the page');
  return page;
}

async function resizeProject(app, page, width, zoom = 1) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('http://127.0.0.1:'));
    win.setMinimumSize(280, 320);
    win.setMaximumSize(4000, 4000);   // or Windows makes it no larger than the screen
    win.setContentSize(size.width, 760);
    win.webContents.setZoomFactor(size.zoom);
  }, { width, zoom });
  await page.waitForFunction((expected) => innerWidth === expected, width / zoom);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

describe('the desktop app', () => {
  // require('electron') may download Electron first, which can take a while.
  before(() => {
    executablePath = packagedExe ?? createRequire(import.meta.url)('electron');
  }, { timeout: 600000 });
  before(async () => {
    world = await makeWorld(['Karl']);
    userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-desktop-test-'));
    noSettings = path.join(world.base, 'no-gitconfig');
    await fsp.writeFile(noSettings, '');
    // Asked just now, so that a packaged app asks GitHub nothing during these tests.
    await saveUpdates({});
  });
  // A test that fails leaves its app open, holding the single-instance lock, so every later
  // test's app would quit at once. Close each test's apps when it ends, passed or not.
  afterEach(async () => {
    for (const app of apps) await app.close().catch(() => {});
    apps = [];
  });

  after(async () => {
    for (const app of apps) await app.close().catch(() => {});
    await world.cleanup();
    await fsp.rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test('welcome window, open a project, the page works, quitting stops the host', { timeout: 120000 }, async () => {
    const app = await startApp([], {
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
    });
    const welcome = await app.firstWindow();
    await welcome.waitForSelector('#open');
    assert.equal(await welcome.title(), 'Conflab');
    assert.equal(await welcome.textContent('#open'), 'Open a project folder…');
    assert.equal(await welcome.getAttribute('img.logo', 'alt'), 'Conflab');
    assert.equal(await welcome.evaluate(() => document.querySelector('img.logo').naturalWidth > 0), true, 'the logo loaded');
    assert.deepEqual(await welcome.evaluate(() => Object.keys(window.conflab).sort()), 
      ['check', 'copyClone', 'copyCommand', 'dismissUpdate', 'join', 'listRecent', 'onUpdate', 'openFix', 'openFolder', 'openRecent', 'openUpdate', 'readInvite']);
    assert.equal(await welcome.evaluate(() => typeof window.require), 'undefined', 'no Node in the page');

    // Open the project the way a click on a recent folder does.
    const opened = welcome.evaluate((folder) => window.conflab.openRecent(folder), world.clones[0]).catch(() => null);
    const page = await projectWindow(app);
    await opened;
    await page.waitForSelector('img[alt="Conflab"], svg use[href="#i-mark"]', { state: 'attached' });
    await page.waitForFunction(() => document.body.innerText.includes('Start a session'));
    // The host found and ran the stand-in Claude (a .mjs file, run by Electron as Node).
    await page.waitForFunction(() => document.body.innerText.includes('Subscription active'));
    const origin = new URL(page.url()).origin;
    assert.equal(await page.evaluate(() => typeof window.conflab), 'undefined', 'project windows have no bridge');
    await until(() => !app.windows().includes(welcome), 'the welcome window has closed');
    const title = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()));
    assert.deepEqual(title, ['Conflab · Karl']);

    // Light or dark, from the page to the whole app and back to the page; kept for the next start.
    await page.emulateMedia({ colorScheme: null });   // Playwright pins pages to light
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
    const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const light = await ground();
    await page.click('button[aria-label="Switch to dark mode"]');
    await page.waitForSelector('button[aria-label="Switch to light mode"]');
    assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors), true);
    assert.notEqual(await ground(), light);
    await page.click('button[aria-label="Switch to light mode"]');
    await page.waitForSelector('button[aria-label="Switch to dark mode"]');
    assert.equal(await ground(), light);
    await until(async () => ['light', 'system'].includes(JSON.parse(await fsp.readFile(path.join(userData, 'look.json'), 'utf8').catch(() => '{}')).look), 'the choice is kept');

    // The page may not leave its own server, and web links do not open inside the app.
    await page.evaluate(() => { window.location.href = 'https://example.com/'; }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(new URL(page.url()).origin, origin);
    await page.evaluate(() => { window.open('file:///etc/passwd'); });
    assert.equal(app.windows().length, 1);

    // Opening a folder inside the open project (here: as a second start of the app would,
    // started in the project with `--open docs/deep`) must not start a second Conflab on
    // the same project. The folder comes as the second start's data, not its command line.
    await fsp.mkdir(path.join(world.clones[0], 'docs', 'deep'), { recursive: true });
    const minimized = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized());
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].minimize(); });
    await until(minimized, 'the project window is minimized');
    await app.evaluate(({ app: a }, data) => { a.emit('second-instance', {}, ['conflab'], '/', data); },
      { open: 'docs/deep', cwd: world.clones[0] });
    // That open starts a host of its own, which is refused (Conflab already runs for the project:
    // one per clone); the app then shows the window it has for that project.
    await until(async () => !(await minimized()), 'the project window is shown again');
    await until(async () => (await hostPids(app)).length === 1, 'only one host is left');
    assert.equal(app.windows().length, 1, 'still one window, and no welcome window with an error');

    // The folder is remembered.
    const recent = JSON.parse(await fsp.readFile(path.join(userData, 'recent.json'), 'utf8'));
    assert.equal(recent.length, 1);
    assert.equal(await fsp.realpath(recent[0]), await fsp.realpath(world.clones[0]));

    const pids = await hostPids(app);
    assert.equal(pids.length, 1);
    assert.ok(alive(pids[0]));
    await app.close();
    await until(() => !alive(pids[0]), 'the host process has ended');
    assert.equal(await answers(origin), false, 'the server is gone');
  });

  // Stands in for the clipboard and the browser, so that a test touches neither of the person's.
  const watchFixes = (app) => app.evaluate(({ clipboard, shell }) => {
    globalThis.fixes = [];
    clipboard.writeText = async (text) => { globalThis.fixes.push(`copied ${text}`); };
    shell.openExternal = async (url) => { globalThis.fixes.push(`opened ${url}`); };
  });
  const fixes = (app) => app.evaluate(() => globalThis.fixes);
  // Nothing of ChatGPT on Windows, where it is refused.
  const NO_CHATGPT = process.platform === 'win32' ? [] : ['ChatGPT is not signed in (optional)'];
  const OR_CHATGPT = process.platform === 'win32' ? [] : ['Or use ChatGPT: open your project and choose it under "Your AI"'];
  const rows = (page) => page.locator('#checks li').allInnerTexts();

  test('join a friend: the message pasted, the right copy found, and the page asks before it joins', { timeout: 120000 }, async () => {
    // Two clones of a project on a host that is not there: git reaches it through a stand-in for ssh.
    const w = await makeWorld(['Sam', 'Jo']);
    const [sam, jo] = w.clones;
    const ssh = path.join(w.base, 'ssh.mjs');
    const remote = await git(sam, ['remote', 'get-url', 'origin']).then((r) => r.stdout.trim());
    await fsp.writeFile(ssh, `import { spawnSync } from 'node:child_process';
const what = process.argv.at(-1).split(' ')[0].replace(/^git-/, '');
if (process.argv.includes('-G')) process.exit(0);
process.exit(spawnSync('git', [what, ${JSON.stringify(remote)}], { stdio: 'inherit' }).status ?? 1);`);
    const GIT_SSH_COMMAND = `"${process.execPath}" "${ssh}"`.replaceAll('\\', '/');
    try {
      const id = 'friday-quiz';
      const engine = new Engine({ root: sam, claudePath: FAKE });
      try { await engine.init(); await engine.startSession('Friday quiz'); } finally { engine.close(); await engine.idle(); }
      for (const clone of w.clones) await git(clone, ['remote', 'set-url', 'origin', 'git@quiz.test:club/quiz.git']);
      const app = await startApp([], { GIT_SSH_COMMAND, GIT_SSH_VARIANT: 'ssh' });
      const welcome = await app.firstWindow();
      await welcome.getByRole('button', { name: 'Join a friend…' }).click();
      const paste = async (text) => { await welcome.locator('#join-text').fill(text); await welcome.getByRole('button', { name: 'Check invitation' }).click(); };
      await paste('hello');
      await welcome.getByText('Conflab cannot find an invitation in this.').waitFor();
      await paste(`Want to build this with me?\n\nConflab invite: quiz.test/club/quiz ${id}`);
      await welcome.getByText('does not know yet where your copy').waitFor();
      // Another project, chosen by hand; then the right one.
      const choose = (folder) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, folder);
      await choose(world.clones[0]);
      await welcome.getByRole('button', { name: 'Choose the folder…' }).click();
      await welcome.getByText('not of quiz.test/club/quiz').waitFor();
      if (process.env.CONFLAB_SHOTS) await welcome.screenshot({ path: path.join(process.env.CONFLAB_SHOTS, 'join-app.png') });
      await choose(jo);
      welcome.getByRole('button', { name: 'Choose the folder…' }).click().catch(() => {});   // the window closes
      const page = await projectWindow(app);
      await page.getByRole('heading', { name: 'Join "Friday quiz"?' }).waitFor();
      assert.equal((await git(jo, ['branch', '--show-current'])).stdout.trim(), 'main', 'nothing switched yet');
      if (process.env.CONFLAB_SHOTS) await page.screenshot({ path: path.join(process.env.CONFLAB_SHOTS, 'join-page.png') });
      await page.locator('dialog[open]').getByRole('button', { name: 'Join', exact: true }).click();
      await page.getByRole('button', { name: 'I understand' }).click();
      await until(async () => (await git(jo, ['branch', '--show-current'])).stdout.trim() === `conflab/${id}`, 'the copy is on the session');
      await app.close();
    } finally { await w.cleanup(); }
  });

  test('this computer: not signed in, the command is copied, and the list folds once it is ready', { timeout: 60000 }, async () => {
    const app = await startApp([], { FAKE_CLAUDE_AUTH_EXIT: '1' });
    const page = await app.firstWindow();
    await watchFixes(app);
    await page.getByText('Claude Code is not signed in').waitFor();
    assert.deepEqual(await rows(page), ['Git is ready', 'Claude Code is ready',
      'Claude Code is not signed in\nRun this in a terminal and follow the steps.\nclaude auth login\nCopy', ...OR_CHATGPT]);
    assert.equal(await page.locator('#computer-heading').isVisible(), true);
    assert.equal(await page.locator('#open').isEnabled(), true, 'the check locks nobody out');
    await page.getByRole('button', { name: 'Copy' }).click();
    await page.getByRole('button', { name: 'Copied' }).waitFor();
    // The page can only name a line: a command, an address or another line's id does nothing.
    const refused = await page.evaluate(() => Promise.all([
      ...['git', 'nothing', 'rm -rf /', '__proto__', null, { id: 'sign-in' }].map((id) => window.conflab.copyCommand(id)),
      ...['sign-in', 'https://example.com/', null].map((id) => window.conflab.openFix(id)),
    ]));
    assert.deepEqual(new Set(refused), new Set([false]));
    assert.deepEqual(await fixes(app), ['copied claude auth login']);

    // As narrow as the window goes, nothing is cut off sideways.
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(420, 480); });
    await page.waitForFunction(() => innerWidth <= 420);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    assert.ok((await page.locator('.command').boundingBox()).height < 50, 'the command and Copy fit on one line');

    // Signed in meanwhile.
    await app.evaluate(() => { process.env.FAKE_CLAUDE_AUTH_EXIT = '0'; });
    await page.getByRole('button', { name: 'Check again' }).click();
    await page.getByText('This computer is ready').waitFor();
    assert.deepEqual(await rows(page), ['This computer is ready', ...NO_CHATGPT]);
    assert.equal(await page.locator('#computer-heading').isVisible(), false);
  });

  test('this computer: no Claude Code, and its install page opens in the browser', { timeout: 60000 }, async () => {
    const app = await startApp([], { CONFLAB_CLAUDE: path.join(world.base, 'no claude') });
    const page = await app.firstWindow();
    await watchFixes(app);
    await page.getByRole('button', { name: 'Open the install page' }).click();
    assert.deepEqual(await rows(page), ['Git is ready', 'Claude Code is not installed\nOpen the install page',
      'The sign-in is checked once Claude Code is ready', ...OR_CHATGPT]);
    await until(async () => (await fixes(app)).length === 1, 'the page was opened');
    assert.deepEqual(await fixes(app), ['opened https://code.claude.com/docs/en/setup']);
  });

  test('a newer Conflab: a line in the welcome window, its page, the menu switch and Dismiss', { timeout: 60000 }, async () => {
    await saveUpdates({ latest: RELEASE });
    const app = await startApp();
    const page = await app.firstWindow();
    await watchFixes(app);
    const line = page.getByText('Conflab 99.1.0 is available', { exact: true });
    await line.waitFor();
    // The page can only name the version shown.
    for (const other of ['99.0.0', 'https://example.com/', null, { version: '99.1.0' }]) {
      assert.equal(await page.evaluate((v) => window.conflab.openUpdate(v), other), false);
      await page.evaluate((v) => window.conflab.dismissUpdate(v), other);
    }
    await page.getByRole('button', { name: 'See what is new' }).click();
    await until(async () => (await fixes(app)).length === 1, 'the page was opened');
    assert.deepEqual(await fixes(app), [`opened ${RELEASE.url}`]);
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(420, 480); });
    await page.waitForFunction(() => innerWidth <= 420);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    // The switch, as a click in the real menu.
    const flip = () => app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu().items.flatMap((i) => i.submenu.items).find((i) => i.label === 'Check for updates automatically');
      item.click();
      return item.checked;
    });
    assert.equal(await flip(), false);
    await line.waitFor({ state: 'hidden' });
    await until(async () => (await savedUpdates()).auto === false, 'the switch is saved');
    assert.equal(await flip(), true);
    await line.waitFor();

    const dismiss = page.getByRole('button', { name: 'Dismiss' });
    await dismiss.press('Enter');
    await line.waitFor({ state: 'hidden' });
    assert.ok(await page.locator('#open').evaluate((el) => document.activeElement === el), 'the focus is not lost');
    await until(async () => (await savedUpdates()).dismissed === '99.1.0', 'the dismiss is saved');
  });

  test('a newer Conflab: a line in the Account panel, and Dismiss there reaches every window', { timeout: 90000 }, async () => {
    await saveUpdates({ latest: RELEASE });
    const project = await makeWorld(['Second']);
    const app = await startApp(['--open', world.clones[0]]);
    try {
      const page = await projectWindow(app);
      await watchFixes(app);
      const line = page.locator('#side').getByText('Conflab 99.1.0 is available', { exact: true });
      await line.waitFor();
      await page.getByRole('link', { name: 'See what is new' }).click();
      await until(async () => (await fixes(app)).length === 1, 'the page was opened');
      assert.deepEqual(await fixes(app), [`opened ${RELEASE.url}`]);
      assert.equal(app.windows().length, 1);

      await resizeProject(app, page, 390);
      assert.equal(await line.count(), 0);
      await app.evaluate(({ app: a }, data) => { a.emit('second-instance', {}, ['conflab'], '/', data); }, { open: project.clones[0], cwd: '/' });
      await until(() => app.windows().filter((w) => w.url().startsWith('http://127.0.0.1:')).length === 2, 'the second project is open');
      const second = app.windows().find((w) => w !== page);
      const there = second.getByText('Conflab 99.1.0 is available', { exact: true });
      await there.waitFor();

      // In a narrow window the line is in the Account panel.
      await page.getByRole('button', { name: 'Account', exact: true }).click();
      const panel = page.getByRole('dialog', { name: 'Account and model' });
      await panel.getByText('Conflab 99.1.0 is available', { exact: true }).waitFor();
      await panel.getByRole('button', { name: 'Dismiss' }).press('Enter');
      await panel.locator('.side-update').waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.id === 'model');
      await there.waitFor({ state: 'hidden' });
      await until(async () => (await savedUpdates()).dismissed === '99.1.0', 'the dismiss is saved');
    } finally {
      await app.close().catch(() => {});
      await project.cleanup();
    }
  });

  test('the ChatGPT sign-in: a project can ask for it, and the key store is left alone until somebody signs in', {
    timeout: 60000, skip: packagedExe !== null && 'a packaged app loads no other file first',
  }, async () => {
    // In place of Conflab's src for the project's process: the real launch, which also asks.
    const src = path.join(world.base, 'asks', 'src');
    const result = path.join(world.base, 'asks', 'result.json');
    const real = (name) => JSON.stringify(pathToFileURL(path.join(APP_DIR, '..', 'src', name)).href);
    await fsp.mkdir(src, { recursive: true });
    await fsp.writeFile(path.join(src, 'errors.mjs'), `export * from ${real('errors.mjs')};\n`);
    await fsp.writeFile(path.join(src, 'launch.mjs'), `
      import { writeFileSync } from 'node:fs';
      import { launch as start } from ${real('launch.mjs')};
      export async function launch(options) {
        const app = await start(options);
        const { chatgpt } = app.engine;
        const status = await chatgpt.status();
        const signIn = await chatgpt.start().catch((err) => ({ code: err.code, message: err.message }));
        writeFileSync(${JSON.stringify(result)}, JSON.stringify({ status, signIn }));
        return app;
      }
    `);
    const app = await startApp([], { CONFLAB_TEST_SRC: path.dirname(src) }, ['-r', path.join(HERE, 'fixtures', 'watch-sign-in.cjs')]);
    const touched = () => app.evaluate(() => globalThis.touched);
    const welcome = await app.firstWindow();
    await welcome.getByText('This computer is ready').waitFor();
    assert.deepEqual(await touched(), []);

    welcome.evaluate((folder) => window.conflab.openRecent(folder), world.clones[0]).catch(() => {});
    await projectWindow(app);
    assert.deepEqual(JSON.parse(await fsp.readFile(result, 'utf8')), {
      status: { signedIn: false, label: null, needsSignIn: false, planUse: false, accounts: [] },
      signIn: { code: 'no-safe-place', message: 'Conflab found no safe place on this computer to keep a ChatGPT sign-in.' },
    });
    assert.deepEqual(await touched(), ['isAsyncEncryptionAvailable'], 'once, for the sign-in; no browser');
    await assert.rejects(fsp.access(path.join(userData, 'chatgpt')), { code: 'ENOENT' });
  });

  test('quitting during a check leaves no Claude behind', { timeout: 60000 }, async () => {
    const times = path.join(world.base, 'check-times.jsonl');
    const app = await startApp([], { FAKE_CLAUDE_AUTH_SLEEP: '60000', FAKE_CLAUDE_TIMES: times });
    let pid;
    await until(async () => {
      pid = JSON.parse((await fsp.readFile(times, 'utf8').catch(() => '')).split('\n')[0] || '{}').pid;
      return pid !== undefined;
    }, 'Claude was asked');
    assert.ok(alive(pid));
    await app.close();
    await until(() => !alive(pid), 'Claude has ended', 5000);
  });

  test('a project that may be read but not changed says so', { timeout: 60000 }, async () => {
    const project = await makeWorld(['Reader']);
    const [root] = project.clones;
    // Fetches come from the folder as always; a push meets a server that refuses it.
    await git(root, ['config', 'remote.origin.pushurl', 'ssh://git.example.test/o/p.git']);
    await git(root, ['config', 'core.sshCommand', 'echo "ERROR: Permission to o/p.git denied to someone." >&2; exit 1; :']);
    await git(root, ['config', 'ssh.variant', 'ssh']);
    const app = await startApp(['--open', root]);
    try {
      const page = await projectWindow(app);
      await page.locator('#notice').getByText('You can read this project but not change it. Ask its owner to add you as a collaborator.', { exact: true }).waitFor();
    } finally {
      await app.close().catch(() => {});
      await project.cleanup();
    }
  });

  test('session drafts, delayed sends and a cancelled file review stay local', { timeout: 120000 }, async () => {
    const project = await makeWorld(['Writer']);
    const [root] = project.clones;
    const app = await startApp(['--open', root]);
    try {
      const page = await projectWindow(app);
      const box = page.getByRole('textbox', { name: 'Your next prompt' });
      const send = page.getByRole('button', { name: 'Send to Claude' });
      const start = async (name) => {
        await page.locator('#side-start .start-btn').click();
        const first = page.getByRole('textbox', { name: 'First message to Claude' });
        await first.fill(name);
        await first.press('Control+Enter');
        await page.getByRole('heading', { name, exact: true }).waitFor();
        await page.waitForFunction(() => !document.querySelector('.is-running') && document.body.innerText.includes('Done: ' + document.querySelector('#title').textContent));
      };
      const join = async (name) => {
        await page.locator('#sessions').getByText(name, { exact: true }).click();
        await page.getByRole('heading', { name, exact: true }).waitFor();
      };
      await start('First');
      await box.fill('Only for First');
      await start('Second');
      assert.equal(await box.inputValue(), '');
      await box.fill('Only for Second');
      await join('First');
      assert.equal(await box.inputValue(), 'Only for First');

      // Hold a request until after the switch. It must be rejected, and the
      // original text must go back to First without touching Second's draft.
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      await page.route('**/api/prompt', async (route) => {
        await gate;
        await route.continue();
      });
      const pending = page.waitForRequest('**/api/prompt');
      await send.click();
      const request = await pending;
      assert.equal(request.postDataJSON().sessionId, 'first');
      const refused = page.waitForResponse('**/api/prompt');
      await join('Second');
      release();
      assert.equal((await refused).status(), 409);
      assert.equal(await box.inputValue(), 'Only for Second');
      await join('First');
      assert.equal(await box.inputValue(), 'Only for First');

      await fsp.writeFile(path.join(root, 'draft.txt'), 'for review');
      const review = page.getByRole('button', { name: 'Share draft.txt' });
      await review.click();
      const dialog = page.getByRole('dialog', { name: 'Review changes' });
      assert.match(await dialog.innerText(), /conflab\/first/);
      assert.match(await dialog.innerText(), /draft\.txt/);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      assert.equal(await fsp.readFile(path.join(root, 'draft.txt'), 'utf8'), 'for review');
      await review.click();
      await dialog.getByRole('button', { name: 'Share changes' }).click();
      await review.waitFor({ state: 'hidden' });
      assert.equal(await box.inputValue(), 'Only for First');
    } finally {
      await app.close().catch(() => {});
      await project.cleanup();
    }
  });

  test('the project runs beside the chat, also when it sends its page on, and ends with the window', { timeout: 120000 }, async () => {
    const project = await makeWorld(['Runs']);
    const [root] = project.clones;
    await fsp.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'node site.js' } }));
    await fsp.writeFile(path.join(root, 'site.js'), `const s = require('http').createServer((q, r) => {
      if (q.url === '/') { r.writeHead(302, { location: '/en' }); r.end(); return; }
      r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>x</title><h1>The site at ' + q.url + '</h1>');
    }).listen(0, 'localhost', () => console.log('http://localhost:' + s.address().port));`);
    for (const args of [['add', '-A'], ['commit', '-qm', 'site'], ['push', '-q']]) await git(root, args);
    const seed = new Engine({ root, claudePath: FAKE });
    try { await seed.init(); await seed.startSession('Site'); } finally { seed.close(); await seed.idle(); }
    const app = await startApp(['--open', root]);
    try {
      const page = await projectWindow(app);
      await page.getByRole('button', { name: 'Run project' }).click();
      await page.getByText('npm run dev', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await page.frameLocator('.pr-frame iframe').getByText('The site at /en').waitFor({ timeout: 40000 });
      const address = await page.getByRole('link', { name: 'Open in browser' }).getAttribute('href');
      assert.equal(await answers(address), true);
      await app.close();
      await until(async () => !(await answers(address)), 'the site has ended with the app');
    } finally {
      await app.close().catch(() => {});
      await project.cleanup();
    }
  });

  test('a broken Git override reports a configuration problem without disclosing settings', { timeout: 60000 }, async () => {
    const app = await startApp(['--open', world.clones[0]], {
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'private invalid', GIT_CONFIG_VALUE_0: 'sensitive',
    });
    const welcome = await app.firstWindow();
    await welcome.waitForSelector('#error:not([hidden])');
    const message = await welcome.textContent('#error');
    assert.match(message, /Git could not read its settings\. Run "git config --list --show-origin" in this folder/);
    assert.doesNotMatch(message, /private|sensitive|not inside/);
  });

  test('responsive start, account, file and keyboard handoff flows between two clones', { timeout: 150000 }, async () => {
    const project = await makeWorld(['Avery', 'Morgan']);
    const [root, other] = project.clones;
    const peer = new Engine({ root: other, claudePath: FAKE });
    const app = await startApp(['--open', root]);
    try {
      const page = await projectWindow(app);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
      const button = (name) => page.getByRole('button', { name, exact: true });
      const first = page.getByRole('textbox', { name: 'First message to Claude' });
      await first.waitFor();
      assert.equal(await page.title(), 'Conflab');
      assert.equal(await page.locator('vite-error-overlay, nextjs-portal').count(), 0);
      const brief = '新功能\nAdd a project note.\n[[write note.md Hello]]';
      await first.fill(brief);
      await button('Start a session').press('Enter');
      assert.equal(await first.count(), 1);
      assert.equal(await first.inputValue(), brief);
      assert.equal(await page.locator('#destination').textContent(), 'Shared as conflab/session');
      for (const [width, zoom] of [[1280, 1], [899, 1], [600, 1], [390, 1], [1280, 2]]) {
        await resizeProject(app, page, width, zoom);
        const compact = width / zoom < 900;
        if (compact) {
          for (const name of ['Sessions', 'Account', 'Project', 'Start a session']) {
            const bounds = await button(name).boundingBox();
            assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width / zoom, name);
          }
          await button('Account').press('Enter');
        }
        const model = page.getByRole('combobox', { name: 'Model' });
        await model.waitFor();
        assert.equal(await model.isEnabled(), true);
        if (compact) {
          await page.keyboard.press('Escape');
          assert.ok(await button('Account').evaluate((el) => document.activeElement === el));
        }
      }
      await resizeProject(app, page, 390);
      let releaseStart;
      const gate = new Promise((resolve) => { releaseStart = resolve; });
      await page.route('**/api/session/start', async (route) => { await gate; await route.continue(); });
      const request = page.waitForRequest('**/api/session/start');
      await first.press('Control+Enter');
      assert.equal((await request).postDataJSON().prompt, brief);
      assert.ok(await button('Starting…').isDisabled());
      assert.ok(await first.evaluate((el) => el.readOnly));
      releaseStart();
      const file = button('note.md');
      await file.waitFor();
      await file.press('Enter');
      await page.getByText('New file · 1 line added').waitFor();
      assert.equal(await page.locator('.diff-meta').evaluate((el) => el.open), false);
      await page.keyboard.press('Escape');
      assert.ok(await file.evaluate((el) => document.activeElement === el));
      await button('Start a session').press('Enter');
      await first.fill('別の仕事');
      assert.ok(await button('Start').isDisabled());
      await button('use session-2').press('Enter');
      assert.equal(await page.locator('#destination').textContent(), 'Shared as conflab/session-2');
      await page.keyboard.press('Escape');
      await peer.init();
      await peer.joinSession('session');
      await peer.request();
      const pass = button('Pass to Morgan');
      // Membership and the request can reach the desktop on separate ticks.
      await page.getByText('Morgan is asking for control', { exact: true }).waitFor();
      assert.equal(await pass.count(), 1);
      assert.equal(await page.locator('#bar .pass-btn').count(), 0);
      await pass.press('Enter');
      const confirm = button('Pass control to Morgan');
      assert.equal(await pass.count(), 0);
      assert.equal(await confirm.count(), 1);
      await confirm.press('Escape');
      assert.ok(await pass.evaluate((el) => document.activeElement === el));
      await page.keyboard.press('Enter');
      await page.keyboard.type('Continue the note');
      await page.keyboard.press('Tab');
      assert.ok(await confirm.evaluate((el) => document.activeElement === el));
      await page.keyboard.press('Enter');
      await button('Request control').press('Enter');
      await page.getByText(/You can take control in/).waitFor();
      await button('Cancel').focus();
      await peer.tick();
      await peer.pass('avery', 'Back to you');
      const box = page.getByRole('textbox', { name: 'Your next prompt' });
      await box.waitFor();
      assert.ok(await box.evaluate((el) => document.activeElement === el));
      await button('Project').click();
      const lane = page.locator('.pv-name').first();
      await lane.waitFor();
      await lane.focus();
      const track = await page.locator('#pv-lanes').boundingBox();
      const tip = await page.locator('#pv-lanes .pv-dot').last().boundingBox();
      const label = await lane.boundingBox();
      assert.ok(tip.x >= label.x + label.width && tip.x + tip.width <= track.x + track.width, 'tip is fully visible');
      assert.ok(await page.locator('#lane-detail').textContent());
      assert.equal(await page.locator('.pv-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      await button('Sessions').press('Enter');
      await page.locator('#sessions .session-btn').first().press('Enter');
      await box.waitFor();
      await fsp.writeFile(path.join(root, 'draft.md'), 'keep locally');
      const banner = page.locator('#banner');
      await page.getByRole('button', { name: 'Keep draft.md on this computer' }).waitFor();
      assert.match(await banner.textContent(), /You have changes that are not shared yet\./);
      assert.match(await banner.textContent(), /draft.md/);
      assert.deepEqual(errors, []);
    } finally {
      peer.close();
      await peer.idle();
      await app.close().catch(() => {});
      await project.cleanup();
    }
  });

  test('a long chat loads earlier pages without moving the visible messages or losing the draft', { timeout: 150000 }, async () => {
    const project = await makeWorld(['Writer', 'Reviewer']);
    const [root, other] = project.clones;
    const reviewer = new Engine({ root: other, claudePath: FAKE });
    const seed = new Engine({ root, claudePath: FAKE });
    let app;
    try {
      await seed.init();
      await seed.startSession('Archive');
      await reviewer.init();
      await reviewer.joinSession('archive');
      const append = Array.from({ length: 2000 }, (_, i) => ({
        by: i % 4 < 2 ? 'reviewer' : 'writer', at: new Date().toISOString(),
        ...(i % 2 ? { kind: 'reply', text: 'reply '.repeat(333), trail: [{ k: 'step', label: 'Build', out: 'x'.repeat(3500) }] }
          : { kind: 'prompt', text: 'prompt '.repeat(17) }),
      }));
      await update(root, 'archive', () => ({ ok: true, append }), { author: seed.me });
      await seed.tick();
      await seed.markSeen(2000);
      seed.close();
      await seed.idle();
      app = await startApp(['--open', root]);
      const page = await projectWindow(app);
      const items = page.locator('#stream [data-seq]');
      await items.first().waitFor();
      assert.equal(await items.count(), PAGE_SIZE);
      const box = page.getByRole('textbox', { name: 'Your next prompt' });
      await box.fill('Keep this draft');
      const older = page.getByRole('button', { name: 'Load earlier messages' });
      await older.scrollIntoViewIfNeeded();
      const anchor = page.locator(`#stream [data-seq="${2001 - PAGE_SIZE}"]`);
      const top = (await anchor.boundingBox()).y;
      await older.click();
      await page.waitForFunction((n) => document.querySelectorAll('#stream [data-seq]').length === n, 2 * PAGE_SIZE);
      assert.ok(Math.abs((await anchor.boundingBox()).y - top) < 2);
      assert.equal(await box.inputValue(), 'Keep this draft');
      await page.locator('#people [data-person="writer"]').click();
      assert.equal(await page.locator('#stream [data-seq]:not([hidden])').count(), PAGE_SIZE);
      await page.getByRole('button', { name: 'Everyone', exact: true }).click();
      await box.focus();
      await page.reload();
      await items.first().waitFor();
      assert.equal(await items.count(), PAGE_SIZE);
      assert.equal(await items.last().getAttribute('data-seq'), '2000');
      await box.fill('Still here');
      const scroll = page.locator('#scroller');
      const position = await scroll.evaluate((el) => { el.scrollTop = 250; return el.scrollTop; });
      // Another clone publishes a new turn while the reader is looking back.
      await update(other, 'archive', () => ({ ok: true, append: append.slice(-2) }), { author: reviewer.me });
      await page.locator('#stream [data-seq="2002"]').waitFor();
      assert.equal(await scroll.evaluate((el) => el.scrollTop), position);
      assert.equal(await box.inputValue(), 'Still here');
      assert.ok(await box.evaluate((el) => el === document.activeElement));
      assert.equal(await items.count(), PAGE_SIZE + 2);
    } finally {
      seed.close();
      reviewer.close();
      await reviewer.idle();
      await app?.close().catch(() => {});
      await project.cleanup();
    }
  });

  test('a folder that is not a git project: the welcome window says so in plain words', { timeout: 60000 }, async () => {
    const plain = path.join(world.base, 'not a project');
    await fsp.mkdir(plain);
    const app = await startApp(['--open', plain]);
    const welcome = await app.firstWindow();
    await welcome.waitForSelector('#error:not([hidden])');
    assert.equal(await welcome.textContent('#error'), 'not a project: This folder is not inside a git repository.');
    // The failed host is ended once it has said why; on Windows that can take a moment.
    await until(async () => (await hostPids(app)).length === 0, 'the failed host has ended');
    await app.close();
  });

  test('a folder Conflab already runs for in a terminal: the welcome window says so in plain words', { timeout: 90000 }, async () => {
    // The conflab command, as a terminal would run it, holds the project.
    const running = await launch({ cwd: world.clones[0], port: 0, claudePath: FAKE });
    try {
      const app = await startApp(['--open', world.clones[0]]);
      const welcome = await app.firstWindow();
      await welcome.waitForSelector('#error:not([hidden])');
      assert.equal(await welcome.textContent('#error'), `Karl: ${ALREADY_RUNNING}`);
      await until(async () => (await hostPids(app)).length === 0, 'the refused host has ended');
      assert.equal(app.windows().length, 1, 'no project window');
      const res = await fetch(`http://127.0.0.1:${running.server.port}/api/state`, { headers: { 'X-Conflab-Token': running.server.token } });
      assert.equal(res.status, 200, 'the Conflab in the terminal runs on');
      await app.close();
    } finally {
      await running.stop();
    }
  });

  test('two opens of the same folder before it is ready start one Conflab, not two', { timeout: 120000 }, async () => {
    const app = await startApp();
    await app.firstWindow();
    const folder = world.clones[0];
    await app.evaluate(({ app: a }, list) => {
      for (const data of list) a.emit('second-instance', {}, ['conflab'], '/', data);
    }, [{ open: folder, cwd: '/' }, { open: '.', cwd: `${folder}/` }]);
    let most = 0;
    await until(async () => {
      most = Math.max(most, (await hostPids(app)).length);
      return app.windows().some((w) => w.url().startsWith('http://127.0.0.1:'));
    }, 'the project window shows the page', 60000);
    const page = await projectWindow(app);
    await page.waitForFunction(() => document.body.innerText.includes('Start a session'));
    // The second open waited for the first and found its window.
    assert.equal(most, 1, 'never more than one host');
    assert.equal((await hostPids(app)).length, 1);
    assert.equal(app.windows().length, 1);
    const pids = await hostPids(app);
    await app.close();
    await until(() => pids.every((pid) => !alive(pid)), 'the host has ended');
  });

  test('a host that dies: the window says Conflab stopped, and Start again brings the page back', { timeout: 120000 }, async () => {
    const app = await startApp(['--open', world.clones[0]]);
    const page = await projectWindow(app);
    await page.waitForFunction(() => document.body.innerText.includes('Start a session'));
    const [pid] = await hostPids(app);
    process.kill(pid, 'SIGKILL');

    await page.waitForSelector('#again');
    assert.match(page.url(), /stopped\.html/);
    assert.equal(await page.textContent('#heading'), 'Conflab stopped for Karl');
    assert.match(await page.textContent('#reason'), /Conflab ended unexpectedly/);

    await page.click('#again');
    await page.waitForFunction(() => window.location.protocol === 'http:' && document.body.innerText.includes('Start a session'));
    const pids = await hostPids(app);
    assert.equal(pids.length, 1);
    assert.notEqual(pids[0], pid);
    await app.close();
    await until(() => !alive(pids[0]), 'the new host has ended');
  });
});
