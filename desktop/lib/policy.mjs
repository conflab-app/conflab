// What a project window may load, and what happens to links that point elsewhere.
// A project window shows one thing only: the page served by its own Conflab server.

// 'http://127.0.0.1:4747' for 'http://127.0.0.1:4747/?t=…'; null for anything that is not a URL.
export function originOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

// May the window itself go to `url`? Only within its own server's origin.
export function navigationAllowed(url, origin) {
  return typeof origin === 'string' && origin !== '' && originOf(url) === origin;
}

// A link that wants a new window: web links go to the default browser, anything else
// (file:, javascript:, mailto:, custom schemes) is dropped.
export function externalAction(url) {
  return originOf(url) === null ? 'drop' : 'browser';
}
