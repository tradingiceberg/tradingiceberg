// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultDrawingStyleForTool, type ChartDrawingObject } from '../chart-engine';
import { ChartAlertsOverlay } from '../components/chart/ChartAlertsOverlay';
import { DrawingQuickToolbar } from '../components/chart/DrawingQuickToolbar';
import { CreateAlertDialog } from '../components/alerts/CreateAlertDialog';
import { ObjectTreePanel } from '../components/layout/ObjectTreePanel';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { DEFAULT_MULTI_CHART_SYNC } from '../store/types';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, PriceAlertItem } from '../types/market';
import {
  evaluateIndicatorAlertCondition,
  interpolateChannelBoundsAtTime,
} from '../utils/alertEngine';

function buildMockChartController() {
  return {
    priceToCoordinate: (price: number) => 400 - (price - 100) * 2,
    timeToCoordinate: (t: number) => 80 + (t - 1000) * 5,
    coordinateToPoint: (x: number, y: number) => ({
      timeSec: Math.round(1000 + (x - 80) / 5),
      price: Number((100 + (400 - y) / 2).toFixed(2)),
    }),
    hasAfterPaintSupport: () => false,
    subscribeAfterPaint: () => () => {},
    subscribeVisibleRangeChange: () => () => {},
  };
}

function buildCandles(): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < 12; i += 1) {
    const tMs = (1000 + i * 86400) * 1000;
    const base = 100 + i * 2;
    out.push({
      symbol: 'BTCUSDT',
      timeframe: '1D',
      openTimeMs: tMs,
      open: base,
      high: base + 5,
      low: base - 4,
      close: base + 1,
      volume: 1000,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(tMs).toISOString(),
    });
  }
  return out;
}

