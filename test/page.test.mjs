// The page's pure helpers (public/render.js) and checks on the page's static files.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initials, headerStatus, statusKind, personStatus, colourOf, layoutState, itemPeople, filterItems,
  itemPlacement, composerState, passTargets, flipDeltas, motionMs, replyHeader, activitySummary,
  startsRun, endsRun, runPosition, systemLine, newDividerSeq, shouldMarkSeen, pendingLines, isNewerView, asideNotice, asideWaiting, broughtText,
  announcement, sessionTitle, trailSummary, trailGapLine, stepMarks, stepLabel, notAllowed, ALLOW_URL, cardShows, diffLines, reuseLines, watchAge, WATCH_STALE_MS,
  agoText, laneSentence, laneSpoken, laneColumns, laneLayout, laneMove, commitColour, colourClassOf, laneTone, laneTones, columnTone, dotLabel,
  projectStatus, moreBranchesText, hiddenBranchesText, unreadableText, moreFilesText, cardPlacement, DOT_GAP, LANE_H, LANE_PAD,
  overviewShown, overviewFetch, overviewFetchKey, lanesDrawnSig,
  historyItems, historyRows, historyGraph, fileCountText, rowMove, historyEndText, historyEmptyText, HISTORY_PAGE, GRAPH_COLS_MAX,
  GRAPH_GAP, GRAPH_EDGE, ROW_H, graphX, graphWidth, historyPeople, rowLabel, historyErrorText, cardWho, graphCurve, laneCurve, rowRefs,
  turnElsewhere, stopLabel, stopShown, problemNotice, elsewhereLine, bannerFor,
  SENDING_MARK, phaseText, promptOnItsWay, timingsLine, clockTime, currentStep, workingWords,
  timingsLines, stepClock, spokenWords, startFormWords, firstPromptBack, joinWords, sessionHint,
  PUBLIC_LINE, PUBLIC_WHO, PUBLIC_AGREE, NOW_PUBLIC, publicState,
  CLAUDE_PAY_CHOICES, API_ACCOUNT, API_NO_KEY, API_CONFIRM, API_SIGN_IN, claudeSignIn, payHeld, problemOver, barsOnce, leftoverBar, newerSession, costText,
  AI_CHOICES, USAGE_URL, CHATGPT_SETTINGS_URL, signOutNote, PLAN_NOTICE, PLAN_OFFER, PLANS_URL, aiSaid, aiOf, myAi, turnAi, lastPromptAi, aiState, aiBar, chatgptAccounts, chatgptKept, chatgptTrial, checkResult, planInUse, hitPlanLimit, modelOptions,
  ownFiles, keptNote, wroteKept,
} from '../public/render.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');

function deepFreeze(v) {
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) deepFreeze(v[k]);
    Object.freeze(v);
  }
  return v;
}

const person = (id, name, colour, extra = {}) => ({
  id, name, colour, isMe: false, hasControl: false, requesting: false, ...extra,
});

// A view as the engine builds it, cut down to what the helpers read.
function makeView({ me = 'karl', holder = 'karl', people, items = [], ...session } = {}) {
  const list = (people ?? [person('karl', 'Karl', 0), person('tobias', 'Tobias', 1)]).map((p) => ({
    ...p, isMe: p.id === me, hasControl: p.id === holder,
  }));
  return {
    me: { id: me, name: list.find((p) => p.id === me)?.name ?? me },
    offline: false,
    session: {
      id: 's', title: 'S', codeBranch: 'conflab/s', holder, commit: 'abc1234',
      people: list, items, iAmHolder: holder === me, canPrompt: holder === me,
      myRequest: null, step: { inStep: true, reason: null, files: [] }, controlTaken: false,
      catchUp: null, lastSeenSeq: 0,
      ...session,
    },
  };
}

// Karl's prompt and reply, a pass Karl to Tobias, Tobias's prompt, reply and stop.
const LOG = [
  { seq: 1, kind: 'prompt', by: 'karl', text: 'a' },
  { seq: 2, kind: 'reply', by: 'karl', text: 'b' },
  { seq: 3, kind: 'pass', from: 'karl', to: 'tobias', note: '' },
  { seq: 4, kind: 'prompt', by: 'tobias', text: 'c' },
  { seq: 5, kind: 'reply', by: 'tobias', text: 'd' },
  { seq: 6, kind: 'stopped', by: 'tobias' },
];

describe('static files never insert markup', () => {
  for (const f of ['app.js', 'render.js', 'text.js']) {
    test(`${f} has no innerHTML, outerHTML, insertAdjacentHTML or document.write`, () => {
      const src = read(f);
      for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) {
        assert.ok(!src.includes(bad), `${f} contains ${bad}`);
      }
    });
  }
});

test('initials', () => {
  assert.equal(initials('Tobias Müller'), 'TM');
  assert.equal(initials('karl'), 'K');
  assert.equal(initials(''), '?');
  assert.equal(initials('<b>'), '<');
});

test('default is the chat', () => {
  assert.equal(layoutState(null, 1200), 'chat');
  assert.equal(layoutState('columns', 1200), 'columns');
  assert.equal(layoutState('columns', 699), 'chat');
  assert.equal(layoutState('sideways', 1200), 'chat');
});

test('colour is stable', () => {
  for (const me of ['karl', 'tobias']) {
    const v = makeView({ me });
    assert.equal(colourOf('karl', v), 0);
    assert.equal(colourOf('tobias', v), 1);
    assert.equal(colourOf('nobody', v), null);
  }
});

test('placement, collapsed and expanded', () => {
  const v = makeView({ me: 'karl' });
  const theirs = { seq: 1, kind: 'prompt', by: 'tobias' };
  const mine = { seq: 2, kind: 'reply', by: 'karl' };
  const pass = { seq: 3, kind: 'pass', from: 'karl', to: 'tobias' };
  const take = { seq: 4, kind: 'takeover', by: 'tobias', from: 'karl' };
  const ghost = { seq: 5, kind: 'prompt', by: 'ghost' };
  assert.deepEqual(itemPlacement(theirs, v, 'chat'), { column: 'all', side: 'theirs' });
  assert.deepEqual(itemPlacement(theirs, v, 'columns'), { column: 2, side: 'theirs' });
  assert.deepEqual(itemPlacement(mine, v, 'chat'), { column: 'all', side: 'mine' });
  assert.deepEqual(itemPlacement(mine, v, 'columns'), { column: 1, side: 'mine' });
  for (const layout of ['chat', 'columns']) {
    assert.deepEqual(itemPlacement(pass, v, layout), { column: 'all', side: 'centre' });
    assert.deepEqual(itemPlacement(take, v, layout), { column: 'all', side: 'centre' });
    assert.deepEqual(itemPlacement(ghost, v, layout), { column: 'all', side: 'theirs' });
  }
});

describe('filter', () => {
  test('itemPeople', () => {
    assert.deepEqual(itemPeople(LOG[0]), ['karl']);
    assert.deepEqual(itemPeople(LOG[2]), ['karl', 'tobias']);
    assert.deepEqual(itemPeople({ kind: 'takeover', by: 'tobias', from: 'karl' }), ['tobias', 'karl']);
    assert.deepEqual(itemPeople({ kind: 'other', by: 'x' }), []);
  });

  test('by person, in order, never mutating', () => {
    const items = deepFreeze(structuredClone(LOG));
    const copy = structuredClone(LOG);
    assert.deepEqual(filterItems(items, null), LOG);
    assert.deepEqual(filterItems(items, 'tobias').map((i) => i.seq), [3, 4, 5, 6]);
    assert.deepEqual(filterItems(items, 'karl').map((i) => i.seq), [1, 2, 3]);
    assert.deepEqual(filterItems(items, 'nobody'), []);
    assert.deepEqual(items, copy);
    const take = [{ seq: 1, kind: 'takeover', by: 'tobias', from: 'karl' }];
    assert.equal(filterItems(take, 'tobias').length, 1);
    assert.equal(filterItems(take, 'karl').length, 1);
  });
});

describe('composerState', () => {
  const NOW = Date.parse('2026-12-10T12:00:00.000Z');
  test('none without a session', () => {
    assert.equal(composerState({ me: { id: 'karl' }, session: null }, NOW), 'none');
  });
  test('write for the holder', () => {
    assert.equal(composerState(makeView({ me: 'karl', holder: 'karl' }), NOW), 'write');
  });
  test('request for everyone else', () => {
    assert.equal(composerState(makeView({ me: 'tobias', holder: 'karl' }), NOW), 'request');
  });
  test('requested until canTakeAt, then can-take', () => {
    const early = makeView({ me: 'tobias', holder: 'karl', myRequest: { at: 'x', declined: false, canTakeAt: '2026-12-10T12:00:01.000Z' } });
    assert.equal(composerState(early, NOW), 'requested');
    const due = makeView({ me: 'tobias', holder: 'karl', myRequest: { at: 'x', declined: false, canTakeAt: '2026-12-10T12:00:00.000Z' } });
    assert.equal(composerState(due, NOW), 'can-take');
  });
  test('declined stays requested, never can-take', () => {
    const v = makeView({ me: 'tobias', holder: 'karl', myRequest: { at: 'x', declined: true, canTakeAt: '2026-12-10T11:00:00.000Z' } });
    assert.equal(composerState(v, NOW), 'requested');
  });
});

describe('a turn of mine in another Conflab under my name', () => {
  const mine = { seq: 4, kind: 'prompt', by: 'karl', text: 'go' };
  test('turnElsewhere: my prompt waiting, the engine says elsewhere, and nothing runs here', () => {
    assert.equal(turnElsewhere(deepFreeze(makeView({ items: [mine], elsewhere: true, running: false }))), true);
    assert.equal(turnElsewhere(makeView({ items: [mine], elsewhere: false, running: false })), false);
    assert.equal(turnElsewhere(makeView({ items: [mine], running: false })), false, 'an older engine says nothing');
    assert.equal(turnElsewhere(makeView({ items: [mine], elsewhere: true, running: true })), false);
    assert.equal(turnElsewhere(makeView({ items: [{ ...mine, by: 'tobias' }], holder: 'tobias', elsewhere: true })), false);
    assert.equal(turnElsewhere(makeView({ items: [mine, { seq: 5, kind: 'stopped', by: 'karl' }], elsewhere: true })), false);
    assert.equal(turnElsewhere(makeView({ items: [], elsewhere: true })), false);
    assert.equal(turnElsewhere({ me: { id: 'karl' }, session: null }), false);
  });
  test('stopLabel: "Stop that turn" for it, "Stop" for my own run', () => {
    assert.equal(stopLabel(makeView({ items: [mine], elsewhere: true, running: false })), 'Stop that turn');
    assert.equal(stopLabel(makeView({ items: [mine], running: true })), 'Stop');
  });
  test('stopShown: for my own run, for a turn of mine elsewhere, and for a save of mine that failed', () => {
    assert.equal(stopShown(makeView({ items: [mine], running: true }), true), true);
    assert.equal(stopShown(makeView({ items: [mine], running: true }), false), false, 'nothing live yet');
    assert.equal(stopShown(makeView({ items: [mine], elsewhere: true, running: false }), false), true);
    assert.equal(stopShown(makeView({ items: [mine], saveFailed: true, running: false }), false), true);
    assert.equal(stopShown(makeView({ items: [mine], saveFailed: 'yes', running: false }), false), false);
    assert.equal(stopShown(makeView({ items: [{ ...mine, by: 'tobias' }], holder: 'tobias', saveFailed: true }), false), false);
    assert.equal(stopShown(makeView({ items: [mine, { seq: 5, kind: 'reply', by: 'karl' }], saveFailed: true }), false), false);
    assert.equal(stopShown(makeView({ items: [mine], running: false }), false), false);
    assert.equal(stopShown(null, false), false);
  });
  test('bannerFor: work left here while I still hold control does not say someone took it', () => {
    const own = 'That turn was ended before its work was shared. Its file changes are still on this computer only.';
    const took = 'Tobias took control while you were away. Work that had not reached GitHub is still on this computer.';
    const out = { inStep: false, reason: 'local-commits', files: [] };
    assert.deepEqual(bannerFor(makeView({ holder: 'karl', controlTaken: true, step: out })), { text: own, setAside: true });
    const neutral = bannerFor(makeView({ holder: 'karl', controlTaken: false, step: out }));
    assert.match(neutral.text, /^This folder has saved changes that are not in the session's shared code/,
      'no turn was ended: changes saved by hand, or before my first turn');
    assert.match(neutral.text, /run "git pull --no-rebase --no-edit origin conflab\/s" in this folder: it brings in/);
    assert.equal(neutral.aside, 'Set aside keeps these changes on this computer under the name conflab-aside/s-<date and time>, '
      + 'does not share them, and brings this folder back in step with the session.');
    const ahead = bannerFor(makeView({ holder: 'karl', step: { ...out, ahead: true } }));
    assert.deepEqual([ahead.calm, ahead.text], [true, 'They are saved in this folder, on this computer only. Choose Review changes to share them.']);
    assert.deepEqual(bannerFor(makeView({ holder: 'tobias', controlTaken: true, step: out })), { text: took, setAside: true });
    assert.deepEqual(bannerFor(makeView({ holder: 'tobias', step: out })), { text: took, setAside: true });
  });
  test('bannerFor: changes of my own are calm, and say how to share them; out of step says why', () => {
    const step = { inStep: false, reason: 'local-changes', files: ['a.txt', 'b.txt'], head: 'abc1234' };
    const mine = bannerFor(makeView({ step }));
    assert.deepEqual([mine.calm, mine.text], [true, 'Only you have them so far: a.txt, b.txt. Choose Review changes to share them.']);
    const theirs = bannerFor(makeView({ step, holder: 'tobias' }));
    assert.deepEqual([theirs.calm, theirs.text], [true, 'Only you have them so far: a.txt, b.txt. To share them, ask for control first (Request control is below). Then choose Share.']);
    assert.equal(mine.setAside && theirs.setAside, true);
    assert.ok(!/step/.test(mine.aside));
    const saved = { ...step, reason: 'local-commits', ahead: true, head: 'fff0000', files: [] };
    assert.match(bannerFor(makeView({ step: saved, holder: 'tobias' })).text, /^They are saved in this folder, on this computer only\. To share them, ask for control first/);
    const behind = bannerFor(makeView({ step: { ...step, head: 'fff0000' } }));
    assert.equal(behind.calm, undefined);
    assert.equal(behind.text, 'The session has gone on, and this folder could not follow: you have changes of your own here (a.txt, b.txt), and Conflab will not overwrite them.');
  });
  test('elsewhereLine is the plain sentence', () => {
    assert.equal(elsewhereLine(), 'Claude is working on this in another Conflab under your name.');
    assert.equal(elsewhereLine('ChatGPT'), 'ChatGPT is working on this in another Conflab under your name.');
  });
  test('problemNotice: the problem only when it comes from another Conflab, as text', () => {
    const text = 'This turn was marked as stopped from another Conflab under your name.';
    assert.equal(problemNotice({ claudeProblem: text, problemFrom: 'elsewhere' }), text);
    assert.equal(problemNotice({ claudeProblem: text, problemFrom: 'status' }), null, 'sign-in problems have their own line');
    assert.equal(problemNotice({ claudeProblem: null, problemFrom: null }), null);
    assert.equal(problemNotice({ claudeProblem: { x: 1 }, problemFrom: 'elsewhere' }), null);
    assert.equal(problemNotice(null), null);
  });
  test('the page uses them and puts the words in as text', () => {
    const app = read('app.js');
    for (const name of ['turnElsewhere(', 'stopLabel(', 'stopShown(', 'problemNotice(', 'elsewhereLine(']) assert.ok(app.includes(name), name);
    assert.ok(!/innerHTML/.test(app), 'no HTML from strings');
    const render = read('render.js');
    assert.ok(render.includes("'Stop that turn'"));
  });
});

describe('passTargets', () => {
  const three = [person('karl', 'Karl', 0), person('tobias', 'Tobias', 1), person('mia', 'Mia', 2, { requesting: true })];
  test('[] unless I am in control', () => {
    assert.deepEqual(passTargets(makeView({ me: 'tobias', holder: 'karl', people: three })), []);
  });
  test('people asking come first; never me', () => {
    const t = passTargets(makeView({ me: 'karl', holder: 'karl', people: three }));
    assert.deepEqual(t, [
      { id: 'mia', name: 'Mia', colour: 2, asked: true },
      { id: 'tobias', name: 'Tobias', colour: 1, asked: false },
    ]);
  });
});

test('personStatus', () => {
  const v = makeView({ me: 'karl', holder: 'karl', people: [person('karl', 'Karl', 0), person('tobias', 'Tobias', 1, { requesting: true }), person('mia', 'Mia', 2)] });
  const [k, t, m] = v.session.people;
  assert.equal(personStatus(k, v), 'You have control');
  assert.equal(personStatus(t, v), 'Asking for control');
  assert.equal(personStatus(m, v), 'Following along');
  const w = makeView({ me: 'tobias', holder: 'karl' });
  assert.equal(personStatus(w.session.people[0], w), 'Has control');
});

test('headerStatus', () => {
  const v = makeView();
  assert.equal(headerStatus(v), 'Your copy is on abc1234');
  const out = makeView({ step: { inStep: false, reason: 'local-changes', files: ['a'] } });
  assert.equal(headerStatus(out), 'You are out of step');
  assert.equal(headerStatus({ ...out, offline: true }), 'Cannot reach GitHub');
  assert.equal(headerStatus(makeView({ step: { inStep: false, reason: 'behind', files: [] } })), 'Updating…');
  assert.equal(headerStatus(makeView({ controlTaken: true })), 'You are out of step');
  // Only changes of my own: nothing is wrong.
  const own = (more, session = {}) => makeView({ step: { inStep: false, reason: 'local-changes', files: ['a.txt'], head: 'abc1234', ...more }, ...session });
  assert.deepEqual([headerStatus(own()), statusKind(own())], ['Changes not shared yet', 'own']);
  assert.equal(headerStatus(own({}, { holder: 'tobias' })), 'Changes not shared yet');
  assert.equal(statusKind(own({ reason: 'local-commits', ahead: true, head: 'fff0000', files: [] })), 'own', 'saved by hand on top of the session\'s code');
  assert.equal(statusKind(own({ head: 'fff0000' })), 'warn', 'the session has gone on meanwhile');
  assert.equal(statusKind(own({ reason: 'local-commits', files: [] })), 'warn');
  assert.equal(statusKind(own({}, { controlTaken: true })), 'warn');
  assert.equal(statusKind({ ...own(), offline: true }), 'offline');
});

test('the files a person is asked about: what the AI did not say it made, and changes of their own', () => {
  const row = (name, more = {}) => ({ name, files: 1, held: true, keep: true, ...more });
  const own = (rows, more = {}) => ({
    ai: 'claude', rows, more: 0, files: rows.reduce((n, r) => n + r.files, 0), held: rows.filter((r) => r.held).length,
    keep: rows.filter((r) => r.keep).length, keepAll: rows.filter((r) => r.keep).length > 1, stuck: rows.some((r) => !r.keep), ...more,
  });
  const view = (o, more = {}) => makeView({ canReview: true, step: { inStep: false, reason: 'local-changes', files: [], own: o }, ...more });
  const asked = ownFiles(view(own([row('a'), row('b', { keep: false })])));
  assert.equal(asked.text, 'Claude did not say it made these files. They are not shared.');
  assert.deepEqual(asked.rows, [
    { key: 'a', files: ['a'], share: true, keep: true, look: true, label: 'a' }, { key: 'b', files: ['b'], share: true, keep: false, look: true, label: 'b' }]);
  assert.deepEqual([asked.share, asked.keep, asked.aside, asked.more], [true, false, true, '']);
  const one = ownFiles(view(own([row('a')], { ai: 'chatgpt' })));
  assert.equal(one.text, 'ChatGPT did not say it made this file. It is not shared.');
  assert.deepEqual([one.share, one.keep, one.aside], [false, false, false]);
  assert.match(ownFiles(view(own([row('a'), row('b', { held: false })]))).text, /^Claude did not say it made these files, or you changed them/);
  const lines = ownFiles(view(own([row('node_modules/', { files: 12431 }), row('b.md', { was: 'a.md', files: 2, keep: false })]))).rows;
  assert.deepEqual(lines.map((r) => [r.label, r.files, r.look]), [['node_modules/: 12,431 files', ['node_modules/'], false], ['a.md, now b.md', ['a.md', 'b.md'], true]]);
  const many = Array.from({ length: 8 }, (_, n) => row(`f${n}`, { held: false }));
  const follower = ownFiles(view(own(many, { ai: null, more: 1003, files: 1011, keep: 1011 }), { me: 'tobias', canReview: false }));
  assert.equal(follower.text, 'You have changes that are not shared yet.');
  assert.match(follower.wait, /ask for control first \(Request control is below\)\. Then choose Share\.$/);
  assert.deepEqual([follower.rows.length, follower.more, follower.share, follower.keep, follower.aside], [8, 'and 1,003 more', false, true, true]);
  assert.ok(follower.rows.every((r) => !r.share && !r.look && r.keep));
  assert.equal(ownFiles(view(own([row('a', { held: false, keep: false })]), { me: 'tobias', canReview: false })), null, 'only Set aside is left: the banner');
  assert.equal(ownFiles(makeView({ step: { inStep: false, reason: 'local-changes', files: ['a'], own: null } })), null);
  assert.equal(ownFiles(makeView()), null);
  assert.equal(keptNote(['a']), 'a stays on this computer only. To undo that, delete its line in .git/info/exclude.');
  assert.equal(systemLine({ kind: 'outside', by: 'karl', hand: true, commits: [{ name: 'Karl', subject: 'a.txt' }, { name: 'Karl', subject: 'b\u202e.txt' }], count: 4 }, makeView({ me: 'tobias' })).text,
    'Karl shared changes made by hand: a.txt, b.txt and 2 more');
});

test('what an AI wrote that is kept on this computer: one line, and which keeping can be ended', () => {
  const reply = { seq: 5, kind: 'reply', by: 'karl', tool: 'claude' };
  const said = (list, item = reply) => wroteKept(item, makeView({ wroteKept: { 5: list } }));
  assert.deepEqual(said([{ file: 'gen/page.html', by: 'gen/' }]), {
    text: 'Claude also wrote gen/page.html, which you keep on this computer, so it was not shared.', stop: ['gen/'] });
  const many = [1, 2, 3, 4, 5].map((n) => ({ file: `gen/${n}`, by: 'gen/' }));
  assert.deepEqual(said([...many.slice(0, 2)], { ...reply, tool: 'chatgpt' }).text, 'ChatGPT also wrote gen/1 and gen/2, which you keep on this computer, so they were not shared.');
  assert.deepEqual(said(many), { text: 'Claude also wrote gen/1, gen/2, gen/3 and 2 more, which you keep on this computer, so they were not shared.', stop: ['gen/'] });
  assert.equal(said(many, { ...reply, seq: 6 }), null);
  assert.equal(wroteKept(reply, makeView()), null);
});

test('flipDeltas', () => {
  assert.deepEqual(
    flipDeltas([{ key: '7', left: 0, top: 100, width: 600, height: 40 }], [{ key: '7', left: 300, top: 100, width: 300, height: 40 }]),
    [{ key: '7', dx: -300, dy: 0, sx: 2, sy: 1 }],
  );
  assert.deepEqual(flipDeltas([{ key: 'a', left: 0, top: 0, width: 1, height: 1 }], [{ key: 'b', left: 5, top: 0, width: 1, height: 1 }]), []);
  assert.deepEqual(flipDeltas([{ key: 'a', left: 1, top: 2, width: 3, height: 4 }], [{ key: 'a', left: 1, top: 2, width: 3, height: 4 }]), []);
  assert.deepEqual(flipDeltas([{ key: 'a', left: 0, top: 0, width: 10, height: 4 }], [{ key: 'a', left: 5, top: 0, width: 0, height: 4 }]), []);
});

test('reduced motion', () => {
  assert.equal(motionMs(true), 0);
  assert.equal(motionMs(false), 320);
  assert.ok(read('app.js').includes('prefers-reduced-motion'));
  // The page-wide rule: no transition and no animation anywhere (the history's row fades included).
  assert.ok(read('style.css').includes('@media (prefers-reduced-motion: reduce) {\n  *, *::before, *::after { transition: none !important; animation: none !important; }'));
});

test("whose Claude", () => {
  const v = makeView({ me: 'karl' });
  assert.equal(replyHeader({ kind: 'reply', by: 'karl' }, v), 'via your Claude');
  assert.equal(replyHeader({ kind: 'reply', by: 'tobias' }, v), "via Tobias's Claude");
  assert.equal(replyHeader({ kind: 'reply', by: 'ghost' }, v), "via ghost's Claude");
  const w = makeView({ me: 'karl', people: [person('karl', 'Karl', 0), person('x', '<b>x</b>', 1)] });
  assert.ok(replyHeader({ kind: 'reply', by: 'x' }, w).includes('<b>x</b>'));
});

test('tool activity is one line', () => {
  assert.equal(activitySummary([]), '');
  assert.equal(activitySummary(undefined), '');
  assert.equal(activitySummary(['Edited notes.txt']), 'Edited notes.txt');
  assert.equal(activitySummary(['Edited notes.txt', 'Ran npm test', 'Edited a.js']), 'Edited notes.txt +2 more');
});

test('name once per run', () => {
  const items = [
    { seq: 1, kind: 'prompt', by: 'karl' },
    { seq: 2, kind: 'reply', by: 'karl' },
    { seq: 3, kind: 'prompt', by: 'karl' },
    { seq: 4, kind: 'pass', from: 'karl', to: 'tobias' },
    { seq: 5, kind: 'prompt', by: 'tobias' },
    { seq: 6, kind: 'reply', by: 'tobias' },
  ];
  assert.deepEqual(items.map((_, i) => startsRun(items, i)), [true, false, false, false, true, false]);
  const only = filterItems(items, 'tobias');
  assert.equal(only[1].seq, 5);
  assert.equal(startsRun(only, 1), true);
});

test('run ends: the tail, avatar and time go on the last bubble', () => {
  const items = [
    { seq: 1, kind: 'prompt', by: 'karl' },
    { seq: 2, kind: 'prompt', by: 'karl' },
    { seq: 3, kind: 'prompt', by: 'karl' },
    { seq: 4, kind: 'reply', by: 'karl' },
    { seq: 5, kind: 'prompt', by: 'karl' },
    { seq: 6, kind: 'pass', from: 'karl', to: 'tobias' },
    { seq: 7, kind: 'prompt', by: 'tobias' },
    { seq: 8, kind: 'prompt', by: 'karl' },
  ];
  assert.deepEqual(items.map((_, i) => endsRun(items, i)), [false, false, true, false, true, false, true, true]);
  assert.deepEqual(items.map((_, i) => runPosition(items, i)), ['first', 'mid', 'last', null, 'last', null, 'solo', 'solo']);
  assert.equal(endsRun([], 0), false);
});

