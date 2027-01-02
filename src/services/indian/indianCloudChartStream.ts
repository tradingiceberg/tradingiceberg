/**
 * Personal Indian Broker Cloud Chart Candle & Live Quote Stream Engine
 *
 * Bridges ANY user's Cloud-synced personal Indian broker (Zerodha, Dhan, Upstox, Angel One,
 * FYERS, Motilal Oswal, Groww, Samco, 5paisa, Sahi — connected on Desktop, Web, or Android Mobile
 * in `Data Feed` or `Both` mode) directly into Insiderview Desktop's chart engine (`backend-client.ts`,
 * `liveMarketBus`, `useRealtimeChartStream`, `SecondaryChartSlot`).
 *
 * Zero cross-user sharing: every request carries the signed-in user's own JWT Bearer token and hits
 * `/api/market/candles` & `/api/market/quote`, which decrypt ONLY that user's primary Indian broker vault.
 */

import type { CanonicalCandle, InstrumentTickerSnapshot, Timeframe } from '../../types/market';
import {
  getNominalTimeframeDurationSec,
  isSecondsTimeframe,
  isTickTimeframe,
  parseTimeframeInput,
} from '../../utils/timeframe';
import {
  alignLocalCandleBucketOpenMs,
  resampleCanonicalCandlesLocally,
  resolveLocalResampleSchedule,
} from '../../utils/local-candle-resampler';
import { tickAggregator } from '../../chart-engine/tick-aggregator';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../cloudSyncClient';
import { liveMarketBus } from '../live-market-bus';
import {
  registerCloudBrokerStreamResetHook,
  sharedCloudBrokerSyncManager,
} from '../trading/cloudBrokerSyncManager';
import { brokerPurposeAllowsData, getSavedBrokerPurpose } from '../trading/brokerConnectionPurpose';
import { sharedBrokerRequestQueue } from '../brokerRequestQueue';

const INDIAN_CLOUD_NATIVE_TFS = new Set<string>([
  '1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m',
  '1h', '2h', '4h', '6h', '8h', '12h',
  '1D', '1W', '1M', '3M', '6M', '12M',
]);

function resolveIndianCloudBaseTf(timeframe: Timeframe): { baseTf: Timeframe; ratio: number; needsResample: boolean } | null {
  const tf = String(timeframe || '').trim();
  if (!tf || isSecondsTimeframe(tf) || isTickTimeframe(tf)) return null;
  if (INDIAN_CLOUD_NATIVE_TFS.has(tf)) {
    return { baseTf: tf as Timeframe, ratio: 1, needsResample: false };
  }
  const parsed = parseTimeframeInput(tf);
  if (!parsed || parsed.unit === 'T' || parsed.unit === 's') return null;
  const { count, unit } = parsed;
  if (unit === 'm') {
    for (const [div, base] of [[30, '30m'], [15, '15m'], [10, '10m'], [5, '5m'], [3, '3m'], [1, '1m']] as const) {
      if (count % div === 0) return { baseTf: base, ratio: count / div, needsResample: true };
    }
    return { baseTf: '1m', ratio: count, needsResample: true };
  }
  if (unit === 'h') {
    if (count % 4 === 0) return { baseTf: '4h', ratio: count / 4, needsResample: true };
    if (count % 2 === 0) return { baseTf: '2h', ratio: count / 2, needsResample: true };
    return { baseTf: '1h', ratio: count, needsResample: true };
  }
  if (unit === 'D') return { baseTf: '1D', ratio: count, needsResample: count > 1 };
  if (unit === 'W') return { baseTf: '1W', ratio: count, needsResample: count > 1 };
  if (unit === 'M') return { baseTf: '1M', ratio: count, needsResample: count > 1 };
  return null;
}

const DEFAULT_POLL_MS = 1_800;
const MAX_BACKOFF_MS = 12_000;
const CLOSED_MARKET_SLEEP_MS = 60_000;
const LOCAL_FYERS_CACHE_TTL_MS = 15_000;

