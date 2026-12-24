// The trail: Claude's notes and steps in order, with cleaned command output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OUT_LINES, OUT_CHARS, RAW_CHARS, NOTE_CHARS, TRAIL_ITEMS, LIVE_CHARS, SAVED_CHARS,
  cleanOutput, tailOutput, createTrail, dropFinalNote, fitTrail, sanitizeTrail, nameWords,
} from '../src/trail.mjs';

// Generous: this machine is sometimes heavily loaded. Bounded work takes a few milliseconds.
function quick(what, run, ms = 2000) {
  const started = Date.now();
  const result = run();
  const took = Date.now() - started;
  assert.ok(took < ms, `${what} took ${took} ms`);
  return result;
}

test('cleanOutput normalises line ends and drops colour codes and control characters', () => {
  assert.equal(cleanOutput('a\r\nb\rc'), 'a\nb\nc');
  assert.equal(cleanOutput('\u001b[32mok\u001b[0m 1\u0007\u0000'), 'ok 1');
  assert.equal(cleanOutput('tab\there'), 'tab\there');
});

test('cleanOutput runs the caller\'s path cleaner first', () => {
  const paths = (s) => s.replaceAll('/Users/karl/proj', '.').replaceAll('/Users/karl', '~');
  assert.equal(cleanOutput('in /Users/karl/proj/src and /Users/karl/.npmrc', { paths }), 'in ./src and ~/.npmrc');
});

test('cleanOutput replaces the user name and the computer name as whole words', () => {
  const o = { user: 'karlo', host: 'Karlos-MacBook.local' };
  assert.equal(cleanOutput('-rw-r--r--  1 karlo  staff  12 a.txt', o), '-rw-r--r--  1 <user>  staff  12 a.txt');
  assert.equal(cleanOutput('host karlos-macbook.local and Karlos-MacBook', o), 'host <computer> and <computer>');
  assert.equal(cleanOutput('karlova and unkarlo stay', o), 'karlova and unkarlo stay');
});

test('cleanOutput leaves the words of the person\'s own name', () => {
  const reply = 'Tobias, I updated the tests as Karl asked. Over to Tobias.';
  const mine = { user: 'tobias', host: 'DESKTOP-ABC1234' };
  assert.equal(cleanOutput(reply, mine), '<user>, I updated the tests as Karl asked. Over to <user>.');
  const shared = ['tobias', 'miller'];
  assert.equal(cleanOutput(reply, { ...mine, shared }), reply);
  // Paths are still shortened, and a user name that is not part of a name is still replaced.
  const paths = (s) => s.replaceAll('/Users/tobias/proj', '.').replaceAll('/Users/tobias', '~');
  assert.equal(cleanOutput('Tobias changed /Users/tobias/proj/a.txt', { ...mine, shared, paths }), 'Tobias changed ./a.txt');
  assert.equal(cleanOutput('files owned by zedkarl', { user: 'zedkarl', shared }), 'files owned by <user>');
  // A computer named after me: its short name is my name, its full name is still replaced.
  assert.equal(cleanOutput('Tobias on Tobias.local', { host: 'Tobias.local', shared }), 'Tobias on <computer>');
  // Compared in any letter case.
  assert.equal(cleanOutput('TOBIAS', { user: 'Tobias', shared: ['tobias'] }), 'TOBIAS');
});

test('nameWords: every word of every name, in small letters, split at spaces and punctuation', () => {
  assert.deepEqual(nameWords(['Tobias Miller', 'Karl  Example']), ['tobias', 'miller', 'karl', 'example']);
  assert.deepEqual(nameWords(['Jean-Luc', 'karl.e', 'Ana (Lab)']), ['jean-luc', 'jean', 'luc', 'karl.e', 'karl', 'e', 'ana', 'lab']);
  assert.deepEqual(nameWords([7, null, '', '  ']), []);
  assert.deepEqual(nameWords('Karl'), []);
});

test('cleanOutput leaves generic or short names alone', () => {
  for (const user of ['dev', 'test', 'root', 'admin', 'user', 'ab']) {
    assert.equal(cleanOutput(`${user} dependencies for ${user}`, { user }), `${user} dependencies for ${user}`);
  }
});

