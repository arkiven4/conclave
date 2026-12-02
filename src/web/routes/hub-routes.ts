/**
 * @fileoverview Conclave hub + members routes (BRAINSTORM.md P3 §6).
 *
 * Hub, for the human (refused with the X-Conclave-Parent-Session header):
 * - GET    /api/hub/members            members with presence (never the token hash)
 * - POST   /api/hub/members { name }   new member; the token is in this answer ONLY
 * - DELETE /api/hub/members/:id        revoke (its token stops working at once)
 * - GET    /api/hub/members/:id/jobs   its jobs since this hub started (the Computers page log)
 * - PATCH  /api/hub/members/:id { wakeMac }   Wake-on-LAN MAC list ('' clears)
 * - POST   /api/hub/members/:id/wake  send the magic packet (user click only)
 * Hub, for members (`Authorization: Bearer amm_…`, checked here AND in the auth middleware, which lets
 * only `/api/hub/m/*` through on a member token):
 * - POST   /api/hub/m/hello { clis, cases, estop }      presence; answers the hub's e-stop
 * - GET    /api/hub/m/jobs?wait=ms                       long-poll for jobs (max 30 s)
 * - POST   /api/hub/m/jobs/:id/status { state, reason }  started | refused | ended
 * - POST   /api/hub/m/transcripts { sessionId, text }    pane output of an ended member session (2 MB)
 * - ANY    /api/hub/m/proxy/api/(agents/self|tasks)…     a member session's agent call, run as that agent
 * Member, for the human:
 * - GET/PUT /api/member                                  hub URL, token (write only), allowlist, status, cachedAgents
 * - POST    /api/member/offline-session { agentId, mode, caseName }  start an agent here from its cached snapshot
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AgentStoreError,
  agentsRoot,
  getAgent,
  recordAgentSession,
  writeFileAtomic,
} from '../../agents/agent-store.js';
import { isEstopActive } from '../../agents/estop.js';
import {
  adoptJob,
  createMember,
  getMember,
  jobForSession,
  jobsOfMember,
  listMembers,
  memberOfSession,
  memberOnline,
  notePresence,
  presenceOf,
  reportJob,
  revokeMember,
  setMemberWakeMac,
  takeJobs,
  verifyMemberToken,
  type MemberRecord,
} from '../../agents/hub-members.js';
import { parseMacList, sendWakePackets } from '../../remote-wake.js';
import {
  cachedAgents,
  isForwardedAgentPath,
  memberSessionFor,
  readMemberConfig,
  writeMemberConfig,
  type MemberClient,
} from '../../agents/member-client.js';
import { internalAuthHeaders } from '../delegation-deps.js';
import { agentErrorReply, agentGate } from './agent-routes.js';

const bearer = (req: FastifyRequest) => {
  const a = req.headers.authorization;
  return a?.startsWith('Bearer ') ? a.slice(7).trim() : null;
};

function memberAuth(req: FastifyRequest, reply: FastifyReply): MemberRecord | undefined {
  const m = verifyMemberToken(bearer(req));
  if (!m) void reply.code(401).send({ success: false, error: 'Member token refused', errorCode: 'UNAUTHORIZED' });
  return m;
}

function humanOnly(req: FastifyRequest): void {
  if (req.headers['x-conclave-parent-session']) throw new AgentStoreError('Only the user manages members', 'forbidden');
}

const HelloSchema = z
  .object({
    clis: z.array(z.string().max(24)).max(20).default([]),
    cases: z.array(z.string().max(100)).max(50).default([]),
    estop: z.boolean().default(false),
    version: z.string().max(40).optional(),
  })
  .strict();
const StatusSchema = z
  .object({ state: z.enum(['started', 'refused', 'ended']), reason: z.string().max(500).optional() })
  .strict();
const AdoptSchema = z
  .object({ agentId: z.string().max(64), cli: z.string().max(24), caseName: z.string().max(100).optional() })
  .strict();
const TranscriptSchema = z.object({ sessionId: z.string().max(80), text: z.string().max(2 * 1024 * 1024) }).strict();

export function registerHubRoutes(app: FastifyInstance, member?: MemberClient): void {
  // ── member side: a member session's agent call goes to the hub (registered first: it short-circuits) ──
  app.addHook('preHandler', async (req, reply) => {
    if (!isForwardedAgentPath(req.url)) return;
    const sid = req.headers['x-conclave-parent-session'];
    if (typeof sid !== 'string' || !member || !(await memberSessionFor(sid.trim()))) return;
    const r = await member.forward(sid.trim(), req.method, req.url, req.body);
    if (r) return reply.code(r.status).send(r.json);
  });

  app.get('/api/hub/members', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return {
      success: true,
      data: listMembers().map(({ id, name, createdAt, wakeMac }) => ({
        id,
        name,
        createdAt,
        wakeMac,
        online: memberOnline(id),
        ...(presenceOf(id) ?? {}),
      })),
    };
  });

  app.post('/api/hub/members', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req);
      const { name } = z
        .object({ name: z.string().min(1).max(60) })
        .strict()
        .parse(req.body ?? {});
      const { member: m, token } = createMember(name);
      return { success: true, data: { id: m.id, name: m.name, createdAt: m.createdAt, token } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/hub/members/:id/jobs', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    if (!getMember(req.params.id)) return agentErrorReply(reply, new AgentStoreError('Member not found', 'not_found'));
    return { success: true, data: jobsOfMember(req.params.id) };
  });

  app.patch<{ Params: { id: string } }>('/api/hub/members/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req);
      const { wakeMac } = z
        .object({ wakeMac: z.string().max(200) })
        .strict()
        .parse(req.body ?? {});
      if (wakeMac.trim() && !parseMacList(wakeMac))
        throw new AgentStoreError('Wake address: one or more MACs like aa:bb:cc:dd:ee:ff, comma separated', 'invalid');
      const m = setMemberWakeMac(req.params.id, wakeMac.trim() || undefined);
      return { success: true, data: { id: m.id, wakeMac: m.wakeMac } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Only this explicit click wakes a member (never a timer or a job), same rule as remote hosts.
  app.post<{ Params: { id: string } }>('/api/hub/members/:id/wake', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req);
      const m = getMember(req.params.id);
      if (!m) throw new AgentStoreError('Member not found', 'not_found');
      const macs = m.wakeMac ? parseMacList(m.wakeMac) : null;
      if (!macs) throw new AgentStoreError('Set a wake address for this computer first', 'invalid');
      return { success: true, data: { sent: await sendWakePackets(macs) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/hub/members/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      humanOnly(req);
      if (!revokeMember(req.params.id)) throw new AgentStoreError(`Member ${req.params.id} not found`, 'not_found');
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/hub/m/hello', async (req, reply) => {
    const m = memberAuth(req, reply);
    if (!m) return;
    try {
      notePresence(m.id, HelloSchema.parse(req.body ?? {}));
      return { success: true, data: { memberId: m.id, estop: await isEstopActive() } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Querystring: { wait?: string } }>('/api/hub/m/jobs', async (req, reply) => {
    const m = memberAuth(req, reply);
    if (!m) return;
    notePresence(m.id, {});
    const wait = Math.min(30_000, Math.max(0, Number(req.query.wait) || 0));
    const ac = new AbortController();
    req.raw.once('close', () => ac.abort());
    const jobs = await takeJobs(m.id, wait, ac.signal);
    notePresence(m.id, {});
    return { success: true, data: { jobs, estop: await isEstopActive() } };
  });

  app.post<{ Params: { id: string } }>('/api/hub/m/jobs/:id/status', async (req, reply) => {
    const m = memberAuth(req, reply);
    if (!m) return;
    try {
      const b = StatusSchema.parse(req.body ?? {});
      reportJob(m.id, req.params.id, b.state, b.reason);
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // A session the member started offline (cached snapshot) joins the hub once it is back.
  app.post('/api/hub/m/adopt', async (req, reply) => {
    const m = memberAuth(req, reply);
    if (!m) return;
    try {
      const b = AdoptSchema.parse(req.body ?? {});
      if (await isEstopActive()) throw new AgentStoreError('emergency stop is on', 'refused');
      const agent = await getAgent(b.agentId);
      if (!agent || agent.host !== m.id)
        throw new AgentStoreError(`Agent ${b.agentId} is not hosted on this member`, 'forbidden');
      const job = adoptJob(m.id, { agentId: agent.id, agentName: agent.name, cli: b.cli, caseName: b.caseName });
      await recordAgentSession(job.sessionId, {
        agentId: agent.id,
        startedAt: Date.now(),
        mode: b.cli,
        caseName: b.caseName,
        workingDir: `member:${m.name}`,
      });
      return { success: true, data: { jobId: job.id, sessionId: job.sessionId } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/hub/m/transcripts', { bodyLimit: 3 * 1024 * 1024 }, async (req, reply) => {
    const m = memberAuth(req, reply);
    if (!m) return;
    try {
      const b = TranscriptSchema.parse(req.body ?? {});
      if (memberOfSession(b.sessionId) !== m.id || !jobForSession(b.sessionId))
        throw new AgentStoreError('Not a session of this member', 'forbidden');
      // Conversation content: 0600 like the rest of the agent store, never fed raw to /api/search.
      await writeFileAtomic(`${agentsRoot()}/_transcripts/${b.sessionId}.txt`, b.text);
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.all('/api/hub/m/proxy/*', async (req, reply) => {
    const m = memberAuth(req, reply);
    if (!m) return;
    const sid = req.headers['x-hub-session'];
    const url = req.url.slice('/api/hub/m/proxy'.length);
    const job = typeof sid === 'string' ? jobForSession(sid) : undefined;
    if (!job || memberOfSession(sid as string) !== m.id || job.state === 'refused' || job.state === 'ended')
      return reply
        .code(403)
        .send({ success: false, error: 'Not a live session of this member', errorCode: 'FORBIDDEN' });
    if (!isForwardedAgentPath(url))
      return reply.code(403).send({ success: false, error: 'Only agent calls are forwarded', errorCode: 'FORBIDDEN' });
    notePresence(m.id, {});
    const res = await app.inject({
      method: req.method as 'GET',
      url,
      headers: {
        'content-type': 'application/json',
        'x-conclave-parent-session': sid as string,
        ...internalAuthHeaders(),
      },
      payload: req.method === 'GET' || req.method === 'DELETE' ? undefined : ((req.body ?? {}) as object),
    });
    return reply.code(res.statusCode).type('application/json').send(res.body);
  });

  app.get('/api/member', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const cfg = await readMemberConfig();
      return {
        success: true,
        data: cfg
          ? {
              configured: true,
              hubUrl: cfg.hubUrl,
              clis: cfg.clis,
              cases: cfg.cases,
              hasToken: !!cfg.token,
              status: member?.status(),
              cachedAgents: await cachedAgents(),
            }
          : { configured: false, status: member?.status() },
      };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/member/offline-session', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclave-parent-session'])
        throw new AgentStoreError('Only the user starts these', 'forbidden');
      if (!member) throw new AgentStoreError('Member mode is not running', 'refused');
      const b = z
        .object({ agentId: z.string().max(40), mode: z.string().max(24), caseName: z.string().max(100) })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: { sessionId: await member.startOffline(b) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put('/api/member', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclave-parent-session'])
        throw new AgentStoreError('Only the user sets the hub', 'forbidden');
      const cfg = await writeMemberConfig(req.body);
      void member?.round().catch(() => {});
      return {
        success: true,
        data: cfg ? { configured: true, hubUrl: cfg.hubUrl, clis: cfg.clis, cases: cfg.cases } : { configured: false },
      };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
