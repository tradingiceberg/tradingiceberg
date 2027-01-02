/**
 * Exness Direct Trader API v1 Live Chart Candle & Real-Time Quote Stream Engine
 *
 * Bridges a user's connected Exness Direct API (Cloudflare Worker `/api/exness/*`) into
 * TradingIceberg's zero-React `liveMarketBus`, `tickAggregator`, and `CanonicalCandle` chart
 * pipeline across Desktop, Web & Android Mobile — 24/7 even when the user's laptop is off.
 */

import type { CanonicalCandle, InstrumentTickerSnapshot, Timeframe } from '../../types/market';
import {
  getNominalTimeframeDurationSec,
  isForexMarketClosedAt,
  isSecondsTimeframe,
  isTickTimeframe,
  parseTimeframeInput,
} from '../../utils/timeframe';
import {
  getWebHistoryCacheUserId,
  mergeAndSaveCachedWebCandles,
} from '../../mobile/webHistoryCache';
import {
  isExnessDirectCandleSource,
  isQuoteOrLiveCandleSource,
} from '../../utils/candle-merge';
import {
  alignLocalCandleBucketOpenMs,
  resampleCanonicalCandlesLocally,
  resolveLocalResampleSchedule,
} from '../../utils/local-candle-resampler';
import { tickAggregator } from '../../chart-engine/tick-aggregator';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../cloudSyncClient';
import { liveMarketBus } from '../live-market-bus';
import {
  brokerPurposeAllowsData,
  getSavedBrokerPurpose,
} from '../trading/brokerConnectionPurpose';
import {
  fetchExnessDirectCandlesClient,
  fetchExnessDirectQuoteClient,
  fetchExnessDirectStatus,
  type ExnessDirectStatus,
} from '../exnessDirectClient';
import {
  registerCloudBrokerStreamResetHook,
  sharedCloudBrokerSyncManager,
} from '../trading/cloudBrokerSyncManager';
import { sharedBrokerRequestQueue } from '../brokerRequestQueue';

const EXNESS_24_7_CRYPTO_CFD_REGEX =
  /^(BTC|ETH|SOL|XRP|LTC|BCH|DOGE|ADA|BNB|DOT|AVAX|LINK|MATIC|POL|TRX|UNI|TON|SHIB|PEPE|NEAR|SUI|XLM|ATOM|FIL|AAVE|APT|ARB|OP|INJ|ETC|ALGO|VET|HBAR|ICP|EOS|XTZ|ZEC|DASH|XMR|MKR|CRV|SAND|MANA|AXS|APE|GALA|LDO|RUNE|FTM|WIF|BONK|FLOKI|FET|RNDR|RENDER|TAO|WLD|SEI|TIA|JUP|PYTH|ENA|ONDO|KAS)(USD|USDT|USDC|JPY|AUD|EUR|GBP|ZAR|THB|KRW|CNH|XAU|XAG)[MCZRP]?$/;

const EXNESS_DIRECT_NATIVE_TFS = new Set<string>([
  '1s', '5s', '15s',
  '1m', '3m', '5m', '10m', '15m', '30m',
  '1h', '2h', '4h', '1D', '1W', '1M',
]);

const EXNESS_DIRECT_ELIGIBLE_REGEX =
  /^(XAUUSD|XAGUSD|USOIL|UKOIL|WTI|BRENT|EURUSD|GBPUSD|USDJPY|AUDUSD|USDCAD|USDCHF|NZDUSD|EURGBP|EURJPY|GBPJPY|AUDJPY|EURAUD|GBPAUD|EURCAD|GBPCAD|AUDCAD|NZDCAD|CADJPY|CHFJPY|NZDJPY|EURCHF|GBPCHF|AUDCHF|CADCHF|NZDCHF|EURNZD|GBPNZD|AUDNZD|US30|NAS100|SPX500|US500|USTEC|GER40|DE40|UK100|JP225|DXY)$/;

const STATUS_CACHE_TTL_MS = 120_000;
const DEFAULT_POLL_INTERVAL_MS = 4_000;
const MAX_BACKOFF_INTERVAL_MS = 15_000;
const WEEKEND_SLEEP_INTERVAL_MS = 60_000;
const WS_HEARTBEAT_INTERVAL_MS = 25_000;
const WS_STALL_TIMEOUT_MS = 45_000;
const WS_UPSTREAM_TICK_STALL_MS = 90_000;
const WS_WATCHDOG_CHECK_MS = 15_000;
const WS_RECONNECT_BASE_MS = 4_000;
const WS_RECONNECT_MAX_MS = 30_000;
const GAP_RESYNC_COOLDOWN_MS = 15_000;
const FORCED_TAIL_RESYNC_COOLDOWN_MS = 4_000;
const BOUNDARY_RECONCILE_DELAY_MS = 2_200;
const EXNESS_DIRECT_REST_SOURCE = 'exness_direct_api';
const EXNESS_DIRECT_LIVE_SOURCE = 'exness_direct_api_live';

export interface ActiveExnessDirectFeedConfig {
  workerUrl: string;
  token: string;
  accountId: string;
  status: ExnessDirectStatus;
}

export interface ExnessDirectStreamStartParams {
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  provider?: string;
  ownerId?: string;
  seedCandle?: CanonicalCandle | null;
  pollIntervalMs?: number;
  fetchFn?: typeof fetch;
  onLiveCandle?: (candle: CanonicalCandle, completed?: CanonicalCandle) => void;
  onLiveQuote?: (snapshot: InstrumentTickerSnapshot) => void;
}

export interface ExnessDirectStreamEventEnvelope {
  type: 'live_quote_update' | 'live_candle_update' | 'stream_status_changed' | 'candles_reconciled';
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
}

export type ExnessDirectStreamEventListener = (event: ExnessDirectStreamEventEnvelope) => void;

type ExnessStreamLifecycleState = 'CONNECTED' | 'RECONNECTING' | 'STALLED' | 'THROTTLED';

interface ActiveExnessDirectStreamEntry {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  provider: string;
  owners: Set<string>;
  currentCandle: CanonicalCandle | null;
  basePollMs: number;
  consecutiveErrors: number;
  historyYieldCount: number;
  lastEmittedState: ExnessStreamLifecycleState | null;
  lastHealthyTickMs: number;
  lastTickAtMs: number;
  lastTickWallMs: number;
  lastGapResyncAtMs: number;
  lastBoundaryResyncAtMs: number;
  inFlight: boolean;
  stopped: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  boundaryReconcileTimer: ReturnType<typeof setTimeout> | null;
  fetchFn: typeof fetch;
  useLiveWebSocket: boolean;
  onLiveCandle?: (candle: CanonicalCandle, completed?: CanonicalCandle) => void;
  onLiveQuote?: (snapshot: InstrumentTickerSnapshot) => void;
  visibilityHandler?: () => void;
}

let cachedResolution: { fetchedAtMs: number; key: string; feed: ActiveExnessDirectFeedConfig | null } | null = null;
let activeExnessHistoryLoads = 0;

export function isExnessHistoryLoadActive(): boolean {
  return activeExnessHistoryLoads > 0;
}

export function invalidateExnessDirectChartFeedCache(): void {
  cachedResolution = null;
}

export function isExnessDirectEligibleInstrument(
  instrumentId?: string | null,
  symbol?: string | null,
): boolean {
  const idUpper = String(instrumentId || '').trim().toUpperCase();
  const symClean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^(?:[A-Z0-9_-]+:)+/, '')
    .replace(/[^A-Z0-9]/g, '');

  if (
    idUpper.startsWith('BINANCE') ||
    idUpper.startsWith('COINDCX') ||
    idUpper.startsWith('FYERS') ||
    idUpper.startsWith('NSE') ||
    idUpper.startsWith('BSE') ||
    idUpper.startsWith('MCX') ||
    idUpper.startsWith('DERIBIT')
  ) {
    return false;
  }
  if (idUpper.startsWith('EXNESS:')) {
    // Exness Direct API natively serves Forex, Metals, Energies, Indices AND 24/7 Crypto CFDs
    return true;
  }
  if (/(USDT|USDC)$/.test(symClean)) return false;

  if (
    idUpper.startsWith('MT5:') ||
    idUpper.startsWith('FOREX:') ||
    idUpper.includes(':FOREX:')
  ) {
    return !/(BTCUSD|ETHUSD|SOLUSD)$/.test(symClean);
  }
  return EXNESS_DIRECT_ELIGIBLE_REGEX.test(symClean);
}

export function isExness24x7CryptoCfd(symbol?: string | null): boolean {
  const symClean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^(?:[A-Z0-9_-]+:)+/, '')
    .replace(/[^A-Z0-9]/g, '');
  return EXNESS_24_7_CRYPTO_CFD_REGEX.test(symClean);
}

export function isExnessDirectNativeTimeframe(timeframe: string): boolean {
  return EXNESS_DIRECT_NATIVE_TFS.has(String(timeframe || '').trim());
}

