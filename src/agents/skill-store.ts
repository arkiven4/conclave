/**
 * @fileoverview Agent skills: `<agent>/skills/<name>/SKILL.md` (and `agents/_shared/skills/<name>/`),
 * The reference agent SKILL.md format: a small YAML-ish frontmatter (name, description, status, version,
 * related_skills, pinned) and a markdown body.
 *
 * Status: `active` (in the snapshot's skill index), `draft` (not injected; waiting for approval or
 * blocked by the scan, `blocked` holds the reason), `archived` (curator, never deleted).
 * Decision (BRAINSTORM P2): auto-approve on create when `permissions.autoApproveSkills`, EXCEPT a
 * skill that fails the injection scan, which stays a draft with the reason.
 * Every write keeps the previous text in `.versions/<n>.md` (history + revert). A PINNED skill is changed
 * by a human only (the reference agent curator invariant). Support files live under `references/` (markdown) and
 * `scripts/` (.py, .sh): a script an agent writes turns its skill into a draft until the user approves it.
 * Every non-human save is appended to the "What agents learned" feed (conclave.db `learned`) and
 * announced through `onSkillLearned` (the server turns it into an SSE event + push).
 */

import fs from 'node:fs/promises';
import { join } from 'node:path';
import { AgentStoreError, agentDir, agentsRoot, readJsonFile, serialized, writeFileAtomic } from './agent-store.js';
import { firstThreatMessage, redactSecrets } from './text-safety.js';
import type { Writer } from './memory-store.js';
import { db, tx } from './conclave-db.js';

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

export function getOwnSkill(agentId: string, name: string): Promise<Skill | undefined> {
  return readSkillAt(agentId, name);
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
    if (current?.pinned && w.writer !== 'human') {
      throw new AgentStoreError(`Skill "${w.name}" is pinned; only a human can change it`, 'forbidden');
    }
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
        : w.autoApprove && !(current?.status === 'draft' && (await hasScripts(agentId, w.name)))
          ? 'active' // a skill held for its script waits for the user, even under auto-approve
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
    if (w.writer !== 'human') await recordLearned({ agentId, ...pickLearned(meta) });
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
    if (current.pinned && writer !== 'human' && patch.status !== undefined) {
      throw new AgentStoreError(`Skill "${name}" is pinned; only a human can change it`, 'forbidden');
    }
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

async function hasScripts(agentId: string | null, name: string): Promise<boolean> {
  return Object.keys(await readReferences(agentId, name)).some((f) => f.startsWith('scripts/'));
}

// ---------- history / revert / share ----------

export interface SkillVersionInfo {
  version: number;
  status: SkillStatus;
  updatedBy?: Writer;
  updatedAt?: number;
  current: boolean;
}

export async function skillHistory(agentId: string | null, name: string): Promise<SkillVersionInfo[]> {
  const current = await readSkillAt(agentId, name);
  if (!current) throw new AgentStoreError(`Skill "${name}" not found`, 'not_found');
  const dir = join(skillsDir(agentId), name, '.versions');
  const out: SkillVersionInfo[] = [];
  for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
    const m = /^(\d+)\.md$/.exec(f);
    if (!m) continue;
    const { meta } = parseSkill(await fs.readFile(join(dir, f), 'utf-8'), name);
    out.push({
      version: Number(m[1]),
      status: meta.status,
      updatedBy: meta.updatedBy,
      updatedAt: meta.updatedAt,
      current: false,
    });
  }
  out.push({
    version: current.version,
    status: current.status,
    updatedBy: current.updatedBy,
    updatedAt: current.updatedAt,
    current: true,
  });
  return out.sort((a, b) => b.version - a.version);
}

/** Restore an earlier version's text as a NEW version (history is never rewritten). Human only. */
export async function revertSkill(agentId: string | null, name: string, version: number): Promise<Skill> {
  if (!Number.isInteger(version) || version < 1) throw new AgentStoreError('Invalid version', 'invalid');
  let raw: string;
  try {
    raw = await fs.readFile(join(skillsDir(agentId), name, '.versions', `${version}.md`), 'utf-8');
  } catch {
    throw new AgentStoreError(`Version ${version} of "${name}" not found`, 'not_found');
  }
  const { meta, body } = parseSkill(raw, name);
  return saveSkill(
    agentId,
    {
      name,
      description: meta.description,
      body,
      related_skills: meta.related_skills,
      writer: 'human',
      autoApprove: true,
    },
    'patch'
  );
}

