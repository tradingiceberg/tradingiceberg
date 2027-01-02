/**
 * Browser IndexedDB Historical OHLC Cache & Zero-Jump Series Merger for Insiderview Web Terminal.
 *
 * - Strictly client-side and session-scoped (`userId + brokerId + instrumentId + timeframe`)
 *   so zero broker market data is persisted centrally and multi-user isolation is enforced.
 * - Persists up to 5,000 candles per series alongside contiguous coverage/gap metadata
 *   (`earliestMs`, `latestMs`, `exhaustedBefore`, `knownRanges`) so pan-left lazy loading
 *   only fetches truly missing ranges.
 * - Exposes instant auto-purge helpers for logout, token expiry, and broker disconnect.
 * - Gracefully degrades to an in-memory Map in private browsing or test environments.
 */

import type { CanonicalCandle, Timeframe } from '../types/market';
import {
  isExnessDirectCandleSource,
  isQuoteOrLiveCandleSource,
  mergeCandlePreservingRange,
} from '../utils/candle-merge';
import {
  isIndianMarketIdentity,
  isTraditionalForexOrIndexIdentity,
  parseTimeframeInput,
} from '../utils/timeframe';
import {
  isForexWeekendClosedUtcForAlign,
  timeframeToMobileMs,
} from './mobileTimeframeAlign';

const DB_NAME = 'insiderview_web_ohlc_v1';
const DB_VERSION = 1;
const STORE_NAME = 'ohlc_series';
const MAX_CACHED_BARS_PER_SERIES = 5_000;
const MAX_MEMORY_SERIES = 12;
const MAX_IDB_SERIES = 40;
const IDB_SERIES_TTL_MS = 14 * 86_400_000;
const IDB_OPEN_TIMEOUT_MS = 1_500;

export interface CachedCoverageRange {
  fromMs: number;
  toMs: number;
}

export interface CachedWebSeriesMeta {
  userId: string;
  brokerId: string;
  instrumentId: string;
  timeframe: Timeframe;
  earliestMs: number;
  latestMs: number;
  candleCount: number;
  exhaustedBefore: boolean;
  knownRanges: CachedCoverageRange[];
  updatedAtMs: number;
}

export type PanLeftCachePlan =
  | { action: 'exhausted' }
  | { action: 'cache_hit'; page: CanonicalCandle[]; hasMoreBefore: boolean }
  | {
      action: 'fetch';
      fetchEndMs: number;
      fetchLimit: number;
      cachedPrefix: CanonicalCandle[];
    };

interface CachedSeriesRecord {
  key: string;
  updatedAtMs: number;
  candles: CanonicalCandle[];
  meta?: CachedWebSeriesMeta;
}

const memoryFallback = new Map<string, CachedSeriesRecord>();
const seriesWriteQueues = new Map<string, Promise<void>>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let writeCounter = 0;
let activeCacheUserId = 'guest';

function normalizeUserScope(userId?: string | null): string {
  const clean = String(userId || '').trim().toLowerCase();
  return clean ? clean.replace(/[^a-z0-9._@-]/g, '_') : 'guest';
}

export function resolveCacheBrokerId(instrumentIdOrBroker?: string | null): string {
  const upper = String(instrumentIdOrBroker || '').trim().toUpperCase();
  if (!upper) return 'BYO';
  if (upper.startsWith('EXNESS') || upper.includes(':EXNESS') || upper === 'FOREX') return 'EXNESS';
  if (upper.startsWith('BINANCE') || upper.includes(':BINANCE')) return 'BINANCE';
  if (upper.startsWith('COINDCX') || upper.includes(':COINDCX')) return 'COINDCX';
  if (upper.startsWith('DELTA') || upper.includes(':DELTA')) return 'DELTA';
  if (upper.startsWith('CTRADER') || upper.includes(':CTRADER')) return 'CTRADER';
  if (upper.startsWith('MT5') || upper.includes(':MT5')) return 'MT5';
  if (
    upper.startsWith('FYERS') ||
    upper.startsWith('NSE') ||
    upper.startsWith('BSE') ||
    upper.startsWith('MCX') ||
    upper.startsWith('DHAN') ||
    upper.startsWith('ZERODHA') ||
    upper.startsWith('UPSTOX') ||
    upper.startsWith('ANGEL') ||
    upper.startsWith('INDIAN')
  ) {
    return 'INDIAN';
  }
  return 'BYO';
}

export function getWebHistoryCacheUserId(): string {
  return activeCacheUserId;
}

/**
 * Sets the active user scope for session-scoped candle caching.
 * When switching from one authenticated user to another, immediately clears stale in-memory
 * entries and purges the prior user's IndexedDB cache records in the background.
 */
export function setWebHistoryCacheUserId(userId: string | null | undefined): void {
  const next = normalizeUserScope(userId);
  const prev = activeCacheUserId;
  activeCacheUserId = next;
  if (prev !== next) {
    for (const [k, rec] of Array.from(memoryFallback.entries())) {
      const recUser = rec.meta?.userId ?? 'guest';
      if (recUser !== next) {
        memoryFallback.delete(k);
      }
    }
    if (next !== 'guest') {
      void purgeCachedWebCandlesForOtherUsers(next);
    }
  }
}

