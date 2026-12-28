/**
 * Frontend Client for Spotware cTrader Open API v2 (24/7 Cloud Forex, Metals & CFDs)
 * Communicates with the Cloudflare Worker AES-256-GCM Vault & Execution Engine (`/api/ctrader/*`).
 */

import type { CTraderConnectionPurpose, CTraderEnvironment } from './ctrader/ctraderProtocol';
import { isSimulationModeActive } from './simulationFeedEngine';

const SIM_CTRADER_BLOCK_ERR =
  'Simulation Mode uses synthetic prices — real cTrader live execution is blocked. Exit Simulation Mode to trade live.';

export type CTraderAuthSource = 'app_oauth' | 'byok_oauth' | 'byok_token';
export type { CTraderConnectionPurpose };

export interface CTraderAccountItem {
  ctidTraderAccountId: number;
  isLive: boolean;
  traderLogin: number | null;
  brokerTitleShort: string;
  depositCurrency: string;
}

export interface CTraderLiveStatus {
  connected: boolean;
  verified: boolean;
  appOAuthConfigured: boolean;
  authSource: CTraderAuthSource | null;
  connectionPurpose: CTraderConnectionPurpose;
  maskedLabel: string | null;
  environment: CTraderEnvironment;
  selectedAccountId: number | null;
  selectedAccount: CTraderAccountItem | null;
  accounts: CTraderAccountItem[];
  tokenExpiresAtMs: number | null;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

export interface CTraderAccountSummary {
  ctidTraderAccountId: number;
  isLive: boolean;
  traderLogin: number | null;
  brokerTitleShort: string;
  balance: number;
  moneyDigits: number;
  leverage: number;
  depositCurrency: string;
}

export interface CTraderPositionItem {
  positionId: string;
  symbolId: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  volumeCents: number;
  lots: number;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  swap: number;
  commission: number;
  openTimestampMs: number | null;
}

export interface CTraderOrderItem {
  orderId: string;
  symbolId: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  volumeCents: number;
  lots: number;
  limitPrice: number | null;
  stopPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  status: string;
  label?: string;
}

export interface CTraderSymbolItem {
  symbolId: number;
  symbolName: string;
  enabled: boolean;
  description?: string;
}

export interface CTraderCandleItem {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

function cleanBase(workerUrl: string): string {
  return workerUrl.trim().replace(/\/+$/, '');
}

export async function fetchCTraderLiveStatus(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<CTraderLiveStatus | null> {
  if (!workerUrl || !authToken) return null;
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/status`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { ok?: boolean; status?: CTraderLiveStatus };
    return j.ok && j.status ? j.status : null;
  } catch {
    return null;
  }
}

export async function requestCTraderOAuthUrl(
  workerUrl: string,
  authToken: string,
  payload?: { clientId?: string; redirectUri?: string; scope?: 'trading' | 'accounts' },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  loginUrl?: string;
  redirectUri?: string;
  usingAppCredentials?: boolean;
  error?: string;
}> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/oauth-url`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      loginUrl?: string;
      redirectUri?: string;
      usingAppCredentials?: boolean;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      loginUrl: j.loginUrl,
      redirectUri: j.redirectUri,
      usingAppCredentials: j.usingAppCredentials,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to create cTrader OAuth URL.' };
  }
}

export async function connectCTraderOpenApi(
  workerUrl: string,
  authToken: string,
  payload: {
    authCodeOrUrl?: string;
    accessToken?: string;
    refreshToken?: string;
    clientId?: string;
    clientSecret?: string;
    redirectUri?: string;
    preferredAccountId?: number;
    preferredEnvironment?: CTraderEnvironment;
    connectionPurpose?: CTraderConnectionPurpose;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: CTraderLiveStatus; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/connect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: CTraderLiveStatus;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      status: j.status,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'cTrader connection failed.' };
  }
}

export async function disconnectCTraderOpenApi(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/disconnect`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(r.ok && j.ok), message: j.message, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'cTrader disconnect failed.' };
  }
}

export async function selectCTraderActiveAccount(
  workerUrl: string,
  authToken: string,
  ctidTraderAccountId: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: CTraderLiveStatus; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/select-account`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ctidTraderAccountId }),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: CTraderLiveStatus;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      status: j.status,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to switch cTrader account.' };
  }
}

export async function updateCTraderConnectionPurpose(
  workerUrl: string,
  authToken: string,
  connectionPurpose: CTraderConnectionPurpose,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: CTraderLiveStatus; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/purpose`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionPurpose }),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: CTraderLiveStatus;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      status: j.status,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to update cTrader mode.' };
  }
}

export async function fetchCTraderSnapshot(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  account?: CTraderAccountSummary;
  positions: CTraderPositionItem[];
  orders: CTraderOrderItem[];
  error?: string;
}> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/snapshot`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      account?: CTraderAccountSummary;
      positions?: CTraderPositionItem[];
      orders?: CTraderOrderItem[];
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      account: j.account,
      positions: Array.isArray(j.positions) ? j.positions : [],
      orders: Array.isArray(j.orders) ? j.orders : [],
      error: j.error,
    };
  } catch (err) {
    return {
      ok: false,
      positions: [],
      orders: [],
      error: err instanceof Error ? err.message : 'Failed to fetch cTrader snapshot.',
    };
  }
}

