// A live test of Conflab between this Mac and a Windows computer: both open the real desktop app on the same
// practice project, Karl here and Sam there, and this script works both.
//
//   node test/together/build.mjs                       first: builds the app here
//   node test/together/run.mjs <job address>           with the job "together" of .circleci/config.yml
//   node test/together/run.mjs <job address> --link    with the job "link": only the connection, no app
//   node test/together/run.mjs --local [--link]        without Windows: both sides on this Mac
//
// <job address>: what CircleCI prints for a job rerun with SSH, <job id>-0@ssh.circleci.com, alone or in its
// whole ssh line. Result: together-result/result.md and the pictures. At the end the job's last step is told to
// stop. CircleCI then keeps the machine 10 more minutes for another SSH connection (its documentation, "Debug with
// SSH"), at 40 credits a minute; only "Cancel" on its website ends it sooner. This script waits for it and says how
// long it was; Ctrl+C leaves that out.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { APP, makeComputer, need } from './computer.mjs';
import { freePort, makeLinks, pause } from './link.mjs';
import { HEADER } from './project.mjs';
import { makeReport } from './report.mjs';
import { steps } from './steps.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const local = args.includes('--local');
const linkOnly = args.includes('--link');
const user = args.map((a) => /\b([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+)\b/.exec(a)?.[1]).find(Boolean) ?? null;
if (local === Boolean(user)) {
  console.error('Give the address of a job rerun with SSH (<job id>-0@ssh.circleci.com), or --local.');
  process.exit(2);
}
if (!linkOnly && !fs.existsSync(APP)) {
  console.error('Build the app first: node test/together/build.mjs');
  process.exit(2);
}

// The other computer's name in file names and above the pictures.
const other = local ? 'second' : 'windows';
const report = makeReport(path.join(HERE, '..', '..', 'together-result'), { mac: 'Mac · Karl', [other]: local ? 'Second copy on the Mac · Sam' : 'Windows · Sam' });
const karl = makeComputer('Karl');
let helper = null;
let links = null;
let about = null;
let ended = false;

// Asks the other side's helper (side.mjs).
async function ask(method, name, body = null, ms = 60000) {
  const res = await fetch(`http://127.0.0.1:${links.ports.helper}/${name}`, {
    method, headers: { [HEADER]: '1' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(ms),
  });
  const answer = await res.json();
  if (!res.ok) throw new Error(`the other side: ${answer.problem}`);
  return answer;
}

// Tries again until fn does not throw.
async function again(what, minutes, fn) {
  const end = Date.now() + minutes * 60000;
  for (let said = null; ;) {
    try { return await fn(); } catch (err) {
      if (Date.now() > end) throw new Error(`${what}: ${err.message}`);
      if (err.message !== said) console.log(`waiting: ${what} (${said = err.message})`);
    }
    await pause(2000);
  }
}

async function connect() {
  const there = { helper: 47471, app: 47472 };
  if (local) {
    Object.assign(there, { helper: await freePort(), app: await freePort() });
    helper = spawn(process.execPath, [path.join(HERE, 'side.mjs'), '--minutes', '15', ...(linkOnly ? ['--link'] : [])], {
      env: { ...process.env, TOGETHER_PORT: String(there.helper), TOGETHER_APP_PORT: String(there.app) }, stdio: 'ignore',
    });
  }
  links = await makeLinks(user, there);
  await again('the connection', local ? 0.2 : 5, () => links.watch.open());
  // The machine may still be building its app.
  about = await again('the other side', local ? 0.5 : 15, () => ask('GET', 'state', null, 10000));
  await links.project.open();
}

async function checkLink() {
  await report.check('the project is cloned from here', async () => { await karl.clone(address()); });
  await report.check('5 MB go there and come back the same', async () => {
    const bytes = crypto.randomBytes(5e6);
    const began = Date.now();
    fs.writeFileSync(path.join(karl.root, 'large.bin'), bytes);
    await karl.git('add', '.');
    await karl.git('commit', '--quiet', '-m', 'Large');
    await karl.git('push', '--quiet', 'origin', 'HEAD:refs/heads/large');
    report.time('5 MB, sent', Date.now() - began);
    await ask('POST', 'clone');
    await ask('POST', 'git', { list: ['checkout', '--quiet', 'large'] });
    const [there] = (await ask('GET', 'files')).filter((f) => f.name === 'large.bin');
    if (there?.bytes !== bytes.toString('base64')) throw new Error('not the same bytes');
  });
  await report.check('a short question there and back', async () => {
    const all = [];
    for (let i = 0; i < 20; i++) { const began = Date.now(); await ask('GET', 'state'); all.push(Date.now() - began); }
    report.time('there and back, in the middle of 20', all.sort((a, b) => a - b)[10]);
  });
  await report.check('one way is cut and opened again while the other stays', async () => {
    await links.project.close();
    const cut = await karl.git('ls-remote', 'origin').then(() => false, () => true);
    if (!cut) throw new Error('the project could still be reached');
    await ask('GET', 'state');
    await links.project.open();
    await karl.git('ls-remote', 'origin');
  });
}
const address = () => `http://127.0.0.1:${links.ports.project}/practice/project.git`;

async function finish() {
  if (ended) return;
  ended = true;
  await karl.quit().catch(() => {});
  if (links) {
    const { text } = await ask('GET', 'log', null, 10000).catch(() => ({ text: '' }));
    if (text) fs.writeFileSync(path.join(report.out, `app-${other}.log`), text);
    await ask('POST', 'stop', {}, 10000).catch(() => {});
    await links.project.close();
    await links.watch.close();
  }
  if (helper && helper.exitCode === null) {
    const gone = new Promise((resolve) => { helper.once('exit', resolve); });
    setTimeout(() => helper.kill('SIGKILL'), 20000).unref();
    await gone;
  }
  await karl.remove().catch(() => {});
}
// How long the machine stays after the stop: it costs until then.
async function machineGone(workflow) {
  const began = Date.now();
  const minutes = () => ((Date.now() - began) / 60000).toFixed(1);
  console.log('The job was told to stop. CircleCI keeps the machine about 10 more minutes; "Cancel" on its website ends it now.');
  for (; Date.now() - began < 20 * 60000; await pause(20000)) {
    const said = await promisify(execFile)('circleci', ['workflow', 'get', workflow, '--json'], { timeout: 30000 }).then((r) => JSON.parse(r.stdout), () => null);
    if (!said?.status) { console.log('CircleCI does not tell this computer how the job is. Look on its website whether it has ended.'); return; }
    if (!/^(?:running|failing|on_hold)$/.test(said.status)) { console.log(`The machine is gone, ${minutes()} minutes after the stop (${said.status}).`); return; }
  }
  console.log(`THE JOB STILL RUNS ${minutes()} minutes after the stop. Cancel it on CircleCI's website: it costs until it ends.`);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { finish().finally(() => process.exit(1)); });

let ok = false;
try {
  await connect();
  if (linkOnly) await checkLink();
  else await steps({ report, karl, ask, links, other, about, address: address(), chromium: need('playwright-core').chromium });
} catch (err) {
  await report.check('the test went on to its end', () => { throw new Error(err.message); }).catch(() => {});
} finally {
  await finish();
  const lines = about ? [`The other side: ${about.system}, ${about.git}, core.autocrlf ${about.autocrlf}, core.longpaths ${about.longpaths}, Windows session ${about.session}.`] : [];
  if (local) lines.unshift('**Without Windows: both sides ran on this Mac.**', '');
  ok = report.finish(lines);
  try { report.join(); } catch (err) { console.log(`The pictures are not joined: ${err.message.split('\n')[0]}`); }
}
console.log(`\n${path.relative(process.cwd(), report.out)}/result.md`);
if (user && about?.workflow) await machineGone(about.workflow);
process.exit(ok ? 0 : 1);
