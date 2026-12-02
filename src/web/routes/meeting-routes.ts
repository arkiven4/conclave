/**
 * @fileoverview Conclave meeting routes (BRAINSTORM D, L step 6). Admin-only in multi-user mode like
 * every agent route (`agentGate`). The user creates and controls meetings; an agent acts only in its
 * own live meeting, through its MCP tools (meeting_say / meeting_next / meeting_end / meeting_share).
 *
 * - GET  /api/workspaces/:id/meetings                 newest first
 * - POST /api/workspaces/:id/meetings                 { topic, mode, participants, channel?, leadModerates?, limits? } (user)
 * - GET  /api/meetings/:mid
 * - POST /api/meetings/:mid/:action                   start | pause | resume | end (user)
 * - POST /api/meetings/:mid/instruct                  { text, to? } (user; `to` = private note for that agent)
 * - POST /api/meetings/:mid/invite | remove           { agentId } (user)
 * - POST /api/meetings/:mid/share                     { agentId? } (user; none clears the stage)
 * - POST /api/meetings/:mid/next                      { agentId } (user; who speaks next this round)
 * - POST /api/meetings/:mid/react                     { emoji } (user; transient)
 * - POST /api/meetings/:mid/activity                   { clientId, open } (user; room lease)
 * - POST /api/meetings/:mid/mode                       { mode } (user; from the next round)
 * - POST /api/agents/self/meeting/say                 { text?, pass?, summary? } (agent)
 * - POST /api/agents/self/meeting/next                { agentId } (moderator)
 * - POST /api/agents/self/meeting/end                 { summary, decisions? } (moderator)
 * - POST /api/agents/self/meeting/share               {} (participant)
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AGENT_ID_PATTERN, AgentStoreError } from '../../agents/agent-store.js';
import { MEETING_ID_PATTERN, MEETING_MODES, getMeeting, listMeetings } from '../../agents/meeting-store.js';
import { ORG_ROOT } from '../../agents/org-store.js';
import { getWorkspace } from '../../agents/workspace-store.js';
import { ApiErrorCode, createErrorResponse } from '../../types/api.js';
import { StaleExpirationMap } from '../../utils/stale-expiration-map.js';
import { isMultiUserMode } from '../../config/multiuser.js';
import type { MeetingActivity } from '../meeting-activity.js';
import type { MeetingService } from '../meeting-service.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { asker, humanOnly } from './agent-org-routes.js';

const ReactionSchema = z.object({ emoji: z.enum(['👍', '👏', '❤️', '😂', '🎉', '👀']) }).strict();
const ActivitySchema = z.object({ clientId: z.string().uuid(), open: z.boolean() }).strict();
const MeetingParams = z.object({ mid: z.string().regex(MEETING_ID_PATTERN) });
const agentIdSchema = z.string().regex(AGENT_ID_PATTERN);
const InstructSchema = z.object({ text: z.string().trim().min(1).max(4000), to: agentIdSchema.optional() }).strict();
const WhoSchema = z.object({ agentId: agentIdSchema }).strict();
const ShareSchema = z.object({ agentId: agentIdSchema.optional() }).strict();
const SaySchema = z
  .object({
    text: z.string().max(20000).optional(),
    pass: z.boolean().optional(),
    summary: z.string().max(8000).optional(),
  })
  .strict();
const EndSchema = z
  .object({ summary: z.string().trim().min(1).max(8000), decisions: z.array(z.string().max(1000)).max(30).optional() })
  .strict();

export function registerMeetingRoutes(
  app: FastifyInstance,
  meetings: MeetingService,
  broadcastReaction: (reaction: { mid: string; emoji: string }) => void,
  activity: MeetingActivity
): void {
  type W = { Params: { id: string } };
  type M = { Params: { mid: string; action?: string } };

  /** Every handler: gate, run, map store errors. */
  const handle =
    <R extends FastifyRequest>(fn: (req: R) => Promise<unknown>, created = false) =>
    async (req: R, reply: import('fastify').FastifyReply) => {
      if (!agentGate(req, reply)) return;
      try {
        const data = await fn(req);
        if (created) reply.code(201);
        return { success: true, data };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    };

  const self = async (req: FastifyRequest): Promise<string> => {
    const who = await asker(req);
    if (who.id === ORG_ROOT) throw new AgentStoreError('"self" needs the X-Conclave-Parent-Session header', 'invalid');
    return who.id;
  };

  app.get<W>(
    '/api/workspaces/:id/meetings',
    handle(async (req: FastifyRequest<W>) => {
      if (!(await getWorkspace(req.params.id))) throw new AgentStoreError('Workspace not found', 'not_found');
      return listMeetings(req.params.id);
    })
  );

  app.post<W>(
    '/api/workspaces/:id/meetings',
    handle(async (req: FastifyRequest<W>) => {
      humanOnly(req, 'creates meetings');
      const ws = await getWorkspace(req.params.id);
      if (!ws) throw new AgentStoreError('Workspace not found', 'not_found');
      return meetings.create(ws, (req.body ?? {}) as never);
    }, true)
  );

  app.get<M>(
    '/api/meetings/:mid',
    handle(async (req: FastifyRequest<M>) => {
      const m = await getMeeting(req.params.mid);
      if (!m) throw new AgentStoreError('Meeting not found', 'not_found');
      return m;
    })
  );

  app.addHook('onClose', async () => activity.close());
  app.post<M>(
    '/api/meetings/:mid/activity',
    handle(async (req: FastifyRequest<M>) => {
      humanOnly(req, 'opens meeting activity');
      const { mid } = MeetingParams.parse(req.params);
      const { clientId, open } = ActivitySchema.parse(req.body);
      const m = await getMeeting(mid);
      if (!m || !(await getWorkspace(m.workspace))) throw new AgentStoreError('Meeting not found', 'not_found');
      const multiUser = isMultiUserMode();
      if (multiUser && !req.authUser) throw new AgentStoreError('Sign in to open meeting activity', 'forbidden');
      return activity.lease(m, { clientId, username: multiUser ? (req.authUser?.username ?? null) : null }, open);
    })
  );

  const reactions = new StaleExpirationMap<string, true>({ ttlMs: 1000, refreshOnGet: false });
  app.addHook('onClose', async () => reactions.dispose());

  app.post<M>('/api/meetings/:mid/react', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req, 'reacts in meetings');
      const { mid } = MeetingParams.parse(req.params);
      const { emoji } = ReactionSchema.parse(req.body);
      const m = await getMeeting(mid);
      if (!m) throw new AgentStoreError('Meeting not found', 'not_found');
      if (m.state === 'ended') throw new AgentStoreError('Meeting has ended', 'conflict');
      if (reactions.has(req.ip)) {
        return reply
          .code(429)
          .header('Retry-After', '1')
          .send(createErrorResponse(ApiErrorCode.RATE_LIMITED, 'Wait a second before reacting again.'));
      }
      reactions.set(req.ip, true);
      broadcastReaction({ mid, emoji });
      return { success: true, data: { emoji } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<M>(
    '/api/meetings/:mid/:action',
    handle(async (req: FastifyRequest<M>) => {
      humanOnly(req, 'controls meetings');
      const id = req.params.mid;
      const body = req.body ?? {};
      switch (req.params.action) {
        case 'start':
          return meetings.start(id);
        case 'pause':
          return meetings.pause(id);
        case 'resume':
          return meetings.resume(id);
        case 'end':
          return meetings.end(id);
        case 'instruct': {
          const b = InstructSchema.parse(body);
          return meetings.instruct(id, b.text, b.to);
        }
        case 'invite':
          return meetings.invite(id, WhoSchema.parse(body).agentId);
        case 'remove':
          return meetings.remove(id, WhoSchema.parse(body).agentId);
        case 'share':
          return meetings.share(id, ShareSchema.parse(body).agentId);
        case 'next':
          return meetings.next(id, WhoSchema.parse(body).agentId);
        case 'mode':
          return meetings.mode(
            id,
            z
              .object({ mode: z.enum(MEETING_MODES) })
              .strict()
              .parse(body).mode
          );
        default:
          throw new AgentStoreError(`Unknown meeting action "${req.params.action}"`, 'not_found');
      }
    })
  );

  app.post<{ Params: { action: string } }>(
    '/api/agents/self/meeting/:action',
    handle(async (req: FastifyRequest<{ Params: { action: string } }>) => {
      const me = await self(req);
      const body = req.body ?? {};
      switch (req.params.action) {
        case 'say':
          return brief(await meetings.agentSay(me, SaySchema.parse(body)));
        case 'next':
          return brief(await meetings.agentNext(me, WhoSchema.parse(body).agentId));
        case 'end':
          return brief(await meetings.agentEnd(me, EndSchema.parse(body)));
        case 'share':
          return brief(await meetings.agentShare(me));
        default:
          throw new AgentStoreError(`Unknown meeting action "${req.params.action}"`, 'not_found');
      }
    })
  );
}

/** What an agent's tool call gets back: enough to know it landed, not the whole transcript. */
const brief = (m: { id: string; state: string; round: number }) => ({ meeting: m.id, state: m.state, round: m.round });
