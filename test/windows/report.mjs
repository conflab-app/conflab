// A reporter for node --test that keeps a JSON line per test, for summary.mjs. The lines are written as the
// tests end, so a run that is cut short still says what it found, and which tests were going on: each says when
// it begins (`began`) and when it is over (`over`), by its place in the file.
import path from 'node:path';

const LINES = 40;

function textOf(error) {
  const cause = error?.cause ?? error;
  const text = (cause && typeof cause === 'object' ? cause.stack ?? cause.message : cause) ?? '';
  // Without the places inside Node itself.
  return String(text).split('\n').filter((l) => !/^\s+at .*node:internal/.test(l)).slice(0, LINES).join('\n');
}

export default async function* report(source) {
  const waiting = new Map();   // file -> tests whose parents are not reported yet: a parent comes after its children
  const said = new Map();      // file -> the end of its error output
  for await (const { type, data } of source) {
    // What a test says (t.diagnostic), not Node's own counts.
    if (type === 'test:diagnostic' && data.file && !/^(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(data.message)) yield `${JSON.stringify({ says: data.message, from: path.basename(data.file) })}\n`;
    if (type === 'test:stderr') said.set(data.file, ((said.get(data.file) ?? '') + data.message).slice(-3000));
    if (type === 'test:dequeue' && data.nesting === 0) yield `${JSON.stringify({ started: path.basename(data.file ?? data.name) })}\n`;
    if ((type === 'test:dequeue' || type === 'test:complete') && data.file && !data.file.endsWith(data.name)) {
      const at = `${data.line}:${data.column} ${data.name}`;
      yield `${JSON.stringify(type === 'test:dequeue' ? { began: at, nesting: data.nesting } : { over: at })}\n`;
    }
    if (type === 'test:summary' && !data.file) yield `${JSON.stringify({ end: data.counts })}\n`;
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const file = path.basename(data.file ?? '');
    const kids = waiting.get(file) ?? [];
    const error = data.details?.error;
    const own = { nesting: data.nesting, names: [data.name], ms: Math.round(data.details?.duration_ms ?? 0) };
    if (type === 'test:fail') own.failed = textOf(error);
    // The whole file failed, as when it cannot be loaded: why is only in what it printed.
    if (own.failed !== undefined && data.name === data.file) own.failed += `\n${said.get(data.file) ?? ''}`;
    else if (data.skip !== undefined) own.skipped = typeof data.skip === 'string' && data.skip ? data.skip : 'no reason given';
    let from = kids.length;
    while (from > 0 && kids[from - 1].nesting > data.nesting) kids[--from].names.unshift(data.name);
    // A parent that failed only because of a child says nothing new.
    if (error?.failureType !== 'subtestsFailed') kids.push(own);
    if (data.nesting === 0) {
      for (const { names, ms, failed, skipped } of kids) yield `${JSON.stringify({ file, name: names.join(' > '), ms, failed, skipped })}\n`;
      kids.length = 0;
    }
    waiting.set(file, kids);
  }
}
