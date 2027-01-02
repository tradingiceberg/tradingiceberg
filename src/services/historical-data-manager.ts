import type {
  CandleCoverageMetadata,
  CanonicalCandle,
  DataGap,
  FootprintAvailability,
  FootprintCandle,
  FootprintLiveUpdateEvent,
  Timeframe,
} from '../types/market';
import {
  getNominalTimeframeDurationSec,
  isCandleSeriesContinuous,
  isForexMarketClosedAt,
  isSecondsTimeframe,
  isTickTimeframe,
  parseTimeframeInput,
} from '../utils/timeframe';
import { backendClient } from './backend-client';
import { resolveBrokerQueueKey, sharedBrokerRequestQueue } from './brokerRequestQueue';
import {
  isExness24x7CryptoCfd,
  isExnessDirectEligibleInstrument,
  resolveExnessBaseTimeframeForTarget,
} from './exness/exnessDirectChartStream';
import { resolveCacheBrokerId } from '../mobile/webHistoryCache';
import { sharedLicenseManager } from './licenseManager';
import { isSimulationModeActive } from './simulationFeedEngine';
import { isSameInstrumentId } from './cloudSyncClient';
import type { HardwareProfileBudgets } from '../utils/frameRateLimiter';
import {
  isExnessDirectCandleSource,
  isMt5CandleSource,
  isQuoteOrLiveCandleSource,
  makeLiveRollupCandleSource,
  mergeCandlePreservingRange,
} from '../utils/candle-merge';
import {
  alignLocalCandleBucketOpenMs,
  getCandidateFinerSourceTimeframes,
  resampleCanonicalCandlesLocally,
  resolveLocalResampleSchedule,
} from '../utils/local-candle-resampler';

export interface HistoricalDataManagerConfig {
  initialLimit: number;
  pageSize: number;
  prefetchThresholdBars: number;
  maxActiveCandles: number;
  maxCachedSeries: number;
  footprintInitialLimit: number;
  footprintPageSize: number;
  maxActiveFootprintCandles: number;
}

export const FOOTPRINT_LOOKBACK_DAYS = 30;
export const FOOTPRINT_LOOKBACK_MS = FOOTPRINT_LOOKBACK_DAYS * 86_400_000;

export function computeThirtyDayBarBudget(timeframe: string, maxBars = 45_000): number {
  const tfSec = Math.max(1, getNominalTimeframeDurationSec(timeframe) ?? 60);
  const raw = Math.ceil(FOOTPRINT_LOOKBACK_MS / (tfSec * 1000)) + 4;
  return Math.max(30, Math.min(maxBars, raw));
}

export const DEFAULT_HISTORICAL_DATA_CONFIG: Readonly<HistoricalDataManagerConfig> = {
  initialLimit: 350,
  pageSize: 350,
  prefetchThresholdBars: 120,
  maxActiveCandles: 50000,
  maxCachedSeries: 32,
  footprintInitialLimit: 750,
  footprintPageSize: 500,
  maxActiveFootprintCandles: 50000,
};

export interface HistoricalSeriesWindow {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  candles: CanonicalCandle[];
  gaps: DataGap[];
  coverage: CandleCoverageMetadata | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  liveCandle: CanonicalCandle | null;
  isLoadingMore: boolean;
  consecutiveEmptyOlderPages?: number;
  maxActiveCandles?: number;
  /** Copy-on-write flag: set true once `candles` array reference has been exposed to UI/Zustand. */
  candlesShared?: boolean;
  lastError: string | null;
  lastErrorAtMs?: number;
  lastAccessedAtMs: number;
  fetchedAtMs?: number;
  /** Event timestamp of last authoritative fetch or contiguous live tick applied to this series. */
  lastLiveSyncAtMs?: number;
  /** Set true when background live ticks rolled a bar or saw a brief intrabar silence; triggers silent 1-hop tail reconcile. */
  needsTailReconcile?: boolean;
  /** Set true when a silence gap crossed a bar boundary so no synthetic gap candle was fabricated; forces delta refresh on switch. */
  hasUnfilledLiveGap?: boolean;
}

export interface FootprintSeriesWindow {
  key: string;
  candles: FootprintCandle[];
  availability: FootprintAvailability | null;
  hasMoreBefore: boolean;
  isLoadingMore: boolean;
  lastAccessedAtMs: number;
}

export interface HistoricalPageResult {
  candles: CanonicalCandle[];
  gaps: DataGap[];
  coverage: CandleCoverageMetadata | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  addedCount: number;
  evictedCount: number;
  fetchDurationMs: number;
  error: string | null;
  needsTailReconcile?: boolean;
}

function resolveInitialLiveSyncAtMs(
  candles: readonly CanonicalCandle[],
  tfMs: number,
  nowMs: number,
): number {
  if (candles.length === 0) return nowMs;
  const tailMs = candles[candles.length - 1].openTimeMs;
  if (tailMs > 0 && tailMs <= nowMs && nowMs <= tailMs + Math.max(tfMs * 2, 120_000)) {
    return nowMs;
  }
  return tailMs > 0 ? tailMs : nowMs;
}

