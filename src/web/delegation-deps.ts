/**
 * @fileoverview The server side of AgentMeet delegation (src/agents/delegation.ts) and the usage monitor
 * (src/agents/usage-monitor.ts). Worker and probe sessions start through the SAME routes a user would use
 * (worktree create, POST /api/quick-start, POST /api/sessions), in-process, so every check those routes
 * make still applies. A background start (the watcher) has no request to borrow credentials from, so it
 * presents the server's own login (env), as `codeman agent` does.
 */
import fs from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { agentsRoot, getAgent, listAgents } from '../agents/agent-store.js';
import { workerPrompt, type DelegationDeps } from '../agents/delegation.js';
import { createPickCli, chainOf } from '../agents/auto-router.js';
import { ORG_ROOT } from '../agents/org-store.js';
import { benchSource, createUsageMonitor, LIMIT_HIT_RE, type UsageMonitor } from '../agents/usage-monitor.js';
import { getDataDir } from '../config/instance.js';
import { readCustomModelHosts } from '../custom-model-hosts.js';
import { detectUsageLimitPause } from '../usage-limit-patterns.js';
import { getLatestPlanUsage } from './plan-usage-latest.js';
import { modelPayload } from './routes/agent-routes.js';
import { SseEvent } from './sse-events.js';

interface Ctx {
  sessions: Map<string, { paneExit?: unknown; totalCost: number }>;
  broadcast(event: string, data: unknown): void;
  /** The pane's visible text, or null without a pane. */
  screen(sessionId: string): string | null;
}

/** Basic credentials of this server, when it has a password (single-user mode). */
export function internalAuthHeaders(): Record<string, string> {
  const pass = process.env.CODEMAN_PASSWORD;
  if (!pass) return {};
  const user = process.env.CODEMAN_USERNAME || 'admin';
  return { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createAgentMeetRuntime(
  app: FastifyInstance,
  ctx: Ctx
): { deps: DelegationDeps; monitor: UsageMonitor } {
  const headers = () => ({ 'content-type': 'application/json', ...internalAuthHeaders() });
  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) => {
    const res = await app.inject({ method, url, headers: headers(), payload: payload as object | undefined });
    const json = res.json() as { success?: boolean; error?: string; data?: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    if (res.statusCode >= 400 || json.success === false) throw new Error(json.error ?? `HTTP ${res.statusCode}`);
    return json;
  };
  const post = async (url: string, payload: unknown) => (await call('POST', url, payload)).data ?? {};
  const stopSession = async (id: string) => {
    await app.inject({ method: 'DELETE', url: `/api/sessions/${encodeURIComponent(id)}`, headers: headers() });
  };

  /** A short session of the CLI in agents/_probe that types `/usage` and reads the screen, then closes. */
  async function probeUsageScreen(cli: string): Promise<string | null> {
    const dir = join(agentsRoot(), '_probe');
    await fs.mkdir(dir, { recursive: true });
    const created = (await call('POST', '/api/sessions', { workingDir: dir, mode: cli, name: `usage-probe-${cli}` }))
      .session as { id?: string } | undefined;
    const id = created?.id;
    if (!id) return null;
    try {
      await call('POST', `/api/sessions/${id}/interactive`, {});
      await call('GET', `/api/sessions/${id}/wait?until=idle&timeout=45000`).catch(() => {});
      await call('POST', `/api/sessions/${id}/input`, { input: '/usage\r' });
      await sleep(8000);
      return ctx.screen(id);
    } finally {
      await stopSession(id);
    }
  }

  const monitor = createUsageMonitor({
    planUsage: getLatestPlanUsage,
    endpoints: async () =>
      (await readCustomModelHosts(getDataDir())).map((h) => ({
        id: h.id,
        label: h.label,
        baseUrl: h.baseUrl,
        apiKey: h.apiKey,
      })),
    clisInUse: async () => [...new Set((await listAgents()).flatMap((a) => chainOf(a).map((c) => c.cli)))],
    probeUsageScreen,
    fetch,
    onChange: (readings) => ctx.broadcast(SseEvent.AgentUsage, { readings }),
  });

  const deps: DelegationDeps = {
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
    stopSession,
    pickCli: createPickCli(() => monitor.readings()),
    notify: (task, change) => ctx.broadcast(SseEvent.AgentTask, { task, change }),
    limitHit(id) {
      const text = ctx.screen(id);
      if (!text) return null;
      const claude = detectUsageLimitPause(text);
      if (claude)
        return { reason: claude.matched.slice(0, 200), resetAt: Math.max(claude.resetAt, Date.now() + 60_000) };
      // shortcut: the last screen lines only, so a worker discussing rate limits is not rerouted; a per-CLI pattern is better.
      const m = LIMIT_HIT_RE.exec(text.trimEnd().split('\n').slice(-6).join('\n'));
      return m ? { reason: m[0] } : null;
    },
    bench: async (source, until, reason) => {
      await benchSource(source, until, reason);
      void monitor.refresh().catch(() => {});
    },
  };
  return { deps, monitor };
}
