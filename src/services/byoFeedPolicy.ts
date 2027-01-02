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

import { useSyncExternalStore } from 'react';
import { sharedCloudBrokerSyncManager } from './trading/cloudBrokerSyncManager';
import {
  brokerPurposeAllowsData,
  getSavedBrokerPurpose,
} from './trading/brokerConnectionPurpose';
import { isSimulationModeActive } from './simulationFeedEngine';
import { isSameInstrumentId } from './cloudSyncClient';
import type { ExchangeFilter, Instrument } from '../types/market';
import { EXCHANGE_PILLS } from '../utils/instrument-discovery';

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
let byoPolicyVersion = 0;
let catalogByoEnforcementOverride: 'enforced' | 'permissive' | null = null;

function notifyByoPolicyListeners(): void {
  byoPolicyVersion += 1;
  for (const cb of authPolicyListeners) {
    try {
      cb();
    } catch {
      // isolate listener exceptions
    }
  }
}

sharedCloudBrokerSyncManager.subscribe(() => {
  notifyByoPolicyListeners();
});

export function setCatalogByoEnforcementForTests(
  mode: 'enforced' | 'permissive' | null,
): void {
  if (catalogByoEnforcementOverride === mode) return;
  catalogByoEnforcementOverride = mode;
  notifyByoPolicyListeners();
}

export function isCatalogByoFilteringEnforced(): boolean {
  if (catalogByoEnforcementOverride !== null) {
    return catalogByoEnforcementOverride === 'enforced';
  }
  const isTestEnv =
    typeof process !== 'undefined' &&
    (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test');
  return !isTestEnv;
}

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
    notifyByoPolicyListeners();
  }
}

export function getDesktopBrokerAuthSnapshot(): DesktopBrokerAuthSnapshot {
  return { ...desktopBrokerAuth };
}

export function subscribeByoAuthPolicy(listener: () => void): () => void {
  authPolicyListeners.add(listener);
  return () => {
    authPolicyListeners.delete(listener);
  };
}

export function useByoAuthVersion(): number {
  return useSyncExternalStore(
    subscribeByoAuthPolicy,
    () => byoPolicyVersion,
    () => byoPolicyVersion,
  );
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
      if (cloud?.exnessApi?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('exness', 'both'))) return true;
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
      return desktopBrokerAuth.binance || Boolean(cloud?.binance?.connected);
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

  if (cloud?.activeDataBrokers?.forex === 'exness_api' || (cloud?.exnessApi?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('exness', 'both')))) {
    active.push('Exness Direct API');
  } else if (desktopBrokerAuth.mt5Local && brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both'))) {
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
  if (desktopBrokerAuth.binance || cloud?.binance?.connected) {
    active.push('Binance API');
  }

  return active.length > 0 ? active.join(' · ') : 'Not Connected (Connect Broker)';
}

/**
 * Resolves the exact connected broker name (e.g. `EXNESS`, `MT5`, `CTRADER`, `FYERS`,
 * `ZERODHA`, `DHAN`, `COINDCX`, `DELTA EXCHANGE`, `BINANCE`) powering an instrument's chart
 * data feed, or `null` when no personal broker is connected for that market family.
 */
