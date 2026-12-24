import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as invite from '../../src/invite.mjs';
import { invites, readCopy } from '../lib/invite.mjs';

const KEY = 'github.com/quiz-club/friday-quiz';
const COPIES = {
  '/quiz': { root: '/quiz', origin: `git@github.com:quiz-club/friday-quiz.git` },
  '/quiz/docs': { root: '/quiz', origin: `git@github.com:quiz-club/friday-quiz.git` },
  '/other': { root: '/other', origin: 'https://github.com/else/where' },
};
const make = (recent = Object.keys(COPIES)) => invites({ invite, recent: () => recent, read: async (f) => COPIES[f] ?? null });
const TEXT = `hi\nConflab invite: ${KEY} friday-quiz`;

test('the copies of the project among the folders opened before', async () => {
  const joining = make();
  assert.deepEqual(await joining.check(TEXT), { ok: true, project: KEY, session: 'friday-quiz', copies: ['/quiz'], clone: `git clone https://${KEY}.git` });
  COPIES['/work'] = { root: '/work', origin: 'git@github-work:quiz-club/friday-quiz.git' };
  assert.equal((await joining.choose('/work')).ok, true);
  assert.deepEqual([joining.offers('/quiz'), joining.offers('/other')], [true, false]);
  assert.deepEqual(await joining.choose('/quiz/docs'), { ok: true, root: '/quiz', session: 'friday-quiz' });
});

test('another project, or no project, is refused', async () => {
  const joining = make([]);
  assert.equal((await joining.choose('/quiz')).ok, false);
  assert.equal((await joining.check(TEXT)).copies.length, 0);
  assert.match((await joining.choose('/other')).message, /copy of github\.com\/else\/where, not of github\.com\/quiz-club\/friday-quiz/);
  assert.match((await joining.choose('/nowhere')).message, /no copy of a project/);
  assert.equal((await joining.check('hello')).ok, false);
  assert.equal((await joining.choose('/quiz')).ok, false, 'the earlier invitation is forgotten');
  assert.equal(joining.clone(), null);
});

test('git is asked for the address and nothing else', async () => {
  const asked = [];
  const run = (cmd, args, options, done) => { asked.push([cmd, args.slice(2).join(' '), options.env.GIT_TERMINAL_PROMPT]); done(null, args.includes('remote') ? 'https://github.com/a/b\n' : '/a b\r\n'); };
  assert.deepEqual(await readCopy('/a b/c', { PATH: '/bin' }, run), { root: '/a b', origin: 'https://github.com/a/b' });
  assert.deepEqual(asked, [['git', 'rev-parse --show-toplevel', '0'], ['git', 'remote get-url origin', '0']]);
  assert.equal(await readCopy('/x', {}, (c, a, o, done) => done(new Error('no'), '')), null);
});
