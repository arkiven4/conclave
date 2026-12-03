import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import Fastify from 'fastify';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DelegationDeps } from '../src/agents/delegation.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import { workspaceLogoPath } from '../src/agents/workspace-logo.js';
import { WorkspaceSchema } from '../src/agents/workspace-store.js';
import { registerAgentOrgRoutes } from '../src/web/routes/agent-org-routes.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X+1sAAAAASUVORK5CYII=';
const icon = { kind: 'icon', icon: 'code', color: 'amber' };
const workspace = { name: 'Web team', caseName: 'web', id: 'web', createdAt: 0, updatedAt: 0 };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetConclaveDbForTests();
});

describe('workspace logo', () => {
  it('defaults older records to initials and validates all stored variants', () => {
    const parse = (logo: unknown) => WorkspaceSchema.safeParse({ ...workspace, logo });
    expect(WorkspaceSchema.parse(workspace).logo).toEqual({ kind: 'initials' });
    expect(parse(icon).success).toBe(true);
    expect(parse({ kind: 'image', hash: 'f'.repeat(64) }).success).toBe(true);
    for (const invalid of [
      { ...icon, color: 'url(unsafe)' },
      { ...icon, icon: 'unknown' },
      { kind: 'image', hash: '../secret' },
      { kind: 'image', data: png },
      { kind: 'initials', color: 'blue' },
    ]) {
      expect(parse(invalid).success).toBe(false);
    }
  });

  it('renders all 15 SVGs and keeps the native paths and labels identical', async () => {
    const dom = new JSDOM('<div id="logos"></div>');
    vi.stubGlobal('document', dom.window.document);
    try {
      const { LogoPicker, workspaceIcons } = await import('../src/web/public/conclave/workspace-logo.js');
      const { html, render } = await import('../src/web/public/conclave/vendor/htm-preact-standalone-3.1.1.js');
      const native = readFileSync(
        new URL('../deploy/android/app/src/main/java/dev/conclave/WorkspaceLogo.kt', import.meta.url),
        'utf8'
      );
      const root = document.getElementById('logos')!;
      render(html`<${LogoPicker} ws=${{ name: 'Workspace' }} />`, root);
      const buttons = [...root.querySelectorAll('[aria-label="Built-in icons"] button')];
      expect(buttons).toHaveLength(15);
      for (const [id, [label, path]] of Object.entries(workspaceIcons)) {
        const button = buttons.find((el) => el.getAttribute('aria-label') === label);
        expect(button?.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 24 24');
        expect(button?.querySelector('path')?.getAttribute('d')).toBe(path);
        expect(native).toContain(`"${id}" to ("${label}" to "${path}")`);
        expect(WorkspaceSchema.parse({ ...workspace, logo: { ...icon, icon: id } }).logo).toMatchObject({ icon: id });
      }
      render(null, root);
    } finally {
      dom.window.close();
    }
  });

  it('checks the workspace and editing permissions, serves safe image headers and removes replaced artwork', async () => {
    vi.stubEnv('CONCLAVE_MULTIUSER', '1');
    const app = Fastify();
    app.addHook('onRequest', async (req) => {
      req.authUser =
        req.headers['x-test-user'] === 'member'
          ? { username: 'member', role: 'user' }
          : { username: 'admin', role: 'admin' };
    });
    registerAgentOrgRoutes(app, {} as DelegationDeps);
    try {
      const upload = { kind: 'image', data: png };
      const created = await app.inject({
        method: 'POST',
        url: '/api/workspaces',
        payload: { name: 'Web', caseName: 'web', logo: upload },
      });
      expect(created.statusCode).toBe(201);
      const { logo } = created.json().data;
      expect(logo).toEqual({ kind: 'image', hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
      const route = '/api/workspaces/web/logo';
      const image = `${route}/${logo.hash}`;
      const file = workspaceLogoPath('web', logo.hash);
      const served = await app.inject(image);
      expect(served.headers['content-type']).toBe('image/png');
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(served.rawPayload).toEqual(Buffer.from(png, 'base64'));
      expect(await stat(file)).toBeTruthy();
      const reuploaded = await app.inject({ method: 'PUT', url: route, payload: upload });
      expect(reuploaded.json().data.logo).toEqual(logo);
      const renamed = await app.inject({ method: 'PUT', url: '/api/workspaces/web', payload: { name: 'Renamed' } });
      expect(renamed.json().data.logo).toEqual(logo);

      const other = await app.inject({
        method: 'POST',
        url: '/api/workspaces',
        payload: { name: 'Other', caseName: 'other' },
      });
      expect(other.statusCode).toBe(201);
      expect((await app.inject(`/api/workspaces/other/logo/${logo.hash}`)).statusCode).toBe(404);
      expect((await app.inject({ method: 'PUT', url: '/api/workspaces/missing/logo', payload: icon })).statusCode).toBe(
        404
      );
      for (const headers of [{ 'x-test-user': 'member' }, { 'x-conclave-parent-session': 'agent-session' }]) {
        expect((await app.inject({ method: 'GET', url: image, headers })).statusCode).toBe(403);
        expect((await app.inject({ method: 'PUT', url: route, headers, payload: icon })).statusCode).toBe(403);
        expect((await app.inject({ method: 'DELETE', url: route, headers })).statusCode).toBe(403);
      }

      for (const bytes of [
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        Buffer.from('<!doctype html><title>Fake PNG</title>'),
        Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(512 * 1024 - Buffer.from(png, 'base64').length + 1)]),
      ]) {
        const refused = await app.inject({
          method: 'PUT',
          url: route,
          payload: { kind: 'image', data: bytes.toString('base64') },
        });
        expect(refused.statusCode).toBe(400);
        expect(refused.json()).toMatchObject({ success: false, errorCode: 'INVALID_INPUT' });
      }
      expect((await app.inject(image)).statusCode).toBe(200);
      const changed = await app.inject({ method: 'PUT', url: route, payload: icon });
      expect(changed.json()).toMatchObject({ success: true, data: { logo: icon } });
      expect((await app.inject(image)).statusCode).toBe(404);
      await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
      const removed = await app.inject({ method: 'DELETE', url: route });
      expect(removed.json()).toMatchObject({ success: true, data: { logo: { kind: 'initials' } } });
    } finally {
      await app.close();
    }
  });
});