test('cleanOutput blanks things that look like secrets', () => {
  const gone = (text, secret) => {
    const out = cleanOutput(text);
    assert.ok(!out.includes(secret), `${JSON.stringify(out)} still has ${secret}`);
    return out;
  };
  gone('token ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghijklmnopqrstuvwxyz0123456789');
  gone('github_pat_11ABCDEFG0abcdefghijklmnop_qrstuv', '11ABCDEFG0abcdefghijklmnop_qrstuv');
  gone('glpat-abcdefghijklmnopqrst', 'abcdefghijklmnopqrst');
  gone('xoxb-123456789012-abcdefghijkl', '123456789012-abcdefghijkl');
  gone('AKIAABCDEFGHIJKLMNOP is the id', 'AKIAABCDEFGHIJKLMNOP');
  gone('key sk-abcdefghijklmnopqrstuvwx', 'abcdefghijklmnopqrstuvwx');
  gone('Authorization: Bearer abc.def.ghi-123', 'abc.def.ghi-123');
  gone('curl -H "authorization: Basic dXNlcjpwYXNz"', 'dXNlcjpwYXNz');
  gone('https://bob:hunter2@example.com/repo.git', 'hunter2');
  assert.equal(gone('DB_PASSWORD=hunter2 next', 'hunter2'), 'DB_PASSWORD=<secret> next');
  assert.equal(gone('"api_key": "abc123xyz"', 'abc123xyz'), '"api_key": <secret>');
  gone("export SECRET_TOKEN='s3cr3t value'", 's3cr3t value');
});

test('cleanOutput leaves ordinary text that only looks similar', () => {
  for (const text of [
    'reset your password on the settings page',
    'tests 325, pass 324, fail 0',
    'the task-list has 3 risk-free items',
    'see https://example.com/a?b=1',
    'commit 931cd84 by Tobias',
  ]) assert.equal(cleanOutput(text), text);
});

test('cleanOutput leaves a type name or an empty value after a secret-like name, and nothing more', () => {
  for (const text of [
    'password: string',
    '  token: str = None',
    'apiKey?: string;',
    'secret: boolean,',
    'function login(password: string) {',
    'access_key: Buffer | null',
    'SECRET_KEY=null',
    'auth_token = None',
    'password: undefined;',
  ]) assert.equal(cleanOutput(text), text);
  for (const [text, want] of [
    ['password: string123', 'password: <secret>'],
    ['password: "string"', 'password: <secret>'],
    ["password: 'None'", 'password: <secret>'],
    ['password: string|hunter2', 'password: <secret>'],
    ['password: string-x', 'password: <secret>'],
    ['password: STRING', 'password: <secret>'],
    ['password: none', 'password: <secret>'],
    ['password=hunter2', 'password=<secret>'],
    ['token: abcDEF123456', 'token: <secret>'],
    ['SECRET_KEY=null0', 'SECRET_KEY=<secret>'],
    ['api_key=nullnull', 'api_key=<secret>'],
  ]) assert.equal(cleanOutput(text), want, text);
});

test('cleanOutput keeps the backticks that close a code span after a blanked value, and only those', () => {
  assert.equal(cleanOutput('Set `API_TOKEN=abc123` and go'), 'Set `API_TOKEN=<secret>` and go');
  assert.equal(cleanOutput('```\nPASSWORD=hunter2```'), '```\nPASSWORD=<secret>```');
  assert.equal(cleanOutput('send `Authorization: Bearer abc.def.ghi` now'), 'send `Authorization: <secret>` now');
  // A backtick inside the value is part of it: all of it is blanked.
  assert.equal(cleanOutput('API_TOKEN=abc`def'), 'API_TOKEN=<secret>');
  assert.equal(cleanOutput('`API_TOKEN=ab`cd`'), '`API_TOKEN=<secret>`');
  assert.ok(!cleanOutput('`API_TOKEN=ab`cd`').includes('ab'));
  // Any other character at the end is still taken as part of the secret.
  assert.equal(cleanOutput('API_TOKEN=abc123)'), 'API_TOKEN=<secret>');
  assert.equal(cleanOutput('authorization: abc123]'), 'authorization: <secret>');
});

