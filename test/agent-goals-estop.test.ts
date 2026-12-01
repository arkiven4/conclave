import { describe, it, expect, vi } from 'vitest';
import { agentForSession, createAgent, recordAgentSession } from '../src/agents/agent-store.js';
import { isEstopActive, readEstop } from '../src/agents/estop.js';
import { createRouteTestHarness } from './routes/_route-test-utils.js';
import { goalTick, registerAgentRoutes } from '../src/web/routes/agent-routes.js';

function fakeLoop() {
  const controller = { state: 'watching', stop: vi.fn(), resume: vi.fn() };
  controller.stop.mockImplementation(() => (controller.state = 'stopped'));
  const session = { ralphTracker: { stopLoop: vi.fn() } };
  return { controller, session };
}

describe('goals', () => {
  it('the watcher stops a loop past its deadline once, and leaves the pane alone', async () => {
    await createAgent({ id: 'gl', name: 'Gl' });
    const a = fakeLoop();
    const b = fakeLoop();
    const ctx = {
      sessions: new Map([
        ['sess-late', a.session],
        ['sess-early', b.session],
      ]),
      respawnControllers: new Map([
        ['sess-late', a.controller],
        ['sess-early', b.controller],
      ]),
    };
    const now = Date.now();
    const goal = { text: 'ship', finishLine: 'DONE' };
    await recordAgentSession('sess-late', {
      agentId: 'gl',
      startedAt: 1,
      mode: 'claude',
      goal: { ...goal, deadlineAt: now - 1 },
    });
    await recordAgentSession('sess-early', {
      agentId: 'gl',
      startedAt: 1,
      mode: 'claude',
      goal: { ...goal, deadlineAt: now + 60_000 },
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await goalTick(ctx as any, now)).toEqual(['sess-late']);
    expect(a.controller.stop).toHaveBeenCalledOnce();
    expect(a.session.ralphTracker.stopLoop).toHaveBeenCalledOnce();
    expect(b.controller.stop).not.toHaveBeenCalled();
    expect((await agentForSession('sess-late'))!.goal).toMatchObject({ stoppedAt: now, stopReason: 'deadline' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await goalTick(ctx as any, now + 1)).toEqual([]);
  });

  it('validates goal requests before starting anything', async () => {
    const { app } = await createRouteTestHarness(registerAgentRoutes);
    await createAgent({ id: 'gv', name: 'Gv' });
    let r = await app.inject({ method: 'POST', url: '/api/agents/gv/sessions', payload: { deadlineMinutes: 5 } });
    expect([r.statusCode, r.json().error]).toEqual([400, expect.stringMatching(/need a goal/)]);
    r = await app.inject({ method: 'POST', url: '/api/agents/gv/sessions', payload: { goal: 'x', mode: 'shell' } });
    expect([r.statusCode, r.json().error]).toEqual([400, expect.stringMatching(/Ralph Loop/)]);
    r = await app.inject({ method: 'POST', url: '/api/agents/gv/sessions', payload: { goal: 'x', finishLine: 'a b' } });
    expect(r.statusCode).toBe(400);
    await app.close();
  });
});

describe('emergency stop', () => {
  it('pauses agent loops, refuses agents, and resumes exactly what it paused', async () => {
    const { app, ctx } = await createRouteTestHarness(registerAgentRoutes);
    await createAgent({ id: 'es', name: 'Es' });
    const live = fakeLoop();
    const idle = fakeLoop();
    idle.controller.state = 'stopped';
    ctx.sessions.set('sess-es-1', live.session);
    ctx.respawnControllers.set('sess-es-1', live.controller);
    ctx.sessions.set('sess-es-2', idle.session);
    ctx.respawnControllers.set('sess-es-2', idle.controller);
    await recordAgentSession('sess-es-1', { agentId: 'es', startedAt: 1, mode: 'claude' });
    await recordAgentSession('sess-es-2', { agentId: 'es', startedAt: 1, mode: 'claude' });

    let r = await app.inject({
      method: 'POST',
      url: '/api/agents/estop',
      headers: { 'x-conclave-parent-session': 'sess-es-1' },
      payload: { on: false },
    });
    expect(r.statusCode).toBe(403);

    r = await app.inject({ method: 'POST', url: '/api/agents/estop', payload: { on: true, reason: 'runaway' } });
    expect(r.json().data).toMatchObject({ active: true, paused: ['sess-es-1'] });
    expect(live.controller.stop).toHaveBeenCalled();
    expect(isEstopActive()).toBe(true);
    expect((await readEstop())!.reason).toBe('runaway');
    r = await app.inject({ method: 'GET', url: '/api/agents/estop' });
    expect(r.json().data).toMatchObject({ active: true, paused: ['sess-es-1'] });

    r = await app.inject({ method: 'POST', url: '/api/agents/estop', payload: { on: false } });
    expect(r.json().data).toEqual({ active: false, resumed: ['sess-es-1'] });
    expect(live.controller.resume).toHaveBeenCalledOnce();
    expect(idle.controller.resume).not.toHaveBeenCalled();
    expect(isEstopActive()).toBe(false);
    await app.close();
  });
});
