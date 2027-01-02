import type { CanonicalCandle, OptionChainSnapshot, OptionStrikeRow } from '../../types/market';
import { bsPriceAndGreeks, estimateOptionCharges } from '../scanner/payoff-engine';

export interface ExpectedMoveBand {
  spotPrice: number;
  atmIv: number;
  dteDays: number;
  oneSdMove: number;
  oneSdPct: number;
  upper1Sd: number;
  lower1Sd: number;
  straddlePrice: number | null;
  straddleImpliedMove: number | null;
}

export interface TrendingOiPoint {
  tsMs: number;
  spotPrice: number;
  totalCallOi: number;
  totalPutOi: number;
  totalCallOiChg: number;
  totalPutOiChg: number;
  netOiDiff: number; // totalPutOiChg - totalCallOiChg (+ve = Bullish Put Writing, -ve = Bearish Call Writing)
  pcr: number;
  atmIv: number;
  perStrikeOi?: Record<string, { ceOi: number; peOi: number; ceChg: number; peChg: number }>;
}

export interface TrendingOiSentimentSummary {
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  label: string;
  color: string;
  netOiDiff: number;
  latestPcr: number;
  pcrDelta: number;
  sentimentFlipped: boolean;
  flipDescription: string | null;
}

export interface WriterTrapAlert {
  id: string;
  kind: 'CALL_WRITER_TRAP' | 'PUT_WRITER_TRAP' | 'FRESH_CALL_WALL' | 'FRESH_PUT_WALL';
  severity: 'HIGH' | 'MEDIUM';
  strike: number;
  side: 'CALL' | 'PUT';
  oi: number;
  oiChange: number;
  oiChangePct: number;
  spotDistancePct: number;
  title: string;
  detail: string;
  contractSymbol: string;
}

export interface StraddleCandlePoint {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  vwap: number;
  ceClose: number;
  peClose: number;
}

const TRENDING_OI_STORAGE_PREFIX = 'insiderview_trending_oi_v1::';
const MAX_STORED_SERIES_KEYS = 4;
const MAX_POINTS_PER_SERIES = 390; // Full 6.5h Indian market session at 1-min cadence

function getIstDayStamp(nowMs = Date.now()): string {
  const ist = new Date(nowMs + 19_800_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
}

export function buildTrendingOiSeriesKey(
  provider: string,
  underlying: string,
  expiry: string,
  nowMs = Date.now(),
): string {
  const day = getIstDayStamp(nowMs);
  return `${TRENDING_OI_STORAGE_PREFIX}${day}|${(provider || 'NSE').toUpperCase()}|${(underlying || 'NIFTY').toUpperCase()}|${(expiry || 'NEAR').toUpperCase()}`;
}

function pruneOldTrendingOiKeys(activeKey: string): void {
  if (typeof window === 'undefined' || typeof window.localStorage?.key !== 'function') return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(TRENDING_OI_STORAGE_PREFIX)) {
        keys.push(k);
      }
    }
    const todayPrefix = `${TRENDING_OI_STORAGE_PREFIX}${getIstDayStamp()}|`;
    const keptToday: string[] = [];
    for (const k of keys) {
      if (!k.startsWith(todayPrefix)) {
        window.localStorage.removeItem(k);
      } else {
        keptToday.push(k);
      }
    }
    if (keptToday.length > MAX_STORED_SERIES_KEYS) {
      const removable = keptToday.filter((k) => k !== activeKey);
      const excess = keptToday.length - MAX_STORED_SERIES_KEYS;
      for (let i = 0; i < Math.min(excess, removable.length); i += 1) {
        window.localStorage.removeItem(removable[i]);
      }
    }
  } catch {
    // Ignore storage access errors in private browsing / headless tests
  }
}

export function loadTrendingOiHistory(seriesKey: string): TrendingOiPoint[] {
  if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(seriesKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is TrendingOiPoint =>
        Boolean(p && typeof p === 'object' && Number.isFinite(p.tsMs) && Number.isFinite(p.netOiDiff)),
    );
  } catch {
    return [];
  }
}

/**
 * Records a live intraday Option Chain snapshot into the bounded 1-minute ring buffer.
 * Same-minute updates overwrite the active minute bar; new minutes append cleanly.
 */
export function recordTrendingOiSnapshot(
  seriesKey: string,
  snapshot: OptionChainSnapshot | null,
  nowMs = Date.now(),
): TrendingOiPoint[] {
  const existing = loadTrendingOiHistory(seriesKey);
  if (!snapshot || !Array.isArray(snapshot.strikes) || snapshot.strikes.length === 0) {
    return existing;
  }

  let totalCallOi = 0;
  let totalPutOi = 0;
  let totalCallOiChg = 0;
  let totalPutOiChg = 0;

  const spot = snapshot.spotPrice > 0 ? snapshot.spotPrice : 0;
  const atmRow =
    snapshot.strikes.find((s) => s.isAtm) ??
    snapshot.strikes.reduce((best, cur) =>
      Math.abs(cur.strike - spot) < Math.abs(best.strike - spot) ? cur : best,
    );
  const atmIdx = snapshot.strikes.findIndex((s) => s.strike === atmRow?.strike);

  const perStrikeOi: Record<string, { ceOi: number; peOi: number; ceChg: number; peChg: number }> = {};

  snapshot.strikes.forEach((row, idx) => {
    const cOi = Number.isFinite(row.call.oi) ? row.call.oi : 0;
    const pOi = Number.isFinite(row.put.oi) ? row.put.oi : 0;
    const cChg = Number.isFinite(row.call.oiChange) ? row.call.oiChange : 0;
    const pChg = Number.isFinite(row.put.oiChange) ? row.put.oiChange : 0;
    totalCallOi += cOi;
    totalPutOi += pOi;
    totalCallOiChg += cChg;
    totalPutOiChg += pChg;
    // Store ±6 strikes around ATM for multi-strike intraday trajectory without bloating storage
    if (atmIdx >= 0 && Math.abs(idx - atmIdx) <= 6) {
      perStrikeOi[String(row.strike)] = {
        ceOi: Math.round(cOi),
        peOi: Math.round(pOi),
        ceChg: Math.round(cChg),
        peChg: Math.round(pChg),
      };
    }
  });

  const resolvedCallOi = snapshot.totalCallOi > 0 ? snapshot.totalCallOi : totalCallOi;
  const resolvedPutOi = snapshot.totalPutOi > 0 ? snapshot.totalPutOi : totalPutOi;
  const pcr = resolvedCallOi > 0 ? Number((resolvedPutOi / resolvedCallOi).toFixed(3)) : snapshot.pcrRatio || 0;

  const cIv = Number(atmRow?.call?.iv ?? 0);
  const pIv = Number(atmRow?.put?.iv ?? 0);
  const atmIv = cIv > 0 && pIv > 0 ? Number(((cIv + pIv) / 2).toFixed(2)) : Number((cIv || pIv || 0).toFixed(2));

  const bucketTsMs = Math.floor(nowMs / 60_000) * 60_000;
  const nextPoint: TrendingOiPoint = {
    tsMs: bucketTsMs,
    spotPrice: spot || atmRow?.strike || 0,
    totalCallOi: Math.round(resolvedCallOi),
    totalPutOi: Math.round(resolvedPutOi),
    totalCallOiChg: Math.round(totalCallOiChg),
    totalPutOiChg: Math.round(totalPutOiChg),
    netOiDiff: Math.round(totalPutOiChg - totalCallOiChg),
    pcr,
    atmIv,
    perStrikeOi,
  };

  const nextList = [...existing];
  const lastIdx = nextList.length - 1;
  if (lastIdx >= 0 && nextList[lastIdx].tsMs === bucketTsMs) {
    nextList[lastIdx] = nextPoint;
  } else if (lastIdx >= 0 && bucketTsMs < nextList[lastIdx].tsMs) {
    return nextList;
  } else {
    nextList.push(nextPoint);
  }

  const trimmed =
    nextList.length > MAX_POINTS_PER_SERIES
      ? nextList.slice(nextList.length - MAX_POINTS_PER_SERIES)
      : nextList;

  if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
    try {
      pruneOldTrendingOiKeys(seriesKey);
      window.localStorage.setItem(seriesKey, JSON.stringify(trimmed));
    } catch {
      // Ignore quota errors
    }
  }
  return trimmed;
}

export function resampleTrendingOiPoints(
  points: readonly TrendingOiPoint[],
  intervalMin: 1 | 3 | 5 | 15,
): TrendingOiPoint[] {
  if (intervalMin === 1 || points.length <= 1) return [...points];
  const bucketMs = intervalMin * 60_000;
  const byBucket = new Map<number, TrendingOiPoint>();
  for (const pt of points) {
    const key = Math.floor(pt.tsMs / bucketMs) * bucketMs;
    byBucket.set(key, { ...pt, tsMs: key });
  }
  return Array.from(byBucket.values()).sort((a, b) => a.tsMs - b.tsMs);
}

