/**
 * @fileoverview Conclave meeting room (BRAINSTORM L step 7): gallery of agent tiles, a stage that
 * shows the shared agent's live terminal (the classic single-session window in a same-origin frame,
 * so the user can take control by typing), the meeting chat (transcript + instructions to everyone
 * or privately to one agent) and the controls. Live via SSE `agent:meeting`. Also the new-meeting
 * dialog opened from a channel. Everything an agent wrote renders as text.
 */
import {
  html,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { subscribe } from './events.js';
import { BASE, link, navigate } from './router.js';
import { agentAvatar } from './workspaces.js';
import { APPEARANCE_KEY, appearance, meetingDefaults, saveAppearance, useReducedMotion } from './pages.js';
import {
  BREATH_MS,
  SETTLE_MS,
  enqueueSpeech,
  galleryFit,
  stepSpotlight,
  tileState,
  urgencyOrder,
} from './meeting-logic.js';
import { ActivityDetails, ActivityTicker, DelegationTree, useMeetingActivity } from './meeting-activity.js';
import { CharacterTile, confetti, useTileVisibility } from './meeting-motion.js';
import { SharedScreen, useSharedScreen } from './meeting-screen.js';
import { createMeetingAudio } from './meeting-audio.js';
import {
  DEMO_AGENTS,
  DEMO_MEETING,
  REPLAY_SOURCE,
  ReplayControls,
  ReplayTranscript,
  recapFacts,
  recapMarkdown,
  replayFrame,
  useReplay,
} from './meeting-replay.js';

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

const REACTIONS = [
  ['👍', 'Thumbs up'],
  ['👏', 'Applause'],
  ['❤️', 'Love'],
  ['😂', 'Laugh'],
  ['🎉', 'Celebrate'],
  ['👀', 'Watching'],
];

const SHORTCUTS = [
  ['Space', 'Pause or resume'],
  ['M', 'Mute or unmute sound'],
  ['T', 'Toggle transcript'],
  ['R', 'Toggle recap after the meeting'],
  ['L', 'Toggle agents list'],
  ['G', 'Switch gallery and focus'],
  ['J / K', 'Spotlight next or previous agent'],
  ['?', 'Show shortcuts'],
];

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
  pin: 'M16 4l4 4-4 3v5l-3 3-4-4-5 5m5-5-4-4 3-3h5z',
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

function Tile({
  a,
  agents,
  m,
  live,
  state,
  onStage,
  presenting,
  showingTerminal,
  onNote,
  onPin,
  onDetail,
  activity,
  waitingOn,
  delegatedTo,
  pageVisible,
  pinned,
  spotlight,
  tiles,
  quality,
  motion,
  audio,
  speech,
  speaker,
  leaving,
  glance,
  layout,
  replayTime,
}) {
  const ag = agents.get(a) ?? { id: a, name: a };
  const { mood, label, pose, thought } = state;
  const ended = m.state === 'ended';
  const replaying = replayTime !== undefined;
  const tile = useRef(null);
  const visible = useTileVisibility(tile);
  useLayoutEffect(() => {
    const element = tile.current;
    tiles.current.set(a, element);
    return () => tiles.current.delete(a);
  }, [a]);
  const failure = activity?.failure?.call;
  const previousFailure = useRef(failure);
  useEffect(() => {
    const changed = previousFailure.current !== failure;
    previousFailure.current = failure;
    if (!changed || !failure || Date.now() - activity.failure.at > 8000 || !motion || !visible || leaving) return;
    const frame = tile.current?.querySelector('.tile-character, .avs');
    const shake = frame?.animate?.(
      [{ translate: '0' }, { translate: '-4px' }, { translate: '4px' }, { translate: '-2px' }, { translate: '0' }],
      { duration: 480, easing: 'ease-out' }
    );
    return () => shake?.cancel();
  }, [failure, motion, visible, leaving]);
  const talking = speech?.by === a && speech.phase === 'line';
  const isCharacter = /^character:[a-f0-9]{64}$/.test(ag.avatar ?? '');
  const [shownThought, setShownThought] = useState(false);
  useEffect(() => {
    if (replaying || !thought || !visible || leaving) return;
    setShownThought(true);
    const timer = setTimeout(() => setShownThought(false), 2600);
    return () => clearTimeout(timer);
  }, [mood, visible, leaving, replaying]);
  const bg = ag.background
    ? `backgrounds/${ag.background}.webp`
    : BACKGROUNDS[[...ag.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 0) % BACKGROUNDS.length];
  return html`<li
    ref=${tile}
    class=${'tile mood-' +
    mood +
    (spotlight ? ' spotlight' : '') +
    (talking ? ' speaking' : '') +
    (presenting ? ' shared' : '') +
    (leaving ? ' leaving' : '') +
    (!visible ? ' call-offscreen' : '')}
    style=${{ backgroundImage: tileBackground(BASE + bg) }}
    onClick=${(e) => {
      if (!replaying && !leaving && !e.target.closest('button') && !window.getSelection()?.toString()) onDetail(a);
    }}
    inert=${leaving || undefined}
  >
    ${!ag.still &&
    html`<span class="tile-host"
      >${[ag.preferredCli, !ag.host || ag.host === 'local' ? 'this computer' : ag.host]
        .filter(Boolean)
        .join(' · ')}</span
    >`}
    ${isCharacter
      ? html`<${CharacterTile}
          key=${ag.avatar}
          agent=${ag}
          visible=${visible}
          leaving=${leaving}
          quality=${quality}
          pose=${pose}
          speech=${speech}
          speaker=${speaker}
          tiles=${tiles}
          motion=${motion}
          mouthLevel=${audio.level}
          glance=${glance}
          layout=${layout}
          replayTime=${replayTime}
        />`
      : html`<${AnimatedAvatar}
          src=${ag.still ? BASE + ag.still : agentAvatar(ag)}
          mood=${talking
            ? 'speaking'
            : mood === 'speaking' || (mood === 'working' && !activity?.active)
              ? 'idle'
              : mood}
        />`}
    ${leaving
      ? html`<span class="call-bubble">Goodbye</span><span class="call-particles" aria-hidden="true"></span>`
      : talking
        ? html`<span class="call-bubble" aria-hidden="true">${speech.text}</span>`
        : ag.role && html`<span class="tile-doing">${ag.role}</span>`}
    ${thought &&
    (shownThought || mood === 'waiting') &&
    visible &&
    !leaving &&
    html`<span
      class=${mood === 'waiting' && !shownThought ? 'call-thought call-wait' : 'call-thought'}
      key=${mood}
      aria-hidden="true"
      >${thought}</span
    >`}
    <span class="tile-bar">
      ${!replaying &&
      !leaving &&
      html`<${ActivityTicker}
        activity=${activity}
        visible=${visible && pageVisible}
        waiting=${waitingOn}
        delegated=${delegatedTo}
        stalled=${mood === 'stuck'}
      />`}
      ${replaying
        ? html`<strong class="name">${ag.name}</strong>`
        : html`<button type="button" class="name" aria-label=${'Activity for ' + ag.name} onClick=${() => onDetail(a)}>
            ${ag.name}
          </button>`}
      ${m.moderator === a && html`<span class="badge">moderator</span>`}
      <span class="spacer"></span>
      <span class=${'tile-state st-' + mood}>${leaving ? 'Leaving' : label}</span>
    </span>
    <span class="tile-btns">
      <button
        class="tbtn"
        aria-label=${'Spotlight ' + ag.name}
        title=${replaying ? 'Spotlight' : 'Spotlight for 25 seconds'}
        aria-pressed=${pinned}
        onClick=${() => onPin(a)}
      >
        <${Icon} d=${ICON.pin} size=${16} />
      </button>
      ${!replaying &&
      html`<button
        class="tbtn"
        disabled=${!live?.sessionId}
        title=${showingTerminal ? 'Hide terminal' : 'Show terminal'}
        aria-label=${(showingTerminal ? 'Hide terminal of ' : 'Show terminal of ') + ag.name}
        aria-pressed=${showingTerminal}
        onClick=${() => onStage(showingTerminal ? null : a)}
      >
        <${Icon} d=${ICON.term} size=${16} />
      </button>`}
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
function Elapsed({ since, visible }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!visible) return;
    tick((x) => x + 1);
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [visible]);
  const s = Math.max(0, Math.round((Date.now() - since) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return html`<span class="meta" aria-label="Elapsed time">${h ? `${h}:` : ''}${mm}:${ss}</span>`;
}

export function MeetingPage({ id, mid, language = 'en' }) {
  const demo = mid === DEMO_MEETING.id;
  const [m, setM] = useState(() => (demo ? DEMO_MEETING : null));
  const [replaying, setReplaying] = useState(demo);
  const ended = m?.state === 'ended';
  const [ws, setWs] = useState(null);
  const [agents, setAgents] = useState(() => (demo ? DEMO_AGENTS : new Map()));
  const [live, setLive] = useState({});
  const [err, setErr] = useState('');
  const [text, setText] = useState('');
  const [to, setTo] = useState('');
  const [invite, setInvite] = useState('');
  const [tab, setTab] = useState(demo ? 'Transcript' : 'Chat');
  const [detail, setDetail] = useState(null);
  const detailTab = useRef(null);
  const recapControl = useRef(null);
  const [panel, setPanel] = useState(() => window.innerWidth > 900);
  const [focus, setFocus] = useState(false);
  const [list, setList] = useState(() => window.innerWidth > 760);
  const [pin, setPin] = useState(null);
  const [toast, setToast] = useState(null);
  const [reaction, setReaction] = useState(null);
  const [glance, setGlance] = useState(null);
  const [exit, setExit] = useState('');
  const [celebration, setCelebration] = useState(false);
  const [departures, setDepartures] = useState([]);
  const [queued, setQueued] = useState([]);
  const [liveSpeech, setSpeech] = useState(null);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const replay = useReplay(m, ended, pageVisible);
  const frame = replaying ? replayFrame(replay.model, replay.time) : null;
  const speech = frame ? frame.speech : liveSpeech;
  const feed = useMeetingActivity(mid, !demo && m?.workspace === id && !ended);
  const {
    view: screen,
    pinned: screenPinned,
    setPin: setScreenPin,
  } = useSharedScreen(replaying ? null : m, feed, live, pageVisible);
  const [device, setDevice] = useState(appearance);
  const [audio] = useState(createMeetingAudio);
  const [replayAudio] = useState(createMeetingAudio);
  const [replayMuted, setReplayMuted] = useState(true);
  const sound = useMemo(
    () => (replaying ? { ...device.meetingSound, muted: replayMuted } : device.meetingSound),
    [device.meetingSound, replaying, replayMuted]
  );
  const roomAudio = replaying ? replayAudio : audio;
  const soundAvailable = !!(navigator.locks && globalThis.AudioContext);
  const soundActive = !!m && (!ended || replaying);
  const reduced = useReducedMotion();
  const motion = !reduced && pageVisible;
  const speechMotion = useRef(motion);
  speechMotion.current = motion;
  const tiles = useRef(new Map());
  const gallery = useRef(null);
  const positions = useRef(new Map());
  const previous = useRef(null);
  const help = useRef(null);
  const flight = useRef(null);
  const confettiCanvas = useRef(null);
  const subtitle = useRef(null);
  const pinControl = useRef(null);
  const header = useRef(null);
  const [asking, setAsking] = useState(new Set()); // session ids with an approval waiting
  useEffect(() => {
    if (!m || ended) return;
    const load = () =>
      api('api/approvals')
        .then(
          (r) =>
            r.ok &&
            setAsking(new Set((r.json.data.approvals ?? []).filter((x) => x.kind !== 'idle').map((x) => x.sessionId)))
        )
        .catch(() => {});
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [!!m, ended]);
  const log = useRef(null);
  const msgBox = useRef(null);

  useEffect(() => {
    if (demo) return;
    let active = true;
    let pending;
    Promise.all([api(`api/meetings/${enc(mid)}`), api(`api/workspaces/${enc(id)}`), api('api/agents')])
      .then(([r, w, a]) => {
        if (!active) return;
        if (!r.ok) return setErr(errorText(r, 'Meeting not found.'));
        if (!w.ok || r.json.data.workspace !== id) return setErr('Meeting not found.');
        setWs(w.json.data);
        const list = a.ok ? (Array.isArray(a.json) ? a.json : (a.json.data ?? [])) : [];
        setAgents(new Map(list.map((x) => [x.id, x])));
        const meeting = newer(r.json.data)(pending);
        setM(newer(meeting));
        if (meeting.state === 'ended') {
          setTab('Transcript');
          setReplaying(true);
        }
      })
      .catch(() => active && setErr('Could not reach the meeting.'));
    const offMeeting = subscribe('agent:meeting', ({ meeting }) => {
      if (meeting.id !== mid || meeting.workspace !== id) return;
      pending = newer(meeting)(pending);
      setM((cur) => cur && newer(meeting)(cur));
    });
    const offReaction = subscribe('agent:meetingReaction', (event) => event.mid === mid && setReaction(event));
    return () => {
      active = false;
      offMeeting();
      offReaction();
    };
  }, [id, mid, demo]);

  useEffect(() => {
    if (panel && ['Activity', 'Tree', 'Recap'].includes(tab)) detailTab.current?.focus();
  }, [panel, tab, detail]);

  const who = m?.participants.join(',');
  useEffect(() => {
    if (!m || ended) return;
    let stop = false;
    const load = () =>
      Promise.all(
        m.participants.map((a) =>
          api(`api/workspaces/${enc(id)}/agents/${enc(a)}/session`).then((r) => [a, r.ok ? r.json.data : null])
        )
      )
        .then((pairs) => !stop && setLive(Object.fromEntries(pairs)))
        .catch(() => {});
    load();
    const t = setInterval(load, 4000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [id, who, ended]);

  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [m?.turns.length]);

  useLayoutEffect(() => {
    const visibility = () => {
      audio.visibility();
      replayAudio.visibility();
      setPageVisible(!document.hidden);
    };
    const storage = (event) => {
      if (event.key === APPEARANCE_KEY || event.key === null) setDevice(appearance());
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('storage', storage);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('storage', storage);
      audio.destroy();
      replayAudio.destroy();
    };
  }, []);
  useLayoutEffect(() => roomAudio.configure(sound), [roomAudio, sound]);
  useLayoutEffect(() => {
    if (!soundActive || !soundAvailable || sound.muted) return;
    document.addEventListener('click', roomAudio.gesture);
    document.addEventListener('keydown', roomAudio.gesture);
    return () => {
      document.removeEventListener('click', roomAudio.gesture);
      document.removeEventListener('keydown', roomAudio.gesture);
    };
  }, [roomAudio, soundActive, soundAvailable, sound.muted]);
  const toggleSound = (event) => {
    if (!soundActive || !soundAvailable) return;
    const next = { ...sound, muted: !sound.muted };
    roomAudio.configure(next);
    roomAudio.gesture(event);
    if (replaying) setReplayMuted(next.muted);
    else {
      setDevice({ ...device, meetingSound: next });
      saveAppearance({ meetingSound: { muted: next.muted } });
    }
  };
  useLayoutEffect(() => {
    if (!replaying || !replay.playing || sound.muted || !pageVisible || speech?.phase !== 'line') return;
    const ms = (speech.end - replay.time) / replay.speed;
    replayAudio.say({ ...speech, ms }, language, () => {}, replay.speed);
    return replayAudio.stopVoice;
  }, [replaying, replay.playing, replay.speed, speech, sound, pageVisible, language]);
  useEffect(() => {
    if (!pin || replaying) return;
    const timer = setTimeout(() => setPin(null), 25000);
    return () => clearTimeout(timer);
  }, [pin, replaying]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!reaction) return;
    const timer = setTimeout(() => setReaction(null), 2600);
    return () => clearTimeout(timer);
  }, [reaction]);
  useEffect(() => {
    if (!departures.length) return;
    const timer = setTimeout(() => setDepartures([]), motion ? 2700 : 0);
    return () => clearTimeout(timer);
  }, [departures, motion]);
  useLayoutEffect(() => {
    if (!m) return;
    const old = previous.current;
    previous.current = m;
    if (!old || replaying) return;
    const gone = old.participants.filter((a) => !m.participants.includes(a));
    if (gone.length) {
      if (motion) setDepartures((cur) => [...new Set([...cur, ...gone])]);
      setToast({ text: gone.map((a) => agents.get(a)?.name ?? a).join(', ') + ' left the meeting.' });
    }
    if (old.state !== 'ended' && m.state === 'ended') {
      audio.finish();
      setExit('pending');
      setToast({ text: 'The meeting has ended.' });
      if (m.decisions.length && motion) setCelebration(true);
    }
    const fresh = m.turns.slice(old.turns.length);
    if (m.state !== 'ended' && fresh.some((turn) => m.participants.includes(turn.by) && !turn.skipped))
      audio.ring('finished');
    if (fresh.length) setQueued((q) => enqueueSpeech(q, fresh, m.participants));
  }, [m]);
  useEffect(() => {
    if (!celebration) return;
    if (!motion) {
      setCelebration(false);
      return;
    }
    const stop = confetti(confettiCanvas.current);
    const timer = setTimeout(() => setCelebration(false), 1800);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [celebration, motion]);

  const line = replaying ? null : queued[0];
  useEffect(() => {
    if (!exit || exit === 'closed' || line) return;
    if (!motion) {
      setExit('closed');
      return;
    }
    const timer = setTimeout(
      () => {
        setExit(exit === 'pending' ? 'leaving' : 'closed');
      },
      exit === 'pending' ? 2600 : 2700
    );
    return () => clearTimeout(timer);
  }, [exit, line, motion]);

  const inRoom = m?.participants.includes(line?.by);
  useLayoutEffect(() => {
    if (!line || !pageVisible) {
      setSpeech(null);
      return;
    }
    const next = () => setQueued((q) => q.slice(1));
    if (!inRoom) {
      next();
      return;
    }
    let timer;
    let disposed = false;
    let browser = false;
    let read = false;
    const advance = () => {
      if (disposed) return;
      clearTimeout(timer);
      audio.stopVoice();
      setSpeech(null);
      if (line.settle && speechMotion.current) timer = setTimeout(next, SETTLE_MS);
      else next();
    };
    const show = () => {
      setSpeech({ ...line, phase: 'line' });
      browser = audio.say(line, language, () => {
        browser = false;
        if (read) advance();
      });
      timer = setTimeout(() => {
        read = true;
        if (!browser) advance();
        else {
          // Keep the bubble up for a slow voice, with a deadline for engines that never finish.
          timer = setTimeout(() => audio.stopVoice(), Math.max(1000, 16_000 - line.ms));
        }
      }, line.ms);
    };
    if (line.breath && speechMotion.current) {
      setSpeech({ ...line, phase: 'breath' });
      timer = setTimeout(show, BREATH_MS);
    } else show();
    return () => {
      disposed = true;
      clearTimeout(timer);
      audio.stopVoice();
    };
  }, [line, inRoom, pageVisible, language]);

  const thoughts = useRef({ seen: new Map(), count: 0 });
  useEffect(() => {
    if (!soundActive || replaying) return;
    const { seen } = thoughts.current;
    for (const by of m.participants) {
      const thought = feed.agents[by]?.thought;
      if (!thought || thought === seen.get(by)) continue;
      seen.set(by, thought);
      if (++thoughts.current.count % 5 === 0 && !line) audio.mumble(by);
    }
  }, [soundActive, replaying, who, feed.agents, line]);

  const speaker =
    frame?.speaker ||
    (inRoom && speech?.by) ||
    (m && (m.state === 'running' || m.state === 'closing') && m.waiting[0]) ||
    '';
  const participants = replaying ? replay.model.participants : (m?.participants ?? []);
  const pinned = participants.includes(pin?.id) ? pin.id : '';
  const spotlight = pinned || speaker || (focus && participants[0]) || '';
  const leavingIds =
    !replaying && motion && m
      ? [...new Set([...departures, ...(previous.current?.participants ?? [])])].filter(
          (a) => !m.participants.includes(a)
        )
      : [];
  const order = m && exit !== 'closed' ? [...participants, ...leavingIds] : [];
  const firstCamera = pinned || (focus || screen ? screen?.agent || spotlight : null);
  if (firstCamera) {
    const i = order.indexOf(firstCamera);
    if (i > 0) order.unshift(...order.splice(i, 1));
  }
  useEffect(() => {
    if (!motion || speaker || !m || m.state === 'ended') return;
    const timer = setInterval(() => {
      const idle = [...tiles.current].filter(
        ([, el]) => el.matches('.mood-idle:not(.call-offscreen)') && el.querySelector('canvas:not([hidden])')
      );
      if (idle.length) setGlance({ id: idle[Math.floor(Math.random() * idle.length)][0] });
    }, 9000);
    return () => clearInterval(timer);
  }, [speaker, motion, m?.state]);

  const layout = JSON.stringify([order, spotlight, focus, panel, list, !!screen, leavingIds]);
  // Zoom-style gallery: tiles take the size that fills the room for this many people. Runs before the FLIP effect below.
  useLayoutEffect(() => {
    const el = gallery.current;
    if (!el?.classList.contains('fit')) return;
    const fit = () => {
      const tile = el.querySelector('.tile');
      if (!tile) return;
      const [rw, rh = rw] = getComputedStyle(tile).aspectRatio.split('/').map(Number);
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
      el.style.setProperty(
        '--tile-w',
        `${galleryFit(el.children.length, el.clientWidth, el.clientHeight, gap, rw / rh)}px`
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [layout]);
  useLayoutEffect(() => {
    const prior = positions.current;
    positions.current = new Map();
    const animations = [];
    for (const [a, el] of tiles.current) {
      const rect = el.getBoundingClientRect();
      positions.current.set(a, rect);
      if (replaying || !motion || !el.animate || el.classList.contains('leaving')) continue;
      const old = prior.get(a);
      if (!old) {
        animations.push(
          el.animate(
            [
              { opacity: 0, scale: '.92' },
              { opacity: 1, scale: '1' },
            ],
            350
          )
        );
        continue;
      }
      const dx = old.left - rect.left;
      const dy = old.top - rect.top;
      const sx = rect.width ? old.width / rect.width : 1;
      const sy = rect.height ? old.height / rect.height : 1;
      if (dx || dy || sx !== 1 || sy !== 1) {
        animations.push(
          el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` }, { transform: 'none' }], {
            duration: 340,
            easing: 'ease-out',
          })
        );
      }
    }
    return () => animations.forEach((animation) => animation.cancel());
  }, [layout, motion, replaying]);
  useLayoutEffect(() => {
    pinControl.current?.focus({ preventScroll: true });
    pinControl.current = null;
  }, [pin]);

  const lastTurn = m?.turns.at(-1);
  const humanFlight = lastTurn?.by === 'human' ? m.turns.length : 0;
  const agentFlight = speech?.breath && speech.phase === 'line' ? speech : null;
  const lastHumanFlight = useRef(undefined);
  const didMountFlight = useRef(false);
  const flightFrom = agentFlight?.by;
  const flightTo = m?.waiting.find((a) => a !== flightFrom) ?? m?.queue.find((a) => a !== flightFrom);
  useLayoutEffect(() => {
    const human = didMountFlight.current && humanFlight && humanFlight !== lastHumanFlight.current;
    lastHumanFlight.current = humanFlight;
    didMountFlight.current ||= !!m;
    if (replaying || (!human && !flightFrom) || !motion || !flight.current?.animate) return;
    const from = (human ? header.current : tiles.current.get(flightFrom))?.getBoundingClientRect();
    const to = (tiles.current.get(flightTo) ?? subtitle.current)?.getBoundingClientRect();
    if (!from || !to) return;
    const animation = flight.current.animate(
      [
        { opacity: 1, transform: `translate(${from.left + from.width / 2}px, ${from.top + from.height / 2}px)` },
        { opacity: 0, transform: `translate(${to.left + to.width / 2}px, ${to.top + to.height / 2}px)` },
      ],
      { duration: 900, easing: 'ease-in-out' }
    );
    return () => animation.cancel();
  }, [agentFlight, humanFlight, motion, replaying]);

  const act = async (action, body) => {
    setErr('');
    try {
      const r = await api(`api/meetings/${enc(mid)}/${action}`, { method: 'POST', body: body ?? {} });
      if (!r.ok)
        setErr(
          action === 'react' ? r.json?.error || 'Could not send the reaction.' : errorText(r, 'That did not work.')
        );
      else if (action !== 'react') setM(newer(r.json.data));
      return r;
    } catch {
      setErr('Could not reach the meeting.');
      return { ok: false };
    }
  };
  const [armedEnd, setArmedEnd] = useState(false);
  const [armedStop, setArmedStop] = useState(false);
  useEffect(() => {
    if (!armedEnd && !armedStop) return;
    const t = setTimeout(() => {
      setArmedEnd(false);
      setArmedStop(false);
    }, 4000);
    return () => clearTimeout(t);
  }, [armedEnd, armedStop]);
  const select = (a) => {
    if (document.activeElement?.closest('.tile, .meet-agents')) pinControl.current = document.activeElement;
    setPin(pinned === a ? null : { id: a });
  };
  const openDetail = (a) => {
    setDetail(a);
    setTab('Activity');
    setPanel(true);
  };
  const toggleTranscript = () => {
    if (panel && tab === 'Transcript') setPanel(false);
    else {
      setTab('Transcript');
      setPanel(true);
    }
  };
  const toggleRecap = () => {
    if (panel && tab === 'Recap') {
      setPanel(false);
      recapControl.current?.focus();
    } else {
      setTab('Recap');
      setPanel(true);
    }
  };
  const openReplay = () => {
    setExit('');
    setPin(null);
    setQueued([]);
    setCelebration(false);
    setTab('Transcript');
    setReplaying(true);
  };
  const states =
    frame?.states ??
    Object.fromEntries(
      (m ? [...m.participants, ...leavingIds] : []).map((a) => [
        a,
        tileState(
          m,
          a,
          live[a],
          feed.agents[a]?.needsApproval || asking.has(live[a]?.sessionId),
          inRoom ? speech?.by : null,
          feed.agents[a]
        ),
      ])
    );
  const urgent = urgencyOrder(participants, states);
  const alerting = urgent.filter((a) => states[a].mood === 'needs' || states[a].mood === 'stuck');
  const priorAlerts = useRef(null);
  useLayoutEffect(() => {
    if (!soundActive || replaying) return;
    if (priorAlerts.current && alerting.some((a) => !priorAlerts.current.has(a))) audio.ring('needs');
    priorAlerts.current = new Set(alerting);
  }, [soundActive, replaying, JSON.stringify(alerting)]);

  const onKey = (e) => {
    const target = e.target;
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.repeat ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      (e.shiftKey && e.key !== '?') ||
      help.current?.open ||
      target.closest?.('.meeting-activity-details, .activity-tree, .screen-scroll') ||
      target.isContentEditable ||
      target.closest?.('input, textarea, select, [role="textbox"]')
    )
      return;
    const key = e.key.toLowerCase();
    if (exit === 'closed' && (key === 'j' || key === 'k')) return;
    if (key === ' ') {
      if (target.closest?.('button, a, summary, [role="button"]')) return;
      if (replaying) replay.toggle();
      else if (['running', 'paused'].includes(m.state)) void act(m.state === 'running' ? 'pause' : 'resume');
      else return;
    } else if (key === 'm' && soundActive && soundAvailable) toggleSound(e);
    else if (key === 't') toggleTranscript();
    else if (key === 'r' && ended) toggleRecap();
    else if (key === 'l') setList(!list);
    else if (key === 'g') setFocus(!focus);
    else if (key === '?') help.current?.showModal();
    else if ((key === 'j' || key === 'k') && urgent.length) {
      select(stepSpotlight(urgent, spotlight, key === 'j' ? 1 : -1));
    } else return;
    e.preventDefault();
  };
  const keyHandler = useRef(null);
  keyHandler.current = m ? onKey : null;
  useEffect(() => {
    const key = (e) => keyHandler.current?.(e);
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  const name = useCallback((a) => (a === 'human' ? 'You' : (agents.get(a)?.name ?? a)), [agents]);
  const copy = useCallback(async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      setToast({ text: `${label} copied.` });
    } catch {
      setToast({ text: `Could not copy ${label.toLowerCase()}.` });
    }
  }, []);
  const copyTranscript = useCallback(
    () =>
      copy(
        m.turns
          .filter((t) => !t.skipped && !t.pass)
          .map((t) => `${name(t.by)} (round ${t.round}): ${t.text}`)
          .join('\n\n'),
        'Transcript'
      ),
    [m, name, copy]
  );

  if (!m)
    return html`<main class="page">
      ${err ? html`<p class="error" role="alert">${err}</p>` : html`<p class="lead">Loading…</p>`}
      ${err &&
      html`<a class="btn" style="align-self:flex-start" href=${`${BASE}w/${enc(id)}`} onClick=${link(`/w/${enc(id)}`)}>
        Back to workspace
      </a>`}
    </main>`;

  const liveStage = !ended && m.shared && live[m.shared]?.sessionId;
  const shareTerminal = async (agentId) => {
    const result = await act('share', agentId ? { agentId } : {});
    if (result.ok) setScreenPin(null);
  };
  const modeLabel = MODES.find(([v]) => v === m.mode)?.[1] ?? m.mode;
  const others = (ws?.agents ?? []).filter((a) => !m.participants.includes(a));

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
  const sideTabs = replaying
    ? ['Transcript', 'Recap']
    : ['Chat', 'Transcript', `Decisions${m.decisions.length ? ` (${m.decisions.length})` : ''}`];
  if (!replaying && tab === 'Tree') sideTabs.push('Tree');
  else if (!replaying && detail) sideTabs.push('Activity');
  if (ended && !replaying) sideTabs.push('Recap');
  const facts = ended && panel && tab === 'Recap' ? recapFacts(replay.model, name) : null;
  const needs =
    !ended &&
    urgent
      .filter((a) => states[a].mood === 'needs' || states[a].mood === 'stuck')
      .map((a) => `${name(a)} · ${states[a].mood === 'needs' ? 'approval' : 'stalled'}`)
      .join(' / ');
  const waitingOn = (a) =>
    m.state === 'running' && m.queue.includes(a)
      ? m.waiting
          .filter((id) => id !== a)
          .map(name)
          .join(', ')
      : '';
  const delegatedTo = (a) => {
    if (ended) return '';
    const targets = new Set(
      feed.tasks.filter((t) => t.from === a && (t.state === 'queued' || t.state === 'running')).map((t) => name(t.to))
    );
    return [...targets].join(', ');
  };

  return html`<div
    class=${'meeting' +
    (panel ? ' with-panel' : '') +
    (!pageVisible ? ' call-hidden' : '') +
    (replaying ? ' replaying' : '')}
  >
    <header class="meet-head" ref=${header}>
      <span class=${'meet-dot mstate-' + m.state} aria-hidden="true"></span>
      <div class="meet-title">
        <h1 id="mt-title">${m.topic}</h1>
        <span class="meta" role="status">
          ${[
            ws?.name,
            modeLabel,
            replaying ? 'Replay' : STATE_LABEL[m.state],
            !replaying && m.round && `round ${m.round} of ${m.limits.maxRounds}`,
            m.moderator && `moderator ${name(m.moderator)}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      <span class="spacer"></span>
      <span class="meet-pill" title="Agents in this meeting"
        ><${Icon} d=${ICON.people} size=${16} />${participants.length}</span
      >
      ${!ended &&
      m.startedAt &&
      html`<span class=${'meet-pill' + (m.state === 'running' ? ' live' : '')}
        ><span class="meet-live-dot" aria-hidden="true"></span><${Elapsed} since=${m.startedAt} visible=${pageVisible}
      /></span>`}
      <a
        class="btn small"
        href=${`${BASE}w/${enc(id)}/c/${enc(m.channel)}`}
        onClick=${link(`/w/${enc(id)}/c/${enc(m.channel)}`)}
        >${demo ? 'Back to chat' : `Back to #${m.channel}`}</a
      >
    </header>
    ${needs && html`<p class="error meet-note meet-needs" role="status"><strong>Needs you</strong> · ${needs}</p>`}
    ${err &&
    html`<div class="error meet-note meet-err" role="alert">
      <span>${err}</span>
      <button type="button" class="icon-btn" aria-label="Dismiss error" onClick=${() => setErr('')}>×</button>
    </div>`}
    ${replaying
      ? html`<p class="meta meet-note">${REPLAY_SOURCE}</p>`
      : ended && m.endedReason && html`<p class="meta meet-note">Ended: ${m.endedReason}.</p>`}

    <div class="meet-body">
      ${list &&
      html`<aside class="meet-agents" aria-labelledby="call-agents-title">
        <h2 id="call-agents-title">Agents</h2>
        <ol>
          ${participants.map(
            (a) =>
              html`<li key=${a}>
                <button
                  class="btn small"
                  onClick=${() => select(a)}
                  aria-pressed=${pinned === a}
                  disabled=${exit === 'closed'}
                >
                  <strong>${name(a)}</strong><span class="meta">${states[a].label}</span>
                </button>
              </li>`
          )}
        </ol>
      </aside>`}
      <section class="meet-main" aria-labelledby="mt-title">
        <div class="call-subtitle" ref=${subtitle} aria-live=${panel && tab === 'Chat' ? 'off' : 'polite'}>
          ${(inRoom || replaying) &&
          speech &&
          speech.phase !== 'breath' &&
          html`<strong>${name(speech.by)}</strong> ${speech.text}`}
        </div>
        ${screen &&
        html`<${SharedScreen}
          view=${screen}
          presenter=${screen.agent && (agents.get(screen.agent) ?? { id: screen.agent, name: screen.agent })}
          name=${name}
          tasks=${feed.tasks}
          pinned=${screenPinned}
          setPin=${setScreenPin}
          motion=${motion}
          stopShare=${() => shareTerminal(null)}
          ended=${ended}
        />`}
        ${exit === 'closed' &&
        html`<div class="pg-box">
          <h2>The meeting has ended.</h2>
          ${m.summary && html`<p>${m.summary}</p>`}
          ${m.decisions.length > 0 &&
          html`<ul>
            ${m.decisions.map((d, i) => html`<li key=${i}>${d}</li>`)}
          </ul>`}
        </div>`}
        <ul
          ref=${gallery}
          class=${'gallery' + (screen ? ' small' : focus ? ' call-focus' : ' fit') + ` n${Math.min(order.length, 5)}`}
          style=${{ '--call-tiles': Math.max(1, order.length - 1) }}
          aria-label="Participants"
        >
          ${order.map(
            (a) =>
              html`<${Tile}
                key=${a}
                a=${a}
                m=${m}
                agents=${agents}
                live=${live[a]}
                state=${states[a]}
                tiles=${tiles}
                pinned=${pinned === a}
                spotlight=${spotlight === a}
                onPin=${select}
                onDetail=${openDetail}
                activity=${ended ? null : feed.agents[a]}
                pageVisible=${pageVisible}
                waitingOn=${waitingOn(a)}
                delegatedTo=${delegatedTo(a)}
                quality=${reduced ? 'avatar' : device.characterQuality}
                motion=${motion}
                audio=${audio}
                speech=${inRoom || replaying ? speech : null}
                replayTime=${replaying ? replay.time : undefined}
                speaker=${speaker}
                leaving=${exit === 'leaving' || leavingIds.includes(a)}
                glance=${glance}
                layout=${layout}
                presenting=${screen?.agent === a}
                showingTerminal=${screen?.kind === 'live' && screen.agent === a}
                onStage=${shareTerminal}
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
      html`<aside
        class="meet-chat"
        aria-labelledby="mt-chat"
        style=${replaying && tab === 'Transcript'
          ? { '--replay-position': `${(replay.time / (replay.model.duration || 1)) * 100}%` }
          : undefined}
      >
        <h2 id="mt-chat" class="sr-only">${replaying ? 'Meeting replay' : 'Meeting chat'}</h2>
        <div class="ch-tabs" role="tablist" aria-label="Meeting side">
          ${sideTabs.map(
            (t) =>
              html`<button
                key=${t}
                role="tab"
                ref=${['Activity', 'Tree', 'Recap'].includes(t) && tab === t ? detailTab : undefined}
                aria-selected=${tab === t.split(' ')[0]}
                class=${tab === t.split(' ')[0] ? 'on' : ''}
                onClick=${() => setTab(t.split(' ')[0])}
              >
                ${t}
              </button>`
          )}
        </div>
        ${tab === 'Activity' &&
        detail &&
        html`<${ActivityDetails}
          activity=${ended && feed.agents[detail] ? { ...feed.agents[detail], active: undefined } : feed.agents[detail]}
          name=${name(detail)}
          visible=${pageVisible && !ended}
          waiting=${waitingOn(detail)}
          delegated=${delegatedTo(detail)}
          stalled=${states[detail]?.mood === 'stuck'}
        />`}
        ${tab === 'Tree' && html`<${DelegationTree} tasks=${feed.tasks} name=${name} />`}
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
        ${facts &&
        html`<section class="meet-summary replay-panel" aria-label="Meeting recap">
          <button type="button" class="btn small" onClick=${() => copy(recapMarkdown(m, facts), 'Recap')}>
            Copy as Markdown
          </button>
          <ul>
            ${facts.map((fact, i) => html`<li key=${i}>${fact}</li>`)}
          </ul>
          <p class="meta">${REPLAY_SOURCE}</p>
          ${m.summary &&
          html`<h3>Summary</h3>
            <p class="pre">${m.summary}</p>`}
          ${m.decisions.length > 0 &&
          html`<h3>Decisions</h3>
            <ul>
              ${m.decisions.map((decision, i) => html`<li key=${i}>${decision}</li>`)}
            </ul>`}
        </section>`}
        ${tab === 'Transcript' &&
        (replaying
          ? html`<${ReplayTranscript} model=${replay.model} name=${name} seek=${replay.seek} copy=${copyTranscript} />`
          : html`<div class="meet-summary">
              <button class="btn small" onClick=${copyTranscript}>Copy transcript</button>
              ${m.turns
                .filter((t) => !t.skipped && !t.pass)
                .map(
                  (t, i) =>
                    html`<p key=${i} class="pre"><strong>${name(t.by)}</strong> · round ${t.round}<br />${t.text}</p>`
                )}
            </div>`)}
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

    <div class="call-tools">
      ${!ended &&
      html`<div role="group" class="call-reactions" aria-label="Reactions">
        ${REACTIONS.map(
          ([emoji, label]) =>
            html`<button
              class="btn small"
              key=${emoji}
              aria-label=${label}
              title=${label}
              onClick=${() => act('react', { emoji })}
            >
              ${emoji}
            </button>`
        )}
      </div>`}
      <div role="group" class="call-view" aria-label="Room view">
        ${soundActive &&
        html`<button
          class="btn small"
          aria-pressed=${!sound.muted}
          title=${soundAvailable ? 'Meeting sound (M)' : 'Meeting sound needs a secure browser connection'}
          disabled=${!soundAvailable}
          onClick=${toggleSound}
        >
          Sound
        </button>`}
        <button class="btn small" aria-pressed=${list} onClick=${() => setList(!list)}>Agents</button>
        <button class="btn small" aria-pressed=${focus} onClick=${() => setFocus(!focus)}>Focus</button>
        ${!replaying &&
        html`<button
          class="btn small"
          aria-pressed=${panel && tab === 'Tree'}
          onClick=${() => {
            if (panel && tab === 'Tree') {
              setTab('Chat');
              setPanel(false);
            } else {
              setTab('Tree');
              setPanel(true);
            }
          }}
        >
          Tree
        </button>`}
        <button class="btn small" aria-pressed=${panel && tab === 'Transcript'} onClick=${toggleTranscript}>
          Transcript
        </button>
        ${ended &&
        html`<button
          ref=${recapControl}
          class="btn small"
          aria-pressed=${panel && tab === 'Recap'}
          onClick=${toggleRecap}
        >
          Recap
        </button>`}
        <button
          class="btn small"
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts"
          onClick=${() => help.current?.showModal()}
        >
          ?
        </button>
      </div>
    </div>
    <div class="call-notices" role="status">
      ${toast && html`<span>${toast.text}</span>`}
      ${reaction &&
      html`<span key=${reaction} class="call-reaction">
        <span class="sr-only">${REACTIONS.find(([e]) => e === reaction.emoji)?.[1]}</span>
        <span aria-hidden="true">${reaction.emoji}</span></span
      >`}
    </div>
    <span class="call-flight" ref=${flight} aria-hidden="true"><${Icon} d=${ICON.note} size=${18} /></span>
    ${celebration &&
    html`<canvas ref=${confettiCanvas} class="call-confetti" width="420" height="260" aria-hidden="true"></canvas>`}
    <dialog ref=${help} class="dialog" aria-labelledby="call-help-title">
      <form method="dialog">
        <h2 id="call-help-title">Meeting shortcuts</h2>
        <dl class="call-shortcuts">
          ${SHORTCUTS.map(
            ([key, action]) =>
              html`<dt key=${key}><kbd>${key}</kbd></dt>
                <dd>${action}</dd>`
          )}
        </dl>
        <button class="btn">Close</button>
      </form>
    </dialog>
    <footer class="meet-bar" aria-label="Meeting controls">
      <div class="meet-bar-mid">
        ${ended &&
        !replaying &&
        html`<button class="mbtn" onClick=${openReplay}>
          <span class="mbtn-ic"><${Icon} d=${ICON.play} /></span><span class="mbtn-l">Replay</span>
        </button>`}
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
        (liveStage
          ? html`<button class="mbtn on" onClick=${() => shareTerminal(null)}>
              <span class="mbtn-ic"><${Icon} d=${ICON.share} /></span><span class="mbtn-l">Stop sharing</span>
            </button>`
          : pop(
              ICON.share,
              'Screen',
              html`<label for="mt-share">View to share</label>
                <select
                  id="mt-share"
                  value=""
                  onChange=${(e) => {
                    const v = e.currentTarget.value;
                    closePop(e);
                    e.currentTarget.value = '';
                    if (v === 'tasks') setScreenPin({ kind: 'tasks' });
                    else if (v) void shareTerminal(v.slice('agent:'.length));
                  }}
                >
                  <option value="">Choose a view</option>
                  <option value="tasks">Tasks</option>
                  ${m.participants
                    .filter((a) => live[a]?.sessionId)
                    .map((a) => html`<option key=${a} value=${'agent:' + a}>${name(a)} · Live terminal</option>`)}
                </select>`
            ))}
        ${replaying
          ? html`<${ReplayControls} replay=${replay} />`
          : html`<button class=${'mbtn' + (panel ? ' on' : '')} aria-pressed=${panel} onClick=${() => setPanel(!panel)}>
              <span class="mbtn-ic"><${Icon} d=${ICON.chat} /></span><span class="mbtn-l">Chat</span>
            </button>`}
      </div>
      ${!ended &&
      html`<div class="meet-bar-end">
        <button
          class=${'mbtn warn' + (armedStop ? ' armed' : '')}
          title="Stop every agent now"
          onClick=${() => {
            if (!armedStop) return setArmedStop(true);
            setArmedStop(false);
            api('api/agents/estop', { method: 'POST', body: { on: true, reason: 'meeting: ' + m.topic } }).then((r) =>
              !r.ok ? setErr(errorText(r, 'The emergency stop did not turn on.')) : act('pause')
            );
          }}
        >
          <span class="mbtn-ic"><${Icon} d=${ICON.stop} /></span
          ><span class="mbtn-l">${armedStop ? 'Confirm stop?' : 'Emergency stop'}</span>
        </button>
        <button
          class=${'mbtn end' + (armedEnd ? ' armed' : '')}
          onClick=${() => {
            if (!armedEnd) return setArmedEnd(true);
            setArmedEnd(false);
            act('end');
          }}
        >
          <span class="mbtn-ic"><${Icon} d=${ICON.end} /></span
          ><span class="mbtn-l">${armedEnd ? 'Confirm end?' : 'End meeting'}</span>
        </button>
      </div>`}
    </footer>
  </div>`;
}
