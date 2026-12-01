/**
 * @fileoverview Long-lived device tokens for native clients (the Conclave Android app).
 *
 * A client signs in ONCE with the password (`POST /api/auth/device-tokens`) and gets an
 * opaque bearer token (`Authorization: Bearer cmdt_…`). Unlike the in-memory cookie
 * sessions, tokens survive a server restart: the server keeps only their SHA-256 in
 * `dataPath('device-tokens.json')` (0600, temp file + rename).
 *
 * - Expiry is FIXED at mint time (`DEVICE_TOKEN_TTL_MS`), never sliding, and a token can
 *   never mint another (the route refuses), so a stolen token dies on schedule.
 * - Single-user mode binds each token to the credential it was minted under
 *   (`configureDeviceTokenAuth`): changing `CONCLAVE_PASSWORD` invalidates every token.
 * - Multi-user mode binds it to a username; `revokeUserSessions()` revokes those too, and
 *   the auth hook re-reads the user live (disabled/deleted users fail).
 * - A file that does not parse fails CLOSED: no token verifies and no write replaces it.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { dataPath } from './config/instance.js';
import { DEVICE_TOKEN_TTL_MS, MAX_DEVICE_TOKENS } from './config/auth-config.js';

export interface DeviceTokenRecord {
  id: string;
  /** SHA-256 hex of the token; the token itself is never stored. */
  hash: string;
  label: string;
  /** Multi-user owner (normalized). Absent in single-user mode. */
  username?: string;
  /** Single-user: tag of the credential at mint time. Absent in multi-user mode. */
  authTag?: string;
  createdAt: number;
  expiresAt: number;
}

export type DeviceTokenInfo = Omit<DeviceTokenRecord, 'hash' | 'authTag'>;

export class DeviceTokenError extends Error {
  constructor(
    readonly code: 'unreadable' | 'limit',
    message: string
  ) {
    super(message);
  }
}

const TOKEN_PREFIX = 'cmdt_';

let cache: DeviceTokenRecord[] | null = null;
let singleUserTag: string | undefined;

const storePath = () => dataPath('device-tokens.json');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Called by the auth middleware at registration: single-user passes its expected Basic
 * header (tokens are then bound to it), multi-user passes undefined.
 */
export function configureDeviceTokenAuth(singleUserCredential: string | undefined): void {
  singleUserTag =
    singleUserCredential === undefined ? undefined : sha256('conclave-device-token:' + singleUserCredential);
}

function isRecord(v: unknown): v is DeviceTokenRecord {
  const r = v as DeviceTokenRecord;
  return (
    !!r &&
    typeof r.id === 'string' &&
    typeof r.hash === 'string' &&
    typeof r.label === 'string' &&
    typeof r.createdAt === 'number' &&
    typeof r.expiresAt === 'number'
  );
}

/** The stored records, or null when the file exists but cannot be read or parsed. */
function load(): DeviceTokenRecord[] | null {
  if (cache) return cache;
  let text: string;
  try {
    text = readFileSync(storePath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return (cache = []);
    return null;
  }
  try {
    const parsed = JSON.parse(text) as { tokens?: unknown };
    if (!Array.isArray(parsed.tokens)) return null;
    return (cache = parsed.tokens.filter(isRecord));
  } catch {
    return null;
  }
}

function save(records: DeviceTokenRecord[]): void {
  const file = storePath();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, tokens: records }, null, 2) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600); // mode is ignored when tmp already existed
  renameSync(tmp, file);
  cache = records;
}

function toInfo(r: DeviceTokenRecord): DeviceTokenInfo {
  return { id: r.id, label: r.label, username: r.username, createdAt: r.createdAt, expiresAt: r.expiresAt };
}

const visibleTo = (r: DeviceTokenRecord, username?: string) => username === undefined || r.username === username;

export function mintDeviceToken(opts: { label: string; username?: string; now?: number }): {
  token: string;
  info: DeviceTokenInfo;
} {
  const records = load();
  if (!records) throw new DeviceTokenError('unreadable', 'device-tokens.json cannot be read; refusing to replace it');
  const now = opts.now ?? Date.now();
  const live = records.filter((r) => r.expiresAt > now);
  if (live.length >= MAX_DEVICE_TOKENS) {
    throw new DeviceTokenError(
      'limit',
      `Device token limit (${MAX_DEVICE_TOKENS}) reached. Revoke an old device first.`
    );
  }
  const token = TOKEN_PREFIX + randomBytes(32).toString('hex');
  const record: DeviceTokenRecord = {
    id: randomUUID(),
    hash: sha256(token),
    label: opts.label,
    username: opts.username,
    authTag: opts.username === undefined ? singleUserTag : undefined,
    createdAt: now,
    expiresAt: now + DEVICE_TOKEN_TTL_MS,
  };
  save([...live, record]);
  return { token, info: toInfo(record) };
}

/** The record for a valid, unexpired token minted under the current credential, else undefined. */
export function verifyDeviceToken(token: string, now = Date.now()): DeviceTokenRecord | undefined {
  if (!token.startsWith(TOKEN_PREFIX)) return undefined;
  const records = load();
  if (!records) return undefined;
  const hash = sha256(token);
  const record = records.find((r) => r.hash === hash);
  if (!record || record.expiresAt <= now) return undefined;
  // Single-user: must match the current password's tag. Multi-user: must carry a user and no tag.
  if (singleUserTag !== undefined ? record.authTag !== singleUserTag : !record.username || record.authTag) {
    return undefined;
  }
  return record;
}

/** Unexpired tokens; `username` limits the list to one user's (multi-user non-admin). */
export function listDeviceTokens(username?: string, now = Date.now()): DeviceTokenInfo[] {
  return (load() ?? []).filter((r) => r.expiresAt > now && visibleTo(r, username)).map(toInfo);
}

/** Revoke one token by id (only one `username` owns, when given). True if removed. */
export function revokeDeviceToken(id: string, username?: string): boolean {
  const records = load();
  if (!records) return false;
  const next = records.filter((r) => !(r.id === id && visibleTo(r, username)));
  if (next.length === records.length) return false;
  save(next);
  return true;
}

/** Revoke every token of a user (called from `revokeUserSessions`). Returns the count. */
export function revokeUserDeviceTokens(username: string): number {
  const records = load();
  if (!records) return 0; // unreadable file already verifies nothing
  const next = records.filter((r) => r.username !== username);
  if (next.length !== records.length) save(next);
  return records.length - next.length;
}

/** Test hook: forget the in-memory copy so the next call re-reads the file. */
export function resetDeviceTokenCacheForTests(): void {
  cache = null;
}
