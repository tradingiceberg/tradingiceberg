/**
 * Local Tick-by-Tick & L2 Order Book Session Recorder (`tradingiceberg_tick_recorder_v1`).
 *
 * Captures real-time live trades and throttled L2 depth snapshots straight from the
 * user's active BYO broker or Practice stream into browser IndexedDB (Desktop & Web),
 * with automatic in-memory fallback in test/Node runtimes.
 *
 * Capabilities:
 *  - Deduplicated tick capture (`ts, price, qty, side`)
 *  - Throttled L2 depth capture (top 10 bids/asks + spoof/iceberg counts every >=250ms)
 *  - Persistent session archive (`listSessions`, `getSession`, `deleteSession`)
 *  - 1-click CSV & JSON export for Python Script Studio backtesting
 *  - Pure `reconstructTickExactFootprintBars()` for exact Bid×Ask cluster reconstruction
 */

import type { LiquidityRadarFrame } from '../chart-engine/liquidity-radar';
import type {
  FootprintCandle,
  OrderBookSnapshotView,
  TimeSalesTradeRecord,
  Timeframe,
} from '../types/market';

type FootprintLevelEntry = FootprintCandle['levels'][number];

export interface RecordedTickEntry {
  ts: number;
  price: number;
  qty: number;
  side: 'BUY' | 'SELL' | 'UNKNOWN';
  id?: string;
}

export interface RecordedL2SnapshotEntry {
  ts: number;
  bestBid: number | null;
  bestAsk: number | null;
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
  spoofCount: number;
  icebergCount: number;
}

export interface LocalTickSessionSummary {
  id: string;
  instrumentId: string;
  symbol: string;
  provider: string;
  startedAtMs: number;
  endedAtMs: number;
  tickCount: number;
  l2SnapshotCount: number;
  firstPrice: number | null;
  lastPrice: number | null;
}

export interface LocalTickSession extends LocalTickSessionSummary {
  ticks: RecordedTickEntry[];
  l2Snapshots: RecordedL2SnapshotEntry[];
}

export interface TickRecorderLiveStatus {
  isRecording: boolean;
  sessionId: string | null;
  instrumentId: string | null;
  symbol: string | null;
  startedAtMs: number | null;
  tickCount: number;
  l2SnapshotCount: number;
  savedSessionCount: number;
}

const IDB_NAME = 'tradingiceberg_tick_recorder_v1';
const IDB_STORE = 'sessions';
const IDB_VERSION = 1;
const MAX_TICKS_PER_SESSION = 60_000;
const MAX_L2_SNAPSHOTS_PER_SESSION = 8_000;
const MIN_L2_INTERVAL_MS = 250;
const MAX_SAVED_SESSIONS = 25;
const MAX_SEEN_TICK_KEYS = 12_000;
const EMIT_THROTTLE_MS = 250;

function toSummary(s: LocalTickSession): LocalTickSessionSummary {
  return {
    id: s.id,
    instrumentId: s.instrumentId,
    symbol: s.symbol,
    provider: s.provider,
    startedAtMs: s.startedAtMs,
    endedAtMs: s.endedAtMs,
    tickCount: s.ticks.length,
    l2SnapshotCount: s.l2Snapshots.length,
    firstPrice: s.ticks.length > 0 ? s.ticks[0].price : s.firstPrice,
    lastPrice: s.ticks.length > 0 ? s.ticks[s.ticks.length - 1].price : s.lastPrice,
  };
}

function openRecorderDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutSession(session: LocalTickSession): Promise<{ ok: boolean; quotaExceeded: boolean }> {
  const db = await openRecorderDb();
  if (!db) return { ok: false, quotaExceeded: false };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, quotaExceeded: boolean) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve({ ok, quotaExceeded });
    };
    const isQuotaErr = (err: unknown): boolean => {
      const e = err as { name?: string; code?: number } | null;
      return Boolean(e && (e.name === 'QuotaExceededError' || e.code === 22));
    };
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(session);
      tx.oncomplete = () => finish(true, false);
      tx.onerror = () => finish(false, isQuotaErr(tx.error));
      tx.onabort = () => finish(false, isQuotaErr(tx.error));
    } catch (err) {
      finish(false, isQuotaErr(err));
    }
  });
}

