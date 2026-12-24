// The Conflab desktop app: windows, menus and lifetimes. The page itself is the same one
// the conflab command serves; each open project has a host process (host.mjs) running
// Conflab's engine and server, and a window that shows that server's page.
import { app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, nativeTheme, safeStorage, session, shell, utilityProcess } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolvePath } from './lib/shell-path.mjs';
import { addRecent, loadRecent, savesInTurn } from './lib/recent.mjs';
import { originOf, navigationAllowed, externalAction } from './lib/policy.mjs';
import { emptyGitValues, hostEnv, startHost, refusedRoot } from './lib/hosts.mjs';
import { fixOf, startCheck } from './lib/check.mjs';
import { menuTemplate } from './lib/menu.mjs';
import { watchUpdates } from './lib/updates.mjs';
import { watchAlerts } from './lib/alerts.mjs';
import { keepLook } from './lib/look.mjs';
import { invites, readCopy } from './lib/invite.mjs';
import { keepSignIn, NOT_SAVED } from './lib/chatgpt.mjs';
import { folderKey, openArg, projectFor, requestedFolder } from './lib/folders.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Conflab's own src/ and public/: copied into the app when packaged, the repository otherwise.
const CONFLAB_DIR = app.isPackaged ? path.join(process.resourcesPath, 'conflab') : path.join(HERE, '..');
const WELCOME = path.join(HERE, 'welcome', 'index.html');
const STOPPED = path.join(HERE, 'welcome', 'stopped.html');
const SAFE_WINDOW = { contextIsolation: true, sandbox: true, nodeIntegration: false };

app.setName('Conflab');
// Windows shows notifications only of an app it can tell by this name: the installer gives it to the
// shortcut in the Start menu (build.appId in package.json).
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('io.github.conflab-app.conflab');
// For tests: keep the recent list, the ChatGPT sign-in and the single-instance lock away from the real app's.
if (process.env.CONFLAB_USER_DATA) app.setPath('userData', process.env.CONFLAB_USER_DATA);

const projects = new Map();   // window id -> { win, host, folder, root, name, origin }
const hosts = new Set();      // every host process (and check of this computer) that has not exited yet
const opening = new Map();    // folder key -> the open of that folder still under way
const stopping = new Map();   // folder key -> exited, for a closed window's host still shutting down
let welcome = null;
let checking = null;          // the check of this computer under way: a promise for its lines
let checked = [];             // the lines of the last check, where the page's ids are looked up
let recent = [];
let updates = null;           // whether a newer Conflab exists; made when the app is ready
let look = null;              // light or dark, as the person chose; made when the app is ready
let alerts = null;            // tells the person when it is their turn; made when the app is ready
let signIn = null;            // the ChatGPT sign-in, for all projects; made when the app is ready
let chatgptHome = null;       // the folder it is kept in, which the engines and the check are told
let joining = null;           // the invitation pasted in the welcome window; made when the app is ready
let quitting = false;
let pathValue = null;         // a promise for the PATH hosts get

const recentFile = () => path.join(app.getPath('userData'), 'recent.json');
let saveRecentList = null;    // writes the list one save at a time; made when the app is ready
// A folder's key, or null for none ('' would resolve to the working folder).
const keyOf = (folder) => (folder ? folderKey(folder) : null);
// The page's own frame colours (public/style.css --side), so no white flash on opening.
const background = () => (nativeTheme.shouldUseDarkColors ? '#1a1d2b' : '#e8edff');

