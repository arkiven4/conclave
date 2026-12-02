/**
 * @fileoverview Conclave insights and learning graph (BRAINSTORM.md P2 #5, #6). Read only: counters come
 * from Conclave's per-session counters (live sessions) or the copy saved on the agent's session entry when
 * a session closed; skill use from `skill-usage.json`; reviews from `review-state.json`.
 */
import { taskCounts } from './task-store.js';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { claudeProjectsDir } from '../utils/claude-transcript.js';
import { claudeProjectDirName } from '../case-rename.js';
import { agentDir, readJsonFile, sessionsOfAgent } from './agent-store.js';
import { readMemory } from './memory-store.js';
import { listSkills, readLearned, skillUsage } from './skill-store.js';

export interface LiveCounters {
  inputTokens: number;
  outputTokens: number;
  totalCost: number;
}

const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024;

/**
 * Tokens from a claude transcript's `message.usage` rows (one per API response; a response split over
 * several rows repeats its usage, so rows are de-duplicated by message id). Input counts cache reads and
 * writes. Undefined when there is no transcript (other CLIs, or one too large to read).
 */
export async function transcriptTokens(
  file: string,
  since = Infinity
): Promise<{ inputTokens: number; outputTokens: number; recentTokens: number } | undefined> {
  try {
    if ((await fs.stat(file)).size > MAX_TRANSCRIPT_BYTES) return undefined;
    const seen = new Set<string>();
    let inputTokens = 0;
    let outputTokens = 0;
    let recentTokens = 0; // input + output of rows stamped at or after `since`
    for (const line of (await fs.readFile(file, 'utf-8')).split('\n')) {
      if (!line.includes('"usage"')) continue;
      try {
        const row = JSON.parse(line) as {
          timestamp?: string;
          message?: { id?: string; usage?: Record<string, number> };
        };
        const m = row.message;
        const u = m?.usage;
        if (!u || (m.id && seen.has(m.id))) continue;
        if (m.id) seen.add(m.id);
        const i = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        inputTokens += i;
        outputTokens += u.output_tokens || 0;
        if (row.timestamp && Date.parse(row.timestamp) >= since) recentTokens += i + (u.output_tokens || 0);
      } catch {
        /* a torn last line */
      }
    }
    return { inputTokens, outputTokens, recentTokens };
  } catch {
    return undefined;
  }
}

export async function agentInsights(agentId: string, live: (sessionId: string) => LiveCounters | undefined) {
  const sessions = await sessionsOfAgent(agentId);
  const totals = { inputTokens: 0, outputTokens: 0, totalCost: 0 };
  // Last 7 days, from claude transcripts only (other CLIs keep no dated usage).
  const weekStart = Date.now() - 7 * 86_400_000;
  let weekTokens = 0;
  let liveCount = 0;
  let goals = 0;
  for (const s of sessions) {
    const c = live(s.sessionId);
    if (c) liveCount++;
    let u = c ?? s.usage;
    if (s.goal) goals++;
    // The interactive CLI no longer prints tokens to the terminal, so Conclave's counters stay 0 there.
    const t = s.workingDir
      ? await transcriptTokens(
          join(claudeProjectsDir(), claudeProjectDirName(s.workingDir), `${s.sessionId}.jsonl`),
          weekStart
        )
      : undefined;
    if (t) weekTokens += t.recentTokens;
    if (t && !(u?.inputTokens || u?.outputTokens))
      u = { totalCost: u?.totalCost ?? 0, inputTokens: t.inputTokens, outputTokens: t.outputTokens };
    if (!u) continue;
    totals.inputTokens += u.inputTokens || 0;
    totals.outputTokens += u.outputTokens || 0;
    totals.totalCost += u.totalCost || 0;
  }
  const usage = await skillUsage(agentId);
  const skills = await listSkills(agentId);
  const review = ((await readJsonFile(join(agentDir(agentId), 'review-state.json')).catch(() => undefined)) ?? {}) as {
    total?: number;
    lastReviewAt?: number;
  };
  const learned = (await readLearned(1000)).filter((e) => e.agentId === agentId);
  return {
    sessions: { total: sessions.length, live: liveCount, goals, lastStartedAt: sessions[0]?.startedAt ?? null },
    ...totals,
    weekTokens,
    totalCost: Math.round(totals.totalCost * 10000) / 10000,
    reviews: { total: review.total ?? 0, lastAt: review.lastReviewAt ?? null },
    skills: {
      active: skills.filter((s) => s.status === 'active').length,
      draft: skills.filter((s) => s.status === 'draft').length,
      archived: skills.filter((s) => s.status === 'archived').length,
      learned: learned.length,
      uses: Object.entries(usage)
        .map(([name, u]) => ({ name, count: u.count, lastAt: u.lastUsedAt }))
        .sort((a, b) => b.count - a.count),
    },
    memory: { entries: (await readMemory('memory', agentId)).entries.length },
    tasks: await taskCounts(agentId),
  };
}

const STOP = new Set(
  'this that with from have will when then them they their there what which into your about after before only also each than more most some such very just should would could never always using used uses'.split(
    ' '
  )
);
export function keywords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) ?? []).filter((w) => !STOP.has(w)));
}

export interface GraphNode {
  id: string;
  kind: 'skill' | 'memory';
  label: string;
  status?: string;
}
export interface GraphEdge {
  from: string;
  to: string;
  kind: 'related' | 'keywords';
  shared?: string[];
}

/** Skill + memory nodes; edges from declared related_skills and from >= 2 shared keywords. */
export async function agentGraph(agentId: string): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
  const skills = (await listSkills(agentId)).filter((s) => s.status !== 'archived');
  const mem = (await readMemory('memory', agentId)).entries;
  const nodes: GraphNode[] = [
    ...skills.map((s) => ({ id: `skill:${s.name}`, kind: 'skill' as const, label: s.name, status: s.status })),
    ...mem.map((m, i) => ({ id: `memory:${i}`, kind: 'memory' as const, label: m.text.slice(0, 80) })),
  ];
  const edges: GraphEdge[] = [];
  const names = new Set(skills.map((s) => s.name));
  const seen = new Set<string>();
  const add = (e: GraphEdge) => {
    const key = [e.from, e.to].sort().join('|');
    if (e.from === e.to || seen.has(key)) return;
    seen.add(key);
    edges.push(e);
  };
  for (const s of skills)
    for (const r of s.related_skills)
      if (names.has(r)) add({ from: `skill:${s.name}`, to: `skill:${r}`, kind: 'related' });
  const kw = [
    ...skills.map((s) => ({ id: `skill:${s.name}`, k: keywords(`${s.name} ${s.description} ${s.body}`) })),
    ...mem.map((m, i) => ({ id: `memory:${i}`, k: keywords(m.text) })),
  ];
  // shortcut: O(n^2) over nodes; fine for capped memory and tens of skills, index by keyword past ~500 nodes.
  for (let i = 0; i < kw.length; i++)
    for (let j = i + 1; j < kw.length; j++) {
      const shared = [...kw[i].k].filter((w) => kw[j].k.has(w));
      if (shared.length >= 2) add({ from: kw[i].id, to: kw[j].id, kind: 'keywords', shared: shared.slice(0, 5) });
    }
  return { nodes, edges };
}