export async function resolveActiveExnessDirectChartFeed(opts?: {
  forceRefresh?: boolean;
  fetchFn?: typeof fetch;
}): Promise<ActiveExnessDirectFeedConfig | null> {
  const savedPurpose = getSavedBrokerPurpose('exness', 'both');
  if (!brokerPurposeAllowsData(savedPurpose) && !opts?.forceRefresh) {
    return null;
  }

  // Zero-network short-circuit: when Cloud Broker Sync already knows Exness Direct API is disconnected,
  // skip redundant /api/exness/status probes for non-Exness (MT5/cTrader-only) traders.
  if (!opts?.forceRefresh) {
    const cloudSnap = sharedCloudBrokerSyncManager.getSnapshot();
    if (cloudSnap && cloudSnap.exnessApi && !cloudSnap.exnessApi.connected) {
      return null;
    }
  }

  const cs = sharedCloudSyncClient.getState();
  let token = cs.token;
  if (cs.refreshToken) {
    const refreshed = await sharedCloudSyncClient.ensureFreshAccessToken();
    if (refreshed) token = refreshed;
  }
  const workerUrl = (cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
  if (!token || !workerUrl) return null;

  const cacheKey = `${workerUrl}|${token.slice(-10)}|${savedPurpose}`;
  const nowMs = Date.now();
  if (
    !opts?.forceRefresh &&
    cachedResolution &&
    cachedResolution.key === cacheKey &&
    nowMs - cachedResolution.fetchedAtMs < STATUS_CACHE_TTL_MS
  ) {
    return cachedResolution.feed;
  }

  // Zero-network fast-path: if Cloud Broker Sync already hydrated an active Exness Direct API
  // session with accountId at boot, reuse it in 0ms instead of burning an extra /api/exness/status hop!
  if (!opts?.forceRefresh && !opts?.fetchFn) {
    const cloudSnap = sharedCloudBrokerSyncManager.getSnapshot();
    const exnSnap = cloudSnap?.exnessApi;
    if (
      exnSnap &&
      exnSnap.connected &&
      exnSnap.accountId &&
      brokerPurposeAllowsData(exnSnap.connectionPurpose || 'both')
    ) {
      const feed: ActiveExnessDirectFeedConfig = {
        workerUrl,
        token,
        accountId: exnSnap.accountId,
        status: exnSnap,
      };
      cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed };
      return feed;
    }
  }

  const status = await fetchExnessDirectStatus(workerUrl, token, opts?.fetchFn ?? fetch);
  if (
    status &&
    status.connected &&
    status.accountId &&
    brokerPurposeAllowsData(status.connectionPurpose || 'both')
  ) {
    const feed: ActiveExnessDirectFeedConfig = {
      workerUrl,
      token,
      accountId: status.accountId,
      status,
    };
    cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed };
    return feed;
  }

  cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed: null };
  return null;
}

export interface ExnessBaseTimeframePlan {
  baseTf: Timeframe;
  ratio: number;
  needsResample: boolean;
}

/**
 * Maps ANY standard or custom TradingIceberg timeframe (`1s`..`12M`) onto Exness Direct API's
 * native REST timeframes (`1s`, `5s`, `15s`, `1m`, `3m`, `5m`, `10m`, `15m`, `30m`, `1h`, `2h`,
 * `4h`, `1D`, `1W`, `1M`) using the coarsest exact integer divisor so derived timeframes like
 * `12h`, `8h`, `6h`, `3h`, `45m`, `2m`, `30s`, `45s`, `2D`, `3M`, `6M`, `12M` work seamlessly
 * with exact OHLCV aggregation and zero unauthorized fallback errors.
 */
export function resolveExnessBaseTimeframeForTarget(rawTimeframe: string): ExnessBaseTimeframePlan | null {
  const tf = String(rawTimeframe || '').trim();
  if (!tf || isTickTimeframe(tf)) return null;
  if (EXNESS_DIRECT_NATIVE_TFS.has(tf)) {
    return { baseTf: tf as Timeframe, ratio: 1, needsResample: false };
  }
  const parsed = parseTimeframeInput(tf);
  if (!parsed || parsed.unit === 'T') return null;
  const { count, unit } = parsed;

  if (unit === 's') {
    if (count % 15 === 0) return { baseTf: '15s', ratio: count / 15, needsResample: true };
    if (count % 5 === 0) return { baseTf: '5s', ratio: count / 5, needsResample: true };
    return { baseTf: '1s', ratio: count, needsResample: true };
  }
  if (unit === 'm') {
    for (const [div, base] of [
      [30, '30m'],
      [15, '15m'],
      [10, '10m'],
      [5, '5m'],
      [3, '3m'],
      [1, '1m'],
    ] as const) {
      if (count % div === 0) {
        return { baseTf: base, ratio: count / div, needsResample: true };
      }
    }
    return { baseTf: '1m', ratio: count, needsResample: true };
  }
  if (unit === 'h') {
    if (count % 4 === 0) return { baseTf: '4h', ratio: count / 4, needsResample: true };
    if (count % 2 === 0) return { baseTf: '2h', ratio: count / 2, needsResample: true };
    return { baseTf: '1h', ratio: count, needsResample: true };
  }
  if (unit === 'D') {
    return { baseTf: '1D', ratio: count, needsResample: count > 1 };
  }
  if (unit === 'W') {
    return { baseTf: '1W', ratio: count, needsResample: count > 1 };
  }
  if (unit === 'M') {
    return { baseTf: '1M', ratio: count, needsResample: count > 1 };
  }
  return null;
}

