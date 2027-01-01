/**
 * Exness Direct Trader API v1 Frontend Client (Desktop, Web & Android Mobile).
 *
 * Talks exclusively to our Cloudflare Edge Worker (`/api/exness/*`) where the user's
 * Ed25519 private key stays encrypted inside the per-user AES-256-GCM vault and is NEVER
 * persisted in browser storage.
 */

import type { BrokerConnectionPurpose } from './trading/brokerConnectionPurpose';
import { isSimulationModeActive } from './simulationFeedEngine';
import { purgeCachedWebCandlesByBroker } from '../mobile/webHistoryCache';

const SIM_EXNESS_BLOCK_ERR =
  'Simulation Mode uses synthetic prices — real Exness Direct API execution is blocked. Exit Simulation Mode to trade live.';

export interface ExnessDirectStatus {
  connected: boolean;
  verified: boolean;
  connectionPurpose: BrokerConnectionPurpose;
  accountId: string | null;
  accountName: string | null;
  accountType: string | null;
  isDemo: boolean;
  currency: string | null;
  leverage: number | null;
  tradeMode: string | null;
  accountStatus: string | null;
  executionMode: string | null;
  maskedKey: string | null;
  discoveryHost: string | null;
  accessPointHost: string | null;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

export interface ExnessDirectAccountInfo {
  accountId: string;
  accountName: string;
  accountType: string;
  streamId: string;
  isDemo: boolean;
  currency: string;
  leverage: number;
  tradeMode: string;
  accountStatus: string;
  executionMode: string;
  balance: number;
  equity: number;
  usedMargin: number;
  freeMargin: number;
  marginLevel: number;
}

export interface ExnessDirectPositionItem {
  positionId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  initialVolume: number;
  openPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  sltpOrderId: string | null;
  commission: number;
  swap: number;
  marginRate: number;
  createTimeMs: number;
}

export interface ExnessDirectOrderItem {
  orderId: string;
  positionId: string | null;
  orderType: string;
  state: string;
  side: 'BUY' | 'SELL';
  symbol: string;
  price: number;
  volume: number;
  stopLoss: number | null;
  takeProfit: number | null;
  createTimeMs: number;
}

export interface ExnessDirectQuoteItem {
  symbol: string;
  brokerSymbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  volume: number;
  timeMs: number;
  digits?: number;
}

export interface ExnessDirectCandleItem {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

export interface ExnessDirectSnapshotResponse {
  ok: boolean;
  account: ExnessDirectAccountInfo | null;
  positions: ExnessDirectPositionItem[];
  orders: ExnessDirectOrderItem[];
  error?: string;
}

function cleanBase(workerUrl: string): string {
  return workerUrl.trim().replace(/\/+$/, '');
}

function authHeaders(token: string, json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

export async function fetchExnessDirectStatus(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<ExnessDirectStatus | null> {
  if (!workerUrl || !authToken) return null;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 8_000) : null;
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/status`, {
      method: 'GET',
      headers: authHeaders(authToken),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; status?: ExnessDirectStatus };
    return data.ok && data.status ? data.status : null;
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function connectExnessDirectApiClient(
  workerUrl: string,
  authToken: string,
  payload: {
    accountId: string;
    apiKey: string;
    privateKey: string;
    discoveryBaseUrl: string;
    connectionPurpose?: BrokerConnectionPurpose;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  status?: ExnessDirectStatus;
  instrumentsCount?: number;
  message?: string;
  error?: string;
}> {
  if (!workerUrl || !authToken) {
    return { ok: false, error: 'Sign in to TradingIceberg Cloud first to connect Exness Direct API.' };
  }
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/connect`, {
      method: 'POST',
      headers: authHeaders(authToken, true),
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: ExnessDirectStatus;
      instrumentsCount?: number;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(res.ok && data.ok),
      status: data.status,
      instrumentsCount: data.instrumentsCount,
      message: data.message,
      error: data.error || (!res.ok ? `HTTP ${res.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error connecting Exness API.' };
  }
}

export async function updateExnessDirectPurposeClient(
  workerUrl: string,
  authToken: string,
  purpose: BrokerConnectionPurpose,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: ExnessDirectStatus; error?: string }> {
  if (!workerUrl || !authToken) return { ok: false, error: 'Sign in required.' };
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/purpose`, {
      method: 'POST',
      headers: authHeaders(authToken, true),
      body: JSON.stringify({ purpose }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: ExnessDirectStatus;
      error?: string;
    };
    return { ok: Boolean(res.ok && data.ok), status: data.status, error: data.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error.' };
  }
}

export async function disconnectExnessDirectApiClient(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (!workerUrl || !authToken) return { ok: false, error: 'Sign in required.' };
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/disconnect`, {
      method: 'DELETE',
      headers: authHeaders(authToken),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    const ok = Boolean(res.ok && data.ok);
    if (ok) {
      void purgeCachedWebCandlesByBroker('EXNESS');
    }
    return { ok, message: data.message, error: data.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error.' };
  }
}

export async function fetchExnessDirectSnapshotClient(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<ExnessDirectSnapshotResponse> {
  if (!workerUrl || !authToken) {
    return { ok: false, account: null, positions: [], orders: [], error: 'Sign in required.' };
  }
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/snapshot`, {
      method: 'GET',
      headers: authHeaders(authToken),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<ExnessDirectSnapshotResponse>;
    return {
      ok: Boolean(res.ok && data.ok),
      account: data.account ?? null,
      positions: Array.isArray(data.positions) ? data.positions : [],
      orders: Array.isArray(data.orders) ? data.orders : [],
      error: data.error,
    };
  } catch (err) {
    return {
      ok: false,
      account: null,
      positions: [],
      orders: [],
      error: err instanceof Error ? err.message : 'Snapshot fetch failed.',
    };
  }
}

export async function fetchExnessDirectInstrumentsClient(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; httpStatus?: number; instruments: string[]; error?: string }> {
  if (!workerUrl || !authToken) return { ok: false, instruments: [], error: 'Sign in required.' };
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/instruments`, {
      method: 'GET',
      headers: authHeaders(authToken),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      instruments?: string[];
      error?: string;
    };
    return {
      ok: Boolean(res.ok && data.ok && Array.isArray(data.instruments)),
      httpStatus: res.status,
      instruments: Array.isArray(data.instruments) ? data.instruments : [],
      error: data.error,
    };
  } catch (err) {
    return {
      ok: false,
      instruments: [],
      error: err instanceof Error ? err.message : 'Instruments fetch failed.',
    };
  }
}

export async function fetchExnessDirectQuoteClient(
  workerUrl: string,
  authToken: string,
  symbol: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; httpStatus?: number; quote?: ExnessDirectQuoteItem; error?: string }> {
  if (!workerUrl || !authToken || !symbol) return { ok: false, error: 'Missing arguments.' };
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 6_000) : null;
  try {
    const res = await fetchFn(
      `${cleanBase(workerUrl)}/api/exness/quote?symbol=${encodeURIComponent(symbol)}`,
      {
        method: 'GET',
        headers: authHeaders(authToken),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      quote?: ExnessDirectQuoteItem;
      error?: string;
    };
    return {
      ok: Boolean(res.ok && data.ok && data.quote),
      httpStatus: res.status,
      quote: data.quote,
      error: data.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Quote fetch failed.' };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function fetchExnessDirectCandlesClient(
  workerUrl: string,
  authToken: string,
  params: { symbol: string; timeframe: string; limit?: number; endTimeMs?: number; fast?: boolean; signal?: AbortSignal },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  httpStatus?: number;
  candles: ExnessDirectCandleItem[];
  brokerSymbol?: string;
  digits?: number;
  hasMoreBefore?: boolean;
  retryAfterSec?: number;
  error?: string;
}> {
  if (!workerUrl || !authToken) return { ok: false, candles: [], error: 'Sign in required.' };
  const timeoutCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timedOut = false;
  const onCallerAbort = () => timeoutCtrl?.abort();
  if (params.signal && timeoutCtrl) {
    if (params.signal.aborted) {
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    params.signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timeoutTimer = timeoutCtrl
    ? setTimeout(() => {
        timedOut = true;
        timeoutCtrl.abort();
      }, 14_000)
    : null;
  try {
    const qs = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: String(params.limit ?? 700),
    });
    if (params.endTimeMs) qs.set('endTimeMs', String(Math.floor(params.endTimeMs)));
    if (params.fast) qs.set('fast', '1');
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/candles?${qs.toString()}`, {
      method: 'GET',
      headers: authHeaders(authToken),
      ...(timeoutCtrl ? { signal: timeoutCtrl.signal } : params.signal ? { signal: params.signal } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      candles?: ExnessDirectCandleItem[];
      brokerSymbol?: string;
      digits?: number;
      hasMoreBefore?: boolean;
      retryAfterSec?: number;
      error?: string;
    };
    return {
      ok: Boolean(res.ok && data.ok),
      httpStatus: res.status,
      candles: Array.isArray(data.candles) ? data.candles : [],
      brokerSymbol: data.brokerSymbol,
      digits: data.digits,
      hasMoreBefore: typeof data.hasMoreBefore === 'boolean' ? data.hasMoreBefore : undefined,
      retryAfterSec: typeof data.retryAfterSec === 'number' ? data.retryAfterSec : undefined,
      error: data.error,
    };
  } catch (err) {
    if (!timedOut && (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError'))) {
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    return {
      ok: false,
      candles: [],
      error: timedOut
        ? 'Exness candle history request timed out; retrying shortly.'
        : err instanceof Error
          ? err.message
          : 'Candles fetch failed.',
    };
  } finally {
    if (timeoutTimer !== null) clearTimeout(timeoutTimer);
    if (params.signal) params.signal.removeEventListener('abort', onCallerAbort);
  }
}

export async function placeExnessDirectOrderClient(
  workerUrl: string,
  authToken: string,
  order: {
    symbol: string;
    side: 'BUY' | 'SELL';
    orderType: 'MARKET' | 'LIMIT' | 'STOP';
    lots: number;
    price?: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    comment?: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  operationId?: string;
  operationStatus?: string;
  message?: string;
  error?: string;
}> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_EXNESS_BLOCK_ERR };
  if (!workerUrl || !authToken) return { ok: false, error: 'Sign in required.' };
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/order`, {
      method: 'POST',
      headers: authHeaders(authToken, true),
      body: JSON.stringify(order),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      operationId?: string;
      operationStatus?: string;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(res.ok && data.ok),
      operationId: data.operationId,
      operationStatus: data.operationStatus,
      message: data.message,
      error: data.error || (!res.ok ? `HTTP ${res.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Order request failed.' };
  }
}

export async function closeExnessDirectPositionClient(
  workerUrl: string,
  authToken: string,
  params: { positionId: string; volume?: number },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; operationId?: string; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_EXNESS_BLOCK_ERR };
  if (!workerUrl || !authToken) return { ok: false, error: 'Sign in required.' };
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/position/close`, {
      method: 'POST',
      headers: authHeaders(authToken, true),
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      operationId?: string;
      message?: string;
      error?: string;
    };
    return { ok: Boolean(res.ok && data.ok), operationId: data.operationId, message: data.message, error: data.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Position close failed.' };
  }
}

export async function amendExnessDirectPositionSlTpClient(
  workerUrl: string,
  authToken: string,
  params: {
    positionId: string;
    symbol?: string;
    sltpOrderId?: string | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; operationId?: string; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_EXNESS_BLOCK_ERR };
  if (!workerUrl || !authToken) return { ok: false, error: 'Sign in required.' };
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/position/sltp`, {
      method: 'PUT',
      headers: authHeaders(authToken, true),
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      operationId?: string;
      message?: string;
      error?: string;
    };
    return { ok: Boolean(res.ok && data.ok), operationId: data.operationId, message: data.message, error: data.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'SL/TP update failed.' };
  }
}

export async function modifyExnessDirectOrderClient(
  workerUrl: string,
  authToken: string,
  params: {
    orderId: string;
    symbol?: string;
    price?: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; operationId?: string; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_EXNESS_BLOCK_ERR };
  if (!workerUrl || !authToken) return { ok: false, error: 'Sign in required.' };
  try {
    const res = await fetchFn(`${cleanBase(workerUrl)}/api/exness/order`, {
      method: 'PATCH',
      headers: authHeaders(authToken, true),
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      operationId?: string;
      message?: string;
      error?: string;
    };
    return { ok: Boolean(res.ok && data.ok), operationId: data.operationId, message: data.message, error: data.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Order modification failed.' };
  }
}

export async function cancelExnessDirectOrderClient(
  workerUrl: string,
  authToken: string,
  orderId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; operationId?: string; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_EXNESS_BLOCK_ERR };
  if (!workerUrl || !authToken) return { ok: false, error: 'Sign in required.' };
  try {
    const res = await fetchFn(
      `${cleanBase(workerUrl)}/api/exness/order?orderId=${encodeURIComponent(orderId)}`,
      { method: 'DELETE', headers: authHeaders(authToken) },
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      operationId?: string;
      message?: string;
      error?: string;
    };
    return { ok: Boolean(res.ok && data.ok), operationId: data.operationId, message: data.message, error: data.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Cancel order failed.' };
  }
}
