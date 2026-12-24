// The page's pure helpers: no DOM, no globals at import time, so node:test can import them.
// Everything here returns plain strings and objects. The page inserts every string as text.

import { plainLine, plainText } from './text.js';

const asText = (v) => (typeof v === 'string' ? v : '');
const peopleOf = (view) => (Array.isArray(view?.session?.people) ? view.session.people : []);
const meOf = (view) => view?.me?.id ?? null;
const findPerson = (id, view) => peopleOf(view).find((p) => p.id === id) ?? null;
const nameOf = (id, view) => findPerson(id, view)?.name || String(id ?? '');

// ---- which AI ----

export const AI_CHOICES = [['claude', 'Claude'], ['chatgpt', 'ChatGPT']];

// The name of the AI behind an entry of the log, a live snapshot or the view's `ai`: ChatGPT only
// when it says exactly that. Anything else is Claude, as every entry was before there were two.
export function aiOf(entry) {
  return entry?.tool === 'chatgpt' ? 'ChatGPT' : 'Claude';
}
// The one my next prompt goes to.
export const myAi = (view) => aiOf(view?.ai);

// The one a person's newest reply or stopped turn came from, or null.
function lastAi(by, view) {
  const items = Array.isArray(view?.session?.items) ? view.session.items : [];
  const last = items.findLast((it) => (it?.kind === 'reply' || it?.kind === 'stopped') && it.by === by);
  return last ? aiOf(last) : null;
}

// The one a turn without a reply yet runs on: the prompt's own entry says it. Until mine is in the
// log, `live`, what is known of that run (my own, or the snapshot another computer sent), then what
// I chose; for someone else, what they used last.
export function turnAi(view, by, live = null) {
  const sent = Array.isArray(view?.session?.items) ? view.session.items.at(-1) : null;
  if (sent?.kind === 'prompt' && sent.by === by) return aiOf(sent);
  if (by === meOf(view)) return live?.tool ? aiOf(live) : myAi(view);
  return live ? aiOf(live) : lastAi(by, view) ?? 'Claude';
}

// The one my last prompt went to: the "Last prompt" line is about that one.
export function lastPromptAi(view) {
  const s = view?.session;
  return (s?.running || s?.sending ? null : lastAi(meOf(view), view)) ?? myAi(view);
}

// Up to two letters: the first of the first word and of the last word.
export function initials(name) {
  const words = asText(name).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = (w) => [...w][0].toUpperCase();
  return words.length === 1 ? first(words[0]) : first(words[0]) + first(words[words.length - 1]);
}

// Whether changes of my own are all that keeps this folder from being as the session's code is. Nothing is wrong
// then. Not so when the session has gone on meanwhile, or when control was taken.
const onlyMine = (s) => !s.controlTaken && !s.step?.inStep && !s.step?.half?.length
  && ((s.step?.reason === 'local-changes' && s.step.head === s.commit) || (s.step?.reason === 'local-commits' && s.step.ahead === true));

// 'ok' | 'sync' | 'own' | 'warn' | 'offline': which of the header statuses applies.
export function statusKind(view) {
  if (view?.offline) return 'offline';
  const s = view?.session;
  if (!s) return 'sync';
  if (s.controlTaken) return 'warn';
  if (s.step?.inStep) return 'ok';
  if (onlyMine(s)) return 'own';
  return ['local-changes', 'local-commits', 'wrong-branch', 'names'].includes(s.step?.reason) ? 'warn' : 'sync';
}

export function headerStatus(view) {
  switch (statusKind(view)) {
    case 'offline': return 'Cannot reach GitHub';
    case 'own': return 'Changes not shared yet';
    case 'warn': return 'You are out of step';
    case 'ok': return `Your copy is on ${asText(view.session.commit)}`;
    default: return 'Updating…';
  }
}

export function personStatus(person, view) {
  if (person?.hasControl) return person.id === meOf(view) ? 'You have control' : 'Has control';
  if (person?.requesting) return 'Asking for control';
  return 'Following along';
}

export function colourOf(personId, view) {
  const p = findPerson(personId, view);
  return p && Number.isInteger(p.colour) ? p.colour : null;
}

export function layoutState(stored, widthPx) {
  return stored === 'columns' && widthPx >= 700 ? 'columns' : 'chat';
}

export function itemPeople(item) {
  switch (item?.kind) {
    case 'prompt': case 'reply': case 'stopped': return [item.by];
    case 'pass': return [item.from, item.to];
    case 'takeover': return [item.by, item.from];
    case 'change': return item.by ? [item.by] : [];   // a row of the project history
    default: return [];
  }
}

export function filterItems(items, personId) {
  if (personId == null) return items;
  return items.filter((it) => itemPeople(it).includes(personId));
}

const isShared = (item) => item?.kind === 'pass' || item?.kind === 'takeover' || item?.kind === 'outside';

export function itemPlacement(item, view, layout) {
  if (isShared(item)) return { column: 'all', side: 'centre' };
  const side = item?.by === meOf(view) ? 'mine' : 'theirs';
  if (layout !== 'columns') return { column: 'all', side };
  const index = peopleOf(view).findIndex((p) => p.id === item?.by);
  return { column: index < 0 ? 'all' : index + 1, side };
}

export function composerState(view, nowMs) {
  const s = view?.session;
  if (!s) return 'none';
  if (s.holder === meOf(view)) return 'write';
  const r = s.myRequest;
  if (!r) return 'request';
  if (r.declined) return 'requested';
  const at = Date.parse(r.canTakeAt);
  return Number.isFinite(at) && nowMs >= at ? 'can-take' : 'requested';
}

// A turn of mine that another Conflab under my name runs (the engine's `elsewhere`): my prompt is
// the last item and nothing runs here. The working box says so, and its Stop ends that turn.
export function elsewhereLine(ai = 'Claude') {
  return `${ai} is working on this in another Conflab under your name.`;
}

export function turnElsewhere(view) {
  const s = view?.session;
  const items = Array.isArray(s?.items) ? s.items : [];
  const last = items[items.length - 1];
  return s?.elsewhere === true && !s.running && last?.kind === 'prompt' && last.by === meOf(view);
}

export function stopLabel(view) {
  return turnElsewhere(view) ? 'Stop that turn' : 'Stop';
}

// Whether the working box shows Stop: for my own run once its progress is here (`hasLive`), for a
// turn of mine in another Conflab, and for my turn whose save keeps failing (the engine's saveFailed).
export function stopShown(view, hasLive) {
  const s = view?.session;
  if (!s) return false;
  if (hasLive || turnElsewhere(view)) return true;
  const items = Array.isArray(s.items) ? s.items : [];
  const last = items[items.length - 1];
  return s.saveFailed === true && !s.running && last?.kind === 'prompt' && last.by === meOf(view);
}

// ---- a prompt on its way, and what the working box says ----

// Under my prompt while it is being sent, in place of its time.
export const SENDING_MARK = 'Sending…';

const PHASES = {
  checking: () => 'Getting ready…', 'sign-in': (ai) => `Checking your ${ai} sign-in…`, sharing: () => 'Sharing your prompt…', starting: (ai) => `Starting ${ai}…`,
};

// The working box's words for a phase of the engine's `sending`. Before the first view of the
// send arrives (no phase yet) Conflab is getting ready.
export function phaseText(phase, ai = 'Claude') {
  return (Object.hasOwn(PHASES, phase) ? PHASES[phase] : PHASES.checking)(ai);
}

// My prompt on its way to my AI, as the page draws it until the log has it. The view's `sending`
// is this computer's own send, so it is drawn also after a reload and never on anyone else's
// page. Until a view says so, the page's own echo of what was in the box is drawn:
// { text, after, session, seen }, with `after` the seq of the newest item when Send was pressed
// and `seen` once a view had `sending`. The engine logs the prompt before it starts Claude, so a
// view can have both: then the log's bubble is the one drawn. My prompt is in the log when one of
// mine came after `after`; with no echo (a reload), when the last item is my prompt with the
// words being sent. The echo is settled (null) once my prompt is in the log, when a send it saw
// stopped with nothing logged and nothing running (refused), and in another session or none.
// The page also drops it when its POST answers, so it never outlives the send.
// Returns { echo, bubble }: the echo to keep, and the bubble to draw ({ text, phase }) or null.
export function promptOnItsWay(echo, view) {
  const none = { echo: null, bubble: null };
  const s = view?.session;
  if (!s) return none;
  const items = Array.isArray(s.items) ? s.items : [];
  const me = meOf(view);
  const own = echo && echo.session === s.id ? echo : null;
  const last = items[items.length - 1];
  const sending = s.sending && typeof s.sending.text === 'string' ? s.sending : null;
  const logged = own
    ? items.some((it) => it?.kind === 'prompt' && it.by === me && it.seq > own.after)
    : Boolean(sending) && last?.kind === 'prompt' && last.by === me && last.text === sending.text;
  if (logged) return none;
  if (sending) {
    const phase = Object.hasOwn(PHASES, sending.phase) ? sending.phase : null;
    return { echo: own ? { ...own, seen: true } : null, bubble: { text: sending.text, phase } };
  }
  if (!own || (own.seen && !s.running)) return none;
  return { echo: own, bubble: { text: own.text, phase: null } };
}

const seconds = (ms) => (Number.isFinite(ms) && ms >= 0 ? (Math.round(ms / 100) / 10).toFixed(1) : null);

// The muted line under the sign-in line, from the view's `timings` of my last prompt, in parts
// that each fit the sidebar on a line of their own: "Last prompt:", "shared in 0.4 s,", "Claude
// started after 1.9 s". A number that is missing (Claude's first line has not come, or never came)
// leaves its part out; [] when neither is there.
export function timingsLines(timings, ai = 'Claude') {
  if (!timings || typeof timings !== 'object') return [];
  const shared = seconds(timings.shareMs);
  const started = seconds(timings.sendToFirstLineMs);
  const parts = [];
  if (shared !== null) parts.push(`shared in ${shared} s`);
  if (started !== null) parts.push(`${ai} started after ${started} s`);
  return parts.length ? ['Last prompt:', ...parts.map((p, i) => (i < parts.length - 1 ? `${p},` : p))] : [];
}

// The same on one line: "Last prompt: shared in 0.4 s, Claude started after 1.9 s"; '' for none.
export function timingsLine(timings, ai) {
  return timingsLines(timings, ai).join(' ');
}

// Hours and minutes of a time (ms) in the person's own locale and time zone, as the chat shows
// times; '' when it cannot be read.
export function clockTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

// The command Claude is running: the newest line of a turn's trail while it is a command step
// ("Ran <command>", the trail's own cleaned wording) that has not ended. A command has ended once
// the trail marks it so (ended: any result came, also an empty one). An entry without the mark
// (from an older Conflab, or already in the shared log) has ended once it printed (out), failed,
// was refused or shortened, or once anything came after it. Other steps
// (reading, editing, searching) are quick, and their end is only seen when the next line comes,
// so they are not named. { label, command } or null.
export function currentStep(trail) {
  const list = (Array.isArray(trail) ? trail : []).filter(Boolean);
  const last = list[list.length - 1];
  if (last?.k !== 'step' || typeof last.label !== 'string' || !last.label.startsWith('Ran ')) return null;
  if (last.ended === true) return null;
  if (last.out !== undefined || last.failed === true || last.denied === true || last.cut === true) return null;
  const command = last.label.slice(4).trim();
  return command ? { label: last.label, command } : null;
}

// When the command Claude runs started, as far as this page can know: the moment it first saw it.
// A command that was already open the first time the page drew the box (`firstLook`: after a
// reload, or opening the page mid-command) gets no time, since the page cannot know it.
// prev and the result: { label, since }.
export function stepClock(prev, step, firstLook, nowMs) {
  const label = step?.label ?? null;
  if (label === (prev?.label ?? null)) return { label, since: label === null ? null : prev.since ?? null };
  return { label, since: label !== null && !firstLook ? nowMs : null };
}

// What the box's role="status" line says, from what it said (prev; null before the box's first
// draw) and what the box shows (says): the shown words without the time. When a command ends the
// line is emptied rather than saying "Claude is working…" again: text taken away is not read out,
// so a command is announced once, and the line never holds a command that has ended. It stays
// empty while Claude works, until something else is to be said.
export function spokenWords(prev, says) {
  const text = asText(says?.text);
  const quiet = prev === '' || asText(prev).startsWith('Running: ');
  return quiet && /(?:Claude|ChatGPT) is working…$/.test(text) ? '' : text;
}

// A session row's label, or an "Open in chat" button's words, while a join is on its way (J5):
// "Joining…", like Start's "Starting…"; `idle` otherwise.
export function joinWords(joining, idle) {
  return joining ? 'Joining…' : idle;
}

// The line under a session's name in the list, or null for the open one. A session made by a newer
// Conflab cannot be joined, and says so (the words of store.mjs's NEWER_CONFLAB).
export function sessionHint(s) {
  if (s.newer) return 'This session was made with a newer Conflab. Update Conflab to open it.';
  return s.active ? null : `Join · this folder moves to conflab/${s.id}`;
}

// Why session `id` cannot be opened here (a newer Conflab made it), or null.
export function newerSession(view, id) {
  const s = view?.sessions?.find((x) => x.id === id);
  return s?.newer ? sessionHint(s) : null;
}

// Who can read the project, in the words of the warning (the engine's refusal is the first two).
export const PUBLIC_LINE = 'This project is public';
export const PUBLIC_WHO = 'Anyone on the internet can read this conversation and its decisions, including after the session ends.';
export const PUBLIC_AGREE = 'I understand that anyone can read it';
export const NOW_PUBLIC = 'This project is now public. Anyone can read the conversations already in it.';

// How Claude is paid for: Claude's own, as another tool would have its own.
export const CLAUDE_PAY_CHOICES = [['subscription', 'My Claude subscription'], ['api', 'My API account']];
export const API_ACCOUNT = 'Claude Code uses the API account it is signed in to on this computer. Anthropic charges that account for every prompt.';
export const API_NO_KEY = 'Conflab does not use a key set in ANTHROPIC_API_KEY.';
export const API_CONFIRM = 'Use my API account';
export const API_SIGN_IN = 'claude auth login --console';
const CLAUDE_SIGN_IN = 'claude auth login';
const CLAUDE_OFFERS = { 'claude-on-api': 'api', 'claude-unknown': 'api', 'claude-on-subscription': 'subscription' };

