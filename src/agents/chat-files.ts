/**
 * @fileoverview Files shared in Conclave chat (BRAINSTORM L step 4f). A file goes into the
 * workspace's main folder under `.conclave-files/`, so the workspace's agents can read it by a path
 * relative to their working folder. The folder ignores itself in git with a `.gitignore` of `*`,
 * written once with `wx` (never overwritten).
 *
 * Admission is the prompt-upload rule (session-routes.ts): images and a curated document list,
 * each judged on its BYTES (`imageMagicMatchesExt`), never on the name or MIME type the browser
 * sends. Nothing that runs (html, svg, scripts) is accepted, and every file is served back as an
 * attachment with nosniff, images alone inline.
 */

import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { AgentStoreError } from './agent-store.js';
import { ALLOWED_DOCUMENT_EXTS, imageMagicMatchesExt } from '../web/routes/session-routes.js';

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

export function chatFileMime(name: string): string {
  const ext = extname(name).toLowerCase();
  return IMAGE_MIME[ext] ?? DOC_MIME[ext] ?? 'text/plain; charset=utf-8';
}
export const isChatImage = (name: string) => extname(name).toLowerCase() in IMAGE_MIME;

function allowedExt(ext: string): boolean {
  return ext in IMAGE_MIME || ALLOWED_DOCUMENT_EXTS.has(ext);
}

/** Stores one upload; returns the stored name (the browser never names a path). */
export async function saveChatFile(folder: string, original: string, data: Buffer, now = Date.now()): Promise<string> {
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
  const dir = join(folder, CHAT_FILES_DIR);
  const st = await lstat(dir).catch(() => undefined);
  if (st && !st.isDirectory()) throw new AgentStoreError(`${CHAT_FILES_DIR} is not a folder`, 'refused');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined);
  await writeFile(join(dir, name), data, { flag: 'wx', mode: 0o644 });
  return name;
}

/** A stored file by name, or undefined. Refuses anything but a plain file with a stored-name shape. */
export async function chatFileInfo(folder: string, name: string): Promise<{ path: string; size: number } | undefined> {
  if (!CHAT_FILE_NAME.test(name)) return undefined;
  const path = join(folder, CHAT_FILES_DIR, name);
  const st = await lstat(path).catch(() => undefined);
  return st?.isFile() ? { path, size: st.size } : undefined;
}

export async function readChatFile(folder: string, name: string): Promise<Buffer | undefined> {
  const info = await chatFileInfo(folder, name);
  return info ? readFile(info.path) : undefined;
}