export function resolveConnectedBrokerLabelForInstrument(
  instrumentId?: string | null,
  symbol?: string | null,
  provider?: string | null,
): string | null {
  const family = classifyMarketFeedFamily(instrumentId, symbol, provider);
  const cloud = sharedCloudBrokerSyncManager.getSnapshot();

  switch (family) {
    case 'FOREX': {
      if (
        cloud?.activeDataBrokers?.forex === 'exness_api' ||
        (cloud?.exnessApi?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('exness', 'both')))
      ) {
        return 'EXNESS';
      }
      if (
        desktopBrokerAuth.mt5Local &&
        brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both'))
      ) {
        return 'MT5';
      }
      if (
        cloud?.activeDataBrokers?.forex === 'mt5' ||
        (cloud?.mt5?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both')))
      ) {
        return 'MT5';
      }
      if (
        cloud?.activeDataBrokers?.forex === 'ctrader' ||
        (cloud?.ctrader?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('ctrader', 'both')))
      ) {
        return 'CTRADER';
      }
      if (desktopBrokerAuth.exnessGateway) {
        return 'CUSTOM GATEWAY';
      }
      return null;
    }

    case 'INDIAN': {
      const activeIndianId = (
        cloud?.activeDataBrokers?.indian ||
        cloud?.indian?.find(
          (b) => b.connected && brokerPurposeAllowsData(getSavedBrokerPurpose(b.brokerId, 'both')),
        )?.brokerId ||
        (desktopBrokerAuth.fyers && brokerPurposeAllowsData(getSavedBrokerPurpose('fyers', 'both'))
          ? 'fyers'
          : '')
      )
        .trim()
        .toLowerCase();
      if (!activeIndianId) return null;
      return (INDIAN_BROKER_DISPLAY_NAMES[activeIndianId] || activeIndianId).toUpperCase();
    }

    case 'COINDCX': {
      if (
        (desktopBrokerAuth.coindcx || cloud?.coindcx?.connected) &&
        brokerPurposeAllowsData(getSavedBrokerPurpose('coindcx', 'both'))
      ) {
        return 'COINDCX';
      }
      return null;
    }

    case 'DELTA': {
      if (cloud?.delta?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('delta', 'both'))) {
        return 'DELTA EXCHANGE';
      }
      return null;
    }

    case 'BINANCE': {
      if (desktopBrokerAuth.binance || cloud?.binance?.connected) {
        return 'BINANCE';
      }
      return null;
    }

    default:
      return null;
  }
}

export interface ConnectedBrokerChipItem {
  id: string;
  name: string;
  family: 'INDIAN' | 'FOREX' | 'BINANCE' | 'COINDCX' | 'DELTA';
  color: string;
  isPrimary?: boolean;
}

const INDIAN_BROKER_DOT_COLORS: Readonly<Record<string, string>> = {
  dhan: '#10B981',
  fyers: '#38BDF8',
  zerodha: '#F97316',
  upstox: '#8B5CF6',
  angelone: '#EF4444',
  motilal: '#F59E0B',
  groww: '#22C55E',
  samco: '#06B6D4',
  fivepaisa: '#E11D48',
  sahi: '#6366F1',
};

/**
 * Returns the short display name of the primary connected data broker for a market family
 * (e.g. `Dhan`, `FYERS`, `Upstox`, `Zerodha`, `Exness`, `MT5`, `cTrader`), or `null`.
 */
export function getPrimaryConnectedBrokerShortNameForFamily(
  family: 'INDIAN' | 'FOREX',
): string | null {
  const cloud = sharedCloudBrokerSyncManager.getSnapshot();
  if (family === 'INDIAN') {
    const activeIndianId = (
      cloud?.activeDataBrokers?.indian ||
      cloud?.indian?.find(
        (b) => b.connected && brokerPurposeAllowsData(getSavedBrokerPurpose(b.brokerId, 'both')),
      )?.brokerId ||
      (desktopBrokerAuth.fyers && brokerPurposeAllowsData(getSavedBrokerPurpose('fyers', 'both'))
        ? 'fyers'
        : '')
    )
      .trim()
      .toLowerCase();
    if (!activeIndianId) return null;
    return INDIAN_BROKER_DISPLAY_NAMES[activeIndianId] || activeIndianId.toUpperCase();
  }

  if (
    cloud?.activeDataBrokers?.forex === 'exness_api' ||
    (cloud?.exnessApi?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('exness', 'both')))
  ) {
    return 'Exness';
  }
  if (
    (desktopBrokerAuth.mt5Local ||
      cloud?.activeDataBrokers?.forex === 'mt5' ||
      cloud?.mt5?.connected) &&
    brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both'))
  ) {
    return 'MT5';
  }
  if (
    (cloud?.activeDataBrokers?.forex === 'ctrader' || cloud?.ctrader?.connected) &&
    brokerPurposeAllowsData(getSavedBrokerPurpose('ctrader', 'both'))
  ) {
    return 'cTrader';
  }
  if (desktopBrokerAuth.exnessGateway) {
    return 'FX Gateway';
  }
  return null;
}

/**
 * Returns every individually connected data-authorized broker (ordered primary-first)
 * so Watchlist headers can show exact connected broker badges (e.g. `Dhan`, `Exness`, `Upstox`, `Binance`).
 */
