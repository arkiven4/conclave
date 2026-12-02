/** @fileoverview Conclave live events: one EventSource for the page, named-event subscriptions. */

const listeners = new Map(); // name -> Set<fn>
const handlers = new Map(); // name -> the one EventSource listener for it
const random = crypto.getRandomValues(new Uint8Array(16));
random[6] = (random[6] & 0x0f) | 0x40;
random[8] = (random[8] & 0x3f) | 0x80;
const hex = Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
export const eventClientId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
const connectionListeners = new Set();

export function onEventConnection(fn) {
  connectionListeners.add(fn);
  fn(es?.readyState === EventSource.OPEN);
  return () => connectionListeners.delete(fn);
}

let es = null;
let retry = null;
let onState = () => {};

function handler(name) {
  if (!handlers.has(name))
    handlers.set(name, (e) => {
      let data;
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }
      for (const fn of listeners.get(name) ?? []) fn(data);
    });
  return handlers.get(name);
}

/** Opens the stream (reconnecting every 3 s) and reports 'live' / 'offline'. Returns a closer. */
export function connectEvents(stateFn) {
  onState = stateFn;
  const open = () => {
    es = new EventSource('api/events?clientId=' + eventClientId);
    for (const name of listeners.keys()) es.addEventListener(name, handler(name));
    es.onopen = () => {
      onState('live');
      for (const fn of connectionListeners) fn(true);
    };
    es.onerror = () => {
      onState('offline');
      for (const fn of connectionListeners) fn(false);
      es.close();
      retry = setTimeout(open, 3000);
    };
  };
  open();
  return () => {
    clearTimeout(retry);
    es && es.close();
    es = null;
  };
}

/** Calls fn with the parsed payload of each `name` event. Returns an unsubscribe. */
export function subscribe(name, fn) {
  if (!listeners.has(name)) {
    listeners.set(name, new Set());
    es && es.addEventListener(name, handler(name));
  }
  listeners.get(name).add(fn);
  return () => listeners.get(name).delete(fn);
}
