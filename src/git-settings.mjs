// Git's settings, as far as they can lead git into a project's own files. ChatGPT may write those files
// from inside its sandbox, and git, started by Conflab, runs outside it: so a file of the project must
// neither add settings while ChatGPT works, nor be a program that git starts.
//
// Read with one git call per repository, and again only when a file they come from has changed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConflabError } from './errors.mjs';
import { git, isIn, noteHooks, realPlace } from './git.mjs';

// The git folder of the repository at `dir`, or null. -> { own, common }: a linked worktree has both.
export function gitFolders(dir) {
  try {
    let own = path.join(dir, '.git');
    if (fs.statSync(own).isFile()) own = path.resolve(dir, fs.readFileSync(own, 'utf8').match(/^gitdir: (.+?)\r?$/m)[1]);
    own = fs.realpathSync.native(own);
    let common = own;
    try { common = realPlace(path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim())); } catch { /* it has none */ }
    return { own, common };
  } catch {
    return null;
  }
}

const home = () => process.env.HOME || os.homedir();
const fromHome = (p) => (p === '~' || /^~[\\/]/.test(p) ? path.join(home(), p.slice(1)) : p);

// --- reading them -----------------------------------------------------------

// `git config -l -z --show-origin`: an origin, then "key\nvalue" (no value: only the key), each ended by
// a NUL. -> [{ from: file or null, key, value }]
function entries(text, cwd) {
  const parts = text.split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const at = parts[i + 1].indexOf('\n');
    out.push({
      from: parts[i].startsWith('file:') ? path.resolve(cwd, parts[i].slice(5)) : null,
      key: at < 0 ? parts[i + 1] : parts[i + 1].slice(0, at),
      value: at < 0 ? null : parts[i + 1].slice(at + 1),
    });
  }
  return out;
}

const INCLUDE = /^include(if\..*)?\.path$/is;
const placeOf = ({ from, value }) => path.resolve(from ? path.dirname(from) : home(), fromHome(value ?? ''));

// Everything set for the repository at `dir`, also in files that are brought in only sometimes
// (includeIf): what is not in force now can be after the next checkout.
async function read(dir) {
  const list = (args) => git(dir, ['config', ...args, '-l', '-z', '--show-origin', '--includes'], { allowFail: true });
  const first = await list([]);
  if (first.code !== 0) return null;
  const all = entries(first.stdout, dir);
  const files = new Set(all.map((e) => e.from).filter(Boolean));
  const seen = new Set(files);
  for (let i = 0; i < all.length && seen.size < 200; i++) {
    if (!INCLUDE.test(all[i].key) || !all[i].value) continue;
    const file = placeOf(all[i]);
    if (seen.has(file)) continue;
    seen.add(file);
    if (!fs.existsSync(file)) continue;
    const more = await list(['--file', file]);
    if (more.code === 0) all.push(...entries(more.stdout, dir));
  }
  return { all, files: [...seen] };
}

