/**
 * @fileoverview Storage driver abstraction (`LocalStorageDriver` by default, S3/R2-ready for Pro/Cloud).
 */

import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

export interface StoredObjectStat {
  path: string;
  size: number;
}

export interface StorageDriver {
  readonly name: string;
  put(root: string, relKey: string, data: Buffer, opts?: { mime?: string }): Promise<void>;
  get(root: string, relKey: string): Promise<Buffer | undefined>;
  stat(root: string, relKey: string): Promise<StoredObjectStat | undefined>;
  remove(root: string, relKey: string): Promise<void>;
  /** Optional presigned URL for S3/R2 backends so downloads bypass the Node process. */
  signedUrl?(root: string, relKey: string, ttlSeconds?: number): Promise<string | undefined>;
}

function safeResolve(root: string, relKey: string): string | undefined {
  const base = resolve(root);
  const target = resolve(base, relKey);
  if (target !== base && !target.startsWith(base + sep)) return undefined;
  return target;
}

export const localStorageDriver: StorageDriver = {
  name: 'local',
  async put(root, relKey, data) {
    const target = safeResolve(root, relKey);
    if (!target) throw new Error('Invalid storage key');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data, { flag: 'wx', mode: 0o644 });
  },
  async get(root, relKey) {
    const info = await localStorageDriver.stat(root, relKey);
    return info ? readFile(info.path) : undefined;
  },
  async stat(root, relKey) {
    const target = safeResolve(root, relKey);
    if (!target) return undefined;
    const st = await lstat(target).catch(() => undefined);
    return st?.isFile() ? { path: target, size: st.size } : undefined;
  },
  async remove(root, relKey) {
    const target = safeResolve(root, relKey);
    if (!target) return;
    await unlink(target).catch(() => undefined);
  },
};

let customDriver: StorageDriver | undefined;

/** Plug in an S3 / Cloudflare R2 StorageDriver for Managed Cloud; unset uses LocalStorageDriver. */
export function setStorageDriver(driver?: StorageDriver): void {
  customDriver = driver;
}

export function getStorageDriver(): StorageDriver {
  return customDriver ?? localStorageDriver;
}
