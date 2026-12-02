/**
 * @fileoverview Scheduled messages (Mattermost parity C3, "Schedule send"): a message the user wrote now
 * and the server posts later as them. One doc per post in conclave.db; the chat routes check every 15 s
 * and post what is due. Files are resolved when it is scheduled, so a later post needs no upload.
 */
import { randomBytes } from 'node:crypto';
import { deleteDoc, getDoc, listDocs, putDoc } from './conclave-db.js';
import type { ChatAuthor, ChatMessage } from './chat-store.js';

export interface ScheduledPost {
  id: string;
  user: string;
  ws: string;
  channel: string;
  thread?: string;
  text: string;
  files?: ChatMessage['files'];
  priority?: ChatMessage['priority'];
  requestAck?: boolean;
  author: ChatAuthor;
  at: number;
  createdAt: number;
}

/** At most this many waiting per user. */
export const MAX_SCHEDULED = 50;

export function scheduledFor(user: string, ws?: string): ScheduledPost[] {
  return listDocs<ScheduledPost>('scheduled-post')
    .filter((p) => p.user === user && (!ws || p.ws === ws))
    .sort((a, b) => a.at - b.at);
}

export function schedulePost(p: Omit<ScheduledPost, 'id' | 'createdAt'>, now = Date.now()): ScheduledPost {
  if (scheduledFor(p.user).length >= MAX_SCHEDULED) throw new Error(`At most ${MAX_SCHEDULED} scheduled messages`);
  const post = { ...p, id: 's-' + randomBytes(6).toString('hex'), createdAt: now };
  putDoc('scheduled-post', post.id, post, post.at);
  return post;
}

/** Removes one of the user's scheduled posts; false when it is not theirs or gone. */
export function cancelScheduled(user: string, id: string): boolean {
  const p = getDoc<ScheduledPost>('scheduled-post', id);
  if (!p || p.user !== user) return false;
  return deleteDoc('scheduled-post', id);
}

/** Takes the posts due at `now` out of the store (so each is posted once) and returns them. */
export function takeDue(now = Date.now()): ScheduledPost[] {
  const due = listDocs<ScheduledPost>('scheduled-post').filter((p) => p.at <= now);
  return due.filter((p) => deleteDoc('scheduled-post', p.id));
}
