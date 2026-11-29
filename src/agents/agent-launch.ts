/**
 * @fileoverview Prepares a Codeman session that runs as a persistent agent, BEFORE its CLI starts.
 * Called by `POST /api/quick-start` when the body names an `agentId`.
 */

import { type AgentProfile, recordAgentSession } from './agent-store.js';

export interface AgentLaunchContext {
  mode: string;
  caseName?: string;
  workingDir: string;
}

export async function prepareAgentLaunch(
  sessionId: string,
  agent: AgentProfile,
  launch: AgentLaunchContext
): Promise<void> {
  await recordAgentSession(sessionId, {
    agentId: agent.id,
    startedAt: Date.now(),
    mode: launch.mode,
    caseName: launch.caseName,
  });
}
