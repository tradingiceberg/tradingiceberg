import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Briefcase,
  CircleDot,
  Cloud,
  Eye,
  EyeOff,
  Flame,
  History,
  Layers,
  List,
  ListTree,
  Lock,
  Menu,
  Pencil,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { HideDrawingsToolIcon } from '../../components/layout/DrawingToolIcons';
import { SymbolBrandIcon } from '../../components/common/SymbolBrandIcon';
import { formatPaperCurrency, getPaperAccountCurrency } from '../../services/trading/DualPaperAccounts';
import { triggerMobileHaptic } from '../mobileNativeBridge';
import { sharedLicenseManager, useLicenseTierKey } from '../../services/licenseManager';
import { LICENSE_FEATURE_CATALOG, type LicenseFeatureId } from '../../services/licensePolicy';
import {
  ChartTypeGlyph,
  MOBILE_CHART_TYPES,
  MOBILE_INDICATOR_TEMPLATES,
  MOBILE_VP_INDICATORS,
  DRAWING_RAIL_ITEMS,
  DesktopIstClock,
} from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';
import { MobileOverlaysPanel, MobileTemplatesPanel } from './MobileOverlaysAndTemplatesPanel';

export const MobileBottomNavigationAndSheets: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  useLicenseTierKey();
  const {
    timeframe,
    chartType,
    setChartType,
    drawings,
    drawingsHidden,
    setDrawingsHidden,
    indicators,
    chartSettings,
    updateChartSettings,
    volumeBubbleSettings,
    updateVolumeBubbleSettings,
    resetVolumeBubbleSettings,
    activeSymbol,
    indicatorTemplates,
    activeIndicatorTemplateId,
    handleSaveIndicatorTemplate,
    handleApplyIndicatorTemplate,
    handleToggleFavoriteIndicatorTemplate,
    handleDeleteIndicatorTemplate,
    activeExtrasCount,
    mobileFullscreen,
    isDesktopWeb,
    mobileKeyboardOpen,
    indicatorSearch,
    setIndicatorSearch,
    setCloudModalOpen,
    paperDrawerOpen,
    setPaperDrawerOpen,
    paperWallets,
    activePaperAccountId,
    paperPositions,
    mobilePrimaryTab,
    setMobilePrimaryTab,
    vpConfig,
    setVpConfig,
    hapticsEnabled,
    backfillingHistory,
    hasMoreHistory,
    feedSource,
    activeSheet,
    setActiveSheet,
    setSymbolPickerOpen,
    timeframeDropdownOpen,
    setTimeframeDropdownOpen,
    chartTypeDropdownOpen,
    setChartTypeDropdownOpen,
    indicatorsDropdownOpen,
    setIndicatorsDropdownOpen,
    indicatorCatFilter,
    setIndicatorCatFilter,
    activeTool,
    setActiveTool,
    favoriteDrawingTools = [],
    toggleFavoriteDrawingTool,
    showFavoriteToolsBar = false,
    setShowFavoriteToolsBar,
    cloudState,
    allowSelfUpdate,
    mobileAppUpdate,
    isLight,
    P,
    bottomSheetSwipe,
    indicatorsSheetSwipe,
    loadOlderHistory,
    handleDeleteDrawing,
    handleClearSymbolDrawings,
    handleAddIndicator,
    handleDeleteIndicator,
    handleToggleIndicatorVisible,
    filteredIndicatorTemplates,
    activeAlertsForSymbol,
    symbolDrawings,
    activeVpCount,
    enabledIndicatorCount,
    filteredVpIndicators,
    openUnrealizedPnl,
    historySpanLabel,
    renderTimeframeMenuBody,
    renderObjectTreeBody,
    renderAlertsBody,
  } = ctx;
  const [favEditMode, setFavEditMode] = useState(false);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  useEffect(() => {
    if (activeSheet !== 'draw') {
      setFavEditMode(false);
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    }
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    };
  }, [activeSheet]);
  return (
    <>
      {/* ==================== BOTTOM BAR: DESKTOP PRO STATUS BAR vs MOBILE 4-TAB DOCK ==================== */}
      {isDesktopWeb ? (
        <footer
          data-testid="web-desktop-status-bar"
          style={{
            height: 28,
            flexShrink: 0,
            backgroundColor: P.surface,
            borderTop: `1px solid ${P.border}`,
            padding: '0 10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
            color: P.muted,
            zIndex: 30,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: P.green, fontWeight: 600 }}>
              <span style={{ width: 6, height: 6, borderRadius: 999, backgroundColor: P.green }} />
              Connected · {feedSource || 'Live'}
            </span>
            <span data-testid="web-history-span" style={{ color: P.muted }}>
              {historySpanLabel}
            </span>
            <button
              type="button"
              onClick={() => setPaperDrawerOpen((o) => !o)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                border: 'none',
                backgroundColor: paperDrawerOpen ? P.accentSoft : 'transparent',
                color: paperDrawerOpen ? P.accentText : P.text,
                borderRadius: 4,
                padding: '2px 7px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Briefcase size={11} />
              <span>Paper ({getPaperAccountCurrency(activePaperAccountId) === 'INR' ? '₹' : '$'})</span>
              {paperPositions.length > 0 && (
                <span style={{ color: openUnrealizedPnl >= 0 ? P.green : P.red }}>
                  ({formatPaperCurrency(openUnrealizedPnl, paperWallets[activePaperAccountId].currency, true)})
                </span>
              )}
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="button"
              onClick={() => setCloudModalOpen(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                border: 'none',
                background: 'transparent',
                color: cloudState.user ? P.green : P.muted,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Cloud size={11} />
              <span>{cloudState.user ? `Cloud Synced · ${cloudState.user.email}` : 'Cloud Sync'}</span>
            </button>
            <DesktopIstClock color={P.text} />
          </div>
        </footer>
      ) : (
        <>
          {/* Mobile Expandable Fixed Bottom Overlay Drawer (Portrait & Fullscreen) */}
          {activeSheet !== 'none' && (mobileFullscreen || mobilePrimaryTab === 'chart') && (
            <>
              <div
                className="iv-backdrop-enter"
                onClick={() => setActiveSheet('none')}
                style={{ position: 'fixed', inset: 0, zIndex: 53, backgroundColor: isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(2, 6, 23, 0.36)' }}
              />
              <section
                data-testid={`mobile-sheet-${activeSheet}`}
                className="iv-sheet-enter"
                {...bottomSheetSwipe.containerTouchHandlers}
                style={{
                  position: 'fixed',
                  bottom: mobileFullscreen
                    ? 'calc(10px + env(safe-area-inset-bottom, 0px))'
                    : 'calc(94px + env(safe-area-inset-bottom, 0px))',
                  left: mobileFullscreen ? 56 : 0,
                  right: mobileFullscreen ? 12 : 0,
                  maxWidth: mobileFullscreen ? 520 : undefined,
                  margin: mobileFullscreen ? '0 auto' : undefined,
                  maxHeight: '78dvh',
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                  backgroundColor: P.surface,
                  borderTop: `1px solid ${P.borderStrong}`,
                  borderRadius: '16px 16px 0 0',
                  boxShadow: isLight ? '0 -10px 30px rgba(15,23,42,0.16)' : '0 -12px 36px rgba(0,0,0,0.48)',
                  padding: '6px 14px 14px',
                  zIndex: 55,
                  ...bottomSheetSwipe.dragStyle,
                }}
              >
                <div
                  {...bottomSheetSwipe.handleTouchHandlers}
                  data-testid="mobile-sheet-drag-handle"
                  style={{ padding: '4px 0 8px', cursor: 'grab', touchAction: 'none' }}
                >
                  <div
                    aria-hidden="true"
                    style={{
                      width: 38,
                      height: 4,
                      borderRadius: 999,
                      backgroundColor: P.borderStrong,
                      margin: '0 auto 8px',
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <strong style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>
                      {activeSheet === 'draw'
                        ? 'Drawing Tools'
                        : activeSheet === 'objects'
                          ? `Object Tree (${drawings.length})`
                          : `Alerts (${activeAlertsForSymbol.length})`}
                    </strong>
                    <button
                      type="button"
                      aria-label="Close Sheet"
                      onClick={() => setActiveSheet('none')}
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        backgroundColor: P.surfaceAlt,
                        border: `1px solid ${P.border}`,
                        color: P.muted,
                        display: 'grid',
                        placeItems: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>
                </div>

                {activeSheet === 'draw' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {/* Promoted Object Tree Pill (moved cleanly off the front tools bar!) */}
                    <button
                      type="button"
                      data-testid="mobile-draw-open-objects-btn"
                      aria-label="Open Object Tree"
                      title="Object Tree (All Drawings)"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setActiveSheet('objects');
                      }}
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: 12,
                        border: `1px solid ${P.accent}`,
                        backgroundColor: P.accentSoft,
                        color: P.textStrong,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 800 }}>
                        <ListTree size={16} color={P.accentText} />
                        <span>Object Tree</span>
                        <span
                          style={{
                            minWidth: 20,
                            height: 20,
                            padding: '0 6px',
                            borderRadius: 999,
                            backgroundColor: P.accent,
                            color: '#FFFFFF',
                            fontSize: 10.5,
                            fontWeight: 800,
                            display: 'inline-grid',
                            placeItems: 'center',
                          }}
                        >
                          {drawings.length}
                        </span>
                      </span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: P.accentText }}>
                        Manage &amp; Hide ›
                      </span>
                    </button>

                    {/* Favorite Tools Bar Controls: ★ Edit Favorites + Show/Hide Floating Panel */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <button
                        type="button"
                        data-testid="mobile-draw-fav-mode-btn"
                        aria-pressed={favEditMode}
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setFavEditMode((m) => !m);
                        }}
                        style={{
                          flex: 1,
                          padding: '7px 10px',
                          borderRadius: 10,
                          border: `1px solid ${favEditMode ? '#F59E0B' : P.borderStrong}`,
                          backgroundColor: favEditMode ? 'rgba(245, 158, 11, 0.16)' : P.surfaceAlt,
                          color: favEditMode ? '#FBBF24' : P.textStrong,
                          fontSize: 11.5,
                          fontWeight: 800,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          cursor: 'pointer',
                        }}
                      >
                        <Star size={13} fill={favEditMode ? '#F59E0B' : 'none'} color={favEditMode ? '#F59E0B' : '#FBBF24'} />
                        <span>
                          {favEditMode
                            ? `Done (${favoriteDrawingTools.length} ★)`
                            : `Add Favorites (${favoriteDrawingTools.length})`}
                        </span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-draw-fav-bar-toggle-btn"
                        aria-pressed={showFavoriteToolsBar}
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setShowFavoriteToolsBar?.((v) => !v);
                        }}
                        style={{
                          padding: '7px 10px',
                          borderRadius: 10,
                          border: `1px solid ${showFavoriteToolsBar ? P.accent : P.borderStrong}`,
                          backgroundColor: showFavoriteToolsBar ? P.accentSoft : P.surfaceAlt,
                          color: showFavoriteToolsBar ? P.accentText : P.muted,
                          fontSize: 11,
                          fontWeight: 800,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {showFavoriteToolsBar ? <Eye size={13} /> : <EyeOff size={13} />}
                        <span>{showFavoriteToolsBar ? 'Floating Bar ON' : 'Floating Bar OFF'}</span>
                      </button>
                    </div>
                    {favEditMode && (
                      <div style={{ fontSize: 10.5, color: '#FBBF24', textAlign: 'center', fontWeight: 600 }}>
                        Tap any tool below to add/remove it from your Chart Floating Favorites Panel
                      </div>
                    )}

                    {/* All Desktop Drawing Tools — Compact Icon-Only Grid with ★ Favorite Pinning */}
                    <div
                      data-testid="mobile-drawing-icons-grid"
                      style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 7 }}
                    >
                      {DRAWING_RAIL_ITEMS.map((tool) => {
                        const ToolIcon = tool.icon;
                        const isActive = activeTool === tool.id;
                        const isFav = favoriteDrawingTools.includes(tool.id);
                        const clearLongPress = () => {
                          if (longPressTimerRef.current !== null) {
                            window.clearTimeout(longPressTimerRef.current);
                            longPressTimerRef.current = null;
                          }
                        };
                        return (
                          <button
                            key={tool.id}
                            type="button"
                            data-testid={`mobile-draw-tool-${tool.id}`}
                            data-favorited={isFav ? 'true' : 'false'}
                            aria-label={tool.label}
                            title={`${tool.label}${isFav ? ' (Favorited)' : ' — Long-press to Favorite'}`}
                            onPointerDown={() => {
                              if (favEditMode) return;
                              longPressTriggeredRef.current = false;
                              clearLongPress();
                              longPressTimerRef.current = window.setTimeout(() => {
                                longPressTriggeredRef.current = true;
                                triggerMobileHaptic('medium', hapticsEnabled);
                                toggleFavoriteDrawingTool?.(tool.id);
                              }, 380);
                            }}
                            onPointerUp={clearLongPress}
                            onPointerLeave={clearLongPress}
                            onPointerCancel={clearLongPress}
                            onClick={() => {
                              if (longPressTriggeredRef.current) {
                                longPressTriggeredRef.current = false;
                                return;
                              }
                              triggerMobileHaptic('light', hapticsEnabled);
                              if (favEditMode) {
                                toggleFavoriteDrawingTool?.(tool.id);
                                return;
                              }
                              setActiveTool(tool.id);
                              if (tool.id !== 'cursor' && tool.id !== 'crosshair') setActiveSheet('none');
                            }}
                            style={{
                              position: 'relative',
                              height: 40,
                              borderRadius: 9,
                              border: `1px solid ${
                                favEditMode
                                  ? isFav
                                    ? '#F59E0B'
                                    : P.borderStrong
                                  : isActive
                                    ? P.accent
                                    : isFav
                                      ? 'rgba(245, 158, 11, 0.45)'
                                      : P.borderStrong
                              }`,
                              backgroundColor:
                                favEditMode && isFav
                                  ? 'rgba(245, 158, 11, 0.16)'
                                  : isActive
                                    ? P.accentSoft
                                    : P.inputBg,
                              color: isActive ? P.accentText : P.textStrong,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                            }}
                          >
                            <ToolIcon size={19} strokeWidth={1.35} />
                            {isFav && (
                              <Star
                                size={9}
                                fill="#F59E0B"
                                color="#F59E0B"
                                aria-hidden="true"
                                style={{
                                  position: 'absolute',
                                  top: 2.5,
                                  right: 2.5,
                                  pointerEvents: 'none',
                                }}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {/* Icon-Only Drawing Utility Row: Hide/Show · Undo · Load History · Clear All */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 7 }}>
                      <button
                        type="button"
                        aria-label={drawingsHidden ? 'Show Drawings' : 'Hide Drawings'}
                        title={drawingsHidden ? 'Show Drawings' : 'Hide Drawings'}
                        onClick={() => setDrawingsHidden((h) => !h)}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 8,
                          border: `1px solid ${drawingsHidden ? P.accent : P.borderStrong}`,
                          backgroundColor: drawingsHidden ? P.accentSoft : P.surfaceAlt,
                          color: drawingsHidden ? P.accentText : P.text,
                          cursor: 'pointer',
                        }}
                      >
                        <HideDrawingsToolIcon size={18} strokeWidth={1.4} />
                      </button>
                      <button
                        type="button"
                        aria-label="Undo Last Drawing"
                        title="Undo Last Drawing"
                        onClick={() => {
                          const last = symbolDrawings[symbolDrawings.length - 1];
                          if (last) handleDeleteDrawing(last.id);
                        }}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 8,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: P.text,
                          cursor: 'pointer',
                        }}
                      >
                        <Undo2 size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label="Load Older History"
                        title="Load Older History"
                        onClick={() => void loadOlderHistory()}
                        disabled={backfillingHistory || !hasMoreHistory}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 8,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: P.accentText,
                          cursor: 'pointer',
                        }}
                      >
                        <History size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label="Clear All Drawings"
                        title="Clear All Drawings"
                        onClick={handleClearSymbolDrawings}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 8,
                          border: '1px solid rgba(239,68,68,0.45)',
                          backgroundColor: 'rgba(239,68,68,0.12)',
                          color: P.dangerText,
                          cursor: 'pointer',
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                )}

                {activeSheet === 'objects' && renderObjectTreeBody()}
                {activeSheet === 'alerts' && renderAlertsBody()}
              </section>
            </>
          )}

          {/* Mobile Searchable Indicators + Volume Profile Popover (Portrait & Fullscreen) */}
          {(mobileFullscreen || mobilePrimaryTab === 'chart') && indicatorsDropdownOpen && (
            <>
              <div
                className="iv-backdrop-enter"
                onClick={() => setIndicatorsDropdownOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 54 }}
              />
              <div
                data-testid="mobile-indicators-menu"
                className="iv-sheet-enter"
                style={{
                  position: 'fixed',
                  bottom: mobileFullscreen
                    ? 'calc(10px + env(safe-area-inset-bottom, 0px))'
                    : 'calc(98px + env(safe-area-inset-bottom, 0px))',
                  left: 8,
                  right: 8,
                  maxWidth: 390,
                  margin: '0 auto',
                  maxHeight: '64vh',
                  zIndex: 56,
                  borderRadius: '16px 16px 0 0',
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: isLight ? '0 -10px 30px rgba(15,23,42,0.16)' : '0 -12px 36px rgba(0,0,0,0.55)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  ...indicatorsSheetSwipe.dragStyle,
                }}
              >
                <div style={{ padding: '6px 10px 8px', borderBottom: `1px solid ${P.border}`, display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div
                    {...indicatorsSheetSwipe.handleTouchHandlers}
                    style={{ padding: '4px 0', touchAction: 'none', cursor: 'grab' }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        width: 38,
                        height: 4,
                        borderRadius: 999,
                        backgroundColor: P.borderStrong,
                        margin: '0 auto',
                      }}
                    />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '6px 9px',
                        borderRadius: 8,
                        backgroundColor: P.inputBg,
                        border: `1px solid ${P.borderStrong}`,
                      }}
                    >
                      <Search size={13} color={P.muted} />
                      <input
                        type="text"
                        value={indicatorSearch}
                        onChange={(e) => setIndicatorSearch(e.target.value)}
                        placeholder="Search indicators & Volume Profiles..."
                        style={{
                          flex: 1,
                          background: 'transparent',
                          border: 'none',
                          outline: 'none',
                          color: P.textStrong,
                          fontSize: 12,
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setIndicatorsDropdownOpen(false)}
                      aria-label="Close Indicators"
                      style={{ background: 'transparent', border: 'none', color: P.muted, padding: 4, cursor: 'pointer' }}
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 1 }}>
                    {(
                      [
                        { id: 'ALL', label: `All (${MOBILE_INDICATOR_TEMPLATES.length + MOBILE_VP_INDICATORS.length + 1})` },
                        { id: 'Overlays', label: `Overlays${activeExtrasCount > 0 ? ` (${activeExtrasCount})` : ''}` },
                        { id: 'Templates', label: `Templates (${indicatorTemplates.length})` },
                        { id: 'VolumeProfile', label: `Volume Profile (${MOBILE_VP_INDICATORS.length})` },
                        { id: 'ACTIVE', label: `Active (${indicators.length + activeVpCount + activeExtrasCount})` },
                        { id: 'Trend', label: 'Trend' },
                        { id: 'Momentum', label: 'Momentum' },
                        { id: 'Volatility', label: 'Volatility' },
                        { id: 'Volume', label: 'Volume' },
                      ] as const
                    ).map((cat) => {
                      const active = indicatorCatFilter === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setIndicatorCatFilter(cat.id)}
                          style={{
                            padding: '4px 9px',
                            borderRadius: 999,
                            border: `1px solid ${active ? P.accent : P.border}`,
                            backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                            color: active ? P.accentText : P.muted,
                            fontSize: 10.5,
                            fontWeight: 700,
                            whiteSpace: 'nowrap',
                            cursor: 'pointer',
                          }}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  {...indicatorsSheetSwipe.containerTouchHandlers}
                  style={{ flex: 1, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 5 }}
                >
                  {indicatorCatFilter === 'Overlays' && (
                    <MobileOverlaysPanel
                      chartSettings={chartSettings}
                      onUpdateChartSettings={updateChartSettings}
                      volumeBubbleSettings={volumeBubbleSettings}
                      onUpdateVolumeBubbleSettings={updateVolumeBubbleSettings}
                      onResetVolumeBubbleSettings={resetVolumeBubbleSettings}
                      activeTimeframe={timeframe}
                      activeSymbol={activeSymbol}
                      P={P}
                      isLight={isLight}
                    />
                  )}

                  {indicatorCatFilter === 'Templates' && (
                    <MobileTemplatesPanel
                      templates={indicatorTemplates}
                      activeTemplateId={activeIndicatorTemplateId}
                      cloudSynced={Boolean(cloudState.user)}
                      onSaveTemplate={handleSaveIndicatorTemplate}
                      onApplyTemplate={handleApplyIndicatorTemplate}
                      onToggleFavorite={handleToggleFavoriteIndicatorTemplate}
                      onDeleteTemplate={handleDeleteIndicatorTemplate}
                      P={P}
                      isLight={isLight}
                    />
                  )}

                  {(indicatorCatFilter === 'ALL' || indicatorCatFilter === 'VolumeProfile' || indicatorCatFilter === 'Volume') &&
                    (() => {
                      const q = indicatorSearch.trim().toLowerCase();
                      const matchesBubbles =
                        !q ||
                        'big trade bubbles volume bubble institutional orderflow delta trapped absorption'.includes(q);
                      const vbOn = Boolean(volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden);
                      const vbLocked = !sharedLicenseManager.checkFeatureAccess('bigTradeBubbles').allowed;
                      if (!matchesBubbles) return null;
                      return (
                        <div
                          data-testid="mobile-ind-opt-volume-bubbles"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '8px 10px',
                            borderRadius: 8,
                            border: `1px solid ${vbOn ? P.accent : P.border}`,
                            backgroundColor: vbOn ? P.accentSoft : P.inputBg,
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              triggerMobileHaptic('light', hapticsEnabled);
                              updateVolumeBubbleSettings({ enabled: !vbOn, hidden: false });
                            }}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              background: 'transparent',
                              border: 'none',
                              padding: 0,
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <CircleDot size={14} color="#089981" style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 12, color: P.textStrong, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <span>Big Trade Bubbles</span>
                                {vbLocked && (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 9, fontWeight: 800, padding: '1px 5px', borderRadius: 4, background: 'rgba(245,158,11,0.18)', color: '#F59E0B' }}>
                                    <Lock size={8} strokeWidth={2.5} />
                                    PRO
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize: 10, color: P.muted }}>
                                Institutional Volume Bubbles · Delta Split · Trapped Ring
                              </div>
                            </div>
                          </button>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                            <button
                              type="button"
                              aria-label="Open Big Trade Bubbles Settings"
                              onClick={() => setIndicatorCatFilter('Overlays')}
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '2px 6px',
                                borderRadius: 6,
                                border: `1px solid ${P.borderStrong}`,
                                backgroundColor: P.surfaceAlt,
                                color: P.muted,
                                cursor: 'pointer',
                              }}
                            >
                              Settings
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                triggerMobileHaptic('light', hapticsEnabled);
                                updateVolumeBubbleSettings({ enabled: !vbOn, hidden: false });
                              }}
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 999,
                                border: 'none',
                                backgroundColor: vbOn ? 'rgba(16,185,129,0.2)' : P.surfaceAlt,
                                color: vbOn ? P.green : P.muted,
                                cursor: 'pointer',
                              }}
                            >
                              {vbOn ? 'ON ✓' : 'OFF'}
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                  {(indicatorCatFilter === 'ALL' || indicatorCatFilter === 'VolumeProfile' || indicatorCatFilter === 'Volume') &&
                    filteredVpIndicators.map((vp) => {
                      const isOn = vp.toggleKey ? vpConfig[vp.toggleKey] : activeTool === vp.drawingTool;
                      const vpLockTier: 'LITE' | 'PRO' | null = (() => {
                        if (vp.id === 'footprint') {
                          const fp = sharedLicenseManager.checkFootprintMarketAccess({
                            instrumentId: activeSymbol.id,
                            symbol: activeSymbol.symbol,
                          });
                          return !fp.allowed ? (fp.requiredTier === 'PRO' ? 'PRO' : 'LITE') : null;
                        }
                        const featMap: Record<string, LicenseFeatureId> = {
                          vrvp: 'volumeProfile',
                          svp: 'volumeProfile',
                          pvp: 'volumeProfile',
                          frvp: 'volumeProfile',
                          avp: 'volumeProfile',
                          vdp: 'deltaProfile',
                          tpo: 'marketProfile',
                          hvn_profile: 'orderflowZones',
                          imbalance_levels: 'imbalanceLevels',
                          heavy_absorption: 'heavyAbsorption',
                        };
                        const feat = featMap[vp.id];
                        if (!feat || sharedLicenseManager.checkFeatureAccess(feat).allowed) return null;
                        const req = LICENSE_FEATURE_CATALOG[feat].requiredTier;
                        return req === 'PRO' ? 'PRO' : 'LITE';
                      })();
                      return (
                        <button
                          key={vp.id}
                          type="button"
                          data-testid={`mobile-vp-opt-${vp.id}`}
                          onClick={() => {
                            triggerMobileHaptic('light', hapticsEnabled);
                            if (vp.toggleKey) {
                              const k = vp.toggleKey;
                              setVpConfig((prev) => ({ ...prev, [k]: !prev[k] }));
                            } else if (vp.drawingTool) {
                              setActiveTool(vp.drawingTool);
                              setIndicatorsDropdownOpen(false);
                            }
                          }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '8px 10px',
                            borderRadius: 8,
                            border: `1px solid ${isOn ? P.accent : P.border}`,
                            backgroundColor: isOn ? P.accentSoft : P.inputBg,
                            color: P.textStrong,
                            fontSize: 12,
                            fontWeight: 600,
                            textAlign: 'left',
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <BarChart3 size={14} color={vp.color} style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 12, color: P.textStrong }}>{vp.name}</div>
                              <div style={{ fontSize: 10, color: P.muted }}>{vp.subtitle}</div>
                            </div>
                          </div>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: 999,
                              flexShrink: 0,
                              backgroundColor: vpLockTier
                                ? vpLockTier === 'PRO'
                                  ? 'rgba(245,158,11,0.18)'
                                  : 'rgba(56,189,248,0.18)'
                                : isOn
                                  ? 'rgba(16,185,129,0.2)'
                                  : P.surfaceAlt,
                              color: vpLockTier
                                ? vpLockTier === 'PRO'
                                  ? '#F59E0B'
                                  : '#38BDF8'
                                : isOn
                                  ? P.green
                                  : P.muted,
                            }}
                          >
                            {vpLockTier ? (
                              <>
                                <Lock size={9} strokeWidth={2.5} />
                                {vpLockTier}
                              </>
                            ) : vp.toggleKey ? (
                              isOn ? 'ON ✓' : 'OFF'
                            ) : (
                              'Draw'
                            )}
                          </span>
                        </button>
                      );
                    })}

                  {indicatorCatFilter === 'ACTIVE' ? (
                    indicators.length === 0 && activeVpCount === 0 && activeExtrasCount === 0 ? (
                      <div style={{ padding: 20, textAlign: 'center', color: P.muted, fontSize: 12 }}>
                        No active indicators yet. Switch to All, Overlays, or Volume Profile to add.
                      </div>
                    ) : (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
                          <button
                            type="button"
                            data-testid="mobile-active-indicators-clear-all"
                            onClick={() => {
                              indicators.forEach((ind) => handleDeleteIndicator(ind.id));
                              setVpConfig({
                                vrvp: false,
                                svp: false,
                                pvp: false,
                                vdp: false,
                                developingLevels: false,
                                tpo: false,
                                footprint: false,
                                hvnProfile: false,
                                imbalanceLevels: false,
                                heavyAbsorption: false,
                              });
                              updateVolumeBubbleSettings({ enabled: false });
                              updateChartSettings({
                                showHtfCandles: false,
                                eventsShowEconomic: false,
                                showPeriodSeparators: false,
                                showDayBreak: false,
                                showWeekBreak: false,
                                showMonthBreak: false,
                              });
                              triggerMobileHaptic('medium', hapticsEnabled);
                            }}
                            style={{
                              border: `1px solid ${P.borderStrong}`,
                              backgroundColor: 'rgba(239, 68, 68, 0.12)',
                              color: '#F87171',
                              borderRadius: 6,
                              padding: '4px 9px',
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            Clear All
                          </button>
                        </div>
                        {volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden && (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 8,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.accent}`,
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                              <CircleDot size={13} color="#089981" />
                              Big Trade Bubbles ({volumeBubbleSettings.mode.toUpperCase()})
                            </span>
                            <button
                              type="button"
                              onClick={() => updateVolumeBubbleSettings({ enabled: false })}
                              style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        )}
                        {(chartSettings.showPeriodSeparators ||
                          chartSettings.showDayBreak ||
                          chartSettings.showWeekBreak ||
                          chartSettings.showMonthBreak) && (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 8,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.accent}`,
                            }}
                          >
                            <span style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                              Period Separators &amp; Key Levels
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                updateChartSettings({
                                  showPeriodSeparators: false,
                                  periodSeparatorAutoMode: false,
                                  showDayBreak: false,
                                  showWeekBreak: false,
                                  showMonthBreak: false,
                                  showYearBreak: false,
                                })
                              }
                              style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        )}
                        {chartSettings.showHtfCandles && !chartSettings.htfCandlesHidden && (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 8,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.accent}`,
                            }}
                          >
                            <span style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                              HTF Candles ({chartSettings.htfCandlesCustomTimeframes || '4h'})
                            </span>
                            <button
                              type="button"
                              onClick={() => updateChartSettings({ showHtfCandles: false })}
                              style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        )}
                        {chartSettings.eventsShowEconomic && !chartSettings.economicNewsHidden && (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 8,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.accent}`,
                            }}
                          >
                            <span style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                              Economic News Markers
                            </span>
                            <button
                              type="button"
                              onClick={() => updateChartSettings({ eventsShowEconomic: false })}
                              style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        )}
                        {MOBILE_VP_INDICATORS.filter((vp) => vp.toggleKey && vpConfig[vp.toggleKey]).map((vp) => (
                          <div
                            key={vp.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 8,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.accent}`,
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                              <BarChart3 size={13} color={vp.color} />
                              {vp.name}
                            </span>
                            <button
                              type="button"
                              aria-label={`Remove ${vp.name}`}
                              onClick={() => {
                                if (vp.toggleKey) {
                                  const k = vp.toggleKey;
                                  setVpConfig((prev) => ({ ...prev, [k]: false }));
                                  triggerMobileHaptic('light', hapticsEnabled);
                                }
                              }}
                              style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 6 }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                        {indicators.map((ind) => (
                          <div
                            key={ind.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 8,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.border}`,
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                              <span style={{ width: 8, height: 8, borderRadius: 999, backgroundColor: ind.color || '#38BDF8' }} />
                              {ind.name}
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <button
                                type="button"
                                onClick={() => handleToggleIndicatorVisible(ind.id)}
                                style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer', padding: 3 }}
                              >
                                {ind.enabled ? <Eye size={14} /> : <EyeOff size={14} />}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteIndicator(ind.id)}
                                style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </>
                    )
                  ) : indicatorCatFilter !== 'VolumeProfile' &&
                    indicatorCatFilter !== 'Overlays' &&
                    indicatorCatFilter !== 'Templates' ? (
                    filteredIndicatorTemplates
                      .filter((t) => indicatorCatFilter === 'ALL' || t.category === indicatorCatFilter)
                      .map((tpl) => {
                        const existing = indicators.find((i) => i.typeId === tpl.typeId);
                        const tplLocked =
                          tpl.typeId === 'atr' &&
                          !sharedLicenseManager.checkFeatureAccess('atrIndicator').allowed;
                        return (
                          <button
                            key={tpl.typeId}
                            type="button"
                            data-testid={`mobile-ind-opt-${tpl.typeId}`}
                            onClick={() => {
                              triggerMobileHaptic('light', hapticsEnabled);
                              if (existing) {
                                handleDeleteIndicator(existing.id);
                              } else {
                                handleAddIndicator(tpl);
                              }
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '8px 10px',
                              borderRadius: 8,
                              border: `1px solid ${existing ? P.accent : P.border}`,
                              backgroundColor: existing ? P.accentSoft : P.inputBg,
                              color: P.textStrong,
                              fontSize: 12,
                              fontWeight: 600,
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                              <span style={{ width: 8, height: 8, borderRadius: 999, backgroundColor: tpl.color, flexShrink: 0 }} />
                              <span>{tpl.name}</span>
                            </span>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 999,
                                backgroundColor: tplLocked
                                  ? 'rgba(245,158,11,0.18)'
                                  : existing
                                    ? 'rgba(16,185,129,0.2)'
                                    : P.surfaceAlt,
                                color: tplLocked ? '#F59E0B' : existing ? P.green : P.muted,
                              }}
                            >
                              {tplLocked ? (
                                <>
                                  <Lock size={9} strokeWidth={2.5} />
                                  PRO
                                </>
                              ) : existing ? (
                                'Active ✓'
                              ) : (
                                '+ Add'
                              )}
                            </span>
                          </button>
                        );
                      })
                  ) : null}
                </div>
              </div>
            </>
          )}

          {/* Hoisted Mobile Timeframe Menu Overlay: kept mounted even while Android soft keyboard is open so custom TF input never blurs/dismisses keypad */}
          {!isDesktopWeb && !mobileFullscreen && mobilePrimaryTab === 'chart' && timeframeDropdownOpen && (
            <>
              <div
                data-testid="mobile-timeframe-backdrop"
                onClick={() => setTimeframeDropdownOpen(false)}
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 74,
                  backgroundColor: 'rgba(2, 6, 23, 0.28)',
                }}
              />
              <div
                data-testid="mobile-timeframe-menu"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                style={{
                  position: 'fixed',
                  bottom: mobileKeyboardOpen
                    ? '12px'
                    : 'calc(102px + env(safe-area-inset-bottom, 0px))',
                  left: 8,
                  zIndex: 75,
                  width: 274,
                  maxWidth: 'calc(100vw - 16px)',
                  maxHeight: 'calc(100dvh - 24px)',
                  overflowY: 'auto',
                  padding: 10,
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 -12px 32px rgba(0,0,0,0.52)',
                }}
              >
                {renderTimeframeMenuBody()}
              </div>
            </>
          )}

          {/* TV Pure OLED Ultra-Clean 5-Item Chart Tools Strip: Symbol · Timeframe · Chart Type · Draw · Indicators */}
          {!mobileFullscreen && !mobileKeyboardOpen && mobilePrimaryTab === 'chart' && (
            <div
              data-testid="mobile-chart-tools-strip"
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 4,
                height: 40,
                padding: '0 10px',
                backgroundColor: P.bg,
                borderTop: `1px solid ${P.border}`,
                zIndex: 39,
              }}
            >
              {/* 1. TV-Style Minimal Bottom-Left Symbol Search Trigger */}
              <button
                type="button"
                data-testid="mobile-symbol-btn"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setActiveSheet('none');
                  setTimeframeDropdownOpen(false);
                  setChartTypeDropdownOpen(false);
                  setIndicatorsDropdownOpen(false);
                  setSymbolPickerOpen(true);
                }}
                title="Search Symbol"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 34,
                  padding: '0 6px 0 2px',
                  borderRadius: 9,
                  border: 'none',
                  backgroundColor: 'transparent',
                  color: P.textStrong,
                  fontSize: 12.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  flex: '0 1 auto',
                  minWidth: 84,
                  maxWidth: 152,
                  overflow: 'hidden',
                }}
              >
                <SymbolBrandIcon
                  symbol={activeSymbol.symbol}
                  instrumentId={activeSymbol.id}
                  category={activeSymbol.category}
                  provider={activeSymbol.provider}
                  size={18}
                  ringColor={P.bg}
                />
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    letterSpacing: '-0.01em',
                  }}
                >
                  {activeSymbol.symbol}
                </span>
                <span style={{ fontSize: 9, color: P.muted }}>▾</span>
              </button>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              {/* 2. Timeframe Selector */}
              <button
                type="button"
                data-testid="mobile-timeframe-btn"
                aria-label="Select Timeframe"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setActiveSheet('none');
                  setIndicatorsDropdownOpen(false);
                  setChartTypeDropdownOpen(false);
                  setTimeframeDropdownOpen((o) => !o);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 2,
                  minHeight: 34,
                  padding: '0 8px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: timeframeDropdownOpen ? P.accentSoft : 'transparent',
                  color: timeframeDropdownOpen ? P.accentText : P.accentText,
                  fontSize: 12.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <span>{timeframe}</span>
              </button>

              {/* 3. Chart / Candle Type Selector */}
              <div style={{ position: 'relative', display: 'flex', flexShrink: 0 }}>
                <button
                  type="button"
                  data-testid="mobile-chart-type-btn"
                  aria-label="Chart Type"
                  title={MOBILE_CHART_TYPES.find((c) => c.id === chartType)?.label || 'Candles'}
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setActiveSheet('none');
                    setTimeframeDropdownOpen(false);
                    setIndicatorsDropdownOpen(false);
                    setChartTypeDropdownOpen((o) => !o);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 34,
                    height: 34,
                    borderRadius: 8,
                    border: 'none',
                    backgroundColor: chartTypeDropdownOpen ? P.accentSoft : 'transparent',
                    color: chartTypeDropdownOpen ? P.accentText : P.text,
                    cursor: 'pointer',
                  }}
                >
                  <ChartTypeGlyph type={chartType} size={16} color={chartTypeDropdownOpen ? P.accentText : P.text} />
                </button>

                {chartTypeDropdownOpen && (
                  <>
                    <div
                      onClick={() => setChartTypeDropdownOpen(false)}
                      style={{ position: 'fixed', inset: 0, zIndex: 54 }}
                    />
                    <div
                      data-testid="mobile-chart-type-menu"
                      style={{
                        position: 'absolute',
                        bottom: 'calc(100% + 10px)',
                        left: -48,
                        zIndex: 56,
                        minWidth: 168,
                        padding: 6,
                        borderRadius: 12,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.borderStrong}`,
                        boxShadow: '0 -12px 32px rgba(0,0,0,0.5)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      {MOBILE_CHART_TYPES.map((ct) => {
                        const active = chartType === ct.id;
                        const ctAccess = sharedLicenseManager.checkChartTypeAccess(ct.id, {
                          instrumentId: activeSymbol.id,
                          symbol: activeSymbol.symbol,
                        });
                        const ctLockTier = !ctAccess.allowed
                          ? ctAccess.requiredTier === 'PRO'
                            ? 'PRO'
                            : 'LITE'
                          : null;
                        return (
                          <button
                            key={ct.id}
                            type="button"
                            data-testid={`mobile-ct-opt-${ct.id}`}
                            onClick={() => {
                              triggerMobileHaptic('light', hapticsEnabled);
                              setChartType(ct.id);
                              setChartTypeDropdownOpen(false);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 9,
                              padding: '7px 10px',
                              borderRadius: 8,
                              border: 'none',
                              backgroundColor: active ? P.accentSoft : 'transparent',
                              color: active ? P.accentText : P.text,
                              fontSize: 12,
                              fontWeight: active ? 700 : 600,
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <ChartTypeGlyph type={ct.id} size={15} color={active ? P.accentText : P.text} />
                            <span>{ct.label}</span>
                            {ctLockTier && (
                              <span
                                style={{
                                  marginLeft: 'auto',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 2,
                                  fontSize: 9,
                                  fontWeight: 800,
                                  padding: '1px 5px',
                                  borderRadius: 4,
                                  background:
                                    ctLockTier === 'PRO'
                                      ? 'rgba(245,158,11,0.18)'
                                      : 'rgba(56,189,248,0.18)',
                                  color: ctLockTier === 'PRO' ? '#F59E0B' : '#38BDF8',
                                }}
                              >
                                <Lock size={8} strokeWidth={2.5} />
                                {ctLockTier}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>

              {/* 4. Draw Tools (Moved cleanly between Chart Type & Indicators; Object Tree lives inside!) */}
              <button
                type="button"
                data-testid="mobile-nav-draw"
                aria-label="Draw Tools & Object Tree"
                title="Draw Tools & Object Tree"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setIndicatorsDropdownOpen(false);
                  setTimeframeDropdownOpen(false);
                  setChartTypeDropdownOpen(false);
                  setActiveSheet((prev) => (prev === 'draw' ? 'none' : 'draw'));
                }}
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 34,
                  height: 34,
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: activeSheet === 'draw' ? P.accentSoft : 'transparent',
                  color: activeSheet === 'draw' ? P.accentText : P.text,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <Pencil size={15} />
                {symbolDrawings.length > 0 && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 4,
                      right: 4,
                      width: 5.5,
                      height: 5.5,
                      borderRadius: 999,
                      backgroundColor: P.accent,
                    }}
                  />
                )}
              </button>

              {/* 5. Indicators & Volume Profile */}
              <button
                type="button"
                data-testid="mobile-nav-indicators"
                aria-label="Indicators"
                title="Indicators & Volume Profile"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setActiveSheet('none');
                  setTimeframeDropdownOpen(false);
                  setChartTypeDropdownOpen(false);
                  setIndicatorsDropdownOpen((o) => !o);
                }}
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  minWidth: 34,
                  height: 34,
                  padding: '0 7px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: indicatorsDropdownOpen || enabledIndicatorCount > 0 ? P.accentSoft : 'transparent',
                  color: indicatorsDropdownOpen || enabledIndicatorCount > 0 ? P.accentText : P.text,
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <SlidersHorizontal size={15} color={indicatorsDropdownOpen || enabledIndicatorCount > 0 ? P.accentText : P.text} />
                {enabledIndicatorCount > 0 && (
                  <span style={{ lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{enabledIndicatorCount}</span>
                )}
              </button>
              </div>
            </div>
          )}

          {/* Primary Bottom Navigation: TV Pure OLED Minimal Bar on Chart · Floating Glass Capsule Dock on Watchlist/Tabs */}
          {!mobileFullscreen && !mobileKeyboardOpen && (() => {
            const isFloatingCapsule = mobilePrimaryTab !== 'chart';
            return (
            <nav
              data-testid="mobile-tv-tabbar"
              style={
                isFloatingCapsule
                  ? {
                      position: 'fixed',
                      left: 10,
                      right: 10,
                      bottom: 'calc(10px + env(safe-area-inset-bottom, 0px))',
                      display: 'grid',
                      gridTemplateColumns: 'repeat(6, 1fr)',
                      gap: 2,
                      padding: 4,
                      borderRadius: 28,
                      backgroundColor: isLight
                        ? 'rgba(255, 255, 255, 0.92)'
                        : 'rgba(20, 22, 28, 0.92)',
                      backdropFilter: 'blur(20px)',
                      WebkitBackdropFilter: 'blur(20px)',
                      border: `1px solid ${P.borderStrong}`,
                      boxShadow: isLight
                        ? '0 10px 28px rgba(15, 23, 42, 0.14)'
                        : '0 14px 36px rgba(0, 0, 0, 0.56)',
                      zIndex: 40,
                    }
                  : {
                      display: 'grid',
                      gridTemplateColumns: 'repeat(6, 1fr)',
                      gap: 2,
                      padding: '2px 4px',
                      backgroundColor: P.bg,
                      borderTop: `1px solid ${P.border}`,
                      paddingBottom: 'calc(3px + env(safe-area-inset-bottom, 0px))',
                      zIndex: 40,
                    }
              }
            >
              {(
                [
                  { id: 'watchlist', label: 'Watchlist', icon: List, badge: 0 },
                  { id: 'chart', label: 'Chart', icon: Activity, badge: 0 },
                  { id: 'options', label: 'Options', icon: Layers, badge: 0 },
                  { id: 'scanner', label: 'Scanner', icon: Flame, badge: 0 },
                  { id: 'trade', label: 'Trade', icon: Briefcase, badge: paperPositions.length },
                  { id: 'menu', label: 'Menu', icon: Menu, badge: allowSelfUpdate && mobileAppUpdate?.status === 'update-available' ? 1 : 0 },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = mobilePrimaryTab === tab.id;
                const activeCapsuleBg = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.10)';
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`mobile-tab-${tab.id}`}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setActiveSheet('none');
                      setIndicatorsDropdownOpen(false);
                      setTimeframeDropdownOpen(false);
                      setChartTypeDropdownOpen(false);
                      setSymbolPickerOpen(false);
                      setMobilePrimaryTab(tab.id);
                    }}
                    style={{
                      position: 'relative',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 2.5,
                      minHeight: isFloatingCapsule ? 48 : 44,
                      padding: '5px 2px',
                      border: 'none',
                      borderRadius: isFloatingCapsule ? 23 : 10,
                      backgroundColor: active
                        ? isFloatingCapsule
                          ? activeCapsuleBg
                          : 'transparent'
                        : 'transparent',
                      color: active ? (isFloatingCapsule ? P.textStrong : P.textStrong) : P.muted,
                      fontSize: 9.5,
                      fontWeight: active ? 700 : 500,
                      transition: 'background-color 140ms ease, color 140ms ease',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon
                      size={17}
                      color={active ? (isFloatingCapsule ? P.textStrong : P.accentText) : P.muted}
                      strokeWidth={active ? 2.2 : 1.85}
                    />
                    <span style={{ letterSpacing: '0.01em' }}>{tab.label}</span>
                    {tab.badge > 0 && (
                      <span
                        style={{
                          position: 'absolute',
                          top: 3,
                          right: '16%',
                          minWidth: 15,
                          height: 15,
                          padding: '0 4px',
                          borderRadius: 999,
                          backgroundColor: P.accent,
                          color: '#FFFFFF',
                          fontSize: 9.5,
                          fontWeight: 800,
                          display: 'grid',
                          placeItems: 'center',
                        }}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            );
          })()}
        </>
      )}
    </>
  );
};