function setMemoryLru(key: string, record: CachedSeriesRecord): void {
  if (memoryFallback.has(key)) {
    memoryFallback.delete(key);
  }
  memoryFallback.set(key, record);
  while (memoryFallback.size > MAX_MEMORY_SERIES) {
    const oldestKey = memoryFallback.keys().next().value;
    if (!oldestKey) break;
    memoryFallback.delete(oldestKey);
  }
}

export function getMemoryHistoryCacheSize(): number {
  return memoryFallback.size;
}

function openHistoryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!db) dbPromise = null;
      resolve(db);
    };
    const timer = setTimeout(() => finish(null), IDB_OPEN_TIMEOUT_MS);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onblocked = () => finish(null);
      req.onsuccess = () => {
        const db = req.result;
        if (settled) {
          try {
            db.close();
          } catch {
            // ignore
          }
          return;
        }
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          dbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => finish(null);
    } catch {
      finish(null);
    }
  });
  return dbPromise;
}

export function makeSeriesCacheKey(
  instrumentId: string,
  timeframe: Timeframe,
  scope?: { userId?: string | null; brokerId?: string | null },
): string {
  const userId = normalizeUserScope(scope?.userId ?? activeCacheUserId);
  const brokerId = resolveCacheBrokerId(scope?.brokerId ?? instrumentId);
  return `u:${userId}::b:${brokerId}::${instrumentId}::${timeframe}`;
}

function hasExnessMultiDayHole(
  prevOpenMs: number,
  nextOpenMs: number,
  timeframe: Timeframe | string,
  instrumentId: string,
): boolean {
  if (!Number.isFinite(prevOpenMs) || !Number.isFinite(nextOpenMs) || nextOpenMs <= prevOpenMs) {
    return false;
  }
  const diffMs = nextOpenMs - prevOpenMs;
  const tfMs = webCacheTfToMs(timeframe);
  // Tolerate brief thin-minute broker pauses, but catch multi-day disconnected cache holes
  if (diffMs <= Math.max(tfMs * 8, 24 * 3_600_000)) {
    return false;
  }
  return hasUnexpectedCandleTimeGap(prevOpenMs, nextOpenMs, timeframe, instrumentId);
}

export function computeKnownCoverageRanges(
  candles: readonly CanonicalCandle[],
  timeframe: Timeframe | string,
  instrumentId: string,
): CachedCoverageRange[] {
  if (!candles || candles.length === 0) return [];
  const sample = candles[candles.length - 1] ?? candles[0];
  const isBrokerAuthoritativeExness =
    isExnessDirectCandleSource(candles[candles.length - 1]?.source) ||
    isExnessDirectCandleSource(candles[0]?.source);
  const ranges: CachedCoverageRange[] = [];
  let segStart = candles[0].openTimeMs;
  let prev = candles[0].openTimeMs;
  for (let i = 1; i < candles.length; i += 1) {
    const cur = candles[i].openTimeMs;
    const isHole = isBrokerAuthoritativeExness
      ? hasExnessMultiDayHole(prev, cur, timeframe, instrumentId)
      : hasUnexpectedCandleTimeGap(prev, cur, timeframe, instrumentId, sample);
    if (isHole) {
      ranges.push({ fromMs: segStart, toMs: prev });
      segStart = cur;
    }
    prev = cur;
  }
  ranges.push({ fromMs: segStart, toMs: prev });
  return ranges;
}

function buildSeriesMeta(
  instrumentId: string,
  timeframe: Timeframe,
  candles: readonly CanonicalCandle[],
  updatedAtMs: number,
  prevMeta?: CachedWebSeriesMeta | null,
  exhaustedBeforeOverride?: boolean,
  wasTrimmedByCap = false,
): CachedWebSeriesMeta {
  const userId = activeCacheUserId;
  const brokerId = resolveCacheBrokerId(instrumentId);
  const earliestMs = candles.length > 0 ? candles[0].openTimeMs : prevMeta?.earliestMs ?? 0;
  const latestMs = candles.length > 0 ? candles[candles.length - 1].openTimeMs : prevMeta?.latestMs ?? 0;
  const exhaustedBefore = wasTrimmedByCap
    ? false
    : exhaustedBeforeOverride !== undefined
      ? exhaustedBeforeOverride
      : Boolean(
          prevMeta?.exhaustedBefore &&
            prevMeta.earliestMs > 0 &&
            earliestMs > 0 &&
            earliestMs <= prevMeta.earliestMs,
        );
  return {
    userId,
    brokerId,
    instrumentId,
    timeframe,
    earliestMs,
    latestMs,
    candleCount: candles.length,
    exhaustedBefore,
    knownRanges: computeKnownCoverageRanges(candles, timeframe, instrumentId),
    updatedAtMs,
  };
}

/**
 * Gap-aware pan-left planner: inspects cached candles + coverage metadata before hitting any broker API.
 *  - Returns `exhausted` when broker already confirmed earliest history at/before `endTimeMs`.
 *  - Returns `cache_hit` when IndexedDB already holds a full contiguous page strictly older than `endTimeMs`.
 *  - Returns `fetch` narrowed to ONLY the uncached older segment when a partial contiguous prefix exists.
 */
