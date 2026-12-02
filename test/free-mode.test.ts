import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { agentsRoot, createAgent, getAgent } from '../src/agents/agent-store.js';
import { createPickCli } from '../src/agents/auto-router.js';
import { freeChain, freeModeApplies, isFreeChoice } from '../src/agents/free-mode.js';
import type { Task } from '../src/agents/task-store.js';
import type { Workspace } from '../src/agents/workspace-store.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';

const endpoints = [
  { id: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'llama', baseUrl: 'http://127.0.0.1:8080/v1' },
  { id: 'deepseek-api', baseUrl: 'https://api.deepseek.com/v1' },
];

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  resetConclaveDbForTests();
});

describe('free mode', () => {
  it('knows which options cost nothing', () => {
    const free = (c: Parameters<typeof isFreeChoice>[0], declared: string[] = []) =>
      isFreeChoice(c, endpoints, declared);
    expect(free({ cli: 'opencode', endpoint: 'openrouter', model: 'openrouter/free' })).toBe(true);
    expect(free({ cli: 'opencode', endpoint: 'openrouter', model: 'google/gemma-4-31b-it:free' })).toBe(true);
    expect(free({ cli: 'opencode', endpoint: 'openrouter', model: 'anthropic/claude-opus' })).toBe(false);
    expect(free({ cli: 'opencode', endpoint: 'llama', model: 'qwen' })).toBe(true);
    expect(free({ cli: 'opencode', endpoint: 'local-ollama' })).toBe(true);
    // An endpoint elsewhere may be a paid API: never assumed free.
    expect(free({ cli: 'opencode', endpoint: 'deepseek-api', model: 'deepseek-chat' })).toBe(false);
    expect(free({ cli: 'opencode', endpoint: 'gone' })).toBe(false);
    expect(free({ cli: 'opencode', model: 'opencode/deepseek-v4.1-flash-free' })).toBe(true);
    expect(free({ cli: 'claude', model: 'x-free' })).toBe(false);
    expect(free({ cli: 'claude' })).toBe(false);
    expect(free({ cli: 'antigravity' }, ['antigravity'])).toBe(true);
  });

  it('never limits the lead, and is off unless switched on', () => {
    const ws = { freeMode: true, lead: 'boss', freeSources: [] } as unknown as Workspace;
    expect(freeModeApplies(ws, 'boss')).toBe(false);
    expect(freeModeApplies(ws, 'coder')).toBe(true);
    expect(freeModeApplies({ ...ws, freeMode: false }, 'coder')).toBe(false);
    expect(freeModeApplies(undefined, 'coder')).toBe(false);
  });

  it('cuts the chain to its free entries and holds a task with none', async () => {
    await createAgent({
      id: 'coder',
      name: 'Coder',
      cliChain: [{ cli: 'claude' }, { cli: 'opencode', endpoint: 'openrouter', model: 'openrouter/free' }],
    });
    const agent = (await getAgent('coder'))!;
    const ws = { freeMode: true, lead: 'boss', freeSources: [] } as unknown as Workspace;
    expect(freeChain(agent, ws, endpoints)).toEqual([
      { cli: 'opencode', endpoint: 'openrouter', model: 'openrouter/free' },
    ]);

    const task = { triedClis: [] } as unknown as Task;
    const limited = createPickCli(
      () => new Map(),
      () => 0,
      async () => (c) => (isFreeChoice(c, endpoints, []) ? undefined : 'free mode: not a $0 option')
    );
    expect(await limited(task, agent)).toMatchObject({
      endpoint: 'openrouter',
      skipped: expect.stringMatching(/free mode/),
    });
    expect(await limited({ triedClis: ['openrouter'] } as unknown as Task, agent)).toMatchObject({
      hold: expect.stringMatching(/claude: free mode: not a \$0 option/),
    });
    // Without the limit the subscription comes first, as before.
    expect(await createPickCli(() => new Map())(task, agent)).toEqual({ cli: 'claude' });
  });
});
