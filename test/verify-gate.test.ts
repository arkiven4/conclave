import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentsRoot, createAgent } from '../src/agents/agent-store.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import { setEstop } from '../src/agents/estop.js';
import { writeOrg, ORG_ROOT } from '../src/agents/org-store.js';
import { delegate, reportResult, workerPrompt, type DelegationDeps } from '../src/agents/delegation.js';
import { runVerifyCommand } from '../src/agents/verify-gate.js';

describe('verify-gate harness', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'conclave-verify-gate-'));
    await fs.rm(join(agentsRoot()), { recursive: true, force: true });
    resetConclaveDbForTests();
    await setEstop(false).catch(() => {});
  });

  afterEach(async () => {
    resetConclaveDbForTests();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('runVerifyCommand captures exit code and output tail', async () => {
    const ok = await runVerifyCommand('echo verify-ok', dir);
    expect(ok.ok).toBe(true);
    expect(ok.exitCode).toBe(0);
    expect(ok.outputTail).toContain('verify-ok');

    const bad = await runVerifyCommand('echo type-error >&2; exit 2', dir);
    expect(bad.ok).toBe(false);
    expect(bad.exitCode).toBe(2);
    expect(bad.outputTail).toContain('type-error');
  });

  it('requeues with verifyFeedback on failure, attaches evidence on pass, and fails after maxVerifyRetries', async () => {
    await createAgent({ id: 'lead', name: 'Lead', role: 'Lead', preferredCli: 'claude' });
    await createAgent({ id: 'worker', name: 'Worker', role: 'Worker', preferredCli: 'codex' });
    await writeOrg({ nodes: { lead: { reportsTo: ORG_ROOT }, worker: { reportsTo: 'lead' } } });

    let sessionSeq = 0;
    let verifyPass = false;
    const prompts: string[] = [];

    const deps: DelegationDeps = {
      async startWorker(task) {
        prompts.push(workerPrompt(task, 'Lead'));
        return { sessionId: `sess-${++sessionSeq}` };
      },
      sessionAlive: () => true,
      sessionCostUsd: () => 0,
      stopSession: async () => {},
      pickCli: async (_t, agent) => ({ cli: agent.preferredCli }),
      notify: () => {},
      maxVerifyRetries: 1,
      verifyResult: async () =>
        verifyPass
          ? { ok: true, command: 'npm test', exitCode: 0, outputTail: 'all passed', durationMs: 42 }
          : {
              ok: false,
              command: 'npm test',
              exitCode: 1,
              outputTail: 'FAIL src/foo.ts: expected 2 got 1',
              durationMs: 15,
            },
    };

    const { task } = await delegate(
      { from: 'lead', to: 'worker', title: 'Fix foo', brief: 'Update foo() to return 2' },
      deps
    );
    expect(task.state).toBe('running');
    expect(task.workerSessionId).toBe('sess-1');

    // Attempt 1 fails verification -> auto-requeued and restarted as sess-2 with error feedback
    const afterFirst = await reportResult(
      'sess-1',
      { status: 'done', summary: 'Updated foo', files: ['src/foo.ts'], evidence: [] },
      deps
    );
    expect(afterFirst.state).toBe('queued');
    expect(afterFirst.verifyFeedback).toContain('FAIL src/foo.ts: expected 2 got 1');
    expect(prompts.length).toBe(2);
    expect(prompts[1]).toContain('PREVIOUS ATTEMPT FAILED VERIFICATION');
    expect(prompts[1]).toContain('FAIL src/foo.ts: expected 2 got 1');

    // Attempt 2 passes verification -> done with verify evidence
    verifyPass = true;
    const afterSecond = await reportResult(
      'sess-2',
      { status: 'done', summary: 'Fixed foo', files: ['src/foo.ts'], evidence: [] },
      deps
    );
    expect(afterSecond.state).toBe('done');
    expect(afterSecond.verifyFeedback).toBeUndefined();
    expect(afterSecond.result?.evidence.some((e) => e.includes('[verify] npm test passed'))).toBe(true);

    // Exhausting maxVerifyRetries -> failed
    verifyPass = false;
    const { task: task2 } = await delegate(
      { from: 'lead', to: 'worker', title: 'Fix bar', brief: 'Update bar()' },
      deps
    );
    expect(task2.workerSessionId).toBe('sess-3');
    await reportResult('sess-3', { status: 'done', summary: 'Try 1', files: [], evidence: [] }, deps);
    const finalFail = await reportResult('sess-4', { status: 'done', summary: 'Try 2', files: [], evidence: [] }, deps);
    expect(finalFail.state).toBe('failed');
    expect(finalFail.reason).toContain('verify failed after 2 attempts');
  });
});