export function planPanLeftFetchFromCache(
  candles: readonly CanonicalCandle[],
  meta: CachedWebSeriesMeta | null,
  endTimeMs: number,
  timeframe: Timeframe,
  limit: number,
): PanLeftCachePlan {
  const safeLimit = Math.max(20, limit);
  const olderCached = candles.filter((c) => c.openTimeMs <= endTimeMs);

  if (olderCached.length === 0) {
    if (meta?.exhaustedBefore && meta.earliestMs > 0 && endTimeMs <= meta.earliestMs) {
      return { action: 'exhausted' };
    }
    return { action: 'fetch', fetchEndMs: endTimeMs, fetchLimit: safeLimit, cachedPrefix: [] };
  }

  const sampleOlder = olderCached[olderCached.length - 1] ?? olderCached[0];
  const isBrokerAuthoritativeExness =
    isExnessDirectCandleSource(olderCached[olderCached.length - 1]?.source) ||
    isExnessDirectCandleSource(olderCached[0]?.source);
  const checkHole = (a: number, b: number, id: string) =>
    isBrokerAuthoritativeExness
      ? hasExnessMultiDayHole(a, b, timeframe, id)
      : hasUnexpectedCandleTimeGap(a, b, timeframe, id, sampleOlder);

  const contiguousWithBoundary = !checkHole(
    olderCached[olderCached.length - 1].openTimeMs,
    endTimeMs,
    meta?.instrumentId || olderCached[0].instrumentId || '',
  );

  if (!contiguousWithBoundary) {
    return { action: 'fetch', fetchEndMs: endTimeMs, fetchLimit: safeLimit, cachedPrefix: [] };
  }

  // Take only the contiguous tail immediately preceding `endTimeMs`
  let contiguousStartIdx = olderCached.length - 1;
  for (let i = olderCached.length - 1; i >= 1; i -= 1) {
    if (
      checkHole(
        olderCached[i - 1].openTimeMs,
        olderCached[i].openTimeMs,
        meta?.instrumentId || olderCached[i].instrumentId || '',
      )
    ) {
      break;
    }
    contiguousStartIdx = i - 1;
  }

  const contiguousOlder = olderCached.slice(contiguousStartIdx);
  const minHitBars = Math.min(safeLimit, 80);

  if (contiguousOlder.length >= minHitBars) {
    const page = contiguousOlder.slice(-safeLimit);
    const hitsExhaustedFloor = Boolean(
      meta?.exhaustedBefore &&
        meta.earliestMs > 0 &&
        page.length > 0 &&
        page[0].openTimeMs <= meta.earliestMs,
    );
    return {
      action: 'cache_hit',
      page,
      hasMoreBefore: !hitsExhaustedFloor,
    };
  }

  // If the entire cached tail is already exhausted at the broker floor, return what we have without hitting API!
  if (
    meta?.exhaustedBefore &&
    meta.earliestMs > 0 &&
    contiguousOlder[0].openTimeMs <= meta.earliestMs
  ) {
    return {
      action: 'cache_hit',
      page: contiguousOlder,
      hasMoreBefore: false,
    };
  }

  // Partial contiguous prefix cached: only fetch the uncached older slice strictly before `contiguousOlder[0]`!
  const remainingNeeded = Math.max(20, safeLimit - contiguousOlder.length);
  return {
    action: 'fetch',
    fetchEndMs: Math.max(0, contiguousOlder[0].openTimeMs - 1),
    fetchLimit: remainingNeeded,
    cachedPrefix: contiguousOlder,
  };
}

const IST_OFFSET_MS = 19_800_000;

function webCacheTfToMs(tf: Timeframe | string): number {
  return timeframeToMobileMs(tf);
}

function classifyCacheMarketKind(
  instrumentId: string,
  sampleCandle?: Pick<CanonicalCandle, 'instrumentId' | 'provider' | 'source'> | null,
): 'CRYPTO' | 'FOREX' | 'NSE' {
  if (isIndianMarketIdentity(instrumentId, sampleCandle)) {
    return 'NSE';
  }
  if (isTraditionalForexOrIndexIdentity(instrumentId, sampleCandle)) {
    return 'FOREX';
  }
  return 'CRYPTO';
}

/**
 * Returns `true` when two consecutive timestamps in a series are separated by an unexplained
 * missing-bar hole (e.g. stale yesterday IndexedDB cache stitched onto today's fresh fetch),
 * while allowing legitimate weekend, overnight, daily maintenance, and exchange holiday closures.
 */
