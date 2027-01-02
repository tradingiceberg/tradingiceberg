/**
 * Binance Personal Read-Only API Key BYO Vault & Per-User Market Data Proxy
 * for Insiderview Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Security & Compliance:
 *  - Strict BYO-Broker Mode: requires the user's OWN personal Binance Read-Only API Key.
 *    NEVER requests or stores a Binance API Secret (zero trading/withdrawal surface).
 *  - Stores the user's key in `user_broker_connections` under `broker_id = 'binance_readonly'`,
 *    encrypted at rest with per-user AES-256-GCM HKDF + broker-scoped AAD (`userBrokers.ts`).
 *  - Verifies the key live against Binance `MARKET_DATA` endpoint
 *    `GET /api/v3/historicalTrades?symbol=BTCUSDT&limit=1` with `X-MBX-APIKEY` (rejects `-2014` / `-2015` / 401).
 *  - Serves `/api/market/candles`, `/api/market/quote`, `/api/market/tickers?scope=BINANCE`,
 *    and 24/7 Cloud Alerts strictly authenticated with the calling user's decrypted personal key.
 */

import type { CloudOhlcCandle, CloudQuoteResponse, WorkerEnv } from './types';
import {
  decryptBrokerCredentialsDetailed,
  encryptBrokerCredentials,
  ensureUserBrokersSchema,
  maskBrokerLabel,
  type BrokerFetchLike,
} from './userBrokers';

export const BINANCE_BYO_BROKER_ID = 'binance_readonly';
const BINANCE_TIMEOUT_MS = 8_000;
const BINANCE_CREDS_CACHE_TTL_MS = 60_000;
const BINANCE_CREDS_CACHE_MAX = 64;
const BINANCE_CANDLE_CACHE_MAX = 192;
const BINANCE_BULK_TICKER_CACHE_TTL_MS = 10_000;
const BINANCE_BULK_TICKER_CACHE_MAX = 64;

const binanceCredsCache = new Map<
  string,
  { creds: { apiKey: string; verified: boolean; maskedKey: string }; expiresAtMs: number }
>();
const binanceCandleCache = new Map<
  string,
  {
    result: Extract<PersonalBinanceCandlesResult, { ok: true }>;
    expiresAtMs: number;
  }
>();
const binanceBulkTickerCache = new Map<
  string,
  { source: string; tickers: Record<string, BinanceBulkTickerEntry>; expiresAtMs: number }
>();

function boundedBinanceSet<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.size >= maxSize && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function resolveBinanceCandleCacheTtlMs(durationMs: number, hasEndTime: boolean): number {
  if (hasEndTime) return 180_000;
  if (durationMs <= 1_000) return 5_000;
  if (durationMs <= 300_000) return 15_000;
  if (durationMs <= 1_800_000) return 45_000;
  if (durationMs <= 14_400_000) return 90_000;
  return 180_000;
}

export function clearBinanceByoCaches(userId?: string): void {
  if (!userId) {
    binanceCredsCache.clear();
    binanceCandleCache.clear();
    binanceBulkTickerCache.clear();
    return;
  }
  binanceCredsCache.delete(userId);
  const prefix = `${userId}::`;
  for (const map of [binanceCandleCache, binanceBulkTickerCache] as const) {
    for (const k of Array.from(map.keys())) {
      if (k.startsWith(prefix)) map.delete(k);
    }
  }
}

const BINANCE_SPOT_HOSTS = [
  'https://api.binance.com',
  'https://api1.binance.com',
  'https://api2.binance.com',
  'https://api3.binance.com',
  'https://api4.binance.com',
] as const;

const BINANCE_FUTURES_HOST = 'https://fapi.binance.com';

const BINANCE_KLINE_INTERVALS: Record<string, { interval: string; durationMs: number }> = {
  '1s': { interval: '1s', durationMs: 1_000 },
  '1m': { interval: '1m', durationMs: 60_000 },
  '3m': { interval: '3m', durationMs: 180_000 },
  '5m': { interval: '5m', durationMs: 300_000 },
  '15m': { interval: '15m', durationMs: 900_000 },
  '30m': { interval: '30m', durationMs: 1_800_000 },
  '1h': { interval: '1h', durationMs: 3_600_000 },
  '2h': { interval: '2h', durationMs: 7_200_000 },
  '4h': { interval: '4h', durationMs: 14_400_000 },
  '6h': { interval: '6h', durationMs: 21_600_000 },
  '8h': { interval: '8h', durationMs: 28_800_000 },
  '12h': { interval: '12h', durationMs: 43_200_000 },
  '1D': { interval: '1d', durationMs: 86_400_000 },
  '1d': { interval: '1d', durationMs: 86_400_000 },
  '3D': { interval: '3d', durationMs: 259_200_000 },
  '3d': { interval: '3d', durationMs: 259_200_000 },
  '1W': { interval: '1w', durationMs: 604_800_000 },
  '1w': { interval: '1w', durationMs: 604_800_000 },
  '1M': { interval: '1M', durationMs: 2_592_000_000 },
};

