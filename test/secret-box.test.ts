import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { forgetSecretKeys, openSecret, sealSecret } from '../src/secret-box.js';
import { readCustomModelHosts, writeCustomModelHosts } from '../src/custom-model-hosts.js';
import { mutateCustomModelHosts, sealStoredHostKeys } from '../src/custom-model-hosts-writer.js';

const dir = () => mkdtempSync(join(tmpdir(), 'secret-box-'));

describe('secret box', () => {
  it('seals, opens, and keeps the key file private', () => {
    const d = dir();
    const sealed = sealSecret(d, 'sk-test-123');
    expect(sealed).toMatch(/^enc:v1:/);
    expect(sealed).not.toContain('sk-test-123');
    expect(openSecret(d, sealed)).toBe('sk-test-123');
    expect(statSync(join(d, 'secret.key')).mode & 0o077).toBe(0);
    expect(openSecret(d, 'plain-legacy')).toBe('plain-legacy');
  });

  it('a sealed value under another key reads as undefined', () => {
    const sealed = sealSecret(dir(), 'sk-x');
    expect(openSecret(dir(), sealed)).toBeUndefined();
  });

  it('host store writes sealed keys and reads them back plain', async () => {
    const d = dir();
    await writeCustomModelHosts(d, [{ id: 'g', label: 'G', baseUrl: 'https://x', apiKey: 'gsk_secret' } as never]);
    expect(readFileSync(join(d, 'custom-model-hosts.json'), 'utf8')).not.toContain('gsk_secret');
    expect((await readCustomModelHosts(d))[0].apiKey).toBe('gsk_secret');
    await mutateCustomModelHosts((h) => ({ hosts: h.map((x) => ({ ...x, label: 'H' })), result: null }), d);
    expect(readFileSync(join(d, 'custom-model-hosts.json'), 'utf8')).not.toContain('gsk_secret');
    expect((await readCustomModelHosts(d))[0]).toMatchObject({ label: 'H', apiKey: 'gsk_secret' });
  });

  it('seals legacy plain keys once, and a key that no longer opens is kept on write', async () => {
    const d = dir();
    const file = join(d, 'custom-model-hosts.json');
    writeFileSync(file, JSON.stringify([{ id: 'a', label: 'A', baseUrl: 'https://x', apiKey: 'plain-key' }]));
    expect(await sealStoredHostKeys(d)).toBe(1);
    expect(readFileSync(file, 'utf8')).not.toContain('plain-key');
    expect(await sealStoredHostKeys(d)).toBe(0);
    const sealed = JSON.parse(readFileSync(file, 'utf8'))[0].apiKey;
    writeFileSync(join(d, 'secret.key'), Buffer.alloc(32, 7));
    forgetSecretKeys();
    expect((await readCustomModelHosts(d))[0].apiKey).toBeUndefined();
    await mutateCustomModelHosts((h) => ({ hosts: h, result: null }), d);
    expect(JSON.parse(readFileSync(file, 'utf8'))[0].apiKey).toBe(sealed);
  });
});
