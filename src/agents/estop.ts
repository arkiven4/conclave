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

export async function setEstop(on: boolean, reason = ''): Promise<void> {
  if (on) {
    await fs.mkdir(agentsRoot(), { recursive: true });
    await fs.writeFile(flag(), JSON.stringify({ at: Date.now(), reason }), { mode: 0o600 });
  } else await fs.rm(flag(), { force: true });
}
