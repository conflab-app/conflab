// The ChatGPT sign-in in the app. The one login (src/chatgpt-login.mjs) lives in the main process,
// over Electron's safeStorage; each project's process asks for what it needs by message:
//   to the app:   { type: 'chatgpt', id, ask, options? }       ask and options: REQUESTS below
//   from the app: { type: 'chatgpt', id, answer } | { type: 'chatgpt', id, error: { code, text } }
//                 | { type: 'chatgpt', status }                to every project, when it changed
// Only the known parts of an answer cross (SHOWN): an access token when asked for one, never the
// token that renews it. This file knows nothing about windows.
import fsp from 'node:fs/promises';
import path from 'node:path';

const SIGN_IN_ORIGIN = 'https://auth.openai.com';
// Over the 30 seconds a renewal may wait for OpenAI.
const IDLE_MS = 35000;
const TEXT_MAX = 100000;
// Shown when the app ends and a renewed sign-in could not be written down.
export const NOT_SAVED = {
  message: 'Conflab could not save your ChatGPT sign-in.',
  detail: 'You may have to sign in with ChatGPT again the next time. Check that there is space left on this computer\'s disk.',
};
const PLAIN = { code: 'chatgpt-failed', text: 'Something went wrong with the ChatGPT sign-in. Try again.' };

// ---- The key store ---------------------------------------------------------------------------

// What Electron puts before bytes it encrypted with a key from a key store on Linux: v11 for the
// Secret Service and KWallet, v12 for the desktop portal. Its fallback, a password anyone can read
// in Chromium's source, is v10 (posix_key_provider.cc). isAsyncEncryptionAvailable() is true for
// that one too, and getSelectedStorageBackend() is about the synchronous calls.
const LINUX_KEY_STORES = ['v11', 'v12'];

// The login's `protect`. saved() says whether there is a sign-in on disk, starting() whether the
// person is signing in now. With neither there is nothing to protect, and the key store is not
// asked: on a Mac that can bring up a question about the keychain.
export function safeKeeping(safeStorage, { saved, starting, platform = process.platform }) {
  const isProtected = (bytes) => platform !== 'linux' || LINUX_KEY_STORES.includes(bytes.toString('latin1', 0, 3));
  const encrypt = async (text) => {
    const bytes = await safeStorage.encryptStringAsync(text);
    if (!isProtected(bytes)) throw new Error('no key store');
    return bytes;
  };
  return {
    async available() {
      const kept = await saved();
      if (!kept && !starting()) return true;
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
      // That is also true when the person refused the keychain, so try it, before the browser opens.
      let bytes;
      try {
        bytes = await safeStorage.encryptStringAsync('Conflab');
      } catch {
        if (kept) return true;     // decrypt() then says it is busy
        throw Object.assign(new Error('refused'), { isTemporarilyUnavailable: true });
      }
      return isProtected(bytes);
    },
    encrypt,
    async decrypt(bytes) {
      try {
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(bytes);
        return { text: result, renew: shouldReEncrypt === true };
      } catch (err) {
        // Electron says this in the message only.
        const busy = /temporarily unavailable/i.test(String(err?.message));
        throw Object.assign(new Error('not decrypted'), { isTemporarilyUnavailable: busy });
      }
    },
  };
}

// The login's `openBrowser`: OpenAI's sign-in host, nothing else.
export function signInPage(openExternal) {
  return async (address) => {
    const url = URL.canParse(address) ? new URL(address) : null;
    if (url?.origin !== SIGN_IN_ORIGIN || url.username || url.password) throw new Error('not the sign-in page');
    await openExternal(url.href);
  };
}

// ---- The messages ----------------------------------------------------------------------------

// Every request, with the options it may carry: text, or null.
const REQUESTS = new Map([
  ['status', []], ['start', ['account']], ['cancel', []], ['accessToken', ['rejected']], ['ended', []], ['signOut', ['account']],
  ['pass', []], ['keepPass', ['text']],
]);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isOption = (v) => v === null || v === undefined || (typeof v === 'string' && v !== '' && v.length <= TEXT_MAX);
function isRequest(m) {
  const known = isObject(m) && m.type === 'chatgpt' && Number.isSafeInteger(m.id) && m.id > 0 ? REQUESTS.get(m.ask) : undefined;
  const options = m?.options ?? {};
  return known !== undefined && isObject(options)
    && Object.entries(options).every(([name, v]) => known.includes(name) && isOption(v));
}

const pick = (from, names) => Object.fromEntries(names.filter((n) => from[n] !== undefined).map((n) => [n, from[n]]));
const SHOWN = {
  status: (s) => ({
    ...pick(s, ['signedIn', 'unavailable', 'label', 'needsSignIn', 'planUse']),
    ...(s.accounts ? { accounts: s.accounts.map((a) => pick(a, ['key', 'label', 'active', 'signedIn'])) } : {}),
  }),
  start: (r) => pick(r, ['outcome', 'planUse', 'firstTime']),
  cancel: () => undefined,
  accessToken: (r) => pick(r, ['token', 'expiresAt']),
  ended: () => undefined,
  signOut: (r) => pick(r, ['revoked']),
  pass: (r) => pick(r, ['text']),
  keepPass: () => undefined,
};

// ---- In the app ------------------------------------------------------------------------------

