/**
 * Unified Per-User Cross-Platform Broker Cloud Sync Module
 *
 * Powers "1-Login = Desktop + Web + Android Mobile" across ALL 16 brokers in Insiderview:
 *  - Persists each user's per-broker mode (`data` | `trading` | `both`) in D1 (`user_broker_purposes`),
 *    strictly scoped to `user_id` (zero cross-user data leakage).
 *  - Enforces server-side `403 READ_ONLY_DATA_MODE` on live order endpoints when a broker is set to
 *    `Data Feed Only` on ANY device.
 *  - Exposes a single-call `GET /api/brokers/sync-state` aggregation returning all 16 brokers'
 *    connected status, synced modes, and active personal chart data feeds across Desktop, Web & Mobile.
 */

import type { D1DatabaseLike, WorkerEnv } from './types';
import {
  clearIndianBrokerIsolateCaches,
  listUserBrokerConnections,
  type UserBrokerConnectionView,
} from './userBrokers';
import {
  getCoinDcxLiveStatus,
  type CoinDcxLiveStatusView,
} from './coindcxTrading';
import {
  getDeltaLiveStatus,
  type DeltaLiveStatusView,
} from './deltaExchangeTrading';
import {
  getCTraderLiveStatus,
  updateCTraderConnectionPurpose,
} from './ctraderTrading';
import {
  getMt5CloudStatus,
  updateMt5CloudPurpose,
  type Mt5CloudStatus,
} from './mt5Bridge';
import {
  getExnessDirectStatus,
  updateExnessDirectPurpose,
  type ExnessDirectStatusView,
} from './exnessDirectApi';
import {
  getBinanceByoStatus,
  type BinanceByoStatusView,
} from './binanceByo';

export type UnifiedCloudBrokerId =
  | 'fyers'
  | 'dhan'
  | 'zerodha'
  | 'upstox'
  | 'angelone'
  | 'motilal'
  | 'groww'
  | 'samco'
  | 'fivepaisa'
  | 'sahi'
  | 'coindcx'
  | 'delta'
  | 'binance'
  | 'ctrader'
  | 'exness'
  | 'mt5';

export type CloudBrokerPurpose = 'data' | 'trading' | 'both';

const VALID_UNIFIED_BROKER_IDS = new Set<string>([
  'fyers',
  'dhan',
  'zerodha',
  'upstox',
  'angelone',
  'motilal',
  'groww',
  'samco',
  'fivepaisa',
  'sahi',
  'coindcx',
  'delta',
  'binance',
  'ctrader',
  'exness',
  'mt5',
]);

const initializedPurposeDbs = new WeakSet<object>();

export function isValidUnifiedCloudBrokerId(raw: unknown): raw is UnifiedCloudBrokerId {
  return typeof raw === 'string' && VALID_UNIFIED_BROKER_IDS.has(raw.trim().toLowerCase());
}

export function normalizeCloudBrokerPurpose(raw: unknown, fallback: CloudBrokerPurpose = 'both'): CloudBrokerPurpose {
  if (raw === 'data' || raw === 'trading' || raw === 'both') return raw;
  return fallback;
}

