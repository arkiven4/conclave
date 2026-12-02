export const SIZE = 400;
const S = SIZE,
  TR = 8;
const rnd = (a, b) => a + Math.random() * (b - a);

class Sp {
  constructor(v = 0, k = 90, d = 13) {
    this.v = v;
    this.t = v;
    this.s = 0;
    this.k = k;
    this.d = d;
  }
  step(dt) {
    this.s += ((this.t - this.v) * this.k - this.s * this.d) * dt;
    this.v += this.s * dt;
    return this.v;
  }
}
const dr = (g, P, s, dx = 0, dy = 0) =>
  s && g.drawImage(P.img, s[0], s[1], s[2], s[3], s[4] + dx, s[5] + dy, s[2], s[3]);
const inset = (g, P, s) =>
  s && g.drawImage(P.img, s[0] + 2, s[1] + 2, s[2] - 4, s[3] - 4, s[4] + 2, s[5] + 2, s[2] - 4, s[3] - 4);
const PIV = [S / 2, S * 0.555];
function draw(a, now, dt) {
  const s = now / 1000;
  if (a.typeAt && now >= a.typeAt) {
    a.typeAt = 0;
    a.want = ['type', 'type'];
  }
  if (a.doneAt && now >= a.doneAt) setState(a, 'listening');
  if (a.lookUntil && now >= a.lookUntil) {
    a.lookUntil = 0;
    if (!a.target) a.yaw.t = 0;
  }
  // causes
  if (now > a.eyeT) a.eyeOv = null;
  if (s > a.nextLook) {
    a.nextLook = s + rnd(2.2, 6);
    a.gz =
      a.base === 'stuck'
        ? Math.random() < 0.7
          ? 'u'
          : 'l'
        : a.base === 'working'
          ? Math.random() < 0.8
            ? 'd'
            : 'c'
          : 'c';
  }
  let ev = a.gz || 'c';
  if (a.target) {
    const [x, y] = a.target;
    ev = Math.abs(x) > 0.4 ? (x < 0 ? 'l' : 'r') : y > 0 ? 'd' : 'u';
  }
  if (a.base === 'done') ev = 'y';
  else if (a.eyeOv) ev = a.eyeOv;
  else if (s > a.blink) {
    const q = s - a.blink;
    ev = q < 0.045 || q > 0.11 ? 'h' : 'x';
    if (q > 0.16) a.blink = s + (Math.random() < 0.15 ? 0.12 : rnd(4, 6));
  }
  if (a.talk) {
    if (s > a.moT) {
      a.moT = s + rnd(0.16, 0.28);
      const q = Math.random();
      a.mo = q < 0.14 ? 0 : q < 0.45 ? 1 : q < 0.8 ? 2 : 3;
      if (Math.random() < 0.22) {
        a.roll.s += rnd(-0.55, 0.55);
        a.py.s += rnd(2, 7);
        a.sq.s += 0.22;
      }
      if (Math.random() < 0.1) a.brow.s += rnd(2, 5);
    }
  } else a.mo = a.eyeOv === 'y' || a.base === 'done' ? 3 : a.base === 'stuck' || a.base === 'needs' ? 1 : 0;
  const level = a.mouthLevel?.();
  if (level != null) {
    const speed = level > a.voiceOpen ? 26 : 12;
    a.voiceOpen += (level - a.voiceOpen) * Math.min(1, dt * speed);
    a.mo = Math.round(a.voiceOpen * 3);
  } else a.voiceOpen = 0;
  if (a.nod) {
    const q = (now - a.nod) / 1000;
    a.py.t = q < 0.7 ? Math.sin((q / 0.7) * 6.283) * 5 : 0;
    if (q > 0.75) a.nod = 0;
  }
  let hop = 0;
  if (a.base === 'done') {
    const q = (now - a.hop) / 1000;
    hop = q < 1.8 ? Math.abs(Math.sin(q * 5.2)) * 15 * (1 - q / 2) : 0;
  }
  a.yaw.t = Math.round(a.yaw.t / 0.065) * 0.065; // rest on a drawn angle, so blending only shows while moving
  for (let q = Math.max(1, Math.round(dt * 60)), e = dt / q; q-- > 0; ) {
    for (const k of ['roll', 'yaw', 'py', 'ox', 'sq', 'brow', 'bt', 'lap', 'pit']) a[k].step(e);
    a.hair.t = a.roll.v * 0.9 + a.yaw.v * 0.12;
    a.hair.step(e);
  }
  a.brow.t = 0;
  // arms: go back to rest before a new pose
  a.arm.forEach((m, i) => {
    if (m.k !== a.want[i]) {
      m.f -= dt * 36;
      if (m.f <= 0) {
        m.f = 0;
        m.k = a.want[i];
      }
    } else if (m.k) {
      m.f += dt * (m.f < TR ? 36 : m.k === 'type' ? 24 : m.k === 'chin' ? 4 : 16);
    }
    if (m.k && m.f >= TR && m.k !== a.want[i]) m.f = Math.min(m.f, TR);
  });
  paint(a, now, ev, hop);
}

