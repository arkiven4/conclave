/**
 * @fileoverview Conclave organization and delegation routes (BRAINSTORM.md P3 §1-§4).
 *
 * Human (refused with the X-Conclave-Parent-Session header):
 * - GET/PUT /api/org                       org chart + limits
 * - POST    /api/tasks { to, title, brief, caseName?, worktree?, deadlineMinutes?, budgetUsd? }
 * - POST    /api/tasks/:id/retry
 * - POST    /api/agents/usage/refresh       read every quota source now
 * - GET     /api/agents/usage               last readings (usage monitor, P3 §7b)
 * - GET/PUT /api/agents/quota               floors { minRemainingPct, sources }, benches; PUT { unbench } frees them
 * Human or agent:
 * - GET     /api/tasks                     the user: all; an agent: tasks it sent or received
 * - GET     /api/tasks/:id                 same scope
 * - POST    /api/tasks/:id/cancel          the user, or the agent that sent it
 * Agent (header names its session; the server resolves the agent):
 * - GET     /api/agents/self/team          agents it may hand work to (name, role, tier)
 * - POST    /api/agents/self/delegate { to, title, brief, worktree?, deadlineMinutes?, budgetUsd? }
 * - POST    /api/agents/self/report { status, summary, files?, evidence? }   the worker's answer
 *
 * Every guard is in src/agents/delegation.ts. Admin only in multi-user mode (agentGate).
 */
import { promises as fs } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentStoreError, getAgent, listAgents } from '../../agents/agent-store.js';
import {
  acceptTask,
  cancelTask,
  delegate,
  rejectTask,
  reportResult,
  tick,
  type DelegationDeps,
} from '../../agents/delegation.js';
import { delegatesOf, ORG_ROOT, readOrg, writeOrg } from '../../agents/org-store.js';
import {
  createWorkspace,
  deleteWorkspace,
  getWorkspace,
  listWorkspaces,
  orgForCase,
  updateWorkspace,
  updateWorkspaceLogo,
  WORKSPACE_ID_PATTERN,
} from '../../agents/workspace-store.js';
import { imageLogoType, WorkspaceLogoHashSchema, workspaceLogoPath } from '../../agents/workspace-logo.js';
import { applyTaskEvent, getTask, listTasks, type Task } from '../../agents/task-store.js';
import { readQuota, writeQuota, type UsageMonitor } from '../../agents/usage-monitor.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { withoutSensitive } from '../../agents/sensitive-data.js';
import { resolveCaller } from './agent-knowledge-routes.js';

const caseName = z
  .string()
  .regex(/^[a-zA-Z0-9_-]+$/)
  .max(100);
const DelegateSchema = z
  .object({
    to: z.string().max(40),
    title: z.string().trim().min(1).max(200),
    brief: z.string().trim().min(1).max(20_000),
    worktree: z.boolean().optional(),
    deadlineMinutes: z.number().int().min(1).max(1440).optional(),
    budgetUsd: z.number().min(0).max(1000).optional(),
  })
  .strict();
const HumanTaskSchema = DelegateSchema.extend({ caseName: caseName.optional() }).strict();

export function humanOnly(req: FastifyRequest, what: string): void {
  if (req.headers['x-conclave-parent-session']) throw new AgentStoreError(`Only the user ${what}`, 'forbidden');
}

/** Who is asking: 'human', or the agent of the calling session (its id + session). */
export async function asker(req: FastifyRequest): Promise<{ id: string; sessionId?: string; caseName?: string }> {
  if (!req.headers['x-conclave-parent-session']) return { id: ORG_ROOT };
  const c = await resolveCaller(req, 'self');
  return { id: c.agent.id, sessionId: c.sessionId, caseName: c.caseName };
}

const visible = (t: Task, who: string) => who === ORG_ROOT || t.from === who || t.to === who;

