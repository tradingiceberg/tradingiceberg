/**
 * Cloudflare Worker MetaTrader 5 (MT5) Cloud Bridge Relay
 *
 * Bridges a user's `Insiderview_MT5_Bridge.mq5` Expert Advisor (running on Windows PC or VPS)
 * to Insiderview Desktop, Web Terminal, and Android Mobile via encrypted per-user D1 relay:
 *   - Bridge Token is encrypted with per-user AES-256-GCM inside `user_broker_connections`
 *     (`broker_id = 'mt5_bridge'`) and indexed ONLY by SHA-256 hash inside `mt5_bridge_state`.
 *   - Strict server-side `READ_ONLY_DATA_MODE` (HTTP 403) when connected in Data Feed Only mode.
 *   - Fast D1 command queue (`mt5_bridge_commands`) for real-time Order Execution, Cancel/Modify,
 *     Position SL/TP Amend, Position Close, and On-Demand `CopyRates()` OHLC Candles.
 */

import { sha256Hex } from './auth';
import {
  decryptBrokerCredentials,
  encryptBrokerCredentials,
  ensureUserBrokersSchema,
} from './userBrokers';
import type { D1DatabaseLike, WorkerEnv } from './types';

export const MT5_BRIDGE_BROKER_ID = 'mt5_bridge';
export const MT5_CLOUD_EA_STALE_MS = 22_000;
const MAX_WATCH_SYMBOLS = 40;
const COMMAND_TTL_MS = 3 * 60 * 1000;

export type Mt5ConnectionPurpose = 'data' | 'trading' | 'both';

export interface Mt5CloudAccountInfo {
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

export interface Mt5CloudQuote {
  symbol: string;
  brokerSymbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  digits: number;
  timeMs: number;
}

export interface Mt5CloudPosition {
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

export interface Mt5CloudOrder {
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

export interface Mt5CloudCandle {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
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
  account: Mt5CloudAccountInfo | null;
  positionsCount: number;
  ordersCount: number;
  quotesCount: number;
  watchedSymbols: string[];
  updatedAtMs: number | null;
}

interface Mt5StateRow {
  user_id: string;
  token_hash: string;
  connection_purpose: string;
  ea_version: string | null;
  last_heartbeat_ms: number | null;
  heartbeat_count: number;
  account_json: string | null;
  quotes_json: string | null;
  positions_json: string | null;
  orders_json: string | null;
  watch_symbols_json: string | null;
  updated_at_ms: number;
}

interface Mt5CommandRow {
  id: string;
  user_id: string;
  action: string;
  payload_json: string;
  status: string;
  result_json: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

const initializedMt5Dbs = new WeakSet<object>();
const verifiedEaTokenCache = new Map<string, { userId: string; rawToken: string; expiresAtMs: number }>();
const EA_TOKEN_CACHE_TTL_MS = 60_000;
const EA_TOKEN_CACHE_MAX = 500;
const STALE_PRUNE_INTERVAL_HEARTBEATS = 40;

function invalidateCachedEaTokensForUser(userId: string): void {
  for (const [hash, entry] of verifiedEaTokenCache.entries()) {
    if (entry.userId === userId) {
      verifiedEaTokenCache.delete(hash);
    }
  }
}

export function normalizeMt5Purpose(raw: unknown): Mt5ConnectionPurpose {
  if (raw === 'data' || raw === 'trading' || raw === 'both') return raw;
  return 'both';
}

function normalizeSymbolKey(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^[A-Z0-9_-]+:/, '')
    .replace(/[^A-Z0-9._-]/g, '')
    .slice(0, 32);
}

function parseFinite(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseOptionalPositive(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 12) return '****';
  return `${token.slice(0, 10)}...${token.slice(-4)}`;
}

function generateCloudBridgeToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `ivmt5c_${hex}`;
}

function generateCommandId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `m5_${Date.now().toString(36)}_${hex}`;
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function ensureMt5BridgeSchema(db: D1DatabaseLike): Promise<void> {
  if (initializedMt5Dbs.has(db)) return;
  await ensureUserBrokersSchema(db);
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS mt5_bridge_state (
        user_id TEXT PRIMARY KEY,
        token_hash TEXT UNIQUE NOT NULL,
        connection_purpose TEXT NOT NULL DEFAULT 'both',
        ea_version TEXT,
        last_heartbeat_ms INTEGER,
        heartbeat_count INTEGER NOT NULL DEFAULT 0,
        account_json TEXT,
        quotes_json TEXT,
        positions_json TEXT,
        orders_json TEXT,
        watch_symbols_json TEXT,
        updated_at_ms INTEGER NOT NULL
      )`,
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS mt5_bridge_commands (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        result_json TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      )`,
    )
    .run();
  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_mt5_cmd_user_status
       ON mt5_bridge_commands (user_id, status, created_at_ms)`,
    )
    .run();
  initializedMt5Dbs.add(db);
}

function isEaOnlineTimestamp(lastHeartbeatMs: number | null | undefined, nowMs = Date.now()): boolean {
  return typeof lastHeartbeatMs === 'number' && lastHeartbeatMs > 0 && nowMs - lastHeartbeatMs <= MT5_CLOUD_EA_STALE_MS;
}

function buildStatusFromRow(
  row: Mt5StateRow | null,
  originUrl: string | null,
  tokenPreview: string | null,
): Mt5CloudStatus {
  if (!row) {
    return {
      connected: false,
      eaOnline: false,
      bridgeUrl: originUrl ? `${originUrl.replace(/\/+$/, '')}/api/mt5` : null,
      tokenPreview: null,
      connectionPurpose: 'both',
      eaVersion: null,
      lastHeartbeatMs: null,
      heartbeatCount: 0,
      account: null,
      positionsCount: 0,
      ordersCount: 0,
      quotesCount: 0,
      watchedSymbols: ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'USOIL'],
      updatedAtMs: null,
    };
  }

  const account = safeJsonParse<Mt5CloudAccountInfo | null>(row.account_json, null);
  const positions = safeJsonParse<Mt5CloudPosition[]>(row.positions_json, []);
  const orders = safeJsonParse<Mt5CloudOrder[]>(row.orders_json, []);
  const quotesObj = safeJsonParse<Record<string, Mt5CloudQuote>>(row.quotes_json, {});
  const watchSymbols = safeJsonParse<string[]>(row.watch_symbols_json, [
    'XAUUSD',
    'EURUSD',
    'GBPUSD',
    'USDJPY',
    'USOIL',
  ]);

  return {
    connected: true,
    eaOnline: isEaOnlineTimestamp(row.last_heartbeat_ms),
    bridgeUrl: originUrl ? `${originUrl.replace(/\/+$/, '')}/api/mt5` : null,
    tokenPreview,
    connectionPurpose: normalizeMt5Purpose(row.connection_purpose),
    eaVersion: row.ea_version || null,
    lastHeartbeatMs: row.last_heartbeat_ms ?? null,
    heartbeatCount: Number(row.heartbeat_count || 0),
    account,
    positionsCount: positions.length,
    ordersCount: orders.length,
    quotesCount: Object.keys(quotesObj).length,
    watchedSymbols: watchSymbols,
    updatedAtMs: row.updated_at_ms ?? null,
  };
}

export async function getMt5CloudStatus(
  env: WorkerEnv,
  userId: string,
  originUrl: string | null = null,
): Promise<Mt5CloudStatus> {
  if (!env.DB || !userId) {
    return buildStatusFromRow(null, originUrl, null);
  }
  await ensureMt5BridgeSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT * FROM mt5_bridge_state WHERE user_id = ? LIMIT 1`,
  )
    .bind(userId)
    .first<Mt5StateRow>();
  if (!row) {
    return buildStatusFromRow(null, originUrl, null);
  }
  const connRow = await env.DB.prepare(
    `SELECT client_label FROM user_broker_connections WHERE user_id = ? AND broker_id = ? LIMIT 1`,
  )
    .bind(userId, MT5_BRIDGE_BROKER_ID)
    .first<{ client_label: string | null }>()
    .catch(() => null);
  return buildStatusFromRow(row, originUrl, connRow?.client_label || 'ivmt5c_****');
}

