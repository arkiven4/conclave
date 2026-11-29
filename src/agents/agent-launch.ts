/**
 * @fileoverview Prepares a Codeman session that runs as a persistent agent.
 *
 * `prepareAgentLaunch` runs BEFORE the CLI starts (POST /api/quick-start with `agentId`): it records
 * the session→agent link and writes the frozen snapshot. `deliverSnapshotIfNeeded` runs after the
 * start: a CLI whose launch template reads the snapshot file needs nothing; any other CLI gets it
 * typed in as its first prompt once its composer is ready.
 */

import { getCli } from '../config/cli-registry/index.js';
import { getErrorMessage } from '../types.js';
import { type AgentProfile, recordAgentSession } from './agent-store.js';
import { buildSnapshot, firstPromptText, writeMcpConfig, writeSnapshot } from './snapshot.js';
import { skillIndex } from './skill-store.js';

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
    workingDir: launch.workingDir,
  });
  const skills = await skillIndex(agent.id).catch(() => [] as string[]);
  await writeSnapshot(
    sessionId,
    await buildSnapshot({
      agent,
      caseName: launch.caseName,
      extra: [{ title: 'Your skills (load one with skill_view before using it)', items: skills }],
    })
  );
  await writeMcpConfig(sessionId);
}

/** True when the CLI's launch template takes the snapshot file (registry data, no id check). */
export function cliReadsSnapshotFile(mode: string): boolean {
  const params = getCli(mode)?.launch.params ?? {};
  return Object.values(params).some((p) => p.type === 'engine' && p.source === 'agentSnapshotFile');
}

export interface SnapshotTarget {
  getTerminalBuffer(): string;
  writeViaMux(data: string): Promise<boolean>;
}

const READY_POLL_MS = 500;
const READY_MAX_POLLS = 120; // 60 s
const READY_SETTLE_MS = 1500;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Fire-and-forget first-prompt delivery for CLIs without file delivery. Waits for the CLI's own
 * `composerReadyMark` (shell kinds are ready at once), then sends one paste + Enter.
 */
export function deliverSnapshotIfNeeded(
  mode: string,
  snapshot: () => Promise<string>,
  getTarget: () => SnapshotTarget | undefined,
  wait: (ms: number) => Promise<void> = sleep
): Promise<'file' | 'typed' | 'gone' | 'failed'> {
  if (cliReadsSnapshotFile(mode)) return Promise.resolve('file');
  const cli = getCli(mode);
  const mark = cli?.capabilities.composerReadyMark;
  return (async () => {
    if (cli?.kind !== 'shell' && mark) {
      for (let i = 0; i < READY_MAX_POLLS; i++) {
        await wait(READY_POLL_MS);
        const t = getTarget();
        if (!t) return 'gone';
        if (t.getTerminalBuffer().slice(-4096).includes(mark)) break;
      }
    }
    await wait(READY_SETTLE_MS);
    const t = getTarget();
    if (!t) return 'gone';
    try {
      const text = firstPromptText(await snapshot()).replace(/\r/g, '');
      return (await t.writeViaMux(`${text}\r`)) ? 'typed' : 'failed';
    } catch (err) {
      console.warn(`[agents] snapshot delivery failed: ${getErrorMessage(err)}`);
      return 'failed';
    }
  })();
}
