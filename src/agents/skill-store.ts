/**
 * @fileoverview Agent skills: `<agent>/skills/<name>/SKILL.md` (and `agents/_shared/skills/<name>/`),
 * the Hermes SKILL.md format: a small YAML-ish frontmatter (name, description, status, version,
 * related_skills, pinned) and a markdown body.
 *
 * Status: `active` (in the snapshot's skill index), `draft` (not injected; waiting for approval or
 * blocked by the scan, `blocked` holds the reason), `archived` (curator, never deleted).
 * Decision (BRAINSTORM P2): auto-approve on create when `permissions.autoApproveSkills`, EXCEPT a
 * skill that fails the injection scan, which stays a draft with the reason.
 * Every write keeps the previous text in `.versions/<n>.md` (undo; step 6 adds history/revert).
 */

import fs from 'node:fs/promises';
import { join } from 'node:path';
import { AgentStoreError, agentDir, agentsRoot, serialized, writeFileAtomic } from './agent-store.js';
import { firstThreatMessage, redactSecrets } from './text-safety.js';
import type { Writer } from './memory-store.js';

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SKILL_DESCRIPTION_MAX = 300;
export const SKILL_BODY_MAX = 20_000;

export type SkillStatus = 'active' | 'draft' | 'archived';
export interface SkillMeta {
  name: string;
  description: string;
  status: SkillStatus;
  version: number;
  related_skills: string[];
  pinned: boolean;
  /** Why a draft was not approved (scan hit). */
  blocked?: string;
  updatedBy?: Writer;
  updatedAt?: number;
}
export interface Skill extends SkillMeta {
  body: string;
  shared: boolean;
}

export function skillsDir(agentId: string | null): string {
  return agentId === null ? join(agentsRoot(), '_shared', 'skills') : join(agentDir(agentId), 'skills');
}
function skillFile(agentId: string | null, name: string): string {
  if (!SKILL_NAME_PATTERN.test(name)) throw new AgentStoreError(`Invalid skill name "${name}"`, 'invalid');
  return join(skillsDir(agentId), name, 'SKILL.md');
}

// ---------- format ----------

const oneLine = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();

export function parseSkill(raw: string, fallbackName: string): { meta: SkillMeta; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  const fm: Record<string, string> = {};
  for (const line of (m?.[1] ?? '').split(/\r?\n/)) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  const status = (['active', 'draft', 'archived'] as const).find((s) => s === fm.status) ?? 'draft';
  return {
    meta: {
      name: SKILL_NAME_PATTERN.test(fm.name ?? '') ? fm.name : fallbackName,
      description: fm.description ?? '',
      status,
      version: Number.parseInt(fm.version ?? '1', 10) || 1,
      related_skills: (fm.related_skills ?? '')
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => SKILL_NAME_PATTERN.test(s)),
      pinned: fm.pinned === 'true',
      ...(fm.blocked ? { blocked: fm.blocked } : {}),
      ...(fm.updated_by ? { updatedBy: fm.updated_by as Writer } : {}),
      ...(fm.updated_at ? { updatedAt: Number(fm.updated_at) } : {}),
    },
    body: (m ? m[2] : raw).trim(),
  };
}

export function formatSkill(meta: SkillMeta, body: string): string {
  const lines = [
    '---',
    `name: ${meta.name}`,
    `description: ${oneLine(meta.description)}`,
    `status: ${meta.status}`,
    `version: ${meta.version}`,
    `related_skills: [${meta.related_skills.join(', ')}]`,
    `pinned: ${meta.pinned}`,
    ...(meta.blocked ? [`blocked: ${oneLine(meta.blocked)}`] : []),
    ...(meta.updatedBy ? [`updated_by: ${meta.updatedBy}`] : []),
    ...(meta.updatedAt ? [`updated_at: ${meta.updatedAt}`] : []),
    '---',
    '',
    body.trim(),
    '',
  ];
  return lines.join('\n');
}

// ---------- reads ----------

async function readSkillAt(agentId: string | null, name: string): Promise<Skill | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(skillFile(agentId, name), 'utf-8');
  } catch {
    return undefined;
  }
  const { meta, body } = parseSkill(raw, name);
  return { ...meta, body, shared: agentId === null };
}

/** Own skill first, then the shared library. */
export async function getSkill(agentId: string, name: string): Promise<Skill | undefined> {
  return (await readSkillAt(agentId, name)) ?? (await readSkillAt(null, name));
}

