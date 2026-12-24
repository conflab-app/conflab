import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pendingRequests, hasUnansweredPrompt, unansweredPrompt, join, prompt, reply, stopped, pass,
  request, cancelRequest, decline, takeover, advance, outside, outsideEntry, addDecisions, changeDecision,
} from '../src/rules.mjs';

const T0 = '2026-12-10T10:00:00.000Z';
const NOW = new Date('2026-12-10T10:05:00.000Z');
const AT = NOW.toISOString();

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

// A frozen snapshot: karl holds stint 3; karl, ana, tobi have joined.
function snap(over = {}) {
  const s = {
    session: { version: 1, id: 'demo', title: 'Demo', codeBranch: 'conflab/demo', createdBy: 'karl', createdAt: T0 },
    state: { stint: 3, holder: 'karl', since: T0, codeCommit: 'c0', declined: [] },
    people: [
      { id: 'karl', name: 'Karl', joinedAt: T0 },
      { id: 'ana', name: 'Ana', joinedAt: '2026-12-10T10:01:00.000Z' },
      { id: 'tobi', name: 'Tobi', joinedAt: '2026-12-10T10:02:00.000Z' },
    ],
    requests: [],
    log: [],
    head: 'd0',
    ...over,
  };
  if (over.state) s.state = { stint: 3, holder: 'karl', since: T0, codeCommit: 'c0', declined: [], ...over.state };
  return deepFreeze(s);
}

const refused = (reason) => ({ ok: false, reason });

// pendingRequests

test('pendingRequests lists current-stint requests oldest first', () => {
  const s = snap({ requests: [
    { person: 'tobi', stint: 3, at: '2026-12-10T10:04:00.000Z' },
    { person: 'ana', stint: 3, at: '2026-12-10T10:03:00.000Z' },
  ] });
  assert.deepEqual(pendingRequests(s), [
    { person: 'ana', at: '2026-12-10T10:03:00.000Z' },
    { person: 'tobi', at: '2026-12-10T10:04:00.000Z' },
  ]);
});

test('pendingRequests ignores an earlier stint, a declined one and a person who has not joined', () => {
  const s = snap({
    state: { declined: [{ person: 'tobi', stint: 3 }] },
    requests: [
      { person: 'ana', stint: 2, at: '2026-12-10T10:03:00.000Z' },
      { person: 'tobi', stint: 3, at: '2026-12-10T10:04:00.000Z' },
      { person: 'zed', stint: 3, at: '2026-12-10T10:04:00.000Z' },
    ],
  });
  assert.deepEqual(pendingRequests(s), []);
});

test('pendingRequests keeps a request declined only in an earlier stint', () => {
  const s = snap({
    state: { declined: [{ person: 'ana', stint: 2 }] },
    requests: [{ person: 'ana', stint: 3, at: '2026-12-10T10:03:00.000Z' }],
  });
  assert.deepEqual(pendingRequests(s), [{ person: 'ana', at: '2026-12-10T10:03:00.000Z' }]);
});

// hasUnansweredPrompt

test('hasUnansweredPrompt', () => {
  const p = { seq: 1, kind: 'prompt', by: 'karl', text: 'hi', at: T0, stint: 3 };
  const e = (kind) => ({ seq: 2, kind, by: 'karl', at: T0 });
  assert.equal(hasUnansweredPrompt(snap({ log: [p] })), true);
  assert.equal(hasUnansweredPrompt(snap({ log: [p, e('reply')] })), false);
  assert.equal(hasUnansweredPrompt(snap({ log: [p, e('stopped')] })), false);
  assert.equal(hasUnansweredPrompt(snap({ log: [] })), false);
  assert.equal(hasUnansweredPrompt(snap({ log: [p, e('takeover')] })), false);
  assert.equal(hasUnansweredPrompt(snap({ log: [p, e('pass')] })), false);
});

test('unansweredPrompt is the prompt still waiting for its turn to end, or null', () => {
  const p = { seq: 1, kind: 'prompt', by: 'karl', text: 'hi', at: T0, stint: 3, origin: 'a1b2c3d4e5f6' };
  const e = (kind, seq = 2) => ({ seq, kind, by: 'karl', at: T0 });
  assert.deepEqual(unansweredPrompt(snap({ log: [p] })), p);
  assert.equal(unansweredPrompt(snap({ log: [p, e('reply')] })), null);
  assert.equal(unansweredPrompt(snap({ log: [p, e('stopped')] })), null);
  assert.equal(unansweredPrompt(snap({ log: [p, e('takeover')] })), null);
  assert.equal(unansweredPrompt(snap({ log: [p, e('pass')] })), null);
  assert.equal(unansweredPrompt(snap({ log: [] })), null);
  // Entries that end no turn are passed over; the newest prompt is the one waiting.
  const later = { ...p, seq: 3, text: 'again' };
  assert.deepEqual(unansweredPrompt(snap({ log: [p, e('stopped'), later, { seq: 4, kind: 'note' }] })), later);
});

