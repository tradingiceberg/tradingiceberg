import React, { memo, useEffect, useRef, useState } from 'react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import {
  buildBarsPatternClones,
  buildBarsPatternInitialPoints,
  buildCurvePointsWithControl,
  buildDoubleCurvePointsWithControls,
  clipLineSegmentToRect,
  clipRayToRect,
  cloneDefaultGannTimeLevels,
  cloneDefaultLevelsForTool,
  computeFibChannelPrices,
  computeFibLevelPrice,
  computeHarmonicLegRatio,
  computeStrokeDashArray,
  computeTrendFibExtPrice,
  evaluateForecastOutcome,
  formatElliottWaveLabel,
  formatGannFanRatioLabel,
  getDefaultDrawingStyleForTool,
  getFixedMultiPointCount,
  isLinesChannelsTool,
  isPatternWaveCycleTool,
  isPredictionMeasurementTool,
  isShapeArrowBrushTool,
  type ChartDrawingObject,
  type ChartPoint,
  type DrawingToolId,
  type DrawingToolType,
  type ElliottWaveDegree,
} from '../chart-engine/drawing-tools';
import { hexToRgba } from '../chart-engine';
import {
  matchesInstrumentDrawing,
  normalizeInstrumentIdForSync,
} from '../services/cloudSyncClient';
import type { CanonicalCandle, Timeframe } from '../types/market';

export type MobileDrawingToolId = DrawingToolId;

interface MobileDrawingOverlayProps {
  controller: CandlestickChartController | null;
  instrumentId: string;
  symbol?: string;
  drawings: ChartDrawingObject[];
  candles?: readonly CanonicalCandle[];
  timeframe?: Timeframe;
  activeTool: MobileDrawingToolId;
  pricePrecision: number;
  onAddDrawing: (drawing: ChartDrawingObject) => void;
  onUpdateDrawing?: (drawing: ChartDrawingObject) => void;
  onSelectDrawing?: (drawingId: string | null) => void;
  onOpenDrawingSettings?: (drawingId: string) => void;
  selectedDrawingId?: string | null;
  alertDrawingIds?: ReadonlySet<string>;
}

type ActiveDragState =
  | {
      mode: 'handle';
      drawingId: string;
      pointIndex: number;
      pointerId: number;
      touchId?: number | null;
      startClientX: number;
      startClientY: number;
      origHandleCoord: { x: number; y: number } | null;
      origDrawing: ChartDrawingObject;
      currentDrawing: ChartDrawingObject;
      moved: boolean;
    }
  | {
      mode: 'move';
      drawingId: string;
      pointerId: number;
      touchId?: number | null;
      startClientX: number;
      startClientY: number;
      origCoords: Array<{ x: number; y: number } | null>;
      startPoint: ChartPoint;
      origDrawing: ChartDrawingObject;
      currentDrawing: ChartDrawingObject;
      moved: boolean;
    };

const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const SINGLE_TAP_TOOLS = new Set<DrawingToolId>([
  'hline',
  'vline',
  'hray',
  'crossLine',
  'text',
  'anchoredText',
  'comment',
  'priceLabel',
  'flagMark',
  'avwap',
  'avp',
  'adp',
  'arrowMarkUp',
  'arrowMarkDown',
]);
const CANDLE_SNAP_TOOLS = new Set<string>(['vline', 'avwap', 'avp', 'adp', 'frvp', 'frdp', 'frvdt']);
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDurationSpan(secDiff: number): string {
  const abs = Math.abs(Math.round(secDiff));
  if (abs < 3600) return `${Math.max(1, Math.round(abs / 60))}m`;
  if (abs < 86400) return `${(abs / 3600).toFixed(1)}h`;
  return `${(abs / 86400).toFixed(1)}d`;
}