export async function setupMt5CloudBridge(
  env: WorkerEnv,
  userId: string,
  originUrl: string,
  opts?: { connectionPurpose?: Mt5ConnectionPurpose; rotateToken?: boolean },
): Promise<{
  status: number;
  body: {
    ok: boolean;
    bridgeUrl?: string;
    bridgeToken?: string;
    status?: Mt5CloudStatus;
    message?: string;
    error?: string;
  };
}> {
  if (!env.DB) {
    return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  }
  await ensureMt5BridgeSchema(env.DB);
  const nowMs = Date.now();
  const purpose = normalizeMt5Purpose(opts?.connectionPurpose);

  const existingConn = await env.DB.prepare(
    `SELECT encrypted_payload FROM user_broker_connections WHERE user_id = ? AND broker_id = ? LIMIT 1`,
  )
    .bind(userId, MT5_BRIDGE_BROKER_ID)
    .first<{ encrypted_payload: string }>();

  let bridgeToken = '';
  if (existingConn && !opts?.rotateToken) {
    const existingDec = await decryptBrokerCredentials(
      env,
      userId,
      existingConn.encrypted_payload,
      MT5_BRIDGE_BROKER_ID,
    );
    if (typeof existingDec?.bridgeToken === 'string' && existingDec.bridgeToken.trim().length >= 16) {
      bridgeToken = existingDec.bridgeToken.trim();
    }
  }
  if (!bridgeToken) {
    bridgeToken = generateCloudBridgeToken();
  }

  const tokenHash = await sha256Hex(bridgeToken);
  const preview = maskToken(bridgeToken);
  const encrypted = await encryptBrokerCredentials(
    env,
    userId,
    {
      brokerId: MT5_BRIDGE_BROKER_ID,
      bridgeToken,
      connectionPurpose: purpose,
      updatedAtMs: nowMs,
    },
    MT5_BRIDGE_BROKER_ID,
  );

  await env.DB.prepare(
    `INSERT INTO user_broker_connections (
       user_id, broker_id, status, is_primary, verified, connect_mode, client_label,
       encrypted_payload, connected_at_ms, updated_at_ms
     ) VALUES (?, ?, 'connected', 0, 1, 'ea_bridge', ?, ?, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       status = 'connected',
       verified = 1,
       connect_mode = 'ea_bridge',
       client_label = excluded.client_label,
       encrypted_payload = excluded.encrypted_payload,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(userId, MT5_BRIDGE_BROKER_ID, preview, encrypted, nowMs, nowMs)
    .run();

  const existingState = await env.DB.prepare(
    `SELECT watch_symbols_json FROM mt5_bridge_state WHERE user_id = ? LIMIT 1`,
  )
    .bind(userId)
    .first<{ watch_symbols_json: string | null }>();

  const defaultWatch = existingState?.watch_symbols_json || JSON.stringify([
    'XAUUSD',
    'EURUSD',
    'GBPUSD',
    'USDJPY',
    'USOIL',
  ]);

  await env.DB.prepare(
    `INSERT INTO mt5_bridge_state (
       user_id, token_hash, connection_purpose, watch_symbols_json, updated_at_ms
     ) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       token_hash = excluded.token_hash,
       connection_purpose = excluded.connection_purpose,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(userId, tokenHash, purpose, defaultWatch, nowMs)
    .run();

  const status = await getMt5CloudStatus(env, userId, originUrl);
  invalidateCachedEaTokensForUser(userId);
  return {
    status: 200,
    body: {
      ok: true,
      bridgeUrl: `${originUrl.replace(/\/+$/, '')}/api/mt5`,
      bridgeToken,
      status,
      message: opts?.rotateToken
        ? 'MT5 Cloud Bridge token rotated. Update InpBridgeToken in MetaTrader 5 EA.'
        : 'MT5 Cloud Relay enabled. Install TradingIceberg_MT5_Bridge.mq5 in MetaTrader 5.',
    },
  };
}

export async function updateMt5CloudPurpose(
  env: WorkerEnv,
  userId: string,
  originUrl: string,
  rawPurpose: unknown,
): Promise<{ status: number; body: { ok: boolean; status?: Mt5CloudStatus; message?: string; error?: string } }> {
  if (!env.DB) return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  await ensureMt5BridgeSchema(env.DB);
  const purpose = normalizeMt5Purpose(rawPurpose);

  const row = await env.DB.prepare(
    `SELECT user_id FROM mt5_bridge_state WHERE user_id = ? LIMIT 1`,
  )
    .bind(userId)
    .first<{ user_id: string }>();
  if (!row) {
    return { status: 404, body: { ok: false, error: 'MT5 Cloud Relay is not configured yet.' } };
  }

  await env.DB.prepare(
    `UPDATE mt5_bridge_state SET connection_purpose = ?, updated_at_ms = ? WHERE user_id = ?`,
  )
    .bind(purpose, Date.now(), userId)
    .run();

  const status = await getMt5CloudStatus(env, userId, originUrl);
  invalidateCachedEaTokensForUser(userId);
  return {
    status: 200,
    body: {
      ok: true,
      status,
      message:
        purpose === 'data'
          ? 'MT5 Cloud Relay switched to Data Feed Only (live order execution locked).'
          : purpose === 'trading'
            ? 'MT5 Cloud Relay switched to Live Trading Only.'
            : 'MT5 Cloud Relay switched to Data Feed + Live Trading.',
    },
  };
}

export async function disconnectMt5CloudBridge(
  env: WorkerEnv,
  userId: string,
): Promise<{ status: number; body: { ok: boolean; message: string } }> {
  if (!env.DB) return { status: 500, body: { ok: false, message: 'Database unavailable.' } };
  await ensureMt5BridgeSchema(env.DB);
  await env.DB.prepare(`DELETE FROM mt5_bridge_commands WHERE user_id = ?`).bind(userId).run();
  await env.DB.prepare(`DELETE FROM mt5_bridge_state WHERE user_id = ?`).bind(userId).run();
  await env.DB.prepare(
    `DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?`,
  )
    .bind(userId, MT5_BRIDGE_BROKER_ID)
    .run();
  invalidateCachedEaTokensForUser(userId);
  return {
    status: 200,
    body: { ok: true, message: 'MT5 Cloud Relay disconnected and Bridge Token revoked.' },
  };
}

async function authenticateEaToken(
  env: WorkerEnv,
  request: Request,
): Promise<{ userId: string; state: Mt5StateRow } | null> {
  if (!env.DB) return null;
  const auth = (request.headers.get('Authorization') || '').trim();
  if (!auth.toLowerCase().startsWith('bearer ')) return null;
  const rawToken = auth.slice(7).trim();
  if (rawToken.length < 16 || rawToken.length > 256) return null;

  await ensureMt5BridgeSchema(env.DB);
  const tokenHash = await sha256Hex(rawToken);
  const state = await env.DB.prepare(
    `SELECT * FROM mt5_bridge_state WHERE token_hash = ? LIMIT 1`,
  )
    .bind(tokenHash)
    .first<Mt5StateRow>();
  if (!state) return null;

  // Fast-path: in-isolate verified token cache (60s TTL; invalidated on rotate/disconnect)
  const nowMs = Date.now();
  const cached = verifiedEaTokenCache.get(tokenHash);
  if (
    cached &&
    cached.expiresAtMs > nowMs &&
    cached.userId === state.user_id &&
    constantTimeEqualStrings(cached.rawToken, rawToken)
  ) {
    return { userId: state.user_id, state };
  }

  // Cold-path: cross-verify against AES-256-GCM encrypted vault token in constant time
  const conn = await env.DB.prepare(
    `SELECT status, encrypted_payload FROM user_broker_connections WHERE user_id = ? AND broker_id = ? LIMIT 1`,
  )
    .bind(state.user_id, MT5_BRIDGE_BROKER_ID)
    .first<{ status: string; encrypted_payload: string }>();
  if (!conn || conn.status !== 'connected') return null;

  const decrypted = await decryptBrokerCredentials(
    env,
    state.user_id,
    conn.encrypted_payload,
    MT5_BRIDGE_BROKER_ID,
  );
  const storedTok = typeof decrypted?.bridgeToken === 'string' ? decrypted.bridgeToken.trim() : '';
  if (!storedTok || !constantTimeEqualStrings(storedTok, rawToken)) {
    return null;
  }

  if (verifiedEaTokenCache.size >= EA_TOKEN_CACHE_MAX) {
    verifiedEaTokenCache.clear();
  }
  verifiedEaTokenCache.set(tokenHash, {
    userId: state.user_id,
    rawToken: storedTok,
    expiresAtMs: nowMs + EA_TOKEN_CACHE_TTL_MS,
  });
  return { userId: state.user_id, state };
}

export async function handleMt5EaHeartbeat(
  env: WorkerEnv,
  request: Request,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const authed = await authenticateEaToken(env, request);
  if (!authed || !env.DB) {
    return { status: 401, body: { ok: false, error: 'Unauthorized MT5 EA Bridge Token.' } };
  }

  const nowMs = Date.now();
  const { userId, state } = authed;
  const eaVersion =
    typeof body.eaVersion === 'string' && body.eaVersion.trim()
      ? body.eaVersion.trim().slice(0, 32)
      : state.ea_version || '1.0.0';

  let accountJson = state.account_json;
  if (body.account && typeof body.account === 'object') {
    const a = body.account as Record<string, unknown>;
    const normalizedAcc: Mt5CloudAccountInfo = {
      login: String(a.login || '').trim(),
      server: String(a.server || '').trim(),
      broker: String(a.broker || '').trim(),
      name: String(a.name || '').trim(),
      currency: String(a.currency || 'USD').trim().toUpperCase(),
      balance: parseFinite(a.balance, 0),
      equity: parseFinite(a.equity, 0),
      margin: parseFinite(a.margin, 0),
      freeMargin: parseFinite(a.freeMargin, 0),
      marginLevel: parseFinite(a.marginLevel, 0),
      profit: parseFinite(a.profit, 0),
      leverage: Math.max(1, Math.round(parseFinite(a.leverage, 100))),
      tradeMode: String(a.tradeMode || 'DEMO').toUpperCase(),
      tradeAllowed: Boolean(a.tradeAllowed),
    };
    accountJson = JSON.stringify(normalizedAcc);
  }

  const quotesMap = safeJsonParse<Record<string, Mt5CloudQuote>>(state.quotes_json, {});
  if (Array.isArray(body.quotes)) {
    for (const raw of body.quotes.slice(0, 60)) {
      if (!raw || typeof raw !== 'object') continue;
      const q = raw as Record<string, unknown>;
      const sym = normalizeSymbolKey(q.symbol);
      const bid = parseFinite(q.bid, 0);
      const ask = parseFinite(q.ask, 0);
      const mid = parseFinite(q.mid, bid > 0 && ask > 0 ? (bid + ask) * 0.5 : bid || ask);
      if (!sym || mid <= 0) continue;
      quotesMap[sym] = {
        symbol: sym,
        brokerSymbol: String(q.brokerSymbol || sym).trim(),
        bid: bid > 0 ? bid : mid,
        ask: ask > 0 ? ask : mid,
        mid,
        spread: Math.max(0, parseFinite(q.spread, Math.max(0, ask - bid))),
        digits: Math.max(0, Math.min(8, Math.round(parseFinite(q.digits, 5)))),
        timeMs: parseFinite(q.timeMs, nowMs),
      };
    }
  }

  let positionsJson = state.positions_json || '[]';
  if (Array.isArray(body.positions)) {
    const normalizedPos: Mt5CloudPosition[] = body.positions
      .slice(0, 200)
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p) => ({
        ticket: String(p.ticket || p.id || '').trim(),
        symbol: normalizeSymbolKey(p.symbol),
        brokerSymbol: String(p.brokerSymbol || p.symbol || '').trim(),
        side: (String(p.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
        volume: Math.abs(parseFinite(p.volume ?? p.qty, 0)),
        openPrice: parseFinite(p.openPrice ?? p.avgPrice, 0),
        currentPrice: parseFinite(p.currentPrice ?? p.ltp, 0),
        stopLoss: parseOptionalPositive(p.stopLoss),
        takeProfit: parseOptionalPositive(p.takeProfit),
        profit: parseFinite(p.profit ?? p.unrealizedPnl, 0),
        swap: parseFinite(p.swap, 0),
        commission: parseFinite(p.commission, 0),
        magic: Math.round(parseFinite(p.magic, 0)),
        comment: String(p.comment || '').slice(0, 64),
        openTimeMs: parseFinite(p.openTimeMs, nowMs),
      }))
      .filter((p) => p.ticket.length > 0 && p.volume > 0);
    positionsJson = JSON.stringify(normalizedPos);
  }

  let ordersJson = state.orders_json || '[]';
  if (Array.isArray(body.orders)) {
    const normalizedOrd: Mt5CloudOrder[] = body.orders
      .slice(0, 200)
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
      .map((o) => ({
        ticket: String(o.ticket || o.id || '').trim(),
        symbol: normalizeSymbolKey(o.symbol),
        brokerSymbol: String(o.brokerSymbol || o.symbol || '').trim(),
        side: (String(o.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
        orderType: String(o.orderType || 'LIMIT').toUpperCase(),
        volume: Math.abs(parseFinite(o.volume ?? o.qty, 0)),
        price: parseFinite(o.price, 0),
        stopLoss: parseOptionalPositive(o.stopLoss),
        takeProfit: parseOptionalPositive(o.takeProfit),
        magic: Math.round(parseFinite(o.magic, 0)),
        comment: String(o.comment || '').slice(0, 64),
        createdAtMs: parseFinite(o.createdAtMs, nowMs),
      }))
      .filter((o) => o.ticket.length > 0);
    ordersJson = JSON.stringify(normalizedOrd);
  }

  await env.DB.prepare(
    `UPDATE mt5_bridge_state
     SET ea_version = ?, last_heartbeat_ms = ?, heartbeat_count = heartbeat_count + 1,
         account_json = ?, quotes_json = ?, positions_json = ?, orders_json = ?, updated_at_ms = ?
     WHERE user_id = ?`,
  )
    .bind(
      eaVersion,
      nowMs,
      accountJson,
      JSON.stringify(quotesMap),
      positionsJson,
      ordersJson,
      nowMs,
      userId,
    )
    .run();

  // Prune stale commands lazily (every 40 heartbeats ~= 60s) instead of every heartbeat to slash D1 write volume
  if (Number(state.heartbeat_count || 0) % STALE_PRUNE_INTERVAL_HEARTBEATS === 0) {
    await env.DB.prepare(
      `DELETE FROM mt5_bridge_commands WHERE user_id = ? AND created_at_ms < ?`,
    )
      .bind(userId, nowMs - COMMAND_TTL_MS)
      .run();
  }

  const pendingRes = await env.DB.prepare(
    `SELECT id, action, payload_json
     FROM mt5_bridge_commands
     WHERE user_id = ? AND status = 'pending'
     ORDER BY created_at_ms ASC
     LIMIT 10`,
  )
    .bind(userId)
    .all<Pick<Mt5CommandRow, 'id' | 'action' | 'payload_json'>>();

  const commands = await claimPendingMt5Commands(env.DB, userId, pendingRes.results ?? [], nowMs);

  const watchSymbols = safeJsonParse<string[]>(state.watch_symbols_json, [
    'XAUUSD',
    'EURUSD',
    'GBPUSD',
    'USDJPY',
    'USOIL',
  ]);

  return {
    status: 200,
    body: {
      ok: true,
      serverTimeMs: nowMs,
      watchSymbols,
      commands,
    },
  };
}

async function claimPendingMt5Commands(
  db: D1DatabaseLike,
  userId: string,
  pendingRows: Array<Pick<Mt5CommandRow, 'id' | 'action' | 'payload_json'>>,
  nowMs: number,
): Promise<Record<string, unknown>[]> {
  const commands: Record<string, unknown>[] = [];
  for (const row of pendingRows) {
    // Atomic CAS claim (`AND status = 'pending'`) prevents two overlapping heartbeats/acks from double-dispatching!
    const claimRes = (await db
      .prepare(
        `UPDATE mt5_bridge_commands SET status = 'dispatched', updated_at_ms = ? WHERE id = ? AND user_id = ? AND status = 'pending'`,
      )
      .bind(nowMs, row.id, userId)
      .run()) as { meta?: { changes?: number } } | undefined;
    const changes = claimRes?.meta?.changes;
    if (typeof changes === 'number' && changes === 0) {
      continue;
    }
    const parsedPayload = safeJsonParse<Record<string, unknown>>(row.payload_json, {});
    commands.push({
      id: row.id,
      action: row.action,
      ...parsedPayload,
    });
  }
  return commands;
}

export async function handleMt5EaAck(
  env: WorkerEnv,
  request: Request,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const authed = await authenticateEaToken(env, request);
  if (!authed || !env.DB) {
    return { status: 401, body: { ok: false, error: 'Unauthorized MT5 EA Bridge Token.' } };
  }

  const commandId = String(body.commandId || '').trim();
  if (!commandId) {
    return { status: 400, body: { ok: false, error: 'commandId is required.' } };
  }

  const nowMs = Date.now();
  const nextStatus = body.ok ? 'completed' : 'failed';

  await env.DB.prepare(
    `UPDATE mt5_bridge_commands
     SET status = ?, result_json = ?, updated_at_ms = ?
     WHERE id = ? AND user_id = ?`,
  )
    .bind(nextStatus, JSON.stringify(body), nowMs, commandId, authed.userId)
    .run();

  // If ack includes a fresh quote, persist it immediately in state quotes map
  if (body.quote && typeof body.quote === 'object') {
    const q = body.quote as Record<string, unknown>;
    const sym = normalizeSymbolKey(q.symbol);
    const bid = parseFinite(q.bid, 0);
    const ask = parseFinite(q.ask, 0);
    const mid = parseFinite(q.mid, bid > 0 && ask > 0 ? (bid + ask) * 0.5 : bid || ask);
    if (sym && mid > 0) {
      const quotesMap = safeJsonParse<Record<string, Mt5CloudQuote>>(authed.state.quotes_json, {});
      quotesMap[sym] = {
        symbol: sym,
        brokerSymbol: String(q.brokerSymbol || sym).trim(),
        bid: bid > 0 ? bid : mid,
        ask: ask > 0 ? ask : mid,
        mid,
        spread: Math.max(0, parseFinite(q.spread, Math.max(0, ask - bid))),
        digits: Math.max(0, Math.min(8, Math.round(parseFinite(q.digits, 5)))),
        timeMs: parseFinite(q.timeMs, nowMs),
      };
      await env.DB.prepare(
        `UPDATE mt5_bridge_state SET quotes_json = ?, updated_at_ms = ? WHERE user_id = ?`,
      )
        .bind(JSON.stringify(quotesMap), nowMs, authed.userId)
        .run();
    }
  }

  // Pipelined command draining: if another command is already queued (e.g. rapid TF switch / pan-left),
  // return it directly in the ack response so the EA runs it in 0ms without waiting for the next timer tick!
  const nextPendingRes = await env.DB.prepare(
    `SELECT id, action, payload_json
     FROM mt5_bridge_commands
     WHERE user_id = ? AND status = 'pending'
     ORDER BY created_at_ms ASC
     LIMIT 4`,
  )
    .bind(authed.userId)
    .all<Pick<Mt5CommandRow, 'id' | 'action' | 'payload_json'>>();
  const nextCommands =
    nextPendingRes.results && nextPendingRes.results.length > 0
      ? await claimPendingMt5Commands(env.DB, authed.userId, nextPendingRes.results, nowMs)
      : [];

  return {
    status: 200,
    body: {
      ok: true,
      commandId,
      status: nextStatus,
      ...(nextCommands.length > 0 ? { commands: nextCommands } : {}),
    },
  };
}

export async function fetchMt5CloudSnapshot(
  env: WorkerEnv,
  userId: string,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    eaOnline: boolean;
    lastHeartbeatMs: number | null;
    connectionPurpose: Mt5ConnectionPurpose;
    account: Mt5CloudAccountInfo | null;
    positions: Mt5CloudPosition[];
    orders: Mt5CloudOrder[];
    quotes: Mt5CloudQuote[];
    error?: string;
  };
}> {
  if (!env.DB) {
    return {
      status: 500,
      body: {
        ok: false,
        eaOnline: false,
        lastHeartbeatMs: null,
        connectionPurpose: 'both',
        account: null,
        positions: [],
        orders: [],
        quotes: [],
        error: 'Database unavailable.',
      },
    };
  }
  await ensureMt5BridgeSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT * FROM mt5_bridge_state WHERE user_id = ? LIMIT 1`,
  )
    .bind(userId)
    .first<Mt5StateRow>();

  if (!row) {
    return {
      status: 404,
      body: {
        ok: false,
        eaOnline: false,
        lastHeartbeatMs: null,
        connectionPurpose: 'both',
        account: null,
        positions: [],
        orders: [],
        quotes: [],
        error: 'MT5 Cloud Relay is not enabled yet.',
      },
    };
  }

  const quotesMap = safeJsonParse<Record<string, Mt5CloudQuote>>(row.quotes_json, {});
  return {
    status: 200,
    body: {
      ok: true,
      eaOnline: isEaOnlineTimestamp(row.last_heartbeat_ms),
      lastHeartbeatMs: row.last_heartbeat_ms ?? null,
      connectionPurpose: normalizeMt5Purpose(row.connection_purpose),
      account: safeJsonParse<Mt5CloudAccountInfo | null>(row.account_json, null),
      positions: safeJsonParse<Mt5CloudPosition[]>(row.positions_json, []),
      orders: safeJsonParse<Mt5CloudOrder[]>(row.orders_json, []),
      quotes: Object.values(quotesMap),
    },
  };
}

async function ensureSymbolWatched(
  db: D1DatabaseLike,
  userId: string,
  state: Mt5StateRow,
  symbol: string,
): Promise<void> {
  const list = safeJsonParse<string[]>(state.watch_symbols_json, []);
  if (list.includes(symbol) || list.length >= MAX_WATCH_SYMBOLS) return;
  const next = [...list, symbol];
  await db
    .prepare(`UPDATE mt5_bridge_state SET watch_symbols_json = ?, updated_at_ms = ? WHERE user_id = ?`)
    .bind(JSON.stringify(next), Date.now(), userId)
    .run();
}

export async function dispatchMt5CloudCommand(
  env: WorkerEnv,
  userId: string,
  action:
    | 'PLACE_ORDER'
    | 'MODIFY_ORDER'
    | 'CANCEL_ORDER'
    | 'MODIFY_POSITION_SLTP'
    | 'CLOSE_POSITION'
    | 'GET_CANDLES'
    | 'GET_QUOTE',
  payload: Record<string, unknown>,
  opts?: {
    waitTimeoutMs?: number;
    pollStepMs?: number;
    preloadedState?: Pick<Mt5StateRow, 'connection_purpose' | 'last_heartbeat_ms'> | null;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!env.DB) {
    return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  }
  let state = opts?.preloadedState ?? null;
  if (!state) {
    await ensureMt5BridgeSchema(env.DB);
    state = await env.DB.prepare(
      `SELECT connection_purpose, last_heartbeat_ms FROM mt5_bridge_state WHERE user_id = ? LIMIT 1`,
    )
      .bind(userId)
      .first<Pick<Mt5StateRow, 'connection_purpose' | 'last_heartbeat_ms'>>();
  }

  if (!state) {
    return { status: 404, body: { ok: false, error: 'MT5 Cloud Relay is not configured.' } };
  }

  const isTradeMutation = action !== 'GET_CANDLES' && action !== 'GET_QUOTE';
  if (isTradeMutation && normalizeMt5Purpose(state.connection_purpose) === 'data') {
    return {
      status: 403,
      body: {
        ok: false,
        code: 'READ_ONLY_DATA_MODE',
        error:
          'MetaTrader 5 is connected in Data Feed Only mode. Switch to Live Trading or Both to execute trades.',
      },
    };
  }

  if (!isEaOnlineTimestamp(state.last_heartbeat_ms)) {
    return {
      status: 503,
      body: {
        ok: false,
        code: 'MT5_EA_OFFLINE',
        error:
          'MetaTrader 5 Expert Advisor is offline. Keep MT5 open with TradingIceberg_MT5_Bridge.mq5 attached.',
      },
    };
  }

  const cmdId = generateCommandId();
  const nowMs = Date.now();
  // Supersede stale unclaimed GET_CANDLES commands so rapid symbol/TF switches never backlog the EA
  if (action === 'GET_CANDLES') {
    await env.DB.prepare(
      `DELETE FROM mt5_bridge_commands
       WHERE user_id = ? AND action = 'GET_CANDLES' AND status = 'pending' AND created_at_ms < ?`,
    )
      .bind(userId, nowMs - 1_200)
      .run()
      .catch(() => {});
  }
  await env.DB.prepare(
    `INSERT INTO mt5_bridge_commands (id, user_id, action, payload_json, status, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
  )
    .bind(cmdId, userId, action, JSON.stringify(payload), nowMs, nowMs)
    .run();

  const waitTimeoutMs = Math.max(500, Math.min(15_000, opts?.waitTimeoutMs ?? 8_500));
  const initialPollMs = Math.max(50, Math.min(500, opts?.pollStepMs ?? (action === 'GET_CANDLES' ? 75 : 140)));
  const maxStepMs = action === 'GET_CANDLES' ? 200 : 400;
  const maxAttempts = action === 'GET_CANDLES' ? 36 : 24;
  const deadline = Date.now() + waitTimeoutMs;
  let attempts = 0;

  while (Date.now() < deadline && attempts < maxAttempts) {
    attempts += 1;
    const cmdRow = await env.DB.prepare(
      `SELECT status, result_json FROM mt5_bridge_commands WHERE id = ? AND user_id = ? LIMIT 1`,
    )
      .bind(cmdId, userId)
      .first<{ status: string; result_json: string | null }>();
    if (cmdRow && (cmdRow.status === 'completed' || cmdRow.status === 'failed')) {
      const ack = safeJsonParse<Record<string, unknown>>(cmdRow.result_json, {});
      if (cmdRow.status === 'completed' && ack.ok !== false) {
        return {
          status: 200,
          body: {
            ok: true,
            commandId: cmdId,
            ...ack,
          },
        };
      }
      return {
        status: 400,
        body: {
          ok: false,
          commandId: cmdId,
          retcode: ack.retcode,
          error: String(ack.message || ack.error || 'MT5 EA rejected the command.'),
        },
      };
    }
    // Adaptive backoff stays well under Cloudflare Workers subrequest limits while keeping GET_CANDLES snappy
    const stepMs = Math.min(maxStepMs, Math.round(initialPollMs * (1 + attempts * 0.12)));
    await new Promise((r) => setTimeout(r, stepMs));
  }

  return {
    status: 504,
    body: {
      ok: false,
      code: 'MT5_EA_TIMEOUT',
      commandId: cmdId,
      error: `MT5 EA did not acknowledge ${action} within ${(waitTimeoutMs / 1000).toFixed(1)}s. Verify MT5 is responsive.`,
    },
  };
}

export async function fetchMt5CloudQuote(
  env: WorkerEnv,
  userId: string,
  symbol: string,
  opts?: { allowActiveDispatch?: boolean },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cleanSym = normalizeSymbolKey(symbol);
  if (!cleanSym) return { status: 400, body: { ok: false, error: 'Symbol is required.' } };
  if (!env.DB) return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  await ensureMt5BridgeSchema(env.DB);

  const state = await env.DB.prepare(
    `SELECT * FROM mt5_bridge_state WHERE user_id = ? LIMIT 1`,
  )
    .bind(userId)
    .first<Mt5StateRow>();
  if (!state) return { status: 404, body: { ok: false, error: 'MT5 Cloud Relay is not configured.' } };

  await ensureSymbolWatched(env.DB, userId, state, cleanSym);
  const quotesMap = safeJsonParse<Record<string, Mt5CloudQuote>>(state.quotes_json, {});
  const cached = quotesMap[cleanSym];
  if (cached && Date.now() - cached.timeMs <= MT5_CLOUD_EA_STALE_MS) {
    return {
      status: 200,
      body: {
        ok: true,
        provider: 'MT5',
        quote: {
          ok: true,
          provider: 'MT5',
          symbol: cached.symbol,
          brokerSymbol: cached.brokerSymbol,
          price: cached.mid,
          bid: cached.bid,
          ask: cached.ask,
          spread: cached.spread,
          digits: cached.digits,
          changePercent: null,
          updatedAtMs: cached.timeMs,
          source: 'mt5_cloud_bridge',
        },
      },
    };
  }

  if (opts?.allowActiveDispatch !== false && isEaOnlineTimestamp(state.last_heartbeat_ms)) {
    const res = await dispatchMt5CloudCommand(env, userId, 'GET_QUOTE', { symbol: cleanSym }, { waitTimeoutMs: 4500 });
    if (res.status === 200 && res.body.quote && typeof res.body.quote === 'object') {
      const q = res.body.quote as Record<string, unknown>;
      const bid = parseFinite(q.bid, 0);
      const ask = parseFinite(q.ask, 0);
      const mid = parseFinite(q.mid, bid > 0 && ask > 0 ? (bid + ask) * 0.5 : bid || ask);
      return {
        status: 200,
        body: {
          ok: true,
          provider: 'MT5',
          quote: {
            ok: true,
            provider: 'MT5',
            symbol: cleanSym,
            brokerSymbol: String(q.brokerSymbol || cleanSym),
            price: mid,
            bid,
            ask,
            spread: Math.max(0, ask - bid),
            digits: Math.max(0, Math.min(8, Math.round(parseFinite(q.digits, 5)))),
            changePercent: null,
            updatedAtMs: parseFinite(q.timeMs, Date.now()),
            source: 'mt5_cloud_bridge',
          },
        },
      };
    }
  }

  return {
    status: isEaOnlineTimestamp(state.last_heartbeat_ms) ? 404 : 503,
    body: { ok: false, error: `Live MT5 quote unavailable for ${cleanSym}.` },
  };
}

// Ephemeral in-flight promise coalescing ONLY (strictly zero server-side market-data persistence!)
const inFlightMt5CandleCommands = new Map<
  string,
  Promise<{
    status: number;
    body: {
      ok: boolean;
      symbol?: string;
      digits?: number;
      candles: Mt5CloudCandle[];
      source?: string;
      error?: string;
    };
  }>
>();

export async function fetchMt5CloudCandles(
  env: WorkerEnv,
  userId: string,
  params: {
    symbol: string;
    timeframe?: string;
    limit?: number;
    endTimeMs?: number;
    preloadedState?: Pick<Mt5StateRow, 'connection_purpose' | 'last_heartbeat_ms'> | null;
  },
): Promise<{
  status: number;
  body: {
    ok: boolean;
    symbol?: string;
    digits?: number;
    candles: Mt5CloudCandle[];
    source?: string;
    error?: string;
  };
}> {
  const cleanSym = normalizeSymbolKey(params.symbol);
  const tf = String(params.timeframe || '15m').trim() || '15m';
  const limit = Math.max(10, Math.min(2000, Math.round(Number(params.limit) || 400)));
  const safeEndMs =
    typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0
      ? Math.floor(params.endTimeMs)
      : undefined;
  if (!cleanSym) {
    return { status: 400, body: { ok: false, candles: [], error: 'Symbol is required.' } };
  }

  const dedupKey = `${userId}::${cleanSym}::${tf}::${limit}::${safeEndMs ?? 0}`;
  const existing = inFlightMt5CandleCommands.get(dedupKey);
  if (existing) {
    return existing;
  }

  const run = (async () => {
    const res = await dispatchMt5CloudCommand(
      env,
      userId,
      'GET_CANDLES',
      { symbol: cleanSym, timeframe: tf, limit, ...(safeEndMs ? { endTimeMs: safeEndMs } : {}) },
      { waitTimeoutMs: 7500, pollStepMs: 75, preloadedState: params.preloadedState },
    );
    if (res.status !== 200 || !res.body.ok) {
      return {
        status: res.status,
        body: { ok: false, candles: [], error: String(res.body.error || 'MT5 candle fetch failed.') },
      };
    }

    const rawBars = Array.isArray(res.body.candles) ? res.body.candles : [];
    const candles: Mt5CloudCandle[] = [];
    for (let i = 0; i < rawBars.length; i += 1) {
      const row = rawBars[i];
      if (Array.isArray(row) && row.length >= 5) {
        const openTimeMs = parseFinite(row[0], 0);
        const open = parseFinite(row[1], 0);
        const high = parseFinite(row[2], 0);
        const low = parseFinite(row[3], 0);
        const close = parseFinite(row[4], 0);
        const volume = parseFinite(row[5], 0);
        if (openTimeMs > 0 && close > 0) {
          candles.push({
            openTimeMs,
            open,
            high,
            low,
            close,
            volume,
            isComplete: safeEndMs ? true : i < rawBars.length - 1,
          });
        }
      }
    }
    candles.sort((a, b) => a.openTimeMs - b.openTimeMs);
    return {
      status: 200,
      body: {
        ok: true,
        symbol: String(res.body.symbol || cleanSym),
        digits: Math.max(0, Math.min(8, Math.round(parseFinite(res.body.digits, 5)))),
        candles,
        source: 'mt5_cloud_bridge',
      },
    };
  })();

  inFlightMt5CandleCommands.set(dedupKey, run);
  try {
    return await run;
  } finally {
    if (inFlightMt5CandleCommands.get(dedupKey) === run) {
      inFlightMt5CandleCommands.delete(dedupKey);
    }
  }
}

/**
 * Transparent personal market-data hook for `/api/market/candles`.
 * Only fires when the user has an ONLINE MT5 Cloud Relay EA AND purpose is `'data'` or `'both'`.
 */
export async function fetchPersonalMt5CandlesIfEnabled(
  env: WorkerEnv,
  userId: string,
  params: { symbol: string; timeframe: string; limit: number; endTimeMs?: number },
): Promise<{ symbol: string; digits: number; candles: Mt5CloudCandle[]; source: string } | null> {
  if (!env.DB || !userId) return null;
  await ensureMt5BridgeSchema(env.DB);
  const state = await env.DB.prepare(
    `SELECT connection_purpose, last_heartbeat_ms FROM mt5_bridge_state WHERE user_id = ? LIMIT 1`,
  )
    .bind(userId)
    .first<{ connection_purpose: string; last_heartbeat_ms: number | null }>();
  if (!state) return null;
  if (normalizeMt5Purpose(state.connection_purpose) === 'trading') return null;
  if (!isEaOnlineTimestamp(state.last_heartbeat_ms)) return null;

  const res = await fetchMt5CloudCandles(env, userId, { ...params, preloadedState: state });
  if (res.status !== 200 || !res.body.ok || res.body.candles.length === 0) return null;
  return {
    symbol: res.body.symbol || normalizeSymbolKey(params.symbol),
    digits: res.body.digits ?? 5,
    candles: res.body.candles,
    source: 'mt5_cloud_bridge',
  };
}

/**
 * Transparent personal market-data hook for `/api/market/quote`.
 */
export async function fetchPersonalMt5QuoteIfEnabled(
  env: WorkerEnv,
  userId: string,
  symbol: string,
): Promise<Record<string, unknown> | null> {
  if (!env.DB || !userId) return null;
  await ensureMt5BridgeSchema(env.DB);
  const state = await env.DB.prepare(
    `SELECT connection_purpose, last_heartbeat_ms FROM mt5_bridge_state WHERE user_id = ? LIMIT 1`,
  )
    .bind(userId)
    .first<{ connection_purpose: string; last_heartbeat_ms: number | null }>();
  if (!state) return null;
  if (normalizeMt5Purpose(state.connection_purpose) === 'trading') return null;
  if (!isEaOnlineTimestamp(state.last_heartbeat_ms)) return null;

  const res = await fetchMt5CloudQuote(env, userId, symbol, { allowActiveDispatch: false });
  if (res.status === 200 && res.body.ok && res.body.quote && typeof res.body.quote === 'object') {
    return res.body.quote as Record<string, unknown>;
  }
  return null;
}
