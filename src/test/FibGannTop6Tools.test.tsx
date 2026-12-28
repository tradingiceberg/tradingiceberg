// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DRAWING_TOOLS_META,
  clipLineSegmentToRect,
  clipRayToRect,
  cloneDefaultLevelsForTool,
  computeFibChannelPrices,
  computeFibLevelPrice,
  computeTrendFibExtPrice,
  formatGannFanRatioLabel,
  getDefaultDrawingStyleForTool,
  isFibOrGannTool,
  type ChartDrawingObject,
} from '../chart-engine';
import {
  ALL_DRAWING_TOOLS_META_MAP,
  FIB_GANN_DRAWING_TOOLS,
} from '../components/layout/DrawingToolIcons';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { DrawingToolSettingsModal } from '../components/chart/DrawingToolSettingsModal';
import { renderFibGannDrawing } from '../components/chart/workspace/renderFibGannDrawings';
import { INTERACTIVE_DRAWING_TOOLS } from '../components/chart/workspace/chartWorkspaceHelpers';
import type { DrawingRenderContext, DrawingRenderFrame } from '../components/chart/workspace/drawingRenderTypes';
import { DRAWING_RAIL_ITEMS } from '../mobile/app/mobileAppConstants';
import { MobileDrawingOverlay } from '../mobile/MobileDrawingOverlay';
import { MobileDrawingSettingsModal } from '../mobile/MobileSettingsModals';
import { ALLOWED_DRAWING_TOOLS, sanitizeDrawingStyleSettings } from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';

function buildMockController() {
  return {
    timeToCoordinate: (t: number) => 100 + (t - 1000) * 10,
    priceToCoordinate: (p: number) => 500 - (p - 100) * 4,
    pointToCoordinate: (t: number, p: number) => ({
      x: 100 + (t - 1000) * 10,
      y: 500 - (p - 100) * 4,
    }),
  };
}

