// Builds the desktop app from this code for the live test: node test/together/build.mjs
// The same program as the real one, not an installer. On a Mac it gets an id of its own, so that it
// is never taken for the owner's Conflab, and is a program for the background, which cannot come to the front.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { BUILT, DESKTOP, need } from './computer.mjs';

const cli = path.join(path.dirname(need.resolve('electron-builder/package.json')), 'cli.js');
const own = process.platform === 'darwin' ? ['--mac', 'dir', '-c.appId=io.github.conflab-app.together', '-c.mac.extendInfo.LSBackgroundOnly=true'] : ['--win', 'dir'];
execFileSync(process.execPath, [cli, ...own, `-c.directories.output=${path.relative(DESKTOP, BUILT)}`], { cwd: DESKTOP, stdio: 'inherit' });
