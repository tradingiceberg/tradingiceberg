/**
 * MetaTrader 5 (MT5) Live Chart Candle & Real-Time Quote Stream Engine
 *
 * Bridges an online `Insiderview_MT5_Bridge.mq5` Expert Advisor (either via Desktop Local
 * HTTP Bridge `127.0.0.1:41939` OR Cloudflare Worker Cloud Relay `/api/mt5/*`) directly into
 * Insiderview's `liveMarketBus`, `tickAggregator`, and `CanonicalCandle` chart pipeline whenever
 * MT5 is connected in `Data Feed` or `Both` mode (`connectionPurpose !== 'trading'`).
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
import { sharedCloudBrokerSyncManager } from '../trading/cloudBrokerSyncManager';
import { liveMarketBus } from '../live-market-bus';
import {
  brokerPurposeAllowsData,
  getSavedBrokerPurpose,
} from '../trading/brokerConnectionPurpose';
import {
  fetchLocalMt5BridgeStatus,
  fetchLocalMt5Candles,
  fetchLocalMt5Quote,
  fetchMt5CloudCandles,
  fetchMt5CloudQuote,
  fetchMt5CloudStatus,
  hasDesktopLocalMt5Bridge,
  type Mt5CloudStatus,
} from '../mt5BridgeClient';

const MT5_NATIVE_CHART_TFS = new Set<string>([
  '1m', '2m', '3m', '4m', '5m', '6m', '10m', '12m', '15m', '20m', '30m',
  '1h', '2h', '3h', '4h', '6h', '8h', '12h', '1D', '1W', '1M',
]);

const MT5_FOREX_METALS_INDICES_REGEX =
  /^(XAUUSD|XAGUSD|USOIL|UKOIL|WTI|BRENT|EURUSD|GBPUSD|USDJPY|AUDUSD|USDCAD|USDCHF|NZDUSD|EURGBP|EURJPY|GBPJPY|AUDJPY|EURAUD|GBPAUD|EURCAD|GBPCAD|AUDCAD|NZDCAD|CADJPY|CHFJPY|NZDJPY|EURCHF|GBPCHF|AUDCHF|CADCHF|NZDCHF|EURNZD|GBPNZD|AUDNZD|US30|NAS100|SPX500|US500|USTEC|GER40|DE40|UK100|JP225|DXY)$/;

const STATUS_CACHE_TTL_MS = 60_000;
const LOCAL_POLL_INTERVAL_MS = 500;
const CLOUD_POLL_INTERVAL_MS = 1_200;
const MAX_BACKOFF_INTERVAL_MS = 10_000;
const WEEKEND_SLEEP_INTERVAL_MS = 60_000;

export type ActiveMt5FeedConfig =
  | {
      mode: 'local';
      serverName: string;
    }
  | {
      mode: 'cloud';
      workerUrl: string;
      token: string;
      serverName: string;
      status: Mt5CloudStatus;
    };

export interface Mt5StreamStartParams {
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

export interface Mt5StreamEventEnvelope {
  type: 'live_quote_update' | 'live_candle_update' | 'stream_status_changed';
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
}

export type Mt5StreamEventListener = (event: Mt5StreamEventEnvelope) => void;

interface ActiveMt5StreamEntry {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  provider: string;
  mode: 'local' | 'cloud';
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

let cachedResolution: { fetchedAtMs: number; key: string; feed: ActiveMt5FeedConfig | null } | null = null;

export function invalidateMt5ChartFeedCache(): void {
  cachedResolution = null;
}

export function isMt5EligibleInstrument(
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
    idUpper.startsWith('MT5:') ||
    idUpper.startsWith('EXNESS:') ||
    idUpper.startsWith('FOREX:') ||
    idUpper.includes(':FOREX:')
  ) {
    return !/(BTCUSD|ETHUSD|SOLUSD)$/.test(symClean);
  }
  return MT5_FOREX_METALS_INDICES_REGEX.test(symClean);
}

export function isMt5NativeTimeframe(timeframe: string): boolean {
  return MT5_NATIVE_CHART_TFS.has(String(timeframe || '').trim());
}

/**
 * Resolves the active MT5 chart data transport (prefers Desktop Local Bridge when EA is online,
 * falls back seamlessly to Cloudflare Worker Cloud Relay when EA is online and signed in).
 */
