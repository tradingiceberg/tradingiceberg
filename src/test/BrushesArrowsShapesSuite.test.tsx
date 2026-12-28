// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DRAWING_TOOLS_META,
  buildCurvePointsWithControl,
  buildDoubleCurvePointsWithControls,
  getDefaultDrawingStyleForTool,
  getFixedMultiPointCount,
  isShapeArrowBrushTool,
  type ChartDrawingObject,
} from '../chart-engine';
import {
  ALL_DRAWING_TOOLS_META_MAP,
  ARROW_DRAWING_TOOLS,
  GEOMETRIC_SHAPE_DRAWING_TOOLS,
} from '../components/layout/DrawingToolIcons';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { DrawingToolSettingsModal } from '../components/chart/DrawingToolSettingsModal';
import { renderShapeArrowDrawing } from '../components/chart/workspace/renderShapeArrowDrawings';
import { INTERACTIVE_DRAWING_TOOLS } from '../components/chart/workspace/chartWorkspaceHelpers';
import type { DrawingRenderContext, DrawingRenderFrame } from '../components/chart/workspace/drawingRenderTypes';
import { DRAWING_RAIL_ITEMS } from '../mobile/app/mobileAppConstants';
import { MobileDrawingOverlay } from '../mobile/MobileDrawingOverlay';
import { MobileDrawingSettingsModal } from '../mobile/MobileSettingsModals';
import { ALLOWED_DRAWING_TOOLS } from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';

function buildMockController() {
  return {
    timeToCoordinate: (t: number) => 100 + (t - 1000) * 10,
    priceToCoordinate: (p: number) => 500 - (p - 100) * 3,
    pointToCoordinate: (t: number, p: number) => ({
      x: 100 + (t - 1000) * 10,
      y: 500 - (p - 100) * 3,
    }),
    getPriceScaleState: () => ({
      scaleMode: 'regular',
      inverted: false,
      autoScale: true,
      supported: true,
      unsupportedReason: null,
    }),
  };
}

