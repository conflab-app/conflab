// What is worth telling someone who is not looking at Conflab: that they got control, that someone
// asks them for it or for a check, and that a check they asked for is answered. Nothing of the conversation is in it, as others may see the screen: not the session's name either,
// which is often the first line of a message. No I/O.
import { cleanText, isIsoTime } from './ids.mjs';
import { cleanChecks } from './checks.mjs';
import { pendingRequests } from './rules.mjs';

const NAME = 60;

// Others write what is read here, and whatever it is must not stop Conflab from taking in the session.
const words = (value, max) => (typeof value === 'string' ? cleanText(value, max) : '');
const asking = (s) => pendingRequests({ ...s, requests: s.requests.filter((r) => isIsoTime(r.at)) });

const checksOf = (s) => (s.checks ?? []).flatMap((f) => cleanChecks(f).items.map((c) => ({ ...c, person: f.person, key: `${f.person} ${c.n}` })));

function checkAlerts(before, after, meId, nameOf) {
  const was = new Map(checksOf(before).map((c) => [c.key, c]));
  return checksOf(after).flatMap((c) => {
    if (c.to === meId && !c.result && !was.has(c.key)) return [{ title: `${nameOf(c.person)} asked you to check something`, body: 'Open Conflab to see what.' }];
    if (c.person === meId && c.result && !was.get(c.key)?.result) return [{ title: `${nameOf(c.to)} answered your check`, body: 'Open Conflab to see the answer.' }];
    return [];
  });
}

// before, after: two copies of a session, as Engine.setSnapshot gets them. -> [{ title, body }]
export function alertsBetween(before, after, meId) {
  if (!before || before.session.id !== after.session.id || after.state.stint < before.state.stint) return [];
  const nameOf = (id) => words(after.people.find((p) => p.id === id)?.name, NAME) || words(id, NAME) || 'Someone';
  const alerts = checkAlerts(before, after, meId, nameOf);
  if (after.state.holder !== meId) return alerts;
  if (after.state.stint > before.state.stint) {
    const last = after.log.findLast((e) => e.kind === 'pass' || e.kind === 'takeover');
    if (last?.kind === 'pass' && last.to === meId) alerts.push({ title: 'You have control', body: `${nameOf(last.from)} passed it to you.` });
  }
  const known = new Set(asking(before).map((r) => `${r.person} ${r.at}`));
  for (const r of asking(after)) {
    if (!known.has(`${r.person} ${r.at}`)) alerts.push({ title: `${nameOf(r.person)} is asking for control`, body: 'You can pass it on in Conflab.' });
  }
  return alerts;
}
