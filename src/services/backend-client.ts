import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../chart-engine/chart-settings';
import type { ChartDrawingObject } from '../chart-engine/drawing-tools';
import {
  alignForexMultiHourBucketOpenMs,
  getNominalTimeframeDurationSec,
  isCandleSeriesContinuous,
  isForexMarketClosedAt,
  isForexNyInstrument,
  isSecondsTimeframe,
  isTickTimeframe,
  parseTickCount,
  parseTimeframeInput,
} from '../utils/timeframe';
import { tickAggregator } from '../chart-engine/tick-aggregator';
import {
  buildOptionChartInstrumentId,
  extractPaperOptionDisplay,
  generateOptionCandles,
  getOptionStrikeIv,
  getOptionStrikeMeta,
  isIndianOptionSymbol,
  isIndianOptionUnderlying,
  isOptionSymbolLike,
  parseOptionContract,
  recordOptionContractMeta,
  recordOptionStrikeMeta,
  resolveOptionChartProvider,
} from './trading/OptionPricingEngine';
import type { InstrumentTickerSnapshot, OptionPositionMeta } from '../types/market';
import {
  isExnessDirectCandleSource,
  isMt5CandleSource,
  isQuoteOrLiveCandleSource,
  mergeCandlePreservingRange,
} from '../utils/candle-merge';
import {
  getCandidateFinerSourceTimeframes,
  resampleCanonicalCandlesLocally,
} from '../utils/local-candle-resampler';
import { DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_MODELS } from '../utils/geminiPolicy';
import { sharedCloudSyncClient } from './cloudSyncClient';
import {
  isCTraderEligibleInstrument,
  sharedCTraderChartStream,
  tryFetchCTraderCandlesForChart,
} from './ctrader/ctraderChartStream';
import {
  isMt5EligibleInstrument,
  resolveActiveMt5ChartFeed,
  sharedMt5ChartStream,
  tryFetchMt5CandlesForChart,
} from './mt5/mt5ChartStream';
import {
  isExnessDirectEligibleInstrument,
  resolveActiveExnessDirectChartFeed,
  sharedExnessDirectChartStream,
  tryFetchExnessDirectCandlesForChart,
} from './exness/exnessDirectChartStream';
import {
  getWebHistoryCacheUserId,
  loadCachedWebSeriesWithMeta,
  markWebSeriesExhaustedBefore,
  mergeAndDedupeCandles,
  mergeAndSaveCachedWebCandles,
  planPanLeftFetchFromCache,
  purgeAllCachedWebCandles,
  purgeCachedWebCandlesByBroker,
  resolveCacheBrokerId,
} from '../mobile/webHistoryCache';
import { sharedBrokerRequestQueue } from './brokerRequestQueue';
import {
  isIndianCloudEligibleInstrument,
  isIndianMarketClosedAt,
  resolveActiveIndianCloudFeed,
  sharedIndianCloudChartStream,
  tryFetchPersonalIndianCandlesForChart,
} from './indian/indianCloudChartStream';
import {
  fetchCloudFootprintArchive,
  fetchCloudWhaleArchive,
  mirrorFootprintToCloudArchive,
  mirrorWhalesToCloudArchive,
} from './cloudTickArchiveClient';
import {
  isSimulationModeActive,
  sharedSimulationFeedEngine,
} from './simulationFeedEngine';
import {
  getDesktopBrokerAuthSnapshot,
  isInstrumentAuthorizedForData,
} from './byoFeedPolicy';
import { tryFetchCloudBinanceCandlesForChart } from './binanceByoClient';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  persistUiSessionSnapshot,
  sanitizeChartTemplates,
  sanitizeIndicatorTemplates,
  sanitizeDrawingTemplates,
  sanitizeDrawingToolDefaults,
  sanitizeUserDrawings,
  sanitizeWorkspaceLayout,
  useAppStore,
} from '../store/useAppStore';
import type {
  AuthSessionResponse,
  BackendStatus,
  CandleCoverageMetadata,
  CanonicalCandle,
  ChartSettings,
  ChartSettingsTemplate,
  DataGap,
  FyersConfigPayload,
  FyersConfigView,
  FyersConnectionTestResult,
  ExnessConfigPayload,
  ExnessConfigView,
  ExnessConnectionTestResult,
  FootprintAvailability,
  FootprintLatestResponse,
  FootprintQueryResponse,
  Instrument,
  OptionChainSnapshot,
  OrderBookSnapshotView,
  OrderBookHistorySnapshot,
  Timeframe,
  TimeSalesResponse,
  UserWorkspacePreferences,
  WorkspaceLayoutSettings,
} from '../types/market';

/**
 * Frontend REST & IPC Client Service with Bounded In-Memory Tier-1 Cache.
 *
 * Security Boundary:
 * All requests traverse the narrowly scoped `window.insiderview` contextBridge API
 * so the permanent backend session token never enters the Chromium renderer process.
 */
export class BackendCommunicationClient {
  private readonly seriesCache = new Map<
    string,
    {
      candles: CanonicalCandle[];
      gaps: DataGap[];
      hasMoreBefore?: boolean;
      coverage?: CandleCoverageMetadata;
      requestedLimit?: number;
      cachedAtMs: number;
      hasLiveRollover?: boolean;
    }
  >();
  private readonly maxCachedSeries = 12;
  private readonly inFlightWorkspaceSaves = new Map<string, Promise<boolean>>();
  private readonly pendingWorkspaceSaves = new Map<
    string,
    {
      category: string;
      buildPayload: () => Record<string, unknown> | null;
      resolvers: Array<(ok: boolean) => void>;
    }
  >();
  private pendingDebounceCanceller: (() => void) | null = null;
  private workspaceSavedPayloadCache = new WeakMap<object, Map<string, string>>();
  private logicalRangeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingLogicalRange: {
    seriesKey: string;
    range: { from: number; to: number };
  } | null = null;

  public setPendingDebounceCanceller(canceller: (() => void) | null): void {
    this.pendingDebounceCanceller = canceller;
  }