async function idbGetSession(id: string): Promise<LocalTickSession | null> {
  const db = await openRecorderDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as LocalTickSession) ?? null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function idbGetAllSessions(): Promise<LocalTickSession[]> {
  const db = await openRecorderDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => {
        db.close();
        resolve(Array.isArray(req.result) ? (req.result as LocalTickSession[]) : []);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

async function idbDeleteSession(id: string): Promise<void> {
  const db = await openRecorderDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export function serializeSessionCsv(session: LocalTickSession): string {
  const lines = ['timestamp_ms,iso_time,symbol,price,qty,side'];
  for (let i = 0; i < session.ticks.length; i++) {
    const t = session.ticks[i];
    const iso = Number.isFinite(t.ts) ? new Date(t.ts).toISOString() : '';
    lines.push(`${t.ts},${iso},${session.symbol},${t.price},${t.qty},${t.side}`);
  }
  return lines.join('\n');
}

export function serializeSessionJson(session: LocalTickSession): string {
  return JSON.stringify(session, null, 2);
}

export function triggerRecorderFileDownload(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Pure deterministic Tick-Exact Footprint Candle Reconstructor.
 * Converts any recorded local tick session into Bid×Ask Footprint bars at any timeframe & tick step.
 */
export function reconstructTickExactFootprintBars(
  session: LocalTickSession,
  timeframeMs: number,
  tickSize: number,
  timeframeLabel: Timeframe = '1m',
): FootprintCandle[] {
  const safeTf = Math.max(1000, Math.floor(timeframeMs));
  const safeTick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  const sorted = [...session.ticks]
    .filter((t) => Number.isFinite(t.price) && t.price > 0 && Number.isFinite(t.qty) && t.qty > 0)
    .sort((a, b) => a.ts - b.ts);

  if (sorted.length === 0) return [];

  const barMap = new Map<
    number,
    {
      openMs: number;
      captureStartMs: number;
      lastTradeMs: number;
      totalBidVolume: number;
      totalAskVolume: number;
      totalUnclassifiedVolume: number;
      tradeCount: number;
      unclassifiedTradeCount: number;
      levels: Map<number, FootprintLevelEntry>;
    }
  >();

  for (let i = 0; i < sorted.length; i++) {
    const tr = sorted[i];
    const openMs = Math.floor(tr.ts / safeTf) * safeTf;
    let bar = barMap.get(openMs);
    if (!bar) {
      bar = {
        openMs,
        captureStartMs: tr.ts,
        lastTradeMs: tr.ts,
        totalBidVolume: 0,
        totalAskVolume: 0,
        totalUnclassifiedVolume: 0,
        tradeCount: 0,
        unclassifiedTradeCount: 0,
        levels: new Map<number, FootprintLevelEntry>(),
      };
      barMap.set(openMs, bar);
    }

    const levelPrice = Number((Math.round(tr.price / safeTick) * safeTick).toFixed(8));
    let lv = bar.levels.get(levelPrice);
    if (!lv) {
      lv = {
        priceLevel: levelPrice,
        bidVolume: 0,
        askVolume: 0,
        unclassifiedVolume: 0,
        delta: 0,
        totalVolume: 0,
        tradeCount: 0,
        unclassifiedTradeCount: 0,
      };
      bar.levels.set(levelPrice, lv);
    }

    if (tr.side === 'BUY') {
      lv.askVolume += tr.qty;
      bar.totalAskVolume += tr.qty;
    } else if (tr.side === 'SELL') {
      lv.bidVolume += tr.qty;
      bar.totalBidVolume += tr.qty;
    } else {
      lv.unclassifiedVolume += tr.qty;
      lv.unclassifiedTradeCount += 1;
      bar.totalUnclassifiedVolume += tr.qty;
      bar.unclassifiedTradeCount += 1;
    }

    lv.delta = lv.askVolume - lv.bidVolume;
    lv.totalVolume = lv.bidVolume + lv.askVolume + lv.unclassifiedVolume;
    lv.tradeCount += 1;
    bar.tradeCount += 1;
    bar.lastTradeMs = Math.max(bar.lastTradeMs, tr.ts);
  }

  const nowMs = Date.now();
  const keys = Array.from(barMap.keys()).sort((a, b) => a - b);
  return keys.map((openMs, idx) => {
    const b = barMap.get(openMs)!;
    const totalVolume = b.totalBidVolume + b.totalAskVolume + b.totalUnclassifiedVolume;
    const sortedLevels = Array.from(b.levels.values()).sort((a, c) => a.priceLevel - c.priceLevel);
    return {
      instrumentId: session.instrumentId,
      symbol: session.symbol,
      provider: session.provider,
      productType: 'SPOT',
      timeframe: timeframeLabel,
      candleOpenMs: openMs,
      tickSize: safeTick,
      captureStartMs: b.captureStartMs,
      lastTradeMs: b.lastTradeMs,
      totalBidVolume: b.totalBidVolume,
      totalAskVolume: b.totalAskVolume,
      totalUnclassifiedVolume: b.totalUnclassifiedVolume,
      candleDelta: b.totalAskVolume - b.totalBidVolume,
      totalVolume,
      tradeCount: b.tradeCount,
      unclassifiedTradeCount: b.unclassifiedTradeCount,
      provenance: 'LOCAL_TICK_RECORDER',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: idx < keys.length - 1 ? 'COMPLETE' : 'IN_PROGRESS',
      isComplete: idx < keys.length - 1,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: nowMs,
      levels: sortedLevels,
    };
  });
}

class LocalTickRecorderService {
  private activeSession: LocalTickSession | null = null;
  private seenTickKeys = new Set<string>();
  private lastL2CaptureMs = 0;
  private memorySessions = new Map<string, LocalTickSession>();
  private cachedSummaries: LocalTickSessionSummary[] = [];
  private listeners = new Set<(status: TickRecorderLiveStatus) => void>();
  private hydrated = false;
  private lastEmitMs = 0;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  private clearEmitTimer(): void {
    if (this.emitTimer !== null) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
  }

  private emit(): void {
    this.clearEmitTimer();
    this.lastEmitMs = Date.now();
    const status = this.getStatus();
    this.listeners.forEach((fn) => {
      try {
        fn(status);
      } catch {
        // Ignore subscriber error
      }
    });
  }

  /**
   * Leading + trailing throttle (<= 4Hz) for high-frequency live ticks / L2 frames so React panels
   * never re-render 50+ times/sec during volatile crypto/index bursts.
   */
  private emitThrottled(): void {
    const now = Date.now();
    const elapsed = now - this.lastEmitMs;
    if (elapsed >= EMIT_THROTTLE_MS) {
      this.emit();
      return;
    }
    if (this.emitTimer !== null) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emit();
    }, Math.max(16, EMIT_THROTTLE_MS - elapsed));
  }

  private trimSeenTickKeys(): void {
    if (this.seenTickKeys.size < MAX_SEEN_TICK_KEYS) return;
    const dropCount = Math.floor(MAX_SEEN_TICK_KEYS / 2);
    let dropped = 0;
    for (const k of this.seenTickKeys) {
      this.seenTickKeys.delete(k);
      dropped += 1;
      if (dropped >= dropCount) break;
    }
  }

  public subscribe(listener: (status: TickRecorderLiveStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    if (!this.hydrated) {
      void this.listSessions();
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getStatus(): TickRecorderLiveStatus {
    return {
      isRecording: this.activeSession !== null,
      sessionId: this.activeSession?.id ?? null,
      instrumentId: this.activeSession?.instrumentId ?? null,
      symbol: this.activeSession?.symbol ?? null,
      startedAtMs: this.activeSession?.startedAtMs ?? null,
      tickCount: this.activeSession?.ticks.length ?? 0,
      l2SnapshotCount: this.activeSession?.l2Snapshots.length ?? 0,
      savedSessionCount: this.cachedSummaries.length,
    };
  }

  public startRecording(params: {
    instrumentId: string;
    symbol: string;
    provider?: string;
    nowMs?: number;
  }): LocalTickSession {
    const now = params.nowMs ?? Date.now();
    const id = `rec_${params.symbol.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}_${now}`;
    this.seenTickKeys.clear();
    this.lastL2CaptureMs = 0;
    this.activeSession = {
      id,
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      provider: params.provider || 'BYO_LIVE',
      startedAtMs: now,
      endedAtMs: now,
      tickCount: 0,
      l2SnapshotCount: 0,
      firstPrice: null,
      lastPrice: null,
      ticks: [],
      l2Snapshots: [],
    };
    this.emit();
    return this.activeSession;
  }

  public recordTrades(
    instrumentId: string,
    symbol: string,
    trades: ReadonlyArray<TimeSalesTradeRecord>,
  ): number {
    if (!this.activeSession) return 0;
    if (
      this.activeSession.instrumentId.toUpperCase() !== instrumentId.toUpperCase() &&
      this.activeSession.symbol.toUpperCase() !== symbol.toUpperCase()
    ) {
      return 0;
    }

    let added = 0;
    // Trades arrive newest-first; iterate oldest-first to preserve chronological append
    for (let i = trades.length - 1; i >= 0; i--) {
      if (this.activeSession.ticks.length >= MAX_TICKS_PER_SESSION) break;
      const tr = trades[i];
      if (!Number.isFinite(tr.price) || tr.price <= 0 || !Number.isFinite(tr.quantity) || tr.quantity <= 0) {
        continue;
      }
      // Only record ticks at or after recording start (minus 1s tolerance for clock jitter)
      if (tr.timestampMs < this.activeSession.startedAtMs - 1000) continue;
      const key = tr.tradeId ? String(tr.tradeId) : `${tr.timestampMs}:${tr.price}:${tr.quantity}`;
      if (this.seenTickKeys.has(key)) continue;
      this.trimSeenTickKeys();
      this.seenTickKeys.add(key);

      const side: 'BUY' | 'SELL' | 'UNKNOWN' =
        tr.aggressorSide === 'BUY' ? 'BUY' : tr.aggressorSide === 'SELL' ? 'SELL' : 'UNKNOWN';

      this.activeSession.ticks.push({
        ts: tr.timestampMs,
        price: tr.price,
        qty: tr.quantity,
        side,
        id: tr.tradeId,
      });
      if (this.activeSession.firstPrice == null) this.activeSession.firstPrice = tr.price;
      this.activeSession.lastPrice = tr.price;
      this.activeSession.endedAtMs = Math.max(this.activeSession.endedAtMs, tr.timestampMs);
      added += 1;
    }

    if (added > 0) {
      this.activeSession.tickCount = this.activeSession.ticks.length;
      this.emitThrottled();
    }
    return added;
  }

  public recordOrderBookSnapshot(
    instrumentId: string,
    symbol: string,
    snapshot: OrderBookSnapshotView | null,
    radarFrame: LiquidityRadarFrame | null,
    nowMs = Date.now(),
  ): boolean {
    if (!this.activeSession || !snapshot) return false;
    if (
      this.activeSession.instrumentId.toUpperCase() !== instrumentId.toUpperCase() &&
      this.activeSession.symbol.toUpperCase() !== symbol.toUpperCase()
    ) {
      return false;
    }
    if (this.activeSession.l2Snapshots.length >= MAX_L2_SNAPSHOTS_PER_SESSION) return false;
    if (nowMs - this.lastL2CaptureMs < MIN_L2_INTERVAL_MS) return false;

    this.lastL2CaptureMs = nowMs;
    const bids: Array<[number, number]> = snapshot.bids
      .slice(0, 10)
      .map((b) => [b.price, b.quantity]);
    const asks: Array<[number, number]> = snapshot.asks
      .slice(0, 10)
      .map((a) => [a.price, a.quantity]);

    this.activeSession.l2Snapshots.push({
      ts: nowMs,
      bestBid: snapshot.bestBid ?? (bids[0]?.[0] ?? null),
      bestAsk: snapshot.bestAsk ?? (asks[0]?.[0] ?? null),
      bids,
      asks,
      spoofCount: radarFrame?.summary?.recentSpoofsCount ?? 0,
      icebergCount: radarFrame?.summary?.activeIcebergsCount ?? 0,
    });
    this.activeSession.l2SnapshotCount = this.activeSession.l2Snapshots.length;
    this.activeSession.endedAtMs = Math.max(this.activeSession.endedAtMs, nowMs);
    this.emitThrottled();
    return true;
  }

  public async stopRecording(nowMs = Date.now()): Promise<LocalTickSession | null> {
    const sess = this.activeSession;
    if (!sess) return null;
    sess.endedAtMs = Math.max(sess.endedAtMs, nowMs);
    sess.tickCount = sess.ticks.length;
    sess.l2SnapshotCount = sess.l2Snapshots.length;
    this.activeSession = null;
    this.seenTickKeys.clear();

    // Persist to IndexedDB + in-memory cache (auto-evict oldest sessions if storage quota is full)
    this.memorySessions.set(sess.id, sess);
    let saveRes = await idbPutSession(sess);
    if (!saveRes.ok && saveRes.quotaExceeded) {
      const existing = (await idbGetAllSessions())
        .filter((s) => s.id !== sess.id)
        .sort((a, b) => a.startedAtMs - b.startedAtMs);
      for (let i = 0; i < Math.min(3, existing.length); i++) {
        await idbDeleteSession(existing[i].id);
        this.memorySessions.delete(existing[i].id);
        saveRes = await idbPutSession(sess);
        if (saveRes.ok || !saveRes.quotaExceeded) break;
      }
    }

    // Enforce bounded retention (newest 25 sessions)
    const all = await this.listSessions();
    if (all.length > MAX_SAVED_SESSIONS) {
      const stale = all.slice(MAX_SAVED_SESSIONS);
      for (const old of stale) {
        await this.deleteSession(old.id);
      }
    }

    this.emit();
    return sess;
  }

  public async listSessions(): Promise<LocalTickSessionSummary[]> {
    const dbSessions = await idbGetAllSessions();
    for (const s of dbSessions) {
      this.memorySessions.set(s.id, s);
    }
    this.hydrated = true;
    const summaries = Array.from(this.memorySessions.values())
      .map(toSummary)
      .sort((a, b) => b.startedAtMs - a.startedAtMs);
    this.cachedSummaries = summaries;
    this.emit();
    return summaries;
  }

  public async getSession(id: string): Promise<LocalTickSession | null> {
    const mem = this.memorySessions.get(id);
    if (mem) return mem;
    const db = await idbGetSession(id);
    if (db) this.memorySessions.set(db.id, db);
    return db;
  }

  public async deleteSession(id: string): Promise<void> {
    this.memorySessions.delete(id);
    await idbDeleteSession(id);
    this.cachedSummaries = this.cachedSummaries.filter((s) => s.id !== id);
    this.emit();
  }

  public resetForTest(): void {
    this.clearEmitTimer();
    this.lastEmitMs = 0;
    this.activeSession = null;
    this.seenTickKeys.clear();
    this.lastL2CaptureMs = 0;
    this.memorySessions.clear();
    this.cachedSummaries = [];
    this.hydrated = false;
  }
}

export const sharedLocalTickRecorder = new LocalTickRecorderService();
