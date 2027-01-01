// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UserAlertEngineController,
  checkZeroCrossingCondition,
  computeNextAlertAlarmDelayMs,
  evaluateConfiguredCloudChannelAlertsCron,
  evaluateEdgeIndicatorAlert,
  evaluateUserCloudAlerts,
  getUserCloudAlertChannels,
  listUserCloudAlertHistory,
  saveUserCloudAlertChannels,
  validateSafeAlertWebhookUrl,
  type CloudAlertDeliveryRecord,
  type DoStorageLike,
} from '../../cloudflare/worker/src/cloudAlertEngine';
import { connectUserBroker } from '../../cloudflare/worker/src/userBrokers';
import { signJwt } from '../../cloudflare/worker/src/auth';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type { CloudOhlcCandle, D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { CloudAlertEngineCard } from '../components/alerts/CloudAlertEngineCard';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';

function createAlertEngineMockDb() {
  const channels = new Map<string, Record<string, unknown>>();
  const deliveries: Array<Record<string, unknown>> = [];
  const syncEntities = new Map<string, Record<string, unknown>>();
  const userBrokers = new Map<string, Record<string, unknown>>();
  const purposes = new Map<string, Record<string, unknown>>();

  const db = {
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, ' ').trim();
      const exec = (args: unknown[]) => ({
        async run() {
          if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX')) return { success: true };
          if (q.includes('INSERT INTO user_alert_channels')) {
            const [
              user_id,
              enabled,
              cadence_sec,
              push_enabled,
              email_enabled,
              email_address,
              telegram_enabled,
              telegram_chat_id,
              telegram_token_encrypted,
              telegram_token_masked,
              webhook_enabled,
              webhook_url,
              updated_at_ms,
            ] = args;
            channels.set(String(user_id), {
              user_id,
              enabled,
              cadence_sec,
              push_enabled,
              email_enabled,
              email_address,
              telegram_enabled,
              telegram_chat_id,
              telegram_token_encrypted,
              telegram_token_masked,
              webhook_enabled,
              webhook_url,
              updated_at_ms,
            });
            return { success: true };
          }
          if (q.includes('INSERT INTO cloud_alert_deliveries')) {
            const [
              id,
              user_id,
              alert_key,
              symbol,
              instrument_id,
              source_kind,
              condition,
              target_price,
              trigger_price,
              quote_source,
              channels_json,
              message,
              created_at_ms,
            ] = args;
            deliveries.push({
              id,
              user_id,
              alert_key,
              symbol,
              instrument_id,
              source_kind,
              condition,
              target_price,
              trigger_price,
              quote_source,
              channels_json,
              message,
              created_at_ms,
            });
            return { success: true };
          }
          if (q.includes('INSERT INTO sync_entities')) {
            const [user_id, entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id] = args;
            syncEntities.set(`${user_id}::${entity_type}::${entity_key}`, {
              user_id,
              entity_type,
              entity_key,
              payload_json,
              deleted,
              updated_at_ms,
              device_id,
            });
            return { success: true };
          }
          if (q.startsWith('UPDATE sync_entities SET payload_json = ?, updated_at_ms = ?')) {
            const [payload_json, updated_at_ms, user_id, entity_key] = args;
            const k = `${user_id}::alert::${entity_key}`;
            const row = syncEntities.get(k);
            if (row) {
              row.payload_json = payload_json;
              row.updated_at_ms = updated_at_ms;
            }
            return { success: true };
          }
          if (q.startsWith('UPDATE sync_entities SET payload_json = ?')) {
            const [payload_json, user_id, entity_key] = args;
            const k = `${user_id}::alert::${entity_key}`;
            const row = syncEntities.get(k);
            if (row) row.payload_json = payload_json;
            return { success: true };
          }
          if (q.includes('INSERT INTO user_broker_connections')) {
            const [
              user_id,
              broker_id,
              verified,
              is_primary,
              connect_mode,
              client_label,
              encrypted_payload,
              connected_at_ms,
              updated_at_ms,
            ] = args;
            userBrokers.set(`${user_id}::${broker_id}`, {
              user_id,
              broker_id,
              status: 'connected',
              verified,
              is_primary,
              connect_mode,
              client_label,
              encrypted_payload,
              connected_at_ms,
              updated_at_ms,
            });
            return { success: true };
          }
          return { success: true };
        },
        async first<T>() {
          if (q.includes('FROM user_alert_channels WHERE user_id = ?')) {
            return (channels.get(String(args[0])) as T | undefined) ?? null;
          }
          if (q.includes('FROM user_licenses WHERE user_id = ?')) {
            return {
              user_id: String(args[0]),
              tier: 'PRO',
              status: 'ACTIVE',
              source: 'LICENSE_KEY',
              max_devices: 2,
              started_at_ms: 1,
              expires_at_ms: null,
              last_key_id: null,
              notes: 'Test PRO account',
              updated_at_ms: 1,
            } as T;
          }
          if (q.includes('FROM users WHERE id = ?')) {
            return { email: `${args[0]}@insiderview.in` } as T;
          }
          return null;
        },
        async all<T>() {
          if (
            q.includes('SELECT DISTINCT user_id FROM sync_entities') ||
            q.includes('SELECT DISTINCT s.user_id')
          ) {
            const seen = new Set<string>();
            const rows: Array<{ user_id: string }> = [];
            for (const r of syncEntities.values()) {
              if (r.entity_type !== 'alert' || r.deleted) continue;
              const uid = String(r.user_id);
              if (seen.has(uid)) continue;
              try {
                const parsed = JSON.parse(String(r.payload_json));
                if (String(parsed.status || 'ACTIVE').toUpperCase() === 'ACTIVE') {
                  seen.add(uid);
                  rows.push({ user_id: uid });
                }
              } catch {
                // ignore
              }
            }
            return { results: rows as T[], success: true };
          }
          if (q.includes('FROM sync_entities') && q.includes("entity_type = 'alert'")) {
            const uid = String(args[0]);
            const rows = Array.from(syncEntities.values()).filter((r) => {
              if (r.user_id !== uid || r.entity_type !== 'alert' || r.deleted) return false;
              try {
                const parsed = JSON.parse(String(r.payload_json));
                return String(parsed.status || 'ACTIVE').toUpperCase() === 'ACTIVE';
              } catch {
                return false;
              }
            });
            return { results: rows as T[], success: true };
          }
          if (q.includes('FROM cloud_alert_deliveries WHERE user_id = ?')) {
            const uid = String(args[0]);
            const rows = deliveries
              .filter((d) => d.user_id === uid)
              .sort((a, b) => Number(b.created_at_ms) - Number(a.created_at_ms));
            return { results: rows as T[], success: true };
          }
          if (q.includes('FROM user_broker_connections WHERE user_id = ?')) {
            const uid = String(args[0]);
            return {
              results: Array.from(userBrokers.values()).filter((r) => r.user_id === uid) as T[],
              success: true,
            };
          }
          if (q.includes('FROM user_broker_purposes WHERE user_id = ?')) {
            const uid = String(args[0]);
            return {
              results: Array.from(purposes.values()).filter((r) => r.user_id === uid) as T[],
              success: true,
            };
          }
          return { results: [] as T[], success: true };
        },
      });
      return {
        bind: (...args: unknown[]) => exec(args),
        run: () => exec([]).run(),
        first: <T,>() => exec([]).first<T>(),
        all: <T,>() => exec([]).all<T>(),
      };
    },
  } as unknown as D1DatabaseLike;

  return { db, channels, deliveries, syncEntities };
}

