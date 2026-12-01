/**
 * @fileoverview Conclave usage monitor (BRAINSTORM.md P3 §7b, human decision 2026-11-29): reads every
 * quota source every 10 minutes, so the auto-router knows what is left BEFORE a limit is hit, and benches
 * a source when a worker hits one anyway.
 *
 * A source is a CLI id (subscription CLIs) or a custom-endpoint id (OpenRouter free models, a local model).
 * Readers:
 * - claude / codex / copilot: Conclave's own plan-usage feed (statusline, rateLimits poll, Copilot quota);
 * - antigravity / cursor (no API): a short probe session typing `/usage`, its screen parsed for "N% used|left";
 * - an OpenRouter endpoint: GET https://openrouter.ai/api/v1/key (`free_model_daily_requests`), with the
 *   endpoint's own key, sent only to openrouter.ai;
 * - any other endpoint: reachable or not (a local model has no quota, only uptime).
 * Config and bench live in `agents/_quota.json`: `{ minRemainingPct, sources: { id: { minRemainingPct } },
 * bench: { id: { until, reason } } }`.
 */
import { join } from 'node:path';
import { z } from 'zod';
import { agentsRoot, readJsonFile, serialized, writeFileAtomic } from './agent-store.js';

export type UsageTier = 'subscription' | 'free' | 'local';

export interface UsageReading {
  source: string;
  label: string;
  tier: UsageTier;
  /** 0-100; undefined = not known (the router then lets it run). */
  remainingPct?: number;
  resetsAt?: number;
  note?: string;
  at: number;
  benchedUntil?: number;
}

const QuotaSchema = z
  .object({
    minRemainingPct: z.number().min(0).max(100).default(10),
    sources: z.record(z.string(), z.object({ minRemainingPct: z.number().min(0).max(100) }).strict()).default({}),
    bench: z.record(z.string(), z.object({ until: z.number(), reason: z.string().max(300) }).strict()).default({}),
  })
  .strict();
export type QuotaConfig = z.infer<typeof QuotaSchema>;

const quotaPath = () => join(agentsRoot(), '_quota.json');

export async function readQuota(): Promise<QuotaConfig> {
  return QuotaSchema.parse((await readJsonFile(quotaPath())) ?? {});
}

/** Benches a source until `until` (its reset, when known). */
export function benchSource(source: string, until: number, reason: string): Promise<QuotaConfig> {
  return serialized(async () => {
    const q = QuotaSchema.parse((await readJsonFile(quotaPath())) ?? {});
    q.bench[source] = { until, reason: reason.slice(0, 300) };
    await writeFileAtomic(quotaPath(), JSON.stringify(q, null, 2) + '\n');
    return q;
  });
}

interface Window {
  usedPercentage?: number;
  resetAt?: number;
}
type PlanPart = { fiveHour?: Window; sevenDay?: Window; monthly?: Window } | null | undefined;

/** The tightest window of one plan-usage part. */
function fromWindows(part: PlanPart): Pick<UsageReading, 'remainingPct' | 'resetsAt'> | undefined {
  const ws = [part?.fiveHour, part?.sevenDay, part?.monthly].filter(
    (w): w is Window => typeof w?.usedPercentage === 'number'
  );
  if (!ws.length) return undefined;
  const tight = ws.reduce((a, b) => (b.usedPercentage! > a.usedPercentage! ? b : a));
  return { remainingPct: Math.max(0, 100 - tight.usedPercentage!), resetsAt: tight.resetAt };
}

/** Pure: readings from Conclave's plan-usage snapshot (claude top level, `codex`, `copilot`). */
export function readingsFromPlanUsage(latest: Record<string, unknown> | null, now: number): UsageReading[] {
  if (!latest) return [];
  const out: UsageReading[] = [];
  const add = (source: string, label: string, part: PlanPart) => {
    const r = fromWindows(part);
    if (r) out.push({ source, label, tier: 'subscription', ...r, at: now });
  };
  add('claude', 'Claude', latest as PlanPart);
  add('codex', 'Codex', latest.codex as PlanPart);
  add('copilot', 'GitHub Copilot', latest.copilot as PlanPart);
  return out;
}

/**
 * Pure: the tightest "N% used" / "N% left|remaining" figure on a `/usage` screen.
 * shortcut: matches the two phrasings only, measured formats may need a per-CLI pattern; revisit on the live check.
 */
export function parseUsageScreen(text: string): number | undefined {
  let best: number | undefined;
  for (const m of text.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%\s*(used|left|remaining)/gi)) {
    const n = Number(m[1]);
    if (n > 100) continue;
    const left = m[2].toLowerCase() === 'used' ? 100 - n : n;
    best = best === undefined ? left : Math.min(best, left);
  }
  // agy 1.5.20: `Weekly Limit Remaining` with the percent after a bar on the next line.
  // shortcut: the lowest of every model group, not the group the agent runs on; read the group when one gets tight.
  for (const m of text.matchAll(/Remaining\s*\n\s*\[[^\]\n]*\]\s*(\d{1,3}(?:\.\d+)?)\s*%/gi)) {
    const n = Number(m[1]);
    if (n <= 100) best = best === undefined ? n : Math.min(best, n);
  }
  return best;
}

