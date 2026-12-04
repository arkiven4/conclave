/**
 * @fileoverview Support agent routes (BRAINSTORM W, `src/agents/support.ts`). Admin only in multi-user
 * mode, like every agent route (`agentGate`), and for the user only: a call from inside an agent
 * session (`X-Conclave-Parent-Session`) is refused, so no agent can ask Support for a change or apply one.
 *
 * - GET  /api/support                  { available, reason?, tickets }
 * - POST /api/support                  { text } start a request
 * - POST /api/support/:id/message      { text } more instructions to its agent
 * - POST /api/support/:id/check        commit + run the checks (poll GET for the result)
 * - GET  /api/support/:id/diff         { diff } the change
 * - POST /api/support/:id/apply | undo | discard
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentStoreError } from '../../agents/agent-store.js';
import type { SupportService } from '../../agents/support.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { humanOnly } from './agent-org-routes.js';

const TextSchema = z.object({ text: z.string().trim().min(1).max(8000) }).strict();
const CreateSchema = z
  .object({
    text: z.string().trim().min(1).max(8000),
    mode: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
      .optional(),
    model: z.string().trim().max(100).optional(),
    agentName: z.string().trim().max(80).optional(),
  })
  .strict();

export function registerSupportRoutes(app: FastifyInstance, support: SupportService | null, reason: string): void {
  type P = { Params: { id: string; action?: string } };
  const handle =
    <R extends FastifyRequest>(fn: (req: R) => Promise<unknown>) =>
    async (req: R, reply: FastifyReply) => {
      if (!agentGate(req, reply)) return;
      try {
        humanOnly(req, 'talks to Support');
        if (!support) throw new AgentStoreError(reason, 'refused');
        return { success: true, data: await fn(req) };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    };

  app.get('/api/support', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return {
      success: true,
      data: support ? { available: true, tickets: await support.list() } : { available: false, reason, tickets: [] },
    };
  });
  app.post(
    '/api/support',
    handle((req) => {
      const body = CreateSchema.parse(req.body);
      return support!.create(body.text, { mode: body.mode, model: body.model, agentName: body.agentName });
    })
  );
  app.post(
    '/api/support/:id/message',
    handle<FastifyRequest<P>>((req) => support!.message(req.params.id, TextSchema.parse(req.body).text))
  );
  app.get(
    '/api/support/:id/diff',
    handle<FastifyRequest<P>>(async (req) => ({ diff: await support!.diff(req.params.id) }))
  );
  app.post(
    '/api/support/:id/:action',
    handle<FastifyRequest<P>>((req) => {
      const id = req.params.id;
      switch (req.params.action) {
        case 'check':
          return support!.check(id);
        case 'apply':
          return support!.apply(id);
        case 'undo':
          return support!.undo(id);
        case 'discard':
          return support!.discard(id);
        default:
          throw new AgentStoreError('Unknown action', 'not_found');
      }
    })
  );
}