function createMockDoStorage() {
  const state: Record<string, unknown> = {
    id: 1,
    user_id: null,
    armed: 0,
    cadence_sec: 15,
    last_run_ms: null,
    next_alarm_ms: null,
    total_runs: 0,
    total_triggers: 0,
    last_active_alerts: 0,
    consecutive_errors: 0,
    last_error: null,
  };
  let scheduledAlarmMs: number | null = null;
  let deleteAlarmCalls = 0;

  const storage: DoStorageLike = {
    sql: {
      exec<T>(query: string, ...bindings: unknown[]) {
        const q = query.replace(/\s+/g, ' ').trim();
        if (q.startsWith('SELECT * FROM do_alert_state')) {
          return { toArray: () => [{ ...state } as T] };
        }
        if (q.startsWith('UPDATE do_alert_state SET user_id = ?, armed = 1, cadence_sec = ?')) {
          state.user_id = bindings[0];
          state.armed = 1;
          state.cadence_sec = bindings[1];
          state.next_alarm_ms = bindings[2];
          state.last_error = null;
        } else if (q.startsWith('UPDATE do_alert_state SET armed = 0')) {
          state.armed = 0;
          state.next_alarm_ms = null;
        } else if (q.includes('SET user_id = ?, armed = 1, last_run_ms = ?')) {
          state.user_id = bindings[0];
          state.armed = 1;
          state.last_run_ms = bindings[1];
          state.next_alarm_ms = bindings[2];
          state.total_runs = Number(state.total_runs) + 1;
          state.total_triggers = Number(state.total_triggers) + Number(bindings[3]);
          state.last_active_alerts = bindings[4];
          state.consecutive_errors = 0;
          state.last_error = null;
        } else if (q.includes('SET user_id = ?, armed = 0, last_run_ms = ?')) {
          state.user_id = bindings[0];
          state.armed = 0;
          state.last_run_ms = bindings[1];
          state.next_alarm_ms = null;
          state.total_runs = Number(state.total_runs) + 1;
          state.total_triggers = Number(state.total_triggers) + Number(bindings[2]);
          state.last_active_alerts = 0;
          state.consecutive_errors = 0;
          state.last_error = null;
        }
        return { toArray: () => [] as T[] };
      },
    },
    async setAlarm(time: number | Date) {
      scheduledAlarmMs = typeof time === 'number' ? time : time.getTime();
    },
    async deleteAlarm() {
      scheduledAlarmMs = null;
      deleteAlarmCalls += 1;
    },
    async getAlarm() {
      return scheduledAlarmMs;
    },
  };

  return {
    storage,
    getScheduledAlarmMs: () => scheduledAlarmMs,
    getDeleteAlarmCalls: () => deleteAlarmCalls,
  };
}

