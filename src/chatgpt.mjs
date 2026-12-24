// This person's ChatGPT in one project, as the engine uses it: the sign-in (which the desktop app
// keeps, chatgpt-login.mjs), Codex and its models (codex.mjs), and why a prompt cannot be sent now.
//
// Nothing here starts a program or asks the app anything before look() or ready() is called: a
// person who uses Claude never causes a Codex process or a question from the key store. No call
// rejects unless it says so: the app ends every wait with an error when Conflab closes.
import { ConflabError } from './errors.mjs';
import { TEXT } from './chatgpt-login.mjs';
import { codexModels, findCodex, refusedHere } from './codex.mjs';
import { settingsProblem } from './contain.mjs';
import * as windowsCheck from './windows-check.mjs';

const NEEDS_APP = 'ChatGPT needs the Conflab app. In a terminal, Conflab works with Claude.';
const UNEXPECTED = 'Conflab could not ask for your ChatGPT sign-in. Try again.';
const UNREADABLE = 'Conflab could not read this project\'s Git settings, so it does not send prompts to ChatGPT here.';
// The way there is OpenAI's own (help.openai.com, "Using your ChatGPT plan in other apps and sites").
const NOT_CONFIRMED = 'Your sign-in is deleted on this computer, but OpenAI did not confirm that it has ended. To end it yourself, go in ChatGPT to '
  + 'Settings > Security and login > Login connections > Sign in with ChatGPT > Conflab > Manage connection > Disconnect.';
const SILENT = 'The key store of this computer, where your ChatGPT sign-in is kept, does not answer. '
  + 'Look for a question from your computer and answer it, or restart Conflab. Then send the prompt again.';
// How long a prompt waits for the sign-in. The person may be typing a password for the key store.
const READY_MS = 60000;
const ENDS = {
  refused: { state: 'failed', text: 'The sign-in was not allowed in the browser.' },
  'timed-out': { state: 'failed', text: 'The sign-in took too long, so Conflab ended it. Try again.' },
  cancelled: { state: 'cancelled', text: null },
};
export const AT_REST = { state: 'idle', text: null };
// Whether this Windows computer was checked: 'needed' | 'running' | 'no'. why, result: windows-check.mjs.
const UNCHECKED = { state: 'needed', step: null, why: null, result: null };

// Only words meant for people are shown.
const words = (err) => (err instanceof ConflabError ? err.message : UNEXPECTED);

export class ChatGPT {
  // root: the project. login: the app's sign-in (launch.mjs), or null in a terminal. changed(): something
  // here is new. platform and checker: for tests.
  constructor({ root, login, env, changed, platform = process.platform, checker = windowsCheck }) {
    this.platform = platform;
    this.checker = checker;
    this.checked = false;     // on Windows: this computer passed the check, as it is now
    this.check = UNCHECKED;
    this.closing = new AbortController();
    this.root = root;
    this.login = login;
    this.env = env;
    this.changed = changed;
    this.codexPath = null;
    this.codexError = null;
    this.models = [];         // [{ id, name, isDefault }]
    this.readyMs = READY_MS;
    this.status = null;       // the app's last answer; null: not asked yet
    this.statusError = null;
    this.refused = null;      // { trouble, text }: why OpenAI did not take the sign-in in the last run
    this.settings = null;     // why this project gets no prompt: git's settings would start its files
    this.runs = 0;            // Codex programs with a prompt, or waiting for one, that have not ended
    this.given = null;        // the access token Codex was given last: only ever compared, here and at the login
    this.ranOut = null;       // one that stopped working during a run: the next run asks for a new one
    this.signIn = AT_REST;
    this.signOutNote = null;  // OpenAI did not confirm a sign-out; until the person has read it
    this.firstTime = false;
    this.looking = null;
    // The app tells of a change made anywhere, so also of a sign-in in another window.
    this.stopListening = login?.onChange?.((status) => { this.refused = null; this.learn(status); }) ?? null;
  }

  get home() { return this.login?.home ?? null; }
  get windows() { return this.platform === 'win32' && this.login !== null; }

  // Why ChatGPT cannot be used on this computer (yet), or null.
  get never() { return this.login ? refusedHere(this.platform, this.checked) : NEEDS_APP; }

