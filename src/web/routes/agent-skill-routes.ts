/**
 * @fileoverview Conclave skill lifecycle routes (BRAINSTORM.md P2 step 6). Same `self` + write gate
 * as agent-knowledge-routes.ts (`resolveCaller`): agents write only their own skills, humans do the rest.
 *
 * - GET  /api/agents/learned?limit=                     "What agents learned" feed (newest first)
 * - GET  /api/agents/:id/skills/:name/history           versions, newest first
 * - POST /api/agents/:id/skills/:name/revert { version }  restore as a new version (human)
 * - POST /api/agents/:id/skills/:name/share             copy into the shared library (human)
 * - GET  /api/agents/:id/skills/:name/file?file=references/x.md
 * - PUT  /api/agents/:id/skills/:name/file { file, content }  support file (agent: own, not pinned)
 * - GET  /api/agents/:id/skills/:name/export            { files: { "SKILL.md", "references/*" } }
 * - POST /api/agents/:id/skills/import { files, shared? }  always lands as a draft (human)
 * - POST /api/agents/:id/learn { text | sessionId | path, hint? }  background; GET for the last result
 * - POST /api/agents/:id/curate                         run the curator now (human, background)
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentStoreError } from '../../agents/agent-store.js';
import {
  SUPPORT_FILE_PATTERN,
  exportSkill,
  importSkill,
  readLearned,
  readReferences,
  getSkill,
  revertSkill,
  shareSkill,
  skillHistory,
  writeSkillReference,
} from '../../agents/skill-store.js';
import { type LearnSource, learnSkill, runCurator } from '../../agents/learning.js';
import { assertStaysHere } from '../../agents/sensitive-data.js';
import { getErrorMessage } from '../../types.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { resolveCaller } from './agent-knowledge-routes.js';

const LearnSchema = z
  .object({
    text: z.string().min(1).max(60_000).optional(),
    sessionId: z.string().min(1).max(100).optional(),
    path: z.string().min(1).max(4096).optional(),
    hint: z.string().max(500).optional(),
  })
  .strict()
  .refine(
    (b) => [b.text, b.sessionId, b.path].filter(Boolean).length === 1,
    'Give exactly one of text, sessionId, path'
  );

const ImportSchema = z
  .object({
    files: z
      .record(z.string().max(80), z.string().max(20_000))
      .refine((f) => Object.keys(f).length <= 21, 'Too many files'),
    shared: z.boolean().optional(),
  })
  .strict();

type LearnState = { state: 'running' | 'done' | 'failed'; at: number; name?: string; error?: string };
const learnStates = new Map<string, LearnState>();

export function registerAgentSkillRoutes(app: FastifyInstance): void {
  type P = { Params: { id: string; name: string } };
  const human = (writer: string, what: string) => {
    if (writer !== 'human') throw new AgentStoreError(`Only the user can ${what}`, 'forbidden');
  };

  app.get<{ Querystring: { limit?: string } }>('/api/agents/learned', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    const limit = z.coerce.number().int().min(1).max(500).default(50).parse(req.query.limit);
    return { success: true, data: await readLearned(limit) };
  });

  app.get<P>('/api/agents/:id/skills/:name/history', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      return { success: true, data: await skillHistory(c.agent.id, req.params.name) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<P>('/api/agents/:id/skills/:name/revert', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      human(c.writer, 'revert a skill');
      const { version } = z
        .object({ version: z.number().int().min(1) })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: await revertSkill(c.agent.id, req.params.name, version) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<P>('/api/agents/:id/skills/:name/share', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      human(c.writer, 'share a skill');
      return { success: true, data: await shareSkill(c.agent.id, req.params.name) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P & { Querystring: { file?: string } }>('/api/agents/:id/skills/:name/file', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      const file = z
        .string()
        .regex(SUPPORT_FILE_PATTERN)
        .parse(req.query.file ?? '');
      const s = await getSkill(c.agent.id, req.params.name);
      if (!s || (c.writer === 'agent' && s.status !== 'active'))
        throw new AgentStoreError('Skill not found', 'not_found');
      const text = (await readReferences(s.shared ? null : c.agent.id, req.params.name))[file];
      if (text === undefined) throw new AgentStoreError(`No ${file}`, 'not_found');
      return { success: true, data: { file, content: text } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put<P>('/api/agents/:id/skills/:name/file', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      if (c.writer !== 'human' && !c.agent.permissions.writeSkills)
        throw new AgentStoreError('This agent is not allowed to edit skills', 'forbidden');
      if (c.writer === 'agent') await assertStaysHere(c.caseName, 'a skill');
      const b = z
        .object({ file: z.string().regex(SUPPORT_FILE_PATTERN), content: z.string().min(1).max(20_000) })
        .strict()
        .parse(req.body ?? {});
      await writeSkillReference(c.agent.id, req.params.name, b.file, b.content, c.writer);
      return { success: true, data: { file: b.file } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/agents/:id/skills/:name/export', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      human(c.writer, 'export skills');
      return { success: true, data: { files: await exportSkill(c.agent.id, req.params.name) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/skills/import', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      human(c.writer, 'import skills');
      const b = ImportSchema.parse(req.body ?? {});
      return { success: true, data: await importSkill(b.shared ? null : c.agent.id, b.files, 'human') };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/learn', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      const b = LearnSchema.parse(req.body ?? {});
      // A local path reads the server's disk: the user's call, never an agent's.
      if (b.path) human(c.writer, 'learn from a local path');
      if (learnStates.get(c.agent.id)?.state === 'running')
        throw new AgentStoreError('A learn is already running', 'refused');
      const src: LearnSource = b.text ? { text: b.text } : b.sessionId ? { sessionId: b.sessionId } : { path: b.path! };
      learnStates.set(c.agent.id, { state: 'running', at: Date.now() });
      void learnSkill(c.agent, src, b.hint).then(
        (r) => learnStates.set(c.agent.id, { state: 'done', at: Date.now(), name: r.name }),
        (err) => learnStates.set(c.agent.id, { state: 'failed', at: Date.now(), error: getErrorMessage(err) })
      );
      reply.code(202);
      return { success: true, data: { started: true } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/agents/:id/learn', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      return { success: true, data: learnStates.get(c.agent.id) ?? null };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/curate', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const c = await resolveCaller(req, req.params.id);
      human(c.writer, 'run the curator');
      void runCurator(c.agent).catch((err) => console.warn(`[agents] curator: ${getErrorMessage(err)}`));
      reply.code(202);
      return { success: true, data: { started: true } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
