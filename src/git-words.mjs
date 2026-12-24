// What Git or GitHub said when it stopped, as a person can read it: what is wrong, and what to do. Git's own words stay
// behind "Details" on the page. Texts must fit in what the page shows of an error (Engine.shown: 500 characters).

export const EMAIL_BLOCKED = 'GitHub did not take this project\'s code: it was saved with your private email address, and your GitHub account blocks that. '
  + 'Open https://github.com/settings/emails and untick "Block command line pushes that expose my email" (everyone who can open the project can then see it). '
  + 'Or keep it private: give Git the "noreply" address from that page with git config user.email "<address>", and save one more change with git commit. Then try again.';
export const OFFLINE = 'GitHub could not be reached. Check the internet connection, then try again.';
export const TOO_SLOW = 'GitHub took too long to answer, so Conflab stopped waiting. Check the internet connection, then try again.';

// The first that fits; those with `true` can come from Git alone, the others only from the shared copy (a file's name can
// look like one of them). GitHub's codes: docs.github.com, "Troubleshooting" of pushes, and what its servers answer.
const KNOWN = [
  [/error: GH007|email privacy restrictions/i, EMAIL_BLOCKED],
  [/error: GH009|push cannot contain secrets|secret scanning/i, 'GitHub did not take this project\'s code: it found something that looks like a password or a key in it. '
    + 'Take it out of the files and out of the saved changes, and make a new key. Details says which file it is.'],
  [/error: GH001|exceeds GitHub's file size limit|large files detected/i, 'GitHub did not take this project\'s code: a file in it is larger than GitHub allows (100 MB). Details says which one. Take it out of the saved changes, then try again.'],
  [/without `?workflows?`? (?:scope|permission)/i, 'GitHub did not take this project\'s code: it has files in .github/workflows, and the way Git is signed in on this computer may not change those. '
    + 'If you use GitHub\'s "gh" program, run "gh auth refresh -s workflow" in a terminal, then try again.'],
  [/archived so it is read-only|repository was archived/i, 'This project is archived on GitHub: it can be read, but not changed. Its owner can end that at the bottom of the project\'s Settings on GitHub.'],
  [/SAML (?:SSO|enforcement)|SAML single sign-on|enabled or enforced SAML/i, 'The organisation this project belongs to asks for its own sign-in (single sign-on). Details has GitHub\'s link for it. Follow it, then try again.'],
  [/error: GH0(?:06|13)|protected branch|repository rule violations/i, 'GitHub\'s rules for this project did not allow it. Ask the project\'s owner to let branches that start with "conflab/" and "conflab-data/" be made and changed. Details says which rule it was.'],
  [/permission to \S+ denied|write access to repository not granted|returned error: 403/i, 'GitHub did not let you change this project. Ask its owner to add you as a collaborator. '
    + 'If you were added already, Git on this computer may be signed in with another GitHub account.'],
  [/repository not found|repository '[^']*' not found/i, 'GitHub cannot find this project. It may have been deleted or renamed, or Git on this computer is signed in with an account that may not see it. Open the project on GitHub to check.'],
  [/permission denied \(publickey|too many authentication failures/i, 'GitHub did not accept this computer\'s SSH key. Add the key at https://github.com/settings/keys, then try again.'],
  [/host key verification failed/i, 'This computer has not connected to GitHub over SSH before. In a terminal, run "ssh -T git@github.com" once and answer "yes", then try again.'],
  [/authentication failed|could not read (?:username|password)|invalid username or (?:token|password)|password authentication (?:is not supported|was removed)|returned error: 401/i,
    'Git is not signed in to GitHub on this computer. The easiest way is GitHub Desktop (https://github.com/apps/desktop): sign in there once. Or run "gh auth login" in a terminal. Then try again.'],
  [/no space left on device|disk quota exceeded|not enough space/i, 'This computer\'s disk is full, so Git could not go on. Free some space, then try again.', true],
  [/dubious ownership/i, 'Git does not trust this folder, because another user of this computer owns it. Make a copy of the project of your own from GitHub, and open that.', true],
  [/unable to create '[^']*\.lock'|\.lock': file exists|another git process/i, 'Another program is using this folder with Git. Wait a moment, close other Git programs, then try again.', true],
  [/couldn't find remote ref/i, 'That is not on GitHub any more. Someone may have deleted it there.'],
  [/could not resolve host|connection (?:refused|timed out|reset)|network is unreachable|operation timed out/i, OFFLINE],
  [/returned error: 5\d\d|internal server error|remote end hung up|early eof|RPC failed/i, 'GitHub had a problem just now. Wait a minute, then try again. https://www.githubstatus.com says whether it is down.'],
];

// The sentence for what Git wrote to stderr, or null when it is nothing known.
export const known = (stderr, online = true) => KNOWN.find(([test, , here]) => (online || here) && test.test(String(stderr ?? '')))?.[1] ?? null;

// What Git writes beside the reason.
const BESIDE = /^(?:to |from |hint:|warning:|everything up-to-date|fatal: the remote end|this repository moved|https?:\/\/\S+$|git@\S+$|error: failed to push some refs|enumerating|counting|compressing|writing|delta|resolving|total \d)/i;
const REASON = /^(?:error|fatal):|\[(?:remote )?rejected\]|declined|denied|refus/i;

// The line in `stderr` that says why: never the command, nor a notice like "This repository moved". What the server itself
// says is before what Git makes of it ("pre-receive hook declined").
export function reason(stderr) {
  const lines = String(stderr ?? '').split(/\r?\n/).map((l) => ({ server: /^\s*remote:/.test(l), text: l.replace(/^\s*remote:/, '').trim() }))
    .filter(({ text }) => /[\p{L}\p{N}]/u.test(text) && !BESIDE.test(text));
  const server = lines.filter((l) => l.server);
  const { text = '' } = server.find((l) => REASON.test(l.text)) ?? server[0] ?? lines.find((l) => REASON.test(l.text)) ?? lines.at(-1) ?? {};
  const why = /\[(?:remote )?rejected\].*\((.+)\)$/.exec(text)?.[1] ?? text.replace(/^(?:error|fatal):\s*/i, '');
  return why.replace(/\.$/, '').slice(0, 250);
}

// Git's failure as a sentence for the page. args: of the Git command.
export function gitWords({ stderr, args = [], timedOut = false }) {
  const online = args.some((a) => ['push', 'fetch', 'ls-remote', 'pull', 'clone'].includes(a));
  if (timedOut) return online ? TOO_SLOW : 'Git took too long on this computer, so Conflab stopped it. Try again.';
  const text = known(stderr, online);
  if (text) return text;
  const why = reason(stderr);
  const what = args.includes('push') ? 'GitHub did not take the changes' : online ? 'Git could not get the project from GitHub' : 'Git could not do what Conflab asked of it in this folder';
  return `${what}${why ? `. It says: "${why}".` : ', and did not say why.'} Nothing in this folder is lost.`;
}
