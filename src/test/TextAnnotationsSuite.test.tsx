// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DRAWING_TOOLS_META,
  TEXT_ANNOTATION_TOOL_SET,
  getDefaultDrawingStyleForTool,
  getPatternPointLabels,
  isAnyTextTool,
  isDrawingVisibleAtReplayCutoff,
  isTextAnnotationTool,
  type ChartDrawingObject,
} from '../chart-engine';
import {
  ALL_DRAWING_TOOLS_META_MAP,
  TEXT_ANNOTATION_DRAWING_TOOLS,
} from '../components/layout/DrawingToolIcons';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { DrawingToolSettingsModal } from '../components/chart/DrawingToolSettingsModal';
import { renderDrawingElement } from '../components/chart/workspace/renderDrawingElement';
import { INTERACTIVE_DRAWING_TOOLS } from '../components/chart/workspace/chartWorkspaceHelpers';
import type { DrawingRenderContext } from '../components/chart/workspace/drawingRenderTypes';
import { DRAWING_RAIL_ITEMS } from '../mobile/app/mobileAppConstants';
import { MobileDrawingOverlay } from '../mobile/MobileDrawingOverlay';
import { ALLOWED_DRAWING_TOOLS, sanitizeUserDrawings } from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';

const NEW_TEXT_ANNOTATION_TOOLS = [
  'anchoredText',
  'note',
  'priceNote',
  'callout',
  'comment',
  'priceLabel',
  'flagMark',
] as const;

function buildMockController(options?: { forceNullProjection?: boolean }) {
  return {
    timeToCoordinate: (t: number) => (options?.forceNullProjection ? null : 100 + (t - 1000) * 10),
    priceToCoordinate: (p: number) => (options?.forceNullProjection ? null : 500 - (p - 100) * 3),
    pointToCoordinate: (t: number, p: number) =>
      options?.forceNullProjection
        ? null
        : {
            x: 100 + (t - 1000) * 10,
            y: 500 - (p - 100) * 3,
          },
    coordinateToPoint: (x: number, y: number) => ({
      timeSec: Math.round(1000 + (x - 100) / 10),
      price: Number((100 + (500 - y) / 3).toFixed(2)),
    }),
    getPlotAreaBounds: () => ({ left: 0, top: 0, width: 1000, height: 600 }),
    hasAfterPaintSupport: () => true,
    subscribeAfterPaint: () => () => {},
    subscribeVisibleRangeChange: () => () => {},
    getPriceScaleState: () => ({
      scaleMode: 'regular',
      inverted: false,
      autoScale: true,
      supported: true,
      unsupportedReason: null,
    }),
  };
}

