// A made-up view with a Decisions list, in the form src/decisions.mjs gives it.
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const ago = (minutes) => new Date(NOW - minutes * 60000).toISOString();

export const PEOPLE = [
  { id: 'karl', name: 'Karl', colour: 0 },
  { id: 'alex', name: 'Alex', colour: 1 },
  { id: 'sam', name: 'Sam', colour: 2 },
];

export const entry = (id, more = {}) => ({
  id, kind: 'decided', text: `Decision ${id}`, reason: null, by: 'karl', tool: null, at: ago(60 - id),
  reply: null, editedBy: null, replaces: null, replacedBy: null, ...more,
});

export function decisionsView({ me = 'karl', holder = 'karl', inForce = [], replaced = [], removed = [], waiting = [], closed = false,
  passing = { decisions: inForce.length, how: true, shortBefore: null }, items = [], ai = null, ...more } = {}) {
  const people = PEOPLE.map((p) => ({ ...p, isMe: p.id === me, hasControl: p.id === holder, requesting: false }));
  return {
    rev: 1, me: { id: me, name: people.find((p) => p.id === me).name }, offline: false, ai,
    project: { name: 'garden-planner', remote: 'example/garden-planner', canWrite: true, visibility: { state: 'private' } },
    session: {
      id: 'plant-list', title: 'Plant list', codeBranch: 'conflab/plant-list', stint: 1, holder, commit: 'abc1234', people, items,
      historyVersion: 1, hasOlder: false, iAmHolder: holder === me, canPrompt: holder === me, myRequest: null, controlTaken: false,
      step: { inStep: true, reason: null, files: [] }, catchUp: null, lastSeenSeq: items.at(-1)?.seq ?? 0,
      decisions: { inForce, replaced, removed, waiting, max: 40, nearlyFull: inForce.length >= 35, full: inForce.length >= 40, closed },
      passing,
    },
    ...more,
  };
}
