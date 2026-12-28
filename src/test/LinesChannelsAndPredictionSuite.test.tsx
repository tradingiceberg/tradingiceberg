// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DRAWING_TOOLS_META,
  LINES_CHANNELS_TOOL_SET,
  PREDICTION_MEASUREMENT_TOOL_SET,
  buildBarsPatternClones,
  buildBarsPatternInitialPoints,
  computeFibChannelPrices,
  evaluateForecastOutcome,
  getDefaultDrawingStyleForTool,
  getFixedMultiPointCount,
  getPatternPointLabels,
  isLinesChannelsTool,
  isPredictionMeasurementTool,
  type ChartDrawingObject,
} from '../chart-engine';
import {
  ALL_DRAWING_TOOLS_META_MAP,
  LINE_DRAWING_TOOLS,
  POSITION_DRAWING_TOOLS,
} from '../components/layout/DrawingToolIcons';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { DrawingToolSettingsModal } from '../components/chart/DrawingToolSettingsModal';
import { renderDrawingElement } from '../components/chart/workspace/renderDrawingElement';
import { INTERACTIVE_DRAWING_TOOLS } from '../components/chart/workspace/chartWorkspaceHelpers';
import type { DrawingRenderContext } from '../components/chart/workspace/drawingRenderTypes';
import { DRAWING_RAIL_ITEMS } from '../mobile/app/mobileAppConstants';
import { MobileDrawingOverlay } from '../mobile/MobileDrawingOverlay';
import { ALLOWED_DRAWING_TOOLS } from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

const NEW_LINES_CHANNELS_TOOLS = [
  'parallelChannel',
  'extendedLine',
  'infoLine',
  'trendAngle',
  'crossLine',
] as const;

const NEW_PREDICTION_MEASUREMENT_TOOLS = [
  'dateAndPriceRange',
  'forecast',
  'barsPattern',
  'projection',
] as const;

const ALL_9_NEW_TOOLS = [...NEW_LINES_CHANNELS_TOOLS, ...NEW_PREDICTION_MEASUREMENT_TOOLS] as const;

function buildSampleCandles(): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < 30; i += 1) {
    const tSec = 1000 + i * 10;
    const open = 100 + i * 2;
    const close = open + (i % 3 === 0 ? -1.5 : 3);
    const high = Math.max(open, close) + 2;
    const low = Math.min(open, close) - 2;
    out.push({
      symbol: 'NIFTY50',
      timeframe: '15m',
      openTimeMs: tSec * 1000,
      open,
      high,
      low,
      close,
      volume: 1500 + i * 100,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(tSec * 1000).toISOString(),
    });
  }
  return out;
}

function buildMockController(options?: { isLog?: boolean }) {
  return {
    timeToCoordinate: (t: number) => 80 + (t - 1000) * 2.5,
    priceToCoordinate: (p: number) => 520 - (p - 90) * 4,
    pointToCoordinate: (t: number, p: number) => ({
      x: 80 + (t - 1000) * 2.5,
      y: 520 - (p - 90) * 4,
    }),
    coordinateToPoint: (x: number, y: number) => ({
      timeSec: Math.round(1000 + (x - 80) / 2.5),
      price: Number((90 + (520 - y) / 4).toFixed(2)),
    }),
    getPlotAreaBounds: () => ({ left: 0, top: 0, width: 1000, height: 600 }),
    hasAfterPaintSupport: () => true,
    subscribeAfterPaint: () => () => {},
    subscribeVisibleRangeChange: () => () => {},
    formatChartAxisTimestamp: (t: number) => `T:${t}`,
    getPriceScaleState: () => ({
      scaleMode: options?.isLog ? 'logarithmic' : 'regular',
      inverted: false,
      autoScale: true,
      supported: true,
      unsupportedReason: null,
    }),
  };
}

