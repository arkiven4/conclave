/**
 * @fileoverview Role packs (BRAINSTORM X): the starter knowledge shipped in the repo's `roles/` folder.
 *
 *   roles/<id>.md                 frontmatter = the role card (does, needs, produces, done, hands_off,
 *                                 fallback, skills); body = the starter SOUL.md
 *   roles/skills/<name>/SKILL.md  skills shared between roles, optional `scripts/` and `references/`
 *
 * `applyRole` copies a pack into one agent and only ADDS: a SOUL or skill that is already there stays as it
 * is. Skills become the agent's OWN, so no other agent's index shows them. `teamItems` composes the team part
 * of a snapshot from the real members, so it follows every change of the team.
 */

import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentStoreError, getAgent, updateAgent, type AgentProfile } from './agent-store.js';
import { readSoul, writeSoul } from './memory-store.js';
import { SUPPORT_FILE_PATTERN, getOwnSkill, parseSkill, saveSkill, writeSkillReference } from './skill-store.js';

export interface RoleCard {
  id: string;
  label: string;
  group: string;
  subgroup: string;
  does: string;
  needs: string;
  produces: string;
  done: string;
  /** Roles this one hands work to; a missing one resolves through its own `fallback`. */
  handsOff: string[];
  /** Roles that take over this one's duty when nobody on the team has it. */
  fallback: string[];
  skills: string[];
  soul: string;
}

/** `roles/` beside `src/` or `dist/`. */
const ROLES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'roles');
export const ROLE_GROUPS = ['Core', 'Software', 'Research', 'General', 'Game', 'Personal'];

const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export function parseRole(id: string, raw: string): RoleCard {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  if (!m) throw new Error(`roles/${id}.md has no frontmatter`);
  const fm: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  return {
    id,
    label: fm.label ?? id,
    group: fm.group ?? '',
    subgroup: fm.subgroup ?? '',
    does: fm.does ?? '',
    needs: fm.needs ?? '',
    produces: fm.produces ?? '',
    done: fm.done ?? '',
    handsOff: list(fm.hands_off),
    fallback: list(fm.fallback),
    skills: list(fm.skills),
    soul: m[2].trim(),
  };
}

let cache: Map<string, RoleCard> | undefined;
/** Shipped with the program, so read once; an install without the folder simply has no roles. */
export function roleCatalog(): Map<string, RoleCard> {
  if (cache) return cache;
  const out = new Map<string, RoleCard>();
  let names: string[] = [];
  try {
    names = fs.readdirSync(ROLES_DIR).filter((n) => /^[a-z0-9-]+\.md$/.test(n));
  } catch {
    /* no roles folder */
  }
  for (const n of names.sort()) {
    const id = n.slice(0, -3);
    out.set(id, parseRole(id, fs.readFileSync(join(ROLES_DIR, n), 'utf-8')));
  }
  return (cache = out);
}

/** The files of one shipped skill: `SKILL.md` plus `references/*` and `scripts/*`. */
export function roleSkillFiles(name: string): Record<string, string> {
  const dir = join(ROLES_DIR, 'skills', name);
  const out: Record<string, string> = { 'SKILL.md': fs.readFileSync(join(dir, 'SKILL.md'), 'utf-8') };
  for (const sub of ['references', 'scripts']) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(join(dir, sub));
    } catch {
      continue;
    }
    for (const n of names.sort())
      if (SUPPORT_FILE_PATTERN.test(`${sub}/${n}`)) out[`${sub}/${n}`] = fs.readFileSync(join(dir, sub, n), 'utf-8');
  }
  return out;
}

export function requireRole(roleId: string): RoleCard {
  const role = roleCatalog().get(roleId);
  if (!role) throw new AgentStoreError(`Unknown role "${roleId}"`, 'invalid');
  return role;
}