test('system lines', () => {
  const v = makeView({ me: 'tobias', holder: 'tobias' });
  assert.deepEqual(systemLine({ kind: 'pass', from: 'karl', to: 'tobias', note: 'your go' }, v),
    { icon: 'pass', text: 'Karl passed control to you', note: 'your go' });
  assert.deepEqual(systemLine({ kind: 'takeover', by: 'tobias', from: 'karl' }, v),
    { icon: 'takeover', text: 'You took control from Karl', note: '' });
  assert.deepEqual(systemLine({ kind: 'stopped', by: 'karl' }, v), { icon: 'stopped', text: 'Karl stopped Claude', note: '' });
  assert.equal(systemLine({ kind: 'prompt', by: 'karl' }, v), null);
  assert.equal(systemLine({ kind: 'pass', from: 'ghost', to: 'karl' }, v).text, 'ghost passed control to Karl');
  assert.deepEqual(systemLine({ kind: 'outside', by: 'karl', commits: [{ name: 'Robin Web', subject: 'Fix typo' }, { name: '', subject: 'b' }], count: 3 }, v),
    { icon: 'commit', text: 'Changes came in from outside Conflab: “Fix typo” by Robin Web, “b” by someone and 1 more', note: '' });
  assert.equal(systemLine({ kind: 'outside', by: 'karl', commits: 'x' }, v).text, 'Changes came in from outside Conflab');
  // Written by anyone who can change the code: cleaned and cut when read, too.
  assert.equal(systemLine({ kind: 'outside', by: 'karl', count: 1, commits: [{ name: 'Rob\u202Ein\u2066', subject: `a\u2028b ${'y'.repeat(200)}` }] }, v).text,
    `Changes came in from outside Conflab: “a b ${'y'.repeat(116)}” by Robin`);
  assert.deepEqual(itemPlacement({ kind: 'outside', by: 'tobias' }, v, 'columns'), { column: 'all', side: 'centre' });
});

test('new divider', () => {
  const items = [1, 2, 3, 4, 5, 6].map((seq) => ({ seq, kind: 'prompt', by: 'karl' }));
  const card = { count: 3, upTo: 6, people: [] };
  assert.equal(newDividerSeq(makeView({ items, lastSeenSeq: 3, catchUp: card })), 4);
  assert.equal(newDividerSeq(makeView({ items, lastSeenSeq: 3, catchUp: null })), null);
  assert.equal(newDividerSeq(makeView({ items, lastSeenSeq: 6, catchUp: card })), null);
  assert.equal(newDividerSeq({ me: { id: 'karl' }, session: null }), null);
});

test('seen only when seen', () => {
  const yes = { visible: true, atBottom: true, filtered: false, cardShowing: false };
  assert.equal(shouldMarkSeen(yes), true);
  for (const k of Object.keys(yes)) assert.equal(shouldMarkSeen({ ...yes, [k]: !yes[k] }), false, k);
});

test('pending requests', () => {
  const people = [person('karl', 'Karl', 0), person('tobias', 'Tobias', 1, { requesting: true }), person('mia', 'Mia', 2)];
  const forKarl = pendingLines(makeView({ me: 'karl', holder: 'karl', people }));
  assert.deepEqual(forKarl, [{ person: 'tobias', name: 'Tobias', colour: 1, kind: 'asks-me' }]);
  assert.equal(pendingLines(makeView({ me: 'tobias', holder: 'karl', people }))[0].kind, 'i-asked');
  assert.equal(pendingLines(makeView({ me: 'mia', holder: 'karl', people }))[0].kind, 'asks-other');
  assert.deepEqual(pendingLines(makeView({ me: 'karl', holder: 'karl' })), []);
  assert.deepEqual(pendingLines({ me: { id: 'karl' }, session: null }), []);
});

describe('views arrive in order', () => {
  test('isNewerView drops a view older than the one shown', () => {
    assert.equal(isNewerView(null, { rev: 1 }), true);
    assert.equal(isNewerView({ rev: 4 }, { rev: 5 }), true);
    assert.equal(isNewerView({ rev: 5 }, { rev: 5 }), true, 'the same rev is the same content');
    assert.equal(isNewerView({ rev: 5 }, { rev: 4 }), false);
    assert.equal(isNewerView({ rev: 5 }, {}), true, 'a view without rev is taken');
    assert.equal(isNewerView({}, { rev: 1 }), true);
  });
});

describe('set aside notice', () => {
  test('names the stash and every branch the work went to', () => {
    assert.equal(asideNotice(null), null);
    assert.equal(asideNotice({ stashed: false, branch: null, branches: [] }), null);
    assert.deepEqual(asideNotice({ stashed: true, branch: null, branches: [] }), [
      { type: 'text', text: 'Your changes are put away on this computer.' },
    ]);
    assert.deepEqual(asideNotice({ stashed: false, branch: 'conflab-aside/s-1', branches: ['conflab-aside/s-1'] }), [
      { type: 'text', text: 'Your saved changes are kept on this computer under the name ' },
      { type: 'code', text: 'conflab-aside/s-1' },
      { type: 'text', text: '.' },
    ]);
    assert.deepEqual(asideNotice({ stashed: true, branch: 'conflab-aside/a', branches: ['conflab-aside/a', 'conflab-aside/b'] }), [
      { type: 'text', text: 'Your saved changes are kept on this computer under the names ' },
      { type: 'code', text: 'conflab-aside/a' },
      { type: 'text', text: ' and ' },
      { type: 'code', text: 'conflab-aside/b' },
      { type: 'text', text: '. Your other changes are put away on this computer.' },
    ]);
    assert.match(asideNotice({ stashed: true, branches: [], kept: 'conflab/half-done' })[0].text, /by hand is in the folder "conflab\/half-done", in the project's Git folder\.$/);
    // An older engine that only gives `branch`.
    assert.deepEqual(asideNotice({ stashed: false, branch: 'conflab-aside/x' })[1], { type: 'code', text: 'conflab-aside/x' });
  });

  test('a branch name is text, never markup', () => {
    const parts = asideNotice({ stashed: false, branches: ['<b>x</b>'] });
    assert.equal(parts[1].text, '<b>x</b>');
  });
});

describe('bring my changes back', () => {
  test('the line is there while something is put away, and not while the folder is half done', () => {
    const at = '2026-12-23T10:06:00.000Z';
    assert.match(asideWaiting(makeView({ aside: { at, sha: 'abc1234' } })), /^Your changes from .*23.*, .+ are put away on this computer\.$/);
    assert.equal(asideWaiting(makeView({ aside: null })), null);
    assert.equal(asideWaiting(makeView({ aside: { at: 'x' } })), null);
    assert.equal(asideWaiting(null), null);
    assert.equal(asideWaiting(makeView({ aside: { at }, step: { inStep: false, reason: 'local-changes', files: ['a'], half: ['a'] } })), null);
  });
  test('what came back, which copies were made, and what stays', () => {
    assert.equal(broughtText(null), null);
    assert.equal(broughtText({ back: [], copies: [], stays: [] }), 'The session has all of these changes already.');
    assert.equal(broughtText({ back: ['a.txt', 'b.txt'] }), 'Your changes are back in this folder: "a.txt", "b.txt".');
    assert.equal(broughtText({ back: [], copies: [{ of: 'Kitchen trial.pptx', name: 'Kitchen trial (Jonas).pptx' }], stays: [] }),
      '"Kitchen trial.pptx" was changed here meanwhile and stays as it is. Your version is beside it: "Kitchen trial (Jonas).pptx".');
    assert.equal(broughtText({ back: ['c'], copies: [{ of: 'a', name: 'a (J)', shown: true }, { of: 'b', name: 'b (J)' }], stays: ['d'], kept: 'conflab/half-done' }),
      'Your changes are back in this folder: "c". "a", "b" were changed here meanwhile and stay as they are. Your versions are beside them: "a (J)", "b (J)". '
      + 'You had deleted "d", but it was changed meanwhile, so it stays. Git was told to leave your file alone, but cannot be told so for the copy: it would share "a (J)". '
      + 'What you had begun to put together by hand is in the folder "conflab/half-done", in the project\'s Git folder.');
    assert.match(broughtText({ copies: [{ of: 'a', name: 'a (J)', kept: true }] }), /: "a \(J\)"\. "a \(J\)" stays on this computer only, as your own file was before\.$/);
    assert.match(broughtText({ back: Array.from({ length: 13 }, (_, i) => `f${i}`) }), /"f9" and 3 more\.$/);
  });
  test('a folder that Git left half done: one sentence and one button; a merge the person began is left alone', () => {
    const step = { inStep: false, reason: 'local-changes', files: ['a.pptx', 'b'], half: ['a.pptx'], busyText: '' };
    // Also when the folder is at the session's own commit: this is not the calm one.
    const at = makeView({ commit: 'abc1234', step: { ...step, head: 'abc1234' } });
    assert.deepEqual([bannerFor(at).keepBoth, bannerFor(at).calm, statusKind(at)], [true, undefined, 'warn']);
    const b = bannerFor(makeView({ step }));
    assert.deepEqual([b.setAside, b.keepBoth], [false, true]);
    assert.match(b.text, /^Git stopped half way while it put your changes and the session's together: "a\.pptx"\. Keep both versions/);
    assert.deepEqual(bannerFor(makeView({ step: { ...step, busyText: 'Git is still combining.' } })), { text: 'Conflab leaves this folder as it is for now. Git is still combining.', setAside: false });
  });
});

describe('announcements', () => {
  const v = makeView({ me: 'tobias' });
  test('one short line per new item', () => {
    assert.equal(announcement({ kind: 'prompt', by: 'karl', text: 'add notes' }, v), 'Karl: add notes');
    assert.equal(announcement({ kind: 'prompt', by: 'tobias', text: 'x' }, v), 'You: x');
    assert.equal(announcement({ kind: 'reply', by: 'karl', text: 'Done.\nMore.', summary: 'added notes' }, v), "Reply via Karl's Claude: added notes");
    assert.equal(announcement({ kind: 'reply', by: 'tobias', text: 'Done.\nMore.' }, v), 'Reply via your Claude: Done.');
    assert.equal(announcement({ kind: 'reply', by: 'karl', error: 'boom' }, v), "Reply via Karl's Claude: it failed.");
    assert.equal(announcement({ kind: 'pass', from: 'karl', to: 'tobias', note: 'go' }, v), 'Karl passed control to you');
    assert.equal(announcement({ kind: 'nothing' }, v), null);
    const long = announcement({ kind: 'prompt', by: 'karl', text: 'a'.repeat(500) }, v);
    assert.ok(long.length <= 160 && long.endsWith('…'));
  });
});

describe('sessionTitle: the start box text as a session name', () => {
  test('empty or blank text gives no title', () => {
    for (const t of ['', '   ', '\n\n', null, undefined]) assert.equal(sessionTitle(t), '');
  });

  test('short text stays as it is, trimmed', () => {
    assert.equal(sessionTitle('  Login page  '), 'Login page');
    const sixty = 'a'.repeat(60);
    assert.equal(sessionTitle(sixty), sixty);
  });

  test('long text is cut at a word boundary, with …', () => {
    const text = 'Add a login page with email and password, and a link to reset a forgotten password';
    const t = sessionTitle(text);
    assert.equal(t, 'Add a login page with email and password, and a link to…');
    assert.ok(t.length <= 61);
    assert.ok(text.startsWith(t.slice(0, -1)));
  });

  test('one long word is cut at 60 characters, with …', () => {
    assert.equal(sessionTitle('x'.repeat(80)), `${'x'.repeat(60)}…`);
  });

  test('more than one line: the first line with words in it', () => {
    assert.equal(sessionTitle('\n   \nFix the header\nIt overlaps the logo on small screens.'), 'Fix the header');
    assert.equal(sessionTitle('Fix the header\r\nmore'), 'Fix the header');
  });
});

describe('look', () => {
  test('light and dark', () => {
    assert.ok(read('style.css').includes('@media (prefers-color-scheme: dark)'));
    assert.ok(read('index.html').includes('name="color-scheme"'));
  });

  // WCAG relative luminance and contrast ratio.
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const tokens = (block) => Object.fromEntries([...block.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2]]));

  const css = read('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const lightMatch = /:root\s*\{([^}]*)\}/.exec(css);
  const darkMatch = /@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}\s*\}/.exec(css);

  test('contrast (WCAG AA) in light and dark', () => {
    assert.ok(lightMatch && darkMatch, 'token blocks found');
    const light = tokens(lightMatch[1]);
    const dark = { ...light, ...tokens(darkMatch[1]) };
    for (const [name, t] of [['light', light], ['dark', dark]]) {
      const check = (fg, bg, min) => {
        assert.ok(t[fg] && t[bg], `${name}: --${fg} and --${bg} defined`);
        const r = ratio(t[fg], t[bg]);
        assert.ok(r >= min, `${name}: --${fg} on --${bg} is ${r.toFixed(2)}, needs ${min}`);
      };
      const grounds = ['bg', 'surface', 'sunk', 'side'];
      for (const g of grounds) { check('ink', g, 4.5); check('muted', g, 4.5); }
      for (const f of ['p0-fill', 'p1-fill', 'p2-fill', 'px-fill']) check('on-fill', f, 4.5);
      for (const n of [0, 1, 2]) {
        for (const g of grounds) check(`p${n}-text`, g, 4.5);
        check('ink', `p${n}-tint`, 4.5);
        check(`p${n}-text`, `p${n}-tint`, 4.5);
        check('muted', `p${n}-tint`, 4.5);
        // The ring around a holder's avatar and a focused person fill reads against the grounds.
        for (const g of ['bg', 'surface', `p${n}-tint`]) check(`p${n}-fill`, g, 3);
      }
      for (const g of ['danger-tint', 'warn-tint', 'ok-tint']) check('muted', g, 4.5);
      check('ok', 'ok-tint', 4.5);
      check('code-ink', 'code-bg', 4.5);
      check('danger', 'danger-tint', 4.5);
      check('warn', 'warn-tint', 4.5);
      for (const g of ['bg', 'surface']) { check('focus', g, 3); check('line-strong', g, 3); }
      // The Project screen's eight branch colours are lines and rings: graphics, 3:1 on each ground.
      for (let n = 0; n < 8; n++) for (const g of ['bg', 'surface', 'sunk']) check(`g${n}-fill`, g, 3);
      // The face of an author who is no known person: initials in the ground's colour on muted.
      check('bg', 'muted', 4.5);
      // A pressed lane name (the history's branch filter): the label filled solid, --on-fill text.
      for (let n = 0; n < 8; n++) check('on-fill', `g${n}-fill`, 4.5);
    }
  });

  // What the Project screen lays over its grounds, as the browser blends it (color-mix with
  // transparent, in srgb): the open row's neutral, a tip row's band, a branch label. The mixes
  // are the style sheet's, checked below as written.
  test('the Project screen\'s blends keep their text and lines readable, light and dark', () => {
    const style = read('style.css');
    for (const rule of [
      '--open: color-mix(in srgb, var(--ink) 10%, transparent);',
      'background: color-mix(in srgb, var(--g-fill) 18%, transparent);',   // a tip row's band
      'background: color-mix(in srgb, var(--g-fill) 30%, transparent);',   // a branch label
    ]) assert.ok(style.includes(rule), rule);
    const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
    const over = (fg, a, bg) => `#${rgb(fg).map((v, i) => Math.round(v * a + rgb(bg)[i] * (1 - a)).toString(16).padStart(2, '0')).join('')}`;
    const light = tokens(lightMatch[1]);
    const dark = { ...light, ...tokens(darkMatch[1]) };
    for (const [name, t] of [['light', light], ['dark', dark]]) {
      const check = (fg, bg, min, what) => {
        const r = ratio(fg, bg);
        assert.ok(r >= min, `${name}: ${what} is ${r.toFixed(2)}, needs ${min}`);
      };
      for (const ground of ['bg', 'lane stripe']) {
        const g0 = ground === 'bg' ? t.bg : over(t.sunk, 0.45, t.bg);   // --lane, the even lanes' stripe
        const open = over(t.ink, 0.10, g0);
        check(t.muted, open, 4.5, `muted on the open row (${ground})`);
        for (let n = 0; n < 8; n++) {
          const c = t[`g${n}-fill`];
          check(c, open, 3, `--g${n}-fill on the open row (${ground})`);
          // The darkest-in-light, lightest-in-dark label: on the band, under the open row's neutral.
          const label = over(c, 0.30, over(t.ink, 0.10, over(c, 0.18, g0)));
          check(t.ink, label, 4.5, `ink on a g${n} label (${ground})`);
          check(c, over(c, 0.18, g0), 3, `--g${n}-fill on its own band (${ground})`);
        }
      }
    }
  });

  test('no raw hex colour outside the token blocks', () => {
    const rest = css.replace(lightMatch[0], '').replace(darkMatch[0], '');
    for (const body of rest.matchAll(/\{([^{}]*)\}/g)) {
      for (const decl of body[1].split(';')) {
        const i = decl.indexOf(':');
        if (i < 0) continue;
        assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(decl.slice(i + 1)), `raw colour in: ${decl.trim()}`);
      }
    }
  });

  test('index.html loads only local files: the page, its logo and its icons', () => {
    const html = read('index.html');
    assert.ok(!/https?:\/\//.test(html), 'no internet URL');
    const refs = [...html.matchAll(/(?:src|href|srcset)="([^"#][^"]*)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(refs, ['/app.js', '/favicon.ico', '/favicon.svg', '/logo-dark.svg', '/logo-light.svg', '/preview.js', '/render.js', '/style.css', '/text.js']);
    assert.match(html, /<img [^>]*alt="Conflab"/, 'the logo has the accessible name Conflab');
    assert.match(html, /<source [^>]*media="\(prefers-color-scheme: dark\)"/);
  });

  test('the brand SVGs are inert: no script, event attribute or outside reference', () => {
    for (const f of ['logo-light.svg', 'logo-dark.svg', 'favicon.svg']) {
      const svg = read(f);
      assert.ok(svg.startsWith('<svg'), f);
      assert.ok(!/<script/i.test(svg), `${f}: script`);
      assert.ok(!/\son[a-z]+\s*=/i.test(svg), `${f}: event attribute`);
      assert.ok(!/<(foreignObject|image|use|a)\b/i.test(svg), `${f}: element that can load or link`);
      assert.ok(!/(?:href|src)\s*=/i.test(svg), `${f}: href or src`);
      for (const m of svg.matchAll(/url\(([^)]*)\)/g)) assert.match(m[1], /^#/, `${f}: url() outside the file`);
      assert.ok(!/@import/i.test(svg), `${f}: @import`);
    }
    const ico = fs.readFileSync(path.join(PUBLIC, 'favicon.ico'));
    assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0], 'favicon.ico is an icon file');
  });
});

test('trailSummary counts notes and steps in words', () => {
  assert.equal(trailSummary([{ k: 'note', text: 'a' }, { k: 'step', label: 'x' }, { k: 'step', label: 'y' }, { k: 'gap', n: 4 }]), '1 note, 2 steps');
  assert.equal(trailSummary([{ k: 'step', label: 'x' }]), '1 step');
  assert.equal(trailSummary([{ k: 'note', text: 'a' }, { k: 'note', text: 'b' }]), '2 notes');
  assert.equal(trailSummary([]), '');
  assert.equal(trailSummary(null), '');
  assert.equal(trailSummary([null, 'x', { k: 'other' }]), '');
});

test('trailGapLine says how many notes and steps were left out, wherever the gap sits', () => {
  assert.equal(trailGapLine(1), '1 note or step was left out here.');
  assert.equal(trailGapLine(200), '200 notes and steps were left out here.');
  assert.equal(trailGapLine('x'), '0 notes and steps were left out here.');
  assert.ok(!read('app.js').includes('earlier steps'), 'the page uses trailGapLine');
});

describe('cardShows: the card is for what was missed, not for what arrives before my eyes', () => {
  const s = (upTo, more) => ({ iAmHolder: false, catchUp: upTo ? { upTo } : null, ...more });
  const here = { on: false, before: s(0), next: s(4), watching: true, atBottom: true, marked: 0 };
  test('an answer that arrives while I look shows no card, also when I am reading further up', () => {
    assert.equal(cardShows(here), false);
    assert.equal(cardShows({ ...here, atBottom: false }), false);
    assert.equal(cardShows({ ...here, before: s(4), next: s(6) }), false);
  });
  test('one that came before the page was opened, or while it was not in view, does', () => {
    assert.equal(cardShows({ ...here, before: null }), true);
    assert.equal(cardShows({ ...here, watching: false }), true);
    assert.equal(cardShows({ ...here, watching: false, marked: 4 }), false, 'seen; only the answer to that is still on its way');
  });
  test('control arrives, and something is still unread', () => {
    const next = s(4, { iAmHolder: true });
    assert.equal(cardShows({ ...here, before: s(4), next, atBottom: false }), true);
    assert.equal(cardShows({ ...here, before: s(4), next, atBottom: false, marked: 4 }), false);
    assert.equal(cardShows({ ...here, next }), false, 'it is at the bottom, in view');
    assert.equal(cardShows({ ...here, before: next, next, atBottom: false }), false, 'I had control already');
  });
  test('it stays until it is dealt with', () => {
    assert.equal(cardShows({ ...here, on: true }), true);
    assert.equal(cardShows({ ...here, on: true, next: s(0) }), false);
    assert.equal(cardShows({ ...here, before: null, next: null }), false);
  });
});

describe('what was not allowed: one quiet line', () => {
  const at = (more) => notAllowed({ by: 'karl', tool: 'claude', denials: ['Ran curl x', 'Ran npm publish'], ...more }, makeView());
  test('counts them, and says what was wanted, not that it ran', () => {
    assert.deepEqual(at(), { text: '2 commands were not allowed', list: ['curl x', 'npm publish'], help: ALLOW_URL });
    assert.equal(at({ denials: ['Ran curl x'] }).text, '1 command was not allowed');
    assert.deepEqual([at({ denials: ['Ran curl x', 'Read a.txt'] }).text, at({ denials: ['Used WebFetch'] }).text], ['2 steps were not allowed', '1 step was not allowed']);
    for (const denials of [[], null, undefined, 'x', [3]]) assert.equal(at({ denials }), null);
  });
  test('how to allow them: only for the person whose Claude it is', () => {
    assert.equal(at({ by: 'tobias' }).help, null);
    assert.equal(at({ tool: 'chatgpt' }).help, null, 'ChatGPT has no such list');
    const slug = ALLOW_URL.split('#')[1];
    const manual = fs.readFileSync(path.join(PUBLIC, '..', ...ALLOW_URL.split('#')[0].split('/blob/HEAD/')[1].split('/')), 'utf8');
    assert.ok([...manual.matchAll(/^#+ (.*)$/gm)].some((m) => m[1].toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-') === slug), slug);
  });
  test('the page has no "Refused" any more, and a step in the trail does not say it ran', () => {
    assert.ok(!/['`]Refused/.test(read('app.js')));
    assert.equal(stepLabel({ k: 'step', label: 'Ran curl x', denied: true }), 'curl x');
    assert.equal(stepLabel({ k: 'step', label: 'Ran curl x' }), 'Ran curl x');
  });
});

test('stepMarks says in words what happened to a step', () => {
  assert.deepEqual(stepMarks({ k: 'step', label: 'x' }), []);
  assert.deepEqual(stepMarks({ k: 'step', label: 'x', denied: true }), ['not allowed']);
  assert.deepEqual(stepMarks({ k: 'step', label: 'x', failed: true, cut: true }), ['failed', 'shortened']);
  assert.deepEqual(stepMarks({ k: 'step', label: 'x', cut: true }), ['shortened']);
  assert.deepEqual(stepMarks(null), []);
});

test('stepMarks: a shortened note gets the same mark as a shortened step, and the page shows it', () => {
  assert.deepEqual(stepMarks({ k: 'note', text: 'x', cut: true }), ['shortened']);
  assert.deepEqual(stepMarks({ k: 'note', text: 'x' }), []);
  assert.deepEqual(stepMarks({ k: 'note', text: 'x', cut: 'yes' }), []);
  // The page's note line uses the same helper, so a shortened note shows the mark in words.
  const fn = read('app.js').match(/function trailItemEl[\s\S]*?\n}\n/)?.[0] ?? '';
  const noteBranch = fn.slice(fn.indexOf("k === 'note'"), fn.indexOf("k === 'gap'"));
  assert.ok(noteBranch.includes('stepMarks(item)'), noteBranch);
});

test('diffLines classes each line of a patch', () => {
  const text = 'diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n same\n-old\n+new\n\\ No newline at end of file';
  assert.deepEqual(diffLines(text).map((l) => l.kind), ['meta', 'meta', 'meta', 'meta', 'hunk', 'ctx', 'del', 'add', 'meta']);
  assert.deepEqual(diffLines(''), []);
  assert.deepEqual(diffLines(null), []);
  assert.deepEqual(diffLines('plain message'), [{ kind: 'ctx', text: 'plain message' }]);
});

test('reuseLines keeps each line that still shows the same thing, wherever it moved to', () => {
  // The oldest were left out: a gap line comes first and the rest move up.
  assert.deepEqual(reuseLines(['a', 'b', 'c', 'd'], ['gap', 'c', 'd', 'e']), [-1, 2, 3, -1]);
  // A line that changed (a step whose output arrived) is new; the others stay.
  assert.deepEqual(reuseLines(['a', 'b'], ['a', 'b2']), [0, -1]);
  // Lines that show the same thing are each used once, where the rest of the trail puts them:
  // a new copy added at the end is new; when the oldest are left out, the later copy stays.
  assert.deepEqual(reuseLines(['x', 'x'], ['x', 'x', 'x']), [0, 1, -1]);
  assert.deepEqual(reuseLines(['x', 'x', 'y'], ['g', 'x', 'y']), [-1, 1, 2]);
  assert.deepEqual(reuseLines(['a', 'x', 'x', 'y'], ['g', 'x', 'y', 'z']), [-1, 2, 3, -1]);
  assert.deepEqual(reuseLines([], ['a']), [-1]);
  assert.deepEqual(reuseLines(['a'], []), []);
  // The page's trail goes through it, so an output the reader opened stays open.
  const fn = read('app.js').match(/function patchTrail[\s\S]*?\n}\n/)?.[0] ?? '';
  assert.ok(fn.includes('reuseLines('), fn);
});

describe('watchAge: how old the snapshot of a turn on another computer is', () => {
  const at = '2026-12-15T10:00:00.000Z';
  const t = Date.parse(at);
  test('in steps of 5 seconds, up to the threshold', () => {
    assert.equal(WATCH_STALE_MS, 60000);
    assert.equal(watchAge(at, t, 'Karl'), 'Updated just now');
    assert.equal(watchAge(at, t + 4999, 'Karl'), 'Updated just now');
    assert.equal(watchAge(at, t + 5000, 'Karl'), 'Updated 5 seconds ago');
    assert.equal(watchAge(at, t + 12000, 'Karl'), 'Updated 10 seconds ago');
    assert.equal(watchAge(at, t + 59999, 'Karl'), 'Updated 55 seconds ago');
  });
  test('from the threshold on, says plainly that their Conflab may be closed, or either side offline', () => {
    const tail = 'Conflab may be closed, or one of you may be offline.';
    assert.equal(watchAge(at, t + 60000, 'Karl'), `No update for 1 minute. Karl's ${tail}`);
    assert.equal(watchAge(at, t + 125000, 'Karl'), `No update for 2 minutes. Karl's ${tail}`);
    assert.equal(watchAge(at, t + 3 * 3600000 + 5000, 'Karl'), `No update for 3 hours. Karl's ${tail}`);
    assert.equal(watchAge(at, t + 3600000, ''), `No update for 1 hour. Their ${tail}`);
    assert.equal(watchAge(at, t + 3600000, '   '), `No update for 1 hour. Their ${tail}`);
    assert.equal(watchAge(at, t + 3600000, null), `No update for 1 hour. Their ${tail}`);
  });
  test('a time ahead of this clock is just now; a time that cannot be read is nothing', () => {
    assert.equal(watchAge(at, t - 3600000, 'Karl'), 'Updated just now');
    assert.equal(watchAge('yesterday', t, 'Karl'), '');
    assert.equal(watchAge(7, t, 'Karl'), '');
    assert.equal(watchAge(null, t, 'Karl'), '');
  });
});

test('the watched turn: from the latest view only, its age counting between views, never announced', () => {
  const app = read('app.js');
  const fn = app.match(/function renderWorking[\s\S]*?\n}\n/)?.[0] ?? '';
  assert.ok(fn.includes('s.watch'), 'renderWorking reads the view');
  // The age is from when this computer read the snapshot, never from the other computer's time.
  assert.ok(fn.includes('watch?.seen'), 'the age is from watch.seen');
  assert.doesNotMatch(app, /watch\??\.at\b/, 'nothing depends on watch.at');
  const age = app.match(/function renderWatchAge[\s\S]*?\n}\n/)?.[0] ?? '';
  assert.ok(fn.includes('renderWatchAge()') && age.includes('watchAge('), 'shows the age');
  assert.ok(age.includes('clearInterval(watchTimer)'), 'the age timer is stopped when no watch is shown');
  // The age line sits outside the role="status" line, as the trail does.
  const box = app.match(/function workingBox[\s\S]*?\n}\n/)?.[0] ?? '';
  const state = box.match(/h\('div', \{ class: 'state', role: 'status' \}[^\n]*/)?.[0] ?? '';
  assert.ok(state && !state.includes('age'), state);
});

// ---- the Project screen: pure helpers (T7) -----------------------------------------------------

describe('agoText', () => {
  const at = '2026-12-15T10:00:00.000Z';
  const t = Date.parse(at);
  test('just now, minutes, hours, days, then the date', () => {
    assert.equal(agoText(at, t + 59999), 'just now');
    assert.equal(agoText(at, t - 3600000), 'just now');
    assert.equal(agoText(at, t + 60000), '1 minute ago');
    assert.equal(agoText(at, t + 5 * 60000 + 59000), '5 minutes ago');
    assert.equal(agoText(at, t + 3600000), '1 hour ago');
    assert.equal(agoText(at, t + 23 * 3600000), '23 hours ago');
    assert.equal(agoText(at, t + 86400000), '1 day ago');
    assert.equal(agoText(at, t + 29 * 86400000), '29 days ago');
    assert.equal(agoText(at, t + 30 * 86400000), new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }));
    assert.equal(agoText('soon', t), '');
    assert.equal(agoText(null, t), '');
  });
});