let localFyersCheckCache: { connected: boolean; checkedAtMs: number } | null = null;

export function invalidateLocalDesktopFyersCache(): void {
  localFyersCheckCache = null;
}

/**
 * Checks whether the Electron Desktop app already has a direct local DPAPI FYERS session.
 * When local FYERS is active, Desktop should use its direct low-latency local Electron bridge
 * instead of routing through the Cloudflare Worker HTTP relay.
 */
async function hasLocalDesktopFyersConnected(forceRefresh = false): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const listFn = window.insiderview?.tradingBroker?.listAccounts;
  if (typeof listFn !== 'function') return false;
  const nowMs = Date.now();
  if (
    !forceRefresh &&
    localFyersCheckCache &&
    nowMs - localFyersCheckCache.checkedAtMs < LOCAL_FYERS_CACHE_TTL_MS
  ) {
    return localFyersCheckCache.connected;
  }
  try {
    const accounts = await listFn();
    const connected = Boolean(accounts?.FYERS?.connected);
    localFyersCheckCache = { connected, checkedAtMs: Date.now() };
    return connected;
  } catch {
    return false;
  }
}

/**
 * Returns true when Indian market hours (IST = UTC+5:30) are closed for the given symbol:
 *  - Weekends (Saturday & Sunday IST) are always closed.
 *  - MCX commodities: Mon–Fri 09:00–23:55 IST.
 *  - NSE / BSE equities, indices & F&O: Mon–Fri 09:00–15:35 IST (includes pre-open & closing buffer).
 */
export function isIndianMarketClosedAt(utcMs: number, symbolOrInstrumentId = ''): boolean {
  const istMs = utcMs + 330 * 60_000; // IST = UTC+05:30 (no DST)
  const d = new Date(istMs);
  const day = d.getUTCDay(); // 0 = Sun, 6 = Sat
  if (day === 0 || day === 6) return true;
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  const upper = symbolOrInstrumentId.trim().toUpperCase();
  const isMcx =
    upper.startsWith('MCX:') ||
    upper.includes(':MCX:') ||
    /^(CRUDEOIL|GOLD|GOLDM|SILVER|SILVERM|NATURALGAS|COPPER|ZINC|ALUMINIUM|LEAD)\b/.test(
      upper.replace(/^[A-Z_]+:/, ''),
    );
  const openMins = 9 * 60; // 09:00 IST
  const closeMins = isMcx ? 23 * 60 + 55 : 15 * 60 + 35;
  return mins < openMins || mins > closeMins;
}

export interface ActiveIndianCloudFeedConfig {
  workerUrl: string;
  token: string;
  brokerId: string;
}

export interface IndianCloudStreamEventEnvelope {
  type: 'live_quote_update' | 'live_candle_update' | 'stream_status_changed';
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
}

export type IndianCloudStreamEventListener = (event: IndianCloudStreamEventEnvelope) => void;

interface ActiveIndianStreamEntry {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  provider: string;
  brokerId: string;
  owners: Set<string>;
  currentCandle: CanonicalCandle | null;
  basePollMs: number;
  consecutiveErrors: number;
  hasPolledOnce: boolean;
  inFlight: boolean;
  stopped: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  fetchFn: typeof fetch;
  onLiveCandle?: (candle: CanonicalCandle, completed?: CanonicalCandle) => void;
  onLiveQuote?: (snapshot: InstrumentTickerSnapshot) => void;
  visibilityHandler?: () => void;
}

