/** Conclave meeting coordinator with fake sessions: turn order per mode, limits, moderator tools. */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { dataPath } from '../src/config/instance.js';
import { agentsRoot, createAgent } from '../src/agents/agent-store.js';
import { createWorkspace, type Workspace } from '../src/agents/workspace-store.js';
import { meetingsDir, getMeeting, roundOrder } from '../src/agents/meeting-store.js';
import { createMeetingService } from '../src/web/meeting-service.js';

let ws: Workspace;
let prompts: Array<{ to: string; text: string }>;
let posted: string[];
let changes: string[];
let timers: Array<{ fn: () => void; ms: number; cleared: boolean }>;
let clock: number;
let stopped: boolean;
let unreachable: Set<string>;

function svc() {
  return createMeetingService({
    deliver: async (_ws, to, text) => {
      if (unreachable.has(to)) throw new Error('no quota');
      prompts.push({ to, text });
    },
    broadcast: (_m, change) => void changes.push(change),
    post: async (_ws, ch, text) => void posted.push(`#${ch} ${text}`),
    now: () => clock,
    estop: () => stopped,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => void ((t as { cleared: boolean }).cleared = true),
  });
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const lastTimer = () => timers.filter((t) => !t.cleared).at(-1)!;

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  await fs.rm(dataPath('workspaces.json'), { force: true });
  await fs.rm(meetingsDir(), { recursive: true, force: true });
  await fs.rm(dataPath('chat'), { recursive: true, force: true });
  for (const id of ['lead', 'ann', 'bob']) await createAgent({ id, name: id.toUpperCase() });
  ws = await createWorkspace({ name: 'Shop', caseName: 'shop', agents: ['lead', 'ann', 'bob'], lead: 'lead' });
  prompts = [];
  posted = [];
  changes = [];
  timers = [];
  clock = 1_000_000;
  stopped = false;
  unreachable = new Set();
});

describe('meeting store', () => {
  it('moderator closes the round in review, not in free', () => {
    expect(roundOrder({ participants: ['lead', 'ann', 'bob'], moderator: 'lead', mode: 'review' })).toEqual([
      'ann',
      'bob',
      'lead',
    ]);
    expect(roundOrder({ participants: ['lead', 'ann'], moderator: 'lead', mode: 'free' })).toEqual(['lead', 'ann']);
  });
});