test('cleanOutput keeps a listed word only when it is the whole value, and masks a value given after a type', () => {
  // A listed word that only starts a longer value is masked as before.
  for (const [text, want] of [
    ['password: true,abc123', 'password: <secret>,abc123'],
    ['DB_PASSWORD=None;rest', 'DB_PASSWORD=<secret>;rest'],
    ['password: string|"hunter2"', 'password: <secret>"hunter2"'],
    ['password: string"x"', 'password: <secret>"x"'],
  ]) assert.equal(cleanOutput(text), want, text);
  for (const text of [
    'f(password: string, name: string)',
    '(password: string, name: string)',
    'apiKey?: string;\nnext',
    'token: str',
    'token: str = None',
    'secret: boolean = false,',
    'def f(password: str = None, token: str = None)',
    // A colon right after a closing bracket ends a Python signature.
    'def f(token: str = None):',
    'def f(token: str):\n    pass',
  ]) assert.equal(cleanOutput(text), text);
  // A value after the type is masked as a first value is.
  for (const [text, want] of [
    ['const password: string = "hunter2";', 'const password: string = <secret>;'],
    ["password: str = 'hunter2'", 'password: str = <secret>'],
    ['apiKey: string = process.env.KEY', 'apiKey: string = <secret>'],
    ['password: str = None,abc', 'password: str = <secret>,abc'],
    ['password: str = `whoami`', 'password: str = <secret>'],
    // A word with more after it than the listed punctuation is one value: masked whole.
    ['def f(token: str = None):abc', 'def f(token: str = <secret>'],
    ['password: None):abc', 'password: <secret>'],
    ['password: None: abc', 'password: <secret> abc'],
    ['password: str:', 'password: <secret>'],
    ['password = getPassword()', 'password = <secret>'],
    // Another name set after the type is still found.
    ['password: string = mytoken = xyz', 'password: string = mytoken = <secret>'],
    ["password: string = mytoken' = xyz", "password: string = mytoken' = <secret>"],
  ]) assert.equal(cleanOutput(text), want, text);
  quick('a type then a long run of spaces', () => cleanOutput(`password: string${' '.repeat(RAW_CHARS)}x`));
  quick('many types in a row', () => cleanOutput('token: str '.repeat(RAW_CHARS / 11)));
  quick('a type then a long value', () => cleanOutput(`password: str = ${'a'.repeat(RAW_CHARS)}`));
});

test('cleanOutput does not take a second secret-like name as the value after a type: its value is still masked', () => {
  for (const [text, want] of [
    ['password: string = mytoken= hunter2', 'password: string = mytoken= <secret>'],
    ['password: string = mytoken: hunter2', 'password: string = mytoken: <secret>'],
    ['password: str = API_TOKEN= Zq6', 'password: str = API_TOKEN= <secret>'],
    ['password: str = token="hunter2"', 'password: str = token=<secret>'],
    ["password: str = token='hunter2'", 'password: str = token=<secret>'],
    ['password: str =\ntoken: hunter2', 'password: str =\ntoken: <secret>'],
    ['password: str = "a"token="hunter2"', 'password: str = "a"token=<secret>'],
    ['password: str = hunter2:', 'password: str = <secret>'],
  ]) assert.equal(cleanOutput(text), want, text);
  assert.equal(cleanOutput('def f(token: str = None):'), 'def f(token: str = None):');
});

test('cleanOutput blanks a value in backticks whole: no backtick of it is left', () => {
  assert.equal(cleanOutput('TOKEN=`whoami`'), 'TOKEN=<secret>');
  assert.equal(cleanOutput('Authorization: `abc123`'), 'Authorization: <secret>');
  assert.equal(cleanOutput('`API_TOKEN=abc123`'), '`API_TOKEN=<secret>`');
  assert.equal(cleanOutput('`Authorization: abc123`'), '`Authorization: <secret>`');
});

test('cleanOutput does bounded work on one long line of name-like characters', () => {
  const dashes = '-'.repeat(RAW_CHARS);
  assert.equal(quick('dashes', () => cleanOutput(dashes)), dashes);
  const dotted = 'a.'.repeat(RAW_CHARS / 2);
  assert.equal(quick('a.a.', () => cleanOutput(dotted)), dotted);
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const blob = Array.from({ length: RAW_CHARS }, (_, i) => ALPHABET[(i * 37 + (i >> 3)) % 64]).join('');
  quick('base64url blob', () => cleanOutput(blob));
});

test('cleanOutput still blanks secrets behind long ordinary names', () => {
  assert.equal(cleanOutput('MY_SERVICE_DATABASE_PASSWORD=hunter2'), 'MY_SERVICE_DATABASE_PASSWORD=<secret>');
  assert.equal(cleanOutput(`${'X_'.repeat(50)}PASSWORD=hunter2`), `${'X_'.repeat(50)}PASSWORD=<secret>`);
  assert.equal(cleanOutput('https://user:hunter2@example.com/x'), 'https://user:<secret>@example.com/x');
});

test('cleanOutput blanks a URL password with an empty user, and leaves ports and scp addresses', () => {
  assert.equal(cleanOutput('redis://:hunter2@cache:6379'), 'redis://:<secret>@cache:6379');
  for (const text of ['https://example.com:8080/x@y', 'git@github.com:owner/repo.git']) {
    assert.equal(cleanOutput(text), text);
  }
  quick('empty users', () => cleanOutput('a://:'.repeat(RAW_CHARS / 5)));
  quick('empty user, long password', () => cleanOutput('a://:' + 'c'.repeat(RAW_CHARS)));
});

