/** Sensitive-data workspaces: what may start there, and what may leave. */
import { beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { agentsRoot, createAgent, recordAgentSession } from '../src/agents/agent-store.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import {
  touchesSensitive,
  isAllowedChoice,
  sensitiveLaunchRefusal,
  withoutSensitive,
} from '../src/agents/sensitive-data.js';
import { createWorkspace, getWorkspace, updateWorkspace } from '../src/agents/workspace-store.js';
import { casePath } from '../src/config/cases-dir.js';
import { dataPath, getDataDir } from '../src/config/instance.js';
import { registerAgentKnowledgeRoutes } from '../src/web/routes/agent-knowledge-routes.js';
import { Session } from '../src/session.js';

const local = { cli: 'opencode', endpoint: 'llama', model: 'qwen' };

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  await fs.rm(dataPath('linked-cases.json'), { force: true });
  resetConclaveDbForTests();
  await fs.mkdir(getDataDir(), { recursive: true });
  await fs.writeFile(
    dataPath('custom-model-hosts.json'),
    JSON.stringify([
      { id: 'llama', label: 'llama', baseUrl: 'http://127.0.0.1:8080/v1' },
      { id: 'cloud', label: 'cloud', baseUrl: 'https://api.example.com/v1' },
    ])
  );
  await createAgent({ id: 'rae', name: 'Rae', cliChain: [{ cli: 'claude' }, local] });
  await fs.mkdir(casePath('ward'), { recursive: true });
  await createWorkspace({ name: 'Ward', caseName: 'ward', lead: 'rae', sensitive: true });
  await createWorkspace({ name: 'Open', caseName: 'open', lead: 'rae' });
});

describe('what may start', () => {
  it('refuses cloud CLIs and endpoints, allows this computer, a shell and other folders', async () => {
    const dir = casePath('ward');
    const at = (c: Parameters<typeof sensitiveLaunchRefusal>[0], where: object = { dir }) =>
      sensitiveLaunchRefusal(c, where);
    expect(await at({ cli: 'claude' })).toMatch(/sensitive data/);
    expect(await at({ cli: 'claude' }, { dir: join(dir, '.claude/worktrees/x') })).toMatch(/sensitive/);
    expect(await at({ cli: 'claude' }, { caseName: 'ward' })).toMatch(/sensitive/);
    expect(await at({ cli: 'opencode', endpoint: 'cloud', model: 'm' })).toMatch(/cloud/);
    expect(await at({ cli: 'opencode', endpoint: 'llama', model: 'gpt-oss:120b-cloud' })).toMatch(/sensitive/);
    expect(await at(local)).toBeUndefined();
    expect(await at({ cli: 'shell' })).toBeUndefined();
    expect(await at({ cli: 'claude' }, { dir: `${dir}-2`, caseName: 'open' })).toBeUndefined();
  });

  it('follows a linked folder, a symlink and the user’s allowance', async () => {
    const real = join(getDataDir(), 'linked-ward');
    await fs.mkdir(real, { recursive: true });
    await fs.symlink(real, `${real}-link`).catch(() => {});
    await fs.writeFile(dataPath('linked-cases.json'), JSON.stringify({ ward: real }));
    expect(await sensitiveLaunchRefusal({ cli: 'claude' }, { dir: `${real}-link` })).toMatch(/sensitive/);
    expect(await touchesSensitive(getDataDir())).toBe(true); // a folder around it
    await updateWorkspace('ward', { allowedSources: ['claude'] });
    expect(await sensitiveLaunchRefusal({ cli: 'claude' }, { dir: real })).toBeUndefined();
    await fs.writeFile(dataPath('linked-cases.json'), '{');
    await expect(sensitiveLaunchRefusal({ cli: 'codex' }, { dir: real })).rejects.toThrow(); // unreadable: no start
  });

  it('holds at the session itself, whichever way it was created', async () => {
    const s = new Session({ workingDir: casePath('ward'), mode: 'claude', useMux: false });
    await expect(s.runPrompt('hi')).rejects.toThrow(/sensitive data/);
    await expect(s.startInteractive()).rejects.toThrow(/sensitive data/);
  });

  it('a member computer may use only what the user allowed', async () => {
    const ws = (await getWorkspace('ward'))!;
    const eps = [{ id: 'llama', baseUrl: 'http://127.0.0.1:1' }];
    expect(isAllowedChoice(local, ws, eps)).toBe(true);
    expect(isAllowedChoice(local, { ...ws, host: 'mb-abcdefgh' }, eps)).toBe(false);
    expect(isAllowedChoice(local, { ...ws, host: 'mb-abcdefgh', allowedSources: ['llama'] }, eps)).toBe(true);
  });
});

describe('what may leave', () => {
  it('an agent there writes project memory only, and no skill', async () => {
    const app = Fastify();
    registerAgentKnowledgeRoutes(app);
    await recordAgentSession('s-ward', { agentId: 'rae', startedAt: 1, mode: 'opencode', caseName: 'ward' });
    await recordAgentSession('s-open', { agentId: 'rae', startedAt: 1, mode: 'opencode', caseName: 'open' });
    const call = (session: string, url: string, payload: object) =>
      app.inject({ method: 'POST', url, headers: { 'x-conclave-parent-session': session }, payload });
    const mem = (s: string, target: string) =>
      call(s, '/api/agents/self/memory', { target, op: 'add', text: `note ${target}` });
    expect((await mem('s-ward', 'memory')).statusCode).toBe(403);
    expect((await mem('s-ward', 'user')).statusCode).toBe(403);
    expect((await mem('s-ward', 'project')).statusCode).toBe(200);
    expect((await mem('s-open', 'memory')).statusCode).toBe(200);
    const skill = { name: 'a-skill', description: 'd', body: 'b' };
    expect((await call('s-ward', '/api/agents/self/skills', skill)).statusCode).toBe(403);
    expect((await call('s-open', '/api/agents/self/skills', skill)).statusCode).toBe(200);
    await app.close();
  });

  it('hides its sessions and tasks from other workspaces', async () => {
    const rows = [{ caseName: 'ward' }, { caseName: 'open' }, {}];
    expect(await withoutSensitive(rows, 'open')).toEqual([{ caseName: 'open' }, {}]);
    expect(await withoutSensitive(rows, 'ward')).toEqual(rows);
  });
});