  public scheduleSaveChartLogicalRange(
    seriesKey: string,
    range: { from: number; to: number },
  ): void {
    if (!Number.isFinite(range.from) || !Number.isFinite(range.to)) {
      return;
    }
    const cleanRange = {
      from: Number(range.from.toFixed(2)),
      to: Number(range.to.toFixed(2)),
    };
    this.pendingLogicalRange = {
      seriesKey,
      range: cleanRange,
    };
    useAppStore.getState().setChartVisibleLogicalRange(cleanRange, seriesKey);

    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
    }
    this.logicalRangeDebounceTimer = setTimeout(() => {
      this.logicalRangeDebounceTimer = null;
      void this.flushPendingLogicalRange();
    }, 1000);
  }

  public async flushPendingLogicalRange(): Promise<boolean> {
    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
      this.logicalRangeDebounceTimer = null;
    }
    if (!this.pendingLogicalRange) {
      return true;
    }
    this.pendingLogicalRange = null;
    return this.saveUserWorkspaceProfile({ skipIfUnchanged: true });
  }

  public cancelPendingLogicalRange(): void {
    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
      this.logicalRangeDebounceTimer = null;
    }
    this.pendingLogicalRange = null;
  }

  private async executeWorkspaceSaveCall(
    key: string,
    category: string,
    buildPayload: () => Record<string, unknown> | null,
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    const state = useAppStore.getState();
    const saveFn = window.insiderview?.workspace?.saveKey;
    if (
      !state.currentUser ||
      state.authState !== 'AUTHENTICATED' ||
      !saveFn
    ) {
      return false;
    }
    const payload = buildPayload();
    if (!payload) {
      return false;
    }
    let serialized: string | null = null;
    try {
      serialized = JSON.stringify(payload);
    } catch {
      serialized = null;
    }
    const cacheKey = `${state.currentUser.id}::${key}`;
    if (options.skipIfUnchanged && serialized !== null) {
      const fnCache = this.workspaceSavedPayloadCache.get(saveFn);
      if (fnCache?.get(cacheKey) === serialized) {
        return true;
      }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const latest = useAppStore.getState();
      if (!latest.currentUser || latest.authState !== 'AUTHENTICATED') {
        return false;
      }
      try {
        const resp = await saveFn({
          key,
          value: payload,
          category,
        });
        const ok = Boolean(resp?.ok !== false);
        if (ok && serialized !== null) {
          let fnCache = this.workspaceSavedPayloadCache.get(saveFn);
          if (!fnCache) {
            fnCache = new Map<string, string>();
            this.workspaceSavedPayloadCache.set(saveFn, fnCache);
          }
          fnCache.set(`${latest.currentUser.id}::${key}`, serialized);
        }
        return ok;
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 90));
        }
      }
    }
    return false;
  }

  private async saveWorkspaceKeySerialized(
    key: string,
    category: string,
    buildPayload: () => Record<string, unknown> | null,
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    const inFlight = this.inFlightWorkspaceSaves.get(key);
    if (inFlight) {
      return new Promise<boolean>((resolve) => {
        const existing = this.pendingWorkspaceSaves.get(key);
        if (existing) {
          existing.category = category;
          existing.buildPayload = buildPayload;
          existing.resolvers.push(resolve);
        } else {
          this.pendingWorkspaceSaves.set(key, {
            category,
            buildPayload,
            resolvers: [resolve],
          });
        }
      });
    }

    const runFlight = async (): Promise<boolean> => {
      let result = false;
      try {
        result = await this.executeWorkspaceSaveCall(key, category, buildPayload, options);
      } finally {
        const pending = this.pendingWorkspaceSaves.get(key);
        if (pending) {
          this.pendingWorkspaceSaves.delete(key);
          const followUp = this.executeWorkspaceSaveCall(
            key,
            pending.category,
            pending.buildPayload,
            options,
          )
            .then((nextOk) => {
              pending.resolvers.forEach((r) => r(nextOk));
              return nextOk;
            })
            .catch(() => {
              pending.resolvers.forEach((r) => r(false));
              return false;
            })
            .finally(() => {
              this.inFlightWorkspaceSaves.delete(key);
            });
          this.inFlightWorkspaceSaves.set(key, followUp);
        } else {
          this.inFlightWorkspaceSaves.delete(key);
        }
      }
      return result;
    };

    const task = runFlight();
    this.inFlightWorkspaceSaves.set(key, task);
    return task;
  }

  private getCacheKey(instrumentIdOrSymbol: string, timeframe: string): string {
    return `${instrumentIdOrSymbol.toUpperCase()}:${timeframe}`;
  }

  public invalidateCache(instrumentIdOrSymbol?: string): void {
    if (!instrumentIdOrSymbol) {
      this.seriesCache.clear();
      this.workspaceSavedPayloadCache = new WeakMap<object, Map<string, string>>();
      return;
    }
    const target = instrumentIdOrSymbol.toUpperCase();
    for (const key of this.seriesCache.keys()) {
      if (key.startsWith(`${target}:`) || key.includes(`:${target}:`)) {
        this.seriesCache.delete(key);
      }
    }
  }

  public invalidateBrokerCache(brokerIdOrFamily: string): void {
    const targetBroker = resolveCacheBrokerId(brokerIdOrFamily);
    for (const key of Array.from(this.seriesCache.keys())) {
      const instPart = key.split(':')[0] || key;
      if (resolveCacheBrokerId(instPart) === targetBroker || resolveCacheBrokerId(key) === targetBroker) {
        this.seriesCache.delete(key);
      }
    }
  }

  public async getHealthStatus(): Promise<BackendStatus> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.system.getStatus();
  }

  public async getDiagnostics(): Promise<Record<string, unknown>> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.system.getDiagnostics();
  }

  public async getHealthTelemetry(): Promise<import('../types/market').SystemHealthTelemetry | null> {
    if (!window.insiderview?.system?.getHealthTelemetry) {
      return null;
    }
    try {
      return await window.insiderview.system.getHealthTelemetry();
    } catch {
      return null;
    }
  }

  public async fetchInstruments(filter?: {
    category?: string;
    provider?: string;
    productType?: string;
    search?: string;
  }): Promise<{ count: number; instruments: Instrument[] }> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.instruments.list(filter);
  }

  public async refreshInstruments(): Promise<Record<string, unknown>> {
    if (!window.insiderview?.instruments?.refresh) {
      throw new Error('Electron contextBridge refresh is not available');
    }
    return window.insiderview.instruments.refresh();
  }

  public async getProviderStatus(): Promise<Record<string, unknown>> {
    if (!window.insiderview?.instruments?.providerStatus) {
      throw new Error('Electron contextBridge providerStatus is not available');
    }
    return window.insiderview.instruments.providerStatus();
  }

  public async cancelPendingCandleLoads(ownerId: string): Promise<void> {
    const cleanOwnerId = typeof ownerId === 'string' ? ownerId.trim() : '';
    if (!cleanOwnerId) return;
    try {
      await window.insiderview?.candles?.cancel?.(cleanOwnerId);
    } catch {
      // Ignore cancellation IPC errors during unmount/teardown
    }
  }

  public async fetchCandles(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    autoBackfill?: boolean;
    forceRefresh?: boolean;
    bypassCache?: boolean;
    staleWhileRevalidate?: boolean;
    priority?: 'high' | 'low';
    ownerId?: string;
    fast?: boolean;
    signal?: AbortSignal;
  }): Promise<{
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    count: number;
    candles: CanonicalCandle[];
    gaps: DataGap[];
    hasMoreBefore?: boolean;
    coverage?: CandleCoverageMetadata;
    error?: string;
    perf?: {
      path: 'SWR_CACHE' | 'CACHE_HIT' | 'COLD_NETWORK';
      cacheMs: number;
      reconcileMs: number;
      networkMs: number;
      totalMs: number;
    };
  }> {
    const isRangeQuery =
      params.startTimeMs !== undefined || params.endTimeMs !== undefined;
    const isChartSeriesQuery =
      !isRangeQuery && !params.bypassCache && (params.limit ?? 350) >= 50;
    const identityKey = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (isSimulationModeActive()) {
      // For Tick timeframes (1T..1000T) in Simulation Mode, seed tickAggregator so live trade ticks stay continuous!
      if (isTickTimeframe(params.timeframe)) {
        if (params.forceRefresh || params.bypassCache || tickAggregator.isSeriesStale(identityKey, params.timeframe, 30_000)) {
          tickAggregator.reset(identityKey, params.timeframe);
        }
        let tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
        if (tickCandles.length === 0) {
          const targetTicks = parseTickCount(params.timeframe) ?? 100;
          if (targetTicks <= 10) {
            const recentTrades = sharedSimulationFeedEngine.getTimeSales({
              instrumentId: params.instrumentId || identityKey,
              symbol: params.symbol,
              limit: 250,
            }).trades;
            if (recentTrades.length >= Math.max(15, targetTicks * 12)) {
              tickAggregator.seedFromTrades(
                identityKey,
                params.timeframe,
                recentTrades.map((tr) => ({
                  price: tr.price,
                  quantity: tr.quantity,
                  timestampMs: tr.timestampMs,
                  side: tr.aggressorSide === 'BUY' || tr.aggressorSide === 'SELL' ? tr.aggressorSide : 'UNKNOWN',
                })),
                { symbol: params.symbol, instrumentId: identityKey },
                { forceReset: true },
              );
              tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
            }
          }
          if (tickCandles.length === 0) {
            const base1m = sharedSimulationFeedEngine.getHistoricalCandles({
              instrumentId: params.instrumentId || identityKey,
              symbol: params.symbol,
              timeframe: '1m',
              limit: Math.max(240, params.limit ?? 240),
            }).candles;
            if (base1m.length > 0) {
              tickAggregator.seedFromCandles(
                identityKey,
                params.timeframe,
                base1m,
                { symbol: params.symbol, instrumentId: identityKey },
                { forceReset: true },
              );
              tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
            }
          }
        }
        return {
          instrumentId: identityKey,
          symbol: params.symbol.toUpperCase(),
          timeframe: params.timeframe,
          count: tickCandles.length,
          candles: tickCandles,
          gaps: [],
          hasMoreBefore: false,
          perf: { path: 'CACHE_HIT', cacheMs: 0, reconcileMs: 0, networkMs: 0, totalMs: 0 },
        };
      }
      const simRes = sharedSimulationFeedEngine.getHistoricalCandles({
        instrumentId: params.instrumentId || identityKey,
        symbol: params.symbol,
        timeframe: params.timeframe,
        limit: params.limit,
        startTimeMs: params.startTimeMs,
        endTimeMs: params.endTimeMs,
      });
      return {
        ...simRes,
        perf: {
          path: 'CACHE_HIT',
          cacheMs: 0,
          reconcileMs: 0,
          networkMs: 0,
          totalMs: 0,
        },
      };
    }
    const key = this.getCacheKey(identityKey, params.timeframe);
    if (isChartSeriesQuery && !isTickTimeframe(params.timeframe) && this.seriesCache.has(key)) {
      const entry = this.seriesCache.get(key)!;
      const tfSec = getNominalTimeframeDurationSec(params.timeframe) ?? 60;
      const tfMs = tfSec * 1000;
      const nowMs = Date.now();
      const latestCandleMs =
        entry.candles.length > 0
          ? entry.candles[entry.candles.length - 1].openTimeMs
          : 0;
      const isForex = identityKey.startsWith('EXNESS') || identityKey.includes('FOREX');
      const isIndianClosed =
        isIndianCloudEligibleInstrument(identityKey, params.symbol) &&
        isIndianMarketClosedAt(nowMs, identityKey);
      const maxFreshLagMs = isSecondsTimeframe(params.timeframe)
        ? Math.max(4_000, tfMs * 3)
        : 2 * tfMs + 60_000;
      const tailCandle =
        entry.candles.length > 0 ? entry.candles[entry.candles.length - 1] : null;
      const hasUnreconciledLiveTail =
        Boolean(entry.hasLiveRollover) ||
        Boolean(tailCandle && isQuoteOrLiveCandleSource(tailCandle.source));
      const isFresh =
        !hasUnreconciledLiveTail &&
        latestCandleMs > 0 &&
        (latestCandleMs >= nowMs - maxFreshLagMs ||
          isIndianClosed ||
          (isForex && isForexMarketClosedAt(nowMs, latestCandleMs, identityKey)));
      const isExnessDirectCached =
        entry.candles.length > 0 &&
        (isExnessDirectCandleSource(entry.candles[entry.candles.length - 1]?.source) ||
          isExnessDirectCandleSource(entry.candles[0]?.source));
      const isContinuous =
        isExnessDirectCached ||
        isCandleSeriesContinuous(
          entry.candles,
          params.timeframe,
          identityKey,
          entry.gaps,
        );

      const requestedLimit = params.limit ?? 350;
      const parsedTf = parseTimeframeInput(params.timeframe);
      const minExpectedBars =
        parsedTf?.unit === 'M'
          ? parsedTf.count >= 3
            ? 3
            : 8
          : parsedTf?.unit === 'W'
            ? 6
            : 10;
      const isTinyTruncatedFallback =
        entry.hasMoreBefore === true &&
        entry.candles.length < minExpectedBars &&
        requestedLimit >= Math.max(20, minExpectedBars * 2);
      const cachedLimitSatisfies =
        !isTinyTruncatedFallback &&
        typeof entry.requestedLimit === 'number' &&
        entry.requestedLimit >= requestedLimit;
      const hasSufficientDepth =
        entry.candles.length >= requestedLimit ||
        entry.hasMoreBefore === false ||
        cachedLimitSatisfies;
      if (isFresh && isContinuous && hasSufficientDepth) {
        // True LRU: refresh key position to most-recently-used on cache hit
        this.seriesCache.delete(key);
        this.seriesCache.set(key, entry);
        return {
          instrumentId: identityKey,
          symbol: params.symbol.toUpperCase(),
          timeframe: params.timeframe,
          count: entry.candles.length,
          candles: entry.candles,
          gaps: entry.gaps,
          hasMoreBefore: entry.hasMoreBefore,
          coverage: entry.coverage,
        };
      } else {
        // Evict stale or broken series from cache
        this.seriesCache.delete(key);
      }
    }

    if (isTickTimeframe(params.timeframe)) {
      const isStaleTickSeries =
        Boolean(params.forceRefresh || params.bypassCache) ||
        tickAggregator.isSeriesStale(identityKey, params.timeframe, 30_000);
      if (isStaleTickSeries) {
        tickAggregator.reset(identityKey, params.timeframe);
      }
      let tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
      if (tickCandles.length === 0) {
        const targetTicks = parseTickCount(params.timeframe) ?? 100;
        // For fine tick resolutions (1T, 10T), seed directly from real recent exchange trades first when available
        if (targetTicks <= 10 && window.insiderview?.timesales?.get) {
          try {
            const recentTradesResp = await window.insiderview.timesales.get({
              ...(params.instrumentId ? { instrumentId: params.instrumentId } : {}),
              symbol: params.symbol,
              limit: 1000,
              seedRecent: true,
            });
            const tradeRows = Array.isArray(recentTradesResp?.trades) ? recentTradesResp.trades : [];
            if (tradeRows.length >= Math.max(15, targetTicks * 12)) {
              tickAggregator.seedFromTrades(
                identityKey,
                params.timeframe,
                tradeRows.map((tr) => ({
                  price: tr.price,
                  quantity: tr.quantity,
                  timestampMs: tr.timestampMs || tr.receiveTimestampMs,
                  side:
                    tr.aggressorSide === 'BUY' || tr.aggressorSide === 'SELL'
                      ? tr.aggressorSide
                      : 'UNKNOWN',
                })),
                {
                  symbol: params.symbol,
                  instrumentId: identityKey,
                },
                { forceReset: true },
              );
              tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
            }
          } catch {
            // Fall through cleanly to 1m OHLC base seed
          }
        }

        if (tickCandles.length === 0 && isExnessDirectEligibleInstrument(identityKey, params.symbol)) {
          try {
            const exnBase = await tryFetchExnessDirectCandlesForChart({
              instrumentId: identityKey,
              symbol: params.symbol,
              timeframe: '1m',
              limit: Math.min(300, Math.max(150, params.limit ?? 300)),
              fast: true,
              signal: params.signal,
            });
            if (exnBase && exnBase.candles.length > 0) {
              tickAggregator.seedFromCandles(
                identityKey,
                params.timeframe,
                exnBase.candles,
                {
                  symbol: params.symbol,
                  instrumentId: identityKey,
                },
                { forceReset: true },
              );
              tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
            }
          } catch {
            // Fall through cleanly
          }
        }

        if (tickCandles.length === 0 && window.insiderview?.candles) {
          try {
            const baseResp = await window.insiderview.candles.get({
              ...(params.instrumentId ? { instrumentId: params.instrumentId } : {}),
              symbol: params.symbol,
              timeframe: '1m',
              limit: Math.max(500, params.limit ?? 500),
            });
            if (baseResp?.candles && baseResp.candles.length > 0) {
              tickAggregator.seedFromCandles(
                identityKey,
                params.timeframe,
                baseResp.candles,
                {
                  symbol: params.symbol,
                  instrumentId: identityKey,
                },
                { forceReset: true },
              );
              tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
            }
          } catch (err) {
            console.warn('[TickAggregator] Base seed fetch fallback:', err);
          }
        }
      }

      const tickResp = {
        instrumentId: identityKey,
        symbol: params.symbol.toUpperCase(),
        timeframe: params.timeframe,
        count: tickCandles.length,
        candles: tickCandles,
        gaps: [],
        hasMoreBefore: false,
      };
      return tickResp;
    }

    const isOptionContract = isOptionSymbolLike(params.symbol, identityKey);

    if (isOptionContract) {
      const optProvider = resolveOptionChartProvider(params.symbol, identityKey);
      const isIndianOpt = optProvider === 'FYERS';
      const isCoinDcxOpt = optProvider === 'COINDCX';
      if (!isInstrumentAuthorizedForData(identityKey, params.symbol, optProvider)) {
        return {
          instrumentId: identityKey,
          symbol: params.symbol.toUpperCase(),
          timeframe: params.timeframe,
          count: 0,
          candles: [],
          gaps: [],
          hasMoreBefore: false,
        };
      }

      // 1a. For Indian NSE/BSE options, try genuine FYERS historical OHLCV candles first when available
      if (isIndianOpt && window.insiderview?.candles) {
        try {
          const realOptResp = await window.insiderview.candles.get({
            instrumentId: identityKey.startsWith('FYERS:OPTIONS:') ? identityKey : undefined,
            symbol: params.symbol,
            timeframe: params.timeframe,
            limit: params.limit ?? 350,
            startTimeMs: params.startTimeMs,
            endTimeMs: params.endTimeMs,
            forceRefresh: params.forceRefresh,
          });
          if (realOptResp?.candles && realOptResp.candles.length >= 3) {
            if (!isRangeQuery && !params.bypassCache) {
              this.seriesCache.set(key, {
                candles: realOptResp.candles,
                gaps: realOptResp.gaps ?? [],
                hasMoreBefore: Boolean(realOptResp.hasMoreBefore),
                coverage: realOptResp.coverage,
                cachedAtMs: Date.now(),
              });
            }
            return realOptResp;
          }
        } catch (err) {
          console.warn('[OptionsCandles] FYERS option history fallback:', err);
        }
      }

      // 2. Derive analytical Black-Scholes option premium candles from real underlying bars
      //    (For CoinDCX crypto options, strictly prioritize CoinDCX Futures/Spot underlying candles!)
      const parsed = parseOptionContract(params.symbol);
      let underlyingCandles: any[] | undefined = undefined;

      if (window.insiderview?.candles) {
        try {
          const candidateTargets: Array<{ instrumentId?: string; symbol: string }> = isIndianOpt
            ? Array.from(
                new Set(
                  [
                    parsed.underlyingLookupSymbol,
                    parsed.underlying === 'NIFTY' ? 'NIFTY 50' : null,
                    parsed.underlying,
                  ].filter(Boolean) as string[],
                ),
              ).map((symbol) => ({ symbol }))
            : isCoinDcxOpt
              ? [
                  {
                    instrumentId: `COINDCX_FUTURES:B-${parsed.underlying}_USDT`,
                    symbol: `B-${parsed.underlying}_USDT`,
                  },
                  {
                    instrumentId: `COINDCX_SPOT:B-${parsed.underlying}_USDT`,
                    symbol: `B-${parsed.underlying}_USDT`,
                  },
                  { symbol: `${parsed.underlying}USDT` },
                  { symbol: parsed.underlying },
                ]
              : (
                  [
                    parsed.underlyingLookupSymbol,
                    parsed.underlying === 'XAUT' ? 'XAUUSDT' : null,
                    parsed.underlying === 'XAUT' ? 'XAUUSD' : null,
                    parsed.underlying === 'XAUT' ? 'XAUTUSDT' : null,
                    `${parsed.underlying}USDT`,
                    parsed.underlying,
                  ].filter(Boolean) as string[]
                ).map((symbol) => ({ symbol }));

          for (const target of candidateTargets) {
            const uResp = await window.insiderview.candles.get({
              ...(target.instrumentId ? { instrumentId: target.instrumentId } : {}),
              symbol: target.symbol,
              timeframe: params.timeframe,
              limit: params.limit ?? 350,
              startTimeMs: params.startTimeMs,
              endTimeMs: params.endTimeMs,
            });
            if (uResp?.candles && uResp.candles.length > 0) {
              underlyingCandles = uResp.candles;
              break;
            }
          }

          if (!underlyingCandles || underlyingCandles.length === 0) {
            const tfMsMap: Record<string, number> = {
              '2h': 7200000,
              '4h': 14400000,
              '6h': 21600000,
              '8h': 28800000,
              '12h': 43200000,
              '1d': 86400000,
              '1D': 86400000,
            };
            const targetMs = tfMsMap[params.timeframe];
            if (targetMs) {
              for (const target of candidateTargets) {
                const u1h = await window.insiderview.candles.get({
                  ...(target.instrumentId ? { instrumentId: target.instrumentId } : {}),
                  symbol: target.symbol,
                  timeframe: '1h',
                  limit: 1000,
                });
                if (u1h?.candles && u1h.candles.length > 0) {
                  const useFxNyMultiHour =
                    targetMs > 3_600_000 &&
                    targetMs < 86_400_000 &&
                    isForexNyInstrument(params.instrumentId || target.symbol);
                  const groups = new Map<number, any[]>();
                  for (const c of u1h.candles) {
                    const bucket = useFxNyMultiHour
                      ? alignForexMultiHourBucketOpenMs(c.openTimeMs, targetMs)
                      : Math.floor(c.openTimeMs / targetMs) * targetMs;
                    const arr = groups.get(bucket) || [];
                    arr.push(c);
                    groups.set(bucket, arr);
                  }
                  const agg = [];
                  for (const [openTimeMs, list] of groups.entries()) {
                    list.sort((a, b) => a.openTimeMs - b.openTimeMs);
                    let hi = -Infinity;
                    let lo = Infinity;
                    let volSum = 0;
                    for (let li = 0; li < list.length; li++) {
                      const item = list[li];
                      if (item.high > hi) hi = item.high;
                      if (item.low < lo) lo = item.low;
                      volSum += item.volume || 0;
                    }
                    agg.push({
                      openTimeMs,
                      open: list[0].open,
                      high: hi,
                      low: lo,
                      close: list[list.length - 1].close,
                      volume: volSum,
                    });
                  }
                  underlyingCandles = agg.sort((a, b) => a.openTimeMs - b.openTimeMs);
                  if (underlyingCandles.length > 0) break;
                }
              }
            }
          }
        } catch {
          // Fallback to deterministic continuous diffusion
        }
      }

      // Strict BYO Compliance: never synthesize fake option bars on a live chart when real underlying candles are missing
      if (!underlyingCandles || underlyingCandles.length === 0) {
        return {
          instrumentId: identityKey,
          symbol: params.symbol.toUpperCase(),
          timeframe: params.timeframe,
          count: 0,
          candles: [],
          gaps: [],
          hasMoreBefore: false,
        };
      }

      const snapshots = useAppStore.getState().tickerSnapshots;
      const symUpper = params.symbol.toUpperCase();
      const optSnap =
        snapshots[identityKey] ||
        snapshots[params.symbol] ||
        snapshots[symUpper] ||
        snapshots[`COINDCX:OPTIONS:${symUpper}`] ||
        snapshots[`OPTION:${symUpper}`];
      const cachedMeta = getOptionStrikeMeta(params.symbol);
      const baseLtp = optSnap?.lastPrice ?? cachedMeta?.ltp;
      const strikeIv = getOptionStrikeIv(params.symbol);

      const generatedOptionCandles = generateOptionCandles({
        symbol: params.symbol,
        timeframe: params.timeframe,
        limit: params.limit,
        basePrice: baseLtp,
        iv: strikeIv,
        underlyingCandles,
      });
      const optionCandles = isCoinDcxOpt
        ? generatedOptionCandles.map((c) => ({
            ...c,
            instrumentId: identityKey.startsWith('COINDCX:') ? identityKey : `COINDCX:OPTIONS:${symUpper}`,
            source: 'COINDCX_OPTION_DERIVED',
          }))
        : generatedOptionCandles;

      const optResp = {
        instrumentId: identityKey,
        symbol: symUpper,
        timeframe: params.timeframe,
        count: optionCandles.length,
        candles: optionCandles as any,
        gaps: [],
        hasMoreBefore: false,
      };

      if (!isRangeQuery && !params.bypassCache) {
        this.seriesCache.set(key, {
          candles: optResp.candles,
          gaps: optResp.gaps,
          hasMoreBefore: optResp.hasMoreBefore,
          cachedAtMs: Date.now(),
        });
      }
      return optResp;
    }

    // Personal Cloud-Synced Indian Broker Historical Candles (Zerodha/Dhan/Upstox/Angel/FYERS/etc. synced from any device)
    // Client-first speed: IndexedDB `<5ms` warm-cache + after-hours zero-network + tiny live delta top-up + gap-aware pan-left
    if (isIndianCloudEligibleInstrument(identityKey, params.symbol)) {
      try {
        const requestedIndLimit = params.limit ?? 350;
        const isSecondsSeries = isSecondsTimeframe(params.timeframe);
        const canUseBrowserIdb = typeof indexedDB !== 'undefined' && !isSecondsSeries;
        const cacheUserAtStart = getWebHistoryCacheUserId();

        const activeIndFeed = canUseBrowserIdb
          ? await resolveActiveIndianCloudFeed().catch(() => null)
          : null;

        // 1. Instant IndexedDB warm-cache hit + tiny delta top-up for instant NSE/MCX timeframe switching
        if (!isRangeQuery && !params.bypassCache && canUseBrowserIdb && activeIndFeed) {
          const { candles: cachedIdb, meta: cachedMeta } = await loadCachedWebSeriesWithMeta(
            identityKey,
            params.timeframe,
          ).catch(() => ({ candles: [] as CanonicalCandle[], meta: null }));
          const hasEnoughCachedBars =
            cachedIdb.length >= Math.min(requestedIndLimit, 150) ||
            Boolean(cachedMeta?.exhaustedBefore);
          if (cachedIdb.length >= 20 && hasEnoughCachedBars) {
            const nowMs = Date.now();
            const tfMs = Math.max(1_000, (getNominalTimeframeDurationSec(params.timeframe) ?? 60) * 1000);
            const lastCachedMs = cachedIdb[cachedIdb.length - 1].openTimeMs;
            const gapMs = Math.max(0, nowMs - lastCachedMs);
            const cacheAgeMs =
              cachedMeta?.updatedAtMs && cachedMeta.updatedAtMs > 0
                ? Math.max(0, nowMs - cachedMeta.updatedAtMs)
                : Number.POSITIVE_INFINITY;
            const marketClosedNow = isIndianMarketClosedAt(nowMs, identityKey);
            const maxWarmAgeMs = Math.min(25_000, Math.max(4_000, Math.floor(tfMs * 0.45)));
            if (cacheAgeMs <= maxWarmAgeMs || (marketClosedNow && cacheAgeMs <= 12 * 3_600_000)) {
              const idbResp = {
                instrumentId: identityKey,
                symbol: params.symbol.toUpperCase(),
                timeframe: params.timeframe,
                count: cachedIdb.length,
                candles: cachedIdb,
                gaps: [] as DataGap[],
                hasMoreBefore: !cachedMeta?.exhaustedBefore,
              };
              this.seriesCache.set(key, {
                candles: idbResp.candles,
                gaps: idbResp.gaps,
                hasMoreBefore: idbResp.hasMoreBefore,
                requestedLimit: Math.max(requestedIndLimit, cachedIdb.length),
                cachedAtMs: nowMs,
              });
              return idbResp;
            }
            // Live NSE/MCX recent gap (<= 120 bars): fetch ONLY the tiny delta and merge with full IndexedDB history!
            if (gapMs <= tfMs * 120) {
              const deltaLimit = Math.max(20, Math.min(180, Math.ceil(gapMs / tfMs) + 6));
              const deltaHistory = await tryFetchPersonalIndianCandlesForChart({
                instrumentId: identityKey,
                symbol: params.symbol,
                timeframe: params.timeframe,
                limit: deltaLimit,
                priority: params.priority,
                laneKey: params.ownerId,
                signal: params.signal,
              });
              if (deltaHistory && deltaHistory.candles.length > 0) {
                const { merged } = mergeAndDedupeCandles(cachedIdb, deltaHistory.candles, 5_000, {
                  timeframe: params.timeframe,
                  instrumentId: identityKey,
                });
                void mergeAndSaveCachedWebCandles(identityKey, params.timeframe, merged, {
                  expectedUserId: cacheUserAtStart,
                }).catch(() => {});
                const mergedResp = {
                  instrumentId: identityKey,
                  symbol: params.symbol.toUpperCase(),
                  timeframe: params.timeframe,
                  count: merged.length,
                  candles: merged,
                  gaps: [] as DataGap[],
                  hasMoreBefore: !cachedMeta?.exhaustedBefore,
                };
                this.seriesCache.set(key, {
                  candles: mergedResp.candles,
                  gaps: mergedResp.gaps,
                  hasMoreBefore: mergedResp.hasMoreBefore,
                  requestedLimit: Math.max(requestedIndLimit, merged.length),
                  cachedAtMs: Date.now(),
                });
                return mergedResp;
              }
            }
          }
        }

        let effectiveIndEndMs = params.endTimeMs;
        let effectiveIndLimit = requestedIndLimit;
        let panLeftIndPrefix: CanonicalCandle[] = [];

        // 2. Gap-Aware Pan-Left Check for Indian brokers before hitting FYERS/Dhan REST
        if (isRangeQuery && typeof params.endTimeMs === 'number' && params.endTimeMs > 0 && canUseBrowserIdb && activeIndFeed) {
          const { candles: cachedIdb, meta: cachedMeta } = await loadCachedWebSeriesWithMeta(
            identityKey,
            params.timeframe,
          ).catch(() => ({ candles: [] as CanonicalCandle[], meta: null }));
          const plan = planPanLeftFetchFromCache(
            cachedIdb,
            cachedMeta,
            Math.floor(params.endTimeMs),
            params.timeframe,
            requestedIndLimit,
          );
          if (plan.action === 'exhausted') {
            return {
              instrumentId: identityKey,
              symbol: params.symbol.toUpperCase(),
              timeframe: params.timeframe,
              count: 0,
              candles: [],
              gaps: [] as DataGap[],
              hasMoreBefore: false,
            };
          }
          if (plan.action === 'cache_hit') {
            return {
              instrumentId: identityKey,
              symbol: params.symbol.toUpperCase(),
              timeframe: params.timeframe,
              count: plan.page.length,
              candles: plan.page,
              gaps: [] as DataGap[],
              hasMoreBefore: plan.hasMoreBefore,
            };
          }
          effectiveIndEndMs = plan.fetchEndMs;
          effectiveIndLimit = plan.fetchLimit;
          panLeftIndPrefix = plan.cachedPrefix;
        }

        const indHistory = await tryFetchPersonalIndianCandlesForChart({
          instrumentId: identityKey,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: effectiveIndLimit,
          endTimeMs: effectiveIndEndMs,
          priority: params.priority,
          laneKey: params.ownerId,
          signal: params.signal,
        });
        const combinedIndCandles =
          indHistory && (indHistory.candles.length > 0 || panLeftIndPrefix.length > 0)
            ? panLeftIndPrefix.length > 0
              ? mergeAndDedupeCandles(indHistory.candles, panLeftIndPrefix, 5_000, {
                  timeframe: params.timeframe,
                  instrumentId: indHistory.candles[0]?.instrumentId || identityKey,
                }).merged
              : indHistory.candles
            : [];
        if (indHistory && combinedIndCandles.length > 0) {
          const indResp = {
            instrumentId: identityKey,
            symbol: params.symbol.toUpperCase(),
            timeframe: params.timeframe,
            count: combinedIndCandles.length,
            candles: combinedIndCandles,
            gaps: [] as DataGap[],
            hasMoreBefore:
              typeof indHistory.hasMoreBefore === 'boolean'
                ? indHistory.hasMoreBefore
                : combinedIndCandles.length >= Math.min(20, requestedIndLimit),
          };
          if (!isRangeQuery && !params.bypassCache) {
            this.seriesCache.set(key, {
              candles: indResp.candles,
              gaps: indResp.gaps,
              hasMoreBefore: indResp.hasMoreBefore,
              requestedLimit: requestedIndLimit,
              cachedAtMs: Date.now(),
            });
          }
          if (canUseBrowserIdb) {
            const exhaustedFlag = indHistory.hasMoreBefore === false && !indHistory.error;
            void mergeAndSaveCachedWebCandles(identityKey, params.timeframe, indResp.candles, {
              ...(exhaustedFlag ? { exhaustedBefore: true } : {}),
              expectedUserId: cacheUserAtStart,
            }).catch(() => {});
          }
          return indResp;
        }
        if (indHistory && indHistory.hasMoreBefore === false && !indHistory.error) {
          if (canUseBrowserIdb) {
            void markWebSeriesExhaustedBefore(identityKey, params.timeframe, params.endTimeMs);
          }
          return {
            instrumentId: identityKey,
            symbol: params.symbol.toUpperCase(),
            timeframe: params.timeframe,
            count: 0,
            candles: [],
            gaps: [] as DataGap[],
            hasMoreBefore: false,
          };
        }
        if (indHistory?.error) {
          return {
            instrumentId: identityKey,
            symbol: params.symbol.toUpperCase(),
            timeframe: params.timeframe,
            count: 0,
            candles: [],
            gaps: [] as DataGap[],
            hasMoreBefore: true,
            error: indHistory.error,
          };
        }
      } catch (err) {
        if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw err;
        }
        // Silent zero-downtime fallback to local FYERS / default Insiderview Cloud NSE feed
      }
    }

    // Personal Exness Direct Trader API Historical Candles (24/7 Cloud, no laptop/MT5 needed)
    if (isExnessDirectEligibleInstrument(identityKey, params.symbol)) {
      try {
        const requestedExnLimit = params.limit ?? 700;
        const isSecondsSeries = isSecondsTimeframe(params.timeframe);
        const canUseBrowserIdb = typeof indexedDB !== 'undefined' && !isSecondsSeries;
        const cacheUserAtStart = getWebHistoryCacheUserId();

        // Verify Exness Direct API is actively connected & authorized for data BEFORE serving warm IDB cache
        const activeExnFeed = canUseBrowserIdb
          ? await resolveActiveExnessDirectChartFeed().catch(() => null)
          : null;

        // Instant IndexedDB warm-cache hit + tiny delta top-up for ultra-fast timeframe switching
        if (!isRangeQuery && !params.bypassCache && canUseBrowserIdb && activeExnFeed) {
          const { candles: cachedIdb, meta: cachedMeta } = await loadCachedWebSeriesWithMeta(
            identityKey,
            params.timeframe,
          ).catch(() => ({ candles: [] as CanonicalCandle[], meta: null }));
          const isValidExnessIdb =
            cachedIdb.length >= 20 &&
            (isExnessDirectCandleSource(cachedIdb[cachedIdb.length - 1]?.source) ||
              isExnessDirectCandleSource(cachedIdb[0]?.source));
          const hasEnoughCachedBars =
            cachedIdb.length >= Math.min(requestedExnLimit, 150) ||
            Boolean(cachedMeta?.exhaustedBefore);
          if (isValidExnessIdb && hasEnoughCachedBars) {
            const nowMs = Date.now();
            const tfMs = Math.max(1_000, (getNominalTimeframeDurationSec(params.timeframe) ?? 60) * 1000);
            const lastCachedMs = cachedIdb[cachedIdb.length - 1].openTimeMs;
            const gapMs = Math.max(0, nowMs - lastCachedMs);
            const cacheAgeMs =
              cachedMeta?.updatedAtMs && cachedMeta.updatedAtMs > 0
                ? Math.max(0, nowMs - cachedMeta.updatedAtMs)
                : Number.POSITIVE_INFINITY;
            const marketClosedNow = isForexMarketClosedAt(nowMs, lastCachedMs, identityKey);
            const maxWarmAgeMs = Math.min(20_000, Math.max(4_000, Math.floor(tfMs * 0.5)));
            // Use `meta.updatedAtMs` (actual fetch recency) so 4h/1D/1M forming candles are NEVER served hours stale!
            if (cacheAgeMs <= maxWarmAgeMs || (marketClosedNow && cacheAgeMs <= 6 * 3_600_000)) {
              const idbResp = {
                instrumentId: identityKey,
                symbol: params.symbol.toUpperCase(),
                timeframe: params.timeframe,
                count: cachedIdb.length,
                candles: cachedIdb,
                gaps: [] as DataGap[],
                hasMoreBefore: !cachedMeta?.exhaustedBefore,
              };
              sharedExnessDirectChartStream.seedCurrentCandle(
                identityKey,
                params.timeframe,
                cachedIdb[cachedIdb.length - 1],
              );
              this.seriesCache.set(key, {
                candles: idbResp.candles,
                gaps: idbResp.gaps,
                hasMoreBefore: idbResp.hasMoreBefore,
                requestedLimit: Math.max(requestedExnLimit, cachedIdb.length),
                cachedAtMs: nowMs,
              });
              return idbResp;
            }
            // Recent gap (<= 120 bars): fetch ONLY the tiny delta (1 fast hop!) and merge with full cached history!
            if (gapMs <= tfMs * 120) {
              const deltaLimit = Math.max(15, Math.min(200, Math.ceil(gapMs / tfMs) + 6));
              const deltaHistory = await tryFetchExnessDirectCandlesForChart({
                instrumentId: identityKey,
                symbol: params.symbol,
                timeframe: params.timeframe,
                limit: deltaLimit,
                fast: true,
                priority: params.priority,
                laneKey: params.ownerId,
                signal: params.signal,
              });
              if (deltaHistory && deltaHistory.candles.length > 0) {
                const { merged } = mergeAndDedupeCandles(cachedIdb, deltaHistory.candles, 5_000, {
                  timeframe: params.timeframe,
                  instrumentId: identityKey,
                });
                void mergeAndSaveCachedWebCandles(identityKey, params.timeframe, merged, {
                  expectedUserId: cacheUserAtStart,
                });
                sharedExnessDirectChartStream.seedCurrentCandle(
                  identityKey,
                  params.timeframe,
                  merged[merged.length - 1],
                );
                const mergedResp = {
                  instrumentId: identityKey,
                  symbol: params.symbol.toUpperCase(),
                  timeframe: params.timeframe,
                  count: merged.length,
                  candles: merged,
                  gaps: [] as DataGap[],
                  hasMoreBefore: !cachedMeta?.exhaustedBefore,
                };
                this.seriesCache.set(key, {
                  candles: mergedResp.candles,
                  gaps: mergedResp.gaps,
                  hasMoreBefore: mergedResp.hasMoreBefore,
                  requestedLimit: Math.max(requestedExnLimit, merged.length),
                  cachedAtMs: Date.now(),
                });
                return mergedResp;
              }
            }
          }
        }

        let effectiveExnEndMs = params.endTimeMs;
        let effectiveExnFetchLimit = requestedExnLimit;
        let panLeftCachedPrefix: CanonicalCandle[] = [];

        // Gap-Aware Pan-Left Check: inspect IndexedDB coverage/gap metadata before hitting Exness REST
        if (isRangeQuery && typeof params.endTimeMs === 'number' && params.endTimeMs > 0 && canUseBrowserIdb && activeExnFeed) {
          const { candles: cachedIdb, meta: cachedMeta } = await loadCachedWebSeriesWithMeta(
            identityKey,
            params.timeframe,
          ).catch(() => ({ candles: [] as CanonicalCandle[], meta: null }));
          const plan = planPanLeftFetchFromCache(
            cachedIdb,
            cachedMeta,
            Math.floor(params.endTimeMs),
            params.timeframe,
            requestedExnLimit,
          );
          if (plan.action === 'exhausted') {
            return {
              instrumentId: identityKey,
              symbol: params.symbol.toUpperCase(),
              timeframe: params.timeframe,
              count: 0,
              candles: [],
              gaps: [] as DataGap[],
              hasMoreBefore: false,
            };
          }
          if (plan.action === 'cache_hit') {
            return {
              instrumentId: identityKey,
              symbol: params.symbol.toUpperCase(),
              timeframe: params.timeframe,
              count: plan.page.length,
              candles: plan.page,
              gaps: [] as DataGap[],
              hasMoreBefore: plan.hasMoreBefore,
            };
          }
          effectiveExnEndMs = plan.fetchEndMs;
          effectiveExnFetchLimit = plan.fetchLimit;
          panLeftCachedPrefix = plan.cachedPrefix;
        }

        const exnHistory = await tryFetchExnessDirectCandlesForChart({
          instrumentId: identityKey,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: effectiveExnFetchLimit,
          endTimeMs: effectiveExnEndMs,
          fast: params.fast,
          priority: params.priority,
          laneKey: params.ownerId,
          signal: params.signal,
        });
        const combinedExnCandles =
          exnHistory && (exnHistory.candles.length > 0 || panLeftCachedPrefix.length > 0)
            ? mergeAndDedupeCandles(exnHistory.candles, panLeftCachedPrefix, 5_000, {
                timeframe: params.timeframe,
                instrumentId: identityKey,
              }).merged
            : [];
        if (exnHistory && combinedExnCandles.length > 0) {
          const exnResp = {
            instrumentId: identityKey,
            symbol: params.symbol.toUpperCase(),
            timeframe: params.timeframe,
            count: combinedExnCandles.length,
            candles: combinedExnCandles,
            gaps: [] as DataGap[],
            hasMoreBefore:
              typeof exnHistory.hasMoreBefore === 'boolean'
                ? exnHistory.hasMoreBefore
                : combinedExnCandles.length > 0,
          };
          if (!isRangeQuery && !params.bypassCache) {
            sharedExnessDirectChartStream.seedCurrentCandle(
              identityKey,
              params.timeframe,
              exnResp.candles[exnResp.candles.length - 1],
            );
            this.seriesCache.set(key, {
              candles: exnResp.candles,
              gaps: exnResp.gaps,
              hasMoreBefore: exnResp.hasMoreBefore,
              requestedLimit: requestedExnLimit,
              cachedAtMs: Date.now(),
            });
          }
          if (canUseBrowserIdb) {
            const exhaustedFlag = exnHistory.hasMoreBefore === false && !exnHistory.error;
            void mergeAndSaveCachedWebCandles(identityKey, params.timeframe, exnResp.candles, {
              ...(exhaustedFlag ? { exhaustedBefore: true } : {}),
              expectedUserId: cacheUserAtStart,
            }).catch(() => {});
          }
          return exnResp;
        }
        // When Exness Direct API IS actively connected, return its authoritative status directly
        // instead of falling through to /api/market/candles (which would double-call Exness or lock pagination).
        if (exnHistory !== null) {
          if (canUseBrowserIdb && !exnHistory.error && exnHistory.hasMoreBefore === false) {
            void markWebSeriesExhaustedBefore(identityKey, params.timeframe, params.endTimeMs);
          }
          return {
            instrumentId: identityKey,
            symbol: params.symbol.toUpperCase(),
            timeframe: params.timeframe,
            count: 0,
            candles: [],
            gaps: [] as DataGap[],
            hasMoreBefore: exnHistory.error ? true : Boolean(exnHistory.hasMoreBefore),
            ...(exnHistory.error ? { error: exnHistory.error } : {}),
          };
        }
      } catch (err) {
        if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw err;
        }
        // Silent fallback to MT5 EA Bridge or cTrader
      }
    }

    // Personal MetaTrader 5 (MT5) EA Historical Candles (Local Bridge or Cloud Relay, when in Data/Both mode)
    // Client-first speed: session-scoped IndexedDB warm hit (<5ms) + tiny delta top-up + gap-aware pan-left + local base-TF resample
    if (isMt5EligibleInstrument(identityKey, params.symbol)) {
      try {
        const requestedMt5Limit = params.limit ?? 500;
        const isSecondsSeries = isSecondsTimeframe(params.timeframe);
        const canUseBrowserIdb = typeof indexedDB !== 'undefined' && !isSecondsSeries;
        const cacheUserAtStart = getWebHistoryCacheUserId();

        const activeMt5Feed = canUseBrowserIdb
          ? await resolveActiveMt5ChartFeed().catch(() => null)
          : null;

        // 1. Instant session-scoped IndexedDB warm-cache hit + tiny delta top-up
        if (!isRangeQuery && !params.bypassCache && canUseBrowserIdb && activeMt5Feed) {
          const { candles: cachedIdb, meta: cachedMeta } = await loadCachedWebSeriesWithMeta(
            identityKey,
            params.timeframe,
          ).catch(() => ({ candles: [] as CanonicalCandle[], meta: null }));
          const isValidMt5Idb =
            cachedIdb.length >= 20 &&
            (isMt5CandleSource(cachedIdb[cachedIdb.length - 1]?.source) ||
              isMt5CandleSource(cachedIdb[0]?.source));
          const hasEnoughCachedBars =
            cachedIdb.length >= Math.min(requestedMt5Limit, 150) ||
            Boolean(cachedMeta?.exhaustedBefore);

          if (isValidMt5Idb && hasEnoughCachedBars) {
            const nowMs = Date.now();
            const tfMs = Math.max(1_000, (getNominalTimeframeDurationSec(params.timeframe) ?? 60) * 1000);
            const lastCachedMs = cachedIdb[cachedIdb.length - 1].openTimeMs;
            const gapMs = Math.max(0, nowMs - lastCachedMs);
            const cacheAgeMs =
              cachedMeta?.updatedAtMs && cachedMeta.updatedAtMs > 0
                ? Math.max(0, nowMs - cachedMeta.updatedAtMs)
                : Number.POSITIVE_INFINITY;
            const marketClosedNow = isForexMarketClosedAt(nowMs, lastCachedMs, identityKey);
            const maxWarmAgeMs = Math.min(25_000, Math.max(5_000, Math.floor(tfMs * 0.5)));

            if (cacheAgeMs <= maxWarmAgeMs || (marketClosedNow && cacheAgeMs <= 6 * 3_600_000)) {
              const idbResp = {
                instrumentId: identityKey,
                symbol: params.symbol.toUpperCase(),
                timeframe: params.timeframe,
                count: cachedIdb.length,
                candles: cachedIdb,
                gaps: [] as DataGap[],
                hasMoreBefore: !cachedMeta?.exhaustedBefore,
              };
              sharedMt5ChartStream.seedCurrentCandle(
                identityKey,
                params.timeframe,
                cachedIdb[cachedIdb.length - 1],
              );
              this.seriesCache.set(key, {
                candles: idbResp.candles,
                gaps: idbResp.gaps,
                hasMoreBefore: idbResp.hasMoreBefore,
                requestedLimit: Math.max(requestedMt5Limit, cachedIdb.length),
                cachedAtMs: nowMs,
              });
              return idbResp;
            }

            // Recent gap (<= 120 bars): fetch ONLY the tiny delta from MT5 EA and merge into full cached history
            if (gapMs <= tfMs * 120) {
              const deltaLimit = Math.max(15, Math.min(200, Math.ceil(gapMs / tfMs) + 6));
              const deltaHistory = await tryFetchMt5CandlesForChart({
                instrumentId: identityKey,
                symbol: params.symbol,
                timeframe: params.timeframe,
                limit: deltaLimit,
                signal: params.signal,
              });
              if (deltaHistory && deltaHistory.candles.length > 0) {
                const { merged } = mergeAndDedupeCandles(cachedIdb, deltaHistory.candles, 5_000, {
                  timeframe: params.timeframe,
                  instrumentId: identityKey,
                });
                void mergeAndSaveCachedWebCandles(identityKey, params.timeframe, merged, {
                  expectedUserId: cacheUserAtStart,
                }).catch(() => {});
                sharedMt5ChartStream.seedCurrentCandle(
                  identityKey,
                  params.timeframe,
                  merged[merged.length - 1],
                );
                const mergedResp = {
                  instrumentId: identityKey,
                  symbol: params.symbol.toUpperCase(),
                  timeframe: params.timeframe,
                  count: merged.length,
                  candles: merged,
                  gaps: [] as DataGap[],
                  hasMoreBefore: !cachedMeta?.exhaustedBefore,
                };
                this.seriesCache.set(key, {
                  candles: mergedResp.candles,
                  gaps: mergedResp.gaps,
                  hasMoreBefore: mergedResp.hasMoreBefore,
                  requestedLimit: Math.max(requestedMt5Limit, merged.length),
                  cachedAtMs: Date.now(),
                });
                return mergedResp;
              }
            }
          } else if (params.fast) {
            // 1b. Fast-path local base-series resample from any warm finer MT5 TF in IndexedDB (<15ms, 0 network!)
            const finerTfs = getCandidateFinerSourceTimeframes(params.timeframe);
            for (const srcTf of finerTfs) {
              const { candles: baseCandles, meta: baseMeta } = await loadCachedWebSeriesWithMeta(
                identityKey,
                srcTf,
              ).catch(() => ({ candles: [] as CanonicalCandle[], meta: null }));
              if (
                baseCandles.length >= 60 &&
                (isMt5CandleSource(baseCandles[baseCandles.length - 1]?.source) ||
                  isMt5CandleSource(baseCandles[0]?.source))
              ) {
                const baseAgeMs =
                  baseMeta?.updatedAtMs && baseMeta.updatedAtMs > 0
                    ? Math.max(0, Date.now() - baseMeta.updatedAtMs)
                    : Number.POSITIVE_INFINITY;
                if (baseAgeMs <= 120_000) {
                  const resampled = resampleCanonicalCandlesLocally(
                    baseCandles,
                    params.timeframe,
                    identityKey,
                  );
                  if (resampled.length >= 20) {
                    return {
                      instrumentId: identityKey,
                      symbol: params.symbol.toUpperCase(),
                      timeframe: params.timeframe,
                      count: resampled.length,
                      candles: resampled,
                      gaps: [] as DataGap[],
                      hasMoreBefore: true,
                    };
                  }
                }
              }
            }
          }
        }

        let effectiveMt5EndMs = params.endTimeMs;
        let effectiveMt5FetchLimit = requestedMt5Limit;
        let panLeftMt5Prefix: CanonicalCandle[] = [];

        // 2. Gap-Aware Pan-Left Check: serve older cached pages from IndexedDB before hitting MT5 EA
        if (
          isRangeQuery &&
          typeof params.endTimeMs === 'number' &&
          params.endTimeMs > 0 &&
          canUseBrowserIdb &&
          activeMt5Feed
        ) {
          const { candles: cachedIdb, meta: cachedMeta } = await loadCachedWebSeriesWithMeta(
            identityKey,
            params.timeframe,
          ).catch(() => ({ candles: [] as CanonicalCandle[], meta: null }));
          const plan = planPanLeftFetchFromCache(
            cachedIdb,
            cachedMeta,
            Math.floor(params.endTimeMs),
            params.timeframe,
            requestedMt5Limit,
          );
          if (plan.action === 'exhausted') {
            return {
              instrumentId: identityKey,
              symbol: params.symbol.toUpperCase(),
              timeframe: params.timeframe,
              count: 0,
              candles: [],
              gaps: [] as DataGap[],
              hasMoreBefore: false,
            };
          }
          if (plan.action === 'cache_hit') {
            return {
              instrumentId: identityKey,
              symbol: params.symbol.toUpperCase(),
              timeframe: params.timeframe,
              count: plan.page.length,
              candles: plan.page,
              gaps: [] as DataGap[],
              hasMoreBefore: plan.hasMoreBefore,
            };
          }
          effectiveMt5EndMs = plan.fetchEndMs;
          effectiveMt5FetchLimit = plan.fetchLimit;
          panLeftMt5Prefix = plan.cachedPrefix;
        }

        const mt5History = await tryFetchMt5CandlesForChart({
          instrumentId: identityKey,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: effectiveMt5FetchLimit,
          endTimeMs: effectiveMt5EndMs,
          signal: params.signal,
        });
        const combinedMt5Candles =
          mt5History && (mt5History.candles.length > 0 || panLeftMt5Prefix.length > 0)
            ? mergeAndDedupeCandles(mt5History.candles, panLeftMt5Prefix, 5_000, {
                timeframe: params.timeframe,
                instrumentId: identityKey,
              }).merged
            : [];
        if (mt5History && combinedMt5Candles.length > 0) {
          const mt5HasMoreBefore = mt5History.candles.length >= Math.min(20, effectiveMt5FetchLimit);
          const mt5Resp = {
            instrumentId: identityKey,
            symbol: params.symbol.toUpperCase(),
            timeframe: params.timeframe,
            count: combinedMt5Candles.length,
            candles: combinedMt5Candles,
            gaps: [] as DataGap[],
            hasMoreBefore: mt5HasMoreBefore,
          };
          if (!isRangeQuery && !params.bypassCache) {
            sharedMt5ChartStream.seedCurrentCandle(
              identityKey,
              params.timeframe,
              mt5Resp.candles[mt5Resp.candles.length - 1],
            );
            this.seriesCache.set(key, {
              candles: mt5Resp.candles,
              gaps: mt5Resp.gaps,
              hasMoreBefore: mt5Resp.hasMoreBefore,
              requestedLimit: requestedMt5Limit,
              cachedAtMs: Date.now(),
            });
          }
          if (canUseBrowserIdb) {
            void mergeAndSaveCachedWebCandles(identityKey, params.timeframe, mt5Resp.candles, {
              ...(isRangeQuery && !mt5HasMoreBefore ? { exhaustedBefore: true } : {}),
              expectedUserId: cacheUserAtStart,
            }).catch(() => {});
          }
          return mt5Resp;
        }
        if (mt5History && isRangeQuery && mt5History.candles.length === 0 && canUseBrowserIdb) {
          void markWebSeriesExhaustedBefore(identityKey, params.timeframe, params.endTimeMs);
        }
      } catch (err) {
        if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw err;
        }
        // Silent zero-downtime fallback to cTrader or default Exness/Dukascopy chart feed
      }
    }

    // Personal Cloud-Synced Binance Read-Only API Key Fallback (when user connected Binance on Mobile/Web and not locally on Desktop DPAPI yet)
    if (
      (identityKey.startsWith('BINANCE') ||
        params.symbol.toUpperCase().startsWith('BINANCE')) &&
      !getDesktopBrokerAuthSnapshot().binance
    ) {
      try {
        const binanceCloud = await tryFetchCloudBinanceCandlesForChart({
          instrumentId: identityKey,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: params.limit ?? 350,
          endTimeMs: params.endTimeMs,
        });
        if (binanceCloud && binanceCloud.candles.length > 0) {
          const bResp = {
            instrumentId: identityKey,
            symbol: params.symbol.toUpperCase(),
            timeframe: params.timeframe,
            count: binanceCloud.candles.length,
            candles: binanceCloud.candles,
            gaps: [] as DataGap[],
            hasMoreBefore: binanceCloud.candles.length >= Math.min(20, params.limit ?? 350),
          };
          if (!isRangeQuery && !params.bypassCache) {
            this.seriesCache.set(key, {
              candles: bResp.candles,
              gaps: bResp.gaps,
              hasMoreBefore: bResp.hasMoreBefore,
              requestedLimit: params.limit ?? 350,
              cachedAtMs: Date.now(),
            });
          }
          return bResp;
        }
      } catch {
        // Fall through to local Electron adapter
      }
    }

    // Personal cTrader Open API Historical Candles (when connected in Data Feed or Both mode)
    if (isCTraderEligibleInstrument(identityKey, params.symbol)) {
      try {
        const ctHistory = await tryFetchCTraderCandlesForChart({
          instrumentId: identityKey,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: params.limit ?? 350,
          startTimeMs: params.startTimeMs,
          endTimeMs: params.endTimeMs,
        });
        if (ctHistory && ctHistory.candles.length > 0) {
          const ctResp = {
            instrumentId: identityKey,
            symbol: params.symbol.toUpperCase(),
            timeframe: params.timeframe,
            count: ctHistory.candles.length,
            candles: ctHistory.candles,
            gaps: [] as DataGap[],
            hasMoreBefore: ctHistory.candles.length >= Math.min(20, params.limit ?? 350),
          };
          if (!isRangeQuery && !params.bypassCache) {
            this.seriesCache.set(key, {
              candles: ctResp.candles,
              gaps: ctResp.gaps,
              hasMoreBefore: ctResp.hasMoreBefore,
              requestedLimit: params.limit ?? 350,
              cachedAtMs: Date.now(),
            });
          }
          return ctResp;
        }
      } catch {
        // Silent zero-downtime fallback to default Exness/Dukascopy chart feed
      }
    }

    if (!window.insiderview?.candles) {
      return {
        instrumentId: identityKey,
        symbol: params.symbol.toUpperCase(),
        timeframe: params.timeframe,
        count: 0,
        candles: [],
        gaps: [],
        hasMoreBefore: false,
      };
    }

    const reqPayload: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit: number;
      startTimeMs?: number;
      endTimeMs?: number;
      autoBackfill?: boolean;
      forceRefresh?: boolean;
      staleWhileRevalidate?: boolean;
      priority?: 'high' | 'low';
      ownerId?: string;
    } = {
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: params.limit ?? 350,
    };
    if (params.instrumentId) {
      reqPayload.instrumentId = params.instrumentId;
    }
    if (params.startTimeMs !== undefined) {
      reqPayload.startTimeMs = params.startTimeMs;
    }
    if (params.endTimeMs !== undefined) {
      reqPayload.endTimeMs = params.endTimeMs;
    }
    if (params.autoBackfill !== undefined) {
      reqPayload.autoBackfill = params.autoBackfill;
    }
    if (params.forceRefresh !== undefined) {
      reqPayload.forceRefresh = params.forceRefresh;
    }
    if (params.staleWhileRevalidate !== undefined) {
      reqPayload.staleWhileRevalidate = params.staleWhileRevalidate;
    }
    if (params.priority) {
      reqPayload.priority = params.priority;
    }
    if (params.ownerId) {
      reqPayload.ownerId = params.ownerId;
    }

    const resp = await window.insiderview.candles.get(reqPayload);

    if (
      !isSimulationModeActive() &&
      isChartSeriesQuery &&
      Array.isArray(resp.candles) &&
      resp.candles.length > 0 &&
      isCandleSeriesContinuous(resp.candles, params.timeframe, identityKey)
    ) {
      if (this.seriesCache.size >= this.maxCachedSeries) {
        const oldestKey = this.seriesCache.keys().next().value;
        if (oldestKey) {
          this.seriesCache.delete(oldestKey);
        }
      }

      this.seriesCache.set(key, {
        candles: resp.candles,
        gaps: resp.gaps,
        hasMoreBefore: resp.hasMoreBefore,
        coverage: resp.coverage,
        requestedLimit: params.limit ?? 350,
        cachedAtMs: Date.now(),
      });
    }

    return resp;
  }

  public async loadChartSettings(): Promise<ChartSettings> {
    const fallback: ChartSettings = {
      ...DEFAULT_CHART_SETTINGS,
      tradingShowBuySellButtons: useAppStore.getState().chartSettings.tradingShowBuySellButtons,
    };
    if (!window.insiderview?.settings) {
      return fallback;
    }
    try {
      const resp = await window.insiderview.settings.get('chart_settings');
      if (resp && resp.value && typeof resp.value === 'object') {
        return sanitizeChartSettings(
          resp.value as Partial<Record<keyof ChartSettings, unknown>>,
          fallback,
        );
      }
    } catch {
      // Fallback to default settings if backend is unreachable
    }
    return fallback;
  }

  public async saveChartSettings(
    settings?: ChartSettings,
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    const sanitized = sanitizeChartSettings(
      settings ?? useAppStore.getState().chartSettings,
      DEFAULT_CHART_SETTINGS,
    );
    const state = useAppStore.getState();
    if (
      state.authState === 'AUTHENTICATED' &&
      state.currentUser &&
      window.insiderview?.workspace?.saveKey
    ) {
      return this.saveWorkspaceKeySerialized(
        'chart_settings',
        'chart',
        () => {
          const latest = useAppStore.getState();
          return sanitizeChartSettings(
            latest.chartSettings,
            DEFAULT_CHART_SETTINGS,
          ) as unknown as Record<string, unknown>;
        },
        options,
      );
    }
    if (!window.insiderview?.settings) {
      return false;
    }
    try {
      const resp = await window.insiderview.settings.set(
        'chart_settings',
        sanitized as unknown as Record<string, unknown>,
      );
      return Boolean(resp?.key === 'chart_settings');
    } catch {
      return false;
    }
  }

  public async loadWorkspaceLayout(): Promise<WorkspaceLayoutSettings> {
    const fallback: WorkspaceLayoutSettings = {
      ...DEFAULT_WORKSPACE_LAYOUT,
      paperBuySellWidgetOpen: useAppStore.getState().isPaperBuySellWidgetOpen,
    };
    if (window.insiderview?.settings) {
      try {
        const resp = await window.insiderview.settings.get('workspace_layout');
        if (
          resp &&
          resp.key === 'workspace_layout' &&
          resp.value &&
          typeof resp.value === 'object'
        ) {
          return sanitizeWorkspaceLayout(
            resp.value as Partial<Record<keyof WorkspaceLayoutSettings, unknown>>,
            fallback,
          );
        }
      } catch {
        // Fallback cleanly to default workspace layout
      }
    }
    return fallback;
  }

  public async saveWorkspaceLayout(
    layout?: WorkspaceLayoutSettings,
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    const sanitized = sanitizeWorkspaceLayout(
      layout ?? useAppStore.getState().workspaceLayout,
      DEFAULT_WORKSPACE_LAYOUT,
    );
    const state = useAppStore.getState();
    if (
      state.authState === 'AUTHENTICATED' &&
      state.currentUser &&
      window.insiderview?.workspace?.saveKey
    ) {
      return this.saveWorkspaceKeySerialized(
        'workspace_layout',
        'workspace',
        () => {
          const latest = useAppStore.getState();
          return sanitizeWorkspaceLayout(
            latest.workspaceLayout,
            DEFAULT_WORKSPACE_LAYOUT,
          ) as unknown as Record<string, unknown>;
        },
        options,
      );
    }
    if (!window.insiderview?.settings) {
      return false;
    }
    try {
      const resp = await window.insiderview.settings.set(
        'workspace_layout',
        sanitized as unknown as Record<string, unknown>,
      );
      return Boolean(resp?.key === 'workspace_layout');
    } catch {
      return false;
    }
  }

  public async getAuthSession(): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, cloudSyncActive: false, authProvider: 'LOCAL_SQLITE' };
    }
    return window.insiderview.auth.getSession();
  }

  public async loginUser(params: {
    email: string;
    password: string;
    rememberMe?: boolean;
    serverUrl?: string;
  }): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, error: 'Authentication bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.login(params);
  }

  public async registerUser(params: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
    acceptTerms: boolean;
    rememberMe?: boolean;
    serverUrl?: string;
  }): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, error: 'Authentication bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.register(params);
  }

  public async logoutUser(): Promise<void> {
    this.invalidateCache();
    sharedExnessDirectChartStream.stopAll();
    sharedBrokerRequestQueue.clearAll('User logged out');
    void purgeAllCachedWebCandles();
    // On Web runtime, window.insiderview.auth.logout() handles sharedCloudSyncClient.logout() once (avoid double racing revocation)
    const isWeb = typeof window !== 'undefined' && Boolean(window.insiderview?.__isWebRuntime);
    if (!isWeb || !window.insiderview?.auth) {
      sharedCloudSyncClient.logout();
    }
    if (window.insiderview?.auth) {
      await window.insiderview.auth.logout();
    }
  }

  public async loginWithCloudToken(params: {
    cloudToken: string;
    serverUrl?: string;
    provider?: 'GOOGLE' | 'EMAIL_OTP' | 'CLOUD_SYNC';
    rememberMe?: boolean;
  }): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth?.loginWithCloudToken) {
      return { authenticated: false, error: 'Cloud authentication bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.loginWithCloudToken(params);
  }

  public async verifyEmailOtpAndLogin(params: {
    email: string;
    code: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<
    AuthSessionResponse & {
      cloudToken?: string;
      cloudRefreshToken?: string | null;
      cloudUser?: { id: string; email: string; displayName: string };
    }
  > {
    if (!window.insiderview?.auth?.verifyEmailOtpAndLogin) {
      return { authenticated: false, error: 'Single-hop OTP bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.verifyEmailOtpAndLogin(params);
  }

  public async pollGoogleOAuthAndLogin(params: {
    state: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<{
    ok?: boolean;
    status?: 'pending' | 'completed' | 'error' | 'expired';
    cloudToken?: string;
    cloudRefreshToken?: string | null;
    cloudUser?: { id: string; email: string; displayName: string };
    session?: AuthSessionResponse;
    error?: string;
  } | null> {
    if (!window.insiderview?.auth?.pollGoogleOAuthAndLogin) {
      return null;
    }
    const res = await window.insiderview.auth.pollGoogleOAuthAndLogin(params);
    if (res?.status === 'completed') {
      this.invalidateCache();
    }
    return res;
  }

  public async resetPasswordWithEmailOtp(params: {
    email: string;
    code: string;
    newPassword: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<
    AuthSessionResponse & {
      passwordReset?: boolean;
      cloudToken?: string;
      cloudRefreshToken?: string | null;
      cloudUser?: { id: string; email: string; displayName: string };
    }
  > {
    if (!window.insiderview?.auth?.resetPasswordWithEmailOtp) {
      return { authenticated: false, error: 'Password reset bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.resetPasswordWithEmailOtp(params);
  }

  public async openExternalOAuth(url: string): Promise<boolean> {
    if (!window.insiderview?.auth?.openExternalOAuth) {
      return false;
    }
    return window.insiderview.auth.openExternalOAuth(url);
  }

  public async importLegacyWorkspace(importValues: boolean): Promise<{
    imported: boolean;
    importedKeys: string[];
    workspace: Record<string, { value: Record<string, unknown> }>;
  }> {
    if (!window.insiderview?.auth) {
      return { imported: false, importedKeys: [], workspace: {} };
    }
    return window.insiderview.auth.importLegacyWorkspace(importValues);
  }

  public buildCurrentWorkspaceProfile(): UserWorkspacePreferences {
    const s = useAppStore.getState();
    return {
      theme: s.appTheme,
      watchlists: s.watchlists,
      activeWatchlistId: s.activeWatchlistId,
      watchlistViewPrefs: s.watchlistViewPrefs,
      selectedExchange: s.selectedExchange,
      categoryFilter: s.categoryFilter,
      selectedInstrumentId: s.selectedInstrumentId,
      selectedSymbol: s.selectedSymbol,
      rightDockTab: s.rightDockTab,
      activeChartType: s.activeChartType,
      favoriteChartTypes: s.favoriteChartTypes,
      activeTimeframe: s.activeTimeframe,
      favoriteTimeframes: s.favoriteTimeframes,
      favoriteTimeframesUpdatedAtMs: s.favoriteTimeframesUpdatedAtMs,
      customTimeframes: s.customTimeframes,
      customTimeframesUpdatedAtMs: s.customTimeframesUpdatedAtMs,
      favoriteDrawingTools: s.favoriteDrawingTools,
      activeDrawingTool: s.activeDrawingTool,
      magnetEnabled: s.magnetEnabled,
      drawingsLocked: s.drawingsLocked,
      drawingsHidden: s.drawingsHidden,
      drawModeLocked: s.drawModeLocked,
      showFavoriteBar: s.showFavoriteBar,
      isCandleVisible: s.isCandleVisible,
      isZenMode: s.isZenMode,
      indicators: s.indicators,
      footprintSettings: s.footprintSettings,
      isMarketProfileActive: s.isMarketProfileActive,
      marketProfileSettings: s.marketProfileSettings,
      vdtProfileSettings: s.vdtProfileSettings,
      liquidityRadarSettings: s.liquidityRadarSettings,
      fiftyTwoWeekSettings: s.fiftyTwoWeekSettings,
      cprPivotsSettings: s.cprPivotsSettings,
      prevHighLowSettings: s.prevHighLowSettings,
      orbSettings: s.orbSettings,
      bosChochSettings: s.bosChochSettings,
      fvgSettings: s.fvgSettings,
      obEqhlSettings: s.obEqhlSettings,
      autoSrSettings: s.autoSrSettings,
      autoFibSettings: s.autoFibSettings,
      candlePatternsSettings: s.candlePatternsSettings,
      linRegChannelSettings: s.linRegChannelSettings,
      zigZagSettings: s.zigZagSettings,
      volumeProfileSettings: s.volumeProfileSettings,
      frvpSettings: s.frvpSettings,
      svpSettings: s.svpSettings,
      pvpSettings: s.pvpSettings,
      avpSettings: s.avpSettings,
      volumeBubbleSettings: s.volumeBubbleSettings,
      adpSettings: s.adpSettings,
      frdpSettings: s.frdpSettings,
      vdpSettings: s.vdpSettings,
      chartTabs: s.chartTabs,
      activeTabId: s.activeTabId,
      multiChartLayout: s.multiChartLayout,
      isPaperBottomPanelOpen: s.isPaperBottomPanelOpen,
      bottomTradingMode: s.bottomTradingMode,
      paperBottomPanelHeight: s.paperBottomPanelHeight,
      paperDefaultQty: s.paperDefaultQty,
      optionChainUnderlying: s.optionChainUnderlying,
      optionChainExpiry: s.optionChainExpiry,
      optionChainProvider: s.optionChainProvider,
      oneClickRequireConfirmation: s.oneClickRequireConfirmation,
      v2TimezoneSelection: s.v2TimezoneSelection,
      chartVisibleLogicalRange: s.chartVisibleLogicalRange,
      savedLogicalRanges: s.savedLogicalRanges,
      activeWorkspace: s.activeWorkspace,
      scannerPreferences: s.scannerPreferences,
      indicatorTemplates: sanitizeIndicatorTemplates(s.indicatorTemplates),
    };
  }

  public async saveUserWorkspaceProfile(options: { skipIfUnchanged?: boolean } = {}): Promise<boolean> {
    return this.saveWorkspaceKeySerialized(
      'workspace_profile',
      'workspace',
      () => this.buildCurrentWorkspaceProfile() as unknown as Record<string, unknown>,
      options,
    );
  }

  public async saveUserDrawings(
    drawings?: ChartDrawingObject[],
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    return this.saveWorkspaceKeySerialized(
      'chart_drawings',
      'chart',
      () => {
        const latest = useAppStore.getState();
        const list = sanitizeUserDrawings(drawings ?? latest.drawings);
        const toolDefaults = sanitizeDrawingToolDefaults(latest.drawingToolDefaults);
        const templates = sanitizeDrawingTemplates(latest.drawingTemplates);
        return { drawings: list, toolDefaults, templates } as unknown as Record<string, unknown>;
      },
      options,
    );
  }

  public async saveChartTemplates(
    templates?: ChartSettingsTemplate[],
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    return this.saveWorkspaceKeySerialized(
      'chart_templates',
      'chart',
      () => {
        const latest = useAppStore.getState();
        const list = sanitizeChartTemplates(templates ?? latest.chartTemplates);
        const indicatorTemplates = sanitizeIndicatorTemplates(latest.indicatorTemplates);
        return { templates: list, indicatorTemplates } as unknown as Record<string, unknown>;
      },
      options,
    );
  }

  public async flushAllWorkspaceState(): Promise<boolean> {
    this.pendingDebounceCanceller?.();
    await this.flushPendingLogicalRange();
    const state = useAppStore.getState();
    try {
      persistUiSessionSnapshot(state);
    } catch {
      // ignore
    }
    if (
      !state.currentUser ||
      state.authState !== 'AUTHENTICATED' ||
      !window.insiderview?.workspace?.saveKey
    ) {
      return false;
    }
    const skip = { skipIfUnchanged: true };
    const results = await Promise.all([
      this.saveUserWorkspaceProfile(skip),
      this.saveWorkspaceLayout(state.workspaceLayout, skip),
      this.saveChartSettings(state.chartSettings, skip),
      this.saveUserDrawings(state.drawings, skip),
      this.saveChartTemplates(state.chartTemplates, skip),
    ]);
    return results.every(Boolean);
  }

  public getCacheSize(): number {
    return this.seriesCache.size;
  }

  public getCachedKeys(): string[] {
    return Array.from(this.seriesCache.keys());
  }

  public upsertCachedCandle(
    instrumentIdOrSymbol: string,
    timeframe: string,
    candle: CanonicalCandle,
  ): void {
    const key = this.getCacheKey(instrumentIdOrSymbol, timeframe);
    const entry = this.seriesCache.get(key);
    if (!entry) {
      return;
    }
    const openMs = candle.openTimeMs;
    const len = entry.candles.length;
    const prevTail = len > 0 ? entry.candles[len - 1] : null;
    if (
      prevTail &&
      prevTail.openTimeMs === openMs &&
      prevTail.open === candle.open &&
      prevTail.high === candle.high &&
      prevTail.low === candle.low &&
      prevTail.close === candle.close &&
      prevTail.volume === candle.volume &&
      prevTail.isComplete === candle.isComplete &&
      prevTail.source === candle.source
    ) {
      return;
    }
    const updated = entry.candles.slice();
    let matched = false;
    let appendedNewBar = false;
    for (let i = updated.length - 1; i >= 0; i--) {
      if (updated[i].openTimeMs === openMs) {
        updated[i] = mergeCandlePreservingRange(updated[i], candle);
        matched = true;
        break;
      }
      if (updated[i].openTimeMs < openMs && i === updated.length - 1) {
        updated.push(candle);
        matched = true;
        appendedNewBar = true;
        break;
      }
    }
    if (!matched) {
      updated.push(candle);
      updated.sort((a, b) => a.openTimeMs - b.openTimeMs);
      appendedNewBar = updated[updated.length - 1]?.openTimeMs === openMs;
    }
    if (updated.length > 2000) {
      updated.splice(0, updated.length - 2000);
    }
    const isLiveCandleUpdate = isQuoteOrLiveCandleSource(candle.source);
    const nextHasLiveRollover = isLiveCandleUpdate
      ? appendedNewBar
        ? true
        : Boolean(entry.hasLiveRollover)
      : false;
    this.seriesCache.delete(key);
    this.seriesCache.set(key, {
      ...entry,
      candles: updated,
      cachedAtMs: isLiveCandleUpdate ? entry.cachedAtMs : Date.now(),
      hasLiveRollover: nextHasLiveRollover,
    });
  }

  public upsertCachedCandles(
    instrumentIdOrSymbol: string,
    timeframe: string,
    candles: readonly CanonicalCandle[],
  ): void {
    if (!candles || candles.length === 0) return;
    if (candles.length === 1) {
      this.upsertCachedCandle(instrumentIdOrSymbol, timeframe, candles[0]);
      return;
    }
    const key = this.getCacheKey(instrumentIdOrSymbol, timeframe);
    const entry = this.seriesCache.get(key);
    if (!entry) return;

    const prevTailMs =
      entry.candles.length > 0 ? entry.candles[entry.candles.length - 1].openTimeMs : -Infinity;
    const byTime = new Map<number, CanonicalCandle>();
    for (const c of entry.candles) {
      byTime.set(c.openTimeMs, c);
    }
    let appendedLiveBar = false;
    let authoritativeMaxMs = -Infinity;
    for (const c of candles) {
      if (!c || !Number.isFinite(c.openTimeMs)) continue;
      const existed = byTime.has(c.openTimeMs);
      byTime.set(c.openTimeMs, mergeCandlePreservingRange(byTime.get(c.openTimeMs), c));
      if (isQuoteOrLiveCandleSource(c.source)) {
        if (!existed && c.openTimeMs > prevTailMs) {
          appendedLiveBar = true;
        }
      } else if (c.openTimeMs > authoritativeMaxMs) {
        authoritativeMaxMs = c.openTimeMs;
      }
    }
    let updated = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
    if (updated.length > 2000) {
      updated = updated.slice(updated.length - 2000);
    }
    const nextTailMs = updated.length > 0 ? updated[updated.length - 1].openTimeMs : -Infinity;
    const healedTail = authoritativeMaxMs >= nextTailMs && Number.isFinite(authoritativeMaxMs);
    const nextHasLiveRollover = healedTail
      ? false
      : appendedLiveBar
        ? true
        : Boolean(entry.hasLiveRollover);
    this.seriesCache.delete(key);
    this.seriesCache.set(key, {
      ...entry,
      candles: updated,
      cachedAtMs: healedTail ? Date.now() : entry.cachedAtMs,
      hasLiveRollover: nextHasLiveRollover,
    });
  }

  public async subscribeStream(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    exclusiveView?: boolean;
    autoBackfill?: boolean;
    ownerId?: string;
    streamType?: 'BARS' | 'KLINE' | 'QUOTES' | 'DEPTH' | 'TRADES';
    reason?: string;
  }): Promise<Record<string, unknown>> {
    const identityKey = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (isSimulationModeActive()) {
      const simSub = sharedSimulationFeedEngine.acquireStream({
        instrumentId: identityKey,
        symbol: params.symbol,
        timeframe: params.timeframe,
        ownerId: params.ownerId,
      });
      return {
        ...simSub,
        channelName: 'simulation_synthetic',
      };
    }
    if (isIndianCloudEligibleInstrument(identityKey, params.symbol)) {
      const cached = this.seriesCache.get(this.getCacheKey(identityKey, params.timeframe));
      const seedCandle =
        cached && cached.candles.length > 0 ? cached.candles[cached.candles.length - 1] : null;
      const indianCloudStarted = await sharedIndianCloudChartStream.startStream({
        instrumentId: identityKey,
        symbol: params.symbol,
        timeframe: params.timeframe,
        ownerId: params.ownerId,
        seedCandle,
        onLiveCandle: (liveBar, completed) => {
          if (completed) {
            this.upsertCachedCandle(identityKey, params.timeframe, completed);
          }
          this.upsertCachedCandle(identityKey, params.timeframe, liveBar);
        },
      });
      if (indianCloudStarted) {
        return {
          status: 'SUBSCRIBED',
          streamState: 'CONNECTED',
          channel: 'indian_cloud_broker',
          source: 'cloud_broker',
        };
      }
    }
    if (isExnessDirectEligibleInstrument(identityKey, params.symbol)) {
      const cached = this.seriesCache.get(this.getCacheKey(identityKey, params.timeframe));
      const seedCandle =
        cached && cached.candles.length > 0 ? cached.candles[cached.candles.length - 1] : null;
      const exnStarted = await sharedExnessDirectChartStream.startStream({
        instrumentId: identityKey,
        symbol: params.symbol,
        timeframe: params.timeframe,
        ownerId: params.ownerId,
        seedCandle,
        onLiveCandle: (liveBar, completed) => {
          if (completed) {
            this.upsertCachedCandle(identityKey, params.timeframe, completed);
          }
          this.upsertCachedCandle(identityKey, params.timeframe, liveBar);
        },
      });
      if (exnStarted) {
        // Release any leftover webBridge/Electron stream owned by this chart so a stale competing poller
        // can never emit conflicting CONNECTING / RECONNECTING status events over the live Exness feed.
        if (params.ownerId && window.insiderview?.stream?.releaseOwner) {
          void window.insiderview.stream.releaseOwner({ ownerId: params.ownerId }).catch(() => {});
        }
        return {
          status: 'SUBSCRIBED',
          streamState: 'CONNECTED',
          channel: 'exness_direct_api_live',
          channelName: 'exness_direct_api_live',
          source: 'exness_direct_api',
        };
      }
    }
    if (isMt5EligibleInstrument(identityKey, params.symbol)) {
      const cached = this.seriesCache.get(this.getCacheKey(identityKey, params.timeframe));
      const seedCandle =
        cached && cached.candles.length > 0 ? cached.candles[cached.candles.length - 1] : null;
      const mt5Started = await sharedMt5ChartStream.startStream({
        instrumentId: identityKey,
        symbol: params.symbol,
        timeframe: params.timeframe,
        ownerId: params.ownerId,
        seedCandle,
        onLiveCandle: (liveBar, completed) => {
          if (completed) {
            this.upsertCachedCandle(identityKey, params.timeframe, completed);
          }
          this.upsertCachedCandle(identityKey, params.timeframe, liveBar);
        },
      });
      if (mt5Started) {
        return {
          status: 'SUBSCRIBED',
          streamState: 'CONNECTED',
          channel: 'mt5_bridge_live',
          source: 'mt5',
        };
      }
    }
    if (isCTraderEligibleInstrument(identityKey, params.symbol)) {
      const cached = this.seriesCache.get(this.getCacheKey(identityKey, params.timeframe));
      const seedCandle =
        cached && cached.candles.length > 0 ? cached.candles[cached.candles.length - 1] : null;
      const ctraderStarted = await sharedCTraderChartStream.startStream({
        instrumentId: identityKey,
        symbol: params.symbol,
        timeframe: params.timeframe,
        ownerId: params.ownerId,
        seedCandle,
        onLiveCandle: (liveBar, completed) => {
          if (completed) {
            this.upsertCachedCandle(identityKey, params.timeframe, completed);
          }
          this.upsertCachedCandle(identityKey, params.timeframe, liveBar);
        },
      });
      if (ctraderStarted) {
        // Prevent dual-source price fighting between personal cTrader feed and default Exness/Swissquote bridge
        return {
          status: 'SUBSCRIBED',
          streamState: 'CONNECTED',
          channel: 'ctrader_live',
          source: 'ctrader',
        };
      }
    }
    if (!window.insiderview?.stream) {
      return { status: 'UNAVAILABLE', streamState: 'DISCONNECTED' };
    }
    return window.insiderview.stream.subscribe(params);
  }

  public async unsubscribeStream(params: {
    instrumentId: string;
    timeframe?: Timeframe;
    ownerId?: string;
  }): Promise<Record<string, unknown>> {
    sharedSimulationFeedEngine.releaseStream(params.instrumentId, params.timeframe, params.ownerId);
    sharedIndianCloudChartStream.stopStream(params.instrumentId, params.timeframe, params.ownerId);
    sharedExnessDirectChartStream.stopStream(params.instrumentId, params.timeframe, params.ownerId);
    sharedMt5ChartStream.stopStream(params.instrumentId, params.timeframe, params.ownerId);
    sharedCTraderChartStream.stopStream(params.instrumentId, params.timeframe, params.ownerId);
    // Always release real Electron/Web stream leases even when entering Simulation Mode so zero real sockets stay open!
    if (!window.insiderview?.stream) {
      return { status: isSimulationModeActive() ? 'UNSUBSCRIBED' : 'UNAVAILABLE' };
    }
    return window.insiderview.stream.unsubscribe(params);
  }

  public async releaseOwnerLeases(params: {
    ownerId: string;
    instrumentId?: string;
    timeframe?: Timeframe;
  }): Promise<Record<string, unknown>> {
    const simReleased = sharedSimulationFeedEngine.releaseOwner(
      params.ownerId,
      params.instrumentId,
      params.timeframe,
    );
    const indReleased = sharedIndianCloudChartStream.releaseOwner(
      params.ownerId,
      params.instrumentId,
      params.timeframe,
    );
    const exnReleased = sharedExnessDirectChartStream.releaseOwner(
      params.ownerId,
      params.instrumentId,
      params.timeframe,
    );
    const mt5Released = sharedMt5ChartStream.releaseOwner(
      params.ownerId,
      params.instrumentId,
      params.timeframe,
    );
    const ctReleased = sharedCTraderChartStream.releaseOwner(
      params.ownerId,
      params.instrumentId,
      params.timeframe,
    );
    const localReleased = Array.from(
      new Set([...simReleased, ...indReleased, ...exnReleased, ...mt5Released, ...ctReleased]),
    );
    if (!window.insiderview?.stream?.releaseOwner) {
      return { status: localReleased.length > 0 ? 'RELEASED' : 'UNAVAILABLE', releasedKeys: localReleased };
    }
    const bridgeRes = await window.insiderview.stream.releaseOwner(params);
    return localReleased.length > 0
      ? {
          ...bridgeRes,
          releasedKeys: Array.from(
            new Set([
              ...((Array.isArray(bridgeRes.releasedKeys) ? bridgeRes.releasedKeys : []) as string[]),
              ...localReleased,
            ]),
          ),
        }
      : bridgeRes;
  }

  public async getStreamLeases(): Promise<Record<string, unknown>> {
    if (!window.insiderview?.stream?.getLeases) {
      return { activeLeasesCount: 0, leases: [] };
    }
    return window.insiderview.stream.getLeases();
  }

  public async notifyNetworkOnline(
    reason = 'renderer_online',
  ): Promise<{ ok: boolean; polledLeases: number }> {
    const wokenInd = sharedIndianCloudChartStream.notifyOnline();
    const wokenExn = sharedExnessDirectChartStream.notifyOnline();
    const wokenMt5 = sharedMt5ChartStream.notifyOnline();
    const wokenCt = sharedCTraderChartStream.notifyOnline();
    const localWoken = wokenInd + wokenExn + wokenMt5 + wokenCt;
    if (!window.insiderview?.stream?.notifyNetworkOnline) {
      return { ok: localWoken > 0, polledLeases: localWoken };
    }
    const res = await window.insiderview.stream.notifyNetworkOnline({ reason });
    return {
      ok: Boolean(res.ok || localWoken > 0),
      polledLeases: (res.polledLeases ?? 0) + localWoken,
    };
  }

  public async fetchFootprintClusters(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintQueryResponse> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getFootprintClusters(params);
    }
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    let localRes: FootprintQueryResponse | null = null;
    if (window.insiderview?.footprint) {
      localRes = await window.insiderview.footprint.get(params);
      if (localRes && Array.isArray(localRes.candles) && localRes.candles.length > 0) {
        mirrorFootprintToCloudArchive(localRes.candles);
      }
    }

    // Always union-merge 30-day Cloud Tick Archive with local DuckDB captures so every
    // Desktop PC, Web tab, and Mobile APK renders identical historical Footprint clusters.
    const cloudArchive = await fetchCloudFootprintArchive({
      instrumentId: fallbackId,
      timeframe: params.timeframe,
      startTimeMs: params.startTimeMs,
      endTimeMs: params.endTimeMs,
      limit: params.limit,
    });

    const localCandles = Array.isArray(localRes?.candles) ? localRes.candles : [];
    const cloudCandles = Array.isArray(cloudArchive.candles) ? cloudArchive.candles : [];

    if (localCandles.length > 0 && cloudCandles.length > 0) {
      const byOpenMs = new Map<number, (typeof localCandles)[number]>();
      for (const bar of cloudCandles) {
        byOpenMs.set(bar.candleOpenMs, bar);
      }
      for (const bar of localCandles) {
        const existing = byOpenMs.get(bar.candleOpenMs);
        if (
          !existing ||
          (!bar.isEstimated &&
            (existing.isEstimated || (bar.tradeCount || 0) >= (existing.tradeCount || 0)))
        ) {
          byOpenMs.set(bar.candleOpenMs, bar);
        }
      }
      const sorted = Array.from(byOpenMs.values()).sort((a, b) => a.candleOpenMs - b.candleOpenMs);
      const maxBars = typeof params.limit === 'number' && params.limit > 0 ? params.limit : sorted.length;
      const merged = sorted.length > maxBars ? sorted.slice(-maxBars) : sorted;
      const firstBar = merged[0];
      const lastBar = merged[merged.length - 1];
      const totalClusters = merged.reduce((acc, c) => acc + c.levels.length, 0);
      return {
        ...localRes!,
        count: merged.length,
        candles: merged,
        hasData: merged.length > 0,
        historicalFootprintAvailable: merged.length > 0,
        provenance: 'LOCAL+CLOUD_ARCHIVE_30D',
        availability: {
          ...localRes!.availability,
          hasCapturedFootprint: merged.length > 0,
          capturedCandleCount: merged.length,
          capturedClusterCount: totalClusters,
          earliestCandleMs: firstBar?.candleOpenMs ?? localRes!.availability.earliestCandleMs,
          latestCandleMs: lastBar?.candleOpenMs ?? localRes!.availability.latestCandleMs,
        },
      };
    }

    if (localCandles.length > 0 && localRes) {
      return localRes;
    }

    if (cloudCandles.length > 0) {
      const firstBar = cloudCandles[0];
      const lastBar = cloudCandles[cloudCandles.length - 1];
      const totalClusters = cloudCandles.reduce((acc, c) => acc + c.levels.length, 0);
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: firstBar.provider || localRes?.provider || 'CLOUD_ARCHIVE',
        productType: firstBar.productType || localRes?.productType || 'SPOT',
        timeframe: params.timeframe,
        tickSize: cloudArchive.tickSize,
        count: cloudCandles.length,
        candles: cloudCandles,
        hasData: true,
        historicalFootprintAvailable: true,
        aggressorMethod: firstBar.aggressorClassification || 'EXCHANGE_MAKER_FLAG',
        provenance: 'CLOUD_TICK_ARCHIVE_30D',
        limitation: '',
        availability: {
          instrumentId: fallbackId,
          timeframe: params.timeframe,
          hasCapturedFootprint: true,
          capturedCandleCount: cloudCandles.length,
          capturedClusterCount: totalClusters,
          earliestCandleMs: firstBar.candleOpenMs,
          latestCandleMs: lastBar.candleOpenMs,
          retentionDays: 30,
          retentionCutoffMs: Date.now() - 30 * 86_400_000,
          historicalFootprintAvailable: true,
          historicalLimitation: '',
          requestedRangeHasMissingHistory: false,
          recordedGaps: [],
        },
      };
    }

    if (localRes) {
      return localRes;
    }

    return {
      instrumentId: fallbackId,
      symbol: params.symbol.toUpperCase(),
      provider: 'UNAVAILABLE',
      productType: 'SPOT',
      timeframe: params.timeframe,
      tickSize: 0.01,
      count: 0,
      candles: [],
      hasData: false,
      historicalFootprintAvailable: false,
      aggressorMethod: 'UNAVAILABLE',
      provenance: 'BRIDGE_UNAVAILABLE',
      limitation: 'Electron footprint bridge is unavailable.',
      availability: {
        instrumentId: fallbackId,
        timeframe: params.timeframe,
        hasCapturedFootprint: false,
        capturedCandleCount: 0,
        capturedClusterCount: 0,
        earliestCandleMs: null,
        latestCandleMs: null,
        retentionDays: 30,
        retentionCutoffMs: 0,
        historicalFootprintAvailable: false,
        historicalLimitation: 'Footprint requires live executed trades.',
        requestedRangeHasMissingHistory: true,
        recordedGaps: [],
      },
    };
  }

  public async fetchInnerFootprintClusters(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintQueryResponse> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getFootprintClusters(params);
    }
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint?.getInner) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        timeframe: params.timeframe,
        tickSize: 0.01,
        count: 0,
        candles: [],
        hasData: false,
        historicalFootprintAvailable: false,
        aggressorMethod: 'ESTIMATED_OHLCV_1M',
        provenance: 'BRIDGE_UNAVAILABLE',
        limitation: 'Electron inner-footprint bridge is unavailable.',
        availability: {
          instrumentId: fallbackId,
          timeframe: params.timeframe,
          hasCapturedFootprint: false,
          capturedCandleCount: 0,
          capturedClusterCount: 0,
          earliestCandleMs: null,
          latestCandleMs: null,
          retentionDays: 10,
          retentionCutoffMs: 0,
          historicalFootprintAvailable: false,
          historicalLimitation: 'Estimated from 1-minute OHLCV candles.',
          requestedRangeHasMissingHistory: true,
          recordedGaps: [],
        },
      };
    }
    return window.insiderview.footprint.getInner(params);
  }

  public async fetchVolumeProfile(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    rows?: number;
    valueAreaPercent?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    if (isSimulationModeActive() || !window.insiderview?.volumeProfile?.get) {
      return {
        instrumentId: (params.instrumentId || params.symbol).trim().toUpperCase(),
        symbol: params.symbol.toUpperCase(),
        hasData: false,
        rows: [],
      };
    }
    return window.insiderview.volumeProfile.get(params);
  }

  public async fetchLatestFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
  }): Promise<FootprintLatestResponse> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getLatestFootprint(params);
    }
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        timeframe: params.timeframe,
        available: false,
        candle: null,
        provenance: 'BRIDGE_UNAVAILABLE',
        historicalFootprintAvailable: false,
        limitation: 'Electron footprint bridge is unavailable.',
      };
    }
    return window.insiderview.footprint.latest(params);
  }

  public async fetchFootprintAvailability(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintAvailability> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getFootprintAvailability(params);
    }
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint) {
      return {
        instrumentId: fallbackId,
        timeframe: params.timeframe,
        hasCapturedFootprint: false,
        capturedCandleCount: 0,
        capturedClusterCount: 0,
        earliestCandleMs: null,
        latestCandleMs: null,
        retentionDays: 10,
        retentionCutoffMs: 0,
        historicalFootprintAvailable: false,
        historicalLimitation: 'Electron footprint bridge is unavailable.',
        requestedRangeHasMissingHistory: true,
        recordedGaps: [],
      };
    }
    return window.insiderview.footprint.availability(params);
  }

  public async fetchDeltaProfile(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    startTimeMs?: number;
    endTimeMs?: number;
    ticksPerRow?: number;
    limit?: number;
  }): Promise<Record<string, unknown>> {
    if (isSimulationModeActive() || !window.insiderview?.deltaProfile) {
      return {
        instrumentId: params.instrumentId,
        symbol: params.symbol,
        timeframe: params.timeframe,
        hasData: false,
        dataCoverageStatus: 'UNAVAILABLE',
        limitation: isSimulationModeActive()
          ? 'Delta Profile derives directly from live synthetic Footprint clusters in Simulation Mode.'
          : 'Electron delta-profile bridge is unavailable.',
        rows: [],
      };
    }
    return window.insiderview.deltaProfile.get(params);
  }

  public async fetchOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
    forceRefresh?: boolean;
  }): Promise<OrderBookSnapshotView> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getOrderBook(params);
    }
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.orderbook) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        tickSize: 0.01,
        status: 'UNAVAILABLE',
        statusReason: 'Order-book IPC bridge is unavailable.',
        sequence: null,
        exchangeTimestampMs: null,
        updatedAtMs: null,
        requestedDepth: params.depth ?? 50,
        supportedMaxDepth: 0,
        aggregationStep: params.aggregationStep ?? 0,
        rawBidCount: 0,
        rawAskCount: 0,
        bestBid: null,
        bestAsk: null,
        spread: null,
        spreadPct: null,
        midpoint: null,
        totalBidQty: 0,
        totalAskQty: 0,
        bids: [],
        asks: [],
        metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
      };
    }
    return window.insiderview.orderbook.get(params);
  }

  public async resyncOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
  }): Promise<OrderBookSnapshotView> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getOrderBook(params);
    }
    if (!window.insiderview?.orderbook) {
      return this.fetchOrderBook(params);
    }
    return window.insiderview.orderbook.resync(params);
  }

  public async fetchOrderBookHistory(params: {
    instrumentId: string;
    startTimeMs?: number;
    endTimeMs?: number;
    sampleIntervalMs?: number;
    limit?: number;
  }): Promise<OrderBookHistorySnapshot[]> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getOrderBookHistory(params);
    }
    if (!window.insiderview?.orderbook?.history) return [];
    return window.insiderview.orderbook.history(params);
  }

  public async fetchTimeSales(params: {
    instrumentId?: string;
    symbol: string;
    limit?: number;
    seedRecent?: boolean;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<TimeSalesResponse> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getTimeSales(params);
    }
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.timesales) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        available: false,
        reason: 'Time & Sales IPC bridge is unavailable.',
        count: 0,
        trades: [],
      };
    }
    return window.insiderview.timesales.get(params);
  }

  public async fetchLargeOrders(filter?: {
    instrumentId?: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    side?: 'BUY' | 'SELL';
    minNotionalValue?: number;
  }): Promise<{
    count: number;
    source?: string;
    events: Array<{
      eventId: string;
      instrumentId: string;
      symbol: string;
      provider: string;
      timestampMs: number;
      price: number;
      qty: number;
      notionalValue: number;
      side: 'BUY' | 'SELL';
      eventType?: string;
      thresholdUsed?: number;
    }>;
  }> {
    if (isSimulationModeActive()) {
      return sharedSimulationFeedEngine.getLargeOrders(filter);
    }
    let localEvents: Array<{
      eventId: string;
      instrumentId: string;
      symbol: string;
      provider: string;
      timestampMs: number;
      price: number;
      qty: number;
      notionalValue: number;
      side: 'BUY' | 'SELL';
      eventType?: string;
      thresholdUsed?: number;
    }> = [];
    let localSource: string | undefined;

    if (window.insiderview?.storage?.getLargeOrders) {
      const res = (await window.insiderview.storage.getLargeOrders(filter)) as {
        count?: number;
        source?: string;
        events?: typeof localEvents;
      } | null;
      localEvents = Array.isArray(res?.events) ? res.events : [];
      localSource = res?.source;
      if (localEvents.length > 0) {
        mirrorWhalesToCloudArchive(localEvents);
      }
    }

    // Always union-merge 30-day Cloud Tick Archive with local DuckDB whales so every
    // Desktop PC, Web tab, and Mobile APK renders identical historical Whale Prints.
    if (filter?.instrumentId) {
      const cloudEvents = await fetchCloudWhaleArchive({
        instrumentId: filter.instrumentId,
        startTimeMs: filter.startTimeMs,
        endTimeMs: filter.endTimeMs,
        side: filter.side,
        minNotionalValue: filter.minNotionalValue,
        limit: filter.limit ?? 200,
      });
      if (cloudEvents.length > 0) {
        const mergedById = new Map<string, (typeof localEvents)[number]>();
        const mergedByFingerprint = new Map<string, string>();
        const makeFingerprint = (ev: (typeof localEvents)[number]): string => {
          const secBucket = Math.floor(ev.timestampMs / 2_000);
          const priceSlot = Math.round(ev.price * 100) / 100;
          const qtySlot = Math.round(ev.qty * 100) / 100;
          return `${ev.side}|${secBucket}|${priceSlot}|${qtySlot}`;
        };

        for (const ev of cloudEvents) {
          mergedById.set(ev.eventId, ev);
          mergedByFingerprint.set(makeFingerprint(ev), ev.eventId);
        }
        for (const ev of localEvents) {
          const fp = makeFingerprint(ev);
          const existingId = mergedByFingerprint.get(fp);
          if (existingId && existingId !== ev.eventId) {
            mergedById.delete(existingId);
          }
          mergedById.set(ev.eventId, ev);
          mergedByFingerprint.set(fp, ev.eventId);
        }

        const combined = Array.from(mergedById.values())
          .sort((a, b) => b.timestampMs - a.timestampMs)
          .slice(0, filter.limit ?? 200);
        return {
          count: combined.length,
          source: localEvents.length > 0 ? 'LOCAL+CLOUD_ARCHIVE_30D' : 'CLOUD_TICK_ARCHIVE_30D',
          events: combined,
        };
      }
    }

    return { count: localEvents.length, source: localSource, events: localEvents };
  }

  public async fetchDeribitOptionCandles(
    _symbol: string,
    _timeframe: string,
    _limit = 350,
  ): Promise<CanonicalCandle[] | null> {
    // Strict BYO-Broker Mode: unauthenticated public Deribit API scraping retired.
    return null;
  }

  public syncOptionChainStrikesToStore(chain: OptionChainSnapshot): void {
    if (!chain?.strikes || chain.strikes.length === 0) return;
    const batch: Record<string, InstrumentTickerSnapshot> = {};
    const now = chain.updatedAtMs || Date.now();
    const isCoinDcxChain = String(chain.provider || '').toUpperCase() === 'COINDCX';
    for (const row of chain.strikes) {
      if (row.call && row.call.symbol && row.call.ltp > 0) {
        const snap: InstrumentTickerSnapshot = {
          instrumentId: row.call.symbol,
          lastPrice: row.call.ltp,
          changeAbs: 0,
          changePercent: 0,
          volume: row.call.volume || 0,
          isPartial: false,
          updatedAtMs: now,
        };
        batch[row.call.symbol] = snap;
        batch[`OPTION:${row.call.symbol}`] = { ...snap, instrumentId: `OPTION:${row.call.symbol}` };
        if (isCoinDcxChain) {
          batch[`COINDCX:OPTIONS:${row.call.symbol}`] = {
            ...snap,
            instrumentId: `COINDCX:OPTIONS:${row.call.symbol}`,
          };
        }
        recordOptionStrikeMeta(row.call.symbol, row.call.iv || 50, row.call.ltp);
      }
      if (row.put && row.put.symbol && row.put.ltp > 0) {
        const snap: InstrumentTickerSnapshot = {
          instrumentId: row.put.symbol,
          lastPrice: row.put.ltp,
          changeAbs: 0,
          changePercent: 0,
          volume: row.put.volume || 0,
          isPartial: false,
          updatedAtMs: now,
        };
        batch[row.put.symbol] = snap;
        batch[`OPTION:${row.put.symbol}`] = { ...snap, instrumentId: `OPTION:${row.put.symbol}` };
        if (isCoinDcxChain) {
          batch[`COINDCX:OPTIONS:${row.put.symbol}`] = {
            ...snap,
            instrumentId: `COINDCX:OPTIONS:${row.put.symbol}`,
          };
        }
        recordOptionStrikeMeta(row.put.symbol, row.put.iv || 50, row.put.ltp);
      }
    }

    // Bridge active FYERS NSE option chart symbol (e.g. NIFTY26D0125700CE) to matching chain strike quote
    const activeSym = (useAppStore.getState().selectedSymbol || '').trim().toUpperCase();
    const activeInstId = useAppStore.getState().selectedInstrumentId || '';
    if (activeSym && isOptionSymbolLike(activeSym, activeInstId)) {
      const activeMeta = getOptionStrikeMeta(activeSym);
      if (activeMeta?.ltp && activeMeta.ltp > 0) {
        batch[activeSym] = {
          instrumentId: activeInstId || activeSym,
          lastPrice: activeMeta.ltp,
          changeAbs: 0,
          changePercent: 0,
          volume: 0,
          isPartial: false,
          updatedAtMs: now,
        };
        if (activeInstId) {
          batch[activeInstId] = batch[activeSym];
        }
      }
    }

    queueMicrotask(() => {
      const store = useAppStore.getState();
      store.setBatchTickerSnapshots(batch);
      store.syncPaperOptionsFromChain?.(chain);
    });
  }

  private inFlightOptionChains = new Map<string, Promise<OptionChainSnapshot>>();
  private inFlightOptionWallScans = new Map<string, Promise<import('../types/market').OptionWallScanResponse>>();
  private optionWallScanCache = new Map<
    string,
    { atMs: number; data: import('../types/market').OptionWallScanResponse }
  >();

  public async fetchOptionChain(params: {
    underlying?: string;
    provider?: string;
    expiry?: string;
    spotPrice?: number;
    spot_price?: number;
  }): Promise<OptionChainSnapshot> {
    const underlying = (params.underlying || 'BTC').toUpperCase().replace(/(?:USDT|USD)$/i, '');
    let provider = (params.provider || 'COINDCX').toUpperCase();
    // Strictly allow ONLY NSE / FYERS and COINDCX
    if (provider !== 'NSE' && provider !== 'FYERS' && provider !== 'COINDCX') {
      provider = 'COINDCX';
    }
    const passedSpot = params.spotPrice ?? params.spot_price;
    if (isSimulationModeActive()) {
      const simSpot = sharedSimulationFeedEngine.getSyntheticQuote(underlying, underlying).lastPrice;
      return {
        underlying,
        provider,
        spotPrice: typeof passedSpot === 'number' && passedSpot > 0 ? passedSpot : simSpot,
        spotChange24hPct: 0,
        status: 'UNAVAILABLE',
        statusReason: 'Option Chain requires a connected broker — exit Simulation Mode and connect FYERS/CoinDCX.',
        coverageStatus: 'UNAVAILABLE',
        availableExpiries: [],
        availableExpiriesMeta: [],
        selectedExpiry: '',
        dte: 0,
        strikes: [],
        totalCallOi: 0,
        totalPutOi: 0,
        pcrRatio: 0,
        maxPainStrike: null,
        updatedAtMs: Date.now(),
        source: 'SIMULATION_SYNTHETIC',
        dataProvenance: 'UNAVAILABLE',
        isStale: false,
      };
    }

    const dedupKey = `${provider}::${underlying}::${params.expiry || ''}`;
    const existingFlight = this.inFlightOptionChains.get(dedupKey);
    if (existingFlight) {
      return existingFlight;
    }

    const requestPromise = (async (): Promise<OptionChainSnapshot> => {
    let result: OptionChainSnapshot | null = null;
    if (window.insiderview?.options?.chain) {
      try {
        result = await window.insiderview.options.chain({
          ...params,
          underlying,
          provider,
          ...(typeof passedSpot === 'number' && Number.isFinite(passedSpot) ? { spot_price: passedSpot } : {}),
        });
      } catch (err) {
        console.warn('Option chain IPC failed, falling back to cloud BYO vault:', err);
      }
    }

    // Desktop Electron Cloud-BYO Fallback: when user connected FYERS, Dhan, Upstox, or Delta via
    // Cloud Broker Hub (instead of legacy local Desktop FYERS settings), local Electron IPC returns
    // UNAVAILABLE — seamlessly fall back to authenticated /api/brokers/option-chain using their own vault!
    const needsCloudByoFallback =
      !window.insiderview?.__isWebRuntime &&
      (!result || result.status === 'UNAVAILABLE' || !Array.isArray(result.strikes) || result.strikes.length === 0);
    if (needsCloudByoFallback) {
      try {
        const isNse = provider === 'NSE' || provider === 'FYERS';
        const { isFamilyAuthorizedForData } = await import('./byoFeedPolicy');
        const cloudAuthorized = isNse
          ? isFamilyAuthorizedForData('INDIAN')
          : isFamilyAuthorizedForData('COINDCX') || isFamilyAuthorizedForData('DELTA');
        if (cloudAuthorized) {
          const { DEFAULT_CLOUD_SYNC_URL } = await import('./cloudSyncClient');
          const st = sharedCloudSyncClient.getState();
          const workerBase = (st.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
          let bearer = st.token
            ? await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => st.token)
            : null;
          if (workerBase && bearer) {
            const qs = new URLSearchParams({ underlying, provider });
            if (params.expiry) qs.set('expiry', String(params.expiry).trim());
            if (typeof passedSpot === 'number' && Number.isFinite(passedSpot) && passedSpot > 0) {
              qs.set('spot_price', String(passedSpot));
            }
            const doFetch = (tok: string) =>
              fetch(`${workerBase}/api/brokers/option-chain?${qs.toString()}`, {
                headers: { Accept: 'application/json', Authorization: `Bearer ${tok}` },
                cache: 'no-store',
              });
            let res = await doFetch(bearer);
            if (res.status === 401 && st.refreshToken) {
              const refreshed = await sharedCloudSyncClient.refreshSession().catch(() => null);
              if (refreshed && refreshed !== bearer) {
                bearer = refreshed;
                res = await doFetch(bearer);
              }
            }
            const cloudSnap = (await res.json().catch(() => null)) as OptionChainSnapshot | null;
            if (
              res.ok &&
              cloudSnap &&
              typeof cloudSnap === 'object' &&
              Array.isArray(cloudSnap.strikes) &&
              (cloudSnap.strikes.length > 0 || !result)
            ) {
              result = cloudSnap;
            }
          }
        }
      } catch {
        // Keep local result on transient cloud error
      }
    }

    if (result) {
      this.syncOptionChainStrikesToStore(result);
      return result;
    }

    const spot = typeof passedSpot === 'number' && passedSpot > 0 ? passedSpot : 0;
    return {
      underlying,
      provider,
      spotPrice: spot,
      spotChange24hPct: 0,
      status: 'UNAVAILABLE',
      statusReason: 'Options chain unavailable for this underlying from the configured provider.',
      coverageStatus: 'UNAVAILABLE',
      availableExpiries: [],
      availableExpiriesMeta: [],
      selectedExpiry: '',
      dte: 0,
      strikes: [],
      totalCallOi: 0,
      totalPutOi: 0,
      pcrRatio: 0,
      maxPainStrike: null,
      updatedAtMs: Date.now(),
      source: 'NONE',
      dataProvenance: 'UNAVAILABLE',
      isStale: false,
    };
    })().finally(() => {
      this.inFlightOptionChains.delete(dedupKey);
    });

    this.inFlightOptionChains.set(dedupKey, requestPromise);
    return requestPromise;
  }

  public async fetchLiveQuotes(
    symbols?: string[],
  ): Promise<
    Record<
      string,
      {
        key: string;
        instrumentId: string;
        symbol: string;
        lastPrice: number;
        changeAbs: number;
        changePercent: number;
        volume: number;
        source: string;
        updatedAtMs: number;
      }
    >
  > {
    if (isSimulationModeActive()) {
      const out: Record<
        string,
        {
          key: string;
          instrumentId: string;
          symbol: string;
          lastPrice: number;
          changeAbs: number;
          changePercent: number;
          volume: number;
          source: string;
          updatedAtMs: number;
        }
      > = {};
      for (const raw of symbols ?? []) {
        const clean = String(raw || '').trim();
        if (!clean) continue;
        const q = sharedSimulationFeedEngine.getSyntheticQuote(clean, clean);
        const symPart = clean.split(':').pop() || clean;
        out[clean] = {
          key: clean,
          instrumentId: clean,
          symbol: symPart.toUpperCase(),
          lastPrice: q.lastPrice,
          changeAbs: q.changeAbs ?? 0,
          changePercent: q.changePercent,
          volume: q.volume,
          source: 'SIMULATION_SYNTHETIC',
          updatedAtMs: q.updatedAtMs,
        };
      }
      return out;
    }
    try {
      if (window.insiderview?.quotes?.batch) {
        const res = await window.insiderview.quotes.batch({ symbols });
        if (res && res.quotes && typeof res.quotes === 'object') {
          return res.quotes;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchLiveQuotes error:', err);
    }
    return {};
  }

  public async fetchNseTopMovers(params?: {
    universe?: string;
    limit?: number;
  }): Promise<import('../types/market').NseTopMoversResponse> {
    const universe = params?.universe || 'NIFTY';
    const limit = params?.limit ?? 10;
    try {
      if (window.insiderview?.scanner?.nseMovers) {
        return await window.insiderview.scanner.nseMovers({ universe, limit });
      }
    } catch (err) {
      console.warn('[BackendClient] fetchNseTopMovers error:', err);
    }
    return {
      universe,
      limit,
      gainers: [],
      losers: [],
      status: 'UNAVAILABLE',
      source: 'NSE_PUBLIC_LIVE',
      updatedAtMs: Date.now(),
      error: 'Unable to fetch NSE Top 10 Gainers & Losers right now.',
    };
  }

  public async fetchOptionWallScan(params?: {
    market?: 'ALL' | 'NSE' | 'CRYPTO';
    thresholdPct?: number;
    wallFilter?: string;
    forceRefresh?: boolean;
  }): Promise<import('../types/market').OptionWallScanResponse> {
    const market = (params?.market || 'ALL') as 'ALL' | 'NSE' | 'CRYPTO';
    const thresholdPct = Math.max(0.1, Math.min(15.0, Number(params?.thresholdPct ?? 1.0) || 1.0));
    const wallFilter = (params?.wallFilter || 'ALL').toUpperCase();
    const forceRefresh = Boolean(params?.forceRefresh);
    const cacheKey = `${market}::${thresholdPct.toFixed(2)}::${wallFilter}`;
    const cached = this.optionWallScanCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.atMs < 15_000) {
      return cached.data;
    }
    const existingFlight = this.inFlightOptionWallScans.get(cacheKey);
    if (!forceRefresh && existingFlight) {
      return existingFlight;
    }
    const flightPromise = (async (): Promise<import('../types/market').OptionWallScanResponse> => {
    try {
      if (window.insiderview?.scanner?.optionWalls) {
        const ipcParams = forceRefresh
          ? { market, thresholdPct, wallFilter, forceRefresh: true }
          : { market, thresholdPct, wallFilter };
        const ipcWalls = await window.insiderview.scanner.optionWalls(ipcParams);
        const isWebBridge =
          typeof window !== 'undefined' && Boolean(window.insiderview?.__isWebRuntime);
        if (ipcWalls && Array.isArray(ipcWalls.results) && (ipcWalls.results.length > 0 || isWebBridge)) {
          if (ipcWalls.results.length > 0) {
            this.optionWallScanCache.set(cacheKey, { atMs: Date.now(), data: ipcWalls });
          }
          return ipcWalls;
        }
      }
    } catch {
      // Fall back to existing options:chain IPC when Electron main / backend hasn't been restarted yet
    }

    try {
      const nseUniverse = [
        'NIFTY',
        'BANKNIFTY',
        'FINNIFTY',
        'MIDCPNIFTY',
        'RELIANCE',
        'TCS',
        'HDFCBANK',
        'ICICIBANK',
        'INFY',
        'SBIN',
      ];
      const cryptoUniverse = ['BTC', 'ETH', 'SOL'];
      const targets: Array<{ sym: string; provider: 'NSE' | 'COINDCX'; mkt: 'NSE' | 'CRYPTO' }> = [];
      if (market === 'ALL' || market === 'NSE') {
        for (const sym of nseUniverse) targets.push({ sym, provider: 'NSE', mkt: 'NSE' });
      }
      if (market === 'ALL' || market === 'CRYPTO') {
        for (const sym of cryptoUniverse) targets.push({ sym, provider: 'COINDCX', mkt: 'CRYPTO' });
      }

      const settled: Array<import('../types/market').OptionWallScanItem> = [];
      for (let i = 0; i < targets.length; i += 4) {
        const chunk = targets.slice(i, i + 4);
        const chains = await Promise.all(
          chunk.map(async (t) => {
            try {
              const chain = await this.fetchOptionChain({
                underlying: t.sym,
                provider: t.provider,
              });
              return { target: t, chain };
            } catch {
              return null;
            }
          }),
        );
        for (const entry of chains) {
          if (!entry?.chain || entry.chain.status === 'UNAVAILABLE') continue;
          const { chain, target } = entry;
          const spot = Number(chain.spotPrice);
          if (!Number.isFinite(spot) || spot <= 0) continue;

          const wallDefs: Array<{
            type: import('../types/market').OptionWallType;
            label: string;
            strike: number | null | undefined;
          }> = [
            { type: 'OI_SUPPORT', label: 'OI Support', strike: chain.putGammaWallStrike },
            { type: 'OI_RESISTANCE', label: 'OI Resistance', strike: chain.callGammaWallStrike },
            { type: 'GEX_PUT_WALL', label: 'GEX Put Wall', strike: chain.putGexWallStrike },
            { type: 'GEX_CALL_WALL', label: 'GEX Call Wall', strike: chain.callGexWallStrike },
          ];
          const allWalls: import('../types/market').OptionWallMatch[] = [];
          for (const w of wallDefs) {
            if (typeof w.strike === 'number' && Number.isFinite(w.strike) && w.strike > 0) {
              const distPct = Math.abs(w.strike - spot) / spot * 100;
              allWalls.push({
                type: w.type,
                label: w.label,
                strike: Number(w.strike.toFixed(2)),
                distancePct: Number(distPct.toFixed(3)),
                signedDistancePct: Number((((w.strike - spot) / spot) * 100).toFixed(3)),
              });
            }
          }
          if (allWalls.length === 0) continue;
          allWalls.sort((a, b) => a.distancePct - b.distancePct);
          const matchedWalls = allWalls.filter((w) => w.distancePct <= thresholdPct);
          const focusWall =
            wallFilter !== 'ALL'
              ? allWalls.find((w) => w.type === wallFilter) ?? null
              : allWalls[0] ?? null;
          const proximityStatus: 'AT_WALL' | 'NEAR_WALL' | 'WATCH' =
            !focusWall
              ? 'WATCH'
              : focusWall.distancePct <= 0.35
                ? 'AT_WALL'
                : focusWall.distancePct <= thresholdPct
                  ? 'NEAR_WALL'
                  : 'WATCH';
          settled.push({
            underlying: chain.underlying || target.sym,
            market: target.mkt,
            provider: chain.provider || target.provider,
            spotPrice: Number(spot.toFixed(2)),
            spotChange24hPct: Number((chain.spotChange24hPct || 0).toFixed(2)),
            selectedExpiry: chain.selectedExpiry || '',
            dte: chain.dte,
            pcrRatio: Number((chain.pcrRatio || 0).toFixed(2)),
            maxPainStrike: chain.maxPainStrike,
            oiSupportStrike: chain.putGammaWallStrike ?? null,
            oiResistanceStrike: chain.callGammaWallStrike ?? null,
            gexPutWallStrike: chain.putGexWallStrike ?? null,
            gexCallWallStrike: chain.callGexWallStrike ?? null,
            netGexUsd: Number(chain.netGexUsd || 0),
            nearestWallType: focusWall ? focusWall.type : null,
            nearestWallLabel: focusWall ? focusWall.label : null,
            nearestWallStrike: focusWall ? focusWall.strike : null,
            nearestDistancePct: focusWall ? focusWall.distancePct : 999,
            proximityStatus,
            matchedWalls:
              wallFilter !== 'ALL'
                ? matchedWalls.filter((w) => w.type === wallFilter)
                : matchedWalls,
            allWalls,
            dataProvenance: chain.dataProvenance || 'EXCHANGE_REAL',
          });
        }
      }

      settled.sort(
        (a, b) =>
          (a.proximityStatus !== 'WATCH' ? 0 : 1) - (b.proximityStatus !== 'WATCH' ? 0 : 1) ||
          (a.nearestDistancePct ?? 999) - (b.nearestDistancePct ?? 999),
      );

      if (settled.length > 0) {
        const result: import('../types/market').OptionWallScanResponse = {
          market,
          wallFilter,
          thresholdPct,
          summary: {
            scannedCount: settled.length,
            matchedCount: settled.filter((r) => r.proximityStatus !== 'WATCH').length,
            atOiSupport: settled.filter((r) => r.matchedWalls.some((w) => w.type === 'OI_SUPPORT')).length,
            atOiResistance: settled.filter((r) => r.matchedWalls.some((w) => w.type === 'OI_RESISTANCE')).length,
            atGexPutWall: settled.filter((r) => r.matchedWalls.some((w) => w.type === 'GEX_PUT_WALL')).length,
            atGexCallWall: settled.filter((r) => r.matchedWalls.some((w) => w.type === 'GEX_CALL_WALL')).length,
          },
          results: settled,
          updatedAtMs: Date.now(),
        };
        if (this.optionWallScanCache.size >= 12) {
          const oldest = this.optionWallScanCache.keys().next().value;
          if (oldest !== undefined) this.optionWallScanCache.delete(oldest);
        }
        this.optionWallScanCache.set(cacheKey, { atMs: Date.now(), data: result });
        return result;
      }
    } catch (err) {
      console.warn('[BackendClient] fetchOptionWallScan fallback error:', err);
    }

    return {
      market,
      wallFilter,
      thresholdPct,
      summary: {
        scannedCount: 0,
        matchedCount: 0,
        atOiSupport: 0,
        atOiResistance: 0,
        atGexPutWall: 0,
        atGexCallWall: 0,
      },
      results: [],
      updatedAtMs: Date.now(),
      error: 'Unable to scan NSE & Crypto option chain walls right now.',
    };
    })().finally(() => {
      if (this.inFlightOptionWallScans.get(cacheKey) === flightPromise) {
        this.inFlightOptionWallScans.delete(cacheKey);
      }
    });
    this.inFlightOptionWallScans.set(cacheKey, flightPromise);
    return flightPromise;
  }

  public async fetchFiiDiiFlow(params?: {
    days?: number;
    refresh?: boolean;
  }): Promise<import('../types/market').FiiDiiFlowResponse> {
    const days = Math.max(5, Math.min(60, Math.round(Number(params?.days ?? 15) || 15)));
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.fiiDii) {
        return await window.insiderview.scanner.fiiDii({ days, refresh });
      }
    } catch (err) {
      console.warn('[BackendClient] fetchFiiDiiFlow failed:', err);
    }
    return {
      days,
      latestCashDate: null,
      latestFnoDate: null,
      latestCash: null,
      latestParticipants: [],
      summary: {
        cashSessionCount: 0,
        fnoSessionCount: 0,
        fiiIdxFutLongPct: 0,
        fiiIdxFutBias: 'NEUTRAL',
        fiiIdxFutNet: 0,
        fiiIdxFutNetChange: 0,
        diiIdxFutNet: 0,
        clientIdxFutLongPct: 0,
        fii5dCashNetCr: 0,
        dii5dCashNetCr: 0,
      },
      history: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE FII/DII data service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchSectorRotation(params?: {
    timeframe?: '1D' | '1W' | '1M';
    refresh?: boolean;
  }): Promise<import('../types/market').SectorRotationResponse> {
    const tf = params?.timeframe || '1D';
    const timeframe: '1D' | '1W' | '1M' = tf === '1W' || tf === '1M' ? tf : '1D';
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.sectorRotation) {
        return await window.insiderview.scanner.sectorRotation({ timeframe, refresh });
      }
    } catch (err) {
      console.warn('[BackendClient] fetchSectorRotation failed:', err);
    }
    return {
      timeframe,
      benchmark: {
        index: 'NIFTY 50',
        last: 0,
        pct1d: 0,
        pct1w: 0,
        pct1m: 0,
        pct1y: 0,
        advances: 0,
        declines: 0,
      },
      summary: {
        totalSectors: 0,
        inflowCount: 0,
        outflowCount: 0,
        topInflowSector: null,
        topOutflowSector: null,
      },
      sectors: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE Sector Rotation service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchFoBuildupScan(params?: {
    horizon?: '1D' | '5D';
    bucketFilter?: string;
    scope?: string;
    refresh?: boolean;
  }): Promise<import('../types/market').FoBuildupScanResponse> {
    const horizon: '1D' | '5D' = params?.horizon === '5D' ? '5D' : '1D';
    const bucketFilter = (params?.bucketFilter || 'ALL').toUpperCase();
    const scope = (params?.scope || 'ALL').toUpperCase();
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.foBuildup) {
        return await window.insiderview.scanner.foBuildup({
          horizon,
          bucketFilter,
          scope,
          refresh,
        });
      }
    } catch (err) {
      console.warn('[BackendClient] fetchFoBuildupScan failed:', err);
    }
    return {
      horizon,
      bucketFilter,
      scope,
      tradeDate: null,
      baseDate: null,
      summary: {
        totalCount: 0,
        longBuildupCount: 0,
        shortCoveringCount: 0,
        shortBuildupCount: 0,
        longUnwindingCount: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE F&O Buildup service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchDeliveryScan(params?: {
    universe?: 'FO' | 'ALL';
    minDelivPct?: number;
    minVolRatio?: number;
    signalFilter?: string;
    refresh?: boolean;
  }): Promise<import('../types/market').DeliveryScanResponse> {
    const universe: 'FO' | 'ALL' = params?.universe === 'ALL' ? 'ALL' : 'FO';
    const minDelivPct = Math.max(10, Math.min(99, Number(params?.minDelivPct ?? 50) || 50));
    const minVolRatio = Math.max(0.1, Math.min(20, Number(params?.minVolRatio ?? 1.0) || 1.0));
    const signalFilter = (params?.signalFilter || 'ALL').toUpperCase();
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.delivery) {
        return await window.insiderview.scanner.delivery({
          universe,
          minDelivPct,
          minVolRatio,
          signalFilter,
          refresh,
        });
      }
    } catch (err) {
      console.warn('[BackendClient] fetchDeliveryScan failed:', err);
    }
    return {
      universe,
      minDelivPct,
      minVolRatio,
      signalFilter,
      tradeDate: null,
      baselineDays: 0,
      summary: {
        scannedCount: 0,
        matchedCount: 0,
        strongAccumulationCount: 0,
        highDeliveryCount: 0,
        distributionCount: 0,
        avgDelivPct: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE Delivery scanner service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchFoBanMwpl(params?: {
    viewFilter?: import('../types/market').FoBanViewFilter;
    sortBy?: import('../types/market').FoBanSortBy;
    refresh?: boolean;
  }): Promise<import('../types/market').FoBanMwplResponse> {
    const viewFilter = params?.viewFilter || 'ALL_WATCHLIST';
    const sortBy: import('../types/market').FoBanSortBy =
      params?.sortBy === 'OI_SPURT' ? 'OI_SPURT' : 'MWPL_PCT';
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.foBan) {
        return await window.insiderview.scanner.foBan({
          viewFilter,
          sortBy,
          refresh,
        });
      }
    } catch (err) {
      console.warn('[BackendClient] fetchFoBanMwpl failed:', err);
    }
    return {
      viewFilter,
      sortBy,
      banTradeDate: null,
      mwplDate: null,
      bannedSymbols: [],
      summary: {
        totalScripts: 0,
        bannedCount: 0,
        possibleEntrantCount: 0,
        nearBanExitCount: 0,
        oiSpurtsCount: 0,
        topSpurtSymbol: null,
        topSpurtPct: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE F&O Ban & MWPL service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchEventCalendar(params?: {
    windowDays?: 7 | 15 | 30;
    universe?: 'ALL' | 'FO';
    categoryFilter?: import('../types/market').EventCalendarCategory;
    refresh?: boolean;
  }): Promise<import('../types/market').CorporateEventsResponse> {
    const windowDays = params?.windowDays === 7 || params?.windowDays === 15 ? params.windowDays : 30;
    const universe: 'ALL' | 'FO' = params?.universe === 'FO' ? 'FO' : 'ALL';
    const categoryFilter = params?.categoryFilter || 'ALL';
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.events) {
        return await window.insiderview.scanner.events({
          windowDays,
          universe,
          categoryFilter,
          refresh,
        });
      }
    } catch (err) {
      console.warn('[BackendClient] fetchEventCalendar failed:', err);
    }
    return {
      windowDays,
      universe,
      categoryFilter,
      summary: {
        totalCount: 0,
        foCount: 0,
        criticalCount: 0,
        resultsCount: 0,
        corpActionCount: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE Event Calendar service right now.',
      updatedAtMs: Date.now(),
    };
  }

  private economicNewsCache: import('../chart-engine/economic-news').EconomicNewsFeedResponse | null = null;
  private economicNewsInflight: Promise<import('../chart-engine/economic-news').EconomicNewsFeedResponse> | null = null;

  public async fetchEconomicNews(params?: {
    refresh?: boolean;
  }): Promise<import('../chart-engine/economic-news').EconomicNewsFeedResponse> {
    const refresh = Boolean(params?.refresh);
    const cacheTtlMs =
      this.economicNewsCache && this.economicNewsCache.items.length > 0 ? 10 * 60_000 : 20_000;
    if (
      !refresh &&
      this.economicNewsCache &&
      Date.now() - this.economicNewsCache.updatedAtMs < cacheTtlMs
    ) {
      return this.economicNewsCache;
    }
    if (!refresh && this.economicNewsInflight) {
      return this.economicNewsInflight;
    }

    const req = (async (): Promise<import('../chart-engine/economic-news').EconomicNewsFeedResponse> => {
      try {
        if (window.insiderview?.scanner?.economicNews) {
          const res = await window.insiderview.scanner.economicNews({ refresh });
          if (res && Array.isArray(res.items)) {
            this.economicNewsCache = res;
            return res;
          }
        }
      } catch {
        // Non-fatal: renderer falls back to official published macro schedule
      }
      const fallback: import('../chart-engine/economic-news').EconomicNewsFeedResponse = {
        items: [],
        source: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
      };
      this.economicNewsCache = fallback;
      return fallback;
    })();

    this.economicNewsInflight = req;
    try {
      return await req;
    } finally {
      if (this.economicNewsInflight === req) {
        this.economicNewsInflight = null;
      }
    }
  }

  private cotReportCache: import('../chart-engine/cot-report').CotReportFeedResponse | null = null;
  private cotReportInflight: Promise<import('../chart-engine/cot-report').CotReportFeedResponse> | null = null;

  public async fetchCotReport(params?: {
    refresh?: boolean;
  }): Promise<import('../chart-engine/cot-report').CotReportFeedResponse> {
    const refresh = Boolean(params?.refresh);
    const cacheTtlMs =
      this.cotReportCache && this.cotReportCache.markets.length > 0 ? 30 * 60_000 : 20_000;
    if (
      !refresh &&
      this.cotReportCache &&
      Date.now() - this.cotReportCache.updatedAtMs < cacheTtlMs
    ) {
      return this.cotReportCache;
    }
    if (!refresh && this.cotReportInflight) {
      return this.cotReportInflight;
    }

    const req = (async (): Promise<import('../chart-engine/cot-report').CotReportFeedResponse> => {
      try {
        if (window.insiderview?.scanner?.cotReport) {
          const res = await window.insiderview.scanner.cotReport({ refresh });
          if (res && Array.isArray(res.markets) && res.markets.length > 0) {
            this.cotReportCache = res;
            return res;
          }
        }
      } catch {
        // Fall through to Edge proxy & public CFTC Open Data API
      }

      // Web & fallback path: Cloudflare Worker Edge proxy (authenticated if signed in)
      try {
        const { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } = await import('./cloudSyncClient');
        const st = sharedCloudSyncClient.getState();
        const base = (st.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
        const token = String(
          (st.refreshToken
            ? await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => null)
            : st.token) ||
            st.token ||
            '',
        ).trim();
        if (base && token) {
          const qs = refresh ? '?refresh=true' : '';
          const r = await fetch(`${base}/api/scanner/cot-report${qs}`, {
            headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          });
          if (r.ok) {
            const json = (await r.json()) as import('../chart-engine/cot-report').CotReportFeedResponse;
            if (json && Array.isArray(json.markets) && json.markets.length > 0) {
              this.cotReportCache = json;
              return json;
            }
          }
        }
      } catch {
        // Fall through to direct public CFTC API
      }

      // Broker-independent direct public CFTC Socrata Open Data API fallback
      try {
        const { fetchDirectPublicCftcCotReport } = await import('../chart-engine/cot-report');
        const direct = await fetchDirectPublicCftcCotReport();
        if (direct && direct.markets.length > 0) {
          this.cotReportCache = direct;
          return direct;
        }
      } catch {
        // Non-fatal: returns unavailable state with 20s retry cooldown
      }

      const fallback: import('../chart-engine/cot-report').CotReportFeedResponse = {
        markets: [],
        latestReportDate: null,
        source: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
      };
      this.cotReportCache = fallback;
      return fallback;
    })();

    this.cotReportInflight = req;
    try {
      return await req;
    } finally {
      if (this.cotReportInflight === req) {
        this.cotReportInflight = null;
      }
    }
  }

  public async fetchOrderflowScanner(params?: {
    market?: 'CRYPTO' | 'NSE';
    signalFilter?: import('../types/market').ScannerOrderflowPrefs['signalFilter'];
    refresh?: boolean;
  }): Promise<import('../types/market').OrderflowScannerResponse> {
    const market = params?.market === 'NSE' ? 'NSE' : 'CRYPTO';
    const signalFilter = params?.signalFilter || 'ALL';
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.orderflow) {
        return await window.insiderview.scanner.orderflow({
          market,
          signalFilter,
          refresh,
        });
      }
    } catch (err) {
      console.warn('[BackendClient] fetchOrderflowScanner failed:', err);
    }
    return {
      market,
      signalFilter,
      updatedAt: new Date().toISOString(),
      items: [],
      summary: {
        scannedCount: 0,
        signalsCount: 0,
        bullishCount: 0,
        bearishCount: 0,
        nseRecordedCandles: 0,
        nseRecordedSymbols: 0,
      },
      status: 'EMPTY',
    };
  }

  public async fetchSupportedOptionsUnderlyings(provider?: string): Promise<{
    provider?: string;
    supportedUnderlyings: string[];
    allSupported: Record<string, string[]>;
    timestampMs: number;
  }> {
    let prov = (provider || 'COINDCX').toUpperCase();
    if (prov !== 'NSE' && prov !== 'FYERS') {
      prov = 'COINDCX';
    }

    const coinDcxUnderlyings = ['BTC', 'ETH', 'SOL', 'XRP', 'AVAX', 'TRX', 'HYPE'];
    const nseUnderlyings = [
      'NIFTY',
      'BANKNIFTY',
      'FINNIFTY',
      'MIDCPNIFTY',
      'NIFTYNXT50',
      'RELIANCE',
      'TCS',
      'HDFCBANK',
      'ICICIBANK',
      'INFY',
      'SBIN',
      'BHARTIARTL',
      'ITC',
      'TATAMOTORS',
      'MARUTI',
      'BAJFINANCE',
      'LT',
    ];
    const allSupported: Record<string, string[]> = {
      COINDCX: coinDcxUnderlyings,
      NSE: nseUnderlyings,
      FYERS: nseUnderlyings,
      EXNESS: [],
      EXNESS_API: [],
    };

    const isNseProv = prov.includes('NSE') || prov.includes('FYERS');
    return {
      provider: prov,
      supportedUnderlyings:
        allSupported[prov] ||
        (isNseProv
          ? nseUnderlyings
          : []),
      allSupported,
      timestampMs: Date.now(),
    };
  }

  public async searchFyersOptions(params?: {
    search?: string;
    underlying?: string;
    limit?: number;
  }): Promise<{
    totalMatches: number;
    count: number;
    totalCatalog: number;
    instruments: any[];
  }> {
    let result: {
      totalMatches?: number;
      count?: number;
      totalCatalog?: number;
      instruments?: any[];
    } | null = null;

    if (window.insiderview?.fyers?.searchOptions) {
      try {
        result = await window.insiderview.fyers.searchOptions(params);
      } catch {
        result = null;
      }
    }

    const items = Array.isArray(result?.instruments) ? result.instruments : [];
    for (const item of items) {
      if (item && item.symbol && item.strike && item.optionType) {
        recordOptionContractMeta(item.symbol, {
          underlying: String(item.underlying || item.baseCurrency || 'NIFTY'),
          underlyingSpotSymbol: item.underlyingSpotSymbol
            ? String(item.underlyingSpotSymbol)
            : undefined,
          strike: Number(item.strike),
          optionType: item.optionType === 'PUT' ? 'PUT' : 'CALL',
          expiryMs: typeof item.expiryMs === 'number' ? item.expiryMs : null,
          provider: 'FYERS',
        });
      }
    }

    return {
      totalMatches: typeof result?.totalMatches === 'number' ? result.totalMatches : items.length,
      count: typeof result?.count === 'number' ? result.count : items.length,
      totalCatalog: typeof result?.totalCatalog === 'number' ? result.totalCatalog : items.length,
      instruments: items,
    };
  }

  /**
   * Opens (or switches to) an Option Strike chart directly from a Paper Trading
   * / Profit & Loss row, preferring live FYERS NSE F&O contracts when available.
   */
  public async openOptionStrikeChart(params: {
    symbol: string;
    instrumentId?: string;
    exchange?: string;
    currency?: string;
    optionDetails?: OptionPositionMeta | null;
    referenceLtp?: number;
  }): Promise<void> {
    const optMeta = extractPaperOptionDisplay(params.symbol, params.optionDetails);
    if (!optMeta.isOption || optMeta.strike === null || !optMeta.optionTag) return;

    const underlying = optMeta.underlying.toUpperCase();
    const strike = optMeta.strike;
    const optionTag = optMeta.optionTag;
    const optionType = optMeta.optionType || (optionTag === 'PE' ? 'PUT' : 'CALL');
    const expiryMs = optMeta.expiryMs ?? params.optionDetails?.expiryMs ?? null;
    const isIndian =
      params.currency === 'INR' ||
      isIndianOptionUnderlying(underlying) ||
      isIndianOptionSymbol(params.optionDetails?.contractSymbol || params.symbol, params.instrumentId);

    let finalSymbol = (params.optionDetails?.contractSymbol || '').trim().toUpperCase();
    if (!finalSymbol || !isOptionSymbolLike(finalSymbol)) {
      if (isOptionSymbolLike(params.symbol, params.instrumentId)) {
        finalSymbol = params.symbol.trim().toUpperCase();
      } else if (isIndian) {
        const expDate = expiryMs ? new Date(expiryMs) : new Date(Date.now() + 7 * 86400000);
        const dd = String(expDate.getUTCDate()).padStart(2, '0');
        const mm = String(expDate.getUTCMonth() + 1).padStart(2, '0');
        const yyyy = expDate.getUTCFullYear();
        finalSymbol = `OPTIDX${underlying}${dd}-${mm}-${yyyy}${optionTag}${strike.toFixed(2)}`;
      } else {
        finalSymbol = params.symbol.trim().toUpperCase();
      }
    }

    let finalInstrumentId = buildOptionChartInstrumentId(
      finalSymbol,
      isIndian ? 'FYERS' : 'COINDCX',
    );
    let resolvedInstrument: any | null = null;

    if (isIndian) {
      try {
        const strikeToken = Number.isInteger(strike) ? String(strike) : String(strike);
        const searchRes = await this.searchFyersOptions({
          search: `${underlying} ${strikeToken} ${optionTag}`,
          underlying,
          limit: 25,
        });
        if (searchRes.instruments.length > 0) {
          const targetDay = expiryMs ? new Date(expiryMs).toISOString().slice(0, 10) : null;
          const exactExpiryMatch = searchRes.instruments.find((inst) => {
            if (!targetDay) return true;
            if (typeof inst.expiryMs === 'number' && inst.expiryMs > 0) {
              if (Math.abs(inst.expiryMs - (expiryMs || 0)) < 86_400_000) return true;
              return new Date(inst.expiryMs).toISOString().slice(0, 10) === targetDay;
            }
            return false;
          });
          const picked = exactExpiryMatch || searchRes.instruments[0];
          if (picked?.id && picked?.symbol) {
            resolvedInstrument = picked;
            finalInstrumentId = picked.id;
            finalSymbol = picked.symbol;
          }
        }
      } catch {
        // Fallback to constructed option contract symbol cleanly
      }
    }

    const refLtp =
      typeof params.referenceLtp === 'number' && Number.isFinite(params.referenceLtp) && params.referenceLtp > 0
        ? params.referenceLtp
        : params.optionDetails?.lastExchangeQuote;
    const refIv = params.optionDetails?.iv ?? (isIndian ? 16 : 50);

    if (!resolvedInstrument) {
      recordOptionContractMeta(finalInstrumentId, {
        underlying,
        strike,
        optionType,
        expiryMs,
        provider: isIndian ? 'FYERS' : 'COINDCX',
      });
    }
    recordOptionStrikeMeta(finalSymbol, refIv, refLtp);

    const store = useAppStore.getState();
    if (resolvedInstrument && !store.instruments.some((i) => i.id === resolvedInstrument.id)) {
      useAppStore.setState((prev) => ({
        instruments: [...prev.instruments, resolvedInstrument],
      }));
    }

    const curTf = store.activeTimeframe || '5m';
    const preferredOptionTf = ['1D', '1d', '1W', '1w', '1M', '12M'].includes(curTf)
      ? '5m'
      : curTf;

    // In Web Browser: open option strike chart in a native new browser tab instead of replacing the current chart
    if (typeof window !== 'undefined' && Boolean(window.insiderview?.__isWebRuntime)) {
      const { openChartInNewBrowserTab } = await import('../utils/webWorkspaceTab');
      if (
        openChartInNewBrowserTab({
          instrumentId: finalInstrumentId,
          symbol: finalSymbol,
          timeframe: preferredOptionTf,
          exchange: isIndian ? 'FYERS' : 'COINDCX',
        })
      ) {
        return;
      }
    }

    const existingTab = useAppStore
      .getState()
      .chartTabs.find(
        (t) =>
          t.tabType !== 'option-chain' &&
          t.tabType !== 'scanner' &&
          (t.instrumentId === finalInstrumentId || t.symbol.toUpperCase() === finalSymbol.toUpperCase()),
      );
    if (existingTab) {
      useAppStore.getState().setActiveChartTab(existingTab.id);
      if (['1D', '1d', '1W', '1w', '1M', '12M'].includes(existingTab.timeframe)) {
        useAppStore.getState().setActiveTimeframe('5m');
      }
      return;
    }

    useAppStore.getState().addChartTab({
      symbol: finalSymbol,
      instrumentId: finalInstrumentId,
      title: finalSymbol,
      timeframe: preferredOptionTf,
      chartType: 'candlestick',
      exchange: isIndian ? 'FYERS' : 'COINDCX',
    });
  }

  public async getExnessConfig(): Promise<ExnessConfigView | null> {
    if (!window.insiderview?.exness?.getConfig) {
      return null;
    }
    return window.insiderview.exness.getConfig();
  }

  public async saveExnessConfig(payload: Partial<ExnessConfigPayload>): Promise<ExnessConfigView | null> {
    if (!window.insiderview?.exness?.saveConfig) {
      return null;
    }
    return window.insiderview.exness.saveConfig(payload);
  }

  public async testExnessConnection(
    payload?: Partial<ExnessConfigPayload>,
  ): Promise<ExnessConnectionTestResult> {
    if (!window.insiderview?.exness?.testConnection) {
      return {
        success: false,
        state: 'UNAVAILABLE',
        message: 'Exness contextBridge is not available',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.exness.testConnection(payload);
  }

  public async disconnectExness(): Promise<ExnessConfigView | null> {
    this.invalidateBrokerCache('EXNESS');
    sharedExnessDirectChartStream.stopAll();
    void purgeCachedWebCandlesByBroker('EXNESS');
    if (!window.insiderview?.exness?.disconnect) {
      return null;
    }
    return window.insiderview.exness.disconnect();
  }

  public async getFyersConfig(): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.getConfig) {
      return null;
    }
    return window.insiderview.fyers.getConfig();
  }

  public async saveFyersConfig(payload: Partial<FyersConfigPayload>): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.saveConfig) {
      return null;
    }
    return window.insiderview.fyers.saveConfig(payload);
  }

  public async testFyersConnection(
    payload?: Partial<FyersConfigPayload>,
  ): Promise<FyersConnectionTestResult> {
    if (!window.insiderview?.fyers?.testConnection) {
      return {
        success: false,
        message: 'FYERS contextBridge is not available',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.fyers.testConnection(payload);
  }

  public async startFyersBrowserLogin(
    payload?: Partial<FyersConfigPayload>,
  ): Promise<FyersConnectionTestResult> {
    if (!window.insiderview?.fyers?.browserLogin) {
      return {
        success: false,
        message: 'FYERS Browser Login requires the Desktop app bridge.',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.fyers.browserLogin(payload);
  }

  public async completeFyersAuthCode(
    payload: Partial<FyersConfigPayload> & { authCodeOrUrl: string },
  ): Promise<FyersConnectionTestResult> {
    if (!window.insiderview?.fyers?.completeAuthCode) {
      return {
        success: false,
        message: 'FYERS auth code exchange requires the Desktop app bridge.',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.fyers.completeAuthCode(payload);
  }

  public async disconnectFyers(): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.disconnect) {
      return null;
    }
    return window.insiderview.fyers.disconnect();
  }

  // =========================================================================
  // Phase 6 Declarative Scanner & Unified Alert Engine Client APIs (ISTS-6.5)
  // =========================================================================

  public async fetchPythonScripts(): Promise<import('../types/market').PythonScriptListResponse> {
    try {
      if (window.insiderview?.scripts?.list) {
        const raw = await window.insiderview.scripts.list();
        return {
          templates: Array.isArray(raw?.templates) ? raw.templates : [],
          scripts: Array.isArray(raw?.scripts) ? raw.scripts : [],
        };
      }
    } catch (err) {
      console.warn('[BackendClient] fetchPythonScripts failed:', err);
    }
    return { templates: [], scripts: [] };
  }

  public async savePythonScript(payload: {
    id?: string;
    name: string;
    mode: 'indicator' | 'backtest';
    overlay?: boolean;
    description?: string;
    code: string;
  }): Promise<{
    ok: boolean;
    script?: import('../types/market').PythonScriptDefinition;
    scripts: import('../types/market').PythonScriptDefinition[];
  }> {
    try {
      if (window.insiderview?.scripts?.save) {
        const raw = await window.insiderview.scripts.save(payload);
        return {
          ok: Boolean(raw?.ok ?? (raw as unknown as { status?: string })?.status === 'OK'),
          script: raw?.script,
          scripts: Array.isArray(raw?.scripts) ? raw.scripts : [],
        };
      }
    } catch (err) {
      console.warn('[BackendClient] savePythonScript failed:', err);
    }
    return { ok: false, scripts: [] };
  }

  public async deletePythonScript(
    scriptId: string,
  ): Promise<{ ok: boolean; deletedId: string; scripts: import('../types/market').PythonScriptDefinition[] }> {
    try {
      if (window.insiderview?.scripts?.remove) {
        const raw = await window.insiderview.scripts.remove(scriptId);
        return {
          ok: Boolean(raw?.ok ?? (raw as unknown as { status?: string })?.status === 'OK'),
          deletedId: raw?.deletedId || scriptId,
          scripts: Array.isArray(raw?.scripts) ? raw.scripts : [],
        };
      }
    } catch (err) {
      console.warn('[BackendClient] deletePythonScript failed:', err);
    }
    return { ok: false, deletedId: scriptId, scripts: [] };
  }

  public async runPythonScript(
    payload: {
      code: string;
      candles: Array<{
        openTimeMs: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume: number;
        buyVolume?: number;
        sellVolume?: number;
      }>;
      symbol?: string;
      timeframe?: string;
      instrumentId?: string;
      mode?: 'indicator' | 'backtest';
      initialCapital?: number;
      feeBps?: number;
      slippageBps?: number;
      startTimeMs?: number;
      endTimeMs?: number;
      lookbackDays?: number;
      signal?: AbortSignal;
    },
    signalArg?: AbortSignal,
  ): Promise<import('../types/market').PythonScriptRunResponse> {
    const { signal: payloadSignal, ...serializablePayload } = payload;
    const signal = signalArg ?? payloadSignal;
    const checkAborted = () => {
      if (signal?.aborted) {
        const abortErr = new Error('Script run aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
    };
    const runLocally = async (): Promise<import('../types/market').PythonScriptRunResponse> => {
      checkAborted();
      let effectiveCandles = Array.isArray(payload.candles) ? payload.candles : [];
      if (effectiveCandles.length === 0) {
        const endMs =
          typeof payload.endTimeMs === 'number' && Number.isFinite(payload.endTimeMs)
            ? payload.endTimeMs
            : Date.now();
        const lookbackMs =
          typeof payload.lookbackDays === 'number' && payload.lookbackDays > 0
            ? payload.lookbackDays * 86_400_000
            : 30 * 86_400_000;
        const startMs =
          typeof payload.startTimeMs === 'number' && Number.isFinite(payload.startTimeMs)
            ? payload.startTimeMs
            : endMs - lookbackMs;
        try {
          const fetched = await this.fetchCandles({
            instrumentId: payload.instrumentId || payload.symbol || 'BTCUSDT',
            symbol: payload.symbol || 'BTCUSDT',
            timeframe: (payload.timeframe || '1h') as import('../types/market').Timeframe,
            limit: 2000,
            startTimeMs: startMs,
            endTimeMs: endMs,
          });
          checkAborted();
          if (Array.isArray(fetched?.candles) && fetched.candles.length > 0) {
            effectiveCandles = fetched.candles
              .filter((c) => c.openTimeMs >= startMs && c.openTimeMs <= endMs)
              .map((c) => ({
                openTimeMs: c.openTimeMs,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volume,
                buyVolume: c.buyVolume,
                sellVolume: c.sellVolume,
              }));
            if (effectiveCandles.length === 0) {
              effectiveCandles = fetched.candles.map((c) => ({
                openTimeMs: c.openTimeMs,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volume,
                buyVolume: c.buyVolume,
                sellVolume: c.sellVolume,
              }));
            }
          }
        } catch (err) {
          if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) throw err;
          // Fall back to active store candles if history fetch fails
        }
        checkAborted();
        if (effectiveCandles.length === 0) {
          const storeCandles = useAppStore.getState().candles;
          if (Array.isArray(storeCandles) && storeCandles.length > 0) {
            effectiveCandles = storeCandles.map((c) => ({
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              buyVolume: c.buyVolume,
              sellVolume: c.sellVolume,
            }));
          }
        }
      }

      checkAborted();
      const { runLocalPythonStrategy } = await import('../chart-engine/local-python-strategy-engine');
      checkAborted();
      return runLocalPythonStrategy({
        code: payload.code,
        candles: effectiveCandles,
        symbol: payload.symbol,
        timeframe: payload.timeframe,
        mode: payload.mode,
        initialCapital: payload.initialCapital,
        feeBps: payload.feeBps,
        slippageBps: payload.slippageBps,
      });
    };

    try {
      checkAborted();
      if (window.insiderview?.scripts?.run) {
        if ((this as { _pythonSidecarUnavailable?: boolean })._pythonSidecarUnavailable) {
          return await runLocally();
        }
        const raw = await window.insiderview.scripts.run(serializablePayload);
        checkAborted();
        const statusStr = String((raw as { status?: string } | null)?.status || '').toUpperCase();
        const isZeroServerDisabled =
          !raw?.ok &&
          (statusStr === 'UNAVAILABLE' ||
            String(raw?.error || '').toLowerCase().includes('zero-server local mode'));
        if (!isZeroServerDisabled) {
          return {
            ok: Boolean(raw?.ok),
            error: raw?.error,
            symbol: raw?.symbol || payload.symbol || 'BTCUSDT',
            timeframe: raw?.timeframe || payload.timeframe || '1h',
            candleCount: typeof raw?.candleCount === 'number' ? raw.candleCount : payload.candles.length,
            elapsedMs: raw?.elapsedMs,
            startTimeSec: raw?.startTimeSec,
            endTimeSec: raw?.endTimeSec,
            plots: Array.isArray(raw?.plots) ? raw.plots : [],
            markers: Array.isArray(raw?.markers) ? raw.markers : [],
            logs: Array.isArray(raw?.logs) ? raw.logs : [],
            backtest: raw?.backtest ?? null,
          };
        }
        (this as { _pythonSidecarUnavailable?: boolean })._pythonSidecarUnavailable = true;
        return await runLocally();
      }
      return await runLocally();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      return await runLocally();
    }
  }

  public async fetchAiConfig(): Promise<import('../types/market').AiConfigStatus> {
    try {
      if (window.insiderview?.ai?.getConfig) {
        const raw = await window.insiderview.ai.getConfig();
        return {
          hasApiKey: Boolean(raw?.hasApiKey),
          maskedKey: typeof raw?.maskedKey === 'string' ? raw.maskedKey : '',
          model: typeof raw?.model === 'string' && raw.model ? raw.model : DEFAULT_GEMINI_MODEL,
          defaultMode: raw?.defaultMode === 'api' && raw?.hasApiKey ? 'api' : 'normal',
          supportedModels:
            Array.isArray(raw?.supportedModels) && raw.supportedModels.length > 0
              ? raw.supportedModels
              : [...DEFAULT_GEMINI_MODELS],
        };
      }
    } catch (err) {
      console.warn('[BackendClient] fetchAiConfig failed:', err);
    }
    return {
      hasApiKey: false,
      maskedKey: '',
      model: DEFAULT_GEMINI_MODEL,
      defaultMode: 'normal',
      supportedModels: [...DEFAULT_GEMINI_MODELS],
    };
  }

  public async listAiModels(apiKey?: string): Promise<{
    ok: boolean;
    synced: boolean;
    models: string[];
    error?: string;
  }> {
    try {
      if (window.insiderview?.ai?.listModels) {
        const raw = await window.insiderview.ai.listModels(
          apiKey && apiKey.trim() ? { apiKey: apiKey.trim() } : undefined,
        );
        return {
          ok: Boolean(raw?.ok),
          synced: Boolean(raw?.synced),
          models:
            Array.isArray(raw?.models) && raw.models.length > 0
              ? raw.models
              : [...DEFAULT_GEMINI_MODELS],
          error: typeof raw?.error === 'string' ? raw.error : undefined,
        };
      }
    } catch (err) {
      console.warn('[BackendClient] listAiModels failed:', err);
    }
    return { ok: false, synced: false, models: [...DEFAULT_GEMINI_MODELS] };
  }

  public async saveAiConfig(payload: {
    apiKey?: string;
    clearApiKey?: boolean;
    model?: string;
    defaultMode?: 'api' | 'normal';
  }): Promise<import('../types/market').AiConfigStatus & { ok?: boolean }> {
    try {
      if (window.insiderview?.ai?.saveConfig) {
        const raw = await window.insiderview.ai.saveConfig(payload);
        return {
          ok: Boolean(raw?.ok ?? true),
          hasApiKey: Boolean(raw?.hasApiKey),
          maskedKey: typeof raw?.maskedKey === 'string' ? raw.maskedKey : '',
          model: typeof raw?.model === 'string' && raw.model ? raw.model : payload.model || DEFAULT_GEMINI_MODEL,
          defaultMode: raw?.defaultMode === 'api' ? 'api' : 'normal',
          supportedModels:
            Array.isArray(raw?.supportedModels) && raw.supportedModels.length > 0
              ? raw.supportedModels
              : [...DEFAULT_GEMINI_MODELS],
        };
      }
    } catch (err) {
      console.warn('[BackendClient] saveAiConfig failed:', err);
    }
    return {
      ok: false,
      hasApiKey: false,
      maskedKey: '',
      model: payload.model || DEFAULT_GEMINI_MODEL,
      defaultMode: payload.defaultMode || 'normal',
    };
  }

  public async sendAiChat(payload: {
    message: string;
    mode?: 'auto' | 'api' | 'normal';
    apiKey?: string;
    model?: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    imageBase64?: string;
    imageMimeType?: string;
    audioBase64?: string;
    audioMimeType?: string;
    chartContext?: {
      symbol?: string;
      timeframe?: string;
      chartType?: string;
      candleCount?: number;
      activeIndicators?: string[];
      marketTapeText?: string;
      liveSnapshotText?: string;
      positionsSummary?: string;
      journalSummary?: string;
    };
  }): Promise<import('../types/market').AiChatResponse> {
    if (payload.mode === 'normal') {
      try {
        const { answerOfflineInsiderviewQuestion } = await import('../utils/offlineAiKnowledge');
        return answerOfflineInsiderviewQuestion(payload.message, payload.chartContext);
      } catch (err) {
        console.warn('[BackendClient] Failed to lazy-load offlineAiKnowledge:', err);
        return {
          ok: false,
          modeUsed: 'normal',
          reply: 'Offline assistant knowledge module failed to load. Please retry or reload.',
          suggestedCode: null,
          suggestedMode: 'indicator',
          error: 'Offline module unavailable',
        };
      }
    }
    try {
      if (window.insiderview?.ai?.chat) {
        const raw = await window.insiderview.ai.chat(payload);
        return {
          ok: Boolean(raw?.ok ?? !raw?.error),
          reply: typeof raw?.reply === 'string' ? raw.reply : '',
          modeUsed: raw?.modeUsed === 'api' ? 'api' : 'normal',
          suggestedCode: typeof raw?.suggestedCode === 'string' ? raw.suggestedCode : null,
          suggestedMode: raw?.suggestedMode === 'backtest' ? 'backtest' : 'indicator',
          followUps: Array.isArray(raw?.followUps) ? raw.followUps : undefined,
          requiresApiKey: Boolean((raw as { requiresApiKey?: boolean } | null)?.requiresApiKey),
          blockedBySecurity: Boolean(raw?.blockedBySecurity),
          error: typeof raw?.error === 'string' ? raw.error : undefined,
        };
      }
    } catch (err) {
      console.warn('[BackendClient] sendAiChat failed:', err);
    }
    return {
      ok: false,
      modeUsed: 'normal',
      reply: 'Unable to reach AI Assistant backend service right now.',
      suggestedCode: null,
      suggestedMode: 'indicator',
      error: 'Network error',
    };
  }
}

export const backendClient = new BackendCommunicationClient();
