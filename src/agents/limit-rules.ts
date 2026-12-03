/**
 * @fileoverview Conclave limit classifier (adapted from 9router's ERROR_RULES / checkFallbackError): what a
 * worker's screen says about the CLI it runs on, and so what the auto-router does next.
 *
 * Checked top to bottom, first match wins:
 * - `modelScoped`: one model is down (an OpenRouter free model with no provider left), the endpoint is fine:
 *   bench `<source>#<model>` only, the agent's other models on that endpoint stay usable;
 * - `requestScoped`: the task itself is what this entry refused (context too long): the next entry gets it,
 *   nothing is benched;
 * - `backoff`: a rate or quota limit with no reset time: exponential bench (BACKOFF_BASE_MS, 5 min, doubling per
 *   consecutive hit up to BACKOFF_MAX_MS), reset when a task on the source succeeds;
 * - otherwise a fixed `cooldownMs`.
 */

export interface LimitRule {
  text: string;
  backoff?: boolean;
  cooldownMs?: number;
  modelScoped?: boolean;
  requestScoped?: boolean;
}

export interface LimitVerdict {
  reason: string;
  backoff?: boolean;
  cooldownMs?: number;
  modelScoped?: boolean;
  requestScoped?: boolean;
}

const MIN = 60_000;
export const BACKOFF_BASE_MS = 5 * MIN;
export const BACKOFF_MAX_MS = 60 * MIN;
export const BACKOFF_MAX_LEVEL = 10;

export const LIMIT_RULES: LimitRule[] = [
  // One model, not the endpoint.
  { text: 'no endpoints found', cooldownMs: 15 * MIN, modelScoped: true },
  { text: 'rate-limited upstream', backoff: true, modelScoped: true },
  { text: 'model not found', cooldownMs: 30 * MIN, modelScoped: true },
  { text: 'is not a valid model', cooldownMs: 30 * MIN, modelScoped: true },
  { text: 'model is not supported', cooldownMs: 30 * MIN, modelScoped: true },
  { text: 'degraded', cooldownMs: 15 * MIN, modelScoped: true },
  // The task, not the source.
  { text: 'context length', requestScoped: true },
  { text: 'context window', requestScoped: true },
  { text: 'prompt is too long', requestScoped: true },
  { text: 'maximum context', requestScoped: true },
  // The source.
  { text: 'invalid api key', cooldownMs: 30 * MIN },
  { text: 'no credentials', cooldownMs: 30 * MIN },
  { text: 'usage limit', backoff: true },
  { text: 'rate limit', backoff: true },
  { text: 'rate_limit_exceeded', backoff: true },
  { text: 'tokens per minute', backoff: true },
  { text: 'requests per minute', backoff: true },
  { text: 'too many requests', backoff: true },
  { text: 'quota exceeded', backoff: true },
  { text: 'quota exhausted', backoff: true },
  { text: 'insufficient credit', backoff: true },
  { text: 'credit balance is too low', backoff: true },
  { text: 'out of credits', backoff: true },
  { text: 'out of requests', backoff: true },
  { text: 'limit reached', backoff: true },
  { text: "you've hit your", backoff: true },
  { text: 'try again in', backoff: true },
  { text: 'try again at', backoff: true },
  { text: 'overloaded', backoff: true },
  { text: 'at capacity', backoff: true },
];

const HTTP_429_RE = /(?:http|status|error|code)[:\s(]*429\b|\b429\b/i;

/** Pure: the first rule the screen tail matches, or null. */
export function classifyLimit(text: string): LimitVerdict | null {
  const lower = text.toLowerCase();
  for (const r of LIMIT_RULES) {
    const at = lower.indexOf(r.text);
    if (at < 0) continue;
    const { text: _t, ...rest } = r;
    return { reason: text.slice(at, at + 120).split('\n')[0], ...rest };
  }
  const m429 = HTTP_429_RE.exec(text);
  if (m429) {
    return { reason: text.slice(m429.index, m429.index + 120).split('\n')[0], backoff: true };
  }
  return null;
}

/** Pure: bench length for the n-th consecutive backoff hit (n >= 1). */
export const backoffMs = (level: number) => Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, level - 1), BACKOFF_MAX_MS);

/** Bench / tried key: the source, or one model of it. */
export const benchKey = (source: string, model: string | undefined, modelScoped?: boolean) =>
  modelScoped && model ? `${source}#${model}` : source;
