/** conclave.db: clean unified SQLite schema, transactions, docs CRUD, and FTS5 sync. */
import { describe, it, expect, beforeEach } from 'vitest';
import { db, deleteDoc, getDoc, listDocs, putDoc, resetConclaveDbForTests, tx } from '../src/agents/conclave-db.js';

beforeEach(() => {
  resetConclaveDbForTests();
});

describe('conclave-db', () => {
  it('initializes all normalized tables and FTS5 triggers on version 1', () => {
    expect(Number(db().prepare('PRAGMA user_version').get()?.user_version)).toBe(1);
    for (const tbl of [
      'docs',
      'workspaces',
      'agents',
      'agent_sessions',
      'meetings',
      'tasks',
      'messages',
      'messages_fts',
      'threads',
      'channel_reads',
      'chat_files',
      'learned',
    ]) {
      expect(db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tbl)?.name).toBe(tbl);
    }
  });

  it('supports docs CRUD and transactional rollback', () => {
    putDoc('org', 'global', { nodes: { mira: { reportsTo: 'human' } } }, 10);
    expect(getDoc('org', 'global')).toEqual({ nodes: { mira: { reportsTo: 'human' } } });
    expect(listDocs('org')).toHaveLength(1);

    expect(() =>
      tx(() => {
        putDoc('quota', 'q1', { floor: 20 }, 1);
        throw new Error('boom');
      })
    ).toThrow('boom');
    expect(getDoc('quota', 'q1')).toBeUndefined();

    expect(deleteDoc('org', 'global')).toBe(true);
    expect(getDoc('org', 'global')).toBeUndefined();
  });
});
