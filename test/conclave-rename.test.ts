/** Rename step 2: CONCLAVE_* env wins over CODEMAN_*, and old cookie/header names still work. */
import { describe, it, expect } from 'vitest';
import { applyConclaveEnv } from '../src/config/env-compat.js';
import { aliasConclaveRequest } from '../src/web/conclave-names.js';
import { isSensitivePath } from '../src/web/sensitive-path.js';
import { carriesAuthCredentials, filterCookieHeader, buildUpstreamRequestHeaders } from '../src/web/webview-proxy.js';

describe('env aliases', () => {
  it('copies CONCLAVE_<X> onto CODEMAN_<X>, the new name winning', () => {
    const env: NodeJS.ProcessEnv = { CONCLAVE_PORT: '4000', CODEMAN_PORT: '3000', CODEMAN_HOST: 'x', OTHER: '1' };
    applyConclaveEnv(env);
    expect(env).toEqual({ CONCLAVE_PORT: '4000', CODEMAN_PORT: '4000', CODEMAN_HOST: 'x', OTHER: '1' });
  });
});

describe('request aliases', () => {
  it('reads X-Conclave-* as X-Codeman-* without overriding an explicit old header', () => {
    const h: Record<string, string | undefined> = {
      'x-conclave-parent-session': 'abc12345',
      'x-conclave-hook-secret': 'new',
      'x-codeman-hook-secret': 'old',
      'x-conclave-anything': 'ignored',
    };
    aliasConclaveRequest(h);
    expect(h['x-codeman-parent-session']).toBe('abc12345');
    expect(h['x-codeman-hook-secret']).toBe('old');
    expect(h['x-codeman-anything']).toBeUndefined();
  });

  it('accepts the old login cookie under the new name, never replacing a new one', () => {
    const old: Record<string, string | undefined> = { cookie: 'a=1; codeman_session=tok' };
    aliasConclaveRequest(old);
    expect(old.cookie).toBe('a=1; codeman_session=tok; conclave_session=tok');
    const both: Record<string, string | undefined> = { cookie: 'conclave_session=new; codeman_session=old' };
    aliasConclaveRequest(both);
    expect(both.cookie).toBe('conclave_session=new; codeman_session=old');
  });

  it('the web-tab proxy treats and strips both cookie names', () => {
    expect(carriesAuthCredentials({ cookie: 'codeman_session=t' }, 'conclave_session')).toBe(true);
    expect(
      filterCookieHeader('a=1; codeman_session=t; conclave_session=u', ['conclave_session', 'codeman_session'])
    ).toBe('a=1');
    const out = buildUpstreamRequestHeaders({ cookie: 'a=1; codeman_session=t' }, new URL('http://127.0.0.1:9/'), {
      forwardCookies: true,
      sessionCookieName: 'conclave_session',
    } as never);
    expect(out.cookie).toBe('a=1');
  });
});

describe('sensitive paths', () => {
  it('covers the new data dir and Conclave secrets', () => {
    for (const f of ['hook-secret', 'users.json', 'agent-key', 'agent-tokens/abc', 'member.json', 'hub-members.json'])
      expect(isSensitivePath(`/home/u/.conclave/${f}`), f).toBe(true);
    expect(isSensitivePath('/home/u/.codeman-beta/member.json')).toBe(true);
    expect(isSensitivePath('/home/u/.conclave/notes.md')).toBe(false);
  });
});
