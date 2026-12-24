import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { keepLook } from '../lib/look.mjs';

const theme = (computerDark) => ({
  themeSource: 'system',
  get shouldUseDarkColors() { return this.themeSource === 'system' ? computerDark : this.themeSource === 'dark'; },
});

test('light or dark is kept for the next start; what the computer has anyway is no choice', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-look-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'look.json');
  const kept = async () => JSON.parse(await fsp.readFile(file, 'utf8').catch(() => '{}')).look;
  const saved = async (look) => { for (let i = 0; i < 100 && await kept() !== look; i += 1) await new Promise((r) => setTimeout(r, 20)); assert.equal(await kept(), look); };

  const first = theme(false);
  const look = keepLook({ file, nativeTheme: first });
  await look.load();
  assert.equal(first.themeSource, 'system');
  look.choose('dark');
  assert.equal(first.themeSource, 'dark');
  await saved('dark');

  const next = theme(false);
  await keepLook({ file, nativeTheme: next }).load();
  assert.equal(next.themeSource, 'dark');

  look.choose('light');
  assert.equal(first.themeSource, 'system', 'it goes with the computer again');
  await saved('system');
  look.choose('red');
  assert.equal(first.themeSource, 'system');

  await fsp.writeFile(file, '{"look":"red"');
  const damaged = theme(true);
  await keepLook({ file, nativeTheme: damaged }).load();
  assert.equal(damaged.themeSource, 'system');
});