// join

test('join writes the person file when absent', () => {
  const s = snap();
  assert.deepEqual(join(s, { id: 'mia', name: 'Mia' }, NOW), {
    ok: true, writes: { 'people/mia.json': { id: 'mia', name: 'Mia', joinedAt: AT } }, append: [],
  });
});

test('join with the same name again changes nothing', () => {
  assert.deepEqual(join(snap(), { id: 'ana', name: 'Ana' }, NOW), { ok: true, writes: {}, append: [] });
});

test('join refuses an id taken under another name', () => {
  assert.deepEqual(join(snap(), { id: 'ana', name: 'Anna' }, NOW), refused('id-taken'));
});

test('join throws on an invalid id rather than building a path from it', () => {
  assert.throws(() => join(snap(), { id: '../evil', name: 'Evil' }, NOW), TypeError);
});

// prompt

test('prompt by the holder appends a prompt', () => {
  assert.deepEqual(prompt(snap(), 'karl', 'Add a button', NOW), {
    ok: true, writes: {}, append: [{ kind: 'prompt', by: 'karl', text: 'Add a button', at: AT, stint: 3 }],
  });
});

test('prompt records the copy of Conflab that sent it as origin', () => {
  assert.deepEqual(prompt(snap(), 'karl', 'Add a button', NOW, '0a1b2c3d4e5f'), {
    ok: true, writes: {}, append: [{ kind: 'prompt', by: 'karl', text: 'Add a button', at: AT, stint: 3, origin: '0a1b2c3d4e5f' }],
  });
});

test('prompt leaves out an origin that is not a short lowercase id', () => {
  for (const bad of [undefined, null, '', 'ABC', 'a/b', 'x'.repeat(33), 12, {}]) {
    assert.deepEqual(prompt(snap(), 'karl', 'x', NOW, bad).append[0], { kind: 'prompt', by: 'karl', text: 'x', at: AT, stint: 3 });
  }
});

test('prompt is refused while a prompt is still waiting for its turn to end', () => {
  const waiting = { seq: 1, kind: 'prompt', by: 'karl', text: 'hi', at: T0, stint: 3 };
  assert.deepEqual(prompt(snap({ log: [waiting] }), 'karl', 'again', NOW, '0a1b2c3d4e5f'), refused('turn-running'));
  assert.equal(prompt(snap({ log: [waiting, { seq: 2, kind: 'stopped', by: 'karl', at: T0 }] }), 'karl', 'again', NOW).ok, true);
  assert.deepEqual(prompt(snap({ log: [waiting] }), 'ana', 'x', NOW), refused('not-holder'), 'not-holder first');
});

test('prompt by someone else is refused', () => {
  assert.deepEqual(prompt(snap(), 'ana', 'x', NOW), refused('not-holder'));
});

// reply

const FIELDS = { text: 'Done', summary: 'Added a button', files: ['a.js'], actions: ['npm test'], denials: [], commit: 'c1', error: null };

test('reply by the holder in the same stint appends and moves codeCommit', () => {
  const r = reply(snap(), 'karl', 3, FIELDS, 'c1', NOW);
  assert.deepEqual(r, {
    ok: true,
    writes: { 'state.json': { stint: 3, holder: 'karl', since: T0, codeCommit: 'c1', declined: [] } },
    append: [{ kind: 'reply', by: 'karl', ...FIELDS, at: AT, stint: 3 }],
  });
});

test('reply refused for a non-holder or a changed stint', () => {
  assert.deepEqual(reply(snap(), 'ana', 3, FIELDS, 'c1', NOW), refused('not-holder'));
  assert.deepEqual(reply(snap(), 'karl', 2, FIELDS, 'c1', NOW), refused('stint-changed'));
});

// stopped

