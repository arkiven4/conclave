/**
 * Android OTA route tests (src/web/routes/android-ota-routes.ts) via app.inject().
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerAndroidOtaRoutes } from '../../src/web/routes/android-ota-routes.js';
import { AndroidUpdate } from '../../src/web/sse-events.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';

function buildMultipart(fields: Record<string, string>, fileName: string, fileContent: Buffer): {
  body: Buffer;
  contentType: string;
} {
  const boundary = '----conclaveOtaBoundary7f3a';
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
        'utf8'
      )
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/vnd.android.package-archive\r\n\r\n`,
      'utf8'
    )
  );
  chunks.push(fileContent);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

describe('android OTA routes', () => {
  let app: FastifyInstance;
  let dataDir: string;
  let prevDataDir: string | undefined;
  let broadcast: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    prevDataDir = process.env.CONCLAVE_DATA_DIR;
    dataDir = mkdtempSync(join(tmpdir(), 'conclave-android-ota-'));
    process.env.CONCLAVE_DATA_DIR = dataDir;

    app = Fastify({ logger: false });
    await app.register(fastifyMultipart, { limits: { fileSize: 150 * 1024 * 1024, files: 1, fields: 8 } });
    app.addHook('preSerialization', (req, reply, payload: unknown, done) => {
      if (!req.url.startsWith('/api')) return done(null, payload);
      if (payload === null || typeof payload !== 'object') return done(null, payload);
      const p = payload as { success?: unknown; errorCode?: unknown };
      if (p.success === false) {
        if (reply.statusCode === 200 && typeof p.errorCode === 'string') {
          reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
        }
        return done(null, payload);
      }
      if (p.success === true) return done(null, payload);
      return done(null, { success: true, data: payload });
    });
    installRouteErrorHandler(app);

    broadcast = vi.fn();
    registerAndroidOtaRoutes(app, { broadcast } as never);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    if (prevDataDir === undefined) delete process.env.CONCLAVE_DATA_DIR;
    else process.env.CONCLAVE_DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('returns null version and 404 apk before any upload', async () => {
    const vRes = await app.inject({ method: 'GET', url: '/api/android/version' });
    expect(vRes.statusCode).toBe(200);
    expect(vRes.json()).toEqual({ success: true, data: null });

    const aRes = await app.inject({ method: 'GET', url: '/api/android/apk' });
    expect(aRes.statusCode).toBe(404);
  });

  it('rejects non-APK payloads without PK zip magic', async () => {
    const { body, contentType } = buildMultipart(
      { versionCode: '2', versionName: '0.2.0' },
      'bad.apk',
      Buffer.from('not-an-apk', 'utf8')
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/android/apk',
      headers: { 'content-type': contentType },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('uploads, serves with ETag/304, broadcasts SSE, and deletes OTA APK', async () => {
    const fakeApk = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('conclave-apk-body')]);
    const expectedSha = createHash('sha256').update(fakeApk).digest('hex');

    const { body, contentType } = buildMultipart(
      { versionCode: '2', versionName: '0.2.0', releaseNotes: 'OTA support' },
      'conclave.apk',
      fakeApk
    );
    const up = await app.inject({
      method: 'POST',
      url: '/api/android/apk',
      headers: { 'content-type': contentType },
      payload: body,
    });
    expect(up.statusCode).toBe(200);
    const upJson = up.json();
    expect(upJson.success).toBe(true);
    expect(upJson.data).toMatchObject({
      versionCode: 2,
      versionName: '0.2.0',
      sha256: expectedSha,
      sizeBytes: fakeApk.length,
      releaseNotes: 'OTA support',
    });
    expect(broadcast).toHaveBeenCalledWith(AndroidUpdate, expect.objectContaining({ versionCode: 2 }));

    const ver = await app.inject({ method: 'GET', url: '/api/android/version' });
    expect(ver.statusCode).toBe(200);
    expect(ver.json().data.sha256).toBe(expectedSha);

    const dl = await app.inject({ method: 'GET', url: '/api/android/apk' });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(dl.headers['etag']).toBe(`"${expectedSha}"`);
    expect(Buffer.compare(dl.rawPayload, fakeApk)).toBe(0);

    const notMod = await app.inject({
      method: 'GET',
      url: '/api/android/apk',
      headers: { 'if-none-match': `"${expectedSha}"` },
    });
    expect(notMod.statusCode).toBe(304);

    const del = await app.inject({ method: 'DELETE', url: '/api/android/apk' });
    expect(del.statusCode).toBe(200);

    const after = await app.inject({ method: 'GET', url: '/api/android/version' });
    expect(after.json()).toEqual({ success: true, data: null });
  });
});
