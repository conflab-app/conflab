// Stands in for the claude program: the stand-in of the tests (test/helpers/fake-claude.mjs), which can also
// write the hard files: [[hard files <folder>]] in the new prompt. No account, nothing leaves the computer.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hardFiles } from './files.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'helpers', 'fake-claude.mjs');
const child = spawn(process.execPath, [FAKE, ...process.argv.slice(2)], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
child.stdin.on('error', () => {});

let given = '';
process.stdin.setEncoding('utf8').on('data', (s) => { given += s; child.stdin.write(s); });
process.stdin.on('end', () => child.stdin.end());

// Asked for only at the very end of the input: before that is the conversation so far, whose prompts are done.
// The input is the text itself or a line of JSON that holds it, as fake-claude.mjs explains.
function asked() {
  let text = given;
  try { text = JSON.parse(given).message.content; } catch { /* the text itself */ }
  return /\[\[hard files (\w+)\]\]\s*$/.exec(text)?.[1];
}

function write(folder, session_id) {
  const said = [];
  hardFiles(folder).forEach(({ name, bytes, executable }, i) => {
    const file = path.join(process.cwd(), name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    if (executable) fs.chmodSync(file, 0o755);
    const id = `toolu_hard${i}`;
    const message = (type, content) => said.push(JSON.stringify({ type, parent_tool_use_id: null, session_id, message: { role: type, content: [content] } }));
    message('assistant', { type: 'tool_use', id, name: 'Write', input: { file_path: file } });
    message('user', { type: 'tool_result', tool_use_id: id, content: '', is_error: false });
  });
  return `${said.join('\n')}\n`;
}

// The files come right after the first line, the one that says how it started.
let first = '';
let begun = false;
child.stdout.setEncoding('utf8').on('data', (s) => {
  if (begun) { process.stdout.write(s); return; }
  first += s;
  const end = first.indexOf('\n') + 1;
  if (!end) return;
  begun = true;
  let start = null;
  try { start = JSON.parse(first.slice(0, end)); } catch { /* not a run */ }
  const folder = start?.subtype === 'init' ? asked() : null;
  process.stdout.write(first.slice(0, end) + (folder ? write(folder, start.session_id) : '') + first.slice(end));
});
child.on('close', (code) => {
  if (!begun) process.stdout.write(first);
  process.exitCode = code ?? 1;
});
