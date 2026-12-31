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
import { isLiveBrokerExecutionEnabled } from '../../config/featureFlags';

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

const memoryPurposeFallback: Record<string, BrokerConnectionPurpose> = {};

function readMap(): Record<string, BrokerConnectionPurpose> {
  const out: Record<string, BrokerConnectionPurpose> = { ...memoryPurposeFallback };
  try {
    if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
      return out;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return out;
    for (const [k, v] of Object.entries(parsed)) {
      if (v === 'data' || v === 'trading' || v === 'both') {
        out[k] = v;
        memoryPurposeFallback[k] = v;
      }
    }
    return out;
  } catch {
    return out;
  }
}

export function getSavedBrokerPurpose(
  brokerId: UnifiedBrokerId | string,
  fallback: BrokerConnectionPurpose = 'both',
): BrokerConnectionPurpose {
  if (!isLiveBrokerExecutionEnabled()) {
    return 'data';
  }
  const map = readMap();
  return map[brokerId] ?? fallback;
}

export function saveBrokerPurpose(
  brokerId: UnifiedBrokerId | string,
  purpose: BrokerConnectionPurpose,
): Record<string, BrokerConnectionPurpose> {
  const map = readMap();
  map[brokerId] = purpose;
  memoryPurposeFallback[brokerId] = purpose;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Non-fatal storage error; memory fallback keeps session aligned
  }
  return map;
}

export function getAllSavedBrokerPurposes(): Record<string, BrokerConnectionPurpose> {
  return readMap();
}

/**
 * Replaces the entire local purpose registry (used during Cloud Sync hydration so
 * stale entries from a previous user or disconnected broker are never retained).
 */
export function replaceAllSavedBrokerPurposes(
  next: Record<string, unknown> | null | undefined,
): Record<string, BrokerConnectionPurpose> {
  for (const key of Object.keys(memoryPurposeFallback)) {
    delete memoryPurposeFallback[key];
  }
  const clean: Record<string, BrokerConnectionPurpose> = {};
  if (next && typeof next === 'object') {
    for (const [k, v] of Object.entries(next)) {
      if (v === 'data' || v === 'trading' || v === 'both') {
        clean[k] = v;
        memoryPurposeFallback[k] = v;
      }
    }
  }
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      if (Object.keys(clean).length === 0 && typeof window.localStorage.removeItem === 'function') {
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
      }
    }
  } catch {
    // Non-fatal storage error
  }
  return clean;
}

/**
 * Wipes all locally cached broker purpose modes (called on logout / account switch
 * so User B on a shared machine never inherits User A's broker locks).
 */
export function clearAllSavedBrokerPurposes(): void {
  replaceAllSavedBrokerPurposes(null);
}

export function brokerPurposeAllowsTrading(purpose: BrokerConnectionPurpose): boolean {
  return isLiveBrokerExecutionEnabled() && (purpose === 'trading' || purpose === 'both');
}

export function brokerPurposeAllowsData(purpose: BrokerConnectionPurpose): boolean {
  return purpose === 'data' || purpose === 'both';
}