export async function resolveActiveMt5ChartFeed(opts?: {
  forceRefresh?: boolean;
  fetchFn?: typeof fetch;
}): Promise<ActiveMt5FeedConfig | null> {
  const savedLocalPurpose = getSavedBrokerPurpose('mt5', 'both');
  if (!brokerPurposeAllowsData(savedLocalPurpose) && !opts?.forceRefresh) {
    return null;
  }

  const cs = sharedCloudSyncClient.getState();
  const cacheKey = `${hasDesktopLocalMt5Bridge() ? 'desk' : 'web'}|${(cs.token || '').slice(-10)}|${savedLocalPurpose}`;
  const nowMs = Date.now();
  if (
    !opts?.forceRefresh &&
    cachedResolution &&
    cachedResolution.key === cacheKey &&
    nowMs - cachedResolution.fetchedAtMs < STATUS_CACHE_TTL_MS
  ) {
    return cachedResolution.feed;
  }

  // 1. Desktop Built-In Local MT5 Bridge (sub-second loopback)
  if (hasDesktopLocalMt5Bridge()) {
    const local = await fetchLocalMt5BridgeStatus();
    if (local && local.running && local.eaOnline && brokerPurposeAllowsData(savedLocalPurpose)) {
      const feed: ActiveMt5FeedConfig = {
        mode: 'local',
        serverName: local.account?.server || 'MT5 Local',
      };
      cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed };
      return feed;
    }
  }

  // 2. Cloudflare Worker MT5 Cloud Relay (Desktop, Web PWA & Android Mobile)
  let token = cs.token;
  if (!token && cs.refreshToken) {
    token = await sharedCloudSyncClient.ensureFreshAccessToken();
  }
  if (!token) {
    cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed: null };
    return null;
  }
  const workerUrl = (cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
  if (!workerUrl) {
    cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed: null };
    return null;
  }

  // Zero-network short-circuit & fast-path using Cloud Broker Sync snapshot
  if (!opts?.forceRefresh && !opts?.fetchFn) {
    const cloudSnap = sharedCloudBrokerSyncManager.getSnapshot();
    const mt5Snap = cloudSnap?.mt5;
    if (mt5Snap && !mt5Snap.connected) {
      cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed: null };
      return null;
    }
    if (
      mt5Snap &&
      mt5Snap.connected &&
      mt5Snap.eaOnline &&
      brokerPurposeAllowsData(mt5Snap.connectionPurpose || 'both')
    ) {
      const feed: ActiveMt5FeedConfig = {
        mode: 'cloud',
        workerUrl,
        token,
        serverName: mt5Snap.account?.server || 'MT5 Cloud',
        status: mt5Snap,
      };
      cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed };
      return feed;
    }
  }

  const cloudStatus = await fetchMt5CloudStatus(workerUrl, token, opts?.fetchFn ?? fetch);
  if (
    cloudStatus &&
    cloudStatus.connected &&
    cloudStatus.eaOnline &&
    brokerPurposeAllowsData(cloudStatus.connectionPurpose || 'both')
  ) {
    const feed: ActiveMt5FeedConfig = {
      mode: 'cloud',
      workerUrl,
      token,
      serverName: cloudStatus.account?.server || 'MT5 Cloud',
      status: cloudStatus,
    };
    cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed };
    return feed;
  }

  cachedResolution = { fetchedAtMs: nowMs, key: cacheKey, feed: null };
  return null;
}

