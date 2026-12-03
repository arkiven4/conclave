/**
 * @fileoverview Conclave memory, SOUL and skill routes (BRAINSTORM.md P2).
 *
 * `:id` may be `self`: the agent of the session named by `X-Conclave-Parent-Session` (the header
 * `conclave mcp` and `conclave agent` send from inside a pane). WRITE GATE: a request carrying that
 * header acts as that session's agent (writer `agent`): it may touch only its own agent, only what
 * `permissions` allow, and never SOUL. A request without it is the human (UI, Android).
 *
 * - GET  /api/agents/:id/memory?target=memory|user|project|org&caseName=
 * - POST /api/agents/:id/memory          { target, op: add|replace|remove|set, text?, match?, entries?, caseName? }
 * - GET  /api/agents/:id/soul            PUT { text }  (human only)
 * - GET  /api/agents/user-profile        PUT { entries }  (USER.md, shared; human)
 * - GET  /api/agents/:id/skills          own + shared
 * - GET  /api/agents/:id/skills/:name
 * - POST /api/agents/:id/skills          { name, description, body, related_skills?, shared? }
 * - PATCH /api/agents/:id/skills/:name   { description?, body?, related_skills? }
 * - POST /api/agents/:id/skills/:name/state  { status?, pinned? }  (human; approve/archive/pin)
 * - GET  /api/agents/:id/search?q=&limit=   FTS5 over the agent's transcripts + episodic summaries
 * - POST /api/agents/:id/summaries      { text, sessionId?, pinned? }  an episodic summary (reviews write these)
 */

import { reportsOf } from '../../agents/org-store.js';
import { orgForCase } from '../../agents/workspace-store.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { AgentStoreError, type AgentProfile, agentForSession, getAgent } from '../../agents/agent-store.js';
import { mutateMemory, readMemory, readSoul, writeSoul, type Writer } from '../../agents/memory-store.js';
import { assertStaysHere, withoutSensitive } from '../../agents/sensitive-data.js';
import { isFreeCloudChoice, isFreeTierAgent } from '../../agents/free-mode.js';
import { getDataDir } from '../../config/instance.js';
import { readCustomModelHosts } from '../../custom-model-hosts.js';
import { firstThreatMessage } from '../../agents/text-safety.js';
import {
  SKILL_NAME_PATTERN,
  getSkill,
  listSkills,
  noteSkillUse,
  readReferences,
  saveSkill,
  setSkillState,
} from '../../agents/skill-store.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { addSummary } from '../../agents/session-index.js';
import { getMemoryProvider } from '../../agents/memory-provider.js';

const caseNameSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]+$/)
  .optional();
const targetSchema = z.enum(['memory', 'user', 'project', 'org']);

const MemoryWriteSchema = z
  .object({
    target: targetSchema.default('memory'),
    op: z.enum(['add', 'replace', 'remove', 'set']),
    text: z.string().max(5000).optional(),
    match: z.string().min(1).max(500).optional(),
    entries: z.array(z.string().max(5000)).max(200).optional(),
    caseName: caseNameSchema,
  })
  .strict();

const SkillCreateSchema = z
  .object({
    name: z.string().regex(SKILL_NAME_PATTERN),
    description: z.string().min(1).max(300),
    body: z.string().min(1).max(20_000),
    related_skills: z.array(z.string().regex(SKILL_NAME_PATTERN)).max(20).optional(),
    shared: z.boolean().optional(),
  })
  .strict();
const SkillPatchSchema = SkillCreateSchema.omit({ name: true, shared: true }).partial().strict();
const SkillStateSchema = z
  .object({ status: z.enum(['active', 'draft', 'archived']).optional(), pinned: z.boolean().optional() })
  .strict();

export interface Caller {
  agent: AgentProfile;
  writer: Writer;
  sessionId?: string;
  caseName?: string;
  freeTier?: boolean;
}

