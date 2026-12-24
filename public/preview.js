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

const KINDS = { a: 'link', button: 'button', img: 'picture', svg: 'picture', video: 'video', input: 'field', select: 'field', textarea: 'field', table: 'table', nav: 'menu', header: 'header', footer: 'footer', form: 'form',
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', p: 'text', span: 'text', li: 'item', label: 'label' };
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim().slice(0, max) : '');
const share = (n) => (typeof n === 'number' && n >= 0 && n <= 1 ? n : 0.5);

// A spot as the frame gave it, as far as it can be used, or null.
export function spotFrom(data, file) {
  const place = oneLine(data?.place, 900);
  if (!place) return null;
  return { file, place, x: share(data.x), y: share(data.y), kind: KINDS[oneLine(data.kind, 20)] ?? 'part', words: oneLine(data.words, 60) };
}
// What was pointed at, for a person: 'the button “Buy now”', or where in a picture.
export function spotWords(spot) {
  if (kindOf(spot.file) === 'picture') {
    const side = (n, a, b) => (n < 0.34 ? a : n > 0.66 ? b : 'middle');
    const [down, across] = [side(spot.y, 'top', 'bottom'), side(spot.x, 'left', 'right')];
    return down === across ? 'the middle of the picture' : `the ${[down, across].join(' ')} of the picture`;
  }
  return spot.words ? `the ${spot.kind} “${spot.words}”` : `this ${spot.kind}`;
}
// The note as everyone and the AI read it: whole without the pin.
export function noteText(text, spot) {
  const where = kindOf(spot.file) === 'picture'
    ? `${Math.round(spot.x * 100)}% from the left, ${Math.round(spot.y * 100)}% from the top` : spot.place;
  return `${text.trim()}\n\n(About ${spotWords(spot)} in ${spot.file}: ${where})`;
}

export function createPreviews({ h, icon, setText, keepPlace, post, addToDraft, focusLost, view, name, aiOf, fetch, narrow, panel, body, makeRoom, takeError }) {
  let open = null;                // { session, commit, file, latest, internet }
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
  const point = h('button', { type: 'button', class: 'btn btn-outline', 'aria-pressed': 'false', onclick: () => setPointing(!pointing) }, 'Point at something');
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
  h('div', { class: 'pr-tools' }, versions, phone, point)), hint, web, h('div', { class: 'pr-stage' }, frameBox, said), note);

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
    if (on) { setText(hint, `Click the spot in the ${kindOf(open.file)} that you mean.`); endNote(); }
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
    const { file, place: at, x, y } = spot;
    const ok = await post('/api/suggest', { text, spot: { file, place: at, x, y } }, null, { session });
    sending = noteSend.disabled = noteInput.readOnly = false;
    if (ok) { endNote(); if (focusLost()) point.focus(); } else setText(noteError, takeError() || 'The note was not shared. Try again.');
  }

  let pinsSig = '';
  function drawPins(force) {
    if (!open) return;
    const waiting = (view()?.session?.suggestions?.waiting ?? []).filter((w) => w.spot?.file === page);
    const pins = waiting.map((w) => ({ place: w.spot.place, x: w.spot.x, y: w.spot.y, label: (name(w.person) || '?').slice(0, 1).toUpperCase(), text: w.text }));
    if (spot) pins.push({ place: spot.place, x: spot.x, y: spot.y, label: '+', text: 'Your note' });
    const sig = JSON.stringify(pins);
    if (sig === pinsSig && !force) return;
    pinsSig = sig;
    tell({ pins });
  }

  window.addEventListener('message', (e) => {
    const frame = frameBox.firstElementChild;
    if (!open || !frame || e.source !== frame.contentWindow || e.data?.conflab !== 'preview') return;
    const name = oneLine(e.data.page ?? e.data.spot?.page, 1000);
    if (kindOf(name) && name !== page) { page = name; draw(); }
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
      if (!open) return;
      if (view()?.session?.id !== open.session) { close(); return; }
      const last = versionsOf(view().session.items, open.file).at(-1);
      if (open.latest && last && last.commit !== open.commit && note.hidden && !pointing) { open.commit = last.commit; show(); } else draw();
    },
    showSpot(at, button) {
      const last = versionsOf(view()?.session?.items, at.file).at(-1);
      if (last) openFile(last.commit, at.file, button);
    },
  };
}