export const TOP_BINANCE_WATCHLIST_SYMBOLS: readonly string[] = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'SUIUSDT',
  'TRXUSDT',
  'DOTUSDT',
  'LTCUSDT',
  'UNIUSDT',
  'NEARUSDT',
  'APTUSDT',
  'TONUSDT',
  'PEPEUSDT',
  'SHIBUSDT',
  'ARBUSDT',
  'OPUSDT',
  'INJUSDT',
  'AAVEUSDT',
  'RENDERUSDT',
  'FETUSDT',
];

export interface BinanceByoStatusView {
  connected: boolean;
  verified: boolean;
  maskedKey: string | null;
  geoRestrictedEdge?: boolean;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

export type BinanceByoErrorReason =
  | 'NOT_CONNECTED'
  | 'GEO_RESTRICTED'
  | 'KEY_REJECTED'
  | 'RATE_LIMITED'
  | 'UNSUPPORTED_TIMEFRAME'
  | 'UPSTREAM_ERROR';

export interface BinanceByoFailure {
  ok: false;
  reason: BinanceByoErrorReason;
  retryAfterSec?: number;
  error: string;
}

interface BinanceStoredCredentials {
  brokerId: typeof BINANCE_BYO_BROKER_ID;
  apiKey: string;
  maskedKey: string;
  geoRestrictedEdge?: boolean;
  savedAtMs: number;
}

export function isValidBinanceApiKeyFormat(raw: string): boolean {
  const clean = raw.trim();
  return /^[A-Za-z0-9]{32,128}$/.test(clean);
}

function isFuturesBinanceTarget(provider: string, rawSymbol: string): boolean {
  const upperProv = provider.trim().toUpperCase();
  const upperSym = rawSymbol.trim().toUpperCase();
  return (
    upperProv.includes('FUTURES') ||
    upperSym.startsWith('BINANCE_FUTURES:') ||
    upperSym.startsWith('BINANCE:FUTURES:') ||
    /(\.P|-PERP|_PERP)$/i.test(upperSym)
  );
}

function normalizeBinanceSymbol(rawSymbol: string): string {
  let s = rawSymbol.trim().toUpperCase();
  if (s.includes(':')) {
    s = s.split(':').pop() || s;
  }
  s = s.replace(/(\.P|-PERP|_PERP)$/i, '');
  s = s.replace(/[^A-Z0-9]/g, '');
  return s;
}

function parseRetryAfterSec(resp: Response): number {
  const raw = resp.headers?.get?.('Retry-After');
  const parsed = raw ? Number(raw.trim()) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.min(300, Math.max(5, Math.ceil(parsed)));
  }
  return resp.status === 418 ? 120 : 30;
}

function withTimeout(ms = BINANCE_TIMEOUT_MS): { signal?: AbortSignal; clear: () => void } {
  if (typeof AbortController === 'undefined') return { clear: () => {} };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  return { signal: ac.signal, clear: () => clearTimeout(timer) };
}

