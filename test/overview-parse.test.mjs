// The overview's pure steps (spec B5, D1, D2, D5, D6, D7, format F): literal git output, no git.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLsRemote, chooseMain, parseCommits, parseMergeFiles, parseTimes, sessionLog, matchTurns, identityMaps,
  personFor, commitView, pickPeople, commitFormat, newNonce, laneMarks,
  BRANCHES_MAX, FILES_SHOWN, PARENTS_MAX, NAME_MAX, TEXT_MAX, FILE_NAME_MAX, PEOPLE_MAX,
} from '../src/overview.mjs';

// A sha whose first 7 characters are `head` (hex).
const sha = (head, fill = '0') => head.padEnd(40, fill);
const S1 = sha('aaaaaaa');
const S2 = sha('bbbbbbb');
const S3 = sha('ccccccc');
// The read's nonce, as git would print it at the start of every real record.
const N = '0123456789abcdef0123456789abcdef';

// One record of format F: \x1e, the nonce, \x1f, the six fields joined by \x1f, NUL, newline,
// each path + NUL.
const rec = ({ h, p = [], an = 'Karl', ae = 'karl@example.com', ct = '1765360800', s = 'subject', paths = [], nonce = N }) =>
  `\x1e${nonce}\x1f${[h, p.join(' '), an, ae, ct, s].join('\x1f')}\0${paths.length ? `\n${paths.map((x) => `${x}\0`).join('')}` : ''}`;
// The largest committer time a JavaScript Date can hold, in seconds.
const TIME_LAST = '8640000000000';

describe('parseLsRemote (D1)', () => {
  test('HEAD, branches and data branches; internal and non-branch refs are never listed', () => {
    const text = [
      'ref: refs/heads/trunk\tHEAD',
      `${S1}\tHEAD`,
      `${S1}\trefs/heads/trunk`,
      `${S2}\trefs/heads/develop\r`,
      `${S3}\trefs/heads/conflab/login`,
      `${S2}\trefs/heads/conflab-data/login`,
      `${S2}\trefs/heads/conflab-data/Bad.Id`,
      `${S3}\trefs/heads/conflab-aside/karl-1`,
      `${S3}\trefs/tags/v1`,
      `${S3}\trefs/conflab-live/login`,
      `nothex\trefs/heads/broken`,
      `${S1}\trefs/heads/trunk`,
      '',
    ].join('\n');
    const r = parseLsRemote(text);
    assert.equal(r.head, 'trunk');
    assert.deepEqual([...r.branches], [['trunk', S1], ['develop', S2], ['conflab/login', S3]]);
    assert.deepEqual([...r.data], [['login', S2]]);
    assert.equal(r.over, 0);
  });

  test('beyond BRANCHES_MAX branches the rest are counted, not kept; a cut last line is never read (Review Focus 3)', () => {
    const lines = Array.from({ length: 6000 }, (_, i) => `${S1}\trefs/heads/b${i}`);
    const r = parseLsRemote(`${lines.join('\n')}\n`);
    assert.equal(r.branches.size, BRANCHES_MAX);
    assert.equal(r.over, 1000);
    const cut = parseLsRemote(`${S1}\trefs/heads/one\n${S2}\trefs/heads/tw`, { truncated: true });
    assert.deepEqual([...cut.branches.keys()], ['one']);
  });

  test('the cap never drops HEAD\'s branch, main, master, a develop name or a session branch', () => {
    const features = Array.from({ length: 6000 }, (_, i) => `${S1}\trefs/heads/feature/${String(i).padStart(4, '0')}`);
    const text = [
      'ref: refs/heads/trunk\tHEAD', ...features,
      `${S2}\trefs/heads/main`, `${S2}\trefs/heads/develop`, `${S3}\trefs/heads/conflab/login`,
      `${S3}\trefs/heads/conflab-data/login`, `${S2}\trefs/heads/trunk`, '',
    ].join('\n');
    const r = parseLsRemote(text);
    for (const name of ['main', 'develop', 'conflab/login', 'trunk']) assert.ok(r.branches.has(name), name);
    assert.deepEqual([...r.data], [['login', S3]]);
    assert.equal(r.branches.size, BRANCHES_MAX);
    assert.equal(r.over, 6000 - (BRANCHES_MAX - 4));
    assert.ok(r.branches.has('feature/0000'));
    assert.ok(!r.branches.has('feature/5999'));
    // Listed order is kept: the named ones come after the features, as git listed them.
    assert.deepEqual([...r.branches.keys()].slice(-4), ['main', 'develop', 'conflab/login', 'trunk']);
    assert.deepEqual(chooseMain(r.head, r.branches), { main: 'trunk', develop: 'develop' });
    assert.deepEqual(chooseMain(null, r.branches), { main: 'main', develop: 'develop' });
  });

  test('session branches past the cap are cut in listed order; the named ones are still kept on top', () => {
    const sessions = Array.from({ length: BRANCHES_MAX + 10 }, (_, i) => `${S1}\trefs/heads/conflab/s${String(i).padStart(5, '0')}`);
    const text = [`${S1}\trefs/heads/a-feature`, ...sessions, `${S2}\trefs/heads/main`, `${S2}\trefs/heads/master`, ''].join('\n');
    const r = parseLsRemote(text);
    assert.equal(r.branches.size, BRANCHES_MAX + 2);
    assert.ok(r.branches.has('main') && r.branches.has('master'));
    assert.ok(r.branches.has('conflab/s00000') && !r.branches.has(`conflab/s${BRANCHES_MAX}`));
    assert.ok(!r.branches.has('a-feature'));
    assert.equal(r.over, 11);
  });
});