export function hasUnexpectedCandleTimeGap(
  prevOpenMs: number,
  nextOpenMs: number,
  timeframe: Timeframe | string,
  instrumentId: string,
  sampleCandle?: Pick<CanonicalCandle, 'instrumentId' | 'provider' | 'source'> | null,
): boolean {
  if (!Number.isFinite(prevOpenMs) || !Number.isFinite(nextOpenMs) || nextOpenMs <= prevOpenMs) {
    return false;
  }
  const diffMs = nextOpenMs - prevOpenMs;
  const tf = String(timeframe || '1h').trim();
  const parsed = parseTimeframeInput(tf);
  const tfMs = webCacheTfToMs(tf);

  if (parsed?.unit === 'T') {
    return false;
  }
  if (parsed?.unit === 's') {
    return diffMs > Math.max(tfMs * 4, 15_000);
  }
  if (parsed?.unit === 'M') {
    const maxMonthDays = parsed.count >= 12 ? parsed.count * 34 : Math.max(45, parsed.count * 35);
    return diffMs > maxMonthDays * 86_400_000;
  }
  if (parsed?.unit === 'W') {
    return diffMs > (parsed.count * 7 + 11) * 86_400_000;
  }

  const kind = classifyCacheMarketKind(instrumentId, sampleCandle);
  if (kind === 'CRYPTO') {
    // Allow brief thin-pair inactivity on CoinDCX INR 1m bars while catching multi-bar cache holes
    const isThinInr = String(instrumentId || '').toUpperCase().endsWith('INR');
    const maxMult = isThinInr && tfMs <= 300_000 ? 12 : 2.5;
    return diffMs > Math.max(tfMs * maxMult, tfMs + 60_000);
  }

  if (kind === 'NSE') {
    if (parsed?.unit === 'D') {
      return diffMs > (parsed.count + 9) * 86_400_000;
    }
    const prevIstDay = Math.floor((prevOpenMs + IST_OFFSET_MS) / 86_400_000);
    const nextIstDay = Math.floor((nextOpenMs + IST_OFFSET_MS) / 86_400_000);
    if (prevIstDay === nextIstDay) {
      return diffMs > Math.max(tfMs * 3, 20 * 60_000);
    }
    // Overnight / weekend / long holiday closure (up to 7 calendar days)
    return diffMs > Math.max(8 * 86_400_000, tfMs * 2.5);
  }

  // FOREX / METALS / ENERGY
  if (parsed?.unit === 'D') {
    return diffMs > (parsed.count + 5) * 86_400_000;
  }
  // Normal intra-week trading (including 1-2h daily Gold/Oil maintenance breaks & multi-hour custom TFs)
  if (diffMs <= Math.max(tfMs * 3, 4 * 3_600_000)) {
    return false;
  }
  // Standard Friday -> Sunday/Monday weekend closure (or 3-day Christmas/New Year weekend up to 84h)
  const prevDow = new Date(prevOpenMs).getUTCDay();
  const nextDow = new Date(nextOpenMs).getUTCDay();
  const isWeekendCross =
    (prevDow === 5 && (nextDow === 0 || nextDow === 1) && diffMs <= Math.max(80 * 3_600_000, tfMs + 66 * 3_600_000)) ||
    diffMs <= Math.max(34 * 3_600_000, tfMs + 28 * 3_600_000); // Single-day holiday break (e.g. Christmas Dec 24 -> Dec 26)
  return !isWeekendCross;
}

/**
 * Trims away any disconnected stale history strictly older than the most recent unexplained
 * time hole so charts never stitch yesterday's cache across missing bars onto today's candles.
 */
export function trimToLatestContiguousSegment(
  candles: readonly CanonicalCandle[],
  timeframe: Timeframe | string,
  instrumentId: string,
): CanonicalCandle[] {
  if (candles.length < 2) return [...candles];
  const sample = candles[candles.length - 1] ?? candles[0];
  for (let i = candles.length - 1; i >= 1; i -= 1) {
    if (hasUnexpectedCandleTimeGap(candles[i - 1].openTimeMs, candles[i].openTimeMs, timeframe, instrumentId, sample)) {
      return candles.slice(i);
    }
  }
  return [...candles];
}

/**
 * Merges two OHLC arrays sorted ascending by `openTimeMs`, deduplicating overlaps (newer wins),
 * and reports exact `prependedCount` of bars strictly earlier than `existing[0].openTimeMs`
 * so the chart viewport can shift its logical range without any visual jump.
 *
 * When `timeframe` and `instrumentId` are provided, guarantees zero missing-bar holes at the
 * merge boundary: if stale cached bars are separated from fresher bars by an unexplained time
 * gap, the disconnected older tail is discarded so scroll-left pagination fetches true contiguous history.
 */
