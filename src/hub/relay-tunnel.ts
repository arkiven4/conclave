/**
 * @fileoverview Zero-VPN TLS Relay Tunnel client (Phase 3 Pro).
 *
 * Allows a self-hosted Hub behind NAT/CGNAT to connect outbound over WSS/TLS to a
 * Conclave Relay (`CONCLAVE_RELAY_URL`) so Android clients reach it anywhere without
 * Tailscale or port forwarding.
 *
 * Env config:
 *   CONCLAVE_RELAY_URL        (e.g. wss://relay.conclave.cloud/tunnel)
 *   CONCLAVE_RELAY_TOKEN      (hub relay secret or Pro license)
 *   CONCLAVE_RELAY_PUBLIC_URL (assigned https://<hub>.relay.conclave.cloud URL)
 */

import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { hasProFeature, isLicenseEnforced } from '../config/license.js';

export interface RelayTunnelStatus {
  configured: boolean;
  proRequired: boolean;
  connected: boolean;
  relayUrl?: string;
  publicUrl?: string;
  reconnectAttempts: number;
  lastError?: string;
}

export interface RelayTunnelConfig {
  configured: boolean;
  relayUrl: string;
  token: string;
  publicUrl: string;
}

export function getRelayTunnelConfig(): RelayTunnelConfig {
  const relayUrl = process.env.CONCLAVE_RELAY_URL?.trim() ?? '';
  const token = process.env.CONCLAVE_RELAY_TOKEN?.trim() ?? '';
  const publicUrl = process.env.CONCLAVE_RELAY_PUBLIC_URL?.trim() ?? '';
  return { configured: Boolean(relayUrl && token), relayUrl, token, publicUrl };
}

interface RelayHttpRequest {
  id: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
  bodyBase64?: string;
}

export class RelayTunnelClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private connected = false;
  private lastError: string | undefined;

  constructor(private readonly app: FastifyInstance) {}

  status(): RelayTunnelStatus {
    const cfg = getRelayTunnelConfig();
    const licensed = !isLicenseEnforced() || hasProFeature('relay');
    return {
      configured: cfg.configured,
      proRequired: cfg.configured && !licensed,
      connected: this.connected,
      ...(cfg.relayUrl ? { relayUrl: cfg.relayUrl } : {}),
      ...(cfg.publicUrl ? { publicUrl: cfg.publicUrl } : {}),
      reconnectAttempts: this.reconnectAttempts,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  start(): void {
    const cfg = getRelayTunnelConfig();
    if (!cfg.configured) return;
    if (isLicenseEnforced() && !hasProFeature('relay')) {
      this.lastError = 'Pro license required for TLS relay';
      return;
    }
    this.stopped = false;
    this.connect(cfg);
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  private connect(cfg: RelayTunnelConfig): void {
    if (this.stopped) return;
    try {
      const ws = new WebSocket(cfg.relayUrl, {
        headers: { Authorization: `Bearer ${cfg.token}` },
      });
      this.ws = ws;
      ws.on('open', () => {
        this.connected = true;
        this.reconnectAttempts = 0;
        this.lastError = undefined;
      });
      ws.on('message', (raw) => {
        void this.handleMessage(ws, raw.toString());
      });
      ws.on('error', (err) => {
        this.lastError = err.message;
      });
      ws.on('close', () => {
        this.connected = false;
        this.ws = null;
        if (!this.stopped) this.scheduleReconnect();
      });
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    this.reconnectAttempts++;
    const delayMs = Math.min(30_000, 1000 * 2 ** Math.min(5, this.reconnectAttempts));
    this.reconnectTimer = setTimeout(() => {
      const cfg = getRelayTunnelConfig();
      if (cfg.configured) this.connect(cfg);
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let req: RelayHttpRequest;
    try {
      req = JSON.parse(raw) as RelayHttpRequest;
      if (!req?.id || !req?.method || !req?.url) return;
    } catch {
      return;
    }
    try {
      const payload = req.bodyBase64 ? Buffer.from(req.bodyBase64, 'base64') : undefined;
      const res = await this.app.inject({
        method: req.method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        url: req.url,
        headers: req.headers,
        payload,
      });
      ws.send(
        JSON.stringify({
          id: req.id,
          statusCode: res.statusCode,
          headers: res.headers,
          bodyBase64: Buffer.from(res.rawPayload).toString('base64'),
        })
      );
    } catch (err) {
      ws.send(
        JSON.stringify({
          id: req.id,
          statusCode: 502,
          bodyBase64: Buffer.from(err instanceof Error ? err.message : 'Relay inject error').toString('base64'),
        })
      );
    }
  }
}