/** Pure: OpenRouter `GET /api/v1/key` → remaining free-model requests today. */
export function parseOpenRouterKey(json: unknown): Pick<UsageReading, 'remainingPct' | 'note'> {
  const d = (json as { data?: { free_model_daily_requests?: { used?: number; limit?: number; remaining?: number } } })
    ?.data?.free_model_daily_requests;
  if (!d || typeof d.limit !== 'number' || d.limit <= 0) return { note: 'no free-request counter in the key answer' };
  const remaining = typeof d.remaining === 'number' ? d.remaining : d.limit - (d.used ?? 0);
  return {
    remainingPct: Math.max(0, Math.min(100, (remaining / d.limit) * 100)),
    note: `${remaining}/${d.limit} free requests today`,
  };
}

/** Pure: is a source usable now? Returns the reason when not. */
export function sourceBlocked(
  source: string,
  readings: Map<string, UsageReading>,
  quota: QuotaConfig,
  now: number
): string | undefined {
  const b = quota.bench[source];
  if (b && b.until > now) return `${source} benched until ${new Date(b.until).toISOString()}: ${b.reason}`;
  const r = readings.get(source);
  const min = quota.sources[source]?.minRemainingPct ?? quota.minRemainingPct;
  if (r?.remainingPct !== undefined && r.remainingPct < min)
    return `${source} has ${Math.round(r.remainingPct)}% left (floor ${min}%)`;
  return undefined;
}

/** Text a CLI prints when it hit its plan limit (screen of a worker). Generic on purpose: any CLI. */
export const LIMIT_HIT_RE =
  /(usage limit|rate limit(ed)?|quota (exceeded|exhausted)|out of (credits|requests)|limit reached|you've hit your|try again (at|in) )/i;

export interface EndpointInfo {
  id: string;
  label: string;
  baseUrl: string;
  apiKey?: string;
}

export interface UsageMonitorDeps {
  planUsage(): Record<string, unknown> | null;
  endpoints(): Promise<EndpointInfo[]>;
  /** CLIs some agent may run (preferredCli + cliChain): only these are probed. */
  clisInUse(): Promise<string[]>;
  /** Starts the CLI, types `/usage`, returns the screen (null = could not). */
  probeUsageScreen(cli: string): Promise<string | null>;
  fetch: typeof fetch;
  onChange(readings: UsageReading[]): void;
  now?: () => number;
}

/** CLIs read through a `/usage` probe session (no API). */
export const PROBED_CLIS: Record<string, string> = { antigravity: 'Antigravity', cursor: 'Cursor Agent' };

const isOpenRouter = (url: string) => {
  try {
    return new URL(url).hostname === 'openrouter.ai';
  } catch {
    return false;
  }
};

export function createUsageMonitor(deps: UsageMonitorDeps) {
  let readings = new Map<string, UsageReading>();
  let running: Promise<UsageReading[]> | undefined;
  const now = () => (deps.now ?? Date.now)();

  async function endpointReading(e: EndpointInfo, t: number): Promise<UsageReading> {
    const signal = AbortSignal.timeout(10_000);
    if (isOpenRouter(e.baseUrl)) {
      try {
        const res = await deps.fetch('https://openrouter.ai/api/v1/key', {
          headers: e.apiKey ? { authorization: `Bearer ${e.apiKey}` } : {},
          redirect: 'error',
          signal,
        });
        if (!res.ok) return { source: e.id, label: e.label, tier: 'free', note: `key check HTTP ${res.status}`, at: t };
        return { source: e.id, label: e.label, tier: 'free', ...parseOpenRouterKey(await res.json()), at: t };
      } catch {
        return { source: e.id, label: e.label, tier: 'free', note: 'key check failed', at: t };
      }
    }
    try {
      const res = await deps.fetch(new URL('/v1/models', e.baseUrl), { redirect: 'error', signal });
      return {
        source: e.id,
        label: e.label,
        tier: 'local',
        remainingPct: res.ok ? 100 : 0,
        note: res.ok ? 'up' : `HTTP ${res.status}`,
        at: t,
      };
    } catch {
      return { source: e.id, label: e.label, tier: 'local', remainingPct: 0, note: 'not reachable', at: t };
    }
  }

  async function refreshOnce(): Promise<UsageReading[]> {
    const t = now();
    const next = new Map<string, UsageReading>();
    for (const r of readingsFromPlanUsage(deps.planUsage(), t)) next.set(r.source, r);
    for (const e of await deps.endpoints().catch(() => [])) next.set(e.id, await endpointReading(e, t));
    const inUse = new Set(await deps.clisInUse().catch(() => []));
    for (const [cli, label] of Object.entries(PROBED_CLIS)) {
      if (!inUse.has(cli)) continue;
      const screen = await deps.probeUsageScreen(cli).catch(() => null);
      const pct = screen ? parseUsageScreen(screen) : undefined;
      next.set(cli, {
        source: cli,
        label,
        tier: 'subscription',
        remainingPct: pct,
        note: screen === null ? 'probe failed' : pct === undefined ? 'could not read /usage' : undefined,
        at: t,
      });
    }
    // A source read before but not this time (a CLI not probed now) keeps its last reading.
    for (const [k, v] of readings) if (!next.has(k)) next.set(k, v);
    const quota = await readQuota().catch(() => undefined);
    for (const [k, v] of next) {
      const b = quota?.bench[k];
      next.set(k, { ...v, benchedUntil: b && b.until > t ? b.until : undefined });
    }
    readings = next;
    const list = [...next.values()];
    deps.onChange(list);
    return list;
  }

  return {
    readings: () => readings,
    list: () => [...readings.values()],
    refresh(): Promise<UsageReading[]> {
      running ??= refreshOnce().finally(() => (running = undefined));
      return running;
    },
  };
}
export type UsageMonitor = ReturnType<typeof createUsageMonitor>;
