import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BrokerRequestQueueManager,
  type BrokerThrottleState,
} from '../services/brokerRequestQueue';
import {
  loadCachedWebCandles,
  loadCachedWebSeriesWithMeta,
  makeSeriesCacheKey,
  markWebSeriesExhaustedBefore,
  planPanLeftFetchFromCache,
  purgeAllCachedWebCandles,
  purgeCachedWebCandlesByBroker,
  saveCachedWebCandles,
  setWebHistoryCacheUserId,
} from '../mobile/webHistoryCache';
import {
  ExnessDirectChartStreamManager,
  invalidateExnessDirectChartFeedCache,
} from '../services/exness/exnessDirectChartStream';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import { HistoricalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import {
  isQuoteOrLiveCandleSource,
  mergeCandlePreservingRange,
} from '../utils/candle-merge';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

function makeCandles(
  instrumentId: string,
  symbol: string,
  timeframe: CanonicalCandle['timeframe'],
  startMs: number,
  stepMs: number,
  count: number,
  source = 'exness_direct_api',
): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = startMs + i * stepMs;
    const base = 100 + i * 0.5;
    out.push({
      instrumentId,
      symbol,
      provider: instrumentId.startsWith('EXNESS') ? 'EXNESS_API' : 'BINANCE_SPOT',
      productType: instrumentId.startsWith('EXNESS') ? 'FOREX' : 'SPOT',
      timeframe,
      openTimeMs: t,
      open: base,
      high: base + 1,
      low: base - 1,
      close: base + 0.25,
      volume: 100 + i,
      isComplete: true,
      source,
      ingestedAt: new Date(t + stepMs).toISOString(),
    });
  }
  return out;
}

