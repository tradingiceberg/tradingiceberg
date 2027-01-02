import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FastForward,
  Loader2,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  Square,
} from 'lucide-react';
import {
  CandlestickSeries,
  LineSeries,
  LineStyle,
  TickMarkType,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
} from '../../tv-engine';
import {
  formatBottomAxisTick,
  formatCrosshairAxisTime,
} from '../../chart-engine/CandlestickChartController';
import { backendClient } from '../../services/backend-client';
import { resolveOptionLotMeta } from '../../services/trading/ExchangeSpecEngine';
import type {
  CanonicalCandle,
  OptionChainSnapshot,
  OptionStrikeRow,
  Timeframe,
} from '../../types/market';
import {
  buildStrategyTemplateLegs,
  estimateOptionCharges,
  estimateStrategyMargin,
  type StrategyLeg,
  type StrategyTemplateId,
} from '../scanner/payoff-engine';
import { trimNsePostCloseAuctionBars } from './optionAnalyticsEngine';
import type { ScalperChartLaunchTarget } from './OptionScalperSplitView';

export interface OptionReplaySimulatorViewProps {
  data: OptionChainSnapshot | null;
  underlying: string;
  currencySymbol: string;
  isNseMode: boolean;
  isDark: boolean;
  buildContractInstrumentId?: (contractSymbol: string) => string;
  onOpen3SplitBarReplay?: (
    targets: [ScalperChartLaunchTarget, ScalperChartLaunchTarget, ScalperChartLaunchTarget],
  ) => void;
}

interface SimVirtualPosition {
  id: string;
  action: 'BUY' | 'SELL';
  side: 'CALL' | 'PUT';
  strike: number;
  contractSymbol: string;
  lots: number;
  entryPrice: number;
  entryTimeMs: number;
  entryIv: number;
}

interface SimTradeLogEntry {
  id: string;
  timeMs: number;
  kind: 'OPEN' | 'CLOSE';
  action: 'BUY' | 'SELL';
  side: 'CALL' | 'PUT';
  strike: number;
  lots: number;
  price: number;
  pnl: number | null;
}

interface RealContractTarget {
  key: string;
  strike: number;
  side: 'CALL' | 'PUT';
  symbol: string;
  instrumentId: string;
  liveIv: number;
}

export interface RealReplayStrikeQuote {
  strike: number;
  isAtm: boolean;
  callSymbol: string;
  putSymbol: string;
  callLtp: number | null;
  putLtp: number | null;
  callBar: CanonicalCandle | null;
  putBar: CanonicalCandle | null;
  callIv: number;
  putIv: number;
}

type SimChartLayoutMode = '1x' | '2x' | '3x';

/**
 * Binary-search lookup for the most recent REAL broker candle at or before `targetTsMs`.
 * Returns null if no real candle exists yet at `targetTsMs` — NEVER synthesizes fake prices.
 */
export function lookupRealCandleAtOrBefore(
  bars: readonly CanonicalCandle[] | undefined,
  targetTsMs: number,
): CanonicalCandle | null {
  if (!bars || bars.length === 0 || !Number.isFinite(targetTsMs)) return null;
  if (bars[0].openTimeMs > targetTsMs) return null;
  let lo = 0;
  let hi = bars.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].openTimeMs <= targetTsMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? bars[best] : null;
}

/**
 * Clamps Spot candles strictly to the overlapping real option candle window when
 * real historical CE/PE candles are available so users never replay bars with empty
 * pre-listing option history.
 */
export function clampSpotBarsToRealOptionWindow(
  spotBars: readonly CanonicalCandle[],
  optionCandlesByKey: ReadonlyMap<string, CanonicalCandle[]>,
): {
  bars: CanonicalCandle[];
  loadedContracts: number;
  overlapStartMs: number | null;
  overlapEndMs: number | null;
} {
  if (spotBars.length === 0) {
    return { bars: [], loadedContracts: 0, overlapStartMs: null, overlapEndMs: null };
  }
  let loadedContracts = 0;
  let earliestOptStart = Number.POSITIVE_INFINITY;
  let latestOptEnd = Number.NEGATIVE_INFINITY;

  optionCandlesByKey.forEach((arr) => {
    if (arr.length > 0) {
      loadedContracts += 1;
      if (arr[0].openTimeMs < earliestOptStart) earliestOptStart = arr[0].openTimeMs;
      const lastMs = arr[arr.length - 1].openTimeMs;
      if (lastMs > latestOptEnd) latestOptEnd = lastMs;
    }
  });

  if (loadedContracts === 0 || !Number.isFinite(earliestOptStart)) {
    return {
      bars: spotBars.slice(),
      loadedContracts: 0,
      overlapStartMs: spotBars[0].openTimeMs,
      overlapEndMs: spotBars[spotBars.length - 1].openTimeMs,
    };
  }

  const clamped = spotBars.filter(
    (b) => b.openTimeMs >= earliestOptStart && b.openTimeMs <= latestOptEnd + 60_000,
  );
  const finalBars = clamped.length >= 2 ? clamped : spotBars.slice();
  return {
    bars: finalBars,
    loadedContracts,
    overlapStartMs: finalBars[0].openTimeMs,
    overlapEndMs: finalBars[finalBars.length - 1].openTimeMs,
  };
}

function makeContractKey(strike: number, side: 'CALL' | 'PUT'): string {
  return `${strike}:${side}`;
}

function fmtSimTimestamp(tsMs: number, isNse: boolean): string {
  const d = new Date(isNse ? tsMs + 19_800_000 : tsMs);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
    d.getUTCMonth()
  ];
  return `${String(d.getUTCDate()).padStart(2, '0')} ${mon} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function fmtPnl(val: number, cur: string): string {
  if (!Number.isFinite(val)) return `${cur}0`;
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}${cur}${Math.abs(val).toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(val) >= 100 ? 0 : 2,
  })}`;
}

function computeSessionVwapSeries(
  bars: readonly CanonicalCandle[],
  isNse: boolean,
): Array<{ time: Time; value: number }> {
  const out: Array<{ time: Time; value: number }> = [];
  let prevDayKey = '';
  let cumPv = 0;
  let cumVol = 0;
  let prevSec = -1;
  for (const b of bars) {
    const sec = Math.floor(b.openTimeMs / 1000);
    if (sec <= prevSec) continue;
    prevSec = sec;
    const localMs = isNse ? b.openTimeMs + 19_800_000 : b.openTimeMs;
    const d = new Date(localMs);
    const dayKey = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    if (dayKey !== prevDayKey) {
      prevDayKey = dayKey;
      cumPv = 0;
      cumVol = 0;
    }
    const tp = (b.high + b.low + b.close) / 3;
    const vol = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 1;
    cumPv += tp * vol;
    cumVol += vol;
    out.push({ time: sec as Time, value: Number((cumPv / cumVol).toFixed(2)) });
  }
  return out;
}

interface RealReplayChartPaneProps {
  paneTestId: string;
  seriesKey: string;
  title: string;
  accentColor: string;
  bars: readonly CanonicalCandle[];
  emptyHint: string;
  loading?: boolean;
  isDark: boolean;
  isNseMode: boolean;
  currencySymbol: string;
  showVwap: boolean;
  onToggleVwap?: () => void;
  isCutMode: boolean;
  onCutAtTimeMs: (ms: number) => void;
  entryLines?: ReadonlyArray<{ price: number; action: 'BUY' | 'SELL'; lots: number }>;
  headerLeftExtra?: React.ReactNode;
  headerRightExtra?: React.ReactNode;
  resizeNonce: number;
  palette: {
    bg: string;
    panel: string;
    chartBg: string;
    border: string;
    text: string;
    sub: string;
    grid: string;
  };
}

/**
 * Reusable native TradingView-style interactive candlestick pane (`tv-engine`).
 * Powers Spot, CE, and PE replay panes in 1x / 2x / 3x layouts with synchronized
 * Bar Replay playback, VWAP overlay, entry price lines, and click-to-cut support.
 */
