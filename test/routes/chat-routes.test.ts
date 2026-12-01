/** Chat routes: the user reads/posts; an agent posts only into its workspace and its own DM. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { resolveCasePath } from '../../src/web/routes/case-routes.js';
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
  await app.register(fastifyMultipart);
  await fs.mkdir(await resolveCasePath('shop'), { recursive: true });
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
    headers: { 'x-conclave-parent-session': sid },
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
      headers: { 'x-conclave-parent-session': 'sess-coder-0001' },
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

  it('uploads a file judged by its bytes, attaches it, serves it safely', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
    const upload = (filename: string, data: Buffer, type = 'application/octet-stream') => {
      const b = '----x';
      const body = Buffer.concat([
        Buffer.from(
          `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`
        ),
        data,
        Buffer.from(`\r\n--${b}--\r\n`),
      ]);
      return app.inject({
        method: 'POST',
        url: '/api/workspaces/shop/files',
        headers: { 'content-type': `multipart/form-data; boundary=${b}` },
        payload: body,
      });
    };
    const ok = await upload('My Shot!.png', png);
    expect(ok.statusCode).toBe(201);
    const name = ok.json().data.name as string;
    expect(name).toMatch(/^f-[a-z0-9]+-[a-f0-9]{8}-My-Shot\.png$/);
    expect((await upload('page.html', Buffer.from('<script>x</script>'))).statusCode).toBe(400);
    expect((await upload('fake.png', Buffer.from('<svg onload=alert(1)>............'), 'image/png')).statusCode).toBe(
      400
    );
    const folder = await resolveCasePath('shop');
    expect(await fs.readFile(`${folder}/.conclave-files/.gitignore`, 'utf8')).toBe('*\n');

    const post = await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/channels/dm-coder/messages',
      payload: { text: 'look', files: [name] },
    });
    expect(post.statusCode).toBe(201);
    expect(post.json().data.files).toEqual([
      { name: 'My-Shot.png', path: `.conclave-files/${name}`, size: png.length, mime: 'image/png' },
    ]);
    const missing = await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/channels/general/messages',
      payload: { text: 'x', files: ['f-abcdef-12345678-nope.png'] },
    });
    expect(missing.statusCode).toBe(404);
    const get = await app.inject({ url: `/api/workspaces/shop/files/${name}` });
    expect(get.statusCode).toBe(200);
    expect(get.headers['content-type']).toBe('image/png');
    expect(get.headers['x-content-type-options']).toBe('nosniff');
    expect(get.headers['content-disposition']).toMatch(/^inline/);
    expect((await app.inject({ url: '/api/workspaces/shop/files/..%2Fsecret.png' })).statusCode).toBe(404);
  });

  it('agent panel: session state for workspace agents only', async () => {
    const st = await app.inject({ url: '/api/workspaces/shop/agents/coder/session' });
    expect(st.json().data).toEqual({ alive: false, working: false });
    await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/channels/dm-coder/messages',
      payload: { text: 'hi' },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect((await app.inject({ url: '/api/workspaces/shop/agents/coder/session' })).json().data).toEqual({
      sessionId: 's-coder',
      alive: true,
      working: false,
    });
    expect((await app.inject({ url: '/api/workspaces/shop/agents/outsider/session' })).statusCode).toBe(404);
  });
});
