/**
 * @fileoverview Sensitive-data workspaces (BRAINSTORM X point 6): in a workspace the human marked, a
 * coding agent may only run on a model server on this computer, or on a CLI or endpoint id the human
 * listed in `allowedSources`. Checked where a CLI process starts (session.ts, quick-start) and where
 * Conclave calls a model itself (reviews, learn, respawn checks, Read My Mind).
 *
 * What an agent learns there stays there: it writes only PROJECT memory, no skills, and its past
 * sessions and tasks are not shown to sessions outside the workspace.
 *
 * Not a sandbox: an agent of another workspace runs as the same OS account and can open the folder.
 */
import fs from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { casePath } from '../config/cases-dir.js';
import { getCli } from '../config/cli-registry/index.js';
import { dataPath, getDataDir } from '../config/instance.js';
import { isMultiUserMode, userCasesDir } from '../config/multiuser.js';
import { readCustomModelHosts } from '../custom-model-hosts.js';
import { probePath } from '../utils/bounded-path-probe.js';
import { AgentStoreError } from './agent-store.js';
import type { CliChoice } from './delegation.js';
import { type FreeEndpoint, isLocalEndpoint } from './free-mode.js';
import { listWorkspaces, type Workspace } from './workspace-store.js';

/** On this computer, and not one of Ollama's `…cloud` models, which the local server forwards. */
const isLocalChoice = (c: CliChoice, endpoints: FreeEndpoint[]) =>
  !!c.endpoint && isLocalEndpoint(c.endpoint, endpoints) && !/[:-]cloud$/.test(c.model ?? '');

export function isAllowedChoice(c: CliChoice, ws: Workspace, endpoints: FreeEndpoint[]): boolean {
  if (ws.allowedSources.includes(c.endpoint ?? c.cli)) return true;
  // A member resolves endpoint ids in its own list, so "on this computer" cannot be known for it here.
  return ws.host === 'local' && isLocalChoice(c, endpoints);
}

export async function sensitiveWorkspaceForCase(caseName: string | undefined): Promise<Workspace | undefined> {
  if (!caseName) return undefined;
  return (await listWorkspaces()).find((w) => w.sensitive && w.caseName === caseName);
}

async function real(path: string): Promise<string> {
  const abs = resolve(path);
  return (await probePath(abs, { pastCap: true })) === 'present' ? fs.realpath(abs).catch(() => abs) : abs;
}

/** Every sensitive workspace whose folders hold `dir` (the main folder, its worktrees, the extra folders). */
async function sensitiveWorkspacesAt(dir: string, owner?: string, around = false): Promise<Workspace[]> {
  const marked = (await listWorkspaces()).filter((w) => w.sensitive);
  if (!marked.length) return [];
  const raw = await fs.readFile(dataPath('linked-cases.json'), 'utf-8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return '{}';
    throw err;
  });
  const linked = JSON.parse(raw) as Record<string, string>;
  const here = [resolve(dir), await real(dir)];
  const hit: Workspace[] = [];
  for (const ws of marked) {
    const roots = [
      linked[ws.caseName],
      casePath(ws.caseName),
      ...(isMultiUserMode() && owner ? [join(userCasesDir(owner), ws.caseName)] : []),
      ...ws.folders.map((f) => f.path),
    ].filter((p): p is string => !!p);
    for (const root of roots) {
      const spellings = [resolve(root), await real(root)];
      const inside = (a: string, b: string) => a === b || a.startsWith(b + sep);
      if (here.some((h) => spellings.some((r) => inside(h, r) || (around && inside(r, h))))) {
        hit.push(ws);
        break;
      }
    }
  }
  return hit;
}

/** True when reading `dir` (or this case's sessions) would read a sensitive workspace's data. */
export const touchesSensitive = async (dir: string, caseName?: string): Promise<boolean> =>
  (await sensitiveWorkspacesAt(dir, undefined, true)).length > 0 || !!(await sensitiveWorkspaceForCase(caseName));

const refusal = (ws: Workspace, c: CliChoice) =>
  `"${ws.name}" holds sensitive data: ${c.endpoint ?? c.cli} is not allowed there. Use a model on this computer, or allow it in the workspace settings.`;

/** Why a CLI may not start in `dir` or for this case, or undefined. Throws when the marks cannot be read. */
export async function sensitiveLaunchRefusal(
  c: CliChoice,
  where: { dir?: string; caseName?: string; owner?: string }
): Promise<string | undefined> {
  if (getCli(c.cli)?.kind !== 'agent') return undefined; // a plain shell runs no model
  const found = where.dir ? await sensitiveWorkspacesAt(where.dir, where.owner) : [];
  const byCase = await sensitiveWorkspaceForCase(where.caseName);
  if (byCase) found.push(byCase);
  if (!found.length) return undefined;
  const endpoints = await readCustomModelHosts(getDataDir());
  const no = found.find((ws) => !isAllowedChoice(c, ws, endpoints));
  return no && refusal(no, c);
}

export const noAllowedOptionMessage = (agentName: string, ws: Workspace) =>
  `"${ws.name}" holds sensitive data and ${agentName} has no allowed model. Add a model on this computer to its CLI list, or allow one of its sources in the workspace settings.`;

/** An agent working in a sensitive workspace may write only that workspace's own (project) memory. */
export async function assertStaysHere(caseName: string | undefined, what: string): Promise<void> {
  const ws = await sensitiveWorkspaceForCase(caseName);
  if (ws)
    throw new AgentStoreError(
      `"${ws.name}" holds sensitive data: ${what} would leave this workspace. Use project memory.`,
      'forbidden'
    );
}

/** Keeps rows of a sensitive workspace for callers inside that same workspace. */
export async function withoutSensitive<T extends { caseName?: string }>(
  rows: T[],
  callerCase: string | undefined
): Promise<T[]> {
  const marked = new Set((await listWorkspaces()).filter((w) => w.sensitive).map((w) => w.caseName));
  return rows.filter((r) => !r.caseName || r.caseName === callerCase || !marked.has(r.caseName));
}