describe('chooseMain (D2)', () => {
  const names = (...n) => new Map(n.map((x) => [x, S1]));
  test('HEAD names main; develop is the first develop name that exists', () => {
    assert.deepEqual(chooseMain('trunk', names('trunk', 'dev', 'development')), { main: 'trunk', develop: 'development' });
    assert.deepEqual(chooseMain('main', names('main', 'dev')), { main: 'main', develop: 'dev' });
    assert.deepEqual(chooseMain('main', names('main', 'Develop')), { main: 'main', develop: null });
  });
  test('no HEAD line: main, else master', () => {
    assert.deepEqual(chooseMain(null, names('master', 'develop')), { main: 'master', develop: 'develop' });
    assert.deepEqual(chooseMain(null, names('main', 'master')), { main: 'main', develop: null });
    assert.deepEqual(chooseMain(null, names('trunk')), { main: null, develop: null });
  });
  test('the git-flow case: HEAD names develop', () => {
    assert.deepEqual(chooseMain('develop', names('develop', 'main', 'master')), { main: 'main', develop: 'develop' });
    assert.deepEqual(chooseMain('develop', names('develop', 'master')), { main: 'master', develop: 'develop' });
    assert.deepEqual(chooseMain('develop', names('develop')), { main: 'develop', develop: null });
  });
  test('the git-flow case under the other develop names, and develop with no main or master', () => {
    assert.deepEqual(chooseMain('dev', names('dev', 'main')), { main: 'main', develop: 'dev' });
    assert.deepEqual(chooseMain('development', names('development', 'main', 'dev')), { main: 'main', develop: 'development' });
    // No main or master: HEAD's develop is main, and the next develop name that exists is develop.
    assert.deepEqual(chooseMain('develop', names('develop', 'dev')), { main: 'develop', develop: 'dev' });
  });
  test('HEAD naming a branch that is not listed falls back to main or master', () => {
    assert.deepEqual(chooseMain('gone', names('main')), { main: 'main', develop: null });
  });
});

