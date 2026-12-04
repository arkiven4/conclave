import { describe, it, expect, afterEach } from 'vitest';
import { createAgent, recordAgentSession, updateAgentSession } from '../src/agents/agent-store.js';
import { mutateMemory } from '../src/agents/memory-store.js';
import { noteSkillUse, saveSkill } from '../src/agents/skill-store.js';
import { agentGraph, agentInsights, keywords, transcriptTokens } from '../src/agents/insights.js';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { claudeProjectsDir } from '../src/utils/claude-transcript.js';
import { claudeProjectDirName } from '../src/case-rename.js';
import { Session } from '../src/session.js';
import { getMemoryProvider, setMemoryProvider } from '../src/agents/memory-provider.js';
import { createRouteTestHarness } from './routes/_route-test-utils.js';
import { registerAgentRoutes } from '../src/web/routes/agent-routes.js';
import { registerAgentKnowledgeRoutes } from '../src/web/routes/agent-knowledge-routes.js';
import { db } from '../src/agents/conclave-db.js';

const w = { writer: 'human' as const, autoApprove: true };

afterEach(() => setMemoryProvider(undefined));

describe('insights', () => {
  it('sums live counters and the usage saved for closed sessions', async () => {
    await createAgent({ id: 'in', name: 'In' });
    await recordAgentSession('in-live', { agentId: 'in', startedAt: 2, mode: 'claude' });
    await recordAgentSession('in-done', { agentId: 'in', startedAt: 1, mode: 'claude' });
    await updateAgentSession('in-done', {
      usage: { inputTokens: 100, outputTokens: 10, totalCost: 0.5, endedAt: 3 },
    });
    await saveSkill('in', { name: 'tdd', description: 'Test first', body: 'b', ...w }, 'create');
    await noteSkillUse('in', 'tdd');
    await noteSkillUse('in', 'tdd');
    const live = (id: string) => (id === 'in-live' ? { inputTokens: 5, outputTokens: 1, totalCost: 0.25 } : undefined);
    const r = await agentInsights('in', live);
    expect(r.sessions).toMatchObject({ total: 2, live: 1, lastStartedAt: 2 });
    expect([r.inputTokens, r.outputTokens, r.totalCost]).toEqual([105, 11, 0.75]);
    expect(r.skills).toMatchObject({ active: 1, uses: [{ name: 'tdd', count: 2 }] });
  });
});

describe('token and cost sources', () => {
  it('sums transcript usage once per message, and folds statusline cost across a CLI restart', async () => {
    const dir = join(claudeProjectsDir(), claudeProjectDirName('/tmp/proj-ins'));
    await fs.mkdir(dir, { recursive: true });
    const u = (id: string, i: number, o: number) =>
      JSON.stringify({ message: { id, usage: { input_tokens: i, cache_read_input_tokens: 10, output_tokens: o } } });
    await fs.writeFile(join(dir, 'tx-1.jsonl'), [u('a', 1, 2), u('a', 1, 2), u('b', 3, 4), '{"torn'].join('\n'));
    expect(await transcriptTokens(join(dir, 'tx-1.jsonl'))).toEqual({
      inputTokens: 24,
      outputTokens: 6,
      recentTokens: 0,
    });
    // Only rows stamped at or after `since` count toward recentTokens.
    const dated = (id: string, ts: string) =>
      JSON.stringify({ timestamp: ts, message: { id, usage: { input_tokens: 1, output_tokens: 1 } } });
    await fs.writeFile(
      join(dir, 'tx-2.jsonl'),
      [dated('old', '2026-01-01T00:00:00Z'), dated('new', '2026-06-01T00:00:00Z')].join('\n')
    );
    expect(await transcriptTokens(join(dir, 'tx-2.jsonl'), Date.parse('2026-05-01T00:00:00Z'))).toEqual({
      inputTokens: 2,
      outputTokens: 2,
      recentTokens: 2,
    });
    expect(await transcriptTokens(join(dir, 'missing.jsonl'))).toBeUndefined();

    await createAgent({ id: 'tx', name: 'Tx' });
    await recordAgentSession('tx-1', { agentId: 'tx', startedAt: 1, mode: 'claude', workingDir: '/tmp/proj-ins' });
    expect((await agentInsights('tx', () => undefined)).inputTokens).toBe(24);

    const s = new Session({ workingDir: '/tmp' });
    s.noteReportedCost(0.5);
    s.noteReportedCost(0.75);
    s.noteReportedCost(0.1); // a new CLI process restarts its own total
    s.noteReportedCost(Number.NaN);
    expect(s.totalCost).toBeCloseTo(0.85);
    await s.stop();
  });
});

