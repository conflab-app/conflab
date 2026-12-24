// Pure turn rules over a snapshot of the data branch. No I/O, no clock:
// `now` is always passed in. Each change returns { ok, writes, append }, with `decisions` when it
// changes the Decisions list, or { ok: false, reason }. Snapshots are never mutated.
import { toolMark, toolOf } from './ai.mjs';
import { LIMITS, cleanChange, fold, listOf } from './decisions.mjs';
import { isValidId, isValidOrigin, cleanText } from './ids.mjs';
import { SUGGEST, cleanRecord, cleanSuggestion, nextNumber, withSpot } from './suggestions.mjs';

const NOTE_MAX = 500;
const TURN_KINDS = new Set(['prompt', 'reply', 'stopped', 'takeover', 'pass']);

const refuse = (reason) => ({ ok: false, reason });
const change = (writes = {}, append = []) => ({ ok: true, writes, append });

function checkId(id) {
  if (!isValidId(id)) throw new TypeError(`invalid id: ${JSON.stringify(id)}`);
}

const isJoined = (s, id) => s.people.some((p) => p.id === id);
const requestOf = (s, person) => s.requests.find((r) => r.person === person && r.stint === s.state.stint);
// A decline answers one request: it records that request's `at`. A fresh request made
// after it (a new `at`) counts again, so a holder who declines and then walks away
// cannot block the others for the rest of the stint. An entry without `at` covers the
// whole stint.
const isDeclined = (s, person) => {
  const at = requestOf(s, person)?.at ?? null;
  return s.state.declined.some((d) => d.person === person && d.stint === s.state.stint && (d.at === undefined || d.at === at));
};

function stateWith(s, fields) {
  return { ...s.state, declined: s.state.declined.map((d) => ({ ...d })), ...fields };
}

function newStint(s, holder, now, codeCommit) {
  return { stint: s.state.stint + 1, holder, since: now.toISOString(), codeCommit, declined: [] };
}

export function pendingRequests(s) {
  return s.requests
    .filter((r) => r.stint === s.state.stint && isJoined(s, r.person) && !isDeclined(s, r.person))
    .map((r) => ({ person: r.person, at: r.at }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.person < b.person ? -1 : a.person > b.person ? 1 : 0));
}

// The prompt whose turn has not ended yet (no reply, stop, pass or takeover after it), or null.
export function unansweredPrompt(s) {
  for (let i = s.log.length - 1; i >= 0; i--) {
    if (TURN_KINDS.has(s.log[i].kind)) return s.log[i].kind === 'prompt' ? s.log[i] : null;
  }
  return null;
}

export function hasUnansweredPrompt(s) {
  return unansweredPrompt(s) !== null;
}

export function join(s, me, now) {
  checkId(me.id);
  const found = s.people.find((p) => p.id === me.id);
  if (found) return found.name === me.name ? change() : refuse('id-taken');
  return change({ [`people/${me.id}.json`]: { id: me.id, name: me.name, joinedAt: now.toISOString() } });
}

// `origin`: the copy of Conflab that sends it (local.json's `copy`), so that only that copy
// ever ends the turn on its own (Engine.syncSession). Never while a prompt is still waiting:
// two Conflabs under one name sending at the same moment get one turn, not two.
// tool: the AI it runs on (ai.mjs).
export function prompt(s, me, text, now, origin, tool = 'claude') {
  if (s.state.holder !== me) return refuse('not-holder');
  if (hasUnansweredPrompt(s)) return refuse('turn-running');
  const entry = { kind: 'prompt', by: me, text, at: now.toISOString(), stint: s.state.stint, ...toolMark(tool) };
  return change({}, [isValidOrigin(origin) ? { ...entry, origin } : entry]);
}

function endOfTurn(s, me, stint, codeCommit, entry) {
  if (s.state.holder !== me) return refuse('not-holder');
  if (s.state.stint !== stint) return refuse('stint-changed');
  return change({ 'state.json': stateWith(s, { codeCommit }) }, [entry]);
}

const withTrail = (trail) => (Array.isArray(trail) && trail.length ? { trail: trail.map((i) => ({ ...i })) } : {});

// decisions: what the AI put on the list (tool-run.readAnswer), saved with the answer. When the session has
// no room for more changes, its text is the one that still has their lines (whole).
export function reply(s, me, stint, fields, codeCommit, now) {
  const { text, summary, files, actions, denials, commit, error, trail, tool } = fields;
  const at = now.toISOString();
  const decisions = (fields.decisions ?? [])
    .map((e) => cleanChange({ ...e, do: 'add', by: me, tool: toolOf(tool), at })).filter(Boolean);
  const fit = decisions.length <= listOf(s).changesLeft;
  const end = endOfTurn(s, me, stint, codeCommit, {
    kind: 'reply', by: me, text: fit ? text : fields.whole, summary,
    files: [...(files ?? [])], actions: [...(actions ?? [])], denials: [...(denials ?? [])],
    commit, error, at, stint, ...toolMark(tool), ...withTrail(trail),
  });
  return end.ok && fit && decisions.length ? { ...end, decisions } : end;
}

