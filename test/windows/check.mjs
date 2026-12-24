// The check of Conflab on a real Windows computer: node test/windows/check.mjs tests | installer | codex
// One job of the hosted run each (.github/workflows/test.yml, .circleci/config.yml), which only start this.
//
// A job goes on after a step that failed, so one run tells everything. Logs and pictures go to
// windows-check/ (CONFLAB_CHECK_OUT), and the end of the output says what happened. Meant for a computer that is
// thrown away afterwards: CONFLAB_CHECK_MACHINE=throwaway says it is one. The jobs "installer" and "codex"
// write into the home folder there, and "installer" refuses to run anywhere else.
// CONFLAB_CHECK_ONLY="file-names lock-errors" runs only these parts of the job tests (parts.mjs).
// CIRCLE_NODE_INDEX and CIRCLE_NODE_TOTAL, which CircleCI sets: this computer's share of the job tests.
// CONFLAB_INSTALLER=published (with GH_TOKEN and the gh program) checks the published installer; without it one is built here.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runParts } from './parts.mjs';
import { summary } from './summary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const OUT = path.resolve(process.env.CONFLAB_CHECK_OUT ?? path.join(ROOT, 'windows-check'));
const CODEX = '0.179.0';   // the version src/codex.mjs was written for
const windows = process.platform === 'win32';
const MINUTE = 60000;

fs.mkdirSync(OUT, { recursive: true });
// Windows hands out the temp folder by a short name (RUNNER~1) that Git spells out: tests that compare
// paths would fail for that alone.
const temp = fs.realpathSync.native(os.tmpdir());
const env = { ...process.env, CONFLAB_CHECK_OUT: OUT, ...(windows ? { TEMP: temp, TMP: temp } : { TMPDIR: temp }) };

const steps = [];
const texts = [];

// Runs a program, on screen and into <name>.log, for at most so many minutes. -> whether it went well.
async function step(name, file, args, { minutes = 5, cwd = ROOT, more = {} } = {}) {
  console.log(`\n===== ${name}`);
  const began = Date.now();
  const log = fs.createWriteStream(path.join(OUT, `${name.replace(/\W+/g, '-')}.log`));
  const child = spawn(file, args, { cwd, env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  for (const from of [child.stdout, child.stderr]) from.on('data', (d) => { process.stdout.write(d); log.write(d); });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    if (windows) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGKILL');
  }, minutes * MINUTE);
  const code = await new Promise((resolve) => {
    child.on('error', (err) => { console.log(String(err)); resolve('not started'); });
    // Not 'close': something left behind may hold the pipes open.
    child.on('exit', (c, signal) => setTimeout(() => resolve(c ?? signal), 500));
  });
  clearTimeout(timer);
  child.stdout?.destroy();
  child.stderr?.destroy();
  log.end();
  const ok = code === 0 && !late;
  steps.push(`${ok ? 'ok    ' : 'FAILED'} ${name}, ${((Date.now() - began) / MINUTE).toFixed(1)} min${late ? `, ended after its ${minutes} minutes` : ok ? '' : `, code ${code}`}`);
  return ok;
}
const node = (name, args, options) => step(name, process.execPath, args, options);
// npm without its .cmd, which Node does not start.
const npmCli = [path.join(path.dirname(process.execPath), 'node_modules'), path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules')]
  .map((d) => path.join(d, 'npm', 'bin', 'npm-cli.js')).find((f) => fs.existsSync(f));
const npm = (name, args, options) => node(name, [npmCli ?? 'npm-cli.js was not found', ...args], options);

// A run of node --test, kept for the end. args: what comes before the reporters.
async function tests(title, args, { files = [], cwd = ROOT, ...options }) {
  const file = path.join(OUT, `${title.replace(/\W+/g, '-')}.jsonl`);
  const reporter = path.relative(cwd, path.join(HERE, 'report.mjs')).split(path.sep).join('/');
  await node(title, [...args, '--test-reporter=spec', '--test-reporter-destination=stdout',
    `--test-reporter=${reporter.startsWith('.') ? reporter : `./${reporter}`}`, `--test-reporter-destination=${file}`, ...files], { cwd, ...options });
  texts.push(summary(title, file));
}

const JOBS = {
  async tests() {
    texts.push(await runParts({ root: ROOT, out: OUT, env }));
  },

  async installer() {
    if (!windows || env.CONFLAB_CHECK_MACHINE !== 'throwaway') throw new Error('Only on a Windows computer that is thrown away: CONFLAB_CHECK_MACHINE=throwaway.');
    const desktop = path.join(ROOT, 'desktop');
    const script = path.join(HERE, 'installer.mjs');
    await npm('npm ci', ['ci', '--no-audit', '--no-fund'], { cwd: desktop, minutes: 10 });
    if (env.CONFLAB_INSTALLER !== 'published') await npm('build the installer', ['run', 'dist:win'], { cwd: desktop, minutes: 15 });
    if (await node('install', [script, 'install'], { minutes: 10 })) {
      const { exe } = JSON.parse(fs.readFileSync(path.join(OUT, 'installed.json'), 'utf8'));
      const more = { CONFLAB_APP_EXE: exe };
      // The same as npm run test:smoke.
      await tests('window tests on the installed app', ['--test'], { files: ['test/smoke.e2e.mjs'], cwd: desktop, minutes: 20, more });
      await node('pictures', [path.join(HERE, 'pictures.mjs')], { minutes: 6, more });
      await node('uninstall', [script, 'uninstall'], { minutes: 5 });
    }
  },

  async codex() {
    const at = path.join(temp, 'conflab-check-codex');
    fs.mkdirSync(at, { recursive: true });
    await npm(`Codex ${CODEX} from npm`, ['install', '--prefix', at, '--ignore-scripts', '--no-audit', '--no-fund', `@openai/codex@${CODEX}`], { cwd: at, minutes: 10 });
    await node('protection', [path.join(HERE, 'protection.mjs')], { minutes: 40, more: { CONFLAB_CHECK_CODEX: at } });
    const file = path.join(OUT, 'protection.txt');
    if (fs.existsSync(file)) texts.push({ text: fs.readFileSync(file, 'utf8'), ok: true });
  },
};

const job = process.argv[2];
if (!Object.hasOwn(JOBS, job)) {
  console.error(`One of: ${Object.keys(JOBS).join(', ')}`);
  process.exit(2);
}
if (windows) await step('this computer', 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'computer.ps1')], { minutes: 2 });
console.log(`Node ${process.version}, ${execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()}, ${os.availableParallelism()} processors`);
try { await JOBS[job](); } catch (err) { steps.push(`FAILED ${err.message}`); }

const text = [...texts.map((t) => t.text), `## Steps\n${steps.join('\n')}`].join('\n\n');
console.log(`\n\n${'='.repeat(80)}\n${text}`);
fs.writeFileSync(path.join(OUT, 'result.txt'), `${text}\n`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${text.replaceAll('```', "'''").slice(0, 900000)}\n\`\`\`\n`);
process.exit(steps.some((s) => s.startsWith('FAILED')) || texts.some((t) => !t.ok) ? 1 : 0);
