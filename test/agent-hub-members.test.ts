import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import Fastify from 'fastify';
import { dataPath } from '../src/config/instance.js';
import {
  createMember,
  enqueueJob,
  jobForSession,
  jobsOfMember,
  getMember,
  setMemberWakeMac,
  listMembers,
  memberSessionAlive,
  notePresence,
  reportJob,
  resetHubForTests,
  revokeMember,
  takeJobs,
  verifyMemberToken,
  type StartJob,
} from '../src/agents/hub-members.js';
import {
  cachedAgents,
  createMemberClient,
  isForwardedAgentPath,
  memberSessionFor,
  prepareMemberLaunch,
  writeMemberConfig,
} from '../src/agents/member-client.js';
import { registerHubRoutes } from '../src/web/routes/hub-routes.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';

const startJob = (over: Partial<StartJob> = {}) => ({
  kind: 'start' as const,
  agentId: 'coder',
  agentName: 'Coder',
  taskId: 't-aaaaaaaa',
  cli: 'claude',
  sessionName: 'Coder: x',
  snapshot: 'SNAP',
  firstPrompt: 'do it',
  ...over,
});

beforeEach(async () => {
  resetHubForTests();
  resetConclaveDbForTests();
});

describe('hub members', () => {
  it('verifies a token until it is revoked, and stores only its hash', async () => {
    const { member, token } = createMember('laptop');
    expect(verifyMemberToken(token)?.id).toBe(member.id);
    expect(JSON.stringify(listMembers())).not.toContain(token);
    expect(verifyMemberToken(token + 'x')).toBeUndefined();
    expect(verifyMemberToken('cmdt_whatever')).toBeUndefined();
    revokeMember(member.id);
    expect(verifyMemberToken(token)).toBeUndefined();
  });

  it('delivers queued jobs and parks a long-poll until one arrives', async () => {
    const { member } = createMember('b');
    const first = enqueueJob(member.id, startJob());
    expect(await takeJobs(member.id, 0)).toEqual([first]);
    const parked = takeJobs(member.id, 5000);
    const second = enqueueJob(member.id, { kind: 'stop', sessionId: (first as StartJob).sessionId });
    expect(await parked).toEqual([second]);
    expect(memberSessionAlive((first as StartJob).sessionId)).toBe(false); // member never said hello
    notePresence(member.id, { clis: ['claude'] });
    expect(memberSessionAlive((first as StartJob).sessionId)).toBe(true);
    reportJob(member.id, first.id, 'refused', 'nope');
    expect(memberSessionAlive((first as StartJob).sessionId)).toBe(false);
    expect(jobForSession((first as StartJob).sessionId)?.reason).toBe('nope');
    const other = createMember('c');
    expect(() => reportJob(other.member.id, first.id, 'started')).toThrow(/not found/);
  });

  it("lists one member's jobs newest first and keeps its wake address", () => {
    const { member } = createMember('d');
    const other = createMember('e');
    const job = enqueueJob(member.id, startJob());
    enqueueJob(other.member.id, startJob());
    reportJob(member.id, job.id, 'ended', 'done');
    expect(jobsOfMember(member.id)).toEqual([
      expect.objectContaining({ id: job.id, kind: 'start', state: 'ended', reason: 'done' }),
    ]);
    setMemberWakeMac(member.id, 'aa:bb:cc:dd:ee:ff');
    expect(getMember(member.id)?.wakeMac).toBe('aa:bb:cc:dd:ee:ff');
    setMemberWakeMac(member.id, undefined);
    expect(getMember(member.id)?.wakeMac).toBeUndefined();
  });
});