export async function verifyBinanceReadOnlyApiKey(
  rawApiKey: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{
  ok: boolean;
  verified: boolean;
  geoRestrictedEdge?: boolean;
  message?: string;
  error?: string;
}> {
  const apiKey = rawApiKey.trim();
  if (!isValidBinanceApiKeyFormat(apiKey)) {
    return {
      ok: false,
      verified: false,
      error:
        'Invalid Binance API Key format. Paste your 64-character Read-Only API Key from Binance API Management (do not paste an API Secret).',
    };
  }

  let sawGeoRestriction = false;
  let lastNetworkError = '';

  for (const host of BINANCE_SPOT_HOSTS) {
    const { signal, clear } = withTimeout();
    try {
      const resp = await fetchFn(`${host}/api/v3/historicalTrades?symbol=BTCUSDT&limit=1`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-MBX-APIKEY': apiKey,
        },
        signal,
      });

      const parsed = await resp.json().catch(() => null);

      if (resp.ok && Array.isArray(parsed)) {
        return {
          ok: true,
          verified: true,
          message: 'Binance Read-Only API key verified live.',
        };
      }

      if (resp.status === 451) {
        sawGeoRestriction = true;
        continue;
      }

      if (resp.status === 429 || resp.status === 418) {
        return {
          ok: false,
          verified: false,
          error: `Binance rate limit active (HTTP ${resp.status}). Please retry in ${parseRetryAfterSec(resp)}s.`,
        };
      }

      const errObj =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as { code?: number; msg?: string })
          : {};
      const binanceCode = typeof errObj.code === 'number' ? errObj.code : 0;
      if (resp.status === 401 || resp.status === 403 || binanceCode === -2014 || binanceCode === -2015) {
        return {
          ok: false,
          verified: false,
          error:
            errObj.msg && typeof errObj.msg === 'string'
              ? `Binance rejected this API key (${errObj.msg}). Verify the key is active with "Enable Reading" enabled.`
              : 'Binance rejected this API key. Check that you pasted the exact Read-Only API Key and that IP restrictions allow access.',
        };
      }

      lastNetworkError = `Binance returned HTTP ${resp.status}`;
    } catch (err) {
      lastNetworkError = err instanceof Error ? err.message : 'Network error contacting Binance';
    } finally {
      clear();
    }
  }

  if (sawGeoRestriction) {
    return {
      ok: true,
      verified: false,
      geoRestrictedEdge: true,
      message:
        'Binance Read-Only API key encrypted in your Cloud Vault (unverified: this Cloudflare edge region is geo-restricted by Binance; TradingIceberg Desktop streams directly from your PC IP).',
    };
  }

  return {
    ok: false,
    verified: false,
    error: lastNetworkError || 'Could not reach Binance API to verify your key. Please retry.',
  };
}

async function loadDecryptedBinanceCredentials(
  env: WorkerEnv,
  userId: string,
): Promise<{ apiKey: string; verified: boolean; maskedKey: string } | null> {
  if (!env.DB || !userId) return null;
  const cachedCreds = binanceCredsCache.get(userId);
  if (cachedCreds && cachedCreds.expiresAtMs > Date.now()) {
    return cachedCreds.creds;
  }
  try {
    await ensureUserBrokersSchema(env.DB);
    const row = await env.DB.prepare(
      `SELECT encrypted_payload, status, verified, client_label
       FROM user_broker_connections
       WHERE user_id = ? AND broker_id = ? LIMIT 1`,
    )
      .bind(userId, BINANCE_BYO_BROKER_ID)
      .first<{
        encrypted_payload: string;
        status: string;
        verified: number;
        client_label: string;
      }>();

    if (!row || row.status !== 'connected' || !row.encrypted_payload) {
      return null;
    }

    const dec = await decryptBrokerCredentialsDetailed(
      env,
      userId,
      row.encrypted_payload,
      BINANCE_BYO_BROKER_ID,
    );
    if (!dec.data) return null;
    const creds = dec.data as Partial<BinanceStoredCredentials>;
    if (typeof creds.brokerId === 'string' && creds.brokerId.trim() && creds.brokerId.trim() !== BINANCE_BYO_BROKER_ID) {
      return null;
    }
    const apiKey = typeof creds.apiKey === 'string' ? creds.apiKey.trim() : '';
    if (!apiKey) return null;

    if (dec.needsReEncrypt) {
      try {
        const upgraded = await encryptBrokerCredentials(
          env,
          userId,
          { ...creds, brokerId: BINANCE_BYO_BROKER_ID } as unknown as Record<string, unknown>,
          BINANCE_BYO_BROKER_ID,
        );
        await env.DB.prepare(
          `UPDATE user_broker_connections SET encrypted_payload = ?, updated_at_ms = ?
           WHERE user_id = ? AND broker_id = ? AND encrypted_payload = ?`,
        )
          .bind(upgraded, Date.now(), userId, BINANCE_BYO_BROKER_ID, row.encrypted_payload)
          .run();
      } catch {
        // Non-fatal lazy re-encryption
      }
    }

    const resolved = {
      apiKey,
      verified: Boolean(row.verified),
      maskedKey: creds.maskedKey || row.client_label || maskBrokerLabel(apiKey),
    };
    boundedBinanceSet(
      binanceCredsCache,
      userId,
      { creds: resolved, expiresAtMs: Date.now() + BINANCE_CREDS_CACHE_TTL_MS },
      BINANCE_CREDS_CACHE_MAX,
    );
    return resolved;
  } catch {
    return null;
  }
}

