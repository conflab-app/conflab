import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { watchAlerts } from '../lib/alerts.mjs';

function world({ supported = true, platform = 'win32', file = '/nowhere/alerts.json' } = {}) {
  const said = [];
  class Notification extends EventEmitter {
    static isSupported() { return supported; }
    constructor(options) { super(); this.options = options; said.push(this); }
    show() { this.shown = true; }
  }
  const win = Object.assign(new EventEmitter(), { focused: false, flashes: [], isDestroyed: () => false, isFocused: () => win.focused, flashFrame: (on) => win.flashes.push(on) });
  const focused = [];
  const bounces = [];
  const alerts = watchAlerts({ file, Notification, platform, dock: { bounce: (kind) => bounces.push(kind) }, focus: (w) => focused.push(w) });
  return { said, win, focused, bounces, alerts };
}
const ALERT = { title: 'You have control', body: 'Sam passed it to you.' };

test('shown when the window is not in front; a click brings it up', () => {
  const w = world();
  w.alerts.show(w.win, ALERT);
  assert.deepEqual([w.said[0].options, w.said[0].shown, w.win.flashes], [ALERT, true, [true]]);
  w.said[0].emit('click');
  assert.deepEqual(w.focused, [w.win]);
  w.win.emit('focus');
  assert.deepEqual(w.win.flashes, [true, false]);
});

test('nothing while the person looks at the window, or has alerts off', () => {
  const w = world();
  w.win.focused = true;
  w.alerts.show(w.win, ALERT);
  w.win.focused = false;
  w.alerts.setOn(false);
  w.alerts.show(w.win, ALERT);
  assert.deepEqual([w.said, w.win.flashes], [[], []]);
});

test('Mac: the Dock icon moves, also where a notification is refused', () => {
  const w = world({ platform: 'darwin' });
  w.alerts.show(w.win, ALERT);
  w.said[0].emit('failed', {}, 'not signed');
  assert.deepEqual([w.bounces, w.win.flashes], [['informational'], []]);
  const none = world({ platform: 'darwin', supported: false });
  none.alerts.show(none.win, ALERT);
  assert.deepEqual([none.bounces.length, none.said.length], [1, 0]);
});

test('the choice is kept; a damaged file means on', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-alerts-'));
  try {
    const file = path.join(dir, 'alerts.json');
    const { alerts } = world({ file });
    await alerts.load();
    assert.equal(alerts.on, true);
    alerts.setOn(false);
    for (let i = 0; i < 100 && !await fsp.stat(file).catch(() => null); i++) await new Promise((r) => { setTimeout(r, 20); });
    const again = world({ file }).alerts;
    await again.load();
    assert.equal(again.on, false);
    await fsp.writeFile(file, '{');
    const damaged = world({ file }).alerts;
    await damaged.load();
    assert.equal(damaged.on, true);
  } finally { await fsp.rm(dir, { recursive: true, force: true }); }
});