export function isIndianCloudEligibleInstrument(
  instrumentId?: string | null,
  symbol?: string | null,
): boolean {
  const idUpper = String(instrumentId || '').trim().toUpperCase();
  const symUpper = String(symbol || '').trim().toUpperCase();
  if (
    idUpper.startsWith('BINANCE') ||
    idUpper.startsWith('COINDCX') ||
    idUpper.startsWith('EXNESS') ||
    idUpper.startsWith('CTRADER') ||
    idUpper.startsWith('MT5') ||
    idUpper.startsWith('FOREX') ||
    idUpper.startsWith('DERIBIT')
  ) {
    return false;
  }
  if (
    idUpper.startsWith('FYERS:') ||
    idUpper.startsWith('NSE:') ||
    idUpper.startsWith('BSE:') ||
    idUpper.startsWith('MCX:') ||
    idUpper.includes(':NSE:') ||
    idUpper.includes(':NFO:')
  ) {
    return true;
  }
  return /^(NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX|BANKEX|INDIAVIX|RELIANCE|TCS|INFY|HDFCBANK|ICICIBANK|SBIN|ITC|LT|BHARTIARTL|BAJFINANCE|BAJAJFINSV|MARUTI|TATAMOTORS|TATASTEEL|TATACONSUM|SUNPHARMA|AXISBANK|KOTAKBANK|HINDUNILVR|ASIANPAINT|TITAN|ULTRACEMCO|WIPRO|HCLTECH|TECHM|ONGC|NTPC|POWERGRID|COALINDIA|ADANIENT|ADANIPORTS|JSWSTEEL|M&M|NESTLEIND|DRREDDY|CIPLA|DIVISLAB|APOLLOHOSP|GRASIM|EICHERMOT|HEROMOTOCO|INDUSINDBK|SBILIFE|HDFCLIFE|BRITANNIA|BPCL|BEL|TRENT|SHRIRAMFIN|BAJAJ-AUTO)\b/.test(
    symUpper.replace(/^[A-Z]+:/, '').replace(/\.(NS|BO)$/, ''),
  );
}

