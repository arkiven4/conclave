/**
 * @fileoverview Conclave chat routes (BRAINSTORM L step 4). Admin-only in multi-user mode, like every
 * agent route (`agentGate`). The user reads and posts; an agent posts only through
 * `/api/agents/self/post` (its `post_message` tool), into the workspace whose main folder its session
 * runs in.
 *
 * - GET  /api/workspaces/:id/channels                      channels + DMs
 * - POST /api/workspaces/:id/channels                      { id, topic? } (user)
 * - GET  /api/workspaces/:id/channels/:ch/messages         ?before=&limit= | ?thread=<root id>
 * - POST /api/workspaces/:id/channels/:ch/messages         { text, thread? } (user; delivered to agents)
 * - GET  /api/workspaces/:id/agents/:agentId/session      { sessionId?, alive, working } (agent panel)
 * - POST /api/workspaces/:id/files                         multipart `file` (user) -> { name }
 * - GET  /api/workspaces/:id/files/:name                   the stored file (images inline, else download)
 * - POST /api/agents/self/post                             { channel, thread?, text } (agent)
 * - GET  /api/agents/self/workspaces                       a personal assistant: every workspace it may read
 * - GET  /api/agents/self/workspaces/search?q=             ... messages across them
 * - POST /api/agents/self/reminders { text, at }           ... posted in its DM at that time; DELETE /:rid
 * - POST  /api/workspaces/:id/channels/:ch/messages/:mid/reactions  { emoji } toggles the user's reaction
 * - PATCH /api/workspaces/:id/channels/:ch/messages/:mid            { text? (own messages), pinned? }
 * - GET   /api/workspaces/:id/channels/:ch/pins                     pinned messages
 * - GET   /api/workspaces/:id/search?q=                             full-text search, newest first
 * - GET   /api/workspaces/:id/agents/status                         { [agentId]: { alive, working } }
 * - GET   /api/reads                                                the user's read marks { [ws]: { [ch]: ts } }
 * - PUT   /api/workspaces/:id/reads                                 { channel, ts } moves the mark forward;
 *                                                                   `chat:read` tells the user's other devices
 * - GET   /api/workspaces/:id/replies?limit=                        others' replies in the user's threads
 * A changed message is re-sent on the `chat:message` event; the page replaces it by id.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentStoreError, getAgent } from '../../agents/agent-store.js';
import { MAX_SCHEDULED, cancelScheduled, schedulePost, scheduledFor, takeDue } from '../../agents/scheduled-posts.js';
import {
  MAX_MESSAGE_CHARS,
  MESSAGE_ID_PATTERN,
  ONE_EMOJI,
  channelLastTs,
  dmChannel,
  editText,
  findMessage,
  mentionCount,
  mentionsOf,
  pinnedMessages,
  readChannel,
  readThread,
  repliesForUser,
  searchMessages,
  threadsForUser,
  parseSearchQuery,
  toggleAck,
  toggleReaction,
  tombstone,
  updateMessage,
} from '../../agents/chat-store.js';
import { withoutSensitive } from '../../agents/sensitive-data.js';
import { TERMINAL, listTasks } from '../../agents/task-store.js';
import { ORG_ROOT } from '../../agents/org-store.js';
import {
  CHANNEL_ID_PATTERN,
  getWorkspace,
  listWorkspaces,
  updateWorkspace,
  workspaceForCase,
  type Workspace,
} from '../../agents/workspace-store.js';
import type { ChatService } from '../chat-service.js';
import {
  CHAT_FILE_NAME,
  MAX_CHAT_FILE_BYTES,
  attachChatFiles,
  chatFileInfo,
  chatFileMime,
  isChatImage,
  listWorkspaceFiles,
  readChatFile,
  saveChatFile,
} from '../../agents/chat-files.js';
import { probePathKind } from '../../utils/bounded-path-probe.js';
import { resolveCasePath } from './case-routes.js';
import { getProfile } from '../conclave-profile.js';
import { getAuthUser, isAdmin, requireAdmin } from '../route-helpers.js';
import {
  SavedRefSchema,
  UserStatusSchema,
  addReminder,
  announcement,
  liveStatus,
  prefsOf,
  removeReminder,
  setAnnouncement,
  setDraft,
  setFollow,
  setSaved,
  setSidebar,
  SidebarSchema,
  setTeamOrder,
  setUserStatus,
  NotifySchema,
  setNotify,
} from '../../agents/user-prefs.js';
import { linkPreview } from '../link-preview.js';
import {
  markChannelRead,
  markChannelUnread,
  markThreadsRead,
  readMarksOf,
  threadMarksOf,
} from '../../agents/read-marks.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { asker, humanOnly } from './agent-org-routes.js';
import { resolveCaller } from './agent-knowledge-routes.js';

const channelParam = z.string().regex(/^[a-z0-9][a-z0-9-]{0,43}$/);
const PostSchema = z
  .object({
    text: z.string().max(MAX_MESSAGE_CHARS),
    thread: z.string().regex(MESSAGE_ID_PATTERN).optional(),
    /** Names returned by the upload route. */
    files: z.array(z.string().regex(CHAT_FILE_NAME)).max(10).optional(),
    priority: z.enum(['important', 'urgent']).optional(),
    requestAck: z.boolean().optional(),
    /** Optional client-generated idempotency key so retries never duplicate messages or agent runs. */
    clientMsgId: z.string().min(4).max(64).optional(),
    /** Schedule send: post it at this time instead of now (at most 30 days ahead). */
    at: z.number().int().positive().optional(),
  })
  .strict();
