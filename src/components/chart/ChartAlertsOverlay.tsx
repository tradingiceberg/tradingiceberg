import React, { useEffect, useRef, useState } from 'react';
import { Bell, GripVertical, Pause, Pencil, Play, Trash2, Zap } from 'lucide-react';
import { formatPriceLevel, getBreakDashArray, type CandlestickChartController } from '../../chart-engine';
import { isSameInstrumentId } from '../../services/cloudSyncClient';
import { useAppStore } from '../../store/useAppStore';
import type { AppThemeId, ChartSettings, PriceAlertItem } from '../../types/market';
import type { PlotBounds } from './workspace/drawingRenderTypes';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';

export interface ChartAlertsOverlayProps {
  chartSettings: ChartSettings;
  effectiveInstrumentId?: string;
  selectedSymbol: string;
  effectivePrecision: number;
  appTheme: AppThemeId;
  plotBounds: PlotBounds;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  svgTick: number;
}

interface AlertDragState {
  alertId: string;
  startClientY: number;
  origPrice: number;
  previewPrice: number;
  previewY: number;
  moved: boolean;
}

function alertMatchesActiveChart(
  alert: PriceAlertItem,
  selectedSymbol: string,
  effectiveInstrumentId?: string,
): boolean {
  const symUpper = (selectedSymbol || '').trim().toUpperCase();
  const instUpper = (effectiveInstrumentId || '').trim().toUpperCase();
  const aSym = (alert.symbol || '').trim().toUpperCase();
  const aInst = (alert.instrumentId || '').trim().toUpperCase();
  if (instUpper.includes(':') && aInst.includes(':')) {
    return isSameInstrumentId(instUpper, aInst);
  }
  if (instUpper && aInst && (aInst === instUpper || isSameInstrumentId(instUpper, aInst))) {
    return true;
  }
  if (symUpper && aSym && aSym === symUpper && !aInst.includes(':')) {
    return true;
  }
  return false;
}

