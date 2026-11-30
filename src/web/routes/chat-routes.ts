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
 * - POST /api/agents/self/post                             { channel, thread?, text } (agent)
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentStoreError, getAgent } from '../../agents/agent-store.js';
import { MAX_MESSAGE_CHARS, MESSAGE_ID_PATTERN, readChannel, readThread } from '../../agents/chat-store.js';
import { ORG_ROOT } from '../../agents/org-store.js';
import {
  CHANNEL_ID_PATTERN,
  getWorkspace,
  updateWorkspace,
  workspaceForCase,
  type Workspace,
} from '../../agents/workspace-store.js';
import type { ChatService } from '../chat-service.js';
import { getProfile } from '../conclave-profile.js';
import { getAuthUser } from '../route-helpers.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { asker, humanOnly } from './agent-org-routes.js';

const channelParam = z.string().regex(/^[a-z0-9][a-z0-9-]{0,43}$/);
const PostSchema = z
  .object({
    text: z.string().max(MAX_MESSAGE_CHARS),
    thread: z.string().regex(MESSAGE_ID_PATTERN).optional(),
  })
  .strict();
const AgentPostSchema = PostSchema.extend({ channel: channelParam }).strict();
const NewChannelSchema = z
  .object({ id: z.string().regex(CHANNEL_ID_PATTERN), topic: z.string().max(200).default('') })
  .strict();

async function workspace(id: string): Promise<Workspace> {
  const ws = await getWorkspace(id);
  if (!ws) throw new AgentStoreError(`Workspace "${id}" not found`, 'not_found');
  return ws;
}

export function registerChatRoutes(app: FastifyInstance, chat: ChatService): void {
  type P = { Params: { id: string; ch?: string }; Querystring: { before?: string; limit?: string; thread?: string } };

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
      return { success: true, data: { channels: ws.channels, dms } };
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

  app.get<P>('/api/workspaces/:id/channels/:ch/messages', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const ws = await workspace(req.params.id);
      const ch = channelParam.parse(req.params.ch);
      if (req.query.thread) {
        const root = z.string().regex(MESSAGE_ID_PATTERN).parse(req.query.thread);
        return { success: true, data: { messages: await readThread(ws.id, ch, root), more: false } };
      }
      const before = req.query.before ? z.coerce.number().int().parse(req.query.before) : undefined;
      const limit = req.query.limit ? z.coerce.number().int().min(1).max(200).parse(req.query.limit) : undefined;
      return { success: true, data: await readChannel(ws.id, ch, { before, limit }) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<P>('/api/workspaces/:id/channels/:ch/messages', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'posts here; agents use post_message');
      const ws = await workspace(req.params.id);
      const body = PostSchema.parse(req.body ?? {});
      const user = getAuthUser(req).username;
      const name = (await getProfile(user).catch(() => undefined))?.displayName ?? user;
      const msg = await chat.postHuman(
        ws,
        { channel: channelParam.parse(req.params.ch), ...body },
        { kind: 'human', id: user, name: name.slice(0, 60) }
      );
      reply.code(201);
      return { success: true, data: msg };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/agents/self/post', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const who = await asker(req);
      if (who.id === ORG_ROOT) throw new AgentStoreError('"self" needs the X-Codeman-Parent-Session header', 'invalid');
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