const AgentPostSchema = PostSchema.omit({ files: true, priority: true, requestAck: true, at: true })
  .extend({ channel: channelParam })
  .strict();
const MAX_REMIND_AHEAD_MS = 365 * 24 * 3600_000;
const MAX_SCHEDULE_AHEAD_MS = 30 * 24 * 3600_000;
const ReactSchema = z.object({ emoji: z.string().max(16).regex(ONE_EMOJI, 'Not one emoji') }).strict();
const PatchSchema = z
  .object({ text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS).optional(), pinned: z.boolean().optional() })
  .strict();
const NewChannelSchema = z
  .object({ id: z.string().regex(CHANNEL_ID_PATTERN), topic: z.string().max(200).default('') })
  .strict();

async function workspace(id: string): Promise<Workspace> {
  const ws = await getWorkspace(id);
  if (!ws) throw new AgentStoreError(`Workspace "${id}" not found`, 'not_found');
  return ws;
}

async function rejectFreeTierHistoryRead(req: FastifyRequest): Promise<void> {
  if (!req.headers['x-conclave-parent-session']) return;
  const c = await resolveCaller(req, 'self');
  if (c.freeTier) {
    throw new AgentStoreError(
      'Free-tier workers work from delegated tasks and threads, not whole channel history',
      'forbidden'
    );
  }
}

