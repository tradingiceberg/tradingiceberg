/**
 * cTrader Live Chart Candle & Real-Time Quote Stream Engine
 *
 * Bridges a user's connected Spotware cTrader Open API session (when connected in
 * `Data Feed` or `Both` mode) directly into Insiderview's zero-React `liveMarketBus`,
 * `tickAggregator`, and `CanonicalCandle` chart pipeline across Desktop, Web & Mobile.
 *
 * Dual-Mode Architecture:
 *  1. Default Cloud-Safe Mode: fetches historical Trendbars via `/api/ctrader/candles` and
 *     streams real-time Bid/Ask/Mid quotes via `/api/ctrader/quote` (keeps `clientSecret`
 *     100% server-side inside Cloudflare Worker AES-256-GCM vault; works 24/7 even when laptop is off).
 *  2. Direct WebSocket Push Mode: `ingestLiveSpotTick()` accepts sub-50ms `CTraderWsClient`
 *     `PROTO_OA_SPOT_EVENT (2131)` quotes through the exact same bar-forming & bus pipeline.
 */

import type { CanonicalCandle, InstrumentTickerSnapshot, Timeframe } from '../../types/market';
import {
  getNominalTimeframeDurationSec,
  isForexMarketClosedAt,
  isSecondsTimeframe,
  isTickTimeframe,
} from '../../utils/timeframe';
import {
  alignLocalCandleBucketOpenMs,
  resolveLocalResampleSchedule,
} from '../../utils/local-candle-resampler';
import { tickAggregator } from '../../chart-engine/tick-aggregator';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../cloudSyncClient';
import { liveMarketBus } from '../live-market-bus';
import {
  fetchCTraderHistoricalCandles,
  fetchCTraderLiveQuote,
  fetchCTraderLiveStatus,
  type CTraderLiveStatus,
} from '../ctraderClient';
import {
  brokerPurposeAllowsData,
  getSavedBrokerPurpose,
} from '../trading/brokerConnectionPurpose';
import type { CTraderEnvironment } from './ctraderProtocol';

const CTRADER_NATIVE_CHART_TFS = new Set<string>([
  '1m', '2m', '3m', '4m', '5m', '10m', '15m', '30m',
  '1h', '4h', '12h', '1D', '1W', '1M',
]);

const FOREX_METALS_INDICES_REGEX =
  /^(XAUUSD|XAGUSD|USOIL|UKOIL|WTI|BRENT|EURUSD|GBPUSD|USDJPY|AUDUSD|USDCAD|USDCHF|NZDUSD|EURGBP|EURJPY|GBPJPY|AUDJPY|EURAUD|GBPAUD|EURCAD|GBPCAD|AUDCAD|NZDCAD|CADJPY|CHFJPY|NZDJPY|EURCHF|GBPCHF|AUDCHF|CADCHF|NZDCHF|EURNZD|GBPNZD|AUDNZD|US30|NAS100|SPX500|US500|USTEC|GER40|DE40|UK100|JP225|DXY)$/;

const STATUS_CACHE_TTL_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;
const MAX_BACKOFF_INTERVAL_MS = 10_000;
const WEEKEND_SLEEP_INTERVAL_MS = 60_000;

export interface ActiveCTraderFeedConfig {
  workerUrl: string;
  token: string;
  environment: CTraderEnvironment;
  brokerTitleShort: string;
  status: CTraderLiveStatus;
}

export interface CTraderLiveTickInput {
  price: number;
  bid?: number | null;
  ask?: number | null;
  timestampMs?: number;
  environment?: CTraderEnvironment;
}

