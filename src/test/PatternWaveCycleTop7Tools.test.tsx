// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DRAWING_TOOLS_META,
  computeHarmonicLegRatio,
  formatElliottWaveLabel,
  getDefaultDrawingStyleForTool,
  getFixedMultiPointCount,
  isPatternWaveCycleTool,
  type ChartDrawingObject,
} from '../chart-engine';
import {
  ALL_DRAWING_TOOLS_META_MAP,
  PATTERN_WAVE_CYCLE_DRAWING_TOOLS,
} from '../components/layout/DrawingToolIcons';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { DrawingToolSettingsModal } from '../components/chart/DrawingToolSettingsModal';
import { renderPatternWaveDrawing } from '../components/chart/workspace/renderPatternWaveDrawings';
import { INTERACTIVE_DRAWING_TOOLS } from '../components/chart/workspace/chartWorkspaceHelpers';
import type { DrawingRenderContext, DrawingRenderFrame } from '../components/chart/workspace/drawingRenderTypes';
import { DRAWING_RAIL_ITEMS } from '../mobile/app/mobileAppConstants';
import { MobileDrawingOverlay } from '../mobile/MobileDrawingOverlay';
import { MobileDrawingSettingsModal } from '../mobile/MobileSettingsModals';
import { ALLOWED_DRAWING_TOOLS, sanitizeDrawingStyleSettings } from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';

function buildMockController(isLogScale = false) {
  return {
    timeToCoordinate: (t: number) => 80 + (t - 1000) * 10,
    priceToCoordinate: (p: number) => 520 - (p - 100) * 3,
    pointToCoordinate: (t: number, p: number) => ({
      x: 80 + (t - 1000) * 10,
      y: 520 - (p - 100) * 3,
    }),
    getPriceScaleState: () => ({
      scaleMode: isLogScale ? 'logarithmic' : 'regular',
      inverted: false,
      autoScale: true,
      supported: true,
      unsupportedReason: null,
    }),
  };
}

