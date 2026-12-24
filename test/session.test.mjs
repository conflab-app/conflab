import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/engine.mjs';
import { filePatch, newDividerSeq, headerStatus } from '../public/render.js';
import { PAGE_SIZE, sessionPreview, cursor, changeFor, mergeSession } from '../public/session.js';

test('a repeated 40-character prefix and non-Latin titles have usable unique alternatives', () => {
  const prefix = 'a'.repeat(40);
  const taken = new Set([prefix, 'session', 'session-2']);
  const proposal = sessionPreview(prefix + ' other words', taken);
  assert.deepEqual(proposal, { id: prefix, suggestion: 'a'.repeat(38) + '-2' });
  assert.equal(sessionPreview(proposal.suggestion, taken).suggestion, null);
  assert.deepEqual(sessionPreview('新功能', taken), { id: 'session', suggestion: 'session-3' });
});

test('a single file summary counts hunk lines and keeps all metadata available', () => {
  const header = 'diff --git a/a b/a\nnew file mode 100644\n--- /dev/null\n+++ b/a\n';
  const body = '@@ -0,0 +1 @@\n+++ text\n';
  assert.deepEqual(filePatch(header + body), { summary: 'New file · 1 line added', metadata: header, body });
  assert.equal(filePatch(header + body + header + body), null);
  assert.equal(filePatch(header + body + '… the rest is too long to show.'), null);
  assert.equal(filePatch('Binary files differ'), null);
});

// Stands in for a prompt's `origin` (which copy of Conflab sent it): kept in the log, never for the page.
const HIDDEN = 'hidden-origin-5d1e7a';

function conversation(turns) {
  const engine = new Engine({ root: 'project' });
  engine.me = { id: 'writer', name: 'Writer' };
  engine.active = 'demo';
  const log = Array.from({ length: turns * 2 }, (_, i) => ({
    seq: i + 1, at: '2026-02-03T01:00:00Z', by: 'writer',
    ...(i % 2 ? { kind: 'reply', text: 'r'.repeat(2000), trail: [{ k: 'step', label: 'Build', out: 'x'.repeat(3500) }] }
      : { kind: 'prompt', text: 'p'.repeat(120), origin: HIDDEN }),
  }));
  engine.setSnapshot({
    session: { id: 'demo', title: 'Demo' }, state: { holder: 'writer', codeCommit: 'b'.repeat(40), stint: 1 },
    people: [engine.me], requests: [], log, head: 'initial',
  }, 'demo');
  return engine;
}

test('1,000 turns page back without gaps and only the new reply travels on a change', () => {
  const engine = conversation(1000);
  assert.ok(JSON.stringify(engine.snapshot).includes(HIDDEN), 'it is there to be left out');
  const first = engine.view();
  const s = first.session;
  assert.equal(s.items.length, PAGE_SIZE);
  assert.equal(s.items.at(-1).seq, 2000);
  assert.ok(JSON.stringify(first).length < 250000);
  assert.ok(!JSON.stringify(first).includes(HIDDEN));
  assert.deepEqual(changeFor(first, cursor(s)).session.items, []);
  const all = [...s.items];
  let older = s.hasOlder;
  while (older) {
    const page = engine.history(s.id, s.historyVersion, all[0].seq);
    assert.ok(page.items.length > 0 && page.items.length <= PAGE_SIZE);
    assert.ok(!JSON.stringify(page).includes(HIDDEN));
    all.unshift(...page.items);
    older = page.hasOlder;
  }
  assert.deepEqual(all.map((it) => it.seq), Array.from({ length: 2000 }, (_, i) => i + 1));
  const next = { ...engine.snapshot.log.at(-1), seq: 2001 };
  engine.setSnapshot({ ...engine.snapshot, log: [...engine.snapshot.log, next] }, 'demo');
  const updated = engine.view();
  const delta = changeFor(updated, cursor(s)).session;
  assert.deepEqual(delta.items.map((i) => i.seq), [2001]);
  assert.ok(!JSON.stringify([updated, delta]).includes(HIDDEN));
  assert.deepEqual(mergeSession(s, delta, false), updated.session);
  const expanded = mergeSession({ ...s, items: all, hasOlder: false }, delta, true);
  assert.equal(expanded.items.length, 2001);
  assert.deepEqual(mergeSession(expanded, updated.session, true), expanded, 'reconnect keeps loaded pages');
  assert.deepEqual(mergeSession(expanded, delta, true), expanded, 'duplicate POST/event delivery');
  assert.equal(mergeSession(null, delta, true), null, 'resync without a cursor');
  assert.equal(newDividerSeq({ session: { ...s, catchUp: {}, lastSeenSeq: 20 } }), null);
  assert.equal(newDividerSeq({ session: { ...expanded, catchUp: {}, lastSeenSeq: 20 } }), 21);
});

test('history rejects wrong sessions, bad cursors and rewritten data branches', () => {
  const engine = conversation(40);
  const s = engine.view().session;
  assert.throws(() => engine.history('other', s.historyVersion, 10), { code: 'session-changed' });
  assert.throws(() => engine.history(s.id, s.historyVersion, -1), { code: 'bad-input' });
  const log = [...engine.snapshot.log];
  log[0] = { ...log[0], text: 'replacement' };
  engine.setSnapshot({ ...engine.snapshot, log }, s.id);
  assert.throws(() => engine.history(s.id, s.historyVersion, 10), { code: 'session-changed' });
  const update = changeFor(engine.view(), cursor(s));
  assert.equal(update.session.afterSeq, undefined);
  assert.equal(update.session.items.length, PAGE_SIZE);
});

test('a new target invalidates a previous green check until Git verifies the folder', () => {
  const engine = conversation(1);
  engine.step = { inStep: true, files: [], head: 'a'.repeat(40) };
  assert.equal(headerStatus(engine.view()), 'Updating…');
  assert.equal(engine.view().session.canPrompt, false);
});