export function registerAgentOrgRoutes(app: FastifyInstance, deps: DelegationDeps, monitor?: UsageMonitor): void {
  if (!process.env.VITEST) {
    const timer = setInterval(() => void tick(deps).catch(() => {}), 15_000);
    // Human decision 2026-11-29: every quota source every 10 min, first read shortly after boot.
    const usage = setInterval(() => void monitor?.refresh().catch(() => {}), 10 * 60_000);
    const first = setTimeout(() => void monitor?.refresh().catch(() => {}), 30_000);
    for (const t of [timer, usage, first]) t.unref();
    app.addHook('onClose', async () => {
      clearInterval(timer);
      clearInterval(usage);
      clearTimeout(first);
    });
  }

  app.get('/api/agents/usage', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: monitor?.list() ?? [] };
  });

  app.post('/api/agents/usage/refresh', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'refreshes usage');
      return { success: true, data: (await monitor?.refresh()) ?? [] };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/agents/quota', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: await readQuota() };
  });

  app.put('/api/agents/quota', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'changes quota floors');
      const pct = z.number().min(0).max(100);
      const b = z
        .object({
          minRemainingPct: pct.optional(),
          sources: z.record(z.string().max(120), z.object({ minRemainingPct: pct }).strict()).optional(),
          unbench: z.array(z.string().max(200)).max(50).optional(),
        })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: await writeQuota(b) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/org', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      return { success: true, data: await readOrg() };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put('/api/org', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'edits the organization');
      return { success: true, data: await writeOrg(req.body ?? {}) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // ---- Workspaces (BRAINSTORM L step 3). Reading is open to agents; writes are the human's. ----
  type WsP = { Params: { id: string } };
  app.get('/api/workspaces', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      return { success: true, data: await listWorkspaces() };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  app.get<WsP>('/api/workspaces/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const ws = await getWorkspace(req.params.id);
      if (!ws) throw new AgentStoreError(`Workspace "${req.params.id}" not found`, 'not_found');
      return { success: true, data: ws };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  app.post('/api/workspaces', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'creates workspaces');
      const ws = await createWorkspace(req.body ?? {});
      reply.code(201);
      return { success: true, data: ws };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  app.put<WsP>('/api/workspaces/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'edits workspaces');
      return { success: true, data: await updateWorkspace(req.params.id, req.body ?? {}) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  const workspaceId = z.string().regex(WORKSPACE_ID_PATTERN);
  const imageParams = z.object({ id: workspaceId, hash: WorkspaceLogoHashSchema });
  app.get('/api/workspaces/:id/logo/:hash', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'reads workspace logos');
      const { id, hash } = imageParams.parse(req.params);
      const ws = await getWorkspace(id);
      if (ws?.logo.kind === 'image' && ws.logo.hash === hash) {
        const bytes = await fs.readFile(workspaceLogoPath(id, hash)).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'ENOENT') throw err;
          return undefined;
        });
        const contentType = bytes && imageLogoType(bytes);
        if (contentType) {
          return reply
            .type(contentType)
            .header('X-Content-Type-Options', 'nosniff')
            .header('Cache-Control', 'private, no-store')
            .send(bytes);
        }
      }
      throw new AgentStoreError('Workspace logo not found', 'not_found');
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  app.put<WsP>('/api/workspaces/:id/logo', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'edits workspaces');
      return { success: true, data: await updateWorkspaceLogo(workspaceId.parse(req.params.id), req.body) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  app.delete<WsP>('/api/workspaces/:id/logo', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'edits workspaces');
      return { success: true, data: await updateWorkspaceLogo(workspaceId.parse(req.params.id), { kind: 'initials' }) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  app.delete<WsP>('/api/workspaces/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'deletes workspaces');
      await deleteWorkspace(req.params.id);
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/tasks', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      const tasks = (await listTasks()).filter((t) => visible(t, who.id));
      return { success: true, data: who.id === ORG_ROOT ? tasks : await withoutSensitive(tasks, who.caseName) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/tasks/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      const t = await getTask(req.params.id);
      const shown = t && (who.id === ORG_ROOT || (await withoutSensitive([t], who.caseName)).length > 0);
      if (!t || !shown || !visible(t, who.id))
        throw new AgentStoreError(`Task ${req.params.id} not found`, 'not_found');
      return { success: true, data: t };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/tasks', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'creates a task here (agents use delegate)');
      const b = HumanTaskSchema.parse(req.body ?? {});
      return { success: true, data: await delegate({ ...b, from: ORG_ROOT }, deps) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/cancel', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      return { success: true, data: await cancelTask(req.params.id, who.id, deps) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/accept', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      const b = z
        .object({ note: z.string().max(1000).optional() })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: await acceptTask(req.params.id, who.id, b.note, deps) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/reject', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      const b = z
        .object({ reason: z.string().trim().min(1).max(1000).default('Result needs revision') })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: await rejectTask(req.params.id, who.id, b.reason, deps) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/retry', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'retries a task');
      const t = await applyTaskEvent(req.params.id, { type: 'retry', now: Date.now() });
      deps.notify(t, 'retried');
      void tick(deps).catch(() => {});
      return { success: true, data: t };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/agents/self/team', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      if (who.id === ORG_ROOT)
        throw new AgentStoreError('"self" needs the X-Conclave-Parent-Session header', 'invalid');
      const allowed = new Set(delegatesOf(await orgForCase(who.caseName), who.id));
      const team = (await listAgents())
        .filter((a) => allowed.has(a.id))
        .map((a) => ({ id: a.id, name: a.name, role: a.role, cli: a.preferredCli, tier: a.tier }));
      return { success: true, data: team };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/agents/self/delegate', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      if (who.id === ORG_ROOT)
        throw new AgentStoreError('"self" needs the X-Conclave-Parent-Session header', 'invalid');
      const b = DelegateSchema.parse(req.body ?? {});
      if (!(await getAgent(b.to))) throw new AgentStoreError(`Agent "${b.to}" not found`, 'not_found');
      const r = await delegate({ ...b, from: who.id, fromSessionId: who.sessionId, caseName: who.caseName }, deps);
      return { success: true, data: r };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/agents/self/report', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      if (!who.sessionId) throw new AgentStoreError('"self" needs the X-Conclave-Parent-Session header', 'invalid');
      return { success: true, data: await reportResult(who.sessionId, req.body ?? {}, deps) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