function paint(a, now, ev, hop) {
  const { P, g } = a;
  const s = now / 1000;
  const br = Math.sin(((s + a.ph) / a.bp) * 6.283);
  const arm = (i) => {
    const m = a.arm[i];
    if (!m.k) return P.arm[i].rest[0];
    if (m.f < TR) return P.arm[i][m.k + '0'][Math.max(0, Math.floor(m.f))];
    const L = P.arm[i][m.k];
    return L[Math.floor(m.f - TR + (m.k === 'type' ? i * 3 : 0)) % L.length];
  };
  const hi =
      a.pit.v > 0.2
        ? Math.min(15, 12 + Math.ceil((a.pit.v - 0.05) * 3))
        : Math.max(0, Math.min(12, Math.round(6 + a.yaw.v / 0.065))),
    hd = P.heads[hi],
    yf = 6 + a.yaw.v / 0.065 - hi,
    h2 = a.quality === 'ultra' && a.pit.v <= 0.2 && Math.abs(yf) > 0.05 ? P.heads[hi + Math.sign(yf)] : null,
    hB = h2 && hi + Math.sign(yf) >= 0 && hi + Math.sign(yf) <= 12 ? h2 : null;
  g.clearRect(0, 0, S, S);
  g.drawImage(P.room, -a.yaw.v * 8 - 4, -4, S + 8, S + 8);
  const by = br * 1.5 - hop,
    sy = 1 + a.sq.v * 0.04 + br * 0.006,
    sx = 1 - a.sq.v * 0.03;
  const head = (roll) => {
    g.translate(
      PIV[0] +
        (a.base === 'stuck' ? Math.sin(s * 22) * 2 : 0) +
        (a.pit.v > 0.2 ? 0 : (a.yaw.v / 0.065 - Math.round(a.yaw.v / 0.065)) * 1.6),
      PIV[1] + by * 1.6 - a.py.v * -1
    );
    g.rotate(roll + br * 0.008);
    g.translate(-PIV[0], -PIV[1]);
  };
  g.save();
  head(a.hair.v);
  dr(g, P, hd.k);
  g.restore();
  g.save();
  g.translate(S / 2, S * 0.82);
  g.scale(sx, sy);
  g.translate(-S / 2, -S * 0.82 + by);
  dr(g, P, P.body);
  g.restore();
  g.save();
  head(a.roll.v);
  const face = (hd) => {
    dr(g, P, hd.f);
    if (hd.e[ev]) inset(g, P, hd.e[ev]);
    if (a.mo) inset(g, P, hd.m[a.mo]);
    g.save();
    g.translate(0, (a.base === 'working' ? 1 : 0) - a.brow.v * 4);
    dr(g, P, hd.b);
    g.restore();
  };
  face(hd);
  if (hB) {
    g.globalAlpha = Math.min(1, Math.abs(yf));
    face(hB);
    g.globalAlpha = 1;
  }
  if (a.base === 'stuck') {
    const q = (s * 0.6 + a.ph) % 1;
    g.globalAlpha = 1 - q;
    g.fillStyle = '#9fe0ff';
    g.beginPath();
    g.ellipse(S * 0.66, S * 0.27 + q * 16, 5, 8, 0, 0, 7);
    g.fill();
    g.globalAlpha = 1;
  }
  g.restore();
  dr(g, P, P.desk, 0, 2);
  const steam = (px) => {
    for (let j = 0; j < 3; j++) {
      const q = (s * 0.35 + j / 3 + a.ph) % 1;
      g.globalAlpha = 0.28 * (1 - q);
      g.strokeStyle = '#fff';
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(px + Math.sin(q * 6 + j) * 4, S * 0.895 - q * 34);
      g.lineTo(px + Math.sin(q * 6 + j + 1) * 5, S * 0.895 - q * 34 - 10);
      g.stroke();
    }
    g.globalAlpha = 1;
  };
  if (a.steam) steam(S * 0.79);
  for (const i of [0, 1]) {
    g.save();
    g.translate(0, by * 0.7);
    dr(g, P, arm(i));
    g.restore();
  }
  if (a.lap.v > 0.03 && P.lap) {
    const L = P.lap,
      k = Math.min(1.04, a.lap.v),
      hgt = L[3] * k;
    g.globalAlpha = Math.min(1, a.lap.v * 3);
    g.drawImage(P.img, L[0], L[1], L[2], L[3], L[4], L[5] + L[3] - hgt, L[2], hgt);
    g.globalAlpha = 1;
  }
  if (a.base === 'done' && now - a.sparkT < 2600) {
    const q = (now - a.sparkT) / 1000;
    for (let j = 0; j < 10; j++) {
      const an = j * 0.628,
        rr = 60 + q * 70,
        px = S / 2 + Math.cos(an) * rr * 1.5,
        pz = S * 0.42 + Math.sin(an) * rr,
        z = Math.max(0, 7 - q * 2.6) * (0.7 + 0.3 * Math.sin(q * 9 + j));
      g.fillStyle = j % 2 ? '#ffd35c' : '#ff9fb8';
      g.save();
      g.translate(px, pz);
      g.rotate(q * 3 + j);
      g.beginPath();
      for (let v = 0; v < 8; v++) {
        const f = v % 2 ? z * 0.35 : z;
        g.lineTo(Math.cos(v * 0.785) * f, Math.sin(v * 0.785) * f);
      }
      g.fill();
      g.restore();
    }
  }
}

