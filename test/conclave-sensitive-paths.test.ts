/** The data dir and Conclave's own secrets are on the sensitive-path list. */
import { describe, it, expect } from 'vitest';
import { isSensitivePath } from '../src/web/sensitive-path.js';

describe('sensitive paths', () => {
  it('covers the data dir and Conclave secrets', () => {
    for (const f of [
      'hook-secret',
      'users.json',
      'agent-key',
      'agent-tokens/abc',
      'member.json',
      'hub-members.json',
      'conclave.db',
      'conclave.db-wal',
      'agents.db',
      'imported-20261201-1200/chat/ws/general.jsonl',
    ])
      expect(isSensitivePath(`/home/u/.conclave/${f}`), f).toBe(true);
    expect(isSensitivePath('/home/u/.conclave-beta/member.json')).toBe(true);
    expect(isSensitivePath('/home/u/.conclave/notes.md')).toBe(false);
  });
});
