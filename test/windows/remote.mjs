// The suite on a Windows computer that is thrown away, started from here over ssh:
//
//   node test/windows/remote.mjs name@host --key FILE --known-hosts FILE [--out FOLDER]
//
// Sends the last commit, starts check.mjs there and brings its folder back every 20 seconds, so that a computer
// that ends early leaves what was done until then in FOLDER (windows-check/). For a computer whose ssh gives
// PowerShell and takes no command, with sftp, as CircleCI's. Everything there goes into C:\conflab-check.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const [address, ...rest] = process.argv.slice(2);
const option = (name, otherwise) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : otherwise);
const key = option('--key');
const hosts = option('--known-hosts');
if (!/^[\w.-]+@[\w.-]+$/.test(address ?? '') || !key || !hosts) {
  console.error('node test/windows/remote.mjs name@host --key FILE --known-hosts FILE [--out FOLDER]');
  process.exit(2);
}
const out = path.resolve(option('--out', 'windows-check'));
const EVERY = Number(process.env.CONFLAB_REMOTE_EVERY_MS ?? 20000);
const LIMIT = 45 * 60000;
const THERE = '/C:/conflab-check';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-remote-'));
const OPTIONS = ['-F', '/dev/null', '-i', key, '-o', 'IdentitiesOnly=yes', '-o', `UserKnownHostsFile=${hosts}`, '-o', 'StrictHostKeyChecking=accept-new',
  '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=10'];
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

// -> whether it ended well, and what it said. An ssh whose computer has gone can wait for ever.
function run(program, args, input, { wait = 0, limit = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let said = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { said += d; });
    child.stdin.on('error', () => {});
    child.stdin.write(input);
    // PowerShell drops what it has not read when its input ends.
    setTimeout(() => child.stdin.end(), wait);
    const timer = setTimeout(() => child.kill('SIGKILL'), limit);
    const end = (ok) => { clearTimeout(timer); resolve({ ok, said }); };
    child.once('error', (err) => { said += err.message; end(false); });
    child.once('close', (code) => end(code === 0));
  });
}
const sftp = (lines) => run('sftp', ['-b', '-', ...OPTIONS, address], `${lines.join('\n')}\n`);

const START = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$node = 'C:\\node-v22.24.0-win-x64'
if (-not (Test-Path "$node\\node.exe")) {
  [Net.ServicePointManager]::SecurityProtocol = 'Tls12'
  Invoke-WebRequest -UseBasicParsing https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip -OutFile C:\\node.zip
  if ((Get-FileHash C:\\node.zip -Algorithm SHA256).Hash -ne '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366') { throw 'Not the Node that was asked for.' }
  Expand-Archive C:\\node.zip C:\\
}
$env:Path = "$node;$env:Path"
$env:CONFLAB_CHECK_OUT = 'C:\\conflab-check\\out'
New-Item -ItemType Directory -Force C:\\conflab-check\\code | Out-Null
tar.exe -xf C:\\conflab-check\\code.tar -C C:\\conflab-check\\code
Set-Location C:\\conflab-check\\code
$ErrorActionPreference = 'Continue'
cmd.exe /c "node test\\windows\\check.mjs tests > C:\\conflab-check\\out\\console.txt 2>&1"
Set-Content C:\\conflab-check\\out\\finished.txt $LASTEXITCODE
`;

const tar = path.join(work, 'code.tar');
const start = path.join(work, 'start.ps1');
execFileSync('git', ['archive', '-o', tar, 'HEAD'], { cwd: ROOT });
fs.writeFileSync(start, START.replaceAll('\n', '\r\n'));
const sent = await sftp([`-mkdir ${THERE}`, `-mkdir ${THERE}/out`, `put "${tar}" ${THERE}/code.tar`, `put "${start}" ${THERE}/start.ps1`]);
if (!sent.ok) {
  console.error(`Not sent:\n${sent.said}`);
  process.exit(1);
}
// A window of its own process: it goes on when this connection ends.
const begun = await run('ssh', ['-T', ...OPTIONS, address], [
  "Start-Process cmd.exe -WindowStyle Hidden -ArgumentList '/c powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\conflab-check\\start.ps1 > C:\\conflab-check\\out\\start.txt 2>&1 & if not exist C:\\conflab-check\\out\\finished.txt echo 1 > C:\\conflab-check\\out\\finished.txt'",
  "'start' + 'ed'", 'exit', ''].join('\r\n'), { wait: 5000, limit: 60000 });
if (!/^started\s*$/m.test(begun.said)) {
  console.error(`Not started:\n${begun.said}`);
  process.exit(1);
}
console.log(`Started. What is done comes to ${out}`);

const began = Date.now();
let lost = 0;
let last = '';
let code = null;
while (code === null && lost < 4 && Date.now() - began < LIMIT) {
  await pause(EVERY);
  // Into a folder of its own first: a line that breaks in the middle spoils nothing brought before.
  const fresh = fs.mkdtempSync(path.join(work, 'got-'));
  // A file that cannot be read just now is left for the next time; the second line tells whether the computer is there.
  const got = await sftp([`-get -r ${THERE}/out "${fresh}/out"`, `ls ${THERE}`]);
  if (got.ok && fs.existsSync(path.join(fresh, 'out'))) {
    lost = 0;
    fs.cpSync(path.join(fresh, 'out'), out, { recursive: true });
    const read = (name) => { try { return fs.readFileSync(path.join(out, name), 'utf8'); } catch { return ''; } };
    const now = read('result.txt').split('\n')[0];
    if (now !== last) console.log(last = now);
    if (fs.existsSync(path.join(fresh, 'out', 'finished.txt'))) code = Number.parseInt(read('finished.txt'), 10);
  } else lost += 1;
  fs.rmSync(fresh, { recursive: true, force: true });
}
fs.rmSync(work, { recursive: true, force: true });
console.log(code === null ? `${lost ? 'The computer does not answer any more' : 'Out of time'}. ${out} has what was done until then.` : `Finished, code ${code}: ${path.join(out, 'result.txt')}`);
process.exit(code === 0 ? 0 : 1);
