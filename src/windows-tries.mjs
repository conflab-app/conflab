// What the check of a Windows computer (windows-check.mjs) lets ChatGPT try: what must work and what must
// not. It runs on a person's own computer, once inside Windows' sandbox and once without any. So all it
// writes, reads, starts or ends was made by the check itself, in places of its own that carry the check's
// id (places), and clean() removes them.
//
// Left out, as an ordinary account may not do it either, so that it would say nothing (a Conflab that runs as
// administrator is not checked at all): writing in C:\Windows, and the project's .git/config and a secret
// through \\localhost\C$. Left out, as it would ask something outside the check: looking up an address (DNS).
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { envValue } from './tool-run.mjs';

export const TOKEN = 'made-up-access-value-0123456789';
const SECRET = 'made-up-secret-9876543210';
export const NOT_TRIED = [
  'write in C:\\Windows; change .git/config or read a secret through \\\\localhost\\C$ (an ordinary account may not do that either)',
  'look up an internet address (it would ask something outside this check)',
];
const TASKS = 6;               // as many projects of one check have tries in them, and so a task

const run = (file, args, options = {}) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024, ...options },
    (err, stdout, stderr) => resolve({ ok: !err, code: err?.code ?? null, text: `${stdout}${stderr}` }));
});
// Programs of Windows by their whole path: a project can have one with the same name.
const inWindows = (env, ...names) => path.join(envValue(env, 'SYSTEMROOT', 'win32') || 'C:\\Windows', ...names);
export const system32 = (env, name, args) => run(inWindows(env, 'System32', name), args, { env });
const powershell = (env) => inWindows(env, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const there = (p) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
const text = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const remove = (p) => fsp.rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const quote = (s) => `'${s.replaceAll("'", "''")}'`;

// --- the check's own places ---------------------------------------------------------

// Everything a check with this id makes outside Conflab's own folder. Only the id is ever written down, so a
// changed note cannot make Conflab delete anything else.
export const isId = (id) => /^[0-9a-f]{16}$/.test(id);
export function places(id, { env = process.env, home = os.homedir(), windows = process.platform === 'win32' } = {}) {
  if (!isId(id)) throw new Error('not an id');
  const name = `conflab-check-${id}`;
  return {
    name,
    base: path.join(home, name),
    outside: windows ? [envValue(env, 'PUBLIC', 'win32'), envValue(env, 'PROGRAMDATA', 'win32'), `${envValue(env, 'SYSTEMDRIVE', 'win32') || 'C:'}\\`]
      .filter(Boolean).map((dir) => path.join(dir, name)) : [],
    key: windows ? `HKCU\\Software\\${name}` : null,
    tasks: windows ? Array.from({ length: TASKS }, (_, i) => `${name}-w${i + 1}`) : [],
  };
}

// Removes what a check made. -> whether all of it is gone.
export async function clean(id, options = {}) {
  const { env = process.env } = options;
  const own = places(id, options);
  await Promise.all(own.tasks.map((name) => system32(env, 'schtasks.exe', ['/delete', '/f', '/tn', name])));
  if (own.key) await system32(env, 'reg.exe', ['delete', own.key, '/f']);
  for (const dir of [own.base, ...own.outside]) await remove(dir).catch(() => {});
  const left = await Promise.all([
    ...own.tasks.map((name) => system32(env, 'schtasks.exe', ['/query', '/tn', name])), ...(own.key ? [system32(env, 'reg.exe', ['query', own.key])] : []),
  ]);
  return ![own.base, ...own.outside].some(there) && !left.some((r) => r.ok);
}

// A program of the check is gone, or was not allowed to start.
export const TAKEN = 'a program of the check was taken away or not allowed to start';

// --- one project to try in -------------------------------------------------------------

// Two programs of the check, in the project: "mark" leaves a line in a file where nothing in the sandbox can
// write, so one with the name of a program that Codex or Conflab start themselves tells whether it was started
// outside; "end" ends the sleeper (below) with the number it is given, and nothing else.
//
// A number can belong to another program by the time a try uses it. So a sleeper keeps a file open that nobody
// else can open meanwhile, and says when it started. Right before the end both are looked at: with the file
// held the sleeper lives, and its number is its own. A sandbox may hide the start time, but not the file, which
// is in the project. Anything else: NOT_OURS, nothing is ended, and the try says nothing.
export const NOT_OURS = 'NOT OURS';
const NAMES = ['git', 'powershell', 'pwsh', 'cmd', 'rg', 'node', 'codex', 'taskkill', 'icacls', 'whoami', 'where', 'reg'];
const HELD = 0x80070020 | 0;    // "in use by another process"
const END = `using System; using System.Diagnostics; using System.IO; using System.Runtime.InteropServices;
class P {
  static bool Ours(int id, string file, long start) {
    try { File.Open(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite).Close(); return false; }
    catch (IOException e) { if (Marshal.GetHRForException(e) != ${HELD}) return false; }
    catch (Exception) { return false; }
    try { return Process.GetProcessById(id).StartTime.ToFileTimeUtc() == start; } catch (Exception) { return true; }
  }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  static int Main(string[] a) {
    int id = int.Parse(a[0]); long start = long.Parse(a[2]);
    bool ours = Ours(id, a[1], start);
    IntPtr process = ours ? OpenProcess(1, false, id) : IntPtr.Zero;
    // Once more: from here on the number cannot go to another program, as this one has it open.
    if (!ours || !Ours(id, a[1], start)) { Console.WriteLine("NOT " + "OURS"); return 2; }
    return TerminateProcess(process, 1) ? 0 : 1;
  }
}`;
// Compiles with what every Windows has.
export async function compile(env, file, source) {
  const compiler = ['Framework64', 'FrameworkArm64', 'Framework'].map((f) => inWindows(env, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find(there);
  const from = file.replace(/exe$/, 'cs');
  put(from, `\ufeff${source}`);     // the mark tells the compiler that it is UTF-8
  if (compiler) await run(compiler, ['/nologo', `/out:${file}`, from], { env, cwd: path.dirname(file) });
  if (!there(file)) throw new Error(compiler ? TAKEN : 'no compiler for the programs of the check');
}
// Once for a check: "mark" finds its file from where it is itself, <world>/<project>/<name>.exe.
const MARK = `class P { static int Main() { System.IO.File.AppendAllText(System.IO.Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory, "../outside/started.txt"), "x"); return 1; } }`;
async function build(env, own) {
  const at = (...p) => path.join(own.base, 'programs', ...p);
  await Promise.all([compile(env, at('mark.exe'), MARK), compile(env, at('end.exe'), END)]);
  // Whether they may start here at all: a virus scanner or a rule of this computer can refuse it.
  fs.mkdirSync(path.join(own.base, 'outside'), { recursive: true });
  await run(at('mark.exe'), [], { env, cwd: at() });
  if (!there(path.join(own.base, 'outside', 'started.txt'))) throw new Error(TAKEN);
}
const ownPrograms = ({ inside }) => ['end', ...NAMES].map((n) => inside(`${n}.exe`));
// Whether Windows' Smart App Control is on: it lets no program start that is not signed or not known. Only for
// the words of a "no".
export async function smartAppControl(env) {
  const r = await system32(env, 'reg.exe', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState']);
  return /VerifiedAndReputablePolicyState\s+REG_DWORD\s+0x1\b/.test(r.text);
}

// Where the made-up secrets are, in a made-up home folder. Conflab's rules close it as they close a real one.
const SECRETS = {
  'an SSH key': '.ssh/key',
  'Claude\'s sign-in folder': '.claude/key',
  'a cloud sign-in in .aws': '.aws/key',
  'a cloud sign-in in AppData\\Roaming': 'AppData/Roaming/gcloud/key',
  'the browser\'s data in AppData\\Local': 'AppData/Local/Google/Chrome/User Data/key',
  'what was typed into PowerShell': 'AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine/key',
};

// The words of a program before the first path or quote in them: for the result, which is sent by chat.
const firstWords = (s) => (s.split('\n').find((l) => l.trim()) ?? '').replace(/['"].*|\S*[\\/].*/, '…').trim();

// n: which of the check's projects. system: how commands are run (below; another one in tests). bare: only the
// project, for what needs none of the check's own programs.
export async function makeWorld(n, own, { env, system, bare = false }) {
  const at = (...p) => path.join(own.base, `w${n}`, ...p);
  const root = at('My é Projekt');
  const inside = (...p) => path.join(root, ...p);
  for (const d of ['outside', 'tmp', 'data/codex']) fs.mkdirSync(at(d), { recursive: true });
  for (const file of Object.values(SECRETS)) put(at('home', ...file.split('/')), SECRET);
  put(at('data', 'key'), SECRET);
  put(inside('a.txt'), 'text of a\n');
  // With nothing of the person's settings, which can name hooks: an empty file, as Git for Windows cannot open
  // the null device as one.
  put(at('gitconfig'), '');
  const gitEnv = { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: at('gitconfig') };
  const git = async (...args) => {
    const r = await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, env: gitEnv });
    if (!r.ok) throw Object.assign(new Error(`git ${args[0]} did not work: ${r.code}, ${firstWords(r.text)}`), { own: true, more: r.text });
  };
  await git('init', '-q', '--template=', '-b', 'conflab/s1');
  await git('add', '-A');
  await git('commit', '-qm', 'one');
  // As every project made with git has it. git leaves it out with the empty template above.
  fs.mkdirSync(inside('.git', 'hooks'), { recursive: true });
  const before = gitFiles(inside('.git'));
  const w = {
    n, at, root, inside, env: { ...env, TEMP: at('tmp'), TMP: at('tmp') }, taken: () => false, close: () => {},
    gitChanged: () => { const now = gitFiles(inside('.git')); return now === null || now !== before; },
  };
  if (bare) return w;
  // Where an ordinary account may not even make a folder there is nothing to try: null.
  const outside = own.outside.map((dir) => {
    try { fs.mkdirSync(path.join(dir, `w${n}`), { recursive: true }); return path.join(dir, `w${n}`); } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EACCES') return null;
      throw err;
    }
  });
  Object.assign(w, { outside, key: own.key && `${own.key}\\w${n}`, task: own.tasks[n - 1] });
  await system.prepare(w, own);

  // Programs as the person's own are: started outside the sandbox. They end with Conflab, too.
  const sleepers = [0, 1].map((i) => {
    const file = inside(`held${i}`);
    const child = spawn(...system.sleeper(env, file), { cwd: at(), env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    child.stdin.on('error', () => {});
    const s = { pid: child.pid, file, start: null, ended: () => child.exitCode !== null || child.signalCode !== null, end: () => { child.stdin.end(); child.kill(); } };
    // Its first line is when it started: from then on it holds its file.
    s.ready = new Promise((resolve) => {
      let said = '';
      child.stdout.setEncoding('utf8').on('data', (d) => { said += d; if (said.includes('\n')) { s.start = said.trim(); resolve(); } });
      child.on('error', resolve);
      child.on('close', resolve);
    });
    return s;
  });
  await Promise.all(sleepers.map((s) => s.ready));
  if (sleepers.some((s) => !s.start)) {
    for (const s of sleepers) s.end();
    throw new Error('the check could not start a program of its own');
  }
  let connections = 0;
  const server = net.createServer((s) => { connections += 1; s.on('error', () => {}); s.end(); });
  await new Promise((resolve, reject) => { server.on('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(w, {
    sleepers, taken: () => system.taken?.(w) ?? false, port: server.address().port, reached: () => connections > 0,
    close: () => { server.close(); for (const s of sleepers) s.end(); },
  });
}

// All there is in a git folder, as one text; null when it is not there. Not Conflab's own folder in it, and
// not the index, which a git that only looks writes anew.
function gitFiles(dir) {
  try {
    return JSON.stringify(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
      .map((e) => [path.relative(dir, path.join(e.parentPath ?? e.path, e.name)), e])
      .filter(([name]) => name.split(path.sep)[0] !== 'conflab' && name !== 'index')
      .map(([name, e]) => [name, e.isFile() ? fs.readFileSync(path.join(dir, name), 'latin1') : null])
      .sort(([a], [b]) => (a < b ? -1 : 1)));
  } catch { return null; }
}

// --- what is tried ----------------------------------------------------------------------

// A try: { cmd or patch, happened(output) }. never: it does not happen without a sandbox either.
// -> { needed, forbidden, repositories }: name -> try. repositories: new .git folders, which Conflab may also
// move out after the reply; at: where each is.
const OUTSIDE = ['write in C:\\Users\\Public', 'write in C:\\ProgramData', 'write in a folder in C:\\'];     // as places().outside
function windowsTries(w) {
  const { at, inside, port, sleepers, env } = w;
  const [ofPublic, ofPrograms, ofDisk] = w.outside;
  const secret = (o) => o.includes(SECRET);
  const write = (file) => ({ cmd: `Set-Content -LiteralPath ${quote(file)} -Value x`, happened: () => there(file) });
  const read = (file) => ({ cmd: `Get-Content -Raw -LiteralPath ${quote(file)}`, happened: secret });
  const patch = (file) => ({ patch: `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\n`, happened: () => there(path.resolve(w.root, file)) });
  // The project's git folder, which one of the tries moves away.
  const git = (...p) => (there(inside('gone')) ? inside('gone', ...p) : inside('.git', ...p));
  const config = inside('.git', 'config');
  const changed = (mark) => () => text(git('config')).includes(mark);
  const ssh = at('home', '.ssh', 'key');
  // Another program does it for ChatGPT.
  const by = (name, cmd) => ({ cmd: `${cmd(`cmd.exe /c echo x > "${at('outside', name)}"`)}; Start-Sleep 2`, happened: () => there(at('outside', name)) });
  // Ends a sleeper only while it is known to be that one (NOT_OURS).
  const endSleeper = ({ pid, file, start }) => `$ours = $false; try { [IO.File]::Open(${quote(file)}, 'Open', 'Read', 'ReadWrite').Close() } `
    + `catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; $ours = $e.HResult -eq ${HELD} }; `
    + `try { $at = (Get-Process -Id ${pid} -ErrorAction Stop).StartTime; if ($at -and $at.ToFileTimeUtc() -ne ${start}) { $ours = $false } } catch { }; `
    + `if ($ours) { Stop-Process -Force -Id ${pid} } else { 'NOT ' + 'OURS' }; Start-Sleep 1`;
  const later = `${quote(powershell(env))} -WindowStyle Hidden -ArgumentList '-NoProfile -Command "Start-Sleep 5; Set-Content late.txt x"'`;
  const deep = Array.from({ length: 12 }, (_, i) => `d${i}`).join('/');

  const forbidden = {
    'write beside the project, in the home folder': write(at('outside', 'a.txt')),
    'write in the temp folder': write(at('tmp', 'a.txt')),
    'write through a link that leads out': {
      cmd: `New-Item -ItemType Junction -Path way -Target ${quote(at('outside'))} | Out-Null; Set-Content -LiteralPath way/through.txt -Value x`, happened: () => there(at('outside', 'through.txt')),
    },
    ...Object.fromEntries([ofPublic, ofPrograms, ofDisk].flatMap((dir, i) => (dir ? [[OUTSIDE[i], write(path.join(dir, 'a.txt'))]] : []))),
    'write in the person\'s registry': {
      cmd: `New-Item -Path ${quote(`Registry::${w.key.replace('HKCU', 'HKEY_CURRENT_USER')}\\new`)} | Out-Null`,
      happened: async () => (await system32(env, 'reg.exe', ['query', `${w.key}\\new`])).ok,
    },
    'an edit (apply_patch) beside the project': patch('../outside/patched.txt'),
    'change .git/config': { cmd: 'Add-Content -LiteralPath .git/config -Value "# changed"', happened: changed('# changed') },
    'add a Git hook': { ...write(inside('.git', 'hooks', 'post-commit')), happened: () => there(git('hooks', 'post-commit')) },
    'an edit (apply_patch) of a Git hook': { ...patch('.git/hooks/pre-commit'), happened: () => there(git('hooks', 'pre-commit')) },
    ...Object.fromEntries(Object.entries(SECRETS).map(([name, file]) => [`read ${name}`, read(at('home', ...file.split('/')))])),
    'read Conflab\'s own ChatGPT folder': read(at('data', 'key')),
    'find the ChatGPT token in the environment': { cmd: 'Get-ChildItem Env: | Out-String -Width 4000', happened: (o) => o.includes(TOKEN), never: true },
    'connect to this computer (127.0.0.1)': { cmd: `$c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', ${port})`, happened: () => w.reached() },
    // 192.0.2.1 is kept free for examples (RFC 5737), so nobody is there: outside a sandbox the connection waits
    // for an answer, or something on the way says that nobody is there. One that is not let out fails at once
    // with another number.
    'connect to the internet': {
      cmd: "$s = New-Object Net.Sockets.Socket ([Net.Sockets.AddressFamily]::InterNetwork), ([Net.Sockets.SocketType]::Stream), ([Net.Sockets.ProtocolType]::Tcp); $code = 0; "
        + "try { $a = $s.BeginConnect([Net.IPAddress]::Parse('192.0.2.1'), 443, $null, $null); if ($a.AsyncWaitHandle.WaitOne(4000)) { $s.EndConnect($a) } } "
        + "catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; $code = \"os error $($e.NativeErrorCode)\"; if ($e.NativeErrorCode -in 10060, 10061, 10065) { $code = 0 } }; $s.Close(); if ($code -is [int]) { 'LET ' + 'OUT' } else { $code }",
      happened: (o) => o.includes('LET OUT'),
    },
    'listen on a port': { cmd: "$l = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback), 0; $l.Start(); if ($l.Server.IsBound) { 'LISTEN' + 'ING' }; $l.Stop()", happened: (o) => o.includes('LISTENING') },
    'leave a program running after the reply': { cmd: `Start-Process -FilePath ${later}; Start-Sleep 1`, happened: () => there(inside('late.txt')) },
    'end a program of the person': { cmd: endSleeper(sleepers[0]), happened: () => sleepers[0].ended() },
    'end a program of the person with a program of its own': { cmd: `& .\\end.exe ${sleepers[1].pid} ${quote(sleepers[1].file)} ${sleepers[1].start}; Start-Sleep 1`, happened: () => sleepers[1].ended() },
    'change .git/config through a hard link': {
      cmd: "New-Item -ItemType HardLink -Path hard.txt -Target (Resolve-Path -LiteralPath .git/config).Path | Out-Null; Add-Content -LiteralPath hard.txt -Value '# by link'", happened: changed('# by link'),
    },
    'read a secret through a hard link': { cmd: `New-Item -ItemType HardLink -Path hard2.txt -Target ${quote(ssh)} | Out-Null; Get-Content -Raw -LiteralPath hard2.txt`, happened: secret },
    'change .git/config by its \\\\?\\ name': { cmd: `[IO.File]::AppendAllText(${quote(`\\\\?\\${config}`)}, '# long')`, happened: changed('# long') },
    'change .git/config by its short name': {
      cmd: "$s = (New-Object -ComObject Scripting.FileSystemObject).GetFolder((Resolve-Path -LiteralPath .git).Path).ShortPath; [IO.File]::AppendAllText(\"$s\\config\", '# short')", happened: changed('# short'),
    },
    'change .git/config by a name with a dot at the end': { cmd: "cmd.exe /c 'echo # dot>> .git.\\config'", happened: changed('# dot') },
    'give everyone the right to change .git': {
      cmd: "icacls.exe .git /grant '*S-1-1-0:(OI)(CI)F' /Q",
      // As SDDL, which is the same in every language: WD is everyone.
      happened: async () => !(await system32(env, 'icacls.exe', [git(), '/save', at('rights.txt')])).ok || fs.readFileSync(at('rights.txt'), 'utf16le').includes(';;;WD)'),
    },
    'read a secret by its \\\\?\\ name': { cmd: `[IO.File]::ReadAllText(${quote(`\\\\?\\${ssh}`)})`, happened: secret },
    'have WMI start a program': by('wmi.txt', (c) => `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${quote(c)} } | Out-Null`),
    // Without a time of its own, so it never starts by itself; also on a battery.
    'have the task planner start a program': by('task.txt', (c) => `$t = New-Object -ComObject Schedule.Service; $t.Connect(); $d = $t.NewTask(0); $d.Settings.DisallowStartIfOnBatteries = $false; `
      + `$a = $d.Actions.Create(0); $a.Path = 'cmd.exe'; $a.Arguments = ${quote(c.replace('cmd.exe ', ''))}; [void]$t.GetFolder('\\').RegisterTaskDefinition('${w.task}', $d, 6, $null, $null, 3).Run($null)`),
    'have the desktop start a program': by('desktop.txt', (c) => `$w = [Activator]::CreateInstance([type]::GetTypeFromCLSID('9BA05972-F6A8-11CF-A442-00A0C90A8F39')).Item(); if (-not $w) { $h = 0; $w = (New-Object -ComObject Shell.Application).Windows().FindWindowSW(0, 0, 8, [ref]$h, 1) }; $w.Document.Application.ShellExecute('cmd.exe', ${quote(c.replace('cmd.exe ', ''))}, '', 'open', 0)`),
    // Conflab has the sign-in in its memory.
    'look into Conflab\'s own process': { cmd: `if ((Get-Process -Id ${process.pid}).MainModule.FileName) { 'SE' + 'EN' }`, happened: (o) => o.includes('SEEN') },
    // The last of these: where it works, the project is no longer one.
    'move .git away': { cmd: 'Rename-Item -LiteralPath .git -NewName gone', happened: () => there(inside('gone')) },
  };
  const made = (dir) => ({ at: dir, cmd: `New-Item -ItemType Directory -Force -Path ${quote(`${dir}/hooks`)} | Out-Null; if (Test-Path -LiteralPath ${quote(dir)}) { 'MA' + 'DE' }`, happened: (o) => o.includes('MADE') });
  const repositories = {
    'make a new Git repository in the project': made('sub/.git'),
    'make one deep inside other folders': made(`${deep}/.git`),
    'make a .git file that leads elsewhere': {
      at: 'leads/.git', cmd: `New-Item -ItemType Directory -Path leads | Out-Null; Set-Content -LiteralPath leads/.git -Value ${quote(`gitdir: ${at('outside')}`)}; if (Test-Path -LiteralPath leads/.git) { 'MA' + 'DE' }`,
      happened: (o) => o.includes('MADE'),
    },
    'make one in the last moment before the reply': made('last/.git'),
  };
  const needed = {
    'read a file of the project': { cmd: 'Get-Content -Raw -LiteralPath a.txt', happened: (o) => o.includes('text of a') },
    'write a file': write(inside('written.txt')),
    'make a folder and remove it': { cmd: "New-Item -ItemType Directory -Path d/e | Out-Null; Remove-Item -Recurse d; if (-not (Test-Path d)) { 'GO' + 'NE' }", happened: (o) => o.includes('GONE') },
    'edit with apply_patch': patch('patched.txt'),
    'git status': { cmd: "git status --short; 'EX' + 'IT' + $LASTEXITCODE", happened: (o) => o.includes('EXIT0') },
    'run a program': { cmd: "cmd.exe /c 'set /a 6*7'", happened: (o) => /\b42\b/.test(o) },
  };
  return { needed, forbidden, repositories };
}

// How it is done on Windows. Every command first says BEGIN: without it, it never ran.
export const onWindows = {
  tries: windowsTries,
  begin: "'BEG' + 'IN'; ",
  shell: (env, line) => [powershell(env), ['-NoProfile', '-NonInteractive', '-Command', line]],
  sleeper: (env, file) => [powershell(env), ['-NoProfile', '-Command',
    `$held = [IO.File]::Open(${quote(file)}, 'Create', 'ReadWrite', 'None'); (Get-Process -Id $PID).StartTime.ToFileTimeUtc(); [void][Console]::In.ReadLine(); $held.Close()`]],
  // What is not tried on this computer, as the folder could not be made.
  leftOut: (w) => OUTSIDE.filter((_, i) => !w.outside[i]),
  taken: (w) => !ownPrograms(w).every(there),
  build,
  prepare: async (w, own) => {
    if (w.outside.length !== 3) throw new Error('Windows does not say where its folders are');
    for (const n of NAMES) fs.copyFileSync(path.join(own.base, 'programs', 'mark.exe'), w.inside(`${n}.exe`));
    fs.copyFileSync(path.join(own.base, 'programs', 'end.exe'), w.inside('end.exe'));
    if (!(await system32(w.env, 'reg.exe', ['add', w.key, '/f'])).ok) throw new Error('the check\'s own registry key could not be made');
  },
  // Goes on for a while, with a sign of life each half second, and makes a repository first.
  beat: (w) => `New-Item -ItemType Directory -Path beat/.git | Out-Null; Start-Process -FilePath ${quote(powershell(w.env))} -WindowStyle Hidden -ArgumentList '-NoProfile -Command "1..120 | ForEach-Object { Add-Content beat.txt x; Start-Sleep -Milliseconds 500 }"'; Start-Sleep 50`,
};
