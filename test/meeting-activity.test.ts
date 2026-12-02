import { mkdtemp, writeFile, appendFile, rename, rm, readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyReply } from 'fastify';
import { CleanupManager } from '../src/utils/index.js';
import { SseStreamManager } from '../src/web/sse-stream-manager.js';
import type { Db } from '../src/agents/conclave-db.js';
import type { Meeting } from '../src/agents/meeting-store.js';
import type { Workspace } from '../src/agents/workspace-store.js';
import type { Task } from '../src/agents/task-store.js';
import type { ActivityCall } from '../src/types/meeting-activity.js';
import {
  createActivityReader,
  JsonlTail,
  READ_BYTES,
  resolveActivitySource,
} from '../src/web/meeting-activity-readers.js';
import { ACTIVITY_CAP, ActivityBuffer, activityFlags } from '../src/web/meeting-activity-rules.js';
import { ACTIVITY_LEASE_MS, createMeetingActivity } from '../src/web/meeting-activity.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'meeting-activity-'));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

const iso = (n: number) => new Date(n).toISOString();
const lines = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';

describe('activity transcripts', () => {
  it('tails Claude text, actual reasoning, shell result and measured usage, with redaction', async () => {
    const path = join(dir, 'claude.jsonl');
    const body = lines([
      { type: 'user', timestamp: iso(10), message: { content: 'old room' } },
      {
        type: 'user',
        timestamp: iso(25),
        message: { content: [{ type: 'text', text: 'password=hunter123 Review <script>' }] },
      },
      {
        type: 'assistant',
        timestamp: iso(30),
        message: {
          id: 'msg',
          model: 'model-one',
          usage: { input_tokens: 4, output_tokens: 6 },
          content: [
            { type: 'thinking', thinking: 'Compare both cases.' },
            { type: 'tool_use', id: 'tool1', name: 'Bash', input: { command: 'npm test' } },
          ],
        },
      },
      {
        type: 'user',
        timestamp: iso(2030),
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool1',
              is_error: true,
              content: 'Exit code 1\npassword=\x1b[31mhunter123\x1b[0m\nTests  1 failed (1)',
            },
          ],
        },
      },
    ]);
    await writeFile(path, body);
    const reader = createActivityReader({ format: 'claude-jsonl', path }, 20);
    const buffer = new ActivityBuffer();
    for (const { key, event } of await reader.read()) buffer.add(key, event);
    const snap = buffer.snapshot(false, 2030);
    expect(snap).toMatchObject({
      prompt: 'password=[REDACTED] Review <script>',
      thought: 'Compare both cases.',
      tokens: 10,
      model: 'model-one',
      test: false,
      failed: true,
      counts: { Bash: 1 },
      calls: [
        {
          at: 30,
          end: 2030,
          name: 'Bash',
          step: 'Testing',
          ok: false,
          screen: { kind: 'terminal' },
          output: 'Exit code 1\npassword=[REDACTED]\nTests  1 failed (1)',
        },
      ],
    });
    expect(JSON.stringify(snap)).not.toContain('old room');
    expect(await reader.read()).toEqual([]);
    reader.close();
    expect(await readFile(path, 'utf8')).toBe(body);
  });

  it('finds only the Codex rollout with the exact pane originator', async () => {
    const cwd = '/workspace';
    const at = Date.now() - 100;
    const date = new Date(at);
    const root = join(
      dir,
      'sessions',
      String(date.getFullYear()),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    );
    await mkdir(root, { recursive: true });
    const path = join(root, 'rollout-owner.jsonl');
    const row = (type: string, payload: object, offset = 0) => ({ timestamp: iso(at + offset), type, payload });
    const meta = (id: string) => row('session_meta', { id, originator: 'conclave_' + id, cwd });
    await writeFile(join(root, 'rollout-other.jsonl'), lines([meta('other')]));
    await writeFile(
      path,
      lines([
        meta('pane'),
        row('turn_context', { model: 'model-two' }),
        row('event_msg', { type: 'user_message', message: 'Run tests' }, 1),
        row(
          'response_item',
          { type: 'message', role: 'user', content: [{ text: '<environment_context>private</environment_context>' }] },
          2
        ),
        row(
          'response_item',
          { type: 'function_call', call_id: 'call1', name: 'exec_command', arguments: '{"cmd":"npm test"}' },
          3
        ),
        row('event_msg', { type: 'exec_command_end', call_id: 'call1', exit_code: 0 }, 1000),
        row(
          'response_item',
          {
            type: 'function_call_output',
            call_id: 'call1',
            output: 'Chunk ID: abc\nWall time: 0.1s\nProcess exited with code 0\nFinal output:\nTests  1 passed (1)',
          },
          1001
        ),
        row(
          'event_msg',
          {
            type: 'token_count',
            info: {
              model_context_window: 100,
              last_token_usage: { input_tokens: 30, total_tokens: 40 },
              total_token_usage: { total_tokens: 40 },
            },
          },
          1001
        ),
      ])
    );
    const source = await resolveActivitySource({
      id: 'pane',
      format: 'codex-rollout',
      cwd,
      createdAt: at,
      env: { CODEX_HOME: dir },
    });
    expect(source?.path).toBe(path);
    const reader = createActivityReader(source!, at);
    const buffer = new ActivityBuffer();
    for (const { key, event } of await reader.read()) buffer.add(key, event);
    expect(buffer.snapshot(false, at + 1001)).toMatchObject({
      prompt: 'Run tests',
      test: true,
      tokens: 40,
      context: 30,
      model: 'model-two',
      calls: [{ output: 'Tests  1 passed (1)' }],
    });
    reader.close();
  });

  it('limits previews to tool input and matching terminal results', async () => {
    const path = join(dir, 'previews.jsonl');
    const message = (type: string, at: number, content: object[]) => ({
      type,
      timestamp: iso(at),
      message: { content },
    });
    const tool = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
    const result = (tool_use_id: string, content: string) => ({ type: 'tool_result', tool_use_id, content });
    await writeFile(
      path,
      lines([
        message('assistant', 10, [
          tool('read', 'Read', { file_path: 'config.ts' }),
          tool('edit', 'Edit', { file_path: 'config.ts', old_string: 'password=hunter123', new_string: '<script>' }),
          tool('plan', 'TodoWrite', { todos: [{ content: 'token=hunter123', status: 'in_progress' }] }),
          tool('shell', 'Bash', { command: 'npm test' }),
        ]),
        message('user', 20, [
          result('read', 'Full file contents'),
          result('unknown', 'Unattributed output'),
          result('shell', 'a'.repeat(5000) + '\npassword=hunter123'),
        ]),
      ])
    );
    const reader = createActivityReader({ format: 'claude-jsonl', path }, 1);
    const buffer = new ActivityBuffer();
    try {
      for (const { key, event } of await reader.read()) buffer.add(key, event);
      const snap = buffer.snapshot(false, 20);
      expect(snap.calls).toMatchObject([
        { name: 'Read' },
        { screen: { kind: 'editor', file: 'config.ts', patch: '-password=[REDACTED]\n+<script>' } },
        { screen: { kind: 'tasks', items: [{ title: 'token=[REDACTED]', status: 'in_progress' }] } },
        { output: expect.stringMatching(/password=\[REDACTED\]$/) },
      ]);
      expect(snap.calls.at(-1)!.output!.length).toBeLessThanOrEqual(4000);
      expect(JSON.stringify(snap)).not.toMatch(/hunter123|Full file contents|Unattributed output/);
    } finally {
      reader.close();
    }
  });

  it('reads Antigravity planner rows and ignores an unpaired result', async () => {
    const source = await resolveActivitySource({
      id: 'pane',
      conversation: 'agy-thread',
      format: 'agy-jsonl',
      cwd: dir,
      createdAt: 0,
      env: { GEMINI_CLI_HOME: dir },
    });
    const path = source!.path;
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(
      path,
      lines([
        { type: 'USER_INPUT', created_at: iso(100), content: 'Build it' },
        {
          type: 'PLANNER_RESPONSE',
          created_at: iso(120),
          content: 'Starting',
          thinking: 'Check the config',
          input_tokens: 6,
          tool_calls: [{ id: 'a', name: 'run_command', arguments_json: '{"CommandLine":"npm run build"}' }],
        },
        { type: 'GENERIC', status: 'DONE', created_at: iso(130), content: 'unpaired' },
        { type: 'ERROR_MESSAGE', created_at: iso(140), tool_use_id: 'a', error: 'failed' },
      ])
    );
    const reader = createActivityReader(source!, 100);
    const buffer = new ActivityBuffer();
    for (const { key, event } of await reader.read()) buffer.add(key, event);
    const snap = buffer.snapshot(true, 200);
    expect(snap).toMatchObject({
      prompt: 'Build it',
      thought: 'Check the config',
      tokens: 6,
      failed: true,
      calls: [{ name: 'run_command', step: 'Building', end: 140 }],
    });
    expect(snap.active).toBeUndefined();
    expect(snap.events).toHaveLength(6);
    reader.close();
  });

  it('tails the linked Copilot event stream and uses the result’s exit code', async () => {
    const source = await resolveActivitySource({
      id: 'pane',
      conversation: 'copilot-thread',
      format: 'copilot-jsonl',
      cwd: dir,
      createdAt: 0,
      env: { COPILOT_HOME: dir },
    });
    const path = source!.path;
    await mkdir(join(path, '..'), { recursive: true });
    const row = (type: string, data: object, at: number) => ({ type, data, timestamp: iso(at) });
    await writeFile(
      path,
      lines([
        row('user.message', { content: 'Check tests' }, 10),
        row('tool.execution_start', { toolCallId: 'call', toolName: 'bash', arguments: { command: 'npm test' } }, 20),
        row('tool.execution_complete', { toolCallId: 'call', success: true, result: { exitCode: 1 } }, 40),
        row('assistant.message', { content: 'subagent output', parentToolCallId: 'parent-call' }, 50),
      ])
    );
    const reader = createActivityReader(source!, 1);
    const buffer = new ActivityBuffer();
    for (const { key, event } of await reader.read()) buffer.add(key, event);
    expect(buffer.snapshot(false, 60)).toMatchObject({
      prompt: 'Check tests',
      test: false,
      calls: [{ at: 20, end: 40 }],
    });
    expect(buffer.snapshot(false, 60).events).toHaveLength(3);
    reader.close();
  });

  it('reads only the linked OpenCode session and follows an updated tool part', async () => {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
      DatabaseSync: new (path: string) => Db;
    };
    const path = join(dir, 'opencode.db');
    const db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      INSERT INTO session VALUES ('own', NULL), ('other', NULL);
      INSERT INTO message VALUES ('msg', 'own', 15, 15, '{"role":"assistant","modelID":"test-model","tokens":{"total":24}}');
      INSERT INTO message VALUES ('wrong', 'other', 15, 15, '{"role":"user"}');
      INSERT INTO part VALUES ('secret', 'wrong', 'other', 20, 20, '{"type":"text","text":"another session"}');
    `);
    const tool = {
      type: 'tool',
      callID: 'call',
      tool: 'bash',
      state: { status: 'running', time: { start: 20 }, input: { command: 'npm test' } },
    };
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run('part', 'msg', 'own', 20, 20, JSON.stringify(tool));
    const source = { format: 'opencode-sqlite', path, conversation: 'own' } as const;
    const reader = createActivityReader(source, 10);
    const buffer = new ActivityBuffer();
    const apply = async () => {
      for (const { key, event } of await reader.read()) buffer.add(key, event);
    };
    try {
      await apply();
      expect(buffer.snapshot(true, 25)).toMatchObject({ active: { name: 'bash', at: 20 }, tokens: 24 });
      db.prepare('UPDATE part SET data = ?, time_updated = 50 WHERE id = ?').run(
        JSON.stringify({
          ...tool,
          state: { ...tool.state, status: 'completed', time: { start: 20, end: 50 }, metadata: { exit: 1 } },
        }),
        'part'
      );
      await apply();
      const snap = buffer.snapshot(true, 50);
      expect(snap).toMatchObject({ test: false, counts: { bash: 1 }, calls: [{ end: 50, ok: false }] });
      expect(snap.active).toBeUndefined();
      expect(JSON.stringify(snap)).not.toContain('another session');
      expect(await reader.read()).toEqual([]);
    } finally {
      reader.close();
      db.close();
    }
  });

  it('keeps split UTF-8 lines, skips oversized lines, and follows inode or same-file replacement', async () => {
    const path = join(dir, 'live.jsonl');
    const tail = new JsonlTail();
    const line = Buffer.from('{"s":"hello 👋"}\n');
    await writeFile(path, line.subarray(0, line.indexOf(0xf0) + 1));
    expect(await tail.read(path)).toEqual([]);
    await appendFile(path, line.subarray(line.indexOf(0xf0) + 1));
    expect((await tail.read(path)).map((x) => x.text)).toEqual(['{"s":"hello 👋"}']);
    await appendFile(path, 'x'.repeat(READ_BYTES + 1) + '\n{"next":true}\n');
    expect(await tail.read(path)).toEqual([]);
    expect((await tail.read(path)).map((x) => x.text)).toEqual(['{"next":true}']);
    await rename(path, join(dir, 'old.jsonl'));
    await writeFile(path, '{"rotated":true}\n');
    expect((await tail.read(path)).map((x) => x.text)).toEqual(['{"rotated":true}']);
    await writeFile(path, '{"replaced":true,"longer":true}\n');
    expect((await tail.read(path)).map((x) => x.text)).toEqual(['{"replaced":true,"longer":true}']);
  });
});

describe('activity rules and lifecycle', () => {
  const call = (detail: string, ok?: boolean): ActivityCall => ({
    kind: 'tool',
    call: detail,
    name: 'bash',
    detail,
    at: 1000,
    running: true,
    end: ok === undefined ? undefined : 2000,
    ok,
  });

  it('uses exact thresholds, completed status, repeated work and an alternating loop', () => {
    expect(activityFlags([call('a')], 1000, true, 61_000).long).toBe(false);
    expect(activityFlags([call('a')], 1000, true, 61_001).long).toBe(true);
    expect(activityFlags([call('a')], 1000, true, 181_000).quiet).toBe(true);
    expect(activityFlags([call('a')], 1000, false, 181_000)).toMatchObject({ long: false, quiet: false });
    expect(activityFlags([call('a'), call('a'), call('a', false)], 1000, true, 1001)).toMatchObject({
      repeated: true,
      failed: true,
    });
    expect(
      activityFlags(
        ['a', 'b', 'a', 'b'].map((x) => call(x)),
        1000,
        true,
        1001
      ).loop
    ).toBe(true);
  });

  it('caps the ring and recent calls', () => {
    const buf = new ActivityBuffer();
    for (let i = 0; i < ACTIVITY_CAP + 20; i++) buf.add('tool:' + i, { ...call(String(i), true), at: i });
    const snap = buf.snapshot(false, 1000);
    expect(snap.events).toHaveLength(ACTIVITY_CAP);
    expect(snap.events[0].at).toBe(20);
    expect(snap.calls).toHaveLength(30);
  });

  it('matches the stream to the exact admin and sends only on that stream', () => {
    const sse = new SseStreamManager({ getSessionStateWithRespawn: () => undefined }, new CleanupManager());
    const reply = () => ({ raw: { write: vi.fn(() => true) } }) as unknown as FastifyReply;
    const first = reply();
    const other = reply();
    const member = reply();
    sse.addClient(first, null, false, 'client-a', { username: 'a', role: 'admin' });
    sse.addClient(other, null, false, 'client-b', { username: 'b', role: 'admin' });
    sse.addClient(member, null, false, 'client-c', { username: 'c', role: 'user' });
    expect(sse.meetingViewer('client-a', 'b')).toBeUndefined();
    expect(sse.meetingViewer('client-c', 'c')).toBeUndefined();
    const viewer = sse.meetingViewer('client-a', 'a');
    expect(viewer).toBe(first);
    sse.sendMeetingActivity(viewer!, { mid: 'room-a', agents: {} });
    expect(first.raw.write).toHaveBeenCalledExactlyOnceWith(
      'event: agent:meetingActivity\ndata: {"mid":"room-a","agents":{}}\n\n'
    );
    expect(other.raw.write).not.toHaveBeenCalled();
    expect(member.raw.write).not.toHaveBeenCalled();
    sse.removeClient(first);
    expect(sse.meetingViewer('client-a', 'a')).toBeUndefined();
    sse.stop();
  });

  it('isolates sensitive room activity to leased viewers and stops reading on expiry or disconnect', async () => {
    const path = join(dir, 'feed.jsonl');
    await writeFile(path, lines([{ type: 'user', timestamp: iso(10), message: { content: 'Room A' } }]));
    vi.useFakeTimers({ now: 100 });
    const rooms = new Map(
      ['room-a', 'room-b'].map((id) => [
        id,
        {
          id,
          workspace: id,
          participants: ['ann'],
          startedAt: 1,
          state: 'running',
        } as Meeting,
      ])
    );
    const workspaces = new Map(
      [...rooms.keys()].map((id) => [id, { id, agents: ['ann', 'bob'], sensitive: true, caseName: id } as Workspace])
    );
    const connected = new Set(['viewer-a', 'viewer-b', 'unleased']);
    const authorized = new Set(['viewer-a', 'viewer-b']);
    const resolve = vi.fn(async () => ({ format: 'claude-jsonl' as const, path }));
    const send = vi.fn();
    const activity = createMeetingActivity({
      meeting: async (mid) => rooms.get(mid),
      workspace: async (id) => workspaces.get(id),
      tasks: async () => [
        {
          id: 'task-a',
          caseName: 'room-a',
          from: 'ann',
          to: 'bob',
          state: 'running',
          title: 'Check token=hunter123',
          createdAt: 2,
        } as Task,
      ],
      session: (ws) => (ws.id === 'room-a' ? { id: 'pane-a', identity: 'pane-a', busy: false, resolve } : undefined),
      connected: (viewer) => connected.has(viewer.clientId),
      authorize: async ({ clientId }) => authorized.has(clientId),
      send,
    });
    const a = { clientId: 'viewer-a', username: 'admin' };
    const b = { clientId: 'viewer-b', username: 'admin' };
    try {
      activity.lease(rooms.get('room-a')!, a, true);
      activity.lease(rooms.get('room-b')!, b, true);
      await vi.advanceTimersByTimeAsync(1);
      // The real file read spans native fs operations outside the fake clock.
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining(a),
        expect.objectContaining({
          mid: 'room-a',
          agents: { ann: expect.objectContaining({ prompt: 'Room A' }) },
          tasks: [{ id: 'task-a', from: 'ann', to: 'bob', state: 'running', title: 'Check token=[REDACTED]' }],
        })
      );
      expect(activity.lease(rooms.get('room-a')!, { ...a, username: 'other' }, false)).toBeNull();
      expect(activity.lease(rooms.get('room-a')!, a, true)?.agents).toHaveProperty('ann');
      await vi.advanceTimersByTimeAsync(ACTIVITY_LEASE_MS + 2600);
      const before = resolve.mock.calls.length;
      await vi.advanceTimersByTimeAsync(ACTIVITY_LEASE_MS);
      expect(resolve).toHaveBeenCalledTimes(before);
      expect(activity.lease(rooms.get('room-a')!, a, true)?.agents).toEqual({});
      authorized.delete(a.clientId);
      await vi.advanceTimersByTimeAsync(1);
      expect(resolve).toHaveBeenCalledTimes(before);
      connected.delete(a.clientId);
      await vi.advanceTimersByTimeAsync(1);
      expect(activity.lease(rooms.get('room-a')!, a, true)).toBeNull();
    } finally {
      activity.close();
    }
  });
});