// Whether Claude Code is signed in the way the person pays: ok (words) when it is, else problem,
// and offer: the choice that would settle it, when there is one.
export function claudeSignIn(view) {
  const { signIn = null, claudePay, claudeMismatch } = view ?? {};
  const api = claudePay === 'api';
  const problem = problemNotice(view) ? null : view?.claudeProblem || null;
  const offer = problem && Object.hasOwn(CLAUDE_OFFERS, claudeMismatch ?? '') ? CLAUDE_OFFERS[claudeMismatch] : null;
  if (offer || !signIn) return { ok: null, problem, offer };
  // With a problem, it is one a run met: the shared chat only says that Claude could not run.
  if (!problem && (api ? ['api', 'unknown'].includes(signIn.kind) : signIn.onSubscription)) {
    return { ok: api ? 'API account in use' : 'Subscription active', problem: null, offer: null };
  }
  return {
    ok: null, offer: null,
    problem: problem ?? `Claude Code is not signed in with your ${api ? 'API account' : 'Claude subscription'}.${
      // An engine that knows two AIs also has the button that signs in.
      view.ai ? '' : ` Open a terminal, run "${api ? API_SIGN_IN : CLAUDE_SIGN_IN}", and sign in.`}`,
  };
}

// ---- the AI I use: its sign-in, and what is in its way ----
// The view's `ai` (an older engine sends none: then all of this is about Claude alone). The bar
// over the conversation has the full sentence and its buttons (aiBar), the panel a few words
// (aiState). Both are told only about the tool I chose.

export const USAGE_URL = 'https://chatgpt.com/settings/usage';
// Where Conflab can be disconnected: signOutNote names the way from there.
export const CHATGPT_SETTINGS_URL = 'https://chatgpt.com/settings';
const CHATGPT_APP_URL = 'https://chatgpt.com/download';
const CODEX_URL = 'https://learn.chatgpt.com/docs/codex/cli';
const CLAUDE_CODE_URL = 'https://code.claude.com/docs/en/setup';
// OpenAI's own words for the first sign-in (developers.openai.com/siwc/ui-ux-guidelines).
export const PLAN_NOTICE = {
  title: "You're using your ChatGPT plan",
  text: 'What you ask ChatGPT in Conflab uses your ChatGPT plan. You can manage usage in your ChatGPT settings.',
};
// Which plans hold for an open-source app is not said in one place at OpenAI: the page that names plans
// (PLANS_URL) does it for other kinds of apps, so the text names none and the link goes there.
export const PLAN_OFFER = 'Your prompts use your paid ChatGPT plan. Conflab charges nothing.';
export const PLANS_URL = 'https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites';

