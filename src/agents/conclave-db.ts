/**
 * @fileoverview Conclave's team data in one SQLite file, `dataPath('conclave.db')`, through Node's built-in
 * `node:sqlite` (no dependency). Holds workspaces, chat, tasks, meetings, agent profiles, the session→agent
 * map, the org chart, quota config, hub members, the learned feed, device tokens, user profiles, a member's
 * hub config and session map, and support tickets. Agent memory, SOUL and skills stay
 * markdown files (like CLAUDE.md / AGENTS.md / SKILL.md); the session search index stays in `agents.db`.
 *
 * - WAL + busy timeout, so a concurrent reader never sees a torn write and writers wait instead of failing.
 * - Schema upgrades are numbered (`PRAGMA user_version`); version 1 also imports the JSON files the stores
 *   used before, then moves them to `imported-<stamp>/` in the data dir (moved, never deleted).
 * - Records are JSON documents (`docs`: kind + id); chat messages have their own table with an FTS5 index.
 * - The file and its -wal/-shm are 0600: it holds chat text and member token hashes.
 *
 * Calls are synchronous; each store still runs read-modify-write inside its `serialized()` chain, and
 * `tx()` makes a multi-statement change atomic.
 */

import { createRequire } from 'node:module';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { dataPath } from '../config/instance.js';

// Minimal local typing: @types/node in this repo predates node:sqlite.
interface Stmt {
  run(...p: unknown[]): { changes: number | bigint };
  all(...p: unknown[]): Array<Record<string, unknown>>;
  get(...p: unknown[]): Record<string, unknown> | undefined;
}
export interface Db {
  exec(sql: string): void;
  prepare(sql: string): Stmt;
  close(): void;
}

let handle: Db | undefined;
let handlePath: string | undefined;

/** The open database for this data dir (reopened when the data dir moved or the file was removed). */
export function db(): Db {
  const path = dataPath('conclave.db');
  if (handle && handlePath === path && existsSync(path)) return handle;
  closeConclaveDb();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (p: string) => Db };
  const d = new DatabaseSync(path);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  handle = d;
  handlePath = path;
  migrate(d);
  for (const f of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(f)) chmodSync(f, 0o600);
  return d;
}

/** Close the handle (tests switch HOME between files). */
export function closeConclaveDb(): void {
  handle?.close();
  handle = undefined;
  handlePath = undefined;
}

/** Close and delete the database files (tests that start each case from an empty store). */
export function resetConclaveDbForTests(): void {
  const path = dataPath('conclave.db');
  closeConclaveDb();
  for (const f of [path, `${path}-wal`, `${path}-shm`]) rmSync(f, { force: true });
}