describe('4 Institutional Charting & Compliance Upgrades', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    setWebHistoryCacheUserId(null);
    await purgeAllCachedWebCandles();
    invalidateExnessDirectChartFeedCache();
  });

  describe('Upgrade 1 — Per-Broker Request Queue, Coalescing, AbortController & 429 Backoff', () => {
    it('coalesces identical in-flight dedupeKey calls and only aborts upstream when the LAST caller aborts', async () => {
      const queue = new BrokerRequestQueueManager({
        EXNESS: { capacity: 4, refillPerSec: 10, maxConcurrent: 2 },
      });

      let executeCalls = 0;
      let upstreamAborted = false;
      let resolveUpstream!: (val: string) => void;

      const execFn = (signal: AbortSignal) => {
        executeCalls += 1;
        signal.addEventListener('abort', () => {
          upstreamAborted = true;
        });
        return new Promise<string>((resolve) => {
          resolveUpstream = resolve;
        });
      };

      const ac1 = new AbortController();
      const ac2 = new AbortController();

      const p1 = queue.enqueue({
        broker: 'EXNESS',
        dedupeKey: 'EXNESS::USTEC::1h::latest',
        signal: ac1.signal,
        execute: execFn,
      });
      const p2 = queue.enqueue({
        broker: 'EXNESS',
        dedupeKey: 'EXNESS::USTEC::1h::latest',
        signal: ac2.signal,
        execute: execFn,
      });

      expect(executeCalls).toBe(1);

      // Aborting caller 1 rejects ONLY caller 1; upstream stays alive for caller 2!
      ac1.abort();
      await expect(p1).rejects.toThrow(/aborted/i);
      expect(upstreamAborted).toBe(false);

      resolveUpstream('fresh-candles');
      await expect(p2).resolves.toBe('fresh-candles');

      // Now test aborting the LAST caller immediately aborts upstream!
      let secondAborted = false;
      const ac3 = new AbortController();
      const p3 = queue.enqueue({
        broker: 'EXNESS',
        dedupeKey: 'EXNESS::XAUUSD::15m::latest',
        signal: ac3.signal,
        execute: (sig) =>
          new Promise<string>((_resolve, reject) => {
            sig.addEventListener('abort', () => {
              secondAborted = true;
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      });
      ac3.abort();
      await expect(p3).rejects.toThrow(/aborted/i);
      expect(secondAborted).toBe(true);
      queue.clearAll();
    });

    it('cancels queued stale requests on lane supersede and surfaces THROTTLED backoff on HTTP 429', async () => {
      const queue = new BrokerRequestQueueManager({
        EXNESS: { capacity: 1, refillPerSec: 1, maxConcurrent: 1 },
      });

      const throttleEvents: BrokerThrottleState[] = [];
      const unsub = queue.onThrottleChange((s) => throttleEvents.push(s));

      let resolveFirst!: (val: { ok: boolean; httpStatus: number }) => void;
      const pFirst = queue.enqueue({
        broker: 'EXNESS',
        laneKey: 'chart-primary',
        execute: () =>
          new Promise<{ ok: boolean; httpStatus: number }>((resolve) => {
            resolveFirst = resolve;
          }),
        inspectResult: (res) =>
          res.httpStatus === 429
            ? { isRateLimited: true, retryAfterSec: 1, reason: 'Exness 429 test' }
            : undefined,
      });

      // Queued behind active slot in same lane
      const pStale = queue.enqueue({
        broker: 'EXNESS',
        laneKey: 'chart-primary',
        dedupeKey: 'stale-5m',
        execute: async () => ({ ok: true, httpStatus: 200 }),
      });

      // Rapid TF switch supersedes the stale queued item immediately!
      const pLatest = queue.enqueue({
        broker: 'EXNESS',
        laneKey: 'chart-primary',
        dedupeKey: 'latest-1h',
        supersedeLane: true,
        execute: async () => ({ ok: true, httpStatus: 200 }),
      });

      await expect(pStale).rejects.toThrow(/superseded|aborted/i);

      // First call returns 429 -> triggers THROTTLED state
      resolveFirst({ ok: false, httpStatus: 429 });
      await pFirst;

      expect(throttleEvents.some((e) => e.broker === 'EXNESS' && e.throttled)).toBe(true);
      expect(queue.getThrottleState('EXNESS').throttled).toBe(true);

      // Clear queue cleanly (aborts pending pLatest)
      pLatest.catch(() => {});
      unsub();
      queue.clearAll();
    });
  });

  describe('Upgrade 2 — Scoped IndexedDB Cache (userId + brokerId) & Compliance Auto-Purge', () => {
    it('isolates cached candles per userId + brokerId and purges cleanly on broker disconnect & logout', async () => {
      const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
      const exnessBars = makeCandles('EXNESS:FOREX:USTEC', 'USTEC', '1h', baseMs, 3_600_000, 30);
      const binanceBars = makeCandles('BINANCE_SPOT:BTCUSDT', 'BTCUSDT', '1h', baseMs, 3_600_000, 30, 'binance');

      setWebHistoryCacheUserId('user_alpha');
      expect(makeSeriesCacheKey('EXNESS:FOREX:USTEC', '1h')).toBe(
        'u:user_alpha::b:EXNESS::EXNESS:FOREX:USTEC::1h',
      );
      await saveCachedWebCandles('EXNESS:FOREX:USTEC', '1h', exnessBars);
      await saveCachedWebCandles('BINANCE_SPOT:BTCUSDT', '1h', binanceBars);

      // Switching to a different user immediately isolates & clears the old user's RAM cache
      setWebHistoryCacheUserId('user_beta');
      expect(await loadCachedWebCandles('EXNESS:FOREX:USTEC', '1h')).toHaveLength(0);

      // Save for user_beta, then disconnect ONLY Exness -> Binance cache remains intact!
      await saveCachedWebCandles('EXNESS:FOREX:USTEC', '1h', exnessBars);
      await saveCachedWebCandles('BINANCE_SPOT:BTCUSDT', '1h', binanceBars);
      await purgeCachedWebCandlesByBroker('EXNESS');

      expect(await loadCachedWebCandles('EXNESS:FOREX:USTEC', '1h')).toHaveLength(0);
      expect((await loadCachedWebCandles('BINANCE_SPOT:BTCUSDT', '1h')).length).toBe(30);

      // CloudSync logout automatically wipes ALL remaining session candles!
      sharedCloudSyncClient.logout({ skipRemoteRevoke: true });
      expect(await loadCachedWebCandles('BINANCE_SPOT:BTCUSDT', '1h')).toHaveLength(0);
    });
  });

  describe('Upgrade 3 — Silent-Stall Watchdog & Targeted Gap-Only Live Re-Sync', () => {
    it('detects silent WebSocket stall (>45s silence) and transitions stream cleanly to STALLED', async () => {
      const mgr = new ExnessDirectChartStreamManager();
      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const unsub = mgr.onStreamEvent((e) => events.push({ type: e.type, payload: e.payload }));

      vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
        token: 'jwt-test-token',
        refreshToken: null,
        serverUrl: 'https://api.tradingiceberg.com',
        user: { id: 'u1', email: 'u1@test.com', displayName: 'Tester' },
        deviceId: 'dev1',
        autoSyncEnabled: true,
        syncing: false,
        lastSyncedAtMs: null,
        lastSyncError: null,
        lastPushCheckpoint: null,
        tombstones: {},
      });

      const mockFetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            ok: true,
            status: {
              connected: true,
              verified: true,
              connectionPurpose: 'both',
              accountId: '20000183519',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ) as unknown as typeof fetch;

      await mgr.startStream({
        instrumentId: 'EXNESS:CRYPTO:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '15m',
        fetchFn: mockFetch,
      });

      // 1) Dead socket (>45s with no pong and no ticks) triggers STALLED immediately
      const internal = mgr as unknown as {
        liveWs: { readyState: number; close: ReturnType<typeof vi.fn> };
        liveWsReady: boolean;
        lastWsPongAtMs: number;
        lastWsTickAtMs: number;
        activeStreams: Map<string, { useLiveWebSocket: boolean }>;
      };
      const fakeClose = vi.fn();
      internal.liveWs = { readyState: 1, close: fakeClose };
      internal.liveWsReady = true;
      const nowMs = Date.UTC(2026, 5, 3, 12, 0, 0);
      internal.lastWsPongAtMs = nowMs - 50_000;
      internal.lastWsTickAtMs = nowMs - 50_000;
      for (const entry of internal.activeStreams.values()) {
        entry.useLiveWebSocket = true;
      }

      const stalled = mgr.checkSilentStall(nowMs);
      expect(stalled).toBe(true);
      expect(fakeClose).toHaveBeenCalledTimes(1);
      expect(
        events.some(
          (e) =>
            e.type === 'stream_status_changed' &&
            e.payload.state === 'STALLED',
        ),
      ).toBe(true);

      // 2) Live Worker pong + 95s upstream tick silence on active 24/7 crypto still triggers STALLED (no false pong mask!)
      const fakeClose2 = vi.fn();
      internal.liveWs = { readyState: 1, close: fakeClose2 };
      internal.liveWsReady = true;
      internal.lastWsPongAtMs = nowMs - 5_000;
      internal.lastWsTickAtMs = nowMs - 95_000;
      expect(mgr.checkSilentStall(nowMs)).toBe(true);
      expect(fakeClose2).toHaveBeenCalledTimes(1);

      unsub();
      mgr.stopAll();
    });

    it('triggers targeted gap-only candles_reconciled fetch when a live tick jumps past missing bars', async () => {
      const mgr = new ExnessDirectChartStreamManager();
      const reconciledEvents: Array<Record<string, unknown>> = [];
      const unsub = mgr.onStreamEvent((e) => {
        if (e.type === 'candles_reconciled') {
          reconciledEvents.push(e.payload);
        }
      });

      vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
        token: 'jwt-test-token',
        refreshToken: null,
        serverUrl: 'https://api.tradingiceberg.com',
        user: { id: 'u1', email: 'u1@test.com', displayName: 'Tester' },
        deviceId: 'dev1',
        autoSyncEnabled: true,
        syncing: false,
        lastSyncedAtMs: null,
        lastSyncError: null,
        lastPushCheckpoint: null,
        tombstones: {},
      });

      const baseMs = Date.UTC(2026, 5, 3, 10, 0, 0); // Wednesday 10:00 UTC
      const gapBars = makeCandles('EXNESS:CRYPTO:BTCUSD', 'BTCUSD', '1m', baseMs, 60_000, 7);

      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/exness/status')) {
          return new Response(
            JSON.stringify({
              ok: true,
              status: {
                connected: true,
                verified: true,
                connectionPurpose: 'both',
                accountId: '20000183519',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/exness/candles')) {
          return new Response(
            JSON.stringify({
              ok: true,
              brokerSymbol: 'BTCUSDm',
              candles: gapBars.map((c) => ({
                openTimeMs: c.openTimeMs,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volume,
                isComplete: true,
              })),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      }) as unknown as typeof fetch;

      await mgr.startStream({
        instrumentId: 'EXNESS:CRYPTO:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '1m',
        seedCandle: gapBars[0],
        pollIntervalMs: 60_000,
        fetchFn: mockFetch,
      });

      // Live tick arrives 6 minutes later (5 missing 1m bars!) -> should trigger targeted gap-only resync
      mgr.ingestLiveTick('EXNESS:CRYPTO:BTCUSD', '1m', {
        price: 105.5,
        bid: 105.5,
        ask: 105.6,
        timestampMs: baseMs + 6 * 60_000 + 5_000,
      });

      await new Promise((r) => setTimeout(r, 40));

      expect(reconciledEvents.length).toBe(1);
      expect(reconciledEvents[0].gapResync).toBe(true);
      expect(Array.isArray(reconciledEvents[0].candles)).toBe(true);
      expect((reconciledEvents[0].candles as CanonicalCandle[]).length).toBe(7);

      unsub();
      mgr.stopAll();
    });
  });

  describe('Upgrade 4 — Gap-Aware Pan-Left Planner', () => {
    it('returns cache_hit for cached pages, narrowed fetch for partial prefix, and exhausted at floor', async () => {
      setWebHistoryCacheUserId('user_pan');
      const baseMs = Date.UTC(2026, 4, 1, 0, 0, 0);
      const bars = makeCandles('EXNESS:FOREX:USTEC', 'USTEC', '1h', baseMs, 3_600_000, 120);
      await saveCachedWebCandles('EXNESS:FOREX:USTEC', '1h', bars);

      const { candles, meta } = await loadCachedWebSeriesWithMeta('EXNESS:FOREX:USTEC', '1h');
      expect(meta?.userId).toBe('user_pan');
      expect(meta?.brokerId).toBe('EXNESS');
      expect(meta?.knownRanges.length).toBe(1);

      // 1. Full cached page before bar #100 -> instant cache_hit (0 network calls)
      const hitPlan = planPanLeftFetchFromCache(
        candles,
        meta,
        bars[100].openTimeMs,
        '1h',
        80,
      );
      expect(hitPlan.action).toBe('cache_hit');
      if (hitPlan.action === 'cache_hit') {
        expect(hitPlan.page.length).toBe(80);
        expect(hitPlan.hasMoreBefore).toBe(true);
      }

      // 2. Partial cached prefix (only 25 bars strictly before bar #25) -> narrows fetch to BEFORE bar #0!
      const partialPlan = planPanLeftFetchFromCache(
        candles,
        meta,
        bars[24].openTimeMs,
        '1h',
        100,
      );
      expect(partialPlan.action).toBe('fetch');
      if (partialPlan.action === 'fetch') {
        expect(partialPlan.cachedPrefix.length).toBe(25);
        expect(partialPlan.fetchEndMs).toBe(bars[0].openTimeMs - 1);
        expect(partialPlan.fetchLimit).toBe(75);
      }

      // 3. Mark earliest floor exhausted -> pan-left before bar #0 short-circuits with 'exhausted' (0 API calls!)
      await markWebSeriesExhaustedBefore('EXNESS:FOREX:USTEC', '1h');
      const reloaded = await loadCachedWebSeriesWithMeta('EXNESS:FOREX:USTEC', '1h');
      const exhaustedPlan = planPanLeftFetchFromCache(
        reloaded.candles,
        reloaded.meta,
        bars[0].openTimeMs - 1,
        '1h',
        100,
      );
      expect(exhaustedPlan.action).toBe('exhausted');
    });
  });

  describe('TradingView-Speed Upgrades — Multi-TF RAM Live Tick Sync & Hover Pre-Fetching', () => {
    it('syncs a single live quote tick into ALL cached timeframes of the symbol in RAM (0ms TF switch)', async () => {
      const hdm = new HistoricalDataManager();
      const baseHourMs = Date.UTC(2026, 5, 3, 12, 0, 0);
      const bars15m = makeCandles('EXNESS:FOREX:USTEC', 'USTEC', '15m', baseHourMs - 19 * 900_000, 900_000, 20);
      const bars1h = makeCandles('EXNESS:FOREX:USTEC', 'USTEC', '1h', baseHourMs - 19 * 3_600_000, 3_600_000, 20);
      const bars4h = makeCandles('EXNESS:FOREX:USTEC', 'USTEC', '4h', baseHourMs - 19 * 14_400_000, 14_400_000, 20);

      vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (req) => {
        const list =
          req.timeframe === '15m' ? bars15m : req.timeframe === '1h' ? bars1h : bars4h;
        return {
          instrumentId: req.instrumentId || 'EXNESS:FOREX:USTEC',
          symbol: req.symbol,
          timeframe: req.timeframe,
          count: list.length,
          candles: list,
          gaps: [],
          hasMoreBefore: true,
        };
      });

      await hdm.loadInitialWindow({ instrumentId: 'EXNESS:FOREX:USTEC', symbol: 'USTEC', timeframe: '15m', limit: 20 });
      await hdm.loadInitialWindow({ instrumentId: 'EXNESS:FOREX:USTEC', symbol: 'USTEC', timeframe: '1h', limit: 20 });
      await hdm.loadInitialWindow({ instrumentId: 'EXNESS:FOREX:USTEC', symbol: 'USTEC', timeframe: '4h', limit: 20 });

      // Single live tick arrives at 12:05 UTC with new high 125.75
      const updated = hdm.applyLiveQuoteTickToAllCachedTimeframes(
        'EXNESS:FOREX:USTEC',
        125.75,
        baseHourMs + 5 * 60_000,
      );
      expect(updated).toBe(3);

      for (const tf of ['15m', '1h', '4h'] as const) {
        const win = hdm.peekSeriesWindow('EXNESS:FOREX:USTEC', tf);
        expect(win).not.toBeNull();
        const tail = win!.candles[win!.candles.length - 1];
        expect(tail.close).toBe(125.75);
        expect(tail.high).toBeGreaterThanOrEqual(125.75);
      }

      // Contiguous tick right before the 15m boundary (12:14:55 UTC) keeps `lastLiveSyncAtMs` contiguous
      hdm.applyLiveQuoteTickToAllCachedTimeframes(
        'EXNESS:FOREX:USTEC',
        125.9,
        baseHourMs + 14 * 60_000 + 55_000,
      );

      // Tick rolls over cleanly into the next 15m bucket (12:15:02 UTC) -> appends new 15m bar tagged for
      // background broker OHLCV reconciliation while keeping 1h/4h updated!
      hdm.applyLiveQuoteTickToAllCachedTimeframes(
        'EXNESS:FOREX:USTEC',
        126.25,
        baseHourMs + 15 * 60_000 + 2_000,
      );
      const win15m = hdm.peekSeriesWindow('EXNESS:FOREX:USTEC', '15m')!;
      expect(win15m.candles.length).toBe(21);
      expect(win15m.candles[win15m.candles.length - 2].isComplete).toBe(true);
      expect(win15m.candles[win15m.candles.length - 1].open).toBe(126.25);
      expect(win15m.candles[win15m.candles.length - 1].source).toBe('exness_direct_api_live_rollup');
      expect(win15m.needsTailReconcile).toBe(true);
      expect(hdm.peekSeriesWindow('EXNESS:FOREX:USTEC', '1h')!.candles.at(-1)?.close).toBe(126.25);
    });

    it('refuses to fabricate a fake gap-down 15m candle across a multi-minute silence gap (07:25 -> 07:43) and reconciles cleanly', async () => {
      const hdm = new HistoricalDataManager();
      const bar0715Ms = Date.UTC(2026, 4, 1, 7, 15, 0);
      const bar0730Ms = bar0715Ms + 15 * 60_000;
      const initial15m = makeCandles(
        'EXNESS:CRYPTO:BTCUSD',
        'BTCUSD',
        '15m',
        bar0715Ms - 19 * 15 * 60_000,
        15 * 60_000,
        20,
      );
      initial15m[19] = {
        ...initial15m[19],
        openTimeMs: bar0715Ms,
        open: 46_910,
        high: 46_995,
        low: 46_910,
        close: 46_995,
        volume: 850,
        isComplete: false,
      };

      const authoritativeAfterGap: CanonicalCandle[] = [
        ...initial15m.slice(0, 19),
        {
          ...initial15m[19],
          openTimeMs: bar0715Ms,
          open: 46_910,
          high: 47_005,
          low: 46_905,
          close: 46_915,
          volume: 1_420,
          isComplete: true,
          source: 'exness_direct_api',
        },
        {
          ...initial15m[19],
          openTimeMs: bar0730Ms,
          open: 46_915,
          high: 46_920,
          low: 46_740,
          close: 46_805,
          volume: 1_680,
          isComplete: false,
          source: 'exness_direct_api',
        },
      ];

      let fetchCalls = 0;
      vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async () => {
        fetchCalls += 1;
        const list = fetchCalls === 1 ? initial15m : authoritativeAfterGap;
        return {
          instrumentId: 'EXNESS:CRYPTO:BTCUSD',
          symbol: 'BTCUSD',
          timeframe: '15m',
          count: list.length,
          candles: list,
          gaps: [],
          hasMoreBefore: true,
        };
      });

      await hdm.loadInitialWindow({
        instrumentId: 'EXNESS:CRYPTO:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '15m',
        limit: 20,
      });

      // Live tick at 07:25 updates forming 07:15 bar cleanly
      hdm.applyLiveQuoteTickToAllCachedTimeframes(
        'EXNESS:CRYPTO:BTCUSD',
        46_995,
        bar0715Ms + 10 * 60_000,
      );

      // 18-minute silence gap -> user returns at 07:43 when price is 46,800
      hdm.applyLiveQuoteTickToAllCachedTimeframes(
        'EXNESS:CRYPTO:BTCUSD',
        46_800,
        bar0730Ms + 13 * 60_000,
      );

      // MUST NOT lock incomplete 07:15 as complete or fabricate a fake 07:30 doji at 46,800!
      const beforeSwitch = hdm.peekSeriesWindow('EXNESS:CRYPTO:BTCUSD', '15m')!;
      expect(beforeSwitch.candles.length).toBe(20);
      expect(beforeSwitch.candles[19].isComplete).toBe(false);
      expect(beforeSwitch.hasUnfilledLiveGap).toBe(true);

      // Switching back to 15m MUST fetch authoritative broker OHLCV instead of serving stale RAM
      const healed = await hdm.loadInitialWindow({
        instrumentId: 'EXNESS:CRYPTO:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '15m',
        limit: 20,
      });
      expect(fetchCalls).toBe(2);
      expect(healed.candles.length).toBe(21);
      expect(healed.candles[19].close).toBe(46_915);
      expect(healed.candles[20].open).toBe(46_915);
      expect(healed.candles[20].low).toBe(46_740);
      expect(healed.candles[20].volume).toBe(1_680);
    });

    it('reconciles Exness 15m live stream immediately on a 1-bar rollover after an 18-minute silence gap', async () => {
      invalidateExnessDirectChartFeedCache();
      vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
        token: 'jwt-test-token',
        refreshToken: null,
        serverUrl: 'https://api.tradingiceberg.com',
        user: { id: 'u1', email: 'u1@test.com', displayName: 'Tester' },
        deviceId: 'dev1',
        autoSyncEnabled: true,
        syncing: false,
        lastSyncedAtMs: null,
        lastSyncError: null,
        lastPushCheckpoint: null,
        tombstones: {},
      });
      const mgr = new ExnessDirectChartStreamManager();
      const baseMs = Date.UTC(2026, 4, 1, 7, 15, 0);
      const nextMs = baseMs + 15 * 60_000;
      const seedBar = makeCandles('EXNESS:CRYPTO:BTCUSD', 'BTCUSD', '15m', baseMs, 15 * 60_000, 1)[0];
      seedBar.ingestedAt = new Date(baseMs + 10 * 60_000).toISOString(); // 07:25 UTC

      const reconciledEvents: Array<Record<string, unknown>> = [];
      const unsub = mgr.onStreamEvent((ev) => {
        if (ev.type === 'candles_reconciled') reconciledEvents.push(ev.payload);
      });

      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/exness/status')) {
          return new Response(
            JSON.stringify({
              ok: true,
              status: { connected: true, verified: true, accountId: 'acc_gap_15m', connectionPurpose: 'both' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/exness/candles')) {
          return new Response(
            JSON.stringify({
              ok: true,
              brokerSymbol: 'BTCUSDm',
              candles: [
                { openTimeMs: baseMs, open: 46_910, high: 47_005, low: 46_905, close: 46_915, volume: 1_420, isComplete: true },
                { openTimeMs: nextMs, open: 46_915, high: 46_920, low: 46_740, close: 46_805, volume: 1_680, isComplete: false },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      }) as unknown as typeof fetch;

      await mgr.startStream({
        instrumentId: 'EXNESS:CRYPTO:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '15m',
        seedCandle: seedBar,
        pollIntervalMs: 60_000,
        fetchFn: mockFetch,
      });

      // Single tick arrives at 07:43 UTC (18 min silence, only 1.0 * tfMs bar jump!) -> MUST reconcile!
      const forming = mgr.ingestLiveTick('EXNESS:CRYPTO:BTCUSD', '15m', {
        price: 46_800,
        bid: 46_800,
        ask: 46_805,
        timestampMs: nextMs + 13 * 60_000,
      });
      expect(forming?.source).toBe('exness_direct_api_live');

      await new Promise((r) => setTimeout(r, 40));

      expect(reconciledEvents.length).toBe(1);
      expect(reconciledEvents[0].gapResync).toBe(true);
      const recBars = reconciledEvents[0].candles as CanonicalCandle[];
      expect(recBars[0].close).toBe(46_915);
      expect(recBars[1].open).toBe(46_915);
      expect(recBars[1].volume).toBe(1_680);

      unsub();
      mgr.stopAll();
    });

    it('debounces hover prefetch and cancels cleanly if pointer leaves before debounce expires', async () => {
      const hdm = new HistoricalDataManager();
      const fetchSpy = vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '4h',
        count: 0,
        candles: [],
        gaps: [],
        hasMoreBefore: false,
      });

      // Quick mouseover + mouseleave (<50ms) -> zero network calls fired!
      hdm.prefetchSeriesOnHover({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '4h',
        delayMs: 40,
      });
      hdm.cancelHoverPrefetch();
      await new Promise((r) => setTimeout(r, 65));
      expect(fetchSpy).not.toHaveBeenCalled();

      // Sustained hover (>40ms) -> fires fast 200-bar low-priority prefetch!
      hdm.prefetchSeriesOnHover({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '4h',
        delayMs: 25,
        limit: 200,
      });
      await new Promise((r) => setTimeout(r, 65));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: 'XAUUSD',
          timeframe: '4h',
          limit: 200,
          priority: 'low',
          fast: true,
        }),
      );
      hdm.clearAll();
    });

    it('never deadlocks high-priority interactive clicks behind long 429 cooldowns or aborted hover prefetches', async () => {
      const queue = new BrokerRequestQueueManager({
        EXNESS: { capacity: 6, refillPerSec: 10, maxConcurrent: 3 },
      });

      // Simulate repeated 429s -> cooldown is strictly bounded (never 30s!)
      queue.markThrottled('EXNESS', 25, 'Repeated 429');
      queue.markThrottled('EXNESS', 25, 'Repeated 429');
      queue.markThrottled('EXNESS', 25, 'Repeated 429');
      const state = queue.getThrottleState('EXNESS');
      expect(state.throttled).toBe(true);
      expect(state.remainingMs).toBeLessThanOrEqual(5_000);

      // Enqueueing a high-priority click caps remaining cooldown wait to <= 1.6s!
      const pHigh = queue.enqueue({
        broker: 'EXNESS',
        priority: 'high',
        dedupeKey: 'EXNESS::UK100::4h::fast',
        execute: async () => 'loaded-fast',
      });
      expect(queue.getThrottleState('EXNESS').remainingMs).toBeLessThanOrEqual(1_700);
      queue.clearAll();
      await expect(pHigh).rejects.toThrow();

      // Verify canceling a low-priority hover prefetch does NOT abort a high-priority click load
      const hdm = new HistoricalDataManager();
      let highResolved = false;
      vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (req) => {
        if (req.priority === 'low') {
          return new Promise((_resolve, reject) => {
            req.signal?.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              reject(e);
            });
          });
        }
        highResolved = true;
        return {
          instrumentId: 'EXNESS:FOREX:UK100',
          symbol: 'UK100',
          timeframe: '4h',
          count: 1,
          candles: makeCandles('EXNESS:FOREX:UK100', 'UK100', '4h', Date.UTC(2026, 5, 3, 8, 0, 0), 14_400_000, 1),
          gaps: [],
          hasMoreBefore: true,
        };
      });

      hdm.prefetchSeriesOnHover({
        instrumentId: 'EXNESS:FOREX:UK100',
        symbol: 'UK100',
        timeframe: '4h',
        delayMs: 5,
        limit: 200,
      });
      await new Promise((r) => setTimeout(r, 20));
      const clickPromise = hdm.loadInitialWindow({
        instrumentId: 'EXNESS:FOREX:UK100',
        symbol: 'UK100',
        timeframe: '4h',
        limit: 200,
        fast: true,
      });
      hdm.cancelHoverPrefetch();
      const res = await clickPromise;
      expect(highResolved).toBe(true);
      expect(res.candles.length).toBe(1);
      hdm.clearAll();
    });

    it('serves Exness 12h in 0ms with ZERO network calls when 4h is already warm in RAM', async () => {
      const hdm = new HistoricalDataManager();
      const base4hMs = Date.UTC(2026, 5, 1, 0, 0, 0);
      const bars4h = makeCandles('EXNESS:FOREX:EURUSD', 'EURUSD', '4h', base4hMs, 14_400_000, 180);

      const fetchSpy = vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '4h',
        count: bars4h.length,
        candles: bars4h,
        gaps: [],
        hasMoreBefore: true,
      });

      // Step 1: Load 4h (1 network call)
      const res4h = await hdm.loadInitialWindow({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '4h',
        limit: 180,
      });
      expect(res4h.candles.length).toBe(180);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Step 2: Switch to 12h -> MUST derive cleanly from warm 4h in RAM with ZERO extra network calls!
      const res12h = await hdm.loadInitialWindow({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '12h',
        limit: 200,
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(res12h.fetchDurationMs).toBe(0);
      expect(res12h.candles.length).toBeGreaterThanOrEqual(55);
      expect(res12h.candles[0].timeframe).toBe('12h');
      hdm.clearAll();
    });

    it('cancelLane cancels ALL queued items in a lane without skipping indices during iteration', async () => {
      const queue = new BrokerRequestQueueManager({
        EXNESS: { capacity: 1, refillPerSec: 1, maxConcurrent: 1 },
      });

      let resolveBlocker!: (val: string) => void;
      const pBlock = queue.enqueue({
        broker: 'EXNESS',
        laneKey: 'other-lane',
        execute: () => new Promise<string>((r) => { resolveBlocker = r; }),
      });

      const pA = queue.enqueue({
        broker: 'EXNESS',
        laneKey: 'primary-chart',
        dedupeKey: 'q-a',
        execute: async () => 'a',
      });
      const pB = queue.enqueue({
        broker: 'EXNESS',
        laneKey: 'primary-chart',
        dedupeKey: 'q-b',
        execute: async () => 'b',
      });
      const pC = queue.enqueue({
        broker: 'EXNESS',
        laneKey: 'primary-chart',
        dedupeKey: 'q-c',
        execute: async () => 'c',
      });

      const cancelledCount = queue.cancelLane('primary-chart');
      expect(cancelledCount).toBe(3);
      await expect(pA).rejects.toThrow(/superseded|aborted/i);
      await expect(pB).rejects.toThrow(/superseded|aborted/i);
      await expect(pC).rejects.toThrow(/superseded|aborted/i);

      resolveBlocker('ok');
      await expect(pBlock).resolves.toBe('ok');
      queue.clearAll();
    });

    it('never blanks a user-clicked high-priority load when a delayed hover prefetch fires right after', async () => {
      const hdm = new HistoricalDataManager();
      const baseMs = Date.UTC(2026, 5, 3, 8, 0, 0);
      const bars = makeCandles('EXNESS:FOREX:EURUSD', 'EURUSD', '1h', baseMs, 3_600_000, 10);

      let resolveHigh!: (val: {
        instrumentId: string;
        symbol: string;
        timeframe: '1h';
        count: number;
        candles: CanonicalCandle[];
        gaps: [];
        hasMoreBefore: boolean;
      }) => void;

      vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (req) => {
        if (req.priority === 'low') {
          return {
            instrumentId: 'EXNESS:FOREX:EURUSD',
            symbol: 'EURUSD',
            timeframe: '1h',
            count: 0,
            candles: [],
            gaps: [],
            hasMoreBefore: false,
          };
        }
        return new Promise((resolve) => {
          resolveHigh = resolve;
        });
      });

      const highPromise = hdm.loadInitialWindow({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '1h',
        limit: 10,
      });

      // Low-priority prefetch fires while high-priority load is in flight -> MUST NOT supersede high load's sequence!
      const lowRes = await hdm.loadInitialWindow({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '1h',
        limit: 10,
        priority: 'low',
      });
      expect(lowRes.candles.length).toBe(0);

      resolveHigh({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '1h',
        count: bars.length,
        candles: bars,
        gaps: [],
        hasMoreBefore: true,
      });

      const highRes = await highPromise;
      expect(highRes.candles.length).toBe(10);
      expect(hdm.peekSeriesWindow('EXNESS:FOREX:EURUSD', '1h')?.candles.length).toBe(10);
      hdm.clearAll();
    });

    it('treats BINANCE_WS/COINDCX_WS as authoritative, preserves REST volume on live ticks, enforces CoW immutability, and keeps Broker Hub open on connect', async () => {
      // 1) Native exchange kline streams are authoritative (not quote-only)
      expect(isQuoteOrLiveCandleSource('BINANCE_WS')).toBe(false);
      expect(isQuoteOrLiveCandleSource('COINDCX_WS')).toBe(false);
      expect(isQuoteOrLiveCandleSource('exness_direct_api_live')).toBe(true);

      // 2) Branch 1: live quote tick with volume=1 must NEVER overwrite authoritative REST volume=500
      const baseMs = Date.UTC(2026, 5, 3, 10, 0, 0);
      const restBar: CanonicalCandle = {
        instrumentId: 'EXNESS:CRYPTO:BTCUSD',
        symbol: 'BTCUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '15m',
        openTimeMs: baseMs,
        open: 60_000,
        high: 60_100,
        low: 59_950,
        close: 60_050,
        volume: 500,
        isComplete: false,
        source: 'exness_direct_api',
        ingestedAt: new Date(baseMs + 5_000).toISOString(),
      };
      const liveTickBar: CanonicalCandle = {
        ...restBar,
        close: 60_080,
        high: 60_080,
        low: 60_080,
        volume: 1,
        source: 'exness_direct_api_live',
        ingestedAt: new Date(baseMs + 8_000).toISOString(),
      };
      const merged = mergeCandlePreservingRange(restBar, liveTickBar);
      expect(merged.volume).toBe(500);
      expect(merged.close).toBe(60_080);
      expect(merged.open).toBe(60_000);

      // 3) Copy-on-Write: exposed candles array from loadInitialWindow must NEVER be mutated in place by live ticks
      const hdm = new HistoricalDataManager();
      const bars = makeCandles('EXNESS:CRYPTO:BTCUSD', 'BTCUSD', '15m', baseMs, 900_000, 10);
      vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
        instrumentId: 'EXNESS:CRYPTO:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '15m',
        count: bars.length,
        candles: bars,
        gaps: [],
        hasMoreBefore: true,
      });
      const initial = await hdm.loadInitialWindow({
        instrumentId: 'EXNESS:CRYPTO:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '15m',
        limit: 10,
      });
      const exposedRef = initial.candles;
      const snapshotCloseBefore = exposedRef[exposedRef.length - 1].close;
      const lastOpen = exposedRef[exposedRef.length - 1].openTimeMs;
      hdm.applyLiveQuoteTickToAllCachedTimeframes('EXNESS:CRYPTO:BTCUSD', snapshotCloseBefore + 42, lastOpen + 10_000);
      expect(exposedRef[exposedRef.length - 1].close).toBe(snapshotCloseBefore);
      expect(hdm.peekSeriesWindow('EXNESS:CRYPTO:BTCUSD', '15m')?.candles).not.toBe(exposedRef);
      expect(hdm.peekSeriesWindow('EXNESS:CRYPTO:BTCUSD', '15m')?.candles.at(-1)?.close).toBe(snapshotCloseBefore + 42);
      hdm.clearAll();

      // 4) Non-toggling openBrokerConnectPanel keeps Broker Hub OPEN even when already open on 'connect'
      useAppStore.setState({ isPaperBottomPanelOpen: true, bottomTradingMode: 'connect' });
      useAppStore.getState().openBrokerConnectPanel();
      expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(true);
      expect(useAppStore.getState().bottomTradingMode).toBe('connect');
    });
  });
});
