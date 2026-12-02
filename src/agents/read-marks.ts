/**
 * @fileoverview Per-user chat read marks (2026-12-01, human decision: read state follows the user, not the
 * device). One doc per username in conclave.db: `{ [workspace]: { [channel]: ts } }`, where ts is the newest
 * top-level message the user has seen in that channel. Marks only move forward, except an explicit Mark as unread.
 */
import { getDoc, putDoc } from './conclave-db.js';

export type ReadMarks = Record<string, Record<string, number>>;

export function readMarksOf(user: string): ReadMarks {
  return getDoc<ReadMarks>('read-marks', user) ?? {};
}

/** Moves the user's mark for one channel forward to `ts`; returns that workspace's marks. Never moves back. */
export function markChannelRead(user: string, ws: string, channel: string, ts: number): Record<string, number> {
  const all = readMarksOf(user);
  const marks = (all[ws] ??= {});
  if ((marks[channel] ?? 0) < ts) {
    marks[channel] = ts;
    putDoc('read-marks', user, all);
  }
  return marks;
}

/** Thread marks live beside the channel marks, under `t:<root id>`. */
export const threadMarkKey = (root: string) => 't:' + root;

/** The user's thread marks of one workspace: root id -> ts. */
export function threadMarksOf(user: string, ws: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(readMarksOf(user)[ws] ?? {})) if (k.startsWith('t:')) out[k.slice(2)] = v;
  return out;
}

/** Moves several thread marks forward at once (Mark all as read). */
export function markThreadsRead(user: string, ws: string, roots: Record<string, number>): Record<string, number> {
  const all = readMarksOf(user);
  const marks = (all[ws] ??= {});
  let changed = false;
  for (const [root, ts] of Object.entries(roots))
    if ((marks[threadMarkKey(root)] ?? 0) < ts) {
      marks[threadMarkKey(root)] = ts;
      changed = true;
    }
  if (changed) putDoc('read-marks', user, all);
  return threadMarksOf(user, ws);
}

/** Mark as unread: moves the user's mark for one channel back to just before `ts` (Mattermost's "Mark as unread"). */
export function markChannelUnread(user: string, ws: string, channel: string, ts: number): Record<string, number> {
  const all = readMarksOf(user);
  const marks = (all[ws] ??= {});
  marks[channel] = Math.max(0, ts - 1);
  putDoc('read-marks', user, all);
  return marks;
}
