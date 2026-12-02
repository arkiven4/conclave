import * as T from '../vendor/character-three.js';
import { DESK, drawRoom } from './desk.js';
import { HAIR, OUTFIT, EYES, ROOM, SKIN, PAL } from './presets.js';
import { drawStill, SIZE as S } from './player.js';

const V3 = (a) => new T.Vector3(...a);
const webp = async (canvas) => {
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
  if (blob.type !== 'image/webp') throw new Error('This browser cannot make WebP images.');
  return blob;
};
const disposeScene = (scene) =>
  scene.traverse((o) => {
    o.geometry?.dispose();
    o.shadow?.dispose();
  });

export async function bakeCharacter(recipe) {
  if (typeof OffscreenCanvas === 'undefined') throw new Error('This browser cannot make characters.');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2', { antialias: true, alpha: true, preserveDrawingBuffer: true });
  if (!context) throw new Error('Character creation needs WebGL 2.');
  const gl = new T.WebGLRenderer({ canvas, context, antialias: true, alpha: true, preserveDrawingBuffer: true });
  const mats = {};
  const mat = (c, o = {}) =>
    (mats[c + JSON.stringify(o)] ??= new T.MeshLambertMaterial({ color: c, flatShading: true, ...o }));
  const flat = (c) => (mats['f' + c] ??= new T.MeshBasicMaterial({ color: c, side: T.DoubleSide }));
  const add = (geo, m, par, loc = [0, 0, 0], rot = [0, 0, 0], sc = [1, 1, 1]) => {
    const o = new T.Mesh(geo, m);
    o.position.set(...loc);
    o.rotation.order = 'ZYX';
    o.rotation.set(...rot);
    o.scale.set(...sc);
    o.castShadow = !m.isMeshBasicMaterial;
    o.receiveShadow = o.castShadow;
    par.add(o);
    return o;
  };
  const grp = (par, loc = [0, 0, 0], rot = [0, 0, 0]) => {
    const g = new T.Group();
    g.position.set(...loc);
    g.rotation.order = 'ZYX';
    g.rotation.set(...rot);
    par.add(g);
    return g;
  };
  const ball = (r, loc, m, par, sc, d = 1) => add(new T.IcosahedronGeometry(r, d), m, par, loc, [0, 0, 0], sc);
  const box = (s, loc, m, par, rot) => add(new T.BoxGeometry(...s), m, par, loc, rot);
  const cone = (r, h, loc, m, par, rot, n = 5, r2 = 0) =>
    add(new T.CylinderGeometry(r2, r, h, n).rotateX(Math.PI / 2), m, par, loc, rot);
  const tor = (R, r, loc, m, par, rot, sc) => add(new T.TorusGeometry(R, r, 5, 14), m, par, loc, rot, sc);
  function tubeGeo(pts, k = 6) {
    // clamped cubic B-spline, tapered
    const p = [pts[0], pts[0], ...pts, pts.at(-1), pts.at(-1)],
      S = [];
    for (let i = 0; i < p.length - 3; i++)
      for (let j = 0; j < 3; j++) {
        const t = j / 3,
          b = [
            (1 - t) ** 3 / 6,
            (3 * t ** 3 - 6 * t * t + 4) / 6,
            (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6,
            t ** 3 / 6,
          ];
        S.push([0, 1, 2, 3].map((q) => b.reduce((a, w, e) => a + w * p[i + e][q], 0)));
      }
    S.push(pts.at(-1));
    const pos = [],
      idx = [];
    let up = new T.Vector3(0.3, 0.9, 0.2);
    S.forEach((s, i) => {
      const a = V3(S[Math.max(0, i - 1)].slice(0, 3)),
        b = V3(S[Math.min(S.length - 1, i + 1)].slice(0, 3)),
        d = b.sub(a).normalize(),
        u = up.clone().addScaledVector(d, -up.dot(d)).normalize(),
        w = d.clone().cross(u);
      up = u;
      for (let j = 0; j < k; j++) {
        const an = (j / k) * 6.283,
          c = Math.cos(an) * s[3],
          e = Math.sin(an) * s[3];
        pos.push(s[0] + u.x * c + w.x * e, s[1] + u.y * c + w.y * e, s[2] + u.z * c + w.z * e);
      }
    });
    for (let i = 0; i < S.length - 1; i++)
      for (let j = 0; j < k; j++) {
        const a = i * k + j,
          b = i * k + ((j + 1) % k);
        idx.push(a, b, a + k, b, b + k, a + k);
      }
    const c0 = pos.length / 3;
    pos.push(...S[0].slice(0, 3), ...S.at(-1).slice(0, 3));
    const L = (S.length - 1) * k;
    for (let j = 0; j < k; j++) idx.push(c0, (j + 1) % k, j, c0 + 1, L + j, L + ((j + 1) % k));
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }
  const tube = (pts, m, par) => add(tubeGeo(pts), m, par);
  const warp = (geo, f) => {
    const a = geo.attributes.position;
    for (let i = 0; i < a.count; i++) a.setXYZ(i, ...f(a.getX(i), a.getY(i), a.getZ(i)));
    geo.computeVertexNormals();
    return geo;
  };
  const uv = (n, m) => new T.SphereGeometry(1, n, m).rotateX(Math.PI / 2);
  const cut = (geo, drop) => {
    const g = geo.index ? geo.toNonIndexed() : geo,
      a = g.attributes.position,
      out = [];
    for (let i = 0; i < a.count; i += 3) {
      const t = [0, 1, 2].map((j) => [a.getX(i + j), a.getY(i + j), a.getZ(i + j)]);
      if (!t.some((p) => drop(...p))) out.push(...t.flat());
    }
    const r = new T.BufferGeometry();
    r.setAttribute('position', new T.Float32BufferAttribute(out, 3));
    r.computeVertexNormals();
    return r;
  };
  const rngOf = (s) => {
    let h = 2166136261;
    for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return () => {
      h = Math.imul(h ^ (h >>> 15), 2246822507);
      h ^= h >>> 13;
      return ((h >>> 0) % 1e6) / 1e6;
    };
  };
  const BIGHAT = ['baret', 'kupluk', 'topi', 'topi koki', 'topi penyihir', 'topi bajak laut'];
  function build(r) {
    const rnd = rngOf(JSON.stringify(r)),
      M = r.base === 'cowok',
      [hc, tc, c1, c2, ec] = PAL[r.pal],
      sk = SKIN[r.skin],
      [fringe, back, side] = HAIR[r.hair],
      hat = BIGHAT.includes(r.head);
    const D = T.DoubleSide,
      hair = mat(hc, { side: D }),
      tip = mat(tc, { side: D }),
      k1 = mat(c1),
      k2 = mat(c2),
      skin = mat(sk, { emissive: sk, emissiveIntensity: 0.28 }),
      pink = mat('#f2a0a8'),
      white = mat('#f7f1e6'),
      dark = mat('#2b2733'),
      gold = mat('#e9b949'),
      steel = mat('#b9c4d2'),
      ink = flat('#2a1a1e');
    const root = new T.Group();
    root.rotation.x = -Math.PI / 2;
    const HP = grp(root, [0, 0, 0.86]),
      H = grp(HP, [0, -0.02, 0.98]),
      B = grp(root),
      HB = grp(H),
      BR = grp(H);
    HP.rotation.order = 'ZYX';
    const [jw, jl, ck] = {
      bulat: [0.34, 1.04, 0.06],
      lonjong: [0.3, 1.12, 0.03],
      tajam: [0.46, 1.13, 0.05],
      kotak: [0.16, 1.06, 0.02],
      hati: [0.5, 1.08, 0.1],
    }[r.shape];
    add(
      warp(uv(16, 11), (x, y, z) => {
        const k = Math.max(0, -z);
        x *= 1 + ck * Math.exp(-(((z + 0.25) / 0.3) ** 2)) - (M ? jw * 0.65 : jw) * k ** 2;
        return [x, y * (0.92 - 0.1 * k), z * (z > 0 ? 1.02 : jl + (M ? 0.03 : 0))];
      }),
      skin,
      H
    );
    const sf = (x, z) => -0.92 * Math.sqrt(Math.max(0.04, 1 - x * x - z * z)),
      sphere = (m, cutf, s = 1.04) =>
        add(cut(new T.IcosahedronGeometry(s, 4), cutf), m, H, [0, -0.02, -0.02], [0, 0, 0], [M ? 0.95 : 0.9, 0.95, jl]);
    for (const s of [-1, 1]) {
      ball(0.14, [s * 0.6, sf(0.6, -0.36) + 0.05, -0.36], mat(sk > '#b' ? '#ef9d93' : '#b0604a'), H, [1, 0.2, 0.5]);
      if (r.ears !== 'elf') ball(0.2, [s * 0.98, 0.08, -0.1], skin, H, [0.45, 0.7, 1]);
    }
    cone(0.05, 0.1, [0, -0.93, -0.22], skin, H, [1.4, 0, 0], 4);
    // eyes
    const C = new T.CircleGeometry(1, 20).rotateX(Math.PI / 2),
      half = new T.CircleGeometry(1, 20, 0, Math.PI).rotateX(Math.PI / 2),
      eyes = [],
      [ew, eh, tl, ld, la, pu, bt] = EYES[r.eyes].map((v, i) => (i === 5 ? v : +v));
    for (const s of [-1, 1]) {
      const g = grp(H, [s * 0.4, sf(0.4, 0) - 0.035, -0.08], [-0.02, 0, s * 0.36]),
        op = grp(g, [0, 0, 0], [0, -s * tl, 0]),
        ir = grp(op),
        lid = grp(g),
        clo = grp(g),
        hap = grp(g),
        lg = grp(op),
        h = (M ? 0.26 : 0.31) * eh,
        w = 0.25 * ew;
      const d = (m, x, y, z, a, b, par = op) =>
        add(C, typeof m === 'string' ? flat(m) : m, par, [x, y, z], [0, 0, 0], [a, 1, b]);
      d('#fff8f0', 0, 0, 0, w, h);
      d('#2a1a1e', 0, -0.006, 0, w * 0.86, h * 0.9, ir);
      d(ec, 0, -0.012, -0.015, w * 0.76, h * 0.8, ir);
      d(
        (mats.gl ??= new T.MeshBasicMaterial({ color: '#fff', transparent: true, opacity: 0.4, side: D })),
        0,
        -0.016,
        -h * 0.42,
        w * 0.45,
        h * 0.22,
        ir
      );
      const P = '#1c1016';
      if (pu === 'o') d(P, 0, -0.02, 0.02, w * 0.36, h * 0.45, ir);
      if (pu === 'slit') d(P, 0, -0.02, 0, w * 0.13, h * 0.66, ir);
      if (pu === 'ring') {
        d(P, 0, -0.02, 0, w * 0.45, h * 0.48, ir);
        d(ec, 0, -0.022, 0, w * 0.3, h * 0.32, ir);
        d(P, 0, -0.024, 0, w * 0.13, h * 0.14, ir);
      }
      if (pu === 'star') {
        d(P, 0, -0.02, 0.02, w * 0.36, h * 0.45, ir);
        d('#ffe27a', 0, -0.028, 0, w * 0.12, h * 0.36, ir);
        d('#ffe27a', 0, -0.028, 0, w * 0.44, h * 0.1, ir);
      }
      if (pu === 'plus') {
        d('#fff', 0, -0.02, 0, w * 0.12, h * 0.42, ir);
        d('#fff', 0, -0.02, 0, w * 0.42, h * 0.12, ir);
      }
      if (pu === 'heart') {
        for (const q of [-1, 1]) d('#ff5f8a', q * w * 0.16, -0.022, h * 0.12, w * 0.22, h * 0.2, ir);
        add(
          new T.CircleGeometry(1, 3).rotateZ(-Math.PI / 2).rotateX(Math.PI / 2),
          flat('#ff5f8a'),
          ir,
          [0, -0.022, -h * 0.08],
          [0, 0, 0],
          [w * 0.4, 1, h * 0.34]
        );
      }
      if (pu === 'sq')
        add(
          new T.PlaneGeometry(1, 1).rotateX(Math.PI / 2),
          flat(P),
          ir,
          [0, -0.02, 0],
          [0, 0, 0],
          [w * 0.6, 1, h * 0.6]
        );
      d('#fff', -0.08 * ew, -0.03, h * 0.4, 0.07 * ew, 0.08 * eh);
      d('#fff', 0.08 * ew, -0.03, -h * 0.35, 0.035 * ew, 0.04 * eh);
      tube(
        Array.from({ length: 7 }, (_, i) => {
          const a = (Math.PI * i) / 6;
          return [Math.cos(a) * w * 1.08, -0.035, h * (0.28 + 0.75 * Math.sin(a)), (0.014 + 0.02 * Math.sin(a)) * la];
        }),
        ink,
        lg
      );
      if (!M || la > 1.5)
        tube(
          [
            [s * w * 0.9, -0.04, h * 0.35, 0.028 * la],
            [s * w * (1.22 + 0.08 * la), -0.02, h * 0.42 + tl * 0.1, 0.004],
          ],
          ink,
          lg
        );
      if (ld) {
        add(
          half,
          flat(sk),
          op,
          [0, -0.04, h * (1 - 2 * ld * 0.8) - h * 0.0],
          [0, 0, 0],
          [w * 1.1, 1, h * 0.95 + ld * 0.12]
        );
        tube(
          [
            [-w, -0.06, h * (1 - 1.6 * ld), 0.02],
            [0, -0.06, h * (1.05 - 1.6 * ld), 0.03],
            [w, -0.06, h * (1 - 1.6 * ld), 0.02],
          ],
          ink,
          op
        );
        lg.visible = false;
      }
      add(half, flat(sk), lid, [0, -0.065, -0.02], [0, 0, 0], [w * 1.12, 1, h * 1.12]);
      tube(
        [
          [-w * 1.05, -0.08, 0, 0.018],
          [0, -0.08, 0.03, 0.03],
          [w * 1.05, -0.08, 0, 0.018],
        ],
        ink,
        lid
      );
      tube(
        [
          [-w, -0.03, 0.08, 0.012],
          [-w * 0.4, -0.04, -0.1, 0.034],
          [w * 0.4, -0.04, -0.1, 0.034],
          [w, -0.03, 0.08, 0.012],
        ],
        ink,
        clo
      );
      tube(
        [
          [-w, -0.03, -0.1, 0.012],
          [-w * 0.4, -0.04, 0.13, 0.034],
          [w * 0.4, -0.04, 0.13, 0.034],
          [w, -0.03, -0.1, 0.012],
        ],
        ink,
        hap
      );
      const b = grp(BR, [s * 0.42, sf(0.42, 0.42) - 0.05, 0.38], [0, -s * bt, s * 0.3]);
      tube(
        [
          [-0.15, 0, -0.02, M ? 0.03 : 0.018],
          [0, -0.03, 0.03, M ? 0.042 : 0.026],
          [0.17, 0.03, -0.02, 0.012],
        ],
        hair,
        b
      );
      eyes.push({ s, lg, lv: !ld, op, ir, lid, clo, hap });
    }
    const my = sf(0, -0.52) - 0.03,
      mo = [];
    {
      const g = grp(H);
      tube(
        [
          [-0.13, my + 0.04, -0.53, 0.012],
          [-0.05, my, -0.58, 0.024],
          [0.05, my, -0.58, 0.024],
          [0.13, my + 0.04, -0.53, 0.012],
        ],
        flat('#5b1f26'),
        g
      );
      mo.push(g);
    }
    for (const [a, b] of [
      [0.07, 0.055],
      [0.12, 0.09],
      [0.15, 0.14],
    ]) {
      const g = grp(H, [0, my, -0.56], [-0.3, 0, 0]);
      add(C, flat('#5b1f26'), g, [0, 0, 0], [0, 0, 0], [a, 1, b]);
      add(C, flat('#e0756d'), g, [0, -0.01, -b * 0.45], [0, 0, 0], [a * 0.62, 1, b * 0.42]);
      mo.push(g);
    }
    // hair
    const short = side !== 'long' && side !== 'hime',
      cr = fringe === 'cepak' ? 1.04 : 1.09;
    add(
      cut(new T.IcosahedronGeometry(cr, 4), (x, y, z) => (y < -0.18 && z < 0.6) || (y < 0.2 && z < 0.1) || z < -0.55),
      back === 'undercut' ? tip : hair,
      H,
      [0, 0.07, 0.05],
      [0, 0, 0],
      [1, 0.98, 1]
    );
    if (fringe === 'keriting' || fringe === 'afro') {
      const A = fringe === 'afro';
      for (let i = 0; i < (A ? 60 : 46); i++) {
        const z = 1 - ((i + 0.5) / (A ? 60 : 46)) * 1.45,
          a = i * 2.4,
          q = Math.sqrt(1 - z * z),
          x = Math.cos(a) * q,
          y = Math.sin(a) * q;
        if (y < -0.3 && z < 0.5) continue;
        if (hat && z > 0.75) continue;
        ball(
          A ? 0.42 : 0.27,
          [x * (A ? 1.28 : 1.1), y * (A ? 1.25 : 1.05) + 0.05, z * (A ? 1.25 : 1.05) + 0.05],
          i % 5 ? hair : tip,
          H
        );
      }
    } else if (fringe !== 'cepak')
      for (let q = 0; q < 16; q++) {
        const t = (6.283 * q) / 16,
          dx = Math.sin(t),
          dy = -Math.cos(t),
          fr = Math.max(0, -dy) ** 1.4,
          J = fringe === 'jabrik' ? 1 : 0,
          up = fringe === 'jambul' || fringe === 'naik';
        if (up && fr > 0.25 && fringe === 'naik') continue;
        let end =
          0.42 * (fr > 0.3 ? fr : 0) +
          (short ? -0.3 : -0.55) * Math.max(0, dy) +
          (short ? 0.02 : -0.2) * (1 - Math.abs(dy)) * (1 - fr);
        if (fringe === 'mata' && dx > 0.1 && fr > 0.2) end -= 0.5;
        const sw =
            { kanan: 0.38, kiri: -0.38, belah: Math.sign(dx || 1) * 0.36, mata: 0.22, jambul: 0.25 }[fringe] || 0,
          S = sw * fr,
          R = 1.12,
          w = 0.28 + rnd() * 0.07,
          lf = (0.1 + (up ? 0.35 : 0)) * fr + J * 0.12,
          pt = (z, q) => {
            const e = Math.sqrt(Math.max(0.02, 1 - z * z));
            return [dx * q * e, dy * q * 0.94 * e + 0.04, z * 1.05];
          },
          p1 = pt(0.86, R + 0.03),
          p2 = pt((0.86 + end) / 2, R + 0.08 + J * 0.1),
          p3 = pt(end, R + 0.03 + J * 0.2),
          p4 = pt(end - 0.2 + J * 0.3 + (up ? 0.5 * fr : 0), R + 0.02 + J * 0.42);
        tube(
          [
            [dx * 0.08, dy * 0.08 + 0.12, 1.08 + J * 0.2 * (hat ? 0 : 1), 0.1],
            [...p1, w],
            [p2[0] + S * 0.4, p2[1] - lf * 0.6, p2[2] + lf, w],
            [p3[0] + S * 0.8, p3[1] - lf * 0.5, p3[2] + lf, w * 0.72],
            [p4[0] + S, p4[1], p4[2] + (up ? 0.4 * fr : 0), 0.015],
          ],
          J && q % 4 === 0 ? tip : hair,
          H
        );
      }
    if (fringe === 'jambul' && !hat)
      for (let q = 0; q < 5; q++) {
        const x = -0.5 + 0.25 * q;
        tube(
          [
            [x, -0.5, 0.75, 0.2],
            [x * 1.1, -0.75, 1.15, 0.26],
            [x * 1.2 + 0.15, -0.5, 1.45, 0.15],
            [x * 1.2 + 0.3, -0.15, 1.4, 0.01],
          ],
          q % 2 ? hair : tip,
          H
        );
      }
    if ((fringe === 'jabrik' || back === 'spikes') && !hat)
      for (let q = 0; q < (back === 'spikes' ? 11 : 7); q++) {
        const a = q * 0.9,
          L = back === 'spikes' ? 1.95 : 1.6;
        tube(
          [
            [Math.cos(a) * 0.35, 0.1 + Math.sin(a) * 0.35, 0.95, 0.22],
            [Math.cos(a) * 0.6, 0.1 + Math.sin(a) * 0.5, 1.35, 0.15],
            [Math.cos(a) * 0.85, Math.sin(a) * 0.6, L, 0.01],
          ],
          q % 3 ? hair : tip,
          H
        );
      }
    for (const s of [-1, 1]) {
      if (side === 'long')
        tube(
          [
            [s * 0.8, -0.5, 0.5, 0.16],
            [s * 1.02, -0.45, 0.05, 0.19],
            [s * 1, -0.5, -0.5, 0.16],
            [s * 0.88, -0.5, -1, 0.02],
          ],
          tip,
          H
        );
      if (side === 'short')
        tube(
          [
            [s * 0.85, -0.45, 0.5, 0.14],
            [s * 1.02, -0.4, 0.05, 0.15],
            [s * 0.98, -0.45, -0.28, 0.02],
          ],
          hair,
          H
        );
      if (side === 'hime')
        tube(
          [
            [s * 0.82, -0.5, 0.5, 0.2],
            [s * 1.04, -0.46, 0.05, 0.24],
            [s * 1.02, -0.5, -0.45, 0.24],
            [s * 1.0, -0.5, -0.62, 0.2],
          ],
          hair,
          H
        );
      const tw = (p, m = hair) =>
        tube(
          p.map(([x, ...q]) => [x * s, ...q]),
          m,
          HB
        );
      if (back === 'twin') {
        tw([
          [0.85, 0.15, 0.6, 0.2],
          [1.45, 0.2, 0.65, 0.34],
          [1.75, 0.15, -0.3, 0.36],
          [1.6, 0, -1.2, 0.26],
          [1.85, -0.1, -1.8, 0.03],
        ]);
        tor(0.2, 0.08, [s, 0.15, 0.62], k2, HB, [0, Math.PI / 2, 0]);
      }
      if (back === 'twinlow') {
        tw([
          [0.85, 0.2, -0.35, 0.2],
          [1.2, 0.15, -0.6, 0.28],
          [1.3, 0.1, -1.2, 0.28],
          [1.35, 0, -1.9, 0.03],
        ]);
        tor(0.18, 0.07, [s * 1, 0.18, -0.45], k2, HB, [0, 0.8 * s, 0]);
      }
      if (back === 'buns') {
        ball(0.42, [s * 0.85, 0.2, 0.95], hair, HB);
        tor(0.3, 0.07, [s * 0.75, 0.18, 0.8], k2, HB, [0, s * 0.7, 0]);
      }
      if (back === 'braids') {
        for (let q = 0; q < 8; q++)
          ball(0.21 - 0.012 * q, [s * (1 + 0.03 * q), -0.2, -0.5 - 0.2 * q], q % 2 ? hair : tip, HB);
        ball(0.1, [s * 1.22, -0.2, -2.1], k2, HB);
      }
      if (back === 'drill')
        tw(
          Array.from({ length: 13 }, (_, q) => [
            1.3 + 0.16 * Math.cos(q * 1.3),
            0.1 + 0.16 * Math.sin(q * 1.3),
            0.45 - 0.16 * q,
            0.28 - 0.018 * q,
          ])
        );
    }
    const long = (n, f) => {
      for (let q = 0; q < n; q++) tube(f(-1.1 + (2.2 * q) / (n - 1), q), q % 3 ? hair : tip, HB);
    };
    if (back === 'long')
      long(9, (x) => [
        [x * 0.8, 0.55, 0.5, 0.3],
        [x * 1.05, 0.6, -0.3, 0.34],
        [x * 1.25, 0.55, -1.2, 0.32],
        [x * 1.45, 0.5, -2, 0.04],
      ]);
    if (back === 'wave')
      long(9, (x, q) => [
        [x * 0.8, 0.55, 0.5, 0.3],
        [x * 1.2, 0.6, -0.2, 0.36],
        [x * 1.0, 0.55, -0.8, 0.34],
        [x * 1.5, 0.5, -1.4, 0.3],
        [x * 1.35, 0.5, -2, 0.04],
      ]);
    if (back === 'wolf')
      long(9, (x) => [
        [x * 0.8, 0.5, 0.5, 0.3],
        [x * 1.05, 0.5, -0.3, 0.3],
        [x * 1.1, 0.45, -0.8, 0.22],
        [x * 1.35, 0.4, -1.15, 0.02],
      ]);
    if (back === 'bob')
      for (let q = 0; q < 9; q++) {
        const t = (Math.PI * q) / 8,
          x = Math.cos(t),
          y = Math.sin(t) * 0.8;
        tube(
          [
            [x * 0.9, y, 0.5, 0.3],
            [x * 1.1, y + 0.05, -0.2, 0.34],
            [x * 0.95, y, -0.85, 0.1],
          ],
          q % 4 ? hair : tip,
          HB
        );
      }
    if (back === 'pony' || back === 'sidepony') {
      const k = back === 'pony' ? 1 : 0.8;
      tube(
        [
          [0.5 * k, 0.5, 0.8, 0.2],
          [1.2, 0.5, 1.15 * k, 0.36],
          [1.8, 0.4, 0.4, 0.4],
          [1.75, 0.2, -0.6, 0.3],
          [1.95, 0.1, -1.3, 0.02],
        ],
        hair,
        HB
      );
      tor(0.22, 0.08, [0.62 * k, 0.5, 0.85], k2, HB, [0, 0.8, 0]);
    }
    if (back === 'drillpony') {
      tube(
        Array.from({ length: 14 }, (_, q) => [
          1.2 + 0.2 * Math.cos(q * 1.2) + 0.03 * q,
          0.3 + 0.16 * Math.sin(q * 1.2),
          0.9 - 0.17 * q,
          0.3 - 0.02 * q,
        ]),
        hair,
        HB
      );
      tor(0.22, 0.08, [0.8, 0.35, 0.85], k2, HB, [0, 0.8, 0]);
    }
    if (back === 'lowpony') {
      tube(
        [
          [0.2, 0.8, -0.5, 0.25],
          [0.9, 0.6, -0.8, 0.28],
          [1.2, 0.3, -1.4, 0.24],
          [1.1, 0, -1.9, 0.02],
        ],
        hair,
        HB
      );
    }
    if (back === 'braid') {
      for (let q = 0; q < 8; q++)
        ball(0.24 - 0.014 * q, [0.75 + 0.06 * q, 0.2 - 0.04 * q, -0.5 - 0.19 * q], q % 2 ? hair : tip, HB);
    }
    if (back === 'onebun' && !hat) {
      ball(0.42, [0, 0.35, 1.2], hair, HB);
      tor(0.26, 0.07, [0, 0.3, 1.02], k2, HB);
    }
    if (!short && fringe !== 'keriting' && !hat)
      for (const q of [-1, 1])
        tube(
          [
            [q * 0.05, 0.1, 1.05, 0.08],
            [q * 0.15, 0, 1.28, 0.06],
            [q * 0.35, -0.15, 1.3, 0.01],
          ],
          hair,
          H
        );
    // ears
    const E = hat && !['elf', 'axolotl', 'domba'].includes(r.ears) ? '' : r.ears;
    for (const s of [-1, 1]) {
      if (['kucing', 'rubah', 'serigala'].includes(E)) {
        const h = { kucing: 0.62, rubah: 0.95, serigala: 0.75 }[E],
          e = grp(H, [s * 0.62, 0.05, 0.95], [0.1, s * 0.35, 0]);
        cone(0.36, h, [0, 0, h / 2], hair, e, [0, 0, 0], 4);
        cone(0.22, h * 0.72, [0, -0.13, h * 0.36], pink, e, [0, 0, 0], 4);
        if (E !== 'kucing') cone(0.13, h * 0.36, [0, 0, h * 0.86], tip, e, [0, 0, 0], 4);
      }
      if (E === 'kelinci')
        for (const [m, w, y] of [
          [hair, 0.2, 0],
          [pink, 0.11, -0.12],
        ])
          tube(
            [
              [s * 0.3, y + 0.05, 0.9, w * 0.7],
              [s * 0.42, y + 0.05, 1.4, w],
              [s * 0.5, y, 1.8, w * 0.9],
              [s * 0.75, y - 0.05, s > 0 ? 1.95 : 1.7, 0.03],
            ],
            m,
            H
          );
      if (E === 'anjing')
        tube(
          [
            [s * 0.5, 0.1, 1.0, 0.15],
            [s * 0.95, 0.05, 0.98, 0.26],
            [s * 1.2, -0.02, 0.5, 0.26],
            [s * 1.18, -0.05, 0.12, 0.06],
          ],
          tip,
          H
        );
      if (E === 'tikus' || E === 'beruang') {
        const q = E === 'tikus' ? 0.46 : 0.33;
        ball(q, [s * 0.75, 0.08, 0.98], hair, H, [1, 0.45, 1]);
        ball(q * 0.62, [s * 0.75, -0.08, 0.98], pink, H, [1, 0.4, 1]);
      }
      if (E === 'iblis')
        tube(
          [
            [s * 0.55, 0, 0.9, 0.16],
            [s * 0.95, -0.05, 1.15, 0.14],
            [s * 1.05, -0.1, 1.5, 0.09],
            [s * 0.85, -0.12, 1.75, 0.01],
          ],
          k2,
          H
        );
      if (E === 'oni') cone(0.15, 0.75, [s * 0.42, -0.6, 1.2], gold, H, [0.3, s * 0.25, 0]);
      if (E === 'naga') {
        tube(
          [
            [s * 0.5, 0.1, 0.9, 0.17],
            [s * 0.8, 0.25, 1.3, 0.14],
            [s * 0.85, 0.5, 1.6, 0.09],
            [s * 0.75, 0.6, 1.85, 0.01],
          ],
          k2,
          H
        );
        tube(
          [
            [s * 0.75, 0.1, 0.7, 0.1],
            [s * 1.1, 0.2, 0.95, 0.07],
            [s * 1.25, 0.25, 1.2, 0.01],
          ],
          k2,
          H
        );
      }
      if (E === 'domba')
        tube(
          Array.from({ length: 9 }, (_, q) => [
            s * (1.2 + 0.3 * Math.sin(q * 0.8)),
            -0.35 - 0.05 * q,
            0.4 + 0.34 * Math.cos(q * 0.8),
            0.2 - 0.02 * q,
          ]),
          mat('#d9c3a0'),
          H
        );
      if (E === 'elf') cone(0.17, 0.75, [s * 1.22, 0.1, -0.02], skin, H, [0, s * 1.25, 0], 4);
      if (E === 'axolotl')
        for (let q = 0; q < 3; q++)
          tube(
            [
              [s * 0.95, 0.1, 0.1 + 0.3 * q - 0.2, 0.1],
              [s * 1.35, 0.1, 0.25 + 0.4 * q - 0.3, 0.1],
              [s * 1.6, 0.05, 0.3 + 0.5 * q - 0.35, 0.01],
            ],
            tip,
            H
          );
    }
    if (E === 'unicorn')
      tube(
        [
          [0, -0.75, 0.75, 0.13],
          [0, -1, 1.15, 0.08],
          [0, -1.15, 1.5, 0.005],
        ],
        gold,
        H
      );
    // head
    const X = r.head,
      cy = (a, b, h, n = 10) => new T.CylinderGeometry(a, b, h, n).rotateX(Math.PI / 2);
    if (X === 'pita') {
      const e = grp(H, [0.1, -0.15, 1.28]);
      for (const s of [-1, 1]) cone(0.34, 0.6, [s * 0.34, 0, 0], k2, e, [0, (-s * Math.PI) / 2, 0], 4);
      ball(0.17, [0, -0.08, 0], k2, e);
    }
    if (X === 'bando')
      for (let q = 0; q < 9; q++) {
        const t = Math.PI * (0.15 + (0.7 * q) / 8);
        ball(0.17, [Math.cos(t) * 1.18, -0.15, Math.sin(t) * 1.24], white, H);
      }
    if (X === 'bunga') {
      for (let q = 0; q < 5; q++)
        ball(0.15, [0.8 + Math.cos(q * 1.257) * 0.17, -0.6, 0.72 + Math.sin(q * 1.257) * 0.17], k2, H, [1, 0.5, 1]);
      ball(0.1, [0.8, -0.7, 0.72], gold, H);
    }
    if (X === 'mahkota') {
      add(cy(0.46, 0.46, 0.16), gold, H, [0, 0, 1.22]);
      for (let q = 0; q < 6; q++)
        cone(0.13, 0.34, [Math.cos(q * 1.047) * 0.4, Math.sin(q * 1.047) * 0.4, 1.44], gold, H, [0, 0, 0], 4);
    }
    if (X === 'halo') tor(0.6, 0.07, [0, 0, 1.5], flat('#ffd35c'), H, [0.35, 0, 0]);
    if (X === 'headphone') {
      add(new T.TorusGeometry(1.28, 0.08, 5, 12, Math.PI), dark, H, [0, 0, 0.05], [Math.PI / 2, 0, 0]);
      for (const s of [-1, 1]) {
        const e = grp(H, [s * 1.3, -0.1, -0.02]);
        add(new T.CylinderGeometry(0.36, 0.36, 0.24, 9), dark, e, [0, 0, 0], [0, 0, Math.PI / 2]);
        add(new T.CylinderGeometry(0.2, 0.2, 0.06, 9), k2, e, [s * 0.13, 0, 0], [0, 0, Math.PI / 2]);
      }
    }
    if (X === 'goggles')
      for (const s of [-1, 1]) {
        const e = grp(H, [s * 0.36, -1.16, 0.74], [-0.45, 0, s * 0.25]);
        ball(0.3, [0, 0, 0], gold, e, [1, 0.5, 1], 2);
        ball(0.22, [0, -0.09, 0], flat('#7fd0f0'), e, [1, 0.4, 1], 2);
        tube(
          [
            [s * 0.6, -1.1, 0.74, 0.07],
            [s * 1.1, -0.6, 0.7, 0.07],
            [s * 1.3, 0, 0.66, 0.07],
          ],
          dark,
          H
        );
      }
    if (X === 'baret') {
      ball(1.02, [0.18, 0.1, 0.95], k2, H, [1.08, 1, 0.42], 2);
      ball(0.08, [0.18, 0.1, 1.4], k2, H);
    }
    if (X === 'kupluk') {
      add(
        cut(new T.IcosahedronGeometry(1.42, 4), (x, y, z) => z < 0.6),
        k2,
        H,
        [0, 0.05, 0.1]
      );
      tor(1.28, 0.18, [0, 0.05, 0.68], k1, H);
      ball(0.26, [0, 0.05, 1.6], white, H);
    }
    if (X === 'topi') {
      add(
        cut(new T.IcosahedronGeometry(1.42, 4), (x, y, z) => z < 0.6),
        k2,
        H,
        [0, 0.05, 0.1]
      );
      add(cy(0.8, 0.8, 0.1, 14), k1, H, [0, -1.2, 0.72], [0.12, 0, 0], [1.1, 0.75, 1]);
    }
    if (X === 'topi koki') {
      add(cy(1.0, 1.0, 0.5), white, H, [0, 0.05, 0.95]);
      for (let q = 0; q < 6; q++)
        ball(0.5, [Math.cos(q * 1.047) * 0.55, 0.05 + Math.sin(q * 1.047) * 0.5, 1.35], white, H);
    }
    if (X === 'topi penyihir') {
      add(cy(1.5, 1.5, 0.1, 12), dark, H, [0, 0.1, 0.78]);
      tube(
        [
          [0, 0.1, 0.75, 0.85],
          [0, 0.15, 1.2, 0.6],
          [0.1, 0.25, 1.6, 0.35],
          [0.45, 0.3, 1.85, 0.04],
        ],
        dark,
        H
      );
      add(cy(0.88, 0.9, 0.2, 12), k2, H, [0, 0.12, 0.92]);
    }
    if (X === 'topi bajak laut') {
      add(cy(0.8, 1, 0.5), dark, H, [0, 0.1, 1.05]);
      add(
        warp(uv(14, 8), (x, y, z) => [x * 1.4, y * 0.16, z * (z > 0 ? 0.55 * (1 - 0.3 * x * x) : 0.28)]),
        dark,
        H,
        [0, -0.92, 0.98],
        [-0.15, 0, 0]
      );
      ball(0.18, [0, -1.06, 1.12], white, H, [1, 0.5, 1]);
      tube(
        [
          [0.7, -0.6, 1.1, 0.1],
          [1.2, -0.2, 1.6, 0.2],
          [1.6, 0.1, 1.5, 0.02],
        ],
        k2,
        H
      );
    }
    if (X === 'topi perawat') {
      box([0.85, 0.3, 0.5], [0, -0.4, 1.2], white, H, [-0.2, 0, 0]);
      box([0.1, 0.05, 0.3], [0, -0.59, 1.22], mat('#d8433f'), H, [-0.2, 0, 0]);
      box([0.3, 0.05, 0.1], [0, -0.59, 1.22], mat('#d8433f'), H, [-0.2, 0, 0]);
    }
    // face
    const F = r.face;
    for (const s of [-1, 1]) {
      const gx = [s * 0.4, sf(0.4, 0) - 0.13, -0.08],
        arm = () =>
          tube(
            [
              [s * 0.7, -0.78, -0.02, 0.02],
              [s * 1.02, -0.2, 0, 0.02],
              [s * 1.06, 0.1, 0, 0.02],
            ],
            dark,
            H
          );
      if (F === 'kacamata bulat') {
        tor(0.33, 0.025, gx, dark, H, [Math.PI / 2, 0, s * 0.3]);
        arm();
      }
      if (F === 'kacamata kotak' || F === 'kacamata hitam') {
        const e = grp(H, gx, [0, 0, s * 0.3]);
        if (F === 'kacamata hitam') box([0.64, 0.04, 0.46], [0, 0, 0], dark, e);
        else
          for (const [a, b, x, z] of [
            [0.66, 0.05, 0, 0.23],
            [0.66, 0.05, 0, -0.23],
            [0.05, 0.5, 0.31, 0],
            [0.05, 0.5, -0.31, 0],
          ])
            box([a, 0.04, b], [x, 0, z], dark, e);
        arm();
      }
      if (F === 'bintik')
        for (let q = 0; q < 3; q++)
          ball(0.025, [s * (0.5 + 0.1 * q), sf(0.5 + 0.1 * q, -0.3) - 0.0, -0.28 - 0.06 * (q % 2)], mat('#a8603f'), H);
      if (F === 'kumis')
        tube(
          [
            [0, my - 0.02, -0.42, 0.05],
            [s * 0.15, my + 0.02, -0.43, 0.06],
            [s * 0.32, my + 0.1, -0.4, 0.01],
          ],
          hair,
          H
        );
    }
    if (F.startsWith('kacamata'))
      tube(
        [
          [-0.1, -1.02, -0.02, 0.02],
          [0, -1.06, 0.02, 0.02],
          [0.1, -1.02, -0.02, 0.02],
        ],
        dark,
        H
      );
    if (F === 'monokel') {
      tor(0.34, 0.03, [0.4, sf(0.4, 0) - 0.13, -0.08], gold, H, [Math.PI / 2, 0, 0.3]);
      tube(
        [
          [0.65, -0.85, -0.3, 0.015],
          [0.85, -0.6, -0.7, 0.015],
        ],
        gold,
        H
      );
    }
    if (F === 'masker') sphere(mat('#39405a', { side: D }), (x, y, z) => z > -0.36 || y > 0.3);
    if (F === 'janggut') sphere(hair, (x, y, z) => z > -0.5 || y > 0.25, 1.07);
    if (F === 'penutup mata') {
      ball(0.32, [-0.4, sf(0.4, 0) - 0.07, -0.08], dark, H, [1, 0.3, 1.1], 2);
      tube(
        [
          [-0.7, -0.78, 0.1, 0.03],
          [0, -1, 0.45, 0.03],
          [0.85, -0.5, 0.8, 0.03],
        ],
        dark,
        H
      );
    }
    if (F === 'plester') {
      const e = grp(H, [0.5, sf(0.5, -0.35) - 0.02, -0.36], [0, 0.5, 0.5]);
      box([0.3, 0.03, 0.1], [0, 0, 0], mat('#f0d0a0'), e);
      box([0.1, 0.04, 0.1], [0, 0, 0], mat('#fff0d8'), e);
    }
    if (F === 'visor')
      box(
        [1.75, 0.06, 0.42],
        [0, -1.08, -0.06],
        (mats.vs ??= new T.MeshBasicMaterial({ color: '#5ce0e8', transparent: true, opacity: 0.5 })),
        H
      );
    // body
    add(
      cy(M ? 0.33 : 0.27, M ? 0.33 : 0.27, 0.6, 9),
      mat(new T.Color(sk).multiplyScalar(0.82).getStyle(), { emissive: sk, emissiveIntensity: 0.18 }),
      B,
      [0, 0.02, 0.86]
    );
    const [bc, sc2, ...O] = OUTFIT[r.outfit],
      cl = { 1: k1, 2: k2, w: white, d: dark, s: skin },
      has = (x) => O.includes(x),
      bm = cl[bc],
      lite = bc === 'w' ? k1 : white;
    add(
      warp(uv(12, 8), (x, y, z) => [
        x * ((M ? 0.95 : 0.82) - 0.1 * Math.max(0, -z)),
        y * (M ? 0.58 : 0.54),
        z * 1.05 - 0.4 - 0.1 * Math.abs(x) * Math.max(0, z),
      ]),
      bm,
      B
    );
    const fy = (z) => -(M ? 0.58 : 0.54) * Math.sqrt(Math.max(0.1, 1 - ((z + 0.4) / 1.05) ** 2)) - 0.03;
    const pair = (f) => [-1, 1].forEach(f);
    if (has('hood')) tor(0.44, 0.18, [0, 0.1, 0.7], bm, B, [0.25, 0, 0]);
    if (has('strings'))
      pair((s) =>
        tube(
          [
            [s * 0.14, -0.46, 0.6, 0.03],
            [s * 0.15, -0.62, 0.2, 0.03],
          ],
          k2,
          B
        )
      );
    if (has('sailor')) cone(0.68, 0.24, [0, 0, 0.5], k2, B, [0, 0, 0], 9, 0.36);
    if (has('bow')) {
      pair((s) => cone(0.2, 0.36, [s * 0.2, fy(0.4) - 0.08, 0.4], k2, B, [0, (-s * Math.PI) / 2, 0], 4));
      ball(0.1, [0, fy(0.4) - 0.14, 0.4], k2, B);
    }
    if (has('shirt')) {
      cone(0.42, 0.22, [0, 0, 0.62], lite, B, [0, 0, 0], 9, 0.3);
      box([0.34, 0.05, 0.66], [0, fy(0.25) + 0.0, 0.22], lite, B, [0.16, 0, 0]);
    }
    if (has('tie')) box([0.15, 0.06, 0.6], [0, fy(0.2) - 0.04, 0.2], k2, B, [0.15, 0, 0]);
    if (has('lapel'))
      pair((s) =>
        tube(
          [
            [s * 0.36, -0.1, 0.65, 0.07],
            [s * 0.28, -0.54, 0.35, 0.1],
            [s * 0.04, -0.66, -0.2, 0.06],
          ],
          bc === 'd' ? mat('#4a4456') : bc === 'w' ? mat('#dfe6ea') : dark,
          B
        )
      );
    if (has('collar')) pair((s) => box([0.3, 0.07, 0.16], [s * 0.18, -0.42, 0.58], lite, B, [0.5, s * 0.35, s * 0.3]));
    if (has('cross'))
      pair((s) =>
        tube(
          [
            [s * 0.42, -0.05, 0.72, 0.1],
            [s * 0.22, -0.52, 0.35, 0.12],
            [-s * 0.12, -0.66, -0.1, 0.1],
          ],
          k2,
          B
        )
      );
    if (has('obi')) box([1.45, 1.12, 0.34], [0, 0, -0.42], k2, B);
    if (has('belt')) {
      box([M ? 1.75 : 1.5, 1.14, 0.16], [0, 0, -0.36], bc === 'd' ? k2 : dark, B);
      box([0.2, 0.06, 0.2], [0, -0.6, -0.36], gold, B);
    }
    if (has('dots'))
      for (let i = 0; i < 14; i++) {
        const x = -0.55 + ((i * 37) % 12) * 0.1,
          z = -0.35 + ((i * 53) % 10) * 0.09,
          e = Math.sqrt(Math.max(0.05, 1 - (x / (M ? 0.95 : 0.82)) ** 2));
        ball(0.05, [x, fy(z) * e, z], k2, B);
      }
    if (has('ring')) tor(0.36, 0.09, [0, 0, 0.66], k2, B);
    if (has('ringbig')) tor(0.42, 0.14, [0, 0.02, 0.66], has('glow') ? dark : steel, B);
    if (has('turtle')) add(cy(0.36, 0.42, 0.34, 9), bm, B, [0, 0, 0.72]);
    if (has('stripe'))
      [0.05, -0.2].forEach((z) =>
        add(
          cy(1, 1, 0.09, 12),
          k2,
          B,
          [0, 0, z],
          [0, 0, 0],
          [
            (M ? 0.95 : 0.82) * 1.0 * Math.sqrt(1 - ((z + 0.4) / 1.05) ** 2) + 0.02,
            (M ? 0.58 : 0.54) * Math.sqrt(1 - ((z + 0.4) / 1.05) ** 2) + 0.02,
            1,
          ]
        )
      );
    if (has('buttons')) [0.3, 0.05, -0.2].forEach((z) => ball(0.05, [0, fy(z) - 0.03, z], gold, B));
    if (has('buttons2')) [0.3, 0.05, -0.2].forEach((z) => pair((s) => ball(0.05, [s * 0.2, fy(z) - 0.01, z], dark, B)));
    if (has('zip')) box([0.06, 0.05, 0.95], [0, fy(0.1) - 0.0, 0.05], steel, B, [0.08, 0, 0]);
    if (has('badge')) ball(0.14, [0.32, fy(0.2) + 0.04, 0.2], k2, B, [1, 0.4, 1]);
    if (has('pocket')) box([0.34, 0.05, 0.26], [0.32, fy(0) + 0.05, -0.02], bc === 'w' ? mat('#dfe6ea') : k2, B);
    if (has('plus')) {
      box([0.1, 0.06, 0.3], [0.3, fy(0.15) + 0.02, 0.15], mat('#d8433f'), B);
      box([0.3, 0.06, 0.1], [0.3, fy(0.15) + 0.02, 0.15], mat('#d8433f'), B);
    }
    if (has('scarf')) {
      tor(0.4, 0.16, [0, 0, 0.66], k2, B);
      tube(
        [
          [0.2, -0.4, 0.6, 0.12],
          [0.28, -0.62, 0.25, 0.14],
          [0.25, -0.66, -0.1, 0.04],
        ],
        k2,
        B
      );
    }
    if (has('apron')) {
      box([0.72, 0.1, 0.95], [0, fy(0) + 0.02, -0.15], bc === 'w' ? k1 : white, B);
      pair((s) =>
        tube(
          [
            [s * 0.3, fy(0.3), 0.3, 0.05],
            [s * 0.3, -0.1, 0.68, 0.05],
          ],
          bc === 'w' ? k1 : white,
          B
        )
      );
    }
    if (has('frill'))
      for (let q = 0; q < 9; q++) ball(0.15, [Math.cos(q * 0.698) * 0.6, Math.sin(q * 0.698) * 0.46, 0.46], white, B);
    if (has('straps')) {
      pair((s) => {
        tube(
          [
            [s * 0.34, fy(0.2), 0.15, 0.07],
            [s * 0.36, -0.1, 0.66, 0.07],
          ],
          k2,
          B
        );
        ball(0.06, [s * 0.34, fy(0.15) - 0.04, 0.15], gold, B);
      });
      box([0.8, 0.08, 0.5], [0, fy(0) + 0.0, -0.1], k2, B);
    }
    if (has('armor')) {
      pair((s) => ball(0.42, [s * 0.82, 0, 0.36], steel, B, [1, 0.9, 0.75]));
      add(cy(0.36, 0.5, 0.2, 9), steel, B, [0, 0, 0.6]);
    }
    if (has('gem')) ball(0.13, [0, fy(0.3) - 0.05, 0.32], flat(c2), B, [1, 0.5, 1]);
    if (has('cape')) add(cy(0.4, 1.02, 0.75, 9), k2, B, [0, 0.05, 0.28]);
    if (has('epaulet'))
      pair((s) => {
        box([0.42, 0.4, 0.08], [s * 0.66, 0, 0.56], gold, B, [0, s * 0.35, 0]);
        ball(0.08, [s * 0.86, 0, 0.46], gold, B);
      });
    if (has('sash'))
      tube(
        [
          [-0.6, -0.2, 0.6, 0.09],
          [0, -0.64, 0.15, 0.11],
          [0.55, -0.4, -0.4, 0.09],
        ],
        k2,
        B
      );
    if (has('panel')) {
      box([0.5, 0.08, 0.34], [0, fy(0.1), 0.1], steel, B);
      ['#f2575a', '#ffd35c', '#6fe0a0'].forEach((c, i) =>
        ball(0.05, [-0.14 + 0.14 * i, fy(0.1) - 0.06, 0.12], flat(c), B)
      );
    }
    if (has('glow')) pair((s) => box([0.06, 0.05, 0.8], [s * 0.25, fy(0) + 0.02, 0], flat(c2), B));
    const K = r.back;
    pair((s) => {
      if (K === 'sayap malaikat')
        for (let q = 0; q < 4; q++)
          tube(
            [
              [s * 0.5, 0.6, 0.2, 0.12],
              [s * (1.2 + 0.15 * q), 0.8, 1.1 - 0.45 * q, 0.24],
              [s * (2.1 - 0.12 * q), 0.8, 1.35 - 0.6 * q, 0.04],
            ],
            white,
            B
          );
      if (K === 'sayap kelelawar')
        for (let q = 0; q < 4; q++)
          tube(
            [
              [s * 0.5, 0.6, 0.2, 0.1],
              [s * 1.3, 0.8, 1.2 - 0.3 * q, 0.2],
              [s * (2.1 - 0.1 * q), 0.8, 1.2 - 0.65 * q, 0.02],
            ],
            dark,
            B
          );
      if (K === 'sayap peri')
        for (const z of [1, -0.1])
          add(
            C,
            (mats.wg ??= new T.MeshLambertMaterial({ color: '#bff0f0', transparent: true, opacity: 0.75, side: D })),
            B,
            [s * 1.35, 0.8, z],
            [0, s * (z > 0 ? -0.6 : 0.5), 0],
            [0.75, 1, z > 0 ? 0.5 : 0.35]
          );
      if (K === 'pedang') {
        const e = grp(B, [s * 0.7, 0.75, 0.8], [0, s * 0.8, 0]);
        box([0.13, 0.05, 3.0], [0, 0, 0.1], steel, e);
        box([0.42, 0.12, 0.1], [0, 0, 1], gold, e);
        box([0.12, 0.12, 0.6], [0, 0, 1.35], dark, e);
      }
      if (K === 'ransel')
        tube(
          [
            [s * 0.5, -0.1, 0.6, 0.09],
            [s * 0.52, -0.5, 0.2, 0.09],
            [s * 0.5, -0.4, -0.4, 0.08],
          ],
          mat('#b8703f'),
          B
        );
    });
    if (K === 'jubah')
      add(
        warp(uv(12, 8), (x, y, z) => [x * 1.35, y * 0.4 + 0.45, z * 1.3 - 0.4]),
        k2,
        B
      );
    if (K === 'ransel') box([1.3, 0.5, 1.1], [0, 0.75, 0.1], mat('#b8703f'), B);
    const W = has('wide'),
      arms = [-1, 1].map((s) => {
        const A = grp(root),
          a = add(new T.BufferGeometry(), cl[sc2], A),
          h = grp(A);
        ball(0.17, [0, 0, 0.1], skin, h, [1, 0.62, 1.1]);
        [
          [-0.1, 0.2],
          [-0.035, 0.25],
          [0.035, 0.24],
          [0.1, 0.18],
        ].forEach(([x, l]) =>
          tube(
            [
              [x, 0, 0.17, 0.05],
              [x * 1.2, -0.02, 0.17 + l * 0.6, 0.052],
              [x * 1.3, -0.06, 0.17 + l, 0.03],
            ],
            skin,
            h
          )
        );
        tube(
          [
            [-s * 0.1, -0.02, 0.04, 0.05],
            [-s * 0.2, -0.06, 0.13, 0.055],
            [-s * 0.23, -0.08, 0.23, 0.03],
          ],
          skin,
          h
        );
        if (sc2 !== 's') tor(0.17, 0.055, [0, 0, -0.04], sc2 === 'w' ? k1 : k2, h);
        const sl = sc2 === 's' ? ball(0.34, [s * 0.72, -0.02, 0.2], k1, A, [1, 1, 1.1]) : null;
        return { s, a, h, A };
      });
    const setArm = (i, e, w, rot) => {
      const { s, a, h } = arms[i];
      a.geometry.dispose();
      a.geometry = tubeGeo(
        [
          [s * 0.35, 0.02, 0.3, 0.18],
          [s * (M ? 0.78 : 0.68), 0, 0.28, 0.29],
          [...e, sc2 === 's' ? 0.2 : 0.25],
          [(e[0] + w[0]) / 2, (e[1] + w[1]) / 2, (e[2] + w[2]) / 2, W ? 0.3 : sc2 === 's' ? 0.17 : 0.22],
          [...w, W ? 0.32 : sc2 === 's' ? 0.14 : 0.18],
        ],
        7
      );
      h.position.set(...w);
      h.rotation.set(...rot);
    };
    function face(e, m) {
      const hp = e === 'y';
      eyes.forEach((q) => {
        q.op.visible = !hp && e !== 'x';
        q.lg.visible = q.lv && e !== 'h';
        q.hap.visible = hp;
        q.clo.visible = e === 'x';
        q.lid.visible = e === 'h';
        q.ir.position.set({ l: -0.065 * ew, r: 0.065 * ew }[e] ?? 0, 0, { d: -0.07 * eh, u: 0.06 * eh }[e] ?? 0);
      });
      mo.forEach((g, i) => (g.visible = i === m && F !== 'masker'));
    }
    return {
      root,
      HP,
      H,
      HB,
      BR,
      B,
      arms,
      setArm,
      face,
      eyeAt: [0, -0.9, -0.07],
      mouthAt: [0, -0.8, -0.62],
      browAt: [0, -0.95, 0.38],
    };
  }
  gl.setPixelRatio(1);
  gl.setSize(S, S);
  gl.shadowMap.enabled = true;
  gl.shadowMap.type = T.PCFShadowMap;
  gl.setClearColor(0, 0);
  gl.autoClear = false;
  const lights = (sc, amb = 1.7) => {
    sc.add(new T.HemisphereLight('#eaf1ff', '#e6c3ae', amb));
    const sun = new T.DirectionalLight('#fff0d8', 2.1);
    sun.position.set(-3, 4.5, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4 });
    sun.shadow.bias = -0.002;
    sun.shadow.normalBias = 0.03;
    sc.add(sun);
    const rim = new T.DirectionalLight('#ffc69a', 1.1);
    rim.position.set(4, 3, -4);
    sc.add(rim);
  };
  const sc = new T.Scene();
  lights(sc);
  const cam = new T.PerspectiveCamera(34.5, 1, 1, 30);
  cam.position.set(0, 1.95, 8.6);
  cam.rotation.x = -0.05;
  const occM = new T.MeshBasicMaterial({ colorWrite: false, side: T.DoubleSide });
  const kit = (c2) => ({
    c2,
    m: mat,
    f: flat,
    ball,
    box,
    cone,
    tor,
    tube,
    grp,
    add,
    cyl: (a, b, h, n) => new T.CylinderGeometry(a, b, h, n).rotateX(Math.PI / 2),
  });

  async function bakeRoom(n) {
    const rs = new T.Scene(),
      R0 = ROOM[n],
      r = { w: [R0[0], R0[1]], f: R0[2], sky: R0[3] },
      o = new T.Group();
    o.rotation.x = -Math.PI / 2;
    rs.add(o);
    rs.add(new T.HemisphereLight('#fff', '#c9b0a0', 1.9));
    const sun = new T.DirectionalLight('#fff0d8', 1.9);
    sun.position.set(-2, 6, 9);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6 });
    sun.shadow.bias = -0.002;
    sun.shadow.normalBias = 0.04;
    rs.add(sun);
    box([7.6, 6.4, 0.2], [0, 0, -0.1], mat(r.f), o);
    box([7.6, 0.2, 6], [0, 3.1, 2.9], mat(r.w[0]), o);
    box([0.2, 6.2, 6], [-3.35, 0.1, 2.9], mat(r.w[1]), o);
    box([7, 0.12, 0.22], [0, 2.96, 0.11], mat('#f3ead6'), o);
    box([0.2, 6.2, 6], [3.35, 0.1, 2.9], mat(r.w[1]), o);
    drawRoom(kit('#e0956a'), o, R0.slice(4));
    const c = new T.PerspectiveCamera(46, 1, 0.1, 40);
    c.position.set(0, 1.95, 4.6);
    c.rotation.x = -0.02;
    gl.setClearColor(r.sky, 1);
    gl.clear();
    gl.render(rs, c);
    gl.setClearColor(0, 0);
    const k = new OffscreenCanvas(S, S),
      g = k.getContext('2d');
    g.filter = 'blur(1.6px)';
    g.drawImage(gl.domElement, -6, -6, S + 12, S + 12);
    g.filter = 'none';
    g.globalAlpha = 0.14;
    g.fillStyle = r.sky;
    g.fillRect(0, 0, S, S);
    try {
      return await webp(k);
    } finally {
      disposeScene(rs);
    }
  }
  const lp = (a, b, t) => a.map((v, i) => (Array.isArray(v) ? lp(v, b[i], t) : v + (b[i] - v) * t)),
    ez = (t) => t * t * (3 - 2 * t);
  const mir = ([e, w, q]) => [
    [-e[0], e[1], e[2]],
    [-w[0], w[1], w[2]],
    [q[0], -q[1], -q[2]],
  ];
  const REST = [
    [1.1, -0.35, -0.25],
    [0.5, -0.95, -0.38],
    [1.35, 0, 0.9],
  ];
  const ARM = {
    talk: (t, s = Math.sin(t * 6.283)) => [
      [1.28, -0.45, -0.15],
      [1.32 + 0.1 * s, -0.95, 0.45 + 0.16 * s],
      [0.45, 0.25 + 0.3 * s, -0.2],
    ],
    type: (t, s = Math.sin(t * 6.283)) => [
      [1.15, -0.5, -0.2],
      [0.35, -1.1, -0.28 + 0.05 * s],
      [1.4, 0, 0.4],
    ],
    up: (t, s = Math.sin(t * 6.283)) => [
      [1.4, -0.2, 0.5],
      [1.5 + 0.07 * s, -0.45, 1.55],
      [0.1, 0.1 + 0.3 * s, 0],
    ],
    cheer: (t, s = Math.sin(t * 6.283)) => [
      [1.35, -0.2, 0.5],
      [1.45 + 0.05 * s, -0.4, 1.35 + 0.12 * s],
      [0, 0.25 + 0.15 * s, 0],
    ],
    chin: (t, s = Math.sin(t * 6.283)) => [
      [1.05, -0.75, -0.25],
      [0.22, -1.16, 0.4 + 0.015 * s],
      [0.45, -0.5, 0.3],
    ],
  };
  const TR = 8,
    LN = { talk: 12, type: 8, up: 10, cheer: 10, chin: 6 },
    USE = [
      ['type', 'cheer', 'chin'],
      ['talk', 'type', 'up', 'cheer'],
    ];
  const HEAD = [
      ...[-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map((y) => [y * 0.065, 0.02]),
      [0, 0.075],
      [0, 0.13],
      [0, 0.18],
    ],
    EV = ['l', 'r', 'd', 'u', 'h', 'x', 'y'],
    EW = 156,
    EH = 70,
    MW = 64,
    MH = 36,
    BW = 170,
    BH = 44;
  async function bake(r) {
    const ch = build(r),
      c2 = PAL[r.pal][3];
    sc.add(ch.root);
    const W = 2048,
      parts = [],
      tmp = new OffscreenCanvas(S, S),
      tg = tmp.getContext('2d', { willReadFrequently: true });
    let x = 0,
      y = 0,
      h = 0;
    const dk = grp(ch.root),
      lap = grp(ch.root, [0, -1.42, -0.5]),
      lid = grp(lap),
      metal = mat('#a9b6c8');
    box([1.5, 0.95, 0.06], [0, 0, 0.03], metal, lap);
    box([1.5, 0.06, 0.82], [0, -0.46, 0.42], metal, lid, [0.28, 0, 0]);
    ball(0.11, [0, -0.5, 0.5], mat(c2), lid, [1, 0.3, 1]);
    box(
      [9, 2.2, 0.3],
      [0, -1.5, -0.66],
      mat('#' + new T.Color(ROOM[r.room][2]).lerp(new T.Color('#c99a62'), 0.55).getHexString()),
      dk
    );
    const K = kit(c2);
    [
      [r.d1, -1.72, -1.1, -0.15],
      [r.d2, 1.72, -1.1, 0.15],
      [r.d3, 1.3, -1.85, 0],
    ].forEach(([k, px, py, rz]) => DESK.get(k)(grp(dk, [px, py, -0.51], [0, 0, rz]), K));
    const all = [ch.HP, ch.B, ch.arms[0].A, ch.arms[1].A, dk, lap];
    const vis = (l) => all.forEach((o) => (o.visible = l.includes(o)));
    const shot = (show, occ = []) => {
      gl.clear();
      if (occ.length) {
        vis(occ);
        sc.overrideMaterial = occM;
        gl.render(sc, cam);
        sc.overrideMaterial = null;
      }
      vis(show);
      gl.render(sc, cam);
      tg.clearRect(0, 0, S, S);
      tg.drawImage(gl.domElement, 0, 0);
    };
    const put = (R) => {
      let [bx, by, w, hh] = R || [0, 0, 0, 0];
      if (!R) {
        const d = tg.getImageData(0, 0, S, S).data;
        let a = S,
          b = S,
          c = -1,
          e = -1;
        for (let j = 0; j < S; j++)
          for (let i = 0; i < S; i++)
            if (d[(j * S + i) * 4 + 3] > 4) {
              if (i < a) a = i;
              if (i > c) c = i;
              if (j < b) b = j;
              if (j > e) e = j;
            }
        if (c < 0) return null;
        bx = Math.max(0, a - 1);
        by = Math.max(0, b - 1);
        w = Math.min(S, c + 2) - bx;
        hh = Math.min(S, e + 2) - by;
      }
      const c = new OffscreenCanvas(w, hh);
      c.getContext('2d').drawImage(tmp, bx, by, w, hh, 0, 0, w, hh);
      const o = [0, 0, w, hh, bx, by];
      parts.push([o, c]);
      return o;
    };
    const P = { heads: [], arm: [{}, {}] };
    const pr = (v) => {
        sc.updateMatrixWorld(true);
        const q = V3(v).applyMatrix4(ch.H.matrixWorld).project(cam);
        return [((q.x + 1) / 2) * S, ((1 - q.y) / 2) * S];
      },
      rc = (v, w, hh) => {
        const p = pr(v);
        return [Math.round(p[0] - w / 2), Math.round(p[1] - hh / 2), w, hh];
      };
    ch.HP.rotation.order = 'ZYX';
    ch.face('c', 0);
    shot([ch.B]);
    P.body = put();
    shot([dk]);
    P.desk = put();
    shot([lap]);
    P.lap = put();
    for (const [yaw, pitch] of HEAD) {
      ch.HP.rotation.set(pitch, 0, yaw);
      const o = {};
      ch.HB.visible = false;
      ch.BR.visible = false;
      ch.face('c', 0);
      shot([ch.HP]);
      o.f = put();
      const er = rc(ch.eyeAt, EW, EH),
        mr = rc(ch.mouthAt, MW, MH),
        br = rc(ch.browAt, BW, BH);
      o.e = {};
      for (const v of EV) {
        ch.face(v, 0);
        shot([ch.HP]);
        o.e[v] = put(er);
      }
      o.m = [0, 1, 2, 3].map((m) => {
        ch.face('c', m);
        shot([ch.HP]);
        return put(mr);
      });
      ch.BR.visible = true;
      const hid = ch.H.children.filter((c) => c !== ch.BR);
      const was = hid.map((c) => c.visible);
      hid.forEach((c) => (c.visible = false));
      shot([ch.HP]);
      hid.forEach((c, i) => (c.visible = was[i]));
      o.b = put();
      {
        const H = ch.H.children.filter((c) => c !== ch.HB),
          w2 = H.map((c) => c.visible);
        H.forEach((c) => (c.visible = false));
        ch.HB.visible = true;
        shot([ch.HP]);
        H.forEach((c, i) => (c.visible = w2[i]));
        o.k = put();
      }
      P.heads.push(o);
    }
    ch.HP.rotation.set(0.02, 0, 0);
    ch.HB.visible = ch.BR.visible = true;
    for (const i of [0, 1]) {
      const set = (p) => {
        const q = i ? p : mir(p);
        ch.setArm(i, ...q);
      };
      const A = ch.arms[i].A,
        go = (p) => {
          set(p);
          shot([A], [ch.B]);
          return put();
        };
      P.arm[i].rest = [go(REST)];
      for (const k of USE[i]) {
        P.arm[i][k + '0'] = Array.from({ length: TR }, (_, j) => go(lp(REST, ARM[k](0), ez((j + 1) / (TR + 1)))));
        P.arm[i][k] = Array.from({ length: LN[k] }, (_, j) => go(ARM[k](j / LN[k])));
      }
    }
    parts.sort((a, b) => b[0][3] - a[0][3]);
    for (const [o] of parts) {
      if (x + o[2] > W) {
        x = 0;
        y += h + 2;
        h = 0;
      }
      o[0] = x;
      o[1] = y;
      x += o[2] + 2;
      h = Math.max(h, o[3]);
    }
    const H2 = y + h,
      out = new OffscreenCanvas(W, H2),
      og = out.getContext('2d');
    parts.forEach(([o, c]) => og.drawImage(c, o[0], o[1]));
    const room = await bakeRoom(r.room);
    const sheet = await webp(out);
    const img = await createImageBitmap(sheet);
    try {
      const background = await createImageBitmap(room);
      try {
        const still = new OffscreenCanvas(256, 256);
        const ctx = still.getContext('2d');
        ctx.scale(256 / S, 256 / S);
        drawStill(ctx, P, img, background);
        return { sheet, room, still: await webp(still), layout: P };
      } finally {
        background.close();
      }
    } finally {
      img.close();
    }
  }

  try {
    return await bake(recipe);
  } finally {
    disposeScene(sc);
    Object.values(mats).forEach((material) => material.dispose());
    occM.dispose();
    gl.dispose();
    gl.forceContextLoss();
  }
}
