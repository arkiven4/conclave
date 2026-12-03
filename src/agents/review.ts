/**
 * @fileoverview Learning review + verification guard for sessions running as an agent
 * (BRAINSTORM.md P2 step 5; the reference agent `background_review.py`, `verification_stop.py`).
 *
 * WHEN (`profile.review.timing`): `perTurn` every N user prompts, `sessionEnd` after 15 min idle,
 * `off`. HOW, best first (`profile.review.method`, `auto` picks):
 *   1. fork     a headless COPY of the conversation (`capabilities.review.fork`, claude
 *               `--fork-session`): sees the whole context, the live session is untouched
 *   2. oneShot  `review.cli` differs (budget mode, e.g. a local model): one headless call over a
 *               transcript excerpt; the model answers JSON ops that are applied here (no tools needed)
 *   3. stopHook claude only: the Stop hook answers `{decision:"block", reason}`, so the review runs
 *               inside the live turn; `stop_hook_active` prevents a loop
 *   4. typed    the review prompt is typed into the pane once it is idle (any CLI)
 * Bounds: one review in flight per agent, DAILY_REVIEW_BUDGET per agent per day, none while the
 * session is paused on a usage limit or while the e-stop is on.
 *
 * VERIFICATION GUARD (`profile.guards.verify`, claude Stop hook): a turn that edited files and ran
 * no test/build command after the last edit gets ONE follow-up asking for evidence. It never runs
 * anything itself.
 */

import { sensitiveLaunchRefusal, sensitiveWorkspaceForCase } from './sensitive-data.js';
import { isFreeCloudChoice } from './free-mode.js';
import { sanitizeTextForFreeTier } from './free-providers.js';
import { getDataDir } from '../config/instance.js';
import { readCustomModelHosts } from '../custom-model-hosts.js';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { getCli } from '../config/cli-registry/index.js';
import { resolveCliBinDir } from '../utils/cli-resolver.js';
import { claudeProjectsDir } from '../utils/claude-transcript.js';
import { claudeProjectDirName } from '../case-rename.js';
import { getErrorMessage } from '../types.js';
import {
  type AgentProfile,
  type AgentSessionEntry,
  agentDir,
  agentForSession,
  getAgent,
  readJsonFile,
  serialized,
  writeFileAtomic,
} from './agent-store.js';
import { mutateMemory, readMemory, type MemoryTarget } from './memory-store.js';
import { saveSkill } from './skill-store.js';
import { addSummary, transcriptText } from './session-index.js';
import { existingMcpConfigPath, writeMcpConfig } from './snapshot.js';
import { isEstopActive } from './estop.js';

export const DAILY_REVIEW_BUDGET = 20;
const SESSION_END_IDLE_MS = 15 * 60_000;
const REVIEW_TIMEOUT_MS = 10 * 60_000;
const MAX_STDOUT = 256 * 1024;
const ONE_SHOT_TRANSCRIPT_CHARS = 30_000;

export const REVIEW_PROMPT =
  'Conclave learning review. Look back over this session and save what a FUTURE session of you should know. ' +
  'Use the conclave MCP tools:\n' +
  '1. memory_add / memory_replace / memory_remove: durable facts about the user (target user), the project ' +
  '(target project) or yourself (target memory). Short entries; replace or merge instead of piling up; never task progress.\n' +
  '2. skill_create / skill_patch: a reusable, class-level procedure that emerged (steps, commands, pitfalls). ' +
  'Prefer patching an existing skill (skill_list, then skill_view) over creating a narrow new one. ' +
  'If the user corrected how you work, put the lesson in the skill that governs that task.\n' +
  '3. Failure lessons: if something went wrong, record what and how to avoid it (a skill "Pitfalls" line or a memory entry).\n' +
  '4. session_summary_save: 2-5 sentences: what was decided, what failed and why, the outcome.\n' +
  'Never store secrets. If nothing is worth saving, call only session_summary_save and say "Nothing to save."';

export function verifyPrompt(recipe?: string): string {
  return (
    'Conclave verification guard: you changed files in this turn but no test, build or check command ran after the ' +
    `last change. ${recipe ? `This project's verify recipe is: ${recipe}. ` : ''}` +
    'Run the relevant check now and report its result, or say plainly why it cannot be run. Do not claim it works without evidence.'
  );
}

