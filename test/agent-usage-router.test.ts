import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { agentsRoot, createAgent, getAgent } from '../src/agents/agent-store.js';
import {
  benchSource,
  createUsageMonitor,
  parseOpenRouterKey,
  parseUsageScreen,
  readingsFromPlanUsage,
  type UsageReading,
} from '../src/agents/usage-monitor.js';
import { createPickCli } from '../src/agents/auto-router.js';
import { delegate, tick, type DelegationDeps } from '../src/agents/delegation.js';
import { listTasks, type Task } from '../src/agents/task-store.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  resetConclaveDbForTests();
});

describe('usage readers', () => {
  it('takes the tightest window of each plan-usage part', () => {
    const r = readingsFromPlanUsage(
      {
        fiveHour: { usedPercentage: 20, resetAt: 1 },
        sevenDay: { usedPercentage: 85, resetAt: 2 },
        codex: { sevenDay: { usedPercentage: 93, resetAt: 3 } },
        copilot: { monthly: { usedPercentage: 1, resetAt: 4, used: 1, limit: 200 } },
      },
      9
    );
    expect(r.map((x) => [x.source, x.remainingPct, x.resetsAt])).toEqual([
      ['claude', 15, 2],
      ['codex', 7, 3],
      ['copilot', 99, 4],
    ]);
    expect(readingsFromPlanUsage(null, 0)).toEqual([]);
  });

  it('reads /usage screens and the OpenRouter key answer', () => {
    expect(parseUsageScreen('Weekly  40% used\n5-hour 92% left')).toBe(60);
    expect(parseUsageScreen('Included: 12.5% used · Auto 3% used')).toBe(87.5);
    // agy 1.5.20 Models & Quota
    expect(
      parseUsageScreen(
        'GEMINI MODELS\n  Weekly Limit Remaining\n    [█████░] 98.57%\n  Five Hour Limit Remaining\n    [████░░] 95.37%\n' +
          'CLAUDE AND GPT MODELS\n  Weekly Limit Remaining\n    [██░░░░] 50.00%'
      )
    ).toBe(50);
    expect(parseUsageScreen('nothing here 300% used')).toBeUndefined();
    expect(parseOpenRouterKey({ data: { free_model_daily_requests: { used: 40, limit: 50, remaining: 10 } } })).toEqual(
      {
        remainingPct: 20,
        note: '10/50 free requests today',
      }
    );
    expect(parseOpenRouterKey({ data: {} }).remainingPct).toBeUndefined();
  });

  it('sends the OpenRouter key only to openrouter.ai and reads a local endpoint as up/down', async () => {
    const urls: string[] = [];
    const m = createUsageMonitor({
      planUsage: () => null,
      endpoints: async () => [
        { id: 'openrouter', label: 'OR', baseUrl: 'https://openrouter.ai/api', apiKey: 'k' },
        { id: 'local', label: 'Local', baseUrl: 'http://127.0.0.1:8080' },
      ],
      clisInUse: async () => [],
      probeUsageScreen: async () => null,
      fetch: (async (u: string | URL, init?: RequestInit) => {
        urls.push(`${String(u)} ${JSON.stringify(init?.headers ?? {})}`);
        if (String(u).includes('openrouter'))
          return new Response(JSON.stringify({ data: { free_model_daily_requests: { limit: 50, remaining: 50 } } }));
        throw new Error('down');
      }) as typeof fetch,
      onChange: () => {},
    });
    const list = await m.refresh();
    expect(urls).toEqual([
      'https://openrouter.ai/api/v1/key {"authorization":"Bearer k"}',
      'http://127.0.0.1:8080/v1/models {}',
    ]);
    expect(list.find((x) => x.source === 'local')).toMatchObject({ tier: 'local', remainingPct: 0 });
    expect(list.find((x) => x.source === 'openrouter')).toMatchObject({ tier: 'free', remainingPct: 100 });
  });
});

describe('auto-router', () => {
  it('walks the chain, skipping benched, low and tried sources', async () => {
    await createAgent({
      id: 'coder',
      name: 'Coder',
      cliChain: [
        { cli: 'claude' },
        { cli: 'copilot' },
        { cli: 'opencode', endpoint: 'openrouter', model: 'openrouter/free' },
      ],
    });
    const agent = (await getAgent('coder'))!;
    const readings = new Map<string, UsageReading>([
      ['claude', { source: 'claude', label: 'C', tier: 'subscription', remainingPct: 5, at: 0 }],
    ]);
    const pick = createPickCli(
      () => readings,
      () => 1000
    );
    const task = { triedClis: [] } as unknown as Task;
    expect(await pick(task, agent)).toEqual({ cli: 'copilot', skipped: expect.stringMatching(/^claude has 5% left/) });
    await benchSource('copilot', 5000, 'limit');
    expect(await pick(task, agent)).toMatchObject({ endpoint: 'openrouter' });
    const held = await pick({ triedClis: ['openrouter'] } as unknown as Task, agent);
    expect(held).toMatchObject({ hold: expect.stringMatching(/claude has 5% left.*copilot benched/) });
  });

  it('a worker that hits a limit is benched and its task moves to the next CLI', async () => {
    await createAgent({ id: 'coder', name: 'Coder', cliChain: [{ cli: 'claude' }, { cli: 'copilot' }] });
    let hit = false;
    const started: string[] = [];
    const deps: DelegationDeps = {
      startWorker: async (_t, _a, c) => (started.push(c.cli), { sessionId: `s-${started.length}` }),
      sessionAlive: () => true,
      sessionCostUsd: () => 0,
      stopSession: async () => {},
      pickCli: createPickCli(() => new Map()),
      notify: () => {},
      limitHit: (id) => (hit && id === 's-1' ? { reason: 'usage limit', resetAt: Date.now() + 60_000 } : null),
      bench: (s, u, r) => benchSource(s, u, r),
    };
    await delegate({ from: 'human', to: 'coder', title: 't', brief: 'b' }, deps);
    hit = true;
    await tick(deps);
    expect(started).toEqual(['claude', 'copilot']);
    const [t] = await listTasks();
    expect(t).toMatchObject({ state: 'running', cli: 'copilot', triedClis: ['claude'] });
  });
});
