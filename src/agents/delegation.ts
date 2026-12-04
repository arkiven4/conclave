/**
 * @fileoverview Conclave delegation engine (BRAINSTORM.md P3 §3, §4, §8): turns a hand-off into a task,
 * starts a worker session for it, watches it, and records the structured result.
 *
 * All guards live here, never in a prompt: e-stop, the org rule (down and sideways only), the depth limit,
 * one open task per (sender, target, brief), and the worker cap (more tasks wait `queued`). The watcher
 * (`tick`) fails a task past its deadline or budget, or whose worker session is gone, cancels everything on
 * e-stop, and starts queued tasks when a slot frees. IO is injected (`DelegationDeps`) so tests drive it.
 */
import { AgentStoreError, getAgent, type AgentProfile } from './agent-store.js';
import { isEstopActive } from './estop.js';
import { canDelegate, readOrg, ORG_ROOT } from './org-store.js';
import { orgForCase, workspaceForCase } from './workspace-store.js';
import { benchKey, type LimitVerdict } from './limit-rules.js';
import { isFreeCloudChoice } from './free-mode.js';
import { verifyTaskResult, type VerifyRunResult } from './verify-gate.js';
import { getDataDir } from '../config/instance.js';
import { readCustomModelHosts } from '../custom-model-hosts.js';
import {
  applyTaskEvent,
  createTask,
  getTask,
  listTasks,
  TaskResultSchema,
  TERMINAL,
  type Task,
  type TaskResult,
} from './task-store.js';

export interface CliChoice {
  cli: string;
  model?: string;
  endpoint?: string;
  /** Why earlier chain entries were passed over (quota); set only when the router went past the first. */
  skipped?: string;
}

export interface DelegationDeps {
  /** Starts the agent's session for this task; returns its id. Throws with a reason. */
  startWorker(
    task: Task,
    agent: AgentProfile,
    choice: CliChoice
  ): Promise<{ sessionId: string; worktreePath?: string }>;
  /** Live and its agent not exited. */
  sessionAlive(sessionId: string): boolean;
  sessionCostUsd(sessionId: string): number | undefined;
  stopSession(sessionId: string): Promise<void>;
  /** Auto-router (P3 §7): which CLI to run, or why the task must wait. */
  pickCli(task: Task, agent: AgentProfile): Promise<CliChoice | { hold: string; exhausted?: boolean }>;
  notify(task: Task, change: string): void;
  /**
   * The worker's screen shows a limit (P3 §7b, limit-rules.ts): why, when it resets if the CLI said, and
   * its scope (one model, the task itself, or the source; backoff when no reset is known).
   */
  limitHit?(sessionId: string): (LimitVerdict & { resetAt?: number }) | null;
  /** Why a worker session ended, when its host said (a member's refusal). */
  endReason?(sessionId: string): string | undefined;
  /** Benches a key (source, or `source#model`) until `until`; undefined = exponential backoff. */
  bench?(key: string, until: number | undefined, reason: string): Promise<unknown>;
  /** A task on these keys succeeded: drop their bench and backoff level. */
  unbench?(keys: string[]): Promise<unknown>;
  /** Optional deterministic verify gate override (defaults to verifyTaskResult). */
  verifyResult?(task: Task, result: TaskResult): Promise<VerifyRunResult | null>;
  /** Max auto-requeues when deterministic verify fails (default 2). */
  maxVerifyRetries?: number;
  now?: () => number;
}

export interface DelegateInput {
  /** Agent id of the sender, or 'human'. */
  from: string;
  fromSessionId?: string;
  to: string;
  title: string;
  brief: string;
  caseName?: string;
  worktree?: boolean;
  deadlineMinutes?: number;
  budgetUsd?: number;
}

const now = (d: DelegationDeps) => (d.now ?? Date.now)();

