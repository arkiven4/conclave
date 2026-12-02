import { html, useEffect, useLayoutEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api } from './api.js';
import { characterAssetUrl } from './character/assets.js';
import { create, QUALITY, SIZE } from './character/player.js';
import { agentAvatar } from './workspaces.js';
import { listenerReaction } from './meeting-logic.js';

const queue = [];
let loading = 0;

function loadSheets() {
  while (loading < 2 && queue.length) {
    const job = queue.shift();
    loading++;
    job().finally(() => {
      loading--;
      loadSheets();
    });
  }
}

export function useTileVisibility(tile) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(tile.current);
    return () => observer.disconnect();
  }, []);
  return visible;
}

export function CharacterTile({
  agent,
  visible,
  leaving,
  quality,
  pose,
  speech,
  speaker,
  tiles,
  motion,
  mouthLevel,
  glance,
  layout,
  replayTime,
}) {
  const canvas = useRef(null);
  const player = useRef(null);
  const seen = useRef(false);
  const lastVisible = useRef(false);
  lastVisible.current = visible;
  seen.current ||= visible;
  const [bundle, setBundle] = useState(undefined);
  const [ready, setReady] = useState(false);
  const [fallback, setFallback] = useState('');
  const lastNod = useRef(-Infinity);
  const lastBrows = useRef(-Infinity);
  const id = agent.id;
  const replay = replayTime !== undefined;
  const replaySeed = replay ? [...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 0) : undefined;

  useEffect(() => {
    if (!seen.current || leaving) return;
    let active = true;
    api(`api/agents/${encodeURIComponent(id)}/character`)
      .then((r) => active && setBundle(r.ok ? (r.json?.data ?? null) : null))
      .catch(() => active && setBundle(null));
    return () => {
      active = false;
    };
  }, [id, seen.current, leaving]);

  useEffect(() => {
    setReady(false);
    setFallback('');
    if (leaving || bundle === undefined) return;
    if (!bundle || agent.avatar !== `character:${bundle.assets.still}`) {
      setFallback(agentAvatar(agent));
      return;
    }
    const abort = new AbortController();
    const signal = abort.signal;
    const assets = Object.fromEntries(
      Object.entries(bundle.assets).map(([name, hash]) => [name, characterAssetUrl(id, name, hash)])
    );
    const still = () => {
      if (!signal.aborted) {
        player.current = null;
        setReady(false);
        setFallback(assets.still);
      }
    };
    const load = async () => {
      if (signal.aborted) return;
      try {
        const next = await create(canvas.current, {
          ...bundle,
          assets,
          quality,
          signal,
          paused: true,
          onError: still,
          mouthLevel: () => mouthLevel(id),
          replaySeed,
        });
        if (signal.aborted) return next.destroy();
        player.current = next;
        next.pause(!lastVisible.current);
        setReady(true);
      } catch {
        still();
      }
    };
    if (quality === 'avatar') void load();
    else {
      queue.push(load);
      loadSheets();
    }
    return () => {
      abort.abort();
      const i = queue.indexOf(load);
      if (i >= 0) queue.splice(i, 1);
      player.current?.destroy();
      player.current = null;
    };
  }, [bundle, id, quality, leaving, replaySeed]);

  useLayoutEffect(() => {
    player.current?.pause(!visible);
  }, [visible, ready]);
  useLayoutEffect(() => {
    if (!replay) player.current?.setState(pose);
  }, [pose, ready, replay]);

  const cue = speech?.by === id ? speech : null;
  const frameMs = 1000 / QUALITY[quality];
  const frameTime = replay && QUALITY[quality] ? Math.floor(replayTime / frameMs) * frameMs : 0;
  useLayoutEffect(() => {
    if (replay && visible && motion) player.current?.renderAt?.(frameTime, pose, cue);
  }, [replay, frameTime, pose, cue, visible, motion, ready]);
  useLayoutEffect(() => {
    const p = player.current;
    if (replay || !p || !visible || !motion) return;
    if (cue?.phase === 'breath') p.inhale();
    if (cue?.phase === 'line') p.speak();
    return () => p.hush();
  }, [cue, visible, motion, ready, replay]);

  useEffect(() => {
    const p = player.current;
    if (replay || !p || !visible || !motion || leaving) return;
    if (!speaker || speaker === id) {
      p.lookAt();
      return;
    }
    const timer = setTimeout(
      () => {
        const from = tiles.current.get(id)?.getBoundingClientRect();
        const to = tiles.current.get(speaker)?.getBoundingClientRect();
        if (!from || !to) return p.lookAt();
        p.lookAt(
          (to.left + to.width / 2 - from.left - from.width / 2) / 200,
          (to.top + to.height / 2 - from.top - from.height / 2) / 200
        );
      },
      250 + Math.random() * 450
    );
    return () => clearTimeout(timer);
  }, [speaker, visible, motion, ready, leaving, layout, replay]);

  useEffect(() => {
    if (!replay && glance?.id === id && visible && motion) player.current?.glance();
  }, [glance, replay]);

  const line = speech?.phase === 'line' && speech.by !== id ? speech : null;
  useEffect(() => {
    const p = player.current;
    if (replay || !p || !line || !visible || !motion || leaving) return;
    const reaction = listenerReaction(line.text, agent);
    if (!reaction.nod && !reaction.brows) return;
    const timer = setTimeout(
      () => {
        const now = performance.now();
        if (reaction.nod && now - lastNod.current >= 8000) {
          p.nod();
          lastNod.current = now;
        }
        if (reaction.brows && now - lastBrows.current >= 8000) {
          p.brows();
          lastBrows.current = now;
        }
      },
      250 + Math.random() * 450
    );
    return () => clearTimeout(timer);
  }, [line, visible, motion, ready, leaving, replay]);

  const src = leaving ? agentAvatar(agent) : fallback;
  return html`<canvas
      class="tile-character"
      ref=${canvas}
      width=${SIZE}
      height=${SIZE}
      hidden=${!ready || leaving}
      aria-hidden="true"
    ></canvas>
    ${src &&
    html`<img
      class="tile-character"
      src=${src}
      alt=""
      onError=${(e) => {
        const backup = agentAvatar({ ...agent, avatar: '' });
        if (e.currentTarget.getAttribute('src') !== backup) e.currentTarget.src = backup;
      }}
    />`}`;
}

export function confetti(canvas) {
  const g = canvas.getContext('2d');
  if (!g) return;
  const { width, height } = canvas;
  const particles = Array.from({ length: 42 }, (_, i) => ({
    x: width * (0.3 + Math.random() * 0.4),
    vx: (Math.random() - 0.5) * 390,
    vy: -110 - Math.random() * 200,
    color: ['#ffd35c', '#68d8ba', '#ff9fb8'][i % 3],
  }));
  const start = performance.now();
  let frame;
  const step = (now) => {
    if (document.hidden) return;
    const t = (now - start) / 1000;
    g.clearRect(0, 0, width, height);
    if (t >= 1.8) return;
    g.globalAlpha = Math.min(1, (1.8 - t) * 2);
    for (const { x, vx, vy, color } of particles) {
      g.fillStyle = color;
      g.fillRect(x + vx * t, height * 0.65 + vy * t + 220 * t * t, 4, 6);
    }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => {
    cancelAnimationFrame(frame);
    g.clearRect(0, 0, width, height);
  };
}
