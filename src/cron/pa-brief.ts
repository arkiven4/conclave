/**
 * @fileoverview Scheduled PA Brief generator (Phase 2 Pro).
 *
 * Summarizes active workspaces, running/pending tasks, and live sessions, and posts
 * a concise daily brief into each workspace's `#general` channel (or returns it).
 */

import { listAgents } from '../agents/agent-store.js';
import { appendMessage } from '../agents/chat-store.js';
import { listTasks } from '../agents/task-store.js';
import { listWorkspaces, type Workspace } from '../agents/workspace-store.js';

export interface PaBriefSummary {
  workspaceId: string;
  workspaceName: string;
  openTasks: number;
  doneTasks: number;
  failedTasks: number;
  text: string;
}

export async function buildPaBriefText(ws: Workspace): Promise<PaBriefSummary> {
  const tasks = await listTasks();
  const wsTasks = tasks.filter((t) => t.caseName === ws.caseName);
  const open = wsTasks.filter((t) => t.state === 'queued' || t.state === 'running');
  const done = wsTasks.filter((t) => t.state === 'done');
  const failed = wsTasks.filter((t) => t.state === 'failed');

  const lines = [
    `**Daily PA Brief — ${ws.name}**`,
    `- Tasks: ${open.length} open, ${done.length} done, ${failed.length} failed`,
  ];
  for (const t of open.slice(0, 5)) {
    lines.push(`  • [${t.state}] ${t.title} → \`${t.to}\``);
  }
  if (failed.length > 0) {
    lines.push(
      `- Needs attention: ${failed
        .slice(0, 3)
        .map((t) => `"${t.title}"`)
        .join(', ')}`
    );
  }
  return {
    workspaceId: ws.id,
    workspaceName: ws.name,
    openTasks: open.length,
    doneTasks: done.length,
    failedTasks: failed.length,
    text: lines.join('\n'),
  };
}

export async function runPaBrief(opts: { workspaceId?: string; now?: number } = {}): Promise<PaBriefSummary[]> {
  const workspaces = await listWorkspaces();
  const agents = await listAgents();
  const pa = agents.find((a) => a.role === 'assistant');
  const targets = opts.workspaceId ? workspaces.filter((w) => w.id === opts.workspaceId) : workspaces;
  const results: PaBriefSummary[] = [];

  for (const ws of targets) {
    if (!ws.channels.some((c) => c.id === 'general')) continue;
    const summary = await buildPaBriefText(ws);
    await appendMessage(
      ws,
      {
        channel: 'general',
        author: pa ? { kind: 'agent', id: pa.id, name: pa.name } : { kind: 'system', id: 'system', name: 'System' },
        text: summary.text,
      },
      opts.now ?? Date.now()
    );
    results.push(summary);
  }
  return results;
}