test('the Decisions list: an id that is none, and entries that are none, change nothing', () => {
  const clean = (t) => t;
  const at = NOW.toISOString();
  const s = { ...snap(), decisions: [1, 2].map((seq) => ({ seq, do: 'add', kind: 'decided', text: `entry ${seq}`, by: 'karl', at, entry: null, reason: null, replaces: null, tool: null, reply: null })) };
  for (const what of ['edit', 'remove', 'restore', 'admit']) {
    for (const id of [99, 0, '2', null, undefined, {}]) assert.deepEqual(changeDecision(s, 'karl', what, { id, kind: 'decided', text: 'x' }, clean, NOW), refused('no-entry'), `${what} ${id}`);
    assert.deepEqual(changeDecision(s, 'stranger', what, { id: 1, kind: 'decided', text: 'x' }, clean, NOW), refused('unknown-person'));
  }
  const typed = (text, more = {}) => ({ kind: 'decided', text, ...more });
  const many = (n) => Array.from({ length: n }, (_, i) => typed(`new entry ${i}`));
  for (const entries of [undefined, [], 'x', [null], [typed('')], [typed('x', { kind: 'maybe' })], [typed('ok'), typed(' \n')], many(41)]) {
    assert.deepEqual(addDecisions(s, 'karl', entries, clean, NOW), refused('bad-entry'), JSON.stringify(entries)?.slice(0, 60));
  }
  assert.equal(addDecisions(s, 'karl', many(40), clean, NOW).decisions.length, 40);
  assert.deepEqual(addDecisions(s, 'stranger', many(1), clean, NOW), refused('unknown-person'));
});

test('the Decisions list: adding what the same person has in force already succeeds and adds nothing', () => {
  const clean = (t) => t;
  const base = { do: 'add', kind: 'decided', by: 'karl', at: NOW.toISOString(), entry: null, reason: null, replaces: null, tool: null, reply: null };
  const s = { ...snap(), decisions: [{ ...base, seq: 1, text: 'old' }, { ...base, seq: 2, text: 'one', reason: 'why', replaces: 1 }, { ...base, seq: 3, text: 'gone' }, { ...base, do: 'remove', kind: null, text: null, entry: 3, seq: 4 }] };
  const one = { kind: 'decided', text: ' one ', reason: 'why' };
  const add = (who, ...entries) => addDecisions(s, who, entries, clean, NOW);
  assert.deepEqual(add('karl', one), { ok: true, writes: {}, append: [] });
  assert.deepEqual(add('karl', { ...one, replaces: 1 }), { ok: true, writes: {}, append: [] }, 'a second Add after a lost answer');
  assert.deepEqual(add('karl', one, { kind: 'decided', text: 'two' }).decisions.map((d) => d.text), ['two']);
  for (const other of [{ ...one, kind: 'ruled-out' }, { ...one, reason: 'else' }, { ...one, reason: null }, { ...one, text: 'gone', reason: null }, { ...one, replaces: 2 }, { ...one, text: 'old', reason: null }]) {
    assert.equal(add('karl', other).decisions.length, 1, JSON.stringify(other));
  }
  assert.equal(add('ana', one).decisions.length, 1, 'someone else');
  // The same on a full list, where it waits.
  const full = { ...snap(), decisions: Array.from({ length: 41 }, (_, i) => ({ ...base, seq: i + 1, text: `entry ${i + 1}` })) };
  const again = (text) => addDecisions(full, 'karl', [{ kind: 'decided', text }], clean, NOW);
  assert.deepEqual(again('entry 41'), { ok: true, writes: {}, append: [] });
  assert.equal(again('entry 42').decisions.length, 1);
});

test('reply: the entries of an answer are changes to the list, in the name of the person and the AI; when no more fit in this session its text has their lines', () => {
  const entries = [{ kind: 'decided', text: 'Use tabs', reason: 'short', replaces: null, same: true }, { kind: 'ruled-out', text: 'x'.repeat(300), reason: null, replaces: 2 }];
  const r = reply(snap(), 'karl', 3, { ...FIELDS, tool: 'chatgpt', decisions: entries }, 'c1', NOW);
  const mark = { do: 'add', entry: null, by: 'karl', tool: 'chatgpt', reply: null, at: NOW.toISOString() };
  assert.deepEqual(r.decisions, [
    { ...mark, kind: 'decided', text: 'Use tabs', reason: 'short', replaces: null },
    { ...mark, kind: 'ruled-out', text: `${'x'.repeat(199)}…`, reason: null, replaces: 2 },
  ]);
  assert.equal(r.append[0].text, FIELDS.text);
  assert.equal(reply(snap(), 'karl', 3, { ...FIELDS, decisions: entries }, 'c1', NOW).decisions[0].tool, 'claude');
  assert.equal('decisions' in reply(snap(), 'karl', 3, FIELDS, 'c1', NOW), false);

  const used = { ...snap(), decisions: [{ seq: 1999, do: null }] };
  const last = reply(used, 'karl', 3, { ...FIELDS, decisions: entries.slice(0, 1) }, 'c1', NOW);
  assert.equal(last.decisions.length, 1);
  const over = reply(used, 'karl', 3, { ...FIELDS, decisions: entries, whole: 'as it was written' }, 'c1', NOW);
  assert.equal('decisions' in over, false);
  assert.equal(over.append[0].text, 'as it was written');
});

