import React, { useEffect, useState } from 'react';
import { FlaskConical, Plug, X } from 'lucide-react';
import {
  SIMULATION_MODE_BANNER_TEXT,
  isSimulationModeActive,
  subscribeSimulationMode,
} from '../../services/simulationFeedEngine';
import { exitSimulationMode } from '../../services/simulationModeController';
import { useAppStore } from '../../store/useAppStore';

/**
 * Dedicated in-flow top status strip shown directly beneath TopToolbar whenever
 * Simulation Mode is active. Renders in normal flexbox flow (never position:absolute)
 * so it NEVER overlaps chart OHLC readouts, Buy/Sell buttons, or candlesticks.
 */
export const SimulationStatusBanner: React.FC = () => {
  const [simActive, setSimActive] = useState<boolean>(() => isSimulationModeActive());
  const appTheme = useAppStore((s) => s.appTheme);
  const isLightTheme = appTheme === 'light';

  useEffect(() => {
    setSimActive(isSimulationModeActive());
    return subscribeSimulationMode((next) => setSimActive(next));
  }, []);

  if (!simActive) return null;

  return (
    <div
      data-testid="simulation-mode-banner"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        minHeight: 28,
        padding: '3px 12px',
        flexShrink: 0,
        background: isLightTheme
          ? 'linear-gradient(90deg, #FEF3C7 0%, #FDE68A 50%, #FEF3C7 100%)'
          : 'linear-gradient(90deg, rgba(146, 64, 14, 0.32) 0%, rgba(180, 83, 9, 0.56) 50%, rgba(146, 64, 14, 0.32) 100%)',
        borderBottom: isLightTheme
          ? '1px solid rgba(217, 119, 6, 0.42)'
          : '1px solid rgba(251, 191, 36, 0.36)',
        color: isLightTheme ? '#78350F' : '#FEF3C7',
        fontSize: 11.5,
        fontWeight: 600,
        letterSpacing: '0.012em',
        zIndex: 40,
        flexWrap: 'wrap',
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          minWidth: 0,
        }}
      >
        <FlaskConical
          size={13}
          color={isLightTheme ? '#B45309' : '#FCD34D'}
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        />
        <span>{SIMULATION_MODE_BANNER_TEXT}</span>
      </span>

      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        <button
          type="button"
          data-testid="sim-banner-connect-broker"
          onClick={() => useAppStore.getState().openBrokerConnectPanel()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            height: 21,
            padding: '0 9px',
            borderRadius: 999,
            border: isLightTheme
              ? '1px solid rgba(37, 99, 235, 0.45)'
              : '1px solid rgba(254, 243, 199, 0.52)',
            background: isLightTheme ? '#2563EB' : 'rgba(15, 23, 42, 0.52)',
            color: '#FFFFFF',
            fontSize: 10.5,
            fontWeight: 700,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          <Plug size={11} aria-hidden="true" />
          <span>Connect Broker</span>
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
            height: 21,
            padding: '0 8px',
            borderRadius: 999,
            border: isLightTheme
              ? '1px solid rgba(146, 64, 14, 0.35)'
              : '1px solid rgba(254, 243, 199, 0.35)',
            background: isLightTheme ? 'rgba(180, 83, 9, 0.14)' : 'rgba(120, 53, 15, 0.72)',
            color: isLightTheme ? '#78350F' : '#FFFFFF',
            fontSize: 10.5,
            fontWeight: 700,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          <X size={11} aria-hidden="true" />
          <span>Exit</span>
        </button>
      </span>
    </div>
  );
};
