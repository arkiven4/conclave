/**
 * @fileoverview Conclave chat (BRAINSTORM H4, K, L step 4): messages of a workspace's channels and
 * DMs, threads everywhere. Stored in conclave.db (`messages`, with an FTS5 index), written through one
 * serialized writer. History is kept whole.
 *
 * A message is top level, or a reply in a thread (`thread` = the root's id). A channel read returns
 * top-level messages with a reply summary; a thread read returns its root and replies. DMs are the
 * channel `dm-<agentId>`, one per workspace agent.
 *
 * Text is stored as given and always rendered as text by the UI. Agent posts are redacted for
 * secrets before storing (an agent may paste a key it saw).
 */

import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AgentStoreError, serialized } from './agent-store.js';
import { db } from './conclave-db.js';
import { redactSecrets } from './text-safety.js';
import type { Workspace } from './workspace-store.js';

export const MAX_MESSAGE_CHARS = 8000;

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

function channelGuard(channel: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,43}$/.test(channel)) throw new AgentStoreError('Invalid channel', 'invalid');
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

function rowsToMessages(rows: Array<Record<string, unknown>>): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const r of rows) {
    const m = MessageSchema.safeParse(JSON.parse(r.doc as string));
    if (m.success) out.push(m.data);
  }
  return out;
}

function getMessage(wsId: string, channel: string, id: string): ChatMessage | undefined {
  return rowsToMessages(
    db().prepare('SELECT doc FROM messages WHERE ws = ? AND channel = ? AND id = ?').all(wsId, channel, id)
  )[0];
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
    channelGuard(input.channel);
    if (!channelExists(ws, input.channel))
      throw new AgentStoreError(`No channel "${input.channel}" in this workspace`, 'not_found');
    const text = input.author.kind === 'agent' ? redactSecrets(input.text) : input.text;
    if (!text.trim() && !input.files?.length) throw new AgentStoreError('Empty message', 'invalid');
    if (input.thread) {
      const root = getMessage(ws.id, input.channel, input.thread);
      if (!root) throw new AgentStoreError('That thread is not in this channel', 'not_found');
      if (root.thread) input = { ...input, thread: root.thread }; // replies to a reply join the root thread
    }
    const msg = MessageSchema.parse({ id: newMessageId(now), ts: now, ...input, text });
    db()
      .prepare('INSERT INTO messages (id, ws, channel, thread, ts, text, doc) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(msg.id, ws.id, msg.channel, msg.thread ?? null, msg.ts, msg.text, JSON.stringify(msg));
    return msg;
  });
}

/** Top-level messages, newest last, at most `limit`, older than `before` (ts) when given. */
export async function readChannel(
  wsId: string,
  channel: string,
  opts: { before?: number; limit?: number } = {}
): Promise<{ messages: ChannelItem[]; more: boolean }> {
  channelGuard(channel);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const before = opts.before ?? Number.MAX_SAFE_INTEGER;
  // One row past the page tells whether there is more.
  const top = rowsToMessages(
    db()
      .prepare(
        'SELECT doc FROM messages WHERE ws = ? AND channel = ? AND thread IS NULL AND ts < ? ORDER BY ts DESC, seq DESC LIMIT ?'
      )
      .all(wsId, channel, before, limit + 1)
  ).reverse();
  const more = top.length > limit;
  const page = more ? top.slice(1) : top;
  const replyOf = db().prepare('SELECT doc FROM messages WHERE ws = ? AND channel = ? AND thread = ? ORDER BY ts, seq');
  const items = page.map((m): ChannelItem => {
    const r = rowsToMessages(replyOf.all(wsId, channel, m.id));
    if (r.length === 0) return m;
    const authors: ChatAuthor[] = [];
    for (const x of r)
      if (!authors.some((a) => a.kind === x.author.kind && a.id === x.author.id)) authors.push(x.author);
    return { ...m, replies: { count: r.length, lastTs: r[r.length - 1].ts, authors: authors.slice(0, 5) } };
  });
  return { messages: items, more };
}

/** A thread: its root, then the replies in order. */
export async function readThread(wsId: string, channel: string, rootId: string): Promise<ChatMessage[]> {
  channelGuard(channel);
  const root = getMessage(wsId, channel, rootId);
  if (!root) throw new AgentStoreError('Thread not found', 'not_found');
  const replies = rowsToMessages(
    db()
      .prepare('SELECT doc FROM messages WHERE ws = ? AND channel = ? AND thread = ? ORDER BY ts, seq')
      .all(wsId, channel, rootId)
  );
  return [root, ...replies];
}

export async function findMessage(wsId: string, channel: string, id: string): Promise<ChatMessage | undefined> {
  channelGuard(channel);
  return getMessage(wsId, channel, id);
}

/** The root of the #tasks thread for a task, if one was posted. */
export async function taskThreadRoot(wsId: string, taskId: string): Promise<ChatMessage | undefined> {
  return rowsToMessages(
    db()
      .prepare(
        "SELECT doc FROM messages WHERE ws = ? AND channel = 'tasks' AND thread IS NULL AND json_extract(doc, '$.taskId') = ? ORDER BY seq LIMIT 1"
      )
      .all(wsId, taskId)
  )[0];
}

/**
 * Full-text search over a workspace's messages (SQLite FTS5 syntax: words, "phrases", prefix*), newest first.
 * A query FTS5 cannot parse is searched as one quoted phrase instead of failing.
 */
export async function searchMessages(wsId: string, query: string, limit = 50): Promise<ChatMessage[]> {
  const q = query.trim();
  if (!q) return [];
  const run = (match: string) =>
    rowsToMessages(
      db()
        .prepare(
          'SELECT m.doc FROM messages_fts f JOIN messages m ON m.seq = f.rowid WHERE messages_fts MATCH ? AND m.ws = ? ORDER BY m.ts DESC LIMIT ?'
        )
        .all(match, wsId, Math.min(Math.max(limit, 1), 200))
    );
  try {
    return run(q);
  } catch {
    return run(`"${q.replace(/"/g, '""')}"`);
  }
}