describe('hub routes', () => {
  it('proxies only agent calls, only for the member that owns the session', async () => {
    const app = Fastify();
    app.get('/api/agents/self/ping', async (req) => ({
      success: true,
      data: { as: req.headers['x-conclave-parent-session'] },
    }));
    registerHubRoutes(app);
    const a = createMember('a');
    const b = createMember('b');
    const job = enqueueJob(a.member.id, startJob()) as StartJob;
    reportJob(a.member.id, job.id, 'started');
    const call = (token: string, url: string, sid = job.sessionId) =>
      app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}`, 'x-hub-session': sid } });
    const ok = await call(a.token, '/api/hub/m/proxy/api/agents/self/ping');
    expect(ok.json()).toEqual({ success: true, data: { as: job.sessionId } });
    expect((await call(b.token, '/api/hub/m/proxy/api/agents/self/ping')).statusCode).toBe(403);
    expect((await call(a.token, '/api/hub/m/proxy/api/sessions')).statusCode).toBe(403);
    expect((await call('amm_bad', '/api/hub/m/proxy/api/agents/self/ping')).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/hub/members',
          payload: { name: 'x' },
          headers: { 'x-conclave-parent-session': 's' },
        })
      ).statusCode
    ).toBe(403);
    const made = (await app.inject({ method: 'POST', url: '/api/hub/members', payload: { name: 'pc' } })).json();
    expect(made.data.token).toMatch(/^amm_/);
    const list = (await app.inject({ method: 'GET', url: '/api/hub/members' })).json();
    expect(JSON.stringify(list)).not.toMatch(/hash|amm_/);
    await app.close();
  });

  it('forwarded paths are agent calls only', () => {
    expect(isForwardedAgentPath('/api/agents/self/memory')).toBe(true);
    expect(isForwardedAgentPath('/api/tasks?x=1')).toBe(true);
    expect(isForwardedAgentPath('/api/agents/coder/memory')).toBe(false);
    expect(isForwardedAgentPath('/api/taskslist')).toBe(false);
  });
});

describe('member client', () => {
  it('refuses jobs outside its local allowlist and starts the rest through quick-start', async () => {
    await writeMemberConfig({ hubUrl: 'http://hub.test:3000', token: 'amm_x', clis: ['claude'], cases: ['proj'] });
    const hub: string[] = [];
    const local: Array<[string, string, unknown]> = [];
    const jobs = [
      { ...startJob({ cli: 'codex' }), id: 'j-000000000001', sessionId: 'm-mb-aaaaaaaa-j-000000000001' },
      { ...startJob({ caseName: 'secret' }), id: 'j-000000000002', sessionId: 'm-mb-aaaaaaaa-j-000000000002' },
      { ...startJob(), id: 'j-000000000003', sessionId: 'm-mb-aaaaaaaa-j-000000000003' },
    ];
    const client = createMemberClient({
      local: async (method, url, body) => (
        local.push([method, url, body]),
        { success: true, data: { sessionId: 'L1' } }
      ),
      sessionAlive: () => true,
      transcriptOf: () => 'pane text',
      localEstop: () => false,
      fetch: (async (u: URL, init: RequestInit) => {
        hub.push(`${init.method} ${u.pathname} ${init.body ?? ''}`);
        const body =
          u.pathname === '/api/hub/m/jobs' ? { success: true, data: { jobs, estop: false } } : { success: true };
        return new Response(JSON.stringify(body));
      }) as unknown as typeof fetch,
    });
    expect(await client.round()).toBe(0);
    const statuses = hub.filter((h) => h.includes('/status'));
    expect(statuses[0]).toMatch(/000000000001\/status .*refused.*CLI codex/);
    expect(statuses[1]).toMatch(/000000000002\/status .*refused.*case secret/);
    expect(statuses[2]).toMatch(/000000000003\/status .*started/);
    expect(local).toHaveLength(1);
    expect(local[0][1]).toBe('/api/quick-start');
    expect(local[0][2]).toMatchObject({
      mode: 'claude',
      caseName: 'proj',
      memberAgent: { snapshot: 'SNAP', jobId: 'j-000000000003' },
    });
    expect(hub.every((h) => !h.includes('amm_x'))).toBe(true); // the token rides the header, never a body
  });
});

describe('member offline start (hub down)', () => {
  it('starts an agent from the snapshot of its last hub job, inside the allowlist, and never reports it', async () => {
    await writeMemberConfig({ hubUrl: 'http://hub.test:3000', token: 'amm_x', clis: ['claude'], cases: ['proj'] });
    const hub: string[] = [];
    const local: Array<[string, string, unknown]> = [];
    let alive = true;
    const client = createMemberClient({
      local: async (method, url, body) => (
        local.push([method, url, body]),
        { success: true, data: { sessionId: 'L9' } }
      ),
      sessionAlive: () => alive,
      transcriptOf: () => 'pane',
      localEstop: () => false,
      fetch: (async (u: URL) => {
        hub.push(u.pathname);
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    const start = (agentId: string, mode = 'claude') => client.startOffline({ agentId, mode, caseName: 'proj' });
    await expect(start('coder')).rejects.toThrow(/No saved memory/);

    await prepareMemberLaunch(
      'J1',
      {
        jobId: 'j-000000000009',
        hubSessionId: 'm-mb-aaaaaaaa-j-000000000009',
        agentId: 'coder',
        taskId: 't-aaaaaaaa',
        snapshot: 'MEM',
      },
      { mode: 'claude', workingDir: '/tmp', local: false }
    );
    expect(await cachedAgents()).toEqual(['coder']);
    await expect(start('coder', 'codex')).rejects.toThrow(/CLI codex is not allowed/);
    expect(await start('coder')).toBe('L9');
    expect(local[0][2]).toMatchObject({ memberAgent: { jobId: 'offline', agentId: 'coder', snapshot: 'MEM' } });

    // A save from that session goes to the hub like always, so with the hub down it says so.
    await prepareMemberLaunch('L9', (local[0][2] as { memberAgent: never }).memberAgent, {
      mode: 'claude',
      workingDir: '/tmp',
      local: false,
    });
    const r = await client.forward('L9', 'POST', '/api/agents/self/memory', { op: 'add', text: 'x' });
    expect(r).toMatchObject({ status: 503, json: { error: 'hub unreachable' } });

    // Its end is never reported (the hub has no job for it); the entry is just dropped.
    alive = false;
    hub.length = 0;
    await client.round();
    expect(hub).toEqual(['/api/hub/m/hello']);
    expect(await memberSessionFor('L9')).toBeDefined(); // sweep runs only after a hello that worked
  });
});

describe('member token through the real auth middleware', () => {
  it('opens the member API only, never the rest of the server', async () => {
    const { WebServer } = await import('../src/web/server.js');
    process.env.CONCLAVE_PASSWORD = 'test-password-12345';
    const server = new WebServer(0, false, true);
    await server.start();
    try {
      const base = `http://localhost:${server.boundPort}`;
      const { token } = createMember('laptop');
      const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const hello = await fetch(`${base}/api/hub/m/hello`, { method: 'POST', headers: auth, body: '{}' });
      expect(hello.status).toBe(200);
      expect((await fetch(`${base}/api/status`, { headers: auth })).status).toBe(401);
      expect((await fetch(`${base}/api/hub/members`, { headers: auth })).status).toBe(401);
    } finally {
      await server.stop();
      delete process.env.CONCLAVE_PASSWORD;
    }
  });
});

