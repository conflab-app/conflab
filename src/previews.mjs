// Previews: pages and pictures an AI made, shown beside the conversation. They come from here, not from the
// page's own server (server.mjs): another port, so another origin, and the page shows them in a frame that
// has no origin at all. A page an AI wrote may do anything a web page can, so what holds it is:
// - Only files of a commit are given out, read from Git. Nothing is read from the folder, so nothing that was
//   not shared can be in it: no .env, no .git, no link that leads out.
// - The address has a key in it that only Conflab's own page is told.
// - The policy below: no network besides this server, unless the person allows it for that preview; no
//   windows, no downloads, no forms sent, and no going elsewhere (frame-src in server.mjs holds that too).
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { git } from './git.mjs';

const HOST = '127.0.0.1';
export const SIZE_MAX = 30 * 1024 * 1024;
const TREES_MAX = 40;
const HELPER = '-conflab.js';     // in the place of a file at the top of the project

const PAGES = new Set(['.html', '.htm']);
const PICTURES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg']);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};
const extension = (file) => path.posix.extname(file).toLowerCase();

// 'page', 'picture', or null: not something to show.
export function previewKind(file) {
  if (typeof file !== 'string') return null;
  const ext = extension(file);
  return PAGES.has(ext) ? 'page' : PICTURES.has(ext) ? 'picture' : null;
}

// The files of a commit: path -> { id, size }. Without links and submodules.
export async function filesOf(root, sha) {
  const { stdout } = await git(root, ['ls-tree', '-r', '-l', '-z', '--full-tree', sha]);
  const files = new Map();
  for (const row of stdout.split('\0')) {
    const m = /^100\d{3} blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(row);
    if (m) files.set(m[3], { id: m[1], size: Number(m[2]) });
  }
  return files;
}

