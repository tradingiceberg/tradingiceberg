/**
 * Strict BYO-Broker Data Feed Authorization Policy (Commercial Launch — Option 1).
 *
 * Guarantees that ZERO unauthenticated public market WebSockets, scrapers, or central
 * redistributed proxies open automatically on Desktop, Web, or Mobile. Live market data
 * flows exclusively when the user connects their OWN broker account:
 *  - Indian Brokers (FYERS, Dhan, Zerodha, Upstox, Angel One, Motilal, Groww, Samco, 5paisa, Sahi)
 *  - Forex / CFD Brokers (MT5 Local/Cloud EA Bridge, cTrader Open API v2, Custom Gateway)
 *  - Crypto Exchanges via User-Entered API Keys (CoinDCX, Delta Exchange, Binance)
 */

import { sharedCloudBrokerSyncManager } from './trading/cloudBrokerSyncManager';
import {
  brokerPurposeAllowsData,
  getSavedBrokerPurpose,
} from './trading/brokerConnectionPurpose';
import { isSimulationModeActive } from './simulationFeedEngine';

export const BYO_BROKER_REQUIRED_CODE = 'BYO_BROKER_REQUIRED';
export const BYO_BROKER_REQUIRED_MESSAGE =
  'Connect your own broker account in Broker Hub to stream live market data.';

export type MarketFeedFamily =
  | 'INDIAN'
  | 'FOREX'
  | 'COINDCX'
  | 'DELTA'
  | 'BINANCE'
  | 'UNKNOWN';

export interface DesktopBrokerAuthSnapshot {
  fyers: boolean;
  coindcx: boolean;
  binance: boolean;
  mt5Local: boolean;
  exnessGateway: boolean;
}

let desktopBrokerAuth: DesktopBrokerAuthSnapshot = {
  fyers: false,
  coindcx: false,
  binance: false,
  mt5Local: false,
  exnessGateway: false,
};

const authPolicyListeners = new Set<() => void>();

export function setDesktopBrokerAuthSnapshot(
  patch: Partial<DesktopBrokerAuthSnapshot>,
): void {
  const next: DesktopBrokerAuthSnapshot = {
    ...desktopBrokerAuth,
    ...patch,
  };
  const changed =
    next.fyers !== desktopBrokerAuth.fyers ||
    next.coindcx !== desktopBrokerAuth.coindcx ||
    next.binance !== desktopBrokerAuth.binance ||
    next.mt5Local !== desktopBrokerAuth.mt5Local ||
    next.exnessGateway !== desktopBrokerAuth.exnessGateway;
  desktopBrokerAuth = next;
  if (changed) {
    for (const cb of authPolicyListeners) {
      try {
        cb();
      } catch {
        // isolate listener exceptions
      }
    }
  }
}

export function getDesktopBrokerAuthSnapshot(): DesktopBrokerAuthSnapshot {
  return { ...desktopBrokerAuth };
}

export function subscribeByoAuthPolicy(listener: () => void): () => void {
  authPolicyListeners.add(listener);
  const unsubCloud = sharedCloudBrokerSyncManager.subscribe(() => {
    try {
      listener();
    } catch {
      // isolate
    }
  });
  return () => {
    authPolicyListeners.delete(listener);
    unsubCloud();
  };
}

export function classifyMarketFeedFamily(
  instrumentId?: string | null,
  symbol?: string | null,
  provider?: string | null,
): MarketFeedFamily {
  const id = String(instrumentId || '').trim().toUpperCase();
  const sym = String(symbol || '').trim().toUpperCase();
  const prov = String(provider || '').trim().toUpperCase();
  const combined = `${prov}|${id}|${sym}`;

  if (
    prov === 'FYERS' ||
    prov === 'NSE' ||
    prov === 'BSE' ||
    prov === 'MCX' ||
    id.startsWith('FYERS:') ||
    id.startsWith('NSE:') ||
    id.startsWith('NSE_OPT:') ||
    id.startsWith('BSE:') ||
    id.startsWith('BSE_OPT:') ||
    id.startsWith('MCX:')
  ) {
    return 'INDIAN';
  }

  if (
    prov === 'CTRADER' ||
    prov === 'MT5' ||
    prov === 'MT5_BRIDGE' ||
    prov === 'FOREX' ||
    prov === 'EXNESS' ||
    prov === 'EXNESS_API' ||
    id.startsWith('CTRADER:') ||
    id.startsWith('MT5:') ||
    id.startsWith('FOREX:') ||
    id.startsWith('EXNESS:')
  ) {
    return 'FOREX';
  }

  if (
    prov === 'COINDCX' ||
    prov === 'COINDCX_SPOT' ||
    prov === 'COINDCX_FUTURES' ||
    id.startsWith('COINDCX')
  ) {
    return 'COINDCX';
  }

  if (
    prov === 'DELTA' ||
    prov === 'DELTA_EXCHANGE' ||
    id.startsWith('DELTA:')
  ) {
    return 'DELTA';
  }

  if (
    prov === 'BINANCE' ||
    prov === 'BINANCE_SPOT' ||
    prov === 'BINANCE_FUTURES' ||
    id.startsWith('BINANCE')
  ) {
    return 'BINANCE';
  }

  if (combined.includes('NIFTY') || combined.includes('SENSEX') || combined.includes('INDIAVIX')) {
    return 'INDIAN';
  }
  return 'UNKNOWN';
}

