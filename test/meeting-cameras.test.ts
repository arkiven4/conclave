import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { Socket } from 'node:net';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RawData, WebSocket } from 'ws';
import { createAgent, getAgent } from '../src/agents/agent-store.js';
import { getCharacter, type CharacterRecipe } from '../src/agents/character-store.js';
import { LimitsSchema, type Meeting } from '../src/agents/meeting-store.js';
import type { Workspace } from '../src/agents/workspace-store.js';
import { mintDeviceToken, revokeDeviceToken } from '../src/device-tokens.js';
import { createUser } from '../src/user-store.js';
import type { CameraCharacter, CameraScene } from '../src/web/meeting-camera-renderer.js';
import { createMeetingCameras } from '../src/web/meeting-cameras.js';
import { meetingCameraAuthorization, registerAuthMiddleware, registerHostGuard } from '../src/web/middleware/auth.js';
import { buildHostPolicy } from '../src/web/network-auth-policy.js';
import { PRESETS, recipeForId } from '../src/web/public/conclave/character/presets.js';
import { limitCameraControlPayload, registerMeetingCameraRoutes } from '../src/web/routes/meeting-camera-routes.js';

const MID = 'mt-demo-123456';
const PATH = `/ws/meetings/${MID}/cameras`;
const login = (who: string, password: string) => `Basic ${Buffer.from(`${who}:${password}`).toString('base64')}`;
const jpeg = Buffer.from([0xff, 0xd8, 0x01, 0xff, 0xd9]);
const participants = Array.from({ length: 12 }, (_, i) => `agent-${i + 1}`);
const [ann, bob, avatar] = participants;
const requestSocket = { remoteAddress: '127.0.0.1' } as Socket;
const delay = () => new Promise<void>((resolve) => setImmediate(resolve));
let app: FastifyInstance | undefined;

async function fixture() {
  app = Fastify();
  const meeting: Meeting = {
    id: MID,
    workspace: 'team',
    channel: 'general',
    topic: 'Demo',
    mode: 'standup',
    state: 'running',
    participants: [...participants],
    round: 1,
    waiting: [ann],
    queue: [],
    turns: [],
    decisions: [],
    summary: '',
    notes: {},
    limits: LimitsSchema.parse({}),
    createdAt: 0,
    startedAt: 0,
    updatedAt: 10_000,
  };
  let workspace: Workspace | undefined = { id: meeting.workspace, agents: [...participants] } as Workspace;
  const meetingById = async (mid: string) => (mid === MID ? meeting : undefined);
  const workspaceById = async (id: string) => (id === workspace?.id ? workspace : undefined);
  const render = vi.fn(async (scene: CameraScene) =>
    scene.tiles.filter((tile) => tile.capture).map(({ key }) => ({ key, jpeg }))
  );
  const preview = vi.fn(async (_recipe: CharacterRecipe) => jpeg);
  const bake = vi.fn(async (recipe: CharacterRecipe) => {
    const pixel = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
    const frames = (n: number) => Array.from({ length: n }, () => null);
    const actions = (entries: Record<string, number>) =>
      Object.fromEntries(Object.entries(entries).map(([key, length]) => [key, frames(length)]));
    return {
      recipe,
      sheet: pixel,
      room: pixel,
      still: pixel,
      layout: {
        body: null,
        desk: null,
        lap: null,
        heads: Array.from({ length: 16 }, () => ({
          f: null,
          k: null,
          b: null,
          e: { l: null, r: null, d: null, u: null, h: null, x: null, y: null },
          m: frames(4),
        })),
        arm: [
          actions({ rest: 1, type0: 8, type: 8, cheer0: 8, cheer: 10, chin0: 8, chin: 6 }),
          actions({ rest: 1, talk0: 8, talk: 12, type0: 8, type: 8, up0: 8, up: 10, cheer0: 8, cheer: 10 }),
        ],
      },
    };
  });
  const page = vi.fn(async () => ({ render, preview, bake, close: closePage }));
  const closePage = vi.fn(async () => {});
  const closeBrowser = vi.fn(async () => {});
  const launch = vi.fn(async () => ({ page, close: closeBrowser }));
  const cameras = createMeetingCameras({
    launch,
    meeting: meetingById,
    workspace: workspaceById,
    approval: () => new Set(),
    session: () => ({ sessionId: 'session-one', alive: true, working: false }),
    character: async (id) => (id === avatar ? null : ({ id, name: id, avatar: 'character:hash' } as CameraCharacter)),
  });
  const policy = () => buildHostPolicy('localhost');
  await app.register(cookie);
  registerHostGuard(app, policy);
  const auth = registerAuthMiddleware(app, false);
  await app.register(websocket, { options: { verifyClient: limitCameraControlPayload(app) } });
  registerMeetingCameraRoutes(app, {
    cameras,
    meeting: meetingById,
    workspace: workspaceById,
    hostPolicy: policy,
    authorize: (req, reply) => meetingCameraAuthorization(req, reply, auth),
  });
  app.get('/test-login', async () => ({ success: true }));
  app.get('/ws/test-echo', { websocket: true }, (socket) =>
    socket.on('message', (data) => socket.send(data as Buffer))
  );
  app.addHook('onClose', async () => {
    for (const map of Object.values(auth)) map?.dispose();
  });
  await app.ready();

  const connect = (headers: Record<string, string> = {}, path = PATH) =>
    app!.injectWS(path, { headers: { host: 'localhost', ...headers }, socket: requestSocket });
  return {
    app,
    meeting,
    cameras,
    connect,
    render,
    preview,
    bake,
    launch,
    closePage,
    closeBrowser,
    page,
    dropWorkspace() {
      workspace = undefined;
    },
    serverSocket(socket: WebSocket) {
      const sockets = [...app!.websocketServer.clients];
      const match = sockets.find((candidate) => !Object.hasOwn(candidate, '__testClaimed'))!;
      Object.defineProperty(match, '__testClaimed', { value: socket });
      return match;
    },
  };
}