export function detectTrendingOiSentiment(
  points: readonly TrendingOiPoint[],
): TrendingOiSentimentSummary {
  if (points.length === 0) {
    return {
      bias: 'NEUTRAL',
      label: 'Awaiting Intraday Snapshots',
      color: '#94A3B8',
      netOiDiff: 0,
      latestPcr: 0,
      pcrDelta: 0,
      sentimentFlipped: false,
      flipDescription: null,
    };
  }
  const first = points[0];
  const latest = points[points.length - 1];
  const netOiDiff = latest.netOiDiff;
  const pcrDelta = Number((latest.pcr - first.pcr).toFixed(2));

  const biasOf = (pt: TrendingOiPoint): 'BULLISH' | 'BEARISH' | 'NEUTRAL' => {
    const totalBase = Math.max(1, Math.abs(pt.totalCallOiChg) + Math.abs(pt.totalPutOiChg));
    const ratio = pt.netOiDiff / totalBase;
    if (ratio >= 0.08 || (pt.netOiDiff > 0 && pt.pcr >= 1.08)) return 'BULLISH';
    if (ratio <= -0.08 || (pt.netOiDiff < 0 && pt.pcr <= 0.88)) return 'BEARISH';
    return 'NEUTRAL';
  };

  const bias = biasOf(latest);
  const firstBias = biasOf(first);
  const sentimentFlipped =
    points.length >= 2 &&
    firstBias !== 'NEUTRAL' &&
    bias !== 'NEUTRAL' &&
    firstBias !== bias;

  const flipDescription = sentimentFlipped
    ? firstBias === 'BEARISH'
      ? 'Intraday Flip: Bearish → Bullish (Put writers took control)'
      : 'Intraday Flip: Bullish → Bearish (Call writers aggressively adding)'
    : null;

  const label =
    bias === 'BULLISH'
      ? 'Bullish · Put Writers Dominant'
      : bias === 'BEARISH'
        ? 'Bearish · Call Writers Dominant'
        : 'Sideways / Balanced OI';
  const color = bias === 'BULLISH' ? '#10B981' : bias === 'BEARISH' ? '#F43F5E' : '#F59E0B';

  return {
    bias,
    label,
    color,
    netOiDiff,
    latestPcr: latest.pcr,
    pcrDelta,
    sentimentFlipped,
    flipDescription,
  };
}

/**
 * Computes Expected Move (±1 Standard Deviation) from live ATM IV and DTE:
 *   1 SD Move = Spot × (ATM_IV / 100) × √(DTE / 365)
 * Also computes ATM Straddle-implied move (0.85 × Straddle) as a practical market cross-check.
 */
export function computeExpectedMoveBand(
  snapshot: OptionChainSnapshot | null,
): ExpectedMoveBand | null {
  if (!snapshot || !Array.isArray(snapshot.strikes) || snapshot.strikes.length === 0) {
    return null;
  }
  const spot = Number(snapshot.spotPrice || 0);
  if (!Number.isFinite(spot) || spot <= 0) return null;

  const atmRow =
    snapshot.strikes.find((s) => s.isAtm) ??
    snapshot.strikes.reduce((best, cur) =>
      Math.abs(cur.strike - spot) < Math.abs(best.strike - spot) ? cur : best,
    );
  if (!atmRow) return null;

  const cIv = Number(atmRow.call?.iv ?? 0);
  const pIv = Number(atmRow.put?.iv ?? 0);
  const atmIv = cIv > 0 && pIv > 0 ? (cIv + pIv) / 2 : cIv || pIv || 0;
  const dteDays =
    typeof snapshot.dte === 'number' && Number.isFinite(snapshot.dte) && snapshot.dte > 0
      ? Math.max(0.25, snapshot.dte)
      : 1;

  const ceLtp = Number(atmRow.call?.ltp ?? 0);
  const peLtp = Number(atmRow.put?.ltp ?? 0);
  const straddlePrice = ceLtp > 0 && peLtp > 0 ? ceLtp + peLtp : null;
  const straddleImpliedMove = straddlePrice !== null ? straddlePrice * 0.85 : null;

  let oneSdMove = 0;
  if (atmIv > 0) {
    oneSdMove = spot * (atmIv / 100) * Math.sqrt(dteDays / 365);
  } else if (straddleImpliedMove !== null) {
    oneSdMove = straddleImpliedMove;
  }
  if (!Number.isFinite(oneSdMove) || oneSdMove <= 0) return null;

  const precision = spot >= 100 ? 2 : 4;
  return {
    spotPrice: spot,
    atmIv: Number(atmIv.toFixed(2)),
    dteDays: Number(dteDays.toFixed(2)),
    oneSdMove: Number(oneSdMove.toFixed(precision)),
    oneSdPct: Number(((oneSdMove / spot) * 100).toFixed(2)),
    upper1Sd: Number((spot + oneSdMove).toFixed(precision)),
    lower1Sd: Number(Math.max(0, spot - oneSdMove).toFixed(precision)),
    straddlePrice: straddlePrice !== null ? Number(straddlePrice.toFixed(precision)) : null,
    straddleImpliedMove: straddleImpliedMove !== null ? Number(straddleImpliedMove.toFixed(precision)) : null,
  };
}

/**
 * Quantsapp-style Writer Trap Detector:
 * Identifies heavy-OI Call & Put strikes undergoing short-covering unwinding near spot
 * (writers trapped → high probability directional squeeze) and fresh aggressive OI walls.
 */
export function detectWriterTraps(snapshot: OptionChainSnapshot | null): WriterTrapAlert[] {
  if (!snapshot || !Array.isArray(snapshot.strikes) || snapshot.strikes.length === 0) {
    return [];
  }
  const spot = Number(snapshot.spotPrice || 0);
  if (!Number.isFinite(spot) || spot <= 0) return [];

  const activeRows = snapshot.strikes.filter((r) => (r.call.oi || 0) > 0 || (r.put.oi || 0) > 0);
  if (activeRows.length === 0) return [];

  const topCallRows = [...activeRows]
    .filter((r) => r.call.oi > 0)
    .sort((a, b) => b.call.oi - a.call.oi)
    .slice(0, 8);
  const topPutRows = [...activeRows]
    .filter((r) => r.put.oi > 0)
    .sort((a, b) => b.put.oi - a.put.oi)
    .slice(0, 8);

  const alerts: WriterTrapAlert[] = [];

  const computePct = (oi: number, oiChange: number, givenPct?: number): number => {
    if (typeof givenPct === 'number' && Number.isFinite(givenPct) && givenPct !== 0) {
      return givenPct;
    }
    const prev = oi - oiChange;
    if (prev > 0 && oiChange !== 0) {
      return Number(((oiChange / prev) * 100).toFixed(2));
    }
    return 0;
  };

  for (const row of topCallRows) {
    const oi = row.call.oi || 0;
    const chg = row.call.oiChange || 0;
    const pct = computePct(oi, chg, row.call.oiChangePct);
    const distPct = Number((((row.strike - spot) / spot) * 100).toFixed(2));

    // Call Writer Trap: heavy Call OI strike unwinding (negative OI change) with spot close to / above strike
    if (chg < 0 && pct <= -2 && distPct <= 2.5 && distPct >= -3.5) {
      const severity: 'HIGH' | 'MEDIUM' = pct <= -8 || spot >= row.strike ? 'HIGH' : 'MEDIUM';
      alerts.push({
        id: `trap-ce-${row.strike}`,
        kind: 'CALL_WRITER_TRAP',
        severity,
        strike: row.strike,
        side: 'CALL',
        oi,
        oiChange: chg,
        oiChangePct: pct,
        spotDistancePct: distPct,
        title: `Call Writers Trapped @ ${row.strike.toLocaleString()}`,
        detail: `Heavy CE unwinding (${pct.toFixed(1)}%) near spot — bullish short-covering squeeze likely.`,
        contractSymbol: row.call.symbol,
      });
    } else if (chg > 0 && pct >= 12 && distPct >= -0.5 && distPct <= 3.0) {
      alerts.push({
        id: `wall-ce-${row.strike}`,
        kind: 'FRESH_CALL_WALL',
        severity: pct >= 25 ? 'HIGH' : 'MEDIUM',
        strike: row.strike,
        side: 'CALL',
        oi,
        oiChange: chg,
        oiChangePct: pct,
        spotDistancePct: distPct,
        title: `Fresh Call Wall @ ${row.strike.toLocaleString()}`,
        detail: `Aggressive CE writing (+${pct.toFixed(1)}%) forming overhead resistance.`,
        contractSymbol: row.call.symbol,
      });
    }
  }

  for (const row of topPutRows) {
    const oi = row.put.oi || 0;
    const chg = row.put.oiChange || 0;
    const pct = computePct(oi, chg, row.put.oiChangePct);
    const distPct = Number((((row.strike - spot) / spot) * 100).toFixed(2));

    // Put Writer Trap: heavy Put OI strike unwinding (negative OI change) with spot close to / below strike
    if (chg < 0 && pct <= -2 && distPct >= -2.5 && distPct <= 3.5) {
      const severity: 'HIGH' | 'MEDIUM' = pct <= -8 || spot <= row.strike ? 'HIGH' : 'MEDIUM';
      alerts.push({
        id: `trap-pe-${row.strike}`,
        kind: 'PUT_WRITER_TRAP',
        severity,
        strike: row.strike,
        side: 'PUT',
        oi,
        oiChange: chg,
        oiChangePct: pct,
        spotDistancePct: distPct,
        title: `Put Writers Trapped @ ${row.strike.toLocaleString()}`,
        detail: `Heavy PE unwinding (${pct.toFixed(1)}%) near spot — bearish breakdown risk.`,
        contractSymbol: row.put.symbol,
      });
    } else if (chg > 0 && pct >= 12 && distPct <= 0.5 && distPct >= -3.0) {
      alerts.push({
        id: `wall-pe-${row.strike}`,
        kind: 'FRESH_PUT_WALL',
        severity: pct >= 25 ? 'HIGH' : 'MEDIUM',
        strike: row.strike,
        side: 'PUT',
        oi,
        oiChange: chg,
        oiChangePct: pct,
        spotDistancePct: distPct,
        title: `Fresh Put Support Wall @ ${row.strike.toLocaleString()}`,
        detail: `Strong PE writing (+${pct.toFixed(1)}%) defending downside support.`,
        contractSymbol: row.put.symbol,
      });
    }
  }

  const rankKind = (k: WriterTrapAlert['kind']) =>
    k === 'CALL_WRITER_TRAP' || k === 'PUT_WRITER_TRAP' ? 0 : 1;

  return alerts
    .sort((a, b) => {
      const kDiff = rankKind(a.kind) - rankKind(b.kind);
      if (kDiff !== 0) return kDiff;
      if (a.severity !== b.severity) return a.severity === 'HIGH' ? -1 : 1;
      return Math.abs(b.oiChangePct) - Math.abs(a.oiChangePct);
    })
    .slice(0, 8);
}

