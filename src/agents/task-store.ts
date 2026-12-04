/**
 * @fileoverview Conclave delegated tasks (BRAINSTORM.md P3 §2): one row per task in conclave.db, changed
 * only through the pure `reduceTask()` and the store's serialized writer.
 *
 * States: queued → running → done | failed | cancelled; failed/cancelled → queued again on retry.
 * An event the table does not list for the current state is refused (409), never applied.
 */
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AGENT_ID_PATTERN, AgentStoreError, serialized } from './agent-store.js';
import { db } from './conclave-db.js';

export const TASK_STATES = ['queued', 'running', 'review', 'done', 'failed', 'cancelled'] as const;
export type TaskState = (typeof TASK_STATES)[number];
export const TERMINAL: ReadonlySet<TaskState> = new Set(['done', 'failed', 'cancelled']);

export const TaskResultSchema = z
  .object({
    status: z.enum(['done', 'partial', 'blocked', 'failed']),
    summary: z.string().min(1).max(4000),
    files: z.array(z.string().max(500)).max(100).default([]),
    evidence: z.array(z.string().max(1000)).max(50).default([]),
  })
  .strict();
export type TaskResult = z.infer<typeof TaskResultSchema>;

export interface Task {
  id: string;
  title: string;
  brief: string;
  /** Agent id, or 'human' for a task the user created. */
  from: string;
  fromSessionId?: string;
  to: string;
  caseName?: string;
  parentTaskId?: string;
  /** 0 = created by the user; each agent hand-off adds one. */
  depth: number;
  state: TaskState;
  reason?: string;
  worktree?: boolean;
  worktreePath?: string;
  deadlineMinutes?: number;
  deadlineAt?: number;
  budgetUsd?: number;
  workerSessionId?: string;
  cli?: string;
  model?: string;
  /** Custom endpoint the worker ran on (auto-router source). */
  endpoint?: string;
  /** Sources (endpoint id, else CLI id) tried and benched for this task (auto-router). */
  triedClis?: string[];
  result?: TaskResult;
  /** Deterministic verify-gate failure output fed to the next worker attempt. */
  verifyFeedback?: string;
  attempts: number;
  dedupeKey: string;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  endedAt?: number;
}

export type TaskEvent =
  | {
      type: 'start';
      sessionId: string;
      cli: string;
      model?: string;
      endpoint?: string;
      worktreePath?: string;
      /** Shown as the task's reason while it runs (a quota reroute). */
      note?: string;
      now: number;
    }
  | { type: 'result'; result: TaskResult; needsReview?: boolean; now: number }
  | { type: 'accept'; note?: string; now: number }
  | { type: 'reject'; reason: string; now: number }
  | { type: 'fail'; reason: string; now: number }
  | { type: 'cancel'; reason: string; now: number }
  | { type: 'hold'; reason: string; now: number }
  | { type: 'requeue'; reason: string; benchCli?: string; verifyFeedback?: string; now: number }
  | { type: 'retry'; now: number };

const ALLOWED: Record<TaskEvent['type'], readonly TaskState[]> = {
  start: ['queued'],
  result: ['running'],
  accept: ['review'],
  reject: ['review'],
  fail: ['queued', 'running'],
  cancel: ['queued', 'running', 'review'],
  hold: ['queued'],
  requeue: ['running'],
  retry: ['review', 'failed', 'cancelled'],
};

/** Pure: the next task, or throws a 'conflict' AgentStoreError for an event this state does not take. */
export function reduceTask(t: Task, e: TaskEvent): Task {
  if (!ALLOWED[e.type].includes(t.state))
    throw new AgentStoreError(`Task ${t.id} is ${t.state}; cannot ${e.type}`, 'conflict');
  const base = { ...t, updatedAt: e.now };
  switch (e.type) {
    case 'start':
      return {
        ...base,
        state: 'running',
        reason: e.note,
        workerSessionId: e.sessionId,
        cli: e.cli,
        model: e.model,
        endpoint: e.endpoint,
        worktreePath: e.worktreePath ?? t.worktreePath,
        startedAt: e.now,
        deadlineAt: t.deadlineMinutes ? e.now + t.deadlineMinutes * 60_000 : undefined,
        attempts: t.attempts + 1,
      };
    case 'result': {
      if (e.result.status === 'failed') {
        return {
          ...base,
          state: 'failed',
          reason: 'worker reported failure',
          result: e.result,
          verifyFeedback: undefined,
          endedAt: e.now,
        };
      }
      if (e.needsReview) {
        return {
          ...base,
          state: 'review',
          reason: 'waiting for lead to check result',
          result: e.result,
          verifyFeedback: undefined,
        };
      }
      return { ...base, state: 'done', reason: undefined, result: e.result, verifyFeedback: undefined, endedAt: e.now };
    }
    case 'accept':
      return { ...base, state: 'done', reason: e.note, endedAt: e.now };
    case 'reject':
      return { ...base, state: 'failed', reason: e.reason, endedAt: e.now };
    case 'fail':
      return { ...base, state: 'failed', reason: e.reason, endedAt: e.now };
    case 'cancel':
      return { ...base, state: 'cancelled', reason: e.reason, endedAt: e.now };
    case 'hold':
      return { ...base, reason: e.reason };
    case 'requeue':
      return {
        ...base,
        state: 'queued',
        reason: e.reason,
        workerSessionId: undefined,
        verifyFeedback: e.verifyFeedback,
        triedClis: e.benchCli ? [...new Set([...(t.triedClis ?? []), e.benchCli])] : t.triedClis,
      };
    case 'retry':
      return {
        ...base,
        state: 'queued',
        reason: undefined,
        result: undefined,
        verifyFeedback: undefined,
        endedAt: undefined,
        triedClis: [],
      };
  }
}