// tool: the AI that was stopped (ai.mjs).
export function stopped(s, me, stint, codeCommit, now, trail = [], tool = 'claude') {
  return endOfTurn(s, me, stint, codeCommit, { kind: 'stopped', by: me, at: now.toISOString(), ...toolMark(tool), ...withTrail(trail) });
}

export function advance(s, me, stint, codeCommit) {
  if (s.state.holder !== me) return refuse('not-holder');
  if (s.state.stint !== stint) return refuse('stint-changed');
  return change({ 'state.json': stateWith(s, { codeCommit }) });
}

// The holder shares changes made by hand, after a review: one line in the conversation says who, and
// which files. It is an entry an older Conflab knows, with a file where that expects a change's first
// line; `hand` tells the two apart.
export function shareByHand(s, me, stint, codeCommit, files, now) {
  const r = advance(s, me, stint, codeCommit);
  const name = s.people.find((p) => p.id === me)?.name;
  const entry = outsideEntry(me, { commits: files.slice(0, OUTSIDE_LISTED).map((subject) => ({ name, subject })), count: files.length }, now);
  return r.ok ? { ...r, append: [{ ...entry, hand: true }] } : r;
}

// Code that came in from outside Conflab (pushed straight to the session's code branch) becomes
// the session's code: one line in the conversation says who made it and its first line, never
// what it changed. `outside`: { commits: [{ name, subject }], count } (codesync.outsideCommits).
const OUTSIDE_TEXT_MAX = 120;
const OUTSIDE_LISTED = 5;
// As cleanText: no bidirectional or control characters (line and paragraph separators too), one
// line, at most OUTSIDE_TEXT_MAX code points.
const oneLine = (v) => cleanText(String(v ?? '').replace(/[\u2028\u2029]/g, ' ').replace(/\s+/g, ' '), OUTSIDE_TEXT_MAX);

export function outsideEntry(me, outside, now) {
  const commits = (Array.isArray(outside?.commits) ? outside.commits : []).slice(0, OUTSIDE_LISTED)
    .map((c) => ({ name: oneLine(c?.name), subject: oneLine(c?.subject) }));
  const count = Number.isInteger(outside?.count) && outside.count >= commits.length ? outside.count : commits.length;
  return { kind: 'outside', by: me, commits, count, at: now.toISOString() };
}

// The holder takes code that came in from outside as the session's code (`codeCommit`), with
// that line. Not while a turn is running (its own save takes it in: Engine.saveTurn).
export function outside(s, me, stint, codeCommit, commits, now) {
  if (s.state.holder !== me) return refuse('not-holder');
  if (s.state.stint !== stint) return refuse('stint-changed');
  if (hasUnansweredPrompt(s)) return refuse('turn-running');
  return change({ 'state.json': stateWith(s, { codeCommit }) }, [outsideEntry(me, commits, now)]);
}

export function pass(s, me, to, note, codeCommit, now) {
  if (s.state.holder !== me) return refuse('not-holder');
  if (to === me) return refuse('self');
  if (!isJoined(s, to)) return refuse('unknown-person');
  return change(
    { 'state.json': newStint(s, to, now, codeCommit) },
    [{ kind: 'pass', from: me, to, note: String(note ?? '').trim().slice(0, NOTE_MAX), at: now.toISOString() }],
  );
}

export function request(s, me, now) {
  if (s.state.holder === me) return refuse('already-holder');
  if (!isJoined(s, me)) return refuse('unknown-person');
  checkId(me);
  return change({ [`requests/${me}.json`]: { stint: s.state.stint, at: now.toISOString() } });
}

export function cancelRequest(s, me) {
  checkId(me);
  return change({ [`requests/${me}.json`]: null });
}

export function decline(s, me, person) {
  if (s.state.holder !== me) return refuse('not-holder');
  if (!isValidId(person) || !isJoined(s, person)) return refuse('unknown-person');
  if (isDeclined(s, person)) return change();
  const state = stateWith(s, {});
  state.declined.push({ person, stint: s.state.stint, at: requestOf(s, person)?.at ?? null });
  return change({ 'state.json': state });
}

// ---- suggestions (suggestions.mjs) ----
// As the Decisions list: whoever has control and while an AI works.
const suggestionsOf = (s, person) => cleanRecord(s.suggestions?.find((f) => f.person === person));