// ---------- per-session counters (in memory; a restart only resets the count) ----------

interface TurnState {
  sinceReview: number;
  hookSeen: boolean;
  working: boolean;
  idleTimer?: NodeJS.Timeout;
  /** A typed nudge to send when the pane next goes idle. */
  pendingTyped?: boolean;
}
const turns = new Map<string, TurnState>();
const inFlight = new Set<string>();
const state = (sid: string): TurnState => {
  let t = turns.get(sid);
  if (!t) turns.set(sid, (t = { sinceReview: 0, hookSeen: false, working: false }));
  return t;
};

/** Minimal view of a Conclave session the review needs. */
export interface ReviewSession {
  id: string;
  mode: string;
  workingDir: string;
  claudeSessionId?: string;
  isLimitPaused?: boolean;
  writeViaMux(data: string): Promise<boolean>;
}

// ---------- daily budget ----------

const today = () => new Date().toISOString().slice(0, 10);
export async function takeBudget(agentId: string): Promise<boolean> {
  return serialized(async () => {
    const p = join(agentDir(agentId), 'review-state.json');
    const cur = ((await readJsonFile(p).catch(() => undefined)) ?? {}) as {
      day?: string;
      count?: number;
      total?: number;
    };
    const count = cur.day === today() ? (cur.count ?? 0) : 0;
    if (count >= DAILY_REVIEW_BUDGET) return false;
    const next = { day: today(), count: count + 1, total: (cur.total ?? 0) + 1, lastReviewAt: Date.now() };
    await writeFileAtomic(p, JSON.stringify(next, null, 2));
    return true;
  });
}

// ---------- the review runners ----------

export function fill(args: string[], values: Record<string, string>): string[] {
  return args.map((a) => (/^\{\w+\}$/.test(a) ? (values[a.slice(1, -1)] ?? '') : a));
}

export function binaryFor(mode: string): string | undefined {
  const entry = getCli(mode);
  const dir = resolveCliBinDir(mode);
  return entry && dir ? join(dir, entry.discovery.binaries[0]) : undefined;
}

const liveChildren = new Set<ChildProcess>();

/** E-stop: end every running review / learn / curator call. Returns how many were signalled. */
export function cancelHeadlessRuns(): number {
  const n = liveChildren.size;
  for (const c of liveChildren) c.kill('SIGTERM');
  return n;
}

/** Runs one headless CLI call; resolves with stdout (bounded). Never a shell. */
export function runHeadless(
  bin: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number }
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((done) => {
    const child = spawn(bin, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'ignore'] });
    liveChildren.add(child);
    let out = '';
    child.stdout.on('data', (b: Buffer) => {
      if (out.length < MAX_STDOUT) out += b.toString('utf-8');
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs ?? REVIEW_TIMEOUT_MS);
    child.on('error', () => {
      liveChildren.delete(child);
      clearTimeout(timer);
      done({ code: -1, stdout: out });
    });
    child.on('close', (code) => {
      liveChildren.delete(child);
      clearTimeout(timer);
      done({ code, stdout: out });
    });
  });
}

function reviewEnv(sessionId: string): NodeJS.ProcessEnv {
  // The MCP server inside the fork addresses the agent through this session id (write gate).
  return { ...process.env, CONCLAVE_MUX: '1', CONCLAVE_SESSION_ID: sessionId };
}

/** A path from hook data must be a claude transcript, never anything else on disk. */
export function safeTranscriptPath(p: unknown): string | undefined {
  if (typeof p !== 'string' || !p.endsWith('.jsonl')) return undefined;
  const root = resolve(claudeProjectsDir()) + sep;
  const full = resolve(p);
  return full.startsWith(root) ? full : undefined;
}

function transcriptPathFor(s: ReviewSession): string {
  return join(claudeProjectsDir(), claudeProjectDirName(s.workingDir), `${s.claudeSessionId || s.id}.jsonl`);
}

export async function readTail(path: string, max = 2 * 1024 * 1024): Promise<string> {
  const fh = await fs.open(path, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - max);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const text = buf.toString('utf-8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    await fh.close();
  }
}

