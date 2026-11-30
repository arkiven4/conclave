/** Workspaces: create/update/delete, consistency rules, and the per-workspace org used by delegation. */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { dataPath } from '../src/config/instance.js';
import { agentsRoot, createAgent } from '../src/agents/agent-store.js';
import { delegatesOf, writeOrg } from '../src/agents/org-store.js';
import {
  createWorkspace,
  deleteWorkspace,
  getWorkspace,
  listWorkspaces,
  orgForCase,
  updateWorkspace,
} from '../src/agents/workspace-store.js';
import { delegate, type DelegationDeps } from '../src/agents/delegation.js';

const deps: DelegationDeps = {
  startWorker: async () => ({ sessionId: 'w-1' }),
  sessionAlive: () => true,
  sessionCostUsd: () => 0,
  stopSession: async () => {},
  pickCli: async (_t, a) => ({ cli: a.preferredCli }),
  notify: () => {},
  now: () => 1_000_000,
};

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  await fs.rm(dataPath('workspaces.json'), { force: true });
  for (const id of ['mira', 'coder', 'analyst', 'solo']) await createAgent({ id, name: id });
  // Global org: solo may hand work to coder; mira leads nobody.
  await writeOrg({ nodes: { solo: { reportsTo: 'human', canDelegateTo: ['coder'] } } });
});

describe('workspace store', () => {
  it('creates with a default org (lead under the human, the rest under the lead) and unique ids', async () => {
    const ws = await createWorkspace({
      name: 'Shop App',
      caseName: 'shop',
      lead: 'mira',
      agents: ['coder', 'analyst'],
    });
    expect(ws.id).toBe('shop-app');
    expect(ws.agents).toEqual(['mira', 'coder', 'analyst']);
    expect(ws.org.nodes.mira).toEqual({ reportsTo: 'human' });
    expect(delegatesOf(ws.org, 'mira')).toEqual(['coder', 'analyst']);
    expect(ws.org.nodes.coder.reportsTo).toBe('mira');
    expect((await createWorkspace({ name: 'Shop App', caseName: 'shop2' })).id).toBe('shop-app-2');
    await expect(createWorkspace({ name: 'Other', caseName: 'shop' })).rejects.toThrow(/main folder/);
    await expect(createWorkspace({ id: 'shop-app', name: 'x', caseName: 'y' })).rejects.toThrow(/exists/);
    expect((await listWorkspaces()).length).toBe(2);
  });

  it('refuses unknown agents, a lead outside the team, outsiders in the org and bad folders', async () => {
    await expect(createWorkspace({ name: 'a', caseName: 'a', agents: ['ghost'] })).rejects.toThrow(/not found/);
    const ws = await createWorkspace({ name: 'a', caseName: 'a', agents: ['coder'] });
    await expect(updateWorkspace(ws.id, { lead: 'mira' })).rejects.toThrow(/lead/);
    await expect(updateWorkspace(ws.id, { org: { nodes: { mira: { reportsTo: 'human' } } } })).rejects.toThrow(
      /not in the workspace/
    );
    await expect(updateWorkspace(ws.id, { folders: [{ path: 'relative/dir', access: 'read' }] })).rejects.toThrow();
    await expect(updateWorkspace(ws.id, { folders: [{ path: '/a/../etc', access: 'edit' }] })).rejects.toThrow();
    const ok = await updateWorkspace(ws.id, { folders: [{ path: '/srv/data', access: 'read' }] });
    expect(ok.folders).toEqual([{ path: '/srv/data', access: 'read' }]);
  });

  it('removing an agent takes it out of the org; adding one puts it under the lead', async () => {
    const ws = await createWorkspace({ name: 'b', caseName: 'b', lead: 'mira', agents: ['coder', 'analyst'] });
    const next = await updateWorkspace(ws.id, { agents: ['mira', 'analyst', 'solo'] });
    expect(Object.keys(next.org.nodes).sort()).toEqual(['analyst', 'mira', 'solo']);
    expect(delegatesOf(next.org, 'mira').sort()).toEqual(['analyst', 'solo']);
    expect(next.org.nodes.solo.reportsTo).toBe('mira');
    expect((await updateWorkspace(ws.id, { lead: null })).lead).toBeUndefined();
  });

  it('refuses to touch a file that does not parse', async () => {
    await fs.writeFile(dataPath('workspaces.json'), '{"workspaces": 3}');
    await expect(createWorkspace({ name: 'c', caseName: 'c' })).rejects.toThrow(/not valid/);
    expect(await fs.readFile(dataPath('workspaces.json'), 'utf8')).toBe('{"workspaces": 3}');
  });

  it('delete removes only the record', async () => {
    const ws = await createWorkspace({ name: 'd', caseName: 'd', agents: ['coder'] });
    await deleteWorkspace(ws.id);
    expect(await getWorkspace(ws.id)).toBeUndefined();
    await expect(deleteWorkspace(ws.id)).rejects.toThrow(/not found/);
  });
});

describe('per-workspace org', () => {
  it('a session in the main folder follows its workspace org; elsewhere the global org', async () => {
    await createWorkspace({ name: 'shop', caseName: 'shop', lead: 'mira', agents: ['coder'] });
    expect(Object.keys((await orgForCase('shop')).nodes).sort()).toEqual(['coder', 'mira']);
    expect(Object.keys((await orgForCase('elsewhere')).nodes)).toEqual(['solo']);
    expect(Object.keys((await orgForCase(undefined)).nodes)).toEqual(['solo']);

    // In the workspace, mira leads coder; outside it she may not.
    const r = await delegate({ from: 'mira', to: 'coder', title: 't', brief: 'b', caseName: 'shop' }, deps);
    expect(r.task.to).toBe('coder');
    await expect(
      delegate({ from: 'mira', to: 'coder', title: 't2', brief: 'b', caseName: 'elsewhere' }, deps)
    ).rejects.toThrow(/may not hand work/);
    // And solo's global right does not reach into the workspace.
    await expect(
      delegate({ from: 'solo', to: 'coder', title: 't3', brief: 'b', caseName: 'shop' }, deps)
    ).rejects.toThrow(/may not hand work/);
  });
});

it('keeps the file private', async () => {
  await createWorkspace({ name: 'e', caseName: 'e' });
  expect((await fs.stat(join(dataPath('workspaces.json')))).mode & 0o077).toBe(0);
});
