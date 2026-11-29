/**
 * @fileoverview AgentMeet emergency stop: one flag file, `agents/ESTOP`. While it exists no review,
 * goal step or delegation starts (checked synchronously, so a stop is immediate on the next check).
 */
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { agentsRoot } from './agent-store.js';

const flag = () => join(agentsRoot(), 'ESTOP');

export function isEstopActive(): boolean {
  return existsSync(flag()); // our own data dir: a local file, never a network mount
}

export interface EstopState {
  at: number;
  reason: string;
  /** Sessions whose respawn loop the stop paused; resumed when it is cleared. */
  paused: string[];
}

export async function readEstop(): Promise<EstopState | null> {
  try {
    const v = JSON.parse(await fs.readFile(flag(), 'utf-8')) as Partial<EstopState>;
    return {
      at: Number(v.at) || 0,
      reason: String(v.reason ?? ''),
      paused: Array.isArray(v.paused) ? v.paused.map(String) : [],
    };
  } catch {
    return isEstopActive() ? { at: 0, reason: '', paused: [] } : null; // a torn file still means STOP
  }
}

export async function setEstop(on: boolean, reason = '', paused: string[] = []): Promise<void> {
  if (on) {
    await fs.mkdir(agentsRoot(), { recursive: true });
    await fs.writeFile(flag(), JSON.stringify({ at: Date.now(), reason, paused }), { mode: 0o600 });
  } else await fs.rm(flag(), { force: true });
}
