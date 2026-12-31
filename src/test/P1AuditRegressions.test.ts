import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractFootprintLevelsForWorker } from '../chart-engine/institutional-volume-bubbles';
import { subscribeMobileLiveCandle, type MobileSymbolEntry } from '../mobile/mobileMarketFeed';
import { setDesktopBrokerAuthSnapshot } from '../services/byoFeedPolicy';
import type { CanonicalCandle, FootprintCandle } from '../types/market';

function makeCandle(openTimeMs: number, isComplete: boolean): CanonicalCandle {
  return {
    instrumentId: 'BINANCE_SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs,
    open: 95000,
    high: 95100,
    low: 94950,
    close: 95050,
    volume: 120,
    isComplete,
    source: 'BINANCE_SPOT',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

function makeFootprint(candleOpenMs: number): FootprintCandle {
  return {
    instrumentId: 'BINANCE_SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    timeframe: '1m',
    candleOpenMs,
    tickSize: 1,
    captureStartMs: candleOpenMs,
    lastTradeMs: candleOpenMs + 55_000,
    totalBidVolume: 40,
    totalAskVolume: 80,
    totalUnclassifiedVolume: 0,
    candleDelta: 40,
    totalVolume: 120,
    tradeCount: 30,
    unclassifiedTradeCount: 0,
    provenance: 'LIVE_EXCHANGE_TRADE_STREAM',
    aggressorClassification: 'EXCHANGE_MAKER_FLAG',
    completenessStatus: 'COMPLETE',
    isComplete: true,
    hasMissingData: false,
    isEstimated: false,
    updatedAtMs: candleOpenMs + 55_000,
    levels: [
      {
        priceLevel: 95000,
        bidVolume: 40,
        askVolume: 80,
        unclassifiedVolume: 0,
        delta: 40,
        totalVolume: 120,
        tradeCount: 30,
        unclassifiedTradeCount: 0,
      },
    ],
  };
}

describe('P1 Audit Regressions — Replay Lookahead, Mobile Poll Backoff & Hidden-Tab Hygiene', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setDesktopBrokerAuthSnapshot({
      fyers: false,
      binance: false,
      coindcx: false,
      exnessGateway: false,
    });
  });

  it('P1-1: extractFootprintLevelsForWorker blocks completed future footprint leakage on forming Bar Replay candles', () => {
    const t1 = 1_735_560_000_000;
    const t2 = t1 + 60_000;
    const t3 = t2 + 60_000;

    const candles = [makeCandle(t1, true), makeCandle(t2, false)];
    const fpMap = new Map<number, FootprintCandle>([
      [t1, makeFootprint(t1)],
      [t2, makeFootprint(t2)],
      [t3, makeFootprint(t3)],
    ]);

    // Live mode includes both t1 and active forming bar t2 (never t3 which isn't in candles)
    const liveLevels = extractFootprintLevelsForWorker(candles, fpMap, false);
    expect(liveLevels?.map((b) => b.openTimeMs)).toEqual([t1, t2]);

    // Bar Replay mode MUST strip t2 (isComplete === false) so future completed footprint never leaks mid-bar!
    const replayLevels = extractFootprintLevelsForWorker(candles, fpMap, true);
    expect(replayLevels?.map((b) => b.openTimeMs)).toEqual([t1]);

    // Once t2 completes during replay, its footprint becomes eligible cleanly
    const replayCompleted = extractFootprintLevelsForWorker(
      [makeCandle(t1, true), makeCandle(t2, true)],
      fpMap,
      true,
    );
    expect(replayCompleted?.map((b) => b.openTimeMs)).toEqual([t1, t2]);
  });

  it('P1-2: Mobile quote poller backs off for 60s on HTTP 403 instead of hammering /api/market/quote every 750ms', async () => {
    vi.useFakeTimers();
    // Set Wednesday 14:00 UTC (Forex market open) & authorize Exness gateway so poller invokes /api/market/quote
    vi.setSystemTime(new Date('2026-12-30T14:00:00.000Z'));
    setDesktopBrokerAuthSnapshot({ exnessGateway: true });

    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, code: 'BYO_BROKER_REQUIRED' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const states: string[] = [];
    const entry: MobileSymbolEntry = {
      id: 'EXNESS:EURUSD',
      symbol: 'EURUSD',
      displayName: 'EUR/USD',
      provider: 'EXNESS_API',
      category: 'FOREX',
      productType: 'FOREX',
      pricePrecision: 5,
      pipSize: 0.0001,
    };

    const unsub = subscribeMobileLiveCandle(
      entry,
      '1m',
      'https://api.tradingiceberg.com',
      () => null,
      () => {},
      {
        authToken: 'test-jwt-token',
        onStateChange: (st) => states.push(st),
      },
    );

    try {
      // Flush initial poll
      await vi.advanceTimersByTimeAsync(100);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(states).toContain('RECONNECTING');

      // Advance 15 seconds (would have fired ~20 redundant 403 requests at 750ms before P1 fix!)
      await vi.advanceTimersByTimeAsync(15_000);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      unsub();
      globalThis.fetch = origFetch;
    }
  });
});