test('a private key block is blanked whole, also when it has no end', () => {
  const body = Array.from({ length: 60 }, (_, i) => `MIIEv${i}abcdefghijklmnopqrstuvwxyz`).join('\n');
  const whole = `before\n-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\nafter`;
  assert.equal(cleanOutput(whole), 'before\n<private key>\nafter');
  assert.equal(cleanOutput(`x\n-----BEGIN RSA PRIVATE KEY-----\n${body}`), 'x\n<private key>');
});

test('tailOutput keeps the last 40 lines and at most 4000 characters', () => {
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
  const t = tailOutput(lines.join('\n') + '\n\n');
  assert.equal(t.cut, true);
  assert.deepEqual(t.out.split('\n'), lines.slice(-OUT_LINES));
  assert.deepEqual(tailOutput('a\nb'), { out: 'a\nb', cut: false });
  const wide = tailOutput('x'.repeat(OUT_CHARS + 50));
  assert.equal(wide.out.length, OUT_CHARS);
  assert.equal(wide.cut, true);
});

test('createTrail keeps notes and steps in order and attaches output by id', () => {
  const seen = [];
  const t = createTrail({ cleanOut: (s) => s.toUpperCase(), onChange: (index, item) => seen.push([index, item.k]) });
  t.note('I will look around.');
  t.step('t1', 'Ran ls', { output: true });
  t.step('t2', 'Read a.txt', { output: false });
  t.result('t2', 'file body', false);
  t.result('t1', 'a.txt\nb.txt\n', false);
  t.note('Two files.');
  assert.deepEqual(t.items(), [
    { k: 'note', text: 'I will look around.' },
    { k: 'step', label: 'Ran ls', out: 'A.TXT\nB.TXT', ended: true },
    { k: 'step', label: 'Read a.txt', ended: true },
    { k: 'note', text: 'Two files.' },
  ]);
  // Every result is told, also one that adds no output (Read a.txt): the step has ended.
  assert.deepEqual(seen, [[0, 'note'], [1, 'step'], [2, 'step'], [2, 'step'], [1, 'step'], [3, 'note']]);
});

test('createTrail: failed and denied steps, array content, and results it cannot place', () => {
  const t = createTrail({});
  t.step('a', 'Ran npm test', { output: true });
  t.step('b', 'Ran curl x', { output: true });
  t.step('c', 'Ran echo', { output: true });
  t.result('a', [{ type: 'text', text: 'one' }, { type: 'image', source: {} }, { type: 'text', text: 'two' }], true);
  t.denied('b');
  t.result('c', { nope: true }, false);
  t.result('zzz', 'orphan', false);
  t.result(undefined, 'orphan', false);
  t.denied('zzz');
  assert.deepEqual(t.items(), [
    { k: 'step', label: 'Ran npm test', out: 'one\ntwo', failed: true, ended: true },
    { k: 'step', label: 'Ran curl x', denied: true },
    { k: 'step', label: 'Ran echo', ended: true },
  ]);
});

test('createTrail marks a step as ended when its result arrives, whatever the result', () => {
  const seen = [];
  const t = createTrail({ onChange: (index, item) => seen.push([index, { ...item }]) });
  t.step('out', 'Ran ls', { output: true });
  t.step('quiet', 'Ran mkdir build', { output: true });
  t.step('blank', 'Ran git add -A', { output: true });
  t.step('fail', 'Ran false', { output: true });
  t.step('open', 'Ran npm test', { output: true });
  t.result('out', 'a.txt', false);
  t.result('quiet', '', false);
  t.result('blank', '  \n', false);
  t.result('fail', '', true);
  assert.deepEqual(t.items(), [
    { k: 'step', label: 'Ran ls', out: 'a.txt', ended: true },
    { k: 'step', label: 'Ran mkdir build', ended: true },
    { k: 'step', label: 'Ran git add -A', ended: true },
    { k: 'step', label: 'Ran false', failed: true, ended: true },
    { k: 'step', label: 'Ran npm test' },
  ], 'no result yet: not ended');
  // The page hears of each end, the quiet ones included.
  assert.deepEqual(seen.slice(5).map(([i, item]) => [i, item.ended]), [[0, true], [1, true], [2, true], [3, true]]);
  // A second result for the same step changes nothing and is not told again.
  t.result('quiet', '', false);
  assert.equal(seen.length, 9);
  // Booleans only: nothing of the result's content is kept that was not kept before.
  assert.deepEqual(Object.keys(t.items()[1]).sort(), ['ended', 'k', 'label']);
});

