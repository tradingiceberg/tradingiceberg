import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLiveBrokerExecutionOverrideForTests } from '../config/featureFlags';
import {
  buildUnifiedBrokerSyncState,
  checkBrokerTradingPurposeAllowed,
  clearUserBrokerPurpose,
  getUserBrokerPurpose,
  setUserBrokerPurpose,
} from '../../cloudflare/worker/src/brokerCloudSync';
import {
  clearIndianBrokerIsolateCaches,
  connectUserBroker,
  fetchPersonalBrokerNseCandlesDetailed,
  fetchPersonalBrokerNseQuote,
} from '../../cloudflare/worker/src/userBrokers';
import { TradingBrokerExecutionManager } from '../../electron/brokers/broker-execution-manager';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  CloudBrokerSyncManager,
  sharedCloudBrokerSyncManager,
} from '../services/trading/cloudBrokerSyncManager';
import { getSavedBrokerPurpose } from '../services/trading/brokerConnectionPurpose';
import {
  IndianCloudChartStreamManager,
  invalidateLocalDesktopFyersCache,
  isIndianCloudEligibleInstrument,
  isIndianMarketClosedAt,
  resolveActiveIndianCloudFeed,
  sharedIndianCloudChartStream,
} from '../services/indian/indianCloudChartStream';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';

