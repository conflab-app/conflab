// The welcome page. All it can do goes through window.conflab (see preload.cjs): ask for a
// folder, open a recent one, list the recent ones, read an invitation and open its project, check this computer, copy the command or
// open the page that fixes a line of that check, and open or dismiss a newer Conflab.
const els = {
  open: document.getElementById('open'),
  error: document.getElementById('error'),
  recent: document.getElementById('recent'),
  list: document.getElementById('recent-list'),
  heading: document.getElementById('computer-heading'),
  checks: document.getElementById('checks'),
  again: document.getElementById('again'),
  update: document.getElementById('update'),
  updateText: document.getElementById('update-text'),
  updateOpen: document.getElementById('update-open'),
  updateDismiss: document.getElementById('update-dismiss'),
};
const OPEN_LABEL = els.open.textContent;

function showError(message) {
  els.error.textContent = message ?? '';
  els.error.hidden = !message;
}

function setBusy(busy) {
  els.open.disabled = busy;
  els.open.textContent = busy ? 'Opening…' : OPEN_LABEL;
  for (const b of els.list.querySelectorAll('button')) b.disabled = busy;
}

// The last part of a path, for either kind of slash.
const baseName = (p) => p.split(/[\\/]+/).filter(Boolean).pop() ?? p;

async function run(call) {
  showError(null);
  setBusy(true);
  let result;
  try {
    result = await call();
  } catch {
    result = { ok: false, message: 'Something went wrong. Try again.' };
  }
  setBusy(false);
  if (result && result.ok === false) showError(result.message);
  await refresh();
}

async function refresh() {
  let folders = [];
  try { folders = await window.conflab.listRecent(); } catch { /* show none */ }
  els.list.replaceChildren(...folders.map((folder) => {
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = baseName(folder);
    const where = document.createElement('span');
    where.className = 'where';
    where.textContent = folder;
    const button = document.createElement('button');
    button.type = 'button';
    button.title = folder;
    button.append(name, where);
    button.addEventListener('click', () => run(() => window.conflab.openRecent(folder)));
    const li = document.createElement('li');
    li.append(button);
    return li;
  }));
  els.recent.hidden = folders.length === 0 || !join.join.hidden;
}

// ---- this computer -----------------------------------------------------------------------

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

// The main page's own check and warning signs (public/index.html).
const ICONS = {
  ready: ['M3 8.5 6.5 12 13 4.5', 'Ready'],
  problem: ['M8 2.5 14 13H2L8 2.5zM8 6.5v3M8 11.2v.3', 'Problem'],
  skipped: ['M4 8h8', 'Note'],
};
function sign(kind) {
  const NS = 'http://www.w3.org/2000/svg';
  const [d, label] = ICONS[kind];
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'sign');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  const shape = document.createElementNS(NS, 'path');
  shape.setAttribute('d', d);
  svg.append(shape);
  return svg;
}

function row(kind, text, ...more) {
  return el('li', `check ${kind}`, sign(kind), el('div', 'what', el('div', '', text), ...more));
}

function fixButton(label, onClick) {
  const button = el('button', 'btn-outline small', label);
  button.type = 'button';
  button.addEventListener('click', () => onClick(button));
  return button;
}

// What the app was asked to do with a line's fix; a refusal or a failure both count as "no".
const done = (call) => call.catch(() => false);

function copyButton(id) {
  let timer;
  return fixButton('Copy', async (button) => {
    button.textContent = await done(window.conflab.copyCommand(id)) ? 'Copied' : 'Not copied';
    clearTimeout(timer);
    timer = setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  });
}

const installButton = (id) => fixButton('Open the install page', () => done(window.conflab.openFix(id)));

function lineRow({ id, ok, text, fix }) {
  if (ok) return row('ready', text);
  if (ok === null) return row('skipped', text, ...(fix?.url ? [installButton(id)] : []));
  if (fix?.command) {
    return row('problem', text, el('div', 'hint', 'Run this in a terminal and follow the steps.'),
      el('div', 'command', el('code', '', fix.command), copyButton(id)));
  }
  return row('problem', text, installButton(id));
}

// Ready when no line is a problem. A line that is neither (ok: null) is then the AI of the two
// that is not set up here: optional, and still in sight under the one line.
function showChecks(lines) {
  const ready = lines.length > 0 && lines.every((line) => line.ok !== false);
  els.heading.hidden = ready;
  if (ready) els.checks.replaceChildren(row('ready', 'This computer is ready'), ...lines.filter((line) => line.ok === null).map(lineRow));
  else if (lines.length) els.checks.replaceChildren(...lines.map(lineRow));
  else els.checks.replaceChildren(row('problem', 'Conflab could not check this computer'));
}

