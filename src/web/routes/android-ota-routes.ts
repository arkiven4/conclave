/**
 * @fileoverview Self-hosted Android APK OTA routes.
 *
 * - GET    /api/android/version  latest published APK manifest (or null)
 * - GET    /api/android/apk      stream the APK binary (ETag + Content-Length)
 * - POST   /api/android/apk      admin-only multipart upload (`file`, `versionCode`, `versionName`, `releaseNotes?`)
 * - DELETE /api/android/apk      admin-only remove published APK
 *
 * Storage lives under `dataPath('android-ota')` (`manifest.json` + `conclave.apk`)
 * so `CONCLAVE_DATA_DIR` / `CONCLAVE_INSTANCE` isolation applies automatically.
 */

import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { MultipartValue } from '@fastify/multipart';
import { z } from 'zod';
import { dataPath } from '../../config/instance.js';
import { ApiErrorCode, createErrorResponse, getErrorMessage } from '../../types.js';
import { requireAdmin } from '../route-helpers.js';
import type { EventPort } from '../ports/index.js';
import { AndroidUpdate } from '../sse-events.js';

const MAX_APK_BYTES = 150 * 1024 * 1024; // 150 MB
const APK_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04

export interface AndroidOtaManifest {
  versionCode: number;
  versionName: string;
  sha256: string;
  sizeBytes: number;
  releaseNotes: string;
  uploadedAt: number;
}

const UploadFieldsSchema = z.object({
  versionCode: z.coerce.number().int().min(1).max(2_147_483_647),
  versionName: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[0-9A-Za-z._+-]+$/, 'versionName contains invalid characters'),
  releaseNotes: z.string().trim().max(2000).optional().default(''),
});

function otaDir(): string {
  return dataPath('android-ota');
}

function manifestPath(): string {
  return join(otaDir(), 'manifest.json');
}

function apkPath(): string {
  return join(otaDir(), 'conclave.apk');
}

async function readManifest(): Promise<AndroidOtaManifest | null> {
  const mPath = manifestPath();
  const aPath = apkPath();
  if (!existsSync(mPath) || !existsSync(aPath)) return null;
  try {
    const raw = await fs.readFile(mPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<AndroidOtaManifest>;
    if (
      typeof parsed.versionCode !== 'number' ||
      typeof parsed.versionName !== 'string' ||
      typeof parsed.sha256 !== 'string' ||
      typeof parsed.sizeBytes !== 'number'
    ) {
      return null;
    }
    return {
      versionCode: parsed.versionCode,
      versionName: parsed.versionName,
      sha256: parsed.sha256,
      sizeBytes: parsed.sizeBytes,
      releaseNotes: typeof parsed.releaseNotes === 'string' ? parsed.releaseNotes : '',
      uploadedAt: typeof parsed.uploadedAt === 'number' ? parsed.uploadedAt : 0,
    };
  } catch {
    return null;
  }
}

function fieldString(fields: Record<string, unknown>, key: string): string | undefined {
  const entry = fields[key];
  if (!entry || Array.isArray(entry)) return undefined;
  const val = (entry as MultipartValue).value;
  return typeof val === 'string' ? val : undefined;
}

export function registerAndroidOtaRoutes(app: FastifyInstance, ctx: EventPort): void {
  app.get('/api/android/version', async () => {
    const manifest = await readManifest();
    return { success: true, data: manifest };
  });

  app.get('/api/android/apk', async (req, reply) => {
    const manifest = await readManifest();
    if (!manifest) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'No Android APK has been published yet');
    }
    const aPath = apkPath();
    let size: number;
    try {
      size = (await fs.stat(aPath)).size;
    } catch {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'Android APK file is missing');
    }

    const etag = `"${manifest.sha256}"`;
    if (req.headers['if-none-match'] === etag) {
      reply.code(304);
      return reply.send();
    }

    reply.header('Content-Type', 'application/vnd.android.package-archive');
    reply.header('Content-Disposition', `attachment; filename="conclave-${manifest.versionName}.apk"`);
    reply.header('Content-Length', String(size));
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'no-cache');
    return reply.send(createReadStream(aPath));
  });

  app.post('/api/android/apk', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    if (req.headers['x-conclave-parent-session']) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Agents cannot publish Android OTA builds');
    }
    const contentType = req.headers['content-type'] ?? '';
    if (!contentType.includes('multipart/form-data')) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'Expected multipart/form-data');
    }

    let part: import('@fastify/multipart').MultipartFile | undefined;
    try {
      part = await req.file({ limits: { fileSize: MAX_APK_BYTES, files: 1, fields: 8 } });
    } catch (err) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, getErrorMessage(err) || 'Invalid multipart payload');
    }
    if (!part) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'Missing APK file part');
    }

    const dir = otaDir();
    await fs.mkdir(dir, { recursive: true });
    const tmpApk = join(dir, `conclave.apk.tmp-${process.pid}-${Date.now()}`);
    const hash = createHash('sha256');
    let sizeBytes = 0;
    const headerChunks: Buffer[] = [];
    let headerLen = 0;

    const inspector = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        sizeBytes += chunk.length;
        hash.update(chunk);
        if (headerLen < APK_MAGIC.length) {
          const slice = chunk.subarray(0, APK_MAGIC.length - headerLen);
          headerChunks.push(slice);
          headerLen += slice.length;
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(part.file, inspector, createWriteStream(tmpApk));
      if (part.file.truncated) {
        await fs.rm(tmpApk, { force: true });
        reply.code(413);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'APK exceeds maximum size (150 MB)');
      }

      const magic = Buffer.concat(headerChunks);
      if (magic.length < APK_MAGIC.length || !magic.subarray(0, 4).equals(APK_MAGIC)) {
        await fs.rm(tmpApk, { force: true });
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'Invalid APK file (expected ZIP/APK archive)');
      }

      const parsed = UploadFieldsSchema.safeParse({
        versionCode: fieldString(part.fields, 'versionCode'),
        versionName: fieldString(part.fields, 'versionName'),
        releaseNotes: fieldString(part.fields, 'releaseNotes'),
      });
      if (!parsed.success) {
        await fs.rm(tmpApk, { force: true });
        reply.code(400);
        return createErrorResponse(
          ApiErrorCode.INVALID_INPUT,
          parsed.error.issues[0]?.message ?? 'Invalid versionCode or versionName'
        );
      }

      const manifest: AndroidOtaManifest = {
        versionCode: parsed.data.versionCode,
        versionName: parsed.data.versionName,
        sha256: hash.digest('hex'),
        sizeBytes,
        releaseNotes: parsed.data.releaseNotes,
        uploadedAt: Date.now(),
      };

      const tmpManifest = `${manifestPath()}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmpManifest, JSON.stringify(manifest, null, 2), 'utf8');
      await fs.rename(tmpApk, apkPath());
      await fs.rename(tmpManifest, manifestPath());

      ctx.broadcast(AndroidUpdate, manifest);
      return { success: true, data: manifest };
    } catch (err) {
      await fs.rm(tmpApk, { force: true }).catch(() => {});
      throw err;
    }
  });

  app.delete('/api/android/apk', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    if (req.headers['x-conclave-parent-session']) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Agents cannot delete Android OTA builds');
    }
    await Promise.all([fs.rm(manifestPath(), { force: true }), fs.rm(apkPath(), { force: true })]);
    return { success: true };
  });
}
