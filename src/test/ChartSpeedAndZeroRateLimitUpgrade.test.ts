import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoricalDataManager } from '../services/historical-data-manager';
import {
  clearExnessDirectCaches,
  connectExnessDirectApi,
  fetchExnessDirectCandles,
} from '../../cloudflare/worker/src/exnessDirectApi';
import {
  clearBinanceByoCaches,
  connectBinanceByoApiKey,
  disconnectBinanceByoApiKey,
  fetchPersonalBinanceBulkTickers,
  fetchPersonalBinanceCandlesDetailed,
} from '../../cloudflare/worker/src/binanceByo';
import { sharedExnessDirectChartStream } from '../services/exness/exnessDirectChartStream';
import { mergeAndDedupeCandles } from '../mobile/webHistoryCache';
import { isCandleSeriesContinuous } from '../utils/timeframe';
import type { CanonicalCandle } from '../types/market';
import type { WorkerEnv } from '../../cloudflare/worker/src/types';

function makeBar(openTimeMs: number, timeframe: string, close = 100): CanonicalCandle {
  return {
    instrumentId: 'EXNESS:FOREX:BTCUSD',
    symbol: 'BTCUSD',
    provider: 'EXNESS_API',
    productType: 'FOREX',
    timeframe,
    openTimeMs,
    open: close - 1,
    high: close + 2,
    low: close - 2,
    close,
    volume: 120,
    isComplete: true,
    source: 'exness_direct_api',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

function createInMemoryBrokerDb() {
  const rows = new Map<string, Record<string, unknown>>();
  const db = {
    prepare(sql: string) {
      let bindings: unknown[] = [];
      return {
        bind(...args: unknown[]) {
          bindings = args;
          return this;
        },
        async run() {
          const upper = sql.trim().toUpperCase();
          if (upper.startsWith('INSERT INTO USER_BROKER_CONNECTIONS')) {
            const [userId, brokerId, verified, clientLabel, encryptedPayload, connectedAtMs, updatedAtMs] =
              bindings.length === 7
                ? bindings
                : [bindings[0], bindings[1], bindings[2], bindings[3], bindings[4], bindings[5], bindings[6]];
            rows.set(`${userId}::${brokerId}`, {
              user_id: userId,
              broker_id: brokerId,
              status: 'connected',
              verified: verified ?? 1,
              client_label: clientLabel ?? 'key',
              encrypted_payload: encryptedPayload,
              connected_at_ms: connectedAtMs ?? Date.now(),
              updated_at_ms: updatedAtMs ?? Date.now(),
            });
          } else if (upper.startsWith('DELETE FROM USER_BROKER_CONNECTIONS')) {
            const [userId, brokerId] = bindings;
            rows.delete(`${userId}::${brokerId}`);
          }
          return { success: true };
        },
        async first<T>() {
          const upper = sql.trim().toUpperCase();
          if (upper.includes('FROM USER_BROKER_CONNECTIONS')) {
            const [userId, brokerId] = bindings;
            return (rows.get(`${userId}::${brokerId}`) ?? null) as T | null;
          }
          return null;
        },
        async all<T>() {
          return { results: [] as T[] };
        },
      };
    },
    async batch() {
      return [];
    },
  };
  return { db, rows };
}

describe('All-3-Markets Chart Speed & Zero-Rate-Limit Upgrade', () => {
  beforeEach(() => {
    clearExnessDirectCaches();
    clearBinanceByoCaches();
  });

  afterEach(() => {
    sharedExnessDirectChartStream.stopAll();
    vi.restoreAllMocks();
  });

  it('suppresses half-empty derived SWR previews when minDerivedCandles is enforced while preserving 0ms exact RAM hits', () => {
    const hdm = new HistoricalDataManager();
    const nowHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    // 100 bars of 1h -> resamples to only ~25 bars of 4h (causes blank left screen if painted!)
    const bars1h: CanonicalCandle[] = Array.from({ length: 100 }, (_, i) =>
      makeBar(nowHour - (100 - i) * 3_600_000, '1h', 90_000 + i * 10),
    );

    const internalMap = (hdm as unknown as { seriesMap: Map<string, unknown> }).seriesMap;
    internalMap.set('EXNESS:FOREX:BTCUSD::1h', {
      key: 'EXNESS:FOREX:BTCUSD::1h',
      instrumentId: 'EXNESS:FOREX:BTCUSD',
      symbol: 'BTCUSD',
      timeframe: '1h',
      candles: bars1h,
      gaps: [],
      coverage: null,
      hasMoreBefore: true,
      hasMoreAfter: false,
      liveCandle: bars1h[bars1h.length - 1],
      isLoadingMore: false,
      lastError: null,
      lastAccessedAtMs: Date.now(),
    });

    // Legacy default (minDerivedCandles = 5) still works for direct API callers
    const legacy4h = hdm.peekSwrSeriesWindow('EXNESS:FOREX:BTCUSD', '4h');
    expect(legacy4h).not.toBeNull();
    expect(legacy4h!.candles.length).toBeGreaterThanOrEqual(20);
    expect(legacy4h!.candles.length).toBeLessThan(80);

    // Chart workspace guard (`minDerivedCandles: 80`) rejects thin 25-bar preview so zero half-empty jump occurs!
    const guarded4h = hdm.peekSwrSeriesWindow('EXNESS:FOREX:BTCUSD', '4h', { minDerivedCandles: 80 });
    expect(guarded4h).toBeNull();

    // Exact warm RAM window (`1h`) still paints in 0ms regardless of minDerivedCandles
    const exact1h = hdm.peekSwrSeriesWindow('EXNESS:FOREX:BTCUSD', '1h', { minDerivedCandles: 80 });
    expect(exact1h).not.toBeNull();
    expect(exact1h!.candles).toHaveLength(100);
  });

  it('requests single-shot 500-bar Exness fast page and serves warm slices from edge micro-cache with 0 extra upstream hops', async () => {
    const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pkcs8Buf = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));
    const seed = pkcs8Buf.slice(pkcs8Buf.length - 32);
    const jwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey;
    const pubNorm = String(jwk.x || '').replace(/-/g, '+').replace(/_/g, '/');
    const pubPad = pubNorm + '='.repeat((4 - (pubNorm.length % 4)) % 4);
    const pubBin = atob(pubPad);
    const pubBytes = new Uint8Array(pubBin.length);
    for (let i = 0; i < pubBin.length; i += 1) pubBytes[i] = pubBin.charCodeAt(i);
    const hexKey = Array.from(new Uint8Array([...seed, ...pubBytes]))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const { db } = createInMemoryBrokerDb();
    const env = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
      VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    } as unknown as WorkerEnv;

    const candleCountParams: string[] = [];
    let candleUpstreamCalls = 0;
    const baseMs = Date.now() - 500 * 3_600_000;

    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname.includes('/v1/trading/access-point')) {
        return new Response(JSON.stringify({ access_point: 'https://ap-eu.exness-api.com', account_id: '152706877' }), { status: 200 });
      }
      if (url.pathname.endsWith('/accounts/152706877/account')) {
        return new Response(
          JSON.stringify({
            account_id: '152706877',
            stream_id: 'Standard',
            account_name: 'Pro',
            account_type: 'Standard',
            is_demo: true,
            settings: {
              currency: 'USD',
              leverage: '200',
              trade_mode: 'enabled',
              account_status: 'active',
              execution_mode: 'market',
            },
          }),
          { status: 200 },
        );
      }
      if (url.pathname.includes('/instruments')) {
        return new Response(JSON.stringify({ instruments: ['BTCUSDm', 'US500m'] }), { status: 200 });
      }
      if (url.pathname.includes('/candles')) {
        candleUpstreamCalls += 1;
        candleCountParams.push(url.searchParams.get('count') || '');
        const bars = Array.from({ length: 420 }, (_, i) => ({
          time: new Date(baseMs + i * 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z'),
          open: 47000 + i,
          high: 47050 + i,
          low: 46950 + i,
          close: 47020 + i,
          volume: 50,
        }));
        return new Response(JSON.stringify({ candles: bars }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const conn = await connectExnessDirectApi(
      env,
      'u_speed_1',
      {
        accountId: '152706877',
        apiKey: 'exn-key-1234567890',
        privateKey: hexKey,
        discoveryBaseUrl: 'https://gw.exness-api.com',
        connectionPurpose: 'both',
      },
      mockFetch as unknown as typeof fetch,
    );
    expect(conn.status).toBe(200);

    // Cold fast first-page requests 500 bars in 1 single Exness AP hop!
    const first = await fetchExnessDirectCandles(
      env,
      'u_speed_1',
      { symbol: 'BTCUSD', timeframe: '1h', limit: 500, fast: true },
      mockFetch as unknown as typeof fetch,
    );
    expect(first.status).toBe(200);
    expect(first.body.candles).toHaveLength(420);
    expect(candleCountParams).toEqual(['-500']);
    expect(candleUpstreamCalls).toBe(1);

    // Repeat smaller slice (e.g. 200 bars) hits warm Worker micro-cache -> ZERO upstream Exness AP calls!
    const second = await fetchExnessDirectCandles(
      env,
      'u_speed_1',
      { symbol: 'BTCUSD', timeframe: '1h', limit: 200, fast: false },
      mockFetch as unknown as typeof fetch,
    );
    expect(second.status).toBe(200);
    expect(second.body.candles).toHaveLength(200);
    expect(candleUpstreamCalls).toBe(1);
  });

  it('caches Binance BYO Worker creds, candles, and bulk tickers per user and wipes cleanly on disconnect', async () => {
    const { db } = createInMemoryBrokerDb();
    const env = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
      VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    } as unknown as WorkerEnv;
    const validKey = 'A'.repeat(64);
    let klineCalls = 0;
    let bulkCalls = 0;
    const baseMs = Date.now() - 250 * 900_000;

    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname.includes('/historicalTrades')) {
        return new Response(JSON.stringify([{ id: 1, price: '95000' }]), { status: 200 });
      }
      if (url.pathname.includes('/klines')) {
        klineCalls += 1;
        const rows = Array.from({ length: 250 }, (_, i) => [
          baseMs + i * 900_000,
          '95000',
          '95100',
          '94900',
          '95050',
          '12.5',
          baseMs + (i + 1) * 900_000 - 1,
          '0',
          10,
          '6.2',
        ]);
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (url.pathname.includes('/ticker/24hr')) {
        bulkCalls += 1;
        return new Response(
          JSON.stringify([
            { symbol: 'BTCUSDT', lastPrice: '95050', bidPrice: '95049', askPrice: '95051', priceChangePercent: '1.25', volume: '500' },
          ]),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const conn = await connectBinanceByoApiKey(env, 'u_bin_cache', validKey, mockFetch as unknown as typeof fetch);
    expect(conn.status).toBe(200);

    const c1 = await fetchPersonalBinanceCandlesDetailed(
      env,
      'u_bin_cache',
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '15m', limit: 250 },
      mockFetch as unknown as typeof fetch,
    );
    expect(c1.ok).toBe(true);
    expect(klineCalls).toBe(1);

    // Second call (even with smaller limit) hits per-user Worker micro-cache -> 0 upstream Binance calls!
    const c2 = await fetchPersonalBinanceCandlesDetailed(
      env,
      'u_bin_cache',
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '15m', limit: 100 },
      mockFetch as unknown as typeof fetch,
    );
    expect(c2.ok).toBe(true);
    if (c2.ok) expect(c2.candles).toHaveLength(100);
    expect(klineCalls).toBe(1);

    // Bulk tickers reuse 10s per-user cache
    const b1 = await fetchPersonalBinanceBulkTickers(env, 'u_bin_cache', ['BTCUSDT'], mockFetch as unknown as typeof fetch);
    const b2 = await fetchPersonalBinanceBulkTickers(env, 'u_bin_cache', ['BTCUSDT'], mockFetch as unknown as typeof fetch);
    expect(b1.ok && b2.ok).toBe(true);
    expect(bulkCalls).toBe(1);

    // Disconnect wipes per-user caches immediately so post-disconnect fails closed
    await disconnectBinanceByoApiKey(env, 'u_bin_cache');
    const c3 = await fetchPersonalBinanceCandlesDetailed(
      env,
      'u_bin_cache',
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '15m', limit: 100 },
      mockFetch as unknown as typeof fetch,
    );
    expect(c3.ok).toBe(false);
    if (!c3.ok) expect(c3.reason).toBe('NOT_CONNECTED');
  });

  it('preserves full multi-day NSE & Forex history across overnight/weekend closes even for bare URL symbols like ?symbol=NIFTY or ?symbol=US500', () => {
    // Construct 5 consecutive NSE trading days of 1h candles (7 bars/day = 35 bars) with 18h overnight gaps
    const nseBars: CanonicalCandle[] = [];
    const tradingDaysUtc = [
      Date.UTC(2026, 11, 28), // Mon Dec 28
      Date.UTC(2026, 11, 29), // Tue Dec 29
      Date.UTC(2026, 11, 30), // Wed Dec 30
      Date.UTC(2026, 11, 31), // Thu Dec 31
      Date.UTC(2027, 0, 1),   // Fri Jan 1
    ];
    for (const dayBase of tradingDaysUtc) {
      for (let h = 0; h < 7; h += 1) {
        const ts = dayBase + (3 * 60 + 45 + h * 60) * 60_000; // 09:15..15:15 IST in UTC
        nseBars.push({
          instrumentId: 'NIFTY',
          symbol: 'NIFTY',
          provider: 'FYERS',
          productType: 'SPOT',
          timeframe: '1h',
          openTimeMs: ts,
          open: 25200 + h * 5,
          high: 25220 + h * 5,
          low: 25190 + h * 5,
          close: 25210 + h * 5,
          volume: 1000,
          isComplete: true,
          source: 'cloud_broker_fyers',
          ingestedAt: new Date(ts).toISOString(),
        });
      }
    }

    // Continuity check on bare 'NIFTY' must treat NSE overnight gaps as continuous (NEVER 24/7 crypto!)
    expect(isCandleSeriesContinuous(nseBars, '1h', 'NIFTY')).toBe(true);

    // Merging cached + incoming bars for bare 'NIFTY' must keep ALL 35 bars (never truncate to 7 bars!)
    const { merged } = mergeAndDedupeCandles(nseBars.slice(0, 28), nseBars.slice(21), 5_000, {
      timeframe: '1h',
      instrumentId: 'NIFTY',
    });
    expect(merged).toHaveLength(35);

    // Bare 'US500' across Fri -> Sun weekend close must also remain continuous
    const us500Fri = Date.UTC(2026, 11, 25, 21, 0, 0);
    const us500Sun = Date.UTC(2026, 11, 27, 23, 0, 0);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: us500Fri }, { openTimeMs: us500Sun }],
        '1h',
        'US500',
      ),
    ).toBe(true);
  });
});
