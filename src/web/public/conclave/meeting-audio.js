export function meetingSound(value) {
  return {
    muted: value?.muted !== false,
    voice: value?.voice === 'browser' ? 'browser' : 'babble',
    volume: Number.isFinite(value?.volume) ? Math.max(0, Math.min(1, value.volume)) : 0.6,
  };
}

function seed(text) {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return hash >>> 0;
}

export function babbleNotes(id, text, ms, mumble = false) {
  const pitch = 125 + (seed(id) % 135);
  const count = Math.ceil(ms / 165);
  const sounds = [...text.slice(0, 240)];
  return Array.from({ length: count }, (_, i) => {
    const char = sounds[Math.floor((i * sounds.length) / count)] ?? 'a';
    const at = i * 0.165;
    return {
      at,
      duration: Math.min(ms / 1000 - at, /[\s,.!?]/u.test(char) ? 0.055 : 0.137),
      frequency: pitch * (0.9 + (seed(char) % 21) / 100) * (mumble ? 0.78 : 1),
    };
  });
}

const SCRIPT = [
  [/\p{Script=Hiragana}|\p{Script=Katakana}/u, 'ja'],
  [/\p{Script=Hangul}/u, 'ko'],
  [/\p{Script=Han}/u, 'zh'],
  [/\p{Script=Arabic}/u, 'ar'],
  [/\p{Script=Cyrillic}/u, 'ru'],
  [/\p{Script=Devanagari}/u, 'hi'],
  [/\p{Script=Hebrew}/u, 'he'],
  [/\p{Script=Thai}/u, 'th'],
];

const MARKERS = {
  en: /\b(the|and|with|this|that|are|will)\b/g,
  id: /\b(yang|dan|dengan|ini|sudah|untuk|akan|tidak)\b/g,
  es: /\b(los|las|una|para|está|hemos|también)\b/g,
  de: /\b(der|die|das|und|ist|sind|nicht|mit)\b/g,
  fr: /\b(les|une|des|dans|avec|nous|sont)\b/g,
};

export function localVoice(voices, text, preferred) {
  const base = (tag) => tag.toLowerCase().split('-')[0];
  const fallback = base(preferred);
  const lower = text.toLowerCase();
  const scores = Object.entries(MARKERS).map(([lang, words]) => [lang, lower.match(words)?.length ?? 0]);
  scores.sort((a, b) => b[1] - a[1]);
  // Short lines and code can be ambiguous, so use the profile language on a tie.
  const script = SCRIPT.find(([pattern]) => pattern.test(text))?.[1];
  const lang =
    (script === 'zh' && fallback === 'ja' ? fallback : script) ??
    (scores[0][1] > scores[1][1] ? scores[0][0] : fallback);
  const local = voices.filter((voice) => voice.localService === true && base(voice.lang) === lang);
  return (
    local.find((voice) => voice.lang.toLowerCase() === preferred.toLowerCase()) ??
    local.find((voice) => voice.default) ??
    local[0]
  );
}

