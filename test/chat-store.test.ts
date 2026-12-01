/** Conclave chat store: channels and DMs, threads, mentions, redaction, paging, private files. */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { dataPath } from '../src/config/instance.js';
import { agentsRoot, createAgent } from '../src/agents/agent-store.js';
import { createWorkspace, updateWorkspace, type Workspace } from '../src/agents/workspace-store.js';
import {
  appendMessage,
  parseMentions,
  readChannel,
  readThread,
  searchMessages,
  taskThreadRoot,
} from '../src/agents/chat-store.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';

const human = { kind: 'human' as const, id: 'boss', name: 'Boss' };
const mira = { kind: 'agent' as const, id: 'mira', name: 'Mira' };
let ws: Workspace;

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  resetConclaveDbForTests();
  await createAgent({ id: 'mira', name: 'Mira' });
  await createAgent({ id: 'coder', name: 'Coder' });
  ws = await createWorkspace({ name: 'Shop', caseName: 'shop', lead: 'mira', agents: ['coder'] });
});

describe('chat store', () => {
  it('has #general, #tasks and one DM per agent; refuses others', async () => {
    expect(ws.channels.map((c) => c.id)).toEqual(['general', 'tasks']);
    await appendMessage(ws, { channel: 'dm-coder', author: human, text: 'hi' });
    await expect(appendMessage(ws, { channel: 'random', author: human, text: 'x' })).rejects.toThrow(/No channel/);
    await expect(appendMessage(ws, { channel: 'dm-ghost', author: human, text: 'x' })).rejects.toThrow(/No channel/);
    await expect(appendMessage(ws, { channel: '../x', author: human, text: 'x' })).rejects.toThrow();
    await expect(appendMessage(ws, { channel: 'general', author: human, text: '  ' })).rejects.toThrow(/Empty/);
    await expect(updateWorkspace(ws.id, { channels: [{ id: 'general', topic: '' }] })).rejects.toThrow(/#tasks/);
    await expect(updateWorkspace(ws.id, { channels: [{ id: 'dm-x', topic: '' }] })).rejects.toThrow();
  });

  it('threads: replies summarize on the root, a reply to a reply joins the root', async () => {
    const root = await appendMessage(ws, { channel: 'general', author: human, text: 'plan?' }, 1000);
    const r1 = await appendMessage(ws, { channel: 'general', thread: root.id, author: mira, text: 'yes' }, 2000);
    const r2 = await appendMessage(ws, { channel: 'general', thread: r1.id, author: human, text: 'ok' }, 3000);
    expect(r2.thread).toBe(root.id);
    const { messages } = await readChannel(ws.id, 'general');
    expect(messages).toHaveLength(1);
    expect(messages[0].replies).toEqual({ count: 2, lastTs: 3000, authors: [mira, human] });
    expect((await readThread(ws.id, 'general', root.id)).map((m) => m.text)).toEqual(['plan?', 'yes', 'ok']);
    await expect(appendMessage(ws, { channel: 'tasks', thread: root.id, author: human, text: 'x' })).rejects.toThrow(
      /thread/
    );
  });

  it('pages older messages with before + limit', async () => {
    for (let i = 1; i <= 5; i++) await appendMessage(ws, { channel: 'general', author: human, text: `m${i}` }, i * 10);
    const last = await readChannel(ws.id, 'general', { limit: 2 });
    expect(last.messages.map((m) => m.text)).toEqual(['m4', 'm5']);
    expect(last.more).toBe(true);
    const older = await readChannel(ws.id, 'general', { before: 40, limit: 10 });
    expect(older.messages.map((m) => m.text)).toEqual(['m1', 'm2', 'm3']);
    expect(older.more).toBe(false);
  });

  it('redacts secrets in agent posts only, and finds the task thread', async () => {
    const key = 'sk-or-v1-' + 'a'.repeat(64);
    const a = await appendMessage(ws, { channel: 'tasks', author: mira, text: `key ${key}`, taskId: 't-1' });
    expect(a.text).not.toContain(key);
    expect((await taskThreadRoot(ws.id, 't-1'))?.id).toBe(a.id);
    expect(await taskThreadRoot(ws.id, 't-2')).toBeUndefined();
  });

  it('parses @mentions by id or name, once each, not emails', () => {
    const agents = [
      { id: 'mira', name: 'Mira' },
      { id: 'coder', name: 'Coder' },
    ];
    expect(parseMentions('@Coder and @mira, then @coder again; mail a@mira.dev @nobody', agents)).toEqual([
      'coder',
      'mira',
    ]);
  });

  it('keeps the database private and history whole', async () => {
    for (let i = 0; i < 260; i++) await appendMessage(ws, { channel: 'general', author: human, text: `n${i}` }, i + 1);
    expect((await fs.stat(dataPath('conclave.db'))).mode & 0o077).toBe(0);
    const first = await readChannel(ws.id, 'general', { before: 2, limit: 5 });
    expect(first.messages.map((m) => m.text)).toEqual(['n0']);
  });

  it('searches a workspace by words, prefix and a phrase FTS cannot parse', async () => {
    await appendMessage(ws, { channel: 'general', author: human, text: 'deploy the billing service' }, 10);
    await appendMessage(ws, { channel: 'dm-coder', author: human, text: 'billing bug in checkout' }, 20);
    await appendMessage(ws, { channel: 'general', author: human, text: 'lunch?' }, 30);
    expect((await searchMessages(ws.id, 'billing')).map((m) => m.ts)).toEqual([20, 10]);
    expect((await searchMessages(ws.id, 'check*')).map((m) => m.ts)).toEqual([20]);
    expect(await searchMessages(ws.id, 'bill AND "')).toEqual([]);
    expect(await searchMessages('other-ws', 'billing')).toEqual([]);
  });
});
