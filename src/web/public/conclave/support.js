/**
 * @fileoverview Support page (BRAINSTORM W): tell Support what to fix or add; it is a real Claude Code
 * session in tmux, working in a separate copy of Conclave's code. While a request is open the page IS
 * that session's terminal, so the user talks to Claude directly; the bar above it runs the checks and
 * applies, undoes or discards the change. Polls `api/support` every 3 s while open (no SSE event).
 */
import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { ActionStatus, actionRequest, PageHead, usePageAction } from './page-controls.js';

const STATE = {
  working: 'Working',
  checking: 'Running the checks…',
  ready: 'Checks passed',
  failed: 'Checks failed',
  applying: 'Applying…',
  restarting: 'Conclave is restarting…',
  applied: 'Applied',
  undone: 'Undone',
  'rolled-back': 'Did not start, so it was undone',
  discarded: 'Discarded',
};
const TONE = { working: 'run', checking: 'run', ready: 'ok', failed: 'bad', 'rolled-back': 'bad', applied: 'ok' };
const OPEN = ['working', 'ready', 'failed'];

/** Check / Apply / Undo / Discard for one request, plus its change and check log. */
function useTicketActions(t, onChanged) {
  const action = usePageAction();
  const act = (path) =>
    action.run(
      { check: 'Running the checks…', apply: 'Applying…', undo: 'Undoing…', discard: 'Discarding…' }[path],
      async () => {
        await actionRequest(
          `api/support/${t.id}/${path}`,
          { method: 'POST', body: {} },
          'Check the request and try again.'
        );
        await onChanged();
      }
    );
  return { action, busy: !!action.busy, act };
}

function Details({ t }) {
  const [diff, setDiff] = useState(null);
  const showDiff = async () => {
    if (diff !== null) return setDiff(null);
    const r = await api(`api/support/${t.id}/diff`);
    setDiff(r.ok ? r.json.data.diff || '(no change yet)' : errorText(r, 'Could not load the change'));
  };
  if (!t.commit && !t.log && !t.files?.length) return null;
  return html`<div class="sp-details">
    ${t.files?.length ? html`<p class="meta">Files: <span class="mono">${t.files.join(', ')}</span></p>` : null}
    ${t.commit &&
    html`<button class="btn small" onClick=${showDiff}>${diff === null ? 'Show change' : 'Hide change'}</button>`}
    ${t.log &&
    html`<details>
      <summary>Check log</summary>
      <pre class="support-pre">${t.log}</pre>
    </details>`}
    ${diff !== null && html`<pre class="support-pre">${diff}</pre>`}
  </div>`;
}