test('the ended mark survives fitting and being read back; an older Conflab drops it and keeps the step', () => {
  const items = [{ k: 'step', label: 'Ran mkdir build', ended: true }, { k: 'step', label: 'Ran npm test' }];
  assert.deepEqual(sanitizeTrail(fitTrail(items, LIVE_CHARS)), items, 'the live publish, read by the other person');
  assert.deepEqual(sanitizeTrail(fitTrail(items, SAVED_CHARS)), items, 'the saved reply, read back');
  assert.deepEqual(sanitizeTrail([{ k: 'step', label: 'Ran x', ended: 'yes' }]), [{ k: 'step', label: 'Ran x' }], 'only true');
});

test('createTrail cleans before it shortens, so a long private key does not leak its tail', () => {
  const t = createTrail({ cleanOut: (s) => cleanOutput(s) });
  const body = Array.from({ length: 80 }, (_, i) => `KEYLINE${i}`).join('\n');
  t.step('k', 'Ran cat key', { output: true });
  t.result('k', `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`, false);
  assert.deepEqual(t.items(), [{ k: 'step', label: 'Ran cat key', out: '<private key>', ended: true }]);
});

test('createTrail does bounded work on very large output', () => {
  const t = createTrail({ cleanOut: (s) => cleanOutput(s) });
  t.step('big', 'Ran yes', { output: true });
  const started = Date.now();
  t.result('big', 'y '.repeat(3 * 1024 * 1024), false);
  assert.ok(Date.now() - started < 2000, 'took too long');
  const [step] = t.items();
  assert.equal(step.out.length, OUT_CHARS);
  assert.equal(step.cut, true);
});

test('createTrail does bounded work on one very long line', () => {
  const t = createTrail({ cleanOut: (s) => cleanOutput(s) });
  t.step('long', 'Ran a long line', { output: true });
  quick('3,000,000 dashes', () => t.result('long', '-'.repeat(3_000_000), false));
  const [step] = t.items();
  assert.equal(step.out, '-'.repeat(OUT_CHARS));
  assert.equal(step.cut, true);
});

test('a secret on the line the raw window cuts through is not shared', () => {
  // Cleaning shrinks the window, so what is left of a cut line can land in the shared tail.
  const oneLine = 'progress\nDB_PASSWORD=hunter2hunter2' + '\u001b[2K'.repeat(49996) + '\u0000'.repeat(2);
  const laterLines = 'x\nDB_PASSWORD=hunter2hunter2' + '\u001b[2K'.repeat(49996) + '\nok\n';
  for (const raw of [oneLine, laterLines]) {
    assert.ok(raw.length > RAW_CHARS);
    const t = createTrail({ cleanOut: (s) => cleanOutput(s) });
    t.step('x', 'Ran x', { output: true });
    t.result('x', raw, false);
    const shared = JSON.stringify(t.items());
    assert.ok(!shared.includes('hunter2'), `${shared} still has hunter2`);
  }
  const t = createTrail({ cleanOut: (s) => cleanOutput(s) });
  t.step('x', 'Ran x', { output: true });
  t.result('x', laterLines, false);
  assert.deepEqual(t.items(), [{ k: 'step', label: 'Ran x', out: 'ok', cut: true, ended: true }]);
  // Nothing of it is left to share, but the step still says its output was cut.
  const nothing = createTrail({ cleanOut: (s) => cleanOutput(s) });
  nothing.step('x', 'Ran x', { output: true });
  nothing.result('x', oneLine, false);
  assert.deepEqual(nothing.items(), [{ k: 'step', label: 'Ran x', cut: true, ended: true }]);
});

test('a long single line is shared the same with or without a line break at its end', () => {
  const run = (raw) => {
    const t = createTrail({ cleanOut: (s) => cleanOutput(s) });
    t.step('x', 'Ran x', { output: true });
    t.result('x', raw, false);
    return t.items()[0];
  };
  const z = 'z'.repeat(RAW_CHARS + 10);
  for (const line of [z, '{"a":' + '[1,2,3],'.repeat(40000) + '0}']) {
    const bare = run(line);
    assert.equal(bare.out.length, OUT_CHARS);
    assert.equal(bare.cut, true);
    assert.deepEqual(run(line + '\n'), bare);
    assert.deepEqual(run(line + '\r\n'), bare);
  }
  assert.deepEqual(run(z + '\nok\n'), { k: 'step', label: 'Ran x', out: 'ok', cut: true, ended: true });
});

