/**
 * @fileoverview Device token routes: long-lived bearer tokens for native clients.
 *
 * - POST   /api/auth/device-tokens      { label? } → { token, id, label, expiresAt }
 *                                        The token is shown ONCE. Refused when the request
 *                                        itself used a device token: only a password (or a
 *                                        password-minted cookie) may mint, so a token cannot
 *                                        renew itself past its fixed expiry.
 * - GET    /api/auth/device-tokens      list (never the token or its hash)
 * - DELETE /api/auth/device-tokens/:id  revoke
 *
 * Multi-user: tokens belong to the caller; admins list and revoke everyone's.
 * Storage and verification: `src/device-tokens.ts`.
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { isMultiUserMode } from '../../config/multiuser.js';
import { DeviceTokenError, listDeviceTokens, mintDeviceToken, revokeDeviceToken } from '../../device-tokens.js';
import { getAuthUser, isAdmin } from '../route-helpers.js';

const MintSchema = z.object({ label: z.string().trim().min(1).max(100).optional() }).strict();

export function registerDeviceTokenRoutes(app: FastifyInstance): void {
  // In multi-user mode a token is owned by the caller; single-user tokens have no owner.
  const ownerOf = (req: Parameters<typeof getAuthUser>[0]) =>
    isMultiUserMode() ? getAuthUser(req).username : undefined;
  // The username filter for list/revoke: none for an admin (or single-user), else the caller.
  const scopeOf = (req: Parameters<typeof getAuthUser>[0]) => (isAdmin(req) ? undefined : ownerOf(req));

  app.post('/api/auth/device-tokens', async (req, reply) => {
    if (req.authViaDeviceToken) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Sign in with the password to create a device token');
    }
    const parsed = MintSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, parsed.error.issues[0]?.message ?? 'Invalid label');
    }
    try {
      const { token, info } = mintDeviceToken({ label: parsed.data.label ?? 'device', username: ownerOf(req) });
      return { success: true, data: { token, ...info } };
    } catch (err) {
      if (err instanceof DeviceTokenError) {
        reply.code(err.code === 'limit' ? 409 : 500);
        return createErrorResponse(
          err.code === 'limit' ? ApiErrorCode.CONFLICT : ApiErrorCode.OPERATION_FAILED,
          err.message
        );
      }
      throw err;
    }
  });

  app.get('/api/auth/device-tokens', async (req) => ({ success: true, data: listDeviceTokens(scopeOf(req)) }));

  app.delete<{ Params: { id: string } }>('/api/auth/device-tokens/:id', async (req, reply) => {
    if (!revokeDeviceToken(req.params.id, scopeOf(req))) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'Device token not found');
    }
    return { success: true };
  });
}