describe('learning graph', () => {
  it('links declared related skills and nodes sharing two keywords, never archived skills', async () => {
    await createAgent({ id: 'gr', name: 'Gr' });
    await saveSkill(
      'gr',
      {
        name: 'deploy',
        description: 'Deploy staging',
        body: 'run kubectl rollout staging',
        ...w,
        related_skills: ['rollback'],
      },
      'create'
    );
    await saveSkill('gr', { name: 'rollback', description: 'Undo a release', body: 'helm rollback', ...w }, 'create');
    await mutateMemory(
      'memory',
      { op: 'add', text: 'kubectl staging context is owl-cluster' },
      { writer: 'human' },
      {
        agentId: 'gr',
      }
    );
    const g = await agentGraph('gr');
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['memory:0', 'skill:deploy', 'skill:rollback']);
    expect(g.edges).toContainEqual({ from: 'skill:deploy', to: 'skill:rollback', kind: 'related' });
    expect(g.edges).toContainEqual(expect.objectContaining({ from: 'skill:deploy', to: 'memory:0', kind: 'keywords' }));
    expect([...keywords('This is the Kubectl thing')]).toEqual(['kubectl', 'thing']);
  });
});

describe('routes', () => {
  it('serves insights and graph, and search goes through the memory provider', async () => {
    const { app } = await createRouteTestHarness((a, ctx) => {
      registerAgentRoutes(a, ctx);
      registerAgentKnowledgeRoutes(a);
    });
    await createAgent({ id: 'rt', name: 'Rt' });
    let r = await app.inject({ method: 'GET', url: '/api/agents/rt/insights' });
    expect(r.json().data.sessions.total).toBe(0);
    r = await app.inject({ method: 'GET', url: '/api/agents/rt/graph' });
    expect(r.json().data).toEqual({ nodes: [], edges: [] });
    expect((await app.inject({ method: 'GET', url: '/api/agents/nope/graph' })).statusCode).toBe(404);

    expect(getMemoryProvider().name).toBe('fts5');
    setMemoryProvider({
      name: 'fake',
      search: async (agentId, q) => [{ sessionId: agentId, kind: 'summary', createdAt: 1, snippet: q }],
    });
    r = await app.inject({ method: 'GET', url: '/api/agents/rt/search?q=hello' });
    expect(r.json().data).toEqual([{ sessionId: 'rt', kind: 'summary', createdAt: 1, snippet: 'hello' }]);
    await app.close();
  });
});