describe('parseCommits (format F)', () => {
  test('records, merges without paths, and the subject is everything after the fifth separator', () => {
    const text = rec({ h: S1, p: [S2], paths: ['src/a.js', 'b c.txt'] })
      + rec({ h: S2, p: [S3, S1], an: 'Tobias', ae: 'T@Example.com', s: 'Merge x\x1fy' })
      + rec({ h: S3, s: 'root' });
    const r = parseCommits(text, N);
    assert.deepEqual(r.map((x) => x.sha), [S1, S2, S3]);
    assert.deepEqual(r[0], { sha: S1, parents: [S2], an: 'Karl', ae: 'karl@example.com', ct: 1765360800, subject: 'subject', paths: ['src/a.js', 'b c.txt'] });
    assert.deepEqual(r[1].parents, [S3, S1]);
    assert.deepEqual(r[1].paths, []);
    assert.equal(r[1].subject, 'Merge x\x1fy');
    assert.deepEqual(r[2].parents, []);
  });
  test('a broken record is dropped and no other moves (T3, Review Focus 2)', () => {
    const text = rec({ h: S1, an: 'Ka\x1frl' })          // a name holding \x1f shifts the fields
      + rec({ h: S2, s: 'kept \x1e whole', paths: ['x'] }) // a subject holding \x1e no longer cuts its record
      + rec({ h: 'nothex', paths: ['y'] })
      + rec({ h: S3, p: ['nothex'] })
      + rec({ h: S1, ct: '17x' })
      + rec({ h: S3, paths: ['kept'] });
    assert.deepEqual(parseCommits(text, N).map((x) => [x.sha, x.paths]), [[S2, ['x']], [S3, ['kept']]]);
  });
  test('a cut inside a header drops that record; the ones before it are whole', () => {
    const text = rec({ h: S1, paths: ['a'] }) + rec({ h: S2, paths: ['b'] }).slice(0, 60);
    const r = parseCommits(text, N, { truncated: true });
    assert.deepEqual(r.map((x) => [x.sha, x.paths, x.filesCut]), [[S1, ['a'], undefined]]);
    // Cut before the header's NUL, in the subject: still a cut header.
    const inSubject = rec({ h: S1, s: 'a long subject', paths: ['a'] });
    assert.deepEqual(parseCommits(inSubject.slice(0, inSubject.indexOf('\0') - 3), N, { truncated: true }), []);
  });
  test('a cut inside a file list keeps the record, with the paths read before the cut and filesCut', () => {
    // The only record of the read, cut in its third path: the third may go on past the cut.
    const only = rec({ h: S1, p: [S2], paths: ['src/a.js', 'b.txt', 'c/long-name.txt', 'd.txt'] });
    const cut = only.slice(0, only.indexOf('c/long') + 4);
    const r = parseCommits(cut, N, { truncated: true });
    assert.deepEqual(r, [{ sha: S1, parents: [S2], an: 'Karl', ae: 'karl@example.com', ct: 1765360800, subject: 'subject', paths: ['src/a.js', 'b.txt'], filesCut: true }]);
    // Cut right after the header: kept, with no paths yet.
    assert.deepEqual(parseCommits(only.slice(0, only.indexOf('\0') + 1), N, { truncated: true }).map((x) => [x.sha, x.paths, x.filesCut]), [[S1, [], true]]);
    // Cut inside the next separator: the record before it may not have listed all its paths.
    const inSep = rec({ h: S1, paths: ['a'] }) + rec({ h: S2 }).slice(0, 20);
    assert.deepEqual(parseCommits(inSep, N, { truncated: true }).map((x) => [x.sha, x.paths, x.filesCut]), [[S1, ['a'], true]]);
    // Not cut: no mark.
    assert.equal(Object.hasOwn(parseCommits(only, N)[0], 'filesCut'), false);
  });

  // Finding 2: a subject or file name another person wrote can hold \x1e and \x1f. Without the
  // read's nonce it can never start a record, so it cannot take another commit's sha.
  const forged = `evil\x1e${S3}\x1f\x1fVictim Name\x1fvictim@example.com\x1f1700000000\x1fI broke prod`;
  const cleanForged = `evil ${S3} Victim Name victim@example.com 1700000000 I broke prod`;
  const noVictim = (r) => assert.ok(!r.some((x) => x.sha === S3 || x.subject === 'I broke prod' || x.an === 'Victim Name'));

  test('a subject holding a forged record is one real commit with its own sha, author and time', () => {
    const text = rec({ h: S1, p: [S2], s: forged, paths: ['a.js'] }) + rec({ h: S2, paths: ['b.js'] });
    const r = parseCommits(text, N);
    assert.deepEqual(r.map((x) => x.sha), [S1, S2]);
    assert.deepEqual([r[0].an, r[0].ae, r[0].ct, r[0].paths], ['Karl', 'karl@example.com', 1765360800, ['a.js']]);
    assert.equal(r[0].subject, forged);
    noVictim(r);
    assert.equal(commitView(r[0]).text, cleanForged);
  });

  test('a file name holding a forged record is one path of the real commit', () => {
    const name = `\x1e${forged.slice(5)}`;
    const text = rec({ h: S1, paths: ['a.js', name, 'b.js'] }) + rec({ h: S2 });
    const r = parseCommits(text, N);
    assert.deepEqual(r.map((x) => [x.sha, x.paths]), [[S1, ['a.js', name, 'b.js']], [S2, []]]);
    noVictim(r);
  });

  test('a sha in two records of one read: the first is kept', () => {
    const r = parseCommits(rec({ h: S1, s: 'first', paths: ['a'] }) + rec({ h: S2 }) + rec({ h: S1, s: 'second', paths: ['b'] }), N);
    assert.deepEqual(r.map((x) => [x.sha, x.subject, x.paths]), [[S1, 'first', ['a']], [S2, 'subject', []]]);
  });

  test('a wrong or malformed nonce yields nothing', () => {
    const text = rec({ h: S1 }) + rec({ h: S2 });
    assert.deepEqual(parseCommits(text, 'f'.repeat(32)), []);
    for (const bad of [undefined, '', 'xyz', N.toUpperCase(), `${N}0`, N.slice(1), `${N.slice(0, 31)}\x1f`]) {
      assert.deepEqual(parseCommits(text, bad), [], String(bad));
    }
    // A record with another read's nonce is not a record of this read.
    assert.deepEqual(parseCommits(rec({ h: S1, nonce: 'f'.repeat(32) }) + rec({ h: S2 }), N).map((x) => x.sha), [S2]);
  });

  test('newNonce and commitFormat', () => {
    const a = newNonce();
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.notEqual(newNonce(), a);
    assert.equal(commitFormat(N), `--format=%x1e${N}%x1f%H%x1f%P%x1f%an%x1f%ae%x1f%ct%x1f%s`);
    assert.throws(() => commitFormat('xyz'));
  });

  test('a committer time past what a Date can hold is a bad time; the last good one shows (Finding 3)', () => {
    const text = rec({ h: S1, ct: '8640000000001' }) + rec({ h: S2, ct: '99999999999999' })
      + rec({ h: S3, ct: '9'.repeat(400) }) + rec({ h: sha('ddddddd'), ct: TIME_LAST });
    const r = parseCommits(text, N);
    assert.deepEqual(r.map((x) => [x.sha, x.ct]), [[sha('ddddddd'), 8640000000000]]);
    const c = commitView(r[0]);
    assert.equal(c.gitAt, '+275760-09-13T00:00:00.000Z');
    assert.equal(c.at, c.gitAt);
  });
});

