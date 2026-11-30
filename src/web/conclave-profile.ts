/**
 * @fileoverview Conclave per-user profiles and the setup-wizard "done" flag (BRAINSTORM P).
 *
 * One file, `conclave.json` in the data dir (0600, written tmp+rename, one write at a time). A file
 * that does not parse is never read as empty on a write path: the write is refused, so a torn or
 * hand-broken file cannot erase every profile. The "about me" text is not stored here: the admin's
 * goes to the shared USER.md memory (the routes do that), so agents read it.
 */

import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { dataPath } from '../config/instance.js';
import { AVATAR_STYLES } from '../agents/avatar.js';

export const AvatarChoiceSchema = z
  .object({
    style: z.enum(AVATAR_STYLES),
    seed: z.string().trim().min(1).max(64),
  })
  .strict();

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const ProfileSchema = z
  .object({
    displayName: z.string().trim().min(1).max(60),
    avatar: AvatarChoiceSchema,
    /** BCP 47 tag, e.g. `en`, `id`, `zh-CN`. */
    language: z
      .string()
      .regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/)
      .max(35),
    timezone: z.string().max(64).refine(validTimezone, 'Unknown time zone'),
  })
  .strict();
export type Profile = z.infer<typeof ProfileSchema>;

const FileSchema = z.object({
  setupDone: z.object({ at: z.number(), by: z.string() }).optional(),
  profiles: z.record(z.string(), ProfileSchema).default({}),
});
type ConclaveFile = z.infer<typeof FileSchema>;

export class ConclaveFileError extends Error {}

function filePath(): string {
  return dataPath('conclave.json');
}

/** Missing file = empty. Anything else that does not parse throws. */
async function readStrict(): Promise<ConclaveFile> {
  let raw: string;
  try {
    raw = await readFile(filePath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { profiles: {} };
    throw err;
  }
  const parsed = FileSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new ConclaveFileError('conclave.json is not valid; fix or remove it');
  return parsed.data;
}

/** Read side: a broken file reads as "nothing set", so the UI still loads. */
async function readLenient(): Promise<ConclaveFile> {
  try {
    return await readStrict();
  } catch {
    return { profiles: {} };
  }
}

let queue: Promise<unknown> = Promise.resolve();
function mutate<T>(fn: (f: ConclaveFile) => T): Promise<T> {
  const run = queue.then(async () => {
    const f = await readStrict();
    const result = fn(f);
    const tmp = `${filePath()}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(f, null, 2) + '\n', { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, filePath());
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

export async function isSetupDone(): Promise<boolean> {
  return !!(await readLenient()).setupDone;
}

export function markSetupDone(by: string): Promise<void> {
  return mutate((f) => {
    f.setupDone = { at: Date.now(), by };
  });
}

export async function getProfile(username: string): Promise<Profile | undefined> {
  return (await readLenient()).profiles[username];
}

export function saveProfile(username: string, profile: Profile): Promise<Profile> {
  return mutate((f) => {
    f.profiles[username] = profile;
    return profile;
  });
}