export interface CTraderStreamStartParams {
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

interface ActiveCTraderStreamEntry {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  provider: string;
  environment: CTraderEnvironment;
  owners: Set<string>;
  currentCandle: CanonicalCandle | null;
  basePollMs: number;
  consecutiveErrors: number;
  inFlight: boolean;
  stopped: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  fetchFn: typeof fetch;
  onLiveCandle?: (candle: CanonicalCandle, completed?: CanonicalCandle) => void;
  onLiveQuote?: (snapshot: InstrumentTickerSnapshot) => void;
  visibilityHandler?: () => void;
}

let cachedStatus: { fetchedAtMs: number; tokenKey: string; status: CTraderLiveStatus | null } | null = null;

export function invalidateCTraderChartFeedCache(): void {
  cachedStatus = null;
}

/**
 * Returns true if an instrument is a Forex, Metals, Energy or Index CFD eligible
 * for a user's personal cTrader Open API chart feed (never intercepts Crypto or Indian NSE).
 */
export function isCTraderEligibleInstrument(
  instrumentId?: string | null,
  symbol?: string | null,
): boolean {
  const idUpper = String(instrumentId || '').trim().toUpperCase();
  const symClean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^[A-Z0-9_-]+:/, '')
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
  if (/(USDT|USDC)$/.test(symClean)) return false;

  if (
    idUpper.startsWith('CTRADER:') ||
    idUpper.startsWith('EXNESS:') ||
    idUpper.startsWith('FOREX:') ||
    idUpper.includes(':FOREX:')
  ) {
    return !/(BTCUSD|ETHUSD|SOLUSD)$/.test(symClean);
  }
  return FOREX_METALS_INDICES_REGEX.test(symClean);
}

export function isCTraderNativeTimeframe(timeframe: string): boolean {
  return CTRADER_NATIVE_CHART_TFS.has(String(timeframe || '').trim());
}

/**
 * Resolves the user's active cTrader Chart Data configuration when signed in and connected
 * in `data` or `both` mode (`connectionPurpose !== 'trading'`). Returns `null` with zero
 * upstream calls if disconnected, unsigned, or set to `Live Trading Only`.
 */