// An overview cut down to what the helpers read.
const K1 = 'a'.repeat(40);
const K2 = 'b'.repeat(40);
const K3 = 'c'.repeat(40);
const K4 = 'd'.repeat(40);
function makeOverview({ main = 'main', develop = 'develop', lanes = [], commits = {}, ...rest } = {}) {
  return {
    rev: 1, state: 'ready', checkedAt: '2026-12-15T10:00:00.000Z', offline: false, error: null, noMain: false,
    people: [
      { id: 'karl', name: 'Karl', colour: 0, isMe: true }, { id: 'tobias', name: 'Tobias', colour: 1, isMe: false },
      { id: 'ann', name: 'Ann', colour: 2, isMe: false },
    ],
    lanes: [
      { key: 'main', kind: 'main', branch: main, label: main, base: null, tip: K1, dots: [K1], waiting: 0, turns: 0, byPerson: [], inMain: false, earlier: 0, folded: false },
      ...(develop ? [{ key: 'develop', kind: 'develop', branch: develop, label: develop, base: 'main', tip: K2, dots: [K2], waiting: 1, turns: 0, byPerson: [], inMain: false, earlier: 0, folded: false }] : []),
      ...lanes,
    ],
    moreHidden: 0, unreadable: 0,
    commits: { [K1]: { sha: K1, at: '2026-12-15T08:00:00.000Z', gitAt: '2026-12-15T08:00:00.000Z' }, ...commits },
    rows: [], rowsCut: false, ...rest,
  };
}
const sessionLane = (extra) => ({
  key: 's:login', kind: 'session', branch: 'conflab/login', label: 'Login page', base: 'develop', colour: 0,
  waiting: 0, waitingCapped: false, turns: 0, byPerson: [], inMain: false, dots: [], earlier: 0, folded: false, ...extra,
});

describe('laneSentence (L7) and laneSpoken (L8)', () => {
  const now = Date.parse('2026-12-15T10:00:00.000Z');
  const say = (extra, o = {}) => {
    const lane = sessionLane(extra);
    return laneSentence(lane, makeOverview({ ...o, lanes: [lane] }), now);
  };
  test('every row of L7, singular and plural, with the real branch names', () => {
    const o = makeOverview();
    assert.equal(laneSentence(o.lanes[0], o, now), 'Latest change 2 hours ago');
    assert.equal(say({ inMain: true }), 'Everything is in main');
    assert.equal(say({ inMain: true }, { main: 'master' }), 'Everything is in master');
    assert.equal(say({}), 'Everything is in develop');
    assert.equal(say({}, { develop: 'development' }), 'Everything is in development');
    assert.equal(say({ waiting: 1001, waitingCapped: true, turns: 400 }), 'More than 1,000 changes not in develop yet');
    assert.equal(say({ waiting: 1, turns: 1 }), '1 turn not in develop yet');
    assert.equal(say({ waiting: 3, turns: 3 }), '3 turns not in develop yet');
    assert.equal(say({ waiting: 4, turns: 3 }), '3 turns and 1 other change not in develop yet');
    assert.equal(say({ waiting: 5, turns: 3 }), '3 turns and 2 other changes not in develop yet');
    assert.equal(say({ waiting: 1, turns: 0 }), '1 change not in develop yet');
    assert.equal(say({ waiting: 4, turns: 0 }), '4 changes not in develop yet');
    assert.equal(say({ waiting: 2, turns: 2, base: 'main' }, { develop: null }), '2 turns not in main yet');
  });
  test('the spoken sentence names me first, then by turns and name', () => {
    const lane = sessionLane({ base: 'develop', waiting: 3, turns: 3, byPerson: [{ person: 'tobias', turns: 1 }, { person: 'karl', turns: 2 }] });
    const o = makeOverview({ lanes: [lane] });
    assert.equal(laneSpoken(lane, o, now), 'Login page: 3 turns not in develop yet, 2 by you, 1 by Tobias');
    const tie = sessionLane({ waiting: 2, turns: 2, byPerson: [{ person: 'tobias', turns: 1 }, { person: 'ann', turns: 1 }] });
    assert.equal(laneSpoken(tie, makeOverview({ lanes: [tie] }), now), 'Login page: 2 turns not in develop yet, 1 by Ann, 1 by Tobias');
    const o2 = makeOverview();
    assert.equal(laneSpoken(o2.lanes[0], o2, now), 'main: latest change 2 hours ago');
  });
});

describe('laneColumns and laneLayout (L9, L10)', () => {
  const commits = {
    [K1]: { gitAt: '2026-12-15T08:00:00.000Z' }, [K2]: { gitAt: '2026-12-15T09:00:00.000Z' },
    [K3]: { gitAt: '2026-12-15T09:00:00.000Z' }, [K4]: { gitAt: '2026-12-15T10:00:00.000Z' },
  };
  test('one shared row of columns: by time, ties by sha, a sha once', () => {
    const lanes = [{ key: 'main', dots: [K1, K3] }, { key: 's:x', dots: [K2, K3, K4] }];
    assert.deepEqual([...laneColumns(lanes, commits)], [[K1, 0], [K2, 1], [K3, 2], [K4, 3]]);
  });
  test('a lane starts at its fork when the fork is a dot of its base, else one column early', () => {
    const lanes = [
      { key: 'main', base: null, fork: null, dots: [K1, K2], earlier: 3 },
      { key: 's:a', base: 'main', fork: K1, dots: [K3], earlier: 0 },
      { key: 's:b', base: 'main', fork: 'f'.repeat(40), dots: [K4], earlier: 12 },
      { key: 's:c', base: 'main', fork: null, dots: [], earlier: 0 },
    ];
    const g = laneLayout(lanes, commits);
    const x = (c) => LANE_PAD + (c + 1) * DOT_GAP;
    assert.deepEqual(g.lanes[0], {
      key: 'main', y: LANE_H / 2, dots: [{ sha: K1, x: x(0) }, { sha: K2, x: x(1) }], lineFrom: x(0), lineTo: x(1),
      connector: null, earlierX: x(0) - 16, sentenceX: x(1) + 18,
    });
    assert.deepEqual(g.lanes[1].connector, { x1: x(0), y1: LANE_H / 2, x2: x(2), y2: LANE_H * 1.5 });
    assert.equal(g.lanes[1].lineFrom, x(2));
    // s:b's first dot is two columns right of main's last: its connector leaves from main's last dot.
    assert.equal(g.lanes[2].lineFrom, x(1));
    assert.deepEqual(g.lanes[2].connector, { x1: x(1), y1: LANE_H / 2, x2: x(1), y2: LANE_H * 2.5 });
    assert.equal(g.lanes[2].earlierX, x(1) - 16);
    assert.deepEqual([g.lanes[3].lineFrom, g.lanes[3].connector, g.lanes[3].sentenceX], [null, null, LANE_PAD]);
    assert.equal(g.height, 4 * LANE_H);
    assert.ok(g.width > x(3));
  });
  // A connector always starts on its base lane's drawn line, never in empty space beside it.
  describe('a connector starts on its base lane\'s line', () => {
    const P = Array.from({ length: 6 }, (_, n) => String(n + 1).repeat(40));   // P[c] is drawn in column c
    const timed = Object.fromEntries(P.map((s, n) => [s, { gitAt: new Date(Date.parse('2026-12-15T08:00:00.000Z') + n * 60000).toISOString() }]));
    const x = (c) => LANE_PAD + (c + 1) * DOT_GAP;
    const unseen = 'f'.repeat(40);   // a fork that is no dot of the picture
    const newer = [
      { key: 'main', base: null, fork: null, dots: [P[0], P[1]], earlier: 0 },
      { key: 's:a', base: 'main', fork: P[0], dots: [P[2]], earlier: 0 },
      { key: 's:b', base: 'main', fork: unseen, dots: [P[3]], earlier: 5 },
    ];
    const older = [
      { key: 'main', base: null, fork: null, dots: [P[3], P[4], P[5]], earlier: 12 },
      { key: 's:a', base: 'main', fork: unseen, dots: [P[0]], earlier: 0 },
      { key: 's:b', base: 'main', fork: unseen, dots: [P[1], P[2]], earlier: 0 },
    ];
    const onConnected = [
      { key: 'main', base: null, fork: null, dots: [P[0], P[1]], earlier: 0 },
      { key: 's:a', base: 'main', fork: P[0], dots: [P[3], P[4]], earlier: 0 },
      { key: 's:c', base: 's:a', fork: unseen, dots: [P[2]], earlier: 4 },
      { key: 's:d', base: 's:a', fork: unseen, dots: [P[5]], earlier: 0 },
    ];
    const onEmpty = [
      { key: 'main', base: null, fork: null, dots: [P[0]], earlier: 0 },
      { key: 's:e', base: 'main', fork: null, dots: [], earlier: 0 },
      { key: 's:f', base: 's:e', fork: unseen, dots: [P[1]], earlier: 0 },
    ];
    test('a lane newer than everything on its base leaves from the base\'s last dot (R1)', () => {
      const b = laneLayout(newer, timed).lanes[2];
      assert.deepEqual(b.connector, { x1: x(1), y1: LANE_H / 2, x2: x(1), y2: LANE_H * 2.5 });
      assert.equal(b.lineFrom, b.connector.x1);
      assert.equal(b.earlierX, b.connector.x1 - 16);
    });
    test('a lane older than its base\'s first shown dot draws the base\'s line longer to the left (R2)', () => {
      const g = laneLayout(older, timed);
      assert.equal(g.lanes[1].connector.x1, x(0) - DOT_GAP);
      assert.equal(g.lanes[2].connector.x1, x(0));
      assert.deepEqual([g.lanes[1].lineFrom, g.lanes[2].lineFrom], [x(0) - DOT_GAP, x(0)]);
      const main = g.lanes[0];
      assert.equal(main.lineFrom, x(0) - DOT_GAP);
      assert.equal(main.earlierX, x(0) - DOT_GAP - 16);
      assert.deepEqual([main.lineTo, main.sentenceX, main.connector], [x(5), x(5) + 18, null]);
    });
    test('a base with its own connector is not drawn longer: a lane left of its first dot gets a stub (R3)', () => {
      const g = laneLayout(onConnected, timed);
      const [a, c, d] = [g.lanes[1], g.lanes[2], g.lanes[3]];
      assert.deepEqual(a.connector, { x1: x(0), y1: LANE_H / 2, x2: x(3), y2: LANE_H * 1.5 });
      assert.equal(a.lineFrom, x(3));
      assert.equal(c.connector, null);
      assert.equal(c.lineFrom, x(2) - DOT_GAP);
      assert.equal(c.earlierX, x(2) - DOT_GAP - 16);
      // Right of the base's first dot is on its line: that lane keeps its connector.
      assert.deepEqual(d.connector, { x1: x(4), y1: LANE_H * 1.5, x2: x(4), y2: LANE_H * 3.5 });
    });
    test('a base with no dots drawn gives no connector, only a stub (R4)', () => {
      const f = laneLayout(onEmpty, timed).lanes[2];
      assert.equal(f.connector, null);
      assert.equal(f.lineFrom, x(1) - DOT_GAP);
      assert.equal(f.lineTo, x(1));
    });
    test('every connector starts on its base\'s line and before its own first dot', () => {
      let seen = 0;
      for (const [name, lanes, c] of [['newer', newer, timed], ['older', older, timed], ['on a connected base', onConnected, timed],
        ['on an empty base', onEmpty, timed], ['mixed', [...older, ...newer.slice(1).map((l) => ({ ...l, key: `${l.key}2` }))], timed],
        ['clock order', [
          { key: 'main', base: null, fork: null, dots: [K1, K2], earlier: 3 },
          { key: 's:a', base: 'main', fork: K1, dots: [K3], earlier: 0 },
          { key: 's:b', base: 'main', fork: unseen, dots: [K4], earlier: 12 },
        ], commits]]) {
        const g = laneLayout(lanes, c);
        for (const l of g.lanes) {
          if (!l.connector) continue;
          seen++;
          const base = g.lanes.find((o) => o.y === l.connector.y1);
          assert.ok(base.lineFrom <= l.connector.x1 && l.connector.x1 <= base.lineTo, `${name}: ${l.key} ${JSON.stringify(l.connector)}`);
          assert.ok(l.connector.x1 < l.dots[0].x, `${name}: ${l.key}`);
        }
      }
      // 2 + 2 + 2 (s:c has none) + 0 (the empty base gives none) + 4 + 2.
      assert.equal(seen, 12, 'the connectors checked');
    });
    test('the "N earlier" words have the row\'s ground, so another lane\'s connector passes behind them (R7)', () => {
      const rule = /\n\.pv-earlier \{([^}]*)\}/.exec(read('style.css'))[1];
      assert.ok(rule.includes('background: var(--pv-ground, var(--bg));'), rule);
      assert.ok(rule.includes('transform: translate(-100%, -50%);'), rule);
    });
  });
  // A commit made on a computer whose clock runs behind can be stamped earlier than its parent.
  test('a lane\'s own order wins over the clock: a session\'s first dot is right of its fork', () => {
    const F = 'e'.repeat(40);
    const S = 'f'.repeat(40);
    const skewed = {
      [K1]: { gitAt: '2026-12-15T09:00:00.000Z' }, [F]: { gitAt: '2026-12-15T10:00:00.000Z' },
      [S]: { gitAt: '2026-12-15T09:57:00.000Z' },
    };
    const lanes = [
      { key: 'main', base: null, fork: null, dots: [K1, F], earlier: 0 },
      { key: 's:a', base: 'main', fork: F, dots: [S], earlier: 0 },
    ];
    const cols = laneColumns(lanes, skewed);
    assert.ok(cols.get(S) > cols.get(F), [...cols].join(' '));
    const c = laneLayout(lanes, skewed).lanes[1].connector;
    assert.ok(c.x1 < c.x2, JSON.stringify(c));
  });
  test('a lane\'s own order wins over the clock: dots along one lane go left to right', () => {
    const A = 'e'.repeat(40);
    const B = 'f'.repeat(40);
    const C = '0'.repeat(40);
    const skewed = {
      [A]: { gitAt: '2026-12-15T09:00:00.000Z' }, [B]: { gitAt: '2026-12-15T10:00:00.000Z' },
      [C]: { gitAt: '2026-12-15T09:57:00.000Z' },
    };
    const lanes = [{ key: 'main', base: null, fork: null, dots: [A, B, C], earlier: 0 }];
    const cols = laneColumns(lanes, skewed);
    assert.ok(cols.get(A) < cols.get(B) && cols.get(B) < cols.get(C), [...cols].join(' '));
    const g = laneLayout(lanes, skewed);
    const xOf = (s) => g.lanes[0].dots.find((d) => d.sha === s).x;
    assert.equal(g.lanes[0].lineTo, xOf(C));
    for (const d of g.lanes[0].dots) assert.ok(g.lanes[0].sentenceX > d.x);
    assert.deepEqual(laneMove(g, 'main', B, 'ArrowRight'), { lane: 'main', sha: C });
    assert.ok(xOf(C) > xOf(B));
  });
  test('keyboard moves along a lane and to the nearest dot of the lane above or below (N5)', () => {
    const g = laneLayout([
      { key: 'main', base: null, dots: [K1, K2] }, { key: 's:x', base: 'main', dots: [] }, { key: 's:y', base: 'main', dots: [K3, K4] },
    ], commits);
    assert.deepEqual(laneMove(g, 'main', K1, 'ArrowRight'), { lane: 'main', sha: K2 });
    assert.deepEqual(laneMove(g, 'main', K2, 'ArrowRight'), { lane: 'main', sha: K2 });
    assert.deepEqual(laneMove(g, 'main', K2, 'ArrowLeft'), { lane: 'main', sha: K1 });
    assert.deepEqual(laneMove(g, 's:y', K4, 'Home'), { lane: 's:y', sha: K3 });
    assert.deepEqual(laneMove(g, 's:y', K3, 'End'), { lane: 's:y', sha: K4 });
    assert.deepEqual(laneMove(g, 'main', K2, 'ArrowDown'), { lane: 's:y', sha: K3 });
    assert.deepEqual(laneMove(g, 's:y', K4, 'ArrowUp'), { lane: 'main', sha: K2 });
    assert.deepEqual(laneMove(g, 'main', K1, 'ArrowUp'), { lane: 'main', sha: K1 });
    assert.equal(laneMove(g, 'main', K1, 'a'), null);
  });
});

describe('dots, the status line and the card', () => {
  const now = Date.parse('2026-12-15T10:00:00.000Z');
  test('colours and labels of dots (N4, L5)', () => {
    const o = makeOverview();
    assert.equal(commitColour({ person: 'tobias' }, o), 1);
    assert.equal(commitColour({ person: 'cut-from-people' }, o), null);
    assert.equal(commitColour({ person: null }, o), null);
    assert.deepEqual([0, 1, 2, null].map(colourClassOf), ['c0', 'c1', 'c2', 'cx']);
    const at = '2026-12-15T09:58:00.000Z';
    assert.equal(dotLabel({ kind: 'turn', name: 'Karl', at, text: 'Added the form' }, now), 'Turn by Karl, 2 minutes ago: Added the form');
    assert.equal(dotLabel({ kind: 'outside', name: 'Stranger', at, text: '<b>fix</b>' }, now),
      'Change by Stranger, made outside Conflab, 2 minutes ago: <b>fix</b>');
  });
  test('which message the screen shows (E1–E5, E8)', () => {
    assert.deepEqual(projectStatus(null, now), { body: 'message', message: 'Reading the project\'s history…', note: null, noteKind: null, error: null });
    assert.equal(projectStatus({ state: 'reading' }, now).message, 'Reading the project\'s history…');
    assert.equal(projectStatus({ state: 'none', offline: true }, now).message,
      'Conflab cannot reach the shared repository, so it cannot show the project yet. It tries again every minute while this screen is open.');
    assert.equal(projectStatus({ state: 'none', error: 'boom' }, now).message, 'Conflab could not read the project\'s history. Reason: boom');
    const ready = makeOverview({ checkedAt: '2026-12-15T09:55:00.000Z' });
    assert.deepEqual(projectStatus(ready, now), { body: 'picture', message: null, note: null, noteKind: null, error: null });
    assert.deepEqual(projectStatus({ ...ready, offline: true }, now),
      { body: 'picture', message: null, note: 'Last checked 5 minutes ago', noteKind: 'offline', error: null });
    assert.deepEqual(projectStatus({ ...ready, error: 'boom' }, now),
      { body: 'picture', message: null, note: 'Last checked 5 minutes ago', noteKind: 'warn', error: 'Conflab could not update this picture. Reason: boom' });
    assert.equal(projectStatus({ ...ready, noMain: true, lanes: [] }, now).message, 'Conflab could not tell which branch is the main one.');
    const empty = makeOverview();
    empty.lanes[0].dots = [];
    assert.equal(projectStatus(empty, now).message, 'This project has no changes yet.');
  });
  test('the engine\'s error detail is composed into one sentence, said once (the error seam)', () => {
    // overview.error is the detail only (engine side): git's last stderr line, a ConflabError's own
    // message, or the fallback; the page says "could not read / update" around it, once.
    const details = [
      'fatal: bad object 0123456789abcdef0123456789abcdef01234567',
      'timed out after 30000 ms',
      'The branch main could not be read on this computer.',
      'something unexpected went wrong.',
    ];
    const ready = makeOverview({ checkedAt: '2026-12-15T09:55:00.000Z' });
    const times = (text, part) => text.split(part).length - 1;
    for (const detail of details) {
      const notReady = projectStatus({ state: 'none', error: detail }, now).message;
      assert.equal(notReady, `Conflab could not read the project's history. Reason: ${detail}`);
      assert.equal(times(notReady, 'could not read the project\'s history'), 1, notReady);
      const picture = projectStatus({ ...ready, error: detail }, now);
      assert.equal(picture.body, 'picture');
      assert.equal(picture.error, `Conflab could not update this picture. Reason: ${detail}`);
      assert.equal(times(picture.error, 'Conflab could not'), 1, picture.error);
      assert.ok(!picture.error.includes('could not read the project\'s history'), picture.error);
    }
  });
  test('a history that could not be read: one sentence in place of the list, the lanes still drawn (seam 1)', () => {
    const detail = 'fatal: unable to read tree 0123456789abcdef0123456789abcdef01234567';
    const failed = makeOverview({ historyError: detail });
    assert.equal(historyErrorText(failed),
      `Conflab could not read the list of changes, so only the branches are shown. Reason: ${detail}`);
    assert.equal(projectStatus(failed, now).body, 'picture', 'the lanes are drawn as usual');
    assert.equal(projectStatus(failed, now).error, null, 'not the error line: only the list is missing');
    assert.equal(historyErrorText(makeOverview({ historyError: null })), null);
    // An older engine sends no historyError at all: the list is drawn as today.
    const older = makeOverview();
    delete older.historyError;
    assert.equal(historyErrorText(older), null);
    assert.equal(historyErrorText(null), null);
    // Text from git is text only: it goes in as it is, never read as markup.
    assert.equal(historyErrorText(makeOverview({ historyError: '<b>x</b>' })),
      'Conflab could not read the list of changes, so only the branches are shown. Reason: <b>x</b>');
  });
  test('who the card names, and in which colour: what a repaint compares (C1, P6)', () => {
    const o = makeOverview();
    const turn = { kind: 'turn', person: 'tobias', name: 'Tobias Berg' };
    assert.deepEqual(cardWho(turn, o), { name: 'Tobias Berg', initials: 'TB', colour: 'c1' });
    assert.deepEqual(cardWho({ ...turn, person: 'karl', name: 'Karl' }, o), { name: 'You', initials: 'K', colour: 'c0' });
    assert.deepEqual(cardWho({ kind: 'outside', person: 'karl', name: 'Karl' }, o), { name: 'Karl', initials: 'K', colour: 'c0' },
      'a change made outside Conflab is never "You"');
    assert.deepEqual(cardWho({ kind: 'outside', person: null, name: 'Stranger' }, o), { name: 'Stranger', initials: 'S', colour: 'cx' });
    // The people list changed (a repaint): a new colour or name reads differently.
    const repainted = makeOverview({ people: [{ id: 'tobias', name: 'Tobias', colour: 4, isMe: false }] });
    assert.notDeepEqual(cardWho(turn, repainted), cardWho(turn, o));
    assert.equal(cardWho(turn, repainted).colour, 'c4');
    assert.equal(cardWho({ ...turn, person: 'gone' }, o).colour, 'cx', 'a person cut from the people is grey');
  });
  test('folded branches, hidden and unreadable ones (L12, E6), more files (C2)', () => {
    const lanes = [{ folded: false }, { folded: true }, { folded: true }];
    assert.equal(moreBranchesText(lanes, 0, false), 'Show 2 more branches');
    assert.equal(moreBranchesText(lanes.slice(0, 2), 0, false), 'Show 1 more branch');
    assert.equal(moreBranchesText(lanes, 3, false), 'Show 5 more branches');
    assert.equal(moreBranchesText(lanes, 3, true), 'Show fewer branches');
    assert.equal(moreBranchesText(lanes.slice(0, 1), 4, false), null);
    assert.equal(hiddenBranchesText(1), '1 more branch is not shown here.');
    assert.equal(hiddenBranchesText(7), '7 more branches are not shown here.');
    // A cut or timed-out session log is counted too, and its lane is drawn: "in full", not "not shown".
    assert.equal(unreadableText(1), '1 branch could not be read in full.');
    assert.equal(unreadableText(2), '2 branches could not be read in full.');
    assert.equal(unreadableText(1200), '1,200 branches could not be read in full.');
    assert.equal(moreFilesText({ files: ['a'], fileCount: 1 }), null);
    assert.equal(moreFilesText({ files: ['a'], fileCount: 2 }), 'and 1 more file');
    assert.equal(moreFilesText({ files: Array(10).fill('a'), fileCount: 25 }), 'and 15 more files');
  });
  test('a file list cut by the size cap: "and more files", with no number (C2)', () => {
    assert.equal(moreFilesText({ files: Array(10).fill('a'), fileCount: 25, filesCut: true }), 'and more files');
    assert.equal(moreFilesText({ files: ['a', 'b'], fileCount: 2, filesCut: true }), 'and more files');
    assert.equal(moreFilesText({ files: [], fileCount: 0, filesCut: true }), 'and more files');
  });
  test('the card sits to the right, else to the left, else (history) below (C1)', () => {
    const view = { width: 1000, height: 800 };
    const card = { width: 320, height: 200 };
    assert.deepEqual(cardPlacement({ left: 100, right: 114, top: 300, bottom: 314 }, card, view), { left: 122, top: 292 });
    assert.deepEqual(cardPlacement({ left: 900, right: 914, top: 300, bottom: 314 }, card, view), { left: 572, top: 292 });
    assert.deepEqual(cardPlacement({ left: 300, right: 314, top: 790, bottom: 804 }, card, view), { left: 322, top: 592 });
    const narrow = { width: 500, height: 800 };
    assert.deepEqual(cardPlacement({ left: 200, right: 214, top: 100, bottom: 114 }, card, narrow, { history: true }), { left: 172, top: 122 });
  });
  test('a card that fits on neither side never covers the dot, and stays in the window (C1)', () => {
    const card = { width: 320, height: 200 };
    const narrow = { width: 500, height: 800 };
    // In the lanes too: below the dot, not over it.
    assert.deepEqual(cardPlacement({ left: 200, right: 214, top: 100, bottom: 114 }, card, narrow), { left: 172, top: 122 });
    // Near the bottom: it does not fit below, so it sits above the dot.
    assert.deepEqual(cardPlacement({ left: 200, right: 214, top: 700, bottom: 714 }, card, narrow, { history: true }), { left: 172, top: 492 });
    assert.deepEqual(cardPlacement({ left: 200, right: 214, top: 700, bottom: 714 }, card, narrow), { left: 172, top: 492 });
    // Near the right edge: kept inside the window, 8 px from its edge.
    assert.deepEqual(cardPlacement({ left: 300, right: 314, top: 100, bottom: 114 }, card, narrow, { history: true }), { left: 172, top: 122 });
    // Near the left edge: kept 8 px from it.
    assert.deepEqual(cardPlacement({ left: 10, right: 24, top: 100, bottom: 114 }, { width: 480, height: 200 }, narrow), { left: 8, top: 122 });
    // Room neither below nor above: below, still not over the dot, and no taller than the room
    // below, so its buttons stay in the window (it scrolls inside).
    assert.deepEqual(cardPlacement({ left: 200, right: 214, top: 100, bottom: 114 }, card, { width: 500, height: 300 }), { left: 172, top: 122, maxHeight: 170 });
  });
  test('room neither below nor above: the side with more room (C1)', () => {
    const card = { width: 320, height: 200 };
    const short = { width: 500, height: 250 };
    // 20 px of room below the dot, 184 above it: above, from the window's top edge, no taller than
    // that room (its top is never cut).
    assert.deepEqual(cardPlacement({ left: 200, right: 214, top: 200, bottom: 214 }, card, short), { left: 172, top: 8, maxHeight: 184 });
    // 190 px of room below, 14 above: below, no taller than 190 px (its buttons stay in the window).
    assert.deepEqual(cardPlacement({ left: 200, right: 214, top: 30, bottom: 44 }, card, short), { left: 172, top: 52, maxHeight: 190 });
  });
  test('a card taller than the window beside its dot: from the top edge, no taller than the window (C1)', () => {
    const tall = { width: 320, height: 500 };
    const view = { width: 1000, height: 300 };
    assert.deepEqual(cardPlacement({ left: 100, right: 114, top: 150, bottom: 164 }, tall, view), { left: 122, top: 8, maxHeight: 284 });
    assert.deepEqual(cardPlacement({ left: 900, right: 914, top: 150, bottom: 164 }, tall, view), { left: 572, top: 8, maxHeight: 284 });
    // A card that fits gets no cap.
    assert.equal(cardPlacement({ left: 100, right: 114, top: 150, bottom: 164 }, { width: 320, height: 200 }, view).maxHeight, undefined);
  });
});

