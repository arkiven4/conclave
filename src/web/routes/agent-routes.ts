/**
 * @fileoverview Conclave persistent agent routes (docs/conclave/BRAINSTORM.md, P2).
 *
 * - GET    /api/agents                  list profiles
 * - POST   /api/agents                  create (id derived from name when absent); roleId applies that role pack
 * - GET    /api/agents/:id              profile + its sessions (live ones flagged)
 * - PATCH  /api/agents/:id              update (nested objects merge)
 * - DELETE /api/agents/:id              move to _trash (never rm)
 * - POST   /api/agents/:id/sessions     start a session as this agent: { caseName?, mode?, sessionName? }
 *                                       goes through POST /api/quick-start with `agentId`, so every
 *                                       quick-start check (capacity, grants, case rules) still applies.
 *                                       With { goal, finishLine?, maxIterations?, deadlineMinutes? } it goes
 *                                       through POST /api/ralph-loop/start instead (Ralph Loop + respawn);
 *                                       the goal watcher stops the loop at the deadline.
 * - GET    /api/agents/:id/insights      sessions, tokens, cost, reviews, skill use
 * - GET    /api/agents/:id/graph         skill + memory nodes, related/keyword edges
 * - GET/POST /api/agents/cli-mcp { cli, on }  register the conclave MCP server in a CLI's user config
 *                                       (capabilities.agentMcpRegister; human only, config backed up first)
 * - GET    /api/agents/backup            whole agents store as a JSON bundle (human only)
 * - POST   /api/agents/backup            restore a bundle: adds missing files, never overwrites (human only)
 * - POST   /api/agents/:id/seed { path | caseName }  memory from CLAUDE.md/AGENTS.md/auto-memory (human)
 * - GET    /api/roles                   the role catalogue (no SOUL text)
 * - POST   /api/agents/:id/role { roleId }  give an agent a role: adds what is missing (human only)
 * - GET    /api/agents/estop             emergency stop state
 * - POST   /api/agents/estop { on, reason? }  on: pause every agent session's respawn loop, end review
 *                                       forks, refuse new agent sessions; off: resume what it paused. Human only.
 *
 * Multi-user mode: admin only (agents are server-wide for now).
 * Storage: src/agents/agent-store.ts.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { isMultiUserMode } from '../../config/multiuser.js';
import {
  AGENT_ID_PATTERN,
  AgentCreateSchema,
  AgentStoreError,
  createAgent,
  deleteAgent,
  allAgentSessions,
  getAgent,
  listAgents,
  sessionsOfAgent,
  updateAgent,
  updateAgentSession,
} from '../../agents/agent-store.js';
import { requireAdmin } from '../route-helpers.js';
import { AGENT_TOKEN_HEADER } from '../conclave-auth.js';
import {
  CHARACTER_BODY_LIMIT,
  CharacterAsset,
  deleteCharacter,
  getCharacter,
  getCharacterImage,
  saveCharacter,
} from '../../agents/character-store.js';
import type { RespawnPort, SessionPort } from '../ports/index.js';
import { enabledCliIds, getCli } from '../../config/cli-registry/index.js';
import { cliTakesSessionModel } from '../../session.js';
import type { SessionMode } from '../../types/index.js';
import { cliMcpRegistered, setCliMcp } from '../../agents/cli-mcp.js';
import { isEstopActive, readEstop, setEstop } from '../../agents/estop.js';
import { cancelHeadlessRuns } from '../../agents/review.js';
import { agentGraph, agentInsights } from '../../agents/insights.js';
import { exportAgents, restoreAgents } from '../../agents/agent-backup.js';
import { applyRole, ROLE_GROUPS, requireRole, roleCatalog } from '../../agents/roles.js';
import { seedAgent } from '../../agents/agent-seed.js';
import { getCasesDir } from '../../config/cases-dir.js';
import { join } from 'node:path';

/** The model as quick-start takes it for this CLI: top-level `model` (claude) or `<legacyConfigField>.model`. */
export function modelPayload(mode: string, model: string | undefined): Record<string, unknown> {
  if (!model) return {};
  if (cliTakesSessionModel(mode as SessionMode)) return { model };
  const launch = getCli(mode)?.launch;
  if (launch?.legacyConfigField && launch.params.model) return { [launch.legacyConfigField]: { model } };
  throw new AgentStoreError(`"${mode}" takes no model choice`, 'invalid');
}

