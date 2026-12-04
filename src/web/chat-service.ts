/**
 * @fileoverview Conclave chat delivery (BRAINSTORM K, L step 4). Posting a message stores it, tells
 * the page (SSE `chat:message`), and for a HUMAN message hands it to the agents it is for:
 *
 * - a DM goes to that agent;
 * - `@mentions` go to the agents named;
 * - a reply in a thread goes to the agents that already spoke in it (so a conversation continues
 *   without repeating the mention); in `#tasks` it also reaches the task's worker;
 * - anything else in a channel goes to the workspace lead, when there is one.
 *
 * Agent posts are never delivered to anyone: two agents cannot set each other off in a loop.
 * Agents hand work to each other with delegate_task, which has its own limits.
 *
 * Each agent has ONE chat session per workspace and a queue: a message waits until the session
 * is idle, then goes in as one paste plus Enter. The first message starts the session.
 * shortcut: the agent -> session map is in memory, so after a restart the next message starts a
 * fresh chat session; persist it if conversations must survive restarts.
 */

import { getAgent, type AgentProfile as Agent } from '../agents/agent-store.js';
import {
  appendMessage,
  dmChannel,
  parseMentions,
  readThread,
  taskThreadRoot,
  type ChatAuthor,
  type ChatMessage,
} from '../agents/chat-store.js';
import { getTask, type Task } from '../agents/task-store.js';
import { workspaceForCase, type Workspace } from '../agents/workspace-store.js';
import { ORG_ROOT } from '../agents/org-store.js';
import { getDoc, putDoc } from '../agents/conclave-db.js';
import { isSensitiveFreeTierFile, sanitizeTextForFreeTier } from '../agents/free-providers.js';

export interface ChatDeps {
  /** Starts the agent's chat session in the workspace's folder with a first prompt; returns its id. */
  start(ws: Workspace, agent: Agent, prompt: string): Promise<string>;
  /** Types one prompt and presses Enter. */
  send(sessionId: string, prompt: string): Promise<void>;
  alive(sessionId: string): boolean;
  working(sessionId: string): boolean;
  broadcast(ws: Workspace, message: ChatMessage): void;
  /** True when this agent/session runs on a free cloud tier (scrub secrets and sensitive attachments). */
  isFreeTier?(ws: Workspace, agentId: string, sessionId?: string): Promise<boolean>;
  now?(): number;
  sleep?(ms: number): Promise<void>;
  /** How long a queued message waits for a busy agent before it is sent anyway. */
  maxWaitMs?: number;
  /** Persist `(ws, agent) -> sessionId` in conclave.db across restarts (default true). */
  persistSessions?: boolean;
}

const ONE_LINE = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function deliveryPrompt(
  ws: Workspace,
  msg: ChatMessage,
  fromName: string,
  opts: { freeTier?: boolean } = {}
): string {
  const where = msg.channel.startsWith('dm-') ? 'a direct message' : `#${msg.channel}`;
  const reply = msg.thread ?? msg.id;
  const text = opts.freeTier ? sanitizeTextForFreeTier(msg.text) : msg.text;
  const files = opts.freeTier
    ? (msg.files ?? []).filter((f) => !isSensitiveFreeTierFile(f.name) && !isSensitiveFreeTierFile(f.path))
    : msg.files;
  return [
    `[Conclave] New message for you in workspace "${ws.name}", ${where}, from ${fromName} (the user):`,
    '',
    text,
    ...(files?.length
      ? ['', 'Files (in your working folder):', ...files.map((f) => `- ${f.path} (${f.name}, ${f.size} bytes)`)]
      : []),
    '',
    `Reply with the post_message tool: channel "${msg.channel}", thread "${reply}". ` +
      'The user only sees what you post there, not your terminal.',
  ].join('\n');
}

