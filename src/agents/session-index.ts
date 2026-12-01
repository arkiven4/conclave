/**
 * @fileoverview Full-text search over an agent's past sessions (BRAINSTORM.md P2 step 4):
 * SQLite FTS5 through Node's built-in `node:sqlite` (no new dependency), at `dataPath('agents.db')`.
 *
 * Two kinds of document per session:
 *   transcript  the conversation text (user + assistant prose), chunked, re-read when the file changed
 *   summary     an episodic summary a review wrote (decisions, failures, outcome); expires after
 *               `RETENTION_DAYS` unless pinned
 * Everything is redacted before it is stored. Indexing is lazy (on search) and incremental by mtime.
 *
 * shortcut: transcripts are found for claude only (`<projects>/<dir>/<sessionId>.jsonl`, the id Conclave
 * launches with); other CLIs are searchable through their review summaries. Add their transcript
 * readers here when a review alone is not enough.
 */

import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { dataPath } from '../config/instance.js';
import { claudeProjectsDir } from '../utils/claude-transcript.js';
import { claudeProjectDirName } from '../case-rename.js';
import { type AgentSessionEntry, sessionsOfAgent } from './agent-store.js';
import { redactSecrets } from './text-safety.js';

export const RETENTION_DAYS = 90;
const CHUNK_CHARS = 2000;
const MAX_TRANSCRIPT_CHARS = 400_000;

// Minimal local typing: @types/node in this repo predates node:sqlite.
interface Stmt {
  run(...p: unknown[]): unknown;
  all(...p: unknown[]): Array<Record<string, unknown>>;
  get(...p: unknown[]): Record<string, unknown> | undefined;
}
interface Db {
  exec(sql: string): void;
  prepare(sql: string): Stmt;
  close(): void;
}

let db: Db | undefined;
let dbPath: string | undefined;

function open(): Db {
  const path = dataPath('agents.db');
  if (db && dbPath === path) return db;
  db?.close();
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (p: string) => Db };
  db = new DatabaseSync(path);
  dbPath = path;
  db.exec(`
    CREATE TABLE IF NOT EXISTS docs (
      rowid INTEGER PRIMARY KEY,
      agentId TEXT NOT NULL, sessionId TEXT NOT NULL, kind TEXT NOT NULL,
      caseName TEXT, createdAt INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS docs_session ON docs(sessionId, kind);
    CREATE TABLE IF NOT EXISTS indexed (sessionId TEXT PRIMARY KEY, mtimeMs REAL NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(text, content='docs', content_rowid='rowid');
    CREATE TRIGGER IF NOT EXISTS docs_ai AFTER INSERT ON docs BEGIN
      INSERT INTO docs_fts(rowid, text) VALUES (new.rowid, new.text); END;
    CREATE TRIGGER IF NOT EXISTS docs_ad AFTER DELETE ON docs BEGIN
      INSERT INTO docs_fts(docs_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
  `);
  return db;
}

/** Close the handle (tests switch HOME between files). */
export function closeSessionIndex(): void {
  db?.close();
  db = undefined;
  dbPath = undefined;
}

function chunk(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += CHUNK_CHARS) out.push(text.slice(i, i + CHUNK_CHARS));
  return out;
}

/** User + assistant prose from a claude transcript (tool calls and results left out). */
export function transcriptText(jsonl: string): string {
  const parts: string[] = [];
  let size = 0;
  for (const line of jsonl.split('\n')) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    let row: { type?: string; message?: { content?: unknown } };
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const c = row.message?.content;
    const texts =
      typeof c === 'string'
        ? [c]
        : Array.isArray(c)
          ? c.filter((x) => x?.type === 'text' && typeof x.text === 'string').map((x) => x.text as string)
          : [];
    for (const t of texts) {
      if (t.startsWith('<') && /^<(?:command|local-command|system-reminder)/.test(t)) continue;
      parts.push(`${row.type === 'user' ? 'User' : 'Agent'}: ${t.trim()}`);
      size += t.length;
    }
    if (size > MAX_TRANSCRIPT_CHARS) break;
  }
  return parts.join('\n');
}

