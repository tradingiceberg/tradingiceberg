import React, { useEffect, useMemo, useState } from 'react';
import { GitCompareArrows, Search, X } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import {
  filterAuthorizedInstruments,
  hasAnyConnectedDataBroker,
  isCatalogByoFilteringEnforced,
  isInstrumentAuthorizedForData,
  useByoAuthVersion,
} from '../../services/byoFeedPolicy';
import {
  SIMULATION_PRACTICE_INSTRUMENTS,
  isSimulationModeActive,
  subscribeSimulationMode,
} from '../../services/simulationFeedEngine';
import { useAppStore } from '../../store/useAppStore';
import { getThemeSurfaces } from '../../utils/themeSurfaces';

const QUICK_BENCHMARKS = [
  { symbol: 'BTCUSDT', label: 'BTC/USDT (Crypto)', familyHint: 'BINANCE:SPOT:BTCUSDT' },
  { symbol: 'ETHUSDT', label: 'ETH/USDT (Crypto)', familyHint: 'BINANCE:SPOT:ETHUSDT' },
  { symbol: 'NIFTY', label: 'NIFTY 50 (NSE)', familyHint: 'FYERS:NSE:NIFTY50-INDEX' },
  { symbol: 'BANKNIFTY', label: 'BANKNIFTY (NSE)', familyHint: 'FYERS:NSE:NIFTYBANK-INDEX' },
  { symbol: 'EURUSD', label: 'EUR/USD (Forex)', familyHint: 'EXNESS:FOREX:EURUSD' },
  { symbol: 'XAUUSD', label: 'XAU/USD (Gold)', familyHint: 'EXNESS:FOREX:XAUUSD' },
] as const;

const COMPARE_COLORS = ['#F59E0B', '#22D3EE', '#A855F7', '#EC4899', '#10B981', '#38BDF8'] as const;