export function createChatService(deps: ChatDeps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const maxWait = deps.maxWaitMs ?? 10 * 60_000;
  const persist = deps.persistSessions !== false;
  const sessions = new Map<string, { id: string; startedAt: number; sawWork: boolean }>();
  const queues = new Map<string, Promise<void>>();
  const idleWaiters = new Map<string, Set<() => void>>();

  function getSession(key: string): { id: string; startedAt: number; sawWork: boolean } | undefined {
    const cached = sessions.get(key);
    if (cached) return cached;
    if (!persist) return undefined;
    try {
      const saved = getDoc<{ id: string; startedAt: number }>('chat-session', key);
      if (saved?.id && deps.alive(saved.id)) {
        const entry = { id: saved.id, startedAt: saved.startedAt || now(), sawWork: true };
        sessions.set(key, entry);
        return entry;
      }
    } catch {
      /* DB unavailable in isolated unit tests */
    }
    return undefined;
  }

  function setSession(key: string, entry: { id: string; startedAt: number; sawWork: boolean }): void {
    sessions.set(key, entry);
    if (!persist) return;
    try {
      putDoc('chat-session', key, { id: entry.id, startedAt: entry.startedAt }, entry.startedAt);
    } catch {
      /* DB unavailable in isolated unit tests */
    }
  }

  function waitForIdleSignal(sessionId: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      let set = idleWaiters.get(sessionId);
      if (!set) {
        set = new Set();
        idleWaiters.set(sessionId, set);
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        set?.delete(finish);
        if (set && set.size === 0) idleWaiters.delete(sessionId);
        resolve();
      };
      set.add(finish);
      void sleep(timeoutMs).then(finish);
    });
  }

  function notifyIdle(sessionId: string): void {
    const set = idleWaiters.get(sessionId);
    if (!set) return;
    for (const fn of [...set]) fn();
  }

  async function waitIdle(key: string): Promise<void> {
    const end = now() + maxWait;
    for (;;) {
      const s = getSession(key);
      if (!s || !deps.alive(s.id)) return;
      const busy = deps.working(s.id);
      if (busy) s.sawWork = true;
      // A fresh session is idle before it picks up its first prompt; wait until it worked once (or 90 s).
      const settled = s.sawWork || now() - s.startedAt > 90_000;
      if ((!busy && settled) || now() > end) return;
      await waitForIdleSignal(s.id, deps.sleep ? 1000 : 5000);
    }
  }

  async function deliverOne(ws: Workspace, agentId: string, prompt: string): Promise<void> {
    const key = `${ws.id}:${agentId}`;
    await waitIdle(key);
    const s = getSession(key);
    if (s && deps.alive(s.id)) {
      const safePrompt = (await deps.isFreeTier?.(ws, agentId, s.id)) ? sanitizeTextForFreeTier(prompt) : prompt;
      await deps.send(s.id, safePrompt);
      s.sawWork = false;
      s.startedAt = now();
      setSession(key, s);
      return;
    }
    const agent = await getAgent(agentId);
    if (!agent) return;
    const safePrompt = (await deps.isFreeTier?.(ws, agentId)) ? sanitizeTextForFreeTier(prompt) : prompt;
    const id = await deps.start(ws, agent, safePrompt);
    setSession(key, { id, startedAt: now(), sawWork: false });
  }

  /** Serialized per agent (chat and meetings share one queue); rejects when delivery fails. */
  function queued(ws: Workspace, agentId: string, prompt: string): Promise<void> {
    const key = `${ws.id}:${agentId}`;
    const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(() => deliverOne(ws, agentId, prompt));
    queues.set(key, run);
    void run
      .catch(() => {})
      .finally(() => {
        if (queues.get(key) === run) queues.delete(key);
      });
    return run;
  }

  /** A failure is posted to the channel so the user sees it. */
  function enqueue(ws: Workspace, agentId: string, prompt: string, msg: ChatMessage): Promise<void> {
    return queued(ws, agentId, prompt).catch(async (err) => {
      const note = await appendMessage(ws, {
        channel: msg.channel,
        thread: msg.thread ?? msg.id,
        author: { kind: 'system', id: 'conclave', name: 'Conclave' },
        text: `Could not reach ${agentId}: ${ONE_LINE(String((err as Error)?.message ?? err), 300)}`,
      }).catch(() => undefined);
      if (note) deps.broadcast(ws, note);
    });
  }

  async function recipients(ws: Workspace, msg: ChatMessage): Promise<{ agents: string[]; worker?: Task }> {
    if (msg.channel.startsWith('dm-')) return { agents: [msg.channel.slice(3)] };
    const named = await Promise.all(ws.agents.map(async (id) => ({ id, name: (await getAgent(id))?.name ?? id })));
    const mentioned = parseMentions(msg.text, named);
    if (msg.thread) {
      const thread = await readThread(ws.id, msg.channel, msg.thread).catch(() => [] as ChatMessage[]);
      const spoke = thread.filter((m) => m.author.kind === 'agent').map((m) => m.author.id);
      const root = thread[0];
      const task = root?.taskId ? await getTask(root.taskId) : undefined;
      const agents = [...new Set([...mentioned, ...spoke])].filter((a) => ws.agents.includes(a));
      // A live task's worker hears the reply in its own session; its chat session is not woken too.
      if (task?.workerSessionId && deps.alive(task.workerSessionId))
        return { agents: agents.filter((a) => a !== task.to), worker: task };
      return { agents };
    }
    if (mentioned.length) return { agents: mentioned };
    return { agents: ws.lead ? [ws.lead] : [] };
  }

  return {
    /** Meeting turns ride the agent's chat session and queue. */
    deliver: queued,

    /** The user's message. Stored and broadcast before delivery starts; delivery runs in the background. */
    async postHuman(
      ws: Workspace,
      input: {
        channel: string;
        thread?: string;
        text: string;
        files?: ChatMessage['files'];
        priority?: ChatMessage['priority'];
        requestAck?: boolean;
      },
      author: ChatAuthor
    ): Promise<ChatMessage> {
      const draft = await appendMessage(ws, { ...input, author });
      deps.broadcast(ws, draft);
      const { agents, worker } = await recipients(ws, draft);
      if (worker?.workerSessionId) {
        const rawP = `[Conclave] The user replied in the thread of your task "${worker.title}":\n\n${draft.text}\n\nKeep working on the task; answer in the thread with post_message (channel "tasks", thread "${draft.thread}") if a reply is needed.`;
        const freeWorker = await deps.isFreeTier?.(ws, worker.to, worker.workerSessionId);
        void deps
          .send(worker.workerSessionId, freeWorker ? sanitizeTextForFreeTier(rawP) : rawP)
          .catch(() => undefined);
      }
      for (const a of agents) {
        const freeAgent = !!(await deps.isFreeTier?.(ws, a, sessions.get(`${ws.id}:${a}`)?.id));
        void enqueue(ws, a, deliveryPrompt(ws, draft, author.name, { freeTier: freeAgent }), draft);
      }
      return { ...draft, to: agents };
    },

    /** An agent's post. Never delivered. */
    async postAgent(
      ws: Workspace,
      agent: { id: string; name: string },
      input: { channel: string; thread?: string; text: string }
    ): Promise<ChatMessage> {
      if (!ws.agents.includes(agent.id)) throw new Error('not in workspace');
      if (input.channel.startsWith('dm-') && input.channel !== dmChannel(agent.id))
        throw new Error("another agent's DM");
      const msg = await appendMessage(ws, { ...input, author: { kind: 'agent', id: agent.id, name: agent.name } });
      deps.broadcast(ws, msg);
      return msg;
    },

    /** Delegation shown in #tasks: the hand-off as a thread root, each change as a reply. */
    async taskChanged(task: Task, change: string): Promise<void> {
      const ws = await workspaceForCase(task.caseName);
      if (!ws) return;
      const who = async (id: string): Promise<ChatAuthor> =>
        id === ORG_ROOT
          ? { kind: 'human', id: ORG_ROOT, name: 'You' }
          : { kind: 'agent', id, name: (await getAgent(id))?.name ?? id };
      const toName = (await getAgent(task.to))?.name ?? task.to;
      let root = await taskThreadRoot(ws.id, task.id);
      if (!root) {
        root = await appendMessage(ws, {
          channel: 'tasks',
          author: await who(task.from),
          text: ONE_LINE(`@${task.to} ${task.title}\n\n${task.brief}`, 8000),
          taskId: task.id,
        });
        deps.broadcast(ws, root);
        if (change === 'created') return;
      }
      const text =
        task.result && ['done', 'partial', 'blocked', 'failed', 'review'].includes(change)
          ? `**${task.result.status}**${change === 'review' ? ' (needs lead check)' : ''}: ${task.result.summary}` +
            (task.result.files.length ? `\n\nFiles: ${task.result.files.join(', ')}` : '')
          : ({
              created: '',
              started: `${toName} started.`,
              rerouted: `Moved to another model${task.reason ? `: ${task.reason}` : ''}.`,
              held: `On hold${task.reason ? `: ${task.reason}` : ''}.`,
              failed: `Failed${task.reason ? `: ${task.reason}` : ''}.`,
              cancelled: 'Cancelled.',
            }[change] ?? `${change}${task.reason ? `: ${task.reason}` : ''}`);
      if (!text) return;
      const author: ChatAuthor = ['started', 'done', 'partial', 'blocked', 'review'].includes(change)
        ? await who(task.to)
        : { kind: 'system', id: 'conclave', name: 'Conclave' };
      const reply = await appendMessage(ws, { channel: 'tasks', thread: root.id, author, text, taskId: task.id });
      deps.broadcast(ws, reply);
    },

    /** A stored message changed (reaction, pin, edit): the page replaces it by id. */
    changed: (ws: Workspace, msg: ChatMessage) => deps.broadcast(ws, msg),

    /** Wake any `waitIdle` waiter for `sessionId` immediately when it becomes idle. */
    notifyIdle,

    /** For tests and the agent panel: the chat session of an agent in a workspace. */
    sessionOf: (wsId: string, agentId: string) => getSession(`${wsId}:${agentId}`)?.id,
    sessionState(wsId: string, agentId: string): { sessionId?: string; alive: boolean; working: boolean } {
      const id = getSession(`${wsId}:${agentId}`)?.id;
      const alive = !!id && deps.alive(id);
      return { sessionId: alive ? id : undefined, alive, working: alive && deps.working(id!) };
    },
  };
}

export type ChatService = ReturnType<typeof createChatService>;
