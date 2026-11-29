/**
 * @fileoverview The server side of AgentMeet delegation (src/agents/delegation.ts): worker sessions are
 * started through the SAME routes a user would use (worktree create, POST /api/quick-start), in-process,
 * so every check those routes make still applies. A background start (the watcher) has no request to
 * borrow credentials from, so it presents the server's own login (env), as `codeman agent` does.
 */
import type { FastifyInstance } from 'fastify';
import { getAgent } from '../agents/agent-store.js';
import { workerPrompt, type DelegationDeps } from '../agents/delegation.js';
import { pickCli } from '../agents/auto-router.js';
import { ORG_ROOT } from '../agents/org-store.js';
import { modelPayload } from './routes/agent-routes.js';
import { SseEvent } from './sse-events.js';

interface Ctx {
  sessions: Map<string, { paneExit?: unknown; totalCost: number }>;
  broadcast(event: string, data: unknown): void;
}

/** Basic credentials of this server, when it has a password (single-user mode). */
export function internalAuthHeaders(): Record<string, string> {
  const pass = process.env.CODEMAN_PASSWORD;
  if (!pass) return {};
  const user = process.env.CODEMAN_USERNAME || 'admin';
  return { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` };
}

export function createDelegationDeps(app: FastifyInstance, ctx: Ctx): DelegationDeps {
  const headers = () => ({ 'content-type': 'application/json', ...internalAuthHeaders() });
  const post = async (url: string, payload: unknown) => {
    const res = await app.inject({ method: 'POST', url, headers: headers(), payload: payload as object });
    const json = res.json() as { success?: boolean; error?: string; data?: Record<string, unknown> };
    if (!json.success) throw new Error(json.error ?? `HTTP ${res.statusCode}`);
    return json.data ?? {};
  };
  return {
    async startWorker(task, agent, choice) {
      let worktreePath: string | undefined;
      if (task.worktree) {
        if (!task.caseName) throw new Error('a worktree task needs a case');
        const wt = (await post(`/api/cases/${encodeURIComponent(task.caseName)}/worktrees`, { name: task.id })) as {
          worktree?: { path?: string };
        };
        worktreePath = wt.worktree?.path;
      }
      const sender = task.from === ORG_ROOT ? 'the user' : ((await getAgent(task.from))?.name ?? task.from);
      const data = await post('/api/quick-start', {
        agentId: agent.id,
        mode: choice.cli,
        ...(task.caseName ? { caseName: task.caseName } : {}),
        ...(task.worktree ? { worktree: task.id } : {}),
        sessionName: `${agent.name}: ${task.title}`.slice(0, 128),
        agentFirstPrompt: workerPrompt(task, sender),
        ...(choice.endpoint
          ? {
              customModel: {
                endpointId: choice.endpoint,
                modelId: choice.model,
                confirmed: true,
                confirmedContext: true,
              },
            }
          : modelPayload(choice.cli, choice.model)),
      });
      const sessionId = data.sessionId;
      if (typeof sessionId !== 'string') throw new Error('quick-start returned no session');
      return { sessionId, worktreePath };
    },
    sessionAlive: (id) => {
      const s = ctx.sessions.get(id);
      return !!s && !s.paneExit;
    },
    sessionCostUsd: (id) => ctx.sessions.get(id)?.totalCost,
    async stopSession(id) {
      await app.inject({ method: 'DELETE', url: `/api/sessions/${encodeURIComponent(id)}`, headers: headers() });
    },
    pickCli,
    notify: (task, change) => ctx.broadcast(SseEvent.AgentTask, { task, change }),
  };
}
