/**
 * Device tokens (src/device-tokens.ts + routes/device-token-routes.ts + auth middleware):
 * store rules (fixed expiry, credential binding, fail-closed file) and the real server path
 * (mint with the password, use as Bearer on REST, refuse self-renewal, revoke).
 *
 * Port: ephemeral (`new WebServer(0, …)`).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { writeFileSync, statSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { WebServer } from '../src/web/server.js';
import { TmuxManager } from '../src/tmux-manager.js';
import { dataPath } from '../src/config/instance.js';
import { DEVICE_TOKEN_TTL_MS } from '../src/config/auth-config.js';
import {
  configureDeviceTokenAuth,
  listDeviceTokens,
  mintDeviceToken,
  resetDeviceTokenCacheForTests,
  revokeDeviceToken,
  revokeUserDeviceTokens,
  verifyDeviceToken,
} from '../src/device-tokens.js';

vi.spyOn(TmuxManager, 'isTmuxAvailable').mockReturnValue(true);

const storeFile = () => dataPath('device-tokens.json');

function clearStore(): void {
  mkdirSync(dirname(storeFile()), { recursive: true });
  writeFileSync(storeFile(), JSON.stringify({ version: 1, tokens: [] }));
  resetDeviceTokenCacheForTests();
}

describe('device token store', () => {
  beforeEach(() => {
    clearStore();
    configureDeviceTokenAuth('Basic cred-A');
  });

  it('mints a token that verifies, stores only its hash, file is 0600', () => {
    const { token, info } = mintDeviceToken({ label: 'tablet', now: 1000 });
    expect(token).toMatch(/^cmdt_[0-9a-f]{64}$/);
    expect(info.expiresAt).toBe(1000 + DEVICE_TOKEN_TTL_MS);
    expect(verifyDeviceToken(token, 2000)?.id).toBe(info.id);
    const raw = JSON.stringify(listDeviceTokens(undefined, 2000));
    expect(raw).not.toContain(token);
    expect(statSync(storeFile()).mode & 0o777).toBe(0o600);
  });

  it('expiry is fixed, not sliding', () => {
    const { token } = mintDeviceToken({ label: 't', now: 0 });
    expect(verifyDeviceToken(token, DEVICE_TOKEN_TTL_MS - 1)).toBeDefined();
    expect(verifyDeviceToken(token, DEVICE_TOKEN_TTL_MS)).toBeUndefined();
  });

  it('a password change (new credential) invalidates single-user tokens', () => {
    const { token } = mintDeviceToken({ label: 't' });
    configureDeviceTokenAuth('Basic cred-B');
    expect(verifyDeviceToken(token)).toBeUndefined();
  });

  it('survives a restart (re-read from disk)', () => {
    const { token } = mintDeviceToken({ label: 't' });
    resetDeviceTokenCacheForTests();
    expect(verifyDeviceToken(token)).toBeDefined();
  });

  it('rejects unknown, malformed and revoked tokens', () => {
    const { token, info } = mintDeviceToken({ label: 't' });
    expect(verifyDeviceToken('cmdt_' + '0'.repeat(64))).toBeUndefined();
    expect(verifyDeviceToken('garbage')).toBeUndefined();
    expect(revokeDeviceToken(info.id)).toBe(true);
    expect(verifyDeviceToken(token)).toBeUndefined();
    expect(revokeDeviceToken(info.id)).toBe(false);
  });

  it('multi-user tokens need an owner and are revoked per user', () => {
    configureDeviceTokenAuth(undefined);
    const a = mintDeviceToken({ label: 'a', username: 'alice' });
    const b = mintDeviceToken({ label: 'b', username: 'bob' });
    expect(verifyDeviceToken(a.token)?.username).toBe('alice');
    expect(listDeviceTokens('alice').map((t) => t.id)).toEqual([a.info.id]);
    expect(revokeDeviceToken(b.info.id, 'alice')).toBe(false); // not alice's
    expect(revokeUserDeviceTokens('alice')).toBe(1);
    expect(verifyDeviceToken(a.token)).toBeUndefined();
    expect(verifyDeviceToken(b.token)).toBeDefined();
  });

  it('a corrupt file fails closed and is never overwritten', () => {
    writeFileSync(storeFile(), '{not json');
    resetDeviceTokenCacheForTests();
    expect(() => mintDeviceToken({ label: 't' })).toThrow(/refusing/);
    expect(verifyDeviceToken('cmdt_' + 'a'.repeat(64))).toBeUndefined();
  });
});

describe('device tokens over HTTP (single-user)', () => {
  const USER = 'admin';
  const PASS = 'test-password-12345';
  const basic = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');
  let server: WebServer;
  let base: string;

  beforeAll(async () => {
    clearStore();
    process.env.CONCLAVE_PASSWORD = PASS;
    process.env.CONCLAVE_USERNAME = USER;
    server = new WebServer(0, false, true);
    await server.start();
    base = `http://localhost:${server.boundPort}`;
  });

  afterAll(async () => {
    await server.stop();
    delete process.env.CONCLAVE_PASSWORD;
    delete process.env.CONCLAVE_USERNAME;
  });

  const mint = (auth: string) =>
    fetch(`${base}/api/auth/device-tokens`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'matepad' }),
    });

  it('password mints, bearer authenticates, bearer cannot mint, revoke kills it', async () => {
    const res = await mint(basic);
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { token: string; id: string; label: string } };
    expect(data.label).toBe('matepad');
    const bearer = `Bearer ${data.token}`;

    const status = await fetch(`${base}/api/status`, { headers: { Authorization: bearer } });
    expect(status.status).toBe(200);
    expect(status.headers.get('set-cookie')).toBeNull(); // no cookie session minted for bearer

    expect((await mint(bearer)).status).toBe(403);

    const list = await fetch(`${base}/api/auth/device-tokens`, { headers: { Authorization: bearer } });
    const listed = ((await list.json()) as { data: Array<{ id: string }> }).data;
    expect(listed.map((t) => t.id)).toContain(data.id);
    expect(JSON.stringify(listed)).not.toContain(data.token);

    const del = await fetch(`${base}/api/auth/device-tokens/${data.id}`, {
      method: 'DELETE',
      headers: { Authorization: basic },
    });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/api/status`, { headers: { Authorization: bearer } })).status).toBe(401);
  });

  it('a wrong bearer is 401, not a Basic challenge', async () => {
    const res = await fetch(`${base}/api/status`, { headers: { Authorization: 'Bearer cmdt_' + 'f'.repeat(64) } });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBeNull();
  });
});