function buildRenderCtx(
  selectedId: string,
  options?: { forceNullProjection?: boolean; appTheme?: 'dark' | 'light' | 'black' | 'midnight' | 'nebula' },
): DrawingRenderContext {
  const controller = buildMockController(options);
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
    candles: [],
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

describe('Text & Annotations Suite (7 New TradingView Tools + Existing Text)', () => {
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

  it('registers all 7 new Text & Annotation tools in engine metadata, sanitizers, icons, interactive tools, and Mobile rail', () => {
    expect(TEXT_ANNOTATION_TOOL_SET.size).toBe(7);
    expect(TEXT_ANNOTATION_DRAWING_TOOLS.length).toBe(8);
    expect(isAnyTextTool('text')).toBe(true);

    const railIds = new Set(DRAWING_RAIL_ITEMS.map((item) => item.id));
    for (const toolId of NEW_TEXT_ANNOTATION_TOOLS) {
      expect(isTextAnnotationTool(toolId)).toBe(true);
      expect(isAnyTextTool(toolId)).toBe(true);
      expect(ALLOWED_DRAWING_TOOLS.has(toolId)).toBe(true);
      expect(INTERACTIVE_DRAWING_TOOLS.has(toolId)).toBe(true);
      expect(DRAWING_TOOLS_META.some((m) => m.id === toolId)).toBe(true);
      expect(ALL_DRAWING_TOOLS_META_MAP.has(toolId)).toBe(true);
      expect(railIds.has(toolId)).toBe(true);
      expect(getPatternPointLabels(toolId).length).toBeGreaterThanOrEqual(1);
      const defs = getDefaultDrawingStyleForTool(toolId);
      expect(defs.color).toMatch(/^#[0-9A-F]{6}$/i);
    }

    // Sanitizer preserves & clamps anchoredText screen ratios [0.02, 0.98]
    const sanitized = sanitizeUserDrawings([
      {
        id: 'drw_anc_1',
        instrumentId: 'NSE:NIFTY50',
        tool: 'anchoredText',
        points: [{ timeSec: 1700000000, price: 25350 }],
        text: 'Daily Bias: Bullish',
        anchorXRatio: 1.5,
        anchorYRatio: -0.4,
        color: '#2962FF',
        createdAtMs: Date.now(),
      },
    ]);
    expect(sanitized).toHaveLength(1);
    expect(sanitized[0].anchorXRatio).toBe(0.98);
    expect(sanitized[0].anchorYRatio).toBe(0.02);
  });

  it('upgrades LeftDrawingBar Text button into a TradingView split-flyout with all 8 tools and favorite stars while preserving drawing-tool-text', () => {
    render(<LeftDrawingBar />);

    // Direct click on main T button preserves backward-compatible 'text' activation
    fireEvent.click(screen.getByTestId('drawing-tool-text'));
    expect(useAppStore.getState().activeDrawingTool).toBe('text');

    // Open Text & Annotations flyout
    fireEvent.click(screen.getByTestId('drawing-tool-text-trigger'));
    expect(screen.getByTestId('drawing-text-menu')).toBeInTheDocument();

    for (const id of ['text', ...NEW_TEXT_ANNOTATION_TOOLS]) {
      expect(screen.getByTestId(`drawing-text-option-${id}`)).toBeInTheDocument();
      expect(screen.getByTestId(`drawing-text-fav-${id}`)).toBeInTheDocument();
    }

    // Favorite Callout and select Anchored Text
    fireEvent.click(screen.getByTestId('drawing-text-fav-callout'));
    expect(useAppStore.getState().favoriteDrawingTools).toContain('callout');

    fireEvent.click(screen.getByTestId('drawing-text-option-anchoredText'));
    expect(useAppStore.getState().activeDrawingTool).toBe('anchoredText');
    expect(screen.queryByTestId('drawing-text-menu')).not.toBeInTheDocument();
  });

  it('renders all 7 Desktop SVG Text & Annotation tools accurately, including off-screen-immune Anchored Text and right-edge auto-flipping Price Label', () => {
    const anchoredDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('anchoredText'),
      id: 'd-anchored',
      instrumentId: 'NSE:NIFTY50',
      tool: 'anchoredText',
      points: [{ timeSec: 1000, price: 25000 }],
      anchorXRatio: 0.25,
      anchorYRatio: 0.2,
      text: 'Macro Bias\nBullish',
      createdAtMs: 1,
    };

    // Even when controller.pointToCoordinate returns NULL (chart panned far away), Anchored Text MUST still render!
    const { container: ancContainer } = render(
      <svg width={1000} height={600}>
        {renderDrawingElement(anchoredDrawing, false, buildRenderCtx('d-anchored', { forceNullProjection: true }))}
      </svg>,
    );
    expect(ancContainer.querySelector('[data-testid="anchored-text-box-d-anchored"]')).toBeTruthy();
    expect(ancContainer.textContent).toContain('Macro Bias');
    expect(ancContainer.textContent).toContain('Bullish');

    const otherDrawings: ChartDrawingObject[] = [
      {
        ...getDefaultDrawingStyleForTool('note'),
        id: 'd-note',
        instrumentId: 'NSE:NIFTY50',
        tool: 'note',
        points: [
          { timeSec: 1010, price: 150 },
          { timeSec: 1025, price: 175 },
        ],
        text: 'Supply Zone',
        createdAtMs: 2,
      },
      {
        ...getDefaultDrawingStyleForTool('priceNote'),
        id: 'd-pnote',
        instrumentId: 'NSE:NIFTY50',
        tool: 'priceNote',
        points: [
          { timeSec: 1015, price: 165.2 },
          { timeSec: 1030, price: 185 },
        ],
        text: 'Breakout',
        createdAtMs: 3,
      },
      {
        ...getDefaultDrawingStyleForTool('callout'),
        id: 'd-callout',
        instrumentId: 'NSE:NIFTY50',
        tool: 'callout',
        points: [
          { timeSec: 1020, price: 160 },
          { timeSec: 1038, price: 190 },
        ],
        text: 'Sweep High',
        createdAtMs: 4,
      },
      {
        ...getDefaultDrawingStyleForTool('comment'),
        id: 'd-comment',
        instrumentId: 'NSE:NIFTY50',
        tool: 'comment',
        points: [{ timeSec: 1022, price: 140 }],
        text: 'Volume Spike',
        createdAtMs: 5,
      },
      {
        ...getDefaultDrawingStyleForTool('priceLabel'),
        id: 'd-plabel',
        instrumentId: 'NSE:NIFTY50',
        tool: 'priceLabel',
        points: [{ timeSec: 1085, price: 182.45 }], // Near right edge (x=950) -> flips cleanly leftward
        text: 'Entry',
        createdAtMs: 6,
      },
      {
        ...getDefaultDrawingStyleForTool('flagMark'),
        id: 'd-flag',
        instrumentId: 'NSE:NIFTY50',
        tool: 'flagMark',
        points: [{ timeSec: 1030, price: 155 }],
        text: 'TP1',
        showText: true,
        createdAtMs: 7,
      },
    ];

    const { container } = render(
      <svg width={1000} height={600}>
        {otherDrawings.map((d) => renderDrawingElement(d, false, buildRenderCtx(d.id)))}
      </svg>,
    );

    expect(container.querySelector('[data-testid="note-leader-d-note"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="note-box-d-note"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="price-note-value-d-pnote"]')?.textContent).toBe('165.20');
    expect(container.querySelector('[data-testid="callout-tail-d-callout"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="callout-box-d-callout"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="comment-bubble-d-comment"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="price-label-tag-d-plabel"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="price-label-text-d-plabel"]')?.textContent).toBe('182.45 · Entry');
    expect(container.querySelector('[data-testid="flag-mark-pennant-d-flag"]')).toBeTruthy();

    // Verify Price Label near right edge (x=950) flipped leftward so tip is rightmost vertex
    const plabelPts = (container.querySelector('[data-testid="price-label-tag-d-plabel"]')?.getAttribute('points') || '')
      .split(' ')
      .map((pair) => Number(pair.split(',')[0]));
    expect(Math.max(...plabelPts)).toBe(950);
    expect(Math.min(...plabelPts)).toBeLessThan(950);
  });

  it('opens movable Settings Modal for Anchored Text (Screen Anchor X/Y %) and Callout (2-Point Coordinates + Fill + Text)', () => {
    const anchored: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('anchoredText'),
      id: 'd-set-anc',
      instrumentId: 'NSE:NIFTY50',
      tool: 'anchoredText',
      points: [{ timeSec: 1700000000, price: 25350 }],
      anchorXRatio: 0.3,
      anchorYRatio: 0.4,
      text: 'Pinned Note',
      createdAtMs: 10,
    };
    const callout: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('callout'),
      id: 'd-set-call',
      instrumentId: 'NSE:NIFTY50',
      tool: 'callout',
      points: [
        { timeSec: 1700000000, price: 25300 },
        { timeSec: 1700003600, price: 25400 },
      ],
      text: 'Liquidity Grab',
      createdAtMs: 11,
    };

    useAppStore.setState({
      drawings: [anchored, callout],
      editingDrawingId: 'd-set-anc',
      selectedDrawingId: 'd-set-anc',
    });

    const { rerender } = render(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Anchored Text');
    expect(screen.getByTestId('drawing-appearance-show-fill')).toBeInTheDocument();

    // Switch to Coordinates (Shape) tab -> Screen Anchor X% / Y%
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    const xInput = screen.getByTestId('drawing-anchored-x-pct') as HTMLInputElement;
    expect(xInput.value).toBe('30');
    fireEvent.change(xInput, { target: { value: '65' } });
    expect(useAppStore.getState().drawings[0].anchorXRatio).toBeCloseTo(0.65, 2);

    // Switch modal to Callout -> 2 named coordinates (Pointer Tip / Callout Box)
    act(() => {
      useAppStore.setState({ editingDrawingId: 'd-set-call', selectedDrawingId: 'd-set-call' });
    });
    rerender(<DrawingToolSettingsModal />);
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Callout');
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByText('POINTER TIP')).toBeInTheDocument();
    expect(screen.getByText('CALLOUT BOX')).toBeInTheDocument();
  });

  it('supports Mobile rendering and touch creation for Text & Annotation tools', () => {
    const onAddDrawing = vi.fn();
    const controller = buildMockController();
    const existingDrawings: ChartDrawingObject[] = [
      {
        ...getDefaultDrawingStyleForTool('anchoredText'),
        id: 'm-anc',
        instrumentId: 'NSE:NIFTY50',
        tool: 'anchoredText',
        points: [{ timeSec: 1000, price: 100 }],
        anchorXRatio: 0.4,
        anchorYRatio: 0.3,
        text: 'Mobile Pin',
        createdAtMs: 1,
      },
      {
        ...getDefaultDrawingStyleForTool('priceLabel'),
        id: 'm-pl',
        instrumentId: 'NSE:NIFTY50',
        tool: 'priceLabel',
        points: [{ timeSec: 1010, price: 25351.2 }],
        createdAtMs: 2,
      },
      {
        ...getDefaultDrawingStyleForTool('flagMark'),
        id: 'm-fl',
        instrumentId: 'NSE:NIFTY50',
        tool: 'flagMark',
        points: [{ timeSec: 1020, price: 165 }],
        text: 'Pivot',
        createdAtMs: 3,
      },
      {
        ...getDefaultDrawingStyleForTool('callout'),
        id: 'm-co',
        instrumentId: 'NSE:NIFTY50',
        tool: 'callout',
        points: [
          { timeSec: 1015, price: 150 },
          { timeSec: 1030, price: 180 },
        ],
        text: 'Target',
        createdAtMs: 4,
      },
    ];

    const { container } = render(
      <MobileDrawingOverlay
        controller={controller as never}
        instrumentId="NSE:NIFTY50"
        activeTool="flagMark"
        drawings={existingDrawings}
        selectedDrawingId="m-anc"
        candles={[]}
        pricePrecision={2}
        timeframe="15m"
        onAddDrawing={onAddDrawing}
        onUpdateDrawing={vi.fn()}
        onSelectDrawing={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-testid="mobile-anchored-text-m-anc"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="mobile-price-label-m-pl"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="mobile-flag-mark-m-fl"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="mobile-callout-m-co"]')).toBeTruthy();

    // Single-tap Flag Mark creation on Mobile
    const surface = container.querySelector('[data-testid="mobile-drawing-overlay"]') as HTMLElement;
    expect(surface).toBeTruthy();
    fireEvent.pointerDown(surface, { clientX: 250, clientY: 200, pointerId: 1, button: 0 });
    expect(onAddDrawing).toHaveBeenCalledTimes(1);
    expect(onAddDrawing.mock.calls[0][0].tool).toBe('flagMark');
  });

  it('passes deep-audit edge cases: Bar Replay anchoredText immunity, top-edge Comment flip, Light-theme Flag halo, degenerate Callout guard, and Settings Cancel revert', () => {
    // 1. Bar Replay keeps screen-pinned anchoredText visible even when rewound far earlier, while hiding future Note
    expect(
      isDrawingVisibleAtReplayCutoff(
        { tool: 'anchoredText', points: [{ timeSec: 1800000000, price: 25000 }] },
        1700000000_000,
      ),
    ).toBe(true);
    expect(
      isDrawingVisibleAtReplayCutoff(
        { tool: 'note', points: [{ timeSec: 1800000000, price: 25000 }] },
        1700000000_000,
      ),
    ).toBe(false);

    // 2. Comment near top viewport edge (y=14) flips downward cleanly without clipping
    const topComment: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('comment'),
      id: 'audit-top-comment',
      instrumentId: 'NSE:NIFTY50',
      tool: 'comment',
      points: [{ timeSec: 1020, price: 262 }], // 500 - (262 - 100) * 3 = 14px
      text: 'Top Edge Note',
      createdAtMs: 1,
    };
    // 3. Callout with coincident points (A == B) suppresses degenerate tail with zero NaN
    const flatCallout: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('callout'),
      id: 'audit-flat-callout',
      instrumentId: 'NSE:NIFTY50',
      tool: 'callout',
      points: [
        { timeSec: 1020, price: 150 },
        { timeSec: 1020, price: 150 },
      ],
      text: 'Compact',
      createdAtMs: 2,
    };
    // 4. Flag Mark on Light theme uses bright white halo instead of dark charcoal
    const lightFlag: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('flagMark'),
      id: 'audit-light-flag',
      instrumentId: 'NSE:NIFTY50',
      tool: 'flagMark',
      points: [{ timeSec: 1025, price: 160 }],
      text: 'Bull Flag',
      showText: true,
      createdAtMs: 3,
    };

    const { container } = render(
      <svg width={1000} height={600}>
        {renderDrawingElement(topComment, false, buildRenderCtx('audit-top-comment', { appTheme: 'light' }))}
        {renderDrawingElement(flatCallout, false, buildRenderCtx('audit-flat-callout', { appTheme: 'light' }))}
        {renderDrawingElement(lightFlag, false, buildRenderCtx('audit-light-flag', { appTheme: 'light' }))}
      </svg>,
    );

    const commentGroup = container.querySelector('[data-testid="drawing-shape-audit-top-comment"]');
    expect(commentGroup?.getAttribute('data-flipped-down')).toBe('true');
    expect(container.querySelector('[data-testid="callout-box-audit-flat-callout"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="callout-tail-audit-flat-callout"]')).toBeNull();
    const flagText = container.querySelector('[data-testid="drawing-shape-audit-light-flag"] text') as SVGTextElement | null;
    expect(flagText?.style.stroke).toContain('255, 255, 255');

    // 5. Settings Modal Cancel reverts anchoredText anchorXRatio cleanly back to snapshot
    const anc: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('anchoredText'),
      id: 'audit-cancel-anc',
      instrumentId: 'NSE:NIFTY50',
      tool: 'anchoredText',
      points: [{ timeSec: 1700000000, price: 25350 }],
      anchorXRatio: 0.3,
      anchorYRatio: 0.4,
      text: 'Original',
      createdAtMs: 4,
    };
    useAppStore.setState({
      drawings: [anc],
      editingDrawingId: 'audit-cancel-anc',
      selectedDrawingId: 'audit-cancel-anc',
    });
    render(<DrawingToolSettingsModal />);
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    fireEvent.change(screen.getByTestId('drawing-anchored-x-pct'), { target: { value: '80' } });
    expect(useAppStore.getState().drawings[0].anchorXRatio).toBeCloseTo(0.8, 2);
    fireEvent.click(screen.getByTestId('drawing-settings-cancel-btn'));
    expect(useAppStore.getState().drawings[0].anchorXRatio).toBeCloseTo(0.3, 2);
  });
});
