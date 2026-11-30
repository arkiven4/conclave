/**
 * @fileoverview Conclave meetings (BRAINSTORM D, L step 6): the stored meeting and the pure turn rules.
 * One JSON file per meeting under `dataPath('meetings')`, 0600, written temp file + rename through
 * the shared serialized writer. The coordinator (web/meeting-service.ts) owns timers and delivery.
 *
 * Turn order per mode: standup = one round robin; brainstorm = round 1 all at once, then round
 * robin; review / research / planning / debate = round robin with the moderator closing each
 * round; free = the moderator picks (meeting_next), else round robin.
 * shortcut: debate is plain round robin in the order the user listed the participants (that is
 * where the sides alternate); add explicit sides if the order is not enough.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { dataPath } from '../config/instance.js';
import { AGENT_ID_PATTERN, AgentStoreError, readJsonFile, serialized, writeFileAtomic } from './agent-store.js';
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
  startedAt?: number;
  updatedAt: number;
}

export const meetingsDir = () => dataPath('meetings');
const fileOf = (id: string) => {
  if (!MEETING_ID_PATTERN.test(id)) throw new AgentStoreError(`Meeting ${id} not found`, 'not_found');
  return join(meetingsDir(), `${id}.json`);
};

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
  })
  .strict();

export function makeMeeting(
  ws: { id: string; lead?: string },
  input: z.infer<typeof CreateMeetingSchema>,
  now = Date.now()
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
    moderator: input.leadModerates && ws.lead && participants.includes(ws.lead) ? ws.lead : undefined,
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
  await serialized(() => writeFileAtomic(fileOf(m.id), JSON.stringify(m, null, 2) + '\n'));
}

export async function getMeeting(id: string): Promise<Meeting | undefined> {
  return (await readJsonFile(fileOf(id))) as Meeting | undefined;
}

export async function listMeetings(workspace?: string): Promise<Meeting[]> {
  const names = await fs.readdir(meetingsDir()).catch(() => [] as string[]);
  const all = await Promise.all(
    names
      .filter((n) => n.endsWith('.json') && MEETING_ID_PATTERN.test(n.slice(0, -5)))
      .map((n) => getMeeting(n.slice(0, -5)).catch(() => undefined))
  );
  return all
    .filter((m): m is Meeting => !!m && (!workspace || m.workspace === workspace))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export const isLive = (m: Meeting) => m.state === 'running' || m.state === 'paused' || m.state === 'closing';
