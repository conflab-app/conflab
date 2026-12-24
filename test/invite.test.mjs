// "Join a friend": the last line of an invitation, read again from what somebody pasted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inviteLine, isCopyOf, projectKey, readInvite } from '../src/invite.mjs';
import { inviteQuestion, inviteText } from '../public/render.js';
import { setup, startAll } from './helpers/engine.mjs';

const KEY = 'github.com/quiz-club/friday-quiz';
const found = { project: KEY, session: 'friday-quiz' };

test('one project, however this computer reaches it, and never a sign-in', () => {
  for (const url of ['https://github.com/Quiz-Club/friday-quiz.git', 'https://sam:secret@github.com/quiz-club/friday-quiz', 'git@github.com:quiz-club/friday-quiz.git',
    'ssh://git@ssh.github.com:443/quiz-club/friday-quiz.git', 'https://www.github.com/quiz-club/friday-quiz/']) assert.equal(projectKey(url), KEY, url);
  assert.equal(projectKey('git@GitLab.example.com:Team/sub/App.git'), 'gitlab.example.com/Team/sub/App');
  for (const url of [null, '', '/home/sam/quiz', 'C:\\quiz', 'file:///quiz', 'https://github.com/', 'https://github.com/a/../b', 'https://x.com/a b']) {
    const key = projectKey(url);
    assert.ok(key === null || !/\s|\.\./.test(key), String(url));
  }
});

test('nothing of somebody\'s own computer goes into an invitation, and a name of one\'s own for the host is no obstacle', () => {
  for (const url of ['ssh://sam@sams-laptop.local/Users/sam/quiz.git', 'sam@192.168.1.5:/home/sam/quiz.git', 'nas:/volume1/sam/quiz.git', 'git@github-work:quiz-club/friday-quiz.git',
    'ssh://sam@git.example.com/home/sam/quiz.git', 'sam@example.com:~/quiz.git', 'ssh://git@[fe80::1]/quiz/a.git', 'https://10.0.0.2/sam/quiz']) assert.equal(projectKey(url), null, url);
  assert.ok(isCopyOf('git@github-work:Quiz-Club/friday-quiz.git', KEY));
  assert.ok(isCopyOf(`https://${KEY}.git`, KEY));
  for (const url of ['git@github-work:quiz-club/other.git', 'git@gitlab.com:quiz-club/friday-quiz.git', 'https://intranet/quiz-club/friday-quiz', '/quiz-club/friday-quiz', null]) assert.equal(isCopyOf(url, KEY), false, String(url));
});

test('the page writes the line that is read again, from the whole message or what a chat made of it', () => {
  const view = { me: { id: 'sam' }, project: { remote: 'quiz-club/friday-quiz', github: `https://${KEY}`, key: KEY },
    session: { id: 'friday-quiz', title: 'Friday quiz', people: [], items: [], decisions: { inForce: [] } } };
  const text = inviteText(view);
  assert.ok(text.endsWith(`\n\n${inviteLine(KEY, 'friday-quiz')}`));
  const line = inviteLine(KEY, 'friday-quiz');
  for (const pasted of [text, text.replaceAll('\n', '\r\n'), `> ${line}`, `[10:02] Sam: **${line}**`, line.replace(KEY, `<https://${KEY}>`),
    line.replaceAll(' ', '\u00a0'), line.replace(' friday', '\n friday'), `${text}\n\n${text}`]) assert.deepEqual(readInvite(pasted), found, pasted.slice(-90));
  assert.doesNotMatch(inviteText({ ...view, project: { ...view.project, key: null } }), /Conflab invite|Join a friend/);
});

test('anything else is no invitation', () => {
  for (const text of [undefined, null, {}, '', 'hello', `Conflab invite: ${KEY}`, `Conflab invite: ${KEY} ../../x`, 'Conflab invite: file:///etc x', 'Conflab invite: --upload-pack=x y',
    `Conflab invite: ${KEY} one\nConflab invite: ${KEY} two`]) assert.equal(readInvite(text), null, String(text));
});

test('the page asks before it joins, and says what it cannot join', async () => {
  const w = await setup();
  try {
    const [A, B] = w.engines;
    await A.init(); await B.init();
    await A.startSession('Friday quiz');
    await B.tick();
    await B.setInvite('../x');
    assert.equal(B.view().invite, null);
    const looking = B.setInvite('gone');
    assert.equal(B.view().invite.known, null, 'not said to be missing before it was looked for');
    await looking;
    const { n } = B.view().invite;
    assert.deepEqual([B.view().invite.known, inviteQuestion(B.view()).join], [false, false]);
    // A session nobody here has heard of yet, asked about while the first question is open.
    await A.startSession('Saturday quiz');
    await B.setInvite('saturday-quiz');
    B.inviteDone(n);
    assert.deepEqual([B.view().invite.id, B.view().invite.known], ['saturday-quiz', true]);
    await B.setInvite('friday-quiz');
    const before = B.view();
    const q = inviteQuestion(before);
    assert.deepEqual([q.join, q.title], [true, 'Join "Friday quiz"?']);
    assert.match(q.lines[1], /switch from main to conflab\/friday-quiz/);
    assert.equal(before.session, null, 'asking joins nothing');
    await B.joinSession('friday-quiz', {});
    assert.equal(inviteQuestion(B.view()), null);
  } finally { await w.close(); }
});
