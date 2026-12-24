// Keeps what the run found: a line per check, the times, and the pictures of both sides.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleaned, need } from './computer.mjs';

const IN_A_ROW = 4;   // so many failures one after another, and the rest is not tried: the machine costs money
export class GiveUp extends Error {}

// labels: { mac: 'Mac · Karl', … }, what stands above each side's pictures; its keys end their names.
export function makeReport(out, labels) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const began = Date.now();
  const checks = [];
  const times = [];
  const notes = [];
  let failures = 0;
  let pictures = 0;
  const clock = () => `${((Date.now() - began) / 1000).toFixed(0).padStart(4)} s`;

  return {
    out,
    note(text) { notes.push(cleaned(text)); console.log(`${clock()}  ${cleaned(text)}`); },
    time(what, ms) { times.push([what, ms]); console.log(`${clock()}  ${what}: ${(ms / 1000).toFixed(1)} s`); },
    // Runs fn, which throws when the check failed. It may return a remark, or { fault }: what is wrong with
    // Conflab, known before, which does not fail the run.
    async check(what, fn) {
      let said = '';
      let ok = 'passed';
      try {
        said = (await fn()) ?? '';
        if (said.fault) { ok = 'KNOWN FAULT'; said = said.fault; }
      } catch (err) {
        if (err instanceof GiveUp) throw err;
        ok = 'FAILED';
        said = String(err.message).split('\n').slice(0, 4).join(' ');
      }
      said = cleaned(said);
      checks.push({ what, ok, said });
      console.log(`${clock()}  ${ok}  ${what}${said ? `  (${said})` : ''}`);
      failures = ok === 'FAILED' ? failures + 1 : 0;
      if (failures >= IN_A_ROW) throw new GiveUp(`${IN_A_ROW} checks in a row failed.`);
    },
    skip(what, why) { checks.push({ what, ok: 'skipped', said: why }); console.log(`${clock()}  skipped ${what}  (${why})`); },
    // A picture of each side, as NN-what-mac.png and NN-what-windows.png. pages: by the same keys as labels.
    async both(what, pages) {
      const n = String(++pictures).padStart(2, '0');
      await Promise.all(Object.entries(pages).map(async ([side, page]) => {
        try {
          const text = await page.evaluate(() => document.body.innerText);
          if (cleaned(text) !== text || /[\\/]Users[\\/]/i.test(text)) throw new Error('the page names this computer, its user or a real path');
          await page.screenshot({ path: path.join(out, `${n}-${what}-${side}.png`), animations: 'disabled', timeout: 15000 });
        } catch (err) { this.note(`No picture ${n}-${what}-${side}: ${String(err.message).split('\n')[0]}`); }
      }));
    },
    keep(name, bytes) { fs.writeFileSync(path.join(out, name), bytes); },
    // -> whether everything passed.
    finish(about) {
      const count = (ok) => checks.filter((c) => c.ok === ok).length;
      const cell = (s) => String(s).replaceAll('|', '\\|').replace(/\s+/g, ' ');
      const text = ['# Conflab between two computers', '', ...about.map(cleaned), '',
        `${count('passed')} passed, ${count('FAILED')} failed, ${count('KNOWN FAULT')} known faults, ${count('skipped')} skipped, in ${Math.round((Date.now() - began) / 1000)} seconds.`, '',
        '| | Check | Remark |', '|---|---|---|', ...checks.map((c) => `| ${/[A-Z]/.test(c.ok) ? `**${c.ok}**` : c.ok} | ${cell(c.what)} | ${cell(c.said)} |`),
        '', '## Times', '', '| From, to | Seconds |', '|---|---|', ...times.map(([what, ms]) => `| ${cell(what)} | ${(ms / 1000).toFixed(1)} |`),
        ...(notes.length ? ['', '## Notes', '', ...notes.map((n) => `- ${n}`)] : []), ''].join('\n');
      fs.writeFileSync(path.join(out, 'result.md'), text);
      return count('FAILED') === 0 && count('passed') > 0;
    },
    // Each pair in one picture, NN-what.png, made by an Electron without a window.
    join() {
      if (!pictures) return;
      const data = fs.mkdtempSync(path.join(os.tmpdir(), 'conflab-together-join-'));
      try {
        execFileSync(need('electron'), [path.join(path.dirname(fileURLToPath(import.meta.url)), 'join.cjs'), out, JSON.stringify(labels), data], { stdio: ['ignore', 'inherit', 'ignore'], timeout: 120000 });
      } finally { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    },
  };
}