const toolOf = (view) => (view?.ai?.tool === 'chatgpt' ? 'chatgpt' : 'claude');
const isSigningIn = (signIn) => signIn?.state === 'waiting' || signIn?.state === 'slow';
// The engine's words about a sign-in, unless they hold an address with something behind it: the
// sign-in's own addresses carry codes, which the page never shows.
const signInText = (signIn) => (asText(signIn?.text) && !/:\/\/\S*[?#]/.test(signIn.text) ? signIn.text : null);

// What stands between me and ChatGPT: a code, or null. Signing in needs no Codex, so not having
// looked for it yet (found: null) is not in the way. `trouble`: a sign-in that is there and still
// does not work.
function chatgptLacks(view) {
  const c = view.ai.chatgpt;
  if (c?.check && c.offered !== true) return c.found === false ? 'codex' : { running: 'checking', no: 'check-no' }[c.check.state] ?? 'check';
  if (c?.offered !== true) return 'offer';
  if (c.found === false) return 'app';
  if (c.trouble === 'no-answer') return 'no-answer';
  if (c.known === false) return 'asking';
  if (!c.signedIn) return c.needsSignIn ? 'again' : 'sign-in';
  if (!c.planUse) return 'plan';
  if (c.trouble) return c.trouble === 'plan' ? 'other-plan' : 'again';
  return view.ai.problem ? 'no-answer' : null;
}
const CHATGPT_LACKS = {
  offer: { short: 'Not available here', text: 'ChatGPT cannot be used here.' },
  // Only on Windows. The page that names the program says how to install it, too.
  codex: { short: 'Codex not found', text: 'Conflab needs OpenAI\'s Codex on this computer, and the one inside the ChatGPT app for Windows cannot be used. Install Codex as OpenAI\'s page says under "Windows", then check again.' },
  check: { short: 'Not checked yet', text: 'This tests on your computer, in folders of its own, whether Windows keeps ChatGPT inside a project. Nothing is sent to OpenAI, and nothing of yours is touched. Your virus scanner may report it. On a computer that your employer looks after, ask them first.' },
  checking: { short: 'Checking this computer…', text: 'Checking this computer. It takes a few minutes, and a small window may open and close by itself.' },
  'check-no': { short: 'Not available here', text: 'ChatGPT cannot be used here.' },
  app: { short: 'ChatGPT app not found', text: 'Conflab needs the ChatGPT app on this computer, or Codex on its own.' },
  again: { short: 'Sign in to ChatGPT again', text: 'Your ChatGPT sign-in has ended. Sign in again to go on.' },
  'sign-in': { short: 'Not signed in to ChatGPT', text: 'You are not signed in with ChatGPT.' },
  plan: { short: 'Plan use not allowed', text: 'Conflab may not use your ChatGPT plan yet. Sign in again and allow it.' },
  'other-plan': { short: 'This plan cannot be used', text: 'The plan of this ChatGPT account cannot be used in Conflab.' },
  'no-answer': { short: 'ChatGPT is not ready', text: 'Conflab could not ask for your ChatGPT sign-in.' },
  asking: { short: 'Checking…', text: null },
};

const CLAUDE_KINDS = {
  api: 'Signed in to an API account', subscription: 'Signed in with a Claude subscription',
  unknown: 'Not clear how Claude is paid for', other: 'Signed in to another provider',
};
const CLAUDE_FOUND_OUT = { 'claude-on-api': 'api', 'claude-on-subscription': 'subscription', 'claude-unknown': 'unknown' };
function claudeShort(view) {
  const { ok, problem } = claudeSignIn(view);
  if (view.ai?.claude?.found === false) return { kind: 'bad', text: 'Claude Code not found' };
  if (ok) return { kind: 'good', text: ok };
  if (!problem) return { kind: '', text: view.ai && !view.ai.claude?.ready ? 'Checking…' : '' };
  if (!view.signIn) return { kind: 'bad', text: 'Claude is not ready' };
  const kind = CLAUDE_FOUND_OUT[view.claudeMismatch] ?? view.signIn.kind;
  return { kind: 'bad', text: CLAUDE_KINDS[kind] ?? 'Not signed in to Claude' };
}

// The panel's few words about my AI: { kind: 'good' | 'bad' | 'wait' | '', text }.
export function aiState(view) {
  if (!view) return { kind: '', text: '' };
  const tool = toolOf(view);
  const own = view.ai?.[tool];
  if (isSigningIn(own?.signIn)) return { kind: 'wait', text: 'Waiting for your sign-in' };
  if (own?.signIn?.state === 'failed' && !own.ready) return { kind: 'bad', text: 'Sign-in did not work' };
  if (tool === 'claude') return claudeShort(view);
  const lacks = chatgptLacks(view);
  if (lacks === 'asking' || lacks === 'check') return { kind: '', text: CHATGPT_LACKS[lacks].short };
  if (lacks === 'checking') return { kind: 'wait', text: CHATGPT_LACKS.checking.short };
  if (lacks) return { kind: 'bad', text: CHATGPT_LACKS[lacks].short };
  return own.found === null ? { kind: '', text: 'Checking…' } : { kind: 'good', text: 'Signed in to ChatGPT' };
}

// The ChatGPT accounts saved on this computer, while ChatGPT is my AI.
export function chatgptAccounts(view) {
  const c = toolOf(view) === 'chatgpt' && view.ai.chatgpt?.offered === true ? view.ai.chatgpt : null;
  const accounts = Array.isArray(c?.accounts) ? c.accounts : [];
  return { active: accounts.find((a) => a.active) ?? null, others: accounts.filter((a) => !a.active) };
}

// What is said about ChatGPT where it is being tried out: on Windows. '' anywhere else.
export function chatgptTrial(view) {
  const c = view?.ai?.chatgpt;
  if (!c?.check) return '';
  if (toolOf(view) !== 'chatgpt') return 'ChatGPT: being tried out on Windows';
  return `Being tried out on Windows${c.offered === true ? ': use it only in a project you can afford to lose' : ''}`;
}

// What the check of this computer ended with, as text to send to someone, or null.
export const checkResult = (view) => (toolOf(view) === 'chatgpt' && asText(view.ai.chatgpt?.check?.result)) || null;

// Whose ChatGPT sign-in is still stored here although ChatGPT cannot be used on this computer: the accounts,
// '' when they cannot be read, or null. All that is left to do with it is to end it.
export function chatgptKept(view) {
  const c = view?.ai?.chatgpt;
  if (c?.offered !== false || c.kept !== true) return null;
  return (Array.isArray(c.accounts) ? c.accounts : []).map((a) => asText(a?.label)).filter(Boolean).join(', ');
}

// When OpenAI did not confirm that a sign-out ended the sign-in: said until I have read it, whichever
// AI I use by then.
export function signOutNote(view) {
  return asText(view?.ai?.chatgpt?.signOutNote) || null;
}

// The bar about my AI, or null: { kind: 'error' | 'notice', text, hint (another way on, or null),
// command (to copy, or null) and or (what is said before it), actions, signing (it is about a sign-in,
// not about what is missing), closable }.
// An action: { do: 'sign-in' | 'cancel' | 'look' | 'pay', label, … } or { url, label }. Where a button
// signs in, the command is the second way, and the only one the bar names.
const OR_TERMINAL = 'Or run this in a terminal:';
const USE_CHATGPT = 'You can also use ChatGPT: choose it under "Your AI".';
export function aiBar(view) {
  if (!view) return null;
  const tool = toolOf(view);
  const chatgpt = tool === 'chatgpt';
  const own = view.ai?.[tool];
  const state = own?.signIn?.state;
  const bar = { kind: 'error', hint: null, command: null, or: null, actions: [], signing: false, closable: false };
  const command = chatgpt ? null : view.claudePay === 'api' ? API_SIGN_IN : CLAUDE_SIGN_IN;
  const signIn = chatgpt
    ? { do: 'sign-in', tool, account: chatgptAccounts(view).active?.key ?? 'new', label: 'Continue with ChatGPT' }
    : { do: 'sign-in', tool, label: 'Sign in to Claude Code' };

  if (isSigningIn(own?.signIn)) {
    const slow = state === 'slow';
    const text = signInText(own.signIn) ?? (slow
      ? `Still waiting for your sign-in.${chatgpt ? ' If no page opened in your browser, cancel and try again.' : ''}`
      : `Finish signing in ${chatgpt ? 'with ChatGPT' : 'to Claude Code'} in your browser, then come back here.`);
    const second = slow && command ? { command, or: 'If no page opened, or it shows you a code, run this in a terminal instead:' } : {};
    return { ...bar, ...second, kind: 'notice', text, signing: true, actions: [{ do: 'cancel', tool, label: 'Cancel' }] };
  }
  if (state === 'failed') {
    const text = signInText(own.signIn) ?? 'The sign-in did not work. Try again.';
    return { ...bar, text, command, or: command && OR_TERMINAL, signing: true, actions: [signIn], closable: own.ready === true };
  }

  // Why the engine would not take a prompt now, unless that has a line of its own.
  const problem = view.ai?.problem && view.ai.problem !== problemNotice(view) ? view.ai.problem : null;
  const look = { do: 'look', tool, label: 'Check again' };
  if (chatgpt) {
    const lacks = chatgptLacks(view);
    if (['codex', 'check', 'checking', 'check-no'].includes(lacks)) {
      const { step, why } = own.check;
      const useClaude = { do: 'look', tool: 'claude', label: 'Use Claude' };
      const [what, actions] = {
        codex: [null, [{ url: CODEX_URL, label: 'Get Codex from OpenAI' }, look]],
        check: [null, [{ do: 'check', label: 'Check this computer' }]],
        checking: [null, []],
        'check-no': [asText(why), [...(checkResult(view) ? [{ do: 'copy', label: 'Copy the result' }] : []), { do: 'check', label: 'Check again' }, useClaude]],
      }[lacks];
      return { ...bar, kind: lacks === 'check-no' || lacks === 'codex' ? 'error' : 'notice', text: what || CHATGPT_LACKS[lacks].text, hint: lacks === 'checking' ? asText(step) || null : null, actions };
    }
    const text = problem ?? (lacks === 'offer' && own?.why ? own.why : CHATGPT_LACKS[lacks]?.text);
    if (!text) return null;
    const actions = lacks === 'app' ? [{ url: CHATGPT_APP_URL, label: 'Get the ChatGPT app' }, look]
      : lacks === 'no-answer' ? [look]
        : lacks === 'other-plan' ? [{ ...signIn, account: 'new', label: 'Use another account' }]
          : lacks === 'offer' ? [{ do: 'look', tool: 'claude', label: 'Use Claude' }] : lacks ? [signIn] : [];
    return { ...bar, text, actions };
  }
  const { ok, problem: wrong, offer } = claudeSignIn(view);
  // Someone with only ChatGPT starts here too: Claude is what is chosen before anyone chose.
  const other = view.ai?.chatgpt?.offered === true || view.ai?.chatgpt?.check
    ? { hint: USE_CHATGPT, actions: [{ do: 'look', tool: 'chatgpt', label: 'Use ChatGPT' }] } : { hint: null, actions: [] };
  if (own?.found === false) {
    return {
      ...bar, text: wrong ?? problem ?? 'Claude Code was not found on this computer.', hint: other.hint,
      actions: [{ url: CLAUDE_CODE_URL, label: 'Install Claude Code' }, look, ...other.actions],
    };
  }
  const text = wrong ?? problem;
  if (!text) return null;
  const actions = offer ? [{ do: 'pay', offer, label: `Choose ${CLAUDE_PAY_CHOICES.find(([value]) => value === offer)[1]}` }] : [];
  if (view.ai && !ok) actions.push(signIn);
  if (view.ai && !view.signIn) actions.push(look);     // it could not be asked
  // Not signed in at all, as far as is known.
  if (!view.ai || ok || offer || view.signIn?.signedIn === true) return { ...bar, text, actions };
  const second = /"claude\b/.test(text) ? {} : { command, or: OR_TERMINAL };
  return { ...bar, ...second, text, hint: other.hint, actions: [...actions, ...other.actions] };
}

// Whether my prompts use my ChatGPT plan now: said beside the prompt box, as OpenAI asks.
export function planInUse(view) {
  return toolOf(view) === 'chatgpt' && chatgptLacks(view) === null;
}

// What the live region says about my AI's bar: { said, text }, with `said` what was said last and `text`
// what to put there now, or null for nothing new. An error's own bar is an alert: the same sentence in
// it is said already.
export function aiSaid(said, bar, err) {
  const now = bar?.text ?? '';
  return { said: now, text: now === said || (now && now === err) ? null : now };
}

// Whether a reply of mine ended at a limit of my ChatGPT plan, by codex.mjs's sentence for it: an
// entry carries no code. Then the way to the usage settings goes under it.
export function hitPlanLimit(item, view) {
  return item?.by === meOf(view) && item.tool === 'chatgpt' && asText(item.error).includes('the limit of your plan');
}

const CLAUDE_MODELS = [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['fable', 'Fable (may use usage credits)']];

// The model list of my AI, as [value, label]; '' is its default. A choice that is not listed (any
// more, or yet) stays in sight. An engine that lists none for Claude takes the four above.
export function modelOptions(view) {
  const chatgpt = toolOf(view) === 'chatgpt';
  const listed = (Array.isArray(view?.models) ? view.models : []).filter((m) => asText(m?.id)).map((m) => [m.id, asText(m.name) || m.id]);
  const options = [['', chatgpt ? 'Default' : 'Default (your Claude Code setting)'], ...(listed.length || chatgpt ? listed : CLAUDE_MODELS)];
  const chosen = view?.model;
  if (chosen && !options.some(([id]) => id === chosen)) options.push([chosen, chosen]);
  return options;
}

// Why how Claude is paid for cannot be changed now (in the words of the engine's refusal), or null.
export function payHeld(view) {
  return view?.session?.running || view?.session?.sending ? 'Claude is still working on the last prompt.' : null;
}

// Whether `shown`, the error a refused action left on the page, told a problem with my AI or its
// sign-in that the view before had and the next one has no more: the bar goes with it.
export function problemOver(shown, before, next) {
  const has = (view) => view?.claudeProblem === shown || view?.ai?.problem === shown;
  return typeof shown === 'string' && has(before) && !has(next);
}

// The error to show: of my last action (local), or of the view, unless that is the one I put away.
export const errorShown = (local, inView, dismissed) => local || (inView && inView !== dismissed ? inView : null);
// Whether the view no longer says the error I put away: if it fails so again, that is new.
export const dismissalOver = (dismissed, before, next) => dismissed !== null && before?.error === dismissed && next?.error !== dismissed;

// What the bars say, each sentence once: `err` (the last error) keeps its bar, which can be put away,
// and takes the sign-in's button with it. signIn: claudeSignIn's answer; the others are text or null.
export function barsOnce(err, signIn, elsewhere, notice) {
  const same = err !== null && err === signIn.problem;
  const other = (text) => (text && text !== err ? text : null);
  return { offer: same ? signIn.offer : null, signIn: other(signIn.problem), elsewhere: other(elsewhere), notice: other(notice) };
}

// The question about new .git folders after Conflab was closed in the middle of ChatGPT's work, or null.
// said: err (the error bar's) is the same sentence. name: only where there is more than one to choose about.
// keep: whether it can be kept; one that can start programs can only be moved.
export function leftoverBar(view, err) {
  const { text, ask } = view?.leftover ?? {};
  if (!ask?.length) return null;
  return { text, said: err === text, rows: ask.map(({ id, name, keep }) => ({ id, name: ask.length > 1 ? name : null, of: name, keep })) };
}

// What one of my own replies cost, in words; null when that is not known.
export function costText(usd) {
  if (!Number.isFinite(usd) || usd < 0) return null;
  return usd < 0.01 ? 'less than $0.01' : `about $${usd.toFixed(2)}`;
}

// From the view: isPublic (the mark by the project's name), ask (Start and Join wait for the tick),
// unknown (the line to show when it could not be checked, or null), turned (say NOW_PUBLIC).
export function publicState(view) {
  const { state, accepted, turnedPublic } = view?.project?.visibility ?? {};
  const isPublic = state === 'public';
  return {
    isPublic,
    ask: isPublic && !accepted,
    unknown: state === 'unknown' ? 'Conflab could not check whether this project is public.' : null,
    turned: isPublic && turnedPublic === true,
  };
}

// The start box's words: the button, and the line under the box while a session is being set up.
// waits: it waits for the sign-in check of `ai` first, and can still be stopped.
// more: work that was only on this computer goes with it (unsharedWords).
export function startFormWords(starting, waits = false, ai = 'Claude', more = false) {
  if (starting && waits) return { button: 'Starting…', note: phaseText('sign-in', ai) };
  return starting ? { button: 'Starting…', note: 'Setting up the session…' } : { button: more ? 'Start and share all of it' : 'Start', note: '' };
}

// What a start would share that only this computer has (codesync.unshared): lines { text } and lists { items }.
export function unsharedWords({ commits = [], count = 0, more = false, gone = [], goneCount = 0 } = {}) {
  const rest = (n) => (n > 0 ? [`and ${n} more`] : []);
  const out = [{ text: `Starting also shares ${more ? `more than ${count}` : count} earlier ${count === 1 ? 'save (commit) that is' : 'saves (commits) that are'} only on this computer so far:` },
    { items: [...commits, ...(more ? ['and older ones'] : rest(count - commits.length))] }];
  out.push({ text: 'Others can read everything in them, also what was taken out again since.' });
  if (goneCount > 0) {
    out.push({ text: `${goneCount === 1 ? 'This file was' : 'These files were'} deleted, but can still be read there:` },
      { items: [...gone, ...rest(goneCount - gone.length)] });
  }
  if (more) out.push({ text: 'There may be more deleted files in the older ones.' });
  return out;
}

// The person's own files in the folder (codesync.ownFiles) before a session is started, or joined (`joining`): what they
// are and what happens to them. -> { lines: as unsharedWords gives them, button }
export function ownFilesWords({ fresh = 0, changed = 0, rows = [], more = 0, whole = false } = {}, joining = false) {
  const n = (count, what) => `${count} ${what} file${count === 1 ? '' : 's'}`;
  const it = (count) => (count === 1 ? 'it' : 'them');
  const both = [fresh ? n(fresh, 'new') : '', changed ? n(changed, 'changed') : ''].filter(Boolean).join(' and ');
  const lines = [{ text: `This folder has ${both} that ${fresh + changed === 1 ? 'is' : 'are'} not saved in Git yet:` },
    { items: [...rows.map(({ name, files }) => (files > 1 ? `${name} (${files} files)` : name)), ...(more > 0 ? [`and ${more} more`] : [])] }];
  if (fresh) lines.push({ text: `The new ${fresh === 1 ? 'file stays' : 'files stay'} in this folder, on this computer only. The others do not get ${it(fresh)}.`
    + `${whole ? ' There are too many to name, so whole new folders are left out, with all that comes into them later.' : ''}`
    + ` Git no longer looks after ${it(fresh)}: if the project gets a file of the same name later, "git pull" can write over yours.` });
  if (changed) {
    lines.push({ text: `Your changes to files the project already has are put away safely on this computer, and ${joining ? 'this folder switches to the session\'s code' : 'the session starts from the last saved version'}. `
      + '“Bring my changes back” in the session gets them back at any time.' });
  }
  lines.push({ text: `Do you want to share ${it(fresh + changed)} instead? Save ${it(fresh + changed)} in Git first (commit), then ${joining ? 'join' : 'start'}.` });
  return { lines, button: `Keep ${it(fresh + changed)} on this computer and ${joining ? 'join' : 'start'}` };
}

// A message with its web addresses apart, for the page to make links of: [{ text }, { url }]. Only pages of GitHub's:
// part of a message can be what another program said.
export function withLinks(text) {
  return String(text ?? '').split(/(https:\/\/(?:github\.com|www\.githubstatus\.com)(?:\/[\w./-]*\w)?)/)
    .map((part, i) => (i % 2 ? { url: part } : { text: part })).filter((p) => p.url || p.text);
}

// After a start, from its answer: null when the first prompt went to Claude (or none was sent);
// when it could not (the answer's `firstPrompt`: say, a sign-in problem), { error, box }: the
// error to show as a failed send shows it, and the text for the prompt box, or null to leave the
// box as it is (`boxText`): never over a prompt already being written there.
export function firstPromptBack(answer, text, boxText) {
  const first = answer?.firstPrompt;
  if (!first || first.ok !== false) return null;
  const error = typeof first.message === 'string' && first.message ? first.message : 'Something unexpected went wrong in Conflab. Try again. If it stays, close Conflab and open it again.';
  return { error, box: String(boxText ?? '').trim() ? null : text };
}

// What the working box says: { text, since }. In order: the phase of my send; "Starting Claude…"
// until Claude's first line; Claude Code's own status (busy, trying again); the command Claude is
// running, with since (ms) the time it started, shown as "since HH:MM" (no count: nothing ticks);
// else that Claude is working.
export function workingWords({ phase = null, starting = false, status = null, trail = [], mine = true, name = '', since = null, ai = 'Claude' } = {}) {
  if (phase != null) return { text: phaseText(phase, ai), since: '' };
  if (starting === true) return { text: phaseText('starting', ai), since: '' };
  if (typeof status === 'string' && status) return { text: status, since: '' };
  const step = currentStep(trail);
  if (step) {
    const at = clockTime(since);
    return { text: `Running: ${step.command}`, since: at ? `since ${at}` : '' };
  }
  return { text: mine ? `${ai} is working…` : `${asText(name)}'s ${ai} is working…`, since: '' };
}

// The engine's problem line when it is about a turn ended from another Conflab under my name
// (problemFrom 'elsewhere'), else null: sign-in problems have their own place.
export function problemNotice(view) {
  return view?.problemFrom === 'elsewhere' && typeof view.claudeProblem === 'string' && view.claudeProblem
    ? view.claudeProblem : null;
}

export function passTargets(view) {
  const s = view?.session;
  const me = meOf(view);
  if (!s || s.holder !== me) return [];
  const others = peopleOf(view).filter((p) => p.id !== me)
    .map((p) => ({ id: p.id, name: p.name || p.id, colour: p.colour, asked: !!p.requesting }));
  return [...others.filter((p) => p.asked), ...others.filter((p) => !p.asked)];
}

export function flipDeltas(before, after) {
  const was = new Map(before.map((r) => [r.key, r]));
  const out = [];
  for (const a of after) {
    const b = was.get(a.key);
    if (!b) continue;
    if (!(a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0)) continue;
    if (b.left === a.left && b.top === a.top && b.width === a.width && b.height === a.height) continue;
    out.push({ key: a.key, dx: b.left - a.left, dy: b.top - a.top, sx: b.width / a.width, sy: b.height / a.height });
  }
  return out;
}

export function motionMs(reducedMotion) {
  return reducedMotion ? 0 : 320;
}

export function replyHeader(item, view) {
  if (item?.by === meOf(view)) return `via your ${aiOf(item)}`;
  return `via ${nameOf(item?.by, view)}'s ${aiOf(item)}`;
}

// "Why this changed" (GET /api/why), in words. name: the person's; 'You' for me. here: the session the page shows.
// from: the session's name, where it is another one. open: the message to open in the chat, or null.
export function whyWords(why, { name = '', here = null, from = '' } = {}) {
  if (!why?.linked) {
    return { linked: false, text: why?.outside ? 'No linked conversation. Conflab has no message on record for this change.' : 'No linked conversation. Conflab cannot tell which message this change came from.' };
  }
  const ai = aiOf(why);
  const mine = why.session === here;
  return {
    linked: true,
    meta: `${name} · ${ai}`,
    asked: `${name} asked ${ai}`,
    prompt: why.prompt ? asText(why.prompt.text) : 'The message is not on this computer.',
    noPrompt: !why.prompt,
    replied: asText(why.reply?.text) ? `${ai} replied: ${why.reply.text}` : '',
    from: mine ? '' : `In the session “${from}”.`,
    open: mine ? why.prompt?.seq ?? why.reply?.seq ?? null : null,
  };
}

export function activitySummary(actions) {
  const list = Array.isArray(actions) ? actions : [];
  if (!list.length) return '';
  return list.length === 1 ? asText(list[0]) : `${asText(list[0])} +${list.length - 1} more`;
}

// "2 notes, 36 steps" for the folded "How Claude got here" line (or ChatGPT).
export function trailSummary(trail) {
  const list = Array.isArray(trail) ? trail : [];
  const count = (k) => list.filter((i) => i?.k === k).length;
  const part = (n, word) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');
  return [part(count('note'), 'note'), part(count('step'), 'step')].filter(Boolean).join(', ');
}

// The line for a gap in the trail. A gap can open it (the oldest were left out) or end it (a
// very long turn stopped recording), so the words do not say which.
export function trailGapLine(n) {
  const count = Number.isInteger(n) && n > 0 ? n : 0;
  return count === 1 ? '1 note or step was left out here.' : `${count} notes and steps were left out here.`;
}

// What the AI wanted to do, as a step or a refusal names it: one that was not allowed never ran.
const wanted = (label) => asText(label).replace(/^Ran /, '');
export const stepLabel = (item) => (item?.denied === true ? wanted(item.label) : asText(item?.label));

// Where the README says how to change what Claude may do.
export const ALLOW_URL = 'https://github.com/conflab-app/conflab/blob/HEAD/docs/manual.md#changing-your-own-list';
// The line under an answer about what its AI was not allowed to do: { text, list, help }, or null. help: how to
// allow it, for the person whose Claude it is (ChatGPT has no such list).
export function notAllowed(item, view) {
  const labels = (Array.isArray(item?.denials) ? item.denials : []).filter((l) => typeof l === 'string' && l);
  if (!labels.length) return null;
  const what = labels.every((l) => l.startsWith('Ran ')) ? 'command' : 'step';
  return {
    text: labels.length === 1 ? `1 ${what} was not allowed` : `${labels.length} ${what}s were not allowed`,
    list: labels.map(wanted),
    help: item.by === meOf(view) && item.tool !== 'chatgpt' ? ALLOW_URL : null,
  };
}

// What happened to a step, in words, in a fixed order. A note can only be shortened.
export function stepMarks(item) {
  const out = [];
  if (item?.denied === true) out.push('not allowed');
  if (item?.failed === true) out.push('failed');
  if (item?.cut === true) out.push('shortened');
  return out;
}

// For each line of a new trail (`wanted`, what each line shows), the index of a line already
// shown (`shown`) that shows the same thing and can stay, or -1 for a new line. A trail only
// loses lines at the start (the oldest left out) and changes or gains them at the end, so the
// lines that stay have all moved by the same number of places: the move most lines agree on
// (the smallest, when two are as good). So when the oldest are left out and the rest move up,
// they stay as they are, an output the reader opened included, even where two lines are alike.
export function reuseLines(shown, wanted) {
  const at = new Map();   // what a line shows -> where it is in `shown`
  shown.forEach((sig, i) => {
    if (!at.has(sig)) at.set(sig, []);
    at.get(sig).push(i);
  });
  const votes = new Map();   // a move -> how many lines it keeps
  wanted.forEach((sig, i) => {
    for (const j of at.get(sig) ?? []) votes.set(i - j, (votes.get(i - j) ?? 0) + 1);
  });
  let move = 0;
  let most = 0;
  for (const [m, n] of votes) {
    if (n > most || (n === most && Math.abs(m) < Math.abs(move))) [move, most] = [m, n];
  }
  return wanted.map((sig, i) => (i - move >= 0 && shown[i - move] === sig ? i - move : -1));
}

// Another computer's snapshot of a running turn older than this may mean its Conflab is closed,
// or that either computer is offline: it is only a preview, and nothing removes it until that
// person comes back.
export const WATCH_STALE_MS = 60000;

const span = (ms) => {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? '1 hour' : `${hours} hours`;
};

// How long ago this computer last heard from the one running a turn: from `at`, when it read
// the latest snapshot (the view's watch.seen, this computer's own clock), in steps of 5 seconds,
// then, from WATCH_STALE_MS on, plainly that the person's Conflab may be closed, or either
// computer offline (the age counts from this side). A name of only spaces is "Their". A time
// ahead of the page's clock is "just now". '' when `at` cannot be read.
export function watchAge(at, nowMs, name) {
  const t = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return '';
  const ago = Math.max(0, nowMs - t);
  if (ago >= WATCH_STALE_MS) {
    const shown = asText(name).trim();
    const whose = shown ? `${shown}'s` : 'Their';
    return `No update for ${span(ago)}. ${whose} Conflab may be closed, or one of you may be offline.`;
  }
  const seconds = Math.floor(ago / 5000) * 5;
  return seconds === 0 ? 'Updated just now' : `Updated ${seconds} seconds ago`;
}

// Only separate a single, complete text patch. Hunk contents can themselves
// begin with --- or +++, so count within hunks, not from the Git header.
export function filePatch(text) {
  if (text.endsWith('… the rest is too long to show.') || !text.startsWith('diff --git ') || text.includes('\ndiff --git ')) return null;
  const at = text.search(/^@@ /m);
  if (at < 0) return null;
  const metadata = text.slice(0, at);
  const body = text.slice(at);
  const parts = [];
  if (/^new file mode /m.test(metadata)) parts.push('New file');
  if (/^deleted file mode /m.test(metadata)) parts.push('Deleted file');
  for (const [regex, action] of [[/^\+/gm, 'added'], [/^-/gm, 'removed']]) {
    const count = body.match(regex)?.length;
    if (count) parts.push(`${count} line${count === 1 ? '' : 's'} ${action}`);
  }
  return parts.length ? { metadata, body, summary: parts.join(' · ') } : null;
}

// A patch as lines with a kind each, for colouring.
export function diffLines(text) {
  if (typeof text !== 'string' || text === '') return [];
  return text.replace(/\n$/, '').split('\n').map((line) => {
    let kind = 'ctx';
    if (/^(diff --git |index |--- |\+\+\+ |new file mode |deleted file mode |similarity index |rename (from|to) |Binary files |\\ )/.test(line)) kind = 'meta';
    else if (line.startsWith('@@')) kind = 'hunk';
    else if (line.startsWith('+')) kind = 'add';
    else if (line.startsWith('-')) kind = 'del';
    return { kind, text: line };
  });
}

export function startsRun(items, index) {
  const it = items[index];
  if (it?.kind !== 'prompt') return false;
  const prev = items[index - 1];
  return !prev || isShared(prev) || prev.by !== it.by;
}

// The mirror of startsRun: true when items[index] is a prompt and the next item is missing, is a
// pass or takeover, is not a prompt, or is by someone else. The last bubble of a run gets the tail,
// the avatar and the time.
export function endsRun(items, index) {
  const it = items[index];
  if (it?.kind !== 'prompt') return false;
  const next = items[index + 1];
  return !next || isShared(next) || next.kind !== 'prompt' || next.by !== it.by;
}

// 'solo' | 'first' | 'mid' | 'last' for a prompt, from startsRun and endsRun; null for other kinds.
export function runPosition(items, index) {
  if (items[index]?.kind !== 'prompt') return null;
  const s = startsRun(items, index);
  const e = endsRun(items, index);
  return s ? (e ? 'solo' : 'first') : (e ? 'last' : 'mid');
}

// A person's name as the subject of a line ('You') or elsewhere in it ('you').
const who = (id, view, start) => (id === meOf(view) ? (start ? 'You' : 'you') : nameOf(id, view));

// Changes pushed straight to the session's code from outside Conflab, now part of the session:
// who made them and their first lines, never what they changed.
// Their names and first lines are written by anyone who can change the code on GitHub, and read
// here as rules.outsideEntry writes them (ids.cleanText): no bidirectional or control characters,
// one line, at most 120 characters, at most 5 changes.
const OUTSIDE_BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const outsideText = (v) => Array.from(asText(v).replace(OUTSIDE_BIDI, '')
  .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 120).join('');
function outsideLine(item, view) {
  const commits = (Array.isArray(item.commits) ? item.commits : []).filter((c) => c && typeof c === 'object').slice(0, 5);
  const listed = commits.map((c) => `“${outsideText(c.subject)}” by ${outsideText(c.name) || 'someone'}`).join(', ');
  const count = Number.isInteger(item.count) ? item.count : commits.length;
  const more = count > commits.length ? ` and ${count - commits.length} more` : '';
  // Changes made by hand and shared here (rules.shareByHand): each entry is a file.
  if (item.hand === true) {
    return { icon: 'commit', text: `${who(item.by, view, true)} shared changes made by hand: ${commits.map((c) => outsideText(c.subject)).join(', ')}${more}`, note: '' };
  }
  return { icon: 'commit', text: `Changes came in from outside Conflab${listed ? `: ${listed}` : ''}${more}`, note: '' };
}

export function systemLine(item, view) {
  switch (item?.kind) {
    case 'pass':
      return { icon: 'pass', text: `${who(item.from, view, true)} passed control to ${who(item.to, view, false)}`, note: asText(item.note) };
    case 'takeover':
      return { icon: 'takeover', text: `${who(item.by, view, true)} took control from ${who(item.from, view, false)}`, note: '' };
    case 'stopped':
      return { icon: 'stopped', text: `${who(item.by, view, true)} stopped ${aiOf(item)}`, note: '' };
    case 'outside': return outsideLine(item, view);
    default:
      return null;
  }
}

export function newDividerSeq(view) {
  const s = view?.session;
  if (!s || !s.catchUp) return null;
  const seen = s.lastSeenSeq ?? 0;
  if (s.hasOlder && s.items[0]?.seq > seen + 1) return null;
  let best = null;
  for (const it of s.items ?? []) if (it.seq > seen && (best === null || it.seq < best)) best = it.seq;
  return best;
}

// Whether the "While you were away" card is up. The engine tells what is unread; the page knows whether I was there.
// on: it was up. before: this session as the page had it, null when it had not. watching: the chat was in view.
// marked: up to where this page has said that I have seen it.
export function cardShows({ on, before, next, watching, atBottom, marked }) {
  const c = next?.catchUp;
  if (!c) return false;
  if (on || !before) return true;
  if (c.upTo <= marked) return false;
  return !watching || (next.iAmHolder === true && before.iAmHolder !== true && !atBottom);
}

export function shouldMarkSeen({ visible, atBottom, filtered, cardShowing }) {
  return visible === true && atBottom === true && filtered === false && cardShowing === false;
}

export function pendingLines(view) {
  const s = view?.session;
  if (!s) return [];
  const me = meOf(view);
  return peopleOf(view).filter((p) => p.requesting).map((p) => ({
    person: p.id,
    name: p.name || p.id,
    colour: p.colour,
    kind: p.id === me ? 'i-asked' : s.holder === me ? 'asks-me' : 'asks-other',
  }));
}

// The local calendar day of an ISO time, or null when it cannot be read.
export function dayKey(at) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// 'Today', 'Yesterday', or the long date, in the browser's own locale.
export function dayLabel(at, nowMs) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return '';
  const key = dayKey(at);
  const now = new Date(nowMs);
  if (key === dayKey(now.toISOString())) return 'Today';
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
  if (key === dayKey(y.toISOString())) return 'Yesterday';
  return new Date(t).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

// Names of files for a message, as codesync.nameList gives them: each in quotes, the first ten,
// then how many more.
const NAMES_SHOWN = 10;
const nameList = (files) => {
  const shown = files.slice(0, NAMES_SHOWN).map((f) => `"${f}"`).join(', ');
  return files.length > NAMES_SHOWN ? `${shown} and ${files.length - NAMES_SHOWN} more` : shown;
};

// How to put the session's shared code and the changes in this folder together by hand, for
// session `id` (as codesync.combineSteps says it): each command in full, and what it does, after
// moving out the person's files in its way (`way`, the view's step.way: { files, ignored }).
const combineSteps = (id, way) => `${way?.files?.length
  ? `first move these files of yours out of this folder: ${nameList(way.files)}. They are not part of the session's code here, `
    + 'but the session\'s shared code now has files with the same names, and '
    + (way.ignored ? 'the next command will write over yours. ' : 'the next command stops while they are there. ')
    + 'Keep them outside this folder or under other names: put back, a file shows as a change to the session\'s copy, and Review would share it with everyone. Then '
  : ''}run "git pull --no-rebase --no-edit origin conflab/${id}" in this folder: `
  + 'it brings in the session\'s shared code and combines it with these changes. '
  + 'If Git answers "Automatic merge failed", open the files it names after "CONFLICT", fix the places marked with <<<<<<< and >>>>>>>, '
  + 'then run "git commit -a --no-edit": it saves the combined files.';

// The banner's words, or null when there is none: { text, setAside }, and `aside`, what Set aside does,
// when the banner says more about that than the page's usual line. calm: only changes of my own.
// keepBoth: the button is "Keep both versions" (/api/bring-back).
export function bannerFor(view) {
  const s = view?.session;
  if (!s || s.moving) return null;   // the notice says what is being done with the files
  const holderName = nameOf(s.holder, view);
  const mine = s.holder != null && s.holder === meOf(view);
  const took = `${holderName} took control while you were away. Work that had not reached GitHub is still on this computer.`;
  // Still in control myself: with controlTaken, a turn of mine was ended before its work was
  // shared; without, the changes were saved some other way (by hand, a turn whose changes could
  // not be put on top of changes made outside Conflab, or before my first turn).
  const ended = 'That turn was ended before its work was shared. Its file changes are still on this computer only.';
  const saved = 'This folder has saved changes that are not in the session\'s shared code, and the session has changes this folder does not have. '
      + 'They are on this computer only; Conflab will not overwrite them. '
      // While Git is in the middle of combining them (or of anything else): how to finish or cancel. Or why they
      // cannot be combined.
      + (s.step?.busyText || `To share them, ${combineSteps(s.id, s.step?.way)} Then choose Review changes.`);
  const aside = `Set aside keeps these changes on this computer under the name conflab-aside/${s.id}-<date and time>, does not share them, `
    + 'and brings this folder back in step with the session.';
  // Two names of the session's code are one file here: nothing in this folder may be touched.
  if (s.step?.reason === 'names') return { text: s.step.names, setAside: false };
  if (s.controlTaken) return { text: mine ? ended : took, setAside: true };
  if (s.step?.inStep) return null;
  const files = (s.step?.files ?? []).join(', ');
  if (onlyMine(s)) {
    return {
      calm: true, setAside: true,
      text: `${s.step.reason === 'local-changes' ? `Only you have them so far: ${files}.` : 'They are saved in this folder, on this computer only.'} ${mine
        ? 'Choose Review changes to share them.' : `To share them, ask for control first (Request control is below). Then choose ${s.step.reason === 'local-changes' ? 'Share' : 'Review changes, and there Share changes'}.`}`,
      aside: s.step.ahead ? aside.replace(/, and brings.*/, '.') : 'Or put them away safely on this computer (nothing is deleted).',
    };
  }
  switch (s.step?.reason) {
    case 'local-changes': {
      // A "git stash pop" or a merge that Git stopped half way.
      if (s.step.half?.length) {
        return s.step.busyText ? { text: `Conflab leaves this folder as it is for now. ${s.step.busyText}`, setAside: false }
          : { text: `Git stopped half way while it put your changes and the session's together: ${nameList(s.step.half)}. `
            + 'Keep both versions, and this is over: the session\'s stays in its place, and yours is put beside it under your name.', setAside: false, keepBoth: true };
      }
      return { text: `The session has gone on, and this folder could not follow: you have changes of your own here (${files}), and Conflab will not overwrite them.`, setAside: true };
    }
    case 'local-commits': return mine ? { text: saved, setAside: true, aside } : { text: took, setAside: true };
    case 'behind': return { text: s.step.names || 'Waiting for this folder to catch up with the session.', setAside: false };
    case 'wrong-branch': return { text: 'This folder has switched away from the session\'s code. Join the session again from the list.', setAside: false };
    default: return null;
  }
}