test('createTrail cuts a long note, and past twice the limit drops the oldest, counting them in one gap first', () => {
  const t = createTrail({});
  t.note('n'.repeat(NOTE_CHARS + 10));
  assert.equal(t.items()[0].text.length, NOTE_CHARS);
  for (let i = 0; i < TRAIL_ITEMS * 3; i++) t.step(`s${i}`, `Ran ${i}`, { output: false });
  const items = t.items();
  assert.equal(items[0].k, 'gap');
  assert.equal(items[0].n + items.length - 1, TRAIL_ITEMS * 3 + 1);
  assert.deepEqual(items.at(-1), { k: 'step', label: `Ran ${TRAIL_ITEMS * 3 - 1}` });
});

test('a note longer than the note limit is marked as shortened, also once fitted and read back', () => {
  const t = createTrail({});
  const long = 'n'.repeat(10823);
  t.note(long);
  t.note('Short.');
  t.note('m'.repeat(NOTE_CHARS));
  const items = t.items();
  assert.deepEqual(items, [
    { k: 'note', text: long.slice(0, NOTE_CHARS), cut: true },
    { k: 'note', text: 'Short.' },
    { k: 'note', text: 'm'.repeat(NOTE_CHARS) },
  ]);
  const saved = sanitizeTrail(fitTrail(items, SAVED_CHARS));
  assert.deepEqual(saved, items);
  // Only true is kept from a trail someone else wrote.
  assert.deepEqual(sanitizeTrail([{ k: 'note', text: 'x', cut: 'yes' }, { k: 'note', text: 'y', cut: 1 }]),
    [{ k: 'note', text: 'x' }, { k: 'note', text: 'y' }]);
  // A shortened note is still the final reply when the reply starts with it.
  assert.deepEqual(dropFinalNote(items.slice(0, 1), long), []);
});

// What the engine and the page hold while a turn runs: an item set at its index, or the whole
// trail again when the oldest were dropped and every index moved.
function mirrored() {
  const m = { list: [], longest: 0 };
  m.onChange = (index, item) => { m.list[index] = item; m.longest = Math.max(m.longest, m.list.length); };
  m.onDrop = (items) => { m.list = items; m.longest = Math.max(m.longest, items.length); };
  return m;
}
const nth = (i) => (i % 2 ? { k: 'step', label: `Ran ${i}` } : { k: 'note', text: `n${i}` });

test('a very long turn: 2,000 notes and steps keep the newest, in order, after one gap that counts the rest, also once fitted and read back', () => {
  const m = mirrored();
  const t = createTrail({ onChange: m.onChange, onDrop: m.onDrop });
  for (let i = 0; i < 2000; i++) {
    if (i % 2) t.step(`s${i}`, `Ran ${i}`);
    else t.note(`n${i}`);
  }
  // Empty notes and steps without a label were never items, so they are not counted.
  t.note('  ');
  t.step('x', '');
  const items = t.items();
  assert.equal(items[0].k, 'gap');
  assert.equal(items.filter((i) => i.k === 'gap').length, 1);
  assert.equal(items[0].n + items.length - 1, 2000, 'every item is kept or counted, once');
  assert.deepEqual(items.slice(1), Array.from({ length: items.length - 1 }, (_, i) => nth(items[0].n + i)));
  assert.ok(items.length - 1 >= TRAIL_ITEMS, 'all that is ever saved or published is held');
  assert.deepEqual(m.list, items, 'what was told adds up to the trail');

  const saved = fitTrail(items, SAVED_CHARS);
  assert.equal(saved.length, TRAIL_ITEMS + 1);
  assert.deepEqual(saved[0], { k: 'gap', n: 2000 - TRAIL_ITEMS });
  assert.deepEqual(saved.slice(1), Array.from({ length: TRAIL_ITEMS }, (_, i) => nth(2000 - TRAIL_ITEMS + i)));
  assert.deepEqual(fitTrail(saved, SAVED_CHARS), saved, 'fitting again changes nothing');
  assert.deepEqual(sanitizeTrail(saved), saved, 'read back by someone else, the gap and all 400 items stay');
  const live = fitTrail(sanitizeTrail(fitTrail(items, LIVE_CHARS)), LIVE_CHARS);
  assert.deepEqual(live, saved, 'published and read back the same');

  // Squeezed hard: one gap first still counts every item left out; steps go before notes,
  // so the newest note stays.
  const small = fitTrail(items, 300);
  assert.ok(JSON.stringify(small).length <= 300, JSON.stringify(small));
  assert.equal(small[0].k, 'gap');
  assert.equal(small.filter((i) => i.k === 'gap').length, 1);
  assert.equal(small[0].n + small.length - 1, 2000);
  assert.deepEqual(small.at(-1), nth(1998));
  assert.deepEqual(sanitizeTrail(small), small);
});

