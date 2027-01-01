import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FlaskConical,
  Play,
  Plug,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CandlestickChartController } from '../../../chart-engine';
import type {
  Timeframe,
  ChartSettings,
  Instrument,
  ChartType,
} from '../../../types/market';
import { isSecondsTimeframe } from '../../../utils/timeframe';
import {
  getConnectedBrokersSummary,
  hasAnyConnectedDataBroker,
  isInstrumentAuthorizedForData,
  subscribeByoAuthPolicy,
} from '../../../services/byoFeedPolicy';
import {
  isSimulationModeActive,
  subscribeSimulationMode,
} from '../../../services/simulationFeedEngine';
import {
  ensureAuthorizedInstrumentForConnectedBroker,
  enterSimulationMode,
  exitSimulationMode,
} from '../../../services/simulationModeController';
import { useAppStore } from '../../../store/useAppStore';

export interface ChartEmptyStateAndNavProps {
  validCandleCount: number;
  isLoadingCandles: boolean;
  selectedSymbol: string;
  activeTimeframe: Timeframe;
  activeChartType: ChartType;
  candleLoadError: string | null;
  activeInstrument: Instrument | undefined;
  isOptionSymbol: boolean;
  effectivePrecision: number;
  pipSize: number;
  chartSettings: ChartSettings;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  handleResetChartView: (anchor: { timeSec: number; x: number } | null, source: string) => Promise<void>;
  /** When true, suppresses the floating chart-top banner because the app renders the non-overlapping top strip above the workspace. */
  hideTopBanner?: boolean;
}

