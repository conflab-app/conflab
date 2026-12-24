// The page: DOM wiring only. The pure helpers live in render.js.
// Everything that came from shared data is inserted as text (textContent / createTextNode).
import { mergeSession, sessionPreview } from './session.js';
import { createPreviews } from './preview.js';
import { parseText, parseLine, plainLine, commandText } from './text.js';
import {
  initials, headerStatus, statusKind, personStatus, colourOf, layoutState, filterItems,
  itemPlacement, composerState, passTargets, flipDeltas, motionMs, replyHeader, activitySummary,
  runPosition, systemLine, newDividerSeq, cardShows, shouldMarkSeen, pendingLines, dayKey, dayLabel, bannerFor,
  isNewerView, asideNotice, asideWaiting, broughtText, announcement, sessionTitle, trailSummary, trailGapLine, stepMarks, stepLabel, notAllowed, ALLOW_URL, diffLines, filePatch, whyWords,
  reuseLines, watchAge, OVERVIEW_EVERY_MS, agoText, laneSentence, laneSpoken, laneLayout, lanesScroll, laneMove, commitColour,
  colourClassOf, laneTones, dotLabel, projectStatus, overviewShown, overviewFetch, overviewFetchKey, moreBranchesText, hiddenBranchesText, unreadableText,
  moreFilesText, cardPlacement, lanesDrawnSig,
  HISTORY_PAGE, ROW_H, graphX, graphWidth, historyRows, historyGraph, fileCountText, rowMove, historyEndText, historyEmptyText,
  historyPeople, rowLabel, historyErrorText, cardWho, graphCurve, laneCurve, rowRefs,
  turnElsewhere, stopLabel, stopShown, problemNotice, elsewhereLine,
  SENDING_MARK, promptOnItsWay, timingsLines, clockTime, currentStep, workingWords, stepClock, spokenWords,
  startFormWords, firstPromptBack, joinWords, sessionHint, newerSession,
  PUBLIC_LINE, PUBLIC_WHO, PUBLIC_AGREE, NOW_PUBLIC, publicState, TRUST_TITLE, TRUST_FACTS, takeWords, unsharedWords, ownFilesWords, withLinks,
  CLAUDE_PAY_CHOICES, API_ACCOUNT, API_NO_KEY, API_CONFIRM, API_SIGN_IN, claudeSignIn, payHeld, problemOver, barsOnce, leftoverBar, costText,
  AI_CHOICES, USAGE_URL, CHATGPT_SETTINGS_URL, signOutNote, PLAN_NOTICE, PLAN_OFFER, PLANS_URL, aiSaid, myAi, aiOf, turnAi, lastPromptAi, aiState, aiBar, chatgptAccounts, chatgptKept, chatgptTrial, checkResult, planInUse, hitPlanLimit, modelOptions,
  PRESS_PAUSE, NO_WAY_BACK, pressedAgain, answerTitle, emptyWords, formRoom, wordingBefore, errorShown, dismissalOver, OUTSIDE_BUSY,
  OUTSIDE_MAX, decisionsOf, decisionsCount, listNote, decisionBy, decisionWhen, changedBy, replacedLine, underAnswer, lengthNote, meanwhile, decisionsArrived,
  suggestionRows, suggestionAnswer, CHECK_RESULTS, checkRows, checkVersion, checkedWords, checksList, checkDraft, lostWords, inviteText, inviteQuestion, reviewUrl,
  passFacts, outsideWords, addWords, roomNote, ownFiles, keptNote, wroteKept,
} from './render.js';

const $ = (id) => document.getElementById(id);
const els = {
  main: $('main'), sessions: $('sessions'), sideStart: $('side-start'), me: $('me'), modelSlot: $('model-slot'),
  title: $('title'), remote: $('remote'), branch: $('branch'), stack: $('stack'), status: $('status'),
  layout: $('layout'), notice: $('notice'), banner: $('banner'), people: $('people'),
  scroller: $('scroller'), filterLine: $('filter-line'), catchup: $('catchup'), lanes: $('lanes'),
  stream: $('stream'), empty: $('empty'), pending: $('pending'), bar: $('bar'), welcome: $('welcome'),
  announce: $('announce'), aiSaid: $('ai-said'), publicMarks: [$('public'), $('pv-public')],
  header: $('header'), project: $('project'), projectBtn: $('project-btn'), pvHeader: $('pv-header'),
  pvRemote: $('pv-remote'), pvStatus: $('pv-status'), pvError: $('pv-error'), pvMessage: $('pv-message'),
  pvScroll: $('pv-scroll'), pvWhere: $('pv-where'), pvLanes: $('pv-lanes'), pvMore: $('pv-more'),
  pvTitle: $('pv-title'), pvStory: $('pv-story'), pvStoryError: $('pv-story-error'),
  pvPeople: $('pv-people'), pvLaneFilter: $('pv-lane-filter'), pvRows: $('pv-rows'), pvRowsEnd: $('pv-rows-end'),
};

const LAYOUT_KEY = 'conflab.layout';
const LOOK_KEY = 'conflab.look';
const TOKEN_KEY = 'conflab.token';
const SVG = 'http://www.w3.org/2000/svg';
const lookBtn = h('button', { type: 'button', class: 'look-btn' });
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- state --------------------------------------------------------------------------------
let token = null;
let view = null;
let layout = 'chat';
let filter = null;              // a person id, chat view only
let switching = false;
let sessionId = null;           // the session the page last rendered
let dividerSeq = null;          // where "New since you were away" sits, kept until dismissed
let dividerDismissed = false;
let firstRender = true;         // of this session: nothing animates in
let markedSeq = 0;
let cardOn = false;             // whether "While you were away" is up (cardShows)
let live = null;                // my run's live state, kept up to date between change events
let lostContact = null;         // null | 'lost' (Conflab may be gone) | 'closed' (refused: a new link)
let localError = null;          // the last action's error, until the next action or a dismiss
let dismissedError = null;      // the error the person closed; shown again when it fails anew
let kept = null;                // the files I just kept on this computer, until dismissed
let asideSaid = null;           // what "set aside" or "bring back" did, until dismissed: { session, parts } or { session, text }
let errorDetails = null;        // what Git said behind the last action's error: { of: the error, text }
let publicOpen = false;         // the sentence behind the "Public" mark is shown
let keepHistory = false;        // the reader requested earlier pages
let prepending = false;
let passTo = null;              // the pass row's person
let barState = null;
let canTakeTimer = null;
const itemEls = new Map();      // seq -> element
const itemSigs = new Map();     // seq -> what it was built from
const lostEls = new Map();      // seq of the item after messages that cannot be read ('end': after the last) -> element
const dayEls = new Map();       // seq of the item a day line sits above -> element
let newEl = null;
let work = null;                // the "Claude is working" box (or ChatGPT): built once per prompt, then patched
// My prompt from the moment I press Send (promptOnItsWay): `echo` is what was in the box, until a
// view has it; `onItsWay` the bubble drawn for the view shown, { text, phase } or null. The page
// draws it as the last item, under the seq PENDING.
let echo = null;
let onItsWay = null;
const PENDING = 'pending';
let watchTimer = null;          // keeps the age of a watched turn counting, only while one is shown

// ---- small DOM helpers --------------------------------------------------------------------
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}
function icon(name, label) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', `icon i-${name}`);
  svg.setAttribute('viewBox', '0 0 16 16');
  if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); }
  else svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#i-${name === 'stopped' ? 'stop' : name}`);
  svg.append(use);
  return svg;
}
const colourClass = (id) => {
  const c = colourOf(id, view);
  return c === null ? 'cx' : `c${c}`;
};
const nameOf = (id) => view?.session?.people?.find((p) => p.id === id)?.name || String(id ?? '');
function avatar(id, name, size, extra = '') {
  return h('span', { class: `av av-${size} ${colourClass(id)} ${extra}`.trim(), 'aria-hidden': 'true', text: initials(name) });
}
// The brand mark (two bubbles) from the sprite; decorative everywhere it is used.
function mark(size) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', `mark mark-${size}`);
  svg.setAttribute('viewBox', '0 0 80 76');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', '#i-mark');
  svg.append(use);
  return svg;
}
// An avatar with a small round badge at its bottom right (the spark on a reply, the hand on a request).
function badged(id, name, size, badgeIcon) {
  const av = avatar(id, name, size, 'has-badge');
  av.append(h('span', { class: 'badge' }, icon(badgeIcon)));
  return av;
}
function timeEl(at) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return h('time', { datetime: d.toISOString(), title: d.toLocaleString(), text: clockTime(t) });
}
function setChildren(el, ...children) {
  el.replaceChildren();
  append(el, children);
}
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}
// Makes `parent`'s children exactly `wanted`, in order, moving only what is out of place,
// so an element that stays keeps its focus.
function syncChildren(parent, wanted) {
  const keep = new Set(wanted);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  wanted.forEach((el, i) => {
    if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null);
  });
}
// The key (data-key) of the focused control inside `root`, to focus its new copy after a rebuild.
function focusedKey(root) {
  const a = document.activeElement;
  return a && a !== document.body && root.contains(a) ? a.dataset.key ?? null : null;
}
function refocus(root, key) {
  if (key && !root.contains(document.activeElement)) root.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

// Whether the focus is in a field the person may be typing in.
const isTyping = () => document.activeElement?.matches('input:not([type="radio"], [type="checkbox"]), textarea, select, [contenteditable]') === true;
// The control that had the focus is gone or disabled.
const focusLost = () => !document.activeElement || document.activeElement === document.body;

// ---- talking to Conflab -------------------------------------------------------------------
// An action. `background` ones (marking things seen) never show or clear an error: the
// person did not ask for them. A view older than the one shown (a newer server-sent event
// got here first) is not used.
// whole: resolves to the whole answer (with its view applied) instead of the view.
function receiveView(next) {
  if (!isNewerView(view, next)) return false;
  const current = view?.session;
  if (current?.id !== next.session?.id || current?.historyVersion !== next.session?.historyVersion) keepHistory = false;
  const session = mergeSession(current, next.session, keepHistory || (current && !atBottom()));
  if (next.session && !session) {
    // A delta without a matching cursor needs a fresh, self-contained snapshot.
    fetch('/api/state', { headers: { 'X-Conflab-Token': token } })
      .then((res) => res.json()).then((data) => { if (data.view && receiveView(data.view)) render(); })
      .catch(() => { lostContact = 'lost'; renderBars(); });
    return false;
  }
  if (problemOver(localError, view, next)) localError = null;
  if (dismissalOver(dismissedError, view, next)) dismissedError = null;
  cardOn = cardShows({
    on: cardOn, before: current?.id === session?.id ? current : null, next: session, marked: markedSeq,
    watching: document.visibilityState === 'visible' && screen === 'chat', atBottom: atBottom(),
  });
  view = { ...next, session };
  return true;
}

async function post(path, body = {}, button = null, { background = false, whole = false, onError, session = view?.session, asked = false } = {}) {
  const changesSession = path === '/api/session/join' || path === '/api/session/start';
  if (changesSession) {
    if (switching) return null;
    switching = true;
    updateSend();
  }
  if (button) button.disabled = true;
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Conflab-Token': token },
      body: JSON.stringify({ ...body, sessionId: session?.id, stint: session?.stint }),
    });
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    if (!json?.ok) {
      if (!background) {
        localError = res.status === 401 ? 'Conflab on this computer was restarted or stopped. Close this window and open Conflab again. If you started it in a terminal, use the new link there.'
          : json?.error?.message || 'Something unexpected went wrong in Conflab. Try again. If it stays, close Conflab and open it again.';
        errorDetails = json?.error?.details ? { of: localError, text: json.error.details } : null;
        // The project turned public while the session was open: asked here, and then done after all.
        if (json?.error?.code === 'public-project' && !changesSession && !asked) {
          localError = null;
          render();
          if (await agreeToPublic({ title: 'This project is public now', go: 'Go on' })) {
            return await post(path, body, button, { background, whole, onError, session, asked: true });
          }
          localError = 'Not sent: this project is public, and you have not agreed to that.';
        }
        onError?.(json?.error?.code, json?.error);
        render();
      }
      return null;
    }
    if (!background) localError = null;
    const changed = json.view && receiveView(json.view);
    if (!background || changed) render();
    return whole ? json : json.view ?? json;
  } catch {
    if (!background) {
      localError = 'Conflab on this computer does not answer. If it does not come back by itself, close Conflab and open it again.';
      render();
    }
    return null;
  } finally {
    if (button && button.isConnected) button.disabled = false;
    if (changesSession) {
      switching = false;
      updateSend();
    }
  }
}

// What an error's place shows: its text, with links, and what Git or this computer said behind Details.
const errorBody = (text) => [...withLinks(text).map((p) => (p.url ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, p.url.replace('https://', '')) : p.text)),
  errorDetails?.of === text ? h('details', { class: 'err-details' }, h('summary', {}, 'Details'), h('code', { class: 'mono' }, errorDetails.text)) : null];
// Lines { text } and lists { items } of a notice (unsharedWords, ownFilesWords).
const noticeLines = (lines) => lines.map(({ text, items }) => (items ? h('ul', {}, items.map((t) => h('li', {}, t))) : h('p', {}, text)));

function connect() {
  const es = new EventSource(`/api/events?t=${encodeURIComponent(token)}`);
  es.addEventListener('change', (e) => {
    lostContact = null;
    const next = JSON.parse(e.data);
    if (!receiveView(next)) return;
    live = view.session?.live ? structuredClone(view.session.live) : null;
    render();
  });
  es.addEventListener('live', (e) => {
    const ev = JSON.parse(e.data);
    if (!live) live = { text: '', actions: [], denials: [], status: null, trail: [] };
    if (ev.type === 'text') live.text = live.text ? `${live.text}\n\n${ev.text}` : ev.text;
    else if (ev.type === 'action') live.actions.push(ev.label);
    else if (ev.type === 'denied') live.denials.push(ev.label);
    else if (ev.type === 'status') live.status = ev.text || null;
    else if (ev.type === 'trail') { live.trail ??= []; live.trail[ev.index] = ev.item; }
    const follow = atBottom();
    renderWorking();
    if (follow) scrollToBottom();
  });
  es.addEventListener('open', () => { if (lostContact) { lostContact = null; render(); } });
  // CLOSED: the server refused the stream (a restarted Conflab has a new token) and
  // EventSource gives up; anything else, it keeps trying by itself.
  es.addEventListener('error', () => {
    lostContact = es.readyState === EventSource.CLOSED ? 'closed' : 'lost';
    render();
  });
}

// ---- a public project ---------------------------------------------------------------------
// The warning and its tick, in the start form and in the join dialog (`id` keeps the two apart).
// needed: the project is public and the person has not said yet that they know what that means.
function publicWarning(id) {
  const tick = h('input', { type: 'checkbox', 'aria-describedby': `${id}-who` });
  const el = h('div', { class: 'public-warning', role: 'group', 'aria-labelledby': `${id}-public` }, icon('warn'),
    h('div', {}, h('strong', { id: `${id}-public` }, PUBLIC_LINE), h('p', { id: `${id}-who` }, PUBLIC_WHO),
      h('label', {}, tick, PUBLIC_AGREE)));
  return {
    el, tick, needed: false,
    show(needed) {
      this.needed = needed;
      el.hidden = !needed;
      tick.required = needed;
      // Agreed to for a project that was public then: asked again when it is once more.
      if (!needed) tick.checked = false;
    },
  };
}

// Asks before a session is joined. -> whether the person agreed, and that is recorded.
// label: what is joined. title, go: the dialog's words elsewhere. -> whether they agreed.
function agreeToPublic({ label = '', title = 'Join a session', go: goText = 'Join' } = {}) {
  return new Promise((resolve) => {
    let agreed = false;
    const warning = publicWarning('join');
    warning.show(true);
    const go = h('button', { type: 'submit', class: 'btn btn-solid', disabled: true }, goText);
    warning.tick.addEventListener('change', () => { go.disabled = !warning.tick.checked; });
    const dialog = h('dialog', { class: 'panel', 'aria-label': title }, h('h2', {}, title),
      h('form', { class: 'start-form', onsubmit: async (e) => {
        e.preventDefault();
        agreed = !!await post('/api/public/accept', {}, go);
        dialog.close();
      } }, h('div', { class: 'start-from' }, label), warning.el,
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => dialog.close() }, 'Cancel'), go)));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(agreed); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

// Joins a session, after the warning when the project is public. The engine may know that before
// this page does, and refuses: then the warning is shown and the join tried again.
// -> the view, or null.
// who: { same } or { name }, the answer to "is that you?" (askWho); { mine }, the one to askOwnFiles.
async function joinSession(id, label, button, ask = publicState(view).ask, who = {}) {
  if (!view?.project?.trustTold && !await askTrust()) return null;
  if (ask && !await agreeToPublic({ label })) return null;
  let refused = null;
  let name = '';
  let own = null;
  const joined = await post('/api/session/join', { id, ...who }, button, { onError: (code, err) => {
    own = err?.own ?? null;
    if (!own && !['public-project', 'same-name', 'id-taken'].includes(code)) return;
    refused = code;
    name = err?.name || who.name || view.me.name;
    localError = null;
  } });
  if (own) return await askOwnFiles(own) ? joinSession(id, label, button, false, { ...who, mine: own.id }) : null;
  if (joined?.kept) { kept = joined.kept; renderBars(); }
  if (refused === 'public-project') return joinSession(id, label, button, true, who);
  if (refused) {
    const answer = await askWho(name, refused === 'id-taken');
    return answer && joinSession(id, label, button, false, { ...answer, mine: who.mine });
  }
  return joined;
}

// A question in a dialog of its own. build(done): the dialog's content, where done(answer) closes it. -> the answer, or null.
function ask(title, build) {
  return new Promise((resolve) => {
    let answer = null;
    const dialog = h('dialog', { class: 'panel', 'aria-label': title }, h('h2', {}, title));
    dialog.append(build((value) => { answer = value; dialog.close(); }));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

// An invitation pasted in the desktop app's first window: its session, once it is known, is asked about here.
let inviteAsked = false;
async function showInvite() {
  if (!view?.invite || view.invite.known === null || inviteAsked || document.querySelector('dialog[open]')) return;
  const { id, n } = view.invite;
  const q = inviteQuestion(view);
  inviteAsked = true;
  try {
    const yes = q && await ask(q.title, (done) => h('div', { class: 'start-form' }, q.lines.map((t) => h('p', {}, t)),
      h('div', { class: 'row' }, h('button', { type: 'button', class: q.join ? 'btn btn-ghost' : 'btn btn-solid', autofocus: !q.join, onclick: () => done(false) }, q.join ? 'Not now' : 'Close'),
        q.join ? h('button', { type: 'button', class: 'btn btn-solid', autofocus: true, onclick: () => done(true) }, 'Join') : null)));
    if (!await post('/api/invite/done', { n })) return;
    if (yes) await joinSession(id, sessionLabel(id), null);
    if (view?.session?.id === id) setScreen('chat');
  } finally {
    inviteAsked = false;
    if (view?.invite && view.invite.n !== n) showInvite();
  }
}
// It waits while a dialog is open. ("close" does not bubble.)
document.addEventListener('close', () => setTimeout(showInvite), true);

const trustFacts = () => h('ul', { class: 'trust-facts' }, TRUST_FACTS.map((t) => h('li', {}, t)));

// Once per project, before the first session.
function askTrust() {
  return ask(TRUST_TITLE, (done) => h('form', { class: 'start-form', onsubmit: async (e) => {
    e.preventDefault();
    if (await post('/api/trust/told', {}, e.submitter)) done(true);
  } }, trustFacts(), h('div', { class: 'row' },
    h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => done(null) }, 'Cancel'),
    h('button', { type: 'submit', class: 'btn btn-solid', autofocus: true }, 'I understand'))));
}

// Files of the person's own that are not saved in Git, before a join. -> whether they agreed to what happens to them.
function askOwnFiles(own) {
  const { lines, button } = ownFilesWords(own, true);
  return ask('You have files here that are not saved yet', (done) => h('div', { class: 'start-form' }, h('div', { class: 'start-extra' }, noticeLines(lines)),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => done(false) }, 'Cancel'),
      h('button', { type: 'button', class: 'btn btn-solid', autofocus: true, onclick: () => done(true) }, button))));
}

// Someone in the session has my name (taken: with no way to be them). -> { same: true, name }, { name } or null.
function askWho(name, taken) {
  return ask(`Someone called ${name} is already in this session`, (done) => {
    const other = h('input', { class: 'field', type: 'text', maxlength: '60', required: true, placeholder: 'For example, your first and last name' });
    return h('form', { class: 'start-form', onsubmit: (e) => {
      e.preventDefault();
      if (other.value.trim()) done({ name: other.value.trim() });
    } }, taken ? null : h('div', { class: 'same-me' }, h('p', {}, 'Is that you, on another computer?'),
      h('button', { type: 'button', class: 'btn btn-outline', autofocus: true, onclick: () => done({ same: true, name }) }, 'Yes, that is me')),
    h('label', {}, taken ? 'Choose another name for this session' : 'If not, choose another name for this session', other),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => done(null) }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-solid' }, 'Join with this name')));
  });
}

for (const el of els.publicMarks) el.addEventListener('click', () => { publicOpen = !publicOpen; renderBars(); });

// ---- the sidebar --------------------------------------------------------------------------
// One draft moves between the welcome screen and the start dialog.
function makeStartForm() {
  const input = h('textarea', { class: 'field', rows: '4', maxlength: '100000', required: true });
  const name = h('input', { class: 'field', type: 'text', maxlength: '200', 'aria-label': 'Session name', 'aria-describedby': 'destination' });
  const from = h('div', { class: 'start-from' });
  const destinationLabel = h('div', { id: 'destination', class: 'mono', 'aria-live': 'polite' });
  const suggest = h('button', { type: 'button', class: 'link-btn' });
  const collision = h('div', { class: 'collision' }, 'This name is already taken by another session. Choose another name or ', suggest);
  const error = h('div', { class: 'start-error', role: 'alert' });
  const warning = publicWarning('start');
  const unknown = h('div', { class: 'start-help', role: 'status' });
  const trust = h('div', { class: 'start-trust' }, h('strong', {}, TRUST_TITLE), trustFacts());
  // Files of the person's own that are not saved in Git, and saved work that only this computer has: each said once the
  // engine found it. The next Start leaves the first out and shares the second.
  const extra = h('div', { class: 'start-extra', role: 'alert', hidden: true });
  let share = null;
  let mine = null;
  let goWord = 'Start';
  const showExtra = (found, own = null) => {
    if (found) share = found.head;
    if (own) mine = own.id;
    if (!found && !own) share = mine = null;
    const words = own ? ownFilesWords(own) : found ? { lines: unsharedWords(found), button: startFormWords(false, false, undefined, true).button } : null;
    goWord = words?.button ?? startFormWords(false).button;
    extra.hidden = !words;
    extra.replaceChildren(...(words ? noticeLines(words.lines) : []));
    setText(go, goWord);
  };
  const what = h('div', { class: 'start-help' });
  const plan = planLine('start-help');
  const go = h('button', { type: 'submit', class: 'btn btn-solid' }, 'Start');
  const cancel = h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => {
    if (starting) post('/api/session/start/stop', {}, null, { background: true });
    else dialog.close();
  } }, 'Cancel');
  const form = h('form', { class: 'start-form' }, from, input, warning.el,
    h('label', {}, 'Session name ', h('span', {}, '(optional)'), name), destinationLabel, collision,
    what, trust, plan, unknown, extra, error, h('div', { class: 'row' }, cancel, go));
  const note = h('div', { class: 'start-note', role: 'status' });
  const el = h('div', { class: 'start-wrap' }, form, note);
  const dialog = h('dialog', { class: 'panel', 'aria-label': 'Start a session' }, h('h2', {}, 'Start a session'));
  document.body.append(dialog);
  const conflicts = new Set();
  let starting = false;
  const preview = () => {
    const generated = sessionTitle(input.value);
    const title = name.value.trim() || generated;
    name.placeholder = generated || 'Use the first line of your message';
    const taken = new Set([...(view?.sessions ?? []).map((s) => s.id), ...conflicts]);
    const { id, suggestion } = sessionPreview(title, taken);
    const ai = myAi(view);
    input.placeholder = `What should ${ai} do first?`;
    input.setAttribute('aria-label', `First message to ${ai}`);
    setText(what, `People on this project can join, read the chat and see the session’s code and ${ai}’s changes.`);
    plan.hidden = !planInUse(view);
    if (!starting) trust.hidden = view?.project?.trustTold !== false;
    setText(from, [view?.project?.name, view?.project?.branch || 'where this folder is now'].join('  ·  '));
    setText(destinationLabel, title ? `Shared as conflab/${id}` : 'The session gets a name of its own in the shared repository.');
    collision.hidden = !title || !suggestion;
    name.setAttribute('aria-invalid', String(!collision.hidden));
    if (!collision.hidden) {
      setText(suggest, `use ${suggestion}`);
      suggest.onclick = () => { name.value = suggestion; preview(); name.focus(); };
    }
    // Not taken away while the session is being set up: the form keeps its size.
    const reading = publicState(view);
    if (!starting) warning.show(reading.ask);
    setText(unknown, reading.unknown ?? '');
    go.disabled = starting || !generated || !collision.hidden || (warning.needed && !warning.tick.checked);
    const waits = starting && view?.startWaits === true;
    if (starting) setText(note, startFormWords(true, waits, ai).note);
    setText(cancel, waits ? 'Stop' : 'Cancel');
    cancel.disabled = starting && !waits;
    cancel.hidden = !dialog.open && !waits;
    return { id, title };
  };
  form.addEventListener('input', () => { setText(error, ''); preview(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); }
  });
  dialog.addEventListener('cancel', (e) => { if (starting) e.preventDefault(); });
  dialog.addEventListener('close', () => { if (!starting) showExtra(null); });
  const showStarting = (on) => {
    const words = startFormWords(on);
    setText(go, on ? words.button : goWord);
    setText(note, words.note);
    input.readOnly = name.readOnly = warning.tick.disabled = on;
    preview();
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (starting || switching) return;
    const text = input.value.trim();
    const { id, title } = preview();
    if (!text) { input.focus(); return; }
    if (!collision.hidden) { name.focus(); return; }
    if (warning.needed && !warning.tick.checked) { warning.tick.focus(); return; }
    setText(error, '');
    starting = true;
    showStarting(true);
    let made = null;
    let refused = false;   // public, which the engine knew before this page did: the warning says it
    let found = null;      // work only this computer has: the next Start shares it
    let own = null;        // files not saved in Git: the next Start leaves them out
    let stopped = false;   // by the person, while it waited for the sign-in: the message is still in the form
    let said = null;
    try {
      if (!warning.needed || await post('/api/public/accept', {}, go)) made = await post('/api/session/start', { title, prompt: text, share, mine }, go, {
        whole: true, onError: (code, err) => {
          if (code === 'session-exists') conflicts.add(id);
          refused = code === 'public-project';
          stopped = code === 'stopped';
          if (code === 'unshared') found = err.unshared;
          own = err?.own ?? null;
          // Said in the form, and only there.
          said = localError;
          localError = null;
        },
      });
    } finally {
      starting = false;
      showStarting(false);
    }
    if (!made) {
      if (refused) { warning.show(true); warning.tick.focus(); }
      else if (found || own) { showExtra(found, own); extra.scrollIntoView({ block: 'nearest' }); go.focus(); }
      else if (stopped) input.focus();
      else if (collision.hidden) {
        error.replaceChildren(...errorBody(said || localError || 'Could not start this session. Try again.').filter(Boolean));
        localError = null;
        renderBars();
      }
      else name.focus();
      return;
    }
    dialog.close();
    form.reset();
    showExtra(null);
    if (made.view.kept) kept = made.view.kept;
    if (!view?.project?.trustTold) post('/api/trust/told', {}, null, { background: true });
    preview();
    const destination = made.view.session.id;
    if (destination !== view?.session?.id) {
      if (made.firstPrompt?.ok === false) restoreDraft(destination, text);
      return;
    }
    setScreen('chat');   // the new session is the open one: show its chat (N2)
    // The session is there now. If the message could not go to Claude (say, a sign-in
    // problem), it waits in the prompt box, and the error says why, as for a failed send.
    const back = firstPromptBack(made, text, textarea.value);
    if (!back) {
      scrollToBottom();
    } else {
      localError = back.error;
      if (back.box !== null) {
        textarea.value = back.box;
        grow();
      }
      render();
      updateSend();
    }
    textarea.focus();
  });
  return { el, preview, open() {
    if (!view?.session) setScreen('chat');
    else { dialog.append(el); dialog.showModal(); }
    preview();
    input.focus();
  } };
}

