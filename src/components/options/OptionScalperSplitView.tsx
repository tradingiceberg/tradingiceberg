import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Columns3, ExternalLink, Layers, LayoutGrid, Loader2, RefreshCw, Scissors } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { buildChartBrowserTabUrl, isWebBrowserRuntime } from '../../utils/webWorkspaceTab';
import type { CanonicalCandle, OptionChainSnapshot, OptionStrikeRow, Timeframe } from '../../types/market';
import {
  alignLiveOptionBarOpenMs,
  applyLiveTickToOhlcSeries,
  computeExpectedMoveBand,
  formatLiveBarCountdown,
  isOptionMarketSessionLive,
  trimNsePostCloseAuctionBars,
  type LiveTickBarAccumulator,
} from './optionAnalyticsEngine';

export interface ScalperChartLaunchTarget {
  instrumentId: string;
  symbol: string;
  label: string;
  timeframe: Timeframe;
}

export interface OptionScalperSplitViewProps {
  data: OptionChainSnapshot | null;
  underlying: string;
  currencySymbol: string;
  isNseMode: boolean;
  isDark: boolean;
  initialStrikes?: { ce: number; pe: number; nonce: number } | null;
  buildContractInstrumentId: (contractSymbol: string) => string;
  onOpenFullChartTab: (params: { instrumentId: string; symbol: string; timeframe: Timeframe }) => void;
  onOpen3MainTabs?: (targets: [ScalperChartLaunchTarget, ScalperChartLaunchTarget, ScalperChartLaunchTarget]) => { openedCount: number; blockedTargets?: ScalperChartLaunchTarget[] } | void;
  onOpen3SplitMainChart?: (targets: [ScalperChartLaunchTarget, ScalperChartLaunchTarget, ScalperChartLaunchTarget]) => void;
  onOpen3SplitBarReplay?: (targets: [ScalperChartLaunchTarget, ScalperChartLaunchTarget, ScalperChartLaunchTarget]) => void;
  onQuickTrade: (
    side: 'BUY' | 'SELL',
    symbol: string,
    price: number,
    strike: number,
    type: 'CALL' | 'PUT',
    iv?: number,
    delta?: number,
    gamma?: number,
    theta?: number,
    vega?: number,
  ) => void;
}

const SCALPER_TFS: ReadonlyArray<Timeframe> = ['1m', '3m', '5m', '15m'];

interface CandleWithVwap {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  vwap: number;
}

function attachIntradayVwap(candles: readonly CanonicalCandle[]): CandleWithVwap[] {
  const valid = candles
    .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTimeMs - b.openTimeMs)
    .slice(-65);
  if (valid.length === 0) return [];

  let cumPv = 0;
  let cumVol = 0;
  let cumTp = 0;
  let dayCount = 0;
  let prevDay = -1;
  return valid.map((c) => {
    const dayKey = Math.floor((c.openTimeMs + 19_800_000) / 86_400_000);
    if (dayKey !== prevDay) {
      prevDay = dayKey;
      cumPv = 0;
      cumVol = 0;
      cumTp = 0;
      dayCount = 0;
    }
    const tp = (c.high + c.low + c.close) / 3;
    dayCount += 1;
    cumTp += tp;
    if (c.volume > 0) {
      cumPv += tp * c.volume;
      cumVol += c.volume;
    }
    return {
      openTimeMs: c.openTimeMs,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      vwap: cumVol > 0 ? cumPv / cumVol : cumTp / Math.max(1, dayCount),
    };
  });
}

