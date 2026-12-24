// Is Git for Windows the same without its wrapper? cmd\git.exe on PATH only sets up a few things and starts the
// real git, in ucrt64\bin (older: mingw64\bin). Starting that one directly saves a program for every command,
// but only if everything git starts is still found: the sign-in helper, sh for hooks, ssh, its own scripts.
//
// What it said for 2.56 on Windows Server 2025: the wrapper stays. With MSYSTEM set already, the real git found no
// sh, so no hook, no ssh, no GIT_ASKPASS and no sign-in helper. Else, or with MSYSTEM taken out, all was the same.
//
//   node test/windows/git-start.mjs [one git, another git]
//
// Does the same with both and compares. From their sources (2.56): the real git sets HOME, PLINK_PROTOCOL,
// MSYSTEM and PATH itself, but MSYSTEM and PATH only when MSYSTEM is not set yet, and it puts the bin folder of
// the home folder before its own programs, the wrapper after them. So a third way is tried too: MSYSTEM taken out.
// Nothing leaves this computer, and the only sign-in is a made-up one in a folder of its own.
// Exit code 0: without the wrapper everything is the same, in one of the two ways. Report: git-start.txt.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const windows = process.platform === 'win32';
const OUT = path.resolve(process.env.CONFLAB_CHECK_OUT ?? 'windows-check');
const slashes = (p) => p.split(path.sep).join('/');

