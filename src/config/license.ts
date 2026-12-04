/**
 * @fileoverview Offline Ed25519 Pro License verification.
 *
 * Format: `conclave_pro_v1.<base64url(payloadJson)>.<base64url(ed25519Signature)>`
 * Signature is verified over the UTF-8 bytes of `<base64url(payloadJson)>`.
 *
 * Reads `process.env.CONCLAVE_PRO_LICENSE` first, then `dataPath('license.json')`.
 * When `CONCLAVE_LICENSE_ENFORCE=1`, unlicensed instances stay capped at 1 user.
 */

import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { dataPath } from './instance.js';

export const LICENSE_KEY_PREFIX = 'conclave_pro_v1.';
const LICENSE_FILE = 'license.json';

/**
 * Default Ed25519 public key (SPKI PEM) for official Conclave Cloud licenses.
 * Override via `CONCLAVE_LICENSE_PUBLIC_KEY` for self-hosted issuers or tests.
 */
export const DEFAULT_LICENSE_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAu7f0lL1q3G9v7Q0y8N5mK2xJ4pW9rT6bY1cF3hL8sZ0=',
  '-----END PUBLIC KEY-----',
].join('\n');

export type LicenseTier = 'free' | 'pro' | 'team' | 'cloud';

export const LicensePayloadSchema = z.object({
  tier: z.enum(['free', 'pro', 'team', 'cloud']),
  maxUsers: z.number().int().min(1).max(100_000),
  features: z.array(z.string()).default([]),
  issuedTo: z.string().max(200).optional(),
  issuedAt: z.number().optional(),
  expiresAt: z.number().nullable().optional(),
});
export type LicensePayload = z.infer<typeof LicensePayloadSchema>;

export interface LicenseStatus {
  active: boolean;
  tier: LicenseTier;
  maxUsers: number;
  features: string[];
  issuedTo?: string;
  issuedAt?: number;
  expiresAt?: number | null;
  source: 'env' | 'file' | 'none';
  maskedKey?: string;
  error?: string;
}

export function isLicenseEnforced(): boolean {
  const v = process.env.CONCLAVE_LICENSE_ENFORCE;
  return v === '1' || v === 'true';
}

export function maskLicenseKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 24) return `${trimmed.slice(0, 12)}...`;
  return `${trimmed.slice(0, 18)}...${trimmed.slice(-6)}`;
}

/** Sign a license payload with an Ed25519 PKCS#8 private key PEM. */
export function signLicenseKey(payload: LicensePayload, privateKeyPem: string): string {
  const parsed = LicensePayloadSchema.parse(payload);
  const payloadB64 = Buffer.from(JSON.stringify(parsed), 'utf8').toString('base64url');
  const key = createPrivateKey(privateKeyPem);
  const sig = sign(null, Buffer.from(payloadB64, 'utf8'), key).toString('base64url');
  return `${LICENSE_KEY_PREFIX}${payloadB64}.${sig}`;
}

/** Verify an offline Ed25519 license key. Pure and IO-free. */
export function verifyLicenseKey(
  rawKey: string,
  publicKeyPem = process.env.CONCLAVE_LICENSE_PUBLIC_KEY || DEFAULT_LICENSE_PUBLIC_KEY,
  now = Date.now()
): Omit<LicenseStatus, 'source'> {
  const key = String(rawKey ?? '').trim();
  const freeBase = { active: false, tier: 'free' as const, maxUsers: 1, features: [] as string[] };
  if (!key.startsWith(LICENSE_KEY_PREFIX)) {
    return { ...freeBase, error: 'Invalid license key prefix' };
  }
  const rest = key.slice(LICENSE_KEY_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot === rest.length - 1 || rest.indexOf('.', dot + 1) !== -1) {
    return { ...freeBase, error: 'Malformed license key structure' };
  }
  const payloadB64 = rest.slice(0, dot);
  const sigB64 = rest.slice(dot + 1);

  try {
    const pub = createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(sigB64, 'base64url');
    const ok = verify(null, Buffer.from(payloadB64, 'utf8'), pub, sigBuf);
    if (!ok) {
      return { ...freeBase, maskedKey: maskLicenseKey(key), error: 'Invalid license signature' };
    }
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    const payload = LicensePayloadSchema.parse(decoded);
    if (payload.expiresAt && now > payload.expiresAt) {
      return {
        ...freeBase,
        issuedTo: payload.issuedTo,
        issuedAt: payload.issuedAt,
        expiresAt: payload.expiresAt,
        maskedKey: maskLicenseKey(key),
        error: 'License expired',
      };
    }
    return {
      active: payload.tier !== 'free',
      tier: payload.tier,
      maxUsers: payload.maxUsers,
      features: payload.features,
      issuedTo: payload.issuedTo,
      issuedAt: payload.issuedAt,
      expiresAt: payload.expiresAt ?? null,
      maskedKey: maskLicenseKey(key),
    };
  } catch (err) {
    return {
      ...freeBase,
      maskedKey: maskLicenseKey(key),
      error: err instanceof Error ? err.message : 'Invalid license payload',
    };
  }
}

function readStoredLicenseKey(): { key: string; source: 'env' | 'file' } | null {
  const envKey = process.env.CONCLAVE_PRO_LICENSE?.trim();
  if (envKey) return { key: envKey, source: 'env' };
  const filePath = dataPath(LICENSE_FILE);
  if (!existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as { key?: unknown };
    if (typeof raw?.key === 'string' && raw.key.trim()) {
      return { key: raw.key.trim(), source: 'file' };
    }
  } catch {
    // Corrupt license file falls back to free tier.
  }
  return null;
}

export function getLicenseStatus(now = Date.now()): LicenseStatus {
  const stored = readStoredLicenseKey();
  if (!stored) {
    return { active: false, tier: 'free', maxUsers: 1, features: [], source: 'none' };
  }
  return { ...verifyLicenseKey(stored.key, undefined, now), source: stored.source };
}

export function hasProFeature(feature: string): boolean {
  const status = getLicenseStatus();
  if (!status.active) return false;
  return status.features.includes('*') || status.features.includes(feature);
}

export async function saveLicenseKey(key: string): Promise<LicenseStatus> {
  const verified = verifyLicenseKey(key);
  if (!verified.active) {
    throw new Error(verified.error || 'License key is not active');
  }
  const filePath = dataPath(LICENSE_FILE);
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ key: key.trim(), savedAt: Date.now() }, null, 2), { mode: 0o600 });
  await fs.rename(tmp, filePath);
  return { ...verified, source: 'file' };
}

export async function clearLicenseKey(): Promise<void> {
  await fs.rm(dataPath(LICENSE_FILE), { force: true });
}
