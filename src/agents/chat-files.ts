/**
 * @fileoverview Files shared in Conclave chat (BRAINSTORM L step 4f + Infrastructure Step 2).
 * New uploads are date-sharded under `.conclave-files/YYYY/MM/` so directories stay fast at scale,
 * while legacy flat `.conclave-files/<name>` paths remain readable. Metadata (sha256, dimensions,
 * channel, msg_id) is indexed in `conclave.db` (`chat_files`) for fast full-history listing.
 */

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { AgentStoreError } from './agent-store.js';
import { db } from './conclave-db.js';
import { getStorageDriver } from './storage-driver.js';
import { runWithConversionLimit } from '../document-conversion-limiter.js';
import { ALLOWED_DOCUMENT_EXTS, imageMagicMatchesExt } from '../web/routes/session-routes.js';

const runExec = promisify(execFile);

export const CHAT_FILES_DIR = '.conclave-files';
export const MAX_CHAT_FILE_BYTES = 25 * 1024 * 1024;
export const CHAT_FILE_NAME = /^f-[a-z0-9]{6,12}-[a-f0-9]{8}(?:-[A-Za-z0-9._-]{1,60})?\.[a-z0-9]{2,5}$/;

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
const DOC_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
};

export interface ChatFileRecord {
  name: string;
  ws: string;
  channel: string;
  msgId?: string;
  uploader: string;
  originalName: string;
  relPath: string;
  thumbPath?: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
  sha256: string;
  createdAt: number;
}

export function chatFileMime(name: string): string {
  const ext = extname(name).toLowerCase();
  return IMAGE_MIME[ext] ?? DOC_MIME[ext] ?? 'text/plain; charset=utf-8';
}
export const isChatImage = (name: string) => extname(name).toLowerCase() in IMAGE_MIME;

function allowedExt(ext: string): boolean {
  return ext in IMAGE_MIME || ALLOWED_DOCUMENT_EXTS.has(ext);
}

/** Extracts pixel dimensions from PNG, GIF, JPEG, or WebP headers without native deps. */
export function imageDimensions(buf: Buffer, ext: string): { width: number; height: number } | undefined {
  if (ext === '.png' && buf.length >= 24) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (ext === '.gif' && buf.length >= 10) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if ((ext === '.jpg' || ext === '.jpeg') && buf.length >= 4) {
    let i = 2;
    while (i + 8 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xc3 && i + 9 <= buf.length) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      if (len < 2) break;
      i += 2 + len;
    }
  }
  if (ext === '.webp' && buf.length >= 30 && buf.toString('ascii', 12, 16) === 'VP8X') {
    const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width: w, height: h };
  }
  return undefined;
}