// A path that starts with "/" means the top of the site, which is often a folder of the project: the nearest
// one above the page that has the file.
export function fromTop(files, page, wanted) {
  const [, name, rest] = /^([^?#]*)([\s\S]*)$/.exec(wanted.replace(/^\/+/, ''));
  let file = name;
  try { file = decodeURIComponent(name); } catch { /* as it is */ }
  for (let dir = path.posix.dirname(page); ; dir = path.posix.dirname(dir)) {
    const at = dir === '.' ? file : `${dir}/${file}`;
    if (found(files, at)) return (dir === '.' ? '' : `${dir.split('/').map(encodeURIComponent).join('/')}/`) + name + rest;
    if (dir === '.') return name + rest;
  }
}

// The file at `p`, where a folder means its index.html. -> its path, or null.
function found(files, p) {
  if (files.has(p)) return p;
  const index = [p.replace(/\/+$/, ''), 'index.html'].filter(Boolean).join('/');
  return files.has(index) ? index : null;
}

// The text of a page, in whatever it is written in. It always goes out as UTF-8, so that a browser reads the same
// letters as withHelper did.
function textOf(bytes) {
  const label = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be'
    : /<meta[^>]*charset\s*=\s*["']?\s*([\w-]+)/i.exec(bytes.toString('latin1', 0, 2048))?.[1];
  try { return new TextDecoder(label ?? 'utf-8').decode(bytes); } catch { return bytes.toString('utf8'); }
}

// Conflab's helper comes first in the page, so that it is there before the page's own scripts. A page inside the
// page (srcdoc) would be without it: the helper puts it in there too, so the browser must not see the attribute first.
function withHelper(bytes, files, page, base) {
  const html = textOf(bytes).replace(/(?<!\.)srcdoc/gi, 'srcd0c')
    .replace(/(\s(?:src|href|poster)\s*=\s*)(["'])\/(?!\/)([^"']*)\2/gi, (_, name, q, to) => `${name}${q}${base}${fromTop(files, page, to)}${q}`);
  const head = /<head(?:\s[^>]*)?>/i.exec(html) ?? /<html(?:\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  const at = head ? head.index + head[0].length : 0;
  return `${html.slice(0, at)}<script src="${base}${HELPER}"></script>${html.slice(at)}`;
}

const escaped = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// A picture in a page of its own, so that a spot in it can be pointed at as in any other.
const picturePage = (src, name, base) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><script src="${base}${HELPER}"></script><title>${escaped(name)}</title>
<style>html,body{height:100%;margin:0}body{display:grid;place-items:center;padding:16px;box-sizing:border-box;background:#e9e9e6 conic-gradient(#fff 25%,#0000 0 50%,#fff 0 75%,#0000 0) 0 0/20px 20px}img{max-width:100%;max-height:calc(100vh - 32px);object-fit:contain}</style></head>
<body><img src="${src}" alt="${escaped(name)}"></body></html>`;

// root: the project. parents: () => the origins of Conflab's own page.
export async function startPreviews({ root, parents }) {
  const helper = Buffer.concat(await Promise.all(['preview-closed.js', 'preview-helper.js'].map((f) => fsp.readFile(new URL(f, import.meta.url)))));
  const keys = new Map();         // key -> { sha, internet }
  const known = new Map();        // `${sha} ${internet}` -> key
  const trees = new Map();        // sha -> a promise of its files, the latest used last
  let port = null;

  function tree(sha) {
    const files = trees.get(sha) ?? filesOf(root, sha);
    trees.delete(sha);
    trees.set(sha, files);
    files.catch(() => trees.delete(sha));
    if (trees.size > TREES_MAX) trees.delete(trees.keys().next().value);
    return files;
  }

  // scripts: a drawing (.svg) opened as a page of its own gets none, as the helper is not in it.
  function headers(internet, scripts) {
    const here = `http://${HOST}:${port}`;
    const web = internet ? ' https:' : '';
    return {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off',
      // The frame has no origin, so its own fonts, modules and data count as another site's.
      'Access-Control-Allow-Origin': '*',
      'Content-Security-Policy': ["default-src 'none'", scripts ? `script-src ${here} 'unsafe-inline' 'unsafe-eval' blob:${web}` : "script-src 'none'", `style-src ${here} 'unsafe-inline'${web}`,
        `img-src ${here} data: blob:${web}`, `font-src ${here} data:${web}`, `media-src ${here} data: blob:${web}`, `connect-src ${here} data: blob:${web}`, 'worker-src blob:',
        `frame-src ${here}`, "form-action 'none'", "base-uri 'none'",
        // Every text that becomes HTML goes through the helper, which looks for pages inside it.
        "require-trusted-types-for 'script'", 'trusted-types default', `frame-ancestors ${here} ${parents().join(' ')}`, 'sandbox allow-scripts allow-forms'].join('; '),
    };
  }

  async function handle(req, res) {
    const no = (status) => { res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end('Not found.'); };
    if (req.headers.host !== `${HOST}:${port}` || req.method !== 'GET') { no(403); return; }
    const m = /^\/([0-9a-f]{48})\/([^?#]*)(\?picture)?/.exec(req.url);
    const what = m && keys.get(m[1]);
    if (!what) { no(404); return; }
    const base = `/${m[1]}/`;
    const send = (type, body) => { res.writeHead(200, { ...headers(what.internet, extension(m[2]) !== '.svg' || type.startsWith('text/html')), 'Content-Type': type }); res.end(body); };
    if (m[2] === HELPER) { send(TYPES['.js'], helper); return; }
    let name;
    try { name = decodeURIComponent(m[2]); } catch { no(404); return; }
    const files = await tree(what.sha);
    const file = found(files, name);
    const type = file && TYPES[extension(file)];
    if (!type || files.get(file).size > SIZE_MAX) { no(404); return; }
    if (m[3] && previewKind(file) === 'picture') { send('text/html; charset=utf-8', picturePage(base + m[2], path.posix.basename(file), base)); return; }
    // A folder without "/" at the end: links in its page would lead to the wrong place.
    if (file !== name && !name.endsWith('/') && name) { res.writeHead(302, { Location: `${base}${m[2]}/`, 'Cache-Control': 'no-store' }); res.end(); return; }
    const { stdout } = await git(root, ['cat-file', 'blob', files.get(file).id], { raw: true, maxBytes: SIZE_MAX + 1024 });
    send(type, PAGES.has(extension(file)) ? withHelper(stdout, files, file, base) : stdout);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => { if (res.headersSent) res.destroy(); else { res.writeHead(500); res.end(); } });
  });
  server.on('clientError', (err, socket) => { socket.destroy(); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, HOST, resolve); });
  ({ port } = server.address());

  return {
    origin: `http://${HOST}:${port}`,
    // What of `names` can be shown as it was in the commit `sha`, and the address it is under.
    async open(sha, names, { internet = false } = {}) {
      const files = await tree(sha);
      const id = `${sha} ${internet}`;
      const key = known.get(id) ?? crypto.randomBytes(24).toString('hex');
      known.set(id, key);
      keys.set(key, { sha, internet });
      return {
        base: `http://${HOST}:${port}/${key}/`,
        files: names.flatMap((file) => (previewKind(file) && files.has(file) && files.get(file).size <= SIZE_MAX ? [{ file, kind: previewKind(file) }] : [])),
      };
    },
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}