test('stopped by the holder in the same stint appends and moves codeCommit', () => {
  const s = snap({ state: { declined: [{ person: 'ana', stint: 3 }] } });
  assert.deepEqual(stopped(s, 'karl', 3, 'c2', NOW), {
    ok: true,
    writes: { 'state.json': { stint: 3, holder: 'karl', since: T0, codeCommit: 'c2', declined: [{ person: 'ana', stint: 3 }] } },
    append: [{ kind: 'stopped', by: 'karl', at: AT }],
  });
});

test('stopped refused for a non-holder or a changed stint', () => {
  assert.deepEqual(stopped(snap(), 'ana', 3, 'c2', NOW), refused('not-holder'));
  assert.deepEqual(stopped(snap(), 'karl', 4, 'c2', NOW), refused('stint-changed'));
});

// advance

test('advance records the holder\'s code commit with nothing in the log', () => {
  const s = snap({ state: { declined: [{ person: 'ana', stint: 3 }] } });
  assert.deepEqual(advance(s, 'karl', 3, 'c2'), {
    ok: true,
    writes: { 'state.json': { stint: 3, holder: 'karl', since: T0, codeCommit: 'c2', declined: [{ person: 'ana', stint: 3 }] } },
    append: [],
  });
});

test('advance refused for a non-holder or a changed stint', () => {
  assert.deepEqual(advance(snap(), 'ana', 3, 'c2'), refused('not-holder'));
  assert.deepEqual(advance(snap(), 'karl', 4, 'c2'), refused('stint-changed'));
});

// pass

test('pass hands control on, bumps the stint and clears declined', () => {
  const s = snap({ state: { declined: [{ person: 'tobi', stint: 3 }] } });
  const r = pass(s, 'karl', 'ana', '  over to you  ', 'c3', NOW);
  assert.deepEqual(r, {
    ok: true,
    writes: { 'state.json': { stint: 4, holder: 'ana', since: AT, codeCommit: 'c3', declined: [] } },
    append: [{ kind: 'pass', from: 'karl', to: 'ana', note: 'over to you', at: AT }],
  });
  assert.equal(r.writes['state.json'].stint, s.state.stint + 1);
  assert.deepEqual(r.writes['state.json'].declined, []);
});

test('pass cuts the note to 500 characters and accepts no note', () => {
  const long = pass(snap(), 'karl', 'ana', ' ' + 'n'.repeat(600), 'c3', NOW);
  assert.equal(long.append[0].note, 'n'.repeat(500));
  assert.equal(pass(snap(), 'karl', 'ana', undefined, 'c3', NOW).append[0].note, '');
});

test('pass refusals', () => {
  assert.deepEqual(pass(snap(), 'ana', 'tobi', '', 'c3', NOW), refused('not-holder'));
  assert.deepEqual(pass(snap(), 'karl', 'karl', '', 'c3', NOW), refused('self'));
  assert.deepEqual(pass(snap(), 'karl', 'zed', '', 'c3', NOW), refused('unknown-person'));
});

// request

test('request writes my request for the current stint', () => {
  assert.deepEqual(request(snap(), 'ana', NOW), {
    ok: true, writes: { 'requests/ana.json': { stint: 3, at: AT } }, append: [],
  });
});

test('request refusals', () => {
  assert.deepEqual(request(snap(), 'karl', NOW), refused('already-holder'));
  assert.deepEqual(request(snap(), 'zed', NOW), refused('unknown-person'));
});

// cancelRequest

test('cancelRequest deletes my request file', () => {
  assert.deepEqual(cancelRequest(snap(), 'ana'), { ok: true, writes: { 'requests/ana.json': null }, append: [] });
});

// decline

