/**
 * @fileoverview Conclave chat (BRAINSTORM H4, K, L step 4): messages of a workspace's channels and
 * DMs, threads everywhere. One JSONL file per channel, `chat/<workspace>/<channel>.jsonl` in the data
 * dir (0600), appended through one serialized writer.
 *
 * A message is top level, or a reply in a thread (`thread` = the root's id). A channel read returns
 * top-level messages with a reply summary; a thread read returns its root and replies. DMs are the
 * channel `dm-<agentId>`, one per workspace agent.
 *
 * Text is stored as given and always rendered as text by the UI. Agent posts are redacted for
 * secrets before storing (an agent may paste a key it saw).
 */

import { randomBytes } from 'node:crypto';
import { appendFile, chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { dataPath } from '../config/instance.js';
import { AgentStoreError, serialized } from './agent-store.js';
import { redactSecrets } from './text-safety.js';
import type { Workspace } from './workspace-store.js';

export const MAX_MESSAGE_CHARS = 8000;
/** shortcut: a channel file keeps its newest KEEP_LINES once it passes MAX_LINES; move to SQLite if history must stay whole. */
const MAX_LINES = 5000;
const KEEP_LINES = 4000;

export const MESSAGE_ID_PATTERN = /^m-[a-z0-9]{8,24}$/;

export const ChatFileSchema = z
  .object({
    name: z.string().max(200),
    /** Path relative to the workspace's main folder. */
    path: z.string().max(1000),
    size: z.number().int().nonnegative(),
    mime: z.string().max(100),
  })
  .strict();

export const MessageSchema = z
  .object({
    id: z.string().regex(MESSAGE_ID_PATTERN),
    ts: z.number(),
    channel: z.string().max(60),
    thread: z.string().regex(MESSAGE_ID_PATTERN).optional(),
    author: z
      .object({ kind: z.enum(['human', 'agent', 'system']), id: z.string().max(64), name: z.string().max(60) })
      .strict(),
    text: z.string().max(MAX_MESSAGE_CHARS),
    /** Agent ids the message was delivered to (human messages only). */
    to: z.array(z.string()).max(50).optional(),
    taskId: z.string().max(60).optional(),
    files: z.array(ChatFileSchema).max(10).optional(),
  })
  .strict();
export type ChatMessage = z.infer<typeof MessageSchema>;
export type ChatAuthor = ChatMessage['author'];

/** A top-level message with its thread summary. */
export interface ChannelItem extends ChatMessage {
  replies?: { count: number; lastTs: number; authors: ChatAuthor[] };
}

export function dmChannel(agentId: string): string {
  return `dm-${agentId}`;
}

/** Channels and DMs a workspace has. */
export function channelExists(ws: Workspace, channel: string): boolean {
  if (channel.startsWith('dm-')) return ws.agents.includes(channel.slice(3));
  return ws.channels.some((c) => c.id === channel);
}

function filePath(wsId: string, channel: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,43}$/.test(channel)) throw new AgentStoreError('Invalid channel', 'invalid');
  return join(dataPath('chat'), wsId, `${channel}.jsonl`);
}

export function newMessageId(now = Date.now()): string {
  return `m-${now.toString(36)}${randomBytes(4).toString('hex')}`;
}

/**
 * `@id` or `@Name` (case-insensitive, letters/digits/-/_) for agents of this workspace.
 * Returns ids, in mention order, without repeats.
 */
export function parseMentions(text: string, agents: Array<{ id: string; name: string }>): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:^|[^\w@])@([\w-]{1,40})/g)) {
    const t = m[1].toLowerCase();
    const a = agents.find((x) => x.id === t || x.name.toLowerCase() === t);
    if (a && !out.includes(a.id)) out.push(a.id);
  }
  return out;
}