describe('meeting coordinator', () => {
  it('standup: one round robin, coordinator moderates, ends and posts', async () => {
    const s = svc();
    const m = await s.create(ws, {
      topic: 'Daily',
      mode: 'standup',
      participants: ['ann', 'bob'],
      limits: { maxRounds: 3 },
    });
    expect(m.limits.maxRounds).toBe(1);
    expect(m.moderator).toBeUndefined();
    await s.start(m.id);
    await settle();
    expect(prompts.map((p) => p.to)).toEqual(['ann']);
    expect(prompts[0].text).toContain('Topic: Daily');
    await expect(s.agentSay('bob', { text: 'me first' })).rejects.toThrow(/not your turn/);
    await s.agentSay('ann', { text: 'did X' });
    await settle();
    expect(prompts.map((p) => p.to)).toEqual(['ann', 'bob']);
    expect(prompts[1].text).toContain('did X');
    await s.agentSay('bob', { text: 'did Y' });
    const end = (await getMeeting(m.id))!;
    expect(end.state).toBe('ended');
    expect(end.endedReason).toBe('round limit');
    expect(posted[0]).toMatch(/^#general Meeting "Daily" ended \(round limit\)\. 1 round, 2 turns\./);
  });

  it('brainstorm round 1 is parallel; lead closes with meeting_end', async () => {
    const s = svc();
    const m = await s.create(ws, {
      topic: 'Names',
      mode: 'brainstorm',
      participants: ['lead', 'ann', 'bob'],
      limits: { maxRounds: 1, maxChars: 200 },
    });
    expect(m.moderator).toBe('lead');
    await s.start(m.id);
    await settle();
    expect(prompts.map((p) => p.to).sort()).toEqual(['ann', 'bob', 'lead']);
    await s.agentSay('ann', { text: 'a'.repeat(500) });
    await s.agentSay('bob', { pass: true });
    await s.agentSay('lead', { text: 'Zeta', summary: 'Two ideas' });
    await settle();
    let cur = (await getMeeting(m.id))!;
    expect(cur.turns.find((t) => t.by === 'ann')!.text).toMatch(/^a{200}… \[cut at 200 characters\]$/);
    expect(cur.state).toBe('closing');
    expect(prompts.at(-1)).toMatchObject({ to: 'lead' });
    expect(prompts.at(-1)!.text).toContain('meeting_end');
    await expect(s.agentEnd('ann', { summary: 'x' })).rejects.toThrow(/moderator/);
    await s.agentEnd('lead', { summary: 'Picked Zeta', decisions: ['Use Zeta'] });
    cur = (await getMeeting(m.id))!;
    expect(cur.state).toBe('ended');
    expect(posted[0]).toContain('Picked Zeta');
    expect(posted[0]).toContain('- Use Zeta');
  });

  it('timeout skips a turn; everyone passing ends it; private note reaches one agent once', async () => {
    const s = svc();
    const m = await s.create(ws, { topic: 'T', mode: 'free', participants: ['ann', 'bob'], leadModerates: false });
    await s.instruct(m.id, 'be brief', 'bob');
    await s.start(m.id);
    await settle();
    expect(lastTimer().ms).toBe(300_000);
    lastTimer().fn();
    await settle();
    expect(prompts.at(-1)!.to).toBe('bob');
    expect(prompts.at(-1)!.text).toContain('be brief');
    expect(prompts.at(-1)!.text).toContain('(skipped: timeout)');
    await s.agentSay('bob', { pass: true });
    const cur = (await getMeeting(m.id))!;
    expect(cur.state).toBe('ended');
    expect(cur.endedReason).toBe('everyone passed');
    expect(cur.notes).toEqual({});
  });

  it('moderator picks the next speaker; pause/resume re-sends; e-stop ends before the next turn', async () => {
    const s = svc();
    const m = await s.create(ws, { topic: 'T', mode: 'free', participants: ['lead', 'ann', 'bob'] });
    await s.start(m.id);
    await settle();
    expect(prompts[0].to).toBe('lead');
    await s.agentNext('lead', 'bob');
    await s.agentSay('lead', { text: 'bob, go' });
    await settle();
    expect(prompts.at(-1)!.to).toBe('bob');
    await s.pause(m.id);
    await s.resume(m.id);
    await settle();
    expect(prompts.slice(-2).map((p) => p.to)).toEqual(['bob', 'bob']);
    stopped = true;
    await s.agentSay('bob', { text: 'ok' });
    expect((await getMeeting(m.id))!.endedReason).toBe('emergency stop');
  });

  it('an unreachable agent is skipped; one live meeting per agent; agent outside the workspace refused', async () => {
    const s = svc();
    unreachable.add('ann');
    const m = await s.create(ws, { topic: 'T', mode: 'standup', participants: ['ann', 'bob'] });
    await s.start(m.id);
    await settle();
    await settle();
    expect(prompts.map((p) => p.to)).toEqual(['bob']);
    const other = await s.create(ws, { topic: 'U', participants: ['bob'] });
    await expect(s.start(other.id)).rejects.toThrow(/another meeting/);
    await expect(s.create(ws, { topic: 'V', participants: ['stranger'] })).rejects.toThrow(/not in this workspace/);
    await expect(s.agentSay('lead', { text: 'x' })).rejects.toThrow(/not in a meeting/);
  });

  it('recover pauses a running meeting after a restart', async () => {
    const s = svc();
    const m = await s.create(ws, { topic: 'T', participants: ['ann'] });
    await s.start(m.id);
    await svc().recover();
    expect((await getMeeting(m.id))!.state).toBe('paused');
  });
});