function buildRenderMocks(drawing: ChartDrawingObject): {
  ctx: DrawingRenderContext;
  frame: DrawingRenderFrame;
} {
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
    strokeWidth: drawing.lineWidth ?? defaults.lineWidth,
    lineStyle: 'solid',
    opacity: drawing.opacity ?? defaults.opacity,
    strokeColor: drawing.color || '#2962FF',
    dash: undefined,
    isSelected: true,
    isHovered: false,
    isDraggingThis: false,
    showHandles: true,
    isItemLocked: false,
    effectiveStrokeW: drawing.lineWidth ?? defaults.lineWidth,
    labelText: '',
    labelEnabled: false,
    labelFontSize: 11,
    labelFamily: 'Inter',
    labelColor: '#FFFFFF',
    labelWeight: 600,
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

describe('Brushes, Arrows & Geometric Shapes Suite (13 New TradingView Tools)', () => {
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

  it('registers all 13 new Brushes, Arrows & Shapes tools across metadata, sanitizers, icon collections, and mobile rail', () => {
    const newTools = [
      'highlighter',
      'arrowMarker',
      'arrow',
      'arrowMarkUp',
      'arrowMarkDown',
      'rotatedRectangle',
      'circle',
      'ellipse',
      'polyline',
      'triangle',
      'arc',
      'curve',
      'doubleCurve',
    ] as const;

    const railIds = DRAWING_RAIL_ITEMS.map((i) => i.id);
    for (const id of newTools) {
      expect(isShapeArrowBrushTool(id)).toBe(true);
      expect(ALLOWED_DRAWING_TOOLS.has(id)).toBe(true);
      expect(INTERACTIVE_DRAWING_TOOLS.has(id)).toBe(true);
      expect(ALL_DRAWING_TOOLS_META_MAP.has(id)).toBe(true);
      expect(DRAWING_TOOLS_META.some((m) => m.id === id)).toBe(true);
      expect(railIds).toContain(id);
    }

    expect(ARROW_DRAWING_TOOLS.map((t) => t.id)).toEqual([
      'arrowMarker',
      'arrow',
      'arrowMarkUp',
      'arrowMarkDown',
    ]);
    expect(GEOMETRIC_SHAPE_DRAWING_TOOLS.map((t) => t.id)).toEqual([
      'rectangle',
      'rotatedRectangle',
      'path',
      'circle',
      'ellipse',
      'polyline',
      'triangle',
      'arc',
      'curve',
      'doubleCurve',
    ]);

    expect(getFixedMultiPointCount('rotatedRectangle')).toBe(3);
    expect(getFixedMultiPointCount('ellipse')).toBe(3);
    expect(getFixedMultiPointCount('triangle')).toBe(3);
    expect(getFixedMultiPointCount('arc')).toBe(3);
    expect(getFixedMultiPointCount('circle')).toBeNull();
    expect(getFixedMultiPointCount('curve')).toBeNull();
    expect(getFixedMultiPointCount('doubleCurve')).toBeNull();

    const curvePts = buildCurvePointsWithControl({ timeSec: 1000, price: 100 }, { timeSec: 1020, price: 140 });
    expect(curvePts).toHaveLength(3);
    const dblPts = buildDoubleCurvePointsWithControls({ timeSec: 1000, price: 100 }, { timeSec: 1030, price: 160 });
    expect(dblPts).toHaveLength(4);
  });

  it('opens TradingView Brushes/Arrows/Shapes flyout with all 16 tools, supports favorites, and honors Alt+Shift+R for Rectangle', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-tool-brush-text-trigger'));
    const menu = screen.getByTestId('drawing-brush-text-menu');
    expect(menu).toBeTruthy();

    for (const id of [
      'brush',
      'highlighter',
      'arrowMarker',
      'arrow',
      'arrowMarkUp',
      'arrowMarkDown',
      'rectangle',
      'rotatedRectangle',
      'path',
      'circle',
      'ellipse',
      'polyline',
      'triangle',
      'arc',
      'curve',
      'doubleCurve',
    ]) {
      expect(screen.getByTestId(`drawing-brush-text-option-${id}`)).toBeTruthy();
    }

    fireEvent.click(screen.getByTestId('drawing-brush-text-fav-highlighter'));
    expect(useAppStore.getState().favoriteDrawingTools).toContain('highlighter');

    fireEvent.click(screen.getByTestId('drawing-brush-text-option-doubleCurve'));
    expect(useAppStore.getState().activeDrawingTool).toBe('doubleCurve');

    // Alt + Shift + R activates Rectangle
    fireEvent.keyDown(window, { key: 'R', altKey: true, shiftKey: true });
    expect(useAppStore.getState().activeDrawingTool).toBe('rectangle');
  });

  it('renders all 13 new tools accurately with orthogonal 90° Rotated Rectangle, Bezier Arc/Curve passing through handle C, and Double Curve S-shape', () => {
    const base = { instrumentId: 'FYERS:NSE:NIFTY', createdAtMs: Date.now() };

    // 1. Highlighter
    const hl: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('highlighter'),
      ...base,
      id: 'drw-hl',
      tool: 'highlighter',
      points: [
        { timeSec: 1000, price: 110 },
        { timeSec: 1010, price: 130 },
        { timeSec: 1020, price: 120 },
      ],
    };
    const hlm = buildRenderMocks(hl);
    const { rerender } = render(<svg>{renderShapeArrowDrawing(hl, false, hlm.ctx, hlm.frame)}</svg>);
    expect(Number(screen.getByTestId('highlighter-path-drw-hl').getAttribute('stroke-width'))).toBeGreaterThanOrEqual(12);

    // 2. Arrow & Arrow Marker & Arrow Mark Up/Down
    const arr: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('arrow'),
      ...base,
      id: 'drw-arr',
      tool: 'arrow',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1020, price: 140 },
      ],
    };
    const arrm = buildRenderMocks(arr);
    rerender(<svg>{renderShapeArrowDrawing(arr, false, arrm.ctx, arrm.frame)}</svg>);
    expect(screen.getByTestId('arrow-head-end-drw-arr')).toBeTruthy();

    const arrM: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('arrowMarker'),
      ...base,
      id: 'drw-arrm',
      tool: 'arrowMarker',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1020, price: 140 },
      ],
    };
    const arrmM = buildRenderMocks(arrM);
    rerender(<svg>{renderShapeArrowDrawing(arrM, false, arrmM.ctx, arrmM.frame)}</svg>);
    expect(screen.getByTestId('arrow-marker-body-drw-arrm')).toBeTruthy();

    const upM: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('arrowMarkUp'),
      ...base,
      id: 'drw-up',
      tool: 'arrowMarkUp',
      points: [{ timeSec: 1010, price: 120 }],
    };
    const upMocks = buildRenderMocks(upM);
    rerender(<svg>{renderShapeArrowDrawing(upM, false, upMocks.ctx, upMocks.frame)}</svg>);
    expect(screen.getByTestId('arrow-mark-up-drw-up')).toBeTruthy();

    const dnM: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('arrowMarkDown'),
      ...base,
      id: 'drw-dn',
      tool: 'arrowMarkDown',
      points: [{ timeSec: 1010, price: 150 }],
    };
    const dnMocks = buildRenderMocks(dnM);
    rerender(<svg>{renderShapeArrowDrawing(dnM, false, dnMocks.ctx, dnMocks.frame)}</svg>);
    expect(screen.getByTestId('arrow-mark-down-drw-dn')).toBeTruthy();

    // 3. Rotated Rectangle — verify true 90° orthogonality between edges AB and AD!
    const rRect: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('rotatedRectangle'),
      ...base,
      id: 'drw-rrect',
      tool: 'rotatedRectangle',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1020, price: 140 },
        { timeSec: 1015, price: 170 },
      ],
    };
    const rrm = buildRenderMocks(rRect);
    rerender(<svg>{renderShapeArrowDrawing(rRect, false, rrm.ctx, rrm.frame)}</svg>);
    const ptsAttr = screen.getByTestId('rotated-rect-body-drw-rrect').getAttribute('points') || '';
    const verts = ptsAttr.split(' ').map((pair) => pair.split(',').map(Number));
    expect(verts).toHaveLength(4);
    const dot =
      (verts[1][0] - verts[0][0]) * (verts[3][0] - verts[0][0]) +
      (verts[1][1] - verts[0][1]) * (verts[3][1] - verts[0][1]);
    expect(Math.abs(dot)).toBeLessThan(1e-3);

    // 4. Circle, Ellipse, Triangle, Polyline
    const circ: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('circle'),
      ...base,
      id: 'drw-circ',
      tool: 'circle',
      points: [
        { timeSec: 1010, price: 130 },
        { timeSec: 1020, price: 130 },
      ],
    };
    const cm = buildRenderMocks(circ);
    rerender(<svg>{renderShapeArrowDrawing(circ, false, cm.ctx, cm.frame)}</svg>);
    expect(Number(screen.getByTestId('circle-body-drw-circ').getAttribute('r'))).toBeCloseTo(100, 3);

    const ell: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('ellipse'),
      ...base,
      id: 'drw-ell',
      tool: 'ellipse',
      points: [
        { timeSec: 1000, price: 120 },
        { timeSec: 1020, price: 120 },
        { timeSec: 1010, price: 140 },
      ],
    };
    const em = buildRenderMocks(ell);
    rerender(<svg>{renderShapeArrowDrawing(ell, false, em.ctx, em.frame)}</svg>);
    expect(Number(screen.getByTestId('ellipse-body-drw-ell').getAttribute('rx'))).toBeCloseTo(100, 3);
    expect(Number(screen.getByTestId('ellipse-body-drw-ell').getAttribute('ry'))).toBeCloseTo(60, 3);

    const tri: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('triangle'),
      ...base,
      id: 'drw-tri',
      tool: 'triangle',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1015, price: 150 },
        { timeSec: 1025, price: 110 },
      ],
    };
    const tm = buildRenderMocks(tri);
    rerender(<svg>{renderShapeArrowDrawing(tri, false, tm.ctx, tm.frame)}</svg>);
    expect(screen.getByTestId('triangle-body-drw-tri')).toBeTruthy();

    const polyOpen: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('polyline'),
      ...base,
      id: 'drw-poly-open',
      tool: 'polyline',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 140 },
        { timeSec: 1020, price: 130 },
        { timeSec: 1030, price: 105 },
      ],
    };
    const pmo = buildRenderMocks(polyOpen);
    rerender(<svg>{renderShapeArrowDrawing(polyOpen, false, pmo.ctx, pmo.frame)}</svg>);
    // Open polyline by default does NOT force-close into a filled polygon
    expect(screen.queryByTestId('polyline-fill-drw-poly-open')).toBeNull();

    const polyClosed: ChartDrawingObject = {
      ...polyOpen,
      id: 'drw-poly',
      showFill: true,
    };
    const pm = buildRenderMocks(polyClosed);
    rerender(<svg>{renderShapeArrowDrawing(polyClosed, false, pm.ctx, pm.frame)}</svg>);
    expect(screen.getByTestId('polyline-fill-drw-poly')).toBeTruthy();

    // 5. Arc & Curve (Q = 2*C - 0.5*(A+B)) & Double Curve (cubic Bezier)
    const arcD: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('arc'),
      ...base,
      id: 'drw-arc',
      tool: 'arc',
      points: [
        { timeSec: 1000, price: 100 }, // (100, 500)
        { timeSec: 1020, price: 100 }, // (300, 500)
        { timeSec: 1010, price: 150 }, // (200, 350) => Q = (200, 200) so curve passes right through (200, 350)!
      ],
    };
    const acm = buildRenderMocks(arcD);
    rerender(<svg>{renderShapeArrowDrawing(arcD, false, acm.ctx, acm.frame)}</svg>);
    expect(screen.getByTestId('arc-path-drw-arc').getAttribute('d')).toBe('M 100 500 Q 200 200 300 500');

    const crvD: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('curve'),
      ...base,
      id: 'drw-crv',
      tool: 'curve',
      points: buildCurvePointsWithControl({ timeSec: 1000, price: 100 }, { timeSec: 1020, price: 140 }),
    };
    const cvm = buildRenderMocks(crvD);
    rerender(<svg>{renderShapeArrowDrawing(crvD, false, cvm.ctx, cvm.frame)}</svg>);
    expect(screen.getByTestId('curve-path-drw-crv').getAttribute('d')).toContain(' Q ');

    const dblD: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('doubleCurve'),
      ...base,
      id: 'drw-dbl',
      tool: 'doubleCurve',
      points: buildDoubleCurvePointsWithControls({ timeSec: 1000, price: 100 }, { timeSec: 1030, price: 160 }),
    };
    const dbm = buildRenderMocks(dblD);
    rerender(<svg>{renderShapeArrowDrawing(dblD, false, dbm.ctx, dbm.frame)}</svg>);
    expect(screen.getByTestId('doubleCurve-path-drw-dbl').getAttribute('d')).toContain(' C ');
    expect(screen.getByTestId('drawing-anchor-drw-dbl-3')).toBeTruthy();
  });

  it('opens Settings Modal for Rotated Rectangle (3 coordinates + Fill), Double Curve (4 coordinates + Arrows), and supports Mobile touch creation', () => {
    const rRect: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('rotatedRectangle'),
      id: 'drw-rr-modal',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'rotatedRectangle',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1020, price: 140 },
        { timeSec: 1015, price: 170 },
      ],
      createdAtMs: Date.now(),
    };
    const dbl: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('doubleCurve'),
      id: 'drw-dbl-modal',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'doubleCurve',
      points: buildDoubleCurvePointsWithControls({ timeSec: 1000, price: 100 }, { timeSec: 1030, price: 160 }),
      createdAtMs: Date.now(),
    };

    useAppStore.setState({ drawings: [rRect, dbl], editingDrawingId: 'drw-rr-modal' });
    const { rerender } = render(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title').textContent).toBe('Rotated Rectangle');
    expect(screen.getByTestId('drawing-appearance-show-fill')).toBeTruthy();
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByTestId('drawing-shape-p0-price')).toBeTruthy();
    expect(screen.getByTestId('drawing-shape-p1-price')).toBeTruthy();
    expect(screen.getByTestId('drawing-shape-p2-price')).toBeTruthy();

    act(() => {
      useAppStore.setState({ editingDrawingId: 'drw-dbl-modal' });
    });
    rerender(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title').textContent).toBe('Double Curve');
    expect(screen.getByTestId('drawing-option-arrow-end')).toBeTruthy();
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByTestId('drawing-shape-p3-price')).toBeTruthy();

    cleanup();

    // Mobile 1-tap arrowMarkUp + 2-tap doubleCurve (commits 4 points!)
    const onAddDrawing = vi.fn();
    let tapIdx = 0;
    const fakeCtrl = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 400, height: 300 }),
      coordinateToPoint: () => {
        tapIdx += 1;
        return { timeSec: 1000 + tapIdx * 10, price: 100 + tapIdx * 12 };
      },
      pointToCoordinate: (t: number, p: number) => ({ x: 40 + (t - 1000) * 4, y: 260 - (p - 100) * 2 }),
      timeToCoordinate: (t: number) => 40 + (t - 1000) * 4,
      priceToCoordinate: (p: number) => 260 - (p - 100) * 2,
      getPriceScaleState: () => ({ scaleMode: 'regular', inverted: false, autoScale: true, supported: true, unsupportedReason: null }),
      getViewportSyncSignature: () => 'sig-1',
      subscribeAfterPaint: () => () => {},
      hasAfterPaintSupport: () => true,
      setScrollEnabled: vi.fn(),
    } as unknown as import('../chart-engine/CandlestickChartController').CandlestickChartController;

    const { rerender: rerenderMob } = render(
      <MobileDrawingOverlay
        controller={fakeCtrl}
        instrumentId="FYERS:NSE:NIFTY"
        drawings={[]}
        activeTool="arrowMarkUp"
        pricePrecision={2}
        onAddDrawing={onAddDrawing}
      />,
    );
    fireEvent.pointerDown(screen.getByTestId('mobile-drawing-overlay'), { clientX: 80, clientY: 160, pointerId: 1 });
    expect(onAddDrawing).toHaveBeenCalledTimes(1);
    expect(onAddDrawing.mock.calls[0][0].tool).toBe('arrowMarkUp');

    rerenderMob(
      <MobileDrawingOverlay
        controller={fakeCtrl}
        instrumentId="FYERS:NSE:NIFTY"
        drawings={[]}
        activeTool="doubleCurve"
        pricePrecision={2}
        onAddDrawing={onAddDrawing}
      />,
    );
    fireEvent.pointerDown(screen.getByTestId('mobile-drawing-overlay'), { clientX: 60, clientY: 200, pointerId: 2 });
    fireEvent.pointerDown(screen.getByTestId('mobile-drawing-overlay'), { clientX: 220, clientY: 120, pointerId: 2 });
    expect(onAddDrawing).toHaveBeenCalledTimes(2);
    expect(onAddDrawing.mock.calls[1][0].tool).toBe('doubleCurve');
    expect(onAddDrawing.mock.calls[1][0].points).toHaveLength(4);

    cleanup();

    const onUpdate = vi.fn();
    render(
      <MobileDrawingSettingsModal
        open={true}
        drawing={rRect}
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
    expect(screen.getByLabelText('Toggle Fill Background')).toBeTruthy();
    expect(screen.getByLabelText('Label Text')).toBeTruthy();
  });

  it('guarantees strictly positive Log-Scale curve controls, O(1) off-screen culling, extended Arrow clipping, and Mobile text/hit-stroke parity', () => {
    // 1. Extreme drop 100 -> 1 on Log Scale MUST produce strictly positive control prices!
    const crvLog = buildCurvePointsWithControl(
      { timeSec: 1000, price: 100 },
      { timeSec: 990, price: 1 },
      true,
    );
    expect(crvLog[2].price).toBeGreaterThan(0);
    expect(Number.isFinite(crvLog[2].price)).toBe(true);

    const dblLog = buildDoubleCurvePointsWithControls(
      { timeSec: 1000, price: 100 },
      { timeSec: 1030, price: 1 },
      true,
    );
    expect(dblLog[2].price).toBeGreaterThan(0);
    expect(dblLog[3].price).toBeGreaterThan(0);

    // 2. Completely off-screen Highlighter, Triangle & Rotated Rectangle early-out to null
    const offHl: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('highlighter'),
      id: 'drw-hl-off',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'highlighter',
      points: [
        { timeSec: 900, price: 110 },
        { timeSec: 910, price: 120 },
      ],
      createdAtMs: Date.now(),
    };
    const hlOffM = buildRenderMocks(offHl);
    const { container, rerender } = render(
      <svg>{renderShapeArrowDrawing(offHl, false, hlOffM.ctx, hlOffM.frame)}</svg>,
    );
    expect(container.querySelector('[data-testid="drawing-shape-drw-hl-off"]')).toBeNull();

    // 3. Extended Arrow whose anchors are off-screen left STILL renders clipped line across viewport, without stray off-screen arrowhead!
    const extArrow: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('arrow'),
      id: 'drw-arr-ext',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'arrow',
      extendRight: true,
      points: [
        { timeSec: 950, price: 120 }, // x = -400
        { timeSec: 970, price: 120 }, // x = -200 (off-screen left!)
      ],
      createdAtMs: Date.now(),
    };
    const extM = buildRenderMocks(extArrow);
    rerender(<svg>{renderShapeArrowDrawing(extArrow, false, extM.ctx, extM.frame)}</svg>);
    expect(screen.getByTestId('drawing-shape-drw-arr-ext')).toBeTruthy();
    expect(screen.queryByTestId('arrow-head-end-drw-arr-ext')).toBeNull();

    cleanup();

    // 4. Mobile Circle with custom label renders both wide hit stroke and text label
    const fakeCtrl = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 400, height: 300 }),
      coordinateToPoint: () => ({ timeSec: 1000, price: 100 }),
      pointToCoordinate: (t: number, p: number) => ({ x: 40 + (t - 1000) * 4, y: 260 - (p - 100) * 2 }),
      timeToCoordinate: (t: number) => 40 + (t - 1000) * 4,
      priceToCoordinate: (p: number) => 260 - (p - 100) * 2,
      getPriceScaleState: () => ({ scaleMode: 'regular', inverted: false, autoScale: true, supported: true, unsupportedReason: null }),
      getViewportSyncSignature: () => 'sig-1',
      subscribeAfterPaint: () => () => {},
      hasAfterPaintSupport: () => true,
      setScrollEnabled: vi.fn(),
    } as unknown as import('../chart-engine/CandlestickChartController').CandlestickChartController;

    const mobCirc: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('circle'),
      id: 'drw-mob-circ',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'circle',
      text: 'Liquidity Zone',
      showText: true,
      points: [
        { timeSec: 1020, price: 140 },
        { timeSec: 1030, price: 140 },
      ],
      createdAtMs: Date.now(),
    };
    const { container: mobCont } = render(
      <MobileDrawingOverlay
        controller={fakeCtrl}
        instrumentId="FYERS:NSE:NIFTY"
        drawings={[mobCirc]}
        activeTool="crosshair"
        pricePrecision={2}
        onAddDrawing={vi.fn()}
      />,
    );
    expect(mobCont.textContent).toContain('Liquidity Zone');
    // Wide transparent hit stroke present for finger tap usability
    expect(mobCont.querySelector('circle[stroke="transparent"][stroke-width="24"]')).toBeTruthy();
  });
});