function shardSegment(now: number): string {
  const d = new Date(now);
  const y = String(d.getUTCFullYear());
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}/${m}`;
}

async function generateThumbIfPossible(
  folder: string,
  relPath: string,
  shard: string,
  name: string
): Promise<string | undefined> {
  const driver = getStorageDriver();
  if (driver.name !== 'local') return undefined;
  const thumbRel = `${CHAT_FILES_DIR}/${shard}/thumbs/${name}.jpg`;
  const srcPath = join(folder, relPath);
  const destPath = join(folder, thumbRel);
  try {
    await mkdir(join(folder, CHAT_FILES_DIR, shard, 'thumbs'), { recursive: true });
    await runWithConversionLimit(() =>
      runExec(
        'ffmpeg',
        ['-y', '-loglevel', 'error', '-i', srcPath, '-vf', "scale='min(400,iw)':-2", '-q:v', '5', destPath],
        { timeout: 5000 }
      )
    );
    const st = await lstat(destPath).catch(() => undefined);
    return st?.isFile() ? thumbRel : undefined;
  } catch {
    return undefined;
  }
}

/** Stores one upload in a date-sharded folder and returns its stored name (and relative path). */
export async function saveChatFile(
  folder: string,
  original: string,
  data: Buffer,
  now = Date.now(),
  meta?: { ws?: string; uploader?: string }
): Promise<string> {
  const ext = extname(original).toLowerCase();
  if (!allowedExt(ext))
    throw new AgentStoreError('That file type is not allowed. Images, PDF, Office files, zip and text are.', 'invalid');
  if (data.length > MAX_CHAT_FILE_BYTES) throw new AgentStoreError('That file is over 25 MB', 'invalid');
  if (!imageMagicMatchesExt(data, ext))
    throw new AgentStoreError(`The file's contents do not match its ${ext} name`, 'invalid');
  const stem = original
    .slice(0, original.length - ext.length)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40);
  const name = `f-${now.toString(36)}-${randomBytes(4).toString('hex')}${stem ? '-' + stem : ''}${ext}`;
  const shard = shardSegment(now);
  const relPath = `${CHAT_FILES_DIR}/${shard}/${name}`;
  const driver = getStorageDriver();
  if (driver.name === 'local') {
    const rootDir = join(folder, CHAT_FILES_DIR);
    const st = await lstat(rootDir).catch(() => undefined);
    if (st && !st.isDirectory()) throw new AgentStoreError(`${CHAT_FILES_DIR} is not a folder`, 'refused');
    await mkdir(rootDir, { recursive: true });
    await writeFile(join(rootDir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined);
  }
  await driver.put(folder, relPath, data, { mime: chatFileMime(name) });

  if (meta?.ws) {
    const isImg = isChatImage(name);
    const dims = isImg ? imageDimensions(data, ext) : undefined;
    const sha256 = createHash('sha256').update(data).digest('hex');
    const thumbPath = isImg ? await generateThumbIfPossible(folder, relPath, shard, name) : undefined;
    db()
      .prepare(
        `INSERT OR REPLACE INTO chat_files
          (name, ws, channel, msg_id, uploader, original_name, rel_path, thumb_path, mime, size, width, height, sha256, created_at)
         VALUES (?, ?, '', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        name,
        meta.ws,
        meta.uploader ?? '',
        original.slice(0, 120),
        relPath,
        thumbPath ?? null,
        chatFileMime(name),
        data.length,
        dims?.width ?? null,
        dims?.height ?? null,
        sha256,
        now
      );
  }
  return name;
}

export function getChatFileMeta(name: string): ChatFileRecord | undefined {
  if (!CHAT_FILE_NAME.test(name)) return undefined;
  const row = db().prepare('SELECT * FROM chat_files WHERE name = ?').get(name);
  if (!row) return undefined;
  return {
    name: row.name as string,
    ws: row.ws as string,
    channel: row.channel as string,
    ...(row.msg_id ? { msgId: row.msg_id as string } : {}),
    uploader: row.uploader as string,
    originalName: row.original_name as string,
    relPath: row.rel_path as string,
    ...(row.thumb_path ? { thumbPath: row.thumb_path as string } : {}),
    mime: row.mime as string,
    size: Number(row.size),
    ...(typeof row.width === 'number' ? { width: row.width } : {}),
    ...(typeof row.height === 'number' ? { height: row.height } : {}),
    sha256: row.sha256 as string,
    createdAt: Number(row.created_at),
  };
}

export function attachChatFiles(wsId: string, channel: string, msgId: string, names: string[]): void {
  if (!names.length) return;
  const stmt = db().prepare('UPDATE chat_files SET channel = ?, msg_id = ? WHERE name = ? AND ws = ?');
  for (const name of names) stmt.run(channel, msgId, name, wsId);
}

export function listWorkspaceFiles(wsId: string, channel?: string, limit = 100): ChatFileRecord[] {
  const cap = Math.max(1, Math.min(200, limit));
  const rows = channel
    ? db()
        .prepare(
          'SELECT * FROM chat_files WHERE ws = ? AND channel = ? AND msg_id IS NOT NULL ORDER BY created_at DESC LIMIT ?'
        )
        .all(wsId, channel, cap)
    : db()
        .prepare('SELECT * FROM chat_files WHERE ws = ? AND msg_id IS NOT NULL ORDER BY created_at DESC LIMIT ?')
        .all(wsId, cap);
  return rows.map((row) => ({
    name: row.name as string,
    ws: row.ws as string,
    channel: row.channel as string,
    ...(row.msg_id ? { msgId: row.msg_id as string } : {}),
    uploader: row.uploader as string,
    originalName: row.original_name as string,
    relPath: row.rel_path as string,
    ...(row.thumb_path ? { thumbPath: row.thumb_path as string } : {}),
    mime: row.mime as string,
    size: Number(row.size),
    ...(typeof row.width === 'number' ? { width: row.width } : {}),
    ...(typeof row.height === 'number' ? { height: row.height } : {}),
    sha256: row.sha256 as string,
    createdAt: Number(row.created_at),
  }));
}

export async function sweepOrphanChatFiles(folder: string, wsId: string, maxAgeMs = 24 * 3600_000): Promise<number> {
  const cutoff = Date.now() - maxAgeMs;
  const rows = db()
    .prepare('SELECT name, rel_path, thumb_path FROM chat_files WHERE ws = ? AND msg_id IS NULL AND created_at < ?')
    .all(wsId, cutoff);
  let removed = 0;
  const driver = getStorageDriver();
  const del = db().prepare('DELETE FROM chat_files WHERE name = ?');
  for (const r of rows) {
    await driver.remove(folder, r.rel_path as string);
    if (r.thumb_path) await driver.remove(folder, r.thumb_path as string);
    del.run(r.name);
    removed++;
  }
  return removed;
}

/** A stored file by name, or undefined. Resolves sharded `rel_path` from DB or falls back to legacy flat path. */
export async function chatFileInfo(
  folder: string,
  name: string
): Promise<
  { path: string; relPath: string; thumbPath?: string; size: number; width?: number; height?: number } | undefined
> {
  if (!CHAT_FILE_NAME.test(name)) return undefined;
  const driver = getStorageDriver();
  const meta = getChatFileMeta(name);
  const relPath = meta?.relPath ?? `${CHAT_FILES_DIR}/${name}`;
  const st = await driver.stat(folder, relPath);
  if (st) {
    return {
      path: st.path,
      relPath,
      thumbPath: meta?.thumbPath,
      size: st.size,
      width: meta?.width,
      height: meta?.height,
    };
  }
  // Fallback to flat path if DB metadata pointed elsewhere
  if (meta?.relPath) {
    const flatRel = `${CHAT_FILES_DIR}/${name}`;
    const flatSt = await driver.stat(folder, flatRel);
    if (flatSt)
      return {
        path: flatSt.path,
        relPath: flatRel,
        thumbPath: meta.thumbPath,
        size: flatSt.size,
        width: meta.width,
        height: meta.height,
      };
  }
  return undefined;
}

export async function readChatFile(
  folder: string,
  name: string,
  opts?: { thumb?: boolean }
): Promise<Buffer | undefined> {
  const info = await chatFileInfo(folder, name);
  if (!info) return undefined;
  const driver = getStorageDriver();
  if (opts?.thumb && info.thumbPath) {
    const thumbBuf = await driver.get(folder, info.thumbPath);
    if (thumbBuf) return thumbBuf;
  }
  return driver.get(folder, info.relPath);
}