const startForm = makeStartForm();
const sideStartBtn = h('button', {
  type: 'button', class: 'start-btn', title: 'Start a session', 'aria-label': 'Start a session',
  onclick: startForm.open,
}, h('span', { class: 'plus', 'aria-hidden': 'true' }, icon('plus')), h('span', { class: 'label' }, 'Start a session'));

// Keep the live controls (and their selection) when the sidebar collapses.
function narrowPanel(button, title, nodes) {
  const dialog = h('dialog', { class: 'panel', 'aria-label': title },
    h('div', { class: 'panel-head' }, h('h2', {}, title),
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => dialog.close() }, 'Close')));
  document.body.append(dialog);
  const slots = nodes.map((node) => {
    const slot = document.createComment(title);
    node.before(slot);
    return slot;
  });
  const resize = () => {
    if (narrow.matches) dialog.append(...nodes);
    else { dialog.close(); slots.forEach((slot, i) => slot.after(nodes[i])); }
  };
  const narrow = matchMedia('(max-width: 899px)');
  button.onclick = () => dialog.showModal();
  narrow.addEventListener('change', resize);
  resize();
  return dialog;
}
// Inviting someone and opening the work for review: in a small window they are in the Sessions panel.
const REVIEW_WHAT = 'Opens a new pull request for this session on GitHub, filled in. Nobody sees it until you send it there.';
const reviewLink = (cls) => h('a', { class: cls, target: '_blank', rel: 'noopener noreferrer', title: REVIEW_WHAT, hidden: true }, icon('branches'), 'Open for review');
const reviewBtn = reviewLink('btn btn-outline review-btn');
els.layout.after(reviewBtn);
const sessionTools = h('div', { class: 'session-tools' },
  h('button', { type: 'button', class: 'btn btn-outline', onclick: () => openInvite() }, icon('plus'), 'Invite someone'), reviewLink('btn btn-outline'));
els.sessions.after(sessionTools);
function renderReview() {
  sessionTools.hidden = !view?.session;
  sessionTools.firstChild.hidden = view?.session?.people.length >= 3;   // as beside the names
  const url = reviewUrl(view);
  for (const a of [reviewBtn, sessionTools.lastChild]) {
    a.hidden = !url;
    if (url && a.getAttribute('href') !== url) a.setAttribute('href', url);
  }
}
const sessionPanel = narrowPanel($('pick-session'), 'Sessions', [els.sessions, sessionTools]);

