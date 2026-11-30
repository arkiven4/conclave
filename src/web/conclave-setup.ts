/**
 * @fileoverview First-run admin for the Conclave UI.
 *
 * When multi-user mode starts with an empty user store, the server prints a one-time setup
 * code to its own console. The first visitor must type that code on `/setup/admin` to create
 * the admin, so a server reachable on the LAN or tailnet cannot be claimed by whoever opens it
 * first. Five wrong codes burn the code and print a new one. One claim runs at a time.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createUser, hasUsers, isValidUsername, normalizeUsername, UserStoreError } from '../user-store.js';
import { isMultiUserMode } from '../config/multiuser.js';

export const SETUP_CODE_MAX_FAILURES = 5;
export const ADMIN_PASSWORD_MIN = 10;

let code: string | null = null;
let failures = 0;
let claiming: Promise<unknown> | null = null;
let announce: (code: string) => void = (c) =>
  console.log(`\n  Conclave first run: open /setup/admin and enter this setup code: ${c}\n`);

/** Test hook: capture the printed code instead of logging it. */
export function setSetupCodeAnnouncer(fn: (code: string) => void): void {
  announce = fn;
}

function newCode(): void {
  // 10 chars from a 32-letter alphabet without look-alikes: 50 bits, typed once.
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(10);
  const raw = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  code = `${raw.slice(0, 5)}-${raw.slice(5)}`;
  failures = 0;
  announce(code);
}

/** True while the store has no users and the login screen cannot work yet. */
export async function needsAdmin(): Promise<boolean> {
  return isMultiUserMode() && !(await hasUsers());
}

/** Called once at boot: issues the code when an admin is still missing. */
export async function prepareFirstRun(): Promise<boolean> {
  if (!(await needsAdmin())) return false;
  if (!code) newCode();
  return true;
}

function codeMatches(given: string): boolean {
  if (!code) return false;
  const a = Buffer.from(given.trim().toUpperCase());
  const b = Buffer.from(code);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type ClaimResult =
  | { ok: true; username: string }
  | { ok: false; reason: 'exists' | 'bad-code' | 'invalid' | 'busy'; message: string };

/** Create the first admin. Refuses once any user exists, so it works exactly once. */
export async function claimAdmin(input: { code: string; username: string; password: string }): Promise<ClaimResult> {
  if (claiming) return { ok: false, reason: 'busy', message: 'Another setup is in progress. Try again.' };
  const run = (async (): Promise<ClaimResult> => {
    if (!(await needsAdmin())) {
      code = null;
      return { ok: false, reason: 'exists', message: 'An admin already exists. Sign in instead.' };
    }
    if (!codeMatches(input.code)) {
      failures += 1;
      if (failures >= SETUP_CODE_MAX_FAILURES) newCode();
      return { ok: false, reason: 'bad-code', message: 'Setup code is wrong. See the server console.' };
    }
    const username = normalizeUsername(input.username);
    if (!isValidUsername(username)) {
      return {
        ok: false,
        reason: 'invalid',
        message: 'Username: 2-32 lowercase letters, digits, - or _, starting with a letter or digit.',
      };
    }
    if (input.password.length < ADMIN_PASSWORD_MIN) {
      return { ok: false, reason: 'invalid', message: `Password needs at least ${ADMIN_PASSWORD_MIN} characters.` };
    }
    try {
      await createUser({ username, role: 'admin', password: input.password });
    } catch (err) {
      const message = err instanceof UserStoreError ? err.message : 'Could not save the account.';
      return { ok: false, reason: 'invalid', message };
    }
    code = null;
    return { ok: true, username };
  })();
  claiming = run;
  try {
    return await run;
  } finally {
    claiming = null;
  }
}
