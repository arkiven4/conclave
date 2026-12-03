import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { VerifyClientCallbackAsync } from 'ws';
import { z } from 'zod';
import { AgentStoreError } from '../../agents/agent-store.js';
import { MEETING_ID_PATTERN, type Meeting } from '../../agents/meeting-store.js';
import type { Workspace } from '../../agents/workspace-store.js';
import { ApiErrorCode, createErrorResponse } from '../../types/api.js';
import { cameraRenderDocument } from '../meeting-camera-renderer.js';
import { CAMERA_CONTROL_BYTES, CAMERA_VIEWERS, type createMeetingCameras } from '../meeting-cameras.js';
import { isAllowedRequestHost, isAllowedRequestOrigin, type HostPolicy } from '../network-auth-policy.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { humanOnly } from './agent-org-routes.js';

const Params = z.object({ mid: z.string().regex(MEETING_ID_PATTERN) });

export function limitCameraControlPayload(app: FastifyInstance): VerifyClientCallbackAsync {
  return ({ req }, done) => {
    const options = app.websocketServer.options;
    const previous = options.maxPayload;
    // ws copies this limit into the receiver synchronously inside the upgrade callback.
    if (/\/ws\/meetings\/[^/]+\/cameras\/?(?:\?|$)/.test(req.url ?? '')) options.maxPayload = CAMERA_CONTROL_BYTES;
    try {
      done(true);
    } finally {
      options.maxPayload = previous;
    }
  };
}

interface Dependencies {
  cameras: ReturnType<typeof createMeetingCameras>;
  hostPolicy(): HostPolicy;
  meeting(mid: string): Promise<Meeting | undefined>;
  workspace(id: string): Promise<Workspace | undefined>;
  authorize(req: FastifyRequest, reply: FastifyReply): () => Promise<boolean>;
  basePath?: string;
}

export function registerMeetingCameraRoutes(app: FastifyInstance, deps: Dependencies) {
  const admitted = new WeakMap<
    FastifyRequest,
    {
      meeting: Meeting;
      workspace: Workspace;
      authorize: () => Promise<boolean>;
    }
  >();

  async function scope(req: FastifyRequest, reply: FastifyReply) {
    if (!agentGate(req, reply)) return;
    humanOnly(req, 'views meeting cameras');
    const params = Params.safeParse(req.params);
    if (!params.success) throw new AgentStoreError('Meeting not found', 'not_found');
    const meeting = await deps.meeting(params.data.mid);
    const workspace = meeting && (await deps.workspace(meeting.workspace));
    if (!meeting || !workspace) throw new AgentStoreError('Meeting not found', 'not_found');
    return { meeting, workspace };
  }

  app.get('/api/meetings/:mid/camera-render', async (req, reply) => {
    try {
      if (!(await scope(req, reply))) return reply;
      return reply
        .type('text/html')
        .header('Cache-Control', 'no-store')
        .send(cameraRenderDocument(deps.basePath ?? ''));
    } catch (error) {
      return agentErrorReply(reply, error);
    }
  });

  app.route({
    method: 'GET',
    url: '/ws/meetings/:mid/cameras',
    preHandler(req, reply, done) {
      const policy = deps.hostPolicy();
      if (!isAllowedRequestHost(req.headers.host, policy) || !isAllowedRequestOrigin(req.headers.origin, policy)) {
        reply.code(403).send(createErrorResponse(ApiErrorCode.FORBIDDEN, 'Camera Host or Origin is forbidden'));
        return;
      }
      void scope(req, reply)
        .then((result) => {
          if (!result) return;
          if (deps.cameras.size >= CAMERA_VIEWERS) {
            reply
              .code(429)
              .header('Retry-After', '1')
              .send(createErrorResponse(ApiErrorCode.RATE_LIMITED, 'Camera viewer limit reached'));
            return;
          }
          admitted.set(req, { ...result, authorize: deps.authorize(req, reply) });
          done();
        })
        .catch((error: unknown) => {
          try {
            reply.send(agentErrorReply(reply, error));
          } catch (unexpected) {
            done(unexpected as Error);
          }
        });
    },
    handler(_req, reply) {
      return reply.code(426).send(createErrorResponse(ApiErrorCode.INVALID_INPUT, 'WebSocket upgrade required'));
    },
    wsHandler(socket, req) {
      const admission = admitted.get(req);
      if (!admission) return socket.close(1008, 'Camera access denied');
      admitted.delete(req);
      deps.cameras.connect(socket, admission.meeting, admission.workspace, admission.authorize);
    },
  });

  app.addHook('preClose', () => deps.cameras.close());
}
