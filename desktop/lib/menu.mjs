// The application menu as a plain template for Electron's Menu.buildFromTemplate().
// Kept apart from main.mjs so it can be checked without starting Electron.
import path from 'node:path';

export const REPO_URL = 'https://github.com/conflab-app/conflab';

// actions: { openProject(), openRecent(folder), openExternal(url), setAutoUpdates(on), setAlerts(on) }
export function menuTemplate({ platform = process.platform, packaged = false, recent = [], autoUpdates = true, alerts = true, actions }) {
  const mac = platform === 'darwin';
  const recentItems = recent.length
    ? recent.map((folder) => ({ label: `${path.basename(folder)}  —  ${folder}`, click: () => actions.openRecent(folder) }))
    : [{ label: 'No recent projects', enabled: false }];
  // Electron flips `checked` before it calls click.
  const updates = {
    label: 'Check for updates automatically', type: 'checkbox', checked: autoUpdates,
    click: (item) => actions.setAutoUpdates(item.checked),
  };
  const tell = {
    label: 'Alert me when it is my turn', type: 'checkbox', checked: alerts,
    click: (item) => actions.setAlerts(item.checked),
  };
  // The items of { role: 'appMenu' }, which cannot take one more
  // (electronjs.org/docs/latest/tutorial/application-menu).
  const appMenu = {
    label: 'Conflab',
    submenu: [
      { role: 'about' },
      updates,
      tell,
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  };

  return [
    ...(mac ? [appMenu] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: () => actions.openProject() },
        { label: 'Open Recent', submenu: recentItems },
        { type: 'separator' },
        { role: 'close' },
        ...(mac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
      ],
    },
    // Without the Edit roles, Cmd+C and Cmd+V do nothing in an Electron window on the Mac.
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(packaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }]),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Conflab on GitHub', click: () => actions.openExternal(REPO_URL) },
        ...(mac ? [] : [updates, tell]),
      ],
    },
  ];
}
