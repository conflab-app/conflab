// Ties the pieces together for one clone: identity and local settings, the shared data
// branch, the code branch, Claude runs, polling, and the plain-JSON view the page shows.
//
// One thing at a time: every action and every tick runs through one promise queue, so no
// two git commands of ours overlap in this repository. A Claude run is not inside the
// queue; the step that saves its result is. Nor is publishing a running turn's progress for
// the others (publishLive): it only writes objects to a folder of its own and pushes a ref
// that nothing on this computer reads, and a slow push must never hold up the ticks or the
// turn's own save.
import { isDeepStrictEqual } from 'node:util';
import { PAGE_SIZE } from '../public/session.js';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ConflabError } from './errors.mjs';
import { gitWords, known, OFFLINE, TOO_SLOW } from './git-words.mjs';
import { isValidId, slugify, cleanText, personId, personIds, sameName } from './ids.mjs';
import {
  GitError, git, headSha, currentBranch, remoteSha, originUrl, isOfflineError, gitDir, isSha, knownCommits, gitStats,
} from './git.mjs';
import { alertsBetween } from './alerts.mjs';
import { CHECK, answerCheck, askCheck, checksView, closeCheck } from './checks.mjs';
import { SUGGEST, suggestionsView } from './suggestions.mjs';
import * as store from './store.mjs';
import { projectPeople, colourMap, snapshotPeople, PROJECT_PEOPLE_MAX, NAME_MAX } from './colours.mjs';
import { checkProject, newCache, lastLine } from './overview.mjs';
import { checkWriteAccess } from './check.mjs';
import { clashStartText, clashText, clashTogether, secondText, togetherText, tooLongText } from './names.mjs';
import { gitFolders } from './git-settings.mjs';
import { nameForFile } from './bring-back.mjs';
import * as codesync from './codesync.mjs';
import * as rules from './rules.mjs';
import {
  MODELS, CLAUDE_PAY, CLAUDE_ON_API, KEY_IN_SETTINGS, hasEnvKey, findClaude, buildArgs, WEB_TOOLS, standingInstructions, projectInstructions, runClaude, signInStatus, replyCost, NOT_RUN_HERE,
  cleanPaths, maskSecrets, claudeStats, streamJsonInput,
} from './claude.mjs';
import { runCodex, codexStats, sandboxNote, ENDED_EARLY } from './codex.mjs';
import { answerLeftover, finishLeftover, heldFolder, NOT_ASKED, unfinished, usesLfs, withoutHooks } from './contain.mjs';
import { TOOLS, toolOf, toolName, toolMark } from './ai.mjs';
import { ChatGPT, AT_REST } from './chatgpt.mjs';
import { claudeLogin } from './claude-login.mjs';
import { LIMITS, WHY_NOT, howWeGotHere, listOf, notAdded } from './decisions.mjs';
import { sharedLog, newConversation, composeStdin, toldInShort, PREAMBLE_LIMIT } from './memory.mjs';
import { readOutside } from './outside-chat.mjs';
import { createCleaner, personalNames } from './tool-run.mjs';
import { buildCatchUp } from './catchup.mjs';
import { shareTitle, turnTitle } from './titles.mjs';
import { among, inFolders } from './turn-files.mjs';
import { loadLocal, saveLocal, resolveIdentity, sessionRecord, ensureSessionRecord } from './local.mjs';
import { fitTrail, sanitizeTrail, nameWords, SAVED_CHARS, LIVE_CHARS, TRAIL_ITEMS } from './trail.mjs';
import * as liveRefs from './live.mjs';
import { inFolder, startShow as showInFolder } from './show-file.mjs';
import { projectKey } from './invite.mjs';
import { webAddress, checkVisibility, githubAddress, isOnDisk } from './visibility.mjs';

const PROMPT_MAX = 100000;
// Pasted images stay on this computer (<git dir>/conflab/images). The shared prompt only
// carries a marker such as [image: 0123456789abcdef.png]; Claude is told where the file is.
const IMAGE_MAX = 5 * 1024 * 1024;
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const IMAGE_MARK = /\[image: ([0-9a-f]{16}\.(?:png|jpg|gif|webp))\]/g;
const TITLE_MAX = 200;
const LIVE_MAX = 200;
const TAKE_ROUNDS = 3;
const SESSION_LIST_EVERY = 5;
// The rest between a look at the remote that took too long and the one that fell due meanwhile.
const LOOK_REST_MS = 1000;
const DIFF_MAX = 200000;
// How many files of the replies are looked for in the folder, for "Show in folder".
const REVIEWS_MAX = 8;
const FILES_HERE_MAX = 2000;
// A running turn's progress is published this often; after a failed publish the next try
// waits twice as long each time, up to the most.
const LIVE_PUSH_MS = 5000;
const LIVE_WAIT_MAX_MS = 30000;
// While nothing changes (one long command), the same progress is sent again this long after the
// last send, with a new time: a sign of life, so the others can tell a quiet turn from a gone one.
const LIVE_BEAT_MS = 20000;
// The longest status line taken from someone else's live snapshot.
const LIVE_STATUS_MAX = 200;
// Reads of one live snapshot that fail before it is no longer asked for.
const LIVE_READ_TRIES = 3;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
// A sign-in check that passed less than this long ago (by the monotonic clock) is not made again
// before a prompt: `claude auth status` is one more program start, slow on some computers.
export const SIGN_IN_FRESH_MS = 300000;
// The page in view again: a check that ended less than this long ago, passed or not, is not made again.
const SIGN_IN_AGAIN_MS = 10000;
// Coming back to the page gives two events, one just after the other: a check for them starts this
// much later, after both.
const FOCUS_TOGETHER_MS = 100;
// How long Claude Code may take to say who is signed in.
const SIGN_IN_WAIT_MS = 15000;
// How often, at most, the page in view again asks once more whether I may push, after a no.
const ACCESS_AGAIN_MS = 60000;
// The same for the answer whether the project is public, before a session is started or joined.
const VISIBILITY_FRESH_MS = 600000;
const nameTaken = (name) => new ConflabError('id-taken', `Someone in this session already uses the name "${name}". Join under another name.`, { name });
// `person` was once the id of every name without a letter from a to z.
const idsToLookAt = (me) => [...new Set([...personIds(me.id), ...(slugify(me.name, '') ? [] : ['person'])])];
const UNSHARED = 'This folder has saved work that is only on this computer. Starting a session shares it, with its whole history.';
const PUBLIC_PROJECT = 'This project is public. Anyone on the internet can read this conversation and its decisions, including after the session ends.';

// What the page says about Claude Code's sign-in, by how the person chose to pay for Claude (`pay`).
// The page has a button that signs in and, beside it, the command for a terminal (aiBar): the texts
// here name neither.
const account = (pay) => (pay === 'api' ? 'API account' : 'Claude subscription');
const notSignedIn = (pay) => `Claude Code is not signed in with your ${account(pay)}.`;
const envKeyOnly = (pay) => 'Conflab does not use the API key in ANTHROPIC_API_KEY. ' + (pay === 'api'
  ? 'Sign in to Claude Code with your API account.'
  : 'Sign in to Claude Code with your Claude subscription, or choose My API account and sign in with that.');
const cannotCheck = (pay) => `Conflab could not check that Claude Code is signed in with your ${account(pay)}.`;
const noAnswer = (ms) => `Conflab could not check your Claude sign-in: Claude Code did not answer within ${ms / 1000} seconds. `
  + 'Conflab tries again when you send a prompt.';
const CLAUDE_ON_SUBSCRIPTION = 'Claude Code is signed in with a Claude subscription. To use it, choose My Claude subscription.';
const CLAUDE_UNKNOWN = 'Conflab cannot tell how Claude Code is paid for. Choose My API account if it is signed in to one.';
const CLAUDE_ELSEWHERE = 'Claude Code is set up to use another provider. Conflab works with a Claude subscription or an API account from Anthropic.';
const NOT_STARTED = { claude: 'Claude Code could not be started.', chatgpt: 'Codex could not be started.' };
const SIGN_IN_SLOW = 'Still waiting for your sign-in in the browser.';
const SIGN_IN_FAILED = "Claude Code's sign-in did not work.";
const SIGN_IN_TOO_LONG = 'The sign-in took too long, so Conflab ended it. Try again.';
const MODEL_NAMES = MODELS.map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1) }));
const WAITING_TO_SAVE = 'Waiting to save the last reply to GitHub.';
// Failed tries of a save in a row, not offline, before the page offers Stop for it (Engine.saveFailed).
const SAVE_TRIES = 3;
const SETTING_ASIDE = 'Your changes are being put away. With thousands of files this takes a minute or more.';
const BRINGING_BACK = 'Your changes are being brought back. With thousands of files this takes a minute or more.';
const UPDATING_PICTURE = 'Conflab is updating the project picture. What you asked for follows in a moment.';
const NOT_IN_PICTURE = "That change is not part of this project's picture.";
const NOT_HERE_YET = 'This computer does not have that change yet.';
const NOT_IN_REVIEW = 'That is not part of the review that is open.';
const NOTHING_IN_FILE = 'Nothing changed in that file here.';
const BACK_AGAIN = 'In the end nothing is different in this file. It was changed and changed back: see the changes saved earlier.';
const NOT_SHOWN = 'These changes cannot be shown. Close the review and review again.';
const sizeOf = (n) => (n < 1000 ? `${n} byte${n === 1 ? '' : 's'}` : n < 1e6 ? `${Math.round(n / 1000)} KB` : `${(n / 1e6).toFixed(1)} MB`);
const NO_GIT_REASON = 'git gave no reason.';
const UNEXPECTED = 'something unexpected went wrong.';
const LIST_CHANGED = 'The files in this folder changed just now. Look at the list again.';
// File names the page sent.
function fileNames(files) {
  if (!Array.isArray(files) || !files.length || files.some((f) => typeof f !== 'string' || !f)) throw new ConflabError('bad-input', 'Choose at least one file.');
  return [...new Set(files)];
}
// The changed files to ask the person about, a line each: { name ("dir/": a whole new folder), files (how many),
// was (its old name, where it was moved and changed), held (a turn did not say it made it), keep (it can be kept
// on this computer) }. Those that can be kept come first. before: rec.held.
function askRows({ entries, inCommit }, before) {
  const kinds = new Map(entries.map((e) => [e.path, e]));
  const was = new Map((before?.moved ?? []).filter(([a, b]) => kinds.get(a)?.gone && kinds.get(b)?.isNew).map(([a, b]) => [b, a]));
  const old = new Set(was.values());
  const asked = before ? among(before.files) : () => false;
  const holdsAsked = (dir) => dir.endsWith('/') && !!before?.files.some((f) => f.startsWith(dir));
  const rows = inFolders(entries, inCommit, (p) => was.has(p)).filter((r) => !old.has(r.name))
    .map((r) => ({ ...r, ...(was.has(r.name) && { was: was.get(r.name), files: 2 }), held: asked(r.name) || holdsAsked(r.name) }));
  return [...rows.filter((r) => r.keep), ...rows.filter((r) => !r.keep)];
}
// The same for the page: { ai (whose turn; null: none), rows (the first ones), more (how many lines are left),
// files, held (how many files), keep (how many lines can be kept), keepAll (at once), stuck (something cannot) }.
const ASK_ROWS = 8;
// Git compares every new file with every line of the exclude file: with 10,000 of both each look takes 0.7 s more.
const KEEP_MAX = 1000;
function ownView(rows, before) {
  const count = (list) => list.reduce((n, r) => n + r.files, 0);
  const held = count(rows.filter((r) => r.held));
  const keep = rows.filter((r) => r.keep).length;
  return {
    ai: held ? before.tool : null, rows: rows.slice(0, ASK_ROWS), more: Math.max(0, rows.length - ASK_ROWS),
    files: count(rows), held, keep, keepAll: keep > 1 && keep <= KEEP_MAX, stuck: keep < rows.length || keep > KEEP_MAX,
  };
}
// The names for a text about them. There can be very many, and every view is sent whole.
const NAMES_SENT = 100;
const namesOf = (names) => (names.length > NAMES_SENT ? [...names.slice(0, NAMES_SENT), `${names.length - NAMES_SENT} more`] : [...names]);
const NOT_SHARED_YET = (then) => `This folder has changes that are not shared with the open session yet. Share them, or set them aside, before ${then} another session.`;
// own: codesync.ownFiles.
const ownText = ({ fresh, changed, rows, more }) => {
  const n = (count, what) => (count ? [`${count} ${what} file${count === 1 ? '' : 's'}`] : []);
  const names = rows.slice(0, 3).map((r) => `"${r.name}"`).join(', ');
  return `This folder has ${[...n(fresh, 'new'), ...n(changed, 'changed')].join(' and ')} that ${fresh + changed === 1 ? 'is' : 'are'} not saved in Git yet: ${names}${more || rows.length > 3 ? ' and more' : ''}.`;
};
const NOT_ON_GITHUB = 'This project is only on this computer so far, and Conflab needs it on GitHub, where the others can get it. To put it on GitHub, add this folder to GitHub Desktop (https://github.com/apps/desktop) and click "Publish repository". Then open it here again.';
const NO_COMMITS = 'This project is still empty, and a session needs something to start from. Open the project on GitHub and add a README there, '
  + 'then run "git pull" in this folder and try again.';
const NO_IDENTITY = 'Git does not know who you are yet, so your work could not be saved. In a terminal, run '
  + 'git config --global user.name "Your Name" and git config --global user.email "you@example.com", then try again. '
  + 'Everyone on a project can see the name and the address with your work.';
// A start's look at the remote that failed, as the first prompt's wait for the sign-in check sees it.
const LOOK_FAILED = Symbol('look failed');
const NOT_IN_STEP = 'Your copy of the code is not in step with the session yet.';
// A turn whose changes could not be put on top of changes that came in from outside Conflab.
// A reviewed share stopped because the session changed meanwhile (checkPublication).
const SHARE_STOPPED = 'The session changed while you were sharing (a new message, or a change of control), so your reviewed changes were not shared. '
  + 'They are saved on this computer: review them again, then share.';
// The texts below name the AI whose turn it was (`who`).
const outsideSamePlace = (who) => `Someone changed this session's code outside Conflab, in the same place ${who} just changed.`;
const outsideInTheWay = (files) => 'Someone changed this session\'s code outside Conflab, and their changes include files that are '
  + `your own files in this folder, not part of the session's code: ${codesync.nameList(files)}. Conflab did not touch them.`;
// Tracked files the person changed in the seconds after the turn's save, that the outside changes
// also change (moveTo's `changed`): Git combines nothing over them until they are saved.
const youChanged = (files, who) => `You changed some of the same files in this folder just now: ${codesync.nameList(files)}. Conflab did not touch your changes. `
  + 'Git will not bring in the session\'s code over them until they are saved: run "git commit -a -m my-changes" in this folder first '
  + `(it saves every changed file here, to be reviewed with ${who}'s), or choose Set my changes aside and catch up below.`;
const OUTSIDE_YOU_CHANGED = 'Someone changed this session\'s code outside Conflab.';
const outsideFolderChanged = (who) => 'Someone changed this session\'s code outside Conflab, and this folder changed too before Conflab could put '
  + `${who}'s changes on top of theirs.`;
// Why a turn's changes were not shared (pushTurn's `notShared`: { why, way }, the person's files in
// the way of combining by hand, codesync.ownFilesInTheWay), what happened to them, and the two ways on.
// clash: two names that are one file here came in, and nothing can be put together until one is renamed. second: the
// turn's own file would be the second name.
const notSharedText = (id, { why, way = null, clash = false, second = false }, who) => `${why} ${who}'s changes from this turn are saved on this computer but not shared. `
  + (clash ? 'Once one of the two is renamed, this page says how to share them.'
    : `${second ? '' : `To share them, ${codesync.combineSteps(id, `${who}'s`, way)} Then choose Review changes. Or `}`
      + `${second ? 'Choose' : 'choose'} Set my changes aside and catch up: ${who}'s changes from this turn stay on this computer under the name ${codesync.asidePattern(id)}, `
      + 'they are not shared, and this folder comes back in step with the session.');
const SET_ASIDE_FAILED = (aside) => (aside?.stashed
  ? 'Your changes are put away on this computer, but this folder could not be brought in step with the session. Nothing is lost.'
  : 'Your changes could not be set aside. They are still in this folder, and nothing is lost.');
const BRING_BACK_FAILED = 'Not all of your changes could be brought back. They are still put away on this computer, and nothing is lost.';
const GIT_BUSY = 'Another program may be using this folder with Git. Wait a moment, then try again.';
const ENDED_WORK_HERE = 'The last turn was ended before its work was shared, and its file changes are still in this folder. Set them aside first.';
// local.json would not take the mark of a turn ended before its work was shared (markTaken).
const MARK_NOT_SAVED = 'Conflab could not note in this folder that the last turn was ended before its work was shared: '
  + 'its settings file could not be saved. It keeps trying. Set that turn\'s file changes aside before you close Conflab.';
const busyRun = (tool) => `${toolName(tool)} is still working on the last prompt.`;
// Two Conflabs under one name (the command and the app, two clones, two computers): a turn of
// mine that another copy runs, and one of mine that another copy ended.
const runningElsewhere = (tool) => `${toolName(tool)} is still working on your last prompt in another Conflab. Wait for it, or stop that turn.`;
const endedElsewhere = (tool) => `This turn was marked as stopped from another Conflab under your name, so ${toolName(tool)} was stopped here `
  + 'and its reply was not shared. File changes it had already made are kept. If you did not do that, another Conflab is '
  + 'running for this project, maybe an older version: close it.';

// At most one check of the project picture this often (D9).
const OVERVIEW_MIN_GAP_MS = 10000;
// K6: at most this many data tips are fetched in one people read; the rest wait for later rounds.
export const PEOPLE_FETCH_MAX = 200;
// How many sessions whose data tip was fetched and is still not readable, and how many sessions
// passed over at the cap, are remembered (G6).
const UNFETCHED_MAX = 10000;
const RETRY = Symbol('retry');

// The overview before any check (spec B4): every field present.
const emptyOverview = () => ({
  rev: 0, state: 'none', checkedAt: null, offline: false, error: null, noMain: false,
  people: [], lanes: [], moreHidden: 0, unreadable: 0, commits: {}, rows: [], rowsCut: false, historyError: null,
});

const REFUSED = {
  'not-holder': 'You do not have control.',
  'stint-changed': 'Control changed hands in the meantime.',
  'unknown-person': 'That person has not joined this session.',
  self: 'You already have control.',
  'already-holder': 'You already have control.',
  'no-request': 'Request control first.',
  'too-soon': 'Your request has not waited long enough yet.',
  declined: 'Your request was declined. Ask again later.',
  'can-prompt': 'You have control now, so you can send it yourself.',
  'bad-suggestion': `Write a suggestion of at most ${SUGGEST.text} characters.`,
  'many-suggestions': `${SUGGEST.waiting} of your suggestions are waiting already. Take one back first.`,
  'no-suggestion': 'That suggestion is not waiting any more.',
  'bad-check': `Say what to try, in at most ${CHECK.text} characters.`,
  'many-checks': `${CHECK.open} of your checks are waiting already. Take one back first.`,
  'no-check': 'That check is not there any more.',
  'check-answered': 'That check is answered already.',
  'no-note': 'Say what needs fixing.',
  'long-note': `Keep the note to at most ${CHECK.note} characters.`,
  'no-version': 'The code of this session changed meanwhile. Look at it again, then try once more.',
  'no-entry': 'That entry is not on the list any more.',
  'list-full': `The list is full: ${LIMITS.inForce} entries count at most. Remove one first.`,
  'list-closed': 'This session has no room for more changes to its decisions. Start a new session to go on with them.',
};
// The prompt as Claude gets it: each pasted image's marker paired with the file to open.
function withImages(text, images) {
  if (!images?.files?.length) return text;
  return `${text}\n\n(Images pasted with this prompt. Open each with the Read tool to see it:\n`
    + `${images.files.map((f) => `[image: ${f.name}] is ${f.file}`).join('\n')})`;
}

// The pictures pasted with a prompt, as paths.
const pictures = ({ images }) => images?.files?.map((f) => f.file) ?? [];

const refused = (reason, tool = 'claude') => new ConflabError('not-allowed', (reason === 'turn-running' ? busyRun(tool) : REFUSED[reason]) ?? 'The session has moved on, so that is not possible any more. Look at what is on the page now, then try again.', { reason });
const badEntry = () => new ConflabError('bad-input', 'An entry needs words of its own, and must be either decided or ruled out.');
const badPrompt = () => new ConflabError('bad-input', 'A prompt must have between 1 and 100000 characters.');
// A promise's outcome as Promise.allSettled gives it: never rejects.
const settle = (p) => p.then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }));
const notAllowed = (message) => new ConflabError('not-allowed', message);

// Whether Claude Code's sign-in is the one the person chose to pay with: null when it is, else
// { text, mismatch }. `mismatch` is there when the other choice may be the answer, which the page
// then offers as a button. It names Claude, as another tool would have its own. envKey: there is a
// key in this program's own environment, which Claude Code is not given (hasEnvKey).
function claudeSignInProblem(s, pay, envKey) {
  if (!s || (s.signedIn && s.kind === null)) return { text: cannotCheck(pay), mismatch: null };
  if (!s.signedIn) return { text: envKey ? envKeyOnly(pay) : notSignedIn(pay), mismatch: null };
  if (s.kind === 'settings-key') return { text: KEY_IN_SETTINGS, mismatch: null };
  if (s.kind === 'other') return { text: CLAUDE_ELSEWHERE, mismatch: null };
  if (pay === 'api') return s.kind === 'subscription' ? { text: CLAUDE_ON_SUBSCRIPTION, mismatch: 'claude-on-subscription' } : null;
  if (s.kind === 'api') return { text: CLAUDE_ON_API, mismatch: 'claude-on-api' };
  return s.kind === 'unknown' ? { text: CLAUDE_UNKNOWN, mismatch: 'claude-unknown' } : null;
}

// A resumed run that was refused at the door (the conversation is gone, or belongs to
// another sign-in). A refusal may read like a sign-in error; an API key never retries.
const refusedResume = (r) => !r.ok && !r.stopped && !r.reachedModel
  && (r.errorCode === null || r.errorCode === 'not-signed-in');
// A run that ended before Claude Code's first line (its init), having asked the model nothing.
const endedBeforeInit = (r) => !r.initSeen && refusedResume(r);
const SIGN_IN_CODES = new Set(['api-key-in-use', 'sign-in-unknown', 'not-signed-in', 'account']);

// A run of ChatGPT that OpenAI turned away for its sign-in before anything was said or done: it can
// be made again with a renewed token.
const turnedAway = (r) => r.errorCode === 'not-signed-in' && r.reachedModel && !r.stopped
  && !r.text && ![r.actions, r.denials, r.trail].some((list) => list?.length);

// The same after work had begun: that is not made again, and the next prompt gets a new token. Only
// when that one is not taken either is there something to sign in for (ChatGPT.ran).
const ranOut = (r) => r.errorCode === 'not-signed-in' && r.reachedModel && !r.stopped && !turnedAway(r);
const RAN_OUT = 'The ChatGPT sign-in ran out during this turn. The work so far is saved. Send the next prompt to go on.';

const otherSession = () => new ConflabError('session-changed', 'Another session is open now. Check which one it is and try again.');
const closing = () => new ConflabError('closed', 'Conflab is closing.');
const NO_CHANGE = { ok: true, writes: {}, append: [] };
// How long a held Claude that is dropped is waited for before Claude is started again (startRun).
const DISCARD_WAIT_MS = 5000;

// A run that never started (spawn threw): an error result like any other.
const notStarted = (tool = 'claude') => ({
  ok: false, text: '', summary: '', actions: [], denials: [], error: NOT_STARTED[tool], errorCode: null,
  sessionId: null, apiKeySource: null, stopped: false, reachedModel: false,
});
// A run stopped before Claude was given its prompt.
const stoppedAtStart = () => ({ ...notStarted(), error: null, stopped: true });

const TURN_ENDS = new Set(['reply', 'stopped', 'pass', 'takeover']);

// The entry that ended the turn of the prompt numbered `seq`, or null while it has none.
function turnEnd(log, seq) {
  const at = log.findIndex((e) => e.seq === seq && e.kind === 'prompt');
  return at < 0 ? null : log.slice(at + 1).find((e) => TURN_ENDS.has(e.kind)) ?? null;
}

// "Why this changed": the prompt that the reply `reply` answers, or null. entryAt(seq) -> an entry of its log,
// or null. Walked back from the reply: an entry that cannot be read may have been another turn, so it ends there.
const WHY_BACK = 60;
const WHY_CHARS = 4000;
const whyText = (v) => (typeof v !== 'string' ? '' : v.length > WHY_CHARS ? `${v.slice(0, WHY_CHARS)}…` : v);
async function promptOf(reply, entryAt) {
  for (let seq = reply.seq - 1; seq > 0 && reply.seq - seq <= WHY_BACK; seq--) {
    const e = await entryAt(seq);
    if (!e || TURN_ENDS.has(e.kind)) return null;
    if (e.kind === 'prompt') return e.by === reply.by ? e : null;
  }
  return null;
}

// Whether the turn of a finished run (job) has ended in `s` already, while I still hold control in
// its stint: by this run's own earlier try (its push landed, the answer was lost), or from another
// Conflab under my name (its Stop, or an older one's own rule). -> { kind, ownReply } or null.
function endOfRun(job, s) {
  const { run, result } = job;
  if (!Number.isInteger(run.promptSeq)) {
    // Not known which prompt it was (never the case for a run this engine started): as before.
    return rules.hasUnansweredPrompt(s) ? null : { kind: null, ownReply: !result.stopped };
  }
  const end = turnEnd(s.log, run.promptSeq);
  // Only this copy's runs write a reply to its prompt; another Conflab only ever stops it.
  return end ? { kind: end.kind, ownReply: end.kind === 'reply' } : null;
}

async function net(promise) {
  try {
    return await promise;
  } catch (err) {
    if (isOfflineError(err)) throw new ConflabError('offline', known(err.stderr) ?? OFFLINE, { stderr: err.stderr });
    throw err;
  }
}

// As net, but a command that ran out of time is told as a timeout (as codesync tells one), never
// as offline: a start's look.
async function netTimed(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err?.timedOut) throw new ConflabError('timeout', TOO_SLOW, { stderr: err.stderr });
    if (isOfflineError(err)) throw new ConflabError('offline', known(err.stderr) ?? OFFLINE, { stderr: err.stderr });
    throw err;
  }
}

