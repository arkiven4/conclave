import { randomUUID } from 'node:crypto';
import type { RawData, WebSocket } from 'ws';
import { z } from 'zod';
import { AGENT_ID_PATTERN, getAgent } from '../agents/agent-store.js';
import { CharacterRecipeSchema, saveCharacter, type CharacterRecipe } from '../agents/character-store.js';
import type { Meeting } from '../agents/meeting-store.js';
import type { Workspace } from '../agents/workspace-store.js';
import { ApiErrorCode } from '../types/api.js';
import type { ChatService } from './chat-service.js';
import type { MeetingActivity } from './meeting-activity.js';
import {
  CAMERA_JPEG_BYTES,
  type CameraBrowser,
  type CameraCharacter,
  type CameraLauncher,
  type CameraPage,
  type CameraScene,
} from './meeting-camera-renderer.js';
import { buildReplay } from './public/conclave/meeting-replay-logic.js';

export const CAMERA_VIEWERS = 4;
export const CAMERA_CONTROL_BYTES = 8 * 1024;
const MAX_CANVASES = 12;
const IDLE_MS = 60_000;
const PING_MS = 15_000;
const REFRESH_MS = 2500;
const ids = z
  .array(z.string().regex(AGENT_ID_PATTERN))
  .max(6)
  .refine((a) => new Set(a).size === a.length);
const fps = z.number().int().min(1).max(12).default(12);
const controls = z.union([
  z.strictObject({ type: z.literal('visible'), agentIds: ids, fps }),
  z.strictObject({ type: z.literal('visible'), agents: ids, fps }).transform(({ agents, ...rest }) => ({
    ...rest,
    agentIds: agents,
  })),
  z.strictObject({
    type: z.literal('replay'),
    positionMs: z.number().min(0),
    playing: z.boolean(),
    speed: z.number().int().min(1).max(8),
    revision: z.number().int().min(1).max(0xffffffff),
  }),
]);

type Replay = Extract<z.output<typeof controls>, { type: 'replay' }>;
type Control = z.output<typeof controls>;
const recipeControl = z.strictObject({
  type: z.literal('recipe'),
  revision: z.number().int().min(1).max(0xffffffff),
  recipe: CharacterRecipeSchema,
  fps,
});

interface Dependencies {
  launch: CameraLauncher;
  meeting(mid: string): Promise<Meeting | undefined>;
  workspace(id: string): Promise<Workspace | undefined>;
  character(id: string, previous?: CameraCharacter): Promise<CameraCharacter | null>;
  session: ChatService['sessionState'];
  approval(): Set<string>;
  activity?: MeetingActivity;
}

interface Room {
  meeting: Meeting;
  workspace: Workspace;
  viewers: Set<Viewer>;
  activityId: string;
  activity: CameraScene['activity'];
  page?: Promise<CameraPage>;
  sent?: Meeting;
  dirty: boolean;
  rendering: boolean;
  refreshing: boolean;
  refreshAt: number;
  replay?: ReturnType<typeof buildReplay>;
}

interface CameraClient {
  socket: WebSocket;
  authorize(): Promise<boolean>;
  controls: number[];
  alive: boolean;
}

interface Viewer extends CameraClient {
  key: number;
  room: Room;
  visible: Map<string, CameraCharacter | null>;
  requestedFps: number;
  due: Map<string, number>;
  replay?: Replay & { time: number };
  pending: Promise<void>;
  queued: number;
}

interface Maker extends CameraClient {
  id: string;
  username: string | undefined;
  page?: Promise<CameraPage>;
  recipe?: z.output<typeof recipeControl>;
  due: number;
  refreshAt: number;
  operation?: Promise<void>;
  saving: boolean;
}

function cameraError(socket: WebSocket, errorCode: string, message: string, agentId?: string, revision?: number) {
  if (ready(socket)) {
    socket.send(JSON.stringify({ type: 'error', errorCode, message, agentId, revision }));
  }
}

function packet(id: string, revision: number, jpeg: Buffer) {
  const tag = Buffer.alloc(1 + Buffer.byteLength(id) + 4);
  tag[0] = Buffer.byteLength(id);
  tag.write(id, 1);
  tag.writeUInt32BE(revision, tag.length - 4);
  return Buffer.concat([tag, jpeg]);
}

