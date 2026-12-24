// The files and folders of a person that commands of ChatGPT may not read: sign-ins, keys, other apps'
// data, and histories, which hold whatever was typed. Everything else outside the project can be read,
// as programs need a lot of it.
//
// A list can only name what is known. It names the secret file, not its folder, where tools need the
// rest of the folder (~/.cargo, ~/.gradle, ~/.m2).
import fs from 'node:fs';
import path from 'node:path';
import { envValue, homes, withRealPaths } from './tool-run.mjs';

// Closed whether they are there or not.
const ALWAYS = ['.codex', '.claude', '.claude.json', '.ssh', '.aws', '.gnupg', '.config', '.git-credentials', '.netrc', '.npmrc'];
const MOVED = ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME'];   // where such a folder can be instead

// Closed when they are there.
const IN_HOME = [
  // clouds and containers
  '.docker', '.kube', '.azure', '.oci', '.ibmcloud', '.bluemix', '.aliyun', '.boto', '.s3cfg', '.s3curlrc', '.passwd-s3fs', '.rclone.conf', '.mc', '.minikube',
  '.terraform.d', '.terraformrc', '.pulumi/credentials.json', '.vault-token', '.databrickscfg', '.databricks', '.snowsql', '.snowflake', '.dbt/profiles.yml', '.bigqueryrc',
  '.fly', '.railway', '.vercel', '.now', '.netlify', '.wrangler', '.cloudflared', '.supabase', '.expo', '.heroku', '.ngrok2', '.kaggle', '.huggingface',
  '.cache/huggingface/token', '.cache/huggingface/stored_tokens', '.sentryclirc', '.fastlane', '.appstoreconnect', '.private_keys', '.chef', '.vagrant.d/data',
  // packages
  '.pypirc', '.cargo/credentials', '.cargo/credentials.toml', '.gem/credentials', '.local/share/gem/credentials', '.bundle/config', '.m2/settings.xml', '.m2/settings-security.xml',
  '.gradle/gradle.properties', '.sbt/.credentials', '.sbt/credentials', '.ivy2/.credentials', '.composer/auth.json', '.nuget/NuGet/NuGet.Config', '.hex/hex.config', '.hackage/config', '.cabal/config',
  '.local/share/uv/credentials', '.local/share/pypoetry/auth.toml', '.conan2/credentials.json', '.condarc', '.continuum',
  // databases, mail, network
  '.pgpass', '.pg_service.conf', '.my.cnf', '.mylogin.cnf', '.redisclirc', '.dbvis', '.authinfo', '.authinfo.gpg', '.msmtprc', '.fetchmailrc', '.mutt', '.muttrc', '.mbsyncrc', '.offlineimaprc',
  '.curlrc', '.wgetrc', '_netrc', '.smbcredentials', '.lftprc', '.ncftp', '.subversion/auth', '.hgrc', '.arcrc', '.jira.d', '.putty', '.rdp', '.wakatime.cfg', '.tsh', '.step', '.sops',
  // password stores, wallets, browsers and mail programs
  '.password-store', '.local/share/keyrings', '.local/share/kwalletd', '.local/share/python_keyring', '.local/share/containers/auth.json', '.pki', '.mozilla', '.thunderbird', '.var/app', 'snap',
  '.electrum', '.bitcoin', '.ethereum', '.solana', '.local/share/TelegramDesktop', '.local/share/evolution', '.local/share/remmina',
  // other AI tools, editors
  '.gemini', '.copilot', '.codeium', '.continue', '.aider.conf.yml', '.cursor', '.windsurf', '.vscode/argv.json', '.local/share/opencode', '.local/share/goose', '.openai', '.anthropic', '.jupyter/jupyter_server_config.json',
  '.jupyter/jupyter_notebook_config.json', '.local/share/jupyter/runtime',
  // histories
  '.zsh_sessions', '.bash_sessions', '.history', '.histfile', '.lesshst', '.viminfo', '.dbshell', '.mongodb', '.ipython/profile_default/history.sqlite', '.lldb', '.local/share/fish', '.local/share/atuin',
  '.local/share/mcfly', '.local/share/nushell', '.local/state/nvim', '.local/state/bash', '.local/state/zsh', '.local/state/wireplumber', '.Rhistory', '.octave_hist', '.wget-hsts', '.recently-used', '.local/share/recently-used.xbel',
  '.emacs.d/auth-source', '.emacs.d/savehist', '.emacs.d/history',
];
const ALSO_IN_HOME = /^\.claude\.json|^\.[\w.-]*[_-]hist(?:ory|file)?\b/i;   // .claude.json.backup, .zsh_history, .psql_history ...

// ~/Library/Application Support is where Mac apps keep what others keep in ~/.config. Tools that live
// there are opened again below. ~/Library/Caches and Preferences stay open: package managers and the
// system's own programs need them.
const ON_MAC = [
  'Application Support', 'Keychains', 'Cookies', 'Containers', 'Group Containers', 'Daemon Containers', 'HTTPStorages', 'WebKit', 'Safari', 'Mail', 'Messages', 'Calendars', 'Reminders', 'Accounts',
  'IdentityServices', 'Saved Application State', 'Biome', 'Suggestions', 'Assistant', 'Metadata/CoreSpotlight', 'Preferences/com.apple.security.plist', 'Preferences/pypoetry/auth.toml',
  'Preferences/netlify', 'Preferences/configstore', 'Preferences/.wrangler', 'Caches/com.apple.Safari', 'Caches/Google', 'Caches/Firefox', 'Caches/JetBrains',
].map((n) => path.posix.join('Library', n));
const TOOLS_ON_MAC = ['fnm', 'pipx', 'pypoetry', 'uv', 'virtualenv', 'Coursier', 'Herd'].map((n) => path.posix.join('Library', 'Application Support', n));