export function getConnectedDataBrokerChips(): ConnectedBrokerChipItem[] {
  const cloud = sharedCloudBrokerSyncManager.getSnapshot();
  const seen = new Set<string>();
  const chips: ConnectedBrokerChipItem[] = [];

  const pushChip = (item: ConnectedBrokerChipItem) => {
    const key = item.id.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    chips.push(item);
  };

  const indianConnected = (cloud?.indian ?? [])
    .filter((b) => b.connected && brokerPurposeAllowsData(getSavedBrokerPurpose(b.brokerId, 'both')))
    .sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)));
  for (const item of indianConnected) {
    const id = String(item.brokerId || '').trim().toLowerCase();
    pushChip({
      id,
      name: INDIAN_BROKER_DISPLAY_NAMES[id] || id.toUpperCase(),
      family: 'INDIAN',
      color: INDIAN_BROKER_DOT_COLORS[id] || '#38BDF8',
      isPrimary: Boolean(item.isPrimary),
    });
  }
  if (desktopBrokerAuth.fyers && brokerPurposeAllowsData(getSavedBrokerPurpose('fyers', 'both'))) {
    pushChip({ id: 'fyers', name: 'FYERS', family: 'INDIAN', color: '#38BDF8', isPrimary: chips.length === 0 });
  }
  if (cloud?.exnessApi?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('exness', 'both'))) {
    pushChip({ id: 'exness', name: 'Exness', family: 'FOREX', color: '#FACC15' });
  }
  if (
    (desktopBrokerAuth.mt5Local || cloud?.mt5?.connected) &&
    brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both'))
  ) {
    pushChip({ id: 'mt5', name: 'MT5', family: 'FOREX', color: '#3B82F6' });
  }
  if (cloud?.ctrader?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('ctrader', 'both'))) {
    pushChip({ id: 'ctrader', name: 'cTrader', family: 'FOREX', color: '#14B8A6' });
  }
  if (desktopBrokerAuth.binance || cloud?.binance?.connected) {
    pushChip({ id: 'binance', name: 'Binance', family: 'BINANCE', color: '#F3BA2F' });
  }
  if (
    (desktopBrokerAuth.coindcx || cloud?.coindcx?.connected) &&
    brokerPurposeAllowsData(getSavedBrokerPurpose('coindcx', 'both'))
  ) {
    pushChip({ id: 'coindcx', name: 'CoinDCX', family: 'COINDCX', color: '#818CF8' });
  }
  if (cloud?.delta?.connected && brokerPurposeAllowsData(getSavedBrokerPurpose('delta', 'both'))) {
    pushChip({ id: 'delta', name: 'Delta', family: 'DELTA', color: '#0EA5E9' });
  }

  return chips;
}

export interface ConnectedBrokersSummary {
  count: number;
  ids: string[];
  names: string[];
  primaryLabel: string;
  hasAny: boolean;
}

/**
 * Returns a deduplicated list of ALL connected personal brokers across Desktop Electron
 * and Cloud Broker Sync (whether used for Data Feed, Live Trading, or Both) for persistent
 * status chips in TopToolbar, Bottom Dock, and Mobile UI.
 */
export function getConnectedBrokersSummary(): ConnectedBrokersSummary {
  const seen = new Map<string, string>();
  const cloud = sharedCloudBrokerSyncManager.getSnapshot();

  const addBroker = (key: string, displayName: string) => {
    const norm = key.trim().toLowerCase();
    if (!norm || seen.has(norm)) return;
    seen.set(norm, displayName);
  };

  if (cloud?.indian) {
    for (const item of cloud.indian) {
      if (item.connected) {
        const id = String(item.brokerId || '').toLowerCase();
        addBroker(id, INDIAN_BROKER_DISPLAY_NAMES[id] || id.toUpperCase());
      }
    }
  }
  if (desktopBrokerAuth.fyers) {
    addBroker('fyers', 'FYERS');
  }
  if (cloud?.exnessApi?.connected) {
    addBroker('exness', 'Exness API');
  }
  if (desktopBrokerAuth.mt5Local || cloud?.mt5?.connected) {
    addBroker('mt5', 'MT5');
  }
  if (cloud?.ctrader?.connected) {
    addBroker('ctrader', 'cTrader');
  }
  if (desktopBrokerAuth.exnessGateway) {
    addBroker('exness_gateway', 'FX Gateway');
  }
  if (desktopBrokerAuth.coindcx || cloud?.coindcx?.connected) {
    addBroker('coindcx', 'CoinDCX');
  }
  if (cloud?.delta?.connected) {
    addBroker('delta', 'Delta');
  }
  if (desktopBrokerAuth.binance || cloud?.binance?.connected) {
    addBroker('binance', 'Binance');
  }

  const ids = Array.from(seen.keys());
  const names = Array.from(seen.values());
  const count = names.length;
  const primaryLabel =
    count === 0
      ? 'Connect Broker'
      : count === 1
        ? names[0]
        : `${count} Brokers`;

  return {
    count,
    ids,
    names,
    primaryLabel,
    hasAny: count > 0,
  };
}