test('an endless turn holds no more than twice the limit, and its gap keeps counting', () => {
  const m = mirrored();
  const t = createTrail({ onChange: m.onChange, onDrop: m.onDrop });
  for (let i = 0; i < 20000; i++) t.step(`s${i}`, `Ran ${i}`, { output: true });
  const items = t.items();
  assert.ok(items.length <= TRAIL_ITEMS * 2 + 1, String(items.length));
  assert.ok(m.longest <= TRAIL_ITEMS * 2 + 1, String(m.longest));
  assert.equal(items[0].n + items.length - 1, 20000);
  assert.deepEqual(m.list, items);
  // The output of a step long dropped finds nothing to change.
  const told = m.list;
  t.result('s5', 'late', false);
  t.denied('s5');
  assert.equal(m.list, told);
  assert.deepEqual(t.items(), items);
});

test('a step\'s output that arrives after older items were dropped lands on that step', () => {
  const m = mirrored();
  const t = createTrail({ onChange: m.onChange, onDrop: m.onDrop });
  for (let i = 0; i < TRAIL_ITEMS * 2 - 1; i++) t.note(`n${i}`);
  t.step('late', 'Ran make', { output: true });
  t.step('refused', 'Ran curl', { output: true });   // the item that drops the oldest
  assert.equal(t.items()[0].k, 'gap');
  t.result('late', 'built', true);
  t.denied('refused');
  t.note('after');
  const items = t.items();
  const at = items.findIndex((i) => i.label === 'Ran make');
  assert.deepEqual(items[at], { k: 'step', label: 'Ran make', out: 'built', failed: true, ended: true });
  assert.deepEqual(items[at + 1], { k: 'step', label: 'Ran curl', denied: true });
  assert.deepEqual(items.at(-1), { k: 'note', text: 'after' });
  assert.equal(items[0].n + items.length - 1, TRAIL_ITEMS * 2 + 2);
  assert.deepEqual(m.list, items, 'the change was told at the step\'s index as it is now');
});

test('fitTrail keeps a gap that ends a trail written by an earlier Conflab, which stopped recording', () => {
  const items = [...Array.from({ length: TRAIL_ITEMS * 2 }, (_, i) => ({ k: 'note', text: `n${i}` })), { k: 'gap', n: 200 }];
  const saved = fitTrail(items, SAVED_CHARS);
  assert.equal(saved.length, TRAIL_ITEMS + 2);
  assert.deepEqual(saved[0], { k: 'gap', n: 400 });
  assert.deepEqual(saved[1], { k: 'note', text: 'n400' });
  assert.deepEqual(saved.at(-2), { k: 'note', text: 'n799' });
  assert.deepEqual(saved.at(-1), { k: 'gap', n: 200 });
  assert.deepEqual(fitTrail(saved, SAVED_CHARS), saved, 'fitting again changes nothing');
  assert.deepEqual(sanitizeTrail(saved), saved, 'read back by someone else, both gaps and all 400 items stay');
  const small = fitTrail(items, 300);
  assert.ok(JSON.stringify(small).length <= 300, JSON.stringify(small));
  assert.deepEqual(small.at(-1), { k: 'gap', n: 200 });
  assert.equal(small[0].n + small.length - 2, TRAIL_ITEMS * 2);
  assert.deepEqual(small.at(-2), { k: 'note', text: 'n799' });
});

test('dropFinalNote removes the last note only when it is the final answer', () => {
  const strip = (s) => s.replace(/\nSUMMARY:.*$/, '');
  const items = [{ k: 'note', text: 'first' }, { k: 'step', label: 'Ran x' }, { k: 'note', text: 'Done.\nSUMMARY: did it' }];
  assert.deepEqual(dropFinalNote(items, 'Done.', strip), items.slice(0, 2));
  assert.deepEqual(dropFinalNote(items, 'Something else', strip), items);
  assert.deepEqual(dropFinalNote(items.slice(0, 2), 'Done.', strip), items.slice(0, 2));
  assert.deepEqual(dropFinalNote([], 'Done.'), []);
  // A trail that ends with a gap: the final answer was never recorded, so nothing is dropped.
  const full = [{ k: 'note', text: 'Done.' }, { k: 'gap', n: 3 }];
  assert.deepEqual(dropFinalNote(full, 'Done.'), full);
});

