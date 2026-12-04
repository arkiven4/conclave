/**
 * @fileoverview Multi-user mode gating + limits (opt-in, off by default).
 *
 * Multi-user mode is enabled by `conclave web --multiuser` (which sets
 * `CONCLAVE_MULTIUSER=1`) or the env var directly. When OFF, behavior is
 * byte-identical to today: `users.json` is never read and all ownership scoping
 * is bypassed. Everything here is per-instance like the rest of Conclave: a beta
 * instance (`CONCLAVE_INSTANCE=beta`) has its own `users.json` via `dataPath()`,
 * and its user spaces live under the same shared `~/conclave-users` as prod (like
 * `~/conclave-cases`), unless `CONCLAVE_USER_SPACES_DIR` overrides it.
 *
 * See `docs/multi-user-plan.md` sections 3, 4.2, and 11.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { getLicenseStatus, isLicenseEnforced } from './license.js';
import { MAX_CONCURRENT_SESSIONS } from './map-limits.js';

/**
 * Whether multi-user mode is active. Read from the environment each call so it is
 * stable for the process lifetime (env does not change after boot) and trivially
 * overridable in tests. Accepts `1` or `true`.
 */
export function isMultiUserMode(): boolean {
  const v = process.env.CONCLAVE_MULTIUSER;
  return v === '1' || v === 'true';
}

/**
 * Whether this instance runs as a Hub-only coordinator (`CONCLAVE_HUB_ONLY=1` or `true`).
 * Blocks `host: 'local'` workspaces and non-remote `/api/sessions` creation so agents
 * only run on Member machines.
 */
export function isHubOnlyMode(): boolean {
  const v = process.env.CONCLAVE_HUB_ONLY;
  return v === '1' || v === 'true';
}

/**
 * Root of per-user spaces: `~/conclave-users` (sibling of `~/conclave-cases`).
 * Overridable via `CONCLAVE_USER_SPACES_DIR` (used by tests). Resolved lazily so a
 * test can point it at a temp dir before the first call.
 */
export function getUserSpacesDir(): string {
  return process.env.CONCLAVE_USER_SPACES_DIR || join(homedir(), 'conclave-users');
}

/** Absolute path to a user's top-level space: `<USER_SPACES_DIR>/<username>[/segments]`. */
export function userSpacePath(username: string, ...segments: string[]): string {
  return join(getUserSpacesDir(), username, ...segments);
}

/** Absolute path to a user's cases dir: `<USER_SPACES_DIR>/<username>/cases`. */
export function userCasesDir(username: string): string {
  return join(getUserSpacesDir(), username, 'cases');
}

/**
 * Maximum number of user accounts.
 * - Active Pro/Team/Cloud license sets the user cap (unless `CONCLAVE_MAX_USERS` is lower).
 * - With `CONCLAVE_LICENSE_ENFORCE=1` and no active license, capped at 1 (Free tier).
 * - Otherwise defaults to 25 (or `CONCLAVE_MAX_USERS`).
 */
export function maxUsers(): number {
  const lic = getLicenseStatus();
  const envN = Number(process.env.CONCLAVE_MAX_USERS);
  const hasEnv = Number.isInteger(envN) && envN > 0;
  if (isLicenseEnforced()) {
    const licCap = lic.active ? lic.maxUsers : 1;
    return hasEnv ? Math.min(envN, licCap) : licCap;
  }
  if (hasEnv) return envN;
  if (lic.active) return lic.maxUsers;
  return 25;
}

/**
 * Per-user concurrent-session cap (the fairness lever). Defaults to half the
 * global cap; overridable via `CONCLAVE_MAX_SESSIONS_PER_USER`. The global cap
 * (MAX_CONCURRENT_SESSIONS) still applies on top and is shared across users.
 */
export function maxSessionsPerUser(): number {
  const n = Number(process.env.CONCLAVE_MAX_SESSIONS_PER_USER);
  if (Number.isInteger(n) && n > 0) return n;
  return Math.max(1, Math.floor(MAX_CONCURRENT_SESSIONS / 2));
}
