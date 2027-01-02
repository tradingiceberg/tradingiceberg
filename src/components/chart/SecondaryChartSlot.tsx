import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  TickMarkType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from '../../tv-engine';
import { Maximize2 } from 'lucide-react';
import {
  formatBottomAxisTick,
  formatCrosshairAxisTime,
  resolveEffectiveThemeCandleColors,
} from '../../chart-engine/CandlestickChartController';
import { buildChartSeriesForType, usesLogicalOrderflowTimeMap } from '../../chart-engine/chart-type-switcher';
import {
  DEFAULT_FIB_LEVELS,
  buildBarsPatternClones,
  clipLineSegmentToRect,
  clipRayToRect,
  cloneDefaultGannTimeLevels,
  cloneDefaultLevelsForTool,
  computeFibChannelPrices,
  computeFibLevelPrice,
  computeHarmonicLegRatio,
  computeTrendFibExtPrice,
  evaluateForecastOutcome,
  formatElliottWaveLabel,
  formatGannFanRatioLabel,
  isDrawingVisibleAtReplayCutoff,
  isDrawingVisibleOnTimeframe,
  isLinesChannelsTool,
  isPatternWaveCycleTool,
  isPredictionMeasurementTool,
  isShapeArrowBrushTool,
  type ElliottWaveDegree,
} from '../../chart-engine/drawing-tools';
import { tickAggregator } from '../../chart-engine/tick-aggregator';
import { computeIndicatorSeries, hexToRgba, isValidCanonicalCandle } from '../../chart-engine';
import { resolveChartCandlePrecision } from './workspace/chartWorkspaceHelpers';
import { resolveExchangeIanaTimezone } from '../../utils/timezones';
import { backendClient } from '../../services/backend-client';
import { sharedCTraderChartStream } from '../../services/ctrader/ctraderChartStream';
import {
  isExnessDirectEligibleInstrument,
  sharedExnessDirectChartStream,
} from '../../services/exness/exnessDirectChartStream';
import { sharedMt5ChartStream } from '../../services/mt5/mt5ChartStream';
import { sharedIndianCloudChartStream } from '../../services/indian/indianCloudChartStream';
import {
  isSimulationModeActive,
  sharedSimulationFeedEngine,
} from '../../services/simulationFeedEngine';
import { isSameInstrumentId, matchesInstrumentDrawing } from '../../services/cloudSyncClient';
import { historicalDataManager } from '../../services/historical-data-manager';
import { persistChartTabs } from '../../store/storageHelpers';
import { useAppStore } from '../../store/useAppStore';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import {
  isQuoteOrLiveCandleSource,
  mergeCandlePreservingRange,
} from '../../utils/candle-merge';
import { isMarketSessionOpen } from '../../utils/marketHours';
import { resolveCandleDurationMs } from '../../utils/tickReplayEngine';
import {
  computeReplayCutoffTimestampMs,
  computeTimeframeBarOffset,
  formatCandleCloseCountdown,
  getNominalTimeframeDurationSec,
  isSameTimeframe,
  isSecondsTimeframe,
  isTickTimeframe,
} from '../../utils/timeframe';
import {
  findNearestSyncedBarMatch,
  multiChartSyncBus,
} from '../../utils/multiChartSyncBus';
import { isIndianOptionUnderlying } from '../../services/trading/OptionPricingEngine';
import {
  publishReplaySymbolCandle,
  removeReplaySymbolCandle,
} from '../../utils/replaySymbolPriceBus';
import {
  InlineOptionStrikeSwitcher,
  SpotOptionChainSyncPill,
} from './InlineOptionStrikeSwitcher';
import type { CanonicalCandle, ChartLineStyleId, ChartTabItem, ChartType, PaperPosition, Timeframe } from '../../types/market';

const EMPTY_REPLAY_POSITIONS: PaperPosition[] = [];

export interface SecondaryChartSlotProps {
  tab: ChartTabItem;
  isActive: boolean;
  slotIndex: number;
  onSelect?: () => void;
  onMaximize?: () => void;
  onSelectTab?: (tabId: string) => void;
  onMaximizeTab?: (tabId: string) => void;
}

const QUICK_TIMEFRAMES: Timeframe[] = ['1m', '3m', '5m', '15m', '1h', '4h', '1D'];

function normalizeLogicalMapSec(raw: number): number {
  return raw > 1e11 ? Math.floor(raw / 1000) : raw;
}

function normalizeLogicalMapMs(raw: number): number {
  return raw > 1e11 ? raw : raw * 1000;
}

function resolveSecondarySlotCurrencyPrefix(instrumentId: string, symbol: string): string {
  const upId = (instrumentId || '').trim().toUpperCase();
  const upSym = (symbol || '').trim().toUpperCase();
  if (
    upId.includes('FYERS:') ||
    upId.includes('NSE:') ||
    upId.includes('BSE:') ||
    upId.includes('MCX:') ||
    upId.startsWith('DHAN:') ||
    upId.startsWith('ZERODHA:') ||
    upId.startsWith('UPSTOX:') ||
    upId.startsWith('ANGELONE:') ||
    upId.startsWith('GROWW:') ||
    upId.startsWith('MOTILAL:') ||
    upId.startsWith('SAMCO:') ||
    upId.startsWith('FIVEPAISA:') ||
    upId.startsWith('CHOICE:') ||
    upSym.startsWith('NSE:') ||
    upSym.startsWith('BSE:') ||
    upSym.endsWith('INR') ||
    isIndianOptionUnderlying(upSym)
  ) {
    return '₹';
  }
  if (upId.startsWith('EXNESS:') || upId.startsWith('SWISSQUOTE:') || upId.startsWith('DUKASCOPY:')) {
    return '';
  }
  return '$';
}

interface SecondarySlotCountdownBadgeProps {
  chartRef: React.MutableRefObject<IChartApi | null>;
  seriesRef: React.MutableRefObject<ISeriesApi<'Candlestick', Time> | null>;
  lineSeriesRef: React.MutableRefObject<ISeriesApi<'Line', Time> | null>;
  containerRef: React.MutableRefObject<HTMLDivElement | null>;
  latestCandle: CanonicalCandle | null;
  symbol: string;
  instrumentId: string;
  timeframe: Timeframe;
  chartType: ChartType;
  assetCategory?: string;
  dataProvider?: string;
  bullishColor: string;
  bearishColor: string;
  slotIndex: number;
  chartReadyVersion: number;
}

/**
 * Isolated memoized candle-close countdown badge for SecondaryChartSlot panes.
 * Updates on its own 1s timer without re-rendering the parent chart slot, and aligns
 * pixel-perfectly beneath the tv-engine right-axis price pill on every paint frame.
 */
const SecondarySlotCountdownBadge: React.FC<SecondarySlotCountdownBadgeProps> = React.memo(
  function SecondarySlotCountdownBadge({
    chartRef,
    seriesRef,
    lineSeriesRef,
    containerRef,
    latestCandle,
    symbol,
    instrumentId,
    timeframe,
    chartType,
    assetCategory,
    dataProvider,
    bullishColor,
    bearishColor,
    slotIndex,
    chartReadyVersion,
  }) {
    const isReplayActive = useAppStore((s) => s.isReplayActive);
    const badgeRef = useRef<HTMLDivElement | null>(null);
    const [countdownNowMs, setCountdownNowMs] = useState(() => Date.now());
    const [isOnline, setIsOnline] = useState<boolean>(() =>
      typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
    );

    useEffect(() => {
      if (typeof window === 'undefined') return;
      const onOff = () => setIsOnline(false);
      const onOn = () => {
        setIsOnline(true);
        setCountdownNowMs(Date.now());
      };
      window.addEventListener('offline', onOff);
      window.addEventListener('online', onOn);
      return () => {
        window.removeEventListener('offline', onOff);
        window.removeEventListener('online', onOn);
      };
    }, []);

    const isMarketOpen = isMarketSessionOpen({
      symbol,
      provider: dataProvider ?? '',
      instrumentId: instrumentId ?? '',
      assetCategory,
      nowMs: countdownNowMs,
    });

    useEffect(() => {
      if (!latestCandle || !isOnline || isReplayActive) return;
      const syncNow = () => setCountdownNowMs(Date.now());
      syncNow();
      const intervalMs = !isMarketOpen
        ? 15000
        : isSecondsTimeframe(timeframe)
          ? 250
          : 1000;
      const id = window.setInterval(syncNow, intervalMs);
      return () => window.clearInterval(id);
    }, [latestCandle !== null, isOnline, isReplayActive, timeframe, isMarketOpen, symbol, instrumentId]);

    const countdownText = useMemo(() => {
      if (!isOnline || !isMarketOpen || isReplayActive) return null;
      if (usesLogicalOrderflowTimeMap(chartType)) return null;
      if (isTickTimeframe(timeframe)) {
        const progress =
          (instrumentId ? tickAggregator.getLiveProgress(instrumentId, timeframe) : null) ??
          tickAggregator.getLiveProgress(symbol, timeframe);
        if (!progress) return timeframe;
        return progress.targetTicks <= 1
          ? '1T'
          : `${progress.currentTicks}/${progress.targetTicks} T`;
      }
      if (!latestCandle || !isValidCanonicalCandle(latestCandle)) return null;
      return formatCandleCloseCountdown(timeframe, latestCandle.openTimeMs, countdownNowMs, {
        symbol,
        provider: dataProvider ?? null,
        instrumentId: instrumentId || null,
        assetCategory: assetCategory ?? null,
      });
    }, [
      isOnline,
      isMarketOpen,
      isReplayActive,
      chartType,
      timeframe,
      latestCandle,
      countdownNowMs,
      symbol,
      dataProvider,
      instrumentId,
      assetCategory,
    ]);

    const isCountdownActive = Boolean(countdownText && latestCandle);

    const syncStateRef = useRef({
      latestCandle,
      chartType,
      isCountdownActive,
    });
    syncStateRef.current = {
      latestCandle,
      chartType,
      isCountdownActive,
    };

    const resolveCountdownGeometry = useCallback((): {
      visible: boolean;
      topPx: number;
      minWidthPx: number;
    } | null => {
      const chart = chartRef.current;
      const { latestCandle: curCandle, chartType: ct, isCountdownActive: active } = syncStateRef.current;
      if (!chart || !active || !curCandle) return null;
      const activeSeries = ct === 'line' ? lineSeriesRef.current : seriesRef.current;
      if (!activeSeries) return null;
      const py = activeSeries.priceToCoordinate(curCandle.close);
      let paneH = 0;
      let paneW = 0;
      try {
        const pane0 = chart.paneSize(0);
        if (pane0 && pane0.height > 0) {
          paneH = pane0.height;
          paneW = pane0.width;
        }
      } catch {
        // fallback below
      }
      const totalH = containerRef.current?.clientHeight || 300;
      const totalW = containerRef.current?.clientWidth || 400;
      const boundsH = paneH > 0 ? paneH : Math.max(80, totalH - 28);
      if (py === null || !Number.isFinite(py) || py < 0 || py > boundsH + 8) {
        return { visible: false, topPx: 4, minWidthPx: 54 };
      }
      let rightScaleW = 62;
      try {
        const rw = chart.priceScale('right').width();
        if (Number.isFinite(rw) && rw > 20) {
          rightScaleW = rw;
        } else if (totalW > 0 && paneW > 0) {
          rightScaleW = totalW - paneW;
        }
      } catch {
        if (totalW > 0 && paneW > 0) rightScaleW = totalW - paneW;
      }
      const clampedRightW = Math.max(54, Math.min(96, rightScaleW));
      const clampedPillCenterY = Math.max(9, Math.min(boundsH - 9, py));
      const topPx = Math.min(
        Math.max(4, boundsH - 20),
        Math.max(4, Math.round(clampedPillCenterY + 9)),
      );
      return {
        visible: true,
        topPx,
        minWidthPx: clampedRightW - 4,
      };
    }, [chartRef, seriesRef, lineSeriesRef, containerRef]);

    useEffect(() => {
      const chart = chartRef.current;
      if (!chart || !isCountdownActive) return;

      const syncDomPosition = () => {
        const el = badgeRef.current;
        if (!el) return;
        const geo = resolveCountdownGeometry();
        if (!geo || !geo.visible) {
          el.style.visibility = 'hidden';
          return;
        }
        el.style.visibility = 'visible';
        el.style.top = `${geo.topPx}px`;
        el.style.minWidth = `${geo.minWidthPx}px`;
      };

      syncDomPosition();

      const chartEl =
        typeof chart.chartElement === 'function'
          ? (chart.chartElement() as (HTMLElement & { __ivAfterPaint?: () => void }) | null)
          : null;
      const prevAfterPaint = chartEl?.__ivAfterPaint;
      const wrappedAfterPaint = () => {
        if (prevAfterPaint) prevAfterPaint();
        syncDomPosition();
      };
      if (chartEl) {
        chartEl.__ivAfterPaint = wrappedAfterPaint;
      }
      const ts = chart.timeScale();
      ts.subscribeVisibleLogicalRangeChange(syncDomPosition);

      return () => {
        ts.unsubscribeVisibleLogicalRangeChange(syncDomPosition);
        if (chartEl && chartEl.__ivAfterPaint === wrappedAfterPaint) {
          if (prevAfterPaint) {
            chartEl.__ivAfterPaint = prevAfterPaint;
          } else {
            delete chartEl.__ivAfterPaint;
          }
        }
      };
    }, [chartReadyVersion, isCountdownActive, resolveCountdownGeometry, chartRef]);

    if (!isCountdownActive || !latestCandle || !countdownText) {
      return null;
    }

    const initialGeo = resolveCountdownGeometry();
    const isUp = latestCandle.close >= latestCandle.open;
    const badgeBg = isUp ? bullishColor : bearishColor;

    return (
      <div
        ref={badgeRef}
        data-testid={`secondary-slot-countdown-${slotIndex}`}
        className="candle-close-countdown"
        title={`Candle closes in ${countdownText} (${timeframe})`}
        style={{
          position: 'absolute',
          top: `${initialGeo?.topPx ?? 16}px`,
          right: '2px',
          visibility: initialGeo && !initialGeo.visible ? 'hidden' : 'visible',
          backgroundColor: badgeBg,
          color: '#FFFFFF',
          zIndex: 9,
          pointerEvents: 'none',
          fontFamily: 'var(--font-ui)',
          fontVariantNumeric: 'tabular-nums',
          fontSize: '11px',
          fontWeight: 700,
          lineHeight: '18px',
          minHeight: '18px',
          minWidth: `${initialGeo?.minWidthPx ?? 54}px`,
          width: 'max-content',
          whiteSpace: 'nowrap',
          padding: '0 4px',
          borderRadius: '0 0 2px 2px',
          borderTop: 'none',
          textAlign: 'center',
          letterSpacing: '0.02em',
          boxShadow: 'none',
        }}
      >
        {countdownText}
      </div>
    );
  },
);

