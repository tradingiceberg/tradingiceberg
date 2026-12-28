import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BinanceRestAdapter,
  CoinDcxRestAdapter,
  ExnessRestAdapter,
  FyersRestAdapter,
  getTimeframeMs,
  type FeedFetchFn,
} from '../../electron/feeds';
import { StorageEngine } from '../../electron/storage';
import { isCandleSeriesContinuous } from '../utils/timeframe';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore transient cleanup locks
    }
  }
});

describe('Custom Timeframes End-to-End Across All Pure-TypeScript Providers & Storage', () => {
  it('computes accurate millisecond durations and series continuity for custom timeframes', () => {
    expect(getTimeframeMs('15s')).toBe(15_000);
    expect(getTimeframeMs('20m')).toBe(20 * 60_000);
    expect(getTimeframeMs('45m')).toBe(45 * 60_000);
    expect(getTimeframeMs('3h')).toBe(3 * 3_600_000);
    expect(getTimeframeMs('2D')).toBe(2 * 86_400_000);
    expect(getTimeframeMs('2W')).toBe(2 * 604_800_000);
    expect(getTimeframeMs('3M')).toBe(3 * 2_592_000_000);
    expect(getTimeframeMs('12M')).toBe(12 * 2_592_000_000);

    const qCandles = [
      { openTimeMs: Date.UTC(2026, 0, 1) },
      { openTimeMs: Date.UTC(2026, 3, 1) },
      { openTimeMs: Date.UTC(2026, 6, 1) },
    ];
    expect(isCandleSeriesContinuous(qCandles, '3M', 'BINANCE_SPOT:BTCUSDT')).toBe(true);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: Date.UTC(2025, 0, 1) }, { openTimeMs: Date.UTC(2026, 0, 1) }],
        '12M',
        'BINANCE_SPOT:BTCUSDT',
      ),
    ).toBe(true);
  });

  it('fetches and resamples custom timeframes (20m, 45m, 3h, 15s) on Binance Spot & Futures', async () => {
    const requestedIntervals: string[] = [];
    const baseMs = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 12 * 3_600_000;

    const makeBinanceKlines = (stepMs: number, count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const openMs = baseMs + idx * stepMs;
        const o = 95000 + idx;
        return [openMs, String(o), String(o + 25), String(o - 10), String(o + 15), '12.5', openMs + stepMs - 1, '1000', 50, '6.25'];
      });

    const mockFetch: FeedFetchFn = async (url) => {
      const u = new URL(url);
      const interval = u.searchParams.get('interval') ?? '';
      requestedIntervals.push(`${u.pathname}:${interval}`);
      if (interval === '5m') return jsonResponse(makeBinanceKlines(300_000, 48));
      if (interval === '15m') return jsonResponse(makeBinanceKlines(900_000, 36));
      if (interval === '1h') return jsonResponse(makeBinanceKlines(3_600_000, 24));
      if (interval === '1s') return jsonResponse(makeBinanceKlines(1_000, 60));
      return jsonResponse([]);
    };

    const adapter = new BinanceRestAdapter({
      fetchFn: mockFetch,
      enableFuturesMirrorFallback: false,
      getCredentials: () => ({ apiKey: 'test-bn-key', apiSecret: 'test-bn-secret' }),
    });

    const bars20m = await adapter.fetchCandles({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '20m',
      limit: 100,
    });
    expect(requestedIntervals.some((x) => x.endsWith(':5m'))).toBe(true);
    expect(bars20m.length).toBeGreaterThanOrEqual(8);
    expect(bars20m.every((c) => c.timeframe === '20m')).toBe(true);
    expect(bars20m[1].openTimeMs - bars20m[0].openTimeMs).toBe(20 * 60_000);

    const bars3h = await adapter.fetchCandles({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '3h',
      limit: 100,
    });
    expect(requestedIntervals.some((x) => x.includes('/fapi/v1/klines:1h'))).toBe(true);
    expect(bars3h.length).toBeGreaterThanOrEqual(6);
    expect(bars3h.every((c) => c.timeframe === '3h')).toBe(true);

    const bars15sFut = await adapter.fetchCandles({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15s',
      limit: 50,
    });
    expect(requestedIntervals.some((x) => x.includes('/api/v3/klines:1s'))).toBe(true);
    expect(bars15sFut.length).toBeGreaterThanOrEqual(3);
    expect(bars15sFut.every((c) => c.timeframe === '15s')).toBe(true);
  });

  it('fetches and resamples custom timeframes (20m, 3h, 12M) on CoinDCX Spot & Futures', async () => {
    const baseSec = Math.floor(Date.now() / 3_600_000) * 3600 - 24 * 3600;
    const mockFetch: FeedFetchFn = async (url) => {
      const u = new URL(url);
      if (u.pathname.includes('candlesticks')) {
        const res = u.searchParams.get('resolution');
        const stepSec = res === '5' ? 300 : res === '60' ? 3600 : 86400;
        const count = res === '1M' ? 24 : 36;
        const data = Array.from({ length: count }, (_, idx) => {
          const tsMs =
            res === '1M'
              ? Date.UTC(2025, idx, 1)
              : (baseSec + idx * stepSec) * 1000;
          return { time: tsMs, open: 100 + idx, high: 110 + idx, low: 95 + idx, close: 105 + idx, volume: 10 };
        });
        return jsonResponse({ s: 'ok', data });
      }
      if (u.pathname.includes('/market_data/candles')) {
        const interval = u.searchParams.get('interval');
        const stepMs = interval === '1h' ? 3_600_000 : 60_000;
        const rows = Array.from({ length: 60 }, (_, idx) => ({
          time: baseSec * 1000 + idx * stepMs,
          open: 100 + idx,
          high: 105 + idx,
          low: 98 + idx,
          close: 102 + idx,
          volume: 5,
        }));
        return jsonResponse(rows);
      }
      return jsonResponse([]);
    };

    const adapter = new CoinDcxRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({ apiKey: 'test-cdx-key', apiSecret: 'test-cdx-secret' }),
    });

    const spot20m = await adapter.fetchCandles({
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '20m',
      limit: 50,
    });
    expect(spot20m.length).toBeGreaterThanOrEqual(2);
    expect(spot20m.every((c) => c.timeframe === '20m')).toBe(true);
    expect(spot20m[1].openTimeMs - spot20m[0].openTimeMs).toBe(20 * 60_000);

    const fut3h = await adapter.fetchCandles({
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '3h',
      limit: 50,
    });
    expect(fut3h.length).toBeGreaterThanOrEqual(8);
    expect(fut3h[1].openTimeMs - fut3h[0].openTimeMs).toBe(3 * 3_600_000);

    const fut12M = await adapter.fetchCandles({
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '12M',
      limit: 12,
    });
    expect(fut12M.length).toBe(2);
    expect(fut12M[0].openTimeMs).toBe(Date.UTC(2025, 0, 1));
    expect(fut12M[1].openTimeMs).toBe(Date.UTC(2026, 0, 1));
  });

  it('enforces Strict BYO-Broker mode on ExnessRestAdapter (blocks public Dukascopy/Binance Vision, serves authenticated Custom REST Gateway)', async () => {
    const requestedUrls: string[] = [];
    const baseMs = Date.UTC(2026, 11, 8, 12, 0, 0);

    const mockFetch: FeedFetchFn = async (url) => {
      requestedUrls.push(String(url));
      const u = new URL(url);
      if (u.hostname === 'my-fx-gateway.test' && u.pathname.endsWith('/candles')) {
        const tf = u.searchParams.get('timeframe');
        const stepMs = tf === '3h' ? 3 * 3_600_000 : 20 * 60_000;
        const rows = Array.from({ length: 12 }, (_, idx) => ({
          openTimeMs: baseMs + idx * stepMs,
          open: 1.08 + idx * 0.0001,
          high: 1.085 + idx * 0.0001,
          low: 1.078 + idx * 0.0001,
          close: 1.082 + idx * 0.0001,
          volume: 100,
        }));
        return jsonResponse({ candles: rows });
      }
      return jsonResponse([]);
    };

    // Unauthenticated adapter fails closed with ZERO public scraper requests
    const unauthAdapter = new ExnessRestAdapter({ fetchFn: mockFetch, minPollIntervalMs: 0 });
    expect(
      await unauthAdapter.fetchCandles({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '20m',
        limit: 50,
      }),
    ).toEqual([]);
    expect(requestedUrls).toHaveLength(0);

    // Authenticated Custom REST Gateway serves custom timeframes cleanly
    const authAdapter = new ExnessRestAdapter({
      fetchFn: mockFetch,
      minPollIntervalMs: 0,
      getCredentials: () => ({
        restBaseUrl: 'https://my-fx-gateway.test',
        apiKey: 'gw_key',
        apiSecret: 'gw_secret',
      }),
    });
    const eurusd20m = await authAdapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '20m',
      limit: 50,
    });
    expect(eurusd20m).toHaveLength(12);
    expect(eurusd20m[1].openTimeMs - eurusd20m[0].openTimeMs).toBe(20 * 60_000);
    expect(requestedUrls.every((u) => u.startsWith('https://my-fx-gateway.test/'))).toBe(true);
  });

  it('supports custom 20m fallback and 12M IST yearly aggregation on FYERS & DuckDB 1m resampling', async () => {
    const nowSec = Math.floor(Date.now() / 3_600_000) * 3600;
    const fiveMinRows = Array.from({ length: 48 }, (_, idx) => {
      const ts = nowSec - (47 - idx) * 300;
      const base = 25800 + idx;
      return [ts, base, base + 5, base - 4, base + 2, 1000] as [number, number, number, number, number, number];
    });

    const mockFetch: FeedFetchFn = async (url) => {
      const u = new URL(url);
      const res = u.searchParams.get('resolution');
      if (res === '20') {
        return jsonResponse({ s: 'ok', candles: fiveMinRows.slice(-1) });
      }
      if (res === '5') {
        return jsonResponse({ s: 'ok', candles: fiveMinRows });
      }
      if (res === 'D') {
        return jsonResponse({
          s: 'ok',
          candles: [
            [Math.floor(Date.UTC(2025, 11, 30, 18, 30, 0) / 1000), 24000, 24200, 23900, 24150, 1000],
            [Math.floor(Date.UTC(2025, 11, 31, 18, 30, 0) / 1000), 24150, 25000, 24100, 24900, 2000],
          ],
        });
      }
      return jsonResponse({ s: 'no_data', candles: [] });
    };

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({ appId: 'TESTAPP-100', accessToken: 'TOK' }),
    });

    const fyers20m = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '20m',
      limit: 50,
    });
    expect(fyers20m.length).toBeGreaterThanOrEqual(8);
    expect(fyers20m[1].openTimeMs - fyers20m[0].openTimeMs).toBe(20 * 60_000);

    const fyers12M = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '12M',
      limit: 10,
    });
    expect(fyers12M).toHaveLength(2);
    expect(fyers12M[0].openTimeMs).toBe(Date.UTC(2025, 0, 1));
    expect(fyers12M[1].openTimeMs).toBe(Date.UTC(2026, 0, 1));

    // Verify DuckDB 1m vectorized resampling also works on custom timeframes like 20m
    const dir = makeTempDir('iv-custom-tf-duck-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();
    try {
      const startMs = Date.UTC(2026, 11, 8, 10, 0, 0);
      storage.ingestCandles(
        Array.from({ length: 40 }, (_, i) => ({
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '1m',
          openTimeMs: startMs + i * 60_000,
          open: 95000 + i,
          high: 95010 + i,
          low: 94990 + i,
          close: 95005 + i,
          volume: 2,
          isComplete: true,
          source: 'binance_rest',
          updatedAtMs: Date.now(),
        })),
      );
      const res = await storage.getCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '20m',
        limit: 50,
      });
      expect(res.source).toBe('duckdb_resampled');
      expect(res.candles).toHaveLength(2);
      expect(res.candles[1].openTimeMs - res.candles[0].openTimeMs).toBe(20 * 60_000);
      expect(res.candles[0].volume).toBe(40);

      // DuckDB must NOT modulus-resample non-intraday calendar/tick timeframes (1M, 100T) from 1m rows
      const monthlyRes = await storage.getCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1M',
        limit: 10,
      });
      expect(monthlyRes.candles).toHaveLength(0);
      const tickRes = await storage.getCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '100T',
        limit: 10,
      });
      expect(tickRes.candles).toHaveLength(0);
    } finally {
      await storage.stop();
    }
  });

  it('prevents negative endTime on Binance 12M multi-batch fetch and surfaces HTTP errors when all batches fail', async () => {
    const seenEndTimes: number[] = [];
    const mockFetch: FeedFetchFn = async (url) => {
      const u = new URL(url);
      const endTimeRaw = u.searchParams.get('endTime');
      if (endTimeRaw !== null) {
        seenEndTimes.push(Number(endTimeRaw));
      }
      // Return a single row at epoch 0 so next cursor would underflow if unguarded
      return jsonResponse([
        [0, '100', '110', '90', '105', '10', 86_399_999, '1000', 5],
      ]);
    };

    const adapter = new BinanceRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({ apiKey: 'test-bn-key', apiSecret: 'test-bn-secret' }),
    });
    const yearly = await adapter.fetchCandles({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '12M',
      limit: 5,
    });
    expect(yearly.length).toBeGreaterThanOrEqual(1);
    expect(seenEndTimes.every((t) => t > 0)).toBe(true);

    // Multi-batch error propagation (allows mirror fallback when primary host fails)
    const failingAdapter = new BinanceRestAdapter({
      fetchFn: async () => new Response('blocked', { status: 451 }),
      getCredentials: () => ({ apiKey: 'test-bn-key', apiSecret: 'test-bn-secret' }),
    });
    await expect(
      failingAdapter.fetchCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '20m',
        limit: 400,
      }),
    ).rejects.toThrow();
  });
});