/** Resolve `:id` + the session header into the acting agent. Throws AgentStoreError. */
export async function resolveCaller(req: FastifyRequest, id: string): Promise<Caller> {
  const raw = req.headers['x-conclave-parent-session'];
  const sessionId = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
  if (sessionId) {
    const entry = await agentForSession(sessionId);
    if (!entry) throw new AgentStoreError('This session is not running as an Conclave agent', 'forbidden');
    if (id !== 'self' && id !== entry.agentId) {
      throw new AgentStoreError('An agent may only read and write its own memory and skills', 'forbidden');
    }
    const agent = await getAgent(entry.agentId);
    if (!agent) throw new AgentStoreError(`Agent "${entry.agentId}" not found`, 'not_found');
    const endpoints = await readCustomModelHosts(getDataDir()).catch(() => []);
    const freeTier =
      !!entry.freeTier ||
      isFreeCloudChoice({ cli: entry.mode, endpoint: entry.endpoint, model: entry.model }, endpoints) ||
      isFreeTierAgent(agent, endpoints);
    return { agent, writer: 'agent', sessionId, caseName: entry.caseName, freeTier };
  }
  if (id === 'self') throw new AgentStoreError('"self" needs the X-Conclave-Parent-Session header', 'invalid');
  const agent = await getAgent(id);
  if (!agent) throw new AgentStoreError(`Agent "${id}" not found`, 'not_found');
  return { agent, writer: 'human' };
}

function requirePermission(c: Caller, allowed: boolean, what: string): void {
  if (c.writer !== 'human' && !allowed) throw new AgentStoreError(`This agent is not allowed to ${what}`, 'forbidden');
}