function focus(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---- the welcome window ------------------------------------------------------------------

function showWelcome(error = null) {
  const query = error ? { error } : {};
  if (welcome) {
    if (error) welcome.loadFile(WELCOME, { query });
    focus(welcome);
    return;
  }
  welcome = new BrowserWindow({
    width: 520, height: 640, minWidth: 420, minHeight: 480, title: 'Conflab',
    backgroundColor: background(),
    webPreferences: { ...SAFE_WINDOW, preload: path.join(HERE, 'welcome', 'preload.cjs') },
  });
  welcome.on('closed', () => { welcome = null; });
  welcome.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  welcome.webContents.on('will-navigate', (event) => event.preventDefault());
  welcome.webContents.on('did-finish-load', tellWelcomeUpdate);
  welcome.loadFile(WELCOME, { query });
}

// One check at a time; asking again meanwhile gets the same one.
function checkThisComputer() {
  checking ??= (async () => {
    const env = hostEnv(process.env, await pathValue);
    if (quitting) return [];
    const check = startCheck({
      fork: () => utilityProcess.fork(path.join(HERE, 'check-host.mjs'), [CONFLAB_DIR, JSON.stringify(emptyGitValues(env)), chatgptHome], {
        env, stdio: 'inherit', serviceName: 'Conflab check',
      }),
      forceKill,
    });
    hosts.add(check);
    check.exited.then(() => hosts.delete(check));
    checked = await check.lines;
    return checked;
  })().finally(() => { checking = null; });
  return checking;
}

// ---- a newer Conflab ---------------------------------------------------------------------

function tellWelcomeUpdate() {
  welcome?.webContents.send('conflab:update', updates.shown()?.version ?? null);
}

// The line came, changed or went: every open window says the same.
function updateChanged() {
  tellWelcomeUpdate();
  for (const project of projects.values()) project.host?.showUpdate(updates.shown());
}

// ---- project windows ---------------------------------------------------------------------

function createProjectWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 600, minHeight: 500, title: 'Conflab',
    backgroundColor: background(),
    webPreferences: { ...SAFE_WINDOW }, // no preload: the page talks to its server over HTTP only
  });
  const id = win.id;
  const wc = win.webContents;
  // The window keeps the title the app gives it ("Conflab · project").
  win.on('page-title-updated', (event) => event.preventDefault());
  // Only this project's own server may be loaded; web links open in the browser.
  const guard = (event, url) => {
    if (!navigationAllowed(url, projects.get(id)?.origin)) event.preventDefault();
  };
  wc.on('will-navigate', guard);
  // This one is told of frames too. What those may show is said by the page's own policy (src/server.mjs), and the
  // project running in one may send its page on, as from "/" to "/en".
  wc.on('will-redirect', (event, url) => { if (event.isMainFrame) guard(event, url); });
  wc.setWindowOpenHandler(({ url }) => {
    if (externalAction(url) === 'browser') shell.openExternal(url);
    return { action: 'deny' };
  });
  // "Start again" on the stopped page is a link to #start-again (the window has no preload).
  wc.on('did-navigate-in-page', (_event, url) => {
    let u;
    try { u = new URL(url); } catch { return; }
    if (u.protocol === 'file:' && u.hash === '#start-again') restart(id);
  });
  win.on('closed', () => {
    const project = projects.get(id);
    projects.delete(id);
    const exited = project?.host?.stop();
    if (!exited) return;
    // Opening the project again must wait until this host has let go of it.
    for (const key of new Set([keyOf(project.folder), keyOf(project.root)])) {
      if (!key) continue;
      stopping.set(key, exited);
      exited.then(() => { if (stopping.get(key) === exited) stopping.delete(key); });
    }
  });
  return win;
}

function showStopped(project, reason) {
  project.host = null;
  project.origin = null; // nothing may be loaded from the stopped page
  if (project.win.isDestroyed()) return;
  project.win.setTitle(`Conflab · ${project.name}`);
  project.win.loadFile(STOPPED, { query: { project: project.name, reason } });
}

async function restart(id) {
  const project = projects.get(id);
  if (!project || project.host || project.starting) return;
  project.starting = true;
  const result = await openProject(project.root || project.folder, project.win);
  project.starting = false;
  if (!result.ok && projects.get(id) === project) showStopped(project, result.message);
}

function forkHost(folder, env) {
  return utilityProcess.fork(path.join(HERE, 'host.mjs'), [folder, CONFLAB_DIR, JSON.stringify(emptyGitValues(env)), chatgptHome], {
    env, stdio: 'inherit', serviceName: 'Conflab host',
  });
}

// A SIGTERM would only ask: the host catches it to shut down cleanly. This is for a host
// that no longer answers.
function forceKill(child) {
  try { process.kill(child.pid, 'SIGKILL'); } catch { child.kill(); }
}

// Opens the project in `folder`: in the window `into` (a restart), or in a new one.
// Resolves with { ok: true } or { ok: false, message } and never rejects. Opens of the same
// folder take turns, so a second one finds the first's window instead of starting another
// Conflab on the project.
function openProject(folder, into = null) {
  const key = folderKey(folder);
  const next = (opening.get(key) ?? Promise.resolve()).then(() => openNow(path.resolve(folder), into));
  opening.set(key, next);
  next.then(() => { if (opening.get(key) === next) opening.delete(key); });
  return next;
}