export function mergeAndDedupeCandles(
  incomingOlderOrFresh: readonly CanonicalCandle[],
  existing: readonly CanonicalCandle[],
  maxBars = 8_000,
  continuity?: { timeframe: Timeframe; instrumentId: string },
): { merged: CanonicalCandle[]; prependedCount: number } {
  const prevFirstTs = existing.length > 0 ? existing[0].openTimeMs : Number.POSITIVE_INFINITY;
  const byTs = new Map<number, CanonicalCandle>();

  for (const bar of incomingOlderOrFresh) {
    if (
      bar &&
      Number.isFinite(bar.openTimeMs) &&
      Number.isFinite(bar.open) &&
      Number.isFinite(bar.high) &&
      Number.isFinite(bar.low) &&
      Number.isFinite(bar.close) &&
      bar.open > 0 &&
      bar.high > 0 &&
      bar.low > 0 &&
      bar.close > 0
    ) {
      byTs.set(bar.openTimeMs, bar);
    }
  }
  for (const bar of existing) {
    if (
      bar &&
      Number.isFinite(bar.openTimeMs) &&
      Number.isFinite(bar.open) &&
      Number.isFinite(bar.high) &&
      Number.isFinite(bar.low) &&
      Number.isFinite(bar.close) &&
      bar.open > 0 &&
      bar.high > 0 &&
      bar.low > 0 &&
      bar.close > 0
    ) {
      // Keep fresher bar if timestamps match, while ALWAYS letting authoritative broker REST
      // bars heal quote-synthesized / live-rolled candles and never letting incomplete bars
      // downgrade completed candles or undefined ingestedAt drop fresh updates!
      const prev = byTs.get(bar.openTimeMs);
      if (!prev) {
        byTs.set(bar.openTimeMs, bar);
      } else if (
        isQuoteOrLiveCandleSource(prev.source) ||
        isQuoteOrLiveCandleSource(bar.source) ||
        prev.isComplete !== bar.isComplete
      ) {
        byTs.set(bar.openTimeMs, mergeCandlePreservingRange(prev, bar));
      } else {
        const prevMs = prev.ingestedAt ? Date.parse(prev.ingestedAt) : NaN;
        const barMs = bar.ingestedAt ? Date.parse(bar.ingestedAt) : NaN;
        if (!Number.isFinite(prevMs) || (Number.isFinite(barMs) && barMs >= prevMs) || !Number.isFinite(barMs)) {
          byTs.set(bar.openTimeMs, bar);
        }
      }
    }
  }

  let merged = Array.from(byTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
  const isBrokerAuthoritativeExness =
    merged.length > 0 &&
    (isExnessDirectCandleSource(merged[merged.length - 1]?.source) ||
      isExnessDirectCandleSource(merged[0]?.source));
  // Only run stitch-boundary gap trimming when actually combining two non-empty datasets (e.g. cache + fresh),
  // NEVER chop a single authoritative broker REST response!
  const isStitchingTwoSets = incomingOlderOrFresh.length > 0 && existing.length > 0;
  if (continuity && isStitchingTwoSets && merged.length >= 2) {
    if (!isBrokerAuthoritativeExness) {
      merged = trimToLatestContiguousSegment(merged, continuity.timeframe, continuity.instrumentId);
    } else {
      for (let i = merged.length - 1; i >= 1; i -= 1) {
        if (hasExnessMultiDayHole(merged[i - 1].openTimeMs, merged[i].openTimeMs, continuity.timeframe, continuity.instrumentId)) {
          merged = merged.slice(i);
          break;
        }
      }
    }
  }
  if (merged.length > maxBars) {
    merged = merged.slice(merged.length - maxBars);
  }

  let prependedCount = 0;
  if (Number.isFinite(prevFirstTs)) {
    for (const bar of merged) {
      if (bar.openTimeMs < prevFirstTs) {
        prependedCount += 1;
      } else {
        break;
      }
    }
  }

  return { merged, prependedCount };
}

export function sanitizeCachedCandlesForSeries(
  candles: readonly CanonicalCandle[],
  instrumentId: string,
  timeframe: Timeframe,
): CanonicalCandle[] {
  const marketKind = classifyCacheMarketKind(instrumentId);
  const tfMs = webCacheTfToMs(timeframe);
  const isBrokerAuthoritativeExness =
    candles.length > 0 &&
    (isExnessDirectCandleSource(candles[candles.length - 1]?.source) ||
      isExnessDirectCandleSource(candles[0]?.source));
  const stripClosedForexSubDaily =
    !isBrokerAuthoritativeExness && marketKind === 'FOREX' && tfMs > 0 && tfMs < 86_400_000;

  const valid = candles.filter((c) => {
    if (
      !c ||
      (c.instrumentId && c.instrumentId !== instrumentId) ||
      (c.timeframe && c.timeframe !== timeframe) ||
      !Number.isFinite(c.openTimeMs) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0
    ) {
      return false;
    }
    // Purge zombie Forex weekend / NY-rollover holiday bars (e.g. Dec 25 Christmas / Jan 1)
    // previously persisted in IndexedDB so refresh NEVER resurrects closed-market garbage!
    if (stripClosedForexSubDaily) {
      const openClosed = isForexWeekendClosedUtcForAlign(c.openTimeMs);
      if (openClosed && isForexWeekendClosedUtcForAlign(c.openTimeMs + tfMs - 1)) {
        return false;
      }
    }
    return true;
  });
  if (valid.length < 3) return valid;
  if (isBrokerAuthoritativeExness) {
    // Direct authenticated Exness broker candles reflect genuine broker ticks/sessions;
    // forgive brief quiet broker minutes, while still trimming multi-day disconnected cache holes!
    for (let i = valid.length - 1; i >= 1; i -= 1) {
      if (hasExnessMultiDayHole(valid[i - 1].openTimeMs, valid[i].openTimeMs, timeframe, instrumentId)) {
        return valid.slice(i);
      }
    }
    return valid;
  }

  const upperId = instrumentId.toUpperCase();
  const isOption = upperId.startsWith('NSE_OPT:') || upperId.startsWith('COINDCX_OPT:') || upperId.startsWith('BSE_OPT:');
  if (isOption) {
    // Option premiums routinely move 30%-200%+ intraday/on expiry — never clip valid option wicks/spikes
    return trimToLatestContiguousSegment(valid, timeframe, instrumentId);
  }
  const isCrypto =
    upperId.startsWith('BINANCE_') ||
    upperId.startsWith('BINANCE:') ||
    upperId.startsWith('COINDCX_') ||
    upperId.startsWith('COINDCX:') ||
    upperId.startsWith('DERIBIT:');
  const spikeLimit = isCrypto ? 0.65 : 0.35;
  const isOutlierRatio = (a: number, b: number) => a > 0 && b > 0 && (a / b > 1 + spikeLimit || b / a > 1 + spikeLimit);
  const neighborConsistent = (a: number, b: number) =>
    a > 0 && b > 0 && Math.abs(a - b) / Math.max(a, b) <= 0.35;

  // Drop only isolated 1-bar cross-symbol close spikes while preserving multi-year trend history
  const cleanBars: CanonicalCandle[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const bar = valid[i];
    const prev = cleanBars.length > 0 ? cleanBars[cleanBars.length - 1] : null;
    const next = i + 1 < valid.length ? valid[i + 1] : null;
    if (prev && next && isOutlierRatio(bar.close, prev.close) && isOutlierRatio(bar.close, next.close) && neighborConsistent(prev.close, next.close)) {
      continue;
    }
    if (!next && prev && isOutlierRatio(bar.close, prev.close) && cleanBars.length >= 2) {
      const prev2 = cleanBars[cleanBars.length - 2];
      if (neighborConsistent(prev.close, prev2.close)) {
        continue;
      }
    }
    cleanBars.push(bar);
  }
  if (cleanBars.length === 0) return [];

  // Heal cross-symbol giant poisoned wicks against immediate previous bar
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < cleanBars.length; i += 1) {
    const bar = cleanBars[i];
    const prevClose = out.length > 0 ? out[out.length - 1].close : bar.close;
    const lowDev = prevClose > 0 ? (prevClose - bar.low) / prevClose : 0;
    const highDev = prevClose > 0 ? (bar.high - prevClose) / prevClose : 0;
    const closeDiff = prevClose > 0 ? Math.abs(bar.close - prevClose) / prevClose : 0;
    const wickLimit = isCrypto ? 0.60 : 0.35;
    if (closeDiff <= 0.25 && (lowDev > wickLimit || highDev > wickLimit)) {
      const safeOpen = Math.abs(bar.open - prevClose) / prevClose > wickLimit ? prevClose : bar.open;
      const clampedLow = lowDev > wickLimit ? Math.min(safeOpen, bar.close) : bar.low;
      const clampedHigh = highDev > wickLimit ? Math.max(safeOpen, bar.close) : bar.high;
      out.push({
        ...bar,
        open: safeOpen,
        high: Math.max(clampedHigh, safeOpen, bar.close),
        low: Math.min(clampedLow, safeOpen, bar.close),
      });
    } else {
      out.push(bar);
    }
  }
  return trimToLatestContiguousSegment(out, timeframe, instrumentId);
}