test('decline by the holder adds the person for this stint', () => {
  const s = snap({ state: { declined: [{ person: 'tobi', stint: 3 }] } });
  assert.deepEqual(decline(s, 'karl', 'ana'), {
    ok: true,
    writes: { 'state.json': { stint: 3, holder: 'karl', since: T0, codeCommit: 'c0',
      declined: [{ person: 'tobi', stint: 3 }, { person: 'ana', stint: 3, at: null }] } },
    append: [],
  });
});

test('decline records which request it answers; a fresh request counts again', () => {
  const first = '2026-12-10T10:00:00.000Z';
  const s = snap(asked('ana', 3, first));
  const r = decline(s, 'karl', 'ana');
  assert.deepEqual(r.writes['state.json'].declined, [{ person: 'ana', stint: 3, at: first }]);
  const declinedState = { declined: [{ person: 'ana', stint: 3, at: first }] };
  // The declined request itself stays declined.
  const still = snap({ state: declinedState, ...asked('ana', 3, first) });
  assert.deepEqual(pendingRequests(still), []);
  assert.deepEqual(takeover(still, 'ana', NOW, AFTER, 'c9'), refused('declined'));
  // A new request after the decline is pending again and can take over once the wait is up.
  const again = snap({ state: declinedState, ...asked('ana', 3, '2026-12-10T10:01:00.000Z') });
  assert.deepEqual(pendingRequests(again).map((p) => p.person), ['ana']);
  assert.equal(takeover(again, 'ana', NOW, AFTER, 'c9').ok, true);
});

test('decline twice changes nothing', () => {
  const s = snap({ state: { declined: [{ person: 'ana', stint: 3 }] } });
  assert.deepEqual(decline(s, 'karl', 'ana'), { ok: true, writes: {}, append: [] });
});

test('decline by someone else is refused', () => {
  assert.deepEqual(decline(snap(), 'ana', 'tobi'), refused('not-holder'));
});

test('decline of someone who has not joined, or of an invalid id, is refused', () => {
  for (const person of ['zed', '../x', 'Ana', '', null, undefined]) {
    assert.deepEqual(decline(snap(), 'karl', person), refused('unknown-person'), String(person));
  }
});

// takeover

const AFTER = 120000;
const asked = (person, stint, at) => ({ requests: [{ person, stint, at }] });

test('takeover after the wait takes control', () => {
  const s = snap({ state: { declined: [{ person: 'tobi', stint: 3 }] }, ...asked('ana', 3, '2026-12-10T10:03:00.000Z') });
  assert.deepEqual(takeover(s, 'ana', NOW, AFTER, 'c9'), {
    ok: true,
    writes: { 'state.json': { stint: 4, holder: 'ana', since: AT, codeCommit: 'c9', declined: [] } },
    append: [{ kind: 'takeover', by: 'ana', from: 'karl', at: AT }],
  });
});

test('takeover exactly at the wait is allowed', () => {
  const s = snap(asked('ana', 3, '2026-12-10T10:03:00.000Z'));
  assert.equal(takeover(s, 'ana', new Date('2026-12-10T10:05:00.000Z'), AFTER, 'c9').ok, true);
});

test('takeover refusals', () => {
  const s = snap(asked('ana', 3, '2026-12-10T10:03:00.000Z'));
  assert.deepEqual(takeover(s, 'karl', NOW, AFTER, 'c9'), refused('already-holder'));
  assert.deepEqual(takeover(s, 'tobi', NOW, AFTER, 'c9'), refused('no-request'));
  assert.deepEqual(takeover(snap(asked('ana', 2, '2026-12-10T10:00:00.000Z')), 'ana', NOW, AFTER, 'c9'), refused('no-request'));
  const declined = snap({ state: { declined: [{ person: 'ana', stint: 3 }] }, ...asked('ana', 3, '2026-12-10T10:03:00.000Z') });
  assert.deepEqual(takeover(declined, 'ana', NOW, AFTER, 'c9'), refused('declined'));
  assert.deepEqual(takeover(snap(asked('ana', 3, '2026-12-10T10:03:00.001Z')), 'ana', NOW, AFTER, 'c9'), refused('too-soon'));
});

test('takeover with an unparsable request time is too soon', () => {
  for (const at of ['not a date', '', undefined, null, 42, {}]) {
    assert.deepEqual(takeover(snap(asked('ana', 3, at)), 'ana', NOW, AFTER, 'c9'), refused('too-soon'), String(at));
  }
});

test('takeover by someone who has not joined is refused', () => {
  const s = snap(asked('zed', 3, '2026-12-10T10:00:00.000Z'));
  assert.deepEqual(takeover(s, 'zed', NOW, AFTER, 'c9'), refused('unknown-person'));
});

