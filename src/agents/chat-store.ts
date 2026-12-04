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
import { db, tx } from './conclave-db.js';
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
    /** Emoji → ids of the people who reacted with it. */
    reactions: z.record(z.string().max(16), z.array(z.string().max(64)).max(100)).optional(),
    pinned: z.boolean().optional(),
    editedAt: z.number().optional(),
    /** Earlier texts of an edited message, oldest first (the edit history). */
    history: z
      .array(z.object({ text: z.string().max(MAX_MESSAGE_CHARS), at: z.number() }).strict())
      .max(20)
      .optional(),
    /** Deleted by its author: text and files gone, kept only so its thread stays readable. */
    deleted: z.boolean().optional(),
    /** Message priority (Mattermost): a label above the text. */
    priority: z.enum(['important', 'urgent']).optional(),
    /** The author asked readers to acknowledge it; `acks` holds who did. */
    requestAck: z.boolean().optional(),
    acks: z.array(z.string().max(64)).max(200).optional(),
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
  priority?: ChatMessage['priority'];
  requestAck?: boolean;
}

/** Validates and appends one message. Refuses an unknown channel or a thread root that is not there. */
export function appendMessage(ws: Workspace, input: AppendInput, now = Date.now()): Promise<ChatMessage> {
  return serialized(async () => {
    channelGuard(input.channel);
    if (!channelExists(ws, input.channel))
      throw new AgentStoreError(`No channel "${input.channel}" in this workspace`, 'not_found');
    if (ws.channels.find((c) => c.id === input.channel)?.archived)
      throw new AgentStoreError(`#${input.channel} is archived; unarchive it to write there`, 'refused');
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
    if (msg.thread) {
      const d = db();
      const row = d
        .prepare('SELECT reply_count, last_reply_at, participants FROM threads WHERE root_id = ?')
        .get(msg.thread);
      const authors: ChatAuthor[] = row ? (JSON.parse(row.participants as string) as ChatAuthor[]) : [];
      if (authors.length < 5 && !authors.some((a) => a.kind === msg.author.kind && a.id === msg.author.id)) {
        authors.push(msg.author);
      }
      const count = Number(row?.reply_count ?? 0) + 1;
      const lastTs = Math.max(Number(row?.last_reply_at ?? 0), msg.ts);
      d.prepare(
        `INSERT INTO threads (root_id, ws, channel, reply_count, last_reply_at, participants)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(root_id) DO UPDATE SET
           reply_count = excluded.reply_count,
           last_reply_at = excluded.last_reply_at,
           participants = excluded.participants`
      ).run(msg.thread, ws.id, msg.channel, count, lastTs, JSON.stringify(authors));
    }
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
  const threadMeta = new Map<string, { count: number; lastTs: number; authors: ChatAuthor[] }>();
  if (page.length > 0) {
    const placeholders = page.map(() => '?').join(',');
    const tRows = db()
      .prepare(
        `SELECT root_id, reply_count, last_reply_at, participants FROM threads WHERE root_id IN (${placeholders})`
      )
      .all(...page.map((m) => m.id)) as Array<{
      root_id: string;
      reply_count: number;
      last_reply_at: number;
      participants: string;
    }>;
    for (const r of tRows) {
      threadMeta.set(r.root_id, {
        count: Number(r.reply_count),
        lastTs: Number(r.last_reply_at),
        authors: JSON.parse(r.participants) as ChatAuthor[],
      });
    }
  }
  const items = page.map((m): ChannelItem => {
    const replies = threadMeta.get(m.id);
    return replies && replies.count > 0 ? { ...m, replies } : m;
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

/** The reactions offered first (the quick row of the picker). */
export const REACTIONS = ['👍', '❤️', '😄', '🎉', '👀', '🙏', '✅', '🚀'] as const;

/** Exactly one emoji (with skin tone, ZWJ sequence or keycap): what a reaction may be (C3: any emoji). */
export const ONE_EMOJI =
  /^(?:\p{Extended_Pictographic}|[#*0-9]\uFE0F?\u20E3)(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic}\uFE0F?)*$/u;

/**
 * Changes one stored message in place (reactions, pin, edited text) and keeps its search entry current.
 * Returns the new message, or throws not_found.
 */
export function updateMessage(
  wsId: string,
  channel: string,
  id: string,
  change: (m: ChatMessage) => ChatMessage
): Promise<ChatMessage> {
  return serialized(async () => {
    channelGuard(channel);
    return tx((d) => {
      const row = d
        .prepare('SELECT seq, text, doc FROM messages WHERE ws = ? AND channel = ? AND id = ?')
        .get(wsId, channel, id) as { seq: number; text: string; doc: string } | undefined;
      if (!row) throw new AgentStoreError('Message not found', 'not_found');
      const next = MessageSchema.parse(change(MessageSchema.parse(JSON.parse(row.doc))));
      if (next.text !== row.text) {
        // messages_fts is an external-content index with no update trigger: drop the old entry, add the new.
        d.prepare("INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', ?, ?)").run(row.seq, row.text);
        d.prepare('INSERT INTO messages_fts(rowid, text) VALUES (?, ?)').run(row.seq, next.text);
      }
      d.prepare('UPDATE messages SET text = ?, doc = ? WHERE seq = ?').run(next.text, JSON.stringify(next), row.seq);
      return next;
    });
  });
}

/** Pure: the message with new text; the old text goes to its history (last 20 kept). */
export function editText(m: ChatMessage, text: string, now = Date.now()): ChatMessage {
  if (text === m.text) return m;
  const history = [...(m.history ?? []), { text: m.text, at: m.editedAt ?? m.ts }].slice(-20);
  return { ...m, text, editedAt: now, history };
}

/** Pure: what is left of a deleted message: its place, author and time only. */
export function tombstone(m: ChatMessage): ChatMessage {
  return {
    id: m.id,
    ts: m.ts,
    channel: m.channel,
    ...(m.thread && { thread: m.thread }),
    author: m.author,
    text: '',
    deleted: true,
  };
}

/** Pure: the message with `who`'s acknowledgement toggled (only on a message that asks for it). */
export function toggleAck(m: ChatMessage, who: string): ChatMessage {
  if (!m.requestAck) throw new AgentStoreError('That message does not ask for acknowledgement', 'invalid');
  const acks = m.acks ?? [];
  const next = acks.includes(who) ? acks.filter((x) => x !== who) : [...acks, who];
  return { ...m, acks: next.length ? next : undefined };
}

/** Pure: the message with `who`'s reaction toggled. */
export function toggleReaction(m: ChatMessage, emoji: string, who: string): ChatMessage {
  const reactions = { ...(m.reactions ?? {}) };
  const ids = reactions[emoji] ?? [];
  const next = ids.includes(who) ? ids.filter((x) => x !== who) : [...ids, who];
  if (next.length) reactions[emoji] = next;
  else delete reactions[emoji];
  return { ...m, reactions: Object.keys(reactions).length ? reactions : undefined };
}

/** Pinned messages of a channel, newest first. */
export async function pinnedMessages(wsId: string, channel: string): Promise<ChatMessage[]> {
  return rowsToMessages(
    db()
      .prepare(
        "SELECT doc FROM messages WHERE ws = ? AND channel = ? AND json_extract(doc, '$.pinned') = 1 ORDER BY ts DESC LIMIT 100"
      )
      .all(wsId, channel)
  );
}

/** Time of the newest top-level message per channel (for unread marks). */
/**
 * Replies by others in threads the user started or replied in, newest first (the Activity feed). `user` is
 * the human author id (the username).
 */
export async function repliesForUser(
  wsId: string,
  user: string,
  limit = 30,
  follows: Record<string, boolean> = {}
): Promise<ChatMessage[]> {
  const followed = Object.keys(follows).filter((t) => follows[t] && MESSAGE_ID_PATTERN.test(t));
  const muted = new Set(Object.keys(follows).filter((t) => follows[t] === false));
  const n = Math.min(Math.max(limit, 1), 100);
  return rowsToMessages(
    db()
      .prepare(
        `SELECT doc FROM messages WHERE ws = ? AND thread IS NOT NULL
           AND NOT (json_extract(doc, '$.author.kind') = 'human' AND json_extract(doc, '$.author.id') = ?)
           AND (thread IN (SELECT COALESCE(thread, id) FROM messages WHERE ws = ?
             AND json_extract(doc, '$.author.kind') = 'human' AND json_extract(doc, '$.author.id') = ?)
             OR thread IN (SELECT value FROM json_each(?)))
         ORDER BY ts DESC LIMIT ?`
      )
      .all(wsId, user, wsId, user, JSON.stringify(followed), n + muted.size * 5)
  )
    .filter((m) => !muted.has(m.thread!) && !m.deleted)
    .slice(0, n);
}

export interface FollowedThread {
  root: ChannelItem;
  /** Replies by others after the user's thread mark. */
  unread: number;
  /** One of those mentions the user. */
  mentioned: boolean;
}

/**
 * The threads a user follows in a workspace (Mattermost's Threads view, C6): ones they wrote in, plus ones they
 * followed, minus ones they unfollowed; threads without replies are left out. Newest reply first, at most `limit`.
 * `marks` are the user's thread marks (root id -> ts).
 */
export async function threadsForUser(
  wsId: string,
  user: string,
  follows: Record<string, boolean> = {},
  marks: Record<string, number> = {},
  limit = 50
): Promise<FollowedThread[]> {
  const followed = Object.keys(follows).filter((t) => follows[t] && MESSAGE_ID_PATTERN.test(t));
  const rows = db()
    .prepare(
      `SELECT thread, channel, MAX(ts) AS last FROM messages WHERE ws = ? AND thread IS NOT NULL
         AND (thread IN (SELECT COALESCE(thread, id) FROM messages WHERE ws = ?
           AND json_extract(doc, '$.author.kind') = 'human' AND json_extract(doc, '$.author.id') = ?)
           OR thread IN (SELECT value FROM json_each(?)))
       GROUP BY thread, channel ORDER BY last DESC LIMIT ?`
    )
    .all(wsId, wsId, user, JSON.stringify(followed), Math.min(Math.max(limit, 1), 200) + 20) as Array<{
    thread: string;
    channel: string;
  }>;
  const out: FollowedThread[] = [];
  for (const r of rows) {
    if (follows[r.thread] === false) continue;
    const [root, ...replies] = await readThread(wsId, r.channel, r.thread).catch(() => [] as ChatMessage[]);
    if (!root || replies.length === 0) continue;
    const authors: ChatAuthor[] = [];
    for (const x of replies)
      if (!authors.some((a) => a.kind === x.author.kind && a.id === x.author.id)) authors.push(x.author);
    const since = marks[r.thread] ?? 0;
    const fresh = replies.filter(
      (m) => m.ts > since && !m.deleted && !(m.author.kind === 'human' && m.author.id === user)
    );
    out.push({
      root: {
        ...root,
        replies: { count: replies.length, lastTs: replies[replies.length - 1].ts, authors: authors.slice(0, 5) },
      },
      unread: fresh.length,
      mentioned: fresh.some((m) => mentionsUser(m, user)),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function channelLastTs(wsId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const r of db()
    .prepare('SELECT channel, MAX(ts) AS ts FROM messages WHERE ws = ? AND thread IS NULL GROUP BY channel')
    .all(wsId) as Array<{ channel: string; ts: number }>)
    out[r.channel] = r.ts;
  return out;
}

export interface SearchFilters {
  /** Author ids or names, lowercase. */
  from: string[];
  /** Channel ids (already resolved from names by the caller). */
  in: string[];
  /** Day boundaries as [start, end) timestamps. */
  after?: number;
  before?: number;
}

/**
 * Pure: splits a search box text into words and Mattermost filters: `from:name`, `in:channel`, `on:`, `before:`,
 * `after:` (dates as YYYY-MM-DD, local time). `in:` values stay as typed; the caller resolves names.
 */
export function parseSearchQuery(q: string): {
  words: string;
  from: string[];
  in: string[];
  on?: number;
  before?: number;
  after?: number;
} {
  const out: { words: string; from: string[]; in: string[]; on?: number; before?: number; after?: number } = {
    words: '',
    from: [],
    in: [],
  };
  const rest: string[] = [];
  const day = (v: string) => {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
    return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : undefined;
  };
  for (const tok of q.match(/"[^"]*"|\S+/g) ?? []) {
    const m = /^(from|in|on|before|after):(.+)$/i.exec(tok);
    if (!m) {
      rest.push(tok);
      continue;
    }
    const [, k, raw] = m;
    const v = raw.replace(/^[@#~]/, '').toLowerCase();
    const key = k.toLowerCase();
    if (key === 'from') out.from.push(v);
    else if (key === 'in') out.in.push(v);
    else {
      const t = day(v);
      if (t === undefined) rest.push(tok);
      else if (key === 'on') out.on = t;
      else if (key === 'before') out.before = t;
      else out.after = t + 86_400_000;
    }
  }
  if (out.on !== undefined) {
    out.after = Math.max(out.after ?? 0, out.on);
    out.before = Math.min(out.before ?? Infinity, out.on + 86_400_000);
  }
  out.words = rest.join(' ');
  return out;
}

/**
 * Search over a workspace's messages, newest first: FTS5 words ("phrases", prefix*) and filters. A query FTS5
 * cannot parse is searched as one quoted phrase instead of failing. `files: true` keeps messages with files and
 * also matches the words against file names.
 */
export async function searchMessages(
  wsId: string,
  query: string,
  limit = 50,
  f: SearchFilters = { from: [], in: [] },
  opts: { files?: boolean } = {}
): Promise<ChatMessage[]> {
  const q = query.trim();
  const filtered = f.from.length || f.in.length || f.after !== undefined || f.before !== undefined;
  if (!q && !filtered && !opts.files) return [];
  const n = Math.min(Math.max(limit, 1), 200);
  const where: string[] = ['m.ws = ?'];
  const args: unknown[] = [wsId];
  if (f.from.length) {
    where.push(
      `(lower(json_extract(m.doc, '$.author.id')) IN (SELECT value FROM json_each(?)) OR lower(json_extract(m.doc, '$.author.name')) IN (SELECT value FROM json_each(?)))`
    );
    args.push(JSON.stringify(f.from), JSON.stringify(f.from));
  }
  if (f.in.length) {
    where.push('m.channel IN (SELECT value FROM json_each(?))');
    args.push(JSON.stringify(f.in));
  }
  if (f.after !== undefined) {
    where.push('m.ts >= ?');
    args.push(f.after);
  }
  if (f.before !== undefined) {
    where.push('m.ts < ?');
    args.push(f.before);
  }
  where.push("json_extract(m.doc, '$.deleted') IS NOT 1");
  if (opts.files) where.push("json_array_length(json_extract(m.doc, '$.files')) > 0");
  const tail = ` AND ${where.join(' AND ')} ORDER BY m.ts DESC LIMIT ?`;
  const plain = (extra = '', extraArgs: unknown[] = []) =>
    rowsToMessages(
      db()
        .prepare(`SELECT m.doc FROM messages m WHERE 1 ${extra}${tail}`)
        .all(...extraArgs, ...args, n)
    );
  if (!q) return plain();
  if (opts.files) {
    // File names are not in the FTS index: match each word in the text or the files' names.
    const words = q.toLowerCase().replace(/["*]/g, '').split(/\s+/).filter(Boolean);
    const conds = words.map(() => `AND instr(lower(json_extract(m.doc, '$.files') || ' ' || m.text), ?) > 0`).join(' ');
    return plain(conds, words);
  }
  const run = (match: string) =>
    rowsToMessages(
      db()
        .prepare(
          `SELECT m.doc FROM messages_fts f JOIN messages m ON m.seq = f.rowid WHERE messages_fts MATCH ?${tail}`
        )
        .all(match, ...args, n)
    );
  try {
    return run(q);
  } catch {
    return run(`"${q.replace(/"/g, '""')}"`);
  }
}

/** Mention of `user` in a top-level message: another author, and a DM or an `@user` in the text (any case). */
export function mentionsUser(m: ChatMessage, user: string): boolean {
  if (m.author.kind === 'human' && m.author.id === user) return false;
  if (m.channel.startsWith('dm-')) return true;
  const esc = user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\w@])@${esc}(?![\\w-])`, 'i').test(m.text);
}

/** Messages that mention `user` outside DMs, newest first (Recent mentions). */
export async function mentionsOf(wsId: string, user: string, limit = 50): Promise<ChatMessage[]> {
  return rowsToMessages(
    db()
      .prepare(
        `SELECT doc FROM messages WHERE ws = ? AND channel NOT LIKE 'dm-%' AND instr(lower(doc), lower(?)) > 0
         ORDER BY ts DESC LIMIT 500`
      )
      .all(wsId, '@' + user)
  )
    .filter((m) => mentionsUser(m, user))
    .slice(0, Math.min(Math.max(limit, 1), 200));
}

/** How many top-level messages after the user's read marks mention them (DM messages count whole), max 99. */
export async function mentionCount(
  wsId: string,
  user: string,
  marks: Record<string, number>,
  muted: string[] = []
): Promise<number> {
  let n = 0;
  for (const [channel, last] of Object.entries(await channelLastTs(wsId))) {
    if (muted.includes(channel)) continue;
    const since = marks[channel] ?? 0;
    if (last <= since) continue;
    const rows = rowsToMessages(
      db()
        .prepare(
          `SELECT doc FROM messages WHERE ws = ? AND channel = ? AND thread IS NULL AND ts > ?
             AND (channel LIKE 'dm-%' OR instr(lower(doc), lower(?)) > 0) ORDER BY ts DESC LIMIT 100`
        )
        .all(wsId, channel, since, '@' + user)
    );
    n += rows.filter((m) => mentionsUser(m, user)).length;
    if (n >= 99) return 99;
  }
  return n;
}
