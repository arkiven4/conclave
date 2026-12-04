/**
 * @fileoverview Conclave workspaces (BRAINSTORM K, L step 3, M): one row each in conclave.db, one
 * serialized writer (the agent store's queue).
 *
 * A workspace lives on one computer (`host`), has a main folder (a case: sessions start there) plus
 * extra folders marked read-only or editable, a lead agent, its agents, and its own org chart. The
 * human sits above every lead. A session whose case is a workspace's main folder uses that
 * workspace's org; everything else keeps the global org (`orgForCase`), so nothing that
 * existed before workspaces changes behaviour.
 *
 * Deleting a workspace removes its record and logo, keeping its folders, agents and case.
 */

import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { getDataDir } from '../config/instance.js';
import { isHubOnlyMode } from '../config/multiuser.js';
import { readCustomModelHosts } from '../custom-model-hosts.js';
import {
  AGENT_ID_PATTERN,
  AgentStoreError,
  getAgent,
  serialized,
  slugifyAgentId,
  writeFileAtomic,
} from './agent-store.js';
import { db } from './conclave-db.js';
import { isFreeTierAgent } from './free-mode.js';
import { assertNoCycle, ORG_ROOT, OrgSchema, readOrg, type Org } from './org-store.js';
import {
  type WorkspaceLogo,
  WorkspaceLogoSchema,
  WorkspaceLogoInputSchema,
  prepareWorkspaceLogo,
  workspaceLogoPath,
} from './workspace-logo.js';

export const WORKSPACE_ID_PATTERN = AGENT_ID_PATTERN;
const CASE_NAME = /^[a-zA-Z0-9_-]+$/;

export const WorkspaceFolderSchema = z
  .object({
    path: z
      .string()
      .min(2)
      .max(4096)
      .refine((p) => p.startsWith('/') && !p.includes('\0') && !p.split('/').includes('..'), 'Absolute path only'),
    /** A request to the CLI, enforced only where the CLI has a deny rule (BRAINSTORM K4). */
    access: z.enum(['read', 'edit']).default('read'),
  })
  .strict();

const agentId = z.string().regex(AGENT_ID_PATTERN);

/** Channel ids: lowercase slug; `dm-` is reserved for direct messages (implied by the agents). */
export const CHANNEL_ID_PATTERN = /^(?!dm-)[a-z0-9][a-z0-9-]{0,39}$/;
export const ChannelSchema = z
  .object({
    id: z.string().regex(CHANNEL_ID_PATTERN),
    topic: z.string().max(200).default(''),
    /** Display name (rename): the id stays, so links, mentions and history keep working. */
    name: z.string().trim().min(1).max(60).optional(),
    /** Archived: read-only, out of the sidebar, listed in Browse channels. */
    archived: z.boolean().optional(),
  })
  .strict();
export const DEFAULT_CHANNELS = [
  { id: 'general', topic: 'Anything about this workspace' },
  { id: 'tasks', topic: 'Work handed between agents' },
];