function openInvite() {
  sessionPanel.close();
  const { github, remote, name } = view.project;
  const message = h('pre', { class: 'invite-text', tabindex: '0', 'aria-label': 'The message' }, inviteText(view));
  const copy = h('button', { type: 'button', class: 'btn btn-solid', autofocus: true, onclick: () => {
    getSelection().selectAllChildren(message);   // as in commandLine
    const copied = document.execCommand('copy');
    if (copied) getSelection().removeAllRanges();
    setText(copy, copied ? 'Copied' : 'Copy the selected text yourself');
  } }, 'Copy message');
  const dialog = h('dialog', { class: 'panel invite', 'aria-labelledby': 'invite-title' },
    h('div', { class: 'panel-head' }, h('h2', { id: 'invite-title' }, 'Invite someone'),
      h('button', { type: 'button', class: 'icon-btn t44', 'aria-label': 'Close', title: 'Close', onclick: () => dialog.close() }, icon('close'))),
    h('p', {}, 'First give them access to ', h('b', {}, remote || name), github ? ' on GitHub, with the right to change it.' : ', with the right to change it.', ' Without it they cannot join.'),
    github ? h('a', { class: 'btn btn-outline', href: `${github}/settings/access`, target: '_blank', rel: 'noopener noreferrer' }, 'Open access on GitHub') : null,
    h('p', {}, 'Then send them this message:'), message,
    h('div', { class: 'row' }, copy));
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (focusLost()) (inviteEl.offsetParent ? inviteEl : $('pick-session')).focus();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
// "Conflab 0.3.1 is available", from the desktop app only (view.update).
const updateEl = h('div', { class: 'side-update', hidden: true });
els.me.after(updateEl);
function renderUpdate() {
  const { version, url } = view?.update ?? {};
  if (updateEl.dataset.version === version) return;
  updateEl.hidden = !version;
  if (!version) { delete updateEl.dataset.version; updateEl.replaceChildren(); return; }
  updateEl.dataset.version = version;
  setChildren(updateEl,
    h('div', { class: 'words' }, h('div', {}, `Conflab ${version} is available`),
      h('a', { class: 'link-btn', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'See what is new')),
    h('button', {
      type: 'button', class: 'icon-btn t44', 'aria-label': 'Dismiss', title: 'Dismiss',
      onclick: async (e) => { if (await post('/api/update/dismiss', { version }, e.currentTarget)) modelSelect.focus(); },
    }, icon('close')));
}
const accountPanel = narrowPanel($('account'), 'Account and model', [els.me, updateEl, els.modelSlot]);

// My own choice of model, for my next prompt; never shared. Built once, so it keeps the focus.
const modelSelect = h('select', { id: 'model', class: 'model-select' });
const modelEl = h('div', { class: 'model' }, h('label', { for: 'model', class: 'label' }, 'Model'), modelSelect);
let modelPending = false;
let modelSig = '';
function renderModel() {
  const options = modelOptions(view);
  const sig = JSON.stringify(options);
  if (sig !== modelSig) {
    modelSig = sig;
    setChildren(modelSelect, options.map(([value, label]) => h('option', { value }, label)));
  }
  modelEl.hidden = myAi(view) === 'ChatGPT' && view.ai.chatgpt?.offered === false;
  modelSelect.title = `The model your ${myAi(view)} uses from your next prompt. Only you see this.`;
  if (!modelPending) modelSelect.value = view.model ?? '';
}
modelSelect.addEventListener('change', async () => {
  modelPending = true;
  const ok = await post('/api/model', { model: modelSelect.value || null });
  modelPending = false;
  if (!ok) renderModel();
});

// ---- copying ------------------------------------------------------------------------------
// Copies a text without the clipboard permission, which the desktop app gives to no page. -> whether it worked.
function copyText(text) {
  const box = h('textarea', { class: 'visually-hidden', readonly: true, 'aria-hidden': 'true' });
  box.value = text;
  document.body.append(box);
  box.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* not allowed */ }
  box.remove();
  return ok;
}
function copyBtn(text) {
  let back;
  const button = h('button', { type: 'button', class: 'copy-btn', 'aria-label': 'Copy', title: 'Copy', onclick: () => {
    const ok = copyText(text());
    button.focus({ preventScroll: true });
    button.replaceChildren(icon(ok ? 'check' : 'warn'), h('span', { role: 'status' }, ok ? 'Copied' : 'Select it and copy it yourself'));
    clearTimeout(back);
    back = setTimeout(() => button.replaceChildren(icon('copy')), 2000);
  } }, icon('copy'));
  return button;
}

// ---- how Claude is paid for ---------------------------------------------------------------
// A command to run in a terminal, with Copy. Selecting it first needs no clipboard permission,
// which the desktop app gives to no page, and leaves it selected when copying does not work.
function commandLine(command) {
  // A span a word: a line never breaks inside one, as it would after the "--" of an option.
  const code = h('code', { class: 'mono' }, command.split(' ').flatMap((w, i) => (i ? [' ', h('span', {}, w)] : h('span', {}, w))));
  const copy = h('button', { type: 'button', class: 'btn btn-outline', onclick: () => {
    getSelection().selectAllChildren(code);
    if (!document.execCommand('copy')) return;
    getSelection().removeAllRanges();
    setText(copy, 'Copied');
  } }, 'Copy');
  return h('div', { class: 'command' }, code, copy);
}
const limitsLink = () => h('a', { class: 'link-btn', href: 'https://platform.claude.com/spending/spend-limits', target: '_blank', rel: 'noopener noreferrer' },
  'Set a spending limit in the Console');

// Asked each time before an API account is chosen. -> whether the person said yes.
function confirmApiAccount() {
  return new Promise((resolve) => {
    let yes = false;
    const dialog = h('dialog', { class: 'panel', 'aria-labelledby': 'api-title', 'aria-describedby': 'api-what' }, h('h2', { id: 'api-title' }, 'Use my API account?'),
      h('div', { class: 'pay-confirm' }, h('p', { id: 'api-what' }, API_ACCOUNT), h('p', {}, API_NO_KEY),
        // With `ai` the page signs in by a button, which comes next when it is needed.
        view.ai ? null : [h('p', {}, 'To sign in to it, run this in a terminal:'), commandLine(API_SIGN_IN)], h('p', {}, limitsLink()),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost', autofocus: true, onclick: () => dialog.close() }, 'Cancel'),
          h('button', { type: 'button', class: 'btn btn-solid', onclick: () => { yes = true; dialog.close(); } }, API_CONFIRM))));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(yes); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

let payPending = false;
let payRefused = null;          // why the last choice made in the panel was refused, shown there
let paySince = '';              // what the refusal was about, as far as it shows: gone once that changes
async function setPay(pay, button = null) {
  if (payPending) return;
  payPending = true;
  payRefused = null;
  const inPanel = !button || els.modelSlot.contains(button);
  try {
    if (pay === 'api' && !await confirmApiAccount()) return;
    // The bars can be behind the panel on a narrow screen, or far from it on a wide one.
    await post('/api/claude/pay', { pay }, button, { onError: () => { if (inPanel) [payRefused, localError] = [localError, null]; } });
  } finally {
    payPending = false;
    renderPay();   // the choice that holds, whatever was clicked
    if (focusLost()) {
      const offer = (inPanel ? els.modelSlot : els.notice).querySelector('[data-key^="ai-"]');
      if (offer?.offsetParent) offer.focus();
      else if (inPanel) payRadios.find((r) => r.checked)?.focus();
      else focusMain();
    }
  }
}
const payRadios = CLAUDE_PAY_CHOICES.map(([value]) => h('input', { type: 'radio', name: 'claude-pay', value, onchange: () => setPay(value) }));
const payMore = h('div', { class: 'pay-more' });
const payWhy = h('p', { class: 'pay-why', id: 'pay-why' });
const payAlert = h('p', { class: 'pay-why refused', role: 'alert' });
const payEl = h('fieldset', { class: 'pay', 'aria-describedby': 'pay-why' }, h('legend', { class: 'label' }, 'How Claude is paid for'),
  CLAUDE_PAY_CHOICES.map(([, label], i) => h('label', {}, payRadios[i], label)), payWhy, payAlert, payMore);
// Conflab names two companies' products, so it says whose it is not, where the AI is chosen.
const independentEl = h('p', { class: 'independent' }, 'Conflab is an independent project. It is not made or endorsed by OpenAI or Anthropic.');
function renderPay() {
  const held = payHeld(view);
  const since = JSON.stringify([held, view?.notice, view?.claudePay]);
  if (since !== paySince) {
    paySince = since;
    payRefused = null;
  }
  for (const r of payRadios) r.disabled = !!held;
  setText(payWhy, held ?? '');
  setText(payAlert, payRefused ?? '');
  const api = view?.claudePay === 'api';
  if (!payPending) for (const r of payRadios) r.checked = r.value === (view?.claudePay ?? 'subscription');
  payEl.hidden = myAi(view) !== 'Claude';
  // The command only while there is something to sign in to, and no button for it (aiBar).
  const command = api && !view.ai && !claudeSignIn(view).ok;
  const sig = JSON.stringify([api, command]);
  if (payMore.dataset.sig === sig) return;
  payMore.dataset.sig = sig;
  setChildren(payMore, api ? [h('p', {}, API_ACCOUNT), command ? commandLine(API_SIGN_IN) : null, limitsLink()] : []);
}

// ---- which AI runs my prompts --------------------------------------------------------------
// Claude or ChatGPT, for this project on this computer; then the few words about its sign-in and,
// for ChatGPT, the account. What is wrong is said in full, with its buttons, in the bar over the
// conversation (aiBarEl). The panel has those buttons only where it covers that bar (.ai-act).
let aiPending = false;
// One request at a time. On a narrow screen the panel covers the line that says why one was
// refused, so it goes.
async function askAi(path, body) {
  if (aiPending) return;
  aiPending = true;
  try {
    if (!await post(path, body)) accountPanel.close();
  } finally {
    aiPending = false;
    renderAi();   // the choice that holds, whatever was clicked
  }
}
const chooseAi = (tool) => askAi('/api/ai', { tool });
const signIn = (tool, account) => askAi('/api/ai/sign-in', { tool, account });
function doAi(action, button) {
  switch (action.do) {
    case 'sign-in': return signIn(action.tool, action.account);
    case 'cancel': return askAi('/api/ai/sign-in/cancel', { tool: action.tool });
    case 'check': return askAi('/api/ai/check', {});
    case 'copy': return copyResult(button);
    case 'look': return chooseAi(action.tool);   // choosing it again looks for it again
    default: return setPay(action.offer, button);
  }
}
const aiButtons = (actions, why = null) => actions.map((a, i) => {
  const attrs = { class: a.do === 'sign-in' && i === 0 ? 'btn btn-solid' : 'btn btn-outline', 'data-key': `ai-${i}`, 'aria-describedby': why };
  return a.url ? h('a', { ...attrs, href: a.url, target: '_blank', rel: 'noopener noreferrer' }, a.label)
    : h('button', { ...attrs, type: 'button', onclick: (e) => doAi(a, e.currentTarget) }, a.label);
});
// The result of the check of this computer. As in commandLine: no clipboard permission is needed.
function copyResult(button) {
  const box = h('pre', { class: 'visually-hidden' }, checkResult(view) ?? '');
  (button.closest('dialog') ?? document.body).append(box);
  getSelection().selectAllChildren(box);
  const copied = document.execCommand('copy');
  box.remove();
  button.focus();
  setText(button, copied ? 'Copied' : 'It could not be copied');
}
function usageLink() {
  return h('a', { class: 'link-btn', href: USAGE_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Manage usage');
}
// Beside a box whose text goes to ChatGPT.
function planLine(className) {
  return h('span', { class: `plan-line ${className}` }, h('span', {}, 'Using ChatGPT plan'), ' ', usageLink());
}

const aiRadios = AI_CHOICES.map(([value]) => h('input', { type: 'radio', name: 'ai', value, onchange: () => chooseAi(value) }));
const aiChoice = h('fieldset', { class: 'ai-choice' }, h('legend', { class: 'label' }, 'Your AI'),
  h('div', { class: 'ai-options' }, AI_CHOICES.map(([, name], i) => h('label', {}, aiRadios[i], h('span', {}, name)))));
const aiHint = h('p', { class: 'ai-hint', id: 'ai-hint' });
const aiNote = h('div', { class: 'ai-account' });
const aiStateEl = h('div', { role: 'status' });
const aiAct = h('div', { class: 'ai-act' });
const aiAccount = h('div', { class: 'ai-account' });
const aiEl = h('div', { class: 'ai' }, aiChoice, aiHint, aiStateEl, aiAct, aiAccount, aiNote);

// Rebuilds `el` when what it shows changed. A focused control that is gone hands the focus to the
// one with its key, else to the choice above.
function redrawAi(el, shown, children) {
  const sig = JSON.stringify(shown);
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  const key = focusedKey(el);
  setChildren(el, children());
  refocus(el, key);
  if (key && !el.contains(document.activeElement)) (aiRadios.find((r) => r.checked && !r.disabled) ?? modelSelect).focus();
}

function renderAi() {
  const { ai } = view;
  const chatgpt = myAi(view) === 'ChatGPT';
  const busy = !!(view.session?.running || view.session?.sending);
  const closed = ai?.chatgpt?.offered === false && !ai.chatgpt.check;
  aiChoice.hidden = !ai;
  aiChoice.title = busy ? 'You can change this once your prompt is done.' : '';
  for (const r of aiRadios) {
    if (!aiPending) r.checked = (r.value === 'chatgpt') === chatgpt;
    r.disabled = busy || (r.value === 'chatgpt' && closed && !chatgpt);
  }
  const hint = !ai ? '' : closed && !chatgpt ? ai.chatgpt.why ?? '' : chatgptTrial(view);
  setText(aiHint, hint);
  if (hint) aiRadios[1].setAttribute('aria-describedby', 'ai-hint');
  else aiRadios[1].removeAttribute('aria-describedby');

  const state = aiState(view);
  const until = !chatgpt && state.kind === 'good' ? Date.parse(view.signIn?.loginExpiresAt) : NaN;
  const again = Number.isFinite(until) && until - Date.now() < 10 * 86400000
    ? `Sign in again before ${new Date(until).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}` : null;
  redrawAi(aiStateEl, [state, again], () => {
    aiStateEl.className = `signin ${state.kind}`;
    const sign = { good: 'check', bad: 'warn', wait: 'sync' }[state.kind];
    return [sign ? icon(sign) : null, h('div', { class: 'words' }, h('div', {}, state.text), again ? h('div', {}, again) : null)];
  });

  const bar = aiBar(view);
  // The bar says it in full, and is read out (sayAi), unless the panel covers it.
  aiStateEl.setAttribute('aria-live', bar && !aiEl.closest('dialog') ? 'off' : 'polite');
  redrawAi(aiAct, bar, () => (bar ? [bar.signing ? h('p', {}, bar.text) : null,
    bar.actions.length ? h('div', { class: 'row' }, aiButtons(bar.actions)) : null, ...commandOf(bar)] : []));

  const { active, others } = chatgptAccounts(view);
  const signedIn = chatgpt && ai.chatgpt.signedIn === true;
  const offered = chatgpt && ai.chatgpt.offered === true;
  const known = ai?.chatgpt?.known !== false;
  const note = signOutNote(view);
  redrawAi(aiNote, note, () => (note ? [h('p', { class: 'ai-label' }, note), h('div', { class: 'links' },
    h('a', { class: 'link-btn', href: CHATGPT_SETTINGS_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Open ChatGPT settings'),
    h('button', { type: 'button', class: 'link-btn t44', 'data-key': 'note-read', onclick: () => askAi('/api/ai/sign-out/note', {}) }, 'Got it'))] : []));
  const kept = chatgptKept(view);
  const passed = offered && !!checkResult(view);
  redrawAi(aiAccount, [offered, known, signedIn, busy, active, others, ai?.chatgpt?.label, kept, passed], () => {
    if (!offered && kept === null) return [];
    const link = (key, label, onclick, more = {}) => h('button', { type: 'button', class: 'link-btn t44', 'data-key': key, onclick, ...more }, label);
    if (kept !== null) {
      return [h('p', { class: 'ai-label' }, kept ? `Still signed in to ChatGPT here: ${kept}` : 'A ChatGPT sign-in is still stored on this computer.'),
        h('div', { class: 'links' }, link('sign-out', 'Sign out', () => signOut({ key: null, label: kept || 'of ChatGPT' }), { disabled: busy }))];
    }
    const name = ai.chatgpt.label ?? active?.label;
    return [
      name ? h('p', { class: 'ai-label' }, name) : null,
      signedIn || !known ? null : h('p', {}, PLAN_OFFER, ' ',
        h('a', { class: 'link-btn', href: PLANS_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Which plans?')),
      signedIn || active || others.length ? h('div', { class: 'links' },
        signedIn ? usageLink() : null,
        active || others.length ? link('another', 'Use another account', () => signIn('chatgpt', 'new')) : null,
        signedIn && active ? link('sign-out', 'Sign out', () => signOut(active), { disabled: busy }) : null) : null,
      passed ? h('div', { class: 'links' }, h('span', {}, 'This computer passed the check.'),
        link('copy', 'Copy the result', (e) => copyResult(e.currentTarget))) : null,
      others.length ? h('div', { class: 'ai-others' }, h('p', {}, 'Other accounts'),
        h('ul', {}, others.map((a) => h('li', {}, h('span', { class: 'ai-label' }, a.label),
          link(`use:${a.key}`, 'Use', () => signIn('chatgpt', a.key), { 'aria-label': `Use ${a.label}`, title: 'Opens the sign-in for this account' }))))) : null,
    ];
  });
}
function signOut(account) {
  if (window.confirm(`Sign out ${account.label}? This signs you out in every project on this computer.`)) askAi('/api/ai/sign-out', { account: account.key });
}

// What to run where a terminal is a way too, and the words before it.
const commandOf = (bar) => (bar.command ? [h('div', { class: 'or' }, bar.or), commandLine(bar.command)] : []);
// In a bar it has a line of its own below the buttons: it is the second way.
const commandEl = (bar) => (bar?.command ? h('div', { class: 'way' }, commandOf(bar)) : null);
const hintOf = (bar) => (bar?.hint ? h('div', { class: 'or' }, bar.hint) : null);

// Said once when it comes or changes: the bars are made anew whenever one of them does, and a
// region that comes with its words in it is not read out.
let saidAi = '';
function sayAi(bar, err) {
  const { said, text } = aiSaid(saidAi, bar, err);
  saidAi = said;
  if (text !== null) setText(els.aiSaid, text);
}

// The bar: the full sentence, the other ways on, and the buttons.
let closedFailure = null;       // the failed sign-in I closed, until another state comes
function aiBarEl(bar) {
  return h('div', { class: `slim ${bar.kind} signin-note` }, icon(bar.kind === 'error' ? 'warn' : 'sync'),
    h('div', { class: 'text' }, h('span', { id: 'ai-why' }, bar.text), hintOf(bar)),
    bar.actions.length ? h('div', { class: 'row' }, aiButtons(bar.actions, 'ai-why')) : null,
    bar.closable ? h('button', {
      type: 'button', class: 'icon-btn t44', 'aria-label': 'Dismiss', title: 'Dismiss', 'data-key': 'close-ai',
      onclick: () => { closedFailure = bar.text; renderBars(); },
    }, icon('close')) : null,
    commandEl(bar));
}

// OpenAI's one-time notice after the first sign-in with plan use. However it is closed, it was read.
// It comes when the browser is done, which can be while the person types: then it takes neither the
// focus nor the page, and stands aside until it is closed.
let planNotice = null;
let planNoticeRead = false;
function renderPlanNotice() {
  const due = myAi(view) === 'ChatGPT' && view.ai.chatgpt?.firstTime === true;
  if (!due) {
    planNoticeRead = false;
    planNotice?.close();        // read in another window
    return;
  }
  if (planNotice || planNoticeRead) return;
  planNotice = h('dialog', { class: 'panel', 'aria-labelledby': 'plan-title', 'aria-describedby': 'plan-what' },
    h('h2', { id: 'plan-title' }, PLAN_NOTICE.title),
    h('div', { class: 'pay-confirm' }, h('p', { id: 'plan-what' }, PLAN_NOTICE.text),
      h('div', { class: 'row' }, h('a', { class: 'btn btn-ghost', href: USAGE_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Manage usage'),
        h('button', { type: 'button', class: 'btn btn-solid', autofocus: true, onclick: () => planNotice.close() }, 'Got it'))));
  planNotice.addEventListener('close', () => {
    planNotice.remove();
    planNotice = null;
    if (document.activeElement === document.body) focusMain();
    if (view?.ai?.chatgpt?.firstTime !== true) return;
    planNoticeRead = true;
    post('/api/ai/first-time', {}, null, { background: true });
  }, { once: true });
  document.body.append(planNotice);
  if (!isTyping()) { planNotice.showModal(); return; }
  planNotice.classList.add('beside');
  planNotice.setAttribute('open', '');      // show() would move the focus
  els.announce.append(h('div', {}, `${PLAN_NOTICE.title}. ${PLAN_NOTICE.text}`));
}

// ---- the sidebar's lists ------------------------------------------------------------------
let sessionsSig = '';
let footSig = '';
let joining = false;            // a join from the list is on its way: a second click sends none
function renderSide() {
  renderUpdate();
  renderReview();
  const list = view?.sessions ?? [];
  const sig = JSON.stringify([list, screen, view?.session?.title]);
  if (sig !== sessionsSig) {
    sessionsSig = sig;
    const key = focusedKey(els.sessions);
    setChildren(els.sessions, list.length
      ? list.map((s) => {
        const label = (s.active && view.session?.title) || s.title || s.id;
        const hint = sessionHint(s);
        // N2: any session shows the chat; the active one only switches back, another one joins.
        return h('button', {
          type: 'button', class: s.newer ? 'session-btn newer' : 'session-btn', disabled: s.newer, 'aria-current': s.active && screen === 'chat' ? 'true' : 'false', title: label, 'data-key': s.id,
          onclick: async () => {
            sessionPanel.close();
            setScreen('chat');
            if (s.active || joining) return;
            joining = true;
            // setScreen may have rebuilt the list: the row to disable is the one showing now.
            const row = els.sessions.querySelector(`[data-key="${CSS.escape(s.id)}"]`);
            const words = row?.querySelector('.label');
            if (words) words.textContent = joinWords(true, label);
            try {
              await joinSession(s.id, label, row);
            } finally {
              joining = false;
              if (words?.isConnected) words.textContent = joinWords(false, label);
              // The list may have been rebuilt under the question, or be in the panel just closed.
              if (focusLost()) {
                const now = els.sessions.querySelector(`[data-key="${CSS.escape(s.id)}"]`);
                if (now?.offsetParent && !now.disabled) now.focus();
                else if ($('pick-session').offsetParent) $('pick-session').focus();
                else focusMain();
              }
            }
          },
        }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', { class: 'session-name' },
          h('span', { class: 'label' }, label),
          hint ? h('span', { class: 'join-hint' }, hint) : null));
      })
      : h('p', { class: 'none' }, 'No sessions yet.'));
    refocus(els.sessions, key);
  }

  if (!view) { els.sideStart.replaceChildren(); els.me.replaceChildren(); els.modelSlot.replaceChildren(); footSig = ''; return; }
  startForm.preview();
  if (els.sideStart.firstChild !== sideStartBtn) els.sideStart.replaceChildren(sideStartBtn);
  if (els.modelSlot.firstChild !== aiEl) els.modelSlot.replaceChildren(aiEl, modelEl, payEl, independentEl);
  renderPay();
  renderModel();
  renderAi();

  const lastPrompt = timingsLines(view.timings, lastPromptAi(view));
  const fsig = JSON.stringify([view.me, colourOf(view.me?.id, view), lastPrompt]);
  if (fsig === footSig) return;
  footSig = fsig;
  const key = focusedKey(els.me);
  const me = view.me;
  const foot = [];
  // How long my last prompt took to share and to start my AI: numbers from this computer only.
  if (lastPrompt.length) {
    foot.push(h('details', { class: 'last-prompt', title: lastPrompt.join(' ') },
      h('summary', {}, 'Last prompt timing'), lastPrompt.map((part) => h('div', {}, part))));
  }
  setChildren(els.me, me
    ? h('div', { class: 'whoami' }, avatar(me.id, me.name, 28), h('div', { class: 'who-text' }, h('span', { class: 'name' }, me.name), foot), lookBtn)
    : [...foot, lookBtn]);
  refocus(els.me, key);
}

// ---- the header ---------------------------------------------------------------------------
function renderHeader() {
  const s = view.session;
  els.title.textContent = s.title;
  els.remote.textContent = view.project?.remote || view.project?.name || '';
  if (els.branch.dataset.branch !== s.codeBranch) {
    els.branch.dataset.branch = s.codeBranch;
    setChildren(els.branch, icon('commit'), h('span', { class: 'mono' }, s.codeBranch));
  }
  els.branch.title = 'Where this session\'s code is shared';

  const people = s.people;
  const holder = people.find((p) => p.hasControl);
  const ordered = [...people.filter((p) => !p.hasControl), ...(holder ? [holder] : [])];
  const names = people.map((p) => (p.isMe ? 'you' : p.name)).join(', ');
  const holderName = holder ? (holder.isMe ? 'you have' : `${holder.name} has`) : 'nobody has';
  els.stack.setAttribute('aria-label', `${people.length} ${people.length === 1 ? 'person' : 'people'}: ${names}, ${holderName} control`);
  setChildren(els.stack,
    h('span', { class: 'circles', 'aria-hidden': 'true' },
      ordered.map((p) => avatar(p.id, p.name, 24, p.hasControl ? 'holder' : ''))),
    h('span', { class: 'count', 'aria-hidden': 'true' }, people.length === 1 ? 'Only you' : `${people.length} people`));

  const kind = statusKind(view);
  const text = headerStatus(view);
  els.status.className = `status ${kind}`;
  const iconName = { ok: 'check', sync: 'sync', own: 'edit', warn: 'warn', offline: 'offline' }[kind];
  if (kind === 'ok') {
    const prefix = text.slice(0, text.length - s.commit.length);
    setChildren(els.status, icon(iconName), h('span', { class: 'label' }, prefix, h('span', { class: 'mono' }, s.commit)));
  } else {
    setChildren(els.status, icon(iconName), h('span', { class: 'label' }, text));
  }
  if (kind === 'ok') els.status.append(h('span', { class: 'compact-status', 'aria-hidden': 'true' }, `Here ${s.commit}`));
  els.status.title = text;

  const expanded = layout === 'columns';
  els.layout.setAttribute('aria-pressed', String(expanded));
  setChildren(els.layout, icon(expanded ? 'collapse' : 'expand'), expanded ? 'Collapse' : 'Expand');
}

let barsSig = '';
function renderBars() {
  const raw = localError || view?.error || null;
  const leftover = leftoverBar(view, raw);
  const err = leftover?.said ? null : errorShown(localError, view?.error, dismissedError);
  const b = view?.session ? bannerFor(view) : null;
  const mine = ownFiles(view);
  const aboutAi = aiBar(view);
  if (!aboutAi?.closable) closedFailure = null;
  const aiShown = aboutAi && aboutAi.text !== closedFailure ? aboutAi : null;
  sayAi(aiShown, err);
  const elsewhere = problemNotice(view);
  const once = barsOnce(err, { problem: aiShown?.text ?? null, offer: aiShown }, elsewhere, view?.notice);
  const { isPublic, turned } = publicState(view);
  const openMark = isPublic && publicOpen;
  for (const el of els.publicMarks) {
    el.hidden = !isPublic;
    el.setAttribute('aria-expanded', String(openMark));
  }
  const sig = JSON.stringify([lostContact, err, turned, openMark, view?.notice, view?.project?.canWrite, asideSaid, view?.session?.aside, b, mine, kept, aiShown, elsewhere, leftover,
    view?.session?.id, view?.session?.stint, view?.session?.canReview, view?.session?.step?.head, view?.session?.commit]);
  if (sig === barsSig) return;
  barsSig = sig;
  const noticeKey = focusedKey(els.notice);
  const bannerKey = focusedKey(els.banner);

  const close = (key, onclick) => h('button', {
    type: 'button', class: 'icon-btn t44', 'aria-label': 'Dismiss', title: 'Dismiss', 'data-key': key, onclick,
  }, icon('close'));
  const bars = [];
  if (lostContact) {
    bars.push(h('div', { class: 'slim error', role: 'alert' }, icon('offline'), h('span', { class: 'text' },
      lostContact === 'closed'
        ? 'Conflab on this computer was restarted or stopped. Close this window and open Conflab again. If you started it in a terminal, use the new link there.'
        : 'Conflab on this computer does not answer. If it does not come back by itself, close Conflab and open it again.')));
  }
  if (err) {
    bars.push(h('div', { class: once.offer ? 'slim error offers' : 'slim error', role: 'alert' }, icon('warn'),
      h('div', { class: 'text' }, errorBody(err), hintOf(once.offer)),
      once.offer?.actions.length ? h('div', { class: 'row' }, aiButtons(once.offer.actions)) : null,
      close('close-error', () => { dismissedError = err; localError = null; renderBars(); focusMain(); }),
      commandEl(once.offer)));
  }
  if (leftover) {
    const choice = ({ id, of }, mine, label, look) => h('button', {
      type: 'button', class: `btn ${look}`, 'data-key': `leftover-${mine ? 'keep' : 'move'}-${id}`, 'aria-label': `${label}: ${of}`,
      onclick: async (e) => { if (await post('/api/leftover', { id, mine }, e.currentTarget)) focusMain(); },
    }, label);
    bars.push(h('div', { class: 'slim banner leftover', role: 'alert' }, icon('warn'), h('div', { class: 'text' }, leftover.text),
      leftover.rows.map((r) => h('div', { class: 'row' }, r.name ? h('code', { class: 'mono' }, r.name) : null,
        choice(r, false, 'Move it out of the project', 'btn-solid'), r.keep ? choice(r, true, 'It is mine, keep it', 'btn-outline') : null))));
  }
  if (once.signIn) bars.push(aiBarEl(aiShown));
  // A turn of mine ended from another Conflab under my name: until my next prompt.
  if (once.elsewhere) bars.push(h('div', { class: 'slim error', role: 'alert' }, icon('warn'), h('span', { class: 'text' }, once.elsewhere)));
  const publicBar = (text, key, onclick) => h('div', { class: 'slim banner', role: 'status' }, icon('warn'),
    h('span', { class: 'text' }, text), close(key, onclick));
  if (turned) bars.push(publicBar(NOW_PUBLIC, 'close-told', async (e) => { if (await post('/api/public/told', {}, e.currentTarget)) focusMain(); }));
  if (openMark) {
    bars.push(publicBar(`${PUBLIC_LINE}. ${PUBLIC_WHO}`, 'close-public', () => {
      publicOpen = false;
      renderBars();
      els.publicMarks.find((el) => el.offsetParent)?.focus();
    }));
    }
  if (view?.project?.canWrite === false) {
    bars.push(h('div', { class: 'slim notice', role: 'status' }, icon('warn'), h('span', { class: 'text' },
      'You can read this project but not change it. Ask its owner to add you as a collaborator.')));
  }
  if (once.notice) bars.push(h('div', { class: 'slim notice' }, h('span', { class: 'text' }, once.notice)));
  const said = asideSaid?.session === view?.session?.id ? asideSaid : null;
  const waiting = asideWaiting(view);
  if (said || waiting) {
    const text = said?.parts ? ['Set aside. ', said.parts.map((p, i) => (p.type === 'code'
      ? h('code', { class: /^[.,]/.test(said.parts[i + 1]?.text ?? '') ? 'mono before-punct' : 'mono' }, p.text)
      : p.text))] : said?.text;
    if (said) {
      bars.push(h('div', { class: 'slim notice aside-note', role: 'status' }, icon('check'), h('span', { class: 'text' }, text),
        said.parts && waiting ? bringBackButton() : null,
        close('close-aside', () => { asideSaid = null; renderBars(); focusMain(); })));
    }
    if (waiting && !said?.parts) bars.push(h('div', { class: 'slim notice aside-note', role: 'status' }, h('span', { class: 'text' }, waiting), bringBackButton()));
  }
  if (kept) bars.push(keptBar(close));
  setChildren(els.notice, bars);
  refocus(els.notice, noticeKey);
  // The control that had the focus is settled and gone: a finished sign-in, say.
  if (noticeKey?.startsWith('ai-') || noticeKey === 'close-ai') if (!els.notice.contains(document.activeElement)) focusMain();

  if (!b) { els.banner.replaceChildren(); return; }
  if (mine) {
    setChildren(els.banner, ownFilesCard(mine));
    refocus(els.banner, bannerKey);
    return;
  }
  const s = view.session;
  const commits = `This folder ${s.step?.head || 'unknown'} · ${view.offline ? 'Session (last seen)' : 'Session'} ${s.commit || 'unknown'}`;
  const content = [icon(b.calm ? 'edit' : 'warn'), h('div', { class: 'text' },
    b.calm ? h('strong', {}, 'You have changes that are not shared yet') : h('strong', { class: 'mono' }, commits), h('div', {}, b.text),
    b.setAside ? h('div', {}, b.aside ?? 'Set aside puts your changes away safely on this computer (nothing is deleted) and brings this folder back in step with the session.') : null)];
  if (view.session.canReview) {
    content.push(h('button', {
      type: 'button', class: 'btn btn-solid', 'data-key': 'review',
      onclick: (e) => reviewChanges(e.currentTarget),
    }, 'Review changes'));
  }
  if (b.setAside) content.push(setAsideButton());
  if (b.keepBoth) content.push(bringBackButton('Keep both versions', 'btn-solid', 'keep-both'));
  setChildren(els.banner, h('div', { class: b.calm ? 'slim banner calm' : 'slim banner' }, content));
  refocus(els.banner, bannerKey);
}

// What Set aside put away comes back, and a folder that Git left half done is put right.
function bringBackButton(label = 'Bring my changes back', look = 'btn-outline', key = 'bring-back') {
  return h('button', {
    type: 'button', class: `btn ${look}`, 'data-key': key,
    onclick: async (e) => {
      const r = await post('/api/bring-back', {}, e.currentTarget);
      if (!r) return;
      asideSaid = { session: r.session?.id, text: broughtText(r.brought) };
      renderBars();
      els.notice.querySelector('[data-key="close-aside"]')?.focus();
    },
  }, label);
}
const setAsideButton = () => h('button', {
  type: 'button', class: 'btn btn-outline', 'data-key': 'set-aside',
  onclick: async (e) => {
    const r = await post('/api/set-aside', {}, e.currentTarget);
    if (r) {
      const parts = asideNotice(r.aside);
      asideSaid = parts ? { session: r.session?.id, parts } : null;
      renderBars();
      if (parts) els.notice.querySelector('[data-key="close-aside"]')?.focus();
      else focusMain();
    }
  },
}, 'Set my changes aside and catch up');

// ---- the files I am asked about: what the AI did not say it made, and changes of my own ----
function ownFilesCard(mine) {
  const share = (files, key, label, name) => h('button', {
    type: 'button', class: 'btn btn-outline', 'data-key': `share-${key}`, 'aria-label': name, onclick: (e) => reviewChanges(e.currentTarget, files),
  }, label);
  const keep = (files, key, label, name) => h('button', {
    type: 'button', class: 'btn btn-outline', 'data-key': `keep-${key}`, 'aria-label': name,
    onclick: async (e) => {
      const r = await post('/api/keep', files ? { files } : {}, e.currentTarget);
      if (!r) return;
      kept = r.kept;
      renderBars();
      (els.banner.querySelector('button') ?? els.notice.querySelector('[data-key="close-kept"]'))?.focus();
    },
  }, label);
  const all = [
    mine.keep ? keep(null, 'all', 'Keep all new files on this computer') : null,
    mine.share ? share(null, 'all', 'Share all') : null,
    mine.aside ? setAsideButton() : null,
  ].filter(Boolean);
  return h('div', { class: 'slim banner own-files', role: 'group', 'aria-label': 'Files that are not shared' }, icon('file'),
    h('div', { class: 'text' }, h('strong', {}, mine.text), h('div', {}, mine.wait)),
    h('ul', {}, mine.rows.map((r) => h('li', {}, h('span', { class: 'name' }, r.look ? lookButton(r) : h('code', { class: 'mono' }, r.label), showFileBtn({ own: true }, r.key, false)),
      h('span', { class: 'acts' }, r.keep ? keep(r.files, r.key, 'Keep on this computer', `Keep ${r.key} on this computer`) : null,
        r.share ? share(r.files, r.key, 'Share', `Share ${r.files.join(' and ')}`) : null))),
    mine.more ? h('li', {}, mine.more) : null),
    all.length ? h('div', { class: 'all' }, all) : null);
}
// Shows a file before I choose. The server reviews that one file for it, which shares nothing.
const lookButton = (r) => h('button', {
  type: 'button', class: 'see mono', 'data-key': `see-${r.key}`, title: `Show what changed in ${r.key}`,
  onclick: async (e) => {
    const button = e.currentTarget;
    const session = view.session;
    const got = await post('/api/review', { files: r.files }, button, { session });
    if (!got) return;
    const { tree } = got.review;
    if (view.session?.id === session.id) {
      loadFilesHere();
      openReviewed(tree, { file: r.key }, r.key, button);
      diffDialog.el.addEventListener('close', () => {
        closeReview(tree);
        if (!button.isConnected) refocus(els.banner, button.dataset.key);   // the card was made anew meanwhile
      }, { once: true });
    } else closeReview(tree);
  },
}, r.label);
const closeReview = (tree) => post('/api/review/close', { tree }, null, { background: true });
const keptBar = (close) => h('div', { class: 'slim notice aside-note', role: 'status' }, icon('check'), h('span', { class: 'text' }, keptNote(kept)),
  close('close-kept', () => { kept = null; renderBars(); focusMain(); }));

// Consent is for a particular tree and branch tip. Never substitute a newer
// snapshot, even if the file names have stayed the same.
// chosen: only these of the changed files; null: all.
async function reviewChanges(button, chosen = null) {
  const session = view.session;
  const result = await post('/api/review', chosen ? { files: chosen } : {}, button, { session });
  if (!result || view.session?.id !== session.id || view.session.stint !== session.stint) return;
  const { base, head, tree, log, files, paths, only } = result.review;
  loadFilesHere();
  const look = (what, title) => h('button', { type: 'button', class: 'see', title: `Show what changed in ${title}`, onclick: (e) => openReviewed(tree, what, title, e.currentTarget) }, title);
  const cancel = h('button', { type: 'button', class: 'btn btn-outline', onclick: () => dialog.close() }, 'Cancel');
  const share = h('button', { type: 'button', class: 'btn btn-solid', onclick: async () => {
    dialog.close();
    await post('/api/publish', { review: { base, head, tree, only } }, null, { session });
  } }, 'Share changes');
  const dialog = h('dialog', { class: 'diff review', 'aria-label': 'Review changes' },
    h('div', { class: 'diff-head' }, h('h2', { class: 'diff-title' }, 'Review changes')),
    h('div', { class: 'review-body' },
      h('p', {}, 'Anyone with access to this project can see what you share on ', h('strong', {}, session.codeBranch), '.'),
      h('p', {}, 'Click a name to see what changed.'),
      log.length ? h('section', {}, h('h3', {}, 'Changes saved in this folder earlier'),
        h('ul', {}, log.map((c) => h('li', {}, look({ commit: c.sha }, c.title))))) : null,
      files.length ? h('section', {}, h('h3', {}, 'Files in these changes'),
        h('ul', {}, files.map((file) => h('li', {}, look({ file }, file))))) : null,
      paths.length ? h('p', {}, 'Conflab will save and share every change listed: edits, new files and deleted files.') : null,
      h('p', {}, 'The chat gets one line with your name and the file names. Control does not change.')),
    h('div', { class: 'diff-head' }, cancel, share));
  dialog.addEventListener('close', () => { dialog.remove(); closeReview(tree); }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  cancel.focus();
}

// Where focus goes when the control that had it is gone: the prompt box when I can write,
// else the first control of the bottom bar, else the conversation.
function focusMain() {
  if (!view?.session && screen === 'chat') { els.welcome.querySelector('textarea')?.focus(); return; }
  if (textarea.isConnected && view?.session?.iAmHolder) { textarea.focus(); return; }
  const b = els.bar.querySelector('button:not(:disabled)');
  if (b) b.focus();
  else els.scroller.focus();
}

// ---- the people strip ---------------------------------------------------------------------
// Chips are kept per person and patched in place, so a chip with keyboard focus keeps it.
const personEls = new Map();    // person id -> chip
const everyoneEl = h('button', { type: 'button', class: 'person everyone', onclick: () => setFilter(null) }, 'Everyone');
const aloneEl = h('span', { class: 'alone' }, 'Only you so far. Others join from their own Conflab.');
const inviteEl = h('button', { type: 'button', class: 'invite-btn', onclick: () => openInvite() }, icon('plus'), 'Invite');
function renderPeople() {
  const s = view.session;
  const people = s.people;
  const chat = layout === 'chat';
  els.people.style.setProperty('--people', String(Math.max(1, people.length)));
  everyoneEl.setAttribute('aria-pressed', String(filter === null));
  const wanted = chat ? [everyoneEl] : [];
  for (const p of people) {
    let el = personEls.get(p.id);
    if (!el || (el.tagName === 'BUTTON') !== chat) {
      el = chat ? h('button', { type: 'button', 'data-person': p.id }) : h('div', { 'data-person': p.id });
      if (chat) el.addEventListener('click', () => { const id = el.dataset.person; setFilter(filter === id ? null : id); });
      el.append(h('span', { 'aria-hidden': 'true' }), h('span', { class: 'name' }),
        h('span', { class: 'cue', 'aria-hidden': 'true' }), h('span', { class: 'what' }));
      personEls.set(p.id, el);
    }
    el.className = `person ${colourClass(p.id)}${p.hasControl ? ' has-control' : ''}`;
    el.dataset.state = p.hasControl ? 'holder' : p.requesting ? 'asking' : 'following';
    const [av, name, cue, what] = el.children;
    av.className = `av ${chat ? 'av-20' : 'av-24'} ${colourClass(p.id)}`;
    setText(av, initials(p.name));
    setText(name, p.name);
    const cueKind = p.hasControl ? 'dot' : p.requesting ? 'hand' : '';
    if (cue.dataset.kind !== cueKind) {
      cue.dataset.kind = cueKind;
      cue.className = `cue ${cueKind}`.trim();
      cue.hidden = !cueKind;
      cue.replaceChildren(...(cueKind === 'hand' ? [icon('request')] : []));
    }
    setText(what, personStatus(p, view));
    if (chat) {
      el.setAttribute('aria-pressed', String(filter === p.id));
      el.title = filter === p.id ? 'Show everyone' : `Show only ${p.name}`;
    }
    wanted.push(el);
  }
  const ids = new Set(people.map((p) => p.id));
  for (const id of [...personEls.keys()]) if (!ids.has(id)) personEls.delete(id);
  if (people.length < 3 && chat) wanted.push(inviteEl);   // it is made for two or three people
  if (people.length === 1 && chat) wanted.push(aloneEl);
  syncChildren(els.people, wanted);

  els.lanes.style.setProperty('--people', String(Math.max(1, people.length)));
  setChildren(els.lanes, people.map((p) => h('div', { class: `lane ${colourClass(p.id)}${p.hasControl ? ' holder' : ''}` })));
}

function setFilter(id) {
  filter = id;
  renderPeople();
  applyFilter();
  renderFilterLine();
  renderEmpty();
  checkSeen();
}

// ---- the stream ---------------------------------------------------------------------------
// run: 'solo' | 'first' | 'mid' | 'last' (runPosition). The name sits over the first bubble of a
// run; the avatar (theirs), the tail and the time go with the last.
function buildPrompt(el, item, run) {
  el.dataset.run = run;
  const mine = item.by === view.me?.id;
  const starts = run === 'solo' || run === 'first';
  const ends = run === 'solo' || run === 'last';
  const msg = h('div', { class: 'msg', 'data-flip': String(item.seq) });
  if (starts) {
    msg.append(h('div', { class: 'msg-head' }, h('span', { class: mine ? 'name visually-hidden' : 'name' }, nameOf(item.by))));
  }
  const row = h('div', { class: 'msg-row' });
  if (!mine) row.append(h('span', { class: 'msg-av' }, ends ? avatar(item.by, nameOf(item.by), 28) : null));
  row.append(h('div', { class: 'bubble' }, item.text ?? ''));
  msg.append(row);
  if (item.seq === PENDING) msg.append(h('div', { class: 'msg-meta' }, SENDING_MARK));
  else if (ends) {
    const t = timeEl(item.at);
    if (t) msg.append(h('div', { class: 'msg-meta' }, t));
  }
  el.append(msg);
}

function replyHead(item, at) {
  return h('div', { class: 'reply-head' },
    badged(item.by, nameOf(item.by), 22, 'spark'),
    h('span', { class: 'who' }, replyHeader(item, view)),
    timeEl(at));
}

// The text of AIs and other people, as text.js reads it: elements built here, each word a text node. A link
// opens outside, and its title is where it really goes.
function spansEl(spans) {
  return spans.map((s) => {
    if (typeof s === 'string') return s;
    if (s.type === 'code') return h('code', {}, s.text);
    if (s.type === 'link') return h('a', { href: s.href, title: s.href, target: '_blank', rel: 'noopener noreferrer' }, spansEl(s.spans));
    return h(s.type === 'strong' ? 'strong' : s.type === 'em' ? 'em' : 's', {}, spansEl(s.spans));
  });
}
function blockEl(b) {
  switch (b.type) {
    case 'code': return h('div', { class: 'code' }, h('pre', {}, h('code', {}, b.text)), copyBtn(() => commandText(b.text)));
    // Under the page's own headings.
    case 'heading': return h(`h${Math.min(b.level + 2, 6)}`, {}, spansEl(b.spans));
    case 'rule': return h('hr');
    case 'quote': return h('blockquote', {}, b.blocks.map(blockEl));
    case 'list': return h(b.ordered ? 'ol' : 'ul', { start: b.ordered && b.start !== 1 ? b.start : null },
      b.items.map((item) => h('li', {}, item.flatMap((x, i) => (i === 0 && x.type === 'p' ? spansEl(x.spans) : blockEl(x))))));
    case 'table': {
      const row = (tag, cells) => h('tr', {}, cells.map((c, i) => h(tag, { class: b.align[i] && `to-${b.align[i]}` }, spansEl(c))));
      return h('div', { class: 'table' }, h('table', {}, h('thead', {}, row('th', b.head)), h('tbody', {}, b.rows.map((r) => row('td', r)))));
    }
    default: return h('p', {}, spansEl(b.spans));
  }
}
const blocksEl = (text) => h('div', { class: 'reply-body' }, parseText(text).map(blockEl));
// Text that is still being written: only the blocks that changed are built again, so what is being read,
// or marked with the mouse, stays. `shown` holds what each block shows.
function patchBlocks(body, shown, text) {
  const blocks = parseText(text, { live: true });
  const sigs = blocks.map((b) => JSON.stringify(b));
  let same = 0;
  while (same < sigs.length && sigs[same] === shown[same]) same++;
  while (body.children.length > same) body.lastElementChild.remove();
  append(body, blocks.slice(same).map(blockEl));
  shown.splice(0, shown.length, ...sigs);
  body.querySelector('.caret')?.classList.remove('caret');
  let end = body.lastElementChild;
  while (end?.lastElementChild?.matches('ul, ol, li, blockquote, p, h3, h4, h5, h6')) end = end.lastElementChild;
  end?.classList.add('caret');
}

const markEl = (m) => h('span', { class: `step-mark step-mark-${m}` }, m);

// One line of the trail. Everything goes in as text.
function trailItemEl(item) {
  if (item?.k === 'note' && typeof item.text === 'string') {
    return h('li', { class: 'trail-note' }, blocksEl(item.text), ...stepMarks(item).map(markEl));
  }
  if (item?.k === 'gap') return h('li', { class: 'trail-gap' }, trailGapLine(item.n));
  if (item?.k !== 'step' || typeof item.label !== 'string') return h('li', { hidden: true });
  const line = [h('span', { class: 'label', title: stepLabel(item) }, stepLabel(item)), ...stepMarks(item).map(markEl)];
  if (typeof item.out !== 'string') return h('li', { class: 'trail-step' }, line);
  return h('li', { class: 'trail-step' },
    h('details', {}, h('summary', {}, icon('chevron'), line), h('pre', { class: 'trail-out' }, item.out)));
}

// Brings ol in line with trail, building only the lines that changed, so an output the
// reader has opened stays open while new lines arrive, and when the oldest are left out and
// the rest move up. shown holds what each line shows.
function patchTrail(ol, shown, trail) {
  const sigs = trail.map((item) => JSON.stringify(item ?? null));
  const old = [...ol.children];
  const lines = reuseLines(shown, sigs).map((i, n) => (i < 0 ? trailItemEl(trail[n]) : old[i]));
  syncChildren(ol, lines);
  shown.splice(0, shown.length, ...sigs);
}

function trailBox(trail, ai) {
  const ol = h('ol', { class: 'trail' });
  patchTrail(ol, [], trail);
  return h('details', { class: 'activity trail-box' },
    h('summary', {}, icon('chevron'), h('span', { class: 'label' }, `How ${ai} got here: ${trailSummary(trail)}`)), ol);
}

// ---- "Show in folder": the computer's own file window points at a file of an answer -------------
let filesHere = new Set();       // the files of this session's answers that are in the folder (GET /api/files)
let filesHereSig = '';
let filesHereAsked = 0;
async function loadFilesHere() {
  const asked = ++filesHereAsked;
  try {
    const res = await fetch('/api/files', { headers: { 'X-Conflab-Token': token } });
    const json = res.ok ? await res.json() : null;
    if (asked !== filesHereAsked || !Array.isArray(json?.files)) return;
    filesHere = new Set(json.files);
    keepPlace(() => { for (const b of document.querySelectorAll('.show-file')) b.hidden = !filesHere.has(b.dataset.file); });
  } catch { /* asked again at the next change */ }
}
// What is in the folder changes with an answer, with the session's code and with my own edits.
function checkFilesHere() {
  const s = view?.session;
  if (!s) return;
  const sig = JSON.stringify([s.id, s.items.at(-1)?.seq, s.commit, s.step?.head, s.step?.files, s.running]);
  if (sig === filesHereSig) return;
  filesHereSig = sig;
  loadFilesHere();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && view?.session) loadFilesHere(); });

// words: with "Show in folder" written out; without, only the picture of a folder.
// of: the answer's { commit }, or { review }, the tree of the open review.
function showFileBtn(of, file, words) {
  const name = `Show ${file} in folder`;
  return h('button', {
    type: 'button', class: words ? 'show-file' : 'show-file is-icon', title: name, 'aria-label': name, hidden: !filesHere.has(file), 'data-file': file,
    onclick: (e) => post('/api/show', { ...of, file }, e.currentTarget, { onError: () => {
      loadFilesHere();
      if (!diffDialog?.el.open) return;
      setText(diffDialog.summary, localError);   // in the window, as the page is behind it
      diffDialog.summary.hidden = false;
      localError = null;
    } }),
  }, icon('folder'), words ? h('span', {}, 'Show in folder') : null);
}

// One dialog for the whole page, filled on demand. Only the latest request fills it.
let diffDialog = null;
let diffAsked = 0;
function openDiff(commit, file) {
  // C6: a commit of the project picture is a full sha; its title shows the first 7 characters.
  const isPicture = /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit);
  const shown = isPicture ? commit.slice(0, 7) : commit;
  return showDiff('/api/diff', file ? { commit, file } : { commit }, file ? `${file} in ${shown}` : `Everything in ${shown}`, isPicture ? null : { commit }, commit);
}
// The same window over an open review (`tree`: what it pinned): what: { file } or { commit }, one it lists.
// from: the button, which has the focus again when the window is closed.
function openReviewed(tree, what, title, from) {
  showDiff('/api/review/diff', { tree, ...what }, title, { review: tree });
  diffDialog.el.addEventListener('close', () => from?.focus(), { once: true });
}
// of: whose file it is, for "Show in folder"; null: it has none.
async function showDiff(path, query, title, of, whyOf = null) {
  const { file } = query;
  const asked = ++diffAsked;
  if (!diffDialog) {
    const heading = h('h2', { class: 'diff-title' });
    const body = h('pre', { class: 'diff-body', tabindex: '0' });
    const summary = h('div', { class: 'diff-summary', role: 'status' });
    const meta = h('pre');
    const details = h('details', { class: 'diff-meta' }, h('summary', {}, 'Details from Git'), meta);
    const show = h('span', { class: 'diff-show' });
    const close = h('button', { type: 'button', class: 'btn btn-outline', onclick: () => diffDialog.el.close() }, 'Close');
    const why = h('div', { class: 'diff-why' });
    const el = h('dialog', { class: 'diff', 'aria-label': 'Code changes' }, h('div', { class: 'diff-head' }, heading, show, close), summary, details, body, why);
    document.body.append(el);
    diffDialog = { el, title: heading, show, body, summary, details, meta, why };
  }
  setText(diffDialog.title, title);
  diffDialog.show.replaceChildren(...(file && of ? [showFileBtn(of, file, true)] : []));
  diffDialog.details.open = false;
  diffDialog.details.hidden = diffDialog.summary.hidden = true;
  diffDialog.body.replaceChildren(h('span', { class: 'd-ctx' }, 'Loading…'));
  diffDialog.why.replaceChildren();
  if (!diffDialog.el.open) diffDialog.el.showModal();
  if (whyOf) showWhy(whyOf, asked);
  let text = 'The changes could not be loaded.';
  try {
    const res = await fetch(`${path}?${new URLSearchParams(query)}`, { headers: { 'X-Conflab-Token': token } });
    if (res.ok) text = await res.text();
    else text = (await res.json().catch(() => null))?.error?.message ?? text;
  } catch { /* keep the plain message */ }
  if (asked !== diffAsked) return;
  const patch = file && filePatch(text);
  if (patch) {
    setText(diffDialog.summary, patch.summary);
    setText(diffDialog.meta, patch.metadata);
    diffDialog.details.hidden = diffDialog.summary.hidden = false;
  }
  diffDialog.body.classList.toggle('is-words', !text.includes('\n'));   // a sentence, not a patch
  diffDialog.body.replaceChildren(...diffLines(patch ? patch.body : text).map((l) => h('span', { class: `d-${l.kind}` }, `${l.text}\n`)));
}

// "Why this changed", at the foot of that window: the message and the answer behind the change. Without an
// answer from Conflab there is nothing to say, and the window is as it was.
async function showWhy(commit, asked) {
  let why = null;
  try {
    const res = await fetch(`/api/why?${new URLSearchParams({ commit })}`, { headers: { 'X-Conflab-Token': token } });
    if (res.ok) ({ why } = await res.json());
  } catch { /* as said above */ }
  if (asked !== diffAsked || !why) return;
  const here = view?.session?.id ?? null;
  const drawn = overview?.commits?.[commit];
  const name = drawn ? cardWho(drawn, overview).name : why.by === view?.me?.id ? 'You' : nameOf(why.by);
  const w = whyWords(why, { name, here, from: why.session ? sessionLabel(why.session) : '' });
  if (!w.linked) { diffDialog.why.replaceChildren(h('p', { class: 'why-none' }, w.text)); return; }
  const open = w.open === null ? null : h('button', { type: 'button', class: 'link-btn', onclick: () => {
    diffDialog.el.close();
    if (view?.session?.id !== why.session) return;
    if (screen === 'chat') { revealItem(w.open); return; }
    pendingReveal = { session: why.session, seq: w.open };
    setScreen('chat');
  } }, 'Open in chat');
  diffDialog.why.replaceChildren(h('details', { class: 'why' },
    h('summary', {}, icon('chevron'), h('span', { class: 'why-title' }, 'Why this changed'), h('span', { class: 'why-meta' }, w.meta)),
    h('div', { class: 'why-body' },
      h('div', { class: 'why-head' }, h('p', { class: 'why-asked' }, w.asked), open),
      h('p', { class: w.noPrompt ? 'why-prompt is-missing' : 'why-prompt' }, w.prompt),
      w.replied ? h('p', { class: 'why-reply' }, w.replied) : null,
      w.from ? h('p', { class: 'why-reply' }, w.from) : null)));
}

// What the AI was not allowed to do: one quiet line, folded, with the commands inside.
function deniedEl() {
  const label = h('span', { class: 'label' });
  const list = h('ol');
  const help = h('a', { href: ALLOW_URL, title: ALLOW_URL, target: '_blank', rel: 'noopener noreferrer' }, 'How to allow commands');
  const el = h('details', { class: 'activity denied' }, h('summary', {}, icon('chevron'), label), list, help);
  let n = 0;
  el.update = (what) => {
    setText(label, what.text);
    if (what.list.length < n) { list.replaceChildren(); n = 0; }
    append(list, what.list.slice(n).map((l) => h('li', {}, l)));
    n = what.list.length;
    help.hidden = !what.help;
  };
  return el;
}

function buildReply(el, item) {
  const reply = h('div', { class: 'reply', 'data-flip': String(item.seq) });
  reply.append(replyHead(item, item.at));
  const actions = item.actions ?? [];
  const trail = Array.isArray(item.trail) ? item.trail : [];
  if (trail.length) reply.append(trailBox(trail, aiOf(item)));
  else if (actions.length) {
    reply.append(h('details', { class: 'activity' },
      h('summary', {}, icon('chevron'), h('span', { class: 'label' }, activitySummary(actions))),
      h('ol', {}, actions.map((a) => h('li', { title: a }, a)))));
  }
  if (item.text) reply.append(blocksEl(item.text));
  const foot = h('div', { class: 'reply-foot' });
  for (const f of item.files ?? []) {
    foot.append(item.commit
      ? h('span', { class: 'file-pair' },
        h('button', { type: 'button', class: 'chip file', title: `Show what changed in ${f}`, onclick: () => openDiff(item.commit, f) }, icon('file'), h('span', { class: 'label mono' }, f)),
        showFileBtn({ commit: item.commit }, f, false))
      : h('span', { class: 'chip file', title: f }, icon('file'), h('span', { class: 'label mono' }, f)));
  }
  if (item.commit) foot.append(h('button', { type: 'button', class: 'chip commit', title: `Show everything changed in ${item.commit}`, onclick: () => openDiff(item.commit) }, icon('commit'), h('span', { class: 'label mono' }, item.commit)));
  if (foot.childElementCount) reply.append(foot);
  const cards = previews.cards(item);
  if (cards) reply.append(cards);
  const mine = wroteKept(item, view);
  if (mine) {
    reply.append(h('div', { class: 'wrote-kept' }, h('span', {}, mine.text), mine.stop.map((name) => h('button', {
      type: 'button', class: 'link-btn', title: `${name} is then asked about like any new file. Nothing is shared by this.`,
      onclick: async (e) => {
        if (!await post('/api/keep/stop', { name }, e.currentTarget)) return;
        renderBars();
        els.banner.querySelector(`[data-key="${CSS.escape(`keep-${name}`)}"], [data-key^="keep-"]`)?.focus();
      },
    }, `Stop keeping ${name}`))));
  }
  const denied = notAllowed(item, view);
  if (denied) { const el = deniedEl(); el.update(denied); reply.append(el); }
  if (item.error) {
    reply.append(h('div', { class: 'failure', role: 'note' }, icon('warn'), h('span', {}, item.error)));
    if (hitPlanLimit(item, view)) reply.append(h('a', { class: 'btn btn-solid limit-link', href: USAGE_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Manage usage'));
  }
  const cost = costText(item.costUsd);
  if (cost) reply.append(h('div', { class: 'reply-cost', title: "Claude Code's estimate, not a bill" }, cost));
  el.append(reply);
}

function buildSystem(el, item) {
  const line = systemLine(item, view);
  const wrap = h('div', { class: 'sys-wrap', 'data-flip': String(item.seq) },
    h('div', { class: 'sys' }, h('span', { class: 'what' }, icon(line.icon), h('span', {}, line.text))));
  if (line.note) wrap.append(h('div', { class: 'note' }, h('span', { class: 'quote' }, '“', spansEl(parseLine(line.note)), '”')));
  if (item.kind === 'stopped' && Array.isArray(item.trail) && item.trail.length) wrap.append(trailBox(item.trail, aiOf(item)));
  el.append(wrap);
}

function itemElement(item, run, working) {
  run = run ?? '';
  // A committed sequence is immutable within its history version. Never
  // stringify old reply bodies and tool output on every status change.
  const identity = item.seq === PENDING ? item : view.session.historyVersion;
  const sig = JSON.stringify([identity, run, working, view.session.wroteKept?.[item.seq], nameOf(item.by), nameOf(item.from), nameOf(item.to), colourOf(item.by, view)]);
  let el = itemEls.get(item.seq);
  if (el && itemSigs.get(item.seq) === sig) return el;
  const fresh = !el;
  if (!el) el = h('div', { class: 'item' });
  el.replaceChildren();
  const placement = itemPlacement(item, view, 'columns');
  const person = item.kind === 'pass' || item.kind === 'takeover' || item.kind === 'outside' ? '' : String(item.by ?? '');
  el.className = `item ${person ? colourClass(person) : ''}`.trim();
  if (item.kind !== 'prompt') delete el.dataset.run;
  el.dataset.seq = String(item.seq);
  el.dataset.kind = String(item.kind);
  el.dataset.person = person;
  el.dataset.side = placement.side;
  if (placement.column === 'all') { delete el.dataset.col; el.style.removeProperty('--col'); }
  else { el.dataset.col = String(placement.column); el.style.setProperty('--col', String(placement.column)); }
  if (item.kind === 'prompt') {
    buildPrompt(el, item, run);
    if (working) el.append(workingBox(item));
  } else if (item.kind === 'reply') buildReply(el, item);
  else if (systemLine(item, view)) buildSystem(el, item);
  if (fresh && !firstRender && !prepending) {
    el.classList.add('is-new');
    el.addEventListener('animationend', (e) => { if (e.animationName === 'rise') el.classList.remove('is-new'); });
    announce(item);
  }
  itemEls.set(item.seq, el);
  itemSigs.set(item.seq, sig);
  return el;
}

// A day line, keyed by the seq of the item it sits above (two lines for the same day, after
// an item with an unreadable time, stay two elements).
function dayElement(seq, key, at) {
  const label = dayLabel(at, Date.now());
  let el = dayEls.get(seq);
  if (!el) {
    el = h('div', { 'data-sep': 'day', 'data-day': key },
      h('div', { class: 'sys-wrap', 'data-flip': `day:${seq}` }, h('div', { class: 'sys' }, h('span', { class: 'what' }, label))));
    dayEls.set(seq, el);
  } else {
    el.dataset.day = key;
    setText(el.querySelector('.what'), label);
  }
  return el;
}

// One short line per new item for screen readers; #stream itself is a quiet role="log".
function announce(item) {
  if (item.kind === 'prompt' && item.by === view.me?.id) return;
  const line = announcement(item, view);
  if (!line) return;
  els.announce.append(h('div', {}, line));
  while (els.announce.children.length > 3) els.announce.firstElementChild.remove();
}

// The log as the page shows it: the view's items, then my prompt on its way, if any.
function shownItems() {
  const items = view.session.items;
  return onItsWay ? [...items, { seq: PENDING, kind: 'prompt', by: view.me?.id, text: onItsWay.text }] : items;
}

const older = $('older');
older.addEventListener('click', () => loadEarlier());

// Keep the first visible item in place while prepending a page. A Project
// link or catch-up marker may need multiple pages, rendered in one pass.
let loadingHistory = null;
async function loadEarlier(target = null) {
  const initial = view.session;
  if (!initial?.hasOlder || loadingHistory) return false;
  const same = () => view.session?.id === initial.id && view.session.historyVersion === initial.historyVersion;
  loadingHistory = initial;
  older.setAttribute('aria-disabled', 'true');
  setText(older, 'Loading…');
  const pages = [];
  let before = initial.items[0].seq;
  let hasOlder = true;
  try {
    do {
      const query = new URLSearchParams({ sessionId: initial.id, version: initial.historyVersion, before });
      const res = await fetch(`/api/history?${query}`, { headers: { 'X-Conflab-Token': token } });
      const page = await res.json();
      if (!same()) return false;
      if (!res.ok || !page.items?.length || page.items[0].seq >= before) throw new Error();
      pages.push(page.items);
      before = page.items[0].seq;
      hasOlder = page.hasOlder;
    } while (target != null && hasOlder && target < before);
    const s = view.session;
    if (s.items[0].seq !== initial.items[0].seq) throw new Error();
    const anchor = els.stream.querySelector('[data-seq]:not([hidden])');
    const top = anchor?.getBoundingClientRect().top;
    const focused = document.activeElement === older;
    const prefix = pages.reverse().flat();
    s.items = prefix.concat(s.items);
    s.hasOlder = hasOlder;
    keepHistory = true;
    prepending = true;
    renderStream();
    renderEmpty();
    if (anchor) els.scroller.scrollTop += anchor.getBoundingClientRect().top - top;
    if (focused) {
      const last = filterItems(prefix, filter).at(-1);
      const focus = itemEls.get(last?.seq) ?? anchor ?? els.scroller;
      focus.tabIndex = -1;
      focus.focus({ preventScroll: true });
    }
    return true;
  } catch {
    if (same()) { localError = 'Could not load earlier messages. Try again.'; renderBars(); }
    return false;
  } finally {
    prepending = false;
    loadingHistory = null;
    older.removeAttribute('aria-disabled');
    setText(older, 'Load earlier messages');
  }
}

function lostElement(seq, n) {
  if (!lostEls.has(seq)) lostEls.set(seq, h('div', { 'data-sep': 'lost' }, h('p', { class: 'lost-line' }, icon('warn'), h('span', {}))));
  const el = lostEls.get(seq);
  setText(el.querySelector('span'), lostWords(n));
  return el;
}

function renderStream() {
  const s = view.session;
  older.hidden = !s.hasOlder;
  const way = promptOnItsWay(echo, view);
  echo = way.echo;
  onItsWay = way.bubble;
  // My prompt has reached the log: its bubble and working box stay where they are and become
  // the real item's, rebuilt in place, so nothing is drawn twice and nothing jumps or rises again.
  if (!onItsWay && itemEls.has(PENDING)) {
    const el = itemEls.get(PENDING);
    itemEls.delete(PENDING);
    itemSigs.delete(PENDING);
    const real = s.items[s.items.length - 1];
    if (real?.kind === 'prompt' && real.by === view.me?.id && !itemEls.has(real.seq)) {
      el.classList.remove('is-new');   // its rise is not played a second time on the rebuilt bubble
      itemEls.set(real.seq, el);
      if (work?.seq === PENDING) work.seq = real.seq;
    }
  }
  const items = shownItems();
  els.stream.style.setProperty('--people', String(Math.max(1, s.people.length)));

  // The new divider stays where it first appeared until dismissed.
  const seq = cardOn ? newDividerSeq(view) : null;
  if (!cardOn) { dividerSeq = null; dividerDismissed = false; }
  else if (dividerSeq === null && seq !== null && !dividerDismissed) dividerSeq = seq;

  const visible = filterItems(items, filter);
  const runAt = new Map(visible.map((it, i) => [it.seq, runPosition(visible, i)]));
  const last = items[items.length - 1];
  const wanted = [];
  let prevDay = null;
  for (const [index, it] of items.entries()) {
    if (it.lost) wanted.push(lostElement(it.seq, it.lost));
    const key = dayKey(it.at);
    if (key && key !== prevDay) { wanted.push(dayElement(it.seq, key, it.at)); prevDay = key; }
    if (it.seq === dividerSeq) {
      if (!newEl) newEl = h('div', { 'data-sep': 'new' }, h('div', { class: 'new-line', 'data-flip': 'new' }, h('span', { class: 'tag' }, 'New since you were away')));
      wanted.push(newEl);
    }
    const run = runAt.has(it.seq) ? runAt.get(it.seq) : runPosition(items, index);
    wanted.push(itemElement(it, run, it === last && it.kind === 'prompt'));
  }
  if (s.lostAtEnd) wanted.push(lostElement('end', s.lostAtEnd));
  if (dividerSeq === null) newEl = null;

  syncChildren(els.stream, wanted);
  wanted.forEach((el, i) => el.style.setProperty('--row', String(i + 1)));
  const keep = new Set(wanted);
  const present = new Set(items.map((it) => it.seq));
  for (const k of [...itemEls.keys()]) if (!present.has(k)) { itemEls.delete(k); itemSigs.delete(k); }
  for (const [k, el] of [...dayEls]) if (!keep.has(el)) dayEls.delete(k);
  for (const [k, el] of [...lostEls]) if (!keep.has(el)) lostEls.delete(k);
  if (work && !(last && last.seq === work.seq && last.kind === 'prompt')) work = null;

  applyFilter();
  renderWorking();
}

function applyFilter() {
  const items = shownItems();
  const visible = new Set(filterItems(items, filter).map((it) => it.seq));
  const days = new Set();
  for (const it of items) if (visible.has(it.seq)) days.add(dayKey(it.at));
  for (const el of els.stream.children) {
    let hide = false;
    if (el.dataset.seq === PENDING) hide = !visible.has(PENDING);
    else if (el.dataset.seq) hide = !visible.has(Number(el.dataset.seq));
    else if (el.dataset.sep === 'day') hide = !days.has(el.dataset.day);
    else if (el.dataset.sep === 'new') hide = filter !== null;
    el.hidden = hide;
  }
  // Where a prompt sits in its run depends on what is visible.
  const list = filterItems(items, filter);
  list.forEach((it, i) => {
    if (it.kind !== 'prompt') return;
    const el = itemEls.get(it.seq);
    const run = runPosition(list, i);
    if (el && el.dataset.run !== run) {
      const working = el.querySelector('.working');
      el.replaceChildren();
      buildPrompt(el, it, run);
      if (working) el.append(working);
      itemSigs.delete(it.seq);
    }
  });
}

// The box under a prompt that has no reply yet. Built once per prompt and then patched, so
// the Stop button keeps its focus and the role="status" line only speaks when it changes.
function workingBox(item) {
  if (work?.seq === item.seq) return work.box;
  const head = h('div', { class: 'head-slot' });
  // What the box shows, kept out of the spoken line: `spoken` says it there, without the time,
  // and the end of a command does not speak again (spokenWords).
  const words = h('span', { class: 'words', 'aria-hidden': 'true' });
  // When the step Claude is on started ("since 14:05"): the time, never a running count.
  const since = h('span', { class: 'since', 'aria-hidden': 'true', hidden: true });
  const spoken = h('span', { class: 'visually-hidden' });
  const actionText = h('span', { class: 'label' });
  const action = h('div', { class: 'live-action', hidden: true }, icon('sync'), actionText);
  const trailList = h('ol', { class: 'trail' });
  const trailLabel = h('span', { class: 'label' });
  const trailWrap = h('details', { class: 'activity trail-box', hidden: true },
    h('summary', {}, icon('chevron'), trailLabel), trailList);
  const text = h('div', { class: 'live-text reply-body' });
  const stopText = h('span', {}, 'Stop');
  const stop = h('button', {
    type: 'button', class: 'btn stop-btn', hidden: true, 'data-key': 'stop', onclick: (e) => post('/api/stop', {}, e.currentTarget),
  }, icon('stop'), stopText);
  // My turn, run by another Conflab under my name.
  const elsewhereLine = h('div', { class: 'watch-age', hidden: true });
  // How long ago this computer last heard from the one running the turn: outside the
  // role="status" line, so its counting is never read out.
  const ageLine = h('div', { class: 'watch-age', hidden: true });
  const box = h('div', { class: 'working reply', 'data-flip': `${item.seq}w` }, head,
    h('div', { class: 'state', role: 'status' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), words, since, spoken, stop),
    elsewhereLine, ageLine, action, trailWrap, text);
  work = {
    seq: item.seq, box, head, words, ageLine, watchSeen: null, watchName: '', action, actionText, trailWrap, trailLabel, trailList,
    shownTrail: [], denied: null, text, stop, stopText, elsewhereLine, headSig: '', shownText: null, shownBlocks: [],
    watched: null, since, spoken, said: null, step: { label: null, since: null }, looked: false,
  };
  return box;
}

function renderWorking() {
  const s = view?.session;
  if (!s) return;
  const items = shownItems();
  const last = items[items.length - 1];
  if (!last || last.kind !== 'prompt' || work?.seq !== last.seq) return;
  // My prompt on its way: no run yet, so nothing live, watched or to stop; only the phase.
  const onWay = last.seq === PENDING;
  const mine = last.by === view.me?.id;
  const state = !onWay && mine && s.running && live ? live : null;
  // Someone else's turn, or mine in another Conflab under my name, as that Conflab last sent it:
  // from this view only, never kept.
  const elsewhere = !onWay && turnElsewhere(view);
  const watch = !onWay && (!mine || elsewhere) && s.watch?.by === last.by ? s.watch : null;
  // Kept for this prompt: a snapshot missing for one check changes no name.
  if (watch) work.watched = { tool: watch.tool ?? 'claude' };
  const ai = turnAi(view, last.by, state ?? work.watched);
  const headSig = JSON.stringify([last.by, nameOf(last.by), colourOf(last.by, view), mine, ai]);
  if (work.headSig !== headSig) {
    work.headSig = headSig;
    work.head.replaceChildren(replyHead({ ...last, kind: 'reply', tool: ai === 'ChatGPT' ? 'chatgpt' : 'claude' }, null));
  }
  work.elsewhereLine.hidden = !elsewhere;
  setText(work.elsewhereLine, elsewhere ? elsewhereLine(ai) : '');
  const liveTrail = (state?.trail ?? watch?.trail ?? []).filter(Boolean);
  // The view has no time for a step: it started when this page first saw it, unless it was
  // already open the first time this box was drawn (a reload): then no time is shown.
  const step = currentStep(liveTrail);
  work.step = stepClock(work.step, step, !work.looked, Date.now());
  work.looked = true;
  const says = workingWords({
    phase: onWay ? onItsWay.phase ?? 'checking' : mine && s.sending ? s.sending.phase ?? 'checking' : null,
    starting: !onWay && mine && s.running && s.starting === true,
    status: state?.status || watch?.status || null,
    trail: liveTrail, mine, name: nameOf(last.by), since: work.step.since, ai,
  });
  setText(work.words, says.text);
  work.said = spokenWords(work.said, says);
  setText(work.spoken, work.said);
  setText(work.since, says.since);
  work.since.hidden = !says.since;
  work.watchSeen = watch?.seen ?? null;
  work.watchName = nameOf(last.by);
  renderWatchAge();
  if (watch && !watchTimer) watchTimer = setInterval(renderWatchAge, 1000);
  // The latest action, unless the words above already name it as the command Claude runs.
  const latest = state?.actions[state.actions.length - 1] ?? '';
  work.action.hidden = !latest || latest === step?.label;
  setText(work.actionText, latest);
  work.action.title = latest;
  work.trailWrap.hidden = liveTrail.length === 0;
  // Hidden, the lines stay as they were: a watch missing for one check comes back with every
  // output the reader opened still open.
  if (liveTrail.length) {
    setText(work.trailLabel, `How ${ai} got here: ${trailSummary(liveTrail)}`);
    patchTrail(work.trailList, work.shownTrail, liveTrail);
  }
  // Under the text, where the answer has it too.
  const denied = notAllowed({ by: last.by, tool: ai === 'ChatGPT' ? 'chatgpt' : 'claude', denials: state?.denials }, view);
  if (denied) {
    if (!work.denied) { work.denied = deniedEl(); work.box.append(work.denied); }
    work.denied.update(denied);
  } else if (work.denied) { work.denied.remove(); work.denied = null; }
  const text = state?.text ?? '';
  if (text !== work.shownText) {
    work.shownText = text;
    patchBlocks(work.text, work.shownBlocks, text);
  }
  // On its way, only its wait for the sign-in check can be stopped (Engine.stop).
  work.stop.hidden = onWay ? onItsWay.phase !== 'sign-in' : !stopShown(view, Boolean(state));
  setText(work.stopText, stopLabel(view));
}

// The age line of a watched turn. Also run by watchTimer between views, which it stops once
// no watch is shown.
function renderWatchAge() {
  const at = work?.box.isConnected ? work.watchSeen : null;
  if (work) {
    const age = at === null ? '' : watchAge(at, Date.now(), work.watchName);
    work.ageLine.hidden = !age;
    setText(work.ageLine, age);
  }
  if (at === null && watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
}

function renderFilterLine() {
  if (filter === null) { els.filterLine.hidden = true; return; }
  els.filterLine.hidden = false;
  setChildren(els.filterLine, `Showing only ${nameOf(filter)}. `,
    h('button', { type: 'button', class: 'link-btn t44', onclick: () => setFilter(null) }, 'Show everyone'));
}

let emptySig = '';
function renderEmpty() {
  const s = view.session;
  let parts = null;
  if (!shownItems().length) {
    const rest = s.iAmHolder ? `You have control: tell ${myAi(view)} what to change.` : `${nameOf(s.holder)} has control.`;
    parts = ['session', 'Nobody has prompted yet.', rest];
  } else if (filter !== null && filterItems(s.items, filter).length === 0) {
    parts = ['filter', filter, nameOf(filter), colourOf(filter, view)];
  }
  els.empty.hidden = parts === null;
  const sig = JSON.stringify(parts);
  if (parts === null || sig === emptySig) return;
  emptySig = sig;
  els.empty.className = `empty is-${parts[0]}`;
  if (parts[0] === 'session') {
    setChildren(els.empty, mark(40), h('span', { class: 'lead' }, parts[1]), ' ', h('span', { class: 'rest' }, parts[2]));
  } else {
    setChildren(els.empty, avatar(filter, parts[2], 32), h('span', { class: 'rest' }, `${parts[2]} has not contributed yet.`));
  }
}

// ---- catch-up card ------------------------------------------------------------------------
let cardSig = '';
function renderCard() {
  const c = cardOn ? view.session.catchUp : null;
  const sig = JSON.stringify([c, view.session.people]);
  if (sig === cardSig) return;
  cardSig = sig;
  if (!c) { els.catchup.hidden = true; els.catchup.replaceChildren(); return; }
  els.catchup.hidden = false;
  const filesLine = (files) => h('div', { class: 'files' }, h('span', { class: 'label' }, 'Files:'), ' ',
    files.flatMap((f, i) => [i ? ', ' : null, h('span', { class: 'mono' }, f)]));
  const card = h('div', { class: 'card' },
    h('div', { class: 'card-head' }, mark(20), h('h2', {}, 'While you were away'), h('span', { class: 'count' }, `${c.count} ${c.count === 1 ? 'reply' : 'replies'}`)),
    c.people.map((p) => h('div', { class: `card-person ${colourClass(p.id)}` },
      h('div', { class: 'who' }, avatar(p.id, p.name, 24), h('span', {}, p.name)),
      p.lines.length ? h('ul', {}, p.lines.map((l) => h('li', {}, spansEl(parseLine(l))))) : null,
      p.files.length ? filesLine(p.files) : null)),
    h('div', { class: 'card-actions' },
      h('button', { type: 'button', class: 'btn btn-outline', onclick: showMe }, 'Show me'),
      h('button', {
        type: 'button', class: 'btn btn-solid',
        onclick: async (e) => {
          dividerSeq = null;
          dividerDismissed = true;
          card.classList.add('is-leaving');
          if (await post('/api/seen', { seq: c.upTo }, e.currentTarget)) { scrollToBottom(); focusMain(); }
          else card.classList.remove('is-leaving');
        },
      }, 'Got it')));
  setChildren(els.catchup, h('div', { class: 'catchup-wrap' }, card));
}

async function showMe() {
  const s = view.session;
  if (s.hasOlder && s.items[0].seq > s.lastSeenSeq + 1 && !await loadEarlier(s.lastSeenSeq + 1)) return;
  const target = newEl && newEl.isConnected && !newEl.hidden ? newEl : els.stream;
  const top = target.getBoundingClientRect().top - els.scroller.getBoundingClientRect().top + els.scroller.scrollTop;
  els.scroller.scrollTo({ top: Math.max(0, top - 16), behavior: reducedMotion() ? 'auto' : 'smooth' });
}

// ---- requests for control -----------------------------------------------------------------
let pendingSig = '';
function renderPending() {
  const s = view.session;
  const lines = passTo ? [] : pendingLines(view).filter((l) => l.kind !== 'i-asked');
  const suggested = suggestionRows(view);
  saySuggestions(suggested);
  const rows = passTo ? [] : suggested;
  const answer = passTo ? null : suggestionAnswer(view);
  const asked = checkRows(view);
  sayChecks(asked);
  const checks = passTo ? [] : asked;
  for (const key of [...checkForms.keys()]) if (!asked.some((c) => c.what === 'answer' && `${s.id}:${c.key}` === key)) checkForms.delete(key);
  for (const f of checkForms.values()) f.update();
  const sig = JSON.stringify([lines, s.holder, s.canPass, rows, answer, rows.map((r) => colourOf(r.person, view)), checks, checks.map((c) => [colourOf(c.about, view), checkedWords(c, Date.now())])]);
  if (sig === pendingSig) return;
  pendingSig = sig;
  const key = focusedKey(els.pending);
  const holder = nameOf(s.holder);
  // In a low window only the first of these show without scrolling: someone asking for control is first.
  setChildren(els.pending, lines.map((l) => {
    let text;
    const actions = [];
    if (l.kind === 'asks-me') {
      text = `${l.name} is asking for control`;
      actions.push(h('button', {
        type: 'button', class: `btn btn-person c${l.colour ?? 'x'}`, 'data-key': `pass:${l.person}`,
        disabled: !s.canPass, onclick: () => openPassRow(l.person),
      }, `Pass to ${l.name}`));
      actions.push(h('button', {
        type: 'button', class: 'btn btn-ghost', 'data-key': `decline:${l.person}`,
        onclick: async (e) => { if (await post('/api/decline', { person: l.person }, e.currentTarget)) focusMain(); },
      }, 'Decline'));
    } else {
      text = `${l.name} is asking ${holder} for control`;
    }
    return h('div', { class: 'reading' }, h('div', { class: `req c${l.colour ?? 'x'}${actions.length ? '' : ' no-actions'}` },
      avatar(l.person, l.name, 20),
      h('span', { class: 'what' }, text),
      actions.length ? h('span', { class: 'actions' }, actions) : null));
  }), checks.map(checkEl), rows.map(suggestionEl), answer ? answerEl(answer) : null);
  refocus(els.pending, key);
}

// ---- suggestions --------------------------------------------------------------------------
// Someone without control writes one in the box under "has control"; it waits above the bar.
const addedToDraft = new Set();
function suggestionEl(r) {
  const end = async (how, button) => {
    // At once, and once: also when the answer to it gets lost on the way.
    const mark = `${view.session.id}:${r.key}`;
    if (how === 'added' && !addedToDraft.has(mark)) { addedToDraft.add(mark); addToDraft(view.session.id, r.text); }
    const row = button.closest('.suggestion');
    for (const b of row.querySelectorAll('button')) b.disabled = true;
    const ok = await post('/api/suggest/end', { person: r.person, n: r.n, how });
    for (const b of row.querySelectorAll('button')) b.disabled = false;
    if (ok && focusLost()) focusMain();
  };
  const act = (how, label, cls, sign) => h('button', { type: 'button', class: `btn ${cls}`, 'data-key': `${how}:${r.key}`, onclick: (e) => end(how, e.currentTarget) }, sign ? icon(sign) : null, label);
  return h('div', { class: 'reading' }, h('div', { class: `suggestion ${colourClass(r.person)}` },
    h('div', { class: 'top' }, avatar(r.person, r.name, 20), h('span', { class: 'who' }, r.title),
      r.spot ? h('button', { type: 'button', class: 'link-btn spot-btn', onclick: (e) => previews.showSpot(r.spot, e.currentTarget) }, 'Show the spot') : null,
      r.can === 'answer' ? h('span', { class: 'actions' }, act('dismissed', 'Dismiss', 'btn-ghost'), act('added', 'Add to draft', 'btn-outline', 'plus')) : null,
      r.can === 'withdraw' ? h('span', { class: 'actions' }, act('withdrawn', 'Take back', 'btn-ghost')) : null),
    h('p', { class: 'text' }, r.text)));
}
const answerEl = (a) => h('div', { class: 'reading' }, h('p', { class: 'suggestion-answer', title: a.of }, a.text));

// ---- asking someone to check ----------------------------------------------------------------
// The form of an answer is kept while the page is drawn again around it.
const checkForms = new Map();   // session id:key -> { el, update }

function checkForm(c) {
  const mark = `${view.session.id}:${c.key}`;
  if (checkForms.has(mark)) return checkForms.get(mark).el;
  const { session } = view;
  let how = null;
  let seen = null;              // the version in the folder when the answer was chosen
  let sending = false;
  const version = h('p', { class: 'hint' });
  const choices = CHECK_RESULTS.map(([value, label]) => ({ value, el: h('button', {
    type: 'button', class: 'btn btn-outline', 'aria-pressed': 'false', 'data-key': `check-${value}:${c.key}`, onclick: () => {
      how = how === value ? null : value;
      seen = view.session.commit;
      form.update();
      if (how) { note.focus({ preventScroll: true }); more.scrollIntoView({ block: 'nearest' }); }
    } }, label) }));
  const note = h('textarea', { class: 'field', rows: '2', maxlength: '1000', 'data-key': `check-note:${c.key}`, oninput: () => form.update() });
  const error = h('p', { class: 'dec-error', role: 'alert' });
  const share = h('button', { type: 'submit', class: 'btn btn-solid' }, 'Share result');
  const more = h('div', { class: 'more', hidden: true }, note, error, h('div', { class: 'row' },
    h('p', { class: 'hint' }, 'Everyone in the project can read it. The AI gets it only if the person in control sends it.'), share));
  const el = h('form', { class: 'check-form', onsubmit: async (e) => {
    e.preventDefault();
    if (share.disabled) return;
    sending = true;
    setText(error, '');
    form.update();
    const ok = await decide('/api/check/answer', { person: c.person, n: c.n, how, note: note.value, seen }, { say: error, session });
    sending = false;
    if (!ok) seen = view?.session?.commit ?? null;
    if (view?.session?.id === session.id) form.update();
    if (focusLost()) (ok ? focusMain() : note.focus());
  } }, version, h('div', { class: 'choices', role: 'group', 'aria-label': 'Your answer' }, choices.map((b) => b.el)), more);
  const form = { el, update() {
    const now = checkVersion(c, view);
    setText(version, now.text);
    if (!now.try && how !== 'cannot' && !sending) how = null;
    for (const b of choices) {
      b.el.disabled = sending || (b.value !== 'cannot' && !now.try);
      b.el.setAttribute('aria-pressed', String(b.value === how));
    }
    more.hidden = !how;
    note.placeholder = how === 'fix' ? 'What went wrong?' : how === 'cannot' ? 'Why not? (optional)' : 'What did you try? (optional)';
    note.setAttribute('aria-label', note.placeholder);
    note.readOnly = sending;
    share.disabled = sending || !how || (how === 'fix' && !note.value.trim());
  } };
  checkForms.set(mark, form);
  form.update();
  return el;
}

function checkEl(c) {
  const act = (name, label, look, run) => h('button', { type: 'button', class: `btn ${look}`, 'data-key': `check-${name}:${c.key}`, onclick: async (e) => {
    if (await run(e.currentTarget) && focusLost()) focusMain();
  } }, label);
  const close = (button) => post('/api/check/close', { person: c.person, n: c.n, answered: c.how !== null }, button);
  const actions = c.what === 'wait' ? [act('back', 'Take back', 'btn-ghost', close)]
    : c.what === 'result' ? [act('close', 'Close', 'btn-ghost', close),
      c.how === 'cannot' || !c.current ? act('again', 'Ask again', 'btn-outline', async (button) => await post('/api/check/ask', { to: c.to, text: c.text }, button) && close(button)) : null,
      c.how === 'fix' && view.session.iAmHolder ? act('draft', 'Add to draft', 'btn-outline', () => { addToDraft(view.session.id, checkDraft(c, view)); return true; }) : null] : [];
  return h('div', { class: 'reading' }, h('div', { class: `suggestion check is-${c.how ?? c.what} ${colourClass(c.about)}` },
    h('div', { class: 'top' }, avatar(c.about, c.name, 20), h('span', { class: 'who' }, c.title), actions.length ? h('span', { class: 'actions' }, actions) : null),
    h('p', { class: 'text' }, c.text),
    c.note ? h('p', { class: 'text note' }, c.note) : null,
    c.what === 'answer' ? checkForm(c) : h('p', { class: 'hint' }, checkedWords(c, Date.now()))));
}

let checksKnown = null;         // { session, keys }
function sayChecks(rows) {
  const { id } = view.session;
  const news = rows.filter((r) => r.what !== 'wait').map((r) => [`${r.key}:${r.what}`, r.title]);
  if (checksKnown?.session === id) for (const [key, title] of news) if (!checksKnown.keys.has(key)) els.announce.append(h('div', {}, title));
  checksKnown = { session: id, keys: new Set(news.map(([key]) => key)) };
}

// What to try is typed here; whoever is asked sees it above their message box.
function openCheck(text = '') {
  const { session } = view;
  const others = session.people.filter((p) => !p.isMe);
  if (!others.length) return;
  const what = h('textarea', { class: 'field', rows: '3', maxlength: '500', required: true, placeholder: 'For example: finish a quiz on your phone and see whether the score is right' });
  what.value = text.slice(0, 500);
  const who = h('select', { class: 'field' }, others.map((p) => h('option', { value: p.id }, p.name)));
  const error = h('p', { class: 'dec-error', role: 'alert' });
  const go = h('button', { type: 'submit', class: 'btn btn-solid' });
  const name = () => others.find((p) => p.id === who.value)?.name;
  const say = () => setText(go, `Ask ${name()}`);
  who.addEventListener('change', say);
  say();
  const from = document.activeElement;
  const dialog = h('dialog', { class: 'panel', 'aria-labelledby': 'check-title' }, h('h2', { id: 'check-title' }, 'Ask someone to check'),
    h('form', { class: 'start-form', onsubmit: async (e) => {
      e.preventDefault();
      go.disabled = true;
      const ok = await decide('/api/check/ask', { to: who.value, text: what.value }, { say: error, session });
      go.disabled = false;
      if (ok) dialog.close();
    } }, others.length > 1 ? h('label', {}, 'Who', who) : null, h('label', {}, `What should ${others.length > 1 ? 'they' : name()} try?`, what),
    h('p', { class: 'hint' }, `It is about the session's code now, version ${session.commit}.${session.running ? ' What the AI is changing at the moment is not in it.' : ''}${
      ['local-changes', 'local-commits'].includes(session.step?.reason) ? ' Your own changes that you have not shared are not in it.' : ''} Nothing runs by itself on their computer. Everyone in the project can read this.`),
    error, h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => dialog.close() }, 'Cancel'), go)));
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (focusLost()) (from?.isConnected && from.offsetParent ? from : decOpen ? decTitle : decBtn).focus();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  what.focus();
}

// What others suggest is read out once, when it comes in.
let suggestedKnown = null;      // { session, keys }
function saySuggestions(rows) {
  const { id } = view.session;
  const known = suggestedKnown?.session === id ? suggestedKnown.keys : null;
  if (known) for (const r of rows) if (!r.mine && !known.has(r.key)) els.announce.append(h('div', {}, `${r.title}: ${r.text}`));
  suggestedKnown = { session: id, keys: new Set(rows.map((r) => r.key)) };
}

const suggestText = h('textarea', { rows: '1', class: 'field', maxlength: '2000' });
const suggestBtn = h('button', { type: 'button', class: 'btn btn-outline' }, 'Share');
const suggestHint = h('p', { class: 'hint', hidden: true });
const suggestBox = h('div', { class: 'suggest' }, h('div', { class: 'line' }, suggestText, suggestBtn), suggestHint);
const suggestDrafts = new Map();   // session id -> what is typed and not shared
let suggestFor = null;
let suggesting = false;
function drawSuggest() {
  const { id, holder } = view.session;
  if (suggestFor !== id) {
    if (suggestFor) suggestDrafts.set(suggestFor, suggestText.value);
    suggestFor = id;
    suggestText.value = suggestDrafts.get(id) ?? '';
  }
  const name = nameOf(holder);
  suggestText.placeholder = `Suggest something to ${name}`;
  suggestText.setAttribute('aria-label', `Suggest something to ${name}`);
  setText(suggestHint, `Everyone in the project can read it. The AI gets it only if ${name} sends it.`);
  sizeSuggest();
}
function sizeSuggest() {
  const typed = suggestText.value.trim() !== '';
  suggestBtn.disabled = !typed || suggesting;
  suggestHint.hidden = !typed;
  suggestText.style.height = 'auto';
  suggestText.style.height = `${suggestText.scrollHeight + 2}px`;
}
async function shareSuggestion() {
  const text = suggestText.value;
  const { session } = view;
  if (!text.trim() || suggesting) return;
  suggesting = true;
  suggestText.readOnly = true;
  sizeSuggest();
  const ok = await post('/api/suggest', { text }, null, { session });
  suggesting = false;
  suggestText.readOnly = false;
  if (ok) {
    if (suggestFor === session.id) suggestText.value = '';
    else suggestDrafts.delete(session.id);
  }
  sizeSuggest();
  takeSuggestDraft();
}
// I got control while I was writing one: the words go on in the prompt box.
function takeSuggestDraft() {
  const id = view?.session?.id;
  if (suggesting || !id || composerState(view, Date.now()) !== 'write') return;
  const text = (suggestFor === id ? suggestText.value : suggestDrafts.get(id) ?? '').trim();
  if (!text) return;
  if (suggestFor === id) suggestText.value = '';
  suggestDrafts.delete(id);
  addToDraft(id, text, { focus: false });   // the Enter that was to share it must not send it to the AI
}
suggestText.addEventListener('input', sizeSuggest);
suggestText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); shareSuggestion(); }
});
suggestBtn.addEventListener('click', shareSuggestion);

// Under what is in the prompt box of session `id` already.
function addToDraft(id, text, { focus = true } = {}) {
  const current = id === draftId ? textarea.value : drafts.get(id) ?? '';
  const value = current.trim() ? `${current.trimEnd()}\n\n${text}` : text;
  if (id !== draftId) { drafts.set(id, value); return; }
  textarea.value = value;
  grow();
  updateSend();
  if (focus && textarea.isConnected) textarea.focus();
}

async function cancelRequest(e) {
  if (await post('/api/request/cancel', {}, e.currentTarget)) els.bar.querySelector('[data-key="request"]')?.focus();
}

// ---- the bottom bar -----------------------------------------------------------------------
const textarea = h('textarea', { rows: '2', 'aria-label': 'Your next prompt' });
const sendBtn = h('button', { type: 'button', class: 'send t44' }, icon('send'));
// After my last prompt failed (a usage limit, say, now that I have switched models), it can
// be sent again as it was.
const retryBtn = h('button', { type: 'button', class: 'btn btn-outline retry' }, icon('sync'), h('span', { class: 'label' }, 'Try again'));
retryBtn.hidden = true;
const compose = h('div', { class: 'compose' }, textarea, retryBtn, sendBtn);
// Who the box writes to.
function nameComposer() {
  const ai = myAi(view);
  textarea.placeholder = `Tell ${ai} what to change next`;
  sendBtn.setAttribute('aria-label', `Send to ${ai}`);
  sendBtn.title = `Send to ${ai} (Enter). Shift+Enter starts a new line.`;
  retryBtn.title = `Send your last prompt to ${ai} again`;
}

// Drafts live in this page only. An async completion always names the
// originating box, including while the Project screen hides the chat.
const drafts = new Map();
let draftId = null;
function showDraft(id) {
  if (draftId === id) return;
  if (draftId && textarea.value) drafts.set(draftId, textarea.value);
  draftId = id;
  textarea.value = drafts.get(id) ?? '';
  drafts.delete(id);
}
function restoreDraft(id, text) {
  const current = id === draftId ? textarea.value : drafts.get(id);
  const value = current?.trim() ? `${text}\n\n${current}` : text;
  if (id !== draftId) drafts.set(id, value);
  else {
    textarea.value = value;
    grow();
    updateSend();
  }
}

function grow() {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight}px`;
}
// The text of my prompt when it is the last one and its reply is an error.
function failedPrompt() {
  const items = view?.session?.items ?? [];
  const reply = items[items.length - 1];
  const prompt = items[items.length - 2];
  if (reply?.kind !== 'reply' || !reply.error || prompt?.kind !== 'prompt') return null;
  return prompt.by === view.me?.id && prompt.text ? prompt.text : null;
}
function updateSend() {
  const blocked = !view?.session?.canPrompt || passTo || switching || posting || uploading > 0;
  sendBtn.disabled = !textarea.value.trim() || blocked;
  retryBtn.hidden = !failedPrompt() || blocked;
}
// A POST /api/prompt of this page is on its way (the view's session.sending is the engine's
// own word for the send, on this computer).
let posting = false;
let uploading = 0;
const send = () => sendText(textarea.value, true);
// The prompt shows at once, as my bubble marked "Sending…", and the box is cleared. The echo
// lives no longer than the POST: whatever its answer, it is dropped after it. If the send fails,
// the text goes back in the box (in front of anything typed since) and the error shows.
async function sendText(text, fromBox) {
  if (!text.trim() || !view?.session?.canPrompt || passTo || switching || posting || uploading > 0) return;
  posting = true;
  const s = view.session;
  echo = { text: text.trim(), after: s.items.length ? s.items[s.items.length - 1].seq : 0, session: s.id, seen: false };
  if (fromBox) {
    textarea.value = '';
    grow();
  }
  updateSend();
  render();
  scrollToBottom();
  const cardShowing = !!s.catchUp;
  const upTo = s.catchUp?.upTo;
  // Stopped while it waited for the sign-in check: the text is back in the box, and nothing went wrong.
  const onError = (code) => { if (code === 'stopped') localError = null; };
  const ok = await post('/api/prompt', { text }, null, { session: s, onError });
  posting = false;
  echo = null;
  if (ok && view?.session?.id === s.id && view.session.stint === s.stint) {
    dividerSeq = null;
    dividerDismissed = true;
    scrollToBottom();
    if (cardShowing) await post('/api/seen', { seq: upTo }, null, { background: true, session: s });
  } else if (!ok && fromBox) {
    restoreDraft(s.id, text);
  }
  render();
}
textarea.addEventListener('input', () => { grow(); updateSend(); });
// Enter sends; Shift+Enter is a new line. Not while an input method is still composing.
textarea.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); }
});
sendBtn.addEventListener('click', send);
retryBtn.addEventListener('click', () => { const t = failedPrompt(); if (t) sendText(t, false); });

// A pasted image is saved on this computer and a marker for it goes into the prompt.
const readBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(file);
});
function insertAtCursor(text) {
  const { selectionStart: a, selectionEnd: b, value } = textarea;
  const before = a > 0 && !/\s$/.test(value.slice(0, a)) ? ' ' : '';
  const after = b < value.length && !/^\s/.test(value.slice(b)) ? ' ' : '';
  textarea.setRangeText(before + text + after, a, b, 'end');
  grow();
  updateSend();
}
textarea.addEventListener('paste', async (e) => {
  const files = [...(e.clipboardData?.items ?? [])]
    .filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
  if (!files.length) return;
  e.preventDefault();
  const session = view.session;
  for (const file of files) {
    uploading++;
    updateSend();
    try {
      if (file.size > 5 * 1024 * 1024) {
        localError = 'An image must be smaller than 5 MB.';
        render();
        continue;
      }
      const r = await post('/api/image', { type: file.type, data: await readBase64(file) }, null, { session });
      if (r?.image) {
        const marker = `[image: ${r.image}]`;
        if (draftId === session.id) insertAtCursor(marker);
        else drafts.set(session.id, [drafts.get(session.id), marker].filter(Boolean).join(' '));
      }
    } catch {
      localError = 'That image could not be read.';
      render();
    } finally {
      uploading--;
      updateSend();
    }
  }
});

// The bar's parts stay put while their state does: the prompt box is never taken out and
// put back while I can write, the pass row (and its note) is built once per person it
// passes to, and other parts are rebuilt only when what they show changes.
const footSlot = h('div', { class: 'foot-slot' });
let footEl = null;
let footElSig = '';
let passRow = null;             // { key, el }
let askSig = '';

function openPassRow(id) {
  if (switching || posting || !view.session.canPass) return;
  passTo = id;
  keepPlace(renderBar);
  els.bar.querySelector('.pass-row input')?.focus();
}

// What the next person's AI will be given, in the pass row. It can change while the row is open.
const passKnow = h('div', { class: 'pass-know' });
function drawPassFacts(t) {
  const know = passFacts(view, t);
  const sig = JSON.stringify(know);
  if (passKnow.dataset.sig === sig) return;
  passKnow.dataset.sig = sig;
  setChildren(passKnow, know ? [h('p', {}, know.title), h('ul', {}, know.facts.map((f) => h('li', {}, icon('check'),
    h('span', {}, f.text, f.more ? h('span', { class: 'muted' }, `. ${f.more}`) : null))))] : []);
}

function passRowFor(t) {
  const session = view.session;
  const key = JSON.stringify([session.id, session.stint, t.id, t.name, t.colour]);
  if (passRow?.key === key) return passRow.el;
  const note = h('input', { class: 'field', type: 'text', placeholder: 'Add a note (optional)', 'aria-label': `Note for ${t.name}`, maxlength: '500' });
  const go = h('button', { type: 'button', class: `btn btn-person btn-big c${t.colour ?? 'x'}` }, icon('pass'), `Pass control to ${t.name}`);
  const cancel = () => {
    if (passing) return;
    const back = passTo;
    passTo = null;
    renderBar();
    const original = els.pending.querySelector(`[data-key="pass:${CSS.escape(back)}"]`)
      ?? els.bar.querySelector(`.pass-btn[data-to="${CSS.escape(back)}"]`);
    (original ?? textarea).focus();
  };
  let passing = false;          // Enter twice, or Enter and a click, sends one pass
  const doPass = async () => {
    if (passing || switching || !view.session?.canPass) return;
    passing = true;
    note.readOnly = cancelBtn.disabled = true;
    try {
      if (await post('/api/pass', { to: t.id, note: note.value }, go, { session }) && session.id === view.session?.id) {
        passTo = null;
        renderBar();
        focusMain();
      }
    } finally {
      passing = false;
      note.readOnly = cancelBtn.disabled = false;
    }
  };
  go.addEventListener('click', doPass);
  note.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); doPass(); }
  });
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-big', onclick: cancel }, 'Cancel');
  const el = h('div', { class: 'pass-row', onkeydown: (e) => {
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  } },
    h('div', { class: 'line' },
      note, go, cancelBtn), passKnow,
    h('p', { class: 'hint' }, 'They write the next prompt. Passing control shares none of your own changes in this folder.'));
  passRow = { key, el };
  return el;
}

function writeFoot(s) {
  const me = view.me;
  const targets = passTargets(view).filter((t) => !t.asked);
  const plan = planInUse(view);
  const sig = JSON.stringify([me, colourOf(me.id, view), s.canPass, targets, plan]);
  if (footEl && sig === footElSig) return footEl;
  footElSig = sig;
  footEl = h('div', { class: 'bar-foot' },
    h('span', { class: `you-pill ${colourClass(me.id)}` }, avatar(me.id, me.name, 20),
      h('span', { class: 'label' }, 'You have control'), h('span', { class: 'label-short', 'aria-hidden': 'true' }, 'You')),
    plan ? planLine('') : null);
  if (targets.length) {
    footEl.append(h('span', { class: 'push' }, targets.map((t) => {
      const label = `Pass to ${t.name}`;
      return h('button', {
        type: 'button', class: `btn pass-btn c${t.colour ?? 'x'}`, disabled: !s.canPass, 'data-to': t.id, 'data-key': `to:${t.id}`, 'aria-label': label,
        onclick: () => openPassRow(t.id),
      }, avatar(t.id, t.name, 20),
      h('span', { class: 'label' }, label), h('span', { class: 'label-short', 'aria-hidden': 'true' }, `Pass to ${t.name.split(/\s+/)[0]}`), icon('pass'));
    })));
  }
  return footEl;
}

function renderBar() {
  const s = view?.session;
  const state = composerState(view, Date.now());
  const requestFocused = ['request', 'take', 'cancel'].includes(focusedKey(els.bar));
  if (state !== 'write' || !s?.canPass) passTo = null;
  if (passTo && !passTargets(view).some((t) => t.id === passTo)) passTo = null;
  if (!passTo) passRow = null;
  if (s) renderPending();
  const was = barState;
  barState = state;
  clearTimeout(canTakeTimer);
  let countdown = '';
  if (state === 'requested' && s.myRequest && !s.myRequest.declined) {
    const wait = Date.parse(s.myRequest.canTakeAt) - Date.now();
    if (Number.isFinite(wait)) {
      const seconds = Math.ceil(wait / 1000);
      countdown = `You can take control in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.`;
      canTakeTimer = setTimeout(() => { if (view?.session && screen === 'chat') renderBar(); }, Math.min(1000, wait + 50));
    }
  }
  // "Still working" is only true for as long as that is seen.
  if (state === 'can-take' && takeWords(view).working) {
    canTakeTimer = setTimeout(() => { if (view?.session && screen === 'chat') renderBar(); }, 5000);
  }
  updateSend();
  const bar = els.bar;
  // The shell carries my colour (send button, focus ring, "Take control") and its state.
  const shell = ['bar', `bar-${state}`, view?.me ? colourClass(view.me.id) : 'cx'];
  if (bar.classList.contains('just-unlocked')) shell.push('just-unlocked');
  const shellClass = shell.join(' ');
  if (bar.className !== shellClass) bar.className = shellClass;
  if (state === 'none') { bar.replaceChildren(); askSig = ''; return; }

  if (state === 'write') {
    askSig = '';
    nameComposer();
    if (bar.firstChild !== compose || bar.children.length !== 2) bar.replaceChildren(compose, footSlot);
    if (was !== 'write') grow();
    takeSuggestDraft();
    if (requestFocused) textarea.focus({ preventScroll: true });
    const key = focusedKey(footSlot);
    const target = passTo ? passTargets(view).find((x) => x.id === passTo) : null;
    if (target) drawPassFacts(target);
    const want = target ? passRowFor(target) : writeFoot(s);
    if (footSlot.firstChild !== want) footSlot.replaceChildren(want);
    sendBtn.hidden = !!passTo;
    refocus(footSlot, key);
  } else {
    const holder = s.people.find((p) => p.hasControl);
    const holderName = holder?.name ?? nameOf(s.holder);
    const take = state === 'can-take' ? takeWords(view) : null;
    const sig = JSON.stringify([state, holderName, s.holder, colourOf(s.holder, view), s.myRequest?.declined, take]);
    if (sig !== askSig || bar.firstChild?.classList?.contains('ask') !== true) {
      askSig = sig;
      const key = focusedKey(bar);
      let big;
      let small;
      let action = null;
      const declined = !!s.myRequest?.declined;
      const kind = state === 'request' ? 'is-request' : state === 'can-take' ? 'is-can-take' : declined ? 'is-declined' : 'is-requested';
      if (state === 'request') {
        big = `${holderName} has control`;
        small = 'You can read along, or ask to take over.';
        action = h('button', {
          type: 'button', class: 'btn btn-solid btn-big', 'data-key': 'request',
          onclick: async (e) => { if (await post('/api/request', {}, e.currentTarget)) els.bar.querySelector('[data-key="cancel"]')?.focus(); },
        }, icon('request'), 'Request control');
      } else if (state === 'requested') {
        big = `You asked ${holderName} for control`;
        small = declined ? `${holderName} declined for now.` : `Waiting for ${holderName} to pass it.`;
        if (!declined) action = h('span', { class: 'dots wait', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
      } else {
        big = take.title;
        small = take.line;
        action = h('button', {
          type: 'button', class: `btn btn-person btn-big ${colourClass(view.me?.id)}`, 'data-key': 'take',
          onclick: async (e) => {
            if (!window.confirm(`Take control from ${holderName}? ${take.working ? `${take.title} ` : ''}Work not yet saved by ${holderName} will be left out.`)) return;
            if (await post('/api/take', {}, e.currentTarget)) focusMain();
          },
        }, icon('takeover'), take.button);
      }
      const smallEl = h('div', { class: 'small' }, h('span', {}, countdown || small));
      if (state !== 'request') {
        smallEl.append(h('button', { type: 'button', class: 'link-btn t44', 'data-key': 'cancel', onclick: cancelRequest }, 'Cancel'));
      }
      const asked = state !== 'request';
      syncChildren(bar, [h('div', { class: `ask ${kind} ${colourClass(s.holder)}` },
        asked ? badged(s.holder, holderName, 36, 'request') : avatar(s.holder, holderName, 36),
        h('div', { class: 'words' }, h('div', { class: 'big' }, big), smallEl),
        action), suggestBox]);
      refocus(bar, key);
    } else if (countdown) setText(bar.querySelector('.small span'), countdown);
    drawSuggest();
  }
  if (state === 'write' && was !== null && was !== 'write' && !firstRender) {
    bar.classList.add('just-unlocked');
    setTimeout(() => bar.classList.remove('just-unlocked'), 600);
  }
}

// ---- decisions ----------------------------------------------------------------------------
// The session's list (view.session.decisions): beside the conversation, or over the whole screen
// on a narrow one. Its entries also stand under the answer they came with. A form is made once,
// when it is opened, and kept until it is saved or closed: an update never touches what is typed.
const DECISIONS_KEY = 'conflab.decisions';
const decBtn = $('dec-btn');
const decBtnText = h('span', {});
decBtn.append(icon('list'), decBtnText);
const decPanel = $('decisions');
const decTitle = h('h2', { id: 'dec-title', tabindex: '-1' }, 'Decisions');
const decHolder = h('span', {});
const decNote = h('p', { class: 'dec-note', id: 'dec-note', role: 'status', hidden: true });
const decPublic = h('p', { class: 'dec-public', hidden: true }, 'This project is public: anyone can read this list.');
const decError = h('p', { class: 'dec-error', role: 'alert' });
const decSaid = h('p', { class: 'visually-hidden', role: 'status' });
const decEmpty = h('p', { class: 'dec-empty' });
const section = (title) => {
  const head = h('h3', { class: 'dec-head' }, title);
  const list = h('ul', { class: 'dec-list' });
  return { head, list, el: h('section', { hidden: true }, head, list) };
};
const decWaiting = section('');
const decList = h('ul', { class: 'dec-list' });
const decReplaced = section('Replaced');
const decRemovedList = h('ul', { class: 'dec-list' });
const decRemovedLabel = h('span', { class: 'label' });
const decRemoved = h('details', { class: 'activity dec-removed', hidden: true }, h('summary', {}, icon('chevron'), decRemovedLabel), decRemovedList);
const decChecksList = h('ul', { class: 'dec-list' });
const decChecksLabel = h('span', { class: 'label' });
const decChecks = h('details', { class: 'activity dec-removed', hidden: true }, h('summary', {}, icon('chevron'), decChecksLabel), decChecksList);
let decChecksSig = '';
const decRows = h('div', { class: 'dec-rows' }, decWaiting.el, decEmpty, decList, decReplaced.el, decRemoved, decChecks);
const decScroll = h('div', { class: 'dec-scroll' }, decRows);
const decAdd = h('button', { type: 'button', class: 'btn btn-outline', 'data-key': 'add', onclick: () => openForm() }, 'Add a decision');
const decBring = h('button', { type: 'button', class: 'link-btn t44', onclick: () => openOutside() }, 'Bring in an outside chat');
const decCheck = h('button', { type: 'button', class: 'link-btn t44', onclick: () => openCheck() }, 'Ask for a check');
const decFoot = h('div', { class: 'dec-foot' }, decAdd, decBring, decCheck);
decPanel.append(h('div', { class: 'dec-top' }, h('div', { class: 'dec-title' }, decTitle, decHolder,
  h('button', { type: 'button', class: 'icon-btn t44', 'aria-label': 'Close Decisions', title: 'Close', onclick: () => showList(false) }, icon('close'))),
h('p', { class: 'dec-what' }, 'Every AI in this session gets this whole list.'), decPublic, decNote, decError), decScroll, decFoot, decSaid);

const decNarrow = matchMedia('(max-width: 899px)');
const decDialog = h('dialog', { class: 'dec-full', 'aria-labelledby': 'dec-title' });
document.body.append(decDialog);
const decSlot = document.createComment('decisions');
decPanel.before(decSlot);
let decOpen = false;
try { decOpen = !decNarrow.matches && localStorage.getItem(DECISIONS_KEY) === 'open'; } catch { /* private mode */ }

// What belongs to one session's list on this page: the ids known (null: none drawn yet), the open
// forms (`add`, and `edit` by id), the entries I took out (id -> 'in' or 'waiting'), which keep their
// place until the list is closed, and what is being saved (id -> a word for it).
const decLists = new Map();
function decState() {
  const { id } = view.session;
  if (!decLists.has(id)) decLists.set(id, { known: null, add: null, edit: new Map(), gone: new Map(), saving: new Map() });
  return decLists.get(id);
}
const decRowEls = new Map();    // key -> { el, sig }

// Keeps what is read of the conversation where it is while `change` gives it another width or height.
function keepPlace(change) {
  const bottom = atBottom();
  const { top } = els.scroller.getBoundingClientRect();
  const anchor = [...els.stream.children].find((el) => !el.hidden && el.getBoundingClientRect().bottom > top);
  const at = anchor?.getBoundingClientRect().top;
  change();
  if (bottom) scrollToBottom();
  else if (anchor) els.scroller.scrollTop += anchor.getBoundingClientRect().top - at;
}

function placeList() {
  if (decNarrow.matches !== (decPanel.parentNode === decDialog)) {
    if (decNarrow.matches) decDialog.append(decPanel);
    else decSlot.after(decPanel);
  }
  const shown = decOpen && !decBtn.hidden;
  decPanel.hidden = !shown;
  els.main.classList.toggle('has-decisions', shown && !decNarrow.matches);
  if (!shown || !decNarrow.matches) { if (decDialog.open) decDialog.close(); }
  decBtn.setAttribute('aria-expanded', String(shown));
}
function showList(on) {
  if (on === decOpen) return;
  if (on) previews.close();
  decOpen = on;
  setText(decError, '');
  if (!on && view?.session) decState().gone.clear();
  if (!decNarrow.matches) { try { localStorage.setItem(DECISIONS_KEY, on ? 'open' : 'closed'); } catch { /* private mode */ } }
  const inside = decPanel.contains(document.activeElement);
  keepPlace(placeList);
  if (on) {
    renderDecisions();
    decScroll.scrollTop = 0;
    if (decNarrow.matches) decDialog.showModal();
    decTitle.focus({ preventScroll: true });
  } else if (inside) decBtn.focus();
}
decBtn.addEventListener('click', () => showList(!decOpen));
decDialog.addEventListener('close', () => { if (decNarrow.matches) showList(false); });
// Escape closes the list, but a form with something typed in it stays.
decPanel.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing || !view?.session) return;
  e.preventDefault();
  const form = [decState().add, ...decState().edit.values()].find((f) => f?.el.contains(e.target));
  if (!form) showList(false);
  else if (!form.changed()) form.close();
});
decDialog.addEventListener('cancel', (e) => e.preventDefault());
// A window made narrow or wide: the list goes along when it is in use, else it does not cover the conversation.
decNarrow.addEventListener('change', () => {
  const had = decPanel.contains(document.activeElement) ? document.activeElement : null;
  if (decNarrow.matches) decOpen = decOpen && had !== null;
  else { try { decOpen ||= localStorage.getItem(DECISIONS_KEY) === 'open'; } catch { /* private mode */ } }
  placeList();
  if (view?.session) renderDecisions();
  if (decNarrow.matches && decOpen) decDialog.showModal();
  if (had?.offsetParent) had.focus();
});

// ---- previews: what an AI made, beside the conversation (preview.js) ----
const previews = createPreviews({
  h, icon, setText, keepPlace, post, addToDraft, focusLost,
  view: () => view, name: (id) => nameOf(id), aiOf, fetch: (path) => fetch(path, { headers: { 'X-Conflab-Token': token } }),
  narrow: decNarrow, panel: $('preview'), siteBtn: $('site-btn'), copyBtn, body: els.main, makeRoom: () => { if (!decNarrow.matches) showList(false); },
  takeError: () => { const said = localError; localError = null; renderBars(); return said; },
});

function sayDecision(text) {
  if (decDialog.open) setText(decSaid, text);   // the page behind it is not read out
  else els.announce.append(h('div', {}, text));
}

// One change to the list. What went wrong is said in `say`, beside what was pressed, when that can
// cover the bars. -> the view, or null.
async function decide(path, body, { say = null, session = view.session } = {}) {
  const ok = await post(path, body, null, { session });
  if (!ok && say && localError) {
    setText(say, localError);
    localError = null;
    renderBars();
  }
  return ok;
}
// Remove, bring back and add from a button of the list or of an answer: one at a time per entry, and
// what is being saved stands in place of its buttons.
let presses = [];               // pressedAgain's: where those buttons were pressed last
let pressedAt = { x: 0, y: 0 };
for (const root of [els.stream, decPanel]) {
  root.addEventListener('click', (e) => {
    const [, id] = /^(?:undo|close|edit):(\d+)$/.exec(e.target.closest('[data-key]')?.dataset.key ?? '') ?? [];
    pressedAt = e.detail ? { x: e.clientX, y: e.clientY } : { x: NaN, y: NaN };   // a key has no spot
    if (!pressedAgain(presses, { id: id ? Number(id) : null, ...pressedAt }, performance.now())) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}
async function changeEntry(path, entry, button, saving, said) {
  const state = decState();
  if (state.saving.has(entry.id)) return;
  state.saving.set(entry.id, saving);
  const press = { id: entry.id, ...pressedAt, until: performance.now() + PRESS_PAUSE };
  presses = [...presses.filter((p) => performance.now() < p.until), press];
  const own = decPanel.contains(button);
  setText(decError, '');
  // Its row stays, and says what happened.
  if (own && path.endsWith('/remove')) state.gone.set(entry.id, decWaiting.el.contains(button) ? 'waiting' : 'in');
  renderDecisions();
  const ok = await decide(path, { id: entry.id }, { say: own ? decError : null });
  state.saving.delete(entry.id);
  press.until = performance.now() + PRESS_PAUSE;
  if (!presses.includes(press)) presses.push(press);
  if (!ok) state.gone.delete(entry.id);
  if (view?.session) renderDecisions();
  if (ok) sayDecision(`${said}: ${plainLine(entry.text)}`);
}
const removeDecision = (entry, button) => changeEntry('/api/decisions/remove', entry, button, 'Removing…', 'Removed');
const restoreDecision = (entry, button) => changeEntry('/api/decisions/restore', entry, button, 'Bringing back…', 'On the list now');
const admitDecision = (entry, button) => changeEntry('/api/decisions/admit', entry, button, 'Adding…', 'Added to Decisions');
// It has the focus of the button that was pressed, so it is not disabled.
const savingEl = (entry) => wordEl('undo', decState().saving.get(entry.id), entry, () => {}, { 'aria-disabled': 'true' });

// ---- typing an entry
function fit(field) {
  field.style.height = 'auto';
  if (field.scrollHeight) field.style.height = `${field.scrollHeight + 2}px`;
}
let fieldSets = 0;
// Kind, words and reason of one entry. An entry is one line: a pasted line end becomes a space.
function decisionFields(was, changed) {
  const n = ++fieldSets;
  const kinds = [['decided', 'Decided'], ['ruled-out', 'Ruled out']].map(([value, label]) => {
    const input = h('input', { type: 'radio', name: `dec-kind-${n}`, value });
    input.checked = (was?.kind ?? 'decided') === value;
    return { input, el: h('label', {}, input, h('span', {}, label)) };
  });
  const field = (label, value, name) => {
    const note = h('p', { class: 'dec-length', id: `dec-${name}-${n}`, role: 'status' });
    const box = h('textarea', { class: 'field', rows: '1', placeholder: label, 'aria-label': label, 'aria-describedby': note.id });
    box.value = value;
    return { box, note };
  };
  const text = field('What was decided', was?.text ?? '', 'text');
  const reason = field('Why (optional)', was?.reason ?? '', 'reason');
  const line = (box) => box.value.replace(/\s+/g, ' ').trim();
  const fields = {
    el: h('div', { class: 'dec-fields' }, h('div', { class: 'ai-options', role: 'radiogroup', 'aria-label': 'Decided or ruled out' }, kinds.map((k) => k.el)),
      text.box, text.note, reason.box, reason.note),
    first: text.box,
    value: () => ({ kind: kinds.find((k) => k.input.checked).input.value, text: line(text.box), reason: line(reason.box) || null }),
    ok: () => line(text.box) !== '' && !lengthNote(line(text.box)).over && !lengthNote(line(reason.box)).over,
    changed: () => {
      const now = fields.value();
      return now.text !== (was?.text ?? '') || now.reason !== (was?.reason || null) || now.kind !== (was?.kind ?? 'decided');
    },
    set(to) {
      for (const k of kinds) k.input.checked = k.input.value === to.kind;
      text.box.value = to.text;
      reason.box.value = to.reason ?? '';
    },
    lock(on) { for (const { box } of [text, reason]) box.readOnly = on; for (const k of kinds) k.input.disabled = on; },
    draw() {
      for (const { box, note } of [text, reason]) {
        const long = lengthNote(line(box));
        setText(note, long.text);
        note.classList.toggle('over', long.over);
        box.setAttribute('aria-invalid', String(long.over));
        fit(box);
      }
      text.box.placeholder = kinds[1].input.checked ? 'What was ruled out' : 'What was decided';
      text.box.setAttribute('aria-label', text.box.placeholder);
    },
  };
  fields.el.addEventListener('input', () => { fields.draw(); changed(); });
  return fields;
}

// The form of a new entry, or to change `was`. It names its session: a change never goes to another.
function decisionForm(was, close) {
  const { session } = view;
  const error = h('p', { class: 'dec-error', role: 'alert' });
  const news = h('p', { class: 'dec-note', role: 'status', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn-solid' }, was ? 'Save' : 'Add');
  const cancel = h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => form.close() }, 'Cancel');
  const keep = h('input', { type: 'checkbox', onchange: () => form.update() });
  const old = h('div', { class: 'dec-before', hidden: true });
  let saving = false;
  let room = null;
  const draw = () => {
    // Not disabled while it saves: it may have the focus.
    save.disabled = !saving && (!fields.ok() || room !== null);
    save.setAttribute('aria-disabled', String(saving));
    cancel.disabled = saving;
    setText(save, saving ? 'Saving…' : keep.checked ? 'Replace' : was ? 'Save' : 'Add');
    drawOld();
  };
  // How it was worded before the last change, to put back into the fields. Saved as any other change.
  const drawOld = () => {
    const to = was && wordingBefore(was, view);
    const now = fields.value();
    old.hidden = !to || saving || ['kind', 'text', 'reason'].every((k) => to[k] === now[k]);
    const sig = JSON.stringify(to);
    if (!to || old.dataset.sig === sig) return;
    old.dataset.sig = sig;
    setChildren(old, h('p', {}, 'Before the last change: ', kindEl(to), h('span', { class: 'was' }, to.text), to.reason ? ` (${to.reason})` : null),
      h('button', { type: 'button', class: 'link-btn', onclick: () => { fields.set(to); draw(); form.focus(); } }, 'Use this wording'));
  };
  const fields = decisionFields(was, draw);
  const el = h('form', { class: 'dec-form', 'aria-label': was ? 'Change this decision' : 'Add a decision', onsubmit: async (e) => {
    e.preventDefault();
    if (save.disabled || saving) return;
    if (was && !keep.checked && !fields.changed()) { form.close(); return; }
    const value = fields.value();
    saving = true;
    setText(error, '');
    if (!document.activeElement.matches('textarea')) save.focus();   // what is locked would lose it
    fields.lock(true);
    draw();
    const ok = was && !keep.checked ? await decide('/api/decisions/edit', { id: was.id, ...value }, { say: error, session })
      : await decide('/api/decisions/add', { entries: [{ ...value, replaces: was?.id ?? null }] }, { say: error, session });
    saving = false;
    fields.lock(false);
    draw();
    if (ok) form.close();
    else fields.first.focus();
  } }, fields.el, was ? h('label', { class: 'dec-keep' }, keep, 'Keep the old one below, struck through') : null, old, news, error,
  h('div', { class: 'row' }, cancel, save));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('textarea') && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); el.requestSubmit(); }
  });
  const form = {
    el,
    focus() { fields.draw(); fields.first.focus(); fields.first.setSelectionRange(fields.first.value.length, fields.first.value.length); },
    changed: () => fields.changed(),
    // The list moved on: only what it means for this form is said.
    update() {
      if (saving) return;
      room = formRoom(was, view, keep.checked);
      const say = room ?? (was ? meanwhile(was, view, keep.checked) : null);
      news.hidden = !say;
      setText(news, say ?? '');
      keep.parentElement?.toggleAttribute('hidden', decisionsOf(view)?.closed === true);
      draw();
    },
    close() { if (!saving) close(); },
  };
  draw();
  return form;
}

// Opens the form of `entry` in its row, or the one for a new entry at the top of the list.
function openForm(entry = null) {
  const state = decState();
  const close = () => {
    const inside = decPanel.contains(document.activeElement);
    if (entry) state.edit.delete(entry.id);
    else state.add = null;
    renderDecisions();
    if (inside) (decPanel.querySelector(entry ? `[data-key="edit:${entry.id}"]` : '[data-key="add"]:not(:disabled)') ?? decTitle).focus({ preventScroll: true });
  };
  let form = entry ? state.edit.get(entry.id) : state.add;
  if (!form) {
    form = decisionForm(entry, close);
    if (entry) state.edit.set(entry.id, form);
    else state.add = form;
  }
  if (decOpen) renderDecisions();
  else showList(true);
  form.el.scrollIntoView({ block: 'nearest' });
  form.focus();
}

// ---- drawing it
const kindEl = (entry) => (entry.kind === 'ruled-out' ? h('span', { class: 'dec-out' }, 'Ruled out: ') : null);
const decText = (text, links = true) => spansEl(parseLine(text, { links }));
const actEl = (name, label, entry, onclick, more = {}) => h('button', {
  type: 'button', class: 'dec-act', title: label, 'aria-label': `${label}: ${plainLine(entry.text)}`, 'data-key': `${name}:${entry.id}`, onclick, ...more,
}, icon(name));
const wordEl = (key, label, entry, onclick, more = {}) => h('button', {
  type: 'button', class: 'link-btn', 'aria-label': `${label}: ${plainLine(entry.text)}`, 'data-key': `${key}:${entry.id}`, onclick, ...more,
}, label);

async function goToAnswer(entry) {
  if (decNarrow.matches) showList(false);
  await revealItem(entry.reply);
}

// What an entry took the place of: said by Conflab, as the AI does not always say it.
const replacedEl = (old) => (old ? h('p', { class: 'dec-why dec-replaces' }, `Replaces ${old.by}: `, kindEl(old), h('s', {}, decText(old.text))) : null);

function drawEntry(li, entry, place, d) {
  const gone = place === 'gone';
  const old = gone || place === 'replaced' || place === 'removed';
  li.className = `dec-entry${old ? ' is-old' : ''}`;
  const words = [kindEl(entry), h(place === 'replaced' || gone ? 's' : 'span', {}, decText(entry.text, entry.reply == null))];   // no link within the button
  const by = [decisionBy(entry, view), decisionWhen(entry.at, Date.now()), changedBy(entry, view)].filter(Boolean).join(', ');
  const saving = decState().saving.has(entry.id);
  const again = (label) => wordEl('undo', label, entry, (e) => restoreDecision(entry, e.currentTarget), { disabled: d.full, 'aria-describedby': d.full ? 'dec-note' : null });
  setChildren(li,
    entry.reply != null
      ? h('button', { type: 'button', class: 'dec-text', title: 'Go to the answer', 'data-key': `go:${entry.id}`, onclick: () => goToAnswer(entry) }, words)
      : h('p', { class: 'dec-text' }, words),
    entry.reason ? h('p', { class: 'dec-why' }, decText(entry.reason)) : null,
    place === 'in' ? replacedEl(replacedLine(entry, view)) : null,
    h('div', { class: 'dec-by' }, h('span', { class: 'who' }, gone ? (d.full && !d.closed ? `Removed. ${NO_WAY_BACK}` : 'Removed') : by),
      d.closed ? null
        : saving ? savingEl(entry)
          : gone ? (d.full ? null : again('Undo'))
            : place === 'waiting' ? h('span', { class: 'acts' }, wordEl('undo', 'Add', entry, (e) => admitDecision(entry, e.currentTarget), { disabled: d.full, 'aria-describedby': d.full ? 'dec-note' : null }),
              actEl('close', 'Remove', entry, (e) => removeDecision(entry, e.currentTarget)))
              : old ? again('Bring back')
                : h('span', { class: 'acts quiet' }, view.session.people.some((p) => !p.isMe) ? actEl('ask', 'Ask someone to check', entry, () => openCheck(plainLine(entry.text))) : null, actEl('edit', 'Edit', entry, () => openForm(entry)),
                  actEl('close', 'Remove', entry, (e) => removeDecision(entry, e.currentTarget)))));
}

// Brings `ul` in line with `rows` ([place, entry]), building only what changed.
function drawList(ul, rows, d, state, seen) {
  syncChildren(ul, rows.map(([place, entry]) => {
    const form = place === 'new' ? state.add : place === 'waiting' ? null : state.edit.get(entry.id);
    const key = place === 'new' ? 'new' : `${ul === decList ? '' : ul === decWaiting.list ? 'waiting' : place}${entry.id}`;
    seen.add(key);
    const sig = form ? 'form' : JSON.stringify([place, entry, state.saving.get(entry.id), decisionBy(entry, view), changedBy(entry, view), place === 'in' && replacedLine(entry, view), decisionWhen(entry.at, Date.now()), d.full, d.closed]);
    let row = decRowEls.get(key);
    if (!row) {
      row = { el: h('li', {}), sig: null };
      decRowEls.set(key, row);
    }
    if (row.sig !== sig || (form && row.el.firstChild !== form.el)) {
      const focused = focusedKey(row.el);
      row.sig = sig;
      if (form) { row.el.className = 'dec-entry is-form'; row.el.replaceChildren(form.el); }
      else drawEntry(row.el, entry, place, d);
      // Undo takes the place of the button that was pressed.
      refocus(row.el, focused);
      if (focused?.startsWith('close:')) refocus(row.el, `undo:${entry.id}`);
    }
    form?.update();
    return row.el;
  }));
}

// An entry that arrives comes in at the top. While the list is in use (scrolled, pointed at, or
// with the focus in it) what is there stays where it is, with room made below if there is none.
let heldAtTop = false;
const listInUse = () => decScroll.matches(':hover') || decScroll.contains(document.activeElement);
function holdList(change) {
  const { top } = decScroll.getBoundingClientRect();
  const rows = [...decRows.querySelectorAll('.dec-entry')];
  const hold = decScroll.scrollTop > 0 || listInUse();
  const anchor = !hold ? null : rows.find((el) => el.contains(document.activeElement)) ?? rows.find((el) => el.matches(':hover'))
    ?? rows.find((el) => el.getBoundingClientRect().bottom > top);
  const was = anchor?.getBoundingClientRect().top;
  const from = decScroll.scrollTop;
  if (from === 0) heldAtTop = false;
  change();
  if (!anchor?.isConnected) return;
  const by = anchor.getBoundingClientRect().top - was;
  if (by <= 0) { decScroll.scrollTop = from + by; return; }
  heldAtTop ||= from === 0;
  decRows.style.paddingBottom = '';
  decRows.style.paddingBottom = `${Math.max(0, from + by + decScroll.clientHeight - decRows.offsetHeight)}px`;
  decScroll.scrollTop = from + by;
}
// Let go of: back to the top, where the new entries are.
function letGo() {
  if (!heldAtTop || listInUse()) return;
  heldAtTop = false;
  decScroll.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
}
decScroll.addEventListener('pointerleave', letGo);
decScroll.addEventListener('focusout', () => setTimeout(letGo));

// Every check of the session, with what came of it.
function drawChecks() {
  const all = checksList(view);
  const { iAmHolder, id, people } = view.session;
  decCheck.hidden = !people.some((p) => !p.isMe);
  decChecks.hidden = !all.length;
  setText(decChecksLabel, `Checks: ${all.length}`);
  const sig = JSON.stringify([id, iAmHolder, all, all.map((c) => checkedWords(c, Date.now()))]);
  if (sig === decChecksSig) return;
  decChecksSig = sig;
  const key = focusedKey(decChecksList);
  setChildren(decChecksList, all.map((c) => h('li', { class: 'dec-entry' }, h('p', { class: 'dec-text' }, h('b', {}, `${c.title}: `), c.text),
    c.note ? h('p', { class: 'dec-why' }, c.note) : null,
    h('div', { class: 'dec-by' }, h('span', { class: 'who' }, checkedWords(c, Date.now())), iAmHolder && c.how && c.how !== 'cannot'
      ? h('button', { type: 'button', class: 'link-btn', 'data-key': `draft:${c.key}`, onclick: () => { if (decNarrow.matches) showList(false); addToDraft(id, checkDraft(c, view)); } }, 'Add to draft') : null))));
  refocus(decChecksList, key);
}

function renderDecisions() {
  const d = decisionsOf(view);
  decBtn.hidden = !d;
  outside?.update();
  if (!d) {
    if (!decPanel.hidden) placeList();
    renderDecided();
    return;
  }
  const state = decState();
  // Behind the dialog nothing is read out: it is said when that is closed.
  if (!outside || !state.known) {
    const said = state.known && decisionsArrived(state.known, view);
    if (said) sayDecision(said);
    state.known = new Set([d.inForce, d.replaced, d.removed, d.waiting].flat().map((e) => e.id));
  }
  setText(decBtnText, decisionsCount(d));
  const { holder, iAmHolder } = view.session;
  decHolder.hidden = !holder;
  if (holder) {
    decHolder.className = `dec-holder you-pill ${colourClass(holder)}`;
    setChildren(decHolder, avatar(holder, nameOf(holder), 20), iAmHolder ? 'You have control' : [h('span', { class: 'name' }, nameOf(holder)), ' has control']);
  }
  renderDecided();
  if (decOpen && decPanel.hidden) keepPlace(placeList);
  if (!decOpen) return;
  drawChecks();

  const note = listNote(d);
  decNote.hidden = !note;
  setText(decNote, note ?? '');
  decPublic.hidden = !publicState(view).isPublic;
  decFoot.hidden = d.closed;
  decAdd.disabled = decBring.disabled = d.full;
  for (const el of [decAdd, decBring]) {
    if (d.full) el.setAttribute('aria-describedby', 'dec-note');
    else el.removeAttribute('aria-describedby');
  }
  // An entry I am changing, or have just taken out, keeps its place in the list.
  const kept = (e) => state.edit.has(e.id) || state.gone.has(e.id);
  for (const e of d.inForce) if (!state.saving.has(e.id)) state.gone.delete(e.id);
  const main = [...d.inForce.map((e) => ['in', e]), ...d.removed.filter((e) => kept(e) && state.gone.get(e.id) !== 'waiting').map((e) => ['gone', e]), ...d.replaced.filter(kept).map((e) => ['replaced', e])]
    .sort((a, b) => b[1].id - a[1].id);
  const rest = (list) => list.filter((e) => !kept(e)).sort((a, b) => b.id - a.id);
  const [replaced, removed] = [rest(d.replaced), rest(d.removed)];
  const waiting = [...d.waiting.map((e) => ['waiting', e]), ...d.removed.filter((e) => state.gone.get(e.id) === 'waiting').map((e) => ['gone', e])]
    .sort((a, b) => a[1].id - b[1].id);
  const seen = new Set();
  const focused = focusedKey(decPanel);
  holdList(() => {
    setText(decWaiting.head, d.full ? 'Not added: the list is full' : 'Not added: the list was full');
    decWaiting.el.hidden = !waiting.length;
    drawList(decWaiting.list, waiting, d, state, seen);
    setText(decEmpty, emptyWords(d));
    decEmpty.hidden = main.length > 0 || !!state.add;
    drawList(decList, state.add ? [['new', null], ...main] : main, d, state, seen);
    decReplaced.el.hidden = !replaced.length;
    drawList(decReplaced.list, replaced.map((e) => ['replaced', e]), d, state, seen);
    decRemoved.hidden = !removed.length;
    setText(decRemovedLabel, `Removed: ${removed.length}`);
    drawList(decRemovedList, removed.map((e) => ['removed', e]), d, state, seen);
    for (const key of [...decRowEls.keys()]) if (!seen.has(key)) decRowEls.delete(key);
  });
  // What had the focus went to another part of the list, or away.
  if (focused && focusLost()) {
    refocus(decPanel, `edit:${focused.split(':')[1]}`);
    if (focusLost()) decTitle.focus({ preventScroll: true });
  }
}

// ---- under the answer they came with
const decidedEls = new Map();   // seq -> { el, sig }
function renderDecided() {
  const d = decisionsOf(view);
  const seqs = new Set(d ? [d.inForce, d.removed, d.replaced, d.waiting].flat().map((e) => e.reply) : []);
  const todo = [];
  for (const [seq, item] of itemEls) {
    const reply = item.dataset.kind === 'reply' ? item.querySelector('.reply') : null;
    if (!reply || !seqs.has(seq)) {
      if (decidedEls.has(seq)) todo.push(() => { decidedEls.get(seq).el.remove(); decidedEls.delete(seq); });
      continue;
    }
    const rows = underAnswer(seq, view);
    const sig = JSON.stringify([rows, d.full, rows.map((r) => decState().saving.get(r.entry.id))]);
    const box = decidedEls.get(seq);
    if (box?.sig === sig && box.el.parentNode === reply) continue;
    todo.push(() => {
      const el = box?.el ?? h('div', { class: 'decided' });
      const key = focusedKey(el);
      if (box?.sig !== sig) drawDecided(el, rows, d);
      if (el.parentNode !== reply) reply.append(el);
      decidedEls.set(seq, { el, sig });
      refocus(el, key);
    });
  }
  for (const seq of [...decidedEls.keys()]) if (!itemEls.has(seq)) decidedEls.delete(seq);
  if (todo.length) keepPlace(() => { for (const change of todo) change(); });
}
function drawDecided(el, rows, d) {
  const part = (title, list) => (list.length ? [h('p', { class: 'decided-head' }, title), h('ul', {}, list.map(({ entry, state, replaces, edit, undo, back, says }) => h('li', { class: state === 'added' || state === 'waiting' ? null : 'is-old' },
    h('div', { class: 'words' }, h('p', {}, kindEl(entry), h(says ? 's' : 'span', {}, decText(entry.text))),
      says ? h('p', { class: 'dec-why' }, says) : entry.reason ? h('p', { class: 'dec-why' }, decText(entry.reason)) : null,
      replacedEl(replaces),
      !undo && edit ? h('p', { class: 'dec-why' }, `${changedBy(entry, view) ?? ''}`.replace(/^c/, 'C')) : null),
    h('div', { class: 'acts' }, decState().saving.has(entry.id) ? savingEl(entry) : [
      edit ? wordEl('edit', 'Edit', entry, () => openForm(entry)) : null,
      undo ? wordEl('undo', 'Undo', entry, (e) => removeDecision(entry, e.currentTarget)) : null,
      back ? wordEl('undo', 'Bring back', entry, (e) => restoreDecision(entry, e.currentTarget)) : null,
      state === 'waiting' && !d.closed ? wordEl('undo', 'Add', entry, (e) => admitDecision(entry, e.currentTarget), { disabled: d.full }) : null].filter(Boolean)))))] : []);
  const own = rows.filter((r) => r.state !== 'waiting');
  setChildren(el, part(answerTitle(own), own),
    part(d.full ? 'Not added: the list is full' : 'Not added: the list was full', rows.filter((r) => r.state === 'waiting')));
}

// ---- bringing in an outside chat
// Paste, let my own AI read it, tick, change the words, add. The text stays in this page: it goes to
// Conflab on this computer to be read, and is kept here only until something was added from it.
let pasted = '';
let outside = null;             // the open dialog: { update }
function openOutside() {
  const { session } = view;
  let step = 'paste';           // 'paste' | 'reading' | 'choose'
  let found = [];               // { entry, tick, fields, ... } per proposed entry
  const title = h('h2', { id: 'outside-title', tabindex: '-1' });
  const what = h('p', {});
  const text = h('textarea', { class: 'field', rows: '9', 'aria-label': 'Conversation or notes', 'aria-describedby': 'outside-long' });
  text.value = pasted;
  const long = h('p', { class: 'dec-length over', id: 'outside-long', role: 'status' });
  const cost = h('p', { class: 'muted' });
  const plan = planLine('');
  const list = h('ul', { class: 'outside-list' });
  const error = h('p', { class: 'dec-error', role: 'alert' });
  const free = h('button', { type: 'button', class: 'link-btn', hidden: true, onclick: () => stopOther() }, 'Stop that one');
  const note = h('p', { class: 'dec-note', role: 'status' });
  const cancel = h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => (step === 'reading' ? stop() : close()) });
  const back = h('button', { type: 'button', class: 'btn btn-outline', onclick: () => go('paste') }, 'Change the text');
  const main = h('button', { type: 'submit', class: 'btn btn-solid' });
  const form = h('form', { class: 'outside', onsubmit: (e) => { e.preventDefault(); if (!main.disabled) (step === 'choose' ? add() : find()); } },
    what, text, long, cost, plan, list, note, error, free, h('div', { class: 'row' }, cancel, back, main));
  const dialog = h('dialog', { class: 'panel outside-dialog', 'aria-labelledby': title.id }, title, form);
  const ticked = () => found.filter((f) => f.tick.checked);
  let adding = false;

  function draw() {
    const words = outsideWords(view);
    const choose = step === 'choose';
    const reading = step === 'reading';
    const refused = step === 'paste' && words.refused !== null;
    setText(title, choose ? 'Share these decisions?' : 'Bring in an outside chat');
    setText(what, refused ? words.refused : !choose ? `Paste a conversation or your own notes. ${words.reads}`
      : found.length ? 'Nothing is shared until you add it. You can change the wording first.' : 'No decision was found in this text.');
    setText(cost, `${words.sees} ${words.pays}`);
    const over = text.value.length - OUTSIDE_MAX;
    setText(long, over > 0 ? `${text.value.length.toLocaleString('en-US')} characters. At most 100,000 can be read at once: leave some out, or bring it in in parts.` : '');
    for (const el of [text, cost]) el.hidden = choose || refused;
    long.hidden = choose || refused || over <= 0;
    plan.hidden = choose || refused || !planInUse(view);
    text.readOnly = reading;
    list.hidden = !choose || !found.length;
    back.hidden = !choose || found.length > 0;
    const n = ticked().length;
    const room = choose && n ? roomNote(view.session?.id === session.id ? decisionsOf(view) : null, n) : null;
    setText(note, reading ? `Your ${myAi(view)} is reading it. This can take up to 3 minutes.` : room ?? '');
    note.hidden = !note.textContent;
    note.classList.toggle('is-reading', reading);
    setText(cancel, reading ? 'Stop' : refused || (choose && !found.length) ? 'Close' : 'Cancel');
    cancel.disabled = adding;
    main.hidden = refused || (choose && !found.length);
    setText(main, choose ? addWords(n) : reading ? 'Reading…' : 'Find the decisions');
    main.disabled = refused || reading || adding || (choose ? !n || room !== null || ticked().some((f) => !f.fields.ok()) : !text.value.trim() || over > 0);
  }
  function go(to) {
    step = to;
    draw();
    (step === 'paste' ? text : title).focus();
  }
  async function find() {
    setText(error, '');
    free.hidden = true;
    go('reading');
    cancel.focus();
    const sent = text.value;
    const read = await post('/api/outside/read', { text: sent }, null, { whole: true, session, onError: (code) => { if (code === 'outside-stopped') localError = null; } });
    if (!read) {
      go('paste');
      sayHere();
      return;
    }
    found = (Array.isArray(read.entries) ? read.entries : []).filter((e) => typeof e?.text === 'string' && e.text).map(choice);
    setChildren(list, found.map((f) => f.el));
    go('choose');
  }
  // The dialog covers the bars.
  function sayHere() {
    if (!localError) return;
    setText(error, localError);
    free.hidden = localError !== OUTSIDE_BUSY;
    localError = null;
    renderBars();
  }
  // One that was being read when this page was loaded.
  async function stopOther() {
    main.focus();
    free.hidden = true;
    setText(error, '');
    if (!await post('/api/outside/stop', {}, null, { session })) sayHere();
  }
  const stop = () => post('/api/outside/stop', {}, cancel, { background: true, session });
  async function add() {
    adding = true;
    setText(error, '');
    draw();
    const ok = await decide('/api/decisions/add', { entries: ticked().map((f) => ({ ...f.fields.value(), replaces: null })) }, { say: error, session });
    adding = false;
    draw();
    if (!ok) {
      if (focusLost()) main.focus();
      return;
    }
    pasted = text.value = '';
    end();
  }
  // One proposed entry: a tick, its words, and its fields when they are being changed.
  function choice(entry) {
    const f = {};
    f.tick = h('input', { type: 'checkbox', 'aria-label': plainLine(entry.text), onchange: () => { show(); draw(); } });
    f.tick.checked = entry.clear === true;
    const words = h('span', { class: 'words' });
    const why = h('span', { class: 'dec-why' });
    const idea = h('span', { class: 'dec-why' }, 'Only an idea, so not ticked');
    const edit = h('button', { type: 'button', class: 'dec-act', title: 'Edit', onclick: () => { open(true); f.fields.draw(); f.fields.first.focus(); } }, icon('edit'));
    const done = h('button', { type: 'button', class: 'btn btn-outline', onclick: () => { open(false); edit.focus(); } }, 'Done');
    f.fields = decisionFields(entry, () => { f.tick.checked = true; show(); draw(); });
    const box = h('div', { class: 'outside-edit', hidden: true, onkeydown: (e) => {
      if (e.key === 'Enter' && e.target.matches('textarea') && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); if (!done.disabled) done.click(); }
    } }, f.fields.el, h('div', { class: 'row' }, done));
    const line = h('label', {}, f.tick, h('span', { class: 'dec-choice' }, words, why, idea));
    f.el = h('li', {}, line, edit, box);
    const open = (on) => { box.hidden = !on; edit.hidden = on; f.el.classList.toggle('is-open', on); };
    const show = () => {
      const now = f.fields.value();
      setChildren(words, kindEl(now), decText(now.text, false));   // within a label
      setChildren(why, decText(now.reason ?? '', false));
      idea.hidden = entry.clear === true || f.tick.checked;
      edit.setAttribute('aria-label', `Edit: ${plainLine(now.text)}`);
      f.tick.setAttribute('aria-label', `${now.kind === 'ruled-out' ? 'Ruled out: ' : ''}${plainLine(now.text)}`);
      done.disabled = !f.fields.ok();
      f.el.classList.toggle('is-off', !f.tick.checked);
    };
    show();
    return f;
  }
  function close() {
    const n = ticked().length;
    // It took a prompt to find them, and they are kept nowhere.
    if (step === 'choose' && !adding && found.length && !window.confirm(`Close without adding? What your ${myAi(view)} found is not kept.${
      n ? ` ${n === 1 ? 'The ticked decision is' : `The ${n} ticked decisions are`} not shared yet.` : ''}`)) return;
    if (!adding) end();
  }
  function end() {
    pasted = text.value;
    outside = null;
    dialog.close();
    dialog.remove();
    if (view?.session) renderDecisions();
    if (focusLost()) (decBring.offsetParent && !decBring.disabled ? decBring : decOpen ? decTitle : decBtn).focus();
  }
  // Escape stops the reading, or closes as Cancel does.
  dialog.addEventListener('cancel', (e) => e.preventDefault());
  dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); cancel.click(); } });
  text.addEventListener('input', () => { pasted = text.value; setText(error, ''); draw(); });
  document.body.append(dialog);
  outside = { update: draw };
  draw();
  dialog.showModal();
  (text.hidden ? cancel : text).focus();
}

// ---- layout and the expand / collapse animation -------------------------------------------
function applyLayoutClasses() {
  const cols = layout === 'columns';
  for (const el of [els.stream, els.people]) {
    el.classList.toggle('is-columns', cols);
    el.classList.toggle('is-chat', !cols);
  }
  els.main.classList.toggle('is-columns', cols);
}

function rectsOf(elements) {
  return elements.map(([key, el]) => {
    const r = el.getBoundingClientRect();
    return { key, left: r.left, top: r.top, width: r.width, height: r.height };
  });
}

function flipTargets(range) {
  const out = [];
  for (const el of els.people.querySelectorAll('[data-person]')) out.push([`p:${el.dataset.person}`, el]);
  for (const el of els.stream.querySelectorAll('[data-flip]')) {
    if (el.closest('[hidden]')) continue;
    if (range) {
      const r = el.getBoundingClientRect();
      if (r.bottom < range.top || r.top > range.bottom) continue;
    }
    out.push([el.dataset.flip, el]);
  }
  return out;
}

function switchLayout(next, { save = true, animate = true } = {}) {
  if (next === layout) return;
  const reduce = reducedMotion();
  const ms = animate ? motionMs(reduce) : 0;
  const box = els.scroller.getBoundingClientRect();
  const anchor = [...els.stream.children].find((el) => !el.hidden && el.getBoundingClientRect().bottom > box.top);
  const anchorTop = anchor?.getBoundingClientRect().top;
  let before = [];
  if (ms) {
    const range = { top: box.top - box.height, bottom: box.bottom + box.height };
    before = rectsOf(flipTargets(range));
  }

  layout = next;
  if (save) { try { localStorage.setItem(LAYOUT_KEY, next); } catch { /* private mode */ } }
  if (next === 'columns' && filter !== null) { filter = null; applyFilter(); renderFilterLine(); renderEmpty(); }
  applyLayoutClasses();
  renderPeople();
  renderHeader();
  if (anchor) els.scroller.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
  if (!ms) return;

  const keys = new Set(before.map((r) => r.key));
  const targets = new Map(flipTargets(null).filter(([k]) => keys.has(k)));
  const after = rectsOf([...targets]);
  const deltas = flipDeltas(before, after).sort((a, b) => {
    const ta = after.find((r) => r.key === a.key).top;
    const tb = after.find((r) => r.key === b.key).top;
    return ta - tb;
  });
  const step = deltas.length > 1 ? Math.min(12, 120 / (deltas.length - 1)) : 0;
  deltas.forEach((d, i) => {
    const el = targets.get(d.key);
    // Position only: scaling would stretch the text, the bubble corners and the reply rule.
    el.animate([
      { transform: `translate(${d.dx}px, ${d.dy}px)` },
      { transform: 'none' },
    ], { duration: ms, easing: 'cubic-bezier(.2, .8, .2, 1)', delay: Math.round(i * step), fill: 'backwards' });
  });
}

els.layout.addEventListener('click', () => {
  switchLayout(layout === 'columns' ? 'chat' : 'columns');
});

// ---- light or dark ------------------------------------------------------------------------
// The desktop app keeps the choice for all its windows, and this page sees it as prefers-color-scheme. In a browser the
// page keeps it: it then decides itself which of the two sets of colours counts.
const darkHere = matchMedia('(prefers-color-scheme: dark)');
const DARK_MEDIA = '(prefers-color-scheme: dark)';
const darkRules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((r) => r.media?.mediaText === DARK_MEDIA);
const darkSources = [...document.querySelectorAll(`source[media="${DARK_MEDIA}"]`)];
let ownLook = null;
try { ownLook = localStorage.getItem(LOOK_KEY); } catch { /* private mode */ }
const isDark = () => (ownLook ? ownLook === 'dark' : darkHere.matches);
function applyLook() {
  if (ownLook !== 'light' && ownLook !== 'dark') ownLook = null;
  const media = ownLook === 'dark' ? 'all' : ownLook === 'light' ? 'not all' : DARK_MEDIA;
  for (const rule of darkRules) rule.media.mediaText = media;
  for (const source of darkSources) source.media = media;
  document.querySelector('meta[name="color-scheme"]').content = ownLook ?? 'light dark';
  const words = isDark() ? 'Switch to light mode' : 'Switch to dark mode';
  lookBtn.title = words;
  lookBtn.setAttribute('aria-label', words);
  setChildren(lookBtn, icon(isDark() ? 'sun' : 'moon'));
}
lookBtn.addEventListener('click', async () => {
  const look = isDark() ? 'light' : 'dark';
  if (view?.appKeepsLook) { await post('/api/look', { look }); return; }
  // What the computer has anyway is no choice: the page goes with the computer again.
  ownLook = darkHere.matches === (look === 'dark') ? null : look;
  try { if (ownLook) localStorage.setItem(LOOK_KEY, ownLook); else localStorage.removeItem(LOOK_KEY); } catch { /* private mode */ }
  applyLook();
});
darkHere.addEventListener('change', applyLook);
applyLook();

function storedLayout() {
  try { return localStorage.getItem(LAYOUT_KEY); } catch { return null; }
}
window.addEventListener('resize', () => {
  const want = layoutState(storedLayout(), window.innerWidth);
  if (want !== layout && view?.session) switchLayout(want, { save: false, animate: false });
  else layout = want;
});

// ---- scrolling and "seen" -----------------------------------------------------------------
const atBottom = () => els.scroller.scrollHeight - els.scroller.scrollTop - els.scroller.clientHeight < 24;
function scrollToBottom() { els.scroller.scrollTop = els.scroller.scrollHeight; }

function checkSeen() {
  if (screen !== 'chat') return;   // the chat is not on screen
  const s = view?.session;
  if (!s || !s.items.length) return;
  const lastSeq = s.items[s.items.length - 1].seq;
  if (lastSeq <= (s.lastSeenSeq ?? 0) || lastSeq <= markedSeq) return;
  const ok = shouldMarkSeen({
    visible: document.visibilityState === 'visible',
    atBottom: atBottom(),
    filtered: filter !== null,
    cardShowing: cardOn,
  });
  if (!ok) return;
  markedSeq = lastSeq;
  post('/api/seen', { seq: lastSeq }, null, { background: true });
}
let scrollTimer = null;
els.scroller.addEventListener('scroll', () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(checkSeen, 150);
});
document.addEventListener('visibilitychange', () => {
  const s = view?.session;
  // Back at the page, with something still unread from before I left it.
  if (document.visibilityState === 'visible' && !cardOn && s?.catchUp && s.catchUp.upTo > markedSeq) { cardOn = true; render(); }
  checkSeen();
});

// Something may have been changed in a terminal meanwhile (Engine.focused). Coming back gives both
// events: the engine takes them as one.
function tellFocus() {
  if (document.visibilityState === 'visible') post('/api/focus', {}, null, { background: true });
}
window.addEventListener('focus', tellFocus);
document.addEventListener('visibilitychange', tellFocus);

// ---- the Project screen ---------------------------------------------------------------------
// Drawn from GET /api/overview, fetched when the view's stamp (view.overview.rev) moves while the
// screen is open; a failed fetch is tried again at the next check or tick. Checks are asked for on opening, every OVERVIEW_EVERY_MS while the page is
// visible, and when the active session gains an item (D9). Text from the overview goes in as
// text only.
let screen = 'chat';            // 'chat' | 'project' (N2), not stored
let overview = null;            // the last overview fetched
let overviewLoading = false;
let overviewFailed = null;      // { key, tick } of the fetch that failed: not again until the next check or tick
let overviewTick = 0;           // the screen's once-a-minute ticks while visible: a failed fetch waits for the next
let overviewDrawn = null;       // { base, o }: overviewShown() of the fetched overview, kept while it reads the same
let overviewTimer = null;
let itemCount = null;           // `<session id>:<items>` of the active session, to ask for a check
let lanesOpen = false;          // "Show N more branches"
let lanesSig = '';
let moreSig = '';
let laneGeometry = null;        // laneLayout() of the lanes drawn, for the keys (N5)
let pvFocus = null;             // { lane, sha }: the dot that holds the lanes' one tab stop
let scrolledSig = null;         // lanesDrawnSig() the lanes were last scrolled to their right end for (L11)
let card = null;                // { el, dot, lane, sha, history, who, badge, name }: lane is the one the card was
                                // opened from; history: opened from a row (dot is the row's button, lane null);
                                // who: cardWho() it shows, in badge (avatar or mark) and name (P6)
let pendingReveal = null;       // { session, seq }: an "Open in chat" waiting for the chat to show it
let restoreChat = null;         // { id, top, atBottom }: where the chat was when the screen opened
let historyPerson = null;       // the history's person filter (separate from the chat's)
let historyLane = null;         // a lane key: the lane filter (L13)
let historyShown = HISTORY_PAGE;
let storyDrawn = null;          // { o, key }: the overview and filters the history was drawn for
let storyPeople = [];           // historyPeople() of that overview: the chips after "Everyone"
let chipsSig = '';
let laneFilterSig = '';
let rowsSig = '';               // what the rows draw, but their "ago" texts
let rowsMinute = null;          // the minute the rows' "ago" texts were written for
let endSig = '';
let rowFocus = null;            // the sha of the row that holds the history's one tab stop
let anchorPress = null;         // the open card's dot or row while the pointer presses it (C4)

const askCheck = () => post('/api/overview/check', {}, null, { background: true });

async function loadOverview() {
  const stamp = view?.overview;
  if (!overviewFetch(stamp, overview?.rev ?? null, overviewLoading, overviewFailed, overviewTick)) return;
  const want = { key: overviewFetchKey(stamp), tick: overviewTick };
  overviewLoading = true;
  try {
    const res = await fetch('/api/overview', { headers: { 'X-Conflab-Token': token } });
    const json = res.ok ? await res.json() : null;
    if (json?.ok) {
      overview = json.overview;
      overviewFailed = null;
    } else overviewFailed = want;
  } catch {
    overviewFailed = want;
  } finally {
    overviewLoading = false;
  }
  if (screen === 'project') render();
}

function setScreen(next) {
  if (next === screen) return;
  if (next === 'project') {
    if (view?.session && !els.main.classList.contains('no-session')) {
      restoreChat = { id: view.session.id, top: els.scroller.scrollTop, atBottom: atBottom() };
    }
    screen = 'project';
    scrolledSig = null;
    askCheck();
    // The tick also retries a failed fetch: a check that fails the same way brings no view event.
    overviewTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      overviewTick += 1;
      askCheck();
      loadOverview();
    }, OVERVIEW_EVERY_MS);
  } else {
    screen = 'chat';
    clearInterval(overviewTimer);
    overviewTimer = null;
    closeCard(false);
  }
  render();
}

// Shows or hides the screen; true when it is open (render() then draws nothing else).
function renderProjectScreen() {
  const open = screen === 'project';
  els.main.classList.toggle('is-project', open);
  els.project.hidden = !open;
  els.projectBtn.setAttribute('aria-current', String(open));
  // The notice and error line (B10, E10) sit under whichever header shows.
  const host = open ? els.pvHeader : els.header;
  if (els.notice.previousElementSibling !== host) host.after(els.notice);
  const n = view?.session ? `${view.session.id}:${view.session.items.at(-1)?.seq ?? 0}` : null;
  if (open && itemCount !== null && n !== itemCount) askCheck();
  itemCount = n;
  if (!open) return false;
  els.main.classList.remove('no-session');
  els.welcome.hidden = true;
  welcomeSig = '';
  loadOverview();
  renderProject();
  return true;
}

// What the screen draws (overviewShown). The copy with the stamp's newer time is kept while it
// reads the same: the history redraws only when the object it is drawn from changes (renderStory).
function shownOverview() {
  const o = overviewShown(overview, view?.overview);
  if (!overview || o === overview) return o;
  if (overviewDrawn?.base !== overview || overviewDrawn.o.checkedAt !== o.checkedAt) overviewDrawn = { base: overview, o };
  return overviewDrawn.o;
}

function renderProject() {
  const o = shownOverview();
  const now = Date.now();
  const st = projectStatus(o, now);
  setText(els.pvRemote, view?.project?.remote || view?.project?.name || '');
  const statusSig = JSON.stringify([st.note, st.noteKind]);
  if (els.pvStatus.dataset.sig !== statusSig) {
    els.pvStatus.dataset.sig = statusSig;
    els.pvStatus.className = st.note ? `status ${st.noteKind === 'warn' ? 'warn' : 'offline'}` : 'status';
    setChildren(els.pvStatus, st.note ? [icon(st.noteKind === 'offline' ? 'offline' : 'warn'), h('span', { class: 'label' }, st.note)] : []);
    els.pvStatus.title = st.note ?? '';
  }
  els.pvError.hidden = !st.error;
  if (st.error && els.pvError.textContent !== st.error) setChildren(els.pvError, icon('warn'), h('span', { class: 'text' }, st.error));
  // P4: the picture turns into a message while the focus is in it: the heading takes the focus.
  const a = document.activeElement;
  const held = st.body !== 'picture' && (els.pvWhere.contains(a) || els.pvStory.contains(a) || !!card?.el.contains(a));
  els.pvMessage.hidden = st.body !== 'message';
  if (st.body === 'message') setText(els.pvMessage, st.message);
  els.pvWhere.hidden = st.body !== 'picture';
  els.pvStory.hidden = st.body !== 'picture';
  if (st.body === 'picture') {
    renderLanes(o, now);
    renderStory(o, now);
    refreshCard(o);
  } else {
    closeCard(false);
    if (held) focusHeading();
  }
}

// P4: where the focus goes when what held it went away and nothing of its kind is left.
function focusHeading() {
  els.pvTitle.focus({ preventScroll: true });
}

// L9–L12, N4–N6.
els.pvLanes.addEventListener('focusin', (event) => {
  const lane = event.target.closest('.pv-lane');
  setText($('lane-detail'), lane?.getAttribute('aria-label') ?? '');
});
els.pvLanes.addEventListener('focusout', () => setText($('lane-detail'), ''));

function renderLanes(o, now) {
  const sig = JSON.stringify([o.rev, lanesOpen, Math.floor(now / 60000)]);
  if (sig !== lanesSig) {
    lanesSig = sig;
    const hadFocus = els.pvLanes.contains(document.activeElement);
    const nameKey = focusedKey(els.pvLanes);
    const shown = o.lanes.filter((l) => !l.folded || lanesOpen);
    const tones = laneTones(o.lanes);   // of every lane, folded or not: the history uses the same
    const g = laneLayout(shown, o.commits);
    laneGeometry = g;
    pvFocus = keptFocus(g);
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'pv-lines');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', String(g.width));
    svg.setAttribute('height', String(g.height));
    const rows = shown.map((lane, i) => {
      const geo = g.lanes[i];
      const cls = tones.get(lane.key);
      // A lane with a connector: one path, curving in from its fork and on along its row.
      if (geo.connector) svg.append(svgPath(laneCurve(geo.connector.x1, geo.connector.y1, geo.lineTo, geo.y), cls));
      else if (geo.lineFrom !== null && geo.lineTo > geo.lineFrom) svg.append(svgLine({ x1: geo.lineFrom, y1: geo.y, x2: geo.lineTo, y2: geo.y }, cls));
      const track = h('div', { class: 'pv-track' });
      if (geo.earlierX !== null) track.append(atX(h('span', { class: 'pv-earlier' }, `${lane.earlier.toLocaleString('en-US')} earlier`), geo.earlierX));
      for (const d of geo.dots) {
        const c = o.commits[d.sha];
        const focusHere = pvFocus?.lane === lane.key && pvFocus.sha === d.sha;
        // The face is a look only: the dot's name stays its label (N4), "made outside Conflab"
        // included. Its fill is the person's colour (no known person: grey), its ring the lane's.
        track.append(atX(h('button', {
          type: 'button', class: `pv-dot ${colourClassOf(commitColour(c, o))} ${cls}`,
          'data-kind': c.kind, 'aria-label': dotLabel(c, now), 'data-sha': d.sha, 'data-lane': lane.key, tabindex: focusHere ? '0' : '-1',
        }, initials(c.name)), d.x));
      }
      track.append(atX(h('span', { class: 'pv-sentence' }, laneSentence(lane, o, now)), geo.sentenceX));
      // L13: the name shows only this branch's changes in the history below.
      return h('div', { class: 'pv-lane', role: 'group', 'aria-label': laneSpoken(lane, o, now), 'data-key': lane.key },
        h('button', {
          type: 'button', class: 'pv-name', title: lane.label, 'data-lane': lane.key, 'data-key': `name:${lane.key}`,
          'aria-pressed': String(historyLane === lane.key),
        }, h('span', { class: `pv-pill ${cls}` }, lane.label),
        h('span', { class: 'lane-summary', 'aria-hidden': 'true' }, laneSentence(lane, o, now))),
        track);
    });
    const board = h('div', { class: 'pv-board' }, svg, rows);
    board.style.setProperty('--pv-w', `${g.width}px`);
    // On small screens the summary lives under the name. Stop the track
    // just after the last dot so scrolling to the tip still shows the graph.
    const end = g.lanes.reduce((x, lane) => Math.max(x, lane.sentenceX), 0);
    board.style.setProperty('--compact-track', `${end + 8}px`);
    const left = els.pvLanes.scrollLeft;
    els.pvLanes.replaceChildren(board);
    // A focused name whose lane is gone: the focus goes to the history's tab stop, not the page.
    if (nameKey) (els.pvLanes.querySelector(`[data-key="${CSS.escape(nameKey)}"]`) ?? storyFocusTarget())?.focus({ preventScroll: true });
    else if (hadFocus) els.pvLanes.querySelector('.pv-dot[tabindex="0"]')?.focus({ preventScroll: true });
    // L11: to the newest dots when the screen opens and when what is drawn changed; a check that
    // changed nothing drawn leaves the lanes (and so an open card) where the reader had them.
    const drawn = lanesDrawnSig(shown);
    if (scrolledSig !== drawn) {
      scrolledSig = drawn;
      const last = Math.max(0, ...g.lanes.map((lane) => lane.dots.at(-1)?.x ?? 0));
      els.pvLanes.scrollLeft = lanesScroll(els.pvLanes.scrollWidth, els.pvLanes.clientWidth, els.pvLanes.querySelector('.pv-name')?.offsetWidth ?? 0, last);
    } else els.pvLanes.scrollLeft = left;
    if (card && !card.history) {
      const again = els.pvLanes.querySelector(`.pv-dot[data-lane="${CSS.escape(card.lane)}"][data-sha="${CSS.escape(card.sha)}"]`);
      if (again && o.commits[card.sha]) { card.dot = again; again.classList.add('is-open'); placeCard(); } else dropCard(() => els.pvLanes.querySelector('.pv-dot[tabindex="0"]'));
    }
  } else {
    // The lane filter changes only the pressed name: patched, so the lanes are not rebuilt.
    for (const b of els.pvLanes.querySelectorAll('.pv-name')) b.setAttribute('aria-pressed', String(historyLane === b.dataset.lane));
  }
  const more = moreBranchesText(o.lanes, o.moreHidden, lanesOpen);
  const mSig = JSON.stringify([more, lanesOpen, o.moreHidden, o.unreadable]);
  if (mSig === moreSig) return;
  moreSig = mSig;
  const key = focusedKey(els.pvMore);
  const parts = [];
  if (more) {
    parts.push(h('button', {
      type: 'button', class: 'btn btn-ghost', 'aria-expanded': String(lanesOpen), 'data-key': 'more',
      onclick: () => { lanesOpen = !lanesOpen; render(); },
    }, more));
  }
  // The counts read "0 … not shown" for 0, so each shows only when there is one (L12, E6).
  if (more && lanesOpen && o.moreHidden > 0) parts.push(h('p', { class: 'pv-small' }, hiddenBranchesText(o.moreHidden)));
  if (o.unreadable > 0) parts.push(h('p', { class: 'pv-small' }, unreadableText(o.unreadable)));
  setChildren(els.pvMore, parts);
  refocus(els.pvMore, key);
  // P4: the focused button went (no branch is folded any more): the lanes' tab stop takes the focus.
  if (key && !els.pvMore.contains(document.activeElement)) (els.pvLanes.querySelector('.pv-dot[tabindex="0"]') ?? els.pvTitle).focus({ preventScroll: true });
}

// N5: the dot with the same sha keeps the tab stop (in its lane, else in any), else its lane's
// last dot, else the first lane's last dot.
function keptFocus(g) {
  const lanes = g.lanes.filter((l) => l.dots.length);
  if (!lanes.length) return null;
  const same = pvFocus && lanes.find((l) => l.key === pvFocus.lane);
  if (same?.dots.some((d) => d.sha === pvFocus.sha)) return pvFocus;
  const moved = pvFocus && lanes.find((l) => l.dots.some((d) => d.sha === pvFocus.sha));
  if (moved) return { lane: moved.key, sha: pvFocus.sha };
  const lane = same ?? lanes[0];
  return { lane: lane.key, sha: lane.dots.at(-1).sha };
}

function svgLine({ x1, y1, x2, y2 }, cls) {
  const l = document.createElementNS(SVG, 'line');
  for (const [k, v] of Object.entries({ x1, y1, x2, y2 })) l.setAttribute(k, String(v));
  l.setAttribute('class', `pv-line ${cls}`);
  return l;
}
function svgPath(d, cls) {
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  p.setAttribute('class', `pv-line ${cls}`);
  return p;
}
// The page's CSP allows no style attribute in markup; the CSSOM is allowed.
function atX(el, x) {
  el.style.setProperty('--x', `${x}px`);
  return el;
}

function focusDot(to) {
  const next = els.pvLanes.querySelector(`.pv-dot[data-lane="${CSS.escape(to.lane)}"][data-sha="${CSS.escape(to.sha)}"]`);
  if (!next) return;
  for (const d of els.pvLanes.querySelectorAll('.pv-dot[tabindex="0"]')) d.tabIndex = -1;
  next.tabIndex = 0;
  pvFocus = to;
  next.focus();
}
els.pvLanes.addEventListener('keydown', (e) => {
  const dot = e.target.closest?.('.pv-dot');
  if (!dot || !laneGeometry) return;
  if (e.key === 'Escape' && card) {
    e.preventDefault();
    closeCard(true);
    return;
  }
  const to = laneMove(laneGeometry, dot.dataset.lane, dot.dataset.sha, e.key);
  if (!to) return;
  e.preventDefault();
  focusDot(to);
});
els.pvLanes.addEventListener('click', (e) => {
  const name = e.target.closest?.('.pv-name');
  if (name) {
    setHistoryLane(historyLane === name.dataset.lane ? null : name.dataset.lane);
    return;
  }
  const dot = e.target.closest?.('.pv-dot');
  if (!dot) return;
  focusDot({ lane: dot.dataset.lane, sha: dot.dataset.sha });
  if (card?.dot === dot) closeCard(true);
  else openCard(dot, dot.dataset.sha);
});
els.pvLanes.addEventListener('focusout', () => cardFocusOut());
els.pvLanes.addEventListener('scroll', () => placeCard(), { passive: true });
els.pvScroll.addEventListener('scroll', () => placeCard(), { passive: true });
window.addEventListener('resize', () => placeCard());
els.projectBtn.addEventListener('click', () => setScreen('project'));

// ---- the card (C1–C5) ----
function sessionLabel(id) {
  return overview?.lanes.find((l) => l.session === id)?.label || view?.sessions?.find((s) => s.id === id)?.title || id;
}

function openCard(dot, sha, { history = false } = {}) {
  closeCard(false);
  const o = overview;
  const c = o?.commits?.[sha];
  if (!c) return;
  const who = cardWho(c, o);
  const turn = c.kind === 'turn';
  const when = h('time', { datetime: c.at, title: new Date(c.at).toLocaleString(), text: agoText(c.at, Date.now()) });
  const badge = turn
    ? h('span', { class: `av av-28 ${who.colour}`, 'aria-hidden': 'true', text: who.initials })
    : h('span', { class: `pv-mark ${who.colour}`, 'aria-hidden': 'true' });
  const name = h('span', { class: 'pv-card-name', id: 'pv-card-name' }, who.name);
  const parts = [h('div', { class: 'pv-card-head' }, badge,
    h('div', { class: 'pv-card-who' }, name, h('span', { class: 'pv-card-meta' }, turn ? null : 'Made outside Conflab · ', when)))];
  if (turn && c.session) parts.push(h('p', { class: 'pv-card-in' }, `In ${sessionLabel(c.session)}`));
  if (c.text) parts.push(h('p', { class: 'pv-card-text' }, c.text));
  if (c.files.length) parts.push(h('ul', { class: 'pv-files', 'aria-label': 'Files' }, c.files.map((f) => h('li', { class: 'mono', title: f }, f))));
  const more = moreFilesText(c);
  if (more) parts.push(h('p', { class: 'pv-small' }, more));
  const buttons = [];
  const newer = turn && c.session ? newerSession(view, c.session) : null;
  if (turn && c.session && !newer) buttons.push(h('button', { type: 'button', class: 'btn btn-outline', onclick: (e) => openInChat(c, e.currentTarget) }, 'Open in chat'));
  buttons.push(h('button', { type: 'button', class: 'btn btn-outline', onclick: () => openDiff(c.sha) }, 'See changes'));
  parts.push(h('div', { class: 'pv-card-actions' }, buttons));
  if (newer) parts.push(h('p', { class: 'pv-small' }, newer));
  else if (turn && c.session && c.session !== view?.session?.id) {
    parts.push(h('p', { class: 'pv-small' }, 'This opens the session, as choosing it in the list does: your folder switches to the session\'s code.'));
  }
  // tabindex -1: a click on its text (to select a file name) keeps the focus in the card, so
  // cardFocusOut does not close it; it adds no tab stop.
  const el = h('div', { class: 'pv-card', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'pv-card-name', tabindex: '-1' }, parts);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeCard(true);
    }
  });
  el.addEventListener('focusout', () => cardFocusOut());
  document.body.append(el);
  card = { el, dot, lane: dot.dataset.lane ?? null, sha, history, who, badge, name };
  dot.classList.add('is-open');   // the open card's dot or row shows as selected (a look only)
  placeCard();
  el.querySelector('button')?.focus();
}

function placeCard() {
  if (!card) return;
  // Measured at its own height, not at the cap of its last place. Uncapped it has nothing to
  // scroll, so its scroll falls to the top: it is put back once the cap is set again (P3).
  const scrolled = card.el.scrollTop;
  card.el.style.maxHeight = '';
  const p = cardPlacement(card.dot.getBoundingClientRect(), { width: card.el.offsetWidth, height: card.el.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight });
  card.el.style.left = `${p.left}px`;
  card.el.style.top = `${p.top}px`;
  card.el.style.maxHeight = p.maxHeight == null ? '' : `${p.maxHeight}px`;
  card.el.scrollTop = scrolled;
}

// P6: a repaint changed the shown name or colour of the open card's commit: patched in place,
// so the focus inside the card and its scroll stay.
function refreshCard(o) {
  const c = card && o.commits?.[card.sha];
  if (!c) return;
  const who = cardWho(c, o);
  if (who.name === card.who.name && who.initials === card.who.initials && who.colour === card.who.colour) return;
  card.badge.classList.replace(card.who.colour, who.colour);
  if (card.badge.classList.contains('av')) setText(card.badge, who.initials);
  setText(card.name, who.name);
  card.who = who;
}

// A rebuild took the card's dot or row away: the card closes, and when it held the focus the
// focus goes to `fallback()` (the lanes' or the list's tab stop), never to the page.
function dropCard(fallback) {
  const held = card?.el.contains(document.activeElement);
  closeCard(false);
  if (held) fallback()?.focus({ preventScroll: true });
}

function closeCard(returnFocus) {
  if (!card) return;
  const { el, dot } = card;
  card = null;
  anchorPress = null;
  dot.classList.remove('is-open');
  el.remove();
  if (returnFocus && dot.isConnected) dot.focus();
}

// C4: Tab moves on; the card closes once the focus left both it and its dot (the code-changes
// dialog the card opened does not count as leaving). Safari and Firefox on the Mac do not focus a
// button on click, so pressing the card's own dot or row moves the focus to the page, not to it:
// then the card stays, and the click that follows closes it (the dot's or row's click handler),
// rather than closing here and opening again on that click.
function cardFocusOut() {
  setTimeout(() => {
    if (!card) return;
    const a = document.activeElement;
    if (card.el.contains(a) || a === card.dot || document.querySelector('dialog.diff[open]')) return;
    if (anchorPress === card.dot && (!a || a === document.body)) return;
    closeCard(false);
  }, 0);
}
document.addEventListener('pointerdown', (e) => {
  const target = rowOfNode(e.target) ?? e.target;   // a row's node is pressed as its row (P5)
  anchorPress = card?.dot.contains(target) ? card.dot : null;
  if (!card || card.el.contains(target) || card.dot.contains(target)) return;
  if (target.closest?.('dialog.diff') || target.closest?.('.pv-dot, .pv-row-btn')) return;   // another dot or row opens its own
  closeCard(true);
});
// The press on the anchor ends. A release over it is followed by its click, which closes the card
// before cardFocusOut's check runs (the click comes in the same task as the release, the check a
// task later). A press dragged off brings no click: the check then closes the card if the focus is
// nowhere, as on any other way out (C4). With no press on an anchor, nothing runs.
function anchorRelease() {
  if (!anchorPress) return;
  anchorPress = null;
  cardFocusOut();
}
document.addEventListener('pointerup', anchorRelease);
document.addEventListener('pointercancel', anchorRelease);

// ---- the history (H1–H7) ----
function setHistoryLane(key) {
  historyLane = key;
  historyShown = HISTORY_PAGE;
  render();
}
function setHistoryPerson(id) {
  historyPerson = id;
  historyShown = HISTORY_PAGE;
  render();
}

// Each part is rebuilt only when what it draws changed: a check every minute that brings the same
// rows leaves the rows, the focused row, an open card and the scroll where they are, and only
// rewrites the "ago" texts when the minute moved. DOM is made only for the rows shown.
function renderStory(o, now) {
  // Seam 1: the history could not be read: its sentence in place of the chips, filter line and
  // list (hidden, not cleared: their signatures still match what they hold for when it can be
  // read again). A card on a row closes; the focus in the story or that card goes to the heading.
  const unread = historyErrorText(o);
  if (unread && !els.pvStory.classList.contains('is-unread')) {
    const a = document.activeElement;
    const held = els.pvStory.contains(a) || !!(card?.history && card.el.contains(a));
    if (card?.history) closeCard(false);
    els.pvStory.classList.add('is-unread');
    if (held) focusHeading();
  } else if (!unread) els.pvStory.classList.remove('is-unread');
  els.pvStoryError.hidden = !unread;
  if (unread) {
    setText(els.pvStoryError, unread);
    return;
  }
  const minute = Math.floor(now / 60000);
  if (storyDrawn?.o !== o) {
    // A filter whose lane or chip is gone after a refresh is dropped.
    storyPeople = historyPeople(o);
    if (historyLane !== null && !o.lanes.some((l) => l.key === historyLane)) historyLane = null;
    if (historyPerson !== null && !storyPeople.some((p) => p.id === historyPerson)) historyPerson = null;
  }
  const key = JSON.stringify([historyPerson, historyLane, historyShown]);
  if (storyDrawn?.o === o && storyDrawn.key === key) {
    if (rowsMinute !== minute) {
      rowsMinute = minute;
      patchAgo(o, now);
    }
    return;
  }
  storyDrawn = { o, key };

  // H5: Everyone, then each person with at least one row.
  const people = storyPeople;
  const cSig = JSON.stringify([historyPerson, people.map((p) => [p.id, p.name, p.colour])]);
  if (cSig !== chipsSig) {
    chipsSig = cSig;
    const peopleKey = focusedKey(els.pvPeople);
    const chips = [h('button', {
      type: 'button', class: 'person everyone', 'aria-pressed': String(historyPerson === null), 'data-key': 'everyone',
      onclick: () => setHistoryPerson(null),
    }, 'Everyone')];
    for (const p of people) {
      const on = historyPerson === p.id;
      chips.push(h('button', {
        type: 'button', class: `person ${colourClassOf(p.colour)}`, 'aria-pressed': String(on), 'data-key': `p:${p.id}`,
        title: on ? 'Show everyone' : `Show only ${p.name}`, onclick: () => setHistoryPerson(on ? null : p.id),
      }, h('span', { class: `av av-20 ${colourClassOf(p.colour)}`, 'aria-hidden': 'true', text: initials(p.name) }), h('span', { class: 'name' }, p.name)));
    }
    setChildren(els.pvPeople, chips);
    refocus(els.pvPeople, peopleKey);
    // The focused chip's person is gone: "Everyone" takes the focus, not the page.
    if (peopleKey && !els.pvPeople.contains(document.activeElement)) els.pvPeople.querySelector('[data-key="everyone"]')?.focus({ preventScroll: true });
  }

  const lane = historyLane === null ? null : o.lanes.find((l) => l.key === historyLane);
  const fSig = JSON.stringify([lane?.key ?? null, lane?.label ?? null]);
  let filterGone = false;   // "Show all branches" had the focus and goes: the focus goes to the list
  if (fSig !== laneFilterSig) {
    laneFilterSig = fSig;
    const filterKey = focusedKey(els.pvLaneFilter);
    els.pvLaneFilter.hidden = !lane;
    if (lane) {
      setChildren(els.pvLaneFilter, `Showing only ${lane.label}. `,
        h('button', { type: 'button', class: 'link-btn t44', 'data-key': 'all-branches', onclick: () => setHistoryLane(null) }, 'Show all branches'));
      refocus(els.pvLaneFilter, filterKey);
    } else filterGone = !!filterKey;
  }

  // H1, H2, H4, H6.
  const filtered = historyRows(o, historyPerson, historyLane);
  const shown = filtered.slice(0, historyShown);
  const graph = historyGraph(shown, o.commits, o.lanes);
  const width = graphWidth(graph.cols);
  // The branch labels a row shows: a look only (its spoken name stays rowLabel).
  const tips = rowRefs(o.lanes);
  const tones = laneTones(o.lanes);
  const refs = new Map(shown.filter((sha) => tips.has(sha)).map((sha) => [sha, tips.get(sha).map((l) => [l.label, tones.get(l.key)])]));
  const rSig = JSON.stringify([width, graph.rows, [...refs], shown.map((sha) => {
    const c = o.commits[sha];
    return [c.name, c.text, c.at, c.kind, commitColour(c, o), fileCountText(c)];
  })]);
  if (rSig !== rowsSig) {
    rowsSig = rSig;
    rowsMinute = minute;
    drawRows(o, now, graph, width, shown, refs);
  } else if (rowsMinute !== minute) {
    rowsMinute = minute;
    patchAgo(o, now);
  }
  if (filterGone) storyFocusTarget()?.focus({ preventScroll: true });

  // H6, H7, E7.
  const empty = historyEmptyText(o, filtered);
  const more = shown.length < filtered.length;
  const cut = filtered.length ? historyEndText(shown.length, filtered.length, o.rowsCut) : null;
  const eSig = JSON.stringify([empty, more, cut]);
  if (eSig !== endSig) {
    endSig = eSig;
    const endKey = focusedKey(els.pvRowsEnd);
    const end = [];
    if (empty) end.push(h('p', { class: 'pv-small' }, empty));
    if (more) end.push(h('button', { type: 'button', class: 'btn btn-ghost', 'data-key': 'earlier', onclick: showEarlier }, 'Show earlier'));
    if (cut) end.push(h('p', { class: 'pv-small' }, cut));
    setChildren(els.pvRowsEnd, end);
    refocus(els.pvRowsEnd, endKey);
    // P4: the focused "Show earlier" went (every row is shown now): the last row takes the focus.
    if (endKey && !els.pvRowsEnd.contains(document.activeElement)) {
      const last = els.pvRows.lastElementChild?.querySelector('.pv-row-btn');
      if (last) focusRow(last.dataset.sha, { preventScroll: true });
      else storyFocusTarget()?.focus({ preventScroll: true });
    }
  }
}

function drawRows(o, now, graph, width, shown, refs) {
  const hadRowFocus = els.pvRows.contains(document.activeElement);
  const x = graphX;
  const mid = ROW_H / 2;   // the node sits by the row's first line of text; lines run to the row's foot
  if (!shown.includes(rowFocus)) rowFocus = shown[0] ?? null;
  els.pvStory.style.setProperty('--pv-gw', `${width}px`);
  els.pvStory.classList.toggle('has-refs', refs.size > 0);
  const rows = graph.rows.map((g) => {
    const c = o.commits[g.sha];
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'pv-graph');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', String(width));
    for (const t of g.through) svg.append(svgLine({ x1: x(t.col), y1: 0, x2: x(t.col), y2: '100%' }, t.colour));
    if (g.above) svg.append(svgLine({ x1: x(g.col), y1: 0, x2: x(g.col), y2: mid }, g.above));
    for (const e of g.ending) svg.append(svgPath(graphCurve(x(e.from), 0, x(g.col), mid), e.colour));
    // A line to another column curves over the row's first ROW_H; a row taller than that (stacked)
    // carries it on straight down to its foot.
    for (const s of g.starting) {
      if (s.to === g.col) svg.append(svgLine({ x1: x(g.col), y1: mid, x2: x(s.to), y2: '100%' }, s.colour));
      else svg.append(svgPath(graphCurve(x(g.col), mid, x(s.to), ROW_H), s.colour), svgLine({ x1: x(s.to), y1: ROW_H, x2: x(s.to), y2: '100%' }, s.colour));
    }
    // Match the shape key in the lanes. Always keep the author's initials
    // and colour, with the branch colour around them.
    const node = document.createElementNS(SVG, 'g');
    node.setAttribute('class', `pv-node ${colourClassOf(commitColour(c, o))} ${g.colour}`);
    const turn = c.kind === 'turn';
    const ring = document.createElementNS(SVG, turn ? 'circle' : 'rect');
    if (turn) {
      ring.setAttribute('cx', String(x(g.col)));
      ring.setAttribute('cy', String(mid));
      ring.setAttribute('r', '11');
    } else {
      ring.setAttribute('x', String(x(g.col) - 10));
      ring.setAttribute('y', String(mid - 10));
      ring.setAttribute('width', '20');
      ring.setAttribute('height', '20');
      ring.setAttribute('rx', '4');
    }
    const face = document.createElementNS(SVG, 'text');
    face.setAttribute('x', String(x(g.col)));
    face.setAttribute('y', String(mid));
    face.textContent = initials(c.name);
    node.append(ring, face);
    svg.append(node);
    const tags = refs.get(g.sha) ?? [];
    const row = h('li', { class: 'pv-row' }, svg,
      h('button', {
        type: 'button', class: 'pv-row-btn', 'data-sha': g.sha, 'aria-label': rowLabel(c, now),
        tabindex: g.sha === rowFocus ? '0' : '-1',
      },
      h('span', { class: 'pv-row-text' }, c.text),
      h('span', { class: 'pv-row-meta' },
        tags.length ? h('span', { class: 'pv-row-refs' },
          h('span', { class: `pv-pill ${tags[0][1]}`, title: tags.map((t) => t[0]).join(', ') }, tags[0][0]),
          tags.length > 1 ? h('span', { class: 'pv-pill-more' }, `+${tags.length - 1}`) : null) : null,
        h('span', { class: 'pv-row-name' }, c.name),
        h('time', { class: 'pv-row-when', datetime: c.at, title: new Date(c.at).toLocaleString() }, agoText(c.at, now)))));
    // A lane's tip: a band in its first label's colour, from the row's edge to the node (a look only).
    if (tags.length) {
      row.classList.add('has-band', tags[0][1]);
      row.style.setProperty('--pv-nx', `${x(g.col)}px`);
    }
    return row;
  });
  els.pvRows.replaceChildren(...rows);
  if (hadRowFocus && rowFocus) rowButton(rowFocus)?.focus({ preventScroll: true });
  // A card opened from a row follows its row (by sha) into the new list, or closes with it.
  if (card?.history) {
    const again = rowButton(card.sha);
    if (again && o.commits[card.sha]) { card.dot = again; again.classList.add('is-open'); placeCard(); } else dropCard(storyFocusTarget);
  }
}

// The minute moved and nothing else: only the "ago" texts and the names that carry them.
function patchAgo(o, now) {
  for (const btn of els.pvRows.querySelectorAll('.pv-row-btn')) {
    const c = o.commits[btn.dataset.sha];
    if (!c) continue;
    btn.setAttribute('aria-label', rowLabel(c, now));
    setText(btn.querySelector('.pv-row-when'), agoText(c.at, now));
  }
}

const rowButton = (sha) => els.pvRows.querySelector(`.pv-row-btn[data-sha="${CSS.escape(sha)}"]`);
// Where the focus goes when what held it in the history went away: the list's tab stop, else
// "Everyone"; the heading while the history could not be read (both are hidden then).
function storyFocusTarget() {
  if (els.pvStory.classList.contains('is-unread')) return els.pvTitle;
  return (rowFocus && rowButton(rowFocus)) || els.pvPeople.querySelector('[data-key="everyone"]');
}

// The focus goes to the first row it added, not to the page (the button may be gone). The button
// lets go of it first, so the rebuild does not focus its new copy a page further down.
function showEarlier() {
  const first = els.pvRows.children.length;
  historyShown += HISTORY_PAGE;
  if (els.pvRowsEnd.contains(document.activeElement)) document.activeElement.blur();
  render();
  const row = els.pvRows.children[first]?.querySelector('.pv-row-btn');
  if (row) focusRow(row.dataset.sha);
}

function focusRow(sha, options) {
  const next = rowButton(sha);
  if (!next) return;
  for (const b of els.pvRows.querySelectorAll('.pv-row-btn[tabindex="0"]')) b.tabIndex = -1;
  next.tabIndex = 0;
  rowFocus = sha;
  next.focus(options);
}
els.pvRows.addEventListener('keydown', (e) => {
  const btn = e.target.closest?.('.pv-row-btn');
  if (!btn) return;
  if (e.key === 'Escape' && card) {
    e.preventDefault();
    closeCard(true);
    return;
  }
  const list = [...els.pvRows.querySelectorAll('.pv-row-btn')];
  const to = rowMove(list.indexOf(btn), list.length, e.key);
  if (to === null) return;
  e.preventDefault();
  focusRow(list[to].dataset.sha);
});
// P5: a row's graph node stands for the row's button (a pointer convenience: the graph is
// aria-hidden, so it is no tab stop and has no name).
const rowOfNode = (target) => (target?.closest?.('.pv-node') ? target.closest('.pv-row')?.querySelector('.pv-row-btn') ?? null : null);
els.pvRows.addEventListener('click', (e) => {
  const btn = rowOfNode(e.target) ?? e.target.closest?.('.pv-row-btn');
  if (!btn) return;
  focusRow(btn.dataset.sha);
  if (card?.dot === btn) closeCard(true);
  else openCard(btn, btn.dataset.sha, { history: true });
});
els.pvRows.addEventListener('focusout', () => cardFocusOut());

// C5. The active session: straight to the chat. Another one: joined as the list does; a refused
// join shows its error and the Project screen stays (E10).
async function openInChat(c, button) {
  const dot = card?.dot;
  pendingReveal = { session: c.session, seq: c.seq };
  if (view?.session?.id !== c.session) {
    const idle = button.textContent;
    button.textContent = joinWords(true, idle);
    const r = await joinSession(c.session, sessionLabel(c.session), button);
    if (button.isConnected) button.textContent = joinWords(false, idle);
    if (!r) {
      pendingReveal = null;
      // The question took the focus from the card, which closed it.
      if (focusLost()) (dot?.isConnected ? dot : els.projectBtn).focus();
      return;
    }
  }
  closeCard(false);
  setScreen('chat');
}

// The reply of an "Open in chat": in view the way showMe scrolls, then focused. The chat's
// person filter is cleared when it hides it.
async function revealItem(seq) {
  if (!itemEls.has(seq) && !await loadEarlier(seq)) return;
  let el = itemEls.get(seq);
  if (!el) return;
  if (el.hidden && filter !== null) {
    setFilter(null);
    el = itemEls.get(seq);
  }
  const top = el.getBoundingClientRect().top - els.scroller.getBoundingClientRect().top + els.scroller.scrollTop;
  els.scroller.scrollTo({ top: Math.max(0, top - 16), behavior: reducedMotion() ? 'auto' : 'smooth' });
  el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
}

// ---- the whole page -----------------------------------------------------------------------
function renderWelcome(message) {
  els.main.classList.add('no-session');
  els.welcome.hidden = false;
  const inner = h('div', { class: 'inner' }, mark(56));
  if (message) inner.append(h('p', {}, message));
  else {
    inner.append(h('h2', {}, 'Start a session'), startForm.el);
    startForm.preview();
  }
  setChildren(els.welcome, inner);
}

let welcomeSig = '';
function render() {
  showDraft(view?.session?.id ?? null);
  renderSide();
  renderBars();
  if (view) renderPlanNotice();
  showInvite();
  if (renderProjectScreen()) return;
  const s = view?.session;
  if (!s) {
    const sig = String(!!view);
    if (sig !== welcomeSig || !els.main.classList.contains('no-session')) {
      welcomeSig = sig;
      renderWelcome(view ? null : 'Connecting to Conflab…');
    }
    sessionId = null;
    previews.close();
    barState = null;
    els.bar.replaceChildren();
    askSig = '';
    renderDecisions();
    return;
  }
  previews.update();
  welcomeSig = '';
  els.main.classList.remove('no-session');
  els.welcome.hidden = true;

  if (s.id !== sessionId) {
    sessionId = s.id;
    filter = null;
    dividerSeq = null;
    dividerDismissed = false;
    firstRender = true;
    markedSeq = 0;
    passTo = null;
    barState = null;
    for (const el of [...els.stream.children]) el.remove();
    itemEls.clear(); itemSigs.clear(); dayEls.clear(); lostEls.clear(); newEl = null; work = null;
    passRow = null; footEl = null; askSig = '';
    personEls.clear(); els.people.replaceChildren();
    els.announce.replaceChildren();
    cardSig = ''; pendingSig = '';
    decRowEls.clear(); decidedEls.clear();
  }
  if (filter !== null && !s.people.some((p) => p.id === filter)) filter = null;

  // Back from the Project screen: the chat where it was (a hidden scroller loses its place).
  if (restoreChat) {
    if (restoreChat.id === s.id && !firstRender) els.scroller.scrollTop = restoreChat.atBottom ? els.scroller.scrollHeight : restoreChat.top;
    restoreChat = null;
  }
  const wasAtBottom = atBottom();
  const lastBefore = els.stream.lastElementChild?.dataset.seq;
  applyLayoutClasses();
  els.main.classList.toggle('is-running', !!s.running);
  renderHeader();
  renderPeople();
  const cardNew = cardOn && els.catchup.hidden;
  renderCard();
  renderStream();
  renderFilterLine();
  renderEmpty();
  renderBar();
  renderDecisions();

  const shown = shownItems();
  const lastNow = shown.length ? String(shown[shown.length - 1].seq) : undefined;
  if (firstRender || (cardNew && wasAtBottom)) {
    if (cardOn) els.scroller.scrollTop = 0;
    else scrollToBottom();
  } else if (wasAtBottom && lastNow !== lastBefore) scrollToBottom();
  else if (wasAtBottom) scrollToBottom();
  firstRender = false;
  // C5: after the session's own first-render scroll, so the reply ends in view.
  if (pendingReveal?.session === s.id) {
    const { seq } = pendingReveal;
    pendingReveal = null;
    revealItem(seq);
  }
  checkSeen();
  checkFilesHere();
}

// ---- start --------------------------------------------------------------------------------
function start() {
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get('t');
  try {
    if (fromUrl) sessionStorage.setItem(TOKEN_KEY, fromUrl);
    token = fromUrl || sessionStorage.getItem(TOKEN_KEY);
  } catch {
    token = fromUrl;
  }
  if (fromUrl) {
    url.searchParams.delete('t');
    history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
  }
  layout = layoutState(storedLayout(), window.innerWidth);
  applyLayoutClasses();
  if (!token) {
    els.projectBtn.disabled = true;
    renderSide();
    renderWelcome('Open Conflab from the link printed in your terminal.');
    return;
  }
  render();
  connect();
}

start();
