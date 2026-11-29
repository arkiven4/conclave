/**
 * @fileoverview AgentMeet member side of hub + members (BRAINSTORM.md P3 §6). A member keeps no agent data:
 * it long-polls the hub for jobs, starts the CLI locally with the snapshot the hub built, and forwards every
 * agent call its sessions make (`/api/agents/self/*`, `/api/tasks*`) to the hub. Connection is member → hub only.
 *
 * - Config `member.json` (0600): hub URL, member token, and the LOCAL allowlist (CLIs, case names). The hub
 *   cannot widen it: a job outside it is refused and reported.
 * - Session map `member-sessions.json` (0600): local session id → hub job, so forwarding survives a restart.
 * - Hub offline: forwarded calls fail with "hub unreachable"; nothing is queued (a queue would need merging).
 *   Every hub job's snapshot is cached per agent (`member-snapshots/<agent>.md`, 0600, read-only copy), so the
 *   user can still start that agent here (`startOffline`, jobId `offline`): it starts with that memory, and any
 *   save is forwarded like always, so it fails with "hub unreachable" while the hub is down.
 * - Transcripts: at session end the pane output tail (not the CLI's own transcript) goes to the hub, capped.
 */
import { z } from 'zod';
import { dataPath } from '../config/instance.js';
import { AGENT_ID_PATTERN, AgentStoreError, readJsonFile, serialized, writeFileAtomic } from './agent-store.js';
import fs from 'node:fs/promises';
import type { MemberJob, StartJob } from './hub-members.js';
import { writeMcpConfig, writeSnapshot } from './snapshot.js';
import { ensureTurnEndHook } from './turn-end-hooks.js';

const name = z
  .string()
  .regex(/^[a-zA-Z0-9_.-]+$/)
  .max(100);
