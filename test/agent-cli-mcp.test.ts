import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getCli } from '../src/config/cli-registry/index.js';
import { cliMcpRegistered } from '../src/agents/cli-mcp.js';
import { createRouteTestHarness } from './routes/_route-test-utils.js';
import { registerAgentRoutes } from '../src/web/routes/agent-routes.js';

describe('agentmeet MCP registration for user-config-only CLIs', () => {
  it('reads the registration from the CLI config, and only the user may change it', async () => {
    const reg = getCli('antigravity')!.capabilities.agentMcpRegister!;
    expect(reg.add).toEqual(['mcp', 'add', '{server}', '--', '{serverArgv}']);
    expect(getCli('claude')!.capabilities.agentMcpRegister).toBeUndefined(); // claude takes --mcp-config

    const file = join(homedir(), getCli('antigravity')!.capabilities.mcpConfig!.path); // the test's temp HOME
    expect(await cliMcpRegistered('antigravity')).toBe(false);
    await fs.mkdir(join(file, '..'), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ mcpServers: { agentmeet: { command: 'x' } } }));
    expect(await cliMcpRegistered('antigravity')).toBe(true);

    const { app } = await createRouteTestHarness((a, ctx) => registerAgentRoutes(a, ctx));
    let r = await app.inject({
      method: 'POST',
      url: '/api/agents/cli-mcp',
      headers: { 'x-codeman-parent-session': 'sess-1' },
      payload: { cli: 'antigravity', on: false },
    });
    expect(r.statusCode).toBe(403);
    r = await app.inject({ method: 'POST', url: '/api/agents/cli-mcp', payload: { cli: 'claude', on: true } });
    expect([r.statusCode, r.json().error]).toEqual([400, expect.stringMatching(/per launch/)]);
    await app.close();
  });
});