const StartSchema = z
  .object({
    caseName: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+$/)
      .optional(),
    mode: z.string().max(20).optional(),
    model: z
      .string()
      .max(100)
      .regex(/^[a-zA-Z0-9._:\-/]+$/)
      .optional(),
    sessionName: z.string().max(128).optional(),
    goal: z.string().min(1).max(20_000).optional(),
    finishLine: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,100}$/, 'finishLine: letters, digits, _ and - only')
      .optional(),
    maxIterations: z.number().int().min(1).max(1000).optional(),
    deadlineMinutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60)
      .optional(),
  })
  .strict();

const GOAL_TICK_MS = 30_000;

/** Stop goal loops past their deadline. Exported for tests; the route module runs it on a timer. */
export async function goalTick(ctx: SessionPort & RespawnPort, now = Date.now()): Promise<string[]> {
  const stopped: string[] = [];
  for (const e of await allAgentSessions().catch(() => [])) {
    if (!e.goal?.deadlineAt || e.goal.stoppedAt || e.goal.deadlineAt > now) continue;
    stopLoop(ctx, e.sessionId);
    await updateAgentSession(e.sessionId, { goal: { ...e.goal, stoppedAt: now, stopReason: 'deadline' } });
    stopped.push(e.sessionId);
  }
  return stopped;
}

/** End a session's autonomous loop; the pane (and its conversation) stays. True when a loop ran. */
function stopLoop(ctx: SessionPort & RespawnPort, sessionId: string): boolean {
  const controller = ctx.respawnControllers.get(sessionId);
  const ran = !!controller && controller.state !== 'stopped';
  controller?.stop();
  ctx.sessions.get(sessionId)?.ralphTracker.stopLoop();
  return ran;
}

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

export const characterParams = z.object({ id: z.string().regex(AGENT_ID_PATTERN) }).strict();

export function humanCharacterWrite(req: FastifyRequest, reply: FastifyReply): boolean {
  if (!agentGate(req, reply)) return false;
  if (req.headers[AGENT_TOKEN_HEADER] !== undefined || req.headers['x-conclave-parent-session'] !== undefined) {
    reply.code(403).send(createErrorResponse(ApiErrorCode.FORBIDDEN, 'Only the user changes an agent character'));
    return false;
  }
  return true;
}

export async function guardCharacterWrite(req: FastifyRequest, reply: FastifyReply) {
  if (!humanCharacterWrite(req, reply)) return reply;
}