describe('parseMergeFiles (D12) and parseTimes', () => {
  test('one block per merge in the order given; an empty merge has no paths; a cut block is unknown', () => {
    const text = `${S1}\0a.txt\0dir/b.txt\0${S2}\0${S3}\0c.txt\0`;
    assert.deepEqual([...parseMergeFiles(text, [S1, S2, S3])], [[S1, ['a.txt', 'dir/b.txt']], [S2, []], [S3, ['c.txt']]]);
    assert.deepEqual([...parseMergeFiles(`${S1}\0a.txt\0${S2}\0b.t`, [S1, S2, S3], { truncated: true })], [[S1, ['a.txt']]]);
  });
  test('times', () => {
    assert.deepEqual([...parseTimes(`${S1}\x1f100\n${S2}\x1fxx\nnope\x1f5\r\n${S3}\x1f200\r\n`)], [[S1, 100], [S3, 200]]);
    assert.deepEqual([...parseTimes(`${S1}\x1f100\n${S2}\x1f2`, { truncated: true })], [[S1, 100]]);
    // Finding 3: past what a Date can hold is a bad time.
    assert.deepEqual([...parseTimes(`${S1}\x1f8640000000001\n${S2}\x1f${TIME_LAST}\n${S3}\x1f${'9'.repeat(400)}\n`)], [[S2, 8640000000000]]);
  });
});

