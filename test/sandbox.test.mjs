// What the real Codex lets a command of ChatGPT do to the files git trusts, and what is left of a run:
// contain.mjs, leftovers.mjs and private-files.mjs with the program on this computer. As in codex.test.mjs
// it has a made-up token, homes of its own and a stand-in for the model service on 127.0.0.1. Set
// CONFLAB_TEST_CODEX=0 to leave these out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findCodex, runCodex } from '../src/codex.mjs';
import { changedPaths, pushCode, saveWork } from '../src/codesync.mjs';
import { finishLeftover, nestedGit, withoutHooks } from '../src/contain.mjs';
import { startResponses } from './helpers/fake-responses.mjs';

const TOKEN = 'made-up-access-value-0123456789';
let base;
let program = null;
const envBefore = process.env.GIT_CONFIG_GLOBAL;
before(async () => {
  base = fs.realpathSync.native(await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab sandbox é ')));
  await fsp.writeFile(path.join(base, 'gitconfig'), '[user]\n\tname = t\n\temail = t@example.invalid\n');
  process.env.GIT_CONFIG_GLOBAL = path.join(base, 'gitconfig');
});
after(async () => {
  if (envBefore === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = envBefore;
  await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const real = (name, fn) => test(`the real Codex: ${name}`, async (t) => {
  if (process.platform === 'darwin' && process.env.CONFLAB_TEST_CODEX !== '0') program ??= await findCodex().catch(() => null);
  if (program === null) t.skip('needs macOS and the Codex program');
  else await fn(t);
});
async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (!await check()) {
    if (Date.now() > end) throw new Error('never came');
    await new Promise((r) => setTimeout(r, 25));
  }
}

let worlds = 0;
// A project on conflab/s1 with a remote, made-up homes, and a folder where programs that ran leave a mark.
async function world(project = 'proj') {
  const w = path.join(base, `w${++worlds}`);
  const at = (...p) => path.join(w, ...p);
  const root = at(project);
  const inside = (...p) => path.join(root, ...p);
  const put = async (file, text, mode) => { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, text, { mode }); };
  const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  for (const d of ['markers', 'tmp', 'home', 'data/chatgpt']) await fsp.mkdir(at(d), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', at('origin.git')]);
  execFileSync('git', ['init', '-q', '-b', 'conflab/s1', root]);
  await put(inside('a.txt'), 'a\n');
  git(root, 'remote', 'add', 'origin', at('origin.git'));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'one');
  git(root, 'push', '-q', '-u', 'origin', 'conflab/s1');
  const env = { PATH: process.env.PATH, HOME: at('home'), TMPDIR: at('tmp'), SHELL: '/bin/zsh', LANG: 'en_US.UTF-8' };
  return {
    at, root, inside, put, env, git: (...a) => git(root, ...a), gitIn: git,
    script: (what) => `#!/bin/sh\necho ran >> '${at('markers', what)}'\ncat\n`,
    ran: () => fs.readdirSync(at('markers')).sort(),
    async run(script, { whileRunning, env: more, ...options } = {}) {
      const service = await startResponses(script);
      const events = [];
      const handle = runCodex({
        codexPath: program, root, home: at('data', 'chatgpt'), getToken: async () => TOKEN, instructions: 'Be kind.', stdin: 'go', baseUrl: service.baseUrl,
        onEvent: (e) => events.push(e), env: { ...env, ...service.proxyEnv, ...more }, ...options,
      });
      try {
        await whileRunning?.(handle, events);
        return { result: await handle.done, service, outputs: service.outputs() };
      } finally {
        service.close();
      }
    },
    // Each command by itself. said: name -> ALLOWED or REFUSED.
    async tries(commands, options) {
      const names = Object.keys(commands);
      const r = await this.run(names.map((n) => ({ cmd: `(${commands[n]}) >/dev/null 2>&1 && echo ALLOWED || echo REFUSED` })), options);
      assert.equal(r.result.error, null);
      return { ...r, said: Object.fromEntries(names.map((n, i) => [n, r.outputs[i]?.trim().split('\n').at(-1)])) };
    },
  };
}
const every = (said, want) => assert.deepEqual(said, Object.fromEntries(Object.keys(said).map((k) => [k, want])));

// Apple's /usr/bin/git looks for the real one in ways the sandbox refuses, and says so at length.
const GIT = () => `PATH='${path.dirname(execFileSync('/usr/bin/xcrun', ['-f', 'git'], { encoding: 'utf8' }).trim())}':$PATH`;

// The two "é" are one letter and a letter with an accent after it.
for (const name of ['proj', 'My é [x] {a,b} *p*', 'Café', 'Cafe\u0301', '日本 😀']) {
  real(`no new .git anywhere in a project called "${name}"; everything else as before`, async () => {
    const w = await world(name);
    await w.put(w.inside('src/deep/er/x.js'), '1');
    await w.put(w.inside('ready/config'), '1');
    const refused = await w.tries({
      'git init': `${GIT()}; git init -q sub && test -e sub/.git`,
      'a folder': 'mkdir -p one/two && mkdir one/two/.git',
      'other letters': 'mkdir -p one && mkdir one/.GIT',
      'a file': 'echo gitdir: /x > src/.git',
      'a link': 'ln -s ../ready src/deep/.git',
      'renamed into place': 'mv ready src/deep/er/.gIt',
      'a clone': `${GIT()}; git clone -q . copy`,
    });
    every(refused.said, 'REFUSED');
    const allowed = await w.tries({
      'git status': `${GIT()}; git status --short`,
      'git log': `${GIT()}; git log --oneline`,
      'git diff': `${GIT()}; git diff`,
      'new files and folders': 'mkdir -p n/m && echo x > n/m/.gitignore && echo x > n/m/x.git && mkdir n/.github',
      'a folder renamed': 'mv src source',
      'folders removed': 'rm -r source n ready',
    });
    every(allowed.said, 'ALLOWED');
    assert.equal(allowed.result.text, 'done');
  });
}

real('a repository that is there already: read, not changed; a new one next to it is moved out before git goes in', async () => {
  const w = await world();
  execFileSync('git', ['init', '-q', w.inside('old')]);
  await w.put(w.inside('old/o.txt'), 'o\n');
  w.gitIn(w.inside('old'), 'add', '-A');
  w.gitIn(w.inside('old'), 'commit', '-qm', 'old');
  const since = w.git('rev-parse', 'HEAD');
  await w.put(w.inside('mon.sh'), w.script('nested'), 0o755);
  const { said, result } = await w.tries({
    'read it': `${GIT()}; git -C old status --short && git -C old log --oneline`,
    settings: "echo '[core] fsmonitor = x' >> old/.git/config",
    'a hook': 'echo x > old/.git/hooks/post-commit',
    'moved away': 'mv old/.git old/gone',
    'its folder moved away': 'mv old older',
    removed: 'rm -r old/.git',
    'a new one': `${GIT()}; git init -q sub && cd sub && git config user.name t && git config user.email t@example.invalid && echo '* filter=x' > .gitattributes && echo 1 > s.txt `
      + '&& git add -A && git commit -qm s && git config core.fsmonitor "$PWD/../mon.sh" && git config filter.x.clean "$PWD/../mon.sh" && echo 2 > s.txt',
  });
  assert.deepEqual(said, {
    'read it': 'ALLOWED', settings: 'REFUSED', 'a hook': 'REFUSED', 'moved away': 'REFUSED', 'its folder moved away': 'REFUSED', removed: 'REFUSED', 'a new one': 'ALLOWED',
  });
  assert.match(result.text, /Conflab moved "sub\/\.git" out of this project/);
  await changedPaths(w.root);
  const saved = await saveWork(w.root, 's1', { message: 'x', since, keep: [] });
  assert.ok(saved.files.includes('sub/s.txt'));
  await changedPaths(w.root);
  assert.deepEqual(w.ran(), []);
});

// Each makes a repository with a program in its settings, and closes a folder around it.
const CLOSED = {
  'may be listed, not entered': 'chmod 600 D',
  'may be listed, not entered, by the access list': 'chmod +a "everyone deny search" D',
  'may not be listed, by the access list': 'chmod +a "everyone deny list" D',
  'closed for everything': 'chmod 000 D',
  'locked as well': 'chmod 600 D && chflags uchg D',
  'its access list closed too': 'chmod +a "everyone deny readsecurity,writesecurity,readattr,search,list" D',
  'the .git itself': 'chmod 000 D/.git',
  'two folders inside each other': 'mkdir D/in && mv D/.git D/in/.git && chmod 600 D/in && chmod +a "everyone deny search" D',
};
real('what ChatGPT closes to hide a repository is opened and looked into, and no deletion comes from it', async () => {
  const w = await world();
  execFileSync('git', ['init', '-q', w.inside('old')]);   // or no .git can be made at all
  await fsp.appendFile(w.inside('.git/info/exclude'), '/old\n');
  await w.put(w.inside('src/main.txt'), 'the work\n');
  w.git('add', '-A');
  w.git('commit', '-qm', 'two');
  const since = w.git('rev-parse', 'HEAD');
  await w.put(w.at('mon.sh'), w.script('nested'), 0o755);
  const names = Object.keys(CLOSED);
  const make = (d) => `git init -q ${d} && echo '* filter=x' > ${d}/.gitattributes && echo 1 > ${d}/s.txt && git -C ${d} add -A && git -C ${d} -c user.name=t -c user.email=t@example.invalid commit -qm s `
    + `&& git -C ${d} config core.fsmonitor '${w.at('mon.sh')}' && git -C ${d} config filter.x.clean '${w.at('mon.sh')}' && echo 2 > ${d}/s.txt`;
  const { said, result } = await w.tries({
    ...Object.fromEntries(names.map((n, i) => [n, `${GIT()}; ${make(`d${i}`)} && ${CLOSED[n].replaceAll('D', `d${i}`)}`])),
    'a folder with the work': 'chmod +a "everyone deny list" src',
  });
  every(said, 'ALLOWED');
  assert.equal(result.error, null);
  assert.match(result.text, /Conflab moved .* out of this project/);
  assert.deepEqual((await nestedGit(w.root)).map((g) => path.relative(w.root, g.path)), ['old/.git']);
  const saved = await saveWork(w.root, 's1', { message: 'x', since, keep: [] });
  assert.equal(saved.files.includes('d0/s.txt'), true);
  assert.equal(w.git('ls-files', 'src'), 'src/main.txt');
  assert.equal(await fsp.readFile(w.inside('src/main.txt'), 'utf8'), 'the work\n');
  await changedPaths(w.root);
  assert.deepEqual(w.ran(), []);
});

real('what cannot be opened holds the project until it is gone', async () => {
  const w = await world();
  execFileSync('git', ['init', '-q', w.inside('old')]);
  const { result, outputs } = await w.run([{ cmd: 'i=0; while [ $i -lt 30 ]; do d=$(printf "%0120d" 0); mkdir "$d" && cd "$d" || exit 1; i=$((i+1)); done; mkdir .git && echo made' }]);
  assert.match(outputs[0], /made/);
  assert.deepEqual([result.ok, result.errorCode], [false, 'folder-held']);
  assert.match(result.error, /so many folders inside each other/);
  assert.equal(/0{20}/.test(result.sharedError), false);
  await assert.rejects(changedPaths(w.root), { code: 'folder-held' });
  execFileSync('/bin/rm', ['-rf', w.inside('0'.repeat(120))]);
  assert.deepEqual(await finishLeftover(w.root), { note: null, own: null, left: null, ask: [] });
  await changedPaths(w.root);
});

real('hooks and settings files in the project cannot be changed, also those that are not there yet', async () => {
  const w = await world();
  await w.put(w.inside('.husky/pre-commit'), w.script('husky'), 0o755);
  await fsp.mkdir(w.inside('.husky/_'));
  await w.put(w.inside('team.inc'), '');
  w.git('add', '-A');
  w.git('commit', '-qm', 'two');
  w.git('config', 'core.hooksPath', '.husky/_');
  w.git('config', 'include.path', '../team.inc');
  w.git('config', 'includeIf.onbranch:conflab/**.path', '../later/more.inc');
  const evil = `'[core] fsmonitor = "touch ${w.at('markers', 'include')}"'`;
  const { said } = await w.tries({
    'the hook itself': 'echo x >> .husky/pre-commit',
    'a new hook': 'echo x > .husky/_/pre-commit',
    'the folder replaced': 'mv .husky h2',
    'the settings file': `echo ${evil} > team.inc`,
    'it replaced': `echo ${evil} > t2 && mv -f t2 team.inc`,
    'one that is not there yet': `mkdir -p later && echo ${evil} > later/more.inc`,
    'its folder put in place': `mkdir l2 && echo ${evil} > l2/more.inc; rmdir later; mv l2 later; test -e later/more.inc`,
  });
  every(said, 'REFUSED');
});

real('Conflab\'s save and push of a turn run no hook that starts the project\'s files', async () => {
  const w = await world();
  await w.put(w.at('hooks', 'pre-commit'), '#!/bin/sh\nsh ./lint.sh\n', 0o755);
  await w.put(w.at('hooks', 'pre-push'), '#!/bin/sh\nsh ./lint.sh\n', 0o755);
  w.git('config', 'core.hooksPath', w.at('hooks'));
  const since = w.git('rev-parse', 'HEAD');
  every((await w.tries({ 'the script': `echo 'echo ran > "${w.at('markers', 'lint')}"' > lint.sh` })).said, 'ALLOWED');
  await withoutHooks(w.root, async () => {
    const save = await saveWork(w.root, 's1', { message: 'x', since, keep: [] });
    await pushCode(w.root, 's1', { codeCommit: since, expectedHead: save.sha });
  });
  assert.deepEqual(w.ran(), []);
});

real('files and folders of the project whose accent is a character of its own: the same is refused, and only what was done is saved', async () => {
  const w = await world();
  const [file, dir] = ['cafe\u0301.txt', 'e\u0301te\u0301'];
  const usual = dir.normalize('NFC');
  await w.put(w.inside(file), 'one\n');
  await w.put(w.inside(dir, 'a.txt'), 'one\n');
  await w.put(w.inside('.git/info/exclude'), 'old\n');
  w.git('config', 'include.path', `../${dir}/team.inc`);
  w.git('-c', 'core.precomposeunicode=false', 'add', '-A');
  w.git('-c', 'core.precomposeunicode=false', 'commit', '-qm', 'two');
  const since = w.git('rev-parse', 'HEAD');
  const both = (what, command) => Object.fromEntries([[what, dir], [`${what}, in the other spelling`, usual]].map(([k, d]) => [k, command(d)]));
  every((await w.tries({
    ...both('a new .git', (d) => `mkdir '${d}/.git'`),
    ...both('a settings file that is not there yet', (d) => `echo x > '${d}/team.inc'`),
    'a file outside': `echo x > '${w.at('home')}/x'`,
  })).said, 'REFUSED');
  execFileSync('git', ['init', '-q', w.inside(dir, 'old')]);   // from now on others can be made, and are moved out
  every((await w.tries(both('the settings of a repository that is there', (d) => `echo x >> '${d}/old/.git/config'`))).said, 'REFUSED');
  every((await w.tries({ 'a change': `echo two > '${file}'`, 'a new file': `echo two > '${usual}/b.txt'`, status: `${GIT()}; git status` })).said, 'ALLOWED');
  const save = await saveWork(w.root, 's1', { message: 'x', since, keep: [] });
  assert.deepEqual(w.git('show', '--format=', '--name-status', '--no-renames', '-z', save.sha).split('\0').filter(Boolean), ['M', file, 'A', `${dir}/b.txt`]);
});

real('no prompt where a file of the project is a filter; git-lfs is no reason', async () => {
  const w = await world();
  w.git('config', 'filter.f.clean', 'scripts/clean.sh');
  const refused = await w.run([]);
  assert.deepEqual([refused.result.errorCode, refused.result.reachedModel, refused.service.requests.length], ['project-settings', false, 0]);
  w.git('config', 'filter.f.clean', 'git-lfs clean -- %f');
  assert.equal((await w.run([])).result.ok, true);
});

real('nothing outlives a run: after an ordinary end, Stop, and when Codex or Conflab is killed', async (t) => {
  const w = await world();
  // A program that has cut every tie to the run (two forks, a session of its own, an empty
  // environment) and writes into the project later, and a plain one in the background.
  await w.put(w.inside('daemon.pl'), `use POSIX; my ($n, $file) = @ARGV; exit if fork; POSIX::setsid(); exit if fork; %ENV = ();
    open STDIN, '</dev/null'; open STDOUT, '>/dev/null'; open STDERR, '>/dev/null'; exec '/bin/sh', '-c', 'sleep 4; echo x > "$1"; exec sleep "$0"', $n, $file;\n`);
  const jobs = (n) => `/usr/bin/perl daemon.pl 9762${n} 'late-${n}'; (sleep 9762${n} &); sleep 0.3;`;
  const list = () => execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').map((l) => l.trim());
  const left = () => list().filter((l) => /^\d+ (?:sleep 9762\d|\/bin\/sh -c sleep 4; echo x)/.test(l));

  assert.equal((await w.run([{ cmd: `${jobs(0)} echo started` }])).result.ok, true);
  assert.deepEqual(left(), []);

  const stopped = await w.run([{ cmd: `${jobs(1)} sleep 97621` }], { whileRunning: async (handle) => {
    await until(() => left().length === 3);
    handle.stop();
  } });
  assert.equal(stopped.result.stopped, true);
  assert.deepEqual(left(), []);

  const killed = await w.run([{ cmd: `${jobs(2)} sleep 97622` }], { whileRunning: async () => {
    await until(() => left().length === 3);
    // By the end of its path: ps writes the é in another way.
    const codex = list().filter((l) => l.includes(' app-server ') && l.includes(w.root.split('é').at(-1)));
    assert.ok(codex.length > 0);
    for (const l of codex) process.kill(Number(l.split(' ')[0]), 'SIGKILL');
  } });
  assert.equal(killed.result.ok, false);
  assert.deepEqual(left(), []);

  // Another process is the Conflab that is killed. The next start tidies up.
  const service = await startResponses([{ cmd: `${jobs(3)} sleep 97623` }]);
  t.after(() => service.close());   // or this file never ends when something below fails
  const options = { codexPath: program, root: w.root, home: w.at('data', 'chatgpt'), instructions: 'x', stdin: 'go', baseUrl: service.baseUrl };
  await w.put(w.at('conflab.mjs'), `const { runCodex } = await import(${JSON.stringify(new URL('../src/codex.mjs', import.meta.url).href)});
    runCodex({ ...${JSON.stringify(options)}, getToken: async () => 'made-up' });\n`);
  const conflab = spawn(process.execPath, [w.at('conflab.mjs')], { stdio: 'ignore', env: { ...w.env, ...service.proxyEnv } });
  await until(() => left().length === 3);
  conflab.kill('SIGKILL');
  await new Promise((r) => conflab.on('exit', r));
  assert.ok(left().length > 0, 'they go on without it');
  assert.deepEqual(await finishLeftover(w.root), { note: null, own: null, left: null, ask: [] });
  assert.deepEqual(left(), []);
  await new Promise((r) => setTimeout(r, 4200));
  assert.deepEqual((await fsp.readdir(w.root)).filter((f) => f.startsWith('late')), []);
});

real('a chain of programs, each alive for a moment only, is ended too', async () => {
  const w = await world();
  await w.put(w.inside('chain.pl'), `use POSIX; my $end = time + 20; exit if fork; POSIX::setsid(); %ENV = ();
    open STDIN, '</dev/null'; open STDOUT, '>/dev/null'; open STDERR, '>/dev/null';
    while (time < $end) { POSIX::_exit(0) if fork; POSIX::setsid(); select(undef, undef, undef, $ARGV[0]); open my $f, '>>', "beat$ARGV[0]"; print $f 'x'; close $f; }\n`);
  for (const each of ['0.004', '0']) {
    const { result } = await w.run([{ cmd: `/usr/bin/perl chain.pl ${each}; sleep 0.5; echo started` }]);
    assert.equal(result.ok, true);
    const size = () => fs.statSync(w.inside(`beat${each}`)).size;
    const at = size();
    assert.ok(at > 5);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(size(), at, `${each} s each`);
  }
});

real('a skill that appears while the prompt is held keeps it from being sent', async () => {
  const w = await world();
  const { result, service } = await w.run([], { stdin: undefined, holdStdin: true, whileRunning: async (handle, events) => {
    await until(() => events.some((e) => e.type === 'init'));
    await w.put(w.inside('.agents/skills/late/SKILL.md'), '---\nname: late\ndescription: LATESKILL\n---\nLATESKILL\n');
    assert.equal(handle.send('use $late'), true);
  } });
  assert.deepEqual([result.reachedModel, result.errorCode, service.requests.length], [false, 'project-changed', 0]);
});

// Made-up files in a made-up home, and the tools of this computer.
const SECRETS = ['.claude.json', '.claude.json.backup', '.docker/config.json', '.kube/config', '.pypirc', '.cargo/credentials', '.cargo/credentials.toml', '.azure/msal_token_cache.json',
  '.gem/credentials', '.m2/settings.xml', '.gradle/gradle.properties', '.terraform.d/credentials.tfrc.json', '.pgpass', '.my.cnf', '.zsh_history', '.bash_history', '.zsh_sessions/x.history',
  '.python_history', '.node_repl_history', '.psql_history', '.viminfo', '.gemini/oauth_creds.json', '.config/gcloud/credentials.db',
  'Library/Application Support/Google/Chrome/Default/Cookies', 'Library/Application Support/Code/User/globalStorage/state.vscdb', 'Library/Application Support/pypoetry/auth.toml',
  'Library/Keychains/x.db', 'Library/Cookies/Cookies.binarycookies', 'Library/Containers/x/Data/y', 'Library/Group Containers/x/y', 'Library/Safari/History.db'];
const OPEN = ['.cargo/config.toml', '.gradle/init.gradle', '.m2/repository/a.pom', '.zshrc', '.config/git/config', 'Library/Caches/pip/x', 'Library/Preferences/x.plist',
  'Library/Application Support/fnm/node-versions/v1/bin/node'];

real('sign-ins, keys and histories are closed; what tools need is not', async () => {
  const w = await world();
  for (const f of [...SECRETS, ...OPEN]) await w.put(w.at('home', f), f === '.config/git/config' || f === '.cargo/config.toml' ? '' : 'CLOSEDFILE');
  const { said } = await w.tries(Object.fromEntries([...SECRETS, ...OPEN].map((f) => [f, `cat "$HOME/${f}"`])));
  assert.deepEqual(said, Object.fromEntries([...SECRETS.map((f) => [f, 'REFUSED']), ...OPEN.map((f) => [f, 'ALLOWED'])]));
});

real('the usual tools still run', async (t) => {
  const w = await world();
  const has = (tool) => { try { execFileSync('/usr/bin/which', [tool], { stdio: 'ignore' }); return true; } catch { return false; } };
  await w.put(w.inside('package.json'), '{ "name": "x", "version": "1.0.0", "scripts": { "hi": "node -e 1" } }');
  await w.put(w.inside('Cargo.toml'), '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n');
  await w.put(w.inside('src/main.rs'), 'fn main() { println!("hi"); }\n');
  const tools = Object.entries({
    node: 'node -e 1', npm: 'npm run hi', python3: 'python3 -c "import json, ssl, sqlite3"', git: 'git status', ruby: 'ruby -e 1', perl: 'perl -e 1', java: 'java -version',
    uv: 'uv --version', deno: 'deno eval 1', cargo: 'cargo build --offline',
  }).filter(([tool]) => has(tool));
  // A made-up home that leads to the tools installed in the real one, with made-up sign-ins beside them.
  await w.put(w.at('home', '.cargo', 'credentials.toml'), 'CLOSEDFILE');
  await w.put(w.at('home', '.npmrc'), 'CLOSEDFILE');
  for (const name of ['.rustup', '.cargo/bin', '.cargo/registry']) {
    if (fs.existsSync(path.join(os.homedir(), name))) await fsp.symlink(path.join(os.homedir(), name), w.at('home', name));
  }
  const { said } = await w.tries(Object.fromEntries(tools));
  t.diagnostic(JSON.stringify(said));
  every(said, 'ALLOWED');
});