describe('Chart-Draggable Alerts, Channel/52W Alerts & TradingView Object Tree Pro', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (typeof window.localStorage?.clear === 'function') {
      window.localStorage.clear();
    }
    useAppStore.setState({
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      drawingGroups: [],
      selectedDrawingId: null,
      editingDrawingId: null,
      drawingsHidden: false,
      drawingsLocked: false,
      alerts: [],
      isCreateAlertModalOpen: false,
      createAlertTarget: null,
      activeTriggeredAlertToast: null,
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '15m',
      multiChartLayout: '1x',
      multiChartSync: { ...DEFAULT_MULTI_CHART_SYNC },
      isReplayActive: false,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('drags horizontal alert lines directly on ChartAlertsOverlay to move targetPrice, supports inline Edit modal, Pause, and Delete', () => {
    const alert: PriceAlertItem = {
      id: 'al-drag-1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTCUSDT @ 150',
      targetPrice: 150, // y = 400 - (150 - 100) * 2 = 300
      condition: 'crossing',
      triggerMode: 'once',
      status: 'ACTIVE',
      sourceKind: 'price',
      playSound: false,
      showToast: false,
      createdAtMs: 1000,
    };
    useAppStore.setState({ alerts: [alert] });

    const ctrl = buildMockChartController();
    const { getByTestId } = render(
      <>
        <ChartAlertsOverlay
          chartSettings={{
            ...DEFAULT_CHART_SETTINGS,
            alertsShowPriceLines: true,
            alertsShowMarkers: true,
            alertsShowLabels: true,
            alertsShowActive: true,
            alertsShowExpired: true,
          }}
          effectiveInstrumentId="BINANCE:SPOT:BTCUSDT"
          selectedSymbol="BTCUSDT"
          effectivePrecision={2}
          appTheme="dark"
          plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
          controllerRef={{ current: ctrl as never }}
          svgTick={1}
        />
        <CreateAlertDialog />
      </>,
    );

    const overlay = getByTestId('chart-alerts-overlay');
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 500,
      right: 800,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    // Drag alert hit line from y=300 up to y=200 -> price = 100 + (400 - 200)/2 = 200
    const hitLine = getByTestId('chart-alert-drag-hit-al-drag-1');
    fireEvent.mouseDown(hitLine, { button: 0, clientY: 300 });
    fireEvent.mouseMove(window, { clientY: 200 });
    fireEvent.mouseUp(window);

    const moved = useAppStore.getState().alerts.find((a) => a.id === 'al-drag-1');
    expect(moved?.targetPrice).toBe(200);
    expect(moved?.displayName).toBe('BTCUSDT @ 200');

    // Hover pill -> inline Edit opens CreateAlertDialog in Edit mode and saves cleanly
    fireEvent.mouseEnter(getByTestId('chart-alert-pill-wrap-al-drag-1'));
    fireEvent.click(getByTestId('chart-alert-edit-al-drag-1'));
    expect(screen.getByTestId('create-alert-modal')).toBeInTheDocument();
    expect(screen.getByTestId('alert-modal-submit')).toHaveTextContent('Save Changes');
    fireEvent.change(screen.getByTestId('alert-price-input'), { target: { value: '225' } });
    fireEvent.click(screen.getByTestId('alert-modal-submit'));

    expect(useAppStore.getState().alerts).toHaveLength(1);
    expect(useAppStore.getState().alerts[0].targetPrice).toBe(225);

    // Inline Pause, Resume & Delete
    fireEvent.mouseEnter(getByTestId('chart-alert-pill-wrap-al-drag-1'));
    fireEvent.click(getByTestId('chart-alert-toggle-al-drag-1'));
    expect(useAppStore.getState().alerts[0].status).toBe('DISABLED');

    fireEvent.mouseEnter(getByTestId('chart-alert-pill-wrap-al-drag-1'));
    fireEvent.click(getByTestId('chart-alert-toggle-al-drag-1'));
    expect(useAppStore.getState().alerts[0].status).toBe('ACTIVE');

    fireEvent.mouseEnter(getByTestId('chart-alert-pill-wrap-al-drag-1'));
    fireEvent.click(getByTestId('chart-alert-delete-al-drag-1'));
    expect(useAppStore.getState().alerts).toHaveLength(0);
  });

  it('evaluates Parallel Channel upper/lower boundary alerts (linear & log), 52-Week High/Low breakout alerts, and auto-syncs alerts when drawings move', () => {
    // 1. Parallel Channel linear bounds
    const bounds = interpolateChannelBoundsAtTime(
      {
        timeSec1: 1000,
        price1: 100,
        timeSec2: 1100,
        price2: 120,
        timeSec3: 1050,
        price3: 140, // +30 above baseline (110 at t=1050)
      },
      1150, // baseline = 130, upper = 160
    );
    expect(bounds).not.toBeNull();
    expect(bounds!.lower).toBeCloseTo(130, 3);
    expect(bounds!.upper).toBeCloseTo(160, 3);

    // Log-Scale geometric channel bounds
    const logBounds = interpolateChannelBoundsAtTime(
      {
        timeSec1: 1000,
        price1: 100,
        timeSec2: 1100,
        price2: 100,
        timeSec3: 1050,
        price3: 200,
        isLogScale: true,
      },
      1200,
    );
    expect(logBounds!.lower).toBeCloseTo(100, 3);
    expect(logBounds!.upper).toBeCloseTo(200, 3);

    // 2. Live channel alert triggers when price crosses upper boundary
    const chAlert = useAppStore.getState().addPriceAlert({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTCUSDT Parallel Channel',
      targetPrice: 160,
      condition: 'crossing',
      triggerMode: 'once',
      sourceKind: 'drawing_channel',
      drawingId: 'drw-ch-1',
      trendlineAnchor: {
        timeSec1: 1000,
        price1: 100,
        timeSec2: 1100,
        price2: 120,
        timeSec3: 1050,
        price3: 140,
      },
      status: 'ACTIVE',
      playSound: false,
      showToast: false,
      soundType: 'thin',
    });

    // Seed baseline below upper boundary (155 < 160 at t=1150), then cross above (162 >= 160)
    useAppStore.getState().evaluatePriceAlerts('BINANCE:SPOT:BTCUSDT', 155, 1150);
    expect(useAppStore.getState().alerts.find((a) => a.id === chAlert.id)?.status).toBe('ACTIVE');
    useAppStore.getState().evaluatePriceAlerts('BINANCE:SPOT:BTCUSDT', 162, 1150);
    expect(useAppStore.getState().alerts.find((a) => a.id === chAlert.id)?.status).toBe('TRIGGERED');

    // 3. 52-Week High/Low indicator breakout alert
    const candles = buildCandles();
    const priorMaxHigh = Math.max(...candles.slice(0, -1).map((c) => c.high));
    const breakoutCandles = candles.map((c, idx) =>
      idx === candles.length - 1 ? { ...c, close: priorMaxHigh + 10, high: priorMaxHigh + 12 } : c,
    );
    const hlEval = evaluateIndicatorAlertCondition(
      {
        id: 'al-52w',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: 'BTCUSDT 52W High/Low',
        targetPrice: 1,
        condition: 'crossing_up',
        triggerMode: 'once',
        sourceKind: 'indicator_52w_hl',
        indicatorPeriod: 52,
        status: 'ACTIVE',
        playSound: false,
        showToast: false,
        createdAtMs: 1,
      },
      breakoutCandles,
    );
    expect(hlEval.triggered).toBe(true);
    expect(hlEval.detail).toContain('High Breakout');

    // 4. Moving a linked horizontal line drawing auto-syncs its ACTIVE alert price!
    const hlineDrawing: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('hline'),
      id: 'drw-hl-sync',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'hline',
      points: [{ timeSec: 1000, price: 150 }],
      createdAtMs: 1,
    };
    useAppStore.getState().addDrawing(hlineDrawing);
    const linkedAlert = useAppStore.getState().addPriceAlert({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTCUSDT @ 150',
      targetPrice: 150,
      condition: 'crossing',
      triggerMode: 'once',
      sourceKind: 'price',
      drawingId: 'drw-hl-sync',
      status: 'ACTIVE',
      playSound: false,
      showToast: false,
      soundType: 'thin',
    });

    useAppStore.getState().updateDrawing('drw-hl-sync', [{ timeSec: 1000, price: 188.5 }]);
    const synced = useAppStore.getState().alerts.find((a) => a.id === linkedAlert.id);
    expect(synced?.targetPrice).toBe(188.5);
    expect(synced?.displayName).toBe('BTCUSDT @ 188.5');
  });

  it('upgrades ObjectTreePanel with Drawing Folders, Z-Order reordering, Clone, Search filter, and Multi-Chart Sync toggles', () => {
    const d1: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('hline'),
      id: 'drw-1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'hline',
      points: [{ timeSec: 1000, price: 100 }],
      text: 'Weekly Support',
      createdAtMs: 1,
    };
    const d2: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('parallelChannel'),
      id: 'drw-2',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'parallelChannel',
      points: [
        { timeSec: 1000, price: 110 },
        { timeSec: 1100, price: 130 },
        { timeSec: 1050, price: 145 },
      ],
      text: 'Main Uptrend Channel',
      createdAtMs: 2,
    };

    useAppStore.setState({
      drawings: [d1, d2],
      selectedDrawingId: 'drw-2',
      multiChartLayout: '2h',
    });

    render(<ObjectTreePanel />);

    // Multi-Chart Sync bar is visible in 2h layout & toggles Drawings sync
    expect(screen.getByTestId('object-tree-multichart-sync')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('object-tree-sync-drawings'));
    expect(useAppStore.getState().multiChartSync.drawings).toBe(false);

    // Create Folder -> auto-assigns currently selected drawing (drw-2)
    fireEvent.click(screen.getByTestId('object-tree-create-group'));
    fireEvent.change(screen.getByTestId('object-tree-group-name-input'), { target: { value: 'HTF Structure' } });
    fireEvent.click(screen.getByTestId('object-tree-group-save-btn'));

    const grp = useAppStore.getState().drawingGroups[0];
    expect(grp?.name).toBe('HTF Structure');
    expect(useAppStore.getState().drawings.find((d) => d.id === 'drw-2')?.groupId).toBe(grp.id);

    // Toggle Folder visibility cascades to member drawing
    fireEvent.click(screen.getByTestId(`object-tree-group-visible-${grp.id}`));
    expect(useAppStore.getState().drawings.find((d) => d.id === 'drw-2')?.visible).toBe(false);

    // Delete Folder preserves drawings cleanly (ungroups drw-2)
    fireEvent.click(screen.getByTestId(`object-tree-group-delete-${grp.id}`));
    expect(useAppStore.getState().drawingGroups).toHaveLength(0);
    expect(useAppStore.getState().drawings.find((d) => d.id === 'drw-2')?.groupId).toBeUndefined();

    // Z-Order: drw-1 is index 0, drw-2 is index 1 (top). Clicking Move Up on drw-1 moves it to index 1!
    fireEvent.click(screen.getByTestId('desktop-object-tree-up-drw-1'));
    expect(useAppStore.getState().drawings.map((d) => d.id)).toEqual(['drw-2', 'drw-1']);

    // Clone drw-1 -> 3 drawings total, clone selected, clean offset
    fireEvent.click(screen.getByTestId('desktop-object-tree-clone-drw-1'));
    expect(useAppStore.getState().drawings).toHaveLength(3);
    const cloned = useAppStore.getState().drawings[2];
    expect(cloned.id).not.toBe('drw-1');
    expect(cloned.points[0].price).toBeGreaterThan(100);

    // Live Search filters drawings immediately
    fireEvent.change(screen.getByTestId('object-tree-search'), { target: { value: 'Channel' } });
    expect(screen.getByTestId('desktop-object-tree-drawing-drw-2')).toBeInTheDocument();
    expect(screen.queryByTestId('desktop-object-tree-drawing-drw-1')).not.toBeInTheDocument();
  });

  it('exposes Parallel Channel alert creation and Clone button on DrawingQuickToolbar', () => {
    const channel: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('parallelChannel'),
      id: 'dqt-ch-1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'parallelChannel',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1100, price: 120 },
        { timeSec: 1050, price: 135 },
      ],
      createdAtMs: 1,
    };
    useAppStore.setState({ drawings: [channel], selectedDrawingId: 'dqt-ch-1' });

    render(
      <DrawingQuickToolbar
        drawing={channel}
        globalLocked={false}
        onUpdate={vi.fn()}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('drawing-quick-alert'));
    const target = useAppStore.getState().createAlertTarget;
    expect(target?.sourceKind).toBe('drawing_channel');
    expect(target?.trendlineAnchor?.price3).toBe(135);

    act(() => {
      fireEvent.click(screen.getByTestId('drawing-quick-clone'));
    });
    expect(useAppStore.getState().drawings).toHaveLength(2);
  });

  it('passes deep-audit edge cases: bidirectional linked-alert drag, Escape cancel, busy-tool immunity, orphan cleanup, Bars Pattern clone, and folder rename + cross-folder Z-order', () => {
    const hline: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('hline'),
      id: 'hl-bi',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'hline',
      points: [{ timeSec: 1000, price: 150 }],
      createdAtMs: 1,
    };
    const linkedAlert: PriceAlertItem = {
      id: 'al-bi',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTCUSDT @ 150',
      targetPrice: 150,
      condition: 'crossing',
      triggerMode: 'once',
      status: 'ACTIVE',
      sourceKind: 'price',
      drawingId: 'hl-bi',
      playSound: false,
      showToast: false,
      createdAtMs: 1000,
    };
    useAppStore.setState({
      drawings: [hline],
      alerts: [linkedAlert],
      activeDrawingTool: 'crosshair',
      rightDockTab: 'watchlist',
    });

    const ctrl = buildMockChartController();
    const { getByTestId, queryByTestId } = render(
      <ChartAlertsOverlay
        chartSettings={{
          ...DEFAULT_CHART_SETTINGS,
          alertsShowPriceLines: true,
          alertsShowMarkers: true,
          alertsShowLabels: true,
          alertsShowActive: true,
        }}
        effectiveInstrumentId="BINANCE:SPOT:BTCUSDT"
        selectedSymbol="BTCUSDT"
        effectivePrecision={2}
        appTheme="dark"
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        controllerRef={{ current: ctrl as never }}
        svgTick={1}
      />,
    );

    const overlay = getByTestId('chart-alerts-overlay');
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 500,
      right: 800,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    // 1. Escape cancels alert drag cleanly without changing price
    fireEvent.mouseDown(getByTestId('chart-alert-drag-hit-al-bi'), { button: 0, clientY: 300 });
    fireEvent.mouseMove(window, { clientY: 220 });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.mouseUp(window);
    expect(useAppStore.getState().alerts[0].targetPrice).toBe(150);

    // 2. Bidirectional linked-alert drag updates BOTH alert AND linked hline, and post-drag click does NOT open Alerts Dock!
    fireEvent.mouseDown(getByTestId('chart-alert-label-al-bi'), { button: 0, clientY: 300 });
    fireEvent.mouseMove(window, { clientY: 200 }); // price 200
    fireEvent.mouseUp(window);
    fireEvent.click(getByTestId('chart-alert-label-al-bi'));
    expect(useAppStore.getState().alerts[0].targetPrice).toBe(200);
    expect(useAppStore.getState().drawings[0].points[0].price).toBe(200);
    expect(useAppStore.getState().rightDockTab).toBe('watchlist');

    // 3. Active drawing tool suppresses alert drag hit strip so drawing clicks are never hijacked
    act(() => {
      useAppStore.setState({ activeDrawingTool: 'trendline' });
    });
    expect(queryByTestId('chart-alert-drag-hit-al-bi')).toBeNull();

    // 4. Removing linked drawing clears stale drawingId while keeping alert intact
    act(() => {
      useAppStore.getState().removeDrawing('hl-bi');
    });
    expect(useAppStore.getState().alerts[0].drawingId).toBeUndefined();
    expect(useAppStore.getState().alerts[0].targetPrice).toBe(200);

    // 5. Cloning a 3-point Bars Pattern preserves historical source [pt0, pt1] and offsets ONLY anchor pt2
    const bp: ChartDrawingObject = {
      ...getDefaultDrawingStyleForTool('barsPattern'),
      id: 'bp-clone-src',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'barsPattern',
      points: [
        { timeSec: 1000, price: 100 },
        { timeSec: 1050, price: 112 },
        { timeSec: 1100, price: 120 },
      ],
      createdAtMs: 2,
    };
    act(() => {
      useAppStore.setState({ drawings: [bp] });
    });
    const bpClone = useAppStore.getState().cloneDrawing('bp-clone-src');
    expect(bpClone).not.toBeNull();
    expect(bpClone!.points[0]).toEqual(bp.points[0]);
    expect(bpClone!.points[1]).toEqual(bp.points[1]);
    expect(bpClone!.points[2].timeSec).toBeGreaterThan(bp.points[2].timeSec);
    expect(bpClone!.points[2].price).toBeGreaterThan(bp.points[2].price);

    // 6. Inline Folder Rename + cross-folder Z-order button active for single-item folder
    cleanup();
    const grp = useAppStore.getState().createDrawingGroup('Old Folder', [bpClone!.id]);
    expect(grp).not.toBeNull();
    render(<ObjectTreePanel />);
    fireEvent.click(screen.getByTestId(`object-tree-group-rename-${grp!.id}`));
    fireEvent.change(screen.getByTestId(`object-tree-group-rename-input-${grp!.id}`), {
      target: { value: 'Renamed Setups' },
    });
    fireEvent.click(screen.getByTestId(`object-tree-group-rename-save-${grp!.id}`));
    expect(useAppStore.getState().drawingGroups[0].name).toBe('Renamed Setups');
    // bpClone is index 0 of displayedDrawings (frontmost of 2 drawings), so Move Down MUST be enabled!
    expect(screen.getByTestId(`desktop-object-tree-down-${bpClone!.id}`)).not.toBeDisabled();
  });
});
