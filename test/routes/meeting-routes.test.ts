/** Meeting routes: the user controls meetings; an agent acts only in its own meeting, by its tools. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs/promises';
import { agentsRoot, createAgent, recordAgentSession } from '../../src/agents/agent-store.js';
import { createWorkspace } from '../../src/agents/workspace-store.js';
import { clearMeetings } from '../../src/agents/meeting-store.js';
import { createMeetingService } from '../../src/web/meeting-service.js';
import { registerMeetingRoutes } from '../../src/web/routes/meeting-routes.js';
import { resetConclaveDbForTests } from '../../src/agents/conclave-db.js';

let app: FastifyInstance;
const delivered: string[] = [];
const broadcastReaction = vi.fn();

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  resetConclaveDbForTests();
  clearMeetings();
  await createAgent({ id: 'ann', name: 'Ann' });
  await createAgent({ id: 'bob', name: 'Bob' });
  await createWorkspace({ name: 'Shop', caseName: 'shop', agents: ['ann', 'bob'] });
  await recordAgentSession('sess-ann-00001', { agentId: 'ann', startedAt: 1, mode: 'claude', caseName: 'shop' });
  await recordAgentSession('sess-bob-00001', { agentId: 'bob', startedAt: 1, mode: 'claude', caseName: 'shop' });
  delivered.length = 0;
  app = Fastify({ logger: false });
  app.addHook('onRequest', async (req) => {
    req.authUser = { username: 'member', role: 'user' };
  });
  registerMeetingRoutes(
    app,
    createMeetingService({
      deliver: async (_ws, a) => void delivered.push(a),
      broadcast: () => {},
      post: async () => {},
    }),
    broadcastReaction
  );
  await app.ready();
});
afterEach(() => app.close());

const say = (sid: string, body: object) =>
  app.inject({
    method: 'POST',
    url: '/api/agents/self/meeting/say',
    headers: { 'x-conclave-parent-session': sid },
    payload: body,
  });

describe('meeting routes', () => {
  it('validates and broadcasts transient reactions with the meeting access and rate limits', async () => {
    const c = await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/meetings',
      payload: { topic: 'Plan', participants: ['ann', 'bob'] },
    });
    const id = c.json().data.id;
    const react = (emoji: string, mid = id, headers = {}) =>
      app.inject({ method: 'POST', url: `/api/meetings/${mid}/react`, payload: { emoji }, headers });
    expect((await react('<img src=x>')).statusCode).toBe(400);
    expect((await react('👏', 'mt-1234-123456')).statusCode).toBe(404);
    expect((await react('👏', id, { 'x-conclave-parent-session': 'sess-ann-00001' })).statusCode).toBe(403);
    vi.stubEnv('CONCLAVE_MULTIUSER', '1');
    try {
      expect((await react('👏')).statusCode).toBe(403);
    } finally {
      vi.unstubAllEnvs();
    }
    const ok = await react('👏');
    expect(ok.json()).toEqual({ success: true, data: { emoji: '👏' } });
    expect(broadcastReaction).toHaveBeenCalledExactlyOnceWith({ mid: id, emoji: '👏' });
    const limited = await react('👀');
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ success: false, errorCode: 'RATE_LIMITED' });
    expect((await app.inject(`/api/meetings/${id}`)).json().data).toEqual(c.json().data);
    await app.inject({ method: 'POST', url: `/api/meetings/${id}/end` });
    expect((await react('👀')).statusCode).toBe(409);
  });

  it('create, start, agent turn, end', async () => {
    const c = await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/meetings',
      payload: { topic: 'Plan', mode: 'standup', participants: ['ann', 'bob'] },
    });
    expect(c.statusCode).toBe(201);
    const id = c.json().data.id;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/workspaces/shop/meetings',
          payload: { topic: 'x', participants: ['ann'], channel: 'nope' },
        })
      ).statusCode
    ).toBe(400);
    expect((await app.inject({ method: 'POST', url: `/api/meetings/${id}/start` })).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(delivered).toEqual(['ann']);
    expect((await say('sess-bob-00001', { text: 'early' })).statusCode).toBe(409);
    const ok = await say('sess-ann-00001', { text: 'done X' });
    expect(ok.json().data).toMatchObject({ meeting: id, state: 'running' });
    expect((await say('sess-unknown-1', { text: 'x' })).statusCode).toBe(403);
    // agents cannot drive the user controls
    const r = await app.inject({
      method: 'POST',
      url: `/api/meetings/${id}/end`,
      headers: { 'x-conclave-parent-session': 'sess-ann-00001' },
    });
    expect(r.statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/meetings/${id}/end` })).json().data.state).toBe('ended');
    expect((await app.inject({ method: 'POST', url: `/api/meetings/${id}/bogus` })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/workspaces/shop/meetings' })).json().data).toHaveLength(1);
  });
});
