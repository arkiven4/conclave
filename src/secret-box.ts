/**
 * @fileoverview Encryption at rest for secrets Conclave stores in its data dir (model endpoint API keys).
 *
 * AES-256-GCM with a random 32-byte key kept in `<data dir>/secret.key` (mode 0600, created once with `wx`).
 * A stored secret reads `enc:v1:<iv>:<tag>:<ciphertext>` (base64). This keeps keys out of every COPY of the
 * config files (config backups, a synced or shared folder, a pasted file); it does not stop someone who can
 * already read the data dir as this user, who can read the key file too. The key file is never part of a config
 * backup, so a backup restored on another machine has no usable keys: they must be entered again.
 *
 * A value without the prefix is a legacy plain value: `openSecret` returns it unchanged, and the next write
 * seals it. A sealed value that does not open (key file replaced or lost) reads as undefined, never as text.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const SECRET_KEY_FILE = 'secret.key';
const PREFIX = 'enc:v1:';
const keys = new Map<string, Buffer>();

function keyFor(dataDir: string): Buffer {
  const cached = keys.get(dataDir);
  if (cached) return cached;
  const path = join(dataDir, SECRET_KEY_FILE);
  let key: Buffer;
  try {
    key = readFileSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' });
    } catch (e) {
      // Another writer created it first: use theirs.
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    key = readFileSync(path);
  }
  if (key.length !== 32) throw new Error(`${path} is not a 32-byte key; move it away to create a new one`);
  keys.set(dataDir, key);
  return key;
}

export const isSealed = (value: string): boolean => value.startsWith(PREFIX);

export function sealSecret(dataDir: string, value: string): string {
  if (isSealed(value)) return value;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(dataDir), iv);
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

export function openSecret(dataDir: string, value: string): string | undefined {
  if (!isSealed(value)) return value;
  const [iv, tag, ct] = value.slice(PREFIX.length).split(':');
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFor(dataDir), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

/** Test hook: forget cached keys. */
export function forgetSecretKeys(): void {
  keys.clear();
}
