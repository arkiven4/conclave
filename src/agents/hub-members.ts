/**
 * @fileoverview Conclave hub side of hub + members (BRAINSTORM.md P3 §6, human decision 2026-11-29).
 *
 * - Members: conclave.db (kind `member`), one record per computer: id, name, SHA-256 of its token.
 *   The token (`amm_` + 32 random bytes) is shown once at creation; revoking deletes the record. Synchronous
 *   reads, because the auth middleware verifies a token on every member request.
 * - Presence (memory only): last seen, the CLIs and case names the member allows, its e-stop.
 * - Jobs (memory only): "start agent X on CLI C in case K" and "stop session S", long-polled by the member.
 *   A member session is known on the hub by a placeholder id `m-<member>-<job>`, recorded in the agent
 *   session map so the member's proxied agent calls resolve to the right agent.
 *   shortcut: jobs and presence are lost on a hub restart (running member tasks then fail as "worker session
 *   ended"); persist them if hub restarts during work become common.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AgentStoreError } from './agent-store.js';
import { deleteDoc, listDocs, putDoc } from './conclave-db.js';

export const MEMBER_TOKEN_PREFIX = 'amm_';
const MEMBER_ID_RE = /^mb-[a-z0-9]{8}$/;
const OFFLINE_AFTER_MS = 90_000;

export interface MemberRecord {
  id: string;
  name: string;
  hash: string;
  createdAt: number;
  /** MAC address(es) for Wake-on-LAN from the hub, comma separated; the user sets it. */
  wakeMac?: string;
}

export interface MemberPresence {
  lastSeen: number;
  clis: string[];
  cases: string[];
  estop: boolean;
  version?: string;
}

export interface StartJob {
  kind: 'start';
  id: string;
  /** Placeholder session id on the hub (`m-<member>-<job>`). */
  sessionId: string;
  agentId: string;
  agentName: string;
  taskId: string;
  cli: string;
  model?: string;
  endpoint?: string;
  caseName?: string;
  worktree?: boolean;
  sessionName: string;
  snapshot: string;
  firstPrompt: string;
}
export interface StopJob {
  kind: 'stop';
  id: string;
  sessionId: string;
}
export type MemberJob = StartJob | StopJob;

export type JobState = 'queued' | 'delivered' | 'started' | 'refused' | 'ended';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** Members, oldest first. A read per call: SQLite serves it from its page cache. */
function load(): MemberRecord[] {
  return listDocs<MemberRecord>('member').reverse();
}

export function listMembers(): MemberRecord[] {
  return load();
}

export function getMember(id: string): MemberRecord | undefined {
  return load().find((m) => m.id === id);
}

/** Creates a member; the token is returned once and never stored. */
export function createMember(name: string, now = Date.now()): { member: MemberRecord; token: string } {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new AgentStoreError('A member needs a name', 'invalid');
  const token = MEMBER_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  const member: MemberRecord = {
    id: `mb-${randomUUID().replace(/-/g, '').slice(0, 8)}`,
    name: clean,
    hash: sha256(token),
    createdAt: now,
  };
  putDoc('member', member.id, member, member.createdAt);
  return { member, token };
}

export function revokeMember(id: string): boolean {
  if (!deleteDoc('member', id)) return false;
  presence.delete(id);
  for (const w of waiters.get(id) ?? []) w([]);
  waiters.delete(id);
  return true;
}

/** The member a token belongs to, or undefined. */
export function verifyMemberToken(token: string | null | undefined): MemberRecord | undefined {
  if (!token?.startsWith(MEMBER_TOKEN_PREFIX)) return undefined;
  const h = Buffer.from(sha256(token), 'hex');
  return load().find((m) => {
    const mh = Buffer.from(m.hash, 'hex');
    return mh.length === h.length && timingSafeEqual(mh, h);
  });
}

// ── presence ──
const presence = new Map<string, MemberPresence>();

export function notePresence(id: string, p: Partial<Omit<MemberPresence, 'lastSeen'>>, now = Date.now()): void {
  const cur = presence.get(id) ?? { lastSeen: now, clis: [], cases: [], estop: false };
  presence.set(id, { ...cur, ...p, lastSeen: now });
}

export function presenceOf(id: string): MemberPresence | undefined {
  return presence.get(id);
}

export function memberOnline(id: string, now = Date.now()): boolean {
  const p = presence.get(id);
  return !!p && now - p.lastSeen < OFFLINE_AFTER_MS;
}

// ── jobs ──
const queues = new Map<string, MemberJob[]>();
const waiters = new Map<string, Array<(jobs: MemberJob[]) => void>>();
const jobStates = new Map<
  string,
  { member: string; state: JobState; reason?: string; job: MemberJob; at: number; updatedAt: number }
>();

export const placeholderSessionId = (memberId: string, jobId: string) => `m-${memberId}-${jobId}`;
export const isMemberSessionId = (id: string) => /^m-mb-[a-z0-9]{8}-/.test(id);
export const memberOfSession = (id: string) => (isMemberSessionId(id) ? id.slice(2, 13) : undefined);

