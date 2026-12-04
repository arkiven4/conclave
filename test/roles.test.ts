/**
 * @fileoverview Shipped role packs: every file is loadable and allowed by the same limits and scan the stores
 * apply, references point at something, and applying a role only adds. Plus the team part of a snapshot.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createAgent, getAgent, type AgentProfile } from '../src/agents/agent-store.js';
import { readSoul, writeSoul } from '../src/agents/memory-store.js';
import { applyRole, ownersOf, ROLE_GROUPS, roleCatalog, roleSkillFiles, teamItems } from '../src/agents/roles.js';
import { getOwnSkill, getSkill, parseSkill, readReferences, saveSkill } from '../src/agents/skill-store.js';
import { buildSnapshot } from '../src/agents/snapshot.js';
import { firstThreatMessage, redactSecrets, scanThreats } from '../src/agents/text-safety.js';

const catalog = roleCatalog();
const skillNames = fs.readdirSync('roles/skills');

describe('shipped role packs', () => {
  it('has the approved catalogue', () => {
    expect(catalog.size).toBe(75);
    const per = Object.fromEntries(
      ROLE_GROUPS.map((g) => [g, [...catalog.values()].filter((r) => r.group === g).length])
    );
    expect(per).toEqual({ Core: 8, Software: 4, Research: 24, General: 5, Game: 33, Personal: 1 });
  });

  it.each([...catalog.keys()])('role %s is complete and points at real roles and skills', (id) => {
    const r = catalog.get(id)!;
    for (const k of ['label', 'does', 'needs', 'produces', 'done', 'soul'] as const) expect(r[k], k).not.toBe('');
    expect(`${r.label}: ${r.does}`.length).toBeLessThanOrEqual(200);
    expect(r.soul.length).toBeLessThanOrEqual(1200);
    for (const ref of [...r.handsOff, ...r.fallback]) expect(catalog.has(ref), ref).toBe(true);
    expect(r.fallback).not.toContain(id);
    expect(r.skills.length).toBeGreaterThan(0);
    for (const s of r.skills) expect(skillNames, s).toContain(s);
    expect(scanThreats(r.soul, 'context')).toEqual([]);
    expect(scanThreats(`${r.does} ${r.needs} ${r.produces} ${r.done}`, 'context')).toEqual([]);
    expect(redactSecrets(r.soul)).toBe(r.soul);
  });

  it.each(skillNames)('skill %s passes the store limits and scan unchanged, and a role uses it', (name) => {
    const { 'SKILL.md': raw, ...support } = roleSkillFiles(name);
    const { meta, body } = parseSkill(raw, '?');
    expect(meta.name).toBe(name);
    expect(meta.description.length).toBeGreaterThan(20);
    expect(meta.description.length).toBeLessThanOrEqual(300);
    expect(body.length).toBeLessThanOrEqual(4000);
    for (const text of [meta.description, body, ...Object.values(support)]) {
      expect(firstThreatMessage(text, 'strict')).toBeNull();
      expect(redactSecrets(text)).toBe(text);
    }
    for (const rel of body.match(/(?:scripts|references)\/[a-z0-9._-]+\.(?:py|sh|md)/g) ?? [])
      expect(Object.keys(support)).toContain(rel);
    expect([...catalog.values()].some((r) => r.skills.includes(name))).toBe(true);
  });

  it('applying a role adds SOUL, own skills and scripts; a second role keeps what is there', async () => {
    await createAgent({ id: 'sp', name: 'Sp' });
    const first = await applyRole('sp', 'speech-audio');
    expect(first.soul).toBe(true);
    expect((await getAgent('sp'))!.roleId).toBe('speech-audio');
    expect((await getOwnSkill('sp', 'speech-metrics'))!.status).toBe('active');
    expect(Object.keys(await readReferences('sp', 'audio-preprocessing'))).toEqual(['scripts/audio_check.py']);
    await createAgent({ id: 'other', name: 'Other' });
    expect(await getSkill('other', 'speech-metrics')).toBeUndefined();

    await writeSoul('sp', 'My own words.');
    await saveSkill('sp', { name: 'handoff-report', body: 'mine', writer: 'human', autoApprove: true }, 'patch');
    const second = await applyRole('sp', 'reviewer');
    expect([second.soul, second.kept]).toEqual([false, ['handoff-report']]);
    expect(await readSoul('sp')).toBe('My own words.');
    expect((await getOwnSkill('sp', 'handoff-report'))!.body).toBe('mine');
    await expect(applyRole('sp', 'nope')).rejects.toThrow(/Unknown role/);
  });

  it('finds the owner of a duty among the real members, else the fallback, else nobody', async () => {
    const mk = (id: string, roleId: string) => ({ id, name: id.toUpperCase(), role: '', roleId }) as AgentProfile;
    const lead = mk('l', 'lead');
    const back = mk('b', 'backend');
    expect(ownersOf('backend', [lead, back]).owners).toEqual([back]);
    const viaLead = ownersOf('reviewer', [lead, back]); // reviewer falls back to lead
    expect([viaLead.owners[0].id, viaLead.via?.id]).toEqual(['l', 'lead']);
    expect(ownersOf('composer', [lead, back]).owners).toEqual([]);

    const text = teamItems(back, [lead, back], false).join('\n');
    expect(text).toContain('L (l): Lead.');
    expect(text).toContain('Owner of Reviewer: L (l) (no Reviewer here; Lead covers it).');
    expect(text).toMatch(/Owner of DevOps[^:]*: you|Owner of DevOps[^:]*: B \(b\)/);
    expect(teamItems(back, [back], false)).toEqual([]);
  });

  it('puts SOUL and role before the data fence, and memory after it', async () => {
    const a = (await createAgent({ id: 'fen', name: 'Fen' })) as AgentProfile;
    await applyRole(a.id, 'reviewer');
    const text = await buildSnapshot({
      agent: (await getAgent('fen'))!,
      caseName: undefined,
      extra: [{ title: 'Skills', items: ['x: y'] }],
    });
    const fence = text.indexOf('background DATA');
    expect(fence).toBeGreaterThan(text.indexOf('Done means:'));
    expect(text.indexOf('Done means:')).toBeGreaterThan(text.indexOf('I look for the bug'));
    expect(text.indexOf('## Skills')).toBeGreaterThan(fence);
  });
});