// no mutation

test('the snapshot helper is deeply frozen, so no rule above mutated its argument', () => {
  const s = snap();
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.state) && Object.isFrozen(s.state.declined) && Object.isFrozen(s.people[0]));
  assert.throws(() => { 'use strict'; s.state.declined.push({}); }, TypeError);
});

test('reply and stopped keep a trail when there is one, and add nothing when there is not', () => {
  const trail = [{ k: 'note', text: 'n' }, { k: 'step', label: 'Ran ls', out: 'a' }];
  const withTrail = reply(snap(), 'karl', 3, { ...FIELDS, trail }, 'c1', NOW).append[0];
  assert.deepEqual(withTrail.trail, trail);
  assert.notEqual(withTrail.trail, trail);
  assert.equal('trail' in reply(snap(), 'karl', 3, FIELDS, 'c1', NOW).append[0], false);
  assert.equal('trail' in reply(snap(), 'karl', 3, { ...FIELDS, trail: [] }, 'c1', NOW).append[0], false);
  assert.deepEqual(stopped(snap(), 'karl', 3, 'c1', NOW, trail).append[0].trail, trail);
  assert.equal('trail' in stopped(snap(), 'karl', 3, 'c1', NOW).append[0], false);
});

test('prompt, reply and stopped name ChatGPT, and say nothing for Claude or for anything else', () => {
  const by = (tool) => [
    reply(snap(), 'karl', 3, { ...FIELDS, tool }, 'c1', NOW).append[0], stopped(snap(), 'karl', 3, 'c1', NOW, [], tool).append[0],
    prompt(snap(), 'karl', 'hi', NOW, undefined, tool).append[0],
  ];
  assert.deepEqual(by('chatgpt').map((e) => e.tool), ['chatgpt', 'chatgpt', 'chatgpt']);
  for (const tool of ['claude', undefined, 'ChatGPT', ['chatgpt'], '__proto__']) {
    assert.deepEqual(by(tool).map((e) => 'tool' in e), [false, false, false], String(tool));
  }
});

test('outside: the holder takes code that came in from outside Conflab as the session code, with one line naming who and what, never more', () => {
  const s = snap();
  const commits = { commits: [{ name: 'Robin\nWeb', subject: `Fix ${'x'.repeat(200)}` }, { name: '', subject: 'b' }], count: 7 };
  const c = outside(s, 'karl', 3, 'c1', commits, NOW);
  assert.equal(c.ok, true);
  assert.equal(c.writes['state.json'].codeCommit, 'c1');
  assert.equal(c.writes['state.json'].stint, 3, 'control does not change');
  assert.equal(c.append.length, 1);
  const [e] = c.append;
  assert.deepEqual(Object.keys(e).sort(), ['at', 'by', 'commits', 'count', 'kind']);
  assert.deepEqual([e.kind, e.by, e.at, e.count], ['outside', 'karl', AT, 7]);
  assert.equal(e.commits[0].name, 'Robin Web');
  assert.equal(Array.from(e.commits[0].subject).length, 120);
  assert.deepEqual(outside(s, 'ana', 3, 'c1', commits, NOW), refused('not-holder'));
  assert.deepEqual(outside(s, 'karl', 2, 'c1', commits, NOW), refused('stint-changed'));
  assert.deepEqual(outside(snap({ log: [{ seq: 1, kind: 'prompt', by: 'karl', text: 'x', at: T0, stint: 3 }] }), 'karl', 3, 'c1', commits, NOW), refused('turn-running'));
  assert.equal(hasUnansweredPrompt(snap({ log: [{ seq: 1, kind: 'prompt', by: 'karl', text: 'x', at: T0, stint: 3 }, { seq: 2, ...e }] })), true, 'not an end of a turn');
  const many = outsideEntry('karl', { commits: Array.from({ length: 9 }, (_, i) => ({ name: 'n', subject: String(i) })), count: 9 }, NOW);
  assert.deepEqual([many.commits.length, many.count], [5, 9]);
  assert.equal(outsideEntry('karl', { commits: [{ name: 'a', subject: 'b' }], count: 'x' }, NOW).count, 1);
  // No bidirectional controls or line separators reach the shared log.
  const odd = outsideEntry('karl', { commits: [{ name: 'Rob\u202Ein\u2066', subject: 'a\u2028b\u200f  c' }], count: 1 }, NOW);
  assert.deepEqual(odd.commits, [{ name: 'Robin', subject: 'a b c' }]);
});
