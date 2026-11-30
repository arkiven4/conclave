/**
 * @fileoverview Conclave rename step 2 (BRAINSTORM G): request names. The login cookie is now
 * `conclave_session` and clients send `X-Conclave-*` headers; the old `codeman_session` cookie and
 * `X-Codeman-*` headers keep working for one release. `aliasConclaveRequest()` runs as the server's
 * FIRST onRequest hook (before the cookie plugin parses), so every reader keeps reading one name:
 * the cookie under the new name, the headers under the old ones.
 * shortcut: header readers still use the X-Codeman-* names; flip them when the fallback ends.
 */

export const AUTH_COOKIE_NAME = 'conclave_session';
/** Still accepted, and stripped wherever the session cookie is stripped (web-tab proxy). */
export const LEGACY_AUTH_COOKIE_NAME = 'codeman_session';
/** Headers sent by agents, hooks and members: `x-conclave-<name>` is read as `x-codeman-<name>`. */
const ALIASED_HEADERS = ['parent-session', 'agent-origin', 'hook-secret'] as const;

export function aliasConclaveRequest(headers: Record<string, string | string[] | undefined>): void {
  for (const h of ALIASED_HEADERS) {
    const value = headers[`x-conclave-${h}`];
    if (value !== undefined && headers[`x-codeman-${h}`] === undefined) headers[`x-codeman-${h}`] = value;
  }
  const raw = headers.cookie;
  const cookie = Array.isArray(raw) ? raw.join('; ') : raw;
  if (!cookie) return;
  const parts = cookie.split(';').map((p) => p.trim());
  if (parts.some((p) => p.startsWith(`${AUTH_COOKIE_NAME}=`))) return;
  const legacy = parts.find((p) => p.startsWith(`${LEGACY_AUTH_COOKIE_NAME}=`));
  if (legacy) headers.cookie = `${cookie}; ${AUTH_COOKIE_NAME}=${legacy.slice(LEGACY_AUTH_COOKIE_NAME.length + 1)}`;
}
