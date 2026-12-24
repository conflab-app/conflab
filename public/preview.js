// The previews: cards under an answer for the pages and pictures it made, and the panel beside the
// conversation that shows one. What is shown was made by an AI and runs in a closed frame from another address
// (src/previews.mjs). What the frame says back is a stranger's words: it is only ever put in a note as text,
// which the person reads before anything is shared.

const EXT = { html: 'page', htm: 'page', png: 'picture', jpg: 'picture', jpeg: 'picture', gif: 'picture', webp: 'picture', avif: 'picture', svg: 'picture' };
const CARDS_MAX = 6;

// 'page', 'picture' or null, by the file's name (as previewKind in src/previews.mjs).
export const kindOf = (file) => EXT[/\.([a-z]+)$/i.exec(String(file))?.[1].toLowerCase()] ?? null;
export const baseName = (file) => String(file).split('/').at(-1);

// The answers that changed `file`, oldest first.
export function versionsOf(items, file) {
  return (items ?? []).filter((i) => i.kind === 'reply' && i.commit && Array.isArray(i.files) && i.files.includes(file));
}

// A file name of the project, or an address in the running project, which starts with a slash as no file name here does.
const isAddress = (file) => typeof file === 'string' && file.startsWith('/');

const KINDS = { a: 'link', button: 'button', img: 'picture', svg: 'picture', video: 'video', input: 'field', select: 'field', textarea: 'field', table: 'table', nav: 'menu', header: 'header', footer: 'footer', form: 'form',
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', p: 'text', span: 'text', li: 'item', label: 'label' };
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim().slice(0, max) : '');
const share = (n) => (typeof n === 'number' && n >= 0 && n <= 1 ? n : 0.5);

// A spot as the frame gave it, as far as it can be used, or null.
export function spotFrom(data, file) {
  const place = oneLine(data?.place, 900);
  if (!place) return null;
  const line = Array.isArray(data.line) && data.line.length > 1 && data.line.length <= 60
    && data.line.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Math.abs(n) <= 1000)) ? data.line : null;
  return { file, place, x: share(data.x), y: share(data.y), kind: KINDS[oneLine(data.kind, 20)] ?? 'part', words: oneLine(data.words, 120), ...(line ? { line } : {}) };
}
// What was pointed at, for a person: 'the button “Buy now”', or where in a picture.
export function spotWords(spot) {
  if (kindOf(spot.file) === 'picture') {
    const side = (n, a, b) => (n < 0.34 ? a : n > 0.66 ? b : 'middle');
    const [down, across] = [side(spot.y, 'top', 'bottom'), side(spot.x, 'left', 'right')];
    const part = down === across ? 'middle' : [down, across].join(' ');
    return spot.line ? `the circled part at the ${part} of the picture` : `the ${part} of the picture`;
  }
  if (spot.line) return spot.words ? `the circled ${spot.kind} “${spot.words}”` : `the circled ${spot.kind}`;
  return spot.words ? `the ${spot.kind} “${spot.words}”` : `this ${spot.kind}`;
}
// '40%', or for a drawing '20% to 45%'.
function extent(spot, i) {
  const at = (n) => Math.round(Math.min(1, Math.max(0, n)) * 100);
  if (!spot.line) return `${at(i ? spot.y : spot.x)}%`;
  const all = spot.line.map((p) => p[i]);
  return `${at(Math.min(...all))}% to ${at(Math.max(...all))}%`;
}
// The note as everyone and the AI read it: whole without the pin.
export function noteText(text, spot) {
  const where = kindOf(spot.file) === 'picture'
    ? `${extent(spot, 0)} from the left, ${extent(spot, 1)} from the top` : spot.place;
  return `${text.trim()}\n\n(About ${spotWords(spot)} ${isAddress(spot.file) ? `on the page ${spot.file} of the running project` : `in ${spot.file}`}: ${where})`;
}