/**
 * Combines real Call (`CE`) and Put (`PE`) OHLC candles into a synthetic Straddle / Strangle
 * combined premium series (`CE + PE`) with exact intraday cumulative VWAP.
 */
export function buildCombinedStraddleSeries(
  ceCandles: readonly CanonicalCandle[],
  peCandles: readonly CanonicalCandle[],
  liveCeLtp?: number,
  livePeLtp?: number,
): StraddleCandlePoint[] {
  if (!ceCandles.length || !peCandles.length) return [];

  const peByTs = new Map<number, CanonicalCandle>();
  for (const c of peCandles) {
    if (Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0) {
      peByTs.set(c.openTimeMs, c);
    }
  }

  const sortedCe = [...ceCandles]
    .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTimeMs - b.openTimeMs);

  const rawPoints: Array<{
    openTimeMs: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    ceClose: number;
    peClose: number;
  }> = [];

  for (const ce of sortedCe) {
    const pe = peByTs.get(ce.openTimeMs);
    if (!pe) continue;
    const open = ce.open + pe.open;
    const close = ce.close + pe.close;
    // Realistic combined bar range (avoids unrealistic simultaneous CE-high + PE-high wick spikes)
    const high = Math.max(open, close, ce.high + pe.low, ce.low + pe.high, (ce.high + pe.high) * 0.99);
    const low = Math.min(open, close, Math.max(0.05, ce.low + pe.low));
    const volume = Math.max(0, (ce.volume || 0) + (pe.volume || 0));
    rawPoints.push({
      openTimeMs: ce.openTimeMs,
      open,
      high,
      low,
      close,
      volume,
      ceClose: ce.close,
      peClose: pe.close,
    });
  }

  if (rawPoints.length === 0) return [];

  // Anchor final live candle cleanly to live combined LTP when available
  if (
    typeof liveCeLtp === 'number' &&
    Number.isFinite(liveCeLtp) &&
    liveCeLtp > 0 &&
    typeof livePeLtp === 'number' &&
    Number.isFinite(livePeLtp) &&
    livePeLtp > 0
  ) {
    const combinedLive = liveCeLtp + livePeLtp;
    const last = rawPoints[rawPoints.length - 1];
    last.close = combinedLive;
    last.ceClose = liveCeLtp;
    last.peClose = livePeLtp;
    last.high = Math.max(last.high, combinedLive);
    last.low = Math.min(last.low, combinedLive);
  }

  // Compute cumulative intraday VWAP (resets on IST calendar day boundary)
  let cumPv = 0;
  let cumVol = 0;
  let cumTp = 0;
  let dayCount = 0;
  let prevDayKey = '';

  return rawPoints.map((pt) => {
    const dayKey = getIstDayStamp(pt.openTimeMs);
    if (dayKey !== prevDayKey) {
      prevDayKey = dayKey;
      cumPv = 0;
      cumVol = 0;
      cumTp = 0;
      dayCount = 0;
    }
    const typical = (pt.high + pt.low + pt.close) / 3;
    dayCount += 1;
    cumTp += typical;
    if (pt.volume > 0) {
      cumPv += typical * pt.volume;
      cumVol += pt.volume;
    }
    const vwap = cumVol > 0 ? cumPv / cumVol : cumTp / Math.max(1, dayCount);
    return {
      ...pt,
      vwap: Number(vwap.toFixed(2)),
    };
  });
}

/** Picks default 5 active strikes centered around ATM for Multi-Strike OI comparison. */
export function pickDefaultMultiStrikes(strikes: readonly OptionStrikeRow[], count = 5): number[] {
  if (!strikes.length) return [];
  const atmIdx = Math.max(
    0,
    strikes.findIndex((s) => s.isAtm),
  );
  const half = Math.floor(count / 2);
  const start = Math.max(0, Math.min(strikes.length - count, atmIdx - half));
  return strikes.slice(start, start + count).map((s) => s.strike);
}

