/**
 * @fileoverview Conclave meetings (BRAINSTORM D, L step 6): the stored meeting and the pure turn rules.
 * One row per meeting in conclave.db, written through the shared serialized writer. The coordinator (web/meeting-service.ts) owns timers and delivery.
 *
 * Turn order per mode: standup = one round robin; brainstorm = round 1 all at once, then round
 * robin; review / research / planning / debate = round robin with the moderator closing each
 * round; free = the moderator picks (meeting_next), else round robin.
 * shortcut: debate is plain round robin in the order the user listed the participants (that is
 * where the sides alternate); add explicit sides if the order is not enough.
 */

import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AGENT_ID_PATTERN, AgentStoreError, serialized } from './agent-store.js';
import { db } from './conclave-db.js';
import { WORKSPACE_ID_PATTERN } from './workspace-store.js';

export const MEETING_MODES = ['standup', 'brainstorm', 'debate', 'review', 'research', 'planning', 'free'] as const;
export type MeetingMode = (typeof MEETING_MODES)[number];
export const MEETING_ID_PATTERN = /^mt-[a-z0-9]{4,12}-[a-f0-9]{6}$/;
/** How many earlier turns a turn prompt carries (never the whole transcript). */
export const CONTEXT_TURNS = 6;

export const LimitsSchema = z
  .object({
    maxRounds: z.number().int().min(1).max(10).default(3),
    maxChars: z.number().int().min(200).max(8000).default(2000),
    turnTimeoutSec: z.number().int().min(30).max(1800).default(300),
    maxMinutes: z.number().int().min(1).max(240).default(60),
  })
  .strict();
export type MeetingLimits = z.infer<typeof LimitsSchema>;

export interface MeetingTurn {
  /** Agent id, or 'human' for an instruction from the user to everyone. */
  by: string;
  round: number;
  text: string;
  pass?: boolean;
  skipped?: 'timeout' | 'unreachable';
  ts: number;
}

export type MeetingState = 'draft' | 'running' | 'paused' | 'closing' | 'ended';

export interface Meeting {
  id: string;
  workspace: string;
  /** Channel the meeting started from; the summary is posted there at the end. */
  channel: string;
  topic: string;
  mode: MeetingMode;
  participants: string[];
  /** Agent id of the moderator (the workspace lead), or undefined: the coordinator moderates. */
  moderator?: string;
  limits: MeetingLimits;
  state: MeetingState;
  round: number;
  /** Who still speaks this round, in order (the head is next). */
  queue: string[];
  /** Whose turn is open now (several in brainstorm round 1). */
  waiting: string[];
  turnStartedAt?: number;
  /** The moderator picked the next speaker (meeting_next). */
  nextPick?: string;
  turns: MeetingTurn[];
  summary: string;
  decisions: string[];
  /** Private instructions for an agent's next turn only. */
  notes: Record<string, string>;
  /** Agent whose terminal is on the stage. */
  shared?: string;
  endedReason?: string;
  createdAt: number;
  /** Scheduled start (epoch ms): the server starts the draft then. */
  startAt?: number;
  startedAt?: number;
  updatedAt: number;
}

const checkId = (id: string) => {
  if (!MEETING_ID_PATTERN.test(id)) throw new AgentStoreError(`Meeting ${id} not found`, 'not_found');
  return id;
};

/** Removes every stored meeting (tests). */
export function clearMeetings(): void {
  db().prepare('DELETE FROM meetings').run();
}

export function newMeetingId(now = Date.now()): string {
  return `mt-${now.toString(36)}-${randomBytes(3).toString('hex')}`;
}

export const CreateMeetingSchema = z
  .object({
    topic: z.string().trim().min(1).max(500),
    mode: z.enum(MEETING_MODES).default('free'),
    participants: z.array(z.string().regex(AGENT_ID_PATTERN)).min(1).max(12),
    channel: z.string().max(44).default('general'),
    /** false = the coordinator moderates even when the lead takes part. */
    leadModerates: z.boolean().default(true),
    limits: LimitsSchema.partial().default({}),
    /** Start it later by itself (epoch ms, up to 30 days ahead); absent = the user presses Start. */
    startAt: z.number().int().positive().optional(),
  })
  .strict();

export function makeMeeting(
  ws: { id: string; lead?: string },
  input: z.infer<typeof CreateMeetingSchema>,
  now = Date.now(),
  opts: { freeTierLead?: boolean } = {}
): Meeting {
  if (!WORKSPACE_ID_PATTERN.test(ws.id)) throw new AgentStoreError('Bad workspace', 'invalid');
  const participants = [...new Set(input.participants)];
  const limits = LimitsSchema.parse(input.limits);
  if (input.mode === 'standup') limits.maxRounds = 1;
  return {
    id: newMeetingId(now),
    workspace: ws.id,
    channel: input.channel,
    topic: input.topic,
    mode: input.mode,
    participants,
    moderator:
      !opts.freeTierLead && input.leadModerates && ws.lead && participants.includes(ws.lead) ? ws.lead : undefined,
    limits,
    state: 'draft',
    round: 0,
    queue: [],
    waiting: [],
    turns: [],
    summary: '',
    decisions: [],
    notes: {},
    createdAt: now,
    ...(input.startAt && input.startAt > now ? { startAt: Math.min(input.startAt, now + 30 * 86_400_000) } : {}),
    updatedAt: now,
  };
}

/** Speaking order for one round: the moderator closes it in the modes where it sums up. */
export function roundOrder(m: Pick<Meeting, 'participants' | 'moderator' | 'mode'>): string[] {
  const closes = m.moderator && ['review', 'research', 'planning', 'debate'].includes(m.mode);
  return closes ? [...m.participants.filter((p) => p !== m.moderator), m.moderator!] : [...m.participants];
}

/** Round 1 of a brainstorm opens every turn at once (independent ideas, no anchoring). */
export const parallelRound = (m: Pick<Meeting, 'mode' | 'round'>) => m.mode === 'brainstorm' && m.round === 1;

/** Every turn of the round passed (or was skipped): nothing left to say. */
export function roundAllPassed(m: Pick<Meeting, 'turns' | 'round'>): boolean {
  const own = m.turns.filter((t) => t.round === m.round && t.by !== 'human');
  return own.length > 0 && own.every((t) => t.pass || t.skipped);
}

export async function saveMeeting(m: Meeting): Promise<void> {
  await serialized(async () => {
    checkId(m.id);
    db()
      .prepare(
        `INSERT OR REPLACE INTO meetings (id, ws, channel, state, created_at, updated_at, doc)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(m.id, m.workspace, m.channel, m.state, m.createdAt, m.updatedAt, JSON.stringify(m));
  });
}

export async function getMeeting(id: string): Promise<Meeting | undefined> {
  const row = db().prepare('SELECT doc FROM meetings WHERE id = ?').get(checkId(id));
  return row ? (JSON.parse(row.doc as string) as Meeting) : undefined;
}

export async function listMeetings(workspace?: string): Promise<Meeting[]> {
  const rows = (
    workspace
      ? db().prepare('SELECT doc FROM meetings WHERE ws = ? ORDER BY created_at DESC, id LIMIT 500').all(workspace)
      : db().prepare('SELECT doc FROM meetings ORDER BY created_at DESC, id LIMIT 500').all()
  ) as Array<{ doc: string }>;
  return rows.map((r) => JSON.parse(r.doc) as Meeting);
}

export const isLive = (m: Meeting) => m.state === 'running' || m.state === 'paused' || m.state === 'closing';