describe('offline session rejoins the hub', () => {
  it('gets a hub id at the next round, so its saves forward again; another agent is refused', async () => {
    const { createAgent, agentsRoot } = await import('../src/agents/agent-store.js');
    await fs.rm(agentsRoot(), { recursive: true, force: true });
    resetConclaveDbForTests();
    const app = Fastify();
    app.get('/api/agents/self/ping', async (req) => ({
      success: true,
      data: { as: req.headers['x-conclave-parent-session'] },
    }));
    registerHubRoutes(app);
    const a = createMember('b-pc');
    await createAgent({ id: 'coder', name: 'Coder', host: a.member.id });
    await createAgent({ id: 'other', name: 'Other' });
    await writeMemberConfig({ hubUrl: 'http://hub.test:3000', token: a.token, clis: ['claude'], cases: ['proj'] });
    for (const agentId of ['coder', 'other'])
      await prepareMemberLaunch(
        `J-${agentId}`,
        { jobId: 'j-000000000009', hubSessionId: 'm-x', agentId, taskId: '', snapshot: 'MEM' },
        { mode: 'claude', workingDir: '/tmp', local: false }
      );
    let n = 0;
    const client = createMemberClient({
      // quick-start records the session the way the real route does (prepareMemberLaunch)
      local: async (_m, _u, body) => {
        const id = `L${++n}`;
        const ma = (body as { memberAgent: Parameters<typeof prepareMemberLaunch>[1] }).memberAgent;
        await prepareMemberLaunch(id, ma, { mode: 'claude', workingDir: '/tmp', local: false });
        return { success: true, data: { sessionId: id } };
      },
      sessionAlive: (id) => id.startsWith('L'),
      transcriptOf: () => null,
      localEstop: () => false,
      fetch: (async (u: URL, init: RequestInit) => {
        if (u.pathname === '/api/hub/m/jobs')
          return new Response(JSON.stringify({ success: true, data: { jobs: [] } }));
        const r = await app.inject({
          method: init.method as 'GET',
          url: u.pathname,
          headers: init.headers as Record<string, string>,
          payload: init.body as string | undefined,
        });
        return new Response(r.body, { status: r.statusCode });
      }) as unknown as typeof fetch,
    });
    const mine = await client.startOffline({ agentId: 'coder', mode: 'claude', caseName: 'proj' });
    const theirs = await client.startOffline({ agentId: 'other', mode: 'claude', caseName: 'proj' });
    expect((await client.forward(mine, 'GET', '/api/agents/self/ping', undefined))?.status).toBe(403);

    await client.round();
    const e = (await memberSessionFor(mine))!;
    expect(e.jobId).toMatch(/^j-/);
    expect(e.hubSessionId).toBe(`m-${a.member.id}-${e.jobId}`);
    const r = await client.forward(mine, 'GET', '/api/agents/self/ping', undefined);
    expect(r).toMatchObject({ status: 200, json: { data: { as: e.hubSessionId } } });
    const refused = await memberSessionFor(theirs);
    expect(refused?.jobId).toBe('offline');
    expect(refused?.cli).toBeUndefined(); // 403: not asked again
    await app.close();
  });
});
