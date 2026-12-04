/**
 * @fileoverview Tests for application-layer payload & auth header encryption (ECDH P-256 + AES-256-GCM).
 */
import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import {
  encryptPayloadEnvelope,
  HEADER_ENCRYPTED_AUTH,
  HEADER_ENCRYPTED_BODY,
  registerPayloadCrypto,
  type ServerPublicKeyInfo,
} from '../../src/web/middleware/payload-crypto.js';

describe('payload-crypto middleware', () => {
  it('exposes public key and decrypts X-Conclave-Auth + _enc JSON body transparently', async () => {
    const app = Fastify();
    registerPayloadCrypto(app);

    app.post<{ Body: { username: string; apiKey: string } }>('/api/echo-secret', async (req) => ({
      auth: req.headers.authorization ?? null,
      body: req.body,
    }));

    const keyRes = await app.inject({ method: 'GET', url: '/api/crypto/public-key' });
    expect(keyRes.statusCode).toBe(200);
    const keyInfo = keyRes.json().data as ServerPublicKeyInfo;
    expect(keyInfo.alg).toBe('ECDH-P256-AES256GCM');
    expect(keyInfo.keyId).toMatch(/^[0-9a-f]{16}$/);

    const authEnv = encryptPayloadEnvelope('Bearer cmdt_secret_token_123', keyInfo);
    const authHeader = Buffer.from(JSON.stringify(authEnv), 'utf8').toString('base64url');
    const bodyEnv = encryptPayloadEnvelope(
      JSON.stringify({ username: 'admin', apiKey: 'sk-super-secret' }),
      keyInfo
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/echo-secret',
      headers: {
        'content-type': 'application/json',
        [HEADER_ENCRYPTED_AUTH]: authHeader,
        [HEADER_ENCRYPTED_BODY]: '1',
      },
      payload: JSON.stringify({ _enc: bodyEnv }),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      auth: 'Bearer cmdt_secret_token_123',
      body: { username: 'admin', apiKey: 'sk-super-secret' },
    });
  });

  it('rejects tampered encrypted auth header and tampered encrypted body with 400', async () => {
    const app = Fastify();
    const handle = registerPayloadCrypto(app);
    app.post('/api/echo', async (req) => ({ body: req.body }));

    const keyInfo = handle.getPublicKeyInfo();
    const badAuth = encryptPayloadEnvelope('Bearer ok', keyInfo);
    badAuth.ct = Buffer.from('tampered-ciphertext-1234567890').toString('base64');

    const resAuth = await app.inject({
      method: 'POST',
      url: '/api/echo',
      headers: {
        [HEADER_ENCRYPTED_AUTH]: Buffer.from(JSON.stringify(badAuth), 'utf8').toString('base64url'),
      },
    });
    expect(resAuth.statusCode).toBe(400);

    const badBody = encryptPayloadEnvelope('{"a":1}', keyInfo);
    badBody.keyId = '0000000000000000';
    const resBody = await app.inject({
      method: 'POST',
      url: '/api/echo',
      headers: {
        'content-type': 'application/json',
        [HEADER_ENCRYPTED_BODY]: '1',
      },
      payload: JSON.stringify({ _enc: badBody }),
    });
    expect(resBody.statusCode).toBe(400);
  });
});
