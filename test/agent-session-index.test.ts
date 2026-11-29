import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { createAgent, recordAgentSession } from '../src/agents/agent-store.js';
import {
  addSummary,
  closeSessionIndex,
  ftsQuery,
  pruneSummaries,
  searchAgentSessions,
  transcriptText,
} from '../src/agents/session-index.js';
import { claudeProjectsDir } from '../src/utils/claude-transcript.js';
import { claudeProjectDirName } from '../src/case-rename.js';

afterAll(() => closeSessionIndex());

const line = (type: string, content: unknown) => JSON.stringify({ type, message: { content } });

describe('session index', () => {
  it('quotes query tokens so FTS operators cannot be injected', () => {
    expect(ftsQuery('deploy AND "x" NEAR(')).toBe('"deploy" OR "and" OR "near"');
    expect(ftsQuery('!')).toBeUndefined();
  });

  it('extracts user/assistant prose and skips tool traffic', () => {
    const t = transcriptText(
      [
        line('user', 'How do we deploy?'),
        line('assistant', [
          { type: 'tool_use', name: 'Bash' },
          { type: 'text', text: 'Run make deploy.' },
        ]),
        line('user', [{ type: 'tool_result', content: 'noise' }]),
        '{not json',
      ].join('\n')
    );
    expect(t).toBe('User: How do we deploy?\nAgent: Run make deploy.');
  });

  it('indexes claude transcripts lazily, finds summaries, scopes by agent, prunes old summaries', async () => {
    await createAgent({ id: 'idx', name: 'Idx' });
    await createAgent({ id: 'other', name: 'Other' });
    const workingDir = '/tmp/agentmeet-idx-case';
    const dir = join(claudeProjectsDir(), claudeProjectDirName(workingDir));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      join(dir, 'sess-idx-1.jsonl'),
      [
        line('user', 'The flux capacitor needs 1.21 gigawatts'),
        line('assistant', [{ type: 'text', text: 'Noted, token=sk-abcdefghij1234567' }]),
      ].join('\n')
    );
    await recordAgentSession('sess-idx-1', { agentId: 'idx', startedAt: 1, mode: 'claude', workingDir });

    let hits = await searchAgentSessions('idx', 'flux capacitor');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ sessionId: 'sess-idx-1', kind: 'transcript' });
    expect(hits[0].snippet).toContain('[flux]');
    expect((await searchAgentSessions('idx', 'abcdefghij1234567')).length).toBe(0); // redacted

    addSummary('idx', 'sess-idx-2', 'Decided to migrate the database to Postgres; sqlite locking failed.');
    hits = await searchAgentSessions('idx', 'postgres');
    expect(hits[0]).toMatchObject({ sessionId: 'sess-idx-2', kind: 'summary' });
    expect(await searchAgentSessions('other', 'postgres')).toEqual([]);

    expect(pruneSummaries(Date.now() + 91 * 86_400_000)).toBe(1);
    expect(await searchAgentSessions('idx', 'postgres')).toEqual([]);
  });
});