describe('the Project entry and screen in the page (N1, N3, T7)', () => {
  test('index.html has the Project entry before the Sessions heading, and the screen hidden in main', () => {
    const html = read('index.html');
    const nav = html.indexOf('<nav class="project-nav" aria-label="Project">');
    const head = html.indexOf('<h2 class="side-head">Sessions</h2>');
    assert.ok(nav > 0 && head > 0 && nav < head, 'the Project entry comes before the Sessions heading');
    assert.match(html, /<button type="button" class="session-btn project-btn" id="project-btn" aria-current="false">/);
    assert.match(html, /<symbol id="i-branches" viewBox="0 0 16 16">/);
    const section = html.indexOf('<section class="project-view" id="project" aria-labelledby="pv-title" hidden>');
    assert.ok(section > html.indexOf('<main class="main" id="main">') && section < html.indexOf('</main>'));
    // P4: the heading takes the focus when what held it went away (tabindex -1: no tab stop).
    assert.match(html, /<h1 class="title" id="pv-title" tabindex="-1">Project<\/h1>/);
    assert.match(html, /<h2 class="pv-head" id="pv-where-head">Where things stand<\/h2>/);
  });

  test('"Try again" keeps the distance of Send from the edge of the prompt box, also over the foot row', () => {
    const css = read('style.css');
    assert.match(css, /\n\.bar:has\(\.bar-foot\) \.send \{ position: absolute; right: 8px;/);
    assert.match(css, /\n  \.bar-write \.bar-foot \{ min-height: 53px;/, '40 px, 6 px either side, and the line');
    assert.match(css, /\n\.bar:has\(\.bar-foot\) \.retry \{ margin-right: 8px; \}/);
  });

  test('the screen hides the rest of main; its class names never reuse the chat columns names', () => {
    const css = read('style.css');
    assert.ok(css.includes('.main.is-project > :not(.project-view) { display: none; }'));
    const js = read('app.js');
    const start = js.indexOf('// ---- the Project screen');
    assert.ok(start > 0, 'app.js has the Project screen section');
    const part = js.slice(start, js.indexOf('// ---- the whole page'));
    assert.doesNotMatch(part, /class: '(lane|lanes)[ ']/);
    assert.ok(!part.includes('els.lanes'));
  });

  test('before the first overview arrives, a stamp that says ready reads as reading, never as no changes', () => {
    const now = Date.parse('2026-12-15T10:00:00.000Z');
    const stamp = { rev: 3, state: 'ready', checkedAt: '2026-12-15T09:59:00.000Z', offline: false };
    assert.equal(projectStatus(overviewShown(null, stamp), now).message, 'Reading the project\'s history…');
    assert.equal(overviewShown(null, stamp).rev, 3);
    assert.equal(stamp.state, 'ready', 'the stamp itself is not changed');
    assert.equal(projectStatus(overviewShown(null, { rev: 1, state: 'none', checkedAt: null, offline: true }), now).message,
      'Conflab cannot reach the shared repository, so it cannot show the project yet. It tries again every minute while this screen is open.');
    assert.equal(overviewShown(null, undefined), null);
    const o = makeOverview();
    assert.equal(overviewShown(o, stamp), o, 'an overview that arrived is drawn as it is');
  });

  test('a check that moved only the time: the stamp\'s checkedAt, with the overview fetched (seam 2)', () => {
    const now = Date.parse('2026-12-15T10:00:00.000Z');
    const o = deepFreeze(makeOverview({ rev: 3, checkedAt: '2026-12-15T09:50:00.000Z', error: 'boom' }));
    const stamp = { rev: 3, state: 'ready', checkedAt: '2026-12-15T09:59:00.000Z', offline: false };
    const shown = overviewShown(o, stamp);
    assert.equal(shown.checkedAt, '2026-12-15T09:59:00.000Z');
    assert.equal(shown.lanes, o.lanes);
    assert.equal(shown.commits, o.commits);
    assert.equal(shown.rev, 3);
    assert.equal(o.checkedAt, '2026-12-15T09:50:00.000Z', 'the fetched overview is not changed');
    assert.equal(projectStatus(shown, now).note, 'Last checked 1 minute ago');
    // Pure: the same inputs give the same picture, nothing carried between calls.
    assert.deepEqual(overviewShown(o, { ...stamp }), shown);
    assert.equal(overviewShown(o, { ...stamp, checkedAt: o.checkedAt }), o, 'the same time: the overview itself');
    // The fetch can answer with a later check than the stamp has heard of yet: the later one.
    assert.equal(overviewShown(o, { ...stamp, checkedAt: '2026-12-15T09:40:00.000Z' }), o);
    assert.equal(overviewShown(o, { ...stamp, checkedAt: null }), o);
    // Another rev: the stamp is about another overview (one not fetched yet, or older than the
    // one a fetch answered with), so its time is not this one's.
    assert.equal(overviewShown(o, { ...stamp, rev: 4 }), o);
    assert.equal(overviewShown(o, { ...stamp, rev: 2 }), o);
    assert.equal(overviewShown(o, undefined), o);
  });

  test('the overview is fetched when the stamp moved past it; a failed fetch is tried again at the next check', () => {
    const at = (rev, checkedAt) => ({ rev, state: 'ready', checkedAt, offline: false });
    const A = '2026-12-15T09:59:00.000Z';
    const B = '2026-12-15T10:00:00.000Z';
    // `tick` counts the screen's once-a-minute ticks; a failure remembers the tick its fetch began in.
    const failedAt = (stamp, tick) => ({ key: overviewFetchKey(stamp), tick });
    // Nothing fetched yet.
    assert.equal(overviewFetch(at(3, A), null, false, null, 0), true);
    assert.equal(overviewFetch(at(3, A), null, false, failedAt(at(3, A), 0), 0), false, 'not again for the same check');
    assert.equal(overviewFetch(at(3, B), null, false, failedAt(at(3, A), 0), 0), true, 'a new check, though rev stayed: tried again');
    // An overview at the stamp's rev: never, whatever the time (seam 2 brings the time).
    assert.equal(overviewFetch(at(3, A), 3, false, null, 0), false);
    assert.equal(overviewFetch(at(3, B), 3, false, null, 0), false);
    assert.equal(overviewFetch(at(3, B), 4, false, null, 0), false, 'a fetch answered with a newer one');
    // The stamp moved past it.
    assert.equal(overviewFetch(at(4, A), 3, false, null, 0), true);
    assert.equal(overviewFetch(at(4, A), 3, false, failedAt(at(4, A), 0), 0), false);
    assert.equal(overviewFetch(at(4, B), 3, false, failedAt(at(4, A), 0), 0), true);
    // One at a time; no stamp, nothing to fetch.
    assert.equal(overviewFetch(at(4, A), 3, true, null, 0), false);
    assert.equal(overviewFetch(undefined, null, false, null, 0), false);
    assert.equal(overviewFetch({ rev: null }, null, false, null, 0), false);
  });

  test('a failed fetch is tried again at the next tick though the stamp stayed, and not more often', () => {
    // The project went offline: the stamp rose to rev 4, its fetch failed, and the checks keep
    // failing the same way, so neither rev nor checkedAt moves again.
    const stamp = { rev: 4, state: 'ready', checkedAt: '2026-12-15T09:59:00.000Z', offline: true };
    const failed = { key: overviewFetchKey(stamp), tick: 7 };
    assert.equal(overviewFetch(stamp, 3, false, failed, 7), false, 'the same tick (a render or view event 10 s later): not again');
    assert.equal(overviewFetch(stamp, 3, false, failed, 8), true, 'the next tick: tried again');
    assert.equal(overviewFetch(stamp, null, false, failed, 8), true, 'nothing fetched yet: tried again too');
    const moved = { ...stamp, rev: 5 };
    assert.equal(overviewFetch(moved, 3, false, failed, 7), true, 'a changed stamp right after a failure: at once');
    // An overview at the stamp's rev: never, whatever the ticks.
    for (const tick of [7, 8, 100]) {
      assert.equal(overviewFetch(stamp, 4, false, failed, tick), false);
      assert.equal(overviewFetch(stamp, 5, false, null, tick), false);
    }
    // One at a time; no stamp, nothing to fetch.
    assert.equal(overviewFetch(stamp, 3, true, failed, 8), false);
    assert.equal(overviewFetch(undefined, null, false, failed, 8), false);
    assert.equal(overviewFetch({ rev: null }, null, false, failed, 8), false);
  });

  test('the history section follows the lanes, as a list (N3, N6)', () => {
    const html = read('index.html');
    const where = html.indexOf('id="pv-where"');
    const story = html.indexOf('<section class="pv-story" id="pv-story" aria-labelledby="pv-story-head" hidden>');
    assert.ok(where > 0 && story > where);
    assert.match(html, /<h2 class="pv-head" id="pv-story-head">The story so far<\/h2>/);
    assert.match(html, /<ol class="pv-rows" id="pv-rows"><\/ol>/);
    assert.ok(!read('app.js').includes("disabled: true, 'data-lane'"), 'the lane names are turned on (L13)');
  });

  test('the story has a place for the sentence that the history could not be read (seam 1)', () => {
    const html = read('index.html');
    const head = html.indexOf('<h2 class="pv-head" id="pv-story-head">The story so far</h2>');
    const said = html.indexOf('<p class="pv-message pv-story-error" id="pv-story-error" role="status" hidden></p>');
    assert.ok(head > 0 && said > head && said < html.indexOf('id="pv-people"'), 'after the heading, before the chips');
    // In its place the chips, the filter line and the list are not shown; the heading stays.
    assert.ok(read('style.css').includes('.pv-story.is-unread > :not(.pv-head, .pv-story-error) { display: none; }'));
  });

  test('a row\'s graph node takes the pointer, as a pointer convenience only (P5)', () => {
    const css = read('style.css');
    assert.ok(css.includes('.pv-node { fill: var(--p-fill); pointer-events: auto; cursor: pointer; }'));
    // The graph stays aria-hidden: the node (the author's face) adds no tab stop and no name.
    const app = read('app.js');
    assert.ok(app.includes("svg.setAttribute('class', 'pv-graph');\n    svg.setAttribute('aria-hidden', 'true');"));
    assert.ok(app.includes("face.textContent = initials(c.name);"), 'the face is text, set as textContent');
  });

  test('a row\'s graph node shows its row\'s hover background, as the row\'s button does', () => {
    const css = read('style.css');
    assert.ok(css.includes('.pv-row-btn:hover { background: var(--hover); }'));
    // A rule of its own: a browser without :has() drops a whole rule that uses it.
    assert.ok(css.includes('\n.pv-row:has(> .pv-graph .pv-node:hover) > .pv-row-btn { background: var(--hover); }'));
    // The markup the selector names: the row's <li> holds the graph and the button side by side.
    const app = read('app.js');
    assert.ok(app.includes("const row = h('li', { class: 'pv-row' }, svg,\n      h('button', {\n        type: 'button', class: 'pv-row-btn',"));
    assert.ok(app.includes("node.setAttribute('class', `pv-node "));
  });

  test('the history\'s look: a row is one line, with no column headings and no files column', () => {
    const html = read('index.html');
    const app = read('app.js');
    const css = read('style.css');
    assert.ok(!html.includes('pv-cols') && !app.includes('pvCols') && !css.includes('.pv-cols'), 'no heading row');
    // The number of files stays in the row's spoken name (rowLabel) and in the card.
    assert.ok(!app.includes('pv-row-files') && !css.includes('.pv-row-files'));
    assert.ok(app.includes("'aria-label': rowLabel(c, now)"));
    // The row's height is ROW_H, the one the graph is drawn for.
    assert.match(css, new RegExp(`\\.pv-row-btn \\{[^}]*min-height: ${ROW_H}px;`));
    // Every line of the graph and of the lanes: 3 px, round, in its branch's colour.
    assert.ok(css.includes('.pv-line { stroke: var(--g-fill); stroke-width: 3px; stroke-linecap: round;'));
    for (let n = 0; n < 8; n++) assert.ok(css.includes(`.g${n} { --g-fill: var(--g${n}-fill); }`), `.g${n}`);
    // A face: the person's colour, ringed in its line's, wherever the change was made ("made
    // outside Conflab" stays in the spoken label and the card). An author who is no known person
    // (cx): a filled mid grey, initials in the ground's colour. Never hollow, never pale.
    assert.ok(css.includes('.pv-node circle { stroke: var(--g-fill); stroke-width: 2.5px; }'));
    assert.ok(css.includes('.pv-node.cx { fill: var(--muted); }'));
    assert.ok(css.includes('.pv-node.cx text { fill: var(--bg); }'));
    assert.ok(css.includes('.pv-dot.cx { background: var(--muted); color: var(--bg); }'));
    for (const gone of ['is-hollow', 'is-outside']) assert.ok(!css.includes(gone) && !app.includes(gone), gone);
    // The initials of every face are the 20 px avatar's, from one rule.
    assert.ok(css.includes('.av-20, .pv-dot, .pv-node text { font-size: var(--t-11); font-weight: 600; letter-spacing: -.02em; }'));
    // A tip row's band runs from the row's left edge to its node, behind the row's text.
    assert.match(css, /\.pv-row\.has-band::before \{[^}]*z-index: -1;[^}]*width: calc\(var\(--pv-refs-w\) \+ var\(--pv-nx\)\);/);
    assert.match(css, /\.pv-row \{[^}]*isolation: isolate;/);
    // The time is capped on one line and ends in "…"; its title carries the full date and time.
    assert.ok(css.includes('.pv-row-when { grid-area: 1 / 5; box-sizing: content-box; width: max-content; max-width: 116px; padding-left: 5px; overflow: hidden; text-overflow: ellipsis; }'));
    assert.ok(app.includes("h('time', { class: 'pv-row-when', datetime: c.at, title: new Date(c.at).toLocaleString() }"));
    // The row's focus ring is drawn above the graph (whose lines would cut an outline on the
    // button), and lets the pointer through to the node.
    assert.ok(css.includes('.pv-row-btn:focus-visible { outline: none; }'));
    assert.match(css, /\n\.pv-row-btn:focus-visible::after \{[^}]*position: absolute; z-index: 1; inset: 0;[^}]*outline: 2px solid var\(--focus\); outline-offset: -2px; pointer-events: none;/);
    assert.match(css, /\n\.pv-graph \{ position: absolute;[^}]*pointer-events: none; \}/);
    assert.ok(!/\n\.pv-graph \{[^}]*z-index/.test(css), 'the graph stays at z-index auto, under the ring');
    // A pressed lane name fills its label with the branch colour.
    assert.ok(css.includes('.pv-name[aria-pressed="true"] .pv-pill { background: var(--g-fill); color: var(--on-fill); }'));
    // Stacked, the label is on the second line: no band.
    assert.match(css, /@container sheet \(max-width: \d+px\) \{\n {2}\/\* stacked \*\/[^@]*\n {2}\.pv-row\.has-band::before \{ display: none; \}/);
    assert.match(css, /\.pv-graph \{[^}]*left: var\(--pv-refs-w\);[^}]*pointer-events: none;/);
  });

  test('the open row keeps its look under the pointer: the open rules come after the hover rules', () => {
    const css = read('style.css');
    const at = (rule) => {
      const i = css.indexOf(rule);
      assert.ok(i >= 0, rule);
      return i;
    };
    const hover = at('\n.pv-row-btn:hover { background: var(--hover); }');
    const hoverNode = at('\n.pv-row:has(> .pv-graph .pv-node:hover) > .pv-row-btn { background: var(--hover); }');
    // Same specificity as :hover, so later wins; the node's :has() rule needs its own, stronger twin.
    assert.ok(at('\n.pv-row-btn.is-open { background: var(--open); }') > hover);
    assert.ok(at('\n.pv-row:has(> .pv-graph .pv-node:hover) > .pv-row-btn.is-open { background: var(--open); }') > hoverNode);
  });

  // Rule 7: the message keeps 200 px at every sheet width, or the row stacks. The worst case is
  // 8 graph columns and branch labels; the sheet loses the scroll area's side padding and a
  // classic scrollbar (17 px). Each track of the row's real grid counts at its least width: the
  // name's is 0 (it gives way first), the time's its capped width (longer dates end in "…").
  test('the message keeps 200 px down to the breakpoint where the row stacks', () => {
    const css = read('style.css');
    // The declarations of every top-level rule for `sel` (not those inside @container blocks).
    const decls = (sel) => {
      const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const out = {};
      for (const m of css.matchAll(new RegExp(`\\n${esc} \\{([^}]*)\\}`, 'g'))) {
        for (const d of m[1].split(';')) {
          const i = d.indexOf(':');
          if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim();
        }
      }
      assert.ok(Object.keys(out).length, sel);
      return out;
    };
    const px = (v) => {
      assert.match(v, /^(\d+px|0)$/, v);
      return Number.parseInt(v, 10);
    };
    const btn = decls('.pv-row-btn');
    const story = { ...decls('.pv-story'), ...decls('.pv-story.has-refs') };
    const side = px(decls('.pv-scroll').padding.split(' ')[1]);
    const btnPad = px(btn.padding.split(' ')[1]);
    // The grid's tracks, split at the spaces outside parentheses.
    const tracks = [];
    let depth = 0; let cur = '';
    for (const ch of btn['grid-template-columns']) {
      if (ch === ' ' && depth === 0) { if (cur) tracks.push(cur); cur = ''; continue; }
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      cur += ch;
    }
    tracks.push(cur);
    // Which item sits in which column (its grid-area's column).
    const column = (sel) => Number(/^1 \/ (\d+)$/.exec(decls(sel)['grid-area'])[1]);
    const when = decls('.pv-row-when');
    const least = (track, i, vars) => {
      const v = /^minmax\(([^,]+),/.exec(track)?.[1].trim() ?? track;
      if (v === 'var(--pv-gw, 0px)') return graphWidth(GRAPH_COLS_MAX);   // set by drawRows
      const name = /^var\((--[a-z-]+)\)$/.exec(v)?.[1];
      if (name) return px(vars[name]);
      if (v === 'auto') {
        // Only the time's column may size to its content, and only to a capped width.
        assert.equal(i + 1, column('.pv-row-when'), `an auto track at ${i + 1}`);
        assert.equal(when.width, 'max-content');
        // The cap is the text's own width only in a content-box; the padding then comes on top.
        assert.equal(when['box-sizing'], 'content-box');
        return px(when['max-width']) + px(when['padding-left']);
      }
      return px(v);
    };
    const textPad = px(decls('.pv-row-text').padding.split(' ')[1]);
    const msg = tracks[column('.pv-row-text') - 1];
    assert.ok(least(msg, column('.pv-row-text') - 1, story) - 2 * textPad >= 200, `the message track ${msg} leaves 200 px of text`);
    assert.ok(px(when['max-width']) >= 116, 'room for "September 30, 2026" at 12 px (116 px in Inter, measured in a browser)');
    const needs = (vars) => tracks.reduce((n, t, i) => n + least(t, i, vars), 0) + btnPad;
    const block = (re) => {
      const m = re.exec(css);
      assert.ok(m, String(re));
      return m;
    };
    const mid = block(/@container sheet \(max-width: (\d+)px\) \{\n {2}\.pv-story\.has-refs \{ --pv-refs-w: (\d+px); \}/);
    const stackAt = Number(block(/@container sheet \(max-width: (\d+)px\) \{\n {2}\/\* stacked/)[1]);
    const midAt = Number(mid[1]);
    const rowAt = (sheet) => sheet - 2 * side - 17;
    assert.ok(rowAt(midAt + 1) >= needs(story), `wide from ${midAt + 1}: ${rowAt(midAt + 1)} < ${needs(story)}`);
    const narrowed = { ...story, '--pv-refs-w': mid[2] };
    assert.ok(rowAt(stackAt + 1) >= needs(narrowed), `narrowed labels from ${stackAt + 1}: ${rowAt(stackAt + 1)} < ${needs(narrowed)}`);
    assert.ok(stackAt < midAt && px(mid[2]) < px(story['--pv-refs-w']));
  });
});

describe('lanesDrawnSig: the lanes scroll to their right end only for a new picture (L11)', () => {
  const sigOf = (o) => lanesDrawnSig(o.lanes);
  const base = () => makeOverview({ lanes: [sessionLane({ tip: K4, dots: [K3, K4], earlier: 2 })] });
  test('a new check time or rev, or text the lanes do not draw, gives the same signature', () => {
    const a = base();
    const b = { ...base(), rev: 7, checkedAt: '2026-12-15T10:01:00.000Z' };
    b.lanes[2].waiting = 5;
    b.lanes[2].label = 'Renamed';
    assert.equal(sigOf(b), sigOf(a));
  });
  test('a new dot, a moved tip, a lane added or removed, or a changed "earlier" give a different one', () => {
    const a = sigOf(base());
    const dot = base(); dot.lanes[2].dots = [K3, K4, K1];
    const tip = base(); tip.lanes[2].tip = K3;
    const added = base(); added.lanes.push(sessionLane({ key: 's:other', tip: K1, dots: [K1] }));
    const removed = base(); removed.lanes.pop();
    const earlier = base(); earlier.lanes[2].earlier = 3;
    const order = base(); order.lanes[2].dots = [K4, K3];
    for (const o of [dot, tip, added, removed, earlier, order]) assert.notEqual(sigOf(o), a);
    assert.equal(lanesDrawnSig(undefined), '[]');
  });
});

// ---- the Project screen: the history (T7) -----------------------------------------------------

describe('historyItems with filterItems, and historyRows (H5)', () => {
  const o = {
    people: [{ id: 'karl', name: 'Karl', colour: 0, isMe: true }],
    lanes: [], rowsCut: false,
    rows: ['s1', 's2', 's3', 'gone'],
    commits: {
      s1: { person: 'karl', lane: 'main' }, s2: { person: null, lane: 's:x' }, s3: { person: 'karl', lane: 's:x' },
    },
  };
  test('rows as change items; the person filter works on them unchanged', () => {
    assert.deepEqual(historyItems(o), [
      { kind: 'change', by: 'karl', sha: 's1' }, { kind: 'change', by: null, sha: 's2' }, { kind: 'change', by: 'karl', sha: 's3' },
    ]);
    assert.deepEqual(itemPeople({ kind: 'change', by: 'karl' }), ['karl']);
    assert.deepEqual(itemPeople({ kind: 'change', by: null }), []);
    assert.deepEqual(filterItems(historyItems(o), 'karl').map((i) => i.sha), ['s1', 's3']);
  });
  test('the people with a chip: in the overview\'s people and with a row, in the people\'s order', () => {
    const two = {
      ...o,
      people: [{ id: 'ann', name: 'Ann', colour: 1 }, { id: 'nobody', name: 'No rows', colour: 2 }, { id: 'karl', name: 'Karl', colour: 0 }],
      commits: { ...o.commits, s2: { person: 'cut', lane: 's:x' } },   // 'cut' has a row but is not among the people
    };
    assert.deepEqual(historyPeople(two).map((p) => p.id), ['karl']);
    assert.deepEqual(historyPeople({ ...two, commits: { ...two.commits, s1: { person: 'ann', lane: 'main' } } }).map((p) => p.id), ['ann', 'karl']);
    assert.deepEqual(historyPeople({}), []);
  });
  test('a lane\'s filter shows every change of its picture: owned by it, or one of its dots', () => {
    // s:b was started on s:a's branch: both lanes draw t1 and t2, which belong to s:a (H3).
    const shared = {
      people: [], rowsCut: false,
      lanes: [
        { key: 'main', dots: ['m1'] }, { key: 's:a', dots: ['t1', 't2', 'a3'] }, { key: 's:b', dots: ['t1', 't2'] },
        { key: 's:c', dots: [] },
      ],
      rows: ['a3', 't2', 't1', 'a0', 'm1'],
      commits: {
        a3: { person: null, lane: 's:a' }, t2: { person: null, lane: 's:a' }, t1: { person: null, lane: 's:a' },
        a0: { person: null, lane: 's:a' },   // s:a's, older than its dots ("1 earlier")
        m1: { person: null, lane: 'main' },
      },
    };
    assert.deepEqual(historyRows(shared, null, 's:b'), ['t2', 't1'], 'the second lane shows the shared changes, newest first');
    assert.deepEqual(historyRows(shared, null, 's:a'), ['a3', 't2', 't1', 'a0'], 'the first keeps them and its own');
    assert.deepEqual(historyRows(shared, null, 's:c'), [], 'no dots and no changes of its own: empty');
    assert.deepEqual(historyRows(shared, null, 'gone'), [], 'a lane not in the overview: empty');
    const g = historyGraph(historyRows(shared, null, 's:b'), { t2: { parents: ['t1'], lane: 's:a' }, t1: { parents: ['a0'], lane: 's:a' } }, shared.lanes);
    assert.deepEqual(g.rows.map((r) => r.starting.length), [1, 0], 'lines only between the rows shown');
  });
  test('the person and lane filters combine', () => {
    assert.deepEqual(historyRows(o, null, null), ['s1', 's2', 's3']);
    assert.deepEqual(historyRows(o, 'karl', null), ['s1', 's3']);
    assert.deepEqual(historyRows(o, null, 's:x'), ['s2', 's3']);
    assert.deepEqual(historyRows(o, 'karl', 's:x'), ['s3']);
  });
});

describe('the Project screen\'s look: branch colours, branch labels and curves', () => {
  const PINNED_TONES = ['g4', 'g2', 'g7', 'g4'];
  const lane = (key, kind = 'session') => ({ key, kind });
  test('laneTone: main is always g0; every other lane one of g1…g7, by its key alone', () => {
    assert.equal(laneTone(lane('main', 'main')), 'g0');
    const others = Array.from({ length: 300 }, (_, i) => lane(`s:${i.toString(36)}-${i * 7919}`));
    others.push(lane('develop', 'develop'), lane('b:feature/login', 'other'), lane('b:feature/login~2', 'other'), lane('', 'other'));
    for (const l of others) assert.match(laneTone(l), /^g[1-7]$/, l.key);
    // Spread over all seven, so two branches side by side usually differ.
    assert.equal(new Set(others.map(laneTone)).size, 7);
    // The same key, the same colour, whatever else is in the picture and whatever the lane's kind
    // (a branch made outside Conflab that becomes a session keeps its colour only if its key
    // does; the key is what is stable).
    const k = 'b:feature/login';
    assert.equal(laneTone(lane(k, 'other')), laneTone({ key: k, kind: 'other', label: 'x', tip: 'T', dots: ['T'] }));
    assert.equal(laneTone(lane(k, 'other')), laneTone(lane(k, 'session')));
    // Pinned, so a change to the hash (and so to every branch's colour) is a decision, not an accident.
    assert.deepEqual(['s:a', 's:b', 'develop', 'b:feature/login'].map((key) => laneTone(lane(key))), PINNED_TONES);
    assert.equal(laneTone(undefined), laneTone(lane('')));
  });
  test('laneTones: main is g0; the other lanes of one overview never share a colour while seven suffice', () => {
    const main = lane('main', 'main');
    // export-csv and help-page hash to the same colour: the second (by key) takes the next free one.
    const clash = [lane('b:export-csv', 'other'), lane('b:help-page', 'other')];
    assert.equal(laneTone(clash[0]), laneTone(clash[1]), 'the case from the field still clashes by hash');
    const seven = [...clash, lane('s:a'), lane('s:b'), lane('develop', 'develop'), lane('b:feature/login', 'other'), lane('b:zz', 'other')];
    for (let n = 1; n <= 7; n++) {
      const t = laneTones([main, ...seven.slice(0, n)]);
      assert.equal(t.get('main'), 'g0');
      const others = seven.slice(0, n).map((l) => t.get(l.key));
      for (const c of others) assert.match(c, /^g[1-7]$/);
      assert.equal(new Set(others).size, n, `${n} lanes: ${others}`);
    }
    // The first by key keeps its hashed colour.
    assert.equal(laneTones(clash).get('b:export-csv'), laneTone(clash[0]));
    // Not the input's order: the same lanes in any order give the same map.
    const all = [main, ...seven];
    const want = [...laneTones(all)].sort();
    assert.deepEqual([...laneTones([...all].reverse())].sort(), want);
    assert.deepEqual([...laneTones([seven[3], main, ...seven.slice(4), ...seven.slice(0, 3)])].sort(), want);
    assert.deepEqual([...laneTones(undefined)], []);
  });
  test('laneTones: a lane keeps its colour when a lane that does not clash with it comes or goes', () => {
    const base = [lane('main', 'main'), lane('b:export-csv', 'other'), lane('b:help-page', 'other'), lane('s:a')];
    const before = laneTones(base);
    // A newcomer whose hashed colour nobody has: everyone keeps theirs, wherever it sorts.
    const taken = new Set(before.values());
    const free = Array.from({ length: 400 }, (_, i) => lane(`s:new-${i}`)).filter((l) => !taken.has(laneTone(l)));
    assert.ok(free.length >= 2);
    for (const extra of [free[0], free[1], lane('b:aaa-first-by-key', 'other')].filter((l) => !taken.has(laneTone(l)))) {
      const after = laneTones([...base, extra]);
      for (const [k, c] of before) assert.equal(after.get(k), c, `${k} with ${extra.key}`);
      // And when it goes again, nothing moves either.
      assert.deepEqual([...laneTones(base)], [...before]);
    }
  });
  test('laneTones: the lanes on screen come first; folded branches take what colours are left', () => {
    // b: keys sort before s: keys; folded, they must not take the colours from the sessions shown.
    const sessions = Array.from({ length: 6 }, (_, i) => lane(`s:2026-12-0${i + 1}-session`));
    const folded = Array.from({ length: 20 }, (_, i) => ({ key: `b:old-feature-${i}`, kind: 'other', folded: true }));
    const shownTones = (ls) => sessions.map((l) => laneTones(ls).get(l.key));
    const t = shownTones([lane('main', 'main'), ...sessions, ...folded]);
    assert.equal(new Set(t).size, 6, `sessions: ${t}`);
    // Seven unfolded lanes and the folded ones: still seven different colours on screen.
    const seven = [...sessions, lane('develop', 'develop')];
    const all = laneTones([...folded, lane('main', 'main'), ...seven]);
    assert.equal(new Set(seven.map((l) => all.get(l.key))).size, 7);
    // The folded ones keep one of g1…g7 (by hash once the seven are taken).
    for (const l of folded) assert.match(all.get(l.key), /^g[1-7]$/);
    // And the colours on screen do not depend on whether folded branches are there at all.
    assert.deepEqual(shownTones([lane('main', 'main'), ...sessions, ...folded]), shownTones([lane('main', 'main'), ...sessions]));
  });
  test('laneTones: eight lanes or more, each still one of g1…g7 (by hash once all are taken)', () => {
    const many = Array.from({ length: 12 }, (_, i) => lane(`s:lane-${i}`));
    const t = laneTones([lane('main', 'main'), ...many]);
    assert.equal(t.get('main'), 'g0');
    const others = many.map((l) => t.get(l.key));
    for (const c of others) assert.match(c, /^g[1-7]$/);
    assert.equal(new Set(others).size, 7, 'all seven are used');
  });
  test('columnTone: a line of no known lane takes its column\'s colour', () => {
    // Never g0: that is main's alone.
    assert.deepEqual([0, 1, 6, 7, 8, 13, 14].map(columnTone), ['g1', 'g2', 'g7', 'g1', 'g2', 'g7', 'g1']);
  });
  test('historyGraph colours each line by its lane (laneTone), else by its column', () => {
    const lanes = [{ key: 'main', kind: 'main' }, { key: 'b:x', kind: 'other' }];
    const X = laneTones(lanes).get('b:x');
    const commits = {
      M: { parents: ['A', 'X'], lane: 'main' }, X: { parents: ['A'], lane: 'b:x' }, A: { parents: ['Z'], lane: 'main' },
      N: { parents: ['Q', 'Z'], lane: null }, Q: { parents: [], lane: 'gone' }, Z: { parents: [], lane: null },
    };
    const g = historyGraph(['M', 'X', 'A', 'N', 'Q', 'Z'], commits, lanes);
    assert.deepEqual(g.rows[0].starting, [{ to: 0, colour: 'g0' }, { to: 1, colour: X }]);
    // N is in no lane: its line to Q stays in its column (1, after A's line took 0), its line to
    // Z joins A's line, already expected in column 0.
    assert.deepEqual(g.rows.map((r) => [r.sha, r.col]), [['M', 0], ['X', 1], ['A', 0], ['N', 1], ['Q', 1], ['Z', 0]]);
    assert.deepEqual(g.rows[3].starting, [{ to: 1, colour: 'g2' }, { to: 0, colour: 'g1' }]);
    // The node's ring: its own lane's colour, else its column's.
    assert.deepEqual(g.rows.map((r) => r.colour), ['g0', X, 'g0', 'g2', 'g2', 'g1']);
    // A line of no lane in column 0 is not main's violet: S, main's tip's second parent, takes
    // column 0 once main's line ends (A is not shown).
    const lanes2 = [{ key: 'main', kind: 'main', tip: 'T' }];
    const g2 = historyGraph(['T', 'S', 'U'], { T: { parents: ['A', 'S'], lane: 'main' }, S: { parents: [], lane: null }, U: { parents: [], lane: null } }, lanes2);
    assert.deepEqual(g2.rows.map((r) => [r.sha, r.col, r.colour]), [['T', 0, 'g0'], ['S', 0, 'g1'], ['U', 0, 'g1']]);
    assert.deepEqual(g2.rows[0].starting, [{ to: 0, colour: 'g1' }]);
  });
  test('rowRefs: each lane tip\'s lanes, in the overview\'s order', () => {
    const a = { key: 'main', tip: 'T1' }; const b = { key: 's:x', tip: 'T2' }; const c = { key: 'o:y', tip: 'T1' }; const d = { key: 's:z', tip: null };
    const r = rowRefs([a, b, c, d]);
    assert.deepEqual([...r], [['T1', [a, c]], ['T2', [b]]]);
    assert.equal(rowRefs(null).size, 0);
  });
  test('graphCurve is straight in its column, else an upright S-curve', () => {
    assert.equal(graphCurve(16, 0, 16, 22), 'M16 0V22');
    assert.equal(graphCurve(16, 22, 44, 44), 'M16 22C16 35.2 44 30.8 44 44');
    // At this geometry: half a row down to the node, one column across over the rest of the row.
    assert.equal(graphCurve(graphX(0), ROW_H / 2, graphX(1), ROW_H), 'M16 17C16 27.2 40 23.8 40 34');
  });
  test('laneCurve: from the fork an S-curve into the lane\'s row over at most one column, then along it', () => {
    assert.equal(DOT_GAP, 28);
    assert.equal(laneCurve(100, 22, 200, 66), 'M100 22C114 22 114 66 128 66H200');
    assert.equal(laneCurve(100, 22, 128, 66), 'M100 22C114 22 114 66 128 66', 'one column: the curve ends at the dot');
    assert.equal(laneCurve(100, 22, 110, 66), 'M100 22C105 22 105 66 110 66', 'never past the dot');
    assert.equal(laneCurve(100, 22, 100, 66), 'M100 22L100 66');
    assert.equal(laneCurve(100, 22, 180, 22), 'M100 22L180 22');
  });
  test('a lane\'s dots: face, ring and hit area fit DOT_GAP, so neighbours never overlap', () => {
    const css = read('style.css');
    const face = Number(/\.pv-dot \{[^}]*width: (\d+)px;/.exec(css)[1]);
    const ring = Number(/\.pv-dot \{[^}]*box-shadow: 0 0 0 (\d+)px var\(--g-fill\);/.exec(css)[1]);
    const hit = Number(/\.pv-dot::after \{[^}]*inset: -(\d+)px;/.exec(css)[1]);
    const halo = Number(/\.pv-dot:hover, \.pv-dot\.is-open \{ box-shadow: [^;]*, 0 0 0 (\d+)px var\(--g-fill\); \}/.exec(css)[1]);
    assert.equal(face, 20);
    assert.ok(face + 2 * ring < DOT_GAP, 'the ringed faces have air between them');
    assert.ok(face + 2 * halo <= DOT_GAP, 'a hovered or open dot touches its neighbour at most');
    assert.ok(face + 2 * hit <= DOT_GAP, 'the hit areas do not overlap');
  });
  test('the history\'s geometry: 34 px rows, columns 24 px apart and 16 px in from the edges', () => {
    assert.deepEqual([ROW_H, GRAPH_GAP, GRAPH_EDGE, GRAPH_COLS_MAX], [34, 24, 16, 8]);
    assert.deepEqual([0, 1, 7].map(graphX), [16, 40, 184]);
    assert.deepEqual([0, 1, 2, 8].map(graphWidth), [32, 32, 56, 200]);
  });
});

describe('historyGraph (H4)', () => {
  const lanes = [{ key: 'main', kind: 'main' }, { key: 's:x', kind: 'session', colour: 0 }, { key: 's:y', kind: 'session', colour: 1 }];
  const [X, Y] = [laneTones(lanes).get('s:x'), laneTones(lanes).get('s:y')];   // the two sessions' branch colours
  const C = (parents, lane = 'main') => ({ parents, lane });
  const plain = (r) => ({ col: r.col, above: r.above, through: r.through, ending: r.ending, starting: r.starting });
  // Each row: the columns in each list are distinct, so no list is longer than GRAPH_COLS_MAX.
  const assertBounded = (g) => {
    for (const r of g.rows) {
      for (const cols of [r.through.map((t) => t.col), r.starting.map((s) => s.to), r.ending.map((e) => e.from)]) {
        assert.equal(new Set(cols).size, cols.length, `row ${r.sha}: columns repeat`);
        assert.ok(cols.length <= GRAPH_COLS_MAX, `row ${r.sha}: ${cols.length} entries`);
      }
    }
  };

  test('a straight line', () => {
    const g = historyGraph(['A', 'B', 'C'], { A: C(['B']), B: C(['C']), C: C([]) }, lanes);
    assert.equal(g.cols, 1);
    assert.deepEqual(g.rows.map(plain), [
      { col: 0, above: null, through: [], ending: [], starting: [{ to: 0, colour: 'g0' }] },
      { col: 0, above: 'g0', through: [], ending: [], starting: [{ to: 0, colour: 'g0' }] },
      { col: 0, above: 'g0', through: [], ending: [], starting: [] },
    ]);
  });

  test('a fork: the second line joins the first below its row', () => {
    const g = historyGraph(['X', 'A', 'B'], { X: C(['B'], 's:x'), A: C(['B']), B: C([]) }, lanes);
    assert.equal(g.cols, 2);
    assert.deepEqual(g.rows.map(plain), [
      { col: 0, above: null, through: [], ending: [], starting: [{ to: 0, colour: X }] },
      { col: 1, above: null, through: [{ col: 0, colour: X }], ending: [], starting: [{ to: 0, colour: 'g0' }] },
      { col: 0, above: X, through: [], ending: [], starting: [] },
    ]);
  });

  test('a --no-ff merge: the second parent gets its own line, in its lane\'s colour', () => {
    const g = historyGraph(['M', 'S', 'A'], { M: C(['A', 'S']), S: C(['A'], 's:x'), A: C([]) }, lanes);
    assert.deepEqual(g.rows.map(plain), [
      { col: 0, above: null, through: [], ending: [], starting: [{ to: 0, colour: 'g0' }, { to: 1, colour: X }] },
      { col: 1, above: X, through: [{ col: 0, colour: 'g0' }], ending: [], starting: [{ to: 0, colour: X }] },
      { col: 0, above: 'g0', through: [], ending: [], starting: [] },
    ]);
  });

  test('an octopus merge', () => {
    const g = historyGraph(['O', 'X', 'Y', 'A'], { O: C(['A', 'X', 'Y']), X: C(['A'], 's:x'), Y: C(['A'], 's:y'), A: C([]) }, lanes);
    assert.equal(g.cols, 3);
    assert.deepEqual(g.rows.map(plain), [
      { col: 0, above: null, through: [], ending: [], starting: [{ to: 0, colour: 'g0' }, { to: 1, colour: X }, { to: 2, colour: Y }] },
      { col: 1, above: X, through: [{ col: 0, colour: 'g0' }, { col: 2, colour: Y }], ending: [], starting: [{ to: 0, colour: X }] },
      { col: 2, above: Y, through: [{ col: 0, colour: 'g0' }], ending: [], starting: [{ to: 0, colour: Y }] },
      { col: 0, above: 'g0', through: [], ending: [], starting: [] },
    ]);
  });

  test('a line towards a commit another line already expects joins it below', () => {
    // M's first parent B is already expected by A's line, so M's line joins it below M's row;
    // M's second parent X takes the freed column; X's parent Q is not a row, so its line ends.
    const g = historyGraph(['A', 'M', 'X', 'B'], { A: C(['B']), M: C(['B', 'X']), X: C(['Q'], 's:x'), B: C([]) }, lanes);
    assert.deepEqual(plain(g.rows[1]), { col: 1, above: null, through: [{ col: 0, colour: 'g0' }], ending: [], starting: [{ to: 0, colour: 'g0' }, { to: 1, colour: X }] });
    assert.deepEqual(plain(g.rows[2]), { col: 1, above: X, through: [{ col: 0, colour: 'g0' }], ending: [], starting: [] });
    assert.deepEqual(plain(g.rows[3]), { col: 0, above: 'g0', through: [], ending: [], starting: [] });
  });

  test('a parent outside the read gets no line; a commit with no lane is drawn in its column\'s colour', () => {
    const g = historyGraph(['A', 'B'], { A: C(['Z']), B: C(['Q'], null) }, lanes);
    assert.deepEqual(g.rows.map(plain), [
      { col: 0, above: null, through: [], ending: [], starting: [] },
      { col: 0, above: null, through: [], ending: [], starting: [] },
    ]);
    const g2 = historyGraph(['A', 'B'], { A: C(['B'], null), B: C([]) }, lanes);
    assert.deepEqual(g2.rows[0].starting, [{ to: 0, colour: 'g1' }]);
  });

  test('more than GRAPH_COLS_MAX lines are drawn in the last column', () => {
    const tips = Array.from({ length: 10 }, (_, i) => `T${i}`);
    const parents = Array.from({ length: 10 }, (_, i) => `P${i}`);
    const commits = Object.fromEntries([...tips.map((t, i) => [t, C([parents[i]])]), ...parents.map((p) => [p, C([])])]);
    const g = historyGraph([...tips, ...parents], commits, lanes);
    assert.equal(g.cols, GRAPH_COLS_MAX);
    assert.equal(g.rows[9].col, GRAPH_COLS_MAX - 1);
    for (const r of g.rows) {
      assert.ok(r.col < GRAPH_COLS_MAX);
      for (const t of r.through) assert.ok(t.col < GRAPH_COLS_MAX);
      for (const s of r.starting) assert.ok(s.to < GRAPH_COLS_MAX);
    }
    assertBounded(g);
    // T9's row: the lines of slots 7 (T7's, lane s:x) and 8 (T8's, lane s:y) both pass in
    // column 7; only the first is kept, with its colour.
    const coloured = { ...commits, T7: C(['P7'], 's:x'), T8: C(['P8'], 's:y') };
    const g2 = historyGraph([...tips, ...parents], coloured, lanes);
    assert.deepEqual(g2.rows[9].through.filter((t) => t.col === GRAPH_COLS_MAX - 1), [{ col: GRAPH_COLS_MAX - 1, colour: X }]);
    assertBounded(g2);
  });

  test('a hostile history stays bounded: at most GRAPH_COLS_MAX entries of each kind per row', () => {
    // 300 merges of 8 parents in a chain; each one's 7 extra parents are rows only at the very
    // end, so their lines all stay open down the whole list (2,100 open lines at the deepest).
    const merges = Array.from({ length: 300 }, (_, i) => `M${i}`);
    const commits = {};
    const extras = [];
    merges.forEach((m, i) => {
      const more = Array.from({ length: 7 }, (_, k) => `E${i}_${k}`);
      extras.push(...more);
      commits[m] = C([merges[i + 1] ?? 'root-outside', ...more], i % 2 ? 's:x' : 's:y');
    });
    for (const e of extras) commits[e] = C([]);
    const rows = [...merges, ...extras];
    const g = historyGraph(rows, commits, lanes);
    assertBounded(g);
    const total = g.rows.reduce((n, r) => n + r.through.length + r.starting.length + r.ending.length, 0);
    assert.ok(total <= rows.length * GRAPH_COLS_MAX * 3, `${total} entries`);
    // Not bounded by being small: some row's list does reach the cap.
    const longest = Math.max(...g.rows.flatMap((r) => [r.through.length, r.starting.length, r.ending.length]));
    assert.equal(longest, GRAPH_COLS_MAX);
  });
});

describe('historyGraph: column 0 belongs to main (its tip among the rows)', () => {
  const lanes = [
    { key: 'main', kind: 'main', tip: 'T' }, { key: 's:x', kind: 'session' }, { key: 's:y', kind: 'session' }, { key: 'b:z', kind: 'other' },
  ];
  const C = (parents, lane) => ({ parents, lane });
  // Nothing at all in column 0 in the rows above main's tip.
  const clearAbove = (g, tipIndex) => {
    for (const r of g.rows.slice(0, tipIndex)) {
      assert.notEqual(r.col, 0, `${r.sha}'s node`);
      assert.ok(!r.through.some((t) => t.col === 0), `${r.sha}: a line through column 0`);
      assert.ok(!r.starting.some((s) => s.to === 0), `${r.sha}: a line into column 0`);
      assert.ok(!r.ending.some((e) => e.from === 0), `${r.sha}: a line from column 0`);
    }
  };
  test('open branches newer than main\'s tip sit right of it; main runs straight down column 0', () => {
    // X, Y, Z are newer than T and fork from main's history below it.
    const commits = {
      X: C(['A'], 's:x'), Y: C(['B'], 's:y'), Z: C(['A'], 'b:z'),
      T: C(['A'], 'main'), A: C(['B'], 'main'), B: C([], 'main'),
    };
    const g = historyGraph(['X', 'Y', 'Z', 'T', 'A', 'B'], commits, lanes);
    const col = Object.fromEntries(g.rows.map((r) => [r.sha, r.col]));
    assert.equal(col.T, 0);
    for (const s of ['X', 'Y', 'Z']) assert.ok(col[s] >= 1, `${s} in column ${col[s]}`);
    clearAbove(g, 3);
    assert.equal(g.rows[3].above, null, 'no line comes down into main\'s tip');
    // Main's first-parent line stays in column 0, straight: T → A → B.
    assert.deepEqual(g.rows[3].starting.find((s) => s.to === 0), { to: 0, colour: 'g0' });
    assert.equal(col.A, 0);
    assert.equal(col.B, 0);
    assert.equal(g.rows[4].above, 'g0');
  });
  test('a branch on main\'s tip ends in column 0 at the tip\'s row; a merge into main curves into column 0', () => {
    // X was started on T: its line ends at T's row, from its own column into column 0.
    const onTip = historyGraph(['X', 'T', 'A'], { X: C(['T'], 's:x'), T: C(['A'], 'main'), A: C([], 'main') }, lanes);
    assert.deepEqual(onTip.rows.map((r) => r.col), [1, 0, 0]);
    clearAbove(onTip, 1);
    assert.deepEqual(onTip.rows[1].ending, [{ from: 1, colour: laneTones(lanes).get('s:x') }]);
    // T merges S into main: S's line leaves column 0 at T and comes back into it at A.
    const merge = historyGraph(['T', 'S', 'A'], { T: C(['A', 'S'], 'main'), S: C(['A'], 's:x'), A: C([], 'main') }, lanes);
    assert.deepEqual(merge.rows.map((r) => r.col), [0, 1, 0]);
    assert.deepEqual(merge.rows[1].starting, [{ to: 0, colour: laneTones(lanes).get('s:x') }]);
    assert.deepEqual(merge.rows[1].through, [{ col: 0, colour: 'g0' }]);
  });
  test('when main\'s line ends (its parent not shown), column 0 is free again and joins as any other', () => {
    // X waits for V in column 1. Main's tip T has its parent outside the rows, so main's line
    // ends there. U then takes column 0, and its line to V joins X's: no second line to V.
    const g = historyGraph(['X', 'T', 'U', 'V'], {
      X: C(['V'], 's:x'), T: C(['A'], 'main'), U: C(['V'], 'b:z'), V: C([], 's:x'),
    }, lanes);
    assert.deepEqual(g.rows.map((r) => r.col), [1, 0, 0, 1]);
    assert.deepEqual(g.rows[2].starting.map((s) => s.to), [1]);
    assert.deepEqual(g.rows[3].ending, [], 'one line reaches V');
  });
  test('main\'s tip not among the rows (filtered, or not shown yet): the layout is as before', () => {
    const commits = { X: C(['A'], 's:x'), Y: C(['A'], 's:y'), A: C([], 'main') };
    const tipless = lanes.map((l) => ({ ...l, tip: undefined }));
    assert.deepEqual(historyGraph(['X', 'Y', 'A'], commits, lanes), historyGraph(['X', 'Y', 'A'], commits, tipless));
    assert.equal(historyGraph(['X', 'Y', 'A'], commits, lanes).rows[0].col, 0, 'the newest takes column 0, as today');
  });
});

describe('history texts and keys (H2, H6, H7, N5)', () => {
  test('file counts', () => {
    assert.equal(fileCountText({ fileCount: 1 }), '1 file');
    assert.equal(fileCountText({ fileCount: 25 }), '25 files');
    assert.equal(fileCountText({ fileCount: 0, merge: true }), 'No files changed');
  });
  test('a file list cut by the size cap never reads as an exact count', () => {
    assert.equal(fileCountText({ fileCount: 40, filesCut: true }), '40+ files');
    assert.equal(fileCountText({ fileCount: 1, filesCut: true }), '1+ files');
    assert.equal(fileCountText({ fileCount: 1200, filesCut: true }), '1,200+ files');
    assert.equal(fileCountText({ fileCount: 0, filesCut: true }), 'Many files');
  });
  test('a row\'s spoken name is the dot\'s, with the file count the row shows', () => {
    const now = Date.parse('2026-12-15T10:00:00.000Z');
    const c = { kind: 'turn', name: 'Karl', text: 'Fix the login', at: '2026-12-15T09:55:00.000Z', fileCount: 3 };
    assert.equal(rowLabel(c, now), `${dotLabel(c, now)}, 3 files`);
    assert.ok(rowLabel({ ...c, kind: 'outside', fileCount: 40, filesCut: true }, now).endsWith(', 40+ files'));
  });
  test('the end of the list and the empty states', () => {
    assert.equal(historyEndText(100, 250, true), null);
    assert.equal(historyEndText(250, 250, true), 'Earlier history is not shown');
    assert.equal(historyEndText(250, 250, false), null);
    assert.equal(historyEmptyText({ rows: [] }, []), 'This project has no changes yet.');
    assert.equal(historyEmptyText({ rows: ['a'] }, []), 'No changes match these filters in the history shown.');
    assert.equal(historyEmptyText({ rows: ['a'] }, ['a']), null);
    assert.equal(HISTORY_PAGE, 100);
  });
  test('row keys', () => {
    assert.equal(rowMove(3, 10, 'ArrowDown'), 4);
    assert.equal(rowMove(9, 10, 'ArrowDown'), 9);
    assert.equal(rowMove(0, 10, 'ArrowUp'), 0);
    assert.equal(rowMove(5, 10, 'Home'), 0);
    assert.equal(rowMove(5, 10, 'End'), 9);
    assert.equal(rowMove(5, 10, 'ArrowLeft'), null);
  });
  test('row keys with no rows move nowhere', () => {
    for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End', 'ArrowLeft']) assert.equal(rowMove(0, 0, key), null, key);
  });
});

// ---- a prompt shows at once (the fast start, Task 3) ------------------------------------------

describe('a prompt on its way: the page shows it at once', () => {
  const mine = (seq, text = 'x') => ({ seq, kind: 'prompt', by: 'karl', text });
  const reply = (seq) => ({ seq, kind: 'reply', by: 'karl', text: 'ok' });
  const before = [mine(1, 'first'), reply(2)];
  const echo = { text: 'Fix the login', after: 2, session: 's', seen: false };

  test('the words: "Sending…" on the bubble, and one line per phase of the send', () => {
    assert.equal(SENDING_MARK, 'Sending…');
    assert.equal(phaseText('checking'), 'Getting ready…');
    assert.equal(phaseText('sharing'), 'Sharing your prompt…');
    assert.equal(phaseText('starting'), 'Starting Claude…');
    // Before the first view of the send: Conflab is getting ready.
    for (const odd of [null, undefined, '', 'other', 3]) assert.equal(phaseText(odd), 'Getting ready…', String(odd));
  });

  test('my echo is drawn until a view says more, without a phase', () => {
    const v = deepFreeze(makeView({ items: before }));
    assert.deepEqual(promptOnItsWay(deepFreeze({ ...echo }), v), { echo, bubble: { text: 'Fix the login', phase: null } });
  });

  test('a view with `sending` replaces the echo: the same bubble, from the view, with its phase', () => {
    for (const phase of ['checking', 'sharing', 'starting']) {
      const v = deepFreeze(makeView({ items: before, sending: { text: 'Fix the login', phase } }));
      assert.deepEqual(promptOnItsWay(deepFreeze({ ...echo }), v),
        { echo: { ...echo, seen: true }, bubble: { text: 'Fix the login', phase } }, phase);
    }
    const odd = makeView({ items: before, sending: { text: 'Fix the login', phase: 'later' } });
    assert.deepEqual(promptOnItsWay(echo, odd).bubble, { text: 'Fix the login', phase: null }, 'an unknown phase is no phase');
  });

  test('after a reload there is no echo: only what the view says', () => {
    const sendingView = makeView({ items: before, sending: { text: 'Fix the login', phase: 'sharing' } });
    assert.deepEqual(promptOnItsWay(null, sendingView), { echo: null, bubble: { text: 'Fix the login', phase: 'sharing' } });
    assert.deepEqual(promptOnItsWay(null, makeView({ items: before })), { echo: null, bubble: null });
    assert.deepEqual(promptOnItsWay(null, makeView({ items: before, sending: { text: 7, phase: 'sharing' } })),
      { echo: null, bubble: null }, 'a sending without text is nothing');
  });

  test('someone who did not send sees no echo and no phases, only the log', () => {
    // Tobias's page: Karl's sending is Karl's computer's own state and never in Tobias's view.
    const v = makeView({ me: 'tobias', items: [...before, mine(3, 'Fix the login')] });
    assert.deepEqual(promptOnItsWay(null, v), { echo: null, bubble: null });
  });

  test('the echo goes once my prompt is in the log: never two bubbles', () => {
    const logged = makeView({ items: [...before, mine(3, 'Fix the login')], running: true });
    assert.deepEqual(promptOnItsWay(echo, logged), { echo: null, bubble: null });
    assert.deepEqual(promptOnItsWay({ ...echo, seen: true }, logged), { echo: null, bubble: null });
    // Logged with other words (an image marker, say) is still my prompt.
    assert.deepEqual(promptOnItsWay(echo, makeView({ items: [...before, mine(3, 'other')], running: true })), { echo: null, bubble: null });
  });

  test('the engine logs my prompt before Claude starts (phase starting): then the log\'s bubble is the only one', () => {
    const logged = (extra = {}) => makeView({ items: [...before, mine(3, 'Fix the login')], sending: { text: 'Fix the login', phase: 'starting' }, ...extra });
    assert.deepEqual(promptOnItsWay(deepFreeze({ ...echo, seen: true }), deepFreeze(logged())), { echo: null, bubble: null });
    assert.deepEqual(promptOnItsWay(echo, logged()), { echo: null, bubble: null });
    // After a reload (no echo): my prompt last in the log, with the words being sent.
    assert.deepEqual(promptOnItsWay(null, logged()), { echo: null, bubble: null });
    const notYet = makeView({ items: before, sending: { text: 'first', phase: 'sharing' } });
    assert.deepEqual(promptOnItsWay(null, notYet), { echo: null, bubble: { text: 'first', phase: 'sharing' } },
      'my older prompt with the same words, answered already, is not this one');
  });

  test('older prompts of mine and new prompts of others do not settle it', () => {
    assert.ok(promptOnItsWay(echo, makeView({ items: before })).bubble, 'my prompt 1 was there before Send');
    const theirs = makeView({ items: [...before, { seq: 3, kind: 'prompt', by: 'tobias', text: 'Fix the login' }] });
    assert.ok(promptOnItsWay(echo, theirs).bubble);
  });

  test('a send that was refused: once a view showed it sending, a view with nothing sending, nothing running and no prompt drops it', () => {
    const idle = makeView({ items: before, running: false, sending: null });
    assert.deepEqual(promptOnItsWay({ ...echo, seen: true }, idle), { echo: null, bubble: null });
    // A view from before the server had the prompt (a poll, say) does not drop it: the POST's answer does.
    assert.ok(promptOnItsWay(echo, idle).echo);
  });

  test('another session, or no session, drops the echo', () => {
    assert.deepEqual(promptOnItsWay(echo, makeView({ items: before, id: 'other' })), { echo: null, bubble: null });
    assert.deepEqual(promptOnItsWay(echo, { me: { id: 'karl' }, session: null }), { echo: null, bubble: null });
    assert.deepEqual(promptOnItsWay(echo, null), { echo: null, bubble: null });
  });
});

describe('the "Last prompt" line', () => {
  const t = { queueMs: 3, checksMs: 40, shareMs: 412, handedToFirstLineMs: 1300, sendToFirstLineMs: 1874, gitProcesses: 6, networkCommands: 1, claudeStarts: 1 };
  test('shared in, and Claude started after, in seconds with one decimal', () => {
    assert.equal(timingsLine(deepFreeze({ ...t })), 'Last prompt: shared in 0.4 s, Claude started after 1.9 s');
    assert.equal(timingsLine({ ...t, shareMs: 0, sendToFirstLineMs: 1950 }), 'Last prompt: shared in 0.0 s, Claude started after 2.0 s');
    assert.equal(timingsLine({ ...t, shareMs: 65432, sendToFirstLineMs: 125049 }), 'Last prompt: shared in 65.4 s, Claude started after 125.0 s');
  });
  test('before Claude\'s first line, or if it never came: the first half only', () => {
    assert.equal(timingsLine({ ...t, sendToFirstLineMs: null, handedToFirstLineMs: null }), 'Last prompt: shared in 0.4 s');
  });
  test('missing or odd numbers are left out; nothing when there is nothing to say', () => {
    assert.equal(timingsLine({ ...t, shareMs: null }), 'Last prompt: Claude started after 1.9 s');
    for (const bad of [null, undefined, -1, NaN, Infinity, '412', {}]) {
      assert.equal(timingsLine({ ...t, shareMs: bad, sendToFirstLineMs: bad }), '', String(bad));
    }
    assert.equal(timingsLine(null), '');
    assert.equal(timingsLine(undefined), '');
    assert.equal(timingsLine('fast'), '');
  });
});

describe('what the working box says', () => {
  const at = Date.parse('2026-12-17T14:05:00.000Z');
  const step = (label, extra = {}) => ({ k: 'step', label, ...extra });
  const note = (text) => ({ k: 'note', text });
  const say = (o) => workingWords({ mine: true, name: 'Karl', ...o });

  test('clockTime: hours and minutes in the person\'s own locale and time zone, as the chat\'s times', () => {
    assert.equal(clockTime(at), new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));
    for (const bad of [null, undefined, NaN, 'x']) assert.equal(clockTime(bad), '', String(bad));
  });

  test('currentStep: the newest line of the trail, while it is a command that has not ended', () => {
    // The trail's own cleaned wording, "Ran <command>"; the box names the command.
    assert.deepEqual(currentStep(deepFreeze([note('Looking'), step('Ran npm test')])), { label: 'Ran npm test', command: 'npm test' });
    assert.equal(currentStep([]), null);
    assert.equal(currentStep(null), null);
    assert.equal(currentStep([note('Looking')]), null, 'a note only');
    assert.equal(currentStep([step('Ran npm test'), note('All pass')]), null, 'something came after it');
    assert.equal(currentStep([step('Ran npm test', { out: 'ok' })]), null, 'it printed: it ended');
    for (const mark of ['failed', 'denied', 'cut']) assert.equal(currentStep([step('Ran npm test', { [mark]: true })]), null, mark);
    assert.equal(currentStep([step('Ran npm test'), { k: 'gap', n: 3 }]), null, 'a gap at the end: the recording stopped');
    assert.deepEqual(currentStep([{ k: 'gap', n: 3 }, step('Ran npm test')]), { label: 'Ran npm test', command: 'npm test' });
    assert.deepEqual(currentStep([step('Ran npm test'), undefined]), { label: 'Ran npm test', command: 'npm test' }, 'a hole in a live trail is skipped');
    // Reading, editing, searching: quick, and their end is not seen until the next line comes.
    for (const label of ['Read src/app.js', 'Edited src/app.js', 'Searched for TODO', 'Used WebFetch']) assert.equal(currentStep([step(label)]), null, label);
    assert.equal(currentStep([step('Ran ')]), null, 'no command');
    assert.equal(currentStep([{ k: 'step', label: 5 }]), null);
    assert.equal(currentStep([step('')]), null);
  });

  test('while my prompt is being sent: the phase, whatever else there is', () => {
    assert.deepEqual(say({ phase: 'checking' }), { text: 'Getting ready…', since: '' });
    assert.deepEqual(say({ phase: 'sharing' }), { text: 'Sharing your prompt…', since: '' });
    assert.deepEqual(say({ phase: 'starting', trail: [step('Ran npm test')], since: at }), { text: 'Starting Claude…', since: '' });
  });

  test('a run whose Claude has not said its first line: starting', () => {
    assert.deepEqual(say({ starting: true }), { text: 'Starting Claude…', since: '' });
  });

  test('a note only, or nothing yet: Claude is working', () => {
    assert.deepEqual(say({ trail: [note('Let me look')] }), { text: 'Claude is working…', since: '' });
    assert.deepEqual(say({}), { text: 'Claude is working…', since: '' });
    assert.deepEqual(workingWords({ mine: false, name: 'Tobias', trail: [] }), { text: "Tobias's Claude is working…", since: '' });
  });

  test('a running step: its words in plain sight, with the time it started', () => {
    assert.deepEqual(say({ trail: [note('Running the tests'), step('Ran npm test')], since: at }),
      { text: 'Running: npm test', since: `since ${clockTime(at)}` });
    assert.deepEqual(say({ trail: [step('Ran npm test')], since: null }), { text: 'Running: npm test', since: '' }, 'no time known: no time shown');
    assert.deepEqual(say({ trail: [step('Read src/app.js')], since: at }), { text: 'Claude is working…', since: '' }, 'not a command');
    assert.deepEqual(workingWords({ mine: false, name: 'Tobias', trail: [step('Ran npm test')], since: at }),
      { text: 'Running: npm test', since: `since ${clockTime(at)}` }, 'a watched turn too');
  });

  test('a finished step, nothing new started: back to Claude is working', () => {
    assert.deepEqual(say({ trail: [step('Ran npm test', { out: '12 passed' })], since: at }), { text: 'Claude is working…', since: '' });
  });

  test('Claude Code\'s own status (busy, trying again) is said first while it lasts', () => {
    const busy = 'Claude is busy. Trying again (2 of 10).';
    assert.deepEqual(say({ status: busy, trail: [step('Ran npm test')], since: at }), { text: busy, since: '' });
  });
});

