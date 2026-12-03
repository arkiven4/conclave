/**
 * Free cloud tiers (OpenRouter, Groq, Google Gemini, NVIDIA Build, OpenCode Zen):
 * - Single provider table + endpoint discovery URLs + usage monitor 429/TPM rotation
 * - Sensitive and "No free cloud tiers here" workspace enforcement (CLI start + Conclave calls)
 * - Worker-only rules (never lead, PA, or moderator; no channel history / lead memory; lead review gate)
 * - No secrets sent in prompts, inputs, or attachments
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import {
  FREE_CLOUD_PROVIDERS,
  findFreeProviderByUrl,
  isSensitiveFreeTierFile,
  publicFreeProviderInfo,
  sanitizeTextForFreeTier,
} from '../src/agents/free-providers.js';
import { isFreeChoice, isFreeCloudChoice, isFreeTierAgent, isPooledFree } from '../src/agents/free-mode.js';
import { classifyLimit } from '../src/agents/limit-rules.js';
import { isAllowedChoice, sensitiveLaunchRefusal } from '../src/agents/sensitive-data.js';
import { agentsRoot, createAgent, getAgent, recordAgentSession, updateAgent } from '../src/agents/agent-store.js';
import { createWorkspace, getWorkspace, updateWorkspace } from '../src/agents/workspace-store.js';
import { CreateMeetingSchema, makeMeeting } from '../src/agents/meeting-store.js';
import { writeOrg } from '../src/agents/org-store.js';
import { buildSnapshot } from '../src/agents/snapshot.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import { acceptTask, delegate, rejectTask, reportResult, type DelegationDeps } from '../src/agents/delegation.js';
import { appendMessage, dmChannel } from '../src/agents/chat-store.js';
import { saveSkill } from '../src/agents/skill-store.js';
import { oneShot as learnOneShot } from '../src/agents/learning.js';
import { runReview, type ReviewSession } from '../src/agents/review.js';
import { createUsageMonitor } from '../src/agents/usage-monitor.js';
import { withV1Suffix } from '../src/custom-model-injection.js';
import { isFreeModelForHost, writeCustomModelHosts, type CustomModelHost } from '../src/custom-model-hosts.js';
import { casePath } from '../src/config/cases-dir.js';
import { dataPath, getDataDir } from '../src/config/instance.js';
import { Session } from '../src/session.js';
import { createChatService } from '../src/web/chat-service.js';
import { registerCustomModelRoutes } from '../src/web/routes/custom-model-routes.js';
import { registerAgentKnowledgeRoutes } from '../src/web/routes/agent-knowledge-routes.js';
import { registerAgentSkillRoutes } from '../src/web/routes/agent-skill-routes.js';
import { registerAgentOrgRoutes } from '../src/web/routes/agent-org-routes.js';
import { registerChatRoutes } from '../src/web/routes/chat-routes.js';
import { registerSessionRoutes } from '../src/web/routes/session-routes.js';
import { webviewFetch } from '../src/web/webview-egress.js';
import { createMockRouteContext } from './mocks/index.js';
import { installRouteErrorHandler } from '../src/web/route-error-handler.js';

vi.mock('../src/web/webview-egress.js', async () => {
  const actual = await vi.importActual<typeof import('../src/web/webview-egress.js')>('../src/web/webview-egress.js');
  return { ...actual, webviewFetch: vi.fn() };
});

const fetchMock = vi.mocked(webviewFetch);

const TEST_ENDPOINTS: CustomModelHost[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter (free models)',
    baseUrl: 'https://openrouter.ai/api',
    apiKey: 'sk-or-v1-fake0000000000',
    authStyle: 'bearer',
    freeModelsOnly: true,
    models: ['qwen/qwen3:free', 'openai/gpt-4o'],
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKey: 'gsk_fake00000000000000',
    authStyle: 'bearer',
    freeModelsOnly: true,
    models: ['llama-3.3-70b-versatile'],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKey: 'AIzaSyFake000000000000',
    authStyle: 'bearer',
    freeModelsOnly: true,
    models: ['gemini-2.5-flash'],
  },
  {
    id: 'nvidia',
    label: 'NVIDIA Build',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKey: 'nvapi-fake000000000000',
    authStyle: 'bearer',
    freeModelsOnly: true,
    models: ['meta/llama-3.1-8b-instruct'],
  },
  {
    id: 'local-llama',
    label: 'Local model',
    baseUrl: 'http://127.0.0.1:8080',
    models: ['local-coder'],
  },
];

beforeEach(async () => {
  fetchMock.mockReset();
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  await fs.rm(dataPath('linked-cases.json'), { force: true });
  resetConclaveDbForTests();
  await fs.mkdir(getDataDir(), { recursive: true });
  await writeCustomModelHosts(getDataDir(), TEST_ENDPOINTS);
  await fs.mkdir(casePath('open'), { recursive: true });
  await fs.mkdir(casePath('vault'), { recursive: true });
  await fs.mkdir(casePath('nofree'), { recursive: true });
});

afterEach(() => {
  fetchMock.mockReset();
});

describe('provider table, discovery URLs, and Groq 429 rotation', () => {
  it('defines all five free cloud providers cleanly with verified base URLs and training metadata', () => {
    expect(FREE_CLOUD_PROVIDERS.map((p) => p.id)).toEqual(['openrouter', 'groq', 'gemini', 'nvidia', 'opencode-zen']);
    expect(findFreeProviderByUrl('https://api.groq.com/openai/v1')?.mayTrain).toBe(false);
    expect(findFreeProviderByUrl('https://api.groq.com/openai/v1')?.rateLimitNote).toMatch(/8,000 tokens\/minute/);
    expect(findFreeProviderByUrl('https://generativelanguage.googleapis.com/v1beta/openai')?.mayTrain).toBe(true);
    expect(findFreeProviderByUrl('https://integrate.api.nvidia.com/v1')?.mayTrain).toBe(true);
    expect(FREE_CLOUD_PROVIDERS.find((p) => p.id === 'opencode-zen')?.needsKey).toBe(false);

    expect(withV1Suffix('https://api.groq.com/openai/v1')).toBe('https://api.groq.com/openai/v1');
    expect(withV1Suffix('https://generativelanguage.googleapis.com/v1beta/openai')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai'
    );
    expect(withV1Suffix('https://integrate.api.nvidia.com/v1')).toBe('https://integrate.api.nvidia.com/v1');
    expect(withV1Suffix('https://openrouter.ai/api')).toBe('https://openrouter.ai/api/v1');

    expect(isFreeModelForHost(TEST_ENDPOINTS[0], 'qwen/qwen3:free')).toBe(true);
    expect(isFreeModelForHost(TEST_ENDPOINTS[0], 'openai/gpt-4o')).toBe(false);
    expect(isFreeModelForHost(TEST_ENDPOINTS[1], 'llama-3.3-70b-versatile')).toBe(true);
    expect(isFreeModelForHost(TEST_ENDPOINTS[2], 'gemini-2.5-flash')).toBe(true);
    expect(isFreeModelForHost(TEST_ENDPOINTS[3], 'meta/llama-3.1-8b-instruct')).toBe(true);
    expect(isFreeModelForHost(TEST_ENDPOINTS[4], 'local-coder')).toBe(false);

    const pub = publicFreeProviderInfo();
    expect(pub).toHaveLength(5);
    expect('isFreeModel' in pub[0]).toBe(false);
  });

  it('uses provider-specific model paths during discovery and endpoint probing', async () => {
    const app = Fastify({ logger: false });
    installRouteErrorHandler(app);
    registerCustomModelRoutes(app);

    const providersRes = await app.inject({ method: 'GET', url: '/api/model-endpoints/providers' });
    expect(providersRes.statusCode).toBe(200);
    expect(providersRes.json().data.map((p: { id: string }) => p.id)).toEqual([
      'openrouter',
      'groq',
      'gemini',
      'nvidia',
      'opencode-zen',
    ]);

    const seenUrls: string[] = [];
    fetchMock.mockImplementation(async (url: URL | string, init?: RequestInit) => {
      const u = url instanceof URL ? url : new URL(String(url));
      seenUrls.push(u.href);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      const auth = hdrs['authorization'] ?? hdrs['Authorization'];
      expect(auth).toMatch(/^Bearer /);
      if (u.hostname === 'generativelanguage.googleapis.com') {
        expect(u.pathname).toBe('/v1beta/openai/models');
        return new Response(JSON.stringify({ data: [{ id: 'gemini-2.5-flash' }] }), { status: 200 });
      }
      if (u.hostname === 'api.groq.com') {
        expect(u.pathname).toBe('/openai/v1/models');
        return new Response(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [{ id: 'meta/llama-3.1-8b-instruct' }] }), { status: 200 });
    });

    const gemRes = await app.inject({ method: 'POST', url: '/api/model-endpoints/gemini/discover-models' });
    expect(gemRes.statusCode).toBe(200);
    expect(gemRes.json().data.models).toEqual(['gemini-2.5-flash']);

    const groqRes = await app.inject({ method: 'POST', url: '/api/model-endpoints/groq/discover-models' });
    expect(groqRes.statusCode).toBe(200);
    expect(groqRes.json().data.models).toEqual(['llama-3.3-70b-versatile']);

    const monitor = createUsageMonitor({
      planUsage: () => null,
      endpoints: async () =>
        TEST_ENDPOINTS.map((e) => ({ id: e.id, label: e.label, baseUrl: e.baseUrl, apiKey: e.apiKey })),
      clisInUse: async () => [],
      probeUsageScreen: async () => null,
      fetch: webviewFetch as unknown as typeof fetch,
      onChange: () => {},
    });
    const readings = await monitor.refresh();
    expect(readings.find((r) => r.source === 'gemini')?.tier).toBe('free');
    expect(readings.find((r) => r.source === 'groq')?.tier).toBe('free');
    expect(readings.find((r) => r.source === 'groq')?.note).toMatch(/8,000/);
    expect(seenUrls).toContain('https://generativelanguage.googleapis.com/v1beta/openai/models');
    expect(seenUrls).toContain('https://api.groq.com/openai/v1/models');
    expect(seenUrls).toContain('https://integrate.api.nvidia.com/v1/models');
  });

  it('classifies Groq 429 and TPM limits for rotation', () => {
    const bare429 = classifyLimit('Error from Groq: HTTP 429');
    expect(bare429?.backoff).toBe(true);
    const tpm = classifyLimit('rate_limit_exceeded: tokens per minute limit 8000 reached');
    expect(tpm?.backoff).toBe(true);
  });
});

describe('free-tier worker rules (never lead, PA, moderator, channel spy, or unreviewed done)', () => {
  it('recognizes free-tier agents and refuses them as workspace lead or Personal assistant', async () => {
    await createAgent({
      id: 'lead',
      name: 'Lead',
      preferredCli: 'claude',
      cliChain: [{ cli: 'claude' }],
    });
    await createAgent({
      id: 'groq-worker',
      name: 'GroqWorker',
      preferredCli: 'opencode',
      cliChain: [{ cli: 'opencode', endpoint: 'groq', model: 'llama-3.3-70b-versatile' }],
    });
    await createAgent({
      id: 'zen-worker',
      name: 'ZenWorker',
      preferredCli: 'opencode',
      cliChain: [{ cli: 'opencode', model: 'opencode/minimax-m2.5-free' }],
    });

    const groqAgent = await getAgent('groq-worker');
    const zenAgent = await getAgent('zen-worker');
    const leadAgent = await getAgent('lead');

    expect(
      isFreeCloudChoice({ cli: 'opencode', endpoint: 'groq', model: 'llama-3.3-70b-versatile' }, TEST_ENDPOINTS)
    ).toBe(true);
    expect(isFreeCloudChoice({ cli: 'opencode', model: 'opencode/minimax-m2.5-free' }, TEST_ENDPOINTS)).toBe(true);
    expect(isFreeCloudChoice({ cli: 'opencode', endpoint: 'local-llama', model: 'local-coder' }, TEST_ENDPOINTS)).toBe(
      false
    );
    expect(
      isFreeChoice({ cli: 'opencode', endpoint: 'nvidia', model: 'meta/llama-3.1-8b-instruct' }, [], TEST_ENDPOINTS)
    ).toBe(true);
    expect(isPooledFree({ cli: 'opencode', endpoint: 'gemini', model: 'gemini-2.5-flash' }, TEST_ENDPOINTS)).toBe(true);

    expect(isFreeTierAgent(groqAgent, TEST_ENDPOINTS)).toBe(true);
    expect(isFreeTierAgent(zenAgent, TEST_ENDPOINTS)).toBe(true);
    expect(isFreeTierAgent(leadAgent, TEST_ENDPOINTS)).toBe(false);

    // Refused as Personal assistant on create and update
    await expect(
      createAgent({
        id: 'bad-pa',
        name: 'BadPA',
        preferredCli: 'opencode',
        cliChain: [{ cli: 'opencode', endpoint: 'gemini', model: 'gemini-2.5-flash' }],
        permissions: { assistant: true },
      })
    ).rejects.toThrow(/personal assistant/i);
    await expect(updateAgent('groq-worker', { permissions: { assistant: true } })).rejects.toThrow(
      /personal assistant/i
    );

    // Refused as workspace lead on create and update
    await expect(
      createWorkspace({ name: 'BadLead', caseName: 'open', lead: 'groq-worker', agents: ['groq-worker'] })
    ).rejects.toThrow(/lead/i);

    const ws = await createWorkspace({
      name: 'Open',
      caseName: 'open',
      lead: 'lead',
      agents: ['lead', 'groq-worker'],
    });
    await expect(updateWorkspace(ws.id, { lead: 'zen-worker' })).rejects.toThrow(/lead/i);
    await expect(
      updateAgent('lead', {
        cliChain: [{ cli: 'opencode', endpoint: 'nvidia', model: 'meta/llama-3.1-8b-instruct' }],
      })
    ).rejects.toThrow(/lead/i);

    // Making an existing PA free-tier is also refused
    await updateAgent('lead', { permissions: { assistant: true } });
    await expect(
      updateAgent('lead', {
        cliChain: [{ cli: 'opencode', model: 'opencode/minimax-m2.5-free' }],
      })
    ).rejects.toThrow(/personal assistant/i);
  });

  it('strips lead memory and team roster from free-tier snapshots and blocks shared knowledge/history endpoints', async () => {
    await createAgent({ id: 'lead', name: 'Lead', preferredCli: 'claude', cliChain: [{ cli: 'claude' }] });
    await createAgent({
      id: 'worker',
      name: 'Worker',
      preferredCli: 'opencode',
      cliChain: [{ cli: 'opencode', endpoint: 'gemini', model: 'gemini-2.5-flash' }],
    });
    const ws = await createWorkspace({ name: 'Open', caseName: 'open', lead: 'lead', agents: ['lead', 'worker'] });

    // Free-tier agent cannot be meeting moderator (when lead is free-tier, moderator is omitted)
    const badLeadMeeting = makeMeeting(
      { id: ws.id, lead: 'worker' },
      CreateMeetingSchema.parse({
        topic: 'Plan',
        mode: 'review',
        participants: ['worker', 'lead'],
        leadModerates: true,
      }),
      Date.now(),
      { freeTierLead: true }
    );
    expect(badLeadMeeting.moderator).toBeUndefined();

    const workerAgent = await getAgent('worker');
    const freeSnap = await buildSnapshot({
      agent: workerAgent,
      caseName: 'open',
      freeTier: true,
      extra: [{ title: 'Brief', items: ['Fix bug with key gsk_fakeSecretValue1234567890'], prose: true }],
    });
    expect(freeSnap).not.toContain('YOUR TEAM');
    expect(freeSnap).not.toContain('WHAT YOU KNOW ABOUT THE USER');
    expect(freeSnap).not.toContain('ORGANIZATION');
    expect(freeSnap).not.toContain('gsk_fakeSecretValue1234567890');
    expect(freeSnap).toContain('[REDACTED]');

    // Register a real free-tier agent session in the Conclave DB
    await recordAgentSession('sess-free-1', {
      agentId: 'worker',
      caseName: 'open',
      mode: 'opencode',
      endpoint: 'gemini',
      model: 'gemini-2.5-flash',
      freeTier: true,
    });

    const app = Fastify({ logger: false });
    installRouteErrorHandler(app);
    registerAgentKnowledgeRoutes(app);
    registerAgentSkillRoutes(app);
    const chat = createChatService({
      start: async () => 's1',
      send: async () => {},
      alive: () => true,
      working: () => false,
      broadcast: () => {},
    });
    registerChatRoutes(app, chat);

    const memProjectRes = await app.inject({
      method: 'POST',
      url: '/api/agents/worker/memory',
      headers: { 'x-conclave-parent-session': 'sess-free-1' },
      payload: { target: 'project', op: 'add', caseName: 'open', text: 'Shared note' },
    });
    expect(memProjectRes.statusCode).toBe(403);

    const memSelfRes = await app.inject({
      method: 'POST',
      url: '/api/agents/worker/memory',
      headers: { 'x-conclave-parent-session': 'sess-free-1' },
      payload: { target: 'memory', op: 'add', text: 'Private note' },
    });
    expect(memSelfRes.statusCode).toBe(200);

    const skillShareRes = await app.inject({
      method: 'POST',
      url: '/api/agents/worker/skills/demo/share',
      headers: { 'x-conclave-parent-session': 'sess-free-1' },
      payload: { share: true },
    });
    expect(skillShareRes.statusCode).toBe(403);

    await saveSkill('worker', { name: 'local-only', description: 'demo', body: 'hi', writer: 'human' }, 'create');
    expect((await getAgent('worker')).id).toBe('worker');

    // Channel history blocked for free-tier caller, single handed-over thread allowed
    const rootMsg = await appendMessage(ws, {
      channel: 'tasks',
      author: { kind: 'agent', id: 'lead', name: 'Lead' },
      text: 'Task handoff',
    });
    const histRes = await app.inject({
      method: 'GET',
      url: `/api/workspaces/${ws.id}/channels/tasks/messages`,
      headers: { 'x-conclave-parent-session': 'sess-free-1' },
    });
    expect(histRes.statusCode).toBe(403);

    const threadRes = await app.inject({
      method: 'GET',
      url: `/api/workspaces/${ws.id}/channels/tasks/messages?thread=${encodeURIComponent(rootMsg.id)}`,
      headers: { 'x-conclave-parent-session': 'sess-free-1' },
    });
    expect(threadRes.statusCode).toBe(200);
    expect(threadRes.json().data.messages).toHaveLength(1);
  });

  it('requires lead/human acceptance before a free-tier worker task becomes done', async () => {
    await createAgent({ id: 'lead', name: 'Lead', preferredCli: 'claude', cliChain: [{ cli: 'claude' }] });
    await createAgent({
      id: 'worker',
      name: 'Worker',
      preferredCli: 'opencode',
      cliChain: [{ cli: 'opencode', endpoint: 'groq', model: 'llama-3.3-70b-versatile' }],
    });
    const ws = await createWorkspace({ name: 'Open', caseName: 'open', lead: 'lead', agents: ['lead', 'worker'] });

    await writeOrg({
      nodes: {
        lead: { reportsTo: 'human', canDelegateTo: ['worker'] },
        worker: { reportsTo: 'lead' },
      },
    });
    const alive = new Set<string>();
    let n = 0;
    const deps: DelegationDeps = {
      startWorker: async () => {
        const sessionId = `s-w${++n}`;
        alive.add(sessionId);
        return { sessionId };
      },
      sessionAlive: (id) => alive.has(id),
      sessionCostUsd: () => 0,
      stopSession: async (id) => {
        alive.delete(id);
      },
      pickCli: async (_t, a) => {
        const c = a.cliChain?.[0];
        return { cli: c?.cli ?? a.preferredCli, endpoint: c?.endpoint, model: c?.model };
      },
      notify: () => {},
    };

    const { task } = await delegate(
      { from: 'lead', to: 'worker', title: 'Audit', brief: 'Check build', caseName: 'open' },
      deps
    );
    const reported = await reportResult(task.workerSessionId!, { status: 'done', summary: 'Checked ok' }, deps);
    expect(reported.state).toBe('review');

    // Worker cannot self-accept
    await expect(acceptTask(task.id, 'worker', undefined, deps)).rejects.toThrow();

    // Lead accepts -> done
    const accepted = await acceptTask(task.id, 'lead', undefined, deps);
    expect(accepted.state).toBe('done');

    // Second task rejected -> failed
    const { task: t2 } = await delegate(
      { from: 'lead', to: 'worker', title: 'Docs', brief: 'Write README', caseName: 'open' },
      deps
    );
    const rep2 = await reportResult(t2.workerSessionId!, { status: 'done', summary: 'Drafted' }, deps);
    expect(rep2.state).toBe('review');
    const rejected = await rejectTask(t2.id, 'human', 'Missing examples', deps);
    expect(rejected.state).toBe('failed');

    // Route endpoint smoke test for accept/reject
    const app = Fastify({ logger: false });
    installRouteErrorHandler(app);
    registerAgentOrgRoutes(app, deps);
    const { task: t3 } = await delegate(
      { from: 'lead', to: 'worker', title: 'Lint', brief: 'Run lint', caseName: 'open' },
      deps
    );
    await reportResult(t3.workerSessionId!, { status: 'done', summary: 'Clean' }, deps);
    const acceptRes = await app.inject({ method: 'POST', url: `/api/tasks/${t3.id}/accept`, payload: {} });
    expect(acceptRes.statusCode).toBe(200);
    expect(acceptRes.json().data.state).toBe('done');
    expect((await getWorkspace(ws.id)).lead).toBe('lead');
  });
});

describe('sensitive and "No free cloud tiers here" workspace enforcement', () => {
  it('blocks every free cloud tier in sensitive and noFreeCloudTiers workspaces at launch and model calls', async () => {
    await createAgent({ id: 'lead', name: 'Lead', preferredCli: 'claude', cliChain: [{ cli: 'claude' }] });
    await createWorkspace({
      name: 'Vault',
      caseName: 'vault',
      lead: 'lead',
      sensitive: true,
      allowedSources: ['groq', 'gemini', 'nvidia', 'openrouter', 'claude'],
    });
    const noFreeWs = await createWorkspace({
      name: 'NoFree',
      caseName: 'nofree',
      lead: 'lead',
      noFreeCloudTiers: true,
    });
    expect(noFreeWs.noFreeCloudTiers).toBe(true);

    const freeChoices = [
      { cli: 'opencode', endpoint: 'openrouter', model: 'qwen/qwen3:free' },
      { cli: 'opencode', endpoint: 'groq', model: 'llama-3.3-70b-versatile' },
      { cli: 'opencode', endpoint: 'gemini', model: 'gemini-2.5-flash' },
      { cli: 'opencode', endpoint: 'nvidia', model: 'meta/llama-3.1-8b-instruct' },
      { cli: 'opencode', model: 'opencode/minimax-m2.5-free' },
    ];

    for (const c of freeChoices) {
      // Sensitive workspace refuses even when listed in allowedSources
      expect(isAllowedChoice(c, { allowedSources: ['groq', 'gemini', 'nvidia', 'openrouter'] }, TEST_ENDPOINTS)).toBe(
        false
      );
      expect(await sensitiveLaunchRefusal(c, { caseName: 'vault' })).toMatch(/free cloud tier|sensitive/i);
      // No-free-cloud-tiers workspace refuses all 5 free cloud tiers
      expect(await sensitiveLaunchRefusal(c, { caseName: 'nofree' })).toMatch(/free cloud tier/i);
    }

    // Paid coding agent and local model server still work in NoFree workspace
    expect(await sensitiveLaunchRefusal({ cli: 'claude' }, { caseName: 'nofree' })).toBeUndefined();
    expect(
      await sensitiveLaunchRefusal(
        { cli: 'opencode', endpoint: 'local-llama', model: 'local-coder' },
        { caseName: 'nofree' }
      )
    ).toBeUndefined();

    // Direct Session startup blocks launching a free cloud tier in noFree / sensitive workspace
    // before touching mux.createSession or spawning any child process.
    let spawned = false;
    const s = new Session({
      workingDir: casePath('nofree'),
      mode: 'opencode',
      useMux: true,
      mux: {
        isPaneDead: () => false,
        createSession: async () => {
          spawned = true;
          throw new Error('mux.createSession must not be reached');
        },
        muxSessionExists: () => false,
      } as never,
      openCodeConfig: { model: 'opencode/minimax-m2.5-free' },
    });
    await expect(s.startInteractive()).rejects.toThrow(/free cloud tier/i);
    expect(spawned).toBe(false);
    await expect(s.runPrompt('hello')).rejects.toThrow(/free cloud tier/i);

    // Conclave's own learning oneShot call refuses free-tier review model in nofree & vault workspaces
    const reviewAgent = await createAgent({
      id: 'reviewer-free',
      name: 'ReviewerFree',
      preferredCli: 'opencode',
      review: { cli: 'opencode', model: 'opencode/minimax-m2.5-free', timing: 'perTurn', method: 'auto' },
    });
    await expect(learnOneShot(reviewAgent, 'summarize', { caseName: 'nofree' })).rejects.toThrow(/free cloud tier/i);
    await expect(learnOneShot(reviewAgent, 'summarize', { caseName: 'vault' })).rejects.toThrow(
      /sensitive|free cloud tier/i
    );

    // runReview returns cleanly (skips review) when refused by sensitive / noFreeCloudTiers
    const reviewSession: ReviewSession = {
      id: 'rev-1',
      mode: 'opencode',
      workingDir: casePath('nofree'),
      isWorking: false,
      idle: () => true,
      send: () => {},
      model: 'opencode/minimax-m2.5-free',
    };
    expect(await runReview(reviewSession, 'perTurn')).toBe('skipped');

    // Quick-start and custom-model HTTP routes enforce 403
    const ctx = createMockRouteContext();
    const session = ctx.sessions.get('test-session-1')!;
    session.workingDir = casePath('nofree');
    const app = Fastify({ logger: false });
    await app.register(fastifyCookie);
    installRouteErrorHandler(app);
    registerSessionRoutes(app, ctx as never);

    const qsRes = await app.inject({
      method: 'POST',
      url: '/api/quick-start',
      payload: {
        caseName: 'nofree',
        mode: 'opencode',
        openCodeConfig: { model: 'opencode/minimax-m2.5-free' },
      },
    });
    expect(qsRes.json()).toMatchObject({ success: false, errorCode: 'FORBIDDEN' });

    const cmRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/custom-model`,
      payload: { endpointId: 'groq', modelId: 'llama-3.3-70b-versatile' },
    });
    expect(cmRes.json()).toMatchObject({ success: false, errorCode: 'FORBIDDEN' });
  });
});

describe('no secrets sent to free tiers', () => {
  it('flags sensitive filenames and scrubs API keys across inputs, chat delivery, and uploads', async () => {
    expect(isSensitiveFreeTierFile('.env')).toBe(true);
    expect(isSensitiveFreeTierFile('/app/.env.production')).toBe(true);
    expect(isSensitiveFreeTierFile('server.pem')).toBe(true);
    expect(isSensitiveFreeTierFile('id_ed25519')).toBe(true);
    expect(isSensitiveFreeTierFile('notes.md')).toBe(false);

    const scrubbed = sanitizeTextForFreeTier(
      'keys: nvapi-fakeKeyValue12345 gsk_fakeKeyValue12345 AIzaSyFakeKeyValue1234567890abcdefghijk sk-ant-fakeKeyValue1234567'
    );
    expect(scrubbed).not.toContain('nvapi-fakeKeyValue');
    expect(scrubbed).not.toContain('gsk_fakeKeyValue');
    expect(scrubbed).not.toContain('AIzaSyFakeKeyValue');
    expect(scrubbed).not.toContain('sk-ant-fakeKeyValue');

    await createAgent({ id: 'lead', name: 'Lead', preferredCli: 'claude', cliChain: [{ cli: 'claude' }] });
    await createAgent({
      id: 'worker',
      name: 'Worker',
      preferredCli: 'opencode',
      cliChain: [{ cli: 'opencode', endpoint: 'groq', model: 'llama-3.3-70b-versatile' }],
    });
    const ws = await createWorkspace({ name: 'Open', caseName: 'open', lead: 'lead', agents: ['lead', 'worker'] });

    // Chat delivery omits sensitive attachments and redacts message text for free-tier workers
    const delivered: string[] = [];
    const chat = createChatService({
      start: async (_w, _a, p) => {
        delivered.push(p);
        return 's-chat-1';
      },
      send: async () => {},
      alive: () => true,
      working: () => false,
      broadcast: () => {},
      isFreeTier: async (_ws, agentId) => agentId === 'worker',
    });
    await chat.postHuman(
      ws,
      {
        channel: dmChannel('worker'),
        text: 'Use key nvapi-fakeSecretToken12345 please',
        files: [
          { name: '.env.local', path: '.env.local', mime: 'text/plain', size: 12 },
          { name: 'spec.md', path: 'spec.md', mime: 'text/markdown', size: 12 },
        ],
      },
      { kind: 'human', id: 'boss', name: 'Boss' }
    );
    await new Promise((r) => setTimeout(r, 40));
    expect(delivered.length).toBeGreaterThan(0);
    expect(delivered[0]).not.toContain('nvapi-fakeSecretToken12345');
    expect(delivered[0]).toContain('[REDACTED]');
    expect(delivered[0]).not.toContain('.env.local');
    expect(delivered[0]).toContain('spec.md');

    // Session input + upload-image scrub secrets & refuse .env for free-tier sessions
    const ctx = createMockRouteContext();
    const session = ctx.sessions.get('test-session-1')!;
    session.workingDir = casePath('open');
    Object.defineProperty(session, 'launchChoice', {
      value: { cli: 'opencode', endpoint: 'groq', model: 'llama-3.3-70b-versatile' },
      configurable: true,
    });

    const app = Fastify({ logger: false });
    await app.register(fastifyCookie);
    await app.register(fastifyMultipart, { limits: { fileSize: 1024 * 1024, files: 1, fields: 4 } });
    installRouteErrorHandler(app);
    registerSessionRoutes(app, ctx as never);

    const inputRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/input`,
      payload: { input: 'token nvapi-fakeInputSecret12345\n' },
    });
    expect(inputRes.statusCode).toBe(200);
    expect(session.writeBuffer.join('')).not.toContain('nvapi-fakeInputSecret12345');

    const boundary = '----ConclaveTestBoundary';
    const buildMultipart = (filename: string, body: string) =>
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="image"; filename="${filename}"\r\n` +
          `Content-Type: text/plain\r\n\r\n` +
          `${body}\r\n--${boundary}--\r\n`
      );

    const envRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/paste-image`,
      headers: { 'x-conclave-csrf': '1', 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: buildMultipart('.env.local', 'SECRET=123'),
    });
    expect(envRes.statusCode).toBe(403);

    const txtRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/paste-image`,
      headers: { 'x-conclave-csrf': '1', 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: buildMultipart('notes.txt', 'hello gsk_fakeUploadSecret12345'),
    });
    expect(txtRes.statusCode).toBe(200);
    const uploadedPath = txtRes.json().path as string;
    const savedText = await fs.readFile(uploadedPath, 'utf8');
    expect(savedText).not.toContain('gsk_fakeUploadSecret12345');
    expect(savedText).toContain('[REDACTED]');
  });
});
