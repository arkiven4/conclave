/**
 * @fileoverview Android FCM / Conclave Push Relay store & dispatcher (Phase 3 Pro).
 *
 * Stores mobile device push tokens in `dataPath('mobile-push-tokens.json')` (0600)
 * and dispatches push notifications via either:
 *   1. Conclave Push Relay (`CONCLAVE_PUSH_RELAY_URL` + `CONCLAVE_PUSH_RELAY_SECRET`), or
 *   2. Direct FCM HTTP v1 (`CONCLAVE_FCM_PROJECT_ID` + `CONCLAVE_FCM_ACCESS_TOKEN`).
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname } from 'node:path';
import { dataPath } from './config/instance.js';
import { hasProFeature, isLicenseEnforced } from './config/license.js';

export type MobilePushPlatform = 'android-fcm' | 'android-unifiedpush';

export interface MobilePushTokenRecord {
  token: string;
  platform: MobilePushPlatform;
  owner: string;
  deviceName?: string;
  updatedAt: number;
}

export interface MobilePushMessage {
  title: string;
  body: string;
  data?: Record<string, string>;
}

const TOKENS_FILE = 'mobile-push-tokens.json';

function readTokens(): MobilePushTokenRecord[] {
  const path = dataPath(TOKENS_FILE);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { tokens?: unknown };
    return Array.isArray(parsed.tokens) ? (parsed.tokens as MobilePushTokenRecord[]) : [];
  } catch {
    return [];
  }
}

async function writeTokens(tokens: MobilePushTokenRecord[]): Promise<void> {
  const path = dataPath(TOKENS_FILE);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ tokens }, null, 2), { mode: 0o600 });
  await fs.rename(tmp, path);
}

export async function registerMobilePushToken(
  owner: string,
  opts: { token: string; platform?: MobilePushPlatform; deviceName?: string }
): Promise<MobilePushTokenRecord> {
  const token = opts.token.trim();
  const platform = opts.platform ?? 'android-fcm';
  const tokens = readTokens().filter((t) => t.token !== token);
  const record: MobilePushTokenRecord = {
    token,
    platform,
    owner,
    ...(opts.deviceName ? { deviceName: opts.deviceName.slice(0, 80) } : {}),
    updatedAt: Date.now(),
  };
  tokens.push(record);
  await writeTokens(tokens);
  return record;
}

export async function unregisterMobilePushToken(owner: string, token: string): Promise<boolean> {
  const tokens = readTokens();
  const next = tokens.filter((t) => !(t.token === token && (t.owner === owner || owner === 'admin')));
  if (next.length === tokens.length) return false;
  await writeTokens(next);
  return true;
}

export function listMobilePushTokens(owner?: string): MobilePushTokenRecord[] {
  const tokens = readTokens();
  return owner ? tokens.filter((t) => t.owner === owner) : tokens;
}

export async function sendMobilePushRelay(
  owner: string | undefined,
  message: MobilePushMessage
): Promise<{ sent: number; skippedReason?: string }> {
  if (isLicenseEnforced() && !hasProFeature('push-relay')) {
    return { sent: 0, skippedReason: 'pro_required' };
  }
  const targets = listMobilePushTokens(owner);
  if (!targets.length) return { sent: 0, skippedReason: 'no_tokens' };

  const relayUrl = process.env.CONCLAVE_PUSH_RELAY_URL?.trim();
  const relaySecret = process.env.CONCLAVE_PUSH_RELAY_SECRET?.trim() || process.env.CONCLAVE_PRO_LICENSE?.trim() || '';
  const fcmProject = process.env.CONCLAVE_FCM_PROJECT_ID?.trim();
  const fcmToken = process.env.CONCLAVE_FCM_ACCESS_TOKEN?.trim();

  let sent = 0;
  if (relayUrl) {
    const res = await fetch(relayUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(relaySecret ? { Authorization: `Bearer ${relaySecret}` } : {}),
      },
      body: JSON.stringify({
        tokens: targets.map((t) => ({ token: t.token, platform: t.platform })),
        notification: { title: message.title, body: message.body },
        data: message.data ?? {},
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) sent = targets.length;
    return { sent };
  }

  if (fcmProject && fcmToken) {
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcmProject)}/messages:send`;
    for (const target of targets) {
      if (target.platform !== 'android-fcm') continue;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fcmToken}` },
        body: JSON.stringify({
          message: {
            token: target.token,
            notification: { title: message.title, body: message.body },
            data: message.data ?? {},
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) sent++;
    }
    return { sent };
  }

  return { sent: 0, skippedReason: 'unconfigured' };
}