test('the page draws my prompt at once and keeps the echo from staying behind', () => {
  const app = read('app.js');
  for (const name of ['promptOnItsWay(', 'workingWords(', 'timingsLines(', 'currentStep(', 'SENDING_MARK']) assert.ok(app.includes(name), name);
  // The chat's times and "since HH:MM" come from the same helper.
  const timeFn = app.match(/function timeEl[\s\S]*?\n}\n/)?.[0] ?? '';
  assert.ok(timeFn.includes('clockTime('), 'timeEl uses clockTime');
  const send = app.match(/async function sendText[\s\S]*?\n}\n/)?.[0] ?? '';
  assert.ok(send, 'sendText found');
  // The echo lives no longer than its POST: whatever the answer, it is gone after it.
  assert.match(send, /await post\('\/api\/prompt'[\s\S]*echo = null/);
  // No new timers, listeners or observers on the way (Task 3 item 4).
  const work = app.match(/function renderWorking[\s\S]*?\n}\n/)?.[0] ?? '';
  // My prompt logged while Claude is being started: its working box still follows the phase.
  assert.match(work, /mine && s\.sending \? s\.sending\.phase/);
  // The new words sit in the box's status line as text; the time of a command is its own part.
  assert.match(app, /words, since, spoken, stop\)/);
  const css = read('style.css');
  for (const rule of ['.working .state .since {', '.last-prompt {']) {
    const body = css.slice(css.indexOf(rule)).split('}')[0];
    assert.ok(body.includes('color: var(--muted)'), `${rule} is muted (checked on its grounds in "contrast")`);
  }
  for (const fn of [send, work]) {
    for (const bad of ['setTimeout', 'addEventListener', 'Observer']) assert.ok(!fn.includes(bad), bad);
  }
  assert.ok(!send.includes('setInterval('));
  assert.equal(work.match(/setInterval\(/g)?.length, 1, 'only the watched turn\'s age timer, as before');
  // The page's document-level listeners: visibilitychange (checkSeen, loadFilesHere, tellFocus), three pointer ones, and close (showInvite).
  assert.equal(app.match(/document\.addEventListener\(/g)?.length, 7, 'no new document-level listener');
  assert.ok(!/new \w*Observer\(/.test(app), 'no observer');
});

// ---- fix round 1 -----------------------------------------------------------------------------

describe('fix round 1: the page\'s new lines tell the truth and can be read', () => {
  const at = Date.parse('2026-12-17T14:05:00.000Z');
  const later = at + 120000;

  test('stepClock: a command already open when the box was first drawn gets no time (I1)', () => {
    const none = { label: null, since: null };
    // A reload, or a watcher opening the page, mid-command: the page cannot know when it started.
    assert.deepEqual(stepClock(deepFreeze({ ...none }), { label: 'Ran npm test' }, true, later), { label: 'Ran npm test', since: null });
    // ...and it stays without a time while that command runs.
    assert.deepEqual(stepClock({ label: 'Ran npm test', since: null }, { label: 'Ran npm test' }, false, later + 5000),
      { label: 'Ran npm test', since: null });
    // A command that starts while the page is open: the moment the page saw it.
    assert.deepEqual(stepClock(none, { label: 'Ran npm test' }, false, at), { label: 'Ran npm test', since: at });
    assert.deepEqual(stepClock({ label: 'Ran npm test', since: at }, { label: 'Ran npm test' }, false, later), { label: 'Ran npm test', since: at });
    assert.deepEqual(stepClock({ label: 'Ran npm test', since: null }, { label: 'Ran git diff' }, false, later), { label: 'Ran git diff', since: later });
    assert.deepEqual(stepClock({ label: 'Ran npm test', since: at }, null, false, later), none, 'it ended');
    assert.deepEqual(stepClock(none, null, true, at), none);
    // Fed to workingWords: no "since" for the command that was open at the first look.
    const trail = [{ k: 'step', label: 'Ran npm test' }];
    assert.deepEqual(workingWords({ trail, since: stepClock(none, currentStep(trail), true, later).since }), { text: 'Running: npm test', since: '' });
    // The page: the box's first draw is its first look; every later draw is not.
    const work = read('app.js').match(/function renderWorking[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(work, /const step = currentStep\(liveTrail\);\n\s*work\.step = stepClock\(work\.step, step, !work\.looked, Date\.now\(\)\);\n\s*work\.looked = true;/);
    assert.match(work, /since: work\.step\.since/);
    const box = read('app.js').match(/function workingBox[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(box, /step: \{ label: null, since: null \}, looked: false/);
  });

  test('timingsLines: the Last prompt line in parts that each fit the 162 px sidebar line (H-1)', () => {
    // "Last prompt: shared in 2.2 s," is wider than the sidebar (it broke after "in"): three parts.
    const t = { shareMs: 2200, sendToFirstLineMs: 4300 };
    assert.deepEqual(timingsLines(deepFreeze({ ...t })), ['Last prompt:', 'shared in 2.2 s,', 'Claude started after 4.3 s']);
    assert.deepEqual(timingsLines({ ...t, sendToFirstLineMs: null }), ['Last prompt:', 'shared in 2.2 s']);
    assert.deepEqual(timingsLines({ ...t, shareMs: null }), ['Last prompt:', 'Claude started after 4.3 s']);
    assert.deepEqual(timingsLines(null), []);
    // The one-line form (the tooltip) is the parts joined.
    assert.equal(timingsLine(t), timingsLines(t).join(' '));
  });

  test('the Last prompt line wraps instead of being cut (H-1)', () => {
    const css = read('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]*\.last-prompt[^{}]*)\{([^}]*)\}/g)];
    assert.ok(rules.length, '.last-prompt rules found');
    for (const [, sel, body] of rules) {
      if (body.includes('clip-path: inset(50%)')) continue;   // hidden on narrow screens, kept for screen readers
      assert.ok(!/nowrap|ellipsis/.test(body), `${sel.trim()}: no nowrap or ellipsis`);
    }
    const main = rules.find(([, sel]) => sel.trim() === '.last-prompt')?.[2] ?? '';
    assert.ok(main.includes('color: var(--muted)'), 'muted');
    const side = read('app.js').match(/function renderSide[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(side, /timingsLines\(view\.timings, lastPromptAi\(view\)\)/, 'drawn from the parts');
    assert.match(side, /foot\.push\(h\('details', \{ class: 'last-prompt', title: lastPrompt\.join\(' '\) \}/, 'drawn in the foot, title kept');
  });

  test('joinWords: a session row and "Open in chat" say "Joining…" while the join is on its way (J5)', () => {
    assert.equal(joinWords(true, 'Budget'), 'Joining…');
    assert.equal(joinWords(false, 'Budget'), 'Budget');
    const app = read('app.js');
    const side = app.match(/function renderSide[\s\S]*?\n}\n/)?.[0] ?? '';
    // The row: its label says so from the click until the answer, then it is the name again.
    assert.match(side, /const words = row\?\.querySelector\('\.label'\);\n\s*if \(words\) words\.textContent = joinWords\(true, label\);\n\s*try \{\n\s*await joinSession\(s\.id, label, row\);\n\s*\} finally \{\n\s*joining = false;\n\s*if \(words\?\.isConnected\) words\.textContent = joinWords\(false, label\);/);
    // "Open in chat" of a session not shown: the button says so too.
    const open = app.match(/async function openInChat[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(open, /button\.textContent = joinWords\(true, idle\);\n\s*const r = await joinSession\(c\.session, sessionLabel\(c\.session\), button\);\n\s*if \(button\.isConnected\) button\.textContent = joinWords\(false, idle\);/);
    assert.ok(!/setTimeout|setInterval/.test(open), 'no timer');
  });

  test('sessionHint: what a row says under its name; a session of a newer Conflab is not joinable and says why', () => {
    assert.equal(sessionHint({ id: 'a', active: true, newer: false }), null);
    assert.equal(sessionHint({ id: 'a', active: false, newer: false }), 'Join · this folder moves to conflab/a');
    assert.equal(sessionHint({ id: 'a', active: false, newer: true }), 'This session was made with a newer Conflab. Update Conflab to open it.');
    const side = read('app.js').match(/function renderSide[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(side, /disabled: s\.newer/);
    // Shown at all times: a disabled button takes no focus, so its hint cannot wait for one.
    assert.match(read('style.css'), /\.session-btn\.newer \.join-hint[^{]*\{ display: block; \}/);
  });

  test('publicState: what the page says about who can read the project', () => {
    const at = (state, extra = {}) => publicState({ project: { visibility: { state, accepted: false, turnedPublic: false, ...extra } } });
    const no = { isPublic: false, ask: false, unknown: null, turned: false };
    assert.deepEqual(at('private'), no);
    assert.deepEqual(at('checking'), no);
    assert.deepEqual(at('unknown'), { ...no, unknown: 'Conflab could not check whether this project is public.' });
    assert.deepEqual(at('public'), { ...no, isPublic: true, ask: true });
    assert.deepEqual(at('public', { accepted: true }), { ...no, isPublic: true });
    assert.deepEqual(at('public', { accepted: true, turnedPublic: true }), { ...no, isPublic: true, turned: true });
    for (const view of [null, {}, { project: null }, { project: {} }]) assert.deepEqual(publicState(view), no);
    assert.equal(PUBLIC_LINE, 'This project is public');
    assert.equal(PUBLIC_WHO, 'Anyone on the internet can read this conversation and its decisions, including after the session ends.');
    assert.equal(PUBLIC_AGREE, 'I understand that anyone can read it');
    assert.equal(NOW_PUBLIC, 'This project is now public. Anyone can read the conversations already in it.');
    // The engine's refusal is the same sentence.
    const engine = fs.readFileSync(path.join(PUBLIC, '..', 'src', 'engine.mjs'), 'utf8');
    assert.ok(engine.includes(`'${PUBLIC_LINE}. ${PUBLIC_WHO}'`));
  });

  test('a public project: Start and Join wait for the tick, and it is recorded before either is asked for', () => {
    const app = read('app.js');
    const form = app.match(/function makeStartForm[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(form, /go\.disabled = [^;]*\|\| \(warning\.needed && !warning\.tick\.checked\)/);
    assert.match(form, /post\('\/api\/public\/accept'[\s\S]*post\('\/api\/session\/start'/);
    const join = app.match(/async function joinSession[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(join, /askTrust\(\)[\s\S]*agreeToPublic\(\{ label \}\)[\s\S]*post\('\/api\/session\/join'/);
    assert.equal(app.match(/'\/api\/session\/join', \{/g)?.length, 1, 'the only way to join');
    const css = read('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(css, /\.public-warning \{[^}]*background: var\(--warn-tint\)/);
  });

  test('claudeSignIn: ready, or what is wrong and the choice that would settle it', () => {
    const at = (claudePay, kind, extra = {}) => claudeSignIn({
      claudePay, signIn: kind === undefined ? null : { signedIn: kind !== null, kind, onSubscription: kind === 'subscription' }, claudeProblem: null, claudeMismatch: null, ...extra,
    });
    assert.deepEqual(at('subscription', 'subscription'), { ok: 'Subscription active', problem: null, offer: null });
    assert.deepEqual(at('api', 'api'), { ok: 'API account in use', problem: null, offer: null });
    assert.deepEqual(at('api', 'unknown').ok, 'API account in use');
    const on = (code) => ({ claudeProblem: 'Why.', claudeMismatch: code });
    assert.deepEqual(at('subscription', 'api', on('claude-on-api')), { ok: null, problem: 'Why.', offer: 'api' });
    assert.deepEqual(at('subscription', 'unknown', on('claude-unknown')), { ok: null, problem: 'Why.', offer: 'api' });
    assert.deepEqual(at('api', 'subscription', on('claude-on-subscription')), { ok: null, problem: 'Why.', offer: 'subscription' });
    // Found out by a run, whatever the check says.
    assert.deepEqual(at('subscription', 'subscription', on('claude-on-api')), { ok: null, problem: 'Why.', offer: 'api' });
    // The same without a choice to offer: the shared chat only says that Claude could not run.
    assert.deepEqual(at('subscription', 'subscription', { claudeProblem: 'Not logged in.', problemFrom: 'run' }), { ok: null, problem: 'Not logged in.', offer: null });
    // Another tool's code is not Claude's.
    assert.equal(at('subscription', 'other', on('something else')).offer, null);
    assert.deepEqual(at('api', null, on(null)), { ok: null, problem: 'Why.', offer: null });
    assert.deepEqual(at('subscription', undefined, on(null)), { ok: null, problem: 'Why.', offer: null });
    assert.deepEqual(at('subscription', undefined), { ok: null, problem: null, offer: null });
    assert.deepEqual(claudeSignIn(null), { ok: null, problem: null, offer: null });
    // A turn ended from another Conflab has its own place; the sign-in is still told.
    const elsewhere = { claudeProblem: 'Ended elsewhere.', problemFrom: 'elsewhere' };
    assert.equal(at('subscription', 'subscription', elsewhere).ok, 'Subscription active');
    assert.match(at('subscription', null, elsewhere).problem, /not signed in with your Claude subscription.*"claude auth login"/);
    assert.match(at('api', null, elsewhere).problem, /not signed in with your API account.*"claude auth login --console"/);
  });

  test('payHeld: the choice waits while a run of mine is going, and says why; a refused one says why beside it', () => {
    const why = 'Claude is still working on the last prompt.';
    assert.equal(payHeld({ session: { running: true } }), why);
    assert.equal(payHeld({ session: { running: false, sending: { text: 'x', phase: 'checking' } } }), why);
    for (const v of [null, {}, { session: null }, { session: { running: false, sending: null, elsewhere: true } }]) assert.equal(payHeld(v), null);
    const engine = fs.readFileSync(path.join(PUBLIC, '..', 'src', 'engine.mjs'), 'utf8');
    assert.ok(engine.includes(why.replace('Claude', '${toolName(tool)}')), 'the words of the refusal');
    const app = read('app.js');
    const render = app.match(/function renderPay[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(render, /r\.disabled = /);
    assert.match(app.match(/async function setPay[\s\S]*?\n}\n/)?.[0] ?? '', /onError: \(\) => \{ if \(inPanel\)/);
  });

  test('problemOver: an error that told a sign-in problem goes when that problem is over, no other one does', () => {
    const at = (claudeProblem) => ({ claudeProblem });
    assert.equal(problemOver('Why.', at('Why.'), at(null)), true);
    assert.equal(problemOver('Why.', at('Why.'), at('Another.')), true);
    assert.equal(problemOver('Why.', at('Why.'), at('Why.')), false);
    assert.equal(problemOver('Why.', at(null), at('Why.')), false, 'the view with the problem came after the refusal');
    assert.equal(problemOver('Other.', at('Why.'), at(null)), false);
    assert.equal(problemOver(null, at(null), at('Why.')), false);
    assert.equal(problemOver('Why.', null, at(null)), false);
    const ai = (problem) => ({ claudeProblem: null, ai: { problem } });
    assert.deepEqual([problemOver('Why.', ai('Why.'), ai(null)), problemOver('Why.', ai('Why.'), ai('Why.'))], [true, false], 'ChatGPT\'s too');
    assert.match(read('app.js').match(/function receiveView[\s\S]*?\n}\n/)?.[0] ?? '', /if \(problemOver\(localError, view, next\)\) localError = null;/);
  });

  test('while my prompt waits for the sign-in check the page says so and offers Stop, and a stopped one is no error', () => {
    assert.equal(phaseText('sign-in'), 'Checking your Claude sign-in…');
    const app = read('app.js');
    assert.match(app, /work\.stop\.hidden = onWay \? onItsWay\.phase !== 'sign-in' : !stopShown\(view, Boolean\(state\)\);/);
    assert.match(app.match(/async function sendText[\s\S]*?\n}\n/)?.[0] ?? '', /const onError = \(code\) => \{ if \(code === 'stopped'\) localError = null; \};/);
  });

  test('leftoverBar: the question about a new .git, named on each button when there are several, and not said twice', () => {
    assert.equal(leftoverBar({ leftover: null, error: 'Why.' }, 'Why.'), null);
    const ask = [{ id: 'a', name: 'sub/.git', keep: true }];
    assert.deepEqual(leftoverBar({ leftover: { text: 'Why.', ask } }, 'Why.'), { text: 'Why.', said: true, rows: [{ id: 'a', name: null, of: 'sub/.git', keep: true }] });
    const two = leftoverBar({ leftover: { text: 'Why.', ask: [...ask, { id: 'b', name: 'x/.git', keep: false }] } }, 'Other.');
    assert.deepEqual([two.said, two.rows.map((r) => [r.name, r.keep])], [false, [['sub/.git', true], ['x/.git', false]]]);
  });

  test('barsOnce: no sentence is in two bars; the sign-in\'s button moves to the one that is kept', () => {
    const signIn = { ok: null, problem: 'Why.', offer: 'api' };
    assert.deepEqual(barsOnce('Why.', signIn, null, null), { offer: 'api', signIn: null, elsewhere: null, notice: null });
    assert.deepEqual(barsOnce('Other.', signIn, null, null), { offer: null, signIn: 'Why.', elsewhere: null, notice: null });
    assert.deepEqual(barsOnce(null, signIn, null, 'Wait.'), { offer: null, signIn: 'Why.', elsewhere: null, notice: 'Wait.' });
    const fine = { ok: 'Subscription active', problem: null, offer: null };
    assert.deepEqual(barsOnce('Ended.', fine, 'Ended.', null), { offer: null, signIn: null, elsewhere: null, notice: null });
    assert.deepEqual(barsOnce('Wait.', fine, 'Ended.', 'Wait.'), { offer: null, signIn: null, elsewhere: 'Ended.', notice: null });
    assert.deepEqual(barsOnce(null, fine, null, null), { offer: null, signIn: null, elsewhere: null, notice: null });
    assert.match(read('app.js').match(/function renderBars[\s\S]*?\n}\n/)?.[0] ?? '', /barsOnce\(err, \{ problem: aiShown\?\.text \?\? null, offer: aiShown \}, elsewhere, view\?\.notice\)/);
  });

  test('a session of a newer Conflab is not offered in the chat from its card either, which says why', () => {
    const view = { sessions: [{ id: 'a', newer: false }, { id: 'b', newer: true }] };
    assert.equal(newerSession(view, 'a'), null);
    assert.equal(newerSession(view, 'gone'), null);
    assert.equal(newerSession(null, 'b'), null);
    assert.equal(newerSession(view, 'b'), 'This session was made with a newer Conflab. Update Conflab to open it.');
    const card = read('app.js').match(/function openCard[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(card, /if \(turn && c\.session && !newer\) buttons\.push\([^\n]*'Open in chat'/);
  });

  test('the tick is taken back when the project no longer needs it', () => {
    assert.match(read('app.js').match(/function publicWarning[\s\S]*?\n}\n/)?.[0] ?? '', /if \(!needed\) tick\.checked = false;/);
  });

  test('the page tells Conflab when it is in view again, without showing or clearing an error', () => {
    const app = read('app.js');
    assert.match(app, /post\('\/api\/focus', \{\}, null, \{ background: true \}\)/);
    assert.match(app, /window\.addEventListener\('focus', tellFocus\);/);
    assert.match(app, /document\.addEventListener\('visibilitychange', tellFocus\);/);
  });

  test('costText: about, less than a cent, or nothing when it is not known', () => {
    assert.equal(costText(0.12), 'about $0.12');
    assert.equal(costText(1.005), 'about $1.00');
    assert.equal(costText(12.5), 'about $12.50');
    assert.equal(costText(0.01), 'about $0.01');
    assert.equal(costText(0.0099), 'less than $0.01');
    assert.equal(costText(0), 'less than $0.01');
    for (const no of [undefined, null, NaN, -1, '0.12', {}]) assert.equal(costText(no), null);
  });

  test('how Claude is paid for: the words, and an API account only after it is confirmed', () => {
    assert.deepEqual(CLAUDE_PAY_CHOICES, [['subscription', 'My Claude subscription'], ['api', 'My API account']]);
    assert.equal(API_ACCOUNT, 'Claude Code uses the API account it is signed in to on this computer. Anthropic charges that account for every prompt.');
    assert.equal(API_NO_KEY, 'Conflab does not use a key set in ANTHROPIC_API_KEY.');
    assert.equal(API_CONFIRM, 'Use my API account');
    assert.equal(API_SIGN_IN, 'claude auth login --console');
    const app = read('app.js');
    assert.match(app.match(/function confirmApiAccount[\s\S]*?\n}\n/)?.[0] ?? '', /API_ACCOUNT[\s\S]*API_NO_KEY/);
    assert.ok(app.includes("'How Claude is paid for'"));
    assert.ok(app.includes("Claude Code's estimate, not a bill"));
    assert.equal(app.match(/'\/api\/claude\/pay'/g)?.length, 1, 'one way to choose');
    const choose = app.match(/async function setPay[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(choose, /if \(pay === 'api' && !await confirmApiAccount\(\)\) return[\s\S]*post\('\/api\/claude\/pay'/);
    // No field a key could be typed into.
    const pay = app.match(/\/\/ ---- how Claude is paid for[\s\S]*?\n\/\/ ---- /)?.[0] ?? '';
    assert.ok(pay.length > 500);
    assert.deepEqual([...pay.matchAll(/type: '(\w+)'/g)].map((m) => m[1]).filter((t) => t !== 'button' && t !== 'submit'), ['radio']);
    assert.ok(!/textarea|password/.test(pay));
  });

  test('startFormWords: Start says at once that the session is being set up (H-2)', () => {
    assert.deepEqual(startFormWords(true), { button: 'Starting…', note: 'Setting up the session…' });
    assert.deepEqual(startFormWords(false), { button: 'Start', note: '' });
    assert.deepEqual(startFormWords(true, true, 'ChatGPT'), { button: 'Starting…', note: 'Checking your ChatGPT sign-in…' });
    const app = read('app.js');
    const form = app.match(/function makeStartForm[\s\S]*?\n}\n/)?.[0] ?? '';
    // A muted status line under the box, text only, set when Start is pressed and cleared in the end.
    assert.match(form, /h\('div', \{ class: 'start-note', role: 'status' \}\)/);
    assert.match(form, /showStarting\(true\)[\s\S]*await post\('\/api\/session\/start'/, 'the words change before the first request');
    assert.match(form, /finally \{[\s\S]*showStarting\(false\)/, 'and go back whatever happens');
    // ...until the one request for the session and its first prompt answers (D1, D8): no second
    // request for the prompt.
    assert.match(form, /made = await post\('\/api\/session\/start', \{ title, prompt: text, share, mine \}, go, \{\s*whole: true,/);
    assert.match(form, /finally \{\s*starting = false;\s*showStarting\(false\);\s*\}\s*if \(!made\)/);
    assert.ok(!form.includes("'/api/prompt'"), 'the first prompt rides in the start');
    assert.ok(!/setTimeout|setInterval/.test(form), 'no timer');
    // While it waits for the sign-in check, Cancel is a Stop.
    assert.match(form, /const waits = starting && view\?\.startWaits === true;/);
    assert.match(form, /if \(starting\) post\('\/api\/session\/start\/stop', \{\}, null, \{ background: true \}\);\s*else dialog\.close\(\);/);
    assert.equal(app.match(/= makeStartForm\(\)/g)?.length, 1);
    assert.match(form, /h\('textarea',/);
    assert.match(form, /dialog\.append\(el\)/);
    assert.match(app, /startForm\.el\b/);
    const css = read('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(css, /\.start-note \{[^}]*color: var\(--muted\)/);
  });

  test('firstPromptBack: a first prompt the start could not share waits in the box, and its error shows as a failed send\'s (D5)', () => {
    assert.equal(firstPromptBack({ ok: true, view: {} }, 'hello', ''), null, 'shared: nothing to do');
    assert.equal(firstPromptBack({ ok: true, view: {}, firstPrompt: { ok: true } }, 'hello', ''), null);
    const refused = { ok: true, view: {}, firstPrompt: { ok: false, code: 'claude-sign-in', message: 'Claude Code is not signed in.' } };
    assert.deepEqual(firstPromptBack(refused, 'hello', ''), { error: 'Claude Code is not signed in.', box: 'hello' });
    assert.deepEqual(firstPromptBack(refused, 'hello', '  \n'), { error: 'Claude Code is not signed in.', box: 'hello' }, 'an empty box takes it');
    assert.deepEqual(firstPromptBack(refused, 'hello', 'half written'), { error: 'Claude Code is not signed in.', box: null }, 'never over text already there');
    assert.deepEqual(firstPromptBack({ firstPrompt: { ok: false, message: 7 } }, 'x', ''), { error: 'Something unexpected went wrong in Conflab. Try again. If it stays, close Conflab and open it again.', box: 'x' });
    // The page does with it what a failed POST /api/prompt does: the error in localError, the text in the box.
    const form = read('app.js').match(/function makeStartForm[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(form, /const back = firstPromptBack\(made, text, textarea\.value\);/);
    assert.match(form, /localError = back\.error;[\s\S]*if \(back\.box !== null\) \{\n\s*textarea\.value = back\.box;/);
  });

  test('spokenWords: a command changes what the status line says once, not twice (M3)', () => {
    const working = { text: 'Claude is working…', since: '' };
    const running = { text: 'Running: npm test', since: 'since 14:05' };
    // prev: what the line said, null before the box's first draw.
    assert.equal(spokenWords(null, { text: 'Getting ready…', since: '' }), 'Getting ready…');
    assert.equal(spokenWords(null, working), 'Claude is working…', 'a box first drawn while Claude works says so');
    assert.equal(spokenWords('Claude is working…', running), 'Running: npm test', 'the time is not read out');
    assert.equal(spokenWords('Running: npm test', running), 'Running: npm test');
    // The command ended: the line is emptied. Text taken away is not read out (aria-relevant's
    // default is "additions text"), so the end is not a second announcement, and the line no
    // longer says a command runs that has ended.
    assert.equal(spokenWords('Running: npm test', working), '', 'its end empties the line');
    assert.equal(spokenWords('Running: npm test', { text: "Tobias's Claude is working…", since: '' }), '');
    assert.equal(spokenWords('', working), '', 'and it stays empty while Claude works');
    assert.equal(spokenWords('', { text: 'Running: git diff', since: '' }), 'Running: git diff', 'the next command speaks');
    assert.equal(spokenWords('Running: npm test', { text: 'Running: git diff', since: '' }), 'Running: git diff');
    const busy = 'Claude is busy. Trying again (2 of 10).';
    assert.equal(spokenWords('Running: npm test', { text: busy, since: '' }), busy);
    assert.equal(spokenWords('', { text: busy, since: '' }), busy);
    assert.equal(spokenWords('Getting ready…', working), 'Claude is working…');
    // The page: the shown words are hidden from the live line, which carries the spoken words.
    const box = read('app.js').match(/function workingBox[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(box, /const words = h\('span', \{ class: 'words', 'aria-hidden': 'true' \}\)/);
    assert.match(box, /const since = h\('span', \{ class: 'since', 'aria-hidden': 'true', hidden: true \}\)/);
    assert.match(box, /const spoken = h\('span', \{ class: 'visually-hidden' \}\)/);
    assert.match(box, /role: 'status' \}[^\n]*words, since, spoken, stop\)/);
    const work = read('app.js').match(/function renderWorking[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(work, /work\.said = spokenWords\(work\.said, says\);\n\s*setText\(work\.spoken, work\.said\);/);
    assert.match(box, /said: null/, 'nothing said before the first draw');
  });

  test('the wiring: every helper is used, from the render path, and the echo ends with its POST (M4)', () => {
    const app = read('app.js');
    const importBlock = app.match(/^import \{[\s\S]*?\} from '\.\/render\.js';\n/m)?.[0] ?? '';
    assert.ok(importBlock, 'import block found');
    const names = importBlock.replace(/^import \{|\} from[\s\S]*$/g, '').split(',').map((n) => n.trim()).filter(Boolean);
    const rest = app.replace(importBlock, '');
    for (const n of names) assert.ok(new RegExp(`\\b${n}\\b`).test(rest), `${n} is imported and used`);
    const body = (name) => app.match(new RegExp(`(?:async )?function ${name}\\b[\\s\\S]*?\\n}\\n`))?.[0] ?? '';
    // render() reaches each of them.
    const render = body('render');
    for (const call of ['renderSide()', 'renderStream()']) assert.ok(render.includes(call), `render calls ${call}`);
    assert.match(body('renderStream'), /promptOnItsWay\(echo, view\)/);
    assert.match(body('renderStream'), /renderWorking\(\)/);
    // "Sending…" goes under the bubble on its way.
    assert.match(body('buildPrompt'), /if \(item\.seq === PENDING\) msg\.append\(h\('div', \{ class: 'msg-meta' \}, SENDING_MARK\)\)/);
    const work = body('renderWorking');
    assert.match(work, /workingWords\(\{\s*phase: onWay \? onItsWay\.phase \?\? 'checking'/, 'the bubble on its way shows its phase');
    assert.match(work, /setText\(work\.words, says\.text\)/);
    assert.match(work, /setText\(work\.since, says\.since\);\s*work\.since\.hidden = !says\.since;/, '"since" is shown when there is one');
    // The echo lives no longer than its POST: dropped right after it, with no condition.
    assert.match(body('sendText'), /const ok = await post\('\/api\/prompt', \{ text \}, null, \{ session: s, onError \}\);\n\s*posting = false;\n\s*echo = null;\n/);
    // No listeners on the window for it either: two for resize, and tellFocus.
    assert.equal(app.match(/window\.addEventListener\(/g)?.length, 3, 'no new window-level listener');
    assert.ok(!/(?:document|window)\.on[a-z]+\s*=/.test(app), 'no on… handler assigned on document or window');
  });
});

// ---- follow-on: the trail marks a step as ended ------------------------------------------------

describe('a command that ended without printing (the trail\'s ended mark)', () => {
  const at = Date.parse('2026-12-17T14:05:00.000Z');
  const step = (label, extra = {}) => ({ k: 'step', label, ...extra });
  test('marked ended and printed nothing: no longer running', () => {
    assert.equal(currentStep(deepFreeze([step('Ran mkdir build', { ended: true })])), null);
    assert.deepEqual(workingWords({ mine: true, trail: [step('Ran git add -A', { ended: true })], since: at }),
      { text: 'Claude is working…', since: '' });
    assert.equal(currentStep([step('Ran mkdir build', { ended: 'yes' })])?.command, 'mkdir build', 'only true counts');
  });
  test('an entry without the mark (an older Conflab, or the shared log): the old signs', () => {
    assert.deepEqual(currentStep([step('Ran npm test')]), { label: 'Ran npm test', command: 'npm test' }, 'no result seen: running');
    assert.equal(currentStep([step('Ran npm test', { out: 'ok' })]), null);
    assert.equal(currentStep([step('Ran npm test'), { k: 'note', text: 'done' }]), null);
  });
  test('the same command twice in a row, the first ended: the second gets its own time', () => {
    const t1 = at;
    const t2 = at + 60000;
    const t3 = at + 90000;
    let clock = { label: null, since: null };
    clock = stepClock(clock, currentStep([step('Ran npm test')]), false, t1);
    assert.equal(clock.since, t1);
    clock = stepClock(clock, currentStep([step('Ran npm test', { ended: true })]), false, t2);
    assert.deepEqual(clock, { label: null, since: null }, 'ended, though it printed nothing');
    clock = stepClock(clock, currentStep([step('Ran npm test', { ended: true }), step('Ran npm test')]), false, t3);
    assert.deepEqual(clock, { label: 'Ran npm test', since: t3 });
  });
});

// ---- two AIs -----------------------------------------------------------------------------------

describe('two AIs: each person\'s own, named wherever it matters', () => {
  const idle = { state: 'idle', text: null };
  // view.ai as the plan's contract has it.
  const ai = (tool, { claude = {}, chatgpt = {}, problem = null } = {}) => ({
    tool, problem,
    claude: { found: true, ready: tool === 'claude', signIn: idle, ...claude },
    chatgpt: {
      offered: true, why: null, known: true, found: true, signedIn: true, needsSignIn: false, planUse: true, trouble: null, label: 'one@example.com',
      accounts: [{ key: 'k1', label: 'one@example.com', active: true, signedIn: true }],
      ready: tool === 'chatgpt', firstTime: false, signIn: idle, ...chatgpt,
    },
  });
  const signedIn = { signedIn: true, kind: 'subscription', onSubscription: true };
  const claude = (o = {}, view = {}) => ({ claudePay: 'subscription', signIn: signedIn, claudeProblem: null, claudeMismatch: null, ai: ai('claude', o), ...view });
  const chatgpt = (o = {}, view = {}) => ({ ...claude({}, view), ai: ai('chatgpt', o) });
  const out = { signedIn: false, planUse: false, ready: false, label: null, accounts: [] };
  const labels = (bar) => bar.actions.map((a) => a.label);

  test('whose: the writer\'s AI from the entry; anything but "chatgpt" is Claude', () => {
    assert.equal(aiOf({ tool: 'chatgpt' }), 'ChatGPT');
    for (const odd of [undefined, null, {}, { tool: 'claude' }, { tool: 'codex' }, { tool: 'ChatGPT' }, { tool: ['chatgpt'] }]) assert.equal(aiOf(odd), 'Claude');
    assert.equal(myAi(chatgpt()), 'ChatGPT');
    assert.equal(myAi(claude()), 'Claude');
    assert.equal(myAi({}), 'Claude', 'an older engine');
    const v = makeView({ me: 'karl' });
    assert.equal(replyHeader({ kind: 'reply', by: 'karl', tool: 'chatgpt' }, v), 'via your ChatGPT');
    assert.equal(replyHeader({ kind: 'reply', by: 'tobias', tool: 'chatgpt' }, v), "via Tobias's ChatGPT");
    assert.equal(replyHeader({ kind: 'reply', by: 'tobias', tool: '<b>' }, v), "via Tobias's Claude");
    assert.equal(systemLine({ kind: 'stopped', by: 'karl', tool: 'chatgpt' }, v).text, 'You stopped ChatGPT');
    assert.equal(announcement({ kind: 'reply', by: 'tobias', tool: 'chatgpt', text: 'Done.' }, v), "Reply via Tobias's ChatGPT: Done.");
  });

  test('what I chose now never renames what was written before', () => {
    const v = { ...makeView({ me: 'karl' }), ai: ai('chatgpt') };
    assert.equal(replyHeader({ kind: 'reply', by: 'karl' }, v), 'via your Claude');
  });

  test('turnAi: a turn that has no reply yet', () => {
    const items = [{ seq: 1, kind: 'reply', by: 'tobias', tool: 'chatgpt' }, { seq: 2, kind: 'reply', by: 'karl' }];
    const v = (me, extra = {}) => ({ ...makeView({ me, items, ...extra }), ai: ai('chatgpt') });
    assert.equal(turnAi(v('karl'), 'karl'), 'ChatGPT', 'mine: what I chose');
    assert.equal(turnAi(v('karl'), 'karl', { tool: 'claude' }), 'Claude', 'mine: what the run says');
    assert.equal(turnAi(v('karl'), 'tobias', { tool: 'chatgpt' }), 'ChatGPT');
    assert.equal(turnAi(v('karl'), 'tobias', {}), 'Claude', 'a snapshot that says nothing is Claude\'s');
    assert.equal(turnAi(v('karl'), 'tobias'), 'ChatGPT', 'no snapshot yet: as their last reply');
    assert.equal(turnAi(v('karl'), 'mia'), 'Claude', 'nothing known');
    // The prompt itself says it, before anything else does: a first prompt has no reply before it.
    const sent = (by, tool) => ({ session: { ...makeView({ me: 'karl' }).session, items: [...items, { seq: 3, kind: 'prompt', by, ...(tool ? { tool } : {}) }] } });
    assert.equal(turnAi({ ...v('karl'), ...sent('mia', 'chatgpt') }, 'mia'), 'ChatGPT');
    assert.equal(turnAi({ ...v('karl'), ...sent('tobias') }, 'tobias'), 'Claude', 'changed since the last reply');
    assert.equal(turnAi({ ...v('karl'), ...sent('karl') }, 'karl'), 'Claude', 'mine: not what I chose since');
  });

  test('the working box, the phases and the timing line name it', () => {
    assert.equal(phaseText('starting', 'ChatGPT'), 'Starting ChatGPT…');
    assert.equal(phaseText('sign-in', 'ChatGPT'), 'Checking your ChatGPT sign-in…');
    assert.equal(workingWords({ starting: true, ai: 'ChatGPT' }).text, 'Starting ChatGPT…');
    assert.equal(workingWords({ phase: 'starting', ai: 'ChatGPT' }).text, 'Starting ChatGPT…');
    assert.equal(workingWords({ ai: 'ChatGPT' }).text, 'ChatGPT is working…');
    assert.equal(workingWords({ mine: false, name: 'Tobias', ai: 'ChatGPT' }).text, "Tobias's ChatGPT is working…");
    assert.equal(spokenWords('Running: npm test', { text: 'ChatGPT is working…' }), '');
    assert.equal(spokenWords('Running: npm test', { text: "Tobias's ChatGPT is working…" }), '');
    assert.equal(timingsLine({ shareMs: 400, sendToFirstLineMs: 1900 }, 'ChatGPT'), 'Last prompt: shared in 0.4 s, ChatGPT started after 1.9 s');
    // My last prompt may have gone to the one I used before.
    const items = [{ seq: 1, kind: 'reply', by: 'karl' }];
    assert.equal(lastPromptAi({ ...makeView({ items }), ai: ai('chatgpt') }), 'Claude');
    assert.equal(lastPromptAi({ ...makeView({ items, running: true }), ai: ai('chatgpt') }), 'ChatGPT');
    assert.equal(lastPromptAi({ session: null, ai: ai('chatgpt') }), 'ChatGPT');
  });

  test('the panel\'s short state: ChatGPT', () => {
    const at = (o) => { const { kind, text } = aiState(chatgpt({ chatgpt: o })); return [kind, text]; };
    assert.deepEqual(at({}), ['good', 'Signed in to ChatGPT']);
    assert.deepEqual(at({ ...out }), ['bad', 'Not signed in to ChatGPT']);
    assert.deepEqual(at({ ...out, needsSignIn: true }), ['bad', 'Sign in to ChatGPT again']);
    assert.deepEqual(at({ planUse: false, ready: false }), ['bad', 'Plan use not allowed']);
    assert.deepEqual(at({ found: false, ready: false }), ['bad', 'ChatGPT app not found']);
    assert.deepEqual(at({ found: null, ready: false }), ['', 'Checking…']);
    assert.deepEqual(at({ ...out, found: null }), ['bad', 'Not signed in to ChatGPT'], 'signing in does not wait for the look');
    assert.deepEqual(at({ ...out, offered: false, why: 'Why.' }), ['bad', 'Not available here']);
    for (const state of ['waiting', 'slow']) assert.deepEqual(at({ ...out, signIn: { state, text: null } }), ['wait', 'Waiting for your sign-in']);
    assert.deepEqual(at({ ...out, signIn: { state: 'failed', text: 'Why.' } }), ['bad', 'Sign-in did not work']);
    assert.deepEqual(at({ ...out, signIn: { state: 'cancelled', text: null } }), ['bad', 'Not signed in to ChatGPT']);
    assert.deepEqual(at({ signIn: { state: 'failed', text: 'Why.' } }), ['good', 'Signed in to ChatGPT'], 'adding another account failed: this one still works');
    assert.deepEqual(at({ ...out, known: false }), ['', 'Checking…'], 'not asked yet is not signed out');
  });

  test('never green while there is a problem, and always a way on', () => {
    const at = (problem, o) => {
      const v = chatgpt({ problem, chatgpt: { ready: false, ...o } });
      const bar = aiBar(v);
      return [aiState(v).kind, aiState(v).text, bar.text, bar.actions.map((a) => [a.do, a.account, a.label])];
    };
    assert.deepEqual(at('Why.', { trouble: 'sign-in' }), ['bad', 'Sign in to ChatGPT again', 'Why.', [['sign-in', 'k1', 'Continue with ChatGPT']]]);
    assert.deepEqual(at('Why.', { trouble: 'plan' }), ['bad', 'This plan cannot be used', 'Why.', [['sign-in', 'new', 'Use another account']]]);
    const look = [['look', undefined, 'Check again']];
    assert.deepEqual(at('Why.', { trouble: 'no-answer' }), ['bad', 'ChatGPT is not ready', 'Why.', look]);
    assert.deepEqual(at('Why.', { ...out, trouble: 'no-answer' }), ['bad', 'ChatGPT is not ready', 'Why.', look], 'the key store, not the sign-in');
    assert.deepEqual(at('Why.', {}), ['bad', 'ChatGPT is not ready', 'Why.', look], 'whatever it is');
    assert.equal(planInUse(chatgpt({ problem: 'Why.' })), false);
  });

  test('the panel\'s short state: Claude, with and without an engine that knows two AIs', () => {
    for (const old of [false, true]) {
      const at = (view, o) => { const v = claude(o, view); if (old) delete v.ai; const { kind, text } = aiState(v); return [kind, text]; };
      assert.deepEqual(at({}), ['good', 'Subscription active']);
      assert.deepEqual(at({ claudePay: 'api', signIn: { signedIn: true, kind: 'api' } }), ['good', 'API account in use']);
      const on = (kind, claudeMismatch) => ({ signIn: { signedIn: true, kind }, claudeProblem: 'Why.', claudeMismatch });
      assert.deepEqual(at(on('api', 'claude-on-api')), ['bad', 'Signed in to an API account']);
      assert.deepEqual(at({ ...on('subscription', 'claude-on-subscription'), claudePay: 'api' }), ['bad', 'Signed in with a Claude subscription']);
      assert.deepEqual(at(on('unknown', 'claude-unknown')), ['bad', 'Not clear how Claude is paid for']);
      assert.deepEqual(at(on('other', null)), ['bad', 'Signed in to another provider']);
      assert.deepEqual(at({ signIn: { signedIn: false, kind: null } }), ['bad', 'Not signed in to Claude']);
      assert.deepEqual(at({ signIn: null, claudeProblem: 'Claude Code was not found.' }, { claude: { ready: false } }), ['bad', 'Claude is not ready']);
      assert.deepEqual(at({ signIn: null }, { claude: { ready: false } }), ['', old ? '' : 'Checking…']);
    }
    assert.deepEqual(aiState(claude({ claude: { found: false, ready: false } }, { signIn: null })).text, 'Claude Code not found');
    assert.deepEqual(aiState(null), { kind: '', text: '' });
  });

  test('the bar: the full sentence and what settles it; nothing when all is well', () => {
    assert.equal(aiBar(claude()), null);
    assert.equal(aiBar(chatgpt()), null);
    assert.equal(aiBar(null), null);
    assert.equal(aiBar(chatgpt({ chatgpt: { found: null, ready: false } })), null, 'still being looked for');
    assert.equal(aiBar(chatgpt({ chatgpt: { ...out, known: false } })), null, 'still being asked');
    // The engine's sentence is the one shown; the page's own only when it gives none.
    const signedOut = aiBar(chatgpt({ problem: 'You are not signed in with ChatGPT.', chatgpt: out }));
    assert.equal(signedOut.text, 'You are not signed in with ChatGPT.');
    assert.deepEqual(signedOut.actions, [{ do: 'sign-in', tool: 'chatgpt', account: 'new', label: 'Continue with ChatGPT' }]);
    assert.ok(aiBar(chatgpt({ chatgpt: out })).text);
    // Signing in again is for the account in use, never a new one.
    const again = aiBar(chatgpt({ chatgpt: { ...out, needsSignIn: true, accounts: [{ key: 'k0', label: 'zero@example.com', active: false, signedIn: true }, { key: 'k1', label: 'one@example.com', active: true, signedIn: false }] } }));
    assert.equal(again.actions[0].account, 'k1');
    assert.match(aiBar(chatgpt({ chatgpt: { planUse: false, ready: false } })).text, /may not use your ChatGPT plan/);
    const none = aiBar(chatgpt({ chatgpt: { found: false, ready: false } }));
    assert.deepEqual(labels(none), ['Get the ChatGPT app', 'Check again']);
    assert.equal(none.actions[0].url, 'https://chatgpt.com/download');
    const here = aiBar(chatgpt({ chatgpt: { ...out, offered: false, why: 'ChatGPT needs the desktop app.' } }));
    assert.equal(here.text, 'ChatGPT needs the desktop app.');
    assert.deepEqual(here.actions, [{ do: 'look', tool: 'claude', label: 'Use Claude' }], 'the only way on');
    // Ready in every way, and still a reason not to send.
    assert.equal(aiBar(chatgpt({ problem: 'Why.' })).text, 'Why.');
  });

  test('the bar: Claude, its sign-in button only where the engine has one', () => {
    const no = { signIn: { signedIn: false, kind: null } };
    const out = aiBar(claude({}, no));
    const chat = { do: 'look', tool: 'chatgpt', label: 'Use ChatGPT' };
    assert.deepEqual(out.actions, [{ do: 'sign-in', tool: 'claude', label: 'Sign in to Claude Code' }, chat]);
    assert.doesNotMatch(out.text, /terminal/, 'the button does it');
    assert.deepEqual([out.or, out.command], ['Or run this in a terminal:', 'claude auth login'], 'the second way');
    assert.equal(aiBar(claude({}, { ...no, claudePay: 'api' })).command, API_SIGN_IN);
    // Never two commands.
    assert.equal(aiBar(claude({}, { ...no, claudeProblem: 'Open a terminal and run "claude auth status".' })).command, null);
    const old = claude({}, no);
    delete old.ai;
    assert.deepEqual([aiBar(old).actions, aiBar(old).command, aiBar(old).hint], [[], null, null]);
    assert.match(aiBar(old).text, /Open a terminal, run "claude auth login"/);
    // It could not be asked: once more, or a new sign-in.
    assert.deepEqual(labels(aiBar(claude({ claude: { ready: false } }, { signIn: null, claudeProblem: 'Why.' }))), ['Sign in to Claude Code', 'Check again', 'Use ChatGPT']);
    const wrong = claude({}, { claudeProblem: 'Why.', claudeMismatch: 'claude-on-api', signIn: { signedIn: true, kind: 'api' } });
    assert.deepEqual(labels(aiBar(wrong)), ['Choose My API account', 'Sign in to Claude Code']);
    delete wrong.ai;
    assert.deepEqual(aiBar(wrong).actions, [{ do: 'pay', offer: 'api', label: 'Choose My API account' }]);
    assert.deepEqual(labels(aiBar(claude({ claude: { found: false, ready: false } }, { signIn: null }))), ['Install Claude Code', 'Check again', 'Use ChatGPT']);
    // Someone who has only ChatGPT is told, where it can be chosen.
    for (const [o, view] of [[{ claude: { found: false, ready: false } }, { signIn: null }], [{}, no]]) {
      assert.equal(aiBar(claude(o, view)).hint, 'You can also use ChatGPT: choose it under "Your AI".');
      const terminal = aiBar(claude({ ...o, chatgpt: { offered: false, why: 'Why.' } }, view));
      assert.deepEqual([terminal.hint, terminal.actions.some((a) => a.tool === 'chatgpt')], [null, false]);
    }
    assert.equal(aiBar(wrong).hint, null, 'signed in, only not as chosen');
    // A turn ended from another Conflab has its own line.
    assert.equal(aiBar(claude({ problem: 'Ended elsewhere.' }, { claudeProblem: 'Ended elsewhere.', problemFrom: 'elsewhere' })), null);
  });

  test('the bar while signing in: what to do, Cancel, and Claude\'s command once it is slow or failed', () => {
    const at = (tool, state, text = null, view = {}) => (tool === 'claude'
      ? aiBar(claude({ claude: { ready: false, signIn: { state, text } } }, { signIn: { signedIn: false, kind: null }, ...view }))
      : aiBar(chatgpt({ chatgpt: { ...out, signIn: { state, text } } }, view)));
    for (const tool of ['claude', 'chatgpt']) {
      const waiting = at(tool, 'waiting');
      assert.match(waiting.text, /in your browser/);
      assert.equal(waiting.kind, 'notice');
      assert.equal(waiting.command, null);
      assert.deepEqual(waiting.actions, [{ do: 'cancel', tool, label: 'Cancel' }]);
      assert.deepEqual(labels(at(tool, 'slow')), ['Cancel']);
      assert.equal(at(tool, 'failed', 'Why.').text, 'Why.');
      assert.equal(at(tool, 'failed').kind, 'error');
      assert.equal(at(tool, 'failed').actions[0].do, 'sign-in');
      assert.equal(at(tool, 'cancelled').actions[0].do, 'sign-in');
      // An address on its way through the sign-in is not for the page.
      assert.ok(!at(tool, 'waiting', 'Open https://auth.example.com/x?code=SECRET').text.includes('SECRET'));
      assert.ok(!at(tool, 'failed', 'http://127.0.0.1:1/#SECRET').text.includes('SECRET'));
    }
    for (const state of ['slow', 'failed']) {
      assert.equal(at('claude', state).command, 'claude auth login');
      assert.equal(at('claude', state, null, { claudePay: 'api' }).command, API_SIGN_IN);
      assert.match(at('claude', state).or, /in a terminal/);
      assert.deepEqual([at('chatgpt', state).command, at('chatgpt', state).or], [null, null]);
    }
    // Another account, added while this one works: a failure can be closed.
    assert.equal(aiBar(chatgpt({ chatgpt: { signIn: { state: 'waiting', text: null } } })).actions[0].do, 'cancel');
    assert.equal(aiBar(chatgpt({ chatgpt: { signIn: { state: 'failed', text: 'Why.' } } })).closable, true);
    assert.equal(at('chatgpt', 'failed').closable, false);
    assert.equal(aiBar(chatgpt({ chatgpt: { signIn: { state: 'cancelled', text: null } } })), null);
    // The other tool's sign-in is not this one's news.
    assert.equal(aiBar(claude({ chatgpt: { signIn: { state: 'failed', text: 'Why.' } } })), null);
  });

  test('signOutNote: the engine\'s sentence, beside a link to ChatGPT\'s settings', () => {
    const note = 'OpenAI did not confirm it.';
    assert.equal(signOutNote(chatgpt({ chatgpt: { ...out, signOutNote: note } })), note);
    for (const none of [null, undefined, '', 7, ['x']]) assert.equal(signOutNote(chatgpt({ chatgpt: { ...out, signOutNote: none } })), null);
    assert.equal(signOutNote(claude({ chatgpt: { ...out, signOutNote: note } })), note, 'also once Claude is my AI');
    assert.equal(signOutNote(claude()), null);
    assert.equal(signOutNote({}), null, 'an older engine');
    assert.equal(CHATGPT_SETTINGS_URL, 'https://chatgpt.com/settings');
    assert.ok(read('app.js').includes("'Open ChatGPT settings'"));
    assert.match(read('app.js'), /askAi\('\/api\/ai\/sign-out\/note', \{\}\) \}, 'Got it'/);
  });

  test('the command is the second way: it comes after the buttons, in the bars and in the panel', () => {
    const app = read('app.js');
    const inOrder = (part, ...words) => words.reduce((at, w) => { const i = part.indexOf(w, at); assert.ok(i >= 0, w); return i; }, 0);
    inOrder(app.match(/redrawAi\(aiAct, bar[\s\S]*?\n\n/)?.[0] ?? '', 'aiButtons(', 'commandOf(bar)');
    inOrder(app.match(/function aiBarEl[\s\S]*?\n}\n/)?.[0] ?? '', 'hintOf(bar)', 'aiButtons(', 'commandEl(bar)');
    inOrder(app.match(/  if \(err\) \{[\s\S]*?\n  }\n/)?.[0] ?? '', 'hintOf(once.offer)', 'aiButtons(', 'commandEl(once.offer)');
  });

  test('aiSaid: the bar is read out when it comes or changes, not at every update', () => {
    const bar = aiBar(chatgpt({ chatgpt: out }));
    let said = '';
    const next = (...args) => { const r = aiSaid(said, ...args); ({ said } = r); return r.text; };
    assert.equal(next(null, null), null);
    assert.equal(next(bar, null), bar.text);
    assert.equal(next(bar, null), null, 'as before');
    assert.equal(next({ ...bar, text: 'Other.' }, null), 'Other.');
    assert.equal(next(null, null), '', 'gone');
    // A refused prompt says the same in an alert; putting that away brings the bar back.
    assert.equal(next(bar, bar.text), null);
    assert.equal(next(bar, null), null);
    assert.match(read('index.html'), /id="ai-said" role="status"/);
  });

  test('the plan notice takes no focus from a field in use', () => {
    const notice = read('app.js').match(/function renderPlanNotice[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(notice, /if \(!isTyping\(\)\) \{ planNotice\.showModal\(\); return; \}/);
    assert.doesNotMatch(notice, /\.show\(\)/, 'show() moves the focus');
  });

  test('PLAN_OFFER names no plan, and a link leads to the page that does', () => {
    assert.match(PLAN_OFFER, /paid ChatGPT plan/);
    assert.doesNotMatch(PLAN_OFFER, /Plus|Pro\b|Free|Go\b/);
    assert.match(PLANS_URL, /^https:\/\/help\.openai\.com\/en\/articles\/20001542-/);
  });

  test('chatgptAccounts: the one in use, and the others', () => {
    const accounts = [{ key: 'a', label: 'one@example.com', active: false, signedIn: true }, { key: 'b', label: 'one@example.com (2)', active: true, signedIn: true }];
    assert.deepEqual(chatgptAccounts(chatgpt({ chatgpt: { accounts } })), { active: accounts[1], others: [accounts[0]] });
    assert.deepEqual(chatgptAccounts(claude()), { active: null, others: [] }, 'Claude is chosen: nothing of ChatGPT\'s');
    assert.deepEqual(chatgptAccounts({}), { active: null, others: [] });
    assert.deepEqual(chatgptAccounts(chatgpt({ chatgpt: { ...out, offered: false } })), { active: null, others: [] });
  });

  test('chatgptKept: a sign-in that is still stored where ChatGPT cannot be used, only to be ended', () => {
    const never = { ...out, offered: false, why: 'Why.', kept: true };
    const accounts = [{ key: 'a', label: 'one@example.com', active: true, signedIn: true }, { key: 'b', label: 'two@example.com', active: false, signedIn: true }];
    for (const mine of [claude, chatgpt]) {
      assert.equal(chatgptKept(mine({ chatgpt: { ...never, accounts } })), 'one@example.com, two@example.com');
      assert.equal(chatgptKept(mine({ chatgpt: never })), '', 'it could not be read');
      assert.equal(chatgptKept(mine({ chatgpt: { ...never, kept: false } })), null);
    }
    for (const none of [claude(), chatgpt(), {}, null]) assert.equal(chatgptKept(none), null);
  });

  test('on Windows: the check first, with one button; then a no with the result to copy, or a pass', () => {
    const at = (check, more = {}) => chatgpt({ problem: 'The engine\'s own words.', chatgpt: { ...out, offered: false, why: 'Why.', check: { state: 'needed', step: null, why: null, result: null, ...check }, ...more } });
    const first = aiBar(at({}));
    assert.deepEqual(first.actions, [{ do: 'check', label: 'Check this computer' }]);
    assert.match(first.text, /Your virus scanner may report it\. On a computer that your employer looks after, ask them first\.$/, 'before the click');
    assert.match(first.text, /in folders of its own, whether Windows keeps ChatGPT inside a project.*Nothing is sent to OpenAI/);
    assert.deepEqual([first.kind, aiState(at({})).text], ['notice', 'Not checked yet']);
    const running = aiBar(at({ state: 'running', step: 'Try 3 of 47' }));
    assert.deepEqual([running.actions, running.hint, aiState(at({ state: 'running' })).kind], [[], 'Try 3 of 47', 'wait']);
    const no = at({ state: 'no', why: 'Windows did not stop it.', result: 'NO' });
    assert.deepEqual([aiBar(no).text, labels(aiBar(no)), checkResult(no)], ['Windows did not stop it.', ['Copy the result', 'Check again', 'Use Claude'], 'NO']);
    // Without Codex there is nothing to check: what to install, and where.
    const none = aiBar(at({}, { found: false }));
    assert.match(none.actions[0].url, /^https:\/\/learn\.chatgpt\.com\//);
    assert.match(none.text, /Install Codex as OpenAI's page says/);
    // Passed: everything as anywhere, with one line more.
    const passed = chatgpt({ chatgpt: { check: { state: 'passed', result: 'PASSED' } } });
    assert.deepEqual([aiBar(passed), aiState(passed).kind, checkResult(passed)], [null, 'good', 'PASSED']);
    assert.equal(chatgptTrial(passed), 'Being tried out on Windows: use it only in a project you can afford to lose');
    assert.deepEqual([at({}), claude({ chatgpt: { check: { state: 'needed' } } }), chatgpt(), claude(), {}].map(chatgptTrial), ['Being tried out on Windows', 'ChatGPT: being tried out on Windows', '', '', '']);
  });

  test('plan use: said while prompts use the plan, and where the limit of it is hit', () => {
    assert.equal(planInUse(chatgpt()), true);
    assert.equal(planInUse(claude()), false);
    assert.equal(planInUse({}), false);
    assert.equal(planInUse(chatgpt({ chatgpt: out })), false);
    assert.equal(planInUse(chatgpt({ chatgpt: { planUse: false } })), false);
    const codex = fs.readFileSync(path.join(PUBLIC, '..', 'src', 'codex.mjs'), 'utf8');
    const said = codex.match(/error: '(ChatGPT takes no more prompts[^']*)'/)?.[1];
    assert.ok(said, 'the sentence src/codex.mjs gives for a limit');
    const v = makeView({ me: 'karl' });
    assert.equal(hitPlanLimit({ kind: 'reply', by: 'karl', tool: 'chatgpt', error: said }, v), true);
    assert.equal(hitPlanLimit({ kind: 'reply', by: 'tobias', tool: 'chatgpt', error: said }, v), false, 'their plan, not mine');
    assert.equal(hitPlanLimit({ kind: 'reply', by: 'karl', error: said }, v), false);
    assert.equal(hitPlanLimit({ kind: 'reply', by: 'karl', tool: 'chatgpt', error: 'It crashed.' }, v), false);
    assert.equal(hitPlanLimit({ kind: 'reply', by: 'karl', tool: 'chatgpt' }, v), false);
  });

  test('modelOptions: the chosen tool\'s own list, its default first', () => {
    assert.deepEqual(modelOptions({}).map(([id]) => id), ['', 'opus', 'sonnet', 'haiku', 'fable'], 'an older engine');
    assert.equal(modelOptions({})[0][1], 'Default (your Claude Code setting)');
    const models = [{ id: 'm1', name: 'Model One' }, { id: 'm2', name: '' }, { id: 7 }, null];
    assert.deepEqual(modelOptions({ ...chatgpt(), models }), [['', 'Default'], ['m1', 'Model One'], ['m2', 'm2']]);
    assert.deepEqual(modelOptions({ ...chatgpt(), models: [] }), [['', 'Default']], 'not listed yet: never Claude\'s');
    assert.deepEqual(modelOptions({ ...chatgpt(), models: [], model: 'm9' }), [['', 'Default'], ['m9', 'm9']], 'the choice stays in sight');
    assert.deepEqual(modelOptions({ ...claude(), models: [{ id: 'opus', name: 'Opus' }] }), [['', 'Default (your Claude Code setting)'], ['opus', 'Opus']]);
  });

  test('no test touches the clipboard of the person at this computer', () => {
    const root = path.join(PUBLIC, '..');
    const files = ['test', 'desktop/test'].flatMap((d) => fs.readdirSync(path.join(root, d), { recursive: true }).map((f) => path.join(root, d, f)).filter((f) => f.endsWith('.mjs')));
    const real = ['pb' + 'copy', 'pb' + 'paste', 'Set-Clip' + 'board', 'clip' + '.exe', 'xc' + 'lip', 'navigator.clip' + 'board', "execCommand('" + 'copy'];
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8');
      assert.deepEqual(real.filter((w) => text.includes(w)), [], f);
      // A click on Copy in the app: only with a stand-in put in its place before.
      if (/name: 'Copy[^']*' \}\)\.click/.test(text)) assert.match(text, /clipboard\.writeText = async/, f);
    }
  });

  test('the words OpenAI asks for, as text: no logo', () => {
    assert.deepEqual(AI_CHOICES, [['claude', 'Claude'], ['chatgpt', 'ChatGPT']]);
    assert.equal(PLAN_NOTICE.title, "You're using your ChatGPT plan");
    assert.equal(USAGE_URL, 'https://chatgpt.com/settings/usage');
    const app = read('app.js');
    for (const words of ["'Got it'", "'Manage usage'", "'Using ChatGPT plan'", "'Use another account'", "'Sign out'", "'Your AI'"]) assert.ok(app.includes(words), words);
    assert.ok(!/Codex/.test(app), 'Codex is named only where it must be installed (render.js)');
    assert.equal(read('render.js').split('\n').filter((l) => /'.*Codex.*'/.test(l)).every((l) => /^ {2}(?:app|codex): |Get Codex from OpenAI/.test(l)), true);
  });

  test('the page: one way to each route, and no field a key or code could be typed into', () => {
    const app = read('app.js');
    for (const route of ['/api/ai', '/api/ai/check', '/api/ai/sign-in', '/api/ai/sign-in/cancel', '/api/ai/sign-out', '/api/ai/sign-out/note', '/api/ai/first-time']) {
      assert.equal(app.split(`'${route}'`).length, 2, route);
    }
    const part = app.match(/\/\/ ---- which AI[\s\S]*?\n\/\/ ---- /)?.[0] ?? '';
    assert.ok(part.length > 1000);
    assert.deepEqual([...part.matchAll(/type: '(\w+)'/g)].map((m) => m[1]).filter((t) => t !== 'button'), ['radio']);
    assert.ok(!/textarea|password|h\('input', \{ type: 'text'/.test(part));
  });

  test('a sign-in problem is told in full once: the panel\'s buttons show only where the bar does not', () => {
    const css = read('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(css, /\n\.ai-act \{ display: none; \}/);
    assert.match(css, /\n\.panel \.ai-act \{[^}]*display: grid/);
    const side = read('app.js').match(/function renderSide[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.ok(!side.includes('problem'), 'the sentence is the bar\'s');
  });

  test('the welcome page: the AI not set up here is optional, never in the way of "ready"', () => {
    const file = (name) => fs.readFileSync(path.join(PUBLIC, '..', 'desktop', 'welcome', name), 'utf8');
    const js = file('welcome.js');
    const checks = js.slice(js.indexOf('function showChecks'), js.indexOf('\n}\n', js.indexOf('function showChecks')));
    assert.match(checks, /lines\.every\(\(line\) => line\.ok !== false\)/);
    assert.match(checks, /'This computer is ready'\), \.\.\.lines\.filter\(\(line\) => line\.ok === null\)/, 'and it stays in sight');
    assert.match(js, /if \(ok === null\) return row\('skipped', text, \.\.\.\(fix\?\.url \? \[installButton\(id\)\] : \[\]\)\);/);
    assert.match(file('index.html'), /each with your own Claude or ChatGPT account\./);
  });

  test('that nobody at OpenAI or Anthropic makes Conflab stands in the README, in the first window and under the choice of the AI', () => {
    const said = 'Conflab is an independent project. It is not made or endorsed by OpenAI or Anthropic.';
    const file = (...name) => fs.readFileSync(path.join(PUBLIC, '..', ...name), 'utf8');
    for (const name of [['README.md'], ['desktop', 'welcome', 'index.html'], ['public', 'app.js']]) assert.equal(file(...name).split(said).length, 2, name.join('/'));
    // In the slot that the list on the left and, on a narrow screen, the Account panel show.
    assert.match(file('public', 'app.js'), /els\.modelSlot\.replaceChildren\(aiEl, modelEl, payEl, independentEl\)/);
  });
});
