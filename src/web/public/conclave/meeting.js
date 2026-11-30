/**
 * @fileoverview Conclave meeting room (BRAINSTORM L step 7): gallery of agent tiles, a stage that
 * shows the shared agent's live terminal (the classic single-session window in a same-origin frame,
 * so the user can take control by typing), the meeting chat (transcript + instructions to everyone
 * or privately to one agent) and the controls. Live via SSE `agent:meeting`. Also the new-meeting
 * dialog opened from a channel. Everything an agent wrote renders as text.
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { subscribe } from './events.js';
import { BASE, link, navigate } from './router.js';
import { agentAvatar } from './workspaces.js';

const enc = encodeURIComponent;
export const MODES = [
  ['standup', 'Standup', 'One round, each says what they did and what is next.'],
  ['brainstorm', 'Brainstorm', 'Round 1 all at once (no anchoring), then in turn.'],
  ['review', 'Technical review', 'In turn; the moderator closes each round.'],
  ['research', 'Research', 'In turn; the moderator closes each round.'],
  ['planning', 'Planning', 'In turn; ends with decisions.'],
  ['debate', 'Debate', 'In turn, alternating in the order you list them.'],
  ['free', 'Free', 'The moderator picks who speaks next.'],
];
/** A slow GET or POST answer must not overwrite a newer SSE update. */
const newer = (next) => (cur) => (cur && cur.id === next.id && cur.updatedAt > next.updatedAt ? cur : next);

const STATE_LABEL = {
  draft: 'Not started',
  running: 'Live',
  paused: 'Paused',
  closing: 'Wrapping up',
  ended: 'Ended',
};

/** The new-meeting dialog: topic, mode, who, limits. Creates and starts, then opens the room. */
export function NewMeeting({ ws, agents, channel, onClose }) {
  const [topic, setTopic] = useState('');
  const [mode, setMode] = useState('standup');
  const [who, setWho] = useState(new Set(ws.agents));
  const [rounds, setRounds] = useState(3);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const order = ws.agents.filter((a) => who.has(a));
    const c = await api(`api/workspaces/${enc(ws.id)}/meetings`, {
      method: 'POST',
      body: { topic: topic.trim(), mode, participants: order, channel, limits: { maxRounds: Number(rounds) } },
    });
    if (!c.ok) {
      setBusy(false);
      return setErr(errorText(c, 'Could not create the meeting.'));
    }
    const s = await api(`api/meetings/${enc(c.json.data.id)}/start`, { method: 'POST' });
    setBusy(false);
    if (!s.ok) setErr(errorText(s, 'Created, but it could not start.'));
    navigate(`/w/${enc(ws.id)}/m/${enc(c.json.data.id)}`);
  }
  return html`<dialog ref=${dialog} class="dialog" aria-labelledby="nm-title" onClose=${onClose}>
    <form method="dialog" onSubmit=${submit}>
      <h2 id="nm-title">Start a meeting</h2>
      <label for="nm-topic">Topic</label>
      <input id="nm-topic" value=${topic} maxlength="500" required onInput=${(e) => setTopic(e.currentTarget.value)} />
      <fieldset>
        <legend>Kind of meeting</legend>
        ${MODES.map(
          ([v, label, hint]) =>
            html`<label class="radio" key=${v}>
              <input type="radio" name="mode" value=${v} checked=${mode === v} onChange=${() => setMode(v)} />
              <span><strong>${label}</strong> <span class="meta">${hint}</span></span>
            </label>`
        )}
      </fieldset>
      <fieldset>
        <legend>Who joins</legend>
        ${ws.agents.map((a) => {
          const ag = agents.get(a);
          return html`<label class="radio" key=${a}>
            <input
              type="checkbox"
              checked=${who.has(a)}
              onChange=${(e) => {
                const n = new Set(who);
                e.currentTarget.checked ? n.add(a) : n.delete(a);
                setWho(n);
              }}
            />
            <span>${ag?.name ?? a}${ws.lead === a ? ' (lead, moderates)' : ''}</span>
          </label>`;
        })}
      </fieldset>
      ${mode !== 'standup' &&
      html`<label for="nm-rounds">Rounds (at most)</label>
        <input
          id="nm-rounds"
          type="number"
          min="1"
          max="10"
          value=${rounds}
          onInput=${(e) => setRounds(e.currentTarget.value)}
        />`}
      <p class="meta">
        Each turn uses the agent's coding agent quota. Turns are cut at 2,000 characters and skipped after 5 minutes.
      </p>
      ${err && html`<p class="error" role="alert">${err}</p>`}
      <div class="row-btns">
        <button type="button" class="btn" onClick=${() => dialog.current.close()}>Cancel</button>
        <button class="btn primary" disabled=${busy || !who.size || !topic.trim()}>Start meeting</button>
      </div>
    </form>
  </dialog>`;
}