// spot: where in a preview it was written (cleanSpot).
export function suggest(s, me, text, now, spot = null) {
  if (!isJoined(s, me)) return refuse('unknown-person');
  checkId(me);
  if (s.state.holder === me) return refuse('can-prompt');
  const clean = cleanSuggestion(text);
  if (!clean) return refuse('bad-suggestion');
  const { last, waiting } = suggestionsOf(s, me);
  // Pressed twice, as the answer to the first was lost.
  if (waiting.some((w) => w.text === clean)) return change();
  if (waiting.length >= SUGGEST.waiting) return refuse('many-suggestions');
  const n = nextNumber({ last, waiting });
  return change({ [`suggestions/${me}.json`]: { last: n, waiting: [...waiting, { n, text: clean, at: now.toISOString(), ...withSpot(spot) }] } });
}

// how: the person in control 'added' it to their prompt or 'dismissed' it, or whoever wrote it has
// 'withdrawn' it.
export function endSuggestion(s, me, person, n, how) {
  if (!isValidId(person) || !isJoined(s, person)) return refuse('unknown-person');
  const allowed = how === 'withdrawn' ? me === person : ['added', 'dismissed'].includes(how) && s.state.holder === me;
  if (!allowed) return refuse('not-holder');
  const { last, waiting } = suggestionsOf(s, person);
  const it = waiting.find((w) => w.n === n);
  if (!it) return refuse('no-suggestion');
  const rest = waiting.filter((w) => w !== it);
  return change({ [`suggestions/${person}.json`]: { last, waiting: rest, ended: { text: it.text, how, by: me, after: s.log.at(-1)?.seq ?? 0 } } });
}

// ---- the Decisions list ----
// Anyone in the session may change it, whoever has control and while an AI works. clean: as cleanChange's.

// entries: [{ kind, text, reason, replaces }], typed or ticked by a person. One too many in force waits.
// One that this person has in force or waiting already is not added again: they may press Add twice, when the
// answer to the first was lost.
export function addDecisions(s, me, entries, clean, now) {
  if (!isJoined(s, me)) return refuse('unknown-person');
  const list = Array.isArray(entries) && entries.length <= LIMITS.inForce ? entries : [];
  const decisions = list.map((e) => cleanChange({
    kind: e?.kind, text: e?.text, reason: e?.reason, replaces: e?.replaces, do: 'add', by: me, at: now.toISOString(),
  }, clean));
  if (!decisions.length || decisions.includes(null)) return refuse('bad-entry');
  if (decisions.some((d) => d.replaces && !entryOf(s, d.replaces))) return refuse('no-entry');
  const { inForce, waiting, changesLeft } = listOf(s);
  const isThere = (d) => [...inForce, ...waiting].some((e) => e.by === me && ['kind', 'text', 'reason'].every((k) => e[k] === d[k]) && (!d.replaces || d.replaces === e.replaces));
  const more = decisions.filter((d) => !isThere(d));
  if (!more.length) return change();
  return changesLeft < more.length ? refuse('list-closed') : { ...change(), decisions: more };
}

// The entry `id` and which part of the list it is in, or null.
function entryOf(s, id) {
  const list = listOf(s);
  for (const where of ['inForce', 'replaced', 'removed', 'waiting']) {
    const entry = list[where].find((e) => e.id === id);
    if (entry) return { entry, where };
  }
  return null;
}

// what: 'edit' (with kind, text and reason), 'remove', 'restore' or 'admit'. No change when the entry is so already.
export function changeDecision(s, me, what, { id, kind, text, reason } = {}, clean, now) {
  if (!isJoined(s, me)) return refuse('unknown-person');
  const { entry, where } = entryOf(s, id) ?? {};
  if (!entry) return refuse('no-entry');
  const made = cleanChange({ do: what, entry: id, kind, text, reason, by: me, at: now.toISOString() }, clean);
  if (!made) return refuse('bad-entry');
  if (what === 'edit' ? ['kind', 'text', 'reason'].every((k) => made[k] === entry[k]) : where === (what === 'remove' ? 'removed' : 'inForce')) return change();
  // One that was taken off meanwhile is brought back by 'restore' only.
  if (what === 'admit' && where !== 'waiting') return refuse('no-entry');
  const { last, changesLeft } = listOf(s);
  if (!changesLeft) return refuse('list-closed');
  if (['restore', 'admit'].includes(what)
    && !fold([...(s.decisions ?? []), { seq: last + 1, ...made }]).inForce.some((e) => e.id === id)) return refuse('list-full');
  return { ...change(), decisions: [made] };
}

export function takeover(s, me, now, takeoverAfterMs, codeCommit) {
  if (s.state.holder === me) return refuse('already-holder');
  if (!isJoined(s, me)) return refuse('unknown-person');
  const mine = requestOf(s, me);
  if (!mine) return refuse('no-request');
  if (isDeclined(s, me)) return refuse('declined');
  // Written this way round so an unparsable `at` (NaN) also counts as too soon.
  const waited = now.getTime() - Date.parse(mine.at);
  if (!(waited >= takeoverAfterMs)) return refuse('too-soon');
  return change(
    { 'state.json': newStint(s, me, now, codeCommit) },
    [{ kind: 'takeover', by: me, from: s.state.holder, at: now.toISOString() }],
  );
}