export const WorkspaceSchema = z
  .object({
    id: z.string().regex(WORKSPACE_ID_PATTERN),
    name: z.string().trim().min(1).max(60),
    description: z.string().max(500).default(''),
    logo: WorkspaceLogoSchema.default({ kind: 'initials' }),
    /** The one computer the workspace and all its agents live on (K5). */
    host: z
      .string()
      .regex(/^(local|mb-[a-z0-9]{8})$/)
      .default('local'),
    /** The main folder, as a case name. */
    caseName: z.string().regex(CASE_NAME),
    folders: z.array(WorkspaceFolderSchema).max(20).default([]),
    channels: z
      .array(ChannelSchema)
      .max(100)
      .default(() => DEFAULT_CHANNELS.map((c) => ({ ...c }))),
    lead: agentId.optional(),
    agents: z.array(agentId).max(50).default([]),
    /** Free mode (free-mode.ts): every agent but the lead runs only on $0 options. */
    freeMode: z.boolean().default(false),
    /** CLI or endpoint ids the human says cost nothing (a CLI on a free plan). */
    freeSources: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/))
      .max(50)
      .default([]),
    /** Sensitive data (sensitive-data.ts): only models on this computer, or `allowedSources`, run here. */
    sensitive: z.boolean().default(false),
    /** Refuse all free cloud tiers (OpenRouter, Groq, Gemini, NVIDIA, OpenCode Zen -free) here. */
    noFreeCloudTiers: z.boolean().default(false),
    /** CLI or endpoint ids the human allows to see this workspace's data. */
    allowedSources: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/))
      .max(50)
      .default([]),
    org: OrgSchema.default(() => OrgSchema.parse({})),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const WorkspaceCreateSchema = WorkspaceSchema.omit({ id: true, createdAt: true, updatedAt: true, org: true })
  .extend({ id: z.string().regex(WORKSPACE_ID_PATTERN).optional(), logo: WorkspaceLogoInputSchema.optional() })
  .strict();
/** `lead: null` clears the lead (JSON has no undefined). */
export const WorkspaceUpdateSchema = WorkspaceSchema.omit({ id: true, createdAt: true, updatedAt: true, logo: true })
  .partial()
  .extend({ lead: agentId.nullable().optional() })
  .strict();

/** Every workspace, oldest first. */
async function readAll(): Promise<Workspace[]> {
  return (
    db().prepare('SELECT doc FROM workspaces ORDER BY created_at ASC, id ASC').all() as Array<{ doc: string }>
  ).map((r) => {
    const ws = JSON.parse(r.doc) as Workspace;
    return { ...ws, logo: ws.logo ?? { kind: 'initials' } };
  });
}

