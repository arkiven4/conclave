/**
 * @fileoverview Conclave backup/export (REFERENCE_COVERAGE audit 3): the whole `agents/` store (profiles,
 * SOUL, memory, USER.md, project memory, skills with their versions and references, session map,
 * learned feed) as one JSON bundle of text files, and a restore that only ADDS files: an existing file is
 * never overwritten, so a restore can never destroy current state. Session snapshots are left out (they are
 * rebuilt at every launch). Human only (the routes check it): a bundle holds every memory entry.
 */
import fs from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { AgentStoreError, agentsRoot, serialized, writeFileAtomic } from './agent-store.js';

export const BACKUP_VERSION = 1;
const MAX_FILES = 5000;
const MAX_BYTES = 50 * 1024 * 1024;
/** Relative path of a stored text file: no `..`, no absolute path, at most 7 levels. */
export const BACKUP_PATH_PATTERN =
  /^(?:[A-Za-z0-9_.][A-Za-z0-9._-]*\/){0,6}[A-Za-z0-9_][A-Za-z0-9._-]*\.(?:md|json|jsonl|yaml)$/;
const SKIP_TOP = new Set(['_snapshots']);

export interface AgentBackup {
  version: number;
  createdAt: number;
  files: Record<string, string>;
}

export async function exportAgents(): Promise<AgentBackup> {
  const root = agentsRoot();
  const files: Record<string, string> = {};
  let bytes = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return; // no store yet
    }
    for (const e of entries) {
      const abs = join(dir, e.name);
      const rel = relative(root, abs).split(sep).join('/');
      if (e.isSymbolicLink()) continue; // never follow out of the store
      if (e.isDirectory()) {
        if (!(dir === root && SKIP_TOP.has(e.name))) await walk(abs);
        continue;
      }
      if (!e.isFile() || !BACKUP_PATH_PATTERN.test(rel)) continue;
      const text = await fs.readFile(abs, 'utf-8');
      bytes += text.length;
      if (Object.keys(files).length >= MAX_FILES || bytes > MAX_BYTES)
        throw new AgentStoreError('The agents store is too large to export in one bundle', 'refused');
      files[rel] = text;
    }
  };
  await walk(root);
  return { version: BACKUP_VERSION, createdAt: Date.now(), files };
}

function validPath(rel: string): boolean {
  return (
    BACKUP_PATH_PATTERN.test(rel) &&
    !rel.split('/').some((p) => p === '..' || p === '.') &&
    !SKIP_TOP.has(rel.split('/')[0])
  );
}

async function throughLink(root: string, rel: string): Promise<boolean> {
  const parts = rel.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const st = await fs.lstat(join(root, ...parts.slice(0, i))).catch(() => undefined);
    if (!st) return false; // the rest does not exist yet: mkdir creates plain folders
    if (!st.isDirectory()) return true;
  }
  return false;
}

/** Writes every file of the bundle that does not exist yet. Refuses the whole bundle on one bad path. */
export async function restoreAgents(b: AgentBackup): Promise<{ written: string[]; skipped: string[] }> {
  if (b.version !== BACKUP_VERSION) throw new AgentStoreError(`Unknown backup version ${b.version}`, 'invalid');
  const names = Object.keys(b.files);
  if (names.length > MAX_FILES) throw new AgentStoreError('Too many files in the bundle', 'invalid');
  const bad = names.find((n) => !validPath(n) || typeof b.files[n] !== 'string');
  if (bad) throw new AgentStoreError(`Invalid file in bundle: ${bad.slice(0, 120)}`, 'invalid');
  return serialized(async () => {
    const root = agentsRoot();
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const written: string[] = [];
    const skipped: string[] = [];
    for (const rel of names) {
      const abs = join(root, ...rel.split('/'));
      const exists = await fs.lstat(abs).then(
        () => true,
        () => false
      );
      if (exists) {
        skipped.push(rel);
        continue;
      }
      // A symlinked folder inside the store must not carry the write (or a mkdir) out of it.
      if (await throughLink(root, rel)) {
        skipped.push(rel);
        continue;
      }
      await writeFileAtomic(abs, b.files[rel]);
      written.push(rel);
    }
    return { written, skipped };
  });
}
