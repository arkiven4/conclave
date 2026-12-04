/**
 * @fileoverview Support page (BRAINSTORM W): tell Support what to fix or add; it is a real coding-agent
 * session in tmux, working in an isolated git worktree of Conclave's code. Users can pick any configured
 * agent or installed CLI, send follow-up instructions, run checks, and apply or undo changes.
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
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
const RUNNER_KEY = 'conclave-support-runner';
const TEMPLATES = [
  ['Fix UI bug', 'Fix UI/UX issue in Conclave: '],
  ['Add feature', 'Add a new feature to Conclave: '],
  ['Update copy / layout', 'Update layout or text in Conclave: '],
  ['Investigate error', 'Investigate and fix this error in Conclave: '],
];

/** Inline two-step confirm button (no blocking browser confirm()). */
function ConfirmBtn({ label, confirmLabel, ariaLabel, disabled, cls = 'btn', onConfirm }) {
  const [armed, setArmed] = useState(false);
  if (armed) {
    return html`<span class="sp-confirm">
      <button
        type="button"
        class=${cls + ' danger-btn'}
        disabled=${disabled}
        aria-label=${ariaLabel}
        onClick=${() => {
          setArmed(false);
          onConfirm();
        }}
      >
        ${confirmLabel}
      </button>
      <button type="button" class="btn small" disabled=${disabled} onClick=${() => setArmed(false)}>Cancel</button>
    </span>`;
  }
  return html`<button
    type="button"
    class=${cls}
    disabled=${disabled}
    aria-label=${ariaLabel}
    onClick=${() => setArmed(true)}
  >
    ${label}
  </button>`;
}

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
    html`<button class="btn small" aria-expanded=${diff !== null} onClick=${showDiff}>
      ${diff === null ? 'Show change' : 'Hide change'}
    </button>`}
    ${t.log &&
    html`<details>
      <summary>Check log</summary>
      <pre class="support-pre">${t.log}</pre>
    </details>`}
    ${diff !== null && html`<pre class="support-pre">${diff}</pre>`}
  </div>`;
}

function StepStrip({ state }) {
  const step = state === 'ready' || state === 'applying' || state === 'restarting' ? 3 : state === 'checking' ? 2 : 1;
  const items = [
    [1, 'Agent edits isolated copy'],
    [2, 'Run checks'],
    [3, 'Apply to Conclave'],
  ];
  return html`<ol class="sp-steps" aria-label="Support workflow">
    ${items.map(
      ([n, label]) =>
        html`<li key=${n} class=${n < step ? 'done' : n === step ? 'now' : ''}>
          <span class="sp-step-num">${n < step ? '✓' : n}</span>
          <span>${label}</span>
        </li>`
    )}
  </ol>`;
}

/** An open request: workflow steps, actions, quick follow-up input, and live terminal. */
function Live({ t, onChanged }) {
  const { action, busy, act } = useTicketActions(t, onChanged);
  const [follow, setFollow] = useState('');
  const [sending, setSending] = useState(false);
  const [msgErr, setMsgErr] = useState('');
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

  const sendFollow = async (e) => {
    e.preventDefault();
    const text = follow.trim();
    if (!text || sending) return;
    setSending(true);
    setMsgErr('');
    try {
      await actionRequest(`api/support/${t.id}/message`, { method: 'POST', body: { text } });
      setFollow('');
      await onChanged();
    } catch (err) {
      setMsgErr(err.message);
    } finally {
      setSending(false);
    }
  };

  const available = terminal?.id === t.sessionId ? terminal?.available : null;
  const live =
    t.goesLive === 'reload' ? 'Applies with a page reload.' : 'Applying restarts Conclave; agents keep going.';
  const runner = t.agentName ? `${t.agentName} (${t.mode || 'claude'})` : t.mode || 'claude';
  const locked = busy || t.state === 'restarting' || t.state === 'applying';
  return html`<section class="sp-live" aria-label="Open support request">
    <${StepStrip} state=${t.state} />
    <div class="sp-bar">
      <div class="sp-bar-text">
        <strong class="sp-req">${t.request}</strong>
        <span class="meta">
          <span class=${'sp-state ' + (TONE[t.state] ?? '')}>${STATE[t.state] ?? t.state}</span> · ${runner} ·
          <code>${t.branch}</code>
          ${t.state === 'ready'
            ? ` · ${live}`
            : ' · Working in an isolated copy; nothing goes live until you click Apply.'}
        </span>
      </div>
      <div class="sp-actions">
        <button class="btn" disabled=${locked || t.state === 'checking'} onClick=${() => act('check')}>
          Run checks
        </button>
        ${t.state === 'ready' &&
        html`<button class="btn primary" disabled=${locked} onClick=${() => act('apply')}>Apply</button>`}
        <${ConfirmBtn}
          label="Discard"
          confirmLabel="Confirm discard"
          ariaLabel="Discard support request"
          disabled=${locked}
          onConfirm=${() => act('discard')}
        />
      </div>
    </div>
    <${ActionStatus} action=${action} />
    <${Details} t=${t} />
    ${OPEN.includes(t.state) &&
    t.sessionId &&
    html`<form class="sp-msg-form" onSubmit=${sendFollow}>
      <label class="sr-only" for="sp-follow">Send follow-up instruction</label>
      <input
        id="sp-follow"
        value=${follow}
        onInput=${(e) => setFollow(e.currentTarget.value)}
        placeholder="Send a follow-up instruction to the agent…"
        disabled=${sending}
      />
      <button class="btn small" disabled=${sending || !follow.trim()}>${sending ? 'Sending…' : 'Send'}</button>
    </form>`}
    ${msgErr && html`<p class="error" role="alert">${msgErr}</p>`}
    ${available === true
      ? html`<div class="pg-term-box sp-term">
          <iframe
            class="term-frame"
            title="Support: coding agent terminal"
            src=${`session/${encodeURIComponent(t.sessionId)}`}
            key=${t.sessionId}
          ></iframe>
          <div class="pg-term-foot">
            <span>Type here or use the prompt box above. When done, press Run checks, then Apply.</span>
            <a href=${`session/${encodeURIComponent(t.sessionId)}`} target="_blank" rel="noopener">Open in new tab</a>
          </div>
        </div>`
      : html`<p class="pg-none" role="status">
          ${available === false
            ? 'Session unavailable. If the work is complete, run checks. To start over, discard this request.'
            : t.sessionId
              ? 'Checking session…'
              : 'Starting support agent…'}
        </p>`}
  </section>`;
}

/** A finished request: one row in the history. */
function Past({ t, onChanged }) {
  const { action, busy, act } = useTicketActions(t, onChanged);
  const runner = t.agentName || t.mode;
  return html`<li class="sp-past">
    <div class="sp-past-row">
      <span class="sp-req">${t.request.split('\n')[0]}</span>
      ${runner && html`<span class="badge">${runner}</span>`}
      <span class=${'sp-state ' + (TONE[t.state] ?? '')}>${STATE[t.state] ?? t.state}</span>
      <span class="meta">${new Date(t.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
      ${t.state === 'applied' &&
      html`<${ConfirmBtn}
        label="Undo"
        confirmLabel="Confirm undo"
        ariaLabel=${`Undo change: ${t.request.split('\n')[0]}`}
        cls="btn small"
        disabled=${busy}
        onConfirm=${() => act('undo')}
      />`}
    </div>
    <${ActionStatus} action=${action} />
    <${Details} t=${t} />
  </li>`;
}

export function SupportPage() {
  const [data, setData] = useState(null);
  const [agents, setAgents] = useState([]);
  const [clis, setClis] = useState([]);
  const [runner, setRunner] = useState(() => {
    try {
      return localStorage.getItem(RUNNER_KEY) || '';
    } catch {
      return '';
    }
  });
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const boxRef = useRef(null);
  const start = usePageAction();

  const load = async () => {
    try {
      const r = await actionRequest('api/support');
      setData(r.json.data);
      setErr('');
    } catch (e) {
      setErr(e.message);
    }
  };
  useEffect(() => {
    load();
    api('api/agents').then((r) => r.ok && setAgents(r.json?.data ?? []));
    api('api/clis').then((r) => r.ok && setClis((r.json?.data ?? []).filter((c) => c.kind === 'agent' && c.installed)));
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 3000);
    return () => clearInterval(t);
  }, []);

  const defaultRunner = clis.find((c) => c.id === 'claude')?.id
    ? 'cli:claude'
    : clis[0]
      ? `cli:${clis[0].id}`
      : agents[0]
        ? `agent:${agents[0].id}`
        : 'cli:claude';
  const picked = runner || defaultRunner;
  const pickRunner = (v) => {
    setRunner(v);
    try {
      localStorage.setItem(RUNNER_KEY, v);
    } catch {
      /* storage blocked */
    }
  };

  const resolveRunner = () => {
    if (picked.startsWith('agent:')) {
      const a = agents.find((x) => x.id === picked.slice(6));
      if (a) return { mode: a.preferredCli || 'claude', model: a.preferredModel, agentName: a.name };
    }
    if (picked.startsWith('cli:')) {
      const id = picked.slice(4);
      const c = clis.find((x) => x.id === id);
      return { mode: id, agentName: c?.name ?? c?.label ?? id };
    }
    return { mode: 'claude' };
  };

  const send = (e) => {
    e.preventDefault();
    const opts = resolveRunner();
    start.run('Starting…', async () => {
      await actionRequest(
        'api/support',
        { method: 'POST', body: { text, ...opts } },
        'Check the request and try again.'
      );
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
      lead="Update or fix Conclave itself in an isolated copy. Pick any agent or coding CLI, review checks, and apply live with one click."
    />
    <${ActionStatus} action=${start} />
    ${err && html`<p class="error" role="alert">${err}</p>`}
    ${data && !data.available && html`<p class="error">${data.reason}</p>`}
    ${data === null && !err && html`<p class="hint">Loading…</p>`}
    ${data?.available &&
    (open
      ? html`<div class="stack">
          <p class="pg-note">
            One Support request runs at a time. Apply or discard the current request to start another.
          </p>
          <${Live} t=${open} onChanged=${load} />
        </div>`
      : html`<form class="pg-box sp-new" onSubmit=${send}>
          <div class="sp-new-head">
            <label for="support-text"><strong>What do you want to change in Conclave?</strong></label>
            <div class="sp-runner">
              <label for="sp-agent">Agent / CLI</label>
              <select id="sp-agent" value=${picked} onChange=${(e) => pickRunner(e.currentTarget.value)}>
                ${agents.length > 0 &&
                html`<optgroup label="Your agents">
                  ${agents.map(
                    (a) =>
                      html`<option key=${a.id} value=${'agent:' + a.id}>
                        ${a.name} (${a.preferredCli || 'claude'})
                      </option>`
                  )}
                </optgroup>`}
                <optgroup label="Installed coding CLIs">
                  ${(clis.length ? clis : [{ id: 'claude', name: 'Claude Code' }]).map(
                    (c) => html`<option key=${c.id} value=${'cli:' + c.id}>${c.name ?? c.label ?? c.id}</option>`
                  )}
                </optgroup>
              </select>
            </div>
          </div>
          <div class="sp-chips" aria-label="Quick templates">
            ${TEMPLATES.map(
              ([label, prefix]) =>
                html`<button
                  type="button"
                  key=${label}
                  class="chip"
                  onClick=${() => {
                    if (!text.trim()) setText(prefix);
                    boxRef.current?.focus();
                  }}
                >
                  ${label}
                </button>`
            )}
          </div>
          <textarea
            id="support-text"
            ref=${boxRef}
            rows="3"
            value=${text}
            onInput=${(e) => setText(e.currentTarget.value)}
            placeholder="e.g. Fix the End button on tablet, or add a dark-mode toggle in Settings"
          ></textarea>
          <div class="sp-actions">
            <span class="meta"
              >Runs in a separate git worktree so your live Conclave stays safe until you click Apply.</span
            >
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
