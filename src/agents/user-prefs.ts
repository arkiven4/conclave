/**
 * @fileoverview Per-user chat preferences that follow the user across devices (2026-12-02, Mattermost
 * parity C8): the user's status (online / away / do not disturb / offline, with an optional end time) and
 * custom status (emoji + text, optional clear time), and the order of the workspace rail. One doc per
 * username in conclave.db. Also the server-wide announcement banner (one doc, set by an admin).
 */
import { z } from 'zod';
import { getDoc, putDoc } from './conclave-db.js';

export const USER_STATES = ['online', 'away', 'dnd', 'offline'] as const;

export const UserStatusSchema = z
  .object({
    state: z.enum(USER_STATES),
    /** When `state` falls back to online (a DND timer). */
    until: z.number().int().positive().optional(),
    emoji: z.string().min(1).max(16).optional(),
    text: z.string().trim().min(1).max(100).optional(),
    /** When the custom status (emoji + text) is cleared. */
    clearAt: z.number().int().positive().optional(),
  })
  .strict();
export type UserStatus = z.infer<typeof UserStatusSchema>;

/** A saved message (Mattermost "Save"): enough to list it and jump to it. */
export const SavedRefSchema = z
  .object({
    id: z.string().max(40),
    channel: z.string().max(60),
    thread: z.string().max(40).optional(),
    text: z.string().max(400),
    author: z.object({ kind: z.string().max(10), id: z.string().max(64), name: z.string().max(60) }).strict(),
    ts: z.number(),
  })
  .strict();
export type SavedRef = z.infer<typeof SavedRefSchema>;

export interface Reminder extends SavedRef {
  rid: string;
  ws: string;
  due: number;
}

/** The user's sidebar of one workspace (Mattermost parity C4). */
export const SidebarSchema = z
  .object({
    favs: z.array(z.string().max(60)).max(200).default([]),
    muted: z.array(z.string().max(60)).max(200).default([]),
    /** Channels the user left: out of the sidebar, back through Browse channels. */
    left: z.array(z.string().max(60)).max(200).default([]),
    categories: z
      .array(
        z
          .object({
            id: z.string().regex(/^cat-[a-z0-9]{1,16}$/),
            name: z.string().trim().min(1).max(40),
            items: z.array(z.string().max(60)).max(200),
          })
          .strict()
      )
      .max(20)
      .default([]),
    sort: z.enum(['manual', 'alpha', 'recent']).default('manual'),
    /** Manual order of the built-in sections' items. */
    order: z.array(z.string().max(60)).max(400).default([]),
    /** Section keys (favorites, channels, dms, cat-…) the user folded. */
    collapsed: z.array(z.string().max(40)).max(40).default([]),
  })
  .strict();
export type Sidebar = z.infer<typeof SidebarSchema>;

export const NOTIFY_LEVELS = ['all', 'mentions', 'none'] as const;
/** Notification preferences (Mattermost parity C10). Browser permission stays per device. */
export const NotifySchema = z
  .object({
    /** Desktop notifications for messages in channels without their own level. */
    desktop: z.enum(NOTIFY_LEVELS).default('mentions'),
    sound: z.boolean().default(true),
    /** Words that count as a mention (any case, whole word). */
    keywords: z.array(z.string().trim().min(2).max(40)).max(20).default([]),
    /** "workspace:channel" -> its own level. */
    channels: z
      .record(z.string().max(150), z.enum(NOTIFY_LEVELS))
      .refine((r) => Object.keys(r).length <= 500, 'At most 500 channel settings')
      .default({}),
  })
  .strict();
export type NotifyPrefs = z.infer<typeof NotifySchema>;

export interface UserPrefs {
  notify?: NotifyPrefs;
  status?: UserStatus;
  teamOrder?: string[];
  /** workspace -> thread root id -> true (following) / false (unfollowed, even though I took part). */
  follows?: Record<string, Record<string, boolean>>;
  /** workspace -> saved messages, newest first. */
  saved?: Record<string, SavedRef[]>;
  /** draft key ("ws:channel" or "ws:channel:thread") -> unsent text. */
  drafts?: Record<string, { text: string; at: number }>;
  reminders?: Reminder[];
  /** workspace -> sidebar */
  sidebar?: Record<string, Sidebar>;
}