/** Validates and records a hand-off, then tries to start it. */
export async function delegate(
  input: DelegateInput,
  deps: DelegationDeps
): Promise<{ task: Task; duplicate: boolean }> {
  if (await isEstopActive()) throw new AgentStoreError('Emergency stop is on: no new tasks', 'forbidden');
  const org = await orgForCase(input.caseName);
  if (!(await getAgent(input.to))) throw new AgentStoreError(`Agent "${input.to}" not found`, 'not_found');
  let depth = 0;
  let parentTaskId: string | undefined;
  if (input.from !== ORG_ROOT) {
    if (!canDelegate(org, input.from, input.to))
      throw new AgentStoreError(
        `"${input.from}" may not hand work to "${input.to}": only to its direct reports and peers`,
        'forbidden'
      );
    const parent = input.fromSessionId
      ? (await listTasks()).find((t) => t.workerSessionId === input.fromSessionId && t.state === 'running')
      : undefined;
    parentTaskId = parent?.id;
    depth = (parent?.depth ?? 0) + 1;
    if (depth > org.limits.maxDepth)
      throw new AgentStoreError(`Hand-off chain too deep (limit ${org.limits.maxDepth})`, 'forbidden');
  }
  const r = await createTask(
    {
      title: input.title,
      brief: input.brief,
      from: input.from,
      fromSessionId: input.fromSessionId,
      to: input.to,
      caseName: input.caseName,
      parentTaskId,
      depth,
      worktree: input.worktree,
      deadlineMinutes: input.deadlineMinutes ?? org.limits.defaultDeadlineMinutes,
      budgetUsd: input.budgetUsd,
    },
    now(deps)
  );
  if (!r.duplicate) deps.notify(r.task, 'created');
  await pump(deps);
  return { task: (await getTask(r.task.id)) ?? r.task, duplicate: r.duplicate };
}

let pumping: Promise<void> | undefined;
/** Starts queued tasks while worker slots are free (oldest first). One pump at a time. */
export function pump(deps: DelegationDeps): Promise<void> {
  pumping ??= (async () => {
    try {
      if (await isEstopActive()) return;
      const org = await readOrg();
      const all = await listTasks();
      let running = all.filter((t) => t.state === 'running').length;
      for (const t of all.filter((x) => x.state === 'queued').reverse()) {
        if (running >= org.limits.maxConcurrentWorkers) break;
        const agent = await getAgent(t.to);
        if (!agent) {
          deps.notify(await applyTaskEvent(t.id, { type: 'fail', reason: 'agent deleted', now: now(deps) }), 'failed');
          continue;
        }
        const choice = await deps.pickCli(t, agent);
        if ('hold' in choice) {
          if (choice.exhausted && t.triedClis?.length) {
            const reason = `${choice.hold}; last: ${t.reason ?? 'no reason'}`.slice(0, 500);
            deps.notify(await applyTaskEvent(t.id, { type: 'fail', reason, now: now(deps) }), 'failed');
            continue;
          }
          if (t.reason !== choice.hold)
            deps.notify(await applyTaskEvent(t.id, { type: 'hold', reason: choice.hold, now: now(deps) }), 'held');
          continue;
        }
        try {
          const w = await deps.startWorker(t, agent, choice);
          const next = await applyTaskEvent(t.id, {
            type: 'start',
            sessionId: w.sessionId,
            cli: choice.cli,
            model: choice.model,
            endpoint: choice.endpoint,
            worktreePath: w.worktreePath,
            note: choice.skipped
              ? `rerouted to ${choice.endpoint ?? choice.cli}: ${choice.skipped}`.slice(0, 500)
              : undefined,
            now: now(deps),
          });
          running++;
          deps.notify(next, choice.skipped ? 'rerouted' : 'started');
        } catch (err) {
          const reason = `could not start worker: ${(err as Error).message}`.slice(0, 500);
          deps.notify(await applyTaskEvent(t.id, { type: 'fail', reason, now: now(deps) }), 'failed');
        }
      }
    } finally {
      pumping = undefined;
    }
  })();
  return pumping;
}

