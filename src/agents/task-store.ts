/**
 * @fileoverview AgentMeet delegated tasks (BRAINSTORM.md P3 §2): one JSON file per task under
 * `agents/_tasks/`, changed only through the pure `reduceTask()` and the store's serialized writer.
 *
 * States: queued → running → done | failed | cancelled; failed/cancelled → queued again on retry.
 * An event the table does not list for the current state is refused (409), never applied.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  AGENT_ID_PATTERN,
  AgentStoreError,
  agentsRoot,
  readJsonFile,
  serialized,
  writeFileAtomic,
} from './agent-store.js';

export const TASK_STATES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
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
  | { type: 'result'; result: TaskResult; now: number }
  | { type: 'fail'; reason: string; now: number }
  | { type: 'cancel'; reason: string; now: number }
  | { type: 'hold'; reason: string; now: number }
  | { type: 'requeue'; reason: string; benchCli?: string; now: number }
  | { type: 'retry'; now: number };

const ALLOWED: Record<TaskEvent['type'], readonly TaskState[]> = {
  start: ['queued'],
  result: ['running'],
  fail: ['queued', 'running'],
  cancel: ['queued', 'running'],
  hold: ['queued'],
  requeue: ['running'],
  retry: ['failed', 'cancelled'],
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
    case 'result':
      return {
        ...base,
        state: e.result.status === 'failed' ? 'failed' : 'done',
        reason: e.result.status === 'failed' ? 'worker reported failure' : undefined,
        result: e.result,
        endedAt: e.now,
      };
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
        triedClis: e.benchCli ? [...new Set([...(t.triedClis ?? []), e.benchCli])] : t.triedClis,
      };
    case 'retry':
      return { ...base, state: 'queued', reason: undefined, result: undefined, endedAt: undefined, triedClis: [] };
  }
}

const tasksDir = () => join(agentsRoot(), '_tasks');
const TASK_ID_RE = /^t-[a-z0-9-]{8,40}$/;
const taskPath = (id: string) => {
  if (!TASK_ID_RE.test(id)) throw new AgentStoreError('Invalid task id', 'invalid');
  return join(tasksDir(), `${id}.json`);
};

export function dedupeKey(from: string, to: string, brief: string): string {
  return createHash('sha256').update(`${from}\0${to}\0${brief.trim()}`).digest('hex').slice(0, 32);
}

export async function getTask(id: string): Promise<Task | undefined> {
  return (await readJsonFile(taskPath(id))) as Task | undefined;
}

// shortcut: lists by reading every file (newest MAX_LIST first), move to an index file past ~5k tasks.
const MAX_LIST = 2000;
export async function listTasks(): Promise<Task[]> {
  const names = (await fs.readdir(tasksDir()).catch(() => [] as string[])).filter((n) => n.endsWith('.json'));
  const out: Task[] = [];
  for (const n of names) {
    const t = (await readJsonFile(join(tasksDir(), n)).catch(() => undefined)) as Task | undefined;
    if (t?.id) out.push(t);
  }
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_LIST);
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
    const open = (await listTasks()).find((t) => t.dedupeKey === key && !TERMINAL.has(t.state));
    if (open) return { task: open, duplicate: true };
    const task: Task = {
      ...input,
      id: `t-${randomUUID().slice(0, 18)}`,
      state: 'queued',
      attempts: 0,
      dedupeKey: key,
      createdAt: now,
      updatedAt: now,
    };
    await writeFileAtomic(taskPath(task.id), JSON.stringify(task, null, 2));
    return { task, duplicate: false };
  });
}

/** Applies one event under the store lock (read fresh, reduce, write). */
export function applyTaskEvent(id: string, event: TaskEvent): Promise<Task> {
  return serialized(async () => {
    const t = await getTask(id);
    if (!t) throw new AgentStoreError(`Task ${id} not found`, 'not_found');
    const next = reduceTask(t, event);
    await writeFileAtomic(taskPath(id), JSON.stringify(next, null, 2));
    if (TERMINAL.has(next.state) && !TERMINAL.has(t.state)) await recordTaskHistory(next);
    return next;
  });
}

/**
 * P3 §9: one row per finished task in `_tasks/index.jsonl`, and the task in each agent's session search
 * (title + brief + result), so "who did X before" is findable. A failed index write never fails the task.
 */
async function recordTaskHistory(t: Task): Promise<void> {
  const row = {
    id: t.id,
    title: t.title,
    from: t.from,
    to: t.to,
    state: t.state,
    reason: t.reason,
    cli: t.cli,
    summary: t.result?.summary,
    endedAt: t.endedAt,
  };
  await fs.appendFile(join(tasksDir(), 'index.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 }).catch(() => {});
  try {
    const { addSummary } = await import('./session-index.js');
    const text = `Task ${t.id} (${t.state}) from ${t.from} to ${t.to}: ${t.title}\n${t.brief.slice(0, 2000)}\n${t.result ? `Result: ${t.result.summary}` : (t.reason ?? '')}`;
    for (const agentId of new Set([t.to, t.from].filter((a) => a !== 'human')))
      addSummary(agentId, t.id, text, { caseName: t.caseName });
  } catch {
    /* search index unavailable: the jsonl row still records it */
  }
}

/** Counts for insights: tasks an agent gave, and tasks it did by outcome. */
export async function taskCounts(
  agentId: string
): Promise<{ given: number; done: number; failed: number; cancelled: number; open: number }> {
  const all = await listTasks();
  const mine = all.filter((t) => t.to === agentId);
  return {
    given: all.filter((t) => t.from === agentId).length,
    done: mine.filter((t) => t.state === 'done').length,
    failed: mine.filter((t) => t.state === 'failed').length,
    cancelled: mine.filter((t) => t.state === 'cancelled').length,
    open: mine.filter((t) => !TERMINAL.has(t.state)).length,
  };
}

/** The running task a worker session is working on. */
export async function taskForWorker(sessionId: string): Promise<Task | undefined> {
  return (await listTasks()).find((t) => t.workerSessionId === sessionId && t.state === 'running');
}