export function registerChatRoutes(
  app: FastifyInstance,
  chat: ChatService,
  broadcastRead: (e: { user: string; workspace: string; channel: string; ts: number }) => void = () => {}
): void {
  type P = { Params: { id: string; ch?: string }; Querystring: { before?: string; limit?: string; thread?: string } };

  // Read marks follow the user across devices (human decision 2026-12-01).
  app.get('/api/reads', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: readMarksOf(getAuthUser(req).username) };
  });

  app.put<P>('/api/workspaces/:id/reads', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'marks messages read');
      const ws = await workspace(req.params.id);
      const b = z
        .object({ channel: channelParam, ts: z.number().int().positive(), unread: z.boolean().optional() })
        .strict()
        .parse(req.body ?? {});
      const user = getAuthUser(req).username;
      const marks = (b.unread ? markChannelUnread : markChannelRead)(user, ws.id, b.channel, b.ts);
      broadcastRead({ user, workspace: ws.id, channel: b.channel, ts: marks[b.channel] });
      return { success: true, data: marks };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Mattermost parity C8: the user's status, rail order, mention counts and Recent mentions; the banner.
  app.get('/api/me/prefs', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: prefsOf(getAuthUser(req).username) };
  });

  app.put('/api/me/status', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'sets a status');
      return { success: true, data: setUserStatus(getAuthUser(req).username, UserStatusSchema.parse(req.body ?? {})) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put('/api/me/team-order', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'orders workspaces');
      const b = z
        .object({ order: z.array(z.string().min(1).max(80)).max(200) })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: setTeamOrder(getAuthUser(req).username, b.order) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get('/api/mentions', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const user = getAuthUser(req).username;
      const marks = readMarksOf(user);
      const out: Record<string, number> = {};
      const sb = prefsOf(user).sidebar ?? {};
      for (const ws of await listWorkspaces())
        out[ws.id] = await mentionCount(ws.id, user, marks[ws.id] ?? {}, sb[ws.id]?.muted);
      return { success: true, data: out };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/workspaces/:id/mentions', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const ws = await workspace(req.params.id);
      const limit = req.query.limit ? z.coerce.number().int().min(1).max(200).parse(req.query.limit) : 50;
      return { success: true, data: await mentionsOf(ws.id, getAuthUser(req).username, limit) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Mattermost parity C2: follow threads, saved messages and drafts per user, reminders, others' status.
  app.put('/api/me/follows', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'follows threads');
      const b = z
        .object({
          ws: z.string().min(1).max(80),
          thread: z.string().regex(MESSAGE_ID_PATTERN),
          follow: z.boolean().nullable(),
        })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: setFollow(getAuthUser(req).username, b.ws, b.thread, b.follow) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // The user's sidebar of one workspace (favorites, muted, left, categories, sort, folded sections).
  app.put('/api/me/notify', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'sets notifications');
      return { success: true, data: setNotify(getAuthUser(req).username, NotifySchema.parse(req.body ?? {})) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put('/api/me/sidebar', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'arranges the sidebar');
      const b = z
        .object({ ws: z.string().min(1).max(80), sidebar: SidebarSchema })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: setSidebar(getAuthUser(req).username, b.ws, b.sidebar) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put('/api/me/saved', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'saves messages');
      const b = z
        .object({ ws: z.string().min(1).max(80), items: z.array(SavedRefSchema).max(200) })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: setSaved(getAuthUser(req).username, b.ws, b.items) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put('/api/me/drafts', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'keeps drafts');
      const b = z
        .object({ key: z.string().min(1).max(200), text: z.string().max(MAX_MESSAGE_CHARS) })
        .strict()
        .parse(req.body ?? {});
      setDraft(getAuthUser(req).username, b.key, b.text);
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Schedule send (C3): the user's waiting messages, and cancel one.
  app.get<{ Querystring: { ws?: string } }>('/api/me/scheduled', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: scheduledFor(getAuthUser(req).username, req.query.ws) };
  });
  app.delete<{ Params: { sid: string } }>('/api/me/scheduled/:sid', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    if (!cancelScheduled(getAuthUser(req).username, req.params.sid))
      return agentErrorReply(reply, new AgentStoreError('No such scheduled message', 'not_found'));
    return { success: true };
  });
  // Every 15 s: post what is due, as its author. A post whose channel or thread is gone is dropped.
  const tick = setInterval(() => {
    for (const p of takeDue())
      void getWorkspace(p.ws)
        .then((ws) =>
          ws && p.author.kind === 'agent'
            ? chat.postAgent(ws, p.author, { channel: p.channel, text: p.text })
            : ws
              ? chat.postHuman(
                  ws,
                  {
                    channel: p.channel,
                    thread: p.thread,
                    text: p.text,
                    ...(p.files && { files: p.files }),
                    ...(p.priority && { priority: p.priority }),
                    ...(p.requestAck && { requestAck: true }),
                  },
                  p.author
                )
              : undefined
        )
        .catch((e) => console.warn('[chat] scheduled post dropped:', (e as Error).message));
  }, 15_000);
  tick.unref();
  app.addHook('onClose', async () => clearInterval(tick));

  app.get('/api/me/reminders', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: prefsOf(getAuthUser(req).username).reminders ?? [] };
  });

  app.post('/api/me/reminders', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'sets reminders');
      const b = z
        .object({
          ws: z.string().min(1).max(80),
          channel: channelParam,
          id: z.string().regex(MESSAGE_ID_PATTERN),
          due: z.number().int().positive(),
        })
        .strict()
        .parse(req.body ?? {});
      const ws = await workspace(b.ws);
      const m = await findMessage(ws.id, b.channel, b.id);
      if (!m) throw new AgentStoreError('Message not found', 'not_found');
      const r = addReminder(getAuthUser(req).username, {
        ws: ws.id,
        channel: m.channel,
        id: m.id,
        ...(m.thread && { thread: m.thread }),
        text: m.text.slice(0, 400),
        author: m.author,
        ts: m.ts,
        due: b.due,
      });
      return { success: true, data: r };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.delete<{ Params: { rid: string } }>('/api/me/reminders/:rid', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    removeReminder(getAuthUser(req).username, req.params.rid);
    return { success: true };
  });

  app.get<{ Params: { name: string } }>('/api/users/:name/status', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    const name = z
      .string()
      .regex(/^[\w.-]{1,64}$/)
      .safeParse(req.params.name);
    if (!name.success)
      return reply.code(400).send({ success: false, error: 'Bad user name', errorCode: 'INVALID_INPUT' });
    return { success: true, data: liveStatus(prefsOf(name.data).status) };
  });

  app.get('/api/announcement', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: announcement() };
  });

  app.put('/api/announcement', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'sets the announcement');
      if (!requireAdmin(req, reply)) return;
      const b = z
        .object({ text: z.string().max(300) })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: setAnnouncement(b.text, getAuthUser(req).username) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/workspaces/:id/replies', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      await rejectFreeTierHistoryRead(req);
      const ws = await workspace(req.params.id);
      const limit = req.query.limit ? z.coerce.number().int().min(1).max(100).parse(req.query.limit) : 30;
      const user = getAuthUser(req).username;
      return { success: true, data: await repliesForUser(ws.id, user, limit, prefsOf(user).follows?.[ws.id]) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Link preview card (C9): title and description of a page named in a message.
  app.get<{ Querystring: { url?: string } }>('/api/link-preview', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const url = z
        .string()
        .url()
        .max(2000)
        .parse(req.query.url ?? '');
      return { success: true, data: await linkPreview(url) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Threads view (C6): the threads the user follows, with unread replies; read marks per thread.
  app.get<P>('/api/workspaces/:id/threads', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      await rejectFreeTierHistoryRead(req);
      const ws = await workspace(req.params.id);
      const user = getAuthUser(req).username;
      const limit = req.query.limit ? z.coerce.number().int().min(1).max(200).parse(req.query.limit) : 50;
      return {
        success: true,
        data: await threadsForUser(ws.id, user, prefsOf(user).follows?.[ws.id], threadMarksOf(user, ws.id), limit),
      };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
  app.put<P>('/api/workspaces/:id/threads/read', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'marks threads read');
      const ws = await workspace(req.params.id);
      const b = z
        .object({ roots: z.record(z.string().regex(MESSAGE_ID_PATTERN), z.number().int().positive()) })
        .strict()
        .parse(req.body ?? {});
      if (Object.keys(b.roots).length > 200) throw new AgentStoreError('At most 200 threads at once', 'invalid');
      const user = getAuthUser(req).username;
      return { success: true, data: markThreadsRead(user, ws.id, b.roots) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/workspaces/:id/channels', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const ws = await workspace(req.params.id);
      const dms = await Promise.all(
        ws.agents.map(async (a) => {
          const agent = await getAgent(a);
          return { id: `dm-${a}`, agentId: a, name: agent?.name ?? a, avatar: agent?.avatar };
        })
      );
      return { success: true, data: { channels: ws.channels, dms, lastTs: await channelLastTs(ws.id) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<P>('/api/workspaces/:id/channels', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'adds channels');
      const ws = await workspace(req.params.id);
      const ch = NewChannelSchema.parse(req.body ?? {});
      if (ws.channels.some((c) => c.id === ch.id)) throw new AgentStoreError(`#${ch.id} already exists`, 'conflict');
      const next = await updateWorkspace(ws.id, { channels: [...ws.channels, ch] });
      reply.code(201);
      return { success: true, data: next.channels };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Topic, display name and archive (C4/C5). `general` cannot be archived: agents and the lead post there.
  app.patch<P>('/api/workspaces/:id/channels/:ch', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'changes channels');
      const ws = await workspace(req.params.id);
      const id = channelParam.parse(req.params.ch);
      const b = z
        .object({
          topic: z.string().max(200).optional(),
          /** Empty string: back to the id. */
          name: z.string().trim().max(60).optional(),
          archived: z.boolean().optional(),
        })
        .strict()
        .parse(req.body ?? {});
      if (!ws.channels.some((c) => c.id === id)) throw new AgentStoreError(`No channel #${id}`, 'not_found');
      if (b.archived && (id === 'general' || id === 'tasks'))
        throw new AgentStoreError(`#${id} cannot be archived`, 'refused');
      const next = await updateWorkspace(ws.id, {
        channels: ws.channels.map((c) => {
          if (c.id !== id) return c;
          const out = { ...c, ...(b.topic !== undefined && { topic: b.topic }) };
          if (b.name) out.name = b.name;
          else if (b.name === '') delete out.name;
          if (b.archived === true) out.archived = true;
          if (b.archived === false) delete out.archived;
          return out;
        }),
      });
      return { success: true, data: next.channels };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/workspaces/:id/channels/:ch/messages', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const ws = await workspace(req.params.id);
      const ch = channelParam.parse(req.params.ch);
      if (req.query.thread) {
        const root = z.string().regex(MESSAGE_ID_PATTERN).parse(req.query.thread);
        return { success: true, data: { messages: await readThread(ws.id, ch, root), more: false } };
      }
      await rejectFreeTierHistoryRead(req);
      const before = req.query.before ? z.coerce.number().int().parse(req.query.before) : undefined;
      const limit = req.query.limit ? z.coerce.number().int().min(1).max(200).parse(req.query.limit) : undefined;
      return { success: true, data: await readChannel(ws.id, ch, { before, limit }) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  const recentClientMsgs = new Map<string, { msg: unknown; at: number }>();
  const DEDUPE_TTL_MS = 10 * 60_000;

  app.post<P>('/api/workspaces/:id/channels/:ch/messages', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'posts here; agents use post_message');
      const ws = await workspace(req.params.id);
      const body = PostSchema.parse(req.body ?? {});
      const user = getAuthUser(req).username;
      const channel = channelParam.parse(req.params.ch);
      const dedupeKey = body.clientMsgId ? `${ws.id}:${channel}:${user}:${body.clientMsgId}` : '';
      if (dedupeKey) {
        const hit = recentClientMsgs.get(dedupeKey);
        if (hit && Date.now() - hit.at < DEDUPE_TTL_MS) {
          return { success: true, data: hit.msg };
        }
      }
      const name = (await getProfile(user).catch(() => undefined))?.displayName ?? user;
      const folder = await resolveCasePath(ws.caseName, getAuthUser(req));
      const files = [];
      for (const n of body.files ?? []) {
        const info = await chatFileInfo(folder, n);
        if (!info) throw new AgentStoreError(`File ${n} not found; upload it again`, 'not_found');
        files.push({
          name: n.replace(/^f-[a-z0-9]+-[a-f0-9]{8}-?/, '') || n,
          path: info.relPath,
          size: info.size,
          mime: chatFileMime(n),
          ...(info.width ? { width: info.width } : {}),
          ...(info.height ? { height: info.height } : {}),
        });
      }
      const author = { kind: 'human' as const, id: user, name: name.slice(0, 60) };
      const extra = {
        ...(files.length ? { files } : {}),
        ...(body.priority && { priority: body.priority }),
        ...(body.requestAck && { requestAck: true }),
      };
      if (body.at !== undefined) {
        const now = Date.now();
        if (body.at <= now + 30_000 || body.at > now + MAX_SCHEDULE_AHEAD_MS)
          throw new AgentStoreError('Pick a time between one minute and 30 days from now', 'invalid');
        if (!body.text.trim() && !files.length) throw new AgentStoreError('Empty message', 'invalid');
        let post;
        try {
          post = schedulePost({
            user,
            ws: ws.id,
            channel,
            thread: body.thread,
            text: body.text,
            author,
            at: body.at,
            ...extra,
          });
        } catch (e) {
          throw new AgentStoreError((e as Error).message, 'refused');
        }
        reply.code(201);
        return { success: true, data: { scheduled: post } };
      }
      const msg = await chat.postHuman(ws, { channel, text: body.text, thread: body.thread, ...extra }, author);
      if (body.files?.length) attachChatFiles(ws.id, channel, msg.id, body.files);
      if (dedupeKey) {
        if (recentClientMsgs.size >= 2000) recentClientMsgs.clear();
        recentClientMsgs.set(dedupeKey, { msg, at: Date.now() });
      }
      reply.code(201);
      return { success: true, data: msg };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  type M = { Params: { id: string; ch: string; mid: string } };
  const messageParams = (req: { params: M['Params'] }) => ({
    ch: channelParam.parse(req.params.ch),
    mid: z.string().regex(MESSAGE_ID_PATTERN).parse(req.params.mid),
  });

  app.post<M>('/api/workspaces/:id/channels/:ch/messages/:mid/ack', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'acknowledges here');
      const ws = await workspace(req.params.id);
      const { ch, mid } = messageParams(req);
      const msg = await updateMessage(ws.id, ch, mid, (m) => toggleAck(m, getAuthUser(req).username));
      chat.changed(ws, msg);
      return { success: true, data: msg };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<M>('/api/workspaces/:id/channels/:ch/messages/:mid/reactions', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'reacts here');
      const ws = await workspace(req.params.id);
      const { ch, mid } = messageParams(req);
      const { emoji } = ReactSchema.parse(req.body ?? {});
      const user = getAuthUser(req).username;
      const msg = await updateMessage(ws.id, ch, mid, (m) => toggleReaction(m, emoji, user));
      chat.changed(ws, msg);
      return { success: true, data: msg };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.patch<M>('/api/workspaces/:id/channels/:ch/messages/:mid', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'edits and pins here');
      const ws = await workspace(req.params.id);
      const { ch, mid } = messageParams(req);
      const body = PatchSchema.parse(req.body ?? {});
      const user = getAuthUser(req).username;
      const msg = await updateMessage(ws.id, ch, mid, (m) => {
        if (body.text !== undefined && !(m.author.kind === 'human' && m.author.id === user))
          throw new AgentStoreError('You can edit only your own messages', 'forbidden');
        if (m.deleted) throw new AgentStoreError('That message was deleted', 'conflict');
        return {
          ...m,
          ...(body.text !== undefined ? editText(m, body.text) : {}),
          ...(body.pinned !== undefined ? { pinned: body.pinned || undefined } : {}),
        };
      });
      chat.changed(ws, msg);
      return { success: true, data: msg };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Delete: the author (or an admin) removes a message; a tombstone keeps its thread readable.
  app.delete<M>('/api/workspaces/:id/channels/:ch/messages/:mid', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'deletes messages');
      const ws = await workspace(req.params.id);
      const { ch, mid } = messageParams(req);
      const user = getAuthUser(req).username;
      const admin = isAdmin(req);
      const msg = await updateMessage(ws.id, ch, mid, (m) => {
        if (!admin && !(m.author.kind === 'human' && m.author.id === user))
          throw new AgentStoreError('You can delete only your own messages', 'forbidden');
        return tombstone(m);
      });
      chat.changed(ws, msg);
      return { success: true, data: msg };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<P>('/api/workspaces/:id/channels/:ch/pins', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const ws = await workspace(req.params.id);
      return { success: true, data: await pinnedMessages(ws.id, channelParam.parse(req.params.ch)) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { q?: string; files?: string } }>(
    '/api/workspaces/:id/search',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        await rejectFreeTierHistoryRead(req);
        const ws = await workspace(req.params.id);
        const q = z
          .string()
          .max(200)
          .parse(req.query.q ?? '');
        const p = parseSearchQuery(q);
        // `in:` takes a channel id or display name, or an agent's DM by the agent's id or name.
        const names = await Promise.all(
          ws.agents.map(async (a) => [a, ((await getAgent(a))?.name ?? a).toLowerCase()] as const)
        );
        const inIds = p.in.map((v) => {
          const ch = ws.channels.find((c) => c.id === v || c.name?.toLowerCase() === v);
          const agent = names.find(([a, n]) => a === v || n === v)?.[0];
          return ch ? ch.id : agent ? 'dm-' + agent : v;
        });
        return {
          success: true,
          data: await searchMessages(
            ws.id,
            p.words,
            50,
            { from: p.from, in: inIds, after: p.after, before: p.before },
            { files: req.query.files === '1' }
          ),
        };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  app.get<{ Params: { id: string } }>('/api/workspaces/:id/agents/status', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const ws = await workspace(req.params.id);
      const out: Record<string, { alive: boolean; working: boolean }> = {};
      for (const a of ws.agents) {
        const { alive, working } = chat.sessionState(ws.id, a);
        out[a] = { alive, working };
      }
      return { success: true, data: out };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  /** The agent panel: this agent's chat session in the workspace (live state for its terminal tab). */
  app.get<{ Params: { id: string; agentId: string } }>(
    '/api/workspaces/:id/agents/:agentId/session',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        await rejectFreeTierHistoryRead(req);
        const ws = await workspace(req.params.id);
        if (!ws.agents.includes(req.params.agentId))
          throw new AgentStoreError('That agent is not in this workspace', 'not_found');
        return { success: true, data: chat.sessionState(ws.id, req.params.agentId) };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  app.post<P>('/api/workspaces/:id/files', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'uploads chat files');
      const ws = await workspace(req.params.id);
      let part: import('@fastify/multipart').MultipartFile | undefined;
      try {
        part = await req.file({ limits: { fileSize: MAX_CHAT_FILE_BYTES, files: 1 } });
      } catch {
        throw new AgentStoreError('Not a file upload', 'invalid');
      }
      if (!part || part.fieldname !== 'file') throw new AgentStoreError('Send one file in the "file" field', 'invalid');
      const data = await part.toBuffer().catch(() => {
        throw new AgentStoreError('That file is over 25 MB', 'invalid');
      });
      const folder = await resolveCasePath(ws.caseName, getAuthUser(req));
      if ((await probePathKind(folder, { pastCap: true })) !== 'directory')
        throw new AgentStoreError("The workspace's main folder cannot be reached", 'refused');
      const name = await saveChatFile(folder, part.filename || 'file', data, Date.now(), {
        ws: ws.id,
        uploader: getAuthUser(req).username,
      });
      reply.code(201);
      return { success: true, data: { name, size: data.length, mime: chatFileMime(name) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { channel?: string; limit?: string } }>(
    '/api/workspaces/:id/files',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        await rejectFreeTierHistoryRead(req);
        const ws = await workspace(req.params.id);
        const ch = req.query.channel ? channelParam.parse(req.query.channel) : undefined;
        const limit = req.query.limit ? z.coerce.number().int().min(1).max(200).parse(req.query.limit) : 100;
        return { success: true, data: listWorkspaceFiles(ws.id, ch, limit) };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  app.get<{ Params: { id: string; name: string }; Querystring: { thumb?: string } }>(
    '/api/workspaces/:id/files/:name',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        const ws = await workspace(req.params.id);
        const wantThumb = req.query.thumb === '1';
        const data = await readChatFile(await resolveCasePath(ws.caseName, getAuthUser(req)), req.params.name, {
          thumb: wantThumb,
        });
        if (!data) throw new AgentStoreError('File not found', 'not_found');
        const n = req.params.name;
        reply
          .header('content-type', wantThumb && isChatImage(n) ? 'image/jpeg' : chatFileMime(n))
          .header('x-content-type-options', 'nosniff')
          .header('content-security-policy', "sandbox; default-src 'none'")
          .header('cache-control', 'private, max-age=3600')
          .header('content-disposition', `${isChatImage(n) ? 'inline' : 'attachment'}; filename="${n}"`);
        return reply.send(data);
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  // Personal assistant (BRAINSTORM X point 5, phase 1). The user grants it per agent; a sensitive workspace is
  // never among what it reads, unless it works in that one.
  const assistant = async (req: FastifyRequest) => {
    const c = await resolveCaller(req, 'self');
    if (c.freeTier) {
      throw new AgentStoreError('Free-tier agents are workers only and cannot be a Personal assistant', 'forbidden');
    }
    if (!c.agent.permissions.assistant)
      throw new AgentStoreError('The user has not made you a personal assistant (agent profile)', 'forbidden');
    return {
      agent: c.agent,
      caseName: c.caseName,
      workspaces: await withoutSensitive(await listWorkspaces(), c.caseName),
    };
  };
  const reminderUser = (agentId: string) => `agent:${agentId}`;

  app.get('/api/agents/self/workspaces', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const { agent, workspaces } = await assistant(req);
      const tasks = await listTasks();
      const items = await Promise.all(
        workspaces.map(async (ws) => ({
          id: ws.id,
          name: ws.name,
          lastMessage: await channelLastTs(ws.id),
          openTasks: tasks
            .filter((t) => t.caseName === ws.caseName && !TERMINAL.has(t.state))
            .slice(0, 30)
            .map((t) => ({ id: t.id, title: t.title, to: t.to, state: t.state, reason: t.reason })),
          closedThisWeek: tasks
            .filter((t) => t.caseName === ws.caseName && (t.endedAt ?? 0) > Date.now() - 7 * 24 * 3600_000)
            .slice(0, 30)
            .map((t) => ({ id: t.id, title: t.title, to: t.to, state: t.state })),
        }))
      );
      const reminders = scheduledFor(reminderUser(agent.id)).map((p) => ({ id: p.id, text: p.text, at: p.at }));
      return { success: true, data: { workspaces: items, reminders, now: Date.now() } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Querystring: { q?: string } }>('/api/agents/self/workspaces/search', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const { workspaces } = await assistant(req);
      const p = parseSearchQuery(
        z
          .string()
          .min(1)
          .max(200)
          .parse(req.query.q ?? '')
      );
      const hits = await Promise.all(
        workspaces.map(async (ws) =>
          (await searchMessages(ws.id, p.words, 20, { from: p.from, in: p.in, after: p.after, before: p.before })).map(
            (m) => ({
              workspace: ws.name,
              channel: m.channel,
              from: m.author.name,
              at: m.ts,
              text: m.text.slice(0, 600),
            })
          )
        )
      );
      const data = hits
        .flat()
        .sort((a, b) => b.at - a.at)
        .slice(0, 30);
      return { success: true, data };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/agents/self/reminders', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const { agent, caseName } = await assistant(req);
      const ws = await workspaceForCase(caseName);
      if (!ws?.agents.includes(agent.id))
        throw new AgentStoreError('A reminder needs a workspace you are a member of', 'invalid');
      const b = z
        .object({ text: z.string().trim().min(1).max(500), at: z.number().int() })
        .strict()
        .parse(req.body ?? {});
      const ahead = b.at - Date.now();
      if (ahead <= 0 || ahead > MAX_REMIND_AHEAD_MS)
        throw new AgentStoreError('A reminder is set for a time in the next 365 days', 'invalid');
      const user = reminderUser(agent.id);
      if (scheduledFor(user).length >= MAX_SCHEDULED)
        throw new AgentStoreError(`At most ${MAX_SCHEDULED} reminders`, 'refused');
      const r = schedulePost({
        user,
        ws: ws.id,
        channel: dmChannel(agent.id),
        text: `Reminder: ${b.text}`,
        author: { kind: 'agent', id: agent.id, name: agent.name },
        at: b.at,
      });
      reply.code(201);
      return { success: true, data: { id: r.id, at: r.at } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.delete<{ Params: { rid: string } }>('/api/agents/self/reminders/:rid', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const { agent } = await assistant(req);
      if (!cancelScheduled(reminderUser(agent.id), req.params.rid))
        throw new AgentStoreError('No such reminder', 'not_found');
      return { success: true, data: { cancelled: req.params.rid } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/agents/self/post', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      if (who.id === ORG_ROOT)
        throw new AgentStoreError('"self" needs the X-Conclave-Parent-Session header', 'invalid');
      const ws = await workspaceForCase(who.caseName);
      if (!ws)
        throw new AgentStoreError('This session is not in a workspace, so there is no chat to post in', 'invalid');
      if (!ws.agents.includes(who.id)) throw new AgentStoreError('You are not a member of this workspace', 'forbidden');
      const body = AgentPostSchema.parse(req.body ?? {});
      if (body.channel.startsWith('dm-') && body.channel !== `dm-${who.id}`)
        throw new AgentStoreError('You can only post in your own DM with the user', 'forbidden');
      const agent = await getAgent(who.id);
      const msg = await chat.postAgent(ws, { id: who.id, name: agent?.name ?? who.id }, body);
      reply.code(201);
      return { success: true, data: { id: msg.id, channel: msg.channel, thread: msg.thread } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
