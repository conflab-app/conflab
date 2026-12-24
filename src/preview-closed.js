// Runs before all else in a preview (previews.mjs), inside its closed frame: what such a page cannot have there, and
// what the policy of the frame leaves open. preview-helper.js comes right after it.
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

  const refused = new Set();
  document.addEventListener('securitypolicyviolation', (e) => {
    let host = '';
    try { const u = new URL(e.blockedURI); if (u.protocol === 'https:') host = u.host; } catch { /* no address */ }
    if (!host || refused.has(host) || refused.size > 9) return;
    refused.add(host);
    say({ refused: host });
  });
})();