export async function getBinanceByoStatus(
  env: WorkerEnv,
  userId: string,
): Promise<BinanceByoStatusView> {
  if (!env.DB || !userId) {
    return {
      connected: false,
      verified: false,
      maskedKey: null,
      connectedAtMs: null,
      updatedAtMs: null,
    };
  }
  try {
    await ensureUserBrokersSchema(env.DB);
    const row = await env.DB.prepare(
      `SELECT status, verified, client_label, connected_at_ms, updated_at_ms
       FROM user_broker_connections
       WHERE user_id = ? AND broker_id = ? LIMIT 1`,
    )
      .bind(userId, BINANCE_BYO_BROKER_ID)
      .first<{
        status: string;
        verified: number;
        client_label: string;
        connected_at_ms: number;
        updated_at_ms: number;
      }>();

    if (!row || row.status !== 'connected') {
      return {
        connected: false,
        verified: false,
        maskedKey: null,
        connectedAtMs: null,
        updatedAtMs: null,
      };
    }

    const verified = Boolean(row.verified);
    return {
      connected: true,
      verified,
      maskedKey: row.client_label || null,
      ...(!verified ? { geoRestrictedEdge: true } : {}),
      connectedAtMs: Number(row.connected_at_ms) || null,
      updatedAtMs: Number(row.updated_at_ms) || null,
    };
  } catch {
    return {
      connected: false,
      verified: false,
      maskedKey: null,
      connectedAtMs: null,
      updatedAtMs: null,
    };
  }
}

