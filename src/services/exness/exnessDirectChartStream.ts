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
  brokerPurposeAllowsData,
  getSavedBrokerPurpose,
} from '../trading/brokerConnectionPurpose';
import {
  fetchExnessDirectCandlesClient,
  fetchExnessDirectQuoteClient,
  fetchExnessDirectStatus,
  type ExnessDirectStatus,
} from '../exnessDirectClient';
import { sharedCloudBrokerSyncManager } from '../trading/cloudBrokerSyncManager';

const EXNESS_24_7_CRYPTO_CFD_REGEX = /^(BTC|ETH|SOL|XRP|LTC|BCH|DOGE|ADA|BNB|DOT|AVAX|LINK|MATIC|TRX|UNI)USD[MCZ]?$/;

const EXNESS_DIRECT_NATIVE_TFS = new Set<string>([
  '1s', '5s', '15s',
  '1m', '3m', '5m', '10m', '15m', '30m',
  '1h', '2h', '4h', '1D', '1W', '1M',
]);

const EXNESS_DIRECT_ELIGIBLE_REGEX =
  /^(XAUUSD|XAGUSD|USOIL|UKOIL|WTI|BRENT|EURUSD|GBPUSD|USDJPY|AUDUSD|USDCAD|USDCHF|NZDUSD|EURGBP|EURJPY|GBPJPY|AUDJPY|EURAUD|GBPAUD|EURCAD|GBPCAD|AUDCAD|NZDCAD|CADJPY|CHFJPY|NZDJPY|EURCHF|GBPCHF|AUDCHF|CADCHF|NZDCHF|EURNZD|GBPNZD|AUDNZD|US30|NAS100|SPX500|US500|USTEC|GER40|DE40|UK100|JP225|DXY)$/;

const STATUS_CACHE_TTL_MS = 20_000;
const DEFAULT_POLL_INTERVAL_MS = 1_200;
const MAX_BACKOFF_INTERVAL_MS = 10_000;
const WEEKEND_SLEEP_INTERVAL_MS = 60_000;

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
  type: 'live_quote_update' | 'live_candle_update' | 'stream_status_changed';
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
}

export type ExnessDirectStreamEventListener = (event: ExnessDirectStreamEventEnvelope) => void;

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
  inFlight: boolean;
  stopped: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  fetchFn: typeof fetch;
  onLiveCandle?: (candle: CanonicalCandle, completed?: CanonicalCandle) => void;
  onLiveQuote?: (snapshot: InstrumentTickerSnapshot) => void;
  visibilityHandler?: () => void;
}

let cachedResolution: { fetchedAtMs: number; key: string; feed: ActiveExnessDirectFeedConfig | null } | null = null;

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
    idUpper.startsWith('EXNESS:') ||
    idUpper.startsWith('MT5:') ||
    idUpper.startsWith('FOREX:') ||
    idUpper.includes(':FOREX:')
  ) {
    // Exness Direct API natively trades Forex, Metals, Indices AND 24/7 Crypto CFDs (BTCUSD, ETHUSD, SOLUSD)
    return idUpper.startsWith('EXNESS:') ? true : !/(BTCUSD|ETHUSD|SOLUSD)$/.test(symClean);
  }
  return EXNESS_DIRECT_ELIGIBLE_REGEX.test(symClean);
}