function buildRenderCtx(
  selectedId: string,
  candles: CanonicalCandle[],
  options?: { isLog?: boolean; appTheme?: 'dark' | 'light' | 'black' | 'midnight' | 'nebula' },
): DrawingRenderContext {
  const controller = buildMockController({ isLog: options?.isLog });
  return {
    controllerRef: { current: controller },
    wrapperRef: { current: { clientWidth: 1000, clientHeight: 600 } },
    plotBounds: { left: 0, top: 0, width: 1000, height: 600 },
    svgTick: 1,
    selectedDrawingId: selectedId,
    hoveredDrawingId: null,
    isDrawingInteractive: false,
    dragAnchor: null,
    dragBoxResize: null,
    drawingsLocked: false,
    activeTimeframe: '15m',
    appTheme: options?.appTheme ?? 'dark',
    activeInstrument: undefined,
    selectedSymbol: 'NIFTY50',
    selectedInstrumentId: 'NSE:NIFTY50',
    selectedExchange: 'ALL',
    candles,
    effectivePrecision: 2,
    pipSize: 0.05,
    alerts: [],
    magnetEnabled: false,
    frvpSettings: {} as DrawingRenderContext['frvpSettings'],
    avpSettings: {} as DrawingRenderContext['avpSettings'],
    adpSettings: {} as DrawingRenderContext['adpSettings'],
    frdpSettings: {} as DrawingRenderContext['frdpSettings'],
    avpProfileCacheRef: { current: new Map() },
    frvpProfileCacheRef: { current: new Map() },
    adpProfileCacheRef: { current: new Map() },
    frdpProfileCacheRef: { current: new Map() },
    intrabar1mCacheRef: { current: new Map() },
    footprintCandlesSortedRef: { current: new Map() },
    footprintCandlesMapRef: { current: new Map() },
    resolveCanvasPoint: vi.fn(),
    openChartContextMenu: vi.fn(),
    openCreateAlertModal: vi.fn(),
    openFRVPSettingsModal: vi.fn(),
    openDeltaProfileSettingsModal: vi.fn(),
    openVdtProfileSettingsModal: vi.fn(),
    setSelectedDrawingId: vi.fn(),
    setEditingDrawingId: vi.fn(),
    setHoveredDrawingId: vi.fn(),
    setDragAnchor: vi.fn(),
    setDragMove: vi.fn(),
    setDragBoxResize: vi.fn(),
  } as unknown as DrawingRenderContext;
}