function found() {
  const all = execFileSync(windows ? 'where.exe' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
  for (const wrapper of all) {
    for (const kind of ['ucrt64', 'mingw64', 'clangarm64']) {
      const real = path.join(path.dirname(wrapper), '..', kind, 'bin', 'git.exe');
      if (/[\\/](cmd|bin)[\\/]git\.exe$/i.test(wrapper) && fs.existsSync(real)) return [wrapper, real];
    }
  }
  console.error(`No Git for Windows with a wrapper here: ${all.join(', ')}`);
  process.exit(2);
}
const [wrapper, real] = process.argv.length > 3 ? process.argv.slice(2, 4) : found();
const WAYS = [
  { name: 'wrapper', git: wrapper },
  { name: 'real', git: real },
  { name: 'real, MSYSTEM taken out', git: real, noSystem: true },
];

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'git start ')));
const repo = path.join(base, 'project');
const script = (name, text) => {
  const file = path.join(base, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  return slashes(file);
};
const TOOLS = 'for t in sh sed grep tr env perl ssh ssh-keygen gpg git git-lfs git-credential-manager cygpath; do echo "$t: $(command -v $t || echo none)"; done';
const tools = script('tools.sh', TOOLS);
const around = script('around.sh', 'env');
const ask = script('ask.sh', 'echo from-askpass');
script('home/bin/ssh', 'echo my own ssh');
script('home/bin/sed', 'echo my own sed');
const settings = path.join(base, 'settings');
fs.writeFileSync(settings, `[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[alias]\n\ttools = "!sh '${tools}'"\n\taround = "!sh '${around}'"\n[filter "loud"]\n\tclean = tr a-z A-Z\n`);

const plain = { ...process.env };
// Windows does not mind how a name is written, a copy of the environment does.
const drop = (env, ...names) => { for (const k of Object.keys(env)) if (names.includes(k.toUpperCase())) delete env[k]; };
const pathOf = Object.entries(plain).find(([k]) => k.toUpperCase() === 'PATH')[1];
drop(plain, 'HOME', 'MSYSTEM', 'EXEPATH', 'PLINK_PROTOCOL', 'PATH', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_EDITOR', 'EDITOR', 'VISUAL');
Object.assign(plain, {
  PATH: pathOf,
  // As Conflab starts it.
  GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', LANGUAGE: '',
  GIT_CONFIG_GLOBAL: settings, GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  // The sign-in helper: never a window, no question to a host, and its store in this folder.
  GCM_INTERACTIVE: 'never', GCM_PROVIDER: 'generic', GCM_CREDENTIAL_STORE: 'plaintext', GCM_PLAINTEXT_STORE_PATH: path.join(base, 'store'),
});
const system = process.env.SystemRoot ?? 'C:\\Windows';
const bare = windows ? [path.join(system, 'System32'), system, path.dirname(wrapper)].join(';') : '/usr/bin:/bin';
const CASES = [
  { name: 'as it is here', env: plain },
  { name: 'nothing but Windows and git on PATH', env: { ...plain, PATH: bare } },
  { name: 'MSYSTEM set already', env: { ...plain, PATH: bare, MSYSTEM: 'MINGW64' } },
  // A known difference (see above): shown, not counted.
  { name: 'programs of one\'s own in the bin folder of the home folder', env: { ...plain, HOME: path.join(base, 'home') }, only: ['what git finds'], known: true },
];

const WANTED = 'protocol=https\nhost=git-start.test\nusername=somebody\n';
// run(args, { input, env }) -> its exit code and all it said. good: what the wrapper must show for the check to say anything.
const CHECKS = [
  { name: 'what git finds', good: /ssh: \S*\/ssh/, run: (run) => run(['tools']) },
  {
    name: 'what is set for them', good: /HOME=/, run: (run) => run(['around']).split(/\r?\n/)
      // EXEPATH: only the wrapper sets it, git and Conflab never read it. PATH: what counts is what is found.
      .filter((l) => !/^(EXEPATH|PATH|ORIGINAL_PATH|_|SHLVL|PWD|OLDPWD|PPID)=/i.test(l)).sort().join('\n'),
  },
  { name: 'its settings', good: /user\.name=T/, run: (run) => run(['config', '--list', '--show-origin']) },
  { name: 'its folder of programs', good: /git-core/, run: (run) => run(['--exec-path']) },
  {
    name: 'a hook', good: /hook ran: ONE[^]*sed: \S*sed/, run(run) {
      const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
      fs.mkdirSync(path.dirname(hook), { recursive: true });
      fs.writeFileSync(hook, `#!/bin/sh\nset -e\necho "hook ran: $(echo one | sed s/one/ONE/)"\ngit rev-parse --show-toplevel\n${TOOLS}\n`, { mode: 0o755 });
      const said = run(['commit', '--allow-empty', '-m', 'one']);
      fs.rmSync(hook);
      return said;
    },
  },
  { name: 'an editor', good: /two/, run: (run) => `${run(['commit', '--amend', '--allow-empty'], { env: { GIT_EDITOR: 'sed -i s/one/two/' } })}\n${run(['log', '-1', '--format=%s'])}` },
  {
    name: 'a filter', good: /LOUD/, run(run) {
      fs.writeFileSync(path.join(repo, '.gitattributes'), '*.loud filter=loud\n');
      fs.writeFileSync(path.join(repo, 'a.loud'), 'loud\n');
      return `${run(['add', '.'])}\n${run(['show', ':a.loud'])}`;
    },
  },
  { name: 'a script of git\'s own', good: /vimdiff/, run: (run) => run(['mergetool', '--tool-help']) },
  { name: 'Git LFS', good: /git-lfs\//, run: (run) => run(['lfs', 'version']) },
  {
    name: 'the sign-in helper by its name', good: /helper[^]*manager[^]*password=made-up/, run: (run) => [
      `helper: ${run(['config', '--show-origin', '--get-all', 'credential.helper'])}`,
      run(['credential', 'approve'], { input: `${WANTED}password=made-up\n\n` }),
      run(['credential', 'fill'], { input: `${WANTED}\n` }),
      run(['credential', 'reject'], { input: `${WANTED}password=made-up\n\n` }),
    ].join('\n'),
  },
  { name: 'a sign-in helper as a shell line', good: /password=from-shell/, run: (run) => run(['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo password=from-shell; }; f', 'credential', 'fill'], { input: `${WANTED}\n` }) },
  { name: 'GIT_ASKPASS', good: /password=from-askpass/, run: (run) => run(['-c', 'credential.helper=', 'credential', 'fill'], { input: `${WANTED}\n`, env: { GIT_ASKPASS: ask } }) },
  { name: 'ssh', good: /connect to host 127\.0\.0\.1 port 1/, run: (run) => run(['ls-remote', 'ssh://nobody@127.0.0.1:1/x']) },
  { name: 'https', good: /(connect|refused)/i, run: (run) => run(['ls-remote', 'https://127.0.0.1:1/x']) },
];

function runner(way, env) {
  const all = { ...env };
  if (way.noSystem) drop(all, 'MSYSTEM');
  return (args, { input = '', env: more = {} } = {}) => {
    const r = spawnSync(way.git, args, { cwd: repo, env: { ...all, ...more }, input, encoding: 'utf8', timeout: 60000, windowsHide: true });
    // The one time that differs from run to run.
    return `code ${r.error?.code ?? r.status}\n${r.stdout}${r.stderr}`.replace(/after \d+ ms/g, 'after some ms').replace(/\r/g, '').trim();
  };
}

const lines = [`wrapper: ${wrapper}`, `real:    ${real}`, execFileSync(real, ['--version'], { encoding: 'utf8' }).trim()];
const bad = new Map(WAYS.map((w) => [w.name, 0]));
let silent = 0;
for (const c of CASES) {
  lines.push('', `== ${c.name}`);
  const checks = CHECKS.filter((k) => !c.only || c.only.includes(k.name));
  const said = WAYS.map((way) => {
    // The same place each time, so that what is said can be compared.
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
    fs.mkdirSync(repo);
    const run = runner(way, c.env);
    run(['init', '-q']);
    return checks.map((k) => { try { return k.run(run); } catch (err) { return String(err); } });
  });
  checks.forEach((k, i) => {
    const [first, ...others] = said.map((s) => s[i]);
    const works = k.good.test(first);
    if (!works && c === CASES[0]) silent += 1;
    const same = others.map((o) => o === first);
    lines.push(`${same.map((s) => (s ? 'same     ' : c.known ? 'differs  ' : 'DIFFERENT')).join(' ')} ${k.name}${works ? '' : ' (does not work with the wrapper either, or says something else)'}`);
    if (!works && c === CASES[0]) lines.push(...first.split('\n').slice(0, 12).map((l) => `      wrapper | ${l}`));
    others.forEach((o, n) => {
      if (same[n]) return;
      if (!c.known) bad.set(WAYS[n + 1].name, bad.get(WAYS[n + 1].name) + 1);
      const [a, b] = [first.split('\n'), o.split('\n')];
      lines.push(...a.filter((l) => !b.includes(l)).slice(0, 12).map((l) => `      wrapper | ${l}`), ...b.filter((l) => !a.includes(l)).slice(0, 12).map((l) => `      ${WAYS[n + 1].name} | ${l}`));
    });
  });
}
const fine = WAYS.slice(1).filter((w) => bad.get(w.name) === 0).map((w) => w.name);
lines.push('', `Columns: ${WAYS.slice(1).map((w) => w.name).join(' | ')}, each against the wrapper.`,
  silent ? `NOT TOLD: ${silent} checks do not work with the wrapper here, so they compare nothing.` : 'Every check works with the wrapper here.',
  fine.length ? `The same as the wrapper: ${fine.join('; ')}` : 'NOT THE SAME: the wrapper stays.');
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'git-start.txt'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
process.exit(fine.length && !silent ? 0 : 1);