function Tile({ a, agents, m, live, onStage, onNote }) {
  const ag = agents.get(a) ?? { id: a, name: a };
  const speaking = m.waiting.includes(a) && (m.state === 'running' || m.state === 'closing');
  const last = [...m.turns].reverse().find((t) => t.by === a && t.round === m.round);
  const status = !live
    ? 'Offline'
    : speaking
      ? 'Speaking'
      : last?.skipped
        ? `Skipped (${last.skipped})`
        : last?.pass
          ? 'Passed'
          : live.working
            ? 'Working'
            : live.sessionId
              ? 'Idle'
              : 'Not started';
  return html`<li class=${'tile' + (speaking ? ' speaking' : '') + (m.shared === a ? ' shared' : '')}>
    <img class="av" src=${agentAvatar(ag)} alt="" width="64" height="64" />
    <span class="name">${ag.name}${m.moderator === a ? html` <span class="badge">moderator</span>` : ''}</span>
    <span class="meta">${ag.role || ag.preferredCli || ''}</span>
    <span class=${'tile-state st-' + status.split(' ')[0].toLowerCase()}>${status}</span>
    <span class="tile-btns">
      <button class="btn small" disabled=${!live?.sessionId} onClick=${() => onStage(m.shared === a ? null : a)}>
        ${m.shared === a ? 'Off stage' : 'On stage'}
      </button>
      ${m.state !== 'ended' && html`<button class="btn small" onClick=${() => onNote(a)}>Private note</button>`}
    </span>
  </li>`;
}