export function registerAgentKnowledgeRoutes(app: FastifyInstance): void {
  type P = { Params: { id: string; name?: string }; Querystring: { target?: string; caseName?: string } };

  app.get<P>('/api/agents/:id/memory', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      const target = targetSchema.parse(req.query.target ?? 'memory');
      if (c.writer === 'agent' && c.freeTier && target !== 'memory') {
        throw new AgentStoreError('Free-tier workers only read their own memory', 'forbidden');
      }
      const caseName = c.writer === 'agent' ? c.caseName : caseNameSchema.parse(req.query.caseName);
      return { success: true, data: await readMemory(target, c.agent.id, caseName) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<P>('/api/agents/:id/memory', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      const b = MemoryWriteSchema.parse(req.body ?? {});
      if (c.writer === 'agent' && c.freeTier && b.target !== 'memory') {
        throw new AgentStoreError('Free-tier workers only write their own memory', 'forbidden');
      }
      requirePermission(
        c,
        b.target === 'user' ? c.agent.permissions.writeUser : c.agent.permissions.writeMemory,
        `write ${b.target} memory`
      );
      const caseName = c.writer === 'agent' ? c.caseName : b.caseName;
      if (c.writer === 'agent' && b.target !== 'project') await assertStaysHere(c.caseName, `${b.target} memory`);
      if (b.target === 'org' && c.writer === 'agent' && reportsOf(await orgForCase(caseName), c.agent.id).length === 0)
        throw new AgentStoreError('Only managers (agents with direct reports) write org memory', 'forbidden');
      if (b.target === 'project' && !caseName) throw new AgentStoreError('Project memory needs a case', 'invalid');
      const need = (v: string | undefined, k: string) => {
        if (v === undefined) throw new AgentStoreError(`"${k}" is required for op ${b.op}`, 'invalid');
        return v;
      };
      const change =
        b.op === 'add'
          ? { op: 'add' as const, text: need(b.text, 'text') }
          : b.op === 'replace'
            ? { op: 'replace' as const, match: need(b.match, 'match'), text: need(b.text, 'text') }
            : b.op === 'remove'
              ? { op: 'remove' as const, match: need(b.match, 'match') }
              : { op: 'set' as const, entries: b.entries ?? [] };
      if (change.op === 'set' && c.writer === 'agent')
        throw new AgentStoreError('Agents edit entry by entry', 'forbidden');
      const view = await mutateMemory(
        b.target,
        change,
        { writer: c.writer, session: c.sessionId },
        { agentId: c.agent.id, caseName }
      );
      return { success: true, data: view };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/agents/user-profile', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: await readMemory('user') };
  });
  app.put('/api/agents/user-profile', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const { entries } = z
        .object({ entries: z.array(z.string().max(5000)).max(200) })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: await mutateMemory('user', { op: 'set', entries }, { writer: 'human' }) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/agents/:id/soul', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      return { success: true, data: { text: await readSoul(c.agent.id) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  app.put<P>('/api/agents/:id/soul', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      if (c.writer !== 'human') throw new AgentStoreError('Only the user writes SOUL.md', 'forbidden');
      const { text } = z
        .object({ text: z.string().max(10_000) })
        .strict()
        .parse(req.body ?? {});
      await writeSoul(c.agent.id, text);
      return { success: true, data: { text: await readSoul(c.agent.id) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/agents/:id/skills', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      const all = await listSkills(c.agent.id, { includeShared: true });
      return { success: true, data: all.map(({ body: _b, ...meta }) => meta) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/agents/:id/skills/:name', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      const s = await getSkill(c.agent.id, req.params.name ?? '');
      if (!s || (c.writer === 'agent' && s.status !== 'active')) {
        reply.code(404);
        return createErrorResponse(ApiErrorCode.NOT_FOUND, `Skill "${req.params.name}" not found`);
      }
      // An agent loading a skill is a use (insights, curator); a human reading it is not.
      if (c.writer === 'agent') await noteSkillUse(c.agent.id, s.name).catch(() => {});
      const files = Object.keys(await readReferences(s.shared ? null : c.agent.id, s.name));
      return { success: true, data: { ...s, files } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<P>('/api/agents/:id/skills', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      requirePermission(c, c.agent.permissions.writeSkills, 'create skills');
      if (c.writer === 'agent') await assertStaysHere(c.caseName, 'a skill');
      const b = SkillCreateSchema.parse(req.body ?? {});
      if (b.shared && c.writer !== 'human')
        throw new AgentStoreError('Only the user publishes to the shared library', 'forbidden');
      const skill = await saveSkill(
        b.shared ? null : c.agent.id,
        { ...b, writer: c.writer, autoApprove: c.agent.permissions.autoApproveSkills },
        'create'
      );
      return { success: true, data: skill };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.patch<P>('/api/agents/:id/skills/:name', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      requirePermission(c, c.agent.permissions.writeSkills, 'edit skills');
      if (c.writer === 'agent') await assertStaysHere(c.caseName, 'a skill');
      const b = SkillPatchSchema.parse(req.body ?? {});
      const skill = await saveSkill(
        c.agent.id,
        { ...b, name: req.params.name ?? '', writer: c.writer, autoApprove: c.agent.permissions.autoApproveSkills },
        'patch'
      );
      return { success: true, data: skill };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<P>('/api/agents/:id/skills/:name/state', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      if (c.writer !== 'human')
        throw new AgentStoreError('Only the user approves, archives or pins skills', 'forbidden');
      const b = SkillStateSchema.parse(req.body ?? {});
      return { success: true, data: await setSkillState(c.agent.id, req.params.name ?? '', b, 'human') };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { q?: string; limit?: string } }>(
    '/api/agents/:id/search',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        const c = await resolveCaller(req, req.params.id);
        const q = z
          .string()
          .min(1)
          .max(500)
          .parse(req.query.q ?? '');
        const limit = z.coerce.number().int().min(1).max(25).default(8).parse(req.query.limit);
        const hits = await getMemoryProvider().search(c.agent.id, q, limit);
        return { success: true, data: c.writer === 'agent' ? await withoutSensitive(hits, c.caseName) : hits };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  app.post<P>('/api/agents/:id/summaries', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      const b = z
        .object({
          text: z.string().min(1).max(4000),
          sessionId: z.string().max(100).optional(),
          pinned: z.boolean().optional(),
        })
        .strict()
        .parse(req.body ?? {});
      const sessionId = c.sessionId ?? b.sessionId;
      if (!sessionId) throw new AgentStoreError('sessionId is required', 'invalid');
      const threat = firstThreatMessage(b.text, 'strict');
      if (threat) throw new AgentStoreError(threat, 'invalid');
      addSummary(c.agent.id, sessionId, b.text, { caseName: c.caseName, pinned: c.writer === 'human' && b.pinned });
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
