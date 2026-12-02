/** Conclave profiles + setup flag: validation, per-user records, and a broken file is never overwritten. */
import { describe, it, expect, beforeEach } from 'vitest';
import { stat } from 'node:fs/promises';
import { dataPath } from '../src/config/instance.js';
import {
  getProfile,
  isSetupDone,
  markSetupDone,
  ProfileSchema,
  saveProfile,
  type Profile,
} from '../src/web/conclave-profile.js';
import { getDoc, putDoc, resetConclaveDbForTests } from '../src/agents/conclave-db.js';

const P: Profile = {
  displayName: 'Pras',
  avatar: { style: 'notionists', seed: 'pras' },
  language: 'id',
  timezone: 'Asia/Jakarta',
};

beforeEach(async () => {
  resetConclaveDbForTests();
});

describe('conclave profile store', () => {
  it('keeps one profile per user and the setup flag', async () => {
    expect(await isSetupDone()).toBe(false);
    await saveProfile('boss', P);
    await saveProfile('ana', { ...P, displayName: 'Ana', language: 'en' });
    await markSetupDone('boss');
    expect(await getProfile('boss')).toEqual(P);
    expect((await getProfile('ana'))?.displayName).toBe('Ana');
    expect(await getProfile('nobody')).toBeUndefined();
    expect(await isSetupDone()).toBe(true);
    expect((await stat(dataPath('conclave.db'))).mode & 0o077).toBe(0);
  });

  it('serializes concurrent writes', async () => {
    await Promise.all(['a1', 'b2', 'c3', 'd4'].map((u) => saveProfile(u, { ...P, displayName: u })));
    for (const u of ['a1', 'b2', 'c3', 'd4']) expect((await getProfile(u))?.displayName).toBe(u);
  });

  it('refuses to write over a record that does not parse', async () => {
    putDoc('profile', 'global', { profiles: 3 });
    await expect(saveProfile('boss', P)).rejects.toThrow(/not valid/);
    expect(getDoc('profile', 'global')).toEqual({ profiles: 3 });
    expect(await getProfile('boss')).toBeUndefined();
  });

  it('validates the profile', () => {
    expect(ProfileSchema.safeParse(P).success).toBe(true);
    expect(ProfileSchema.safeParse({ ...P, timezone: 'Mars/Olympus' }).success).toBe(false);
    expect(ProfileSchema.safeParse({ ...P, avatar: { style: 'fun-emoji', seed: 'x' } }).success).toBe(false);
    expect(ProfileSchema.safeParse({ ...P, language: 'en"><script>' }).success).toBe(false);
    expect(ProfileSchema.safeParse({ ...P, displayName: '' }).success).toBe(false);
    expect(ProfileSchema.safeParse({ ...P, extra: 1 }).success).toBe(false);
  });
});