export async function tryFetchMt5CandlesForChart(params: {
  instrumentId?: string;
  symbol: string;
  timeframe: Timeframe;
  limit?: number;
  endTimeMs?: number;
  provider?: string;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<{
  candles: CanonicalCandle[];
  source: string;
  mode: 'local' | 'cloud';
  digits: number;
} | null> {
  if (!isMt5EligibleInstrument(params.instrumentId, params.symbol)) {
    return null;
  }
  if (
    isSecondsTimeframe(params.timeframe) ||
    isTickTimeframe(params.timeframe) ||
    !isMt5NativeTimeframe(params.timeframe)
  ) {
    return null;
  }

  const activeFeed = await resolveActiveMt5ChartFeed({ fetchFn: params.fetchFn });
  if (!activeFeed) return null;

  const res =
    activeFeed.mode === 'local'
      ? await fetchLocalMt5Candles({
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: params.limit ?? 500,
          ...(params.endTimeMs ? { endTimeMs: params.endTimeMs } : {}),
        })
      : await fetchMt5CloudCandles(
          activeFeed.workerUrl,
          activeFeed.token,
          {
            symbol: params.symbol,
            timeframe: params.timeframe,
            limit: params.limit ?? 500,
            ...(params.endTimeMs ? { endTimeMs: params.endTimeMs } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
          },
          params.fetchFn ?? fetch,
        );

  if (!res.ok || res.candles.length === 0) return null;

  const identity = (params.instrumentId || `EXNESS:FOREX:${params.symbol.toUpperCase()}`)
    .trim()
    .toUpperCase();
  const provider = params.provider || (identity.startsWith('MT5:') ? 'MT5' : 'EXNESS_API');
  const source = activeFeed.mode === 'local' ? 'mt5_local' : 'mt5_cloud';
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
    mode: activeFeed.mode,
    digits: res.digits ?? 5,
  };
}

function makeStreamKey(instrumentId: string, timeframe: string): string {
  return `${instrumentId.trim().toUpperCase()}::${timeframe.trim()}`;
}

export class Mt5ChartStreamManager {
  private readonly activeStreams = new Map<string, ActiveMt5StreamEntry>();
  private readonly streamEventListeners = new Set<Mt5StreamEventListener>();
  private readonly pendingStartGenerations = new Map<string, number>();
  private startGenSeq = 0;
  private eventSeq = 0;

  public onStreamEvent(listener: Mt5StreamEventListener): () => void {
    this.streamEventListeners.add(listener);
    return () => {
      this.streamEventListeners.delete(listener);
    };
  }

  private emitStreamEvent(
    type: Mt5StreamEventEnvelope['type'],
    payload: Record<string, unknown>,
    timestampMs = Date.now(),
  ): void {
    if (this.streamEventListeners.size === 0) return;
    this.eventSeq += 1;
    const envelope: Mt5StreamEventEnvelope = {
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

  public seedCurrentCandle(
    instrumentId: string,
    timeframe: Timeframe,
    candle: CanonicalCandle | null | undefined,
  ): void {
    if (!candle) return;
    const entry = this.activeStreams.get(makeStreamKey(instrumentId, timeframe));
    if (!entry) return;
    if (!entry.currentCandle || candle.openTimeMs >= entry.currentCandle.openTimeMs) {
      entry.currentCandle = { ...candle };
    }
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

  public async startStream(params: Mt5StreamStartParams): Promise<boolean> {
    if (!isMt5EligibleInstrument(params.instrumentId, params.symbol)) {
      return false;
    }

    const normInst = params.instrumentId.trim().toUpperCase();
    const key = makeStreamKey(normInst, params.timeframe);
    const owner = (params.ownerId || 'default').trim() || 'default';

    this.startGenSeq += 1;
    const myGen = this.startGenSeq;
    this.pendingStartGenerations.set(key, myGen);

    const activeFeed = await resolveActiveMt5ChartFeed({ fetchFn: params.fetchFn });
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

    const defaultPoll =
      activeFeed.mode === 'local' ? LOCAL_POLL_INTERVAL_MS : CLOUD_POLL_INTERVAL_MS;
    const entry: ActiveMt5StreamEntry = {
      key,
      instrumentId: normInst,
      symbol: params.symbol.trim().toUpperCase(),
      timeframe: params.timeframe,
      provider: params.provider || (normInst.startsWith('MT5:') ? 'MT5' : 'EXNESS_API'),
      mode: activeFeed.mode,
      owners: new Set<string>([owner]),
      currentCandle: params.seedCandle ? { ...params.seedCandle } : null,
      basePollMs: Math.max(300, params.pollIntervalMs ?? defaultPoll),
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
      channelName: activeFeed.mode === 'local' ? 'mt5_local' : 'mt5_cloud',
    });
    void this.pollOnce(entry);
    return true;
  }

  private teardownEntry(entry: ActiveMt5StreamEntry): void {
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

    if (timeframe) {
      const key = makeStreamKey(normInst, timeframe);
      this.pendingStartGenerations.delete(key);
      const entry = this.activeStreams.get(key);
      if (!entry) return;
      if (cleanOwner) {
        entry.owners.delete(cleanOwner);
        if (entry.owners.size > 0) return;
      }
      this.teardownEntry(entry);
      return;
    }

    for (const [key, entry] of Array.from(this.activeStreams.entries())) {
      if (entry.instrumentId !== normInst) continue;
      this.pendingStartGenerations.delete(key);
      if (cleanOwner) {
        entry.owners.delete(cleanOwner);
        if (entry.owners.size > 0) continue;
      }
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

  public stopAll(): void {
    this.pendingStartGenerations.clear();
    for (const entry of Array.from(this.activeStreams.values())) {
      this.teardownEntry(entry);
    }
  }

  public notifyOnline(): number {
    let woken = 0;
    for (const entry of this.activeStreams.values()) {
      if (entry.stopped) continue;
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

  public ingestLiveTick(
    instrumentId: string,
    timeframe: Timeframe,
    tick: { price: number; bid?: number | null; ask?: number | null; timestampMs?: number; mode?: 'local' | 'cloud' },
  ): CanonicalCandle | null {
    const normInst = instrumentId.trim().toUpperCase();
    const entry = this.activeStreams.get(makeStreamKey(normInst, timeframe));
    if (!entry || entry.stopped) return null;
    if (!Number.isFinite(tick.price) || tick.price <= 0) return null;

    const tsMs = tick.timestampMs ?? Date.now();
    const sourceTag = (tick.mode || entry.mode) === 'local' ? 'mt5_local' : 'mt5_cloud';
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
          quantity: 1,
          side: 'BUY',
          timestampMs: tsMs,
        },
        { symbol: entry.symbol, instrumentId: normInst },
      );
      const updatedSnapshot = tickEvt?.updatedCandle
        ? { ...tickEvt.updatedCandle, source: sourceTag, ingestedAt: new Date(tsMs).toISOString() }
        : null;
      const completedSnapshot = tickEvt?.completedCandle
        ? {
            ...tickEvt.completedCandle,
            isComplete: true,
            source: sourceTag,
            ingestedAt: new Date(tsMs).toISOString(),
          }
        : undefined;
      if (completedSnapshot) {
        liveMarketBus.publishCandle(normInst, entry.timeframe, completedSnapshot);
      }
      if (updatedSnapshot) {
        entry.currentCandle = { ...updatedSnapshot };
        liveMarketBus.publishCandle(normInst, entry.timeframe, updatedSnapshot);
        entry.onLiveCandle?.(updatedSnapshot, completedSnapshot);
        this.emitStreamEvent(
          'live_candle_update',
          {
            instrumentId: normInst,
            symbol: entry.symbol,
            provider: entry.provider,
            productType: 'FOREX',
            timeframe: entry.timeframe,
            candle: updatedSnapshot,
            completedCandle: completedSnapshot,
            source: sourceTag,
          },
          tsMs,
        );
      }
      return updatedSnapshot;
    }

    let forming: CanonicalCandle;
    let completed: CanonicalCandle | undefined;
    const tfMs = Math.max(1_000, (getNominalTimeframeDurationSec(entry.timeframe) ?? 60) * 1000);
    const schedule = normInst.startsWith('MT5:')
      ? 'FOREX_NY'
      : resolveLocalResampleSchedule(normInst);
    const bucketOpenMs = alignLocalCandleBucketOpenMs(tsMs, entry.timeframe, tfMs, schedule);
    const prev = entry.currentCandle;

    // Guard against stale out-of-order delayed quotes corrupting a newer forming candle
    if (prev && bucketOpenMs < prev.openTimeMs) {
      return prev;
    }

    if (prev && prev.openTimeMs === bucketOpenMs) {
      forming = {
        ...prev,
        high: Math.max(prev.high, tick.price),
        low: Math.min(prev.low, tick.price),
        close: tick.price,
        volume: prev.volume + 1,
        isComplete: false,
        source: sourceTag,
        ingestedAt: new Date(tsMs).toISOString(),
      };
    } else {
      if (prev && prev.openTimeMs < bucketOpenMs) {
        completed = {
          ...prev,
          isComplete: true,
          source: sourceTag,
          ingestedAt: new Date(tsMs).toISOString(),
        };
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
        volume: 1,
        isComplete: false,
        source: sourceTag,
        ingestedAt: new Date(tsMs).toISOString(),
      };
    }
    entry.currentCandle = { ...forming };

    if (completed) {
      liveMarketBus.publishCandle(normInst, entry.timeframe, completed);
    }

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

  private scheduleNextPoll(entry: ActiveMt5StreamEntry, delayMs: number): void {
    if (entry.stopped) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.pollOnce(entry);
    }, delayMs);
  }

  private async pollOnce(entry: ActiveMt5StreamEntry): Promise<void> {
    if (entry.stopped || entry.inFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.scheduleNextPoll(entry, Math.max(4_000, entry.basePollMs * 3));
      return;
    }

    if (isForexMarketClosedAt(Date.now(), entry.currentCandle?.openTimeMs ?? 0, entry.instrumentId)) {
      this.scheduleNextPoll(entry, WEEKEND_SLEEP_INTERVAL_MS);
      return;
    }

    entry.inFlight = true;
    try {
      const activeFeed = await resolveActiveMt5ChartFeed({ fetchFn: entry.fetchFn });
      if (entry.stopped) return;
      if (!activeFeed) {
        this.teardownEntry(entry);
        return;
      }
      entry.mode = activeFeed.mode;

      if (activeFeed.mode === 'local') {
        const res = await fetchLocalMt5Quote(entry.symbol);
        if (entry.stopped) return;
        if (res.ok && res.quote && res.quote.mid > 0) {
          entry.consecutiveErrors = 0;
          this.ingestLiveTick(entry.instrumentId, entry.timeframe, {
            price: res.quote.mid,
            bid: res.quote.bid,
            ask: res.quote.ask,
            timestampMs: res.quote.timeMs || Date.now(),
            mode: 'local',
          });
          this.scheduleNextPoll(entry, entry.basePollMs);
          return;
        }
      } else {
        let res = await fetchMt5CloudQuote(
          activeFeed.workerUrl,
          activeFeed.token,
          entry.symbol,
          entry.fetchFn,
        );
        if (entry.stopped) return;
        // On 401 Unauthorized, refresh Cloud Sync JWT once before tearing down stream
        if (!res.ok && res.status === 401) {
          const refreshed = await resolveActiveMt5ChartFeed({
            forceRefresh: true,
            fetchFn: entry.fetchFn,
          });
          if (entry.stopped) return;
          if (refreshed && refreshed.mode === 'cloud') {
            res = await fetchMt5CloudQuote(
              refreshed.workerUrl,
              refreshed.token,
              entry.symbol,
              entry.fetchFn,
            );
            if (entry.stopped) return;
          }
        }
        if (res.ok && res.quote && res.quote.price > 0) {
          entry.consecutiveErrors = 0;
          this.ingestLiveTick(entry.instrumentId, entry.timeframe, {
            price: res.quote.price,
            bid: res.quote.bid,
            ask: res.quote.ask,
            timestampMs: res.quote.updatedAtMs || Date.now(),
            mode: 'cloud',
          });
          this.scheduleNextPoll(entry, entry.basePollMs);
          return;
        }
        if (res.status === 401 || res.status === 404) {
          invalidateMt5ChartFeedCache();
          this.teardownEntry(entry);
          return;
        }
      }

      entry.consecutiveErrors += 1;
      const backoff = Math.min(
        MAX_BACKOFF_INTERVAL_MS,
        entry.basePollMs * Math.pow(1.6, Math.min(5, entry.consecutiveErrors)),
      );
      this.scheduleNextPoll(entry, Math.round(backoff));
    } catch {
      if (!entry.stopped) {
        entry.consecutiveErrors += 1;
        const backoff = Math.min(
          MAX_BACKOFF_INTERVAL_MS,
          entry.basePollMs * Math.pow(1.6, Math.min(5, entry.consecutiveErrors)),
        );
        this.scheduleNextPoll(entry, Math.round(backoff));
      }
    } finally {
      entry.inFlight = false;
    }
  }
}

export const sharedMt5ChartStream = new Mt5ChartStreamManager();