// What a people read of other sessions (refreshPeople, peopleFromLocalRefs) may fail with and
// leave them stale: git failing or timing out (GitError), origin out of reach (the store's
// ConflabError 'offline'), or git not starting at all (Node's spawn error, syscall "spawn git"
// or "spawn"). Those are all that git() and the store functions it calls reject with; anything
// else is a mistake in Conflab and must not pass for "offline".
function isPeopleReadFailure(err) {
  return err instanceof GitError
    || (err instanceof ConflabError && err.code === 'offline')
    || (typeof err?.syscall === 'string' && /^spawn\b/.test(err.syscall));
}

// The origin as the page shows it: owner/repo (or the last two path segments), never a
// user name, password or token; the base name of a local path; '' for none.
export function displayRemote(url) {
  if (url == null) return '';
  const s = String(url).trim();
  if (!s) return '';
  const lastTwo = (p) => p.split('/').filter(Boolean).slice(-2).join('/').replace(/\.git$/i, '');
  const baseName = (p) => p.split(/[\\/]+/).filter(Boolean).pop() ?? '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    if (/^file:/i.test(s)) {
      try { return baseName(decodeURIComponent(new URL(s).pathname)); } catch { return baseName(s); }
    }
    try {
      return lastTwo(new URL(s).pathname);
    } catch {
      const rest = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
      const slash = rest.indexOf('/');
      return slash < 0 ? '' : lastTwo(rest.slice(slash + 1).replace(/[?#].*$/, ''));
    }
  }
  if (/^[A-Za-z]:[\\/]/.test(s)) return baseName(s);          // a Windows drive path
  // scp-like `user@host:path`
  const scp = /^(?:[^@/\\\s]+@)?[^:/\\\s]+:(.*)$/.exec(s);
  if (scp) return lastTwo(scp[1]);
  return baseName(s);
}

// People in join order (as the store sorts them). The colour is the person's project colour
// (spec B19, K8): the same in every session and on every computer, from `colours`
// (Engine.colourMap); null (no colour) for someone not in it. The name is shown cleaned and cut
// as on the Project screen (cleanText, NAME_MAX), the id when nothing is left; ids stay exact.
export function peopleView(snapshot, meId, colours = new Map()) {
  const requesting = new Set(rules.pendingRequests(snapshot).map((r) => r.person));
  return snapshot.people.map((p) => ({
    id: p.id,
    name: (typeof p.name === 'string' && cleanText(p.name, NAME_MAX)) || p.id,
    colour: colours.get(p.id) ?? null,
    isMe: p.id === meId,
    hasControl: p.id === snapshot.state.holder,
    requesting: requesting.has(p.id),
  }));
}

// A log entry as the page gets it. Its trail was written by whoever wrote the entry, so only
// the well-formed items go on; worked out once per entry, as the view is built often.
const cleanTrails = new WeakMap();
// A prompt's `origin` (which copy of Conflab sent it) is only compared here: the page never gets it.
// What a reply cost comes from this computer only (Engine.pageItems), never from the entry.
function itemView(entry) {
  const { origin: _origin, costUsd: _cost, tool, ...plain } = entry;
  if (['prompt', 'reply', 'stopped'].includes(entry.kind)) Object.assign(plain, toolMark(tool));
  if (!('trail' in plain)) return plain;
  if (!cleanTrails.has(entry)) cleanTrails.set(entry, sanitizeTrail(entry.trail));
  const { trail, ...rest } = plain;
  const clean = cleanTrails.get(entry);
  return clean.length ? { ...rest, trail: clean } : rest;
}

// Someone else's live snapshot as this computer may show it, or null. It was written by
// another person, so every field is checked against this computer's own copy of the session:
// the prompt now waiting (`prompt`, sent by the person in control) and the current stint.
// Only the fields listed here are kept.
function watchFrom(snap, prompt, stint) {
  if (!snap || snap.v !== 1 || snap.promptSeq !== prompt.seq || snap.stint !== stint || snap.by !== prompt.by) return null;
  if (typeof snap.at !== 'string' || !ISO_TIME.test(snap.at) || !Number.isFinite(Date.parse(snap.at))) return null;
  if (snap.status !== null && typeof snap.status !== 'string') return null;
  if (!Array.isArray(snap.trail)) return null;
  return {
    promptSeq: prompt.seq, stint, by: prompt.by, at: snap.at,
    status: snap.status ? snap.status.slice(0, LIVE_STATUS_MAX) : null,
    trail: fitTrail(sanitizeTrail(snap.trail), LIVE_CHARS), ...toolMark(snap.tool),
  };
}

// The Decisions list for the page, and what goes along when control is passed. `how` and `shortBefore`
// read the whole log, so they are worked out once for each copy of it.
const goesAlong = new WeakMap();
// What passing control itself adds to what the next AI is told, with a long note: it takes the place of older messages.
const PASS_ROOM = 600;
// For the pull request: what each of the last answers that changed files did. null: none did.
const REVIEW_ANSWERS = 12;
function reviewOf(log) {
  const done = log.filter((e) => e.kind === 'reply' && e.commit && e.files?.length);
  return done.length ? done.slice(-REVIEW_ANSWERS).map((e) => (typeof e.summary === 'string' ? e.summary.slice(0, 1000) : '')) : null;
}
function listView(s) {
  const { inForce, replaced, removed, waiting, changesLeft } = listOf(s);
  if (!goesAlong.has(s.log)) goesAlong.set(s.log, { how: howWeGotHere(s.log) !== '', ...toldInShort(s), leftOut: toldInShort(s, PREAMBLE_LIMIT - PASS_ROOM).leftOut, changed: reviewOf(s.log) });
  const { how, shortBefore, leftOut, changed } = goesAlong.get(s.log);
  return {
    decisions: {
      inForce, replaced, removed, waiting, max: LIMITS.inForce,
      nearlyFull: inForce.length >= LIMITS.nearlyFull, full: inForce.length >= LIMITS.inForce, closed: changesLeft === 0,
    },
    passing: { decisions: inForce.length, how, shortBefore, leftOut },
    changed,
  };
}

export class Engine extends EventEmitter {
  // personal: for tests, stands in for this computer's user and computer name in Claude's runs.
  // gitVersion: for tests, what `git --version` would print here.
  // peopleRefreshMs: at most one people read of other sessions this often (K6); small in tests.
  // monotonic: ms from a clock that never jumps (a changed wall clock does not move it): how old
  // the last sign-in check is, and the timings of a prompt. For tests.
  // chatgpt: the desktop app's ChatGPT sign-in (launch.mjs); null in a terminal. signInTimes: for
  // tests, claudeLogin's times. platform, checker: for tests, another system for ChatGPT and its check.
  // visibilityFetch: for tests, stands in for the web request that asks whether the project is public.
  constructor({
    root, nameOverride = null, claudePath = null, now = () => new Date(), env = process.env, personal, gitVersion = null,
    peopleRefreshMs = 60000, overviewCheck = checkProject, checkAccess = checkWriteAccess, monotonic = () => performance.now(),
    discardWaitMs = DISCARD_WAIT_MS, longGitMs, visibilityFetch, signInMs = SIGN_IN_WAIT_MS, chatgpt = null, signInTimes = {}, platform, checker,
    startShow = (file) => showInFolder(file, { env }),
  } = {}) {
    super();
    this.root = root;
    // How long a start's push and a join's fetch may take (undefined: the store's default, as
    // long as codesync's pushes and fetches).
    this.longGitMs = longGitMs;
    this.nameOverride = nameOverride;
    this.claudePathOption = claudePath;
    this.now = now;
    this.monotonic = monotonic;
    this.discardWaitMs = discardWaitMs;
    this.startShow = startShow;
    this.signInMs = signInMs;
    this.env = env;
    this.personal = personal;
    this.chatgpt = chatgpt;
    this.leftover = null;     // the .git folders the person has to choose about: { text, ask: [{ id, name, keep }] }
    this.moved = [];          // what clearLeftover did, as notes, until a turn says it
    this.gpt = new ChatGPT({ root, login: chatgpt, env, platform, checker, changed: () => { if (!this.closed && this.local) this.emitIfChanged(); } });
    // Claude Code's own sign-in, started by the button: { done, cancel } while it runs, and how it went.
    this.signInTimes = signInTimes;
    this.claudeLogin = null;
    this.claudeSignIn = AT_REST;
    this.gitVersionOption = gitVersion;

    this.joining = null;          // { id, me, at }: a join under way, or one that got no answer (isIn); at: its joinedAt
    this.self = null;             // who I am in this project, and `me` in the open session (activate)
    this.me = null;
    this.copy = null;         // this clone's own copy of Conflab (local.json's `copy`), as its prompts name it
    this.local = null;
    this.remote = '';
    // Whether anyone can read the project (checkPublic); the last answer is in local.json.
    this.visibilityFetch = visibilityFetch;
    this.projectKey = null;       // the project as an invitation names it (invite.mjs)
    this.invite = null;           // the session an invitation asked for, { id, n, looked }, until the page has answered it
    this.invites = 0;
    this.web = null;              // the project's web address, with no sign-in in it; null: on no web host
    this.onDisk = true;           // it is a folder on disk, which nobody is asked about
    this.askVisibility = null;    // checkVisibility for the origin as given, which may have a sign-in in it: only kept here
    this.visibilityAt = null;     // when it last answered, as signInOkAt
    this.visibilityTriedAt = null; // when it was last asked, with an answer or without
    this.visibilityAsked = false; // a check has ended, with an answer or without
    this.visibilityTask = null;   // the check in progress
    this.closing = new AbortController();
    this.reading = null;     // an outside chat being read (readOutside): { sessionId, tool, abort, done }
    this.branch = null;
    this.tidy = { root: [root], home: [os.homedir()] };
    this.sessionIds = [];
    this.active = null;
    this.reviews = [];        // the reviews that are open on a page, a look at one file too: codesync.reviewWork's, and the session's `id`
    this.snapshot = null;
    this.historyVersion = 0;
    this.dataHead = null;
    this.step = null;
    this.asideHere = null;    // the last changes that Set aside put away here for the active session: { sha, at }
    this.moving = null;       // SETTING_ASIDE or BRINGING_BACK while that is done: nothing else can begin
    this.controlTaken = false;
    this.markUnsaved = false; // the mark of controlTaken is not in local.json yet (markTaken)

    this.run = null;          // my Claude run in progress, until its result is saved or kept
    this.runDone = null;      // settles once that run has ended and its save was tried
    this.pending = null;      // a finished run whose save is still to be done
    this.watch = null;        // someone else's running turn, from their live snapshot
    this.liveSeen = null;     // { id, sha, snap, at, failed, fails }: the live snapshot last fetched here, until forgotten
    this.liveOn = true;       // false on a git too old for the live view (found at init): no publish, removal or read
    this.liveEnds = new Map(); // session id -> the end of a turn's live view (endLive) still running, outside the queue

    this.claudePath = null;
    this.claudeError = null;
    this.claudeProblem = null;
    this.claudeMismatch = null; // the problem's `mismatch` (claudeSignInProblem)
    this.problemFrom = null;  // 'find' | 'status' | 'run'
    this.signIn = null;
    // When the last sign-in check passed, by both clocks ({ mono, wall } ms), while it passed; null otherwise.
    this.signInOkAt = null;
    this.signInTask = null;     // the check in progress
    this.signInCheckedAt = null; // when the last one ended, passed or not
    this.signInSlow = false;    // the last one ran out of time (SIGN_IN_WAIT_MS)
    this.signInAbort = null;    // ends the one in progress, Claude's or a prompt's wait for ChatGPT's (stop, close)
    // How often the page came into view again (focused), and that number when the last check started:
    // while they differ a check is owed, and the last one does not count for a prompt.
    this.focuses = 0;
    this.focusesChecked = 0;
    this.focusTimer = null;     // for the rest of SIGN_IN_AGAIN_MS
    this.auth = null;

    // A prompt being sent, from the call until its run has started or the send failed: { text, phase }
    // with phase 'checking', 'sign-in' (waiting for the sign-in check), 'sharing' or 'starting'. Shown on this
    // computer's page only. stopped: Stop was pressed before anything was started for it, as the error
    // it then ends with.
    this.sending = null;
    this.sendsWaiting = 0;    // sends called and not yet ended (a due tick waits for them)
    // Claude started for the prompt being shared, its input held until the push has succeeded
    // (holdStart), until it is handed its run or dropped. Its ending once dropped: heldEnds.
    this.held = null;
    this.heldEnds = new Set();
    // Whether Claude is started while the prompt is shared at all: off for the rest of this
    // program's run once a held Claude ended before it could answer (startRun).
    this.holding = true;
    // How the last prompt sent here went (numbers only, this computer only): see startRun.
    this.timings = null;

    this.offline = false;
    this.error = null;
    this.rounds = 0;
    this.tail = Promise.resolve();
    this.localTail = Promise.resolve();
    this.lastEmitted = null;
    this.rev = 0;             // rises each time the view differs from the last one built
    this.lastBody = null;
    this.titles = new Map();  // session id -> title (or null when unreadable); titles never change
    this.versions = new Map();   // session id -> its session.json's version (null: unknown), as last read
    // The project people list (B19), in memory only: every session's people files.
    this.peopleRefreshMs = peopleRefreshMs;
    this.sessionTips = new Map();   // session id -> data tip, from the last listing
    this.notJoined = null;          // { id, tip }: this folder's session, which I was not in at that data tip (reattach)
    this.peopleOf = new Map();      // session id -> { tip, people: [{ id, name, joinedAt }] }
    this.projectList = [];          // projectPeople(...)
    this.colourMap = new Map();     // person id -> colour
    this.peopleReadAt = null;       // ms (this.now()) when the last read of other sessions ended
    this.unfetched = new Map();     // session id -> data tip: fetched at that tip, still not read
    this.passedOver = new Set();    // session ids left out at the cap, passed over longest ago first
    this.checkAccess = checkAccess; // for tests
    this.canWrite = null;           // may I push to this project? null until known (askAccess, wrote)
    this.accessAskedAt = null;      // when that was last asked, by both clocks
    this.accessAsking = false;
    this.pushes = 0;                // pushes of mine that went through (wrote)
    // The Project screen's picture (B4, B10), in memory only. overviewCheck: for tests.
    this.overviewCheck = overviewCheck;
    this.overview = emptyOverview();
    this.overviewCache = newCache();
    this.overviewTask = null;      // the check in progress, until it ended
    this.overviewWanted = false;   // asked for while my Claude run was going
    this.overviewEndedAt = null;   // ms (this.now()) when the last check ended
    this.overviewFetching = false; // the check's fetch is running
    this.waitingBehindFetch = 0;   // actions queued while that fetch runs (the notice of B10)
    this.timer = null;
    this.liveTimer = null;
    this.closed = false;
    this.tickGen = 0;          // rises each time a tick's body starts: a look older than that is stale
    this.looking = null;       // the tick whose look at the remote is out, until it ended
  }

  // ---- plumbing -------------------------------------------------------------------------

  enqueue(fn) {
    const run = this.tail.then(() => fn());
    this.tail = run.then(() => {}, () => {});
    return run;
  }

  // An action: in the queue, and only ever rejecting with a ConflabError for git failures.
  // counted: an action the person waits for. One queued while a check's fetch runs shows the
  // notice of B10 until it starts; background ones (marking things seen) do not.
  act(fn, { counted = true } = {}) {
    const waits = counted && this.overviewFetching;
    if (waits) {
      this.waitingBehindFetch += 1;
      this.emitIfChanged();
    }
    return this.enqueue(async () => {
      if (waits) this.waitingBehindFetch -= 1;
      try {
        return await fn();
      } catch (err) {
        throw this.asConflab(err);
      } finally {
        if (waits) this.emitIfChanged();
      }
    });
  }

  // Capture before queuing. A join ahead of us can change the destination
  // before the action runs, even when both sessions have the same holder.
  sessionScope() {
    return { sessionId: this.active, stint: this.snapshot?.state.stint };
  }

  checkScope(scope, snap = this.snapshot) {
    if (scope.sessionId !== this.active || scope.stint !== snap?.state.stint) {
      throw new ConflabError('session-changed', 'The session changed, or someone else has control now. Check which session is open and try again.');
    }
  }

  sessionAct(fn, options) {
    const scope = this.sessionScope();
    return this.act(() => {
      this.checkScope(scope);
      return fn(scope);
    }, options);
  }

  asConflab(err) {
    const aside = err?.aside;
    if (err instanceof ConflabError) {
      if (aside && !err.detail?.aside) err.detail = { ...(err.detail ?? {}), aside };
      return err;
    }
    if (err instanceof GitError) return new ConflabError('git', this.shown(err), { stderr: err.stderr, ...(aside && { aside }) });
    return err;
  }

  // `err` of a start whose folder could not be switched back (undoSwitch): its code kept, with a
  // sentence that says where the folder is and how to put it back. The command is given only for
  // a branch name that is safe to paste into a shell (git allows names such as `a$(id)`); `--`
  // keeps it from restoring a file of that name when the branch is gone.
  stillOnBranch(err, id, at) {
    const e = this.asConflab(err);
    const here = `This folder is still on ${store.codeBranch(id)}`;
    const words = !at.branch ? `${here}: switch it back with "git checkout --detach ${at.head} --".`
      : /^[\w./-]+$/.test(at.branch) ? `${here}: switch it back to ${at.branch} with "git checkout ${at.branch} --".`
        : `${here}: switch it back to the branch it was on, ${at.branch}.`;
    if (!(e instanceof ConflabError)) {
      if (e instanceof Error) e.message = `${e.message} ${words}`;
      return e;
    }
    return new ConflabError(e.code, `${e.message} ${words}`, e.detail);
  }

  async dataUpdate(id, mutate, { optimistic = false } = {}) {
    const r = await store.update(this.root, id, mutate, { author: this.me, optimistic });
    if (r.pushed) this.wrote();
    return r;
  }

  // A push of mine went through: I can change this project, whatever was found before.
  wrote() {
    this.pushes += 1;
    this.canWrite = true;
  }

  persist() {
    const p = this.localTail.then(() => saveLocal(this.root, this.local));
    this.localTail = p.catch(() => {});
    return p;
  }

  // An error as the page may show it: no credentials, project path, home folder or key. Of a Git command that failed, what
  // it means (gitWords), never the command; what Git said is for the page's Details (`most`: how much of that).
  shown(err, most = 500) {
    const raw = err instanceof GitError ? gitWords(err) : err instanceof ConflabError ? err.message : String(err?.message ?? err);
    const noCreds = raw.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1')
      .replace(/\b(authorization: *).*/gi, '$1…').replace(/([?&][\w-]*(?:token|key|secret|password|sig|signature)=)[^\s&'"]+/gi, '$1…');
    return maskSecrets(cleanPaths(noCreds, this.tidy)).trim().slice(0, most);
  }

  noteFailure(err) {
    if (err?.code === 'offline') this.offline = true;
    else this.error = this.shown(err);
  }

  setProblem(message, from, mismatch = null) {
    this.claudeProblem = message;
    this.claudeMismatch = mismatch;
    this.problemFrom = message ? from : null;
  }

  emitIfChanged() {
    const v = this.view();
    if (v.rev === this.lastEmitted) return;
    this.lastEmitted = v.rev;
    this.emit('change', v);
  }

  // The session list, with the title and version of every session not seen before. A failure to
  // read them is not an error: those sessions are listed under their id until a later round.
  // Keeps each session's data tip for the project colours (K6).
  async listSessions() {
    const tips = await store.listSessionTips(this.root);
    this.sessionTips = tips;
    const ids = [...tips.keys()];
    const unknown = ids.filter((id) => !this.titles.has(id) || !this.versions.has(id));
    if (unknown.length) {
      try {
        for (const [id, { title, version }] of await store.sessionTitles(this.root, unknown)) {
          this.titles.set(id, title);
          this.versions.set(id, version);
        }
      } catch {
        // offline or a ref that vanished between the two calls: try again next time
      }
    }
    return ids;
  }

  // Whether session `id` is known to be made by a newer Conflab: it is listed, and never opened.
  isNewer(id) {
    return store.isNewer({ version: this.versions.get(id) });
  }

  // The listed session whose code branch this folder is on, or null.
  branchSession() {
    const id = /^conflab\/(.+)$/.exec(this.branch ?? '')?.[1];
    return id && this.sessionIds.includes(id) ? id : null;
  }

  requireSession() {
    if (!this.me) throw new ConflabError('no-session', 'Conflab has not started yet.');
    if (!this.active || !this.snapshot) throw new ConflabError('no-session', 'Start or join a session first.');
    return this.active;
  }

  requireIdle() {
    if (this.run) throw notAllowed(busyRun(this.run.tool));
    if (this.pending) throw notAllowed(WAITING_TO_SAVE);
  }

  // `id` is the session the caller opened and refreshed: the project colours file its people
  // under it, never under the id in session.json, which others write (G5).
  setSnapshot(snap, id) {
    const old = this.snapshot;
    // Log files are append-only in normal use. A replaced data branch can
    // reuse sequence numbers, so invalidate cursors on any prefix change.
    if (old?.session.id !== id || old.log.length > snap.log.length ||
        (old.log !== snap.log && !isDeepStrictEqual(old.log, snap.log.slice(0, old.log.length)))) {
      this.historyVersion++;
    }
    this.snapshot = snap;
    if (typeof snap.session?.title === 'string' && snap.session.title.trim()) this.titles.set(snap.session.id, snap.session.title);
    this.versions.set(id, snap.session?.version ?? null);
    this.dataHead = snap.head;
    this.setPeople(id, snap.head, snap.people);
    if (this.me) for (const alert of alertsBetween(old, snap, this.me.id)) this.emit('alert', alert);
  }

  // ---- the project people list (B19) -----------------------------------------------------

  // The people of session `id` at data tip `tip`. The active session's come from its snapshot
  // (no git work); a person who joined since the last read is in the list at once (K8).
  setPeople(id, tip, people) {
    if (!isValidId(id)) return;
    const prev = this.peopleOf.get(id);
    if (prev && prev.tip === tip) return;
    this.peopleOf.set(id, { tip, people: snapshotPeople(people) });
    this.updateColours();
  }

  updateColours() {
    const sessions = new Map([...this.peopleOf].map(([id, v]) => [id, v.people]));
    this.projectList = projectPeople(sessions, PROJECT_PEOPLE_MAX, this.me);
    this.colourMap = colourMap(this.projectList);
  }

  // On a listing round (K6): sessions no longer listed are dropped; the other sessions whose
  // listed data tip moved are fetched in one fetch and read in one people read, at most once per
  // peopleRefreshMs. At start-up (K7) the data branches were just fetched by sessionTitles, so
  // only the read runs. A failure leaves them stale: it is no error on the page.
  async refreshPeople({ startUp = false } = {}) {
    let changed = false;
    for (const id of [...this.peopleOf.keys()]) {
      if (!this.sessionTips.has(id) && id !== this.active) { this.peopleOf.delete(id); changed = true; }
    }
    for (const [id, tip] of this.unfetched) if (this.sessionTips.get(id) !== tip) this.unfetched.delete(id);
    const stale = this.stalePeople(this.sessionTips);
    const due = startUp || this.peopleReadAt === null || this.now().getTime() - this.peopleReadAt >= this.peopleRefreshMs;
    if (stale.size && due && await this.readPeople(stale, { fetch: !startUp })) changed = true;
    if (changed || startUp) this.updateColours();
  }

  // The sessions of `tips` (id -> data tip) whose people were not read at that tip. The active
  // session's come from its snapshot, never from a read.
  stalePeople(tips) {
    return new Map([...tips].filter(([id, tip]) => id !== this.active && this.peopleOf.get(id)?.tip !== tip));
  }

  // One people read of `stale` (K6), filed in peopleOf; with `fetch`, the data branches of at most
  // PEOPLE_FETCH_MAX of them are fetched first, the rest in later rounds: those passed over come
  // first, in the order they were passed over (the longest waiting first, then the ones the last
  // round left out), so sessions that all keep moving cannot hold any one back for ever. A data
  // tip fetched once and still not read (not a commit, or it never arrives) is not fetched again
  // for that session until it moves (refreshPeople): a branch nobody can read must not cost a fetch
  // every round (G6). Each git call goes through `run` (a check passes its queue step). A failure
  // isPeopleReadFailure accepts (offline, git failing) leaves them stale until the next allowed
  // read; anything else is thrown. Resolves true when any session was read.
  async readPeople(stale, { fetch = false, run = (fn) => fn() } = {}) {
    let read = false;
    try {
      let fetched = [];
      if (fetch) {
        const wanted = new Map([...stale].filter(([id, tip]) => this.unfetched.get(id) !== tip));
        const waiting = [...this.passedOver].filter((id) => wanted.has(id));
        const order = [...waiting, ...[...wanted.keys()].filter((id) => !this.passedOver.has(id))];
        fetched = order.slice(0, PEOPLE_FETCH_MAX).map((id) => [id, wanted.get(id)]);
        this.passedOver = new Set(order.slice(PEOPLE_FETCH_MAX, PEOPLE_FETCH_MAX + UNFETCHED_MAX));
      }
      if (fetched.length) await run(() => store.fetchSessionData(this.root, fetched.map(([id]) => id)));
      const found = await run(() => store.sessionPeople(this.root, stale));
      for (const [id, v] of found) {
        this.peopleOf.set(id, v);
        read = true;
      }
      for (const [id, tip] of fetched) {
        if (found.has(id)) continue;
        this.unfetched.delete(id);
        if (this.unfetched.size >= UNFETCHED_MAX) this.unfetched.delete(this.unfetched.keys().next().value);
        this.unfetched.set(id, tip);
      }
    } catch (err) {
      if (!isPeopleReadFailure(err)) throw err;
    }
    this.peopleReadAt = this.now().getTime();
    return read;
  }

  // Offline at start-up (K7): the colours of the last time this computer was online, from the
  // data refs already here. When that fails too, the active session's people only.
  async peopleFromLocalRefs() {
    try {
      const tips = await store.localSessionTips(this.root);
      for (const [id, v] of await store.sessionPeople(this.root, tips)) this.peopleOf.set(id, v);
      this.peopleReadAt = this.now().getTime();
    } catch (err) {
      // nothing here can be read: the active session's snapshot gives its people
      if (!isPeopleReadFailure(err)) throw err;
    }
    this.updateColours();
  }

  // me: who I am there, when that was just settled. Else as this copy has it for that session.
  activate(id, snap, me = null) {
    if (id !== this.active) this.endReading();
    this.active = id;
    const rec = ensureSessionRecord(this.local, id);
    rec.me = me ?? this.meIn(id);
    if (this.joining?.id === id) this.joining = null;
    this.me = rec.me;
    // A turn of mine here ended before its work was shared, as kept in local.json (markTaken).
    this.controlTaken = !!sessionRecord(this.local, id).taken;
    this.step = null;
    this.asideHere = null;
    this.setSnapshot(snap, id);
    if (!this.sessionIds.includes(id)) this.sessionIds = [...this.sessionIds, id].sort();
  }

  meIn(id) {
    return (this.joining?.id === id ? this.joining.me : sessionRecord(this.local, id).me) ?? this.self;
  }

  // optimistic: the update starts from the data worktree as this action just fetched it; a push
  // refused because someone else pushed first fetches and runs `mutate` again (store.update).
  async change(mutate, { optimistic = false } = {}) {
    const r = await this.dataUpdate(this.active, mutate, { optimistic });
    this.setSnapshot(r.snapshot, this.active);
    if (!r.ok) throw refused(r.reason);
    return r.snapshot;
  }

  // controlTaken, set for turn `stint` of session `id`, and kept in local.json (the session's
  // `taken`): after a restart the uncommitted files are still known as that turn's (activate).
  // Resolves once local.json has it. Where a turn of mine is ended here before its work was
  // shared, this is awaited before the turn is ended in the shared log, so a crash between the
  // two never loses it. A failed write rejects with MARK_NOT_SAVED: the mark holds in memory, and
  // each tick tries the write again and shows that error until it is written (tickBody).
  markTaken(id, stint) {
    this.controlTaken = true;
    const rec = ensureSessionRecord(this.local, id);
    if (rec.taken?.stint === stint && !this.markUnsaved) return Promise.resolve();
    rec.taken = { stint };
    return this.saveMark();
  }

  saveMark() {
    this.markUnsaved = true;
    const write = this.persist().then(
      () => { this.markUnsaved = false; },
      () => { throw new ConflabError('not-saved', MARK_NOT_SAVED); });
    write.catch(() => {});
    return write;
  }

  // Nothing of that turn is left here: the folder is in step, or it was set aside.
  clearTaken() {
    this.controlTaken = false;
    // No mark is left to write: no more tries of the write, and no bar about it (markTaken).
    if (this.markUnsaved) {
      this.markUnsaved = false;
      if (this.error === MARK_NOT_SAVED) this.error = null;
    }
    const rec = this.active ? sessionRecord(this.local, this.active) : null;
    if (!rec?.taken) return;
    delete rec.taken;
    this.persist().catch(() => {});
  }

  // An unrecognized commit is private until the holder explicitly shares it.
  settleStep(status) {
    const st = status.reason === 'ahead' ? { ...status, reason: 'local-commits', ahead: true } : status;
    if (st.inStep && this.controlTaken && !this.run && !this.pending) this.clearTaken();
    this.step = st;
    return st;
  }

  async stepNow() {
    const { head, branch } = await codesync.herePoint(this.root);
    return this.settleStep(await codesync.stepStatus(this.root, this.active, this.snapshot.state.codeCommit, { head, branch }));
  }

  // This computer cannot bring this folder to the session's code (names.mjs): the sentence, or ''.
  namesText(step) {
    const branch = store.codeBranch(this.active);
    return step.clash ? clashText(step.clash, branch) : step.tooLong ? tooLongText(step.tooLong, branch) : '';
  }

  requireClean(step) {
    if (step.inStep && !this.controlTaken) return;
    this.emitIfChanged();
    if (this.namesText(step)) throw notAllowed(this.namesText(step));
    if (step.reason === 'local-changes' && !this.controlTaken) {
      throw notAllowed(`This folder has changes that are not shared yet (${codesync.nameList(step.files)}). Share them, keep them on this computer or set them aside first.`);
    }
    throw notAllowed(NOT_IN_STEP);
  }

  // ---- which AI -------------------------------------------------------------------------

  // Whose prompts run here is this person's own choice, from local.json: nothing in a session's
  // shared data changes it. What the choice decides for a prompt is in the methods here, and
  // spawnTool: whether it can be sent, how it runs. It is read once per prompt, as the prompt is
  // held or handed over (the queue keeps the choice from changing in between).
  get tool() { return toolOf(this.local?.tool); }

  // How a prompt sent now would run.
  how() {
    return this.tool === 'chatgpt'
      ? { tool: 'chatgpt', model: this.gptModel(), pay: null }
      : { tool: 'claude', model: this.local.model, pay: this.local.claudePay };
  }

  // Before a run: -> the problem to show, or null. `phase`: of the prompt that waits, while it waits for
  // a sign-in check. Stop and close() end that wait by signInAbort, and then it rejects. A prompt for
  // ChatGPT never waits for Claude's check.
  async aiReady(phase) {
    if (this.tool !== 'chatgpt') return this.claudeReady(phase);
    const abort = new AbortController();
    this.signInAbort = abort;
    phase('sign-in');
    try {
      return await this.gpt.ready(abort.signal);
    } finally {
      if (this.signInAbort === abort) this.signInAbort = null;
      phase('checking');
    }
  }

  // The chosen model of ChatGPT, while Codex still lists it.
  gptModel() {
    const { chatgptModel: id = null } = this.local ?? {};
    return !this.gpt.models.length || this.gpt.models.some((m) => m.id === id) ? id : null;
  }

  // Chooses the AI for my next prompts, kept in local.json only. Never during a turn of mine: a
  // prompt runs as it was chosen when it was sent. The one already chosen means "look again": for the
  // program and the sign-in, also during a turn.
  setTool(tool) {
    return this.act(async () => {
      if (!this.local) throw new ConflabError('no-session', 'Conflab has not started yet.');
      if (!TOOLS.includes(tool)) throw new ConflabError('bad-input', 'Choose Claude or ChatGPT.');
      if (tool === this.tool) {
        if (tool === 'chatgpt') this.gpt.look();
        else await (this.claudePath ? this.checkSignIn() : this.locateClaude());
        this.emitIfChanged();
        return this.view();
      }
      this.requireIdle();
      // On Windows it can be chosen before this computer was checked: the page then offers the check.
      const { offered, why, check } = this.gpt.view();
      if (tool === 'chatgpt' && !offered && !check) throw notAllowed(why);
      const before = this.local.tool;
      this.local.tool = tool;
      try {
        await this.persist();
      } catch (err) {
        this.local.tool = before;
        throw err;
      }
      if (tool === 'chatgpt') {
        this.signInAbort?.abort(new ConflabError('stopped', 'Claude Code is not asked any more.'));
        this.gpt.look();
      } else await this.claudeReady();
      this.emitIfChanged();
      return this.view();
    });
  }

  // Opens the sign-in of an AI in the person's browser; how it goes is in the view.
  startSignIn(tool, account = null) {
    return this.act(async () => {
      if (!this.local) throw new ConflabError('no-session', 'Conflab has not started yet.');
      if (!TOOLS.includes(tool)) throw new ConflabError('bad-input', 'Choose Claude or ChatGPT.');
      if (tool === 'chatgpt') {
        const { offered, why } = this.gpt.view();
        if (!offered) throw notAllowed(why);
        this.gpt.start(account);
      } else await this.startClaudeSignIn();
      this.emitIfChanged();
      return this.view();
    });
  }

  // Checks whether Windows keeps ChatGPT inside a project on this computer. How it goes is in the view.
  checkForChatGPT() {
    return this.act(async () => {
      if (!this.gpt.windows) throw notAllowed('Only a Windows computer has to be checked for ChatGPT.');
      this.gpt.checkHere();
      this.emitIfChanged();
      return this.view();
    });
  }

  // At once, not in the queue: the end of the sign-in then changes the view.
  cancelSignIn(tool) {
    if (tool === 'chatgpt') this.gpt.cancel();
    else if (tool === 'claude') this.claudeLogin?.cancel();
    return this.view();
  }

  // ChatGPT only: Conflab has no Claude sign-in to give up.
  signOut(account = null) {
    return this.act(async () => {
      if (!this.gpt.login) throw notAllowed(this.gpt.view().why);
      this.requireIdle();
      if (this.reading?.tool === 'chatgpt') await this.endReading();
      await this.gpt.signOut(account);
      this.emitIfChanged();
      return this.view();
    });
  }

  // The person has read that a sign-out was not confirmed.
  signOutNoteSeen() {
    this.gpt.signOutNote = null;
    this.emitIfChanged();
    return this.view();
  }

  // The person has read OpenAI's one-time notice.
  firstTimeSeen() {
    this.gpt.firstTime = false;
    this.emitIfChanged();
    return this.view();
  }

  async startClaudeSignIn() {
    if (this.claudeLogin || this.closed) return;
    if (!this.claudePath) {
      await this.locateClaude();
      if (!this.claudePath) throw this.claudeError;
      if (this.signInOkAt !== null) return;     // signed in already
    }
    const pay = this.local.claudePay;
    const show = (state, text = null) => {
      this.claudeSignIn = { state, text };
      if (!this.closed) this.emitIfChanged();
    };
    const login = claudeLogin({
      claudePath: this.claudePath, root: this.root, env: this.env, pay, onSlow: () => show('slow', SIGN_IN_SLOW), ...this.signInTimes,
    });
    this.claudeLogin = login;
    show('waiting');
    login.done.then((outcome) => this.enqueue(async () => {
      this.claudeLogin = null;
      if (this.closed) return;
      if (outcome === 'signed-in') {
        if (this.problemFrom === 'run') this.setProblem(null, null);
        await this.signInTask?.catch(() => {});   // one begun before the sign-in was done does not know of it
        await this.checkSignIn();
      }
      if (outcome === 'signed-in' || this.signInOkAt !== null) show('idle');
      else if (outcome === 'cancelled') show('cancelled');
      else show('failed', outcome === 'timed-out' ? SIGN_IN_TOO_LONG : SIGN_IN_FAILED);
    })).catch(() => {});
  }

  aiView() {
    const { tool } = this;
    return {
      tool,
      // A turn ended from another Conflab keeps no prompt from being sent.
      problem: tool === 'chatgpt' ? this.gpt.problem() : this.problemFrom === 'elsewhere' ? null : this.claudeProblem,
      claude: {
        found: this.claudePath ? true : this.claudeError ? false : null,
        ready: !!this.claudePath && this.signInOkAt !== null,
        signIn: { ...this.claudeSignIn },
      },
      chatgpt: this.gpt.view(),
    };
  }

  // ---- Claude Code and its sign-in ------------------------------------------------------

  async locateClaude() {
    try {
      const env = this.claudePathOption ? { ...this.env, CONFLAB_CLAUDE: this.claudePathOption } : this.env;
      this.claudePath = await findClaude({ env });
      this.claudeError = null;
      if (this.problemFrom === 'find') this.setProblem(null, null);
    } catch (err) {
      if (!(err instanceof ConflabError)) throw err;
      this.claudePath = null;
      this.claudeError = err;
      this.setProblem(err.message, 'find');
      return undefined;
    }
    return this.checkSignIn();
  }

  // Shown on this person's page only; nothing from it goes to the data branch or a log line.
  // A call while one is in progress waits for the same answer. Rejects only when Stop or close()
  // ended it: then nothing was found out.
  checkSignIn({ after = 0 } = {}) {
    this.signInTask ??= (async () => {
      const abort = new AbortController();
      this.signInAbort = abort;
      if (after) await new Promise((resolve) => { setTimeout(resolve, after); });
      const before = JSON.stringify(this.signIn);
      const known = this.focusesChecked;
      this.focusesChecked = this.focuses;
      try {
        await this.readSignIn(abort);
      } catch (err) {
        this.focusesChecked = known;
        this.signInCheckedAt = this.bothClocks();
        throw err;
      }
      const problem = this.signInSlow ? { text: noAnswer(this.signInMs), mismatch: null }
        : claudeSignInProblem(this.signIn, this.local.claudePay, hasEnvKey(this.env));
      this.signInCheckedAt = this.bothClocks();
      // Only a check that passed is ever taken as fresh (signInFresh).
      this.signInOkAt = problem ? null : this.signInCheckedAt;
      // What a run met stays told while the sign-in is as it was after it: Claude Code calls itself
      // signed in with a login that is refused, or an account without credit, too.
      const changed = before !== JSON.stringify(this.signIn);
      if (problem) this.setProblem(problem.text, 'status', problem.mismatch);
      else {
        if (this.problemFrom === 'status' || (this.problemFrom === 'run' && changed)) this.setProblem(null, null);
        this.claudeLogin?.cancel();     // signed in another way, in a terminal
      }
      return problem?.text ?? null;
    })().finally(() => {
      this.signInTask = null;
      this.checkClaudeAgain();
    });
    return this.signInTask;
  }

  // Stop, for a prompt of which nothing was started or shared yet.
  stopSending(target) {
    const { sending } = this;
    if (target && sending.session && target.sessionId !== sending.session) {
      throw new ConflabError('session-changed', 'A different session is starting. Check the active session and try again.');
    }
    sending.stopped = new ConflabError('stopped', 'Stopped. Your prompt was not sent.');
    // In another phase the check in progress is not this prompt's.
    if (sending.phase === 'sign-in') this.signInAbort?.abort(sending.stopped);
    return this.view();
  }

  // Whether a new session waits for the sign-in check of its first prompt: its page is not there yet.
  startWaits() {
    return this.sending?.phase === 'sign-in' && !!this.sending.session && this.sending.session !== this.active;
  }

  // Stop in the form that starts a session, while it waits like that: no session is started then.
  stopStart() {
    return this.startWaits() ? this.stopSending(null) : this.view();
  }

  // The page is in view again: the person may have signed in another way in a terminal, or been
  // given the right to push. In the background; what is found out reaches the page as a change.
  focused() {
    this.focuses += 1;
    this.checkClaudeAgain();
    if (this.tool === 'chatgpt') this.gpt.again();
    if (this.canWrite === false && !this.accessAsking && !this.within(this.accessAskedAt, ACCESS_AGAIN_MS)) this.askAccess();
  }

  // Claude Code's sign-in, checked again without waiting for a prompt; a prompt sent meanwhile waits
  // for it (claudeReady). One at a time, never soon after another, never beside a run or a send of
  // mine, and never for someone whose prompts go to ChatGPT. What cannot be checked now
  // stays owed, one check for all of it: this is called again when the run, the send, the check in
  // progress or the time since the last one is over.
  checkClaudeAgain() {
    if (this.closed || this.tool !== 'claude' || !this.claudePath || this.focusesChecked === this.focuses) return;
    if (this.run || this.held || this.sending || this.signInTask) return;
    const at = this.signInCheckedAt;
    if (at && this.within(at, SIGN_IN_AGAIN_MS)) {
      const age = Math.max(this.monotonic() - at.mono, this.now().getTime() - at.wall);
      this.focusTimer ??= setTimeout(() => {
        this.focusTimer = null;
        this.checkClaudeAgain();
      }, Math.max(SIGN_IN_AGAIN_MS - age, 10));
      this.focusTimer.unref();
      return;
    }
    this.checkSignIn({ after: FOCUS_TOGETHER_MS }).then(() => { if (!this.closed) this.emitIfChanged(); }, () => {});
  }

  // Rejects only when it was ended by Stop or close(); what was known then stays known.
  async readSignIn(abort = new AbortController()) {
    this.signInAbort = abort;
    if (this.closed) abort.abort(closing());
    abort.signal.throwIfAborted();
    this.signInSlow = false;
    try {
      this.signIn = await signInStatus({
        claudePath: this.claudePath, env: this.env, cwd: this.root, timeoutMs: this.signInMs, signal: abort.signal,
      });
    } catch (err) {
      if (abort.signal.aborted) throw abort.signal.reason;
      this.signIn = null;
      this.signInSlow = err?.detail?.timedOut === true;
    } finally {
      if (this.signInAbort === abort) this.signInAbort = null;
    }
  }

  // The last sign-in check passed less than SIGN_IN_FRESH_MS ago by both clocks: the monotonic one
  // (a wall clock that is changed does not move it) and the wall clock (the monotonic one may stand
  // still while the computer sleeps).
  signInFresh() {
    if (this.signInOkAt === null) return false;
    return this.within(this.signInOkAt, SIGN_IN_FRESH_MS);
  }

  bothClocks() {
    return { mono: this.monotonic(), wall: this.now().getTime() };
  }

  within(at, ms) {
    const ages = [this.monotonic() - at.mono, this.now().getTime() - at.wall];
    return ages.every((age) => age >= 0 && age < ms);
  }

  // ---- public projects ------------------------------------------------------------------

  // Asks once whether anyone can read the project; a call while it is asked waits for the same
  // answer. Never rejects. No answer changes nothing: what is known stays known.
  checkPublic() {
    this.visibilityTask ??= (async () => {
      const is = await this.askVisibility({ fetch: this.visibilityFetch, signal: this.closing.signal });
      this.visibilityTask = null;
      if (this.closed) return;
      this.visibilityAsked = true;
      this.visibilityTriedAt = this.bothClocks();
      if (is !== 'unknown') {
        this.visibilityAt = this.bothClocks();
        const v = this.local.visibility;
        if (v.last !== is) {
          // Told already, unless it was not public at the last answer.
          this.local.visibility = { of: v.of, last: is, accepted: false, told: is === 'public' && v.last === null };
          this.persist().catch(() => {});   // written with the next change, or found out again
        }
      }
      this.emitIfChanged();
    })();
    return this.visibilityTask;
  }

  // Before a session is started or joined: an answer that is not old. One that never came is asked
  // for again.
  async freshVisibility() {
    if (this.web && !(this.visibilityAt && this.within(this.visibilityAt, VISIBILITY_FRESH_MS))) await this.checkPublic();
  }

  // Before something of mine goes out in an open session. A host that gives no answer is not waited for each time.
  async requirePublicOk() {
    if (this.web && !(this.visibilityTriedAt && this.within(this.visibilityTriedAt, VISIBILITY_FRESH_MS))) await this.checkPublic();
    this.requirePublicAccepted();
  }

  requirePublicAccepted() {
    // close() cut the check off: a start or join does not go on without its answer.
    if (this.web && this.closed) throw new ConflabError('closed', 'Conflab is closing.');
    const { last, accepted } = this.local.visibility;
    if (this.web && last === 'public' && !accepted) throw new ConflabError('public-project', PUBLIC_PROJECT);
  }

  // The person accepts that anyone can read what is written here. Only for a project known to be
  // public: otherwise there is nothing to accept, now or later.
  acceptPublic() {
    return this.answerPublic('accepted');
  }

  // The person has seen that the project turned public.
  publicTold() {
    return this.answerPublic('told');
  }

  // The person has read the notice about working with others (the page's trust notice).
  trustTold() {
    return this.act(async () => {
      if (!this.local) throw new ConflabError('no-session', 'Conflab has not started yet.');
      this.local.trustTold = true;
      await this.persist();
      this.emitIfChanged();
      return this.view();
    });
  }

  answerPublic(what) {
    return this.act(async () => {
      if (!this.local) throw new ConflabError('no-session', 'Conflab has not started yet.');
      if (this.web && this.local.visibility.last === 'public') {
        this.local.visibility[what] = true;
        await this.persist();
        this.emitIfChanged();
      }
      return this.view();
    });
  }

  visibilityView() {
    const { last = null, accepted = false, told = false } = this.local?.visibility ?? {};
    const isPublic = last === 'public';
    return {
      state: this.web ? last ?? (this.visibilityAsked ? 'unknown' : 'checking') : this.onDisk ? 'private' : 'unknown',
      accepted, turnedPublic: isPublic && !told,
    };
  }

  // Conflab's own git work with what ChatGPT did runs no hook of the project: one can start files that
  // ChatGPT wrote (contain.mjs). Claude's turns, and what a person starts, keep them.
  quietly(tool, work) {
    return tool === 'chatgpt' ? withoutHooks(this.root, work) : work();
  }

  // ChatGPT's last prompt here was not looked through (contain.mjs): Conflab was killed, or something
  // could not be moved. Done again; until it works, git does not go into the project.
  async clearLeftover() {
    const { note, own, left, ask } = await finishLeftover(this.root);
    this.leftover = ask.length ? { text: this.shown(left), ask } : null;
    const result = this.pending?.result;
    if (result && note && !result.stopped) result.text = [result.text, note].filter(Boolean).join('\n\n');
    if (result && !left) Object.assign(result, result.beforeHeld, own ? { own } : {});
    if (note && (!result || result.stopped)) this.moved = [...this.moved, { k: 'note', text: note }];
    if (left) throw new ConflabError('folder-held', left);
  }

  // The person's answer about one .git of `leftover`: theirs, and it stays, or it is moved out.
  answerLeftover(id, theirs) {
    return this.act(async () => {
      if (typeof id !== 'string' || typeof theirs !== 'boolean') throw new ConflabError('bad-input', 'Choose what to do with that folder.');
      this.requireIdle();
      await answerLeftover(this.root, id, theirs);
      await this.tickBody();
      return this.view();
    });
  }

  // The notes above for the turn that is being ended as stopped, once.
  takeMoved() {
    return this.moved.splice(0);
  }

  // Before a run: Claude Code found, and signed in the way the person pays (checked again unless the
  // last check is fresh, none is in progress, and the page did not come into view again since it
  // started). -> the problem to show, or null; with no Claude Code found, claudePath stays null.
  // `phase`: of the prompt that waits, while it waits for a check. Rejects as checkSignIn does.
  async claudeReady(phase = () => {}) {
    if (!this.claudePath) {
      const found = await this.locateClaude();
      if (!this.claudePath || (this.focusesChecked === this.focuses && !this.signInTask)) return found ?? null;
    }
    for (;;) {
      if (!this.signInTask && this.focusesChecked === this.focuses && this.signInFresh()) return null;
      phase('sign-in');
      const problem = await this.checkSignIn();
      // One that ran out of time is not made again at once: the prompt would only wait as long again.
      if (this.focusesChecked === this.focuses || (problem && this.signInSlow)) {
        phase('checking');
        return problem;
      }
    }
  }

  // ---- actions --------------------------------------------------------------------------

  init() {
    return this.act(async () => {
      const url = await originUrl(this.root);
      if (url === null) {
        const links = (await git(this.root, ['remote'], { allowFail: true })).stdout.split('\n').filter(Boolean);
        throw new ConflabError('no-remote', links.length
          ? `Conflab looks for the link to GitHub under the name "origin", and here ${links.length === 1
            ? `it is called "${links[0]}". Run "git remote rename ${links[0]} origin" in this folder`
            : `there are ${links.length} with other names: ${links.slice(0, 3).map((n) => `"${n}"`).join(', ')}. Run "git remote -v" in this folder to see where each one goes, and give the right one that name: "git remote rename <name> origin"`}, then open it here again.`
          : NOT_ON_GITHUB);
      }
      this.remote = displayRemote(url);
      this.tidy = { root: [this.root, ...[await fsp.realpath(this.root).catch(() => null)].filter(Boolean)], home: [os.homedir()] };
      this.self = await resolveIdentity(this.root, this.nameOverride);
      this.me = this.self;
      this.canCommit = await codesync.canCommit(this.root);
      this.local = await loadLocal(this.root);
      this.copy = this.local.copy;
      this.web = webAddress(url);
      this.projectKey = projectKey(url);
      this.onDisk = isOnDisk(url);
      this.askVisibility = (options) => checkVisibility(url, options);
      // The host is part of it: a project of the same name elsewhere is another project.
      const of = this.web?.replace(/^https?:\/\//, '').replace(/\.git$/i, '') ?? this.remote;
      if (this.local.visibility.of !== of) this.local.visibility = { of, last: null, accepted: false, told: false };
      // Kept out of the project: Conflab opens all the same and says why, and the ticks do the rest once
      // git may go in.
      let kept = false;
      if (await unfinished(this.root)) {
        await this.clearLeftover().catch((err) => {
          if (err?.code !== 'folder-held') throw err;
          kept = true;
          this.noteFailure(err);
        });
      }
      if (!kept) {
        await this.finishClearing().catch((err) => {
          this.error = `Your files from before the last start or join could not be put back yet. Conflab tries again when it is opened the next time. ${this.shown(err)}`.slice(0, 500);
        });
      }
      this.branch = await currentBranch(this.root);
      // What the live view of an earlier run of Conflab left here: nothing uses it now.
      await liveRefs.forgetAll(this.root);
      const version = this.gitVersionOption
        ?? (await git(this.root, ['--version'], { allowFail: true }).catch(() => null))?.stdout;
      this.liveOn = liveRefs.liveWorksWith(version);
      try {
        this.sessionIds = await this.listSessions();
        this.offline = false;
        if (!kept) await this.refreshPeople({ startUp: true });
      } catch (err) {
        if (err?.code !== 'offline') throw err;
        this.offline = true;
        if (!kept) await this.peopleFromLocalRefs();
      }
      if (!kept) await this.reattach();
      // ChatGPT: startPolling
      if (this.tool === 'claude') await this.locateClaude().catch((err) => { if (!this.closed) throw err; });
      this.emitIfChanged();
      return this.view();
    });
  }

  // On conflab/<id> of a listed session: make it the active one. One made by a newer Conflab is
  // left alone (viewBody says why), so that Conflab still opens. Attaching makes a private worktree
  // and a branch, so a number the listing could not read is read first.
  // One I am not in is left alone too: a join that failed may have switched the folder (joinSession).
  // It is not fetched again until its data moves, as the push may have arrived all the same.
  async reattach() {
    const id = this.branchSession();
    if (!id) return;
    if (!Number.isInteger(this.versions.get(id))) {
      await store.fetchSessionData(this.root, [id]);
      this.versions.set(id, await store.fetchedVersion(this.root, id));
    }
    if (this.isNewer(id)) return;
    const tip = this.sessionTips.get(id);
    if (tip && this.notJoined?.id === id && this.notJoined.tip === tip) return;
    const snap = await store.attach(this.root, id);
    if (!this.isIn(id, snap)) {
      this.notJoined = { id, tip };
      return;
    }
    this.activate(id, snap);
    await this.persist();
  }

  // Whether I am in session `id`: this copy has joined it, and I am in its list of people. My name alone is
  // not enough, as someone else can have it: a join asks (joinSession). `joining`: a join that has asked, whose
  // push may have arrived though no answer came: then the one there is the one that push wrote.
  isIn(id, snap) {
    const at = this.joining?.id === id ? this.joining.at : null;
    if (!Object.hasOwn(this.local.sessions, id) && this.joining?.id !== id) return false;
    return snap.people.some((p) => p.id === this.meIn(id).id && (at === null || p.joinedAt === at));
  }

  // Before a session is started or joined: git can save work here. Asked again only while it cannot.
  async requireIdentity() {
    this.canCommit ||= await codesync.canCommit(this.root);
    if (!this.canCommit) throw new ConflabError('no-identity', NO_IDENTITY);
  }

  // What a start or a join reads of the folder first: `reads` all at once, with a plain word for an empty project.
  async readFolder(...reads) {
    try {
      return await Promise.all(reads);
    } catch (err) {
      if (await codesync.isEmpty(this.root)) throw new ConflabError('no-commits', NO_COMMITS);
      throw err;
    }
  }

  // Starts a session named `title` at this folder's commit, with `prompt` (optional) as its first
  // prompt: one look at the remote, one push, and Claude started while it is pushed. A start with a
  // prompt is a send like sendPrompt's (`sending`, ticks wait for it), shown in the new session
  // only. -> the view; with a prompt that could not be shared (Claude Code not found, not signed in
  // the way the person pays), the session is started without it and the view has
  // `firstPrompt: { ok: false, code, message }`, which the server gives the page beside the view.
  // `share`: the commit up to which the person agreed to share work that was on this computer only.
  // `mine`: the list of the person's own files (`own.id` of a 'dirty' refusal) that they agreed to leave out of it.
  startSession(title, prompt, { share = null, mine = null } = {}) {
    if (prompt == null) return this.act(() => this.begin(title, null, share, mine));
    const text = typeof prompt === 'string' ? prompt.trim() : '';
    if (!text || text.length > PROMPT_MAX) return this.act(() => this.begin(title, { refused: badPrompt() }, share, mine));
    const t = typeof title === 'string' ? title.trim() : '';
    return this.sendWith(text, slugify(t, 'session'), (sending, clock) => this.begin(title, { text, sending, clock }, share, mine));
  }

  // Runs a start or a join. own: { mine (see startSession), head, branch, cleared (codesync.clearFolder, once it was done),
  // open (the session is) }. When it fails before the session is open, the person's files are as they were before; or,
  // with the folder on the session's branch now, they stay as the person agreed to, and the message says where.
  // -> the view, with the names of the files that are kept on this computer now (`kept`), if any.
  async withOwnFiles(mine, run) {
    const own = { mine, head: null, branch: null, cleared: null, open: false };
    try {
      const view = await run(own);
      await own.cleared?.done().catch(() => {});   // seen again, and dropped, at the next start of Conflab
      return own.cleared?.kept.length ? { ...view, kept: own.cleared.kept } : view;
    } catch (err) {
      if (!own.cleared || own.open) throw err;
      const back = await this.asItWas(own).then((is) => is && own.cleared.undo().then(() => true)).catch(() => false);
      if (back) throw err;
      await own.cleared.done().catch(() => {});
      const { stderr, technical } = err?.detail ?? {};
      throw new ConflabError(err instanceof ConflabError ? err.code : 'git', `${codesync.whereTheyAre(own.cleared)} ${this.shown(err)}`,
        { technical: technical || stderr || err?.stderr || this.shown(err) });
    }
  }

  async asItWas({ head, branch }) {
    return await headSha(this.root) === head && await currentBranch(this.root) === branch;
  }

  // A start or join that ended with Conflab itself, after it had put the person's files away: they are put back.
  async finishClearing() {
    const note = await codesync.notCleared(this.root);
    if (!note) return;
    if (!Object.hasOwn(this.local.sessions, note.id) && await this.asItWas(note)) {
      await codesync.undoClearing(this.root, note, nameForFile(this.me.name));
      return;
    }
    const aside = await codesync.latestAside(this.root, note.id);
    await codesync.clearingTold(this.root);
    if (Object.hasOwn(this.local.sessions, note.id)) return;   // the session has "Bring my changes back"
    this.error = `Conflab was closed while it opened the session "${note.id}". ${codesync.whereTheyAre({ away: !!aside && aside.sha !== note.last, kept: note.kept })}`.slice(0, 500);
  }

  // Before a session is started or joined: the person's own files here (`entries`: codesync.changedEntries) are theirs to
  // decide about. then: 'starting' or 'joining'. -> whether there are any, which they agreed to leave out of it.
  async askOwnFiles(own, head, branch, entries, then) {
    Object.assign(own, { head, branch });
    if (!entries.length) return false;
    if (this.controlTaken) throw new ConflabError('dirty', ENDED_WORK_HERE);
    if (this.active && branch === store.codeBranch(this.active)) throw new ConflabError('dirty', NOT_SHARED_YET(then));
    const half = await codesync.halfDone(this.root, entries, then === 'joining' ? 'join again' : 'start again');
    if (half) throw new ConflabError('dirty', half);
    const files = await codesync.ownFiles(this.root, head, entries, KEEP_MAX);
    if (own.mine !== files.id) throw new ConflabError('dirty', ownText(files), { own: files });
    return true;
  }

  async clearFolder(own, id, entries) {
    own.cleared = await codesync.clearFolder(this.root, id, this.now(), entries, { head: own.head, branch: own.branch, who: nameForFile(this.me.name), most: KEEP_MAX });
  }

  begin(title, first, share = null, mine = null) {
    return this.withOwnFiles(mine, (own) => this.beginWith(title, first, share, own));
  }

  // The body of startSession, in the queue. `first`: null, or the first prompt ({ text, sending,
  // clock }), or one refused already ({ refused }).
  async beginWith(title, first, share, own) {
    if (!this.me) throw new ConflabError('no-session', 'Conflab has not started yet.');
    const t = typeof title === 'string' ? title.trim() : '';
    if (!t || t.length > TITLE_MAX) throw new ConflabError('bad-input', 'Give the session a name of up to 200 characters.');
    this.requireIdle();
    await this.requireIdentity();
    const id = slugify(t, 'session');
    const me = this.self;   // not `this.me`: in the open session I may have another name
    const { text = null, sending = null, clock = null } = first ?? {};
    if (clock) clock.queued = this.monotonic();
    const phase = this.phaser(sending);
    let refusal = first?.refused ?? null;
    // 1. One look at the remote for both branches (D2). Meanwhile the first data commit is made in
    // the private worktree, where nothing shows (D4), and Claude Code's sign-in is checked: the first
    // prompt goes into that commit once the check has passed (D5). Whatever would refuse it after a
    // start and a send refuses it here: the session is then started without it.
    // The folder's changes are read beside where it is (two git processes at once): `git checkout -b`
    // would carry such files into the new session, and its first turn would share them.
    // Whether the project is public is asked beside them, and refuses the start before anything is
    // written or Claude is started.
    const [found, at, unshared] = await this.readFolder(
      codesync.changedEntries(this.root), codesync.startPoint(this.root, id), codesync.unshared(this.root), this.freshVisibility(),
    );
    this.requirePublicAccepted();
    const clash = await codesync.clashAt(this.root, at.head);
    if (clash) throw new ConflabError('names', clashStartText(clash));
    const changes = await codesync.lookAgain(this.root, at.head, found);
    const mine = await this.askOwnFiles(own, at.head, at.branch, changes, 'starting');
    if (this.active && at.branch === store.codeBranch(this.active) && at.head !== this.snapshot.state.codeCommit) {
      throw new ConflabError('dirty', NOT_SHARED_YET('starting'));
    }
    // Work that only this computer has goes out with the session, and all of its history: only once they said so.
    if (unshared && share !== at.head) throw new ConflabError('unshared', UNSHARED, { unshared: { ...unshared, head: at.head } });
    // A data branch or folder of this name here (a session I am in, or a start that failed):
    // nothing of it is touched until the look has said that the name is free; only then is it a
    // leftover, cleared away by prepareSession. Without one (the common case) the two run at once.
    const local = !!at.localData || await store.hasDataFolder(this.root, id, { gitDir: at.gitDir });
    const refs = [`refs/heads/${store.codeBranch(id)}`, `refs/heads/${store.dataBranch(id)}`];
    const look = netTimed(liveRefs.remoteShas(this.root, refs, { timeoutMs: 60000 }));
    // What the look says: null when the name is free here, else why the start cannot go on (the
    // name taken, offline, a timeout).
    const says = look.then((shas) => codesync.nameTaken(id, {
      head: at.head, remoteCode: shas.get(refs[0]) ?? null, remoteData: shas.get(refs[1]) ?? null, localCode: at.localCode,
    }), (err) => err);
    const ready = text ? settle(this.aiReady(phase)) : null;
    // A look that refuses the start ends it at once: the check is not waited for, and its answer
    // is not used here.
    const lookRefused = says.then((why) => (why ? LOOK_FAILED : new Promise(() => {})));
    // Whether the first prompt may go to Claude: null, or why not (LOOK_FAILED: the look refused
    // the start first).
    const verdict = text ? (async () => {
      const ok = await Promise.race([ready, lookRefused]);
      if (ok === LOOK_FAILED) return LOOK_FAILED;
      return sending.stopped ?? this.notReady(ok);
    })() : null;
    // Its failure is seen where it is awaited; a start that ends before that does not need it.
    verdict?.catch(() => {});
    const withPrompt = text ? async (before) => {
      const why = await verdict;
      if (why === LOOK_FAILED) return null;
      // Stopped or closing: nothing is started, not even the session without its prompt.
      if (why && (!(why instanceof ConflabError) || ['stopped', 'closed'].includes(why.code))) throw why;
      const change = why ? null : rules.prompt(before, me.id, text, this.now(), this.copy, this.tool);
      refusal = why ?? (change.ok ? null : refused(change.reason));
      return change;
    } : null;

    // 2. The code branch in this folder; then both branches in one push, with Claude started for
    // the first prompt, its input held until the push has succeeded (D6). With nothing of this
    // name here (the common case), the folder is switched first, beside the look, and Claude is
    // started on that branch as soon as the sign-in check has passed (at once when it is fresh),
    // from the session as its first commit will have it: the look and the first commit then run
    // beside Claude's own start. Otherwise the folder is switched once the name is free, and
    // Claude started then, as before. A start that fails leaves nothing of itself behind (an early
    // Claude is ended, given nothing), and a clean-up that fails never hides why it failed.
    const early = !!text && !local && !at.localCode;
    const now = this.now();
    let before = null;
    let after = null;
    let shared = false;
    let prepared = false;
    let created = null;
    let held = null;
    let pushing = false;
    try {
      // The person's own files are touched only once the name is known to be free.
      if (local || mine) {
        const why = await says;
        if (why) throw why;
      }
      if (mine) await this.clearFolder(own, id, changes);
      const startEarly = early ? (async () => {
        created = await codesync.switchToNew(this.root, id, { localCode: null });
        if (await verdict) return;
        held = await this.holdStart(id, store.firstSession({ id, title: t, me, codeCommit: at.head, now }), text, { unfetched: true, me });
      })() : null;
      const [made, why, startedEarly] = await Promise.allSettled([store.prepareSession(this.root, {
        id, title: t, me, codeCommit: at.head, now, leftover: local, first: withPrompt, gitDir: at.gitDir,
      }), says, startEarly]);
      prepared = made.status === 'fulfilled';
      if (why.value) throw why.value;
      if (!prepared) throw made.reason;
      if (startedEarly.status === 'rejected') throw startedEarly.reason;
      ({ before, after } = made.value);
      shared = !!text && !refusal;
      // Refused by the rules after all: an early Claude is not wanted.
      if (held && !shared) {
        this.endHeld(held);
        if (this.held === held) this.held = null;
        held = null;
      }
      if (clock) clock.checked = this.monotonic();
      if (!early) {
        created = await codesync.switchToNew(this.root, id, { localCode: at.localCode });
        if (shared) held = await this.holdStart(id, before, text, { unfetched: true, me });
      }
      if (shared) {
        phase('sharing');
        // "Shared in": the push only (as a prompt's share is its commit and push), never the look
        // or the first commit, which are the start's checks.
        clock.held = this.monotonic();
      }
      pushing = true;
      await store.pushSession(this.root, id, after.head, { hooks: at.prePush, timeoutMs: this.longGitMs });
      this.wrote();
    } catch (err) {
      if (held) {
        this.endHeld(held);
        if (this.held === held) this.held = null;
        // Started on the session's branch: ended before the folder is switched back, so that no
        // git command of its own start is still running in the folder.
        if (created !== null) await Promise.resolve(held.handle?.done).catch(() => {});
      }
      const back = created === null
        || await codesync.undoSwitch(this.root, id, { before: at.branch, head: at.head, created }).catch(() => false);
      if (prepared && !pushing) await store.dropPrepared(this.root, id).catch(() => {});
      if (!back) throw this.stillOnBranch(err, id, at);
      throw err;
    }

    await this.dropWatch();
    this.activate(id, after, me);
    own.open = true;
    if (own.cleared?.away) this.asideHere = await codesync.latestAside(this.root, id);
    this.branch = store.codeBranch(id);
    // Started at the clean HEAD checked before switching.
    this.settleStep({ inStep: true, head: at.head, reason: null, files: [] });
    if (!shared) {
      await this.persist();
      // A first prompt that was not shared is a send that ended: the prompt box is open for it.
      if (sending && this.sending === sending) this.sending = null;
      this.emitIfChanged();
      const view = this.view();
      return refusal ? { ...view, firstPrompt: { ok: false, code: refusal.code, message: this.shown(refusal) } } : view;
    }

    // 3. and 4., as for any prompt: the session's first commit is the share. Its record in
    // local.json is saved once Claude has the prompt (a failed save is tried again with the next).
    try {
      await this.handOver({ id, text, held, before, after, firstRound: true, head: at.head, keep: [], clock, phase });
    } catch (err) {
      this.endHeld(held);
      if (this.held === held) this.held = null;
      throw err;
    } finally {
      await this.persist().catch(() => {});
    }
    if (this.sending === sending) this.sending = null;
    this.emitIfChanged();
    return this.view();
  }

  // Joins session `id`: one fetch of both branches, then the folder switched to the code branch
  // while my people file is pushed (none when I am in it already). A folder with changes of its
  // own is refused before anything is fetched, and so are a public project the person has not
  // accepted as such and a session known to be made by a newer Conflab; the number is read again as
  // fetched, before the folder is switched, as a newer Conflab may have raised it. Either half may fail on its
  // own: joined on the remote with the folder not switched ('not-switched', and the session not
  // opened here: a second join switches it), or the folder switched without the join (as a failed
  // join always left it: the session is not opened, and a second join goes on from there).
  // The first time this copy joins it, someone there may have my name already: that is me on another computer
  // (`same`), or someone else, and then I join under the name `name`. Asked before anything here changes.
  // `mine`: as for startSession.
  joinSession(id, { same = false, name = null, mine = null } = {}) {
    return this.act(() => this.withOwnFiles(mine, (own) => this.join(id, { same, name }, own)));
  }

  async join(id, { same, name }, own) {
    if (!this.me) throw new ConflabError('no-session', 'Conflab has not started yet.');
    if (!isValidId(id)) throw new ConflabError('bad-input', 'Not a valid session id.');
    const other = typeof name === 'string' ? cleanText(name, NAME_MAX) : '';
    this.requireIdle();
    await this.requireIdentity();
    if (this.isNewer(id)) throw store.newerConflab();
    const [changed, here] = await this.readFolder(
      codesync.changedEntries(this.root), codesync.herePoint(this.root), this.freshVisibility(),
    );
    this.requirePublicAccepted();
    const changes = await codesync.lookAgain(this.root, here.head, changed);
    const mine = await this.askOwnFiles(own, here.head, here.branch, changes, 'joining');
    await store.fetchSession(this.root, id, { gitDir: here.gitDir, timeoutMs: this.longGitMs });
    const known = !other && Object.hasOwn(this.local.sessions, id);
    let me = other ? { id: personId(other), name: other } : this.meIn(id);
    const refs = await codesync.sessionRefs(this.root, id, { remote: true, people: idsToLookAt(me) });
    this.versions.set(id, refs.version);
    if (this.isNewer(id)) throw store.newerConflab();
    me = this.whoJoins(me, refs.people, same, known);
    const there = refs.people.has(me.id);
    // Two names of the session's code are one file here: joined to read along, and the folder stays as it is.
    const clash = refs.remoteCode && await codesync.clashAt(this.root, refs.remoteCode);
    if (mine && !clash) await this.clearFolder(own, id, changes);
    const joining = { id, me, at: null };
    this.joining = joining;
    const branch = store.codeBranch(id);
    const onBranch = here.branch === branch;
    const [switched, joined] = await Promise.allSettled([
      onBranch || clash ? null : codesync.switchToCodeBranch(this.root, id, { localCode: refs.localCode, remoteCode: refs.remoteCode, head: here.head }),
      store.joinFetched(this.root, id, (s) => {
        if (!there && s.people.some((p) => p.id === me.id)) return { ok: false, reason: 'id-taken' };
        const now = this.now();
        if (!there) joining.at = now.toISOString();
        return rules.join(s, me, now);
      }, { author: me, head: refs.remoteData }),
    ]);
    if (switched.status === 'fulfilled' && !clash) this.branch = branch;
    // Not in it: the folder goes back to where it was.
    const notIn = async () => {
      this.joining = null;
      if (switched.status !== 'fulfilled' || onBranch || clash) return;
      const back = await codesync.undoSwitch(this.root, id, { before: here.branch, head: here.head, created: !refs.localCode }).catch(() => false);
      if (back) this.branch = here.branch;
    };
    if (joined.status === 'rejected') {
      // With no answer (offline, too slow) the push may have arrived, and the next look opens the session.
      const { code, timedOut } = joined.reason ?? {};
      if (!timedOut && !['offline', 'timeout'].includes(code)) await notIn();
      throw joined.reason;
    }
    const r = joined.value;
    if (r.pushed) this.wrote();
    if (!r.ok) {
      await notIn();
      if (r.reason === 'id-taken') throw nameTaken(me.name);
      throw refused(r.reason);
    }
    // Known from here on, also when the folder is still to be switched: a second join does not ask again.
    ensureSessionRecord(this.local, id).me = me;
    if (switched.status === 'rejected') {
      await this.persist();
      throw new ConflabError('not-switched',
        `You joined this session, but this folder could not be switched to ${branch}: ${this.shown(switched.reason)} Fix that, then join the session again.`);
    }
    await this.dropWatch();
    this.activate(id, r.snapshot, me);
    own.open = true;
    if (own.cleared?.away) this.asideHere = await codesync.latestAside(this.root, id);
    // The folder is on the code branch at `head`, and was clean: only what that does not answer
    // is asked of git (D7 of the start), unless a turn of mine here ended before its work was
    // shared (activate): then the folder is checked as always.
    const head = onBranch || clash ? here.head : refs.localCode ?? refs.remoteCode;
    const codeCommit = this.snapshot.state.codeCommit;
    if (this.controlTaken) await this.stepNow();
    else if (head === codeCommit && !clash) this.settleStep({ inStep: true, head, reason: null, files: [] });
    else this.settleStep(await codesync.stepStatus(this.root, id, codeCommit, { head, branch: clash ? here.branch : branch }));
    await this.persist();
    this.emitIfChanged();
    return this.view();
  }

  // Who I am in a session I join. there: its people at the ids I could have (idsToLookAt), id -> name. known: this
  // copy has joined it as `me`. same: the person of my name in it is me.
  whoJoins(me, there, same, known) {
    if (known && there.has(me.id) && sameName(there.get(me.id), me.name)) return { id: me.id, name: there.get(me.id) };
    const found = [...there].find(([, name]) => sameName(name, me.name));
    if (found && !same) throw new ConflabError('same-name', `Someone called ${me.name} is already in this session.`, { name: me.name });
    if (found) return { id: found[0], name: found[1] };
    const id = personIds(me.id).find((i) => !there.has(i));
    if (!id) throw nameTaken(me.name);
    return { id, name: me.name };
  }

  async imagesDir() {
    return path.join(await gitDir(this.root), 'conflab', 'images');
  }

  // Saves a pasted image and returns the name its marker uses.
  saveImage(type, data) {
    return this.sessionAct(async () => {
      this.requireSession();
      const ext = IMAGE_TYPES[type];
      if (!ext) throw new ConflabError('bad-input', 'Only PNG, JPEG, GIF and WebP images can be pasted.');
      const buf = typeof data === 'string' ? Buffer.from(data, 'base64') : Buffer.alloc(0);
      if (!buf.length) throw new ConflabError('bad-input', 'That image was empty.');
      if (buf.length > IMAGE_MAX) throw new ConflabError('bad-input', 'An image must be smaller than 5 MB.');
      const dir = await this.imagesDir();
      await fsp.mkdir(dir, { recursive: true });
      const name = `${randomBytes(8).toString('hex')}.${ext}`;
      await fsp.writeFile(path.join(dir, name), buf);
      return name;
    });
  }

  // The images a prompt's markers name that are on this computer, as absolute paths.
  async promptImages(text) {
    const names = [...new Set([...text.matchAll(IMAGE_MARK)].map((m) => m[1]))];
    if (!names.length) return { dir: null, files: [] };
    const dir = await this.imagesDir();
    const files = [];
    for (const n of names) {
      const file = path.join(dir, n);
      if ((await fsp.stat(file).catch(() => null))?.isFile()) files.push({ name: n, file });
    }
    return { dir: files.length ? dir : null, files };
  }

  // From the call on, the page sees the prompt being sent (`sending`): waiting in the queue and
  // checking ('checking'; 'sign-in' while it waits for the sign-in check, which Stop ends), sharing it
  // while Claude starts ('sharing'), handing it to Claude
  // ('starting'). Cleared once the run has started or the send failed.
  sendPrompt(text) {
    const t = typeof text === 'string' ? text.trim() : '';
    if (!t || t.length > PROMPT_MAX) {
      return this.act(async () => {
        throw badPrompt();
      });
    }
    const scope = this.sessionScope();
    return this.sendWith(t, scope.sessionId, (sending, clock) => this.quietly(this.tool, () => this.share(t, sending, clock, scope)));
  }

  // A send of prompt `t`, by `body(sending, clock)` in the queue: shown from the call on (in the
  // session `session` only, when given: a start's new session), and timed from the call.
  sendWith(t, session, body) {
    const sending = { text: t, phase: 'checking', session };
    const clock = { sent: this.monotonic(), git: gitStats(), claude: claudeStats(), codex: codexStats() };
    this.sending = sending;
    this.sendsWaiting += 1;
    this.emitIfChanged();
    return this.act(() => body(sending, clock)).finally(() => {
      this.sendsWaiting -= 1;
      if (this.sending === sending) {
        this.sending = null;
        this.emitIfChanged();
      }
      this.checkClaudeAgain();
    });
  }

  // Sets the phase of `sending` while it is still the send going on.
  phaser(sending) {
    return (p) => {
      if (!sending || this.sending !== sending) return;
      sending.phase = p;
      this.emitIfChanged();
    };
  }

  // What keeps a prompt from the AI, given what aiReady settled with (as Promise.allSettled gives
  // it): the error, or null when it was found and is signed in as chosen.
  notReady(ready, tool = this.tool) {
    if (ready.status === 'rejected') return ready.reason;
    if (tool === 'chatgpt') {
      if (!ready.value) return null;
      this.emitIfChanged();
      return new ConflabError(this.gpt.codexError ? 'codex-not-found' : ready.value === this.gpt.settings ? 'project-settings' : 'chatgpt-sign-in', ready.value);
    }
    if (!this.claudePath) return this.claudeError ?? new ConflabError('claude-not-found', 'Claude Code was not found.');
    if (ready.value) {
      this.emitIfChanged();
      return new ConflabError('claude-sign-in', ready.value);
    }
    return null;
  }

  // The body of sendPrompt, in the queue. The prompt is shared by an optimistic update (no fetch
  // first: the push is the check) against the copy of the session this engine already has, and
  // only when that copy still holds: me in control, in the stint and at the code commit that the
  // code check just looked at. Otherwise (`moved`) the fetched copy is checked once more.
  async share(t, sending, clock, scope) {
    this.checkScope(scope);
    clock.queued = this.monotonic();
    const phase = this.phaser(sending);
    const id = this.requireSession();
    this.requireIdle();
    const me = this.me.id;
    // A copy that does not even show me in control is read again first, as it may be behind.
    if (this.snapshot.state.holder !== me) this.setSnapshot(await store.refresh(this.root, id), id);
    let before = null;
    let after = null;
    let step = null;
    let held = null;
    // The share went through on its first round, on the copy as it was on this computer: the copy
    // the held Claude was prepared from, if nothing changed it meanwhile (checked below).
    let firstRound = false;
    try {
      for (let attempt = 0; !after; attempt++) {
        const s = this.snapshot;
        if (s.state.holder !== me) throw refused('not-holder');
        this.checkScope(scope, s);
        const elsewhere = this.turnElsewhere(s);
        if (elsewhere) throw new ConflabError('running-elsewhere', runningElsewhere(elsewhere.tool));
        const checked = { codeCommit: s.state.codeCommit, stint: s.state.stint };
        // 0. Before every run, and before anything is logged: paid for as chosen, or nothing runs.
        // Checked at the same time as the code; skipped while the last check is fresh.
        const [stepped, ready, open] = await Promise.allSettled([
          this.stepNow(), attempt === 0 ? this.aiReady(phase) : Promise.resolve(null), this.requirePublicOk(),
        ]);
        if (sending.stopped) throw sending.stopped;
        if (open.status === 'rejected') throw open.reason;
        if (stepped.status === 'rejected') throw stepped.reason;
        step = stepped.value;
        this.requireClean(step);
        if (attempt === 0) {
          const refusal = this.notReady(ready);
          if (refusal) throw refusal;
          clock.checked = this.monotonic();
          phase('sharing');
          // 1. Claude is started now, prepared from the copy the share's first round reads, with its
          // input held: it gets the prompt only once the prompt is shared (startRun).
          held = await this.holdStart(id, s, t);
          if (sending.stopped) throw sending.stopped;
          clock.held = this.monotonic();
        }

        // 2. Share the prompt. The swap refuses it while a prompt is waiting: of two Conflabs under my
        // name sending at the same moment, only one runs Claude.
        let seen = null;
        let rounds = 0;
        const r = await store.update(this.root, id, (x) => {
          seen = x;
          rounds += 1;
          if (x.state.holder !== me) return { ok: false, reason: 'not-holder' };
          if (x.state.codeCommit !== checked.codeCommit || x.state.stint !== checked.stint) return { ok: false, reason: 'moved' };
          return rules.prompt(x, me, t, this.now(), this.copy, this.tool);
        }, { author: this.me, optimistic: true });
        if (r.pushed) this.wrote();
        this.setSnapshot(r.snapshot, id);
        if (r.ok) {
          before = seen;
          after = r.snapshot;
          // Not fetched (head null), and no round before it: the copy that was on disk.
          firstRound = attempt === 0 && rounds === 1 && seen.head === null;
        } else if (r.reason === 'moved') {
          if (attempt > 0) throw new ConflabError('busy', 'The session is changing too fast. Try again.');
        } else {
          const waiting = rules.unansweredPrompt(this.snapshot);
          if (r.reason === 'turn-running' && waiting?.by === me && !this.sentHere(waiting)) {
            throw new ConflabError('running-elsewhere', runningElsewhere(waiting.tool));
          }
          throw refused(r.reason, waiting?.tool);
        }
      }
      await this.handOver({ id, text: t, held, before, after, firstRound, head: step.head, keep: step.files, clock, phase });
    } catch (err) {
      if (held) this.endHeld(held);
      if (this.held === held) this.held = null;
      throw err;
    }
    if (this.sending === sending) this.sending = null;
    this.emitIfChanged();
    return this.view();
  }

  // Steps 3 and 4 of a prompt `text` once it is shared (share, or the first commit of a start):
  // `after` is the session with it, `before` the session as it found it, `held` the Claude started
  // while it was pushed (holdStart), `firstRound` whether it was shared on the copy that Claude was
  // prepared from, `head` the code commit the turn starts from, `keep` the paths that were changed
  // in the folder before the turn (as the check before the prompt found them): they stay out of
  // the turn's commit (saveTurn).
  async handOver({ id, text, held, before, after, firstRound, head, keep, clock, phase }) {
    clock.shared = this.monotonic();
    if (this.problemFrom === 'elsewhere') this.setProblem(null, null);
    phase('starting');

    // 3. What Claude needs to know, from the log as the shared prompt found it, and the system
    // prompt: only text that stays true for the whole stint.
    const how = this.how();
    const prep = sharedLog.prepare({ snapshot: before, me: this.me, local: this.local, tool: how.tool, account: this.gpt.account });
    const systemText = await this.systemPrompt(before, how.tool);
    // The held Claude is used only when it was started with exactly what it would be started with
    // now. Otherwise it is ended, given nothing, and Claude is started again from `before`. What it is
    // given with the prompt is not part of that: a change to the Decisions list that came in while the
    // prompt was shared goes to the Claude that is there.
    const same = firstRound || listOf(held.before).last !== listOf(before).last;
    const fits = same && held.systemText === systemText && held.tool === how.tool && held.model === how.model && held.pay === how.pay
      && held.prep.resumeId === prep.resumeId;
    // Until the run exists it stays this.held, so that a Stop meanwhile is not lost.
    if (!fits) this.endHeld(held);
    const files = fits ? held : await this.writeSystemPrompt(systemText, how.tool);
    // Stop or close() while the prompt was being shared: its turn ends as stopped, no Claude runs.
    const stopNow = held.stopRequested || !!this.sending?.stopped || this.closed;
    if (stopNow) this.endHeld(held);
    this.held = null;

    // 4. Run Claude.
    // The prompt just shared is the last entry; its number ties the live snapshots to it.
    const sent = after.log[after.log.length - 1];
    // The model is fixed when the run starts: a change meanwhile is for the next prompt.
    this.startRun({
      id, text, images: held.images, stint: after.state.stint, before, prep, headBefore: head, keep: [...keep],
      dir: files.dir, systemPromptFile: files.systemPromptFile, systemText, ...how, account: this.gpt.account,
      promptSeq: sent?.kind === 'prompt' && sent.by === this.me.id ? sent.seq : null, clock,
      held: fits && !stopNow ? held : null, discarded: fits ? null : held, stopRequested: stopNow,
    });
  }

  // Claude, started for prompt `t` before it is shared, from `snap`: everything it reads at start
  // (arguments, resume id, system prompt file, images, temp folder) is made first; its input is
  // held open and nothing of the prompt is written (runClaude's holdStdin). Never after close().
  // Only when the share's first round can be the copy on this computer (store.startsUnfetched):
  // a fetched round may find a changed copy, and a Claude prepared from this one would be ended.
  // A session being started has no fetched round: its start says so (`unfetched: true`).
  async holdStart(id, snap, t, { unfetched: known = null, me = this.me } = {}) {
    const how = this.how();
    const prep = sharedLog.prepare({ snapshot: snap, me, local: this.local, tool: how.tool, account: this.gpt.account });
    const systemText = await this.systemPrompt(snap, how.tool);
    const images = await this.promptImages(t);
    const { dir, systemPromptFile } = await this.writeSystemPrompt(systemText, how.tool);
    const held = {
      id, before: snap, prep, systemText, images, ...how, dir, systemPromptFile,
      handle: null, run: null, early: [], stopRequested: false, ended: false,
    };
    this.held = held;
    // With holding off, or a share that fetches first, everything is still made ready here, and
    // Claude is started once the prompt is shared (startRun), as when a held Claude has ended by then.
    // A store that cannot answer (git failed) counts as "fetches first": the share then gives the error.
    const unfetched = this.holding && (known ?? await store.startsUnfetched(this.root, id).catch(() => false));
    if (!unfetched || this.closed) return held;
    // Until it is given its run (startRun), what it prints is kept back: dropped with it, if it is.
    const onEvent = (e) => (held.run ? this.onRunEvent(held.run, e) : held.early.push(e));
    try {
      held.handle = this.spawnTool(held, prep.resumeId, onEvent, null);
    } catch {
      // As if it had ended at once: Claude is started the normal way, and fails as it does today.
    }
    return held;
  }

  // Ends a held Claude that was given nothing, as Stop ends a run, and then removes its files
  // (unless the run uses them: keepFiles). Its ending is waited for by idle(). Once only.
  endHeld(held, { keepFiles = false } = {}) {
    if (held.ended) return;
    held.ended = true;
    held.handle?.stop();
    held.handle?.endInput();
    const end = Promise.resolve(held.handle?.done)
      .then(() => (keepFiles || !held.dir ? undefined : fsp.rm(held.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })))
      .catch(() => {});
    this.heldEnds.add(end);
    end.finally(() => this.heldEnds.delete(end));
  }

  // A temp folder with the system prompt in it. ChatGPT is given the text itself.
  async writeSystemPrompt(text, tool) {
    if (tool === 'chatgpt') return { dir: null, systemPromptFile: null };
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conflab-'));
    const systemPromptFile = path.join(dir, 'system-prompt.md');
    try {
      await fsp.writeFile(systemPromptFile, text, 'utf8');
    } catch (err) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    return { dir, systemPromptFile };
  }

  // Starts the AI of a run of mine (how() says which): with `stdin` as its input, or, with stdin
  // null, held until the handle's send(). rejected: the ChatGPT token that was turned away.
  spawnTool(job, resumeId, onEvent, stdin, rejected = null) {
    if (job.tool !== 'chatgpt') return this.spawnClaude(job, resumeId, onEvent, stdin);
    return this.gpt.using(() => runCodex({
      codexPath: this.gpt.codexPath, root: this.root, home: this.gpt.home, getToken: () => this.gpt.token(rejected),
      instructions: job.systemText, resumeId, model: job.model ?? (resumeId ? this.gpt.defaultModel : null), stdin: stdin ?? undefined, images: pictures(job), holdStdin: stdin === null,
      onEvent, env: this.env, personal: this.personal, shared: nameWords([this.me.name]), checked: this.gpt.checked, platform: this.gpt.platform,
    }));
  }

  // Starts Claude for a run of mine with `stdin` as its input, or, with stdin null, its input held
  // open until the handle's send(), which is then given the prompt as stream-json (streamJsonInput):
  // plain-text input is given up on after about 3 s without any.
  spawnClaude({ systemPromptFile, model, pay, images }, resumeId, onEvent, stdin) {
    // My own name is shown to everyone and Claude is told it, so its words are not cleaned out
    // of what Claude writes as this computer's user or computer name. Only my own: it comes
    // from this computer (--name, local.json, git config), while other people's names come
    // from the data branch, and nothing they write may change what is cleaned here.
    return runClaude({
      claudePath: this.claudePath,
      root: this.root,
      args: buildArgs({
        allowedTools: [...this.local.allowedTools, ...WEB_TOOLS], systemPromptFile, resumeId, model, addDirs: images?.dir ? [images.dir] : [],
        streamInput: stdin === null,
      }),
      stdin: stdin ?? undefined,
      holdStdin: stdin === null,
      onEvent,
      env: this.env,
      pay,
      personal: this.personal,
      shared: nameWords([this.me.name]),
    });
  }

  async systemPrompt(snap, tool) {
    let text = standingInstructions({
      sessionTitle: String(snap.session.title ?? snap.session.id),
      people: snap.people.map((p) => ({ id: p.id, name: typeof p.name === 'string' && p.name ? p.name : p.id })),
      me: this.me,
    });
    if (tool === 'chatgpt') text += sandboxNote();
    // Only a real file: a link named CLAUDE.md is never followed.
    const file = path.join(this.root, 'CLAUDE.md');
    const st = await fsp.lstat(file).catch(() => null);
    if (st?.isFile()) text += projectInstructions(await fsp.readFile(file, 'utf8'));
    return text;
  }

  startRun(job) {
    const run = {
      ...job, handle: null, stopRequested: !!job.stopRequested, liveRev: 0, began: Date.now(),   // the files' own clock, not `now`
      live: { text: '', actions: [], denials: [], status: null, trail: [] },
      // Publishing `live` for the others (publishLive): the rev last sent and when (ms, this
      // computer's clock), the commit it was sent as, the publish in flight, whether one was
      // ever tried, failures in a row, and the time before which no new try is made.
      livePublished: 0, livePublishedAt: null, liveParent: null, livePush: null, liveTried: false, liveFails: 0, liveNotBefore: 0,
      liveEnded: false, liveLeft: false,
    };
    this.run = run;
    // Never throws: a run that cannot even be started is an error result like any other.
    // held: the Claude started while the prompt was shared (share), given the prompt here. One that
    // has ended meanwhile is dropped quietly, holding is turned off, and Claude is started the
    // normal way once it has exited. So is one that was not used (job.discarded): two never run at
    // once on one conversation.
    // given: the list and the conversation it gets with the prompt (sharedLog.prepare). rejected: as for
    // spawnTool.
    const attempt = async (resumeId, given, held = null, rejected = null) => {
      try {
        const gpt = job.tool === 'chatgpt';
        run.gave = [resumeId, given];
        const stdin = composeStdin({ list: given.list, preamble: given.preamble, me: this.me, text: gpt ? job.text : withImages(job.text, job.images) });
        let handle = null;
        if (gpt ? held?.handle?.send(stdin, { images: pictures(job) }) : held?.handle?.send(streamJsonInput(stdin))) {
          handle = held.handle;
          held.run = run;
        } else if (held) {
          this.endHeld(held, { keepFiles: true });
          if (held.handle && !gpt) this.holding = false;
        }
        const ending = [held, job.discarded].filter((h) => h?.handle && h.run !== run);
        job.discarded = null;
        if (ending.length) {
          if (!run.stopRequested) await this.waitDropped(run, ending.map((h) => h.handle.done));
          if (run.stopRequested) return stoppedAtStart();
        }
        run.preStarted = !!handle;
        handle ??= this.spawnTool(job, resumeId, (e) => this.onRunEvent(run, e), stdin, rejected);
        run.handle = handle;
        this.noteHanded(run);
        // What the held Claude printed before it was given its run (Claude Code itself prints nothing then).
        if (held?.run === run) for (const e of held.early.splice(0)) this.onRunEvent(run, e);
        return await handle.done;
      } catch {
        return notStarted(job.tool);
      }
    };
    this.runDone = this.quietly(job.tool, async () => {
      let result;
      try {
        // Stopped while the prompt was being shared: no Claude is started for it.
        result = job.stopRequested ? stoppedAtStart() : await attempt(job.prep.resumeId, job.prep, job.held);
        // The held Claude was given the prompt and ended before its first line: the model was asked
        // nothing. Holding is turned off, and Claude is started once more the normal way: here, or,
        // with a resume id, by 4a (one more start, never two). Its timings are the new start's.
        if (run.preStarted && !run.stopRequested && endedBeforeInit(result)) {
          if (job.tool === 'claude') this.holding = false;   // Codex: it would have ended the same way
          run.preStarted = false;
          run.timings = null;
          if (!job.prep.resumeId) result = await attempt(null, job.prep);
        }
        // 4a. A resume refused at the door: forget it and run once more as a fresh
        // conversation with the shared log. The second result is final.
        if (job.prep.resumeId && refusedResume(result)) {
          sharedLog.record({ local: this.local, sessionId: job.id, stint: job.stint, claudeSessionId: '' });
          await this.persist().catch(() => {});
          const problem = run.stopRequested || job.tool === 'chatgpt' ? null : await this.checkSignIn().catch(() => null);
          if (run.stopRequested) result = { ...result, ok: false, stopped: true, error: null, errorCode: null };
          // The detail stays in claudeProblem, on this page only.
          else if (problem) result = { ...result, error: NOT_RUN_HERE, sharedError: null, errorCode: null };
          else result = await attempt(null, newConversation(job.before));
        }
        // OpenAI did not take the token: once more with a renewed one, when nothing was done yet.
        // Codex has the prompt in the conversation by then. One that was gone on with is left for a
        // new one with the shared log, or the prompt would be in it twice.
        if (job.tool === 'chatgpt' && !run.stopRequested && turnedAway(result)) {
          const [resumed, given] = run.gave;
          result = await attempt(null, resumed ? newConversation(job.before) : given, null, this.gpt.given);
        }
        // beforeHeld: how it ended, told once git may go into the folder again (clearLeftover).
        if (job.tool === 'chatgpt' && ranOut({ ...result, ...result.beforeHeld })) {
          this.gpt.ranOut = this.gpt.given;
          const end = { error: RAN_OUT, sharedError: ENDED_EARLY, errorCode: null };
          result = result.beforeHeld ? { ...result, beforeHeld: { ok: false, ...end } } : { ...result, ...end };
        }
      } catch {
        result ??= notStarted(job.tool);
      }
      run.liveEnded = true;
      if (job.dir) await fsp.rm(job.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
      // Always reaches finishRun, which clears this.run.
      await this.enqueue(() => this.finishRun(run, result)).catch(() => {});
      if (this.run === run) {
        this.run = null;
        this.emitIfChanged();
      }
      this.checkClaudeAgain();
      // A check of the project picture asked for during the turn starts now that its save was
      // tried (B10), so the save never waited behind a fetch.
      if (this.overviewWanted) {
        this.overviewWanted = false;
        this.scheduleOverview();
      }
      // After the save, not before: a live push still in flight never delays it.
      await this.endLive(run);
    });
  }

  // Until the dropped held Claudes have exited, for at most discardWaitMs: one that cannot be
  // ended (a taskkill that fails) must not hang the turn, and two Claudes on one conversation for
  // a while is the lesser harm. Stop and close() end the wait at once (run.wake).
  waitDropped(run, dones) {
    let timer = null;
    return new Promise((resolve) => {
      run.wake = resolve;
      timer = setTimeout(resolve, this.discardWaitMs);
      timer.unref();
      Promise.all(dones).then(resolve);
    }).finally(() => {
      clearTimeout(timer);
      run.wake = null;
    });
  }

  // The timings of a prompt (this.timings), once it has been handed to Claude (its input ended):
  // ms waited in the queue, for the checks, to share the prompt (commit and push); and the git
  // processes, network commands and Claude starts from the send to here. The ms from the hand-over
  // and from the send to Claude's first line follow (onRunEvent).
  noteHanded(run) {
    const { clock } = run;
    if (!clock || run.timings) return;
    const ms = (a, b) => Math.max(0, Math.round(b - a));
    const g = gitStats();
    run.handedAt = this.monotonic();
    run.timings = {
      queueMs: ms(clock.sent, clock.queued), checksMs: ms(clock.queued, clock.checked), shareMs: ms(clock.held, clock.shared),
      handedToFirstLineMs: null, sendToFirstLineMs: null,
      gitProcesses: g.started - clock.git.started, networkCommands: g.network - clock.git.network,
      claudeStarts: claudeStats().started - clock.claude.started,
      ...(run.tool === 'chatgpt' ? { codexStarts: codexStats().started - clock.codex.started } : {}),
      // The Claude started while the prompt was shared ran it (holdStart).
      preStarted: !!run.preStarted,
    };
    this.timings = run.timings;
  }

  onRunEvent(run, e) {
    if (e.type === 'init') {
      if (run.tool === 'claude') this.auth = run.pay !== 'api' && e.apiKeySource === 'none' ? 'subscription' : 'api-key';
      if (!run.started) {
        run.started = true;
        const t = run.timings;
        if (t) {
          const at = this.monotonic();
          t.handedToFirstLineMs = Math.max(0, Math.round(at - run.handedAt));
          t.sendToFirstLineMs = Math.max(0, Math.round(at - run.clock.sent));
        }
        if (run === this.run) this.emitIfChanged();
      }
      return;
    }
    const live = run.live;
    if (e.type === 'text') live.text = live.text ? `${live.text}\n\n${e.text}` : e.text;
    else if (e.type === 'action') { if (live.actions.length < LIVE_MAX) live.actions.push(e.label); }
    else if (e.type === 'denied') { if (live.denials.length < LIVE_MAX) live.denials.push(e.label); }
    else if (e.type === 'status') live.status = e.text || null;
    else if (e.type === 'trail' && Array.isArray(e.items)) {
      // The oldest were dropped and every index moved (createTrail): the page gets the whole
      // trail again in a view, not as a live event.
      if (e.items.length > TRAIL_ITEMS * 2 + 1) return;
      live.trail = e.items;
      run.liveRev += 1;
      if (run === this.run) this.emitIfChanged();
      return;
    }
    else if (e.type === 'trail') {
      // Up to twice TRAIL_ITEMS items, after a gap item once the oldest were dropped.
      if (!Number.isInteger(e.index) || e.index < 0 || e.index > TRAIL_ITEMS * 2) return;
      live.trail[e.index] = e.item;
    }
    else return;
    run.liveRev += 1;
    if (run === this.run) this.emit('live', { ...e });
  }

  // Sends the running turn's progress for the others to watch (src/live.mjs), when something
  // changed since the last send, or as a sign of life LIVE_BEAT_MS after the last send, while I
  // still hold control. Outside the queue (see the top of this file), one at a time. Never
  // rejects; resolves true when a snapshot was pushed.
  // After any failure the next try waits longer and starts a new chain: remove what is on the
  // remote, then publish with no parent. Nothing is ever forced.
  publishLive() {
    const run = this.run;
    const s = this.snapshot;
    const now = this.now().getTime();
    const due = run && (run.liveRev !== run.livePublished
      || (run.livePublishedAt !== null && now - run.livePublishedAt >= LIVE_BEAT_MS));
    if (!this.liveOn || !due || run.liveEnded || run.livePush || !Number.isInteger(run.promptSeq)
      || s?.state.holder !== this.me.id || s.state.stint !== run.stint || now < run.liveNotBefore) {
      return Promise.resolve(false);
    }
    run.liveTried = true;
    const push = this.pushLive(run);
    run.livePush = push;
    return push.finally(() => { if (run.livePush === push) run.livePush = null; });
  }

  async pushLive(run) {
    // The end of an earlier turn in this session removes the same ref and the same folder that
    // this publish uses: it is let finish first. It never rejects.
    await this.liveEnds.get(run.id);
    // This run may have ended meanwhile: what it would publish now would only be removed.
    if (run.liveEnded) return false;
    const rev = run.liveRev;
    try {
      // A new chain: a ref left by an earlier turn, or by a push of mine that landed after I
      // stopped waiting, would refuse it.
      if (!run.liveParent) await liveRefs.remove(this.root, run.id);
      // Only what is already cleaned (run.live) and numbers: nothing personal.
      const snapshot = {
        v: 1, promptSeq: run.promptSeq, stint: run.stint, by: this.me.id, at: this.now().toISOString(),
        status: run.live.status, trail: fitTrail(run.live.trail.filter(Boolean), LIVE_CHARS), ...toolMark(run.tool),
      };
      run.liveParent = await liveRefs.publish(this.root, run.id, snapshot, run.liveParent);
      this.wrote();
      run.livePublished = rev;
      run.livePublishedAt = this.now().getTime();
      run.liveFails = 0;
      return true;
    } catch {
      run.liveParent = null;
      run.liveFails += 1;
      run.liveNotBefore = this.now().getTime() + Math.min(LIVE_WAIT_MAX_MS, LIVE_PUSH_MS * 2 ** run.liveFails);
      return false;
    }
  }

  // Once a run has ended (liveEnded: nothing new is published) and its save was tried: the
  // push in flight is let finish, then the live ref is removed. A turn still waiting to be
  // saved (offline) tries again once it is. Kept by session until it is done, so that the next
  // turn's first publish waits for it (pushLive); never rejects.
  endLive(run) {
    // Final by now: nothing is published once the run has ended, and no push was ever in
    // flight when none was tried.
    if (!run.liveTried) return Promise.resolve();
    const end = (async () => {
      await run.livePush;
      // Marked before the removal, which can take its whole timeout offline: a tick that saves
      // the waiting turn meanwhile removes the ref again.
      run.liveLeft = true;
      // After a takeover this can delete the next holder's live ref; their next publish, within
      // one poll, recreates it (a chained push to a deleted ref is taken as a new ref).
      await liveRefs.remove(this.root, run.id);
      if (this.pending?.run !== run) run.liveLeft = false;
    })();
    this.liveEnds.set(run.id, end);
    return end.finally(() => { if (this.liveEnds.get(run.id) === end) this.liveEnds.delete(run.id); });
  }

  // Inside the queue, once a run has ended.
  async finishRun(run, result) {
    // 4b. Sign-in trouble is never retried: it is logged like any error and shown plainly.
    if (run.tool === 'chatgpt') this.gpt.ran(result);
    else if (SIGN_IN_CODES.has(result.errorCode)) {
      this.signInOkAt = null;   // the next prompt checks again, whatever the check below says
      this.setProblem(result.error, 'run', result.error === CLAUDE_ON_API ? 'claude-on-api' : null);
      await this.readSignIn().catch(() => {});
    } else if (result.ok && this.problemFrom === 'run') {
      this.setProblem(null, null);
    }
    const job = { run, result, save: null, logged: false, offline: false, failures: 0 };
    this.run = null;
    try {
      await this.savePending(job);
    } catch (err) {
      this.noteFailure(err);
    } finally {
      this.emitIfChanged();
    }
  }

  // 6. A turn that could not be saved is kept in memory and tried again on each tick. Only
  // an offline failure is shown as waiting to save; anything else (a hook refusing the
  // commit, the wrong branch, a timeout) is a plain error; Stop ends one that failed three times in
  // a row (saveFailed, stopFailedSave).
  // Once control has gone to someone else, the turn is dropped: its work stays here, to be set aside.
  // Rejects when the turn is still waiting; resolves once it is saved or dropped.
  async savePending(job) {
    try {
      await this.quietly(job.run.tool, () => this.saveTurn(job));
    } catch (err) {
      this.pending = job;
      job.offline = err?.code === 'offline';
      // Failed tries in a row while online, timeouts included (saveFailed).
      job.failures = job.offline ? 0 : job.failures + 1;
      if (err?.code === 'conflict') job.failures = SAVE_TRIES;
      if (!job.offline && await this.controlGone(job.run)) {
        await this.dropTurn(job);
        await this.removeLeftLive(job.run);
        return;
      }
      throw err;
    }
    await this.removeLeftLive(job.run);
  }

  // The live ref of a turn that ended while its save had to wait (endLive could not remove it).
  async removeLeftLive(run) {
    if (!run.liveLeft) return;
    run.liveLeft = false;
    await liveRefs.remove(this.root, run.id);
  }

  async controlGone(run) {
    try {
      const snap = await store.refresh(this.root, run.id);
      this.setSnapshot(snap, run.id);
      return snap.state.holder !== this.me.id || snap.state.stint !== run.stint;
    } catch {
      return false;
    }
  }

  async dropTurn(job) {
    this.pending = null;
    delete ensureSessionRecord(this.local, job.run.id).pendingCommit;
    this.markTaken(job.run.id, job.run.stint);
    sharedLog.record({ local: this.local, sessionId: job.run.id, stint: job.run.stint, claudeSessionId: '' });
    await this.persist().catch(() => {});
    await this.stepNow().catch(() => {});
  }

  // 5. Save, re-check control, push, log, remember the conversation. Safe to repeat.
  async saveTurn(job) {
    const { run, result } = job;
    const { id } = run;
    if (!job.logged) {
      // A project that uses Git LFS gets no prompt on ChatGPT, so it was set up in this turn. Nothing is
      // committed. The person stops the turn and sets the changes aside, on this computer.
      if (run.tool === 'chatgpt' && !job.save && await usesLfs(this.root)) {
        throw new ConflabError('conflict', 'ChatGPT set this project up to keep large files with Git LFS, which Conflab can only do with Claude for now, so this turn was not shared. '
          + `ChatGPT's changes are still in this folder: ${codesync.AFTER_STOP}`);
      }
      // Once committed, a retry must send precisely this commit, even if the
      // user has staged new work while the network was down.
      // What is not known to be the AI's (turn-files.mjs), and what was changed before the turn began,
      // stays here; the person is asked about it, and nothing waits for the answer.
      job.save ??= await this.saveHere(id, {
        message: turnTitle(result.title, this.snapshot.people.map((p) => p.name)), since: run.headBefore, keep: run.keep ?? [],
        made: { wrote: result.wrote, commands: result.commands, began: run.began }, who: toolName(run.tool),
      });
      const save = job.save;
      const rec = ensureSessionRecord(this.local, id);
      if (save.held?.length) rec.held = { tool: run.tool, files: save.held, ...(save.moved.length && { moved: save.moved }) };
      else delete rec.held;
      if (save.committed) {
        rec.pendingCommit = {
          sha: save.sha, base: run.headBefore, stint: run.stint, seq: run.promptSeq,
        };
        await this.persist();
      }
      const snap = await store.refresh(this.root, id);
      this.setSnapshot(snap, id);
      const endedBefore = snap.state.holder === this.me.id && snap.state.stint === run.stint ? endOfRun(job, snap) : null;
      if (snap.state.holder !== this.me.id || snap.state.stint !== run.stint) {
        // Control was taken: nothing is pushed or logged; the work stays here to be set aside.
        this.markTaken(id, run.stint);
        job.logged = true;
        job.claudeSessionId = '';
      } else if (endedBefore) {
        // The turn has ended already (see endOfRun): nothing is pushed or logged (closeEnded).
        this.closeEnded(job, endedBefore);
      } else {
        if (snap.state.codeCommit !== run.headBefore) {
          throw new ConflabError('conflict', `The session's code changed while ${toolName(run.tool)} worked, so this turn was not shared. ${toolName(run.tool)}'s changes are still in this folder: ${codesync.AFTER_STOP}`);
        }
        const shared = await this.pushTurn(job);
        const { sha, outside, notShared } = shared;
        const notSharedError = notShared ? notSharedText(id, notShared, toolName(run.tool)) : null;
        // What Claude Code or Codex said, and what is wrong with a sign-in or a plan, stays on this page:
        // in claudeProblem (finishRun), or beside the reply (noteError), as always for ChatGPT.
        const error = result.error ? result.sharedError ?? result.error : '';
        const reasons = (last) => [notSharedError, last].filter(Boolean).join(' ');
        const differs = error !== (result.error ?? '') && (run.tool === 'chatgpt' || !SIGN_IN_CODES.has(result.errorCode));
        // own: what could not be checked on this computer (contain.mjs); the reply has a neutral line.
        job.ownError = differs || result.own ? reasons([differs ? result.error : error, result.own].filter(Boolean).join(' ')) : null;
        const at = this.now();
        const trail = fitTrail(result.trail ?? [], SAVED_CHARS);
        // Not shared: the session takes the code that came in from outside, and the reply says why
        // the turn's changes are not in it; they stay here, in the folder's own commit.
        const fields = {
          text: result.text, summary: result.summary, files: notShared ? [] : save.files,
          actions: result.actions, denials: result.denials,
          commit: save.committed && !notShared ? sha.slice(0, 7) : '',
          error: reasons(error), trail, tool: run.tool,
          // A failed answer adds nothing to the list.
          decisions: result.ok ? result.decisions : [], whole: result.whole,
        };
        const me = this.me.id;
        let ended = null;
        const r = await this.dataUpdate(id, (s) => {
          ended = s.state.holder === me && s.state.stint === run.stint ? endOfRun(job, s) : null;
          if (ended) return NO_CHANGE;
          const end = result.stopped
            ? rules.stopped(s, me, run.stint, sha, at, fitTrail([...trail, ...this.moved], SAVED_CHARS), run.tool)
            : rules.reply(s, me, run.stint, fields, sha, at);
          return end.ok && outside ? { ...end, append: [rules.outsideEntry(me, outside, at), ...end.append] } : end;
        });
        if (r.ok && result.stopped) this.takeMoved();
        if (result.stopped && (notShared || result.own)) this.error = reasons(result.own);
        this.setSnapshot(r.snapshot, id);
        if (r.ok && ended) this.closeEnded(job, ended);
        else {
          job.logged = true;
          if (r.ok) {
            this.noteCost(job);
            this.noteError(job);
            this.noteKept(job);
          }
          if (!r.ok) this.markTaken(id, run.stint);
          // After a stop or a crash the next prompt starts a fresh conversation from the shared log.
          job.claudeSessionId = r.ok && !result.stopped ? (result.sessionId ?? '') : '';
        }
      }
    }
    delete ensureSessionRecord(this.local, id).pendingCommit;
    sharedLog.record({
      local: this.local, sessionId: id, stint: run.stint, claudeSessionId: job.claudeSessionId, pay: run.pay, totalUsd: job.totalUsd ?? null,
      tool: run.tool, account: run.account, ...this.toldOf(run, result),
    });
    await this.persist();
    this.pending = null;
    // A turn that changed nothing, after code came in from outside: the folder moves on to it.
    if (job.outside && !job.save?.committed && this.snapshot.state.codeCommit === job.outside.tip) {
      this.settleStep(await codesync.catchUp(this.root, id, job.outside.tip));
    } else await this.stepNow();
  }

  // What the conversation of a run now knows of the Decisions list. told: the last change to it: the list it
  // was given, and its own entries, when each is there as it wrote it and nothing else changed. own: their
  // numbers, and left: what is not on the list and why, which it is told next. After a failure nobody knows
  // what reached it, and after the AI shortened its own conversation what it still has: told again.
  toldOf(run, result) {
    const seq = turnEnd(this.snapshot.log, run.promptSeq)?.seq;
    const now = listOf(this.snapshot);
    const wrote = (result.ok && result.decisions) || [];
    const got = (this.snapshot.decisions ?? []).filter((c) => c.do === 'add' && c.reply === seq && c.by === this.me.id);
    const waits = got.filter((c) => now.waiting.some((e) => e.id === c.seq));
    const left = notAdded([...result.left ?? [],
      ...(got.length ? [] : wrote).map((e) => ({ text: e.text, why: WHY_NOT.closed })), ...waits.map((e) => ({ text: e.text, why: WHY_NOT.full }))]);
    if (!result.ok || result.compacted) return { told: 0, left };
    const { last } = listOf(run.before);
    const own = got.filter((c) => !waits.includes(c)).map((c) => c.seq);
    const asWritten = now.last === last + got.length && got.length === wrote.length && got.every((c, i) => {
      const e = [...now.inForce, ...now.waiting].find((x) => x.id === c.seq);
      return wrote[i].same && e && ['kind', 'text', 'reason', 'replaces'].every((k) => e[k] === wrote[i][k]);
    });
    return asWritten || now.last === last ? { told: now.last, own, left } : { told: last, left };
  }

  // Keeps why my reply just logged failed, in Claude Code's own words (a usage limit and when it ends,
  // say): in this computer's local.json only, and before a view with the reply is made, as noteCost.
  // What this turn wrote that is kept on this computer, for the line under its reply: here only.
  noteKept(job) {
    const end = job.save?.wroteKept?.length ? turnEnd(this.snapshot.log, job.run.promptSeq) : null;
    if (end?.kind !== 'reply') return;
    const rec = ensureSessionRecord(this.local, job.run.id);
    rec.wroteKept = { ...rec.wroteKept, [end.seq]: job.save.wroteKept };
  }

  noteError(job) {
    const end = job.ownError ? turnEnd(this.snapshot.log, job.run.promptSeq) : null;
    if (end?.kind !== 'reply') return;
    const rec = ensureSessionRecord(this.local, job.run.id);
    rec.errors = { ...rec.errors, [end.seq]: job.ownError };
  }

  // Keeps what my reply just logged cost, with an API account: in this computer's local.json only,
  // and before a view with the reply is made, as the page is sent each entry once. Claude Code gives
  // the cost of the whole conversation, so the reply's is the difference from the total before it.
  noteCost(job) {
    const { run, result } = job;
    if (run.pay !== 'api') return;
    const rec = ensureSessionRecord(this.local, run.id);
    const { resumeId } = run.prep;
    // A resume that was refused has cleared rec.claude (4a): what ran then was a new conversation.
    const before = resumeId && rec.claude?.sessionId === resumeId ? rec.claude.totalUsd ?? null : 0;
    // A turn that did not say: the next one's difference has both in it.
    job.totalUsd = result.costUsd ?? (before || null);
    const end = turnEnd(this.snapshot.log, run.promptSeq);
    const usd = replyCost(result.costUsd, before, result.costHasEarlier);
    if (usd !== null && end?.kind === 'reply') rec.costs = { ...rec.costs, [end.seq]: usd };
  }

  // Pushes a turn's code (job.save). A push refused because changes came in from outside Conflab
  // (the session's code branch on the remote moved on from where the turn began, by commits
  // pushed straight to it) is not an error: those changes are the session's code now. A turn that
  // changed nothing takes them as they are; a turn's commit is put on top of them (replayOnto),
  // the folder moved there (moveTo), and pushed normally, at most three times. When it cannot be
  // put on top (the same place changed), nothing is pushed and nothing here changes: the turn's
  // commit stays in the folder, not shared (notShared). The same when files of the person's own are
  // in the way of the move, or the folder is no longer where the turn left it. A push refused for
  // any other reason (a hook on the server, a rewritten branch, a commit made in the folder meanwhile)
  // stays the error it was. Never a forced push.
  // -> { sha, outside, notShared }: the session's code after the turn, what came in
  // (codesync.outsideCommits) or null when nothing did, and why the turn was not shared (null: it was).
  async pushTurn(job) {
    const { run } = job;
    const { id } = run;
    let refused = null;
    for (let round = 0; round < 3; round++) {
      const save = job.save;
      try {
        const { sha } = await codesync.pushCode(this.root, id, { codeCommit: run.headBefore, expectedHead: save.sha });
        return { sha, outside: job.outside ?? null, notShared: null };
      } catch (err) {
        // Only a push the remote refused can mean changes came in from outside (codesync.notCombined).
        if (err?.code !== 'conflict' || !err.detail?.branch) throw err;
        refused = err;
      }
      const outside = await codesync.outsideCommits(this.root, id, run.headBefore);
      if (!outside) throw refused;
      job.outside = outside;
      if (!save.committed) return { sha: outside.tip, outside, notShared: null };
      const clash = await codesync.clashAt(this.root, outside.tip);
      if (clash) return { sha: outside.tip, outside, notShared: { why: clashText(clash, store.codeBranch(id)), clash: true } };
      // The turn's own new file may be the second name.
      const second = await clashTogether(this.root, save.sha, outside.tip);
      if (second) return { sha: outside.tip, outside, notShared: { why: secondText(second), second: true } };
      const replayed = await codesync.replayOnto(this.root, id, { base: save.base ?? run.headBefore, sha: save.sha, onto: outside.tip });
      if (!replayed) {
        // Combining by hand would write over the person's own files of these names (N-1).
        const way = await codesync.ownFilesInTheWay(this.root, outside.tip);
        return { sha: outside.tip, outside, notShared: { why: outsideSamePlace(toolName(run.tool)), way } };
      }
      const move = await codesync.moveTo(this.root, id, { from: save.sha, to: replayed });
      if (!move.moved) {
        // The person's own files in the way go first: they must be moved out for either way on.
        const why = [
          move.own.length ? outsideInTheWay(move.own) : move.changed.length ? OUTSIDE_YOU_CHANGED : outsideFolderChanged(toolName(run.tool)),
          move.changed.length ? youChanged(move.changed, toolName(run.tool)) : '',
          move.busy ? codesync.busyText(move.busy, 'follow the steps below') : '',
        ].filter(Boolean).join(' ');
        // As the disk spells them, and whether Git ignores any (what a pull would do to them).
        const found = move.own.length ? await codesync.ownFilesInTheWay(this.root, outside.tip) : null;
        const way = found?.files.length ? found : { files: move.own, ignored: false };
        return { sha: outside.tip, outside, notShared: { why, way } };
      }
      // A restart pushes the commit the folder is at now (syncSession's interrupted save).
      job.save = { ...save, sha: replayed, base: outside.tip };
      const rec = ensureSessionRecord(this.local, id);
      // With what came in: a restart that pushes it writes the line about it too. Its `base` stays
      // where the turn began, which is still the session's code (takeOutside waits for the reply).
      if (rec.pendingCommit) {
        rec.pendingCommit = { ...rec.pendingCommit, sha: replayed, outside: { commits: outside.commits, count: outside.count } };
        await this.persist();
      }
    }
    throw refused;
  }

  // A run whose turn had ended already (endOfRun): nothing more is logged. Its conversation is
  // kept only when this run's own earlier try logged its reply (the answer to that push was lost).
  // A turn that was stopped is handled as after a takeover: what this run committed is not pushed
  // but stays here to be set aside (none is left when it was this run's own earlier try, whose
  // push landed). A reply that finds its turn stopped from another Conflab under my name is not
  // shared, and the page says so.
  closeEnded(job, end) {
    const { result } = job;
    job.logged = true;
    job.claudeSessionId = end.ownReply && !result.stopped ? (result.sessionId ?? '') : '';
    if (end.ownReply) {
      this.noteCost(job);
      this.noteError(job);
    }
    if (end.kind === 'stopped') this.markTaken(job.run.id, job.run.stint);
    if (end.kind === 'stopped' && !result.stopped) this.setProblem(endedElsewhere(job.run.tool), 'elsewhere');
  }

  // Stops my Claude run. With none, while a turn of mine runs in another Conflab under my name
  // (or was left by one that is gone), ends that turn by hand: the stopped entry it would write.
  // With a save of mine that keeps failing (saveFailed), ends that turn and keeps its work here.
  // A prompt of which nothing was started or shared yet is not sent, and a sign-in check it waits for
  // is ended.
  async stop(target = null) {
    if (target) this.checkScope(target);
    const run = this.run;
    if (run) {
      run.stopRequested = true;
      run.handle?.stop();
      run.wake?.();
      return this.view();
    }
    // Claude started for a prompt still being shared: ended at once, having been given nothing.
    // If the prompt is shared all the same, its turn ends as stopped (share).
    if (this.held) {
      // A direct cancellation can stop a new session's pending start. A
      // page still displaying the previous session cannot target that start.
      if (target && target.sessionId !== this.held.id) {
        throw new ConflabError('session-changed', 'A different session is starting. Check the active session and try again.');
      }
      this.held.stopRequested = true;
      this.held.handle?.stop();
      return this.view();
    }
    if (this.sending?.phase === 'sign-in') return this.stopSending(target);
    if (this.saveFailed()) return this.sessionAct(() => this.stopFailedSave());
    if (this.sending && !this.turnElsewhere()) return this.stopSending(target);
    if (!this.turnElsewhere()) return this.view();
    return this.sessionAct(async (scope) => {
      const id = this.requireSession();
      const me = this.me.id;
      const snap = await store.refresh(this.root, id);
      this.setSnapshot(snap, id);
      this.checkScope(scope, snap);
      const waiting = this.turnElsewhere(snap);
      if (waiting) {
        const at = this.now();
        let ended = false;
        const r = await this.dataUpdate(id, (x) => {
          this.checkScope(scope, x);
          ended = this.turnElsewhere(x)?.seq === waiting.seq;
          return ended ? rules.stopped(x, me, x.state.stint, x.state.codeCommit, at, [], waiting.tool) : NO_CHANGE;
        });
        this.setSnapshot(r.snapshot, id);
        if (r.ok && ended) {
          await this.forgetConversation(id, snap.state.stint);
          if (this.liveOn) await liveRefs.remove(this.root, id);   // what that turn may have published
        }
      }
      this.emitIfChanged();
      return this.view();
    });
  }

  // A finished run whose save failed SAVE_TRIES times in a row while online (a hook or GitHub
  // refusing it, or a push that always runs out of time): the page offers Stop, the way out without
  // a restart. Offline tries only wait, and start the count again.
  saveFailed() {
    return !this.run && !!this.pending && this.pending.failures >= SAVE_TRIES;
  }

  // Stop on such a save: its turn is ended as stopped (when it is still the one waiting) and the
  // save is dropped as after a takeover: nothing is pushed, the work stays here to be set aside.
  async stopFailedSave() {
    const job = this.pending;
    if (!job || !this.saveFailed()) return this.view();
    const { run } = job;
    const me = this.me.id;
    const snap = await store.refresh(this.root, run.id);
    this.setSnapshot(snap, run.id);
    const waiting = (x) => x.state.holder === me && x.state.stint === run.stint
      && Number.isInteger(run.promptSeq) && rules.unansweredPrompt(x)?.seq === run.promptSeq;
    if (waiting(snap)) {
      await this.markTaken(run.id, run.stint).catch(() => {});
      const at = this.now();
      const r = await this.dataUpdate(run.id, (x) => (waiting(x)
        ? rules.stopped(x, me, run.stint, x.state.codeCommit, at, [], run.tool) : NO_CHANGE));
      this.setSnapshot(r.snapshot, run.id);
    }
    if (this.pending === job) {
      await this.dropTurn(job);
      await this.removeLeftLive(run);
    }
    this.error = this.markUnsaved ? MARK_NOT_SAVED : null;
    this.emitIfChanged();
    return this.view();
  }

  async idle() {
    while (this.run) await this.runDone;
    await this.runDone;   // the live ref is removed after the run is cleared
    await this.overviewTask;
    await this.signInTask?.catch(() => {});
    await this.looking;
    await this.tail;
    await this.localTail;
    await Promise.all([...this.heldEnds]);
    if (this.closed) await Promise.all([this.claudeLogin?.done, this.reading?.done, this.gpt.checking]);
  }

  // files: only these of the changed files; without it, all.
  reviewWork(files = null) {
    return this.sessionAct(async (scope) => {
      const review = await this.prepareReview(scope, files);
      this.reviews = [...this.reviews, { ...review, id: this.active }].slice(-REVIEWS_MAX);
      return { ...this.view(), review };
    });
  }

  closeReview({ tree } = {}) {
    const n = this.reviews.findLastIndex((r) => r.tree === tree);
    if (n >= 0) this.reviews.splice(n, 1);
  }

  // The open review that pinned `tree`, if `file` (when given) is one of its files.
  openReview(tree, file) {
    const r = this.reviews.find((x) => x.id === this.active && x.tree === tree && (file === undefined || x.files.includes(file)));
    if (!r) throw new ConflabError('bad-input', NOT_IN_REVIEW);
    return r;
  }

  // What the open review would share, as a patch: one file of it as it was reviewed (whatever is in the
  // folder by now), or one of the changes saved earlier. Read here only; nothing is sent anywhere.
  reviewDiff({ tree, file, commit } = {}) {
    return this.act(async () => {
      const r = this.openReview(tree, file);
      const c = r.log.find((x) => x.sha === commit);
      if ((file === undefined) === (commit === undefined) || (file === undefined && !c)) throw new ConflabError('bad-input', NOT_IN_REVIEW);
      const text = c ? await this.readPatch(c.sha, null, { against: c.first }) : await this.readPatch(r.tree, file, { against: r.base });
      if (text === NOT_HERE_YET) return NOT_SHOWN;
      if (text === NOTHING_IN_FILE) return r.paths.includes(file) && !r.log.length ? NOT_SHOWN : BACK_AGAIN;
      return text;
    });
  }

  // codesync.saveWork, with a note in local.json while it is under way. The caller writes local.json when the save is noted.
  async saveHere(id, options) {
    await this.takeBackSave(id);
    const rec = ensureSessionRecord(this.local, id);
    const save = await codesync.saveWork(this.root, id, { ...options, noting: async (saving) => { rec.saving = saving; await this.persist(); } });
    delete rec.saving;
    return save;
  }

  // A save that Conflab did not get to the end of is taken back, and its files are asked about (codesync.undoSave). The
  // note stays while the folder is as before it: Git can still be at that commit. -> whether a commit was taken back.
  async takeBackSave(id) {
    const rec = ensureSessionRecord(this.local, id);
    const { saving } = rec;
    if (!saving) return false;
    const moved = await headSha(this.root) !== saving.since;
    if (!moved && !saving.marks.length) return false;
    const undone = await codesync.undoSave(this.root, id, saving);
    if (undone === null) return false;
    if (moved) delete rec.saving;
    else saving.marks = [];
    await this.persist();
    return moved && undone;
  }

  // Keeps new files of the person's own on this computer (codesync.keepHere): they hold up nothing any more.
  // files: names, whole new folders as "dir/"; without it, all that can be kept.
  keepHere(files = null) {
    return this.sessionAct(async () => {
      this.requireSession();
      this.requireIdle();
      const step = await this.stepNow();
      const can = step.entries ? askRows(step, ensureSessionRecord(this.local, this.active).held).filter((r) => r.keep).map((r) => r.name) : [];
      const kept = files ? fileNames(files) : can;
      const known = new Set(can);
      if (!kept.length || kept.some((f) => !known.has(f))) throw new ConflabError('conflict', LIST_CHANGED);
      if (kept.length > KEEP_MAX) throw new ConflabError('bad-input', `These are too many files to keep one by one (${kept.length}). Name them in .gitignore, or move them out of this folder.`);
      await codesync.keepHere(this.root, kept);
      await this.tickBody();
      return { ...this.view(), kept };
    });
  }

  // Ends that for one of them, a file or a whole folder ("dir/"): it is asked about then, as any new file.
  stopKeeping(name) {
    return this.sessionAct(async () => {
      const id = this.requireSession();
      this.requireIdle();
      const [kept] = fileNames([name]);
      const rec = ensureSessionRecord(this.local, id);
      const wrote = Object.entries(rec.wroteKept ?? {});
      if (!wrote.some(([, list]) => list.some((x) => x.by === kept))) throw new ConflabError('conflict', LIST_CHANGED);
      // Its line can be gone already, by the person's own hand.
      await codesync.stopKeeping(this.root, kept);
      rec.wroteKept = Object.fromEntries(wrote.map(([seq, list]) => [seq, list.filter((x) => x.by !== kept)]).filter(([, list]) => list.length));
      await this.persist();
      await this.tickBody();
      return this.view();
    });
  }

  async prepareReview(scope, files = null) {
    const id = this.requireSession();
    this.requireIdle();
    await this.takeBackSave(id);
    const snap = await store.refresh(this.root, id);
    this.setSnapshot(snap, id);
    this.checkScope(scope);
    if (snap.state.holder !== this.me.id) throw refused('not-holder');
    if (this.controlTaken || rules.hasUnansweredPrompt(snap)) throw notAllowed(NOT_IN_STEP);
    return codesync.reviewWork(this.root, id, snap.state.codeCommit, files && fileNames(files));
  }

  // Just before a reviewed commit is pushed: the session is read again, so a prompt, a Pass or a
  // new step made by someone else while the commit was made is not pushed over. One fetch.
  async checkPublication(id, scope, base) {
    const latest = await store.refresh(this.root, id);
    this.setSnapshot(latest, id);
    // The session cannot change inside this queued action; control, the stint, the code and the
    // conversation can, and each gets the same answer: what happened to the reviewed changes.
    if (latest.state.holder !== this.me.id || latest.state.stint !== scope.stint || latest.state.codeCommit !== base
        || rules.hasUnansweredPrompt(latest)) {
      throw notAllowed(SHARE_STOPPED);
    }
  }

  publishWork(approved) {
    return this.sessionAct(async (scope) => {
      const id = this.requireSession();
      await this.requirePublicOk();
      const review = await this.prepareReview(scope, approved?.only);
      const changed = () => new ConflabError('conflict', 'The files changed after you reviewed them. Review the changes again before sharing.');
      const { base, head, tree, paths } = review;
      if (base !== approved?.base || head !== approved.head || tree !== approved.tree) throw changed();
      // What a hook then changes in these files goes with them.
      const save = await this.saveHere(id, { since: head, paths, tree, message: shareTitle(paths) });
      await this.persist();
      await this.checkPublication(id, scope, base);
      const { sha } = await codesync.pushCode(this.root, id, { codeCommit: base, expectedHead: save.sha, explain: true });
      await this.change((s) => {
        this.checkScope(scope, s);
        // Another Conflab under my name may have taken this push in already (takeOutside).
        if (s.state.codeCommit === sha) return NO_CHANGE;
        if (s.state.codeCommit !== base || rules.hasUnansweredPrompt(s)) throw changed();
        return rules.shareByHand(s, this.me.id, scope.stint, sha, review.files, this.now());
      });
      await this.stepNow();
      this.emitIfChanged();
      return this.view();
    });
  }

  pass(to, note) {
    return this.sessionAct(async (scope) => {
      const id = this.requireSession();
      this.requireIdle();
      if (note != null && typeof note !== 'string') throw new ConflabError('bad-input', 'A note must be text.');
      if (note?.trim()) await this.requirePublicOk();
      const branch = store.codeBranch(id);
      // The session's code on the remote is not where the session says: changes from outside on
      // top of it (the holder's next look takes them in, so waiting helps), or a branch replaced or
      // removed from outside (waiting never helps: say what happened, and what to do).
      const moved = () => new ConflabError('conflict', 'The session\'s code in the shared repository has changes Conflab has not taken in yet. Wait a moment for this folder to catch up, then pass control again.');
      const replaced = () => new ConflabError('conflict', `Someone replaced the session's code in the shared repository (${branch}) from outside Conflab, `
        + 'and what is there now does not include the session\'s code. Waiting will not help, and Conflab will not overwrite it. '
        + 'Control was not passed. Ask the person who replaced it to put the session\'s code back.');
      const removed = (sha) => new ConflabError('conflict', `The session's code was removed from the shared repository (${branch} is not there any more), `
        + 'so waiting will not help. Control was not passed. '
        + (/^[0-9a-f]{40}$/.test(sha ?? '') ? `To put it back from this folder, run "git push origin ${sha}:refs/heads/${branch}" in this folder `
          + '(it puts the session\'s code back where it was, and changes nothing else), then pass control again.'
          : 'Ask the person who removed it to put it back.'));
      // One fetch brings the session's data and its code branch as they are on the remote now; one
      // rev-parse reads them with where the folder is.
      const fetched = await store.refreshWithCode(this.root, id).catch((err) => {
        if (/couldn't find remote ref (refs\/heads\/)?conflab\//i.test(err?.stderr ?? '')) throw removed(this.snapshot?.state?.codeCommit);
        throw err;
      });
      const at = await codesync.passPoint(this.root, id);
      const snap = { ...fetched, head: at.remoteData };
      this.setSnapshot(snap, id);
      const me = this.me.id;
      if (snap.state.holder !== me) throw refused('not-holder');
      if (to === me) throw refused('self');
      if (!snap.people.some((p) => p.id === to)) throw refused('unknown-person');
      this.checkScope(scope, snap);
      const step = this.settleStep(await codesync.stepStatus(this.root, id, snap.state.codeCommit, at));
      // Where nobody can work on the code, control can still go to someone who can.
      if (!step.clash) this.requireClean(step);
      // Passing transfers control only. Never stage or publish a local edit here.
      const sha = snap.state.codeCommit;
      if (at.remoteCode !== sha) throw (await codesync.buildsOn(this.root, at.remoteCode, sha)) ? moved() : replaced();
      // From the data just fetched: a push refused because someone else pushed first fetches and
      // checks again. Pass does not touch the folder, so the step just read still holds.
      await this.change((s) => {
        this.checkScope(scope, s);
        if (s.state.codeCommit !== sha || rules.hasUnansweredPrompt(s)) throw notAllowed(NOT_IN_STEP);
        return rules.pass(s, me, to, note ?? '', sha, this.now());
      }, { optimistic: true });
      this.emitIfChanged();
      return this.view();
    });
  }

  simple(mutate) {
    return this.sessionAct(async (scope) => {
      this.requireSession();
      await this.change((s) => {
        this.checkScope(scope, s);
        return mutate(s);
      });
      this.emitIfChanged();
      return this.view();
    });
  }

  // A change of mine beside the conversation: needs neither control nor that no AI works, as no entry of
  // the log and no code moves with it.
  beside(sessionId, mutate) {
    return this.act(async () => {
      if (this.requireSession() !== sessionId) throw otherSession();
      await this.requirePublicOk();
      await this.change(await mutate(), { optimistic: true });
      this.emitIfChanged();
      return this.view();
    });
  }

  suggest({ sessionId, text, spot } = {}) {
    return this.beside(sessionId, () => (s) => rules.suggest(s, this.me.id, text, this.now(), spot));
  }

  endSuggestion({ sessionId, person, n, how } = {}) {
    return this.beside(sessionId, () => (s) => rules.endSuggestion(s, this.me.id, person, n, how));
  }

  // Whether what is in this folder now is the session's code, so that trying it here says something about that.
  checkHere() {
    return !!this.step?.inStep && this.step.head === this.snapshot?.state.codeCommit
      && !this.run && !this.pending && !this.moving && !this.controlTaken;
  }

  askCheck({ sessionId, to, text } = {}) {
    return this.beside(sessionId, () => (s) => askCheck(s, this.me.id, { to, text }, this.now()));
  }

  // seen: the start of the version the page showed while the person tried it. Another one came into the folder since:
  // their answer is not about that one.
  answerCheck({ sessionId, person, n, how, note, seen } = {}) {
    return this.beside(sessionId, async () => {
      // Looked at now: the last look is some seconds old.
      if (how !== 'cannot' && !this.run && !this.pending && !this.moving) await this.stepNow();
      const here = this.checkHere() ? this.step.head : null;
      if (how !== 'cannot') {
        if (!here) throw new ConflabError('not-in-step', 'Your folder is not on this session\'s code right now, so you cannot say how it works. Choose "I can\'t check", or wait until it is.');
        if (typeof seen !== 'string' || seen.length < 7 || !here.startsWith(seen)) throw refused('no-version');
      }
      return (s) => {
        const asked = s.checks.find((f) => f.person === person)?.items.find((c) => c.n === n);
        return answerCheck(s, this.me.id, { person, n, how, note, commit: how === 'cannot' ? asked?.commit : here }, this.now());
      };
    });
  }

  closeCheck({ sessionId, person, n, answered } = {}) {
    return this.beside(sessionId, () => (s) => closeCheck(s, this.me.id, { person, n, answered }));
  }

  // One to the Decisions list. mutate gets the copy of the session, how typed words are cleaned (as an
  // AI's answer is) and the time.
  changeList(sessionId, mutate) {
    return this.beside(sessionId, () => {
      const { clean } = createCleaner({
        root: this.root, env: this.env, personal: this.personal ?? personalNames(), shared: nameWords([this.me.name]),
      });
      return (s) => {
        const r = mutate(s, clean, this.now());
        if (r.reason === 'bad-entry') throw badEntry();
        return r;
      };
    });
  }

  addDecisions({ sessionId, entries } = {}) {
    return this.changeList(sessionId, (s, clean, now) => rules.addDecisions(s, this.me.id, entries, clean, now));
  }

  changeDecision(what, { sessionId, ...fields } = {}) {
    return this.changeList(sessionId, (s, clean, now) => rules.changeDecision(s, this.me.id, what, fields, clean, now));
  }

  editDecision(fields) { return this.changeDecision('edit', fields); }

  removeDecision(fields) { return this.changeDecision('remove', fields); }

  restoreDecision(fields) { return this.changeDecision('restore', fields); }

  admitDecision(fields) { return this.changeDecision('admit', fields); }

  // ---- reading an outside chat (outside-chat.mjs) ----
  // With my own AI, model and way of paying, as a prompt's, but not in the queue: it touches neither the
  // folder nor the session, so it runs beside a turn. One at a time. The text is kept nowhere.
  async readOutside({ sessionId, text } = {}) {
    if (this.closed) throw closing();
    if (this.requireSession() !== sessionId) throw otherSession();
    if (this.reading) throw notAllowed('A text is being read already. Wait for it, or stop it first.');
    const how = this.how();
    const abort = new AbortController();
    const work = this.readWith(how, text, abort.signal);
    const reading = { sessionId, tool: how.tool, abort, done: work.then(() => {}, () => {}) };
    this.reading = reading;
    try {
      return { entries: (await work).entries };
    } finally {
      this.reading = null;
    }
  }

  async readWith({ tool, model, pay }, text, signal) {
    const gpt = tool === 'chatgpt';
    const ready = await settle(gpt ? this.gpt.ready(signal) : this.claudeForReading(signal));
    // The project's git settings keep prompts from ChatGPT: this one is not given the project.
    if (gpt && ready.value === this.gpt.settings) ready.value = null;
    const refusal = this.notReady(ready, tool);
    if (refusal) throw refusal;
    const read = () => readOutside(text, {
      tool, model, pay, signal, env: this.env, personal: this.personal, shared: nameWords([this.me.name]),
      claudePath: this.claudePath, codexPath: this.gpt.codexPath, getToken: (rejected) => this.gpt.token(rejected), checked: this.gpt.checked, platform: this.gpt.platform,
    });
    try {
      return await (gpt ? this.gpt.using(() => ({ done: read() })).done : read());
    } catch (err) {
      // As after a prompt: the page asks for a sign-in, or the next prompt checks it again.
      if (gpt) this.gpt.ran({ ok: false, error: err.message, errorCode: err.code });
      else if (SIGN_IN_CODES.has(err.code)) this.signInOkAt = null;
      this.emitIfChanged();
      throw err;
    }
  }

  // claudeReady for a reading. The check may be one that a prompt waits for too: ending the reading leaves
  // it alone, and when a Stop of the prompt ends it, it is made again.
  async claudeForReading(signal) {
    const ended = new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    ended.catch(() => {});
    for (;;) {
      try {
        return await Promise.race([ended, this.claudeReady()]);
      } catch (err) {
        if (signal.aborted || err.code !== 'stopped') throw err;
      }
    }
  }

  // Ends the reading there is. Resolves once nothing of it runs any more.
  endReading() {
    this.reading?.abort.abort(new ConflabError('outside-stopped', 'Stopped. Nothing was added.'));
    return this.reading?.done;
  }

  async stopOutside({ sessionId } = {}) {
    if (this.reading?.sessionId === sessionId) await this.endReading();
    return this.view();
  }

  request() { return this.simple((s) => rules.request(s, this.me.id, this.now())); }

  cancelRequest() { return this.simple((s) => rules.cancelRequest(s, this.me.id)); }

  decline(person) { return this.simple((s) => rules.decline(s, this.me.id, person)); }

  takeControl() {
    return this.sessionAct(async (scope) => {
      const id = this.requireSession();
      this.requireIdle();
      const me = this.me.id;
      for (let round = 0; round < TAKE_ROUNDS; round++) {
        const snap = await store.refresh(this.root, id);
        this.setSnapshot(snap, id);
        const at = this.now();
        this.checkScope(scope, snap);
        const check = rules.takeover(snap, me, at, this.local.takeoverAfterMs, snap.state.codeCommit);
        if (!check.ok) throw refused(check.reason);
        const sha = await net(remoteSha(this.root, store.codeBranch(id)));
        if (!sha) throw new ConflabError('no-session', 'The session\'s code is not in the shared repository any more (it was removed there from outside Conflab).');
        const status = await codesync.catchUp(this.root, id, sha);
        if (!status.inStep && !status.clash) {
          this.step = status;
          throw new ConflabError('dirty', this.namesText(status) || `Your copy has changes of its own. Set them aside, then take control.${status.reason === 'local-changes' ? ' You can bring them back right after.' : ''}`);
        }
        // A reply that lands meanwhile moves codeCommit: then start again from the fetch,
        // so it is never rewound.
        let moved = false;
        const r = await this.dataUpdate(id, (s) => {
          if (s.state.codeCommit !== snap.state.codeCommit) {
            moved = true;
            return { ok: false, reason: 'moved' };
          }
          this.checkScope(scope, s);
          return rules.takeover(s, me, at, this.local.takeoverAfterMs, sha);
        });
        this.setSnapshot(r.snapshot, id);
        if (r.ok) {
          await this.stepNow();
          this.emitIfChanged();
          return this.view();
        }
        if (!moved) throw refused(r.reason);
      }
      throw new ConflabError('busy', 'The session is changing too fast. Try again.');
    });
  }

  setAside() {
    return this.movesFiles(SETTING_ASIDE, async (id) => {
      const aside = await this.plainly(SET_ASIDE_FAILED, () => codesync.setAside(this.root, id, this.now(), nameForFile(this.me.name)));
      this.clearTaken();
      return { aside };
    });
  }

  // What Set aside put away last in this session comes back, and a "git stash pop" or a merge that stopped half way is
  // ended. -> the view with `brought`: codesync.bringBack's answer.
  bringBack() {
    return this.movesFiles(BRINGING_BACK, async (id) => (
      { brought: await this.plainly(() => BRING_BACK_FAILED, () => codesync.bringBack(this.root, id, nameForFile(this.me.name))) }));
  }

  // Until `fn` and a look at the folder have ended, the page says `doing` and offers nothing that needs the folder.
  // -> the view, with what `fn` gives
  movesFiles(doing, fn) {
    return this.sessionAct(async () => {
      const id = this.requireSession();
      this.requireIdle();
      await this.takeBackSave(id);
      this.moving = doing;
      this.emitIfChanged();
      let said;
      try {
        said = await fn(id);
        await this.tickBody();
      } finally {
        this.moving = null;
        this.emitIfChanged();
      }
      return { ...this.view(), ...said };
    });
  }

  // `fn` changes the person's files. What Git or this computer says when that fails is no sentence for the page: it is
  // `words(aside)`, with the rest behind Details (detail.technical). The page then shows the folder as it is.
  async plainly(words, fn) {
    try {
      return await fn();
    } catch (err) {
      // An older Git says nothing of the lock.
      const locked = fs.existsSync(path.join(gitFolders(this.root)?.own ?? this.root, 'index.lock'));
      await this.tickBody().catch(() => {});   // what went wrong first is what is said
      if (err instanceof ConflabError) throw err;
      const technical = String(err?.message ?? err);
      const text = locked || /\.lock\b|could not write index/i.test(technical) ? ` ${GIT_BUSY}` : ' Try again.';
      const e = new ConflabError('git', `${words(err?.aside)}${text}`, { technical });
      e.aside = err?.aside;
      throw e;
    }
  }

  // My own choice of model for my next runs of the chosen AI; null is its own setting. Kept in
  // local.json only, so no one else sees it.
  setModel(model) {
    return this.act(async () => {
      if (!this.local) throw new ConflabError('no-session', 'Conflab has not started yet.');
      if (this.tool === 'chatgpt') {
        if (model !== null && !this.gpt.models.some((m) => m.id === model)) throw new ConflabError('bad-input', 'Choose a model from the list.');
        this.local.chatgptModel = model;
        await this.persist();
        this.emitIfChanged();
        return this.view();
      }
      if (model !== null && !MODELS.includes(model)) {
        throw new ConflabError('bad-input', 'Choose Default, Opus, Sonnet, Haiku or Fable.');
      }
      this.local.model = model;
      await this.persist();
      this.emitIfChanged();
      return this.view();
    });
  }

  // How I pay for Claude in this project, kept in local.json only. With 'api' Anthropic charges for
  // every prompt, so it is only ever set here, by the person. In the queue and never during a turn:
  // a prompt runs as it was chosen when it was sent. The sign-in is checked again for the new choice.
  setClaudePay(pay) {
    return this.act(async () => {
      if (!this.local) throw new ConflabError('no-session', 'Conflab has not started yet.');
      if (!CLAUDE_PAY.includes(pay)) throw new ConflabError('bad-input', 'Choose My Claude subscription or My API account.');
      this.requireIdle();
      const before = this.local.claudePay;
      this.local.claudePay = pay;
      try {
        await this.persist();
      } catch (err) {
        this.local.claudePay = before;
        throw err;
      }
      this.claudeLogin?.cancel();     // it was for the other way
      this.signInOkAt = null;
      this.auth = null;
      if (this.problemFrom === 'run') this.setProblem(null, null);
      await this.claudeReady();
      this.emitIfChanged();
      return this.view();
    });
  }

  markSeen(seq) {
    return this.sessionAct(async () => {
      const id = this.requireSession();
      if (!Number.isInteger(seq) || seq < 0) throw new ConflabError('bad-input', 'Not a log number.');
      const rec = ensureSessionRecord(this.local, id);
      // Never past the last entry: later entries must still count as new.
      const last = this.snapshot.log.reduce((m, e) => Math.max(m, e.seq), 0);
      rec.lastSeenSeq = Math.max(rec.lastSeenSeq, Math.min(seq, last));
      await this.persist();
      this.emitIfChanged();
      return this.view();
    }, { counted: false });
  }

  // What a reply changed, as a patch: one file of it, or all of it with a summary on top.
  // The log is written by other people too, so only a plain commit id that a reply in it
  // names, and a file that reply lists, ever reach git. Paths are taken literally, never
  // as pathspec patterns. C6: a full commit id of the project picture is taken too, with or
  // without a session, and a file it lists.
  diff(commit, file) {
    return this.act(async () => {
      if (!this.me) throw new ConflabError('no-session', 'Conflab has not started yet.');
      const f = typeof file === 'string' && file !== '' ? file : null;
      if (f !== null && /[\0\n\r]/.test(f)) throw new ConflabError('bad-input', 'That file was not changed in that reply.');
      if (isSha(commit) && Object.hasOwn(this.overview.commits, commit)) return this.diffOverview(this.overview.commits[commit], f);
      const sha = await this.commitFor(this.replyWith(commit, f).commit);
      if (!sha) return NOT_HERE_YET;
      return this.readPatch(sha, f);
    });
  }

  // For the previews of a reply's files (previews.mjs): the whole id of its commit, null when that is not on this
  // computer yet, and the files it changed.
  previewOf(commit) {
    return this.act(async () => {
      if (!this.me) throw new ConflabError('no-session', 'Conflab has not started yet.');
      const entry = this.replyWith(commit, null);
      return { sha: await this.commitFor(entry.commit), files: Array.isArray(entry.files) ? entry.files : [] };
    });
  }

  // Why a change was made: the one recorded turn behind `commit`, given as for diff(). { linked: false } when there
  // is none (made outside Conflab) or none is certain; `prompt` is null when only the reply is.
  why(commit) {
    return this.act(async () => {
      if (!this.me) throw new ConflabError('no-session', 'Conflab has not started yet.');
      const no = (outside) => ({ linked: false, outside });
      const c = isSha(commit) && Object.hasOwn(this.overview.commits, commit) ? this.overview.commits[commit] : null;
      if (c && (c.kind !== 'turn' || !c.session)) return no(true);
      const session = c ? c.session : this.active;
      const mine = session === this.active ? this.snapshot?.log ?? [] : [];
      let seq = c?.seq;
      if (!c) {
        const { commit: short } = this.replyWith(commit, null);
        const made = mine.filter((e) => e.kind === 'reply' && e.commit === short);
        if (made.length !== 1) return no(false);
        seq = made[0].seq;
      }
      const entryAt = async (n) => mine.find((e) => e.seq === n) ?? (c ? store.fetchedEntry(this.root, session, n) : null);
      const reply = await entryAt(seq);
      if (reply?.kind !== 'reply' || typeof reply.commit !== 'string' || (c && (reply.by !== c.person || !c.sha.startsWith(reply.commit)))) return no(false);
      const prompt = await promptOf(reply, entryAt);
      return {
        linked: true, session, by: reply.by, tool: reply.tool === 'chatgpt' ? 'chatgpt' : 'claude',
        prompt: prompt && { seq: prompt.seq, text: whyText(prompt.text) },
        reply: { seq: reply.seq, text: whyText(reply.summary) },
      };
    }, { counted: false });
  }

  // The reply of this session that made `commit`, and changed the file `f` (null: any). Refuses anything else.
  replyWith(commit, f) {
    const c = typeof commit === 'string' && /^[0-9a-f]{7,40}$/.test(commit) ? commit.slice(0, 7) : null;
    const entry = c && this.active && this.snapshot
      ? this.snapshot.log.find((e) => e.kind === 'reply' && e.commit === c) : null;
    if (!entry) throw new ConflabError('bad-input', NOT_IN_PICTURE);
    if (f !== null && !(Array.isArray(entry.files) && entry.files.includes(f))) {
      throw new ConflabError('bad-input', 'That file was not changed in that reply.');
    }
    return entry;
  }

  // "Show in folder": points at a file a reply changed, in the computer's own file window.
  // review: the tree of the open review, for a file of that one. own: one the person is asked about, or a folder.
  async showFile({ commit, review, own, file } = {}) {
    if (own === true) {
      if (!this.ownNames().includes(file)) throw new ConflabError('no-file', 'That file is not in this folder.');
    } else if (review === undefined) this.replyWith(commit, file);
    else this.openReview(review, file ?? null);
    const at = await inFolder(this.root, file);
    if (!at) throw new ConflabError('no-file', 'That file is not in this folder.');
    await this.startShow(at);
  }

  // The names in the question about files that are not shared, as the page has them.
  ownNames() {
    return (this.view().session?.step.own?.rows ?? []).map((r) => r.name);
  }

  // Which files of that question, of the open reviews and of this session's replies are in the folder now, the latest FILES_HERE_MAX looked at.
  async filesHere() {
    const files = new Set([...this.ownNames(), ...this.reviews.filter((r) => r.id === this.active).flatMap((r) => r.files)].slice(0, FILES_HERE_MAX));
    for (const e of (this.active && this.snapshot?.log.toReversed()) || []) {
      if (e.kind === 'reply' && e.commit && Array.isArray(e.files)) for (const f of e.files) if (files.size < FILES_HERE_MAX) files.add(f);
    }
    const all = [...files];
    const here = await Promise.all(all.map((f) => inFolder(this.root, f)));
    return all.filter((_, i) => here[i]);
  }

  // C6. A commit with one parent (or none): as a reply's. A merge: its changes against its
  // first parent, as GitHub shows them.
  async diffOverview(c, f) {
    if (f !== null && !c.files.includes(f)) throw new ConflabError('bad-input', 'That file was not changed in that change.');
    if (!(await knownCommits(this.root, [c.sha])).has(c.sha)) return NOT_HERE_YET;
    return this.readPatch(c.sha, f, { against: c.merge && isSha(c.parents[0]) ? c.parents[0] : null });
  }

  // The one read of a patch for See changes (G7): `git show` of `sha`, or with `against`,
  // `git diff` from it to `sha`. Only commit ids reach git as revisions, after --end-of-options
  // (G5); a file is taken literally. At most DIFF_MAX bytes are read (G6): a cut patch is
  // reported as too long, whatever the exit code of the git that was stopped.
  // A file that is no text is told in words (notText). asText: whatever Git takes it for.
  async readPatch(sha, f, { against = null, asText = false } = {}) {
    const common = [
      '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/',
      ...(f === null ? ['--stat', '--patch'] : ['--full-index']), ...(asText ? ['--text'] : []), '--end-of-options',
    ];
    const args = against
      ? ['--literal-pathspecs', 'diff', ...common, against, sha]
      : ['--literal-pathspecs', 'show', '--format=', '--no-show-signature', ...common, sha];
    const r = await git(this.root, [...args, ...(f === null ? [] : ['--', f])], { allowFail: true, maxBytes: DIFF_MAX + 1 });
    if (r.truncated || r.stdout.length > DIFF_MAX) return `${r.stdout.slice(0, DIFF_MAX)}\n… the rest is too long to show.`;
    if (r.code !== 0) return NOT_HERE_YET;
    if (r.stdout === '') return f === null ? 'Nothing changed in the files here.' : NOTHING_IN_FILE;
    if (f !== null && !asText && /^Binary files .* differ$/m.test(r.stdout) && !/^@@ /m.test(r.stdout)) return this.notText(r.stdout, () => this.readPatch(sha, f, { against, asText: true }));
    return r.stdout;
  }

  // For a file that Git calls binary: its size. The project's .gitattributes can call any file so, to keep
  // its lines from being shown: one without a NUL, by which Git itself tells, is read as text after all.
  async notText(patch, readAsText) {
    const [, ...ids] = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(patch) ?? [];
    const sizes = [];
    let text = ids.length > 0;
    for (const id of ids) {
      if (/^0+$/.test(id)) { sizes.push(null); continue; }
      sizes.push(Number((await git(this.root, ['cat-file', '-s', id])).stdout));
      text &&= !(await git(this.root, ['cat-file', 'blob', id], { maxBytes: 8000 })).stdout.includes('\0');
    }
    if (text) return readAsText();
    const [was, is] = sizes;
    const size = is == null ? (was == null ? '' : ` Deleted; it had ${sizeOf(was)}.`) : was == null ? ` New file, ${sizeOf(is)}.` : ` ${sizeOf(is)}, before ${sizeOf(was)}.`;
    return `This file cannot be shown as text.${size}`;
  }

  // The full id of the one commit whose id starts with `prefix`, looked up among objects
  // only: a branch or tag that someone named like it is never taken instead. Null when
  // this computer has no such commit.
  async commitFor(prefix) {
    const found = await git(this.root, ['rev-parse', `--disambiguate=${prefix}`], { allowFail: true });
    const ids = found.code === 0 ? found.stdout.split('\n').filter((l) => /^[0-9a-f]{40,64}$/.test(l)) : [];
    if (!ids.length) return null;
    const types = await git(this.root, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: `${ids.join('\n')}\n`, allowFail: true });
    const commits = types.code === 0
      ? types.stdout.split('\n').map((l) => l.split(' ')).filter(([, type]) => type === 'commit').map(([id]) => id)
      : [];
    if (commits.length > 1) {
      throw new ConflabError('ambiguous', 'More than one change on this computer starts with that id, so Conflab cannot tell which one to show.');
    }
    return commits[0] ?? null;
  }

  // ---- the project picture (the Project screen) -------------------------------------------

  // POST /api/overview/check (D9): asks for a check and answers at once with the view.
  requestOverview() {
    this.scheduleOverview();
    return Promise.resolve(this.view());
  }

  // Starts a check unless one is in progress or the last one ended less than
  // OVERVIEW_MIN_GAP_MS ago. Never while my Claude run is going: then the request is remembered
  // and startRun schedules it once the run's save was tried.
  scheduleOverview() {
    if (!this.me || this.closed || this.overviewTask) return;
    if (this.overviewEndedAt !== null && this.now().getTime() - this.overviewEndedAt < OVERVIEW_MIN_GAP_MS) return;
    if (this.run) {
      this.overviewWanted = true;
      return;
    }
    if (this.overview.state === 'none') this.setOverview({ state: 'reading' });
    this.emitIfChanged();
    this.overviewTask = this.checkOverview().finally(() => {
      this.overviewTask = null;
      this.overviewEndedAt = this.now().getTime();
      this.emitIfChanged();
    });
  }

  // One step of a check: its own entry in the queue (D10), so an action waits for at most one
  // git command. Never alongside my Claude run (B20 item 4): a step waits for the run's save.
  async overviewStep(fn) {
    for (;;) {
      if (this.closed) throw new ConflabError('closed', 'Conflab is closing.');
      while (this.run) await this.runDone;
      // A run may have started between the wait and this entry's turn in the queue.
      const out = await this.enqueue(async () => (this.run ? RETRY : { value: await fn() }));
      if (out !== RETRY) return out.value;
    }
  }

  // D10. A failed check never clears the picture (E2, E4) and never touches the chat's status.
  async checkOverview() {
    try {
      const r = await this.overviewCheck(this.root, {
        cache: this.overviewCache,
        meId: this.me.id,
        people: () => this.projectList,
        step: (fn) => this.overviewStep(fn),
        onFetch: (on) => {
          this.overviewFetching = on;
          this.emitIfChanged();
        },
        onDataTips: (tips) => this.peopleForCheck(tips),
      });
      const checkedAt = this.now().toISOString();
      // 'same' follows a ready picture; should it ever come first, the screen keeps saying it reads.
      // A 'same' never follows a picture with a historyError: checkProject keeps no key for one.
      if (r.kind === 'same') this.setOverview({ state: this.overview.state === 'ready' ? 'ready' : 'none', checkedAt, offline: false, error: null });
      else {
        const historyError = r.overview.historyError == null ? null : this.gitReason(r.overview.historyError);
        this.setOverview({ ...r.overview, historyError, state: 'ready', checkedAt, offline: false, error: null });
      }
    } catch (err) {
      const state = this.overview.state === 'ready' ? 'ready' : 'none';
      // Every network command of a check goes through asOffline, so only its 'offline' is
      // offline: a local read that timed out (a huge repository) is an error. Each clears the other.
      if (err?.code === 'offline') this.setOverview({ state, offline: true, error: null });
      else this.setOverview({ state, offline: false, error: this.overviewError(err) });
    } finally {
      this.overviewFetching = false;
    }
    this.emitIfChanged();
  }

  // What went wrong in a failed check (E2), never empty: the page puts it after its own sentence.
  // For git, its last non-empty stderr line (a timeout's is git.mjs's "timed out after N ms"), never
  // its command line, which names up to a hundred commits; a ConflabError's own message; else a
  // plain fallback. All through shown().
  overviewError(err) {
    if (err instanceof GitError) return this.gitReason(lastLine(err.stderr));
    if (err instanceof ConflabError) return this.shown(err) || UNEXPECTED;
    return UNEXPECTED;
  }

  // git's last stderr line (lastLine) as the page may show it, never empty. Also the history's
  // `historyError`, which checkProject hands over raw.
  gitReason(line) {
    return (line && this.shown(line)) || NO_GIT_REASON;
  }

  // K6 through a check (D10 step 3): the people of every data tip that changed, so the picture
  // and the chat read the same list. A failure leaves them stale, as on the tick.
  async peopleForCheck(tips) {
    const stale = this.stalePeople(tips);
    if (!stale.size) return;
    if (await this.readPeople(stale, { run: (fn) => this.overviewStep(fn) })) {
      this.updateColours();
      this.emitIfChanged();
    }
  }

  // The overview changes whole; `rev` rises only when something in it other than `checkedAt`
  // differs, so a check that found nothing new does not make the page fetch it all again. A new
  // `checkedAt` alone is stored without it: the view's stamp carries it to the page.
  setOverview(patch) {
    const { rev, ...before } = this.overview;
    const next = { ...before, ...patch };
    const content = (o) => JSON.stringify({ ...o, checkedAt: null });
    if (content(next) !== content(before)) this.overview = { rev: rev + 1, ...next };
    else if (next.checkedAt !== before.checkedAt) this.overview = { rev, ...next };
  }

  // GET /api/overview.
  overviewData() {
    return this.overview;
  }

  // ---- polling --------------------------------------------------------------------------

  // A tick looks at the remote outside the queue (it only reads, and may wait on the network for
  // up to a minute): a prompt sent meanwhile starts at once. Only applying what it found is
  // queued, and that is dropped when the engine has moved on meanwhile (tickBody). A tick that
  // falls due while a send is in progress or waiting is skipped, not queued in front of it.
  tick() {
    if (this.closed || this.sendsWaiting > 0) return Promise.resolve();
    const ticking = this.lookAtRemote()
      .then((look) => (this.closed || this.sendsWaiting > 0 ? undefined : this.enqueue(() => this.tickBody(look))))
      .catch(() => {})
      .finally(() => { if (this.looking === ticking) this.looking = null; });
    this.looking = ticking;
    return ticking;
  }

  // The refs on the remote that the active session's tick asks about: its data and code branches
  // and, while the live view works here, its live ref. By exact name only (see remoteShas).
  remoteLook(id) {
    const dataRef = `refs/heads/${store.dataBranch(id)}`;
    const codeRef = `refs/heads/${store.codeBranch(id)}`;
    const asked = this.liveOn ? [dataRef, codeRef, liveRefs.liveRef(id)] : [dataRef, codeRef];
    // As long as any other look at the remote may take (git's 60 s): a slow link is not read as offline.
    return net(liveRefs.remoteShas(this.root, asked, { timeoutMs: 60000 }));
  }

  // What the remote holds for the active session, with what the engine was at when it asked:
  // { id, gen, dataHead, shas, err }. Never rejects; with no active session, shas stays null.
  async lookAtRemote() {
    const look = { id: this.active, gen: this.tickGen, dataHead: this.dataHead, shas: null, err: null };
    if (!this.me || !look.id) return look;
    try {
      look.shas = await this.remoteLook(look.id);
    } catch (err) {
      look.err = err;
    }
    return look;
  }

  // `look` (lookAtRemote), when given, is applied only while the engine is where it was when the
  // look was made: the same session, the same data commit, no other tick in between, and not
  // closed. Otherwise nothing is done: the next tick looks again. Without one (setAside), it looks itself.
  async tickBody(look = null) {
    if (!this.me) return;
    if (look && (this.closed || look.id !== this.active || look.gen !== this.tickGen || look.dataHead !== this.dataHead)) return;
    this.tickGen += 1;
    this.rounds += 1;
    try {
      // Asked once per tick, and taken as known for the rest of it (syncSession).
      if (!this.run && heldFolder(this.root)) await this.clearLeftover();
      this.branch = await currentBranch(this.root);
      // With no session active (Conflab may have started offline), every round: the list,
      // and re-attaching when this folder is on a listed session's branch.
      if (!this.active || this.rounds % SESSION_LIST_EVERY === 0) {
        await this.relist();
        await this.refreshPeople();
        if (!this.active) await this.reattach();
      }
      if (this.active) this.asideHere = await codesync.latestAside(this.root, this.active);
      if (this.active) await this.syncSession(look?.id && look.id === this.active ? look : null);
      // A mark local.json would not take (markTaken): tried again, and shown until it is written.
      if (this.markUnsaved) await this.saveMark();
      // clearTaken can queue a write during recovery. A completed tick must
      // leave the same recovery state on disk as the one the page sees.
      await this.localTail;
      this.offline = false;
      this.error = null;
    } catch (err) {
      this.noteFailure(err);
    }
    this.emitIfChanged();
  }

  // `look`: what the tick found on the remote (lookAtRemote), or null to look now.
  async syncSession(look = null) {
    const id = this.active;
    const me = this.me.id;
    // 1. Fetch the shared data only when it moved. The same look says whether someone's
    // running turn has published its progress.
    const dataRef = `refs/heads/${store.dataBranch(id)}`;
    if (look?.err) throw look.err;
    const shas = look?.shas ?? await this.remoteLook(id);
    if ((shas.get(dataRef) ?? null) !== this.dataHead) this.setSnapshot(await store.refresh(this.root, id), id);
    await this.readLive(id, shas.get(liveRefs.liveRef(id)) ?? null);
    const byChatGPT = this.tool === 'chatgpt' || this.snapshot.log.some((e) => e.tool === 'chatgpt');
    return this.quietly(byChatGPT ? 'chatgpt' : 'claude', () => this.stepSession(id, me, shas));
  }

  async stepSession(id, me, shas) {
    // 4. A run of mine while someone else took control: stop it. The same when I still hold control
    // but its turn was ended from another Conflab under my name (its Stop, or an older one's own
    // rule): its reply would not be shared, and the page says so.
    if (this.run) {
      const run = this.run;
      if (this.snapshot.state.holder !== me) {
        this.markTaken(id, run.stint);
        run.stopRequested = true;
        run.handle?.stop();
      } else if (this.snapshot.state.stint === run.stint && Number.isInteger(run.promptSeq)
          && turnEnd(this.snapshot.log, run.promptSeq)) {
        run.stopRequested = true;
        run.handle?.stop();
        this.setProblem(endedElsewhere(run.tool), 'elsewhere');
      }
      return;
    }
    // A reply still waiting to be saved goes first.
    if (this.pending) await this.savePending(this.pending);

    // Changes pushed straight to the session's code from outside Conflab: the code branch on the
    // remote is not where the session says (seen in the same look). The holder takes them in.
    const remoteCode = shas.get(`refs/heads/${store.codeBranch(id)}`) ?? null;
    if (remoteCode && remoteCode !== this.snapshot.state.codeCommit && remoteCode !== this.outsideSkipped) {
      await this.takeOutside(id, remoteCode);
    }

    // 2. Keep the code in step. The head and the branch (read at the start of the tick) are asked
    // once: the code check takes them as known.
    let s = this.snapshot;
    const takenBack = await this.takeBackSave(id);
    const head = await headSha(this.root);
    let status = head === s.state.codeCommit
      ? await codesync.stepStatus(this.root, id, s.state.codeCommit, { head, branch: this.branch })
      : await codesync.catchUp(this.root, id, s.state.codeCommit);
    // Resume only the exact interrupted save of this copy's unanswered prompt.
    // Never infer permission to push from branch ancestry alone.
    const rec = ensureSessionRecord(this.local, id);
    const save = rec.pendingCommit;
    const matches = (x) => {
      const waiting = rules.unansweredPrompt(x);
      return x.state.holder === me && x.state.stint === save.stint && x.state.codeCommit === save.base
        && this.sentHere(waiting) && waiting.seq === save.seq;
    };
    if (save && !this.controlTaken && status.reason === 'ahead' && status.head === save.sha && matches(s)) {
      try {
        const { sha } = await codesync.pushCode(this.root, id, { codeCommit: save.base, expectedHead: save.sha });
        const at = this.now();
        const r = await this.dataUpdate(id, (x) => {
          if (!matches(x)) return NO_CHANGE;
          const end = rules.stopped(x, me, save.stint, sha, at, [...this.moved], rules.unansweredPrompt(x)?.tool);
          // A save put on top of changes from outside (pushTurn): they are the session's code too.
          return end.ok && save.outside ? { ...end, append: [rules.outsideEntry(me, save.outside, at), ...end.append] } : end;
        });
        this.setSnapshot(r.snapshot, id);
        if (r.ok) {
          this.takeMoved();
          await this.forgetConversation(id, save.stint);
        }
        s = this.snapshot;
        status = await codesync.stepStatus(this.root, id, s.state.codeCommit);
      } catch (err) {
        if (err?.code !== 'conflict') throw err;
        // A restart has no pending job to stop. End this interrupted turn
        // below and leave its files here for recovery.
        await this.markTaken(id, save.stint);
      }
    }
    if (save) {
      delete rec.pendingCommit;
      await this.persist();
    }
    this.settleStep(status);

    // 3. A prompt this copy sent with no reply and no run of mine: Conflab was closed mid-turn.
    // One of mine from another copy (or from an older Conflab, which names none) is running
    // elsewhere: it is left alone, and only Stop ends it (stop()).
    // Its file changes, if any, are that turn's (markTaken, before it is ended); with none, the
    // check of the folder clears the mark at once.
    if (s.state.holder === me && this.sentHere(rules.unansweredPrompt(s))) {
      const stint = s.state.stint;
      // Its save was taken back: the files are asked about, as after any turn.
      if (!takenBack) await this.markTaken(id, stint).catch(() => {});
      const at = this.now();
      let cutShort = false;
      const r = await this.dataUpdate(id, (x) => {
        const waiting = rules.unansweredPrompt(x);
        cutShort = this.sentHere(waiting);
        return cutShort ? rules.stopped(x, me, stint, x.state.codeCommit, at, [...this.moved], waiting.tool) : NO_CHANGE;
      });
      this.setSnapshot(r.snapshot, id);
      if (r.ok && cutShort) {
        this.takeMoved();
        await this.forgetConversation(id, stint);
        if (this.liveOn) await liveRefs.remove(this.root, id);   // what that turn may have published
      }
      await this.stepNow();
    }
  }

  // Changes that came in from outside Conflab on the session's code branch (`remoteCode`, as the
  // tick saw it), taken in as the session's code, with one line in the conversation: only by the
  // holder, with no turn running or waiting to be saved (a turn's own save takes them in:
  // pushTurn). The folder then moves on to them as for anyone's turn. A remote branch that is not
  // a later point of the session's code (its history was rewritten) is left as it is, and not
  // fetched again on each tick.
  async takeOutside(id, remoteCode) {
    const me = this.me.id;
    const s = this.snapshot;
    if (s.state.holder !== me || this.run || this.pending || rules.hasUnansweredPrompt(s)) return;
    const outside = await codesync.outsideCommits(this.root, id, s.state.codeCommit);
    if (!outside) {
      this.outsideSkipped = remoteCode;
      return;
    }
    const at = this.now();
    const r = await this.dataUpdate(id, (x) => (x.state.codeCommit === s.state.codeCommit
      ? rules.outside(x, me, x.state.stint, outside.tip, outside, at) : NO_CHANGE));
    this.setSnapshot(r.snapshot, id);
  }

  // A prompt this copy of Conflab sent (its `origin`, R3): only such a turn is ever ended here
  // without a click.
  sentHere(p) {
    return !!p && !!this.copy && p.by === this.me?.id && p.origin === this.copy;
  }

  // My prompt still waiting in `s`, sent by another copy of Conflab under my name (or by an older
  // Conflab, which names none), while this copy runs nothing of its own: that turn is running
  // elsewhere. Null otherwise.
  turnElsewhere(s = this.snapshot) {
    if (!s || !this.me || this.run || this.pending) return null;
    const p = rules.unansweredPrompt(s);
    return p && p.by === this.me.id && p.by === s.state.holder && !this.sentHere(p) ? p : null;
  }

  // The prompt whose turn this computer may watch: the last entry, sent by whoever holds control
  // (someone else, or I in another Conflab), while this computer runs nothing of its own. Null otherwise.
  watchedPrompt(s) {
    const last = s.log[s.log.length - 1];
    return !this.run && last?.kind === 'prompt' && !this.sentHere(last) && last.by === s.state.holder
      && Number.isInteger(last.seq) ? last : null;
  }

  // Someone else's turn in progress, when they publish it. Only from the tick, in the queue,
  // so one read at a time. `sha` is the live ref on the remote, or null.
  async readLive(id, sha) {
    const prompt = this.watchedPrompt(this.snapshot);
    if (!sha || !prompt) {
      await this.dropWatch();
      return;
    }
    if (this.liveSeen && this.liveSeen.id !== id) await this.dropWatch();
    const seen = this.liveSeen;
    const fails = seen?.failed === sha ? seen.fails : 0;
    if (seen?.sha !== sha && fails < LIVE_READ_TRIES) {
      const snap = await liveRefs.read(this.root, id, sha);
      // A snapshot that cannot be used (null) is remembered by its sha like any other, so it
      // is not fetched again. A read that failed (undefined) is tried again on the next ticks,
      // a few times for one sha (a fault that does not clear would cost a fetch every poll),
      // and the snapshot already here stays in view meanwhile.
      // `at` is when this computer read it, by its own clock: the page shows how long ago that
      // was. Kept through a failed read, so a publisher that has stopped still looks stopped.
      this.liveSeen = snap === undefined
        ? { id, sha: seen?.sha ?? null, snap: seen?.snap ?? null, at: seen?.at ?? null, failed: sha, fails: fails + 1 }
        : { id, sha, snap, at: this.now().toISOString() };
    }
    const watch = watchFrom(this.liveSeen.snap, prompt, this.snapshot.state.stint);
    this.watch = watch && { ...watch, seen: this.liveSeen.at };
  }

  // Stops watching, and forgets what was fetched of the live ref here.
  async dropWatch() {
    this.watch = null;
    if (!this.liveSeen) return;
    const { id } = this.liveSeen;
    this.liveSeen = null;
    await liveRefs.forget(this.root, id);
  }

  // A turn cut short: the next prompt starts a fresh conversation from the shared log.
  async forgetConversation(id, stint) {
    sharedLog.record({ local: this.local, sessionId: id, stint, claudeSessionId: '' });
    await this.persist();
  }

  startPolling() {
    if (this.timer || this.closed) return;
    // One at a time. One that falls due meanwhile (a slow link, a slow computer) comes LOOK_REST_MS after
    // it, or at its next turn if that is sooner: a computer that is always late gets a rest too.
    let busy = false;
    let due = false;
    const look = () => {
      due = busy;
      if (busy) return;
      clearTimeout(this.lateTimer);
      busy = true;
      this.tick().finally(() => {
        busy = false;
        if (!due || this.closed) return;
        this.lateTimer = setTimeout(look, LOOK_REST_MS);
        this.lateTimer.unref?.();
      });
    };
    this.timer = setInterval(look, this.local?.pollMs ?? 4000);
    this.timer.unref?.();
    this.liveTimer = setInterval(() => { this.publishLive(); }, LIVE_PUSH_MS);
    this.liveTimer.unref?.();
    if (this.web) this.checkPublic();
    if (this.tool === 'chatgpt' || this.gpt.never) this.gpt.look();
    this.askAccess();
  }

  // At the start, and after a no when the page is in view again (focused). In the background and
  // outside the queue: the answer only sets a line on the page. A push that went through meanwhile
  // knows better; no answer changes nothing.
  async askAccess() {
    this.accessAskedAt = this.bothClocks();
    this.accessAsking = true;
    const { pushes } = this;
    const access = await this.checkAccess(this.root, { signal: this.closing.signal });
    this.accessAsking = false;
    if (this.closed || access === 'unknown' || pushes !== this.pushes) return;
    this.canWrite = access === 'yes';
    this.emitIfChanged();
  }

  // The desktop app's "a newer Conflab exists": { version, url } or null, for this computer's page
  // only. The app keeps it and asks GitHub; the page's dismiss goes back to it as an event.
  setUpdate(update) {
    this.update = update;
    this.emitIfChanged();
  }

  // Light or dark, chosen on the page: the desktop app has it for all its windows. In a browser the page keeps it itself.
  chooseLook(look) {
    if (look === 'light' || look === 'dark') this.emit('look', look);
  }

  dismissUpdate(version) {
    if (!this.update || version !== this.update.version) return;
    this.setUpdate(null);
    this.emit('update-dismissed', version);
  }

  // The session of an invitation pasted in the desktop app. Only a question for the page: nothing is joined by it.
  // One not in the list may have been started since the list was read: it is read again first.
  async setInvite(id) {
    this.invites += 1;
    this.invite = isValidId(id) ? { id, n: this.invites, looked: false } : null;
    this.emitIfChanged();
    if (this.invite && !this.sessionIds.includes(id)) await this.act(() => this.relist()).catch(() => {});   // else a tick finds it
    this.emitIfChanged();
  }

  // The page's answer to invitation n: one that came in meanwhile stays.
  inviteDone(n) {
    if (this.invite?.n === n) this.invite = null;
    this.emitIfChanged();
  }

  async relist() {
    const ids = await this.listSessions();
    this.sessionIds = this.active && !ids.includes(this.active) ? [...ids, this.active].sort() : ids;
    if (this.invite) this.invite.looked = true;
  }

  // Also stops a run in progress: on POSIX Claude runs in its own process group, so
  // Ctrl+C in Conflab's terminal does not reach it by itself.
  close() {
    this.closed = true;
    this.closing.abort();
    this.signInAbort?.abort(closing());
    this.endReading();
    clearTimeout(this.focusTimer);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    clearTimeout(this.lateTimer);
    if (this.liveTimer) clearInterval(this.liveTimer);
    this.liveTimer = null;
    if (this.run) {
      this.run.stopRequested = true;
      this.run.handle?.stop();
      this.run.wake?.();
    }
    if (this.held) {
      this.held.stopRequested = true;
      this.held.handle?.stop();
    }
    this.gpt.close();
    this.claudeLogin?.cancel();
  }

  // ---- the view -------------------------------------------------------------------------

  // The view for the page. `rev` rises each time the content differs from the last view
  // built, so the page can drop a view older than one it already shows (a POST answer
  // that arrives after a newer server-sent event).
  view() {
    const body = this.viewBody();
    const json = JSON.stringify(body);
    if (json !== this.lastBody) {
      this.lastBody = json;
      this.rev += 1;
    }
    return { rev: this.rev, ...JSON.parse(json) };
  }

  viewBody() {
    const s = this.active && this.snapshot ? this.snapshot : null;
    // With no session open because the folder is on a newer one's branch (reattach): why.
    const onNewer = !this.active && this.isNewer(this.branchSession());
    return {
      me: this.me ? { id: this.me.id, name: this.me.name } : null,
      project: {
        name: path.basename(this.root), remote: this.remote, branch: this.branch, canWrite: this.canWrite,
        visibility: this.visibilityView(), github: githubAddress(this.web), key: this.projectKey, trustTold: this.local?.trustTold === true,
      },
      sessions: this.sessionIds.map((id) => ({ id, title: this.titles.get(id) || id, active: id === this.active, newer: this.isNewer(id) })),
      session: s ? this.sessionView(s) : null,
      startWaits: this.startWaits(),
      auth: this.auth,
      signIn: this.signIn,
      ai: this.aiView(),
      // For the chosen AI; null: its own default.
      models: this.tool === 'chatgpt' ? this.gpt.models.map(({ id, name }) => ({ id, name })) : MODEL_NAMES,
      model: (this.tool === 'chatgpt' ? this.gptModel() : this.local?.model) ?? null,
      claudePay: this.local?.claudePay ?? 'subscription',
      update: this.update ?? null,
      appKeepsLook: this.listenerCount('look') > 0,
      // known: null while it is looked for.
      invite: this.invite ? { id: this.invite.id, n: this.invite.n, known: this.sessionIds.includes(this.invite.id) || (this.invite.looked ? false : null) } : null,
      // How the last prompt sent here went: see noteHanded. Numbers only; null before one.
      timings: this.timings ? { ...this.timings } : null,
      claudeProblem: this.claudeProblem,
      claudeMismatch: this.claudeMismatch,
      problemFrom: this.problemFrom,
      offline: this.offline,
      error: this.error ?? (onNewer ? store.NEWER_CONFLAB : null),
      leftover: this.leftover,
      notice: this.moving ?? (this.pending?.offline ? WAITING_TO_SAVE
        : this.overviewFetching && this.waitingBehindFetch > 0 ? UPDATING_PICTURE : null),
      // The stamp of the project picture (B10): the page fetches GET /api/overview when `rev` moves.
      overview: {
        rev: this.overview.rev, state: this.overview.state, checkedAt: this.overview.checkedAt, offline: this.overview.offline,
      },
    };
  }

  history(id, version, before) {
    const s = this.snapshot;
    if (!s || !id || id !== this.active || version !== this.historyVersion) {
      throw new ConflabError('session-changed', 'The conversation changed. Reload it and try again.');
    }
    const end = Number.isSafeInteger(before) && before > 0 ? s.log.findIndex((it) => it.seq === before) : -1;
    if (end < 0) throw new ConflabError('bad-input', 'Choose a message in this session.');
    const start = Math.max(0, end - PAGE_SIZE);
    return { items: this.pageItems(s.log.slice(start, end), s.log[start - 1]?.seq), hasOlder: start > 0 };
  }

  // Log entries as the page gets them, my own replies with what they cost (noteCost) and what Claude
  // Code said when they failed, or what could not be checked here (noteError), where it is known. lost: how many
  // entries before this one cannot be read (their numbers are missing). before: the number of the entry before the first.
  pageItems(entries, before = 0) {
    const { costs = {}, errors = {} } = sessionRecord(this.local, this.active);
    return entries.map((e, i) => {
      const item = itemView(e);
      const lost = e.seq - (i ? entries[i - 1].seq : before) - 1;
      if (lost > 0) item.lost = lost;
      if (e.kind !== 'reply' || e.by !== this.me.id) return item;
      if (Object.hasOwn(costs, e.seq)) item.costUsd = costs[e.seq];
      if (!Object.hasOwn(errors, e.seq)) return item;
      if (e.error) item.error = errors[e.seq];
      else item.text = item.text.replace(NOT_ASKED, () => errors[e.seq]);   // it did not fail
      return item;
    });
  }

  sessionView(s) {
    const meId = this.me.id;
    const rec = sessionRecord(this.local, s.session.id);
    const iAmHolder = s.state.holder === meId;
    const run = this.run;
    // A tick can learn a new target and then fail before checking the folder.
    // Do not reuse a green check that belonged to the previous target.
    const step = this.step?.inStep && this.step.head && this.step.head !== s.state.codeCommit
      ? { ...this.step, inStep: false, reason: 'behind' }
      : this.step ?? { inStep: false, reason: null, files: [] };
    const mine = iAmHolder ? null : s.requests.find((r) => r.person === meId && r.stint === s.state.stint);
    const askedAt = Date.parse(mine?.at);
    const elsewhere = this.turnElsewhere(s) !== null;
    const rows = step.reason === 'local-changes' && step.entries ? askRows(step, rec.held) : null;
    return {
      id: s.session.id,
      title: s.session.title,
      codeBranch: store.codeBranch(this.active),   // a link is made of it: never the one in session.json (G5)
      stint: s.state.stint,
      holder: s.state.holder,
      commit: typeof s.state.codeCommit === 'string' ? s.state.codeCommit.slice(0, 7) : '',
      people: peopleView(s, meId, this.colourMap),
      historyVersion: this.historyVersion,
      hasOlder: s.log.length > PAGE_SIZE,
      items: this.pageItems(s.log.slice(-PAGE_SIZE), s.log.at(-PAGE_SIZE - 1)?.seq),
      iAmHolder,
      canPrompt: iAmHolder && step.inStep && !this.moving && !run && !this.pending && !this.controlTaken && !elsewhere && !this.sending,
      // Also where nobody can work on the code (pass).
      canPass: iAmHolder && (!!step.clash || (step.inStep && !this.controlTaken)) && !this.moving && !run && !this.pending && !elsewhere && !this.sending,
      // A prompt of mine being sent (sendPrompt): { text, phase } until its run has started or the send failed.
      // A start's first prompt shows in the new session only.
      sending: this.sending && (this.sending.session ?? s.session.id) === s.session.id
        ? { text: this.sending.text, phase: this.sending.phase } : null,
      running: !!run,
      // My prompt has been handed to Claude, which has not printed its first line yet.
      starting: !!run && !run.started,
      // A turn of mine running in another Conflab under my name: watched, and Stop ends it.
      elsewhere,
      // A save of mine that keeps failing: Stop ends its turn.
      saveFailed: this.saveFailed(),
      live: run ? {
        text: run.live.text, actions: [...run.live.actions], denials: [...run.live.denials], status: run.live.status,
        trail: run.live.trail.filter(Boolean).map((i) => ({ ...i })), ...toolMark(run.tool),
      } : null,
      watch: this.watchView(s),
      myRequest: mine ? {
        at: mine.at,
        declined: !rules.pendingRequests(s).some((r) => r.person === meId),
        canTakeAt: Number.isFinite(askedAt) ? new Date(askedAt + this.local.takeoverAfterMs).toISOString() : null,
      } : null,
      step: { own: rows && !step.half && !this.controlTaken ? ownView(rows, rec.held) : null,
        head: step.head?.slice(0, 7) ?? '', inStep: step.inStep, reason: step.reason, names: this.namesText(step), ahead: !!step.ahead, files: namesOf(rows ? rows.flatMap((r) => (r.was ? [r.was, r.name] : [r.name])) : step.files), way: { files: [...(step.way?.files ?? [])], ignored: !!step.way?.ignored },
        half: namesOf(step.half ?? []),
        busyText: step.busy ? codesync.busyText(step.busy, 'come back to this message') : step.together ? togetherText(step.together) : '' },
      canReview: iAmHolder && !this.moving && !this.controlTaken && !this.pending && !run && !elsewhere
        && ((step.reason === 'local-changes' && !step.half) || !!step.ahead),
      // What Set aside put away here and is still there: when, and which.
      aside: this.asideHere ? { at: this.asideHere.at, sha: this.asideHere.sha.slice(0, 7) } : null,
      moving: !!this.moving,
      controlTaken: this.controlTaken,
      catchUp: buildCatchUp(s.log, rec.lastSeenSeq, meId, s.people),
      lastSeenSeq: rec.lastSeenSeq,
      wroteKept: { ...rec.wroteKept },
      ...listView(s),
      suggestions: suggestionsView(s, meId),
      checks: checksView(s),
      checkHere: this.checkHere(),
      lostAtEnd: Math.max(0, (s.logEnd ?? 0) - (s.log.at(-1)?.seq ?? 0)),
    };
  }

  // The watched turn, only while its prompt is still the one waiting in this copy of the
  // session: once the reply (or a stopped entry) is here, by whatever path, it is gone.
  watchView(s) {
    const w = this.watch;
    const prompt = w && this.watchedPrompt(s);
    if (!prompt || prompt.seq !== w.promptSeq || prompt.by !== w.by || s.state.stint !== w.stint) return null;
    return { by: w.by, at: w.at, seen: w.seen, status: w.status, trail: w.trail.map((i) => ({ ...i })), ...toolMark(w.tool) };
  }
}
