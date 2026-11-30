/** Chat routes: the user reads/posts; an agent posts only into its workspace and its own DM. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs/promises';
import { dataPath } from '../../src/config/instance.js';
import { agentsRoot, createAgent, recordAgentSession } from '../../src/agents/agent-store.js';
import { createWorkspace } from '../../src/agents/workspace-store.js';
import { createChatService } from '../../src/web/chat-service.js';
import { registerChatRoutes } from '../../src/web/routes/chat-routes.js';

let app: FastifyInstance;
const sent: string[] = [];

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  await fs.rm(dataPath('workspaces.json'), { force: true });
  await fs.rm(dataPath('chat'), { recursive: true, force: true });
  await createAgent({ id: 'coder', name: 'Coder' });
  await createAgent({ id: 'outsider', name: 'Outsider' });
  await createWorkspace({ name: 'Shop', caseName: 'shop', agents: ['coder'] });
  await recordAgentSession('sess-coder-0001', { agentId: 'coder', startedAt: 1, mode: 'claude', caseName: 'shop' });
  await recordAgentSession('sess-out-00001', { agentId: 'outsider', startedAt: 1, mode: 'claude', caseName: 'shop' });
  await recordAgentSession('sess-nows-0001', { agentId: 'coder', startedAt: 1, mode: 'claude', caseName: 'nowhere' });
  sent.length = 0;
  app = Fastify({ logger: false });
  registerChatRoutes(
    app,
    createChatService({
      start: async (_w, a) => (sent.push(a.id), `s-${a.id}`),
      send: async () => {},
      alive: () => true,
      working: () => false,
      broadcast: () => {},
    })
  );
  await app.ready();
});
afterEach(() => app.close());

const agentPost = (sid: string, body: object) =>
  app.inject({
    method: 'POST',
    url: '/api/agents/self/post',
    headers: { 'x-codeman-parent-session': sid },
    payload: body,
  });

describe('chat routes', () => {
  it('lists channels and DMs; the user posts and reads', async () => {
    const ch = (await app.inject({ url: '/api/workspaces/shop/channels' })).json().data;
    expect(ch.channels.map((c: { id: string }) => c.id)).toEqual(['general', 'tasks']);
    expect(ch.dms).toMatchObject([{ id: 'dm-coder', name: 'Coder' }]);
    const r = await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/channels/general/messages',
      payload: { text: '@coder hi' },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().data.to).toEqual(['coder']);
    const list = (await app.inject({ url: '/api/workspaces/shop/channels/general/messages' })).json().data;
    expect(list.messages.map((m: { text: string }) => m.text)).toEqual(['@coder hi']);
  });

  it('agents use post_message, not the user routes', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/channels/general/messages',
      headers: { 'x-codeman-parent-session': 'sess-coder-0001' },
      payload: { text: 'x' },
    });
    expect(r.statusCode).toBe(403);
  });

  it('an agent posts in its workspace and own DM only, and is not delivered', async () => {
    expect((await agentPost('sess-coder-0001', { channel: 'general', text: 'done' })).statusCode).toBe(201);
    expect((await agentPost('sess-coder-0001', { channel: 'dm-coder', text: 'hi' })).statusCode).toBe(201);
    expect((await agentPost('sess-coder-0001', { channel: 'dm-outsider', text: 'x' })).statusCode).toBe(403);
    expect((await agentPost('sess-out-00001', { channel: 'general', text: 'x' })).statusCode).toBe(403);
    expect((await agentPost('sess-nows-0001', { channel: 'general', text: 'x' })).statusCode).toBe(400);
    expect((await agentPost('sess-unknown-1', { channel: 'general', text: 'x' })).statusCode).toBe(403);
    expect((await agentPost('sess-coder-0001', { channel: 'nope', text: 'x' })).statusCode).toBe(404);
    expect(sent).toEqual([]);
  });

  it('adds a channel once; refuses reserved and bad names', async () => {
    const add = (id: string) => app.inject({ method: 'POST', url: '/api/workspaces/shop/channels', payload: { id } });
    expect((await add('design')).statusCode).toBe(201);
    expect((await add('design')).statusCode).toBe(409);
    expect((await add('dm-x')).statusCode).toBe(400);
    expect((await add('Bad Name')).statusCode).toBe(400);
  });
});
