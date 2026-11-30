/** @fileoverview Conclave live events: one EventSource for the page, named-event subscriptions. */

const listeners = new Map(); // name -> Set<fn>
const handlers = new Map(); // name -> the one EventSource listener for it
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
    es = new EventSource('api/events');
    for (const name of listeners.keys()) es.addEventListener(name, handler(name));
    es.onopen = () => onState('live');
    es.onerror = () => {
      onState('offline');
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
