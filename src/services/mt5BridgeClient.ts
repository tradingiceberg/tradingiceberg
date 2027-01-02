/**
 * Unified MetaTrader 5 (MT5) Bridge Client
 *
 * Supports BOTH:
 *   1. Desktop Built-In Local HTTP Bridge (`127.0.0.1:41939` via Electron IPC `window.insiderview.mt5Bridge`)
 *   2. Cloudflare Worker MT5 Cloud Relay (`/api/mt5/*` for Desktop, Web PWA & Android Mobile)
 */

import type { BrokerConnectionPurpose } from './trading/brokerConnectionPurpose';
import { isSimulationModeActive } from './simulationFeedEngine';

const SIM_MT5_BLOCK_ERR =
  'Simulation Mode uses synthetic prices — real MT5 execution is blocked. Exit Simulation Mode to trade live.';

export type Mt5ConnectionPurpose = BrokerConnectionPurpose;

export interface Mt5AccountInfo {
  login: string;
  server: string;
  broker: string;
  name: string;
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number;
  profit: number;
  leverage: number;
  tradeMode: string;
  tradeAllowed: boolean;
}

export interface Mt5QuoteItem {
  symbol: string;
  brokerSymbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  digits: number;
  timeMs: number;
}

export interface Mt5PositionItem {
  ticket: string;
  symbol: string;
  brokerSymbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  openPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number;
  swap: number;
  commission: number;
  magic: number;
  comment: string;
  openTimeMs: number;
}

export interface Mt5OrderItem {
  ticket: string;
  symbol: string;
  brokerSymbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  volume: number;
  price: number;
  stopLoss: number | null;
  takeProfit: number | null;
  magic: number;
  comment: string;
  createdAtMs: number;
}