export function createPreviews({ h, icon, setText, keepPlace, post, addToDraft, focusLost, view, name, aiOf, fetch, narrow, panel, body, makeRoom, takeError, siteBtn, copyBtn }) {
  let open = null;                // { session, commit, file, latest, internet }, or { session, site: true }
  let shown = '';                 // what the frame has in it
  let base = null;
  let asked = 0;
  let from = null;                // the button that opened it
  let page = null;                // the file the frame is showing: the open one, or one a link in it led to
  let pointing = false;
  let spot = null;
  const found = new Map();        // `${commit} ${internet}` -> a promise of { base, files } or null

  const load = (commit, internet = false) => {
    const key = `${commit} ${internet}`;
    if (!found.has(key)) {
      const got = fetch(`/api/preview?${new URLSearchParams({ commit, ...(internet ? { internet: '1' } : {}) })}`)
        .then(async (res) => ({ ok: res.ok, json: await res.json().catch(() => null) }))
        .then(({ ok, json }) => { if (!ok) throw new Error(json?.error?.message); if (!json.preview) found.delete(key); return json.preview; });
      got.catch(() => found.delete(key));
      found.set(key, got);
    }
    return found.get(key);
  };
  const address = (at, file) => at + file.split('/').map(encodeURIComponent).join('/');

  // ---- the panel ----
  const title = h('h2', { id: 'preview-title', tabindex: '-1' });
  const by = h('p', { class: 'pr-by' });
  const older = h('button', { type: 'button', class: 'icon-btn pr-older', 'aria-label': 'Older version', title: 'Older version', onclick: () => step(-1) }, icon('chevron'));
  const newer = h('button', { type: 'button', class: 'icon-btn pr-newer', 'aria-label': 'Newer version', title: 'Newer version', onclick: () => step(1) }, icon('chevron'));
  const count = h('span', { class: 'pr-count', 'aria-live': 'polite' });
  const versions = h('div', { class: 'pr-versions', role: 'group', 'aria-label': 'Versions' }, older, count, newer);
  const phone = h('button', { type: 'button', class: 'btn btn-outline', 'aria-pressed': 'false', title: 'As wide as a phone', onclick: () => {
    const on = !frameBox.classList.contains('is-phone');
    frameBox.classList.toggle('is-phone', on);
    phone.setAttribute('aria-pressed', String(on));
  } }, 'Phone width');
  const point = h('button', { type: 'button', class: 'btn btn-outline', 'aria-pressed': 'false', onclick: () => setPointing(!pointing) }, icon('edit'), 'Mark something');
  const reload = h('button', { type: 'button', class: 'btn btn-outline', onclick: () => { const f = frameBox.firstElementChild; if (f) f.replaceWith(siteFrame()); } }, icon('sync'), 'Reload');
  const outside = h('a', { class: 'btn btn-outline', target: '_blank', rel: 'noopener noreferrer' }, 'Open in browser');
  const halt = h('button', { type: 'button', class: 'btn btn-outline', onclick: async () => { await post('/api/site/stop', {}, halt); await askSite(); } }, icon('stop'), 'Stop');
  const siteBox = h('div', { class: 'pr-site', hidden: true });
  const hint = h('p', { class: 'pr-hint', role: 'status', hidden: true });
  const webWords = h('span', {});
  const web = h('div', { class: 'pr-web', role: 'status', hidden: true }, webWords, h('button', { type: 'button', class: 'link-btn', onclick: () => {
    open.internet = true;
    show();
  } }, 'Allow it for this preview'));
  const frameBox = h('div', { class: 'pr-frame' });
  const said = h('p', { class: 'pr-said', role: 'status', hidden: true });
  const noteLabel = h('label', { for: 'preview-note' });
  const noteInput = h('textarea', { id: 'preview-note', class: 'field', rows: '2', maxlength: '800' });
  const noteSend = h('button', { type: 'submit', class: 'btn btn-solid' });
  const noteHint = h('p', { class: 'hint' });
  const noteError = h('p', { class: 'dec-error', role: 'alert' });
  const note = h('form', { class: 'pr-note', hidden: true, onsubmit: (e) => { e.preventDefault(); send(); } }, noteLabel, noteInput, noteError,
    h('div', { class: 'row' }, noteHint, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { endNote(); point.focus(); } }, 'Cancel'), noteSend));
  panel.append(h('div', { class: 'pr-top' }, h('div', { class: 'pr-title' }, h('div', { class: 'pr-names' }, title, by),
    h('button', { type: 'button', class: 'icon-btn t44', 'aria-label': 'Close the preview', title: 'Close', onclick: () => close(true) }, icon('close'))),
  h('div', { class: 'pr-tools' }, versions, phone, point, h('span', { class: 'spacer' }), reload, outside, halt)), hint, web, h('div', { class: 'pr-stage' }, frameBox, said, siteBox), note);

  const dialog = h('dialog', { class: 'dec-full', 'aria-labelledby': 'preview-title' });
  document.body.append(dialog);
  const slot = document.createComment('preview');
  panel.before(slot);
  // Moving a frame loads it again, so the panel moves only when the window gets narrow or wide.
  function place() {
    const inDialog = panel.parentNode === dialog;
    if (narrow.matches !== inDialog) { if (narrow.matches) dialog.append(panel); else slot.after(panel); }
    panel.hidden = !open;
    body.classList.toggle('has-preview', !!open && !narrow.matches);
    if (open && narrow.matches) { if (!dialog.open) dialog.showModal(); } else if (dialog.open) dialog.close();
  }
  narrow.addEventListener('change', place);
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); escape(); });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing && !narrow.matches) { e.preventDefault(); escape(); } });
  function escape() {
    if (!note.hidden) { if (!noteInput.value.trim()) endNote(); } else if (pointing) setPointing(false); else close(true);
  }

  const tell = (message) => frameBox.firstElementChild?.contentWindow?.postMessage({ conflab: 'preview', ...message }, '*');
  function setPointing(on) {
    pointing = on;
    point.setAttribute('aria-pressed', String(on));
    hint.hidden = !on;
    if (on) { setText(hint, 'Click the spot you mean, or draw a circle round it.'); endNote(); }
    tell({ pointing: on });
    if (on) frameBox.firstElementChild?.focus();
  }
  function endNote() {
    spot = null;
    note.hidden = true;
    noteInput.value = '';
    setText(noteError, '');
    drawPins();
  }

  const mine = () => view()?.session?.holder === view()?.me?.id;
  const holder = () => { const id = view()?.session?.holder; return id ? name(id) : null; };
  function drawNote() {
    if (note.hidden) return;
    setText(noteLabel, `Your note on ${spotWords(spot)}`);
    setText(noteSend, mine() ? 'Add to my message' : 'Share note');
    setText(noteHint, mine() ? 'It goes in your message box. You send it from there.'
      : `Everyone in the project can read it. The AI gets it only if ${holder() ?? 'the person in control'} sends it.`);
  }
  let sending = false;
  async function send() {
    if (sending) return;
    if (!noteInput.value.trim()) { noteInput.focus(); return; }
    const text = noteText(noteInput.value, spot);
    const { session } = view();
    if (mine()) {
      addToDraft(session.id, text, { focus: !narrow.matches });
      endNote();
      if (narrow.matches) close(false);
      return;
    }
    sending = noteSend.disabled = noteInput.readOnly = true;
    const { file, place: at, x, y, line } = spot;
    const ok = await post('/api/suggest', { text, spot: { file, place: at, x, y, line } }, null, { session });
    sending = noteSend.disabled = noteInput.readOnly = false;
    if (ok) { endNote(); if (focusLost()) point.focus(); } else setText(noteError, takeError() || 'The note was not shared. Try again.');
  }

  let pinsSig = '';
  let siteAt = '';
  function drawPins(force) {
    if (!open) return;
    const waiting = (view()?.session?.suggestions?.waiting ?? []).filter((w) => w.spot?.file === page);
    const pins = waiting.map((w) => ({ place: w.spot.place, x: w.spot.x, y: w.spot.y, line: w.spot.line, label: (name(w.person) || '?').slice(0, 1).toUpperCase(), text: w.text }));
    if (spot) pins.push({ place: spot.place, x: spot.x, y: spot.y, line: spot.line, label: '+', text: 'Your note' });
    const sig = JSON.stringify(pins);
    if (sig === pinsSig && !force) return;
    pinsSig = sig;
    tell({ pins });
  }

  window.addEventListener('message', (e) => {
    const frame = frameBox.firstElementChild;
    if (!open || !frame || e.source !== frame.contentWindow || e.data?.conflab !== 'preview') return;
    const name = oneLine(e.data.page ?? e.data.spot?.page, 1000);
    if ((open.site ? isAddress(name) : kindOf(name)) && name !== page) { page = name; draw(); }
    if (typeof e.data.away === 'string' && !pointing) { setText(hint, `That link leads out of the preview (${oneLine(e.data.away, 80)}), so it was not followed.`); hint.hidden = false; }
    if (e.data.ready) { drawPins(true); if (pointing) tell({ pointing: true }); }
    if (typeof e.data.refused === 'string' && !open.internet) {
      setText(webWords, `This page wants something from the internet (${oneLine(e.data.refused, 80)}). Previews are kept off it, so parts may be missing. If you allow it, the page can also send out what is in this project.`);
      web.hidden = false;
    }
    if (e.data.stop && pointing) { setPointing(false); point.focus(); }
    if (e.data.spot && pointing) {
      const at = spotFrom(e.data.spot, page);
      if (!at) return;
      setPointing(false);
      spot = at;
      note.hidden = false;
      drawNote();
      drawPins();
      noteInput.focus();
    }
  });

  // ---- which file, and which version of it ----
  function draw() {
    versions.hidden = !!open.site;
    for (const el of [reload, outside, halt]) el.hidden = !open.site || site?.state !== 'on';
    if (open.site) {
      setText(title, 'The running project');
      title.title = '';
      setText(by, site?.state === 'on' ? `On your computer only${site.dir && site.dir !== '.' ? `, from ${site.dir}` : ''}` : 'Not running');
      phone.hidden = point.hidden = site?.state !== 'on';
      drawNote();
      drawPins();
      return;
    }
    point.hidden = false;
    const list = versionsOf(view()?.session?.items, open.file);
    const at = list.findIndex((i) => i.commit === open.commit);
    const item = list[at];
    setText(title, baseName(page));
    title.title = page;
    if (item) setText(by, `Made with ${aiOf(item)} on ${item.by === view().me?.id ? 'your' : `${name(item.by)}'s`} turn`);
    versions.hidden = list.length < 2 || at < 0;
    setText(count, `${at + 1} of ${list.length}`);
    older.disabled = at <= 0;
    newer.disabled = at >= list.length - 1;
    phone.hidden = kindOf(open.file) !== 'page';
    drawNote();
    drawPins();
  }
  // ---- the project itself, running on this computer (src/project-run.mjs) ----
  let site = null;                // as /api/site says
  let siteSig = '';
  let asking = null;
  const askSite = () => {
    asking ??= fetch('/api/site').then((res) => res.json()).then((json) => { if (json.ok) { site = json.site; drawSite(); } }).catch(() => {}).finally(() => { asking = null; });
    return asking;
  };
  const siteFrame = () => h('iframe', { src: site.frame + (isAddress(page) ? page : site.path), title: 'The running project', sandbox: 'allow-scripts allow-same-origin allow-forms', referrerpolicy: 'no-referrer', allow: '' });
  const siteBtnText = h('span', {});
  siteBtn.append(icon('play'), siteBtnText);
  siteBtn.addEventListener('click', () => { if (open?.site) close(true); else openSite(siteBtn); });
  function openSite(button, address = '') {
    from = button;
    const was = open;
    if (pointing) setPointing(false);
    open = { session: view().session.id, site: true };
    shown = '';
    page = address;
    asked += 1;
    frameBox.replaceChildren();
    frameBox.classList.remove('is-picture');
    point.disabled = false;
    web.hidden = hint.hidden = true;
    saying('');
    endNote();
    siteSig = '';
    if (!was) { makeRoom(); keepPlace(place); }
    drawSite();
    askSite();
    title.focus({ preventScroll: true });
  }
  async function startSite(one, button) {
    if (await post('/api/site/start', one, button)) await askSite();
    else { site = { ...site, state: 'failed', error: takeError() || 'The project could not be started. Try again.' }; drawSite(); }
  }
  // Told every second while it matters. It can also stop by itself.
  setInterval(() => { if (open?.site || (site && !['off', 'failed'].includes(site.state))) askSite(); }, 1000);

  function drawSite() {
    const on = site?.state === 'on';
    siteBtn.hidden = !site?.sites.length && !on;
    setText(siteBtnText, on ? 'Running' : 'Run project');
    if (siteBtn.classList.toggle('is-on', on) !== !!siteBtn.querySelector('.on')) { if (on) siteBtn.append(h('span', { class: 'on', 'aria-hidden': 'true' })); else siteBtn.querySelector('.on').remove(); }
    if (!open?.site) return;
    siteBox.hidden = on;
    const sig = JSON.stringify(on ? site.frame : site);
    if (sig === siteSig) return;
    siteSig = sig;
    draw();
    if (on) { outside.href = site.address; frameBox.replaceChildren(siteFrame()); return; }
    frameBox.replaceChildren();
    if (pointing) setPointing(false);
    if (!site) { siteBox.replaceChildren(h('p', {}, 'Looking at the project…')); return; }
    const focused = siteBox.contains(document.activeElement);
    const log = site.log?.trim() ? h('div', { class: 'code' }, h('pre', { tabindex: '0', 'aria-label': 'What the project says' }, site.log.trim()), copyBtn(() => site.log.trim())) : null;
    if (site.state === 'installing' || site.state === 'starting') {
      siteBox.replaceChildren(h('h3', {}, site.state === 'installing' ? 'Installing the project\'s packages…' : 'Starting the project…'), log ?? h('p', { class: 'is' }, 'This can take a minute.'),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-outline', onclick: async (e) => { await post('/api/site/stop', {}, e.currentTarget); await askSite(); } }, 'Stop')));
    } else {
      const failed = site.state === 'failed';
      siteBox.replaceChildren(...[h('h3', {}, failed ? 'The project is not running' : 'Run this project on your computer'),
        failed ? h('p', { role: 'alert' }, site.error) : null, failed ? log : null,
        failed && log && mine() ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-outline', onclick: () => {
          addToDraft(view().session.id, `The project does not run. ${site.error}\n\n\`\`\`\n${site.log.trim().slice(-2500)}\n\`\`\``, { focus: !narrow.matches });
          if (narrow.matches) close(false);
        } }, 'Add this to my message')) : null,
        h('p', {}, 'Conflab starts the project\'s own command and shows the site here, for you only. This is the project\'s code: it can do on your computer whatever you can, and everyone in the session can change it. Start it only if you trust them.'),
        ...site.sites.map((one) => h('div', { class: 'one' }, one.dir === '.' ? null : h('p', {}, 'In the folder ', h('strong', {}, one.dir)),
          ...one.commands.flatMap((c, i) => [h('code', { class: 'mono' }, c.run.join(' ')), h('p', { class: 'is' }, i < one.commands.length - 1 ? `installs the packages the project needs, from the internet. They can run code of their own.${c.is ? ` Then runs: ${c.is}` : ''}` : `runs: ${c.is}`)]),
          h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-solid', onclick: (e) => startSite(one, e.currentTarget) }, one.commands.length > 1 ? 'Install and start' : failed ? 'Start again' : 'Start'))))].filter(Boolean));
    }
    if (focused && !siteBox.contains(document.activeElement)) title.focus({ preventScroll: true });
  }

  function step(by) {
    const list = versionsOf(view()?.session?.items, open.file);
    const next = list[list.findIndex((i) => i.commit === open.commit) + by];
    if (!next) return;
    open.commit = next.commit;
    open.latest = next === list.at(-1);
    show();
  }
  const saying = (text) => { setText(said, text); said.hidden = !text; };
  async function show() {
    const key = `${open.commit} ${open.file} ${open.internet}`;
    if (key !== shown) page = open.file;
    draw();
    if (key === shown) return;
    shown = key;
    const turn = ++asked;
    hint.hidden = true;
    if (pointing) setPointing(false);
    endNote();
    web.hidden = true;
    let got = null;
    let why = 'This preview could not be loaded. Close it and try again.';
    try {
      got = await load(open.commit, open.internet);
      if (!got) why = 'This version is not on your computer yet. Conflab is fetching it. Try again in a moment.';
      else if (!got.files.some((f) => f.file === open?.file)) why = 'This file cannot be shown: it was removed in that change, or it is too large.';
    } catch (err) { why = err.message || why; }
    if (turn !== asked || !open) return;
    base = got?.files.some((f) => f.file === open.file) ? got.base : null;
    point.disabled = !base;
    saying(base ? '' : why);
    if (!base) shown = '';
    const picture = kindOf(open.file) === 'picture';
    frameBox.classList.toggle('is-picture', picture);
    frameBox.replaceChildren(...(base ? [h('iframe', { src: address(base, open.file) + (picture ? '?picture' : ''), title: `Preview of ${open.file}`, sandbox: 'allow-scripts allow-forms', referrerpolicy: 'no-referrer', allow: '' })] : []));
  }
  function openFile(commit, file, button) {
    const list = versionsOf(view()?.session?.items, file);
    from = button;
    const was = open;
    siteBox.hidden = true;
    open = { session: view().session.id, commit, file, latest: list.at(-1)?.commit === commit, internet: was?.file === file && was.internet };
    if (!was) { makeRoom(); keepPlace(place); }
    show();
    title.focus({ preventScroll: true });
  }
  function close(back = false) {
    if (!open) return;
    if (pointing) setPointing(false);
    endNote();
    open = null;
    shown = pinsSig = '';
    asked += 1;
    frameBox.replaceChildren();
    keepPlace(place);
    if (back && from?.isConnected) from.focus();
  }

  // ---- the cards ----
  function cards(item) {
    const files = item.commit ? (item.files ?? []).filter(kindOf) : [];
    if (!files.length) return null;
    const card = (file) => {
      const kind = kindOf(file);
      const look = h('span', { class: `pr-look is-${kind}`, 'aria-hidden': 'true' }, icon(kind === 'page' ? 'page' : 'file'));
      return h('button', { type: 'button', class: 'pr-card', 'data-file': file, title: file, onclick: (e) => openFile(item.commit, file, e.currentTarget) },
        look, h('span', { class: 'pr-card-words' }, h('span', { class: 'pr-card-name' }, baseName(file)), h('span', { class: 'pr-card-kind' }, kind === 'page' ? 'Open the page' : 'Open the picture')));
    };
    const list = files.slice(0, CARDS_MAX).map(card);
    const el = h('div', { class: 'pr-cards' }, list, files.length > CARDS_MAX ? h('span', { class: 'pr-more' }, `and ${files.length - CARDS_MAX} more in the files above`) : null);
    // What the commit has, and the small pictures, only once the cards are in sight.
    new IntersectionObserver((seen, watch) => {
      if (!seen.some((s) => s.isIntersecting)) return;
      watch.disconnect();
      load(item.commit).then((got) => {
        if (!got) return;
        for (const c of list) {
          const { file } = c.dataset;
          if (!got.files.some((f) => f.file === file)) c.remove();
          else if (kindOf(file) === 'picture') c.firstChild.replaceChildren(h('img', { src: address(got.base, file), alt: '' }));
        }
        if (!el.querySelector('.pr-card')) el.remove();
      }).catch(() => { /* the panel says what is wrong */ });
    }).observe(el);
    return el;
  }

  return {
    cards, close,
    // The view changed: a new version of the open file takes its place, unless an older one is being looked at.
    update() {
      // An answer can have made the project one that runs, or changed how it starts.
      const s = view()?.session;
      const now = `${s?.id} ${s?.items?.findLast((i) => i.kind === 'reply' && i.commit)?.commit}`;
      if (s && now !== siteAt) { siteAt = now; askSite(); }
      if (!open) return;
      if (view()?.session?.id !== open.session) { close(); return; }
      if (open.site) { draw(); return; }
      const last = versionsOf(view().session.items, open.file).at(-1);
      if (open.latest && last && last.commit !== open.commit && note.hidden && !pointing) { open.commit = last.commit; show(); } else draw();
    },
    showSpot(at, button) {
      if (isAddress(at.file)) { openSite(button, at.file); return; }
      const last = versionsOf(view()?.session?.items, at.file).at(-1);
      if (last) openFile(last.commit, at.file, button);
    },
  };
}