describe('24/7 Cloud Real-Time Alert Engine (Per-User SQLite DO + Multi-Channel + Edge Indicators)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('encrypts Telegram Bot Tokens with VAULT_MASTER_KEY, enforces SSRF webhook protection, and isolates users', async () => {
    const { db, channels } = createAlertEngineMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'cloud-alert-jwt-secret-2026',
      VAULT_MASTER_KEY: 'cloud-alert-dedicated-vmk-2026',
    };

    // SSRF webhook validation checks
    expect(validateSafeAlertWebhookUrl('http://hooks.example.com/a').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://localhost/hook').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://127.0.0.1/hook').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://169.254.169.254/latest/meta-data').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://10.0.0.5/internal').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://192.168.1.1/admin').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://user:pass@hooks.example.com/a').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://hooks.example.com/alerts').ok).toBe(true);

    const rawSecretBotToken = '789123456:AAH_super_secret_telegram_token_XYZ9';
    const saveRes = await saveUserCloudAlertChannels(env, 'user_A', {
      enabled: true,
      cadenceSec: 10,
      telegramEnabled: true,
      telegramBotToken: rawSecretBotToken,
      telegramChatId: '987654321',
      emailEnabled: true,
      emailAddress: 'traderA@example.com',
      webhookEnabled: true,
      webhookUrl: 'https://hooks.example.com/insiderview',
    });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.ok).toBe(true);

    // Stored D1 row must be AES-256-GCM encrypted (never plaintext)
    const rawRow = channels.get('user_A');
    expect(String(rawRow?.telegram_token_encrypted || '')).not.toContain(rawSecretBotToken);

    // Status response exposes only masked preview, never raw bot token
    const userAView = await getUserCloudAlertChannels(env, 'user_A');
    expect(userAView.telegramTokenConfigured).toBe(true);
    expect(userAView.telegramTokenMasked).toBe('7891...XYZ9');
    expect(userAView.cadenceSec).toBe(10);

    // User B is 100% isolated from User A
    const userBView = await getUserCloudAlertChannels(env, 'user_B');
    expect(userBView.telegramTokenConfigured).toBe(false);
    expect(userBView.emailAddress).toBeNull();
    expect(userBView.webhookUrl).toBeNull();
  });

  it('evaluates Personal Indian Broker Price + Trendline + Edge RSI/EMA/VWAP/Supertrend alerts and dispatches Telegram, Email & Webhook', async () => {
    const { db, syncEntities } = createAlertEngineMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'cloud-alert-eval-jwt-2026',
      VAULT_MASTER_KEY: 'cloud-alert-eval-vmk-2026',
      RESEND_API_KEY: 're_test_key_2026',
    };

    const deliveredUrls: string[] = [];
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('api.kite.trade/user/profile')) {
        return new Response(JSON.stringify({ status: 'success', data: { user_id: 'ZD11', user_name: 'Trader' } }), {
          status: 200,
        });
      }
      if (url.includes('api.kite.trade/quote')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: { 'NSE:RELIANCE': { last_price: 2962.5, ohlc: { close: 2940 }, volume: 50000 } },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('https://api.telegram.org/bot')) {
        deliveredUrls.push('telegram');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === 'https://api.resend.com/emails') {
        deliveredUrls.push('email');
        return new Response(JSON.stringify({ id: 'em_1' }), { status: 200 });
      }
      if (url === 'https://hooks.example.com/alerts') {
        expect(init?.redirect).toBe('manual');
        deliveredUrls.push('webhook');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    // Connect User A's personal Zerodha + configure Telegram, Email & Webhook channels
    await connectUserBroker(
      env,
      'user_A',
      { brokerId: 'zerodha', mode: 'manual', credentials: { apiKey: 'zk_1', accessToken: 'zt_1' } },
      'https://edge.test',
      mockFetch,
    );
    await saveUserCloudAlertChannels(env, 'user_A', {
      enabled: true,
      cadenceSec: 15,
      telegramEnabled: true,
      telegramBotToken: '123456789:AAH_test_bot_token_9999',
      telegramChatId: '555111',
      emailEnabled: true,
      emailAddress: 'trader@insiderview.in',
      webhookEnabled: true,
      webhookUrl: 'https://hooks.example.com/alerts',
    });

    // Seed active RELIANCE price alert (crossing_up 2950, prior baseline 2940)
    syncEntities.set('user_A::alert::al_rel_1', {
      user_id: 'user_A',
      entity_type: 'alert',
      entity_key: 'al_rel_1',
      deleted: 0,
      updated_at_ms: Date.now(),
      payload_json: JSON.stringify({
        id: 'al_rel_1',
        instrumentId: 'FYERS:NSE:RELIANCE',
        symbol: 'RELIANCE',
        sourceKind: 'price',
        condition: 'crossing_up',
        targetPrice: 2950,
        triggerMode: 'once',
        status: 'ACTIVE',
        lastBgEvalPrice: 2940,
        message: 'Breakout above 2950!',
      }),
    });

    const evalRes = await evaluateUserCloudAlerts(env, 'user_A', mockFetch, Date.parse('2026-06-10T06:00:00Z'));
    expect(evalRes.triggered).toBe(1);
    expect(evalRes.deliveriesSucceeded).toBe(1);
    expect(evalRes.activeAlerts).toBe(0);
    expect(evalRes.triggeredEvents[0].quoteSource).toBe('personal_broker:zerodha');
    expect(deliveredUrls.sort()).toEqual(['email', 'telegram', 'webhook']);

    // Verify history logged & alert marked TRIGGERED in sync_entities
    const history = await listUserCloudAlertHistory(env, 'user_A', 10);
    expect(history).toHaveLength(1);
    expect(history[0].symbol).toBe('RELIANCE');
    expect(history[0].triggerPrice).toBe(2962.5);
    const updatedAlert = JSON.parse(String(syncEntities.get('user_A::alert::al_rel_1')?.payload_json));
    expect(updatedAlert.status).toBe('TRIGGERED');

    // Pure Edge Technical Indicator test: strong rally candles -> RSI(14) crosses above 70
    const rallyCandles: CloudOhlcCandle[] = Array.from({ length: 30 }, (_, idx) => {
      const base = 100 + idx * 3.5;
      return {
        openTimeMs: 1_750_000_000_000 + idx * 900_000,
        open: base - 1,
        high: base + 1,
        low: base - 1.5,
        close: base,
        volume: 1000,
        isComplete: true,
      };
    });
    const rsiEval = evaluateEdgeIndicatorAlert(
      {
        sourceKind: 'indicator_rsi',
        condition: 'crossing_up',
        targetPrice: 70,
        indicatorPeriod: 14,
        indicatorThreshold: 70,
        lastEvalIndicator: 64,
      },
      rallyCandles,
    );
    expect(rsiEval.triggered).toBe(true);
    expect(rsiEval.currentValue).toBeGreaterThan(70);
  });

  it('schedules smart market-hours alarms and auto-disarms SQLite DO at $0 idle cost when 0 active alerts remain', async () => {
    // Market-hours scheduling verification
    expect(computeNextAlertAlarmDelayMs([], 15)).toBeNull();
    expect(
      computeNextAlertAlarmDelayMs(
        [{ provider: 'FYERS', instrumentId: 'FYERS:NSE:RELIANCE', symbol: 'RELIANCE' }],
        15,
        Date.parse('2026-06-07T06:30:00Z'), // Sunday 12:00 IST -> closed -> 5m sleep
      ),
    ).toBe(5 * 60_000);
    expect(
      computeNextAlertAlarmDelayMs(
        [{ provider: 'FYERS', instrumentId: 'FYERS:NSE:RELIANCE', symbol: 'RELIANCE' }],
        15,
        Date.parse('2026-06-10T06:00:00Z'), // Wed 11:30 IST -> open -> 15s live
      ),
    ).toBe(15_000);
    expect(
      computeNextAlertAlarmDelayMs(
        [{ provider: 'BINANCE_SPOT', instrumentId: 'BINANCE:SPOT:BTCUSDT', symbol: 'BTCUSDT' }],
        10,
        Date.parse('2026-06-07T06:30:00Z'), // Sunday -> 24/7 crypto -> 10s live
      ),
    ).toBe(10_000);

    // SQLite DO controller lifecycle: arm -> runTick (fires alert, broadcasts over WS, then auto-disarms on 0 left)
    const { db, syncEntities } = createAlertEngineMockDb();
    const { storage, getScheduledAlarmMs, getDeleteAlarmCalls } = createMockDoStorage();
    const wsBroadcasts: CloudAlertDeliveryRecord[] = [];
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'do-test-jwt-secret-2026-min-16',
      VAULT_MASTER_KEY: 'do-test-vmk-secret-2026-min-16',
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.kite.trade/user/profile')) {
        return new Response(JSON.stringify({ status: 'success', data: { user_name: 'DO User' } }), { status: 200 });
      }
      if (url.includes('api.kite.trade/quote')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: { 'NSE:RELIANCE': { last_price: 2985.5, ohlc: { close: 2940 }, volume: 50000 } },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });
    await connectUserBroker(
      env,
      'user_do',
      { brokerId: 'zerodha', mode: 'manual', credentials: { apiKey: 'zk_do', accessToken: 'zt_do' } },
      'https://edge.test',
      mockFetch,
    );
    syncEntities.set('user_do::alert::rel_1', {
      user_id: 'user_do',
      entity_type: 'alert',
      entity_key: 'rel_1',
      deleted: 0,
      updated_at_ms: Date.now(),
      payload_json: JSON.stringify({
        id: 'rel_1',
        instrumentId: 'FYERS:STOCK:RELIANCE',
        symbol: 'RELIANCE',
        sourceKind: 'price',
        condition: 'greater_than',
        targetPrice: 2950,
        triggerMode: 'once',
        status: 'ACTIVE',
      }),
    });

    const controller = new UserAlertEngineController(storage, env, mockFetch, (ev) => wsBroadcasts.push(ev));
    controller.initSchema();

    const armed = await controller.arm('user_do', 10, 1_750_000_000_000);
    expect(armed.armed).toBe(true);
    expect(getScheduledAlarmMs()).toBe(1_750_000_002_000);

    const tick = await controller.runTick(undefined, 1_750_000_002_000);
    expect(tick.triggered).toBe(1);
    expect(wsBroadcasts).toHaveLength(1);
    expect(wsBroadcasts[0].symbol).toBe('RELIANCE');
    // Since the single 'once' alert triggered, 0 active alerts remain -> DO disarms & deletes alarm ($0 idle)
    expect(tick.armed).toBe(false);
    expect(getScheduledAlarmMs()).toBeNull();
    expect(getDeleteAlarmCalls()).toBe(1);
    expect(controller.getStatus().totalTriggers).toBe(1);
  });

  it('auto-arms DO on /api/sync/push for alerts and handles /api/alerts/cloud/* HTTP routes + CloudAlertEngineCard UI', async () => {
    const { db } = createAlertEngineMockDb();
    const armSpy = vi.fn(async (userId: string, cadenceSec?: number) => ({
      ok: true,
      armed: true,
      nextAlarmMs: Date.now() + 2000,
      cadenceSec: cadenceSec ?? 15,
      userId,
    }));
    const runNowSpy = vi.fn(async () => ({
      activeAlerts: 1,
      triggered: 0,
      armed: true,
    }));
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'route-test-jwt-secret-2026',
      VAULT_MASTER_KEY: 'route-test-vmk-2026',
      ADMIN_USER_EMAILS: 'u@test.com',
      USER_ALERT_ENGINE: {
        getByName: () => ({
          fetch: async () => Response.json({ ok: true }),
          arm: armSpy,
          disarm: async () => ({ ok: true, armed: false }),
          getStatus: async () => ({ armed: true, cadenceSec: 15, totalRuns: 4, totalTriggers: 1 }),
          runNow: runNowSpy,
        }),
        idFromName: (n) => n,
        get: () => ({ fetch: async () => Response.json({ ok: true }) }),
      },
    };
    const token = await signJwt(
      { sub: 'user_route', email: 'u@test.com', name: 'U', iss: 'insiderview-cloud' },
      env.JWT_SECRET!,
      3600,
    );

    // Pushing an alert entity via /api/sync/push auto-arms the user's Durable Object!
    const syncPushRes = await handleWorkerRequest(
      new Request('https://edge.test/api/sync/push', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entities: [
            {
              entityType: 'alert',
              entityKey: 'a1',
              deleted: false,
              updatedAtMs: Date.now(),
              payload: { id: 'a1', symbol: 'BTCUSDT', instrumentId: 'BINANCE:SPOT:BTCUSDT', targetPrice: 99000, status: 'ACTIVE' },
            },
          ],
        }),
      }),
      env,
    );
    expect(syncPushRes.status).toBe(200);
    expect(armSpy).toHaveBeenCalledWith('user_route', 15);

    // Status + run-now routes
    const stRes = await handleWorkerRequest(
      new Request('https://edge.test/api/alerts/cloud/status', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(stRes.status).toBe(200);
    const stJson = (await stRes.json()) as { ok: boolean; durableObjectAvailable: boolean; activeAlertsCount: number };
    expect(stJson.ok).toBe(true);
    expect(stJson.durableObjectAvailable).toBe(true);
    expect(stJson.activeAlertsCount).toBe(1);

    const runRes = await handleWorkerRequest(
      new Request('https://edge.test/api/alerts/cloud/run-now', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(runRes.status).toBe(200);
    expect(runNowSpy).toHaveBeenCalledWith('user_route');

    // UI render check for CloudAlertEngineCard
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...sharedCloudSyncClient.getState(),
      serverUrl: 'https://edge.test',
      token: 'jwt_ui_test',
      user: { id: 'user_route', email: 'u@test.com', displayName: 'U' },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith('/api/alerts/cloud/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            channels: {
              enabled: true,
              cadenceSec: 15,
              pushEnabled: true,
              emailEnabled: true,
              emailAddress: 'u@test.com',
              telegramEnabled: true,
              telegramChatId: '12345',
              telegramTokenConfigured: true,
              telegramTokenMasked: '1234...9999',
              webhookEnabled: false,
              webhookUrl: null,
              updatedAtMs: Date.now(),
            },
            activeAlertsCount: 2,
            fcmConfigured: true,
            emailProviderConfigured: true,
            registeredPushDevices: 1,
            durableObjectAvailable: true,
            engine: { armed: true, userId: 'user_route', cadenceSec: 15, lastRunMs: Date.now(), nextAlarmMs: Date.now() + 15000, totalRuns: 10, totalTriggers: 1, lastActiveAlerts: 2, lastError: null },
            recentDeliveries: [],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/api/alerts/cloud/channels')) {
        return new Response(JSON.stringify({ ok: true, message: 'Saved 24/7 channels ✓' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    render(<CloudAlertEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('cloud-alert-engine-badge').textContent).toContain('LIVE 15s');
    });
    fireEvent.click(screen.getByTestId('cloud-alert-engine-toggle'));
    expect(screen.getByTestId('cloud-alert-engine-body')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cloud-alert-save-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('cloud-alert-feedback').textContent).toContain('Saved 24/7 channels');
    });
  });

  it('passes deep audit hardening: SSRF bypasses, single-flight DO lock, intra-bar indicator dedup, cron DO orchestration, and WS 426 check', async () => {
    // 1) Hardened SSRF webhook checks (trailing dots, single-label, cloud metadata, IPv6, non-HTTPS ports)
    expect(validateSafeAlertWebhookUrl('https://localhost./hook').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://printer.local./hook').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://metadata/computeMetadata').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://metadata.google.internal/v1').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://[::ffff:7f00:1]/hook').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://hooks.example.com:6379/redis').ok).toBe(false);
    expect(validateSafeAlertWebhookUrl('https://hooks.example.com:8443/alerts').ok).toBe(true);

    // 2) Direct zero-crossing math handles arbitrary magnitudes without offset overflow
    expect(checkZeroCrossingCondition('crossing_up', -5_000_000, 12_000_000)).toBe(true);
    expect(checkZeroCrossingCondition('crossing_down', 2_500_000, -100)).toBe(true);
    expect(checkZeroCrossingCondition('crossing_up', 100, 200)).toBe(false);

    // 4) Intra-bar indicator dedup: same bar openTimeMs never double-triggers
    const bars: CloudOhlcCandle[] = Array.from({ length: 30 }, (_, idx) => ({
      openTimeMs: 1_750_000_000_000 + idx * 900_000,
      open: 100 + idx * 3,
      high: 102 + idx * 3,
      low: 99 + idx * 3,
      close: 101 + idx * 3,
      volume: 500,
      isComplete: true,
    }));
    const lastBarMs = bars[bars.length - 1].openTimeMs;
    const firstEval = evaluateEdgeIndicatorAlert(
      {
        sourceKind: 'indicator_rsi',
        condition: 'crossing_up',
        targetPrice: 70,
        indicatorPeriod: 14,
        indicatorThreshold: 70,
        lastEvalIndicator: 62,
        lastEvalBarMs: null,
      },
      bars,
    );
    expect(firstEval.triggered).toBe(true);
    expect(firstEval.barOpenMs).toBe(lastBarMs);

    const dupEval = evaluateEdgeIndicatorAlert(
      {
        sourceKind: 'indicator_rsi',
        condition: 'crossing_up',
        targetPrice: 70,
        indicatorPeriod: 14,
        indicatorThreshold: 70,
        lastEvalIndicator: 62,
        lastEvalBarMs: lastBarMs,
      },
      bars,
    );
    expect(dupEval.triggered).toBe(false);
    expect(dupEval.detail).toBe('already_triggered_on_bar');

    // 5) Single-flight lock inside UserAlertEngineController prevents concurrent alarm() + runNow() double-send
    const { db, syncEntities } = createAlertEngineMockDb();
    const { storage } = createMockDoStorage();
    const wsBroadcasts: CloudAlertDeliveryRecord[] = [];
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'sf-test-jwt-secret-2026',
      VAULT_MASTER_KEY: 'sf-test-vmk-secret-2026',
    };
    let fetchCount = 0;
    const slowFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.kite.trade/user/profile')) {
        return new Response(JSON.stringify({ status: 'success', data: { user_name: 'SF User' } }), { status: 200 });
      }
      if (url.includes('api.kite.trade/quote')) {
        fetchCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            status: 'success',
            data: { 'NSE:RELIANCE': { last_price: 2995, ohlc: { close: 2940 }, volume: 50000 } },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });
    await connectUserBroker(
      env,
      'user_sf',
      { brokerId: 'zerodha', mode: 'manual', credentials: { apiKey: 'zk_sf', accessToken: 'zt_sf' } },
      'https://edge.test',
      slowFetch,
    );
    syncEntities.set('user_sf::alert::sf_1', {
      user_id: 'user_sf',
      entity_type: 'alert',
      entity_key: 'sf_1',
      deleted: 0,
      updated_at_ms: Date.now(),
      payload_json: JSON.stringify({
        id: 'sf_1',
        instrumentId: 'FYERS:STOCK:RELIANCE',
        symbol: 'RELIANCE',
        sourceKind: 'price',
        condition: 'greater_than',
        targetPrice: 2950,
        triggerMode: 'once',
        status: 'ACTIVE',
      }),
    });

    const controller = new UserAlertEngineController(storage, env, slowFetch, (ev) => wsBroadcasts.push(ev));
    controller.initSchema();
    await controller.arm('user_sf', 15);
    const [r1, r2] = await Promise.all([controller.runTick('user_sf'), controller.runTick('user_sf')]);
    expect(r1.triggered).toBe(1);
    expect(r2.triggered).toBe(1);
    expect(fetchCount).toBe(1); // Coalesced single evaluation!
    expect(wsBroadcasts).toHaveLength(1); // Zero duplicate broadcast!

    // 6) Cron DO orchestrator arms un-armed DOs and never double-fires already-armed DOs
    const armSpy = vi.fn(async (_uid: string, _cadence?: number) => ({
      ok: true,
      armed: true,
      nextAlarmMs: Date.now() + 2000,
      cadenceSec: 15,
    }));
    let mockArmedState = false;
    syncEntities.set('user_cron::alert::c1', {
      user_id: 'user_cron',
      entity_type: 'alert',
      entity_key: 'c1',
      deleted: 0,
      updated_at_ms: Date.now(),
      payload_json: JSON.stringify({
        id: 'c1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        targetPrice: 99000,
        status: 'ACTIVE',
      }),
    });
    const cronEnv: WorkerEnv = {
      ...env,
      ADMIN_USER_EMAILS: 'c@test.com',
      USER_ALERT_ENGINE: {
        getByName: () => ({
          fetch: async () => Response.json({ ok: true }),
          getStatus: async () => ({ armed: mockArmedState }),
          arm: async (...args) => {
            mockArmedState = true;
            return armSpy(...args);
          },
        }),
        idFromName: (n) => n,
        get: () => ({ fetch: async () => Response.json({ ok: true }) }),
      },
    };
    const cronPass1 = await evaluateConfiguredCloudChannelAlertsCron(cronEnv);
    expect(cronPass1.armedDos).toBe(1);
    expect(cronPass1.triggered).toBe(0);
    const cronPass2 = await evaluateConfiguredCloudChannelAlertsCron(cronEnv);
    expect(cronPass2.armedDos).toBe(0); // Already armed -> skipped!

    // 7) /api/alerts/cloud/ws returns 426 Upgrade Required for non-WebSocket HTTP requests
    const tok = await signJwt(
      { sub: 'user_cron', email: 'c@test.com', name: 'C', iss: 'insiderview-cloud' },
      cronEnv.JWT_SECRET!,
      3600,
    );
    const ws426 = await handleWorkerRequest(
      new Request('https://edge.test/api/alerts/cloud/ws', {
        headers: { Authorization: `Bearer ${tok}` },
      }),
      cronEnv,
    );
    expect(ws426.status).toBe(426);
  });
});