export function isExchangeFilterAuthorized(exchange: ExchangeFilter): boolean {
  if (!isCatalogByoFilteringEnforced()) return true;
  switch (exchange) {
    case 'FYERS':
      return isFamilyAuthorizedForData('INDIAN');
    case 'BINANCE':
      return isFamilyAuthorizedForData('BINANCE');
    case 'COINDCX':
      return isFamilyAuthorizedForData('COINDCX');
    case 'EXNESS_API':
      return isFamilyAuthorizedForData('FOREX');
    case 'ALL':
      return hasAnyConnectedDataBroker();
    default:
      return false;
  }
}

const INDIAN_BROKER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  fyers: 'FYERS',
  dhan: 'Dhan',
  zerodha: 'Zerodha',
  upstox: 'Upstox',
  angelone: 'Angel One',
  motilal: 'Motilal',
  groww: 'Groww',
  samco: 'Samco',
  fivepaisa: '5paisa',
  sahi: 'Sahi',
};

export interface AuthorizedExchangePill {
  id: ExchangeFilter;
  label: string;
  /** Specific connected broker id behind this pill (e.g. 'fyers', 'dhan', 'zerodha', 'exness', 'mt5'). */
  brokerId?: string;
  /** True when this pill represents the active primary broker in its family. */
  isPrimary?: boolean;
}

/**
 * Returns ONLY the exchange/broker filter pills backed by a live connected personal broker.
 * When multiple brokers in the same family are connected (e.g. FYERS + Dhan, or Exness + MT5),
 * EVERY connected broker gets its own pill so connecting one never hides another in Symbol Search.
 * When ZERO brokers are connected (in enforced runtime mode), returns `[]` so unconnected
 * brokers (FYERS, Binance, CoinDCX, Forex/CFD) never appear in Symbol Search.
 */
