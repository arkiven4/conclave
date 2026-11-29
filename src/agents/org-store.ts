/**
 * @fileoverview AgentMeet organization chart (BRAINSTORM.md P3 §1): who reports to whom, and who may hand
 * work to whom. Stored in `agents/_org.json`, written through the store's one serialized writer; a file that
 * does not parse is refused, never read as empty. Only the human edits it (routes refuse agent callers).
 *
 * Delegation rule (human decision 2026-11-29): an agent may hand work to its direct reports and its listed
 * peers (down and sideways), never upward and never into another manager's team. `canDelegateTo`, when set,
 * replaces that default for the node. The server enforces it; the snapshot only tells the agent.
 */
import { join } from 'node:path';
import { z } from 'zod';
import {
  AGENT_ID_PATTERN,
  AgentStoreError,
  agentsRoot,
  readJsonFile,
  serialized,
  writeFileAtomic,
} from './agent-store.js';

export const ORG_ROOT = 'human';
const idOrHuman = z.string().refine((v) => v === ORG_ROOT || AGENT_ID_PATTERN.test(v), 'Invalid agent id');
const agentId = z.string().regex(AGENT_ID_PATTERN);

export const OrgNodeSchema = z
  .object({
    reportsTo: idOrHuman.default(ORG_ROOT),
    responsibilities: z.string().max(1000).optional(),
    canDelegateTo: z.array(agentId).max(50).optional(),
    escalateTo: idOrHuman.optional(),
  })
  .strict();

export const OrgSchema = z
  .object({
    version: z.literal(1).default(1),
    nodes: z.record(agentId, OrgNodeSchema).default({}),
    peers: z
      .array(z.tuple([agentId, agentId]))
      .max(500)
      .default([]),
    /** Human decision 2026-11-29: hand-off chains at most 2 deep, at most 4 workers at once. */
    limits: z
      .object({
        maxDepth: z.number().int().min(1).max(5).default(2),
        maxConcurrentWorkers: z.number().int().min(1).max(20).default(4),
        defaultDeadlineMinutes: z.number().int().min(1).max(1440).default(60),
      })
      .strict()
      .default({ maxDepth: 2, maxConcurrentWorkers: 4, defaultDeadlineMinutes: 60 }),
  })
  .strict();

export type Org = z.infer<typeof OrgSchema>;
export type OrgNode = z.infer<typeof OrgNodeSchema>;

const orgPath = () => join(agentsRoot(), '_org.json');

/** Throws on a cycle in `reportsTo` or a node reporting to itself. */
export function assertNoCycle(org: Org): void {
  for (const start of Object.keys(org.nodes)) {
    const seen = new Set<string>();
    let cur: string | undefined = start;
    while (cur && cur !== ORG_ROOT) {
      if (seen.has(cur)) throw new AgentStoreError(`Reporting lines form a loop at "${start}"`, 'invalid');
      seen.add(cur);
      cur = org.nodes[cur]?.reportsTo;
    }
  }
}

export async function readOrg(): Promise<Org> {
  return OrgSchema.parse((await readJsonFile(orgPath())) ?? {});
}

export async function writeOrg(input: unknown): Promise<Org> {
  const org = OrgSchema.parse(input);
  assertNoCycle(org);
  return serialized(async () => {
    await writeFileAtomic(orgPath(), JSON.stringify(org, null, 2) + '\n');
    return org;
  });
}

export function reportsOf(org: Org, id: string): string[] {
  return Object.entries(org.nodes)
    .filter(([, n]) => n.reportsTo === id)
    .map(([k]) => k);
}

export function peersOf(org: Org, id: string): string[] {
  return org.peers.flatMap(([a, b]) => (a === id ? [b] : b === id ? [a] : []));
}

/** Who `from` may hand work to. */
export function delegatesOf(org: Org, from: string): string[] {
  const own = org.nodes[from]?.canDelegateTo;
  return own ?? [...new Set([...reportsOf(org, from), ...peersOf(org, from)])].filter((x) => x !== from);
}

export function canDelegate(org: Org, from: string, to: string): boolean {
  return from !== to && delegatesOf(org, from).includes(to);
}

/** The agent's view of the org, as snapshot lines (names resolved by the caller). */
export function orgSliceItems(org: Org, id: string, nameOf: (id: string) => string): string[] {
  const node = org.nodes[id];
  if (!node && reportsOf(org, id).length === 0 && peersOf(org, id).length === 0) return [];
  const n = (x: string) => (x === ORG_ROOT ? 'the user' : `${nameOf(x)} (${x})`);
  const list = (xs: string[]) => (xs.length ? xs.map(n).join(', ') : 'nobody');
  const items = [`You report to ${n(node?.reportsTo ?? ORG_ROOT)}.`];
  if (node?.responsibilities) items.push(`Your responsibilities: ${node.responsibilities}`);
  items.push(`Your direct reports: ${list(reportsOf(org, id))}.`);
  items.push(`Your peers: ${list(peersOf(org, id))}.`);
  items.push(
    `You may hand work (delegate_task tool) to: ${list(delegatesOf(org, id))}. Anyone else is refused by the server.`
  );
  items.push(`When stuck or out of scope, escalate to ${n(node?.escalateTo ?? node?.reportsTo ?? ORG_ROOT)}.`);
  return items;
}