const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function formatVLineAxisDate(timeSec: number, timeframe?: Timeframe): string {
  const d = new Date(timeSec * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const wd = WEEKDAYS_SHORT[d.getDay()] || '';
  const day = String(d.getDate()).padStart(2, '0');
  const mon = MONTHS_SHORT[d.getMonth()] || '';
  const yr = String(d.getFullYear()).slice(-2);
  const tfStr = String(timeframe || '').trim();
  const isHigherTf =
    tfStr === '1D' || tfStr === '1W' || tfStr === '1M' || tfStr === '12M' || /(?:D|W|M)$/.test(tfStr);
  if (isHigherTf) {
    return `${wd} ${day} ${mon} '${yr}`;
  }
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${wd} ${day} ${mon} ${hh}:${mm}`;
}

export const MobileDrawingOverlay: React.FC<MobileDrawingOverlayProps> = memo(({
  controller,
  instrumentId,
  symbol,
  drawings,
  candles = [],
  timeframe,
  activeTool,
  pricePrecision,
  onAddDrawing,
  onUpdateDrawing,
  onSelectDrawing,
  onOpenDrawingSettings,
  selectedDrawingId,
  alertDrawingIds,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const svgRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const [, setRenderTick] = useState(0);
  const [draftPoints, setDraftPoints] = useState<ChartPoint[]>([]);
  const [hoverPoint, setHoverPoint] = useState<ChartPoint | null>(null);
  const [draggingDrawing, setDraggingDrawing] = useState<ChartDrawingObject | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [pendingTextPoint, setPendingTextPoint] = useState<ChartPoint | null>(null);
  const [pendingTextTool, setPendingTextTool] = useState<'text' | 'anchoredText' | 'comment'>('text');
  const [pendingAnchorRatio, setPendingAnchorRatio] = useState<{ x: number; y: number } | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('Key Level');

  const isBrushDrawingRef = useRef(false);
  const brushPointsRef = useRef<ChartPoint[]>([]);
  const pressDraftStartPxRef = useRef<{ x: number; y: number } | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const pendingDragClientRef = useRef<{ x: number; y: number } | null>(null);
  const dragRafIdRef = useRef<number | null>(null);
  const pendingDraftMoveRef = useRef<{ x: number; y: number } | null>(null);
  const draftMoveRafRef = useRef<number | null>(null);
  const repaintRafIdRef = useRef<number | null>(null);
  const lastViewportSigRef = useRef<string>('');
  const winDragCleanupRef = useRef<(() => void) | null>(null);
  const lastBodyTapRef = useRef<{ id: string; timeMs: number; x: number; y: number }>({
    id: '',
    timeMs: 0,
    x: 0,
    y: 0,
  });
  const profileCacheRef = useRef<Map<string, unknown>>(new Map());
  const isSelectMode = activeTool === 'cursor' || activeTool === 'crosshair';

  const refreshSvgRect = () => {
    if (svgRef.current) {
      const r = svgRef.current.getBoundingClientRect();
      svgRectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
  };

  useEffect(() => {
    if (dragRef.current) {
      finishActiveDragRef.current(dragRef.current.pointerId);
    }
    if (draftMoveRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(draftMoveRafRef.current);
      draftMoveRafRef.current = null;
    }
    pendingDraftMoveRef.current = null;
    setDraftPoints([]);
    setHoverPoint(null);
    setPendingTextPoint(null);
    isBrushDrawingRef.current = false;
    brushPointsRef.current = [];
    pressDraftStartPxRef.current = null;
  }, [activeTool, instrumentId]);

  useEffect(() => {
    refreshSvgRect();
    if (typeof ResizeObserver === 'undefined' || !svgRef.current) return;
    let lastW = svgRectRef.current?.width ?? 0;
    let lastH = svgRectRef.current?.height ?? 0;
    let resizeRaf: number | null = null;
    const ro = new ResizeObserver(() => {
      refreshSvgRect();
      const nextW = svgRectRef.current?.width ?? 0;
      const nextH = svgRectRef.current?.height ?? 0;
      if (Math.abs(nextW - lastW) > 0.5 || Math.abs(nextH - lastH) > 0.5) {
        lastW = nextW;
        lastH = nextH;
        lastViewportSigRef.current = '';
        if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
          setRenderTick((t) => (t + 1) % 1_000_000);
        } else if (resizeRaf === null) {
          resizeRaf = window.requestAnimationFrame(() => {
            resizeRaf = null;
            setRenderTick((t) => (t + 1) % 1_000_000);
          });
        }
      }
    });
    ro.observe(svgRef.current);
    return () => {
      ro.disconnect();
      if (resizeRaf !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(resizeRaf);
      }
    };
  }, [controller]);

  // Safety cleanup: always re-enable chart scroll, detach window drag listeners & cancel rAFs on unmount
  useEffect(() => {
    return () => {
      winDragCleanupRef.current?.();
      winDragCleanupRef.current = null;
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        if (dragRafIdRef.current !== null) {
          window.cancelAnimationFrame(dragRafIdRef.current);
          dragRafIdRef.current = null;
        }
        if (draftMoveRafRef.current !== null) {
          window.cancelAnimationFrame(draftMoveRafRef.current);
          draftMoveRafRef.current = null;
        }
        if (repaintRafIdRef.current !== null) {
          window.cancelAnimationFrame(repaintRafIdRef.current);
          repaintRafIdRef.current = null;
        }
      }
      if (dragRef.current) {
        dragRef.current = null;
        controller?.setScrollEnabled(true);
      }
    };
  }, [controller]);

  const hasRenderableDrawings = drawings.some(
    (d) =>
      d.visible !== false &&
      matchesInstrumentDrawing(d.instrumentId, instrumentId, symbol),
  );
  const shouldTrackViewportPaint = hasRenderableDrawings || draftPoints.length > 0 || isDragActive;

  // Ensure drawings pulled asynchronously from Cloud Sync or loaded before candles finish
  // immediately re-project once layout/candles settle.
  useEffect(() => {
    if (!controller || !hasRenderableDrawings) return;
    lastViewportSigRef.current = '';
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setRenderTick((t) => (t + 1) % 1_000_000);
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      refreshSvgRect();
      setRenderTick((t) => (t + 1) % 1_000_000);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [controller, hasRenderableDrawings, candles.length, instrumentId, timeframe]);

  // Repaint SVG drawings once per animation frame in lockstep with chart pan/zoom/candles
  // (skipped completely when no drawings exist on this chart or viewport signature hasn't changed!)
  useEffect(() => {
    if (!controller || !shouldTrackViewportPaint) return;
    lastViewportSigRef.current = controller.getViewportSyncSignature?.() ?? '';
    const scheduleRepaint = () => {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        const sig = controller.getViewportSyncSignature?.() ?? '';
        if (!sig || sig !== lastViewportSigRef.current) {
          lastViewportSigRef.current = sig;
          setRenderTick((t) => (t + 1) % 1_000_000);
        }
        return;
      }
      if (repaintRafIdRef.current !== null) return;
      repaintRafIdRef.current = window.requestAnimationFrame(() => {
        repaintRafIdRef.current = null;
        const sig = controller.getViewportSyncSignature?.() ?? '';
        if (sig && sig === lastViewportSigRef.current) return;
        lastViewportSigRef.current = sig;
        setRenderTick((t) => (t + 1) % 1_000_000);
      });
    };
    const unsubPaint = controller.subscribeAfterPaint(scheduleRepaint);
    const unsubRange = !controller.hasAfterPaintSupport?.()
      ? controller.subscribeVisibleRangeChange(scheduleRepaint)
      : () => {};
    return () => {
      unsubPaint();
      unsubRange();
      if (repaintRafIdRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(repaintRafIdRef.current);
        repaintRafIdRef.current = null;
      }
    };
  }, [controller, shouldTrackViewportPaint]);

  const toChartPoint = (
    clientX: number,
    clientY: number,
    clampInside = false,
    preciseTime = true,
  ): ChartPoint | null => {
    if (!controller || !svgRef.current) return null;
    if (!svgRectRef.current) refreshSvgRect();
    const rect = svgRectRef.current ?? svgRef.current.getBoundingClientRect();
    const bounds = controller.getPlotAreaBounds();
    const x = clientX - rect.left - bounds.left;
    const y = clientY - rect.top - bounds.top;
    return controller.coordinateToPoint(x, y, clampInside, preciseTime);
  };

  const toLocalPlotPoint = (
    plotX: number,
    plotY: number,
    preciseTime = true,
    clampInside = true,
  ): ChartPoint | null => {
    if (!controller) return null;
    return controller.coordinateToPoint(plotX, plotY, clampInside, preciseTime);
  };

  const commitDrawing = (toolType: DrawingToolType, pts: ChartPoint[], extra?: Partial<ChartDrawingObject>) => {
    const defaults = getDefaultDrawingStyleForTool(toolType);
    const nowMs = Date.now();
    const drawing: ChartDrawingObject = {
      ...defaults,
      ...extra,
      id: `drw_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      instrumentId: normalizeInstrumentIdForSync(instrumentId),
      tool: toolType,
      points: pts,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };
    onAddDrawing(drawing);
    onSelectDrawing?.(null);
    setDraftPoints([]);
    setHoverPoint(null);
  };

  const startWindowDragListeners = () => {
    winDragCleanupRef.current?.();
    if (typeof window === 'undefined') return;
    const onWinPointerMove = (ev: PointerEvent) => {
      if (
        dragRef.current &&
        (ev.pointerId === undefined || dragRef.current.pointerId === undefined || ev.pointerId === dragRef.current.pointerId) &&
        Number.isFinite(ev.clientX) &&
        Number.isFinite(ev.clientY)
      ) {
        ev.preventDefault();
        scheduleDragMoveRef.current(ev.clientX, ev.clientY);
      }
    };
    const onWinTouchMove = (ev: TouchEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      let matched: Touch | null = null;
      if (drag.touchId !== undefined && drag.touchId !== null) {
        for (let i = 0; i < ev.touches.length; i += 1) {
          if (ev.touches[i].identifier === drag.touchId) {
            matched = ev.touches[i];
            break;
          }
        }
      } else if (ev.touches.length === 1) {
        matched = ev.touches[0];
        drag.touchId = matched.identifier;
      }
      if (!matched) return;
      ev.preventDefault();
      scheduleDragMoveRef.current(matched.clientX, matched.clientY);
    };
    const onWinPointerEnd = (ev: PointerEvent) => {
      if (
        dragRef.current &&
        (ev.pointerId === undefined || dragRef.current.pointerId === undefined || ev.pointerId === dragRef.current.pointerId)
      ) {
        finishActiveDragRef.current(ev.pointerId);
      }
    };
    const onWinTouchEnd = (ev: TouchEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.touchId !== undefined && drag.touchId !== null) {
        for (let i = 0; i < ev.touches.length; i += 1) {
          if (ev.touches[i].identifier === drag.touchId) return;
        }
      } else if (ev.touches.length > 0 && ev.type === 'touchend') {
        return;
      }
      finishActiveDragRef.current(drag.pointerId);
    };
    const onWinBlur = () => {
      if (dragRef.current) {
        finishActiveDragRef.current(dragRef.current.pointerId);
      }
    };
    window.addEventListener('pointermove', onWinPointerMove, { passive: false });
    window.addEventListener('pointerup', onWinPointerEnd);
    window.addEventListener('pointercancel', onWinPointerEnd);
    window.addEventListener('touchmove', onWinTouchMove, { passive: false });
    window.addEventListener('touchend', onWinTouchEnd);
    window.addEventListener('touchcancel', onWinTouchEnd);
    window.addEventListener('blur', onWinBlur);
    winDragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onWinPointerMove);
      window.removeEventListener('pointerup', onWinPointerEnd);
      window.removeEventListener('pointercancel', onWinPointerEnd);
      window.removeEventListener('touchmove', onWinTouchMove);
      window.removeEventListener('touchend', onWinTouchEnd);
      window.removeEventListener('touchcancel', onWinTouchEnd);
      window.removeEventListener('blur', onWinBlur);
    };
  };

  // Start dragging an individual control handle to resize/reposition an endpoint smoothly at 60 FPS
  const startHandleDrag = (e: React.PointerEvent, d: ChartDrawingObject, pointIndex: number) => {
    if (!isSelectMode || d.locked) return;
    e.preventDefault();
    e.stopPropagation();
    refreshSvgRect();
    onSelectDrawing?.(d.id);
    controller?.setScrollEnabled(false);
    if (svgRef.current) {
      svgRef.current.style.pointerEvents = 'auto';
    }
    const targetPt = d.points[pointIndex];
    const origHandleCoord =
      controller && targetPt ? controller.pointToCoordinate(targetPt.timeSec, targetPt.price) : null;
    dragRef.current = {
      mode: 'handle',
      drawingId: d.id,
      pointIndex,
      pointerId: e.pointerId,
      touchId: null,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origHandleCoord,
      origDrawing: d,
      currentDrawing: d,
      moved: false,
    };
    startWindowDragListeners();
    setIsDragActive(true);
    setDraggingDrawing(d);
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Non-fatal
    }
  };

  // Start dragging a drawing body to move the entire shape cleanly at 60 FPS
  const startBodyDrag = (e: React.PointerEvent, d: ChartDrawingObject) => {
    if (!isSelectMode) return;
    if (d.locked) {
      // Locked drawings remain selectable on tap without blocking chart touch pan
      e.stopPropagation();
      onSelectDrawing?.(d.id);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    refreshSvgRect();
    onSelectDrawing?.(d.id);

    const nowMs = Date.now();
    const isDoubleTap =
      lastBodyTapRef.current.id === d.id &&
      nowMs - lastBodyTapRef.current.timeMs < 320 &&
      Math.hypot(e.clientX - lastBodyTapRef.current.x, e.clientY - lastBodyTapRef.current.y) <= 18;
    lastBodyTapRef.current = { id: d.id, timeMs: nowMs, x: e.clientX, y: e.clientY };
    if (isDoubleTap && onOpenDrawingSettings) {
      onOpenDrawingSettings(d.id);
      return;
    }

    const rawStartPt = toChartPoint(e.clientX, e.clientY, true, !CANDLE_SNAP_TOOLS.has(d.tool));
    const startPt = rawStartPt ?? (d.tool === 'anchoredText' ? d.points[0] : null);
    if (!startPt) return;
    controller?.setScrollEnabled(false);
    if (svgRef.current) {
      svgRef.current.style.pointerEvents = 'auto';
    }
    const origCoords = d.points.map((p) =>
      controller ? controller.pointToCoordinate(p.timeSec, p.price) : null,
    );
    dragRef.current = {
      mode: 'move',
      drawingId: d.id,
      pointerId: e.pointerId,
      touchId: null,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origCoords,
      startPoint: startPt,
      origDrawing: d,
      currentDrawing: d,
      moved: false,
    };
    startWindowDragListeners();
    setIsDragActive(true);
    setDraggingDrawing(d);
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Non-fatal
    }
  };

  const applyActiveDragMove = (clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = clientX - drag.startClientX;
    const dy = clientY - drag.startClientY;

    let nextPoints: ChartPoint[];
    const usePreciseForDrag = !CANDLE_SNAP_TOOLS.has(drag.origDrawing.tool);

    if (drag.origDrawing.tool === 'anchoredText') {
      const bounds = controller?.getPlotAreaBounds();
      const hostRect = svgRef.current?.getBoundingClientRect();
      const bw = bounds && bounds.width > 0 ? bounds.width : hostRect?.width || 360;
      const bh = bounds && bounds.height > 0 ? bounds.height : hostRect?.height || 260;
      const origX = drag.origDrawing.anchorXRatio ?? 0.5;
      const origY = drag.origDrawing.anchorYRatio ?? 0.25;
      const nextRatioX = Math.max(0.02, Math.min(0.98, origX + dx / Math.max(1, bw)));
      const nextRatioY = Math.max(0.02, Math.min(0.98, origY + dy / Math.max(1, bh)));
      const updatedAnchored: ChartDrawingObject = {
        ...drag.origDrawing,
        anchorXRatio: nextRatioX,
        anchorYRatio: nextRatioY,
        updatedAtMs: Date.now(),
      };
      drag.currentDrawing = updatedAnchored;
      drag.moved = drag.moved || Math.hypot(dx, dy) >= 2;
      setDraggingDrawing(updatedAnchored);
      return;
    }

    if (drag.mode === 'handle') {
      let pt: ChartPoint | null = null;
      if (drag.origHandleCoord) {
        pt = toLocalPlotPoint(drag.origHandleCoord.x + dx, drag.origHandleCoord.y + dy, usePreciseForDrag);
      }
      if (!pt) {
        pt = toChartPoint(clientX, clientY, true, usePreciseForDrag);
      }
      if (!pt) return;

      nextPoints = drag.origDrawing.points.map((p, idx) => {
        if (idx !== drag.pointIndex) return p;
        if (drag.origDrawing.tool === 'hline') {
          return { timeSec: p.timeSec, price: pt.price };
        }
        if (drag.origDrawing.tool === 'vline') {
          return { timeSec: pt.timeSec, price: p.price };
        }
        return pt;
      });
      // For longPosition/shortPosition: dragging handle 1 or 2 also keeps the right edge X synced
      if (
        (drag.origDrawing.tool === 'longPosition' || drag.origDrawing.tool === 'shortPosition') &&
        nextPoints.length >= 3 &&
        (drag.pointIndex === 1 || drag.pointIndex === 2)
      ) {
        const otherIdx = drag.pointIndex === 1 ? 2 : 1;
        nextPoints[otherIdx] = { ...nextPoints[otherIdx], timeSec: pt.timeSec };
      }
    } else {
      const hasAllPixelCoords =
        drag.origCoords.length === drag.origDrawing.points.length &&
        drag.origCoords.every((c) => c !== null);

      const bounds = controller?.getPlotAreaBounds();
      const allPointsInsideViewport =
        Boolean(bounds) &&
        hasAllPixelCoords &&
        drag.origCoords.every(
          (c) => c !== null && c.x >= 0 && c.x <= bounds!.width && c.y >= 0 && c.y <= bounds!.height,
        );
      if (allPointsInsideViewport && drag.origDrawing.points.length <= 1) {
        nextPoints = drag.origDrawing.points.map((p, idx) => {
          const origC = drag.origCoords[idx]!;
          const mapped = toLocalPlotPoint(origC.x + dx, origC.y + dy, usePreciseForDrag, true);
          if (!mapped) return p;
          if (drag.origDrawing.tool === 'hline') {
            return { timeSec: p.timeSec, price: mapped.price };
          }
          if (drag.origDrawing.tool === 'vline') {
            return { timeSec: mapped.timeSec, price: p.price };
          }
          return mapped;
        });
      } else {
        // Translate multi-point / partially off-screen drawings in (timeSec, price) delta space so
        // off-screen endpoints NEVER get clamped/teleported to the viewport edge!
        const pt = toChartPoint(clientX, clientY, true, usePreciseForDrag);
        if (!pt) return;
        const dt = pt.timeSec - drag.startPoint.timeSec;
        const dp = pt.price - drag.startPoint.price;
        const isLogDrag = controller?.getPriceScaleState?.().scaleMode === 'logarithmic';
        const useLogRatio =
          isLogDrag &&
          (isLinesChannelsTool(drag.origDrawing.tool) || isPredictionMeasurementTool(drag.origDrawing.tool)) &&
          drag.startPoint.price > 0 &&
          pt.price > 0;
        const logMult = useLogRatio ? pt.price / drag.startPoint.price : 1;

        if (drag.origDrawing.tool === 'barsPattern' && drag.origDrawing.points.length >= 3) {
          const orig2 = drag.origDrawing.points[2];
          nextPoints = [
            drag.origDrawing.points[0],
            drag.origDrawing.points[1],
            {
              timeSec: Math.round(orig2.timeSec + dt),
              price: useLogRatio && orig2.price > 0 ? Math.max(1e-9, orig2.price * logMult) : orig2.price + dp,
            },
          ];
        } else {
          nextPoints = drag.origDrawing.points.map((p) => ({
            timeSec:
              drag.origDrawing.tool === 'hline'
                ? p.timeSec
                : drag.origDrawing.tool === 'vline'
                  ? pt.timeSec
                  : Math.round(p.timeSec + dt),
            price:
              drag.origDrawing.tool === 'vline'
                ? p.price
                : useLogRatio && p.price > 0
                  ? Math.max(1e-9, p.price * logMult)
                  : p.price + dp,
          }));
        }
      }
    }

    const updated: ChartDrawingObject = {
      ...drag.origDrawing,
      points: nextPoints,
      updatedAtMs: Date.now(),
    };
    drag.currentDrawing = updated;
    drag.moved = drag.moved || Math.hypot(dx, dy) >= 2;
    setDraggingDrawing(updated);
  };

  const scheduleDragMove = (clientX: number, clientY: number) => {
    pendingDragClientRef.current = { x: clientX, y: clientY };
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      applyActiveDragMove(clientX, clientY);
      pendingDragClientRef.current = null;
      return;
    }
    if (dragRafIdRef.current !== null) return;
    dragRafIdRef.current = window.requestAnimationFrame(() => {
      dragRafIdRef.current = null;
      const pending = pendingDragClientRef.current;
      pendingDragClientRef.current = null;
      if (pending && dragRef.current) {
        applyActiveDragMove(pending.x, pending.y);
      }
    });
  };

  const finishActiveDrag = (pointerId?: number) => {
    winDragCleanupRef.current?.();
    winDragCleanupRef.current = null;
    if (dragRafIdRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(dragRafIdRef.current);
      dragRafIdRef.current = null;
    }
    const pending = pendingDragClientRef.current;
    pendingDragClientRef.current = null;
    if (pending && dragRef.current) {
      applyActiveDragMove(pending.x, pending.y);
    }

    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    controller?.setScrollEnabled(true);
    if (svgRef.current) {
      svgRef.current.style.pointerEvents = isSelectMode ? 'none' : 'auto';
    }
    if (pointerId !== undefined) {
      try {
        svgRef.current?.releasePointerCapture(pointerId);
      } catch {
        // Non-fatal
      }
    }
    if (drag.moved) {
      lastBodyTapRef.current = { id: '', timeMs: 0, x: 0, y: 0 };
      onUpdateDrawing?.(drag.currentDrawing);
    }
    setIsDragActive(false);
    setDraggingDrawing(null);
  };

  const scheduleDragMoveRef = useRef(scheduleDragMove);
  scheduleDragMoveRef.current = scheduleDragMove;
  const finishActiveDragRef = useRef(finishActiveDrag);
  finishActiveDragRef.current = finishActiveDrag;

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isSelectMode) return;
    e.preventDefault();
    e.stopPropagation();
    refreshSvgRect();
    const usePreciseForTool = !CANDLE_SNAP_TOOLS.has(activeTool);
    const pt = toChartPoint(e.clientX, e.clientY, false, usePreciseForTool);
    if (!pt) return;

    const toolType = activeTool as DrawingToolType;

    // Freehand Brush / Highlighter: press & drag, commit on pointerup
    if (toolType === 'brush' || toolType === 'highlighter') {
      isBrushDrawingRef.current = true;
      brushPointsRef.current = [pt];
      setDraftPoints([pt]);
      setHoverPoint(pt);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Non-fatal
      }
      return;
    }

    // Single-tap tools (hline, vline, hray, text, anchoredText, comment, priceLabel, flagMark, avwap, avp, adp, arrowMarkUp, arrowMarkDown)
    if (SINGLE_TAP_TOOLS.has(activeTool)) {
      if (toolType === 'text' || toolType === 'anchoredText' || toolType === 'comment') {
        setPendingTextTool(toolType);
        setPendingTextPoint(pt);
        if (toolType === 'anchoredText') {
          const bounds = controller?.getPlotAreaBounds();
          const rect = svgRef.current?.getBoundingClientRect();
          const localX = rect ? e.clientX - rect.left - (bounds?.left ?? 0) : 0;
          const localY = rect ? e.clientY - rect.top - (bounds?.top ?? 0) : 0;
          const bw = bounds && bounds.width > 0 ? bounds.width : rect?.width || 360;
          const bh = bounds && bounds.height > 0 ? bounds.height : rect?.height || 260;
          setPendingAnchorRatio({
            x: Math.max(0.02, Math.min(0.98, localX / Math.max(1, bw))),
            y: Math.max(0.02, Math.min(0.98, localY / Math.max(1, bh))),
          });
          setPendingTextValue('Anchored Note');
        } else {
          setPendingAnchorRatio(null);
          setPendingTextValue(toolType === 'comment' ? 'Comment' : 'Key Level');
        }
        return;
      }
      commitDrawing(toolType, [pt]);
      return;
    }

    // Multi-point Path / Polyline tool: tap vertices; tap near start (polyline) or previous vertex (or 6th point) finishes
    if (toolType === 'path' || toolType === 'polyline') {
      if (toolType === 'polyline' && draftPoints.length >= 3 && controller) {
        const firstPx = controller.pointToCoordinate(draftPoints[0].timeSec, draftPoints[0].price);
        const curPx = controller.pointToCoordinate(pt.timeSec, pt.price);
        if (firstPx && curPx && Math.hypot(curPx.x - firstPx.x, curPx.y - firstPx.y) < 20) {
          commitDrawing('polyline', draftPoints, { showFill: true });
          return;
        }
      }
      if (draftPoints.length >= 2 && controller) {
        const prev = draftPoints[draftPoints.length - 1];
        const prevPx = controller.pointToCoordinate(prev.timeSec, prev.price);
        const curPx = controller.pointToCoordinate(pt.timeSec, pt.price);
        if (prevPx && curPx && Math.hypot(curPx.x - prevPx.x, curPx.y - prevPx.y) < 18) {
          commitDrawing(toolType, draftPoints);
          return;
        }
      }
      const next = [...draftPoints, pt];
      if (next.length >= (toolType === 'polyline' ? 6 : 5)) {
        commitDrawing(toolType, next);
      } else {
        setDraftPoints(next);
        setHoverPoint(pt);
      }
      return;
    }

    // Fixed Multi-Point tools (3..7 taps: Trend Fib Ext, Fib Channel, ABCD, Triangle, XABCD, Elliott, Head & Shoulders)
    const fixedCount = getFixedMultiPointCount(toolType);
    if (fixedCount !== null) {
      if (draftPoints.length < fixedCount - 1) {
        setDraftPoints([...draftPoints, pt]);
        setHoverPoint(pt);
      } else {
        commitDrawing(toolType, [...draftPoints.slice(0, fixedCount - 1), pt]);
      }
      return;
    }

    // Two-tap OR Press-Drag-Release tools
    if (draftPoints.length === 0) {
      setDraftPoints([pt]);
      setHoverPoint(pt);
      pressDraftStartPxRef.current = { x: e.clientX, y: e.clientY };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Non-fatal
      }
      return;
    }

    if (toolType === 'longPosition' || toolType === 'shortPosition') {
      const entry = draftPoints[0];
      const delta = Math.abs(pt.price - entry.price);
      const minDelta = Math.max(delta, Math.abs(entry.price) * 0.004 || 1);
      const isLong = toolType === 'longPosition';
      const targetPt: ChartPoint = {
        timeSec: pt.timeSec,
        price: isLong ? entry.price + minDelta : entry.price - minDelta,
      };
      const stopPt: ChartPoint = {
        timeSec: pt.timeSec,
        price: isLong ? entry.price - minDelta * 0.5 : entry.price + minDelta * 0.5,
      };
      commitDrawing(toolType, [entry, targetPt, stopPt]);
      return;
    }

    if (toolType === 'curve') {
      const isLog = controller?.getPriceScaleState?.().scaleMode === 'logarithmic';
      commitDrawing(toolType, buildCurvePointsWithControl(draftPoints[0], pt, isLog));
      return;
    }
    if (toolType === 'doubleCurve') {
      const isLog = controller?.getPriceScaleState?.().scaleMode === 'logarithmic';
      commitDrawing(toolType, buildDoubleCurvePointsWithControls(draftPoints[0], pt, isLog));
      return;
    }
    if (toolType === 'barsPattern') {
      commitDrawing(toolType, buildBarsPatternInitialPoints(candles, draftPoints[0], pt));
      return;
    }

    const annotExtra =
      toolType === 'note' ? { text: 'Note' } : toolType === 'callout' ? { text: 'Callout' } : undefined;
    commitDrawing(toolType, [draftPoints[0], pt], annotExtra);
  };

  const applyDraftMove = (clientX: number, clientY: number) => {
    if (isSelectMode || dragRef.current) return;
    if ((activeTool === 'brush' || activeTool === 'highlighter') && isBrushDrawingRef.current) {
      const pt = toChartPoint(clientX, clientY, true);
      if (pt) {
        const arr = brushPointsRef.current;
        const last = arr[arr.length - 1];
        if (!last || last.timeSec !== pt.timeSec || last.price !== pt.price) {
          arr.push(pt);
          setDraftPoints([...arr]);
        }
      }
      return;
    }
    if (draftPoints.length === 0) return;
    const pt = toChartPoint(clientX, clientY, true, !CANDLE_SNAP_TOOLS.has(activeTool));
    if (pt) setHoverPoint(pt);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isSelectMode || dragRef.current) return;
    pendingDraftMoveRef.current = { x: e.clientX, y: e.clientY };
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      applyDraftMove(e.clientX, e.clientY);
      pendingDraftMoveRef.current = null;
      return;
    }
    if (draftMoveRafRef.current !== null) return;
    draftMoveRafRef.current = window.requestAnimationFrame(() => {
      draftMoveRafRef.current = null;
      const p = pendingDraftMoveRef.current;
      pendingDraftMoveRef.current = null;
      if (p) applyDraftMove(p.x, p.y);
    });
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draftMoveRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(draftMoveRafRef.current);
      draftMoveRafRef.current = null;
    }
    pendingDraftMoveRef.current = null;
    if (dragRef.current) {
      finishActiveDrag(e.pointerId);
      return;
    }
    if ((activeTool === 'brush' || activeTool === 'highlighter') && isBrushDrawingRef.current) {
      isBrushDrawingRef.current = false;
      const pts = brushPointsRef.current;
      brushPointsRef.current = [];
      if (pts.length >= 2) {
        commitDrawing(activeTool === 'highlighter' ? 'highlighter' : 'brush', pts);
      } else {
        setDraftPoints([]);
      }
      return;
    }

    // Smooth Press-Drag-Release support for 2-point tools (skip multi-point 3..7 tools)
    if (
      !isSelectMode &&
      !SINGLE_TAP_TOOLS.has(activeTool) &&
      activeTool !== 'path' &&
      activeTool !== 'polyline' &&
      getFixedMultiPointCount(activeTool) === null &&
      draftPoints.length === 1 &&
      pressDraftStartPxRef.current
    ) {
      const dist = Math.hypot(
        e.clientX - pressDraftStartPxRef.current.x,
        e.clientY - pressDraftStartPxRef.current.y,
      );
      pressDraftStartPxRef.current = null;
      if (dist >= 14) {
        const endPt = toChartPoint(e.clientX, e.clientY, true, !CANDLE_SNAP_TOOLS.has(activeTool));
        if (endPt) {
          const toolType = activeTool as DrawingToolType;
          if (toolType === 'longPosition' || toolType === 'shortPosition') {
            const entry = draftPoints[0];
            const delta = Math.abs(endPt.price - entry.price);
            const minDelta = Math.max(delta, Math.abs(entry.price) * 0.004 || 1);
            const isLong = toolType === 'longPosition';
            commitDrawing(toolType, [
              entry,
              { timeSec: endPt.timeSec, price: isLong ? entry.price + minDelta : entry.price - minDelta },
              { timeSec: endPt.timeSec, price: isLong ? entry.price - minDelta * 0.5 : entry.price + minDelta * 0.5 },
            ]);
          } else if (toolType === 'curve') {
            const isLog = controller?.getPriceScaleState?.().scaleMode === 'logarithmic';
            commitDrawing(toolType, buildCurvePointsWithControl(draftPoints[0], endPt, isLog));
          } else if (toolType === 'doubleCurve') {
            const isLog = controller?.getPriceScaleState?.().scaleMode === 'logarithmic';
            commitDrawing(toolType, buildDoubleCurvePointsWithControls(draftPoints[0], endPt, isLog));
          } else if (toolType === 'barsPattern') {
            commitDrawing(toolType, buildBarsPatternInitialPoints(candles, draftPoints[0], endPt));
          } else {
            const annotExtra =
              toolType === 'note' ? { text: 'Note' } : toolType === 'callout' ? { text: 'Callout' } : undefined;
            commitDrawing(toolType, [draftPoints[0], endPt], annotExtra);
          }
        }
      }
    }
  };

  const bounds = controller?.getPlotAreaBounds() ?? { left: 0, top: 0, width: 320, height: 320 };
  const svgW = svgRef.current?.clientWidth || svgRectRef.current?.width || bounds.left + bounds.width + 66;
  const svgH = svgRef.current?.clientHeight || svgRectRef.current?.height || bounds.top + bounds.height + 26;
  const rightAxisX = bounds.left + bounds.width;
  const bottomAxisY = bounds.top + bounds.height;

  const toSvgPoint = (timeSec: number, price: number): { x: number; y: number } | null => {
    if (!controller || !Number.isFinite(timeSec) || !Number.isFinite(price)) return null;
    const pt = controller.pointToCoordinate(timeSec, price);
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
    return { x: bounds.left + pt.x, y: bounds.top + pt.y };
  };
  const toSvgX = (timeSec: number): number | null => {
    if (!controller || !Number.isFinite(timeSec)) return null;
    const x = controller.timeToCoordinate(timeSec);
    return x !== null && Number.isFinite(x) ? bounds.left + x : null;
  };
  const toSvgY = (price: number): number | null => {
    if (!controller || !Number.isFinite(price)) return null;
    const y = controller.priceToCoordinate(price);
    return y !== null && Number.isFinite(y) ? bounds.top + y : null;
  };

  const visibleDrawings = drawings
    .filter((d) => matchesInstrumentDrawing(d.instrumentId, instrumentId, symbol))
    .map((d) => (draggingDrawing && draggingDrawing.id === d.id ? draggingDrawing : d));

  const renderHandle = (
    d: ChartDrawingObject,
    pointIndex: number,
    cx: number,
    cy: number,
    ringColor = '#38BDF8',
  ) => {
    if (!isSelectMode || d.locked) return null;
    return (
      <g
        key={`handle-${d.id}-${pointIndex}`}
        data-testid={`drawing-handle-${d.id}-${pointIndex}`}
        onPointerDown={(e) => startHandleDrag(e, d, pointIndex)}
        style={{ pointerEvents: 'all', touchAction: 'none', cursor: 'grab' }}
      >
        {/* Invisible thumb-friendly 48px touch target */}
        <circle cx={cx} cy={cy} r={24} fill="transparent" />
        {/* Crisp TradingView-style resize handle */}
        <circle cx={cx} cy={cy} r={7} fill="#0B0F19" stroke={ringColor} strokeWidth={2.3} />
        <circle cx={cx} cy={cy} r={2.4} fill={ringColor} />
      </g>
    );
  };

  const renderRightPriceAxisBadge = (y: number, price: number, color: string, keyId: string) => {
    if (y < bounds.top - 2 || y > bottomAxisY + 2) return null;
    const labelText = price.toFixed(pricePrecision);
    const availW = Math.max(40, svgW - rightAxisX - 1);
    const pillW = availW;
    const fontSize = labelText.length * 6.0 + 6 > availW ? 9 : 10.5;
    const clampedY = Math.max(bounds.top + 10, Math.min(bottomAxisY - 10, y));
    return (
      <g key={`axis-price-${keyId}`} style={{ pointerEvents: 'none' }}>
        <rect
          x={rightAxisX + 1}
          y={clampedY - 10}
          width={pillW}
          height={20}
          rx={2}
          fill={color}
        />
        <text
          x={rightAxisX + 1 + pillW - 3}
          y={clampedY + 3.5}
          textAnchor="end"
          fill="#FFFFFF"
          fontSize={fontSize}
          fontWeight={700}
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {labelText}
        </text>
      </g>
    );
  };

  const renderBottomTimeAxisBadge = (x: number, timeSec: number, color: string, keyId: string) => {
    if (x < bounds.left - 2 || x > rightAxisX + 2) return null;
    const labelText =
      controller?.formatChartAxisTimestamp?.(timeSec, timeframe) || formatVLineAxisDate(timeSec, timeframe);
    if (!labelText) return null;
    const pillW = Math.min(Math.max(88, labelText.length * 6.3 + 14), Math.max(92, bounds.width - 8));
    const clampedX = Math.max(bounds.left + 2, Math.min(rightAxisX - pillW - 2, x - pillW / 2));
    const badgeY = Math.max(2, svgH - 22);
    return (
      <g key={`axis-time-${keyId}`} style={{ pointerEvents: 'none' }}>
        <rect x={clampedX} y={badgeY} width={pillW} height={20} rx={3} fill={color} />
        <text
          x={clampedX + pillW / 2}
          y={badgeY + 13.5}
          textAnchor="middle"
          fill="#FFFFFF"
          fontSize={10}
          fontWeight={700}
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {labelText}
        </text>
      </g>
    );
  };

  const lastCandleKey = candles.length > 0 ? `${candles.length}:${candles[candles.length - 1].openTimeMs}:${candles[candles.length - 1].close}` : '0';

  const renderProfileOverlay = (
    d: ChartDrawingObject,
    startSec: number,
    endSec: number | null,
    isDeltaMode: boolean,
    isSelected: boolean,
  ) => {
    if (!controller || candles.length === 0) return null;
    const color = d.color || (isDeltaMode ? '#A855F7' : '#3B82F6');
    const opacity = d.opacity ?? 1;
    const strokeWidth = d.lineWidth || 1.2;
    const dashArray = computeStrokeDashArray(d.lineStyle, strokeWidth) || '3 3';
    const startMs = startSec * 1000;
    const endMs = endSec !== null ? endSec * 1000 : Number.POSITIVE_INFINITY;
    const loMs = Math.min(startMs, endMs);
    const hiMs = Math.max(startMs, endMs);
    const rows = 24;

    // Historical fixed-range profiles that end before the live bar don't depend on live ticks!
    const lastBarOpenMs = candles[candles.length - 1]?.openTimeMs ?? 0;
    const touchesLiveBar = hiMs >= lastBarOpenMs;
    const liveKeyPart = touchesLiveBar ? lastCandleKey : `${candles.length}`;
    const cacheKey = `prof:${d.id}:${loMs}:${hiMs}:${isDeltaMode ? 1 : 0}:${liveKeyPart}`;
    type CachedProfile = {
      minP: number;
      maxP: number;
      step: number;
      buyBins: Float64Array;
      sellBins: Float64Array;
      maxBin: number;
      pocIdx: number;
    };
    let cached = profileCacheRef.current.get(cacheKey) as CachedProfile | undefined;
    if (!cached) {
      const slice = candles.filter((c) => c.openTimeMs >= loMs && c.openTimeMs <= hiMs);
      if (slice.length === 0) return null;
      let minP = Infinity;
      let maxP = -Infinity;
      for (const c of slice) {
        if (c.low < minP) minP = c.low;
        if (c.high > maxP) maxP = c.high;
      }
      if (!(maxP > minP)) return null;

      const step = (maxP - minP) / rows;
      const buyBins = new Float64Array(rows);
      const sellBins = new Float64Array(rows);
      for (const c of slice) {
        const idx = Math.max(0, Math.min(rows - 1, Math.floor(((c.close - minP) / (maxP - minP)) * (rows - 1))));
        const vol = Math.max(1, c.volume || 1);
        if (c.close >= c.open) buyBins[idx] += vol;
        else sellBins[idx] += vol;
      }

      let maxBin = 0;
      let pocIdx = 0;
      for (let i = 0; i < rows; i += 1) {
        const val = isDeltaMode ? Math.abs(buyBins[i] - sellBins[i]) : buyBins[i] + sellBins[i];
        if (val > maxBin) {
          maxBin = val;
          pocIdx = i;
        }
      }
      if (maxBin <= 0) return null;
      cached = { minP, maxP, step, buyBins, sellBins, maxBin, pocIdx };
      if (profileCacheRef.current.size > 48) profileCacheRef.current.clear();
      profileCacheRef.current.set(cacheKey, cached);
    }

    const { minP, step, buyBins, sellBins, maxBin, pocIdx } = cached;
    const xLeftRaw = toSvgX(Math.floor(loMs / 1000));
    const xRightRaw = endSec !== null ? toSvgX(Math.floor(hiMs / 1000)) : rightAxisX;
    const xStart = xLeftRaw !== null ? Math.min(xLeftRaw, xRightRaw ?? rightAxisX) : bounds.left;
    const xEnd = xRightRaw !== null ? Math.max(xLeftRaw ?? bounds.left, xRightRaw) : rightAxisX;
    const maxBarW = Math.max(36, Math.min(140, (xEnd - xStart) * 0.45));
    const pocPrice = minP + (pocIdx + 0.5) * step;
    const pocY = toSvgY(pocPrice);
    const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
    const p2 = d.points[1] ? toSvgPoint(d.points[1].timeSec, d.points[1].price) : null;

    return {
      geom: (
        <g key={d.id} opacity={opacity}>
          <g
            onPointerDown={(e) => startBodyDrag(e, d)}
            style={{
              pointerEvents: isSelectMode ? (isSelected && !d.locked ? 'all' : 'stroke') : 'none',
              touchAction: 'none',
              cursor: d.locked ? 'pointer' : 'move',
            }}
          >
            {d.showFill !== false && (
              <rect
                x={xStart}
                y={bounds.top}
                width={Math.max(8, xEnd - xStart)}
                height={bounds.height}
                fill={d.fillColor || (isDeltaMode ? 'rgba(168,85,247,0.05)' : 'rgba(59,130,246,0.05)')}
                fillOpacity={d.fillOpacity ?? 1}
                stroke={isSelected ? '#38BDF8' : color}
                strokeOpacity={isSelected ? 1 : 0.45}
                strokeWidth={isSelected ? Math.max(1.5, strokeWidth) : strokeWidth}
                strokeDasharray={dashArray}
              />
            )}
            {Array.from({ length: rows }, (_, i) => {
              const pLow = minP + i * step;
              const pHigh = pLow + step;
              const y1 = toSvgY(pHigh);
              const y2 = toSvgY(pLow);
              if (y1 === null || y2 === null) return null;
              const barH = Math.max(1.5, Math.abs(y2 - y1) - 1);
              const yTop = Math.min(y1, y2);
              const delta = buyBins[i] - sellBins[i];
              const tot = buyBins[i] + sellBins[i];
              const ratio = isDeltaMode ? Math.abs(delta) / maxBin : tot / maxBin;
              const w = Math.max(1, ratio * maxBarW);
              const fill = isDeltaMode
                ? delta >= 0
                  ? 'rgba(16,185,129,0.58)'
                  : 'rgba(244,63,94,0.58)'
                : i === pocIdx
                  ? 'rgba(245,158,11,0.72)'
                  : 'rgba(56,189,248,0.42)';
              return <rect key={i} x={xStart} y={yTop} width={w} height={barH} fill={fill} rx={1} />;
            })}
            {pocY !== null && (
              <line
                x1={xStart}
                y1={pocY}
                x2={xEnd}
                y2={pocY}
                stroke="#F59E0B"
                strokeWidth={1.4}
                strokeDasharray="4 2"
              />
            )}
          </g>
          {isSelected && p1 && renderHandle(d, 0, p1.x, p1.y, color)}
          {isSelected && p2 && renderHandle(d, 1, p2.x, p2.y, color)}
        </g>
      ),
      badge: null,
    };
  };

  interface RenderedShapeSplit {
    geom: React.ReactNode;
    badge?: React.ReactNode;
  }

  const renderShape = (d: ChartDrawingObject, isDraft = false): RenderedShapeSplit | null => {
    if (!controller || d.points.length === 0) return null;
    if (d.visible === false) return null;
    const color = d.color || '#38BDF8';
    const strokeWidth = d.lineWidth || 2;
    const opacity = d.opacity ?? 1;
    const dashArray = isDraft ? '4 4' : computeStrokeDashArray(d.lineStyle, strokeWidth);
    const isSelected = !isDraft && selectedDrawingId === d.id;
    const hasAlert = !isDraft && Boolean(alertDrawingIds?.has(d.id));
    const bodyPointerStyle = isSelectMode ? 'stroke' : 'none';
    const boxPointerStyle = isSelectMode ? (d.locked ? 'stroke' : 'all') : 'none';

    const renderAlertBellBadge = (cx: number, cy: number, keyId: string) => {
      if (cy < bounds.top + 4 || cy > bottomAxisY - 4) return null;
      const clampedX = Math.max(bounds.left + 14, Math.min(rightAxisX - 14, cx));
      return (
        <g key={`alert-bell-${keyId}`} data-testid={`drawing-alert-badge-${keyId}`} style={{ pointerEvents: 'none' }}>
          <circle cx={clampedX} cy={cy} r={8.5} fill="#0F172A" stroke="#F59E0B" strokeWidth={1.4} />
          <path
            d={`M${clampedX - 3.3} ${cy + 1.8}h6.6l-.7-1.1v-1.7a2.6 2.6 0 0 0-5.2 0v1.7z`}
            fill="#FBBF24"
          />
          <circle cx={clampedX} cy={cy + 3.1} r={1} fill="#FBBF24" />
        </g>
      );
    };

    // 1. HORIZONTAL LINE (Movable vertically + Live Right Price Axis Badge!)
    if (d.tool === 'hline') {
      const y = toSvgY(d.points[0].price);
      if (y === null) return null;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'ns-resize' }}
            >
              <line x1={bounds.left} y1={y} x2={rightAxisX} y2={y} stroke="transparent" strokeWidth={34} />
              <line
                x1={bounds.left}
                y1={y}
                x2={rightAxisX}
                y2={y}
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth}
                strokeDasharray={dashArray}
              />
            </g>
            {hasAlert && renderAlertBellBadge(rightAxisX - 18, y, d.id)}
            {isSelected && renderHandle(d, 0, bounds.left + bounds.width * 0.5, y, color)}
          </g>
        ),
        badge: renderRightPriceAxisBadge(y, d.points[0].price, color, d.id),
      };
    }

    // 2. HORIZONTAL RAY (Movable + Resizable Anchor + Live Right Price Axis Badge!)
    if (d.tool === 'hray') {
      const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (!p1) return null;
      const startX = d.extendLeft ? bounds.left : p1.x;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <line x1={startX} y1={p1.y} x2={rightAxisX} y2={p1.y} stroke="transparent" strokeWidth={34} />
              <line
                x1={startX}
                y1={p1.y}
                x2={rightAxisX}
                y2={p1.y}
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth}
                strokeDasharray={dashArray}
              />
            </g>
            {hasAlert && renderAlertBellBadge(Math.max(startX + 18, rightAxisX - 18), p1.y, d.id)}
            {isSelected && !d.locked ? renderHandle(d, 0, p1.x, p1.y, color) : <circle cx={p1.x} cy={p1.y} r={3.5} fill={color} style={{ pointerEvents: 'none' }} />}
          </g>
        ),
        badge: renderRightPriceAxisBadge(p1.y, d.points[0].price, color, d.id),
      };
    }

    // 3. VERTICAL LINE (Movable horizontally + Live Bottom Time Axis Date & Time Badge!)
    if (d.tool === 'vline') {
      const x = toSvgX(d.points[0].timeSec);
      if (x === null) return null;
      const vDash = d.lineStyle ? dashArray : '4 3';
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'ew-resize' }}
            >
              <line x1={x} y1={bounds.top} x2={x} y2={bottomAxisY} stroke="transparent" strokeWidth={34} />
              <line
                x1={x}
                y1={bounds.top}
                x2={x}
                y2={bottomAxisY}
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth}
                strokeDasharray={vDash}
              />
            </g>
            {isSelected && renderHandle(d, 0, x, bounds.top + bounds.height * 0.5, color)}
          </g>
        ),
        badge: renderBottomTimeAxisBadge(x, d.points[0].timeSec, color, d.id),
      };
    }

    // 3b. CROSS LINE (1-Point Full Horizontal + Vertical Intersection + Dual Axis Badges!)
    if (d.tool === 'crossLine') {
      const x = toSvgX(d.points[0].timeSec);
      const y = toSvgY(d.points[0].price);
      if (x === null && y === null) return null;
      return {
        geom: (
          <g key={d.id} opacity={opacity} data-testid={`mobile-cross-line-${d.id}`}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              {y !== null && (
                <>
                  <line x1={bounds.left} y1={y} x2={rightAxisX} y2={y} stroke="transparent" strokeWidth={32} />
                  <line
                    x1={bounds.left}
                    y1={y}
                    x2={rightAxisX}
                    y2={y}
                    stroke={color}
                    strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth}
                    strokeDasharray={dashArray}
                  />
                </>
              )}
              {x !== null && (
                <>
                  <line x1={x} y1={bounds.top} x2={x} y2={bottomAxisY} stroke="transparent" strokeWidth={32} />
                  <line
                    x1={x}
                    y1={bounds.top}
                    x2={x}
                    y2={bottomAxisY}
                    stroke={color}
                    strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth}
                    strokeDasharray={dashArray}
                  />
                </>
              )}
            </g>
            {x !== null && y !== null && (
              <circle cx={x} cy={y} r={3.5} fill="#0B0F19" stroke={color} strokeWidth={1.6} style={{ pointerEvents: 'none' }} />
            )}
            {isSelected && x !== null && y !== null && renderHandle(d, 0, x, y, color)}
          </g>
        ),
        badge:
          d.showPriceLabel === false ? null : (
            <React.Fragment key={`cross-badges-${d.id}`}>
              {y !== null && renderRightPriceAxisBadge(y, d.points[0].price, color, `${d.id}-p`)}
              {x !== null && renderBottomTimeAxisBadge(x, d.points[0].timeSec, color, `${d.id}-t`)}
            </React.Fragment>
          ),
      };
    }

    // 4. TEXT ANNOTATION (Movable)
    if (d.tool === 'text') {
      const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (!p1) return null;
      const label = d.text || 'Note';
      const fSize = d.fontSize ?? 12;
      const txtCol = d.textColor || color;
      const boxW = Math.max(48, label.length * (fSize * 0.62) + 14);
      const boxH = Math.max(22, fSize + 10);
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              {d.showTextBg !== false && (
                <rect
                  x={p1.x - 4}
                  y={p1.y - boxH + 6}
                  width={boxW}
                  height={boxH}
                  rx={5}
                  fill={d.textBgColor || 'rgba(15, 23, 42, 0.88)'}
                  fillOpacity={d.textBgOpacity ?? 0.9}
                  stroke={isSelected ? '#FBBF24' : color}
                  strokeWidth={isSelected ? 1.6 : 1}
                />
              )}
              <text x={p1.x + 3} y={p1.y - 1} fill={txtCol} fontSize={fSize} fontWeight={d.fontBold === false ? 500 : 700}>
                {label}
              </text>
            </g>
            {isSelected && renderHandle(d, 0, p1.x - 4, p1.y - 5, '#FBBF24')}
          </g>
        ),
      };
    }

    // 4b. TEXT & ANNOTATIONS SUITE (Anchored Text, Comment, Price Label, Flag Mark, Note, Price Note, Callout)
    if (d.tool === 'anchoredText') {
      const rx = Math.max(0.02, Math.min(0.98, d.anchorXRatio ?? 0.5));
      const ry = Math.max(0.02, Math.min(0.98, d.anchorYRatio ?? 0.25));
      const ax = bounds.left + rx * bounds.width;
      const ay = bounds.top + ry * bounds.height;
      const label = d.text?.trim() || 'Anchored Note';
      const fSize = d.fontSize ?? 12;
      const boxW = Math.max(66, label.length * (fSize * 0.62) + 26);
      const boxH = Math.max(24, fSize + 12);
      const bx = Math.max(bounds.left + 4, Math.min(bounds.left + bounds.width - boxW - 4, ax - boxW * 0.5));
      const by = Math.max(bounds.top + 4, Math.min(bounds.top + bounds.height - boxH - 4, ay - boxH * 0.5));
      return {
        geom: (
          <g key={d.id} opacity={opacity} data-testid={`mobile-anchored-text-${d.id}`}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <rect
                x={bx}
                y={by}
                width={boxW}
                height={boxH}
                rx={6}
                fill={d.showFill === false ? 'rgba(0,0,0,0.001)' : d.fillColor || '#131B2E'}
                fillOpacity={d.showFill === false ? 1 : d.fillOpacity ?? 0.88}
                stroke={isSelected ? '#FBBF24' : color}
                strokeWidth={isSelected ? 1.6 : 1.2}
              />
              <circle cx={bx + 9} cy={by + boxH * 0.5} r={2.6} fill={color} />
              <text x={bx + 17} y={by + boxH * 0.5 + 1} fill={d.textColor || '#F8FAFC'} fontSize={fSize} fontWeight={700} dominantBaseline="central">
                {label}
              </text>
            </g>
            {isSelected && renderHandle(d, 0, bx + boxW * 0.5, by + boxH * 0.5, '#FBBF24')}
          </g>
        ),
      };
    }

    if (d.tool === 'comment') {
      const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (!p1) return null;
      const labelLines = (d.text?.trim() || 'Comment').split(/\r?\n/).slice(0, 5);
      const fSize = d.fontSize ?? 12;
      const lineH = Math.round(fSize * 1.35);
      const maxChars = Math.max(...labelLines.map((l) => l.length), 6);
      const boxW = Math.max(60, maxChars * (fSize * 0.62) + 20);
      const boxH = Math.max(24, labelLines.length * lineH + 10);
      const flipDown = p1.y - 10 - boxH < bounds.top + 4;
      const bx = Math.max(bounds.left + 4, Math.min(bounds.left + bounds.width - boxW - 4, p1.x - Math.min(20, boxW * 0.28)));
      const by = flipDown ? Math.min(bounds.top + bounds.height - boxH - 4, p1.y + 10) : p1.y - 10 - boxH;
      const clampedX = Math.max(bx + 8, Math.min(bx + boxW - 8, p1.x));
      const tailL = Math.max(bx + 6, clampedX - 5);
      const tailR = Math.min(bx + boxW - 6, clampedX + 8);
      const pathD = flipDown
        ? `M ${bx + 6} ${by} H ${tailL} L ${p1.x} ${p1.y} L ${tailR} ${by} H ${bx + boxW - 6} Q ${bx + boxW} ${by} ${bx + boxW} ${by + 6} V ${by + boxH - 6} Q ${bx + boxW} ${by + boxH} ${bx + boxW - 6} ${by + boxH} H ${bx + 6} Q ${bx} ${by + boxH} ${bx} ${by + boxH - 6} V ${by + 6} Q ${bx} ${by} ${bx + 6} ${by} Z`
        : `M ${bx + 6} ${by} H ${bx + boxW - 6} Q ${bx + boxW} ${by} ${bx + boxW} ${by + 6} V ${by + boxH - 6} Q ${bx + boxW} ${by + boxH} ${bx + boxW - 6} ${by + boxH} H ${tailR} L ${p1.x} ${p1.y} L ${tailL} ${by + boxH} H ${bx + 6} Q ${bx} ${by + boxH} ${bx} ${by + boxH - 6} V ${by + 6} Q ${bx} ${by} ${bx + 6} ${by} Z`;
      return {
        geom: (
          <g key={d.id} opacity={opacity} data-testid={`mobile-comment-${d.id}`}>
            <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
              <path d={pathD} fill={d.fillColor || color} fillOpacity={d.fillOpacity ?? 0.92} stroke={isSelected ? '#FBBF24' : color} strokeWidth={isSelected ? 1.6 : 1.1} />
              <text x={bx + boxW * 0.5} y={by + 5 + lineH * 0.55} fill={d.textColor || '#FFFFFF'} fontSize={fSize} fontWeight={700} textAnchor="middle">
                {labelLines.map((ln, idx) => (
                  <tspan key={idx} x={bx + boxW * 0.5} dy={idx === 0 ? 0 : lineH}>
                    {ln}
                  </tspan>
                ))}
              </text>
            </g>
            {isSelected && renderHandle(d, 0, p1.x, p1.y, '#FBBF24')}
          </g>
        ),
      };
    }

    if (d.tool === 'priceLabel') {
      const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (!p1) return null;
      const pStr = d.points[0].price.toFixed(pricePrecision);
      const label = d.text?.trim() ? `${pStr} · ${d.text.trim()}` : pStr;
      const fSize = d.fontSize ?? 11;
      const tagH = Math.max(22, Math.round(fSize * 1.75));
      const halfH = tagH * 0.5;
      const tagW = Math.max(62, label.length * (fSize * 0.62) + 16);
      const flipLeft = p1.x + 10 + tagW > bounds.left + bounds.width - 6;
      const poly = flipLeft
        ? `${p1.x},${p1.y} ${p1.x - 10},${p1.y - halfH} ${p1.x - 10 - tagW},${p1.y - halfH} ${p1.x - 10 - tagW},${p1.y + halfH} ${p1.x - 10},${p1.y + halfH}`
        : `${p1.x},${p1.y} ${p1.x + 10},${p1.y - halfH} ${p1.x + 10 + tagW},${p1.y - halfH} ${p1.x + 10 + tagW},${p1.y + halfH} ${p1.x + 10},${p1.y + halfH}`;
      const tx = flipLeft ? p1.x - 10 - tagW * 0.5 : p1.x + 10 + tagW * 0.5;
      return {
        geom: (
          <g key={d.id} opacity={opacity} data-testid={`mobile-price-label-${d.id}`}>
            <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
              <polygon points={poly} fill={d.fillColor || color} fillOpacity={d.fillOpacity ?? 0.96} stroke={isSelected ? '#FBBF24' : color} strokeWidth={isSelected ? 1.6 : 1} />
              <text x={tx} y={p1.y + 0.5} fill={d.textColor || '#FFFFFF'} fontSize={fSize} fontWeight={700} textAnchor="middle" dominantBaseline="central">
                {label}
              </text>
            </g>
            {isSelected && renderHandle(d, 0, p1.x, p1.y, '#FBBF24')}
          </g>
        ),
      };
    }

    if (d.tool === 'flagMark') {
      const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (!p1) return null;
      const topY = p1.y - 28;
      const poly = `${p1.x},${topY} ${p1.x + 20},${topY + 6.5} ${p1.x},${topY + 13}`;
      return {
        geom: (
          <g key={d.id} opacity={opacity} data-testid={`mobile-flag-mark-${d.id}`}>
            <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
              <rect x={p1.x - 12} y={topY - 6} width={44} height={40} fill="transparent" />
              <line x1={p1.x} y1={p1.y} x2={p1.x} y2={topY} stroke={color} strokeWidth={Math.max(1.8, strokeWidth)} strokeLinecap="round" />
              <polygon points={poly} fill={d.fillColor || color} fillOpacity={d.fillOpacity ?? 0.95} stroke={isSelected ? '#FBBF24' : color} strokeWidth={1.2} />
              {d.text?.trim() && (
                <text x={p1.x + 24} y={topY + 7} fill={d.textColor || '#FFFFFF'} fontSize={d.fontSize ?? 11} fontWeight={700} dominantBaseline="central">
                  {d.text.trim()}
                </text>
              )}
            </g>
            {isSelected && renderHandle(d, 0, p1.x, p1.y, '#FBBF24')}
          </g>
        ),
      };
    }

    if ((d.tool === 'note' || d.tool === 'priceNote' || d.tool === 'callout') && d.points.length >= 2) {
      const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      const p2 = toSvgPoint(d.points[1].timeSec, d.points[1].price);
      if (!p1 || !p2) return null;
      const fSize = d.fontSize ?? 11;
      const priceHeader = d.tool === 'priceNote' ? d.points[0].price.toFixed(pricePrecision) : '';
      const bodyTxt = d.text?.trim() || (d.tool === 'callout' ? 'Callout' : d.tool === 'note' ? 'Note' : '');
      const longest = Math.max(priceHeader.length, bodyTxt.length);
      const boxW = Math.max(66, longest * (fSize * 0.64) + 20);
      const boxH = d.tool === 'priceNote' && bodyTxt ? fSize * 2 + 22 : Math.max(24, fSize + 14);
      const bx = p2.x - boxW * 0.5;
      const by = p2.y - boxH * 0.5;
      const dx = p1.x - p2.x;
      const dy = p1.y - p2.y;
      const dist = Math.hypot(dx, dy);
      const tailPoly =
        d.tool === 'callout' && dist > 12
          ? `${p1.x},${p1.y} ${p2.x - (dy / dist) * 6},${p2.y + (dx / dist) * 6} ${p2.x + (dy / dist) * 6},${p2.y - (dx / dist) * 6}`
          : null;
      return {
        geom: (
          <g key={d.id} opacity={opacity} data-testid={`mobile-${d.tool}-${d.id}`}>
            <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
              <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="transparent" strokeWidth={24} />
              {tailPoly ? (
                <polygon points={tailPoly} fill={d.fillColor || '#131B2E'} fillOpacity={d.fillOpacity ?? 0.92} stroke={isSelected ? '#FBBF24' : color} strokeWidth={1.3} />
              ) : (
                <>
                  <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={color} strokeWidth={1.5} strokeDasharray={dashArray} />
                  <circle cx={p1.x} cy={p1.y} r={4} fill={color} />
                </>
              )}
              <rect x={bx} y={by} width={boxW} height={boxH} rx={6} fill={d.fillColor || '#131B2E'} fillOpacity={d.fillOpacity ?? 0.94} stroke={isSelected ? '#FBBF24' : color} strokeWidth={isSelected ? 1.6 : 1.3} />
              {d.tool === 'priceNote' ? (
                <>
                  <rect x={bx + 1} y={by + 1} width={boxW - 2} height={20} rx={5} fill={color} fillOpacity={0.92} />
                  <text x={bx + boxW * 0.5} y={by + 11.5} fill="#FFFFFF" fontSize={fSize} fontWeight={700} textAnchor="middle" dominantBaseline="central">
                    {priceHeader}
                  </text>
                  {bodyTxt && (
                    <text x={bx + boxW * 0.5} y={by + 20 + (boxH - 20) * 0.5} fill={d.textColor || '#F8FAFC'} fontSize={fSize} fontWeight={600} textAnchor="middle" dominantBaseline="central">
                      {bodyTxt}
                    </text>
                  )}
                </>
              ) : (
                <text x={bx + boxW * 0.5} y={by + boxH * 0.5 + 0.5} fill={d.textColor || '#FFFFFF'} fontSize={fSize} fontWeight={700} textAnchor="middle" dominantBaseline="central">
                  {bodyTxt}
                </text>
              )}
            </g>
            {isSelected && renderHandle(d, 0, p1.x, p1.y, '#FBBF24')}
            {isSelected && renderHandle(d, 1, p2.x, p2.y, '#FBBF24')}
          </g>
        ),
      };
    }

    // 5. ANCHORED VWAP (Movable anchor + Memoized cumulative VWAP)
    if (d.tool === 'avwap') {
      const startMs = d.points[0].timeSec * 1000;
      const avwapColor = d.color || '#F472B6';
      const cacheKey = `avwap:${d.id}:${startMs}:${lastCandleKey}`;
      let vwapPts = profileCacheRef.current.get(cacheKey) as Array<{ timeSec: number; price: number }> | undefined;
      if (!vwapPts) {
        const slice = candles.filter((c) => c.openTimeMs >= startMs);
        vwapPts = [];
        let cumPV = 0;
        let cumV = 0;
        for (const c of slice) {
          const tp = (c.high + c.low + c.close) / 3;
          const v = Math.max(1, c.volume || 1);
          cumPV += tp * v;
          cumV += v;
          vwapPts.push({ timeSec: Math.floor(c.openTimeMs / 1000), price: cumPV / cumV });
        }
        if (profileCacheRef.current.size > 48) profileCacheRef.current.clear();
        profileCacheRef.current.set(cacheKey, vwapPts);
      }
      const pAnchor = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (vwapPts.length >= 2) {
        // Clip Anchored VWAP polyline to visible viewport window + decimate for 60 FPS SVG rendering
        const visRange = controller.getVisibleLogicalRange();
        let visStartSec = -Infinity;
        let visEndSec = Infinity;
        if (visRange && candles.length > 0) {
          const loIdx = Math.max(0, Math.floor(visRange.from) - 2);
          const hiIdx = Math.min(candles.length - 1, Math.ceil(visRange.to) + 2);
          if (loIdx <= hiIdx) {
            visStartSec = Math.floor(candles[loIdx].openTimeMs / 1000);
            visEndSec = Math.floor(candles[hiIdx].openTimeMs / 1000);
          }
        }
        const clippedPts = vwapPts.filter((vp) => vp.timeSec >= visStartSec && vp.timeSec <= visEndSec);
        const sourcePts = clippedPts.length >= 2 ? clippedPts : vwapPts;
        const maxPolyPts = Math.max(120, Math.round(bounds.width * 1.5));
        const stride = sourcePts.length > maxPolyPts ? Math.ceil(sourcePts.length / maxPolyPts) : 1;
        const pts: string[] = [];
        for (let i = 0; i < sourcePts.length; i += stride) {
          const vp = sourcePts[i];
          const coord = toSvgPoint(vp.timeSec, vp.price);
          if (coord) pts.push(`${coord.x.toFixed(1)},${coord.y.toFixed(1)}`);
        }
        if (stride > 1 && sourcePts.length > 0) {
          const lastVp = sourcePts[sourcePts.length - 1];
          const lastCoord = toSvgPoint(lastVp.timeSec, lastVp.price);
          if (lastCoord) pts.push(`${lastCoord.x.toFixed(1)},${lastCoord.y.toFixed(1)}`);
        }
        if (pts.length >= 2) {
          return {
            geom: (
              <g key={d.id} opacity={opacity}>
                <g
                  onPointerDown={(e) => startBodyDrag(e, d)}
                  style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
                >
                  <polyline points={pts.join(' ')} fill="none" stroke="transparent" strokeWidth={34} />
                  <polyline
                    points={pts.join(' ')}
                    fill="none"
                    stroke={avwapColor}
                    strokeWidth={isSelected ? strokeWidth + 0.8 : strokeWidth}
                    strokeDasharray={dashArray}
                  />
                </g>
                {isSelected && pAnchor && renderHandle(d, 0, pAnchor.x, pAnchor.y, avwapColor)}
              </g>
            ),
          };
        }
      }
      if (!pAnchor) return null;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <line x1={pAnchor.x} y1={pAnchor.y} x2={rightAxisX} y2={pAnchor.y} stroke="transparent" strokeWidth={34} />
              <line
                x1={pAnchor.x}
                y1={pAnchor.y}
                x2={rightAxisX}
                y2={pAnchor.y}
                stroke={avwapColor}
                strokeWidth={strokeWidth}
                strokeDasharray={dashArray || '4 2'}
              />
            </g>
            {isSelected && renderHandle(d, 0, pAnchor.x, pAnchor.y, avwapColor)}
          </g>
        ),
      };
    }

    if (d.tool === 'avp' || d.tool === 'adp') {
      return renderProfileOverlay(d, d.points[0].timeSec, null, d.tool === 'adp', isSelected);
    }

    // 5b. ARROW MARK UP / ARROW MARK DOWN (1-Point Directional Badges)
    if (d.tool === 'arrowMarkUp' || d.tool === 'arrowMarkDown') {
      const pm = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (!pm) return null;
      const isUp = d.tool === 'arrowMarkUp';
      const sc = 0.85 + Math.max(1, Math.min(4, strokeWidth)) * 0.16;
      const hw = 9.5 * sc;
      const hh = 10 * sc;
      const sw = 4.2 * sc;
      const sh = 11 * sc;
      const poly = isUp
        ? `${pm.x},${pm.y} ${pm.x + hw},${pm.y + hh} ${pm.x + sw},${pm.y + hh} ${pm.x + sw},${pm.y + hh + sh} ${pm.x - sw},${pm.y + hh + sh} ${pm.x - sw},${pm.y + hh} ${pm.x - hw},${pm.y + hh}`
        : `${pm.x},${pm.y} ${pm.x + hw},${pm.y - hh} ${pm.x + sw},${pm.y - hh} ${pm.x + sw},${pm.y - hh - sh} ${pm.x - sw},${pm.y - hh - sh} ${pm.x - sw},${pm.y - hh} ${pm.x - hw},${pm.y - hh}`;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
              <circle cx={pm.x} cy={isUp ? pm.y + 10 : pm.y - 10} r={22} fill="transparent" />
              <polygon points={poly} fill={color} stroke={isSelected ? '#FFFFFF' : 'rgba(11,14,20,0.65)'} strokeWidth={1.1} />
              {d.text && d.showText !== false && (
                <text x={pm.x} y={isUp ? pm.y + hh + sh + 12 : pm.y - hh - sh - 6} textAnchor="middle" fill={d.textColor || color} fontSize={d.fontSize ?? 11} fontWeight={700}>
                  {d.text}
                </text>
              )}
            </g>
            {isSelected && renderHandle(d, 0, pm.x, pm.y, color)}
          </g>
        ),
      };
    }

    // 6. FREEHAND BRUSH, HIGHLIGHTER & MULTI-POINT PATH / POLYLINE
    if (d.tool === 'brush' || d.tool === 'highlighter' || d.tool === 'path' || d.tool === 'polyline') {
      const coords: Array<{ x: number; y: number; idx: number }> = [];
      d.points.forEach((pt, idx) => {
        const c = toSvgPoint(pt.timeSec, pt.price);
        if (c) coords.push({ x: c.x, y: c.y, idx });
      });
      if (coords.length < 2) return null;
      const polyStr = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      const isHl = d.tool === 'highlighter';
      const isPolyClosed =
        !isDraft &&
        d.tool === 'polyline' &&
        coords.length >= 3 &&
        (Math.hypot(coords[coords.length - 1].x - coords[0].x, coords[coords.length - 1].y - coords[0].y) <= 18 ||
          Boolean(d.showFill));
      const effStrokeW = isHl ? Math.max(10, strokeWidth * 6) : isSelected ? strokeWidth + 1.5 : strokeWidth;
      const effStrokeCol = isHl ? hexToRgba(color, Math.max(0.15, Math.min(0.85, opacity))) : color;
      return {
        geom: (
          <g key={d.id} opacity={isHl ? 1 : opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: isPolyClosed && isSelected && !d.locked ? 'all' : bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              {isPolyClosed && d.showFill !== false && (
                <polygon points={polyStr} fill={hexToRgba(d.fillColor || color, d.fillOpacity ?? 0.2)} stroke="none" />
              )}
              {isPolyClosed ? (
                <>
                  <polygon points={polyStr} fill="none" stroke="transparent" strokeWidth={32} />
                  <polygon points={polyStr} fill="none" stroke={color} strokeWidth={effStrokeW} strokeLinejoin="round" strokeDasharray={dashArray} />
                </>
              ) : (
                <>
                  <polyline points={polyStr} fill="none" stroke="transparent" strokeWidth={32} />
                  <polyline
                    points={polyStr}
                    fill="none"
                    stroke={effStrokeCol}
                    strokeWidth={effStrokeW}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={isHl ? undefined : dashArray}
                  />
                </>
              )}
            </g>
            {(d.tool === 'path' || d.tool === 'polyline') &&
              coords.map((c) =>
                isSelected && !d.locked ? (
                  renderHandle(d, c.idx, c.x, c.y, color)
                ) : (
                  <circle key={c.idx} cx={c.x} cy={c.y} r={3.2} fill={color} style={{ pointerEvents: 'none' }} />
                ),
              )}
            {(d.tool === 'brush' || d.tool === 'highlighter') && isSelected && coords.length >= 2 && (
              <>
                {renderHandle(d, 0, coords[0].x, coords[0].y, color)}
                {renderHandle(d, coords[coords.length - 1].idx, coords[coords.length - 1].x, coords[coords.length - 1].y, color)}
              </>
            )}
          </g>
        ),
      };
    }

    if (d.points.length < 2) return null;

    // Bars Pattern rendered BEFORE strict p1/p2 guard so off-screen source window never hides visible projected ghost candles!
    if (d.tool === 'barsPattern') {
      const isLog = controller.getPriceScaleState?.().scaleMode === 'logarithmic';
      const p1Opt = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      const p2Opt = toSvgPoint(d.points[1].timeSec, d.points[1].price);
      const hasSrc = Boolean(p1Opt && p2Opt);

      if (isDraft && d.points.length < 3) {
        if (!p1Opt || !p2Opt) return null;
        return {
          geom: (
            <g key={d.id} opacity={opacity} style={{ pointerEvents: 'none' }}>
              <rect
                x={Math.min(p1Opt.x, p2Opt.x)}
                y={Math.min(p1Opt.y, p2Opt.y)}
                width={Math.max(4, Math.abs(p2Opt.x - p1Opt.x))}
                height={Math.max(4, Math.abs(p2Opt.y - p1Opt.y))}
                fill={hexToRgba(color, 0.12)}
                stroke={color}
                strokeWidth={1.3}
                strokeDasharray="4 3"
              />
            </g>
          ),
        };
      }

      const pt2 = d.points[2] ?? d.points[1];
      const p3 = toSvgPoint(pt2.timeSec, pt2.price) ?? p2Opt;
      if (!p3) return null;
      const clones = buildBarsPatternClones(candles, d.points[0], d.points[1], pt2, isLog);
      const barStepPx =
        hasSrc && clones.length > 1
          ? Math.max(4, Math.abs(p2Opt!.x - p1Opt!.x) / Math.max(1, clones.length - 1))
          : 8;
      const bodyW = Math.max(3, Math.min(12, barStepPx * 0.65));
      const baseT = clones.length > 0 ? clones[0].timeSec : pt2.timeSec;
      const stepSec =
        candles.length >= 2
          ? Math.max(1, Math.round((candles[candles.length - 1].openTimeMs - candles[candles.length - 2].openTimeMs) / 1000))
          : 900;
      const bars = clones
        .map((b) => {
          const xRaw = toSvgX(b.timeSec);
          const x = xRaw !== null ? xRaw : p3.x + ((b.timeSec - baseT) / stepSec) * barStepPx;
          const yO = toSvgY(b.open);
          const yH = toSvgY(b.high);
          const yL = toSvgY(b.low);
          const yC = toSvgY(b.close);
          if (yO === null || yH === null || yL === null || yC === null) return null;
          return { x, yO, yH, yL, yC, isBullish: b.isBullish };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
      return {
        geom: (
          <g key={d.id} opacity={opacity} data-testid={`mobile-bars-pattern-${d.id}`}>
            <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
              {hasSrc && isSelected && (
                <rect
                  x={Math.min(p1Opt!.x, p2Opt!.x)}
                  y={Math.min(p1Opt!.y, p2Opt!.y)}
                  width={Math.max(4, Math.abs(p2Opt!.x - p1Opt!.x))}
                  height={Math.max(4, Math.abs(p2Opt!.y - p1Opt!.y))}
                  fill={hexToRgba(color, 0.08)}
                  stroke={color}
                  strokeWidth={1}
                  strokeDasharray="4 3"
                />
              )}
              {bars.map((b, i) => {
                const bCol = b.isBullish ? '#089981' : '#F23645';
                return (
                  <g key={i}>
                    <line x1={b.x} y1={b.yH} x2={b.x} y2={b.yL} stroke={bCol} strokeWidth={1.2} />
                    <rect
                      x={b.x - bodyW * 0.5}
                      y={Math.min(b.yO, b.yC)}
                      width={bodyW}
                      height={Math.max(1.5, Math.abs(b.yC - b.yO))}
                      fill={hexToRgba(bCol, 0.65)}
                      stroke={bCol}
                      strokeWidth={1}
                    />
                  </g>
                );
              })}
            </g>
            {isSelected && !d.locked && (
              <>
                {hasSrc && renderHandle(d, 0, p1Opt!.x, p1Opt!.y, color)}
                {hasSrc && renderHandle(d, 1, p2Opt!.x, p2Opt!.y, color)}
                {d.points.length >= 3 && renderHandle(d, 2, p3.x, p3.y, '#FBBF24')}
              </>
            )}
          </g>
        ),
      };
    }

    const isVerticalTimeOnlyTool = d.tool === 'fibTimeZone' || d.tool === 'cyclicLines';
    let p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
    let p2 = toSvgPoint(d.points[1].timeSec, d.points[1].price);
    if (isVerticalTimeOnlyTool) {
      if (!p1) {
        const x1Fallback = toSvgX(d.points[0].timeSec);
        if (x1Fallback !== null) p1 = { x: x1Fallback, y: bounds.top + bounds.height * 0.5 };
      }
      if (!p2) {
        const x2Fallback = toSvgX(d.points[1].timeSec);
        if (x2Fallback !== null) p2 = { x: x2Fallback, y: p1?.y ?? bounds.top + bounds.height * 0.5 };
      }
    }
    if (!p1 || !p2) return null;

    if (d.tool === 'frvp' || d.tool === 'frdp' || d.tool === 'frvdt') {
      return renderProfileOverlay(d, d.points[0].timeSec, d.points[1].timeSec, d.tool === 'frdp', isSelected);
    }

    // 7. LONG / SHORT POSITION (Movable body + 3 Resizable handles: Entry, TP Target, SL Stop!)
    if (d.tool === 'longPosition' || d.tool === 'shortPosition') {
      const isLong = d.tool === 'longPosition';
      const entry = d.points[0];
      const target = d.points[1];
      const stop = d.points[2] ?? {
        timeSec: target.timeSec,
        price: isLong
          ? entry.price - Math.abs(target.price - entry.price) * 0.5
          : entry.price + Math.abs(target.price - entry.price) * 0.5,
      };
      const yEntry = toSvgY(entry.price);
      const yTarget = toSvgY(target.price);
      const yStop = toSvgY(stop.price);
      if (yEntry === null || yTarget === null || yStop === null) return null;
      const rx = Math.min(p1.x, p2.x);
      const rw = Math.max(54, Math.abs(p2.x - p1.x));
      const reward = Math.abs(target.price - entry.price);
      const risk = Math.max(1e-9, Math.abs(entry.price - stop.price));
      const rr = (reward / risk).toFixed(2);
      const fillOp = d.showFill === false ? 0 : d.targetFillOpacity ?? d.fillOpacity ?? 0.2;
      const stopFillOp = d.showFill === false ? 0 : d.stopFillOpacity ?? d.fillOpacity ?? 0.2;
      const targetColor = d.targetFillColor || '#089981';
      const stopColor = d.stopFillColor || '#F23645';
      const entryColor = d.color || '#787B86';
      const showStats = d.showStats !== false && (Boolean(d.alwaysShowStats) || isSelected);
      const midX = rx + rw / 2;
      const targetPct = entry.price !== 0 ? (reward / entry.price) * 100 : 0;
      const stopPct = entry.price !== 0 ? (risk / entry.price) * 100 : 0;
      const targetTxt = `Target: ${reward.toFixed(pricePrecision)} (${targetPct.toFixed(2)}%)`;
      const stopTxt = `Stop: ${risk.toFixed(pricePrecision)} (${stopPct.toFixed(2)}%)`;
      const entryTxt = `${isLong ? 'Long' : 'Short'} · R/R: ${rr}`;
      const tPillW = Math.max(106, Math.round(targetTxt.length * 6.2 + 14));
      const sPillW = Math.max(100, Math.round(stopTxt.length * 6.2 + 14));
      const ePillW = Math.max(96, Math.round(entryTxt.length * 6.2 + 14));
      const tTop = Math.min(yEntry, yTarget);
      const tH = Math.max(2, Math.abs(yTarget - yEntry));
      const sTop = Math.min(yEntry, yStop);
      const sH = Math.max(2, Math.abs(yStop - yEntry));
      const targetPillY = yTarget <= yEntry ? tTop - 22 : tTop + tH + 4;
      const stopPillY = yStop >= yEntry ? sTop + sH + 4 : sTop - 22;
      const entryPillY = yTarget <= yEntry ? yEntry - 22 : yEntry + 4;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <rect
                x={rx}
                y={tTop}
                width={rw}
                height={tH}
                fill={targetColor}
                fillOpacity={fillOp}
                stroke="none"
              />
              <rect
                x={rx}
                y={sTop}
                width={rw}
                height={sH}
                fill={stopColor}
                fillOpacity={stopFillOp}
                stroke="none"
              />
              <line x1={rx} y1={yEntry} x2={rx + rw} y2={yEntry} stroke={entryColor} strokeWidth={Math.max(1, strokeWidth)} />
            </g>
            {showStats && (
              <g style={{ pointerEvents: 'none' }}>
                <rect x={midX - tPillW / 2} y={targetPillY} width={tPillW} height={19} rx={4} fill={targetColor} />
                <text x={midX} y={targetPillY + 13} textAnchor="middle" fill="#FFFFFF" fontSize={10} fontWeight={600}>
                  {targetTxt}
                </text>
                <rect x={midX - sPillW / 2} y={stopPillY} width={sPillW} height={19} rx={4} fill={stopColor} />
                <text x={midX} y={stopPillY + 13} textAnchor="middle" fill="#FFFFFF" fontSize={10} fontWeight={600}>
                  {stopTxt}
                </text>
                <rect x={midX - ePillW / 2} y={entryPillY} width={ePillW} height={19} rx={4} fill={entryColor} />
                <text x={midX} y={entryPillY + 13} textAnchor="middle" fill="#FFFFFF" fontSize={10} fontWeight={600}>
                  {entryTxt}
                </text>
              </g>
            )}
            {isSelected && (
              <>
                {renderHandle(d, 0, p1.x, yEntry, '#2962FF')}
                {renderHandle(d, 1, p2.x, yTarget, '#2962FF')}
                {d.points.length >= 3 && renderHandle(d, 2, p2.x, yStop, '#2962FF')}
              </>
            )}
          </g>
        ),
      };
    }

    // 8. PRICE RANGE / DATE RANGE (Movable + 2 Corner Resize Handles)
    if (d.tool === 'measure' || d.tool === 'dateRange') {
      const rx = Math.min(p1.x, p2.x);
      const ry = Math.min(p1.y, p2.y);
      const rw = Math.max(4, Math.abs(p2.x - p1.x));
      const rh = Math.max(4, Math.abs(p2.y - p1.y));
      const diff = d.points[1].price - d.points[0].price;
      const pct = d.points[0].price > 0 ? (diff / d.points[0].price) * 100 : 0;
      const dur = formatDurationSpan(d.points[1].timeSec - d.points[0].timeSec);
      const isUp = diff >= 0;
      const fillCol = d.color || (d.tool === 'dateRange' ? '#38BDF8' : isUp ? '#10B981' : '#F43F5E');
      const label =
        d.tool === 'dateRange'
          ? `${dur}`
          : `${diff >= 0 ? '+' : ''}${diff.toFixed(pricePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <rect
                x={rx}
                y={ry}
                width={rw}
                height={rh}
                fill={d.fillColor || fillCol}
                fillOpacity={d.showFill === false ? 0 : d.fillOpacity ?? 0.16}
                stroke={fillCol}
                strokeWidth={isSelected ? strokeWidth + 0.6 : strokeWidth}
                strokeDasharray={dashArray}
              />
              <rect x={rx} y={Math.max(bounds.top + 4, ry - 20)} width={Math.max(66, label.length * 6.5 + 12)} height={18} rx={4} fill={fillCol} />
              <text x={rx + 6} y={Math.max(bounds.top + 16, ry - 8)} fill="#FFFFFF" fontSize={10} fontWeight={700}>
                {label}
              </text>
            </g>
            {isSelected && (
              <>
                {renderHandle(d, 0, p1.x, p1.y, fillCol)}
                {renderHandle(d, 1, p2.x, p2.y, fillCol)}
              </>
            )}
          </g>
        ),
      };
    }

    // 9. RECTANGLE / ZONE BOX (Movable + 2 Corner Resize Handles + Fill/Dash/Text Support)
    if (d.tool === 'rectangle') {
      const rx = Math.min(p1.x, p2.x);
      const ry = Math.min(p1.y, p2.y);
      const rw = Math.max(4, Math.abs(p2.x - p1.x));
      const rh = Math.max(4, Math.abs(p2.y - p1.y));
      const fillCol = d.fillColor || color;
      const fillOp = d.showFill === false ? 0 : d.fillOpacity ?? 0.14;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <rect
                x={rx}
                y={ry}
                width={rw}
                height={rh}
                fill={fillCol}
                fillOpacity={fillOp}
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.5 : strokeWidth}
                strokeDasharray={dashArray}
              />
              {d.text && d.showText !== false && (
                <text
                  x={rx + rw * 0.5}
                  y={ry + rh * 0.5 + 4}
                  textAnchor="middle"
                  fill={d.textColor || color}
                  fontSize={d.fontSize ?? 12}
                  fontWeight={700}
                >
                  {d.text}
                </text>
              )}
            </g>
            {isSelected && (
              <>
                {renderHandle(d, 0, p1.x, p1.y, color)}
                {renderHandle(d, 1, p2.x, p2.y, color)}
              </>
            )}
          </g>
        ),
      };
    }

    // 10. FIB RETRACEMENT (Movable + 2 Anchor Resize Handles + Synced Levels + Log Scale)
    const isLogScale = controller?.getPriceScaleState?.().scaleMode === 'logarithmic';
    if (d.tool === 'fibRetracement') {
      const rawStart = d.extendLeft ? bounds.left : Math.min(p1.x, p2.x);
      const rawEnd = d.extendRight ? rightAxisX : Math.max(p1.x, p2.x, rawStart + 80);
      const xStart = Math.max(bounds.left, Math.min(rawStart, rawEnd));
      const xEnd = Math.min(rightAxisX, Math.max(rawStart, rawEnd));
      const isRev = Boolean(d.fibReverse);
      const unicolorOn = Boolean(d.fibUnicolor && d.fibUnicolorColor);
      const unicolorHex = d.fibUnicolorColor || color;
      const showBg = d.showFill !== false;
      const bgOp = typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.14;
      const fibRatios = (
        Array.isArray(d.fibLevels) && d.fibLevels.length > 0
          ? d.fibLevels.filter((lv) => lv.enabled !== false)
          : FIB_RATIOS.map((ratio) => ({
              id: `m-fib-${ratio}`,
              ratio,
              color: ratio === 0.5 || ratio === 0.618 ? '#F59E0B' : color,
              lineWidth: 1,
              lineStyle: 'solid' as const,
              enabled: true,
            }))
      )
        .slice()
        .sort((a, b) => a.ratio - b.ratio);
      const fibItems = fibRatios
        .map((lv) => {
          const levelPrice = isRev
            ? computeFibLevelPrice(d.points[0].price, d.points[1].price, lv.ratio, isLogScale)
            : computeFibLevelPrice(d.points[1].price, d.points[0].price, lv.ratio, isLogScale);
          if (levelPrice === null) return null;
          const ly = toSvgY(levelPrice);
          if (ly === null) return null;
          const lvCol = unicolorOn ? unicolorHex : lv.color || (lv.ratio === 0.5 || lv.ratio === 0.618 ? '#F59E0B' : color);
          return { lv, levelPrice, ly, lvCol };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{
                pointerEvents: isSelectMode ? (isSelected && !d.locked ? 'all' : 'stroke') : 'none',
                touchAction: 'none',
                cursor: 'move',
              }}
            >
              {showBg &&
                xEnd > xStart &&
                fibItems.map((curr, idx) => {
                  if (idx === 0) return null;
                  const prev = fibItems[idx - 1];
                  const top = Math.max(bounds.top, Math.min(prev.ly, curr.ly));
                  const bot = Math.min(bottomAxisY, Math.max(prev.ly, curr.ly));
                  if (bot <= top + 0.3) return null;
                  return (
                    <rect
                      key={`mf-band-${curr.lv.id}`}
                      x={xStart}
                      y={top}
                      width={xEnd - xStart}
                      height={bot - top}
                      fill={hexToRgba(curr.lvCol, bgOp)}
                      stroke="none"
                    />
                  );
                })}
              <line
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={hexToRgba(unicolorOn ? unicolorHex : color, 0.7)}
                strokeWidth={1.1}
                strokeDasharray="3 3"
              />
              {fibItems.map(({ lv, levelPrice, ly, lvCol }) => {
                if (ly < bounds.top - 24 || ly > bottomAxisY + 24) return null;
                const lvlDash = computeStrokeDashArray(lv.lineStyle, lv.lineWidth) || dashArray;
                const ratioStr =
                  d.fibShowPercent === false ? String(lv.ratio) : `${(lv.ratio * 100).toFixed(1)}%`;
                const priceStr = d.fibShowPrice === false ? '' : ` (${levelPrice.toFixed(pricePrecision)})`;
                const txt = d.fibShowLevels === false ? priceStr.trim() : `${ratioStr}${priceStr}`;
                return (
                  <g key={lv.id}>
                    <line x1={xStart} y1={ly} x2={xEnd} y2={ly} stroke="transparent" strokeWidth={22} />
                    <line
                      x1={xStart}
                      y1={ly}
                      x2={xEnd}
                      y2={ly}
                      stroke={lvCol}
                      strokeWidth={lv.lineWidth || (lv.ratio === 0.618 ? Math.max(1.6, strokeWidth) : strokeWidth * 0.75)}
                      strokeDasharray={lvlDash}
                    />
                    {txt && (
                      <text x={xStart + 4} y={ly - 3} fill={lvCol} fontSize={9.5}>
                        {txt}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
            {isSelected && (
              <>
                {renderHandle(d, 0, p1.x, p1.y, '#F59E0B')}
                {renderHandle(d, 1, p2.x, p2.y, '#F59E0B')}
              </>
            )}
          </g>
        ),
      };
    }

    // 10b. SYNCED FIB & GANN SUITE (Trend Fib Extension, Fib Channel, Gann Box, Fib Time Zone, Gann Fan)
    if (
      d.tool === 'trendFibExtension' ||
      d.tool === 'fibChannel' ||
      d.tool === 'gannBox' ||
      d.tool === 'fibTimeZone' ||
      d.tool === 'gannFan'
    ) {
      const levels = (
        Array.isArray(d.fibLevels) && d.fibLevels.length > 0
          ? d.fibLevels
          : cloneDefaultLevelsForTool(d.tool)
      )
        .filter((lv) => lv.enabled !== false)
        .slice()
        .sort((a, b) => a.ratio - b.ratio);
      const isRev = Boolean(d.fibReverse);
      const unicolorOn = Boolean(d.fibUnicolor && d.fibUnicolorColor);
      const unicolorHex = d.fibUnicolorColor || color;
      const showBg = d.showFill !== false;
      const bgOp = typeof d.fillOpacity === 'number' ? d.fillOpacity : d.tool === 'gannFan' || d.tool === 'fibTimeZone' ? 0.1 : 0.14;
      const showLvls = d.fibShowLevels !== false;
      const showPrice = d.fibShowPrice !== false;
      const showPct = Boolean(d.fibShowPercent);

      if (d.tool === 'trendFibExtension') {
        const p3 = d.points.length >= 3 ? toSvgPoint(d.points[2].timeSec, d.points[2].price) : null;
        if (!p3) {
          return {
            geom: (
              <g key={d.id} opacity={opacity}>
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={unicolorOn ? unicolorHex : color}
                  strokeWidth={1.4}
                  strokeDasharray="4 4"
                />
              </g>
            ),
          };
        }
        const rawS = d.extendLeft ? bounds.left : p3.x;
        const rawE = d.extendRight !== false ? Math.max(rightAxisX, p3.x) : Math.max(p3.x + 90, p2.x);
        const xS = Math.max(bounds.left, Math.min(rawS, rawE));
        const xE = Math.min(rightAxisX, Math.max(rawS, rawE));
        const extItems = levels
          .map((lv) => {
            const pr = computeTrendFibExtPrice(
              d.points[0].price,
              d.points[1].price,
              d.points[2].price,
              lv.ratio,
              isRev,
              isLogScale,
            );
            if (pr === null) return null;
            const ly = toSvgY(pr);
            if (ly === null) return null;
            return { lv, pr, ly, col: unicolorOn ? unicolorHex : lv.color || color };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: isSelectMode ? 'stroke' : 'none', touchAction: 'none' }}>
                {showBg &&
                  xE > xS &&
                  extItems.map((curr, idx) => {
                    if (idx === 0) return null;
                    const prev = extItems[idx - 1];
                    const top = Math.max(bounds.top, Math.min(prev.ly, curr.ly));
                    const bot = Math.min(bottomAxisY, Math.max(prev.ly, curr.ly));
                    if (bot <= top + 0.3) return null;
                    return (
                      <rect
                        key={`mext-b-${curr.lv.id}`}
                        x={xS}
                        y={top}
                        width={xE - xS}
                        height={bot - top}
                        fill={hexToRgba(curr.col, bgOp)}
                        stroke="none"
                      />
                    );
                  })}
                <polyline
                  points={`${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={22}
                />
                <polyline
                  points={`${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`}
                  fill="none"
                  stroke={unicolorOn ? unicolorHex : color}
                  strokeWidth={1.1}
                  strokeDasharray="3 3"
                />
                {extItems.map(({ lv, pr, ly, col }) => {
                  if (ly < bounds.top - 24 || ly > bottomAxisY + 24) return null;
                  const lvlDash = computeStrokeDashArray(lv.lineStyle, lv.lineWidth);
                  const rTxt = showPct ? `${(lv.ratio * 100).toFixed(1)}%` : String(lv.ratio);
                  const pTxt = showPrice ? ` (${pr.toFixed(pricePrecision)})` : '';
                  const txt = showLvls ? `${rTxt}${pTxt}` : pTxt.trim();
                  return (
                    <g key={lv.id}>
                      <line x1={xS} y1={ly} x2={xE} y2={ly} stroke="transparent" strokeWidth={22} />
                      <line x1={xS} y1={ly} x2={xE} y2={ly} stroke={col} strokeWidth={lv.lineWidth || 1} strokeDasharray={lvlDash} />
                      {txt && (
                        <text x={xS + 4} y={ly - 3} fill={col} fontSize={9}>
                          {txt}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, '#2962FF')}
                  {renderHandle(d, 1, p2.x, p2.y, '#2962FF')}
                  {renderHandle(d, 2, p3.x, p3.y, '#2962FF')}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'fibChannel') {
        const p3 = d.points.length >= 3 ? toSvgPoint(d.points[2].timeSec, d.points[2].price) : null;
        if (!p3) {
          return {
            geom: (
              <g key={d.id} opacity={opacity}>
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={unicolorOn ? unicolorHex : color}
                  strokeWidth={1.4}
                  strokeDasharray="4 4"
                />
              </g>
            ),
          };
        }
        const chItems = levels
          .map((lv) => {
            const prices = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], lv.ratio, isRev, isLogScale);
            if (!prices) return null;
            const y0 = toSvgY(prices.pr0);
            const y1 = toSvgY(prices.pr1);
            if (y0 === null || y1 === null) return null;
            const seg = clipLineSegmentToRect(
              p1.x,
              y0,
              p2.x,
              y1,
              Boolean(d.extendLeft),
              Boolean(d.extendRight),
              bounds.left - 8,
              bounds.top - 8,
              rightAxisX + 8,
              bottomAxisY + 8,
            );
            if (!seg) return null;
            return { lv, ...seg, pr1: prices.pr1, col: unicolorOn ? unicolorHex : lv.color || color };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: isSelectMode ? 'stroke' : 'none', touchAction: 'none' }}>
                {showBg &&
                  chItems.map((curr, idx) => {
                    if (idx === 0) return null;
                    const prev = chItems[idx - 1];
                    return (
                      <polygon
                        key={`mch-b-${curr.lv.id}`}
                        points={`${prev.sx},${prev.sy} ${prev.ex},${prev.ey} ${curr.ex},${curr.ey} ${curr.sx},${curr.sy}`}
                        fill={hexToRgba(curr.col, bgOp)}
                        stroke="none"
                      />
                    );
                  })}
                {chItems.map((it) => {
                  const lvlDash = computeStrokeDashArray(it.lv.lineStyle, it.lv.lineWidth);
                  return (
                    <g key={it.lv.id}>
                      <line x1={it.sx} y1={it.sy} x2={it.ex} y2={it.ey} stroke="transparent" strokeWidth={22} />
                      <line x1={it.sx} y1={it.sy} x2={it.ex} y2={it.ey} stroke={it.col} strokeWidth={it.lv.lineWidth || 1} strokeDasharray={lvlDash} />
                    </g>
                  );
                })}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, '#2962FF')}
                  {renderHandle(d, 1, p2.x, p2.y, '#2962FF')}
                  {renderHandle(d, 2, p3.x, p3.y, '#2962FF')}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'gannBox') {
        const xL = Math.min(p1.x, p2.x);
        const xR = Math.max(p1.x, p2.x);
        const yT = Math.min(p1.y, p2.y);
        const yB = Math.max(p1.y, p2.y);
        const lineS = d.extendLeft ? bounds.left : xL;
        const lineE = d.extendRight ? rightAxisX : xR;
        const showDiag = d.showMiddleLine !== false;
        const timeLvls = (
          Array.isArray(d.gannTimeLevels) && d.gannTimeLevels.length > 0
            ? d.gannTimeLevels
            : cloneDefaultGannTimeLevels()
        )
          .filter((lv) => lv.enabled !== false)
          .slice()
          .sort((a, b) => a.ratio - b.ratio);
        const pItems = levels
          .map((lv) => {
            const pr = isRev
              ? computeFibLevelPrice(d.points[0].price, d.points[1].price, lv.ratio, isLogScale)
              : computeFibLevelPrice(d.points[1].price, d.points[0].price, lv.ratio, isLogScale);
            if (pr === null) return null;
            const ly = toSvgY(pr);
            if (ly === null) return null;
            return { lv, pr, ly, col: unicolorOn ? unicolorHex : lv.color || color };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: isSelectMode ? 'all' : 'none', touchAction: 'none' }}>
                <rect x={xL} y={yT} width={Math.max(4, xR - xL)} height={Math.max(4, yB - yT)} fill="rgba(0,0,0,0.001)" />
                {showBg &&
                  pItems.map((curr, idx) => {
                    if (idx === 0) return null;
                    const prev = pItems[idx - 1];
                    const top = Math.max(bounds.top, Math.min(prev.ly, curr.ly));
                    const bot = Math.min(bottomAxisY, Math.max(prev.ly, curr.ly));
                    if (bot <= top + 0.3) return null;
                    return (
                      <rect
                        key={`mgb-pb-${curr.lv.id}`}
                        x={lineS}
                        y={top}
                        width={Math.max(0, lineE - lineS)}
                        height={bot - top}
                        fill={hexToRgba(curr.col, bgOp)}
                        stroke="none"
                      />
                    );
                  })}
                {showDiag && (
                  <>
                    <line x1={xL} y1={yT} x2={xR} y2={yB} stroke={hexToRgba(unicolorOn ? unicolorHex : '#94A3B8', 0.55)} strokeWidth={1} strokeDasharray="3 3" />
                    <line x1={xL} y1={yB} x2={xR} y2={yT} stroke={hexToRgba(unicolorOn ? unicolorHex : '#94A3B8', 0.55)} strokeWidth={1} strokeDasharray="3 3" />
                  </>
                )}
                {pItems.map(({ lv, ly, col }) => (
                  <line
                    key={lv.id}
                    x1={lineS}
                    y1={ly}
                    x2={lineE}
                    y2={ly}
                    stroke={col}
                    strokeWidth={lv.lineWidth || 1}
                    strokeDasharray={computeStrokeDashArray(lv.lineStyle, lv.lineWidth)}
                  />
                ))}
                {timeLvls.map((lv) => {
                  const lx = xL + (xR - xL) * lv.ratio;
                  const tCol = unicolorOn ? unicolorHex : lv.color || color;
                  return (
                    <line
                      key={lv.id}
                      x1={lx}
                      y1={yT}
                      x2={lx}
                      y2={yB}
                      stroke={tCol}
                      strokeWidth={lv.lineWidth || 1}
                      strokeDasharray={computeStrokeDashArray(lv.lineStyle, lv.lineWidth)}
                    />
                  );
                })}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, '#2962FF')}
                  {renderHandle(d, 1, p2.x, p2.y, '#2962FF')}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'fibTimeZone') {
        const rawDx = p2.x - p1.x;
        const dx = Math.abs(rawDx) < 0.5 ? (rawDx < 0 ? -1 : 1) : rawDx;
        const dir = isRev ? -1 : 1;
        const allTz = levels.map((lv) => ({
          lv,
          lx: p1.x + dx * lv.ratio * dir,
          col: unicolorOn ? unicolorHex : lv.color || color,
        }));
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: isSelectMode ? 'stroke' : 'none', touchAction: 'none' }}>
                {showBg &&
                  allTz.map((curr, idx) => {
                    if (idx === 0) return null;
                    const prev = allTz[idx - 1];
                    const left = Math.max(bounds.left, Math.min(prev.lx, curr.lx));
                    const right = Math.min(rightAxisX, Math.max(prev.lx, curr.lx));
                    if (right <= left + 0.4) return null;
                    return (
                      <rect
                        key={`mtz-b-${curr.lv.id}`}
                        x={left}
                        y={bounds.top}
                        width={right - left}
                        height={bounds.height}
                        fill={hexToRgba(curr.col, bgOp)}
                        stroke="none"
                      />
                    );
                  })}
                {allTz.map(({ lv, lx, col }) => {
                  if (lx < bounds.left - 20 || lx > rightAxisX + 20) return null;
                  return (
                    <g key={lv.id}>
                      <line x1={lx} y1={bounds.top} x2={lx} y2={bottomAxisY} stroke="transparent" strokeWidth={22} />
                      <line
                        x1={lx}
                        y1={bounds.top}
                        x2={lx}
                        y2={bottomAxisY}
                        stroke={col}
                        strokeWidth={lv.lineWidth || 1}
                        strokeDasharray={computeStrokeDashArray(lv.lineStyle, lv.lineWidth)}
                      />
                      {showLvls && (
                        <text x={lx + 3} y={bottomAxisY - 6} fill={col} fontSize={9}>
                          {lv.ratio}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, '#2962FF')}
                  {renderHandle(d, 1, p2.x, p2.y, '#2962FF')}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'gannFan') {
        const dx = p2.x - p1.x;
        const dy = (p2.y - p1.y) * (isRev ? -1 : 1);
        const rays = levels
          .map((lv) => {
            if (lv.ratio <= 0) return null;
            const seg = clipRayToRect(
              p1.x,
              p1.y,
              dx,
              dy * lv.ratio,
              bounds.left - 4,
              bounds.top - 4,
              rightAxisX + 4,
              bottomAxisY + 4,
            );
            if (!seg) return null;
            return { lv, ...seg, col: unicolorOn ? unicolorHex : lv.color || color };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: isSelectMode ? 'stroke' : 'none', touchAction: 'none' }}>
                {showBg &&
                  rays.map((curr, idx) => {
                    if (idx === 0) return null;
                    const prev = rays[idx - 1];
                    return (
                      <polygon
                        key={`mgf-s-${curr.lv.id}`}
                        points={`${prev.sx},${prev.sy} ${prev.ex},${prev.ey} ${curr.ex},${curr.ey} ${curr.sx},${curr.sy}`}
                        fill={hexToRgba(curr.col, bgOp)}
                        stroke="none"
                      />
                    );
                  })}
                {rays.map(({ lv, sx, sy, ex, ey, col }) => {
                  const lx = sx + (ex - sx) * 0.72;
                  const ly = sy + (ey - sy) * 0.72;
                  return (
                    <g key={lv.id}>
                      <line x1={sx} y1={sy} x2={ex} y2={ey} stroke="transparent" strokeWidth={22} />
                      <line
                        x1={sx}
                        y1={sy}
                        x2={ex}
                        y2={ey}
                        stroke={col}
                        strokeWidth={lv.lineWidth || 1}
                        strokeDasharray={computeStrokeDashArray(lv.lineStyle, lv.lineWidth)}
                      />
                      {showLvls && (
                        <text
                          x={Math.max(bounds.left + 16, Math.min(rightAxisX - 20, lx))}
                          y={Math.max(bounds.top + 12, Math.min(bottomAxisY - 6, ly - 3))}
                          fill={col}
                          fontSize={8.5}
                          textAnchor="middle"
                        >
                          {formatGannFanRatioLabel(lv.ratio)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, '#2962FF')}
                  {renderHandle(d, 1, p2.x, p2.y, '#2962FF')}
                </>
              )}
            </g>
          ),
        };
      }
    }

    // 10c. PATTERNS, ELLIOTT WAVES & CYCLES (XABCD, Head & Shoulders, ABCD, Triangle, Elliott 1-5/ABC, Cyclic Lines)
    if (isPatternWaveCycleTool(d.tool)) {
      const toolDefaults = getDefaultDrawingStyleForTool(d.tool);
      const showBg = d.showFill ?? toolDefaults.showFill ?? false;
      const fCol = d.fillColor || toolDefaults.fillColor || color;
      const fOp = typeof d.fillOpacity === 'number' ? d.fillOpacity : toolDefaults.fillOpacity;
      const showLbl = d.showStats ?? toolDefaults.showStats ?? true;
      const patternPointerEvents = isSelectMode ? (isSelected && !d.locked ? 'all' : 'stroke') : 'none';

      if (d.tool === 'cyclicLines') {
        const rawStep = Math.abs(p2.x - p1.x);
        const stepPx = rawStep < 6 ? 6 : rawStep;
        const anchorX = Math.min(p1.x, p2.x);
        const kStart = Math.ceil((bounds.left - anchorX) / stepPx);
        const kEnd = Math.floor((rightAxisX - anchorX) / stepPx);
        const count = kEnd - kStart + 1;
        const stride = count > 140 ? Math.ceil(count / 140) : 1;
        const xs: Array<{ k: number; x: number }> = [];
        for (let k = kStart; k <= kEnd; k += stride) {
          const lx = anchorX + k * stepPx;
          if (lx >= bounds.left - 2 && lx <= rightAxisX + 2) xs.push({ k, x: lx });
        }
        const mBands: Array<{ k: number; left: number; width: number }> = [];
        if (showBg) {
          const bandStep = stepPx * stride;
          for (let k = kStart - stride; k <= kEnd; k += stride) {
            const pIdx = Math.round(k / stride);
            if (((pIdx % 2) + 2) % 2 !== 0) continue;
            const left = Math.max(bounds.left, anchorX + k * stepPx);
            const right = Math.min(rightAxisX, anchorX + k * stepPx + bandStep);
            if (right > left + 0.5) mBands.push({ k, left, width: right - left });
          }
        }
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: isSelectMode ? 'stroke' : 'none', touchAction: 'none' }}>
                {mBands.map((b) => (
                  <rect key={`mcyc-b-${b.k}`} x={b.left} y={bounds.top} width={b.width} height={bounds.height} fill={hexToRgba(fCol, fOp)} stroke="none" />
                ))}
                {xs.map(({ k, x }) => (
                  <g key={`mcyc-${k}`}>
                    <line x1={x} y1={bounds.top} x2={x} y2={bottomAxisY} stroke="transparent" strokeWidth={22} />
                    <line x1={x} y1={bounds.top} x2={x} y2={bottomAxisY} stroke={color} strokeWidth={k === 0 || k === 1 ? strokeWidth : Math.max(1, strokeWidth - 0.5)} strokeDasharray={dashArray} />
                  </g>
                ))}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      const mCoords: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < d.points.length; i += 1) {
        const c = toSvgPoint(d.points[i].timeSec, d.points[i].price);
        if (!c) return null;
        mCoords.push(c);
      }
      if (mCoords.length < 2) return null;
      const polyPts = mCoords.map((c) => `${c.x},${c.y}`).join(' ');
      const deg: ElliottWaveDegree = d.elliottDegree || 'primary';

      let hsNeck: { sx: number; sy: number; ex: number; ey: number } | null = null;
      if (d.tool === 'headAndShoulders' && d.showMiddleLine !== false && mCoords.length >= 5) {
        const nL = mCoords[2];
        const nR = mCoords[4];
        const dxN = nR.x - nL.x;
        if (Math.abs(dxN) > 0.5) {
          const sl = (nR.y - nL.y) / dxN;
          const sx0 = Math.min(mCoords[0].x, nL.x, mCoords[mCoords.length - 1].x) - 10;
          const ex0 = Math.max(mCoords[0].x, nR.x, mCoords[mCoords.length - 1].x) + 10;
          hsNeck = clipLineSegmentToRect(
            sx0,
            nL.y + sl * (sx0 - nL.x),
            ex0,
            nL.y + sl * (ex0 - nL.x),
            Boolean(d.extendLeft),
            Boolean(d.extendRight),
            bounds.left - 4,
            bounds.top - 4,
            rightAxisX + 4,
            bottomAxisY + 4,
          );
        }
      }

      const vertexLabels: string[] =
        d.tool === 'xabcdPattern'
          ? ['X', 'A', 'B', 'C', 'D']
          : d.tool === 'abcdPattern' || d.tool === 'trianglePattern'
            ? ['A', 'B', 'C', 'D']
            : d.tool === 'headAndShoulders'
              ? ['', 'LS', '', 'Head', '', 'RS', '']
              : mCoords.map((_, idx) =>
                  formatElliottWaveLabel(d.tool as 'elliottImpulse' | 'elliottCorrection', idx, deg),
                );

      const abXa =
        d.tool === 'xabcdPattern' && d.points.length >= 3
          ? computeHarmonicLegRatio(d.points[0].price, d.points[1].price, d.points[1].price, d.points[2].price, isLogScale)
          : null;
      const bcAbX =
        d.tool === 'xabcdPattern' && d.points.length >= 4
          ? computeHarmonicLegRatio(d.points[1].price, d.points[2].price, d.points[2].price, d.points[3].price, isLogScale)
          : null;
      const cdBcX =
        d.tool === 'xabcdPattern' && d.points.length >= 5
          ? computeHarmonicLegRatio(d.points[2].price, d.points[3].price, d.points[3].price, d.points[4].price, isLogScale)
          : null;
      const adXa =
        d.tool === 'xabcdPattern' && d.points.length >= 5
          ? computeHarmonicLegRatio(d.points[0].price, d.points[1].price, d.points[1].price, d.points[4].price, isLogScale)
          : null;
      const bcAb =
        d.tool === 'abcdPattern' && d.points.length >= 3
          ? computeHarmonicLegRatio(d.points[0].price, d.points[1].price, d.points[1].price, d.points[2].price, isLogScale)
          : null;
      const cdBcA =
        d.tool === 'abcdPattern' && d.points.length >= 4
          ? computeHarmonicLegRatio(d.points[1].price, d.points[2].price, d.points[2].price, d.points[3].price, isLogScale)
          : null;
      const cdAbA =
        d.tool === 'abcdPattern' && d.points.length >= 4
          ? computeHarmonicLegRatio(d.points[0].price, d.points[1].price, d.points[2].price, d.points[3].price, isLogScale)
          : null;

      const vertexOffsetY = (idx: number) => {
        const curr = mCoords[idx];
        const prev = idx > 0 ? mCoords[idx - 1] : null;
        const next = idx + 1 < mCoords.length ? mCoords[idx + 1] : null;
        if (prev && next) return curr.y <= (prev.y + next.y) * 0.5 ? -8 : 13;
        if (prev) return curr.y <= prev.y ? -8 : 13;
        if (next) return curr.y <= next.y ? -8 : 13;
        return -8;
      };

      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: patternPointerEvents, touchAction: 'none' }}>
              {showBg && (d.tool === 'xabcdPattern' || d.tool === 'headAndShoulders' || d.tool === 'abcdPattern' || d.tool === 'trianglePattern') && (
                <>
                  {mCoords.length >= 3 && (
                    <polygon points={`${mCoords[0].x},${mCoords[0].y} ${mCoords[1].x},${mCoords[1].y} ${mCoords[2].x},${mCoords[2].y}`} fill={hexToRgba(fCol, fOp)} stroke="none" />
                  )}
                  {(d.tool === 'abcdPattern' || d.tool === 'trianglePattern') && mCoords.length >= 4 && (
                    <polygon points={`${mCoords[1].x},${mCoords[1].y} ${mCoords[2].x},${mCoords[2].y} ${mCoords[3].x},${mCoords[3].y}`} fill={hexToRgba(fCol, fOp)} stroke="none" />
                  )}
                  {d.tool === 'xabcdPattern' && mCoords.length >= 5 && (
                    <polygon points={`${mCoords[2].x},${mCoords[2].y} ${mCoords[3].x},${mCoords[3].y} ${mCoords[4].x},${mCoords[4].y}`} fill={hexToRgba(fCol, fOp)} stroke="none" />
                  )}
                  {d.tool === 'headAndShoulders' && mCoords.length >= 5 && (
                    <polygon points={`${mCoords[2].x},${mCoords[2].y} ${mCoords[3].x},${mCoords[3].y} ${mCoords[4].x},${mCoords[4].y}`} fill={hexToRgba(fCol, Math.min(0.6, fOp * 1.2))} stroke="none" />
                  )}
                  {d.tool === 'headAndShoulders' && mCoords.length >= 7 && (
                    <polygon points={`${mCoords[4].x},${mCoords[4].y} ${mCoords[5].x},${mCoords[5].y} ${mCoords[6].x},${mCoords[6].y}`} fill={hexToRgba(fCol, fOp)} stroke="none" />
                  )}
                </>
              )}
              {(d.tool === 'xabcdPattern' || d.tool === 'abcdPattern') && mCoords.length >= 3 && (
                <line x1={mCoords[0].x} y1={mCoords[0].y} x2={mCoords[2].x} y2={mCoords[2].y} stroke={hexToRgba(color, 0.72)} strokeWidth={1.1} strokeDasharray="4 3" />
              )}
              {(d.tool === 'xabcdPattern' || d.tool === 'abcdPattern') && mCoords.length >= 4 && (
                <line x1={mCoords[1].x} y1={mCoords[1].y} x2={mCoords[3].x} y2={mCoords[3].y} stroke={hexToRgba(color, 0.72)} strokeWidth={1.1} strokeDasharray="4 3" />
              )}
              {d.tool === 'xabcdPattern' && mCoords.length >= 5 && (
                <>
                  <line x1={mCoords[2].x} y1={mCoords[2].y} x2={mCoords[4].x} y2={mCoords[4].y} stroke={hexToRgba(color, 0.72)} strokeWidth={1.1} strokeDasharray="4 3" />
                  <line x1={mCoords[0].x} y1={mCoords[0].y} x2={mCoords[4].x} y2={mCoords[4].y} stroke={hexToRgba(color, 0.78)} strokeWidth={1.15} strokeDasharray="4 3" />
                </>
              )}
              {d.tool === 'trianglePattern' && mCoords.length >= 3 && (
                <>
                  <line x1={mCoords[0].x} y1={mCoords[0].y} x2={mCoords[2].x} y2={mCoords[2].y} stroke="transparent" strokeWidth={22} />
                  <line x1={mCoords[0].x} y1={mCoords[0].y} x2={mCoords[2].x} y2={mCoords[2].y} stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} />
                </>
              )}
              {d.tool === 'trianglePattern' && mCoords.length >= 4 && (
                <>
                  <line x1={mCoords[1].x} y1={mCoords[1].y} x2={mCoords[3].x} y2={mCoords[3].y} stroke="transparent" strokeWidth={22} />
                  <line x1={mCoords[1].x} y1={mCoords[1].y} x2={mCoords[3].x} y2={mCoords[3].y} stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} />
                </>
              )}
              {hsNeck && (
                <>
                  <line x1={hsNeck.sx} y1={hsNeck.sy} x2={hsNeck.ex} y2={hsNeck.ey} stroke="transparent" strokeWidth={22} />
                  <line x1={hsNeck.sx} y1={hsNeck.sy} x2={hsNeck.ex} y2={hsNeck.ey} stroke={color} strokeWidth={Math.max(1.5, strokeWidth)} strokeDasharray="5 3" />
                </>
              )}
              <polyline points={polyPts} fill="none" stroke="transparent" strokeWidth={24} />
              {!(
                (d.tool === 'elliottImpulse' || d.tool === 'elliottCorrection') &&
                d.showMiddleLine === false
              ) && (
                <polyline
                  points={polyPts}
                  fill="none"
                  stroke={color}
                  strokeWidth={isSelected ? strokeWidth + 0.8 : strokeWidth}
                  strokeDasharray={d.tool === 'trianglePattern' ? '4 3' : dashArray}
                  strokeLinejoin="round"
                />
              )}
              {showLbl &&
                mCoords.map((c, idx) => {
                  const lbl = vertexLabels[idx];
                  if (!lbl || c.x < bounds.left - 16 || c.x > rightAxisX + 16 || c.y < bounds.top - 16 || c.y > bottomAxisY + 16) {
                    return null;
                  }
                  return (
                    <text key={`mlbl-${idx}`} x={c.x} y={c.y + vertexOffsetY(idx)} textAnchor="middle" fill={d.textColor || '#FFFFFF'} fontSize={9.5} fontWeight={700}>
                      {lbl}
                    </text>
                  );
                })}
              {showLbl && abXa !== null && mCoords.length >= 3 && (
                <text x={(mCoords[0].x + mCoords[2].x) * 0.5} y={(mCoords[0].y + mCoords[2].y) * 0.5} textAnchor="middle" fill="#E2E8F0" fontSize={8.5} fontWeight={600}>
                  {abXa.toFixed(3)}
                </text>
              )}
              {showLbl && bcAbX !== null && mCoords.length >= 4 && (
                <text x={(mCoords[1].x + mCoords[3].x) * 0.5} y={(mCoords[1].y + mCoords[3].y) * 0.5} textAnchor="middle" fill="#E2E8F0" fontSize={8.5} fontWeight={600}>
                  {bcAbX.toFixed(3)}
                </text>
              )}
              {showLbl && cdBcX !== null && mCoords.length >= 5 && (
                <text x={(mCoords[2].x + mCoords[4].x) * 0.5} y={(mCoords[2].y + mCoords[4].y) * 0.5} textAnchor="middle" fill="#E2E8F0" fontSize={8.5} fontWeight={600}>
                  {cdBcX.toFixed(3)}
                </text>
              )}
              {showLbl && adXa !== null && mCoords.length >= 5 && (
                <text x={(mCoords[0].x + mCoords[4].x) * 0.5} y={(mCoords[0].y + mCoords[4].y) * 0.5} textAnchor="middle" fill="#E2E8F0" fontSize={8.5} fontWeight={600}>
                  {adXa.toFixed(3)}
                </text>
              )}
              {showLbl && bcAb !== null && mCoords.length >= 3 && (
                <text x={(mCoords[0].x + mCoords[2].x) * 0.5} y={(mCoords[0].y + mCoords[2].y) * 0.5} textAnchor="middle" fill="#E2E8F0" fontSize={8.5} fontWeight={600}>
                  {bcAb.toFixed(3)}
                </text>
              )}
              {showLbl && cdBcA !== null && mCoords.length >= 4 && (
                <text x={(mCoords[1].x + mCoords[3].x) * 0.5} y={(mCoords[1].y + mCoords[3].y) * 0.5} textAnchor="middle" fill="#E2E8F0" fontSize={8.5} fontWeight={600}>
                  {cdAbA !== null ? `${cdBcA.toFixed(3)} (${cdAbA.toFixed(2)}×AB)` : cdBcA.toFixed(3)}
                </text>
              )}
            </g>
            {isSelected && mCoords.map((c, idx) => renderHandle(d, idx, c.x, c.y, color))}
          </g>
        ),
      };
    }

    // 10d. ARROWS & GEOMETRIC SHAPES (Arrow, Arrow Marker, Circle, Rotated Rect, Ellipse, Triangle, Arc, Curve, Double Curve)
    if (isShapeArrowBrushTool(d.tool)) {
      const toolDef = getDefaultDrawingStyleForTool(d.tool);
      const showBg = d.showFill ?? toolDef.showFill ?? true;
      const fillRgba = showBg ? hexToRgba(d.fillColor || toolDef.fillColor || color, d.fillOpacity ?? toolDef.fillOpacity) : 'none';
      const shpPtr = isSelectMode ? (isSelected && !d.locked ? 'all' : 'stroke') : 'none';
      const buildArrowHead = (tx: number, ty: number, fx: number, fy: number, hl: number, hw: number) => {
        const dx = tx - fx;
        const dy = ty - fy;
        const len = Math.hypot(dx, dy);
        if (len < 1e-3) return null;
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy;
        const ny = ux;
        const bx = tx - ux * hl;
        const by = ty - uy * hl;
        return `${tx},${ty} ${bx + nx * hw},${by + ny * hw} ${bx - nx * hw},${by - ny * hw}`;
      };

      if (d.tool === 'arrow') {
        const seg = clipLineSegmentToRect(p1.x, p1.y, p2.x, p2.y, Boolean(d.extendLeft), Boolean(d.extendRight), bounds.left - 8, bounds.top - 8, rightAxisX + 8, bottomAxisY + 8);
        if (!seg) return null;
        const endH = d.arrowEnd !== false ? buildArrowHead(p2.x, p2.y, p1.x, p1.y, 12, 5.5) : null;
        const startH = d.arrowStart ? buildArrowHead(p1.x, p1.y, p2.x, p2.y, 12, 5.5) : null;
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: bodyPointerStyle, touchAction: 'none' }}>
                <line x1={seg.sx} y1={seg.sy} x2={seg.ex} y2={seg.ey} stroke="transparent" strokeWidth={28} />
                <line x1={seg.sx} y1={seg.sy} x2={seg.ex} y2={seg.ey} stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} strokeLinecap="round" />
                {endH && <polygon points={endH} fill={color} />}
                {startH && <polygon points={startH} fill={color} />}
                {d.text && d.showText !== false && (
                  <text x={(p1.x + p2.x) * 0.5} y={(p1.y + p2.y) * 0.5 - 6} textAnchor="middle" fill={d.textColor || color} fontSize={d.fontSize ?? 11} fontWeight={700}>
                    {d.text}
                  </text>
                )}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'arrowMarker') {
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy);
        if (len < 1) return null;
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy;
        const ny = ux;
        const hl = Math.min(len * 0.45, 18);
        const hhw = 9;
        const shw = 3.5;
        const thw = 1.5;
        const neckX = p2.x - ux * hl;
        const neckY = p2.y - uy * hl;
        const poly = `${p1.x + nx * thw},${p1.y + ny * thw} ${neckX + nx * shw},${neckY + ny * shw} ${neckX + nx * hhw},${neckY + ny * hhw} ${p2.x},${p2.y} ${neckX - nx * hhw},${neckY - ny * hhw} ${neckX - nx * shw},${neckY - ny * shw} ${p1.x - nx * thw},${p1.y - ny * thw}`;
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none' }}>
                <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="transparent" strokeWidth={28} />
                <polygon points={poly} fill={color} stroke={isSelected ? '#FFFFFF' : color} strokeWidth={0.9} />
                {d.text && d.showText !== false && (
                  <text x={(p1.x + p2.x) * 0.5} y={(p1.y + p2.y) * 0.5 - 8} textAnchor="middle" fill={d.textColor || color} fontSize={d.fontSize ?? 11} fontWeight={700}>
                    {d.text}
                  </text>
                )}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'circle') {
        const r = Math.max(2, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: shpPtr, touchAction: 'none' }}>
                <circle cx={p1.x} cy={p1.y} r={r} fill="none" stroke="transparent" strokeWidth={24} />
                <circle cx={p1.x} cy={p1.y} r={r} fill={fillRgba} stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} />
                {d.text && d.showText !== false && (
                  <text x={p1.x} y={p1.y + 4} textAnchor="middle" fill={d.textColor || color} fontSize={d.fontSize ?? 11} fontWeight={700}>
                    {d.text}
                  </text>
                )}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      const p3 = d.points.length >= 3 ? toSvgPoint(d.points[2].timeSec, d.points[2].price) : null;
      const p4 = d.points.length >= 4 ? toSvgPoint(d.points[3].timeSec, d.points[3].price) : null;

      if (d.tool === 'rotatedRectangle') {
        if (!p3) {
          return { geom: <g key={d.id}><line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={color} strokeWidth={strokeWidth} strokeDasharray="4 4" /></g> };
        }
        const abX = p2.x - p1.x;
        const abY = p2.y - p1.y;
        const abLen = Math.hypot(abX, abY);
        let vx = p3.x - p1.x;
        let vy = p3.y - p1.y;
        if (abLen > 1e-3) {
          const nx = -abY / abLen;
          const ny = abX / abLen;
          const dist = vx * nx + vy * ny;
          vx = nx * dist;
          vy = ny * dist;
        }
        const poly = `${p1.x},${p1.y} ${p2.x},${p2.y} ${p2.x + vx},${p2.y + vy} ${p1.x + vx},${p1.y + vy}`;
        const rcx = (p1.x + p2.x + p2.x + vx + p1.x + vx) * 0.25;
        const rcy = (p1.y + p2.y + p2.y + vy + p1.y + vy) * 0.25;
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: shpPtr, touchAction: 'none' }}>
                <polygon points={poly} fill="none" stroke="transparent" strokeWidth={24} />
                <polygon points={poly} fill={fillRgba} stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} />
                {d.text && d.showText !== false && (
                  <text x={rcx} y={rcy + 4} textAnchor="middle" fill={d.textColor || color} fontSize={d.fontSize ?? 11} fontWeight={700}>
                    {d.text}
                  </text>
                )}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                  {renderHandle(d, 2, p3.x, p3.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'ellipse') {
        const cx = (p1.x + p2.x) * 0.5;
        const cy = (p1.y + p2.y) * 0.5;
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const rx = Math.max(2, Math.hypot(dx, dy) * 0.5);
        const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
        let ry = Math.max(2, rx * 0.45);
        if (p3) {
          const axisLen = Math.hypot(dx, dy);
          ry = axisLen > 1e-3 ? Math.max(2, Math.abs((p3.x - cx) * (-dy / axisLen) + (p3.y - cy) * (dx / axisLen))) : Math.max(2, Math.hypot(p3.x - cx, p3.y - cy));
        }
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: shpPtr, touchAction: 'none' }}>
                <ellipse cx={cx} cy={cy} rx={rx} ry={ry} transform={`rotate(${ang} ${cx} ${cy})`} fill="none" stroke="transparent" strokeWidth={24} />
                <ellipse cx={cx} cy={cy} rx={rx} ry={ry} transform={`rotate(${ang} ${cx} ${cy})`} fill={fillRgba} stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} />
                {d.text && d.showText !== false && (
                  <text x={cx} y={cy + 4} textAnchor="middle" fill={d.textColor || color} fontSize={d.fontSize ?? 11} fontWeight={700}>
                    {d.text}
                  </text>
                )}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                  {p3 && renderHandle(d, 2, p3.x, p3.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'triangle') {
        if (!p3) {
          return { geom: <g key={d.id}><line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={color} strokeWidth={strokeWidth} strokeDasharray="4 4" /></g> };
        }
        const poly = `${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`;
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: shpPtr, touchAction: 'none' }}>
                <polygon points={poly} fill="none" stroke="transparent" strokeWidth={24} />
                <polygon points={poly} fill={fillRgba} stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} strokeLinejoin="round" />
                {d.text && d.showText !== false && (
                  <text x={(p1.x + p2.x + p3.x) / 3} y={(p1.y + p2.y + p3.y) / 3 + 4} textAnchor="middle" fill={d.textColor || color} fontSize={d.fontSize ?? 11} fontWeight={700}>
                    {d.text}
                  </text>
                )}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                  {renderHandle(d, 2, p3.x, p3.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'arc' || d.tool === 'curve') {
        const apex = p3 ?? { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 - 24 };
        const qx = 2 * apex.x - 0.5 * (p1.x + p2.x);
        const qy = 2 * apex.y - 0.5 * (p1.y + p2.y);
        const pathD = `M ${p1.x} ${p1.y} Q ${qx} ${qy} ${p2.x} ${p2.y}`;
        const endH = d.arrowEnd ? buildArrowHead(p2.x, p2.y, qx, qy, 11, 5) : null;
        const startH = d.arrowStart ? buildArrowHead(p1.x, p1.y, qx, qy, 11, 5) : null;
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: shpPtr, touchAction: 'none' }}>
                {showBg && <path d={`${pathD} Z`} fill={fillRgba} stroke="none" />}
                <path d={pathD} fill="none" stroke="transparent" strokeWidth={28} />
                <path d={pathD} fill="none" stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} strokeLinecap="round" />
                {endH && <polygon points={endH} fill={color} />}
                {startH && <polygon points={startH} fill={color} />}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                  {p3 && renderHandle(d, 2, p3.x, p3.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'doubleCurve') {
        const c1 = p3 ?? { x: p1.x + (p2.x - p1.x) * 0.33, y: p1.y - 24 };
        const c2 = p4 ?? { x: p1.x + (p2.x - p1.x) * 0.67, y: p2.y + 24 };
        const cubicD = `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${p2.x} ${p2.y}`;
        const endH = d.arrowEnd ? buildArrowHead(p2.x, p2.y, c2.x, c2.y, 11, 5) : null;
        const startH = d.arrowStart ? buildArrowHead(p1.x, p1.y, c1.x, c1.y, 11, 5) : null;
        return {
          geom: (
            <g key={d.id} opacity={opacity}>
              {isSelected && p3 && p4 && (
                <>
                  <line x1={p1.x} y1={p1.y} x2={c1.x} y2={c1.y} stroke={hexToRgba(color, 0.45)} strokeWidth={1} strokeDasharray="3 3" style={{ pointerEvents: 'none' }} />
                  <line x1={p2.x} y1={p2.y} x2={c2.x} y2={c2.y} stroke={hexToRgba(color, 0.45)} strokeWidth={1} strokeDasharray="3 3" style={{ pointerEvents: 'none' }} />
                </>
              )}
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: bodyPointerStyle, touchAction: 'none' }}>
                <path d={cubicD} fill="none" stroke="transparent" strokeWidth={28} />
                <path d={cubicD} fill="none" stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} strokeLinecap="round" />
                {endH && <polygon points={endH} fill={color} />}
                {startH && <polygon points={startH} fill={color} />}
              </g>
              {isSelected && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                  {p3 && renderHandle(d, 2, p3.x, p3.y, color)}
                  {p4 && renderHandle(d, 3, p4.x, p4.y, color)}
                </>
              )}
            </g>
          ),
        };
      }
    }

    // 10b. LINES & CHANNELS + PREDICTION & MEASUREMENT SUITE (8 multi-point tools)
    if (isLinesChannelsTool(d.tool) || isPredictionMeasurementTool(d.tool)) {
      const isLog = controller.getPriceScaleState?.().scaleMode === 'logarithmic';

      if (d.tool === 'extendedLine' || d.tool === 'infoLine' || d.tool === 'trendAngle') {
        const extL = d.tool === 'extendedLine' ? d.extendLeft !== false : Boolean(d.extendLeft);
        const extR = d.tool === 'extendedLine' ? d.extendRight !== false : Boolean(d.extendRight);
        const seg = clipLineSegmentToRect(
          p1.x,
          p1.y,
          p2.x,
          p2.y,
          extL,
          extR,
          bounds.left - 8,
          bounds.top - 8,
          rightAxisX + 8,
          bottomAxisY + 8,
        );
        if (!seg) return null;

        const diff = d.points[1].price - d.points[0].price;
        const pct = Math.abs(d.points[0].price) > 1e-9 ? (diff / d.points[0].price) * 100 : 0;
        const rad = Math.atan2(-(p2.y - p1.y), p2.x - p1.x);
        const deg = (rad * 180) / Math.PI;
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const arcR = Math.max(18, Math.min(36, dist * 0.36));
        let arcD = '';
        if (d.tool === 'trendAngle' && dist >= 8) {
          const pts: string[] = [];
          for (let i = 0; i <= 14; i += 1) {
            const a = (rad * i) / 14;
            pts.push(`${(p1.x + Math.cos(a) * arcR).toFixed(1)} ${(p1.y - Math.sin(a) * arcR).toFixed(1)}`);
          }
          arcD = `M ${pts[0]} L ${pts.slice(1).join(' L ')}`;
        }
        const infoTxt =
          d.tool === 'trendAngle'
            ? `${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`
            : `${diff >= 0 ? '+' : ''}${diff.toFixed(pricePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${formatDurationSpan(d.points[1].timeSec - d.points[0].timeSec)}`;
        const badgeW = Math.max(54, infoTxt.length * 6.2 + 14);
        const bx = Math.max(bounds.left + 4, Math.min(rightAxisX - badgeW - 4, (p1.x + p2.x) * 0.5 - badgeW * 0.5));
        const by = Math.max(bounds.top + 4, Math.min(bottomAxisY - 24, Math.min(p1.y, p2.y) - 24));

        return {
          geom: (
            <g key={d.id} opacity={opacity} data-testid={`mobile-${d.tool}-${d.id}`}>
              {d.tool === 'trendAngle' && (
                <>
                  <line x1={p1.x} y1={p1.y} x2={p1.x + Math.max(38, Math.min(80, dist * 0.6))} y2={p1.y} stroke={hexToRgba(color, 0.7)} strokeWidth={1.1} strokeDasharray="3 3" style={{ pointerEvents: 'none' }} />
                  {arcD && <path d={arcD} fill="none" stroke={color} strokeWidth={1.3} style={{ pointerEvents: 'none' }} />}
                </>
              )}
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}>
                <line x1={seg.sx} y1={seg.sy} x2={seg.ex} y2={seg.ey} stroke="transparent" strokeWidth={32} />
                <line x1={seg.sx} y1={seg.sy} x2={seg.ex} y2={seg.ey} stroke={color} strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth} strokeDasharray={dashArray} />
              </g>
              {(d.tool === 'infoLine' || d.tool === 'trendAngle') && d.showStats !== false && (
                <g style={{ pointerEvents: 'none' }}>
                  <rect x={bx} y={by} width={badgeW} height={20} rx={4} fill="rgba(15, 23, 42, 0.9)" stroke={color} strokeWidth={1} />
                  <text x={bx + badgeW * 0.5} y={by + 13.5} fill="#F8FAFC" fontSize={10} fontWeight={700} textAnchor="middle">
                    {infoTxt}
                  </text>
                </g>
              )}
              {isSelected && !d.locked && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'parallelChannel') {
        const pt2 = d.points[2];
        const p3 = pt2 ? toSvgPoint(pt2.timeSec, pt2.price) : null;
        if (!pt2 || !p3) {
          return {
            geom: (
              <g key={d.id} opacity={opacity}>
                <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={color} strokeWidth={strokeWidth} strokeDasharray="4 4" />
              </g>
            ),
          };
        }
        const baseP = computeFibChannelPrices(d.points[0], d.points[1], pt2, 0, false, isLog);
        const midP = computeFibChannelPrices(d.points[0], d.points[1], pt2, 0.5, false, isLog);
        const oppP = computeFibChannelPrices(d.points[0], d.points[1], pt2, 1, false, isLog);
        if (!baseP || !oppP) return null;
        const by0 = toSvgY(baseP.pr0);
        const by1 = toSvgY(baseP.pr1);
        const oy0 = toSvgY(oppP.pr0);
        const oy1 = toSvgY(oppP.pr1);
        if (by0 === null || by1 === null || oy0 === null || oy1 === null) return null;
        const extL = Boolean(d.extendLeft);
        const extR = Boolean(d.extendRight);
        const baseC = clipLineSegmentToRect(p1.x, by0, p2.x, by1, extL, extR, bounds.left - 8, bounds.top - 8, rightAxisX + 8, bottomAxisY + 8);
        const oppC = clipLineSegmentToRect(p1.x, oy0, p2.x, oy1, extL, extR, bounds.left - 8, bounds.top - 8, rightAxisX + 8, bottomAxisY + 8);
        if (!baseC || !oppC) return null;
        let midC: { sx: number; sy: number; ex: number; ey: number } | null = null;
        if (d.showMiddleLine !== false && midP) {
          const my0 = toSvgY(midP.pr0);
          const my1 = toSvgY(midP.pr1);
          if (my0 !== null && my1 !== null) {
            midC = clipLineSegmentToRect(p1.x, my0, p2.x, my1, extL, extR, bounds.left - 8, bounds.top - 8, rightAxisX + 8, bottomAxisY + 8);
          }
        }
        const poly = `${baseC.sx},${baseC.sy} ${baseC.ex},${baseC.ey} ${oppC.ex},${oppC.ey} ${oppC.sx},${oppC.sy}`;
        return {
          geom: (
            <g key={d.id} opacity={opacity} data-testid={`mobile-parallel-channel-${d.id}`}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
                <polygon points={poly} fill={d.showFill === false ? 'rgba(0,0,0,0.001)' : hexToRgba(d.fillColor || color, d.fillOpacity ?? 0.14)} stroke="none" />
                <line x1={baseC.sx} y1={baseC.sy} x2={baseC.ex} y2={baseC.ey} stroke={color} strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth} strokeDasharray={dashArray} />
                <line x1={oppC.sx} y1={oppC.sy} x2={oppC.ex} y2={oppC.ey} stroke={color} strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth} strokeDasharray={dashArray} />
                {midC && <line x1={midC.sx} y1={midC.sy} x2={midC.ex} y2={midC.ey} stroke={color} strokeWidth={Math.max(1, strokeWidth * 0.75)} strokeDasharray="4 4" />}
              </g>
              {isSelected && !d.locked && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                  {renderHandle(d, 2, p3.x, p3.y, color)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'dateAndPriceRange' || d.tool === 'forecast') {
        const rx = Math.min(p1.x, p2.x);
        const ry = Math.min(p1.y, p2.y);
        const rw = Math.max(4, Math.abs(p2.x - p1.x));
        const rh = Math.max(4, Math.abs(p2.y - p1.y));
        const outcome = d.tool === 'forecast' ? evaluateForecastOutcome(candles, d.points[0], d.points[1]) : null;
        const effCol = outcome
          ? outcome.status === 'success'
            ? '#089981'
            : outcome.status === 'failure'
              ? '#F23645'
              : color
          : color;
        const diff = d.points[1].price - d.points[0].price;
        const pct = Math.abs(d.points[0].price) > 1e-9 ? (diff / d.points[0].price) * 100 : 0;
        const label = outcome
          ? `${outcome.status.toUpperCase()} ${diff >= 0 ? '+' : ''}${pct.toFixed(2)}%`
          : `${diff >= 0 ? '+' : ''}${diff.toFixed(pricePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${formatDurationSpan(d.points[1].timeSec - d.points[0].timeSec)}`;
        const bw = Math.max(92, label.length * 6.1 + 14);
        const bx = Math.max(bounds.left + 4, Math.min(rightAxisX - bw - 4, rx + rw * 0.5 - bw * 0.5));
        const by = Math.max(bounds.top + 4, ry - 24);
        return {
          geom: (
            <g key={d.id} opacity={opacity} data-testid={`mobile-${d.tool}-${d.id}`}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
                <rect x={rx} y={ry} width={rw} height={rh} fill={d.showFill === false ? 'rgba(0,0,0,0.001)' : hexToRgba(effCol, d.fillOpacity ?? 0.16)} stroke={effCol} strokeWidth={strokeWidth} strokeDasharray={dashArray} />
                {d.tool === 'forecast' ? (
                  <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={effCol} strokeWidth={strokeWidth} />
                ) : (
                  <>
                    <line x1={rx} y1={ry + rh * 0.5} x2={rx + rw} y2={ry + rh * 0.5} stroke={effCol} strokeWidth={1.2} />
                    <line x1={rx + rw * 0.5} y1={ry} x2={rx + rw * 0.5} y2={ry + rh} stroke={effCol} strokeWidth={1.2} />
                  </>
                )}
              </g>
              {d.showStats !== false && (
                <g style={{ pointerEvents: 'none' }}>
                  <rect x={bx} y={by} width={bw} height={20} rx={4} fill={effCol} />
                  <text x={bx + bw * 0.5} y={by + 13.5} fill="#FFFFFF" fontSize={10} fontWeight={700} textAnchor="middle">
                    {label}
                  </text>
                </g>
              )}
              {isSelected && !d.locked && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, effCol)}
                  {renderHandle(d, 1, p2.x, p2.y, effCol)}
                </>
              )}
            </g>
          ),
        };
      }

      if (d.tool === 'projection') {
        const pt2 = d.points[2];
        const p3 = pt2 ? toSvgPoint(pt2.timeSec, pt2.price) : null;
        if (!pt2 || !p3) {
          return {
            geom: (
              <g key={d.id} opacity={opacity}>
                <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={color} strokeWidth={strokeWidth} strokeDasharray="4 4" />
              </g>
            ),
          };
        }
        const r1 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const r2 = Math.hypot(p3.x - p1.x, p3.y - p1.y);
        const a1 = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const a2 = Math.atan2(p3.y - p1.y, p3.x - p1.x);
        let da = a2 - a1;
        while (da > Math.PI) da -= Math.PI * 2;
        while (da < -Math.PI) da += Math.PI * 2;
        const arcPts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i <= 20; i += 1) {
          const t = i / 20;
          const a = a1 + da * t;
          const r = r1 + (r2 - r1) * t;
          arcPts.push({ x: p1.x + Math.cos(a) * r, y: p1.y + Math.sin(a) * r });
        }
        const sectorD = `M ${p1.x} ${p1.y} ${arcPts.map((pt) => `L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ')} Z`;
        const midPt = arcPts[10];
        return {
          geom: (
            <g key={d.id} opacity={opacity} data-testid={`mobile-projection-${d.id}`}>
              <g onPointerDown={(e) => startBodyDrag(e, d)} style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}>
                <path d={sectorD} fill={d.showFill === false ? 'rgba(0,0,0,0.001)' : hexToRgba(d.fillColor || color, d.fillOpacity ?? 0.16)} stroke={color} strokeWidth={strokeWidth} strokeDasharray={dashArray} />
                {d.showMiddleLine !== false && <line x1={p1.x} y1={p1.y} x2={midPt.x} y2={midPt.y} stroke={color} strokeWidth={1.1} strokeDasharray="4 4" />}
              </g>
              {isSelected && !d.locked && (
                <>
                  {renderHandle(d, 0, p1.x, p1.y, color)}
                  {renderHandle(d, 1, p2.x, p2.y, color)}
                  {renderHandle(d, 2, p3.x, p3.y, color)}
                </>
              )}
            </g>
          ),
        };
      }
    }

    // 11. TRENDLINE & RAY (Movable body + 2 Endpoint Resize Handles + Extend Left/Right + Dash Styles)
    let x1 = p1.x;
    let y1 = p1.y;
    let x2 = p2.x;
    let y2 = p2.y;
    if (Math.abs(p2.x - p1.x) > 0.5) {
      const slope = (p2.y - p1.y) / (p2.x - p1.x);
      if (d.tool === 'ray') {
        const edgeX = p2.x > p1.x ? rightAxisX : bounds.left;
        x2 = edgeX;
        y2 = p1.y + slope * (edgeX - p1.x);
        if (d.extendLeft || d.extendAll) {
          const oppEdgeX = p2.x > p1.x ? bounds.left : rightAxisX;
          x1 = oppEdgeX;
          y1 = p1.y + slope * (oppEdgeX - p1.x);
        }
      } else {
        // Normalize left-to-right endpoints so right-to-left drawn trendlines extend cleanly
        const leftPt = p1.x <= p2.x ? p1 : p2;
        const rightPt = p1.x <= p2.x ? p2 : p1;
        x1 = leftPt.x;
        y1 = leftPt.y;
        x2 = rightPt.x;
        y2 = rightPt.y;
        if (d.extendRight || d.extendAll) {
          x2 = rightAxisX;
          y2 = leftPt.y + slope * (rightAxisX - leftPt.x);
        }
        if (d.extendLeft || d.extendAll) {
          x1 = bounds.left;
          y1 = leftPt.y + slope * (bounds.left - leftPt.x);
        }
      }
    }

    return {
      geom: (
        <g key={d.id} opacity={opacity}>
          <g
            onPointerDown={(e) => startBodyDrag(e, d)}
            style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
          >
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={34} />
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={color}
              strokeWidth={isSelected ? strokeWidth + 1.5 : strokeWidth}
              strokeDasharray={dashArray}
            />
          </g>
          {isSelected && !d.locked ? (
            <>
              {renderHandle(d, 0, p1.x, p1.y, color)}
              {renderHandle(d, 1, p2.x, p2.y, color)}
            </>
          ) : (
            <>
              <circle cx={p1.x} cy={p1.y} r={3.5} fill={color} style={{ pointerEvents: 'none' }} />
              <circle cx={p2.x} cy={p2.y} r={3.5} fill={color} style={{ pointerEvents: 'none' }} />
            </>
          )}
        </g>
      ),
    };
  };

  const draftDrawing: ChartDrawingObject | null =
    !isSelectMode && !SINGLE_TAP_TOOLS.has(activeTool) && draftPoints.length > 0
      ? {
          ...getDefaultDrawingStyleForTool(activeTool as DrawingToolType),
          id: '__draft__',
          instrumentId,
          tool: activeTool as DrawingToolType,
          points:
            activeTool === 'brush' || activeTool === 'highlighter'
              ? draftPoints
              : hoverPoint
                ? [...draftPoints, hoverPoint]
                : draftPoints,
          createdAtMs: 0,
        }
      : null;

  const renderedItems = visibleDrawings
    .map((d) => renderShape(d, false))
    .filter((item): item is RenderedShapeSplit => Boolean(item));
  const draftRendered = draftDrawing ? renderShape(draftDrawing, true) : null;
  const clipId = 'mobile-drawings-plot-clip';

  return (
    <>
      <svg
        ref={svgRef}
        data-testid="mobile-drawing-overlay"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={(e) => {
          if (draftMoveRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(draftMoveRafRef.current);
            draftMoveRafRef.current = null;
          }
          pendingDraftMoveRef.current = null;
          isBrushDrawingRef.current = false;
          brushPointsRef.current = [];
          pressDraftStartPxRef.current = null;
          setDraftPoints([]);
          setHoverPoint(null);
          if (dragRef.current) finishActiveDrag(e.pointerId);
        }}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          zIndex: 13,
          overflow: 'hidden',
          pointerEvents: isSelectMode && !isDragActive ? 'none' : 'auto',
          touchAction: 'none',
        }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={bounds.left} y={bounds.top} width={bounds.width} height={bounds.height} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          {renderedItems.map((it) => it.geom)}
          {draftRendered?.geom}
        </g>
        {renderedItems.map((it) => it.badge)}
        {draftRendered?.badge}
      </svg>

      {pendingTextPoint && (
        <div
          data-interactive-overlay="true"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setPendingTextPoint(null);
          }}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 55,
            background: 'rgba(2, 6, 23, 0.62)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <form
            onSubmit={(ev) => {
              ev.preventDefault();
              const trimmed = pendingTextValue.trim();
              if (trimmed) {
                commitDrawing(pendingTextTool, [pendingTextPoint], {
                  text: trimmed,
                  ...(pendingTextTool === 'anchoredText' && pendingAnchorRatio
                    ? { anchorXRatio: pendingAnchorRatio.x, anchorYRatio: pendingAnchorRatio.y }
                    : {}),
                });
              }
              setPendingTextPoint(null);
              setPendingAnchorRatio(null);
            }}
            style={{
              width: '100%',
              maxWidth: 300,
              background: '#111827',
              border: '1px solid #1E293B',
              borderRadius: 12,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              boxShadow: '0 16px 38px rgba(0,0,0,0.55)',
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, color: '#F1F5F9' }}>Add Chart Note</div>
            <input
              autoFocus
              type="text"
              maxLength={64}
              value={pendingTextValue}
              onChange={(ev) => setPendingTextValue(ev.target.value)}
              placeholder="Enter note text..."
              style={{
                width: '100%',
                padding: '9px 11px',
                borderRadius: 8,
                border: '1px solid #334155',
                background: '#0B0F19',
                color: '#F8FAFC',
                fontSize: 13,
                outline: 'none',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => setPendingTextPoint(null)}
                style={{
                  padding: '7px 12px',
                  borderRadius: 8,
                  border: '1px solid #334155',
                  background: 'transparent',
                  color: '#94A3B8',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                style={{
                  padding: '7px 14px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#2563EB',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                Add Note
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
});
