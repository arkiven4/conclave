/**
 * @fileoverview The one credential reader `conclave attach`, `conclave tui` and
 * `conclave agent` share: env first, the data dir's `.env` as the fallback.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { basicAuthHeader, readConclaveCredentials, readConclaveEnvFile } from '../src/conclave-credentials.js';

describe('readConclaveCredentials', () => {
  let dir: string;
  const saved = { user: process.env.CONCLAVE_USERNAME, pass: process.env.CONCLAVE_PASSWORD };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'conclave-cred-'));
    delete process.env.CONCLAVE_USERNAME;
    delete process.env.CONCLAVE_PASSWORD;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    if (saved.user === undefined) delete process.env.CONCLAVE_USERNAME;
    else process.env.CONCLAVE_USERNAME = saved.user;
    if (saved.pass === undefined) delete process.env.CONCLAVE_PASSWORD;
    else process.env.CONCLAVE_PASSWORD = saved.pass;
  });

  it('falls back to the .env file, quotes and an export prefix stripped, default user admin', () => {
    const env = join(dir, '.env');
    writeFileSync(env, '# a comment\nnot an assignment\nexport CONCLAVE_PASSWORD="hunter2"\n');
    expect(readConclaveCredentials(env)).toEqual({ username: 'admin', password: 'hunter2' });
  });

  it('prefers the environment over the file', () => {
    const env = join(dir, '.env');
    writeFileSync(env, 'CONCLAVE_USERNAME=file\nCONCLAVE_PASSWORD=file-pass\n');
    process.env.CONCLAVE_USERNAME = 'envuser';
    process.env.CONCLAVE_PASSWORD = 'env-pass';
    expect(readConclaveCredentials(env)).toEqual({ username: 'envuser', password: 'env-pass' });
  });

  it('an absent file means no password, and no header to send', () => {
    const creds = readConclaveCredentials(join(dir, 'missing'));
    expect(creds).toEqual({ username: 'admin' });
    expect(basicAuthHeader(creds)).toBeUndefined();
    expect(readConclaveEnvFile(join(dir, 'missing'))).toEqual({});
  });

  it('takes an explicit environment, field by field', () => {
    const env = join(dir, '.env');
    writeFileSync(env, 'CONCLAVE_USERNAME=joe\n');
    expect(readConclaveCredentials(env, { CONCLAVE_PASSWORD: 'pw' })).toEqual({ username: 'joe', password: 'pw' });
  });

  it('builds a Basic header from a password', () => {
    expect(basicAuthHeader({ username: 'joe', password: 'pw' })).toBe(
      `Basic ${Buffer.from('joe:pw').toString('base64')}`
    );
  });
});
