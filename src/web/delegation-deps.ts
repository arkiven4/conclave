/**
 * @fileoverview The server side of Conclave delegation (src/agents/delegation.ts) and the usage monitor
 * (src/agents/usage-monitor.ts). Worker and probe sessions start through the SAME routes a user would use
 * (worktree create, POST /api/quick-start, POST /api/sessions), in-process, so every check those routes
 * make still applies. A background start (the watcher) has no request to borrow credentials from, so it
 * presents the server's own login (env), as `conclave agent` does.
 */
import fs from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { agentsRoot, getAgent, listAgents, recordAgentSession } from '../agents/agent-store.js';
import {
  enqueueJob,
  getMember,
  jobForSession,
  isMemberSessionId,
  memberOfSession,
  memberOnline,
  memberSessionAlive,
  presenceOf,
} from '../agents/hub-members.js';
import { buildSnapshot } from '../agents/snapshot.js';
import { skillIndex } from '../agents/skill-store.js';
import { workerPrompt, type DelegationDeps } from '../agents/delegation.js';
import { createPickCli, chainOf } from '../agents/auto-router.js';
import { freeModeApplies, isFreeChoice, isFreeCloudChoice, isPooledFree } from '../agents/free-mode.js';
import { sanitizeTextForFreeTier } from '../agents/free-providers.js';
import { isAllowedChoice } from '../agents/sensitive-data.js';
import { listWorkspaces } from '../agents/workspace-store.js';
import { ORG_ROOT } from '../agents/org-store.js';
import { benchSource, clearBench, createUsageMonitor, type UsageMonitor } from '../agents/usage-monitor.js';
import { classifyLimit } from '../agents/limit-rules.js';
import { getDataDir } from '../config/instance.js';
import { readCustomModelHosts } from '../custom-model-hosts.js';
import { detectUsageLimitPause } from '../usage-limit-patterns.js';
import { getLatestPlanUsage } from './plan-usage-latest.js';
import { modelPayload } from './routes/agent-routes.js';
import { SseEvent } from './sse-events.js';
import { internalHeader } from './conclave-auth.js';

interface Ctx {
  sessions: Map<string, { paneExit?: unknown; totalCost: number }>;
  broadcast(event: string, data: unknown): void;
  /** The pane's visible text, or null without a pane. */
  screen(sessionId: string): string | null;
}

