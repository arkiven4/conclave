/**
 * @fileoverview Application-layer payload & auth header encryption (ECDH P-256 + HKDF-SHA256 + AES-256-GCM).
 *
 * Protects passwords, device tokens, and API keys against passive sniffing when clients
 * connect over plain HTTP on a LAN. Clients fetch `GET /api/crypto/public-key` and:
 * - Encrypt `Authorization` into `X-Conclave-Auth` (base64url JSON envelope)
 * - Encrypt JSON request bodies into `{ "_enc": <envelope> }` with header `X-Conclave-Encrypted: 1`
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { Readable } from 'node:stream';
import { ApiErrorCode, createErrorResponse } from '../../types.js';

export const PAYLOAD_CRYPTO_VERSION = 1;
export const PAYLOAD_CRYPTO_ALG = 'ECDH-P256-AES256GCM';
export const HEADER_ENCRYPTED_AUTH = 'x-conclave-auth';
export const HEADER_ENCRYPTED_BODY = 'x-conclave-encrypted';

const KEY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENCRYPTED_BODY_BYTES = 2 * 1024 * 1024;
const GCM_IV_LEN = 12;
const GCM_TAG_LEN = 16;

export interface EncryptedEnvelope {
  v: number;
  keyId: string;
  /** Client ephemeral P-256 public key (SPKI DER, base64). */
  epk: string;
  /** 12-byte AES-GCM IV (base64). */
  iv: string;
  /** Ciphertext + 16-byte GCM auth tag (base64). */
  ct: string;
}

export interface ServerPublicKeyInfo {
  v: number;
  alg: string;
  keyId: string;
  publicKeySpki: string;
  expiresAt: number;
}

interface KeySlot {
  keyId: string;
  privateKey: KeyObject;
  publicKeySpki: string;
  expiresAt: number;
}

function mintKeySlot(): KeySlot {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return {
    keyId: randomBytes(8).toString('hex'),
    privateKey,
    publicKeySpki: spki.toString('base64'),
    expiresAt: Date.now() + KEY_TTL_MS,
  };
}

function deriveAesKey(serverPrivateKey: KeyObject, clientEpkBase64: string, keyId: string): Buffer {
  const spkiDer = Buffer.from(clientEpkBase64, 'base64');
  const clientPublicKey = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  const sharedSecret = diffieHellman({ privateKey: serverPrivateKey, publicKey: clientPublicKey });
  const derived = hkdfSync('sha256', sharedSecret, Buffer.alloc(0), `conclave-payload-v1:${keyId}`, 32);
  return Buffer.from(derived);
}

/** Encrypt a UTF-8 plaintext for a server public key (used by tests and Node clients). */
export function encryptPayloadEnvelope(plaintext: string | Buffer, info: ServerPublicKeyInfo): EncryptedEnvelope {
  const { publicKey: epkObj, privateKey: ephPriv } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serverPub = createPublicKey({ key: Buffer.from(info.publicKeySpki, 'base64'), format: 'der', type: 'spki' });
  const shared = diffieHellman({ privateKey: ephPriv, publicKey: serverPub });
  const aesKey = Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), `conclave-payload-v1:${info.keyId}`, 32));
  const iv = randomBytes(GCM_IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv);
  const input = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  const enc = Buffer.concat([cipher.update(input), cipher.final()]);
  const tag = cipher.getAuthTag();
  const epkDer = epkObj.export({ type: 'spki', format: 'der' }) as Buffer;
  return {
    v: PAYLOAD_CRYPTO_VERSION,
    keyId: info.keyId,
    epk: epkDer.toString('base64'),
    iv: iv.toString('base64'),
    ct: Buffer.concat([enc, tag]).toString('base64'),
  };
}