export function isFamilyAuthorizedForData(family: MarketFeedFamily): boolean {
  const cloud = sharedCloudBrokerSyncManager.getSnapshot();

  switch (family) {
    case 'INDIAN': {
      if (desktopBrokerAuth.fyers && brokerPurposeAllowsData(getSavedBrokerPurpose('fyers', 'both'))) return true;
      if (cloud?.activeDataBrokers?.indian) return true;
      if (
        cloud?.indian?.some(
          (b) => b.connected && brokerPurposeAllowsData(getSavedBrokerPurpose(b.brokerId, 'both')),
        )
      ) {
        return true;
      }
      return false;
    }

    case 'FOREX': {
      if (desktopBrokerAuth.mt5Local && brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both'))) return true;
      if (desktopBrokerAuth.exnessGateway) return true;
      if (cloud?.activeDataBrokers?.forex) return true;
      if (cloud?.mt5?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both'))) return true;
      if (cloud?.ctrader?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('ctrader', 'both'))) return true;
      return false;
    }

    case 'COINDCX': {
      if (desktopBrokerAuth.coindcx && brokerPurposeAllowsData(getSavedBrokerPurpose('coindcx', 'both'))) return true;
      if (cloud?.coindcx?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('coindcx', 'both'))) return true;
      return false;
    }

    case 'DELTA': {
      if (cloud?.delta?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('delta', 'both'))) return true;
      return false;
    }

    case 'BINANCE': {
      return desktopBrokerAuth.binance;
    }

    default:
      return false;
  }
}

export function isInstrumentAuthorizedForData(
  instrumentId?: string | null,
  symbol?: string | null,
  provider?: string | null,
): boolean {
  const id = String(instrumentId || '').trim();
  const sym = String(symbol || '').trim();
  if (!id && !sym) return false;
  const family = classifyMarketFeedFamily(id, sym, provider);
  if (family === 'UNKNOWN') return false;
  return isFamilyAuthorizedForData(family);
}

/**
 * Returns true if the chart canvas can render live data — either from a real connected
 * BYO broker feed OR because the user explicitly activated zero-network Simulation Mode.
 * NOTE: Real network adapters must ALWAYS check `isInstrumentAuthorizedForData(...)` directly!
 */
export function isChartDataAvailableForInstrument(
  instrumentId?: string | null,
  symbol?: string | null,
  provider?: string | null,
): boolean {
  if (isSimulationModeActive()) return true;
  return isInstrumentAuthorizedForData(instrumentId, symbol, provider);
}

export function hasAnyConnectedDataBroker(): boolean {
  return (
    isFamilyAuthorizedForData('INDIAN') ||
    isFamilyAuthorizedForData('FOREX') ||
    isFamilyAuthorizedForData('COINDCX') ||
    isFamilyAuthorizedForData('DELTA') ||
    isFamilyAuthorizedForData('BINANCE')
  );
}

export function getConnectedDataBrokerLabel(): string {
  const active: string[] = [];
  const cloud = sharedCloudBrokerSyncManager.getSnapshot();

  if (cloud?.activeDataBrokers?.indian) {
    active.push(`${cloud.activeDataBrokers.indian.toUpperCase()} (Personal)`);
  } else if (desktopBrokerAuth.fyers && brokerPurposeAllowsData(getSavedBrokerPurpose('fyers', 'both'))) {
    active.push('FYERS (Personal)');
  }

  if (desktopBrokerAuth.mt5Local && brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both'))) {
    active.push('MT5 Local EA');
  } else if (cloud?.activeDataBrokers?.forex === 'mt5') {
    active.push('MT5 Cloud EA');
  } else if (cloud?.activeDataBrokers?.forex === 'ctrader') {
    active.push('cTrader Open API');
  } else if (desktopBrokerAuth.exnessGateway) {
    active.push('Custom FX Gateway');
  }

  if (
    (desktopBrokerAuth.coindcx || cloud?.coindcx?.connected) &&
    brokerPurposeAllowsData(getSavedBrokerPurpose('coindcx', 'both'))
  ) {
    active.push('CoinDCX API');
  }
  if (cloud?.delta?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('delta', 'both'))) {
    active.push('Delta API');
  }
  if (desktopBrokerAuth.binance) {
    active.push('Binance API');
  }

  return active.length > 0 ? active.join(' · ') : 'Not Connected (Connect Broker)';
}