export interface Mt5CandleItem {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

export interface Mt5TerminalFolder {
  terminalHash: string;
  originPath: string;
  expertsDir: string;
  installedEaPath: string;
  alreadyInstalled: boolean;
}

export interface Mt5LocalBridgeStatus {
  running: boolean;
  host: string;
  port: number | null;
  baseUrl: string | null;
  token?: string | null;
  tokenPreview: string | null;
  allowLiveOrders: boolean;
  eaOnline: boolean;
  eaVersion: string | null;
  lastHeartbeatMs: number | null;
  heartbeatCount: number;
  account: Mt5AccountInfo | null;
  positionsCount: number;
  ordersCount: number;
  quotesCount: number;
  watchedSymbols: string[];
  detectedTerminals?: Mt5TerminalFolder[];
}

export interface Mt5CloudStatus {
  connected: boolean;
  eaOnline: boolean;
  bridgeUrl: string | null;
  tokenPreview: string | null;
  connectionPurpose: Mt5ConnectionPurpose;
  eaVersion: string | null;
  lastHeartbeatMs: number | null;
  heartbeatCount: number;
  account: Mt5AccountInfo | null;
  positionsCount: number;
  ordersCount: number;
  quotesCount: number;
  watchedSymbols: string[];
  updatedAtMs: number | null;
}

export interface Mt5SnapshotResponse {
  ok: boolean;
  eaOnline: boolean;
  lastHeartbeatMs: number | null;
  account: Mt5AccountInfo | null;
  positions: Mt5PositionItem[];
  orders: Mt5OrderItem[];
  quotes: Mt5QuoteItem[];
  error?: string;
}

function cleanBase(workerUrl: string): string {
  return workerUrl.trim().replace(/\/+$/, '');
}

// ============================================================================
// Desktop Built-In Local Bridge (Electron IPC)
// ============================================================================

export function hasDesktopLocalMt5Bridge(): boolean {
  return typeof window !== 'undefined' && Boolean(window.insiderview?.mt5Bridge);
}

export async function fetchLocalMt5BridgeStatus(): Promise<Mt5LocalBridgeStatus | null> {
  if (!hasDesktopLocalMt5Bridge()) return null;
  try {
    const res = await window.insiderview!.mt5Bridge!.getStatus();
    return res as unknown as Mt5LocalBridgeStatus;
  } catch {
    return null;
  }
}

export async function startLocalMt5Bridge(params?: {
  port?: number;
  allowLiveOrders?: boolean;
  rotateToken?: boolean;
}): Promise<(Mt5LocalBridgeStatus & { ok: boolean; error?: string }) | null> {
  if (!hasDesktopLocalMt5Bridge()) return null;
  try {
    const res = await window.insiderview!.mt5Bridge!.start(params);
    return res as unknown as Mt5LocalBridgeStatus & { ok: boolean; error?: string };
  } catch (err) {
    return {
      ok: false,
      running: false,
      host: '127.0.0.1',
      port: null,
      baseUrl: null,
      tokenPreview: null,
      allowLiveOrders: true,
      eaOnline: false,
      eaVersion: null,
      lastHeartbeatMs: null,
      heartbeatCount: 0,
      account: null,
      positionsCount: 0,
      ordersCount: 0,
      quotesCount: 0,
      watchedSymbols: [],
      error: err instanceof Error ? err.message : 'Failed to start local MT5 bridge.',
    };
  }
}

export async function stopLocalMt5Bridge(): Promise<boolean> {
  if (!hasDesktopLocalMt5Bridge()) return false;
  try {
    const res = await window.insiderview!.mt5Bridge!.stop();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function setLocalMt5BridgeMode(allowLiveOrders: boolean): Promise<boolean> {
  if (!hasDesktopLocalMt5Bridge()) return false;
  try {
    const res = await window.insiderview!.mt5Bridge!.setMode(allowLiveOrders);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function fetchLocalMt5Snapshot(): Promise<Mt5SnapshotResponse> {
  if (!hasDesktopLocalMt5Bridge()) {
    return {
      ok: false,
      eaOnline: false,
      lastHeartbeatMs: null,
      account: null,
      positions: [],
      orders: [],
      quotes: [],
      error: 'Desktop MT5 local bridge unavailable.',
    };
  }
  try {
    const res = (await window.insiderview!.mt5Bridge!.getSnapshot()) as unknown as Mt5SnapshotResponse;
    return {
      ok: Boolean(res?.ok),
      eaOnline: Boolean(res?.eaOnline),
      lastHeartbeatMs: res?.lastHeartbeatMs ?? null,
      account: res?.account ?? null,
      positions: Array.isArray(res?.positions) ? res.positions : [],
      orders: Array.isArray(res?.orders) ? res.orders : [],
      quotes: Array.isArray(res?.quotes) ? res.quotes : [],
      error: res?.error,
    };
  } catch (err) {
    return {
      ok: false,
      eaOnline: false,
      lastHeartbeatMs: null,
      account: null,
      positions: [],
      orders: [],
      quotes: [],
      error: err instanceof Error ? err.message : 'Failed to read MT5 local snapshot.',
    };
  }
}

export async function fetchLocalMt5Quote(
  symbol: string,
): Promise<{ ok: boolean; quote?: Mt5QuoteItem; error?: string }> {
  if (!hasDesktopLocalMt5Bridge()) return { ok: false, error: 'Local MT5 bridge unavailable.' };
  try {
    const res = await window.insiderview!.mt5Bridge!.getQuote(symbol);
    return {
      ok: Boolean(res?.ok && res?.quote),
      quote: res?.quote as Mt5QuoteItem | undefined,
      error: typeof res?.error === 'string' ? res.error : undefined,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Local MT5 quote failed.' };
  }
}

export async function fetchLocalMt5Candles(params: {
  symbol: string;
  timeframe?: string;
  limit?: number;
  endTimeMs?: number;
}): Promise<{ ok: boolean; symbol?: string; digits?: number; candles: Mt5CandleItem[]; error?: string }> {
  if (!hasDesktopLocalMt5Bridge()) return { ok: false, candles: [], error: 'Local MT5 bridge unavailable.' };
  try {
    const res = await window.insiderview!.mt5Bridge!.getCandles(params);
    return {
      ok: Boolean(res?.ok),
      symbol: typeof res?.symbol === 'string' ? res.symbol : params.symbol,
      digits: typeof res?.digits === 'number' ? res.digits : 5,
      candles: Array.isArray(res?.candles) ? (res.candles as Mt5CandleItem[]) : [],
      error: typeof res?.error === 'string' ? res.error : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      candles: [],
      error: err instanceof Error ? err.message : 'Local MT5 candle fetch failed.',
    };
  }
}

export async function amendLocalMt5PositionSlTp(params: {
  ticket: string;
  stopLoss?: number | null;
  takeProfit?: number | null;
}): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_MT5_BLOCK_ERR };
  if (!hasDesktopLocalMt5Bridge()) return { ok: false, error: 'Local MT5 bridge unavailable.' };
  try {
    const res = await window.insiderview!.mt5Bridge!.amendPositionSlTp(params);
    return {
      ok: Boolean(res?.ok),
      message: typeof res?.message === 'string' ? res.message : undefined,
      error: !res?.ok ? String(res?.message || res?.error || 'Amend SL/TP failed.') : undefined,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Amend SL/TP failed.' };
  }
}

export async function closeLocalMt5Position(params: {
  ticket: string;
  volume?: number;
}): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_MT5_BLOCK_ERR };
  if (!hasDesktopLocalMt5Bridge()) return { ok: false, error: 'Local MT5 bridge unavailable.' };
  try {
    const res = await window.insiderview!.mt5Bridge!.closePosition(params);
    return {
      ok: Boolean(res?.ok),
      message: typeof res?.message === 'string' ? res.message : undefined,
      error: !res?.ok ? String(res?.message || res?.error || 'Close position failed.') : undefined,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Close position failed.' };
  }
}

export async function installLocalMt5Ea(params: {
  eaSource: string;
  terminalHash?: string;
  saveDialog?: boolean;
}): Promise<{ ok: boolean; savedPath?: string; terminalOrigin?: string; canceled?: boolean; error?: string }> {
  if (!hasDesktopLocalMt5Bridge()) {
    return { ok: false, error: 'Desktop MT5 auto-installer requires Electron.' };
  }
  try {
    const res = await window.insiderview!.mt5Bridge!.installEa(params);
    return {
      ok: Boolean(res?.ok),
      savedPath: typeof res?.savedPath === 'string' ? res.savedPath : undefined,
      terminalOrigin: typeof res?.terminalOrigin === 'string' ? res.terminalOrigin : undefined,
      canceled: Boolean(res?.canceled),
      error: typeof res?.error === 'string' ? res.error : undefined,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to install MT5 EA file.' };
  }
}

// ============================================================================
// Cloudflare Worker MT5 Cloud Relay (Desktop, Web PWA & Android Mobile)
// ============================================================================

export async function fetchMt5CloudStatus(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<Mt5CloudStatus | null> {
  if (!workerUrl || !authToken) return null;
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/status`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { ok?: boolean; status?: Mt5CloudStatus };
    return j.ok && j.status ? j.status : null;
  } catch {
    return null;
  }
}

export async function setupMt5CloudRelay(
  workerUrl: string,
  authToken: string,
  opts?: { connectionPurpose?: Mt5ConnectionPurpose; rotateToken?: boolean },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  bridgeUrl?: string;
  bridgeToken?: string;
  status?: Mt5CloudStatus;
  message?: string;
  error?: string;
}> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/setup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(opts || {}),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      bridgeUrl?: string;
      bridgeToken?: string;
      status?: Mt5CloudStatus;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      bridgeUrl: j.bridgeUrl,
      bridgeToken: j.bridgeToken,
      status: j.status,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'MT5 Cloud setup failed.' };
  }
}

export async function updateMt5CloudPurpose(
  workerUrl: string,
  authToken: string,
  connectionPurpose: Mt5ConnectionPurpose,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: Mt5CloudStatus; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/purpose`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionPurpose }),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: Mt5CloudStatus;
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
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to update MT5 mode.' };
  }
}

export async function disconnectMt5CloudRelay(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/disconnect`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(r.ok && j.ok), message: j.message, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'MT5 disconnect failed.' };
  }
}

export async function fetchMt5CloudSnapshot(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<Mt5SnapshotResponse> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/snapshot`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as Partial<Mt5SnapshotResponse>;
    return {
      ok: Boolean(r.ok && j.ok),
      eaOnline: Boolean(j.eaOnline),
      lastHeartbeatMs: j.lastHeartbeatMs ?? null,
      account: j.account ?? null,
      positions: Array.isArray(j.positions) ? j.positions : [],
      orders: Array.isArray(j.orders) ? j.orders : [],
      quotes: Array.isArray(j.quotes) ? j.quotes : [],
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return {
      ok: false,
      eaOnline: false,
      lastHeartbeatMs: null,
      account: null,
      positions: [],
      orders: [],
      quotes: [],
      error: err instanceof Error ? err.message : 'MT5 snapshot failed.',
    };
  }
}

export async function fetchMt5CloudQuote(
  workerUrl: string,
  authToken: string,
  symbol: string,
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  status?: number;
  quote?: {
    symbol: string;
    brokerSymbol?: string;
    price: number;
    bid: number | null;
    ask: number | null;
    spread: number | null;
    digits: number;
    updatedAtMs: number;
    source?: string;
  };
  error?: string;
}> {
  if (!workerUrl || !authToken || !symbol.trim()) {
    return { ok: false, error: 'Missing MT5 cloud quote parameters.' };
  }
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/mt5/quote?symbol=${encodeURIComponent(symbol.trim())}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
      },
    );
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      quote?: {
        symbol: string;
        brokerSymbol?: string;
        price: number;
        bid: number | null;
        ask: number | null;
        spread: number | null;
        digits: number;
        updatedAtMs: number;
        source?: string;
      };
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok && j.quote),
      status: r.status,
      quote: j.quote,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'MT5 cloud quote failed.' };
  }
}