// login: src/chatgpt-login.mjs, which the app loads from its own copy of Conflab. Made once the app
// is ready. Returns:
//   connect(post)  for one project's process: take(message) from it, close() when it closes or ended
//   busy, idle(ms) whether something that changes the sign-in is under way or not saved, and the wait
//                  for its end. Quitting in the middle of a renewal would cost the person their sign-in.
//                  idle resolves to false when a renewed one could not be saved (NOT_SAVED).
// A project works with ChatGPT from its first question for a token until it says `ended`, or is gone:
// that is all this process knows of a prompt, and enough, as no Codex has a token without asking here.
export function keepSignIn({ login: module, folder, safeStorage, openExternal, platform }) {
  const links = new Set();
  const working = new Set();
  let leaving = null;       // a sign-out under way
  let starter = null;       // the project whose sign-in is open in the browser
  const file = path.join(folder, module.SIGN_IN_FILE);
  const passFile = path.join(folder, 'windows-check.bin');
  const login = module.chatgptLogin({
    folder,
    protect: safeKeeping(safeStorage, {
      saved: () => fsp.lstat(file).then(() => true, () => false),
      starting: () => starter !== null,
      platform,
    }),
    openBrowser: signInPage(openExternal),
  });

  // One look at a time, so that an older one never comes in after a newer one.
  let last = null;
  let turn = Promise.resolve();
  function status({ after = false } = {}) {
    const next = turn.then(async () => {
      const found = SHOWN.status(await login.status());
      const text = JSON.stringify(found);
      const changed = text !== last && (last !== null || after);
      last = text;
      if (changed) for (const link of links) link.post({ type: 'chatgpt', status: found });
      return found;
    });
    turn = next.catch(() => {});
    return next;
  }

  const run = {
    status: () => status(),
    async start(link, options) {
      if (starter) return login.start(options);   // says that one is open already
      starter = link;
      try { return await login.start(options); } finally { starter = null; }
    },
    // Only its own: a click in another window must not end it.
    async cancel(link) { if (starter === link) login.cancel(); },
    async accessToken(link, options) {
      link.working = true;
      await leaving;          // it may be ending the very token this would give
      return login.accessToken(options);
    },
    async ended(link) { link.working = false; },
    async signOut(link, options) {
      if ([...links].some((l) => l !== link && l.working)) {
        throw Object.assign(new Error(module.TEXT['chatgpt-in-use']), { name: 'ConflabError', code: 'chatgpt-in-use' });
      }
      const out = login.signOut(options);
      const over = out.then(() => {}, () => {});
      leaving = over;
      try { return await out; } finally { if (leaving === over) leaving = null; }
    },
    // On Windows: what the check of this computer for ChatGPT ended with (src/windows-check.mjs), as text, or
    // null. Encrypted by this process, so a file that a project's code writes in its place says nothing; the
    // folder is closed to every command of ChatGPT.
    async pass() {
      try { return { text: (await safeStorage.decryptStringAsync(await fsp.readFile(passFile))).result }; } catch { return { text: null }; }
    },
    async keepPass(link, { text = null }) {
      await fsp.rm(passFile, { force: true });
      if (text === null) return;
      await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
      await fsp.writeFile(passFile, await safeStorage.encryptStringAsync(text), { mode: 0o600 });
    },
  };
  const CHANGES = ['start', 'accessToken', 'signOut'];

  async function answer(link, { id, ask, options }) {
    let reply;
    try {
      reply = { answer: SHOWN[ask](await run[ask](link, options ?? {})) };
    } catch (err) {
      // A ConflabError's text is meant for people; anything else may name a file.
      reply = { error: err?.name === 'ConflabError' ? { code: String(err.code), text: err.message } : PLAIN };
    }
    if (links.has(link)) link.post({ type: 'chatgpt', id, ...reply });
  }

  function connect(post) {
    const link = { post, working: false };
    const waiting = new Set();
    links.add(link);
    return {
      take(m) {
        if (!links.has(link) || !isRequest(m) || waiting.has(m.id)) return;
        waiting.add(m.id);
        const work = answer(link, m).finally(() => {
          waiting.delete(m.id);
          working.delete(work);
          if (CHANGES.includes(m.ask)) status({ after: true }).catch(() => {}); // the next question gets the error
        });
        if (CHANGES.includes(m.ask)) working.add(work);
      },
      close() {
        links.delete(link);
        if (starter === link) login.cancel();
      },
    };
  }

  return {
    connect,
    get busy() { return working.size > 0 || login.unsaved(); },
    async idle(ms = IDLE_MS) {
      let timer;
      await Promise.race([Promise.all(working).then(() => login.close()), new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
      clearTimeout(timer);
      return !login.unsaved();
    },
  };
}

// ---- In a project's process ------------------------------------------------------------------

// `chatgpt` is what the engine gets: the login's own functions, each a promise, and
// onChange(listener), called with the new status; it returns a function that takes the listener off.
// take(message) is for what comes from the app. close() ends every wait.
export function signInFromApp({ post, ConflabError }) {
  const waiting = new Map();   // id -> { resolve, reject }
  const listeners = new Set();
  let id = 0;
  let closed = false;
  const closing = () => new ConflabError('chatgpt-closing', 'Conflab is closing.');
  const plain = ({ code, text }) => new ConflabError(code, text);

  const ask = (name) => (options = {}) => new Promise((resolve, reject) => {
    id += 1;
    const request = { type: 'chatgpt', id, ask: name, options };
    if (closed) return reject(closing());
    if (!isRequest(request)) return reject(plain(PLAIN));   // the app would not answer it
    waiting.set(id, { resolve, reject });
    post(request);
  });

  return {
    chatgpt: {
      ...Object.fromEntries([...REQUESTS.keys()].map((name) => [name, ask(name)])),
      onChange(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    take(m) {
      if (m.status) {
        for (const listener of listeners) listener(m.status);
        return;
      }
      const asked = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) asked?.reject(plain(m.error)); else asked?.resolve(m.answer);
    },
    close() {
      closed = true;
      for (const { reject } of waiting.values()) reject(closing());
      waiting.clear();
    },
  };
}
