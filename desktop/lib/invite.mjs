// "Join a friend" in the welcome window: which copy on this computer the invitation is for. Git is only asked where
// a folder's shared copy is: nothing goes to the internet and nothing changes.
import { execFile } from 'node:child_process';

const ASK_MS = 10000;

// -> { root, origin } of the project in `folder`, or null.
export async function readCopy(folder, env, run = execFile) {
  const ask = (args) => new Promise((resolve) => {
    run('git', ['-C', folder, ...args], { env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout: ASK_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => resolve(err ? null : String(stdout).replace(/\r?\n$/, '') || null));
  });
  const [root, origin] = await Promise.all([ask(['rev-parse', '--show-toplevel']), ask(['remote', 'get-url', 'origin'])]);
  return root && origin ? { root, origin } : null;
}

// invite: src/invite.mjs. recent(): the folders opened before. read(folder): readCopy with this app's environment.
export function invites({ invite, recent, read }) {
  let asked = null;       // { project, session, copies }: the last invitation that was read
  const words = {
    unread: 'Conflab cannot find an invitation in this. Copy the whole message your friend sent, also its last line, and paste it again.',
    none: 'Paste the invitation first.',
    noCopy: 'This folder is no copy of a project on GitHub. Choose the folder that "git clone" made.',
    other: (key) => `This folder is a copy of ${key ?? 'another project'}, not of ${asked.project}.`,
  };
  return {
    // -> { ok, project, session, copies, clone } or { ok: false, message }
    async check(text) {
      asked = null;
      const found = invite.readInvite(text);
      if (!found) return { ok: false, message: words.unread };
      const copies = [];
      for (const copy of await Promise.all((await recent()).map((f) => read(f)))) {
        if (copy && invite.isCopyOf(copy.origin, found.project) && !copies.includes(copy.root)) copies.push(copy.root);
      }
      asked = { ...found, copies };
      return { ok: true, ...asked, clone: this.clone() };
    },
    // What makes a copy. Only for GitHub: elsewhere the way to the project is not known.
    clone: () => (asked?.project.startsWith('github.com/') ? `git clone https://${asked.project}.git` : null),
    // folder: one of `copies`, or one the person chose in the folder window. -> { ok, root, session } or { ok: false, message }
    async choose(folder) {
      if (!asked) return { ok: false, message: words.none };
      const copy = await read(folder);
      if (!copy) return { ok: false, message: words.noCopy };
      if (!invite.isCopyOf(copy.origin, asked.project)) return { ok: false, message: words.other(invite.projectKey(copy.origin)) };
      return { ok: true, root: copy.root, session: asked.session };
    },
    offers: (folder) => asked?.copies.includes(folder) === true,
  };
}
