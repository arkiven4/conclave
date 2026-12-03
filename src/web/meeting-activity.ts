import { type Meeting } from '../agents/meeting-store.js';
import { type Workspace } from '../agents/workspace-store.js';
import { type Task } from '../agents/task-store.js';
import { safeText } from './meeting-activity-formats.js';
import { createActivityReader, type ActivitySource } from './meeting-activity-readers.js';
import { ActivityBuffer } from './meeting-activity-rules.js';

export const ACTIVITY_LEASE_MS = 45_000;
const READ_INTERVAL_MS = 2500;
const DISCOVERY_INTERVAL_MS = 12_500;
const MAX_LEASES = 128;
export interface ActivityViewer {
  clientId: string;
  username: string | null;
}

interface LocalActivityViewer {
  connected(): boolean;
  authorize(): Promise<boolean>;
  send(payload: { mid: string; agents: Record<string, unknown>; tasks: unknown }): void;
}

interface ActivitySession {
  id: string;
  identity: string;
  busy: boolean;
  model?: string;
  planRemaining?: number;
  context?: number;
  needsApproval?: boolean;
  resolve(): Promise<ActivitySource | undefined>;
}

interface Deps {
  meeting(mid: string): Promise<Meeting | undefined>;
  workspace(id: string): Promise<Workspace | undefined>;
  session(ws: Workspace, agent: string): ActivitySession | undefined;
  tasks(): Promise<Task[]>;
  connected(viewer: ActivityViewer): boolean;
  authorize(viewer: ActivityViewer): Promise<boolean>;
  send(viewer: ActivityViewer, payload: unknown): void;
  now?(): number;
}

interface Feed {
  identity: string;
  nextDiscovery: number;
  source?: ActivitySource;
  reader?: ReturnType<typeof createActivityReader>;
  buffer: ActivityBuffer;
}
interface Room {
  leases: Map<string, ActivityViewer & { expires: number; local?: LocalActivityViewer }>;
  feeds: Map<string, Feed>;
  changes: Map<string, string>;
  lastTasks: string;
  timer?: NodeJS.Timeout;
}

