// Runs every desktop/test/*.test.mjs file with node's built-in test runner. These tests
// need neither Electron nor `npm install`. The Electron smoke test (smoke.e2e.mjs) is
// run on its own with `npm run test:smoke`.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => path.join(dir, f));
const { status } = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], {
  stdio: 'inherit', shell: false, windowsHide: true,
});
process.exit(status ?? 1);