  // On Windows: whether a pass is kept that holds for this computer, this Windows, this Codex and this check.
  // Asked before each prompt: Codex can have been updated since. Rejects never.
  async learnPass() {
    if (!this.windows || this.check.state === 'running') return;
    let holds = false;
    try {
      // What a check left that was ended in the middle.
      this.tidied ??= this.checker.finishChecks(this.home, { env: this.env });
      await this.tidied.catch(() => {});
      await this.find();
      const pass = this.codexPath ? (await this.login.pass())?.text ?? null : null;
      holds = pass !== null && pass === this.checker.passFor(await this.checker.thisComputer({ codexPath: this.codexPath, env: this.env }));
    } catch { /* not known: then it does not hold */ }
    if (holds === this.checked || this.check.state === 'running') return;
    this.checked = holds;
    this.check = UNCHECKED;
    this.changed();
  }

  // Checks this computer, in the background. A pass is kept by the app; a "no" takes an older one away.
  checkHere() {
    if (!this.windows || this.checked || this.check.state === 'running') return;
    this.check = { ...UNCHECKED, state: 'running' };
    this.changed();
    this.checking = (async () => {
      await this.find();
      if (!this.codexPath) return UNCHECKED;
      const step = (text) => { this.check = { ...this.check, step: text }; this.changed(); };
      const r = await this.checker.checkComputer({ codexPath: this.codexPath, home: this.home, env: this.env, signal: this.closing.signal, step });
      if (this.closing.signal.aborted) return UNCHECKED;
      // One that cannot be kept holds until Conflab closes.
      await this.login.keepPass({ text: r.passed ? r.pass : null }).catch(() => {});
      this.checked = r.passed;
      return { state: r.passed ? 'passed' : 'no', step: null, why: r.why, result: r.result };
    })().catch(() => UNCHECKED).then((end) => {
      this.check = end;
      this.changed();
      if (this.checked) this.look();
    });
  }
  get account() { return this.status?.accounts?.find((a) => a.active)?.key ?? null; }

  learn(status) {
    this.status = status;
    this.statusError = null;
    this.changed();
  }

  async read() {
    try {
      this.learn(await this.login.status());
    } catch (err) {
      this.statusError = words(err);
      this.changed();
    }
  }

  async find() {
    if (this.codexPath) return;
    try {
      this.codexPath = await findCodex({ env: this.env });
      this.codexError = null;
    } catch (err) {
      this.codexError = words(err);
    }
    this.changed();
  }

  async checkSettings() {
    const before = this.settings;
    this.settings = (await settingsProblem(this.root).catch(() => new ConflabError('project-settings', UNREADABLE)))?.message ?? null;
    if (this.settings !== before) this.changed();
  }

  // ChatGPT was chosen, or is looked for again: Codex, its models and the sign-in are looked for. In
  // the background: the key store may be asking the person. One look at a time.
  look() {
    if (!this.login) return Promise.resolve();
    this.looking ??= this.learnPass().then(() => (this.never ? this.read()      // only for a sign-in that is still stored
      : Promise.all([this.read(), this.checkSettings(), this.find().then(async () => {
        if (!this.codexPath || this.models.length) return;
        this.models = await codexModels({ codexPath: this.codexPath, home: this.home, env: this.env }).catch(() => []);
        this.changed();
      })]))).finally(() => { this.looking = null; });
    return this.looking;
  }

  // The page is in view again. After a sign-in that OpenAI did not take, the person may have signed
  // in once more in another window; with the same account the app has no change to tell of, and only
  // the token is another.
  async again() {
    if (!this.refused) return;
    const now = await this.login.accessToken({ rejected: null }).catch(() => null);
    // For the app a question for a token is a run, which keeps a sign-out waiting. This one is none.
    if (!this.runs) this.login.ended?.().catch(() => {});
    if (!this.refused || !now?.token || now.token === this.given) return;
    this.refused = null;
    this.changed();
  }

  // Before a prompt. -> why it cannot be sent, or null. Rejects with the signal's reason when that
  // ends the wait: a key store may never answer. What it answers later is still taken in.
  async ready(signal) {
    if (!this.never) {
      let timer;
      let stop;
      const looked = Promise.all([this.read(), this.learnPass().then(() => this.find()), this.checkSettings()]).then(() => this.looking).then(() => true);
      try {
        const answered = await Promise.race([looked, new Promise((resolve, reject) => {
          timer = setTimeout(resolve, this.readyMs, false);
          stop = () => reject(signal.reason);
          signal?.addEventListener('abort', stop);
        })]);
        if (!answered) this.statusError = SILENT;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      }
    }
    this.refused = null;      // tried again: OpenAI has the last word
    return this.problem();
  }

  // What Codex is told to use when no model was chosen: a conversation that goes on keeps the model it had.
  get defaultModel() { return this.models.find((m) => m.isDefault)?.id ?? null; }