function mergeSortedCandles(
  older: readonly CanonicalCandle[],
  newer: readonly CanonicalCandle[],
): CanonicalCandle[] {
  const byTime = new Map<number, CanonicalCandle>();
  for (const c of older) {
    if (Number.isFinite(c.openTimeMs) && c.openTimeMs > 0) {
      byTime.set(c.openTimeMs, mergeCandlePreservingRange(byTime.get(c.openTimeMs), c));
    }
  }
  for (const c of newer) {
    if (Number.isFinite(c.openTimeMs) && c.openTimeMs > 0) {
      byTime.set(c.openTimeMs, mergeCandlePreservingRange(byTime.get(c.openTimeMs), c));
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

function mergeDataGaps(existing: readonly DataGap[], incoming: readonly DataGap[]): DataGap[] {
  if (incoming.length === 0) return [...existing];
  const byRange = new Map<string, DataGap>();
  for (const g of existing) {
    byRange.set(`${g.gapStartMs}:${g.gapEndMs}`, g);
  }
  for (const g of incoming) {
    byRange.set(`${g.gapStartMs}:${g.gapEndMs}`, g);
  }
  return Array.from(byRange.values()).sort((a, b) => a.gapStartMs - b.gapStartMs);
}

/**
 * Centralized Smart Historical Data Manager.
 *
 * Keeps full history on SQLite/backend while bounding active RAM per `(instrument, timeframe)`
 * to `maxActiveCandles` with LRU eviction across series, visible-range protection,
 * live-candle protection, and automatic backward pagination/prefetch.
 */
const ADJACENT_TIMEFRAME_MAP: Record<string, readonly Timeframe[]> = {
  '1m': ['5m', '15m'],
  '3m': ['5m', '15m'],
  '5m': ['15m', '1h'],
  '15m': ['1h', '4h'],
  '30m': ['15m', '1h'],
  '1h': ['15m', '4h'],
  '2h': ['1h', '4h'],
  '4h': ['1h', '1D'],
  '6h': ['1h', '1D'],
  '8h': ['1h', '1D'],
  '12h': ['1h', '1D'],
  '1d': ['4h', '1W'],
  '1w': ['1D', '1M'],
  '1mo': ['1D', '1W'],
};

export function getAdjacentTimeframes(timeframe: string): Timeframe[] {
  const raw = String(timeframe || '').trim();
  if (!raw || isSecondsTimeframe(raw) || isTickTimeframe(raw)) {
    return [];
  }
  const parsed = parseTimeframeInput(raw);
  const canonical = parsed?.canonical ?? raw;
  const lookupKey = canonical === '1M' ? '1mo' : canonical.toLowerCase();
  const mapped = ADJACENT_TIMEFRAME_MAP[lookupKey];
  if (!mapped) return [];
  return mapped.filter((tf) => tf !== canonical);
}

function detectRateLimitCooldownMs(message: string | null | undefined): number | null {
  if (!message) return null;
  if (!/(?:\b429\b|too many requests|rate[- ]?limit|cooling down|paused until)/i.test(message)) {
    return null;
  }
  const secMatch = /(\d+)\s*s(?:\s+remaining|\b)/i.exec(message);
  if (secMatch) {
    const sec = Number(secMatch[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.max(2_000, Math.min(15_000, sec * 1_000));
    }
  }
  return 6_000;
}

export class HistoricalDataManager {
  private readonly config: HistoricalDataManagerConfig;
  private readonly seriesMap = new Map<string, HistoricalSeriesWindow>();
  private readonly footprintMap = new Map<string, FootprintSeriesWindow>();
  private readonly inFlightInitialLoads = new Map<string, Promise<HistoricalPageResult>>();
  private readonly inFlightCandleLoads = new Map<string, Promise<HistoricalPageResult>>();
  private readonly inFlightTailReconciles = new Map<
    string,
    Promise<{ updatedWindow: boolean; candles: CanonicalCandle[] | null }>
  >();
  private readonly inFlightFootprintLoads = new Map<string, Promise<FootprintCandle[]>>();
  private readonly initialLoadSeq = new Map<string, number>();
  private readonly pendingLiveUpdates = new Map<string, { candle: CanonicalCandle; completed?: CanonicalCandle; receivedAtMs: number }>();
  private readonly providerRateLimitUntilMs = new Map<string, number>();
  private idlePrewarmTimer: ReturnType<typeof setTimeout> | null = null;
  private idlePrewarmAbort: AbortController | null = null;
  private idlePrewarmVisibilityCleanup: (() => void) | null = null;
  private idlePrewarmSeq = 0;
  private hoverPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
  private hoverPrefetchAbort: AbortController | null = null;
  private hoverPrefetchSeq = 0;
  private totalEvictedCandles = 0;
  private totalPaginationRequests = 0;

  constructor(config: Partial<HistoricalDataManagerConfig> = {}) {
    this.config = { ...DEFAULT_HISTORICAL_DATA_CONFIG, ...config };
  }

  public getConfig(): Readonly<HistoricalDataManagerConfig> {
    return this.config;
  }

  public applyHardwareProfileBudgets(budgets: HardwareProfileBudgets): void {
    this.config.initialLimit = budgets.initialCandleLimit;
    this.config.maxActiveCandles = budgets.maxActiveCandles;
    this.config.maxCachedSeries = budgets.maxCachedSeries;
    this.config.prefetchThresholdBars = budgets.prefetchThresholdBars;
    this.evictInactiveSeriesIfNeeded();
  }

  public makeSeriesKey(instrumentIdOrSymbol: string, timeframe: string): string {
    return `${instrumentIdOrSymbol.trim().toUpperCase()}::${timeframe}`;
  }

  /**
   * Wipes all in-memory market-data series windows (invoked on logout or session switch).
   */
  public clearAll(): void {
    this.cancelIdlePrewarm();
    this.cancelHoverPrefetch();
    this.seriesMap.clear();
    this.footprintMap.clear();
    this.inFlightInitialLoads.clear();
    this.inFlightCandleLoads.clear();
    this.inFlightTailReconciles.clear();
    this.inFlightFootprintLoads.clear();
    this.pendingLiveUpdates.clear();
    this.providerRateLimitUntilMs.clear();
  }

  /**
   * Selectively removes in-memory market-data series belonging to a disconnected broker family.
   */
  public clearBrokerSeries(brokerIdOrFamily: string): number {
    const targetBroker = resolveCacheBrokerId(brokerIdOrFamily);
    let removed = 0;
    for (const [k, win] of Array.from(this.seriesMap.entries())) {
      if (resolveCacheBrokerId(win.instrumentId) === targetBroker) {
        this.seriesMap.delete(k);
        this.pendingLiveUpdates.delete(k);
        removed += 1;
      }
    }
    for (const k of Array.from(this.footprintMap.keys())) {
      const bare = k.startsWith('inner::') ? k.slice('inner::'.length) : k;
      const instPart = bare.split('::')[0] || '';
      if (resolveCacheBrokerId(instPart) === targetBroker) {
        this.footprintMap.delete(k);
      }
    }
    return removed;
  }

  /**
   * Non-destructive read of the active RAM series window (NEVER evicts or deletes the entry).
   * Use on hot live-tick paths, reset-view checks, and chart-type switches so active pagination
   * state (`hasMoreBefore`, `candles`) is never wiped mid-session.
   */
  public peekSeriesWindow(
    instrumentIdOrSymbol: string,
    timeframe: string,
  ): HistoricalSeriesWindow | null {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const exact = this.seriesMap.get(key);
    if (exact) return exact;
    if (instrumentIdOrSymbol.includes(':')) {
      const tfSuffix = `::${timeframe}`;
      for (const [k, entry] of this.seriesMap.entries()) {
        if (!k.endsWith(tfSuffix)) continue;
        const prefix = k.slice(0, -tfSuffix.length);
        if (prefix.includes(':') && isSameInstrumentId(prefix, instrumentIdOrSymbol)) {
          return entry;
        }
      }
    }
    return null;
  }

  /**
   * Stale-While-Revalidate non-destructive read for instant timeframe switching.
   *
   * 1. Direct RAM hit (`0ms`): returns warm continuous cached candles for exact `(instrumentId, timeframe)`.
   * 2. Local RAM Base Resample (`< 3ms`): if the exact TF is not cached yet, derives an immediate
   *    SWR preview directly from any warm, fresh, continuous finer timeframe (`1m`/`5m`/`15m`/`1h`/`1D`)
   *    already resident in RAM — zero IPC, zero spinner, zero flicker — while `loadInitialWindow`
   *    silently hydrates full historical depth in the background!
   */
  public peekSwrSeriesWindow(
    instrumentIdOrSymbol: string,
    timeframe: string,
    options?: { minDerivedCandles?: number },
  ): HistoricalSeriesWindow | null {
    const isWindowFreshAndContinuous = (
      candidate: HistoricalSeriesWindow | undefined,
      candidateTf: string,
    ): candidate is HistoricalSeriesWindow => {
      if (!candidate || candidate.candles.length === 0) return false;
      const isExnessDirectSeries =
        isExnessDirectCandleSource(candidate.candles[candidate.candles.length - 1]?.source) ||
        isExnessDirectCandleSource(candidate.candles[0]?.source) ||
        isMt5CandleSource(candidate.candles[candidate.candles.length - 1]?.source) ||
        isMt5CandleSource(candidate.candles[0]?.source);
      const isContinuous =
        isExnessDirectSeries ||
        isCandleSeriesContinuous(
          candidate.candles,
          candidateTf,
          instrumentIdOrSymbol,
          candidate.gaps,
        );
      if (!isContinuous) return false;
      const tfSec = getNominalTimeframeDurationSec(candidateTf) ?? 60;
      const tfMs = tfSec * 1000;
      const nowMs = Date.now();
      const latestCandleMs = candidate.candles[candidate.candles.length - 1].openTimeMs;
      const isForex =
        instrumentIdOrSymbol.toUpperCase().startsWith('EXNESS') ||
        instrumentIdOrSymbol.toUpperCase().startsWith('MT5:') ||
        instrumentIdOrSymbol.toUpperCase().includes('FOREX');
      const isClosedForex =
        isForex && isForexMarketClosedAt(nowMs, latestCandleMs, instrumentIdOrSymbol);
      const maxSwrLagMs = Math.min(Math.max(12 * tfMs, 90 * 60_000), 3 * 86_400_000);
      if (latestCandleMs > 0 && !isClosedForex && nowMs - latestCandleMs > maxSwrLagMs) {
        return false;
      }
      return true;
    };

    // 1. Direct exact-timeframe RAM SWR hit (skip to fresher finer-TF preview when exact entry has an unfilled live gap)
    const exactEntry = this.peekSeriesWindow(instrumentIdOrSymbol, timeframe);
    if (exactEntry && isWindowFreshAndContinuous(exactEntry, timeframe) && !exactEntry.hasUnfilledLiveGap) {
      exactEntry.candlesShared = true;
      return exactEntry;
    }

    // 2. Zero-IPC Renderer RAM Base Resample fallback (`< 3ms` instant TF switch preview)
    // Callers like CandlestickChartWorkspace can pass `minDerivedCandles` (e.g. 80) so switching
    // `1h -> 4h` or `1D -> 1W` never flashes a half-empty 12-candle right-side preview followed by a jump.
    const minDerivedCandles = Math.max(5, Math.floor(options?.minDerivedCandles ?? 5));
    const finerCandidates = getCandidateFinerSourceTimeframes(timeframe);
    if (finerCandidates.length === 0) return null;

    let bestDerived: CanonicalCandle[] | null = null;
    let bestSourceEntry: HistoricalSeriesWindow | null = null;
    for (const srcTf of finerCandidates) {
      const srcEntry = this.peekSeriesWindow(instrumentIdOrSymbol, srcTf);
      if (!srcEntry || !isWindowFreshAndContinuous(srcEntry, srcTf)) continue;
      const derived = resampleCanonicalCandlesLocally(
        srcEntry.candles,
        timeframe as Timeframe,
        instrumentIdOrSymbol,
      );
      if (derived.length >= minDerivedCandles && (!bestDerived || derived.length > bestDerived.length)) {
        bestDerived = derived;
        bestSourceEntry = srcEntry;
      }
    }

    if (!bestDerived || !bestSourceEntry) {
      if (exactEntry && isWindowFreshAndContinuous(exactEntry, timeframe)) {
        exactEntry.candlesShared = true;
        return exactEntry;
      }
      return null;
    }

    return {
      key: this.makeSeriesKey(instrumentIdOrSymbol, timeframe),
      instrumentId: bestSourceEntry.instrumentId,
      symbol: bestSourceEntry.symbol,
      timeframe: timeframe as Timeframe,
      candles: bestDerived,
      gaps: [],
      coverage: bestSourceEntry.coverage,
      hasMoreBefore: true,
      hasMoreAfter: false,
      liveCandle: bestDerived[bestDerived.length - 1] ?? null,
      isLoadingMore: false,
      lastError: null,
      lastAccessedAtMs: bestSourceEntry.lastAccessedAtMs,
    };
  }

  public getSeriesWindow(
    instrumentIdOrSymbol: string,
    timeframe: string,
  ): HistoricalSeriesWindow | null {
    let key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    let entry = this.seriesMap.get(key);
    if (!entry && instrumentIdOrSymbol.includes(':')) {
      const tfSuffix = `::${timeframe}`;
      for (const [k, candidate] of this.seriesMap.entries()) {
        if (!k.endsWith(tfSuffix)) continue;
        const prefix = k.slice(0, -tfSuffix.length);
        if (prefix.includes(':') && isSameInstrumentId(prefix, instrumentIdOrSymbol)) {
          key = k;
          entry = candidate;
          break;
        }
      }
    }
    if (!entry) return null;
    if (entry.hasUnfilledLiveGap) {
      return null;
    }
    const tfSec = getNominalTimeframeDurationSec(timeframe) ?? 60;
    const tfMs = tfSec * 1000;
    const nowMs = Date.now();
    const latestCandleMs =
      entry.candles.length > 0
        ? entry.candles[entry.candles.length - 1].openTimeMs
        : 0;
    const isForex =
      instrumentIdOrSymbol.toUpperCase().startsWith('EXNESS') ||
      instrumentIdOrSymbol.toUpperCase().includes('FOREX');
    const isRecentlyAccessed = nowMs - entry.lastAccessedAtMs < 60_000;
    const isFresh =
      isRecentlyAccessed ||
      (latestCandleMs > 0 &&
        (latestCandleMs >= nowMs - (2 * tfMs + 60_000) ||
          (isForex && isForexMarketClosedAt(nowMs, latestCandleMs, instrumentIdOrSymbol))));
    const isExnessDirectSeries =
      entry.candles.length > 0 &&
      (isExnessDirectCandleSource(entry.candles[entry.candles.length - 1]?.source) ||
        isExnessDirectCandleSource(entry.candles[0]?.source));
    const isContinuous =
      isExnessDirectSeries ||
      isCandleSeriesContinuous(
        entry.candles,
        timeframe,
        instrumentIdOrSymbol,
        entry.gaps,
      );
    if (!isFresh || !isContinuous) {
      this.seriesMap.delete(key);
      return null;
    }
    this.touchSeries(key, entry);
    entry.candlesShared = true;
    return entry;
  }

  public getDiagnostics(): {
    activeSeriesCount: number;
    totalCandlesInRam: number;
    activeFootprintSeriesCount: number;
    totalFootprintCandlesInRam: number;
    totalEvictedCandles: number;
    totalPaginationRequests: number;
  } {
    let totalCandlesInRam = 0;
    for (const s of this.seriesMap.values()) {
      totalCandlesInRam += s.candles.length;
    }
    let totalFootprintCandlesInRam = 0;
    for (const f of this.footprintMap.values()) {
      totalFootprintCandlesInRam += f.candles.length;
    }
    return {
      activeSeriesCount: this.seriesMap.size,
      totalCandlesInRam,
      activeFootprintSeriesCount: this.footprintMap.size,
      totalFootprintCandlesInRam,
      totalEvictedCandles: this.totalEvictedCandles,
      totalPaginationRequests: this.totalPaginationRequests,
    };
  }

  public clear(): void {
    this.cancelIdlePrewarm();
    this.cancelHoverPrefetch();
    this.seriesMap.clear();
    this.footprintMap.clear();
    this.inFlightInitialLoads.clear();
    this.inFlightCandleLoads.clear();
    this.inFlightTailReconciles.clear();
    this.inFlightFootprintLoads.clear();
    this.initialLoadSeq.clear();
    this.pendingLiveUpdates.clear();
    this.providerRateLimitUntilMs.clear();
  }

  public markRateLimitCooldown(instrumentIdOrSymbol?: string, durationMs = 45_000): void {
    const providerKey = this.extractProviderTag(instrumentIdOrSymbol) || '__GLOBAL__';
    const until = Date.now() + Math.max(1_000, durationMs);
    this.providerRateLimitUntilMs.set(providerKey, Math.max(this.providerRateLimitUntilMs.get(providerKey) ?? 0, until));
  }

  public isRateLimitCooldownActive(instrumentIdOrSymbol?: string, nowMs = Date.now()): boolean {
    const globalUntil = this.providerRateLimitUntilMs.get('__GLOBAL__') ?? 0;
    if (globalUntil > nowMs) return true;
    const providerKey = this.extractProviderTag(instrumentIdOrSymbol);
    if (providerKey) {
      return (this.providerRateLimitUntilMs.get(providerKey) ?? 0) > nowMs;
    }
    for (const until of this.providerRateLimitUntilMs.values()) {
      if (until > nowMs) return true;
    }
    return false;
  }

  public clearRateLimitCooldown(instrumentIdOrSymbol?: string): void {
    if (!instrumentIdOrSymbol) {
      this.providerRateLimitUntilMs.clear();
      return;
    }
    const providerKey = this.extractProviderTag(instrumentIdOrSymbol);
    if (providerKey) {
      this.providerRateLimitUntilMs.delete(providerKey);
    }
    this.providerRateLimitUntilMs.delete('__GLOBAL__');
  }

  public isIdlePrewarmPending(): boolean {
    return this.idlePrewarmTimer !== null || (this.idlePrewarmAbort !== null && !this.idlePrewarmAbort.signal.aborted);
  }

  public cancelIdlePrewarm(): void {
    this.idlePrewarmSeq += 1;
    if (this.idlePrewarmTimer !== null) {
      clearTimeout(this.idlePrewarmTimer);
      this.idlePrewarmTimer = null;
    }
    if (this.idlePrewarmVisibilityCleanup) {
      this.idlePrewarmVisibilityCleanup();
      this.idlePrewarmVisibilityCleanup = null;
    }
    if (this.idlePrewarmAbort) {
      this.idlePrewarmAbort.abort();
      this.idlePrewarmAbort = null;
    }
  }

  /**
   * Gently pre-warms 1-2 adjacent timeframes after the active chart stays idle (~2.5s),
   * canceling immediately on symbol/timeframe switch, Replay mode, hidden tabs, or 429 cooldowns.
   */
  public scheduleIdleAdjacentPrewarm(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    delayMs?: number;
    fast?: boolean;
    preferredTimeframes?: readonly Timeframe[];
    isReplayActive?: () => boolean;
    isRateLimitActive?: () => boolean;
  }): () => void {
    this.cancelIdlePrewarm();

    const activeCanonical = parseTimeframeInput(params.timeframe)?.canonical ?? params.timeframe;
    const candidateSet = new Set<Timeframe>();
    for (const tf of getAdjacentTimeframes(params.timeframe)) {
      if (tf !== activeCanonical && !isSecondsTimeframe(tf) && !isTickTimeframe(tf)) {
        candidateSet.add(tf);
      }
    }
    if (Array.isArray(params.preferredTimeframes)) {
      for (const rawTf of params.preferredTimeframes) {
        const tf = String(rawTf || '').trim() as Timeframe;
        if (
          tf &&
          tf !== activeCanonical &&
          !isSecondsTimeframe(tf) &&
          !isTickTimeframe(tf)
        ) {
          candidateSet.add(tf);
        }
      }
    }
    const adjacent = Array.from(candidateSet);
    if (adjacent.length === 0) {
      return () => {};
    }
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!identity) {
      return () => {};
    }
    const brokerQueueKey = resolveBrokerQueueKey(identity);

    const mySeq = this.idlePrewarmSeq;
    const abortCtrl = new AbortController();
    this.idlePrewarmAbort = abortCtrl;
    const waitMs = Math.max(0, params.delayMs ?? 2_500);

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const onVisibilityChange = () => {
        if (document.hidden && this.idlePrewarmSeq === mySeq) {
          this.cancelIdlePrewarm();
        }
      };
      document.addEventListener('visibilitychange', onVisibilityChange);
      this.idlePrewarmVisibilityCleanup = () => {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }

    const shouldSkip = (): boolean => {
      if (abortCtrl.signal.aborted || this.idlePrewarmSeq !== mySeq) return true;
      if (typeof document !== 'undefined' && document.hidden) return true;
      if (params.isReplayActive?.()) return true;
      if (params.isRateLimitActive?.()) return true;
      // Skip if ANY upstream feed is in HTTP 429 rate-limit cooldown or broker queue is throttled
      if (this.isRateLimitCooldownActive()) return true;
      if (sharedBrokerRequestQueue.getThrottleState(brokerQueueKey).throttled) return true;
      return false;
    };

    const run = async () => {
      this.idlePrewarmTimer = null;
      if (shouldSkip() || this.inFlightInitialLoads.size > 0) {
        if (this.idlePrewarmSeq === mySeq) this.cancelIdlePrewarm();
        return;
      }
      const targets = adjacent.slice(0, 2);
      for (let i = 0; i < targets.length; i += 1) {
        const adjTf = targets[i];
        if (shouldSkip()) break;
        if (this.peekSwrSeriesWindow(identity, adjTf)) {
          continue;
        }
        try {
          await this.loadInitialWindow({
            instrumentId: params.instrumentId,
            symbol: params.symbol,
            timeframe: adjTf,
            limit: params.limit,
            staleWhileRevalidate: true,
            priority: 'low',
            ...(params.fast ? { fast: true } : {}),
            signal: abortCtrl.signal,
          });
        } catch {
          // Gentle pre-warm never surfaces errors to active UI
        }
        if (i + 1 < targets.length && !shouldSkip()) {
          await new Promise<void>((resolve) => {
            const onAbort = () => {
              clearTimeout(gapTimer);
              resolve();
            };
            const gapTimer = setTimeout(() => {
              abortCtrl.signal.removeEventListener('abort', onAbort);
              resolve();
            }, 250);
            abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
          });
        }
      }
      if (this.idlePrewarmAbort === abortCtrl) {
        this.idlePrewarmAbort = null;
      }
      if (this.idlePrewarmSeq === mySeq && this.idlePrewarmVisibilityCleanup) {
        this.idlePrewarmVisibilityCleanup();
        this.idlePrewarmVisibilityCleanup = null;
      }
    };

    this.idlePrewarmTimer = setTimeout(() => {
      void run();
    }, waitMs);

    return () => {
      if (this.idlePrewarmSeq === mySeq) {
        this.cancelIdlePrewarm();
      } else {
        abortCtrl.abort();
      }
    };
  }

  public cancelHoverPrefetch(): void {
    this.hoverPrefetchSeq += 1;
    if (this.hoverPrefetchTimer) {
      clearTimeout(this.hoverPrefetchTimer);
      this.hoverPrefetchTimer = null;
    }
    if (this.hoverPrefetchAbort) {
      this.hoverPrefetchAbort.abort();
      this.hoverPrefetchAbort = null;
    }
  }

  /**
   * TradingView-style Hover Pre-Fetching (`150-250ms` head start before click):
   * Debounces pointer hover (default 110ms) and warms a fast 200-bar viewport slice at low priority.
   * Because `sharedBrokerRequestQueue` coalesces identical in-flight requests, clicking 100ms later
   * joins the already-running fetch with zero duplicate broker calls.
   */
  public prefetchSeriesOnHover(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    delayMs?: number;
    limit?: number;
    isReplayActive?: () => boolean;
  }): () => void {
    this.cancelHoverPrefetch();
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const tf = String(params.timeframe || '').trim() as Timeframe;
    if (!identity || !tf || isSecondsTimeframe(tf) || isTickTimeframe(tf)) {
      return () => {};
    }
    if (params.isReplayActive?.() || isSimulationModeActive()) {
      return () => {};
    }
    // 0ms short-circuit when exact series is already warm in RAM
    if (this.peekSeriesWindow(identity, tf)) {
      const existing = this.peekSeriesWindow(identity, tf);
      if (existing && existing.candles.length >= 20 && Date.now() - existing.lastAccessedAtMs < 60_000) {
        return () => {};
      }
    }
    const brokerKey = resolveBrokerQueueKey(identity);
    const brokerDiag = sharedBrokerRequestQueue.getDiagnostics()[brokerKey];
    if (
      this.isRateLimitCooldownActive(identity) ||
      sharedBrokerRequestQueue.getThrottleState(brokerKey).throttled ||
      (brokerKey === 'EXNESS' && Boolean(brokerDiag && (brokerDiag.active > 0 || brokerDiag.queued > 0)))
    ) {
      return () => {};
    }

    const mySeq = this.hoverPrefetchSeq;
    const abortCtrl = new AbortController();
    this.hoverPrefetchAbort = abortCtrl;
    const waitMs = Math.max(0, params.delayMs ?? (brokerKey === 'EXNESS' ? 180 : 110));

    this.hoverPrefetchTimer = setTimeout(() => {
      this.hoverPrefetchTimer = null;
      if (abortCtrl.signal.aborted || this.hoverPrefetchSeq !== mySeq) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (params.isReplayActive?.()) return;
      if (sharedBrokerRequestQueue.getThrottleState(brokerKey).throttled) return;
      // Re-check live Exness queue occupancy and in-flight interactive loads at dispatch time
      const liveDiag = sharedBrokerRequestQueue.getDiagnostics()[brokerKey];
      if (brokerKey === 'EXNESS' && liveDiag && (liveDiag.active > 0 || liveDiag.queued > 0)) return;
      const targetKeyPrefix = `${this.makeSeriesKey(identity, tf)}::`;
      for (const k of this.inFlightInitialLoads.keys()) {
        if (k.startsWith(targetKeyPrefix) && k.endsWith('::high')) {
          return;
        }
      }
      const warmNow = this.peekSeriesWindow(identity, tf);
      if (warmNow && warmNow.candles.length >= 20 && Date.now() - warmNow.lastAccessedAtMs < 60_000) {
        return;
      }

      void this.loadInitialWindow({
        instrumentId: params.instrumentId,
        symbol: params.symbol,
        timeframe: tf,
        limit: params.limit ?? 200,
        staleWhileRevalidate: true,
        priority: 'low',
        ownerId: 'hover-prefetch',
        fast: true,
        signal: abortCtrl.signal,
      }).catch(() => {
        // Hover prefetch never surfaces transient/abort errors
      });
    }, waitMs);

    return () => {
      if (this.hoverPrefetchSeq === mySeq) {
        this.cancelHoverPrefetch();
      } else {
        abortCtrl.abort();
      }
    };
  }

  private touchSeries(key: string, entry: HistoricalSeriesWindow): void {
    entry.lastAccessedAtMs = Date.now();
    this.seriesMap.delete(key);
    this.seriesMap.set(key, entry);
  }

  private evictInactiveSeriesIfNeeded(protectedKey?: string): void {
    while (this.seriesMap.size > this.config.maxCachedSeries) {
      let evicted = false;
      for (const candidateKey of this.seriesMap.keys()) {
        if (candidateKey === protectedKey) continue;
        const removed = this.seriesMap.get(candidateKey);
        if (removed) {
          this.totalEvictedCandles += removed.candles.length;
        }
        this.seriesMap.delete(candidateKey);
        this.footprintMap.delete(candidateKey);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  private getPlanHistoricBarCap(): number | null {
    if (
      sharedLicenseManager.getEffectiveEnforcementMode() === 'permissive' ||
      isSimulationModeActive()
    ) {
      return null;
    }
    return sharedLicenseManager.getMaxHistoricBars();
  }

  /**
   * Trim active candle window to `maxActiveCandles` while protecting `visibleRange`
   * (with a safety buffer) and preserving `liveCandle` separately if right-edge bars are trimmed.
   */
  private enforceWindowBudget(
    entry: HistoricalSeriesWindow,
    visibleRange?: { from: number; to: number } | null,
    options?: { maxActiveCandles?: number; protectLeft?: boolean },
  ): number {
    if (options?.maxActiveCandles && options.maxActiveCandles > (entry.maxActiveCandles ?? 0)) {
      entry.maxActiveCandles = options.maxActiveCandles;
    }
    const rawBudget = Math.max(
      this.config.maxActiveCandles,
      options?.maxActiveCandles ?? entry.maxActiveCandles ?? 0,
    );
    const planCap = this.getPlanHistoricBarCap();
    const budget = planCap !== null ? Math.min(rawBudget, planCap) : rawBudget;
    const excess = entry.candles.length - budget;
    if (excess <= 0) return 0;

    if (planCap !== null && entry.candles.length > planCap) {
      // Strictly keep the most recent `planCap` bars and halt further older backfill
      entry.candles = entry.candles.slice(-planCap);
      entry.hasMoreBefore = false;
      return excess;
    }

    const total = entry.candles.length;
    const buffer = this.config.prefetchThresholdBars;
    const visFrom = visibleRange ? Math.max(0, Math.floor(visibleRange.from) - buffer) : total - 1;
    const visTo = visibleRange ? Math.min(total - 1, Math.ceil(visibleRange.to) + buffer) : total - 1;

    // Trim from the side farthest from the user's visible window
    const distFromLeft = visFrom;
    const distFromRight = total - 1 - visTo;

    let trimLeft = 0;
    let trimRight = 0;

    if (options?.protectLeft) {
      // During backward pagination, never evict the newly prepended older candles on the left
      // and never evict the live right edge if it is still within the protected visible window.
      trimRight = Math.min(excess, Math.max(0, total - 1 - visTo));
    } else if (distFromRight > distFromLeft) {
      // User is viewing older history -> trim newest off-screen candles on the right
      trimRight = Math.min(excess, Math.max(0, total - 1 - visTo));
      const remaining = excess - trimRight;
      if (remaining > 0) {
        trimLeft = Math.min(remaining, Math.max(0, visFrom));
      }
    } else {
      // User is near live tail -> trim oldest off-screen candles on the left
      trimLeft = Math.min(excess, Math.max(0, visFrom));
      const remaining = excess - trimLeft;
      if (remaining > 0) {
        trimRight = Math.min(remaining, Math.max(0, total - 1 - visTo));
      }
    }

    if (trimLeft <= 0 && trimRight <= 0) {
      return 0;
    }

    const startIdx = trimLeft;
    const endIdx = total - trimRight;
    entry.candles = entry.candles.slice(startIdx, endIdx);
    if (trimLeft > 0) {
      entry.hasMoreBefore = true;
    }
    if (trimRight > 0) {
      entry.hasMoreAfter = true;
    }
    const evictedCount = trimLeft + trimRight;
    this.totalEvictedCandles += evictedCount;
    return evictedCount;
  }

  public async loadInitialWindow(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    bypassCache?: boolean;
    staleWhileRevalidate?: boolean;
    priority?: 'high' | 'low';
    ownerId?: string;
    fast?: boolean;
    signal?: AbortSignal;
  }): Promise<HistoricalPageResult> {
    if (params.priority !== 'low') {
      this.cancelIdlePrewarm();
      this.cancelHoverPrefetch();
    }
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    if (params.priority === 'low') {
      // Never let a background hover/idle prefetch compete with or invalidate an active interactive load!
      const highPrefix = `${key}::`;
      for (const k of this.inFlightInitialLoads.keys()) {
        if (k.startsWith(highPrefix) && k.endsWith('::high')) {
          const current = this.seriesMap.get(key);
          return {
            candles: current?.candles ?? [],
            gaps: current?.gaps ?? [],
            coverage: current?.coverage ?? null,
            hasMoreBefore: current?.hasMoreBefore ?? false,
            hasMoreAfter: current?.hasMoreAfter ?? false,
            addedCount: 0,
            evictedCount: 0,
            fetchDurationMs: 0,
            error: current?.lastError ?? null,
          };
        }
      }
    }
    if (params.signal?.aborted) {
      const current = this.seriesMap.get(key);
      return {
        candles: current?.candles ?? [],
        gaps: current?.gaps ?? [],
        coverage: current?.coverage ?? null,
        hasMoreBefore: current?.hasMoreBefore ?? false,
        hasMoreAfter: current?.hasMoreAfter ?? false,
        addedCount: 0,
        evictedCount: 0,
        fetchDurationMs: 0,
        error: current?.lastError ?? null,
      };
    }

    // Ensure higher timeframes (including custom multi-day/week/month) load deep 3+ year windows immediately
    const parsedTf = parseTimeframeInput(params.timeframe);
    const minThreeYearLimit =
      parsedTf?.unit === 'D'
        ? Math.max(50, Math.ceil(1_150 / parsedTf.count))
        : parsedTf?.unit === 'W'
          ? Math.max(24, Math.ceil(260 / parsedTf.count))
          : parsedTf?.unit === 'M'
            ? Math.max(12, Math.ceil(120 / parsedTf.count))
            : this.config.initialLimit;
    const minTargetFloor = parsedTf?.unit === 'M' && parsedTf.count >= 3 ? 12 : 50;
    const targetLimit = Math.max(
      minTargetFloor,
      params.limit ?? Math.max(this.config.initialLimit, minThreeYearLimit),
    );

    // Instant Cache-First Return: If the series window is already in memory and satisfies any requested limit,
    // return it immediately (0ms latency), allowing chart and timeframe to switch instantaneously!
    if (!params.bypassCache) {
      const existing = this.seriesMap.get(key);
      if (existing && existing.candles.length > 0) {
        const baseMinBars =
          parsedTf?.unit === 'M'
            ? parsedTf.count >= 3
              ? 4
              : 12
            : parsedTf?.unit === 'W'
              ? Math.max(6, Math.min(20, Math.ceil(20 / parsedTf.count)))
              : 20;
        const minUnboundedBars = Math.min(targetLimit, baseMinBars);
        const isTinyTruncatedWindow =
          existing.hasMoreBefore &&
          existing.candles.length <= 10 &&
          targetLimit >= 50;
        const isExnessDirectSeries =
          isExnessDirectCandleSource(existing.candles[existing.candles.length - 1]?.source) ||
          isExnessDirectCandleSource(existing.candles[0]?.source);
        const exnResamplePlan = isExnessDirectSeries
          ? resolveExnessBaseTimeframeForTarget(params.timeframe)
          : null;
        const exnessMinSatisfiedBars =
          parsedTf?.unit === 'M' || parsedTf?.unit === 'W'
            ? baseMinBars
            : exnResamplePlan?.needsResample
              ? Math.max(24, Math.floor(Math.min(targetLimit, 150) / Math.max(1, exnResamplePlan.ratio)))
              : Math.min(targetLimit, 150);
        const satisfiesRequestedLimit =
          !isTinyTruncatedWindow &&
          (isExnessDirectSeries
            ? existing.candles.length >= exnessMinSatisfiedBars || !existing.hasMoreBefore
            : params.limit
              ? existing.candles.length >= Math.min(params.limit, Math.max(20, Math.floor(params.limit * 0.85))) || !existing.hasMoreBefore
              : existing.candles.length >= minUnboundedBars || !existing.hasMoreBefore);
        const tfSec = getNominalTimeframeDurationSec(params.timeframe) ?? 60;
        const tfMs = tfSec * 1000;
        const nowMs = Date.now();
        const latestCandleMs =
          existing.candles[existing.candles.length - 1].openTimeMs;
        const isForex = identity.startsWith('EXNESS') || identity.includes('FOREX');
        const isClosedForex = isForex && isForexMarketClosedAt(nowMs, latestCandleMs, identity);
        const maxForexStaleLagMs = Math.min(Math.max(3 * tfMs, 10 * 60_000), 3 * 86_400_000);
        const isSeverelyStaleForex =
          isForex &&
          latestCandleMs > 0 &&
          !isClosedForex &&
          nowMs - latestCandleMs > maxForexStaleLagMs;
        const isSecondsTf = isSecondsTimeframe(params.timeframe);
        const isTickTf = isTickTimeframe(params.timeframe);
        const recentAccessWindowMs = isTickTf
          ? 0
          : isSecondsTf
            ? Math.min(5_000, Math.max(2_000, tfMs * 2))
            : 60_000;
        const maxFreshLagMs = isSecondsTf
          ? Math.max(4_000, tfMs * 3)
          : 2 * tfMs + 60_000;
        const isRecentlyAccessed =
          recentAccessWindowMs > 0 &&
          nowMs - existing.lastAccessedAtMs < recentAccessWindowMs &&
          !isSeverelyStaleForex;
        const isFresh =
          !isTickTf &&
          !existing.hasUnfilledLiveGap &&
          (isRecentlyAccessed ||
            (latestCandleMs > 0 &&
              (latestCandleMs >= nowMs - maxFreshLagMs || isClosedForex)));
        // Direct authenticated Exness broker candles reflect real broker ticks/holidays;
        // never evict them from RAM cache on a quiet broker minute or holiday gap.
        const isContinuous =
          isExnessDirectSeries ||
          isCandleSeriesContinuous(
            existing.candles,
            params.timeframe,
            identity,
            existing.gaps,
          );

        if (satisfiesRequestedLimit && isFresh && isContinuous) {
          existing.lastAccessedAtMs = Date.now();
          existing.candlesShared = true;
          this.touchSeries(key, existing);
          const tailCandle = existing.candles[existing.candles.length - 1];
          const needsTailReconcile =
            Boolean(existing.needsTailReconcile) ||
            Boolean(tailCandle && isQuoteOrLiveCandleSource(tailCandle.source));
          return {
            candles: existing.candles,
            gaps: existing.gaps,
            coverage: existing.coverage,
            hasMoreBefore: existing.hasMoreBefore,
            hasMoreAfter: existing.hasMoreAfter,
            addedCount: 0,
            evictedCount: 0,
            fetchDurationMs: 0,
            error: existing.lastError,
            ...(needsTailReconcile ? { needsTailReconcile: true } : {}),
          };
        } else {
          // Stale or gapped series: invalidate from seriesMap only when gapped/undersized;
          // if simply stale (> 60s), keep for SWR display and revalidate via backendClient/feedManager.
          if (!isContinuous) {
            this.seriesMap.delete(key);
          }
        }
      }

      // 0ms Derived Exness Timeframe Return:
      // Non-native Exness timeframes (12h <- 4h, 8h <- 4h, 6h <- 2h, 3h <- 1h, 45m <- 15m, 3M/6M/12M <- 1M)
      // are computed from Exness's native base TF anyway — if that exact native base TF is ALREADY warm
      // & fresh in RAM with sufficient bars, derive & cache it locally in < 2ms with ZERO network calls!
      if (isExnessDirectEligibleInstrument(identity, params.symbol)) {
        const exnPlan = resolveExnessBaseTimeframeForTarget(params.timeframe);
        if (exnPlan && exnPlan.needsResample) {
          const baseWin = this.peekSeriesWindow(identity, exnPlan.baseTf);
          const isWarmExnessBase =
            Boolean(
              baseWin &&
                !baseWin.hasMoreAfter &&
                !baseWin.hasUnfilledLiveGap &&
                baseWin.candles.length >= Math.max(exnPlan.ratio * 3, 24),
            ) &&
            (isExnessDirectCandleSource(baseWin!.candles[baseWin!.candles.length - 1]?.source) ||
              isExnessDirectCandleSource(baseWin!.candles[0]?.source));
          if (isWarmExnessBase && baseWin) {
            const baseTfMs = (getNominalTimeframeDurationSec(exnPlan.baseTf) ?? 60) * 1000;
            const nowMs = Date.now();
            const baseTailMs = baseWin.candles[baseWin.candles.length - 1].openTimeMs;
            const isBaseClosedForex = isForexMarketClosedAt(nowMs, baseTailMs, identity);
            const isRecentlySynced =
              typeof baseWin.fetchedAtMs === 'number' &&
              baseWin.fetchedAtMs > 0 &&
              nowMs - baseWin.fetchedAtMs < 60_000;
            const maxBaseStaleLagMs = Math.min(Math.max(3 * baseTfMs, 10 * 60_000), 3 * 86_400_000);
            const isBaseSeverelyStale =
              !isRecentlySynced &&
              baseTailMs > 0 &&
              !isBaseClosedForex &&
              nowMs - baseTailMs > maxBaseStaleLagMs;
            const isBaseFresh =
              !isBaseSeverelyStale &&
              (isRecentlySynced ||
                nowMs - baseWin.lastAccessedAtMs < 60_000 ||
                baseTailMs >= nowMs - (2 * baseTfMs + 60_000) ||
                isBaseClosedForex);
            const minBaseBarsForDerived =
              parsedTf?.unit === 'M' || parsedTf?.unit === 'W'
                ? Math.max(exnPlan.ratio * 4, 18)
                : Math.min(targetLimit * exnPlan.ratio, 150);
            const hasEnoughBaseBars =
              baseWin.candles.length >= minBaseBarsForDerived || !baseWin.hasMoreBefore;
            if (isBaseFresh && hasEnoughBaseBars) {
              const derivedBars = resampleCanonicalCandlesLocally(
                baseWin.candles,
                params.timeframe,
                identity,
                nowMs,
                { dropIncompleteLeading: baseWin.hasMoreBefore },
              );
              if (derivedBars.length >= Math.min(12, Math.max(3, Math.floor(baseWin.candles.length / exnPlan.ratio) - 1))) {
                derivedBars[derivedBars.length - 1] = {
                  ...derivedBars[derivedBars.length - 1],
                  isComplete: false,
                };
                const derivedEntry: HistoricalSeriesWindow = {
                  key,
                  instrumentId: identity,
                  symbol: params.symbol.toUpperCase(),
                  timeframe: params.timeframe,
                  candles: derivedBars,
                  gaps: [],
                  coverage: null,
                  hasMoreBefore: baseWin.hasMoreBefore,
                  hasMoreAfter: false,
                  liveCandle: derivedBars[derivedBars.length - 1],
                  isLoadingMore: false,
                  candlesShared: true,
                  lastError: null,
                  lastAccessedAtMs: nowMs,
                  fetchedAtMs: baseWin.fetchedAtMs ?? nowMs,
                  lastLiveSyncAtMs: baseWin.lastLiveSyncAtMs ?? nowMs,
                  needsTailReconcile: Boolean(baseWin.needsTailReconcile),
                  hasUnfilledLiveGap: false,
                };
                this.seriesMap.delete(key);
                this.seriesMap.set(key, derivedEntry);
                this.evictInactiveSeriesIfNeeded(key);
                return {
                  candles: derivedEntry.candles,
                  gaps: [],
                  coverage: null,
                  hasMoreBefore: derivedEntry.hasMoreBefore,
                  hasMoreAfter: false,
                  addedCount: derivedBars.length,
                  evictedCount: 0,
                  fetchDurationMs: 0,
                  error: null,
                };
              }
            }
          }
        }
      }
    }

    const effectiveBypassCache = Boolean(params.bypassCache);
    // Keep low-priority (cancellable hover/idle prefetch) separate from interactive high-priority loads
    // so aborting a hover prefetch on mouseleave can NEVER cancel an actively clicked chart load;
    // underlying HTTP deduplication is handled safely by `sharedBrokerRequestQueue`'s ref-counted AbortController!
    const inflightInitKey = `${key}::${targetLimit}::${params.priority === 'low' ? 'low' : 'high'}`;
    if (!effectiveBypassCache) {
      const existingLoad = this.inFlightInitialLoads.get(inflightInitKey);
      if (existingLoad) {
        return existingLoad;
      }
    }

    const reqSeq =
      params.priority === 'low'
        ? (this.initialLoadSeq.get(key) ?? 0)
        : (this.initialLoadSeq.get(key) ?? 0) + 1;
    if (params.priority !== 'low') {
      this.initialLoadSeq.set(key, reqSeq);
    }

    if (params.ownerId && params.priority !== 'low') {
      sharedBrokerRequestQueue.cancelLane(params.ownerId, { includeActive: false });
    }

    const executeLoad = async (): Promise<HistoricalPageResult> => {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const loadStartedAtMs = Date.now();

      if (params.priority === 'low' && this.isRateLimitCooldownActive(identity)) {
        const current = this.seriesMap.get(key);
        return {
          candles: current?.candles ?? [],
          gaps: current?.gaps ?? [],
          coverage: current?.coverage ?? null,
          hasMoreBefore: current?.hasMoreBefore ?? false,
          hasMoreAfter: current?.hasMoreAfter ?? false,
          addedCount: 0,
          evictedCount: 0,
          fetchDurationMs: 0,
          error: null,
        };
      }

      let resp: Awaited<ReturnType<typeof backendClient.fetchCandles>>;
      try {
        resp = await backendClient.fetchCandles({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: targetLimit,
          bypassCache: effectiveBypassCache,
          autoBackfill: true,
          ...(params.staleWhileRevalidate !== undefined
            ? { staleWhileRevalidate: params.staleWhileRevalidate }
            : {}),
          ...(params.priority ? { priority: params.priority } : {}),
          ...(params.ownerId ? { ownerId: params.ownerId } : {}),
          ...(params.fast ? { fast: true } : {}),
          ...(params.signal ? { signal: params.signal } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const cooldownMs = detectRateLimitCooldownMs(msg);
        if (cooldownMs !== null) {
          this.markRateLimitCooldown(identity, cooldownMs);
        }
        if (
          params.signal?.aborted ||
          this.initialLoadSeq.get(key) !== reqSeq ||
          /AbortError|superseded/i.test(msg)
        ) {
          const current = this.seriesMap.get(key);
          return {
            candles: current?.candles ?? [],
            gaps: current?.gaps ?? [],
            coverage: current?.coverage ?? null,
            hasMoreBefore: current?.hasMoreBefore ?? false,
            hasMoreAfter: current?.hasMoreAfter ?? false,
            addedCount: 0,
            evictedCount: 0,
            fetchDurationMs:
              (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
            error: current?.lastError ?? null,
          };
        }
        throw err;
      }

      const respCooldownMs = detectRateLimitCooldownMs(resp.error);
      if (respCooldownMs !== null) {
        this.markRateLimitCooldown(identity, respCooldownMs);
      }

      const fetchDurationMs =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

      // Discard stale or aborted responses overtaken by a newer loadInitialWindow or switch.
      if (params.signal?.aborted || this.initialLoadSeq.get(key) !== reqSeq) {
        const current = this.seriesMap.get(key);
        return {
          candles: current?.candles ?? [],
          gaps: current?.gaps ?? [],
          coverage: current?.coverage ?? null,
          hasMoreBefore: current?.hasMoreBefore ?? false,
          hasMoreAfter: current?.hasMoreAfter ?? false,
          addedCount: 0,
          evictedCount: 0,
          fetchDurationMs,
          error: current?.lastError ?? null,
        };
      }

      let sorted = mergeSortedCandles([], resp.candles ?? []);
      const pending = this.pendingLiveUpdates.get(key);
      if (
        pending &&
        pending.receivedAtMs >= loadStartedAtMs &&
        (sorted.length === 0 || pending.candle.openTimeMs >= sorted[sorted.length - 1].openTimeMs)
      ) {
        const incomingLive = pending.completed ? [pending.completed, pending.candle] : [pending.candle];
        sorted = mergeSortedCandles(sorted, incomingLive);
        this.pendingLiveUpdates.delete(key);
      }
      const existing = this.seriesMap.get(key);
      const liveCandle =
        sorted.length > 0
          ? sorted[sorted.length - 1]
          : existing?.liveCandle ?? null;

      const hasMoreBefore =
        typeof resp.hasMoreBefore === 'boolean'
          ? resp.hasMoreBefore
          : sorted.length > 0;

      const respTfMs = (getNominalTimeframeDurationSec(params.timeframe) ?? 60) * 1000;
      const respNowMs = Date.now();
      const entry: HistoricalSeriesWindow = {
        key,
        instrumentId: identity,
        symbol: params.symbol.toUpperCase(),
        timeframe: params.timeframe,
        candles: sorted,
        gaps: resp.gaps ?? [],
        coverage: resp.coverage ?? null,
        hasMoreBefore,
        hasMoreAfter: false,
        liveCandle,
        isLoadingMore: false,
        lastError: resp.error ?? null,
        lastAccessedAtMs: resp.error ? 0 : respNowMs,
        fetchedAtMs: resp.error ? 0 : respNowMs,
        lastLiveSyncAtMs: resp.error ? 0 : resolveInitialLiveSyncAtMs(sorted, respTfMs, respNowMs),
        needsTailReconcile: false,
        hasUnfilledLiveGap: false,
      };
      // If a low-priority idle prewarm received a severely stale Forex series (e.g. skipped under 429),
      // do not pollute the active RAM seriesMap with stale candles.
      const respIsForex =
        identity.startsWith('EXNESS') ||
        identity.startsWith('MT5:') ||
        identity.includes('FOREX');
      const respTailMs = sorted.length > 0 ? sorted[sorted.length - 1].openTimeMs : 0;
      const skipStalePrewarmCache =
        params.priority === 'low' &&
        respIsForex &&
        respTailMs > 0 &&
        !isForexMarketClosedAt(respNowMs, respTailMs, identity) &&
        respNowMs - respTailMs > Math.min(Math.max(3 * respTfMs, 10 * 60_000), 3 * 86_400_000);
      if (!skipStalePrewarmCache) {
        this.seriesMap.delete(key);
        this.seriesMap.set(key, entry);
        this.evictInactiveSeriesIfNeeded(key);
      }

      entry.candlesShared = true;
      return {
        candles: entry.candles,
        gaps: entry.gaps,
        coverage: entry.coverage,
        hasMoreBefore: entry.hasMoreBefore,
        hasMoreAfter: entry.hasMoreAfter,
        addedCount: sorted.length,
        evictedCount: 0,
        fetchDurationMs,
        error: entry.lastError,
      };
    };

    let onAbort: (() => void) | undefined;
    const promise = executeLoad().finally(() => {
      if (onAbort && params.signal) {
        params.signal.removeEventListener('abort', onAbort);
      }
      if (this.inFlightInitialLoads.get(inflightInitKey) === promise) {
        this.inFlightInitialLoads.delete(inflightInitKey);
      }
    });
    if (!params.bypassCache) {
      this.inFlightInitialLoads.set(inflightInitKey, promise);
      if (params.signal) {
        onAbort = () => {
          if (this.inFlightInitialLoads.get(inflightInitKey) === promise) {
            this.inFlightInitialLoads.delete(inflightInitKey);
          }
        };
        params.signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    return promise;
  }

  public getOlderRetryDelayMs(
    instrumentIdOrSymbol: string,
    timeframe: string,
  ): number | null {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const entry = this.seriesMap.get(key);
    if (!entry || !entry.hasMoreBefore || entry.isLoadingMore || entry.candles.length === 0) {
      return null;
    }
    if (!entry.lastError || !entry.lastErrorAtMs) {
      return null;
    }
    const elapsed = Date.now() - entry.lastErrorAtMs;
    if (elapsed >= 5_000) return 0;
    return Math.max(250, 5_100 - elapsed);
  }

  public shouldPrefetchOlder(
    instrumentIdOrSymbol: string,
    timeframe: string,
    visibleRange: { from: number; to: number } | null,
  ): boolean {
    if (!visibleRange) return false;
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const entry = this.seriesMap.get(key);
    if (!entry || !entry.hasMoreBefore || entry.isLoadingMore || entry.candles.length === 0) {
      return false;
    }
    if (entry.lastError && entry.lastErrorAtMs && Date.now() - entry.lastErrorAtMs < 5000) {
      return false;
    }
    const visibleSpan = Math.max(0, visibleRange.to - visibleRange.from);
    const dynamicThreshold = Math.max(
      this.config.prefetchThresholdBars,
      Math.min(500, Math.round(visibleSpan * 0.3)),
    );
    return visibleRange.from <= dynamicThreshold;
  }

  /**
   * Scales older history page size smoothly when the user zooms far out so empty left-edge space
   * fills rapidly across both standard and derived non-time charts without flooding rate-limited FX feeds.
   */
  public computeRecommendedOlderPageSize(
    visibleRange: { from: number; to: number } | null,
    options?: { isDukascopy?: boolean; isDerived?: boolean },
  ): number {
    const isDuka = Boolean(options?.isDukascopy);
    const isDerived = Boolean(options?.isDerived);
    const basePage = isDerived ? (isDuka ? 700 : 2_000) : this.config.pageSize;
    if (
      !visibleRange ||
      !Number.isFinite(visibleRange.from) ||
      !Number.isFinite(visibleRange.to)
    ) {
      return basePage;
    }

    const blankLeftBars = visibleRange.from < 0 ? Math.ceil(-visibleRange.from) : 0;
    const visibleSpan = Math.max(0, visibleRange.to - visibleRange.from);
    const desired = Math.max(basePage, blankLeftBars + Math.round(visibleSpan * 0.5));
    const maxCap = isDuka ? 700 : 2_000;
    return Math.max(basePage, Math.min(maxCap, desired));
  }

  public async loadOlderPage(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    visibleRange?: { from: number; to: number } | null;
    pageSize?: number;
    maxActiveCandles?: number;
    signal?: AbortSignal;
  }): Promise<HistoricalPageResult | null> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const entry = this.seriesMap.get(key);
    if (!entry || !entry.hasMoreBefore || entry.candles.length === 0) {
      return null;
    }
    const planCap = this.getPlanHistoricBarCap();
    if (planCap !== null && entry.candles.length >= planCap) {
      entry.hasMoreBefore = false;
      return null;
    }

    const oldestMs = entry.candles[0].openTimeMs;
    const inflightKey = `${key}::before::${oldestMs}`;
    const existingPromise = this.inFlightCandleLoads.get(inflightKey);
    if (existingPromise) {
      return existingPromise;
    }

    const pageLimit = Math.max(50, params.pageSize ?? this.config.pageSize);
    entry.isLoadingMore = true;
    this.totalPaginationRequests += 1;

    const promise = (async (): Promise<HistoricalPageResult> => {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      try {
        const resp = await backendClient.fetchCandles({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: pageLimit,
          endTimeMs: oldestMs - 1,
          autoBackfill: true,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        const fetchDurationMs =
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

        const olderBars = (resp.candles ?? []).filter((c) => c.openTimeMs < oldestMs);
        const prevLen = entry.candles.length;
        entry.candles = mergeSortedCandles(olderBars, entry.candles);
        const addedCount = Math.max(0, entry.candles.length - prevLen);
        entry.gaps = mergeDataGaps(entry.gaps, resp.gaps ?? []);
        if (resp.coverage) {
          entry.coverage = resp.coverage;
        }
        if (addedCount > 0) {
          entry.consecutiveEmptyOlderPages = 0;
          entry.hasMoreBefore =
            typeof resp.hasMoreBefore === 'boolean' ? resp.hasMoreBefore : true;
        } else if (!resp.error) {
          // Require 2 consecutive empty older pages before permanently locking out scroll-left,
          // so a single transient empty upstream response never kills historical pagination.
          const emptyStreak = (entry.consecutiveEmptyOlderPages ?? 0) + 1;
          entry.consecutiveEmptyOlderPages = emptyStreak;
          if (resp.hasMoreBefore === false || emptyStreak >= 2) {
            entry.hasMoreBefore = false;
          } else {
            entry.lastError = 'Empty historical page; retrying on next scroll';
            entry.lastErrorAtMs = Date.now();
          }
        }
        if (resp.error) {
          entry.lastError = resp.error;
          entry.lastErrorAtMs = Date.now();
        } else if (addedCount > 0) {
          entry.lastError = null;
          entry.lastErrorAtMs = undefined;
        }

        const shiftedVisibleRange =
          params.visibleRange &&
          Number.isFinite(params.visibleRange.from) &&
          Number.isFinite(params.visibleRange.to)
            ? {
                from: params.visibleRange.from + addedCount,
                to: params.visibleRange.to + addedCount,
              }
            : params.visibleRange;
        const evictedCount = this.enforceWindowBudget(entry, shiftedVisibleRange, {
          maxActiveCandles: params.maxActiveCandles,
          protectLeft: true,
        });
        this.touchSeries(key, entry);
        entry.candlesShared = true;

        return {
          candles: entry.candles,
          gaps: entry.gaps,
          coverage: entry.coverage,
          hasMoreBefore: entry.hasMoreBefore,
          hasMoreAfter: entry.hasMoreAfter,
          addedCount,
          evictedCount,
          fetchDurationMs,
          error: entry.lastError,
        };
      } catch (err: unknown) {
        const fetchDurationMs =
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        const msg = err instanceof Error ? err.message : String(err);
        entry.lastError = msg;
        entry.lastErrorAtMs = Date.now();
        entry.candlesShared = true;
        return {
          candles: entry.candles,
          gaps: entry.gaps,
          coverage: entry.coverage,
          hasMoreBefore: entry.hasMoreBefore,
          hasMoreAfter: entry.hasMoreAfter,
          addedCount: 0,
          evictedCount: 0,
          fetchDurationMs,
          error: msg,
        };
      } finally {
        entry.isLoadingMore = false;
        this.inFlightCandleLoads.delete(inflightKey);
      }
    })();

    this.inFlightCandleLoads.set(inflightKey, promise);
    return promise;
  }

  /**
   * Restore the latest tail window (e.g., on Reset Chart if newer bars were evicted
   * while scrolling deep into history), preserving the live candle.
   */
  public async restoreLatestWindow(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
  }): Promise<HistoricalPageResult> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const entry = this.seriesMap.get(key);
    const preservedLive = entry?.liveCandle ?? null;

    const result = await this.loadInitialWindow({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: this.config.initialLimit,
      bypassCache: true,
    });

    const updated = this.seriesMap.get(key);
    if (updated && preservedLive) {
      const latestLoadedMs =
        updated.candles.length > 0
          ? updated.candles[updated.candles.length - 1].openTimeMs
          : 0;
      if (preservedLive.openTimeMs >= latestLoadedMs) {
        updated.candles = mergeSortedCandles(updated.candles, [preservedLive]);
        updated.liveCandle = preservedLive;
      }
    }
    return {
      ...result,
      candles: updated?.candles ?? result.candles,
    };
  }

  private extractProviderTag(raw?: string | null): string | null {
    const upper = (raw ?? '').trim().toUpperCase();
    if (!upper) return null;
    if (upper.includes(':')) {
      const head = upper.split(':')[0] ?? '';
      return head.split('_')[0] || head || null;
    }
    const knownProviders = [
      'BINANCE',
      'COINDCX',
      'FYERS',
      'EXNESS',
      'DUKASCOPY',
      'DELTA',
      'BYBIT',
      'OANDA',
      'OKX',
      'UPSTOX',
      'ZERODHA',
      'KITE',
    ];
    for (const p of knownProviders) {
      if (upper === p || upper.startsWith(`${p}_`)) {
        return p;
      }
    }
    return null;
  }

  private resolveIncomingProvider(
    instrumentIdOrSymbol: string,
    candle?: Pick<CanonicalCandle, 'instrumentId' | 'provider' | 'productType' | 'source'> | null,
  ): string | null {
    return (
      this.extractProviderTag(instrumentIdOrSymbol.includes(':') ? instrumentIdOrSymbol : null) ??
      this.extractProviderTag(candle?.instrumentId) ??
      this.extractProviderTag(candle?.provider) ??
      this.extractProviderTag(candle?.source)
    );
  }

  private resolveEntryProvider(entry: HistoricalSeriesWindow): string | null {
    const sample =
      entry.liveCandle ??
      (entry.candles.length > 0 ? entry.candles[entry.candles.length - 1] : null);
    return (
      this.extractProviderTag(entry.instrumentId.includes(':') ? entry.instrumentId : null) ??
      this.extractProviderTag(sample?.instrumentId) ??
      this.extractProviderTag(sample?.provider) ??
      this.extractProviderTag(sample?.source)
    );
  }

  private hasProviderConflict(
    instrumentIdOrSymbol: string,
    candle: Pick<CanonicalCandle, 'instrumentId' | 'provider' | 'productType' | 'source'> | null | undefined,
    entry: HistoricalSeriesWindow,
  ): boolean {
    const sample =
      entry.liveCandle ??
      (entry.candles.length > 0 ? entry.candles[entry.candles.length - 1] : null);
    const incomingInst = (candle?.instrumentId ?? (instrumentIdOrSymbol.includes(':') ? instrumentIdOrSymbol : '')).trim().toUpperCase();
    const entryInst = (entry.instrumentId.includes(':') ? entry.instrumentId : (sample?.instrumentId ?? '')).trim().toUpperCase();
    if (
      incomingInst.includes(':') &&
      entryInst.includes(':') &&
      incomingInst !== entryInst &&
      !isSameInstrumentId(incomingInst, entryInst)
    ) {
      return true;
    }
    const incomingProd = candle?.productType?.trim().toUpperCase();
    const entryProd = sample?.productType?.trim().toUpperCase();
    if (incomingProd && entryProd && incomingProd !== entryProd) {
      return true;
    }
    const incomingProvider = this.resolveIncomingProvider(instrumentIdOrSymbol, candle);
    const entryProvider = this.resolveEntryProvider(entry);
    if (incomingProvider && entryProvider && incomingProvider !== entryProvider) {
      return true;
    }
    return false;
  }

  private findCompatibleSeriesEntry(
    instrumentIdOrSymbol: string,
    timeframe: string,
    candle?: Pick<CanonicalCandle, 'instrumentId' | 'provider' | 'productType' | 'source'> | null,
  ): HistoricalSeriesWindow | undefined {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const exact = this.seriesMap.get(key);
    if (exact) {
      return this.hasProviderConflict(instrumentIdOrSymbol, candle, exact) ? undefined : exact;
    }

    const candleInstId = candle?.instrumentId?.trim().toUpperCase();
    if (candleInstId && candleInstId.includes(':')) {
      const qualified = this.seriesMap.get(this.makeSeriesKey(candleInstId, timeframe));
      if (qualified && !this.hasProviderConflict(instrumentIdOrSymbol, candle, qualified)) {
        return qualified;
      }
    }

    // Qualified ID (e.g. 'BINANCE:SPOT:BTCUSDT' <-> 'BINANCE_SPOT:BTCUSDT') may match a canonical
    // alias series entry in seriesMap or a bare symbol ('BTCUSDT::1m') when provider/product agrees;
    // it never falls back to another provider's or product type's composite key.
    if (instrumentIdOrSymbol.includes(':') || (candleInstId && candleInstId.includes(':'))) {
      const refId = instrumentIdOrSymbol.includes(':') ? instrumentIdOrSymbol : (candleInstId as string);
      const tfSuffix = `::${timeframe}`;
      for (const [k, v] of this.seriesMap.entries()) {
        if (!k.endsWith(tfSuffix)) continue;
        const prefix = k.slice(0, -tfSuffix.length);
        if (prefix.includes(':') && isSameInstrumentId(prefix, refId)) {
          if (!this.hasProviderConflict(instrumentIdOrSymbol, candle, v)) {
            return v;
          }
        }
      }
      const parts = refId.split(':');
      const bareEntry = this.seriesMap.get(this.makeSeriesKey(parts[parts.length - 1], timeframe));
      if (bareEntry && !this.hasProviderConflict(instrumentIdOrSymbol, candle, bareEntry)) {
        return bareEntry;
      }
      return undefined;
    }

    // Bare symbol lookup (e.g. 'BTCUSDT'): allow matching a single unambiguous series entry
    // only when provider metadata agrees (or is neutral) and no competing provider matches.
    const upperBare = instrumentIdOrSymbol.trim().toUpperCase();
    const tfSuffix = `::${timeframe}`;
    const matches: HistoricalSeriesWindow[] = [];
    for (const [k, v] of this.seriesMap.entries()) {
      if (!k.endsWith(tfSuffix)) continue;
      const prefix = k.slice(0, -tfSuffix.length);
      if (prefix !== upperBare && !prefix.endsWith(`:${upperBare}`)) continue;
      if (this.hasProviderConflict(instrumentIdOrSymbol, candle, v)) continue;
      matches.push(v);
    }
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * Apply a live WebSocket candle update without overwriting older paginated history
   * and without evicting the live candle.
   */
  public applyLiveCandle(
    instrumentIdOrSymbol: string,
    timeframe: string,
    candle: CanonicalCandle,
    completedCandle?: CanonicalCandle,
    visibleRange?: { from: number; to: number } | null,
  ): {
    updatedWindow: boolean;
    candles: CanonicalCandle[] | null;
    appliedCandle?: CanonicalCandle | null;
    appliedCompletedCandle?: CanonicalCandle | null;
  } {
    const entry = this.findCompatibleSeriesEntry(instrumentIdOrSymbol, timeframe, candle);
    const pendingKey = entry?.key ?? this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    if (this.pendingLiveUpdates.has(pendingKey)) {
      this.pendingLiveUpdates.delete(pendingKey);
    } else if (this.pendingLiveUpdates.size >= Math.max(32, this.config.maxCachedSeries * 4)) {
      const oldestPending = this.pendingLiveUpdates.keys().next().value;
      if (oldestPending !== undefined) {
        this.pendingLiveUpdates.delete(oldestPending);
      }
    }
    this.pendingLiveUpdates.set(pendingKey, {
      candle,
      completed: completedCandle,
      receivedAtMs: Date.now(),
    });
    if (!entry) {
      return {
        updatedWindow: false,
        candles: null,
        appliedCandle: candle,
        appliedCompletedCandle: completedCandle ?? null,
      };
    }

    if (entry.hasMoreAfter) {
      entry.liveCandle = mergeCandlePreservingRange(entry.liveCandle, candle);
      // User is scrolled deep in detached history; keep liveCandle protected without snapping view
      return {
        updatedWindow: false,
        candles: null,
        appliedCandle: entry.liveCandle,
        appliedCompletedCandle: completedCandle ?? null,
      };
    }

    // O(1) tail fast-path for standard live ticks on the active candle (avoids Map + sort of 50k bars per tick!)
    let mergedLive: CanonicalCandle;
    let mergedCompleted: CanonicalCandle | null = null;
    const len = entry.candles.length;
    const tail = len > 0 ? entry.candles[len - 1] : null;
    if (!completedCandle && tail && candle.openTimeMs >= tail.openTimeMs) {
      if (candle.openTimeMs === tail.openTimeMs) {
        mergedLive = mergeCandlePreservingRange(tail, candle);
        if (entry.candlesShared) {
          const copy = entry.candles.slice();
          copy[len - 1] = mergedLive;
          entry.candles = copy;
          entry.candlesShared = false;
        } else {
          entry.candles[len - 1] = mergedLive;
        }
      } else {
        mergedLive = candle;
        if (entry.candlesShared) {
          const copy = entry.candles.slice();
          copy.push(mergedLive);
          entry.candles = copy;
          entry.candlesShared = false;
        } else {
          entry.candles.push(mergedLive);
        }
      }
    } else if (
      completedCandle &&
      tail &&
      completedCandle.openTimeMs === tail.openTimeMs &&
      candle.openTimeMs > completedCandle.openTimeMs
    ) {
      mergedCompleted = mergeCandlePreservingRange(tail, completedCandle);
      mergedLive = candle;
      if (entry.candlesShared) {
        const copy = entry.candles.slice();
        copy[len - 1] = mergedCompleted;
        copy.push(mergedLive);
        entry.candles = copy;
        entry.candlesShared = false;
      } else {
        entry.candles[len - 1] = mergedCompleted;
        entry.candles.push(mergedLive);
      }
    } else {
      const incoming = completedCandle ? [completedCandle, candle] : [candle];
      entry.candles = mergeSortedCandles(entry.candles, incoming);
      entry.candlesShared = false;
      mergedLive =
        entry.candles.find((c) => c.openTimeMs === candle.openTimeMs) ??
        mergeCandlePreservingRange(entry.liveCandle, candle);
      mergedCompleted = completedCandle
        ? (entry.candles.find((c) => c.openTimeMs === completedCandle.openTimeMs) ?? completedCandle)
        : null;
    }

    entry.liveCandle = mergedLive;
    entry.lastLiveSyncAtMs = Math.max(entry.lastLiveSyncAtMs ?? 0, Date.now());
    this.enforceWindowBudget(entry, visibleRange);
    this.touchSeries(entry.key, entry);
    this.rollUpLiveCandleIntoHigherCachedTimeframes(entry.instrumentId || instrumentIdOrSymbol, timeframe, mergedLive);
    entry.candlesShared = true;
    return {
      updatedWindow: true,
      candles: entry.candles,
      appliedCandle: mergedLive,
      appliedCompletedCandle: mergedCompleted,
    };
  }

  /**
   * Keeps sibling cached higher timeframes of the same symbol live-synchronized in RAM
   * whenever a finer base timeframe ticks — while NEVER fabricating fake gap candles across
   * missing minutes or falsely refreshing `lastAccessedAtMs`!
   */
  private rollUpLiveCandleIntoHigherCachedTimeframes(
    instrumentId: string,
    sourceTimeframe: string,
    liveBar: CanonicalCandle,
  ): void {
    const srcSec = getNominalTimeframeDurationSec(sourceTimeframe);
    if (!srcSec || srcSec <= 0) return;
    const srcBucketMs = srcSec * 1000;
    const normInst = instrumentId.trim().toUpperCase();
    const schedule = resolveLocalResampleSchedule(normInst);
    const nowMs = Date.now();

    for (const sibling of this.seriesMap.values()) {
      if (sibling.timeframe === sourceTimeframe) continue;
      if (sibling.hasMoreAfter || sibling.hasUnfilledLiveGap || sibling.candles.length === 0) continue;
      const sibInst = (sibling.instrumentId || sibling.symbol).trim().toUpperCase();
      if (sibInst !== normInst && !isSameInstrumentId(sibInst, normInst)) continue;

      const targetSec = getNominalTimeframeDurationSec(sibling.timeframe);
      if (!targetSec || targetSec <= srcSec || targetSec % srcSec !== 0) continue;
      const targetBucketMs = targetSec * 1000;
      const last = sibling.candles[sibling.candles.length - 1];
      if (!last) continue;
      const effectiveSchedule =
        isExnessDirectCandleSource(last.source) &&
        targetBucketMs < 86_400_000 &&
        last.openTimeMs % targetBucketMs === 0
          ? 'UTC'
          : schedule;
      const isInsideTailBar =
        targetBucketMs < 86_400_000 &&
        liveBar.openTimeMs >= last.openTimeMs &&
        liveBar.openTimeMs < last.openTimeMs + targetBucketMs;
      const bucketOpen = isInsideTailBar
        ? last.openTimeMs
        : alignLocalCandleBucketOpenMs(
            liveBar.openTimeMs,
            sibling.timeframe,
            targetBucketMs,
            effectiveSchedule,
          );
      if (bucketOpen < last.openTimeMs) continue;

      const prevSyncMs = sibling.lastLiveSyncAtMs ?? 0;

      if (bucketOpen === last.openTimeMs) {
        if (last.isComplete && nowMs >= last.openTimeMs + targetBucketMs - 2_000) continue;
        if (prevSyncMs > 0 && liveBar.openTimeMs - prevSyncMs > Math.max(srcBucketMs * 2, 60_000)) {
          sibling.needsTailReconcile = true;
        }
        const updated: CanonicalCandle = {
          ...last,
          high: Math.max(last.high, liveBar.high, liveBar.close),
          low: Math.min(last.low, liveBar.low, liveBar.close),
          close: liveBar.close,
          isComplete: bucketOpen + targetBucketMs <= nowMs && liveBar.isComplete,
        };
        if (sibling.candlesShared) {
          const copy = sibling.candles.slice();
          copy[copy.length - 1] = updated;
          sibling.candles = copy;
          sibling.candlesShared = false;
        } else {
          sibling.candles[sibling.candles.length - 1] = updated;
        }
        sibling.liveCandle = updated;
        sibling.lastLiveSyncAtMs = Math.max(prevSyncMs, liveBar.openTimeMs + srcBucketMs);
      } else if (bucketOpen > last.openTimeMs) {
        // Avoid synthetic rollover on daily/weekly/monthly session boundaries for NSE/FOREX_NY
        if (targetBucketMs >= 86_400_000 && (effectiveSchedule === 'NSE_IST' || effectiveSchedule === 'FOREX_NY')) {
          sibling.needsTailReconcile = true;
          sibling.hasUnfilledLiveGap = true;
          continue;
        }
        // Only roll into the exact next bucket when `liveBar` is actually the opening sub-bar
        // (`liveBar.openTimeMs === bucketOpen`) and no multi-minute silence gap occurred before close!
        const isImmediateNextBar = bucketOpen === last.openTimeMs + targetBucketMs;
        const isBucketOpeningSubBar = liveBar.openTimeMs === bucketOpen;
        const hasBoundaryGap =
          prevSyncMs > 0 && prevSyncMs < bucketOpen - Math.max(srcBucketMs * 2, 30_000);
        if (!isImmediateNextBar || !isBucketOpeningSubBar || hasBoundaryGap) {
          sibling.needsTailReconcile = true;
          sibling.hasUnfilledLiveGap = true;
          continue;
        }
        const rollupSource = makeLiveRollupCandleSource(last.source);
        const closedPrev: CanonicalCandle = last.isComplete
          ? last
          : { ...last, isComplete: true, source: rollupSource };
        const rolled: CanonicalCandle = {
          ...liveBar,
          timeframe: sibling.timeframe,
          openTimeMs: bucketOpen,
          source: rollupSource,
          isComplete: bucketOpen + targetBucketMs <= nowMs && liveBar.isComplete,
        };
        if (sibling.candlesShared) {
          const copy = sibling.candles.slice();
          copy[copy.length - 1] = closedPrev;
          copy.push(rolled);
          sibling.candles = copy;
          sibling.candlesShared = false;
        } else {
          sibling.candles[sibling.candles.length - 1] = closedPrev;
          sibling.candles.push(rolled);
        }
        sibling.liveCandle = rolled;
        sibling.lastLiveSyncAtMs = liveBar.openTimeMs + srcBucketMs;
        sibling.needsTailReconcile = true;
      }
    }
  }

  /**
   * TradingView-style Multi-Timeframe RAM Live Sync:
   * Updates EVERY cached timeframe (`1m`, `5m`, `15m`, `1h`, `4h`, `12h`, `1D`, etc.)
   * of an instrument on every incoming live quote tick (`~0.01ms`, zero network calls),
   * while strictly refusing to fabricate fake gap-up/gap-down bars across tick silence gaps
   * and marking live-rolled tails for silent broker OHLCV reconciliation!
   */
  public applyLiveQuoteTickToAllCachedTimeframes(
    instrumentIdOrSymbol: string,
    price: number,
    timestampMs = Date.now(),
  ): number {
    if (!Number.isFinite(price) || price <= 0) return 0;
    const normInst = instrumentIdOrSymbol.trim().toUpperCase();
    if (!normInst) return 0;
    const schedule = resolveLocalResampleSchedule(normInst);
    const nowMs = Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : Date.now();
    const isForexLike =
      (normInst.startsWith('EXNESS') || normInst.includes('FOREX') || normInst.startsWith('MT5:') || normInst.startsWith('CTRADER:')) &&
      !isExness24x7CryptoCfd(normInst);
    let isoNow: string | null = null;
    const getIsoNow = () => {
      if (isoNow === null) isoNow = new Date(nowMs).toISOString();
      return isoNow;
    };
    let updatedCount = 0;

    for (const sibling of this.seriesMap.values()) {
      if (sibling.hasMoreAfter || sibling.hasUnfilledLiveGap || sibling.candles.length === 0) continue;
      if (isTickTimeframe(sibling.timeframe)) continue;
      const sibInst = (sibling.instrumentId || sibling.symbol).trim().toUpperCase();
      if (sibInst !== normInst && !isSameInstrumentId(sibInst, normInst)) continue;

      const targetSec = getNominalTimeframeDurationSec(sibling.timeframe);
      if (!targetSec || targetSec <= 0) continue;
      const targetBucketMs = targetSec * 1000;
      const last = sibling.candles[sibling.candles.length - 1];
      if (!last) continue;

      // Never let stale weekend broker quotes mutate or fabricate closed-market Forex bars
      if (isForexLike && isForexMarketClosedAt(nowMs, last.openTimeMs, sibInst)) {
        continue;
      }

      const isInsideTailBar =
        targetBucketMs < 86_400_000 &&
        nowMs >= last.openTimeMs &&
        nowMs < last.openTimeMs + targetBucketMs;
      const effectiveSchedule =
        isExnessDirectCandleSource(last.source) &&
        targetBucketMs < 86_400_000 &&
        last.openTimeMs % targetBucketMs === 0
          ? 'UTC'
          : schedule;
      const bucketOpen = isInsideTailBar
        ? last.openTimeMs
        : alignLocalCandleBucketOpenMs(
            nowMs,
            sibling.timeframe,
            targetBucketMs,
            effectiveSchedule,
          );
      if (bucketOpen < last.openTimeMs) continue;

      const prevSyncMs = sibling.lastLiveSyncAtMs ?? 0;
      const syncGapMs = prevSyncMs > 0 ? Math.max(0, nowMs - prevSyncMs) : 0;

      if (bucketOpen === last.openTimeMs) {
        if (last.isComplete && nowMs >= last.openTimeMs + targetBucketMs - 2_000) continue;
        if (
          targetBucketMs >= 60_000 &&
          syncGapMs > Math.max(15_000, Math.min(targetBucketMs * 0.5, 45_000))
        ) {
          sibling.needsTailReconcile = true;
        }
        sibling.lastLiveSyncAtMs = Math.max(prevSyncMs, nowMs);
        const nextHigh = Math.max(last.high, price);
        const nextLow = Math.min(last.low, price);
        if (last.close === price && last.high === nextHigh && last.low === nextLow) {
          continue;
        }
        const updated: CanonicalCandle = {
          ...last,
          high: nextHigh,
          low: nextLow,
          close: price,
          isComplete: false,
          ingestedAt: getIsoNow(),
        };
        // Copy-on-write: single-allocation shallow clone once if `candles` reference was previously shared with Zustand/React
        if (sibling.candlesShared) {
          const copy = sibling.candles.slice();
          copy[copy.length - 1] = updated;
          sibling.candles = copy;
          sibling.candlesShared = false;
        } else {
          sibling.candles[sibling.candles.length - 1] = updated;
        }
        sibling.liveCandle = updated;
        updatedCount += 1;
      } else if (bucketOpen > last.openTimeMs) {
        // Avoid synthetic rollover on daily/weekly/monthly session boundaries for NSE/FOREX_NY
        if (targetBucketMs >= 86_400_000 && (effectiveSchedule === 'NSE_IST' || effectiveSchedule === 'FOREX_NY')) {
          sibling.needsTailReconcile = true;
          sibling.hasUnfilledLiveGap = true;
          continue;
        }
        const isImmediateNextBar =
          bucketOpen === last.openTimeMs + targetBucketMs ||
          (targetBucketMs >= 86_400_000 && bucketOpen <= last.openTimeMs + targetBucketMs * 1.5);
        // Reject synthetic bar rollover whenever ticks went silent before the bar close or arrived
        // well past the new bar's open (even if `prevSyncMs === 0`!).
        const maxPreCloseSilenceMs = Math.min(targetBucketMs, 30_000);
        const maxPostOpenDelayMs = Math.min(targetBucketMs, 90_000);
        const hasBoundaryGap =
          (prevSyncMs > 0 && prevSyncMs < bucketOpen - maxPreCloseSilenceMs) ||
          nowMs - bucketOpen > maxPostOpenDelayMs;
        if (!isImmediateNextBar || hasBoundaryGap) {
          sibling.needsTailReconcile = true;
          sibling.hasUnfilledLiveGap = true;
          continue;
        }

        const rollupSource = makeLiveRollupCandleSource(last.source);
        const closedPrev: CanonicalCandle = last.isComplete
          ? last
          : { ...last, isComplete: true, source: rollupSource };
        const rolled: CanonicalCandle = {
          instrumentId: last.instrumentId,
          symbol: last.symbol,
          provider: last.provider,
          productType: last.productType,
          timeframe: sibling.timeframe,
          openTimeMs: bucketOpen,
          open: price,
          high: price,
          low: price,
          close: price,
          volume: 0,
          isComplete: false,
          source: rollupSource,
          ingestedAt: getIsoNow(),
        };
        if (sibling.candlesShared) {
          const copy = sibling.candles.slice();
          copy[copy.length - 1] = closedPrev;
          copy.push(rolled);
          sibling.candles = copy;
          sibling.candlesShared = false;
        } else {
          sibling.candles[sibling.candles.length - 1] = closedPrev;
          sibling.candles.push(rolled);
        }
        sibling.liveCandle = rolled;
        sibling.lastLiveSyncAtMs = nowMs;
        if (targetBucketMs >= 60_000) {
          sibling.needsTailReconcile = true;
        }
        updatedCount += 1;
      }
    }
    return updatedCount;
  }

  public reconcileCandles(
    instrumentIdOrSymbol: string,
    timeframe: string,
    reconciled: readonly CanonicalCandle[],
    visibleRange?: { from: number; to: number } | null,
  ): { updatedWindow: boolean; candles: CanonicalCandle[] | null } {
    if (!reconciled || reconciled.length === 0) {
      return { updatedWindow: false, candles: null };
    }
    let reconciledTail = reconciled[reconciled.length - 1];
    for (const c of reconciled) {
      if (c.openTimeMs >= reconciledTail.openTimeMs) {
        reconciledTail = c;
      }
    }
    const entry = this.findCompatibleSeriesEntry(instrumentIdOrSymbol, timeframe, reconciledTail);
    if (!entry) {
      return { updatedWindow: false, candles: null };
    }
    if (entry.hasMoreAfter) {
      return { updatedWindow: false, candles: null };
    }
    entry.candles = mergeSortedCandles(entry.candles, reconciled);
    const mergedTailMs =
      entry.candles.length > 0 ? entry.candles[entry.candles.length - 1].openTimeMs : 0;
    if (
      reconciledTail &&
      (!entry.liveCandle || reconciledTail.openTimeMs >= entry.liveCandle.openTimeMs)
    ) {
      entry.liveCandle =
        entry.liveCandle && entry.liveCandle.openTimeMs === reconciledTail.openTimeMs
          ? mergeCandlePreservingRange(entry.liveCandle, reconciledTail)
          : reconciledTail;
    }
    if (
      !isQuoteOrLiveCandleSource(reconciledTail.source) &&
      reconciledTail.openTimeMs >= mergedTailMs
    ) {
      const recNowMs = Date.now();
      const recTfMs = (getNominalTimeframeDurationSec(timeframe) ?? 60) * 1000;
      entry.needsTailReconcile = false;
      entry.hasUnfilledLiveGap = false;
      entry.fetchedAtMs = recNowMs;
      entry.lastLiveSyncAtMs = resolveInitialLiveSyncAtMs(entry.candles, recTfMs, recNowMs);
    }
    this.enforceWindowBudget(entry, visibleRange);
    this.touchSeries(entry.key, entry);
    entry.candlesShared = true;
    return { updatedWindow: true, candles: entry.candles };
  }

  /**
   * Silent 1-hop tail reconciliation after an instant 0ms RAM switch onto a timeframe whose
   * recent bar(s) rolled over via live ticks — restores official broker OHLC + true Volume
   * with zero loading spinner or canvas blanking.
   */
  public async reconcileRecentTail(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    ownerId?: string;
    signal?: AbortSignal;
    visibleRange?: { from: number; to: number } | null;
  }): Promise<{ updatedWindow: boolean; candles: CanonicalCandle[] | null }> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const existing = this.seriesMap.get(key);
    if (!existing || existing.hasMoreAfter || existing.candles.length === 0) {
      return { updatedWindow: false, candles: null };
    }
    const existingInFlight = this.inFlightTailReconciles.get(key);
    if (existingInFlight) {
      return existingInFlight;
    }
    const promise: Promise<{ updatedWindow: boolean; candles: CanonicalCandle[] | null }> = (async () => {
      try {
        const resp = await backendClient.fetchCandles({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: Math.max(6, Math.min(40, params.limit ?? 12)),
          bypassCache: true,
          fast: true,
          autoBackfill: false,
          ...(params.ownerId ? { ownerId: params.ownerId } : {}),
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (params.signal?.aborted || !resp?.candles || resp.candles.length === 0) {
          return { updatedWindow: false, candles: null };
        }
        backendClient.upsertCachedCandles(identity, params.timeframe, resp.candles);
        return this.reconcileCandles(identity, params.timeframe, resp.candles, params.visibleRange);
      } catch {
        return { updatedWindow: false, candles: null };
      }
    })().finally(() => {
      if (this.inFlightTailReconciles.get(key) === promise) {
        this.inFlightTailReconciles.delete(key);
      }
    });
    this.inFlightTailReconciles.set(key, promise);
    return promise;
  }

  // ── Lazy & Paginated Footprint Support (Phase 5) ──────────────────────────

  public getFootprintWindow(
    instrumentIdOrSymbol: string,
    timeframe: string,
  ): FootprintSeriesWindow | null {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    return this.footprintMap.get(key) ?? null;
  }

  public async loadInitialFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    maxActiveFootprintCandles?: number;
  }): Promise<FootprintSeriesWindow> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const limit = Math.max(10, params.limit ?? this.config.footprintInitialLimit);
    const maxKeep = Math.max(limit, params.maxActiveFootprintCandles ?? this.config.maxActiveFootprintCandles);

    const resp = await backendClient.fetchFootprintClusters({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit,
      ...(typeof params.startTimeMs === 'number' ? { startTimeMs: params.startTimeMs } : {}),
      ...(typeof params.endTimeMs === 'number' ? { endTimeMs: params.endTimeMs } : {}),
    });

    const byTime = new Map<number, FootprintCandle>();
    const existing = this.footprintMap.get(key);
    if (existing) {
      for (const c of existing.candles) {
        byTime.set(c.candleOpenMs, c);
      }
    }
    for (const c of resp.candles ?? []) {
      const prev = byTime.get(c.candleOpenMs);
      if (!prev || (c.updatedAtMs ?? 0) >= (prev.updatedAtMs ?? 0)) {
        byTime.set(c.candleOpenMs, c);
      }
    }
    const sorted = Array.from(byTime.values())
      .sort((a, b) => a.candleOpenMs - b.candleOpenMs)
      .slice(-maxKeep);

    const fpWindow: FootprintSeriesWindow = {
      key,
      candles: sorted,
      availability: resp.availability ?? null,
      hasMoreBefore: (resp.candles?.length ?? 0) >= limit,
      isLoadingMore: false,
      lastAccessedAtMs: Date.now(),
    };
    this.touchInnerFootprintLru(key, fpWindow);
    return fpWindow;
  }

  private touchInnerFootprintLru(key: string, fpWindow: FootprintSeriesWindow): void {
    fpWindow.lastAccessedAtMs = Date.now();
    this.footprintMap.delete(key);
    this.footprintMap.set(key, fpWindow);
    while (this.footprintMap.size > this.config.maxCachedSeries) {
      const oldestKey = this.footprintMap.keys().next().value;
      if (!oldestKey || oldestKey === key) break;
      this.footprintMap.delete(oldestKey);
    }
  }

  public async loadInitialInnerFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs?: number;
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<FootprintSeriesWindow> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = `inner::${this.makeSeriesKey(identity, params.timeframe)}`;
    const limit = Math.max(5, Math.min(200, params.limit ?? 80));

    const existing = this.footprintMap.get(key);
    if (
      !params.forceRefresh &&
      existing &&
      existing.candles.length > 0 &&
      params.startTimeMs !== undefined &&
      params.endTimeMs !== undefined
    ) {
      const firstMs = existing.candles[0].candleOpenMs;
      const lastMs = existing.candles[existing.candles.length - 1].candleOpenMs;
      const allClosedComplete = existing.candles.every(
        (c) => c.completenessStatus === 'COMPLETE' || c.completenessStatus === 'PARTIAL',
      );
      if (allClosedComplete && firstMs <= params.startTimeMs && lastMs >= params.endTimeMs - 60_000) {
        this.touchInnerFootprintLru(key, existing);
        return existing;
      }
    }

    const resp = await backendClient.fetchInnerFootprintClusters({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      startTimeMs: params.startTimeMs,
      endTimeMs: params.endTimeMs,
      limit,
    });

    const byTime = new Map<number, FootprintCandle>();
    if (existing) {
      for (const c of existing.candles) {
        byTime.set(c.candleOpenMs, c);
      }
    }
    for (const c of resp.candles ?? []) {
      byTime.set(c.candleOpenMs, c);
    }
    const sorted = Array.from(byTime.values())
      .sort((a, b) => a.candleOpenMs - b.candleOpenMs)
      .slice(-this.config.maxActiveFootprintCandles);

    const fpWindow: FootprintSeriesWindow = {
      key,
      candles: sorted,
      availability: resp.availability ?? existing?.availability ?? null,
      hasMoreBefore: (resp.candles?.length ?? 0) >= Math.min(limit, 5),
      isLoadingMore: false,
      lastAccessedAtMs: Date.now(),
    };
    this.touchInnerFootprintLru(key, fpWindow);
    return fpWindow;
  }

  public async loadOlderInnerFootprintPage(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs: number;
    limit?: number;
  }): Promise<FootprintCandle[]> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = `inner::${this.makeSeriesKey(identity, params.timeframe)}`;
    let fpWindow = this.footprintMap.get(key);
    if (!fpWindow) {
      fpWindow = {
        key,
        candles: [],
        availability: null,
        hasMoreBefore: true,
        isLoadingMore: false,
        lastAccessedAtMs: Date.now(),
      };
      this.touchInnerFootprintLru(key, fpWindow);
    }
    if (fpWindow.isLoadingMore) {
      return fpWindow.candles;
    }

    const inflightKey = `${key}::range::${params.startTimeMs ?? 'auto'}::${params.endTimeMs}`;
    const existingPromise = this.inFlightFootprintLoads.get(inflightKey);
    if (existingPromise) {
      return existingPromise;
    }

    const pageLimit = Math.max(10, Math.min(200, params.limit ?? 60));
    fpWindow.isLoadingMore = true;

    const promise = (async (): Promise<FootprintCandle[]> => {
      try {
        const resp = await backendClient.fetchInnerFootprintClusters({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          startTimeMs: params.startTimeMs,
          endTimeMs: params.endTimeMs,
          limit: pageLimit,
        });

        const byTime = new Map<number, FootprintCandle>();
        for (const c of fpWindow.candles) {
          byTime.set(c.candleOpenMs, c);
        }
        for (const c of resp.candles ?? []) {
          byTime.set(c.candleOpenMs, c);
        }
        const merged = Array.from(byTime.values()).sort(
          (a, b) => a.candleOpenMs - b.candleOpenMs,
        );
        fpWindow.candles =
          merged.length > this.config.maxActiveFootprintCandles
            ? merged.slice(0, this.config.maxActiveFootprintCandles)
            : merged;
        fpWindow.hasMoreBefore = (resp.candles?.length ?? 0) > 0;
        this.touchInnerFootprintLru(key, fpWindow);
        return fpWindow.candles;
      } finally {
        fpWindow.isLoadingMore = false;
        this.inFlightFootprintLoads.delete(inflightKey);
      }
    })();

    this.inFlightFootprintLoads.set(inflightKey, promise);
    return promise;
  }

  public async loadOlderFootprintPage(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs: number;
    limit?: number;
    maxActiveFootprintCandles?: number;
  }): Promise<FootprintCandle[]> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const fpWindow = this.footprintMap.get(key);
    if (!fpWindow || !fpWindow.hasMoreBefore || fpWindow.isLoadingMore) {
      return fpWindow?.candles ?? [];
    }

    const inflightKey = `${key}::fp::${params.endTimeMs}`;
    const existingPromise = this.inFlightFootprintLoads.get(inflightKey);
    if (existingPromise) {
      return existingPromise;
    }

    const pageLimit = Math.max(10, params.limit ?? this.config.footprintPageSize);
    const maxKeep = Math.max(pageLimit, params.maxActiveFootprintCandles ?? this.config.maxActiveFootprintCandles);
    fpWindow.isLoadingMore = true;

    const promise = (async (): Promise<FootprintCandle[]> => {
      try {
        const resp = await backendClient.fetchFootprintClusters({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          ...(typeof params.startTimeMs === 'number' ? { startTimeMs: params.startTimeMs } : {}),
          endTimeMs: params.endTimeMs,
          limit: pageLimit,
        });

        const byTime = new Map<number, FootprintCandle>();
        for (const c of resp.candles ?? []) {
          byTime.set(c.candleOpenMs, c);
        }
        for (const c of fpWindow.candles) {
          const prev = byTime.get(c.candleOpenMs);
          if (!prev || (c.updatedAtMs ?? 0) >= (prev.updatedAtMs ?? 0)) {
            byTime.set(c.candleOpenMs, c);
          }
        }
        const merged = Array.from(byTime.values()).sort(
          (a, b) => a.candleOpenMs - b.candleOpenMs,
        );
        fpWindow.candles =
          merged.length > maxKeep
            ? merged.slice(0, maxKeep)
            : merged;
        fpWindow.hasMoreBefore = (resp.candles?.length ?? 0) >= pageLimit;
        fpWindow.lastAccessedAtMs = Date.now();
        return fpWindow.candles;
      } finally {
        fpWindow.isLoadingMore = false;
        this.inFlightFootprintLoads.delete(inflightKey);
      }
    })();

    this.inFlightFootprintLoads.set(inflightKey, promise);
    return promise;
  }

  public applyLiveFootprint(
    instrumentIdOrSymbol: string,
    timeframe: string,
    event: FootprintLiveUpdateEvent,
  ): void {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const fpWindow = this.footprintMap.get(key);
    if (!fpWindow || !event?.candle) return;
    const idx = fpWindow.candles.findIndex(
      (c) => c.candleOpenMs === event.candle.candleOpenMs,
    );
    if (idx >= 0) {
      fpWindow.candles[idx] = event.candle;
    } else {
      fpWindow.candles = [...fpWindow.candles, event.candle]
        .sort((a, b) => a.candleOpenMs - b.candleOpenMs)
        .slice(-this.config.maxActiveFootprintCandles);
    }
    fpWindow.lastAccessedAtMs = Date.now();
  }
}

export const historicalDataManager = new HistoricalDataManager();
