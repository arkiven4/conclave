/**
 * @fileoverview Per-user chat read marks (Mattermost `ChannelMembers` pattern): one indexed row per
 * `(username, ws, channel)` in `channel_reads`, so marking a channel read is an O(1) single-row upsert
 * instead of rewriting a giant per-user JSON blob.
 */
import { db, tx } from './conclave-db.js';

export type ReadMarks = Record<string, Record<string, number>>;

function wsMarks(user: string, ws: string): Record<string, number> {
  const out: Record<string, number> = {};
  const rows = db()
    .prepare('SELECT channel, last_read_ts FROM channel_reads WHERE username = ? AND ws = ?')
    .all(user, ws) as Array<{ channel: string; last_read_ts: number }>;
  for (const r of rows) out[r.channel] = r.last_read_ts;
  return out;
}

export function readMarksOf(user: string): ReadMarks {
  const out: ReadMarks = {};
  const rows = db()
    .prepare('SELECT ws, channel, last_read_ts FROM channel_reads WHERE username = ?')
    .all(user) as Array<{ ws: string; channel: string; last_read_ts: number }>;
  for (const r of rows) {
    (out[r.ws] ??= {})[r.channel] = r.last_read_ts;
  }
  return out;
}

/** Moves the user's mark for one channel forward to `ts`; returns that workspace's marks. Never moves back. */
export function markChannelRead(user: string, ws: string, channel: string, ts: number): Record<string, number> {
  db()
    .prepare(
      `INSERT INTO channel_reads (username, ws, channel, last_read_ts) VALUES (?, ?, ?, ?)
       ON CONFLICT(username, ws, channel) DO UPDATE SET last_read_ts = MAX(channel_reads.last_read_ts, excluded.last_read_ts)`
    )
    .run(user, ws, channel, ts);
  return wsMarks(user, ws);
}

/** Thread marks live beside the channel marks, under `t:<root id>`. */
export const threadMarkKey = (root: string) => 't:' + root;

/** The user's thread marks of one workspace: root id -> ts. */
export function threadMarksOf(user: string, ws: string): Record<string, number> {
  const out: Record<string, number> = {};
  const rows = db()
    .prepare("SELECT channel, last_read_ts FROM channel_reads WHERE username = ? AND ws = ? AND channel LIKE 't:%'")
    .all(user, ws) as Array<{ channel: string; last_read_ts: number }>;
  for (const r of rows) out[r.channel.slice(2)] = r.last_read_ts;
  return out;
}

/** Moves several thread marks forward at once (Mark all as read). */
export function markThreadsRead(user: string, ws: string, roots: Record<string, number>): Record<string, number> {
  const entries = Object.entries(roots);
  if (entries.length > 0) {
    tx((d) => {
      const stmt = d.prepare(
        `INSERT INTO channel_reads (username, ws, channel, last_read_ts) VALUES (?, ?, ?, ?)
         ON CONFLICT(username, ws, channel) DO UPDATE SET last_read_ts = MAX(channel_reads.last_read_ts, excluded.last_read_ts)`
      );
      for (const [root, ts] of entries) stmt.run(user, ws, threadMarkKey(root), ts);
    });
  }
  return threadMarksOf(user, ws);
}

/** Mark as unread: moves the user's mark for one channel back to just before `ts` (Mattermost's "Mark as unread"). */
export function markChannelUnread(user: string, ws: string, channel: string, ts: number): Record<string, number> {
  db()
    .prepare(
      `INSERT INTO channel_reads (username, ws, channel, last_read_ts) VALUES (?, ?, ?, ?)
       ON CONFLICT(username, ws, channel) DO UPDATE SET last_read_ts = excluded.last_read_ts`
    )
    .run(user, ws, channel, Math.max(0, ts - 1));
  return wsMarks(user, ws);
}