async function pruneOldIdbSeries(db: IDBDatabase, forceHalfEvict = false): Promise<void> {
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const cutoff = Date.now() - IDB_SERIES_TTL_MS;
      const entries: Array<{ key: string; updatedAtMs: number }> = [];
      const staleKeys: string[] = [];

      // Stream cursor metadata without holding full candle arrays in memory simultaneously
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const rec = cursor.value as Partial<CachedSeriesRecord> | undefined;
          const k = typeof rec?.key === 'string' ? rec.key : String(cursor.key);
          const ts = typeof rec?.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs) ? rec.updatedAtMs : 0;
          if (!ts || ts < cutoff) {
            staleKeys.push(k);
          } else {
            entries.push({ key: k, updatedAtMs: ts });
          }
          cursor.continue();
          return;
        }
        for (const k of staleKeys) {
          store.delete(k);
        }
        if (entries.length === 0) return;
        entries.sort((a, b) => a.updatedAtMs - b.updatedAtMs);
        const rawDropCount = forceHalfEvict
          ? Math.max(1, Math.floor(entries.length / 2))
          : Math.max(0, entries.length - MAX_IDB_SERIES);
        const extraDropCount = Math.min(entries.length, rawDropCount);
        for (let i = 0; i < extraDropCount; i += 1) {
          store.delete(entries[i].key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadCachedWebSeriesWithMeta(
  instrumentId: string,
  timeframe: Timeframe,
): Promise<{ candles: CanonicalCandle[]; meta: CachedWebSeriesMeta | null }> {
  const capturedUser = activeCacheUserId;
  const key = makeSeriesCacheKey(instrumentId, timeframe, { userId: capturedUser });
  const cutoff = Date.now() - IDB_SERIES_TTL_MS;
  const mem = memoryFallback.get(key);
  if (mem && (!mem.updatedAtMs || mem.updatedAtMs >= cutoff)) {
    const cleaned =
      mem.candles.length > 0
        ? sanitizeCachedCandlesForSeries(mem.candles, instrumentId, timeframe)
        : [];
    const meta =
      mem.meta ??
      (cleaned.length > 0
        ? buildSeriesMeta(instrumentId, timeframe, cleaned, mem.updatedAtMs)
        : null);
    setMemoryLru(key, { ...mem, candles: cleaned, meta: meta ?? undefined });
    return { candles: cleaned, meta };
  }

  const db = await openHistoryDb();
  if (!db || activeCacheUserId !== capturedUser) return { candles: [], meta: null };

  return new Promise<{ candles: CanonicalCandle[]; meta: CachedWebSeriesMeta | null }>((resolve) => {
    let settled = false;
    let txRef: IDBTransaction | null = null;
    const finish = (val: { candles: CanonicalCandle[]; meta: CachedWebSeriesMeta | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(readTimer);
      resolve(val);
    };
    const readTimer = setTimeout(() => {
      try {
        txRef?.abort();
      } catch {
        // ignore abort on completed transaction
      }
      finish({ candles: [], meta: null });
    }, 1_200);
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      txRef = tx;
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        if (settled || activeCacheUserId !== capturedUser) {
          finish({ candles: [], meta: null });
          return;
        }
        const rec = req.result as CachedSeriesRecord | undefined;
        if (rec && (!rec.updatedAtMs || rec.updatedAtMs >= cutoff)) {
          const cleaned =
            Array.isArray(rec.candles) && rec.candles.length > 0
              ? sanitizeCachedCandlesForSeries(rec.candles, instrumentId, timeframe)
              : [];
          const meta =
            rec.meta ??
            (cleaned.length > 0
              ? buildSeriesMeta(instrumentId, timeframe, cleaned, rec.updatedAtMs)
              : null);
          setMemoryLru(key, { ...rec, candles: cleaned, meta: meta ?? undefined });
          finish({ candles: cleaned, meta });
        } else {
          finish({ candles: [], meta: null });
        }
      };
      req.onerror = () => finish({ candles: [], meta: null });
      tx.onabort = () => finish({ candles: [], meta: null });
    } catch (err) {
      if ((err as { name?: string })?.name === 'InvalidStateError') {
        dbPromise = null;
      }
      finish({ candles: [], meta: null });
    }
  });
}

export async function loadCachedWebCandles(
  instrumentId: string,
  timeframe: Timeframe,
): Promise<CanonicalCandle[]> {
  const { candles } = await loadCachedWebSeriesWithMeta(instrumentId, timeframe);
  return candles;
}

export async function saveCachedWebCandles(
  instrumentId: string,
  timeframe: Timeframe,
  candles: readonly CanonicalCandle[],
  options?: { exhaustedBefore?: boolean; expectedUserId?: string },
): Promise<void> {
  if (!candles || candles.length === 0) return;
  const writeUser = options?.expectedUserId
    ? normalizeUserScope(options.expectedUserId)
    : activeCacheUserId;
  if (activeCacheUserId !== writeUser) return;
  const key = makeSeriesCacheKey(instrumentId, timeframe, { userId: writeUser });
  const wasTrimmedByCap = candles.length > MAX_CACHED_BARS_PER_SERIES;
  const trimmed = wasTrimmedByCap
    ? candles.slice(candles.length - MAX_CACHED_BARS_PER_SERIES)
    : [...candles];
  const nowMs = Date.now();
  const prevMeta = memoryFallback.get(key)?.meta ?? null;
  const record: CachedSeriesRecord = {
    key,
    updatedAtMs: nowMs,
    candles: trimmed,
    meta: buildSeriesMeta(
      instrumentId,
      timeframe,
      trimmed,
      nowMs,
      prevMeta,
      options?.exhaustedBefore,
      wasTrimmedByCap,
    ),
  };
  setMemoryLru(key, record);

  const db = await openHistoryDb();
  if (!db || activeCacheUserId !== writeUser) return;

  const putOnce = (targetDb: IDBDatabase) =>
    new Promise<'ok' | 'quota' | 'err'>((resolve) => {
      try {
        const tx = targetDb.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve('ok');
        tx.onerror = () => {
          const name = tx.error?.name || '';
          resolve(name === 'QuotaExceededError' ? 'quota' : 'err');
        };
        tx.onabort = () => {
          const name = tx.error?.name || '';
          resolve(name === 'QuotaExceededError' ? 'quota' : 'err');
        };
      } catch (err) {
        if ((err as { name?: string })?.name === 'InvalidStateError') {
          dbPromise = null;
        }
        resolve('err');
      }
    });

  const status = await putOnce(db);
  if (status === 'quota') {
    await pruneOldIdbSeries(db, true);
    await putOnce(db);
    return;
  }
  writeCounter += 1;
  if (writeCounter % 8 === 0) {
    void pruneOldIdbSeries(db, false);
  }
}

/**
 * Serialized read-merge-write helper for IndexedDB candle persistence.
 * Prevents concurrent tail reconciles and full history loads from clobbering each other
 * or shrinking cached history to a tiny reconciled slice.
 */
export async function mergeAndSaveCachedWebCandles(
  instrumentId: string,
  timeframe: Timeframe,
  incomingCandles: readonly CanonicalCandle[],
  options?: { exhaustedBefore?: boolean; expectedUserId?: string },
): Promise<void> {
  if (!incomingCandles || incomingCandles.length === 0) return;
  const writeUser = options?.expectedUserId
    ? normalizeUserScope(options.expectedUserId)
    : activeCacheUserId;
  if (activeCacheUserId !== writeUser) return;
  const key = makeSeriesCacheKey(instrumentId, timeframe, { userId: writeUser });
  const prevChain = seriesWriteQueues.get(key) ?? Promise.resolve();
  const nextChain = prevChain
    .catch(() => {})
    .then(async () => {
      if (activeCacheUserId !== writeUser) return;
      const prevIdb = await loadCachedWebCandles(instrumentId, timeframe).catch(() => []);
      if (activeCacheUserId !== writeUser) return;
      const { merged } = mergeAndDedupeCandles(prevIdb, incomingCandles, MAX_CACHED_BARS_PER_SERIES, {
        timeframe,
        instrumentId,
      });
      await saveCachedWebCandles(instrumentId, timeframe, merged, {
        ...(options?.exhaustedBefore ? { exhaustedBefore: true } : {}),
        expectedUserId: writeUser,
      });
    });
  seriesWriteQueues.set(key, nextChain);
  try {
    await nextChain;
  } finally {
    if (seriesWriteQueues.get(key) === nextChain) {
      seriesWriteQueues.delete(key);
    }
  }
}

export async function markWebSeriesExhaustedBefore(
  instrumentId: string,
  timeframe: Timeframe,
  earliestMs?: number,
): Promise<void> {
  const capturedUser = activeCacheUserId;
  const loaded = await loadCachedWebSeriesWithMeta(instrumentId, timeframe);
  if (activeCacheUserId !== capturedUser) return;
  if (loaded.candles.length > 0) {
    const tfMs = Math.max(1_000, webCacheTfToMs(timeframe));
    // Only mark the cached slice exhausted if the broker floor was reached at/near its earliest bar
    if (
      earliestMs !== undefined &&
      Number.isFinite(earliestMs) &&
      earliestMs < loaded.candles[0].openTimeMs - tfMs
    ) {
      return;
    }
    await saveCachedWebCandles(instrumentId, timeframe, loaded.candles, {
      exhaustedBefore: true,
      expectedUserId: capturedUser,
    });
    return;
  }
  if (!earliestMs || !Number.isFinite(earliestMs)) return;
  const key = makeSeriesCacheKey(instrumentId, timeframe);
  const nowMs = Date.now();
  const record: CachedSeriesRecord = {
    key,
    updatedAtMs: nowMs,
    candles: [],
    meta: {
      userId: activeCacheUserId,
      brokerId: resolveCacheBrokerId(instrumentId),
      instrumentId,
      timeframe,
      earliestMs,
      latestMs: earliestMs,
      candleCount: 0,
      exhaustedBefore: true,
      knownRanges: [],
      updatedAtMs: nowMs,
    },
  };
  setMemoryLru(key, record);
  const db = await openHistoryDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Compliance Auto-Purge: wipes ALL session-scoped candle records from both RAM and IndexedDB.
 * Invoked immediately on user logout, session revocation, or token expiry.
 */
export async function purgeAllCachedWebCandles(): Promise<number> {
  let removed = memoryFallback.size;
  memoryFallback.clear();

  const db = await openHistoryDb();
  if (!db) return removed;

  const idbRemoved = await new Promise<number>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const countReq = store.count();
      let count = 0;
      countReq.onsuccess = () => {
        count = typeof countReq.result === 'number' ? countReq.result : 0;
      };
      store.clear();
      tx.oncomplete = () => resolve(count);
      tx.onerror = () => resolve(0);
      tx.onabort = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
  return Math.max(removed, idbRemoved);
}

/**
 * Selective Compliance Purge: deletes all cached candles belonging to a specific disconnected broker.
 */
export async function purgeCachedWebCandlesByBroker(brokerIdOrFamily: string): Promise<number> {
  const targetBroker = resolveCacheBrokerId(brokerIdOrFamily);
  const brokerTag = `::b:${targetBroker}::`;
  let removed = 0;

  for (const [k, rec] of Array.from(memoryFallback.entries())) {
    if (rec.meta?.brokerId === targetBroker || k.includes(brokerTag)) {
      memoryFallback.delete(k);
      removed += 1;
    }
  }

  const db = await openHistoryDb();
  if (!db) return removed;

  const idbRemoved = await new Promise<number>((resolve) => {
    let deleted = 0;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const rec = cursor.value as Partial<CachedSeriesRecord> | undefined;
        const keyStr = typeof rec?.key === 'string' ? rec.key : String(cursor.key);
        const recBroker = rec?.meta?.brokerId ?? resolveCacheBrokerId(keyStr);
        if (recBroker === targetBroker || keyStr.includes(brokerTag)) {
          cursor.delete();
          deleted += 1;
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => resolve(deleted);
      tx.onabort = () => resolve(deleted);
    } catch {
      resolve(deleted);
    }
  });
  return Math.max(removed, idbRemoved);
}

/**
 * Account-Switch Isolation Purge: deletes any stale IndexedDB candle records left behind by a prior user.
 */
export async function purgeCachedWebCandlesForOtherUsers(activeUserId: string): Promise<number> {
  const keepUser = normalizeUserScope(activeUserId);
  const keepPrefix = `u:${keepUser}::`;
  let removed = 0;

  for (const [k, rec] of Array.from(memoryFallback.entries())) {
    const recUser = rec.meta?.userId ?? 'guest';
    if (recUser !== keepUser && !k.startsWith(keepPrefix)) {
      memoryFallback.delete(k);
      removed += 1;
    }
  }

  const db = await openHistoryDb();
  if (!db) return removed;

  const idbRemoved = await new Promise<number>((resolve) => {
    let deleted = 0;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const rec = cursor.value as Partial<CachedSeriesRecord> | undefined;
        const keyStr = typeof rec?.key === 'string' ? rec.key : String(cursor.key);
        const recUser = rec?.meta?.userId;
        if ((recUser && recUser !== keepUser) || (!recUser && !keyStr.startsWith(keepPrefix))) {
          cursor.delete();
          deleted += 1;
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => resolve(deleted);
      tx.onabort = () => resolve(deleted);
    } catch {
      resolve(deleted);
    }
  });
  return Math.max(removed, idbRemoved);
}
