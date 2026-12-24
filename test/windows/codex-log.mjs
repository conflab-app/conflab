// Stands between Conflab and the real Codex: passes every line on and keeps it in CONFLAB_LOG_FILE, to see
// what each said when something is refused. The program is CONFLAB_REAL_PROGRAM.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const { CONFLAB_REAL_PROGRAM: program, CONFLAB_LOG_FILE: file, ...env } = process.env;
const child = spawn(program, process.argv.slice(2), { stdio: 'pipe', windowsHide: true, env });
fs.appendFileSync(file, `pid: ${child.pid}\n`);
const keep = (who, from, to) => {
  let rest = '';
  from.setEncoding('utf8').on('data', (s) => {
    to.write(s);
    const lines = (rest + s).split('\n');
    rest = lines.pop();
    for (const l of lines) fs.appendFileSync(file, `${who} ${l}\n`);
  });
  from.on('end', () => { if (rest) fs.appendFileSync(file, `${who} ${rest}\n`); });
};
keep('conflab:', process.stdin, child.stdin);
keep('codex:', child.stdout, process.stdout);
keep('codex, error:', child.stderr, process.stderr);
process.stdin.on('end', () => child.stdin.end());
child.stdin.on('error', () => {});
process.on('SIGTERM', () => child.kill());
child.on('error', (err) => { console.error(String(err)); process.exit(1); });
child.on('close', (code) => process.exit(code ?? 1));