export function isExness24x7CryptoCfd(symbol?: string | null): boolean {
  const symClean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^[A-Z0-9_-]+:/, '')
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
  const savedPurpose = getSavedBrokerPurpose('mt5', 'both');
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
  if (!token && cs.refreshToken) {
    token = await sharedCloudSyncClient.ensureFreshAccessToken();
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

export async function tryFetchExnessDirectCandlesForChart(params: {
  instrumentId?: string;
  symbol: string;
  timeframe: Timeframe;
  limit?: number;
  endTimeMs?: number;
  provider?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  candles: CanonicalCandle[];
  source: string;
  brokerSymbol: string;
} | null> {
  if (!isExnessDirectEligibleInstrument(params.instrumentId, params.symbol)) {
    return null;
  }
  if (isTickTimeframe(params.timeframe) || !isExnessDirectNativeTimeframe(params.timeframe)) {
    return null;
  }

  const activeFeed = await resolveActiveExnessDirectChartFeed({ fetchFn: params.fetchFn });
  if (!activeFeed) return null;

  const res = await fetchExnessDirectCandlesClient(
    activeFeed.workerUrl,
    activeFeed.token,
    {
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: params.limit ?? 350,
      ...(params.endTimeMs ? { endTimeMs: params.endTimeMs } : {}),
    },
    params.fetchFn ?? fetch,
  );
  if (!res.ok || res.candles.length === 0) return null;

  const identity = (params.instrumentId || `EXNESS:FOREX:${params.symbol.toUpperCase()}`)
    .trim()
    .toUpperCase();
  const provider = params.provider || 'EXNESS_API';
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
    source: 'exness_direct_api',
    ingestedAt,
  }));

  return {
    candles,
    source: 'exness_direct_api',
    brokerSymbol: res.brokerSymbol || params.symbol.toUpperCase(),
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
    if (this.pendingStartGenerations.get(key) !== myGen) {
      return false;
    }
    this.pendingStartGenerations.delete(key);

    if (!activeFeed) return false;

    const entry: ActiveExnessDirectStreamEntry = {
      key,
      instrumentId: params.instrumentId.trim().toUpperCase(),
      symbol: params.symbol.trim().toUpperCase(),
      timeframe: params.timeframe,
      provider: params.provider || 'EXNESS_API',
      owners: new Set([owner]),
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
      entry.visibilityHandler = () => {
        if (!entry.stopped && document.visibilityState === 'visible') {
          this.scheduleNextPoll(entry, 50);
        }
      };
      document.addEventListener('visibilitychange', entry.visibilityHandler);
    }

    this.activeStreams.set(key, entry);
    void this.pollOnce(entry);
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
    return released;
  }

  public stopAll(): void {
    this.pendingStartGenerations.clear();
    for (const entry of this.activeStreams.values()) {
      this.teardownEntry(entry);
    }
    this.activeStreams.clear();
  }

  public notifyOnline(): number {
    let woken = 0;
    for (const entry of this.activeStreams.values()) {
      if (!entry.stopped) {
        entry.consecutiveErrors = 0;
        this.scheduleNextPoll(entry, 50);
        woken += 1;
      }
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
    const schedule = resolveLocalResampleSchedule(normInst);
    const bucketOpenMs = alignLocalCandleBucketOpenMs(tsMs, entry.timeframe, tfMs, schedule);
    const prev = entry.currentCandle;

    if (prev && bucketOpenMs < prev.openTimeMs) {
      return prev;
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
        source: sourceTag,
        ingestedAt: new Date(tsMs).toISOString(),
      };
    } else {
      if (prev && bucketOpenMs > prev.openTimeMs) {
        completed = { ...prev, isComplete: true };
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
        source: sourceTag,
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

  private async pollOnce(entry: ActiveExnessDirectStreamEntry): Promise<void> {
    if (entry.stopped || entry.inFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.scheduleNextPoll(entry, 4_000);
      return;
    }

    entry.inFlight = true;
    let overrideDelayMs: number | undefined;
    try {
      const activeFeed = await resolveActiveExnessDirectChartFeed({ fetchFn: entry.fetchFn });
      if (!activeFeed || entry.stopped) {
        entry.consecutiveErrors += 1;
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
          overrideDelayMs = 6_000;
        }
        return;
      }

      entry.consecutiveErrors = 0;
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
    } catch {
      entry.consecutiveErrors += 1;
    } finally {
      entry.inFlight = false;
      this.scheduleNextPoll(entry, overrideDelayMs);
    }
  }
}

export const sharedExnessDirectChartStream = new ExnessDirectChartStreamManager();
