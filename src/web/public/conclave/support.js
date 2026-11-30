/**
 * @fileoverview Support page (BRAINSTORM W): tell the Support agent what to fix or add; it changes
 * Conclave's own code in a separate copy, Conclave runs the checks, and nothing goes live until you
 * click Apply. Polls `api/support` every 3 s while open (no SSE event).
 */
import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';

const STATE = {
  working: 'Support is working on it',
  checking: 'Running the checks…',
  ready: 'Checks passed: ready to apply',
  failed: 'Checks failed',
  applying: 'Applying…',
  restarting: 'Conclave is restarting…',
  applied: 'Applied',
  undone: 'Undone',
  'rolled-back': 'Did not start, so it was undone',
  discarded: 'Discarded',
};
const OPEN = ['working', 'ready', 'failed'];

function Ticket({ t, onChanged, setErr }) {
  const [msg, setMsg] = useState('');
  const [diff, setDiff] = useState(null);
  const [busy, setBusy] = useState(false);
  const [term, setTerm] = useState(false);
  const act = async (path, body) => {
    setBusy(true);
    setErr('');
    const r = await api(`api/support/${t.id}/${path}`, { method: 'POST', body: body ?? {} });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r, 'Request failed'));
    if (path === 'message') setMsg('');
    onChanged();
  };
  const showDiff = async () => {
    if (diff !== null) return setDiff(null);
    const r = await api(`api/support/${t.id}/diff`);
    setDiff(r.ok ? r.json.data.diff || '(no change yet)' : errorText(r, 'Could not load the change'));
  };
  const live =
    t.goesLive === 'reload'
      ? 'Applies with a page reload, no restart.'
      : 'Applying restarts Conclave; running agents keep going.';
  return html`<section class="panel">
    <p style="white-space:pre-wrap;margin:0 0 8px">${t.request}</p>
    <p class=${t.state === 'failed' || t.state === 'rolled-back' ? 'error' : 'lead'} style="margin:0 0 8px">
      ${STATE[t.state] ?? t.state}${t.state === 'ready' ? ` · ${live}` : ''}
    </p>
    ${t.files?.length ? html`<p class="lead" style="margin:0 0 8px">Files: ${t.files.join(', ')}</p>` : null}
    ${t.log &&
    html`<details>
      <summary>Log</summary>
      <pre class="support-pre">${t.log}</pre>
    </details>`}
    ${diff !== null && html`<pre class="support-pre">${diff}</pre>`}
    ${term &&
    t.sessionId &&
    html`<div class="term-wrap">
      <iframe
        class="term-frame"
        title="Support's terminal"
        src=${`session/${encodeURIComponent(t.sessionId)}`}
      ></iframe>
    </div>`}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      ${OPEN.includes(t.state) &&
      t.sessionId &&
      html`<button class="btn" onClick=${() => setTerm(!term)}>${term ? 'Hide Support' : 'Watch Support'}</button>`}
      ${t.commit &&
      html`<button class="btn" onClick=${showDiff}>${diff === null ? 'Show change' : 'Hide change'}</button>`}
      ${OPEN.includes(t.state) &&
      html`<button class="btn" disabled=${busy} onClick=${() => act('check')}>Run checks</button>`}
      ${t.state === 'ready' &&
      html`<button class="btn primary" disabled=${busy} onClick=${() => act('apply')}>Apply</button>`}
      ${t.state === 'applied' &&
      html`<button class="btn" disabled=${busy} onClick=${() => confirm('Undo this change?') && act('undo')}>
        Undo
      </button>`}
      ${OPEN.includes(t.state) &&
      html`<button class="btn" disabled=${busy} onClick=${() => confirm('Throw this request away?') && act('discard')}>
        Discard
      </button>`}
    </div>
    ${OPEN.includes(t.state) &&
    html`<form
      class="field"
      style="flex-direction:row;gap:8px;margin-top:8px"
      onSubmit=${(e) => {
        e.preventDefault();
        if (msg.trim()) act('message', { text: msg });
      }}
    >
      <input
        style="flex:1"
        value=${msg}
        onInput=${(e) => setMsg(e.target.value)}
        placeholder="Tell Support more…"
        aria-label="Message to Support"
      />
      <button class="btn" disabled=${busy || !msg.trim()}>Send</button>
    </form>`}
  </section>`;
}

export function SupportPage() {
  const [data, setData] = useState(null);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const r = await api('api/support');
    if (r.ok) setData(r.json.data);
    else setErr(errorText(r, 'Could not load Support'));
  };
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 3000);
    return () => clearInterval(t);
  }, []);
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const r = await api('api/support', { method: 'POST', body: { text } });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r, 'Could not start the request'));
    setText('');
    load();
  };
  return html`<main class="page">
    <h1>Support</h1>
    <p class="lead">
      Tell Support about a bug or a feature you want. It changes Conclave's code in a separate copy; nothing goes live
      until you click Apply, and you can Undo it afterwards.
    </p>
    ${err && html`<p class="error" role="alert">${err}</p>`}
    ${data && !data.available && html`<p class="error">${data.reason}</p>`}
    ${data?.available &&
    html`<form class="panel field" onSubmit=${send}>
      <label for="support-text">What do you need?</label>
      <textarea
        id="support-text"
        rows="4"
        value=${text}
        onInput=${(e) => setText(e.target.value)}
        placeholder="e.g. The End button in a meeting does nothing on my tablet"
      ></textarea>
      <button class="btn primary" disabled=${busy || !text.trim()} style="margin-top:8px">Send to Support</button>
    </form>`}
    ${data === null && !err && html`<p class="lead">Loading…</p>`}
    ${data?.tickets.map((t) => html`<${Ticket} key=${t.id} t=${t} onChanged=${load} setErr=${setErr} />`)}
  </main>`;
}
