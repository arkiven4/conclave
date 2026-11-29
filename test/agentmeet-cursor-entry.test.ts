/**
 * The cursor-agent registry entry AgentMeet ships as a `clis.json` custom entry
 * (config/agentmeet/clis.cursor-agent.json): it must load through the real loader,
 * get the turn-end hook and MCP config, and render the launch line it documents.
 */
import { describe, it, expect } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { dataPath } from '../src/config/instance.js';
import { tmpdir } from 'node:os';
import { STOCK_CLIS } from '../src/config/cli-registry/stock.js';
import { resolveRegistry, reloadCliRegistry } from '../src/config/cli-registry/registry.js';
import { ensureTurnEndHook } from '../src/agents/turn-end-hooks.js';
import { CreateSessionSchema } from '../src/web/schemas.js';

const file = JSON.parse(readFileSync('config/agentmeet/clis.cursor-agent.json', 'utf-8'));

describe('cursor-agent custom entry', () => {
  it('loads without warnings as a non-stock run mode', () => {
    const warnings: string[] = [];
    const { entries } = resolveRegistry(STOCK_CLIS, file, warnings);
    expect(warnings).toEqual([]);
    const e = entries.find((x) => (x.id as string) === 'cursor')!;
    expect(e).toMatchObject({ stock: false, enabled: true });
    expect(e.capabilities.agentStopHook).toBe('cursor-hooks-json');
    expect(e.capabilities.mcpConfig).toEqual({ path: '.cursor/mcp.json', format: 'claude-json' });
    expect(e.capabilities.workDetect).toBeUndefined();
  });
});

describe('cursor turn-end hook', () => {
  it('adds ours once, keeps the user hooks, and refuses a file it cannot read', async () => {
    const reg = dataPath('clis.json');
    mkdirSync(dirname(reg), { recursive: true });
    writeFileSync(reg, JSON.stringify(file), { mode: 0o600 });
    reloadCliRegistry();
    expect(CreateSessionSchema.safeParse({ workingDir: '/tmp', mode: 'cursor' }).success).toBe(true);
    const dir = await fs.mkdtemp(join(tmpdir(), 'cursor-hook-'));
    await fs.mkdir(join(dir, '.cursor'));
    await fs.writeFile(
      join(dir, '.cursor/hooks.json'),
      JSON.stringify({ version: 1, hooks: { stop: [{ command: 'mine' }] } })
    );
    expect(await ensureTurnEndHook('cursor', dir)).toBe(true);
    expect(await ensureTurnEndHook('cursor', dir)).toBe(true);
    const doc = JSON.parse(await fs.readFile(join(dir, '.cursor/hooks.json'), 'utf-8'));
    expect(doc.hooks.stop).toHaveLength(2);
    expect(doc.hooks.stop[0].command).toBe('mine');
    await fs.writeFile(join(dir, '.cursor/hooks.json'), '{nope');
    expect(await ensureTurnEndHook('cursor', dir)).toBe(false);
  });
});
