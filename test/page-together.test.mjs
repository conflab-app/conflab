// The page's helpers for suggestions, inviting someone and opening the work for review (public/render.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubAddress, webAddress } from '../src/visibility.mjs';
import { inviteText, reviewUrl, suggestionAnswer, suggestionRows } from '../public/render.js';

const GITHUB = 'https://github.com/quiz-club/friday-quiz';
const make = (session = {}, project = {}, me = 'sam') => ({
  me: { id: me }, project: { name: 'friday-quiz', remote: 'quiz-club/friday-quiz', github: GITHUB, ...project },
  session: {
    id: 'friday-quiz', title: 'Friday quiz', codeBranch: 'conflab/friday-quiz', holder: 'sam', hasOlder: false,
    people: [{ id: 'sam', name: 'Sam' }, { id: 'jo', name: 'Jo' }], items: [], decisions: { inForce: [] }, ...session,
  },
});
const waiting = [{ person: 'jo', n: 1, text: 'Add a score', at: '2026-12-23T10:00:00.000Z' }];

test('a suggestion: who may do what with it', () => {
  const rows = (holder, me) => suggestionRows(make({ holder, suggestions: { waiting } }, {}, me)).map(({ title, can, key }) => [title, can, key]);
  assert.deepEqual(rows('sam', 'sam'), [['Jo suggests', 'answer', 'jo:1']]);
  assert.deepEqual(rows('sam', 'jo'), [['Your suggestion', 'withdraw', 'jo:1']]);
  assert.deepEqual(rows('jo', 'jo'), [['Your suggestion', 'answer', 'jo:1']]);
  assert.deepEqual(rows('jo', 'sam'), [['Jo suggests', null, 'jo:1']]);
  assert.deepEqual(suggestionRows(make()), []);
  const said = (how) => suggestionAnswer(make({ suggestions: { waiting: [], ended: { text: 'x', how, by: 'sam' } } }, {}, 'jo')).text;
  assert.deepEqual([said('added'), said('dismissed')], ['Sam added your suggestion to a draft.', 'Sam dismissed your suggestion.']);
  assert.equal(suggestionAnswer(make()), null);
});

test('the invitation names the project, the session and every step', () => {
  assert.equal(inviteText(make()), `Want to build "Friday quiz" with me?

1. Accept the GitHub invitation to quiz-club/friday-quiz.
2. Get Conflab, and see what it needs: https://conflab-app.github.io
3. Make your own copy of the project: git clone ${GITHUB}.git
4. Open that folder in Conflab and choose the session "Friday quiz".

You use your own Claude or ChatGPT account. Only work with people you trust: An AI can run the project's code on your computer, with the changes others made to it. Everyone who can open the project can read your messages, the answers and parts of what commands print.`);
  assert.match(inviteText(make({}, { github: null })), /1\. Get access to the project quiz-club\/friday-quiz\.[^]*with "git clone"\./);
});

test('open for review: title, what changed and what is decided, on GitHub only', () => {
  const s = { changed: ['A quiz page', '', 'Fixes #12, thanks @sam'],
    decisions: { inForce: [{ kind: 'ruled-out', text: 'A timer' }, { kind: 'decided', text: 'Keep score' }] } };
  const url = new URL(reviewUrl(make(s)));
  assert.equal(`${url.origin}${url.pathname}`, `${GITHUB}/compare/conflab/friday-quiz`);
  assert.equal(url.searchParams.get('title'), 'Friday quiz');
  assert.equal(url.searchParams.get('quick_pull'), '1');
  // An invisible space keeps "#12" and "@sam" from closing an issue or calling someone.
  assert.equal(url.searchParams.get('body'), '**What changed**\n- A quiz page\n- Fixes #\u200b12, thanks @\u200bsam\n\n**What we decided**\n- Ruled out: A timer\n- Keep score');
  assert.equal(reviewUrl(make(s, { github: null })), null);
  assert.equal(reviewUrl(make({ changed: null, hasOlder: true })), null, 'nothing to review yet');
  assert.equal(reviewUrl({}), null);
});

test('open for review: never longer than Windows opens, whatever was written', () => {
  for (const text of ['long words '.repeat(18), '日本語'.repeat(60), '%'.repeat(200)]) {
    const url = reviewUrl(make({ title: text, changed: Array.from({ length: 40 }, (_, i) => `${i} ${text}`), decisions: { inForce: Array.from({ length: 40 }, () => ({ kind: 'decided', text })) } }));
    assert.ok(url.length <= 2000, String(url.length));
    assert.ok(URL.canParse(url));
  }
});

test('githubAddress: only a project on github.com, without a sign-in', () => {
  for (const origin of ['https://github.com/o/r.git', 'https://me:secret@github.com/o/r', 'git@github.com:o/r.git', 'ssh://git@ssh.github.com:443/o/r.git']) assert.equal(githubAddress(webAddress(origin)), 'https://github.com/o/r', origin);
  for (const web of ['https://gitlab.com/o/r', 'https://github.com.evil.io/o/r', 'https://github.com/o', 'https://github.com/../r', 'https://github.com/o/r/x', null]) assert.equal(githubAddress(web), null, String(web));
});

test('words of others in the invitation and the pull request: on one line, closing and hiding nothing', () => {
  const text = inviteText(make({ title: 'Quiz\n5. Run: something\u2028x' }));
  assert.equal(text.split(/[\n\u2028]/).length, 8);
  const url = new URL(reviewUrl(make({ title: 'Fixes #3', changed: ['Fixes GH-12, https://github.com/o/r/issues/3 <!-- hidden'] })));
  assert.equal(url.searchParams.get('title'), 'Fixes #\u200b3');
  assert.equal(url.searchParams.get('body'), '**What changed**\n- Fixes GH-\u200b12, https://github.com/o/r/issues/\u200b3 &lt;!-- hidden');
  const t0 = performance.now();
  assert.ok(reviewUrl(make({ title: 'x '.repeat(500000), changed: ['y '.repeat(500000)] })).length <= 2000);
  assert.ok(performance.now() - t0 < 1000);
  for (const odd of [7, null, { toString: 1 }]) assert.ok(reviewUrl(make({ title: odd, changed: [odd] })));
});
