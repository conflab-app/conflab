// Runs Set aside or Bring back in a process of its own that ends itself, as with kill -9, before its step number `stop`:
// each change to the disk and each git command is one. Without `stop` it says how many there are; some are done side by
// side, so it can be one or two more or less the next time.
import { spawn } from 'node:child_process';

const RUN = `
import fs from 'node:fs';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
let n = 0;
const [root, what, stop, lib] = process.argv.slice(1);
const step = () => { if (++n === Number(stop)) { fs.writeSync(1, 'ended'); process.kill(process.pid, 'SIGKILL'); } };
for (const name of ['mkdir', 'writeFile', 'appendFile', 'rename', 'rm', 'rmdir', 'unlink', 'mkdtemp', 'copyFile', 'symlink', 'link', 'chmod', 'utimes', 'truncate']) {
  for (const [of, key] of [[fs.promises, name], [fs, name + 'Sync']]) {
    const real = of[key];
    if (real) of[key] = (...a) => { step(); return real(...a); };
  }
}
const { spawn } = child;
child.spawn = (...a) => { step(); return spawn(...a); };
syncBuiltinESMExports();
const { bringBack, setAside } = await import(lib);
await (what === 'aside' ? setAside(root, 'x', new Date('2026-12-22T10:00:00Z'), 'Jonas') : bringBack(root, 'x', 'Jonas'));
console.log(n);
`;
const LIB = new URL('../../src/codesync.mjs', import.meta.url).href;
export const alone = (root, what, stop) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['--input-type=module', '-e', RUN, root, what, String(stop), LIB], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (b) => { out += b; });
  p.on('close', () => resolve(out.trim()));
});