export const CompareSymbolModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isCompareModalOpen);
  const setOpen = useAppStore((s) => s.setCompareModalOpen);
  const instruments = useAppStore((s) => s.instruments);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const compareOverlayConfig = useAppStore((s) => s.compareOverlayConfig);
  const updateCompareOverlayConfig = useAppStore((s) => s.updateCompareOverlayConfig);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  const [query, setQuery] = useState('');
  const [simModeActive, setSimModeActive] = useState(() => isSimulationModeActive());
  const byoAuthVersion = useByoAuthVersion();
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

  useEffect(() => {
    setSimModeActive(isSimulationModeActive());
    return subscribeSimulationMode((next) => setSimModeActive(next));
  }, []);

  const byoEnforced = useMemo(() => isCatalogByoFilteringEnforced(), [byoAuthVersion]);
  const hasConnectedBrokers = useMemo(() => hasAnyConnectedDataBroker(), [byoAuthVersion]);
  const isNoBrokerCompare = byoEnforced && !hasConnectedBrokers && !simModeActive;
  const isSimOnlyCompare = byoEnforced && !hasConnectedBrokers && simModeActive;

  const availableInstruments = useMemo(() => {
    if (isNoBrokerCompare) return [];
    if (isSimOnlyCompare) return [...SIMULATION_PRACTICE_INSTRUMENTS];
    return filterAuthorizedInstruments(instruments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instruments, isNoBrokerCompare, isSimOnlyCompare, byoAuthVersion]);

  const availableQuickBenchmarks = useMemo(() => {
    if (isNoBrokerCompare) return [];
    if (isSimOnlyCompare || !byoEnforced) return [...QUICK_BENCHMARKS];
    return QUICK_BENCHMARKS.filter((b) =>
      availableInstruments.some((inst) => inst.symbol.toUpperCase() === b.symbol) ||
      isInstrumentAuthorizedForData(b.familyHint, b.symbol),
    );
  }, [isNoBrokerCompare, isSimOnlyCompare, byoEnforced, availableInstruments]);

  const activeProvider = useMemo(() => {
    const active = availableInstruments.find(
      (inst) => inst.id === selectedInstrumentId || inst.symbol.toUpperCase() === selectedSymbol.toUpperCase(),
    );
    return active?.dataProvider?.toUpperCase() ?? '';
  }, [availableInstruments, selectedInstrumentId, selectedSymbol]);

  const activeBenchmarkSymbol = compareOverlayConfig.benchmarkSymbol || 'BTCUSDT';

  const matchingInstruments = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = availableInstruments.filter((inst) => inst.symbol.toUpperCase() !== selectedSymbol.toUpperCase());
    if (!q) return list.slice(0, 12);
    return list
      .filter(
        (inst) =>
          inst.symbol.toLowerCase().includes(q) ||
          (inst.displayName && inst.displayName.toLowerCase().includes(q)) ||
          (inst.dataProvider && inst.dataProvider.toLowerCase().includes(q)),
      )
      .slice(0, 18);
  }, [availableInstruments, query, selectedSymbol]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setOpen]);

  if (!isOpen) return null;

  const selectBenchmark = (symbol: string, instrumentId?: string) => {
    const sym = symbol.trim().toUpperCase();
    const candidates = availableInstruments.filter((inst) => inst.symbol.toUpperCase() === sym);
    const sameProviderMatch = activeProvider
      ? candidates.find((inst) => inst.dataProvider?.toUpperCase() === activeProvider)
      : undefined;
    const spotMatch = candidates.find((inst) => inst.productType === 'SPOT');
    const matched = instrumentId || sameProviderMatch?.id || spotMatch?.id || candidates[0]?.id;
    updateCompareOverlayConfig({
      benchmarkSymbol: sym,
      benchmarkInstrumentId: matched,
    });
  };

  const ts = getThemeSurfaces(appTheme);
  const modalBg = ts.panel;
  const cardBg = ts.surface;
  const inputBg = ts.inputBg;
  const inputBgInner = ts.canvas;
  const borderCol = ts.borderStrong;
  const primaryText = ts.textBright;
  const secondaryText = ts.textPrimary;
  const mutedText = ts.textSecondary;
  const accentCyan = isLight ? '#0284C7' : '#22D3EE';

  return (
    <div
      data-testid="compare-symbol-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: isLight ? 'rgba(15, 23, 42, 0.42)' : 'rgba(2, 6, 23, 0.65)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label="Compare Symbol"
        data-testid="compare-symbol-modal"
        style={{
          width: 480,
          maxWidth: '94vw',
          maxHeight: '86vh',
          background: modalBg,
          border: `1px solid ${borderCol}`,
          borderRadius: 10,
          boxShadow: isLight
            ? '0 20px 50px rgba(15, 23, 42, 0.18)'
            : '0 20px 50px rgba(0, 0, 0, 0.65)',
          color: primaryText,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          ...dragStyle,
        }}
      >
        {/* Header (Movable) */}
        <div
          data-testid="compare-symbol-modal-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            borderBottom: `1px solid ${borderCol}`,
            background: isLight ? '#F8FAFC' : undefined,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <GitCompareArrows size={16} color={accentCyan} />
            <span style={{ fontSize: 15, fontWeight: 700 }}>
              Compare Symbol Overlay
            </span>
          </div>
          <button
            type="button"
            data-testid="compare-modal-close"
            onClick={() => setOpen(false)}
            style={{
              background: 'none',
              border: 'none',
              color: mutedText,
              cursor: 'pointer',
              padding: 4,
              display: 'inline-flex',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Benchmark Search */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ fontSize: 11.5, fontWeight: 600, color: mutedText, textTransform: 'uppercase' }}>
              Benchmark Symbol (Currently: {activeBenchmarkSymbol})
            </label>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search size={14} style={{ position: 'absolute', left: 10, color: '#64748B' }} />
              <input
                type="text"
                data-testid="compare-symbol-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search benchmark (e.g. BTCUSDT, NIFTY, ETHUSDT, EURUSD)..."
                style={{
                  width: '100%',
                  padding: '8px 12px 8px 32px',
                  borderRadius: 6,
                  background: inputBg,
                  border: `1px solid ${borderCol}`,
                  color: primaryText,
                  fontSize: 12.5,
                  outline: 'none',
                }}
              />
            </div>

            {/* Quick Presets */}
            {isNoBrokerCompare ? (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 6,
                  border: `1px solid ${borderCol}`,
                  background: cardBg,
                  fontSize: 11.5,
                  color: mutedText,
                }}
              >
                Connect a broker in Broker Hub or enable Simulation Mode to search and compare benchmark symbols.
              </div>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {availableQuickBenchmarks.map((item) => {
                  const isActive = activeBenchmarkSymbol.toUpperCase() === item.symbol;
                  return (
                    <button
                      key={item.symbol}
                      type="button"
                      data-testid={`compare-quick-${item.symbol}`}
                      onClick={() => selectBenchmark(item.symbol)}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 5,
                        border: isActive ? `1px solid ${accentCyan}` : `1px solid ${borderCol}`,
                        background: isActive
                          ? isLight
                            ? '#E0F2FE'
                            : 'rgba(34, 211, 238, 0.14)'
                          : cardBg,
                        color: isActive ? accentCyan : secondaryText,
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {item.symbol}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Filtered Instrument Suggestions */}
            {query.trim().length > 0 && matchingInstruments.length > 0 && (
              <div
                style={{
                  maxHeight: 130,
                  overflowY: 'auto',
                  border: `1px solid ${borderCol}`,
                  borderRadius: 6,
                  background: isLight ? '#FFFFFF' : '#0F131C',
                }}
              >
                {matchingInstruments.map((inst) => (
                  <button
                    key={inst.id}
                    type="button"
                    onClick={() => {
                      selectBenchmark(inst.symbol, inst.id);
                      setQuery('');
                    }}
                    style={{
                      width: '100%',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '6px 10px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: `1px solid ${isLight ? '#E2E8F0' : 'rgba(42,46,57,0.45)'}`,
                      color: primaryText,
                      fontSize: 12,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{inst.symbol}</span>
                    <span style={{ fontSize: 11, color: mutedText }}>
                      {inst.dataProvider} · {inst.assetCategory}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 1. Compare Symbol Overlay Card */}
          <div
            style={{
              padding: 12,
              borderRadius: 8,
              background: cardBg,
              border: `1px solid ${borderCol}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>Compare Symbol Overlay</div>
                <div style={{ fontSize: 11, color: mutedText }}>
                  Plots {activeBenchmarkSymbol} curve directly on {selectedSymbol} chart
                </div>
              </div>
              <input
                type="checkbox"
                data-testid="compare-overlay-toggle"
                checked={compareOverlayConfig.enabled}
                onChange={(e) =>
                  updateCompareOverlayConfig({
                    enabled: e.target.checked,
                    hidden: false,
                    benchmarkSymbol: activeBenchmarkSymbol,
                  })
                }
                style={{ width: 16, height: 16, cursor: 'pointer' }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12, color: secondaryText }}>Scale Mode</span>
              <select
                data-testid="compare-mode-select"
                value={compareOverlayConfig.mode}
                onChange={(e) =>
                  updateCompareOverlayConfig({
                    mode: e.target.value === 'percent' ? 'percent' : 'rebased',
                  })
                }
                style={{
                  padding: '5px 8px',
                  borderRadius: 5,
                  background: inputBgInner,
                  border: `1px solid ${borderCol}`,
                  color: primaryText,
                  fontSize: 12,
                }}
              >
                <option value="rebased">Rebased to Primary Price (Same Scale)</option>
                <option value="percent">Percentage % Change (Separate Axis)</option>
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, color: secondaryText }}>Line Color</span>
              <div style={{ display: 'flex', gap: 6 }}>
                {COMPARE_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => updateCompareOverlayConfig({ color: hex })}
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: '50%',
                      background: hex,
                      border:
                        compareOverlayConfig.color === hex
                          ? `2px solid ${isLight ? '#0F172A' : '#FFFFFF'}`
                          : `1px solid ${borderCol}`,
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '12px 18px',
            borderTop: `1px solid ${borderCol}`,
            background: isLight ? '#F8FAFC' : undefined,
          }}
        >
          <button
            type="button"
            data-testid="compare-modal-done"
            onClick={() => setOpen(false)}
            style={{
              padding: '6px 16px',
              borderRadius: 5,
              border: 'none',
              background: '#2563EB',
              color: '#FFFFFF',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
