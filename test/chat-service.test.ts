/** Conclave chat delivery: who gets a message, one session + queue per agent, and #tasks threads. */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { dataPath } from '../src/config/instance.js';
import { agentsRoot, createAgent } from '../src/agents/agent-store.js';
import { createWorkspace, type Workspace } from '../src/agents/workspace-store.js';
import { readChannel, readThread } from '../src/agents/chat-store.js';
import { createChatService, type ChatDeps } from '../src/web/chat-service.js';
import type { Task } from '../src/agents/task-store.js';

const boss = { kind: 'human' as const, id: 'boss', name: 'Boss' };
let ws: Workspace;
let log: string[];
let working: Set<string>;
let clock: number;
let n: number;
let failStart: boolean;

function service() {
  const deps: ChatDeps = {
    start: async (_ws, agent, prompt) => {
      if (failStart) throw new Error('no quota');
      const id = `s-${agent.id}-${++n}`;
      log.push(`start ${id} ${prompt.includes('[Conclave]') ? 'prompt' : '?'}`);
      return id;
    },
    send: async (id, prompt) => void log.push(`send ${id} ${prompt.split('\n')[0].slice(0, 40)}`),
    alive: () => true,
    working: (id) => working.has(id),
    broadcast: () => {},
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      working.clear(); // the agent finishes while we wait
    },
  };
  return createChatService(deps);
}

const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  await fs.rm(dataPath('workspaces.json'), { force: true });
  await fs.rm(dataPath('chat'), { recursive: true, force: true });
  for (const [id, name] of [
    ['mira', 'Mira'],
    ['coder', 'Coder'],
    ['analyst', 'Analyst'],
  ])
    await createAgent({ id, name });
  ws = await createWorkspace({ name: 'Shop', caseName: 'shop', lead: 'mira', agents: ['coder', 'analyst'] });
  log = [];
  working = new Set();
  clock = 1_000_000;
  n = 0;
  failStart = false;
});

describe('who gets a message', () => {
  it('DM to that agent; plain channel message to the lead; mentions to the named', async () => {
    const chat = service();
    expect((await chat.postHuman(ws, { channel: 'dm-coder', text: 'hi' }, boss)).to).toEqual(['coder']);
    expect((await chat.postHuman(ws, { channel: 'general', text: 'status?' }, boss)).to).toEqual(['mira']);
    expect((await chat.postHuman(ws, { channel: 'general', text: '@Analyst @coder look' }, boss)).to).toEqual([
      'analyst',
      'coder',
    ]);
  });

  it('a thread reply reaches the agents that spoke in it; agent posts reach nobody', async () => {
    const chat = service();
    const root = await chat.postHuman(ws, { channel: 'general', text: '@coder plan' }, boss);
    await chat.postAgent(ws, { id: 'coder', name: 'Coder' }, { channel: 'general', thread: root.id, text: 'ok' });
    await settle();
    const before = log.length;
    const r = await chat.postHuman(ws, { channel: 'general', thread: root.id, text: 'go' }, boss);
    expect(r.to).toEqual(['coder']);
    await settle();
    expect(log.length).toBe(before + 1); // the reply only; the agent's post triggered nothing
    await expect(chat.postAgent(ws, { id: 'coder', name: 'Coder' }, { channel: 'dm-mira', text: 'x' })).rejects.toThrow(
      /DM/
    );
  });
});

describe('sessions and queue', () => {
  it('first message starts the session, later ones wait for idle and are typed in', async () => {
    const chat = service();
    await chat.postHuman(ws, { channel: 'dm-coder', text: 'one' }, boss);
    await settle();
    const id = chat.sessionOf(ws.id, 'coder')!;
    expect(log).toEqual([`start ${id} prompt`]);
    working.add(id);
    await chat.postHuman(ws, { channel: 'dm-coder', text: 'two' }, boss);
    await chat.postHuman(ws, { channel: 'dm-coder', text: 'three' }, boss);
    await settle();
    expect(log.slice(1)).toEqual([
      `send ${id} [Conclave] New message for you in worksp`,
      `send ${id} [Conclave] New message for you in worksp`,
    ]);
    expect(chat.sessionOf(ws.id, 'coder')).toBe(id);
  });

  it('a failed start is posted back in the thread', async () => {
    failStart = true;
    const chat = service();
    const m = await chat.postHuman(ws, { channel: 'general', text: 'hello' }, boss);
    await settle();
    const thread = await readThread(ws.id, 'general', m.id);
    expect(thread[1]).toMatchObject({ author: { kind: 'system' }, text: expect.stringContaining('no quota') });
  });
});

describe('#tasks threads', () => {
  it('a hand-off becomes a thread; changes and the result are replies', async () => {
    const chat = service();
    const task = {
      id: 't-1',
      title: 'Fix login',
      brief: 'The button does nothing',
      from: 'mira',
      to: 'coder',
      caseName: 'shop',
      state: 'queued',
    } as Task;
    await chat.taskChanged(task, 'created');
    await chat.taskChanged({ ...task, state: 'running' }, 'started');
    await chat.taskChanged(
      { ...task, state: 'done', result: { status: 'done', summary: 'Fixed', files: ['a.ts'], evidence: [] } },
      'done'
    );
    await chat.taskChanged({ ...task, caseName: 'elsewhere' }, 'created'); // no workspace: ignored
    const { messages } = await readChannel(ws.id, 'tasks');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ author: { id: 'mira' }, taskId: 't-1', replies: { count: 2 } });
    expect(messages[0].text).toMatch(/^@coder Fix login/);
    const thread = await readThread(ws.id, 'tasks', messages[0].id);
    expect(thread.map((m) => m.text)).toEqual([messages[0].text, 'Coder started.', '**done**: Fixed\n\nFiles: a.ts']);
  });
});
