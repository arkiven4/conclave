/**
 * @fileoverview OAuth2 / OIDC SSO Login routes (Phase 2 Pro).
 *
 * Env config:
 *   CONCLAVE_SSO_CLIENT_ID
 *   CONCLAVE_SSO_CLIENT_SECRET
 *   CONCLAVE_SSO_ISSUER        (used for .well-known/openid-configuration if explicit URLs unset)
 *   CONCLAVE_SSO_AUTH_URL / CONCLAVE_SSO_TOKEN_URL / CONCLAVE_SSO_USERINFO_URL
 *   CONCLAVE_SSO_REDIRECT_URI  (defaults to <origin>/api/auth/sso/callback)
 *   CONCLAVE_SSO_PROVIDER_NAME (display label, default "SSO")
 *   CONCLAVE_SSO_SCOPES        (default "openid email profile")
 *   CONCLAVE_SSO_AUTO_PROVISION=1 (create new 'user' account on first SSO login)
 */

import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { hasProFeature, isLicenseEnforced } from '../../config/license.js';
import { isMultiUserMode } from '../../config/multiuser.js';
import { createUser, findUser, generateOneTimePassword, normalizeUsername } from '../../user-store.js';
import { AUTH_COOKIE_NAME } from '../middleware/auth.js';
import type { AuthPort } from '../ports/auth-port.js';

const SSO_STATE_COOKIE = 'conclave_sso_state';
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 500;

interface SsoEndpoints {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint?: string;
}

export interface SsoConfig {
  enabled: boolean;
  providerName: string;
  clientId: string;
  clientSecret: string;
  issuer: string;
  authUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  redirectUri: string;
  scopes: string;
  autoProvision: boolean;
}

export function getSsoConfig(): SsoConfig {
  const clientId = process.env.CONCLAVE_SSO_CLIENT_ID?.trim() ?? '';
  const clientSecret = process.env.CONCLAVE_SSO_CLIENT_SECRET?.trim() ?? '';
  const issuer = process.env.CONCLAVE_SSO_ISSUER?.trim().replace(/\/+$/, '') ?? '';
  const authUrl = process.env.CONCLAVE_SSO_AUTH_URL?.trim() ?? '';
  const tokenUrl = process.env.CONCLAVE_SSO_TOKEN_URL?.trim() ?? '';
  const userinfoUrl = process.env.CONCLAVE_SSO_USERINFO_URL?.trim() ?? '';
  const enabled = Boolean(clientId && (issuer || (authUrl && tokenUrl)));
  return {
    enabled,
    providerName: process.env.CONCLAVE_SSO_PROVIDER_NAME?.trim() || 'SSO',
    clientId,
    clientSecret,
    issuer,
    authUrl,
    tokenUrl,
    userinfoUrl,
    redirectUri: process.env.CONCLAVE_SSO_REDIRECT_URI?.trim() ?? '',
    scopes: process.env.CONCLAVE_SSO_SCOPES?.trim() || 'openid email profile',
    autoProvision:
      process.env.CONCLAVE_SSO_AUTO_PROVISION === '1' || process.env.CONCLAVE_SSO_AUTO_PROVISION === 'true',
  };
}

let cachedDiscovery: { issuer: string; endpoints: SsoEndpoints; expiresAt: number } | null = null;

async function resolveEndpoints(cfg: SsoConfig): Promise<SsoEndpoints> {
  if (cfg.authUrl && cfg.tokenUrl) {
    return {
      authorizationEndpoint: cfg.authUrl,
      tokenEndpoint: cfg.tokenUrl,
      userinfoEndpoint: cfg.userinfoUrl || undefined,
    };
  }
  const now = Date.now();
  if (cachedDiscovery && cachedDiscovery.issuer === cfg.issuer && now < cachedDiscovery.expiresAt) {
    return cachedDiscovery.endpoints;
  }
  const res = await fetch(`${cfg.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`OIDC discovery failed (${res.status})`);
  const doc = (await res.json()) as {
    authorization_endpoint?: string;
    token_endpoint?: string;
    userinfo_endpoint?: string;
  };
  if (!doc.authorization_endpoint || !doc.token_endpoint) {
    throw new Error('OIDC discovery missing authorization_endpoint or token_endpoint');
  }
  const endpoints: SsoEndpoints = {
    authorizationEndpoint: doc.authorization_endpoint,
    tokenEndpoint: doc.token_endpoint,
    userinfoEndpoint: cfg.userinfoUrl || doc.userinfo_endpoint,
  };
  cachedDiscovery = { issuer: cfg.issuer, endpoints, expiresAt: now + 5 * 60 * 1000 };
  return endpoints;
}

function defaultRedirectUri(req: FastifyRequest, cfg: SsoConfig): string {
  if (cfg.redirectUri) return cfg.redirectUri;
  const proto =
    (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host =
    (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() || req.headers.host || 'localhost';
  return `${proto}://${host}/api/auth/sso/callback`;
}

export function sanitizeSsoUsername(claims: Record<string, unknown>): string {
  const raw =
    (typeof claims.preferred_username === 'string' && claims.preferred_username) ||
    (typeof claims.email === 'string' && claims.email.split('@')[0]) ||
    (typeof claims.sub === 'string' && claims.sub) ||
    '';
  const cleaned = normalizeUsername(raw)
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/^-+/, '');
  return cleaned.slice(0, 32);
}

