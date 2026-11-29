/**
 * @fileoverview AgentMeet auto-router (BRAINSTORM.md P3 §7b): which CLI an agent's task runs on.
 * The agent stays; only its CLI changes, so memory and skills carry over. The chain is the agent's own
 * order (the human puts subscription first, then free, then local); a source is skipped while it is
 * benched, below its quota floor (usage monitor), or already tried for this task.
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

export function createPickCli(readings: () => Map<string, UsageReading>, now: () => number = Date.now) {
  return async (task: Task, agent: AgentProfile): Promise<CliChoice | { hold: string }> => {
    const tried = new Set(task.triedClis ?? []);
    const quota = await readQuota();
    const why: string[] = [];
    for (const c of chainOf(agent)) {
      if (tried.has(sourceOf(c))) continue;
      const blocked = sourceBlocked(sourceOf(c), readings(), quota, now());
      if (!blocked) return why.length ? { ...c, skipped: why.join('; ').slice(0, 400) } : c;
      why.push(blocked);
    }
    return { hold: `quota: ${why.length ? why.join('; ') : 'every CLI in the chain was tried'}`.slice(0, 500) };
  };
}