export interface LiveTickBarAccumulator {
  bucketMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export function timeframeToIntervalMs(tf: string): number {
  const clean = String(tf || '1m').trim();
  if (clean === '1m') return 60_000;
  if (clean === '3m') return 180_000;
  if (clean === '5m') return 300_000;
  if (clean === '15m') return 900_000;
  if (clean === '30m') return 1_800_000;
  if (clean === '1h') return 3_600_000;
  return 60_000;
}

/**
 * Returns true when the exchange session is actively trading:
 *  - Crypto options/spot: 24/7
 *  - Indian NSE F&O: Mon–Fri 09:15 to 15:30 IST
 */
export function isOptionMarketSessionLive(isNseMode: boolean, nowMs = Date.now()): boolean {
  if (!isNseMode) return true;
  const ist = new Date(nowMs + 19_800_000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return false;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins >= 9 * 60 + 15 && mins < 15 * 60 + 30;
}

/** Aligns a timestamp to exact intraday candle bucket open (NSE anchored to 09:15 IST). */
export function alignLiveOptionBarOpenMs(
  tsMs: number,
  timeframe: string,
  isNseMode: boolean,
): number {
  const intervalMs = timeframeToIntervalMs(timeframe);
  if (!isNseMode) {
    return Math.floor(tsMs / intervalMs) * intervalMs;
  }
  const istMs = tsMs + 19_800_000;
  const istDayStartMs = Math.floor(istMs / 86_400_000) * 86_400_000;
  const sessionOpenUtcMs = istDayStartMs + (9 * 60 + 15) * 60_000 - 19_800_000;
  if (tsMs < sessionOpenUtcMs) {
    return Math.floor(tsMs / intervalMs) * intervalMs;
  }
  return sessionOpenUtcMs + Math.floor((tsMs - sessionOpenUtcMs) / intervalMs) * intervalMs;
}

/** Seconds remaining until the active live candle closes (formatted mm:ss). */
export function formatLiveBarCountdown(
  timeframe: string,
  isNseMode: boolean,
  nowMs = Date.now(),
): string | null {
  if (!isOptionMarketSessionLive(isNseMode, nowMs)) return null;
  const intervalMs = timeframeToIntervalMs(timeframe);
  const openMs = alignLiveOptionBarOpenMs(nowMs, timeframe, isNseMode);
  const remSec = Math.max(0, Math.ceil((openMs + intervalMs - nowMs) / 1000));
  const mm = Math.floor(remSec / 60);
  const ss = remSec % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/**
 * Trims NSE post-close equity auction bars (15:30–15:40 IST) on equity Spot charts
 * so Spot, Call (CE), and Put (PE) time axes terminate cleanly together at 15:29 IST.
 */
export function trimNsePostCloseAuctionBars(
  candles: readonly CanonicalCandle[],
  isNseMode: boolean,
): CanonicalCandle[] {
  if (!isNseMode || candles.length === 0) return [...candles];
  return candles.filter((c) => {
    const ist = new Date(c.openTimeMs + 19_800_000);
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    return mins < 15 * 60 + 30;
  });
}

/**
 * Applies a real-time LTP tick onto an OHLC series with automatic new-candle rollover
 * on timeframe boundaries during live market sessions (never fabricates bars after market close).
 */
export function applyLiveTickToOhlcSeries(
  baseCandles: readonly CanonicalCandle[],
  liveLtp: number | undefined,
  timeframe: string,
  isNseMode: boolean,
  accumulator?: LiveTickBarAccumulator | null,
  nowMs = Date.now(),
): { candles: CanonicalCandle[]; nextAccumulator: LiveTickBarAccumulator | null } {
  const valid = baseCandles
    .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTimeMs - b.openTimeMs)
    .map((c) => ({ ...c }));

  if (valid.length === 0) {
    return { candles: [], nextAccumulator: null };
  }
  if (typeof liveLtp !== 'number' || !Number.isFinite(liveLtp) || liveLtp <= 0) {
    return { candles: valid, nextAccumulator: accumulator ?? null };
  }

  const last = valid[valid.length - 1];
  const sessionLive = isOptionMarketSessionLive(isNseMode, nowMs);
  if (!sessionLive) {
    // Market closed: anchor final close cleanly without opening synthetic after-hours bars
    last.close = liveLtp;
    last.high = Math.max(last.high, liveLtp);
    last.low = Math.min(last.low, liveLtp);
    return { candles: valid, nextAccumulator: null };
  }

  const currentBucketMs = alignLiveOptionBarOpenMs(nowMs, timeframe, isNseMode);
  const intervalMs = timeframeToIntervalMs(timeframe);

  if (currentBucketMs <= last.openTimeMs) {
    last.close = liveLtp;
    last.high = Math.max(last.high, liveLtp, accumulator?.bucketMs === last.openTimeMs ? accumulator.high : liveLtp);
    last.low = Math.min(last.low, liveLtp, accumulator?.bucketMs === last.openTimeMs ? accumulator.low : liveLtp);
    last.isComplete = false;
    return {
      candles: valid,
      nextAccumulator: {
        bucketMs: last.openTimeMs,
        open: last.open,
        high: last.high,
        low: last.low,
        close: last.close,
      },
    };
  }

  // Only roll over into a fresh live bar when the gap from last server bar is within 3 intervals
  // (avoids bridging multi-hour gaps on stale history before background fetch syncs)
  if (currentBucketMs - last.openTimeMs <= intervalMs * 3) {
    last.isComplete = true;
    const sameBucket = accumulator && accumulator.bucketMs === currentBucketMs;
    const open = sameBucket ? accumulator.open : last.close;
    const high = sameBucket ? Math.max(accumulator.high, liveLtp) : Math.max(open, liveLtp);
    const low = sameBucket ? Math.min(accumulator.low, liveLtp) : Math.min(open, liveLtp);
    const rolledBar: CanonicalCandle = {
      ...last,
      openTimeMs: currentBucketMs,
      open,
      high,
      low,
      close: liveLtp,
      volume: 0,
      isComplete: false,
      ingestedAt: new Date(nowMs).toISOString(),
    };
    valid.push(rolledBar);
    return {
      candles: valid,
      nextAccumulator: {
        bucketMs: currentBucketMs,
        open,
        high,
        low,
        close: liveLtp,
      },
    };
  }

  last.close = liveLtp;
  last.high = Math.max(last.high, liveLtp);
  last.low = Math.min(last.low, liveLtp);
  return { candles: valid, nextAccumulator: accumulator ?? null };
}

export interface SyntheticFutureSummary {
  atmStrike: number;
  callLtp: number;
  putLtp: number;
  spotPrice: number;
  syntheticFuture: number;
  basis: number;
  basisPct: number;
  annualizedCarryPct: number | null;
  regime: 'PREMIUM' | 'DISCOUNT' | 'FAIR';
}

/**
 * Computes Put-Call Parity Synthetic Future at ATM:
 *   Synthetic Future = ATM Strike + Call LTP − Put LTP
 */
export function computeSyntheticFuture(
  snapshot: OptionChainSnapshot | null,
): SyntheticFutureSummary | null {
  if (!snapshot || !snapshot.strikes?.length || snapshot.spotPrice <= 0) return null;
  const atmRow =
    snapshot.strikes.find((r) => r.isAtm) ??
    snapshot.strikes.reduce((best, cur) =>
      Math.abs(cur.strike - snapshot.spotPrice) < Math.abs(best.strike - snapshot.spotPrice) ? cur : best,
    );
  if (!atmRow) return null;
  const ce = Number(atmRow.call?.ltp ?? 0);
  const pe = Number(atmRow.put?.ltp ?? 0);
  if (!Number.isFinite(ce) || !Number.isFinite(pe) || ce <= 0 || pe <= 0) return null;

  const syntheticFuture = Number((atmRow.strike + ce - pe).toFixed(2));
  const basis = Number((syntheticFuture - snapshot.spotPrice).toFixed(2));
  const basisPct = Number(((basis / snapshot.spotPrice) * 100).toFixed(2));
  const dte = typeof snapshot.dte === 'number' && snapshot.dte > 0 ? snapshot.dte : null;
  const annualizedCarryPct =
    dte !== null && dte >= 0.5 ? Number(((basisPct * 365) / dte).toFixed(1)) : null;
  const regime: 'PREMIUM' | 'DISCOUNT' | 'FAIR' =
    basisPct > 0.08 ? 'PREMIUM' : basisPct < -0.08 ? 'DISCOUNT' : 'FAIR';

  return {
    atmStrike: atmRow.strike,
    callLtp: ce,
    putLtp: pe,
    spotPrice: snapshot.spotPrice,
    syntheticFuture,
    basis,
    basisPct,
    annualizedCarryPct,
    regime,
  };
}

export interface IvSkewPoint {
  strike: number;
  moneynessPct: number;
  callIv: number;
  putIv: number;
  avgIv: number;
  isAtm: boolean;
}

export interface IvSkewAnalysis {
  points: IvSkewPoint[];
  atmIv: number;
  otmPutIv: number | null;
  otmCallIv: number | null;
  skewSpread: number; // otmPutIv - otmCallIv (+ve = Put protection expensive / crash fear)
  skewRegime: 'PUT_SKEW' | 'CALL_SKEW' | 'BALANCED';
  skewSummary: string;
}

export function computeIvSkewAnalysis(
  snapshot: OptionChainSnapshot | null,
): IvSkewAnalysis | null {
  if (!snapshot || !snapshot.strikes?.length || snapshot.spotPrice <= 0) return null;
  const sorted = [...snapshot.strikes].sort((a, b) => a.strike - b.strike);
  const atmIdx = Math.max(
    0,
    sorted.findIndex((r) => r.isAtm),
  );
  const windowRows = sorted.slice(Math.max(0, atmIdx - 10), Math.min(sorted.length, atmIdx + 11));
  const points: IvSkewPoint[] = [];

  for (const r of windowRows) {
    const cIv = Number(r.call?.iv ?? 0);
    const pIv = Number(r.put?.iv ?? 0);
    if ((!Number.isFinite(cIv) || cIv <= 0) && (!Number.isFinite(pIv) || pIv <= 0)) continue;
    const validC = Number.isFinite(cIv) && cIv > 0 ? cIv : pIv;
    const validP = Number.isFinite(pIv) && pIv > 0 ? pIv : cIv;
    points.push({
      strike: r.strike,
      moneynessPct: Number((((r.strike - snapshot.spotPrice) / snapshot.spotPrice) * 100).toFixed(2)),
      callIv: Number(validC.toFixed(2)),
      putIv: Number(validP.toFixed(2)),
      avgIv: Number(((validC + validP) * 0.5).toFixed(2)),
      isAtm: r.isAtm,
    });
  }
  if (points.length < 3) return null;

  const atmPt = points.find((p) => p.isAtm) ?? points[Math.floor(points.length / 2)];
  const pIdx = points.indexOf(atmPt);
  const otmPutPt = points[Math.max(0, pIdx - 3)] ?? null;
  const otmCallPt = points[Math.min(points.length - 1, pIdx + 3)] ?? null;
  const otmPutIv = otmPutPt && otmPutPt !== atmPt ? otmPutPt.putIv : null;
  const otmCallIv = otmCallPt && otmCallPt !== atmPt ? otmCallPt.callIv : null;
  const skewSpread =
    otmPutIv !== null && otmCallIv !== null ? Number((otmPutIv - otmCallIv).toFixed(2)) : 0;

  const skewRegime: 'PUT_SKEW' | 'CALL_SKEW' | 'BALANCED' =
    skewSpread >= 1.5 ? 'PUT_SKEW' : skewSpread <= -1.5 ? 'CALL_SKEW' : 'BALANCED';
  const skewSummary =
    skewRegime === 'PUT_SKEW'
      ? 'Put Skew Elevated — OTM Puts priced richer than Calls (Put Credit Spreads favored)'
      : skewRegime === 'CALL_SKEW'
        ? 'Call Skew Elevated — Upside Calls priced richer than Puts (Call Credit / Ratio Spreads favored)'
        : 'Balanced Volatility Smile — Symmetric IV across OTM Calls & Puts';

  return {
    points,
    atmIv: atmPt.avgIv,
    otmPutIv,
    otmCallIv,
    skewSpread,
    skewRegime,
    skewSummary,
  };
}

export interface IvRankPercentileSummary {
  currentAtmIv: number;
  currentHv: number;
  ivVsHvSpread: number; // +ve = IV trading rich vs realized vol
  ivRank: number; // 0..100
  ivPercentile: number; // 0..100
  volLow: number;
  volHigh: number;
  sampleCount: number;
  regime: 'CHEAP_BUY' | 'EXPENSIVE_SELL' | 'NEUTRAL';
  regimeLabel: string;
}

/**
 * Computes honest IV Rank & IV Percentile by benchmarking live ATM IV against
 * rolling annualized Realized Volatility (HV) computed from real historical Spot candles.
 */
export function computeIvRankPercentile(
  currentAtmIv: number,
  spotCandles: readonly CanonicalCandle[],
  isNse: boolean,
): IvRankPercentileSummary | null {
  if (!Number.isFinite(currentAtmIv) || currentAtmIv <= 0) return null;
  const valid = spotCandles
    .filter((c) => Number.isFinite(c.close) && c.close > 0 && Number.isFinite(c.openTimeMs))
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  if (valid.length < 18) return null;

  // Estimate annualization factor directly from median bar spacing (supports 1D, 1h, 15m cleanly)
  const diffs: number[] = [];
  for (let i = 1; i < Math.min(valid.length, 30); i += 1) {
    const dt = valid[i].openTimeMs - valid[i - 1].openTimeMs;
    if (dt > 0) diffs.push(dt);
  }
  diffs.sort((a, b) => a - b);
  const medDtMs = diffs.length > 0 ? diffs[Math.floor(diffs.length / 2)] : 86_400_000;
  const tradingDaysPerYear = isNse ? 252 : 365;
  const sessionHoursPerDay = isNse ? 6.25 : 24;
  const barsPerYear =
    medDtMs >= 18 * 3_600_000
      ? tradingDaysPerYear
      : Math.max(tradingDaysPerYear, tradingDaysPerYear * ((sessionHoursPerDay * 3_600_000) / Math.max(60_000, medDtMs)));

  const logReturns: number[] = [];
  for (let i = 1; i < valid.length; i += 1) {
    logReturns.push(Math.log(valid[i].close / valid[i - 1].close));
  }
  const win = Math.min(14, Math.max(6, Math.floor(logReturns.length / 3)));
  const hvSamples: number[] = [];
  for (let i = win; i <= logReturns.length; i += 1) {
    const slice = logReturns.slice(i - win, i);
    const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
    const variance =
      slice.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / Math.max(1, slice.length - 1);
    const annVolPct = Math.sqrt(Math.max(0, variance) * barsPerYear) * 100;
    if (Number.isFinite(annVolPct) && annVolPct > 1 && annVolPct < 300) {
      hvSamples.push(annVolPct);
    }
  }
  if (hvSamples.length < 4) return null;

  const currentHv = hvSamples[hvSamples.length - 1];
  const volLow = Math.min(...hvSamples);
  const volHigh = Math.max(...hvSamples);
  const range = Math.max(0.5, volHigh - volLow);
  const ivRank = Math.max(0, Math.min(100, ((currentAtmIv - volLow) / range) * 100));
  const belowCount = hvSamples.filter((v) => v <= currentAtmIv).length;
  const ivPercentile = Math.max(0, Math.min(100, (belowCount / hvSamples.length) * 100));
  const ivVsHvSpread = currentAtmIv - currentHv;

  const regime: 'CHEAP_BUY' | 'EXPENSIVE_SELL' | 'NEUTRAL' =
    ivPercentile >= 70 ? 'EXPENSIVE_SELL' : ivPercentile <= 30 ? 'CHEAP_BUY' : 'NEUTRAL';
  const regimeLabel =
    regime === 'EXPENSIVE_SELL'
      ? 'High IV (Rich) · Option Selling / Credit Spreads Favored'
      : regime === 'CHEAP_BUY'
        ? 'Low IV (Cheap) · Option Buying / Debit Spreads Favored'
        : 'Moderate IV · Balanced Directional or Neutral Spreads';

  return {
    currentAtmIv: Number(currentAtmIv.toFixed(2)),
    currentHv: Number(currentHv.toFixed(2)),
    ivVsHvSpread: Number(ivVsHvSpread.toFixed(2)),
    ivRank: Number(ivRank.toFixed(1)),
    ivPercentile: Number(ivPercentile.toFixed(1)),
    volLow: Number(volLow.toFixed(2)),
    volHigh: Number(volHigh.toFixed(2)),
    sampleCount: hvSamples.length,
    regime,
    regimeLabel,
  };
}

export interface WindowOiStrikeBar {
  strike: number;
  isAtm: boolean;
  ceWindowChg: number;
  peWindowChg: number;
  netPutMinusCallChg: number;
}

export interface WindowOiChangeResult {
  windowMin: 15 | 30 | 60;
  actualSpanMin: number;
  hasWindowData: boolean;
  bars: WindowOiStrikeBar[];
  totalCeChg: number;
  totalPeChg: number;
  dominantSide: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

/**
 * Computes strike-wise OI Change over the last 15m / 30m / 60m using recorded intraday snapshots.
 */
export function computeWindowOiChangeStrikes(
  history: readonly TrendingOiPoint[],
  windowMin: 15 | 30 | 60,
  snapshot: OptionChainSnapshot | null,
): WindowOiChangeResult {
  const validPts = history.filter((p) => p.perStrikeOi && Object.keys(p.perStrikeOi).length > 0);
  if (validPts.length < 2) {
    return {
      windowMin,
      actualSpanMin: 0,
      hasWindowData: false,
      bars: [],
      totalCeChg: 0,
      totalPeChg: 0,
      dominantSide: 'NEUTRAL',
    };
  }
  const latest = validPts[validPts.length - 1];
  const targetTs = latest.tsMs - windowMin * 60_000;
  let baseline = validPts[0];
  let bestDiff = Infinity;
  for (let i = 0; i < validPts.length - 1; i += 1) {
    const diff = Math.abs(validPts[i].tsMs - targetTs);
    if (diff < bestDiff) {
      bestDiff = diff;
      baseline = validPts[i];
    }
  }
  const actualSpanMin = Math.max(1, Math.round((latest.tsMs - baseline.tsMs) / 60_000));
  const atmStrike =
    snapshot?.strikes?.find((r) => r.isAtm)?.strike ??
    (latest.spotPrice > 0 ? latest.spotPrice : 0);

  const strikeKeys = Object.keys(latest.perStrikeOi || {})
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);

  let totalCeChg = 0;
  let totalPeChg = 0;
  const bars: WindowOiStrikeBar[] = strikeKeys.map((strike) => {
    const cur = latest.perStrikeOi?.[String(strike)];
    const prev = baseline.perStrikeOi?.[String(strike)];
    const ceWindowChg = Math.round((cur?.ceOi ?? 0) - (prev?.ceOi ?? cur?.ceOi ?? 0));
    const peWindowChg = Math.round((cur?.peOi ?? 0) - (prev?.peOi ?? cur?.peOi ?? 0));
    totalCeChg += ceWindowChg;
    totalPeChg += peWindowChg;
    return {
      strike,
      isAtm: Math.abs(strike - atmStrike) < 1e-6,
      ceWindowChg,
      peWindowChg,
      netPutMinusCallChg: peWindowChg - ceWindowChg,
    };
  });

  const net = totalPeChg - totalCeChg;
  const denom = Math.max(1, Math.abs(totalPeChg) + Math.abs(totalCeChg));
  const dominantSide: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    net / denom >= 0.1 ? 'BULLISH' : net / denom <= -0.1 ? 'BEARISH' : 'NEUTRAL';

  return {
    windowMin,
    actualSpanMin,
    hasWindowData: true,
    bars,
    totalCeChg,
    totalPeChg,
    dominantSide,
  };
}

/**
 * Generates an accurate Black-Scholes simulated Option Chain snapshot at a historical
 * Spot candle timestamp for the Historical Bar Replay Option Simulator (StockMock / Opstra style).
 */
export function synthesizeReplayOptionChainSnapshot(params: {
  underlying: string;
  spotPrice: number;
  barTimeMs: number;
  dteDays: number;
  baseAtmIvPct: number;
  strikeStep: number;
  lotSize: number;
  isNse: boolean;
  expiryCode?: string;
  halfStrikeCount?: number;
}): OptionChainSnapshot {
  const {
    underlying,
    spotPrice,
    barTimeMs,
    dteDays,
    baseAtmIvPct,
    strikeStep,
    lotSize,
    isNse,
    expiryCode = 'SIM-EXP',
    halfStrikeCount = 8,
  } = params;

  const safeSpot = Math.max(1, spotPrice);
  const safeStep = Math.max(0.5, strikeStep);
  const atmStrike = Math.round(safeSpot / safeStep) * safeStep;
  const tYears = Math.max(1 / (365 * 24), dteDays / 365);
  const riskFreeRate = isNse ? 0.065 : 0.04;
  const cleanUnd = underlying.toUpperCase();

  const strikes: OptionStrikeRow[] = [];
  for (let offset = -halfStrikeCount; offset <= halfStrikeCount; offset += 1) {
    const strike = Number((atmStrike + offset * safeStep).toFixed(safeStep < 1 ? 2 : 0));
    if (strike <= 0) continue;
    // Realistic volatility smile: OTM Puts carry steeper IV skew than OTM Calls
    const skewBump = offset < 0 ? Math.abs(offset) * 0.42 : offset * 0.22;
    const ivPct = Math.max(4, Number((baseAtmIvPct + skewBump).toFixed(2)));
    const ceG = bsPriceAndGreeks(safeSpot, strike, tYears, ivPct, 'CALL', riskFreeRate);
    const peG = bsPriceAndGreeks(safeSpot, strike, tYears, ivPct + (offset < 0 ? 0.3 : 0), 'PUT', riskFreeRate);

    const ceLtp = Number(Math.max(0.05, ceG.price).toFixed(2));
    const peLtp = Number(Math.max(0.05, peG.price).toFixed(2));
    const ceSpread = Math.max(0.05, Number((ceLtp * 0.006).toFixed(2)));
    const peSpread = Math.max(0.05, Number((peLtp * 0.006).toFixed(2)));

    strikes.push({
      strike,
      isAtm: Math.abs(strike - atmStrike) < 1e-6,
      distanceFromSpotPct: Number((((strike - safeSpot) / safeSpot) * 100).toFixed(2)),
      call: {
        symbol: isNse ? `NSE:${cleanUnd}SIM${strike}CE` : `${cleanUnd}-SIM-${strike}-C`,
        strike,
        side: 'CALL',
        expiry: expiryCode,
        expiryDateFormatted: expiryCode,
        dte: Number(dteDays.toFixed(2)),
        ltp: ceLtp,
        bid: Number(Math.max(0.05, ceLtp - ceSpread * 0.5).toFixed(2)),
        ask: Number((ceLtp + ceSpread * 0.5).toFixed(2)),
        oi: 0,
        oiChange: 0,
        oiChangePct: 0,
        volume: 0,
        iv: ivPct,
        delta: Number(ceG.delta.toFixed(4)),
        gamma: Number(ceG.gamma.toFixed(6)),
        theta: Number(ceG.thetaPerDay.toFixed(2)),
        vega: Number(ceG.vega.toFixed(2)),
        isItm: strike < safeSpot,
      },
      put: {
        symbol: isNse ? `NSE:${cleanUnd}SIM${strike}PE` : `${cleanUnd}-SIM-${strike}-P`,
        strike,
        side: 'PUT',
        expiry: expiryCode,
        expiryDateFormatted: expiryCode,
        dte: Number(dteDays.toFixed(2)),
        ltp: peLtp,
        bid: Number(Math.max(0.05, peLtp - peSpread * 0.5).toFixed(2)),
        ask: Number((peLtp + peSpread * 0.5).toFixed(2)),
        oi: 0,
        oiChange: 0,
        oiChangePct: 0,
        volume: 0,
        iv: Number((ivPct + (offset < 0 ? 0.3 : 0)).toFixed(2)),
        delta: Number(peG.delta.toFixed(4)),
        gamma: Number(peG.gamma.toFixed(6)),
        theta: Number(peG.thetaPerDay.toFixed(2)),
        vega: Number(peG.vega.toFixed(2)),
        isItm: strike > safeSpot,
      },
    });
  }

  return {
    underlying: cleanUnd,
    provider: isNse ? 'NSE' : 'COINDCX',
    exchange: isNse ? 'NSE · REPLAY SIM' : 'CRYPTO · REPLAY SIM',
    spotPrice: Number(safeSpot.toFixed(2)),
    spotChange24hPct: 0,
    status: 'LIVE',
    statusReason: 'Historical Bar Replay Black-Scholes Option Simulator',
    coverageStatus: 'FULL',
    availableExpiries: [expiryCode],
    availableExpiriesMeta: [{ code: expiryCode, formatted: expiryCode, dte: Number(dteDays.toFixed(2)) }],
    selectedExpiry: expiryCode,
    dte: Number(dteDays.toFixed(2)),
    strikes,
    totalCallOi: 0,
    totalPutOi: 0,
    pcrRatio: 1,
    maxPainStrike: atmStrike,
    contractMultiplier: lotSize,
    quoteCurrency: isNse ? 'INR' : 'USD',
    updatedAtMs: barTimeMs,
    source: 'HISTORICAL_REPLAY_SIM',
    dataProvenance: 'EXCHANGE_REAL',
  };
}

export type BuyerVerdictKind = 'GOOD_BUY' | 'QUICK_SCALP' | 'THETA_TRAP';

export interface BuyerScenarioRow {
  id: 'favorable' | 'flat' | 'adverse';
  label: string;
  spotTarget: number;
  spotMovePts: number;
  holdHours: number;
  projectedOptionPrice: number;
  netPnl: number;
  roiPct: number;
}

export interface OptionBuyerDecayAnalysis {
  side: 'CALL' | 'PUT';
  action: 'BUY' | 'SELL';
  strike: number;
  spotPrice: number;
  ltp: number;
  lots: number;
  lotSize: number;
  totalQty: number;
  capitalRequired: number;
  dteDays: number;
  ivPct: number;
  delta: number;
  thetaPerDay: number;
  vega: number;
  roundTripCharges: number;
  chargesPerUnit: number;
  expiryBreakeven: number;
  expiryMovePts: number;
  expiryMovePct: number;
  withinOneSd: boolean | null;
  intraday1hBreakeven: number;
  intraday1hMovePts: number;
  hourlyDecayPerUnit: number;
  hourlyDecayTotal: number;
  eodHoursLeft: number;
  eodDecayPerUnit: number;
  eodDecayTotal: number;
  eodDecayPct: number;
  overnightDecayPerUnit: number;
  overnightDecayTotal: number;
  overnightDecayPct: number;
  ivCrush2PctTotal: number;
  survivalPtsPerHour: number;
  verdict: BuyerVerdictKind;
  verdictLabel: string;
  verdictColor: string;
  verdictReason: string;
  scenarios: BuyerScenarioRow[];
}

function getHoursUntilSessionClose(isNse: boolean, nowMs = Date.now()): number {
  if (!isNse) return 6;
  const ist = new Date(nowMs + 19_800_000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const closeMins = 15 * 60 + 30;
  const openMins = 9 * 60 + 15;
  if (mins >= openMins && mins < closeMins) {
    return Math.max(0.5, Number(((closeMins - mins) / 60).toFixed(2)));
  }
  return 6.25;
}

function roundNiceSpotMove(spot: number, pct: number, isNse: boolean): number {
  const raw = spot * pct;
  if (isNse) {
    if (spot >= 40_000) return Math.max(100, Math.round(raw / 50) * 50);
    if (spot >= 15_000) return Math.max(50, Math.round(raw / 25) * 25);
    if (spot >= 2_000) return Math.max(15, Math.round(raw / 5) * 5);
    if (spot >= 500) return Math.max(5, Math.round(raw / 2) * 2);
    return Math.max(1, Number(raw.toFixed(1)));
  }
  if (spot >= 20_000) return Math.max(250, Math.round(raw / 50) * 50);
  if (spot >= 1_000) return Math.max(20, Math.round(raw / 5) * 5);
  return Math.max(0.5, Number(raw.toFixed(2)));
}

/**
 * Anchors Black-Scholes forward price shifts to the actual live market LTP (`t=0`)
 * so projected decay, IV crush, and What-If scenarios never suffer model-vs-market drift.
 */
function projectAnchoredOptionPrice(params: {
  spotNow: number;
  spotTarget: number;
  strike: number;
  side: 'CALL' | 'PUT';
  ltpNow: number;
  tNowYears: number;
  tTargetYears: number;
  ivNowPct: number;
  ivTargetPct: number;
  r: number;
}): number {
  const { spotNow, spotTarget, strike, side, ltpNow, tNowYears, tTargetYears, ivNowPct, ivTargetPct, r } = params;
  const bsNow = bsPriceAndGreeks(spotNow, strike, tNowYears, ivNowPct, side, r).price;
  const bsTarget = bsPriceAndGreeks(spotTarget, strike, tTargetYears, ivTargetPct, side, r).price;
  const intrinsicTarget =
    side === 'CALL' ? Math.max(0, spotTarget - strike) : Math.max(0, strike - spotTarget);
  if (tTargetYears <= 1e-6) {
    return Number(Math.max(0.05, intrinsicTarget).toFixed(2));
  }
  // Preserve exact ratio of market time-value to BS time-value when BS > 0
  const marketTv = Math.max(0, ltpNow - (side === 'CALL' ? Math.max(0, spotNow - strike) : Math.max(0, strike - spotNow)));
  const bsTvNow = Math.max(0, bsNow - (side === 'CALL' ? Math.max(0, spotNow - strike) : Math.max(0, strike - spotNow)));
  const bsTvTarget = Math.max(0, bsTarget - intrinsicTarget);
  const projected =
    bsTvNow > 0.05
      ? intrinsicTarget + bsTvTarget * Math.min(2.2, Math.max(0.35, marketTv / bsTvNow))
      : Math.max(intrinsicTarget, ltpNow + (bsTarget - bsNow));
  return Number(Math.max(0.05, projected).toFixed(2));
}

/**
 * Computes institutional-grade Buyer Decay & Breakeven X-Ray:
 *  - Exact round-trip charges + Net Expiry Breakeven + Intraday 1h Breakeven
 *  - Exact 1h / Today Close (EOD) / Tomorrow Open Theta Decay + IV -2% Crush impact
 *  - Break-Even Survival Speed (Spot pts/hr needed just to offset time decay)
 *  - 3-Row What-If Scenario Table + Traffic-Light Verdict (GOOD_BUY / QUICK_SCALP / THETA_TRAP)
 */
export function analyzeOptionBuyerDecayAndBreakeven(params: {
  spotPrice: number;
  strike: number;
  side: 'CALL' | 'PUT';
  action?: 'BUY' | 'SELL';
  ltp: number;
  ivPct?: number;
  dteDays?: number;
  lotSize: number;
  lots?: number;
  isNse: boolean;
  oneSdMove?: number | null;
  deltaOverride?: number;
  thetaOverride?: number;
  nowMs?: number;
}): OptionBuyerDecayAnalysis | null {
  const {
    spotPrice,
    strike,
    side,
    action = 'BUY',
    ltp,
    lotSize,
    isNse,
    oneSdMove = null,
    nowMs = Date.now(),
  } = params;

  if (!Number.isFinite(spotPrice) || spotPrice <= 0 || !Number.isFinite(strike) || strike <= 0) {
    return null;
  }
  if (!Number.isFinite(ltp) || ltp <= 0) return null;

  const lots = Math.max(1, Math.round(Number.isFinite(params.lots) ? params.lots! : 1));
  const safeLotSize = Math.max(1e-6, lotSize);
  const totalQty = lots * safeLotSize;
  const dteDays =
    typeof params.dteDays === 'number' && Number.isFinite(params.dteDays) && params.dteDays > 0
      ? Math.max(0.15, params.dteDays)
      : 1;
  const ivPct =
    typeof params.ivPct === 'number' && Number.isFinite(params.ivPct) && params.ivPct > 1
      ? params.ivPct
      : isNse
        ? 15
        : 50;
  const r = isNse ? 0.065 : 0.04;
  const tNowYears = dteDays / 365;
  const bsNow = bsPriceAndGreeks(spotPrice, strike, tNowYears, ivPct, side, r);

  const delta =
    typeof params.deltaOverride === 'number' &&
    Number.isFinite(params.deltaOverride) &&
    Math.abs(params.deltaOverride) > 0.001 &&
    Math.abs(params.deltaOverride) <= 1
      ? params.deltaOverride
      : bsNow.delta;
  const absDelta = Math.max(0.02, Math.abs(delta));
  const thetaPerDay =
    typeof params.thetaOverride === 'number' && Number.isFinite(params.thetaOverride) && params.thetaOverride < 0
      ? params.thetaOverride
      : bsNow.thetaPerDay;

  // Round-trip (Entry + Exit) exact broker/exchange charges
  const entryChg = estimateOptionCharges(
    [{ id: 'e', action, side, strike, lots, premium: ltp, iv: ivPct, enabled: true }],
    safeLotSize,
    isNse,
    spotPrice,
  ).totalCharges;
  const exitChg = estimateOptionCharges(
    [{ id: 'x', action: action === 'BUY' ? 'SELL' : 'BUY', side, strike, lots, premium: ltp, iv: ivPct, enabled: true }],
    safeLotSize,
    isNse,
    spotPrice,
  ).totalCharges;
  const roundTripCharges = Number((entryChg + exitChg).toFixed(2));
  const chargesPerUnit = roundTripCharges / totalQty;

  // Net Expiry Breakeven (inclusive of round-trip charges)
  const netCostPerUnit = action === 'BUY' ? ltp + chargesPerUnit : Math.max(0, ltp - chargesPerUnit);
  const expiryBreakeven =
    side === 'CALL'
      ? Number((strike + netCostPerUnit).toFixed(2))
      : Number(Math.max(0, strike - netCostPerUnit).toFixed(2));
  const expiryMovePts = Number((expiryBreakeven - spotPrice).toFixed(2));
  const expiryMovePct = Number(((expiryMovePts / spotPrice) * 100).toFixed(2));
  const withinOneSd =
    typeof oneSdMove === 'number' && Number.isFinite(oneSdMove) && oneSdMove > 0
      ? Math.abs(expiryMovePts) <= oneSdMove
      : null;

  // Time-step decay projections (Spot flat, IV flat)
  const tAfter1h = Math.max(0, tNowYears - 1 / (365 * 24));
  const eodHoursLeft = Math.min(getHoursUntilSessionClose(isNse, nowMs), dteDays * 24);
  const tAfterEod = Math.max(0, tNowYears - eodHoursLeft / (365 * 24));
  const tAfter1Day = Math.max(0, tNowYears - 1 / 365);

  const pxAfter1h = projectAnchoredOptionPrice({
    spotNow: spotPrice,
    spotTarget: spotPrice,
    strike,
    side,
    ltpNow: ltp,
    tNowYears,
    tTargetYears: tAfter1h,
    ivNowPct: ivPct,
    ivTargetPct: ivPct,
    r,
  });
  const pxAfterEod = projectAnchoredOptionPrice({
    spotNow: spotPrice,
    spotTarget: spotPrice,
    strike,
    side,
    ltpNow: ltp,
    tNowYears,
    tTargetYears: tAfterEod,
    ivNowPct: ivPct,
    ivTargetPct: ivPct,
    r,
  });
  const pxAfter1Day = projectAnchoredOptionPrice({
    spotNow: spotPrice,
    spotTarget: spotPrice,
    strike,
    side,
    ltpNow: ltp,
    tNowYears,
    tTargetYears: tAfter1Day,
    ivNowPct: ivPct,
    ivTargetPct: ivPct,
    r,
  });
  const pxAfterIvCrush = projectAnchoredOptionPrice({
    spotNow: spotPrice,
    spotTarget: spotPrice,
    strike,
    side,
    ltpNow: ltp,
    tNowYears,
    tTargetYears: tNowYears,
    ivNowPct: ivPct,
    ivTargetPct: Math.max(2, ivPct - 2),
    r,
  });

  // Positive magnitude = decay loss for Buyer (or Theta income for Seller)
  const rawHourlyDecay = Math.max(0, ltp - pxAfter1h);
  const fallbackHourly = Math.max(0, Math.abs(thetaPerDay) / (isNse ? 6.25 : 24));
  const hourlyDecayPerUnit = Number(Math.min(ltp, rawHourlyDecay > 0.005 ? rawHourlyDecay : fallbackHourly).toFixed(2));
  const eodDecayPerUnit = Number(Math.min(ltp, Math.max(hourlyDecayPerUnit, ltp - pxAfterEod)).toFixed(2));
  const overnightDecayPerUnit = Number(Math.min(ltp, Math.max(eodDecayPerUnit, ltp - pxAfter1Day)).toFixed(2));
  const ivCrush2PctPerUnit = Math.max(0, ltp - pxAfterIvCrush);

  const signForAction = action === 'BUY' ? -1 : 1;
  const hourlyDecayTotal = Number((signForAction * hourlyDecayPerUnit * totalQty).toFixed(2));
  const eodDecayTotal = Number((signForAction * eodDecayPerUnit * totalQty).toFixed(2));
  const overnightDecayTotal = Number((signForAction * overnightDecayPerUnit * totalQty).toFixed(2));
  const ivCrush2PctTotal = Number((signForAction * ivCrush2PctPerUnit * totalQty).toFixed(2));

  const eodDecayPct = Number(((eodDecayPerUnit / ltp) * 100).toFixed(1));
  const overnightDecayPct = Number(((overnightDecayPerUnit / ltp) * 100).toFixed(1));

  // Intraday 1h Breakeven: exact spot points needed after 1h to cover hourly decay + round-trip charges
  const dirSign = side === 'CALL' ? 1 : -1;
  const survivalPtsPerHour = Number((hourlyDecayPerUnit / absDelta).toFixed(1));
  const intraday1hMoveMag = (hourlyDecayPerUnit + chargesPerUnit) / absDelta;
  const intraday1hMovePts = Number((dirSign * intraday1hMoveMag).toFixed(1));
  const intraday1hBreakeven = Number((spotPrice + intraday1hMovePts).toFixed(2));

  // 3-Row What-If Scenario Table
  const moveStep = roundNiceSpotMove(spotPrice, isNse ? 0.004 : 0.01, isNse);
  const capitalRequired = Number((ltp * totalQty).toFixed(2));
  const makeScenario = (
    id: BuyerScenarioRow['id'],
    label: string,
    spotMovePts: number,
    holdHours: number,
  ): BuyerScenarioRow => {
    const spotTarget = Math.max(0.05, Number((spotPrice + spotMovePts).toFixed(2)));
    const tTarget = Math.max(0, tNowYears - holdHours / (365 * 24));
    const projPx = projectAnchoredOptionPrice({
      spotNow: spotPrice,
      spotTarget,
      strike,
      side,
      ltpNow: ltp,
      tNowYears,
      tTargetYears: tTarget,
      ivNowPct: ivPct,
      ivTargetPct: ivPct,
      r,
    });
    const gross = action === 'BUY' ? (projPx - ltp) * totalQty : (ltp - projPx) * totalQty;
    const netPnl = Number((gross - roundTripCharges).toFixed(2));
    const roiPct = capitalRequired > 0 ? Number(((netPnl / capitalRequired) * 100).toFixed(1)) : 0;
    return {
      id,
      label,
      spotTarget,
      spotMovePts,
      holdHours,
      projectedOptionPrice: projPx,
      netPnl,
      roiPct,
    };
  };

  const favMove = dirSign * moveStep;
  const advMove = -dirSign * moveStep;
  const scenarios: BuyerScenarioRow[] = [
    makeScenario(
      'favorable',
      `Spot ${favMove > 0 ? '+' : ''}${favMove} (1h)`,
      favMove,
      1,
    ),
    makeScenario('flat', 'Spot Flat (2h decay)', 0, 2),
    makeScenario(
      'adverse',
      `Spot ${advMove > 0 ? '+' : ''}${advMove} (1h)`,
      advMove,
      1,
    ),
  ];

  // Buyer Safety Verdict (Traffic-Light)
  let verdict: BuyerVerdictKind = 'GOOD_BUY';
  let verdictLabel = action === 'BUY' ? 'GOOD BUY' : 'BALANCED SELL';
  let verdictColor = '#10B981';
  let verdictReason = `Strong Delta (${absDelta.toFixed(2)}) with controlled ${overnightDecayPct.toFixed(0)}%/day decay.`;

  if (action === 'BUY') {
    const outside1Sd =
      typeof oneSdMove === 'number' && oneSdMove > 0 && Math.abs(expiryMovePts) > oneSdMove * 1.1;
    if (absDelta < 0.25 || overnightDecayPct >= 28 || outside1Sd) {
      verdict = 'THETA_TRAP';
      verdictLabel = 'THETA TRAP';
      verdictColor = '#F43F5E';
      verdictReason =
        absDelta < 0.25
          ? `Low Delta (${absDelta.toFixed(2)}) OTM — needs fast ${Math.abs(expiryMovePts).toFixed(0)} pt move to survive decay.`
          : outside1Sd
            ? `Breakeven (${Math.abs(expiryMovePts).toFixed(0)} pts) lies outside ±1 SD expected move.`
            : `Heavy ${overnightDecayPct.toFixed(0)}%/day time decay eats premium rapidly if Spot pauses.`;
    } else if (absDelta < 0.42 || overnightDecayPct >= 18 || dteDays <= 1.5) {
      verdict = 'QUICK_SCALP';
      verdictLabel = 'QUICK SCALP ONLY';
      verdictColor = '#F59E0B';
      verdictReason = `Elevated decay (${overnightDecayPct.toFixed(0)}%/day) — best for momentum scalps, avoid long sideways hold.`;
    }
  } else {
    if (absDelta >= 0.45 && overnightDecayPct >= 12) {
      verdict = 'GOOD_BUY';
      verdictLabel = 'HIGH THETA EDGE';
      verdictColor = '#10B981';
      verdictReason = `Collects ${Math.abs(hourlyDecayTotal).toFixed(0)}/hr decay; watch gamma risk near expiry.`;
    } else if (absDelta < 0.2) {
      verdict = 'QUICK_SCALP';
      verdictLabel = 'LOW PREMIUM OTM';
      verdictColor = '#F59E0B';
      verdictReason = `High PoP cushion (${Math.abs(expiryMovePts).toFixed(0)} pts), small net credit after charges.`;
    }
  }

  return {
    side,
    action,
    strike,
    spotPrice,
    ltp,
    lots,
    lotSize: safeLotSize,
    totalQty,
    capitalRequired,
    dteDays,
    ivPct,
    delta: Number(delta.toFixed(3)),
    thetaPerDay: Number(thetaPerDay.toFixed(2)),
    vega: Number(bsNow.vega.toFixed(2)),
    roundTripCharges,
    chargesPerUnit: Number(chargesPerUnit.toFixed(2)),
    expiryBreakeven,
    expiryMovePts,
    expiryMovePct,
    withinOneSd,
    intraday1hBreakeven,
    intraday1hMovePts,
    hourlyDecayPerUnit,
    hourlyDecayTotal,
    eodHoursLeft,
    eodDecayPerUnit,
    eodDecayTotal,
    eodDecayPct,
    overnightDecayPerUnit,
    overnightDecayTotal,
    overnightDecayPct,
    ivCrush2PctTotal,
    survivalPtsPerHour,
    verdict,
    verdictLabel,
    verdictColor,
    verdictReason,
    scenarios,
  };
}

export interface BestStrikeComparisonRow {
  strike: number;
  symbol: string;
  moneynessTag: 'ITM' | 'ATM' | 'OTM';
  ltp: number;
  delta: number;
  ivPct: number;
  capitalRequired: number;
  hourlyDecayTotal: number;
  projectedNetPnl: number;
  projectedRoiPct: number;
  expiryMovePts: number;
  verdict: BuyerVerdictKind;
  isRecommended: boolean;
}

/**
 * Compares 5 real strikes around ATM (2 ITM, ATM, 2 OTM) for a trader's expected Spot move
 * and holding duration to highlight the strike with the best net ROI without falling into a Theta Trap.
 */
export function findBestOptionBuyStrikes(params: {
  snapshot: OptionChainSnapshot | null;
  side: 'CALL' | 'PUT';
  targetMovePts: number;
  holdHours: number;
  lots: number;
  lotSize: number;
  isNse: boolean;
}): BestStrikeComparisonRow[] {
  const { snapshot, side, targetMovePts, holdHours, lots, lotSize, isNse } = params;
  if (!snapshot || !snapshot.strikes?.length || snapshot.spotPrice <= 0) return [];
  const spot = snapshot.spotPrice;
  const sorted = [...snapshot.strikes].sort((a, b) => a.strike - b.strike);
  let atmIdx = sorted.findIndex((r) => r.isAtm);
  if (atmIdx < 0) {
    let bestD = Infinity;
    sorted.forEach((r, idx) => {
      const d = Math.abs(r.strike - spot);
      if (d < bestD) {
        bestD = d;
        atmIdx = idx;
      }
    });
  }
  if (atmIdx < 0) return [];

  const windowRows = sorted.slice(Math.max(0, atmIdx - 2), Math.min(sorted.length, atmIdx + 3));
  const dirSign = side === 'CALL' ? 1 : -1;
  const signedMove = dirSign * Math.abs(targetMovePts);
  const targetSpot = Math.max(0.05, spot + signedMove);
  const dteDays = typeof snapshot.dte === 'number' && snapshot.dte > 0 ? Math.max(0.2, snapshot.dte) : 1;
  const tNow = dteDays / 365;
  const tTarget = Math.max(0, tNow - Math.max(0.25, holdHours) / (365 * 24));
  const r = isNse ? 0.065 : 0.04;
  const expBand = computeExpectedMoveBand(snapshot);

  const raw: BestStrikeComparisonRow[] = [];
  for (const row of windowRows) {
    const leg = side === 'CALL' ? row.call : row.put;
    if (!leg || !Number.isFinite(leg.ltp) || leg.ltp <= 0) continue;
    const xray = analyzeOptionBuyerDecayAndBreakeven({
      spotPrice: spot,
      strike: row.strike,
      side,
      action: 'BUY',
      ltp: leg.ltp,
      ivPct: leg.iv,
      dteDays,
      lotSize,
      lots,
      isNse,
      oneSdMove: expBand?.oneSdMove ?? null,
      deltaOverride: leg.delta,
      thetaOverride: leg.theta,
    });
    if (!xray) continue;

    const projPx = projectAnchoredOptionPrice({
      spotNow: spot,
      spotTarget: targetSpot,
      strike: row.strike,
      side,
      ltpNow: leg.ltp,
      tNowYears: tNow,
      tTargetYears: tTarget,
      ivNowPct: xray.ivPct,
      ivTargetPct: xray.ivPct,
      r,
    });
    const projectedNetPnl = Number(((projPx - leg.ltp) * xray.totalQty - xray.roundTripCharges).toFixed(2));
    const projectedRoiPct =
      xray.capitalRequired > 0 ? Number(((projectedNetPnl / xray.capitalRequired) * 100).toFixed(1)) : 0;

    const moneynessTag: 'ITM' | 'ATM' | 'OTM' = row.isAtm
      ? 'ATM'
      : side === 'CALL'
        ? row.strike < spot
          ? 'ITM'
          : 'OTM'
        : row.strike > spot
          ? 'ITM'
          : 'OTM';

    raw.push({
      strike: row.strike,
      symbol: leg.symbol,
      moneynessTag,
      ltp: leg.ltp,
      delta: xray.delta,
      ivPct: xray.ivPct,
      capitalRequired: xray.capitalRequired,
      hourlyDecayTotal: xray.hourlyDecayTotal,
      projectedNetPnl,
      projectedRoiPct,
      expiryMovePts: xray.expiryMovePts,
      verdict: xray.verdict,
      isRecommended: false,
    });
  }

  if (raw.length === 0) return [];
  // Pick best risk-adjusted strike: prefer non-THETA_TRAP with highest positive ROI (fallback to best net PnL)
  const nonTrap = raw.filter((x) => x.verdict !== 'THETA_TRAP');
  const pool = nonTrap.length > 0 ? nonTrap : raw;
  let best = pool[0];
  for (const cand of pool) {
    if (cand.projectedRoiPct > best.projectedRoiPct) {
      best = cand;
    }
  }
  return raw.map((x) => ({
    ...x,
    isRecommended: x.strike === best.strike,
  }));
}
