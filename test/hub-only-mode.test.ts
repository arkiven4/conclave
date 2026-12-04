/** Hub-only mode (`CONCLAVE_HUB_ONLY=1`): blocks local workspaces and local session creation. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import { agentsRoot } from '../src/agents/agent-store.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import { createWorkspace, updateWorkspace } from '../src/agents/workspace-store.js';
import { isHubOnlyMode } from '../src/config/multiuser.js';
import { registerSessionRoutes } from '../src/web/routes/session-routes.js';
import { createRouteTestHarness } from './routes/_route-test-utils.js';

describe('CONCLAVE_HUB_ONLY mode', () => {
  const prevHubOnly = process.env.CONCLAVE_HUB_ONLY;

  beforeEach(async () => {
    delete process.env.CONCLAVE_HUB_ONLY;
    await fs.rm(agentsRoot(), { recursive: true, force: true });
    resetConclaveDbForTests();
  });

  afterEach(() => {
    if (prevHubOnly === undefined) delete process.env.CONCLAVE_HUB_ONLY;
    else process.env.CONCLAVE_HUB_ONLY = prevHubOnly;
  });

  it('parses CONCLAVE_HUB_ONLY flag', () => {
    expect(isHubOnlyMode()).toBe(false);
    process.env.CONCLAVE_HUB_ONLY = '1';
    expect(isHubOnlyMode()).toBe(true);
    process.env.CONCLAVE_HUB_ONLY = 'true';
    expect(isHubOnlyMode()).toBe(true);
    process.env.CONCLAVE_HUB_ONLY = '0';
    expect(isHubOnlyMode()).toBe(false);
  });

  it('rejects host: "local" workspaces when CONCLAVE_HUB_ONLY=1 but allows Member hosts', async () => {
    process.env.CONCLAVE_HUB_ONLY = '1';
    await expect(createWorkspace({ name: 'Local Shop', caseName: 'local-shop' })).rejects.toThrow(/Hub-only mode/);

    const ws = await createWorkspace({ name: 'Member Shop', caseName: 'member-shop', host: 'mb-abcd1234' });
    expect(ws.host).toBe('mb-abcd1234');

    await expect(updateWorkspace(ws.id, { host: 'local' })).rejects.toThrow(/Hub-only mode/);
  });

  it('rejects local POST /api/sessions when CONCLAVE_HUB_ONLY=1', async () => {
    process.env.CONCLAVE_HUB_ONLY = '1';
    const { app } = await createRouteTestHarness(registerSessionRoutes);
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        payload: { workingDir: process.cwd(), mode: 'claude' },
      });
      const body = res.json();
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/Hub-only mode/);
    } finally {
      await app.close();
    }
  });
});
