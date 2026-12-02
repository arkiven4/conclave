/** conclave.db: one-time import of the pre-database JSON files, moved aside (never deleted). */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dataPath } from '../src/config/instance.js';
import { agentsRoot, agentForSession, getAgent } from '../src/agents/agent-store.js';
import { closeConclaveDb, db, getDoc, resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import { readChannel, searchMessages } from '../src/agents/chat-store.js';
import { getTask } from '../src/agents/task-store.js';
import { getWorkspace } from '../src/agents/workspace-store.js';
import { readLearned } from '../src/agents/skill-store.js';

const write = async (p: string, text: string) => {
  await fs.mkdir(join(p, '..'), { recursive: true });
  await fs.writeFile(p, text);
};

beforeEach(async () => {
  resetConclaveDbForTests();
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  for (const f of [
    'workspaces.json',
    'hub-members.json',
    'chat',
    'meetings',
    'device-tokens.json',
    'conclave.json',
    'member.json',
    'member-sessions.json',
    'support',
  ])
    await fs.rm(dataPath(f), { recursive: true, force: true });
  for (const n of await fs.readdir(dataPath()))
    if (n.startsWith('imported-')) await fs.rm(dataPath(n), { recursive: true, force: true });
});

describe('legacy import', () => {
  it('imports every old file once and moves it under imported-<stamp>/', async () => {
    const now = 1_700_000_000_000;
    await write(
      join(agentsRoot(), 'mira', 'profile.json'),
      JSON.stringify({ id: 'mira', name: 'Mira', createdAt: now, updatedAt: now })
    );
    await write(join(agentsRoot(), 'mira', 'SOUL.md'), 'calm');
    await write(
      join(agentsRoot(), '_sessions.json'),
      JSON.stringify({ s1: { agentId: 'mira', startedAt: now, mode: 'claude' } })
    );
    await write(join(agentsRoot(), '_org.json'), JSON.stringify({ nodes: { mira: { reportsTo: 'human' } } }));
    await write(join(agentsRoot(), '_learned.jsonl'), '{"agentId":"mira","ts":1}\n{"torn');
    await write(
      join(agentsRoot(), '_tasks', 't-abcdefgh.json'),
      JSON.stringify({ id: 't-abcdefgh', title: 'x', state: 'done', createdAt: now })
    );
    await write(join(agentsRoot(), '_tasks', 'index.jsonl'), '{}\n');
    await write(
      dataPath('workspaces.json'),
      JSON.stringify({ workspaces: [{ id: 'shop', name: 'Shop', createdAt: now }] })
    );
    await write(
      dataPath('hub-members.json'),
      JSON.stringify([{ id: 'mb-12345678', name: 'pc', hash: 'ab', createdAt: 1 }])
    );
    const msg = {
      id: 'm-lp2abc0de1f2a3b4',
      ts: 5,
      channel: 'general',
      author: { kind: 'human', id: 'h', name: 'H' },
      text: 'ship it',
    };
    await write(join(dataPath('chat'), 'shop', 'general.jsonl'), JSON.stringify(msg) + '\n{"torn');

    expect((await getAgent('mira'))?.name).toBe('Mira');
    expect((await agentForSession('s1'))?.agentId).toBe('mira');
    expect(getDoc('org', 'global')).toMatchObject({ nodes: { mira: { reportsTo: 'human' } } });
    expect(await readLearned()).toHaveLength(1);
    expect((await getTask('t-abcdefgh'))?.state).toBe('done');
    expect((await getWorkspace('shop'))?.name).toBe('Shop');
    expect(getDoc('member', 'mb-12345678')).toMatchObject({ name: 'pc' });
    expect((await readChannel('shop', 'general')).messages.map((m) => m.text)).toEqual(['ship it']);
    expect((await searchMessages('shop', 'ship')).map((m) => m.id)).toEqual(['m-lp2abc0de1f2a3b4']);

    // Moved, not deleted; SOUL.md stays a file in place.
    const stash = (await fs.readdir(dataPath())).find((n) => n.startsWith('imported-'))!;
    expect(stash).toBeDefined();
    expect(existsSync(join(dataPath(stash), 'agents', 'mira', 'profile.json'))).toBe(true);
    expect(existsSync(join(dataPath(stash), 'chat', 'shop', 'general.jsonl'))).toBe(true);
    expect(existsSync(dataPath('workspaces.json'))).toBe(false);
    expect(existsSync(join(agentsRoot(), 'mira', 'SOUL.md'))).toBe(true);

    // A second open does not import again.
    closeConclaveDb();
    await write(dataPath('workspaces.json'), JSON.stringify({ workspaces: [{ id: 'late', name: 'L', createdAt: 1 }] }));
    expect(await getWorkspace('late')).toBeUndefined();
  });

  it('a file that does not parse aborts the import and moves nothing', async () => {
    await write(dataPath('workspaces.json'), '{broken');
    await write(join(agentsRoot(), '_org.json'), '{}');
    expect(() => getDoc('org', 'global')).toThrow();
    expect(existsSync(join(agentsRoot(), '_org.json'))).toBe(true);
    expect(await fs.readFile(dataPath('workspaces.json'), 'utf-8')).toBe('{broken');
    resetConclaveDbForTests();
  });

  it('v2 imports tokens, profiles, member config and sessions, tickets; also into a v1 database', async () => {
    db().exec('PRAGMA user_version = 1'); // a database made before v2 existed
    closeConclaveDb();
    await write(dataPath('device-tokens.json'), JSON.stringify({ version: 1, tokens: [{ id: 'd1', createdAt: 1 }] }));
    await write(dataPath('conclave.json'), JSON.stringify({ profiles: {} }));
    await write(dataPath('member.json'), JSON.stringify({ hubUrl: 'http://h', token: 'amm_x' }));
    await write(dataPath('member-sessions.json'), JSON.stringify({ s9: { jobId: 'j' } }));
    await write(dataPath('support', 'tickets.json'), JSON.stringify([{ id: 'sp-abcdef', createdAt: 1 }]));
    await write(dataPath('support', 'restart.log'), 'kept');
    expect(getDoc('device-token', 'd1')).toMatchObject({ id: 'd1' });
    expect(getDoc('profile', 'global')).toEqual({ profiles: {} });
    expect(getDoc('member-config', 'global')).toMatchObject({ hubUrl: 'http://h' });
    expect(getDoc('member-session', 's9')).toEqual({ jobId: 'j' });
    expect(getDoc('ticket', 'sp-abcdef')).toMatchObject({ createdAt: 1 });
    expect(Number(db().prepare('PRAGMA user_version').get()?.user_version)).toBe(2);
    expect(existsSync(dataPath('member.json'))).toBe(false);
    expect(existsSync(dataPath('support', 'restart.log'))).toBe(true);
  });
});
