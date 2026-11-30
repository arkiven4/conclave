/**
 * @fileoverview Conclave API helpers shared by the UI modules. Paths are relative to <base href>.
 * Every request sends `x-conclave-login: 1` so a 401 never opens the browser's own login dialog.
 */

export function basic(username, password) {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  return 'Basic ' + btoa(String.fromCharCode(...bytes));
}

export async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(path.replace(/^\//, ''), {
    method,
    credentials: 'same-origin',
    headers: { 'x-conclave-login': '1', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* 401/429 answer with plain text */
  }
  return { status: res.status, ok: res.ok, json };
}

export function errorText(r, fallback) {
  if (r.status === 429) return 'Too many tries. Wait a few minutes, then try again.';
  return (r.json && (r.json.error || r.json.message)) || fallback;
}
