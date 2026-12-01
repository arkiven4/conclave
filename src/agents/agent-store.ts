/**
 * @fileoverview Conclave persistent agents: the on-disk store (docs/conclave/BRAINSTORM.md, P2).
 *
 * Layout under `dataPath('agents')`:
 *   <id>/profile.json      the agent's profile (this module)
 *   <id>/SOUL.md, MEMORY.md, skills/   (memory-store.ts, skill-store.ts)
 *   _sessions.json         Conclave session id → agent id (which agent a session runs as)
 *   _trash/<id>-<ts>/      deleted agents (delete is a move, never rm -r)
 *
 * Every write goes through ONE promise chain (`serialized()`) and lands via temp file + rename,
 * like Conclave's other stores (linked-cases-writer.ts). A file that does not parse is refused, never
 * read as empty and overwritten. Names starting with `_` are reserved for the store itself.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { dataPath } from '../config/instance.js';

export const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Ids that would collide with fixed `/api/agents/<x>` routes. */
const RESERVED_IDS = new Set([
  'estop',
  'user-profile',
  'projects',
  'shared',
  'learned',
  'backup',
  'cli-mcp',
  'org',
  'tasks',
  'usage',
  'quota',
]);

export const ReviewSettingsSchema = z
  .object({
    timing: z.enum(['perTurn', 'sessionEnd', 'off']).default('perTurn'),
    /** perTurn: review after every N user prompts (the reference agent nudge_interval). */
    every: z.number().int().min(1).max(200).default(10),
    /** auto = best the CLI supports: fork, then typed nudge. */
    method: z.enum(['auto', 'fork', 'stopHook', 'typed']).default('auto'),
    /** Run reviews on another CLI/model (budget mode: e.g. a local model). */
    cli: z.string().max(20).optional(),
    model: z.string().max(100).optional(),
  })
  .strict();

export const AgentProfileSchema = z
  .object({
    id: z.string().regex(AGENT_ID_PATTERN),
    name: z.string().trim().min(1).max(60),
    role: z.string().max(200).default(''),
    avatar: z.string().max(200).optional(),
    preferredCli: z.string().max(20).default('claude'),
    /** Model for the agent's sessions (e.g. `opencode/qwen4-max-free`); unset = the CLI's own default. */
    preferredModel: z
      .string()
      .max(100)
      .regex(/^[a-zA-Z0-9._:\-/]+$/)
      .optional(),
    /** P3 §6: where this agent's workers run: this computer (unset) or a hub member id. */
    host: z
      .string()
      .regex(/^(local|mb-[a-z0-9]{8})$/)
      .optional(),
    /** P3 §7: premium agents plan and check; local ones take token-heavy work. */
    tier: z.enum(['premium', 'local']).default('premium'),
    /** P3 §7b: CLIs to try in order (auto-router); unset = preferredCli/preferredModel only. */
    cliChain: z
      .array(
        z
          .object({
            cli: z.string().max(20),
            model: z
              .string()
              .max(200)
              .regex(/^[a-zA-Z0-9._:\-/]+$/)
              .optional(),
            endpoint: z
              .string()
              .regex(/^[a-zA-Z0-9_-]+$/)
              .max(100)
              .optional(),
          })
          .strict()
      )
      .max(12)
      .optional(),
    preferredCase: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+$/)
      .optional(),
    review: ReviewSettingsSchema.default(() => ReviewSettingsSchema.parse({})),
    permissions: z
      .object({
        writeMemory: z.boolean().default(true),
        writeUser: z.boolean().default(true),
        writeSkills: z.boolean().default(true),
        autoApproveSkills: z.boolean().default(true),
      })
      .strict()
      .default({ writeMemory: true, writeUser: true, writeSkills: true, autoApproveSkills: true }),
    guards: z
      .object({ verify: z.boolean().default(true) })
      .strict()
      .default({ verify: true }),
    /** Snapshot size budget in characters; unset = full caps. Small-context models get less. */
    budget: z
      .object({ snapshotChars: z.number().int().min(500).max(100_000).optional() })
      .strict()
      .default({}),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();

export type AgentProfile = z.infer<typeof AgentProfileSchema>;

/** Body of POST /api/agents: everything but the server-owned fields; id derived from name when absent. */
export const AgentCreateSchema = AgentProfileSchema.omit({ createdAt: true, updatedAt: true })
  .partial({ id: true })
  .strict();
export const AgentUpdateSchema = AgentProfileSchema.omit({ id: true, createdAt: true, updatedAt: true })
  .partial()
  .strict();

export class AgentStoreError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'conflict' | 'invalid' | 'refused' | 'forbidden'
  ) {
    super(message);
    this.name = 'AgentStoreError';
  }
}