export function MeetingPage({ id, mid }) {
  const [m, setM] = useState(null);
  const [ws, setWs] = useState(null);
  const [agents, setAgents] = useState(new Map());
  const [live, setLive] = useState({});
  const [err, setErr] = useState('');
  const [text, setText] = useState('');
  const [to, setTo] = useState('');
  const [invite, setInvite] = useState('');
  const log = useRef(null);
  const msgBox = useRef(null);

  useEffect(() => {
    Promise.all([api(`api/meetings/${enc(mid)}`), api(`api/workspaces/${enc(id)}`), api('api/agents')]).then(
      ([r, w, a]) => {
        if (!r.ok) return setErr(errorText(r, 'Meeting not found.'));
        setM(newer(r.json.data));
        if (w.ok) setWs(w.json.data);
        const list = a.ok ? (Array.isArray(a.json) ? a.json : (a.json.data ?? [])) : [];
        setAgents(new Map(list.map((x) => [x.id, x])));
      }
    );
    return subscribe('agent:meeting', ({ meeting }) => meeting.id === mid && setM(newer(meeting)));
  }, [mid]);

  const who = m?.participants.join(',');
  useEffect(() => {
    if (!m) return;
    let stop = false;
    const load = () =>
      Promise.all(
        m.participants.map((a) =>
          api(`api/workspaces/${enc(id)}/agents/${enc(a)}/session`).then((r) => [a, r.ok ? r.json.data : null])
        )
      ).then((pairs) => !stop && setLive(Object.fromEntries(pairs)));
    load();
    const t = setInterval(load, 4000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [who]);

  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [m?.turns.length]);

  if (!m)
    return html`<main class="page">
      ${err ? html`<p class="error" role="alert">${err}</p>` : html`<p class="lead">Loading…</p>`}
    </main>`;

  const name = (a) => (a === 'human' ? 'You' : (agents.get(a)?.name ?? a));
  const act = async (action, body) => {
    setErr('');
    const r = await api(`api/meetings/${enc(mid)}/${action}`, { method: 'POST', body: body ?? {} });
    if (!r.ok) setErr(errorText(r, 'That did not work.'));
    else setM(newer(r.json.data));
    return r;
  };
  const stage = m.shared && live[m.shared]?.sessionId;
  const modeLabel = MODES.find(([v]) => v === m.mode)?.[1] ?? m.mode;
  const others = (ws?.agents ?? []).filter((a) => !m.participants.includes(a));
  const ended = m.state === 'ended';

  return html`<div class="meeting">
    <header class="chat-head meet-head">
      <a href=${`${BASE}w/${enc(id)}/c/${enc(m.channel)}`} onClick=${link(`/w/${enc(id)}/c/${enc(m.channel)}`)}
        >← #${m.channel}</a
      >
      <h1 id="mt-title">${m.topic}</h1>
      <span class="badge">${modeLabel}</span>
      <span class=${'badge mstate-' + m.state} role="status">
        ${STATE_LABEL[m.state]}${m.round ? ` · round ${m.round} of ${m.limits.maxRounds}` : ''}
      </span>
      <span class="spacer"></span>
      ${m.state === 'draft' && html`<button class="btn primary" onClick=${() => act('start')}>Start</button>`}
      ${m.state === 'running' && html`<button class="btn" onClick=${() => act('pause')}>Pause</button>`}
      ${m.state === 'paused' && html`<button class="btn primary" onClick=${() => act('resume')}>Resume</button>`}
      ${!ended &&
      html`<button class="btn danger" onClick=${() => confirm('End the meeting for everyone?') && act('end')}>
        End
      </button>`}
    </header>
    ${err && html`<p class="error" role="alert">${err}</p>`}
    ${ended && m.endedReason && html`<p class="meta meet-note">Ended: ${m.endedReason}.</p>`}

    <div class="meet-body">
      <section class="meet-main" aria-labelledby="mt-title">
        ${stage &&
        html`<div class="stage">
          <p class="meta">
            ${name(m.shared)} is sharing their terminal. Typing in it goes to ${name(m.shared)}.
            <button class="btn small" onClick=${() => act('share', {})}>Stop sharing</button>
          </p>
          <iframe
            class="term-frame"
            title=${`Terminal of ${name(m.shared)}`}
            src=${`session/${enc(stage)}`}
            key=${stage}
          ></iframe>
        </div>`}
        <ul class=${'gallery' + (stage ? ' small' : '')} aria-label="Participants">
          ${m.participants.map(
            (a) =>
              html`<${Tile}
                key=${a}
                a=${a}
                m=${m}
                agents=${agents}
                live=${live[a]}
                onStage=${(x) => act('share', x ? { agentId: x } : {})}
                onNote=${(x) => {
                  setTo(x);
                  msgBox.current?.focus();
                }}
              />`
          )}
        </ul>
        ${!ended &&
        others.length > 0 &&
        html`<form
          class="invite"
          onSubmit=${async (e) => {
            e.preventDefault();
            if (invite && (await act('invite', { agentId: invite })).ok) setInvite('');
          }}
        >
          <label for="mt-invite">Invite</label>
          <select id="mt-invite" value=${invite} onChange=${(e) => setInvite(e.currentTarget.value)}>
            <option value="">Choose an agent</option>
            ${others.map((a) => html`<option key=${a} value=${a}>${name(a)}</option>`)}
          </select>
          <button class="btn" disabled=${!invite}>Invite</button>
        </form>`}
        ${(m.summary || m.decisions.length > 0) &&
        html`<section class="meet-summary" aria-labelledby="mt-sum">
          <h2 id="mt-sum">Summary</h2>
          ${m.summary && html`<p class="pre">${m.summary}</p>`}
          ${m.decisions.length > 0 &&
          html`<h3>Decisions</h3>
            <ul>
              ${m.decisions.map((d, i) => html`<li key=${i}>${d}</li>`)}
            </ul>`}
        </section>`}
      </section>

      <aside class="meet-chat" aria-labelledby="mt-chat">
        <h2 id="mt-chat" class="side-label">Meeting chat</h2>
        <ol class="turns" ref=${log} aria-live="polite">
          ${m.turns.length === 0 &&
          html`<li class="meta">
            ${m.state === 'draft' ? 'Start the meeting to open the first turn.' : 'Waiting for the first turn…'}
          </li>`}
          ${m.turns.map(
            (t, i) =>
              html`<li key=${i} class=${'turn' + (t.by === 'human' ? ' mine' : '')}>
                <span class="msg-who">${name(t.by)}</span>
                <span class="meta"> · ${t.round ? `round ${t.round}` : 'before start'}</span>
                <div class="pre">
                  ${t.skipped ? html`<em>Skipped (${t.skipped})</em>` : t.pass ? html`<em>Passed</em>` : t.text}
                </div>
              </li>`
          )}
        </ol>
        ${!ended &&
        Object.keys(m.notes).length > 0 &&
        html`<p class="meta meet-pending">
          Private note waiting for ${Object.keys(m.notes).map(name).join(', ')} (sent with their next turn).
        </p>`}
        ${!ended &&
        html`<form
          class="composer"
          onSubmit=${async (e) => {
            e.preventDefault();
            if (!text.trim()) return;
            const r = await act('instruct', { text: text.trim(), ...(to ? { to } : {}) });
            if (r.ok) setText('');
          }}
        >
          <label for="mt-to" class="sr-only">Send to</label>
          <select id="mt-to" value=${to} onChange=${(e) => setTo(e.currentTarget.value)}>
            <option value="">Everyone</option>
            ${m.participants.map((a) => html`<option key=${a} value=${a}>Only ${name(a)} (private)</option>`)}
          </select>
          <label for="mt-msg" class="sr-only">Message</label>
          <textarea
            id="mt-msg"
            ref=${msgBox}
            rows="2"
            maxlength="4000"
            placeholder=${to ? `Private note for ${name(to)}'s next turn` : 'Say something to everyone'}
            value=${text}
            onInput=${(e) => setText(e.currentTarget.value)}
            onKeyDown=${(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                e.currentTarget.form.requestSubmit();
              }
            }}
          ></textarea>
          <button class="btn primary" disabled=${!text.trim()}>Send</button>
        </form>`}
      </aside>
    </div>
  </div>`;
}
