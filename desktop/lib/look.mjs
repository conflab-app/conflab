// Light or dark, as the person chose it on the page: for every window of the app, also after the next start.
// Without a choice, or once they choose what the computer has anyway, the app goes with the computer.
import fsp from 'node:fs/promises';
import { savesInTurn, writeJson } from './recent.mjs';

// file: where the choice is kept. nativeTheme: Electron's own; pages see it as prefers-color-scheme.
export function keepLook({ file, nativeTheme }) {
  const save = savesInTurn(file, writeJson);
  return {
    async load() {
      let look;
      try { look = JSON.parse(await fsp.readFile(file, 'utf8'))?.look; } catch { /* as the computer has it */ }
      if (look === 'light' || look === 'dark') nativeTheme.themeSource = look;
    },
    choose(look) {
      if (look !== 'light' && look !== 'dark') return;
      nativeTheme.themeSource = 'system';
      if (nativeTheme.shouldUseDarkColors !== (look === 'dark')) nativeTheme.themeSource = look;
      save({ look: nativeTheme.themeSource }).catch(() => {});
    },
  };
}
