// Conflab 0.3.0 as it was released, for the tests that an older Conflab still opens what a newer one
// writes. Its sources (src/ and public/session.js) are kept in one compressed file, so the test needs
// no tag, no history and no network: test/fixtures/conflab-0.3.0.json.br, a JSON object of path ->
// text. It was made, and can be made again, with `node test/helpers/old-conflab.mjs make`, from
// RELEASED. Never edit it: where the history is there, the test checks it against that commit.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

export const RELEASED = 'f3e05d73f005422b140e7f7d6f17439151f37e84';   // the tag v0.3.0
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, '..', 'fixtures', 'conflab-0.3.0.json.br');
const gitHere = (...args) => execFileSync('git', args, { cwd: here, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });

// The same files from the project's history, or null where that commit is not there (a download).
export function releasedFiles() {
  try {
    const names = gitHere('ls-tree', '-r', '--name-only', '--full-tree', RELEASED, 'src/', 'public/session.js').trim().split('\n');
    return Object.fromEntries(names.map((name) => [name, gitHere('show', `${RELEASED}:${name}`)]));
  } catch { return null; }
}

export const frozenFiles = () => JSON.parse(zlib.brotliDecompressSync(fs.readFileSync(FIXTURE)).toString('utf8'));

// -> { Engine, store } of 0.3.0, loaded from a temp folder of this process.
export async function loadOldConflab() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-0.3.0-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries({ ...frozenFiles(), 'package.json': '{ "type": "module" }\n' })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const load = (name) => import(pathToFileURL(path.join(dir, 'src', name)).href);
  return { Engine: (await load('engine.mjs')).Engine, store: await load('store.mjs') };
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === 'make') {
  const files = releasedFiles();
  if (!files) throw new Error(`The commit ${RELEASED} is not here.`);
  fs.writeFileSync(FIXTURE, zlib.brotliCompressSync(JSON.stringify(files), { params: { [zlib.constants.BROTLI_PARAM_LGWIN]: 24 } }));
}
