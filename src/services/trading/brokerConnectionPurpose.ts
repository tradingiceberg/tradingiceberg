/**
 * Unified Per-Broker Connection Purpose Preference Registry
 *
 * Allows users to pick directly inside the Broker Login Modal whether each broker
 * connection is used for:
 *  - `'data'`    : Chart Data Feed Only (read-only; Live Order Execution locked)
 *  - `'trading'` : Live Trading Only (order execution; default chart data untouched)
 *  - `'both'`    : Both (Chart Data Feed + Live Order Execution)
 */

import type { UnifiedBrokerId } from './brokerCatalog';

export type BrokerConnectionPurpose = 'data' | 'trading' | 'both';

const STORAGE_KEY = 'insiderview_broker_connection_purpose_v1';

export const BROKER_PURPOSE_OPTIONS: ReadonlyArray<{
  id: BrokerConnectionPurpose;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    id: 'data',
    label: 'Data Feed',
    shortLabel: 'Data Only',
    hint: 'Chart quotes & candles only — real order execution stays locked.',
  },
  {
    id: 'trading',
    label: 'Live Trading',
    shortLabel: 'Live Only',
    hint: 'Order execution only — keeps your existing default chart data feed.',
  },
  {
    id: 'both',
    label: 'Both',
    shortLabel: 'Data + Live',
    hint: 'Use this broker for both live chart data and order execution.',
  },
];

function readMap(): Record<string, BrokerConnectionPurpose> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, BrokerConnectionPurpose> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v === 'data' || v === 'trading' || v === 'both') {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getSavedBrokerPurpose(
  brokerId: UnifiedBrokerId | string,
  fallback: BrokerConnectionPurpose = 'both',
): BrokerConnectionPurpose {
  const map = readMap();
  return map[brokerId] ?? fallback;
}

export function saveBrokerPurpose(
  brokerId: UnifiedBrokerId | string,
  purpose: BrokerConnectionPurpose,
): Record<string, BrokerConnectionPurpose> {
  const map = readMap();
  map[brokerId] = purpose;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Non-fatal storage error
  }
  return map;
}

export function getAllSavedBrokerPurposes(): Record<string, BrokerConnectionPurpose> {
  return readMap();
}

export function brokerPurposeAllowsTrading(purpose: BrokerConnectionPurpose): boolean {
  return purpose === 'trading' || purpose === 'both';
}

export function brokerPurposeAllowsData(purpose: BrokerConnectionPurpose): boolean {
  return purpose === 'data' || purpose === 'both';
}
