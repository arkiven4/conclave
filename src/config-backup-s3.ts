/**
 * @fileoverview Encrypted S3 / Cloudflare R2 config-backup driver (Phase 2 Pro).
 *
 * Uses built-in `node:crypto` (AES-256-GCM + AWS Signature V4) + `fetch()` with zero
 * external SDK dependencies.
 *
 * Env config:
 *   CONCLAVE_BACKUP_S3_ENDPOINT       (e.g. https://<account>.r2.cloudflarestorage.com or https://s3.us-east-1.amazonaws.com)
 *   CONCLAVE_BACKUP_S3_BUCKET
 *   CONCLAVE_BACKUP_S3_ACCESS_KEY
 *   CONCLAVE_BACKUP_S3_SECRET_KEY
 *   CONCLAVE_BACKUP_S3_REGION         (default "auto" for R2, or "us-east-1")
 *   CONCLAVE_BACKUP_S3_PREFIX         (default "conclave-backups/")
 *   CONCLAVE_BACKUP_ENCRYPTION_KEY    (passphrase or 64-hex key for AES-256-GCM)
 */

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_BACKUP_FILES } from './config-backup.js';

export interface S3BackupConfig {
  configured: boolean;
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  region: string;
  prefix: string;
  encryptionKey: string;
}

export function getS3BackupConfig(): S3BackupConfig {
  const endpoint = (process.env.CONCLAVE_BACKUP_S3_ENDPOINT?.trim() ?? '').replace(/\/+$/, '');
  const bucket = process.env.CONCLAVE_BACKUP_S3_BUCKET?.trim() ?? '';
  const accessKey = process.env.CONCLAVE_BACKUP_S3_ACCESS_KEY?.trim() ?? '';
  const secretKey = process.env.CONCLAVE_BACKUP_S3_SECRET_KEY?.trim() ?? '';
  const region = process.env.CONCLAVE_BACKUP_S3_REGION?.trim() || 'auto';
  const prefix = (process.env.CONCLAVE_BACKUP_S3_PREFIX?.trim() || 'conclave-backups/').replace(/^\/+/, '');
  const encryptionKey = process.env.CONCLAVE_BACKUP_ENCRYPTION_KEY?.trim() ?? '';
  const configured = Boolean(endpoint && bucket && accessKey && secretKey && encryptionKey);
  return { configured, endpoint, bucket, accessKey, secretKey, region, prefix, encryptionKey };
}

function deriveAesKey(secret: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(secret)) return Buffer.from(secret, 'hex');
  return createHash('sha256').update(secret, 'utf8').digest();
}

/** Encrypt a UTF-8 JSON payload into `CCBK1` + 12B IV + 16B GCM tag + ciphertext. */
export function encryptBackupPayload(plaintext: Buffer, secret: string): Buffer {
  const key = deriveAesKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('CCBK1', 'ascii'), iv, tag, enc]);
}

/** Decrypt a `CCBK1` payload encrypted by `encryptBackupPayload`. */
export function decryptBackupPayload(blob: Buffer, secret: string): Buffer {
  if (blob.subarray(0, 5).toString('ascii') !== 'CCBK1' || blob.length < 33) {
    throw new Error('Invalid encrypted backup header');
  }
  const key = deriveAesKey(secret);
  const iv = blob.subarray(5, 17);
  const tag = blob.subarray(17, 33);
  const ciphertext = blob.subarray(33);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

export function signS3Request(opts: {
  method: string;
  url: URL;
  region: string;
  accessKey: string;
  secretKey: string;
  body: Buffer;
  contentType?: string;
  now?: Date;
}): Record<string, string> {
  const now = opts.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(opts.body);

  const canonicalQuery = [...opts.url.searchParams.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const headers: Record<string, string> = {
    host: opts.url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (opts.contentType) headers['content-type'] = opts.contentType;

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    opts.method.toUpperCase(),
    opts.url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${opts.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${opts.secretKey}`, dateStamp);
  const kRegion = hmac(kDate, opts.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${opts.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function bundleConfigFiles(dataDir: string): { files: Record<string, string>; createdAt: number } {
  const files: Record<string, string> = {};
  for (const name of CONFIG_BACKUP_FILES) {
    const p = join(dataDir, name);
    if (existsSync(p)) {
      files[name] = readFileSync(p).toString('base64');
    }
  }
  return { files, createdAt: Date.now() };
}

export async function uploadEncryptedBackupToS3(
  dataDir: string,
  cfg = getS3BackupConfig()
): Promise<{ key: string; sizeBytes: number; fileCount: number }> {
  if (!cfg.configured) throw new Error('S3 backup is not configured');
  const bundle = bundleConfigFiles(dataDir);
  const encrypted = encryptBackupPayload(Buffer.from(JSON.stringify(bundle), 'utf8'), cfg.encryptionKey);
  const stamp = new Date(bundle.createdAt).toISOString().replace(/[:.]/g, '-');
  const objectKey = `${cfg.prefix}conclave-${stamp}.ccbk`;
  const url = new URL(`${cfg.endpoint}/${cfg.bucket}/${objectKey}`);
  const headers = signS3Request({
    method: 'PUT',
    url,
    region: cfg.region,
    accessKey: cfg.accessKey,
    secretKey: cfg.secretKey,
    body: encrypted,
    contentType: 'application/octet-stream',
  });
  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body: new Uint8Array(encrypted),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`S3 upload failed (${res.status})`);
  }
  return { key: objectKey, sizeBytes: encrypted.length, fileCount: Object.keys(bundle.files).length };
}

export async function listS3Backups(cfg = getS3BackupConfig()): Promise<Array<{ key: string; size: number }>> {
  if (!cfg.configured) return [];
  const url = new URL(`${cfg.endpoint}/${cfg.bucket}`);
  url.searchParams.set('list-type', '2');
  url.searchParams.set('prefix', cfg.prefix);
  const headers = signS3Request({
    method: 'GET',
    url,
    region: cfg.region,
    accessKey: cfg.accessKey,
    secretKey: cfg.secretKey,
    body: Buffer.alloc(0),
  });
  const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`S3 list failed (${res.status})`);
  const xml = await res.text();
  const out: Array<{ key: string; size: number }> = [];
  const re = /<Contents>[\s\S]*?<Key>([^<]+)<\/Key>[\s\S]*?<Size>(\d+)<\/Size>[\s\S]*?<\/Contents>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({ key: m[1], size: Number(m[2]) });
  }
  return out;
}