async function openNow(folder, into) {
  const key = folderKey(folder);
  const isOpen = (p) => p.win !== into && (keyOf(p.folder) === key || keyOf(p.root) === key);
  let open = [...projects.values()].find(isOpen);
  if (open) { focus(open.win); return { ok: true }; }
  await stopping.get(key);
  // A window for it may have opened while that host was stopping.
  open = [...projects.values()].find(isOpen);
  if (open) { focus(open.win); return { ok: true }; }

  const env = hostEnv(process.env, await pathValue);
  const host = startHost({
    fork: () => forkHost(folder, env), forceKill, onUpdateDismissed: (version) => updates.dismiss(version), onLook: (value) => look.choose(value),
    onAlert: (alert) => { const project = [...projects.values()].find((p) => p.host === host); if (project) alerts.show(project.win, alert); },
    chatgpt: signIn,
  });
  hosts.add(host);
  host.exited.then(() => hosts.delete(host));

  let info;
  try {
    info = await host.ready;
  } catch (err) {
    // One Conflab per project: when it already runs in a window of this app (opened through
    // another folder of the project), that window is shown. When it runs elsewhere (the conflab
    // command in a terminal), the message says so.
    const held = projectFor(projects.values(), refusedRoot(err), { except: into });
    if (held) { focus(held.win); return { ok: true }; }
    return { ok: false, message: `${path.basename(folder)}: ${err.message}` };
  }
  // The same project, opened through a folder inside it, is already in a window.
  const same = projectFor(projects.values(), info.root, { except: into });
  if (same || quitting || (into && into.isDestroyed())) {
    host.stop();
    if (same) focus(same.win);
    return { ok: true };
  }

  const win = into ?? createProjectWindow();
  const project = { win, host, folder, root: info.root, name: info.projectName, origin: originOf(info.url) };
  projects.set(win.id, project);
  host.showUpdate(updates.shown());
  win.setTitle(`Conflab · ${info.projectName}`);
  win.loadURL(info.url);
  focus(win);
  welcome?.close();
  remember(info.root);

  host.exited.then(({ expected, code, message }) => {
    if (expected || quitting || projects.get(win.id)?.host !== host) return;
    showStopped(project, message || `Conflab ended unexpectedly (exit code ${code ?? 'unknown'}).`);
  });
  return { ok: true };
}

// -> the folder, or null.
async function chooseFolder(title) {
  const parent = BrowserWindow.getFocusedWindow() ?? welcome ?? undefined;
  const options = { title, properties: ['openDirectory'] };
  const { canceled, filePaths } = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  return canceled || !filePaths[0] ? null : filePaths[0];
}

async function chooseAndOpen() {
  const folder = await chooseFolder('Open a project folder');
  return folder ? openProject(folder) : { ok: true };
}

// Opens the copy an invitation is for. Its page then asks about the session (public/app.js, showInvite).
async function openInvited(folder) {
  const found = await joining.choose(folder);
  if (!found.ok) return found;
  const opened = await openProject(found.root);
  if (!opened.ok) return opened;
  const project = () => projectFor(projects.values(), found.root);
  // Its window may show that Conflab stopped.
  if (project() && !project().host) await restart(project().win.id);
  project()?.host?.showInvite(found.session);
  return opened;
}

// For opens that did not start on the welcome window (the menu, --open): errors go there.
async function openOrExplain(start) {
  const result = await start();
  // While quitting, a welcome window would only flash up and go again.
  if (!result.ok && !quitting) showWelcome(result.message);
}

// ---- recent folders and the menu ---------------------------------------------------------

function remember(folder) {
  recent = addRecent(recent, folder);
  saveRecentList(recent).catch(() => {});
  buildMenu();
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate({
    platform: process.platform,
    packaged: app.isPackaged,
    recent,
    autoUpdates: updates.auto,
    alerts: alerts.on,
    actions: {
      openProject: () => openOrExplain(chooseAndOpen),
      openRecent: (folder) => openOrExplain(() => openProject(folder)),
      openExternal: (url) => shell.openExternal(url),
      setAutoUpdates: (on) => { updates.setAuto(on); updates.check(); },
      setAlerts: (on) => alerts.setOn(on),
    },
  })));
}

// ---- the welcome window's calls ----------------------------------------------------------

const fromWelcome = (event) => welcome !== null && event.sender === welcome.webContents;
const REFUSED = { ok: false, message: 'That folder cannot be opened.' };

ipcMain.handle('conflab:list-recent', async (event) => {
  if (!fromWelcome(event)) return [];
  // Re-read so folders that have gone are dropped: after any queued save is on disk, and
  // only if no folder was remembered while reading.
  await saveRecentList.idle();
  const before = recent;
  const loaded = await loadRecent(recentFile());
  if (recent === before) {
    recent = loaded;
    buildMenu(); // so Open Recent no longer lists folders that have gone
  }
  return recent;
});
ipcMain.handle('conflab:open-folder', (event) => (fromWelcome(event) ? chooseAndOpen() : REFUSED));
ipcMain.handle('conflab:open-recent', (event, folder) => (
  fromWelcome(event) && typeof folder === 'string' && folder !== '' ? openProject(folder) : REFUSED
));
ipcMain.handle('conflab:read-invite', (event, text) => (fromWelcome(event) ? joining.check(text) : REFUSED));
// folder: one of those the invitation is for; without one, the person chooses.
ipcMain.handle('conflab:join', async (event, folder) => {
  if (!fromWelcome(event) || (folder != null && !joining.offers(folder))) return REFUSED;
  const chosen = folder ?? await chooseFolder('Choose your copy of the project');
  return chosen ? openInvited(chosen) : { ok: true };
});
ipcMain.handle('conflab:copy-clone', async (event) => {
  const command = fromWelcome(event) ? joining.clone() : null;
  if (!command) return false;
  await clipboard.writeText(command);
  return true;
});
ipcMain.handle('conflab:check', (event) => (fromWelcome(event) ? checkThisComputer() : []));
// For these two the page sends a line's id, never a command or an address. -> whether it was done
ipcMain.handle('conflab:copy-command', async (event, id) => {
  const command = fromWelcome(event) ? fixOf(checked, id, 'command') : null;
  if (command === null) return false;
  await clipboard.writeText(command);
  return true;
});
ipcMain.handle('conflab:open-fix', async (event, id) => {
  const url = fromWelcome(event) ? fixOf(checked, id, 'url') : null;
  if (url === null || externalAction(url) !== 'browser') return false;
  await shell.openExternal(url);
  return true;
});