// The lines shown stay until the new ones are here. The button is not disabled meanwhile, so
// it keeps the keyboard focus; the app runs one check at a time however often it is pressed.
async function check() {
  els.again.textContent = 'Checking…';
  showChecks(await window.conflab.check().catch(() => []));
  els.again.textContent = 'Check again';
}

// ---- joining a friend ----------------------------------------------------------------------
// What was pasted is read by the app; the page of the project then asks before anything is joined.
const join = Object.fromEntries(['friend', 'join', 'join-form', 'join-text', 'join-error', 'join-back', 'join-check', 'join-found', 'computer']
  .map((id) => [id, document.getElementById(id)]));

function joinError(message) {
  join['join-error'].textContent = message ?? '';
  join['join-error'].hidden = !message;
}
function showJoin(on) {
  join.join.hidden = !on;
  join.friend.setAttribute('aria-expanded', String(on));
  els.open.parentElement.hidden = join.computer.hidden = on;
  if (on) els.recent.hidden = true;
  else refresh();
  showError(null);
  joinError(null);
  showInviteForm();
  (on ? join['join-text'] : join.friend).focus();
}
function showInviteForm() {
  join['join-form'].hidden = false;
  join['join-found'].hidden = true;
}

async function openCopy(folder, button, say) {
  const buttons = join['join-found'].querySelectorAll('button');
  for (const b of buttons) b.disabled = true;
  const result = await window.conflab.join(folder).catch(() => ({ ok: false, message: 'Something went wrong. Try again.' }));
  for (const b of buttons) b.disabled = false;
  say.textContent = result?.ok === false ? result.message : '';
  say.hidden = result?.ok !== false;
  button.focus();
}

function showFound({ project, session, copies, clone }) {
  const say = el('p', 'error');
  say.setAttribute('role', 'alert');
  say.hidden = true;
  const button = (label, look, onClick) => {
    const b = el('button', look, label);
    b.type = 'button';
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  const choose = button(copies.length ? 'Choose another folder…' : 'Choose the folder…', copies.length ? 'btn-outline' : 'btn-solid', (b) => openCopy(null, b, say));
  const title = el('p', 'join-what', el('strong', '', session), ` in ${project}`);
  title.tabIndex = -1;
  const rows = copies.map((folder) => {
    const where = el('span', 'where', folder);
    where.title = folder;
    return el('div', 'copy', el('div', 'what', el('div', 'name', baseName(folder)), where), button('Open', 'btn-solid', (b) => openCopy(folder, b, say)));
  });
  const make = clone && !copies.length ? [el('p', 'hint', 'No copy yet? Run this in a terminal first:'), el('div', 'command', el('code', '', clone), fixButton('Copy', async (b) => {
    b.textContent = await done(window.conflab.copyClone()) ? 'Copied' : 'Not copied';
  }))] : [];
  join['join-found'].replaceChildren(title,
    el('p', 'hint', copies.length ? 'Your copy of this project. Conflab asks once more before it joins.' : 'Conflab does not know yet where your copy of this project is.'),
    ...rows, ...make, say, el('div', 'row', button('Back', 'btn-outline', () => { showInviteForm(); join['join-text'].focus(); }), choose));
  join['join-form'].hidden = true;
  join['join-found'].hidden = false;
  title.focus();
}

join.friend.addEventListener('click', () => showJoin(true));
join['join-back'].addEventListener('click', () => showJoin(false));
join['join-form'].addEventListener('submit', async (event) => {
  event.preventDefault();
  joinError(null);
  join['join-check'].disabled = true;
  const result = await window.conflab.readInvite(join['join-text'].value).catch(() => ({ ok: false, message: 'Something went wrong. Try again.' }));
  join['join-check'].disabled = false;
  if (result.ok) showFound(result);
  else { joinError(result.message); join['join-text'].focus(); }
});

// ---- a newer Conflab ---------------------------------------------------------------------

let newer = null; // the version the line names
// The app says so once the page has loaded, and again when it changes.
window.conflab.onUpdate((version) => {
  // The button that has the focus is about to go.
  if (version === null && els.update.contains(document.activeElement)) els.open.focus();
  newer = version;
  els.updateText.textContent = version === null ? '' : `Conflab ${version} is available`;
  els.update.hidden = version === null;
});
els.updateOpen.addEventListener('click', () => done(window.conflab.openUpdate(newer)));
els.updateDismiss.addEventListener('click', () => done(window.conflab.dismissUpdate(newer)));

els.again.addEventListener('click', check);
els.open.addEventListener('click', () => run(() => window.conflab.openFolder()));

// The app passes a start-up error (a folder given with --open that could not be opened)
// in the address.
showError(new URLSearchParams(window.location.search).get('error'));
refresh();
check();