export async function tryFetchExnessDirectCandlesForChart(params: {
  instrumentId?: string;
  symbol: string;
  timeframe: Timeframe;
  limit?: number;
  endTimeMs?: number;
  fast?: boolean;
  priority?: 'high' | 'normal' | 'low';
  laneKey?: string;
  signal?: AbortSignal;
  provider?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  candles: CanonicalCandle[];
  source: string;
  brokerSymbol: string;
  hasMoreBefore?: boolean;
  retryAfterSec?: number;
  error?: string;
  httpStatus?: number;
} | null> {
  if (!isExnessDirectEligibleInstrument(params.instrumentId, params.symbol)) {
    return null;
  }
  const tfPlan = resolveExnessBaseTimeframeForTarget(params.timeframe);
  if (!tfPlan) {
    return null;
  }

  const activeFeed = await resolveActiveExnessDirectChartFeed({ fetchFn: params.fetchFn });
  if (!activeFeed) return null;

  const requestedTargetLimit = Math.max(1, params.limit ?? 700);
  const effectiveFetchLimit = tfPlan.needsResample
    ? params.fast
      ? Math.min(400, Math.max(200, Math.ceil(Math.min(requestedTargetLimit, 120) * tfPlan.ratio) + tfPlan.ratio))
      : Math.min(1_800, Math.max(60, Math.ceil(requestedTargetLimit * tfPlan.ratio) + tfPlan.ratio))
    : requestedTargetLimit;

  const dedupeKey = `EXNESS::${activeFeed.accountId}::${params.symbol.trim().toUpperCase()}::${tfPlan.baseTf}::${params.endTimeMs ? Math.floor(params.endTimeMs) : 'latest'}::${effectiveFetchLimit}::${params.fast ? 'fast' : 'full'}`;

  const reqStartedIso = new Date().toISOString();
  activeExnessHistoryLoads += 1;
  let res: Awaited<ReturnType<typeof fetchExnessDirectCandlesClient>>;
  try {
    res = await sharedBrokerRequestQueue.enqueue({
      broker: 'EXNESS',
      dedupeKey: params.fetchFn ? undefined : dedupeKey,
      priority: params.priority ?? (params.fast ? 'high' : 'normal'),
      laneKey: params.laneKey,
      signal: params.signal,
      inspectResult: (r) => {
        if (!r.ok && r.httpStatus === 429) {
          return {
            isRateLimited: true,
            retryAfterSec: r.retryAfterSec,
            reason: r.error || 'Exness API rate limit active',
          };
        }
      },
      execute: async (queuedSignal) => {
        let fetched = await fetchExnessDirectCandlesClient(
          activeFeed.workerUrl,
          activeFeed.token,
          {
            symbol: params.symbol,
            timeframe: tfPlan.baseTf,
            limit: effectiveFetchLimit,
            ...(params.endTimeMs ? { endTimeMs: params.endTimeMs } : {}),
            ...(params.fast ? { fast: true } : {}),
            signal: queuedSignal,
          },
          params.fetchFn ?? fetch,
        );
        // Automatic single recovery if the short-lived 1h access JWT expired mid-session
        if (!fetched.ok && fetched.httpStatus === 401 && !params.fetchFn && !queuedSignal.aborted) {
          const freshToken = await sharedCloudSyncClient.ensureFreshAccessToken();
          if (freshToken && freshToken !== activeFeed.token) {
            invalidateExnessDirectChartFeedCache();
            fetched = await fetchExnessDirectCandlesClient(
              activeFeed.workerUrl,
              freshToken,
              {
                symbol: params.symbol,
                timeframe: tfPlan.baseTf,
                limit: effectiveFetchLimit,
                ...(params.endTimeMs ? { endTimeMs: params.endTimeMs } : {}),
                ...(params.fast ? { fast: true } : {}),
                signal: queuedSignal,
              },
              fetch,
            );
          }
        }
        return fetched;
      },
    });
  } finally {
    activeExnessHistoryLoads = Math.max(0, activeExnessHistoryLoads - 1);
  }
  if (!res.ok) {
    return {
      candles: [],
      source: 'exness_direct_api',
      brokerSymbol: res.brokerSymbol || params.symbol.toUpperCase(),
      hasMoreBefore: res.hasMoreBefore ?? true,
      retryAfterSec: res.retryAfterSec,
      error: res.error || (res.httpStatus === 429 ? 'Exness rate limit reached; retrying shortly' : 'Exness history error'),
      httpStatus: res.httpStatus,
    };
  }
  if (res.candles.length === 0) {
    return {
      candles: [],
      source: 'exness_direct_api',
      brokerSymbol: res.brokerSymbol || params.symbol.toUpperCase(),
      hasMoreBefore: typeof res.hasMoreBefore === 'boolean' ? res.hasMoreBefore : false,
      retryAfterSec: res.retryAfterSec,
      httpStatus: res.httpStatus,
    };
  }

  const identity = (params.instrumentId || `EXNESS:FOREX:${params.symbol.toUpperCase()}`)
    .trim()
    .toUpperCase();
  const provider = params.provider || 'EXNESS_API';
  const ingestedAt = reqStartedIso;

  const baseCandles: CanonicalCandle[] = res.candles.map((c) => ({
    instrumentId: identity,
    symbol: params.symbol.toUpperCase(),
    provider,
    productType: 'FOREX',
    timeframe: tfPlan.baseTf,
    openTimeMs: c.openTimeMs,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    isComplete: c.isComplete,
    source: 'exness_direct_api',
    ingestedAt,
  }));

  let candles = baseCandles;
  if (tfPlan.needsResample) {
    const resampled = resampleCanonicalCandlesLocally(
      baseCandles,
      params.timeframe,
      identity,
      Date.now(),
      { dropIncompleteLeading: res.hasMoreBefore !== false },
    );
    const filtered =
      typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0
        ? resampled.filter((c) => c.openTimeMs <= params.endTimeMs!)
        : resampled;
    candles =
      filtered.length > requestedTargetLimit ? filtered.slice(-requestedTargetLimit) : filtered;
    if (candles.length > 0 && !params.endTimeMs) {
      candles[candles.length - 1] = { ...candles[candles.length - 1], isComplete: false };
    }
  }

  return {
    candles,
    source: 'exness_direct_api',
    brokerSymbol: res.brokerSymbol || params.symbol.toUpperCase(),
    hasMoreBefore: typeof res.hasMoreBefore === 'boolean' ? res.hasMoreBefore : true,
    retryAfterSec: res.retryAfterSec,
  };
}

function makeStreamKey(instrumentId: string, timeframe: string): string {
  return `${instrumentId.trim().toUpperCase()}::${timeframe.trim()}`;
}

export class ExnessDirectChartStreamManager {
  private readonly activeStreams = new Map<string, ActiveExnessDirectStreamEntry>();
  private readonly streamEventListeners = new Set<ExnessDirectStreamEventListener>();
  private readonly pendingStartGenerations = new Map<string, number>();
  private startGenSeq = 0;
  private eventSeq = 0;
  private resetHookRegistered = false;

  // Shared real-time Exness WebSocket client (`wss://<worker>/api/exness/ws/ticks`)
  // Consumes ZERO `/candles` REST quota while open, with seamless REST fallback if unavailable.
  private liveWs: WebSocket | null = null;
  private liveWsReady = false;
  private liveWsConnecting = false;
  private liveWsDisabled = false;
  private liveWsReconnectAttempts = 0;
  private liveWsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private liveWsHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private liveWsWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lastWsPongAtMs = 0;
  private lastWsTickAtMs = 0;
  private liveWsSubscribedSymbols = new Set<string>();
  private liveWsAccountId: string | null = null;
  private readonly watchlistWsInstruments = new Map<string, string>();
  private readonly watchlistLastPushAtMs = new Map<string, number>();

  /**
   * Registers visible Exness Watchlist symbols onto the shared Exness WebSocket tick stream
   * (`/api/exness/ws/ticks`) so live Bid/Ask quotes update in real time while consuming
   * ZERO `/candles` REST rate-limit quota.
   */
  public setWatchlistWsSymbols(items: ReadonlyArray<{ instrumentId: string; symbol: string }>): void {
    const next = new Map<string, string>();
    for (const item of items) {
      if (next.size >= 16) break;
      const sym = String(item.symbol || '').trim().toUpperCase();
      const id = String(item.instrumentId || '').trim();
      if (sym && id) {
        next.set(sym, id);
      }
    }
    let changed = next.size !== this.watchlistWsInstruments.size;
    if (!changed) {
      for (const [k, v] of next.entries()) {
        if (this.watchlistWsInstruments.get(k) !== v) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    this.watchlistWsInstruments.clear();
    for (const [k, v] of next.entries()) {
      this.watchlistWsInstruments.set(k, v);
    }
    if (this.watchlistWsInstruments.size > 0 && this.canUseLiveWebSocket()) {
      if (this.liveWs && this.liveWsReady && this.liveWs.readyState === WebSocket.OPEN) {
        this.syncWsSubscriptions();
      } else if (!this.liveWsConnecting) {
        void this.ensureSharedWebSocket();
      }
    } else {
      this.syncWsSubscriptions();
    }
  }

  /**
   * Silent-Stall Watchdog: detects zombie WebSockets (dead TCP heartbeat >45s, OR active market
   * with zero upstream ticks >90s despite Worker pongs), transitions affected streams to `STALLED`,
   * recycles the socket with jittered backoff, and wakes REST fallback pollers — while avoiding
   * false-positive stall loops on quiet/holiday closed Forex sessions (e.g. Jan 1 / Dec 25).
   */
  public checkSilentStall(nowMs = Date.now()): boolean {
    if (!this.liveWsReady || !this.liveWs || this.lastWsTickAtMs <= 0) {
      return false;
    }
    const tickSilenceMs = nowMs - this.lastWsTickAtMs;
    const pongAlive = this.lastWsPongAtMs > 0 && nowMs - this.lastWsPongAtMs < WS_STALL_TIMEOUT_MS;
    const requiredSilenceMs = pongAlive ? WS_UPSTREAM_TICK_STALL_MS : WS_STALL_TIMEOUT_MS;
    if (tickSilenceMs < requiredSilenceMs) {
      return false;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return false;
    }
    let hasOpenMarketStream = false;
    for (const entry of this.activeStreams.values()) {
      if (entry.stopped || !entry.useLiveWebSocket) continue;
      const isCrypto = isExness24x7CryptoCfd(entry.symbol);
      const lastBarMs = entry.currentCandle?.openTimeMs ?? 0;
      const tfMs = Math.max(60_000, (getNominalTimeframeDurationSec(entry.timeframe) ?? 60) * 1000);
      // On exchange holidays (Jan 1 / Dec 25 / bank holidays), Forex/Indices have no recent bars
      // even on weekdays — skip silent-stall recycle when Worker heartbeat is healthy & last bar is old!
      const likelyHolidayClosed =
        !isCrypto &&
        pongAlive &&
        lastBarMs > 0 &&
        nowMs - lastBarMs > Math.max(tfMs * 2, 30 * 60_000);
      const marketClosed =
        (!isCrypto && isForexMarketClosedAt(nowMs, lastBarMs, entry.instrumentId)) ||
        likelyHolidayClosed;
      if (!marketClosed) {
        hasOpenMarketStream = true;
        break;
      }
    }
    if (!hasOpenMarketStream) {
      return false;
    }

    for (const entry of this.activeStreams.values()) {
      if (!entry.stopped && entry.useLiveWebSocket) {
        this.emitStatus(
          entry,
          'STALLED',
          'No live ticks received for 45s — recycling WebSocket and syncing missing bars...',
        );
      }
    }
    this.closeSharedWebSocket(true);
    this.wakeRestFallbackPollers(150);
    return true;
  }

  /**
   * Targeted Gap-Only & Post-Close Tail Re-Sync: patches ONLY the missing or live-rolled
   * recent candle range after a silent stall, reconnect, tick silence, or bar rollover
   * without blanking or flushing the active chart canvas.
   */
  private triggerGapReconciliation(
    entry: ActiveExnessDirectStreamEntry,
    gapFromMs: number,
    gapToMs: number,
    opts?: { forceTail?: boolean; minBars?: number; isBoundary?: boolean },
  ): void {
    if (entry.stopped || isTickTimeframe(entry.timeframe)) return;
    const tfSec = getNominalTimeframeDurationSec(entry.timeframe) ?? 60;
    if (tfSec < 60) return;
    const tfMs = tfSec * 1000;
    const gapMs = Math.max(0, gapToMs - gapFromMs);
    if (!opts?.forceTail && (!Number.isFinite(gapMs) || gapMs < tfMs * 1.5)) return;

    const nowMs = Date.now();
    const isBoundary = Boolean(opts?.isBoundary);
    if (isBoundary) {
      if (
        nowMs - entry.lastBoundaryResyncAtMs < FORCED_TAIL_RESYNC_COOLDOWN_MS ||
        nowMs - entry.lastGapResyncAtMs < FORCED_TAIL_RESYNC_COOLDOWN_MS
      ) {
        return;
      }
    } else {
      const cooldownMs = opts?.forceTail ? FORCED_TAIL_RESYNC_COOLDOWN_MS : GAP_RESYNC_COOLDOWN_MS;
      if (nowMs - entry.lastGapResyncAtMs < cooldownMs) return;
    }

    // Never fire gap backfill across normal Forex weekend closures for non-crypto CFDs
    if (
      !opts?.forceTail &&
      !isExness24x7CryptoCfd(entry.symbol) &&
      (isForexMarketClosedAt(gapFromMs + tfMs, gapFromMs, entry.instrumentId) ||
        (tfMs < 86_400_000 && gapMs > 40 * 3_600_000))
    ) {
      return;
    }

    // Urgent gap/silence backfills preempt any pending small boundary reconcile timer
    if (!isBoundary && entry.boundaryReconcileTimer) {
      clearTimeout(entry.boundaryReconcileTimer);
      entry.boundaryReconcileTimer = null;
    }

    const prevBoundaryMs = entry.lastBoundaryResyncAtMs;
    const prevGapMs = entry.lastGapResyncAtMs;
    if (isBoundary) {
      entry.lastBoundaryResyncAtMs = nowMs;
    } else {
      entry.lastGapResyncAtMs = nowMs;
    }
    const missingBars = Math.max(
      opts?.minBars ?? 4,
      Math.min(180, Math.ceil(Math.max(tfMs, gapMs) / tfMs) + 3),
    );
    const cacheUserAtStart = getWebHistoryCacheUserId();
    void tryFetchExnessDirectCandlesForChart({
      instrumentId: entry.instrumentId,
      symbol: entry.symbol,
      timeframe: entry.timeframe,
      limit: missingBars,
      fast: true,
      priority: 'normal',
      provider: entry.provider,
      fetchFn: entry.fetchFn,
    })
      .then((res) => {
        if (entry.stopped) return;
        if (!res || res.candles.length === 0) {
          // Reset cooldown on transient failure/empty so retry isn't locked out for 15s
          if (isBoundary) entry.lastBoundaryResyncAtMs = prevBoundaryMs;
          else entry.lastGapResyncAtMs = prevGapMs;
          return;
        }
        const latest = res.candles[res.candles.length - 1];
        if (!entry.currentCandle || latest.openTimeMs > entry.currentCandle.openTimeMs) {
          entry.currentCandle = { ...latest };
        } else if (latest.openTimeMs === entry.currentCandle.openTimeMs) {
          // Restore authoritative broker Open, High, Low, Volume & source while preserving a strictly fresher live tick close
          const live = entry.currentCandle;
          const liveIngestMs = live.ingestedAt ? Date.parse(live.ingestedAt) : NaN;
          const restIngestMs = latest.ingestedAt ? Date.parse(latest.ingestedAt) : NaN;
          const keepLiveClose =
            Number.isFinite(liveIngestMs) &&
            Number.isFinite(restIngestMs) &&
            liveIngestMs > restIngestMs;
          entry.currentCandle = {
            ...latest,
            open: latest.open,
            high: Math.max(live.high, latest.high),
            low: Math.min(live.low, latest.low),
            close: keepLiveClose ? live.close : latest.close,
            volume: latest.volume > 0 ? latest.volume : live.volume,
            source: EXNESS_DIRECT_REST_SOURCE,
            isComplete: false,
            ingestedAt: keepLiveClose ? live.ingestedAt : latest.ingestedAt,
          };
        }
        entry.lastTickWallMs = Date.now();
        entry.lastTickAtMs = Math.max(entry.lastTickAtMs, latest.openTimeMs);
        if (typeof indexedDB !== 'undefined' && !isSecondsTimeframe(entry.timeframe)) {
          void mergeAndSaveCachedWebCandles(entry.instrumentId, entry.timeframe, res.candles, {
            expectedUserId: cacheUserAtStart,
          }).catch(() => {});
        }
        this.emitStreamEvent('candles_reconciled', {
          instrumentId: entry.instrumentId,
          symbol: entry.symbol,
          provider: entry.provider,
          productType: 'FOREX',
          timeframe: entry.timeframe,
          candles: res.candles,
          source: EXNESS_DIRECT_REST_SOURCE,
          gapResync: true,
        });
      })
      .catch(() => {
        if (!entry.stopped) {
          if (isBoundary) entry.lastBoundaryResyncAtMs = prevBoundaryMs;
          else entry.lastGapResyncAtMs = prevGapMs;
        }
      });
  }

  private scheduleBoundaryReconciliation(
    entry: ActiveExnessDirectStreamEntry,
    prevOpenMs: number,
    nextOpenMs: number,
  ): void {
    if (entry.stopped || isTickTimeframe(entry.timeframe)) return;
    const tfSec = getNominalTimeframeDurationSec(entry.timeframe) ?? 60;
    if (tfSec < 60) return;
    if (entry.boundaryReconcileTimer) {
      clearTimeout(entry.boundaryReconcileTimer);
      entry.boundaryReconcileTimer = null;
    }
    entry.boundaryReconcileTimer = setTimeout(() => {
      entry.boundaryReconcileTimer = null;
      if (entry.stopped) return;
      this.triggerGapReconciliation(entry, prevOpenMs, nextOpenMs, {
        forceTail: true,
        minBars: 4,
        isBoundary: true,
      });
    }, BOUNDARY_RECONCILE_DELAY_MS);
  }

  private canUseLiveWebSocket(): boolean {
    if (this.liveWsDisabled) return false;
    if (typeof WebSocket === 'undefined') return false;
    if (typeof process !== 'undefined' && (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test')) {
      return false;
    }
    return true;
  }

  private collectWantedWsSymbols(): string[] {
    const syms = new Set<string>();
    for (const entry of this.activeStreams.values()) {
      if (!entry.stopped && entry.useLiveWebSocket) {
        syms.add(entry.symbol.toUpperCase());
      }
    }
    for (const sym of this.watchlistWsInstruments.keys()) {
      syms.add(sym);
    }
    return Array.from(syms);
  }

  private syncWsSubscriptions(): void {
    const wanted = new Set(this.collectWantedWsSymbols());
    if (wanted.size === 0) {
      this.closeSharedWebSocket(false);
      return;
    }
    if (!this.liveWs || !this.liveWsReady || this.liveWs.readyState !== WebSocket.OPEN) {
      return;
    }
    const toSub: string[] = [];
    for (const s of wanted) {
      if (!this.liveWsSubscribedSymbols.has(s)) {
        toSub.push(s);
        this.liveWsSubscribedSymbols.add(s);
      }
    }
    const toUnsub: string[] = [];
    for (const s of Array.from(this.liveWsSubscribedSymbols)) {
      if (!wanted.has(s)) {
        toUnsub.push(s);
        this.liveWsSubscribedSymbols.delete(s);
      }
    }
    try {
      if (toSub.length > 0) {
        this.liveWs.send(JSON.stringify({ type: 'subscribe', symbols: toSub }));
      }
      if (toUnsub.length > 0) {
        this.liveWs.send(JSON.stringify({ type: 'unsubscribe', symbols: toUnsub }));
      }
    } catch {
      // Ignore send on closing socket; close listener handles reconnect
    }
  }

  private closeSharedWebSocket(scheduleReconnect: boolean): void {
    if (this.liveWsHeartbeatTimer) {
      clearInterval(this.liveWsHeartbeatTimer);
      this.liveWsHeartbeatTimer = null;
    }
    if (this.liveWsWatchdogTimer) {
      clearInterval(this.liveWsWatchdogTimer);
      this.liveWsWatchdogTimer = null;
    }
    if (this.liveWsReconnectTimer) {
      clearTimeout(this.liveWsReconnectTimer);
      this.liveWsReconnectTimer = null;
    }
    const ws = this.liveWs;
    this.liveWs = null;
    this.liveWsReady = false;
    this.liveWsConnecting = false;
    this.lastWsPongAtMs = 0;
    this.lastWsTickAtMs = 0;
    this.liveWsSubscribedSymbols.clear();
    if (ws) {
      try {
        ws.close(1000, 'Idle');
      } catch {
        // ignore
      }
    }
    if (scheduleReconnect && this.canUseLiveWebSocket() && this.collectWantedWsSymbols().length > 0) {
      const baseDelay = Math.min(
        WS_RECONNECT_MAX_MS,
        WS_RECONNECT_BASE_MS * Math.pow(1.8, Math.min(this.liveWsReconnectAttempts, 4)),
      );
      const jitter = Math.round(baseDelay * (Math.random() * 0.4 - 0.2));
      const delay = Math.max(1_000, baseDelay + jitter);
      this.liveWsReconnectAttempts += 1;
      this.liveWsReconnectTimer = setTimeout(() => {
        this.liveWsReconnectTimer = null;
        void this.ensureSharedWebSocket();
      }, delay);
    }
  }

  private wakeRestFallbackPollers(immediateDelayMs = 150): void {
    for (const entry of this.activeStreams.values()) {
      if (!entry.stopped && !entry.inFlight) {
        this.scheduleNextPoll(entry, immediateDelayMs);
      }
    }
  }

  private async ensureSharedWebSocket(feedOverride?: ActiveExnessDirectFeedConfig): Promise<void> {
    if (!this.canUseLiveWebSocket()) return;
    const wanted = this.collectWantedWsSymbols();
    if (wanted.length === 0) return;
    if (this.liveWsReady && this.liveWs && this.liveWs.readyState === WebSocket.OPEN) {
      this.syncWsSubscriptions();
      return;
    }
    if (this.liveWsConnecting) return;

    this.liveWsConnecting = true;
    try {
      const activeFeed = feedOverride ?? (await resolveActiveExnessDirectChartFeed());
      if (!activeFeed || this.collectWantedWsSymbols().length === 0) {
        this.liveWsConnecting = false;
        return;
      }
      if (this.liveWsAccountId && this.liveWsAccountId !== activeFeed.accountId) {
        this.closeSharedWebSocket(false);
      }
      this.liveWsAccountId = activeFeed.accountId;
      const baseWsUrl = activeFeed.workerUrl.replace(/\/+$/, '').replace(/^http/i, 'ws');
      const ws = new WebSocket(`${baseWsUrl}/api/exness/ws/ticks`);
      this.liveWs = ws;

      ws.addEventListener('open', () => {
        if (this.liveWs !== ws) return;
        const initialSymbols = this.collectWantedWsSymbols();
        if (initialSymbols.length === 0) {
          this.closeSharedWebSocket(false);
          return;
        }
        try {
          ws.send(
            JSON.stringify({
              type: 'auth',
              token: activeFeed.token,
              symbols: initialSymbols,
            }),
          );
          this.liveWsSubscribedSymbols = new Set(initialSymbols);
        } catch {
          this.closeSharedWebSocket(true);
          this.wakeRestFallbackPollers(250);
        }
      });

      ws.addEventListener('message', (ev) => {
        if (this.liveWs !== ws || typeof ev.data !== 'string') return;
        let msg: Record<string, unknown> | null = null;
        try {
          msg = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        const type = String(msg.type || '');

        if (type === 'ready') {
          this.liveWsConnecting = false;
          this.liveWsReady = true;
          this.liveWsReconnectAttempts = 0;
          const readyNow = Date.now();
          this.lastWsPongAtMs = readyNow;
          this.lastWsTickAtMs = readyNow;
          // Cancel REST quote timers while live WS is pushing real-time ticks (zero `/candles` quota burn!)
          for (const entry of this.activeStreams.values()) {
            if (!entry.stopped && entry.useLiveWebSocket && entry.timer) {
              clearTimeout(entry.timer);
              entry.timer = null;
            }
            if (!entry.stopped && entry.useLiveWebSocket) {
              const wasDegraded =
                entry.lastEmittedState === 'RECONNECTING' || entry.lastEmittedState === 'STALLED';
              entry.consecutiveErrors = 0;
              this.emitStatus(entry, 'CONNECTED', null);
              if (wasDegraded && entry.currentCandle) {
                this.triggerGapReconciliation(entry, entry.currentCandle.openTimeMs, Date.now());
              }
            }
          }
          this.syncWsSubscriptions();
          if (this.liveWsHeartbeatTimer) clearInterval(this.liveWsHeartbeatTimer);
          this.liveWsHeartbeatTimer = setInterval(() => {
            if (this.liveWs === ws && ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'ping' }));
              } catch {
                // ignore
              }
            }
          }, WS_HEARTBEAT_INTERVAL_MS);
          if (this.liveWsWatchdogTimer) clearInterval(this.liveWsWatchdogTimer);
          this.liveWsWatchdogTimer = setInterval(() => {
            this.checkSilentStall(Date.now());
          }, WS_WATCHDOG_CHECK_MS);
          return;
        }

        if (type === 'pong') {
          // Heartbeat confirms TCP/Worker socket is alive, but NEVER resets lastWsTickAtMs!
          this.lastWsPongAtMs = Date.now();
          return;
        }

        if (type === 'tick') {
          const tickNow = Date.now();
          this.lastWsPongAtMs = tickNow;
          this.lastWsTickAtMs = tickNow;
          const tickSym = String(msg.symbol || '').trim().toUpperCase();
          const bid = Number(msg.bid);
          const ask = Number(msg.ask);
          const timeMs = Number(msg.timeMs) || Date.now();
          if (!tickSym || !Number.isFinite(bid) || bid <= 0) return;
          const safeAsk = Number.isFinite(ask) && ask > 0 ? ask : bid;
          let matchedActiveStream = false;
          for (const entry of this.activeStreams.values()) {
            if (entry.stopped || entry.symbol.toUpperCase() !== tickSym) continue;
            matchedActiveStream = true;
            const wasDegraded =
              entry.lastEmittedState === 'RECONNECTING' || entry.lastEmittedState === 'STALLED';
            const prevOpenMs = entry.currentCandle?.openTimeMs ?? 0;
            entry.consecutiveErrors = 0;
            entry.lastHealthyTickMs = timeMs;
            if (entry.lastEmittedState !== 'CONNECTED') {
              this.emitStatus(entry, 'CONNECTED', null);
            }
            this.ingestLiveTick(entry.instrumentId, entry.timeframe, {
              price: bid,
              bid,
              ask: safeAsk,
              volume: 1,
              timestampMs: timeMs,
            });
            if (wasDegraded && prevOpenMs > 0) {
              this.triggerGapReconciliation(entry, prevOpenMs, timeMs);
            }
          }
          // Forward real-time Exness WS quotes for visible Watchlist rows (throttled to 1.2s per non-chart row)
          const wlInstId = this.watchlistWsInstruments.get(tickSym);
          if (wlInstId && !matchedActiveStream) {
            const lastPush = this.watchlistLastPushAtMs.get(tickSym) ?? 0;
            if (tickNow - lastPush >= 1_200) {
              this.watchlistLastPushAtMs.set(tickSym, tickNow);
              const existingQuote = liveMarketBus.getLatestQuote(wlInstId);
              const mid = (bid + safeAsk) / 2;
              const spread = Math.max(0, safeAsk - bid);
              const quoteSnap: InstrumentTickerSnapshot = {
                instrumentId: wlInstId,
                lastPrice: mid,
                bidPrice: bid,
                askPrice: safeAsk,
                changeAbs: existingQuote?.changeAbs ?? 0,
                changePercent: existingQuote?.changePercent ?? 0,
                volume: existingQuote?.volume ?? 0,
                isPartial: false,
                updatedAtMs: timeMs,
              };
              liveMarketBus.publishQuote(quoteSnap);
              this.emitStreamEvent('live_quote_update', {
                instrumentId: wlInstId,
                symbol: tickSym,
                provider: 'EXNESS_API',
                price: mid,
                lastPrice: mid,
                bid,
                ask: safeAsk,
                spread,
                changeAbs: quoteSnap.changeAbs,
                changePercent: quoteSnap.changePercent,
                updatedAtMs: timeMs,
              });
            }
          }
          return;
        }

        if (type === 'error') {
          const errText = String(msg.error || '');
          if (/trading_disabled|Trading only/i.test(errText)) {
            this.liveWsDisabled = true;
          } else if (/Unauthorized|token|auth/i.test(errText)) {
            invalidateExnessDirectChartFeedCache();
            void sharedCloudSyncClient.ensureFreshAccessToken().catch(() => {});
          }
          this.closeSharedWebSocket(!this.liveWsDisabled);
          this.wakeRestFallbackPollers(200);
        }
      });

      ws.addEventListener('close', () => {
        if (this.liveWs !== ws) return;
        const hadStreams = this.collectWantedWsSymbols().length > 0;
        this.closeSharedWebSocket(hadStreams && !this.liveWsDisabled);
        if (hadStreams) {
          this.wakeRestFallbackPollers(400);
        }
      });

      ws.addEventListener('error', () => {
        if (this.liveWs !== ws) return;
        const hadStreams = this.collectWantedWsSymbols().length > 0;
        this.closeSharedWebSocket(hadStreams && !this.liveWsDisabled);
        if (hadStreams) {
          this.wakeRestFallbackPollers(400);
        }
      });
    } catch {
      this.liveWsConnecting = false;
      this.wakeRestFallbackPollers(300);
    }
  }

  public seedCurrentCandle(
    instrumentId: string,
    timeframe: Timeframe,
    candle: CanonicalCandle | null | undefined,
  ): void {
    if (!candle || !Number.isFinite(candle.openTimeMs) || !Number.isFinite(candle.close)) return;
    const entry = this.activeStreams.get(makeStreamKey(instrumentId, timeframe));
    if (!entry || entry.stopped) return;
    const tfMs = Math.max(1_000, (getNominalTimeframeDurationSec(timeframe) ?? 60) * 1000);
    const parsedIngestMs = candle.ingestedAt ? Date.parse(candle.ingestedAt) : NaN;
    const seedTickMs =
      Number.isFinite(parsedIngestMs) &&
      parsedIngestMs >= candle.openTimeMs &&
      parsedIngestMs <= candle.openTimeMs + tfMs * 2
        ? parsedIngestMs
        : candle.openTimeMs;
    if (!entry.currentCandle || candle.openTimeMs > entry.currentCandle.openTimeMs) {
      entry.currentCandle = { ...candle };
      if (seedTickMs > entry.lastTickAtMs) {
        entry.lastTickAtMs = seedTickMs;
      }
    } else if (candle.openTimeMs === entry.currentCandle.openTimeMs) {
      const live = entry.currentCandle;
      const incomingIsAuthoritative = !isQuoteOrLiveCandleSource(candle.source);
      entry.currentCandle = {
        ...live,
        open: incomingIsAuthoritative ? candle.open : live.open,
        high: Math.max(live.high, candle.high),
        low: Math.min(live.low, candle.low),
        volume: Math.max(live.volume, candle.volume),
        source: incomingIsAuthoritative ? candle.source || live.source : live.source,
      };
      if (seedTickMs > entry.lastTickAtMs) {
        entry.lastTickAtMs = seedTickMs;
      }
    }
  }

  public onStreamEvent(listener: ExnessDirectStreamEventListener): () => void {
    this.streamEventListeners.add(listener);
    return () => {
      this.streamEventListeners.delete(listener);
    };
  }

  private emitStreamEvent(
    type: ExnessDirectStreamEventEnvelope['type'],
    payload: Record<string, unknown>,
    timestampMs = Date.now(),
  ): void {
    if (this.streamEventListeners.size === 0) return;
    this.eventSeq += 1;
    const envelope: ExnessDirectStreamEventEnvelope = {
      type,
      seq: this.eventSeq,
      timestampMs,
      payload,
    };
    for (const cb of this.streamEventListeners) {
      try {
        cb(envelope);
      } catch {
        // Isolate listener exceptions
      }
    }
  }

  public getActiveKeys(): string[] {
    return Array.from(this.activeStreams.keys());
  }

  public isStreaming(instrumentId: string, timeframe: string): boolean {
    return this.activeStreams.has(makeStreamKey(instrumentId, timeframe));
  }

  public async startStream(params: ExnessDirectStreamStartParams): Promise<boolean> {
    if (!this.resetHookRegistered) {
      this.resetHookRegistered = true;
      registerCloudBrokerStreamResetHook((reason, brokerId) => {
        if (reason === 'clear') {
          invalidateExnessDirectChartFeedCache();
          this.stopAll();
          return;
        }
        if (reason === 'purpose_changed' && brokerId === 'exness') {
          invalidateExnessDirectChartFeedCache();
          if (!brokerPurposeAllowsData(getSavedBrokerPurpose('exness', 'both'))) {
            this.stopAll();
          }
        }
      });
    }
    if (!isExnessDirectEligibleInstrument(params.instrumentId, params.symbol)) {
      return false;
    }

    const key = makeStreamKey(params.instrumentId, params.timeframe);
    const owner = (params.ownerId || 'primary').trim();
    const existing = this.activeStreams.get(key);
    if (existing && !existing.stopped) {
      existing.owners.add(owner);
      if (params.onLiveCandle) existing.onLiveCandle = params.onLiveCandle;
      if (params.onLiveQuote) existing.onLiveQuote = params.onLiveQuote;
      return true;
    }

    this.startGenSeq += 1;
    const myGen = this.startGenSeq;
    this.pendingStartGenerations.set(key, myGen);

    const activeFeed = await resolveActiveExnessDirectChartFeed({ fetchFn: params.fetchFn });
    // If another concurrent startStream for the same key already established an active stream while we awaited,
    // attach this owner cleanly and return true (never return false and trigger a competing webBridge poller!).
    const concurrentExisting = this.activeStreams.get(key);
    if (concurrentExisting && !concurrentExisting.stopped) {
      concurrentExisting.owners.add(owner);
      if (params.onLiveCandle) concurrentExisting.onLiveCandle = params.onLiveCandle;
      if (params.onLiveQuote) concurrentExisting.onLiveQuote = params.onLiveQuote;
      return true;
    }
    if (this.pendingStartGenerations.get(key) !== myGen) {
      return Boolean(activeFeed);
    }
    this.pendingStartGenerations.delete(key);

    if (!activeFeed) return false;

    const useLiveWebSocket = !params.fetchFn && this.canUseLiveWebSocket();
    const seedTfMs = Math.max(1_000, (getNominalTimeframeDurationSec(params.timeframe) ?? 60) * 1000);
    const seedIngestMs = params.seedCandle?.ingestedAt ? Date.parse(params.seedCandle.ingestedAt) : NaN;
    const initialTickAtMs = params.seedCandle
      ? Number.isFinite(seedIngestMs) &&
        seedIngestMs >= params.seedCandle.openTimeMs &&
        seedIngestMs <= params.seedCandle.openTimeMs + seedTfMs * 2
        ? seedIngestMs
        : params.seedCandle.openTimeMs
      : 0;
    const entry: ActiveExnessDirectStreamEntry = {
      key,
      instrumentId: params.instrumentId.trim().toUpperCase(),
      symbol: params.symbol.trim().toUpperCase(),
      timeframe: params.timeframe,
      provider: params.provider || 'EXNESS_API',
      owners: new Set([owner]),
      currentCandle: params.seedCandle ? { ...params.seedCandle } : null,
      basePollMs: Math.max(800, params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS),
      consecutiveErrors: 0,
      historyYieldCount: 0,
      lastEmittedState: 'CONNECTED',
      lastHealthyTickMs: Date.now(),
      lastTickAtMs: initialTickAtMs,
      lastTickWallMs: initialTickAtMs > 0 ? Math.min(Date.now(), initialTickAtMs) : 0,
      lastGapResyncAtMs: 0,
      lastBoundaryResyncAtMs: 0,
      inFlight: false,
      stopped: false,
      timer: null,
      boundaryReconcileTimer: null,
      fetchFn: params.fetchFn ?? fetch,
      useLiveWebSocket,
      onLiveCandle: params.onLiveCandle,
      onLiveQuote: params.onLiveQuote,
    };

    if (typeof document !== 'undefined') {
      entry.visibilityHandler = () => {
        if (!entry.stopped && document.visibilityState === 'visible') {
          if (entry.useLiveWebSocket && this.canUseLiveWebSocket()) {
            void this.ensureSharedWebSocket();
          }
          if (!this.liveWsReady) {
            this.scheduleNextPoll(entry, 150);
          }
        }
      };
      document.addEventListener('visibilitychange', entry.visibilityHandler);
    }

    this.activeStreams.set(key, entry);
    this.emitStatus(entry, 'CONNECTED', null);

    if (useLiveWebSocket) {
      // Open or reuse the real-time Exness WebSocket ticks stream (ZERO `/candles` REST quota consumed!).
      // Schedule a calm 3.5s REST safety fallback ONLY if WS handshake hasn't reached `ready` by then.
      void this.ensureSharedWebSocket(activeFeed);
      if (!this.liveWsReady) {
        this.scheduleNextPoll(entry, 3_500);
      }
      return true;
    }

    // Defer initial REST quote poll slightly when a fresh quote is already on the bus or candles are loading,
    // so timeframe switching gets immediate uncontested Exness AP bandwidth with zero quote collision!
    const existingQuote = liveMarketBus.getLatestQuote(entry.instrumentId);
    const hasFreshQuote = Boolean(existingQuote && Date.now() - existingQuote.updatedAtMs < 4_000);
    if (hasFreshQuote || activeExnessHistoryLoads > 0) {
      this.scheduleNextPoll(entry, 900);
    } else {
      void this.pollOnce(entry);
    }
    return true;
  }

  public stopStream(instrumentId: string, timeframe?: Timeframe, ownerId?: string): void {
    const idUpper = instrumentId.trim().toUpperCase();
    const owner = (ownerId || 'primary').trim();
    for (const [key, entry] of Array.from(this.activeStreams.entries())) {
      if (entry.instrumentId !== idUpper) continue;
      if (timeframe && entry.timeframe !== timeframe) continue;
      entry.owners.delete(owner);
      if (entry.owners.size === 0) {
        this.teardownEntry(entry);
        this.activeStreams.delete(key);
      }
    }
    for (const k of Array.from(this.pendingStartGenerations.keys())) {
      if (k.startsWith(`${idUpper}::`) && (!timeframe || k === makeStreamKey(idUpper, timeframe))) {
        this.pendingStartGenerations.delete(k);
      }
    }
    this.syncWsSubscriptions();
  }

  public releaseOwner(ownerId: string, instrumentId?: string, timeframe?: string): string[] {
    const owner = ownerId.trim();
    if (!owner) return [];
    const idUpper = instrumentId ? instrumentId.trim().toUpperCase() : null;
    const released: string[] = [];
    for (const [key, entry] of Array.from(this.activeStreams.entries())) {
      if (idUpper && entry.instrumentId !== idUpper) continue;
      if (timeframe && entry.timeframe !== timeframe) continue;
      if (entry.owners.delete(owner)) {
        if (entry.owners.size === 0) {
          this.teardownEntry(entry);
          this.activeStreams.delete(key);
          released.push(key);
        }
      }
    }
    this.syncWsSubscriptions();
    return released;
  }

  public stopAll(): void {
    this.pendingStartGenerations.clear();
    this.watchlistWsInstruments.clear();
    this.watchlistLastPushAtMs.clear();
    for (const entry of this.activeStreams.values()) {
      this.teardownEntry(entry);
    }
    this.activeStreams.clear();
    this.closeSharedWebSocket(false);
    this.liveWsDisabled = false;
    this.liveWsReconnectAttempts = 0;
  }

  public notifyOnline(): number {
    this.liveWsReconnectAttempts = 0;
    let woken = 0;
    for (const entry of this.activeStreams.values()) {
      if (!entry.stopped) {
        entry.consecutiveErrors = 0;
        if (!this.liveWsReady) {
          this.scheduleNextPoll(entry, 250);
        }
        woken += 1;
      }
    }
    if (woken > 0 && this.canUseLiveWebSocket()) {
      void this.ensureSharedWebSocket();
    }
    return woken;
  }

  public ingestLiveTick(
    instrumentId: string,
    timeframe: Timeframe,
    tick: { price: number; bid?: number | null; ask?: number | null; volume?: number; timestampMs?: number },
  ): CanonicalCandle | null {
    const normInst = instrumentId.trim().toUpperCase();
    const entry = this.activeStreams.get(makeStreamKey(normInst, timeframe));
    if (!entry || entry.stopped) return null;
    if (!Number.isFinite(tick.price) || tick.price <= 0) return null;

    const tsMs = tick.timestampMs ?? Date.now();
    const sourceTag = 'exness_direct_api';
    const bid = typeof tick.bid === 'number' && Number.isFinite(tick.bid) ? tick.bid : null;
    const ask = typeof tick.ask === 'number' && Number.isFinite(tick.ask) ? tick.ask : null;

    const prevBusSnap = liveMarketBus.getLatestQuote(normInst);
    const quoteSnapshot: InstrumentTickerSnapshot = {
      instrumentId: normInst,
      lastPrice: tick.price,
      ...(bid !== null ? { bidPrice: bid } : {}),
      ...(ask !== null ? { askPrice: ask } : {}),
      changeAbs: prevBusSnap?.changeAbs ?? 0,
      changePercent: prevBusSnap?.changePercent ?? 0,
      volume: entry.currentCandle?.volume ?? prevBusSnap?.volume ?? 0,
      isPartial: false,
      updatedAtMs: tsMs,
    };

    const directTickMode = isTickTimeframe(entry.timeframe);
    liveMarketBus.publishQuote(quoteSnapshot);
    entry.onLiveQuote?.(quoteSnapshot);
    this.emitStreamEvent(
      'live_quote_update',
      {
        instrumentId: normInst,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: 'FOREX',
        price: tick.price,
        lastPrice: tick.price,
        bid,
        ask,
        bidPrice: bid,
        askPrice: ask,
        changeAbs: quoteSnapshot.changeAbs,
        changePercent: quoteSnapshot.changePercent,
        timestampMs: tsMs,
        source: sourceTag,
        busPublished: true,
        ...(directTickMode ? { skipTickFallback: true } : {}),
      },
      tsMs,
    );

    if (directTickMode) {
      const tickEvt = tickAggregator.processTick(
        normInst,
        entry.timeframe,
        {
          price: tick.price,
          quantity: tick.volume && tick.volume > 0 ? tick.volume : 1,
          side: 'BUY',
          timestampMs: tsMs,
        },
        { symbol: entry.symbol, instrumentId: normInst },
      );
      const updatedSnapshot = tickEvt?.updatedCandle
        ? { ...tickEvt.updatedCandle, source: sourceTag, ingestedAt: new Date(tsMs).toISOString() }
        : null;
      const completedSnapshot = tickEvt?.completedCandle
        ? { ...tickEvt.completedCandle, isComplete: true, source: sourceTag, ingestedAt: new Date(tsMs).toISOString() }
        : undefined;
      if (completedSnapshot) {
        liveMarketBus.publishCandle(normInst, entry.timeframe, completedSnapshot);
      }
      if (updatedSnapshot) {
        entry.currentCandle = { ...updatedSnapshot };
        liveMarketBus.publishCandle(normInst, entry.timeframe, updatedSnapshot);
        entry.onLiveCandle?.(updatedSnapshot, completedSnapshot);
      }
      return updatedSnapshot;
    }

    const tfMs = Math.max(1_000, (getNominalTimeframeDurationSec(entry.timeframe) ?? 60) * 1000);
    const prev = entry.currentCandle;
    // Exness native sub-daily candles (`2h`, `4h`, `6h`, `8h`, `12h`) align to UTC epochs (`openTimeMs % tfMs === 0`),
    // NOT FOREX_NY 21:00/22:00 UTC — align live ticks to the same UTC schedule so no phantom duplicate bar spawns.
    const isExnessUtcSubDaily =
      tfMs < 86_400_000 &&
      (isExnessDirectCandleSource(prev?.source)
        ? prev!.openTimeMs % tfMs === 0
        : normInst.startsWith('EXNESS:'));
    const schedule = isExnessUtcSubDaily ? 'UTC' : resolveLocalResampleSchedule(normInst);
    const isInsidePrevSubDailyBar =
      Boolean(prev) &&
      tfMs < 86_400_000 &&
      tsMs >= prev!.openTimeMs &&
      tsMs < prev!.openTimeMs + tfMs;
    const bucketOpenMs = isInsidePrevSubDailyBar
      ? prev!.openTimeMs
      : alignLocalCandleBucketOpenMs(tsMs, entry.timeframe, tfMs, schedule);

    if (prev && bucketOpenMs < prev.openTimeMs) {
      return prev;
    }

    const nowWallMs = Date.now();
    const prevTickMs = entry.lastTickAtMs;
    const prevWallMs = entry.lastTickWallMs;
    // Prefer wall-clock elapsed delta when broker/browser clocks differ; fall back to event delta when deterministic timestamps jump
    const wallSilenceMs = prevWallMs > 0 ? Math.max(0, nowWallMs - prevWallMs) : 0;
    const eventSilenceMs = prevTickMs > 0 ? Math.max(0, tsMs - prevTickMs) : 0;
    const tickSilenceMs =
      prevWallMs > 0 && Math.abs(tsMs - nowWallMs) <= 120_000
        ? wallSilenceMs
        : eventSilenceMs;
    const crossedBar = Boolean(prev && bucketOpenMs > prev.openTimeMs);
    const skippedMultipleBars = Boolean(prev && bucketOpenMs > prev.openTimeMs + tfMs * 1.5);
    const silenceAcrossBoundary = Boolean(
      crossedBar && (prevTickMs > 0 || prevWallMs > 0) && tickSilenceMs > Math.min(tfMs, 30_000),
    );
    const longIntrabarSilence = Boolean(
      !crossedBar &&
        prev &&
        (prevTickMs > 0 || prevWallMs > 0) &&
        tickSilenceMs > Math.max(45_000, Math.min(tfMs * 0.5, 120_000)),
    );
    entry.lastTickAtMs = tsMs;
    entry.lastTickWallMs = nowWallMs;

    if (prev && (skippedMultipleBars || silenceAcrossBoundary || longIntrabarSilence)) {
      // Live tick jumped past >= 1 bar or arrived after a multi-second silence gap -> immediately
      // reconcile official broker OHLCV so incomplete closed bars & late-opened bars never create gaps!
      this.triggerGapReconciliation(entry, prev.openTimeMs, Math.max(bucketOpenMs, tsMs), {
        forceTail: true,
        minBars: 6,
      });
    } else if (prev && crossedBar && tfMs >= 60_000) {
      // Contiguous bar rollover: schedule a calm 1-hop post-close reconcile (~2.2s later) so official
      // broker OHLC + true tick Volume replace synthetic tick counts with zero canvas flicker.
      this.scheduleBoundaryReconciliation(entry, prev.openTimeMs, bucketOpenMs);
    }

    let forming: CanonicalCandle;
    let completed: CanonicalCandle | undefined;

    if (prev && prev.openTimeMs === bucketOpenMs) {
      forming = {
        ...prev,
        high: Math.max(prev.high, tick.price),
        low: Math.min(prev.low, tick.price),
        close: tick.price,
        volume: Math.max(prev.volume, prev.volume + (tick.volume && tick.volume > 0 ? 1 : 0)),
        isComplete: false,
        source: longIntrabarSilence
          ? EXNESS_DIRECT_LIVE_SOURCE
          : prev.source || EXNESS_DIRECT_LIVE_SOURCE,
        ingestedAt: new Date(tsMs).toISOString(),
      };
    } else {
      if (prev && bucketOpenMs > prev.openTimeMs) {
        completed = {
          ...prev,
          isComplete: true,
          // If ticks were missing across the bar close, tag completed bar as live-synthesized so
          // incoming authoritative REST reconciliation overwrites its partial OHLCV cleanly!
          source:
            skippedMultipleBars || silenceAcrossBoundary
              ? EXNESS_DIRECT_LIVE_SOURCE
              : prev.source || EXNESS_DIRECT_LIVE_SOURCE,
        };
        liveMarketBus.publishCandle(normInst, entry.timeframe, completed);
      }
      forming = {
        instrumentId: normInst,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: 'FOREX',
        timeframe: entry.timeframe,
        openTimeMs: bucketOpenMs,
        open: tick.price,
        high: tick.price,
        low: tick.price,
        close: tick.price,
        volume: tick.volume && tick.volume > 0 ? tick.volume : 1,
        isComplete: false,
        // Tag live-opened bars as `_live` so authoritative REST always heals Open & true Volume
        source: EXNESS_DIRECT_LIVE_SOURCE,
        ingestedAt: new Date(tsMs).toISOString(),
      };
    }

    entry.currentCandle = forming;
    liveMarketBus.publishCandle(normInst, entry.timeframe, forming);
    entry.onLiveCandle?.(forming, completed);
    this.emitStreamEvent(
      'live_candle_update',
      {
        instrumentId: normInst,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: 'FOREX',
        timeframe: entry.timeframe,
        candle: forming,
        completedCandle: completed,
        source: sourceTag,
      },
      tsMs,
    );
    return forming;
  }

  private teardownEntry(entry: ActiveExnessDirectStreamEntry): void {
    entry.stopped = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.boundaryReconcileTimer) {
      clearTimeout(entry.boundaryReconcileTimer);
      entry.boundaryReconcileTimer = null;
    }
    if (entry.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', entry.visibilityHandler);
      entry.visibilityHandler = undefined;
    }
  }

  private scheduleNextPoll(entry: ActiveExnessDirectStreamEntry, delayMs?: number): void {
    if (entry.stopped) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    const isWeekendClosed =
      !isExness24x7CryptoCfd(entry.symbol) &&
      isForexMarketClosedAt(Date.now(), entry.currentCandle?.openTimeMs ?? 0, entry.instrumentId);
    const ms =
      delayMs !== undefined
        ? delayMs
        : isWeekendClosed
          ? WEEKEND_SLEEP_INTERVAL_MS
          : Math.min(
              MAX_BACKOFF_INTERVAL_MS,
              entry.basePollMs * Math.pow(1.6, Math.min(entry.consecutiveErrors, 5)),
            );
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.pollOnce(entry);
    }, ms);
  }

  private emitStatus(
    entry: ActiveExnessDirectStreamEntry,
    state: ExnessStreamLifecycleState,
    error: string | null,
  ): void {
    entry.lastEmittedState = state;
    const isWs = Boolean(entry.useLiveWebSocket && this.liveWsReady && this.liveWs?.readyState === WebSocket.OPEN);
    const channelName = isWs ? 'exness_direct_api_ws' : 'exness_direct_api_live';
    this.emitStreamEvent('stream_status_changed', {
      instrumentId: entry.instrumentId,
      symbol: entry.symbol,
      provider: entry.provider,
      productType: 'FOREX',
      timeframe: entry.timeframe,
      channelName,
      state,
      error,
      adapterStatus: {
        state,
        active_channels: [channelName],
        last_error: error,
      },
      source: 'exness_direct_api',
    });
  }

  private async pollOnce(entry: ActiveExnessDirectStreamEntry): Promise<void> {
    if (entry.stopped || entry.inFlight) return;
    // Skip REST quote polling completely whenever the real-time Exness WebSocket stream is active!
    if (entry.useLiveWebSocket && this.liveWsReady && this.liveWs?.readyState === WebSocket.OPEN) {
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.scheduleNextPoll(entry, 4_000);
      return;
    }
    // Yield Exness REST quota briefly (max 2 yields) while historical candle fetch is running so live price never freezes
    const exnQueueDiag = sharedBrokerRequestQueue.getDiagnostics().EXNESS;
    const historyBusy = activeExnessHistoryLoads > 0 || Boolean(exnQueueDiag && (exnQueueDiag.active > 0 || exnQueueDiag.queued > 0));
    if (historyBusy && entry.historyYieldCount < 3) {
      entry.historyYieldCount += 1;
      this.scheduleNextPoll(entry, 1_500);
      return;
    }
    entry.historyYieldCount = 0;

    entry.inFlight = true;
    let overrideDelayMs: number | undefined;
    try {
      const activeFeed = await resolveActiveExnessDirectChartFeed({ fetchFn: entry.fetchFn });
      if (!activeFeed || entry.stopped) {
        entry.consecutiveErrors += 1;
        if (!entry.stopped && entry.consecutiveErrors >= 3 && entry.lastEmittedState !== 'RECONNECTING') {
          this.emitStatus(entry, 'RECONNECTING', 'Exness Direct API session refreshing...');
        }
        overrideDelayMs = 15_000;
        return;
      }

      const res = await fetchExnessDirectQuoteClient(
        activeFeed.workerUrl,
        activeFeed.token,
        entry.symbol,
        entry.fetchFn,
      );
      if (entry.stopped) return;

      if (!res.ok || !res.quote) {
        entry.consecutiveErrors += 1;
        if (res.httpStatus === 401 || res.httpStatus === 404) {
          invalidateExnessDirectChartFeedCache();
          overrideDelayMs = 20_000;
        } else if (res.httpStatus === 429) {
          // Back off quote polling itself cleanly WITHOUT locking the interactive candle queue!
          overrideDelayMs = Math.min(20_000, 8_000 + entry.consecutiveErrors * 2_500);
          if (entry.consecutiveErrors >= 3 && entry.lastEmittedState !== 'THROTTLED') {
            this.emitStatus(
              entry,
              'THROTTLED',
              res.error || 'Exness quote rate limit — backing off briefly...',
            );
          }
          return;
        }
        const errThreshold = 3;
        if (entry.consecutiveErrors >= errThreshold && entry.lastEmittedState !== 'RECONNECTING') {
          this.emitStatus(
            entry,
            'RECONNECTING',
            res.error || 'Reconnecting Exness Direct API live stream...',
          );
        }
        return;
      }

      const wasDegraded =
        entry.lastEmittedState === 'RECONNECTING' || entry.lastEmittedState === 'STALLED';
      const prevOpenMs = entry.currentCandle?.openTimeMs ?? 0;
      entry.consecutiveErrors = 0;
      entry.lastHealthyTickMs = Date.now();
      sharedBrokerRequestQueue.markSuccess('EXNESS');
      if (entry.lastEmittedState !== 'CONNECTED') {
        this.emitStatus(entry, 'CONNECTED', null);
      }
      const q = res.quote;
      const price = q.bid > 0 ? q.bid : q.mid;
      const tsMs = q.timeMs > 0 ? q.timeMs : Date.now();
      this.ingestLiveTick(entry.instrumentId, entry.timeframe, {
        price,
        bid: q.bid,
        ask: q.ask,
        volume: q.volume,
        timestampMs: tsMs,
      });
      if (wasDegraded && prevOpenMs > 0) {
        this.triggerGapReconciliation(entry, prevOpenMs, tsMs);
      }
    } catch {
      entry.consecutiveErrors += 1;
      if (!entry.stopped && entry.consecutiveErrors >= 3 && entry.lastEmittedState !== 'RECONNECTING') {
        this.emitStatus(entry, 'RECONNECTING', 'Exness Direct API network retry...');
      }
    } finally {
      entry.inFlight = false;
      this.scheduleNextPoll(entry, overrideDelayMs);
    }
  }
}

export const sharedExnessDirectChartStream = new ExnessDirectChartStreamManager();