export async function connectBinanceByoApiKey(
  env: WorkerEnv,
  userId: string,
  rawApiKey: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{
  status: number;
  body: {
    ok: boolean;
    message?: string;
    error?: string;
    status?: BinanceByoStatusView;
  };
}> {
  if (!env.DB) {
    return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  }

  const apiKey = String(rawApiKey || '').trim();
  const verifyRes = await verifyBinanceReadOnlyApiKey(apiKey, fetchFn);
  if (!verifyRes.ok) {
    return {
      status: 400,
      body: { ok: false, error: verifyRes.error || 'Binance API key verification failed.' },
    };
  }

  const nowMs = Date.now();
  const maskedKey = maskBrokerLabel(apiKey);
  const payload: BinanceStoredCredentials = {
    brokerId: BINANCE_BYO_BROKER_ID,
    apiKey,
    maskedKey,
    ...(verifyRes.geoRestrictedEdge ? { geoRestrictedEdge: true } : {}),
    savedAtMs: nowMs,
  };

  let encryptedPayload: string;
  try {
    await ensureUserBrokersSchema(env.DB);
    encryptedPayload = await encryptBrokerCredentials(
      env,
      userId,
      payload as unknown as Record<string, unknown>,
      BINANCE_BYO_BROKER_ID,
    );
  } catch (err) {
    return {
      status: 500,
      body: {
        ok: false,
        error: err instanceof Error ? err.message : 'Server vault encryption is temporarily unavailable.',
      },
    };
  }

  const existingRow = await env.DB.prepare(
    `SELECT connected_at_ms FROM user_broker_connections WHERE user_id = ? AND broker_id = ? LIMIT 1`,
  )
    .bind(userId, BINANCE_BYO_BROKER_ID)
    .first<{ connected_at_ms?: number }>()
    .catch(() => null);
  const preservedConnectedAtMs =
    existingRow && typeof existingRow.connected_at_ms === 'number' && existingRow.connected_at_ms > 0
      ? existingRow.connected_at_ms
      : nowMs;

  await env.DB.prepare(
    `INSERT INTO user_broker_connections (
       user_id, broker_id, status, verified, is_primary, connect_mode, client_label,
       encrypted_payload, connected_at_ms, updated_at_ms
     ) VALUES (?, ?, 'connected', ?, 0, 'manual', ?, ?, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       status = 'connected',
       verified = excluded.verified,
       connect_mode = 'manual',
       client_label = excluded.client_label,
       encrypted_payload = excluded.encrypted_payload,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(
      userId,
      BINANCE_BYO_BROKER_ID,
      verifyRes.verified ? 1 : 0,
      maskedKey,
      encryptedPayload,
      preservedConnectedAtMs,
      nowMs,
    )
    .run();

  clearBinanceByoCaches(userId);

  return {
    status: 200,
    body: {
      ok: true,
      message: verifyRes.message || 'Binance Read-Only API key connected.',
      status: {
        connected: true,
        verified: verifyRes.verified,
        maskedKey,
        ...(verifyRes.geoRestrictedEdge ? { geoRestrictedEdge: true } : {}),
        connectedAtMs: preservedConnectedAtMs,
        updatedAtMs: nowMs,
      },
    },
  };
}

export async function disconnectBinanceByoApiKey(
  env: WorkerEnv,
  userId: string,
): Promise<{
  status: number;
  body: { ok: boolean; message?: string; error?: string; status: BinanceByoStatusView };
}> {
  if (!env.DB) {
    return {
      status: 500,
      body: {
        ok: false,
        error: 'Database unavailable.',
        status: {
          connected: false,
          verified: false,
          maskedKey: null,
          connectedAtMs: null,
          updatedAtMs: null,
        },
      },
    };
  }
  await ensureUserBrokersSchema(env.DB);
  await env.DB.prepare(
    `DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?`,
  )
    .bind(userId, BINANCE_BYO_BROKER_ID)
    .run();

  clearBinanceByoCaches(userId);

  return {
    status: 200,
    body: {
      ok: true,
      message: 'Binance Read-Only API key removed from your Cloud Vault.',
      status: {
        connected: false,
        verified: false,
        maskedKey: null,
        connectedAtMs: null,
        updatedAtMs: null,
      },
    },
  };
}

export type PersonalBinanceCandlesResult =
  | {
      ok: true;
      provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES';
      symbol: string;
      source: string;
      candles: CloudOhlcCandle[];
    }
  | BinanceByoFailure;

export async function fetchPersonalBinanceCandlesDetailed(
  env: WorkerEnv,
  userId: string,
  params: {
    provider: string;
    symbol: string;
    timeframe: string;
    limit: number;
    endTimeMs?: number;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<PersonalBinanceCandlesResult> {
  const creds = await loadDecryptedBinanceCredentials(env, userId);
  if (!creds) {
    return {
      ok: false,
      reason: 'NOT_CONNECTED',
      error: 'Connect your Binance Read-Only API key in Broker Hub to stream Binance market data.',
    };
  }

  const isFutures = isFuturesBinanceTarget(params.provider, params.symbol);
  const symbol = normalizeBinanceSymbol(params.symbol);
  if (!symbol) {
    return { ok: false, reason: 'UPSTREAM_ERROR', error: 'Invalid Binance symbol.' };
  }

  const tfKey = params.timeframe.trim();
  const intervalSpec = BINANCE_KLINE_INTERVALS[tfKey];
  if (!intervalSpec) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_TIMEFRAME',
      error: `Timeframe "${tfKey}" is not supported directly by Binance REST klines.`,
    };
  }
  // Binance USD-M Futures REST API does not offer 1s klines; route 1s via Spot cleanly rather than mislabeling 1m bars as 1s
  const useSpotRouteFor1s = isFutures && intervalSpec.interval === '1s';
  const effectiveInterval = intervalSpec.interval;
  const durationMs = intervalSpec.durationMs;
  const safeLimit = Math.max(10, Math.min(1000, Math.floor(params.limit || 300)));

  const qs = new URLSearchParams({
    symbol,
    interval: effectiveInterval,
    limit: String(safeLimit),
  });
  if (params.endTimeMs && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0) {
    qs.set('endTime', String(Math.floor(params.endTimeMs)));
  }

  const hosts = isFutures && !useSpotRouteFor1s ? [BINANCE_FUTURES_HOST] : [...BINANCE_SPOT_HOSTS];
  const path = isFutures && !useSpotRouteFor1s ? '/fapi/v1/klines' : '/api/v3/klines';
  const nowMs = Date.now();
  const hasExplicitEnd = Boolean(params.endTimeMs && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0);
  const provKey = isFutures ? 'BINANCE_FUTURES' : 'BINANCE_SPOT';
  const baseCachePrefix = `${userId}::${provKey}::${symbol}::${effectiveInterval}::${
    hasExplicitEnd ? Math.floor(params.endTimeMs! / durationMs) : 'latest'
  }`;
  const exactCacheKey = `${baseCachePrefix}::${safeLimit}`;
  const exactHit = binanceCandleCache.get(exactCacheKey);
  if (exactHit && exactHit.expiresAtMs > nowMs) {
    return exactHit.result;
  }
  if (!hasExplicitEnd) {
    for (const [k, v] of binanceCandleCache.entries()) {
      if (k.startsWith(`${baseCachePrefix}::`) && v.expiresAtMs > nowMs && v.result.candles.length >= safeLimit) {
        return {
          ...v.result,
          candles: v.result.candles.slice(-safeLimit),
        };
      }
    }
  }
  let sawGeo451 = false;
  let lastErr = '';

  for (const host of hosts) {
    const { signal, clear } = withTimeout();
    try {
      const resp = await fetchFn(`${host}${path}?${qs.toString()}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-MBX-APIKEY': creds.apiKey,
        },
        signal,
      });

      if (resp.status === 451) {
        sawGeo451 = true;
        continue;
      }
      if (resp.status === 429 || resp.status === 418) {
        const retryAfterSec = parseRetryAfterSec(resp);
        return {
          ok: false,
          reason: 'RATE_LIMITED',
          retryAfterSec,
          error: `Binance rate limit active (HTTP ${resp.status}). Retry in ${retryAfterSec}s.`,
        };
      }
      if (resp.status === 401 || resp.status === 403) {
        clearBinanceByoCaches(userId);
        return {
          ok: false,
          reason: 'KEY_REJECTED',
          error: 'Binance rejected your Read-Only API key. Reconnect a valid key in Broker Hub.',
        };
      }
      if (!resp.ok) {
        lastErr = `Binance klines HTTP ${resp.status}`;
        continue;
      }

      const rows = (await resp.json().catch(() => null)) as Array<Array<string | number>> | null;
      if (!Array.isArray(rows) || rows.length === 0) {
        lastErr = 'Binance returned empty candles.';
        continue;
      }

      const candles: CloudOhlcCandle[] = [];
      for (const row of rows) {
        if (!Array.isArray(row) || row.length < 6) continue;
        const openTimeMs = Number(row[0]);
        const open = Number(row[1]);
        const high = Number(row[2]);
        const low = Number(row[3]);
        const close = Number(row[4]);
        const volume = Math.max(0, Number(row[5]) || 0);
        const closeTimeMs = row.length >= 7 ? Number(row[6]) : NaN;
        const takerBuyVol = row.length >= 10 ? Math.max(0, Number(row[9]) || 0) : undefined;
        if (!Number.isFinite(openTimeMs) || !Number.isFinite(open) || !Number.isFinite(close) || close <= 0) {
          continue;
        }
        const isComplete =
          Number.isFinite(closeTimeMs) && closeTimeMs > openTimeMs
            ? closeTimeMs <= nowMs
            : openTimeMs + durationMs <= nowMs;
        candles.push({
          openTimeMs,
          open,
          high: Math.max(high, open, close),
          low: Math.min(low, open, close),
          close,
          volume,
          ...(typeof takerBuyVol === 'number' && volume > 0
            ? { buyVolume: Math.min(volume, takerBuyVol), sellVolume: Math.max(0, volume - takerBuyVol) }
            : {}),
          isComplete,
        });
      }

      if (candles.length > 0) {
        const result: Extract<PersonalBinanceCandlesResult, { ok: true }> = {
          ok: true,
          provider: isFutures ? 'BINANCE_FUTURES' : 'BINANCE_SPOT',
          symbol,
          source: isFutures ? 'binance_byo_futures' : 'binance_byo_spot',
          candles,
        };
        const ttlMs = resolveBinanceCandleCacheTtlMs(durationMs, hasExplicitEnd);
        boundedBinanceSet(
          binanceCandleCache,
          exactCacheKey,
          { result, expiresAtMs: Date.now() + ttlMs },
          BINANCE_CANDLE_CACHE_MAX,
        );
        return result;
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : 'Binance network error';
    } finally {
      clear();
    }
  }

  if (sawGeo451) {
    return {
      ok: false,
      reason: 'GEO_RESTRICTED',
      error:
        'Binance geo-restricted this Cloudflare edge region (HTTP 451). Use TradingIceberg Desktop (streams directly from your PC IP) or connect CoinDCX / Delta Exchange.',
    };
  }

  return {
    ok: false,
    reason: 'UPSTREAM_ERROR',
    error: lastErr || 'Unable to load Binance candles right now.',
  };
}

