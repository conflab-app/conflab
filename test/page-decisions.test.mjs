// The page in 0.4.0: two faults of 0.3.0, and the Decisions list (public/render.js, app.js, style.css).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  laneLayout, lanesScroll, DECISION_MAX, OUTSIDE_MAX, decisionsOf, decisionsCount, listNote, decisionBy, decisionWhen, changedBy, underAnswer,
  lengthNote, passFacts, outsideWords, addWords, decisionsArrived, roomNote, meanwhile,
  replacedLine, PRESS_PAUSE, pressedAgain, answerTitle, emptyWords, formRoom, wordingBefore, errorShown, dismissalOver, OUTSIDE_BUSY,
} from '../public/render.js';
import { decisionsView, entry } from './helpers/decisions-view.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');
const css = read('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
const app = read('app.js');
const fn = (name) => app.match(new RegExp(`(?:async )?function ${name}\\b[\\s\\S]*?\\n}\\n`))?.[0] ?? '';

describe('two faults of 0.3.0', () => {
  test('a request for control keeps its height beside a long conversation: "Pass to ..." can be pressed', () => {
    // The conversation is a flex column: what may shrink there goes to nothing first.
    assert.match(css, /\n\.pending \{[^}]*\bflex: none;/);
  });

  test('the Project screen opens with the last dot in view, and with as much of the sentence as fits', () => {
    const names = 196;
    const shas = Array.from({ length: 15 }, (_, i) => `s${i}`);
    const commits = Object.fromEntries(shas.map((sha, i) => [sha, { sha, at: new Date(i * 60000).toISOString() }]));
    const g = laneLayout([{ key: 'main', kind: 'main', dots: shas, earlier: 0 }], commits);
    const last = g.lanes[0].dots.at(-1).x;
    const board = names + g.width;
    const at = (width, wide = board) => lanesScroll(wide, width, names, last);
    for (const width of [560, 610, 700, 1000]) {
      const x = names + last - at(width);
      assert.ok(x > names + 14, `${width} px wide: the last dot clears the names, at ${x}`);
      assert.ok(x < width - 14, `${width} px wide: the last dot is inside, at ${x}`);
    }
    assert.equal(at(1000), board - 1000, 'with room for the whole sentence: the right end, as before');
    assert.equal(at(board + 50), 0, 'nothing to scroll');
    const compact = names + last + 26;   // narrow screens leave the sentence out
    assert.equal(at(380, compact), compact - 380, 'narrow: the right end, where the last dot is');
    assert.match(fn('renderLanes'), /els\.pvLanes\.scrollLeft = lanesScroll\(/);
  });
});

const many = (n) => Array.from({ length: n }, (_, i) => entry(i + 1));

describe('the Decisions list: what the page reads from the view', () => {
  test('no `decisions` in the view (an engine before 0.4.0, no session): nothing at all', () => {
    const before = decisionsView();
    delete before.session.decisions;
    for (const view of [null, {}, { session: null }, before]) {
      assert.equal(decisionsOf(view), null);
      assert.equal(decisionsArrived(new Set(), view), null);
      assert.deepEqual(underAnswer(1, view), []);
    }
    delete before.session.passing;
    assert.equal(passFacts(before, { id: 'alex', name: 'Alex' }), null);
  });

  test('odd entries are left out, and never break the list', () => {
    const view = decisionsView({ inForce: [entry(1), null, 'x', { text: 'no id' }, entry(2, { text: 7 })] });
    assert.deepEqual(decisionsOf(view).inForce.map((e) => e.id), [1]);
    view.session.decisions = { inForce: 'x' };
    assert.deepEqual(decisionsOf(view).inForce, []);
  });

  test('the button: the number in force', () => {
    assert.equal(decisionsCount(decisionsOf(decisionsView())), 'Decisions 0');
    assert.equal(decisionsCount(decisionsOf(decisionsView({ inForce: many(4), removed: [entry(9)] }))), 'Decisions 4');
  });

  test('nearly full, full and closed are said, with the way on', () => {
    const note = (n, more) => listNote(decisionsOf(decisionsView({ inForce: many(n), ...more })));
    assert.equal(note(34), null);
    assert.equal(note(36), 'The list is nearly full: 36 of 40.');
    assert.equal(note(40), 'The list is full: 40 of 40. Remove one to add another.');
    const unsaid = decisionsView({ inForce: many(40) });
    delete unsaid.session.decisions.full;
    assert.equal(decisionsOf(unsaid).full, true, 'counted when the view does not say it');
    assert.equal(note(40, { closed: true }), 'This list can no longer be changed in this session.');
  });

  test('who and when: a person, or a person\'s AI; me as "you"', () => {
    const view = decisionsView();
    assert.equal(decisionBy(entry(1, { by: 'alex', tool: 'chatgpt' }), view), "Alex's ChatGPT");
    assert.equal(decisionBy(entry(1, { by: 'alex' }), view), 'Alex');
    assert.equal(decisionBy(entry(1, { tool: 'claude' }), view), 'Your Claude');
    assert.equal(decisionBy(entry(1), view), 'You');
    const now = new Date(2026, 11, 22, 12, 0).getTime();
    const at = (...d) => new Date(...d).toISOString();
    assert.match(decisionWhen(at(2026, 11, 22, 9, 14), now), /^0?9[:.]14/);
    assert.equal(decisionWhen(at(2026, 11, 21, 16, 20), now), 'yesterday');
    assert.match(decisionWhen(at(2026, 10, 3, 9, 0), now), /3/);
    assert.equal(decisionWhen('nonsense', now), '');
  });

  test('who changed it since, unless that is who wrote it', () => {
    const view = decisionsView();
    assert.equal(changedBy(entry(1), view), null);
    assert.equal(changedBy(entry(1, { editedBy: 'karl' }), view), null, 'my own words, changed by me');
    assert.equal(changedBy(entry(1, { tool: 'claude', editedBy: 'karl' }), view), 'changed by you');
    assert.equal(changedBy(entry(1, { editedBy: 'sam' }), view), 'changed by Sam');
  });
});

describe('under an answer', () => {
  const by = { by: 'alex', tool: 'chatgpt', reply: 7 };
  test('its own entries only, in the order they were written, whatever became of them', () => {
    const view = decisionsView({
      inForce: [entry(5, by), entry(3, by), entry(4, { reply: 8 })], replaced: [entry(1, { ...by, replacedBy: 5 })],
      removed: [entry(2, by)], waiting: [entry(6, by)],
    });
    const rows = underAnswer(7, view);
    assert.deepEqual(rows.map((r) => [r.entry.id, r.state]), [[1, 'replaced'], [2, 'removed'], [3, 'added'], [5, 'added'], [6, 'waiting']]);
    assert.deepEqual(underAnswer(null, view), [], 'an entry a person typed has no answer');
  });

  test('Undo goes when someone else has changed the entry since, and stays when I did', () => {
    const undo = (more, me) => underAnswer(7, decisionsView({ me, inForce: [entry(1, { ...by, ...more })] }))[0].undo;
    assert.equal(undo({}), true);
    assert.equal(undo({ editedBy: 'karl' }), true);
    assert.equal(undo({ editedBy: 'sam' }), false);
    assert.equal(undo({ editedBy: 'sam' }, 'sam'), true);
  });

  test('Undo says what it did, also that an older decision counts again', () => {
    const one = (more) => underAnswer(7, decisionsView(more))[0];
    assert.equal(one({ removed: [entry(1, by)] }).says, 'Removed. It is not on the list.');
    assert.equal(one({ inForce: [entry(1, { text: 'Sort by name' })], removed: [entry(2, { ...by, replaces: 1 })] }).says,
      'Removed. It is not on the list. On the list now: Sort by name');
    assert.equal(one({ inForce: [entry(1, by)] }).says, null);
    assert.equal(one({ replaced: [entry(1, by)] }).says, 'Replaced by a later decision.');
  });

  // The view does not say whether an entry that was taken out had been on the list, or had only waited for room.
  test('what is said of an entry taken out is true of one that was never on the list too', () => {
    const rows = (more) => underAnswer(7, decisionsView(more));
    assert.equal(answerTitle(rows({ inForce: [entry(1, by)], replaced: [entry(2, by)] })), 'Added to Decisions');
    assert.equal(answerTitle(rows({ inForce: [entry(1, by)], removed: [entry(2, by)] })), 'Decisions from this answer');
    assert.equal(rows({ inForce: many(40), removed: [entry(50, by)] })[0].says,
      'Removed. It is not on the list. The list is full, so it cannot be brought back now.');
    assert.equal(rows({ inForce: many(40), removed: [entry(50, by)], closed: true })[0].says, 'Removed. It is not on the list.');
  });

  test('bring back and add wait for room; a closed list offers nothing', () => {
    const rows = (n, closed) => underAnswer(7, decisionsView({ closed, inForce: many(n), removed: [entry(50, by)], waiting: [entry(51, by)] }));
    assert.deepEqual(rows(40).map((r) => [r.back, r.admit]), [[false, false], [false, false]]);
    assert.deepEqual(rows(39).map((r) => [r.back, r.admit]), [[true, false], [false, true]]);
    assert.deepEqual(rows(39, true).map((r) => [r.back, r.admit]), [[false, false], [false, false]]);
    assert.deepEqual(underAnswer(7, decisionsView({ closed: true, inForce: [entry(1, by)] })).map((r) => [r.edit, r.undo]), [[false, false]]);
  });
});

describe('typing an entry', () => {
  test('its length in characters as people count them; said near the limit, and stops over it', () => {
    assert.equal(DECISION_MAX, 200);
    assert.deepEqual(lengthNote('short'), { over: false, text: '' });
    assert.equal(lengthNote('x'.repeat(159)).text, '');
    assert.deepEqual(lengthNote('x'.repeat(160)), { over: false, text: '160 of 200' });
    assert.deepEqual(lengthNote('🌱'.repeat(200)), { over: false, text: '200 of 200' });
    assert.deepEqual(lengthNote('x'.repeat(215)), { over: true, text: '215 of 200: too long by 15' });
    assert.deepEqual(lengthNote(`  ${'x'.repeat(200)}\n`), { over: false, text: '200 of 200' }, 'as it is sent');
  });

  test('what happened to the entry while I was changing it', () => {
    const was = entry(1, { text: 'Old words' });
    const says = (more) => meanwhile(was, decisionsView(more));
    assert.match(says({ inForce: [{ ...was, reason: 'Another reason', editedBy: 'sam' }] }), /^Sam changed this in the meantime/);
    assert.match(says({ inForce: [{ ...was, kind: 'ruled-out', editedBy: 'sam' }] }), /^Sam changed this in the meantime/);
    assert.equal(says({ inForce: [was] }), null);
    assert.equal(says({ inForce: [{ ...was, text: 'New words', editedBy: 'sam' }] }), 'Sam changed this in the meantime: “New words”. Saving puts your words in its place.');
    assert.equal(says({ removed: [was] }), 'This was removed in the meantime. Saving changes its words; it stays removed.');
    assert.equal(says({ replaced: [was] }), 'This was replaced in the meantime. Saving changes its words; it stays replaced.');
  });

  test('with "Keep the old one below" ticked it says what Replace will do', () => {
    const was = entry(1, { text: 'Old words' });
    const says = (more) => meanwhile(was, decisionsView(more), true);
    assert.equal(says({ inForce: [was] }), null);
    assert.equal(says({ removed: [was] }), 'This was removed in the meantime. Replace adds yours as a new decision; the old one stays removed.');
    assert.equal(says({ replaced: [was] }), 'This was replaced in the meantime. Replace adds yours as a new decision, beside the one that replaced it.');
    assert.equal(says({ inForce: [{ ...was, text: 'New words', editedBy: 'sam' }] }), 'Sam changed this in the meantime: “New words”. Replace puts yours on the list and keeps that one below.');
  });

  test('a form needs room when it adds one to those in force', () => {
    const was = entry(1);
    const full = decisionsView({ inForce: many(40) });
    const removed = decisionsView({ inForce: many(41).slice(1), removed: [was] });
    const why = 'The list is full: 40 of 40. Remove one to add another.';
    assert.equal(formRoom(null, full, false), why);
    assert.equal(formRoom(was, full, false), null);
    assert.equal(formRoom(was, full, true), null, 'the new one takes the place of the old one');
    assert.equal(formRoom(was, removed, true), why, 'it takes nobody\'s place');
    assert.equal(formRoom(was, removed, false), null);
    assert.match(formRoom(was, decisionsView({ inForce: [was], closed: true }), false), /no longer be changed/);
  });

  test('the wording before the last change, of an entry that was changed', () => {
    const was = entry(1);
    const before = { kind: 'ruled-out', text: 'First words', reason: 'Why' };
    assert.equal(wordingBefore(was, decisionsView({ inForce: [was] })), null);
    assert.deepEqual(wordingBefore(was, decisionsView({ inForce: [{ ...was, before }] })), before, 'as it is now, not as the form was opened');
    assert.deepEqual(wordingBefore(was, decisionsView({ removed: [{ ...was, before }] })), before);
    for (const odd of ['x', {}, { kind: 'decided' }, { kind: 'x', text: 'a' }, { kind: 'decided', text: 7 }]) {
      assert.equal(wordingBefore(was, decisionsView({ inForce: [{ ...was, before: odd }] })), null);
    }
  });
});

describe('what an entry replaced, said by Conflab itself', () => {
  const by = { by: 'alex', tool: 'chatgpt', reply: 7 };
  const old = entry(1, { by: 'karl', tool: 'claude', text: 'Dates are DD.MM.YYYY' });
  const line = (more, me = 'sam', now = entry(2, { ...by, replaces: 1 })) => replacedLine(now, decisionsView({ me, inForce: [now], replaced: [{ ...old, replacedBy: 2, ...more }] }));

  test('whose it was, as the list names people and AIs', () => {
    assert.deepEqual(line(), { by: "Karl's Claude", kind: 'decided', text: 'Dates are DD.MM.YYYY' });
    assert.equal(line({}, 'karl').by, 'your Claude');
    assert.equal(line({ tool: null }).by, 'Karl');
    assert.equal(line({ tool: null }, 'karl').by, 'you');
    assert.equal(line({ editedBy: 'alex' }).by, "Karl's Claude, changed by Alex");
    assert.equal(line({ editedBy: 'alex' }, 'alex').by, "Karl's Claude, changed by you");
    assert.equal(line({ kind: 'ruled-out' }).kind, 'ruled-out');
  });

  test('only the one directly before it; none when that is not known', () => {
    const chain = [entry(1), entry(2, { replaces: 1, text: 'The one before' })];
    const last = entry(3, { replaces: 2 });
    assert.equal(replacedLine(last, decisionsView({ inForce: [last], replaced: chain })).text, 'The one before');
    assert.equal(replacedLine(last, decisionsView({ inForce: [last] })), null);
    assert.equal(replacedLine(entry(3), decisionsView({ replaced: chain })), null);
    assert.equal(replacedLine(last, null), null);
  });

  test('under the answer, also when it was replaced itself since; not when it was taken out or waits', () => {
    const now = entry(2, { ...by, replaces: 1 });
    const row = (more) => underAnswer(7, decisionsView({ replaced: [old], ...more }))[0];
    assert.equal(row({ inForce: [now] }).replaces.text, 'Dates are DD.MM.YYYY');
    assert.equal(row({ replaced: [old, now] }).replaces.text, 'Dates are DD.MM.YYYY');
    assert.equal(row({ removed: [now] }).replaces, null);
    assert.equal(row({ waiting: [now] }).replaces, null);
  });

  test('said to a screen reader with the entry, the long ones shortened so that both are heard', () => {
    const says = (known, inForce, replaced = [old]) => decisionsArrived(new Set(known), decisionsView({ me: 'sam', inForce, replaced }));
    const now = entry(2, { ...by, text: 'Dates are YYYY-MM-DD', replaces: 1 });
    assert.equal(says([1], [now]), "Added to Decisions by Alex's ChatGPT: Dates are YYYY-MM-DD. Replaces Karl's Claude: Dates are DD.MM.YYYY");
    assert.equal(says([1], [now, entry(3)]), "2 added to Decisions. Dates are YYYY-MM-DD. Replaces Karl's Claude: Dates are DD.MM.YYYY");
    assert.match(says([1], [{ ...now, text: 'x'.repeat(200) }]), /… Replaces Karl's Claude: Dates are DD\.MM\.YYYY$/);
  });

  test('drawn as text, in the list only for one in force, cut to two lines', () => {
    assert.match(fn('drawEntry'), /place === 'in' \? replacedEl\(replacedLine\(entry, view\)\) : null/);
    assert.match(fn('drawDecided'), /replacedEl\(replaces\)/);
    assert.match(fn('drawList'), /replacedLine\(entry, view\)/, 'drawn again when the old one changes');
    assert.match(css, /\.dec-replaces \{[^}]*-webkit-line-clamp: 2;/);
  });
});

describe('one press, one change', () => {
  const press = (more = {}) => ({ id: 1, x: 100, y: 100, until: 1000, ...more });
  test('a second press on the same spot or the same entry does nothing until some time after the answer', () => {
    assert.ok(PRESS_PAUSE >= 500, 'longer than a slow double click');
    assert.equal(pressedAgain([press()], { id: null, x: 104, y: 98 }, 900), true, 'the same spot, whatever is there now');
    assert.equal(pressedAgain([press()], { id: 1, x: 0, y: 0 }, 900), true, 'the same entry: a key has no spot');
    assert.equal(pressedAgain([press()], { id: 2, x: 300, y: 100 }, 900), false, 'another entry elsewhere');
    assert.equal(pressedAgain([press()], { id: 1, x: 100, y: 100 }, 1000), false, 'later it counts');
    assert.equal(pressedAgain([], { id: 1, x: 100, y: 100 }, 900), false);
    assert.equal(pressedAgain([press({ x: NaN, y: NaN })], { id: 2, x: NaN, y: NaN }, 900), false, 'two keys pressed on two entries');
  });
  test('what is being saved is kept by session: entries are numbered anew in each', () => {
    assert.match(fn('decState'), /saving: new Map\(\)/);
    assert.doesNotMatch(app, /\nconst deciding\b/);
  });
  test('pressing on makes it wait longer: a key held down never undoes itself', () => {
    const presses = [press()];
    for (let now = 900; now < 6000; now += 100) assert.equal(pressedAgain(presses, { id: 1, x: 0, y: 0 }, now), true, String(now));
  });
});

describe('the error bar', () => {
  test('what I put away stays away; the next attempt that fails is said, with the same words too', () => {
    assert.equal(errorShown('Why.', null, null), 'Why.');
    assert.equal(errorShown('Why.', null, 'Why.'), 'Why.', 'a new attempt');
    assert.equal(errorShown('Why.', 'Why.', 'Why.'), 'Why.');
    assert.equal(errorShown(null, 'Why.', 'Why.'), null, 'the view goes on saying it');
    assert.equal(errorShown(null, 'Another.', 'Why.'), 'Another.');
    assert.equal(errorShown(null, null, null), null);
  });
  test('put away counts until the view no longer says it', () => {
    assert.equal(dismissalOver('Why.', { error: 'Why.' }, { error: 'Why.' }), false);
    assert.equal(dismissalOver('Why.', { error: 'Why.' }, { error: null }), true);
    assert.equal(dismissalOver('Why.', { error: 'Why.' }, { error: 'Another.' }), true);
    assert.equal(dismissalOver('Why.', { error: null }, { error: 'Why.' }), false, 'the same failure reaches the view after the answer');
    assert.equal(dismissalOver(null, { error: 'Why.' }, { error: null }), false);
    assert.equal(dismissalOver('Why.', null, { error: null }), false);
    assert.match(fn('receiveView'), /if \(dismissalOver\(dismissedError, view, next\)\) dismissedError = null;/);
    assert.match(fn('renderBars'), /errorShown\(localError, view\?\.error/);
  });
});

describe('what arrives is said once, for screen readers', () => {
  test('new entries of others and of the AIs, not the ones known before', () => {
    const view = decisionsView({ inForce: [entry(1), entry(2, { by: 'alex', tool: 'chatgpt', text: 'Photos in one folder' })] });
    assert.equal(decisionsArrived(new Set([1]), view), "Added to Decisions by Alex's ChatGPT: Photos in one folder");
    assert.equal(decisionsArrived(new Set([1, 2]), view), null);
    assert.equal(decisionsArrived(new Set([2]), view), 'Added to Decisions: Decision 1', 'my own');
    assert.equal(decisionsArrived(new Set(), view), '2 added to Decisions');
    assert.equal(decisionsArrived(new Set([1, 2]), decisionsView({ inForce: many(2), waiting: [entry(3, { by: 'sam' })] })), 'Not added to Decisions, the list is full: Decision 3');
  });
});

describe('passing control: what the next AI will know', () => {
  const alex = { id: 'alex', name: 'Alex' };
  const items = [{ seq: 1, kind: 'reply', by: 'alex', tool: 'chatgpt' }, { seq: 2, kind: 'prompt', by: 'karl' }, { seq: 3, kind: 'reply', by: 'karl' }];
  const facts = (passing, more = {}) => passFacts(decisionsView({ items, passing, ...more }), alex);

  test('the three facts, naming both AIs', () => {
    const f = facts({ decisions: 4, how: true, shortBefore: null });
    assert.equal(f.title, "What Alex's ChatGPT will know");
    assert.deepEqual(f.facts, [
      { text: 'All 4 decisions, in full', more: '' },
      { text: 'How your Claude got here on this turn', more: 'Its notes and steps, not what every command printed' },
      { text: 'The conversation', more: '' },
    ]);
  });

  test('one, none, no answer yet, and shortened messages', () => {
    assert.equal(facts({ decisions: 1, how: false, shortBefore: null }).facts[0].text, 'The 1 decision, in full');
    const none = facts({ decisions: 0, how: false, shortBefore: null }).facts;
    assert.deepEqual(none.map((x) => x.text), ['The conversation'], 'nothing is promised that is not there');
    const now = new Date(2026, 11, 22, 12, 0).getTime();
    const short = (...d) => passFacts(decisionsView({ passing: { decisions: 0, how: false, shortBefore: new Date(...d).toISOString() } }), alex, now).facts.at(-1).more;
    assert.match(short(2026, 11, 21, 16, 20), /^Messages before yesterday (16[:.]20|0?4[:.]20.PM) are shortened$/);
    assert.match(short(2026, 11, 22, 9, 14), /^Messages before 0?9[:.]14.* are shortened$/);
  });

  test('someone who has not prompted yet, and a turn that was not mine', () => {
    const sam = { id: 'sam', name: 'Sam' };
    const view = decisionsView({ items: items.slice(0, 1) });
    assert.equal(passFacts(view, sam).title, "What Sam's AI will know");
    assert.equal(passFacts(view, sam).facts.find((f) => f.more.startsWith('Its notes')).text, "How Alex's ChatGPT got here on its last turn");
  });
});

describe('bringing in an outside chat', () => {
  test('it says which AI reads it and whose plan pays, before anything is sent', () => {
    const paid = (more) => outsideWords(decisionsView(more)).pays;
    assert.equal(outsideWords(decisionsView()).reads, 'Your Claude picks out what was decided.');
    assert.equal(paid({}), 'It uses one prompt on your Claude subscription.');
    assert.equal(paid({ claudePay: 'api' }), 'It uses one prompt, which Anthropic charges to your API account.');
    const gpt = { ai: { tool: 'chatgpt', chatgpt: { offered: true, signedIn: true } } };
    assert.equal(outsideWords(decisionsView(gpt)).reads, 'Your ChatGPT picks out what was decided.');
    assert.equal(paid(gpt), 'It uses one prompt on your ChatGPT plan.');
    assert.equal(outsideWords(decisionsView()).sees, 'Only you and your Claude see this text. Conflab does not save or share it.');
    assert.equal(OUTSIDE_MAX, 100000);
  });

  test('where ChatGPT cannot be used, it says so and does not offer it', () => {
    const why = 'ChatGPT does not work in Conflab on Windows yet.';
    const refused = (ai) => outsideWords(decisionsView({ ai })).refused;
    assert.equal(refused({ tool: 'chatgpt', chatgpt: { offered: false, why } }), `${why} To bring in a chat, choose Claude under Your AI first.`);
    for (const ai of [null, { tool: 'claude', chatgpt: { offered: false, why } }, { tool: 'chatgpt', chatgpt: { offered: true, why: null } }]) assert.equal(refused(ai), null);
  });

  test('the button counts; no room is said in time', () => {
    assert.equal(addWords(0), 'Add decisions');
    assert.equal(addWords(1), 'Add 1 decision');
    assert.equal(addWords(2), 'Add 2 decisions');
    const room = (n, ticked) => roomNote(decisionsOf(decisionsView({ inForce: many(n) })), ticked);
    assert.equal(room(4, 5), null);
    assert.equal(room(38, 2), null);
    assert.equal(room(38, 3), 'There is room for 2 more. Untick 1, or remove one from the list first.');
    assert.equal(room(40, 1), 'The list is full: 40 of 40. Remove one to add another.');
    assert.equal(roomNote(null, 1), 'This list can no longer be changed in this session.');
  });
});

describe('nothing on the list', () => {
  test('"Nothing decided yet" only when nothing ever was', () => {
    assert.match(emptyWords(decisionsOf(decisionsView())), /^Nothing decided yet\./);
    for (const more of [{ removed: many(3) }, { replaced: many(1) }, { waiting: many(1) }]) {
      assert.equal(emptyWords(decisionsOf(decisionsView(more))), 'Nothing is on the list now.');
    }
  });
});

describe('the list in the page', () => {
  const html = read('index.html');

  test('it stands beside the conversation and its message box, hidden until the view has one', () => {
    assert.match(html, /<button type="button" class="btn btn-outline" id="dec-btn" aria-expanded="false" aria-controls="decisions" hidden>/);
    assert.match(html, /<aside class="decisions" id="decisions" aria-labelledby="dec-title" hidden><\/aside>/);
    const at = ['<div class="talk">', 'id="people"', 'id="scroller"', 'id="pending"', 'id="bar-wrap"', '<aside class="decisions"', 'id="project"'].map((s) => html.indexOf(s));
    assert.deepEqual(at, [...at].sort((a, b) => a - b), 'the conversation comes first, then the list');
    assert.ok(!at.includes(-1));
    assert.match(fn('renderDecisions'), /decBtn\.hidden = !d;[\s\S]*if \(!d\) \{/);
    assert.match(fn('render'), /renderDecisions\(\)/);
  });

  test('narrow is what narrow is everywhere: under 900 px it covers the screen as a dialog', () => {
    assert.match(app, /const decNarrow = matchMedia\('\(max-width: 899px\)'\);/);
    assert.match(fn('showList'), /decDialog\.showModal\(\)/);
  });

  test('every change goes to its own route, and its error is said where the list may cover the bars', () => {
    for (const route of ['add', 'edit', 'remove', 'restore', 'admit']) assert.ok(app.includes(`'/api/decisions/${route}'`), route);
    for (const route of ['read', 'stop']) assert.ok(app.includes(`'/api/outside/${route}'`), route);
    assert.ok(!/post\('\/api\/decisions/.test(app), 'all through decide()');
    assert.match(fn('decide'), /setText\(say, localError\);\s*localError = null;/);
  });

  test('what I type stays: a form is made once, kept by its session, and never made anew by an update', () => {
    assert.match(app, /const decLists = new Map\(\);/);
    const draw = fn('renderDecisions') + fn('drawList');
    assert.ok(!/decisionForm\(/.test(draw), 'drawing makes no form');
    assert.match(fn('drawList'), /form\?\.update\(/, 'an update only tells an open form what happened');
  });

  test('the entries under an answer are no part of the item, which is never drawn twice', () => {
    assert.ok(!fn('buildReply').includes('decided'));
    assert.match(fn('render'), /renderStream\(\);[\s\S]*renderDecisions\(\);/);
  });

  test('a paste that is too long is never cut without a word', () => {
    const dialog = fn('openOutside');
    assert.ok(dialog, 'the dialog is there');
    assert.ok(!dialog.includes('maxlength'));
    assert.match(dialog, /OUTSIDE_MAX/);
    assert.match(dialog, /step === 'choose' && !adding && found\.length && !window\.confirm\(/, 'a result that was paid for is never dropped unasked');
    assert.match(dialog, /code === 'outside-stopped'/, 'the engine\'s code after Stop: what I asked for is no error');
  });

  test('a reading from before a reload can be stopped where the page says to stop it', () => {
    const engine = fs.readFileSync(path.join(PUBLIC, '..', 'src', 'engine.mjs'), 'utf8');
    assert.ok(engine.includes(`notAllowed('${OUTSIDE_BUSY}')`), 'the engine\'s own sentence');
    assert.match(fn('openOutside'), /localError !== OUTSIDE_BUSY/);
  });

  test('pressing Add or Save leaves the focus where it is: the button is never disabled while it is saved', () => {
    const form = fn('decisionForm');
    assert.match(form, /save\.disabled = !saving && /);
    assert.match(form, /save\.setAttribute\('aria-disabled', String\(saving\)\)/);
  });

  test('on a narrow window the list covers who has control, so its heading says it', () => {
    assert.match(css, /\n\.decisions \.dec-holder \{ display: none;/, 'beside the conversation it would say it twice');
    assert.match(css, /\n\.dec-full \.decisions \.dec-holder \{ display: inline-flex; \}/);
    assert.match(css, /\n\.dec-holder \.name \{ overflow: hidden; text-overflow: ellipsis; \}/, 'a long name gives way, never "has control"');
    const draw = fn('renderDecisions');
    assert.ok(draw.indexOf('decHolder') < draw.indexOf('if (!decOpen) return;'), 'a handover changes it while the list is open');
    assert.match(draw, /iAmHolder \? 'You have control' : \[h\('span', \{ class: 'name' \}, nameOf\(holder\)\), ' has control'\]/);
  });

  test('a narrow sheet says "You have control" in full, unless two people or the plan need the room', () => {
    const narrow = '.bar-foot:is(:has(.plan-line), :has(.pass-btn + .pass-btn)) .you-pill';
    assert.ok(css.includes(`${narrow} .label, .pass-btn .label {`));
    assert.ok(css.includes(`${narrow} .label-short, .pass-btn .label-short { display: inline; }`));
  });

  test('the conversation\'s own width decides how it is drawn, not the sheet with the list', () => {
    assert.match(css, /\n\.talk \{[^}]*container: sheet \/ inline-size;/);
  });
});
