/**
 * @fileoverview Push notification routes.
 * Manages VAPID keys, push subscriptions, and preference updates.
 */

import { FastifyInstance } from 'fastify';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { hasProFeature, isLicenseEnforced } from '../../config/license.js';
import { listMobilePushTokens, registerMobilePushToken, unregisterMobilePushToken } from '../../push-relay.js';
import { PushSubscribeSchema, PushPreferencesUpdateSchema } from '../schemas.js';
import { ownerFor, parseBody } from '../route-helpers.js';
import type { InfraPort } from '../ports/index.js';

const MobilePushRegisterSchema = z.object({
  token: z.string().min(8).max(4096),
  platform: z.enum(['android-fcm', 'android-unifiedpush']).default('android-fcm'),
  deviceName: z.string().max(80).optional(),
});

export function registerPushRoutes(app: FastifyInstance, ctx: InfraPort): void {
  app.get('/api/push/vapid-key', async () => {
    return { success: true, data: { publicKey: ctx.pushStore.getPublicKey() } };
  });

  app.post('/api/push/subscribe', async (req) => {
    const { endpoint, keys, userAgent, pushPreferences } = parseBody(PushSubscribeSchema, req.body);
    const record = ctx.pushStore.addSubscription({
      id: uuidv4(),
      endpoint,
      keys,
      userAgent: userAgent ?? req.headers['user-agent'] ?? '',
      createdAt: Date.now(),
      pushPreferences: pushPreferences ?? {},
      // Multi-user: stamp the trusted caller identity so sendPushNotifications can
      // scope session notifications to the owner (+ admins). Undefined in single-user.
      username: req.authUser?.username,
      role: req.authUser?.role,
    });
    return { success: true, data: { id: record.id } };
  });

  app.put('/api/push/subscribe/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { pushPreferences } = parseBody(PushPreferencesUpdateSchema, req.body);
    const updated = ctx.pushStore.updatePreferences(id, pushPreferences);
    if (!updated) {
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'Subscription not found');
    }
    return {};
  });

  app.delete('/api/push/subscribe/:id', async (req) => {
    const { id } = req.params as { id: string };
    const removed = ctx.pushStore.removeSubscription(id);
    if (!removed) {
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'Subscription not found');
    }
    return {};
  });

  app.get('/api/push/mobile/tokens', async (req) => {
    const owner = ownerFor(req) ?? 'admin';
    return { success: true, data: listMobilePushTokens(owner) };
  });

  app.post('/api/push/mobile/register', async (req, reply) => {
    if (isLicenseEnforced() && !hasProFeature('push-relay')) {
      return reply
        .code(403)
        .send(createErrorResponse(ApiErrorCode.FORBIDDEN, 'Mobile push relay requires a Pro license'));
    }
    const body = parseBody(MobilePushRegisterSchema, req.body);
    const owner = ownerFor(req) ?? 'admin';
    const record = await registerMobilePushToken(owner, body);
    return { success: true, data: record };
  });

  app.delete('/api/push/mobile/register', async (req) => {
    const body = (req.body ?? {}) as { token?: string };
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const owner = ownerFor(req) ?? 'admin';
    const removed = token ? await unregisterMobilePushToken(owner, token) : false;
    return { success: true, data: { removed } };
  });
}
