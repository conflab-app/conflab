// One colour per person for the whole project (spec B19). Pure: no I/O.
// The order is when each person first joined any session of the project, then their id, so a
// later joiner is added at the end and nobody before them moves. Colour = position modulo 3.
import { isValidId, cleanText, isIsoTime } from './ids.mjs';

export const NAME_MAX = 100;
export const PROJECT_PEOPLE_MAX = 1000;

const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// One people record as the colours read it, whichever way it was read: the active session's
// snapshot, or `git grep` of another session's people files (store.sessionPeople). One rule, so
// every computer gives a person the same place (K2): a name that is not a string counts as
// missing and the id stands in; every name is cleaned and cut to NAME_MAX; a joinedAt counts only
// when it is an ISO time as Conflab writes it. -> { id, name, joinedAt (or null) }; null for a bad id.
export function personRecord(person) {
  if (!person || !isValidId(person.id)) return null;
  const name = typeof person.name === 'string' ? cleanText(person.name, NAME_MAX) : '';
  return { id: person.id, name: name || person.id, joinedAt: isIsoTime(person.joinedAt) ? person.joinedAt : null };
}

// The active session's people as the colours use them, from its snapshot (each file parsed
// whole). A file with neither a `name` nor a `joinedAt` key is left out: the read of other
// sessions finds people files by those keys (store.sessionPeople) and never sees it.
export function snapshotPeople(people) {
  return people
    .filter((p) => p && (Object.hasOwn(p, 'name') || Object.hasOwn(p, 'joinedAt')))
    .map(personRecord)
    .filter(Boolean);
}

// sessions: Map<session id, people files as { id, name, joinedAt }[]>.
// me: { id, name } or null; when in no session, placed after everyone (this computer only).
// -> [{ id, name, firstJoined (ISO or null), colour (0 | 1 | 2, or null beyond `cap`) }]
export function projectPeople(sessions, cap = PROJECT_PEOPLE_MAX, me = null) {
  const best = new Map();   // id -> { id, name, time }
  for (const sid of [...sessions.keys()].sort(byId)) {
    for (const raw of sessions.get(sid) ?? []) {
      const person = personRecord(raw);
      if (!person) continue;
      const time = person.joinedAt === null ? null : Date.parse(person.joinedAt);
      const prev = best.get(person.id);
      // Strictly earlier only: on a tie the session first in id order keeps the name.
      if (!prev || (time !== null && (prev.time === null || time < prev.time))) {
        best.set(person.id, { id: person.id, name: person.name, time });
      }
    }
  }
  const list = [...best.values()].sort((a, b) => (a.time === null) - (b.time === null)
    || (a.time ?? 0) - (b.time ?? 0) || byId(a.id, b.id));
  if (me && isValidId(me.id) && !best.has(me.id)) {
    list.push({ id: me.id, name: cleanText(me.name, NAME_MAX) || me.id, time: null });
  }
  return list.map((p, i) => ({
    id: p.id,
    name: p.name,
    firstJoined: p.time === null ? null : new Date(p.time).toISOString(),
    colour: i < cap ? i % 3 : null,
  }));
}

export function colourMap(list) {
  return new Map(list.map((p) => [p.id, p.colour]));
}