export const ChartEmptyStateAndNav: React.FC<ChartEmptyStateAndNavProps> = ({
  validCandleCount,
  isLoadingCandles,
  selectedSymbol,
  activeTimeframe,
  activeChartType,
  candleLoadError,
  activeInstrument,
  isOptionSymbol,
  effectivePrecision,
  pipSize,
  chartSettings,
  controllerRef,
  handleResetChartView,
  hideTopBanner = false,
}) => {
  const [simActive, setSimActive] = useState<boolean>(() => isSimulationModeActive());
  const [, setAuthVersion] = useState(0);
  const appTheme = useAppStore((s) => s.appTheme);
  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const isLightTheme = appTheme === 'light';
  const isCompactMultiPane = multiChartLayout !== '1x';

  useEffect(() => {
    setSimActive(isSimulationModeActive());
    const unsubSim = subscribeSimulationMode((next) => setSimActive(next));
    const unsubAuth = subscribeByoAuthPolicy(() => setAuthVersion((v) => v + 1));
    return () => {
      unsubSim();
      unsubAuth();
    };
  }, []);

  const isAuthorized = isInstrumentAuthorizedForData(
    activeInstrument?.id,
    selectedSymbol,
    activeInstrument?.dataProvider,
  );
  const showByoOnboardingCtas = !simActive && !isAuthorized && !isLoadingCandles;
  const anyBrokerConnected = !simActive && !isAuthorized && hasAnyConnectedDataBroker();
  const connectedBrokerSummary = anyBrokerConnected ? getConnectedBrokersSummary() : null;
  const primaryConnectedBrokerName = connectedBrokerSummary?.names[0] || 'Connected Broker';

  return (
    <>
      {simActive && !hideTopBanner && (
        <div
          style={{
            position: 'absolute',
            top: 8,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 18,
            pointerEvents: 'none',
            maxWidth: 'calc(100% - 32px)',
          }}
        >
          <div
            data-testid="simulation-mode-banner"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            style={{
              pointerEvents: 'auto',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              maxWidth: '100%',
              padding: '4px 10px 4px 11px',
              borderRadius: 999,
              background: 'rgba(180, 83, 9, 0.94)',
              border: '1px solid rgba(251, 191, 36, 0.72)',
              boxShadow: '0 4px 16px rgba(0, 0, 0, 0.34)',
              color: '#FFFBEB',
              fontSize: 11.5,
              fontWeight: 600,
              letterSpacing: '0.015em',
              whiteSpace: 'nowrap',
            }}
          >
            <FlaskConical size={13} color="#FDE68A" aria-hidden="true" style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>Simulated Mode ON</span>
            <span aria-hidden="true" style={{ opacity: 0.7 }}>{' · '}</span>
            <button
              type="button"
              data-testid="sim-banner-connect-broker"
              onClick={() => useAppStore.getState().openBrokerConnectPanel()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 9px',
                borderRadius: 999,
                border: '1px solid rgba(254, 243, 199, 0.55)',
                background: 'rgba(15, 23, 42, 0.45)',
                color: '#FEF3C7',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Plug size={11} aria-hidden="true" />
              <span>{isCompactMultiPane ? 'Connect Broker' : 'Connect Broker for Live Data'}</span>
            </button>
            <button
              type="button"
              data-testid="sim-banner-exit"
              aria-label="Exit Simulation Mode"
              title="Exit Simulation Mode"
              onClick={() => exitSimulationMode({ manual: true })}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '2px 7px',
                borderRadius: 999,
                border: '1px solid rgba(254, 243, 199, 0.4)',
                background: 'rgba(120, 53, 15, 0.7)',
                color: '#FFFFFF',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <X size={11} aria-hidden="true" />
              <span>Exit</span>
            </button>
          </div>
        </div>
      )}

      {validCandleCount === 0 && !isLoadingCandles && (
        <div
          data-testid="chart-empty-state"
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            padding: 24,
          }}
        >
          <div className="placeholder-card" style={{ pointerEvents: 'auto' }}>
            <div className="placeholder-title" data-testid="empty-state-title">
              {isLoadingCandles
                ? `Loading ${selectedSymbol} (${activeTimeframe})…`
                : !simActive && !isAuthorized
                  ? anyBrokerConnected
                    ? `${selectedSymbol || 'This chart'} uses another broker`
                    : 'Connect Your Broker to Stream Live Data'
                  : isSecondsTimeframe(activeTimeframe)
                    ? `Waiting for Live ${activeTimeframe} Trades`
                    : candleLoadError && /rate-limit cooldown|cooling down|429/i.test(candleLoadError)
                      ? `Syncing ${selectedSymbol} History…`
                      : `Waiting for ${selectedSymbol} Market History`}
            </div>
            <p className="placeholder-desc" data-testid="empty-state-description">
              {isLoadingCandles
                ? `Hydrating local DuckDB & Parquet storage for ${selectedSymbol} (${activeTimeframe})…`
                : !simActive && !isAuthorized
                  ? anyBrokerConnected
                    ? `Your ${connectedBrokerSummary?.names.join(', ') || 'personal broker'} account is connected. Open a chart from your connected broker or link an additional broker for ${selectedSymbol || 'this symbol'}.`
                    : `TradingIceberg streams market data strictly from your own connected broker (MT5 EA, cTrader Open API, Indian Brokers, or Crypto Exchange API Key). Open Broker Hub to connect a data feed for ${selectedSymbol || 'this chart'}.`
                  : isSecondsTimeframe(activeTimeframe)
                    ? `Connected live broker stream for ${selectedSymbol} builds ${activeTimeframe} candles in real time as trades execute.`
                    : `No cached OHLCV candles yet for ${selectedSymbol} (${activeTimeframe}). Candles stream directly from your connected broker — zero unauthorized public feeds are used.`}
            </p>

            {showByoOnboardingCtas && (
              <div
                data-testid="empty-state-dual-cta"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  marginBottom: 16,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 8,
                    alignItems: 'center',
                  }}
                >
                  {anyBrokerConnected ? (
                    <>
                      <button
                        type="button"
                        data-testid="empty-cta-open-connected-broker"
                        onClick={() => ensureAuthorizedInstrumentForConnectedBroker()}
                        style={{
                          flex: '1 1 180px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 7,
                          height: 36,
                          padding: '0 14px',
                          borderRadius: 6,
                          border: 'none',
                          background: 'var(--accent-primary, #2962FF)',
                          color: '#FFFFFF',
                          fontSize: 12.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        <Play size={13} aria-hidden="true" />
                        <span>Open {primaryConnectedBrokerName} Chart</span>
                      </button>
                      <button
                        type="button"
                        data-testid="empty-cta-connect-broker"
                        onClick={() => useAppStore.getState().openBrokerConnectPanel()}
                        style={{
                          flex: '1 1 175px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 7,
                          height: 36,
                          padding: '0 14px',
                          borderRadius: 6,
                          border: '1px solid var(--border-primary)',
                          background: 'transparent',
                          color: 'var(--text-primary)',
                          fontSize: 12.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        <Plug size={14} aria-hidden="true" />
                        <span>Connect Another Broker</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid="empty-cta-connect-broker"
                        onClick={() => useAppStore.getState().openBrokerConnectPanel()}
                        style={{
                          flex: '1 1 180px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 7,
                          height: 36,
                          padding: '0 14px',
                          borderRadius: 6,
                          border: 'none',
                          background: 'var(--accent-primary, #2962FF)',
                          color: '#FFFFFF',
                          fontSize: 12.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        <Plug size={14} aria-hidden="true" />
                        <span>Connect Your Broker</span>
                      </button>
                      <button
                        type="button"
                        data-testid="empty-cta-try-simulation"
                        onClick={() => enterSimulationMode()}
                        style={{
                          flex: '1 1 175px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 7,
                          height: 36,
                          padding: '0 14px',
                          borderRadius: 6,
                          border: isLightTheme
                            ? '1px solid rgba(180, 83, 9, 0.55)'
                            : '1px solid rgba(245, 158, 11, 0.55)',
                          background: isLightTheme
                            ? 'rgba(245, 158, 11, 0.16)'
                            : 'rgba(245, 158, 11, 0.14)',
                          color: isLightTheme ? '#92400E' : '#FCD34D',
                          fontSize: 12.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        <Play size={13} aria-hidden="true" />
                        <span>Try Simulation Mode</span>
                      </button>
                    </>
                  )}
                </div>
                {!anyBrokerConnected && (
                  <div
                    style={{
                      fontSize: 10.5,
                      lineHeight: 1.45,
                      color: 'var(--text-secondary)',
                      opacity: 0.9,
                    }}
                  >
                    Simulation Mode uses 100% synthetic local data (not real exchange prices) so you can test live candles, Footprint, DOM, Liquidity Radar &amp; Paper Trading right away.
                  </div>
                )}
              </div>
            )}

            <div className="placeholder-specs">
              <div className="spec-box">
                <span className="spec-label">ACTIVE SYMBOL</span>
                <span className="spec-value" data-testid="empty-state-symbol">
                  {selectedSymbol}
                </span>
              </div>
              <div className="spec-box">
                <span className="spec-label">CATEGORY / PROVIDER</span>
                <span className="spec-value">
                  {simActive
                    ? 'SIMULATION (SYNTHETIC)'
                    : activeInstrument
                      ? `${activeInstrument.assetCategory} (${activeInstrument.dataProvider})`
                      : isOptionSymbol
                        ? 'OPTIONS (DERIVATIVE)'
                        : 'OFFLINE_CATALOG'}
                </span>
              </div>
              <div className="spec-box">
                <span className="spec-label">SELECTED TIMEFRAME</span>
                <span className="spec-value" data-testid="empty-state-timeframe">
                  {activeTimeframe} · {activeChartType}
                </span>
              </div>
              <div className="spec-box">
                <span className="spec-label">STORED BARS / PRECISION</span>
                <span className="spec-value">
                  0 bars ({effectivePrecision} dec · pip {pipSize})
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {chartSettings.navButtonsVisibility !== 'hidden' && (
        <div
          className={`chart-nav-buttons ${
            chartSettings.navButtonsVisibility === 'hover' ? 'chart-nav-buttons--hover' : 'chart-nav-buttons--always'
          }`}
          data-testid="chart-nav-buttons"
        >
          <button
            type="button"
            title="Zoom Out"
            aria-label="Zoom Out"
            data-testid="chart-nav-zoom-out"
            onClick={() => controllerRef.current?.zoomOut()}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            title="Zoom In"
            aria-label="Zoom In"
            data-testid="chart-nav-zoom-in"
            onClick={() => controllerRef.current?.zoomIn()}
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            title="Scroll Left"
            aria-label="Scroll Left"
            data-testid="chart-nav-pan-left"
            onClick={() => controllerRef.current?.panByPixels(-120)}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            title="Scroll Right"
            aria-label="Scroll Right"
            data-testid="chart-nav-pan-right"
            onClick={() => controllerRef.current?.panByPixels(120)}
          >
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            title="Reset Chart View"
            aria-label="Reset Chart View"
            data-testid="chart-nav-reset"
            onClick={() => void handleResetChartView(null, 'navButtons.reset')}
          >
            <RotateCcw size={13} />
          </button>
        </div>
      )}
    </>
  );
};
