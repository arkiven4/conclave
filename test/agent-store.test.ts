import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import {
  agentForSession,
  agentsRoot,
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  recordAgentSession,
  sessionsOfAgent,
  slugifyAgentId,
  updateAgent,
} from '../src/agents/agent-store.js';
import { createRouteTestHarness } from './routes/_route-test-utils.js';
import { registerAgentRoutes } from '../src/web/routes/agent-routes.js';

describe('agent store', () => {
  it('slugifies names into ids', () => {
    expect(slugifyAgentId('Code Reviewer!')).toBe('code-reviewer');
    expect(slugifyAgentId('***')).toBe('agent');
  });

  it('creates, dedupes ids, updates with nested merge, and trashes on delete', async () => {
    const a = await createAgent({ name: 'Builder' });
    expect(a.id).toBe('builder');
    expect(a.review).toMatchObject({ timing: 'perTurn', every: 10, method: 'auto' });
    const b = await createAgent({ name: 'Builder' });
    expect(b.id).toBe('builder-2');
    await expect(createAgent({ id: 'builder', name: 'x' })).rejects.toThrow(/already exists/);
    await expect(createAgent({ id: 'estop', name: 'x' })).rejects.toThrow(/reserved/);

    const u = await updateAgent('builder', { review: { every: 3 } });
    expect(u.review.every).toBe(3);
    expect(u.review.timing).toBe('perTurn');
    expect(u.createdAt).toBe(a.createdAt);

    await recordAgentSession('s1', { agentId: 'builder', startedAt: 1, mode: 'claude' });
    expect((await agentForSession('s1'))?.agentId).toBe('builder');
    expect(await sessionsOfAgent('builder')).toHaveLength(1);

    await deleteAgent('builder');
    expect(await getAgent('builder')).toBeUndefined();
    expect(await agentForSession('s1')).toBeUndefined();
    const trash = await fs.readdir(join(agentsRoot(), '_trash'));
    expect(trash.some((n) => n.startsWith('builder-'))).toBe(true);
    expect((await listAgents()).map((x) => x.id)).toContain('builder-2');
  });

  it('refuses to overwrite a corrupt session map', async () => {
    await fs.mkdir(agentsRoot(), { recursive: true });
    await fs.writeFile(join(agentsRoot(), '_sessions.json'), '{broken');
    await expect(recordAgentSession('s2', { agentId: 'x', startedAt: 1, mode: 'claude' })).rejects.toThrow(
      /not valid JSON/
    );
    expect(await fs.readFile(join(agentsRoot(), '_sessions.json'), 'utf-8')).toBe('{broken');
    await fs.rm(join(agentsRoot(), '_sessions.json'));
  });
});

describe('agent routes', () => {
  it('CRUD through the API with the envelope', async () => {
    const { app } = await createRouteTestHarness(registerAgentRoutes);
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: { name: 'Route Agent', role: 'tester' },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.id).toBe('route-agent');

    const bad = await app.inject({ method: 'POST', url: '/api/agents', payload: { name: '' } });
    expect(bad.statusCode).toBe(400);

    const patched = await app.inject({
      method: 'PATCH',
      url: '/api/agents/route-agent',
      payload: { preferredCli: 'codex' },
    });
    expect(patched.json().data.preferredCli).toBe('codex');

    const got = await app.inject({ method: 'GET', url: '/api/agents/route-agent' });
    expect(got.json().data.sessions).toEqual([]);

    expect((await app.inject({ method: 'GET', url: '/api/agents/nope' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: '/api/agents/route-agent' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/agents/route-agent' })).statusCode).toBe(404);
    await app.close();
  });
});
