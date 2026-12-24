// A reporter for node --test: one line per test, `result <tab> ms <tab> file <tab> full name`, the
// full name with its parents (joined by " > "). Two runs hold the same tests when their sorted last
// columns are equal: node test/run.mjs --test-reporter=./test/helpers/list-reporter.mjs
import path from 'node:path';

const clean = (s) => s.replace(/\s+/g, ' ');

export default async function* list(source) {
  // A parent is reported after its children: they wait here, per file, for its name.
  const waiting = new Map();
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const file = path.basename(data.file ?? '');
    const kids = waiting.get(file) ?? [];
    const result = type === 'test:fail' ? 'FAIL' : data.skip !== undefined ? 'skip' : data.todo !== undefined ? 'todo' : 'pass';
    const own = { nesting: data.nesting, result, ms: Math.round(data.details.duration_ms), names: [clean(data.name)] };
    let from = kids.length;
    while (from > 0 && kids[from - 1].nesting > data.nesting) kids[--from].names.unshift(own.names[0]);
    kids.push(own);
    if (data.nesting === 0) {
      for (const t of kids) yield `${t.result}\t${t.ms}\t${file}\t${t.names.join(' > ')}\n`;
      kids.length = 0;
    }
    waiting.set(file, kids);
  }
}