export async function resolveActiveIndianCloudFeed(opts?: {
  forceRefresh?: boolean;
  fetchFn?: typeof fetch;
}): Promise<ActiveIndianCloudFeedConfig | null> {
  const cs = sharedCloudSyncClient.getState();
  let token = (cs.token || '').trim();
  if (cs.refreshToken) {
    const fresh = await sharedCloudSyncClient.ensureFreshAccessToken();
    if (fresh) token = fresh.trim();
  }
  if (!token) return null;

  const workerUrl = (cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
  if (!workerUrl) return null;

  const syncState = await sharedCloudBrokerSyncManager.refresh({
    force: Boolean(opts?.forceRefresh),
    workerUrl,
    authToken: token,
    fetchFn: opts?.fetchFn,
  });
  const brokerId = syncState?.activeDataBrokers?.indian ?? null;
  if (!brokerId) return null;

  const localPurpose = syncState?.purposes?.[brokerId] ?? getSavedBrokerPurpose(brokerId, 'both');
  if (!brokerPurposeAllowsData(localPurpose)) return null;

  if (brokerId === 'fyers' && (await hasLocalDesktopFyersConnected(Boolean(opts?.forceRefresh)))) {
    // Desktop Electron already holds a direct local DPAPI FYERS bridge — skip redundant Cloud HTTP hop
    return null;
  }

  return { workerUrl, token, brokerId };
}

export async function tryFetchPersonalIndianCandlesForChart(params: {
  instrumentId?: string;
  symbol: string;
  timeframe: Timeframe;
  limit?: number;
  endTimeMs?: number;
  priority?: 'high' | 'normal' | 'low';
  laneKey?: string;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<{ candles: CanonicalCandle[]; brokerId: string; source: string; hasMoreBefore?: boolean; error?: string } | null> {
  if (!isIndianCloudEligibleInstrument(params.instrumentId, params.symbol)) {
    return null;
  }
  const tfPlan = resolveIndianCloudBaseTf(params.timeframe);
  if (!tfPlan) {
    return null;
  }

  const active = await resolveActiveIndianCloudFeed({ fetchFn: params.fetchFn });
  if (!active) return null;

  const requestedLimit = Math.max(20, Math.min(1000, params.limit ?? 350));
  const fetchLimit = tfPlan.needsResample
    ? Math.min(1000, Math.max(60, Math.ceil(requestedLimit * tfPlan.ratio) + tfPlan.ratio))
    : requestedLimit;

  const doFetch = params.fetchFn ?? fetch;
  const qs = new URLSearchParams({
    provider: 'FYERS',
    symbol: params.symbol.trim().toUpperCase(),
    timeframe: tfPlan.baseTf,
    limit: String(fetchLimit),
  });
  if (typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0) {
    qs.set('endTimeMs', String(Math.floor(params.endTimeMs)));
  }

  const reqStartedIso = new Date().toISOString();
  const runRequest = (bearer: string, signalOverride?: AbortSignal) =>
    doFetch(`${active.workerUrl}/api/market/candles?${qs.toString()}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${bearer}`,
        Accept: 'application/json',
      },
      ...(signalOverride ?? params.signal ? { signal: signalOverride ?? params.signal } : {}),
    });

  const executeIndianFetch = async (signalOverride?: AbortSignal) => {
    let res = await runRequest(active.token, signalOverride);
    let errJsonOn401: { code?: string; error?: string } | null = null;
    if (res.status === 401 && !params.fetchFn && !(signalOverride ?? params.signal)?.aborted) {
      errJsonOn401 = (await res.clone().json().catch(() => null)) as { code?: string; error?: string } | null;
      // Only refresh TradingIceberg session JWT if the 401 is NOT a broker daily token expiry (`AUTH_EXPIRED`)
      if (errJsonOn401?.code !== 'AUTH_EXPIRED' && sharedCloudSyncClient.getState().refreshToken) {
        const freshTok = await sharedCloudSyncClient.refreshSession().catch(() => null);
        if (freshTok && freshTok !== active.token) {
          res = await runRequest(freshTok, signalOverride);
          errJsonOn401 = null;
        }
      }
    }
    return { res, errJsonOn401 };
  };

  try {
    const dedupeKey = `INDIAN::${active.brokerId}::${params.symbol.trim().toUpperCase()}::${tfPlan.baseTf}::${params.endTimeMs ? Math.floor(params.endTimeMs) : 'latest'}::${fetchLimit}`;
    const { res, errJsonOn401 } = params.fetchFn
      ? await executeIndianFetch(params.signal)
      : await sharedBrokerRequestQueue.enqueue<{
          res: Response;
          errJsonOn401: { code?: string; error?: string } | null;
        }>({
          broker: 'INDIAN',
          dedupeKey,
          priority: params.priority ?? 'high',
          laneKey: params.laneKey,
          signal: params.signal,
          inspectResult: (r) => {
            if (r.res.status === 429) {
              const ra = Number(r.res.headers.get('Retry-After') || 0);
              return {
                isRateLimited: true,
                retryAfterSec: Number.isFinite(ra) && ra > 0 ? ra : 3,
                reason: 'Indian broker API rate limit active',
              };
            }
          },
          execute: (queuedSignal) => executeIndianFetch(queuedSignal),
        });
    const defaultSource = `cloud_broker_${active.brokerId}`;
    if (!res.ok) {
      const errJson =
        errJsonOn401 ??
        ((await res.json().catch(() => null)) as { code?: string; error?: string } | null);
      if (
        errJson?.error &&
        errJson.code !== 'BYO_BROKER_REQUIRED' &&
        errJson.code !== 'BYO_RETIRED' &&
        res.status !== 403
      ) {
        return { candles: [], brokerId: active.brokerId, source: defaultSource, hasMoreBefore: false, error: errJson.error };
      }
      return null;
    }
    const json = (await res.json().catch(() => null)) as {
      ok?: boolean;
      source?: string;
      hasMoreBefore?: boolean;
      candles?: Array<{
        openTimeMs: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume?: number;
        isComplete?: boolean;
      }>;
    } | null;
    if (!json?.ok || !Array.isArray(json.candles)) return null;

    const actualBrokerId =
      typeof json.source === 'string' && json.source.startsWith('personal_broker:')
        ? json.source.slice('personal_broker:'.length).trim().toLowerCase() || active.brokerId
        : active.brokerId;
    const source = `cloud_broker_${actualBrokerId}`;

    if (json.candles.length === 0) {
      if (json.hasMoreBefore === false) {
        return { candles: [], brokerId: actualBrokerId, source, hasMoreBefore: false };
      }
      return null;
    }

    const identity = (params.instrumentId || `FYERS:NSE:${params.symbol.trim().toUpperCase()}`)
      .trim()
      .toUpperCase();
    const baseCandles: CanonicalCandle[] = json.candles
      .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
      .map((c, idx, arr) => ({
        instrumentId: identity,
        symbol: params.symbol.trim().toUpperCase(),
        provider: 'FYERS',
        productType: 'SPOT',
        timeframe: tfPlan.baseTf,
        openTimeMs: c.openTimeMs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: Number.isFinite(Number(c.volume)) ? Number(c.volume) : 0,
        isComplete: c.isComplete ?? idx < arr.length - 1,
        source,
        ingestedAt: reqStartedIso,
      }));
    if (baseCandles.length === 0) return null;

    let candles = baseCandles;
    if (tfPlan.needsResample) {
      const resampled = resampleCanonicalCandlesLocally(
        baseCandles,
        params.timeframe,
        identity,
        Date.now(),
        { dropIncompleteLeading: json.hasMoreBefore !== false },
      );
      const filtered =
        typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0
          ? resampled.filter((c) => c.openTimeMs <= params.endTimeMs!)
          : resampled;
      candles = filtered.length > requestedLimit ? filtered.slice(-requestedLimit) : filtered;
    }
    if (candles.length === 0) return null;
    return {
      candles,
      brokerId: actualBrokerId,
      source,
      ...(typeof json.hasMoreBefore === 'boolean' ? { hasMoreBefore: json.hasMoreBefore } : {}),
    };
  } catch (err) {
    if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
    return null;
  }
}

function makeKey(instrumentId: string, timeframe: string): string {
  return `${instrumentId.trim().toUpperCase()}::${timeframe.trim()}`;
}

export class IndianCloudChartStreamManager {
  private readonly activeStreams = new Map<string, ActiveIndianStreamEntry>();
  private readonly listeners = new Set<IndianCloudStreamEventListener>();
  private readonly pendingStartGenerations = new Map<string, number>();
  private startGenSeq = 0;
  private eventSeq = 0;

  public onStreamEvent(listener: IndianCloudStreamEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(
    type: IndianCloudStreamEventEnvelope['type'],
    payload: Record<string, unknown>,
    timestampMs = Date.now(),
  ): void {
    if (this.listeners.size === 0) return;
    this.eventSeq += 1;
    const envelope: IndianCloudStreamEventEnvelope = {
      type,
      seq: this.eventSeq,
      timestampMs,
      payload,
    };
    for (const cb of this.listeners) {
      try {
        cb(envelope);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  public isStreaming(instrumentId: string, timeframe?: string): boolean {
    const norm = instrumentId.trim().toUpperCase();
    if (timeframe) return this.activeStreams.has(makeKey(norm, timeframe));
    for (const e of this.activeStreams.values()) {
      if (e.instrumentId === norm) return true;
    }
    return false;
  }

  public hasStreamsForBroker(brokerId: string): boolean {
    const target = brokerId.trim().toLowerCase();
    for (const e of this.activeStreams.values()) {
      if (e.brokerId.toLowerCase() === target) return true;
    }
    return false;
  }

  public async startStream(params: {
    instrumentId: string;
    symbol: string;
    timeframe: Timeframe;
    ownerId?: string;
    seedCandle?: CanonicalCandle | null;
    pollIntervalMs?: number;
    fetchFn?: typeof fetch;
    onLiveCandle?: (candle: CanonicalCandle, completed?: CanonicalCandle) => void;
    onLiveQuote?: (snapshot: InstrumentTickerSnapshot) => void;
  }): Promise<boolean> {
    if (!isIndianCloudEligibleInstrument(params.instrumentId, params.symbol)) {
      return false;
    }
    const normInst = params.instrumentId.trim().toUpperCase();
    const key = makeKey(normInst, params.timeframe);
    const owner = (params.ownerId || 'default').trim() || 'default';

    this.startGenSeq += 1;
    const myGen = this.startGenSeq;
    this.pendingStartGenerations.set(key, myGen);

    const active = await resolveActiveIndianCloudFeed({ fetchFn: params.fetchFn });
    if (this.pendingStartGenerations.get(key) !== myGen || !active) {
      return false;
    }

    if (this.activeStreams.has(key)) {
      const existing = this.activeStreams.get(key)!;
      existing.owners.add(owner);
      if (params.seedCandle && !existing.currentCandle) {
        existing.currentCandle = { ...params.seedCandle };
      }
      return true;
    }

    const entry: ActiveIndianStreamEntry = {
      key,
      instrumentId: normInst,
      symbol: params.symbol.trim().toUpperCase(),
      timeframe: params.timeframe,
      provider: 'FYERS',
      brokerId: active.brokerId,
      owners: new Set<string>([owner]),
      currentCandle: params.seedCandle ? { ...params.seedCandle } : null,
      basePollMs: Math.max(800, params.pollIntervalMs ?? DEFAULT_POLL_MS),
      consecutiveErrors: 0,
      hasPolledOnce: false,
      inFlight: false,
      stopped: false,
      timer: null,
      fetchFn: params.fetchFn ?? fetch,
      onLiveCandle: params.onLiveCandle,
      onLiveQuote: params.onLiveQuote,
    };

    if (typeof document !== 'undefined') {
      const onVis = () => {
        if (entry.stopped) return;
        if (document.visibilityState === 'visible') {
          if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
          }
          void this.pollOnce(entry);
        }
      };
      entry.visibilityHandler = onVis;
      document.addEventListener('visibilitychange', onVis);
    }

    this.activeStreams.set(key, entry);
    this.emit('stream_status_changed', {
      instrumentId: normInst,
      symbol: entry.symbol,
      provider: entry.provider,
      state: 'CONNECTED',
      channelName: `cloud_broker_${active.brokerId}`,
    });
    void this.pollOnce(entry);
    return true;
  }

  private teardown(entry: ActiveIndianStreamEntry): void {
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
    const norm = instrumentId.trim().toUpperCase();
    const cleanOwner = ownerId?.trim();
    if (timeframe) {
      const key = makeKey(norm, timeframe);
      this.pendingStartGenerations.delete(key);
      const entry = this.activeStreams.get(key);
      if (!entry) return;
      if (cleanOwner) {
        entry.owners.delete(cleanOwner);
        if (entry.owners.size > 0) return;
      }
      this.teardown(entry);
      return;
    }
    for (const [key, entry] of Array.from(this.activeStreams.entries())) {
      if (entry.instrumentId !== norm) continue;
      this.pendingStartGenerations.delete(key);
      if (cleanOwner) {
        entry.owners.delete(cleanOwner);
        if (entry.owners.size > 0) continue;
      }
      this.teardown(entry);
    }
  }

  public releaseOwner(ownerId: string, instrumentId?: string, timeframe?: string): string[] {
    const cleanOwner = ownerId.trim();
    if (!cleanOwner) return [];
    const norm = instrumentId?.trim().toUpperCase();
    const released: string[] = [];
    for (const [key, entry] of Array.from(this.activeStreams.entries())) {
      if (norm && entry.instrumentId !== norm) continue;
      if (timeframe && entry.timeframe !== timeframe) continue;
      if (!entry.owners.has(cleanOwner)) continue;
      entry.owners.delete(cleanOwner);
      if (entry.owners.size === 0) {
        this.pendingStartGenerations.delete(key);
        this.teardown(entry);
        released.push(key);
      }
    }
    return released;
  }

  public stopAll(): void {
    this.pendingStartGenerations.clear();
    for (const entry of Array.from(this.activeStreams.values())) {
      this.teardown(entry);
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
    tick: { price: number; changeAbs?: number; changePercent?: number; timestampMs?: number },
  ): CanonicalCandle | null {
    const norm = instrumentId.trim().toUpperCase();
    const entry = this.activeStreams.get(makeKey(norm, timeframe));
    if (!entry || entry.stopped || !Number.isFinite(tick.price) || tick.price <= 0) return null;

    const tsMs = tick.timestampMs ?? Date.now();
    const sourceTag = `cloud_broker_${entry.brokerId}_live`;
    const prevBus = liveMarketBus.getLatestQuote(norm);
    const quoteSnapshot: InstrumentTickerSnapshot = {
      instrumentId: norm,
      lastPrice: tick.price,
      changeAbs: tick.changeAbs ?? prevBus?.changeAbs ?? 0,
      changePercent: tick.changePercent ?? prevBus?.changePercent ?? 0,
      volume: entry.currentCandle?.volume ?? prevBus?.volume ?? 0,
      isPartial: false,
      updatedAtMs: tsMs,
    };

    const directTickMode = isTickTimeframe(entry.timeframe);
    liveMarketBus.publishQuote(quoteSnapshot);
    entry.onLiveQuote?.(quoteSnapshot);
    this.emit(
      'live_quote_update',
      {
        instrumentId: norm,
        symbol: entry.symbol,
        provider: entry.provider,
        price: tick.price,
        lastPrice: tick.price,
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
        norm,
        entry.timeframe,
        { price: tick.price, quantity: 1, side: 'BUY', timestampMs: tsMs },
        { symbol: entry.symbol, instrumentId: norm },
      );
      const updated = tickEvt?.updatedCandle
        ? { ...tickEvt.updatedCandle, source: sourceTag, ingestedAt: new Date(tsMs).toISOString() }
        : null;
      const completed = tickEvt?.completedCandle
        ? { ...tickEvt.completedCandle, isComplete: true, source: sourceTag, ingestedAt: new Date(tsMs).toISOString() }
        : undefined;
      if (completed) liveMarketBus.publishCandle(norm, entry.timeframe, completed);
      if (updated) {
        entry.currentCandle = { ...updated };
        liveMarketBus.publishCandle(norm, entry.timeframe, updated);
        entry.onLiveCandle?.(updated, completed);
        this.emit(
          'live_candle_update',
          {
            instrumentId: norm,
            symbol: entry.symbol,
            provider: entry.provider,
            timeframe: entry.timeframe,
            candle: updated,
            completedCandle: completed,
            source: sourceTag,
          },
          tsMs,
        );
      }
      return updated;
    }

    const tfMs = Math.max(1_000, (getNominalTimeframeDurationSec(entry.timeframe) ?? 60) * 1000);
    const schedule = resolveLocalResampleSchedule(norm);
    const bucketOpenMs = alignLocalCandleBucketOpenMs(tsMs, entry.timeframe, tfMs, schedule);
    const prev = entry.currentCandle;
    if (prev && bucketOpenMs < prev.openTimeMs) return prev;

    let forming: CanonicalCandle;
    let completed: CanonicalCandle | undefined;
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
        completed = { ...prev, isComplete: true, source: sourceTag, ingestedAt: new Date(tsMs).toISOString() };
      }
      forming = {
        instrumentId: norm,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: 'SPOT',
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
    if (completed) liveMarketBus.publishCandle(norm, entry.timeframe, completed);
    liveMarketBus.publishCandle(norm, entry.timeframe, forming);
    entry.onLiveCandle?.(forming, completed);
    this.emit(
      'live_candle_update',
      {
        instrumentId: norm,
        symbol: entry.symbol,
        provider: entry.provider,
        timeframe: entry.timeframe,
        candle: forming,
        completedCandle: completed,
        source: sourceTag,
      },
      tsMs,
    );
    return forming;
  }

  private schedule(entry: ActiveIndianStreamEntry, delayMs: number): void {
    if (entry.stopped) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.pollOnce(entry);
    }, delayMs);
  }

  private async pollOnce(entry: ActiveIndianStreamEntry): Promise<void> {
    if (entry.stopped || entry.inFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.schedule(entry, Math.max(6_000, entry.basePollMs * 3));
      return;
    }
    if (entry.hasPolledOnce && isIndianMarketClosedAt(Date.now(), entry.instrumentId || entry.symbol)) {
      this.schedule(entry, CLOSED_MARKET_SLEEP_MS);
      return;
    }

    entry.hasPolledOnce = true;
    entry.inFlight = true;
    try {
      const active = await resolveActiveIndianCloudFeed({ fetchFn: entry.fetchFn });
      if (entry.stopped) return;
      if (!active) {
        this.teardown(entry);
        return;
      }
      entry.brokerId = active.brokerId;
      const url = `${active.workerUrl}/api/market/quote?provider=FYERS&symbol=${encodeURIComponent(entry.symbol)}&live=1`;
      let res = await entry.fetchFn(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${active.token}`, Accept: 'application/json' },
      });
      if (entry.stopped) return;
      if (res.status === 401) {
        const errJson = (await res.clone().json().catch(() => null)) as { code?: string; error?: string } | null;
        if (errJson?.code === 'AUTH_EXPIRED') {
          entry.consecutiveErrors += 1;
          this.schedule(entry, MAX_BACKOFF_MS);
          return;
        }
        const refreshed = await resolveActiveIndianCloudFeed({ forceRefresh: true, fetchFn: entry.fetchFn });
        if (entry.stopped || !refreshed) {
          this.teardown(entry);
          return;
        }
        res = await entry.fetchFn(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${refreshed.token}`, Accept: 'application/json' },
        });
        if (entry.stopped) return;
      }
      if (res.ok) {
        const q = (await res.json().catch(() => null)) as {
          ok?: boolean;
          price?: number;
          changeAbs?: number;
          changePercent?: number;
          updatedAtMs?: number;
        } | null;
        if (q?.ok && typeof q.price === 'number' && Number.isFinite(q.price) && q.price > 0) {
          entry.consecutiveErrors = 0;
          this.ingestLiveTick(entry.instrumentId, entry.timeframe, {
            price: q.price,
            changeAbs: q.changeAbs,
            changePercent: q.changePercent,
            timestampMs: q.updatedAtMs || Date.now(),
          });
          const nextDelay = isIndianMarketClosedAt(Date.now(), entry.instrumentId || entry.symbol)
            ? CLOSED_MARKET_SLEEP_MS
            : entry.basePollMs;
          this.schedule(entry, nextDelay);
          return;
        }
      }
      entry.consecutiveErrors += 1;
      const backoff = Math.min(
        MAX_BACKOFF_MS,
        entry.basePollMs * Math.pow(1.6, Math.min(4, entry.consecutiveErrors)),
      );
      this.schedule(entry, Math.round(backoff));
    } catch {
      if (!entry.stopped) {
        entry.consecutiveErrors += 1;
        this.schedule(entry, Math.min(MAX_BACKOFF_MS, entry.basePollMs * 2));
      }
    } finally {
      entry.inFlight = false;
    }
  }
}

export const sharedIndianCloudChartStream = new IndianCloudChartStreamManager();

registerCloudBrokerStreamResetHook((reason, brokerId) => {
  invalidateLocalDesktopFyersCache();
  if (reason === 'clear') {
    sharedIndianCloudChartStream.stopAll();
    return;
  }
  if (!brokerId || sharedIndianCloudChartStream.hasStreamsForBroker(brokerId)) {
    sharedIndianCloudChartStream.stopAll();
  }
});
