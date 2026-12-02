/**
 * @fileoverview Chat notifications (Mattermost parity C10): desktop notification and sound for a new message,
 * by the user's preferences (server: `notify` in /api/me/prefs), and the mention count on the favicon and the
 * tab title. `notifyReason()` is the pure rule; the rest is browser IO, started once after sign-in.
 */
import { api } from './api.js';
import { subscribe } from './events.js';
import { BASE, navigate } from './router.js';
import { NOTIFY0, notifyReason } from './chat-text.js';

export { NOTIFY0 };

let audio = null;
/** A short two-tone chime, no sound file. */
function chime() {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    for (const [f, at] of [
      [880, 0],
      [1320, 0.12],
    ]) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + at);
      g.gain.exponentialRampToValueAtTime(0.15, t + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.25);
      o.connect(g).connect(audio.destination);
      o.start(t + at);
      o.stop(t + at + 0.3);
    }
  } catch {
    /* no audio: fine */
  }
}

let icon = null;
/** Favicon with a red count (Mattermost's), and "(n)" in the tab title. */
function badge(n) {
  const link = document.querySelector('link[rel="icon"]');
  if (!link) return;
  icon ??= { href: link.href, img: Object.assign(new Image(), { src: link.href }) };
  document.title = (n > 0 ? `(${n > 99 ? '99+' : n}) ` : '') + document.title.replace(/^\(\d+\+?\) /, '');
  if (!n) return void (link.href = icon.href);
  const draw = () => {
    const c = Object.assign(document.createElement('canvas'), { width: 32, height: 32 });
    const x = c.getContext('2d');
    x.drawImage(icon.img, 0, 0, 32, 32);
    x.fillStyle = '#d24b4e';
    x.beginPath();
    x.arc(22, 10, 10, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#fff';
    x.font = 'bold 14px sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(n > 9 ? '9+' : String(n), 22, 11);
    link.href = c.toDataURL('image/png');
  };
  icon.img.complete ? draw() : icon.img.addEventListener('load', draw, { once: true });
}

let prefs = null;
let prefsAt = 0;
/** Re-read preferences (after the user changes them here; otherwise at most every 30 s). */
export function refreshNotifyPrefs() {
  prefsAt = 0;
}
async function currentPrefs() {
  if (!prefs || Date.now() - prefsAt > 30_000) {
    const r = await api('api/me/prefs');
    if (r.ok) ((prefs = r.json.data), (prefsAt = Date.now()));
  }
  return prefs;
}

/** The channel open in this tab, from the URL: { ws, channel } or null. */
function openChannel() {
  const m = /\/w\/([^/]+)\/c\/([^/?#]+)/.exec(location.pathname);
  return m ? { ws: decodeURIComponent(m[1]), channel: decodeURIComponent(m[2]) } : null;
}

/** Starts notifications for the signed-in user; returns the stop function. */
export function startNotifications(me) {
  let timer = null;
  const seen = new Set(); // a message comes again on each reaction or pin: notify once
  const counts = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => api('api/mentions').then((r) => r.ok && badge(Object.values(r.json.data).reduce((a, b) => a + b, 0))),
      1500
    );
  };
  counts();
  const off = subscribe('chat:message', async ({ workspace: ws, message: m }) => {
    counts();
    if (m.editedAt || m.deleted || m.ts < Date.now() - 60_000 || seen.has(m.id)) return; // a change, not news
    const open = openChannel();
    const here = document.hasFocus() && open?.ws === ws && open.channel === m.channel && !m.thread;
    const p = await currentPrefs();
    const why = notifyReason(m, { me, ws, prefs: p, here });
    if (!why) return;
    seen.add(m.id);
    if (seen.size > 500) seen.delete(seen.values().next().value);
    if ({ ...NOTIFY0, ...p?.notify }.sound) chime();
    if (!('Notification' in window) || Notification.permission !== 'granted' || document.hasFocus()) return;
    const where = m.channel.startsWith('dm-') ? 'Direct message' : '#' + m.channel;
    const n = new Notification(`${m.author.name} · ${where}`, {
      body: (m.text ?? '').slice(0, 200) || 'Sent a file',
      tag: m.id,
      icon: BASE + 'conclave/favicon.png',
    });
    n.onclick = () => {
      window.focus();
      navigate(
        `/w/${encodeURIComponent(ws)}/c/${encodeURIComponent(m.channel)}?m=${encodeURIComponent(m.thread ?? m.id)}`
      );
      n.close();
    };
  });
  const offRead = subscribe('chat:read', counts);
  return () => {
    clearTimeout(timer);
    off();
    offRead();
    badge(0);
  };
}
