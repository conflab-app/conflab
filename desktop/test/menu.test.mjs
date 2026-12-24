import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPO_URL, menuTemplate } from '../lib/menu.mjs';

function build(over = {}) {
  const calls = [];
  const actions = {
    openProject: () => calls.push(['openProject']),
    openRecent: (f) => calls.push(['openRecent', f]),
    openExternal: (u) => calls.push(['openExternal', u]),
    setAutoUpdates: (on) => calls.push(['setAutoUpdates', on]),
    setAlerts: (on) => calls.push(['setAlerts', on]),
  };
  return { calls, template: menuTemplate({ platform: 'darwin', packaged: true, recent: [], autoUpdates: true, actions, ...over }) };
}
const top = (template) => template.map((m) => m.label ?? m.role);
const sub = (template, name) => template.find((m) => (m.label ?? m.role) === name).submenu;
const roles = (items) => items.map((i) => i.role).filter(Boolean);

test('Mac: app menu first, then File, Edit, View, Window, Help', () => {
  assert.deepEqual(top(build().template), ['Conflab', 'File', 'editMenu', 'View', 'windowMenu', 'help']);
});

test('Windows: no app menu, and File ends with Quit', () => {
  const { template } = build({ platform: 'win32' });
  assert.deepEqual(top(template), ['File', 'editMenu', 'View', 'windowMenu', 'help']);
  assert.equal(sub(template, 'File').at(-1).role, 'quit');
  assert.ok(!roles(sub(build().template, 'File')).includes('quit'), 'on the Mac, Quit is in the app menu');
});

test('File: Open Project… on Cmd/Ctrl+O, and Close Window', () => {
  const { template, calls } = build();
  const file = sub(template, 'File');
  const open = file.find((i) => i.label === 'Open Project…');
  assert.equal(open.accelerator, 'CmdOrCtrl+O');
  open.click();
  assert.deepEqual(calls, [['openProject']]);
  assert.ok(roles(file).includes('close'));
});

test('File ▸ Open Recent lists the folders, newest first, and opens the one clicked', () => {
  const { template, calls } = build({ recent: ['/Users/karl/code/shop', '/Users/karl/code/blog'] });
  const items = sub(template, 'File').find((i) => i.label === 'Open Recent').submenu;
  assert.deepEqual(items.map((i) => i.label), ['shop  —  /Users/karl/code/shop', 'blog  —  /Users/karl/code/blog']);
  items[1].click();
  assert.deepEqual(calls, [['openRecent', '/Users/karl/code/blog']]);
});

test('File ▸ Open Recent with nothing to list shows one greyed-out line', () => {
  const items = sub(build().template, 'File').find((i) => i.label === 'Open Recent').submenu;
  assert.deepEqual(items, [{ label: 'No recent projects', enabled: false }]);
});

test('Edit is the standard menu, so copy and paste work', () => {
  assert.ok(build().template.some((m) => m.role === 'editMenu'));
});

test('View: reload, zoom, full screen; Developer Tools only when not packaged', () => {
  assert.deepEqual(roles(sub(build().template, 'View')), ['reload', 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']);
  assert.deepEqual(roles(sub(build({ packaged: false }).template, 'View')).at(-1), 'toggleDevTools');
});

test('Help ▸ Conflab on GitHub opens the repository in the browser', () => {
  const { template, calls } = build();
  const item = sub(template, 'help')[0];
  assert.equal(item.label, 'Conflab on GitHub');
  item.click();
  assert.deepEqual(calls, [['openExternal', REPO_URL]]);
  assert.equal(REPO_URL, 'https://github.com/conflab-app/conflab');
});

test('Mac: the app menu keeps its standard items', () => {
  assert.deepEqual(roles(sub(build().template, 'Conflab')), ['about', 'services', 'hide', 'hideOthers', 'unhide', 'quit']);
});

test('Check for updates automatically: in the app menu on a Mac, in Help elsewhere', () => {
  const find = (items) => items.find((i) => i.label === 'Check for updates automatically');
  for (const [platform, menu, other] of [['darwin', 'Conflab', 'help'], ['win32', 'help', 'File'], ['linux', 'help', 'File']]) {
    for (const autoUpdates of [true, false]) {
      const { template, calls } = build({ platform, autoUpdates });
      const item = find(sub(template, menu));
      assert.equal(item.type, 'checkbox');
      assert.equal(item.checked, autoUpdates);
      assert.equal(find(sub(template, other)), undefined);
      // Electron flips `checked` itself, then calls click with the item.
      item.click({ checked: !autoUpdates });
      assert.deepEqual(calls, [['setAutoUpdates', !autoUpdates]]);
    }
  }
});

test('Alert me when it is my turn: beside it, with its own tick', () => {
  for (const [platform, menu] of [['darwin', 'Conflab'], ['win32', 'help']]) {
    const { template, calls } = build({ platform, alerts: false });
    const item = sub(template, menu).find((i) => i.label === 'Alert me when it is my turn');
    assert.deepEqual([item.type, item.checked], ['checkbox', false]);
    item.click({ checked: true });
    assert.deepEqual(calls, [['setAlerts', true]]);
  }
});