/** Copy an agent's skill into the shared library (create or update). Human only. */
export async function shareSkill(agentId: string, name: string): Promise<Skill> {
  const own = await readSkillAt(agentId, name);
  if (!own) throw new AgentStoreError(`Skill "${name}" not found`, 'not_found');
  if (own.status !== 'active') throw new AgentStoreError('Only an active skill can be shared', 'refused');
  const exists = await readSkillAt(null, name);
  const w = {
    name,
    description: own.description,
    body: own.body,
    related_skills: own.related_skills,
    writer: 'human' as const,
    autoApprove: true,
  };
  const shared = await saveSkill(null, w, exists ? 'patch' : 'create');
  for (const [rel, text] of Object.entries(await readReferences(agentId, name)))
    await writeSkillReference(null, name, rel, text, 'human');
  return shared;
}

// ---------- support files (references/, scripts/) ----------

export const REFERENCE_NAME_PATTERN = /^references\/[a-z0-9][a-z0-9._-]{0,63}\.md$/;
/** Every support file: a reference, or a script (text the agent reads and runs itself; the server never runs it). */
export const SUPPORT_FILE_PATTERN =
  /^(?:references\/[a-z0-9][a-z0-9._-]{0,63}\.md|scripts\/[a-z0-9][a-z0-9._-]{0,63}\.(?:py|sh))$/;
const SUPPORT_DIRS = ['references', 'scripts'];
const MAX_REFERENCES = 20;

/** Write a support file of a skill: redacted, scanned (a hit refuses). An agent's script makes the skill a draft. */
export async function writeSkillReference(
  agentId: string | null,
  name: string,
  rel: string,
  text: string,
  writer: Writer
): Promise<void> {
  if (!SUPPORT_FILE_PATTERN.test(rel) || rel.includes('..'))
    throw new AgentStoreError(`Invalid support file "${rel}"`, 'invalid');
  const current = await readSkillAt(agentId, name);
  if (!current) throw new AgentStoreError(`Skill "${name}" not found`, 'not_found');
  if (current.pinned && writer !== 'human') throw new AgentStoreError(`Skill "${name}" is pinned`, 'forbidden');
  const clean = redactSecrets(text.replace(/\r\n/g, '\n')).trim();
  if (!clean || clean.length > SKILL_BODY_MAX)
    throw new AgentStoreError(`Support file must be 1-${SKILL_BODY_MAX} chars`, 'invalid');
  const threat = firstThreatMessage(clean, 'strict');
  if (threat) throw new AgentStoreError(threat, 'invalid');
  const existing = Object.keys(await readReferences(agentId, name));
  if (!existing.includes(rel) && existing.length >= MAX_REFERENCES)
    throw new AgentStoreError(`At most ${MAX_REFERENCES} support files`, 'refused');
  // Held BEFORE the script lands, so no session can load it unapproved.
  if (rel.startsWith('scripts/') && writer !== 'human' && current.status === 'active')
    await setSkillState(agentId, name, { status: 'draft' }, writer);
  await writeFileAtomic(join(skillsDir(agentId), name, rel), `${clean}\n`);
}

export async function readReferences(agentId: string | null, name: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const sub of SUPPORT_DIRS) {
    const dir = join(skillsDir(agentId), name, sub);
    for (const f of (await fs.readdir(dir).catch(() => [] as string[])).sort()) {
      const rel = `${sub}/${f}`;
      if (SUPPORT_FILE_PATTERN.test(rel)) out[rel] = await fs.readFile(join(dir, f), 'utf-8');
    }
  }
  return out;
}

// ---------- import / export ----------