export function agentsRoot(): string {
  return dataPath('agents');
}
export function agentDir(id: string): string {
  if (!AGENT_ID_PATTERN.test(id)) throw new AgentStoreError(`Invalid agent id "${id}"`, 'invalid');
  return join(agentsRoot(), id);
}
function profilePath(id: string): string {
  return join(agentDir(id), 'profile.json');
}
function sessionsPath(): string {
  return join(agentsRoot(), '_sessions.json');
}

export function slugifyAgentId(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug || 'agent';
}

// ---------- low-level IO ----------

/** temp + rename, 0600 (memory may hold personal facts). */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, content, { mode: 0o600 });
    await fs.rename(tmp, path);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** A missing file is `undefined`; an unreadable or unparsable one throws (never treated as empty). */
export async function readJsonFile(path: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await fs.readFile(path, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new AgentStoreError(`Cannot read ${path}: ${(err as Error).message}`, 'refused');
  }
  if (raw.trim() === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new AgentStoreError(`${path} is not valid JSON; fix or delete it`, 'refused');
  }
}

let chain: Promise<unknown> = Promise.resolve();
/** Run `fn` after every earlier store write; a failure rejects its own caller only. */
export function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

// ---------- profiles ----------

export async function getAgent(id: string): Promise<AgentProfile | undefined> {
  const raw = await readJsonFile(profilePath(id));
  if (raw === undefined) return undefined;
  const parsed = AgentProfileSchema.safeParse(raw);
  if (!parsed.success)
    throw new AgentStoreError(`${profilePath(id)} is invalid: ${parsed.error.issues[0]?.message}`, 'refused');
  return parsed.data;
}

export async function listAgents(): Promise<AgentProfile[]> {
  let names: string[];
  try {
    names = await fs.readdir(agentsRoot());
  } catch {
    return [];
  }
  const out: AgentProfile[] = [];
  for (const name of names.sort()) {
    if (!AGENT_ID_PATTERN.test(name)) continue;
    // One broken profile must not hide every other agent.
    const agent = await getAgent(name).catch(() => undefined);
    if (agent) out.push(agent);
  }
  return out;
}

export function createAgent(input: z.input<typeof AgentCreateSchema>): Promise<AgentProfile> {
  return serialized(async () => {
    const body = AgentCreateSchema.parse(input);
    const base = body.id ?? slugifyAgentId(body.name);
    let id = base;
    if (!body.id) {
      for (let n = 2; RESERVED_IDS.has(id) || (await getAgent(id)) !== undefined; n++) id = `${base.slice(0, 36)}-${n}`;
    } else if (RESERVED_IDS.has(id)) {
      throw new AgentStoreError(`"${id}" is a reserved name`, 'invalid');
    } else if ((await getAgent(id)) !== undefined) {
      throw new AgentStoreError(`Agent "${id}" already exists`, 'conflict');
    }
    const now = Date.now();
    const profile = AgentProfileSchema.parse({ ...body, id, createdAt: now, updatedAt: now });
    await writeFileAtomic(profilePath(id), JSON.stringify(profile, null, 2));
    return profile;
  });
}

