import { describe, expect, it } from 'vitest';
import {
  enqueueSpeech,
  listenerReaction,
  news,
  splitSpeech,
  stepSpotlight,
  tileState,
  urgencyOrder,
} from '../src/web/public/conclave/meeting-logic.js';

const meeting = { state: 'running', round: 2, waiting: ['ann'], queue: ['bob'], turns: [] };
const working = { working: true, sessionId: 'session' };
const idle = { ...working, working: false };

describe('live meeting tiles', () => {
  it('uses the meeting and session signals to choose a state and player pose', () => {
    expect(tileState(meeting, 'ann', working, true, 'ann')).toMatchObject({ mood: 'needs', pose: 'needs' });
    expect(tileState(meeting, 'ann', working, false, '')).toMatchObject({ mood: 'speaking', pose: 'listening' });
    expect(tileState(meeting, 'bob', idle, false, '')).toMatchObject({ mood: 'waiting', pose: 'listening' });
    expect(tileState(meeting, 'bob', working, false, '')).toMatchObject({ mood: 'working', pose: 'working' });
    expect(tileState(meeting, 'bob', null, false, '')).toMatchObject({ mood: 'offline' });
    expect(tileState(meeting, 'cam', idle, false, '')).toMatchObject({ mood: 'idle' });
    expect(tileState({ ...meeting, state: 'paused' }, 'ann', idle, false, '')).toMatchObject({ mood: 'idle' });
    const skipped = { ...meeting, turns: [{ by: 'cam', round: 2, skipped: 'timeout' }] };
    expect(tileState(skipped, 'cam', idle, false, '')).toMatchObject({ mood: 'stuck', pose: 'stuck' });
    const finished = { ...skipped, turns: [{ by: 'cam', round: 2, pass: true }] };
    expect(tileState(finished, 'cam', idle, false, '')).toMatchObject({ label: 'Passed', pose: 'done' });
  });

  it('sorts urgent states first and preserves meeting order for ties', () => {
    const ids = ['ann', 'bob', 'cam', 'dee', 'eli'];
    const states = {
      ann: { mood: 'idle' },
      bob: { mood: 'working' },
      cam: { mood: 'working' },
      dee: { mood: 'needs' },
      eli: { mood: 'stuck' },
    };
    expect(urgencyOrder(ids, states)).toEqual(['dee', 'eli', 'bob', 'cam', 'ann']);
    expect(ids).toEqual(['ann', 'bob', 'cam', 'dee', 'eli']);
  });

  it('steps through the list in both directions and wraps', () => {
    const ids = ['bob', 'ann', 'cam'];
    expect(stepSpotlight(ids, '', 1)).toBe('bob');
    expect(stepSpotlight(ids, '', -1)).toBe('cam');
    expect(stepSpotlight(ids, 'cam', 1)).toBe('bob');
    expect(stepSpotlight(ids, 'bob', -1)).toBe('cam');
  });
});

describe('meeting speech', () => {
  it('splits sentences and preserves text for rendering as text nodes', () => {
    expect(splitSpeech('Version 1.2 works. Next?\n<img src=x>')).toEqual([
      'Version 1.2 works.',
      'Next?',
      '<img src=x>',
    ]);
  });

  it('keeps parallel replies in arrival order without mutating the active line', () => {
    const first = enqueueSpeech([], [{ by: 'ann', text: 'One. Two.' }], ['ann', 'bob']);
    const all = enqueueSpeech(
      first,
      [
        { by: 'human', text: 'Instruction' },
        { by: 'bob', pass: true, text: '' },
        { by: 'bob', text: 'Three.' },
        { by: 'ann', skipped: 'timeout', text: '' },
      ],
      ['ann', 'bob']
    );
    expect(all[0]).toBe(first[0]);
    expect(all.map(({ by, text, breath, settle }) => [by, text, breath, settle])).toEqual([
      ['ann', 'One.', true, false],
      ['ann', 'Two.', false, true],
      ['bob', 'Three.', true, true],
    ]);
    expect(first).toHaveLength(2);
  });

  it('matches English and Indonesian news and whole names', () => {
    expect(news('Tests passed')).toBe('good');
    expect(news('Sudah berhasil')).toBe('good');
    expect(news('Success, but a regression remains')).toBe('bad');
    expect(news('Server rusak')).toBe('bad');
    expect(news('terror is a different word')).toBeNull();
    const agent = { id: 'mei', name: 'Mei (Lead)' };
    expect(listenerReaction('Thanks, Mei (Lead)!', agent)).toEqual({ nod: true, brows: false });
    expect(listenerReaction('Thanks, MEI. Build gagal.', agent)).toEqual({ nod: true, brows: true });
    expect(listenerReaction('Meilin has a note.', agent)).toEqual({ nod: false, brows: false });
  });
});

describe('enqueueSpeech cap', () => {
  it('keeps the line being spoken and the newest lines, at most 40', () => {
    const turn = (n: number, tag: string) => ({
      by: 'a',
      text: Array.from({ length: n }, (_, i) => `${tag}${i}.`).join('\n'),
    });
    const first = enqueueSpeech([], [turn(60, 'x')], ['a']);
    expect(first).toHaveLength(40);
    expect(first[0].text).toBe('x0.');
    const second = enqueueSpeech(first, [turn(3, 'y')], ['a']);
    expect(second).toHaveLength(40);
    expect(second[0]).toBe(first[0]);
    expect(second.at(-1)?.text).toBe('y2.');
  });
});
