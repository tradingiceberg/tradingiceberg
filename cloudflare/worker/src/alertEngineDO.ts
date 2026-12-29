/**
 * Per-User Cloudflare SQLite Durable Object (`UserAlertEngineDO`)
 *
 * One Durable Object instance per authenticated user (`USER_ALERT_ENGINE.getByName("user-alerts:" + userId)`):
 *  - SQLite-backed state (`new_sqlite_classes = ["UserAlertEngineDO"]` in wrangler.toml)
 *  - Persistent Alarm loop (`alarm()`) for sub-minute 24/7 real-time Price, Trendline & Indicator alerts
 *  - Auto-disarms (`deleteAlarm()`) at $0 idle cost when user has 0 active alerts
 *  - WebSocket Hibernation (`ctx.acceptWebSocket`) for optional zero-idle-cost instant live alert push
 */

import { DurableObject } from 'cloudflare:workers';
import {
  UserAlertEngineController,
  type CloudAlertDeliveryRecord,
  type DoStorageLike,
  type UserAlertEngineDoStatus,
} from './cloudAlertEngine';
import type { WorkerEnv } from './types';

export class UserAlertEngineDO extends DurableObject<WorkerEnv> {
  private readonly controller: UserAlertEngineController;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.controller = new UserAlertEngineController(
      this.ctx.storage as unknown as DoStorageLike,
      this.env,
      (u, init) => fetch(u, init),
      (event) => this.broadcastTriggeredAlert(event),
    );
    ctx.blockConcurrencyWhile(async () => {
      this.controller.initSchema();
    });
  }

  private broadcastTriggeredAlert(event: CloudAlertDeliveryRecord): void {
    const sockets = this.ctx.getWebSockets();
    if (!sockets || sockets.length === 0) return;
    const payload = JSON.stringify({ type: 'cloud_alert_triggered', event });
    for (const ws of sockets) {
      try {
        ws.send(payload);
      } catch {
        // Stale socket cleaned up on close
      }
    }
  }

  // Native RPC methods (used directly by Worker entrypoint via USER_ALERT_ENGINE.getByName)
  async arm(
    userId: string,
    cadenceSec?: number,
  ): Promise<{ ok: boolean; armed: boolean; nextAlarmMs: number | null; cadenceSec: number }> {
    return this.controller.arm(userId, cadenceSec);
  }

  private closeAllWebSockets(code = 4003, reason = 'Cloud alerts disarmed'): void {
    try {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(code, reason);
        } catch {
          // Ignore already closed socket
        }
      }
    } catch {
      // Ignore if getWebSockets unavailable
    }
  }

  async disarm(): Promise<{ ok: boolean; armed: boolean }> {
    const res = await this.controller.disarm();
    this.closeAllWebSockets(4003, 'Cloud alerts disarmed');
    return res;
  }

  async getStatus(): Promise<UserAlertEngineDoStatus> {
    return this.controller.getStatus();
  }

  async runNow(userId: string): Promise<Record<string, unknown>> {
    return (await this.controller.runTick(userId)) as unknown as Record<string, unknown>;
  }

  async alarm(): Promise<void> {
    await this.controller.runTick();
  }

  // WebSocket Hibernation handlers ($0 duration billing while idle!)
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === 'string' && message.trim() === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } catch {
        // Ignore closed socket
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      // Cap concurrent hibernated WebSockets per user DO to prevent socket exhaustion
      const existing = this.ctx.getWebSockets();
      if (existing.length >= 10) {
        for (const stale of existing.slice(0, existing.length - 9)) {
          try {
            stale.close(1008, 'Replaced by newer client connection');
          } catch {
            // Already closed
          }
        }
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/status' && request.method === 'GET') {
      return Response.json({ ok: true, engine: this.controller.getStatus() });
    }
    if (url.pathname === '/arm' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { userId?: string; cadenceSec?: number };
      const res = await this.controller.arm(String(body.userId || ''), body.cadenceSec);
      return Response.json(res);
    }
    if (url.pathname === '/disarm' && request.method === 'POST') {
      return Response.json(await this.disarm());
    }
    if (url.pathname === '/run-now' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { userId?: string };
      return Response.json(await this.controller.runTick(body.userId));
    }
    return Response.json({ ok: false, error: 'Not found' }, { status: 404 });
  }
}