/** Give an agent a role: its card, plus the SOUL and skills it does not have yet. */
export async function applyRole(
  agentId: string,
  roleId: string
): Promise<{ agent: AgentProfile; soul: boolean; skills: string[]; kept: string[] }> {
  const role = requireRole(roleId);
  const current = await getAgent(agentId);
  if (!current) throw new AgentStoreError(`Agent "${agentId}" not found`, 'not_found');
  const soul = !(await readSoul(agentId));
  if (soul) await writeSoul(agentId, role.soul);
  const added: string[] = [];
  const kept: string[] = [];
  for (const name of role.skills) {
    if (await getOwnSkill(agentId, name)) {
      kept.push(name);
      continue;
    }
    const { 'SKILL.md': raw, ...support } = roleSkillFiles(name);
    const { meta, body } = parseSkill(raw, name);
    // The user picked this role, so its skills are active at once. The scan still runs.
    await saveSkill(
      agentId,
      {
        name,
        description: meta.description,
        body,
        related_skills: meta.related_skills,
        writer: 'human',
        autoApprove: true,
      },
      'create'
    );
    for (const [rel, text] of Object.entries(support)) await writeSkillReference(agentId, name, rel, text, 'human');
    added.push(name);
  }
  // Last: an agent carries the role id only once its knowledge is in place.
  const agent = await updateAgent(agentId, {
    roleId,
    role: current.role || `${role.label}: ${role.does}`.slice(0, 200),
  });
  return { agent, soul, skills: added, kept };
}

// ---------- the snapshot ----------

const labelOf = (a: AgentProfile) => roleCatalog().get(a.roleId ?? '')?.label ?? a.role;

/** "Name (id), Reviewer" for the org lines. */
export function memberLabel(a: AgentProfile): string {
  const label = labelOf(a);
  return label ? `${a.name}, ${label}` : a.name;
}

/** Who carries a role's duty on this team: members with the role, else the first fallback someone has. */
export function ownersOf(roleId: string, members: AgentProfile[]): { owners: AgentProfile[]; via?: RoleCard } {
  const catalog = roleCatalog();
  const has = (id: string) => members.filter((m) => m.roleId === id);
  if (has(roleId).length) return { owners: has(roleId) };
  for (const id of catalog.get(roleId)?.fallback ?? [])
    if (has(id).length) return { owners: has(id), via: catalog.get(id) };
  return { owners: [] };
}

function ownerLine(roleId: string, members: AgentProfile[], self: string): string | undefined {
  const role = roleCatalog().get(roleId);
  if (!role) return undefined;
  const { owners, via } = ownersOf(roleId, members);
  if (!owners.length) return `${role.label}: no owner on this team. Say so in your report instead of skipping it.`;
  const who = owners.map((o) => (o.id === self ? 'you' : `${o.name} (${o.id})`)).join(', ');
  return `${role.label}: ${who}${via ? ` (no ${role.label} here; ${via.label} covers it)` : ''}.`;
}

/** The agent's own card, as instructions. */
export function roleItems(agent: AgentProfile): string[] {
  const r = roleCatalog().get(agent.roleId ?? '');
  if (!r) return [];
  return [
    `You do: ${r.does}`,
    `You need: ${r.needs}`,
    `You produce: ${r.produces}`,
    `Done means: ${r.done}`,
    'Write answers, files and messages in English, whatever language the user writes in, unless they ask for another.',
    'Open the files a task names before you answer about them. ' +
      'Report only what you ran or read. Say "not checked" for the rest.',
    'End every task with: Goal, Result, Changed, Evidence, Not checked, Open, Next.',
  ];
}

/**
 * Teammates with what they do, and who owns each duty this team hands around. Leads see every hand-off of
 * the team, others their own. Composed from the members at session start.
 */
export function teamItems(agent: AgentProfile, members: AgentProfile[], isLead: boolean): string[] {
  const catalog = roleCatalog();
  const own = catalog.get(agent.roleId ?? '');
  if (!own || members.length < 2) return [];
  const mates = members
    .filter((m) => m.id !== agent.id)
    .map((m) => {
      const r = catalog.get(m.roleId ?? '');
      return `${m.name} (${m.id}): ${r ? `${r.label}. ${r.does}` : m.role || 'no role set'}`;
    });
  const scope = isLead ? members : [agent];
  const duties = new Set(scope.flatMap((m) => catalog.get(m.roleId ?? '')?.handsOff ?? []));
  return [
    ...mates,
    ...[...duties]
      .filter((d) => d !== agent.roleId || isLead)
      .map((d) => ownerLine(d, members, agent.id))
      .filter((x): x is string => !!x)
      .map((l) => `Owner of ${l}`),
  ];
}