// The changed files the person is asked about (engine ownView), or null when there are none: the files a turn's AI
// did not say it made, and the person's own. { text, wait, rows: [{ key, label, files (for the server), share,
// keep }], more, share and keep (a button for all of them), aside (one of them cannot be kept: Set aside is
// offered), and look: its changes can be shown }. Share and look need control, Keep a file Git does not have yet.
export function ownFiles(view) {
  const s = view?.session;
  const own = s?.step?.own;
  if (!own?.files || s.moving) return null;
  const share = s.canReview === true;
  if (!share && !own.keep) return null;   // nothing to choose but Set aside: the banner has that
  const ai = aiOf({ tool: own.ai });
  const what = !own.held ? 'You have changes that are not shared yet.'
    : own.held === own.files ? `${ai} did not say it made ${own.files === 1 ? 'this file' : 'these files'}.`
      : `${ai} did not say it made these files, or you changed them after its turn.`;
  return {
    text: own.held ? `${what} ${own.files === 1 ? 'It is' : 'They are'} not shared.` : what,
    wait: share ? 'Your next prompt and passing control wait until you choose.'
      : 'This folder does not take in newer code until you choose. To share them, ask for control first (Request control is below). Then choose Share.',
    rows: own.rows.map((r) => ({
      key: r.name, files: r.was ? [r.was, r.name] : [r.name], share, keep: r.keep,
      look: share && !r.name.endsWith('/'),
      label: r.was ? `${r.was}, now ${r.name}` : r.files > 1 ? `${r.name}: ${r.files.toLocaleString('en-US')} files` : r.name,
    })),
    more: own.more ? `and ${own.more.toLocaleString('en-US')} more` : '',
    share: share && own.rows.length > 1,
    keep: own.keepAll,
    aside: own.stuck || !share,   // taking control goes only without changes of one's own
  };
}

