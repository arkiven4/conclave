/**
 * Multi-user logins for non-browser callers: agent panes (HMAC of the session id, signed in as the
 * session's owner) and this process's own inject calls. A token that fails is a 401.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import { readFile, rm, stat } from 'node:fs/promises';
import { registerAuthMiddleware, setSessionLookup } from '../src/web/middleware/auth.js';
import {
  agentTokenFile,
  agentTokenFor,
  internalHeader,
  readAgentToken,
  verifyAgentToken,
} from '../src/web/conclave-auth.js';
import { createUser, invalidateUsersCache, updateUser } from '../src/user-store.js';
import { dataPath } from '../src/config/instance.js';
import { getAuthUser } from '../src/web/route-helpers.js';

const SID = 'sess-1234-abcd';
let app: FastifyInstance;
let saved: string | undefined;

beforeEach(async () => {
  saved = process.env.CONCLAVE_MULTIUSER;
  process.env.CONCLAVE_MULTIUSER = '1';
  await rm(dataPath('users.json'), { force: true });
  invalidateUsersCache();
  await createUser({ username: 'boss', role: 'admin', password: 'long-enough-1' });
  await createUser({ username: 'ana', role: 'user', password: 'long-enough-2' });
  setSessionLookup((id) => (id === SID ? { owner: 'ana' } : id === 'sess-noowner-1' ? {} : undefined));
  app = Fastify({ logger: false });
  await app.register(fastifyCookie);
  registerAuthMiddleware(app, false);
  app.get('/api/whoami', async (req) => getAuthUser(req));
  await app.ready();
});

afterEach(async () => {
  await app.close();
  setSessionLookup(() => undefined);
  if (saved === undefined) delete process.env.CONCLAVE_MULTIUSER;
  else process.env.CONCLAVE_MULTIUSER = saved;
  await rm(dataPath('users.json'), { force: true });
  invalidateUsersCache();
});

const asAgent = (sid: string, token: string) =>
  app.inject({ url: '/api/whoami', headers: { 'x-conclave-parent-session': sid, 'x-conclave-agent-token': token } });

describe('agent token', () => {
  it('signs the pane in as its session owner', async () => {
    const r = await asAgent(SID, agentTokenFor(SID));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ username: 'ana', role: 'user' });
  });

  it('a session with no owner acts as the first admin', async () => {
    const r = await asAgent('sess-noowner-1', agentTokenFor('sess-noowner-1'));
    expect(r.json()).toMatchObject({ username: 'boss', role: 'admin' });
  });

  it('refuses a wrong token, another session, a gone session and a disabled owner', async () => {
    expect((await asAgent(SID, 'f'.repeat(64))).statusCode).toBe(401);
    expect((await asAgent(SID, agentTokenFor('sess-other-99'))).statusCode).toBe(401);
    expect((await asAgent('sess-gone-0001', agentTokenFor('sess-gone-0001'))).statusCode).toBe(401);
    await updateUser('ana', { disabled: true });
    invalidateUsersCache();
    expect((await asAgent(SID, agentTokenFor(SID))).statusCode).toBe(401);
  });

  it('writes a private token file the client reads back', async () => {
    const file = agentTokenFile(SID);
    expect((await stat(file)).mode & 0o077).toBe(0);
    expect((await stat(dataPath('agent-key'))).mode & 0o077).toBe(0);
    const token = readAgentToken({ CONCLAVE_AGENT_TOKEN_FILE: file });
    expect(token).toBe((await readFile(file, 'utf8')).trim());
    expect(verifyAgentToken(SID, token)).toBe(true);
    expect(verifyAgentToken('short', agentTokenFor('short'))).toBe(false);
    expect(readAgentToken({})).toBeUndefined();
  });
});

describe('internal calls', () => {
  it('this process signs its own calls as the first admin; a guessed value does not', async () => {
    const ok = await app.inject({ url: '/api/whoami', headers: internalHeader() });
    expect(ok.json()).toMatchObject({ username: 'boss', role: 'admin' });
    const bad = await app.inject({ url: '/api/whoami', headers: { 'x-conclave-internal': 'a'.repeat(64) } });
    expect(bad.statusCode).toBe(401);
  });
});