const kept = new Map();   // folder -> { stamp, all, files }
const stampOf = (files) => files.map((f) => {
  try {
    const s = fs.statSync(f, { bigint: true });
    return `${f}:${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch { return `${f}:none`; }
}).join('\n') + Object.entries(process.env).filter(([k]) => /^(GIT_|HOME$|XDG_CONFIG_HOME$)/.test(k)).join('\n');

async function settingsOf(dir) {
  const of = gitFolders(dir);
  // Files that would count once they are there.
  const usual = [
    of && path.join(of.common, 'config'), of && path.join(of.own, 'config.worktree'), process.env.GIT_CONFIG_GLOBAL, process.env.GIT_CONFIG_SYSTEM,
    path.join(home(), '.gitconfig'), path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'git', 'config'),
  ].filter(Boolean);
  const had = kept.get(dir);
  if (had && had.stamp === stampOf(had.files)) return had;
  const found = await read(dir);
  if (!found) {
    kept.delete(dir);
    return null;
  }
  const files = [...new Set([...usual, ...found.files])];
  const now = { all: found.all, files, stamp: stampOf(files) };
  kept.set(dir, now);
  return now;
}

// --- what a command starts ---------------------------------------------------

const INTERPRETER = /^(?:(?:ba|z|da|k|c|tc|fi)?sh|node|nodejs|deno|bun|python[\d.]*|pypy[\d.]*|ruby[\d.]*|perl[\d.]*|php[\d.]*|lua[\d.]*|Rscript|osascript|tclsh|java|source|\.)$/;
const SHELL = /^(?:(?:ba|z|da|k)?sh|eval)$/;
// They run what the project says, whatever else is on the line.
const PROJECT_RUNNER = /^(?:npx|npm|pnpm|pnpx|yarn|bunx|corepack|make|gmake|just|rake|bundle|task|uv|uvx|poetry|pipenv|pre-commit|cargo|go|gradle|gradlew|mvn|mvnw|lint-staged|husky|direnv|mise|asdf|find)$/;
const BEFORE_A_COMMAND = /^(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|in|time|exec|command|builtin|nohup|nice|env|sudo|xargs|timeout|stdbuf|[!{}])$/;
const TAKES_A_FILE = /^(?:g|m|n)?awk$|^g?sed$|^jq$|^m4$|^ssh$/;
// Their arguments are names of files to work on, never programs.
const KNOWN = /^git-(?:lfs|crypt)$/;

class Unclear extends Error {}

// A filter runs in the project's folder, and most tools load code or plugins from the folder they run in
// (prettier, eslint, tox). Only these are known not to. What they are given must still be no file of the
// project (commandIsOurs).
const KNOWN_FILTER = /^(?:git-lfs|git-crypt|nbstripout|cat|tr|cut|head|tail|sort|uniq|expand|unexpand|fold|fmt|iconv|col|sed|gsed|grep|jq|dos2unix|unix2dos|gzip|gunzip|zcat|bzip2|xz|zstd|base64|openssl|gpg|gpg2|age|echo|printf|test|\[|true|false|cd|exit|set)$/;
const KNOWN_GIT = /^(?:lfs|crypt|stripspace)$/;
// What makes one of them load something after all: that must be named from "/" or the home folder.
const LOADS = {
  sed: /^(?:--file|-[Enrsuz]*f)(?:=|$)/, gsed: /^(?:--file|-[Enrsuz]*f)(?:=|$)/, jq: /^(?:--from-file|--library-path|-[a-zA-Z]*[fL])(?:=|$)/,
  sort: /^--compress-program(?:=|$)/, openssl: /^-(?:config|engine|provider|provider-path)$/, gpg: /^--(?:homedir|options|[a-z-]*program|exec-path)(?:=|$)/,
};
LOADS.gpg2 = LOADS.gpg;
const RUNS_ITS_RESULT = /[^\w\s][gpIiMm\d]*e[gpIiMm\d]*\s*(?:[;}\n]|$)/;   // s/…/…/e of GNU sed

// -> the program (or variable) in the filter `line` that is not known, or null.
function unknownIn(line, cwd) {
  for (const words of commandsOf(line, cwd)) {
    let i = 0;
    for (; i < words.length; i++) {
      const variable = /^(\w+)=/.exec(words[i])?.[1];
      if (variable && !/^(?:LC_\w+|LANG|LANGUAGE|TZ)$/.test(variable)) return variable;
      if (!variable && !BEFORE_A_COMMAND.test(words[i])) break;
    }
    if (i >= words.length) continue;
    const name = path.basename(words[i]).replace(/\.exe$/i, '');
    const args = words.slice(i + 1);
    if (name === 'git') {
      if (!KNOWN_GIT.test(args[0] ?? '')) return `git ${args[0] ?? ''}`.trim();
    } else if (SHELL.test(name)) {
      const at = args.findIndex((a) => /^-\w*c$/.test(a));
      if (name !== 'eval' && at < 0) return name;
      const more = unknownIn(name === 'eval' ? args.join(' ') : args[at + 1] ?? '', cwd);
      if (more) return more;
    } else if (!KNOWN_FILTER.test(name) || args.some((a, n) => {
      if (/^g?sed$/.test(name) && !a.startsWith('-') && RUNS_ITS_RESULT.test(a)) return true;
      return LOADS[name]?.test(a) && !path.isAbsolute(fromHome(a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[n + 1] ?? ''));
    })) return name;
  }
  return null;
}

// A shell command line as commands of words. Variables are filled in as far as they are known here.
function commandsOf(line, cwd) {
  const commands = [[]];
  let word = null;
  const end = () => {
    if (word !== null) commands.at(-1).push(word);
    word = null;
  };
  const known = { ...process.env, HOME: home(), PWD: cwd, OLDPWD: cwd, GIT_WORK_TREE: cwd, GIT_PREFIX: '' };
  const fill = (s) => {
    if (/`|\$\(/.test(s)) throw new Unclear();
    return s.replace(/\$(?:\{(\w+)[^}]*\}|([A-Za-z_]\w*)|[\d@*#?$!-])/g, (_, a, b) => known[a ?? b] ?? '');
  };
  for (const m of line.matchAll(/'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])|([;&|()\n]+)|([<>])|(\s+)|(`|\$\(|[^\s'"\\;&|()<>`]+)|([\s\S])/g)) {
    const [, single, double, escaped, next, redirect, space, plain, odd] = m;
    if (odd !== undefined || (next?.startsWith('(') && /\$$/.test(line.slice(0, m.index)))) throw new Unclear();
    if (next !== undefined) {
      end();
      commands.push([]);
    } else if (redirect !== undefined) {
      end();
      commands.at(-1).push(redirect);
    } else if (space !== undefined) end();
    else {
      word ??= '';
      if (single !== undefined) word += single;
      else if (escaped !== undefined) word += escaped === '\n' ? '' : escaped;
      else if (double !== undefined) word += fill(double.replace(/\\([$`"\\\n])/g, (all, c) => (c === '$' || c === '`' ? all : c)));
      else word += word === '' ? fromHome(fill(plain)) : fill(plain);
    }
  }
  end();
  return commands.filter((c) => c.length);
}

// Whether what git starts for `line` can be changed from inside the project. In doubt, it can.
// ours(p): whether that place is one ChatGPT can write.
function startsOurs(line, cwd, ours) {
  let commands;
  try { commands = commandsOf(line, cwd); } catch (err) {
    if (err instanceof Unclear) return true;
    throw err;
  }
  return commands.some((words) => commandIsOurs(words, cwd, ours));
}

function commandIsOurs(words, cwd, ours) {
  let i = 0;
  let wrapped = false;
  for (; i < words.length; i++) {
    if (/^PATH=/.test(words[i])) return true;
    if (/^\w+=/.test(words[i])) continue;
    if (BEFORE_A_COMMAND.test(words[i])) { wrapped = true; continue; }
    if (wrapped && (/^-/.test(words[i]) || /^\d+[smh]?$/.test(words[i]))) continue;
    break;
  }
  if (i >= words.length) return false;
  if (programIsOurs(words[i], cwd, ours)) return true;
  const name = path.basename(words[i]).replace(/\.exe$/i, '');
  const args = words.slice(i + 1);
  if (KNOWN.test(name) || (name === 'git' && /^(lfs|crypt)$/.test(args[0] ?? ''))) return false;
  if (PROJECT_RUNNER.test(name)) return true;

  if (SHELL.test(name)) {
    if (name === 'eval') return startsOurs(args.join(' '), cwd, ours);
    const at = args.findIndex((a) => /^-\w*c$/.test(a));
    if (at >= 0) return startsOurs(args[at + 1] ?? '', cwd, ours);
  }
  if (INTERPRETER.test(name)) {
    const inline = /^(?:perl|ruby)/.test(name) && args.some((a) => /^-[a-zA-Z0-9]*e/.test(a));
    if (!inline) {
      // The first word that is no option is the script. With none it reads code from its input, or takes
      // it from the line (-c, -e, -m) and may load modules from the folder it runs in: the project.
      const script = args.find((a) => !a.startsWith('-'));
      if (script === undefined || /^[<>]$/.test(script) || args.some((a) => /^-(?:[cemr]|-eval|-print|p|-require|-import)$/.test(a))) return true;
      if (ours(path.resolve(cwd, script))) return true;
    }
    if (args.some((a) => /^-[Ir]./.test(a) && !path.isAbsolute(a.slice(2)))) return true;
  }
  return args.some((a, n) => {
    if (TAKES_A_FILE.test(name) && /^(?:-f|-F|--file|--from-file)$/.test(args[n - 1] ?? '')) return ours(path.resolve(cwd, a));
    return [a, a.includes('=') ? a.slice(a.indexOf('=') + 1) : null, /^-\w./.test(a) ? a.slice(2) : null].some((w) => w && namesOurs(w, cwd, ours));
  });
}

// A word that says where a file is ("./x", "../x", "/x") is taken at its word; any other counts when a
// file of that name is there now.
function namesOurs(word, cwd, ours) {
  if (word === '.' || word === '..' || word.length > 4096 || word.includes('\0')) return false;
  const p = path.resolve(cwd, word);
  if (!ours(p)) return false;
  if (/^\.{1,2}[\\/]/.test(word) || path.isAbsolute(word)) return true;
  try { return fs.statSync(p).isFile() || /[\\/]/.test(word); } catch { return false; }
}

function programIsOurs(name, cwd, ours) {
  if (/[\\/]/.test(name)) return ours(path.resolve(cwd, name));
  for (const dir of String(process.env.PATH ?? '').split(path.delimiter)) {
    const file = path.resolve(cwd, dir, name);
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
      return ours(file);
    } catch { /* not in this one */ }
  }
  return false;
}

// The other side of a push or a fetch. A repository inside the project has hooks ChatGPT can write, and
// "ext::" is a command.
function addressIsOurs(url, cwd, ours) {
  if (/^ext::/i.test(url)) return true;
  if (/^file:\/\//i.test(url)) return ours(decodeURIComponent(url.replace(/^file:\/\/[^/]*/i, '').replace(/%(?![0-9a-f]{2})/gi, '%25')));
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[a-z]:[\\/]/i.test(url)) return false;
  if (/^[^/\\]+:/.test(url) && !/^[a-z]:[\\/]/i.test(url)) return false;   // host:path
  return ours(path.resolve(cwd, url));
}

const helperLine = (v) => (v.startsWith('!') ? v.slice(1) : path.isAbsolute(v) ? v : `git-credential-${v}`);
const YES_OR_NO = /^(?:true|false|yes|no|on|off|\d*)$/i;
const program = (v, cwd, ours) => programIsOurs(fromHome(v), cwd, ours);

// The settings whose value git, as Conflab uses it, starts or connects to; seen by giving every setting
// of git 2.54 that holds a command a marker, and calling all of Conflab's functions. Not among them, as
// none of those calls uses them: diff.*, merge.*.driver, pagers, editors, trailer.*, aliases, mail.
const FILTER = /^filter\..*\.(?:clean|smudge|process)$/is;
const IN_USE = [
  [FILTER, startsOurs, true],
  [/^core\.fsmonitor$/, (v, ...rest) => !YES_OR_NO.test(v) && startsOurs(v, ...rest), true],
  [/^core\.(?:sshcommand|gitproxy|alternaterefscommand)$/, startsOurs],
  [/^gc\.recentobjectshook$|^uploadpack\.packobjectshook$|^gpg\.ssh\.defaultkeycommand$/, startsOurs],
  [/^credential\.(?:.*\.)?helper$/is, (v, ...rest) => startsOurs(helperLine(v), ...rest)],
  [/^gpg\.(?:.*\.)?program$/is, program],
  [/^core\.askpass$/, program],
  [/^remote\.origin\.(?:uploadpack|receivepack)$/, startsOurs],
  [/^remote\.origin\.(?:push)?url$/, addressIsOurs],
];
const IN_ENV = [
  ['GIT_SSH_COMMAND', startsOurs], ['GIT_PROXY_COMMAND', startsOurs], ['GIT_SSH', program], ['GIT_ASKPASS', program], ['SSH_ASKPASS', program],
  ['GIT_EXEC_PATH', (v, cwd, ours) => ours(path.resolve(cwd, v))],
];
const SPELLED = {
  sshcommand: 'sshCommand', gitproxy: 'gitProxy', alternaterefscommand: 'alternateRefsCommand', recentobjectshook: 'recentObjectsHook',
  packobjectshook: 'packObjectsHook', defaultkeycommand: 'defaultKeyCommand', askpass: 'askPass', insteadof: 'insteadOf', pushinsteadof: 'pushInsteadOf',
};
const spelled = (key) => key.replace(/[^.]*$/, (last) => SPELLED[last] ?? last);

const notKnown = (name, tool) => new ConflabError('project-settings', `Git's setting "${name}" runs "${tool}", and Conflab does not know whether that loads files of this project as `
  + 'programs. Git would run them outside ChatGPT\'s sandbox, so Conflab does not send prompts to ChatGPT here. Remove the setting, or use Claude.');
const refusal = (name) => new ConflabError('project-settings', `Git's setting "${name}" can start a program from inside this project. Git would run it outside `
  + 'ChatGPT\'s sandbox, so Conflab does not send prompts to ChatGPT here. Let the setting name a program outside the project, or use Claude.');

// What git's settings mean for ChatGPT in the project at `root`. repositories: the folders with a .git
// below it. -> { problem: why no prompt can run here (a ConflabError) or null, protect: the places in the
// project that settings are read from, hooks: hooks folders in it }.
export async function readSettings(root, repositories = []) {
  const project = realPlace(root);
  const protect = new Set();
  const hooks = new Set();
  let problem = null;
  // The project's own git folder is read-only for ChatGPT; everything else in the project is not.
  const ours = (p) => [path.resolve(p), realPlace(p)].some((q) => isIn(project, q) && !isIn(path.join(project, '.git'), q));
  for (const dir of [project, ...repositories]) {
    const own = dir === project;
    const set = await settingsOf(dir);
    if (!set) {
      if (own) problem ??= new ConflabError('project-settings', 'Git could not read its settings for this project, so Conflab does not send prompts to ChatGPT here.');
      continue;
    }
    noteHooks(set.all.map((e) => /^hook\.(.+)\.(?:command|event)$/is.exec(e.key)?.[1]).filter(Boolean));
    for (const entry of set.all) {
      const { key, value } = entry;
      if (value === null || value === '') continue;
      if (INCLUDE.test(key)) {
        if (ours(placeOf(entry))) protect.add(placeOf(entry));
      } else if (key === 'core.hookspath') {
        if (ours(path.resolve(dir, fromHome(value)))) hooks.add(path.resolve(dir, fromHome(value)));
      } else if (!problem) {
        const base = /^url\.(.*)\.(?:push)?insteadof$/is.exec(key);
        const bad = base ? own && addressIsOurs(base[1], dir, ours)
          : IN_USE.some(([name, starts, everywhere]) => (own || everywhere) && name.test(key) && starts(value, dir, ours));
        if (bad) problem = refusal(spelled(key));
        else if (FILTER.test(key)) {
          const tool = unknownIn(value, dir);
          if (tool) problem = notKnown(spelled(key), tool);
        }
      }
    }
  }
  for (const [name, starts] of IN_ENV) if (!problem && process.env[name] && starts(process.env[name], project, ours)) problem = refusal(name);
  return { problem, protect: [...protect], hooks: [...hooks], ours };
}
