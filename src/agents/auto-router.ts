/**
 * @fileoverview AgentMeet auto-router (BRAINSTORM.md P3 §7b): which CLI an agent's task runs on.
 * The agent stays; only its CLI changes, so memory and skills carry over.
 */
import type { AgentProfile } from './agent-store.js';
import type { CliChoice } from './delegation.js';
import type { Task } from './task-store.js';

/** The agent's chain, or its preferred CLI alone. */
export function chainOf(agent: AgentProfile): CliChoice[] {
  return agent.cliChain?.length ? agent.cliChain : [{ cli: agent.preferredCli, model: agent.preferredModel }];
}

export async function pickCli(task: Task, agent: AgentProfile): Promise<CliChoice | { hold: string }> {
  const tried = new Set(task.triedClis ?? []);
  return chainOf(agent).find((c) => !tried.has(c.cli)) ?? { hold: 'quota: every CLI in the chain is benched' };
}
