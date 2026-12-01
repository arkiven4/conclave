/**
 * @fileoverview Logins for callers that are not a person at a browser, in multi-user mode.
 *
 * 1. **Agent panes.** A local session's pane gets `CONCLAVE_AGENT_TOKEN_FILE`, a 0600 file in the
 *    data dir holding HMAC-SHA256(instance key, session id). Clients (`conclave mcp`, `conclave agent`)
 *    send it as `X-Conclave-Agent-Token` beside `X-Conclave-Parent-Session`; the server recomputes the
 *    HMAC, so nothing per session is stored and a restart changes nothing. The call is signed in as
 *    the session's owner, re-read live (a disabled user fails). The token is never on a command line
 *    (CLAUDE.md: secrets never ride the pane command).
 *    Honest limit: every session runs as the same OS account, which can read the key file, so this
 *    proves "a local Conclave pane", not "this exact session". It replaces a shared password, it is
 *    not a sandbox.
 * 2. **In-process calls** (`app.inject` from the delegation runtime): a random token that lives only
 *    in this process's memory, accepted as the first enabled admin.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dataPath } from '../config/instance.js';

export const INTERNAL_HEADER = 'x-conclave-internal';
export const AGENT_TOKEN_HEADER = 'x-conclave-agent-token';

const internalToken = randomBytes(32).toString('hex');

/** Header for this process's own `app.inject` calls. Never sent anywhere else. */
export function internalHeader(): Record<string, string> {
  return { [INTERNAL_HEADER]: internalToken };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function isInternalToken(value: unknown): boolean {
  return typeof value === 'string' && safeEqual(value, internalToken);
}

let key: Buffer | undefined;
function instanceKey(): Buffer {
  if (key) return key;
  const path = dataPath('agent-key');
  try {
    key = Buffer.from(readFileSync(path, 'utf8').trim(), 'hex');
    if (key.length === 32) return key;
  } catch {
    /* first use: create below */
  }
  key = randomBytes(32);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, key.toString('hex') + '\n', { mode: 0o600 });
  chmodSync(path, 0o600);
  return key;
}

export function agentTokenFor(sessionId: string): string {
  return createHmac('sha256', instanceKey()).update(`conclave-agent\n${sessionId}`).digest('hex');
}

export function verifyAgentToken(sessionId: unknown, token: unknown): boolean {
  if (typeof sessionId !== 'string' || typeof token !== 'string' || sessionId.length < 8) return false;
  return safeEqual(token, agentTokenFor(sessionId));
}

/**
 * Writes the session's token file and returns its path, for the pane's environment. Sync on
 * purpose: it runs once per spawn, on a local data dir, inside the synchronous env builders.
 * shortcut: files of closed sessions are not swept (tiny, and the token only works for a live
 * session's id); sweep at boot if the folder ever grows.
 */
export function agentTokenFile(sessionId: string): string | undefined {
  // A failed write must never stop a session from starting; the pane just has no token.
  try {
    const dir = dataPath('agent-tokens');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, sessionId.replace(/[^a-zA-Z0-9_-]/g, '_'));
    writeFileSync(file, agentTokenFor(sessionId) + '\n', { mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
  } catch {
    return undefined;
  }
}

/** Client side: the token from `CONCLAVE_AGENT_TOKEN_FILE`, if the pane has one. */
export function readAgentToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const file = env.CONCLAVE_AGENT_TOKEN_FILE;
  if (!file) return undefined;
  try {
    return readFileSync(file, 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}
