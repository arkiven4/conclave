import { BREATH_MS, SETTLE_MS, speechLines, tileState } from './meeting-logic.js';

export function turnText(turn) {
  return turn.skipped ? `Skipped (${turn.skipped})` : turn.pass ? 'Passed' : turn.text;
}

export function buildReplay(meeting) {
  const ordered = [...meeting.turns].sort((a, b) => a.ts - b.ts);
  const origin = Math.min(meeting.startedAt ?? meeting.createdAt, ordered[0]?.ts ?? Infinity);
  const participants = [...new Set([...meeting.participants, ...ordered.map((turn) => turn.by)])].filter(
    (by) => by !== 'human'
  );
  const cues = [];
  const lanes = new Map(participants.map((by) => [by, []]));
  const replies = new Map(participants.map((by) => [by, 0]));
  const runs = new Map();
  const repeats = new Map();
  let firstFailure, longestGap;
  let previous = meeting.startedAt;
  let cursor = 0;
  const entries = ordered.map((turn) => {
    cursor = Math.max(cursor, turn.ts - origin);
    const lines = turn.by === 'human' ? [] : speechLines(turn);
    const entry = { turn, seek: cursor + (lines.length ? BREATH_MS : 0) };
    const addCue = (line, phase, ms) => {
      cues.push({ ...line, phase, at: cursor, end: cursor + ms });
      cursor += ms;
    };
    if (!lines.length) {
      addCue(
        { by: turn.by, text: turnText(turn) },
        'caption',
        turn.by === 'human' ? Math.min(6200, Math.max(1100, turn.text.length * 55)) : 1400
      );
    } else {
      addCue(lines[0], 'breath', BREATH_MS);
      for (const line of lines) addCue(line, 'line', line.ms);
      cursor += SETTLE_MS;
    }

    if (turn.by !== 'human') {
      lanes.get(turn.by).push(entry);
      if (turn.skipped) firstFailure ??= entry;
      if (previous !== undefined && turn.ts >= previous) {
        const ms = turn.ts - previous;
        if (ms > (longestGap?.ms ?? 0)) longestGap = { ms, entry };
      }
      if (previous === undefined || turn.ts >= previous) previous = turn.ts;
      if (turn.pass || turn.skipped || !turn.text.trim()) runs.delete(turn.by);
      else {
        replies.set(turn.by, replies.get(turn.by) + 1);
        const text = turn.text.trim();
        const run = runs.get(turn.by);
        const count = run?.text === text ? run.count + 1 : 1;
        runs.set(turn.by, { text, count });
        if (count > (repeats.get(turn.by) ?? 1)) repeats.set(turn.by, count);
      }
    }
    return entry;
  });
  return {
    duration: Math.max(cursor, meeting.updatedAt - origin),
    participants,
    entries,
    lanes,
    cues,
    replies,
    firstFailure,
    longestGap,
    repeats,
  };
}

function lastAt(items, time, field) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const index = Math.floor((low + high) / 2);
    if (items[index][field] <= time) low = index + 1;
    else high = index;
  }
  return items[low - 1];
}

export function replayFrame(model, time) {
  const t = Math.max(0, Math.min(model.duration, time));
  const cue = lastAt(model.cues, t, 'at');
  const speech = cue && t < cue.end ? cue : null;
  const speaker = speech && speech.phase !== 'caption' ? speech.by : '';
  const states = Object.fromEntries(
    model.participants.map((by) => {
      const last = lastAt(model.lanes.get(by), t, 'seek')?.turn;
      const meeting = { state: 'paused', waiting: [], queue: [], turns: last ? [last] : [], round: last?.round ?? 0 };
      return [by, tileState(meeting, by, { sessionId: true }, false, speaker)];
    })
  );
  return { speech, speaker, states };
}