export function enqueueJob(
  memberId: string,
  job: Omit<StartJob, 'id' | 'sessionId'> | { kind: 'stop'; sessionId: string }
): MemberJob {
  if (!MEMBER_ID_RE.test(memberId) || !getMember(memberId))
    throw new AgentStoreError(`Member ${memberId} not found`, 'not_found');
  const id = `j-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const full: MemberJob =
    job.kind === 'start' ? { ...job, id, sessionId: placeholderSessionId(memberId, id) } : { ...job, id };
  jobStates.set(id, { member: memberId, state: 'queued', job: full, at: Date.now(), updatedAt: Date.now() });
  const ws = waiters.get(memberId);
  if (ws?.length) {
    waiters.delete(memberId);
    jobStates.get(id)!.state = 'delivered';
    for (const w of ws) w([full]);
    return full;
  }
  queues.set(memberId, [...(queues.get(memberId) ?? []), full]);
  return full;
}

/**
 * A session the member started from its cached snapshot while the hub was down: give it a placeholder id
 * now, as an already-started job, so its agent calls are forwarded again. Nothing is delivered.
 */
export function adoptJob(
  memberId: string,
  b: { agentId: string; agentName: string; cli: string; caseName?: string }
): StartJob {
  if (!MEMBER_ID_RE.test(memberId) || !getMember(memberId))
    throw new AgentStoreError(`Member ${memberId} not found`, 'not_found');
  const id = `j-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const job: StartJob = {
    kind: 'start',
    id,
    sessionId: placeholderSessionId(memberId, id),
    agentId: b.agentId,
    agentName: b.agentName,
    taskId: '',
    cli: b.cli,
    caseName: b.caseName,
    sessionName: `${b.agentName} (offline copy)`,
    snapshot: '',
    firstPrompt: '',
  };
  jobStates.set(id, { member: memberId, state: 'started', job, at: Date.now(), updatedAt: Date.now() });
  return job;
}

/** Long-poll: queued jobs at once, else parks up to `waitMs`. */
export function takeJobs(memberId: string, waitMs: number, signal?: AbortSignal): Promise<MemberJob[]> {
  const q = queues.get(memberId);
  if (q?.length) {
    queues.delete(memberId);
    for (const j of q) jobStates.get(j.id)!.state = 'delivered';
    return Promise.resolve(q);
  }
  if (waitMs <= 0) return Promise.resolve([]);
  return new Promise((resolve) => {
    const done = (jobs: MemberJob[]) => {
      clearTimeout(timer);
      resolve(jobs);
    };
    const timer = setTimeout(() => {
      waiters.set(
        memberId,
        (waiters.get(memberId) ?? []).filter((w) => w !== done)
      );
      resolve([]);
    }, waitMs);
    timer.unref?.();
    signal?.addEventListener('abort', () => {
      waiters.set(
        memberId,
        (waiters.get(memberId) ?? []).filter((w) => w !== done)
      );
      done([]);
    });
    waiters.set(memberId, [...(waiters.get(memberId) ?? []), done]);
  });
}

/** The member reports a job's outcome; only its own jobs. */
export function reportJob(
  memberId: string,
  jobId: string,
  state: 'started' | 'refused' | 'ended',
  reason?: string
): void {
  const j = jobStates.get(jobId);
  if (!j || j.member !== memberId) throw new AgentStoreError(`Job ${jobId} not found`, 'not_found');
  j.state = state;
  j.reason = reason?.slice(0, 500);
  j.updatedAt = Date.now();
}

/** A member's jobs since this hub started (in memory only), newest first: its log on the Computers page. */
export function jobsOfMember(memberId: string, limit = 50) {
  return [...jobStates.entries()]
    .filter(([, j]) => j.member === memberId)
    .map(([id, j]) => ({
      id,
      kind: j.job.kind,
      state: j.state,
      reason: j.reason,
      at: j.at,
      updatedAt: j.updatedAt,
      ...(j.job.kind === 'start'
        ? { agentName: j.job.agentName, cli: j.job.cli, caseName: j.job.caseName, sessionName: j.job.sessionName }
        : { sessionId: j.job.sessionId }),
    }))
    .sort((a, b) => b.at - a.at)
    .slice(0, limit);
}

/** Sets or clears the member's Wake-on-LAN MAC list (already validated by the caller). */
export function setMemberWakeMac(id: string, wakeMac: string | undefined): MemberRecord {
  const m = getMember(id);
  if (!m) throw new AgentStoreError(`Member ${id} not found`, 'not_found');
  const next: MemberRecord = { ...m, wakeMac: wakeMac || undefined };
  if (!next.wakeMac) delete next.wakeMac;
  putDoc('member', m.id, next, m.createdAt);
  return next;
}

/** State of the start job behind a placeholder session id. */
export function jobForSession(sessionId: string): { state: JobState; reason?: string; job: StartJob } | undefined {
  for (const j of jobStates.values())
    if (j.job.kind === 'start' && j.job.sessionId === sessionId)
      return j as { state: JobState; reason?: string; job: StartJob };
  return undefined;
}

/** A member session counts as alive while its job is pending or started and the member is online. */
export function memberSessionAlive(sessionId: string, now = Date.now()): boolean {
  const j = jobForSession(sessionId);
  const m = memberOfSession(sessionId);
  if (!j || !m) return false;
  if (j.state === 'refused' || j.state === 'ended') return false;
  return memberOnline(m, now) || j.state === 'queued';
}

export function resetHubForTests(): void {
  presence.clear();
  queues.clear();
  waiters.clear();
  jobStates.clear();
}