function drawReplay(a, time, pose, cue) {
  const line = cue?.phase === 'line';
  const talkingFor = line ? Math.max(0, time - cue.at) : 0;
  const phase = (time + a.ph * 1000) % 4700;
  a.base = pose;
  a.mo = line ? [1, 3, 2, 0][Math.floor(talkingFor / 185) % 4] : pose === 'done' ? 3 : 0;
  a.arm[1].k = line ? 'talk' : '';
  a.arm[1].f = (talkingFor / 1000) * 16;
  a.py.v = cue?.phase === 'breath' ? Math.sin((Math.PI * Math.max(0, time - cue.at)) / (cue.end - cue.at)) * 3 : 0;
  paint(a, time, phase < 120 ? 'x' : pose === 'done' ? 'y' : 'c', 0);
}

export function drawStill(g, layout, img, room) {
  const head = layout.heads[6];
  g.clearRect(0, 0, S, S);
  g.drawImage(room, -4, -4, S + 8, S + 8);
  for (const part of [head.k, layout.body, head.f, head.b]) dr(g, { img }, part);
  dr(g, { img }, layout.desk, 0, 2);
  for (const arm of layout.arm) dr(g, { img }, arm.rest[0]);
}

const players = new Set();
let frame = 0;
let last = null;
let now = 0;

function schedule() {
  if (frame || document.hidden || !players.size) return;
  frame = requestAnimationFrame(tick);
}

function tick(time) {
  frame = 0;
  if (document.hidden || !players.size) return;
  now += last === null ? 0 : time - last;
  last = time;
  for (const a of players) {
    if (now + 1 < a.next) continue;
    try {
      draw(a, now, Math.min(0.4, (now - a.last) / 1000));
    } catch {
      a.fail();
      continue;
    }
    a.last = now;
    if (a.next < now - a.gap) a.next = now;
    a.next += a.gap;
  }
  schedule();
}

function visibility() {
  if (document.hidden) {
    cancelAnimationFrame(frame);
    frame = 0;
    last = null;
  } else {
    schedule();
  }
}

function setState(a, state) {
  a.base = state;
  a.want = ['', ''];
  a.pit.t = a.lap.t = a.bt.t = 0;
  a.roll.t = 0;
  a.typeAt = a.doneAt = 0;
  if (state === 'working') {
    a.lap.t = a.pit.t = 1;
    a.typeAt = now + 350;
  } else if (state === 'needs') {
    a.want[1] = 'up';
    a.brow.s += 6;
  } else if (state === 'stuck') {
    a.want[0] = 'chin';
    a.roll.t = -0.12;
    a.bt.t = 1;
  } else if (state === 'done') {
    a.want = ['cheer', 'cheer'];
    a.hop = a.sparkT = now;
    a.doneAt = now + 2600;
  }
  if (a.talk && state !== 'needs' && state !== 'working') a.want[1] = 'talk';
}

function hush(a) {
  if (!a.talk) return;
  a.talk = false;
  if (a.want[1] === 'talk') a.want[1] = '';
  a.sq.s -= 0.4;
  a.eyeOv = 'y';
  a.eyeT = now + 420;
}