// For these two it sends the version its line names.
ipcMain.handle('conflab:open-update', async (event, version) => {
  const update = fromWelcome(event) ? updates.shown() : null;
  if (!update || version !== update.version || externalAction(update.url) !== 'browser') return false;
  await shell.openExternal(update.url);
  return true;
});
ipcMain.handle('conflab:dismiss-update', (event, version) => { if (fromWelcome(event)) updates.dismiss(version); });

// ---- lifetimes ---------------------------------------------------------------------------

// Quitting waits until every host has shut down (each stops Claude and saves first), and for a
// ChatGPT sign-in that is being renewed, ended or not saved yet, once: that wait has a limit. Only one
// that could not be saved is worth a word.
let signInDone = false;
app.on('before-quit', (event) => {
  quitting = true;
  if (hosts.size === 0 && (signInDone || !signIn?.busy)) return;
  event.preventDefault();
  for (const win of BrowserWindow.getAllWindows()) win.hide();
  Promise.all([...hosts].map((host) => host.stop()))
    .then(() => signIn?.idle())
    .then((saved) => (saved === false ? dialog.showMessageBox({ type: 'warning', ...NOT_SAVED }) : null))
    .finally(() => { signInDone = true; app.quit(); });
});

// Mac apps stay in the Dock with no window; elsewhere closing the last window quits.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) showWelcome();
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

nativeTheme.on('updated', () => {
  for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(background());
});

// A second start hands its --open folder and working folder over as data: Chromium may
// reorder the command line it passes on, and a relative folder is relative to the second
// start's working folder.
if (!app.requestSingleInstanceLock({ open: openArg(process.argv), cwd: process.cwd() })) {
  app.quit();
} else {
  app.on('second-instance', (_event, _argv, _workingDirectory, data) => {
    const folder = requestedFolder(data);
    if (folder) openOrExplain(() => openProject(folder));
    else if (BrowserWindow.getAllWindows().length) focus(BrowserWindow.getAllWindows()[0]);
    else showWelcome();
  });

  pathValue = resolvePath();
  // Not `await app.whenReady()` at the top level: Playwright (the smoke test) holds the
  // ready event back until this file has finished loading, so that would wait for ever.
  app.whenReady().then(async () => {
    // Nothing the page shows may use the camera, notifications (the app shows its own: lib/alerts.mjs) or anything else that asks.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    saveRecentList = savesInTurn(recentFile());
    recent = await loadRecent(recentFile());
    const load = (name) => import(pathToFileURL(path.join(CONFLAB_DIR, 'src', name)).href);
    const login = await load('chatgpt-login.mjs');
    chatgptHome = process.env.CONFLAB_USER_DATA ? path.join(app.getPath('userData'), 'chatgpt') : login.dataFolder();
    signIn = keepSignIn({
      login,
      folder: chatgptHome,
      safeStorage,
      openExternal: (url) => shell.openExternal(url),
    });
    updates = watchUpdates({
      file: path.join(app.getPath('userData'), 'updates.json'),
      current: app.getVersion(),
      packaged: app.isPackaged,
      release: await load('update.mjs'),
      onChange: updateChanged,
    });
    joining = invites({
      invite: await load('invite.mjs'),
      recent: () => recent,
      read: async (folder) => readCopy(folder, hostEnv(process.env, await pathValue)),
    });
    alerts = watchAlerts({ file: path.join(app.getPath('userData'), 'alerts.json'), Notification, dock: app.dock, focus });
    look = keepLook({ file: path.join(app.getPath('userData'), 'look.json'), nativeTheme });
    await Promise.all([updates.load(), alerts.load(), look.load()]);
    buildMenu();
    updates.check();

    const folder = openArg(process.argv);
    if (folder) openOrExplain(() => openProject(folder));
    else showWelcome();
  });
}