/** An open request: its bar, then the live Claude terminal you type into. */
function Live({ t, onChanged }) {
  const { action, busy, act } = useTicketActions(t, onChanged);
  const [terminal, setTerminal] = useState(null);
  useEffect(() => {
    if (!t.sessionId) return;
    let active = true;
    const check = async () => {
      try {
        const r = await api(`api/sessions/${encodeURIComponent(t.sessionId)}`);
        if (active) setTerminal({ id: t.sessionId, available: r.ok && r.json?.success !== false });
      } catch {
        if (active) setTerminal({ id: t.sessionId, available: false });
      }
    };
    void check();
    const timer = setInterval(check, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [t.sessionId]);
  const available = terminal?.id === t.sessionId ? terminal?.available : null;
  const live =
    t.goesLive === 'reload' ? 'Applies with a page reload.' : 'Applying restarts Conclave; agents keep going.';
  return html`<section class="sp-live" aria-label="Open support request">
    <div class="sp-bar">
      <div class="sp-bar-text">
        <strong class="sp-req">${t.request}</strong>
        <span class="meta"
          ><span class=${'sp-state ' + (TONE[t.state] ?? '')}>${STATE[t.state] ?? t.state}</span>${t.state === 'ready'
            ? ` · ${live}`
            : ' · Claude Code works in a copy of Conclave; nothing is live until you apply.'}</span
        >
      </div>
      <div class="sp-actions">
        <button class="btn" disabled=${busy || t.state === 'checking'} onClick=${() => act('check')}>Run checks</button>
        ${t.state === 'ready' &&
        html`<button class="btn primary" disabled=${busy} onClick=${() => act('apply')}>Apply</button>`}
        <button class="btn" disabled=${busy} onClick=${() => confirm('Throw this request away?') && act('discard')}>
          Discard
        </button>
      </div>
    </div>
    <${ActionStatus} action=${action} />
    <${Details} t=${t} />
    ${available === true
      ? html`<div class="pg-term-box sp-term">
          <iframe
            class="term-frame"
            title="Support: Claude Code terminal"
            src=${`session/${encodeURIComponent(t.sessionId)}`}
            key=${t.sessionId}
          ></iframe>
          <div class="pg-term-foot">Type here to talk to Claude. When it is done, press Run checks, then Apply.</div>
        </div>`
      : html`<p class="pg-none" role="status">
          ${available === false
            ? 'Session unavailable. If the work is complete, run checks. To start over, discard this request.'
            : t.sessionId
              ? 'Checking session…'
              : 'Starting Claude Code…'}
        </p>`}
  </section>`;
}

/** A finished request: one row in the history. */
function Past({ t, onChanged }) {
  const { action, busy, act } = useTicketActions(t, onChanged);
  return html`<li class="sp-past">
    <div class="sp-past-row">
      <span class="sp-req">${t.request.split('\n')[0]}</span>
      <span class=${'sp-state ' + (TONE[t.state] ?? '')}>${STATE[t.state] ?? t.state}</span>
      <span class="meta">${new Date(t.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
      ${OPEN.includes(t.state) &&
      html`<button
        class="btn small"
        disabled=${busy}
        onClick=${() => confirm('Throw this request away?') && act('discard')}
      >
        Discard
      </button>`}
      ${t.state === 'applied' &&
      html`<button class="btn small" disabled=${busy} onClick=${() => confirm('Undo this change?') && act('undo')}>
        Undo
      </button>`}
    </div>
    <${ActionStatus} action=${action} />
    <${Details} t=${t} />
  </li>`;
}

export function SupportPage() {
  const [data, setData] = useState(null);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const start = usePageAction();
  const load = async () => {
    try {
      const r = await actionRequest('api/support');
      setData(r.json.data);
      setErr('');
    } catch (err) {
      setErr(err.message);
    }
  };
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 3000);
    return () => clearInterval(t);
  }, []);
  const send = (e) => {
    e.preventDefault();
    start.run('Starting…', async () => {
      await actionRequest('api/support', { method: 'POST', body: { text } }, 'Check the request and try again.');
      setText('');
      await load();
      return 'Request started. The Support terminal opens here.';
    });
  };
  const tickets = data?.tickets ?? [];
  const open = tickets.find((t) => OPEN.includes(t.state) || ['checking', 'applying', 'restarting'].includes(t.state));
  const past = tickets.filter((t) => t !== open);
  return html`<main class="page wide sp-page">
    <${PageHead}
      title="Support"
      lead="A Claude Code session that changes Conclave itself, in a separate copy. Nothing goes live until you click Apply, and Undo takes it back."
    />
    <${ActionStatus} action=${start} />
    ${err && html`<p class="error" role="alert">${err}</p>`}
    ${data && !data.available && html`<p class="error">${data.reason}</p>`}
    ${data === null && !err && html`<p class="lead">Loading…</p>`}
    ${data?.available &&
    (open
      ? html`<${Live} t=${open} onChanged=${load} />`
      : html`<form class="pg-box sp-new" onSubmit=${send}>
          <label for="support-text"><strong>What do you need?</strong></label>
          <textarea
            id="support-text"
            rows="3"
            value=${text}
            onInput=${(e) => setText(e.target.value)}
            placeholder="e.g. The End button in a meeting does nothing on my tablet"
          ></textarea>
          <div class="sp-actions">
            <span class="meta">Opens a Claude Code terminal here; keep talking to it there.</span>
            <button class="btn primary" disabled=${!!start.busy || !text.trim()}>
              ${start.busy || 'Start Support'}
            </button>
          </div>
        </form>`)}
    ${past.length > 0 &&
    html`<h2 class="sp-h2">Earlier requests</h2>
      <ul class="sp-list">
        ${past.map((t) => html`<${Past} key=${t.id} t=${t} onChanged=${load} />`)}
      </ul>`}
  </main>`;
}
