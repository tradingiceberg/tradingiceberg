import React from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  BellPlus,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  Grid3X3,
  Layers,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { ChartDrawingObject, ChartPoint, DrawingToolId } from '../../../chart-engine';
import type {
  ChartSettings,
  DeltaProfileSettings,
  InstitutionalVolumeBubbleSettings,
  VolumeProfileSettings,
  OrderflowMarkersSettings,
  CompareOverlayConfig,
  IndicatorConfig,
} from '../../../types/market';
import { parseTimeframeInput } from '../../../utils/timeframe';
import type { AppState } from '../../../store/types';
import type { ChartContextMenuState } from './drawingRenderTypes';

export interface ChartContextMenuAndModalsProps {
  quickIntervalText: string | null;
  setQuickIntervalText: React.Dispatch<React.SetStateAction<string | null>>;
  quickIntervalInputRef: React.MutableRefObject<HTMLInputElement | null>;
  handleQuickIntervalSubmit: (e: React.FormEvent) => void;
  parsedQuickInterval: ReturnType<typeof parseTimeframeInput>;
  activeDrawingTool: DrawingToolId;
  draftPoints: ChartPoint[];
  commitPathDraft: () => void;
  contextMenu: ChartContextMenuState | null;
  contextMenuRef: React.MutableRefObject<HTMLDivElement | null>;
  setContextMenu: React.Dispatch<React.SetStateAction<ChartContextMenuState | null>>;
  handleResetChartView: (anchor: { timeSec: number; x: number } | null, source: string) => Promise<void>;
  chartSettings: ChartSettings;
  updateChartSettings: AppState['updateChartSettings'];
  drawings: ChartDrawingObject[];
  visibleDrawings: ChartDrawingObject[];
  drawingsLocked: boolean;
  drawingsHidden: boolean;
  currentInstrumentKey: string;
  selectedInstrumentId: string;
  selectedSymbol: string;
  setSelectedDrawingId: AppState['setSelectedDrawingId'];
  setEditingDrawingId: AppState['setEditingDrawingId'];
  openFRVPSettingsModal: AppState['openFRVPSettingsModal'];
  openDeltaProfileSettingsModal: AppState['openDeltaProfileSettingsModal'];
  openVdtProfileSettingsModal?: AppState['openVdtProfileSettingsModal'];
  removeDrawing: AppState['removeDrawing'];
  cloneDrawing?: AppState['cloneDrawing'];
  reorderDrawing?: AppState['reorderDrawing'];
  openCreateAlertModal?: AppState['openCreateAlertModal'];
  toggleDrawingsHidden: AppState['toggleDrawingsHidden'];
  clearDrawings: AppState['clearDrawings'];
  orderflowMarkersSettings: OrderflowMarkersSettings;
  compareOverlayConfig: CompareOverlayConfig;
  activePythonOverlays: AppState['activePythonOverlays'];
  activePythonMarkers: AppState['activePythonMarkers'];
  volumeProfileSettings: VolumeProfileSettings;
  svpSettings: VolumeProfileSettings;
  pvpSettings: VolumeProfileSettings;
  volumeBubbleSettings: InstitutionalVolumeBubbleSettings;
  vdpSettings: DeltaProfileSettings;
  isMarketProfileActive: boolean;
  vdtProfileEnabled?: boolean;
  liquidityRadarEnabled?: boolean;
  fiftyTwoWeekEnabled?: boolean;
  tier1LevelsEnabled?: boolean;
  tier2SmcEnabled?: boolean;
  tier4ProEnabled?: boolean;
  indicators: IndicatorConfig[];
  selectedIndicatorId: string | null;
  removeIndicator: AppState['removeIndicator'];
  clearAllIndicators: AppState['clearAllIndicators'];
  effectivePrecision: number;
  paperDefaultQty: number;
  placeChartRoutedOrder: AppState['placeChartRoutedOrder'];
}