function ready(socket: WebSocket) {
  return socket.readyState === 1 && socket.bufferedAmount === 0;
}

function sendFrame(socket: WebSocket, id: string, revision: number, jpeg: Buffer) {
  if (
    !ready(socket) ||
    jpeg.length < 4 ||
    jpeg.length > CAMERA_JPEG_BYTES ||
    jpeg.readUInt16BE(0) !== 0xffd8 ||
    jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9
  )
    return false;
  socket.send(packet(id, revision, jpeg), { binary: true });
  return true;
}

function rawBuffer(data: RawData): Buffer {
  return Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
}

export function createMeetingCameras(deps: Dependencies) {
  const rooms = new Map<string, Room>();
  const viewers = new Set<Viewer | Maker>();
  let serial = 0;
  let browser: Promise<CameraBrowser> | undefined;
  let closing: Promise<void> | undefined;
  let retryAt = 0;
  let idle: NodeJS.Timeout | undefined;
  let tick: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let stopped = false;

  function allowed(room: Room, replay: boolean) {
    const participants = replay ? room.replay?.participants : room.meeting.participants;
    return (participants ?? []).filter((id) => room.workspace.agents.includes(id));
  }

  function closePage(room: Room) {
    const page = room.page;
    room.page = room.sent = undefined;
    if (page) void page.then((p) => p.close()).catch(() => {});
  }

  function cameraActivity(agents: Record<string, unknown>): CameraScene['activity'] {
    return Object.fromEntries(
      Object.entries(agents).map(([id, value]) => {
        const state = value as { active?: unknown; needsApproval?: boolean } | null;
        return [id, { active: !!state?.active, needsApproval: !!state?.needsApproval }];
      })
    );
  }

  function activityLease(room: Room, open: boolean) {
    const connected = () => [...room.viewers].some((v) => v.visible.size > 0);
    const snapshot = deps.activity?.lease(room.meeting, { clientId: room.activityId, username: null }, open, {
      connected,
      authorize: async () => (await Promise.all([...room.viewers].map((v) => v.authorize()))).some(Boolean),
      send: ({ agents }) => {
        Object.assign(room.activity, cameraActivity(agents));
        room.dirty = true;
      },
    });
    if (snapshot) {
      room.activity = cameraActivity(snapshot.agents);
      room.dirty = true;
    } else if (!open) room.activity = {};
  }

  function demand(room: Room) {
    const result = new Map<string, { agent: CameraCharacter; viewers: Viewer[] }>();
    for (const viewer of room.viewers) {
      for (const [id, agent] of viewer.visible) {
        if (!agent) continue;
        const key = viewer.replay ? `${viewer.key}:${id}` : id;
        const tile = result.get(key);
        if (tile) tile.viewers.push(viewer);
        else result.set(key, { agent, viewers: [viewer] });
      }
    }
    return result;
  }

  function sync(room: Room) {
    room.dirty = true;
    if (!demand(room).size) closePage(room);
    if (![...room.viewers].some((v) => v.visible.size) || room.meeting.state === 'ended') activityLease(room, false);
  }

  function stopBrowser() {
    const current = browser;
    browser = undefined;
    if (current) closing = current.then((b) => b.close()).catch(() => {});
    return closing;
  }

  function detach(viewer: Viewer | Maker) {
    if (!viewers.delete(viewer)) return;
    if ('room' in viewer) {
      const room = viewer.room;
      room.viewers.delete(viewer);
      sync(room);
      if (!room.viewers.size) rooms.delete(room.meeting.id);
    } else {
      void viewer.page?.then((page) => page.close()).catch(() => {});
    }
    if (!viewers.size) {
      clearInterval(tick);
      clearInterval(heartbeat);
      tick = heartbeat = undefined;
      if (!stopped) idle = setTimeout(() => void stopBrowser(), IDLE_MS).unref();
    }
  }

  function end(viewer: Viewer | Maker, code: number, errorCode: string, message: string) {
    cameraError(viewer.socket, errorCode, message);
    viewer.socket.close(code, message);
    detach(viewer);
  }

  function getBrowser() {
    if (browser) return browser;
    if (Date.now() < retryAt) return Promise.reject(new Error('Camera renderer is cooling down'));
    const current = Promise.resolve(closing).then(() =>
      deps.launch(() => {
        if (browser !== current) return;
        browser = undefined;
        for (const viewer of viewers) end(viewer, 1011, ApiErrorCode.OPERATION_FAILED, 'Camera renderer disconnected');
      })
    );
    browser = current;
    void current.catch(() => {
      if (browser === current) {
        browser = undefined;
        retryAt = Date.now() + IDLE_MS;
      }
    });
    return current;
  }

  function prune(viewer: Viewer) {
    const scope = allowed(viewer.room, !!viewer.replay);
    for (const id of viewer.visible.keys()) {
      if (!scope.includes(id)) {
        viewer.visible.delete(id);
        viewer.due.delete(id);
      }
    }
  }

  function meetingChanged(meeting: Meeting) {
    const room = rooms.get(meeting.id);
    if (!room || meeting === room.meeting || meeting.updatedAt < room.meeting.updatedAt) return;
    room.meeting = structuredClone(meeting);
    room.replay = meeting.state === 'ended' ? buildReplay(meeting) : undefined;
    for (const viewer of room.viewers) {
      prune(viewer);
    }
    sync(room);
  }

  function withinCanvasLimit() {
    const makers = [...viewers].filter((viewer) => 'id' in viewer).length;
    return [...rooms.values()].reduce((count, room) => count + demand(room).size, makers) <= MAX_CANVASES;
  }

  async function apply(viewer: Viewer, control: Control) {
    if (!viewers.has(viewer)) return;
    const room = viewer.room;
    if (control.type === 'replay') {
      if (!room.replay || control.positionMs > room.replay.duration) {
        return end(viewer, 1008, ApiErrorCode.INVALID_INPUT, 'Replay is outside the ended meeting timeline');
      }
      if (viewer.replay && control.revision <= viewer.replay.revision) return;
      viewer.replay = { ...control, time: Date.now() };
      if (!withinCanvasLimit()) return end(viewer, 1008, ApiErrorCode.RATE_LIMITED, 'Camera canvas limit reached');
    } else {
      const scope = allowed(room, !!viewer.replay);
      if (!control.agentIds.every((id) => scope.includes(id))) {
        return end(viewer, 1008, ApiErrorCode.FORBIDDEN, 'Camera agent is outside this meeting');
      }
      const entries = await Promise.all(
        control.agentIds.map(async (id) => [id, await deps.character(id, viewer.visible.get(id) ?? undefined)] as const)
      );
      if (!viewers.has(viewer)) return;
      const currentScope = allowed(room, !!viewer.replay);
      if (!control.agentIds.every((id) => currentScope.includes(id))) {
        return end(viewer, 1008, ApiErrorCode.FORBIDDEN, 'Camera agent is outside this meeting');
      }
      viewer.visible = new Map(entries);
      if (!withinCanvasLimit()) return end(viewer, 1008, ApiErrorCode.RATE_LIMITED, 'Camera canvas limit reached');
      viewer.requestedFps = control.fps;
      for (const id of viewer.due.keys()) if (!viewer.visible.has(id)) viewer.due.delete(id);
    }
    sync(room);
  }

  async function refresh(room: Room) {
    room.refreshing = true;
    room.refreshAt = Date.now() + REFRESH_MS;
    try {
      const meeting = await deps.meeting(room.meeting.id);
      const workspace = meeting && (await deps.workspace(meeting.workspace));
      for (const viewer of [...room.viewers]) {
        if (!meeting || !workspace || workspace.id !== room.workspace.id || !(await viewer.authorize())) {
          end(viewer, 1008, ApiErrorCode.FORBIDDEN, 'Meeting camera access ended');
        }
      }
      if (!meeting || !workspace || !room.viewers.size) return;
      room.workspace = workspace;
      if (meeting.updatedAt > room.meeting.updatedAt) meetingChanged(meeting);
      for (const viewer of room.viewers) prune(viewer);
      const visible = [...room.viewers].map((viewer) => ({ viewer, set: viewer.visible }));
      const characters = new Map(visible.flatMap(({ set }) => [...set]));
      await Promise.all(
        [...characters].map(async ([id, previous]) => {
          characters.set(id, await deps.character(id, previous ?? undefined).catch(() => null));
        })
      );
      for (const { viewer, set } of visible) {
        if (!viewers.has(viewer) || viewer.visible !== set) continue;
        for (const [id, previous] of set) {
          set.set(id, characters.get(id) ?? null);
          if (!withinCanvasLimit()) set.set(id, previous);
        }
      }
      sync(room);
      if (room.meeting.state !== 'ended' && demand(room).size) activityLease(room, true);
    } finally {
      room.refreshing = false;
    }
  }

  async function render(room: Room) {
    const wanted = demand(room);
    if (!wanted.size) return;
    const now = Date.now();
    const deliveries = new Map<string, { viewer: Viewer; revision: number; visible: Viewer['visible'] }[]>();
    const tiles = [...wanted].map(([key, { agent, viewers: subscribers }]) => {
      const eligible = subscribers.filter((v) => ready(v.socket) && (v.due.get(agent.id) ?? 0) <= now);
      if (eligible.length)
        deliveries.set(
          key,
          eligible.map((viewer) => ({ viewer, revision: viewer.replay?.revision ?? 0, visible: viewer.visible }))
        );
      const replay = subscribers[0].replay;
      const positionMs = replay
        ? Math.min(room.replay!.duration, replay.positionMs + (replay.playing ? (now - replay.time) * replay.speed : 0))
        : undefined;
      return {
        key,
        agent,
        fps: Math.max(...subscribers.map((v) => v.requestedFps)),
        positionMs,
        capture: !!eligible.length,
      };
    });
    if (!deliveries.size && !room.dirty) return;
    room.rendering = true;
    room.dirty = false;
    try {
      if (!room.page) {
        const page = getBrowser().then((b) =>
          b.page(room.meeting.id, () => {
            if (room.page !== page) return;
            for (const viewer of room.viewers)
              end(viewer, 1011, ApiErrorCode.OPERATION_FAILED, 'Meeting camera page crashed');
          })
        );
        room.page = page;
      }
      const current = room.page;
      const page = await current;
      if (room.page !== current) return;
      if (room.dirty) return;
      const meeting = room.meeting;
      const live = Object.fromEntries(meeting.participants.map((id) => [id, deps.session(meeting.workspace, id)]));
      const approval = deps.approval();
      const scene: CameraScene = {
        meeting:
          room.sent === meeting
            ? undefined
            : {
                id: meeting.id,
                state: meeting.state,
                participants: meeting.participants,
                queue: meeting.queue,
                waiting: meeting.waiting,
                round: meeting.round,
                turns: meeting.turns,
                createdAt: meeting.createdAt,
                startedAt: meeting.startedAt,
                updatedAt: meeting.updatedAt,
              },
        live,
        activity: meeting.state === 'ended' ? {} : room.activity,
        approval: Object.keys(live).filter((id) => approval.has(live[id]?.sessionId ?? '')),
        tiles,
      };
      const frames = await page.render(scene);
      if (room.page !== current) return;
      room.sent = meeting;
      for (const { key, jpeg } of frames) {
        const sent = Date.now();
        const tile = wanted.get(key);
        if (!tile) continue;
        const { id } = tile.agent;
        for (const { viewer, revision, visible } of deliveries.get(key) ?? []) {
          const ws = viewer.socket;
          if (
            !viewers.has(viewer) ||
            viewer.visible !== visible ||
            viewer.visible.get(id)?.avatar !== tile.agent.avatar ||
            (viewer.replay?.revision ?? 0) !== revision ||
            !ready(ws) ||
            (viewer.due.get(id) ?? 0) > sent
          )
            continue;
          if (!jpeg) {
            cameraError(ws, ApiErrorCode.OPERATION_FAILED, 'Could not render character camera', id);
            viewer.visible.delete(id);
            sync(room);
            continue;
          }
          if (sendFrame(ws, id, revision, jpeg)) viewer.due.set(id, sent + 1000 / viewer.requestedFps);
        }
      }
    } catch {
      for (const viewer of room.viewers)
        end(viewer, 1011, ApiErrorCode.OPERATION_FAILED, 'Could not start meeting cameras');
    } finally {
      room.rendering = false;
    }
  }

  function connected(maker: Maker) {
    return viewers.has(maker) && maker.socket.readyState === 1;
  }

  async function makerAllowed(maker: Maker) {
    return connected(maker) && (await maker.authorize()) && !!(await getAgent(maker.id)) && connected(maker);
  }

  function makerPage(maker: Maker) {
    maker.page ??= getBrowser()
      .then((b) =>
        b.page(`maker-${++serial}`, () => {
          if (viewers.has(maker)) end(maker, 1011, ApiErrorCode.OPERATION_FAILED, 'Could not show the preview.');
        })
      )
      .catch((error) => {
        if (viewers.has(maker)) end(maker, 1011, ApiErrorCode.OPERATION_FAILED, 'Could not show the preview.');
        throw error;
      });
    return maker.page;
  }

  async function renderMaker(maker: Maker) {
    if (maker.refreshAt <= Date.now()) {
      maker.refreshAt = Date.now() + REFRESH_MS;
      if (!(await makerAllowed(maker))) {
        if (viewers.has(maker)) end(maker, 1008, ApiErrorCode.FORBIDDEN, 'Character preview access ended');
        return;
      }
    }
    const control = maker.recipe;
    if (!control || maker.due > Date.now() || !ready(maker.socket)) return;
    maker.due = Date.now() + 1000 / control.fps;
    const page = await makerPage(maker);
    if (!viewers.has(maker) || maker.recipe !== control) return;
    try {
      const jpeg = await page.preview(control.recipe);
      if (viewers.has(maker) && maker.recipe === control) {
        sendFrame(maker.socket, maker.id, control.revision, jpeg);
        maker.due = Date.now() + 1000 / control.fps;
      }
    } catch {
      if (viewers.has(maker) && maker.recipe === control) {
        maker.due = Infinity;
        cameraError(
          maker.socket,
          ApiErrorCode.OPERATION_FAILED,
          'Could not make the preview. Choose another part or undo.',
          maker.id,
          control.revision
        );
      }
    }
  }

  function admit(socket: WebSocket) {
    if (!stopped && viewers.size < CAMERA_VIEWERS) return true;
    cameraError(socket, ApiErrorCode.RATE_LIMITED, 'Camera viewer limit reached');
    socket.close(1008, 'Camera viewer limit reached');
    return false;
  }

  function attach(viewer: Viewer | Maker, control: (value: unknown) => void) {
    const { socket } = viewer;
    clearTimeout(idle);
    viewers.add(viewer);
    socket.on('close', () => detach(viewer));
    socket.on('error', () => detach(viewer));
    socket.on('pong', () => {
      viewer.alive = true;
    });
    socket.on('message', (data, binary) => {
      if (!viewers.has(viewer)) return;
      const buffer = rawBuffer(data);
      if (buffer.length > CAMERA_CONTROL_BYTES)
        return end(viewer, 1009, ApiErrorCode.INVALID_INPUT, 'Camera control is too large');
      const now = Date.now();
      viewer.controls = viewer.controls.filter((time) => now - time < 1000);
      if (viewer.controls.length >= 10)
        return end(viewer, 1008, ApiErrorCode.RATE_LIMITED, 'Camera control rate exceeded');
      viewer.controls.push(now);
      let input: unknown;
      try {
        if (!binary) input = JSON.parse(buffer.toString('utf8'));
      } catch {
        // The schema reports malformed JSON and invalid controls the same way.
      }
      control(input);
    });
    void getBrowser().catch(() => {
      if (viewers.has(viewer))
        end(viewer, 1011, ApiErrorCode.OPERATION_FAILED, 'Camera renderer unavailable. Try again in a minute.');
    });
    tick ??= setInterval(() => {
      for (const room of rooms.values()) {
        if (room.refreshAt <= Date.now() && !room.refreshing && !room.rendering) {
          void refresh(room).catch(() => {
            for (const viewer of room.viewers)
              end(viewer, 1011, ApiErrorCode.OPERATION_FAILED, 'Could not verify meeting cameras');
          });
        }
        if (!room.rendering && !room.refreshing) void render(room);
      }
      for (const maker of viewers) {
        if ('room' in maker || maker.operation || maker.saving) continue;
        if (maker.refreshAt > Date.now() && (!maker.recipe || maker.due > Date.now() || !ready(maker.socket))) continue;
        maker.operation = renderMaker(maker)
          .catch(() => {
            if (viewers.has(maker)) end(maker, 1011, ApiErrorCode.OPERATION_FAILED, 'Could not show the preview.');
          })
          .finally(() => {
            maker.operation = undefined;
          });
      }
    }, 20).unref();
    heartbeat ??= setInterval(() => {
      for (const viewer of viewers) {
        if (viewer.alive) {
          viewer.alive = false;
          viewer.socket.ping();
        } else {
          viewer.socket.terminate();
          detach(viewer);
        }
      }
    }, PING_MS).unref();
  }

  return {
    get size() {
      return viewers.size;
    },
    meetingChanged,
    connect(socket: WebSocket, meeting: Meeting, workspace: Workspace, authorize: Viewer['authorize']) {
      if (!admit(socket)) return;
      let room = rooms.get(meeting.id);
      if (!room) {
        room = {
          meeting: structuredClone(meeting),
          workspace,
          viewers: new Set(),
          activityId: randomUUID(),
          activity: {},
          dirty: true,
          rendering: false,
          refreshing: false,
          refreshAt: Date.now(),
          replay: meeting.state === 'ended' ? buildReplay(meeting) : undefined,
        };
        rooms.set(meeting.id, room);
      } else meetingChanged(meeting);
      const viewer: Viewer = {
        key: ++serial,
        room,
        socket,
        authorize,
        visible: new Map(),
        requestedFps: 12,
        due: new Map(),
        pending: Promise.resolve(),
        queued: 0,
        controls: [],
        alive: true,
      };
      room.viewers.add(viewer);
      attach(viewer, (input) => {
        const parsed = controls.safeParse(input);
        if (!parsed.success) return end(viewer, 1008, ApiErrorCode.INVALID_INPUT, 'Invalid camera control');
        if (viewer.queued >= 10) return end(viewer, 1008, ApiErrorCode.RATE_LIMITED, 'Camera control rate exceeded');
        viewer.queued++;
        viewer.pending = viewer.pending
          .then(() => apply(viewer, parsed.data))
          .catch(() => {
            end(viewer, 1011, ApiErrorCode.OPERATION_FAILED, 'Could not update meeting cameras');
          })
          .finally(() => {
            viewer.queued--;
          });
      });
    },
    connectMaker(socket: WebSocket, id: string, username: string | undefined, authorize: CameraClient['authorize']) {
      if (!admit(socket)) return;
      const maker: Maker = {
        socket,
        id,
        username,
        authorize,
        controls: [],
        alive: true,
        due: 0,
        refreshAt: 0,
        saving: false,
      };
      attach(maker, (input) => {
        const parsed = recipeControl.safeParse(input);
        if (!parsed.success) return end(maker, 1008, ApiErrorCode.INVALID_INPUT, 'Invalid character recipe');
        if (parsed.data.revision <= (maker.recipe?.revision ?? 0)) return;
        maker.recipe = parsed.data;
        maker.due = Date.now() + 150;
      });
      if (!withinCanvasLimit()) return end(maker, 1008, ApiErrorCode.RATE_LIMITED, 'Camera canvas limit reached');
    },
    async bake(
      id: string,
      username: string | undefined,
      recipe: CharacterRecipe,
      authorize: CameraClient['authorize']
    ) {
      const maker = [...viewers].find(
        (client): client is Maker =>
          'id' in client && client.id === id && client.username === username && connected(client)
      );
      if (!maker || maker.saving) return;
      maker.saving = true;
      try {
        await maker.operation;
        if (!(await makerAllowed(maker)) || !(await authorize())) return;
        const result = await (await makerPage(maker)).bake(recipe);
        if (!(await makerAllowed(maker)) || !(await authorize())) return;
        return await saveCharacter(id, result);
      } catch (error) {
        if (connected(maker)) throw error;
        return undefined;
      } finally {
        maker.saving = false;
      }
    },
    async close() {
      stopped = true;
      clearTimeout(idle);
      for (const viewer of viewers) {
        viewer.socket.terminate();
        detach(viewer);
      }
      await stopBrowser();
    },
  };
}