function buildRenderMocks(drawing: ChartDrawingObject): { ctx: DrawingRenderContext; frame: DrawingRenderFrame } {
  const controller = buildMockController();
  const defaults = getDefaultDrawingStyleForTool(drawing.tool);
  const p0 = controller.pointToCoordinate(drawing.points[0].timeSec, drawing.points[0].price);

  const ctx = {
    controllerRef: { current: controller },
    wrapperRef: { current: { clientWidth: 1000, clientHeight: 600 } },
    plotBounds: { width: 1000, height: 600 },
    svgTick: 1,
    selectedDrawingId: drawing.id,
    hoveredDrawingId: null,
    isDrawingInteractive: false,
    dragAnchor: null,
    dragBoxResize: null,
    drawingsLocked: false,
    activeTimeframe: '15m',
    appTheme: 'dark',
    activeInstrument: null,
    selectedSymbol: 'NIFTY',
    effectivePrecision: 2,
    magnetEnabled: false,
    candles: [],
    timeframe: '15m',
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

  const frame: DrawingRenderFrame = {
    controller: controller as unknown as DrawingRenderFrame['controller'],
    wrapper: { clientWidth: 1000, clientHeight: 600 } as HTMLDivElement,
    w: 1000,
    h: 600,
    p0,
    defaults,
    strokeWidth: 2,
    lineStyle: 'solid',
    opacity: 1,
    strokeColor: '#2962FF',
    dash: undefined,
    isSelected: true,
    isHovered: false,
    isDraggingThis: false,
    showHandles: true,
    isItemLocked: false,
    effectiveStrokeW: 2,
    labelText: '',
    labelEnabled: false,
    labelFontSize: 11,
    labelFamily: 'Inter',
    labelColor: '#FFFFFF',
    labelWeight: 400,
    labelStyle: 'normal',
    labelDeco: 'none',
    alignV: 'top',
    alignH: 'left',
    renderOptionalLabel: () => null,
    selectHandlers: {},
    renderHandle: (coord, idx) => (
      <circle key={`h-${idx}`} data-testid={`drawing-anchor-${drawing.id}-${idx}`} cx={coord.x} cy={coord.y} r={5} />
    ),
    groupCursor: 'move',
  };

  return { ctx, frame };
}

describe('Top 6 Fibonacci & Gann Drawing Tools (TradingView Parity)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      activeDrawingTool: 'crosshair',
      drawings: [],
      editingDrawingId: null,
      selectedDrawingId: null,
      favoriteDrawingTools: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('registers all 6 Fib & Gann tools across metadata, interactive set, sanitizers, and preserves Fib Time Zone ratios up to 144+', () => {
    const top6 = [
      'fibRetracement',
      'trendFibExtension',
      'fibChannel',
      'gannBox',
      'fibTimeZone',
      'gannFan',
    ] as const;

    expect(FIB_GANN_DRAWING_TOOLS.map((t) => t.id)).toEqual([
      'fibRetracement',
      'trendFibExtension',
      'fibChannel',
      'fibTimeZone',
      'gannBox',
      'gannFan',
    ]);

    for (const id of top6) {
      expect(isFibOrGannTool(id)).toBe(true);
      expect(ALLOWED_DRAWING_TOOLS.has(id)).toBe(true);
      expect(INTERACTIVE_DRAWING_TOOLS.has(id)).toBe(true);
      expect(ALL_DRAWING_TOOLS_META_MAP.has(id)).toBe(true);
      expect(DRAWING_TOOLS_META.some((m) => m.id === id)).toBe(true);
    }

    // 3-point vs 2-point metadata
    expect(DRAWING_TOOLS_META.find((m) => m.id === 'trendFibExtension')?.pointsRequired).toBe(3);
    expect(DRAWING_TOOLS_META.find((m) => m.id === 'fibChannel')?.pointsRequired).toBe(3);
    expect(DRAWING_TOOLS_META.find((m) => m.id === 'gannBox')?.pointsRequired).toBe(2);
    expect(DRAWING_TOOLS_META.find((m) => m.id === 'fibTimeZone')?.pointsRequired).toBe(2);
    expect(DRAWING_TOOLS_META.find((m) => m.id === 'gannFan')?.pointsRequired).toBe(2);

    // Fib Time Zone ratios up to 144 must NOT be clamped to 20 by sanitizer
    const tzSanitized = sanitizeDrawingStyleSettings(
      { fibLevels: cloneDefaultLevelsForTool('fibTimeZone') },
      'fibTimeZone',
    );
    expect(tzSanitized.fibLevels?.map((l) => l.ratio)).toContain(55);
    expect(tzSanitized.fibLevels?.map((l) => l.ratio)).toContain(144);

    // Gann Box preserves both price levels & vertical time levels
    const gbSanitized = sanitizeDrawingStyleSettings({}, 'gannBox');
    expect(gbSanitized.fibLevels?.length).toBe(7);
    expect(gbSanitized.gannTimeLevels?.length).toBe(7);
    expect(gbSanitized.showMiddleLine).toBe(true);

    // Gann Fan ratio labels
    expect(formatGannFanRatioLabel(1)).toBe('1/1');
    expect(formatGannFanRatioLabel(2)).toBe('2/1');
    expect(formatGannFanRatioLabel(0.5)).toBe('1/2');
    expect(formatGannFanRatioLabel(0.125)).toBe('1/8');
  });

  it('renders TradingView-style FIBONACCI & GANN flyout in LeftDrawingBar, supports Alt+F hotkey, and toggles favorites', () => {
    render(<LeftDrawingBar />);

    fireEvent.click(screen.getByTestId('drawing-tool-fib-trigger'));
    const menu = screen.getByTestId('drawing-fib-menu');
    expect(menu.textContent).toContain('FIBONACCI');
    expect(menu.textContent).toContain('GANN');
    expect(menu.textContent).toContain('Alt + F');

    // Selecting Gann Box activates tool and updates sticky icon
    fireEvent.click(screen.getByTestId('drawing-fib-option-gannBox'));
    expect(useAppStore.getState().activeDrawingTool).toBe('gannBox');
    expect(screen.getByTestId('drawing-tool-gannBox')).toBeTruthy();

    // Alt + F switches directly to Fib Retracement
    fireEvent.keyDown(window, { key: 'f', altKey: true });
    expect(useAppStore.getState().activeDrawingTool).toBe('fibRetracement');

    // Reopen flyout & favorite Trend-Based Fib Extension
    fireEvent.click(screen.getByTestId('drawing-tool-fib-trigger'));
    fireEvent.click(screen.getByTestId('drawing-fib-fav-trendFibExtension'));
    expect(useAppStore.getState().favoriteDrawingTools).toContain('trendFibExtension');
  });

  it('renders SVG geometry & handles accurately for all 5 new Fib & Gann tools', () => {
    // 1) Trend-Based Fib Extension (A=100, B=150, C=120 -> 1.618 projection = 120 + 50 * 1.618 = 200.90)
    const extDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('trendFibExtension'),
      id: 'drw-ext',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'trendFibExtension',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 150 },
        { timeSec: 1020, price: 120 },
      ],
      createdAtMs: Date.now(),
    };
    const extM = buildRenderMocks(extDrawing);
    const { rerender } = render(<svg>{renderFibGannDrawing(extDrawing, false, extM.ctx, extM.frame)}</svg>);
    expect(screen.getByTestId('fib-ext-level-drw-ext-ext-1.618').textContent).toContain('200.90');
    expect(screen.getByTestId('drawing-anchor-drw-ext-2')).toBeTruthy();

    // 2) Fib Channel (3 points)
    const chDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('fibChannel'),
      id: 'drw-fch',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'fibChannel',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1020, price: 130 },
        { timeSec: 1010, price: 140 },
      ],
      createdAtMs: Date.now(),
    };
    const chM = buildRenderMocks(chDrawing);
    rerender(<svg>{renderFibGannDrawing(chDrawing, false, chM.ctx, chM.frame)}</svg>);
    expect(screen.getByTestId('fib-channel-level-drw-fch-fch-0.618')).toBeTruthy();
    expect(screen.getByTestId('drawing-anchor-drw-fch-2')).toBeTruthy();

    // 3) Gann Box (2 points -> price lines + time lines + 8 resize handles)
    const gbDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('gannBox'),
      id: 'drw-gb',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'gannBox',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1040, price: 180 },
      ],
      createdAtMs: Date.now(),
    };
    const gbM = buildRenderMocks(gbDrawing);
    rerender(<svg>{renderFibGannDrawing(gbDrawing, false, gbM.ctx, gbM.frame)}</svg>);
    expect(screen.getByTestId('gann-box-price-drw-gb-gbp-0.5')).toBeTruthy();
    expect(screen.getByTestId('gann-box-time-drw-gb-gbt-0.5')).toBeTruthy();
    expect(screen.getByTestId('drawing-resize-drw-gb-ne')).toBeTruthy();

    // 4) Fib Time Zone (2 points -> vertical sequence lines 0, 1, 2, 3, 5, 8, 13...)
    const tzDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('fibTimeZone'),
      id: 'drw-tz',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'fibTimeZone',
      points: [
        { timeSec: 1000, price: 120 },
        { timeSec: 1002, price: 125 },
      ],
      createdAtMs: Date.now(),
    };
    const tzM = buildRenderMocks(tzDrawing);
    rerender(<svg>{renderFibGannDrawing(tzDrawing, false, tzM.ctx, tzM.frame)}</svg>);
    expect(screen.getByTestId('fib-tz-level-drw-tz-ftz-13')).toBeTruthy();
    expect(screen.getByTestId('fib-tz-level-drw-tz-ftz-21')).toBeTruthy();

    // 5) Gann Fan (2 points -> 1/1 ray + 2/1 + 1/2 rays)
    const gfDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('gannFan'),
      id: 'drw-gf',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'gannFan',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1015, price: 130 },
      ],
      createdAtMs: Date.now(),
    };
    const gfM = buildRenderMocks(gfDrawing);
    rerender(<svg>{renderFibGannDrawing(gfDrawing, false, gfM.ctx, gfM.frame)}</svg>);
    expect(screen.getByTestId('gann-fan-ray-drw-gf-gf-1-1').textContent).toContain('1/1');
    expect(screen.getByTestId('gann-fan-ray-drw-gf-gf-2-1').textContent).toContain('2/1');
    expect(screen.getByTestId('gann-fan-ray-drw-gf-gf-1-2').textContent).toContain('1/2');
  });

  it('opens movable TradingView Settings Modal for Gann Box (Price+Time levels, Diagonals, Visibility) and Trend Fib Extension (3-Point Coordinates)', () => {
    const gbDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('gannBox'),
      id: 'drw-gb-modal',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'gannBox',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1020, price: 160 },
      ],
      createdAtMs: Date.now(),
    };
    const extDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('trendFibExtension'),
      id: 'drw-ext-modal',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'trendFibExtension',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 140 },
        { timeSec: 1015, price: 120 },
      ],
      createdAtMs: Date.now(),
    };

    useAppStore.setState({
      drawings: [gbDrawing, extDrawing],
      editingDrawingId: 'drw-gb-modal',
    });

    const { rerender } = render(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title').textContent).toBe('Gann Box');
    expect(screen.getByTestId('fib-rows-list')).toBeTruthy();
    expect(screen.getByTestId('gann-time-rows-list')).toBeTruthy();

    // Toggle Gann Box diagonals off & disable 0.25 time level
    fireEvent.click(screen.getByTestId('drawing-gann-box-diagonals'));
    fireEvent.click(screen.getByTestId('gann-time-toggle-gbt-0.25'));
    const updatedGb = useAppStore.getState().drawings.find((d) => d.id === 'drw-gb-modal');
    expect(updatedGb?.showMiddleLine).toBe(false);
    expect(updatedGb?.gannTimeLevels?.find((l) => l.id === 'gbt-0.25')?.enabled).toBe(false);

    // Switch to View (Visibility) tab
    fireEvent.click(screen.getByTestId('drawing-settings-tab-view'));
    expect(screen.getByTestId('drawing-settings-panel-view')).toBeTruthy();

    // Switch modal to 3-point Trend-Based Fib Extension & verify Point 1, 2, 3 coordinates
    act(() => {
      useAppStore.setState({ editingDrawingId: 'drw-ext-modal' });
    });
    rerender(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title').textContent).toBe('Trend-Based Fib Extension');
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByTestId('drawing-shape-p0-price')).toBeTruthy();
    expect(screen.getByTestId('drawing-shape-p1-price')).toBeTruthy();
    expect(screen.getByTestId('drawing-shape-p2-price')).toBeTruthy();
  });

  it('computes exact Logarithmic-scale ratios, Liang-Barsky clips off-screen Gann Fan apexes, and handles inverted-scale Gann Box resize', () => {
    // 1. Log-scale geometric mean (sqrt(100 * 400) = 200 vs linear 250)
    expect(computeFibLevelPrice(100, 400, 0.5, false)).toBeCloseTo(250, 6);
    expect(computeFibLevelPrice(100, 400, 0.5, true)).toBeCloseTo(200, 6);
    // Log-scale Trend Fib Extension (100 -> 200 is 2x; projected from 150 at 1.0 => 300)
    expect(computeTrendFibExtPrice(100, 200, 150, 1.0, false, true)).toBeCloseTo(300, 6);
    expect(computeTrendFibExtPrice(100, 200, 150, 1.0, false, false)).toBeCloseTo(250, 6);
    // Log-scale Fib Channel preserves constant log ratio across A -> B
    const chLog = computeFibChannelPrices(
      { timeSec: 1000, price: 100 },
      { timeSec: 1010, price: 200 },
      { timeSec: 1000, price: 200 },
      0.5,
      false,
      true,
    );
    expect(chLog?.pr0).toBeCloseTo(Math.sqrt(100 * 200), 5);
    expect(chLog?.pr1).toBeCloseTo(200 * Math.SQRT2, 5);

    // 2. Liang-Barsky ray clip when Gann Fan apex is scrolled -200px OFF-SCREEN to the left!
    const clipped = clipRayToRect(-200, 200, 100, 50, 0, 0, 1000, 600);
    expect(clipped).not.toBeNull();
    expect(clipped!.sx).toBeCloseTo(0, 5);
    expect(clipped!.sy).toBeCloseTo(300, 5);
    expect(clipped!.ex).toBeCloseTo(600, 5);
    expect(clipped!.ey).toBeCloseTo(600, 5);
    // Completely off-screen ray culls cleanly
    expect(clipRayToRect(-200, -200, -100, -50, 0, 0, 1000, 600)).toBeNull();
    // Extended line segment clips strictly inside viewport bounds
    const seg = clipLineSegmentToRect(200, 300, 300, 300, true, true, 0, 0, 1000, 600);
    expect(seg).toEqual({ sx: 0, sy: 300, ex: 1000, ey: 300 });

    // 3. Rendering Gann Fan with off-screen apex (-300px left) STILL renders rays inside viewport
    const offscreenFan: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('gannFan'),
      id: 'drw-gf-off',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'gannFan',
      points: [
        { timeSec: 960, price: 140 }, // x = 100 + (-40)*10 = -300px (off-screen left!)
        { timeSec: 980, price: 150 }, // vx = +200, vy = -40 (aimed straight into viewport!)
      ],
      createdAtMs: Date.now(),
    };
    const fanM = buildRenderMocks(offscreenFan);
    const { rerender } = render(<svg>{renderFibGannDrawing(offscreenFan, false, fanM.ctx, fanM.frame)}</svg>);
    expect(screen.getByTestId('gann-fan-ray-drw-gf-off-gf-1-1')).toBeTruthy();

    // 4. Inverted price scale Gann Box top handle adjusts minP (not maxP!)
    const invGb: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('gannBox'),
      id: 'drw-gb-inv',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'gannBox',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1020, price: 160 },
      ],
      createdAtMs: Date.now(),
    };
    const invM = buildRenderMocks(invGb);
    // Inverted priceToCoordinate: larger price -> LARGER y (downward)
    const invCtrl = {
      timeToCoordinate: (t: number) => 100 + (t - 1000) * 10,
      priceToCoordinate: (p: number) => 100 + (p - 100) * 4,
      pointToCoordinate: (t: number, p: number) => ({ x: 100 + (t - 1000) * 10, y: 100 + (p - 100) * 4 }),
      getPriceScaleState: () => ({ scaleMode: 'regular', inverted: true, autoScale: true, supported: true, unsupportedReason: null }),
    };
    (invM.frame as unknown as { controller: typeof invCtrl }).controller = invCtrl;
    invM.frame.p0 = invCtrl.pointToCoordinate(1000, 100);
    rerender(<svg>{renderFibGannDrawing(invGb, false, invM.ctx, invM.frame)}</svg>);
    fireEvent.mouseDown(screen.getByTestId('drawing-resize-drw-gb-inv-n'));
    expect(invM.ctx.setDragBoxResize).toHaveBeenCalledWith(
      expect.objectContaining({
        drawingId: 'drw-gb-inv',
        adjustMinP: true,
        adjustMaxP: false,
      }),
    );
  });

  it('supports negative/decimal ratio typing with deep-cloned Cancel revert, Mobile 3-point touch creation, and Mobile Fib/Gann settings parity', () => {
    // 1. Mobile Drawing Rail includes all 6 Fib & Gann tools
    const railIds = DRAWING_RAIL_ITEMS.map((i) => i.id);
    for (const id of ['fibRetracement', 'trendFibExtension', 'fibChannel', 'gannBox', 'fibTimeZone', 'gannFan']) {
      expect(railIds).toContain(id);
    }

    // 2. Desktop Settings Modal: typing '-' -> '-0.272' commits cleanly & Cancel reverts deep-cloned levels
    const gb: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('gannBox'),
      id: 'drw-gb-cancel',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'gannBox',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1020, price: 160 },
      ],
      createdAtMs: Date.now(),
    };
    useAppStore.setState({ drawings: [gb], editingDrawingId: 'drw-gb-cancel' });
    render(<DrawingToolSettingsModal />);
    const ratioInput = screen.getByTestId('fib-row-ratio-gbp-0.5') as HTMLInputElement;
    fireEvent.focus(ratioInput);
    fireEvent.change(ratioInput, { target: { value: '-' } });
    expect(ratioInput.value).toBe('-');
    fireEvent.change(ratioInput, { target: { value: '-0.272' } });
    expect(
      useAppStore
        .getState()
        .drawings.find((d) => d.id === 'drw-gb-cancel')
        ?.fibLevels?.find((l) => l.id === 'gbp-0.5')?.ratio,
    ).toBe(-0.272);
    // Click Cancel -> reverts fibLevels cleanly back to 0.5!
    fireEvent.click(screen.getByTestId('drawing-settings-close-btn'));
    expect(
      useAppStore
        .getState()
        .drawings.find((d) => d.id === 'drw-gb-cancel')
        ?.fibLevels?.find((l) => l.id === 'gbp-0.5')?.ratio,
    ).toBe(0.5);

    cleanup();

    // 3. Mobile 3-point touch creation (Trend-Based Fib Extension commits ONLY on 3rd tap, never on 2nd!)
    const onAddDrawing = vi.fn();
    let tapIdx = 0;
    const fakeMobileCtrl = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 400, height: 300 }),
      coordinateToPoint: () => {
        tapIdx += 1;
        return { timeSec: 1000 + tapIdx * 10, price: 100 + tapIdx * 15 };
      },
      pointToCoordinate: (t: number, p: number) => ({ x: 40 + (t - 1000) * 5, y: 260 - (p - 100) * 2 }),
      timeToCoordinate: (t: number) => 40 + (t - 1000) * 5,
      priceToCoordinate: (p: number) => 260 - (p - 100) * 2,
      getPriceScaleState: () => ({ scaleMode: 'regular', inverted: false, autoScale: true, supported: true, unsupportedReason: null }),
      getViewportSyncSignature: () => 'sig-1',
      subscribeAfterPaint: () => () => {},
      hasAfterPaintSupport: () => true,
      setScrollEnabled: vi.fn(),
    } as unknown as import('../chart-engine/CandlestickChartController').CandlestickChartController;

    render(
      <MobileDrawingOverlay
        controller={fakeMobileCtrl}
        instrumentId="FYERS:NSE:NIFTY"
        drawings={[]}
        activeTool="trendFibExtension"
        pricePrecision={2}
        onAddDrawing={onAddDrawing}
      />,
    );
    const svg = screen.getByTestId('mobile-drawing-overlay');
    fireEvent.pointerDown(svg, { clientX: 50, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 120, clientY: 120, pointerId: 1 }); // Dragging >14px MUST NOT prematurely commit 3-pt tool!
    expect(onAddDrawing).not.toHaveBeenCalled();
    fireEvent.pointerDown(svg, { clientX: 120, clientY: 120, pointerId: 1 });
    expect(onAddDrawing).not.toHaveBeenCalled();
    fireEvent.pointerDown(svg, { clientX: 180, clientY: 160, pointerId: 1 });
    expect(onAddDrawing).toHaveBeenCalledTimes(1);
    expect(onAddDrawing.mock.calls[0][0].tool).toBe('trendFibExtension');
    expect(onAddDrawing.mock.calls[0][0].points).toHaveLength(3);

    cleanup();

    // 4. MobileDrawingSettingsModal exposes Fib/Gann controls (Reverse, Unicolor, Diagonals)
    const onUpdate = vi.fn();
    render(
      <MobileDrawingSettingsModal
        open={true}
        drawing={gb}
        palette={{
          bg: '#0B0F19',
          surface: '#111827',
          surfaceAlt: '#1E293B',
          inputBg: '#0F172A',
          border: '#1E293B',
          borderStrong: '#334155',
          text: '#CBD5E1',
          textStrong: '#F8FAFC',
          muted: '#94A3B8',
          accent: '#2962FF',
          accentSoft: 'rgba(41,98,255,0.16)',
          accentText: '#60A5FA',
          green: '#089981',
          red: '#F23645',
        }}
        onUpdate={onUpdate}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mobile-fib-gann-controls')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mobile-fib-reverse-btn'));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ fibReverse: true }));
    fireEvent.click(screen.getByTestId('mobile-gann-diagonals-btn'));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ showMiddleLine: false }));
  });
});
