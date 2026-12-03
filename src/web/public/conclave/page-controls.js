import { html, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';

/** Page title with its one-line lead on the left and the page's own buttons or filters on the right. */
export function PageHead({ title, lead, children }) {
  return html`<div class="pg-head">
    <div class="pg-head-text">
      <h1>${title}</h1>
      ${lead && html`<p class="lead">${lead}</p>`}
    </div>
    ${children}
  </div>`;
}

/** A page or section with nothing to show yet: what goes here, and the one thing to do about it. */
export function Empty({ title, children, action }) {
  return html`<div class="pg-empty">
    <strong>${title}</strong>
    ${children && html`<p>${children}</p>`} ${action}
  </div>`;
}

export function usePageAction() {
  const locked = useRef(false);
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState({});
  async function run(label, work) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(label);
    setResult({});
    try {
      setResult({ ok: await work() });
      return true;
    } catch (err) {
      setResult({ error: err.message });
      return false;
    } finally {
      locked.current = false;
      setBusy('');
    }
  }
  return { busy, result, run };
}

export async function actionRequest(path, options, recovery) {
  let r;
  try {
    r = await api(path, options);
  } catch {
    throw new Error('Connection lost. Check your connection to Conclave and try again.');
  }
  if (!r.ok || r.json?.success === false) {
    const message = errorText(r, 'Request failed.');
    throw new Error(recovery ? `${message} ${recovery}` : message);
  }
  return r;
}

export function ActionStatus({ action }) {
  if (action.result.error) return html`<p class="error" role="alert">${action.result.error}</p>`;
  if (action.busy || action.result.ok)
    return html`<p class="hint" role="status">${action.busy || action.result.ok}</p>`;
  return null;
}
