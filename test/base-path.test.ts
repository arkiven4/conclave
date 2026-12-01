/**
 * @fileoverview Unit tests for the pure reverse-proxy base-path helpers
 * (src/config/base-path.ts). These back the server ingress strip (rewriteUrl),
 * the egress Location rewrite (onSend), and the frontend route builder, so their
 * correctness is what makes a sub-path mount work end to end.
 */
import { describe, it, expect } from 'vitest';
import {
  normalizeBasePath,
  isValidBasePath,
  assertValidBasePath,
  joinBasePath,
  stripBasePath,
} from '../src/config/base-path.js';

describe('normalizeBasePath', () => {
  it('treats root / and empty as no prefix', () => {
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('')).toBe('');
    expect(normalizeBasePath(undefined)).toBe('');
    expect(normalizeBasePath(null)).toBe('');
    expect(normalizeBasePath('   ')).toBe('');
  });

  it('adds a leading slash and drops trailing slashes', () => {
    expect(normalizeBasePath('conclave')).toBe('/conclave');
    expect(normalizeBasePath('/conclave')).toBe('/conclave');
    expect(normalizeBasePath('/conclave/')).toBe('/conclave');
    expect(normalizeBasePath('conclave///')).toBe('/conclave');
  });

  it('collapses duplicate slashes and keeps nested segments', () => {
    expect(normalizeBasePath('//a//b//')).toBe('/a/b');
    expect(normalizeBasePath('/tools/conclave')).toBe('/tools/conclave');
  });
});

describe('isValidBasePath / assertValidBasePath', () => {
  it('accepts root and well-formed segments', () => {
    expect(isValidBasePath('')).toBe(true);
    expect(isValidBasePath('/conclave')).toBe(true);
    expect(isValidBasePath('/tools/conclave-2')).toBe(true);
    expect(isValidBasePath('/a_b.c~d')).toBe(true);
  });

  it('rejects segments with unsafe characters', () => {
    expect(isValidBasePath('/a b')).toBe(false);
    expect(isValidBasePath('/a?b')).toBe(false);
    expect(isValidBasePath('/a#b')).toBe(false);
    expect(isValidBasePath('/a%2f')).toBe(false);
  });

  it('assertValidBasePath normalizes valid input and throws on bad', () => {
    expect(assertValidBasePath('/conclave/')).toBe('/conclave');
    expect(assertValidBasePath('/')).toBe('');
    expect(() => assertValidBasePath('/a b')).toThrow(/Invalid --base-url/);
    expect(() => assertValidBasePath('?x')).toThrow(/Invalid --base-url/);
  });
});

describe('joinBasePath (frontend/egress route builder)', () => {
  it('is a no-op at root', () => {
    expect(joinBasePath('', '/api/x')).toBe('/api/x');
    expect(joinBasePath('', '/')).toBe('/');
  });

  it('prefixes root-absolute app paths', () => {
    expect(joinBasePath('/conclave', '/api/x')).toBe('/conclave/api/x');
    expect(joinBasePath('/conclave', '/')).toBe('/conclave/');
    expect(joinBasePath('/conclave', '/ws/sessions/1/terminal')).toBe('/conclave/ws/sessions/1/terminal');
  });

  it('leaves absolute, protocol-relative, and relative URLs alone', () => {
    expect(joinBasePath('/conclave', 'https://x/y')).toBe('https://x/y');
    expect(joinBasePath('/conclave', 'ws://x/y')).toBe('ws://x/y');
    expect(joinBasePath('/conclave', '//host/y')).toBe('//host/y');
    expect(joinBasePath('/conclave', 'app.js')).toBe('app.js');
    expect(joinBasePath('/conclave', '#frag')).toBe('#frag');
    expect(joinBasePath('/conclave', 'data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
  });

  it('is idempotent — never double-prefixes', () => {
    expect(joinBasePath('/conclave', '/conclave/api/x')).toBe('/conclave/api/x');
    expect(joinBasePath('/conclave', '/conclave')).toBe('/conclave');
    expect(joinBasePath('/conclave', '/conclave?y=1')).toBe('/conclave?y=1');
  });

  it('does not treat a same-named sibling path as already-prefixed', () => {
    // /conclave-docs must NOT be mistaken for the /conclave mount.
    expect(joinBasePath('/conclave', '/conclave-docs/x')).toBe('/conclave/conclave-docs/x');
  });
});

describe('stripBasePath (server ingress)', () => {
  it('is a no-op at root', () => {
    expect(stripBasePath('', '/api/x')).toBe('/api/x');
  });

  it('strips the prefix from proxied requests', () => {
    expect(stripBasePath('/conclave', '/conclave/api/x')).toBe('/api/x');
    expect(stripBasePath('/conclave', '/conclave')).toBe('/');
    expect(stripBasePath('/conclave', '/conclave/')).toBe('/');
    expect(stripBasePath('/conclave', '/conclave?y=1')).toBe('/?y=1');
  });

  it('leaves un-prefixed requests unchanged (direct-to-port: hooks, health, docker bridge)', () => {
    expect(stripBasePath('/conclave', '/api/x')).toBe('/api/x');
    expect(stripBasePath('/conclave', '/api/hook-event')).toBe('/api/hook-event');
    // A same-named sibling is not the mount.
    expect(stripBasePath('/conclave', '/conclave-docs/x')).toBe('/conclave-docs/x');
  });

  it('round-trips with joinBasePath', () => {
    const base = '/tools/conclave';
    for (const p of ['/', '/api/x', '/ws/y', '/session/abc']) {
      expect(stripBasePath(base, joinBasePath(base, p))).toBe(p);
    }
  });
});