/** `{ "SKILL.md": ..., "references/x.md": ... }`: the folder as JSON. shortcut: no zip, add one if a UI needs files. */
export async function exportSkill(agentId: string, name: string): Promise<Record<string, string>> {
  const s = await getSkill(agentId, name);
  if (!s) throw new AgentStoreError(`Skill "${name}" not found`, 'not_found');
  const owner = s.shared ? null : agentId;
  return { 'SKILL.md': formatSkill(s, s.body), ...(await readReferences(owner, name)) };
}

/** Import a skill folder: scanned like any write, and ALWAYS a draft until a human approves it. */
export async function importSkill(
  agentId: string | null,
  files: Record<string, string>,
  writer: Writer
): Promise<Skill> {
  const raw = files['SKILL.md'];
  if (typeof raw !== 'string') throw new AgentStoreError('An import needs SKILL.md', 'invalid');
  const { meta, body } = parseSkill(raw, '');
  if (!meta.name) throw new AgentStoreError('SKILL.md needs a valid name', 'invalid');
  const refs = Object.entries(files).filter(([k]) => k !== 'SKILL.md');
  for (const [k] of refs)
    if (!SUPPORT_FILE_PATTERN.test(k)) throw new AgentStoreError(`Invalid support file "${k}"`, 'invalid');
  const skill = await saveSkill(
    agentId,
    {
      name: meta.name,
      description: meta.description,
      body,
      related_skills: meta.related_skills,
      writer,
      autoApprove: false,
    },
    'create'
  );
  if (skill.status === 'active') await setSkillState(agentId, meta.name, { status: 'draft' }, 'human'); // a human import keeps "active": force draft
  for (const [k, v] of refs) await writeSkillReference(agentId, meta.name, k, v, 'human');
  return { ...skill, status: 'draft' };
}

// ---------- usage (insights, curator) ----------

type Usage = Record<string, { count: number; lastUsedAt: number }>;
const usagePath = (agentId: string) => join(agentDir(agentId), 'skill-usage.json');

export function noteSkillUse(agentId: string, name: string): Promise<void> {
  return serialized(async () => {
    const u = ((await readJsonFile(usagePath(agentId)).catch(() => undefined)) ?? {}) as Usage;
    u[name] = { count: (u[name]?.count ?? 0) + 1, lastUsedAt: Date.now() };
    await writeFileAtomic(usagePath(agentId), JSON.stringify(u, null, 2));
  });
}

export async function skillUsage(agentId: string): Promise<Usage> {
  return ((await readJsonFile(usagePath(agentId)).catch(() => undefined)) ?? {}) as Usage;
}

// ---------- "What agents learned" feed ----------

export interface LearnedEvent {
  agentId: string | null;
  name: string;
  version: number;
  status: SkillStatus;
  writer?: Writer;
  blocked?: string;
  at: number;
}
const LEARNED_MAX_LINES = 1000;
let learnedListener: ((e: LearnedEvent) => void) | undefined;

/** The server sets this once (SSE broadcast + push). */
export function onSkillLearned(fn: ((e: LearnedEvent) => void) | undefined): void {
  learnedListener = fn;
}

function pickLearned(m: SkillMeta): Omit<LearnedEvent, 'agentId'> {
  return {
    name: m.name,
    version: m.version,
    status: m.status,
    writer: m.updatedBy,
    ...(m.blocked ? { blocked: m.blocked } : {}),
    at: Date.now(),
  };
}

/** Called inside `serialized` by saveSkill. Keeps the newest LEARNED_MAX_LINES lines. */
async function recordLearned(e: LearnedEvent): Promise<void> {
  tx((d) => {
    d.prepare('INSERT INTO learned (doc) VALUES (?)').run(JSON.stringify(e));
    d.prepare('DELETE FROM learned WHERE seq <= (SELECT MAX(seq) FROM learned) - ?').run(LEARNED_MAX_LINES);
  });
  try {
    learnedListener?.(e);
  } catch {
    /* a listener failure never fails the save */
  }
}

export async function readLearned(limit = 50): Promise<LearnedEvent[]> {
  return db()
    .prepare('SELECT doc FROM learned ORDER BY seq DESC LIMIT ?')
    .all(Math.max(limit, 0))
    .map((r) => JSON.parse(r.doc as string) as LearnedEvent);
}