function update(user: string, fn: (p: UserPrefs) => UserPrefs): UserPrefs {
  const next = fn(getDoc<UserPrefs>('user-prefs', user) ?? {});
  putDoc('user-prefs', user, next);
  return next;
}

/** Pure: the status as it stands at `now`: an ended timer is back to online, a cleared custom status gone. */
export function liveStatus(s: UserStatus | undefined, now = Date.now()): UserStatus {
  if (!s) return { state: 'online' };
  let out: UserStatus = { ...s };
  if (out.until && out.until <= now) {
    const { until: _u, ...rest } = out;
    out = { ...rest, state: 'online' };
  }
  if (out.clearAt && out.clearAt <= now) {
    const { emoji: _e, text: _t, clearAt: _c, ...rest } = out;
    out = rest;
  }
  return out;
}

export function prefsOf(user: string, now = Date.now()): UserPrefs & { status: UserStatus } {
  const p = getDoc<UserPrefs>('user-prefs', user) ?? {};
  return { ...p, status: liveStatus(p.status, now) };
}

export function setUserStatus(user: string, status: UserStatus): UserStatus {
  update(user, (p) => ({ ...p, status }));
  return liveStatus(status);
}

export function setTeamOrder(user: string, order: string[]): string[] {
  const teamOrder = [...new Set(order)].slice(0, 200);
  update(user, (p) => ({ ...p, teamOrder }));
  return teamOrder;
}

/** Follow (true), unfollow (false) or back to the default (null: following while I take part). */
export function setFollow(user: string, ws: string, thread: string, follow: boolean | null): Record<string, boolean> {
  return (
    update(user, (p) => {
      const mine = { ...(p.follows?.[ws] ?? {}) };
      if (follow === null) delete mine[thread];
      else mine[thread] = follow;
      return { ...p, follows: { ...p.follows, [ws]: mine } };
    }).follows?.[ws] ?? {}
  );
}

export function setSaved(user: string, ws: string, items: SavedRef[]): SavedRef[] {
  const list = items.slice(0, 200);
  update(user, (p) => ({ ...p, saved: { ...p.saved, [ws]: list } }));
  return list;
}

/** Keeps one draft (empty text removes it); at most 200 drafts, oldest dropped. */
export function setDraft(user: string, key: string, text: string, now = Date.now()): void {
  update(user, (p) => {
    const drafts = { ...p.drafts };
    if (text.trim()) drafts[key] = { text, at: now };
    else delete drafts[key];
    const keys = Object.keys(drafts).sort((a, b) => drafts[b].at - drafts[a].at);
    for (const k of keys.slice(200)) delete drafts[k];
    return { ...p, drafts };
  });
}

export function addReminder(user: string, r: Omit<Reminder, 'rid'>): Reminder {
  const rem = { ...r, rid: 'r-' + Math.random().toString(36).slice(2, 12) };
  update(user, (p) => ({ ...p, reminders: [...(p.reminders ?? []), rem].slice(-100) }));
  return rem;
}

export function removeReminder(user: string, rid: string): void {
  update(user, (p) => ({ ...p, reminders: (p.reminders ?? []).filter((r) => r.rid !== rid) }));
}

export function setSidebar(user: string, ws: string, sidebar: Sidebar): Sidebar {
  update(user, (p) => ({ ...p, sidebar: { ...p.sidebar, [ws]: sidebar } }));
  return sidebar;
}

export function setNotify(user: string, notify: NotifyPrefs): NotifyPrefs {
  update(user, (p) => ({ ...p, notify }));
  return notify;
}

export interface Announcement {
  text: string;
  by: string;
  at: number;
}

export function announcement(): Announcement | null {
  const a = getDoc<Announcement>('announcement', 'global');
  return a?.text ? a : null;
}

/** Sets the banner every user sees; empty text removes it. */
export function setAnnouncement(text: string, by: string, now = Date.now()): Announcement | null {
  const a = { text: text.trim().slice(0, 300), by, at: now };
  putDoc('announcement', 'global', a);
  return a.text ? a : null;
}