async function indexTranscript(agentId: string, s: AgentSessionEntry & { sessionId: string }): Promise<void> {
  if (!s.workingDir) return;
  const file = join(claudeProjectsDir(), claudeProjectDirName(s.workingDir), `${s.sessionId}.jsonl`);
  const st = await fs.stat(file).catch(() => undefined);
  if (!st) return;
  const d = open();
  const seen = d.prepare('SELECT mtimeMs FROM indexed WHERE sessionId = ?').get(s.sessionId);
  if (seen && Number(seen.mtimeMs) >= st.mtimeMs) return;
  const text = redactSecrets(transcriptText(await fs.readFile(file, 'utf-8')));
  d.exec('BEGIN');
  try {
    d.prepare("DELETE FROM docs WHERE sessionId = ? AND kind = 'transcript'").run(s.sessionId);
    const ins = d.prepare(
      "INSERT INTO docs(agentId, sessionId, kind, caseName, createdAt, text) VALUES (?, ?, 'transcript', ?, ?, ?)"
    );
    for (const c of chunk(text)) ins.run(agentId, s.sessionId, s.caseName ?? null, s.startedAt, c);
    d.prepare('INSERT OR REPLACE INTO indexed(sessionId, mtimeMs) VALUES (?, ?)').run(s.sessionId, st.mtimeMs);
    d.exec('COMMIT');
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

export function addSummary(
  agentId: string,
  sessionId: string,
  text: string,
  opts: { caseName?: string; pinned?: boolean } = {}
): void {
  open()
    .prepare(
      "INSERT INTO docs(agentId, sessionId, kind, caseName, createdAt, pinned, text) VALUES (?, ?, 'summary', ?, ?, ?, ?)"
    )
    .run(agentId, sessionId, opts.caseName ?? null, Date.now(), opts.pinned ? 1 : 0, redactSecrets(text.trim()));
}

export function pruneSummaries(now = Date.now(), days = RETENTION_DAYS): number {
  const r = open()
    .prepare("DELETE FROM docs WHERE kind = 'summary' AND pinned = 0 AND createdAt < ?")
    .run(now - days * 86_400_000) as { changes?: number | bigint };
  return Number(r.changes ?? 0);
}

/** Tokens quoted for FTS5 (no operator injection), OR-ed for recall; bm25 ranks. */
export function ftsQuery(q: string): string | undefined {
  const toks = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length >= 2)
    .slice(0, 12);
  return toks.length ? toks.map((t) => `"${t}"`).join(' OR ') : undefined;
}

export interface SearchHit {
  sessionId: string;
  kind: 'transcript' | 'summary';
  caseName?: string;
  createdAt: number;
  snippet: string;
}

export async function searchAgentSessions(agentId: string, q: string, limit = 8): Promise<SearchHit[]> {
  const match = ftsQuery(q);
  if (!match) return [];
  for (const s of await sessionsOfAgent(agentId)) await indexTranscript(agentId, s).catch(() => {});
  pruneSummaries();
  const rows = open()
    .prepare(
      `SELECT d.sessionId, d.kind, d.caseName, d.createdAt,
              snippet(docs_fts, 0, '[', ']', ' … ', 24) AS snip
       FROM docs_fts JOIN docs d ON d.rowid = docs_fts.rowid
       WHERE docs_fts MATCH ? AND d.agentId = ?
       ORDER BY bm25(docs_fts) LIMIT ?`
    )
    .all(match, agentId, Math.min(Math.max(limit, 1), 25));
  return rows.map((r) => ({
    sessionId: String(r.sessionId),
    kind: r.kind as SearchHit['kind'],
    ...(r.caseName ? { caseName: String(r.caseName) } : {}),
    createdAt: Number(r.createdAt),
    snippet: String(r.snip),
  }));
}