const save = (ws: Workspace) => {
  db()
    .prepare(
      `INSERT OR REPLACE INTO workspaces
        (id, name, case_name, host, lead_agent, sensitive, created_at, updated_at, doc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      ws.id,
      ws.name,
      ws.caseName,
      ws.host ?? 'local',
      ws.lead ?? null,
      ws.sensitive ? 1 : 0,
      ws.createdAt,
      ws.updatedAt,
      JSON.stringify(ws)
    );
};

async function removeLogoFile(id: string, logo: WorkspaceLogo): Promise<void> {
  if (logo.kind === 'image') await fs.rm(workspaceLogoPath(id, logo.hash), { force: true }).catch(() => {});
}

async function saveWithLogo(ws: Workspace, bytes: Buffer | undefined, previous?: WorkspaceLogo) {
  const logo = ws.logo;
  const sameFile = logo.kind === 'image' && previous?.kind === 'image' && logo.hash === previous.hash;
  if (logo.kind === 'image' && bytes) await writeFileAtomic(workspaceLogoPath(ws.id, logo.hash), bytes);
  try {
    save(ws);
  } catch (err) {
    if (!sameFile) await removeLogoFile(ws.id, logo);
    throw err;
  }
  if (previous && !sameFile) await removeLogoFile(ws.id, previous);
}

/**
 * Lead in the agent list; org nodes only for members; reporting lines end at the human or a member.
 * Called on every write.
 */
export function assertConsistent(ws: Workspace): void {
  const ids = ws.channels.map((c) => c.id);
  if (new Set(ids).size !== ids.length) throw new AgentStoreError('Two channels share a name', 'invalid');
  for (const must of ['general', 'tasks'])
    if (!ids.includes(must)) throw new AgentStoreError(`#${must} cannot be removed`, 'invalid');
  const members = new Set(ws.agents);
  if (ws.lead && !members.has(ws.lead)) throw new AgentStoreError('The lead must be one of the agents', 'invalid');
  for (const [id, node] of Object.entries(ws.org.nodes)) {
    if (!members.has(id)) throw new AgentStoreError(`"${id}" is in the org but not in the workspace`, 'invalid');
    for (const ref of [node.reportsTo, node.escalateTo, ...(node.canDelegateTo ?? [])]) {
      if (ref && ref !== ORG_ROOT && !members.has(ref))
        throw new AgentStoreError(`"${id}" points at "${ref}", who is not in the workspace`, 'invalid');
    }
  }
  for (const [a, b] of ws.org.peers) {
    if (!members.has(a) || !members.has(b)) throw new AgentStoreError('Peers must be workspace agents', 'invalid');
  }
  assertNoCycle(ws.org);
}

/** Default org: the lead reports to the human, every other agent to the lead. */
export function defaultOrg(lead: string | undefined, agents: string[]): Org {
  const nodes: Org['nodes'] = {};
  for (const id of agents) {
    // No explicit canDelegateTo: the lead may hand work to whoever reports to it, so agents
    // added later are covered too.
    nodes[id] = { reportsTo: id === lead ? ORG_ROOT : (lead ?? ORG_ROOT) };
  }
  return OrgSchema.parse({ nodes });
}

async function assertAgentsExist(ids: string[]): Promise<void> {
  for (const id of ids) if (!(await getAgent(id))) throw new AgentStoreError(`Agent "${id}" not found`, 'not_found');
}

export async function listWorkspaces(): Promise<Workspace[]> {
  return readAll();
}

export async function getWorkspace(id: string): Promise<Workspace | undefined> {
  const row = db().prepare('SELECT doc FROM workspaces WHERE id = ?').get(id);
  if (!row) return undefined;
  const ws = JSON.parse(row.doc as string) as Workspace;
  return { ...ws, logo: ws.logo ?? { kind: 'initials' } };
}

/** A session finds its workspace by main folder, so two workspaces may not share one. */
function assertFolderFree(list: Workspace[], ws: Workspace): void {
  const other = list.find((w) => w.id !== ws.id && w.caseName === ws.caseName);
  if (other) throw new AgentStoreError(`Workspace "${other.name}" already uses that main folder`, 'conflict');
}

async function assertLeadNotFreeTier(leadId: string | undefined): Promise<void> {
  if (!leadId) return;
  const lead = await getAgent(leadId);
  if (!lead) return;
  const endpoints = await readCustomModelHosts(getDataDir()).catch(() => []);
  if (isFreeTierAgent(lead, endpoints)) {
    throw new AgentStoreError(`"${lead.name}" runs on free cloud tiers and cannot be the workspace lead`, 'invalid');
  }
}

export async function createWorkspace(input: unknown, now = Date.now()): Promise<Workspace> {
  const body = WorkspaceCreateSchema.parse(input);
  if (isHubOnlyMode() && body.host === 'local') {
    throw new AgentStoreError(
      'Local workspaces are disabled in Hub-only mode (CONCLAVE_HUB_ONLY=1). Select a Member computer instead.',
      'invalid'
    );
  }
  const { logo, bytes } = prepareWorkspaceLogo(body.logo ?? { kind: 'initials' });
  return serialized(async () => {
    const list = await readAll();
    const base = body.id ?? slugifyAgentId(body.name);
    let id = base;
    for (let n = 2; list.some((w) => w.id === id); n++) {
      if (body.id) throw new AgentStoreError(`Workspace "${base}" already exists`, 'conflict');
      id = `${base.slice(0, 36)}-${n}`;
    }
    const agents = [...new Set(body.lead ? [body.lead, ...body.agents] : body.agents)];
    const ws = WorkspaceSchema.parse({
      ...body,
      logo,
      id,
      agents,
      org: defaultOrg(body.lead, agents),
      createdAt: now,
      updatedAt: now,
    });
    assertConsistent(ws);
    assertFolderFree(list, ws);
    await assertAgentsExist(ws.agents);
    await assertLeadNotFreeTier(ws.lead);
    await saveWithLogo(ws, bytes);
    return ws;
  });
}

export async function updateWorkspace(id: string, patch: unknown, now = Date.now()): Promise<Workspace> {
  // Zod's .partial() still fills .default()s, which would reset every field the caller left out.
  const parsed = WorkspaceUpdateSchema.parse(patch);
  const sent = new Set(Object.keys(patch as object));
  const body = Object.fromEntries(Object.entries(parsed).filter(([k]) => sent.has(k))) as typeof parsed;
  return serialized(async () => {
    const list = await readAll();
    const at = list.findIndex((w) => w.id === id);
    if (at === -1) throw new AgentStoreError(`Workspace "${id}" not found`, 'not_found');
    const merged: Record<string, unknown> = { ...list[at], ...body, updatedAt: now };
    if (merged.lead === null) delete merged.lead;
    const next = WorkspaceSchema.parse(merged);
    if (isHubOnlyMode() && next.host === 'local') {
      throw new AgentStoreError(
        'Local workspaces are disabled in Hub-only mode (CONCLAVE_HUB_ONLY=1). Select a Member computer instead.',
        'invalid'
      );
    }
    if (body.agents && !body.org) {
      // Agents removed from the workspace leave its org too; new ones report to the lead.
      const keep = new Set(next.agents);
      const nodes = Object.fromEntries(Object.entries(next.org.nodes).filter(([k]) => keep.has(k)));
      for (const a of next.agents) nodes[a] ??= { reportsTo: a === next.lead ? ORG_ROOT : (next.lead ?? ORG_ROOT) };
      for (const node of Object.values(nodes)) {
        if (node.reportsTo !== ORG_ROOT && !keep.has(node.reportsTo)) node.reportsTo = next.lead ?? ORG_ROOT;
        if (node.escalateTo && node.escalateTo !== ORG_ROOT && !keep.has(node.escalateTo)) delete node.escalateTo;
        if (node.canDelegateTo) node.canDelegateTo = node.canDelegateTo.filter((x) => keep.has(x));
      }
      next.org = OrgSchema.parse({
        ...next.org,
        nodes,
        peers: next.org.peers.filter(([a, b]) => keep.has(a) && keep.has(b)),
      });
    }
    assertConsistent(next);
    assertFolderFree(list, next);
    await assertAgentsExist(next.agents);
    await assertLeadNotFreeTier(next.lead);
    save(next);
    return next;
  });
}

export function updateWorkspaceLogo(id: string, input: unknown): Promise<Workspace> {
  const { logo, bytes } = prepareWorkspaceLogo(WorkspaceLogoInputSchema.parse(input));
  return serialized(async () => {
    const ws = await getWorkspace(id);
    if (!ws) throw new AgentStoreError(`Workspace "${id}" not found`, 'not_found');
    const next = { ...ws, logo, updatedAt: Date.now() };
    await saveWithLogo(next, bytes, ws.logo);
    return next;
  });
}

export function deleteWorkspace(id: string): Promise<void> {
  return serialized(async () => {
    const ws = await getWorkspace(id);
    if (!ws) throw new AgentStoreError(`Workspace "${id}" not found`, 'not_found');
    db().prepare('DELETE FROM workspaces WHERE id = ?').run(id);
    await removeLogoFile(id, ws.logo);
  });
}

/** The workspace whose main folder is this case, if any. */
export async function workspaceForCase(caseName: string | undefined): Promise<Workspace | undefined> {
  if (!caseName) return undefined;
  const row = db().prepare('SELECT doc FROM workspaces WHERE case_name = ? LIMIT 1').get(caseName);
  if (!row) return undefined;
  const ws = JSON.parse(row.doc as string) as Workspace;
  return { ...ws, logo: ws.logo ?? { kind: 'initials' } };
}

/** Org that governs a session in this case: its workspace's, else the global one. */
export async function orgForCase(caseName: string | undefined): Promise<Org> {
  return (await workspaceForCase(caseName))?.org ?? readOrg();
}