export const ChartContextMenuAndModals: React.FC<ChartContextMenuAndModalsProps> = ({
  quickIntervalText,
  setQuickIntervalText,
  quickIntervalInputRef,
  handleQuickIntervalSubmit,
  parsedQuickInterval,
  activeDrawingTool,
  draftPoints,
  commitPathDraft,
  contextMenu,
  contextMenuRef,
  setContextMenu,
  handleResetChartView,
  chartSettings,
  updateChartSettings,
  drawings,
  visibleDrawings,
  drawingsLocked,
  drawingsHidden,
  currentInstrumentKey,
  selectedInstrumentId,
  selectedSymbol,
  setSelectedDrawingId,
  setEditingDrawingId,
  openFRVPSettingsModal,
  openDeltaProfileSettingsModal,
  openVdtProfileSettingsModal,
  removeDrawing,
  cloneDrawing,
  reorderDrawing,
  openCreateAlertModal,
  toggleDrawingsHidden,
  clearDrawings,
  orderflowMarkersSettings,
  compareOverlayConfig,
  activePythonOverlays,
  activePythonMarkers,
  volumeProfileSettings,
  svpSettings,
  pvpSettings,
  volumeBubbleSettings,
  vdpSettings,
  isMarketProfileActive,
  vdtProfileEnabled,
  liquidityRadarEnabled,
  fiftyTwoWeekEnabled,
  tier1LevelsEnabled,
  tier2SmcEnabled,
  tier4ProEnabled,
  indicators,
  selectedIndicatorId,
  removeIndicator,
  clearAllIndicators,
  effectivePrecision,
  paperDefaultQty,
  placeChartRoutedOrder,
}) => (
  <>
      {quickIntervalText !== null && (
        <div
          className="interval-quick-backdrop"
          data-testid="interval-quick-input-modal"
          onClick={() => setQuickIntervalText(null)}
        >
          <form
            className="interval-quick-card"
            onSubmit={handleQuickIntervalSubmit}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="interval-quick-title">Change Interval</div>
            <input
              ref={quickIntervalInputRef}
              type="text"
              autoFocus
              value={quickIntervalText}
              onChange={(e) => setQuickIntervalText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && activeDrawingTool === 'path' && draftPoints.length >= 2) {
        e.preventDefault();
        commitPathDraft();
        return;
      }

      if (e.key === 'Escape') {
                  e.preventDefault();
                  setQuickIntervalText(null);
                }
              }}
              placeholder="e.g. 1s, 1, 1h, 1day, 1w, 1month"
              data-testid="interval-quick-input"
              aria-label="Change chart interval"
              className="interval-quick-input"
            />
            <div
              className={`interval-quick-preview ${parsedQuickInterval ? 'valid' : 'hint'}`}
              data-testid="interval-quick-preview"
            >
              {parsedQuickInterval
                ? `→ ${parsedQuickInterval.canonical} (${parsedQuickInterval.label})`
                : 'Type 1 (min), 1s (sec), 1h (hour), 1day (day), 1w (week), 1month (month)'}
            </div>
            <div className="interval-quick-actions">
              <button
                type="button"
                className="interval-quick-btn cancel"
                onClick={() => setQuickIntervalText(null)}
              >
                Esc
              </button>
              <button
                type="submit"
                className="interval-quick-btn apply"
                disabled={!parsedQuickInterval}
                data-testid="interval-quick-apply"
              >
                Enter
              </button>
            </div>
          </form>
        </div>
      )}

      {contextMenu && (() => {
        const formattedCursorPrice =
          contextMenu.priceAtCursor !== null && contextMenu.priceAtCursor !== undefined
            ? (contextMenu.priceAtCursor >= 1000
                ? contextMenu.priceAtCursor.toFixed(2)
                : contextMenu.priceAtCursor.toFixed(effectivePrecision))
            : null;
        return (
        <div
          ref={contextMenuRef}
          className="chart-context-menu"
          data-testid="chart-context-menu"
          role="menu"
          style={{
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`,
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-reset-chart"
            onClick={() => {
              void handleResetChartView(
                null,
                'context-menu.ctx-reset-chart',
              );
              setContextMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <RotateCcw size={16} strokeWidth={1.45} className="ctx-item-icon" />
              <span>Reset Chart / Auto Fit</span>
            </span>
            <span className="ctx-shortcut">Alt + R</span>
          </button>

          {formattedCursorPrice !== null && (
            <button
              type="button"
              className="context-menu-item"
              data-testid="ctx-copy-price"
              onClick={() => {
                try {
                  void navigator.clipboard?.writeText(formattedCursorPrice);
                } catch {
                  // ignore clipboard permission issues
                }
                setContextMenu(null);
              }}
            >
              <span className="ctx-item-left">
                <Copy size={16} strokeWidth={1.45} className="ctx-item-icon" />
                <span>Copy price {formattedCursorPrice}</span>
              </span>
            </button>
          )}

          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-horizontal-grid"
            onClick={() => {
              updateChartSettings({ showHorizontalGrid: !chartSettings.showHorizontalGrid });
              setContextMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Grid3X3 size={16} strokeWidth={1.45} className="ctx-item-icon" />
              <span>Horizontal Grid</span>
            </span>
            <span className={`ctx-switch ${chartSettings.showHorizontalGrid ? 'on' : ''}`} aria-label={chartSettings.showHorizontalGrid ? 'ON' : 'OFF'}>
              <span className="ctx-switch-thumb" />
            </span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-vertical-grid"
            onClick={() => {
              updateChartSettings({ showVerticalGrid: !chartSettings.showVerticalGrid });
              setContextMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Grid3X3 size={16} strokeWidth={1.45} className="ctx-item-icon" />
              <span>Vertical Grid</span>
            </span>
            <span className={`ctx-switch ${chartSettings.showVerticalGrid ? 'on' : ''}`} aria-label={chartSettings.showVerticalGrid ? 'ON' : 'OFF'}>
              <span className="ctx-switch-thumb" />
            </span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-master-grid"
            onClick={() => {
              updateChartSettings({ showGrid: !chartSettings.showGrid });
              setContextMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Grid3X3 size={16} strokeWidth={1.45} className="ctx-item-icon" />
              <span>Grid</span>
            </span>
            <span className={`ctx-switch ${chartSettings.showGrid ? 'on' : ''}`} aria-label={chartSettings.showGrid ? 'ON' : 'OFF'}>
              <span className="ctx-switch-thumb" />
            </span>
          </button>

          <div className="context-menu-divider" />
          {contextMenu.hitDrawingId && (
            <button
              type="button"
              className="context-menu-item"
              data-testid="ctx-drawing-settings"
              onClick={() => {
                const hitId = contextMenu.hitDrawingId!;
                setSelectedDrawingId(hitId);
                const hitObj = drawings.find((d) => d.id === hitId);
                if (hitObj?.tool === 'frvp') {
                  openFRVPSettingsModal('frvp');
                } else if (hitObj?.tool === 'avp') {
                  openFRVPSettingsModal('avp');
                } else if (hitObj?.tool === 'adp') {
                  openDeltaProfileSettingsModal('adp', hitId);
                } else if (hitObj?.tool === 'frdp') {
                  openDeltaProfileSettingsModal('frdp', hitId);
                } else if (hitObj?.tool === 'frvdt') {
                  openVdtProfileSettingsModal?.();
                } else {
                  setEditingDrawingId(hitId);
                }
                setContextMenu(null);
              }}
            >
              <span className="ctx-item-left">
                <SlidersHorizontal size={16} strokeWidth={1.45} className="ctx-item-icon" />
                <span>Tool Settings...</span>
              </span>
            </button>
          )}
          {contextMenu.hitDrawingId && (() => {
            const hitId = contextMenu.hitDrawingId!;
            const hitObj = drawings.find((d) => d.id === hitId);
            if (!hitObj) return null;
            const isHorizAlertable =
              hitObj.tool === 'hline' || hitObj.tool === 'hray' || hitObj.tool === 'crossLine';
            const isSlopeAlertable =
              (hitObj.tool === 'trendline' ||
                hitObj.tool === 'ray' ||
                hitObj.tool === 'extendedLine' ||
                hitObj.tool === 'infoLine' ||
                hitObj.tool === 'trendAngle') &&
              hitObj.points.length >= 2;
            const isChannelAlertable = hitObj.tool === 'parallelChannel' && hitObj.points.length >= 3;
            const canAddDrawingAlert =
              Boolean(openCreateAlertModal) && (isHorizAlertable || isSlopeAlertable || isChannelAlertable);
            return (
              <>
                {canAddDrawingAlert && (
                  <button
                    type="button"
                    className="context-menu-item"
                    data-testid="ctx-add-alert-on-drawing"
                    onClick={() => {
                      const instId = hitObj.instrumentId || selectedInstrumentId;
                      if (isChannelAlertable) {
                        openCreateAlertModal?.({
                          symbol: selectedSymbol,
                          instrumentId: instId,
                          price: hitObj.points[1].price,
                          drawingId: hitObj.id,
                          sourceKind: 'drawing_channel',
                          trendlineAnchor: {
                            timeSec1: hitObj.points[0].timeSec,
                            price1: hitObj.points[0].price,
                            timeSec2: hitObj.points[1].timeSec,
                            price2: hitObj.points[1].price,
                            timeSec3: hitObj.points[2].timeSec,
                            price3: hitObj.points[2].price,
                            isLogScale: chartSettings.priceScaleMode === 'logarithmic',
                          },
                        });
                      } else if (isSlopeAlertable) {
                        openCreateAlertModal?.({
                          symbol: selectedSymbol,
                          instrumentId: instId,
                          price: hitObj.points[1].price,
                          drawingId: hitObj.id,
                          sourceKind: 'drawing_trendline',
                          trendlineAnchor: {
                            timeSec1: hitObj.points[0].timeSec,
                            price1: hitObj.points[0].price,
                            timeSec2: hitObj.points[1].timeSec,
                            price2: hitObj.points[1].price,
                          },
                        });
                      } else {
                        openCreateAlertModal?.({
                          symbol: selectedSymbol,
                          instrumentId: instId,
                          price: hitObj.points[0]?.price ?? 0,
                          drawingId: hitObj.id,
                          sourceKind: 'price',
                        });
                      }
                      setContextMenu(null);
                    }}
                  >
                    <span className="ctx-item-left">
                      <BellPlus size={16} strokeWidth={1.45} className="ctx-item-icon" />
                      <span>Add Alert on Drawing...</span>
                    </span>
                  </button>
                )}
                {cloneDrawing && !drawingsLocked && (
                  <button
                    type="button"
                    className="context-menu-item"
                    data-testid="ctx-clone-drawing"
                    onClick={() => {
                      cloneDrawing(hitId);
                      setContextMenu(null);
                    }}
                  >
                    <span className="ctx-item-left">
                      <CopyPlus size={16} strokeWidth={1.45} className="ctx-item-icon" />
                      <span>Clone Drawing</span>
                    </span>
                  </button>
                )}
                {reorderDrawing && (
                  <>
                    <button
                      type="button"
                      className="context-menu-item"
                      data-testid="ctx-drawing-bring-front"
                      onClick={() => {
                        reorderDrawing(hitId, 'front');
                        setContextMenu(null);
                      }}
                    >
                      <span className="ctx-item-left">
                        <ArrowUpToLine size={16} strokeWidth={1.45} className="ctx-item-icon" />
                        <span>Bring to Front</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="context-menu-item"
                      data-testid="ctx-drawing-send-back"
                      onClick={() => {
                        reorderDrawing(hitId, 'back');
                        setContextMenu(null);
                      }}
                    >
                      <span className="ctx-item-left">
                        <ArrowDownToLine size={16} strokeWidth={1.45} className="ctx-item-icon" />
                        <span>Send to Back</span>
                      </span>
                    </button>
                  </>
                )}
              </>
            );
          })()}
          {contextMenu.hitDrawingId && !drawingsLocked && (
            <button
              type="button"
              className="context-menu-item danger"
              data-testid="ctx-delete-selected-drawing"
              onClick={() => {
                removeDrawing(contextMenu.hitDrawingId!);
                setContextMenu(null);
              }}
            >
              <span className="ctx-item-left">
                <Trash2 size={16} strokeWidth={1.45} className="ctx-item-icon" />
                <span>Delete Selected Drawing</span>
              </span>
            </button>
          )}
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-hide-drawings"
            onClick={() => {
              toggleDrawingsHidden();
              setContextMenu(null);
            }}
          >
            <span className="ctx-item-left">
              {drawingsHidden
                ? <Eye size={16} strokeWidth={1.45} className="ctx-item-icon" />
                : <EyeOff size={16} strokeWidth={1.45} className="ctx-item-icon" />}
              <span>{drawingsHidden ? 'Show Drawings' : 'Hide Drawings'}</span>
            </span>
          </button>
          {visibleDrawings.length > 0 && !drawingsLocked && (
            <button
              type="button"
              className="context-menu-item danger"
              data-testid="ctx-delete-all-drawings"
              onClick={() => {
                clearDrawings(currentInstrumentKey);
                setContextMenu(null);
              }}
            >
              <span className="ctx-item-left">
                <Trash2 size={16} strokeWidth={1.45} className="ctx-item-icon" />
                <span>Delete All Drawings</span>
              </span>
            </button>
          )}

          {(() => {
            const hasAnyOrderflowOrProfile =
              orderflowMarkersSettings.sweepMarkersEnabled ||
              orderflowMarkersSettings.divergenceMarkersEnabled ||
              orderflowMarkersSettings.speedBurstEnabled ||
              orderflowMarkersSettings.hvnProfileEnabled ||
              orderflowMarkersSettings.imbalanceLevelsEnabled ||
              orderflowMarkersSettings.heavyAbsorptionEnabled ||
              compareOverlayConfig.enabled ||
              activePythonOverlays.length > 0 ||
              activePythonMarkers.length > 0 ||
              volumeProfileSettings.enabled ||
              svpSettings.enabled ||
              pvpSettings.enabled ||
              volumeBubbleSettings.enabled ||
              vdpSettings.enabled ||
              isMarketProfileActive ||
              Boolean(vdtProfileEnabled) ||
              Boolean(liquidityRadarEnabled) ||
              Boolean(fiftyTwoWeekEnabled) ||
              Boolean(tier1LevelsEnabled) ||
              Boolean(tier2SmcEnabled) ||
              Boolean(tier4ProEnabled) ||
              visibleDrawings.some(
                (d) =>
                  d.tool === 'avwap' ||
                  d.tool === 'frvp' ||
                  d.tool === 'avp' ||
                  d.tool === 'frdp' ||
                  d.tool === 'adp' ||
                  d.tool === 'frvdt',
              ) ||
              Boolean(chartSettings.showOiLevels) ||
              Boolean(chartSettings.showGexLevels) ||
              Boolean(chartSettings.showVolume) ||
              Boolean(chartSettings.orderflowBarFootprintOverlay);
            const hasAnyActiveIndicators = indicators.length > 0 || hasAnyOrderflowOrProfile;
            if (!selectedIndicatorId && !hasAnyActiveIndicators) return null;
            return (
              <>
                <div className="context-menu-divider" />
                {selectedIndicatorId &&
                  indicators.some((ind) => ind.id === selectedIndicatorId) && (
                    <button
                      type="button"
                      className="context-menu-item danger"
                      data-testid="ctx-remove-selected-indicator"
                      onClick={() => {
                        removeIndicator(selectedIndicatorId);
                        setContextMenu(null);
                      }}
                    >
                      <span className="ctx-item-left">
                        <Trash2 size={16} strokeWidth={1.45} className="ctx-item-icon" />
                        <span>Remove Selected Indicator</span>
                      </span>
                    </button>
                  )}
                {hasAnyActiveIndicators && (
                  <button
                    type="button"
                    className="context-menu-item danger"
                    data-testid="ctx-remove-all-indicators"
                    onClick={() => {
                      clearAllIndicators();
                      setContextMenu(null);
                    }}
                  >
                    <span className="ctx-item-left">
                      <Trash2 size={16} strokeWidth={1.45} className="ctx-item-icon" />
                      <span>Remove All Indicators</span>
                    </span>
                  </button>
                )}
                {(visibleDrawings.length > 0 || hasAnyActiveIndicators) && (
                  <button
                    type="button"
                    className="context-menu-item danger"
                    data-testid="ctx-remove-both"
                    onClick={() => {
                      clearDrawings(currentInstrumentKey || selectedInstrumentId, selectedSymbol);
                      clearAllIndicators();
                      setContextMenu(null);
                    }}
                  >
                    <span className="ctx-item-left">
                      <Layers size={16} strokeWidth={1.45} className="ctx-item-icon" />
                      <span>Remove Drawings &amp; Indicators</span>
                    </span>
                  </button>
                )}
              </>
            );
          })()}

          {formattedCursorPrice !== null && (
            <>
              <div className="context-menu-divider" />
              {openCreateAlertModal && (
                <button
                  type="button"
                  className="context-menu-item"
                  data-testid="ctx-add-alert-at-price"
                  onClick={() => {
                    openCreateAlertModal({
                      symbol: selectedSymbol,
                      instrumentId: selectedInstrumentId,
                      price: Number(contextMenu.priceAtCursor!.toFixed(effectivePrecision)),
                      sourceKind: 'price',
                    });
                    setContextMenu(null);
                  }}
                >
                  <span className="ctx-item-left">
                    <BellPlus size={16} strokeWidth={1.45} className="ctx-item-icon" />
                    <span className="ctx-item-ellipsis">Add alert on {selectedSymbol} at {formattedCursorPrice}</span>
                  </span>
                  <span className="ctx-shortcut">Alt + A</span>
                </button>
              )}
              <button
                type="button"
                className="context-menu-item"
                data-testid="ctx-trade-buy-limit"
                onClick={() => {
                  placeChartRoutedOrder({
                    side: 'BUY',
                    type: 'LIMIT',
                    price: contextMenu.priceAtCursor!,
                    qty: paperDefaultQty,
                  });
                  setContextMenu(null);
                }}
              >
                <span className="ctx-item-left">
                  <ArrowUp size={16} strokeWidth={1.7} className="ctx-item-icon ctx-icon-buy" />
                  <span className="ctx-item-ellipsis">Buy {paperDefaultQty} {selectedSymbol} @ {formattedCursorPrice} limit</span>
                </span>
              </button>
              <button
                type="button"
                className="context-menu-item"
                data-testid="ctx-trade-sell-limit"
                onClick={() => {
                  placeChartRoutedOrder({
                    side: 'SELL',
                    type: 'LIMIT',
                    price: contextMenu.priceAtCursor!,
                    qty: paperDefaultQty,
                  });
                  setContextMenu(null);
                }}
              >
                <span className="ctx-item-left">
                  <ArrowDown size={16} strokeWidth={1.7} className="ctx-item-icon ctx-icon-sell" />
                  <span className="ctx-item-ellipsis">Sell {paperDefaultQty} {selectedSymbol} @ {formattedCursorPrice} limit</span>
                </span>
              </button>
            </>
          )}
        </div>
        );
      })()}
  </>
);