// Windows. Programs live in these two folders, so only what is secret in them is closed.
const IN_ROAMING = [
  'Microsoft/Credentials', 'Microsoft/Protect', 'Microsoft/Crypto', 'Microsoft/Vault', 'Microsoft/SystemCertificates', 'Microsoft/UserSecrets', 'Microsoft/Windows/PowerShell/PSReadLine', 'Microsoft/Windows/Recent',
  'gcloud', 'GitHub CLI', 'Docker', 'helm', 'terraform.d', 'terraform.rc', 'rclone', 'NuGet/NuGet.Config', 'pypoetry/auth.toml', 'Composer/auth.json', 'postgresql', 'MySQL', 'Subversion/auth', 'configstore',
  'com.vercel.cli', 'netlify', 'Claude', 'Conflab', 'Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'JetBrains', 'DBeaverData', 'Postman', 'Insomnia', 'FileZilla', 'WinSCP.ini', 'Mozilla', 'Thunderbird', 'Slack',
  'discord', 'Signal', 'Telegram Desktop', 'Bitwarden', '1Password', 'KeePassXC', 'Element', 'Zoom',
];
const IN_LOCAL = [
  'Microsoft/Credentials', 'Microsoft/Vault', 'Microsoft/TokenBroker', 'Microsoft/IdentityCache', 'Microsoft/OneAuth', 'Microsoft/Edge/User Data', 'Microsoft/OneDrive/settings', 'Microsoft/Outlook', '.IdentityService',
  'Google/Chrome/User Data', 'BraveSoftware', 'Vivaldi', 'Mozilla', 'GitHubDesktop', 'github-copilot', 'GitCredentialManager', '1Password', 'Conflab', 'JetBrains', 'pypoetry/auth.toml',
];

const there = (p) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
const isThere = (p) => { try { return there(p); } catch { return true; } };   // not allowed to look: there
const inside = (dir, p) => p.startsWith(dir + path.sep);

// home: Conflab's own ChatGPT folder. open: folders that must stay readable wherever they are (the git
// folder of a linked worktree). -> { path: 'deny' or 'read' } for the sandbox; the longest path counts.
export function privateFiles({ home, env, open = [], platform = process.platform }) {
  const rules = {};
  const set = (list, access) => { for (const p of withRealPaths(list)) rules[p] = access; };
  const all = homes(env);
  const under = (names) => all.flatMap((h) => names.map((n) => path.join(h, ...n.split('/'))));
  const present = (names) => under(names).filter(isThere);

  set(under(ALWAYS), 'deny');
  set(MOVED.map((name) => env[name]).filter(Boolean), 'deny');
  set(present(IN_HOME), 'deny');
  for (const h of all) {
    let names = [];
    try { names = fs.readdirSync(h); } catch { /* no such home */ }
    set(names.filter((n) => ALSO_IN_HOME.test(n)).map((n) => path.join(h, n)), 'deny');
  }
  if (platform === 'darwin') {
    set(present(ON_MAC), 'deny');
    set(present(TOOLS_ON_MAC), 'read');
    set(present(['Library/Application Support/pypoetry/auth.toml', 'Library/Application Support/uv/credentials']), 'deny');
  }
  if (platform === 'win32') {
    for (const [name, list] of [['APPDATA', IN_ROAMING], ['LOCALAPPDATA', IN_LOCAL]]) {
      const dir = envValue(env, name, platform);
      if (dir) set(list.map((n) => path.join(dir, ...n.split('/'))).filter(isThere), 'deny');
    }
  }
  // Folders of programs (PATH) inside a closed one: only the programs, not what is next to them. Never in
  // the folders that are always closed.
  const always = withRealPaths(under(ALWAYS));
  const closed = () => Object.keys(rules).filter((p) => rules[p] === 'deny');
  const programs = String(envValue(env, 'PATH', platform) ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d) && isThere(d));
  set([...programs.filter((d) => !withRealPaths([d]).some((p) => always.some((c) => inside(c, p)))), ...open]
    .filter((d) => withRealPaths([d]).some((p) => closed().some((c) => inside(c, p)))), 'read');
  // Git stops working when it may not look at ~/.config/git, so that stays readable, without the
  // passwords Git can keep there.
  for (const config of [...all.map((h) => path.join(h, '.config')), env.XDG_CONFIG_HOME].filter(Boolean)) {
    set([path.join(config, 'git')], 'read');
    // On Windows Codex would make the folder of a closed file that is not there, with a file of its own in it.
    if (platform === 'win32' && !isThere(path.join(config, 'git'))) continue;
    for (const git of withRealPaths([path.join(config, 'git')])) rules[path.join(git, 'credentials')] = 'deny';
  }
  set([home], 'deny');
  return rules;
}
