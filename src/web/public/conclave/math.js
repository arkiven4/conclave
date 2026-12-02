/**
 * @fileoverview LaTeX in chat messages (Mattermost parity C9) with the vendored KaTeX 0.16.47
 * (`vendor/katex/`, MIT). Loaded on first use only: a ```latex / ```tex fenced block renders as display
 * math, `$$...$$` inside a line as inline math. KaTeX runs with `trust: false` (no \href, \url, \includegraphics
 * or raw HTML) and bounded size and macro expansion; a formula it cannot parse shows as red source text.
 */
import { html, useEffect, useRef } from './vendor/htm-preact-standalone-3.1.1.js';

let loading = null;
/** Loads KaTeX's script and stylesheet once; resolves to window.katex. */
function loadKatex() {
  loading ??= new Promise((resolve, reject) => {
    const css = Object.assign(document.createElement('link'), {
      rel: 'stylesheet',
      href: 'conclave/vendor/katex/katex.min.css',
    });
    document.head.append(css);
    const js = Object.assign(document.createElement('script'), { src: 'conclave/vendor/katex/katex.min.js' });
    js.onload = () => resolve(window.katex);
    js.onerror = () => ((loading = null), reject(new Error('KaTeX did not load')));
    document.head.append(js);
  });
  return loading;
}

export const MATH_LANGS = new Set(['latex', 'tex', 'math', 'katex']);

/** One formula; shows the source until KaTeX has drawn it. */
export function MathTex({ tex, display = false }) {
  const el = useRef(null);
  useEffect(() => {
    let live = true;
    // The element has no Preact children: KaTeX owns its content (source text until drawn).
    if (el.current) el.current.textContent = tex;
    loadKatex()
      .then((k) => {
        if (!live || !el.current) return;
        k.render(tex, el.current, {
          displayMode: display,
          throwOnError: false,
          trust: false,
          strict: 'ignore',
          maxSize: 20,
          maxExpand: 500,
        });
      })
      .catch(() => {});
    return () => (live = false);
  }, [tex, display]);
  return display
    ? html`<div class="math-block" ref=${el} role="math" aria-label=${tex}></div>`
    : html`<span class="math-inline" ref=${el} role="math" aria-label=${tex}></span>`;
}