export const MemberConfigSchema = z
  .object({
    hubUrl: z
      .string()
      .url()
      .max(500)
      .refine((u) => /^https?:\/\//.test(u), 'http(s) only'),
    token: z.string().startsWith('amm_').max(200),
    clis: z.array(z.string().max(24)).max(20).default([]),
    cases: z.array(name).max(50).default([]),
  })
  .strict();
export type MemberConfig = z.infer<typeof MemberConfigSchema>;

const configPath = () => dataPath('member.json');
const sessionsPath = () => dataPath('member-sessions.json');

export async function readMemberConfig(): Promise<MemberConfig | undefined> {
  const raw = await readJsonFile(configPath());
  return raw ? MemberConfigSchema.parse(raw) : undefined;
}

/** Saves the config; a missing token keeps the stored one (the UI never reads it back). */
export function writeMemberConfig(input: unknown): Promise<MemberConfig | undefined> {
  return serialized(async () => {
    const body = (input ?? {}) as Record<string, unknown>;
    if (body.hubUrl === '' || body.hubUrl === null) {
      await writeFileAtomic(configPath(), 'null\n');
      return undefined;
    }
    const cur = await readMemberConfig().catch(() => undefined);
    const cfg = MemberConfigSchema.parse({ ...cur, ...body, token: body.token || cur?.token });
    await writeFileAtomic(configPath(), JSON.stringify(cfg, null, 2) + '\n');
    return cfg;
  });
}

export interface MemberSessionEntry {
  jobId: string;
  hubSessionId: string;
  agentId: string;
  taskId: string;
  /** Offline-started sessions only: what the hub needs to adopt it once it is back. */
  cli?: string;
  caseName?: string;
}
type SessionFile = Record<string, MemberSessionEntry>;
let sessionCache: SessionFile | null = null;

async function readSessions(): Promise<SessionFile> {
  sessionCache ??= ((await readJsonFile(sessionsPath())) as SessionFile | undefined) ?? {};
  return sessionCache;
}

export async function memberSessionFor(localSessionId: string): Promise<MemberSessionEntry | undefined> {
  return (await readSessions())[localSessionId];
}

function setSession(localId: string, entry: MemberSessionEntry | undefined): Promise<void> {
  return serialized(async () => {
    const all = { ...(await readSessions()) };
    if (entry) all[localId] = entry;
    else delete all[localId];
    await writeFileAtomic(sessionsPath(), JSON.stringify(all, null, 2) + '\n');
    sessionCache = all;
  });
}

/** jobId of a session the user started here from the cached snapshot; the hub never hears of it. */
export const OFFLINE_JOB = 'offline';
const cachedSnapshotPath = (agentId: string) => dataPath('member-snapshots', `${agentId}.md`);

export async function cachedSnapshot(agentId: string): Promise<string | undefined> {
  if (!AGENT_ID_PATTERN.test(agentId)) return undefined;
  return fs.readFile(cachedSnapshotPath(agentId), 'utf-8').catch(() => undefined);
}
export async function cachedAgents(): Promise<string[]> {
  const files = await fs.readdir(dataPath('member-snapshots')).catch(() => [] as string[]);
  return files.filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
}

/** Quick-start's `memberAgent` path: the hub's snapshot, the local MCP config and turn-end hook. */
export async function prepareMemberLaunch(
  sessionId: string,
  m: { jobId: string; hubSessionId: string; agentId: string; taskId: string; snapshot: string },
  launch: { mode: string; workingDir: string; local: boolean }
): Promise<void> {
  if (!(await readMemberConfig())) throw new AgentStoreError('This computer is not a member of a hub', 'forbidden');
  await setSession(sessionId, { jobId: m.jobId, hubSessionId: m.hubSessionId, agentId: m.agentId, taskId: m.taskId });
  await writeSnapshot(sessionId, m.snapshot);
  if (m.jobId !== OFFLINE_JOB && AGENT_ID_PATTERN.test(m.agentId)) {
    await fs.mkdir(dataPath('member-snapshots'), { recursive: true, mode: 0o700 });
    await writeFileAtomic(cachedSnapshotPath(m.agentId), m.snapshot);
  }
  await writeMcpConfig(sessionId);
  if (launch.local) await ensureTurnEndHook(launch.mode, launch.workingDir);
}

/** Paths a member session's agent call is forwarded on (everything else stays local). */
export const isForwardedAgentPath = (url: string) => /^\/api\/(v1\/)?(agents\/self\/|tasks(\/|\?|$))/.test(url);

export interface MemberDeps {
  /** In-process call to this server's own routes. */
  local(method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown): Promise<Record<string, unknown>>;
  sessionAlive(localId: string): boolean;
  transcriptOf(localId: string): string | null;
  localEstop(): boolean;
  fetch: typeof fetch;
  log?(msg: string): void;
}

export type MemberStatus = {
  state: 'off' | 'connected' | 'offline';
  lastError?: string;
  hubEstop?: boolean;
  at: number;
};

/** One request to the hub's member API. */
export async function hubCall(
  cfg: MemberConfig,
  f: typeof fetch,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
  timeoutMs = 20_000
): Promise<Response> {
  return f(new URL(path, cfg.hubUrl), {
    method,
    headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
}

const MAX_TRANSCRIPT = 2 * 1024 * 1024;

export function createMemberClient(deps: MemberDeps) {
  let status: MemberStatus = { state: 'off', at: Date.now() };
  let stopped = false;

  async function report(cfg: MemberConfig, jobId: string, state: string, reason?: string) {
    await hubCall(cfg, deps.fetch, 'POST', `/api/hub/m/jobs/${jobId}/status`, { state, reason }).catch(() => {});
  }

  async function endSession(cfg: MemberConfig, localId: string, e: MemberSessionEntry, reason: string) {
    if (e.jobId === OFFLINE_JOB) return setSession(localId, undefined);
    const text = deps.transcriptOf(localId);
    if (text)
      await hubCall(cfg, deps.fetch, 'POST', '/api/hub/m/transcripts', {
        sessionId: e.hubSessionId,
        text: text.slice(-MAX_TRANSCRIPT),
      }).catch(() => {});
    await report(cfg, e.jobId, 'ended', reason);
    await setSession(localId, undefined);
  }

  async function start(cfg: MemberConfig, job: StartJob, hubEstop: boolean): Promise<void> {
    const caseName = job.caseName ?? cfg.cases[0];
    const refuse = (why: string) => report(cfg, job.id, 'refused', why);
    if (hubEstop || deps.localEstop()) return refuse('emergency stop is on');
    if (!cfg.clis.includes(job.cli)) return refuse(`CLI ${job.cli} is not allowed on this member`);
    if (!caseName || !cfg.cases.includes(caseName))
      return refuse(`case ${caseName ?? '(none)'} is not allowed on this member`);
    try {
      if (job.worktree)
        await deps.local('POST', `/api/cases/${encodeURIComponent(caseName)}/worktrees`, { name: job.taskId });
      const res = await deps.local('POST', '/api/quick-start', {
        mode: job.cli,
        caseName,
        sessionName: job.sessionName,
        ...(job.worktree ? { worktree: job.taskId } : {}),
        memberAgent: {
          jobId: job.id,
          hubSessionId: job.sessionId,
          agentId: job.agentId,
          taskId: job.taskId,
          snapshot: job.snapshot,
        },
        agentFirstPrompt: job.firstPrompt,
        ...(job.endpoint
          ? { customModel: { endpointId: job.endpoint, modelId: job.model, confirmed: true, confirmedContext: true } }
          : job.model
            ? { model: job.model }
            : {}),
      });
      const data = (res.data ?? {}) as { sessionId?: string };
      if (!data.sessionId) return refuse('quick-start returned no session');
      await report(cfg, job.id, 'started');
    } catch (err) {
      return refuse(`could not start: ${(err as Error).message}`);
    }
  }

  async function stop(cfg: MemberConfig, hubSessionId: string, jobId: string): Promise<void> {
    // The start job's id is what the hub tracks; `jobId` (the stop job) only answers a session we never had.
    const all = await readSessions();
    const local = Object.entries(all).find(([, e]) => e.hubSessionId === hubSessionId);
    if (!local) return report(cfg, jobId, 'ended', 'no such session here');
    await endSession(cfg, local[0], local[1], 'stopped by hub');
    await deps.local('DELETE', `/api/sessions/${encodeURIComponent(local[0])}`).catch(() => {});
  }

  async function sweep(cfg: MemberConfig): Promise<void> {
    for (const [localId, e] of Object.entries(await readSessions()))
      if (!deps.sessionAlive(localId)) await endSession(cfg, localId, e, 'session ended');
  }

  /** Sessions started offline get a hub id once the hub answers, so their memory saves forward again. */
  async function adoptOffline(cfg: MemberConfig): Promise<void> {
    for (const [localId, e] of Object.entries(await readSessions())) {
      if (e.jobId !== OFFLINE_JOB || !e.cli || !deps.sessionAlive(localId)) continue;
      const res = await hubCall(cfg, deps.fetch, 'POST', '/api/hub/m/adopt', {
        agentId: e.agentId,
        cli: e.cli,
        ...(e.caseName ? { caseName: e.caseName } : {}),
      }).catch(() => undefined);
      const d = res?.ok ? ((await res.json()) as { data?: { jobId?: string; sessionId?: string } }).data : undefined;
      if (d?.jobId && d.sessionId) await setSession(localId, { ...e, jobId: d.jobId, hubSessionId: d.sessionId });
      else if (res?.status === 403)
        await setSession(localId, { ...e, cli: undefined }); // refused for good: stop asking
      else deps.log?.(`[agentmeet member] hub did not adopt offline session ${localId}: HTTP ${res?.status ?? '-'}`);
    }
  }

  /** One hello + long-poll round. Returns how long to wait before the next one. */
  async function round(): Promise<number> {
    const cfg = await readMemberConfig().catch(() => undefined);
    if (!cfg) {
      status = { state: 'off', at: Date.now() };
      return 30_000;
    }
    try {
      const hello = await hubCall(cfg, deps.fetch, 'POST', '/api/hub/m/hello', {
        clis: cfg.clis,
        cases: cfg.cases,
        estop: deps.localEstop(),
      });
      if (!hello.ok)
        throw new Error(hello.status === 401 || hello.status === 403 ? 'token refused by hub' : `HTTP ${hello.status}`);
      status = { state: 'connected', hubEstop: status.hubEstop, at: Date.now() };
      await sweep(cfg);
      await adoptOffline(cfg);
      const res = await hubCall(cfg, deps.fetch, 'GET', '/api/hub/m/jobs?wait=25000', undefined, {}, 40_000);
      if (!res.ok) throw new Error(`jobs HTTP ${res.status}`);
      const json = (await res.json()) as { data?: { jobs?: MemberJob[]; estop?: boolean } };
      const hubEstop = !!json.data?.estop;
      status = { state: 'connected', hubEstop, at: Date.now() };
      for (const j of json.data?.jobs ?? []) {
        if (j.kind === 'start') await start(cfg, j, hubEstop);
        else await stop(cfg, j.sessionId, j.id);
      }
      return 0;
    } catch (err) {
      status = { state: 'offline', lastError: (err as Error).message.slice(0, 200), at: Date.now() };
      deps.log?.(`[agentmeet member] hub unreachable: ${status.lastError}`);
      return 10_000;
    }
  }

  return {
    status: () => status,
    round,
    /** The user starts an agent here from its cached snapshot (the hub may be down); same local allowlist as a job. */
    async startOffline(b: { agentId: string; mode: string; caseName: string }): Promise<string> {
      const cfg = await readMemberConfig();
      if (!cfg) throw new AgentStoreError('This computer is not a member of a hub', 'forbidden');
      if (deps.localEstop()) throw new AgentStoreError('emergency stop is on', 'refused');
      if (!cfg.clis.includes(b.mode))
        throw new AgentStoreError(`CLI ${b.mode} is not allowed on this member`, 'refused');
      if (!cfg.cases.includes(b.caseName))
        throw new AgentStoreError(`case ${b.caseName} is not allowed on this member`, 'refused');
      const snapshot = await cachedSnapshot(b.agentId);
      if (!snapshot)
        throw new AgentStoreError(`No saved memory for agent "${b.agentId}" on this computer`, 'not_found');
      const res = await deps.local('POST', '/api/quick-start', {
        mode: b.mode,
        caseName: b.caseName,
        sessionName: `${b.agentId} (offline copy)`,
        memberAgent: { jobId: OFFLINE_JOB, hubSessionId: OFFLINE_JOB, agentId: b.agentId, taskId: '', snapshot },
      });
      const id = (res.data as { sessionId?: string } | undefined)?.sessionId;
      if (!id) throw new AgentStoreError('quick-start returned no session', 'refused');
      const e = await memberSessionFor(id);
      if (e) await setSession(id, { ...e, cli: b.mode, caseName: b.caseName });
      return id;
    },
    async run(): Promise<void> {
      while (!stopped) {
        const wait = await round();
        if (wait) await new Promise((r) => setTimeout(r, wait).unref?.());
      }
    },
    stop: () => void (stopped = true),
    /** Forwards one agent call of a member session to the hub. */
    async forward(localSessionId: string, method: string, url: string, body: unknown) {
      const cfg = await readMemberConfig();
      const e = await memberSessionFor(localSessionId);
      if (!cfg || !e) return undefined;
      try {
        const res = await hubCall(
          cfg,
          deps.fetch,
          method,
          `/api/hub/m/proxy${url.replace(/^\/api\/v1\//, '/api/')}`,
          method === 'GET' || method === 'DELETE' ? undefined : body,
          { 'x-hub-session': e.hubSessionId }
        );
        return { status: res.status, json: (await res.json().catch(() => ({}))) as unknown };
      } catch {
        return { status: 503, json: { success: false, error: 'hub unreachable', errorCode: 'OPERATION_FAILED' } };
      }
    },
  };
}
export type MemberClient = ReturnType<typeof createMemberClient>;
