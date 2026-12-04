/** Phase 2: RBAC viewer role, per-user spend caps, audit export, OIDC SSO, S3 encryption, and PA brief. */
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { agentsRoot, createAgent } from '../src/agents/agent-store.js';
import { readChannel } from '../src/agents/chat-store.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import { createTask } from '../src/agents/task-store.js';
import { createWorkspace } from '../src/agents/workspace-store.js';
import { dataPath } from '../src/config/instance.js';
import { clearLicenseKey, saveLicenseKey, signLicenseKey } from '../src/config/license.js';
import { decryptBackupPayload, encryptBackupPayload, signS3Request } from '../src/config-backup-s3.js';
import { runPaBrief } from '../src/cron/pa-brief.js';
import { createUser, invalidateUsersCache, updateUser } from '../src/user-store.js';
import { appendAdminAudit } from '../src/web/admin-audit.js';
import { registerAuthMiddleware } from '../src/web/middleware/auth.js';
import { registerAdminRoutes } from '../src/web/routes/admin-routes.js';
import { registerConfigBackupRoutes } from '../src/web/routes/config-backup-routes.js';
import { registerSessionRoutes } from '../src/web/routes/session-routes.js';
import { registerSsoRoutes, sanitizeSsoUsername } from '../src/web/routes/sso-routes.js';
import { createRouteTestHarness } from './routes/_route-test-utils.js';

