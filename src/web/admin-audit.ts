/**
 * @fileoverview Append-only admin audit log (~/.conclave/admin-audit.jsonl).
 *
 * Every user-management action (create/patch/reset/delete/logout/assign) writes one
 * JSON line: timestamp, acting admin, action, target, request IP. Same idiom as
 * session-lifecycle.jsonl. Best-effort: a write failure never blocks the action.
 */

import fs from 'node:fs/promises';
import { dataPath } from '../config/instance.js';

export interface AdminAuditEntry {
  ts: number;
  admin: string;
  action: string;
  target?: string;
  ip?: string;
  detail?: Record<string, unknown>;
}

export async function appendAdminAudit(entry: Omit<AdminAuditEntry, 'ts'>): Promise<void> {
  try {
    const line = JSON.stringify({ ts: Date.now(), ...entry }) + '\n';
    await fs.appendFile(dataPath('admin-audit.jsonl'), line, { mode: 0o600 });
  } catch {
    /* best-effort audit; never block the action */
  }
}

export async function readAdminAudit(limit = 500): Promise<AdminAuditEntry[]> {
  try {
    const raw = await fs.readFile(dataPath('admin-audit.jsonl'), 'utf8');
    const lines = raw.trim().split('\n').filter(Boolean);
    const entries: AdminAuditEntry[] = [];
    for (let i = Math.max(0, lines.length - limit); i < lines.length; i++) {
      try {
        entries.push(JSON.parse(lines[i]) as AdminAuditEntry);
      } catch {
        /* skip malformed line */
      }
    }
    return entries;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}
