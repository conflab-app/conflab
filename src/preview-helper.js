// Runs first in every preview (previews.mjs), inside its closed frame, together with whatever the page brings
// along. So Conflab's page takes what this says as words from a stranger. It speaks only when it is spoken to,
// or when something the page wanted from the internet was refused.
(() => {
  const up = window.parent;
  const { postMessage } = up;
  const say = (message) => postMessage.call(up, { conflab: 'preview', ...message }, '*');

  // A frame without an origin has no storage, and asking for it is an error that ends many a page's script.
  for (const name of ['localStorage', 'sessionStorage']) {
    const kept = new Map();
    const store = {
      getItem: (k) => kept.get(String(k)) ?? null, setItem: (k, v) => { kept.set(String(k), String(v)); }, removeItem: (k) => { kept.delete(String(k)); },
      clear: () => kept.clear(), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
    };
    try { Object.defineProperty(window, name, { value: store, configurable: true }); } catch { /* then without */ }
  }

  // The policy knows no rule for this way out to the network, so it is taken away: here, and in every page inside
  // the page, which would have one of its own. Such a page is a text (srcdoc), and gets this helper first.
  // There is no other kind: previews.mjs puts it in the project's own pages, and nothing else may be shown.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) { try { Object.defineProperty(window, name, { value: undefined }); } catch { /* not there */ } }

  const me = `<script src="${document.currentScript.src}"></script>`;
  const hidden = (html) => html.replace(/srcdoc/gi, 'srcd0c');
  if (window.trustedTypes) {
    window.trustedTypes.createPolicy('default', { createHTML: (html, _, sink) => (/srcdoc/i.test(sink) ? me + html : hidden(html)), createScript: (s) => s, createScriptURL: (s) => s });
    // The page's own rules for such texts would go round this one. Without it, libraries use plain texts.
    Object.defineProperty(window, 'trustedTypes', { value: undefined });
  }
  // A document that is loaded, not made from a text.
  Object.defineProperty(XMLHttpRequest.prototype, 'responseXML', { value: null });
  const { set, get } = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseType');
  Object.defineProperty(XMLHttpRequest.prototype, 'responseType', { get, set(v) { if (String(v) !== 'document') set.call(this, v); } });
  const inside = (el) => { if (el.localName === 'iframe' && el.hasAttribute('srcd0c')) { const html = el.getAttribute('srcd0c'); el.removeAttribute('srcd0c'); el.srcdoc = html; } };
  new MutationObserver((all) => {
    for (const m of all) {
      if (m.type === 'attributes') inside(m.target);
      for (const n of m.addedNodes) if (n.nodeType === 1) { inside(n); n.querySelectorAll('iframe[srcd0c]').forEach(inside); }
    }
  }).observe(document, { subtree: true, childList: true, attributeFilter: ['srcd0c'] });

  // Which file of the project this page is: a link may have led to another one.
  const here = new URL(location.href);
  let page = here.pathname.split('/').slice(2).join('/');
  try { page = decodeURIComponent(page); } catch { /* as it is */ }
  if (!page || page.endsWith('/')) page += 'index.html';

  const refused = new Set();
  document.addEventListener('securitypolicyviolation', (e) => {
    let host = '';
    try { const u = new URL(e.blockedURI); if (u.protocol === 'https:') host = u.host; } catch { /* no address */ }
    if (!host || refused.has(host) || refused.size > 9) return;
    refused.add(host);
    say({ refused: host });
  });

  // ---- pointing at a spot ----
  const RED = '#d3452f';
  let pointing = false;
  let pins = [];
  let box = null;                 // round what is under the mouse
  let layer = null;               // holds the pins
  const style = (el, css) => { el.style.cssText = `all:initial;${css}`; return el; };
  const make = (css) => style(document.createElement('div'), css);
  const own = (el) => el === box || layer?.contains(el);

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
      // Its sharp corner is on the spot, and the rest beside it: what was meant stays readable.
      const top = r.top - from.top + r.height * p.y;
      const below = top < 28;
      const pin = make(`position:absolute;left:${r.left - from.left + r.width * p.x}px;top:${top}px;transform:translate(0,${below ? 0 : -100}%);display:grid;place-items:center;`
        + `width:24px;height:24px;border-radius:${below ? '4px 50% 50% 50%' : '50% 50% 50% 4px'};background:${RED};color:#fff;font:600 13px/24px system-ui;text-align:center;box-shadow:0 0 0 2px #fff,0 2px 6px #0006`);
      pin.textContent = p.label;
      pin.title = p.text;
      layer.append(pin);
    }
  }

  const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick', 'auxclick', 'submit']) window.addEventListener(type, (e) => { if (pointing && type !== 'touchstart') stop(e); }, true);
  window.addEventListener('mousemove', (e) => { if (pointing && !own(e.target)) outline(under(e)); }, true);
  window.addEventListener('click', (e) => {
    if (!pointing) return;
    stop(e);
    const el = under(e);
    const r = el.getBoundingClientRect();
    const part = (n, from, size) => (size ? Math.min(1, Math.max(0, (n - from) / size)) : 0.5);
    say({ spot: { page, place: place(el), kind: el.localName, words: words(el), x: part(e.clientX, r.left, r.width), y: part(e.clientY, r.top, r.height) } });
  }, true);
  window.addEventListener('keydown', (e) => { if (pointing && e.key === 'Escape') { stop(e); say({ stop: true }); } }, true);

  window.addEventListener('message', (e) => {
    if (e.source !== up || e.data?.conflab !== 'preview') return;
    if (typeof e.data.pointing === 'boolean') {
      ({ pointing } = e.data);
      document.documentElement.style.cursor = pointing ? 'crosshair' : '';
      if (!pointing) { box?.remove(); box = null; }
    }
    if (Array.isArray(e.data.pins)) { ({ pins } = e.data); drawPins(); }
  });
  window.addEventListener('resize', () => drawPins());
  window.addEventListener('load', () => { drawPins(); say({ ready: true, page }); });
  // A link that leads out would only leave an error in the frame.
  window.addEventListener('click', (e) => {
    const link = e.target?.closest?.('a[href]');
    if (pointing || !link || e.defaultPrevented) return;
    let to;
    try { to = new URL(link.href, here); } catch { return; }
    if (to.origin !== here.origin) { e.preventDefault(); say({ away: to.host || to.protocol }); }
  });
})();