describe('Phase 2 team & Pro features', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const savedEnv = {
    multi: process.env.CONCLAVE_MULTIUSER,
    pub: process.env.CONCLAVE_LICENSE_PUBLIC_KEY,
    enforce: process.env.CONCLAVE_LICENSE_ENFORCE,
    ssoId: process.env.CONCLAVE_SSO_CLIENT_ID,
    ssoAuth: process.env.CONCLAVE_SSO_AUTH_URL,
    ssoToken: process.env.CONCLAVE_SSO_TOKEN_URL,
  };

  beforeEach(async () => {
    delete process.env.CONCLAVE_MULTIUSER;
    delete process.env.CONCLAVE_LICENSE_ENFORCE;
    delete process.env.CONCLAVE_SSO_CLIENT_ID;
    delete process.env.CONCLAVE_SSO_AUTH_URL;
    delete process.env.CONCLAVE_SSO_TOKEN_URL;
    process.env.CONCLAVE_LICENSE_PUBLIC_KEY = publicKey;
    invalidateUsersCache();
    await fs.rm(dataPath('users.json'), { force: true });
    await fs.rm(dataPath('admin-audit.jsonl'), { force: true });
    await clearLicenseKey();
    await fs.rm(agentsRoot(), { recursive: true, force: true });
    resetConclaveDbForTests();
  });

  afterEach(async () => {
    await clearLicenseKey();
    for (const [k, v] of Object.entries({
      CONCLAVE_MULTIUSER: savedEnv.multi,
      CONCLAVE_LICENSE_PUBLIC_KEY: savedEnv.pub,
      CONCLAVE_LICENSE_ENFORCE: savedEnv.enforce,
      CONCLAVE_SSO_CLIENT_ID: savedEnv.ssoId,
      CONCLAVE_SSO_AUTH_URL: savedEnv.ssoAuth,
      CONCLAVE_SSO_TOKEN_URL: savedEnv.ssoToken,
    })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('enforces viewer role as read-only in multi-user auth middleware', async () => {
    process.env.CONCLAVE_MULTIUSER = '1';
    await createUser({ username: 'admin', role: 'admin', password: 'password123' });
    await createUser({ username: 'looker', role: 'viewer', password: 'password123' });

    const app = Fastify({ logger: false });
    await app.register(fastifyCookie);
    registerAuthMiddleware(app, { password: '' });
    app.get('/api/ping', async (req) => ({ ok: true, role: req.authUser?.role }));
    app.post('/api/mutate', async () => ({ ok: true }));
    app.post('/api/auth/logout', async () => ({ ok: true }));
    await app.ready();

    try {
      const auth = 'Basic ' + Buffer.from('looker:password123').toString('base64');
      const getRes = await app.inject({ method: 'GET', url: '/api/ping', headers: { authorization: auth } });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json().role).toBe('viewer');

      const postRes = await app.inject({ method: 'POST', url: '/api/mutate', headers: { authorization: auth } });
      expect(postRes.statusCode).toBe(403);
      expect(postRes.json().error).toMatch(/read-only/i);

      const logoutRes = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: auth } });
      expect(logoutRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('persists monthlySpendCapUsd and blocks new sessions when cap is reached', async () => {
    process.env.CONCLAVE_MULTIUSER = '1';
    await createUser({ username: 'alice', role: 'user', password: 'password123', monthlySpendCapUsd: 5 });
    const updated = await updateUser('alice', { monthlySpendCapUsd: 2.5 });
    expect(updated.monthlySpendCapUsd).toBe(2.5);

    const { app, ctx } = await createRouteTestHarness(registerSessionRoutes, {
      authUser: { username: 'alice', role: 'user' },
    });
    ctx.sessions.set('s-1', { owner: 'alice', totalCost: 3.0 } as never);
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        payload: { workingDir: process.cwd(), mode: 'claude' },
      });
      expect(res.json().success).toBe(false);
      expect(res.json().error).toMatch(/Monthly spend cap/i);
    } finally {
      await app.close();
    }
  });

  it('gates and exports admin audit logs in JSON and JSONL', async () => {
    process.env.CONCLAVE_MULTIUSER = '1';
    process.env.CONCLAVE_LICENSE_ENFORCE = '1';
    await appendAdminAudit({ admin: 'admin', action: 'user.create', target: 'bob' });

    const { app } = await createRouteTestHarness(registerAdminRoutes, {
      authUser: { username: 'admin', role: 'admin' },
    });
    try {
      const denied = await app.inject({ method: 'GET', url: '/api/admin/audit' });
      expect(denied.statusCode).toBe(403);

      const key = signLicenseKey({ tier: 'pro', maxUsers: 25, features: ['audit-export'] }, privateKey);
      await saveLicenseKey(key);

      const jsonRes = await app.inject({ method: 'GET', url: '/api/admin/audit' });
      expect(jsonRes.statusCode).toBe(200);
      expect(jsonRes.json().data).toHaveLength(1);
      expect(jsonRes.json().data[0].action).toBe('user.create');

      const ndjsonRes = await app.inject({ method: 'GET', url: '/api/admin/audit?format=jsonl' });
      expect(ndjsonRes.statusCode).toBe(200);
      expect(ndjsonRes.body).toContain('"action":"user.create"');
    } finally {
      await app.close();
    }
  });

  it('exposes SSO status, PKCE login redirect, and sanitizes OIDC claims', async () => {
    process.env.CONCLAVE_SSO_CLIENT_ID = 'client-123';
    process.env.CONCLAVE_SSO_AUTH_URL = 'https://idp.example.com/authorize';
    process.env.CONCLAVE_SSO_TOKEN_URL = 'https://idp.example.com/token';

    expect(sanitizeSsoUsername({ email: 'Jane.Doe@acme.com' })).toBe('jane-doe');

    const { app } = await createRouteTestHarness(registerSsoRoutes);
    try {
      const st = await app.inject({ method: 'GET', url: '/api/auth/sso/status' });
      expect(st.statusCode).toBe(200);
      expect(st.json().data.enabled).toBe(true);

      const login = await app.inject({ method: 'GET', url: '/api/auth/sso/login' });
      expect(login.statusCode).toBe(302);
      expect(login.headers.location).toContain('https://idp.example.com/authorize');
      expect(login.headers.location).toContain('code_challenge_method=S256');
    } finally {
      await app.close();
    }
  });

  it('encrypts/decrypts S3 backup payloads, signs SigV4 requests, and enforces Pro gate', async () => {
    const secret = 'super-secret-passphrase';
    const raw = Buffer.from(JSON.stringify({ hello: 'conclave' }), 'utf8');
    const enc = encryptBackupPayload(raw, secret);
    expect(enc.subarray(0, 5).toString('ascii')).toBe('CCBK1');
    expect(decryptBackupPayload(enc, secret).toString('utf8')).toBe(raw.toString('utf8'));

    const headers = signS3Request({
      method: 'PUT',
      url: new URL('https://example.r2.cloudflarestorage.com/my-bucket/test.ccbk'),
      region: 'auto',
      accessKey: 'AKIAEXAMPLE',
      secretKey: 'SECRETEXAMPLE',
      body: enc,
      now: new Date('2026-12-04T00:00:00Z'),
    });
    expect(headers.Authorization).toContain('AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261204/auto/s3/aws4_request');

    process.env.CONCLAVE_LICENSE_ENFORCE = '1';
    const { app } = await createRouteTestHarness(registerConfigBackupRoutes);
    try {
      const res = await app.inject({ method: 'POST', url: '/api/config-backups/s3/upload' });
      expect(res.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('posts a scheduled PA brief into workspace #general', async () => {
    await createAgent({ id: 'pa', name: 'PA', role: 'assistant' });
    await createAgent({ id: 'coder', name: 'Coder' });
    const ws = await createWorkspace({ name: 'Alpha', caseName: 'alpha', agents: ['coder'] });
    await createTask({ from: 'human', to: 'coder', title: 'Ship Phase 2', brief: 'Finish it', caseName: 'alpha' });

    const briefs = await runPaBrief({ workspaceId: ws.id, now: 123456 });
    expect(briefs).toHaveLength(1);
    expect(briefs[0].openTasks).toBe(1);

    const { messages } = await readChannel(ws.id, 'general');
    expect(messages).toHaveLength(1);
    expect(messages[0].text).toContain('Daily PA Brief — Alpha');
    expect(messages[0].text).toContain('Ship Phase 2');
  });
});