export async function ensureBrokerPurposeSchema(db: D1DatabaseLike): Promise<void> {
  if (initializedPurposeDbs.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS user_broker_purposes (
        user_id TEXT NOT NULL,
        broker_id TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'both',
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (user_id, broker_id)
      )`,
    )
    .run();
  initializedPurposeDbs.add(db);
}

export async function listUserBrokerPurposes(
  env: WorkerEnv,
  userId: string,
): Promise<Record<string, CloudBrokerPurpose>> {
  if (!env.DB || !userId) return {};
  try {
    await ensureBrokerPurposeSchema(env.DB);
    const res = await env.DB.prepare(
      `SELECT broker_id, purpose FROM user_broker_purposes WHERE user_id = ?`,
    )
      .bind(userId)
      .all<{ broker_id: string; purpose: string }>();
    const map: Record<string, CloudBrokerPurpose> = {};
    for (const row of res.results ?? []) {
      const id = String(row.broker_id || '').trim().toLowerCase();
      if (isValidUnifiedCloudBrokerId(id)) {
        map[id] = normalizeCloudBrokerPurpose(row.purpose);
      }
    }
    return map;
  } catch {
    return {};
  }
}

export async function getUserBrokerPurpose(
  env: WorkerEnv,
  userId: string,
  brokerId: string,
): Promise<CloudBrokerPurpose> {
  const cleanId = String(brokerId || '').trim().toLowerCase();
  if (!env.DB || !userId || !isValidUnifiedCloudBrokerId(cleanId)) return 'both';
  try {
    await ensureBrokerPurposeSchema(env.DB);
    const row = await env.DB.prepare(
      `SELECT purpose FROM user_broker_purposes WHERE user_id = ? AND broker_id = ? LIMIT 1`,
    )
      .bind(userId, cleanId)
      .first<{ purpose: string }>();
    return normalizeCloudBrokerPurpose(row?.purpose, 'both');
  } catch {
    return 'both';
  }
}

export async function clearUserBrokerPurpose(
  env: WorkerEnv,
  userId: string,
  brokerId: string,
): Promise<void> {
  const cleanId = String(brokerId || '').trim().toLowerCase();
  if (!env.DB || !userId || !isValidUnifiedCloudBrokerId(cleanId)) return;
  try {
    await ensureBrokerPurposeSchema(env.DB);
    await env.DB.prepare(
      `DELETE FROM user_broker_purposes WHERE user_id = ? AND broker_id = ?`,
    )
      .bind(userId, cleanId)
      .run();
  } catch {
    // Non-fatal cleanup
  }
}

export async function setUserBrokerPurpose(
  env: WorkerEnv,
  userId: string,
  brokerId: string,
  purpose: unknown,
  originUrl = '',
): Promise<{
  status: number;
  body: {
    ok: boolean;
    brokerId?: UnifiedCloudBrokerId;
    purpose?: CloudBrokerPurpose;
    purposes?: Record<string, CloudBrokerPurpose>;
    message?: string;
    error?: string;
  };
}> {
  const cleanId = String(brokerId || '').trim().toLowerCase();
  if (!isValidUnifiedCloudBrokerId(cleanId)) {
    return { status: 400, body: { ok: false, error: `Unsupported brokerId: ${brokerId}` } };
  }
  if (!env.DB) {
    return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  }
  const cleanPurpose = normalizeCloudBrokerPurpose(purpose);
  if (cleanId === 'binance' && cleanPurpose !== 'data') {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'Binance BYO supports Read-Only Market Data mode only (live order execution is not enabled).',
      },
    };
  }
  await ensureBrokerPurposeSchema(env.DB);
  await env.DB.prepare(
    `INSERT INTO user_broker_purposes (user_id, broker_id, purpose, updated_at_ms)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       purpose = excluded.purpose,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(userId, cleanId, cleanPurpose, Date.now())
    .run();

  // Mirror cleanly into cTrader / MT5 / Exness Direct API dedicated state tables independently
  if (cleanId === 'ctrader') {
    await updateCTraderConnectionPurpose(env, userId, cleanPurpose).catch(() => {});
  } else if (cleanId === 'mt5') {
    await updateMt5CloudPurpose(env, userId, originUrl, cleanPurpose).catch(() => {});
  } else if (cleanId === 'exness') {
    await updateExnessDirectPurpose(env, userId, cleanPurpose).catch(() => {});
  } else {
    clearIndianBrokerIsolateCaches(userId);
  }

  const purposes = await listUserBrokerPurposes(env, userId);
  return {
    status: 200,
    body: {
      ok: true,
      brokerId: cleanId,
      purpose: cleanPurpose,
      purposes,
      message: `${cleanId.toUpperCase()} synced across Desktop, Web & Mobile as ${
        cleanPurpose === 'data'
          ? 'Data Feed Only'
          : cleanPurpose === 'trading'
            ? 'Live Trading Only'
            : 'Data Feed + Live Trading'
      }.`,
    },
  };
}

/**
 * Server-side enforcement of `Data Feed Only` lock across ALL 14 brokers.
 * Returns null if live trading is allowed, or a 403 error payload if locked in Data-Only mode.
 */
export async function checkBrokerTradingPurposeAllowed(
  env: WorkerEnv,
  userId: string,
  brokerId: string,
): Promise<{ status: 403; body: { ok: false; code: 'READ_ONLY_DATA_MODE'; error: string } } | null> {
  const cleanId = String(brokerId || '').trim().toLowerCase();
  if (!isValidUnifiedCloudBrokerId(cleanId)) return null;
  const purpose = await getUserBrokerPurpose(env, userId, cleanId);
  if (purpose === 'data') {
    return {
      status: 403,
      body: {
        ok: false,
        code: 'READ_ONLY_DATA_MODE',
        error: `${cleanId.toUpperCase()} is synced in Data Feed Only mode. Switch to Live Trading or Both to execute live orders.`,
      },
    };
  }
  return null;
}

export interface UnifiedCloudBrokerSyncState {
  ok: true;
  syncedAtMs: number;
  purposes: Record<string, CloudBrokerPurpose>;
  indian: UserBrokerConnectionView[];
  primaryIndianDataBroker: string | null;
  coindcx: CoinDcxLiveStatusView;
  delta: DeltaLiveStatusView;
  binance: BinanceByoStatusView;
  ctrader: Awaited<ReturnType<typeof getCTraderLiveStatus>>;
  mt5: Mt5CloudStatus;
  exnessApi: ExnessDirectStatusView;
  connectedBrokerIds: UnifiedCloudBrokerId[];
  activeDataBrokers: {
    indian: string | null;
    forex: 'exness_api' | 'mt5' | 'ctrader' | null;
    binance: boolean;
  };
}

/**
 * Single-call per-user cross-platform broker sync state (`GET /api/brokers/sync-state`).
 * Used by Desktop, Web, and Android Mobile to stay 100% synchronized from a single broker login.
 */
export async function buildUnifiedBrokerSyncState(
  env: WorkerEnv,
  userId: string,
  originUrl: string | null = null,
): Promise<UnifiedCloudBrokerSyncState> {
  const [purposes, indian, coindcx, delta, binance, ctrader, mt5, exnessApi] = await Promise.all([
    listUserBrokerPurposes(env, userId).catch(() => ({} as Record<string, CloudBrokerPurpose>)),
    listUserBrokerConnections(env, userId).catch(() => []),
    getCoinDcxLiveStatus(env, userId).catch(() => ({
      connected: false,
      verified: false,
      maskedKey: null,
      clientLabel: null,
      defaultMarginCurrency: 'INR' as const,
      defaultLeverage: 5,
      defaultMarginMode: 'isolated' as const,
      connectedAtMs: null,
      updatedAtMs: null,
    })),
    getDeltaLiveStatus(env, userId).catch(() => ({
      connected: false,
      verified: false,
      maskedKey: null,
      environment: 'india' as const,
      defaultLeverage: 5,
      connectedAtMs: null,
      updatedAtMs: null,
    })),
    getBinanceByoStatus(env, userId).catch(() => ({
      connected: false,
      verified: false,
      maskedKey: null,
      connectedAtMs: null,
      updatedAtMs: null,
    })),
    getCTraderLiveStatus(env, userId).catch(() => ({
      connected: false,
      verified: false,
      appOAuthConfigured: false,
      authSource: null,
      connectionPurpose: 'both' as const,
      maskedLabel: null,
      environment: 'demo' as const,
      selectedAccountId: null,
      selectedAccount: null,
      accounts: [],
      tokenExpiresAtMs: null,
      connectedAtMs: null,
      updatedAtMs: null,
    })),
    getMt5CloudStatus(env, userId, originUrl).catch(() => ({
      connected: false,
      eaOnline: false,
      bridgeUrl: originUrl ? `${originUrl.replace(/\/+$/, '')}/api/mt5` : null,
      tokenPreview: null,
      connectionPurpose: 'both' as const,
      eaVersion: null,
      lastHeartbeatMs: null,
      heartbeatCount: 0,
      account: null,
      positionsCount: 0,
      ordersCount: 0,
      quotesCount: 0,
      watchedSymbols: [],
      updatedAtMs: null,
    })),
    getExnessDirectStatus(env, userId).catch(() => ({
      connected: false,
      verified: false,
      connectionPurpose: 'both' as const,
      accountId: null,
      accountName: null,
      accountType: null,
      isDemo: false,
      currency: null,
      leverage: null,
      tradeMode: null,
      accountStatus: null,
      executionMode: null,
      maskedKey: null,
      discoveryHost: null,
      accessPointHost: null,
      connectedAtMs: null,
      updatedAtMs: null,
    })),
  ]);

  // Merge dedicated cTrader, MT5 & Exness Direct API purposes independently so callers see one canonical map
  const mergedPurposes: Record<string, CloudBrokerPurpose> = { ...purposes };
  if (ctrader.connected && ctrader.connectionPurpose && !mergedPurposes.ctrader) {
    mergedPurposes.ctrader = ctrader.connectionPurpose;
  }
  if (mt5.connected && mt5.connectionPurpose && !mergedPurposes.mt5) {
    mergedPurposes.mt5 = mt5.connectionPurpose;
  }
  if (exnessApi.connected && exnessApi.connectionPurpose && !mergedPurposes.exness) {
    mergedPurposes.exness = exnessApi.connectionPurpose;
  }

  const connectedBrokerIds: UnifiedCloudBrokerId[] = [];
  for (const item of indian) {
    if (item.connected && isValidUnifiedCloudBrokerId(item.brokerId)) {
      connectedBrokerIds.push(item.brokerId);
    }
  }
  if (coindcx.connected) connectedBrokerIds.push('coindcx');
  if (delta.connected) connectedBrokerIds.push('delta');
  if (binance.connected) connectedBrokerIds.push('binance');
  if (ctrader.connected) connectedBrokerIds.push('ctrader');
  if (exnessApi.connected) connectedBrokerIds.push('exness');
  if (mt5.connected) connectedBrokerIds.push('mt5');

  // Resolve active personal Indian data broker (must be connected AND not restricted to 'trading' only),
  // matching userBrokers.ts order (`is_primary DESC, updated_at_ms DESC`)!
  const dataEligibleIndian = indian
    .filter((c) => c.connected && (mergedPurposes[c.brokerId] ?? 'both') !== 'trading')
    .sort(
      (a, b) =>
        Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)) ||
        Number(b.updatedAtMs || 0) - Number(a.updatedAtMs || 0),
    );
  const primaryIndianDataBroker = dataEligibleIndian[0]?.brokerId ?? null;

  // Resolve active personal Forex/Metals data broker
  let activeForexData: 'exness_api' | 'mt5' | 'ctrader' | null = null;
  if (exnessApi.connected && (mergedPurposes.exness ?? exnessApi.connectionPurpose) !== 'trading') {
    activeForexData = 'exness_api';
  } else if (mt5.connected && mt5.eaOnline && (mergedPurposes.mt5 ?? mt5.connectionPurpose) !== 'trading') {
    activeForexData = 'mt5';
  } else if (ctrader.connected && (mergedPurposes.ctrader ?? ctrader.connectionPurpose) !== 'trading') {
    activeForexData = 'ctrader';
  }

  return {
    ok: true,
    syncedAtMs: Date.now(),
    purposes: mergedPurposes,
    indian,
    primaryIndianDataBroker,
    coindcx,
    delta,
    binance,
    ctrader,
    mt5,
    exnessApi,
    connectedBrokerIds,
    activeDataBrokers: {
      indian: primaryIndianDataBroker,
      forex: activeForexData,
      binance: Boolean(binance.connected),
    },
  };
}