export async function listSkills(agentId: string | null, opts: { includeShared?: boolean } = {}): Promise<Skill[]> {
  const read = async (owner: string | null) => {
    const names = await fs.readdir(skillsDir(owner)).catch(() => [] as string[]);
    const out: Skill[] = [];
    for (const n of names.sort()) {
      if (!SKILL_NAME_PATTERN.test(n)) continue;
      const s = await readSkillAt(owner, n);
      if (s) out.push(s);
    }
    return out;
  };
  const own = await read(agentId);
  if (agentId === null || !opts.includeShared) return own;
  const ownNames = new Set(own.map((s) => s.name));
  return [...own, ...(await read(null)).filter((s) => !ownNames.has(s.name))];
}

// ---------- writes ----------

function cleanSkillText(
  description: string,
  body: string
): { description: string; body: string; threat: string | null } {
  const d = redactSecrets(oneLine(description));
  const b = redactSecrets(body.replace(/\r\n/g, '\n').trim());
  if (!d) throw new AgentStoreError('A skill needs a description', 'invalid');
  if (d.length > SKILL_DESCRIPTION_MAX)
    throw new AgentStoreError(`Description over ${SKILL_DESCRIPTION_MAX} chars`, 'invalid');
  if (!b) throw new AgentStoreError('A skill needs a body', 'invalid');
  if (b.length > SKILL_BODY_MAX) throw new AgentStoreError(`Body over ${SKILL_BODY_MAX} chars`, 'invalid');
  return { description: d, body: b, threat: firstThreatMessage(`${d}\n${b}`, 'strict') };
}

async function snapshotVersion(agentId: string | null, name: string, current: Skill): Promise<void> {
  const dir = join(skillsDir(agentId), name, '.versions');
  await writeFileAtomic(join(dir, `${current.version}.md`), formatSkill(current, current.body));
}

export interface SkillWrite {
  name: string;
  description?: string;
  body?: string;
  related_skills?: string[];
  writer: Writer;
  autoApprove: boolean;
}

/** Create (fails if it exists) or patch an own skill. Returns the stored skill. */
export function saveSkill(agentId: string | null, w: SkillWrite, mode: 'create' | 'patch'): Promise<Skill> {
  return serialized(async () => {
    const current = await readSkillAt(agentId, w.name);
    if (mode === 'create' && current) throw new AgentStoreError(`Skill "${w.name}" already exists`, 'conflict');
    if (mode === 'patch' && !current) throw new AgentStoreError(`Skill "${w.name}" not found`, 'not_found');
    const { description, body, threat } = cleanSkillText(
      w.description ?? current?.description ?? '',
      w.body ?? current?.body ?? ''
    );
    if (current) await snapshotVersion(agentId, w.name, current);
    // A human edit keeps the status; an agent/curator edit of an active skill is approved again
    // only by the same auto-approve rule, and a scan hit always lands as a draft.
    const status: SkillStatus = threat
      ? 'draft'
      : w.writer === 'human'
        ? (current?.status ?? 'active')
        : w.autoApprove
          ? 'active'
          : 'draft';
    const meta: SkillMeta = {
      name: w.name,
      description,
      status,
      version: (current?.version ?? 0) + 1,
      related_skills: (w.related_skills ?? current?.related_skills ?? []).filter((s) => SKILL_NAME_PATTERN.test(s)),
      pinned: current?.pinned ?? false,
      ...(threat ? { blocked: threat } : {}),
      updatedBy: w.writer,
      updatedAt: Date.now(),
    };
    await writeFileAtomic(skillFile(agentId, w.name), formatSkill(meta, body));
    return { ...meta, body, shared: agentId === null };
  });
}

/** Change status/pinned without touching the text (approve, archive, pin). */
export function setSkillState(
  agentId: string | null,
  name: string,
  patch: { status?: SkillStatus; pinned?: boolean },
  writer: Writer
): Promise<Skill> {
  return serialized(async () => {
    const current = await readSkillAt(agentId, name);
    if (!current) throw new AgentStoreError(`Skill "${name}" not found`, 'not_found');
    if (patch.status === 'active' && current.blocked && writer !== 'human') {
      throw new AgentStoreError('Only a human can approve a skill the scan blocked', 'forbidden');
    }
    const meta: SkillMeta = {
      ...current,
      ...patch,
      ...(patch.status === 'active' ? { blocked: undefined } : {}),
      updatedBy: writer,
      updatedAt: Date.now(),
    };
    await writeFileAtomic(skillFile(agentId, name), formatSkill(meta, current.body));
    return { ...meta, body: current.body, shared: current.shared };
  });
}

/** The index line set for the snapshot: active skills only, names + descriptions (staged loading). */
export async function skillIndex(agentId: string): Promise<string[]> {
  return (await listSkills(agentId, { includeShared: true }))
    .filter((s) => s.status === 'active')
    .map((s) => `${s.name}${s.shared ? ' (shared)' : ''}: ${s.description}`);
}
