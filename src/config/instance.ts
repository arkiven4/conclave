/**
 * @fileoverview Per-instance isolation: data directory + tmux socket.
 *
 * Codeman keeps all runtime state under `~/.codeman` and runs its tmux sessions
 * on a dedicated socket (`tmux -L codeman`). Both are PROCESS-WIDE and SHARED by
 * every Codeman instance on the machine — so a second instance pointed at the
 * same socket will discover and attach to the first instance's live sessions,
 * and two instances sharing `~/.codeman/state.json` will clobber each other.
 *
 * To let a beta build coexist with a production one, this module derives both
 * the data dir and the tmux socket from a single "instance" name:
 *   - default (unset/empty) → `~/.codeman`      + `tmux -L codeman`        (prod layout)
 *   - `CODEMAN_INSTANCE=beta` → `~/.codeman-beta` + `tmux -L codeman-beta`
 *   - `CODEMAN_INSTANCE=foo`  → `~/.codeman-foo`  + `tmux -L codeman-foo`
 *
 * The DEFAULT is the production layout so this is safe to ship to master: an
 * existing install keeps reading `~/.codeman`. To run a beta ALONGSIDE prod,
 * launch it with `CODEMAN_INSTANCE=beta` (and a distinct port, see below) —
 * `scripts/run-beta.sh` does both. The port is unrelated to the instance and is
 * set separately via `--port` / `CODEMAN_PORT` (see `src/cli.ts`).
 *
 * Individual overrides still win: `CODEMAN_DATA_DIR` (absolute data dir) and
 * `CODEMAN_TMUX_SOCKET` (socket name, validated in tmux-manager).
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

/**
 * Instance name. Empty string (the default) = production layout (`~/.codeman`,
 * `-L codeman`), so this is safe on master and existing installs are untouched.
 * Set `CODEMAN_INSTANCE=beta` (e.g. via `scripts/run-beta.sh`) to run an
 * isolated beta alongside prod.
 */
export const CODEMAN_INSTANCE = process.env.CODEMAN_INSTANCE ?? '';

const INSTANCE_SUFFIX = CODEMAN_INSTANCE ? `-${CODEMAN_INSTANCE}` : '';

/**
 * Conclave rename step 2: the data dir is `~/.conclave[-<instance>]` and the tmux socket
 * `conclave[-<instance>]`. An install that still has only the old `~/.codeman[-<instance>]` keeps
 * the old dir AND socket together (never one without the other, or the server would look for
 * its live panes on the wrong socket) until `migrateLegacyLayout()` moves it.
 */
const NEW_DIR = () => join(homedir(), `.conclave${INSTANCE_SUFFIX}`);
const OLD_DIR = () => join(homedir(), `.codeman${INSTANCE_SUFFIX}`);
const NEW_SOCKET = `conclave${INSTANCE_SUFFIX}`;
const OLD_SOCKET = `codeman${INSTANCE_SUFFIX}`;

let _legacy: boolean | undefined;
/** Decided once per process (the data dir is created on first use, which would change the answer). */
/**
 * Files only Conclave writes. A `~/.codeman[-x]` without any of them, or with Codeman's installer
 * checkout (`app/`), belongs to a real Codeman: Conclave never moves it, never reads it and never
 * uses its tmux socket (it would attach to that Codeman's live sessions).
 */
const CONCLAVE_MARKERS = ['agents', 'workspaces.json', 'member.json', 'hub-members.json'];
export function holdsConclaveData(dir: string): boolean {
  return !existsSync(join(dir, 'app')) && CONCLAVE_MARKERS.some((m) => existsSync(join(dir, m)));
}

export function legacyLayoutActive(): boolean {
  if (_legacy === undefined)
    _legacy = !process.env.CODEMAN_DATA_DIR && !existsSync(NEW_DIR()) && holdsConclaveData(OLD_DIR());
  return _legacy;
}

/**
 * One-shot move of `~/.codeman[-x]` to `~/.conclave[-x]`, called by the server before it reads any
 * state. Refused while a tmux server still runs on the old socket: its panes would be orphaned
 * (they cannot move sockets), so the old layout stays in use until those sessions are closed.
 * Returns what happened, for the startup log.
 */
export function migrateLegacyLayout(): 'none' | 'moved' | 'kept-live-sessions' | 'failed' {
  if (process.env.VITEST || !legacyLayoutActive()) return 'none';
  const live = spawnSync('tmux', ['-L', OLD_SOCKET, 'list-sessions'], { stdio: 'ignore', timeout: 5000 });
  if (live.status === 0) return 'kept-live-sessions';
  // A server already running on the old folder (detached start) keeps it until it stops.
  try {
    const pid = Number(readFileSync(join(OLD_DIR(), 'web.pid'), 'utf8').trim());
    if (pid > 1) {
      process.kill(pid, 0);
      return 'kept-live-sessions';
    }
  } catch {
    /* no pidfile, or that process is gone */
  }
  try {
    renameSync(OLD_DIR(), NEW_DIR());
    _legacy = false;
    return 'moved';
  } catch {
    return 'failed';
  }
}

/** Default tmux socket for this instance. `CODEMAN_TMUX_SOCKET` still overrides. */
export function defaultTmuxSocket(): string {
  return legacyLayoutActive() ? OLD_SOCKET : NEW_SOCKET;
}

/** Characters tmux accepts in a `-L` socket name. */
export const SAFE_TMUX_SOCKET_PATTERN = /^[a-zA-Z0-9_.-]+$/;

/**
 * This instance's tmux socket: the `CODEMAN_TMUX_SOCKET` override when it is a
 * safe name, else the instance default. Every process that runs `tmux -L` has
 * to resolve it through here (the server via TmuxManager, the TUI for its
 * degraded-mode listing), or a beta instance ends up driving prod's sessions.
 */
export function resolveTmuxSocketName(): string {
  const raw = process.env.CODEMAN_TMUX_SOCKET;
  if (raw !== undefined && SAFE_TMUX_SOCKET_PATTERN.test(raw)) return raw;
  return defaultTmuxSocket();
}

let _ensured = false;

/**
 * Absolute path to this instance's data directory (created on first use). All
 * persisted state (`state.json`, `mux-sessions.json`, settings, push keys,
 * lifecycle log, screenshots, certs, …) lives here.
 */
export function getDataDir(): string {
  const dir = process.env.CODEMAN_DATA_DIR || (legacyLayoutActive() ? OLD_DIR() : NEW_DIR());
  if (!_ensured) {
    try {
      mkdirSync(dir, { recursive: true });
      _ensured = true;
    } catch {
      /* best-effort; individual writers also mkdir as needed */
    }
  }
  return dir;
}

/** Join one or more segments onto this instance's data directory. */
export function dataPath(...segments: string[]): string {
  return join(getDataDir(), ...segments);
}
