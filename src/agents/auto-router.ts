/**
 * @fileoverview Conclave auto-router (BRAINSTORM.md P3 §7b): which CLI an agent's task runs on.
 * The agent stays; only its CLI changes, so memory and skills carry over. The chain is the agent's own
 * order (the human puts subscription first, then free, then local); a source is skipped while it is
 * benched, below its quota floor (usage monitor), or already tried for this task. A bench or a try can name
 * one model of a source (`source#model`, limit-rules.ts). Pooled free entries (free-mode.ts) take turns
 * at the front of their slots (9router's round-robin combo), so one free model's rate limit is spread.
 */
import type { AgentProfile } from './agent-store.js';
import type { CliChoice } from './delegation.js';
import type { Task } from './task-store.js';
import { readQuota, sourceBlocked, type UsageReading } from './usage-monitor.js';

/** The agent's chain, or its preferred CLI alone. */
export function chainOf(agent: AgentProfile): CliChoice[] {
  return agent.cliChain?.length ? agent.cliChain : [{ cli: agent.preferredCli, model: agent.preferredModel }];
}

export const sourceOf = (c: CliChoice) => c.endpoint ?? c.cli;

/** Pure: the entries `inPool` matches swap places among their own slots, rotated by `n`; others stay put. */
export function rotatePool<T>(chain: T[], inPool: (c: T) => boolean, n: number): T[] {
  const slots = chain.flatMap((c, i) => (inPool(c) ? [i] : []));
  if (slots.length < 2) return chain;
  const out = [...chain];
  slots.forEach((slot, k) => (out[slot] = chain[slots[(k + n) % slots.length]]));
  return out;
}

/** Why a chain entry may not run this task (free-mode.ts, sensitive-data.ts); undefined = it may. */
export type ChoiceLimit = (
  task: Task,
  agent: AgentProfile
) => Promise<((c: CliChoice) => string | undefined) | undefined>;

export function createPickCli(
  readings: () => Map<string, UsageReading>,
  now: () => number = Date.now,
  choiceLimit?: ChoiceLimit,
  /** Pooled free entries to rotate (free-mode.ts `isPooledFree`); undefined = keep the chain order. */
  pool?: () => Promise<((c: CliChoice) => boolean) | undefined>
) {
  const turns = new Map<string, number>();
  // exhausted: every entry was tried (none waits on a bench, quota or free mode), so holding cannot help.
  return async (task: Task, agent: AgentProfile): Promise<CliChoice | { hold: string; exhausted?: boolean }> => {
    const tried = new Set(task.triedClis ?? []);
    const quota = await readQuota();
    const limit = await choiceLimit?.(task, agent);
    const inPool = await pool?.();
    const turn = turns.get(agent.id) ?? 0;
    const chain = inPool ? rotatePool(chainOf(agent), inPool, turn) : chainOf(agent);
    const why: string[] = [];
    for (const c of chain) {
      const src = sourceOf(c);
      const key = c.model ? `${src}#${c.model}` : src;
      if (tried.has(src) || tried.has(key)) continue;
      const no = limit?.(c);
      if (no) {
        why.push(`${src}: ${no}`);
        continue;
      }
      const blocked =
        sourceBlocked(src, readings(), quota, now()) ??
        (key !== src ? sourceBlocked(key, readings(), quota, now()) : undefined);
      if (!blocked) {
        if (inPool?.(c)) turns.set(agent.id, turn + 1);
        return why.length ? { ...c, skipped: why.join('; ').slice(0, 400) } : c;
      }
      why.push(blocked);
    }
    if (!why.length) return { hold: 'every CLI in the chain was tried', exhausted: true };
    return { hold: `quota: ${why.join('; ')}`.slice(0, 500) };
  };
}
