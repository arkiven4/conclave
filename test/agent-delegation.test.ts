import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { createAgent, agentsRoot } from '../src/agents/agent-store.js';
import { canDelegate, delegatesOf, orgSliceItems, OrgSchema, writeOrg, readOrg } from '../src/agents/org-store.js';
import { reduceTask, listTasks, type Task } from '../src/agents/task-store.js';
import { cancelTask, delegate, reportResult, tick, type DelegationDeps } from '../src/agents/delegation.js';
import { setEstop } from '../src/agents/estop.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';

function fakeDeps(over: Partial<DelegationDeps> = {}) {
  const alive = new Set<string>();
  const stopped: string[] = [];
  const changes: string[] = [];
  let n = 0;
  let clock = 1_000_000;
  const deps: DelegationDeps = {
    startWorker: async () => {
      const sessionId = `w-${++n}`;
      alive.add(sessionId);
      return { sessionId };
    },
    sessionAlive: (id) => alive.has(id),
    sessionCostUsd: () => 0,
    stopSession: async (id) => {
      stopped.push(id);
      alive.delete(id);
    },
    pickCli: async (_t, a) => ({ cli: a.preferredCli }),
    notify: (t, c) => changes.push(`${t.id}:${c}`),
    now: () => clock,
    ...over,
  };
  return { deps, alive, stopped, changes, advance: (ms: number) => (clock += ms) };
}

beforeEach(async () => {
  await fs.rm(join(agentsRoot()), { recursive: true, force: true });
  resetConclaveDbForTests();
  await setEstop(false).catch(() => {});
  for (const id of ['lead', 'analyst', 'coder', 'tester', 'other'])
    await createAgent({ id, name: id[0].toUpperCase() + id.slice(1) });
  await writeOrg({
    nodes: {
      lead: { reportsTo: 'human' },
      analyst: { reportsTo: 'lead' },
      coder: { reportsTo: 'lead' },
      tester: { reportsTo: 'coder' },
      other: { reportsTo: 'human' },
    },
    peers: [['analyst', 'coder']],
  });
});

describe('org chart', () => {
  it('delegates down and sideways only, refuses loops, and describes the slice', async () => {
    const org = await readOrg();
    expect(delegatesOf(org, 'lead').sort()).toEqual(['analyst', 'coder']);
    expect(canDelegate(org, 'analyst', 'coder')).toBe(true); // peer
    expect(canDelegate(org, 'analyst', 'lead')).toBe(false); // upward
    expect(canDelegate(org, 'analyst', 'tester')).toBe(false); // another manager's team
    expect(canDelegate(org, 'lead', 'lead')).toBe(false);
    expect(() => OrgSchema.parse({ nodes: { a: { reportsTo: 'b' } } })).not.toThrow();
    await expect(writeOrg({ nodes: { a: { reportsTo: 'b' }, b: { reportsTo: 'a' } } })).rejects.toThrow(/loop/);
    expect(org.limits).toEqual({ maxDepth: 2, maxConcurrentWorkers: 4, defaultDeadlineMinutes: 60 });
    const slice = orgSliceItems(org, 'coder', (id) => id.toUpperCase());
    expect(slice.join('\n')).toMatch(/report to LEAD \(lead\)[\s\S]*reports: TESTER[\s\S]*peers: ANALYST/);
  });
});

describe('task state machine', () => {
  const t: Task = {
    id: 't-aaaaaaaa',
    title: 'x',
    brief: 'b',
    from: 'human',
    to: 'lead',
    depth: 0,
    state: 'queued',
    attempts: 0,
    dedupeKey: 'k',
    createdAt: 1,
    updatedAt: 1,
    deadlineMinutes: 10,
  };
  it('takes only the events its state lists', () => {
    const r = reduceTask(t, { type: 'start', sessionId: 's', cli: 'claude', now: 5 });
    expect(r).toMatchObject({ state: 'running', attempts: 1, deadlineAt: 5 + 600_000 });
    expect(() =>
      reduceTask(t, { type: 'result', result: { status: 'done', summary: 's', files: [], evidence: [] }, now: 6 })
    ).toThrow(/queued/);
    const done = reduceTask(r, {
      type: 'result',
      result: { status: 'done', summary: 's', files: [], evidence: [] },
      now: 6,
    });
    expect(done.state).toBe('done');
    expect(() => reduceTask(done, { type: 'retry', now: 7 })).toThrow();
    const failed = reduceTask(r, { type: 'fail', reason: 'timeout', now: 7 });
    expect(reduceTask(failed, { type: 'retry', now: 8 }).state).toBe('queued');
    expect(reduceTask(r, { type: 'requeue', reason: 'limit', benchCli: 'claude', now: 9 })).toMatchObject({
      state: 'queued',
      triedClis: ['claude'],
    });
  });
});