  problem() {
    if (this.never) return this.never;
    if (this.status?.unavailable) return TEXT['no-safe-place'];
    if (this.codexError) return this.codexError;
    if (this.statusError) return this.statusError;
    if (!this.status) return null;          // not known yet
    if (this.status.needsSignIn) return TEXT['chatgpt-sign-in-again'];
    if (!this.status.signedIn) return TEXT['chatgpt-signed-out'];
    if (!this.status.planUse) return TEXT['chatgpt-plan-off'];
    return this.settings ?? this.refused?.text ?? null;
  }

  // A token for a run, for Codex only. rejected: the one OpenAI did not take. Rejects with the
  // login's own words.
  async token(rejected = null) {
    if (!this.runs) throw new ConflabError('chatgpt-signed-out', TEXT['chatgpt-signed-out']);   // it has ended
    const { token } = await this.login.accessToken({ rejected: rejected ?? this.ranOut });
    this.ranOut = null;
    this.given = token;
    return token;
  }

  // start() starts a Codex, which may ask for a token until it has ended. The app keeps the sign-in from
  // being ended in another project's window for as long, and is told when the last one is over.
  using(start) {
    this.runs += 1;
    const over = () => {
      this.runs -= 1;
      if (!this.runs) this.login.ended?.().catch(() => {});
    };
    try {
      const handle = start();
      handle.done.then(over, over);
      return handle;
    } catch (err) {
      over();
      throw err;
    }
  }

  // How a run ended. One that the sign-in was the trouble of makes the page ask for it: a renewed
  // token was not taken either (startRun).
  ran({ ok, error, errorCode }) {
    if (ok) this.refused = null;
    else if (errorCode === 'not-signed-in') this.refused = { trouble: 'sign-in', text: error };
    else if (errorCode === 'plan-refused') this.refused = { trouble: 'plan', text: error };
    else if (errorCode?.startsWith('chatgpt-') || errorCode === 'safe-place-busy') this.read();
  }

  // Opens the sign-in in the person's browser and returns at once. account: another account of
  // theirs, by its key, or 'new'; null: the one in use.
  start(account) {
    if (this.signIn.state === 'waiting') return;
    this.signIn = { state: 'waiting', text: null };
    this.changed();
    this.login.start({ account }).then(async (r) => {
      if (r.outcome !== 'signed-in') return ENDS[r.outcome];
      this.refused = null;
      if (r.planUse && r.firstTime) this.firstTime = true;
      await this.read();
      return AT_REST;
    }).catch((err) => ({ state: 'failed', text: words(err) })).then((end) => {
      this.signIn = end;
      this.changed();
    });
  }

  cancel() {
    if (this.signIn.state === 'waiting') this.login.cancel().catch(() => {});
  }

  // Whether a sign-in from before is stored where ChatGPT is refused. There is one, too, when it cannot be read.
  get kept() {
    const s = this.status;
    return this.never !== null && (this.statusError !== null || s?.unavailable === true || s?.needsSignIn === true || s?.accounts?.length > 0);
  }

  // Rejects with the login's own words when nothing was signed out. Where ChatGPT is refused, no account is
  // of use any more: all of them are ended, and with the last one the stored sign-in is deleted.
  async signOut(account) {
    const keys = this.never ? this.status?.accounts?.map((a) => a.key) ?? [] : [account];
    let revoked = true;
    for (const key of keys.length ? keys : [null]) revoked = (await this.login.signOut({ account: key })).revoked && revoked;
    this.signIn = AT_REST;
    if (!revoked) this.signOutNote = NOT_CONFIRMED;
    this.refused = null;
    await this.read();
  }

  view() {
    const s = this.status;
    const why = this.never ?? (s?.unavailable ? TEXT['no-safe-place'] : null);
    return {
      offered: why === null,
      why,
      kept: this.kept,
      known: this.never !== null || s !== null || this.statusError !== null,
      found: this.codexPath ? true : this.codexError ? false : null,
      signedIn: s?.signedIn === true,
      needsSignIn: s?.needsSignIn === true,
      planUse: s?.planUse === true,
      trouble: this.statusError ? 'no-answer' : this.refused?.trouble ?? null,
      label: s?.label ?? null,
      accounts: (s?.accounts ?? []).map(({ key, label, active, signedIn }) => ({ key, label, active, signedIn })),
      ready: !!this.codexPath && !!s && this.problem() === null,
      firstTime: this.firstTime,
      signIn: { ...this.signIn },
      signOutNote: this.signOutNote,
      // Only on Windows, where ChatGPT is being tried out: the check of this computer.
      check: this.windows ? { ...this.check, state: this.checked ? 'passed' : this.check.state } : null,
    };
  }

  close() {
    this.stopListening?.();
    this.closing.abort();
    this.cancel();
  }
}