export function registerSsoRoutes(app: FastifyInstance, ctx: AuthPort): void {
  const pending = new Map<string, { verifier: string; createdAt: number }>();

  const prunePending = (now = Date.now()) => {
    for (const [k, v] of pending) {
      if (now - v.createdAt > STATE_TTL_MS) pending.delete(k);
    }
    while (pending.size >= MAX_PENDING_STATES) {
      const oldest = pending.keys().next().value;
      if (!oldest) break;
      pending.delete(oldest);
    }
  };

  app.get('/api/auth/sso/status', async () => {
    const cfg = getSsoConfig();
    const licensed = !isLicenseEnforced() || hasProFeature('sso');
    return {
      success: true,
      data: {
        enabled: cfg.enabled && licensed,
        configured: cfg.enabled,
        proRequired: cfg.enabled && !licensed,
        providerName: cfg.providerName,
      },
    };
  });

  app.get('/api/auth/sso/login', async (req, reply) => {
    if (isLicenseEnforced() && !hasProFeature('sso')) {
      return reply.code(403).send(createErrorResponse(ApiErrorCode.FORBIDDEN, 'SSO login requires a Pro license'));
    }
    const cfg = getSsoConfig();
    if (!cfg.enabled) {
      return reply.code(404).send(createErrorResponse(ApiErrorCode.NOT_FOUND, 'SSO is not configured'));
    }
    const endpoints = await resolveEndpoints(cfg);
    prunePending();
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    pending.set(state, { verifier, createdAt: Date.now() });

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: cfg.clientId,
      redirect_uri: defaultRedirectUri(req, cfg),
      scope: cfg.scopes,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    reply.setCookie(SSO_STATE_COOKIE, state, {
      path: '/api/auth/sso',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 600,
    });
    return reply.redirect(`${endpoints.authorizationEndpoint}?${params.toString()}`);
  });

  app.get('/api/auth/sso/callback', async (req, reply) => {
    if (isLicenseEnforced() && !hasProFeature('sso')) {
      return reply.code(403).send(createErrorResponse(ApiErrorCode.FORBIDDEN, 'SSO login requires a Pro license'));
    }
    const cfg = getSsoConfig();
    if (!cfg.enabled) {
      return reply.code(404).send(createErrorResponse(ApiErrorCode.NOT_FOUND, 'SSO is not configured'));
    }
    const q = (req.query ?? {}) as { code?: string; state?: string; error?: string };
    if (q.error) {
      return reply.code(401).send(createErrorResponse(ApiErrorCode.UNAUTHORIZED, `SSO error: ${q.error}`));
    }
    const cookieState = req.cookies?.[SSO_STATE_COOKIE];
    reply.clearCookie(SSO_STATE_COOKIE, { path: '/api/auth/sso' });
    if (!q.code || !q.state || !cookieState || q.state !== cookieState) {
      return reply.code(400).send(createErrorResponse(ApiErrorCode.INVALID_INPUT, 'Invalid SSO state'));
    }
    const saved = pending.get(q.state);
    pending.delete(q.state);
    if (!saved || Date.now() - saved.createdAt > STATE_TTL_MS) {
      return reply.code(400).send(createErrorResponse(ApiErrorCode.INVALID_INPUT, 'Expired SSO state'));
    }

    const endpoints = await resolveEndpoints(cfg);
    const tokenBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code: q.code,
      redirect_uri: defaultRedirectUri(req, cfg),
      client_id: cfg.clientId,
      code_verifier: saved.verifier,
      ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
    });
    const tokenRes = await fetch(endpoints.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: tokenBody.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenRes.ok) {
      return reply.code(401).send(createErrorResponse(ApiErrorCode.UNAUTHORIZED, 'SSO token exchange failed'));
    }
    const tokens = (await tokenRes.json()) as { access_token?: string; id_token?: string };

    let claims: Record<string, unknown> = {};
    if (endpoints.userinfoEndpoint && tokens.access_token) {
      const uiRes = await fetch(endpoints.userinfoEndpoint, {
        headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (uiRes.ok) claims = (await uiRes.json()) as Record<string, unknown>;
    }
    if (!Object.keys(claims).length && tokens.id_token) {
      const parts = tokens.id_token.split('.');
      if (parts.length >= 2) {
        try {
          claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
        } catch {
          /* ignore malformed JWT payload */
        }
      }
    }

    const username = sanitizeSsoUsername(claims);
    if (!username || username.length < 2) {
      return reply.code(401).send(createErrorResponse(ApiErrorCode.UNAUTHORIZED, 'SSO response missing username'));
    }

    let role: 'admin' | 'user' | 'viewer' = 'admin';
    if (isMultiUserMode()) {
      let user = await findUser(username);
      if (!user && cfg.autoProvision) {
        user = await createUser({
          username,
          role: 'user',
          password: generateOneTimePassword() + 'Aa1!',
          mustChangePassword: false,
        });
      }
      if (!user || user.disabled) {
        return reply
          .code(403)
          .send(createErrorResponse(ApiErrorCode.FORBIDDEN, `User "${username}" is not provisioned or is disabled`));
      }
      role = user.role;
    }

    if (ctx.authSessions) {
      const sessionToken = randomBytes(32).toString('hex');
      ctx.authSessions.set(sessionToken, {
        ip: req.ip,
        ua: String(req.headers['user-agent'] ?? ''),
        method: 'sso',
        createdAt: Date.now(),
        username,
        role,
        mustChangePassword: false,
      });
      reply.setCookie(AUTH_COOKIE_NAME, sessionToken, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 86400 * 7,
      });
    }
    return reply.redirect('/');
  });
}