describe('delegation', () => {
  it('guards: org rule, depth, duplicate; then report closes the worker', async () => {
    const f = fakeDeps();
    const a = await delegate({ from: 'human', to: 'lead', title: 'Plan', brief: 'Do the plan' }, f.deps);
    expect(a.task).toMatchObject({ state: 'running', depth: 0, workerSessionId: 'w-1' });
    const again = await delegate({ from: 'human', to: 'lead', title: 'Plan', brief: 'Do the plan' }, f.deps);
    expect(again).toMatchObject({ duplicate: true, task: { id: a.task.id } });

    await expect(delegate({ from: 'analyst', to: 'lead', title: 'x', brief: 'up' }, f.deps)).rejects.toThrow(/may not/);
    const b = await delegate(
      { from: 'lead', fromSessionId: 'w-1', to: 'coder', title: 'Code', brief: 'code it' },
      f.deps
    );
    expect(b.task).toMatchObject({ depth: 1, parentTaskId: a.task.id });
    const c = await delegate(
      { from: 'coder', fromSessionId: b.task.workerSessionId, to: 'tester', title: 'T', brief: 'test it' },
      f.deps
    );
    expect(c.task.depth).toBe(2);
    await writeOrg({ ...(await readOrg()), nodes: { ...(await readOrg()).nodes, other: { reportsTo: 'tester' } } });
    await expect(
      delegate(
        { from: 'tester', fromSessionId: c.task.workerSessionId, to: 'other', title: 'deep', brief: 'too deep' },
        f.deps
      )
    ).rejects.toThrow(/too deep/);

    const done = await reportResult(
      c.task.workerSessionId!,
      { status: 'done', summary: 'all green', files: ['a.ts'] },
      f.deps
    );
    expect(done).toMatchObject({ state: 'done', result: { summary: 'all green', evidence: [] } });
    expect(f.stopped).toContain(c.task.workerSessionId);
    await expect(reportResult('w-nope', { status: 'done', summary: 'x' }, f.deps)).rejects.toThrow(/not working/);
    await expect(cancelTask(b.task.id, 'analyst', f.deps)).rejects.toThrow(/sender/);
    expect((await cancelTask(b.task.id, 'lead', f.deps)).state).toBe('cancelled');
  });

  it('caps workers, then the watcher fails timeouts and lost workers, starts the queue, and e-stop cancels', async () => {
    const f = fakeDeps();
    for (let i = 0; i < 6; i++)
      await delegate({ from: 'human', to: 'coder', title: `t${i}`, brief: `b${i}`, deadlineMinutes: 1 }, f.deps);
    let all = await listTasks();
    expect(all.filter((t) => t.state === 'running')).toHaveLength(4);
    expect(all.filter((t) => t.state === 'queued')).toHaveLength(2);
    f.alive.delete('w-1');
    f.advance(61_000);
    const changed = await tick(f.deps);
    expect(changed).toHaveLength(4);
    all = await listTasks();
    expect(all.filter((t) => t.reason === 'timeout')).toHaveLength(3);
    // A lost worker is rerouted to the next chain entry (empty-output failover), not failed.
    expect(all.filter((t) => t.triedClis?.length === 1 && t.state === 'running')).toHaveLength(1);
    expect(all.filter((t) => t.state === 'running')).toHaveLength(3);
    await setEstop(true);
    await tick(f.deps);
    expect((await listTasks()).filter((t) => t.reason === 'estop')).toHaveLength(3);
    await expect(delegate({ from: 'human', to: 'coder', title: 'n', brief: 'n' }, f.deps)).rejects.toThrow(/Emergency/);
  });

  it('a start past an over-quota CLI is told as a reroute, with the reason on the task', async () => {
    const f = fakeDeps({ pickCli: async () => ({ cli: 'opencode', skipped: 'antigravity has 5% left (floor 20%)' }) });
    const r = await delegate({ from: 'human', to: 'coder', title: 'q', brief: 'q' }, f.deps);
    expect(r.task).toMatchObject({
      state: 'running',
      cli: 'opencode',
      reason: expect.stringMatching(/^rerouted to opencode: antigravity has 5%/),
    });
    expect(f.changes).toContain(`${r.task.id}:rerouted`);
  });

  it('a task whose every CLI is benched waits with a reason', async () => {
    const f = fakeDeps({ pickCli: async () => ({ hold: 'quota' }) });
    const r = await delegate({ from: 'human', to: 'coder', title: 'q', brief: 'q' }, f.deps);
    expect(r.task).toMatchObject({ state: 'queued', reason: 'quota' });
  });
});

describe('org memory and task history (P3 §9)', () => {
  it('records a finished task in the tasks table, in search, and in insights', async () => {
    const f = fakeDeps();
    const { task } = await delegate(
      { from: 'human', to: 'coder', title: 'Fix login', brief: 'the oauth callback 500s' },
      f.deps
    );
    await reportResult(task.workerSessionId!, { status: 'done', summary: 'patched redirect uri' }, f.deps);
    const { getTask } = await import('../src/agents/task-store.js');
    expect(await getTask(task.id)).toMatchObject({ state: 'done', result: { summary: 'patched redirect uri' } });
    const { searchAgentSessions } = await import('../src/agents/session-index.js');
    expect((await searchAgentSessions('coder', 'oauth callback')).map((h) => h.sessionId)).toContain(task.id);
    const { taskCounts } = await import('../src/agents/task-store.js');
    expect(await taskCounts('coder')).toMatchObject({ done: 1, given: 0 });
  });

  it('org memory reaches the snapshot of an agent in the org', async () => {
    const { mutateMemory, readMemory } = await import('../src/agents/memory-store.js');
    const { buildSnapshot } = await import('../src/agents/snapshot.js');
    const { getAgent } = await import('../src/agents/agent-store.js');
    await mutateMemory('org', { op: 'add', text: 'We ship on Fridays only after QA.' }, { writer: 'human', time: 1 });
    expect((await readMemory('org')).entries.map((e) => e.text)).toEqual(['We ship on Fridays only after QA.']);
    expect(await buildSnapshot({ agent: (await getAgent('coder'))! })).toContain('We ship on Fridays');
  });
});