export const SecondaryChartSlot: React.FC<SecondaryChartSlotProps> = React.memo(({
  tab,
  isActive,
  slotIndex,
  onSelect,
  onMaximize,
  onSelectTab,
  onMaximizeTab,
}) => {
  const handleSelectSlot = useCallback(() => {
    if (onSelectTab) onSelectTab(tab.id);
    else onSelect?.();
  }, [onSelectTab, onSelect, tab.id]);
  const handleMaximizeSlot = useCallback(() => {
    if (onMaximizeTab) onMaximizeTab(tab.id);
    else onMaximize?.();
  }, [onMaximizeTab, onMaximize, tab.id]);
  const hasMaximizeHandler = Boolean(onMaximizeTab || onMaximize);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const lineSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const candlesCacheRef = useRef<CanonicalCandle[]>([]);
  const appTheme = useAppStore((s) => s.appTheme);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const drawings = useAppStore((s) => s.drawings);
  const drawingsHidden = useAppStore((s) => s.drawingsHidden);
  const connectionState = useAppStore((s) => s.connectionState);
  const providerConfigVersion = useAppStore((s) => s.providerConfigVersion);
  const streamState = useAppStore((s) => s.streamState);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const isReplaySelecting = useAppStore((s) => s.isReplaySelecting);
  const replayCutoffMs = useAppStore((s) => {
    if (!s.isReplayActive) return null;
    const activeTick =
      (s.replayGranularity === 'tick' || s.replayGranularity === 'subbar') &&
      s.replayCurrentTicks.length > 0
        ? s.replayCurrentTicks[Math.min(s.replayTickIndex, s.replayCurrentTicks.length - 1)]
        : null;
    if (activeTick && Number.isFinite(activeTick.timestampMs)) {
      return activeTick.timestampMs;
    }
    const computed = computeReplayCutoffTimestampMs(s.candles, true, s.activeTimeframe);
    if (computed && computed > 0) return computed;
    return s.replayLockedCutoffMs && s.replayLockedCutoffMs > 0 ? s.replayLockedCutoffMs : null;
  });
  const indicators = useAppStore((s) => s.indicators);
  const enabledIndicators = useMemo(
    () => indicators.filter((ind) => ind.enabled),
    [indicators],
  );
  const indicatorSeriesMapRef = useRef<
    Map<string, { series: ISeriesApi<'Line'> | ISeriesApi<'Histogram'> | ISeriesApi<'Candlestick'>; kind: 'line' | 'histogram' | 'candlestick'; paneIndex: number }>
  >(new Map());
  const indicatorDatasetGenRef = useRef(0);
  const tabInstrumentIdRef = useRef(tab.instrumentId);
  tabInstrumentIdRef.current = tab.instrumentId;
  const tabTimeframeRef = useRef(tab.timeframe);
  tabTimeframeRef.current = tab.timeframe;
  const syncSecondaryIndicatorsRef = useRef<((sourceCandles?: readonly CanonicalCandle[]) => void) | null>(null);
  const replayStepKey = useAppStore((s) =>
    s.isReplayActive ? `${s.replayCutIndex}:${s.replayTickIndex}:${s.candles.length}` : '',
  );
  const [overlayTick, setOverlayTick] = useState(0);
  const [chartReadyVersion, setChartReadyVersion] = useState(0);
  const [latestCandle, setLatestCandle] = useState<CanonicalCandle | null>(null);
  const [hasLiveTick, setHasLiveTick] = useState(false);
  const replayFullCandlesRef = useRef<CanonicalCandle[]>([]);
  const wasReplayActiveRef = useRef(false);
  const lastReplayBackfillCutoffRef = useRef<number | null>(null);
  const lastReplayEvaluatedKeyRef = useRef<string>('');
  const lastReplayEvaluatedCutoffRef = useRef<number | null>(null);
  const lastIndicatorSeriesTailRef = useRef<{ len: number; firstMs: number; lastMs: number }>({
    len: 0,
    firstMs: 0,
    lastMs: 0,
  });
  const rawReplayPositions = useAppStore((s) =>
    s.isReplayActive ? s.paperPositions : EMPTY_REPLAY_POSITIONS,
  );
  const slotReplayPositions = useMemo(() => {
    if (!isReplayActive || rawReplayPositions.length === 0) return EMPTY_REPLAY_POSITIONS;
    return rawReplayPositions.filter(
      (p) =>
        p.isReplay &&
        (isSameInstrumentId(p.instrumentId, tab.instrumentId) ||
          p.symbol.toUpperCase() === tab.symbol.toUpperCase()),
    );
  }, [isReplayActive, rawReplayPositions, tab.instrumentId, tab.symbol]);
  const slotReplayNetPnl = useMemo(
    () => slotReplayPositions.reduce((acc, p) => acc + (Number.isFinite(p.unrealizedPnl) ? p.unrealizedPnl : 0), 0),
    [slotReplayPositions],
  );
  const handleReplaySlotQuickOrder = useCallback(
    (e: React.MouseEvent, side: 'BUY' | 'SELL') => {
      e.stopPropagation();
      const bar = latestCandle;
      if (!isReplayActive || isReplaySelecting || !bar || !Number.isFinite(bar.close) || bar.close <= 0) {
        return;
      }
      const st = useAppStore.getState();
      st.placePaperOrder({
        instrumentId: tab.instrumentId,
        symbol: tab.symbol,
        exchange: tab.exchange,
        side,
        type: 'MARKET',
        qty: 1,
        price: bar.close,
        nowMs: bar.openTimeMs,
      });
      if (!st.isPaperBottomPanelOpen) {
        st.setPaperBottomPanelOpen(true);
      }
    },
    [isReplayActive, isReplaySelecting, latestCandle, tab.instrumentId, tab.symbol, tab.exchange],
  );
  const handleReplaySlotCloseAll = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!isReplayActive || slotReplayPositions.length === 0) return;
      const bar = latestCandle;
      const st = useAppStore.getState();
      for (const p of slotReplayPositions) {
        const exitPx = bar && Number.isFinite(bar.close) && bar.close > 0 ? bar.close : p.currentPrice;
        st.closePaperPosition(p.id, exitPx, 'MANUAL', bar?.openTimeMs);
      }
    },
    [isReplayActive, slotReplayPositions, latestCandle],
  );
  const instruments = useAppStore((s) => s.instruments);
  const syncDrawingsAcrossLayout = useAppStore((s) => s.multiChartSync.drawings !== false);
  const slotInstrument = useMemo(
    () =>
      instruments.find((i) => isSameInstrumentId(i.id, tab.instrumentId)) ??
      instruments.find((i) => i.symbol.toUpperCase() === tab.symbol.toUpperCase()) ??
      null,
    [instruments, tab.instrumentId, tab.symbol],
  );
  const slotExchangeIana = useMemo(() => resolveExchangeIanaTimezone(slotInstrument), [slotInstrument]);
  const slotInstrumentRef = useRef(slotInstrument);
  slotInstrumentRef.current = slotInstrument;
  const tabSymbolRef = useRef(tab.symbol);
  tabSymbolRef.current = tab.symbol;
  const isDark = appTheme !== 'light';
  const slotThemeCandles = useMemo(
    () => resolveEffectiveThemeCandleColors(chartSettings, appTheme),
    [chartSettings, appTheme],
  );
  const slotBgColor =
    appTheme === 'light'
      ? '#ffffff'
      : appTheme === 'midnight'
        ? '#05070C'
        : appTheme === 'black'
          ? '#000000'
          : appTheme === 'nebula'
            ? '#060917'
            : '#0B1326';
  const slotHeaderBg =
    appTheme === 'light'
      ? '#F1F3F6'
      : appTheme === 'midnight'
        ? '#080B11'
        : appTheme === 'black'
          ? '#000000'
          : appTheme === 'nebula'
            ? '#090D1F'
            : '#0E1830';
  const themeDefaultGridHex = appTheme === 'light' ? '#000000' : '#F2F2F2';
  const resolveSlotGridAxis = (
    axisColor: string | undefined,
    axisOpacity: number | undefined,
    axisStyle: ChartLineStyleId | '' | undefined,
  ) => {
    const hasAxisColor = Boolean(axisColor && axisColor.trim());
    const hasAxisOpacity = typeof axisOpacity === 'number' && Number.isFinite(axisOpacity) && axisOpacity > 0;
    const rawColor = hasAxisColor ? axisColor! : chartSettings.gridColor;
    const rawOpacity = hasAxisOpacity ? axisOpacity! : chartSettings.gridOpacity;
    const styleId: ChartLineStyleId =
      axisStyle === 'solid' || axisStyle === 'dashed' || axisStyle === 'dotted'
        ? axisStyle
        : chartSettings.gridLineStyle;
    const rawLower = rawColor ? rawColor.trim().toLowerCase() : '';
    const isThemeDefault =
      !rawLower || rawLower === '#f2f2f2' || (!hasAxisColor && rawLower === '#2a2e39');
    const isInvisibleOnSurface =
      (appTheme === 'light' && (rawLower === '#ffffff' || rawLower === '#f2f2f2')) ||
      (appTheme !== 'light' && rawLower === '#000000');
    const isDefaultOpacity = Math.abs(rawOpacity - 0.2) < 0.001 || Math.abs(rawOpacity - 0.45) < 0.001;
    const hex = isThemeDefault || isInvisibleOnSurface ? themeDefaultGridHex : rawColor.trim();
    const opacity =
      (isThemeDefault || isInvisibleOnSurface) && isDefaultOpacity
        ? 0.2
        : Math.max(0.05, Math.min(1, rawOpacity));
    return {
      color: hexToRgba(hex, opacity),
      style:
        styleId === 'solid'
          ? LineStyle.Solid
          : styleId === 'dashed'
            ? LineStyle.Dashed
            : LineStyle.Dotted,
    };
  };
  const slotVertGrid = resolveSlotGridAxis(
    chartSettings.vertGridColor,
    chartSettings.vertGridOpacity,
    chartSettings.vertGridLineStyle,
  );
  const slotHorzGrid = resolveSlotGridAxis(
    chartSettings.horzGridColor,
    chartSettings.horzGridOpacity,
    chartSettings.horzGridLineStyle,
  );
  const slotVertGridVisible = chartSettings.showGrid && chartSettings.showVerticalGrid;
  const slotHorzGridVisible = chartSettings.showGrid && chartSettings.showHorizontalGrid;
  const slotBorderColor =
    appTheme === 'light'
      ? 'rgba(224, 227, 235, 0.8)'
      : appTheme === 'midnight'
        ? 'rgba(23, 29, 43, 0.7)'
        : appTheme === 'black'
          ? 'rgba(31, 31, 31, 0.9)'
          : appTheme === 'nebula'
            ? 'rgba(27, 35, 66, 0.85)'
            : 'rgba(29, 47, 92, 0.82)';
  const [lastPrice, setLastPrice] = useState<number | null>(null);
  const [slotPrecision, setSlotPrecision] = useState<number>(() =>
    resolveChartCandlePrecision({
      candles: [],
      latestLiveCandle: null,
      activeInstrument: slotInstrument,
      selectedSymbol: tab.symbol,
    }),
  );
  const loadingOlderRef = useRef(false);
  const initialLoadSettledRef = useRef(false);
  const renderedCountRef = useRef(0);
  const renderedTimeSecsRef = useRef<number[]>([]);
  const renkoTimeMapRef = useRef<Map<number, number>>(new Map());
  const chartTypeRef = useRef(tab.chartType || 'candlestick');
  chartTypeRef.current = tab.chartType || 'candlestick';

  const effectiveDrawingReplayCutoffMs =
    isReplayActive && !isReplaySelecting ? replayCutoffMs : null;

  const matchingDrawings = useMemo(() => {
    if (drawingsHidden || !syncDrawingsAcrossLayout || drawings.length === 0) return [];
    const targetInst = tab.instrumentId || tab.symbol;
    return drawings.filter((d) => {
      if (d.visible === false || !Array.isArray(d.points) || d.points.length === 0) return false;
      if (!isDrawingVisibleOnTimeframe(d, tab.timeframe)) return false;
      if (!isDrawingVisibleAtReplayCutoff(d, effectiveDrawingReplayCutoffMs)) return false;
      if (!d.instrumentId) return false;
      return matchesInstrumentDrawing(d.instrumentId, targetInst, tab.symbol);
    });
  }, [
    drawings,
    drawingsHidden,
    syncDrawingsAcrossLayout,
    tab.instrumentId,
    tab.symbol,
    tab.timeframe,
    effectiveDrawingReplayCutoffMs,
  ]);

  const buildLeakFreeReplaySlice = useCallback(
    (sourceFull: readonly CanonicalCandle[], cutoffMs: number): CanonicalCandle[] => {
      const slotTfMs = Math.max(1000, (getNominalTimeframeDurationSec(tab.timeframe) ?? 60) * 1000);
      const sliced = sourceFull.filter((b) => b.openTimeMs <= cutoffMs);
      if (sliced.length === 0) return sliced;

      const lastBar = sliced[sliced.length - 1];
      const barDurationMs = resolveCandleDurationMs(lastBar, slotTfMs);
      const lastBarEndMs = lastBar.openTimeMs + barDurationMs - 1;
      if (lastBarEndMs > cutoffMs) {
        const st = useAppStore.getState();
        const matchesActiveSymbol =
          Boolean(
            st.selectedInstrumentId &&
              tab.instrumentId &&
              isSameInstrumentId(st.selectedInstrumentId, tab.instrumentId),
          ) || st.selectedSymbol.toUpperCase() === tab.symbol.toUpperCase();
        if (matchesActiveSymbol && st.candles.length > 0) {
          const activeInside = st.candles.filter(
            (c) => c.openTimeMs >= lastBar.openTimeMs && c.openTimeMs <= cutoffMs,
          );
          if (activeInside.length > 0) {
            let hi = -Infinity;
            let lo = Infinity;
            let vol = 0;
            for (const c of activeInside) {
              if (c.high > hi) hi = c.high;
              if (c.low < lo) lo = c.low;
              vol += Number.isFinite(c.volume) ? c.volume : 0;
            }
            sliced[sliced.length - 1] = {
              ...lastBar,
              open: activeInside[0].open,
              high: Number.isFinite(hi) ? hi : activeInside[0].high,
              low: Number.isFinite(lo) ? lo : activeInside[0].low,
              close: activeInside[activeInside.length - 1].close,
              volume: vol,
              isComplete: false,
            };
          } else {
            sliced.pop();
          }
        } else {
          sliced.pop();
        }
      }
      return sliced;
    },
    [tab.instrumentId, tab.symbol, tab.timeframe],
  );

  const hasMatchingDrawingsRef = useRef(matchingDrawings.length > 0);
  hasMatchingDrawingsRef.current = matchingDrawings.length > 0;
  const pricePrefix = useMemo(
    () => resolveSecondarySlotCurrencyPrefix(tab.instrumentId, tab.symbol),
    [tab.instrumentId, tab.symbol],
  );

  const renderSlotData = useCallback(
    (rawList: readonly CanonicalCandle[], fitViewport = false) => {
      const chart = chartRef.current;
      const candleS = seriesRef.current;
      const lineS = lineSeriesRef.current;
      if (!chart || !candleS || !lineS || rawList.length === 0) {
        return;
      }
      const secondaryLimit = rendererFrameCapController.getProfileBudgets().secondarySlotLimit;
      const maxRetainedBars = Math.max(secondaryLimit, 35_000);
      const sliced = rawList.length > maxRetainedBars ? rawList.slice(-maxRetainedBars) : rawList;
      candlesCacheRef.current = sliced.slice();

      const ct = chartTypeRef.current;
      const settings = useAppStore.getState().chartSettings;
      const pipe = buildChartSeriesForType({
        candles: sliced,
        chartType: ct,
        settings,
      });

      const isLine = ct === 'line';
      const isCandle = !isLine;

      const prevRange = !fitViewport ? chart.timeScale().getVisibleLogicalRange() : null;
      const prevTimeSecs = renderedTimeSecsRef.current;
      const prevRenkoTimeMap = renkoTimeMapRef.current;
      const prevAnchorIdx =
        prevRange && prevTimeSecs.length > 0
          ? Math.max(0, Math.min(prevTimeSecs.length - 1, Math.round(prevRange.from)))
          : -1;
      const prevAnchorTime = prevAnchorIdx >= 0 ? prevTimeSecs[prevAnchorIdx] : undefined;

      const resolvedPrec = resolveChartCandlePrecision({
        candles: sliced,
        latestLiveCandle: null,
        activeInstrument: slotInstrumentRef.current,
        selectedSymbol: tabSymbolRef.current,
      });
      const minMove = Number((10 ** -resolvedPrec).toFixed(resolvedPrec));
      const priceFormat = { type: 'price' as const, precision: resolvedPrec, minMove };
      setSlotPrecision((prev) => (prev === resolvedPrec ? prev : resolvedPrec));

      candleS.applyOptions({ visible: isCandle, priceFormat });
      lineS.applyOptions({ visible: isLine, lineType: 0, priceFormat });

      if (isLine) {
        lineS.setData(pipe.lineData);
        candleS.setData([]);
      } else {
        const visibleCandles =
          ct === 'point-and-figure' || ct === 'footprint' || settings.orderflowBarFootprintOverlay
            ? pipe.candleData.map((bar) => {
                const up = bar.close >= bar.open;
                const col = up ? settings.bullishColor : settings.bearishColor;
                return { ...bar, color: col, borderColor: col, wickColor: col };
              })
            : pipe.candleData;
        candleS.setData(visibleCandles);
        lineS.setData([]);
      }

      const nextTimeSecs = (isLine ? pipe.lineData : pipe.candleData).map((d) =>
        Number(d.time),
      );
      renderedTimeSecsRef.current = nextTimeSecs;
      renkoTimeMapRef.current = pipe.renkoTimeMap;
      renderedCountRef.current = nextTimeSecs.length;

      if (fitViewport) {
        if (nextTimeSecs.length > 120) {
          chart.timeScale().setVisibleLogicalRange({
            from: Math.max(0, nextTimeSecs.length - 110),
            to: nextTimeSecs.length + 5,
          });
        } else {
          chart.timeScale().fitContent();
        }
      } else if (
        prevRange &&
        prevAnchorTime !== undefined &&
        prevAnchorIdx >= 0 &&
        nextTimeSecs.length > 0
      ) {
        // Preserve exact anchor bar index via binary search so right-edge live appends do not jump
        // while left-edge older history prepends keep the user's exact candles locked in place.
        let nextAnchorIdx = prevAnchorIdx;
        if (usesLogicalOrderflowTimeMap(ct)) {
          const prevRaw = prevRenkoTimeMap.get(prevAnchorTime);
          const prevSourceMs =
            typeof prevRaw === 'number' && Number.isFinite(prevRaw)
              ? normalizeLogicalMapMs(prevRaw)
              : undefined;
          if (typeof prevSourceMs === 'number' && Number.isFinite(prevSourceMs)) {
            let lo = 0;
            let hi = nextTimeSecs.length - 1;
            let found = nextTimeSecs.length - 1;
            while (lo <= hi) {
              const mid = (lo + hi) >> 1;
              const tSec = nextTimeSecs[mid];
              const mapped = pipe.renkoTimeMap.get(tSec);
              const srcMs = mapped !== undefined ? normalizeLogicalMapMs(mapped) : tSec * 1000;
              if (srcMs >= prevSourceMs) {
                found = mid;
                hi = mid - 1;
              } else {
                lo = mid + 1;
              }
            }
            nextAnchorIdx = found;
          }
        } else {
          let lo = 0;
          let hi = nextTimeSecs.length - 1;
          let found = nextTimeSecs.length - 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (nextTimeSecs[mid] >= prevAnchorTime) {
              found = mid;
              hi = mid - 1;
            } else {
              lo = mid + 1;
            }
          }
          nextAnchorIdx = found;
        }
        const delta = nextAnchorIdx - prevAnchorIdx;
        if (delta !== 0) {
          chart.timeScale().setVisibleLogicalRange({
            from: prevRange.from + delta,
            to: prevRange.to + delta,
          });
        } else if (
          useAppStore.getState().isReplayActive &&
          nextTimeSecs.length > prevTimeSecs.length &&
          prevRange.to >= prevTimeSecs.length - 5 &&
          prevRange.to <= prevTimeSecs.length + 10
        ) {
          const addedRight = nextTimeSecs.length - prevTimeSecs.length;
          chart.timeScale().setVisibleLogicalRange({
            from: prevRange.from + addedRight,
            to: prevRange.to + addedRight,
          });
        }
      }
      const newestBar = sliced[sliced.length - 1];
      setLastPrice(newestBar.close);
      setLatestCandle(newestBar);
      const prevTail = lastIndicatorSeriesTailRef.current;
      const firstMs = sliced[0]?.openTimeMs ?? 0;
      const lastMs = newestBar.openTimeMs;
      const isMonotonicAppend =
        prevTail.len > 0 &&
        sliced.length >= prevTail.len &&
        firstMs === prevTail.firstMs &&
        lastMs >= prevTail.lastMs;
      if (!isMonotonicAppend) {
        indicatorDatasetGenRef.current += 1;
      }
      lastIndicatorSeriesTailRef.current = { len: sliced.length, firstMs, lastMs };
      syncSecondaryIndicatorsRef.current?.(sliced);
      if (hasMatchingDrawingsRef.current) {
        setOverlayTick((t) => (t + 1) % 1_000_000);
      }
    },
    [],
  );

  // Sync all enabled system indicators (overlays + oscillator panes) onto secondary split charts
  const syncSecondaryIndicators = useCallback((sourceCandles?: readonly CanonicalCandle[]) => {
    const chart = chartRef.current;
    if (!chart) return;
    const bars = (sourceCandles ?? candlesCacheRef.current) as CanonicalCandle[];
    const activeInds = useAppStore.getState().indicators.filter((ind) => ind.enabled);
    const map = indicatorSeriesMapRef.current;

    if (bars.length === 0 || activeInds.length === 0) {
      if (map.size > 0) {
        map.forEach((entry) => {
          try {
            chart.removeSeries(entry.series);
          } catch {
            // ignore already-removed series
          }
        });
        map.clear();
      }
      return;
    }

    const desiredKeys = new Set<string>();
    const toLwcLineStyle = (s: 'solid' | 'dashed' | 'dotted'): LineStyle =>
      s === 'dotted' ? LineStyle.Dotted : s === 'dashed' ? LineStyle.Dashed : LineStyle.Solid;
    let nextOscPane = 1;
    const firstBar = bars[0];

    for (const ind of activeInds) {
      const computed = computeIndicatorSeries(bars, ind, {
        provider: slotInstrumentRef.current?.dataProvider ?? firstBar?.provider,
        timeframe: tabTimeframeRef.current,
        symbol: tabSymbolRef.current,
        instrumentId: tabInstrumentIdRef.current || tabSymbolRef.current,
        datasetGen: indicatorDatasetGenRef.current,
      });
      if (!computed) continue;
      const paneIndex = computed.pane === 'oscillator' ? nextOscPane++ : 0;

      for (const hist of computed.histograms ?? []) {
        if (hist.data.length === 0) continue;
        const key = `${computed.id}:h:${hist.key}`;
        desiredKeys.add(key);
        let entry = map.get(key);
        if (entry && (entry.kind !== 'histogram' || entry.paneIndex !== paneIndex)) {
          try {
            chart.removeSeries(entry.series);
          } catch {
            // ignore
          }
          map.delete(key);
          entry = undefined;
        }
        if (!entry) {
          const s = chart.addSeries(
            HistogramSeries,
            {
              color: hist.color,
              priceLineVisible: false,
              lastValueVisible: false,
            },
            paneIndex,
          );
          entry = { series: s, kind: 'histogram', paneIndex };
          map.set(key, entry);
        }
        (entry.series as ISeriesApi<'Histogram'>).setData(hist.data);
      }

      for (const line of computed.lines) {
        if (line.data.length === 0) continue;
        const key = `${computed.id}:l:${line.key}`;
        desiredKeys.add(key);
        const resolvedStyle: 'solid' | 'dashed' | 'dotted' =
          line.lineStyle ?? (line.dashed ? 'dashed' : 'solid');
        const isDotMarkers =
          Boolean(line.pointMarkersOnly) ||
          (computed.typeId === 'psar' && resolvedStyle === 'dotted');
        let entry = map.get(key);
        if (entry && (entry.kind !== 'line' || entry.paneIndex !== paneIndex)) {
          try {
            chart.removeSeries(entry.series);
          } catch {
            // ignore
          }
          map.delete(key);
          entry = undefined;
        }
        if (!entry) {
          const s = chart.addSeries(
            LineSeries,
            {
              color: line.color,
              lineWidth: line.lineWidth,
              lineStyle: toLwcLineStyle(resolvedStyle),
              lineVisible: !isDotMarkers,
              pointMarkersVisible: isDotMarkers,
              priceLineVisible: false,
              lastValueVisible: false,
            },
            paneIndex,
          );
          entry = { series: s, kind: 'line', paneIndex };
          map.set(key, entry);
        } else {
          (entry.series as ISeriesApi<'Line'>).applyOptions({
            color: line.color,
            lineWidth: line.lineWidth,
            lineStyle: toLwcLineStyle(resolvedStyle),
            lineVisible: !isDotMarkers,
            pointMarkersVisible: isDotMarkers,
          });
        }
        (entry.series as ISeriesApi<'Line'>).setData(line.data);
      }

      for (const candleSet of computed.candles ?? []) {
        if (candleSet.data.length === 0) continue;
        const key = `${computed.id}:c:${candleSet.key}`;
        desiredKeys.add(key);
        let entry = map.get(key);
        if (entry && (entry.kind !== 'candlestick' || entry.paneIndex !== paneIndex)) {
          try {
            chart.removeSeries(entry.series);
          } catch {
            // ignore
          }
          map.delete(key);
          entry = undefined;
        }
        if (!entry) {
          const s = chart.addSeries(
            CandlestickSeries,
            {
              upColor: candleSet.upColor,
              downColor: candleSet.downColor,
              borderUpColor: candleSet.upColor,
              borderDownColor: candleSet.downColor,
              wickUpColor: candleSet.upColor,
              wickDownColor: candleSet.downColor,
              priceLineVisible: false,
              lastValueVisible: false,
            },
            paneIndex,
          );
          entry = { series: s, kind: 'candlestick', paneIndex };
          map.set(key, entry);
        }
        (entry.series as ISeriesApi<'Candlestick'>).setData(candleSet.data);
      }
    }

    for (const [key, entry] of Array.from(map.entries())) {
      if (!desiredKeys.has(key)) {
        try {
          chart.removeSeries(entry.series);
        } catch {
          // ignore
        }
        map.delete(key);
      }
    }
  }, []);
  syncSecondaryIndicatorsRef.current = syncSecondaryIndicators;

  // Re-sync secondary slot indicators immediately whenever system indicators change
  useEffect(() => {
    indicatorDatasetGenRef.current += 1;
    syncSecondaryIndicators();
  }, [indicators, chartReadyVersion, tab.timeframe, tab.instrumentId, syncSecondaryIndicators]);

  // Initialize and mount LightweightCharts
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth || 400,
      height: el.clientHeight || 300,
      layout: {
        background: { color: slotBgColor },
        textColor: isDark ? '#989CA6' : '#131722',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: slotVertGrid.color, style: slotVertGrid.style, visible: slotVertGridVisible },
        horzLines: { color: slotHorzGrid.color, style: slotHorzGrid.style, visible: slotHorzGridVisible },
      },
      localization: {
        timeFormatter: (time: Time): string => {
          const st = useAppStore.getState();
          const inst =
            st.instruments.find((i) => i.id === tab.instrumentId) ??
            st.instruments.find((i) => i.symbol === tab.symbol);
          const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
            ? renkoTimeMapRef.current
            : undefined;
          return formatCrosshairAxisTime(
            time,
            logicalMap,
            st.chartSettings.timezone,
            false,
            resolveExchangeIanaTimezone(inst),
          );
        },
      },
      timeScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        rightOffset: 6,
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          const st = useAppStore.getState();
          const inst =
            st.instruments.find((i) => i.id === tab.instrumentId) ??
            st.instruments.find((i) => i.symbol === tab.symbol);
          const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
            ? renkoTimeMapRef.current
            : undefined;
          return formatBottomAxisTick(time, tickMarkType, logicalMap, {
            timezone: st.chartSettings.timezone,
            exchangeTimezone: resolveExchangeIanaTimezone(inst),
            showDateLabels: st.chartSettings.showDateLabels,
            showTimeLabels: st.chartSettings.showTimeLabels,
          });
        },
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        scaleMargins: { top: 0.10, bottom: 0.08 },
      },
      crosshair: {
        mode: 1,
      },
    });

    const initialPrec = resolveChartCandlePrecision({
      candles: [],
      latestLiveCandle: null,
      activeInstrument: slotInstrumentRef.current,
      selectedSymbol: tab.symbol,
    });
    setSlotPrecision(initialPrec);
    setLastPrice(null);
    setLatestCandle(null);
    setHasLiveTick(false);
    initialLoadSettledRef.current = false;
    const initialMinMove = Number((10 ** -initialPrec).toFixed(initialPrec));
    const initialPriceFormat = { type: 'price' as const, precision: initialPrec, minMove: initialMinMove };

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#089981',
      downColor: '#F23645',
      borderUpColor: '#089981',
      borderDownColor: '#F23645',
      wickUpColor: '#089981',
      wickDownColor: '#F23645',
      priceFormat: initialPriceFormat,
    });
    const lineSeries = chart.addSeries(LineSeries, {
      color: '#2962FF',
      lineWidth: 2,
      visible: false,
      priceFormat: initialPriceFormat,
    });

    chartRef.current = chart;
    seriesRef.current = series;
    lineSeriesRef.current = lineSeries;
    setChartReadyVersion((v) => v + 1);
    const panelKey = `secondary-slot-${tab.id}`;
    rendererFrameCapController.registerChartPanel(panelKey, false);

    let isMounted = true;
    const slotAbortCtrl = new AbortController();
    const slotOwnerId = `chart-slot:${tab.id}`;
    const secondaryLimit = rendererFrameCapController.getProfileBudgets().secondarySlotLimit;
    const applySlotCandles = (rawList: readonly CanonicalCandle[], fitViewport = true) => {
      if (!isMounted || !rawList || rawList.length === 0) return;
      if (isExnessDirectEligibleInstrument(tab.instrumentId, tab.symbol)) {
        sharedExnessDirectChartStream.seedCurrentCandle(
          tab.instrumentId || tab.symbol,
          tab.timeframe,
          rawList[rawList.length - 1],
        );
      }
      const st = useAppStore.getState();
      if (st.isReplayActive) {
        // Merge into replayFullCandlesRef so backfilled historical bars are never wiped
        const byTime = new Map<number, CanonicalCandle>();
        for (const bar of replayFullCandlesRef.current) byTime.set(bar.openTimeMs, bar);
        for (const bar of rawList) {
          if (isValidCanonicalCandle(bar)) byTime.set(bar.openTimeMs, bar);
        }
        const mergedFull = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        replayFullCandlesRef.current = mergedFull;
        if (!st.isReplaySelecting) {
          const activeTick =
            (st.replayGranularity === 'tick' || st.replayGranularity === 'subbar') &&
            st.replayCurrentTicks.length > 0
              ? st.replayCurrentTicks[Math.min(st.replayTickIndex, st.replayCurrentTicks.length - 1)]
              : null;
          const cutMs =
            activeTick && Number.isFinite(activeTick.timestampMs)
              ? activeTick.timestampMs
              : computeReplayCutoffTimestampMs(st.candles, true, st.activeTimeframe);
          if (cutMs !== null && cutMs > 0) {
            const cutSlice = buildLeakFreeReplaySlice(mergedFull, cutMs);
            if (cutSlice.length > 0) {
              renderSlotData(cutSlice, fitViewport);
            }
            // NEVER fall through to renderSlotData(rawList, true) while Replay is active — prevents future leak!
            return;
          }
        }
      }
      renderSlotData(rawList, fitViewport);
    };

    const minFullBars = tab.timeframe === '1M' || tab.timeframe === '3M' ? 5 : 20;
    const exactCached = historicalDataManager.getSeriesWindow(tab.instrumentId || tab.symbol, tab.timeframe);
    const cached =
      exactCached ??
      historicalDataManager.peekSwrSeriesWindow(tab.instrumentId || tab.symbol, tab.timeframe);
    const hasFullExactCache =
      Boolean(exactCached) &&
      Boolean(cached && cached.candles.length >= minFullBars);
    if (hasFullExactCache && cached) {
      initialLoadSettledRef.current = true;
      applySlotCandles(cached.candles, true);
      const tailCandle = cached.candles[cached.candles.length - 1];
      const needsCachedTailReconcile =
        Boolean(cached.needsTailReconcile) ||
        Boolean(tailCandle && isQuoteOrLiveCandleSource(tailCandle.source));
      if (needsCachedTailReconcile) {
        void historicalDataManager
          .reconcileRecentTail({
            instrumentId: tab.instrumentId,
            symbol: tab.symbol,
            timeframe: tab.timeframe,
            limit: 12,
            ownerId: slotOwnerId,
            signal: slotAbortCtrl.signal,
          })
          .then((tailRec) => {
            if (isMounted && tailRec.updatedWindow && tailRec.candles && tailRec.candles.length > 0) {
              applySlotCandles(tailRec.candles, false);
            }
          })
          .catch(() => {});
      }
    } else {
      if (cached && cached.candles.length >= 5) {
        applySlotCandles(cached.candles, true);
      }
      // Never treat a 1–19 bar live-only/gap-heal cache fragment as complete history!
      void historicalDataManager
        .loadInitialWindow({
          instrumentId: tab.instrumentId,
          symbol: tab.symbol,
          timeframe: tab.timeframe,
          limit: secondaryLimit,
          ownerId: slotOwnerId,
          signal: slotAbortCtrl.signal,
          bypassCache: Boolean(cached && cached.candles.length < minFullBars),
        })
        .then(async (data) => {
          if (!isMounted || slotAbortCtrl.signal.aborted) return;
          if (data?.candles && data.candles.length >= minFullBars) {
            initialLoadSettledRef.current = true;
            applySlotCandles(data.candles, true);
            if (data.needsTailReconcile && !data.error) {
              void historicalDataManager
                .reconcileRecentTail({
                  instrumentId: tab.instrumentId,
                  symbol: tab.symbol,
                  timeframe: tab.timeframe,
                  limit: 12,
                  ownerId: slotOwnerId,
                  signal: slotAbortCtrl.signal,
                })
                .then((tailRec) => {
                  if (isMounted && tailRec.updatedWindow && tailRec.candles && tailRec.candles.length > 0) {
                    applySlotCandles(tailRec.candles, false);
                  }
                })
                .catch(() => {});
            }
            return;
          }
          // Retry once with bypassCache + staleWhileRevalidate:false if initial load returned < minFullBars
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (!isMounted || slotAbortCtrl.signal.aborted) return;
          const retried = await historicalDataManager.loadInitialWindow({
            instrumentId: tab.instrumentId,
            symbol: tab.symbol,
            timeframe: tab.timeframe,
            limit: secondaryLimit,
            ownerId: slotOwnerId,
            signal: slotAbortCtrl.signal,
            bypassCache: true,
            staleWhileRevalidate: false,
          });
          if (!isMounted || slotAbortCtrl.signal.aborted) return;
          initialLoadSettledRef.current = true;
          if (retried?.candles?.length && retried.candles.length >= (data?.candles?.length ?? 0)) {
            applySlotCandles(retried.candles, true);
          } else if (data?.candles?.length) {
            applySlotCandles(data.candles, true);
          } else if (cached?.candles?.length) {
            applySlotCandles(cached.candles, true);
          }
        })
        .catch((err) => {
          if (isMounted && !slotAbortCtrl.signal.aborted) {
            initialLoadSettledRef.current = true;
            console.warn(`[SecondaryChartSlot ${tab.symbol}] candle load error:`, err);
          }
        });
    }

    // Multi-Chart 60Hz Crosshair Sync (zero React re-renders)
    let isApplyingRemoteCrosshair = false;
    const onSecondaryCrosshairMove = (param: { time?: Time; point?: { x: number; y: number } }) => {
      if (!isMounted || isApplyingRemoteCrosshair) return;
      const st = useAppStore.getState();
      if (st.multiChartLayout === '1x' || !st.multiChartSync.crosshair) return;
      if (typeof param.time === 'number' && Number.isFinite(param.time)) {
        // Resolve real Unix timestamp (seconds) when this pane uses a logical orderflow time map
        const mappedRaw = usesLogicalOrderflowTimeMap(chartTypeRef.current)
          ? renkoTimeMapRef.current.get(param.time)
          : param.time;
        if (typeof mappedRaw !== 'number' || !Number.isFinite(mappedRaw)) return;
        const realTimeSec = normalizeLogicalMapSec(mappedRaw);

        const activeS = chartTypeRef.current === 'line' ? lineSeries : series;
        const yPrice =
          param.point && typeof activeS.coordinateToPrice === 'function'
            ? activeS.coordinateToPrice(param.point.y)
            : null;
        multiChartSyncBus.publishCrosshair({
          sourceSlotId: tab.id,
          timeSec: realTimeSec,
          price: typeof yPrice === 'number' && Number.isFinite(yPrice) ? yPrice : null,
          symbol: tabSymbolRef.current,
        });
      } else {
        multiChartSyncBus.clear(tab.id);
      }
    };
    chart.subscribeCrosshairMove(onSecondaryCrosshairMove);

    const unsubscribeSyncBus = multiChartSyncBus.subscribe((ev) => {
      if (!isMounted || ev.sourceSlotId === tab.id) return;
      const st = useAppStore.getState();
      if (ev.sourceSlotId !== '__broadcast__' && (st.multiChartLayout === '1x' || !st.multiChartSync.crosshair)) {
        return;
      }
      isApplyingRemoteCrosshair = true;
      try {
        if (ev.timeSec === null) {
          if (typeof chart.clearCrosshairPosition === 'function') {
            chart.clearCrosshairPosition();
          }
          return;
        }
        const activeS = chartTypeRef.current === 'line' ? lineSeries : series;
        const sameSymbol = Boolean(ev.symbol && ev.symbol === tabSymbolRef.current);

        // Handle logical-time-mapped chart types (Renko / Range / Volume / Delta) via O(log N) binary search
        if (usesLogicalOrderflowTimeMap(chartTypeRef.current) && renkoTimeMapRef.current.size > 0) {
          let bestKey: number | null = null;
          let minRealSec = Infinity;
          let maxRealSec = -Infinity;
          const logicalKeys = renderedTimeSecsRef.current;
          if (logicalKeys.length > 0) {
            const getRealSec = (idx: number): number => {
              const raw = renkoTimeMapRef.current.get(logicalKeys[idx]);
              return raw !== undefined ? normalizeLogicalMapSec(raw) : logicalKeys[idx];
            };
            minRealSec = getRealSec(0);
            maxRealSec = getRealSec(logicalKeys.length - 1);
            if (ev.timeSec >= minRealSec && ev.timeSec <= maxRealSec + 7200) {
              let lo = 0;
              let hi = logicalKeys.length - 1;
              while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (getRealSec(mid) <= ev.timeSec) {
                  bestKey = logicalKeys[mid];
                  lo = mid + 1;
                } else {
                  hi = mid - 1;
                }
              }
            }
          } else {
            let bestRealSec = -Infinity;
            renkoTimeMapRef.current.forEach((rawReal, logicalKey) => {
              const realSec = normalizeLogicalMapSec(rawReal);
              if (realSec < minRealSec) minRealSec = realSec;
              if (realSec > maxRealSec) maxRealSec = realSec;
              if (realSec <= ev.timeSec! && realSec >= bestRealSec) {
                bestRealSec = realSec;
                bestKey = logicalKey;
              }
            });
          }
          if (bestKey === null || ev.timeSec < minRealSec || ev.timeSec > maxRealSec + 7200) {
            if (typeof chart.clearCrosshairPosition === 'function') {
              chart.clearCrosshairPosition();
            }
            return;
          }
          const fallbackClose =
            candlesCacheRef.current.length > 0
              ? candlesCacheRef.current[candlesCacheRef.current.length - 1].close
              : 0;
          const targetPrice =
            sameSymbol && ev.price !== null && Number.isFinite(ev.price) ? ev.price : fallbackClose;
          if (typeof chart.setCrosshairPosition === 'function') {
            chart.setCrosshairPosition(targetPrice, bestKey as Time, activeS);
          }
          return;
        }

        const match = findNearestSyncedBarMatch(renderedTimeSecsRef.current, ev.timeSec);
        if (!match) {
          if (typeof chart.clearCrosshairPosition === 'function') {
            chart.clearCrosshairPosition();
          }
          return;
        }
        const snappedBar = candlesCacheRef.current[match.index];
        const fallbackPrice =
          snappedBar?.close ??
          (candlesCacheRef.current.length > 0
            ? candlesCacheRef.current[candlesCacheRef.current.length - 1].close
            : 0);
        const targetPrice =
          sameSymbol && ev.price !== null && Number.isFinite(ev.price) ? ev.price : fallbackPrice;
        if (typeof chart.setCrosshairPosition === 'function') {
          chart.setCrosshairPosition(targetPrice, match.timeSec as Time, activeS);
        }
      } catch {
        // Ignore if series has no matching coordinate
      } finally {
        isApplyingRemoteCrosshair = false;
      }
    });

    // Load older history automatically on zoom-out or scroll-left in secondary multi-chart panes
    // Coalesce drawing overlay sync via rAF and skip React re-renders completely when no drawings exist!
    let overlaySyncRaf = 0;
    const onSecondaryRangeChange = (logicalRange: { from: number; to: number } | null) => {
      if (isMounted && hasMatchingDrawingsRef.current && !overlaySyncRaf) {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          overlaySyncRaf = window.requestAnimationFrame(() => {
            overlaySyncRaf = 0;
            if (isMounted) setOverlayTick((t) => (t + 1) % 1_000_000);
          });
        } else {
          setOverlayTick((t) => (t + 1) % 1_000_000);
        }
      }
      if (!isMounted || !logicalRange || loadingOlderRef.current || (!isSimulationModeActive() && !window.insiderview?.candles)) {
        return;
      }
      if (useAppStore.getState().isReplayActive) {
        return;
      }
      const identity = tab.instrumentId || tab.symbol;
      if (!historicalDataManager.shouldPrefetchOlder(identity, tab.timeframe, logicalRange)) {
        return;
      }
      const isDerived = usesLogicalOrderflowTimeMap(chartTypeRef.current);
      const upperId = identity.trim().toUpperCase();
      const upperSym = tab.symbol.trim().toUpperCase();
      const isDuka = upperId.startsWith('EXNESS:') && upperSym !== 'BTCUSD' && upperSym !== 'ETHUSD';
      const pageSize = historicalDataManager.computeRecommendedOlderPageSize(logicalRange, {
        isDukascopy: isDuka,
        isDerived,
      });

      loadingOlderRef.current = true;
      void historicalDataManager
        .loadOlderPage({
          instrumentId: tab.instrumentId,
          symbol: tab.symbol,
          timeframe: tab.timeframe,
          visibleRange: logicalRange,
          pageSize,
          ...(isDerived ? { maxActiveCandles: 35_000 } : {}),
        })
        .then((res) => {
          if (
            !isMounted ||
            useAppStore.getState().isReplayActive ||
            !res ||
            (res.addedCount === 0 && res.evictedCount === 0)
          ) {
            return;
          }
          renderSlotData(res.candles, false);
        })
        .catch(() => {})
        .finally(() => {
          loadingOlderRef.current = false;
        });
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onSecondaryRangeChange);

    // Geometry-gated after-paint hook so synced drawings align immediately after initial
    // paint, price-axis drag, or resize — with zero React re-renders when geometry is unchanged!
    let lastOverlayGeoSig = '';
    const chartEl =
      typeof chart.chartElement === 'function'
        ? (chart.chartElement() as (HTMLElement & { __ivAfterPaint?: () => void }) | null)
        : null;
    const prevSlotAfterPaint = chartEl?.__ivAfterPaint;
    const onSlotAfterPaint = () => {
      if (prevSlotAfterPaint) prevSlotAfterPaint();
      if (!isMounted || !hasMatchingDrawingsRef.current) return;
      const len = renderedTimeSecsRef.current.length;
      if (len === 0) return;
      let paneW = 0;
      let paneH = 0;
      try {
        const p0 = chart.paneSize(0);
        if (p0) {
          paneW = Math.round(p0.width);
          paneH = Math.round(p0.height);
        }
      } catch {
        // fallback below
      }
      const activeS = chartTypeRef.current === 'line' ? lineSeries : series;
      const tsApi = chart.timeScale();
      const x0 = tsApi.logicalToCoordinate(0 as never);
      const xLast = tsApi.logicalToCoordinate((len - 1) as never);
      const refBar = candlesCacheRef.current[candlesCacheRef.current.length - 1];
      const yHi = refBar ? activeS.priceToCoordinate(refBar.high) : null;
      const yLo = refBar ? activeS.priceToCoordinate(refBar.low) : null;
      const sig = `${paneW}|${paneH}|${x0 !== null ? x0.toFixed(1) : 'n'}|${xLast !== null ? xLast.toFixed(1) : 'n'}|${yHi !== null ? yHi.toFixed(1) : 'n'}|${yLo !== null ? yLo.toFixed(1) : 'n'}`;
      if (sig !== lastOverlayGeoSig) {
        lastOverlayGeoSig = sig;
        if (!overlaySyncRaf) {
          if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            overlaySyncRaf = window.requestAnimationFrame(() => {
              overlaySyncRaf = 0;
              if (isMounted) setOverlayTick((t) => (t + 1) % 1_000_000);
            });
          } else {
            setOverlayTick((t) => (t + 1) % 1_000_000);
          }
        }
      }
    };
    if (chartEl) {
      chartEl.__ivAfterPaint = onSlotAfterPaint;
    }

    // Resize observer with rAF coalescing
    let ro: ResizeObserver | null = null;
    let resizeRaf = 0;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        const { width, height } = last.contentRect;
        if (width > 0 && height > 0) {
          if (resizeRaf) cancelAnimationFrame(resizeRaf);
          resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            if (isMounted) {
              chart.applyOptions({ width, height });
              if (hasMatchingDrawingsRef.current) {
                setOverlayTick((t) => (t + 1) % 1_000_000);
              }
            }
          });
        }
      });
      ro.observe(el);
    }

    return () => {
      isMounted = false;
      slotAbortCtrl.abort();
      loadingOlderRef.current = false;
      initialLoadSettledRef.current = false;
      renderedCountRef.current = 0;
      renderedTimeSecsRef.current = [];
      renkoTimeMapRef.current = new Map();
      candlesCacheRef.current = [];
      replayFullCandlesRef.current = [];
      wasReplayActiveRef.current = false;
      lastReplayBackfillCutoffRef.current = null;
      rendererFrameCapController.unregisterChartPanel(panelKey);
      if (overlaySyncRaf) cancelAnimationFrame(overlaySyncRaf);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      if (ro) ro.disconnect();
      if (chartEl && chartEl.__ivAfterPaint === onSlotAfterPaint) {
        if (prevSlotAfterPaint) {
          chartEl.__ivAfterPaint = prevSlotAfterPaint;
        } else {
          delete chartEl.__ivAfterPaint;
        }
      }
      multiChartSyncBus.clear(tab.id);
      unsubscribeSyncBus();
      chart.unsubscribeCrosshairMove(onSecondaryCrosshairMove);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onSecondaryRangeChange);
      chart.remove();
      indicatorSeriesMapRef.current.clear();
      chartRef.current = null;
      seriesRef.current = null;
      lineSeriesRef.current = null;
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id, providerConfigVersion]);

  // Re-render secondary slot series cleanly when chartSettings, resolved exchange timezone, or tab.chartType updates
  useEffect(() => {
    const chart = chartRef.current;
    if (chart) {
      const exchangeTz = slotExchangeIana;
      chart.applyOptions({
        localization: {
          timeFormatter: (time: Time): string => {
            const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
              ? renkoTimeMapRef.current
              : undefined;
            return formatCrosshairAxisTime(time, logicalMap, chartSettings.timezone, false, exchangeTz);
          },
        },
        timeScale: {
          tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
            const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
              ? renkoTimeMapRef.current
              : undefined;
            return formatBottomAxisTick(time, tickMarkType, logicalMap, {
              timezone: chartSettings.timezone,
              exchangeTimezone: exchangeTz,
              showDateLabels: chartSettings.showDateLabels,
              showTimeLabels: chartSettings.showTimeLabels,
            });
          },
        },
      });
    }
    if (candlesCacheRef.current.length > 0) {
      renderSlotData(candlesCacheRef.current, false);
    }
  }, [chartSettings, slotExchangeIana, tab.chartType, tab.instrumentId, tab.symbol, renderSlotData]);

  // Separate non-exclusive stream lease so backend reconnects & Simulation Mode toggles re-subscribe cleanly
  useEffect(() => {
    const simActive = isSimulationModeActive();
    if (!simActive && !window.insiderview?.stream) return;
    const ownerId = `chart-slot:${tab.id}`;
    const streamTf: Timeframe = isTickTimeframe(tab.timeframe) ? '1m' : tab.timeframe;
    void backendClient
      .subscribeStream({
        instrumentId: tab.instrumentId,
        symbol: tab.symbol,
        timeframe: streamTf,
        exclusiveView: false,
        autoBackfill: false,
        ownerId,
        streamType: 'BARS',
        reason: 'secondary_chart_slot',
      })
      .catch(() => {});

    return () => {
      void backendClient
        .unsubscribeStream({
          instrumentId: tab.instrumentId || tab.symbol,
          timeframe: streamTf,
          ownerId,
        })
        .catch(() => {});
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id, connectionState, providerConfigVersion]);

  // Apply theme palette & price-scale mode changes without tearing down chart controllers or streams
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const effectiveMode = tab.priceScaleMode ?? (chartSettings.logScale ? 'logarithmic' : chartSettings.priceScaleMode);
    const tvScaleMode =
      effectiveMode === 'logarithmic'
        ? PriceScaleMode.Logarithmic
        : effectiveMode === 'percentage'
          ? PriceScaleMode.Percentage
          : effectiveMode === 'indexed100'
            ? PriceScaleMode.IndexedTo100
            : PriceScaleMode.Normal;
    chart.applyOptions({
      layout: {
        background: { color: slotBgColor },
        textColor: isDark ? '#989CA6' : '#131722',
      },
      grid: {
        vertLines: { color: slotVertGrid.color, style: slotVertGrid.style, visible: slotVertGridVisible },
        horzLines: { color: slotHorzGrid.color, style: slotHorzGrid.style, visible: slotHorzGridVisible },
      },
      timeScale: {
        borderColor: slotBorderColor,
        secondsVisible: isSecondsTimeframe(tab.timeframe) || isTickTimeframe(tab.timeframe),
      },
      rightPriceScale: {
        borderColor: slotBorderColor,
        mode: tvScaleMode,
        ...(typeof tab.autoScale === 'boolean' ? { autoScale: tab.autoScale } : {}),
      },
    });
    seriesRef.current?.applyOptions({
      upColor: slotThemeCandles.bullishColor || '#089981',
      downColor: slotThemeCandles.bearishColor || '#F23645',
      borderUpColor: slotThemeCandles.bullishBorderColor || slotThemeCandles.bullishColor || '#089981',
      borderDownColor: slotThemeCandles.bearishBorderColor || slotThemeCandles.bearishColor || '#F23645',
      wickUpColor: slotThemeCandles.bullishWickColor || slotThemeCandles.bullishColor || '#089981',
      wickDownColor: slotThemeCandles.bearishWickColor || slotThemeCandles.bearishColor || '#F23645',
      ...(slotThemeCandles.pricePillColor ? { priceLineColor: slotThemeCandles.pricePillColor } : {}),
    });
    if (hasMatchingDrawingsRef.current) {
      setOverlayTick((t) => (t + 1) % 1_000_000);
    }
  }, [
    appTheme,
    isDark,
    slotBgColor,
    slotVertGrid.color,
    slotVertGrid.style,
    slotHorzGrid.color,
    slotHorzGrid.style,
    slotVertGridVisible,
    slotHorzGridVisible,
    slotBorderColor,
    chartReadyVersion,
    chartSettings.priceScaleMode,
    chartSettings.logScale,
    chartSettings.bullishColor,
    chartSettings.bearishColor,
    chartSettings.bullishBorderColor,
    chartSettings.bearishBorderColor,
    chartSettings.bullishWickColor,
    chartSettings.bearishWickColor,
    tab.priceScaleMode,
    tab.autoScale,
    tab.timeframe,
  ]);

  // Live WebSocket + personal cTrader streaming listener (throttled state header updates on secondary panels)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const panelKey = `secondary-slot-${tab.id}`;
    let cancelled = false;
    let pendingCandle: CanonicalCandle | null = null;
    let pendingCompletedCandle: CanonicalCandle | null = null;
    let lastDirectTradeMs = 0;
    let lastQuoteTickPrice = 0;

    const scheduleSecondaryLiveBar = (
      bar: CanonicalCandle,
      completedBar?: CanonicalCandle,
    ) => {
      pendingCandle = bar;
      if (completedBar && isValidCanonicalCandle(completedBar)) {
        pendingCompletedCandle = completedBar;
      }
      rendererFrameCapController.scheduleChartOverlay(panelKey, 'series-live', () => {
        if (cancelled || useAppStore.getState().isReplayActive) return;
        const c = pendingCandle;
        const completed = pendingCompletedCandle;
        pendingCompletedCandle = null;
        if (!c || !seriesRef.current) return;
        setHasLiveTick(true);
        if (!initialLoadSettledRef.current && candlesCacheRef.current.length === 0) {
          setLastPrice(c.close);
          setLatestCandle(c);
          return;
        }
        const ct = chartTypeRef.current;
        const cache = candlesCacheRef.current;
        const upsertCacheBar = (item: CanonicalCandle) => {
          const barSec = Math.floor(item.openTimeMs / 1000);
          for (let i = cache.length - 1; i >= Math.max(0, cache.length - 8); i--) {
            const itemSec = Math.floor(cache[i].openTimeMs / 1000);
            if (itemSec === barSec) {
              cache[i] = item;
              return;
            }
            if (itemSec < barSec) {
              if (i === cache.length - 1) cache.push(item);
              else cache.splice(i + 1, 0, item);
              return;
            }
          }
          if (cache.length === 0 || Math.floor(cache[cache.length - 1].openTimeMs / 1000) < barSec) {
            cache.push(item);
          }
        };
        if (completed) {
          upsertCacheBar(completed);
        }
        upsertCacheBar(c);
        if (
          usesLogicalOrderflowTimeMap(ct) ||
          ct === 'heikin-ashi' ||
          ct === 'hollow-candles' ||
          ct === 'volume-candles'
        ) {
          renderSlotData(cache, false);
          return;
        }
        const pushBarToSeries = (item: CanonicalCandle) => {
          const barSec = Math.floor(item.openTimeMs / 1000);
          const lastRenderedSec =
            renderedTimeSecsRef.current.length > 0
              ? renderedTimeSecsRef.current[renderedTimeSecsRef.current.length - 1]
              : undefined;
          if (lastRenderedSec !== undefined && barSec < lastRenderedSec) {
            return;
          }
          const t = barSec as Time;
          if (ct === 'line') {
            lineSeriesRef.current?.update({ time: t, value: item.close });
          } else {
            seriesRef.current?.update({
              time: t,
              open: item.open,
              high: item.high,
              low: item.low,
              close: item.close,
            });
          }
          if (lastRenderedSec === undefined || barSec > lastRenderedSec) {
            renderedTimeSecsRef.current.push(barSec);
            renderedCountRef.current = renderedTimeSecsRef.current.length;
          }
        };
        if (completed) {
          pushBarToSeries(completed);
        }
        pushBarToSeries(c);
        setLastPrice(c.close);
        setLatestCandle(c);
        // O(1) incremental checkpoint update for enabled system indicators on live bar ticks
        if (useAppStore.getState().indicators.some((ind) => ind.enabled)) {
          lastIndicatorSeriesTailRef.current = {
            len: cache.length,
            firstMs: cache[0]?.openTimeMs ?? 0,
            lastMs: c.openTimeMs,
          };
          syncSecondaryIndicatorsRef.current?.(cache);
        }
      });
    };

    const matchesSecondaryInstrument = (rawInstId: unknown, rawSym: unknown): boolean => {
      const targetId = tab.instrumentId || tab.symbol;
      const pId = String(rawInstId || rawSym || '');
      if (pId && isSameInstrumentId(pId, targetId)) return true;
      const normTargetSym = tab.symbol.trim().toUpperCase().replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
      const normPayloadSym = String(rawSym || '').trim().toUpperCase().replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
      return !rawInstId && normPayloadSym !== '' && normPayloadSym === normTargetSym;
    };

    const pushSecondaryTick = (
      price: number,
      qty: number,
      timestampMs: number,
      side: 'BUY' | 'SELL' | 'UNKNOWN',
    ) => {
      if (!isTickTimeframe(tab.timeframe) || !Number.isFinite(price) || price <= 0 || !seriesRef.current) {
        return;
      }
      const targetId = tab.instrumentId || tab.symbol;
      const tickRes = tickAggregator.processTick(
        targetId,
        tab.timeframe,
        { price, quantity: qty, timestampMs, side },
        { symbol: tab.symbol, instrumentId: targetId },
      );
      if (!tickRes) return;
      scheduleSecondaryLiveBar(
        { ...tickRes.updatedCandle, instrumentId: targetId },
        tickRes.completedCandle ? { ...tickRes.completedCandle, instrumentId: targetId } : undefined,
      );
    };

    const handleSecondaryStreamEvent = (event: {
      type: string;
      payload?: Record<string, unknown>;
    }) => {
      // Never inject live future ticks into secondary panes during Bar Replay
      if (cancelled || useAppStore.getState().isReplayActive) return;

      if (event.type === 'live_trade_update' && event.payload && isTickTimeframe(tab.timeframe)) {
        const p = event.payload as Record<string, unknown>;
        if (matchesSecondaryInstrument(p.instrumentId, p.symbol)) {
          const price = Number(p.price ?? p.p);
          const qty = Number(p.qty ?? p.quantity ?? p.q ?? 1);
          const ts = Number(p.timestampMs ?? p.ts ?? Date.now());
          const rawSide = String(p.side || p.aggressorSide || '').toUpperCase();
          const side: 'BUY' | 'SELL' | 'UNKNOWN' =
            rawSide === 'BUY' || rawSide === 'SELL' ? rawSide : 'UNKNOWN';
          if (Number.isFinite(price) && price > 0) {
            lastDirectTradeMs = Date.now();
            pushSecondaryTick(
              price,
              Number.isFinite(qty) && qty > 0 ? qty : 1,
              Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
              side,
            );
          }
        }
        return;
      }

      if (event.type === 'live_quote_update' && event.payload && isTickTimeframe(tab.timeframe)) {
        const p = event.payload as Record<string, unknown>;
        if (
          p.skipTickFallback !== true &&
          Date.now() - lastDirectTradeMs > 2_000 &&
          matchesSecondaryInstrument(p.instrumentId, p.symbol)
        ) {
          const price = Number(p.lastPrice ?? p.ltp ?? p.mid ?? p.price);
          const ts = Number(p.timestampMs ?? p.updatedAtMs ?? Date.now());
          if (Number.isFinite(price) && price > 0 && price !== lastQuoteTickPrice) {
            lastQuoteTickPrice = price;
            pushSecondaryTick(price, 1, Number.isFinite(ts) && ts > 0 ? ts : Date.now(), 'UNKNOWN');
          }
        }
        return;
      }

      if (event.type === 'live_candle_update' && event.payload) {
        const payload = event.payload as unknown as {
          instrumentId?: string;
          symbol?: string;
          timeframe?: string;
          candle?: CanonicalCandle;
          completedCandle?: CanonicalCandle;
        };
        const targetId = tab.instrumentId || tab.symbol;
        const matchesInstrument = matchesSecondaryInstrument(payload.instrumentId, payload.symbol);
        if (
          matchesInstrument &&
          isSameTimeframe(payload.timeframe, tab.timeframe) &&
          payload.candle &&
          seriesRef.current
        ) {
          const seriesWin = historicalDataManager.peekSeriesWindow(targetId, tab.timeframe);
          let prevMatching: CanonicalCandle | undefined;
          if (seriesWin?.liveCandle && seriesWin.liveCandle.openTimeMs === payload.candle.openTimeMs) {
            prevMatching = seriesWin.liveCandle;
          } else if (seriesWin && seriesWin.candles.length > 0) {
            // O(1) tail-backward scan instead of scanning 35,000 bars from index 0
            for (let i = seriesWin.candles.length - 1; i >= Math.max(0, seriesWin.candles.length - 6); i--) {
              if (seriesWin.candles[i].openTimeMs === payload.candle.openTimeMs) {
                prevMatching = seriesWin.candles[i];
                break;
              }
            }
          }
          scheduleSecondaryLiveBar(
            mergeCandlePreservingRange(prevMatching, payload.candle),
            payload.completedCandle,
          );
        }
      } else if (event.type === 'candles_reconciled' && event.payload) {
        const payload = event.payload as unknown as {
          instrumentId?: string;
          symbol?: string;
          timeframe?: string;
          candles?: CanonicalCandle[];
        };
        const targetId = tab.instrumentId || tab.symbol;
        const pId = payload.instrumentId || payload.symbol || '';
        const matchesInstrument =
          (pId && isSameInstrumentId(pId, targetId)) ||
          (!payload.instrumentId && payload.symbol === tab.symbol);
        if (
          matchesInstrument &&
          isSameTimeframe(payload.timeframe, tab.timeframe) &&
          Array.isArray(payload.candles) &&
          payload.candles.length > 0 &&
          seriesRef.current
        ) {
          const rec = historicalDataManager.reconcileCandles(targetId, tab.timeframe, payload.candles);
          const existingBars = candlesCacheRef.current;
          let mergedList: CanonicalCandle[];
          if (rec.candles && rec.candles.length >= existingBars.length) {
            mergedList = rec.candles;
          } else if (existingBars.length > 0) {
            // Merge reconciled tail bars into existing slot history by openTimeMs — NEVER wipe full history with a small gap-heal tail!
            const byTime = new Map<number, CanonicalCandle>();
            for (const bar of existingBars) {
              byTime.set(bar.openTimeMs, bar);
            }
            for (const bar of payload.candles) {
              if (isValidCanonicalCandle(bar)) {
                byTime.set(bar.openTimeMs, mergeCandlePreservingRange(byTime.get(bar.openTimeMs), bar));
              }
            }
            mergedList = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
          } else {
            mergedList = rec.candles && rec.candles.length > 0 ? rec.candles : payload.candles;
          }
          const shouldFit = renderedCountRef.current < 5 && mergedList.length >= 5;
          renderSlotData(mergedList, shouldFit);
        }
      }
    };

    const handleRealSecondaryEvent: typeof handleSecondaryStreamEvent = (event) => {
      if (isSimulationModeActive()) return;
      handleSecondaryStreamEvent(event);
    };
    const handleSimSecondaryEvent: typeof handleSecondaryStreamEvent = (event) => {
      if (!isSimulationModeActive()) return;
      handleSecondaryStreamEvent(event);
    };

    const unsubscribeBridge = window.insiderview?.stream?.onEvent
      ? window.insiderview.stream.onEvent(handleRealSecondaryEvent)
      : () => {};
    const unsubscribeCTrader = sharedCTraderChartStream.onStreamEvent(handleRealSecondaryEvent);
    const unsubscribeExnessDirect = sharedExnessDirectChartStream.onStreamEvent(handleRealSecondaryEvent);
    const unsubscribeMt5 = sharedMt5ChartStream.onStreamEvent(handleRealSecondaryEvent);
    const unsubscribeIndianCloud = sharedIndianCloudChartStream.onStreamEvent(handleRealSecondaryEvent);
    const unsubscribeSimulation = sharedSimulationFeedEngine.onStreamEvent(handleSimSecondaryEvent);

    return () => {
      cancelled = true;
      unsubscribeBridge();
      unsubscribeCTrader();
      unsubscribeExnessDirect();
      unsubscribeMt5();
      unsubscribeIndianCloud();
      unsubscribeSimulation();
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id, providerConfigVersion]);

  // Synchronized Multi-Chart Bar Replay: strictly cut/step every secondary pane to the active
  // replay timestamp (with zero future-leak HTF synthesis & auto historical backfill on deep jumps),
  // and restore full live history immediately when exiting Replay.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    if (!isReplayActive) {
      if (wasReplayActiveRef.current) {
        wasReplayActiveRef.current = false;
        lastReplayBackfillCutoffRef.current = null;
        lastReplayEvaluatedKeyRef.current = '';
        lastReplayEvaluatedCutoffRef.current = null;
        removeReplaySymbolCandle(tab.instrumentId, tab.symbol);
        const targetId = tab.instrumentId || tab.symbol;
        const warm = historicalDataManager.peekSeriesWindow(targetId, tab.timeframe)?.candles ?? [];
        const baseFull = replayFullCandlesRef.current;
        const byTime = new Map<number, CanonicalCandle>();
        for (const bar of baseFull) byTime.set(bar.openTimeMs, bar);
        for (const bar of warm) byTime.set(bar.openTimeMs, bar);
        const restored = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        replayFullCandlesRef.current = [];
        if (restored.length > 0) {
          renderSlotData(restored, true);
        }
        // Pull latest live bars formed during Replay so every secondary pane lands on exact live current price
        let cancelledExitRefresh = false;
        void historicalDataManager
          .loadInitialWindow({
            instrumentId: tab.instrumentId,
            symbol: tab.symbol,
            timeframe: tab.timeframe,
            limit: rendererFrameCapController.getProfileBudgets().secondarySlotLimit,
            bypassCache: true,
            staleWhileRevalidate: false,
          })
          .then((res) => {
            if (cancelledExitRefresh || useAppStore.getState().isReplayActive) return;
            if (res?.candles && res.candles.length > 0) {
              renderSlotData(res.candles, true);
            }
          })
          .catch(() => {});
        return () => {
          cancelledExitRefresh = true;
        };
      }
      return;
    }

    // Entering Replay: snapshot full pre-replay candles once so Exit Replay restores cleanly
    if (!wasReplayActiveRef.current) {
      wasReplayActiveRef.current = true;
      const targetId = tab.instrumentId || tab.symbol;
      const warm = historicalDataManager.peekSeriesWindow(targetId, tab.timeframe)?.candles ?? [];
      const seed = candlesCacheRef.current.length >= warm.length ? candlesCacheRef.current : warm;
      if (seed.length > 0) {
        replayFullCandlesRef.current = seed.slice();
      }
    } else if (replayFullCandlesRef.current.length === 0 && candlesCacheRef.current.length > 0) {
      replayFullCandlesRef.current = candlesCacheRef.current.slice();
    }

    if (isReplaySelecting || replayCutoffMs === null || replayCutoffMs <= 0) {
      return;
    }

    const full = replayFullCandlesRef.current;
    const sliced = buildLeakFreeReplaySlice(full, replayCutoffMs);
    const prevCount = renderedCountRef.current;
    if (sliced.length > 0) {
      // Keep the secondary chart pinned in place when the replay cut bar is already visible on screen;
      // only fit/re-frame if the pane had no candles yet or the cut bar is off-screen.
      const curRange = chartRef.current?.timeScale().getVisibleLogicalRange() ?? null;
      const cutIdx = sliced.length - 1;
      const isCutAlreadyVisible =
        prevCount > 0 &&
        curRange !== null &&
        Number.isFinite(curRange.from) &&
        Number.isFinite(curRange.to) &&
        cutIdx >= curRange.from + 1 &&
        cutIdx <= curRange.to - 1;
      const shouldFitViewport = prevCount === 0 || (sliced.length < prevCount && !isCutAlreadyVisible);
      renderSlotData(sliced, shouldFitViewport);

      // Publish 100% real historical CE/PE/secondary candle into the Replay Price Registry.
      // Only trigger SL/TP & Limit fill evaluation on FORWARD steps (never on rewind/cut backward!).
      const latestSliced = sliced[sliced.length - 1];
      if (latestSliced && Number.isFinite(latestSliced.close) && latestSliced.close > 0) {
        publishReplaySymbolCandle(tab.instrumentId, tab.symbol, latestSliced, replayCutoffMs);
        const prevCutoff = lastReplayEvaluatedCutoffRef.current;
        const isForwardStep = prevCutoff !== null && replayCutoffMs > prevCutoff;
        lastReplayEvaluatedCutoffRef.current = replayCutoffMs;
        const evalKey = `${tab.instrumentId}:${latestSliced.openTimeMs}:${latestSliced.close}:${latestSliced.high}:${latestSliced.low}`;
        if (isForwardStep && lastReplayEvaluatedKeyRef.current !== evalKey) {
          lastReplayEvaluatedKeyRef.current = evalKey;
          useAppStore
            .getState()
            .evaluatePaperOrdersAndPositions(latestSliced, latestSliced.openTimeMs, tab.instrumentId || tab.symbol);
        }
      }
    } else {
      removeReplaySymbolCandle(tab.instrumentId, tab.symbol);
      candlesCacheRef.current = [];
      renderedTimeSecsRef.current = [];
      renderedCountRef.current = 0;
      seriesRef.current?.setData([]);
      lineSeriesRef.current?.setData([]);
      setLastPrice(null);
      setLatestCandle(null);
    }

    // If the user jumped further back than this lower-TF pane's currently loaded history, backfill historical
    // bars ending right at replayCutoffMs so the secondary pane stays populated with real candles.
    if (
      sliced.length < 25 &&
      lastReplayBackfillCutoffRef.current !== replayCutoffMs &&
      typeof backendClient.fetchCandles === 'function'
    ) {
      lastReplayBackfillCutoffRef.current = replayCutoffMs;
      let cancelled = false;
      void backendClient
        .fetchCandles({
          instrumentId: tab.instrumentId,
          symbol: tab.symbol,
          timeframe: tab.timeframe,
          endTimeMs: replayCutoffMs + 1,
          limit: 300,
        })
        .then((resp) => {
          if (cancelled || !useAppStore.getState().isReplayActive) return;
          if (!resp?.candles || resp.candles.length === 0) return;
          const byTime = new Map<number, CanonicalCandle>();
          for (const bar of replayFullCandlesRef.current) byTime.set(bar.openTimeMs, bar);
          for (const bar of resp.candles) {
            if (isValidCanonicalCandle(bar)) byTime.set(bar.openTimeMs, bar);
          }
          const mergedFull = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
          replayFullCandlesRef.current = mergedFull;
          const reSliced = buildLeakFreeReplaySlice(mergedFull, replayCutoffMs);
          if (reSliced.length > 0) {
            renderSlotData(reSliced, true);
            const latestBackfilled = reSliced[reSliced.length - 1];
            if (latestBackfilled && Number.isFinite(latestBackfilled.close) && latestBackfilled.close > 0) {
              publishReplaySymbolCandle(tab.instrumentId, tab.symbol, latestBackfilled, replayCutoffMs);
            }
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
  }, [
    isReplayActive,
    isReplaySelecting,
    replayCutoffMs,
    replayStepKey,
    chartReadyVersion,
    tab.instrumentId,
    tab.symbol,
    tab.timeframe,
    renderSlotData,
    buildLeakFreeReplaySlice,
  ]);

  const handleTimeframeChange = useCallback(
    (e: React.MouseEvent, tf: Timeframe) => {
      e.stopPropagation();
      const st = useAppStore.getState();
      if (st.multiChartSync.timeframe) {
        st.setActiveTimeframe(tf);
      } else {
        useAppStore.setState((prev) => {
          const updatedTabs = prev.chartTabs.map((t) =>
            t.id === tab.id ? { ...t, timeframe: tf, title: `${t.symbol} · ${tf}` } : t,
          );
          persistChartTabs(updatedTabs, prev.activeTabId);
          return { chartTabs: updatedTabs };
        });
      }
    },
    [tab.id],
  );

  return (
    <div
      data-testid={`multi-chart-slot-${slotIndex}`}
      data-slot-active={isActive ? 'true' : 'false'}
      onClick={handleSelectSlot}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        border: 'none',
        borderRadius: 0,
        background: slotBgColor,
        cursor: 'pointer',
        boxSizing: 'border-box',
      }}
    >
      {/* Slot Mini Header Bar */}
      <div
        data-testid={`slot-header-${slotIndex}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '4px 8px',
          background: slotHeaderBg,
          borderBottom: isDark ? '1px solid rgba(255, 255, 255, 0.06)' : '1px solid #E0E3EB',
          fontSize: '11px',
          height: '28px',
          boxSizing: 'border-box',
          zIndex: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, overflow: 'hidden' }}>
          <span
            data-testid={`slot-badge-${slotIndex}`}
            style={{
              padding: '1px 5px',
              borderRadius: '3px',
              background: isActive
                ? 'var(--accent-primary, #2962FF)'
                : isDark
                  ? 'rgba(255, 255, 255, 0.12)'
                  : '#e2e8f0',
              color: isActive ? '#FFFFFF' : isDark ? '#FFFFFF' : '#1e293b',
              fontWeight: 600,
              fontSize: '10px',
              letterSpacing: '0.3px',
              flexShrink: 0,
            }}
          >
            #{slotIndex + 1}{isActive ? ' ACTIVE' : ''}
          </span>
          <span style={{ fontWeight: 600, color: isDark ? '#D1D4DC' : '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {tab.symbol}
          </span>
          <InlineOptionStrikeSwitcher
            tabId={tab.id}
            symbol={tab.symbol}
            instrumentId={tab.instrumentId}
            isDark={isDark}
            compact
          />
          <SpotOptionChainSyncPill
            spotSymbol={tab.symbol}
            spotInstrumentId={tab.instrumentId}
            isDark={isDark}
            compact
          />
          <span style={{ color: isDark ? '#787B86' : '#475569', fontSize: '10px', flexShrink: 0 }}>
            {tab.timeframe}
          </span>
          {typeof lastPrice === 'number' && Number.isFinite(lastPrice) && (
            <span
              data-testid={`slot-price-${slotIndex}`}
              style={{
                color:
                  latestCandle && latestCandle.close < latestCandle.open
                    ? chartSettings.bearishColor || '#F23645'
                    : chartSettings.bullishColor || (isDark ? '#089981' : '#047857'),
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                marginLeft: 4,
              }}
            >
              {pricePrefix}{lastPrice.toFixed(slotPrecision)}
            </span>
          )}
          {(() => {
            const slotMarketOpen = isMarketSessionOpen({
              symbol: tab.symbol,
              provider: slotInstrument?.dataProvider ?? '',
              instrumentId: tab.instrumentId || '',
              assetCategory: slotInstrument?.assetCategory,
            });
            const isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
            const isDegradedStream =
              connectionState === 'STARTING' ||
              streamState === 'RECONNECTING' ||
              streamState === 'CONNECTING' ||
              streamState === 'STALLED' ||
              streamState === 'THROTTLED';
            const liveKind = isReplayActive
              ? 'REPLAY'
              : !slotMarketOpen
                ? 'CLOSED'
                : !isOnline
                  ? 'OFFLINE'
                  : isDegradedStream
                    ? streamState === 'THROTTLED'
                      ? 'THROTTLED'
                      : streamState === 'STALLED'
                        ? 'STALLED'
                        : 'SYNC'
                    : hasLiveTick ||
                        connectionState === 'CONNECTED' ||
                        streamState === 'CONNECTED'
                      ? 'LIVE'
                      : 'OFFLINE';
            const dotColor =
              liveKind === 'LIVE'
                ? '#089981'
                : liveKind === 'REPLAY'
                  ? '#2962FF'
                  : liveKind === 'SYNC' || liveKind === 'STALLED' || liveKind === 'THROTTLED'
                    ? '#F59E0B'
                    : liveKind === 'CLOSED'
                      ? '#94A3B8'
                      : '#F23645';
            const textColor =
              liveKind === 'LIVE'
                ? isDark
                  ? '#10B981'
                  : '#047857'
                : liveKind === 'REPLAY'
                  ? '#60A5FA'
                  : liveKind === 'SYNC' || liveKind === 'STALLED' || liveKind === 'THROTTLED'
                    ? '#F59E0B'
                    : isDark
                      ? '#94A3B8'
                      : '#64748B';
            return (
              <span
                data-testid={`slot-live-badge-${slotIndex}`}
                data-live-state={liveKind}
                title={
                  liveKind === 'LIVE'
                    ? `${tab.symbol} ${tab.timeframe} streaming live`
                    : liveKind === 'CLOSED'
                      ? `${tab.symbol} market is currently closed`
                      : liveKind === 'REPLAY'
                        ? 'Bar Replay active'
                        : `Feed status: ${liveKind}`
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  marginLeft: '4px',
                  padding: '1px 5px',
                  borderRadius: '3px',
                  background:
                    liveKind === 'LIVE'
                      ? 'rgba(8, 153, 129, 0.14)'
                      : liveKind === 'REPLAY'
                        ? 'rgba(41, 98, 255, 0.14)'
                        : 'rgba(148, 163, 184, 0.12)',
                  color: textColor,
                  fontSize: '9px',
                  fontWeight: 700,
                  letterSpacing: '0.35px',
                  whiteSpace: 'nowrap',
                }}
              >
                <span
                  className={liveKind === 'LIVE' ? 'secondary-slot-live-dot' : undefined}
                  style={{
                    width: '5px',
                    height: '5px',
                    borderRadius: '50%',
                    backgroundColor: dotColor,
                    display: 'inline-block',
                    flexShrink: 0,
                  }}
                />
                {liveKind}
              </span>
            );
          })()}
          {isReplayActive && !isReplaySelecting && latestCandle && latestCandle.close > 0 && (
            <span
              data-testid={`slot-replay-trade-controls-${slotIndex}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '3px',
                marginLeft: '4px',
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                data-testid={`slot-replay-buy-${slotIndex}`}
                title={`Replay Paper BUY 1 lot ${tab.symbol} @ ${pricePrefix}${latestCandle.close.toFixed(slotPrecision)} (Real historical candle)`}
                onClick={(e) => handleReplaySlotQuickOrder(e, 'BUY')}
                style={{
                  padding: '1px 6px',
                  borderRadius: '3px',
                  border: 'none',
                  backgroundColor: '#059669',
                  color: '#FFFFFF',
                  fontSize: '9.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  lineHeight: 1.4,
                }}
              >
                B
              </button>
              <button
                type="button"
                data-testid={`slot-replay-sell-${slotIndex}`}
                title={`Replay Paper SELL 1 lot ${tab.symbol} @ ${pricePrefix}${latestCandle.close.toFixed(slotPrecision)} (Real historical candle)`}
                onClick={(e) => handleReplaySlotQuickOrder(e, 'SELL')}
                style={{
                  padding: '1px 6px',
                  borderRadius: '3px',
                  border: 'none',
                  backgroundColor: '#E11D48',
                  color: '#FFFFFF',
                  fontSize: '9.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  lineHeight: 1.4,
                }}
              >
                S
              </button>
              {slotReplayPositions.length > 0 && (
                <button
                  type="button"
                  data-testid={`slot-replay-close-${slotIndex}`}
                  title={`Click to Square Off ${slotReplayPositions.length} open replay position(s) on ${tab.symbol} @ ${pricePrefix}${latestCandle.close.toFixed(slotPrecision)}`}
                  onClick={handleReplaySlotCloseAll}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                    padding: '1px 5px',
                    borderRadius: '3px',
                    border: `1px solid ${slotReplayNetPnl >= 0 ? 'rgba(16,185,129,0.45)' : 'rgba(244,63,94,0.45)'}`,
                    backgroundColor: slotReplayNetPnl >= 0 ? 'rgba(16,185,129,0.14)' : 'rgba(244,63,94,0.14)',
                    color: slotReplayNetPnl >= 0 ? '#10B981' : '#FB7185',
                    fontSize: '9.5px',
                    fontWeight: 700,
                    fontVariantNumeric: 'tabular-nums',
                    cursor: 'pointer',
                    lineHeight: 1.4,
                  }}
                >
                  {slotReplayNetPnl >= 0 ? '+' : '-'}
                  {pricePrefix}
                  {Math.abs(slotReplayNetPnl).toFixed(Math.abs(slotReplayNetPnl) >= 100 ? 0 : 1)} ×
                </button>
              )}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          {QUICK_TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={(e) => handleTimeframeChange(e, tf)}
              style={{
                background:
                  tab.timeframe === tf
                    ? 'var(--accent-primary-muted, rgba(41, 98, 255, 0.16))'
                    : 'transparent',
                border:
                  tab.timeframe === tf
                    ? '1px solid var(--accent-primary, #2962FF)'
                    : 'none',
                color:
                  tab.timeframe === tf
                    ? 'var(--accent-primary, #2962FF)'
                    : isDark
                      ? '#787B86'
                      : '#475569',
                borderRadius: '3px',
                padding: '1px 4px',
                fontSize: '10px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {tf}
            </button>
          ))}

          {hasMaximizeHandler && (
            <button
              type="button"
              title="Maximize this chart (1x)"
              onClick={(e) => {
                e.stopPropagation();
                handleMaximizeSlot();
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: isDark ? '#787B86' : '#475569',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                padding: '2px',
                marginLeft: '4px',
              }}
            >
              <Maximize2 size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Chart Canvas Host */}
      <div
        ref={containerRef}
        onDoubleClick={(e) => {
          const chart = chartRef.current;
          const host = containerRef.current;
          if (!chart || !host) return;
          const rect = host.getBoundingClientRect();
          const relX = e.clientX - rect.left;
          const relY = e.clientY - rect.top;
          // Ignore double-clicks on right price scale or bottom time axis
          if (relX > rect.width - 56 || relY > rect.height - 26) return;
          const store = useAppStore.getState();
          store.setActiveChartTab(tab.id);
          const ct = tab.chartType;
          if (
            ct === 'renko' ||
            ct === 'line-break' ||
            ct === 'range-bars' ||
            ct === 'point-and-figure'
          ) {
            store.setSettingsModalOpen(true, ct);
          } else {
            store.setSettingsModalOpen(true, 'symbol');
          }
        }}
        style={{
          flex: 1,
          width: '100%',
          height: 'calc(100% - 28px)',
          position: 'relative',
        }}
      >
        <SecondarySlotCountdownBadge
          chartRef={chartRef}
          seriesRef={seriesRef}
          lineSeriesRef={lineSeriesRef}
          containerRef={containerRef}
          latestCandle={latestCandle}
          symbol={tab.symbol}
          instrumentId={tab.instrumentId || tab.symbol}
          timeframe={tab.timeframe}
          chartType={tab.chartType || 'candlestick'}
          assetCategory={slotInstrument?.assetCategory}
          dataProvider={slotInstrument?.dataProvider}
          bullishColor={slotThemeCandles.bullishColor || '#089981'}
          bearishColor={slotThemeCandles.bearishColor || '#F23645'}
          slotIndex={slotIndex}
          chartReadyVersion={chartReadyVersion}
        />

        {/* Compact Active Indicator Chips with instant Delete (×) on secondary Split panes */}
        {enabledIndicators.length > 0 && (
          <div
            data-testid={`secondary-slot-indicators-${slotIndex}`}
            style={{
              position: 'absolute',
              top: 4,
              left: 6,
              display: 'flex',
              flexWrap: 'wrap',
              gap: 4,
              zIndex: 6,
              pointerEvents: 'none',
              maxWidth: 'calc(100% - 76px)',
            }}
          >
            {enabledIndicators.slice(0, 6).map((ind) => (
              <span
                key={ind.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '1px 5px',
                  borderRadius: 4,
                  backgroundColor: isDark ? 'rgba(15, 23, 42, 0.78)' : 'rgba(255, 255, 255, 0.85)',
                  border: `1px solid ${isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(15, 23, 42, 0.14)'}`,
                  fontSize: 9.5,
                  fontWeight: 600,
                  color: isDark ? '#CBD5E1' : '#334155',
                  pointerEvents: 'auto',
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    backgroundColor: ind.color || '#2962FF',
                    flexShrink: 0,
                  }}
                />
                <span>{ind.name}</span>
                <button
                  type="button"
                  title={`Remove ${ind.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    useAppStore.getState().removeIndicator(ind.id);
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: '0 1px',
                    color: isDark ? '#94A3B8' : '#64748B',
                    cursor: 'pointer',
                    fontSize: 10,
                    lineHeight: 1,
                    fontWeight: 700,
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Lightweight synced read-only drawings overlay (clipped strictly to plot area) */}
        {matchingDrawings.length > 0 && (() => {
          void overlayTick;
          const chart = chartRef.current;
          const ct = tab.chartType || 'candlestick';
          const activeS = ct === 'line' ? lineSeriesRef.current : seriesRef.current;
          if (!chart || !activeS) return null;
          const matching = matchingDrawings;
          const timeSecs = renderedTimeSecsRef.current;
          if (timeSecs.length === 0) return null;
          const ts = chart.timeScale();

          // Resolve exact plot area bounds so drawings NEVER bleed over the right price axis or bottom time axis
          let plotW = 0;
          let plotH = 0;
          try {
            const p0 = chart.paneSize(0);
            if (p0 && p0.width > 0 && p0.height > 0) {
              plotW = p0.width;
              plotH = p0.height;
            }
          } catch {
            // fallback below
          }
          if (plotW <= 0) {
            const tsW = ts.width();
            const hostW = containerRef.current?.clientWidth || 400;
            plotW = tsW > 0 ? tsW : Math.max(80, hostW - 62);
          }
          if (plotH <= 0) {
            const hostH = containerRef.current?.clientHeight || 300;
            plotH = Math.max(60, hostH - 26);
          }

          const fallbackStepSec =
            getNominalTimeframeDurationSec(tab.timeframe) ??
            (timeSecs.length >= 2 ? Math.max(1, timeSecs[timeSecs.length - 1] - timeSecs[timeSecs.length - 2]) : 60);

          // Full interpolation + past/future right-offset extrapolation matching CandlestickChartController
          const resolveX = (tSec: number): number | null => {
            if (!Number.isFinite(tSec)) return null;
            const isLogicalMap = usesLogicalOrderflowTimeMap(ct) && renkoTimeMapRef.current.size > 0;
            if (!isLogicalMap) {
              const direct = ts.timeToCoordinate(tSec as Time);
              if (direct !== null && Number.isFinite(direct)) return direct;
            }
            const len = timeSecs.length;
            const lastIdx = len - 1;
            if (isLogicalMap) {
              const getBrickSec = (idx: number): number => {
                const mapped = renkoTimeMapRef.current.get(timeSecs[idx]);
                return mapped !== undefined ? normalizeLogicalMapSec(mapped) : timeSecs[idx];
              };
              const firstSec = getBrickSec(0);
              const lastSec = getBrickSec(lastIdx);
              const avgStep =
                lastIdx > 0 ? Math.max(fallbackStepSec, (lastSec - firstSec) / lastIdx) : fallbackStepSec;
              if (tSec <= firstSec) {
                const x = ts.logicalToCoordinate(((tSec - firstSec) / Math.max(1, avgStep)) as never);
                return x !== null && Number.isFinite(x) ? x : null;
              }
              if (tSec >= lastSec) {
                const barOff = Math.min(200, (tSec - lastSec) / Math.max(1, avgStep));
                const x = ts.logicalToCoordinate((lastIdx + barOff) as never);
                return x !== null && Number.isFinite(x) ? x : null;
              }
              let lo = 1;
              let hi = lastIdx;
              while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (getBrickSec(mid) < tSec) lo = mid + 1;
                else hi = mid;
              }
              const tRight = getBrickSec(lo);
              const logical =
                tRight === tSec
                  ? lo
                  : lo - 1 + (tSec - getBrickSec(lo - 1)) / Math.max(1, tRight - getBrickSec(lo - 1));
              const x = ts.logicalToCoordinate(logical as never);
              return x !== null && Number.isFinite(x) ? x : null;
            }

            if (tSec <= timeSecs[0]) {
              const barOffset = computeTimeframeBarOffset(timeSecs[0], tSec, tab.timeframe, fallbackStepSec);
              const x = ts.logicalToCoordinate(barOffset as never);
              return x !== null && Number.isFinite(x) ? x : null;
            }
            if (tSec >= timeSecs[lastIdx]) {
              const barOffset = computeTimeframeBarOffset(timeSecs[lastIdx], tSec, tab.timeframe, fallbackStepSec);
              const x = ts.logicalToCoordinate((lastIdx + barOffset) as never);
              return x !== null && Number.isFinite(x) ? x : null;
            }
            let lo = 1;
            let hi = lastIdx;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (timeSecs[mid] < tSec) lo = mid + 1;
              else hi = mid;
            }
            const logical =
              timeSecs[lo] === tSec
                ? lo
                : lo - 1 + (tSec - timeSecs[lo - 1]) / Math.max(1, timeSecs[lo] - timeSecs[lo - 1]);
            const x = ts.logicalToCoordinate(logical as never);
            return x !== null && Number.isFinite(x) ? x : null;
          };

          const extendLineSegment = (
            x1: number,
            y1: number,
            x2: number,
            y2: number,
            extLeft: boolean,
            extRight: boolean,
          ): { ax1: number; ay1: number; ax2: number; ay2: number } => {
            let ax1 = x1;
            let ay1 = y1;
            let ax2 = x2;
            let ay2 = y2;
            const dx = x2 - x1;
            const dy = y2 - y1;
            if (Math.abs(dx) < 1e-6) {
              if (extLeft) ay1 = dy >= 0 ? 0 : plotH;
              if (extRight) ay2 = dy >= 0 ? plotH : 0;
              return { ax1, ay1, ax2, ay2 };
            }
            const slope = dy / dx;
            const yMinBound = -2000;
            const yMaxBound = plotH + 2000;
            const clampYEnd = (fromX: number, fromY: number, toX: number, toY: number) => {
              if (toY >= yMinBound && toY <= yMaxBound) return { x: toX, y: toY };
              const clampedY = toY < yMinBound ? yMinBound : yMaxBound;
              const spanY = toY - fromY;
              if (Math.abs(spanY) < 1e-6) return { x: toX, y: clampedY };
              return { x: fromX + (toX - fromX) * ((clampedY - fromY) / spanY), y: clampedY };
            };
            if (extRight) {
              const targetX = dx >= 0 ? plotW + 20 : -20;
              const c = clampYEnd(x1, y1, targetX, y1 + slope * (targetX - x1));
              ax2 = c.x;
              ay2 = c.y;
            }
            if (extLeft) {
              const targetX = dx >= 0 ? -20 : plotW + 20;
              const c = clampYEnd(x2, y2, targetX, y1 + slope * (targetX - x1));
              ax1 = c.x;
              ay1 = c.y;
            }
            return { ax1, ay1, ax2, ay2 };
          };

          return (
            <svg
              data-testid={`secondary-slot-drawings-${slotIndex}`}
              width={plotW}
              height={plotH}
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: `${plotW}px`,
                height: `${plotH}px`,
                pointerEvents: 'none',
                zIndex: 6,
                overflow: 'hidden',
              }}
            >
              {matching.map((d) => {
                const col = d.color || '#2962FF';
                const lw = Math.max(1, d.lineWidth || 1.5);
                const strokeOp = typeof d.opacity === 'number' ? Math.max(0.05, Math.min(1, d.opacity)) : 1;
                const dash =
                  d.lineStyle === 'dashed' ? '5 4' : d.lineStyle === 'dotted' ? '2 3' : undefined;

                if (d.tool === 'hline' || d.tool === 'hray') {
                  const y = activeS.priceToCoordinate(d.points[0].price);
                  if (y === null || !Number.isFinite(y)) return null;
                  const anchorX = resolveX(d.points[0].timeSec) ?? 0;
                  const xStart = d.tool === 'hray' && !d.extendLeft ? Math.max(-20, anchorX) : 0;
                  const xEnd = d.tool === 'hray' && d.extendRight === false && d.extendLeft ? Math.min(plotW + 20, anchorX) : plotW;
                  return (
                    <line
                      key={d.id}
                      x1={xStart}
                      x2={xEnd}
                      y1={y}
                      y2={y}
                      stroke={col}
                      strokeOpacity={strokeOp}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }

                if (d.tool === 'vline') {
                  const x = resolveX(d.points[0].timeSec);
                  if (x === null) return null;
                  return (
                    <line
                      key={d.id}
                      x1={x}
                      x2={x}
                      y1={0}
                      y2={plotH}
                      stroke={col}
                      strokeOpacity={strokeOp}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }

                if (d.tool === 'crossLine') {
                  const x = resolveX(d.points[0].timeSec);
                  const y = activeS.priceToCoordinate(d.points[0].price);
                  if (x === null && y === null) return null;
                  return (
                    <g key={d.id}>
                      {y !== null && (
                        <line x1={0} x2={plotW} y1={y} y2={y} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />
                      )}
                      {x !== null && (
                        <line x1={x} x2={x} y1={0} y2={plotH} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />
                      )}
                    </g>
                  );
                }

                if (d.tool === 'text') {
                  const x = resolveX(d.points[0].timeSec);
                  const y = activeS.priceToCoordinate(d.points[0].price);
                  if (x === null || y === null) return null;
                  return (
                    <text
                      key={d.id}
                      x={x}
                      y={y}
                      fill={d.textColor || col}
                      fontSize={Math.max(10, Math.min(18, d.fontSize || 12))}
                      fontWeight={d.fontBold ? 700 : 500}
                    >
                      {d.text || 'Text'}
                    </text>
                  );
                }

                if (d.tool === 'anchoredText') {
                  const ax = Math.max(0.02, Math.min(0.98, d.anchorXRatio ?? 0.5)) * plotW;
                  const ay = Math.max(0.02, Math.min(0.98, d.anchorYRatio ?? 0.25)) * plotH;
                  const txt = d.text?.trim() || 'Anchored Note';
                  const fs = Math.max(10, Math.min(16, d.fontSize || 12));
                  const bw = Math.max(58, txt.length * fs * 0.62 + 18);
                  const bh = Math.max(22, fs + 10);
                  return (
                    <g key={d.id}>
                      <rect x={ax - bw * 0.5} y={ay - bh * 0.5} width={bw} height={bh} rx={5} fill={d.fillColor || '#131B2E'} fillOpacity={d.fillOpacity ?? 0.86} stroke={col} strokeWidth={1.1} />
                      <text x={ax} y={ay + 0.5} fill={d.textColor || '#FFFFFF'} fontSize={fs} fontWeight={700} textAnchor="middle" dominantBaseline="central">{txt}</text>
                    </g>
                  );
                }

                if (d.tool === 'comment' || d.tool === 'priceLabel' || d.tool === 'flagMark') {
                  const x = resolveX(d.points[0].timeSec);
                  const y = activeS.priceToCoordinate(d.points[0].price);
                  if (x === null || y === null) return null;
                  if (d.tool === 'flagMark') {
                    return (
                      <g key={d.id}>
                        <line x1={x} y1={y} x2={x} y2={y - 24} stroke={col} strokeWidth={1.6} />
                        <polygon points={`${x},${y - 24} ${x + 17},${y - 18.5} ${x},${y - 13}`} fill={d.fillColor || col} fillOpacity={strokeOp} />
                      </g>
                    );
                  }
                  const txt = d.tool === 'priceLabel'
                    ? `${d.points[0].price.toFixed(slotPrecision)}${d.text?.trim() ? ` · ${d.text.trim()}` : ''}`
                    : d.text?.trim() || 'Comment';
                  const bw = Math.max(56, txt.length * 6.8 + 14);
                  return (
                    <g key={d.id}>
                      <rect x={d.tool === 'priceLabel' ? x + 8 : x - bw * 0.3} y={y - (d.tool === 'priceLabel' ? 10 : 28)} width={bw} height={20} rx={4} fill={d.fillColor || col} fillOpacity={0.92} />
                      <text x={(d.tool === 'priceLabel' ? x + 8 : x - bw * 0.3) + bw * 0.5} y={y - (d.tool === 'priceLabel' ? 0 : 18)} fill={d.textColor || '#FFFFFF'} fontSize={10.5} fontWeight={700} textAnchor="middle" dominantBaseline="central">{txt}</text>
                    </g>
                  );
                }

                if ((d.tool === 'note' || d.tool === 'priceNote' || d.tool === 'callout') && d.points.length >= 2) {
                  const x1 = resolveX(d.points[0].timeSec);
                  const y1 = activeS.priceToCoordinate(d.points[0].price);
                  const x2 = resolveX(d.points[1].timeSec);
                  const y2 = activeS.priceToCoordinate(d.points[1].price);
                  if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
                  const txt = d.tool === 'priceNote'
                    ? `${d.points[0].price.toFixed(slotPrecision)}${d.text?.trim() ? ` · ${d.text.trim()}` : ''}`
                    : d.text?.trim() || (d.tool === 'callout' ? 'Callout' : 'Note');
                  const bw = Math.max(60, txt.length * 6.8 + 16);
                  return (
                    <g key={d.id}>
                      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={col} strokeOpacity={strokeOp} strokeWidth={1.3} strokeDasharray={dash} />
                      <circle cx={x1} cy={y1} r={3.5} fill={col} />
                      <rect x={x2 - bw * 0.5} y={y2 - 11} width={bw} height={22} rx={5} fill={d.fillColor || '#131B2E'} fillOpacity={0.92} stroke={col} strokeWidth={1.2} />
                      <text x={x2} y={y2 + 0.5} fill={d.textColor || '#FFFFFF'} fontSize={10.5} fontWeight={700} textAnchor="middle" dominantBaseline="central">{txt}</text>
                    </g>
                  );
                }

                if (d.tool === 'arrowMarkUp' || d.tool === 'arrowMarkDown') {
                  const x = resolveX(d.points[0].timeSec);
                  const y = activeS.priceToCoordinate(d.points[0].price);
                  if (x === null || y === null) return null;
                  const isUp = d.tool === 'arrowMarkUp';
                  const poly = isUp
                    ? `${x},${y} ${x + 8},${y + 9} ${x + 3.5},${y + 9} ${x + 3.5},${y + 18} ${x - 3.5},${y + 18} ${x - 3.5},${y + 9} ${x - 8},${y + 9}`
                    : `${x},${y} ${x + 8},${y - 9} ${x + 3.5},${y - 9} ${x + 3.5},${y - 18} ${x - 3.5},${y - 18} ${x - 3.5},${y - 9} ${x - 8},${y - 9}`;
                  return <polygon key={d.id} points={poly} fill={col} fillOpacity={strokeOp} />;
                }

                if ((d.tool === 'brush' || d.tool === 'highlighter' || d.tool === 'path' || d.tool === 'polyline') && d.points.length >= 2) {
                  const coords: string[] = [];
                  for (const pt of d.points) {
                    const px = resolveX(pt.timeSec);
                    const py = activeS.priceToCoordinate(pt.price);
                    if (px !== null && py !== null && Number.isFinite(px) && Number.isFinite(py)) {
                      coords.push(`${px.toFixed(1)},${py.toFixed(1)}`);
                    }
                  }
                  if (coords.length < 2) return null;
                  const isHl = d.tool === 'highlighter';
                  const isClosed = d.tool === 'polyline' && coords.length >= 3 && Boolean(d.showFill);
                  if (isClosed) {
                    return (
                      <polygon
                        key={d.id}
                        points={coords.join(' ')}
                        fill={d.fillColor || col}
                        fillOpacity={typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.18}
                        stroke={col}
                        strokeOpacity={strokeOp}
                        strokeWidth={lw}
                        strokeDasharray={dash}
                        strokeLinejoin="round"
                      />
                    );
                  }
                  return (
                    <polyline
                      key={d.id}
                      points={coords.join(' ')}
                      fill="none"
                      stroke={col}
                      strokeOpacity={isHl ? Math.min(0.6, strokeOp) : strokeOp}
                      strokeWidth={isHl ? Math.max(10, lw * 6) : lw}
                      strokeDasharray={isHl ? undefined : dash}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  );
                }

                if (d.tool === 'barsPattern' && d.points.length >= 2) {
                  const isLogSlot = activeS.priceScale().options().mode === PriceScaleMode.Logarithmic;
                  const pt2 = d.points[2] ?? d.points[1];
                  const anchorX = resolveX(pt2.timeSec);
                  const clones = buildBarsPatternClones(candlesCacheRef.current, d.points[0], d.points[1], pt2, isLogSlot);
                  if (clones.length === 0) return null;
                  const slotCandles = candlesCacheRef.current;
                  const stepSec =
                    slotCandles.length >= 2
                      ? Math.max(1, Math.round((slotCandles[slotCandles.length - 1].openTimeMs - slotCandles[slotCandles.length - 2].openTimeMs) / 1000))
                      : 900;
                  const rawXs = clones.map((b) => resolveX(b.timeSec));
                  let barStepPx = 7;
                  for (let i = 1; i < rawXs.length; i += 1) {
                    if (rawXs[i] !== null && rawXs[i - 1] !== null && rawXs[i]! - rawXs[i - 1]! > 0.5) {
                      barStepPx = rawXs[i]! - rawXs[i - 1]!;
                      break;
                    }
                  }
                  const baseT = clones[0].timeSec;
                  return (
                    <g key={d.id} opacity={strokeOp}>
                      {clones.map((b, i) => {
                        const bx =
                          rawXs[i] !== null
                            ? rawXs[i]!
                            : anchorX !== null
                              ? anchorX + ((b.timeSec - baseT) / stepSec) * barStepPx
                              : null;
                        const yO = activeS.priceToCoordinate(b.open);
                        const yH = activeS.priceToCoordinate(b.high);
                        const yL = activeS.priceToCoordinate(b.low);
                        const yC = activeS.priceToCoordinate(b.close);
                        if (bx === null || yO === null || yH === null || yL === null || yC === null) return null;
                        if (bx < -20 || bx > plotW + 20) return null;
                        const cCol = b.isBullish ? '#089981' : '#F23645';
                        return (
                          <g key={i}>
                            <line x1={bx} y1={yH} x2={bx} y2={yL} stroke={cCol} strokeWidth={1} />
                            <rect x={bx - 2.5} y={Math.min(yO, yC)} width={5} height={Math.max(1.5, Math.abs(yC - yO))} fill={cCol} fillOpacity={0.65} />
                          </g>
                        );
                      })}
                    </g>
                  );
                }

                if (d.points.length >= 2) {
                  const isVertTimeTool = d.tool === 'fibTimeZone' || d.tool === 'cyclicLines';
                  const x1 = resolveX(d.points[0].timeSec);
                  const y1Raw = activeS.priceToCoordinate(d.points[0].price);
                  const x2 = resolveX(d.points[1].timeSec);
                  const y2Raw = activeS.priceToCoordinate(d.points[1].price);
                  const y1 = y1Raw ?? (isVertTimeTool ? plotH * 0.5 : null);
                  const y2 = y2Raw ?? (isVertTimeTool ? plotH * 0.5 : null);
                  if (x1 === null || y1 === null || x2 === null || y2 === null) return null;

                  if (d.tool === 'rectangle' || d.tool === 'measure' || d.tool === 'dateRange') {
                    const extAll = Boolean(d.extendAll);
                    const leftX = extAll || d.extendLeft ? 0 : Math.min(x1, x2);
                    const rightX = extAll || d.extendRight ? plotW : Math.max(x1, x2);
                    const topY = d.extendTop ? 0 : Math.min(y1, y2);
                    const botY = d.extendBottom ? plotH : Math.max(y1, y2);
                    const rectW = Math.max(1, rightX - leftX);
                    const rectH = Math.max(1, botY - topY);
                    const fillCol = d.fillColor || col;
                    const fillOp =
                      d.showFill === false
                        ? 0
                        : typeof d.fillOpacity === 'number'
                          ? Math.max(0, Math.min(1, d.fillOpacity))
                          : 0.16;
                    const midY = (topY + botY) / 2;
                    return (
                      <g key={d.id}>
                        <rect
                          x={leftX}
                          y={topY}
                          width={rectW}
                          height={rectH}
                          fill={fillCol}
                          fillOpacity={fillOp}
                          stroke={col}
                          strokeOpacity={strokeOp}
                          strokeWidth={lw}
                          strokeDasharray={dash}
                        />
                        {d.showMiddleLine && (
                          <line
                            x1={leftX}
                            x2={leftX + rectW}
                            y1={midY}
                            y2={midY}
                            stroke={col}
                            strokeOpacity={strokeOp * 0.75}
                            strokeWidth={1}
                            strokeDasharray="4 3"
                          />
                        )}
                        {d.showText !== false && d.text && (
                          <text
                            x={leftX + rectW / 2}
                            y={topY + rectH / 2 + 4}
                            textAnchor="middle"
                            fill={d.textColor || col}
                            fontSize={Math.max(10, Math.min(15, d.fontSize || 11))}
                            fontWeight={d.fontBold ? 700 : 500}
                          >
                            {d.text}
                          </text>
                        )}
                      </g>
                    );
                  }

                  if (d.tool === 'fibRetracement') {
                    const pStart = d.points[0].price;
                    const pEnd = d.points[1].price;
                    const isLogS = activeS.priceScale().options().mode === PriceScaleMode.Logarithmic;
                    const levels = (d.fibLevels && d.fibLevels.length > 0 ? d.fibLevels : DEFAULT_FIB_LEVELS).filter(
                      (lvl) => lvl.enabled,
                    );
                    const lx = d.extendLeft ? 0 : Math.min(x1, x2);
                    const rx = d.extendRight ? plotW : Math.max(x1, x2);
                    return (
                      <g key={d.id}>
                        <line
                          x1={x1}
                          y1={y1}
                          x2={x2}
                          y2={y2}
                          stroke={col}
                          strokeOpacity={0.45}
                          strokeWidth={1}
                          strokeDasharray="3 3"
                        />
                        {levels.map((lvl) => {
                          const lvlPrice = d.fibReverse
                            ? computeFibLevelPrice(pStart, pEnd, lvl.ratio, isLogS)
                            : computeFibLevelPrice(pEnd, pStart, lvl.ratio, isLogS);
                          if (lvlPrice === null) return null;
                          const ly = activeS.priceToCoordinate(lvlPrice);
                          if (ly === null || !Number.isFinite(ly)) return null;
                          const lvlColor = d.fibUnicolor ? d.fibUnicolorColor || col : lvl.color;
                          return (
                            <g key={lvl.id}>
                              <line
                                x1={lx}
                                x2={rx}
                                y1={ly}
                                y2={ly}
                                stroke={lvlColor}
                                strokeOpacity={strokeOp * 0.9}
                                strokeWidth={lvl.lineWidth || 1}
                                strokeDasharray={
                                  lvl.lineStyle === 'dashed'
                                    ? '5 4'
                                    : lvl.lineStyle === 'dotted'
                                      ? '2 3'
                                      : undefined
                                }
                              />
                              {d.fibShowLevels !== false && (
                                <text
                                  x={Math.max(4, lx + 4)}
                                  y={ly - 2}
                                  fill={lvlColor}
                                  fontSize={9.5}
                                  fontWeight={600}
                                >
                                  {lvl.ratio}
                                </text>
                              )}
                            </g>
                          );
                        })}
                      </g>
                    );
                  }

                  if (
                    d.tool === 'trendFibExtension' ||
                    d.tool === 'fibChannel' ||
                    d.tool === 'gannBox' ||
                    d.tool === 'fibTimeZone' ||
                    d.tool === 'gannFan'
                  ) {
                    const isLogS = activeS.priceScale().options().mode === PriceScaleMode.Logarithmic;
                    const levels = (
                      d.fibLevels && d.fibLevels.length > 0 ? d.fibLevels : cloneDefaultLevelsForTool(d.tool)
                    ).filter((lvl) => lvl.enabled);
                    const isRev = Boolean(d.fibReverse);

                    if (d.tool === 'trendFibExtension' && d.points.length >= 3) {
                      const x3 = resolveX(d.points[2].timeSec);
                      const y3 = activeS.priceToCoordinate(d.points[2].price);
                      if (x3 === null || y3 === null) return null;
                      const lx = d.extendLeft ? 0 : x3;
                      const rx = d.extendRight !== false ? plotW : Math.max(x3 + 80, x2);
                      return (
                        <g key={d.id}>
                          <polyline
                            points={`${x1},${y1} ${x2},${y2} ${x3},${y3}`}
                            fill="none"
                            stroke={col}
                            strokeOpacity={0.5}
                            strokeWidth={1}
                            strokeDasharray="3 3"
                          />
                          {levels.map((lvl) => {
                            const pr = computeTrendFibExtPrice(
                              d.points[0].price,
                              d.points[1].price,
                              d.points[2].price,
                              lvl.ratio,
                              isRev,
                              isLogS,
                            );
                            if (pr === null) return null;
                            const ly = activeS.priceToCoordinate(pr);
                            if (ly === null || !Number.isFinite(ly)) return null;
                            const c = d.fibUnicolor ? d.fibUnicolorColor || col : lvl.color;
                            return (
                              <g key={lvl.id}>
                                <line x1={lx} x2={rx} y1={ly} y2={ly} stroke={c} strokeOpacity={strokeOp * 0.9} strokeWidth={lvl.lineWidth || 1} />
                                {d.fibShowLevels !== false && (
                                  <text x={Math.max(4, lx + 4)} y={ly - 2} fill={c} fontSize={9} fontWeight={600}>
                                    {lvl.ratio}
                                  </text>
                                )}
                              </g>
                            );
                          })}
                        </g>
                      );
                    }

                    if (d.tool === 'fibChannel' && d.points.length >= 3) {
                      return (
                        <g key={d.id}>
                          {levels.map((lvl) => {
                            const prices = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], lvl.ratio, isRev, isLogS);
                            if (!prices) return null;
                            const cy0 = activeS.priceToCoordinate(prices.pr0);
                            const cy1 = activeS.priceToCoordinate(prices.pr1);
                            if (cy0 === null || cy1 === null) return null;
                            const seg = clipLineSegmentToRect(x1, cy0, x2, cy1, Boolean(d.extendLeft), Boolean(d.extendRight), -6, -6, plotW + 6, plotH + 6);
                            if (!seg) return null;
                            const c = d.fibUnicolor ? d.fibUnicolorColor || col : lvl.color;
                            return (
                              <line
                                key={lvl.id}
                                x1={seg.sx}
                                y1={seg.sy}
                                x2={seg.ex}
                                y2={seg.ey}
                                stroke={c}
                                strokeOpacity={strokeOp * 0.9}
                                strokeWidth={lvl.lineWidth || 1}
                              />
                            );
                          })}
                        </g>
                      );
                    }

                    if (d.tool === 'gannBox') {
                      const bxL = Math.min(x1, x2);
                      const bxR = Math.max(x1, x2);
                      const byT = Math.min(y1, y2);
                      const byB = Math.max(y1, y2);
                      const timeLvls = (
                        d.gannTimeLevels && d.gannTimeLevels.length > 0 ? d.gannTimeLevels : cloneDefaultGannTimeLevels()
                      ).filter((lvl) => lvl.enabled);
                      return (
                        <g key={d.id}>
                          {d.showMiddleLine !== false && (
                            <>
                              <line x1={bxL} y1={byT} x2={bxR} y2={byB} stroke={col} strokeOpacity={0.45} strokeWidth={1} strokeDasharray="3 3" />
                              <line x1={bxL} y1={byB} x2={bxR} y2={byT} stroke={col} strokeOpacity={0.45} strokeWidth={1} strokeDasharray="3 3" />
                            </>
                          )}
                          {levels.map((lvl) => {
                            const pr = isRev
                              ? computeFibLevelPrice(d.points[0].price, d.points[1].price, lvl.ratio, isLogS)
                              : computeFibLevelPrice(d.points[1].price, d.points[0].price, lvl.ratio, isLogS);
                            if (pr === null) return null;
                            const ly = activeS.priceToCoordinate(pr);
                            if (ly === null) return null;
                            const c = d.fibUnicolor ? d.fibUnicolorColor || col : lvl.color;
                            return <line key={lvl.id} x1={d.extendLeft ? 0 : bxL} x2={d.extendRight ? plotW : bxR} y1={ly} y2={ly} stroke={c} strokeOpacity={strokeOp * 0.9} strokeWidth={lvl.lineWidth || 1} />;
                          })}
                          {timeLvls.map((lvl) => {
                            const tx = bxL + (bxR - bxL) * lvl.ratio;
                            const c = d.fibUnicolor ? d.fibUnicolorColor || col : lvl.color;
                            return <line key={lvl.id} x1={tx} x2={tx} y1={byT} y2={byB} stroke={c} strokeOpacity={strokeOp * 0.9} strokeWidth={lvl.lineWidth || 1} />;
                          })}
                        </g>
                      );
                    }

                    if (d.tool === 'fibTimeZone') {
                      const rawDx = x2 - x1;
                      const dx = Math.abs(rawDx) < 0.5 ? (rawDx < 0 ? -1 : 1) : rawDx;
                      const dir = isRev ? -1 : 1;
                      return (
                        <g key={d.id}>
                          {levels.map((lvl) => {
                            const tx = x1 + dx * lvl.ratio * dir;
                            if (tx < -10 || tx > plotW + 10) return null;
                            const c = d.fibUnicolor ? d.fibUnicolorColor || col : lvl.color;
                            return (
                              <g key={lvl.id}>
                                <line x1={tx} x2={tx} y1={0} y2={plotH} stroke={c} strokeOpacity={strokeOp * 0.9} strokeWidth={lvl.lineWidth || 1} />
                                {d.fibShowLevels !== false && (
                                  <text x={tx + 3} y={plotH - 6} fill={c} fontSize={9}>
                                    {lvl.ratio}
                                  </text>
                                )}
                              </g>
                            );
                          })}
                        </g>
                      );
                    }

                    if (d.tool === 'gannFan') {
                      const dx = x2 - x1;
                      const dy = (y2 - y1) * (isRev ? -1 : 1);
                      return (
                        <g key={d.id}>
                          {levels.map((lvl) => {
                            if (lvl.ratio <= 0) return null;
                            const seg = clipRayToRect(x1, y1, dx, dy * lvl.ratio, -4, -4, plotW + 4, plotH + 4);
                            if (!seg) return null;
                            const c = d.fibUnicolor ? d.fibUnicolorColor || col : lvl.color;
                            return (
                              <g key={lvl.id}>
                                <line x1={seg.sx} y1={seg.sy} x2={seg.ex} y2={seg.ey} stroke={c} strokeOpacity={strokeOp * 0.9} strokeWidth={lvl.lineWidth || 1} />
                                {d.fibShowLevels !== false && (
                                  <text x={seg.sx + (seg.ex - seg.sx) * 0.78} y={seg.sy + (seg.ey - seg.sy) * 0.78 - 3} fill={c} fontSize={8.5}>
                                    {formatGannFanRatioLabel(lvl.ratio)}
                                  </text>
                                )}
                              </g>
                            );
                          })}
                        </g>
                      );
                    }
                  }

                  if (isPatternWaveCycleTool(d.tool)) {
                    const isLogS = activeS.priceScale().options().mode === PriceScaleMode.Logarithmic;
                    const fillCol = d.fillColor || col;
                    const fillOp = d.showFill === false ? 0 : typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.16;

                    if (d.tool === 'cyclicLines') {
                      const rawStep = Math.abs(x2 - x1);
                      const stepPx = rawStep < 6 ? 6 : rawStep;
                      const anchorX = Math.min(x1, x2);
                      const kStart = Math.ceil((0 - anchorX) / stepPx);
                      const kEnd = Math.floor((plotW - anchorX) / stepPx);
                      const count = kEnd - kStart + 1;
                      const stride = count > 120 ? Math.ceil(count / 120) : 1;
                      const lines: number[] = [];
                      for (let k = kStart; k <= kEnd; k += stride) {
                        const lx = anchorX + k * stepPx;
                        if (lx >= -2 && lx <= plotW + 2) lines.push(lx);
                      }
                      return (
                        <g key={d.id}>
                          {lines.map((lx, idx) => (
                            <line key={idx} x1={lx} x2={lx} y1={0} y2={plotH} stroke={col} strokeOpacity={strokeOp * 0.85} strokeWidth={lw} strokeDasharray={dash} />
                          ))}
                        </g>
                      );
                    }

                    const ptsXY: Array<{ x: number; y: number }> = [];
                    for (let i = 0; i < d.points.length; i += 1) {
                      const px = resolveX(d.points[i].timeSec);
                      const py = activeS.priceToCoordinate(d.points[i].price);
                      if (px === null || py === null) return null;
                      ptsXY.push({ x: px, y: py });
                    }
                    const poly = ptsXY.map((p) => `${p.x},${p.y}`).join(' ');
                    const deg: ElliottWaveDegree = d.elliottDegree || 'primary';
                    let neck: { sx: number; sy: number; ex: number; ey: number } | null = null;
                    if (d.tool === 'headAndShoulders' && d.showMiddleLine !== false && ptsXY.length >= 5) {
                      const nL = ptsXY[2];
                      const nR = ptsXY[4];
                      const dxN = nR.x - nL.x;
                      if (Math.abs(dxN) > 0.5) {
                        const sl = (nR.y - nL.y) / dxN;
                        const sx0 = Math.min(ptsXY[0].x, nL.x, ptsXY[ptsXY.length - 1].x) - 8;
                        const ex0 = Math.max(ptsXY[0].x, nR.x, ptsXY[ptsXY.length - 1].x) + 8;
                        neck = clipLineSegmentToRect(sx0, nL.y + sl * (sx0 - nL.x), ex0, nL.y + sl * (ex0 - nL.x), Boolean(d.extendLeft), Boolean(d.extendRight), -4, -4, plotW + 4, plotH + 4);
                      }
                    }
                    const lbls =
                      d.tool === 'xabcdPattern'
                        ? ['X', 'A', 'B', 'C', 'D']
                        : d.tool === 'abcdPattern' || d.tool === 'trianglePattern'
                          ? ['A', 'B', 'C', 'D']
                          : d.tool === 'headAndShoulders'
                            ? ['', 'LS', '', 'Head', '', 'RS', '']
                            : ptsXY.map((_, idx) => formatElliottWaveLabel(d.tool as 'elliottImpulse' | 'elliottCorrection', idx, deg));
                    const abXa =
                      d.tool === 'xabcdPattern' && d.points.length >= 3
                        ? computeHarmonicLegRatio(d.points[0].price, d.points[1].price, d.points[1].price, d.points[2].price, isLogS)
                        : null;
                    return (
                      <g key={d.id}>
                        {fillOp > 0 && ptsXY.length >= 3 && (d.tool === 'xabcdPattern' || d.tool === 'headAndShoulders' || d.tool === 'abcdPattern' || d.tool === 'trianglePattern') && (
                          <polygon points={`${ptsXY[0].x},${ptsXY[0].y} ${ptsXY[1].x},${ptsXY[1].y} ${ptsXY[2].x},${ptsXY[2].y}`} fill={fillCol} fillOpacity={fillOp} stroke="none" />
                        )}
                        {fillOp > 0 && ptsXY.length >= 5 && (d.tool === 'xabcdPattern' || d.tool === 'headAndShoulders') && (
                          <polygon points={`${ptsXY[2].x},${ptsXY[2].y} ${ptsXY[3].x},${ptsXY[3].y} ${ptsXY[4].x},${ptsXY[4].y}`} fill={fillCol} fillOpacity={fillOp} stroke="none" />
                        )}
                        {fillOp > 0 && ptsXY.length >= 4 && (d.tool === 'abcdPattern' || d.tool === 'trianglePattern') && (
                          <polygon points={`${ptsXY[1].x},${ptsXY[1].y} ${ptsXY[2].x},${ptsXY[2].y} ${ptsXY[3].x},${ptsXY[3].y}`} fill={fillCol} fillOpacity={fillOp} stroke="none" />
                        )}
                        {d.tool === 'trianglePattern' && ptsXY.length >= 3 && (
                          <line x1={ptsXY[0].x} y1={ptsXY[0].y} x2={ptsXY[2].x} y2={ptsXY[2].y} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} />
                        )}
                        {d.tool === 'trianglePattern' && ptsXY.length >= 4 && (
                          <line x1={ptsXY[1].x} y1={ptsXY[1].y} x2={ptsXY[3].x} y2={ptsXY[3].y} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} />
                        )}
                        {neck && <line x1={neck.sx} y1={neck.sy} x2={neck.ex} y2={neck.ey} stroke={col} strokeOpacity={strokeOp} strokeWidth={Math.max(1.4, lw)} strokeDasharray="5 3" />}
                        {!((d.tool === 'elliottImpulse' || d.tool === 'elliottCorrection') && d.showMiddleLine === false) && (
                          <polyline points={poly} fill="none" stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />
                        )}
                        {d.showStats !== false &&
                          ptsXY.map((p, idx) =>
                            lbls[idx] && p.x >= -14 && p.x <= plotW + 14 && p.y >= -14 && p.y <= plotH + 14 ? (
                              <text key={idx} x={p.x} y={p.y - 6} textAnchor="middle" fill={d.textColor || col} fontSize={9.5} fontWeight={700}>
                                {lbls[idx]}
                              </text>
                            ) : null,
                          )}
                        {d.showStats !== false && abXa !== null && ptsXY.length >= 3 && (
                          <text x={(ptsXY[0].x + ptsXY[2].x) * 0.5} y={(ptsXY[0].y + ptsXY[2].y) * 0.5} textAnchor="middle" fill={col} fontSize={8.5} fontWeight={600}>
                            {abXa.toFixed(3)}
                          </text>
                        )}
                      </g>
                    );
                  }

                  if (isShapeArrowBrushTool(d.tool)) {
                    const fillCol = d.fillColor || col;
                    const fillOp = d.showFill === false ? 0 : typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.18;
                    if (d.tool === 'circle') {
                      const r = Math.max(2, Math.hypot(x2 - x1, y2 - y1));
                      return <circle key={d.id} cx={x1} cy={y1} r={r} fill={fillCol} fillOpacity={fillOp} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />;
                    }
                    if (d.tool === 'arrow' || d.tool === 'arrowMarker') {
                      const dx = x2 - x1;
                      const dy = y2 - y1;
                      const len = Math.hypot(dx, dy);
                      if (len < 1) return null;
                      const ux = dx / len;
                      const uy = dy / len;
                      const nx = -uy;
                      const ny = ux;
                      const hl = d.tool === 'arrowMarker' ? 14 : 10;
                      const hw = d.tool === 'arrowMarker' ? 7 : 4.5;
                      const seg =
                        d.tool === 'arrow'
                          ? clipLineSegmentToRect(x1, y1, x2, y2, Boolean(d.extendLeft), Boolean(d.extendRight), -8, -8, plotW + 8, plotH + 8)
                          : { sx: x1, sy: y1, ex: x2, ey: y2 };
                      if (!seg) return null;
                      const endHead =
                        d.tool === 'arrowMarker' || d.arrowEnd !== false
                          ? `${x2},${y2} ${x2 - ux * hl + nx * hw},${y2 - uy * hl + ny * hw} ${x2 - ux * hl - nx * hw},${y2 - uy * hl - ny * hw}`
                          : null;
                      const startHead =
                        d.tool === 'arrow' && d.arrowStart
                          ? `${x1},${y1} ${x1 + ux * hl + nx * hw},${y1 + uy * hl + ny * hw} ${x1 + ux * hl - nx * hw},${y1 + uy * hl - ny * hw}`
                          : null;
                      return (
                        <g key={d.id}>
                          <line x1={seg.sx} y1={seg.sy} x2={seg.ex} y2={seg.ey} stroke={col} strokeOpacity={strokeOp} strokeWidth={d.tool === 'arrowMarker' ? Math.max(3, lw + 1) : lw} strokeDasharray={dash} />
                          {endHead && <polygon points={endHead} fill={col} fillOpacity={strokeOp} />}
                          {startHead && <polygon points={startHead} fill={col} fillOpacity={strokeOp} />}
                        </g>
                      );
                    }
                    const x3 = d.points.length >= 3 ? resolveX(d.points[2].timeSec) : null;
                    const y3 = d.points.length >= 3 ? activeS.priceToCoordinate(d.points[2].price) : null;
                    const x4 = d.points.length >= 4 ? resolveX(d.points[3].timeSec) : null;
                    const y4 = d.points.length >= 4 ? activeS.priceToCoordinate(d.points[3].price) : null;
                    if (d.tool === 'rotatedRectangle' && x3 !== null && y3 !== null) {
                      const abX = x2 - x1;
                      const abY = y2 - y1;
                      const abLen = Math.hypot(abX, abY);
                      let vx = x3 - x1;
                      let vy = y3 - y1;
                      if (abLen > 1e-3) {
                        const nx = -abY / abLen;
                        const ny = abX / abLen;
                        const dist = vx * nx + vy * ny;
                        vx = nx * dist;
                        vy = ny * dist;
                      }
                      return <polygon key={d.id} points={`${x1},${y1} ${x2},${y2} ${x2 + vx},${y2 + vy} ${x1 + vx},${y1 + vy}`} fill={fillCol} fillOpacity={fillOp} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />;
                    }
                    if (d.tool === 'ellipse' && x3 !== null && y3 !== null) {
                      const cx = (x1 + x2) * 0.5;
                      const cy = (y1 + y2) * 0.5;
                      const dx = x2 - x1;
                      const dy = y2 - y1;
                      const rx = Math.max(2, Math.hypot(dx, dy) * 0.5);
                      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
                      const axisLen = Math.hypot(dx, dy);
                      const ry = axisLen > 1e-3 ? Math.max(2, Math.abs((x3 - cx) * (-dy / axisLen) + (y3 - cy) * (dx / axisLen))) : rx * 0.5;
                      return <ellipse key={d.id} cx={cx} cy={cy} rx={rx} ry={ry} transform={`rotate(${ang} ${cx} ${cy})`} fill={fillCol} fillOpacity={fillOp} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />;
                    }
                    if (d.tool === 'triangle' && x3 !== null && y3 !== null) {
                      return <polygon key={d.id} points={`${x1},${y1} ${x2},${y2} ${x3},${y3}`} fill={fillCol} fillOpacity={fillOp} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />;
                    }
                    if ((d.tool === 'arc' || d.tool === 'curve') && x3 !== null && y3 !== null) {
                      const qx = 2 * x3 - 0.5 * (x1 + x2);
                      const qy = 2 * y3 - 0.5 * (y1 + y2);
                      const dStr = `M ${x1} ${y1} Q ${qx} ${qy} ${x2} ${y2}`;
                      return (
                        <g key={d.id}>
                          {fillOp > 0 && <path d={`${dStr} Z`} fill={fillCol} fillOpacity={fillOp} stroke="none" />}
                          <path d={dStr} fill="none" stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />
                        </g>
                      );
                    }
                    if (d.tool === 'doubleCurve' && x3 !== null && y3 !== null && x4 !== null && y4 !== null) {
                      return <path key={d.id} d={`M ${x1} ${y1} C ${x3} ${y3} ${x4} ${y4} ${x2} ${y2}`} fill="none" stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />;
                    }
                  }

                  if (isLinesChannelsTool(d.tool) || isPredictionMeasurementTool(d.tool)) {
                    const isLogSlot = activeS.priceScale().options().mode === PriceScaleMode.Logarithmic;
                    if (d.tool === 'extendedLine' || d.tool === 'infoLine' || d.tool === 'trendAngle') {
                      const extL = d.tool === 'extendedLine' ? d.extendLeft !== false : Boolean(d.extendLeft);
                      const extR = d.tool === 'extendedLine' ? d.extendRight !== false : Boolean(d.extendRight);
                      const seg = clipLineSegmentToRect(x1, y1, x2, y2, extL, extR, -8, -8, plotW + 8, plotH + 8);
                      if (!seg) return null;
                      return (
                        <g key={d.id}>
                          {d.tool === 'trendAngle' && (
                            <line x1={x1} y1={y1} x2={x1 + 56} y2={y1} stroke={col} strokeOpacity={0.55} strokeWidth={1} strokeDasharray="3 3" />
                          )}
                          <line x1={seg.sx} y1={seg.sy} x2={seg.ex} y2={seg.ey} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />
                        </g>
                      );
                    }
                    if (d.tool === 'parallelChannel' && d.points.length >= 3) {
                      const baseP = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], 0, false, isLogSlot);
                      const oppP = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], 1, false, isLogSlot);
                      const midP = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], 0.5, false, isLogSlot);
                      if (!baseP || !oppP) return null;
                      const by0 = activeS.priceToCoordinate(baseP.pr0);
                      const by1 = activeS.priceToCoordinate(baseP.pr1);
                      const oy0 = activeS.priceToCoordinate(oppP.pr0);
                      const oy1 = activeS.priceToCoordinate(oppP.pr1);
                      if (by0 === null || by1 === null || oy0 === null || oy1 === null) return null;
                      const bC = clipLineSegmentToRect(x1, by0, x2, by1, Boolean(d.extendLeft), Boolean(d.extendRight), -8, -8, plotW + 8, plotH + 8);
                      const oC = clipLineSegmentToRect(x1, oy0, x2, oy1, Boolean(d.extendLeft), Boolean(d.extendRight), -8, -8, plotW + 8, plotH + 8);
                      if (!bC || !oC) return null;
                      let mC: { sx: number; sy: number; ex: number; ey: number } | null = null;
                      if (d.showMiddleLine !== false && midP) {
                        const my0 = activeS.priceToCoordinate(midP.pr0);
                        const my1 = activeS.priceToCoordinate(midP.pr1);
                        if (my0 !== null && my1 !== null) {
                          mC = clipLineSegmentToRect(x1, my0, x2, my1, Boolean(d.extendLeft), Boolean(d.extendRight), -8, -8, plotW + 8, plotH + 8);
                        }
                      }
                      return (
                        <g key={d.id}>
                          {d.showFill !== false && (
                            <polygon points={`${bC.sx},${bC.sy} ${bC.ex},${bC.ey} ${oC.ex},${oC.ey} ${oC.sx},${oC.sy}`} fill={d.fillColor || col} fillOpacity={typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.14} />
                          )}
                          <line x1={bC.sx} y1={bC.sy} x2={bC.ex} y2={bC.ey} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />
                          <line x1={oC.sx} y1={oC.sy} x2={oC.ex} y2={oC.ey} stroke={col} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />
                          {mC && <line x1={mC.sx} y1={mC.sy} x2={mC.ex} y2={mC.ey} stroke={col} strokeOpacity={strokeOp * 0.75} strokeWidth={1} strokeDasharray="4 4" />}
                        </g>
                      );
                    }
                    if (d.tool === 'dateAndPriceRange' || d.tool === 'forecast') {
                      const rx = Math.min(x1, x2);
                      const ry = Math.min(y1, y2);
                      const rw = Math.max(4, Math.abs(x2 - x1));
                      const rh = Math.max(4, Math.abs(y2 - y1));
                      const out = d.tool === 'forecast' ? evaluateForecastOutcome(candlesCacheRef.current, d.points[0], d.points[1]) : null;
                      const effCol = out ? (out.status === 'success' ? '#089981' : out.status === 'failure' ? '#F23645' : col) : col;
                      return (
                        <g key={d.id}>
                          <rect x={rx} y={ry} width={rw} height={rh} fill={effCol} fillOpacity={d.showFill === false ? 0 : (d.fillOpacity ?? 0.14)} stroke={effCol} strokeOpacity={strokeOp} strokeWidth={lw} strokeDasharray={dash} />
                          {d.tool === 'forecast' && <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={effCol} strokeOpacity={strokeOp} strokeWidth={lw} />}
                        </g>
                      );
                    }
                    if (d.tool === 'projection' && d.points.length >= 3) {
                      const x3 = resolveX(d.points[2].timeSec);
                      const y3 = activeS.priceToCoordinate(d.points[2].price);
                      if (x3 === null || y3 === null) return null;
                      const r1 = Math.hypot(x2 - x1, y2 - y1);
                      const r2 = Math.hypot(x3 - x1, y3 - y1);
                      const a1 = Math.atan2(y2 - y1, x2 - x1);
                      const a2 = Math.atan2(y3 - y1, x3 - x1);
                      let da = a2 - a1;
                      while (da > Math.PI) da -= Math.PI * 2;
                      while (da < -Math.PI) da += Math.PI * 2;
                      const arcPts: Array<{ x: number; y: number }> = [];
                      for (let i = 0; i <= 20; i += 1) {
                        const t = i / 20;
                        const a = a1 + da * t;
                        const r = r1 + (r2 - r1) * t;
                        arcPts.push({ x: x1 + Math.cos(a) * r, y: y1 + Math.sin(a) * r });
                      }
                      const sectorD = `M ${x1} ${y1} ${arcPts.map((pt) => `L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ')} Z`;
                      const midPt = arcPts[10];
                      return (
                        <g key={d.id}>
                          <path
                            d={sectorD}
                            fill={d.showFill === false ? 'none' : d.fillColor || col}
                            fillOpacity={typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.15}
                            stroke={col}
                            strokeOpacity={strokeOp}
                            strokeWidth={lw}
                            strokeDasharray={dash}
                          />
                          {d.showMiddleLine !== false && (
                            <line x1={x1} y1={y1} x2={midPt.x} y2={midPt.y} stroke={col} strokeOpacity={strokeOp * 0.75} strokeWidth={1} strokeDasharray="4 4" />
                          )}
                        </g>
                      );
                    }
                  }

                  if (d.tool === 'longPosition' || d.tool === 'shortPosition') {
                    const entryPrice = d.points[0].price;
                    const targetPrice = d.points[1].price;
                    const stopPrice =
                      d.points.length >= 3
                        ? d.points[2].price
                        : entryPrice - (targetPrice - entryPrice) * 0.5;
                    const yEntry = activeS.priceToCoordinate(entryPrice);
                    const yTarget = activeS.priceToCoordinate(targetPrice);
                    const yStop = activeS.priceToCoordinate(stopPrice);
                    if (yEntry === null || yTarget === null || yStop === null) return null;
                    const lx = Math.min(x1, x2);
                    const rw = Math.max(12, Math.abs(x2 - x1));
                    const targetFill = d.targetFillColor || '#089981';
                    const stopFill = d.stopFillColor || '#F23645';
                    return (
                      <g key={d.id}>
                        <rect
                          x={lx}
                          y={Math.min(yEntry, yTarget)}
                          width={rw}
                          height={Math.max(1, Math.abs(yTarget - yEntry))}
                          fill={targetFill}
                          fillOpacity={typeof d.targetFillOpacity === 'number' ? d.targetFillOpacity : 0.2}
                          stroke={targetFill}
                          strokeWidth={1}
                        />
                        <rect
                          x={lx}
                          y={Math.min(yEntry, yStop)}
                          width={rw}
                          height={Math.max(1, Math.abs(yStop - yEntry))}
                          fill={stopFill}
                          fillOpacity={typeof d.stopFillOpacity === 'number' ? d.stopFillOpacity : 0.2}
                          stroke={stopFill}
                          strokeWidth={1}
                        />
                        <line
                          x1={lx}
                          x2={lx + rw}
                          y1={yEntry}
                          y2={yEntry}
                          stroke="#94A3B8"
                          strokeWidth={1}
                          strokeDasharray="3 3"
                        />
                      </g>
                    );
                  }

                  if (d.tool === 'frvp' || d.tool === 'frdp' || d.tool === 'frvdt') {
                    const bx = Math.min(x1, x2);
                    const by = Math.min(y1, y2);
                    const bw = Math.max(8, Math.abs(x2 - x1));
                    const bh = Math.max(12, Math.abs(y2 - y1));
                    const accent =
                      d.tool === 'frvdt' ? '#22D3EE' : d.tool === 'frdp' ? '#22C55E' : '#2962FF';
                    const tag = d.tool === 'frvdt' ? 'V·D·T' : d.tool === 'frdp' ? 'FRDP' : 'FRVP';
                    return (
                      <g key={d.id}>
                        <rect
                          x={bx}
                          y={by}
                          width={bw}
                          height={bh}
                          rx={2}
                          fill={accent}
                          fillOpacity={0.07}
                          stroke={accent}
                          strokeOpacity={0.55}
                          strokeWidth={1}
                          strokeDasharray="4 3"
                        />
                        {bw >= 38 && (
                          <text
                            x={bx + 4}
                            y={by + 11}
                            fill={accent}
                            fontSize={9}
                            fontWeight={700}
                            fontFamily="ui-monospace, monospace"
                          >
                            {tag}
                          </text>
                        )}
                      </g>
                    );
                  }

                  const isRay = d.tool === 'ray';
                  const { ax1, ay1, ax2, ay2 } = extendLineSegment(
                    x1,
                    y1,
                    x2,
                    y2,
                    Boolean(d.extendLeft),
                    Boolean(d.extendRight || isRay),
                  );
                  return (
                    <line
                      key={d.id}
                      x1={ax1}
                      y1={ay1}
                      x2={ax2}
                      y2={ay2}
                      stroke={col}
                      strokeOpacity={strokeOp}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }
                return null;
              })}
            </svg>
          );
        })()}

        {/* Compact per-pane Bottom-Right Price-Axis Footer (%, log, A) */}
        {(() => {
          const paneMode =
            tab.priceScaleMode ??
            (chartSettings.logScale ? 'logarithmic' : chartSettings.priceScaleMode);
          const paneAuto = tab.autoScale ?? chartSettings.autoScale !== false;
          const isPercent = paneMode === 'percentage';
          const isLog = paneMode === 'logarithmic';
          const isDarkTheme = appTheme !== 'light';
          const btnStyle = (active: boolean): React.CSSProperties => ({
            background: active
              ? isDarkTheme
                ? 'rgba(41, 98, 255, 0.22)'
                : 'rgba(41, 98, 255, 0.14)'
              : 'transparent',
            color: active ? '#2962FF' : isDarkTheme ? '#9598A1' : '#5D606B',
            border: 'none',
            borderRadius: 3,
            padding: '0px 4px',
            height: 16,
            minWidth: 16,
            fontSize: 9.5,
            fontWeight: active ? 700 : 600,
            lineHeight: '15px',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          });
          const updatePaneScale = (patch: Partial<Pick<ChartTabItem, 'priceScaleMode' | 'autoScale'>>) => {
            useAppStore.setState((prev) => {
              const updatedTabs = prev.chartTabs.map((t) =>
                t.id === tab.id ? { ...t, ...patch } : t,
              );
              persistChartTabs(updatedTabs, prev.activeTabId);
              return { chartTabs: updatedTabs };
            });
          };
          return (
            <div
              data-testid={`secondary-price-scale-footer-${slotIndex}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                right: 3,
                bottom: 2,
                zIndex: 12,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 1,
                padding: '1px 2px',
                borderRadius: 3,
                background: isDarkTheme ? 'rgba(19, 23, 34, 0.9)' : 'rgba(255, 255, 255, 0.92)',
                border: `1px solid ${isDarkTheme ? 'rgba(54, 58, 69, 0.8)' : 'rgba(224, 227, 235, 0.95)'}`,
                pointerEvents: 'auto',
                userSelect: 'none',
              }}
            >
              <button
                type="button"
                data-testid={`secondary-scale-percent-btn-${slotIndex}`}
                aria-pressed={isPercent}
                title="Percentage Scale (%)"
                style={btnStyle(isPercent)}
                onClick={() => updatePaneScale({ priceScaleMode: isPercent ? 'regular' : 'percentage' })}
              >
                %
              </button>
              <button
                type="button"
                data-testid={`secondary-scale-log-btn-${slotIndex}`}
                aria-pressed={isLog}
                title="Logarithmic Scale (Log)"
                style={btnStyle(isLog)}
                onClick={() => updatePaneScale({ priceScaleMode: isLog ? 'regular' : 'logarithmic' })}
              >
                log
              </button>
              <button
                type="button"
                data-testid={`secondary-scale-auto-btn-${slotIndex}`}
                aria-pressed={paneAuto}
                title="Auto Scale"
                style={btnStyle(paneAuto)}
                onClick={() => updatePaneScale({ autoScale: !paneAuto })}
              >
                A
              </button>
            </div>
          );
        })()}
      </div>
    </div>
  );
});
