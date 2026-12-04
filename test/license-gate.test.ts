/** Phase 2 Pro License Gate: offline Ed25519 verification, maxUsers gating, and /api/license routes. */
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { dataPath } from '../src/config/instance.js';
import {
  clearLicenseKey,
  getLicenseStatus,
  hasProFeature,
  saveLicenseKey,
  signLicenseKey,
  verifyLicenseKey,
} from '../src/config/license.js';
import { maxUsers } from '../src/config/multiuser.js';
import { registerSystemRoutes } from '../src/web/routes/system-routes.js';
import { createRouteTestHarness } from './routes/_route-test-utils.js';

describe('Pro license gate', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const savedEnv = {
    pub: process.env.CONCLAVE_LICENSE_PUBLIC_KEY,
    key: process.env.CONCLAVE_PRO_LICENSE,
    enforce: process.env.CONCLAVE_LICENSE_ENFORCE,
    maxUsers: process.env.CONCLAVE_MAX_USERS,
  };

  beforeEach(async () => {
    process.env.CONCLAVE_LICENSE_PUBLIC_KEY = publicKey;
    delete process.env.CONCLAVE_PRO_LICENSE;
    delete process.env.CONCLAVE_LICENSE_ENFORCE;
    delete process.env.CONCLAVE_MAX_USERS;
    await clearLicenseKey();
  });

  afterEach(async () => {
    await clearLicenseKey();
    for (const [k, v] of Object.entries({
      CONCLAVE_LICENSE_PUBLIC_KEY: savedEnv.pub,
      CONCLAVE_PRO_LICENSE: savedEnv.key,
      CONCLAVE_LICENSE_ENFORCE: savedEnv.enforce,
      CONCLAVE_MAX_USERS: savedEnv.maxUsers,
    })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('signs and verifies Ed25519 Pro licenses and rejects tampered or expired keys', () => {
    const key = signLicenseKey(
      { tier: 'pro', maxUsers: 10, features: ['multiuser', 'sso'], issuedTo: 'acme@example.com' },
      privateKey
    );
    const ok = verifyLicenseKey(key, publicKey);
    expect(ok.active).toBe(true);
    expect(ok.tier).toBe('pro');
    expect(ok.maxUsers).toBe(10);
    expect(ok.features).toEqual(['multiuser', 'sso']);

    const tampered = `${key.slice(0, -4)}AAAA`;
    expect(verifyLicenseKey(tampered, publicKey).active).toBe(false);

    const expired = signLicenseKey(
      { tier: 'pro', maxUsers: 10, features: ['*'], expiresAt: Date.now() - 10_000 },
      privateKey
    );
    const expRes = verifyLicenseKey(expired, publicKey);
    expect(expRes.active).toBe(false);
    expect(expRes.error).toMatch(/expired/i);
  });

  it('gates maxUsers when CONCLAVE_LICENSE_ENFORCE=1 and unlocks with valid license', async () => {
    process.env.CONCLAVE_LICENSE_ENFORCE = '1';
    expect(maxUsers()).toBe(1);
    expect(hasProFeature('sso')).toBe(false);

    const key = signLicenseKey({ tier: 'team', maxUsers: 50, features: ['multiuser', 'sso'] }, privateKey);
    await saveLicenseKey(key);

    expect(getLicenseStatus().active).toBe(true);
    expect(maxUsers()).toBe(50);
    expect(hasProFeature('sso')).toBe(true);
    expect(hasProFeature('s3-backup')).toBe(false);

    const raw = await fs.readFile(dataPath('license.json'), 'utf8');
    expect(JSON.parse(raw).key).toBe(key);
  });

  it('exposes GET/PUT/DELETE /api/license routes', async () => {
    process.env.CONCLAVE_LICENSE_ENFORCE = '1';
    const { app } = await createRouteTestHarness(registerSystemRoutes);
    try {
      const r1 = await app.inject({ method: 'GET', url: '/api/license' });
      expect(r1.statusCode).toBe(200);
      expect(r1.json().data.tier).toBe('free');
      expect(r1.json().data.effectiveMaxUsers).toBe(1);

      const bad = await app.inject({ method: 'PUT', url: '/api/license', payload: { key: 'bad-key' } });
      expect(bad.statusCode).toBe(400);

      const key = signLicenseKey({ tier: 'pro', maxUsers: 15, features: ['*'] }, privateKey);
      const good = await app.inject({ method: 'PUT', url: '/api/license', payload: { key } });
      expect(good.statusCode).toBe(200);
      expect(good.json().data.active).toBe(true);
      expect(good.json().data.effectiveMaxUsers).toBe(15);

      const del = await app.inject({ method: 'DELETE', url: '/api/license' });
      expect(del.statusCode).toBe(200);
      expect(del.json().data.active).toBe(false);
      expect(del.json().data.effectiveMaxUsers).toBe(1);
    } finally {
      await app.close();
    }
  });
});