test('dropFinalNote: a note cut at the note limit is the final answer when the answer starts with it', () => {
  const answer = 'a'.repeat(NOTE_CHARS + 1000);
  const cut = [{ k: 'step', label: 'Ran x' }, { k: 'note', text: answer.slice(0, NOTE_CHARS) }];
  assert.deepEqual(dropFinalNote(cut, answer), cut.slice(0, 1));
  assert.deepEqual(dropFinalNote(cut, `b${answer}`), cut);
  // A short note is still compared whole: being the start of the answer is not enough.
  const short = [{ k: 'note', text: 'Done' }];
  assert.deepEqual(dropFinalNote(short, 'Done and more.'), short);
});

test('fitTrail drops the oldest output first, then the oldest steps, then the oldest notes', () => {
  const items = [
    { k: 'note', text: 'n1' },
    { k: 'step', label: 's1', out: 'o'.repeat(300) },
    { k: 'step', label: 's2', out: 'p'.repeat(300) },
    { k: 'note', text: 'n2' },
  ];
  assert.deepEqual(fitTrail(items, 100000), items);
  const a = fitTrail(items, 500);
  assert.deepEqual(a, [items[0], { k: 'step', label: 's1', cut: true }, items[2], items[3]]);
  const b = fitTrail(items, 90);
  assert.deepEqual(b, [{ k: 'gap', n: 2 }, { k: 'note', text: 'n1' }, { k: 'note', text: 'n2' }]);
  const c = fitTrail(items, 45);
  assert.deepEqual(c, [{ k: 'gap', n: 3 }, { k: 'note', text: 'n2' }]);
  assert.equal(items[1].out.length, 300, 'the input is not changed');
});

test('fitTrail keeps the newest items when there are too many', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ k: 'step', label: `s${i}` }));
  assert.deepEqual(fitTrail(items, 100000, 3), [{ k: 'gap', n: 7 }, ...items.slice(7)]);
});

test('fitTrail does work in proportion to the list', () => {
  const notes = Array.from({ length: TRAIL_ITEMS }, () => ({ k: 'note', text: 'n'.repeat(NOTE_CHARS) }));
  const fitted = quick('the largest trail to a live snapshot', () => fitTrail(notes, LIVE_CHARS));
  assert.ok(JSON.stringify(fitted).length <= LIVE_CHARS);
  assert.deepEqual(fitted, [{ k: 'gap', n: TRAIL_ITEMS - 7 }, ...notes.slice(-7)]);
  // Larger than a real trail, so that work growing with the square of the list shows.
  const steps = Array.from({ length: 5000 }, (_, i) => ({ k: 'step', label: `s${i}`, out: 'o'.repeat(1000) }));
  const kept = quick('5,000 steps', () => fitTrail(steps, LIVE_CHARS, steps.length));
  assert.ok(JSON.stringify(kept).length <= LIVE_CHARS);
  // Even bare, 5,000 steps do not fit, so every output went before the oldest steps did.
  assert.deepEqual(kept.at(-1), { k: 'step', label: 's4999', cut: true });
});

test('sanitizeTrail keeps only well-formed items, within the limits', () => {
  assert.deepEqual(sanitizeTrail(null), []);
  assert.deepEqual(sanitizeTrail('x'), []);
  assert.deepEqual(sanitizeTrail([
    { k: 'note', text: 'ok' },
    { k: 'note', text: { evil: 1 } },
    { k: 'step', label: 'Ran ls', out: 'a', cut: 1, failed: 'yes', denied: true, extra: 'x' },
    { k: 'step', label: 7 },
    { k: 'gap', n: 3 },
    { k: 'gap', n: -1 },
    { k: 'other' },
    null,
    'text',
  ]), [
    { k: 'note', text: 'ok' },
    { k: 'step', label: 'Ran ls', out: 'a', denied: true },
    { k: 'gap', n: 3 },
  ]);
  const many = Array.from({ length: TRAIL_ITEMS + 50 }, () => ({ k: 'note', text: 'x' }));
  assert.equal(sanitizeTrail(many).length, TRAIL_ITEMS);
  // Gaps do not count as items, but there are never more than the two a saved trail can have.
  const gaps = Array.from({ length: 1000 }, () => ({ k: 'gap', n: 1 }));
  assert.equal(sanitizeTrail(gaps).length, 2);
  assert.deepEqual(sanitizeTrail([...many, { k: 'gap', n: 9 }]).at(-1), { k: 'gap', n: 9 });
  const [long] = sanitizeTrail([{ k: 'step', label: 'l'.repeat(999), out: 'o'.repeat(OUT_CHARS + 9) }]);
  assert.equal(long.label.length, 200);
  assert.equal(long.out.length, OUT_CHARS);
  // A step whose output was all cut away keeps its marker.
  assert.deepEqual(sanitizeTrail([{ k: 'step', label: 'Ran jq', cut: true }]), [{ k: 'step', label: 'Ran jq', cut: true }]);
});