export function getAuthorizedExchangePills(): ReadonlyArray<AuthorizedExchangePill> {
  if (!isCatalogByoFilteringEnforced()) {
    return EXCHANGE_PILLS;
  }

  const cloud = sharedCloudBrokerSyncManager.getSnapshot();
  const connectedPills: AuthorizedExchangePill[] = [];

  if (isFamilyAuthorizedForData('INDIAN')) {
    const activeIndianId = (cloud?.activeDataBrokers?.indian || '').trim().toLowerCase();
    const seenIndian = new Set<string>();
    const indianBrokers = (cloud?.indian ?? [])
      .filter((b) => b.connected && brokerPurposeAllowsData(getSavedBrokerPurpose(b.brokerId, 'both')))
      .sort((a, b) => {
        const aId = String(a.brokerId || '').trim().toLowerCase();
        const bId = String(b.brokerId || '').trim().toLowerCase();
        const aPri = Number(Boolean(a.isPrimary) || (activeIndianId && aId === activeIndianId));
        const bPri = Number(Boolean(b.isPrimary) || (activeIndianId && bId === activeIndianId));
        return bPri - aPri;
      });
    for (const b of indianBrokers) {
      const id = String(b.brokerId || '').trim().toLowerCase();
      if (!id || seenIndian.has(id)) continue;
      seenIndian.add(id);
      const indianName = INDIAN_BROKER_DISPLAY_NAMES[id] || id.toUpperCase();
      connectedPills.push({
        id: 'FYERS',
        brokerId: id,
        label: `${indianName} (NSE & BSE)`,
        isPrimary: Boolean(b.isPrimary) || (Boolean(activeIndianId) && id === activeIndianId) || seenIndian.size === 1,
      });
    }
    if (
      desktopBrokerAuth.fyers &&
      brokerPurposeAllowsData(getSavedBrokerPurpose('fyers', 'both')) &&
      !seenIndian.has('fyers')
    ) {
      seenIndian.add('fyers');
      connectedPills.push({
        id: 'FYERS',
        brokerId: 'fyers',
        label: 'FYERS (NSE & BSE)',
        isPrimary: seenIndian.size === 1,
      });
    }
    if (seenIndian.size === 0) {
      const fallbackName = INDIAN_BROKER_DISPLAY_NAMES[activeIndianId] || 'Indian Broker';
      connectedPills.push({
        id: 'FYERS',
        brokerId: activeIndianId || 'fyers',
        label: `${fallbackName} (NSE & BSE)`,
        isPrimary: true,
      });
    }
  }

  if (isFamilyAuthorizedForData('BINANCE')) {
    connectedPills.push({ id: 'BINANCE', brokerId: 'binance', label: 'Binance', isPrimary: true });
  }

  if (isFamilyAuthorizedForData('COINDCX')) {
    connectedPills.push({ id: 'COINDCX', brokerId: 'coindcx', label: 'CoinDCX', isPrimary: true });
  }

  if (isFamilyAuthorizedForData('FOREX')) {
    const activeFx = (cloud?.activeDataBrokers?.forex || '').trim().toLowerCase();
    const fxPills: AuthorizedExchangePill[] = [];
    if (
      (cloud?.activeDataBrokers?.forex === 'exness_api' || cloud?.exnessApi?.connected) &&
      brokerPurposeAllowsData(getSavedBrokerPurpose('exness', 'both'))
    ) {
      fxPills.push({
        id: 'EXNESS_API',
        brokerId: 'exness',
        label: 'Exness Direct API (24/7)',
        isPrimary: activeFx === 'exness_api' || !activeFx,
      });
    }
    if (
      (desktopBrokerAuth.mt5Local || cloud?.activeDataBrokers?.forex === 'mt5' || cloud?.mt5?.connected) &&
      brokerPurposeAllowsData(getSavedBrokerPurpose('mt5', 'both'))
    ) {
      fxPills.push({
        id: 'EXNESS_API',
        brokerId: 'mt5',
        label: 'MT5 (Forex & CFD)',
        isPrimary: activeFx === 'mt5' && fxPills.length === 0,
      });
    }
    if (
      (cloud?.activeDataBrokers?.forex === 'ctrader' || cloud?.ctrader?.connected) &&
      brokerPurposeAllowsData(getSavedBrokerPurpose('ctrader', 'both'))
    ) {
      fxPills.push({
        id: 'EXNESS_API',
        brokerId: 'ctrader',
        label: 'cTrader (Forex & CFD)',
        isPrimary: activeFx === 'ctrader' && fxPills.length === 0,
      });
    }
    if (desktopBrokerAuth.exnessGateway && fxPills.length === 0) {
      fxPills.push({
        id: 'EXNESS_API',
        brokerId: 'exness_gateway',
        label: 'Custom FX Gateway',
        isPrimary: true,
      });
    }
    if (fxPills.length === 0) {
      fxPills.push({ id: 'EXNESS_API', label: 'Forex & CFD (BYO)', isPrimary: true });
    }
    fxPills.sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)));
    connectedPills.push(...fxPills);
  }

  if (connectedPills.length >= 2) {
    return [{ id: 'ALL', label: 'All Connected' }, ...connectedPills];
  }
  return connectedPills;
}

/**
 * Filters a raw instrument list strictly to symbols authorized by the user's connected
 * BYO broker accounts (when BYO catalog filtering is enforced).
 */
export function filterAuthorizedInstruments(
  instruments: readonly Instrument[],
): Instrument[] {
  if (!isCatalogByoFilteringEnforced()) {
    return [...instruments];
  }
  return instruments.filter((inst) =>
    isInstrumentAuthorizedForData(inst.id, inst.symbol, inst.dataProvider),
  );
}

export interface AuthorizableInstrumentLike {
  id: string;
  symbol: string;
  provider?: string | null;
  dataProvider?: string | null;
}

