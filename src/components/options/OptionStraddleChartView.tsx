import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Layers, Loader2, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import type { CanonicalCandle, OptionChainSnapshot, OptionStrikeRow, Timeframe } from '../../types/market';
import {
  alignLiveOptionBarOpenMs,
  applyLiveTickToOhlcSeries,
  buildCombinedStraddleSeries,
  formatLiveBarCountdown,
  isOptionMarketSessionLive,
  type LiveTickBarAccumulator,
  type StraddleCandlePoint,
} from './optionAnalyticsEngine';

export interface OptionStraddleChartViewProps {
  data: OptionChainSnapshot | null;
  underlying: string;
  currencySymbol: string;
  isNseMode: boolean;
  isDark: boolean;
  buildContractInstrumentId: (contractSymbol: string) => string;
  onOpenPayoffStraddle?: (ceStrike: number, peStrike: number) => void;
  onOpenScalperView?: (ceStrike: number, peStrike: number) => void;
}

const STRADDLE_TFS: ReadonlyArray<Timeframe> = ['1m', '3m', '5m', '15m'];

function formatTimeShort(tsMs: number, isNse: boolean): string {
  const shifted = isNse ? new Date(tsMs + 19_800_000) : new Date(tsMs);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export const OptionStraddleChartView: React.FC<OptionStraddleChartViewProps> = React.memo(({
  data,
  underlying,
  currencySymbol,
  isNseMode,
  isDark,
  buildContractInstrumentId,
  onOpenPayoffStraddle,
  onOpenScalperView,
}) => {
  const strikes = data?.strikes ?? [];
  const atmRow = useMemo<OptionStrikeRow | null>(() => {
    if (!strikes.length) return null;
    return strikes.find((s) => s.isAtm) ?? strikes[Math.floor(strikes.length / 2)];
  }, [strikes]);

  const [ceStrike, setCeStrike] = useState<number | null>(null);
  const [peStrike, setPeStrike] = useState<number | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>('5m');
  const [chartStyle, setChartStyle] = useState<'candles' | 'line'>('candles');
  const [showVwap, setShowVwap] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [ceCandles, setCeCandles] = useState<CanonicalCandle[]>([]);
  const [peCandles, setPeCandles] = useState<CanonicalCandle[]>([]);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());
  const ceAccRef = useRef<LiveTickBarAccumulator | null>(null);
  const peAccRef = useRef<LiveTickBarAccumulator | null>(null);
  const lastBucketSyncRef = useRef<number>(0);
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 860, h: 310 });

  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el) return;
    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 200 && rect.height >= 160) {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        setBoxSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncSize);
    return () => window.removeEventListener('resize', syncSize);
  }, []);

  // Sync default strikes to ATM whenever underlying / expiry changes, preserving custom Strangle strikes on spot moves
  const chainIdentity = `${data?.provider ?? ''}|${data?.underlying ?? underlying}|${data?.selectedExpiry ?? ''}`;
  const prevChainIdentityRef = useRef<string>('');
  useEffect(() => {
    if (!atmRow) return;
    const keyChanged = prevChainIdentityRef.current !== chainIdentity;
    prevChainIdentityRef.current = chainIdentity;
    setCeStrike((prev) =>
      keyChanged || prev === null || !strikes.some((s) => s.strike === prev) ? atmRow.strike : prev,
    );
    setPeStrike((prev) =>
      keyChanged || prev === null || !strikes.some((s) => s.strike === prev) ? atmRow.strike : prev,
    );
  }, [chainIdentity, atmRow, strikes]);

  const activeCeRow = useMemo(
    () => strikes.find((s) => s.strike === ceStrike) ?? atmRow,
    [strikes, ceStrike, atmRow],
  );
  const activePeRow = useMemo(
    () => strikes.find((s) => s.strike === peStrike) ?? atmRow,
    [strikes, peStrike, atmRow],
  );

  const ceSymbol = activeCeRow?.call.symbol ?? '';
  const peSymbol = activePeRow?.put.symbol ?? '';
  const isStraddle = Boolean(activeCeRow && activePeRow && activeCeRow.strike === activePeRow.strike);

  useEffect(() => {
    ceAccRef.current = null;
    peAccRef.current = null;
  }, [ceSymbol, peSymbol, timeframe]);

  useEffect(() => {
    if (!ceSymbol || !peSymbol) {
      setCeCandles([]);
      setPeCandles([]);
      return;
    }
    let cancelled = false;
    const ceInstId = buildContractInstrumentId(ceSymbol);
    const peInstId = buildContractInstrumentId(peSymbol);

    const fetchLegs = (isSilent: boolean) => {
      if (!isSilent) setLoading(true);
      Promise.all([
        backendClient.fetchCandles({
          instrumentId: ceInstId,
          symbol: ceSymbol,
          timeframe,
          limit: 90,
          ...(isSilent ? { forceRefresh: true } : {}),
        }),
        backendClient.fetchCandles({
          instrumentId: peInstId,
          symbol: peSymbol,
          timeframe,
          limit: 90,
          ...(isSilent ? { forceRefresh: true } : {}),
        }),
      ])
        .then(([ceRes, peRes]) => {
          if (cancelled) return;
          if (Array.isArray(ceRes?.candles) && ceRes.candles.length > 0) {
            setCeCandles(ceRes.candles);
          } else if (!isSilent) {
            setCeCandles([]);
          }
          if (Array.isArray(peRes?.candles) && peRes.candles.length > 0) {
            setPeCandles(peRes.candles);
          } else if (!isSilent) {
            setPeCandles([]);
          }
        })
        .catch(() => {
          if (!cancelled && !isSilent) {
            setCeCandles([]);
            setPeCandles([]);
          }
        })
        .finally(() => {
          if (!cancelled && !isSilent) setLoading(false);
        });
    };

    fetchLegs(false);

    const syncTimer = window.setInterval(() => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!isOptionMarketSessionLive(isNseMode)) return;
      fetchLegs(true);
    }, 15_000);

    lastBucketSyncRef.current = alignLiveOptionBarOpenMs(Date.now(), timeframe, isNseMode);
    let barCloseTimer: number | null = null;
    const clockTimer = window.setInterval(() => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      if (!isOptionMarketSessionLive(isNseMode, now)) return;
      setLiveNowMs(now);
      const nextBucket = alignLiveOptionBarOpenMs(now, timeframe, isNseMode);
      if (nextBucket > lastBucketSyncRef.current) {
        lastBucketSyncRef.current = nextBucket;
        if (barCloseTimer !== null) window.clearTimeout(barCloseTimer);
        barCloseTimer = window.setTimeout(() => {
          barCloseTimer = null;
          if (!cancelled && (typeof document === 'undefined' || !document.hidden)) {
            fetchLegs(true);
          }
        }, 2_000);
      }
    }, 1_000);

    return () => {
      cancelled = true;
      window.clearInterval(syncTimer);
      window.clearInterval(clockTimer);
      if (barCloseTimer !== null) window.clearTimeout(barCloseTimer);
    };
  }, [ceSymbol, peSymbol, timeframe, isNseMode, buildContractInstrumentId, reloadNonce]);

  const liveBucketMs = alignLiveOptionBarOpenMs(liveNowMs, timeframe, isNseMode);
  const series = useMemo<StraddleCandlePoint[]>(() => {
    const liveCe = applyLiveTickToOhlcSeries(ceCandles, activeCeRow?.call.ltp, timeframe, isNseMode, ceAccRef.current, liveBucketMs);
    ceAccRef.current = liveCe.nextAccumulator;
    const livePe = applyLiveTickToOhlcSeries(peCandles, activePeRow?.put.ltp, timeframe, isNseMode, peAccRef.current, liveBucketMs);
    peAccRef.current = livePe.nextAccumulator;
    return buildCombinedStraddleSeries(
      liveCe.candles,
      livePe.candles,
      activeCeRow?.call.ltp,
      activePeRow?.put.ltp,
    ).slice(-75);
  }, [ceCandles, peCandles, activeCeRow?.call.ltp, activePeRow?.put.ltp, timeframe, isNseMode, liveBucketMs]);

  const liveCountdown = useMemo(
    () => formatLiveBarCountdown(timeframe, isNseMode, liveNowMs),
    [timeframe, isNseMode, liveNowMs],
  );

  const metrics = useMemo(() => {
    const liveCe = activeCeRow?.call.ltp ?? 0;
    const livePe = activePeRow?.put.ltp ?? 0;
    const combinedLtp = liveCe + livePe;
    const first = series[0];
    const latest = series[series.length - 1];
    const vwap = latest?.vwap ?? combinedLtp;
    const changeAbs = first ? combinedLtp - first.open : 0;
    const changePct = first && first.open > 0 ? (changeAbs / first.open) * 100 : 0;
    const vsVwapAbs = combinedLtp - vwap;
    const vsVwapPct = vwap > 0 ? (vsVwapAbs / vwap) * 100 : 0;
    const avgIv =
      activeCeRow && activePeRow
        ? ((activeCeRow.call.iv || 0) + (activePeRow.put.iv || 0)) / 2
        : 0;
    return {
      liveCe,
      livePe,
      combinedLtp,
      vwap,
      changeAbs,
      changePct,
      vsVwapAbs,
      vsVwapPct,
      belowVwap: combinedLtp <= vwap,
      avgIv,
    };
  }, [series, activeCeRow, activePeRow]);

  const palette = {
    bg: isDark ? '#0B0E14' : '#F8FAFC',
    panel: isDark ? '#131722' : '#FFFFFF',
    border: isDark ? 'rgba(255,255,255,0.09)' : '#E2E8F0',
    text: isDark ? '#E2E8F0' : '#0F172A',
    sub: isDark ? '#94A3B8' : '#64748B',
    grid: isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)',
  };

  const svgW = boxSize.w;
  const svgH = boxSize.h;
  const padL = 62;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const innerW = Math.max(80, svgW - padL - padR);
  const innerH = Math.max(80, svgH - padT - padB);

  const geom = useMemo(() => {
    if (series.length < 2) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of series) {
      lo = Math.min(lo, p.low, showVwap ? p.vwap : p.low);
      hi = Math.max(hi, p.high, showVwap ? p.vwap : p.high);
    }
    const span = Math.max(0.5, hi - lo);
    lo -= span * 0.08;
    hi += span * 0.08;
    const adjSpan = Math.max(0.5, hi - lo);
    const slotW = innerW / series.length;
    const xFor = (idx: number) => padL + (idx + 0.5) * slotW;
    const yFor = (val: number) => padT + ((hi - val) / adjSpan) * innerH;
    const vwapPath = series
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(p.vwap).toFixed(1)}`)
      .join(' ');
    const closePath = series
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(p.close).toFixed(1)}`)
      .join(' ');
    return { lo, hi, slotW, xFor, yFor, vwapPath, closePath };
  }, [series, showVwap, innerW, innerH]);

  const hovered = hoverIdx !== null && series[hoverIdx] ? series[hoverIdx] : null;

  if (!data || !strikes.length || !activeCeRow || !activePeRow) {
    return (
      <div
        data-testid="option-straddle-view"
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: palette.sub,
          fontSize: 13,
          padding: 24,
        }}
      >
        Load an Option Chain first to view ATM Straddle &amp; Strangle combined premium + VWAP.
      </div>
    );
  }

  return (
    <div
      data-testid="option-straddle-view"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '12px 14px',
        overflowY: 'auto',
        backgroundColor: palette.bg,
        color: palette.text,
      }}
    >
      {/* Top Control Strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          padding: '8px 12px',
          borderRadius: 8,
          backgroundColor: palette.panel,
          border: `1px solid ${palette.border}`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Activity size={14} color="#2563EB" />
            {underlying} {isStraddle ? 'ATM Straddle' : 'Strangle'} ({activeCeRow.strike} CE + {activePeRow.strike} PE)
          </span>
          {liveCountdown && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 7px',
                borderRadius: 999,
                fontSize: 10,
                fontWeight: 700,
                backgroundColor: 'rgba(16, 185, 129, 0.14)',
                color: '#10B981',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: '#10B981' }} />
              LIVE · {liveCountdown}
            </span>
          )}

          {/* Strike Selectors (Synced ATM or Custom Strangle) */}
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: palette.sub }}>
            <span>CE</span>
            <select
              data-testid="opt-straddle-ce-select"
              value={activeCeRow.strike}
              onChange={(e) => setCeStrike(Number(e.target.value))}
              style={{
                backgroundColor: palette.bg,
                color: palette.text,
                border: `1px solid ${palette.border}`,
                borderRadius: 5,
                padding: '2px 6px',
                fontSize: 11.5,
                fontWeight: 600,
              }}
            >
              {strikes.map((s) => (
                <option key={`ce-${s.strike}`} value={s.strike}>
                  {s.strike} {s.isAtm ? '(ATM)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: palette.sub }}>
            <span>PE</span>
            <select
              data-testid="opt-straddle-pe-select"
              value={activePeRow.strike}
              onChange={(e) => setPeStrike(Number(e.target.value))}
              style={{
                backgroundColor: palette.bg,
                color: palette.text,
                border: `1px solid ${palette.border}`,
                borderRadius: 5,
                padding: '2px 6px',
                fontSize: 11.5,
                fontWeight: 600,
              }}
            >
              {strikes.map((s) => (
                <option key={`pe-${s.strike}`} value={s.strike}>
                  {s.strike} {s.isAtm ? '(ATM)' : ''}
                </option>
              ))}
            </select>
          </label>
          {atmRow && (activeCeRow.strike !== atmRow.strike || activePeRow.strike !== atmRow.strike) && (
            <button
              type="button"
              onClick={() => {
                setCeStrike(atmRow.strike);
                setPeStrike(atmRow.strike);
              }}
              style={{
                padding: '2px 8px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: 'transparent',
                color: '#2563EB',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Reset ATM
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {/* Timeframe Pills */}
          <div style={{ display: 'inline-flex', padding: 2, borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, gap: 2 }}>
            {STRADDLE_TFS.map((tf) => (
              <button
                key={tf}
                type="button"
                data-testid={`opt-straddle-tf-${tf}`}
                onClick={() => setTimeframe(tf)}
                style={{
                  padding: '2px 7px',
                  borderRadius: 4,
                  border: 'none',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  backgroundColor: timeframe === tf ? '#2563EB' : 'transparent',
                  color: timeframe === tf ? '#FFFFFF' : palette.sub,
                }}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setChartStyle((p) => (p === 'candles' ? 'line' : 'candles'))}
            style={{
              padding: '3px 8px',
              borderRadius: 5,
              border: `1px solid ${palette.border}`,
              backgroundColor: palette.bg,
              color: palette.text,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {chartStyle === 'candles' ? 'Candles' : 'Line'}
          </button>

          <button
            type="button"
            data-testid="opt-straddle-vwap-toggle"
            onClick={() => setShowVwap((v) => !v)}
            style={{
              padding: '3px 8px',
              borderRadius: 5,
              border: `1px solid ${showVwap ? '#F59E0B' : palette.border}`,
              backgroundColor: showVwap ? 'rgba(245, 158, 11, 0.14)' : palette.bg,
              color: showVwap ? '#F59E0B' : palette.sub,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            VWAP
          </button>

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            title="Refresh combined candles"
            style={{
              width: 26,
              height: 26,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 5,
              border: `1px solid ${palette.border}`,
              backgroundColor: palette.bg,
              color: palette.sub,
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={12} style={{ animation: loading ? 'spin 1s linear infinite' : 'none' }} />
          </button>

          {onOpenPayoffStraddle && (
            <button
              type="button"
              data-testid="opt-straddle-to-payoff-btn"
              onClick={() => onOpenPayoffStraddle(activeCeRow.strike, activePeRow.strike)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 9px',
                borderRadius: 5,
                border: 'none',
                backgroundColor: '#2563EB',
                color: '#FFFFFF',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Layers size={11} />
              Payoff
            </button>
          )}
          {onOpenScalperView && (
            <button
              type="button"
              data-testid="opt-straddle-to-scalper-btn"
              onClick={() => onOpenScalperView(activeCeRow.strike, activePeRow.strike)}
              style={{
                padding: '4px 9px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.text,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              3-Screen Scalper
            </button>
          )}
        </div>
      </div>

      {/* KPI Ribbon */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
        <div style={{ padding: '8px 11px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
          <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>Combined Premium</div>
          <div data-testid="opt-straddle-combined-ltp" style={{ fontSize: 15, fontWeight: 700, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
            {currencySymbol}{metrics.combinedLtp.toFixed(2)}
            <span style={{ marginLeft: 6, fontSize: 11, color: metrics.changePct >= 0 ? '#10B981' : '#F43F5E' }}>
              {metrics.changePct >= 0 ? '+' : ''}{metrics.changePct.toFixed(2)}%
            </span>
          </div>
          <div style={{ fontSize: 10.5, color: palette.sub, marginTop: 2 }}>
            CE {currencySymbol}{metrics.liveCe.toFixed(2)} + PE {currencySymbol}{metrics.livePe.toFixed(2)}
          </div>
        </div>

        <div style={{ padding: '8px 11px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
          <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>Intraday VWAP</div>
          <div data-testid="opt-straddle-vwap-value" style={{ fontSize: 15, fontWeight: 700, color: '#F59E0B', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
            {currencySymbol}{metrics.vwap.toFixed(2)}
          </div>
          <div style={{ fontSize: 10.5, color: palette.sub, marginTop: 2 }}>
            Diff: {metrics.vsVwapAbs >= 0 ? '+' : ''}{metrics.vsVwapAbs.toFixed(2)} ({metrics.vsVwapPct >= 0 ? '+' : ''}{metrics.vsVwapPct.toFixed(1)}%)
          </div>
        </div>

        <div style={{ padding: '8px 11px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
          <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>Regime Signal</div>
          <div
            data-testid="opt-straddle-regime-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              marginTop: 4,
              fontSize: 12,
              fontWeight: 700,
              color: metrics.belowVwap ? '#10B981' : '#F43F5E',
            }}
          >
            {metrics.belowVwap ? <TrendingDown size={14} /> : <TrendingUp size={14} />}
            {metrics.belowVwap ? 'Below VWAP · Decay / Sideways' : 'Above VWAP · Breakout Expansion'}
          </div>
          <div style={{ fontSize: 10.5, color: palette.sub, marginTop: 2 }}>
            {metrics.belowVwap ? 'Option sellers in control' : 'Directional move / IV expansion'}
          </div>
        </div>

        <div style={{ padding: '8px 11px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
          <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>Implied Range (±0.85×)</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: '#38BDF8', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
            ±{currencySymbol}{(metrics.combinedLtp * 0.85).toFixed(0)}
          </div>
          <div style={{ fontSize: 10.5, color: palette.sub, marginTop: 2 }}>
            Avg IV {metrics.avgIv.toFixed(1)}% · Spot {currencySymbol}{data.spotPrice.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Main Chart Card */}
      <div
        style={{
          flex: 1,
          minHeight: 340,
          padding: 12,
          borderRadius: 8,
          backgroundColor: palette.panel,
          border: `1px solid ${palette.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: palette.sub, fontVariantNumeric: 'tabular-nums' }}>
          <span>
            {hovered
              ? `${formatTimeShort(hovered.openTimeMs, isNseMode)} · O ${hovered.open.toFixed(2)}  H ${hovered.high.toFixed(2)}  L ${hovered.low.toFixed(2)}  C ${hovered.close.toFixed(2)}  |  VWAP ${hovered.vwap.toFixed(2)}  (CE ${hovered.ceClose.toFixed(1)} + PE ${hovered.peClose.toFixed(1)})`
              : `Combined ${activeCeRow.strike} CE + ${activePeRow.strike} PE (${timeframe}) · Hover chart for bar OHLC & VWAP`}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
            <span style={{ color: '#10B981' }}>● Combined Premium</span>
            {showVwap && <span style={{ color: '#F59E0B' }}>━ VWAP</span>}
          </span>
        </div>

        <div ref={chartBoxRef} style={{ flex: 1, minHeight: 310, position: 'relative' }}>
          {loading && series.length === 0 ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: palette.sub }}>
              <Loader2 size={18} style={{ animation: 'spin 1s linear infinite' }} />
              <span>Loading {ceSymbol} + {peSymbol} candles…</span>
            </div>
          ) : !geom ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: palette.sub, fontSize: 12 }}>
              Not enough synchronized CE + PE candles yet for {timeframe}. Try 5m or click Refresh.
            </div>
          ) : (
            <svg
              data-testid="opt-straddle-svg"
              width={svgW}
              height={svgH}
              viewBox={`0 0 ${svgW} ${svgH}`}
              style={{ width: '100%', height: '100%', display: 'block', backgroundColor: palette.bg, borderRadius: 6 }}
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * svgW - padL;
              const idx = Math.max(0, Math.min(series.length - 1, Math.floor(relX / geom.slotW)));
              setHoverIdx(idx);
            }}
          >
            {[0, 0.25, 0.5, 0.75, 1].map((f) => {
              const y = padT + f * innerH;
              const v = geom.hi - f * (geom.hi - geom.lo);
              return (
                <g key={f}>
                  <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke={palette.grid} strokeWidth={1} />
                  <text x={6} y={y + 3} fill={palette.sub} fontSize={9.5} fontFamily="monospace">
                    {v.toFixed(1)}
                  </text>
                </g>
              );
            })}

            {chartStyle === 'candles' ? (
              series.map((bar, idx) => {
                const cx = geom.xFor(idx);
                const yO = geom.yFor(bar.open);
                const yC = geom.yFor(bar.close);
                const yH = geom.yFor(bar.high);
                const yL = geom.yFor(bar.low);
                const isUp = bar.close >= bar.open;
                const col = isUp ? '#10B981' : '#F43F5E';
                const bodyW = Math.max(2.5, Math.min(11, geom.slotW * 0.62));
                const bodyY = Math.min(yO, yC);
                const bodyH = Math.max(1.5, Math.abs(yC - yO));
                return (
                  <g key={bar.openTimeMs}>
                    <line x1={cx} y1={yH} x2={cx} y2={yL} stroke={col} strokeWidth={1.1} />
                    <rect x={cx - bodyW / 2} y={bodyY} width={bodyW} height={bodyH} fill={col} rx={1} />
                  </g>
                );
              })
            ) : (
              <path d={geom.closePath} fill="none" stroke="#38BDF8" strokeWidth={2} />
            )}

            {showVwap && (
              <path d={geom.vwapPath} fill="none" stroke="#F59E0B" strokeWidth={2} strokeDasharray="4 2" />
            )}

            {hovered && hoverIdx !== null && (
              <>
                <line
                  x1={geom.xFor(hoverIdx)}
                  y1={padT}
                  x2={geom.xFor(hoverIdx)}
                  y2={svgH - padB}
                  stroke="#94A3B8"
                  strokeDasharray="2 2"
                />
                <circle
                  cx={geom.xFor(hoverIdx)}
                  cy={geom.yFor(hovered.close)}
                  r={3.5}
                  fill="#38BDF8"
                  stroke={palette.bg}
                  strokeWidth={1.2}
                />
              </>
            )}

            {/* Time Axis Labels */}
            {series.map((bar, idx) => {
              const step = Math.max(1, Math.floor(series.length / 8));
              if (idx % step !== 0 && idx !== series.length - 1) return null;
              return (
                <text
                  key={`t-${bar.openTimeMs}`}
                  x={geom.xFor(idx)}
                  y={svgH - 9}
                  textAnchor="middle"
                  fill={palette.sub}
                  fontSize={10}
                  fontFamily="var(--font-ui)"
                >
                  {formatTimeShort(bar.openTimeMs, isNseMode)}
                </text>
              );
            })}
          </svg>
        )}
        </div>
      </div>
    </div>
  );
});
OptionStraddleChartView.displayName = 'OptionStraddleChartView';