describe('sessionLog (D5)', () => {
  const files = (o) => new Map(Object.entries(o).map(([k, v]) => [k, Object.assign(Object.create(null), v)]));
  test('turn candidates, activeAt, title and creator; anything else is not a turn', () => {
    const log = sessionLog(files({
      'session.json': { title: '  Login\u0000page  ', createdBy: 'karl' },
      'log/000001.json': { kind: 'prompt', by: 'karl', at: '2026-12-10T10:00:00.000Z' },
      'log/000002.json': { kind: 'reply', by: 'karl', commit: 'abc1234', at: '2026-12-10T10:01:00.000Z', summary: 'Added the form' },
      'log/000003.json': { kind: 'reply', by: 'karl', commit: '', at: '2026-12-10T10:02:00.000Z' },
      'log/000004.json': { kind: 'reply', by: 'Bad Id', commit: 'abc1235', at: '2026-12-10T10:03:00.000Z' },
      'log/000005.json': { kind: 'reply', by: 'tobias', commit: 'ABC1236', at: '2026-12-10T10:04:00.000Z' },
      'log/000006.json': { kind: 'reply', by: 'tobias', commit: 'abc1237', at: 'yesterday' },
      'log/7.json': { kind: 'reply', by: 'tobias', commit: 'abc1238', at: '2026-12-10T11:00:00.000Z' },
      'people/karl.json': { name: 'Karl' },
    }));
    assert.equal(log.title, 'Login page');
    assert.equal(log.createdBy, 'karl');
    assert.equal(log.activeAt, '2026-12-10T10:04:00.000Z');
    assert.deepEqual(log.candidates, [{ seq: 2, by: 'karl', commit: 'abc1234', at: '2026-12-10T10:01:00.000Z', summary: 'Added the form' }]);
    assert.deepEqual(sessionLog(undefined), { title: null, createdBy: null, activeAt: null, candidates: [] });
  });
});

describe('matching commits to turns and people (D6)', () => {
  const logOf = (...candidates) => ({ title: null, createdBy: null, activeAt: null, candidates });
  const cand = (commit, by, seq = 1) => ({ seq, by, commit, at: '2026-12-10T10:00:00.000Z', summary: '' });

  test('a turn needs exactly one candidate and exactly one commit with that prefix', () => {
    const twin = sha('abcdef1', '1');
    const logs = new Map([
      ['s1', logOf(cand('aaaaaaa', 'karl'), cand('abcdef1', 'karl', 2), cand('ccccccc', 'karl', 3))],
      ['s2', logOf(cand('ccccccc', 'tobias'))],
    ]);
    const turns = matchTurns([S1, sha('abcdef1'), twin, S3, S1], logs);
    assert.deepEqual([...turns.keys()], [S1]);
    assert.deepEqual(turns.get(S1), { ...cand('aaaaaaa', 'karl'), session: 's1' });
  });

  test('identities: email first, then the git name; a key two people used maps to no one', () => {
    const records = new Map([
      [S1, { sha: S1, an: ' Karl ', ae: 'KARL@example.com' }],
      [S2, { sha: S2, an: 'Tobias', ae: 'shared@example.com' }],
      [S3, { sha: S3, an: 'Ann', ae: 'shared@example.com' }],
    ]);
    const turns = new Map([[S1, { by: 'karl' }], [S2, { by: 'tobias' }], [S3, { by: 'ann' }]]);
    const ids = identityMaps(turns, records);
    assert.equal(personFor({ an: 'Someone', ae: 'karl@example.com ' }, ids), 'karl');
    // The shared email maps to no one, so the name decides; a name nobody used gives grey.
    assert.equal(personFor({ an: 'Ann', ae: 'shared@example.com' }, ids), 'ann');
    assert.equal(personFor({ an: 'Stranger', ae: 'shared@example.com' }, ids), null);
    // A GitHub-style merge: the person's git name with a noreply address.
    assert.equal(personFor({ an: 'Tobias', ae: '123+tobias@users.noreply.example.com' }, ids), 'tobias');
    assert.equal(personFor({ an: 'Nobody', ae: 'nobody@example.com' }, ids), null);
  });

  test('a git name used by two people gives grey; case and Unicode form do not matter', () => {
    const records = new Map([
      [S1, { an: 'Sam', ae: 'sam1@example.com' }],
      [S2, { an: 'sam', ae: 'sam2@example.com' }],
      // Escapes, so no editor can normalise them: the record's name decomposed (e + U+0301),
      // the query composed (U+00C9) and in the other case.
      [S3, { an: 'Zoe\u0301', ae: 'zoe@example.com' }],
    ]);
    const ids = identityMaps(new Map([[S1, { by: 'sam-a' }], [S2, { by: 'sam-b' }], [S3, { by: 'zoe' }]]), records);
    assert.equal(personFor({ an: 'SAM', ae: 'other@example.com' }, ids), null);
    assert.equal(personFor({ an: 'ZO\u00c9', ae: 'other@example.com' }, ids), 'zoe');
  });
});

