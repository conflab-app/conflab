#!/usr/bin/env node
// The conflab command: start the engine for the git project in this folder and serve its page.
import { spawn } from 'node:child_process';
import { checkComputer } from '../src/check.mjs';
import { ConflabError } from '../src/errors.mjs';
import { launch } from '../src/launch.mjs';

const USAGE = `Usage: conflab [--name <name>] [--port <n>] [--no-open]
       conflab --check

Run it inside a clone of the shared git project.

  --name <name>  the name others see (default: git config user.name); also --name=<name>
  --port <n>     the first port to try on 127.0.0.1 (default: 4747); also --port=<n>
  --no-open      do not open the browser; just print the link
  --check        say whether this computer is ready for Conflab, then exit
  --help         show this help
`;

// Writes, then exits once the text has reached the pipe (pipes are asynchronous on macOS).
function exit(code, text = '', stream = process.stderr) {
  if (!text) process.exit(code);
  stream.write(text, () => process.exit(code));
}

function parseArgs(argv) {
  const opts = { name: null, port: 4747, open: true, help: false, check: false };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let v;
    // --name=Karl and --port=5000 mean the same as --name Karl and --port 5000.
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 0) { v = a.slice(eq + 1); a = a.slice(0, eq); }
    if (v !== undefined && a !== '--name' && a !== '--port') return null;
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--check') opts.check = true;
    else if (a === '--no-open') opts.open = false;
    else if (a === '--name' || a === '--port') {
      if (v === undefined) {
        v = argv[++i];
        if (v === undefined || v.startsWith('--')) return null;
      }
      if (a === '--name') {
        if (!v.trim()) return null;
        opts.name = v;
      } else {
        if (!/^\d{1,5}$/.test(v) || Number(v) > 65535) return null;
        opts.port = Number(v);
      }
    } else return null;
  }
  return opts;
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { shell: false, windowsHide: true, stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Not being able to open a browser is fine: the link is printed.
  }
}

// Exits with 0 when everything is ready, 1 when something is not. Works in any folder.
async function check() {
  const off = new AbortController();
  // Claude runs in its own process group, so Ctrl+C reaches it only through this.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { off.abort(); process.exit(1); });
  const lines = await checkComputer({ signal: off.signal });
  const mark = (ok) => (ok === null ? '-' : ok ? '✓' : '!');
  const fix = (f) => (f.command ? `Run this in a terminal and follow the steps: ${f.command}` : `Install it from ${f.url}`);
  const text = lines.map((l) => `${mark(l.ok)} ${l.text}\n${l.fix ? `  ${fix(l.fix)}\n` : ''}`).join('');
  exit(lines.every((l) => l.ok) ? 0 : 1, text, process.stdout);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) return exit(2, USAGE);
  if (opts.help) return exit(0, USAGE, process.stdout);
  if (opts.check) return check();

  let conflab;
  try {
    conflab = await launch({ cwd: process.cwd(), name: opts.name, port: opts.port });
  } catch (err) {
    if (err instanceof ConflabError) return exit(1, `Conflab: ${err.message}\n`);
    return exit(1, `Conflab: something went wrong while starting.\n${err?.stack ?? err}\n`);
  }

  // Claude runs in its own process group on POSIX, so nothing but this reaches it when
  // Conflab goes: Ctrl+C, a kill, the terminal window closing (SIGHUP), Ctrl+Break on
  // Windows, and a crash in Conflab itself all stop the run before Conflab exits.
  let stopping = false;
  const shutdown = async (code = 0) => {
    if (stopping) return exit(1); // a second Ctrl+C: leave at once
    stopping = true;
    try { process.stdout.write('Stopping Conflab…\n'); } catch { /* the terminal may be gone */ }
    await conflab.stop();
    exit(code);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])]) {
    process.on(signal, () => shutdown(0));
  }
  const crash = (err) => {
    try { process.stderr.write(`Conflab: something went wrong and it has to stop.\n${err?.stack ?? err}\n`); } catch { /* ignore */ }
    if (stopping) return exit(1);
    shutdown(1);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);

  // Announce only once the handlers above are in place: a signal sent as soon as the
  // link appears (a test, or a quick Ctrl+C) must already be caught.
  process.stdout.write(`Conflab is running for ${conflab.projectName}.\nOpen ${conflab.url}\nPress Ctrl+C to stop.\n`);
  if (opts.open) openBrowser(conflab.url);
}

main();