export const QUALITY = { ultra: 60, high: 30, medium: 15, low: 5, avatar: 0 };
const loadImage = async (url) => {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
};

export async function create(
  canvas,
  { assets, layout, recipe, quality, signal, paused = false, onError, mouthLevel, replaySeed }
) {
  const g = canvas.getContext('2d');
  if (!g) throw new Error('Character preview needs Canvas 2D.');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const animate = QUALITY[quality] && !motion.matches;
  const still = async () => {
    const img = await loadImage(assets.still);
    if (!signal?.aborted) g.drawImage(img, 0, 0, S, S);
  };
  if (!animate) {
    await still();
    const noop = () => {};
    return {
      setState: noop,
      inhale: noop,
      speak: noop,
      hush: noop,
      lookAt: noop,
      glance: noop,
      nod: noop,
      brows: noop,
      pause: noop,
      destroy: noop,
    };
  }

  const img = await loadImage(assets.sheet);
  const room = await loadImage(assets.room);
  const a = {
    g,
    P: { ...layout, img, room },
    quality,
    steam: recipe.d3 === 'mug',
    gap: 1000 / QUALITY[quality],
    last: now,
    next: now,
    bp: replaySeed === undefined ? rnd(4, 5.4) : 4 + (replaySeed % 1400) / 1000,
    ph: replaySeed === undefined ? rnd(0, 5) : (replaySeed % 5000) / 1000,
    roll: new Sp(0, 55, 9),
    yaw: new Sp(0, 70, 14),
    py: new Sp(0, 120, 14),
    ox: new Sp(0, 60, 11),
    sq: new Sp(0, 140, 12),
    hair: new Sp(0, 38, 5),
    brow: new Sp(0, 150, 16),
    bt: new Sp(0, 110, 15),
    lap: new Sp(0, 90, 14),
    pit: new Sp(0, 60, 13),
    arm: [
      { k: '', f: 0 },
      { k: '', f: 0 },
    ],
    want: ['', ''],
    blink: now / 1000 + rnd(1, 4),
    gz: 'c',
    mo: 0,
    mouthLevel,
    voiceOpen: 0,
    moT: 0,
    eyeT: 0,
    nextLook: now / 1000 + rnd(1, 4),
    base: 'listening',
  };
  const stop = () => {
    players.delete(a);
    if (!players.size) {
      document.removeEventListener('visibilitychange', visibility);
      cancelAnimationFrame(frame);
      frame = 0;
      last = null;
    }
  };
  const destroy = () => {
    stop();
    motion.removeEventListener('change', onMotion);
  };
  a.fail = () => {
    destroy();
    onError?.();
  };
  const onMotion = () => {
    if (motion.matches) {
      stop();
      drawStill(g, layout, img, room);
    } else if (replaySeed === undefined && !paused && !signal?.aborted) {
      if (!players.size) document.addEventListener('visibilitychange', visibility);
      a.last = a.next = now;
      players.add(a);
      schedule();
    }
  };
  if (!signal?.aborted) {
    drawStill(g, layout, img, room);
    onMotion();
    motion.addEventListener('change', onMotion);
  }
  return {
    renderAt: (time, pose, cue) => {
      if (document.hidden || motion.matches) return;
      try {
        drawReplay(a, time, pose, cue);
      } catch {
        a.fail();
      }
    },
    setState: (state) => setState(a, state),
    inhale: () => {
      a.brow.s += 5;
      a.sq.s += 0.7;
      a.py.s += 9;
    },
    speak: () => {
      a.talk = true;
      a.nod = now || 1;
      a.eyeT = 0;
      if (a.base !== 'needs' && a.base !== 'working') a.want[1] = 'talk';
    },
    hush: () => hush(a),
    lookAt: (x = 0, y = 0) => {
      a.target = x || y ? [x, y] : null;
      a.lookUntil = 0;
      a.yaw.t = Math.max(-1, Math.min(1, x)) * 0.34;
    },
    glance: () => {
      if (a.target) return;
      a.yaw.t = (Math.random() < 0.5 ? -1 : 1) * 0.26;
      a.lookUntil = now + 1500;
      a.eyeOv = a.yaw.t < 0 ? 'l' : 'r';
      a.eyeT = a.lookUntil;
    },
    nod: () => {
      a.nod = now || 1;
    },
    brows: () => {
      a.brow.s += 8;
    },
    pause: (value) => {
      paused = value;
      if (paused) stop();
      else onMotion();
    },
    destroy,
  };
}
