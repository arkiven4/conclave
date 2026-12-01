/**
 * @fileoverview agents-ui.js against a JSDOM copy of the real #agentsModal markup and a fake API:
 * renders agents, memory and skills with every server string escaped, and sends the right calls.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const src = (f: string) => readFileSync(new URL(`../src/web/public/${f}`, import.meta.url), 'utf-8');
const INDEX = src('index.html');
const MODAL = INDEX.slice(
  INDEX.indexOf('<div class="modal" id="agentsModal">'),
  INDEX.indexOf('<div class="modal" id="cronModal">')
);
const XSS = '<img src=x onerror="window.__pwned=1">';

export async function bootAgentsUi(fetchImpl: (path: string, opts?: RequestInit) => Promise<unknown>) {
  const dom = new JSDOM(`<!doctype html><body>${MODAL}</body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as unknown as Window & typeof globalThis & Record<string, unknown>;
  win.fetch = fetchImpl as unknown as typeof fetch;
  const ev = (s: string) => (win as unknown as { eval: (s: string) => unknown }).eval(s);
  ev('class ConclaveApp {}; window.ConclaveApp = ConclaveApp;');
  ev(
    src('constants.js').match(/const _htmlEscapeMap[\s\S]*?\nfunction escapeHtml[\s\S]*?\n}\n/)![0] +
      ';window.escapeHtml = escapeHtml;'
  );
  ev(src('api-client.js'));
  ev(src('agents-ui.js'));
  const app = ev('new ConclaveApp()') as Record<string, (...a: unknown[]) => Promise<void>>;
  return { win, app };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });

describe('agents panel', () => {
  it('renders the agent, its memory and skills escaped, and calls the skill state route', async () => {
    const calls: Array<[string, string, unknown]> = [];
    const { win, app } = await bootAgentsUi(async (path, opts) => {
      calls.push([path, opts?.method ?? 'GET', opts?.body ? JSON.parse(String(opts.body)) : undefined]);
      if (path === '/api/agents') return ok([{ id: 'a1', name: XSS, role: 'dev', preferredCli: 'claude' }]);
      if (path === '/api/agents/estop') return ok({ active: false });
      if (path.startsWith('/api/agents/learned'))
        return ok([{ at: 1, agentId: 'a1', name: XSS, version: 2, status: 'draft', writer: 'review' }]);
      if (path.endsWith('/insights')) return ok({ sessions: { total: 3, live: 1 }, inputTokens: 9, totalCost: 0.5 });
      if (path.includes('/memory?target=memory'))
        return ok({ entries: [{ text: XSS, provenance: { writer: 'agent' } }] });
      if (path.includes('/memory?target=user')) return ok({ entries: [] });
      if (path.endsWith('/skills'))
        return ok([{ name: 'tdd', description: XSS, status: 'draft', version: 2, pinned: false }]);
      return ok({});
    });
    app.openAgents();
    await flush();
    const doc = win.document;
    expect(doc.getElementById('agentsModal')!.classList.contains('active')).toBe(true);
    expect(doc.querySelector('#agentsList .cron-job-name')!.textContent).toContain(XSS); // shown as text
    expect(doc.querySelectorAll('#agentsModal img').length).toBe(0); // never as markup
    expect(doc.getElementById('agentsDetail')!.textContent).toMatch(/Sessions 3 \(1 live\)/);

    (doc.querySelector('[data-act="skill-approve"]') as HTMLElement).click();
    await flush();
    expect(calls).toContainEqual(['/api/agents/a1/skills/tdd/state', 'POST', { status: 'active' }]);

    (doc.querySelector('[data-act="mem-del"]') as HTMLElement).click();
    await flush();
    expect(calls).toContainEqual(['/api/agents/a1/memory', 'POST', { target: 'memory', op: 'remove', match: XSS }]);
    app.closeAgents();
    expect(doc.getElementById('agentsModal')!.classList.contains('active')).toBe(false);
  });

  it('shows the server error text', async () => {
    const { win, app } = await bootAgentsUi(async (path) => {
      if (path === '/api/agents') return ok([{ id: 'a1', name: 'A', preferredCli: 'claude' }]);
      if (path.endsWith('/sessions'))
        return {
          ok: false,
          status: 409,
          json: async () => ({ success: false, error: 'Conclave emergency stop is on' }),
        };
      return ok(null);
    });
    app.openAgents();
    await flush();
    (win.document.querySelector('[data-act="start"]') as HTMLElement).click();
    await flush();
    expect(win.document.getElementById('agentsNote')!.textContent).toBe('Conclave emergency stop is on');
  });
});