export async function fetchPersonalBinanceCandles(
  env: WorkerEnv,
  userId: string,
  params: {
    provider: string;
    symbol: string;
    timeframe: string;
    limit: number;
    endTimeMs?: number;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{
  provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES';
  symbol: string;
  source: string;
  candles: CloudOhlcCandle[];
} | null> {
  const res = await fetchPersonalBinanceCandlesDetailed(env, userId, params, fetchFn);
  if (!res.ok) return null;
  return {
    provider: res.provider,
    symbol: res.symbol,
    source: res.source,
    candles: res.candles,
  };
}

export type PersonalBinanceQuoteResult =
  | { ok: true; quote: CloudQuoteResponse }
  | BinanceByoFailure;

export async function fetchPersonalBinanceQuoteDetailed(
  env: WorkerEnv,
  userId: string,
  provider: string,
  rawSymbol: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<PersonalBinanceQuoteResult> {
  const creds = await loadDecryptedBinanceCredentials(env, userId);
  if (!creds) {
    return {
      ok: false,
      reason: 'NOT_CONNECTED',
      error: 'Connect your Binance Read-Only API key in Broker Hub to stream Binance quotes.',
    };
  }

  const isFutures = isFuturesBinanceTarget(provider, rawSymbol);
  const symbol = normalizeBinanceSymbol(rawSymbol);
  if (!symbol) {
    return { ok: false, reason: 'UPSTREAM_ERROR', error: 'Invalid Binance symbol.' };
  }

  const hosts = isFutures ? [BINANCE_FUTURES_HOST] : [...BINANCE_SPOT_HOSTS];
  const path = isFutures ? '/fapi/v1/ticker/24hr' : '/api/v3/ticker/24hr';
  let sawGeo451 = false;
  let lastErr = '';

  for (const host of hosts) {
    const { signal, clear } = withTimeout();
    try {
      const resp = await fetchFn(`${host}${path}?symbol=${encodeURIComponent(symbol)}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-MBX-APIKEY': creds.apiKey,
        },
        signal,
      });

      if (resp.status === 451) {
        sawGeo451 = true;
        continue;
      }
      if (resp.status === 429 || resp.status === 418) {
        const retryAfterSec = parseRetryAfterSec(resp);
        return {
          ok: false,
          reason: 'RATE_LIMITED',
          retryAfterSec,
          error: `Binance rate limit active (HTTP ${resp.status}). Retry in ${retryAfterSec}s.`,
        };
      }
      if (resp.status === 401 || resp.status === 403) {
        clearBinanceByoCaches(userId);
        return {
          ok: false,
          reason: 'KEY_REJECTED',
          error: 'Binance rejected your Read-Only API key. Reconnect a valid key in Broker Hub.',
        };
      }
      if (!resp.ok) {
        lastErr = `Binance quote HTTP ${resp.status}`;
        continue;
      }

      const data = (await resp.json().catch(() => null)) as Record<string, string | number> | null;
      if (!data) continue;
      const price = Number(data.lastPrice ?? data.price ?? 0);
      if (!Number.isFinite(price) || price <= 0) continue;

      let bid: number | null =
        data.bidPrice !== undefined && Number.isFinite(Number(data.bidPrice)) && Number(data.bidPrice) > 0
          ? Number(data.bidPrice)
          : null;
      let ask: number | null =
        data.askPrice !== undefined && Number.isFinite(Number(data.askPrice)) && Number(data.askPrice) > 0
          ? Number(data.askPrice)
          : null;

      // Binance Futures /fapi/v1/ticker/24hr omits bidPrice/askPrice; fetch real BBO from bookTicker when missing
      if (isFutures && (bid === null || ask === null)) {
        try {
          const bboResp = await fetchFn(
            `${host}/fapi/v1/ticker/bookTicker?symbol=${encodeURIComponent(symbol)}`,
            {
              method: 'GET',
              headers: { Accept: 'application/json', 'X-MBX-APIKEY': creds.apiKey },
              signal,
            },
          );
          if (bboResp.ok) {
            const bbo = (await bboResp.json().catch(() => null)) as Record<string, string | number> | null;
            const b = Number(bbo?.bidPrice ?? 0);
            const a = Number(bbo?.askPrice ?? 0);
            if (Number.isFinite(b) && b > 0) bid = b;
            if (Number.isFinite(a) && a > 0) ask = a;
          }
        } catch {
          // Leave bid/ask as null rather than fabricating zero-spread bid === ask === price
        }
      }

      const changePercent = Number(data.priceChangePercent ?? NaN);
      return {
        ok: true,
        quote: {
          ok: true,
          symbol,
          provider: isFutures ? 'BINANCE_FUTURES' : 'BINANCE_SPOT',
          price,
          bid,
          ask,
          changePercent: Number.isFinite(changePercent) ? changePercent : null,
          updatedAtMs: Date.now(),
          source: isFutures ? 'binance_byo_futures' : 'binance_byo_spot',
        },
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : 'Binance quote network error';
    } finally {
      clear();
    }
  }

  if (sawGeo451) {
    return {
      ok: false,
      reason: 'GEO_RESTRICTED',
      error:
        'Binance geo-restricted this Cloudflare edge region (HTTP 451). Use TradingIceberg Desktop or connect CoinDCX / Delta Exchange.',
    };
  }

  return {
    ok: false,
    reason: 'UPSTREAM_ERROR',
    error: lastErr || 'Unable to load Binance quote right now.',
  };
}

export async function fetchPersonalBinanceQuote(
  env: WorkerEnv,
  userId: string,
  provider: string,
  rawSymbol: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<CloudQuoteResponse | null> {
  const res = await fetchPersonalBinanceQuoteDetailed(env, userId, provider, rawSymbol, fetchFn);
  return res.ok ? res.quote : null;
}

export interface BinanceBulkTickerEntry {
  symbol: string;
  price: number;
  bid: number | null;
  ask: number | null;
  changePercent: number | null;
  volume?: number;
}

export async function fetchPersonalBinanceBulkTickers(
  env: WorkerEnv,
  userId: string,
  rawSymbols: readonly string[] = TOP_BINANCE_WATCHLIST_SYMBOLS,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<
  | { ok: true; source: string; tickers: Record<string, BinanceBulkTickerEntry> }
  | BinanceByoFailure
> {
  const creds = await loadDecryptedBinanceCredentials(env, userId);
  if (!creds) {
    return {
      ok: false,
      reason: 'NOT_CONNECTED',
      error: 'Connect your Binance Read-Only API key in Broker Hub for Binance watchlist quotes.',
    };
  }

  const symbols = Array.from(
    new Set(rawSymbols.map(normalizeBinanceSymbol).filter((s) => /^[A-Z0-9]{4,20}$/.test(s))),
  ).slice(0, 40);
  if (symbols.length === 0) {
    return { ok: true, source: 'binance_byo_spot', tickers: {} };
  }

  const bulkCacheKey = `${userId}::${[...symbols].sort().join(',')}`;
  const cachedBulk = binanceBulkTickerCache.get(bulkCacheKey);
  if (cachedBulk && cachedBulk.expiresAtMs > Date.now()) {
    return { ok: true, source: cachedBulk.source, tickers: cachedBulk.tickers };
  }

  const symbolsParam = encodeURIComponent(JSON.stringify(symbols));
  let sawGeo451 = false;
  let lastErr = '';

  for (const host of BINANCE_SPOT_HOSTS) {
    const { signal, clear } = withTimeout();
    try {
      const resp = await fetchFn(`${host}/api/v3/ticker/24hr?symbols=${symbolsParam}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-MBX-APIKEY': creds.apiKey,
        },
        signal,
      });

      if (resp.status === 451) {
        sawGeo451 = true;
        continue;
      }
      if (resp.status === 429 || resp.status === 418) {
        const retryAfterSec = parseRetryAfterSec(resp);
        return {
          ok: false,
          reason: 'RATE_LIMITED',
          retryAfterSec,
          error: `Binance rate limit active (HTTP ${resp.status}). Retry in ${retryAfterSec}s.`,
        };
      }
      if (resp.status === 401 || resp.status === 403) {
        return {
          ok: false,
          reason: 'KEY_REJECTED',
          error: 'Binance rejected your Read-Only API key.',
        };
      }
      if (!resp.ok) {
        lastErr = `Binance bulk ticker HTTP ${resp.status}`;
        continue;
      }

      const rows = (await resp.json().catch(() => null)) as Array<Record<string, string | number>> | null;
      if (!Array.isArray(rows)) continue;

      const tickers: Record<string, BinanceBulkTickerEntry> = {};
      for (const row of rows) {
        const sym = normalizeBinanceSymbol(String(row.symbol || ''));
        const price = Number(row.lastPrice ?? 0);
        if (!sym || !Number.isFinite(price) || price <= 0) continue;
        const bid = Number(row.bidPrice ?? NaN);
        const ask = Number(row.askPrice ?? NaN);
        const chp = Number(row.priceChangePercent ?? NaN);
        const vol = Number(row.volume ?? NaN);
        tickers[sym] = {
          symbol: sym,
          price,
          bid: Number.isFinite(bid) && bid > 0 ? bid : null,
          ask: Number.isFinite(ask) && ask > 0 ? ask : null,
          changePercent: Number.isFinite(chp) ? chp : null,
          ...(Number.isFinite(vol) && vol >= 0 ? { volume: vol } : {}),
        };
      }
      boundedBinanceSet(
        binanceBulkTickerCache,
        bulkCacheKey,
        { source: 'binance_byo_spot', tickers, expiresAtMs: Date.now() + BINANCE_BULK_TICKER_CACHE_TTL_MS },
        BINANCE_BULK_TICKER_CACHE_MAX,
      );
      return { ok: true, source: 'binance_byo_spot', tickers };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : 'Network error';
    } finally {
      clear();
    }
  }

  if (sawGeo451) {
    return {
      ok: false,
      reason: 'GEO_RESTRICTED',
      error: 'Binance geo-restricted this Cloudflare edge region (HTTP 451).',
    };
  }
  return {
    ok: false,
    reason: 'UPSTREAM_ERROR',
    error: lastErr || 'Unable to load Binance watchlist quotes.',
  };
}
