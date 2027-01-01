import React from 'react';
import {
  Bell,
  Cloud,
  History,
  Maximize2,
  Moon,
  PanelRight,
  Search,
  Share2,
  SlidersHorizontal,
  Sun,
  WifiOff,
} from 'lucide-react';
import { clearFailedQuoteCache } from '../mobileMarketFeed';
import { triggerMobileHaptic } from '../mobileNativeBridge';
import { SymbolBrandIcon } from '../../components/common/SymbolBrandIcon';
import { resolveConnectedBrokerLabelForInstrument } from '../../services/byoFeedPolicy';
import { ChartTypeGlyph, MOBILE_CHART_TYPES } from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export const MobileTopHeaderBar: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const {
    timeframe,
    chartType,
    setChartType,
    setAppTheme,
    mobileFullscreen,
    isDesktopWeb,
    rightDockOpen,
    setRightDockOpen,
    setIndicatorsModalOpen,
    setCloudModalOpen,
    mobilePrimaryTab,
    hapticsEnabled,
    backfillingHistory,
    hasMoreHistory,
    setFeedError,
    isOnline,
    setIsOnline,
    setOnlineReconnectTick,
    setSymbolPickerOpen,
    timeframeDropdownOpen,
    setTimeframeDropdownOpen,
    sharingChart,
    chartTypeDropdownOpen,
    setChartTypeDropdownOpen,
    setIndicatorsDropdownOpen,
    activeSheet,
    setActiveSheet,
    activeAlertsForSymbol,
    cloudState,
    controllerRef,
    livePriceSpanRef,
    liveTickDotRef,
    activeSymbol,
    isMarketOpen,
    isLight,
    P,
    loadOlderHistory,
    handleToggleMobileFullscreen,
    displayPrice,
    barDeltaPct,
    isBullBar,
    enabledIndicatorCount,
    handleShareChart,
    renderTimeframeMenuBody,
  } = ctx;
  return (
    <>
      {/* ==================== TOP HEADER BAR (Desktop Pro Toolbar / Mobile Compact Bar) ==================== */}
      {(isDesktopWeb || (!mobileFullscreen && mobilePrimaryTab === 'chart')) && (
      <header
        data-testid={isDesktopWeb ? 'web-desktop-shell' : 'web-mobile-header'}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: isDesktopWeb ? 8 : 6,
          padding: isDesktopWeb ? '0 10px' : '4px 10px',
          paddingTop: isDesktopWeb ? 0 : 'calc(4px + env(safe-area-inset-top, 0px))',
          height: isDesktopWeb ? 44 : 'auto',
          minHeight: isDesktopWeb ? 44 : 40,
          backgroundColor: isDesktopWeb ? P.surface : P.bg,
          borderBottom: `1px solid ${P.border}`,
          flexWrap: 'nowrap',
          zIndex: 30,
        }}
      >
        {/* Brand Logo (Desktop Web) */}
        {isDesktopWeb && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              paddingRight: 8,
              borderRight: `1px solid ${P.border}`,
              flexShrink: 0,
            }}
          >
            <img
              src="./brand-emblem.png"
              alt="TradingIceberg"
              width={24}
              height={24}
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                objectFit: 'cover',
                boxShadow: '0 2px 8px rgba(56,189,248,0.28)',
              }}
            />
            <span style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong, letterSpacing: '-0.02em' }}>
              Trading<span style={{ color: isLight ? '#0284C7' : '#38BDF8' }}>Iceberg</span>
            </span>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                backgroundColor: P.accentSoft,
                color: P.accentText,
                letterSpacing: '0.04em',
              }}
            >
              WEB
            </span>
          </div>
        )}

        {/* Symbol Picker Button (Desktop Web Top Bar only — moved to Bottom-Left Chart Tools Strip on Mobile!) */}
        {isDesktopWeb && (
        <button
          type="button"
          data-testid="mobile-symbol-btn"
          onClick={() => setSymbolPickerOpen(true)}
          title="Search Symbol (Ctrl+K)"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '5px 10px',
            borderRadius: 7,
            border: `1px solid ${P.borderStrong}`,
            backgroundColor: P.surfaceAlt,
            color: P.textStrong,
            fontSize: 12.5,
            fontWeight: 800,
            cursor: 'pointer',
            flexShrink: 0,
            overflow: 'hidden',
          }}
        >
          <Search size={13} color={P.infoIcon} style={{ flexShrink: 0 }} />
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {activeSymbol.symbol}
          </span>
          <span style={{ fontSize: 10, color: P.muted, fontWeight: 600 }}>
            {activeSymbol.category}
          </span>
        </button>
        )}

        {/* Timeframe Compact Dropdown (Desktop Web Top Bar — shifted to Bottom Bar on Mobile!) */}
        {isDesktopWeb && (
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            data-testid="mobile-timeframe-btn"
            aria-label="Select Timeframe"
            onClick={() => {
              setTimeframeDropdownOpen((o) => !o);
              setChartTypeDropdownOpen(false);
              setIndicatorsDropdownOpen(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '5px 9px',
              borderRadius: 7,
              border: `1px solid ${timeframeDropdownOpen ? P.accent : P.borderStrong}`,
              backgroundColor: timeframeDropdownOpen ? P.accentSoft : P.surfaceAlt,
              color: timeframeDropdownOpen ? P.accentText : P.textStrong,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <span>{timeframe}</span>
            <span style={{ fontSize: 9, opacity: 0.75 }}>▾</span>
          </button>

          {timeframeDropdownOpen && (
            <>
              <div
                onClick={() => setTimeframeDropdownOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 54 }}
              />
              <div
                data-testid="mobile-timeframe-menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  zIndex: 55,
                  width: 274,
                  padding: 9,
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 14px 36px rgba(0,0,0,0.48)',
                }}
              >
                {renderTimeframeMenuBody()}
              </div>
            </>
          )}
        </div>
        )}

        {/* Chart / Candle Type Icon Button + Dropdown (Desktop Web Top Bar — shifted to Bottom Bar on Mobile!) */}
        {isDesktopWeb && (
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            data-testid="mobile-chart-type-btn"
            aria-label="Chart Type"
            title={MOBILE_CHART_TYPES.find((c) => c.id === chartType)?.label || 'Candles'}
            onClick={() => {
              setChartTypeDropdownOpen((o) => !o);
              setTimeframeDropdownOpen(false);
              setIndicatorsDropdownOpen(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              padding: '5px 8px',
              borderRadius: 7,
              border: `1px solid ${chartTypeDropdownOpen ? P.accent : P.borderStrong}`,
              backgroundColor: chartTypeDropdownOpen ? P.accentSoft : P.surfaceAlt,
              color: P.textStrong,
              cursor: 'pointer',
            }}
          >
            <ChartTypeGlyph type={chartType} size={15} color={P.textStrong} />
            <span style={{ fontSize: 9, opacity: 0.75 }}>▾</span>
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
                  top: 'calc(100% + 6px)',
                  left: 0,
                  zIndex: 55,
                  minWidth: 168,
                  padding: 6,
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 14px 36px rgba(0,0,0,0.48)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                {MOBILE_CHART_TYPES.map((ct) => {
                  const active = chartType === ct.id;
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
                        borderRadius: 7,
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
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        )}

        {/* Mobile Indicators & Timeframe moved cleanly to Bottom Chart Bar */}

        {/* Desktop Pro Action Controls: Indicators · Load History · Fit View · Theme */}
        {isDesktopWeb && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              paddingLeft: 8,
              borderLeft: `1px solid ${P.border}`,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              data-testid="web-indicators-btn"
              onClick={() => setIndicatorsModalOpen(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <SlidersHorizontal size={12} color="#38BDF8" />
              <span>Indicators</span>
              {enabledIndicatorCount > 0 && (
                <span
                  style={{
                    fontSize: 10,
                    padding: '0 5px',
                    borderRadius: 999,
                    backgroundColor: P.accentSoft,
                    color: P.accentText,
                    fontWeight: 700,
                  }}
                >
                  {enabledIndicatorCount}
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="web-load-history-btn"
              disabled={backfillingHistory || !hasMoreHistory}
              onClick={() => void loadOlderHistory()}
              title={
                hasMoreHistory
                  ? 'Load 500 older historical candles (also auto-loads as you scroll left)'
                  : 'All available historical candles loaded'
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: hasMoreHistory ? P.text : P.muted,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: backfillingHistory || !hasMoreHistory ? 'default' : 'pointer',
                opacity: hasMoreHistory ? 1 : 0.6,
              }}
            >
              <History size={12} color={backfillingHistory ? '#FBBF24' : '#38BDF8'} />
              <span>{backfillingHistory ? 'Loading...' : hasMoreHistory ? '+History' : 'Full History'}</span>
            </button>

            <button
              type="button"
              onClick={() => controllerRef.current?.fitContent()}
              title="Reset / Fit Chart View"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.muted,
                cursor: 'pointer',
              }}
            >
              <Maximize2 size={13} />
            </button>

            <button
              type="button"
              data-testid="web-share-chart-btn"
              disabled={sharingChart}
              onClick={() => void handleShareChart()}
              title="Share / Download Chart Snapshot with Levels"
              aria-label="Share Chart"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                cursor: sharingChart ? 'wait' : 'pointer',
                opacity: sharingChart ? 0.6 : 1,
              }}
            >
              <Share2 size={13} />
            </button>

            <button
              type="button"
              data-testid="web-theme-toggle-btn"
              onClick={() => setAppTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              title={`Switch to ${isLight ? 'Dark' : 'Light'} Theme`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: isLight ? '#D97706' : '#FBBF24',
                cursor: 'pointer',
              }}
            >
              {isLight ? <Moon size={13} /> : <Sun size={13} />}
            </button>
          </div>
        )}

        {/* Mobile TV Pure OLED Compact Ticker + Broker + Price Strip */}
        {!isDesktopWeb && (() => {
          const connectedBrokerName = resolveConnectedBrokerLabelForInstrument(
            activeSymbol.id,
            activeSymbol.symbol,
            activeSymbol.provider,
          );
          const showLivePriceColor = isOnline && isMarketOpen;
          const headerPriceColor = !showLivePriceColor ? P.muted : isBullBar ? P.green : P.red;
          return (
            <div
              style={{
                flex: 1,
                minWidth: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <button
                type="button"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setSymbolPickerOpen(true);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  minWidth: 0,
                  textAlign: 'left',
                }}
              >
                <SymbolBrandIcon
                  symbol={activeSymbol.symbol}
                  instrumentId={activeSymbol.id}
                  category={activeSymbol.category}
                  provider={activeSymbol.provider}
                  size={22}
                  ringColor={P.bg}
                />
                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 800,
                        color: P.textStrong,
                        letterSpacing: '-0.02em',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {activeSymbol.symbol}
                    </span>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: P.muted,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      · {timeframe}
                      {connectedBrokerName ? ` · ${connectedBrokerName}` : ''}
                    </span>
                  </div>
                  {displayPrice !== null && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      <span
                        ref={liveTickDotRef}
                        data-testid="mobile-header-price-dot"
                        aria-hidden="true"
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 999,
                          backgroundColor: !showLivePriceColor ? '#64748B' : isBullBar ? P.green : P.red,
                          transition: 'background-color 120ms ease',
                          flexShrink: 0,
                        }}
                      />
                      <span
                        ref={livePriceSpanRef}
                        data-testid="mobile-header-price"
                        style={{
                          fontSize: 12.5,
                          fontWeight: 700,
                          color: headerPriceColor,
                          fontVariantNumeric: 'tabular-nums',
                          lineHeight: 1.15,
                        }}
                      >
                        {displayPrice.toFixed(activeSymbol.pricePrecision)}
                      </span>
                      {!isMarketOpen && (
                        <span
                          data-testid="mobile-market-closed-badge"
                          style={{
                            fontSize: 8.5,
                            fontWeight: 800,
                            letterSpacing: '0.03em',
                            padding: '1px 4px',
                            borderRadius: 4,
                            backgroundColor: isLight ? '#E2E8F0' : 'rgba(100, 116, 139, 0.22)',
                            color: isLight ? '#475569' : '#94A3B8',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          CLOSED
                        </span>
                      )}
                      {barDeltaPct !== null && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: headerPriceColor,
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {barDeltaPct >= 0 ? '+' : ''}
                          {barDeltaPct.toFixed(2)}%
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </button>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                {mobilePrimaryTab === 'chart' && (
                  <button
                    type="button"
                    data-testid="mobile-nav-alerts"
                    title="Price Alerts"
                    aria-label="Price Alerts"
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setIndicatorsDropdownOpen(false);
                      setTimeframeDropdownOpen(false);
                      setChartTypeDropdownOpen(false);
                      setActiveSheet((prev) => (prev === 'alerts' ? 'none' : 'alerts'));
                    }}
                    style={{
                      position: 'relative',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      border: 'none',
                      backgroundColor: activeSheet === 'alerts' ? P.accentSoft : 'transparent',
                      color: activeSheet === 'alerts' ? P.accentText : activeAlertsForSymbol.length > 0 ? '#F59E0B' : P.muted,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    <Bell size={15} />
                    {activeAlertsForSymbol.length > 0 && (
                      <span
                        aria-hidden="true"
                        style={{
                          position: 'absolute',
                          top: 5,
                          right: 5,
                          width: 5.5,
                          height: 5.5,
                          borderRadius: 999,
                          backgroundColor: '#F59E0B',
                        }}
                      />
                    )}
                  </button>
                )}

                {mobilePrimaryTab === 'chart' && (
                  <button
                    type="button"
                    data-testid="mobile-header-share-btn"
                    title="Share Chart with Levels"
                    aria-label="Share Chart"
                    disabled={sharingChart}
                    onClick={() => void handleShareChart()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      border: 'none',
                      backgroundColor: 'transparent',
                      color: P.muted,
                      cursor: sharingChart ? 'wait' : 'pointer',
                      opacity: sharingChart ? 0.6 : 1,
                      flexShrink: 0,
                    }}
                  >
                    <Share2 size={15} />
                  </button>
                )}

                <button
                  type="button"
                  data-testid="mobile-header-fullscreen-btn"
                  title="Landscape Fullscreen Chart"
                  aria-label="Landscape Fullscreen Chart"
                  onClick={handleToggleMobileFullscreen}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: P.muted,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <Maximize2 size={15} />
                </button>
              </div>
            </div>
          );
        })()}

        {/* Right Side (Desktop Web Only) */}
        {isDesktopWeb && (
        <div
          style={{
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 7,
            flexShrink: 0,
            minWidth: 0,
          }}
        >
          {displayPrice !== null && (() => {
            const showLivePriceColor = isOnline && isMarketOpen;
            const headerPriceColor = !showLivePriceColor ? P.muted : isBullBar ? P.green : P.red;
            return (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span
                  ref={liveTickDotRef}
                  data-testid="mobile-header-price-dot"
                  aria-hidden="true"
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    backgroundColor: !showLivePriceColor ? '#64748B' : isBullBar ? P.green : P.red,
                    boxShadow: !showLivePriceColor
                      ? 'none'
                      : isBullBar
                        ? '0 0 7px rgba(16,185,129,0.75)'
                        : '0 0 7px rgba(244,63,94,0.75)',
                    transition: 'background-color 120ms ease, box-shadow 120ms ease',
                    flexShrink: 0,
                  }}
                />
                <span
                  ref={livePriceSpanRef}
                  data-testid="mobile-header-price"
                  style={{
                    fontSize: 13,
                    fontWeight: 800,
                    color: headerPriceColor,
                    textShadow: 'none',
                    fontVariantNumeric: 'tabular-nums',
                    transition: 'color 90ms ease',
                  }}
                >
                  {displayPrice.toFixed(activeSymbol.pricePrecision)}
                </span>
                {!isMarketOpen && (
                  <span
                    data-testid="mobile-market-closed-badge"
                    style={{
                      fontSize: 9,
                      fontWeight: 800,
                      letterSpacing: '0.03em',
                      padding: '1.5px 5px',
                      borderRadius: 4,
                      backgroundColor: isLight ? '#E2E8F0' : 'rgba(100, 116, 139, 0.24)',
                      color: isLight ? '#475569' : '#94A3B8',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    CLOSED
                  </span>
                )}
                {barDeltaPct !== null && (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: headerPriceColor,
                      fontVariantNumeric: 'tabular-nums',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {barDeltaPct >= 0 ? '+' : ''}
                    {barDeltaPct.toFixed(2)}%
                  </span>
                )}
              </div>
            );
          })()}

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, marginLeft: 'auto' }}>
            <button
              type="button"
              data-testid="mobile-cloud-badge"
              onClick={() => setCloudModalOpen((o) => !o)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 10px',
                borderRadius: 999,
                border: `1px solid ${cloudState.user ? 'rgba(16,185,129,0.5)' : P.borderStrong}`,
                backgroundColor: cloudState.user
                  ? isLight
                    ? '#ECFDF5'
                    : 'rgba(16,185,129,0.14)'
                  : P.surfaceAlt,
                color: cloudState.user ? (isLight ? '#047857' : '#6EE7B7') : P.muted,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Cloud size={12} />
              <span>
                {cloudState.user
                  ? cloudState.user.displayName || 'Synced'
                  : 'Sign In · Sync'}
              </span>
            </button>

            <button
              type="button"
              data-testid="web-toggle-dock-btn"
              onClick={() => setRightDockOpen((o) => !o)}
              title={rightDockOpen ? 'Collapse Right Watchlist Dock' : 'Expand Right Watchlist Dock'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${rightDockOpen ? P.accent : P.borderStrong}`,
                backgroundColor: rightDockOpen ? P.accentSoft : P.surfaceAlt,
                color: rightDockOpen ? P.accentText : P.muted,
                cursor: 'pointer',
              }}
            >
              <PanelRight size={14} />
            </button>
          </div>
        </div>
        )}
      </header>
      )}

      {/* Offline / No Internet Connection Banner */}
      {!isOnline && (
        <div
          data-testid="mobile-offline-banner"
          role="status"
          aria-live="assertive"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 7,
            padding: '6px 12px',
            backgroundColor: 'rgba(239, 68, 68, 0.16)',
            borderBottom: '1px solid rgba(239, 68, 68, 0.42)',
            color: isLight ? '#B91C1C' : '#FCA5A5',
            fontSize: 11.5,
            fontWeight: 700,
            letterSpacing: '0.01em',
            flexShrink: 0,
            zIndex: 35,
          }}
        >
          <WifiOff size={13} aria-hidden="true" />
          <span>No internet connection · Showing cached data</span>
          <button
            type="button"
            data-testid="mobile-offline-retry-btn"
            onClick={() => {
              clearFailedQuoteCache();
              if (typeof navigator === 'undefined' || navigator.onLine !== false) {
                setIsOnline(true);
                setFeedError(null);
              }
              setOnlineReconnectTick((t) => t + 1);
            }}
            style={{
              marginLeft: 4,
              padding: '2px 8px',
              borderRadius: 6,
              border: '1px solid rgba(239, 68, 68, 0.5)',
              backgroundColor: 'rgba(239, 68, 68, 0.16)',
              color: isLight ? '#991B1B' : '#FECACA',
              fontSize: 10.5,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      )}
    </>
  );
};