export async function resolveActiveCTraderChartFeed(
  opts?: { forceRefresh?: boolean; fetchFn?: typeof fetch },
): Promise<ActiveCTraderFeedConfig | null> {
  const cs = sharedCloudSyncClient.getState();
  let token = cs.token;
  if (!token && cs.refreshToken) {
    token = await sharedCloudSyncClient.ensureFreshAccessToken();
  } else if (opts?.forceRefresh && cs.refreshToken) {
    token = (await sharedCloudSyncClient.ensureFreshAccessToken()) || token;
  }
  if (!token) return null;

  const savedLocalPurpose = getSavedBrokerPurpose('ctrader', 'both');
  if (!brokerPurposeAllowsData(savedLocalPurpose) && !opts?.forceRefresh) {
    return null;
  }

  const workerUrl = (cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
  if (!workerUrl) return null;

  const nowMs = Date.now();
  const tokenKey = `${workerUrl}|${token.slice(-12)}`;
  let status: CTraderLiveStatus | null = null;

  if (
    !opts?.forceRefresh &&
    cachedStatus &&
    cachedStatus.tokenKey === tokenKey &&
    nowMs - cachedStatus.fetchedAtMs < STATUS_CACHE_TTL_MS
  ) {
    status = cachedStatus.status;
  } else {
    status = await fetchCTraderLiveStatus(workerUrl, token, opts?.fetchFn ?? fetch);
    cachedStatus = { fetchedAtMs: nowMs, tokenKey, status };
  }

  if (!status || !status.connected) return null;
  if (!brokerPurposeAllowsData(status.connectionPurpose || 'both')) return null;

  return {
    workerUrl,
    token,
    environment: status.environment,
    brokerTitleShort: status.selectedAccount?.brokerTitleShort || 'cTrader',
    status,
  };
}

/**
 * Attempts to load historical OHLC candles directly from the user's connected cTrader
 * account for Forex/Metals/Indices charts. Returns `null` cleanly on any mismatch or error
 * so callers fall back seamlessly to the default Exness/Dukascopy feed.
 */
export async function tryFetchCTraderCandlesForChart(params: {
  instrumentId?: string;
  symbol: string;
  timeframe: Timeframe;
  limit?: number;
  startTimeMs?: number;
  endTimeMs?: number;
  provider?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  candles: CanonicalCandle[];
  source: string;
  environment: CTraderEnvironment;
  digits: number;
} | null> {
  if (!isCTraderEligibleInstrument(params.instrumentId, params.symbol)) {
    return null;
  }
  if (
    isSecondsTimeframe(params.timeframe) ||
    isTickTimeframe(params.timeframe) ||
    !isCTraderNativeTimeframe(params.timeframe)
  ) {
    return null;
  }

  const activeFeed = await resolveActiveCTraderChartFeed({ fetchFn: params.fetchFn });
  if (!activeFeed) return null;

  const res = await fetchCTraderHistoricalCandles(
    activeFeed.workerUrl,
    activeFeed.token,
    {
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: params.limit ?? 350,
      fromMs: params.startTimeMs,
      toMs: params.endTimeMs,
    },
    params.fetchFn ?? fetch,
  );

  if (!res.ok || res.candles.length === 0) return null;

  const identity = (params.instrumentId || `EXNESS:FOREX:${params.symbol.toUpperCase()}`).trim().toUpperCase();
  const provider = params.provider || (identity.startsWith('CTRADER:') ? 'CTRADER' : 'EXNESS_API');
  const source = `ctrader_${activeFeed.environment}`;
  const ingestedAt = new Date().toISOString();

  const candles: CanonicalCandle[] = res.candles.map((c) => ({
    instrumentId: identity,
    symbol: params.symbol.toUpperCase(),
    provider,
    productType: 'FOREX',
    timeframe: params.timeframe,
    openTimeMs: c.openTimeMs,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    isComplete: c.isComplete,
    source,
    ingestedAt,
  }));

  return {
    candles,
    source,
    environment: activeFeed.environment,
    digits: res.digits ?? 5,
  };
}

function makeStreamKey(instrumentId: string, timeframe: string): string {
  return `${instrumentId.trim().toUpperCase()}::${timeframe.trim()}`;
}

export interface CTraderStreamEventEnvelope {
  type: 'live_quote_update' | 'live_candle_update' | 'stream_status_changed';
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
}

export type CTraderStreamEventListener = (event: CTraderStreamEventEnvelope) => void;

export class CTraderChartStreamManager {
  private readonly activeStreams = new Map<string, ActiveCTraderStreamEntry>();
  private readonly streamEventListeners = new Set<CTraderStreamEventListener>();
  private readonly pendingStartGenerations = new Map<string, number>();
  private startGenSeq = 0;
  private eventSeq = 0;

  public onStreamEvent(listener: CTraderStreamEventListener): () => void {
    this.streamEventListeners.add(listener);
    return () => {
      this.streamEventListeners.delete(listener);
    };
  }

  private emitStreamEvent(
    type: CTraderStreamEventEnvelope['type'],
    payload: Record<string, unknown>,
    timestampMs = Date.now(),
  ): void {
    if (this.streamEventListeners.size === 0) return;
    this.eventSeq += 1;
    const envelope: CTraderStreamEventEnvelope = {
      type,
      seq: this.eventSeq,
      timestampMs,
      payload,
    };
    for (const cb of this.streamEventListeners) {
      try {
        cb(envelope);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  public getActiveKeys(): string[] {
    return Array.from(this.activeStreams.keys());
  }

  public isStreaming(instrumentId: string, timeframe?: string): boolean {
    const normInst = instrumentId.trim().toUpperCase();
    if (timeframe) {
      return this.activeStreams.has(makeStreamKey(normInst, timeframe));
    }
    for (const entry of this.activeStreams.values()) {
      if (entry.instrumentId === normInst) return true;
    }
    return false;
  }

  public async startStream(params: CTraderStreamStartParams): Promise<boolean> {
    if (!isCTraderEligibleInstrument(params.instrumentId, params.symbol)) {
      return false;
    }

    const normInst = params.instrumentId.trim().toUpperCase();
    const key = makeStreamKey(normInst, params.timeframe);
    const owner = (params.ownerId || 'default').trim() || 'default';

    // Bump start generation BEFORE async status lookup so a concurrent stopStream/stopAll
    // cancels this pending start cleanly (prevents zombie background pollers!)
    this.startGenSeq += 1;
    const myGen = this.startGenSeq;
    this.pendingStartGenerations.set(key, myGen);

    const activeFeed = await resolveActiveCTraderChartFeed({ fetchFn: params.fetchFn });
    if (this.pendingStartGenerations.get(key) !== myGen) {
      return false;
    }
    if (!activeFeed) {
      return false;
    }

    if (this.activeStreams.has(key)) {
      const existing = this.activeStreams.get(key)!;
      existing.owners.add(owner);
      if (params.seedCandle && !existing.currentCandle) {
        existing.currentCandle = { ...params.seedCandle };
      }
      if (params.onLiveCandle && !existing.onLiveCandle) {
        existing.onLiveCandle = params.onLiveCandle;
      }
      if (params.onLiveQuote && !existing.onLiveQuote) {
        existing.onLiveQuote = params.onLiveQuote;
      }
      return true;
    }

    const entry: ActiveCTraderStreamEntry = {
      key,
      instrumentId: normInst,
      symbol: params.symbol.trim().toUpperCase(),
      timeframe: params.timeframe,
      provider: params.provider || (normInst.startsWith('CTRADER:') ? 'CTRADER' : 'EXNESS_API'),
      environment: activeFeed.environment,
      owners: new Set<string>([owner]),
      currentCandle: params.seedCandle ? { ...params.seedCandle } : null,
      basePollMs: Math.max(500, params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS),
      consecutiveErrors: 0,
      inFlight: false,
      stopped: false,
      timer: null,
      fetchFn: params.fetchFn ?? fetch,
      onLiveCandle: params.onLiveCandle,
      onLiveQuote: params.onLiveQuote,
    };

    if (typeof document !== 'undefined') {
      const onVisibility = () => {
        if (entry.stopped) return;
        if (document.visibilityState === 'visible') {
          if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
          }
          void this.pollOnce(entry);
        }
      };
      entry.visibilityHandler = onVisibility;
      document.addEventListener('visibilitychange', onVisibility);
    }

    this.activeStreams.set(key, entry);
    this.emitStreamEvent('stream_status_changed', {
      instrumentId: normInst,
      symbol: entry.symbol,
      provider: entry.provider,
      productType: 'FOREX',
      state: 'CONNECTED',
      channelName: `ctrader_${activeFeed.environment}`,
    });
    void this.pollOnce(entry);
    return true;
  }

  private teardownEntry(entry: ActiveCTraderStreamEntry): void {
    entry.stopped = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', entry.visibilityHandler);
    }
    this.activeStreams.delete(entry.key);
  }

  public stopStream(instrumentId: string, timeframe?: string, ownerId?: string): void {
    const normInst = instrumentId.trim().toUpperCase();
    const cleanOwner = ownerId?.trim();

    // Invalidate any in-flight startStream() calls for matching keys
    if (timeframe) {
      const targetKey = makeStreamKey(normInst, timeframe);
      if (!cleanOwner || !this.activeStreams.has(targetKey)) {
        this.pendingStartGenerations.delete(targetKey);
      }
    } else if (!cleanOwner) {
      for (const k of Array.from(this.pendingStartGenerations.keys())) {
        if (k.startsWith(`${normInst}::`)) {
          this.pendingStartGenerations.delete(k);
        }
      }
    }

    for (const [key, entry] of Array.from(this.activeStreams.entries())) {
      const matches = timeframe
        ? key === makeStreamKey(normInst, timeframe)
        : entry.instrumentId === normInst;
      if (!matches) continue;
      if (cleanOwner) {
        entry.owners.delete(cleanOwner);
        if (entry.owners.size > 0) continue;
      }
      this.pendingStartGenerations.delete(key);
      this.teardownEntry(entry);
    }
  }

  public releaseOwner(ownerId: string, instrumentId?: string, timeframe?: string): string[] {
    const cleanOwner = ownerId.trim();
    if (!cleanOwner) return [];
    const normInst = instrumentId?.trim().toUpperCase();
    const released: string[] = [];

    for (const [key, entry] of Array.from(this.activeStreams.entries())) {
      if (normInst && entry.instrumentId !== normInst) continue;
      if (timeframe && entry.timeframe !== timeframe) continue;
      if (!entry.owners.has(cleanOwner)) continue;
      entry.owners.delete(cleanOwner);
      if (entry.owners.size === 0) {
        this.pendingStartGenerations.delete(key);
        this.teardownEntry(entry);
        released.push(key);
      }
    }
    return released;
  }

  public notifyOnline(): number {
    let woken = 0;
    for (const entry of this.activeStreams.values()) {
      if (entry.stopped || entry.inFlight) continue;
      entry.consecutiveErrors = 0;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      woken += 1;
      void this.pollOnce(entry);
    }
    return woken;
  }

  public stopAll(): void {
    this.pendingStartGenerations.clear();
    for (const entry of Array.from(this.activeStreams.values())) {
      this.teardownEntry(entry);
    }
    this.activeStreams.clear();
  }

  /**
   * Ingests a real-time cTrader Spot quote (from either Cloudflare Worker `/api/ctrader/quote`
   * or a direct sub-50ms `CTraderWsClient` `PROTO_OA_SPOT_EVENT`), updates the live forming
   * candle (including Seconds & Tick charts), and publishes straight onto `liveMarketBus`.
   */
  public ingestLiveSpotTick(
    instrumentId: string,
    timeframe: Timeframe,
    tick: CTraderLiveTickInput,
  ): { candle: CanonicalCandle | null; completed?: CanonicalCandle; quote: InstrumentTickerSnapshot } | null {
    const price = Number(tick.price);
    if (!Number.isFinite(price) || price <= 0) return null;

    const normInst = instrumentId.trim().toUpperCase();
    const key = makeStreamKey(normInst, timeframe);
    const entry = this.activeStreams.get(key);
    const tsMs = Number.isFinite(Number(tick.timestampMs)) && Number(tick.timestampMs) > 0
      ? Number(tick.timestampMs)
      : Date.now();
    const bid = typeof tick.bid === 'number' && Number.isFinite(tick.bid) && tick.bid > 0 ? tick.bid : null;
    const ask = typeof tick.ask === 'number' && Number.isFinite(tick.ask) && tick.ask > 0 ? tick.ask : null;
    const envMode = tick.environment ?? entry?.environment ?? 'demo';
    const source = `ctrader_${envMode}`;
    const symbol = entry?.symbol || normInst.replace(/^.*:/, '');

    const prevBusSnap = liveMarketBus.getLatestQuote(normInst);
    const quoteSnapshot: InstrumentTickerSnapshot = {
      instrumentId: normInst,
      lastPrice: price,
      ...(bid !== null ? { bidPrice: bid } : {}),
      ...(ask !== null ? { askPrice: ask } : {}),
      changeAbs: prevBusSnap?.changeAbs ?? 0,
      changePercent: prevBusSnap?.changePercent ?? 0,
      volume: entry?.currentCandle?.volume ?? prevBusSnap?.volume ?? 0,
      isPartial: false,
      updatedAtMs: tsMs,
    };

    const directTickMode = isTickTimeframe(timeframe);
    liveMarketBus.publishQuote(quoteSnapshot);
    entry?.onLiveQuote?.(quoteSnapshot);
    this.emitStreamEvent(
      'live_quote_update',
      {
        instrumentId: normInst,
        symbol,
        provider: entry?.provider || 'EXNESS_API',
        productType: 'FOREX',
        price,
        lastPrice: price,
        bid,
        ask,
        changeAbs: quoteSnapshot.changeAbs,
        changePercent: quoteSnapshot.changePercent,
        timestampMs: tsMs,
        source,
        busPublished: true,
        ...(directTickMode ? { skipTickFallback: true } : {}),
      },
      tsMs,
    );

    // Tick timeframes (`1T..1000T`) delegate bar formation directly to `tickAggregator`
    if (directTickMode) {
      const tickEvent = tickAggregator.processTick(
        normInst,
        timeframe,
        {
          price,
          quantity: 1,
          side: 'BUY',
          timestampMs: tsMs,
        },
        { symbol, instrumentId: normInst },
      );
      const updatedSnapshot = tickEvent?.updatedCandle ? { ...tickEvent.updatedCandle } : null;
      const completedSnapshot = tickEvent?.completedCandle ? { ...tickEvent.completedCandle } : undefined;
      if (completedSnapshot) {
        liveMarketBus.publishCandle(normInst, timeframe, completedSnapshot);
      }
      if (updatedSnapshot) {
        liveMarketBus.publishCandle(normInst, timeframe, updatedSnapshot);
        entry?.onLiveCandle?.(updatedSnapshot, completedSnapshot);
        this.emitStreamEvent(
          'live_candle_update',
          {
            instrumentId: normInst,
            symbol,
            timeframe,
            candle: updatedSnapshot,
            completedCandle: completedSnapshot,
            source,
          },
          tsMs,
        );
      }
      return {
        candle: updatedSnapshot,
        completed: completedSnapshot,
        quote: quoteSnapshot,
      };
    }

    // Time-based timeframes (`1s..45s`, `1m..1M`) align to exact Forex/NY bucket boundary
    const tfMs = Math.max(1_000, (getNominalTimeframeDurationSec(timeframe) ?? 60) * 1_000);
    const schedule = normInst.startsWith('CTRADER:')
      ? 'FOREX_NY'
      : resolveLocalResampleSchedule(normInst);
    const bucketOpenMs = alignLocalCandleBucketOpenMs(tsMs, timeframe, tfMs, schedule);
    const prev = entry?.currentCandle ?? null;
    let completed: CanonicalCandle | undefined;
    let liveBar: CanonicalCandle;

    if (prev && bucketOpenMs < prev.openTimeMs) {
      // Stale out-of-order timestamp; still keep quote published but skip corrupting older bar
      return { candle: prev, quote: quoteSnapshot };
    }

    if (prev && prev.openTimeMs === bucketOpenMs) {
      liveBar = {
        ...prev,
        high: Math.max(prev.high, price),
        low: Math.min(prev.low, price),
        close: price,
        volume: (prev.volume || 0) + 1,
        isComplete: false,
        source,
        ingestedAt: new Date(tsMs).toISOString(),
      };
    } else {
      if (prev && bucketOpenMs > prev.openTimeMs) {
        completed = { ...prev, isComplete: true };
        liveMarketBus.publishCandle(normInst, timeframe, completed);
      }
      liveBar = {
        instrumentId: normInst,
        symbol,
        provider: entry?.provider || 'EXNESS_API',
        productType: 'FOREX',
        timeframe,
        openTimeMs: bucketOpenMs,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: 1,
        isComplete: false,
        source,
        ingestedAt: new Date(tsMs).toISOString(),
      };
    }

    if (entry) {
      entry.currentCandle = liveBar;
      entry.onLiveCandle?.(liveBar, completed);
    }
    liveMarketBus.publishCandle(normInst, timeframe, liveBar);
    this.emitStreamEvent(
      'live_candle_update',
      {
        instrumentId: normInst,
        symbol,
        timeframe,
        candle: liveBar,
        completedCandle: completed,
        source,
      },
      tsMs,
    );

    return { candle: liveBar, completed, quote: quoteSnapshot };
  }

  private scheduleNextPoll(entry: ActiveCTraderStreamEntry, overrideDelayMs?: number): void {
    if (entry.stopped) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const delayMs =
      typeof overrideDelayMs === 'number' && overrideDelayMs > 0
        ? overrideDelayMs
        : isHidden
          ? MAX_BACKOFF_INTERVAL_MS
          : Math.min(MAX_BACKOFF_INTERVAL_MS, entry.basePollMs * 2 ** Math.min(3, entry.consecutiveErrors));
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.pollOnce(entry);
    }, delayMs);
  }

  private async pollOnce(entry: ActiveCTraderStreamEntry): Promise<void> {
    if (entry.stopped || entry.inFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.scheduleNextPoll(entry);
      return;
    }
    if (isForexMarketClosedAt(Date.now(), entry.currentCandle?.openTimeMs ?? 0, entry.instrumentId)) {
      this.scheduleNextPoll(entry, WEEKEND_SLEEP_INTERVAL_MS);
      return;
    }

    const activeFeed = await resolveActiveCTraderChartFeed({ fetchFn: entry.fetchFn });
    if (entry.stopped) return;
    if (!activeFeed) {
      this.teardownEntry(entry);
      return;
    }

    entry.inFlight = true;
    entry.environment = activeFeed.environment;
    try {
      let res = await fetchCTraderLiveQuote(
        activeFeed.workerUrl,
        activeFeed.token,
        entry.symbol,
        entry.fetchFn,
      );
      if (entry.stopped) return;

      // On 401 Unauthorized, refresh the Cloud Sync JWT once before counting an error
      if (!res.ok && res.status === 401 && !res.reauthRequired) {
        const refreshed = await resolveActiveCTraderChartFeed({
          forceRefresh: true,
          fetchFn: entry.fetchFn,
        });
        if (entry.stopped) return;
        if (refreshed) {
          res = await fetchCTraderLiveQuote(
            refreshed.workerUrl,
            refreshed.token,
            entry.symbol,
            entry.fetchFn,
          );
        }
      }
      if (entry.stopped) return;

      if (res.reauthRequired) {
        invalidateCTraderChartFeedCache();
        this.emitStreamEvent('stream_status_changed', {
          instrumentId: entry.instrumentId,
          symbol: entry.symbol,
          provider: entry.provider,
          productType: 'FOREX',
          state: 'DISCONNECTED',
          error: res.error || 'cTrader session expired. Reconnect in Broker Hub.',
        });
        this.teardownEntry(entry);
        return;
      }

      if (res.ok && res.quote && Number.isFinite(res.quote.price) && res.quote.price > 0) {
        const wasDegraded = entry.consecutiveErrors >= 2;
        entry.consecutiveErrors = 0;
        if (wasDegraded) {
          this.emitStreamEvent('stream_status_changed', {
            instrumentId: entry.instrumentId,
            symbol: entry.symbol,
            provider: entry.provider,
            productType: 'FOREX',
            state: 'CONNECTED',
            channelName: `ctrader_${res.quote.environment}`,
          });
        }
        this.ingestLiveSpotTick(entry.instrumentId, entry.timeframe, {
          price: res.quote.price,
          bid: res.quote.bid,
          ask: res.quote.ask,
          timestampMs: res.quote.updatedAtMs,
          environment: res.quote.environment,
        });
      } else {
        entry.consecutiveErrors += 1;
        if (entry.consecutiveErrors === 2) {
          this.emitStreamEvent('stream_status_changed', {
            instrumentId: entry.instrumentId,
            symbol: entry.symbol,
            provider: entry.provider,
            productType: 'FOREX',
            state: 'RECONNECTING',
            error: res.error || 'Retrying cTrader live quote...',
          });
        }
      }
    } catch {
      entry.consecutiveErrors += 1;
    } finally {
      entry.inFlight = false;
      this.scheduleNextPoll(entry);
    }
  }
}

export const sharedCTraderChartStream = new CTraderChartStreamManager();
