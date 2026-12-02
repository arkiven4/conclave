/**
 * @fileoverview One-word agent names for the setup wizard. Asks randomuser.me (a first name; the request
 * carries nothing about the user), and falls back to a built-in list when offline or when the answer is not
 * a plain one-word name. The page cannot ask directly: its CSP allows `connect-src 'self'` only.
 */

const NAME_API = 'https://randomuser.me/api/?inc=name&noinfo';
const NAME_RE = /^[A-Za-z]{2,16}$/;

export const FALLBACK_NAMES = [
  'Aria',
  'Basil',
  'Cleo',
  'Dorian',
  'Ezra',
  'Freya',
  'Gideon',
  'Hazel',
  'Iris',
  'Juno',
  'Kai',
  'Luna',
  'Milo',
  'Nova',
  'Orion',
  'Piper',
  'Quinn',
  'Rhea',
  'Silas',
  'Theo',
  'Uma',
  'Vera',
  'Wren',
  'Xander',
  'Yara',
  'Zane',
];

/** Pure: the first name from a randomuser.me answer, if it is one plain word. */
export function nameFromAnswer(json: unknown): string | undefined {
  const first = (json as { results?: Array<{ name?: { first?: unknown } }> })?.results?.[0]?.name?.first;
  return typeof first === 'string' && NAME_RE.test(first) ? first[0].toUpperCase() + first.slice(1) : undefined;
}

export async function randomAgentName(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
  pick: () => number = Math.random
): Promise<{ name: string; source: 'api' | 'list' }> {
  try {
    const res = await fetchImpl(NAME_API, { redirect: 'error', signal: AbortSignal.timeout(4000) });
    const name = res.ok ? nameFromAnswer(await res.json()) : undefined;
    if (name) return { name, source: 'api' };
  } catch {
    /* offline or blocked: the list below */
  }
  return { name: FALLBACK_NAMES[Math.floor(pick() * FALLBACK_NAMES.length)], source: 'list' };
}
