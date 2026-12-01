import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { renderLaunch } from '../src/config/cli-registry/argv.js';
import { getCli } from '../src/config/cli-registry/index.js';
import { agentStopHookCommand } from '../src/hooks-config.js';
import { writeMcpConfig } from '../src/agents/snapshot.js';
import { ensureTurnEndHook, AGY_HOOK_NAME, OPENCODE_PLUGIN_FILE } from '../src/agents/turn-end-hooks.js';
import { resolveWaitSignals, sessionHookOptions } from '../src/web/session-wait-registry.js';

const tmp = () => fs.mkdtemp(join('/tmp', 'turnend-'));

describe('agent turn-end hooks', () => {
  it('posts stop and prints {} (codex/agy parse stdout as JSON)', () => {
    const c = agentStopHookCommand();
    expect(c).toContain('"event":"stop"');
    expect(c).toContain('$CONCLAVE_API_URL/api/hook-event');
    expect(c.endsWith("echo '{}'")).toBe(true);
  });

  it('codex: bypass flag and Stop hook only for agent sessions', () => {
    const launch = getCli('codex')!.launch;
    expect(renderLaunch(launch, {}, {})).not.toMatch(/hook-trust|hooks\.Stop/);
    const cmd = renderLaunch(launch, {}, { agentStopHookToml: 'hooks.Stop=[{hooks=[]}]' });
    expect(cmd).toContain('--dangerously-bypass-hook-trust');
    expect(cmd).toContain(`--config 'hooks.Stop=[{hooks=[]}]'`);
  });

  it('agy: adds its hook to .agents/hooks.json, keeps the user hooks, never rewrites a bad file', async () => {
    const dir = await tmp();
    await fs.mkdir(join(dir, '.agents'));
    await fs.writeFile(join(dir, '.agents', 'hooks.json'), JSON.stringify({ mine: { Stop: [] } }));
    expect(await ensureTurnEndHook('antigravity', dir)).toBe(true);
    const doc = JSON.parse(await fs.readFile(join(dir, '.agents', 'hooks.json'), 'utf-8'));
    expect(Object.keys(doc)).toEqual(['mine', AGY_HOOK_NAME]);
    expect(doc[AGY_HOOK_NAME].Stop[0].command).toBe(agentStopHookCommand());

    const bad = await tmp();
    await fs.mkdir(join(bad, '.agents'));
    await fs.writeFile(join(bad, '.agents', 'hooks.json'), '{ not json');
    expect(await ensureTurnEndHook('antigravity', bad)).toBe(false);
    expect(await fs.readFile(join(bad, '.agents', 'hooks.json'), 'utf-8')).toBe('{ not json');

    const link = await tmp();
    await fs.symlink('/tmp', join(link, '.agents'));
    expect(await ensureTurnEndHook('antigravity', link)).toBe(false);
  });

  it('opencode: writes its own plugin, leaves a user file of that name alone', async () => {
    const dir = await tmp();
    expect(await ensureTurnEndHook('opencode', dir)).toBe(true);
    const f = join(dir, '.opencode', 'plugin', OPENCODE_PLUGIN_FILE);
    expect(await fs.readFile(f, 'utf-8')).toContain('session.idle');
    await fs.writeFile(f, 'user code');
    expect(await ensureTurnEndHook('opencode', dir)).toBe(false);
    expect(await fs.readFile(f, 'utf-8')).toBe('user code');
    expect(await ensureTurnEndHook('claude', dir)).toBe(false); // claude has its own hooks
  });

  it('wait until=stop opens only for agent sessions of a hook CLI', async () => {
    const opts = (id: string, extra = {}) => sessionHookOptions({ id, mode: 'codex', ...extra });
    expect(resolveWaitSignals('stop', { mode: 'codex', ...opts('te-plain') }).error).toMatch(/stop/);
    await writeMcpConfig('te-agent');
    expect(resolveWaitSignals('stop', { mode: 'codex', ...opts('te-agent') }).error).toBeNull();
    expect(opts('te-agent', { remote: {} }).agentStopHook).toBe(false);
  });
});

describe('codex hook script', () => {
  it('lives in a file so the launch shell never expands its $CONCLAVE_* vars', async () => {
    const { stopHookScriptPath } = await import('../src/agents/snapshot.js');
    await writeMcpConfig('te-script');
    const body = await fs.readFile(stopHookScriptPath(), 'utf-8');
    expect(body).toContain('$CONCLAVE_SESSION_ID');
    expect(stopHookScriptPath()).not.toContain('$');
  });
});
