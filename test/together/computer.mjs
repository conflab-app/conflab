// What both computers do in the same way: a folder of their own, their copy of the practice project, and the
// desktop app on it. Nothing of the person whose computer it is: own git settings, own app data, stand-ins
// for Claude and ChatGPT.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { HEADER } from './project.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DESKTOP = path.join(HERE, '..', '..', 'desktop');
export const need = createRequire(path.join(DESKTOP, 'package.json'));
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const run = promisify(execFile);

// Where `node test/together/build.mjs` puts the app.
export const BUILT = path.join(DESKTOP, 'dist', 'together');
export const APP = windows ? path.join(BUILT, 'win-unpacked', 'Conflab.exe')
  : path.join(BUILT, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Conflab.app', 'Contents', 'MacOS', 'Conflab');

// Everything that names this computer or its user, out of a text that is kept.
export function cleaned(text) {
  let out = String(text);
  const names = [[HERE, '<test>'], [path.join(HERE, '..', '..'), '<code>'], [os.homedir(), '~'], [os.hostname(), '<computer>'],
    [os.hostname().split('.')[0], '<computer>'], [os.userInfo().username, '<user>']];
  for (const [name, instead] of names) if (name.length > 2) for (const form of [name, name.replaceAll('\\', '/'), encodeURI(name)]) out = out.replaceAll(form, instead);
  return out;
}

export function makeComputer(name) {
  const temp = fs.realpathSync.native(os.tmpdir());
  const base = fs.mkdtempSync(path.join(temp, 'conflab-together-'));
  const root = path.join(base, 'practice project');
  const data = path.join(base, 'app data');
  const settings = path.join(base, 'gitconfig');
  const log = path.join(base, 'app.log');
  fs.mkdirSync(data);
  fs.writeFileSync(settings, `[user]\n\tname = ${name}\n\temail = ${name.toLowerCase()}@example.test\n[init]\n\tdefaultBranch = main\n`
    + `[http]\n\textraHeader = ${HEADER}: 1\n`);
  // Asked just now: the app does not ask GitHub for a newer version.
  fs.writeFileSync(path.join(data, 'updates.json'), JSON.stringify({ checkedAt: Date.now() }));

  // Git's own settings of this computer (on Windows they decide about line endings) stay as they are.
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(?:GIT_|CONFLAB_|ELECTRON_|ANTHROPIC_|OPENAI_|CLAUDE|NODE_|CIRCLE)/i.test(key)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: settings, GIT_TERMINAL_PROMPT: '0' });
  const git = async (...args) => (await run('git', args, { cwd: fs.existsSync(root) ? root : base, env, windowsHide: true, maxBuffer: 1 << 26 })).stdout;

  let app = null;
  return {
    name, base, root, data, git, env, log,
    clone: (address) => git('clone', '--quiet', address, root),

    // The app on the project. port: for its debugging port. -> playwright's hold on it.
    async open(port = 0) {
      const { _electron: electron } = need('playwright-core');
      app = await electron.launch({
        executablePath: APP, timeout: 60000,
        args: ['--open', root, `--remote-debugging-port=${port}`,
          // A window behind another one is drawn all the same, so that pictures can be taken of it.
          '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=MacWebContentsOcclusion'],
        env: { ...env, CONFLAB_USER_DATA: data, CONFLAB_CLAUDE: path.join(HERE, 'stand-in.mjs'), CONFLAB_CODEX: path.join(HERE, '..', 'helpers', 'fake-codex.mjs') },
      });
      app.process().stderr.on('data', (d) => fs.appendFileSync(log, d));
      // On a Mac somebody is working on: never in front, see-through, and a click goes to what is behind it.
      if (mac) {
        await app.evaluate(({ app: a, BrowserWindow }) => {
          a.setActivationPolicy('prohibited');
          BrowserWindow.prototype.focus = () => {};
          BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive;
          const hide = (win) => { win.setOpacity(0); win.setIgnoreMouseEvents(true); win.setFocusable(false); };
          a.on('browser-window-created', (_event, win) => hide(win));
          BrowserWindow.getAllWindows().forEach(hide);
        });
      }
      return app;
    },
    async quit() {
      const own = app;
      app = null;
      await own?.close();
    },
    // The whole screen, with title bar and menu: on Windows only, whose computer is nobody's. Null without one.
    async screen() {
      const png = !windows ? '' : await app?.evaluate(async ({ desktopCapturer }) => {
        const [screen] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } });
        return screen?.thumbnail.toPNG().toString('base64') ?? '';
      }).catch(() => '');
      return png ? Buffer.from(png, 'base64') : null;
    },

    // The project's files as they are in the folder: [{ name, bytes, executable }], bytes in base64.
    files() {
      const all = fs.readdirSync(root, { recursive: true, withFileTypes: true });
      return all.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).filter((f) => !path.relative(root, f).startsWith('.git'))
        .map((f) => ({
          name: path.relative(root, f).split(path.sep).join('/'),
          bytes: fs.readFileSync(f).toString('base64'),
          executable: windows ? null : (fs.statSync(f).mode & 0o100) !== 0,
        }));
    },
    async remove() {
      await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    },
  };
}