async function readRaw(wsId: string, channel: string): Promise<string> {
  try {
    return await readFile(filePath(wsId, channel), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

async function readAll(wsId: string, channel: string, raw?: string): Promise<ChatMessage[]> {
  raw ??= await readRaw(wsId, channel);
  const out: ChatMessage[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      const m = MessageSchema.safeParse(JSON.parse(line));
      if (m.success) out.push(m.data);
    } catch {
      /* a torn last line is skipped, never fatal */
    }
  }
  return out;
}

export interface AppendInput {
  channel: string;
  thread?: string;
  author: ChatAuthor;
  text: string;
  to?: string[];
  taskId?: string;
  files?: ChatMessage['files'];
}

/** Validates and appends one message. Refuses an unknown channel or a thread root that is not there. */
export function appendMessage(ws: Workspace, input: AppendInput, now = Date.now()): Promise<ChatMessage> {
  return serialized(async () => {
    if (!channelExists(ws, input.channel))
      throw new AgentStoreError(`No channel "${input.channel}" in this workspace`, 'not_found');
    const text = input.author.kind === 'agent' ? redactSecrets(input.text) : input.text;
    if (!text.trim() && !input.files?.length) throw new AgentStoreError('Empty message', 'invalid');
    const raw = await readRaw(ws.id, input.channel);
    const all = await readAll(ws.id, input.channel, raw);
    if (input.thread) {
      const root = all.find((m) => m.id === input.thread);
      if (!root) throw new AgentStoreError('That thread is not in this channel', 'not_found');
      if (root.thread) input = { ...input, thread: root.thread }; // replies to a reply join the root thread
    }
    const msg = MessageSchema.parse({ id: newMessageId(now), ts: now, ...input, text });
    const path = filePath(ws.id, input.channel);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    if (all.length + 1 > MAX_LINES) {
      const keep = [...all.slice(-(KEEP_LINES - 1)), msg];
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, keep.map((m) => JSON.stringify(m)).join('\n') + '\n', { mode: 0o600 });
      await rename(tmp, path);
    } else {
      // A torn last line (crash mid-write) must not swallow this message.
      const lead = raw && !raw.endsWith('\n') ? '\n' : '';
      await appendFile(path, lead + JSON.stringify(msg) + '\n', { mode: 0o600 });
    }
    await chmod(path, 0o600);
    return msg;
  });
}

/** Top-level messages, newest last, at most `limit`, older than `before` (ts) when given. */
export async function readChannel(
  wsId: string,
  channel: string,
  opts: { before?: number; limit?: number } = {}
): Promise<{ messages: ChannelItem[]; more: boolean }> {
  const all = await readAll(wsId, channel);
  const replies = new Map<string, ChatMessage[]>();
  for (const m of all) if (m.thread) replies.set(m.thread, [...(replies.get(m.thread) ?? []), m]);
  const top = all.filter((m) => !m.thread && (opts.before === undefined || m.ts < opts.before));
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const page = top.slice(-limit).map((m): ChannelItem => {
    const r = replies.get(m.id);
    if (!r) return m;
    const authors: ChatAuthor[] = [];
    for (const x of r)
      if (!authors.some((a) => a.kind === x.author.kind && a.id === x.author.id)) authors.push(x.author);
    return { ...m, replies: { count: r.length, lastTs: r[r.length - 1].ts, authors: authors.slice(0, 5) } };
  });
  return { messages: page, more: top.length > page.length };
}

/** A thread: its root, then the replies in order. */
export async function readThread(wsId: string, channel: string, rootId: string): Promise<ChatMessage[]> {
  const all = await readAll(wsId, channel);
  const root = all.find((m) => m.id === rootId);
  if (!root) throw new AgentStoreError('Thread not found', 'not_found');
  return [root, ...all.filter((m) => m.thread === rootId)];
}

export async function findMessage(wsId: string, channel: string, id: string): Promise<ChatMessage | undefined> {
  return (await readAll(wsId, channel)).find((m) => m.id === id);
}

/** The root of the #tasks thread for a task, if one was posted. */
export async function taskThreadRoot(wsId: string, taskId: string): Promise<ChatMessage | undefined> {
  return (await readAll(wsId, 'tasks')).find((m) => !m.thread && m.taskId === taskId);
}