const ONE_SHOT_INSTRUCTIONS =
  'You review a coding session for an agent with persistent memory. Reply with ONE JSON object and nothing else:\n' +
  '{"memory":[{"target":"memory|user|project","op":"add","text":"..."}],' +
  '"skills":[{"name":"kebab-name","description":"one line","body":"markdown steps"}],"summary":"2-5 sentences"}\n' +
  'Only durable facts, preferences and reusable procedures; no task progress, no secrets. Empty arrays are fine.\n';

export interface OneShotOps {
  memory?: Array<{ target?: string; op?: string; text?: string }>;
  skills?: Array<{ name?: string; description?: string; body?: string }>;
  summary?: string;
}

/** The last balanced {...} in the output that parses. */
export function extractJsonObject(out: string): OneShotOps | undefined {
  for (let end = out.lastIndexOf('}'); end > 0; end = out.lastIndexOf('}', end - 1)) {
    let depth = 0;
    for (let i = end; i >= 0; i--) {
      if (out[i] === '}') depth++;
      else if (out[i] === '{' && --depth === 0) {
        try {
          const v = JSON.parse(out.slice(i, end + 1));
          if (v && typeof v === 'object' && !Array.isArray(v)) return v as OneShotOps;
        } catch {
          /* keep looking */
        }
        break;
      }
    }
  }
  return undefined;
}

/** Apply a one-shot review's ops through the normal (redacting, scanning, capped) writers. */
export async function applyOneShot(
  agent: AgentProfile,
  entry: AgentSessionEntry,
  sessionId: string,
  ops: OneShotOps
): Promise<{ applied: number; refused: number }> {
  let applied = 0;
  let refused = 0;
  const prov = { writer: 'review' as const, session: sessionId };
  const sensitive = await sensitiveWorkspaceForCase(entry.caseName);
  for (const m of (ops.memory ?? []).slice(0, 10)) {
    const target = (['memory', 'user', 'project'] as const).find((t) => t === m.target) ?? 'memory';
    const allowed =
      (target === 'user' ? agent.permissions.writeUser : agent.permissions.writeMemory) &&
      (target === 'project' || !sensitive);
    if (!allowed || typeof m.text !== 'string' || (target === 'project' && !entry.caseName)) {
      refused++;
      continue;
    }
    await mutateMemory(target as MemoryTarget, { op: 'add', text: m.text }, prov, {
      agentId: agent.id,
      caseName: entry.caseName,
    }).then(
      () => applied++,
      () => refused++
    );
  }
  for (const k of (ops.skills ?? []).slice(0, 3)) {
    if (sensitive || !agent.permissions.writeSkills || !k.name || !k.description || !k.body) {
      refused++;
      continue;
    }
    await saveSkill(
      agent.id,
      {
        name: k.name,
        description: k.description,
        body: k.body,
        writer: 'review',
        autoApprove: agent.permissions.autoApproveSkills,
      },
      'create'
    ).then(
      () => applied++,
      () => refused++
    );
  }
  if (typeof ops.summary === 'string' && ops.summary.trim()) {
    addSummary(agent.id, sessionId, ops.summary.slice(0, 4000), { caseName: entry.caseName });
    applied++;
  }
  return { applied, refused };
}

export type ReviewOutcome = 'fork' | 'oneShot' | 'typed' | 'skipped' | 'failed';