function decryptWithSlot(envelope: EncryptedEnvelope, slot: KeySlot): Buffer {
  if (envelope.v !== PAYLOAD_CRYPTO_VERSION) throw new Error('Unsupported payload version');
  const iv = Buffer.from(envelope.iv, 'base64');
  if (iv.length !== GCM_IV_LEN) throw new Error('Invalid IV length');
  const combined = Buffer.from(envelope.ct, 'base64');
  if (combined.length < GCM_TAG_LEN) throw new Error('Invalid ciphertext');
  const ct = combined.subarray(0, combined.length - GCM_TAG_LEN);
  const tag = combined.subarray(combined.length - GCM_TAG_LEN);
  const aesKey = deriveAesKey(slot.privateKey, envelope.epk, slot.keyId);
  const decipher = createDecipheriv('aes-256-gcm', aesKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

function isEnvelope(v: unknown): v is EncryptedEnvelope {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.v === 'number' &&
    typeof o.keyId === 'string' &&
    typeof o.epk === 'string' &&
    typeof o.iv === 'string' &&
    typeof o.ct === 'string'
  );
}

async function readStreamLimited(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > maxBytes) throw new Error('Encrypted payload too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export interface PayloadCryptoHandle {
  getPublicKeyInfo: () => ServerPublicKeyInfo;
  decryptEnvelope: (envelope: EncryptedEnvelope) => Buffer;
}

/**
 * Register payload encryption endpoints and transparent header/body decryption hooks.
 * Must be registered BEFORE `registerAuthMiddleware` so `X-Conclave-Auth` populates
 * `req.headers.authorization` prior to auth checks.
 */
export function registerPayloadCrypto(app: FastifyInstance): PayloadCryptoHandle {
  let current = mintKeySlot();
  let previous: KeySlot | null = null;

  const ensureFreshSlot = (): KeySlot => {
    if (Date.now() >= current.expiresAt) {
      previous = current;
      current = mintKeySlot();
    }
    return current;
  };

  const findSlot = (keyId: string): KeySlot | null => {
    ensureFreshSlot();
    if (current.keyId === keyId) return current;
    if (previous && previous.keyId === keyId) return previous;
    return null;
  };

  const decryptEnvelope = (envelope: EncryptedEnvelope): Buffer => {
    const slot = findSlot(envelope.keyId);
    if (!slot) throw new Error('Unknown or expired encryption keyId');
    return decryptWithSlot(envelope, slot);
  };

  const getPublicKeyInfo = (): ServerPublicKeyInfo => {
    const slot = ensureFreshSlot();
    return {
      v: PAYLOAD_CRYPTO_VERSION,
      alg: PAYLOAD_CRYPTO_ALG,
      keyId: slot.keyId,
      publicKeySpki: slot.publicKeySpki,
      expiresAt: slot.expiresAt,
    };
  };

  app.get('/api/crypto/public-key', async () => ({
    success: true,
    data: getPublicKeyInfo(),
  }));

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const raw = req.headers[HEADER_ENCRYPTED_AUTH];
    if (!raw || typeof raw !== 'string') return;
    try {
      const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
      if (!isEnvelope(parsed)) throw new Error('Malformed auth envelope');
      const authHeader = decryptEnvelope(parsed).toString('utf8');
      req.headers.authorization = authHeader;
      delete req.headers[HEADER_ENCRYPTED_AUTH];
    } catch {
      reply.code(400).send(createErrorResponse(ApiErrorCode.INVALID_INPUT, 'Invalid or expired encrypted auth header'));
    }
  });

  app.addHook('preParsing', async (req: FastifyRequest, reply: FastifyReply, payload: Readable) => {
    if (req.headers[HEADER_ENCRYPTED_BODY] !== '1') return payload;
    try {
      const rawBuf = await readStreamLimited(payload, MAX_ENCRYPTED_BODY_BYTES);
      const parsed = JSON.parse(rawBuf.toString('utf8')) as { _enc?: unknown };
      if (!isEnvelope(parsed?._enc)) {
        reply.code(400).send(createErrorResponse(ApiErrorCode.INVALID_INPUT, 'Malformed encrypted body'));
        return Readable.from([]);
      }
      const plaintext = decryptEnvelope(parsed._enc);
      delete req.headers[HEADER_ENCRYPTED_BODY];
      req.headers['content-length'] = String(plaintext.length);
      return Readable.from([plaintext]);
    } catch {
      reply.code(400).send(createErrorResponse(ApiErrorCode.INVALID_INPUT, 'Invalid or expired encrypted payload'));
      return Readable.from([]);
    }
  });

  return { getPublicKeyInfo, decryptEnvelope };
}