const RealReplayChartPane: React.FC<RealReplayChartPaneProps> = React.memo(
  ({
    paneTestId,
    seriesKey,
    title,
    accentColor,
    bars,
    emptyHint,
    loading,
    isDark,
    isNseMode,
    currencySymbol,
    showVwap,
    onToggleVwap,
    isCutMode,
    onCutAtTimeMs,
    entryLines,
    headerLeftExtra,
    headerRightExtra,
    resizeNonce,
    palette,
  }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const chartRef = useRef<IChartApi | null>(null);
    const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
    const vwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
    const priceLinesRef = useRef<IPriceLine[]>([]);
    const [engineReady, setEngineReady] = useState(false);
    const [hoverOhlc, setHoverOhlc] = useState<{
      open: number;
      high: number;
      low: number;
      close: number;
    } | null>(null);

    const isCutModeRef = useRef(isCutMode);
    isCutModeRef.current = isCutMode;
    const onCutRef = useRef(onCutAtTimeMs);
    onCutRef.current = onCutAtTimeMs;

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;

      let chart: IChartApi | null = null;
      try {
        const tzIana = isNseMode ? 'Asia/Kolkata' : 'UTC';
        chart = createChart(el, {
          width: Math.max(200, el.clientWidth || 480),
          height: Math.max(140, el.clientHeight || 260),
          layout: {
            background: { color: palette.chartBg },
            textColor: isDark ? '#989CA6' : '#131722',
            fontSize: 11,
          },
          grid: {
            vertLines: { color: palette.grid, visible: true },
            horzLines: { color: palette.grid, visible: true },
          },
          localization: {
            timeFormatter: (time: Time): string =>
              formatCrosshairAxisTime(time, undefined, tzIana, false, tzIana),
          },
          timeScale: {
            borderColor: palette.border,
            rightOffset: 6,
            timeVisible: true,
            secondsVisible: false,
            tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) =>
              formatBottomAxisTick(time, tickMarkType, undefined, {
                timezone: tzIana,
                exchangeTimezone: tzIana,
                showDateLabels: true,
                showTimeLabels: true,
              }),
          },
          rightPriceScale: {
            borderColor: palette.border,
            scaleMargins: { top: 0.08, bottom: 0.08 },
          },
          crosshair: { mode: 1 },
        });

        const cSeries = chart.addSeries(CandlestickSeries, {
          upColor: '#089981',
          downColor: '#F23645',
          borderUpColor: '#089981',
          borderDownColor: '#F23645',
          wickUpColor: '#089981',
          wickDownColor: '#F23645',
        });
        const vSeries = chart.addSeries(LineSeries, {
          color: '#F59E0B',
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
        });

        chartRef.current = chart;
        candleSeriesRef.current = cSeries;
        vwapSeriesRef.current = vSeries;
        setEngineReady(true);

        chart.subscribeClick((param) => {
          if (!isCutModeRef.current || !param.time) return;
          const clickedSec = Number(param.time);
          if (!Number.isFinite(clickedSec)) return;
          onCutRef.current(clickedSec * 1000);
        });

        chart.subscribeCrosshairMove((param) => {
          if (!param.time) {
            setHoverOhlc(null);
            return;
          }
          const bar = param.seriesData?.get(cSeries) as
            | { open: number; high: number; low: number; close: number }
            | undefined;
          if (bar && Number.isFinite(bar.close)) {
            setHoverOhlc({ open: bar.open, high: bar.high, low: bar.low, close: bar.close });
          }
        });
      } catch {
        chartRef.current = null;
        candleSeriesRef.current = null;
        vwapSeriesRef.current = null;
        setEngineReady(false);
      }

      const resizeChart = () => {
        if (!chartRef.current || !el) return;
        const rect = el.getBoundingClientRect();
        if (rect.width >= 100 && rect.height >= 90) {
          chartRef.current.applyOptions({
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          });
        }
      };
      resizeChart();
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resizeChart) : null;
      ro?.observe(el);

      return () => {
        ro?.disconnect();
        if (chart) {
          try {
            chart.remove();
          } catch {
            // ignore teardown error
          }
        }
        chartRef.current = null;
        candleSeriesRef.current = null;
        vwapSeriesRef.current = null;
        priceLinesRef.current = [];
        setEngineReady(false);
      };
    }, [isDark, isNseMode, palette.chartBg, palette.grid, palette.border]);

    // Trigger resize when layout/chain/positions drawer changes
    useEffect(() => {
      const el = containerRef.current;
      const chart = chartRef.current;
      if (!el || !chart) return;
      const raf = window.requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        if (rect.width >= 100 && rect.height >= 90) {
          chart.applyOptions({ width: Math.round(rect.width), height: Math.round(rect.height) });
        }
      });
      return () => window.cancelAnimationFrame(raf);
    }, [resizeNonce]);

    const prevSeriesKeyRef = useRef<string>('');
    useEffect(() => {
      const cSeries = candleSeriesRef.current;
      const vSeries = vwapSeriesRef.current;
      const chart = chartRef.current;
      if (!engineReady || !cSeries || !vSeries || !chart) return;

      const deduped: Array<{ time: Time; open: number; high: number; low: number; close: number }> =
        [];
      let prevSec = -1;
      for (const b of bars) {
        const sec = Math.floor(b.openTimeMs / 1000);
        if (sec <= prevSec) continue;
        prevSec = sec;
        deduped.push({
          time: sec as Time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
        });
      }
      cSeries.setData(deduped);

      if (showVwap && deduped.length > 0) {
        vSeries.applyOptions({ visible: true });
        vSeries.setData(computeSessionVwapSeries(bars, isNseMode));
      } else {
        vSeries.applyOptions({ visible: false });
        vSeries.setData([]);
      }

      for (const pl of priceLinesRef.current) {
        try {
          cSeries.removePriceLine(pl);
        } catch {
          // ignore
        }
      }
      priceLinesRef.current = [];
      if (entryLines && entryLines.length > 0) {
        for (const eline of entryLines) {
          const line = cSeries.createPriceLine({
            price: eline.price,
            color: eline.action === 'BUY' ? '#10B981' : '#F43F5E',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: `${eline.action} ${eline.lots}L @ ${currencySymbol}${eline.price.toFixed(2)}`,
          });
          priceLinesRef.current.push(line);
        }
      }

      if (prevSeriesKeyRef.current !== seriesKey && deduped.length > 0) {
        prevSeriesKeyRef.current = seriesKey;
        chart.timeScale().fitContent();
      }
    }, [engineReady, bars, showVwap, isNseMode, entryLines, currencySymbol, seriesKey]);

    const latestBar = bars[bars.length - 1] ?? null;
    const displayOhlc = hoverOhlc ?? latestBar;

    return (
      <div
        data-testid={paneTestId}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: palette.panel,
          borderRadius: 7,
          border: `1px solid ${isCutMode ? '#2962FF' : palette.border}`,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 5,
            padding: '3px 7px',
            borderBottom: `1px solid ${palette.border}`,
            fontSize: 10.5,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', minWidth: 0 }}>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                backgroundColor: accentColor,
                flexShrink: 0,
              }}
            />
            <strong style={{ fontSize: 11, color: palette.text, whiteSpace: 'nowrap' }}>
              {title}
            </strong>
            {headerLeftExtra}
            {displayOhlc && (
              <span
                style={{
                  fontSize: 10,
                  color: palette.sub,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                O <strong style={{ color: palette.text }}>{displayOhlc.open.toFixed(2)}</strong>{' '}
                H <strong style={{ color: '#10B981' }}>{displayOhlc.high.toFixed(2)}</strong>{' '}
                L <strong style={{ color: '#F43F5E' }}>{displayOhlc.low.toFixed(2)}</strong>{' '}
                C{' '}
                <strong
                  style={{
                    color: displayOhlc.close >= displayOhlc.open ? '#10B981' : '#F43F5E',
                  }}
                >
                  {displayOhlc.close.toFixed(2)}
                </strong>
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            {headerRightExtra}
            {onToggleVwap && (
              <button
                type="button"
                onClick={onToggleVwap}
                style={{
                  padding: '1px 5px',
                  borderRadius: 4,
                  border: `1px solid ${showVwap ? 'rgba(245, 158, 11, 0.5)' : palette.border}`,
                  backgroundColor: showVwap ? 'rgba(245, 158, 11, 0.14)' : 'transparent',
                  color: showVwap ? '#F59E0B' : palette.sub,
                  fontSize: 9.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                VWAP
              </button>
            )}
            <button
              type="button"
              title="Reset Chart Zoom"
              onClick={() => chartRef.current?.timeScale().fitContent()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: '1px 5px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.sub,
                fontSize: 9.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Maximize2 size={9} /> Fit
            </button>
          </div>
        </div>

        <div style={{ position: 'relative', flex: 1, minHeight: 110, width: '100%' }}>
          <div
            ref={containerRef}
            style={{
              width: '100%',
              height: '100%',
              cursor: isCutMode ? 'crosshair' : 'default',
            }}
          />

          {loading && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(11, 14, 20, 0.65)',
                color: palette.sub,
                fontSize: 11.5,
                zIndex: 4,
              }}
            >
              <Loader2 size={14} style={{ marginRight: 6, animation: 'spin 1s linear infinite' }} />
              Loading real candles...
            </div>
          )}

          {!loading && bars.length === 0 && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: palette.sub,
                fontSize: 11.5,
                padding: 12,
                textAlign: 'center',
                pointerEvents: 'none',
              }}
            >
              {emptyHint}
            </div>
          )}
        </div>
      </div>
    );
  },
);
RealReplayChartPane.displayName = 'RealReplayChartPane';