describe('commitView and pickPeople (B4, D7)', () => {
  const base = { sha: S1, parents: [S2], an: 'Karl Git', ae: 'karl@example.com', ct: 1765360800, subject: 'conflab: Add the form', paths: ['a.js'] };

  test('a turn shows the Conflab name and the reply summary; no email anywhere', () => {
    const turn = { session: 's1', seq: 4, by: 'karl', commit: 'aaaaaaa', at: '2026-12-10T10:05:00.000Z', summary: 'Added the form' };
    const c = commitView(base, { turn, personName: 'Karl', files: base.paths });
    assert.deepEqual(c, {
      sha: S1, parents: [S2], gitAt: '2025-12-10T10:00:00.000Z', at: '2026-12-10T10:05:00.000Z', kind: 'turn', person: 'karl',
      name: 'Karl', text: 'Added the form', files: ['a.js'], fileCount: 1, merge: false, session: 's1', seq: 4, lane: null,
    });
    assert.equal(commitView(base, { turn: { ...turn, summary: '' }, personName: 'Karl' }).text, 'Add the form');
    assert.ok(!JSON.stringify(c).includes('@'));
  });

  test('outside work shows the name and subject git recorded, bounded and cleaned (T3, P3)', () => {
    const c = commitView({
      ...base, an: `<b>${'n'.repeat(10000)}`, subject: `x\u0000y\u001b[31m${'s'.repeat(500)}`,
      parents: Array.from({ length: 12 }, (_, i) => sha(String(i))), paths: Array.from({ length: 25 }, (_, i) => `${'f'.repeat(400)}${i}`),
    }, { person: 'karl', files: Array.from({ length: 25 }, (_, i) => `${'f'.repeat(400)}${i}`) });
    assert.equal(c.kind, 'outside');
    assert.equal(c.person, 'karl');
    assert.ok(c.name.startsWith('<b>'));
    assert.equal(Array.from(c.name).length, NAME_MAX);
    assert.equal(Array.from(c.text).length, TEXT_MAX);
    assert.ok(c.text.startsWith('x y [31m'));
    assert.equal(c.parents.length, PARENTS_MAX);
    assert.equal(c.merge, true);
    assert.equal(c.files.length, FILES_SHOWN);
    assert.equal(c.fileCount, 25);
    assert.equal(c.files[0].length, FILE_NAME_MAX);
    assert.equal(c.at, c.gitAt);
    assert.equal(commitView(base, {}).person, null);
  });

  test('a git name holding an email address shows only the part before its @ (P2)', () => {
    const shown = (an) => commitView({ ...base, an }).name;
    assert.equal(shown('karl.private@example.com'), 'karl.private');
    assert.equal(shown('Karl <karl@example.com>'), 'karl');
    assert.equal(shown(`  karl\u0007x@example.com  `), 'x');
    assert.equal(shown(`${'n'.repeat(NAME_MAX)} long@example.com`), 'long');
    // Nothing left before the @: no name, as for an empty git name.
    assert.equal(shown('@example.com'), '');
    assert.equal(shown(''), '');
    // Not an email address: shown as written.
    assert.equal(shown('Karl @ home'), 'Karl @ home');
    assert.equal(shown('karl@localhost'), 'karl@localhost');
    // A turn's person and the matching of outside work still use the whole git name and email.
    const ids = identityMaps(new Map([[S1, { by: 'karl' }]]), new Map([[S1, { ...base, an: 'karl@example.com', ae: 'k@example.com' }]]));
    assert.equal(personFor({ an: 'karl@example.com', ae: 'other@example.com' }, ids), 'karl');
    assert.equal(personFor({ an: 'karl', ae: 'other@example.com' }, ids), null);
  });

  test('a git name of a megabyte is shown in bounded time, with or without @ signs (G6)', () => {
    const MB = 1024 * 1024;
    for (const an of ['n'.repeat(MB), 'a@'.repeat(MB / 2), `${'a.'.repeat(MB / 2)}@`, `${'x'.repeat(MB)}@example.com`]) {
      const started = performance.now();
      const { name } = commitView({ ...base, an });
      const ms = performance.now() - started;
      assert.ok(ms < 500, `${an.slice(0, 8)}…: ${Math.round(ms)} ms`);
      assert.ok(Array.from(name).length <= NAME_MAX);
    }
    // An address in the first 1024 characters is still found; one past them is never shown.
    assert.equal(commitView({ ...base, an: `${'n'.repeat(900)} karl@example.com ${'n'.repeat(MB)}` }).name, 'karl');
    assert.equal(commitView({ ...base, an: `${'n'.repeat(2000)} karl@example.com` }).name, 'n'.repeat(NAME_MAX));
  });

  test('a commit whose file list was cut says so; one read whole has no mark', () => {
    const c = commitView({ ...base, filesCut: true });
    assert.equal(c.filesCut, true);
    assert.deepEqual([c.files, c.fileCount], [['a.js'], 1]);
    assert.equal(Object.hasOwn(commitView(base), 'filesCut'), false);
    // A merge's paths come from D12: its log record's cut does not count.
    assert.equal(Object.hasOwn(commitView({ ...base, filesCut: true }, { files: ['b.js'], filesCut: false }), 'filesCut'), false);
  });

  test('people: me first, then those a lane or row names, in the list order, at most PEOPLE_MAX', () => {
    const list = [
      { id: 'karl', name: 'Karl', colour: 0, firstJoined: null }, { id: 'tobias', name: 'Tobias', colour: 1, firstJoined: null },
      { id: 'ann', name: 'Ann', colour: 2, firstJoined: null },
    ];
    assert.deepEqual(pickPeople(list, new Set(['tobias', 'karl']), 'ann'), [
      { id: 'ann', name: 'Ann', colour: 2, isMe: true },
      { id: 'karl', name: 'Karl', colour: 0, isMe: false },
      { id: 'tobias', name: 'Tobias', colour: 1, isMe: false },
    ]);
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, colour: i % 3 }));
    assert.equal(pickPeople(many, new Set(many.map((p) => p.id)), 'p0').length, PEOPLE_MAX);
  });
});

describe('laneMarks (H3)', () => {
  test('lanes in drawing order walk first parents; a walk stops at a marked or unread commit', () => {
    const [R, A, M, D, S0, S1, X, Q, M2] = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => sha(n.repeat(7)));
    const commits = {
      [M]: { parents: [A] }, [A]: { parents: [R] }, [R]: { parents: [] },
      [M2]: { parents: [D, S1] }, [D]: { parents: [A] },
      [S1]: { parents: [S0] }, [S0]: { parents: [D] },
      [X]: { parents: [Q] },
    };
    const marks = laneMarks([
      { key: 'main', tip: M }, { key: 'develop', tip: M2 }, { key: 's:one', tip: S1 }, { key: 'b:x', tip: X },
      { key: 'b:gone', tip: sha('fffffff') },
    ], commits);
    assert.deepEqual(Object.fromEntries(marks), {
      [M]: 'main', [A]: 'main', [R]: 'main',
      [M2]: 'develop', [D]: 'develop',
      [S1]: 's:one', [S0]: 's:one',
      [X]: 'b:x',
    });
  });
});