function fmtBarTime(tsMs: number, isNse: boolean): string {
  const d = new Date(isNse ? tsMs + 19_800_000 : tsMs);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

interface MiniScalperPaneProps {
  testId: string;
  title: string;
  subtitle: string;
  accentColor: string;
  currencySymbol: string;
  isNseMode: boolean;
  isDark: boolean;
  candles: readonly CandleWithVwap[];
  loading: boolean;
  showVwap: boolean;
  syncedHoverTs: number | null;
  onHoverTs: (tsMs: number | null) => void;
  levels?: Array<{ price: number; label: string; color: string; dashed?: boolean }>;
  band?: { upper: number; lower: number } | null;
  actions?: React.ReactNode;
}

const MiniScalperPane: React.FC<MiniScalperPaneProps> = React.memo(({
  testId,
  title,
  subtitle,
  accentColor,
  currencySymbol,
  isNseMode,
  isDark,
  candles,
  loading,
  showVwap,
  syncedHoverTs,
  onHoverTs,
  levels,
  band,
  actions,
}) => {
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 560, h: 240 });

  // Measure real CSS pixels so SVG viewBox renders 1:1 with zero stretched/blurry axis text
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el) return;
    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 120 && rect.height >= 120) {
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
  const padL = 58;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const innerW = Math.max(40, svgW - padL - padR);
  const innerH = Math.max(40, svgH - padT - padB);

  const geom = useMemo(() => {
    if (candles.length < 2) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (const c of candles) {
      lo = Math.min(lo, c.low, showVwap ? c.vwap : c.low);
      hi = Math.max(hi, c.high, showVwap ? c.vwap : c.high);
    }
    const span = Math.max(0.2, hi - lo);
    lo -= span * 0.08;
    hi += span * 0.08;
    const adj = Math.max(0.2, hi - lo);
    const slotW = innerW / candles.length;
    const xFor = (idx: number) => padL + (idx + 0.5) * slotW;
    const yFor = (val: number) => padT + ((hi - val) / adj) * innerH;
    const vwapPath = candles
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(c.vwap).toFixed(1)}`)
      .join(' ');
    return { lo, hi, slotW, xFor, yFor, vwapPath };
  }, [candles, showVwap, innerW, innerH]);

  const hoveredIdx = useMemo(() => {
    if (syncedHoverTs === null || candles.length === 0) return null;
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < candles.length; i += 1) {
      const diff = Math.abs(candles[i].openTimeMs - syncedHoverTs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestDiff <= 15 * 60_000 ? bestIdx : null;
  }, [candles, syncedHoverTs]);

  const activeBar = hoveredIdx !== null ? candles[hoveredIdx] : candles[candles.length - 1] ?? null;

  return (
    <div
      data-testid={testId}
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        borderRadius: 8,
        backgroundColor: palette.panel,
        border: `1px solid ${palette.border}`,
        overflow: 'hidden',
      }}
    >
      {/* Pane Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '6px 10px',
          borderBottom: `1px solid ${palette.border}`,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: accentColor, flexShrink: 0 }} />
          <strong style={{ fontSize: 12, color: palette.text, whiteSpace: 'nowrap' }}>{title}</strong>
          <span style={{ fontSize: 11, color: palette.sub, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            {subtitle}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>{actions}</div>
      </div>

      {/* Synchronized OHLC Strip */}
      <div
        style={{
          padding: '3px 10px',
          fontSize: 10.5,
          color: palette.sub,
          fontVariantNumeric: 'tabular-nums',
          display: 'flex',
          justifyContent: 'space-between',
          backgroundColor: palette.bg,
          borderBottom: `1px solid ${palette.border}`,
        }}
      >
        <span>
          {activeBar
            ? `${fmtBarTime(activeBar.openTimeMs, isNseMode)} · O ${activeBar.open.toFixed(2)}  H ${activeBar.high.toFixed(2)}  L ${activeBar.low.toFixed(2)}  C ${activeBar.close.toFixed(2)}`
            : 'Waiting for candles…'}
        </span>
        {activeBar && showVwap && (
          <span style={{ color: '#F59E0B', fontWeight: 600 }}>
            VWAP {currencySymbol}{activeBar.vwap.toFixed(2)}
          </span>
        )}
      </div>

      {/* Razor-Sharp 1:1 Pixel SVG Candlestick Canvas */}
      <div ref={chartBoxRef} style={{ flex: 1, minHeight: 185, position: 'relative', backgroundColor: palette.bg }}>
        {loading && candles.length === 0 ? (
          <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, color: palette.sub, fontSize: 11.5 }}>
            <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
            Loading {title}…
          </div>
        ) : !geom ? (
          <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: palette.sub, fontSize: 11.5 }}>
            No candles available yet
          </div>
        ) : (
          <svg
            width={svgW}
            height={svgH}
            viewBox={`0 0 ${svgW} ${svgH}`}
            style={{ width: '100%', height: '100%', display: 'block' }}
            onMouseLeave={() => onHoverTs(null)}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * svgW - padL;
              const idx = Math.max(0, Math.min(candles.length - 1, Math.floor(relX / geom.slotW)));
              onHoverTs(candles[idx]?.openTimeMs ?? null);
            }}
          >
            {[0, 0.25, 0.5, 0.75, 1].map((f) => {
              const y = padT + f * innerH;
              const val = geom.hi - f * (geom.hi - geom.lo);
              return (
                <g key={f}>
                  <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke={palette.grid} strokeWidth={1} />
                  <text x={padL - 6} y={y + 3.5} textAnchor="end" fill={palette.sub} fontSize={10.5} fontFamily="var(--font-ui)">
                    {val >= 1000 ? val.toFixed(0) : val.toFixed(1)}
                  </text>
                </g>
              );
            })}

            {/* Optional ±1 SD Band on Spot Chart */}
            {band && (() => {
              const yTop = Math.max(padT, Math.min(svgH - padB, geom.yFor(band.upper)));
              const yBot = Math.max(padT, Math.min(svgH - padB, geom.yFor(band.lower)));
              if (yBot <= yTop) return null;
              return (
                <rect
                  x={padL}
                  y={yTop}
                  width={innerW}
                  height={yBot - yTop}
                  fill="rgba(56, 189, 248, 0.06)"
                />
              );
            })()}

            {/* Optional OI Walls / Max Pain Lines */}
            {(levels ?? []).map((lvl) => {
              if (lvl.price < geom.lo || lvl.price > geom.hi) return null;
              const y = geom.yFor(lvl.price);
              return (
                <g key={lvl.label}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={svgW - padR}
                    y2={y}
                    stroke={lvl.color}
                    strokeWidth={1.1}
                    strokeDasharray={lvl.dashed ? '4 3' : undefined}
                    strokeOpacity={0.8}
                  />
                  <text x={svgW - padR - 4} y={y - 3} textAnchor="end" fill={lvl.color} fontSize={9.5} fontWeight={700} fontFamily="var(--font-ui)">
                    {lvl.label}
                  </text>
                </g>
              );
            })}

            {candles.map((c, idx) => {
              const cx = geom.xFor(idx);
              const yO = geom.yFor(c.open);
              const yC = geom.yFor(c.close);
              const yH = geom.yFor(c.high);
              const yL = geom.yFor(c.low);
              const isUp = c.close >= c.open;
              const col = isUp ? '#10B981' : '#F43F5E';
              const bodyW = Math.max(2.5, Math.min(10, geom.slotW * 0.64));
              return (
                <g key={c.openTimeMs}>
                  <line x1={cx} y1={yH} x2={cx} y2={yL} stroke={col} strokeWidth={1.1} />
                  <rect
                    x={cx - bodyW / 2}
                    y={Math.min(yO, yC)}
                    width={bodyW}
                    height={Math.max(1.5, Math.abs(yC - yO))}
                    fill={col}
                    rx={0.8}
                  />
                </g>
              );
            })}

            {showVwap && (
              <path d={geom.vwapPath} fill="none" stroke="#F59E0B" strokeWidth={1.6} strokeDasharray="3 2" />
            )}

            {/* Live LTP Dashed Price Line on Right Edge */}
            {candles.length > 0 && (() => {
              const lastC = candles[candles.length - 1];
              const yLive = geom.yFor(lastC.close);
              const col = lastC.close >= lastC.open ? '#10B981' : '#F43F5E';
              return (
                <line
                  x1={padL}
                  y1={yLive}
                  x2={svgW - padR}
                  y2={yLive}
                  stroke={col}
                  strokeWidth={0.9}
                  strokeDasharray="2 3"
                  strokeOpacity={0.65}
                />
              );
            })()}

            {hoveredIdx !== null && (
              <line
                x1={geom.xFor(hoveredIdx)}
                y1={padT}
                x2={geom.xFor(hoveredIdx)}
                y2={svgH - padB}
                stroke="#94A3B8"
                strokeDasharray="2 2"
              />
            )}

            {candles.map((c, idx) => {
              const step = Math.max(1, Math.floor(candles.length / 6));
              if (idx % step !== 0 && idx !== candles.length - 1) return null;
              return (
                <text key={`x-${c.openTimeMs}`} x={geom.xFor(idx)} y={svgH - 7} textAnchor="middle" fill={palette.sub} fontSize={10} fontFamily="var(--font-ui)">
                  {fmtBarTime(c.openTimeMs, isNseMode)}
                </text>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
});
MiniScalperPane.displayName = 'MiniScalperPane';

export const OptionScalperSplitView: React.FC<OptionScalperSplitViewProps> = React.memo(({
  data,
  underlying,
  currencySymbol,
  isNseMode,
  isDark,
  initialStrikes,
  buildContractInstrumentId,
  onOpenFullChartTab,
  onOpen3MainTabs,
  onOpen3SplitMainChart,
  onOpen3SplitBarReplay,
  onQuickTrade,
}) => {
  const strikes = data?.strikes ?? [];
  const atmRow = useMemo<OptionStrikeRow | null>(() => {
    if (!strikes.length) return null;
    return strikes.find((s) => s.isAtm) ?? strikes[Math.floor(strikes.length / 2)];
  }, [strikes]);

  const [ceStrike, setCeStrike] = useState<number | null>(null);
  const [peStrike, setPeStrike] = useState<number | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>('1m');
  const [showVwap, setShowVwap] = useState<boolean>(true);
  const [showOiLevels, setShowOiLevels] = useState<boolean>(true);
  const [syncedHoverTs, setSyncedHoverTs] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [spotRaw, setSpotRaw] = useState<CanonicalCandle[]>([]);
  const [ceRaw, setCeRaw] = useState<CanonicalCandle[]>([]);
  const [peRaw, setPeRaw] = useState<CanonicalCandle[]>([]);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());
  const [blockedTabLinks, setBlockedTabLinks] = useState<ScalperChartLaunchTarget[]>([]);

  // Per-pane live tick accumulators preserve intra-minute wicks across 2s Option Chain polls
  const spotAccRef = useRef<LiveTickBarAccumulator | null>(null);
  const ceAccRef = useRef<LiveTickBarAccumulator | null>(null);
  const peAccRef = useRef<LiveTickBarAccumulator | null>(null);
  const lastBucketSyncRef = useRef<number>(0);

  const chainKey = `${data?.provider ?? ''}|${data?.underlying ?? underlying}|${data?.selectedExpiry ?? ''}`;
  const prevChainKeyRef = useRef<string>('');
  useEffect(() => {
    if (!atmRow) return;
    const keyChanged = prevChainKeyRef.current !== chainKey;
    prevChainKeyRef.current = chainKey;
    // Preserve trader's custom CE/PE strikes (e.g. Strangle) when spot moves across strikes;
    // only reset to ATM on underlying/expiry switch or when selected strike is missing.
    setCeStrike((prev) =>
      keyChanged || prev === null || !strikes.some((s) => s.strike === prev) ? atmRow.strike : prev,
    );
    setPeStrike((prev) =>
      keyChanged || prev === null || !strikes.some((s) => s.strike === prev) ? atmRow.strike : prev,
    );
  }, [chainKey, atmRow, strikes]);

  useEffect(() => {
    if (initialStrikes) {
      setCeStrike(initialStrikes.ce);
      setPeStrike(initialStrikes.pe);
    }
  }, [initialStrikes?.nonce]);

  const activeCeRow = useMemo(
    () => strikes.find((s) => s.strike === ceStrike) ?? atmRow,
    [strikes, ceStrike, atmRow],
  );
  const activePeRow = useMemo(
    () => strikes.find((s) => s.strike === peStrike) ?? atmRow,
    [strikes, peStrike, atmRow],
  );

  const spotTarget = useMemo(() => {
    const clean = (underlying || 'NIFTY').toUpperCase();
    const fyersSym = clean === 'NIFTY' ? 'NIFTY50' : clean === 'BANKNIFTY' ? 'NIFTYBANK' : clean;
    const isIdx = /^(?:NIFTY50|NIFTYBANK|FINNIFTY|MIDCPNIFTY|NIFTYNXT50|SENSEX|BANKEX)$/.test(fyersSym);
    return isNseMode
      ? { instrumentId: `FYERS:${isIdx ? 'INDEX' : 'STOCK'}:${fyersSym}`, symbol: fyersSym }
      : { instrumentId: `COINDCX_FUTURES:B-${clean}_USDT`, symbol: `${clean}USDT` };
  }, [underlying, isNseMode]);

  const ceSymbol = activeCeRow?.call.symbol ?? '';
  const peSymbol = activePeRow?.put.symbol ?? '';

  // Reset live tick accumulators when contracts or timeframe change
  useEffect(() => {
    spotAccRef.current = null;
    ceAccRef.current = null;
    peAccRef.current = null;
    setBlockedTabLinks([]);
  }, [spotTarget.instrumentId, ceSymbol, peSymbol, timeframe]);

  // Initial fetch + silent 15s / bar-close live exchange OHLCV sync during live market hours
  useEffect(() => {
    if (!ceSymbol || !peSymbol) return;
    let cancelled = false;
    const ceInstId = buildContractInstrumentId(ceSymbol);
    const peInstId = buildContractInstrumentId(peSymbol);

    const fetchAllThree = (isSilent: boolean) => {
      if (!isSilent) setLoading(true);
      Promise.all([
        backendClient.fetchCandles({
          instrumentId: spotTarget.instrumentId,
          symbol: spotTarget.symbol,
          timeframe,
          limit: 70,
          ...(isSilent ? { forceRefresh: true } : {}),
        }).catch(() => null),
        backendClient.fetchCandles({
          instrumentId: ceInstId,
          symbol: ceSymbol,
          timeframe,
          limit: 70,
          ...(isSilent ? { forceRefresh: true } : {}),
        }).catch(() => null),
        backendClient.fetchCandles({
          instrumentId: peInstId,
          symbol: peSymbol,
          timeframe,
          limit: 70,
          ...(isSilent ? { forceRefresh: true } : {}),
        }).catch(() => null),
      ])
        .then(([sRes, cRes, pRes]) => {
          if (cancelled) return;
          if (sRes && Array.isArray(sRes.candles) && sRes.candles.length > 0) {
            setSpotRaw(trimNsePostCloseAuctionBars(sRes.candles, isNseMode));
          } else if (!isSilent) {
            setSpotRaw([]);
          }
          if (cRes && Array.isArray(cRes.candles) && cRes.candles.length > 0) {
            setCeRaw(cRes.candles);
          } else if (!isSilent) {
            setCeRaw([]);
          }
          if (pRes && Array.isArray(pRes.candles) && pRes.candles.length > 0) {
            setPeRaw(pRes.candles);
          } else if (!isSilent) {
            setPeRaw([]);
          }
        })
        .finally(() => {
          if (!cancelled && !isSilent) setLoading(false);
        });
    };

    fetchAllThree(false);

    // Silent real-time exchange OHLCV sync every 15s during live trading hours (zero spinner flicker)
    const syncTimer = window.setInterval(() => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!isOptionMarketSessionLive(isNseMode)) return;
      fetchAllThree(true);
    }, 15_000);

    // 1-second live heartbeat: updates candle close countdown + triggers instant bar-close sync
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
        // Wait 2s after exchange bar boundary so FYERS/broker finalizes closed OHLCV bar
        if (barCloseTimer !== null) window.clearTimeout(barCloseTimer);
        barCloseTimer = window.setTimeout(() => {
          barCloseTimer = null;
          if (!cancelled && (typeof document === 'undefined' || !document.hidden)) {
            fetchAllThree(true);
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
  }, [spotTarget.instrumentId, spotTarget.symbol, ceSymbol, peSymbol, timeframe, isNseMode, buildContractInstrumentId, reloadNonce]);

  // Quantize liveNowMs to candle bucket so 1s countdown ticks NEVER re-clone/re-sort all 3 OHLCV+VWAP series!
  const liveBucketMs = alignLiveOptionBarOpenMs(liveNowMs, timeframe, isNseMode);

  // Apply real-time live ticks + automatic new-bar rollover onto all 3 panes
  const spotSeries = useMemo(() => {
    const res = applyLiveTickToOhlcSeries(spotRaw, data?.spotPrice, timeframe, isNseMode, spotAccRef.current, liveBucketMs);
    spotAccRef.current = res.nextAccumulator;
    return attachIntradayVwap(res.candles);
  }, [spotRaw, data?.spotPrice, timeframe, isNseMode, liveBucketMs]);

  const ceSeries = useMemo(() => {
    const res = applyLiveTickToOhlcSeries(ceRaw, activeCeRow?.call.ltp, timeframe, isNseMode, ceAccRef.current, liveBucketMs);
    ceAccRef.current = res.nextAccumulator;
    return attachIntradayVwap(res.candles);
  }, [ceRaw, activeCeRow?.call.ltp, timeframe, isNseMode, liveBucketMs]);

  const peSeries = useMemo(() => {
    const res = applyLiveTickToOhlcSeries(peRaw, activePeRow?.put.ltp, timeframe, isNseMode, peAccRef.current, liveBucketMs);
    peAccRef.current = res.nextAccumulator;
    return attachIntradayVwap(res.candles);
  }, [peRaw, activePeRow?.put.ltp, timeframe, isNseMode, liveBucketMs]);

  const liveCountdown = useMemo(
    () => formatLiveBarCountdown(timeframe, isNseMode, liveNowMs),
    [timeframe, isNseMode, liveNowMs],
  );
  const sessionIsLive = liveCountdown !== null;

  const expectedMove = useMemo(() => computeExpectedMoveBand(data), [data]);
  const spotLevels = useMemo(() => {
    if (!showOiLevels || !data?.strikes?.length) return [];
    const out: Array<{ price: number; label: string; color: string; dashed?: boolean }> = [];
    const maxCall = data.strikes.reduce((best, cur) => (cur.call.oi > best.call.oi ? cur : best), data.strikes[0]);
    const maxPut = data.strikes.reduce((best, cur) => (cur.put.oi > best.put.oi ? cur : best), data.strikes[0]);
    if (maxCall?.call.oi > 0) {
      out.push({ price: maxCall.strike, label: `Call Wall ${maxCall.strike}`, color: '#F43F5E', dashed: true });
    }
    if (maxPut?.put.oi > 0) {
      out.push({ price: maxPut.strike, label: `Put Wall ${maxPut.strike}`, color: '#10B981', dashed: true });
    }
    if (data.maxPainStrike && data.maxPainStrike > 0) {
      out.push({ price: data.maxPainStrike, label: `Max Pain ${data.maxPainStrike}`, color: '#F59E0B', dashed: true });
    }
    if (expectedMove) {
      out.push({ price: expectedMove.upper1Sd, label: `+1 SD ${expectedMove.upper1Sd.toFixed(0)}`, color: '#38BDF8', dashed: true });
      out.push({ price: expectedMove.lower1Sd, label: `-1 SD ${expectedMove.lower1Sd.toFixed(0)}`, color: '#38BDF8', dashed: true });
    }
    return out;
  }, [showOiLevels, data, expectedMove]);

  const buildThreeTargets = (): [ScalperChartLaunchTarget, ScalperChartLaunchTarget, ScalperChartLaunchTarget] | null => {
    if (!activeCeRow || !activePeRow) return null;
    return [
      {
        instrumentId: spotTarget.instrumentId,
        symbol: spotTarget.symbol,
        label: `${underlying} Spot`,
        timeframe,
      },
      {
        instrumentId: buildContractInstrumentId(activeCeRow.call.symbol),
        symbol: activeCeRow.call.symbol,
        label: `${activeCeRow.strike} CE`,
        timeframe,
      },
      {
        instrumentId: buildContractInstrumentId(activePeRow.put.symbol),
        symbol: activePeRow.put.symbol,
        label: `${activePeRow.strike} PE`,
        timeframe,
      },
    ];
  };

  const palette = {
    bg: isDark ? '#0B0E14' : '#F8FAFC',
    panel: isDark ? '#131722' : '#FFFFFF',
    border: isDark ? 'rgba(255,255,255,0.09)' : '#E2E8F0',
    text: isDark ? '#E2E8F0' : '#0F172A',
    sub: isDark ? '#94A3B8' : '#64748B',
  };

  if (!data || !strikes.length || !activeCeRow || !activePeRow) {
    return (
      <div
        data-testid="option-scalper-split-view"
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
        Load an Option Chain first to open the 3-Screen Scalper (Spot + CE + PE).
      </div>
    );
  }

  return (
    <div
      data-testid="option-scalper-split-view"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
        backgroundColor: palette.bg,
        color: palette.text,
        overflow: 'hidden',
      }}
    >
      {/* Shared Scalper Control Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
          padding: '6px 10px',
          borderRadius: 8,
          backgroundColor: palette.panel,
          border: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Layers size={13} color="#2563EB" />
            3-Screen Scalper
          </span>

          <span
            data-testid="opt-scalper-live-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 7px',
              borderRadius: 999,
              fontSize: 10,
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
              backgroundColor: sessionIsLive ? 'rgba(16, 185, 129, 0.14)' : palette.bg,
              color: sessionIsLive ? '#10B981' : palette.sub,
              border: `1px solid ${sessionIsLive ? 'rgba(16, 185, 129, 0.35)' : palette.border}`,
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: sessionIsLive ? '#10B981' : '#64748B' }} />
            {sessionIsLive ? `LIVE · ${liveCountdown}` : 'SESSION CLOSED'}
          </span>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: palette.sub }}>
            <span>CE</span>
            <select
              data-testid="opt-scalper-ce-select"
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
                <option key={`sc-ce-${s.strike}`} value={s.strike}>
                  {s.strike} {s.isAtm ? '(ATM)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: palette.sub }}>
            <span>PE</span>
            <select
              data-testid="opt-scalper-pe-select"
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
                <option key={`sc-pe-${s.strike}`} value={s.strike}>
                  {s.strike} {s.isAtm ? '(ATM)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {/* Open All 3 in Full Main Chart Engine (Indicators + Drawing Levels!) */}
          {onOpen3MainTabs && (
            <button
              type="button"
              data-testid="opt-scalper-open-3-tabs"
              title="Open Spot, CE & PE in 3 separate full Main Chart tabs with all Indicators & Drawing Levels"
              onClick={() => {
                const targets = buildThreeTargets();
                if (!targets) return;
                const result = onOpen3MainTabs(targets);
                if (result?.blockedTargets && result.blockedTargets.length > 0) {
                  setBlockedTabLinks(result.blockedTargets);
                } else {
                  setBlockedTabLinks([]);
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4px 9px',
                borderRadius: 6,
                border: 'none',
                backgroundColor: '#2563EB',
                color: '#FFFFFF',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <Columns3 size={12} />
              Open 3 Main Tabs
            </button>
          )}

          {onOpen3SplitMainChart && (
            <button
              type="button"
              data-testid="opt-scalper-open-main-3split"
              title="Open Spot + CE + PE side-by-side inside one 3-Split Main Chart workspace (full Indicators & Drawing Tools)"
              onClick={() => {
                const targets = buildThreeTargets();
                if (!targets) return;
                setBlockedTabLinks([]);
                onOpen3SplitMainChart(targets);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4px 9px',
                borderRadius: 6,
                border: '1px solid rgba(56, 189, 248, 0.45)',
                backgroundColor: 'rgba(56, 189, 248, 0.14)',
                color: '#38BDF8',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <LayoutGrid size={12} />
              3-Split Main Chart
            </button>
          )}

          {onOpen3SplitBarReplay && (
            <button
              type="button"
              data-testid="opt-scalper-open-bar-replay"
              title="Practice on 100% Real Broker Historical Candles: opens Spot + CE + PE in 3-Split Main Chart with Scissors Cut-Line Bar Replay active"
              onClick={() => {
                const targets = buildThreeTargets();
                if (!targets) return;
                setBlockedTabLinks([]);
                onOpen3SplitBarReplay(targets);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4px 9px',
                borderRadius: 6,
                border: '1px solid rgba(16, 185, 129, 0.45)',
                backgroundColor: 'rgba(16, 185, 129, 0.14)',
                color: '#10B981',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <Scissors size={12} />
              Bar Replay (Real Data)
            </button>
          )}

          <div style={{ display: 'inline-flex', padding: 2, borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, gap: 2 }}>
            {SCALPER_TFS.map((tf) => (
              <button
                key={tf}
                type="button"
                data-testid={`opt-scalper-tf-${tf}`}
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
            onClick={() => setShowVwap((v) => !v)}
            style={{
              padding: '3px 7px',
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
            onClick={() => setShowOiLevels((v) => !v)}
            style={{
              padding: '3px 7px',
              borderRadius: 5,
              border: `1px solid ${showOiLevels ? '#38BDF8' : palette.border}`,
              backgroundColor: showOiLevels ? 'rgba(56, 189, 248, 0.14)' : palette.bg,
              color: showOiLevels ? '#38BDF8' : palette.sub,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            OI &amp; ±1SD
          </button>

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            title="Refresh all 3 charts"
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
        </div>
      </div>

      {/* Browser Popup-Blocker Fallback Strip (shows native direct <a> links if browser blocked tabs 2/3) */}
      {isWebBrowserRuntime() && blockedTabLinks.length > 0 && (
        <div
          data-testid="opt-scalper-popup-fallback"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '6px 10px',
            borderRadius: 7,
            backgroundColor: 'rgba(37, 99, 235, 0.14)',
            border: '1px solid rgba(37, 99, 235, 0.42)',
            fontSize: 11.5,
            flexShrink: 0,
          }}
        >
          <span style={{ color: palette.text }}>
            Browser ne extra tabs block kiye — direct click karke kholein (ya <strong>3-Split Main Chart</strong> use karein):
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {blockedTabLinks.map((t) => (
              <a
                key={t.instrumentId}
                href={buildChartBrowserTabUrl({
                  instrumentId: t.instrumentId,
                  symbol: t.symbol,
                  timeframe: t.timeframe,
                  exchange: isNseMode ? 'FYERS' : 'COINDCX',
                })}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() =>
                  setBlockedTabLinks((prev) => prev.filter((item) => item.instrumentId !== t.instrumentId))
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 9px',
                  borderRadius: 5,
                  backgroundColor: '#2563EB',
                  color: '#FFFFFF',
                  textDecoration: 'none',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                {t.label} <ExternalLink size={10} />
              </a>
            ))}
          </div>
        </div>
      )}

      {/* 3-Pane Responsive Split Grid: Spot on Left | CE Top-Right + PE Bottom-Right */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: 'minmax(320px, 1.12fr) minmax(320px, 1fr)',
          gap: 8,
          overflowY: 'auto',
        }}
      >
        {/* Pane 1: Underlying Spot */}
        <MiniScalperPane
          testId="opt-scalper-pane-spot"
          title={`${underlying} Spot`}
          subtitle={`${currencySymbol}${data.spotPrice.toLocaleString()}${expectedMove ? ` · ±1SD ${expectedMove.lower1Sd.toFixed(0)}–${expectedMove.upper1Sd.toFixed(0)}` : ''}`}
          accentColor="#38BDF8"
          currencySymbol={currencySymbol}
          isNseMode={isNseMode}
          isDark={isDark}
          candles={spotSeries}
          loading={loading}
          showVwap={showVwap}
          syncedHoverTs={syncedHoverTs}
          onHoverTs={setSyncedHoverTs}
          levels={spotLevels}
          band={showOiLevels && expectedMove ? { upper: expectedMove.upper1Sd, lower: expectedMove.lower1Sd } : null}
          actions={
            <button
              type="button"
              onClick={() =>
                onOpenFullChartTab({
                  instrumentId: spotTarget.instrumentId,
                  symbol: spotTarget.symbol,
                  timeframe,
                })
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 7px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: '#2563EB',
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <ExternalLink size={10} /> Full Tab
            </button>
          }
        />

        {/* Right Stack: Call CE + Put PE */}
        <div style={{ display: 'grid', gridTemplateRows: '1fr 1fr', gap: 8, minHeight: 0 }}>
          {/* Pane 2: Call Strike */}
          <MiniScalperPane
            testId="opt-scalper-pane-call"
            title={`${activeCeRow.strike} CE`}
            subtitle={`${currencySymbol}${activeCeRow.call.ltp.toFixed(2)} · Δ ${activeCeRow.call.delta.toFixed(2)} · IV ${activeCeRow.call.iv.toFixed(1)}%`}
            accentColor="#10B981"
            currencySymbol={currencySymbol}
            isNseMode={isNseMode}
            isDark={isDark}
            candles={ceSeries}
            loading={loading}
            showVwap={showVwap}
            syncedHoverTs={syncedHoverTs}
            onHoverTs={setSyncedHoverTs}
            actions={
              <>
                <button
                  type="button"
                  data-testid="opt-scalper-buy-ce"
                  onClick={() =>
                    onQuickTrade(
                      'BUY',
                      activeCeRow.call.symbol,
                      activeCeRow.call.ltp,
                      activeCeRow.strike,
                      'CALL',
                      activeCeRow.call.iv,
                      activeCeRow.call.delta,
                      activeCeRow.call.gamma,
                      activeCeRow.call.theta,
                      activeCeRow.call.vega,
                    )
                  }
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    border: 'none',
                    backgroundColor: '#059669',
                    color: '#FFFFFF',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  BUY
                </button>
                <button
                  type="button"
                  data-testid="opt-scalper-sell-ce"
                  onClick={() =>
                    onQuickTrade(
                      'SELL',
                      activeCeRow.call.symbol,
                      activeCeRow.call.ltp,
                      activeCeRow.strike,
                      'CALL',
                      activeCeRow.call.iv,
                      activeCeRow.call.delta,
                      activeCeRow.call.gamma,
                      activeCeRow.call.theta,
                      activeCeRow.call.vega,
                    )
                  }
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    border: 'none',
                    backgroundColor: '#E11D48',
                    color: '#FFFFFF',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  SELL
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onOpenFullChartTab({
                      instrumentId: buildContractInstrumentId(activeCeRow.call.symbol),
                      symbol: activeCeRow.call.symbol,
                      timeframe,
                    })
                  }
                  title="Open CE chart in new browser tab"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: '3px 5px',
                    borderRadius: 4,
                    border: `1px solid ${palette.border}`,
                    backgroundColor: palette.bg,
                    color: '#2563EB',
                    cursor: 'pointer',
                  }}
                >
                  <ExternalLink size={10} />
                </button>
              </>
            }
          />

          {/* Pane 3: Put Strike */}
          <MiniScalperPane
            testId="opt-scalper-pane-put"
            title={`${activePeRow.strike} PE`}
            subtitle={`${currencySymbol}${activePeRow.put.ltp.toFixed(2)} · Δ ${activePeRow.put.delta.toFixed(2)} · IV ${activePeRow.put.iv.toFixed(1)}%`}
            accentColor="#F43F5E"
            currencySymbol={currencySymbol}
            isNseMode={isNseMode}
            isDark={isDark}
            candles={peSeries}
            loading={loading}
            showVwap={showVwap}
            syncedHoverTs={syncedHoverTs}
            onHoverTs={setSyncedHoverTs}
            actions={
              <>
                <button
                  type="button"
                  data-testid="opt-scalper-buy-pe"
                  onClick={() =>
                    onQuickTrade(
                      'BUY',
                      activePeRow.put.symbol,
                      activePeRow.put.ltp,
                      activePeRow.strike,
                      'PUT',
                      activePeRow.put.iv,
                      activePeRow.put.delta,
                      activePeRow.put.gamma,
                      activePeRow.put.theta,
                      activePeRow.put.vega,
                    )
                  }
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    border: 'none',
                    backgroundColor: '#059669',
                    color: '#FFFFFF',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  BUY
                </button>
                <button
                  type="button"
                  data-testid="opt-scalper-sell-pe"
                  onClick={() =>
                    onQuickTrade(
                      'SELL',
                      activePeRow.put.symbol,
                      activePeRow.put.ltp,
                      activePeRow.strike,
                      'PUT',
                      activePeRow.put.iv,
                      activePeRow.put.delta,
                      activePeRow.put.gamma,
                      activePeRow.put.theta,
                      activePeRow.put.vega,
                    )
                  }
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    border: 'none',
                    backgroundColor: '#E11D48',
                    color: '#FFFFFF',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  SELL
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onOpenFullChartTab({
                      instrumentId: buildContractInstrumentId(activePeRow.put.symbol),
                      symbol: activePeRow.put.symbol,
                      timeframe,
                    })
                  }
                  title="Open PE chart in new browser tab"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: '3px 5px',
                    borderRadius: 4,
                    border: `1px solid ${palette.border}`,
                    backgroundColor: palette.bg,
                    color: '#2563EB',
                    cursor: 'pointer',
                  }}
                >
                  <ExternalLink size={10} />
                </button>
              </>
            }
          />
        </div>
      </div>
    </div>
  );
});
OptionScalperSplitView.displayName = 'OptionScalperSplitView';
