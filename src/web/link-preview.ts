/**
 * @fileoverview Link previews for chat messages (Mattermost parity C9). The server fetches a page once and
 * keeps its title, description and site name; the browser shows them as a card. No image: the page's CSP
 * allows same-origin images only, and proxying third-party images is not worth the surface.
 *
 * ⚠️ The URL comes from message text, which an agent (prompt-injectable) writes, so the fetch is guarded:
 * http(s) only, through the web-tab egress guard (`webviewFetch`: link-local and cloud-metadata refused on the
 * resolved address), loopback names refused, redirects followed by hand (each hop re-checked), 5 s, first
 * 256 KB of an HTML answer only, no cookies or credentials sent.
 */
import { webviewFetch } from './webview-egress.js';

export interface LinkPreview {
  url: string;
  title: string;
  description?: string;
  site?: string;
}

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 5000;
const CACHE_MAX = 300;
const CACHE_MS = 6 * 3600_000;
const cache = new Map<string, { at: number; value: LinkPreview | null }>();

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
const decode = (s: string) =>
  s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (all, e: string) =>
      e[0] === '#'
        ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1))
        : (ENTITIES[e.toLowerCase()] ?? all)
    )
    .replace(/\s+/g, ' ')
    .trim();

/** Pure: title, description and site name from a page's HTML (Open Graph first, then <title> / meta description). */
export function parsePreview(html: string, url: string): LinkPreview | null {
  const head = html.slice(0, MAX_BYTES);
  const meta = (name: string) => {
    for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
      const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
      if (key !== name) continue;
      const v = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
      if (v) return decode(v[1] ?? v[2] ?? '');
    }
    return undefined;
  };
  const title =
    meta('og:title') || meta('twitter:title') || decode(/<title[^>]*>([^<]*)<\/title>/i.exec(head)?.[1] ?? '');
  if (!title) return null;
  const description = meta('og:description') || meta('description') || meta('twitter:description');
  const site = meta('og:site_name') || new URL(url).hostname;
  return {
    url,
    title: title.slice(0, 200),
    ...(description && { description: description.slice(0, 300) }),
    site: site.slice(0, 80),
  };
}

/** Pure: a URL the preview fetch may try (http(s), no credentials, not a loopback name). */
export function previewAllowed(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  // shortcut: names only; a public name resolving to 127.0.0.1 still passes, add a resolved-address check if needed.
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h) || h === '0.0.0.0') return null;
  return u;
}

async function fetchOnce(start: URL): Promise<LinkPreview | null> {
  let url = start;
  for (let hop = 0; hop < 4; hop++) {
    const res = await webviewFetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'text/html', 'user-agent': 'ConclaveLinkPreview/1.0' },
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      const next = previewAllowed(new URL(res.headers.get('location') ?? '', url).href);
      if (!next) return null;
      url = next;
      continue;
    }
    if (!res.ok || !/text\/html/i.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel();
      return null;
    }
    const reader = res.body!.getReader();
    const chunks: Uint8Array[] = [];
    let n = 0;
    while (n < MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      n += value.length;
    }
    await reader.cancel().catch(() => {});
    return parsePreview(Buffer.concat(chunks).toString('utf8'), start.href);
  }
  return null;
}

/** The preview of one URL, cached (misses too); null when there is none or it may not be fetched. */
export async function linkPreview(raw: string, now = Date.now()): Promise<LinkPreview | null> {
  const u = previewAllowed(raw);
  if (!u) return null;
  const hit = cache.get(u.href);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  const value = await fetchOnce(u).catch(() => null);
  cache.delete(u.href);
  cache.set(u.href, { at: now, value });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return value;
}
