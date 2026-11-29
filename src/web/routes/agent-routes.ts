/**
 * @fileoverview AgentMeet persistent agent routes (docs/agentmeet/BRAINSTORM.md, P2).
 *
 * - GET    /api/agents                  list profiles
 * - POST   /api/agents                  create (id derived from name when absent)
 * - GET    /api/agents/:id              profile + its sessions (live ones flagged)
 * - PATCH  /api/agents/:id              update (nested objects merge)
 * - DELETE /api/agents/:id              move to _trash (never rm)
 * - POST   /api/agents/:id/sessions     start a session as this agent: { caseName?, mode?, sessionName? }
 *                                       goes through POST /api/quick-start with `agentId`, so every
 *                                       quick-start check (capacity, grants, case rules) still applies.
 *
 * Multi-user mode: admin only (agents are server-wide for now).
 * Storage: src/agents/agent-store.ts.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { isMultiUserMode } from '../../config/multiuser.js';
import {
  AgentCreateSchema,
  AgentStoreError,
  AgentUpdateSchema,
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  sessionsOfAgent,
  updateAgent,
} from '../../agents/agent-store.js';
import { requireAdmin } from '../route-helpers.js';
import type { SessionPort } from '../ports/index.js';

const StartSchema = z
  .object({
    caseName: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+$/)
      .optional(),
    mode: z.string().max(20).optional(),
    sessionName: z.string().max(128).optional(),
  })
  .strict();

/** Map store errors to the envelope; anything else is rethrown to the route error handler. */
export function agentErrorReply(reply: FastifyReply, err: unknown) {
  if (err instanceof z.ZodError) {
    reply.code(400);
    return createErrorResponse(ApiErrorCode.INVALID_INPUT, err.issues[0]?.message ?? 'Invalid input');
  }
  if (err instanceof AgentStoreError) {
    const map = {
      not_found: [404, ApiErrorCode.NOT_FOUND],
      conflict: [409, ApiErrorCode.CONFLICT],
      invalid: [400, ApiErrorCode.INVALID_INPUT],
      refused: [409, ApiErrorCode.CONFLICT],
      forbidden: [403, ApiErrorCode.FORBIDDEN],
    } as const;
    const [status, code] = map[err.code];
    reply.code(status);
    return createErrorResponse(code, err.message);
  }
  throw err;
}

/** Admin-only in multi-user mode; returns false (reply already sent) when refused. */
export function agentGate(req: FastifyRequest, reply: FastifyReply): boolean {
  return !isMultiUserMode() || requireAdmin(req, reply);
}

export function registerAgentRoutes(app: FastifyInstance, ctx: SessionPort): void {
  app.get('/api/agents', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: await listAgents() };
  });

  app.post('/api/agents', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      return { success: true, data: await createAgent(AgentCreateSchema.parse(req.body ?? {})) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/agents/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const agent = await getAgent(req.params.id);
      if (!agent) {
        reply.code(404);
        return createErrorResponse(ApiErrorCode.NOT_FOUND, `Agent "${req.params.id}" not found`);
      }
      const sessions = (await sessionsOfAgent(agent.id)).map((s) => ({ ...s, live: ctx.sessions.has(s.sessionId) }));
      return { success: true, data: { ...agent, sessions } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/agents/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      return { success: true, data: await updateAgent(req.params.id, AgentUpdateSchema.parse(req.body ?? {})) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/agents/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      await deleteAgent(req.params.id);
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/sessions', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const body = StartSchema.parse(req.body ?? {});
      const agent = await getAgent(req.params.id);
      if (!agent) {
        reply.code(404);
        return createErrorResponse(ApiErrorCode.NOT_FOUND, `Agent "${req.params.id}" not found`);
      }
      // Re-enter quick-start in-process with the caller's own credentials, so it applies the same auth.
      const res = await app.inject({
        method: 'POST',
        url: '/api/quick-start',
        headers: {
          'content-type': 'application/json',
          ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
          ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
          ...(req.headers.host ? { host: req.headers.host } : {}),
        },
        payload: {
          agentId: agent.id,
          mode: body.mode ?? agent.preferredCli,
          caseName: body.caseName ?? agent.preferredCase,
          sessionName: body.sessionName ?? agent.name,
        },
      });
      reply.code(res.statusCode);
      return res.json();
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
