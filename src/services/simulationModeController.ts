/**
 * Coordinator for toggling Synthetic Simulation Mode cleanly across Desktop, Web, and Mobile.
 *
 * Guarantees zero cross-mode bleed and complete real-stream isolation:
 *  - Exits Bar Replay cleanly if active so Replay never replays synthetic data across mode switches
 *  - Tears down real personal streams (cTrader, MT5, IndianCloud) BEFORE flipping Simulation Mode ON
 *  - Purges `backendClient`, `historicalDataManager`, `tickAggregator`, and `liveMarketBus` snapshots
 *  - Resets synthetic `tickerSnapshots`, `latestLiveCandle`, and `streamState` on Exit
 *  - Disarms live broker execution & activates PAPER trading if no account was connected
 */

import { tickAggregator } from '../chart-engine/tick-aggregator';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from './backend-client';
import {
  hasAnyConnectedDataBroker,
  isCatalogByoFilteringEnforced,
} from './byoFeedPolicy';
import { sharedCTraderChartStream } from './ctrader/ctraderChartStream';
import { historicalDataManager } from './historical-data-manager';
import { sharedIndianCloudChartStream } from './indian/indianCloudChartStream';
import { liveMarketBus } from './live-market-bus';
import { enforceLicenseEntitlementsOnWorkspace } from './licenseWorkspaceGuard';
import { sharedMt5ChartStream } from './mt5/mt5ChartStream';
import { sharedExnessDirectChartStream } from './exness/exnessDirectChartStream';
import {
  isSimulationModeActive,
  pickSimulationPracticeInstrument,
  setSimulationModeActive,
  setSimulationPausePredicate,
  sharedSimulationFeedEngine,
} from './simulationFeedEngine';

// Automatically pause synthetic tick loop whenever Bar Replay is active on Desktop/Web
setSimulationPausePredicate(() => Boolean(useAppStore.getState().isReplayActive));

let simulationStartedAutomatically = false;
let userManuallyExitedSimulation = false;

export function wasSimulationStartedAutomatically(): boolean {
  return simulationStartedAutomatically;
}

export function resetSimulationAutoStartState(): void {
  simulationStartedAutomatically = false;
  userManuallyExitedSimulation = false;
}

export function enterSimulationMode(options?: {
  openPaperPanel?: boolean;
  autoStarted?: boolean;
}): void {
  const alreadyActive = isSimulationModeActive();
  const store = useAppStore.getState();

  simulationStartedAutomatically = Boolean(options?.autoStarted);
  if (!options?.autoStarted) {
    userManuallyExitedSimulation = false;
  }

  // Exit Bar Replay cleanly if active so newly loaded synthetic bars are not discarded
  if (store.isReplayActive) {
    store.exitReplay();
  }

  // Stop any active real personal broker streams BEFORE switching into Simulation Mode
  sharedCTraderChartStream.stopAll?.();
  sharedExnessDirectChartStream.stopAll?.();
  sharedMt5ChartStream.stopAll?.();
  sharedIndianCloudChartStream.stopAll?.();

  backendClient.invalidateCache();
  historicalDataManager.clear();
  tickAggregator.reset();
  liveMarketBus.clearSnapshots();

  // When running with zero connected brokers, switch any unconnected third-party broker symbol
  // (e.g. stale FYERS/Exness tab) onto a clean synthetic `SIM:*` practice instrument
  if (
    isCatalogByoFilteringEnforced() &&
    !hasAnyConnectedDataBroker() &&
    !String(store.selectedInstrumentId || '').toUpperCase().startsWith('SIM:')
  ) {
    const simInst = pickSimulationPracticeInstrument(store.selectedSymbol);
    store.setSelectedInstrument(simInst);
  }

  setSimulationModeActive(true);

  // Hard safety guard: never leave a real live broker armed while entering Synthetic Simulation Mode
  if (store.connectedTradingAccount !== 'PAPER' && store.connectedTradingAccount !== 'NONE') {
    store.setLiveChartOrderArmed(false);
  }
  if (store.connectedTradingAccount === 'NONE') {
    useAppStore.setState({
      connectedTradingAccount: 'PAPER',
      bottomTradingMode: 'paper',
      isLiveChartOrderArmed: false,
      ...(options?.openPaperPanel ? { isPaperBottomPanelOpen: true } : {}),
    });
  } else if (options?.openPaperPanel) {
    store.setPaperBottomPanelOpen(true);
  }

  if (!alreadyActive) {
    store.bumpProviderConfigVersion();
  }
}

export function exitSimulationMode(options?: { manual?: boolean }): void {
  simulationStartedAutomatically = false;
  if (options?.manual) {
    userManuallyExitedSimulation = true;
  }
  if (!isSimulationModeActive()) return;

  const store = useAppStore.getState();
  if (store.isReplayActive) {
    store.exitReplay();
  }

  sharedSimulationFeedEngine.clearAllData();
  setSimulationModeActive(false);
  backendClient.invalidateCache();
  historicalDataManager.clear();
  tickAggregator.reset();
  liveMarketBus.clearSnapshots();

  store.setCandlesAndGaps([], []);
  useAppStore.setState({
    tickerSnapshots: {},
    latestLiveCandle: null,
    streamState: 'DISCONNECTED',
    streamChannel: null,
    streamError: null,
  });
  // Disable any Pro/Institutional tools previewed in Simulation Mode if current live tier doesn't authorize them
  enforceLicenseEntitlementsOnWorkspace();
  store.bumpProviderConfigVersion();
}

/**
 * Automatically opens the Simulated Chart on startup when ZERO personal brokers are connected,
 * unless the user already manually exited Simulation Mode in this session.
 * If a live broker is connected while auto-simulation is active, exits Simulation Mode cleanly.
 */
export function autoStartSimulationIfNoBrokerConnected(): boolean {
  if (hasAnyConnectedDataBroker()) {
    if (isSimulationModeActive() && simulationStartedAutomatically) {
      exitSimulationMode();
    }
    return false;
  }
  if (userManuallyExitedSimulation || isSimulationModeActive()) {
    return false;
  }
  enterSimulationMode({ autoStarted: true });
  return true;
}

export function toggleSimulationMode(): boolean {
  if (isSimulationModeActive()) {
    exitSimulationMode({ manual: true });
    return false;
  }
  enterSimulationMode();
  return true;
}