export function createMeetingAudio() {
  let prefs = meetingSound();
  let context, output, request, release, voice, chime, lineBy;
  let ended = false;

  const audible = () => !prefs.muted && prefs.volume > 0 && !document.hidden;
  const ready = () => release && audible() && context?.state === 'running';
  const stopVoice = () => {
    lineBy = undefined;
    voice?.stop();
    voice = undefined;
  };
  const park = () => {
    stopVoice();
    request?.abort();
    release?.();
    request = release = undefined;
    chime?.stop();
    chime = undefined;
    if (context) void context.suspend().catch(() => {});
  };

  function claim() {
    if (!context || ended || !audible()) return;
    if (context.state !== 'running') void context.resume().catch(() => {});
    if (request) return;
    const pending = new AbortController();
    request = pending;
    void navigator.locks
      .request('conclave-meeting-sound', { signal: pending.signal }, () => {
        if (pending.signal.aborted || ended || !audible()) return;
        return new Promise((resolve) => {
          release = resolve;
        });
      })
      .catch(() => {
        if (request === pending) request = undefined;
      });
  }

  function tones(notes, type, volume, analyse, done) {
    const bus = context.createGain();
    bus.gain.value = volume;
    bus.connect(output);
    const analyser = analyse ? context.createAnalyser() : null;
    if (analyser) {
      analyser.fftSize = 256;
      bus.connect(analyser);
    }
    const samples = analyser && new Float32Array(analyser.fftSize);
    const start = context.currentTime + 0.012;
    const nodes = notes.map(({ at, duration, frequency }) => {
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      const t = start + at;
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(frequency, t);
      oscillator.frequency.linearRampToValueAtTime(frequency * 0.89, t + duration);
      envelope.gain.setValueAtTime(0, t);
      envelope.gain.linearRampToValueAtTime(1, t + duration / 5);
      envelope.gain.linearRampToValueAtTime(0, t + duration);
      oscillator.connect(envelope).connect(bus);
      oscillator.start(t);
      oscillator.stop(t + duration);
      return oscillator;
    });
    const last = nodes.at(-1);
    const stop = () => {
      last.onended = null;
      bus.disconnect();
      for (const oscillator of nodes) oscillator.stop();
    };
    last.onended = () => {
      stop();
      done();
    };
    return {
      stop,
      level: () => {
        analyser.getFloatTimeDomainData(samples);
        const power = samples.reduce((sum, x) => sum + x * x, 0) / samples.length;
        return Math.min(1, Math.sqrt(power) * 12);
      },
    };
  }

  function ring(kind, done = () => {}) {
    chime?.stop();
    chime = undefined;
    if (!ready()) return done();
    const pitch = kind === 'needs' ? [740, 554] : [523, 784];
    chime = tones(
      pitch.map((frequency, i) => ({ frequency, at: i * 0.13, duration: 0.18 })),
      'sine',
      0.12,
      false,
      () => {
        chime = undefined;
        done();
      }
    );
  }

  return {
    configure(next) {
      if (next.voice !== prefs.voice || next.volume !== prefs.volume) stopVoice();
      prefs = next;
      if (output) output.gain.value = prefs.volume;
      if (!audible()) park();
      else claim();
    },
    gesture(event) {
      if (!event.isTrusted || navigator.userActivation?.isActive === false || !navigator.locks || ended || !audible())
        return;
      try {
        if (!context) {
          context = new AudioContext();
          output = context.createGain();
          output.gain.value = prefs.volume;
          output.connect(context.destination);
        }
        claim();
      } catch {
        // Audio can be disabled by the browser.
      }
    },
    visibility() {
      if (document.hidden) park();
      else claim();
    },
    say(line, preferred, done, rate = 1) {
      stopVoice();
      if (ended || !ready()) return false;
      lineBy = line.by;
      if (prefs.voice === 'browser' && globalThis.SpeechSynthesisUtterance) {
        const synth = globalThis.speechSynthesis;
        const selected = localVoice(synth?.getVoices() ?? [], line.text, preferred);
        if (selected) {
          const utterance = new SpeechSynthesisUtterance(line.text);
          utterance.voice = selected;
          utterance.lang = selected.lang;
          utterance.volume = prefs.volume;
          utterance.rate = rate;
          let wordAt = -Infinity;
          const finish = () => {
            voice = undefined;
            utterance.onend = utterance.onerror = utterance.onboundary = utterance.onstart = null;
            done();
          };
          utterance.onstart = () => (wordAt = performance.now());
          utterance.onboundary = (event) => {
            if (event.name === 'word') wordAt = performance.now();
          };
          utterance.onend = utterance.onerror = finish;
          voice = {
            by: line.by,
            level: () => Math.max(0, 1 - (performance.now() - wordAt) / 190),
            stop: () => {
              finish();
              synth.cancel();
            },
          };
          try {
            synth.speak(utterance);
            return true;
          } catch {
            finish();
          }
        }
      }
      voice = {
        ...tones(babbleNotes(line.by, line.text, line.ms), 'triangle', 0.13, true, () => (voice = undefined)),
        by: line.by,
      };
      return false;
    },
    mumble(by) {
      if (ended || !ready() || voice) return;
      voice = {
        ...tones(babbleNotes(by, 'mm hm', 500, true), 'triangle', 0.06, true, () => (voice = undefined)),
        by,
      };
    },
    level(by) {
      return voice?.by === by ? voice.level() : lineBy === by ? 0 : null;
    },
    stopVoice,
    ring,
    finish() {
      ended = true;
      stopVoice();
      ring('finished', park);
    },
    destroy() {
      ended = true;
      park();
      if (context) void context.close().catch(() => {});
    },
  };
}