export function createMeetingActivity(deps: Deps) {
  const now = deps.now ?? Date.now;
  const rooms = new Map<string, Room>();
  const stop = (mid: string, room: Room) => {
    if (room.timer) clearTimeout(room.timer);
    for (const feed of room.feeds.values()) feed.reader?.close();
    if (rooms.get(mid) === room) rooms.delete(mid);
  };
  const sweep = (mid: string, room: Room) => {
    for (const [id, lease] of room.leases) {
      if (lease.expires <= now() || !(lease.local?.connected() ?? deps.connected(lease))) room.leases.delete(id);
    }
    if (!room.leases.size && rooms.get(mid) === room) stop(mid, room);
    return room.leases.size > 0 && rooms.get(mid) === room;
  };

  async function readFeed(mid: string, room: Room, agent: string, session: ActivitySession, since: number) {
    let feed = room.feeds.get(agent);
    if (feed?.identity !== session.identity) {
      feed?.reader?.close();
      feed = { identity: session.identity, nextDiscovery: 0, buffer: new ActivityBuffer() };
      room.feeds.set(agent, feed);
    }
    if (now() >= feed.nextDiscovery) {
      feed.nextDiscovery = now() + DISCOVERY_INTERVAL_MS;
      const source = await session.resolve();
      if (!sweep(mid, room)) return;
      if (source && (source.path !== feed.source?.path || source.conversation !== feed.source?.conversation)) {
        feed.reader?.close();
        feed.reader = createActivityReader(source, since);
        feed.buffer = new ActivityBuffer();
        feed.source = source;
      }
    }
    if (!feed.reader) return;
    const rows = await feed.reader.read().catch(() => undefined);
    if (!sweep(mid, room)) return;
    for (const { key, event } of rows ?? []) feed.buffer.add(key, event);
    const summary = feed.buffer.snapshot(session.busy && !!rows, now());
    return {
      ...summary,
      sessionId: session.id,
      model: summary.model ?? safeText(session.model, 100),
      context: session.context ?? summary.context,
      planRemaining: session.planRemaining,
      needsApproval: session.needsApproval || undefined,
    };
  }

  async function update(mid: string, room: Room) {
    if (!sweep(mid, room)) return;
    await Promise.all(
      [...room.leases.values()].map(async (viewer) => {
        if (await (viewer.local?.authorize() ?? deps.authorize(viewer))) return;
        if (room.leases.get(viewer.clientId) === viewer) room.leases.delete(viewer.clientId);
      })
    );
    if (!sweep(mid, room)) return;
    const meeting = await deps.meeting(mid);
    const ws = meeting && meeting.state !== 'ended' ? await deps.workspace(meeting.workspace) : undefined;
    if (!meeting || !ws) return stop(mid, room);
    if (!sweep(mid, room)) return;
    const participants = meeting.participants.filter((id) => ws.agents.includes(id));
    const changed: Record<string, unknown> = {};
    for (const agent of new Set([...room.feeds.keys(), ...room.changes.keys(), ...participants])) {
      if (!sweep(mid, room)) return;
      const session = participants.includes(agent) ? deps.session(ws, agent) : undefined;
      let value;
      if (session && meeting.startedAt) {
        value = await readFeed(mid, room, agent, session, meeting.startedAt).catch(() => undefined);
      } else {
        room.feeds.get(agent)?.reader?.close();
        room.feeds.delete(agent);
      }
      const serialized = value ? JSON.stringify(value) : undefined;
      if (serialized !== room.changes.get(agent)) {
        if (serialized === undefined) room.changes.delete(agent);
        else room.changes.set(agent, serialized);
        changed[agent] = value ?? null;
      }
    }
    const tasks = (await deps.tasks())
      .filter(
        (t) =>
          t.caseName === ws.caseName &&
          ws.agents.includes(t.from) &&
          ws.agents.includes(t.to) &&
          (participants.includes(t.from) || participants.includes(t.to)) &&
          (t.createdAt >= (meeting.startedAt ?? meeting.createdAt) || t.state === 'queued' || t.state === 'running')
      )
      .slice(0, 80)
      .map(({ id, from, to, state, title }) => ({ id, from, to, state, title: safeText(title, 180) }));
    const serialized = JSON.stringify(tasks);
    if (!sweep(mid, room)) return;
    if (Object.keys(changed).length || serialized !== room.lastTasks) {
      room.lastTasks = serialized;
      for (const viewer of room.leases.values()) {
        const payload = { mid, agents: changed, tasks };
        if (viewer.local) viewer.local.send(payload);
        else deps.send(viewer, payload);
      }
    }
  }

  const schedule = (mid: string, room: Room, delay: number) => {
    room.timer = setTimeout(() => {
      void update(mid, room)
        .catch(() => {})
        .finally(() => {
          if (sweep(mid, room)) schedule(mid, room, READ_INTERVAL_MS);
        });
    }, delay).unref();
  };

  return {
    lease(meeting: Meeting, viewer: ActivityViewer, open: boolean, local?: LocalActivityViewer) {
      const mid = meeting.id;
      let room = rooms.get(mid);
      if (room && !sweep(mid, room)) room = undefined;
      const existing = room?.leases.get(viewer.clientId);
      if (!open) {
        if (existing?.username === viewer.username && room) {
          room.leases.delete(viewer.clientId);
          sweep(mid, room);
        }
        return null;
      }
      if (meeting.state === 'ended' || !(local?.connected() ?? deps.connected(viewer))) return null;
      for (const [otherMid, otherRoom] of rooms) {
        if (otherMid === mid || otherRoom.leases.get(viewer.clientId)?.username !== viewer.username) continue;
        otherRoom.leases.delete(viewer.clientId);
        sweep(otherMid, otherRoom);
      }
      const total = [...rooms.values()].reduce((sum, r) => sum + r.leases.size, 0);
      if (!existing && total >= MAX_LEASES) return null;
      if (!room) {
        room = { leases: new Map(), feeds: new Map(), changes: new Map(), lastTasks: '[]' };
        rooms.set(mid, room);
        schedule(mid, room, 0);
      }
      room.leases.set(viewer.clientId, { ...viewer, local, expires: now() + ACTIVITY_LEASE_MS });
      return {
        mid,
        agents: Object.fromEntries<unknown>([...room.changes].map(([id, value]) => [id, JSON.parse(value) as unknown])),
        tasks: JSON.parse(room.lastTasks) as unknown,
      };
    },
    close() {
      for (const [mid, room] of rooms) stop(mid, room);
    },
  };
}

export type MeetingActivity = ReturnType<typeof createMeetingActivity>;