describe('Lines & Channels (5) + Prediction & Measurement (4) TradingView Tool Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      activeDrawingTool: 'crosshair',
      favoriteDrawingTools: [],
      drawings: [],
      selectedDrawingId: null,
      editingDrawingId: null,
      selectedInstrumentId: 'NSE:NIFTY50',
      selectedSymbol: 'NIFTY50',
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('registers all 9 new tools across engine metadata, sanitizers, icons, interactive tools, and Mobile rail', () => {
    expect(LINES_CHANNELS_TOOL_SET.size).toBe(5);
    expect(PREDICTION_MEASUREMENT_TOOL_SET.size).toBe(4);
    expect(LINE_DRAWING_TOOLS.length).toBe(10);
    expect(POSITION_DRAWING_TOOLS.length).toBeGreaterThanOrEqual(12);

    expect(getFixedMultiPointCount('parallelChannel')).toBe(3);
    expect(getFixedMultiPointCount('projection')).toBe(3);

    const railIds = new Set(DRAWING_RAIL_ITEMS.map((item) => item.id));
    for (const id of ALL_9_NEW_TOOLS) {
      expect(ALLOWED_DRAWING_TOOLS.has(id)).toBe(true);
      expect(INTERACTIVE_DRAWING_TOOLS.has(id)).toBe(true);
      expect(DRAWING_TOOLS_META.some((m) => m.id === id)).toBe(true);
      expect(ALL_DRAWING_TOOLS_META_MAP.has(id)).toBe(true);
      expect(railIds.has(id)).toBe(true);
      expect(getPatternPointLabels(id).length).toBeGreaterThanOrEqual(1);
      const defs = getDefaultDrawingStyleForTool(id);
      expect(defs.color).toMatch(/^#[0-9A-F]{6}$/i);
    }

    for (const id of NEW_LINES_CHANNELS_TOOLS) {
      expect(isLinesChannelsTool(id)).toBe(true);
      expect(isPredictionMeasurementTool(id)).toBe(false);
    }
    for (const id of NEW_PREDICTION_MEASUREMENT_TOOLS) {
      expect(isPredictionMeasurementTool(id)).toBe(true);
      expect(isLinesChannelsTool(id)).toBe(false);
    }
  });

  it('wires LeftDrawingBar Lines/Channels flyout, Alt+C Cross Line hotkey, and Prediction/Measurement flyout with favorites', () => {
    render(<LeftDrawingBar />);

    // Global Alt + C hotkey activates Cross Line immediately
    fireEvent.keyDown(window, { key: 'c', altKey: true });
    expect(useAppStore.getState().activeDrawingTool).toBe('crossLine');

    // Open Lines & Channels flyout
    fireEvent.click(screen.getByTestId('drawing-tool-lines-trigger'));
    expect(screen.getByTestId('drawing-lines-menu')).toBeInTheDocument();
    for (const id of NEW_LINES_CHANNELS_TOOLS) {
      expect(screen.getByTestId(`drawing-line-option-${id}`)).toBeInTheDocument();
      expect(screen.getByTestId(`drawing-line-fav-${id}`)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByTestId('drawing-line-fav-parallelChannel'));
    expect(useAppStore.getState().favoriteDrawingTools).toContain('parallelChannel');
    fireEvent.click(screen.getByTestId('drawing-line-option-parallelChannel'));
    expect(useAppStore.getState().activeDrawingTool).toBe('parallelChannel');

    // Open Prediction & Measurement flyout
    fireEvent.click(screen.getByTestId('drawing-tool-pos-trigger'));
    expect(screen.getByTestId('drawing-pos-menu')).toBeInTheDocument();
    for (const id of [...NEW_PREDICTION_MEASUREMENT_TOOLS, 'path']) {
      expect(screen.getByTestId(`drawing-pos-option-${id}`)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByTestId('drawing-pos-option-barsPattern'));
    expect(useAppStore.getState().activeDrawingTool).toBe('barsPattern');
  });

  it('computes exact math for Forecast outcome evaluation, Bars Pattern linear/log cloning, and Log-Scale Parallel Channel', () => {
    const candles = buildSampleCandles(); // tSec 1000..1290, closes climb ~100 -> ~160

    // Bullish Forecast Success
    const bullSuccess = evaluateForecastOutcome(
      candles,
      { timeSec: 1000, price: 102 },
      { timeSec: 1200, price: 130 },
    );
    expect(bullSuccess.status).toBe('success');
    expect(bullSuccess.isBullish).toBe(true);
    expect(bullSuccess.delta).toBeCloseTo(28, 4);

    // Bullish Forecast Failure (target too high and horizon already elapsed <= 1290)
    const bullFail = evaluateForecastOutcome(
      candles,
      { timeSec: 1000, price: 102 },
      { timeSec: 1250, price: 500 },
    );
    expect(bullFail.status).toBe('failure');

    // Open Forecast (horizon extends past last candle 1290)
    const bullOpen = evaluateForecastOutcome(
      candles,
      { timeSec: 1200, price: 145 },
      { timeSec: 1600, price: 240 },
    );
    expect(bullOpen.status).toBe('open');

    // Bars Pattern linear & log-scale cloning
    const linearClones = buildBarsPatternClones(
      candles,
      { timeSec: 1000, price: 100 },
      { timeSec: 1050, price: 112 },
      { timeSec: 1150, price: 130 },
      false,
    );
    expect(linearClones.length).toBe(6);
    expect(linearClones[0].timeSec).toBe(1150);
    expect(linearClones[0].open).toBeCloseTo(130, 4);

    const logClones = buildBarsPatternClones(
      candles,
      { timeSec: 1000, price: 100 },
      { timeSec: 1050, price: 112 },
      { timeSec: 1150, price: 200 }, // 2x ratio on log scale
      true,
    );
    expect(logClones.length).toBe(6);
    expect(logClones[0].open).toBeCloseTo(200, 4);
    expect(logClones[0].high).toBeGreaterThan(200);
    expect(logClones.every((b) => b.low > 0)).toBe(true);

    // Parallel Channel geometric midline on Log Scale = sqrt(base * opp)
    const midLog = computeFibChannelPrices(
      { timeSec: 1000, price: 100 },
      { timeSec: 1100, price: 100 },
      { timeSec: 1050, price: 400 },
      0.5,
      false,
      true,
    );
    expect(midLog).not.toBeNull();
    expect(midLog!.pr0).toBeCloseTo(200, 3);
    expect(midLog!.pr1).toBeCloseTo(200, 3);
  });

  it('renders all 9 Desktop SVG tools accurately with live Forecast evaluation, Parallel Channel midline, and Bars Pattern ghost candles', () => {
    const candles = buildSampleCandles();
    const drawings: ChartDrawingObject[] = [
      {
        ...getDefaultDrawingStyleForTool('crossLine'),
        id: 'd-cross',
        instrumentId: 'NSE:NIFTY50',
        tool: 'crossLine',
        points: [{ timeSec: 1050, price: 120 }],
        createdAtMs: 1,
      },
      {
        ...getDefaultDrawingStyleForTool('extendedLine'),
        id: 'd-ext',
        instrumentId: 'NSE:NIFTY50',
        tool: 'extendedLine',
        points: [
          { timeSec: 1010, price: 105 },
          { timeSec: 1080, price: 135 },
        ],
        createdAtMs: 2,
      },
      {
        ...getDefaultDrawingStyleForTool('infoLine'),
        id: 'd-info',
        instrumentId: 'NSE:NIFTY50',
        tool: 'infoLine',
        points: [
          { timeSec: 1010, price: 105 },
          { timeSec: 1100, price: 140 },
        ],
        createdAtMs: 3,
      },
      {
        ...getDefaultDrawingStyleForTool('trendAngle'),
        id: 'd-angle',
        instrumentId: 'NSE:NIFTY50',
        tool: 'trendAngle',
        points: [
          { timeSec: 1020, price: 110 },
          { timeSec: 1120, price: 145 },
        ],
        createdAtMs: 4,
      },
      {
        ...getDefaultDrawingStyleForTool('parallelChannel'),
        id: 'd-chan',
        instrumentId: 'NSE:NIFTY50',
        tool: 'parallelChannel',
        points: [
          { timeSec: 1010, price: 105 },
          { timeSec: 1120, price: 135 },
          { timeSec: 1060, price: 145 },
        ],
        createdAtMs: 5,
      },
      {
        ...getDefaultDrawingStyleForTool('dateAndPriceRange'),
        id: 'd-dpr',
        instrumentId: 'NSE:NIFTY50',
        tool: 'dateAndPriceRange',
        points: [
          { timeSec: 1020, price: 105 },
          { timeSec: 1120, price: 140 },
        ],
        createdAtMs: 6,
      },
      {
        ...getDefaultDrawingStyleForTool('forecast'),
        id: 'd-fc',
        instrumentId: 'NSE:NIFTY50',
        tool: 'forecast',
        points: [
          { timeSec: 1000, price: 102 },
          { timeSec: 1200, price: 130 },
        ],
        createdAtMs: 7,
      },
      {
        ...getDefaultDrawingStyleForTool('barsPattern'),
        id: 'd-bp',
        instrumentId: 'NSE:NIFTY50',
        tool: 'barsPattern',
        points: [
          { timeSec: 1000, price: 100 },
          { timeSec: 1050, price: 115 },
          { timeSec: 1100, price: 125 },
        ],
        createdAtMs: 8,
      },
      {
        ...getDefaultDrawingStyleForTool('projection'),
        id: 'd-proj',
        instrumentId: 'NSE:NIFTY50',
        tool: 'projection',
        points: [
          { timeSec: 1020, price: 110 },
          { timeSec: 1110, price: 145 },
          { timeSec: 1140, price: 118 },
        ],
        createdAtMs: 9,
      },
    ];

    const { container } = render(
      <svg width={1000} height={600}>
        {drawings.map((d) => renderDrawingElement(d, false, buildRenderCtx(d.id, candles)))}
      </svg>,
    );

    expect(container.querySelector('[data-testid="cross-line-h-d-cross"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="cross-line-v-d-cross"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="extended-line-seg-d-ext"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="info-line-card-d-info"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="trend-angle-arc-d-angle"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="trend-angle-badge-d-angle"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="parallel-channel-fill-d-chan"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="parallel-channel-mid-d-chan"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="date-price-range-box-d-dpr"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="date-price-range-pill-d-dpr"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="drawing-shape-d-fc"]')?.getAttribute('data-forecast-status')).toBe('success');
    expect(Number(container.querySelector('[data-testid="drawing-shape-d-bp"]')?.getAttribute('data-cloned-bars'))).toBeGreaterThanOrEqual(5);
    expect(container.querySelector('[data-testid="projection-sector-d-proj"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="projection-mid-d-proj"]')).toBeTruthy();
  });

  it('opens movable DrawingToolSettingsModal for Parallel Channel (3 coords + midline + extend) and Bars Pattern (3 named coords)', () => {
    const chan: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('parallelChannel'),
      id: 'set-chan',
      instrumentId: 'NSE:NIFTY50',
      tool: 'parallelChannel',
      points: [
        { timeSec: 1010, price: 105 },
        { timeSec: 1100, price: 130 },
        { timeSec: 1050, price: 142 },
      ],
      createdAtMs: 1,
    };
    const bp: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('barsPattern'),
      id: 'set-bp',
      instrumentId: 'NSE:NIFTY50',
      tool: 'barsPattern',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1050, price: 112 },
        { timeSec: 1120, price: 128 },
      ],
      createdAtMs: 2,
    };

    useAppStore.setState({
      drawings: [chan, bp],
      editingDrawingId: 'set-chan',
      selectedDrawingId: 'set-chan',
    });

    const { rerender } = render(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Parallel Channel');
    expect(screen.getByTestId('drawing-option-middle-line')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-option-extend-left')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-option-extend-right')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByTestId('drawing-shape-p0-price')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-shape-p1-price')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-shape-p2-price')).toBeInTheDocument();

    act(() => {
      useAppStore.setState({ editingDrawingId: 'set-bp', selectedDrawingId: 'set-bp' });
    });
    rerender(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Bars Pattern');
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByTestId('drawing-shape-p0-price')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-shape-p1-price')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-shape-p2-price')).toBeInTheDocument();
  });

  it('supports MobileDrawingOverlay rendering and touch creation (1-tap Cross Line, 3-tap Parallel Channel, 2-tap -> 3-pt Bars Pattern)', () => {
    const candles = buildSampleCandles();
    const controller = buildMockController() as unknown as import('../chart-engine/CandlestickChartController').CandlestickChartController;
    const added: ChartDrawingObject[] = [];

    const preExisting: ChartDrawingObject[] = [
      {
        ...getDefaultDrawingStyleForTool('crossLine'),
        id: 'm-cross',
        instrumentId: 'NSE:NIFTY50',
        tool: 'crossLine',
        points: [{ timeSec: 1050, price: 120 }],
        createdAtMs: 1,
      },
      {
        ...getDefaultDrawingStyleForTool('parallelChannel'),
        id: 'm-chan',
        instrumentId: 'NSE:NIFTY50',
        tool: 'parallelChannel',
        points: [
          { timeSec: 1010, price: 105 },
          { timeSec: 1120, price: 135 },
          { timeSec: 1060, price: 145 },
        ],
        createdAtMs: 2,
      },
      {
        ...getDefaultDrawingStyleForTool('forecast'),
        id: 'm-fc',
        instrumentId: 'NSE:NIFTY50',
        tool: 'forecast',
        points: [
          { timeSec: 1000, price: 102 },
          { timeSec: 1200, price: 130 },
        ],
        createdAtMs: 3,
      },
      {
        ...getDefaultDrawingStyleForTool('barsPattern'),
        id: 'm-bp',
        instrumentId: 'NSE:NIFTY50',
        tool: 'barsPattern',
        points: [
          { timeSec: 1000, price: 100 },
          { timeSec: 1050, price: 112 },
          { timeSec: 1120, price: 126 },
        ],
        createdAtMs: 4,
      },
      {
        ...getDefaultDrawingStyleForTool('projection'),
        id: 'm-proj',
        instrumentId: 'NSE:NIFTY50',
        tool: 'projection',
        points: [
          { timeSec: 1020, price: 110 },
          { timeSec: 1110, price: 145 },
          { timeSec: 1140, price: 118 },
        ],
        createdAtMs: 5,
      },
    ];

    const { rerender, getByTestId } = render(
      <MobileDrawingOverlay
        controller={controller}
        instrumentId="NSE:NIFTY50"
        symbol="NIFTY50"
        drawings={preExisting}
        candles={candles}
        timeframe="15m"
        activeTool="crossLine"
        pricePrecision={2}
        onAddDrawing={(d) => added.push(d)}
      />,
    );

    expect(getByTestId('mobile-cross-line-m-cross')).toBeInTheDocument();
    expect(getByTestId('mobile-parallel-channel-m-chan')).toBeInTheDocument();
    expect(getByTestId('mobile-forecast-m-fc')).toBeInTheDocument();
    expect(getByTestId('mobile-bars-pattern-m-bp')).toBeInTheDocument();
    expect(getByTestId('mobile-projection-m-proj')).toBeInTheDocument();

    const svg = getByTestId('mobile-drawing-overlay');
    const tapSvg = (clientX: number, clientY: number) => {
      fireEvent(svg, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX, clientY }));
    };

    // 1-tap Cross Line creation
    tapSvg(250, 220);
    expect(added).toHaveLength(1);
    expect(added[0].tool).toBe('crossLine');
    expect(added[0].points).toHaveLength(1);
    expect(Number.isFinite(added[0].points[0].price)).toBe(true);

    // 3-tap Parallel Channel creation
    rerender(
      <MobileDrawingOverlay
        controller={controller}
        instrumentId="NSE:NIFTY50"
        symbol="NIFTY50"
        drawings={preExisting}
        candles={candles}
        timeframe="15m"
        activeTool="parallelChannel"
        pricePrecision={2}
        onAddDrawing={(d) => added.push(d)}
      />,
    );
    tapSvg(150, 300);
    tapSvg(350, 220);
    tapSvg(250, 160);
    expect(added).toHaveLength(2);
    expect(added[1].tool).toBe('parallelChannel');
    expect(added[1].points).toHaveLength(3);
    expect(added[1].points.every((p) => Number.isFinite(p.price) && Number.isFinite(p.timeSec))).toBe(true);

    // 2-tap Bars Pattern auto-commits 3 points [srcStart, srcEnd, rightAnchor]
    rerender(
      <MobileDrawingOverlay
        controller={controller}
        instrumentId="NSE:NIFTY50"
        symbol="NIFTY50"
        drawings={preExisting}
        candles={candles}
        timeframe="15m"
        activeTool="barsPattern"
        pricePrecision={2}
        onAddDrawing={(d) => added.push(d)}
      />,
    );
    tapSvg(120, 320);
    tapSvg(260, 260);
    expect(added).toHaveLength(3);
    expect(added[2].tool).toBe('barsPattern');
    expect(added[2].points).toHaveLength(3);
    expect(added[2].points.every((p) => Number.isFinite(p.price) && Number.isFinite(p.timeSec))).toBe(true);
  });

  it('passes deep-audit edge cases: Forecast entry-bar & backward-time guards, Bars Pattern smart anchor + off-screen source immunity, and Info Line card settings', () => {
    const candles = buildSampleCandles();

    // 1. Entry bar itself has high=102 (t=1000), next bars stay below 500 -> placing target at 101.5 on bar 0 only hits if FUTURE bars hit;
    //    test a spike candle at t=1000 with high=200 followed by calm bars at 100..105 -> Forecast MUST NOT false-SUCCESS from bar 0!
    const spikedCandles: CanonicalCandle[] = [
      { ...candles[0], open: 100, high: 200, low: 98, close: 101 },
      { ...candles[1], open: 101, high: 103, low: 99, close: 102 },
      { ...candles[2], open: 102, high: 104, low: 100, close: 103 },
    ];
    const noFalseHit = evaluateForecastOutcome(
      spikedCandles,
      { timeSec: 1000, price: 101 },
      { timeSec: 1020, price: 150 },
    );
    expect(noFalseHit.status).toBe('failure');

    // 2. Backward-in-time horizon (pt1.timeSec <= pt0.timeSec) stays safely 'open' (never false 'failure')
    const backwardFc = evaluateForecastOutcome(
      candles,
      { timeSec: 1200, price: 140 },
      { timeSec: 1100, price: 250 },
    );
    expect(backwardFc.status).toBe('open');

    // 3. buildBarsPatternInitialPoints snaps 3rd projection anchor to the last selected source candle's close
    const initPts = buildBarsPatternInitialPoints(
      candles,
      { timeSec: 1000, price: 250 }, // arbitrary high cursor Y
      { timeSec: 1050, price: 260 }, // arbitrary high cursor Y
    );
    expect(initPts).toHaveLength(3);
    expect(initPts[2].timeSec).toBe(1050);
    expect(initPts[2].price).toBeCloseTo(candles[5].close, 4);

    // 4. Off-screen source immunity: Bars Pattern still renders projected candles when pt0 & pt1 return null from controller!
    const baseCtx = buildRenderCtx('d-bp-offsrc', candles);
    const baseCtrl = baseCtx.controllerRef.current!;
    const offSrcCtrl = {
      ...baseCtrl,
      pointToCoordinate: (t: number, p: number) => (t <= 1050 ? null : baseCtrl.pointToCoordinate(t, p)),
      timeToCoordinate: (t: number) => (t <= 1050 ? null : baseCtrl.timeToCoordinate(t)),
    };
    const offSrcCtx = {
      ...baseCtx,
      controllerRef: { current: offSrcCtrl },
    } as unknown as DrawingRenderContext;

    const bpOffSrc: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('barsPattern'),
      id: 'd-bp-offsrc',
      instrumentId: 'NSE:NIFTY50',
      tool: 'barsPattern',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1050, price: 112 },
        { timeSec: 1150, price: 130 },
      ],
      createdAtMs: 1,
    };
    const { container } = render(
      <svg width={1000} height={600}>
        {renderDrawingElement(bpOffSrc, false, offSrcCtx)}
      </svg>,
    );
    expect(Number(container.querySelector('[data-testid="drawing-shape-d-bp-offsrc"]')?.getAttribute('data-cloned-bars'))).toBeGreaterThanOrEqual(5);

    // 5. Info Line Settings Modal exposes dedicated Info Card Background toggle outside hasFillSection
    const infoDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('infoLine'),
      id: 'set-info-audit',
      instrumentId: 'NSE:NIFTY50',
      tool: 'infoLine',
      points: [
        { timeSec: 1010, price: 105 },
        { timeSec: 1100, price: 140 },
      ],
      createdAtMs: 2,
    };
    useAppStore.setState({
      drawings: [infoDrawing],
      editingDrawingId: 'set-info-audit',
      selectedDrawingId: 'set-info-audit',
    });
    render(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Info Line');
    expect(screen.getByTestId('drawing-appearance-show-text-bg')).toBeInTheDocument();
  });
});
