// Loaded before the stand-in Claude (NODE_OPTIONS=--import): it does not go on until the file
// SLOW_START_RELEASE exists, as a Claude that is slow to start on a busy machine. Its sign-in
// check (claude auth status) is not held.
import fs from 'node:fs';

const release = process.env.SLOW_START_RELEASE;
if (release && !process.argv.includes('auth')) {
  while (!fs.existsSync(release)) await new Promise((r) => setTimeout(r, 20));
}
