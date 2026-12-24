// Installs Conflab on this Windows computer as a person would, but without questions, and removes it again.
// node test/windows/installer.mjs install | uninstall. check.mjs calls it.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.CONFLAB_CHECK_OUT;
const REPO = 'conflab-app/conflab';
const { version, build } = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'package.json'), 'utf8'));
const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const STATE = path.join(OUT, 'installed.json');
const { APPDATA, LOCALAPPDATA, USERPROFILE } = process.env;

const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const reg = (...args) => { try { return run('reg.exe', ['query', ...args]); } catch { return ''; } };
const valueOf = (text, name) => new RegExp(`^\\s+${name}\\s+REG_SZ\\s+(.+?)\\s*$`, 'm').exec(text)?.[1] ?? null;
// electron-builder's key for the program is its id, with or without braces.
const entry = () => [build.nsis.guid, `{${build.nsis.guid}}`].map((id) => reg(`${UNINSTALL}\\${id}`)).find(Boolean) ?? '';
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

// Where programs leave things: folders and keys, by their names.
const PLACES = [APPDATA, LOCALAPPDATA, path.join(LOCALAPPDATA, 'Programs'), path.join(USERPROFILE, 'Desktop'), path.join(APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')];
function look() {
  const files = PLACES.flatMap((d) => { try { return fs.readdirSync(d).map((n) => path.join(d, n)); } catch { return []; } });
  const keys = ['HKCU\\Software', UNINSTALL].flatMap((k) => reg(k).split(/\r?\n/).filter((l) => l.startsWith('HKEY')));
  return [...files, ...keys];
}
const short = (p) => p.replace(LOCALAPPDATA, '%LOCALAPPDATA%').replace(APPDATA, '%APPDATA%').replace(USERPROFILE, '%USERPROFILE%');

// The published installer, compared with the checksum in the release's text; or the one made on this computer.
function installer() {
  if (process.env.CONFLAB_INSTALLER !== 'published') {
    console.log('NOT THE PUBLISHED FILE: this installer was built on this computer from the checked-out code.');
    const dist = path.join(ROOT, 'desktop', 'dist');
    return path.join(dist, fs.readdirSync(dist).find((n) => /setup.*\.exe$/i.test(n)));
  }
  const name = `Conflab-Setup-${version}.exe`;
  const dir = fs.mkdtempSync(path.join(process.env.TEMP, 'conflab-installer-'));
  run('gh', ['release', 'download', `v${version}`, '--repo', REPO, '--pattern', name, '--dir', dir]);
  const notes = run('gh', ['release', 'view', `v${version}`, '--repo', REPO, '--json', 'body', '--jq', '.body']);
  const want = notes.split('\n').find((l) => l.includes(`\`${name}\``) && /[0-9a-f]{64}/.test(l))?.match(/[0-9a-f]{64}/)[0];
  const have = createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex');
  if (have !== want) throw new Error(`The checksum differs. In the release's text: ${want}. Of the file: ${have}.`);
  console.log(`The published ${name}; its checksum is the one in the release's text.`);
  return path.join(dir, name);
}

// The installed code beside the code here, whose tests run against it.
function differing(resources) {
  const read = (f) => { try { return fs.readFileSync(f, 'latin1').replaceAll('\r\n', '\n'); } catch { return null; } };
  return ['src', 'public'].flatMap((d) => fs.readdirSync(path.join(ROOT, d), { recursive: true }).map((n) => path.join(d, n)))
    .filter((f) => read(path.join(ROOT, f)) !== read(path.join(resources, 'conflab', f)));
}

async function install() {
  const file = installer();
  const before = look();
  // Without /S it is one click and a progress bar: this is the same without the bar.
  const { status, error } = spawnSync(file, ['/S'], { timeout: 5 * 60000 });
  if (status !== 0) throw new Error(`The installer ended with ${status ?? error}.`);
  const folder = valueOf(reg(`HKCU\\Software\\${build.nsis.guid}`), 'InstallLocation');
  if (!folder) throw new Error('The installer left no note of where it put Conflab.');
  const exe = path.join(folder, `${build.productName}.exe`);
  if (!fs.existsSync(exe)) throw new Error(`There is no ${short(exe)}.`);
  fs.writeFileSync(STATE, JSON.stringify({ exe, folder, before }));
  console.log(`installed: ${short(exe)}`);
  console.log(`in the list of programs: ${valueOf(entry(), 'DisplayName')} ${valueOf(entry(), 'DisplayVersion')}`);
  console.log(`new here:\n${look().filter((p) => !before.includes(p)).map((p) => `  ${short(p)}`).join('\n')}`);
  const other = differing(path.join(folder, 'resources'));
  console.log(other.length ? `NOT THE CODE CHECKED OUT HERE: ${other.join(', ')}` : 'the installed code is the code checked out here');
}

async function uninstall() {
  const { exe, folder, before } = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  const line = valueOf(entry(), 'QuietUninstallString');
  const [, program, rest] = /^"([^"]+)"\s*(.*)$/.exec(line ?? '') ?? [];
  if (!program) throw new Error(`No command for a silent removal is noted: ${line}`);
  console.log(`removing with: ${short(line)}`);
  spawnSync(program, rest.split(' ').filter(Boolean), { timeout: 2 * 60000 });
  // It goes on in a copy of itself, after the program that was started has ended.
  const end = Date.now() + 90000;
  while ((fs.existsSync(folder) || entry()) && Date.now() < end) await pause(500);
  const left = look().filter((p) => !before.includes(p));
  console.log(`LEFT BEHIND (new since before the install; other programs may have made some):\n${left.map((p) => `  ${short(p)}`).join('\n') || '  nothing'}`);
  for (const p of left.filter((q) => /conflab/i.test(q) && fs.existsSync(q) && fs.statSync(q).isDirectory())) {
    for (const f of fs.readdirSync(p, { recursive: true }).slice(0, 60)) console.log(`      ${path.join(path.basename(p), f)}`);
  }
  if (fs.existsSync(exe)) throw new Error('The program is still there.');
  if (entry()) throw new Error('Conflab is still in the list of programs.');
}

await { install, uninstall }[process.argv[2]]();
