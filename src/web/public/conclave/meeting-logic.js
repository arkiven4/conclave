const STATE = {
  needs: ['Needs approval', 'needs', '✋'],
  stuck: ['Timed out', 'stuck', '⚠️'],
  speaking: ['Speaking', 'listening', '💬'],
  working: ['Working', 'working', '💻'],
  waiting: ['Waiting for a turn', 'listening', '⌛'],
  done: ['Finished', 'done', '🎉'],
  idle: ['Idle', 'listening', '💭'],
  offline: ['Offline', 'listening'],
  rest: ['Not started', 'listening'],
};

export function tileState(meeting, id, live, approval, speaker, activity) {
  const active = meeting.state === 'running' || meeting.state === 'closing';
  const last = meeting.turns.findLast((turn) => turn.by === id);
  const opening = active && meeting.waiting.includes(id);
  const recent = last && last.round >= meeting.round - 1;
  const mood =
    meeting.state === 'ended'
      ? 'done'
      : approval
        ? 'needs'
        : speaker === id
          ? 'speaking'
          : recent && last.skipped === 'timeout' && !opening && !live?.working
            ? 'stuck'
            : activity?.active
              ? 'working'
              : !live || (recent && last.skipped === 'unreachable' && !opening && !live.working)
                ? 'offline'
                : opening
                  ? 'speaking'
                  : live.working
                    ? 'working'
                    : active && meeting.queue.includes(id)
                      ? 'waiting'
                      : last?.round === meeting.round
                        ? 'done'
                        : live.sessionId
                          ? 'idle'
                          : 'rest';
  const [label, pose, thought] = STATE[mood];
  return {
    mood,
    pose: !activity?.active && pose === 'working' ? 'listening' : pose,
    thought,
    label: mood === 'done' && last?.pass ? 'Passed' : label,
  };
}

const priority = Object.keys(STATE);

export function urgencyOrder(ids, states) {
  return [...ids].sort((a, b) => priority.indexOf(states[a].mood) - priority.indexOf(states[b].mood));
}

export function stepSpotlight(ids, current, step) {
  const index = ids.indexOf(current);
  const start = index < 0 ? (step > 0 ? -1 : 0) : index;
  return ids[(start + step + ids.length) % ids.length];
}

const good = /\b(fixed|passed|success|solved|excellent|berhasil|lulus|selesai|bagus)\b/iu;
const bad = /\b(failed|error|blocked|broken|regression|gagal|galat|rusak|terhambat)\b/iu;

export function news(text) {
  if (bad.test(text)) return 'bad';
  return good.test(text) ? 'good' : null;
}

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

export function splitSpeech(text) {
  return text
    .split(/\n+/)
    .flatMap((line) => Array.from(sentences.segment(line), ({ segment }) => segment.trim()).filter(Boolean));
}

export const BREATH_MS = 360;
export const SETTLE_MS = 400;

/** At most this many bubbles wait, so speech never falls minutes behind the transcript. */
const MAX_QUEUED = 40;

export function speechLines(turn) {
  if (turn.pass || turn.skipped) return [];
  const lines = splitSpeech(turn.text);
  return lines.map((text, i) => ({
    by: turn.by,
    text,
    breath: i === 0,
    settle: i === lines.length - 1,
    ms: Math.max(1100, Math.min(6200, text.length * 55)),
  }));
}

export function enqueueSpeech(queue, turns, participants) {
  const next = [...queue, ...turns.filter((turn) => participants.includes(turn.by)).flatMap(speechLines)];
  return queue.length && next.length > MAX_QUEUED
    ? [next[0], ...next.slice(1 - MAX_QUEUED)]
    : next.slice(0, MAX_QUEUED);
}

export function listenerReaction(line, agent) {
  const words = new Set(line.toLowerCase().match(/[\p{L}\p{N}_-]+/gu));
  const named =
    words.has(agent.id.toLowerCase()) ||
    (agent.name &&
      new RegExp(
        `(?:^|[^\\p{L}\\p{N}_-])${agent.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^\\p{L}\\p{N}_-])`,
        'u'
      ).test(line.toLowerCase()));
  const tone = news(line);
  return { nod: !!named || tone === 'good', brows: tone === 'bad' };
}

/** Zoom-style gallery: the column count that gives the largest tiles of `ratio` (w/h) in a w×h box. */
export function galleryFit(n, w, h, gap, ratio) {
  let best = 0;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const tw = Math.min((w - gap * (cols - 1)) / cols, ((h - gap * (rows - 1)) / rows) * ratio);
    best = Math.max(best, tw);
  }
  return Math.floor(best);
}