const control = (socket: WebSocket, value: unknown) => socket.send(JSON.stringify(value));
const visible = (socket: WebSocket, agentIds: string[], fps = 12) =>
  control(socket, { type: 'visible', agentIds, fps });
const flush = async (ms = 100) => {
  await delay();
  await vi.advanceTimersByTimeAsync(ms);
  await delay();
};

function listen(socket: WebSocket) {
  const frames: { id: string; revision: number; jpeg: Buffer }[] = [];
  const errors: { message: string; errorCode: string }[] = [];
  socket.on('message', (data: RawData, binary) => {
    const buffer = data as Buffer;
    if (!binary) errors.push(JSON.parse(buffer.toString()));
    else {
      const length = buffer[0];
      frames.push({
        id: buffer.toString('utf8', 1, length + 1),
        revision: buffer.readUInt32BE(length + 1),
        jpeg: buffer.subarray(length + 5),
      });
    }
  });
  return { frames, errors };
}

async function policyClose(socket: WebSocket, send: () => void, code = 1008) {
  const closed = once(socket, 'close');
  send();
  if (vi.isFakeTimers()) await flush(20);
  expect((await closed)[0]).toBe(code);
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('character maker transport', () => {
  const makerId = 'maker-preview-test';
  const previewPath = `/ws/agents/${makerId}/character/preview`;
  const recipe = recipeForId(makerId);

  it('keeps the native preset values and order aligned with the web maker', async () => {
    const groups = JSON.parse(await readFile('deploy/android/app/src/main/assets/character-presets.json', 'utf8')) as {
      fields: { key: string; options: { value: string; label: string }[] }[];
    }[];
    expect(
      Object.fromEntries(
        groups.flatMap(({ fields }) => fields.map(({ key, options }) => [key, options.map(({ value }) => value)]))
      )
    ).toEqual(PRESETS);
    expect(groups.flatMap(({ fields }) => fields.flatMap(({ options }) => options)).every(({ label }) => label)).toBe(
      true
    );
  });

  it('requires device or browser auth, a human admin and an existing agent', async () => {
    const id = 'maker-access-test';
    const previewPath = `/ws/agents/${id}/character/preview`;
    const bakePath = `/api/agents/${id}/character/bake`;
    await createAgent({ id, name: 'Maker access' });
    vi.stubEnv('CONCLAVE_MULTIUSER', '1');
    await createUser({ username: 'maker-admin', role: 'admin', password: 'maker-admin-test' });
    await createUser({ username: 'maker-member', role: 'user', password: 'maker-member-test' });
    const f = await fixture();
    const admin = mintDeviceToken({ label: 'maker tablet', username: 'maker-admin' });
    const member = mintDeviceToken({ label: 'member tablet', username: 'maker-member' });
    const headers = { host: 'localhost', authorization: `Bearer ${admin.token}` };
    const get = (url: string, extra = {}) => f.app.inject({ url, headers: { ...headers, ...extra } });
    expect((await get(previewPath, { authorization: 'Bearer invalid' })).json()).toMatchObject({
      errorCode: 'UNAUTHORIZED',
    });
    expect((await get(previewPath, { authorization: `Bearer ${member.token}` })).statusCode).toBe(403);
    expect((await get(previewPath, { 'x-conclave-parent-session': '' })).statusCode).toBe(403);
    expect((await get(previewPath, { origin: 'https://unrelated.invalid' })).statusCode).toBe(403);
    expect((await get('/ws/agents/missing/character/preview')).statusCode).toBe(404);
    const browser = await get('/test-login', { authorization: login('maker-admin', 'maker-admin-test') });
    const cookie = String(browser.headers['set-cookie']).split(';')[0];
    expect((await f.app.inject({ url: previewPath, headers: { host: 'localhost', cookie } })).statusCode).toBe(426);
    expect(
      (
        await f.app.inject({
          method: 'POST',
          url: bakePath,
          headers: { ...headers, authorization: `Bearer ${member.token}` },
          payload: { recipe },
        })
      ).statusCode
    ).toBe(403);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const socket = await f.connect(headers, previewPath);
    const closed = once(socket, 'close');
    await flush(50);
    revokeDeviceToken(admin.info.id, 'maker-admin');
    await flush(2600);
    expect((await closed)[0]).toBe(1008);
  });

  it('debounces newer recipes, drops results for stale revisions, and shares the meeting renderer', async () => {
    await createAgent({ id: makerId, name: 'Maker preview' });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const f = await fixture();
    const meeting = await f.connect();
    visible(meeting, [ann]);
    const socket = await f.connect({}, previewPath);
    const { frames } = listen(socket);
    const pending = Promise.withResolvers<Buffer>();
    f.preview.mockReturnValueOnce(pending.promise);
    const send = (revision: number, value = recipe) =>
      control(socket, { type: 'recipe', revision, recipe: value, fps: 12 });
    send(1);
    send(2);
    await flush(100);
    expect(f.preview).not.toHaveBeenCalled();
    await flush(100);
    expect(f.preview).toHaveBeenCalledTimes(1);
    const second = { ...recipe, shape: recipe.shape === 'hati' ? 'bulat' : 'hati' };
    send(3, second);
    await flush(20);
    pending.resolve(jpeg);
    await flush(200);
    expect(f.preview).toHaveBeenLastCalledWith(second);
    expect(frames).toEqual([{ id: makerId, revision: 3, jpeg }]);
    send(2);
    await flush(200);
    expect(frames.every(({ revision }) => revision === 3)).toBe(true);
    expect(f.launch).toHaveBeenCalledTimes(1);
    expect(f.page).toHaveBeenCalledTimes(2);
    await policyClose(socket, () => send(4, { ...recipe, d1: recipe.d2 }));
  });

  it('validates Save, uses the viewer page and preserves the last character after a failed bake', async () => {
    const makerId = 'maker-save-test';
    const previewPath = `/ws/agents/${makerId}/character/preview`;
    const bakePath = `/api/agents/${makerId}/character/bake`;
    await createAgent({ id: makerId, name: 'Maker save' });
    const f = await fixture();
    const post = (value: unknown) =>
      f.app.inject({ method: 'POST', url: bakePath, headers: { host: 'localhost' }, payload: { recipe: value } });
    const waiting = await post(recipe);
    expect(waiting.statusCode).toBe(503);
    expect(waiting.headers['retry-after']).toBe('1');
    expect((await post({ ...recipe, hair: 'invalid' })).json()).toMatchObject({ errorCode: 'INVALID_INPUT' });
    expect(f.launch).not.toHaveBeenCalled();
    const socket = await f.connect({}, previewPath);
    const before = (await post(recipe)).json();
    expect(before).toMatchObject({ success: true, data: { recipe } });
    expect((await getAgent(makerId))?.avatar).toBe(`character:${before.data.assets.still}`);
    const different = { ...recipe, shape: recipe.shape === 'bulat' ? 'hati' : 'bulat' };
    f.bake.mockRejectedValueOnce(new Error('failed to bake'));
    expect((await post(different)).statusCode).toBe(500);
    expect(await getCharacter(makerId)).toMatchObject({ recipe, assets: before.data.assets });
    expect((await getAgent(makerId))?.avatar).toBe(before.data.avatar);
    expect(f.page).toHaveBeenCalledTimes(1);
    await policyClose(socket, () => socket.send('x'.repeat(8193)), 1009);
    expect((await post(different)).statusCode).toBe(503);
    expect(f.closePage).toHaveBeenCalledTimes(1);
  });
});

describe('meeting camera transport', () => {
  it('authenticates cookie and device clients, applies admin and workspace scope, and rejects Host and Origin', async () => {
    vi.stubEnv('CONCLAVE_MULTIUSER', '1');
    await createUser({ username: 'cam-admin', role: 'admin', password: 'camera-admin-test' });
    await createUser({ username: 'cam-member', role: 'user', password: 'camera-member-test' });
    const f = await fixture();
    const inject = (url: string, headers: Record<string, string> = {}) =>
      f.app.inject({ method: 'GET', url, headers: { host: 'localhost', ...headers } });
    const hidden = `/api/meetings/${MID}/camera-render`;
    expect((await inject(hidden)).json()).toMatchObject({ success: false, errorCode: 'UNAUTHORIZED' });
    expect((await inject(PATH)).statusCode).toBe(401);
    const auth = await inject('/test-login', { authorization: login('cam-admin', 'camera-admin-test') });
    const cookieHeader = String(auth.headers['set-cookie']).split(';')[0];
    const browser = { cookie: cookieHeader };
    expect((await inject(hidden, browser)).body).toContain('meeting-camera-render.js');
    expect((await inject(PATH, browser)).statusCode).toBe(426);
    expect((await inject(PATH, { ...browser, host: 'rebound.invalid' })).json()).toMatchObject({
      success: false,
      errorCode: 'FORBIDDEN',
    });
    expect((await inject(PATH, { ...browser, origin: 'https://attacker.invalid' })).statusCode).toBe(403);
    expect((await inject(PATH, { ...browser, 'x-conclave-parent-session': 'agent-session' })).statusCode).toBe(403);
    expect((await inject('/ws/meetings/invalid/cameras', browser)).statusCode).toBe(404);
    expect((await inject('/ws/meetings/mt-demo-000000/cameras', browser)).statusCode).toBe(404);
    const member = mintDeviceToken({ label: 'member', username: 'cam-member' });
    const device = mintDeviceToken({ label: 'tablet', username: 'cam-admin' });
    expect((await inject(PATH, { authorization: `Bearer ${member.token}` })).statusCode).toBe(403);
    expect((await inject(PATH, { authorization: 'Bearer invalid' })).statusCode).toBe(401);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const [web, tablet] = await Promise.all([
      f.connect(browser),
      f.connect({ authorization: `Bearer ${device.token}` }),
    ]);
    expect(f.launch).toHaveBeenCalledTimes(1);
    const revoked = once(tablet, 'close');
    revokeDeviceToken(device.info.id, 'cam-admin');
    await flush(50);
    expect((await revoked)[0]).toBe(1008);
    expect((await inject(PATH, { authorization: `Bearer ${device.token}` })).statusCode).toBe(401);
    const lost = once(web, 'close');
    f.dropWorkspace();
    expect((await inject(PATH, browser)).statusCode).toBe(404);
    await flush(2600);
    expect((await lost)[0]).toBe(1008);
  });

  it('enforces the viewer cap before upgrade and validates scope, size, shape, rate and canvas caps', async () => {
    const f = await fixture();
    const sockets = await Promise.all(participants.slice(0, 4).map(() => f.connect()));
    const fifth = await f.app.inject({ url: PATH, headers: { host: 'localhost' } });
    expect(fifth.statusCode).toBe(429);
    expect(fifth.headers['retry-after']).toBe('1');
    await expect(f.connect()).rejects.toThrow('429');
    await policyClose(sockets[0], () => visible(sockets[0], ['outside']));
    await policyClose(sockets[1], () => visible(sockets[1], participants.slice(0, 7)));
    await policyClose(sockets[2], () => sockets[2].send('x'.repeat(8193)), 1009);
    const echo = await f.connect({}, '/ws/test-echo');
    const echoed = once(echo, 'message');
    echo.send('x'.repeat(8193));
    expect((await echoed)[0]).toHaveLength(8193);
    echo.terminate();
    await policyClose(sockets[3], () => {
      for (let i = 0; i < 11; i++) visible(sockets[3], []);
    });
    const [a, b, c] = await Promise.all([f.connect(), f.connect(), f.connect()]);
    f.meeting.state = 'ended';
    f.cameras.meetingChanged({ ...f.meeting, updatedAt: f.meeting.updatedAt + 1 });
    const replay = { type: 'replay', positionMs: 0, playing: false, speed: 1, revision: 1 };
    for (const socket of [a, b]) {
      control(socket, replay);
      visible(socket, participants.slice(3, 9));
    }
    await delay();
    await policyClose(c, () => {
      control(c, replay);
      visible(c, [ann]);
    });
  });

  it('fans out only subscribed character frames, removes departed tiles, and drops frames under backpressure', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const f = await fixture();
    const a = await f.connect();
    const b = await f.connect();
    const [la, lb] = [listen(a), listen(b)];
    const serverA = f.serverSocket(a);
    const busy = vi.spyOn(serverA, 'bufferedAmount', 'get').mockReturnValue(1);
    visible(a, [ann, avatar]);
    visible(b, [ann, bob], 5);
    await flush(250);
    expect(la.frames).toEqual([]);
    expect(lb.frames.map(({ id }) => id)).toEqual([ann, bob, ann, bob]);
    expect(f.page).toHaveBeenCalledTimes(1);
    expect(f.render.mock.lastCall![0].tiles.map(({ key }) => key)).toEqual([ann, bob]);
    busy.mockRestore();
    await flush();
    expect(la.frames[0]).toEqual({ id: ann, revision: 0, jpeg });
    const updated = { ...f.meeting, participants: [ann, avatar], updatedAt: f.meeting.updatedAt + 1 };
    f.cameras.meetingChanged(updated);
    lb.frames.length = 0;
    visible(a, []);
    await flush(400);
    expect(lb.frames.length).toBeGreaterThan(0);
    expect(lb.frames.every(({ id }) => id === ann)).toBe(true);
    expect(f.render.mock.lastCall![0].tiles.map(({ key }) => key)).toEqual([ann]);
    visible(b, []);
    await flush();
    expect(f.closePage).toHaveBeenCalledTimes(1);
    expect(f.closeBrowser).not.toHaveBeenCalled();
  });

  it('isolates replay revisions and rejects replay outside the ended meeting timeline', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const f = await fixture();
    const live = await f.connect();
    const replay = { type: 'replay', positionMs: 1234, playing: false, speed: 2, revision: 2 };
    await policyClose(live, () => control(live, replay));
    f.meeting.state = 'ended';
    const [a, b] = await Promise.all([f.connect(), f.connect()]);
    const [la, lb] = [listen(a), listen(b)];
    visible(a, [ann]);
    visible(b, [ann]);
    control(a, replay);
    control(b, { ...replay, positionMs: 5000, revision: 3 });
    await flush();
    expect(la.frames[0]).toEqual({ id: ann, revision: 2, jpeg });
    expect(lb.frames[0]).toEqual({ id: ann, revision: 3, jpeg });
    expect(f.render.mock.lastCall![0].tiles.map(({ positionMs }) => positionMs)).toEqual([1234, 5000]);
    control(a, { ...replay, revision: 1, positionMs: 500 });
    await flush();
    expect(la.frames.every(({ revision }) => revision === 2)).toBe(true);
    await policyClose(b, () => control(b, { ...replay, revision: 4, positionMs: 10_001 }));
  });

  it('reuses the browser until 60 seconds after the last viewer and backs off a launch failure', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const f = await fixture();
    const leave = async (socket: WebSocket) => {
      const server = f.serverSocket(socket);
      const closed = once(server, 'close');
      server.terminate();
      await flush(20);
      await closed;
      expect(f.cameras.size).toBe(0);
    };
    const a = await f.connect();
    expect(f.launch).toHaveBeenCalledTimes(1);
    await leave(a);
    await flush(59_950);
    expect(f.closeBrowser).not.toHaveBeenCalled();
    const b = await f.connect();
    await flush(100);
    expect(f.closeBrowser).not.toHaveBeenCalled();
    expect(f.launch).toHaveBeenCalledTimes(1);
    await leave(b);
    await flush(60_000);
    expect(f.closeBrowser).toHaveBeenCalledTimes(1);

    f.launch.mockRejectedValueOnce(new Error('test launch failure'));
    const failed = async () => {
      let close!: Promise<unknown[]>;
      let log!: ReturnType<typeof listen>;
      await f.app.injectWS(
        PATH,
        { headers: { host: 'localhost' }, socket: requestSocket },
        {
          onInit(socket) {
            close = once(socket, 'close');
            log = listen(socket);
          },
        }
      );
      await flush(20);
      expect((await close)[0]).toBe(1011);
      expect(log.errors[0]?.message).toContain('Camera renderer unavailable');
    };
    await failed();
    await failed();
    expect(f.launch).toHaveBeenCalledTimes(2);
    await flush(60_000);
    await leave(await f.connect());
    expect(f.launch).toHaveBeenCalledTimes(3);
  });
});
