import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { Db } from '../agents/conclave-db.js';
import { codexHomeDir } from '../codex-rollout-format.js';
import { findLiveCodexRollout } from '../codex-transcript.js';
import { findClaudeTranscript } from '../edit-history-local-source.js';
import { claudeProjectsDir } from '../utils/claude-transcript.js';
import {
  activityRows,
  jsonlFormats,
  openCodeRow,
  parseJson,
  record,
  type JsonlFormat,
} from './meeting-activity-formats.js';

export const READ_BYTES = 256 * 1024;
const SQLITE_ROWS = 64;

type ActivityFormat = JsonlFormat | 'opencode-sqlite';
export const isActivityFormat = (format: string | undefined): format is ActivityFormat =>
  format === 'opencode-sqlite' || (format !== undefined && Object.hasOwn(jsonlFormats, format));

export interface ActivitySource {
  path: string;
  format: ActivityFormat;
  conversation?: string;
}

export interface TranscriptSession {
  id: string;
  format: string | undefined;
  conversation?: string;
  cwd: string;
  createdAt: number;
  env?: Record<string, string>;
}

export async function resolveActivitySource(session: TranscriptSession): Promise<ActivitySource | undefined> {
  const { id, format, conversation, cwd, env } = session;
  if (format === 'codex-rollout') {
    const path = await findLiveCodexRollout(
      join(env?.CODEX_HOME || codexHomeDir(), 'sessions'),
      id,
      cwd,
      session.createdAt
    );
    if (path) return { path, format };
  }
  if (!conversation || !/^[a-z\d][a-z\d_-]{0,127}$/i.test(conversation)) return;
  if (format === 'claude-jsonl') {
    const path = await findClaudeTranscript([conversation], claudeProjectsDir(env?.CLAUDE_CONFIG_DIR));
    if (path) return { path, format };
  }
  if (format === 'agy-jsonl') {
    const path = join(
      env?.GEMINI_CLI_HOME || process.env.GEMINI_CLI_HOME || homedir(),
      '.gemini',
      'antigravity-cli',
      'brain',
      conversation,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    return { path, format };
  }
  if (format === 'copilot-jsonl') {
    const path = join(
      env?.COPILOT_HOME || process.env.COPILOT_HOME || join(homedir(), '.copilot'),
      'session-state',
      conversation,
      'events.jsonl'
    );
    return { path, format };
  }
  if (format === 'opencode-sqlite') {
    const path = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'opencode', 'opencode.db');
    return { path, format, conversation };
  }
  return undefined;
}

const identity = (file: { dev: number; ino: number }) => `${file.dev}:${file.ino}`;

export class JsonlTail {
  private file?: string;
  private offset = 0;
  private partial = Buffer.alloc(0);
  private skipLine = false;
  private generation = 0;
  private anchor = Buffer.alloc(0);

  async read(path: string) {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = await handle.stat();
      if (!st.isFile()) return [];
      let rotated = this.file !== identity(st) || st.size < this.offset;
      if (!rotated && this.anchor.length) {
        const check = Buffer.alloc(this.anchor.length);
        await handle.read(check, 0, check.length, this.offset - check.length);
        rotated = !check.equals(this.anchor);
      }
      if (rotated) {
        this.offset = Math.max(0, st.size - READ_BYTES);
        this.skipLine = this.offset > 0;
        if (this.skipLine) {
          const before = Buffer.alloc(1);
          await handle.read(before, 0, 1, this.offset - 1);
          this.skipLine = before[0] !== 10;
        }
        this.file = identity(st);
        this.partial = Buffer.alloc(0);
        this.anchor = Buffer.alloc(0);
        this.generation++;
      }
      const len = Math.min(READ_BYTES, st.size - this.offset);
      if (len <= 0) return [];
      const bytes = Buffer.alloc(len);
      const { bytesRead } = await handle.read(bytes, 0, len, this.offset);
      if (!bytesRead) return [];
      const bytesAt = this.offset - this.partial.length;
      this.anchor = Buffer.from(bytes.subarray(Math.max(0, bytesRead - 64), bytesRead));
      const data = Buffer.concat([this.partial, bytes.subarray(0, bytesRead)]);
      this.offset += bytesRead;
      const lines: Array<{ key: string; text: string }> = [];
      let start = 0;
      for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
        if (!this.skipLine && end - start <= READ_BYTES) {
          lines.push({ key: `${this.generation}:${bytesAt + start}`, text: data.toString('utf8', start, end) });
        }
        this.skipLine = false;
        start = end + 1;
      }
      this.skipLine ||= data.length - start > READ_BYTES;
      this.partial = this.skipLine ? Buffer.alloc(0) : Buffer.from(data.subarray(start));
      return lines;
    } finally {
      await handle.close();
    }
  }
}

export function createActivityReader(source: ActivitySource, since: number) {
  const tail = new JsonlTail();
  let db: Db | undefined;
  let file: string | undefined;
  let cursor = [since - 1, '', 0] as [number, string, number];
  let closed = false;
  const closeDb = () => {
    db?.close();
    db = undefined;
  };
  return {
    async read() {
      if (closed) return [];
      if (source.format !== 'opencode-sqlite') {
        const parse = jsonlFormats[source.format];
        const lines = await tail.read(source.path);
        return lines
          .flatMap(({ key, text }) =>
            activityRows((emit) => parse(record(parseJson(text)), emit)).map((row, i) => ({
              ...row,
              key: row.key ?? `${key}:${i}`,
            }))
          )
          .filter(({ event }) => event.at >= since);
      }
      const st = await stat(source.path);
      if (closed || !st.isFile()) return [];
      if (file !== identity(st)) {
        closeDb();
        file = identity(st);
        cursor = [since - 1, '', 0];
      }
      if (!db) {
        const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
          DatabaseSync: new (path: string, options: { readOnly: true }) => Db;
        };
        db = new DatabaseSync(source.path, { readOnly: true });
      }
      const rows = db
        .prepare(
          `
        SELECT * FROM (
          SELECT 'part' AS source, p.id, p.rowid AS seq, p.time_created AS created, p.time_updated AS updated,
                 CASE WHEN length(CAST(p.data AS BLOB)) <= ? THEN p.data END AS data,
                 CASE WHEN length(CAST(m.data AS BLOB)) <= ? THEN m.data END AS message
           FROM part p JOIN message m ON m.id = p.message_id AND m.session_id = p.session_id
           WHERE p.session_id = ? AND p.time_updated >= ?
             AND EXISTS (SELECT 1 FROM session WHERE id = p.session_id AND parent_id IS NULL)
          UNION ALL
          SELECT 'message', id, rowid, time_created, time_updated,
                 CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END, NULL
           FROM message WHERE session_id = ? AND time_updated >= ?
             AND EXISTS (SELECT 1 FROM session WHERE id = message.session_id AND parent_id IS NULL)
        ) WHERE (updated, source, seq) > (?, ?, ?)
        ORDER BY updated, source, seq LIMIT ?
      `
        )
        .all(
          READ_BYTES,
          READ_BYTES,
          source.conversation ?? '',
          cursor[0],
          READ_BYTES,
          source.conversation ?? '',
          cursor[0],
          ...cursor,
          SQLITE_ROWS
        );
      return rows.flatMap((row) => {
        cursor = [Number(row.updated), String(row.source), Number(row.seq)];
        return openCodeRow(row)
          .filter(({ event }) => event.at >= since)
          .map((entry, i) => ({ ...entry, key: entry.key ?? `${row.source}:${row.id}:${i}` }));
      });
    },
    close() {
      closed = true;
      closeDb();
    },
  };
}
