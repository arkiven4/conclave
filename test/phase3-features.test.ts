/** Phase 3: Mobile Push Relay & Zero-VPN TLS Relay Tunnel tests. */
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import Fastify from 'fastify';
import { WebSocketServer } from 'ws';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { dataPath } from '../src/config/instance.js';
import { clearLicenseKey, saveLicenseKey, signLicenseKey } from '../src/config/license.js';
import { RelayTunnelClient } from '../src/hub/relay-tunnel.js';
import { listMobilePushTokens, registerMobilePushToken, sendMobilePushRelay } from '../src/push-relay.js';
import { registerPushRoutes } from '../src/web/routes/push-routes.js';
import { registerSystemRoutes } from '../src/web/routes/system-routes.js';
import { createRouteTestHarness } from './routes/_route-test-utils.js';

describe('Phase 3 Android Pro backend features', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const savedEnv = {
    pub: process.env.CONCLAVE_LICENSE_PUBLIC_KEY,
    enforce: process.env.CONCLAVE_LICENSE_ENFORCE,
    relayUrl: process.env.CONCLAVE_RELAY_URL,
    relayToken: process.env.CONCLAVE_RELAY_TOKEN,
    pushRelayUrl: process.env.CONCLAVE_PUSH_RELAY_URL,
  };

  beforeEach(async () => {
    process.env.CONCLAVE_LICENSE_PUBLIC_KEY = publicKey;
    delete process.env.CONCLAVE_LICENSE_ENFORCE;
    delete process.env.CONCLAVE_RELAY_URL;
    delete process.env.CONCLAVE_RELAY_TOKEN;
    delete process.env.CONCLAVE_PUSH_RELAY_URL;
    await clearLicenseKey();
    await fs.rm(dataPath('mobile-push-tokens.json'), { force: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await clearLicenseKey();
    await fs.rm(dataPath('mobile-push-tokens.json'), { force: true });
    for (const [k, v] of Object.entries({
      CONCLAVE_LICENSE_PUBLIC_KEY: savedEnv.pub,
      CONCLAVE_LICENSE_ENFORCE: savedEnv.enforce,
      CONCLAVE_RELAY_URL: savedEnv.relayUrl,
      CONCLAVE_RELAY_TOKEN: savedEnv.relayToken,
      CONCLAVE_PUSH_RELAY_URL: savedEnv.pushRelayUrl,
    })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('registers, lists, and deletes mobile push tokens with Pro gate', async () => {
    process.env.CONCLAVE_LICENSE_ENFORCE = '1';
    const { app } = await createRouteTestHarness(registerPushRoutes);
    try {
      const denied = await app.inject({
        method: 'POST',
        url: '/api/push/mobile/register',
        payload: { token: 'fcm-token-123456', platform: 'android-fcm', deviceName: 'Pixel 9' },
      });
      expect(denied.statusCode).toBe(403);

      const key = signLicenseKey({ tier: 'pro', maxUsers: 25, features: ['push-relay'] }, privateKey);
      await saveLicenseKey(key);

      const reg = await app.inject({
        method: 'POST',
        url: '/api/push/mobile/register',
        payload: { token: 'fcm-token-123456', platform: 'android-fcm', deviceName: 'Pixel 9' },
      });
      expect(reg.statusCode).toBe(200);
      expect(reg.json().data.deviceName).toBe('Pixel 9');

      const list = await app.inject({ method: 'GET', url: '/api/push/mobile/tokens' });
      expect(list.json().data).toHaveLength(1);

      const del = await app.inject({
        method: 'DELETE',
        url: '/api/push/mobile/register',
        payload: { token: 'fcm-token-123456' },
      });
      expect(del.json().data.removed).toBe(true);
      expect(listMobilePushTokens('admin')).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('dispatches push notifications to CONCLAVE_PUSH_RELAY_URL', async () => {
    await registerMobilePushToken('admin', { token: 'fcm-abc-12345678' });
    process.env.CONCLAVE_PUSH_RELAY_URL = 'https://relay.conclave.cloud/push';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    const res = await sendMobilePushRelay('admin', {
      title: 'Approval needed',
      body: 'Coder wants to run npm test',
      data: { type: 'approval' },
    });
    expect(res.sent).toBe(1);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('reports relay status and tunnels HTTP requests over WebSocket via app.inject()', async () => {
    const app = Fastify({ logger: false });
    app.get('/api/hello', async () => ({ hello: 'relay' }));
    await app.ready();

    const wss = new WebSocketServer({ port: 0 });
    const addr = wss.address() as { port: number };
    process.env.CONCLAVE_RELAY_URL = `ws://127.0.0.1:${addr.port}`;
    process.env.CONCLAVE_RELAY_TOKEN = 'relay-secret';

    const tunnel = new RelayTunnelClient(app);
    const responsePromise = new Promise<{ statusCode: number; body: string }>((resolve) => {
      wss.on('connection', (ws) => {
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as { statusCode: number; bodyBase64: string };
          resolve({
            statusCode: msg.statusCode,
            body: Buffer.from(msg.bodyBase64, 'base64').toString('utf8'),
          });
        });
        ws.send(JSON.stringify({ id: 'req-1', method: 'GET', url: '/api/hello' }));
      });
    });

    tunnel.start();
    const tunneled = await responsePromise;
    expect(tunneled.statusCode).toBe(200);
    expect(JSON.parse(tunneled.body)).toEqual({ hello: 'relay' });
    expect(tunnel.status().connected).toBe(true);

    tunnel.stop();
    await new Promise<void>((r) => wss.close(() => r()));
    await app.close();

    const { app: sysApp } = await createRouteTestHarness(registerSystemRoutes);
    try {
      const st = await sysApp.inject({ method: 'GET', url: '/api/relay/status' });
      expect(st.statusCode).toBe(200);
      expect(st.json().data.configured).toBe(true);
    } finally {
      await sysApp.close();
    }
  });
});