export const OptionReplaySimulatorView: React.FC<OptionReplaySimulatorViewProps> = React.memo(
  ({
    data,
    underlying,
    currencySymbol,
    isNseMode,
    isDark,
    buildContractInstrumentId,
    onOpen3SplitBarReplay,
  }) => {
    const [timeframe, setTimeframe] = useState<'1m' | '5m' | '15m'>('5m');
    const [spotCandlesRaw, setSpotCandlesRaw] = useState<CanonicalCandle[]>([]);
    const [optionCandlesByKey, setOptionCandlesByKey] = useState<Map<string, CanonicalCandle[]>>(
      () => new Map(),
    );
    const [loadingSpot, setLoadingSpot] = useState<boolean>(false);
    const [loadingOptionsProgress, setLoadingOptionsProgress] = useState<{
      done: number;
      total: number;
    } | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [cursorIdx, setCursorIdx] = useState<number>(20);
    const [isPlaying, setIsPlaying] = useState<boolean>(false);
    const [isCutMode, setIsCutMode] = useState<boolean>(false);
    const [speed, setSpeed] = useState<1 | 2 | 5 | 10>(2);

    // Default to 3x Split (Spot + CE + PE live together!), with 1x and 2x (Spot + Premium) quick switch
    const [layoutMode, setLayoutMode] = useState<SimChartLayoutMode>('3x');
    const [singleFocus, setSingleFocus] = useState<'SPOT' | 'CE' | 'PE'>('SPOT');
    const [split2PremiumSide, setSplit2PremiumSide] = useState<'CE' | 'PE'>('CE');
    const [selectedCeStrike, setSelectedCeStrike] = useState<number | null>(null);
    const [selectedPeStrike, setSelectedPeStrike] = useState<number | null>(null);
    const [showVwap, setShowVwap] = useState<boolean>(true);
    const [showChain, setShowChain] = useState<boolean>(true);
    const [positionsDrawerOpen, setPositionsDrawerOpen] = useState<boolean>(false);
    const [bottomTab, setBottomTab] = useState<'positions' | 'log'>('positions');
    const [noticeText, setNoticeText] = useState<string | null>(null);

    // Virtual Real-Data Paper Positions
    const [positions, setPositions] = useState<SimVirtualPosition[]>([]);
    const [tradeLog, setTradeLog] = useState<SimTradeLogEntry[]>([]);
    const [realizedPnl, setRealizedPnl] = useState<number>(0);
    const [chargesPaid, setChargesPaid] = useState<number>(0);
    const [peakPnl, setPeakPnl] = useState<number>(0);
    const [maxDrawdown, setMaxDrawdown] = useState<number>(0);

    const timelineBarsRef = useRef<CanonicalCandle[]>([]);

    const lotSize = useMemo(
      () =>
        resolveOptionLotMeta({
          underlying: data?.underlying || underlying,
          provider: isNseMode ? 'NSE' : 'COINDCX',
          backendMultiplier:
            isNseMode && data?.contractMultiplier && data.contractMultiplier > 1
              ? data.contractMultiplier
              : undefined,
        }).lotSize,
      [data?.underlying, data?.contractMultiplier, underlying, isNseMode],
    );

    const spotTarget = useMemo(() => {
      const clean = (data?.underlying || underlying || 'NIFTY').toUpperCase();
      const fyersSym =
        clean === 'NIFTY' ? 'NIFTY50' : clean === 'BANKNIFTY' ? 'NIFTYBANK' : clean;
      const isIdx = /^(?:NIFTY50|NIFTYBANK|FINNIFTY|MIDCPNIFTY|NIFTYNXT50|SENSEX|BANKEX)$/.test(
        fyersSym,
      );
      return isNseMode
        ? { instrumentId: `FYERS:${isIdx ? 'INDEX' : 'STOCK'}:${fyersSym}`, symbol: fyersSym }
        : { instrumentId: `COINDCX_FUTURES:B-${clean}_USDT`, symbol: `${clean}USDT` };
    }, [data?.underlying, underlying, isNseMode]);

    // Pick real active-expiry ATM ±4 strikes (9 strikes max = 18 real contracts) from live chain
    const realStrikeWindow = useMemo<OptionStrikeRow[]>(() => {
      const all = data?.strikes ?? [];
      if (all.length === 0) return [];
      let atmIdx = all.findIndex((r) => r.isAtm);
      if (atmIdx < 0) {
        const refSpot = data?.spotPrice || 0;
        let bestDist = Number.POSITIVE_INFINITY;
        all.forEach((r, idx) => {
          const d = Math.abs(r.strike - refSpot);
          if (d < bestDist) {
            bestDist = d;
            atmIdx = idx;
          }
        });
      }
      if (atmIdx < 0) atmIdx = Math.floor(all.length / 2);
      const start = Math.max(0, atmIdx - 4);
      const end = Math.min(all.length, atmIdx + 5);
      return all.slice(start, end);
    }, [data?.strikes, data?.spotPrice]);

    const realContractTargets = useMemo<RealContractTarget[]>(() => {
      const resolveId = (sym: string) =>
        buildContractInstrumentId
          ? buildContractInstrumentId(sym)
          : isNseMode
            ? `FYERS:OPTIONS:${sym}`
            : `OPTION:${sym}`;
      const list: RealContractTarget[] = [];
      for (const row of realStrikeWindow) {
        if (row.call?.symbol) {
          list.push({
            key: makeContractKey(row.strike, 'CALL'),
            strike: row.strike,
            side: 'CALL',
            symbol: row.call.symbol,
            instrumentId: resolveId(row.call.symbol),
            liveIv: row.call.iv || (isNseMode ? 15 : 50),
          });
        }
        if (row.put?.symbol) {
          list.push({
            key: makeContractKey(row.strike, 'PUT'),
            strike: row.strike,
            side: 'PUT',
            symbol: row.put.symbol,
            instrumentId: resolveId(row.put.symbol),
            liveIv: row.put.iv || (isNseMode ? 15 : 50),
          });
        }
      }
      return list;
    }, [realStrikeWindow, buildContractInstrumentId, isNseMode]);

    // Stable signature so live tick refreshes in OptionChainModal NEVER re-fetch historical candles
    const contractsFetchSignature = useMemo(
      () => realContractTargets.map((t) => `${t.key}=${t.instrumentId}`).join('|'),
      [realContractTargets],
    );
    const realContractTargetsRef = useRef<RealContractTarget[]>(realContractTargets);
    realContractTargetsRef.current = realContractTargets;
    const realStrikeWindowRef = useRef<OptionStrikeRow[]>(realStrikeWindow);
    realStrikeWindowRef.current = realStrikeWindow;

    // Default selected CE & PE strikes to ATM when window initializes/switches
    useEffect(() => {
      if (realStrikeWindow.length === 0) return;
      const atm =
        realStrikeWindow.find((r) => r.isAtm) ??
        realStrikeWindow[Math.floor(realStrikeWindow.length / 2)];
      if (!atm) return;
      setSelectedCeStrike((prev) =>
        prev !== null && realStrikeWindow.some((r) => r.strike === prev) ? prev : atm.strike,
      );
      setSelectedPeStrike((prev) =>
        prev !== null && realStrikeWindow.some((r) => r.strike === prev) ? prev : atm.strike,
      );
    }, [realStrikeWindow]);

    // Fetch 100% REAL historical broker candles for Spot + Active Expiry CE/PE strikes (ATM-first, rate-limit safe)
    useEffect(() => {
      let cancelled = false;
      setLoadingSpot(true);
      setLoadError(null);
      setNoticeText(null);
      setIsPlaying(false);
      setIsCutMode(false);
      setPositions([]);
      setTradeLog([]);
      setRealizedPnl(0);
      setChargesPaid(0);
      setPeakPnl(0);
      setMaxDrawdown(0);
      setOptionCandlesByKey(new Map());

      const fetchAllRealData = async () => {
        try {
          const spotRes = await backendClient.fetchCandles({
            instrumentId: spotTarget.instrumentId,
            symbol: spotTarget.symbol,
            timeframe: timeframe as Timeframe,
            limit: 320,
          });
          if (cancelled) return;
          const rawSpot = Array.isArray(spotRes?.candles) ? spotRes.candles : [];
          const cleanSpot = trimNsePostCloseAuctionBars(
            rawSpot
              .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
              .sort((a, b) => a.openTimeMs - b.openTimeMs),
            isNseMode,
          );
          setSpotCandlesRaw(cleanSpot);
          setLoadingSpot(false);
          if (cleanSpot.length === 0) {
            setLoadError(
              `No real historical ${timeframe} candles returned by broker for ${spotTarget.symbol}. Connect broker or switch timeframe.`,
            );
            setCursorIdx(0);
            return;
          }
          setCursorIdx(
            Math.min(cleanSpot.length - 1, Math.max(10, Math.floor(cleanSpot.length * 0.3))),
          );

          const atmRefStrike =
            realStrikeWindowRef.current.find((r) => r.isAtm)?.strike ??
            cleanSpot[cleanSpot.length - 1]?.close ??
            0;
          const targets = realContractTargetsRef.current
            .slice()
            .sort((a, b) => Math.abs(a.strike - atmRefStrike) - Math.abs(b.strike - atmRefStrike));
          if (targets.length === 0) {
            setLoadingOptionsProgress(null);
            return;
          }
          setLoadingOptionsProgress({ done: 0, total: targets.length });
          const nextMap = new Map<string, CanonicalCandle[]>();
          const isTestRuntime =
            typeof import.meta !== 'undefined' &&
            Boolean((import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test');
          const sleepMs = (ms: number) =>
            isTestRuntime ? Promise.resolve() : new Promise<void>((r) => window.setTimeout(r, ms));
          const fetchOneContract = async (t: RealContractTarget): Promise<boolean> => {
            try {
              const res = await backendClient.fetchCandles({
                instrumentId: t.instrumentId,
                symbol: t.symbol,
                timeframe: timeframe as Timeframe,
                limit: 320,
              });
              const rawBars = Array.isArray(res?.candles) ? res.candles : [];
              const cleaned = trimNsePostCloseAuctionBars(
                rawBars
                  .filter(
                    (c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0,
                  )
                  .sort((a, b) => a.openTimeMs - b.openTimeMs),
                isNseMode,
              );
              if (cleaned.length > 0) {
                nextMap.set(t.key, cleaned);
                return true;
              }
            } catch {
              // Retried once below; never synthesize fake bars
            }
            return false;
          };

          let completed = 0;
          const failedTargets: RealContractTarget[] = [];
          const BATCH_SIZE = 2;

          for (let i = 0; i < targets.length; i += BATCH_SIZE) {
            if (cancelled) return;
            if (i > 0) {
              await sleepMs(240);
              if (cancelled) return;
            }
            const chunk = targets.slice(i, i + BATCH_SIZE);
            const results = await Promise.all(
              chunk.map(async (t) => {
                const ok = await fetchOneContract(t);
                completed += 1;
                return { t, ok };
              }),
            );
            if (cancelled) return;
            for (const r of results) {
              if (!r.ok) failedTargets.push(r.t);
            }
            setLoadingOptionsProgress({ done: completed, total: targets.length });
            setOptionCandlesByKey(new Map(nextMap));
          }

          if (failedTargets.length > 0 && !cancelled) {
            await sleepMs(650);
            for (let i = 0; i < failedTargets.length; i += BATCH_SIZE) {
              if (cancelled) return;
              if (i > 0) {
                await sleepMs(300);
                if (cancelled) return;
              }
              const chunk = failedTargets.slice(i, i + BATCH_SIZE);
              await Promise.all(chunk.map((t) => fetchOneContract(t)));
              if (cancelled) return;
              setOptionCandlesByKey(new Map(nextMap));
            }
          }
          if (!cancelled) {
            setLoadingOptionsProgress(null);
          }
        } catch {
          if (!cancelled) {
            setSpotCandlesRaw([]);
            setLoadingSpot(false);
            setLoadingOptionsProgress(null);
            setLoadError('Failed to fetch real broker historical candles.');
          }
        }
      };

      void fetchAllRealData();
      return () => {
        cancelled = true;
      };
    }, [
      spotTarget.instrumentId,
      spotTarget.symbol,
      timeframe,
      isNseMode,
      contractsFetchSignature,
    ]);

    // Strictly clamp timeline to the overlapping real broker option data window
    const clampedTimeline = useMemo(
      () => clampSpotBarsToRealOptionWindow(spotCandlesRaw, optionCandlesByKey),
      [spotCandlesRaw, optionCandlesByKey],
    );
    const candles = clampedTimeline.bars;
    timelineBarsRef.current = candles;

    useEffect(() => {
      if (candles.length === 0) {
        setCursorIdx(0);
        return;
      }
      setCursorIdx((prev) => (prev >= candles.length ? Math.max(0, candles.length - 1) : prev));
    }, [candles.length]);

    // Playback timer
    useEffect(() => {
      if (!isPlaying || candles.length === 0) return;
      const ms = Math.max(90, Math.round(900 / speed));
      const timer = setInterval(() => {
        setCursorIdx((prev) => {
          if (prev >= candles.length - 1) {
            setIsPlaying(false);
            return prev;
          }
          return prev + 1;
        });
      }, ms);
      return () => clearInterval(timer);
    }, [isPlaying, speed, candles.length]);

    const currentBar = candles[cursorIdx] ?? null;

    // 100% REAL Option Chain table at currentBar.openTimeMs (zero Black-Scholes synthesis!)
    const realChainRows = useMemo<RealReplayStrikeQuote[]>(() => {
      if (!currentBar || realStrikeWindow.length === 0) return [];
      const curTs = currentBar.openTimeMs;
      let atmStrike = realStrikeWindow[0].strike;
      let minDist = Number.POSITIVE_INFINITY;
      for (const r of realStrikeWindow) {
        const d = Math.abs(r.strike - currentBar.close);
        if (d < minDist) {
          minDist = d;
          atmStrike = r.strike;
        }
      }
      return realStrikeWindow.map((r) => {
        const ceBars = optionCandlesByKey.get(makeContractKey(r.strike, 'CALL'));
        const peBars = optionCandlesByKey.get(makeContractKey(r.strike, 'PUT'));
        const ceBar = lookupRealCandleAtOrBefore(ceBars, curTs);
        const peBar = lookupRealCandleAtOrBefore(peBars, curTs);
        return {
          strike: r.strike,
          isAtm: r.strike === atmStrike,
          callSymbol: r.call?.symbol || '',
          putSymbol: r.put?.symbol || '',
          callLtp: ceBar ? ceBar.close : null,
          putLtp: peBar ? peBar.close : null,
          callBar: ceBar,
          putBar: peBar,
          callIv: r.call?.iv || (isNseMode ? 15 : 50),
          putIv: r.put?.iv || (isNseMode ? 15 : 50),
        };
      });
    }, [currentBar, realStrikeWindow, optionCandlesByKey, isNseMode]);

    // Real-data MTM calculation for open positions
    const positionStats = useMemo(() => {
      let unrealized = 0;
      const curTs = currentBar?.openTimeMs ?? 0;
      const enriched = positions.map((pos) => {
        const contractBars = optionCandlesByKey.get(makeContractKey(pos.strike, pos.side));
        const realBar = curTs > 0 ? lookupRealCandleAtOrBefore(contractBars, curTs) : null;
        const currLtp = realBar ? realBar.close : pos.entryPrice;
        const hasRealMark = Boolean(realBar);
        const unitPnl =
          pos.action === 'BUY' ? currLtp - pos.entryPrice : pos.entryPrice - currLtp;
        const mtm = unitPnl * pos.lots * lotSize;
        unrealized += mtm;
        return { ...pos, currLtp, hasRealMark, mtm };
      });
      return { enriched, unrealized };
    }, [positions, optionCandlesByKey, currentBar?.openTimeMs, lotSize]);

    const totalNetPnl = realizedPnl + positionStats.unrealized - chargesPaid;

    useEffect(() => {
      if (positions.length === 0 && tradeLog.length === 0) return;
      setPeakPnl((prevPeak) => {
        const nextPeak = Math.max(prevPeak, totalNetPnl);
        setMaxDrawdown((prevDd) => Math.max(prevDd, nextPeak - totalNetPnl));
        return nextPeak;
      });
    }, [totalNetPnl, positions.length, tradeLog.length]);

    const strategyLegsForMargin = useMemo<StrategyLeg[]>(
      () =>
        positions.map((p) => ({
          id: p.id,
          action: p.action,
          side: p.side,
          strike: p.strike,
          lots: p.lots,
          premium: p.entryPrice,
          iv: p.entryIv,
          enabled: true,
        })),
      [positions],
    );

    const marginEst = useMemo(
      () =>
        estimateStrategyMargin(
          strategyLegsForMargin,
          currentBar?.close || 0,
          lotSize,
          isNseMode,
        ),
      [strategyLegsForMargin, currentBar?.close, lotSize, isNseMode],
    );

    const enterVirtualLeg = useCallback(
      (action: 'BUY' | 'SELL', side: 'CALL' | 'PUT', strike: number, lots = 1) => {
        if (!currentBar) return;
        const row = realChainRows.find((r) => Math.abs(r.strike - strike) < 1e-6);
        if (!row) return;
        const realLtp = side === 'CALL' ? row.callLtp : row.putLtp;
        const contractSymbol = side === 'CALL' ? row.callSymbol : row.putSymbol;
        const iv = side === 'CALL' ? row.callIv : row.putIv;
        if (realLtp === null || !Number.isFinite(realLtp) || realLtp <= 0) {
          setNoticeText(
            `Real broker candle unavailable for ${strike} ${side === 'CALL' ? 'CE' : 'PE'} at ${fmtSimTimestamp(currentBar.openTimeMs, isNseMode)}.`,
          );
          return;
        }
        setNoticeText(null);
        const fee = estimateOptionCharges(
          [{ id: 'tmp', action, side, strike, lots, premium: realLtp, iv, enabled: true }],
          lotSize,
          isNseMode,
          currentBar.close,
        ).totalCharges;
        const id = `sim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setPositions((prev) => [
          ...prev,
          {
            id,
            action,
            side,
            strike,
            contractSymbol,
            lots,
            entryPrice: realLtp,
            entryTimeMs: currentBar.openTimeMs,
            entryIv: iv,
          },
        ]);
        setChargesPaid((prev) => prev + fee);
        setPositionsDrawerOpen(true);
        setBottomTab('positions');
        setTradeLog((prev) => [
          {
            id: `log-${id}`,
            timeMs: currentBar.openTimeMs,
            kind: 'OPEN',
            action,
            side,
            strike,
            lots,
            price: realLtp,
            pnl: null,
          },
          ...prev.slice(0, 49),
        ]);
      },
      [currentBar, realChainRows, lotSize, isNseMode],
    );

    const enterPresetStrategy = useCallback(
      (tpl: StrategyTemplateId) => {
        if (!currentBar || realChainRows.length === 0) return;
        const availableRows = realChainRows.filter(
          (r) => r.callLtp !== null && r.putLtp !== null,
        );
        if (availableRows.length === 0) {
          setNoticeText(
            'Real broker option candles are still loading or unavailable at this bar.',
          );
          return;
        }
        const byStrike = new Map(realStrikeWindow.map((sr) => [sr.strike, sr]));
        const realOnlySnapshot: OptionChainSnapshot = {
          ...(data || {
            provider: isNseMode ? 'NSE' : 'COINDCX',
            spotChange24hPct: 0,
            availableExpiries: [],
            selectedExpiry: '',
            dte: 1,
            totalCallOi: 0,
            totalPutOi: 0,
            pcrRatio: 1,
            source: 'real_replay',
            dataProvenance: 'EXCHANGE_REAL' as const,
          }),
          underlying: (data?.underlying || underlying || 'NIFTY').toUpperCase(),
          spotPrice: currentBar.close,
          updatedAtMs: currentBar.openTimeMs,
          strikes: availableRows
            .map((r) => {
              const src = byStrike.get(r.strike);
              if (!src) return null;
              return {
                ...src,
                isAtm: r.isAtm,
                distanceFromSpotPct:
                  currentBar.close > 0 ? ((r.strike - currentBar.close) / currentBar.close) * 100 : 0,
                call: {
                  ...src.call,
                  ltp: r.callLtp!,
                  bid: r.callLtp!,
                  ask: r.callLtp!,
                  volume: r.callBar?.volume || 0,
                },
                put: {
                  ...src.put,
                  ltp: r.putLtp!,
                  bid: r.putLtp!,
                  ask: r.putLtp!,
                  volume: r.putBar?.volume || 0,
                },
              };
            })
            .filter((row): row is OptionStrikeRow => row !== null),
        };
        const legs = buildStrategyTemplateLegs(tpl, realOnlySnapshot);
        legs.forEach((leg) => enterVirtualLeg(leg.action, leg.side, leg.strike, leg.lots));
      },
      [currentBar, realChainRows, realStrikeWindow, data, underlying, isNseMode, enterVirtualLeg],
    );

    const exitVirtualPosition = useCallback(
      (posId: string) => {
        if (!currentBar) return;
        const target = positionStats.enriched.find((p) => p.id === posId);
        if (!target) return;
        const exitPrice = target.currLtp;
        const unitPnl =
          target.action === 'BUY'
            ? exitPrice - target.entryPrice
            : target.entryPrice - exitPrice;
        const legPnl = unitPnl * target.lots * lotSize;
        const closeFee = estimateOptionCharges(
          [
            {
              id: 'tmp',
              action: target.action === 'BUY' ? 'SELL' : 'BUY',
              side: target.side,
              strike: target.strike,
              lots: target.lots,
              premium: exitPrice,
              iv: target.entryIv,
              enabled: true,
            },
          ],
          lotSize,
          isNseMode,
          currentBar.close,
        ).totalCharges;
        setPositions((prev) => prev.filter((p) => p.id !== posId));
        setRealizedPnl((prev) => prev + legPnl);
        setChargesPaid((prev) => prev + closeFee);
        setTradeLog((prev) => [
          {
            id: `log-close-${posId}-${Date.now()}`,
            timeMs: currentBar.openTimeMs,
            kind: 'CLOSE',
            action: target.action === 'BUY' ? 'SELL' : 'BUY',
            side: target.side,
            strike: target.strike,
            lots: target.lots,
            price: exitPrice,
            pnl: legPnl - closeFee,
          },
          ...prev.slice(0, 49),
        ]);
      },
      [currentBar, positionStats.enriched, lotSize, isNseMode],
    );

    const squareOffAll = useCallback(() => {
      if (!currentBar || positionStats.enriched.length === 0) return;
      let totalClosePnl = 0;
      let totalCloseFee = 0;
      const newLogs: SimTradeLogEntry[] = [];
      for (const target of positionStats.enriched) {
        const exitPrice = target.currLtp;
        const unitPnl =
          target.action === 'BUY'
            ? exitPrice - target.entryPrice
            : target.entryPrice - exitPrice;
        const legPnl = unitPnl * target.lots * lotSize;
        const closeFee = estimateOptionCharges(
          [
            {
              id: 'tmp',
              action: target.action === 'BUY' ? 'SELL' : 'BUY',
              side: target.side,
              strike: target.strike,
              lots: target.lots,
              premium: exitPrice,
              iv: target.entryIv,
              enabled: true,
            },
          ],
          lotSize,
          isNseMode,
          currentBar.close,
        ).totalCharges;
        totalClosePnl += legPnl;
        totalCloseFee += closeFee;
        newLogs.push({
          id: `log-sq-${target.id}-${Date.now()}`,
          timeMs: currentBar.openTimeMs,
          kind: 'CLOSE',
          action: target.action === 'BUY' ? 'SELL' : 'BUY',
          side: target.side,
          strike: target.strike,
          lots: target.lots,
          price: exitPrice,
          pnl: legPnl - closeFee,
        });
      }
      setPositions([]);
      setRealizedPnl((prev) => prev + totalClosePnl);
      setChargesPaid((prev) => prev + totalCloseFee);
      setTradeLog((prev) => [...newLogs, ...prev].slice(0, 50));
    }, [currentBar, positionStats.enriched, lotSize, isNseMode]);

    const resetSession = useCallback(() => {
      setIsPlaying(false);
      setIsCutMode(false);
      setPositions([]);
      setTradeLog([]);
      setRealizedPnl(0);
      setChargesPaid(0);
      setPeakPnl(0);
      setMaxDrawdown(0);
      setNoticeText(null);
      setCursorIdx(
        Math.min(Math.max(0, candles.length - 1), Math.max(10, Math.floor(candles.length * 0.25))),
      );
    }, [candles.length]);

    const stepBars = useCallback(
      (delta: number) => {
        setIsPlaying(false);
        setCursorIdx((prev) => Math.max(0, Math.min(Math.max(0, candles.length - 1), prev + delta)));
      },
      [candles.length],
    );

    const handleCutAtTimeMs = useCallback((clickedMs: number) => {
      const allSpot = timelineBarsRef.current;
      if (allSpot.length === 0) return;
      let bestIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < allSpot.length; i += 1) {
        const d = Math.abs(allSpot[i].openTimeMs - clickedMs);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      setIsPlaying(false);
      setCursorIdx(bestIdx);
      setIsCutMode(false);
    }, []);

    // Leak-free real candle slices for Spot, Selected CE, and Selected PE
    const curTs = currentBar?.openTimeMs ?? Number.POSITIVE_INFINITY;
    const spotVisibleBars = useMemo(
      () => (isCutMode ? candles : candles.slice(0, cursorIdx + 1)),
      [isCutMode, candles, cursorIdx],
    );
    const ceVisibleBars = useMemo(() => {
      if (selectedCeStrike === null) return [];
      const full = optionCandlesByKey.get(makeContractKey(selectedCeStrike, 'CALL')) ?? [];
      return isCutMode ? full : full.filter((b) => b.openTimeMs <= curTs);
    }, [selectedCeStrike, optionCandlesByKey, isCutMode, curTs]);

    const peVisibleBars = useMemo(() => {
      if (selectedPeStrike === null) return [];
      const full = optionCandlesByKey.get(makeContractKey(selectedPeStrike, 'PUT')) ?? [];
      return isCutMode ? full : full.filter((b) => b.openTimeMs <= curTs);
    }, [selectedPeStrike, optionCandlesByKey, isCutMode, curTs]);

    const ceEntryLines = useMemo(
      () =>
        selectedCeStrike === null
          ? []
          : positions
              .filter((p) => p.side === 'CALL' && p.strike === selectedCeStrike)
              .map((p) => ({ price: p.entryPrice, action: p.action, lots: p.lots })),
      [positions, selectedCeStrike],
    );
    const peEntryLines = useMemo(
      () =>
        selectedPeStrike === null
          ? []
          : positions
              .filter((p) => p.side === 'PUT' && p.strike === selectedPeStrike)
              .map((p) => ({ price: p.entryPrice, action: p.action, lots: p.lots })),
      [positions, selectedPeStrike],
    );

    const activeCeQuote = useMemo(
      () => realChainRows.find((r) => r.strike === selectedCeStrike) ?? null,
      [realChainRows, selectedCeStrike],
    );
    const activePeQuote = useMemo(
      () => realChainRows.find((r) => r.strike === selectedPeStrike) ?? null,
      [realChainRows, selectedPeStrike],
    );

    const palette = useMemo(
      () => ({
        bg: isDark ? '#0B0F19' : '#F8FAFC',
        panel: isDark ? '#111827' : '#FFFFFF',
        chartBg: isDark ? '#0B0E14' : '#FFFFFF',
        border: isDark ? '#1F2937' : '#E2E8F0',
        text: isDark ? '#E5E7EB' : '#0F172A',
        sub: isDark ? '#94A3B8' : '#64748B',
        grid: isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(15, 23, 42, 0.08)',
      }),
      [isDark],
    );

    const resizeNonce =
      (showChain ? 1 : 0) +
      (positionsDrawerOpen ? 2 : 0) +
      (layoutMode === '1x' ? 4 : layoutMode === '2x' ? 8 : 16);

    const handleOpen3SplitReplay = useCallback(() => {
      if (!onOpen3SplitBarReplay) return;
      const atm =
        realStrikeWindow.find((r) => r.isAtm) ??
        realStrikeWindow[Math.floor(realStrikeWindow.length / 2)];
      const ceRow =
        realStrikeWindow.find((r) => r.strike === selectedCeStrike) ?? atm ?? null;
      const peRow =
        realStrikeWindow.find((r) => r.strike === selectedPeStrike) ?? atm ?? null;
      if (!ceRow?.call?.symbol || !peRow?.put?.symbol) return;
      const resolveId = (sym: string) =>
        buildContractInstrumentId
          ? buildContractInstrumentId(sym)
          : isNseMode
            ? `FYERS:OPTIONS:${sym}`
            : `OPTION:${sym}`;
      onOpen3SplitBarReplay([
        {
          instrumentId: spotTarget.instrumentId,
          symbol: spotTarget.symbol,
          label: `${data?.underlying || underlying} Spot`,
          timeframe: timeframe as Timeframe,
        },
        {
          instrumentId: resolveId(ceRow.call.symbol),
          symbol: ceRow.call.symbol,
          label: `${ceRow.strike} CE`,
          timeframe: timeframe as Timeframe,
        },
        {
          instrumentId: resolveId(peRow.put.symbol),
          symbol: peRow.put.symbol,
          label: `${peRow.strike} PE`,
          timeframe: timeframe as Timeframe,
        },
      ]);
    }, [
      onOpen3SplitBarReplay,
      realStrikeWindow,
      selectedCeStrike,
      selectedPeStrike,
      buildContractInstrumentId,
      isNseMode,
      spotTarget.instrumentId,
      spotTarget.symbol,
      data?.underlying,
      underlying,
      timeframe,
    ]);

    const stepMin = timeframe === '1m' ? 1 : timeframe === '5m' ? 5 : 15;
    const hasRealOptionData = clampedTimeline.loadedContracts > 0;
    const totalContractsTarget = realContractTargets.length;
    const toggleVwap = useCallback(() => setShowVwap((v) => !v), []);

    const ceQuickTradeButtons =
      selectedCeStrike !== null && activeCeQuote?.callLtp != null ? (
        <span style={{ display: 'inline-flex', gap: 2 }}>
          <button
            type="button"
            title={`Buy ${selectedCeStrike} CE @ ${currencySymbol}${activeCeQuote.callLtp.toFixed(2)}`}
            onClick={() => enterVirtualLeg('BUY', 'CALL', selectedCeStrike, 1)}
            style={{
              padding: '1px 5px',
              borderRadius: 3,
              border: 'none',
              backgroundColor: '#059669',
              color: '#fff',
              fontSize: 9.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            B
          </button>
          <button
            type="button"
            title={`Sell ${selectedCeStrike} CE @ ${currencySymbol}${activeCeQuote.callLtp.toFixed(2)}`}
            onClick={() => enterVirtualLeg('SELL', 'CALL', selectedCeStrike, 1)}
            style={{
              padding: '1px 5px',
              borderRadius: 3,
              border: 'none',
              backgroundColor: '#E11D48',
              color: '#fff',
              fontSize: 9.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            S
          </button>
        </span>
      ) : null;

    const peQuickTradeButtons =
      selectedPeStrike !== null && activePeQuote?.putLtp != null ? (
        <span style={{ display: 'inline-flex', gap: 2 }}>
          <button
            type="button"
            title={`Buy ${selectedPeStrike} PE @ ${currencySymbol}${activePeQuote.putLtp.toFixed(2)}`}
            onClick={() => enterVirtualLeg('BUY', 'PUT', selectedPeStrike, 1)}
            style={{
              padding: '1px 5px',
              borderRadius: 3,
              border: 'none',
              backgroundColor: '#059669',
              color: '#fff',
              fontSize: 9.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            B
          </button>
          <button
            type="button"
            title={`Sell ${selectedPeStrike} PE @ ${currencySymbol}${activePeQuote.putLtp.toFixed(2)}`}
            onClick={() => enterVirtualLeg('SELL', 'PUT', selectedPeStrike, 1)}
            style={{
              padding: '1px 5px',
              borderRadius: 3,
              border: 'none',
              backgroundColor: '#E11D48',
              color: '#fff',
              fontSize: 9.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            S
          </button>
        </span>
      ) : null;

    return (
      <div
        data-testid="option-replay-simulator-view"
        style={{
          flex: 1,
          minWidth: 0,
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '6px 8px',
          height: '100%',
          minHeight: 0,
          backgroundColor: palette.bg,
          color: palette.text,
          overflow: 'hidden',
        }}
      >
        {/* Single Compact Control Bar (No Scrubber Bar — Maximum Chart Height!) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 6,
            padding: '5px 8px',
            borderRadius: 7,
            backgroundColor: palette.panel,
            border: `1px solid ${palette.border}`,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              data-testid="opt-sim-real-data-badge"
              title="100% Real Broker Historical Candles — Zero synthetic Black-Scholes prices"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 7px',
                borderRadius: 5,
                fontSize: 10.5,
                fontWeight: 700,
                backgroundColor: hasRealOptionData
                  ? 'rgba(16, 185, 129, 0.14)'
                  : 'rgba(245, 158, 11, 0.14)',
                color: hasRealOptionData ? '#10B981' : '#F59E0B',
                border: `1px solid ${hasRealOptionData ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.35)'}`,
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  backgroundColor: hasRealOptionData ? '#10B981' : '#F59E0B',
                }}
              />
              {hasRealOptionData
                ? `100% REAL DATA · ${clampedTimeline.loadedContracts}/${totalContractsTarget}`
                : loadingOptionsProgress
                  ? `Loading ${loadingOptionsProgress.done}/${loadingOptionsProgress.total}...`
                  : 'REAL DATA ONLY'}
            </span>

            {currentBar && (
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 5,
                  backgroundColor: 'rgba(56, 189, 248, 0.14)',
                  color: '#38BDF8',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {fmtSimTimestamp(currentBar.openTimeMs, isNseMode)} · Spot {currencySymbol}
                {currentBar.close.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
              </span>
            )}

            <div
              style={{
                display: 'inline-flex',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                overflow: 'hidden',
              }}
            >
              {(['1m', '5m', '15m'] as const).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  data-testid={`opt-sim-tf-${tf}`}
                  onClick={() => setTimeframe(tf)}
                  style={{
                    padding: '2px 7px',
                    border: 'none',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    backgroundColor: timeframe === tf ? '#2563EB' : 'transparent',
                    color: timeframe === tf ? '#fff' : palette.sub,
                  }}
                >
                  {tf}
                </button>
              ))}
            </div>

            {/* 1x / 2x (Spot+Prem) / 3x (Spot+CE+PE) Chart Layout Toggle */}
            <div
              style={{
                display: 'inline-flex',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                overflow: 'hidden',
              }}
              title="Switch Simulator chart layout: 1x Single, 2x Spot + Premium, 3x Spot + CE + PE"
            >
              {(
                [
                  ['1x', '1x'],
                  ['2x', '2x Spot+Prem'],
                  ['3x', '3x Spot+CE+PE'],
                ] as const
              ).map(([mode, lbl]) => (
                <button
                  key={mode}
                  type="button"
                  data-testid={`opt-sim-layout-${mode}`}
                  onClick={() => setLayoutMode(mode)}
                  style={{
                    padding: '2px 7px',
                    border: 'none',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    backgroundColor: layoutMode === mode ? '#0F766E' : 'transparent',
                    color: layoutMode === mode ? '#FFFFFF' : palette.sub,
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <button
              type="button"
              data-testid="opt-sim-cut-mode"
              disabled={candles.length === 0}
              onClick={() => {
                setIsPlaying(false);
                setIsCutMode((v) => !v);
              }}
              title="Scissors Cut Mode: click any candle on Spot, CE or PE chart to start Bar Replay from that bar"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '3px 8px',
                borderRadius: 5,
                border: `1px solid ${isCutMode ? '#2962FF' : palette.border}`,
                backgroundColor: isCutMode ? 'rgba(41, 98, 255, 0.22)' : palette.bg,
                color: isCutMode ? '#60A5FA' : palette.text,
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <Scissors size={11} />
              {isCutMode ? 'Click Candle...' : 'Cut Bar'}
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="opt-sim-step-back"
              disabled={candles.length === 0 || cursorIdx <= 0}
              onClick={() => stepBars(-1)}
              title="Step Back 1 Bar"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '4px 6px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.text,
                cursor: 'pointer',
              }}
            >
              <SkipBack size={11} />
            </button>
            <button
              type="button"
              data-testid="opt-sim-play-btn"
              disabled={candles.length === 0}
              onClick={() => {
                setIsCutMode(false);
                setIsPlaying((p) => !p);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 10px',
                borderRadius: 5,
                border: 'none',
                backgroundColor: isPlaying ? '#D97706' : '#2563EB',
                color: '#fff',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {isPlaying ? <Pause size={11} /> : <Play size={11} />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              data-testid="opt-sim-step-bar"
              disabled={candles.length === 0}
              onClick={() => stepBars(1)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '4px 7px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.text,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <SkipForward size={11} /> +{stepMin}m
            </button>
            <button
              type="button"
              data-testid="opt-sim-step-30m"
              disabled={candles.length === 0}
              onClick={() => stepBars(Math.max(1, Math.round(30 / stepMin)))}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '4px 7px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.text,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <FastForward size={11} /> +30m
            </button>
            <button
              type="button"
              data-testid="opt-sim-step-1h"
              disabled={candles.length === 0}
              onClick={() => stepBars(Math.max(1, Math.round(60 / stepMin)))}
              style={{
                padding: '4px 7px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.text,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              +1h
            </button>
            <select
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value) as 1 | 2 | 5 | 10)}
              style={{
                backgroundColor: palette.bg,
                color: palette.text,
                border: `1px solid ${palette.border}`,
                borderRadius: 5,
                padding: '3px 5px',
                fontSize: 10.5,
              }}
            >
              {[1, 2, 5, 10].map((s) => (
                <option key={s} value={s}>
                  {s}x
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="opt-sim-reset-btn"
              onClick={resetSession}
              title="Reset simulator positions & timeline"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '4px 7px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.sub,
                cursor: 'pointer',
              }}
            >
              <RotateCcw size={11} />
            </button>

            {onOpen3SplitBarReplay && (
              <button
                type="button"
                data-testid="opt-sim-open-3split-replay"
                onClick={handleOpen3SplitReplay}
                disabled={realStrikeWindow.length === 0}
                title="Open Spot + Selected CE + Selected PE in full 3-Split Main Chart with Indicators & Drawing Tools"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 8px',
                  borderRadius: 5,
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  backgroundColor: 'rgba(16, 185, 129, 0.14)',
                  color: '#10B981',
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Scissors size={11} />
                Main 3-Split
              </button>
            )}

            <button
              type="button"
              data-testid="opt-sim-toggle-chain"
              onClick={() => setShowChain((v) => !v)}
              title={showChain ? 'Hide Chain for 100% Full-Screen Charts' : 'Show Real Option Chain'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 8px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: showChain ? palette.bg : 'rgba(56, 189, 248, 0.16)',
                color: showChain ? palette.text : '#38BDF8',
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {showChain ? <PanelRightClose size={12} /> : <PanelRightOpen size={12} />}
              {showChain ? 'Full Chart' : 'Show Chain'}
            </button>
          </div>
        </div>

        {(loadError || noticeText || isCutMode) && (
          <div
            style={{
              padding: '4px 10px',
              borderRadius: 6,
              backgroundColor: isCutMode
                ? 'rgba(41, 98, 255, 0.18)'
                : 'rgba(245, 158, 11, 0.12)',
              border: `1px solid ${isCutMode ? 'rgba(41, 98, 255, 0.45)' : 'rgba(245, 158, 11, 0.35)'}`,
              color: isCutMode ? '#93C5FD' : '#F59E0B',
              fontSize: 11,
              fontWeight: isCutMode ? 700 : 500,
              flexShrink: 0,
            }}
          >
            {isCutMode
              ? '✂ Cut Mode Active — Click any candle on Spot, CE, or PE chart to start Bar Replay from that bar'
              : loadError || noticeText}
          </div>
        )}

        {/* Main Workspace: Synchronized Hero Charts (1x / 2x / 3x) + Collapsible Right Real Chain */}
        <div
          style={{
            display: 'flex',
            gap: 8,
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          {/* Left Hero Chart Deck */}
          <div
            data-testid="opt-sim-hero-chart"
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              gap: 6,
              overflow: 'hidden',
            }}
          >
            {layoutMode === '3x' ? (
              <>
                {/* 3x Left (~52%): Full-Height Spot Chart */}
                <div style={{ flex: '1.12 1 0%', minWidth: 0, minHeight: 0, display: 'flex' }}>
                  <RealReplayChartPane
                    paneTestId="opt-sim-pane-spot"
                    seriesKey={`spot:${spotTarget.symbol}:${timeframe}:${isCutMode ? 'cut' : 'play'}`}
                    title={`${spotTarget.symbol} Spot (${timeframe})`}
                    accentColor="#38BDF8"
                    bars={spotVisibleBars}
                    emptyHint={`No real broker historical candles available for ${spotTarget.symbol}.`}
                    loading={loadingSpot}
                    isDark={isDark}
                    isNseMode={isNseMode}
                    currencySymbol={currencySymbol}
                    showVwap={showVwap}
                    onToggleVwap={toggleVwap}
                    isCutMode={isCutMode}
                    onCutAtTimeMs={handleCutAtTimeMs}
                    resizeNonce={resizeNonce}
                    palette={palette}
                  />
                </div>
                {/* 3x Right (~48%): CE Top + PE Bottom Stacked */}
                <div
                  style={{
                    flex: '1 1 0%',
                    minWidth: 0,
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <RealReplayChartPane
                    paneTestId="opt-sim-pane-ce"
                    seriesKey={`ce:${selectedCeStrike}:${timeframe}:${isCutMode ? 'cut' : 'play'}`}
                    title={
                      selectedCeStrike !== null
                        ? `${selectedCeStrike} CE${activeCeQuote?.callLtp != null ? ` · ${currencySymbol}${activeCeQuote.callLtp.toFixed(2)}` : ''}`
                        : 'Select CE Strike'
                    }
                    accentColor="#10B981"
                    bars={ceVisibleBars}
                    emptyHint={
                      selectedCeStrike !== null
                        ? `Loading / no real broker candles for ${selectedCeStrike} CE.`
                        : 'Click any Call LTP in Real Chain.'
                    }
                    isDark={isDark}
                    isNseMode={isNseMode}
                    currencySymbol={currencySymbol}
                    showVwap={showVwap}
                    isCutMode={isCutMode}
                    onCutAtTimeMs={handleCutAtTimeMs}
                    entryLines={ceEntryLines}
                    headerRightExtra={ceQuickTradeButtons}
                    resizeNonce={resizeNonce}
                    palette={palette}
                  />
                  <RealReplayChartPane
                    paneTestId="opt-sim-pane-pe"
                    seriesKey={`pe:${selectedPeStrike}:${timeframe}:${isCutMode ? 'cut' : 'play'}`}
                    title={
                      selectedPeStrike !== null
                        ? `${selectedPeStrike} PE${activePeQuote?.putLtp != null ? ` · ${currencySymbol}${activePeQuote.putLtp.toFixed(2)}` : ''}`
                        : 'Select PE Strike'
                    }
                    accentColor="#F43F5E"
                    bars={peVisibleBars}
                    emptyHint={
                      selectedPeStrike !== null
                        ? `Loading / no real broker candles for ${selectedPeStrike} PE.`
                        : 'Click any Put LTP in Real Chain.'
                    }
                    isDark={isDark}
                    isNseMode={isNseMode}
                    currencySymbol={currencySymbol}
                    showVwap={showVwap}
                    isCutMode={isCutMode}
                    onCutAtTimeMs={handleCutAtTimeMs}
                    entryLines={peEntryLines}
                    headerRightExtra={peQuickTradeButtons}
                    resizeNonce={resizeNonce}
                    palette={palette}
                  />
                </div>
              </>
            ) : layoutMode === '2x' ? (
              <>
                {/* 2x Left: Full-Height Spot Chart */}
                <div style={{ flex: '1.08 1 0%', minWidth: 0, minHeight: 0, display: 'flex' }}>
                  <RealReplayChartPane
                    paneTestId="opt-sim-pane-spot"
                    seriesKey={`spot:${spotTarget.symbol}:${timeframe}:${isCutMode ? 'cut' : 'play'}`}
                    title={`${spotTarget.symbol} Spot (${timeframe})`}
                    accentColor="#38BDF8"
                    bars={spotVisibleBars}
                    emptyHint={`No real broker historical candles available for ${spotTarget.symbol}.`}
                    loading={loadingSpot}
                    isDark={isDark}
                    isNseMode={isNseMode}
                    currencySymbol={currencySymbol}
                    showVwap={showVwap}
                    onToggleVwap={toggleVwap}
                    isCutMode={isCutMode}
                    onCutAtTimeMs={handleCutAtTimeMs}
                    resizeNonce={resizeNonce}
                    palette={palette}
                  />
                </div>
                {/* 2x Right: Full-Height Premium Chart (CE / PE Switchable) */}
                <div style={{ flex: '1 1 0%', minWidth: 0, minHeight: 0, display: 'flex' }}>
                  <RealReplayChartPane
                    paneTestId={split2PremiumSide === 'CE' ? 'opt-sim-pane-ce' : 'opt-sim-pane-pe'}
                    seriesKey={`2x:${split2PremiumSide}:${split2PremiumSide === 'CE' ? selectedCeStrike : selectedPeStrike}:${timeframe}:${isCutMode ? 'cut' : 'play'}`}
                    title={
                      split2PremiumSide === 'CE'
                        ? `${selectedCeStrike ?? ''} CE${activeCeQuote?.callLtp != null ? ` · ${currencySymbol}${activeCeQuote.callLtp.toFixed(2)}` : ''}`
                        : `${selectedPeStrike ?? ''} PE${activePeQuote?.putLtp != null ? ` · ${currencySymbol}${activePeQuote.putLtp.toFixed(2)}` : ''}`
                    }
                    accentColor={split2PremiumSide === 'CE' ? '#10B981' : '#F43F5E'}
                    bars={split2PremiumSide === 'CE' ? ceVisibleBars : peVisibleBars}
                    emptyHint={`No real broker candles loaded for selected ${split2PremiumSide} strike.`}
                    isDark={isDark}
                    isNseMode={isNseMode}
                    currencySymbol={currencySymbol}
                    showVwap={showVwap}
                    isCutMode={isCutMode}
                    onCutAtTimeMs={handleCutAtTimeMs}
                    entryLines={split2PremiumSide === 'CE' ? ceEntryLines : peEntryLines}
                    headerLeftExtra={
                      <span
                        style={{
                          display: 'inline-flex',
                          borderRadius: 4,
                          border: `1px solid ${palette.border}`,
                          overflow: 'hidden',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setSplit2PremiumSide('CE')}
                          style={{
                            padding: '1px 6px',
                            border: 'none',
                            fontSize: 9.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            backgroundColor:
                              split2PremiumSide === 'CE' ? 'rgba(16,185,129,0.22)' : 'transparent',
                            color: split2PremiumSide === 'CE' ? '#10B981' : palette.sub,
                          }}
                        >
                          CE
                        </button>
                        <button
                          type="button"
                          onClick={() => setSplit2PremiumSide('PE')}
                          style={{
                            padding: '1px 6px',
                            border: 'none',
                            fontSize: 9.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            backgroundColor:
                              split2PremiumSide === 'PE' ? 'rgba(244,63,94,0.22)' : 'transparent',
                            color: split2PremiumSide === 'PE' ? '#FB7185' : palette.sub,
                          }}
                        >
                          PE
                        </button>
                      </span>
                    }
                    headerRightExtra={
                      split2PremiumSide === 'CE' ? ceQuickTradeButtons : peQuickTradeButtons
                    }
                    resizeNonce={resizeNonce}
                    palette={palette}
                  />
                </div>
              </>
            ) : (
              /* 1x Single Huge Chart with Spot / CE / PE Switcher */
              <RealReplayChartPane
                paneTestId={
                  singleFocus === 'SPOT'
                    ? 'opt-sim-pane-spot'
                    : singleFocus === 'CE'
                      ? 'opt-sim-pane-ce'
                      : 'opt-sim-pane-pe'
                }
                seriesKey={`1x:${singleFocus}:${selectedCeStrike}:${selectedPeStrike}:${timeframe}:${isCutMode ? 'cut' : 'play'}`}
                title={
                  singleFocus === 'SPOT'
                    ? `${spotTarget.symbol} Spot`
                    : singleFocus === 'CE'
                      ? `${selectedCeStrike ?? ''} CE`
                      : `${selectedPeStrike ?? ''} PE`
                }
                accentColor={
                  singleFocus === 'SPOT'
                    ? '#38BDF8'
                    : singleFocus === 'CE'
                      ? '#10B981'
                      : '#F43F5E'
                }
                bars={
                  singleFocus === 'SPOT'
                    ? spotVisibleBars
                    : singleFocus === 'CE'
                      ? ceVisibleBars
                      : peVisibleBars
                }
                emptyHint="No real broker historical candles loaded for this contract."
                loading={singleFocus === 'SPOT' && loadingSpot}
                isDark={isDark}
                isNseMode={isNseMode}
                currencySymbol={currencySymbol}
                showVwap={showVwap}
                onToggleVwap={toggleVwap}
                isCutMode={isCutMode}
                onCutAtTimeMs={handleCutAtTimeMs}
                entryLines={
                  singleFocus === 'CE'
                    ? ceEntryLines
                    : singleFocus === 'PE'
                      ? peEntryLines
                      : undefined
                }
                headerLeftExtra={
                  <span style={{ display: 'inline-flex', gap: 3 }}>
                    {(['SPOT', 'CE', 'PE'] as const).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        data-testid={`opt-sim-focus-${tab.toLowerCase()}`}
                        onClick={() => setSingleFocus(tab)}
                        style={{
                          padding: '1px 6px',
                          borderRadius: 4,
                          border: `1px solid ${singleFocus === tab ? '#2563EB' : palette.border}`,
                          backgroundColor:
                            singleFocus === tab ? 'rgba(37,99,235,0.2)' : palette.bg,
                          color: singleFocus === tab ? '#60A5FA' : palette.sub,
                          fontSize: 9.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {tab === 'SPOT'
                          ? 'Spot'
                          : tab === 'CE'
                            ? `${selectedCeStrike ?? ''} CE`
                            : `${selectedPeStrike ?? ''} PE`}
                      </button>
                    ))}
                  </span>
                }
                headerRightExtra={
                  singleFocus === 'CE'
                    ? ceQuickTradeButtons
                    : singleFocus === 'PE'
                      ? peQuickTradeButtons
                      : null
                }
                resizeNonce={resizeNonce}
                palette={palette}
              />
            )}
          </div>

          {/* Right: Compact Collapsible Real Option Chain (~330px) */}
          {showChain && (
            <div
              data-testid="opt-sim-real-chain-panel"
              style={{
                width: 332,
                flexShrink: 0,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                backgroundColor: palette.panel,
                borderRadius: 8,
                border: `1px solid ${palette.border}`,
                padding: 7,
                minHeight: 0,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 4,
                }}
              >
                <strong style={{ fontSize: 11 }}>
                  Real Chain ({data?.underlying || underlying} · Lot {lotSize})
                </strong>
                {data?.selectedExpiry && (
                  <span style={{ fontSize: 10, color: '#38BDF8', fontWeight: 700 }}>
                    {data.selectedExpiry}
                  </span>
                )}
              </div>

              {/* Compact Strategy Presets */}
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {(
                  [
                    ['SHORT_STRADDLE', 'Straddle'],
                    ['SHORT_STRANGLE', 'Strangle'],
                    ['IRON_CONDOR', 'Condor'],
                    ['LONG_STRADDLE', 'Long Str'],
                  ] as const
                ).map(([tpl, lbl]) => (
                  <button
                    key={tpl}
                    type="button"
                    data-testid={`opt-sim-preset-${tpl.toLowerCase()}`}
                    disabled={!hasRealOptionData || !currentBar}
                    onClick={() => enterPresetStrategy(tpl)}
                    title={
                      hasRealOptionData
                        ? `Enter ${lbl} using 100% real historical CE/PE bar prices`
                        : 'Waiting for real broker historical option candles'
                    }
                    style={{
                      padding: '2px 6px',
                      borderRadius: 4,
                      border: `1px solid ${palette.border}`,
                      backgroundColor: palette.bg,
                      color: hasRealOptionData ? '#38BDF8' : palette.sub,
                      fontSize: 9.5,
                      fontWeight: 700,
                      cursor: hasRealOptionData ? 'pointer' : 'not-allowed',
                      opacity: hasRealOptionData ? 1 : 0.55,
                    }}
                  >
                    + {lbl}
                  </button>
                ))}
              </div>

              {/* Tight 5-Column Real-Data Chain Table */}
              <div style={{ overflowY: 'auto', flex: 1, minHeight: 0 }}>
                {realChainRows.length === 0 ? (
                  <div
                    style={{
                      padding: 16,
                      fontSize: 11,
                      color: palette.sub,
                      textAlign: 'center',
                    }}
                  >
                    {loadingSpot
                      ? 'Loading real chain...'
                      : 'Open an active expiry Option Chain with connected broker to load real strikes.'}
                  </div>
                ) : (
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: 11,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          color: palette.sub,
                          fontSize: 9.5,
                          textTransform: 'uppercase',
                          borderBottom: `1px solid ${palette.border}`,
                        }}
                      >
                        <th style={{ padding: '4px 3px', textAlign: 'right' }}>Call LTP</th>
                        <th style={{ padding: '4px 2px', textAlign: 'center' }}>CE</th>
                        <th style={{ padding: '4px 3px', textAlign: 'center' }}>Strike</th>
                        <th style={{ padding: '4px 2px', textAlign: 'center' }}>PE</th>
                        <th style={{ padding: '4px 3px', textAlign: 'left' }}>Put LTP</th>
                      </tr>
                    </thead>
                    <tbody>
                      {realChainRows.map((row) => {
                        const hasCe = row.callLtp !== null;
                        const hasPe = row.putLtp !== null;
                        const isCeSelected = selectedCeStrike === row.strike;
                        const isPeSelected = selectedPeStrike === row.strike;
                        return (
                          <tr
                            key={row.strike}
                            style={{
                              borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.04)' : '#F1F5F9'}`,
                              backgroundColor: row.isAtm
                                ? isDark
                                  ? 'rgba(56, 189, 248, 0.13)'
                                  : '#EFF6FF'
                                : 'transparent',
                            }}
                          >
                            <td style={{ padding: '4px 3px', textAlign: 'right' }}>
                              <button
                                type="button"
                                disabled={!hasCe}
                                title={
                                  hasCe
                                    ? `Click to load ${row.strike} CE in Premium Chart`
                                    : 'No real broker historical data at this timestamp'
                                }
                                onClick={() => {
                                  setSelectedCeStrike(row.strike);
                                  setSplit2PremiumSide('CE');
                                  if (layoutMode === '1x') setSingleFocus('CE');
                                }}
                                style={{
                                  background: 'none',
                                  border: 'none',
                                  padding: 0,
                                  fontWeight: 700,
                                  fontSize: 11,
                                  color: hasCe ? '#10B981' : palette.sub,
                                  cursor: hasCe ? 'pointer' : 'default',
                                  textDecoration: isCeSelected ? 'underline' : 'none',
                                }}
                              >
                                {hasCe ? `${currencySymbol}${row.callLtp!.toFixed(2)}` : '—'}
                              </button>
                            </td>
                            <td style={{ padding: '3px 2px', textAlign: 'center' }}>
                              <div style={{ display: 'inline-flex', gap: 2 }}>
                                <button
                                  type="button"
                                  data-testid={`opt-sim-buy-ce-${row.strike}`}
                                  disabled={!hasCe}
                                  onClick={() => enterVirtualLeg('BUY', 'CALL', row.strike, 1)}
                                  style={{
                                    padding: '1px 5px',
                                    borderRadius: 3,
                                    border: 'none',
                                    backgroundColor: hasCe ? '#059669' : '#334155',
                                    color: '#fff',
                                    fontSize: 9.5,
                                    fontWeight: 700,
                                    cursor: hasCe ? 'pointer' : 'not-allowed',
                                    opacity: hasCe ? 1 : 0.4,
                                  }}
                                >
                                  B
                                </button>
                                <button
                                  type="button"
                                  data-testid={`opt-sim-sell-ce-${row.strike}`}
                                  disabled={!hasCe}
                                  onClick={() => enterVirtualLeg('SELL', 'CALL', row.strike, 1)}
                                  style={{
                                    padding: '1px 5px',
                                    borderRadius: 3,
                                    border: 'none',
                                    backgroundColor: hasCe ? '#E11D48' : '#334155',
                                    color: '#fff',
                                    fontSize: 9.5,
                                    fontWeight: 700,
                                    cursor: hasCe ? 'pointer' : 'not-allowed',
                                    opacity: hasCe ? 1 : 0.4,
                                  }}
                                >
                                  S
                                </button>
                              </div>
                            </td>
                            <td
                              style={{
                                padding: '4px 3px',
                                textAlign: 'center',
                                fontWeight: 700,
                                color: row.isAtm ? '#38BDF8' : palette.text,
                              }}
                            >
                              {row.strike.toLocaleString()}
                            </td>
                            <td style={{ padding: '3px 2px', textAlign: 'center' }}>
                              <div style={{ display: 'inline-flex', gap: 2 }}>
                                <button
                                  type="button"
                                  data-testid={`opt-sim-buy-pe-${row.strike}`}
                                  disabled={!hasPe}
                                  onClick={() => enterVirtualLeg('BUY', 'PUT', row.strike, 1)}
                                  style={{
                                    padding: '1px 5px',
                                    borderRadius: 3,
                                    border: 'none',
                                    backgroundColor: hasPe ? '#059669' : '#334155',
                                    color: '#fff',
                                    fontSize: 9.5,
                                    fontWeight: 700,
                                    cursor: hasPe ? 'pointer' : 'not-allowed',
                                    opacity: hasPe ? 1 : 0.4,
                                  }}
                                >
                                  B
                                </button>
                                <button
                                  type="button"
                                  data-testid={`opt-sim-sell-pe-${row.strike}`}
                                  disabled={!hasPe}
                                  onClick={() => enterVirtualLeg('SELL', 'PUT', row.strike, 1)}
                                  style={{
                                    padding: '1px 5px',
                                    borderRadius: 3,
                                    border: 'none',
                                    backgroundColor: hasPe ? '#E11D48' : '#334155',
                                    color: '#fff',
                                    fontSize: 9.5,
                                    fontWeight: 700,
                                    cursor: hasPe ? 'pointer' : 'not-allowed',
                                    opacity: hasPe ? 1 : 0.4,
                                  }}
                                >
                                  S
                                </button>
                              </div>
                            </td>
                            <td style={{ padding: '4px 3px', textAlign: 'left' }}>
                              <button
                                type="button"
                                disabled={!hasPe}
                                title={
                                  hasPe
                                    ? `Click to load ${row.strike} PE in Premium Chart`
                                    : 'No real broker historical data at this timestamp'
                                }
                                onClick={() => {
                                  setSelectedPeStrike(row.strike);
                                  setSplit2PremiumSide('PE');
                                  if (layoutMode === '1x') setSingleFocus('PE');
                                }}
                                style={{
                                  background: 'none',
                                  border: 'none',
                                  padding: 0,
                                  fontWeight: 700,
                                  fontSize: 11,
                                  color: hasPe ? '#F43F5E' : palette.sub,
                                  cursor: hasPe ? 'pointer' : 'default',
                                  textDecoration: isPeSelected ? 'underline' : 'none',
                                }}
                              >
                                {hasPe ? `${currencySymbol}${row.putLtp!.toFixed(2)}` : '—'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <div
                style={{
                  fontSize: 9.5,
                  color: palette.sub,
                  textAlign: 'center',
                  borderTop: `1px solid ${palette.border}`,
                  paddingTop: 4,
                }}
              >
                Click any Call / Put LTP to switch CE / PE chart strike
              </div>
            </div>
          )}
        </div>

        {/* Slim Collapsible Bottom Positions + Inline KPI Strip (No Extra Scrubber Row!) */}
        <div
          style={{
            backgroundColor: palette.panel,
            borderRadius: 7,
            border: `1px solid ${palette.border}`,
            flexShrink: 0,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              padding: '5px 10px',
              minHeight: 30,
              fontSize: 10.5,
              cursor: 'pointer',
            }}
            onClick={() => setPositionsDrawerOpen((v) => !v)}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="opt-sim-positions-toggle"
                onClick={(e) => {
                  e.stopPropagation();
                  if (positionsDrawerOpen && bottomTab !== 'positions') {
                    setBottomTab('positions');
                  } else {
                    setBottomTab('positions');
                    setPositionsDrawerOpen((v) => !v);
                  }
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  background: 'none',
                  border: 'none',
                  color: palette.text,
                  fontWeight: 700,
                  fontSize: 11,
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {positionsDrawerOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                Open Positions ({positions.length})
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setBottomTab('log');
                  setPositionsDrawerOpen(true);
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: bottomTab === 'log' && positionsDrawerOpen ? '#38BDF8' : palette.sub,
                  fontWeight: 600,
                  fontSize: 10.5,
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                Trade Log ({tradeLog.length})
              </button>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span>
                  <span style={{ color: palette.sub, marginRight: 3 }}>P&L:</span>
                  <strong
                    data-testid="opt-sim-total-pnl"
                    style={{ color: totalNetPnl >= 0 ? '#10B981' : '#F43F5E' }}
                  >
                    {fmtPnl(totalNetPnl, currencySymbol)}
                  </strong>
                </span>
                <span>
                  <span style={{ color: palette.sub, marginRight: 3 }}>MTM:</span>
                  <strong
                    data-testid="opt-sim-unrealized"
                    style={{ color: positionStats.unrealized >= 0 ? '#10B981' : '#F43F5E' }}
                  >
                    {fmtPnl(positionStats.unrealized, currencySymbol)}
                  </strong>
                </span>
                <span>
                  <span style={{ color: palette.sub, marginRight: 3 }}>Realized:</span>
                  <strong
                    data-testid="opt-sim-realized"
                    style={{ color: realizedPnl >= 0 ? '#10B981' : '#F43F5E' }}
                  >
                    {fmtPnl(realizedPnl, currencySymbol)}
                  </strong>
                </span>
                <span>
                  <span style={{ color: palette.sub, marginRight: 3 }}>Margin:</span>
                  <strong data-testid="opt-sim-margin" style={{ color: '#A78BFA' }}>
                    {currencySymbol}
                    {Math.round(marginEst.estimatedMargin).toLocaleString()}
                  </strong>
                </span>
                <span>
                  <span style={{ color: palette.sub, marginRight: 3 }}>Charges:</span>
                  <strong style={{ color: palette.sub }}>
                    {currencySymbol}
                    {chargesPaid.toFixed(0)}
                  </strong>
                </span>
                <span data-testid="opt-sim-dd" style={{ fontSize: 10, color: palette.sub }}>
                  Peak/DD: <strong style={{ color: '#FBBF24' }}>{fmtPnl(peakPnl, currencySymbol)}</strong> / -
                  {currencySymbol}
                  {Math.round(maxDrawdown).toLocaleString()}
                </span>
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {candles.length > 0 && (
                <span
                  data-testid="opt-sim-bar-counter"
                  style={{
                    fontSize: 10,
                    color: palette.sub,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  Bar {cursorIdx + 1}/{candles.length}
                </span>
              )}
              {positions.length > 0 && (
                <button
                  type="button"
                  data-testid="opt-sim-squareoff-all"
                  onClick={(e) => {
                    e.stopPropagation();
                    squareOffAll();
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 8px',
                    borderRadius: 4,
                    border: '1px solid rgba(244, 63, 94, 0.45)',
                    backgroundColor: 'rgba(244, 63, 94, 0.14)',
                    color: '#FB7185',
                    fontSize: 10,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <Square size={9} /> Square Off All
                </button>
              )}
            </div>
          </div>

          {positionsDrawerOpen && (
            <div
              style={{
                borderTop: `1px solid ${palette.border}`,
                maxHeight: 148,
                overflowY: 'auto',
                padding: '4px 10px 6px',
              }}
            >
              {bottomTab === 'positions' ? (
                positionStats.enriched.length === 0 ? (
                  <div style={{ color: palette.sub, fontSize: 11, padding: '8px 0' }}>
                    No open replay positions. Click <strong>B / S</strong> on any real strike or
                    choose a preset strategy.
                  </div>
                ) : (
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: 11,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          color: palette.sub,
                          fontSize: 9.5,
                          borderBottom: `1px solid ${palette.border}`,
                        }}
                      >
                        <th style={{ textAlign: 'left', padding: '3px' }}>Leg</th>
                        <th style={{ textAlign: 'right', padding: '3px' }}>Entry</th>
                        <th style={{ textAlign: 'right', padding: '3px' }}>Real LTP</th>
                        <th style={{ textAlign: 'right', padding: '3px' }}>MTM</th>
                        <th style={{ textAlign: 'right', padding: '3px' }}>Exit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {positionStats.enriched.map((p) => (
                        <tr
                          key={p.id}
                          data-testid={`opt-sim-pos-${p.strike}-${p.side.toLowerCase()}`}
                          style={{
                            borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.04)' : '#F1F5F9'}`,
                          }}
                        >
                          <td style={{ padding: '4px 3px', fontWeight: 700 }}>
                            <span
                              style={{
                                color: p.action === 'BUY' ? '#10B981' : '#F43F5E',
                                marginRight: 5,
                              }}
                            >
                              {p.action}
                            </span>
                            {p.strike} {p.side === 'CALL' ? 'CE' : 'PE'} ×{p.lots}
                          </td>
                          <td style={{ textAlign: 'right', padding: '4px 3px' }}>
                            {currencySymbol}
                            {p.entryPrice.toFixed(2)}
                          </td>
                          <td style={{ textAlign: 'right', padding: '4px 3px' }}>
                            {currencySymbol}
                            {p.currLtp.toFixed(2)}
                          </td>
                          <td
                            style={{
                              textAlign: 'right',
                              padding: '4px 3px',
                              fontWeight: 700,
                              color: p.mtm >= 0 ? '#10B981' : '#F43F5E',
                            }}
                          >
                            {fmtPnl(p.mtm, currencySymbol)}
                          </td>
                          <td style={{ textAlign: 'right', padding: '4px 3px' }}>
                            <button
                              type="button"
                              data-testid={`opt-sim-exit-${p.strike}-${p.side.toLowerCase()}`}
                              onClick={() => exitVirtualPosition(p.id)}
                              style={{
                                padding: '1px 7px',
                                borderRadius: 3,
                                border: `1px solid ${palette.border}`,
                                backgroundColor: palette.bg,
                                color: '#FB7185',
                                fontSize: 9.5,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Exit
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : tradeLog.length === 0 ? (
                <div style={{ color: palette.sub, fontSize: 11, padding: '8px 0' }}>
                  No replay trades logged yet.
                </div>
              ) : (
                <div style={{ fontSize: 10.5, color: palette.sub }}>
                  {tradeLog.slice(0, 15).map((lg) => (
                    <div
                      key={lg.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        padding: '2px 0',
                        borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.03)' : '#F1F5F9'}`,
                      }}
                    >
                      <span>
                        {fmtSimTimestamp(lg.timeMs, isNseMode)} · <strong>{lg.kind}</strong>{' '}
                        {lg.action} {lg.strike} {lg.side === 'CALL' ? 'CE' : 'PE'} @{' '}
                        {currencySymbol}
                        {lg.price.toFixed(2)}
                      </span>
                      {lg.pnl !== null && (
                        <span
                          style={{
                            fontWeight: 700,
                            color: lg.pnl >= 0 ? '#10B981' : '#F43F5E',
                          }}
                        >
                          {fmtPnl(lg.pnl, currencySymbol)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  },
);
OptionReplaySimulatorView.displayName = 'OptionReplaySimulatorView';