export const ChartAlertsOverlay: React.FC<ChartAlertsOverlayProps> = React.memo(
  ({
    chartSettings,
    effectiveInstrumentId,
    selectedSymbol,
    effectivePrecision,
    appTheme,
    plotBounds,
    controllerRef,
    svgTick,
  }) => {
    const alerts = useAppStore((s) => s.alerts);
    const drawings = useAppStore((s) => s.drawings);
    const drawingsLocked = useAppStore((s) => s.drawingsLocked);
    const activeDrawingTool = useAppStore((s) => s.activeDrawingTool);
    const isReplaySelecting = useAppStore((s) => s.isReplaySelecting);
    const setRightDockTab = useAppStore((s) => s.setRightDockTab);
    const setWorkspaceLayout = useAppStore((s) => s.setWorkspaceLayout);
    const updatePriceAlert = useAppStore((s) => s.updatePriceAlert);
    const deletePriceAlert = useAppStore((s) => s.deletePriceAlert);
    const togglePriceAlertStatus = useAppStore((s) => s.togglePriceAlertStatus);
    const openCreateAlertModal = useAppStore((s) => s.openCreateAlertModal);
    const pushDrawingsHistory = useAppStore((s) => s.pushDrawingsHistory);
    const updateDrawing = useAppStore((s) => s.updateDrawing);

    const overlayRef = useRef<HTMLDivElement | null>(null);
    const [hoveredAlertId, setHoveredAlertId] = useState<string | null>(null);
    const [dragState, setDragState] = useState<AlertDragState | null>(null);
    const dragRef = useRef<AlertDragState | null>(null);
    const lastDraggedAtRef = useRef<number>(0);

    const isInteractiveCanvasBusy =
      isReplaySelecting || (activeDrawingTool !== 'crosshair' && activeDrawingTool !== 'cursor');

    const showLines = Boolean(chartSettings.alertsShowPriceLines);
    const showMarkers = Boolean(chartSettings.alertsShowMarkers);
    const showLabels = Boolean(chartSettings.alertsShowLabels);
    const showTriggerMarkers = Boolean(chartSettings.alertsShowTriggerMarkers);
    const showActive = Boolean(chartSettings.alertsShowActive);
    const showExpired = Boolean(chartSettings.alertsShowExpired);

    const isOverlayEnabled = Boolean(
      (showLines || showMarkers || showLabels || showTriggerMarkers) &&
        (showActive || showExpired || showTriggerMarkers) &&
        alerts.length > 0 &&
        plotBounds.width > 40 &&
        plotBounds.height > 40,
    );
    const viewportSyncTick = useControllerViewportSync(
      controllerRef,
      isOverlayEnabled,
      effectiveInstrumentId || selectedSymbol,
    );

    const precisionRef = useRef(effectivePrecision);
    precisionRef.current = effectivePrecision;

    useEffect(() => {
      if (!dragState) return;
      const onMove = (ev: MouseEvent) => {
        const cur = dragRef.current;
        const ctrl = controllerRef.current;
        const host = overlayRef.current;
        if (!cur || !ctrl || !host) return;
        const rect = host.getBoundingClientRect();
        const localY = Math.max(2, Math.min(rect.height - 2, ev.clientY - rect.top));
        const pt = ctrl.coordinateToPoint(Math.max(4, rect.width * 0.5), localY, true, true);
        if (!pt || !Number.isFinite(pt.price) || pt.price <= 0) return;
        const rounded = Number(pt.price.toFixed(Math.max(0, Math.min(8, precisionRef.current))));
        const next: AlertDragState = {
          ...cur,
          previewPrice: rounded,
          previewY: localY,
          moved: cur.moved || Math.abs(ev.clientY - cur.startClientY) >= 3,
        };
        dragRef.current = next;
        setDragState(next);
      };

      const onUp = () => {
        const cur = dragRef.current;
        dragRef.current = null;
        setDragState(null);
        if (cur && cur.moved && Number.isFinite(cur.previewPrice) && cur.previewPrice > 0) {
          lastDraggedAtRef.current = Date.now();
          const st = useAppStore.getState();
          const existing = st.alerts.find((a) => a.id === cur.alertId);
          const nextDisplay =
            existing && existing.displayName?.includes('@')
              ? `${existing.symbol} @ ${cur.previewPrice}`
              : existing?.displayName;
          updatePriceAlert(cur.alertId, {
            targetPrice: cur.previewPrice,
            ...(nextDisplay ? { displayName: nextDisplay } : {}),
            ...(existing?.status === 'TRIGGERED' ? { status: 'ACTIVE' } : {}),
          });
          // Bidirectional sync: if linked to an unlocked horizontal/cross drawing, move that drawing too!
          if (existing?.drawingId && !st.drawingsLocked) {
            const linked = st.drawings.find((d) => d.id === existing.drawingId);
            if (
              linked &&
              !linked.locked &&
              (linked.tool === 'hline' || linked.tool === 'hray' || linked.tool === 'crossLine') &&
              linked.points.length > 0
            ) {
              pushDrawingsHistory(linked.instrumentId);
              updateDrawing(linked.id, [{ ...linked.points[0], price: cur.previewPrice }]);
            }
          }
        }
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          dragRef.current = null;
          setDragState(null);
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('keydown', onKeyDown, true);
      return () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('keydown', onKeyDown, true);
      };
    }, [Boolean(dragState), controllerRef, updatePriceAlert, pushDrawingsHistory, updateDrawing]);

    if (!isOverlayEnabled) {
      return null;
    }

    const ctrl = controllerRef.current;
    if (!ctrl) return null;
    void svgTick;
    void viewportSyncTick;

    const matchingAlerts = alerts.filter((a) => {
      if (!alertMatchesActiveChart(a, selectedSymbol, effectiveInstrumentId)) return false;
      if (a.sourceKind?.startsWith('indicator_')) return false;
      if (!Number.isFinite(a.targetPrice) || a.targetPrice <= 0) return false;
      const isActive = a.status === 'ACTIVE';
      const isExpiredOrTriggered = a.status === 'TRIGGERED' || a.status === 'DISABLED';
      if (isActive && showActive) return true;
      if (isExpiredOrTriggered && (showExpired || (a.status === 'TRIGGERED' && showTriggerMarkers))) {
        return true;
      }
      return false;
    });

    if (matchingAlerts.length === 0) return null;

    const effW = plotBounds.width;
    const effH = plotBounds.height;
    const isLight = appTheme === 'light';
    const rawColor = chartSettings.alertsMarkerColor || '#F59E0B';
    const baseColor =
      isLight && rawColor.toUpperCase() === '#F59E0B' ? '#D97706' : rawColor;
    const dashArray = getBreakDashArray(chartSettings.alertsLineStyle || 'dashed');
    const pillBg = isLight ? '#FFFBEB' : 'rgba(19, 23, 34, 0.95)';
    const textCol = isLight ? '#0F172A' : '#E2E8F0';

    const openAlertsDock = () => {
      setRightDockTab('alerts');
      setWorkspaceLayout({ watchlistCollapsed: false });
    };

    const openEditAlert = (alert: PriceAlertItem) => {
      openCreateAlertModal({
        symbol: alert.symbol,
        instrumentId: alert.instrumentId,
        price: alert.targetPrice,
        drawingId: alert.drawingId,
        sourceKind: alert.sourceKind,
        trendlineAnchor: alert.trendlineAnchor,
        editAlertId: alert.id,
      });
    };

    const isAlertDraggable = (alert: PriceAlertItem): boolean => {
      if (isInteractiveCanvasBusy) return false;
      if (alert.sourceKind === 'drawing_trendline' || alert.sourceKind === 'drawing_channel') return false;
      if (alert.drawingId) {
        const linked = drawings.find((d) => d.id === alert.drawingId);
        if (linked && (drawingsLocked || linked.locked)) return false;
      }
      return true;
    };

    const startAlertDrag = (ev: React.MouseEvent, alert: PriceAlertItem, yPos: number) => {
      if (ev.button !== 0 || !isAlertDraggable(alert)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const next: AlertDragState = {
        alertId: alert.id,
        startClientY: ev.clientY,
        origPrice: alert.targetPrice,
        previewPrice: alert.targetPrice,
        previewY: yPos,
        moved: false,
      };
      dragRef.current = next;
      setDragState(next);
    };

    return (
      <div
        ref={overlayRef}
        className="chart-alerts-overlay"
        data-testid="chart-alerts-overlay"
        style={{
          position: 'absolute',
          left: `${plotBounds.left}px`,
          top: `${plotBounds.top}px`,
          width: `${effW}px`,
          height: `${effH}px`,
          zIndex: 11,
          pointerEvents: 'none',
          overflow: 'hidden',
        }}
      >
        <svg
          style={{
            position: 'absolute',
            inset: 0,
            width: `${effW}px`,
            height: `${effH}px`,
            pointerEvents: 'none',
          }}
        >
          {matchingAlerts.map((alert) => {
            const isActive = alert.status === 'ACTIVE';
            const isTriggered = alert.status === 'TRIGGERED';
            const isDraggingThis = dragState?.alertId === alert.id;
            const isDraggable = isAlertDraggable(alert);
            const displayPrice = isDraggingThis ? dragState.previewPrice : alert.targetPrice;
            const yRaw = isDraggingThis ? dragState.previewY : ctrl.priceToCoordinate(displayPrice);
            if (yRaw === null || !Number.isFinite(yRaw) || yRaw < -12 || yRaw > effH + 12) {
              return null;
            }
            const y = Math.round(yRaw) + 0.5;
            const color = isDraggingThis
              ? '#38BDF8'
              : isActive
                ? baseColor
                : isTriggered
                  ? '#22C55E'
                  : '#787B86';
            const shouldDrawLineOrBadge = (isActive && showActive) || (!isActive && showExpired);
            const isHovered = hoveredAlertId === alert.id || isDraggingThis;

            const trigSec =
              isTriggered && showTriggerMarkers && Number.isFinite(alert.updatedAtMs)
                ? Math.floor((alert.updatedAtMs as number) / 1000)
                : null;
            const trigXRaw = trigSec !== null ? ctrl.timeToCoordinate(trigSec) : null;
            const hasTrigX =
              trigXRaw !== null && Number.isFinite(trigXRaw) && trigXRaw >= 0 && trigXRaw <= effW;

            return (
              <g key={alert.id} data-testid={`chart-alert-item-${alert.id}`}>
                {shouldDrawLineOrBadge && showLines && (
                  <>
                    {/* 14px drag hit strip so users can directly drag horizontal alert lines vertically */}
                    {isDraggable && (
                      <line
                        data-testid={`chart-alert-drag-hit-${alert.id}`}
                        x1={0}
                        y1={y}
                        x2={effW}
                        y2={y}
                        stroke="transparent"
                        strokeWidth={14}
                        style={{ pointerEvents: 'stroke', cursor: 'ns-resize' }}
                        onMouseEnter={() => setHoveredAlertId(alert.id)}
                        onMouseLeave={() => setHoveredAlertId((curr) => (curr === alert.id ? null : curr))}
                        onMouseDown={(e) => startAlertDrag(e, alert, yRaw)}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          openEditAlert(alert);
                        }}
                      />
                    )}
                    <line
                      data-testid={`chart-alert-line-${alert.id}`}
                      x1={0}
                      y1={y}
                      x2={effW}
                      y2={y}
                      stroke={color}
                      strokeWidth={isHovered ? 2 : isActive ? 1.25 : 1}
                      strokeDasharray={isDraggingThis ? '4 2' : dashArray || undefined}
                      strokeOpacity={isHovered ? 1 : isActive ? 0.88 : 0.45}
                    />
                  </>
                )}

                {shouldDrawLineOrBadge && showMarkers && (
                  <g
                    data-testid={`chart-alert-marker-${alert.id}`}
                    style={{ pointerEvents: 'auto', cursor: 'pointer' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      openAlertsDock();
                    }}
                  >
                    <circle
                      cx={effW - 14}
                      cy={y}
                      r={7}
                      fill={color}
                      fillOpacity={isActive ? 0.95 : 0.55}
                      stroke={isLight ? '#FFFFFF' : '#131722'}
                      strokeWidth={1.2}
                    />
                    <text
                      x={effW - 14}
                      y={y + 0.5}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FFFFFF"
                      fontSize={8.5}
                      fontWeight={700}
                      fontFamily="var(--font-ui)"
                    >
                      !
                    </text>
                  </g>
                )}

                {hasTrigX && (
                  <g data-testid={`chart-alert-trigger-marker-${alert.id}`}>
                    <circle
                      cx={Math.round(trigXRaw!) + 0.5}
                      cy={y}
                      r={6}
                      fill="#22C55E"
                      stroke={isLight ? '#FFFFFF' : '#131722'}
                      strokeWidth={1.2}
                    />
                  </g>
                )}
              </g>
            );
          })}
        </svg>

        {/* Interactive Draggable Alert Labels & Inline Quick Actions */}
        {matchingAlerts.map((alert) => {
          const isActive = alert.status === 'ACTIVE';
          const isTriggered = alert.status === 'TRIGGERED';
          const isDraggingThis = dragState?.alertId === alert.id;
          const isDraggable = isAlertDraggable(alert);
          const shouldDrawLabel =
            showLabels && ((isActive && showActive) || (!isActive && showExpired));
          const displayPrice = isDraggingThis ? dragState.previewPrice : alert.targetPrice;
          const yRaw = isDraggingThis ? dragState.previewY : ctrl.priceToCoordinate(displayPrice);
          if (yRaw === null || !Number.isFinite(yRaw) || yRaw < 8 || yRaw > effH - 8) {
            return null;
          }
          const color = isDraggingThis
            ? '#38BDF8'
            : isActive
              ? baseColor
              : isTriggered
                ? '#22C55E'
                : '#787B86';
          const priceStr = formatPriceLevel(displayPrice, effectivePrecision);
          const textLabel = isDraggingThis
            ? `Move → ${priceStr}`
            : alert.message?.trim()
              ? `${alert.message.trim().slice(0, 24)} · ${priceStr}`
              : `Alert ${priceStr}`;
          const showQuickControls = hoveredAlertId === alert.id && !isDraggingThis;

          return (
            <React.Fragment key={`lbl-${alert.id}`}>
              {shouldDrawLabel && (
                <div
                  data-testid={`chart-alert-pill-wrap-${alert.id}`}
                  onMouseEnter={() => setHoveredAlertId(alert.id)}
                  onMouseLeave={() => setHoveredAlertId((curr) => (curr === alert.id ? null : curr))}
                  style={{
                    position: 'absolute',
                    top: `${Math.round(yRaw - 11)}px`,
                    right: showMarkers ? '28px' : '12px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                    padding: '2px 6px',
                    borderRadius: '4px',
                    border: `1px solid ${color}`,
                    backgroundColor: pillBg,
                    color: textCol,
                    fontFamily: 'var(--font-ui)',
                    fontSize: '10px',
                    fontWeight: 600,
                    opacity: isDraggingThis || isActive ? 1 : 0.72,
                    pointerEvents: isInteractiveCanvasBusy ? 'none' : 'auto',
                    boxShadow: isDraggingThis ? '0 2px 10px rgba(56, 189, 248, 0.35)' : undefined,
                  }}
                >
                  {isDraggable && (
                    <span
                      title="Drag vertically to move alert price"
                      onMouseDown={(e) => startAlertDrag(e, alert, yRaw)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        cursor: 'ns-resize',
                        opacity: 0.65,
                      }}
                    >
                      <GripVertical size={10} />
                    </span>
                  )}
                  <button
                    type="button"
                    data-testid={`chart-alert-label-${alert.id}`}
                    onMouseDown={(e) => {
                      if (isDraggable) startAlertDrag(e, alert, yRaw);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (Date.now() - lastDraggedAtRef.current < 250) return;
                      openAlertsDock();
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      openEditAlert(alert);
                    }}
                    title={`${alert.symbol} ${alert.condition} ${priceStr} (${alert.status}) — Drag to move, Double-click to edit`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      font: 'inherit',
                      padding: 0,
                      cursor: isDraggable ? 'ns-resize' : 'pointer',
                    }}
                  >
                    {isTriggered ? (
                      <Zap size={10} color={color} />
                    ) : (
                      <Bell size={10} color={color} />
                    )}
                    <span>{textLabel}</span>
                  </button>

                  {showQuickControls && (
                    <span
                      data-testid={`chart-alert-quick-actions-${alert.id}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '2px',
                        marginLeft: '3px',
                        paddingLeft: '4px',
                        borderLeft: `1px solid ${isLight ? 'rgba(15,23,42,0.16)' : 'rgba(255,255,255,0.15)'}`,
                      }}
                    >
                      <button
                        type="button"
                        data-testid={`chart-alert-edit-${alert.id}`}
                        title="Edit Alert"
                        aria-label="Edit Alert"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditAlert(alert);
                        }}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: textCol,
                          padding: '1px 2px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                        }}
                      >
                        <Pencil size={10} />
                      </button>
                      <button
                        type="button"
                        data-testid={`chart-alert-toggle-${alert.id}`}
                        title={isActive ? 'Pause Alert' : 'Resume Alert'}
                        aria-label={isActive ? 'Pause Alert' : 'Resume Alert'}
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePriceAlertStatus(alert.id);
                        }}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: isActive ? '#F59E0B' : '#22C55E',
                          padding: '1px 2px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                        }}
                      >
                        {isActive ? <Pause size={10} /> : <Play size={10} />}
                      </button>
                      <button
                        type="button"
                        data-testid={`chart-alert-delete-${alert.id}`}
                        title="Delete Alert"
                        aria-label="Delete Alert"
                        onClick={(e) => {
                          e.stopPropagation();
                          deletePriceAlert(alert.id);
                        }}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: '#F23645',
                          padding: '1px 2px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                        }}
                      >
                        <Trash2 size={10} />
                      </button>
                    </span>
                  )}
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>
    );
  },
);

ChartAlertsOverlay.displayName = 'ChartAlertsOverlay';
