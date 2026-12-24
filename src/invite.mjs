// "Join a friend": the last line of the invitation, which names a project and one of its sessions. It gives nobody
// access and holds no address to go to, no key and nothing of the conversation. Whoever pastes it only ever has it
// compared with the projects on their own computer. No I/O.
import { isValidId } from './ids.mjs';
import { webAddress } from './visibility.mjs';

const WORD = 'Conflab invite:';
const PROJECT = /^[a-z0-9][a-z0-9.-]*(?::\d{1,5})?(?:\/[\w.~-]+)+$/i;
const PASTED_MAX = 20000;

// A folder of a server, as somebody's own computer or a server at home has it.
const FOLDER = /^\/*(?:~|users\/|home\/|root\/|volumes?\d*\/|mnt\/|srv\/|var\/|opt\/|[a-z]:)/i;
const pathOf = (url) => /^(?:[a-z][a-z0-9+.-]*:\/\/[^/]*|[^/]*?:)(.*)$/i.exec(String(url).trim())?.[1] ?? '';

// A project by its shared copy, however this computer reaches it (https or ssh, with or without a sign-in in the
// address): "github.com/owner/name". null: it is on no host that others know by that name (a computer at home, a name
// of one's own from the ssh settings), or its address says more than that (a folder with somebody's name).
export function projectKey(originUrl) {
  const key = plainKey(originUrl);
  const host = key?.split('/')[0].replace(/:\d+$/, '');
  return !key || !/\.[a-z][a-z0-9-]*$/i.test(host) || /\.(?:local|lan|home|internal|localdomain|arpa)$/i.test(host) || FOLDER.test(pathOf(originUrl)) ? null : key;
}

// Whether a copy with this origin is one of the project an invitation names. A name of one's own for the host
// ("git@github-work:owner/name", for a second account) says nothing about which host it is: owner and name must do.
export function isCopyOf(originUrl, project) {
  if (projectKey(originUrl) === project) return true;
  const key = plainKey(originUrl);
  if (!key || /^https?:/i.test(String(originUrl).trim()) || key.split('/')[0].includes('.')) return false;
  const path = (k) => k.slice(k.indexOf('/')).toLowerCase();
  return path(key) === path(project);
}

function plainKey(originUrl) {
  const web = webAddress(originUrl);
  if (!web) return null;
  const key = web.replace(/^https?:\/\//i, '').replace(/^(?:www|ssh)\.(github\.com)(?::\d+)?\//i, '$1/').replace(/\/{2,}/g, '/').replace(/\.git$/i, '');
  if (!PROJECT.test(key) || key.length > 300 || key.split('/').some((p) => /^\.+$/.test(p))) return null;
  // GitHub takes capitals and small letters for the same; another host may not.
  return /^github\.com\//i.test(key) ? key.toLowerCase() : key.replace(/^[^/]+/, (host) => host.toLowerCase());
}

export const inviteLine = (project, session) => (project && isValidId(session) ? `${WORD} ${project} ${session}` : null);

// The invitation in what somebody pasted: the whole message or only its last line, as a chat program may have
// changed it (line ends, marks around it, an address made of the project). -> { project, session }, or null, also for
// two that differ.
export function readInvite(text) {
  if (typeof text !== 'string') return null;
  const found = new Map();
  const pasted = text.slice(-PASTED_MAX).replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/[\s\u00a0]+/g, ' ');
  for (const [, address, session] of pasted.matchAll(/Conflab invite:[ *_`]*<?((?:https?:\/\/)?[^\s<>*`]+)>?[ *_`]+([a-z0-9-]+)/gi)) {
    const plain = address.replace(/^https?:\/\//i, '');
    const project = PROJECT.test(plain) ? projectKey(`https://${plain}`) : null;
    const id = session.toLowerCase();
    if (project && isValidId(id)) found.set(`${project} ${id}`, { project, session: id });
  }
  return found.size === 1 ? [...found.values()][0] : null;
}