/** Watcher pass: deadline, budget, lost worker, e-stop; then start what can start. Returns changed ids. */
export async function tick(deps: DelegationDeps): Promise<string[]> {
  const changed: string[] = [];
  const estop = await isEstopActive();
  const t0 = now(deps);
  for (const t of await listTasks()) {
    if (TERMINAL.has(t.state) || t.state === 'review') continue;
    let reason: string | undefined;
    let kind: 'cancel' | 'fail' = 'fail';
    if (estop) [reason, kind] = ['estop', 'cancel'];
    else if (t.state === 'running') {
      const sid = t.workerSessionId!;
      if (!deps.sessionAlive(sid)) {
        reason = deps.endReason?.(sid);
        if (!reason) {
          // 9router's empty-response failover: the entry gave nothing back, so the next one tries (not benched).
          const source = t.endpoint ?? t.cli ?? '';
          const next = await applyTaskEvent(t.id, {
            type: 'requeue',
            reason: `worker on ${source} ended without a result`,
            benchCli: t.model ? `${source}#${t.model}` : source,
            now: t0,
          });
          deps.notify(next, 'rerouted');
          changed.push(t.id);
          continue;
        }
      } else if (t.deadlineAt && t0 > t.deadlineAt) reason = 'timeout';
      else if (t.budgetUsd !== undefined && (deps.sessionCostUsd(sid) ?? 0) > t.budgetUsd) reason = 'budget';
    }
    if (!reason && t.state === 'running' && deps.limitHit) {
      const hit = deps.limitHit(t.workerSessionId!);
      if (hit) {
        // Another CLI of the chain takes the task over; the agent (memory, skills) stays the same.
        const source = t.endpoint ?? t.cli ?? '';
        const key = benchKey(source, t.model, hit.modelScoped);
        // A request-scoped refusal says nothing about the source: try the next entry, bench nothing.
        if (!hit.requestScoped) {
          const until = hit.resetAt ?? (hit.backoff ? undefined : t0 + (hit.cooldownMs ?? 60 * 60_000));
          await deps.bench?.(key, until, hit.reason).catch(() => {});
        }
        const next = await applyTaskEvent(t.id, {
          type: 'requeue',
          reason: `${hit.requestScoped ? 'refused' : 'limit'} on ${key}: ${hit.reason}`,
          benchCli: hit.requestScoped && t.model ? `${source}#${t.model}` : key,
          now: t0,
        });
        await deps.stopSession(t.workerSessionId!).catch(() => {});
        deps.notify(next, 'rerouted');
        changed.push(t.id);
        continue;
      }
    }
    if (!reason) continue;
    const next = await applyTaskEvent(t.id, { type: kind, reason, now: t0 });
    if (t.workerSessionId && deps.sessionAlive(t.workerSessionId))
      await deps.stopSession(t.workerSessionId).catch(() => {});
    deps.notify(next, kind === 'cancel' ? 'cancelled' : 'failed');
    changed.push(t.id);
  }
  if (!estop) await pump(deps);
  return changed;
}

/** The worker's `report_result`: only from the worker session of a running task. */
export async function reportResult(workerSessionId: string, raw: unknown, deps: DelegationDeps): Promise<Task> {
  const result: TaskResult = TaskResultSchema.parse(raw);
  const t = (await listTasks()).find((x) => x.workerSessionId === workerSessionId && x.state === 'running');
  if (!t) throw new AgentStoreError('This session is not working on a task', 'forbidden');

  if (result.status === 'done') {
    const verify = await (deps.verifyResult ? deps.verifyResult(t, result) : verifyTaskResult(t)).catch(() => null);
    if (verify) {
      if (!verify.ok) {
        const maxRetries = deps.maxVerifyRetries ?? 2;
        if (t.attempts <= maxRetries) {
          const next = await applyTaskEvent(t.id, {
            type: 'requeue',
            reason: `verify failed (${verify.command}, exit ${verify.exitCode})`,
            verifyFeedback: `Verification failed (${verify.command}, exit ${verify.exitCode}):\n${verify.outputTail}`,
            now: now(deps),
          });
          await deps.stopSession(workerSessionId).catch(() => {});
          deps.notify(next, 'rerouted');
          await pump(deps);
          return next;
        }
        const failed = await applyTaskEvent(t.id, {
          type: 'fail',
          reason: `verify failed after ${t.attempts} attempts (${verify.command}): ${verify.outputTail.slice(0, 300)}`,
          now: now(deps),
        });
        await deps.stopSession(workerSessionId).catch(() => {});
        deps.notify(failed, 'failed');
        await pump(deps);
        return failed;
      }
      if (result.evidence.length < 50) {
        result.evidence.push(`[verify] ${verify.command} passed (${verify.durationMs}ms)`.slice(0, 1000));
      }
    }
  }

  const endpoints = await readCustomModelHosts(getDataDir()).catch(() => []);
  const needsReview =
    result.status !== 'failed' &&
    isFreeCloudChoice({ cli: t.cli ?? '', endpoint: t.endpoint, model: t.model }, endpoints);
  const next = await applyTaskEvent(t.id, { type: 'result', result, needsReview, now: now(deps) });
  deps.notify(next, next.state);
  const source = t.endpoint ?? t.cli;
  if (source && result.status !== 'failed')
    await deps.unbench?.(t.model ? [source, `${source}#${t.model}`] : [source]).catch(() => {});
  await deps.stopSession(workerSessionId).catch(() => {});
  await pump(deps);
  return next;
}

