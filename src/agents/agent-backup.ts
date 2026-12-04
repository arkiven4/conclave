/**
 * @fileoverview Conclave backup/export (REFERENCE_COVERAGE audit 3): the whole agents store (profiles,
 * SOUL, memory, USER.md, project memory, skills with their versions and references, session map,
 * learned feed) as one JSON bundle of text files, and a restore that only ADDS: an existing file or record
 * is never overwritten, so a restore can never destroy current state. Profiles, the session map and the
 * learned feed live in conclave.db; the bundle carries them under their old file names
 * (`<id>/profile.json`, `_sessions.json`, `_learned.jsonl`) so bundles made before the move still restore. Session snapshots are left out (they are
 * rebuilt at every launch). Human only (the routes check it): a bundle holds every memory entry.
 */
import fs from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  AGENT_ID_PATTERN,
  AgentProfileSchema,
  type AgentProfile,
  type AgentSessionEntry,
  AgentStoreError,
  agentsRoot,
  allAgentSessions,
  listAgents,
  serialized,
  writeFileAtomic,
} from './agent-store.js';
import { CHARACTER_FILE, CharacterSchema } from './character-store.js';
import { db, tx } from './conclave-db.js';

const PROFILE_PATH = /^([a-z0-9][a-z0-9-]{0,39})\/profile\.json$/;
const SESSIONS_PATH = '_sessions.json';
const LEARNED_PATH = '_learned.jsonl';

/** The records kept in conclave.db, as bundle files. */
async function databaseFiles(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const a of await listAgents()) files[`${a.id}/profile.json`] = JSON.stringify(a, null, 2);
  const sessions = Object.fromEntries((await allAgentSessions()).map(({ sessionId, ...e }) => [sessionId, e]));
  if (Object.keys(sessions).length) files[SESSIONS_PATH] = JSON.stringify(sessions, null, 2);
  const learned = db().prepare('SELECT doc FROM learned ORDER BY seq').all();
  if (learned.length) files[LEARNED_PATH] = learned.map((r) => r.doc as string).join('\n') + '\n';
  return files;
}

/** Adds one database-held bundle file. Returns false when everything in it already exists. */
function restoreDatabaseFile(rel: string, text: string): boolean {
  const profile = PROFILE_PATH.exec(rel);
  if (profile) {
    if (db().prepare('SELECT 1 FROM agents WHERE id = ?').get(profile[1])) return false;
    const p: AgentProfile = AgentProfileSchema.parse(JSON.parse(text));
    if (p.id !== profile[1]) throw new AgentStoreError(`${rel} names agent "${p.id}"`, 'invalid');
    db()
      .prepare(
        `INSERT OR REPLACE INTO agents
          (id, name, role_id, preferred_cli, assistant, created_at, updated_at, doc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        p.id,
        p.name,
        p.roleId ?? null,
        p.preferredCli ?? '',
        p.permissions?.assistant ? 1 : 0,
        p.createdAt,
        p.updatedAt,
        JSON.stringify(p)
      );
    return true;
  }
  if (rel === SESSIONS_PATH) {
    let added = false;
    const exists = db().prepare('SELECT 1 FROM agent_sessions WHERE id = ?');
    const ins = db().prepare(
      `INSERT OR REPLACE INTO agent_sessions (id, agent_id, mode, case_name, started_at, doc)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const [sid, e] of Object.entries(JSON.parse(text) as Record<string, AgentSessionEntry>)) {
      if (exists.get(sid) || !AGENT_ID_PATTERN.test(e?.agentId ?? '')) continue;
      ins.run(sid, e.agentId, e.mode ?? '', e.caseName ?? null, e.startedAt ?? 0, JSON.stringify(e));
      added = true;
    }
    return added;
  }
  // _learned.jsonl: like a file, added only when the feed is empty.
  if (db().prepare('SELECT 1 FROM learned LIMIT 1').get()) return false;
  const lines = text.split('\n').filter(Boolean);
  tx((d) => {
    const ins = d.prepare('INSERT INTO learned (doc) VALUES (?)');
    for (const l of lines) ins.run(JSON.stringify(JSON.parse(l)));
  });
  return lines.length > 0;
}

const isDatabaseFile = (rel: string) => PROFILE_PATH.test(rel) || rel === SESSIONS_PATH || rel === LEARNED_PATH;

export const BACKUP_VERSION = 1;
const MAX_FILES = 5000;
const MAX_BYTES = 50 * 1024 * 1024;
/** Relative path of a stored text file (a skill's scripts only under `scripts/`): no `..`, no absolute path, at most 7 levels. */
export const BACKUP_PATH_PATTERN =
  /^(?:[A-Za-z0-9_.][A-Za-z0-9._-]*\/){0,6}(?:[A-Za-z0-9_][A-Za-z0-9._-]*\.(?:md|json|jsonl|yaml)|scripts\/[A-Za-z0-9_][A-Za-z0-9._-]*\.(?:py|sh))$/;
const SKIP_TOP = new Set(['_snapshots']);

export interface AgentBackup {
  version: number;
  createdAt: number;
  files: Record<string, string>;
}

export function exportAgents(): Promise<AgentBackup> {
  return serialized(collectBackup);
}

async function collectBackup(): Promise<AgentBackup> {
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
  for (const [rel, text] of Object.entries(await databaseFiles())) {
    bytes += text.length;
    files[rel] = text;
  }
  if (Object.keys(files).length > MAX_FILES || bytes > MAX_BYTES)
    throw new AgentStoreError('The agents store is too large to export in one bundle', 'refused');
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
  for (const rel of names) {
    const [id, file, ...rest] = rel.split('/');
    if (file !== CHARACTER_FILE || rest.length || !AGENT_ID_PATTERN.test(id)) continue;
    try {
      CharacterSchema.parse(JSON.parse(b.files[rel]));
    } catch {
      throw new AgentStoreError(`Invalid file in bundle: ${rel}`, 'invalid');
    }
  }
  return serialized(async () => {
    const root = agentsRoot();
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const written: string[] = [];
    const skipped: string[] = [];
    for (const rel of names) {
      if (isDatabaseFile(rel)) {
        try {
          (restoreDatabaseFile(rel, b.files[rel]) ? written : skipped).push(rel);
        } catch (err) {
          if (err instanceof AgentStoreError) throw err;
          throw new AgentStoreError(`Invalid file in bundle: ${rel}`, 'invalid');
        }
        continue;
      }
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