export async function fetchMt5CloudCandles(
  workerUrl: string,
  authToken: string,
  params: { symbol: string; timeframe?: string; limit?: number; endTimeMs?: number; signal?: AbortSignal },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; symbol?: string; digits?: number; candles: Mt5CandleItem[]; error?: string }> {
  try {
    const qs = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe || '15m',
      limit: String(params.limit ?? 400),
    });
    if (typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0) {
      qs.set('endTimeMs', String(Math.floor(params.endTimeMs)));
    }
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/candles?${qs.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
      ...(params.signal ? { signal: params.signal } : {}),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      symbol?: string;
      digits?: number;
      candles?: Mt5CandleItem[];
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      symbol: j.symbol,
      digits: j.digits,
      candles: Array.isArray(j.candles) ? j.candles : [],
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, candles: [], error: err instanceof Error ? err.message : 'MT5 candles fetch failed.' };
  }
}

export async function placeMt5CloudOrder(
  workerUrl: string,
  authToken: string,
  payload: {
    symbol: string;
    side: 'BUY' | 'SELL';
    orderType: 'MARKET' | 'LIMIT' | 'STOP';
    lots: number;
    price?: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    clientOrderId?: string;
  },
  extraHeaders?: Record<string, string>,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; ticket?: string; deal?: string; price?: number; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_MT5_BLOCK_ERR };
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/order`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
        ...(extraHeaders || {}),
      },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      ticket?: string;
      deal?: string;
      price?: number;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      ticket: j.ticket,
      deal: j.deal,
      price: j.price,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'MT5 order submission failed.' };
  }
}

export async function modifyMt5CloudOrder(
  workerUrl: string,
  authToken: string,
  payload: { ticket: string; price?: number; stopLoss?: number | null; takeProfit?: number | null },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_MT5_BLOCK_ERR };
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/order`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return {
      ok: Boolean(r.ok && j.ok),
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'MT5 order modify failed.' };
  }
}

