// Runs first in every page that Conflab shows beside the conversation: the previews (previews.mjs) and the project
// when it runs (project-run.mjs). It is there together with whatever the page brings along, so Conflab's page takes
// what this says as words from a stranger.
(() => {
  const up = window.parent;
  const { postMessage } = up;
  const say = (message) => postMessage.call(up, { conflab: 'preview', ...message }, '*');

  // Which file of the project this page is: a link may have led to another one. In the running project (site) it is
  // the address, which can change without a new page.
  const site = 'site' in document.currentScript.dataset;
  const here = new URL(location.href);
  const file = () => {
    let name = here.pathname.split('/').slice(2).join('/');
    try { name = decodeURIComponent(name); } catch { /* as it is */ }
    return !name || name.endsWith('/') ? `${name}index.html` : name;
  };
  const page = () => (site ? location.pathname : file());

  // ---- pointing at a spot ----
  const RED = '#d3452f';
  let pointing = false;
  let pins = [];
  let box = null;                 // round what is under the mouse
  let layer = null;               // holds the pins
  let line = null;                // being drawn: points in the window
  let ink = null;
  let drew = false;               // the click that ends a drawing is not a click
  const style = (el, css) => { el.style.cssText = `all:initial;${css}`; return el; };
  const make = (css) => style(document.createElement('div'), css);
  const own = (el) => el === box || el === ink || el === layer || !!layer?.contains(el);

  function place(el) {
    const parts = [];
    for (let at = el; at?.nodeType === 1 && at !== document.body && at !== document.documentElement && parts.length < 6; at = at.parentElement) {
      if (at.id && document.querySelectorAll(`#${CSS.escape(at.id)}`).length === 1) { parts.unshift(`#${CSS.escape(at.id)}`); break; }
      const same = [...(at.parentElement?.children ?? [])].filter((c) => c.localName === at.localName);
      parts.unshift(CSS.escape(at.localName) + (same.length > 1 ? `:nth-of-type(${same.indexOf(at) + 1})` : ''));
    }
    return parts.join(' > ') || 'body';
  }
  const words = (el) => (el.getAttribute?.('aria-label') || el.getAttribute?.('alt') || el.innerText || el.getAttribute?.('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const under = (e) => (e.target?.nodeType === 1 ? e.target : e.target?.parentElement) ?? document.body;

  function outline(el) {
    if (!box) { box = make(`position:fixed;z-index:2147483646;pointer-events:none;border:2px solid ${RED};border-radius:4px;box-shadow:0 0 0 2px #fff9`); document.documentElement.append(box); }
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 2}px`, height: `${r.height + 2}px` });
  }
  const part = (n, from, size) => (size ? Math.min(1, Math.max(0, (n - from) / size)) : 0.5);
  function sketch(points) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = style(document.createElementNS(NS, 'svg'), 'position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none');
    for (const [colour, width] of [['#fff', 7], [RED, 3.5]]) {
      const path = document.createElementNS(NS, 'polyline');
      path.setAttribute('points', points.map((p) => p.join(',')).join(' '));
      path.style.cssText = `fill:none;stroke:${colour};stroke-width:${width};stroke-linecap:round;stroke-linejoin:round`;
      svg.append(path);
    }
    return svg;
  }
  // What a drawing is about: what it goes round, or else what it goes over.
  function circled(points) {
    const [xs, ys] = [0, 1].map((i) => points.map((p) => p[i]));
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const inside = [];
    const look = (el) => {
      for (const c of el.children) {
        if (own(c)) continue;
        const r = c.getBoundingClientRect();
        if (!r.width || !r.height) { look(c); continue; }
        const w = Math.min(r.right, right) - Math.max(r.left, left);
        const d = Math.min(r.bottom, bottom) - Math.max(r.top, top);
        if (w <= 0 || d <= 0) { look(c); continue; }
        if (w * d > r.width * r.height * 0.7) inside.push(c); else look(c);
      }
    };
    look(document.body);
    let el = inside[0];
    if (!el) el = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2).find((e) => !own(e)) ?? document.body;
    while (inside.some((c) => !el.contains(c))) el = el.parentElement;
    const r = el.getBoundingClientRect();
    const said = inside.map(words).filter(Boolean).join(', ') || words(el);
    const every = Math.max(1, Math.ceil(points.length / 50));
    const round = (n) => Math.round(n * 1000) / 1000;
    say({ spot: { page: page(), place: place(el), kind: el.localName, words: said.slice(0, 120), x: part((left + right) / 2, r.left, r.width), y: part((top + bottom) / 2, r.top, r.height),
      line: points.filter((_, i) => i % every === 0 || i === points.length - 1).map(([x, y]) => [round((x - r.left) / (r.width || 1)), round((y - r.top) / (r.height || 1))]) } });
  }

  function drawPins() {
    layer?.remove();
    layer = null;
    if (!pins.length) return;
    layer = make('position:absolute;left:0;top:0;width:0;height:0;z-index:2147483645');
    document.documentElement.append(layer);
    const from = layer.getBoundingClientRect();
    for (const p of pins) {
      let el = null;
      try { el = document.querySelector(p.place); } catch { /* not of this page */ }
      if (!el) continue;
      const r = el.getBoundingClientRect();
      let at = [r.left - from.left + r.width * p.x, r.top - from.top + r.height * p.y];
      if (p.line) {
        const points = p.line.map(([x, y]) => [r.left - from.left + r.width * x, r.top - from.top + r.height * y]);
        layer.append(sketch(points));
        // Its pin is where the line is furthest up and to the right.
        at = points.reduce((a, b) => (b[0] - b[1] > a[0] - a[1] ? b : a));
      }
      // Its sharp corner is on the spot, and the rest beside it: what was meant stays readable.
      const below = at[1] < 28;
      const pin = make(`position:absolute;left:${at[0]}px;top:${at[1]}px;transform:translate(0,${below ? 0 : -100}%);display:grid;place-items:center;`
        + `width:24px;height:24px;border-radius:${below ? '4px 50% 50% 50%' : '50% 50% 50% 4px'};background:${RED};color:#fff;font:600 13px/24px system-ui;text-align:center;box-shadow:0 0 0 2px #fff,0 2px 6px #0006`);
      pin.textContent = p.label;
      pin.title = p.text;
      layer.append(pin);
    }
  }

  const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick', 'auxclick', 'submit', 'dragstart']) {
    window.addEventListener(type, (e) => {
      if (!pointing) return;
      if (type === 'pointerdown' && e.button === 0) { line = [[e.clientX, e.clientY]]; drew = false; try { document.documentElement.setPointerCapture(e.pointerId); } catch { /* then without */ } }
      if (type === 'pointerup') finish();
      if (type !== 'touchstart') stop(e);
    }, true);
  }
  const long = (points) => points.some(([x, y]) => Math.hypot(x - points[0][0], y - points[0][1]) > 12);
  function finish() {
    const points = line;
    line = null;
    ink?.remove();
    ink = null;
    if (!points || !long(points)) return;
    drew = true;
    circled(points);
  }
  window.addEventListener('pointermove', (e) => {
    if (!pointing || !line) return;
    line.push([e.clientX, e.clientY]);
    if (!long(line)) return;
    box?.remove();
    box = null;
    ink?.remove();
    ink = make('position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483646');
    ink.append(sketch(line));
    document.documentElement.append(ink);
  }, true);
  window.addEventListener('mousemove', (e) => { if (pointing && !line && !own(e.target)) outline(under(e)); }, true);
  window.addEventListener('click', (e) => {
    if (!pointing) return;
    stop(e);
    if (drew) { drew = false; return; }
    const el = under(e);
    const r = el.getBoundingClientRect();
    say({ spot: { page: page(), place: place(el), kind: el.localName, words: words(el), x: part(e.clientX, r.left, r.width), y: part(e.clientY, r.top, r.height) } });
  }, true);
  window.addEventListener('keydown', (e) => { if (pointing && e.key === 'Escape') { stop(e); say({ stop: true }); } }, true);

  window.addEventListener('message', (e) => {
    if (e.source !== up || e.data?.conflab !== 'preview') return;
    if (typeof e.data.pointing === 'boolean') {
      ({ pointing } = e.data);
      document.documentElement.style.cursor = pointing ? 'crosshair' : '';
      document.documentElement.style.touchAction = pointing ? 'none' : '';
      if (!pointing) { box?.remove(); box = null; ink?.remove(); ink = null; line = null; }
    }
    if (Array.isArray(e.data.pins)) { ({ pins } = e.data); drawPins(); }
  });
  window.addEventListener('resize', () => drawPins());
  window.addEventListener('load', () => { drawPins(); say({ ready: true, page: page() }); });
  // A link that leads out would only leave an error in the frame.
  window.addEventListener('click', (e) => {
    const link = e.target?.closest?.('a[href]');
    if (pointing || !link || e.defaultPrevented) return;
    let to;
    try { to = new URL(link.href, here); } catch { return; }
    if (to.origin !== here.origin) { e.preventDefault(); say({ away: to.host || to.protocol }); }
  });
})();
