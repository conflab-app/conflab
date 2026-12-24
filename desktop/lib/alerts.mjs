// Tells the person that they got control, or that someone asks for it, while they look at another
// program: the computer's own notification, and the Dock icon or the taskbar button moves, which also
// works where notifications are off (or, on a Mac, not allowed for an app without Apple's signature).
import fsp from 'node:fs/promises';
import { savesInTurn, writeJson } from './recent.mjs';

// file: where the choice is kept. Notification, dock: Electron's own. focus(win) brings a window up.
export function watchAlerts({ file, Notification, dock, platform = process.platform, focus }) {
  let on = true;
  const shown = new Set();   // one that nobody holds on to can lose its click
  const save = savesInTurn(file, writeJson);
  return {
    async load() {
      try { on = JSON.parse(await fsp.readFile(file, 'utf8'))?.on !== false; } catch { /* on, as at first */ }
    },
    get on() { return on; },
    setOn(value) { on = value === true; save({ on }).catch(() => {}); },
    show(win, { title, body }) {
      if (!on || win.isDestroyed() || win.isFocused()) return;
      if (platform === 'darwin') dock?.bounce('informational');
      else {
        win.flashFrame(true);
        win.once('focus', () => win.flashFrame(false));
      }
      if (!Notification.isSupported()) return;
      const note = new Notification({ title: String(title ?? ''), body: String(body ?? '') });
      const gone = () => shown.delete(note);
      shown.add(note);
      note.on('click', () => { gone(); if (!win.isDestroyed()) focus(win); });
      note.on('close', gone);
      note.on('failed', gone);
      note.show();
    },
  };
}