export async function cancelMt5CloudOrder(
  workerUrl: string,
  authToken: string,
  ticket: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_MT5_BLOCK_ERR };
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/mt5/order?ticket=${encodeURIComponent(ticket)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      },
    );
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return {
      ok: Boolean(r.ok && j.ok),
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'MT5 order cancel failed.' };
  }
}

export async function amendMt5CloudPositionSlTp(
  workerUrl: string,
  authToken: string,
  payload: { ticket: string; stopLoss?: number | null; takeProfit?: number | null },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_MT5_BLOCK_ERR };
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/position/sltp`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return {
      ok: Boolean(r.ok && j.ok),
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'MT5 position SL/TP update failed.' };
  }
}

export async function closeMt5CloudPosition(
  workerUrl: string,
  authToken: string,
  payload: { ticket: string; volume?: number },
  extraHeaders?: Record<string, string>,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (isSimulationModeActive()) return { ok: false, error: SIM_MT5_BLOCK_ERR };
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/mt5/position/close`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
        ...(extraHeaders || {}),
      },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return {
      ok: Boolean(r.ok && j.ok),
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'MT5 position close failed.' };
  }
}

/**
 * Triggers a clean `.mq5` file download in Web/Mobile/Electron browsers.
 */
export function triggerMt5EaBrowserDownload(
  eaSource: string,
  filename = 'TradingIceberg_MT5_Bridge.mq5',
): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return false;
  }
  try {
    const blob = new Blob([eaSource], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return true;
  } catch {
    return false;
  }
}
