/**
 * Conclave first run: the setup code gates the one-time admin, and only the shell and the two
 * first-run endpoints answer without a login (keyed on the matched route, never the raw URL).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import { registerAuthMiddleware } from '../src/web/middleware/auth.js';
import {
  claimAdmin,
  prepareFirstRun,
  setSetupCodeAnnouncer,
  SETUP_CODE_MAX_FAILURES,
} from '../src/web/conclave-setup.js';
import { createUser, invalidateUsersCache, readUsers } from '../src/user-store.js';
import { rm } from 'node:fs/promises';
import { dataPath } from '../src/config/instance.js';

let printed: string[] = [];
let savedMulti: string | undefined;

beforeEach(async () => {
  savedMulti = process.env.CONCLAVE_MULTIUSER;
  process.env.CONCLAVE_MULTIUSER = '1';
  await rm(dataPath('users.json'), { force: true });
  invalidateUsersCache();
  printed = [];
  setSetupCodeAnnouncer((c) => printed.push(c));
});

afterEach(async () => {
  if (savedMulti === undefined) delete process.env.CONCLAVE_MULTIUSER;
  else process.env.CONCLAVE_MULTIUSER = savedMulti;
  await rm(dataPath('users.json'), { force: true });
  invalidateUsersCache();
});

describe('claimAdmin', () => {
  it('needs the printed code, creates the admin once, then refuses', async () => {
    expect(await prepareFirstRun()).toBe(true);
    const code = printed.at(-1)!;
    expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);

    const bad = await claimAdmin({ code: 'AAAAA-AAAAA', username: 'boss', password: 'long-enough-1' });
    expect(bad).toMatchObject({ ok: false, reason: 'bad-code' });

    const short = await claimAdmin({ code, username: 'boss', password: 'short' });
    expect(short).toMatchObject({ ok: false, reason: 'invalid' });

    const ok = await claimAdmin({ code: code.toLowerCase(), username: 'Boss', password: 'long-enough-1' });
    expect(ok).toEqual({ ok: true, username: 'boss' });
    invalidateUsersCache();
    expect((await readUsers(true)).map((u) => [u.username, u.role])).toEqual([['boss', 'admin']]);

    const again = await claimAdmin({ code, username: 'other', password: 'long-enough-1' });
    expect(again).toMatchObject({ ok: false, reason: 'exists' });
  });

  it('burns the code after too many wrong tries', async () => {
    await prepareFirstRun();
    const first = printed.at(-1)!;
    for (let i = 0; i < SETUP_CODE_MAX_FAILURES; i++) {
      await claimAdmin({ code: 'WRONG-WRONG', username: 'boss', password: 'long-enough-1' });
    }
    const second = printed.at(-1)!;
    expect(second).not.toBe(first);
    expect(await claimAdmin({ code: first, username: 'boss', password: 'long-enough-1' })).toMatchObject({
      reason: 'bad-code',
    });
    expect(await claimAdmin({ code: second, username: 'boss', password: 'long-enough-1' })).toMatchObject({
      ok: true,
    });
  });

  it('runs one claim at a time', async () => {
    await prepareFirstRun();
    const code = printed.at(-1)!;
    const [a, b] = await Promise.all([
      claimAdmin({ code, username: 'one', password: 'long-enough-1' }),
      claimAdmin({ code, username: 'two', password: 'long-enough-1' }),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    invalidateUsersCache();
    expect(await readUsers(true)).toHaveLength(1);
  });

  it('issues no code once a user exists', async () => {
    await createUser({ username: 'boss', role: 'admin', password: 'long-enough-1' });
    invalidateUsersCache();
    expect(await prepareFirstRun()).toBe(false);
    expect(printed).toEqual([]);
  });
});

describe('Conclave public routes in multi-user mode', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify({ logger: false });
    await app.register(fastifyCookie);
    registerAuthMiddleware(app, false);
    for (const p of ['/', '/login', '/home', '/w/*', '/api/conclave/state']) {
      app.get(p, async () => 'ok');
    }
    app.get('/api/sessions', async () => 'secret');
    app.post('/api/conclave/setup-admin', async () => 'ok');
    await app.ready();
  });
  afterEach(async () => app.close());

  it('serves the shell and first-run endpoints without a login', async () => {
    for (const url of ['/', '/login', '/home', '/w/payments', '/api/conclave/state']) {
      expect((await app.inject({ url })).statusCode, url).toBe(200);
    }
    expect((await app.inject({ method: 'POST', url: '/api/conclave/setup-admin' })).statusCode).toBe(200);
  });

  it('keeps everything else behind the login, and the login form gets no browser dialog', async () => {
    const plain = await app.inject({ url: '/api/sessions' });
    expect(plain.statusCode).toBe(401);
    expect(plain.headers['www-authenticate']).toBeDefined();
    const form = await app.inject({ url: '/api/sessions', headers: { 'x-conclave-login': '1' } });
    expect(form.statusCode).toBe(401);
    expect(form.headers['www-authenticate']).toBeUndefined();
  });

  it('does not let a dot-segment path ride the /w/* exemption', async () => {
    for (const url of ['/w/../api/sessions', '/w/%2e%2e/api/sessions', '/w/..%2fapi/sessions']) {
      expect((await app.inject({ url })).body, url).not.toBe('secret');
    }
  });
});
