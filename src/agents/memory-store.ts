/**
 * @fileoverview Bounded, `§`-delimited memory files for agents (the reference agent `tools/memory_tool.py` design).
 *
 * Targets:
 *   memory   <agent>/MEMORY.md            the agent's own notes        cap 2200 chars
 *   user     agents/USER.md               facts about the human, shared by every agent   cap 1375
 *   project  agents/projects/<case>/PROJECT.md   shared by agents working in that case   cap 2200
 *
 * The .md file is the source of truth (a human may edit it). Provenance lives beside it in
 * `<file>.provenance.json` keyed by entry hash; an entry without one counts as written by a human.
 * Every write is redacted then scanned (strict) BEFORE it touches disk, and refused past the cap
 * with a message that tells the agent to consolidate (that pressure is the point of the cap).
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { AgentStoreError, agentDir, agentsRoot, readJsonFile, serialized, writeFileAtomic } from './agent-store.js';
import { firstThreatMessage, redactSecrets } from './text-safety.js';

export const ENTRY_DELIMITER = '\n§\n';
export const MEMORY_CAPS = { memory: 2200, user: 1375, project: 2200, org: 2200 } as const;
export type MemoryTarget = keyof typeof MEMORY_CAPS;
export type Writer = 'agent' | 'review' | 'curator' | 'human';
export interface Provenance {
  writer: Writer;
  time: number;
  session?: string;
}

const CASE_RE = /^[a-zA-Z0-9_-]+$/;

export function memoryFilePath(target: MemoryTarget, agentId?: string, caseName?: string): string {
  if (target === 'user') return join(agentsRoot(), 'USER.md');
  // P3 §9: shared org memory, written by managers (agents with direct reports) and the user.
  if (target === 'org') return join(agentsRoot(), '_org', 'MEMORY.md');
  if (target === 'project') {
    if (!caseName || !CASE_RE.test(caseName)) throw new AgentStoreError('A valid case name is required', 'invalid');
    return join(agentsRoot(), 'projects', caseName, 'PROJECT.md');
  }
  if (!agentId) throw new AgentStoreError('Agent id required', 'invalid');
  return join(agentDir(agentId), 'MEMORY.md');
}

export function parseEntries(raw: string): string[] {
  return raw
    .split(ENTRY_DELIMITER)
    .map((e) => e.trim())
    .filter(Boolean);
}
export function joinEntries(entries: string[]): string {
  return entries.join(ENTRY_DELIMITER);
}
const hash = (e: string) => createHash('sha256').update(e).digest('hex').slice(0, 16);

async function readText(path: string): Promise<string> {
  try {
    return await fs.readFile(path, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

export interface MemoryView {
  target: MemoryTarget;
  entries: Array<{ text: string; provenance: Provenance }>;
  used: number;
  cap: number;
}

export async function readMemory(target: MemoryTarget, agentId?: string, caseName?: string): Promise<MemoryView> {
  const path = memoryFilePath(target, agentId, caseName);
  const entries = parseEntries(await readText(path));
  const prov = ((await readJsonFile(`${path}.provenance.json`).catch(() => undefined)) ?? {}) as Record<
    string,
    Provenance
  >;
  return {
    target,
    entries: entries.map((text) => ({ text, provenance: prov[hash(text)] ?? { writer: 'human', time: 0 } })),
    used: joinEntries(entries).length,
    cap: MEMORY_CAPS[target],
  };
}

/** Redact + scan one entry; throws `invalid` with the reason when refused. */
export function cleanEntry(text: string): string {
  const cleaned = redactSecrets(text.replace(/\r\n/g, '\n').trim());
  if (!cleaned) throw new AgentStoreError('Entry is empty', 'invalid');
  if (cleaned.includes('§')) throw new AgentStoreError('Entry must not contain the § delimiter', 'invalid');
  const threat = firstThreatMessage(cleaned, 'strict');
  if (threat) throw new AgentStoreError(threat, 'invalid');
  return cleaned;
}

type Op =
  | { op: 'add'; text: string }
  | { op: 'replace'; match: string; text: string }
  | { op: 'remove'; match: string }
  | { op: 'set'; entries: string[] };

/**
 * Apply one change (serialized). `match` is a substring that must identify exactly ONE entry
 * (the reference agent old_text semantics). Returns the new view.
 */
export function mutateMemory(
  target: MemoryTarget,
  change: Op,
  prov: Omit<Provenance, 'time'>,
  ids: { agentId?: string; caseName?: string } = {}
): Promise<MemoryView> {
  return serialized(async () => {
    const path = memoryFilePath(target, ids.agentId, ids.caseName);
    const entries = parseEntries(await readText(path));
    const find = (match: string) => {
      const hits = entries.map((e, i) => (e.includes(match) ? i : -1)).filter((i) => i >= 0);
      if (hits.length === 0) throw new AgentStoreError(`No entry contains "${match.slice(0, 80)}"`, 'not_found');
      if (hits.length > 1)
        throw new AgentStoreError(
          `"${match.slice(0, 80)}" matches ${hits.length} entries; be more specific`,
          'invalid'
        );
      return hits[0];
    };
    let next: string[];
    const touched: string[] = [];
    switch (change.op) {
      case 'add': {
        const t = cleanEntry(change.text);
        if (entries.includes(t)) return readMemory(target, ids.agentId, ids.caseName);
        next = [...entries, t];
        touched.push(t);
        break;
      }
      case 'replace': {
        const i = find(change.match);
        const t = cleanEntry(change.text);
        next = entries.slice();
        next[i] = t;
        touched.push(t);
        break;
      }
      case 'remove': {
        const i = find(change.match);
        next = entries.filter((_, j) => j !== i);
        break;
      }
      case 'set':
        next = change.entries.map(cleanEntry);
        touched.push(...next);
        break;
    }
    const size = joinEntries(next).length;
    if (size > MEMORY_CAPS[target]) {
      throw new AgentStoreError(
        `${target} memory would be ${size}/${MEMORY_CAPS[target]} chars. Consolidate: replace or remove older entries first.`,
        'invalid'
      );
    }
    await writeFileAtomic(path, next.length ? joinEntries(next) + '\n' : '');
    const provPath = `${path}.provenance.json`;
    const old = ((await readJsonFile(provPath).catch(() => undefined)) ?? {}) as Record<string, Provenance>;
    const keep: Record<string, Provenance> = {};
    for (const e of next) if (old[hash(e)]) keep[hash(e)] = old[hash(e)];
    for (const e of touched) keep[hash(e)] = { ...prov, time: Date.now() };
    await writeFileAtomic(provPath, JSON.stringify(keep, null, 2));
    return readMemory(target, ids.agentId, ids.caseName);
  });
}

/** SOUL.md: free text the human writes; scanned, not capped by entries (cap 4000). */
export const SOUL_CAP = 4000;
export async function readSoul(agentId: string): Promise<string> {
  return (await readText(join(agentDir(agentId), 'SOUL.md'))).trim();
}
export function writeSoul(agentId: string, text: string): Promise<void> {
  return serialized(async () => {
    const t = redactSecrets(text.trim());
    if (t.length > SOUL_CAP) throw new AgentStoreError(`SOUL.md is ${t.length}/${SOUL_CAP} chars`, 'invalid');
    const threat = firstThreatMessage(t, 'context');
    if (threat) throw new AgentStoreError(threat, 'invalid');
    await writeFileAtomic(join(agentDir(agentId), 'SOUL.md'), t + '\n');
  });
}