// What an answer's AI wrote that I keep on this computer: { text, stop: [the kept files and folders] }, or null.
const WROTE_SHOWN = 3;
export function wroteKept(item, view) {
  const list = view?.session?.wroteKept?.[item?.seq];
  if (item?.kind !== 'reply' || !list?.length) return null;
  const names = list.slice(0, WROTE_SHOWN).map((x) => x.file);
  const more = list.length - names.length;
  const said = more ? `${names.join(', ')} and ${more} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return {
    text: `${aiOf(item)} also wrote ${said}, which you keep on this computer, so ${list.length > 1 ? 'they were' : 'it was'} not shared.`,
    stop: [...new Set(list.map((x) => x.by))].slice(0, WROTE_SHOWN),
  };
}

export const keptNote = (files) => (files.length === 1
  ? `${files[0]} stays on this computer only${files[0].endsWith('/') ? ', with all that comes into it' : ''}. To undo that, delete its line in .git/info/exclude.`
  : `${files.length} files stay on this computer only. To undo that, delete their lines in .git/info/exclude.`);

// Views carry a rising `rev` from the engine. A POST answer can arrive after a newer
// server-sent event; then it is older than what is shown and is dropped.
export function isNewerView(current, next) {
  if (!Number.isFinite(current?.rev) || !Number.isFinite(next?.rev)) return true;
  return next.rev >= current.rev;
}

const keptText = (folder) => `What you had begun to put together by hand is in the folder "${folder}", in the project's Git folder.`;

// While changes of mine are put away here (the view's session.aside): the line with "Bring my changes back", or null.
// Not while the folder is half done: that comes first.
export function asideWaiting(view) {
  const s = view?.session;
  const at = Date.parse(s?.aside?.at);
  if (!Number.isFinite(at) || s.moving || s.step?.half?.length) return null;
  return `Your changes from ${shortDate(at)}, ${clockTime(at)} are put away on this computer.`;
}

// What "Bring my changes back" and "Keep both versions" did, from the engine's { back, copies, stays, kept }.
export function broughtText(r) {
  if (!r || typeof r !== 'object') return null;
  const { back = [], copies = [], stays = [] } = r;
  const one = (list) => list.length === 1;
  const of = [...new Set(copies.map((c) => c.of))];
  const kept = copies.filter((c) => c.kept).map((c) => c.name);
  const shown = copies.filter((c) => c.shown).map((c) => c.name);
  return [
    back.length ? `Your changes are back in this folder: ${nameList(back)}.` : '',
    copies.length ? `${nameList(of)} ${one(of) ? 'was changed here meanwhile and stays as it is' : 'were changed here meanwhile and stay as they are'}. `
      + `${one(copies) ? 'Your version is' : 'Your versions are'} beside ${one(of) ? 'it' : 'them'}: ${nameList(copies.map((c) => c.name))}.` : '',
    stays.length ? `You had deleted ${nameList(stays)}, but ${one(stays) ? 'it was changed meanwhile, so it stays' : 'they were changed meanwhile, so they stay'}.` : '',
    kept.length ? `${nameList(kept)} ${one(kept) ? 'stays' : 'stay'} on this computer only, as your own ${one(kept) ? 'file was' : 'files were'} before.` : '',
    shown.length ? `Git was told to leave your file alone, but cannot be told so for the copy: it would share ${nameList(shown)}.` : '',
    r.out?.length ? `${one(r.out) ? 'This new file still stays' : 'These new files still stay'} on this computer only: ${nameList(r.out)}. If the others need ${one(r.out) ? 'it' : 'them'}, delete ${one(r.out) ? 'its line' : 'their lines'} in .git/info/exclude first.` : '',
    r.kept ? keptText(r.kept) : '',
  ].filter(Boolean).join(' ') || 'The session has all of these changes already.';
}

// Where "Set my changes aside" put the work, from the engine's { stashed, branch, branches }:
// parts to insert in order, `code` ones in monospace. null when nothing was set aside.
export function asideNotice(aside) {
  if (!aside || typeof aside !== 'object') return null;
  const branches = (Array.isArray(aside.branches) && aside.branches.length ? aside.branches : [aside.branch])
    .filter((b) => typeof b === 'string' && b);
  const stashed = aside.stashed === true;
  if (!branches.length && !stashed) return null;
  const parts = [];
  const names = (list, last = ' and ') => list.forEach((b, i) => {
    if (i > 0) parts.push({ type: 'text', text: i === list.length - 1 ? last : ', ' });
    parts.push({ type: 'code', text: b });
  });
  if (branches.length) {
    parts.push({ type: 'text', text: branches.length === 1 ? 'Your saved changes are kept on this computer under the name ' : 'Your saved changes are kept on this computer under the names ' });
    names(branches);
    parts.push({ type: 'text', text: stashed ? '. Your other changes are put away on this computer.' : '.' });
  } else parts.push({ type: 'text', text: 'Your changes are put away on this computer.' });
  if (aside.kept) parts.push({ type: 'text', text: ` ${keptText(aside.kept)}` });
  // Text next to text is one part.
  return parts.reduce((out, p) => {
    const last = out[out.length - 1];
    if (p.type === 'text' && last?.type === 'text') last.text += p.text;
    else out.push({ ...p });
    return out;
  }, []);
}

const ANNOUNCE_MAX = 160;
const clip = (text, max = ANNOUNCE_MAX) => {
  const one = asText(text).replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};
const firstLine = (text) => asText(text).split('\n').map((l) => l.trim()).find(Boolean) ?? '';

// One line for screen readers when an item arrives, or null.
export function announcement(item, view) {
  switch (item?.kind) {
    case 'prompt': return clip(`${who(item.by, view, true)}: ${asText(item.text)}`);
    case 'reply': {
      const head = `Reply ${replyHeader(item, view)}`;
      if (item.error) return clip(`${head}: it failed.`);
      const gist = plainLine(item.summary) || firstLine(plainText(item.text));
      return clip(gist ? `${head}: ${gist}` : head);
    }
    default: {
      const line = systemLine(item, view);
      return line ? clip(line.text) : null;
    }
  }
}

const TITLE_MAX = 60;

// A session name from the start box, where the text is also the first message to Claude:
// its first line with words in it, cut at a word boundary to at most 60 characters.
export function sessionTitle(text) {
  const line = firstLine(text);
  if (line.length <= TITLE_MAX) return line;
  // A space just after the limit still means the limit falls between words.
  const space = line.slice(0, TITLE_MAX + 1).lastIndexOf(' ');
  const cut = space > 0 ? line.slice(0, space).trimEnd() : line.slice(0, TITLE_MAX);
  return `${cut}…`;
}

// ---- decisions ------------------------------------------------------------------------------
// The list a session has: view.session.decisions, { inForce, replaced, removed, waiting, max,
// nearlyFull, full, closed }. An older engine sends none, and the page draws nothing of it.

export const DECISION_MAX = 200;       // characters of an entry, and of its reason
export const OUTSIDE_MAX = 100000;     // of a pasted chat

const entriesOf = (v) => (Array.isArray(v) ? v : []).filter((e) => Number.isInteger(e?.id) && typeof e.text === 'string');
export function decisionsOf(view) {
  const d = view?.session?.decisions;
  if (!d || typeof d !== 'object') return null;
  const inForce = entriesOf(d.inForce);
  const max = Number.isInteger(d.max) ? d.max : 40;
  return {
    inForce, replaced: entriesOf(d.replaced), removed: entriesOf(d.removed), waiting: entriesOf(d.waiting), max,
    nearlyFull: d.nearlyFull === true, full: d.full === true || inForce.length >= max, closed: d.closed === true,
  };
}

export const decisionsCount = (d) => `Decisions ${d.inForce.length}`;

const CLOSED = 'This list can no longer be changed in this session.';
export function listNote(d) {
  if (d.closed) return CLOSED;
  if (d.full) return `The list is full: ${d.inForce.length} of ${d.max}. Remove one to add another.`;
  return d.nearlyFull ? `The list is nearly full: ${d.inForce.length} of ${d.max}.` : null;
}

// Who an entry is from: a person, or the AI whose answer it came with.
export function decisionBy(entry, view, start = true) {
  if (entry.tool == null) return who(entry.by, view, start);
  return entry.by === meOf(view) ? `${start ? 'Your' : 'your'} ${aiOf(entry)}` : `${nameOf(entry.by, view)}'s ${aiOf(entry)}`;
}
export function changedBy(entry, view) {
  if (entry.editedBy == null || (entry.editedBy === entry.by && entry.tool == null)) return null;
  return `changed by ${who(entry.editedBy, view, false)}`;
}
// The entry directly before this one, as { by, kind, text }, or null when there was none or it is not known any more.
export function replacedLine(entry, view) {
  const old = entry.replaces == null ? null : decisionsOf(view)?.replaced.find((e) => e.id === entry.replaces);
  if (!old) return null;
  const by = [decisionBy(old, view, false), changedBy(old, view)].filter(Boolean).join(', ');
  return { by, kind: old.kind, text: old.text };
}

const shortDate = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
export function decisionWhen(at, nowMs) {
  const t = Date.parse(at);
  const day = dayLabel(at, nowMs);
  return !day ? '' : day === 'Today' ? clockTime(t) : day === 'Yesterday' ? 'yesterday' : shortDate(t);
}

// What stands in place of the list while nothing is on it.
export const emptyWords = (d) => (d.replaced.length || d.removed.length || d.waiting.length ? 'Nothing is on the list now.'
  : 'Nothing decided yet. What an AI decides or rules out in an answer is added here. You can add to it too.');

export const NO_WAY_BACK = 'The list is full, so it cannot be brought back now.';

// The entries of the answer `seq`, oldest first, each with what became of it and what can be done:
// { entry, state: 'added' | 'removed' | 'replaced' | 'waiting', edit, undo, back, admit, says }.
// Undo takes the entry out again; it is gone once someone else has changed the entry. The view does not
// say whether one that was taken out had been on the list or had only waited for room: neither does this.
export function underAnswer(seq, view) {
  const d = decisionsOf(view);
  if (!d || seq == null) return [];
  const may = !d.closed;
  const row = (state) => (entry) => {
    const older = state === 'removed' && entry.replaces != null ? d.inForce.find((e) => e.id === entry.replaces) : null;
    return {
      entry, state,
      replaces: state === 'added' || state === 'replaced' ? replacedLine(entry, view) : null,
      edit: may && state === 'added',
      undo: may && state === 'added' && (entry.editedBy == null || entry.editedBy === meOf(view)),
      back: may && state === 'removed' && !d.full,
      admit: may && state === 'waiting' && !d.full,
      says: state === 'removed'
        ? ['Removed. It is not on the list.', may && d.full ? NO_WAY_BACK : null, older ? `On the list now: ${plainLine(older.text)}` : null].filter(Boolean).join(' ')
        : state === 'replaced' ? 'Replaced by a later decision.' : null,
    };
  };
  return [...d.inForce.map(row('added')), ...d.removed.map(row('removed')), ...d.replaced.map(row('replaced')), ...d.waiting.map(row('waiting'))]
    .filter((r) => r.entry.reply === seq).sort((a, b) => a.entry.id - b.entry.id);
}

export const answerTitle = (rows) => (rows.some((r) => r.state === 'removed') ? 'Decisions from this answer' : 'Added to Decisions');

// Undo and Bring back stand in the same place: a second press on the spot, or on the same entry, does
// nothing while the first is being saved and for PRESS_PAUSE after its answer. Pressing on makes it wait longer.
// presses: [{ id, x, y, until }] of the changes made last, `until` moved by the page when the answer comes.
export const PRESS_PAUSE = 600;
export function pressedAgain(presses, { id, x, y }, now) {
  const p = presses.find((q) => now < q.until && ((id != null && q.id === id) || Math.hypot(q.x - x, q.y - y) <= 16));
  if (p) p.until = Math.max(p.until, now + PRESS_PAUSE);
  return p !== undefined;
}

// How long a typed entry or reason is, in characters as people count them: said from 160 on.
export function lengthNote(text) {
  const n = [...asText(text).trim()].length;
  const over = n > DECISION_MAX;
  return { over, text: over ? `${n} of ${DECISION_MAX}: too long by ${n - DECISION_MAX}` : n >= 160 ? `${n} of ${DECISION_MAX}` : '' };
}

// What happened to an entry since I began to change it (`was`), and so what Save will do, or Replace
// (replacing: the old one is to be kept), or null.
export function meanwhile(was, view, replacing = false) {
  const d = decisionsOf(view);
  if (!d) return null;
  const at = (list) => list.find((e) => e.id === was.id);
  if (at(d.removed)) {
    return `This was removed in the meantime. ${replacing ? 'Replace adds yours as a new decision; the old one stays removed.' : 'Saving changes its words; it stays removed.'}`;
  }
  if (at(d.replaced)) {
    return `This was replaced in the meantime. ${replacing ? 'Replace adds yours as a new decision, beside the one that replaced it.' : 'Saving changes its words; it stays replaced.'}`;
  }
  const now = at(d.inForce);
  if (!now || (now.text === was.text && (now.reason ?? '') === (was.reason ?? '') && now.kind === was.kind)) return null;
  return `${now.editedBy == null ? 'Someone' : who(now.editedBy, view, true)} changed this in the meantime: “${now.text}”. ${
    replacing ? 'Replace puts yours on the list and keeps that one below.' : 'Saving puts your words in its place.'}`;
}
// Why the form cannot be saved now, or null. was: the entry it changes, null for a new one.
export function formRoom(was, view, replacing) {
  const d = decisionsOf(view);
  const adds = !was || (replacing && !d?.inForce.some((e) => e.id === was.id));
  return !d || d.closed || adds ? roomNote(d, 1) : null;
}
// { kind, text, reason }: how the entry was worded before its last change, or null.
export function wordingBefore(was, view) {
  const d = decisionsOf(view);
  const b = d && [d.inForce, d.replaced, d.removed].flat().find((e) => e.id === was.id)?.before;
  return ['decided', 'ruled-out'].includes(b?.kind) && typeof b.text === 'string' ? { kind: b.kind, text: b.text, reason: b.reason ?? null } : null;
}

// One line for screen readers about entries that are not in `known` (a Set of ids), or null.
export function decisionsArrived(known, view) {
  const d = decisionsOf(view);
  if (!d) return null;
  const added = d.inForce.filter((e) => !known.has(e.id));
  const waits = d.waiting.filter((e) => !known.has(e.id));
  if (added.length) {
    const one = added.length === 1;
    const first = one ? `Added to Decisions${added[0].by === meOf(view) && added[0].tool == null ? '' : ` by ${decisionBy(added[0], view)}`}: ${plainLine(added[0].text)}` : `${added.length} added to Decisions`;
    const changes = added.map((e) => [e, replacedLine(e, view)]).filter(([, old]) => old);
    if (!changes.length) return clip(first);
    // Each part is shortened for itself, so that a long new text does not hide the old one.
    const part = (text) => clip(text, ANNOUNCE_MAX / 2);
    const ended = (text) => (/[.!?…]$/.test(text) ? text : `${text}.`);
    return [ended(one ? clip(first, 120) : first), ...changes.map(([e, old]) => `${one ? '' : `${ended(part(plainLine(e.text)))} `}Replaces ${old.by}: ${part(`${old.kind === 'ruled-out' ? 'Ruled out: ' : ''}${plainLine(old.text)}`)}`)].join(' ');
  }
  return waits.length ? clip(`Not added to Decisions, the list is full: ${waits.map((e) => plainLine(e.text)).join('; ')}`) : null;
}

// What the AI of `to` will be given when control passes: { title, facts: [{ text, more }] }, or null.
export function passFacts(view, to, nowMs = Date.now()) {
  const p = view?.session?.passing;
  if (!p || typeof p !== 'object') return null;
  const facts = [];
  if (p.decisions > 0) facts.push({ text: p.decisions === 1 ? 'The 1 decision, in full' : `All ${p.decisions} decisions, in full`, more: '' });
  if (p.how === true) {
    const items = Array.isArray(view.session.items) ? view.session.items : [];
    const last = items.findLast((it) => it?.kind === 'reply');
    const mine = !last || last.by === meOf(view);
    facts.push({
      text: mine ? `How your ${last ? aiOf(last) : myAi(view)} got here on this turn` : `How ${nameOf(last.by, view)}'s ${aiOf(last)} got here on its last turn`,
      more: 'Its notes and steps, not what every command printed',
    });
  }
  const t = Date.parse(p.shortBefore);
  const day = Number.isFinite(t) ? dayLabel(p.shortBefore, nowMs) : '';
  const when = !day ? '' : `${day === 'Today' ? '' : day === 'Yesterday' ? 'yesterday ' : `${shortDate(t)} `}${clockTime(t)}`;
  const gone = p.leftOut > 0 ? p.leftOut : 0;
  const short = when ? `Messages before ${when} are shortened` : '';
  facts.push({ text: gone ? 'The conversation, without its start' : 'The conversation', more: !gone ? short
    : `The oldest messages are left out (about ${gone}). ${short ? `${short}. ` : ''}Put what must not be lost in Decisions` });
  return { title: `What ${to.name}'s ${lastAi(to.id, view) ?? 'AI'} will know`, facts };
}

// Before a pasted chat is read: which AI reads it, who sees it, and whose plan pays.
// refused: why my AI cannot read one on this computer (ChatGPT on Windows, or in a terminal), or null.
export function outsideWords(view) {
  const ai = myAi(view);
  const c = view?.ai?.chatgpt;
  return {
    refused: ai === 'ChatGPT' && c?.offered === false ? `${asText(c.why)} To bring in a chat, choose Claude under Your AI first.`.trim() : null,
    reads: `Your ${ai} picks out what was decided.`,
    sees: `Only you and your ${ai} see this text. Conflab does not save or share it.`,
    pays: ai === 'ChatGPT' ? 'It uses one prompt on your ChatGPT plan.'
      : view?.claudePay === 'api' ? 'It uses one prompt, which Anthropic charges to your API account.' : 'It uses one prompt on your Claude subscription.',
  };
}
// The engine's sentence when a text is being read already: one from before this page was loaded.
export const OUTSIDE_BUSY = 'A text is being read already. Wait for it, or stop it first.';
export const addWords = (n) => (n > 0 ? `Add ${n} ${n === 1 ? 'decision' : 'decisions'}` : 'Add decisions');
// Why the ticked entries cannot be added, or null.
export function roomNote(d, ticked) {
  if (!d || d.closed) return CLOSED;
  if (d.full) return listNote(d);
  const room = d.max - d.inForce.length;
  return ticked > room ? `There is room for ${room} more. Untick ${ticked - room}, or remove one from the list first.` : null;
}

// ---- the Project screen ---------------------------------------------------------------------

export const OVERVIEW_EVERY_MS = 60000;   // a check is asked for this often while the screen is open
export const DOT_GAP = 28;                 // px between lane columns (L9): a 20 px face, its 2 px ring and 4 px of air
export const LANE_H = 44;                  // px per lane
export const LANE_PAD = 88;                // px before the first column: room for "12 earlier"

const plural = (n, one, many) => (n === 1 ? one : many);
const count = (n) => Number(n).toLocaleString('en-US');

// How long ago, for the page's clock (N8). A time ahead of it is "just now".
export function agoText(at, nowMs) {
  const t = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(t)) return '';
  const d = nowMs - t;
  if (d < 60000) return 'just now';
  const m = Math.floor(d / 60000);
  if (m < 60) return plural(m, '1 minute ago', `${m} minutes ago`);
  const h = Math.floor(m / 60);
  if (h < 24) return plural(h, '1 hour ago', `${h} hours ago`);
  const days = Math.floor(h / 24);
  if (days < 30) return plural(days, '1 day ago', `${days} days ago`);
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

const laneOf = (overview, key) => (overview?.lanes ?? []).find((l) => l.key === key) ?? null;

// L7. X is the base lane's real branch name, M the main lane's.
export function laneSentence(lane, overview, nowMs) {
  if (lane.kind === 'main') {
    const ago = agoText(overview?.commits?.[lane.tip]?.at, nowMs);
    return ago ? `Latest change ${ago}` : '';
  }
  const X = laneOf(overview, lane.base)?.branch ?? '';
  const M = (overview?.lanes ?? []).find((l) => l.kind === 'main')?.branch ?? '';
  if (lane.waitingCapped) return `More than ${count(1000)} changes not in ${X} yet`;
  if (lane.waiting === 0) return `Everything is in ${lane.inMain ? M : X}`;
  const n = lane.turns;
  const m = lane.waiting - lane.turns;
  const turns = `${count(n)} ${plural(n, 'turn', 'turns')}`;
  if (n > 0 && m === 0) return `${turns} not in ${X} yet`;
  if (n > 0) return `${turns} and ${count(m)} other ${plural(m, 'change', 'changes')} not in ${X} yet`;
  return `${count(m)} ${plural(m, 'change', 'changes')} not in ${X} yet`;
}

// L8. What a screen reader says for a lane.
export function laneSpoken(lane, overview, nowMs) {
  const s = laneSentence(lane, overview, nowMs);
  let out = `${lane.label}: ${/^\d/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1)}`;
  if (lane.turns > 0) {
    const people = overview?.people ?? [];
    const meId = people.find((p) => p.isMe)?.id ?? null;
    const parts = (lane.byPerson ?? []).map((b) => ({
      ...b, me: b.person === meId, name: people.find((p) => p.id === b.person)?.name ?? String(b.person),
    }));
    parts.sort((a, b) => (b.me - a.me) || (b.turns - a.turns) || a.name.localeCompare(b.name));
    for (const p of parts) out += p.me ? `, ${count(p.turns)} by you` : `, ${count(p.turns)} by ${p.name}`;
  }
  return out;
}

// L9. Every dot drawn in one shared row of columns: by committer time, oldest first, then sha.
// A lane's own order wins over the clock, though: a commit made on a computer whose clock runs
// behind can be stamped earlier than its parent, and must still be drawn right of it. So each
// dot sorts by an effective time, at least 1 ms after the dot before it in its lane (or the
// lane's fork, for its first dot), raised until no rule is broken. A dot in several lanes is
// raised by all of them. The rounds are capped, so even a malformed cycle of rules ends.
export function laneColumns(lanes, commits) {
  const shas = [...new Set(lanes.flatMap((l) => l.dots ?? []))];
  const time = (s) => Date.parse(commits?.[s]?.gitAt) || 0;
  const has = new Set(shas);
  const rules = [];   // [earlier, later] pairs
  for (const l of lanes) {
    const dots = l.dots ?? [];
    if (dots.length && l.fork && has.has(l.fork)) rules.push([l.fork, dots[0]]);
    for (let i = 1; i < dots.length; i++) rules.push([dots[i - 1], dots[i]]);
  }
  const eff = new Map(shas.map((s) => [s, time(s)]));
  for (let round = 0; round < shas.length; round++) {
    let raised = false;
    for (const [a, b] of rules) {
      if (eff.get(b) <= eff.get(a)) { eff.set(b, eff.get(a) + 1); raised = true; }
    }
    if (!raised) break;
  }
  shas.sort((a, b) => eff.get(a) - eff.get(b) || (a < b ? -1 : a > b ? 1 : 0));
  return new Map(shas.map((s, i) => [s, i]));
}

// L10. Where each lane's line, connector, dots, "N earlier" and sentence go, in px from the
// drawing area's top left. Column c is at LANE_PAD + (c + 1) × DOT_GAP: one column is kept free
// before the first, for a lane that starts there.
export function laneLayout(lanes, commits) {
  const cols = laneColumns(lanes, commits);
  const xOf = (c) => LANE_PAD + (c + 1) * DOT_GAP;
  const yOf = (i) => i * LANE_H + LANE_H / 2;
  const row = new Map(lanes.map((l, i) => [l.key, i]));
  let maxX = LANE_PAD;
  const out = [];
  for (const [i, l] of lanes.entries()) {
    const y = yOf(i);
    const dots = (l.dots ?? []).filter((s) => cols.has(s)).map((s) => ({ sha: s, x: xOf(cols.get(s)) }));
    let lineFrom = null;
    let connector = null;
    if (dots.length) {
      lineFrom = dots[0].x;
      const b = l.base != null ? row.get(l.base) : undefined;
      if (b !== undefined && b < i) {
        if (l.fork && (lanes[b].dots ?? []).includes(l.fork) && cols.has(l.fork)) {
          connector = { x1: xOf(cols.get(l.fork)), y1: yOf(b), x2: dots[0].x, y2: y };
        } else {
          // The fork is not shown: the connector leaves the base's line one column before the
          // first dot, or at the base's last dot if the base's line ends sooner, so it never
          // starts in empty space. Left of the base's line, a base without a connector of its
          // own is drawn longer to meet it; a base whose line starts where its own curve arrives
          // (at its first dot), or that has no dots, cannot be, and the lane keeps only a stub.
          lineFrom = dots[0].x - DOT_GAP;
          const base = out[b];
          const x1 = base.dots.length ? Math.min(lineFrom, base.lineTo) : null;
          if (x1 !== null && (!base.connector || x1 >= base.dots[0].x)) {
            if (!base.connector) base.lineFrom = Math.min(base.lineFrom, x1);
            lineFrom = x1;
            connector = { x1, y1: base.y, x2: x1, y2: y };
          }
        }
      }
      maxX = Math.max(maxX, dots.at(-1).x);
    }
    out.push({
      key: l.key, y, dots, lineFrom, lineTo: dots.length ? dots.at(-1).x : null, connector,
      earlierX: null,   // set below, once the lanes under this one have drawn its line longer
      sentenceX: dots.length ? dots.at(-1).x + 18 : LANE_PAD,   // past the last dot's 28 px hit area, less the sentence's padding
    });
  }
  for (const [i, o] of out.entries()) if (lanes[i].earlier > 0 && o.dots.length) o.earlierX = o.lineFrom - 16;
  return { lanes: out, width: maxX + 420, height: lanes.length * LANE_H };
}

// L11. What the lanes draw, as one string: each lane's key, tip, "N earlier" and dots, in order.
// A check that only moved the check time (a new rev) gives the same string, so the lanes are
// scrolled to their right end only for a new picture, not under someone reading older dots.
export function lanesDrawnSig(lanes) {
  return JSON.stringify((lanes ?? []).map((l) => [l.key, l.tip ?? null, l.earlier ?? 0, l.dots ?? []]));
}

// How far the lanes are scrolled when the screen opens: to their right end, unless the sentence there
// (up to 420 px after the last dot) would push the last dot under the names. Then the last dot is
// put at two fifths of the room beside them, a few dots before it and the sentence's start after it.
export function lanesScroll(boardWidth, width, names, lastX) {
  return Math.max(0, Math.min(boardWidth - width, lastX - Math.round((width - names) * 0.4)));
}

// N5. The dot a key moves to from (laneKey, sha); lanes without dots are skipped.
export function laneMove(layout, laneKey, sha, key) {
  const lanes = layout.lanes.filter((l) => l.dots.length);
  const li = lanes.findIndex((l) => l.key === laneKey);
  if (li < 0) return null;
  const lane = lanes[li];
  const di = Math.max(0, lane.dots.findIndex((d) => d.sha === sha));
  const at = (l, i) => ({ lane: l.key, sha: l.dots[i].sha });
  switch (key) {
    case 'ArrowLeft': return at(lane, Math.max(0, di - 1));
    case 'ArrowRight': return at(lane, Math.min(lane.dots.length - 1, di + 1));
    case 'Home': return at(lane, 0);
    case 'End': return at(lane, lane.dots.length - 1);
    case 'ArrowUp':
    case 'ArrowDown': {
      const next = lanes[li + (key === 'ArrowUp' ? -1 : 1)];
      if (!next) return at(lane, di);
      const x = lane.dots[di].x;
      let best = 0;
      next.dots.forEach((d, i) => { if (Math.abs(d.x - x) < Math.abs(next.dots[best].x - x)) best = i; });
      return at(next, best);
    }
    default: return null;
  }
}

// L5. A commit's colour: its person's project colour, or none (grey) when there is no person
// or the person was cut from the overview's people (D7).
export function commitColour(commit, overview) {
  if (!commit?.person) return null;
  const p = (overview?.people ?? []).find((x) => x.id === commit.person);
  return p && Number.isInteger(p.colour) ? p.colour : null;
}
export function colourClassOf(n) {
  return Number.isInteger(n) ? `c${n}` : 'cx';
}
// The Project screen colours by branch (g0…g7); the person colours (c0…cx) are for faces only.
// A lane's own colour: main is always g0; any other lane one of g1…g7 from a hash (FNV-1a) of
// its key alone. laneTones settles clashes among the lanes of one overview.
export const BRANCH_TONES = 8;
export function laneTone(lane) {
  if (lane?.kind === 'main') return 'g0';
  const key = String(lane?.key ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return `g${1 + ((h >>> 0) % (BRANCH_TONES - 1))}`;
}
// The colours of one overview's lanes, by key: what both halves of the screen and the labels
// use. Main is g0. The others in priority order: the lanes shown before "Show N more branches"
// (not `folded`), then the folded ones, each group sorted by key (so not the overview's order).
// Each takes its hashed colour (laneTone) unless a lane before it took it, else the next free one
// of g1…g7 after it; once all seven are taken, the hash again. So the lanes on screen never share
// a colour while seven suffice, folded branches take only what is left, and a lane keeps its
// colour when a lane that does not clash with it comes or goes.
export function laneTones(lanes) {
  const out = new Map();
  const others = [];
  for (const l of lanes ?? []) {
    if (l?.kind === 'main') out.set(l.key, 'g0');
    else if (l) others.push(l);
  }
  const byKey = (a, b) => (String(a.key) < String(b.key) ? -1 : String(a.key) > String(b.key) ? 1 : 0);
  others.sort((a, b) => (a.folded === true) - (b.folded === true) || byKey(a, b));
  const taken = new Set();
  for (const l of others) {
    const own = laneTone(l);
    let tone = own;
    for (let i = 0; i < BRANCH_TONES - 1 && taken.has(tone); i++) tone = `g${1 + (Number(tone.slice(1)) % (BRANCH_TONES - 1))}`;
    if (taken.has(tone)) tone = own;   // all seven taken
    taken.add(tone);
    out.set(l.key, tone);
  }
  return out;
}
// A history line that belongs to no known lane takes the colour of the column it runs in, one of
// g1…g7: g0 is main's alone.
export function columnTone(col) {
  return `g${1 + (col % (BRANCH_TONES - 1))}`;
}
// A graph line from (x1, y1) down to (x2, y2), as an SVG path: straight when it stays in its
// column, else an S-curve that leaves and arrives upright.
export function graphCurve(x1, y1, x2, y2) {
  if (x1 === x2) return `M${x1} ${y1}V${y2}`;
  const k = (y2 - y1) * 0.6;
  return `M${x1} ${y1}C${x1} ${y1 + k} ${x2} ${y2 - k} ${x2} ${y2}`;
}
// A lane's line with its connector, as one SVG path: from the fork (x1, y1) on the base lane, an
// S-curve that leaves along the base lane and arrives level in the lane's row (y2), over at most
// one column; then on along the row to x2, the lane's last dot.
export function laneCurve(x1, y1, x2, y2) {
  if (x2 <= x1 || y1 === y2) return `M${x1} ${y1}L${x2} ${y2}`;
  const w = Math.min(x2 - x1, DOT_GAP);
  const m = x1 + w / 2;
  return `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x1 + w} ${y2}${x1 + w < x2 ? `H${x2}` : ''}`;
}

// N4.
export function dotLabel(commit, nowMs) {
  const ago = agoText(commit.at, nowMs);
  return commit.kind === 'turn'
    ? `Turn by ${commit.name}, ${ago}: ${commit.text}`
    : `Change by ${commit.name}, made outside Conflab, ${ago}: ${commit.text}`;
}

// E1–E5 and E8: what the screen shows, and the header's status line.
export function projectStatus(o, nowMs) {
  const plain = { note: null, noteKind: null, error: null };
  if (o?.state !== 'ready') {
    if (o?.offline) {
      return { body: 'message', message: 'Conflab cannot reach the shared repository, so it cannot show the project yet. It tries again every minute while this screen is open.', ...plain };
    }
    // The detail is often a sentence of its own, so it follows "Reason:" rather than a colon.
    if (o?.error) return { body: 'message', message: `Conflab could not read the project's history. Reason: ${o.error}`, ...plain };
    return { body: 'message', message: 'Reading the project\'s history…', ...plain };
  }
  const note = (o.offline || o.error) && o.checkedAt ? `Last checked ${agoText(o.checkedAt, nowMs)}` : null;
  const noteKind = note ? (o.offline ? 'offline' : 'warn') : null;
  const error = o.error ? `Conflab could not update this picture. Reason: ${o.error}` : null;
  if (o.noMain) return { body: 'message', message: 'Conflab could not tell which branch is the main one.', note, noteKind, error };
  const main = (o.lanes ?? []).find((l) => l.kind === 'main');
  if (!main || !(main.dots ?? []).length) return { body: 'message', message: 'This project has no changes yet.', note, noteKind, error };
  return { body: 'picture', message: null, note, noteKind, error };
}

// What the screen is drawn from: the overview fetched, else the view's stamp (B10). A stamp says
// "ready" but carries no lanes, so until the overview arrives it reads as still reading, never as
// "no changes yet". A check that moved only the time does not raise `rev` (nothing is fetched
// again), so the stamp of the same rev brings the newer `checkedAt`; the later of the two, as the
// fetch can answer with a later check than the stamp has heard of yet.
export function overviewShown(overview, stamp) {
  if (overview) {
    const later = stamp?.rev === overview.rev && Date.parse(stamp.checkedAt) > Date.parse(overview.checkedAt);
    return later ? { ...overview, checkedAt: stamp.checkedAt } : overview;
  }
  if (!stamp) return null;
  return stamp.state === 'ready' ? { ...stamp, state: 'reading' } : stamp;
}

// Whether to fetch the overview: the stamp's rev is past the one fetched (the fetch can answer
// with a newer one than the view has heard of yet), none is on its way, and a fetch that failed
// is tried again for a new check or at the screen's next once-a-minute tick, not on every render:
// `failed` is { key: overviewFetchKey() of the stamp it failed for, tick: the tick it began in },
// `tick` the current one. A quiet project keeps its rev, so the check's time is part of the key;
// a check that fails the same way moves neither, so the tick is what brings the retry.
export function overviewFetchKey(stamp) {
  return `${stamp?.rev}:${stamp?.checkedAt}`;
}
export function overviewFetch(stamp, fetchedRev, loading, failed, tick) {
  if (loading || stamp?.rev == null) return false;
  if (fetchedRev != null && stamp.rev <= fetchedRev) return false;
  return !failed || failed.key !== overviewFetchKey(stamp) || tick > failed.tick;
}

// Seam 1: the history could not be read (`historyError`, the engine's detail); the lanes are
// drawn as usual. An older engine sends no `historyError`: null, the list as before.
export function historyErrorText(o) {
  return o?.historyError ? `Conflab could not read the list of changes, so only the branches are shown. Reason: ${o.historyError}` : null;
}

// C1, P6: who the card names and in which colour. A redraw compares it with the open card's, so
// a repaint of the people list reaches a card already open.
export function cardWho(commit, overview) {
  const meId = (overview?.people ?? []).find((p) => p.isMe)?.id ?? null;
  return {
    name: commit.kind === 'turn' && commit.person === meId ? 'You' : commit.name,
    initials: initials(commit.name),
    colour: colourClassOf(commitColour(commit, overview)),
  };
}

// L12.
export function moreBranchesText(lanes, moreHidden, open) {
  const folded = (lanes ?? []).filter((l) => l.folded).length;
  if (!folded) return null;
  if (open) return 'Show fewer branches';
  const n = folded + (moreHidden ?? 0);
  return plural(n, 'Show 1 more branch', `Show ${count(n)} more branches`);
}
export function hiddenBranchesText(n) {
  return plural(n, '1 more branch is not shown here.', `${count(n)} more branches are not shown here.`);
}
// E6.
export function unreadableText(n) {
  // Counts both a branch not read at all (not drawn) and a session whose log was cut or timed out
  // (drawn, its turns as changes made outside Conflab): "in full" is true of both.
  return plural(n, '1 branch could not be read in full.', `${count(n)} branches could not be read in full.`);
}
// C2.
export function moreFilesText(commit) {
  if (commit?.filesCut) return 'and more files';   // the count read is only a lower bound
  const n = (commit?.fileCount ?? 0) - (commit?.files?.length ?? 0);
  if (n <= 0) return null;
  return plural(n, 'and 1 more file', `and ${count(n)} more files`);
}

const CARD_LEAD = 20;   // px a card below or above a dot starts left of it, past the gap, so the dot points into it

// C1. dot: its rectangle in the window (in the history, the row's); card: its size; view: the
// window's size. To the right when it fits, else to the left. When it fits on neither side it
// never covers the dot: below it, or above it when it fits only there (when it fits neither,
// the side with more room), kept inside the window's width. The lanes and the history place it
// alike. When the card is taller than the room it gets, `maxHeight` is that room (the card then
// scrolls inside), so in a short window neither its top nor its buttons leave the window.
export function cardPlacement(dot, card, view) {
  const gap = 8;
  const edge = 8;
  const capped = (p, room) => (card.height > room ? { ...p, maxHeight: Math.max(0, room) } : p);
  const top = Math.max(edge, Math.min(dot.top - gap, view.height - card.height - edge));
  const tall = view.height - 2 * edge;
  if (dot.right + gap + card.width <= view.width - edge) return capped({ left: dot.right + gap, top }, tall);
  if (dot.left - gap - card.width >= edge) return capped({ left: dot.left - gap - card.width, top }, tall);
  const left = Math.max(edge, Math.min(dot.left - gap - CARD_LEAD, view.width - card.width - edge));
  const below = dot.bottom + gap;
  const roomBelow = view.height - edge - below;
  const roomAbove = dot.top - gap - edge;
  // Not fitting below, above wins whenever it has more room, which it does whenever it fits.
  if (roomBelow < card.height && roomAbove > roomBelow) {
    return roomAbove >= card.height ? { left, top: dot.top - gap - card.height } : { left, top: edge, maxHeight: roomAbove };
  }
  return capped({ left, top: below }, roomBelow);
}

// ---- the Project screen: the history ---------------------------------------------------------

export const HISTORY_PAGE = 100;   // rows per "Show earlier" (H6)
export const GRAPH_COLS_MAX = 8;   // graph columns drawn (H4)
export const GRAPH_GAP = 24;       // px between graph columns: a 22 px face and its ring
export const GRAPH_EDGE = 16;      // px from the graph's edge to its first and last column
export const ROW_H = 34;           // px per history row on one line (style.css: .pv-row-btn's min-height)

// Where graph column `col` is drawn, and how wide the graph is for `cols` columns (one at least).
export function graphX(col) {
  return GRAPH_EDGE + col * GRAPH_GAP;
}
export function graphWidth(cols) {
  return GRAPH_EDGE * 2 + (Math.max(1, cols) - 1) * GRAPH_GAP;
}

// The history's branch labels: for each sha that is a lane's tip, its lanes in the overview's
// order (main first). A look only: a row's spoken name stays rowLabel (N4).
export function rowRefs(lanes) {
  const out = new Map();
  for (const l of lanes ?? []) {
    if (!l?.tip) continue;
    if (!out.has(l.tip)) out.set(l.tip, []);
    out.get(l.tip).push(l);
  }
  return out;
}

// N8: the rows as items, so filterItems works on them unchanged (H5).
export function historyItems(overview) {
  const commits = overview?.commits ?? {};
  return (overview?.rows ?? []).filter((s) => commits[s]).map((sha) => ({ kind: 'change', by: commits[sha].person ?? null, sha }));
}

// H5: the people the history offers as filters: those among the overview's people with at least
// one row, in the people's order. A person filter not among them is dropped (no chip to undo it).
export function historyPeople(overview) {
  const by = new Set(historyItems(overview).map((it) => it.by).filter(Boolean));
  return (overview?.people ?? []).filter((p) => by.has(p.id));
}

// H5: the person filter and the lane filter combine. A lane's filter shows every change of its
// picture: the changes it owns (H3 gives a change shared by several lanes to the first) and its
// dots, so a lane started on another session's branch is never empty while it shows dots.
export function historyRows(overview, person, lane) {
  const dots = lane == null ? null : new Set((overview.lanes ?? []).find((l) => l.key === lane)?.dots ?? []);
  return filterItems(historyItems(overview), person)
    .filter((it) => lane == null || overview.commits[it.sha].lane === lane || dots.has(it.sha))
    .map((it) => it.sha);
}

// H4. Rows top to bottom with a list of open lines, each expecting one sha. Colours are class
// names (laneTones): a segment to the first parent has the colour of the commit's lane, a segment
// to a later parent the colour of that parent's lane; a line of no known lane the colour of its
// column (columnTone). Each row's `colour` is its node's: its own lane's, else its column's.
// Only parents among `rows` get a line, so a parent filtered out or not yet shown is drawn as one
// outside the read.
// Lines past GRAPH_COLS_MAX share the last column, and each list keeps one entry per column (the
// first, with its colour): the commit graph is other people's data, so what is drawn per row is
// bounded by GRAPH_COLS_MAX whatever the number of open lines.
// Column 0 belongs to main: when main's tip is among `rows`, slot 0 is held for it from the top
// (drawn as nothing, joined by no line), so newer branches sit to its right; from its tip, main's
// first-parent line keeps column 0 (it joins no other line: the others end into it).
export function historyGraph(rows, commits, lanes) {
  const tones = laneTones(lanes);
  const inRows = new Set(rows);
  const clamp = (c) => Math.min(c, GRAPH_COLS_MAX - 1);
  const tone = (key, col) => (key != null && tones.has(key) ? tones.get(key) : columnTone(col));
  const once = (list, field, entry) => { if (!list.some((e) => e[field] === entry[field])) list.push(entry); };
  const open = [];   // slot -> { sha, colour, held? } | null
  const main = (lanes ?? []).find((l) => l?.kind === 'main');
  const mainTip = main?.tip != null && inRows.has(main.tip) ? main.tip : null;
  if (mainTip !== null) open.push({ sha: mainTip, colour: tone(main.key, 0), held: true });
  let spine = false;   // column 0 is main's first-parent line, from its tip down
  const freeSlot = () => {
    const i = open.indexOf(null);
    if (i >= 0) return i;
    open.push(null);
    return open.length - 1;
  };
  let cols = 0;
  const out = rows.map((sha) => {
    const c = commits[sha];
    // 1. The first line expecting this sha, else a free slot.
    let col = open.findIndex((l) => l?.sha === sha);
    const above = col >= 0 && !open[col].held ? open[col].colour : null;
    if (col < 0) col = freeSlot();
    if (sha === mainTip) spine = true;
    // 2. Every other line expecting it ends here (step 3 keeps this from happening, except into
    // main's line in column 0, which joins none).
    const ending = [];
    open.forEach((l, j) => {
      if (j !== col && l?.sha === sha) {
        once(ending, 'from', { from: clamp(j), colour: l.colour });
        open[j] = null;
      }
    });
    const through = [];
    open.forEach((l, j) => { if (l && !l.held && j !== col) once(through, 'col', { col: clamp(j), colour: l.colour }); });
    // 3. Lines to the parents: the first parent keeps this column, later ones take a free slot;
    // a parent another line already expects is joined instead.
    open[col] = null;
    const starting = [];
    (c?.parents ?? []).forEach((p, k) => {
      if (!inRows.has(p)) return;
      const lane = k === 0 ? c.lane : commits[p]?.lane;
      const other = spine && col === 0 && k === 0 ? -1 : open.findIndex((l) => l?.sha === p && !l.held);
      if (other >= 0) {
        once(starting, 'to', { to: clamp(other), colour: tone(lane, clamp(other)) });
        return;
      }
      const slot = k === 0 ? col : freeSlot();
      const colour = tone(lane, clamp(slot));
      open[slot] = { sha: p, colour };
      once(starting, 'to', { to: clamp(slot), colour });
    });
    if (col === 0 && open[0] === null) spine = false;   // main's line ended (its parent is not shown)
    cols = Math.max(cols, open.length, col + 1);
    // 4. Free slots at the right end go.
    while (open.length && open.at(-1) === null) open.pop();
    return { sha, col: clamp(col), colour: tone(c?.lane, clamp(col)), above, through, ending, starting };
  });
  return { rows: out, cols: Math.min(cols, GRAPH_COLS_MAX) };
}

// H2. `fileCount` is the number of files read; when the list was cut by the size cap
// (`filesCut`) there were more, so the count is never given as exact.
export function fileCountText(commit) {
  const n = commit?.fileCount ?? 0;
  if (commit?.filesCut) return n === 0 ? 'Many files' : `${count(n)}+ files`;
  if (n === 0) return 'No files changed';
  return plural(n, '1 file', `${count(n)} files`);
}

// N4 in the history: a row's label replaces what it shows, so it carries the file count too.
export function rowLabel(commit, nowMs) {
  return `${dotLabel(commit, nowMs)}, ${fileCountText(commit)}`;
}

// N5 in the history: Up and Down between rows, Home and End to the first and last row shown.
// With no rows shown no key moves.
export function rowMove(index, rowCount, key) {
  if (!(rowCount > 0)) return null;
  switch (key) {
    case 'ArrowUp': return Math.max(0, index - 1);
    case 'ArrowDown': return Math.min(rowCount - 1, index + 1);
    case 'Home': return 0;
    case 'End': return rowCount - 1;
    default: return null;
  }
}

// H6, E7.
export function historyEndText(shown, total, rowsCut) {
  return shown >= total && rowsCut ? 'Earlier history is not shown' : null;
}
// H7.
export function historyEmptyText(overview, filtered) {
  if (!(overview?.rows ?? []).length) return 'This project has no changes yet.';
  if (!filtered.length) return 'No changes match these filters in the history shown.';
  return null;
}

// ---- suggestions, inviting someone, and opening the work for review ----

// The suggestions as the page shows them above the bar. can: what I may do with each: 'answer' (I have
// control), 'withdraw' (it is mine) or null.
export function suggestionRows(view) {
  const s = view?.session;
  const me = meOf(view);
  return (s?.suggestions?.waiting ?? []).map((w) => {
    const p = findPerson(w.person, view);
    const mine = w.person === me;
    return {
      ...w, key: `${w.person}:${w.n}`, name: p?.name || w.person, mine,
      title: mine ? 'Your suggestion' : `${p?.name || w.person} suggests`,
      can: s.holder === me ? 'answer' : mine ? 'withdraw' : null,
    };
  });
}

// What became of my last suggestion, or null.
export function suggestionAnswer(view) {
  const e = view?.session?.suggestions?.ended;
  if (!e) return null;
  const name = findPerson(e.by, view)?.name || e.by;
  return { text: e.how === 'added' ? `${name} added your suggestion to a draft.` : `${name} dismissed your suggestion.`, of: e.text };
}

// Checks one person asked another for (view.session.checks).
export const CHECK_RESULTS = [['good', 'Looks good'], ['fix', 'Needs fixing'], ['cannot', 'I can\'t check']];
const CHECK_SAYS = { good: 'says it looks good', fix: 'says it needs fixing', cannot: 'could not check it' };
const checkKey = (c) => `${c.person}:${c.n}`;
const callIt = (id, view) => findPerson(id, view)?.name || id;

// The ones above the message box. what: 'answer' (I am asked), 'wait' (I asked) or 'result' (mine was answered).
export function checkRows(view) {
  const s = view?.session;
  const me = meOf(view);
  return (s?.checks ?? []).filter((c) => !c.closed).flatMap((c) => {
    const row = (what, person, title) => [{ ...c, key: checkKey(c), what, about: person, name: callIt(person, view), title }];
    if (!c.how && c.to === me) return row('answer', c.person, `${callIt(c.person, view)} asked you to check`);
    if (c.person !== me) return [];
    return c.how ? row('result', c.to, `${callIt(c.to, view)} ${CHECK_SAYS[c.how]}`) : row('wait', c.to, `You asked ${callIt(c.to, view)} to check`);
  });
}

// Which code an answer would be about, for the person asked. try: whether they can say how it works.
export function checkVersion(c, view) {
  const { checkHere, commit } = view.session;
  if (!checkHere) return { try: false, text: 'Your folder is not on this session\'s code right now, so you cannot try it here yet.' };
  return { try: true, text: c.commit === commit ? `Your folder has the version to check: ${commit}.`
    : `The code changed since you were asked. Your folder has the newer version, ${commit}, and your answer will say so.` };
}

// What was checked, and whether that still says something about the code now.
export function checkedWords(c, nowMs) {
  const when = decisionWhen(c.at, nowMs);
  if (!c.how) return `Version ${c.commit}, asked ${when}.${c.current ? '' : ' The code changed since.'}`;
  if (c.how === 'cannot') return `Asked about version ${c.commit}, answered ${when}.`;
  return `Checked version ${c.commit}, ${when}.${c.asked ? ` The question was about ${c.asked}.` : ''}${c.current ? '' : ' The code changed since, so this may no longer be true.'}`;
}

// Every check with an answer, and those others wait for: newest first.
export const checksList = (view) => (view?.session?.checks ?? []).map((c) => ({
  ...c, key: checkKey(c), title: c.how ? `${callIt(c.to, view)} ${CHECK_SAYS[c.how]}` : `${callIt(c.person, view)} asked ${callIt(c.to, view)}`,
})).reverse();

// A result as words for the prompt of whoever has control.
export const checkDraft = (c, view) => `${callIt(c.to, view)} checked version ${c.commit} and ${CHECK_SAYS[c.how]}.\nAsked to check: ${c.text}${c.note ? `\n${callIt(c.to, view)} wrote: ${c.note}` : ''}`;

// In place of messages whose record is missing from the log, or null.
export const lostWords = (n) => (!n ? null : n === 1 ? 'A message is missing here. Its saved record cannot be read. The messages around it are as they were.'
  : `${n} messages are missing here. Their saved records cannot be read. The messages around them are as they were.`);

// What someone who builds with others for the first time may not expect.
export const TRUST_TITLE = 'Only work with people you trust';
export const TRUST_FACTS = [
  'An AI can run the project\'s code on your computer, with the changes others made to it.',
  'Everyone who can open the project can read your messages, the answers and parts of what commands print.',
];

// For someone who asked for control and got no answer in time (composerState's can-take): whether the holder's AI is
// seen working. { working, title, line, button }. nowMs: the page's clock.
export function takeWords(view, nowMs = Date.now()) {
  const s = view.session;
  const name = nameOf(s.holder, view);
  const seen = Date.parse(s.watch?.seen);
  const working = s.watch?.by === s.holder && Number.isFinite(seen) && nowMs - seen < WATCH_STALE_MS;
  if (working) return { working, title: `${name}'s ${turnAi(view, s.holder, s.watch)} is still working.`, line: `${name} has not answered yet. It is best to wait.`, button: 'Take control anyway' };
  return { working, title: `No answer from ${name}.`, line: `You asked ${name} for control.`, button: 'Take control' };
}

export const CONFLAB_SITE = 'https://conflab-app.github.io';

// The message for someone who is to join this session.
export function inviteText(view) {
  const { github, remote, name } = view.project;
  const what = remote || name;
  const title = firstWords(view.session.title, 200);
  // As src/invite.mjs reads it.
  const line = view.project.key ? `\n\nConflab invite: ${view.project.key} ${view.session.id}` : '';
  const steps = [
    github ? `Accept the GitHub invitation to ${what}.` : `Get access to the project ${what}.`,
    `Get Conflab, and see what it needs: ${CONFLAB_SITE}`,
    github ? `Make your own copy of the project: git clone ${github}.git` : 'Make your own copy of the project with "git clone".',
    line ? `In the Conflab app, choose "Join a friend" and paste this whole message. Or open that folder in Conflab and choose the session "${title}".`
      : `Open that folder in Conflab and choose the session "${title}".`,
  ];
  return `Want to build "${title}" with me?\n\n${steps.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\nYou use your own Claude or ChatGPT account. ${TRUST_TITLE}: ${TRUST_FACTS[0]} ${TRUST_FACTS[1]}${line}`;
}

// The question about the session of an invitation (view.invite), or null: nothing to ask, or I am in it. join: whether it can be joined.
export function inviteQuestion(view) {
  const { invite, project } = view ?? {};
  if (!invite || view.session?.id === invite.id) return null;
  const s = view.sessions?.find((x) => x.id === invite.id);
  if (!s) {
    return { join: false, title: 'Conflab cannot find this session', lines: [
      `There is no session "${invite.id}" in ${project.remote || project.name}. It may have been removed, or not have reached GitHub yet.`,
      'Ask your friend for a new invitation, or choose a session from the list.'] };
  }
  if (s.newer) return { join: false, title: `Join "${s.title}"`, lines: [sessionHint(s)] };
  return { join: true, title: `Join "${s.title}"?`, lines: [
    `In the project ${project.remote || project.name}.`,
    `The files in your folder "${project.name}" switch from ${project.branch || 'what they are on now'} to conflab/${s.id}.`,
    'If you have changes of your own there, Conflab says so and leaves the folder as it is.'] };
}

// Windows opens no longer address than 2081 characters (Electron's shell.openExternal).
const REVIEW_URL_MAX = 2000;
const REVIEW_LINES = 12;
// On one line, and no more than max characters.
const firstWords = (text, max) => Array.from(asText(text).slice(0, 2 * max).replace(/\s+/g, ' ').trim()).slice(0, max).join('');
// Words of the conversation in a pull request: an invisible space in "@name", "#12", "GH-12" and the
// address of an issue, so that nobody is called and nothing is closed by them.
const forReview = (text, max = 300) => firstWords(text, max)
  .replace(/([@#]|\bGH-)(?=\w)/gi, '$1\u200b')
  .replace(/(\/(?:issues|pull|discussions)\/)(?=\d)/gi, '$1\u200b');
const inBody = (text) => forReview(text).replace(/</g, '&lt;');

// GitHub's page for a new pull request with this session's work, filled in: a title, what each answer
// did and what is decided, as much as fits. null: not on GitHub, or nothing to review yet.
export function reviewUrl(view) {
  const s = view?.session;
  const github = view?.project?.github;
  if (!s || !github) return null;
  // From the whole conversation, not only what this page has loaded of it (the engine's reviewOf).
  if (!Array.isArray(s.changed)) return null;
  const changed = s.changed.map(inBody).filter(Boolean).slice(-REVIEW_LINES);
  const decided = (s.decisions?.inForce ?? []).map((d) => `${d.kind === 'ruled-out' ? 'Ruled out: ' : ''}${inBody(d.text)}`).slice(-REVIEW_LINES);
  const part = (title, lines) => (lines.length ? [`**${title}**\n${lines.map((l) => `- ${l}`).join('\n')}`] : []);
  const make = (title) => `${github}/compare/${s.codeBranch.split('/').map(encodeURIComponent).join('/')}?${new URLSearchParams({
    quick_pull: '1', title, body: [...part('What changed', changed), ...part('What we decided', decided)].join('\n\n'),
  })}`;
  let title = forReview(s.title, 200);
  // The oldest go first, of the longer list.
  while (make(title).length > REVIEW_URL_MAX) {
    if (changed.length || decided.length) (changed.length > decided.length ? changed : decided).shift();
    else title = Array.from(title).slice(0, -10).join('');
  }
  return make(title);
}