export function registerAgentRoutes(app: FastifyInstance, ctx: SessionPort & RespawnPort): void {
  if (!process.env.VITEST) {
    const t = setInterval(() => void goalTick(ctx).catch(() => {}), GOAL_TICK_MS);
    t.unref();
    app.addHook('onClose', async () => clearInterval(t));
  }

  app.get('/api/agents/estop', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: { active: isEstopActive(), ...(await readEstop()) } };
  });

  app.post('/api/agents/estop', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      // From inside a pane this would let an agent lift a stop put on it.
      if (req.headers['x-conclave-parent-session'])
        throw new AgentStoreError('Only the user toggles the emergency stop', 'forbidden');
      const b = z
        .object({ on: z.boolean(), reason: z.string().max(500).optional() })
        .strict()
        .parse(req.body ?? {});
      if (b.on) {
        const prev = await readEstop();
        const paused = new Set(prev?.paused ?? []);
        for (const e of await allAgentSessions()) if (stopLoop(ctx, e.sessionId)) paused.add(e.sessionId);
        await setEstop(true, b.reason ?? prev?.reason ?? '', [...paused]);
        const cancelled = cancelHeadlessRuns();
        return { success: true, data: { active: true, paused: [...paused], cancelledRuns: cancelled } };
      }
      const prev = await readEstop();
      await setEstop(false);
      const resumed: string[] = [];
      for (const id of prev?.paused ?? []) {
        const controller = ctx.respawnControllers.get(id);
        if (!controller || !ctx.sessions.has(id)) continue;
        controller.resume();
        resumed.push(id);
      }
      return { success: true, data: { active: false, resumed } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/agents', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: await listAgents() };
  });

  app.post('/api/agents', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const body = AgentCreateSchema.parse(req.body ?? {});
      if (!body.roleId) return { success: true, data: await createAgent(body) };
      requireRole(body.roleId); // refuse before anything is created
      const created = await createAgent({ ...body, roleId: undefined });
      return { success: true, data: (await applyRole(created.id, body.roleId)).agent };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/roles', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    const roles = [...roleCatalog().values()].map(({ soul: _s, ...card }) => card);
    return { success: true, data: { groups: ROLE_GROUPS, roles } };
  });

  app.post<{ Params: { id: string } }>('/api/agents/:id/role', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclave-parent-session'])
        throw new AgentStoreError('Only the user gives an agent a role', 'forbidden');
      const { roleId } = z
        .object({ roleId: z.string().max(40) })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: await applyRole(req.params.id, roleId) };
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

  const imageParams = characterParams.extend({ asset: CharacterAsset, hash: z.string().regex(/^[a-f0-9]{64}$/) });
  app.get('/api/agents/:id/character', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const { id } = characterParams.parse(req.params);
      return reply.header('Cache-Control', 'no-store').send({ success: true, data: await getCharacter(id) });
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/agents/:id/character/:asset/:hash.webp', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const { id, asset, hash } = imageParams.parse(req.params);
      const bytes = await getCharacterImage(id, asset, hash);
      return reply
        .type('image/webp')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .send(bytes);
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put(
    '/api/agents/:id/character',
    { onRequest: guardCharacterWrite, bodyLimit: CHARACTER_BODY_LIMIT },
    async (req, reply) => {
      try {
        const { id } = characterParams.parse(req.params);
        return { success: true, data: await saveCharacter(id, req.body) };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  app.delete('/api/agents/:id/character', { onRequest: guardCharacterWrite }, async (req, reply) => {
    try {
      const { id } = characterParams.parse(req.params);
      await deleteCharacter(id);
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // MCP registration for CLIs that only read their user-level MCP config (capabilities.agentMcpRegister).
  app.get('/api/agents/cli-mcp', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    const ids = enabledCliIds().filter((id) => getCli(id)?.capabilities.agentMcpRegister);
    const data = await Promise.all(
      ids.map(async (cli) => ({ cli, name: getCli(cli)!.label, registered: await cliMcpRegistered(cli) }))
    );
    return { success: true, data };
  });

  app.post('/api/agents/cli-mcp', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      // It writes a CLI's real user config: the user's call, never an agent's.
      if (req.headers['x-conclave-parent-session'])
        throw new AgentStoreError("Only the user changes a CLI's MCP config", 'forbidden');
      const b = z
        .object({ cli: z.string().min(1).max(40), on: z.boolean() })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: await setCliMcp(b.cli, b.on) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // The whole store as one bundle: every memory entry is in it, so the user's call only.
  app.get('/api/agents/backup', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclave-parent-session'])
        throw new AgentStoreError('Only the user exports the agents store', 'forbidden');
      return { success: true, data: await exportAgents() };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/agents/backup', { bodyLimit: 60 * 1024 * 1024 }, async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers[AGENT_TOKEN_HEADER] !== undefined || req.headers['x-conclave-parent-session'] !== undefined)
        throw new AgentStoreError('Only the user restores the agents store', 'forbidden');
      const b = z
        .object({
          version: z.number().int(),
          createdAt: z.number().optional(),
          files: z.record(z.string(), z.string()),
        })
        .parse(req.body ?? {});
      return { success: true, data: await restoreAgents({ createdAt: 0, ...b }) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Seed memory from a folder's CLAUDE.md / AGENTS.md / Claude auto-memory (read only).
  app.post<{ Params: { id: string } }>('/api/agents/:id/seed', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclave-parent-session'])
        throw new AgentStoreError('Only the user seeds an agent', 'forbidden');
      const agent = await getAgent(req.params.id);
      if (!agent) throw new AgentStoreError(`Agent "${req.params.id}" not found`, 'not_found');
      const b = z
        .object({
          path: z.string().min(1).max(4096).optional(),
          caseName: z
            .string()
            .regex(/^[a-zA-Z0-9_-]+$/)
            .max(100)
            .optional(),
        })
        .strict()
        .refine((v) => v.path || v.caseName, 'Give a path or a caseName')
        .parse(req.body ?? {});
      const folder = b.path ?? join(getCasesDir(), b.caseName!);
      return { success: true, data: await seedAgent(agent, folder, b.caseName) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/agents/:id/insights', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const agent = await getAgent(req.params.id);
      if (!agent) throw new AgentStoreError(`Agent "${req.params.id}" not found`, 'not_found');
      const live = (id: string) => {
        const s = ctx.sessions.get(id);
        return s ? { inputTokens: s.inputTokens, outputTokens: s.outputTokens, totalCost: s.totalCost } : undefined;
      };
      return { success: true, data: await agentInsights(agent.id, live) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/agents/:id/graph', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const agent = await getAgent(req.params.id);
      if (!agent) throw new AgentStoreError(`Agent "${req.params.id}" not found`, 'not_found');
      return { success: true, data: await agentGraph(agent.id) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/agents/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclave-parent-session'] && (req.body as { permissions?: unknown } | null)?.permissions)
        throw new AgentStoreError('Only the user changes what an agent may do', 'forbidden');
      return {
        success: true,
        data: await updateAgent(req.params.id, (req.body ?? {}) as Parameters<typeof updateAgent>[1]),
      };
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
      // Re-enter quick-start (or Ralph start) in-process with the caller's own credentials, so it
      // applies the same auth and checks.
      const headers = {
        'content-type': 'application/json',
        ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
        ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
        ...(req.headers.host ? { host: req.headers.host } : {}),
      };
      const mode = body.mode ?? agent.preferredCli;
      const caseName = body.caseName ?? agent.preferredCase;
      if (!body.goal) {
        if (body.finishLine || body.maxIterations || body.deadlineMinutes)
          throw new AgentStoreError('finishLine, maxIterations and deadlineMinutes need a goal', 'invalid');
        const res = await app.inject({
          method: 'POST',
          url: '/api/quick-start',
          headers,
          payload: {
            agentId: agent.id,
            mode,
            caseName,
            sessionName: body.sessionName ?? agent.name,
            ...modelPayload(mode, body.model ?? agent.preferredModel),
          },
        });
        reply.code(res.statusCode);
        return res.json();
      }
      // A goal is Conclave's Ralph Loop, which runs the CLIs that declare `capabilities.ralph`.
      if (!getCli(mode)?.capabilities.ralph)
        throw new AgentStoreError(`Goals need a CLI with Ralph Loop support; "${mode}" has none`, 'invalid');
      const finishLine = body.finishLine ?? 'GOAL_COMPLETE';
      const res = await app.inject({
        method: 'POST',
        url: '/api/ralph-loop/start',
        headers,
        payload: {
          agentId: agent.id,
          ...(caseName ? { caseName } : {}),
          taskDescription: body.goal,
          completionPhrase: finishLine,
          maxIterations: body.maxIterations ?? 10,
          enableRespawn: true,
        },
      });
      const json = res.json() as { success?: boolean; data?: { sessionId?: string } };
      const sessionId = json.data?.sessionId;
      if (json.success && sessionId) {
        await updateAgentSession(sessionId, {
          goal: {
            text: body.goal.slice(0, 2000),
            finishLine,
            ...(body.deadlineMinutes ? { deadlineAt: Date.now() + body.deadlineMinutes * 60_000 } : {}),
          },
        });
      }
      reply.code(res.statusCode);
      return json;
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
