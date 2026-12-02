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
import { meetingDefaults } from './pages.js';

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
// Office photos shipped in public/backgrounds (CREDITS.md there); an agent gets one by its id.
const BACKGROUNDS = Array.from({ length: 10 }, (_, i) => `backgrounds/office-${String(i + 1).padStart(2, '0')}.webp`);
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
  const defaults = meetingDefaults();
  const [rounds, setRounds] = useState(defaults.maxRounds);
  const [later, setLater] = useState(''); // datetime-local value; empty = start now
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
    const startAt = later ? new Date(later).getTime() : undefined;
    const c = await api(`api/workspaces/${enc(ws.id)}/meetings`, {
      method: 'POST',
      body: {
        topic: topic.trim(),
        mode,
        participants: order,
        channel,
        leadModerates: defaults.leadModerates,
        limits: {
          maxChars: defaults.maxChars,
          turnTimeoutSec: defaults.turnTimeoutSec,
          maxMinutes: defaults.maxMinutes,
          maxRounds: Number(rounds),
        },
        ...(startAt ? { startAt } : {}),
      },
    });
    if (!c.ok) {
      setBusy(false);
      return setErr(errorText(c, 'Could not create the meeting.'));
    }
    if (!startAt) {
      const s = await api(`api/meetings/${enc(c.json.data.id)}/start`, { method: 'POST' });
      if (!s.ok) setErr(errorText(s, 'Created, but it could not start.'));
    }
    setBusy(false);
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
      <label for="nm-later">Start later (optional)</label>
      <input id="nm-later" type="datetime-local" value=${later} onInput=${(e) => setLater(e.currentTarget.value)} />
      <p class="meta">
        Each turn uses the agent's coding agent quota. Turns are cut at ${defaults.maxChars.toLocaleString()} characters
        and skipped after ${Math.round(defaults.turnTimeoutSec / 60)} min (Settings → Meetings).
      </p>
      ${err && html`<p class="error" role="alert">${err}</p>`}
      <div class="row-btns">
        <button type="button" class="btn" onClick=${() => dialog.current.close()}>Cancel</button>
        <button class="btn primary" disabled=${busy || !who.size || !topic.trim()}>
          ${later ? 'Schedule meeting' : 'Start meeting'}
        </button>
      </div>
    </form>
  </dialog>`;
}

/** Stroke icons for the meeting toolbar (24-unit paths, drawn like the chat page's icons). */
const ICON = {
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M8 5v14M16 5v14',
  next: 'M5 5l9 7-9 7zM18 5v14',
  mode: 'M4 6h16M4 12h11M4 18h7',
  invite: 'M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M8.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M19 8v6M22 11h-6',
  share: 'M3 4h18v12H3zM8 20h8M12 16v4M9 10l3-3 3 3M12 7v6',
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  stop: 'M7.9 2h8.2L22 7.9v8.2L16.1 22H7.9L2 16.1V7.9zM12 8v4M12 16h.01',
  end: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  term: 'M4 17l6-6-6-6M12 19h8',
  note: 'M2 6h20v12H2zM22 6l-10 7L2 6',
  people:
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
};
const Icon = ({ d, size = 20 }) =>
  html`<svg
    width=${size}
    height=${size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d=${d} />
  </svg>`;

/**
 * An agent's face with a templated animation per state (Option A of the avatar brainstorm):
 * idle breathes, working bobs with typing dots, speaking pulses a ring with sound bars,
 * needs-approval nudges with a badge. Offline and ended are still. Reduced motion keeps the badges only.
 */
export function AnimatedAvatar({ src, mood, size = 96 }) {
  return html`<span class=${'avs mood-' + mood}>
    <img class="av" src=${src} alt="" width=${size} height=${size} />
    ${mood === 'working' && html`<span class="av-typing" aria-hidden="true"><i></i><i></i><i></i></span>`}
    ${mood === 'speaking' && html`<span class="av-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`}
    ${mood === 'needs' && html`<span class="av-badge" aria-hidden="true">!</span>`}
  </span>`;
}

/** Background photo of an agent's meeting tile, with the dark scrim that keeps its name readable. */
export function tileBackground(url) {
  return `linear-gradient(180deg, rgba(21,57,63,.25) 0%, rgba(21,57,63,.55) 55%, rgba(21,57,63,.92) 100%), url(${url})`;
}

function Tile({ a, agents, m, live, approval, onStage, onNote }) {
  const ag = agents.get(a) ?? { id: a, name: a };
  const speaking = m.waiting.includes(a) && (m.state === 'running' || m.state === 'closing');
  const last = [...m.turns].reverse().find((t) => t.by === a && t.round === m.round);
  const ended = m.state === 'ended';
  const status = approval
    ? 'Needs approval'
    : !live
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
  const mood = ended
    ? 'rest'
    : approval
      ? 'needs'
      : !live
        ? 'offline'
        : speaking
          ? 'speaking'
          : live.working
            ? 'working'
            : live.sessionId
              ? 'idle'
              : 'rest';
  const bg = ag.background
    ? `backgrounds/${ag.background}.webp`
    : BACKGROUNDS[[...ag.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 0) % BACKGROUNDS.length];
  const onStageNow = m.shared === a;
  return html`<li
    class=${'tile mood-' + mood + (speaking ? ' speaking' : '') + (onStageNow ? ' shared' : '')}
    style=${{ backgroundImage: tileBackground(BASE + bg) }}
  >
    <span class="tile-host"
      >${[ag.preferredCli, !ag.host || ag.host === 'local' ? 'this computer' : ag.host]
        .filter(Boolean)
        .join(' · ')}</span
    >
    <${AnimatedAvatar} src=${agentAvatar(ag)} mood=${mood} size=${96} />
    <span class="tile-doing">${last?.text ? last.text.slice(0, 90) : ag.role || ''}</span>
    <span class="tile-bar">
      <span class="name">${ag.name}</span>
      ${m.moderator === a && html`<span class="badge">moderator</span>`}
      <span class="spacer"></span>
      ${!ended && html`<span class=${'tile-state st-' + status.split(' ')[0].toLowerCase()}>${status}</span>`}
    </span>
    <span class="tile-btns">
      <button
        class="tbtn"
        disabled=${!live?.sessionId}
        title=${onStageNow ? 'Hide terminal' : 'Show terminal'}
        aria-label=${(onStageNow ? 'Hide terminal of ' : 'Show terminal of ') + ag.name}
        aria-pressed=${onStageNow}
        onClick=${() => onStage(onStageNow ? null : a)}
      >
        <${Icon} d=${ICON.term} size=${16} />
      </button>
      ${!ended &&
      html`<button
        class="tbtn"
        title="Private message"
        aria-label=${'Private message to ' + ag.name}
        onClick=${() => onNote(a)}
      >
        <${Icon} d=${ICON.note} size=${16} />
      </button>`}
    </span>
  </li>`;
}

/** Minutes and seconds since the meeting started, ticking once a second. */
function Elapsed({ since }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.round((Date.now() - since) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return html`<span class="meta" aria-label="Elapsed time">${h ? `${h}:` : ''}${mm}:${ss}</span>`;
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
  const [tab, setTab] = useState('Chat');
  const [panel, setPanel] = useState(() => window.innerWidth > 900);
  const [asking, setAsking] = useState(new Set()); // session ids with an approval waiting
  useEffect(() => {
    const load = () =>
      api('api/approvals').then(
        (r) =>
          r.ok &&
          setAsking(new Set((r.json.data.approvals ?? []).filter((x) => x.kind !== 'idle').map((x) => x.sessionId)))
      );
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  const log = useRef(null);
  const msgBox = useRef(null);
  const stageFrame = useRef(null);
  const [shareWho, setShareWho] = useState('');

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

  /** A toolbar button that opens a small menu above it (a native <details>, closed again after a pick). */
  const pop = (icon, label, body) =>
    html`<details class="mpop">
      <summary class="mbtn" title=${label}>
        <span class="mbtn-ic"><${Icon} d=${icon} /></span><span class="mbtn-l">${label}</span>
      </summary>
      <div class="mpop-menu">${body}</div>
    </details>`;
  const closePop = (e) => {
    const d = e.currentTarget.closest('details');
    if (d) d.open = false;
  };
  const sideTabs = ['Chat', 'Transcript', `Decisions${m.decisions.length ? ` (${m.decisions.length})` : ''}`];

  return html`<div class=${'meeting' + (panel ? ' with-panel' : '')}>
    <header class="meet-head">
      <span class=${'meet-dot mstate-' + m.state} aria-hidden="true"></span>
      <div class="meet-title">
        <h1 id="mt-title">${m.topic}</h1>
        <span class="meta" role="status">
          ${[
            ws?.name,
            modeLabel,
            STATE_LABEL[m.state],
            m.round && `round ${m.round} of ${m.limits.maxRounds}`,
            m.moderator && `moderator ${name(m.moderator)}`,
            stage && `${name(m.shared)} is sharing its terminal`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      <span class="spacer"></span>
      <span class="meet-pill" title="Agents in this meeting"
        ><${Icon} d=${ICON.people} size=${16} />${m.participants.length}</span
      >
      ${m.startedAt &&
      !ended &&
      html`<span class=${'meet-pill' + (m.state === 'running' ? ' live' : '')}
        ><span class="meet-live-dot" aria-hidden="true"></span><${Elapsed} since=${m.startedAt}
      /></span>`}
      <a
        class="btn small"
        href=${`${BASE}w/${enc(id)}/c/${enc(m.channel)}`}
        onClick=${link(`/w/${enc(id)}/c/${enc(m.channel)}`)}
        >Back to #${m.channel}</a
      >
    </header>
    ${err && html`<p class="error meet-note" role="alert">${err}</p>`}
    ${ended && m.endedReason && html`<p class="meta meet-note">Ended: ${m.endedReason}.</p>`}

    <div class="meet-body">
      <section class="meet-main" aria-labelledby="mt-title">
        ${stage &&
        html`<div class="stage">
          <div class="stage-head">
            <img
              class="av"
              src=${agentAvatar(agents.get(m.shared) ?? { id: m.shared, name: m.shared })}
              alt=""
              width="24"
              height="24"
            />
            <strong>${name(m.shared)}</strong>
            <span class="meta"> ${agents.get(m.shared)?.preferredCli ?? ''} · ${ws?.caseName ?? ''} </span>
            <span class="spacer"></span>
            <span class=${'tile-state st-' + (live[m.shared]?.working ? 'working' : 'idle')}
              >${live[m.shared]?.working ? 'Working' : 'Idle'}</span
            >
          </div>
          <iframe
            ref=${stageFrame}
            class="term-frame"
            title=${`Terminal of ${name(m.shared)}`}
            src=${`session/${enc(stage)}`}
            key=${stage}
          ></iframe>
          <div class="stage-actions">
            <button class="btn primary" onClick=${() => stageFrame.current?.focus()}>
              Take control (type into ${name(m.shared)})
            </button>
            <button class="btn" onClick=${() => act('share', {})}>Stop sharing</button>
            <span class="meta">This is ${name(m.shared)}'s real session, not a copy.</span>
          </div>
        </div>`}
        <ul
          class=${'gallery' + (stage ? ' small' : '') + ` n${Math.min(m.participants.length, 5)}`}
          aria-label="Participants"
        >
          ${m.participants.map(
            (a) =>
              html`<${Tile}
                key=${a}
                a=${a}
                m=${m}
                agents=${agents}
                live=${live[a]}
                approval=${!!live[a]?.sessionId && asking.has(live[a].sessionId)}
                onStage=${(x) => act('share', x ? { agentId: x } : {})}
                onNote=${(x) => {
                  setTo(x);
                  setTab('Chat');
                  setPanel(true);
                  setTimeout(() => msgBox.current?.focus());
                }}
              />`
          )}
        </ul>
      </section>

      ${panel &&
      html`<aside class="meet-chat" aria-labelledby="mt-chat">
        <h2 id="mt-chat" class="sr-only">Meeting chat</h2>
        <div class="ch-tabs" role="tablist" aria-label="Meeting side">
          ${sideTabs.map(
            (t) =>
              html`<button
                key=${t}
                role="tab"
                aria-selected=${tab === t.split(' ')[0]}
                class=${tab === t.split(' ')[0] ? 'on' : ''}
                onClick=${() => setTab(t.split(' ')[0])}
              >
                ${t}
              </button>`
          )}
        </div>
        ${tab === 'Decisions' &&
        html`<section class="meet-summary">
          ${!m.summary &&
          !m.decisions.length &&
          html`<p class="meta">The moderator writes the summary and decisions when the meeting ends.</p>`}
          ${m.summary &&
          html`<h3>Summary</h3>
            <p class="pre">${m.summary}</p>`}
          ${m.decisions.length > 0 &&
          html`<h3>Decisions</h3>
            <ul>
              ${m.decisions.map((d, i) => html`<li key=${i}>${d}</li>`)}
            </ul>`}
        </section>`}
        ${tab === 'Transcript' &&
        html`<div class="meet-summary">
          <button
            class="btn small"
            onClick=${() =>
              navigator.clipboard
                ?.writeText(
                  m.turns
                    .filter((t) => !t.skipped && !t.pass)
                    .map((t) => `${name(t.by)} (round ${t.round}): ${t.text}`)
                    .join('\n\n')
                )
                .catch(() => undefined)}
          >
            Copy transcript
          </button>
          ${m.turns
            .filter((t) => !t.skipped && !t.pass)
            .map(
              (t, i) =>
                html`<p key=${i} class="pre"><strong>${name(t.by)}</strong> · round ${t.round}<br />${t.text}</p>`
            )}
        </div>`}
        ${tab === 'Chat' &&
        html`<ol class="turns" ref=${log} aria-live="polite">
          ${m.turns.length === 0 &&
          html`<li class="meta">
            ${m.state === 'draft'
              ? m.startAt
                ? `Starts by itself ${new Date(m.startAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}, or press Start now.`
                : 'Start the meeting to open the first turn.'
              : 'Waiting for the first turn…'}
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
        </ol>`}
        ${tab === 'Chat' &&
        !ended &&
        Object.keys(m.notes).length > 0 &&
        html`<p class="meta meet-pending">
          Private note waiting for ${Object.keys(m.notes).map(name).join(', ')} (sent with their next turn).
        </p>`}
        ${tab === 'Chat' &&
        !ended &&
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
      </aside>`}
    </div>

    <footer class="meet-bar" aria-label="Meeting controls">
      <div class="meet-bar-mid">
        ${m.state === 'draft' &&
        html`<button class="mbtn go" onClick=${() => act('start')}>
          <span class="mbtn-ic"><${Icon} d=${ICON.play} /></span><span class="mbtn-l">Start</span>
        </button>`}
        ${m.state === 'running' &&
        html`<button class="mbtn" onClick=${() => act('pause')}>
          <span class="mbtn-ic"><${Icon} d=${ICON.pause} /></span><span class="mbtn-l">Pause</span>
        </button>`}
        ${m.state === 'paused' &&
        html`<button class="mbtn go" onClick=${() => act('resume')}>
          <span class="mbtn-ic"><${Icon} d=${ICON.play} /></span><span class="mbtn-l">Resume</span>
        </button>`}
        ${!ended &&
        m.state !== 'draft' &&
        m.mode !== 'standup' &&
        pop(
          ICON.next,
          'Next speaker',
          html`<label for="mt-next">Who speaks next</label>
            <select
              id="mt-next"
              value=${m.nextPick ?? ''}
              onChange=${(e) => {
                const v = e.currentTarget.value;
                closePop(e);
                if (v) act('next', { agentId: v });
              }}
            >
              <option value="">In turn</option>
              ${m.participants.map((a) => html`<option key=${a} value=${a}>${name(a)}</option>`)}
            </select>`
        )}
        ${!ended &&
        m.state !== 'draft' &&
        pop(
          ICON.mode,
          'Mode',
          html`<label for="mt-mode">Mode, from the next turn</label>
            <select
              id="mt-mode"
              value=${m.mode}
              onChange=${(e) => {
                const v = e.currentTarget.value;
                closePop(e);
                act('mode', { mode: v });
              }}
            >
              ${MODES.map(([v, l]) => html`<option key=${v} value=${v}>${l}</option>`)}
            </select>`
        )}
        ${!ended &&
        others.length > 0 &&
        pop(
          ICON.invite,
          'Invite',
          html`<label for="mt-invite">Invite an agent</label>
            <select
              id="mt-invite"
              value=${invite}
              onChange=${(e) => {
                const v = e.currentTarget.value;
                closePop(e);
                if (v) act('invite', { agentId: v }).then((r) => r.ok && setInvite(''));
              }}
            >
              <option value="">Pick an agent</option>
              ${others.map((a) => html`<option key=${a} value=${a}>${name(a)}</option>`)}
            </select>`
        )}
        ${!ended &&
        (stage
          ? html`<button class="mbtn on" onClick=${() => act('share', {})}>
              <span class="mbtn-ic"><${Icon} d=${ICON.share} /></span><span class="mbtn-l">Stop sharing</span>
            </button>`
          : pop(
              ICON.share,
              'Share terminal',
              html`<label for="mt-share">Whose terminal?</label>
                <select
                  id="mt-share"
                  value=${shareWho}
                  onChange=${(e) => {
                    const v = e.currentTarget.value;
                    closePop(e);
                    if (v) act('share', { agentId: v }).then(() => setShareWho(''));
                  }}
                >
                  <option value="">Pick an agent</option>
                  ${m.participants
                    .filter((a) => live[a]?.sessionId)
                    .map((a) => html`<option key=${a} value=${a}>${name(a)}</option>`)}
                </select>`
            ))}
        <button class=${'mbtn' + (panel ? ' on' : '')} aria-pressed=${panel} onClick=${() => setPanel(!panel)}>
          <span class="mbtn-ic"><${Icon} d=${ICON.chat} /></span><span class="mbtn-l">Chat</span>
        </button>
      </div>
      ${!ended &&
      html`<div class="meet-bar-end">
        <button
          class="mbtn warn"
          title="Stop every agent now"
          onClick=${() =>
            confirm('Emergency stop: stop every agent now?') &&
            api('api/agents/estop', { method: 'POST', body: { on: true, reason: 'meeting: ' + m.topic } }).then((r) =>
              !r.ok ? setErr(errorText(r, 'The emergency stop did not turn on.')) : act('pause')
            )}
        >
          <span class="mbtn-ic"><${Icon} d=${ICON.stop} /></span><span class="mbtn-l">Emergency stop</span>
        </button>
        <button class="mbtn end" onClick=${() => confirm('End the meeting for everyone?') && act('end')}>
          <span class="mbtn-ic"><${Icon} d=${ICON.end} /></span><span class="mbtn-l">End meeting</span>
        </button>
      </div>`}
    </footer>
  </div>`;
}