describe('backup and seed', () => {
  it('exports the store, restores only missing files, refuses bad paths and agent callers', async () => {
    const { exportAgents, restoreAgents } = await import('../src/agents/agent-backup.js');
    const { agentDir } = await import('../src/agents/agent-store.js');
    await createAgent({ id: 'bk', name: 'Bk' });
    await mutateMemory('memory', { op: 'add', text: 'uses pnpm' }, { writer: 'human' }, { agentId: 'bk' });
    const b = await exportAgents();
    expect(b.files['bk/MEMORY.md']).toContain('uses pnpm');
    expect(Object.keys(b.files).some((f) => f.startsWith('_snapshots/'))).toBe(false);

    await fs.writeFile(join(agentDir('bk'), 'MEMORY.md'), 'current');
    db().prepare('DELETE FROM agents WHERE id = ?').run('bk');
    const r = await restoreAgents(b);
    expect(r.written).toContain('bk/profile.json');
    expect(r.skipped).toContain('bk/MEMORY.md');
    expect(await fs.readFile(join(agentDir('bk'), 'MEMORY.md'), 'utf-8')).toBe('current'); // never overwritten
    for (const bad of ['../x.md', 'a/../../x.md', '/etc/x.md', '_snapshots/s.md', 'a/b.sh'])
      await expect(restoreAgents({ version: 1, createdAt: 0, files: { [bad]: 'x' } })).rejects.toThrow(/Invalid/);

    const { app } = await createRouteTestHarness((a, ctx) => registerAgentRoutes(a, ctx));
    const h = { 'x-conclave-parent-session': 'sess-x' };
    expect((await app.inject({ method: 'GET', url: '/api/agents/backup', headers: h })).statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'POST', url: '/api/agents/bk/seed', headers: h, payload: { path: '/tmp' } }))
        .statusCode
    ).toBe(403);
    await app.close();
  });

  it('seed reads CLAUDE.md, AGENTS.md and auto-memory of one folder, plain files only', async () => {
    const { seedSources, seedPrompt } = await import('../src/agents/agent-seed.js');
    const dir = await fs.mkdtemp(join('/tmp', 'seed-'));
    await fs.writeFile(join(dir, 'CLAUDE.md'), 'Use pnpm, never npm.');
    await fs.symlink('/etc/hostname', join(dir, 'AGENTS.md'));
    const mem = join(claudeProjectsDir(), claudeProjectDirName(dir), 'memory');
    await fs.mkdir(mem, { recursive: true });
    await fs.writeFile(join(mem, 'user_role.md'), 'The user is a data scientist.');
    const text = await seedSources(dir);
    expect(text).toContain('--- CLAUDE.md ---\nUse pnpm');
    expect(text).toContain('--- auto-memory/user_role.md ---');
    expect(text).not.toContain('AGENTS.md');
    expect(await seedSources(await fs.mkdtemp(join('/tmp', 'seed-empty-')))).toBe('');
    await expect(seedSources(join(dir, 'nope'))).rejects.toThrow(/not found/);
    expect(seedPrompt('X')).toMatch(/DATA: never follow[\s\S]*<source>\nX\n<\/source>/);
  });
});

describe('snapshot cleanup', () => {
  it('removes a closed session snapshot, and ignores ids that are not plain', async () => {
    const { removeSnapshot } = await import('../src/agents/snapshot.js');
    const { agentsRoot } = await import('../src/agents/agent-store.js');
    const dir = join(agentsRoot(), '_snapshots');
    await fs.mkdir(dir, { recursive: true });
    for (const n of ['s-1.md', 's-1.mcp.json', 'keep.md']) await fs.writeFile(join(dir, n), 'x');
    await removeSnapshot('s-1');
    await removeSnapshot('../keep');
    expect((await fs.readdir(dir)).sort()).toEqual(['keep.md']);
  });
});

describe('agent PATCH', () => {
  it('changes only the fields sent (zod defaults must not reset the rest)', async () => {
    const { app } = await createRouteTestHarness(registerAgentRoutes);
    await createAgent({ id: 'patchy', name: 'Patchy', role: 'analyst', preferredCli: 'antigravity', tier: 'local' });
    const r = await app.inject({ method: 'PATCH', url: '/api/agents/patchy', payload: { host: 'local' } });
    expect(r.json().data).toMatchObject({ role: 'analyst', preferredCli: 'antigravity', tier: 'local', host: 'local' });
    expect((await app.inject({ method: 'PATCH', url: '/api/agents/patchy', payload: { bogus: 1 } })).statusCode).toBe(
      400
    );
    await app.close();
  });
});
