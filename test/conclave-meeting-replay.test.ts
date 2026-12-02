import { afterEach, describe, expect, it, vi } from 'vitest';
import { create } from '../src/web/public/conclave/character/player.js';
import {
  buildReplay,
  DEMO_MEETING,
  recapFacts,
  recapMarkdown,
  replayFrame,
} from '../src/web/public/conclave/meeting-replay.js';

const name = (id: string) => id;
const turn = (by: string, ts: number, text: string, round = 1) => ({ by, ts, text, round });

describe('transcript replay', () => {
  it('lands on the same tile state and sentence after backward and forward seeks', () => {
    const meeting = {
      ...DEMO_MEETING,
      participants: ['ann'],
      updatedAt: 4000,
      turns: [
        turn('ann', 1000, 'First. Second.'),
        turn('former-agent', 1000, '<img src=x onerror=alert(1)>'),
        { ...turn('ann', 1200, '', 2), skipped: 'timeout' },
      ],
    };
    const model = buildReplay(meeting);
    const [first, parallel, skipped] = model.entries;
    expect(model.participants).toEqual(['ann', 'former-agent']);
    expect(first.turn.ts).toBe(parallel.turn.ts);
    expect(first.seek).toBeLessThan(parallel.seek);
    const initial = replayFrame(model, -10);
    expect(initial.states.ann.label).toBe('Idle');
    const second = replayFrame(model, first.seek + 1100);
    expect(second.speech).toMatchObject({ by: 'ann', text: 'Second.', phase: 'line' });
    expect(replayFrame(model, parallel.seek).speech).toMatchObject({ by: 'former-agent', text: meeting.turns[1].text });
    const failure = replayFrame(model, skipped.seek);
    expect(failure.speech).toMatchObject({ phase: 'caption', text: 'Skipped (timeout)' });
    expect(failure.states.ann.mood).toBe('stuck');
    expect(replayFrame(model, model.duration + 1).speech).toBeNull();
    expect(replayFrame(model, first.seek + 1100)).toEqual(second);
    expect(replayFrame(model, 0)).toEqual(initial);
    expect(meeting.turns).toHaveLength(3);
  });

  it('preserves pre-start instructions and supports an empty ended draft', () => {
    const draft = { ...DEMO_MEETING, startedAt: undefined, createdAt: 5000, updatedAt: 6000, turns: [] };
    expect(buildReplay(draft)).toMatchObject({ duration: 1000, entries: [], cues: [] });
    const model = buildReplay({ ...draft, startedAt: 5800, turns: [turn('human', 5200, 'Check it.')] });
    expect(model.entries[0].seek).toBe(0);
    expect(replayFrame(model, 0)).toMatchObject({
      speaker: '',
      speech: { by: 'human', phase: 'caption', text: 'Check it.' },
    });
    expect(model.longestGap).toBeUndefined();
  });

  it('reports skips, gaps and repeated replies using recorded timestamps and escapes copied Markdown', () => {
    const meeting = {
      ...DEMO_MEETING,
      topic: 'Notes\n# <b>day one</b>',
      summary: '<script>review</script>',
      decisions: ['[go](https://example.com)'],
      turns: [
        { ...turn('ivo', 4000, ''), skipped: 'unreachable' },
        turn('tansy', 1000, 'Ready.'),
        turn('tansy', 9000, 'Ready.'),
        turn('tansy', 10_000, 'Ready.'),
      ],
    };
    const facts = recapFacts(buildReplay(meeting), name);
    expect(facts).toContain('First recorded failure: ivo · Skipped (unreachable)');
    expect(facts).toContain('Longest gap before an agent turn: 0:05 · tansy');
    expect(facts).toContain('Possible loops: tansy (3 identical replies in a row)');
    expect(facts).toContain('Most replies: tansy (3)');
    const md = recapMarkdown(meeting, facts);
    expect(md).toContain('# Notes \\# \\<b\\>day one\\</b\\>');
    expect(md).toContain('\\<script\\>review\\</script\\>');
    expect(md).toContain('- \\[go\\]\\(https://example\\.com\\)');
    expect(md).toContain('Transcript only.');
    expect(meeting.turns[0].by).toBe('ivo');
  });
});

afterEach(() => vi.unstubAllGlobals());

it('paints a deterministic character frame without starting the live animation loop', async () => {
  vi.stubGlobal('document', { hidden: false, removeEventListener: vi.fn() });
  vi.stubGlobal(
    'Image',
    class {
      async decode() {}
    }
  );
  const media = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal('matchMedia', () => media);
  const raf = vi.fn();
  vi.stubGlobal('requestAnimationFrame', raf);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const paint = vi.fn();
  const nop = () => {};
  const canvas = {
    getContext: () => ({
      drawImage: paint,
      clearRect: nop,
      save: nop,
      restore: nop,
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
    }),
  };
  const part = [0, 0, 10, 10, 0, 0];
  const player = await create(canvas, {
    assets: { sheet: 'sheet', room: 'room' },
    recipe: {},
    layout: {
      heads: Array.from({ length: 13 }, () => ({ e: { c: part }, m: [part, part, part, part], f: part })),
      arm: [{ rest: [part] }, { rest: [part], talk0: Array(8).fill(part), talk: [part] }],
    },
    quality: 'high',
    replaySeed: 120,
  });
  const cue = { at: 360, end: 1600, phase: 'line' };
  paint.mockClear();
  player.renderAt(1000, 'listening', cue);
  const calls = paint.mock.calls.slice();
  expect(calls.length).toBeGreaterThan(1);
  player.renderAt(0, 'listening', null);
  paint.mockClear();
  player.renderAt(1000, 'listening', cue);
  expect(paint.mock.calls).toEqual(calls);
  paint.mockClear();
  document.hidden = true;
  player.renderAt(1200, 'listening', cue);
  document.hidden = false;
  media.matches = true;
  player.renderAt(1200, 'listening', cue);
  expect(paint).not.toHaveBeenCalled();
  expect(raf).not.toHaveBeenCalled();
  player.destroy();
});

it('loads the meeting integration with the existing Conclave modules', async () => {
  vi.stubGlobal('document', { baseURI: 'http://localhost/conclave/', body: { style: {} } });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('window', { addEventListener: () => {} });
  expect(typeof (await import('../src/web/public/conclave/meeting.js')).MeetingPage).toBe('function');
});