/** Basic credentials of this server, when it has a password (single-user mode). */
export function internalAuthHeaders(): Record<string, string> {
  const pass = process.env.CONCLAVE_PASSWORD;
  // Multi-user mode has no shared password: this process signs its own calls (conclave-auth.ts).
  if (!pass) return internalHeader();
  const user = process.env.CONCLAVE_USERNAME || 'admin';
  return { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createConclaveRuntime(app: FastifyInstance, ctx: Ctx): { deps: DelegationDeps; monitor: UsageMonitor } {
  // Fastify refuses an empty body under a JSON content-type, so a bodyless call (DELETE) must not send one.
  const headers = (body?: unknown) =>
    body === undefined ? internalAuthHeaders() : { 'content-type': 'application/json', ...internalAuthHeaders() };
  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) => {
    const res = await app.inject({ method, url, headers: headers(payload), payload: payload as object | undefined });
    const json = res.json() as { success?: boolean; error?: string; data?: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    if (res.statusCode >= 400 || json.success === false) throw new Error(json.error ?? `HTTP ${res.statusCode}`);
    return json;
  };
  const post = async (url: string, payload: unknown) => (await call('POST', url, payload)).data ?? {};
  const stopSession = async (id: string) => {
    const member = memberOfSession(id);
    if (member) {
      if (getMember(member)) enqueueJob(member, { kind: 'stop', sessionId: id });
      return;
    }
    await app.inject({ method: 'DELETE', url: `/api/sessions/${encodeURIComponent(id)}`, headers: headers() });
  };

  /** A short session of the CLI in agents/_probe that types `/usage` and reads the screen, then closes. */
  async function probeUsageScreen(cli: string): Promise<string | null> {
    const dir = join(agentsRoot(), '_probe');
    await fs.mkdir(dir, { recursive: true });
    // The envelope's `data` holds the session; reading the top level found no id and leaked one session per probe.
    const created = (await post('/api/sessions', { workingDir: dir, mode: cli, name: `usage-probe-${cli}` }))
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
      const sender = task.from === ORG_ROOT ? 'the user' : ((await getAgent(task.from))?.name ?? task.from);
      const endpoints = await readCustomModelHosts(getDataDir()).catch(() => []);
      const freeCloud = isFreeCloudChoice(choice, endpoints);
      const rawPrompt = workerPrompt(task, sender);
      const firstPrompt = freeCloud ? sanitizeTextForFreeTier(rawPrompt) : rawPrompt;
      if (agent.host && agent.host !== 'local') {
        // P3 §6: the hub never connects to a member; the job waits for the member's long-poll.
        const m = getMember(agent.host);
        if (!m) throw new Error(`member ${agent.host} not found`);
        if (!memberOnline(m.id)) throw new Error(`member ${m.name} is offline`);
        const p = presenceOf(m.id)!;
        if (p.estop) throw new Error(`member ${m.name} has its emergency stop on`);
        if (!p.clis.includes(choice.cli)) throw new Error(`member ${m.name} does not allow ${choice.cli}`);
        const skills = await skillIndex(agent.id).catch(() => [] as string[]);
        const job = enqueueJob(m.id, {
          kind: 'start',
          agentId: agent.id,
          agentName: agent.name,
          taskId: task.id,
          cli: choice.cli,
          model: choice.model,
          endpoint: choice.endpoint,
          caseName: task.caseName,
          worktree: task.worktree,
          sessionName: `${agent.name}: ${task.title}`.slice(0, 128),
          snapshot: await buildSnapshot({
            agent,
            caseName: task.caseName,
            freeTier: freeCloud,
            extra: [{ title: 'Your skills (load one with skill_view before using it)', items: skills }],
          }),
          firstPrompt,
        });
        await recordAgentSession(job.sessionId, {
          agentId: agent.id,
          startedAt: Date.now(),
          mode: choice.cli,
          caseName: task.caseName,
          workingDir: `member:${m.name}`,
        });
        return { sessionId: job.sessionId };
      }
      let worktreePath: string | undefined;
      if (task.worktree) {
        if (!task.caseName) throw new Error('a worktree task needs a case');
        const wt = (await post(`/api/cases/${encodeURIComponent(task.caseName)}/worktrees`, { name: task.id })) as {
          worktree?: { path?: string };
        };
        worktreePath = wt.worktree?.path;
      }
      const data = await post('/api/quick-start', {
        agentId: agent.id,
        mode: choice.cli,
        ...(task.caseName ? { caseName: task.caseName } : {}),
        ...(task.worktree ? { worktree: task.id } : {}),
        sessionName: `${agent.name}: ${task.title}`.slice(0, 128),
        agentFirstPrompt: firstPrompt,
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
      if (isMemberSessionId(id)) return memberSessionAlive(id);
      const s = ctx.sessions.get(id);
      return !!s && !s.paneExit;
    },
    endReason: (id) => {
      const j = isMemberSessionId(id) ? jobForSession(id) : undefined;
      return j?.state === 'refused' ? `member refused: ${j.reason ?? 'no reason'}` : undefined;
    },
    sessionCostUsd: (id) => ctx.sessions.get(id)?.totalCost,
    stopSession,
    // Free mode, "No free cloud tiers here", and sensitive data limit what a task in that workspace may run on.
    pickCli: createPickCli(
      () => monitor.readings(),
      undefined,
      async (task, agent) => {
        const ws = (await listWorkspaces()).find((w) => w.caseName === task.caseName);
        const free = freeModeApplies(ws, agent.id) ? ws : undefined;
        const marked = ws?.sensitive ? ws : undefined;
        const noFreeCloud = ws?.noFreeCloudTiers ? ws : undefined;
        // Free cloud tiers are workers only: a lead or Personal assistant never falls back onto one.
        const notWorker = ws?.lead === agent.id || !!agent.permissions?.assistant;
        if (!free && !marked && !noFreeCloud && !notWorker) return undefined;
        const endpoints = await readCustomModelHosts(getDataDir());
        return (c) => {
          if (marked && !isAllowedChoice(c, marked, endpoints)) return 'sensitive data: not allowed here';
          if (noFreeCloud && isFreeCloudChoice(c, endpoints)) return 'no free cloud tiers here';
          if (notWorker && isFreeCloudChoice(c, endpoints)) return 'free cloud tiers are for workers only';
          return free && !isFreeChoice(c, endpoints, free.freeSources) ? 'free mode: not a $0 option' : undefined;
        };
      },
      async () => {
        const endpoints = await readCustomModelHosts(getDataDir());
        return (c) => isPooledFree(c, endpoints);
      }
    ),
    notify: (task, change) => ctx.broadcast(SseEvent.AgentTask, { task, change }),
    limitHit(id) {
      const text = ctx.screen(id);
      if (!text) return null;
      const claude = detectUsageLimitPause(text);
      if (claude)
        return { reason: claude.matched.slice(0, 200), resetAt: Math.max(claude.resetAt, Date.now() + 60_000) };
      // shortcut: the last screen lines only, so a worker discussing rate limits is not rerouted; a per-CLI pattern is better.
      return classifyLimit(text.trimEnd().split('\n').slice(-6).join('\n'));
    },
    bench: async (source, until, reason) => {
      await benchSource(source, until, reason);
      void monitor.refresh().catch(() => {});
    },
    unbench: (keys) => clearBench(keys),
  };
  return { deps, monitor };
}
