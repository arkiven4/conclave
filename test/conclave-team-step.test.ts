import { describe, it, expect } from 'vitest';
import { FALLBACK_NAMES, nameFromAnswer, randomAgentName } from '../src/agents/name-generator.js';
// @ts-expect-error plain browser module
import { tierOptions } from '../src/web/public/conclave/wizard.js';

describe('setup wizard team step', () => {
  it('sorts options into subscription, free and local tiers', () => {
    const clis = [
      { id: 'claude', label: 'Claude Code' },
      { id: 'opencode', label: 'OpenCode' },
    ];
    const eps = [
      {
        id: 'openrouter',
        label: 'OR',
        baseUrl: 'https://openrouter.ai/api',
        models: ['a:free', 'paid/x', 'openrouter/free'],
      },
      { id: 'box', label: 'Box', baseUrl: 'http://192.168.1.5:8080', models: ['qwen'] },
      { id: 'paid', label: 'Paid', baseUrl: 'https://api.deepseek.com', models: ['ds'] },
    ];
    const o = tierOptions(clis, eps);
    expect(o.subscription.map((x: { value: string }) => x.value)).toEqual(['cli:claude', 'cli:opencode']);
    expect(o.free.map((x: { choice: unknown }) => x.choice)).toEqual([
      { cli: 'opencode', endpoint: 'openrouter', model: 'a:free' },
      { cli: 'opencode', endpoint: 'openrouter', model: 'openrouter/free' },
    ]);
    expect(o.local.map((x: { value: string }) => x.value)).toEqual(['ep:box:qwen']);
    // Endpoint models run through OpenCode: without it only subscription is offered.
    const noOc = tierOptions([clis[0]], eps);
    expect([noOc.free.length, noOc.local.length]).toEqual([0, 0]);
  });

  it('takes a one-word name from the API, else the built-in list', async () => {
    expect(nameFromAnswer({ results: [{ name: { first: 'lena' } }] })).toBe('Lena');
    expect(nameFromAnswer({ results: [{ name: { first: 'Anne Marie' } }] })).toBeUndefined();
    expect(nameFromAnswer({ results: [{ name: { first: 'Žofie' } }] })).toBeUndefined();
    const ok = await randomAgentName(
      async () => new Response(JSON.stringify({ results: [{ name: { first: 'Theo' } }] }))
    );
    expect(ok).toEqual({ name: 'Theo', source: 'api' });
    const off = await randomAgentName(
      async () => {
        throw new Error('offline');
      },
      () => 0
    );
    expect(off).toEqual({ name: FALLBACK_NAMES[0], source: 'list' });
  });
});