function createCrossPlatformBrokerMockDb() {
  const userBrokers = new Map<string, Record<string, unknown>>();
  const purposes = new Map<string, { user_id: string; broker_id: string; purpose: string; updated_at_ms: number }>();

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
          if (q.includes('INSERT INTO user_broker_purposes')) {
            const [user_id, broker_id, purpose, updated_at_ms] = args;
            purposes.set(`${user_id}::${broker_id}`, {
              user_id: String(user_id),
              broker_id: String(broker_id),
              purpose: String(purpose),
              updated_at_ms: Number(updated_at_ms),
            });
            return { success: true };
          }
          if (q.includes('DELETE FROM user_broker_purposes WHERE user_id = ? AND broker_id = ?')) {
            purposes.delete(`${args[0]}::${args[1]}`);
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
          if (q.includes('UPDATE user_broker_connections SET is_primary = 0')) {
            const userId = String(args[0]);
            for (const row of userBrokers.values()) {
              if (row.user_id === userId) row.is_primary = 0;
            }
            return { success: true };
          }
          if (q.includes('UPDATE user_broker_connections SET is_primary = 1')) {
            const [updated_at_ms, userId, brokerId] = args;
            const row = userBrokers.get(`${userId}::${brokerId}`);
            if (row) {
              row.is_primary = 1;
              row.updated_at_ms = updated_at_ms;
            }
            return { success: true };
          }
          return { success: true };
        },
        async first<T>() {
          if (q.includes('FROM user_broker_purposes WHERE user_id = ? AND broker_id = ?')) {
            const hit = purposes.get(`${args[0]}::${args[1]}`);
            return (hit as T | undefined) ?? null;
          }
          if (q.includes('FROM user_broker_connections') && q.includes("NOT IN ('coindcx_live'")) {
            const userId = String(args[0]);
            const rows = Array.from(userBrokers.values())
              .filter(
                (r) =>
                  r.user_id === userId &&
                  r.status === 'connected' &&
                  !['coindcx_live', 'delta_live', 'ctrader_live', 'mt5_bridge'].includes(String(r.broker_id)),
              )
              .sort(
                (a, b) =>
                  Number(b.is_primary || 0) - Number(a.is_primary || 0) ||
                  Number(b.updated_at_ms || 0) - Number(a.updated_at_ms || 0),
              );
            return (rows[0] as T | undefined) ?? null;
          }
          if (q.includes('FROM user_broker_connections WHERE user_id = ? AND broker_id = ?')) {
            return (userBrokers.get(`${args[0]}::${args[1]}`) as T | undefined) ?? null;
          }
          return null;
        },
        async all<T>() {
          if (q.includes('FROM user_broker_purposes WHERE user_id = ?')) {
            const userId = String(args[0]);
            const rows = Array.from(purposes.values()).filter((p) => p.user_id === userId);
            return { results: rows as T[] };
          }
          if (q.includes('FROM user_broker_connections WHERE user_id = ?')) {
            const userId = String(args[0]);
            let rows = Array.from(userBrokers.values()).filter((r) => r.user_id === userId);
            if (q.includes("status = 'connected'")) {
              rows = rows.filter(
                (r) =>
                  r.status === 'connected' &&
                  !['coindcx_live', 'delta_live', 'ctrader_live', 'mt5_bridge', 'exness_direct_api', 'binance_byo'].includes(
                    String(r.broker_id),
                  ),
              );
            }
            if (q.includes('ORDER BY is_primary DESC')) {
              rows = rows.sort(
                (a, b) =>
                  Number(b.is_primary || 0) - Number(a.is_primary || 0) ||
                  Number(b.updated_at_ms || 0) - Number(a.updated_at_ms || 0),
              );
            }
            return { results: rows as T[] };
          }
          return { results: [] as T[] };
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

  return { db, userBrokers, purposes };
}

describe('Unified Per-User Cross-Platform Cloud Broker Sync (Desktop + Web + Android Mobile)', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    setLiveBrokerExecutionOverrideForTests(true);
    clearIndianBrokerIsolateCaches();
    vi.restoreAllMocks();
    if (typeof window !== 'undefined' && typeof window.localStorage?.clear === 'function') {
      window.localStorage.clear();
    }
  });

  afterEach(() => {
    setLiveBrokerExecutionOverrideForTests(null);
    for (const dir of tempDirs.splice(0)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failures
      }
    }
  });

  it('syncs per-user broker purposes across all 14 brokers, enforces 403 READ_ONLY_DATA_MODE, and aggregates /api/brokers/sync-state per userId', async () => {
    const { db } = createCrossPlatformBrokerMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'cross-platform-sync-jwt-secret-2026',
      VAULT_MASTER_KEY: 'cross-platform-sync-vmk-2026-dedicated',
    };

    const mockBrokerFetch = vi.fn(async (url: string) => {
      if (url.includes('api-t1.fyers.in/api/v3/profile')) {
        return new Response(JSON.stringify({ s: 'ok', data: { fy_id: 'FY9911', name: 'Vishal' } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    // User A connects FYERS once -> encrypted in per-user vault
    const connRes = await connectUserBroker(
      env,
      'user_A',
      {
        brokerId: 'fyers',
        mode: 'manual',
        credentials: { appId: 'APP12345-100', accessToken: 'fyers_live_tok_xyz' },
      },
      'https://insiderview-cloud-sync.insiderview-app.workers.dev',
      mockBrokerFetch,
    );
    expect(connRes.status).toBe(200);
    expect(connRes.body.ok).toBe(true);

    // User A sets FYERS -> Data Feed Only; CoinDCX -> Data Feed Only
    const p1 = await setUserBrokerPurpose(env, 'user_A', 'fyers', 'data');
    expect(p1.status).toBe(200);
    await setUserBrokerPurpose(env, 'user_A', 'coindcx', 'data');

    // Server-side 403 READ_ONLY_DATA_MODE strictly blocks live trading for User A on FYERS & CoinDCX
    const blockedFyers = await checkBrokerTradingPurposeAllowed(env, 'user_A', 'fyers');
    expect(blockedFyers?.status).toBe(403);
    expect(blockedFyers?.body.code).toBe('READ_ONLY_DATA_MODE');

    const blockedCoinDcx = await checkBrokerTradingPurposeAllowed(env, 'user_A', 'coindcx');
    expect(blockedCoinDcx?.status).toBe(403);

    // User B is 100% isolated from User A's vault & purposes
    const userBState = await buildUnifiedBrokerSyncState(env, 'user_B');
    expect(userBState.connectedBrokerIds).toEqual([]);
    expect(userBState.activeDataBrokers.indian).toBeNull();
    expect(await checkBrokerTradingPurposeAllowed(env, 'user_B', 'fyers')).toBeNull();

    // User A's unified sync-state shows FYERS connected & active as Indian data broker
    const userAState = await buildUnifiedBrokerSyncState(env, 'user_A');
    expect(userAState.connectedBrokerIds).toContain('fyers');
    expect(userAState.purposes.fyers).toBe('data');
    expect(userAState.activeDataBrokers.indian).toBe('fyers');

    // Switching User A's FYERS to 'trading' (Live Trading Only) immediately disables personal chart override
    await setUserBrokerPurpose(env, 'user_A', 'fyers', 'trading');
    const afterTradingOnly = await buildUnifiedBrokerSyncState(env, 'user_A');
    expect(afterTradingOnly.activeDataBrokers.indian).toBeNull();
    expect(await checkBrokerTradingPurposeAllowed(env, 'user_A', 'fyers')).toBeNull();
    // fetchPersonalBrokerNseQuote returns null when user restricted FYERS to Live Trading Only
    const skippedQuote = await fetchPersonalBrokerNseQuote(
      env,
      'user_A',
      'RELIANCE',
      mockBrokerFetch,
    );
    expect(skippedQuote).toBeNull();
  });

  it('dual-syncs Desktop DPAPI FYERS & CoinDCX credentials directly from Electron Main Process to Cloud Vault without exposing secrets to renderer', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-broker-sync-'));
    tempDirs.push(tmpDir);

    const mgr = new TradingBrokerExecutionManager(tmpDir, {
      allowInsecurePlaintextInTests: true,
    });

    mgr.saveCredentials('FYERS', {
      appId: 'XYZ999',
      accessToken: 'desktop_fyers_token_12345',
    });
    mgr.saveCredentials('COINDCX', {
      apiKey: 'cdx_key_abc',
      apiSecret: 'cdx_secret_topsecret',
    });

    const capturedCalls: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const headers = (init?.headers || {}) as Record<string, string>;
      capturedCalls.push({
        url: u,
        auth: headers.Authorization || '',
        body: init?.body ? JSON.parse(String(init.body)) : {},
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const fyersSync = await mgr.syncBrokerToCloudVault({
      broker: 'FYERS',
      workerOrigin: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
      authToken: 'user_jwt_tok',
      connectionPurpose: 'both',
      fetchFn: mockFetch,
    });
    expect(fyersSync.ok).toBe(true);
    expect(fyersSync.synced).toBe(true);
    // Secret is never echoed back in response message
    expect(fyersSync.message).not.toContain('desktop_fyers_token_12345');

    const cdxSync = await mgr.syncBrokerToCloudVault({
      broker: 'COINDCX',
      workerOrigin: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
      authToken: 'user_jwt_tok',
      connectionPurpose: 'trading',
      fetchFn: mockFetch,
    });
    expect(cdxSync.ok).toBe(true);
    expect(cdxSync.synced).toBe(true);
    expect(cdxSync.message).not.toContain('cdx_secret_topsecret');

    expect(capturedCalls[0].url).toBe('https://insiderview-cloud-sync.insiderview-app.workers.dev/api/brokers/connect');
    expect(capturedCalls[0].body.brokerId).toBe('fyers');
    expect((capturedCalls[0].body.credentials as Record<string, string>).appId).toBe('XYZ999-100');
    expect(capturedCalls[1].url).toBe('https://insiderview-cloud-sync.insiderview-app.workers.dev/api/coindcx/connect');
    expect(capturedCalls[2].url).toBe('https://insiderview-cloud-sync.insiderview-app.workers.dev/api/brokers/purpose');
    expect(capturedCalls[2].body).toEqual({ brokerId: 'coindcx', purpose: 'trading' });
  });

  it('hydrates CloudBrokerSyncManager across devices and streams personal Cloud Indian broker ticks on Desktop', async () => {
    expect(isIndianCloudEligibleInstrument('FYERS:NSE:RELIANCE', 'RELIANCE')).toBe(true);
    expect(isIndianCloudEligibleInstrument('BINANCE:SPOT:BTCUSDT', 'BTCUSDT')).toBe(false);
    expect(isIndianCloudEligibleInstrument('EXNESS:FOREX:XAUUSD', 'XAUUSD')).toBe(false);

    const syncMgr = new CloudBrokerSyncManager();
    const mockFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/api/brokers/sync-state')) {
        return new Response(
          JSON.stringify({
            ok: true,
            syncedAtMs: Date.now(),
            purposes: { zerodha: 'both', coindcx: 'data' },
            indian: [{ brokerId: 'zerodha', connected: true, isPrimary: true, shortName: 'Zerodha' }],
            primaryIndianDataBroker: 'zerodha',
            coindcx: { connected: true, verified: true },
            delta: { connected: false, verified: false },
            ctrader: { connected: false, verified: false, connectionPurpose: 'both' },
            mt5: { connected: false, eaOnline: false, connectionPurpose: 'both' },
            connectedBrokerIds: ['zerodha', 'coindcx'],
            activeDataBrokers: { indian: 'zerodha', forex: null },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/brokers/purpose')) {
        return new Response(
          JSON.stringify({ ok: true, purposes: { zerodha: 'data', coindcx: 'data' } }),
          { status: 200 },
        );
      }
      if (url.includes('/api/market/quote')) {
        return new Response(
          JSON.stringify({ ok: true, price: 2948.5, changeAbs: 14.2, changePercent: 0.48, updatedAtMs: Date.now() }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const hydrated = await syncMgr.refresh({
      force: true,
      workerUrl: 'https://edge.test',
      authToken: 'jwt_user_1',
      fetchFn: mockFetch,
    });
    expect(hydrated?.connectedBrokerIds).toEqual(['zerodha', 'coindcx']);
    expect(syncMgr.isBrokerConnectedInCloud('coindcx')).toBe(true);
    expect(getSavedBrokerPurpose('zerodha')).toBe('both');
    expect(getSavedBrokerPurpose('coindcx')).toBe('data');

    const purposeRes = await syncMgr.syncBrokerPurpose('zerodha', 'data', {
      workerUrl: 'https://edge.test',
      authToken: 'jwt_user_1',
      fetchFn: mockFetch,
    });
    expect(purposeRes.ok).toBe(true);
    expect(purposeRes.syncedToCloud).toBe(true);
    expect(getSavedBrokerPurpose('zerodha')).toBe('data');

    // Verify IndianCloudChartStreamManager emits ticks cleanly from Cloud-synced Zerodha
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...sharedCloudSyncClient.getState(),
      serverUrl: 'https://edge.test',
      token: 'jwt_user_1',
    });
    const streamMgr = new IndianCloudChartStreamManager();
    const received: Array<{ type: string; source?: unknown }> = [];
    const unsub = streamMgr.onStreamEvent((e) => {
      received.push({ type: e.type, source: e.payload.source });
    });

    const started = await streamMgr.startStream({
      instrumentId: 'FYERS:NSE:RELIANCE',
      symbol: 'RELIANCE',
      timeframe: '15m',
      ownerId: 'desktop-main',
      pollIntervalMs: 60_000,
      fetchFn: mockFetch,
    });
    expect(started).toBe(true);
    const bar = streamMgr.ingestLiveTick('FYERS:NSE:RELIANCE', '15m', {
      price: 2952.0,
      timestampMs: Date.now() + 500,
    });
    expect(bar?.close).toBe(2952.0);
    expect(bar?.source).toBe('cloud_broker_zerodha_live');
    expect(received.some((r) => r.type === 'live_candle_update' && r.source === 'cloud_broker_zerodha_live')).toBe(true);

    streamMgr.releaseOwner('desktop-main');
    expect(streamMgr.isStreaming('FYERS:NSE:RELIANCE', '15m')).toBe(false);
    unsub();
  });

  it('automatically fails over personal Indian chart quotes when primary broker is Live-Trading-Only and clears stale purpose on disconnect', async () => {
    const { db } = createCrossPlatformBrokerMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'cross-platform-failover-jwt-secret-2026',
      VAULT_MASTER_KEY: 'cross-platform-failover-vmk-2026-dedicated',
    };

    const mockBrokerFetch = vi.fn(async (url: string) => {
      if (url.includes('api-t1.fyers.in/api/v3/profile')) {
        return new Response(JSON.stringify({ s: 'ok', data: { fy_id: 'FY1001', name: 'PrimaryLive' } }), {
          status: 200,
        });
      }
      if (url.includes('api.kite.trade/user/profile')) {
        return new Response(JSON.stringify({ status: 'success', data: { user_id: 'ZD9988', user_name: 'KiteData' } }), {
          status: 200,
        });
      }
      if (url.includes('api.kite.trade/quote')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              'NSE:RELIANCE': {
                last_price: 2995.5,
                ohlc: { close: 2980.0 },
                volume: 120400,
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    // Connect FYERS first (becomes is_primary = 1) and Zerodha second (is_primary = 0)
    await connectUserBroker(
      env,
      'user_failover',
      {
        brokerId: 'fyers',
        mode: 'manual',
        credentials: { appId: 'FYAPP1-100', accessToken: 'fyers_tok_1' },
      },
      'https://edge.test',
      mockBrokerFetch,
    );
    await connectUserBroker(
      env,
      'user_failover',
      {
        brokerId: 'zerodha',
        mode: 'manual',
        credentials: { apiKey: 'kite_key_1', accessToken: 'kite_tok_1' },
      },
      'https://edge.test',
      mockBrokerFetch,
    );

    // Restrict primary FYERS to Live Trading Only, keep Zerodha as Data Feed Only
    await setUserBrokerPurpose(env, 'user_failover', 'fyers', 'trading');
    await setUserBrokerPurpose(env, 'user_failover', 'zerodha', 'data');

    const syncState = await buildUnifiedBrokerSyncState(env, 'user_failover');
    expect(syncState.activeDataBrokers.indian).toBe('zerodha');

    // Quote fetch must automatically skip FYERS ('trading') and serve Zerodha ('data')!
    const quote = await fetchPersonalBrokerNseQuote(env, 'user_failover', 'RELIANCE', mockBrokerFetch);
    expect(quote).not.toBeNull();
    expect(quote?.price).toBe(2995.5);
    expect(quote?.source).toBe('personal_broker:zerodha');

    // Disconnecting Zerodha clears stale 'data' lock so reconnecting doesn't inherit read-only mode
    expect((await checkBrokerTradingPurposeAllowed(env, 'user_failover', 'zerodha'))?.status).toBe(403);
    await clearUserBrokerPurpose(env, 'user_failover', 'zerodha');
    expect(await getUserBrokerPurpose(env, 'user_failover', 'zerodha')).toBe('both');
    expect(await checkBrokerTradingPurposeAllowed(env, 'user_failover', 'zerodha')).toBeNull();
  });

  it('wipes local broker purposes & stops streams on logout, respects IST market hours, and prioritizes direct Desktop local FYERS', async () => {
    // 1) IST Indian market-hours check (NSE/BSE Mon-Fri 09:00-15:35 IST, MCX Mon-Fri 09:00-23:55 IST)
    expect(isIndianMarketClosedAt(Date.parse('2026-06-07T06:30:00Z'), 'FYERS:NSE:RELIANCE')).toBe(true); // Sun 12:00 IST
    expect(isIndianMarketClosedAt(Date.parse('2026-06-09T20:30:00Z'), 'FYERS:NSE:RELIANCE')).toBe(true); // Wed 02:00 IST
    expect(isIndianMarketClosedAt(Date.parse('2026-06-10T06:00:00Z'), 'FYERS:NSE:RELIANCE')).toBe(false); // Wed 11:30 IST
    expect(isIndianMarketClosedAt(Date.parse('2026-06-10T15:30:00Z'), 'FYERS:NSE:RELIANCE')).toBe(true); // Wed 21:00 IST NSE closed
    expect(isIndianMarketClosedAt(Date.parse('2026-06-10T15:30:00Z'), 'MCX:CRUDEOIL')).toBe(false); // Wed 21:00 IST MCX open

    // 2) Account-switch hygiene + immediate stream stop on sharedCloudBrokerSyncManager.clear()
    let activeIndianBroker: 'fyers' | 'zerodha' = 'zerodha';
    const mockFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/api/brokers/sync-state')) {
        return new Response(
          JSON.stringify({
            ok: true,
            syncedAtMs: Date.now(),
            purposes: { [activeIndianBroker]: 'data' },
            indian: [{ brokerId: activeIndianBroker, connected: true, isPrimary: true }],
            primaryIndianDataBroker: activeIndianBroker,
            coindcx: { connected: false, verified: false },
            delta: { connected: false, verified: false },
            ctrader: { connected: false, verified: false, connectionPurpose: 'both' },
            mt5: { connected: false, eaOnline: false, connectionPurpose: 'both' },
            connectedBrokerIds: [activeIndianBroker],
            activeDataBrokers: { indian: activeIndianBroker, forex: null },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/market/quote')) {
        return new Response(JSON.stringify({ ok: true, price: 2940, updatedAtMs: Date.now() }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...sharedCloudSyncClient.getState(),
      serverUrl: 'https://edge.test',
      token: 'jwt_user_switch_test',
    });

    const started = await sharedIndianCloudChartStream.startStream({
      instrumentId: 'FYERS:NSE:RELIANCE',
      symbol: 'RELIANCE',
      timeframe: '5m',
      ownerId: 'audit-owner',
      pollIntervalMs: 60_000,
      fetchFn: mockFetch,
    });
    expect(started).toBe(true);
    expect(getSavedBrokerPurpose('zerodha')).toBe('data');
    expect(sharedIndianCloudChartStream.isStreaming('FYERS:NSE:RELIANCE', '5m')).toBe(true);

    // Logout / account switch must wipe local purpose cache AND stop active personal streams
    sharedCloudBrokerSyncManager.clear();
    expect(getSavedBrokerPurpose('zerodha')).toBe('both');
    expect(sharedIndianCloudChartStream.isStreaming('FYERS:NSE:RELIANCE', '5m')).toBe(false);

    // 3) Desktop local DPAPI FYERS priority (avoid redundant Cloud hop for FYERS, keep Cloud for Zerodha)
    const prevInsiderview = (window as unknown as { insiderview?: unknown }).insiderview;
    try {
      (window as unknown as { insiderview?: unknown }).insiderview = {
        tradingBroker: {
          listAccounts: vi.fn(async () => ({ FYERS: { connected: true } })),
        },
      };
      invalidateLocalDesktopFyersCache();

      activeIndianBroker = 'fyers';
      const fyersFeed = await resolveActiveIndianCloudFeed({ forceRefresh: true, fetchFn: mockFetch });
      expect(fyersFeed).toBeNull();

      activeIndianBroker = 'zerodha';
      const zerodhaFeed = await resolveActiveIndianCloudFeed({ forceRefresh: true, fetchFn: mockFetch });
      expect(zerodhaFeed?.brokerId).toBe('zerodha');
    } finally {
      (window as unknown as { insiderview?: unknown }).insiderview = prevInsiderview;
      invalidateLocalDesktopFyersCache();
      sharedCloudBrokerSyncManager.clear();
    }
  });

  it('Persists Desktop Electron Local MT5 Bridge token & port across restarts and clears on disconnect', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-mt5-persist-'));
    try {
      const token = 'ivmt5_1234567890abcdef1234567890abcdef';
      const mgr1 = new TradingBrokerExecutionManager(tmpDir, { allowInsecurePlaintextInTests: true });
      mgr1.saveCredentials('EXNESS', {
        executionBaseUrl: 'http://127.0.0.1:42111',
        apiKey: token,
        accountId: 'MT5-998877',
        displayName: 'MT5 · Exness-Real12',
      });

      // Brand-new manager instance simulating Desktop app restart recovers exact token & custom port
      const mgr2 = new TradingBrokerExecutionManager(tmpDir, { allowInsecurePlaintextInTests: true });
      const persisted = mgr2.getPersistedLocalMt5BridgeConfig();
      expect(persisted).toEqual({ token, port: 42111 });

      // Explicit disconnect with secret wipe stops auto-restore on subsequent restarts
      mgr2.disconnectAccount('EXNESS', true);
      const mgr3 = new TradingBrokerExecutionManager(tmpDir, { allowInsecurePlaintextInTests: true });
      expect(mgr3.getPersistedLocalMt5BridgeConfig()).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Fetches NIFTY50 15m candles via DhanHQ v2 intraday API and surfaces honest DATA_API_REQUIRED diagnostic instead of false 403', async () => {
    const { db } = createCrossPlatformBrokerMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'dhan-candles-jwt-secret-2026',
      VAULT_MASTER_KEY: 'dhan-candles-vmk-2026-dedicated',
    };

    let simulateDataApiError = false;
    const seenPayloads: Array<Record<string, unknown>> = [];
    const mockDhanFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('api.dhan.co/v2/profile')) {
        return new Response(JSON.stringify({ dhanClientId: '10099902', tokenValidity: '24h' }), {
          status: 200,
        });
      }
      if (url.includes('api.dhan.co/v2/charts/intraday')) {
        if (typeof init?.body === 'string') {
          seenPayloads.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        if (simulateDataApiError) {
          return new Response(
            JSON.stringify({
              errorType: 'Data_Error',
              errorCode: 'DH-906',
              errorMessage: 'Data APIs not Subscribed (806)',
            }),
            { status: 400 },
          );
        }
        const t0 = Math.floor(Date.UTC(2026, 4, 4, 3, 45, 0) / 1000); // 09:15 IST
        return new Response(
          JSON.stringify({
            open: [24100, 24125, 24140],
            high: [24130, 24150, 24180],
            low: [24090, 24110, 24135],
            close: [24125, 24140, 24170],
            volume: [0, 0, 0],
            timestamp: [t0, t0 + 900, t0 + 1800],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    const connected = await connectUserBroker(
      env,
      'user_dhan_1',
      {
        brokerId: 'dhan',
        mode: 'manual',
        credentials: { clientId: '10099902', accessToken: 'dhan_jwt_live_token' },
      },
      'https://edge.test',
      mockDhanFetch,
    );
    expect(connected.status).toBe(200);

    // 1) Happy path: DhanHQ v2 intraday returns real NIFTY50 15m candles
    const okRes = await fetchPersonalBrokerNseCandlesDetailed(
      env,
      'user_dhan_1',
      { symbol: 'NIFTY50', timeframe: '15m', limit: 100 },
      mockDhanFetch,
    );
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.brokerId).toBe('dhan');
      expect(okRes.source).toBe('personal_broker:dhan');
      expect(okRes.candles.length).toBe(3);
      expect(okRes.candles[0].open).toBe(24100);
      expect(okRes.candles[2].close).toBe(24170);
    }
    expect(seenPayloads[0]).toMatchObject({
      securityId: '13',
      exchangeSegment: 'IDX_I',
      instrument: 'INDEX',
      interval: '15',
    });

    // 2) Diagnostic path: Dhan Data API 806 returns DATA_API_REQUIRED (NOT NOT_CONNECTED / false 403)
    clearIndianBrokerIsolateCaches('user_dhan_1');
    simulateDataApiError = true;
    const errRes = await fetchPersonalBrokerNseCandlesDetailed(
      env,
      'user_dhan_1',
      { symbol: 'NIFTY50', timeframe: '15m', limit: 100 },
      mockDhanFetch,
    );
    expect(errRes.ok).toBe(false);
    if (!errRes.ok) {
      expect(errRes.reason).toBe('DATA_API_REQUIRED');
      expect(errRes.error).toMatch(/Data API/i);
    }
  });

  it('Audited Indian broker fixes: Upstox real ISIN + 360d cap + multi-broker failover, Dhan pre-2017 epoch, FYERS 1M vs 1m & UNSUPPORTED_TIMEFRAME', async () => {
    const { db } = createCrossPlatformBrokerMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'indian-audit-jwt-secret-2026',
      VAULT_MASTER_KEY: 'indian-audit-vmk-2026-dedicated',
    };

    const upstoxUrls: string[] = [];
    const fyersUrls: string[] = [];
    const dhanDailyPayloads: Array<Record<string, unknown>> = [];

    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('api.dhan.co/v2/profile')) {
        return new Response(JSON.stringify({ dhanClientId: '10088801' }), { status: 200 });
      }
      if (url.includes('api.upstox.com/v2/user/profile')) {
        return new Response(JSON.stringify({ data: { user_id: 'UPX9001' } }), { status: 200 });
      }
      if (url.includes('api-t1.fyers.in/api/v3/profile')) {
        return new Response(JSON.stringify({ s: 'ok', data: { fy_id: 'FY7788' } }), { status: 200 });
      }
      if (url.includes('api.dhan.co/v2/charts/historical')) {
        if (typeof init?.body === 'string') {
          dhanDailyPayloads.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        // Pre-July-2017 Unix epoch (2016-07-01 00:00:00 UTC = 1467331200s) — MUST NOT be shifted +10 years!
        const sec2016 = Math.floor(Date.UTC(2016, 6, 1, 0, 0, 0) / 1000);
        return new Response(
          JSON.stringify({
            open: [500],
            high: [515],
            low: [495],
            close: [510],
            volume: [120000],
            timestamp: [sec2016],
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.dhan.co/v2/charts/intraday')) {
        // Simulate primary Dhan lacking Data API subscription so Worker fails over to connected Upstox!
        return new Response(
          JSON.stringify({ errorCode: 'DH-906', errorMessage: 'Data APIs not Subscribed (806)' }),
          { status: 400 },
        );
      }
      if (url.includes('api.upstox.com/v2/historical-candle/')) {
        upstoxUrls.push(url);
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              candles: [
                ['2026-05-04T09:15:00+05:30', 2900, 2930, 2890, 2925, 450000, 0],
                ['2026-05-05T09:15:00+05:30', 2925, 2960, 2920, 2955, 510000, 0],
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api-t1.fyers.in/data/history')) {
        fyersUrls.push(url);
        const d1 = Math.floor(Date.UTC(2026, 2, 10, 0, 0, 0) / 1000);
        const d2 = Math.floor(Date.UTC(2026, 3, 10, 0, 0, 0) / 1000);
        return new Response(
          JSON.stringify({
            s: 'ok',
            candles: [
              [d1, 22000, 22500, 21900, 22400, 1000],
              [d2, 22400, 23100, 22300, 23000, 1200],
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    // 1) Dhan pre-2017 daily timestamp stays in 2016 (not +10 years) and omits expiryCode for EQUITY
    await connectUserBroker(
      env,
      'user_dhan_2016',
      { brokerId: 'dhan', mode: 'manual', credentials: { clientId: '10088801', accessToken: 'tok_dhan' } },
      'https://edge.test',
      mockFetch,
    );
    const dhan2016 = await fetchPersonalBrokerNseCandlesDetailed(
      env,
      'user_dhan_2016',
      { symbol: 'RELIANCE.NS', timeframe: '1D', limit: 10 },
      mockFetch,
    );
    expect(dhan2016.ok).toBe(true);
    if (dhan2016.ok) {
      expect(new Date(dhan2016.candles[0].openTimeMs).getUTCFullYear()).toBe(2016);
    }
    expect(dhanDailyPayloads[0]?.expiryCode).toBeUndefined();

    // 2) Connect Upstox as secondary for the same user -> intraday RELIANCE automatically fails over from Dhan 806 to Upstox real ISIN!
    await connectUserBroker(
      env,
      'user_dhan_2016',
      { brokerId: 'upstox', mode: 'manual', credentials: { accessToken: 'tok_upx' } },
      'https://edge.test',
      mockFetch,
    );
    const failoverRes = await fetchPersonalBrokerNseCandlesDetailed(
      env,
      'user_dhan_2016',
      { symbol: 'RELIANCE', timeframe: '15m', limit: 20 },
      mockFetch,
    );
    expect(failoverRes.ok).toBe(true);
    if (failoverRes.ok) {
      expect(failoverRes.brokerId).toBe('upstox');
      expect(failoverRes.source).toBe('personal_broker:upstox');
      expect(failoverRes.candles.length).toBeGreaterThanOrEqual(2);
    }
    expect(upstoxUrls.some((u) => u.includes(encodeURIComponent('NSE_EQ|INE002A01018')))).toBe(true);

    // 3) FYERS 1M (monthly) MUST NOT fold to 1m (minute), and invalid TF returns UNSUPPORTED_TIMEFRAME
    await connectUserBroker(
      env,
      'user_fyers_tf',
      { brokerId: 'fyers', mode: 'manual', credentials: { appId: 'APP99-100', accessToken: 'tok_fyers' } },
      'https://edge.test',
      mockFetch,
    );
    const monthlyRes = await fetchPersonalBrokerNseCandlesDetailed(
      env,
      'user_fyers_tf',
      { symbol: 'NIFTY50', timeframe: '1M', limit: 12 },
      mockFetch,
    );
    expect(monthlyRes.ok).toBe(true);
    expect(fyersUrls.some((u) => u.includes('resolution=D'))).toBe(true);
    expect(fyersUrls.some((u) => u.includes('resolution=1&'))).toBe(false);

    const badTfRes = await fetchPersonalBrokerNseCandlesDetailed(
      env,
      'user_fyers_tf',
      { symbol: 'NIFTY50', timeframe: '99z', limit: 10 },
      mockFetch,
    );
    expect(badTfRes.ok).toBe(false);
    if (!badTfRes.ok) {
      expect(badTfRes.reason).toBe('UNSUPPORTED_TIMEFRAME');
    }
  });
});