const TASK_ID_RE = /^t-[a-z0-9-]{8,40}$/;
const checkId = (id: string) => {
  if (!TASK_ID_RE.test(id)) throw new AgentStoreError('Invalid task id', 'invalid');
  return id;
};
const saveTask = (t: Task) => {
  db()
    .prepare(
      `INSERT OR REPLACE INTO tasks
        (id, case_name, state, from_agent, to_agent, dedupe_key, worker_session_id, created_at, updated_at, doc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      t.id,
      t.caseName ?? '',
      t.state,
      t.from,
      t.to,
      t.dedupeKey,
      t.workerSessionId ?? null,
      t.createdAt,
      t.updatedAt,
      JSON.stringify(t)
    );
};

export function dedupeKey(from: string, to: string, brief: string): string {
  return createHash('sha256').update(`${from}\0${to}\0${brief.trim()}`).digest('hex').slice(0, 32);
}

export async function getTask(id: string): Promise<Task | undefined> {
  const row = db().prepare('SELECT doc FROM tasks WHERE id = ?').get(checkId(id));
  return row ? (JSON.parse(row.doc as string) as Task) : undefined;
}

const MAX_LIST = 2000;
/** The newest MAX_LIST tasks, newest first. */
export async function listTasks(): Promise<Task[]> {
  return db()
    .prepare('SELECT doc FROM tasks ORDER BY created_at DESC, id LIMIT ?')
    .all(MAX_LIST)
    .map((r) => JSON.parse(r.doc as string) as Task);
}

export interface NewTask {
  title: string;
  brief: string;
  from: string;
  fromSessionId?: string;
  to: string;
  caseName?: string;
  parentTaskId?: string;
  depth: number;
  worktree?: boolean;
  deadlineMinutes?: number;
  budgetUsd?: number;
}

/** Creates a queued task, or returns the open task with the same sender, target and brief. */
export async function createTask(input: NewTask, now = Date.now()): Promise<{ task: Task; duplicate: boolean }> {
  if (!AGENT_ID_PATTERN.test(input.to)) throw new AgentStoreError('Invalid agent id', 'invalid');
  return serialized(async () => {
    const key = dedupeKey(input.from, input.to, input.brief);
    const openRow = db()
      .prepare("SELECT doc FROM tasks WHERE dedupe_key = ? AND state NOT IN ('done', 'failed', 'cancelled') LIMIT 1")
      .get(key);
    if (openRow) return { task: JSON.parse(openRow.doc as string) as Task, duplicate: true };
    const task: Task = {
      ...input,
      id: `t-${randomUUID().slice(0, 18)}`,
      state: 'queued',
      attempts: 0,
      dedupeKey: key,
      createdAt: now,
      updatedAt: now,
    };
    saveTask(task);
    return { task, duplicate: false };
  });
}

/** Applies one event under the store lock (read fresh, reduce, write). */
export function applyTaskEvent(id: string, event: TaskEvent): Promise<Task> {
  return serialized(async () => {
    const t = await getTask(id);
    if (!t) throw new AgentStoreError(`Task ${id} not found`, 'not_found');
    const next = reduceTask(t, event);
    saveTask(next);
    if (TERMINAL.has(next.state) && !TERMINAL.has(t.state)) await recordTaskHistory(next);
    return next;
  });
}

/**
 * P3 §9: a finished task goes into each agent's session search (title + brief + result), so "who did X
 * before" is findable. A failed index write never fails the task (the tasks table still holds it).
 */
async function recordTaskHistory(t: Task): Promise<void> {
  try {
    const { addSummary } = await import('./session-index.js');
    const text = `Task ${t.id} (${t.state}) from ${t.from} to ${t.to}: ${t.title}\n${t.brief.slice(0, 2000)}\n${t.result ? `Result: ${t.result.summary}` : (t.reason ?? '')}`;
    for (const agentId of new Set([t.to, t.from].filter((a) => a !== 'human')))
      addSummary(agentId, t.id, text, { caseName: t.caseName });
  } catch {
    /* search index unavailable: the task row still records it */
  }
}

/** Counts for insights: tasks an agent gave, and tasks it did by outcome. */
export async function taskCounts(
  agentId: string
): Promise<{ given: number; done: number; failed: number; cancelled: number; open: number }> {
  const d = db();
  const givenRow = d.prepare('SELECT COUNT(*) AS n FROM tasks WHERE from_agent = ?').get(agentId);
  const toRow = d
    .prepare(
      `SELECT
        SUM(CASE WHEN state = 'done' THEN 1 ELSE 0 END) AS done,
        SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN state = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
        SUM(CASE WHEN state NOT IN ('done', 'failed', 'cancelled') THEN 1 ELSE 0 END) AS open
       FROM tasks WHERE to_agent = ?`
    )
    .get(agentId);
  return {
    given: Number(givenRow?.n ?? 0),
    done: Number(toRow?.done ?? 0),
    failed: Number(toRow?.failed ?? 0),
    cancelled: Number(toRow?.cancelled ?? 0),
    open: Number(toRow?.open ?? 0),
  };
}

/** The running task a worker session is working on. */
export async function taskForWorker(sessionId: string): Promise<Task | undefined> {
  const row = db()
    .prepare("SELECT doc FROM tasks WHERE worker_session_id = ? AND state = 'running' LIMIT 1")
    .get(sessionId);
  return row ? (JSON.parse(row.doc as string) as Task) : undefined;
}
