import { afterEach, describe, expect, it, vi } from 'vitest';
import { babbleNotes, createMeetingAudio, localVoice, meetingSound } from '../src/web/public/conclave/meeting-audio.js';

describe('meeting sound rules', () => {
  it('defaults to muted babble and bounds stored volume', () => {
    expect(meetingSound()).toEqual({ muted: true, voice: 'babble', volume: 0.6 });
    expect(meetingSound({ muted: false, voice: 'browser', volume: 2 })).toEqual({
      muted: false,
      voice: 'browser',
      volume: 1,
    });
    expect(meetingSound({ muted: 'false', voice: 'remote', volume: -1 })).toEqual({
      muted: true,
      voice: 'babble',
      volume: 0,
    });
  });

  it('uses the agent id for stable pitch and stops the notes within the bubble', () => {
    const notes = babbleNotes('ada', 'Ready for review.', 1100);
    expect(babbleNotes('ada', 'Ready for review.', 1100)).toEqual(notes);
    expect(babbleNotes('bex', 'Ready for review.', 1100)[0].frequency).not.toBe(notes[0].frequency);
    expect(babbleNotes('ada', 'Ready for review.', 1100, true)[0].frequency).toBeLessThan(notes[0].frequency);
    expect(notes.every(({ at, duration }) => duration > 0 && at + duration <= 1.1)).toBe(true);
  });

  it('picks a local voice for the text and uses the profile for ambiguous lines', () => {
    const cloud = { lang: 'id-ID', localService: false, default: true };
    const english = { lang: 'en-US', localService: true };
    const chinese = { lang: 'zh-CN', localService: true };
    const japanese = { lang: 'ja-JP', localService: true };
    const indonesian = { lang: 'id-ID', localService: true };
    const voices = [cloud, english, chinese, japanese, indonesian];
    expect(localVoice(voices, 'Ini sudah siap untuk diuji.', 'en-US')).toBe(indonesian);
    expect(localVoice(voices, 'The tests will pass.', 'id-ID')).toBe(english);
    expect(localVoice(voices, '测试通过了。', 'en-US')).toBe(chinese);
    expect(localVoice(voices, 'テストが終わりました。', 'en-US')).toBe(japanese);
    expect(localVoice(voices, 'OK.', 'id-ID')).toBe(indonesian);
    expect(localVoice([cloud, english], 'Sudah selesai dan siap.', 'id-ID')).toBeUndefined();
    expect(localVoice([{ lang: 'en-US' }], 'The test passed.', 'en-US')).toBeUndefined();
  });
});

afterEach(() => vi.unstubAllGlobals());

it('waits for a trusted gesture and the window lock, then cancels on hide, mute, end and leave', async () => {
  type Grant = () => Promise<void>;
  let grant!: Grant;
  let signal!: AbortSignal;
  const doc = { hidden: false };
  const requests = vi.fn((_name: string, options: { signal: AbortSignal }, callback: Grant) => {
    signal = options.signal;
    grant = callback;
    return Promise.resolve();
  });
  vi.stubGlobal('document', doc);
  const userActivation = { isActive: false };
  vi.stubGlobal('navigator', { locks: { request: requests }, userActivation });
  const context = {
    state: 'suspended',
    createGain: () => ({ gain: {}, connect: vi.fn() }),
    resume: vi.fn(async () => {
      context.state = 'running';
    }),
    suspend: vi.fn(async () => {
      context.state = 'suspended';
    }),
    close: vi.fn(async () => {}),
  };
  const createContext = vi.fn(function () {
    return context;
  });
  vi.stubGlobal('AudioContext', createContext);
  vi.stubGlobal('SpeechSynthesisUtterance', class {});
  const voice = { lang: 'en-US', localService: true };
  const synth = { getVoices: () => [voice], speak: vi.fn(), cancel: vi.fn() };
  vi.stubGlobal('speechSynthesis', synth);
  const audio = createMeetingAudio();
  const next = meetingSound({ muted: false, voice: 'browser' });
  const line = { by: 'ada', text: 'The test passed.', ms: 1100 };
  const done = vi.fn();

  audio.configure(next);
  audio.gesture({ isTrusted: false });
  audio.gesture({ isTrusted: true });
  expect(createContext).not.toHaveBeenCalled();
  userActivation.isActive = true;
  audio.gesture({ isTrusted: true });
  expect(audio.say(line, 'en-US', done)).toBe(false);
  const first = grant();
  expect(audio.say(line, 'en-US', done)).toBe(true);
  expect(synth.speak).toHaveBeenCalledWith(expect.objectContaining({ voice, lang: 'en-US' }));
  const utterance = synth.speak.mock.calls[0][0];
  expect(audio.level('ada')).toBe(0);
  utterance.onboundary({ name: 'word' });
  expect(audio.level('ada')).toBeGreaterThan(0.8);
  expect(audio.level('other')).toBeNull();

  doc.hidden = true;
  audio.visibility();
  expect(signal.aborted).toBe(true);
  await first;
  expect(synth.cancel).toHaveBeenCalledTimes(1);
  expect(context.suspend).toHaveBeenCalled();
  expect(audio.say(line, 'en-US', done)).toBe(false);

  doc.hidden = false;
  audio.visibility();
  const second = grant();
  audio.say(line, 'en-US', done);
  audio.configure({ ...next, muted: true });
  await second;
  expect(synth.cancel).toHaveBeenCalledTimes(2);

  audio.configure(next);
  const third = grant();
  audio.say(line, 'en-US', done);
  doc.hidden = true;
  audio.finish();
  await third;
  expect(synth.cancel).toHaveBeenCalledTimes(3);
  expect(audio.say(line, 'en-US', done)).toBe(false);
  audio.destroy();

  doc.hidden = false;
  const another = createMeetingAudio();
  another.configure(next);
  another.gesture({ isTrusted: true });
  const fourth = grant();
  another.say(line, 'en-US', done, 4);
  expect(synth.speak).toHaveBeenLastCalledWith(expect.objectContaining({ rate: 4 }));
  another.destroy();
  await fourth;
  expect(synth.cancel).toHaveBeenCalledTimes(4);
  expect(context.close).toHaveBeenCalledTimes(2);
});