/** Run a review now (fork / oneShot / typed). Bounded; never throws. */
export async function runReview(s: ReviewSession, reason: string): Promise<ReviewOutcome> {
  const entry = await agentForSession(s.id).catch(() => undefined);
  const agent = entry ? await getAgent(entry.agentId).catch(() => undefined) : undefined;
  if (!entry || !agent || (agent.review.timing === 'off' && reason !== 'manual')) return 'skipped';
  if (isEstopActive() || s.isLimitPaused || inFlight.has(agent.id)) return 'skipped';
  if (!(await takeBudget(agent.id))) return 'skipped';
  inFlight.add(agent.id);
  try {
    const reviewMode = agent.review.cli ?? s.mode;
    // A headless review runs on the CLI's own account, whatever endpoint the session used.
    const where = { dir: s.workingDir, caseName: entry.caseName };
    if (await sensitiveLaunchRefusal({ cli: reviewMode, model: agent.review.model }, where)) return 'skipped';
    const caps = getCli(reviewMode)?.capabilities.review;
    const modelArgs = agent.review.model && caps?.modelArgs ? fill(caps.modelArgs, { model: agent.review.model }) : [];
    const method = agent.review.method;
    const bin = binaryFor(reviewMode);

    if ((method === 'auto' || method === 'fork') && reviewMode === s.mode && caps?.fork && bin) {
      const mcpConfig = existingMcpConfigPath(s.id) ?? (await writeMcpConfig(s.id));
      const args = [
        ...fill(caps.fork, { resumeId: s.claudeSessionId || s.id, prompt: REVIEW_PROMPT, mcpConfig }),
        ...modelArgs,
      ];
      const r = await runHeadless(bin, args, { cwd: s.workingDir, env: reviewEnv(s.id) });
      if (r.code !== 0) console.warn(`[agents] fork review for ${s.id} exited ${r.code}`);
      return r.code === 0 ? 'fork' : 'failed';
    }
    if ((method === 'auto' || method === 'fork') && caps?.oneShot && bin) {
      const transcript = transcriptText(await readTail(transcriptPathFor(s)).catch(() => ''));
      if (transcript) {
        const mem = await readMemory('memory', agent.id).catch(() => undefined);
        const endpoints = await readCustomModelHosts(getDataDir()).catch(() => []);
        const rawPrompt =
          ONE_SHOT_INSTRUCTIONS +
          `\nCurrent memory entries (do not repeat them):\n${(mem?.entries ?? []).map((e) => `- ${e.text}`).join('\n') || '(none)'}\n` +
          `\nSession transcript (most recent part):\n${transcript.slice(-ONE_SHOT_TRANSCRIPT_CHARS)}\n`;
        const prompt = isFreeCloudChoice({ cli: reviewMode, model: agent.review.model }, endpoints)
          ? sanitizeTextForFreeTier(rawPrompt)
          : rawPrompt;
        const r = await runHeadless(bin, [...fill(caps.oneShot, { prompt }), ...modelArgs], {
          cwd: s.workingDir,
          env: { ...process.env },
        });
        const ops = extractJsonObject(r.stdout);
        if (!ops) return 'failed';
        await applyOneShot(agent, entry, s.id, ops);
        return 'oneShot';
      }
    }
    // Universal fallback: ask the live session itself.
    return (await s.writeViaMux(`${REVIEW_PROMPT.replace(/\n/g, ' ')}\r`)) ? 'typed' : 'failed';
  } catch (err) {
    console.warn(`[agents] review failed for ${s.id}: ${getErrorMessage(err)}`);
    return 'failed';
  } finally {
    inFlight.delete(agent.id);
  }
}

// ---------- verification guard ----------

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const EVIDENCE_RE =
  /\b(?:test|tests|vitest|jest|pytest|mocha|cargo\s+(?:test|build|check|clippy)|go\s+(?:test|build|vet)|tsc|typecheck|lint|eslint|build|make|gradlew?|mvn|ctest|check|verify)\b/i;

/** True when the LAST user turn edited files and ran no evidence command after the last edit. */
export function needsVerification(jsonl: string): boolean {
  const rows = jsonl.split('\n');
  let editedAt = -1;
  let evidenceAt = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    const line = rows[i];
    if (!line) continue;
    let row: { type?: string; message?: { content?: unknown } };
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const c = row.message?.content;
    if (row.type === 'user' && (typeof c === 'string' || (Array.isArray(c) && c.some((x) => x?.type === 'text'))))
      break;
    if (row.type !== 'assistant' || !Array.isArray(c)) continue;
    for (const part of c as Array<{ type?: string; name?: string; input?: { command?: unknown } }>) {
      if (part?.type !== 'tool_use') continue;
      if (part.name && EDIT_TOOLS.has(part.name) && editedAt < 0) editedAt = i;
      if (part.name === 'Bash' && typeof part.input?.command === 'string' && EVIDENCE_RE.test(part.input.command)) {
        if (evidenceAt < 0) evidenceAt = i;
      }
    }
  }
  return editedAt >= 0 && evidenceAt < editedAt;
}

async function verifyRecipe(caseName?: string): Promise<string | undefined> {
  if (!caseName) return undefined;
  const mem = await readMemory('project', undefined, caseName).catch(() => undefined);
  for (const e of mem?.entries ?? []) {
    const m = /^verify:\s*(.+)$/im.exec(e.text);
    if (m) return m[1].trim().slice(0, 300);
  }
  return undefined;
}

