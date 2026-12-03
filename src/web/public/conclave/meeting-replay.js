import { html, useCallback, useLayoutEffect, useMemo, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { buildReplay, turnText } from './meeting-replay-logic.js';
export { buildReplay, replayFrame } from './meeting-replay-logic.js';

export const DEMO_AGENTS = new Map(
  [
    ['tansy', 'Tansy', 'Reviewer'],
    ['ivo', 'Ivo', 'Builder'],
  ].map(([id, name, role]) => [id, { id, name, role, still: `conclave/character/demo-${id}.svg` }])
);
export const DEMO_MEETING = {
  id: 'demo',
  channel: 'general',
  topic: 'Demo · Library signs',
  mode: 'review',
  state: 'ended',
  participants: [...DEMO_AGENTS.keys()],
  round: 2,
  limits: { maxRounds: 2 },
  startedAt: 0,
  updatedAt: 25_000,
  turns: [
    { ts: 500, by: 'human', round: 1, text: 'Check the new library signs before printing.' },
    { ts: 3500, by: 'tansy', round: 1, text: 'The arrows are clear. Could we make the type larger?' },
    { ts: 10_000, by: 'ivo', round: 1, skipped: 'unreachable', text: '' },
    { ts: 14_000, by: 'ivo', round: 2, text: 'The sample uses larger type now.' },
    { ts: 18_000, by: 'tansy', round: 2, text: 'I can read it from the entrance.' },
  ],
  queue: [],
  waiting: [],
  summary: 'The team reviewed a sample sign from the entrance.',
  decisions: ['Print the sample with larger type.'],
};

export function useReplay(meeting, enabled, visible) {
  const model = useMemo(() => (enabled ? buildReplay(meeting) : null), [enabled, meeting]);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const position = useRef(0);
  const move = (ms) => {
    position.current = ms;
    setTime(ms);
  };
  const seek = useCallback(
    (ms) => {
      setPlaying(false);
      move(Math.max(0, Math.min(model.duration, ms)));
    },
    [model]
  );
  const toggle = () => {
    if (!model?.entries.length) return;
    if (!playing && position.current >= model.duration) move(0);
    setPlaying(!playing);
  };
  useLayoutEffect(() => {
    if (!model || !playing || !visible) return;
    let previous = performance.now();
    let frame;
    const step = (now) => {
      if (document.hidden) return;
      if (now - previous >= 16) {
        move(Math.min(model.duration, position.current + (now - previous) * speed));
        previous = now;
      }
      if (position.current < model.duration) frame = requestAnimationFrame(step);
      else setPlaying(false);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [model, playing, visible, speed]);
  return { model, time, playing, speed, setSpeed, seek, toggle };
}

export function replayTime(ms) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

export function ReplayControls({ replay }) {
  const { model, time, playing, speed, setSpeed, seek, toggle } = replay;
  const empty = !model.entries.length;
  return html`<div class="replay-controls" role="group" aria-label="Replay controls">
    <button type="button" class="btn small" disabled=${empty} onClick=${toggle}>
      ${playing ? 'Pause' : time && time >= model.duration ? 'Restart' : 'Play'}
    </button>
    <span class="replay-position">
      <input
        type="range"
        aria-label="Replay position"
        aria-valuetext=${`${replayTime(time)} of ${replayTime(model.duration)}`}
        value=${Math.floor(time)}
        max=${Math.ceil(model.duration)}
        step="1"
        disabled=${empty}
        onKeyDown=${(e) => {
          const step = { ArrowLeft: -1000, ArrowDown: -1000, ArrowRight: 1000, ArrowUp: 1000 }[e.key];
          if (!step) return;
          e.preventDefault();
          seek(time + step);
        }}
        onInput=${(e) => seek(e.currentTarget.valueAsNumber)}
      />
      <span aria-hidden="true">${replayTime(time)} / ${replayTime(model.duration)}</span>
    </span>
    <select aria-label="Playback speed" value=${speed} onChange=${(e) => setSpeed(Number(e.currentTarget.value))}>
      ${[1, 2, 3, 4, 5, 6, 7, 8].map((rate) => html`<option key=${rate} value=${rate}>${rate}×</option>`)}
    </select>
  </div>`;
}

export function ReplayTranscript({ model, name, seek, copy }) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  return useMemo(() => {
    const matches = model.entries.filter(
      ({ turn }) => !needle || `${name(turn.by)} ${turnText(turn)}`.toLowerCase().includes(needle)
    );
    return html`<section class="meet-summary replay-panel" aria-label="Replay transcript">
      <h3>Turn timeline</h3>
      ${[...model.lanes].map(
        ([by, entries]) =>
          html`<div class="replay-lane" key=${by}>
            <span>${name(by)} <span class="meta">· ${entries.length}</span></span>
            <span class="replay-track" aria-hidden="true">
              ${entries.map(
                ({ seek, turn }, i) =>
                  html`<i
                    key=${i}
                    class=${turn.skipped ? 'failed' : ''}
                    style=${{ left: `${(seek / model.duration) * 100}%` }}
                  ></i>`
              )}
            </span>
          </div>`
      )}
      <div class="replay-search">
        <input
          type="search"
          aria-label="Search transcript"
          placeholder="Search transcript"
          value=${query}
          onInput=${(e) => setQuery(e.currentTarget.value)}
        />
        <button type="button" class="btn small" onClick=${copy}>Copy transcript</button>
      </div>
      ${!matches.length &&
      html`<p class="meta" role="status">${needle ? 'No matching turns.' : 'No recorded turns.'}</p>`}
      <ol class="replay-turns">
        ${matches.map(
          ({ seek: at, turn }, i) =>
            html`<li key=${i}>
              <button
                type="button"
                class="btn small"
                aria-label=${`Jump to ${name(turn.by)} at ${replayTime(at)}`}
                onClick=${() => seek(at)}
              >
                ${replayTime(at)} · ${name(turn.by)}
              </button>
              <p class="pre">${turnText(turn)}</p>
            </li>`
        )}
      </ol>
    </section>`;
  }, [model, name, seek, copy, query]);
}

export function recapFacts(model, name) {
  const most = Math.max(0, ...model.replies.values());
  const busiest = [...model.replies].filter(([, count]) => count === most).map(([by]) => name(by));
  return [
    `Agents: ${model.participants.length ? model.participants.map(name).join(', ') : 'None'}`,
    `Most replies: ${most ? `${busiest.join(', ')} (${most})` : 'None'}`,
    `First recorded failure: ${model.firstFailure ? `${name(model.firstFailure.turn.by)} · ${turnText(model.firstFailure.turn)}` : 'None in the transcript'}`,
    `Longest gap before an agent turn: ${model.longestGap ? `${replayTime(model.longestGap.ms)} · ${name(model.longestGap.entry.turn.by)}` : 'No recorded gap'}`,
    `Possible loops: ${[...model.repeats].map(([by, count]) => `${name(by)} (${count} identical replies in a row)`).join(', ') || 'No repeated replies'}`,
  ];
}

export const REPLAY_SOURCE =
  'Transcript only. Tool activity, file counts, and individual wait times were not recorded.';

export function recapMarkdown(meeting, facts) {
  const escape = (text) => text.replace(/[\\`*_{}\[\]()#+.!|<>~&-]/g, '\\$&');
  const line = (text) => escape(text.replace(/\s+/g, ' ').trim());
  return [
    `# ${line(meeting.topic)}`,
    facts.map((fact) => `- ${line(fact)}`).join('\n'),
    REPLAY_SOURCE,
    ...(meeting.summary ? [`## Summary\n\n${escape(meeting.summary)}`] : []),
    ...(meeting.decisions.length
      ? [`## Decisions\n\n${meeting.decisions.map((decision) => `- ${line(decision)}`).join('\n')}`]
      : []),
  ].join('\n\n');
}
