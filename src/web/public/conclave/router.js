/** @fileoverview Conclave client router: paths relative to <base href>, history API, link handler. */

export const BASE = new URL(document.baseURI).pathname; // always ends with '/'

/** App path ('/login') from the address bar, without the mount prefix. */
export function currentPath() {
  const p = location.pathname;
  return p.startsWith(BASE) ? '/' + p.slice(BASE.length) : p;
}

let rerender = () => {};
/** App sets this to its own re-render. */
export function onNavigate(fn) {
  rerender = fn;
}
export function navigate(path, replace = false) {
  const url = BASE + path.replace(/^\//, '');
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  rerender();
}
window.addEventListener('popstate', () => rerender());

/** onClick for an in-app <a>: keeps ctrl/cmd-click as a new tab. */
export function link(path) {
  return (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(path);
  };
}