export async function fetchCTraderAccountBalance(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; account?: CTraderAccountSummary; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/account-info`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      account?: CTraderAccountSummary;
      error?: string;
    };
    return { ok: Boolean(r.ok && j.ok), account: j.account, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to load cTrader balance.' };
  }
}

export async function fetchCTraderBook(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; positions: CTraderPositionItem[]; orders: CTraderOrderItem[]; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/reconcile`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      positions?: CTraderPositionItem[];
      orders?: CTraderOrderItem[];
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      positions: Array.isArray(j.positions) ? j.positions : [],
      orders: Array.isArray(j.orders) ? j.orders : [],
      error: j.error,
    };
  } catch (err) {
    return {
      ok: false,
      positions: [],
      orders: [],
      error: err instanceof Error ? err.message : 'Failed to sync cTrader positions & orders.',
    };
  }
}

export async function fetchCTraderSymbolList(
  workerUrl: string,
  authToken: string,
  query = '',
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; symbols: CTraderSymbolItem[]; error?: string }> {
  try {
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/symbols${qs}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      symbols?: CTraderSymbolItem[];
      error?: string;
    };
    return { ok: Boolean(r.ok && j.ok), symbols: Array.isArray(j.symbols) ? j.symbols : [], error: j.error };
  } catch (err) {
    return { ok: false, symbols: [], error: err instanceof Error ? err.message : 'Failed to fetch cTrader symbols.' };
  }
}

export interface CTraderLiveQuote {
  ok: true;
  provider: 'CTRADER';
  symbol: string;
  symbolId: number;
  price: number;
  bid: number | null;
  ask: number | null;
  spread: number | null;
  digits: number;
  changePercent: number | null;
  updatedAtMs: number;
  environment: CTraderEnvironment;
  source?: string;
}

export async function fetchCTraderLiveQuote(
  workerUrl: string,
  authToken: string,
  symbol: string,
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  status?: number;
  reauthRequired?: boolean;
  quote?: CTraderLiveQuote;
  error?: string;
}> {
  if (!workerUrl || !authToken || !symbol.trim()) {
    return { ok: false, error: 'Missing cTrader quote parameters.' };
  }
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/ctrader/quote?symbol=${encodeURIComponent(symbol.trim())}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
      },
    );
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      reauthRequired?: boolean;
      quote?: CTraderLiveQuote;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok && j.quote),
      status: r.status,
      reauthRequired: Boolean(j.reauthRequired),
      quote: j.quote,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to fetch live cTrader quote.' };
  }
}

export async function fetchCTraderHistoricalCandles(
  workerUrl: string,
  authToken: string,
  params: { symbol: string; timeframe?: string; limit?: number; fromMs?: number; toMs?: number },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; candles: CTraderCandleItem[]; symbol?: string; digits?: number; error?: string }> {
  try {
    const qs = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe || '15m',
      limit: String(params.limit || 250),
    });
    if (params.fromMs) qs.set('fromMs', String(Math.floor(params.fromMs)));
    if (params.toMs) qs.set('toMs', String(Math.floor(params.toMs)));
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/candles?${qs.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      candles?: CTraderCandleItem[];
      symbol?: string;
      digits?: number;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      candles: Array.isArray(j.candles) ? j.candles : [],
      symbol: j.symbol,
      digits: j.digits,
      error: j.error,
    };
  } catch (err) {
    return { ok: false, candles: [], error: err instanceof Error ? err.message : 'Failed to fetch cTrader candles.' };
  }
}

export async function placeCTraderLiveOrder(
  workerUrl: string,
  authToken: string,
  payload: {
    symbol: string;
    side: 'BUY' | 'SELL';
    orderType: 'MARKET' | 'LIMIT' | 'STOP';
    lots: number;
    limitPrice?: number;
    stopPrice?: number;
    stopLoss?: number;
    takeProfit?: number;
    comment?: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  orderId?: string;
  positionId?: string;
  normalizedLots?: number;
  message?: string;
  error?: string;
}> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_CTRADER_BLOCK_ERR };
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/order`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      orderId?: string;
      positionId?: string;
      normalizedLots?: number;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      orderId: j.orderId,
      positionId: j.positionId,
      normalizedLots: j.normalizedLots,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'cTrader order submission failed.' };
  }
}

export async function cancelCTraderPendingOrder(
  workerUrl: string,
  authToken: string,
  orderId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_CTRADER_BLOCK_ERR };
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/ctrader/order?orderId=${encodeURIComponent(orderId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      },
    );
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(r.ok && j.ok), message: j.message, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'cTrader order cancel failed.' };
  }
}

export async function updateCTraderPositionSlTp(
  workerUrl: string,
  authToken: string,
  payload: { positionId: string; stopLoss?: number | null; takeProfit?: number | null },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_CTRADER_BLOCK_ERR };
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/position/sltp`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(r.ok && j.ok), message: j.message, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'cTrader SL/TP update failed.' };
  }
}

export async function closeCTraderOpenPosition(
  workerUrl: string,
  authToken: string,
  positionId: string,
  volumeCents?: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_CTRADER_BLOCK_ERR };
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/ctrader/position/close`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ positionId, ...(volumeCents ? { volumeCents } : {}) }),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(r.ok && j.ok), message: j.message, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'cTrader position close failed.' };
  }
}
