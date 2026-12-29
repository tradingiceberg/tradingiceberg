/**
 * Binance Personal Read-Only API Key BYO Vault & Per-User Market Data Proxy
 * for Insiderview Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Security & Compliance:
 *  - Strict BYO-Broker Mode: requires the user's OWN personal Binance Read-Only API Key.
 *    NEVER requests or stores a Binance API Secret (zero trading/withdrawal surface).
 *  - Stores the user's key in `user_broker_connections` under `broker_id = 'binance_readonly'`,
 *    encrypted at rest with per-user AES-256-GCM HKDF (`userBrokers.ts`).
 *  - Verifies the key live against Binance `MARKET_DATA` endpoint
 *    `GET /api/v3/historicalTrades?symbol=BTCUSDT&limit=1` with `X-MBX-APIKEY` (rejects `-2014` / `-2015` / 401).
 *  - Serves `/api/market/candles` & `/api/market/quote` for `BINANCE_SPOT` / `BINANCE_FUTURES`
 *    strictly authenticated with the calling user's decrypted personal key.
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

export interface BinanceByoStatusView {
  connected: boolean;
  verified: boolean;
  maskedKey: string | null;
  geoRestrictedEdge?: boolean;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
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

function normalizeBinanceSymbol(rawSymbol: string): string {
  let s = rawSymbol.trim().toUpperCase();
  if (s.includes(':')) {
    s = s.split(':').pop() || s;
  }
  s = s.replace(/(\.P|-PERP|_PERP)$/i, '');
  s = s.replace(/[^A-Z0-9]/g, '');
  return s;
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

      if (resp.ok) {
        const parsed = await resp.json().catch(() => null);
        if (Array.isArray(parsed)) {
          return {
            ok: true,
            verified: true,
            message: 'Binance Read-Only API key verified live.',
          };
        }
      }

      if (resp.status === 451) {
        sawGeoRestriction = true;
        continue;
      }

      const errJson = (await resp.json().catch(() => ({}))) as { code?: number; msg?: string };
      const binanceCode = typeof errJson.code === 'number' ? errJson.code : 0;
      if (resp.status === 401 || resp.status === 403 || binanceCode === -2014 || binanceCode === -2015) {
        return {
          ok: false,
          verified: false,
          error:
            errJson.msg && typeof errJson.msg === 'string'
              ? `Binance rejected this API key (${errJson.msg}). Verify the key is active with "Enable Reading" enabled.`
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
        'Binance Read-Only API key encrypted in your Cloud Vault (this Cloudflare edge region is geo-restricted by Binance; Insiderview Desktop streams directly from your PC IP).',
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

    return {
      apiKey,
      verified: Boolean(row.verified),
      maskedKey: creds.maskedKey || row.client_label || maskBrokerLabel(apiKey),
    };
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

    return {
      connected: true,
      verified: Boolean(row.verified),
      maskedKey: row.client_label || null,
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

  await ensureUserBrokersSchema(env.DB);
  const encryptedPayload = await encryptBrokerCredentials(
    env,
    userId,
    payload as unknown as Record<string, unknown>,
    BINANCE_BYO_BROKER_ID,
  );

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
      nowMs,
      nowMs,
    )
    .run();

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
        connectedAtMs: nowMs,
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
  const creds = await loadDecryptedBinanceCredentials(env, userId);
  if (!creds) return null;

  const isFutures =
    params.provider.trim().toUpperCase().includes('FUTURES') ||
    params.symbol.trim().toUpperCase().endsWith('.P');
  const symbol = normalizeBinanceSymbol(params.symbol);
  if (!symbol) return null;

  const intervalSpec = BINANCE_KLINE_INTERVALS[params.timeframe.trim()] ?? BINANCE_KLINE_INTERVALS['1h'];
  const effectiveInterval = isFutures && intervalSpec.interval === '1s' ? '1m' : intervalSpec.interval;
  const durationMs = isFutures && intervalSpec.interval === '1s' ? 60_000 : intervalSpec.durationMs;
  const safeLimit = Math.max(10, Math.min(1000, Math.floor(params.limit || 300)));

  const qs = new URLSearchParams({
    symbol,
    interval: effectiveInterval,
    limit: String(safeLimit),
  });
  if (params.endTimeMs && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0) {
    qs.set('endTime', String(Math.floor(params.endTimeMs)));
  }

  const hosts = isFutures ? [BINANCE_FUTURES_HOST] : [...BINANCE_SPOT_HOSTS];
  const path = isFutures ? '/fapi/v1/klines' : '/api/v3/klines';
  const nowMs = Date.now();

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
      if (!resp.ok) continue;
      const rows = (await resp.json().catch(() => null)) as Array<Array<string | number>> | null;
      if (!Array.isArray(rows) || rows.length === 0) continue;

      const candles: CloudOhlcCandle[] = [];
      for (const row of rows) {
        if (!Array.isArray(row) || row.length < 6) continue;
        const openTimeMs = Number(row[0]);
        const open = Number(row[1]);
        const high = Number(row[2]);
        const low = Number(row[3]);
        const close = Number(row[4]);
        const volume = Math.max(0, Number(row[5]) || 0);
        const takerBuyVol = row.length >= 10 ? Math.max(0, Number(row[9]) || 0) : undefined;
        if (!Number.isFinite(openTimeMs) || !Number.isFinite(open) || !Number.isFinite(close) || close <= 0) {
          continue;
        }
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
          isComplete: openTimeMs + durationMs <= nowMs,
        });
      }

      if (candles.length > 0) {
        return {
          provider: isFutures ? 'BINANCE_FUTURES' : 'BINANCE_SPOT',
          symbol,
          source: isFutures ? 'binance_byo_futures' : 'binance_byo_spot',
          candles,
        };
      }
    } catch {
      // Try next official Binance host
    } finally {
      clear();
    }
  }

  return null;
}

export async function fetchPersonalBinanceQuote(
  env: WorkerEnv,
  userId: string,
  provider: string,
  rawSymbol: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<CloudQuoteResponse | null> {
  const creds = await loadDecryptedBinanceCredentials(env, userId);
  if (!creds) return null;

  const isFutures =
    provider.trim().toUpperCase().includes('FUTURES') ||
    rawSymbol.trim().toUpperCase().endsWith('.P');
  const symbol = normalizeBinanceSymbol(rawSymbol);
  if (!symbol) return null;

  const hosts = isFutures ? [BINANCE_FUTURES_HOST] : [...BINANCE_SPOT_HOSTS];
  const path = isFutures ? '/fapi/v1/ticker/24hr' : '/api/v3/ticker/24hr';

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
      if (!resp.ok) continue;
      const data = (await resp.json().catch(() => null)) as Record<string, string | number> | null;
      if (!data) continue;
      const price = Number(data.lastPrice ?? data.price ?? 0);
      if (!Number.isFinite(price) || price <= 0) continue;
      const bid = Number(data.bidPrice ?? price);
      const ask = Number(data.askPrice ?? price);
      const changePercent = Number(data.priceChangePercent ?? 0);
      return {
        ok: true,
        symbol,
        provider: isFutures ? 'BINANCE_FUTURES' : 'BINANCE_SPOT',
        price,
        bid: Number.isFinite(bid) && bid > 0 ? bid : price,
        ask: Number.isFinite(ask) && ask > 0 ? ask : price,
        changePercent: Number.isFinite(changePercent) ? changePercent : null,
        updatedAtMs: Date.now(),
        source: isFutures ? 'binance_byo_futures' : 'binance_byo_spot',
      };
    } catch {
      // Try next host
    } finally {
      clear();
    }
  }

  return null;
}