async function assertReviewer(t: Task, by: string): Promise<void> {
  if (by === ORG_ROOT) return;
  const ws = await workspaceForCase(t.caseName).catch(() => undefined);
  const isLead = !!ws?.lead && ws.lead === by;
  if (by === t.to || (by !== t.from && !isLead)) {
    throw new AgentStoreError('Only the lead, sender, or user checks a worker result', 'forbidden');
  }
}

/** Lead or user accepts a free-tier worker's checked result, marking the task done. */
export async function acceptTask(
  id: string,
  by: string,
  note: string | undefined,
  deps: DelegationDeps
): Promise<Task> {
  const t = await getTask(id);
  if (!t) throw new AgentStoreError(`Task ${id} not found`, 'not_found');
  await assertReviewer(t, by);
  const next = await applyTaskEvent(id, { type: 'accept', note, now: now(deps) });
  deps.notify(next, 'done');
  await pump(deps);
  return next;
}

/** Lead or user rejects a free-tier worker's result, marking it failed with feedback. */
export async function rejectTask(id: string, by: string, reason: string, deps: DelegationDeps): Promise<Task> {
  const t = await getTask(id);
  if (!t) throw new AgentStoreError(`Task ${id} not found`, 'not_found');
  await assertReviewer(t, by);
  const next = await applyTaskEvent(id, { type: 'reject', reason, now: now(deps) });
  deps.notify(next, 'failed');
  await pump(deps);
  return next;
}

/** Cancel by the user, or by the agent that created it. */
export async function cancelTask(id: string, by: string, deps: DelegationDeps): Promise<Task> {
  const t = await getTask(id);
  if (!t) throw new AgentStoreError(`Task ${id} not found`, 'not_found');
  if (by !== ORG_ROOT && t.from !== by)
    throw new AgentStoreError('Only its sender or the user cancels a task', 'forbidden');
  const next = await applyTaskEvent(id, {
    type: 'cancel',
    reason: by === ORG_ROOT ? 'by user' : `by ${by}`,
    now: now(deps),
  });
  if (t.workerSessionId) await deps.stopSession(t.workerSessionId).catch(() => {});
  deps.notify(next, 'cancelled');
  await pump(deps);
  return next;
}

/** First prompt of a worker: the brief, and how to hand the answer back. */
export function workerPrompt(t: Task, senderName: string): string {
  return [
    `Conclave task ${t.id} from ${senderName}: ${t.title}`,
    '',
    t.brief,
    t.verifyFeedback ? `\nPREVIOUS ATTEMPT FAILED VERIFICATION — FIX THESE ERRORS:\n${t.verifyFeedback}` : '',
    '',
    'When finished (or blocked), call the `report_result` tool of the conclave MCP server exactly once with',
    '{status: done|partial|blocked|failed, summary (what you did and found, short), files (paths you changed or',
    'made), evidence (commands run, test output lines)}. Your sender reads only that, not this conversation.',
    t.deadlineMinutes ? `You have ${t.deadlineMinutes} minutes; the task is cancelled after that.` : '',
  ]
    .filter((l, i, a) => l || a[i - 1])
    .join('\n');
}