function buildRenderMocks(drawing: ChartDrawingObject, isLogScale = false): {
  ctx: DrawingRenderContext;
  frame: DrawingRenderFrame;
} {
  const controller = buildMockController(isLogScale);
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
    strokeColor: drawing.color || '#2962FF',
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

describe('Top 7 Chart Patterns, Elliott Waves & Cycles (TradingView Parity)', () => {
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

  it('registers all 7 tools across metadata, multi-point counts, sanitizers, icon map, and mobile drawing rail', () => {
    const top7 = [
      'xabcdPattern',
      'headAndShoulders',
      'abcdPattern',
      'trianglePattern',
      'elliottImpulse',
      'elliottCorrection',
      'cyclicLines',
    ] as const;

    expect(PATTERN_WAVE_CYCLE_DRAWING_TOOLS.map((t) => t.id)).toEqual([...top7]);
    const railIds = DRAWING_RAIL_ITEMS.map((i) => i.id);

    for (const id of top7) {
      expect(isPatternWaveCycleTool(id)).toBe(true);
      expect(ALLOWED_DRAWING_TOOLS.has(id)).toBe(true);
      expect(INTERACTIVE_DRAWING_TOOLS.has(id)).toBe(true);
      expect(ALL_DRAWING_TOOLS_META_MAP.has(id)).toBe(true);
      expect(DRAWING_TOOLS_META.some((m) => m.id === id)).toBe(true);
      expect(railIds).toContain(id);
    }

    // Exact multi-point counts
    expect(getFixedMultiPointCount('abcdPattern')).toBe(4);
    expect(getFixedMultiPointCount('trianglePattern')).toBe(4);
    expect(getFixedMultiPointCount('elliottCorrection')).toBe(4);
    expect(getFixedMultiPointCount('xabcdPattern')).toBe(5);
    expect(getFixedMultiPointCount('elliottImpulse')).toBe(6);
    expect(getFixedMultiPointCount('headAndShoulders')).toBe(7);
    expect(getFixedMultiPointCount('cyclicLines')).toBeNull();

    // Sanitizer preserves valid elliottDegree and rejects invalid values
    const sanValid = sanitizeDrawingStyleSettings({ elliottDegree: 'supercycle', showMiddleLine: false }, 'elliottImpulse');
    expect(sanValid.elliottDegree).toBe('supercycle');
    expect(sanValid.showMiddleLine).toBe(false);
    const sanInvalid = sanitizeDrawingStyleSettings({ elliottDegree: 'bogus_degree' }, 'elliottImpulse');
    expect(sanInvalid.elliottDegree).toBe('primary');

    // Harmonic leg ratio math (linear + log scale)
    expect(computeHarmonicLegRatio(100, 200, 200, 138.2, false)).toBeCloseTo(0.618, 3);
    expect(computeHarmonicLegRatio(100, 400, 400, 200, true)).toBeCloseTo(0.5, 5);
  });

  it('opens LeftDrawingBar Patterns/Elliott/Cycles flyout with all 7 tools, selects them, and toggles favorites', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-tool-patterns-trigger'));
    expect(screen.getByTestId('drawing-patterns-menu')).toBeTruthy();

    for (const id of [
      'xabcdPattern',
      'headAndShoulders',
      'abcdPattern',
      'trianglePattern',
      'elliottImpulse',
      'elliottCorrection',
      'cyclicLines',
    ]) {
      expect(screen.getByTestId(`drawing-pattern-option-${id}`)).toBeTruthy();
    }

    fireEvent.click(screen.getByTestId('drawing-pattern-fav-xabcdPattern'));
    expect(useAppStore.getState().favoriteDrawingTools).toContain('xabcdPattern');

    fireEvent.click(screen.getByTestId('drawing-pattern-option-elliottImpulse'));
    expect(useAppStore.getState().activeDrawingTool).toBe('elliottImpulse');
  });

  it('renders all 7 SVG tools with harmonic ratios, automatic H&S neckline, Elliott degrees, and O(1) bounded Cyclic Lines', () => {
    // 1. XABCD Pattern (X=100, A=200, B=138.2 => AB/XA=0.618, C=180, D=121.4 => AD/XA=0.786)
    const xabcd: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('xabcdPattern'),
      id: 'drw-xabcd',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'xabcdPattern',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 200 },
        { timeSec: 1020, price: 138.2 },
        { timeSec: 1030, price: 180 },
        { timeSec: 1040, price: 121.4 },
      ],
      createdAtMs: Date.now(),
    };
    const xm = buildRenderMocks(xabcd);
    const { rerender } = render(<svg>{renderPatternWaveDrawing(xabcd, false, xm.ctx, xm.frame)}</svg>);
    expect(screen.getByTestId('xabcd-wing-1-drw-xabcd')).toBeTruthy();
    expect(screen.getByTestId('xabcd-wing-2-drw-xabcd')).toBeTruthy();
    expect(screen.getByTestId('xabcd-ratio-xb-drw-xabcd').textContent).toBe('0.618');
    expect(screen.getByTestId('xabcd-ratio-xd-drw-xabcd').textContent).toBe('0.786');
    expect(screen.getByTestId('drawing-anchor-drw-xabcd-4')).toBeTruthy();

    // 2. Head & Shoulders (7 points + automatic Neckline)
    const hs: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('headAndShoulders'),
      id: 'drw-hs',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'headAndShoulders',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 140 },
        { timeSec: 1020, price: 115 },
        { timeSec: 1030, price: 170 },
        { timeSec: 1040, price: 118 },
        { timeSec: 1050, price: 142 },
        { timeSec: 1060, price: 105 },
      ],
      createdAtMs: Date.now(),
    };
    const hsm = buildRenderMocks(hs);
    rerender(<svg>{renderPatternWaveDrawing(hs, false, hsm.ctx, hsm.frame)}</svg>);
    expect(screen.getByTestId('hs-neckline-drw-hs')).toBeTruthy();
    expect(screen.getByTestId('drawing-shape-drw-hs').textContent).toContain('Left Shoulder');
    expect(screen.getByTestId('drawing-shape-drw-hs').textContent).toContain('Head');
    expect(screen.getByTestId('drawing-shape-drw-hs').textContent).toContain('Right Shoulder');
    expect(screen.getByTestId('drawing-anchor-drw-hs-6')).toBeTruthy();

    // 3. ABCD Pattern (4 points)
    const abcd: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('abcdPattern'),
      id: 'drw-abcd',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'abcdPattern',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 150 },
        { timeSec: 1020, price: 125 },
        { timeSec: 1030, price: 175 },
      ],
      createdAtMs: Date.now(),
    };
    const am = buildRenderMocks(abcd);
    rerender(<svg>{renderPatternWaveDrawing(abcd, false, am.ctx, am.frame)}</svg>);
    expect(screen.getByTestId('abcd-ratio-ac-drw-abcd').textContent).toBe('0.500');
    expect(screen.getByTestId('abcd-ratio-bd-drw-abcd').textContent).toContain('1.00×AB');

    // 4. Triangle Pattern (4 points)
    const tri: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('trianglePattern'),
      id: 'drw-tri',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'trianglePattern',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 160 },
        { timeSec: 1020, price: 115 },
        { timeSec: 1030, price: 145 },
      ],
      createdAtMs: Date.now(),
    };
    const tm = buildRenderMocks(tri);
    rerender(<svg>{renderPatternWaveDrawing(tri, false, tm.ctx, tm.frame)}</svg>);
    expect(screen.getByTestId('drawing-shape-drw-tri').textContent).toContain('A');
    expect(screen.getByTestId('drawing-shape-drw-tri').textContent).toContain('D');

    // 5. Elliott Impulse Wave (Supercycle degree => I..V)
    const ew: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('elliottImpulse'),
      id: 'drw-ew',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'elliottImpulse',
      elliottDegree: 'supercycle',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 130 },
        { timeSec: 1015, price: 115 },
        { timeSec: 1030, price: 175 },
        { timeSec: 1040, price: 155 },
        { timeSec: 1055, price: 195 },
      ],
      createdAtMs: Date.now(),
    };
    const ewm = buildRenderMocks(ew);
    rerender(<svg>{renderPatternWaveDrawing(ew, false, ewm.ctx, ewm.frame)}</svg>);
    expect(screen.getByTestId('elliott-lines-drw-ew')).toBeTruthy();
    expect(screen.getByTestId('drawing-shape-drw-ew').textContent).toContain('III');
    expect(screen.getByTestId('drawing-shape-drw-ew').textContent).toContain('V');
    expect(formatElliottWaveLabel('elliottCorrection', 3, 'intermediate')).toBe('(C)');

    // 6. Cyclic Lines (tiny 0.1s step still cleanly bounded to <= 180 lines!)
    const cyc: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('cyclicLines'),
      id: 'drw-cyc',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'cyclicLines',
      points: [
        { timeSec: 1010, price: 120 },
        { timeSec: 1010.1, price: 120 },
      ],
      createdAtMs: Date.now(),
    };
    const cm = buildRenderMocks(cyc);
    const { container } = render(<svg>{renderPatternWaveDrawing(cyc, false, cm.ctx, cm.frame)}</svg>);
    const renderedCycles = container.querySelectorAll('[data-testid^="cyclic-line-drw-cyc-"]');
    expect(renderedCycles.length).toBeGreaterThan(5);
    expect(renderedCycles.length).toBeLessThanOrEqual(180);
  });

  it('opens movable Settings Modal for Elliott Impulse (Wave Degree + 6 coordinates) & Head and Shoulders (Neckline + 7 coordinates)', () => {
    const ew: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('elliottImpulse'),
      id: 'drw-ew-modal',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'elliottImpulse',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 130 },
        { timeSec: 1015, price: 115 },
        { timeSec: 1030, price: 175 },
        { timeSec: 1040, price: 155 },
        { timeSec: 1055, price: 195 },
      ],
      createdAtMs: Date.now(),
    };
    const hs: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('headAndShoulders'),
      id: 'drw-hs-modal',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'headAndShoulders',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 140 },
        { timeSec: 1020, price: 115 },
        { timeSec: 1030, price: 170 },
        { timeSec: 1040, price: 118 },
        { timeSec: 1050, price: 142 },
        { timeSec: 1060, price: 105 },
      ],
      createdAtMs: Date.now(),
    };

    useAppStore.setState({ drawings: [ew, hs], editingDrawingId: 'drw-ew-modal' });
    const { rerender } = render(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title').textContent).toBe('Elliott Impulse Wave (12345)');

    // Change Wave Degree to supercycle & toggle Wave Lines off
    fireEvent.change(screen.getByTestId('drawing-elliott-degree'), { target: { value: 'supercycle' } });
    fireEvent.click(screen.getByTestId('drawing-option-middle-line'));
    const updatedEw = useAppStore.getState().drawings.find((d) => d.id === 'drw-ew-modal');
    expect(updatedEw?.elliottDegree).toBe('supercycle');
    expect(updatedEw?.showMiddleLine).toBe(false);

    // Shape tab exposes all 6 wave coordinates
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    for (let i = 0; i < 6; i += 1) {
      expect(screen.getByTestId(`drawing-shape-p${i}-price`)).toBeTruthy();
    }

    // Switch to Head and Shoulders & verify Neckline + Extend + 7 coordinates
    act(() => {
      useAppStore.setState({ editingDrawingId: 'drw-hs-modal' });
    });
    rerender(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title').textContent).toBe('Head and Shoulders');
    expect(screen.getByTestId('drawing-option-middle-line')).toBeTruthy();
    expect(screen.getByTestId('drawing-option-extend-right')).toBeTruthy();
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    for (let i = 0; i < 7; i += 1) {
      expect(screen.getByTestId(`drawing-shape-p${i}-price`)).toBeTruthy();
    }
  });

  it('supports Mobile 5-tap XABCD touch creation and MobileSettingsModals Pattern/Elliott controls', () => {
    const onAddDrawing = vi.fn();
    let tapIdx = 0;
    const fakeCtrl = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 400, height: 300 }),
      coordinateToPoint: () => {
        tapIdx += 1;
        return { timeSec: 1000 + tapIdx * 10, price: 100 + (tapIdx % 2 === 0 ? 40 : 10) };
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

    render(
      <MobileDrawingOverlay
        controller={fakeCtrl}
        instrumentId="FYERS:NSE:NIFTY"
        drawings={[]}
        activeTool="xabcdPattern"
        pricePrecision={2}
        onAddDrawing={onAddDrawing}
      />,
    );
    const svg = screen.getByTestId('mobile-drawing-overlay');
    // Taps 1..4 (including drag > 14px) MUST NOT commit yet
    fireEvent.pointerDown(svg, { clientX: 40, clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 110, clientY: 140, pointerId: 1 });
    fireEvent.pointerDown(svg, { clientX: 110, clientY: 140, pointerId: 1 });
    fireEvent.pointerDown(svg, { clientX: 170, clientY: 190, pointerId: 1 });
    fireEvent.pointerDown(svg, { clientX: 230, clientY: 120, pointerId: 1 });
    expect(onAddDrawing).not.toHaveBeenCalled();

    // Tap 5 commits XABCD with 5 points
    fireEvent.pointerDown(svg, { clientX: 290, clientY: 210, pointerId: 1 });
    expect(onAddDrawing).toHaveBeenCalledTimes(1);
    expect(onAddDrawing.mock.calls[0][0].tool).toBe('xabcdPattern');
    expect(onAddDrawing.mock.calls[0][0].points).toHaveLength(5);

    cleanup();

    const ew: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('elliottImpulse'),
      id: 'drw-ew-mob',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'elliottImpulse',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1010, price: 130 },
      ],
      createdAtMs: Date.now(),
    };
    const onUpdate = vi.fn();
    render(
      <MobileDrawingSettingsModal
        open={true}
        drawing={ew}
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
    expect(screen.getByTestId('mobile-pattern-wave-controls')).toBeTruthy();
    fireEvent.change(screen.getByTestId('mobile-elliott-degree-select'), { target: { value: 'minute' } });
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ elliottDegree: 'minute' }));
    fireEvent.click(screen.getByTestId('mobile-elliott-lines-btn'));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ showMiddleLine: false }));
  });

  it('culls off-screen pattern badges, preserves extended H&S neckline off-screen, stabilizes Cyclic Lines band parity, and keeps Mobile vertical time fallback', () => {
    // 1. Completely off-screen XABCD (all x < -200) early-outs cleanly to null
    const offscreenXabcd: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('xabcdPattern'),
      id: 'drw-xabcd-off',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'xabcdPattern',
      points: [
        { timeSec: 900, price: 100 },
        { timeSec: 910, price: 150 },
        { timeSec: 920, price: 120 },
        { timeSec: 930, price: 140 },
        { timeSec: 940, price: 110 },
      ],
      createdAtMs: Date.now(),
    };
    const offM = buildRenderMocks(offscreenXabcd);
    const { container, rerender } = render(
      <svg>{renderPatternWaveDrawing(offscreenXabcd, false, offM.ctx, offM.frame)}</svg>,
    );
    expect(container.querySelector('[data-testid="drawing-shape-drw-xabcd-off"]')).toBeNull();

    // 2. Partially off-screen XABCD (X at x = -120 off-screen left, A..D visible): X badge MUST NOT pile up on border
    const partialXabcd: ChartDrawingObject = {
      ...offscreenXabcd,
      id: 'drw-xabcd-part',
      points: [
        { timeSec: 980, price: 100 }, // x = -120 (off-screen left!)
        { timeSec: 1010, price: 180 }, // x = +180 (visible)
        { timeSec: 1020, price: 130 },
        { timeSec: 1030, price: 165 },
        { timeSec: 1040, price: 120 },
      ],
    };
    const partM = buildRenderMocks(partialXabcd);
    rerender(<svg>{renderPatternWaveDrawing(partialXabcd, false, partM.ctx, partM.frame)}</svg>);
    const partText = screen.getByTestId('drawing-shape-drw-xabcd-part').textContent || '';
    expect(partText).not.toContain('X');
    expect(partText).toContain('A');
    expect(partText).toContain('D');

    // 3. Off-screen Head & Shoulders with extendRight=true STILL renders its clipped Neckline across viewport
    const offHsExt: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('headAndShoulders'),
      id: 'drw-hs-ext-off',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'headAndShoulders',
      extendRight: true,
      points: [
        { timeSec: 900, price: 110 },
        { timeSec: 910, price: 140 },
        { timeSec: 920, price: 125 },
        { timeSec: 930, price: 165 },
        { timeSec: 940, price: 125 },
        { timeSec: 950, price: 140 },
        { timeSec: 960, price: 110 },
      ],
      createdAtMs: Date.now(),
    };
    const hsOffM = buildRenderMocks(offHsExt);
    rerender(<svg>{renderPatternWaveDrawing(offHsExt, false, hsOffM.ctx, hsOffM.frame)}</svg>);
    expect(screen.getByTestId('hs-neckline-drw-hs-ext-off')).toBeTruthy();

    // 4. Cyclic Lines: 15s cycle label on seconds chart + stable mathematical parity band keys (only even k!)
    const cyc15s: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('cyclicLines'),
      id: 'drw-cyc-15s',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'cyclicLines',
      showFill: true,
      points: [
        { timeSec: 1005, price: 120 },
        { timeSec: 1020, price: 120 }, // 15s delta => 150px step
      ],
      createdAtMs: Date.now(),
    };
    const c15M = buildRenderMocks(cyc15s);
    rerender(<svg>{renderPatternWaveDrawing(cyc15s, false, c15M.ctx, c15M.frame)}</svg>);
    expect(screen.getByTestId('drawing-shape-drw-cyc-15s').textContent).toContain('15s cycle');
    const bandEls = Array.from(container.querySelectorAll('[data-testid^="cyclic-band-drw-cyc-15s-"]'));
    expect(bandEls.length).toBeGreaterThan(0);
    for (const el of bandEls) {
      const kNum = Number(el.getAttribute('data-testid')?.replace('cyclic-band-drw-cyc-15s-', ''));
      expect(((kNum % 2) + 2) % 2).toBe(0);
    }

    cleanup();

    // 5. Mobile Cyclic Lines renders cleanly even when priceToCoordinate returns null (log scale off-scale anchor)
    const nullPriceCtrl = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 400, height: 300 }),
      coordinateToPoint: () => ({ timeSec: 1000, price: 100 }),
      pointToCoordinate: () => null, // Price projection failed (e.g. off-scale log price)
      timeToCoordinate: (t: number) => 40 + (t - 1000) * 10,
      priceToCoordinate: () => null,
      getPriceScaleState: () => ({ scaleMode: 'logarithmic', inverted: false, autoScale: true, supported: true, unsupportedReason: null }),
      getViewportSyncSignature: () => 'sig-log',
      subscribeAfterPaint: () => () => {},
      hasAfterPaintSupport: () => true,
      setScrollEnabled: vi.fn(),
    } as unknown as import('../chart-engine/CandlestickChartController').CandlestickChartController;

    const mobCyc: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('cyclicLines'),
      id: 'drw-mob-cyc',
      instrumentId: 'FYERS:NSE:NIFTY',
      tool: 'cyclicLines',
      points: [
        { timeSec: 1005, price: -5 },
        { timeSec: 1015, price: -5 },
      ],
      createdAtMs: Date.now(),
    };
    const { container: mobContainer } = render(
      <MobileDrawingOverlay
        controller={nullPriceCtrl}
        instrumentId="FYERS:NSE:NIFTY"
        drawings={[mobCyc]}
        activeTool="crosshair"
        pricePrecision={2}
        onAddDrawing={vi.fn()}
      />,
    );
    // Must render vertical lines despite null priceToCoordinate AND zero shaded rects (default showFill=false)!
    expect(mobContainer.querySelectorAll('line').length).toBeGreaterThan(4);
    expect(mobContainer.querySelectorAll('g > rect').length).toBe(0);
  });
});
