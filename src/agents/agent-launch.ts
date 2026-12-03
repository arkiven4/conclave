/**
 * @fileoverview Prepares a Conclave session that runs as a persistent agent.
 *
 * `prepareAgentLaunch` runs BEFORE the CLI starts (POST /api/quick-start with `agentId`): it records
 * the session→agent link and writes the frozen snapshot. `deliverSnapshotIfNeeded` runs after the
 * start: a CLI whose launch template reads the snapshot file needs nothing; any other CLI gets it
 * typed in as its first prompt once its composer is ready.
 */

import { getCli } from '../config/cli-registry/index.js';
import { getErrorMessage } from '../types.js';
import { isTrustDialogScreen } from '../session-trust-dialog.js';
import { type AgentProfile, recordAgentSession } from './agent-store.js';
import { buildSnapshot, firstPromptText, writeMcpConfig, writeSnapshot } from './snapshot.js';
import { skillIndex } from './skill-store.js';
import { ensureTurnEndHook } from './turn-end-hooks.js';

export interface AgentLaunchContext {
  mode: string;
  caseName?: string;
  workingDir: string;
  /** False for a remote or Docker case: its workingDir is not on this host, so no workspace file. */
  local?: boolean;
  /** True when this launch runs on a free cloud tier (restricts snapshot + knowledge access). */
  freeTier?: boolean;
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
    ...(launch.freeTier ? { freeTier: true } : {}),
    caseName: launch.caseName,
    workingDir: launch.workingDir,
  });
  const skills = await skillIndex(agent.id).catch(() => [] as string[]);
  await writeSnapshot(
    sessionId,
    await buildSnapshot({
      agent,
      caseName: launch.caseName,
      freeTier: launch.freeTier,
      extra: [{ title: 'Your skills (load one with skill_view before using it)', items: skills }],
    })
  );
  await writeMcpConfig(sessionId);
  if (launch.local !== false) await ensureTurnEndHook(launch.mode, launch.workingDir); // file-based CLIs only; false = left as found
}

/** True when the CLI's launch template takes the snapshot file (registry data, no id check). */
export function cliReadsSnapshotFile(mode: string): boolean {
  const params = getCli(mode)?.launch.params ?? {};
  return Object.values(params).some((p) => p.type === 'engine' && p.source === 'agentSnapshotFile');
}

export interface SnapshotTarget {
  getTerminalBuffer(): string;
  writeViaMux(data: string): Promise<boolean>;
  /** Rendered pane screen; null without a mux pane (then the landed check is skipped). */
  paneScreenText?(): string | null;
}

const READY_POLL_MS = 500;
const READY_MAX_POLLS = 120; // 60 s
const READY_SETTLE_MS = 1500;
const STABLE_POLLS = 6; // 3 s without new output
const LANDED_CHECK_MS = 8000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Fire-and-forget first-prompt delivery for CLIs without file delivery. Waits for the CLI's own
 * `composerReadyMark`, then sends one paste + Enter (never for a shell: refused, see below). A screen that is
 * exactly unchanged LANDED_CHECK_MS later received nothing (live: agy's one-time announcement banner
 * took the paste); then a banner is dismissed and the prompt typed once more. A screen that changed
 * at all counts as delivered, so a CLI that took the prompt is never given it twice.
 */
export function deliverSnapshotIfNeeded(
  mode: string,
  snapshot: () => Promise<string>,
  getTarget: () => SnapshotTarget | undefined,
  wait: (ms: number) => Promise<void> = sleep,
  /** A delegated task's first prompt: typed for every CLI (after the snapshot, unless the CLI read it from file). */
  task?: string
): Promise<'file' | 'typed' | 'retyped' | 'gone' | 'failed'> {
  const fromFile = cliReadsSnapshotFile(mode);
  if (fromFile && !task) return Promise.resolve('file');
  const cli = getCli(mode);
  const mark = cli?.capabilities.composerReadyMark;
  // Never type agent text into a shell: it would run as commands (quick-start refuses these too).
  if (cli?.kind !== 'agent') return Promise.resolve('failed');
  return (async () => {
    {
      // With a declared mark, wait for it; without one (codex, ...), wait for the TUI to stop
      // painting: a non-empty buffer unchanged for STABLE_POLLS polls.
      let last = '';
      let stable = 0;
      for (let i = 0; i < READY_MAX_POLLS; i++) {
        await wait(READY_POLL_MS);
        const t = getTarget();
        if (!t) return 'gone';
        const tail = t.getTerminalBuffer().slice(-4096);
        if (mark ? tail.includes(mark) : tail.length > 0 && tail === last && ++stable >= STABLE_POLLS) break;
        if (tail !== last) stable = 0;
        last = tail;
      }
    }
    await wait(READY_SETTLE_MS);
    // A trust dialog can sit over a painted composer (copilot draws its footer under it). Typing
    // into it loses the prompt and its Enter answers the dialog, so wait for the session's
    // auto-accept (or the user) to clear it.
    for (let i = 0; i < READY_MAX_POLLS && isTrustDialogScreen(getTarget()?.paneScreenText?.() ?? ''); i++) {
      await wait(READY_POLL_MS);
    }
    const t = getTarget();
    if (!t) return 'gone';
    try {
      const text = (fromFile && task ? task : firstPromptText(await snapshot(), task)).replace(/\r/g, '');
      const before = t.paneScreenText?.() ?? null;
      if (!(await t.writeViaMux(`${text}\r`))) return 'failed';
      if (before === null) return 'typed';
      await wait(LANDED_CHECK_MS);
      const again = getTarget();
      if (!again) return 'gone';
      const after = again.paneScreenText?.() ?? null;
      if (after !== before) return 'typed';
      console.warn(`[agents] first prompt did not land on ${mode}; typing it again`);
      if (/esc to dismiss/i.test(after ?? '')) {
        await again.writeViaMux('\x1b');
        await wait(1000);
      }
      return (await again.writeViaMux(`${text}\r`)) ? 'retyped' : 'failed';
    } catch (err) {
      console.warn(`[agents] snapshot delivery failed: ${getErrorMessage(err)}`);
      return 'failed';
    }
  })();
}