export function updateAgent(id: string, patch: z.input<typeof AgentUpdateSchema>): Promise<AgentProfile> {
  return serialized(async () => {
    const current = await getAgent(id);
    if (!current) throw new AgentStoreError(`Agent "${id}" not found`, 'not_found');
    AgentUpdateSchema.parse(patch); // validates; merge the RAW patch, since zod defaults would fill omitted keys
    const body = patch;
    const next = AgentProfileSchema.parse({
      ...current,
      ...body,
      // Nested objects merge, so a PATCH of one review field keeps the others.
      review: { ...current.review, ...body.review },
      permissions: { ...current.permissions, ...body.permissions },
      guards: { ...current.guards, ...body.guards },
      budget: { ...current.budget, ...body.budget },
      id,
      createdAt: current.createdAt,
      updatedAt: Date.now(),
    });
    await writeFileAtomic(profilePath(id), JSON.stringify(next, null, 2));
    return next;
  });
}

/** Moves the agent folder to `_trash/` (recoverable by hand); never deletes files. */
export function deleteAgent(id: string): Promise<void> {
  return serialized(async () => {
    if (!(await getAgent(id))) throw new AgentStoreError(`Agent "${id}" not found`, 'not_found');
    const trash = join(agentsRoot(), '_trash');
    await fs.mkdir(trash, { recursive: true, mode: 0o700 });
    await fs.rename(agentDir(id), join(trash, `${id}-${Date.now()}`));
    const map = await readSessionMap();
    let changed = false;
    for (const [sid, entry] of Object.entries(map)) {
      if (entry.agentId === id) {
        delete map[sid];
        changed = true;
      }
    }
    if (changed) await writeFileAtomic(sessionsPath(), JSON.stringify(map, null, 2));
  });
}

// ---------- session → agent map ----------

export interface AgentSessionEntry {
  agentId: string;
  startedAt: number;
  mode: string;
  caseName?: string;
  workingDir?: string;
  /** Set when started with a goal (Ralph Loop). `stoppedAt` once the deadline or e-stop ended it. */
  /** Token/cost counters, saved when the session is closed (its state.json record goes then). */
  usage?: { inputTokens: number; outputTokens: number; totalCost: number; endedAt: number };
  goal?: { text: string; finishLine: string; deadlineAt?: number; stoppedAt?: number; stopReason?: string };
}
type SessionMap = Record<string, AgentSessionEntry>;

async function readSessionMap(): Promise<SessionMap> {
  const raw = await readJsonFile(sessionsPath());
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AgentStoreError(`${sessionsPath()} is not a JSON object`, 'refused');
  }
  return raw as SessionMap;
}

export function recordAgentSession(sessionId: string, entry: AgentSessionEntry): Promise<void> {
  return serialized(async () => {
    const map = await readSessionMap();
    map[sessionId] = entry;
    await writeFileAtomic(sessionsPath(), JSON.stringify(map, null, 2));
  });
}

/** Merge `patch` into an existing entry (no-op when the session is not in the map). */
export function updateAgentSession(sessionId: string, patch: Partial<AgentSessionEntry>): Promise<void> {
  return serialized(async () => {
    const map = await readSessionMap();
    if (!map[sessionId]) return;
    map[sessionId] = { ...map[sessionId], ...patch };
    await writeFileAtomic(sessionsPath(), JSON.stringify(map, null, 2));
  });
}

/** Every session → agent entry (goal watcher, e-stop). */
export async function allAgentSessions(): Promise<Array<AgentSessionEntry & { sessionId: string }>> {
  return Object.entries(await readSessionMap()).map(([sessionId, e]) => ({ sessionId, ...e }));
}

export async function agentForSession(sessionId: string): Promise<AgentSessionEntry | undefined> {
  return (await readSessionMap())[sessionId];
}

/** Session ids (with entries) that ran as `agentId`, newest first. */
export async function sessionsOfAgent(agentId: string): Promise<Array<AgentSessionEntry & { sessionId: string }>> {
  const map = await readSessionMap();
  return Object.entries(map)
    .filter(([, e]) => e.agentId === agentId)
    .map(([sessionId, e]) => ({ sessionId, ...e }))
    .sort((a, b) => b.startedAt - a.startedAt);
}