/** Run `fn` as one transaction; a throw rolls back every statement in it. */
export function tx<T>(fn: (d: Db) => T): T {
  const d = db();
  d.exec('BEGIN IMMEDIATE');
  try {
    const out = fn(d);
    d.exec('COMMIT');
    return out;
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

// ---------- documents ----------

/** Kinds of record kept as one JSON document each. */
export type DocKind =
  | 'workspace'
  | 'meeting'
  | 'task'
  | 'agent'
  | 'session'
  | 'org'
  | 'quota'
  | 'member'
  | 'device-token'
  | 'profile'
  | 'member-config'
  | 'member-session'
  | 'ticket'
  | 'read-marks'
  | 'user-prefs'
  | 'announcement'
  | 'scheduled-post';

export function getDoc<T>(kind: DocKind, id: string): T | undefined {
  const row = db().prepare('SELECT doc FROM docs WHERE kind = ? AND id = ?').get(kind, id);
  return row ? (JSON.parse(row.doc as string) as T) : undefined;
}

/** Every document of a kind, newest `sort` first. */
export function listDocs<T>(kind: DocKind, limit = -1): T[] {
  return db()
    .prepare('SELECT doc FROM docs WHERE kind = ? ORDER BY sort DESC, id LIMIT ?')
    .all(kind, limit)
    .map((r) => JSON.parse(r.doc as string) as T);
}

/** Insert or replace. `sort` orders `listDocs` (a creation time, usually). */
export function putDoc(kind: DocKind, id: string, doc: unknown, sort = 0): void {
  db()
    .prepare(
      'INSERT INTO docs (kind, id, doc, sort) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET doc = excluded.doc, sort = excluded.sort'
    )
    .run(kind, id, JSON.stringify(doc), sort);
}

/** Replaces every document of a kind in one transaction. */
export function replaceDocs(kind: DocKind, items: Array<{ id: string; doc: unknown; sort?: number }>): void {
  tx((d) => {
    d.prepare('DELETE FROM docs WHERE kind = ?').run(kind);
    const ins = d.prepare('INSERT INTO docs (kind, id, doc, sort) VALUES (?, ?, ?, ?)');
    for (const i of items) ins.run(kind, i.id, JSON.stringify(i.doc), i.sort ?? 0);
  });
}

export function deleteDoc(kind: DocKind, id: string): boolean {
  return Number(db().prepare('DELETE FROM docs WHERE kind = ? AND id = ?').run(kind, id).changes) > 0;
}

// ---------- schema ----------

const SCHEMA_V1 = `
  CREATE TABLE IF NOT EXISTS docs (
    kind TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, id)
  );
  CREATE INDEX IF NOT EXISTS docs_sort ON docs(kind, sort);
  CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE, ws TEXT NOT NULL, channel TEXT NOT NULL, thread TEXT,
    ts INTEGER NOT NULL, text TEXT NOT NULL, doc TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_channel ON messages(ws, channel, thread, ts);
  CREATE INDEX IF NOT EXISTS messages_thread ON messages(ws, channel, thread);
  CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='seq');
  CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, text) VALUES (new.seq, new.text); END;
  CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.seq, old.text); END;
  CREATE TABLE IF NOT EXISTS learned (seq INTEGER PRIMARY KEY, doc TEXT NOT NULL);
`;

/** Numbered upgrades; each returns the legacy files it imported. Never edit a released step: add one. */
const STEPS: Array<(d: Db) => string[]> = [
  (d) => {
    d.exec(SCHEMA_V1);
    return importLegacyFiles(d);
  },
  (d) => importLegacyFilesV2(d),
];

function migrate(d: Db): void {
  const version = Number(d.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  for (let v = version; v < STEPS.length; v++) {
    d.exec('BEGIN IMMEDIATE');
    let moved: string[];
    try {
      moved = STEPS[v](d);
      d.exec(`PRAGMA user_version = ${v + 1}`);
      d.exec('COMMIT');
    } catch (err) {
      d.exec('ROLLBACK');
      throw err;
    }
    // Only after the commit: a failed import leaves every file where it was.
    stashImported(moved);
  }
}

// ---------- one-time import of the pre-database files ----------

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function filesIn(dir: string, suffix: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(suffix))
      .map((n) => join(dir, n));
  } catch {
    return [];
  }
}

/** Imports each legacy file it finds; returns the paths to move away. A file that does not parse aborts. */
function importLegacyFiles(d: Db): string[] {
  const moved: string[] = [];
  const put = d.prepare('INSERT OR REPLACE INTO docs (kind, id, doc, sort) VALUES (?, ?, ?, ?)');
  const doc = (kind: DocKind, id: string, value: unknown, sort = 0) => put.run(kind, id, JSON.stringify(value), sort);
  const agents = dataPath('agents');

  const ws = dataPath('workspaces.json');
  if (existsSync(ws)) {
    const list = (readJson(ws) as { workspaces?: Array<{ id: string; createdAt?: number }> }).workspaces ?? [];
    for (const w of list) doc('workspace', w.id, w, w.createdAt ?? 0);
    moved.push(ws);
  }

  for (const name of existsSync(agents) ? readdirSync(agents) : []) {
    const profile = join(agents, name, 'profile.json');
    if (name.startsWith('_') || !existsSync(profile)) continue;
    const p = readJson(profile) as { id: string; createdAt?: number };
    doc('agent', p.id, p, p.createdAt ?? 0);
    moved.push(profile);
  }

  const sessions = join(agents, '_sessions.json');
  if (existsSync(sessions)) {
    for (const [sid, e] of Object.entries(readJson(sessions) as Record<string, { startedAt?: number }>))
      doc('session', sid, e, e.startedAt ?? 0);
    moved.push(sessions);
  }

  for (const [file, kind] of [
    ['_org.json', 'org'],
    ['_quota.json', 'quota'],
  ] as const) {
    const p = join(agents, file);
    if (existsSync(p)) {
      doc(kind, 'global', readJson(p));
      moved.push(p);
    }
  }

  const learned = join(agents, '_learned.jsonl');
  if (existsSync(learned)) {
    const ins = d.prepare('INSERT INTO learned (doc) VALUES (?)');
    for (const line of readFileSync(learned, 'utf-8').split('\n').filter(Boolean)) {
      try {
        ins.run(JSON.stringify(JSON.parse(line)));
      } catch {
        /* a torn line is skipped */
      }
    }
    moved.push(learned);
  }

  for (const f of filesIn(join(agents, '_tasks'), '.json')) {
    const t = readJson(f) as { id: string; createdAt?: number };
    doc('task', t.id, t, t.createdAt ?? 0);
    moved.push(f);
  }
  const taskIndex = join(agents, '_tasks', 'index.jsonl');
  if (existsSync(taskIndex)) moved.push(taskIndex); // the tasks table holds the same history

  for (const f of filesIn(dataPath('meetings'), '.json')) {
    const m = readJson(f) as { id: string; createdAt?: number };
    doc('meeting', m.id, m, m.createdAt ?? 0);
    moved.push(f);
  }

  const members = dataPath('hub-members.json');
  if (existsSync(members)) {
    for (const m of readJson(members) as Array<{ id: string; createdAt?: number }>)
      doc('member', m.id, m, m.createdAt ?? 0);
    moved.push(members);
  }

  const chat = dataPath('chat');
  const insMsg = d.prepare(
    'INSERT OR IGNORE INTO messages (id, ws, channel, thread, ts, text, doc) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  for (const wsId of existsSync(chat) ? readdirSync(chat) : []) {
    for (const f of filesIn(join(chat, wsId), '.jsonl')) {
      for (const line of readFileSync(f, 'utf-8').split('\n').filter(Boolean)) {
        let m: { id: string; channel: string; thread?: string; ts: number; text: string };
        try {
          m = JSON.parse(line);
        } catch {
          continue; // a torn last line
        }
        insMsg.run(m.id, wsId, m.channel, m.thread ?? null, m.ts, m.text ?? '', JSON.stringify(m));
      }
      moved.push(f);
    }
  }
  return moved;
}

/** v2: device tokens, profiles, member config and session map, support tickets. */
function importLegacyFilesV2(d: Db): string[] {
  const moved: string[] = [];
  const put = d.prepare('INSERT OR REPLACE INTO docs (kind, id, doc, sort) VALUES (?, ?, ?, ?)');
  const doc = (kind: DocKind, id: string, value: unknown, sort = 0) => put.run(kind, id, JSON.stringify(value), sort);

  const tokens = dataPath('device-tokens.json');
  if (existsSync(tokens)) {
    for (const t of (readJson(tokens) as { tokens?: Array<{ id: string; createdAt?: number }> }).tokens ?? [])
      doc('device-token', t.id, t, t.createdAt ?? 0);
    moved.push(tokens);
  }
  const profile = dataPath('conclave.json');
  if (existsSync(profile)) {
    doc('profile', 'global', readJson(profile));
    moved.push(profile);
  }
  const member = dataPath('member.json');
  if (existsSync(member)) {
    const cfg = readJson(member);
    if (cfg) doc('member-config', 'global', cfg);
    moved.push(member);
  }
  const memberSessions = dataPath('member-sessions.json');
  if (existsSync(memberSessions)) {
    for (const [sid, e] of Object.entries(readJson(memberSessions) as Record<string, unknown>))
      doc('member-session', sid, e);
    moved.push(memberSessions);
  }
  const tickets = dataPath('support', 'tickets.json');
  if (existsSync(tickets)) {
    for (const t of readJson(tickets) as Array<{ id: string; createdAt?: number }>)
      doc('ticket', t.id, t, t.createdAt ?? 0);
    moved.push(tickets);
  }
  return moved;
}

/** Moves imported files under `imported-<stamp>/`, keeping their paths relative to the data dir. */
function stashImported(paths: string[]): void {
  if (paths.length === 0) return;
  const root = dirname(dataPath('conclave.db'));
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const dest = join(root, `imported-${stamp}`);
  for (const p of paths) {
    try {
      if (!statSync(p).isFile()) continue;
      const to = join(dest, relative(root, p));
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      renameSync(p, to);
    } catch (err) {
      console.warn(`[conclave-db] imported ${p} but could not move it aside: ${(err as Error).message}`);
    }
  }
  console.log(`[conclave-db] Imported ${paths.length} file(s) into conclave.db; originals are in ${dest}`);
}