const FLAGSHIP_SYMBOLS_BY_FAMILY: Readonly<
  Record<Exclude<MarketFeedFamily, 'UNKNOWN'>, readonly string[]>
> = {
  FOREX: ['XAUUSD', 'BTCUSD', 'EURUSD', 'USTEC', 'GBPUSD', 'USDJPY', 'XAGUSD'],
  INDIAN: ['NIFTY 50', 'NIFTY50', 'NIFTY', 'NIFTY BANK', 'BANKNIFTY', 'SENSEX', 'RELIANCE'],
  COINDCX: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
  DELTA: ['BTCUSD', 'ETHUSD', 'BTCUSDT'],
  BINANCE: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
};

const FAMILY_SELECTION_ORDER: readonly Exclude<MarketFeedFamily, 'UNKNOWN'>[] = [
  'FOREX',
  'INDIAN',
  'COINDCX',
  'DELTA',
  'BINANCE',
];

function normalizeSymbolLookupKey(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/-EQ$|-INDEX$/i, '')
    .replace(/\s+/g, '');
}

/**
 * Picks the best live instrument authorized by the user's currently connected broker(s).
 *
 * Resolution priority (cross-device consistent across Desktop, Web, and Android Mobile):
 *  1. First authorized match in `preferredInstrumentIds` (cloud-synced active script -> active watchlist)
 *  2. First authorized match for `preferredSymbolHint` (e.g. `BTCUSD`, `XAUUSD`, `NIFTY 50`)
 *  3. Flagship default script for the connected broker family (Exness/MT5/cTrader -> `XAUUSD`/`BTCUSD`,
 *     Indian brokers -> `NIFTY 50`, CoinDCX/Binance -> `BTCUSDT`, Delta -> `BTCUSD`)
 *  4. First authorized instrument in the catalog.
 */
export function pickPreferredAuthorizedInstrument<T extends AuthorizableInstrumentLike>(
  catalog: readonly T[],
  options?: {
    preferredInstrumentIds?: ReadonlyArray<string | null | undefined>;
    preferredSymbolHint?: string | null;
  },
): T | null {
  if (!hasAnyConnectedDataBroker() || catalog.length === 0) return null;

  const authorized = catalog.filter((item) => {
    const idUpper = String(item.id || '').trim().toUpperCase();
    if (!idUpper || idUpper.startsWith('SIM:')) return false;
    return isInstrumentAuthorizedForData(item.id, item.symbol, item.dataProvider ?? item.provider);
  });
  if (authorized.length === 0) return null;

  // 1. Exact or canonicalized ID match from cloud-synced script / synced watchlist
  const preferredIds = options?.preferredInstrumentIds ?? [];
  for (const rawCandidate of preferredIds) {
    const candidate = String(rawCandidate || '').trim();
    if (!candidate || candidate.toUpperCase().startsWith('SIM:')) continue;
    const candidateUpper = candidate.toUpperCase();
    const match = authorized.find(
      (item) =>
        item.id.toUpperCase() === candidateUpper || isSameInstrumentId(item.id, candidate),
    );
    if (match) return match;
  }

  // 2. Symbol hint match (e.g. when cross-platform ID prefix differs for the same connected broker)
  const hintKey = normalizeSymbolLookupKey(options?.preferredSymbolHint);
  if (hintKey) {
    const hintMatch = authorized.find(
      (item) => normalizeSymbolLookupKey(item.symbol) === hintKey,
    );
    if (hintMatch) return hintMatch;
  }

  // 3. Flagship symbol for the connected broker family
  for (const family of FAMILY_SELECTION_ORDER) {
    if (!isFamilyAuthorizedForData(family)) continue;
    const familyItems = authorized.filter(
      (item) =>
        classifyMarketFeedFamily(item.id, item.symbol, item.dataProvider ?? item.provider) ===
        family,
    );
    if (familyItems.length === 0) continue;

    for (const flagship of FLAGSHIP_SYMBOLS_BY_FAMILY[family]) {
      const targetKey = normalizeSymbolLookupKey(flagship);
      const hit = familyItems.find(
        (item) => normalizeSymbolLookupKey(item.symbol) === targetKey,
      );
      if (hit) return hit;
    }
    return familyItems[0];
  }

  return authorized[0];
}