// ---------- event entry points ----------

export interface HookReply {
  decision: 'block';
  reason: string;
}

/**
 * Called from POST /api/hook-event for sessions running as an agent. Returns a Stop-hook reply
 * when the turn must continue (verification follow-up or in-turn review), else undefined.
 */
export async function onAgentHookEvent(
  event: string,
  data: Record<string, unknown> | undefined,
  s: ReviewSession
): Promise<HookReply | undefined> {
  const entry = await agentForSession(s.id).catch(() => undefined);
  if (!entry) return undefined;
  const agent = await getAgent(entry.agentId).catch(() => undefined);
  if (!agent) return undefined;
  const t = state(s.id);
  t.hookSeen = true;
  if (event === 'prompt_submitted') {
    t.sinceReview++;
    armSessionEnd(s, agent);
    return undefined;
  }
  if (event !== 'stop' || data?.stop_hook_active === true) return undefined;

  if (agent.guards.verify && !isEstopActive()) {
    const path = safeTranscriptPath(data?.transcript_path);
    const jsonl = path ? await readTail(path, 1024 * 1024).catch(() => '') : '';
    if (jsonl && needsVerification(jsonl))
      return { decision: 'block', reason: verifyPrompt(await verifyRecipe(entry.caseName)) };
  }

  if (agent.review.timing === 'perTurn' && t.sinceReview >= agent.review.every) {
    t.sinceReview = 0;
    if (agent.review.method === 'stopHook') {
      if (!isEstopActive() && (await takeBudget(agent.id))) return { decision: 'block', reason: REVIEW_PROMPT };
      return undefined;
    }
    if (agent.review.method === 'typed') t.pendingTyped = true;
    else
      void runReview(
        { ...s, claudeSessionId: typeof data?.session_id === 'string' ? data.session_id : s.claudeSessionId },
        'perTurn'
      );
  }
  return undefined;
}

/** Turn tracking for CLIs without hooks: a working→idle transition is one turn. */
export function onAgentSessionActivity(kind: 'working' | 'idle', s: ReviewSession, agent: AgentProfile): void {
  const t = state(s.id);
  if (kind === 'working') {
    t.working = true;
    return;
  }
  if (!t.hookSeen && t.working) t.sinceReview++;
  t.working = false;
  armSessionEnd(s, agent);
  if (t.pendingTyped || (!t.hookSeen && agent.review.timing === 'perTurn' && t.sinceReview >= agent.review.every)) {
    t.pendingTyped = false;
    t.sinceReview = 0;
    void runReview(s, 'perTurn');
  }
}

function armSessionEnd(s: ReviewSession, agent: AgentProfile): void {
  const t = state(s.id);
  if (t.idleTimer) clearTimeout(t.idleTimer);
  if (agent.review.timing !== 'sessionEnd') return;
  t.idleTimer = setTimeout(() => {
    if (t.sinceReview > 0 || t.hookSeen) {
      t.sinceReview = 0;
      void runReview(s, 'sessionEnd');
    }
  }, SESSION_END_IDLE_MS);
  t.idleTimer.unref?.();
}

/** Listener entry: looks the agent up (cheap map read) and feeds the turn counter. Never throws. */
export function noteAgentActivity(kind: 'working' | 'idle', s: ReviewSession): void {
  void agentForSession(s.id)
    .then(async (e) => {
      const agent = e ? await getAgent(e.agentId) : undefined;
      if (agent) onAgentSessionActivity(kind, s, agent);
    })
    .catch(() => {});
}

/** The view of a live Session the review needs (Session is not imported here, to keep this module testable). */
export function reviewSessionOf(session: {
  id: string;
  mode: string;
  workingDir: string;
  claudeSessionId: string | null;
  isLimitPaused: boolean;
  writeViaMux(data: string): Promise<boolean>;
}): ReviewSession {
  return {
    id: session.id,
    mode: session.mode,
    workingDir: session.workingDir,
    claudeSessionId: session.claudeSessionId ?? undefined,
    isLimitPaused: session.isLimitPaused,
    writeViaMux: (d) => session.writeViaMux(d),
  };
}

export function forgetAgentSession(sessionId: string): void {
  const t = turns.get(sessionId);
  if (t?.idleTimer) clearTimeout(t.idleTimer);
  turns.delete(sessionId);
}
