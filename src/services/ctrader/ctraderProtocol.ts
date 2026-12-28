/**
 * Spotware cTrader Open API v2 JSON Protocol Codec & Helpers
 *
 * Official Specification Reference:
 *  - Demo JSON WebSocket / TLS: wss://demo.ctraderapi.com:5036
 *  - Live JSON WebSocket / TLS: wss://live.ctraderapi.com:5036
 *  - OAuth Authorize: https://id.ctrader.com/my/settings/openapi/grantingaccess/
 *  - OAuth Token Exchange / Refresh: https://openapi.ctrader.com/apps/token
 *
 * Scaling Rules (Official Spotware OpenApiModelMessages.proto):
 *  - Relative prices (`ProtoOASpotEvent.bid/ask`, `ProtoOATrendbar.low/delta*`): divide by 100,000.
 *  - Volumes & `ProtoOASymbol.lotSize` / `minVolume` / `maxVolume` / `stepVolume`: all in "cents"
 *    (1/100 of a base unit, e.g., EURUSD 1.00 lot = 100,000 units = 10,000,000 cents; XAUUSD 1.00 lot = 100 oz = 10,000 cents).
 *    Therefore: `volumeCents = Math.round(lots * symbol.lotSize)` and `lots = volumeCents / symbol.lotSize`.
 *  - Money values (`balance`, `swap`, `commission`, etc.): divide by `10 ** moneyDigits` (default 2).
 */

export type CTraderEnvironment = 'demo' | 'live';
export type CTraderConnectionPurpose = 'data' | 'trading' | 'both';

export const CTRADER_HOSTS = Object.freeze({
  demo: 'demo.ctraderapi.com',
  live: 'live.ctraderapi.com',
  port: 5036,
});

export const CTRADER_WS_ENDPOINTS = Object.freeze({
  demo: 'wss://demo.ctraderapi.com:5036',
  live: 'wss://live.ctraderapi.com:5036',
});

export const CTRADER_OAUTH_ENDPOINTS = Object.freeze({
  authorize: 'https://id.ctrader.com/my/settings/openapi/grantingaccess/',
  token: 'https://openapi.ctrader.com/apps/token',
});

export const CTRADER_ALLOWED_HOSTS = new Set<string>([
  'demo.ctraderapi.com',
  'live.ctraderapi.com',
  'id.ctrader.com',
  'openapi.ctrader.com',
]);

export const CTRADER_PRICE_DIVISOR = 100_000;
export const CTRADER_DEFAULT_FX_LOT_SIZE_CENTS = 10_000_000; // 100,000 units * 100 cents

/**
 * Official Spotware `ProtoPayloadType` & `ProtoOAPayloadType` numeric codes.
 */
export const ProtoOAPayloadType = Object.freeze({
  HEARTBEAT_EVENT: 51,
  PROTO_OA_APPLICATION_AUTH_REQ: 2100,
  PROTO_OA_APPLICATION_AUTH_RES: 2101,
  PROTO_OA_ACCOUNT_AUTH_REQ: 2102,
  PROTO_OA_ACCOUNT_AUTH_RES: 2103,
  PROTO_OA_NEW_ORDER_REQ: 2106,
  PROTO_OA_CANCEL_ORDER_REQ: 2108,
  PROTO_OA_AMEND_ORDER_REQ: 2109,
  PROTO_OA_AMEND_POSITION_SLTP_REQ: 2110,
  PROTO_OA_CLOSE_POSITION_REQ: 2111,
  PROTO_OA_ASSET_LIST_REQ: 2112,
  PROTO_OA_ASSET_LIST_RES: 2113,
  PROTO_OA_SYMBOLS_LIST_REQ: 2114,
  PROTO_OA_SYMBOLS_LIST_RES: 2115,
  PROTO_OA_SYMBOL_BY_ID_REQ: 2116,
  PROTO_OA_SYMBOL_BY_ID_RES: 2117,
  PROTO_OA_TRADER_REQ: 2121,
  PROTO_OA_TRADER_RES: 2122,
  PROTO_OA_RECONCILE_REQ: 2124,
  PROTO_OA_RECONCILE_RES: 2125,
  PROTO_OA_EXECUTION_EVENT: 2126,
  PROTO_OA_SUBSCRIBE_SPOTS_REQ: 2127,
  PROTO_OA_SUBSCRIBE_SPOTS_RES: 2128,
  PROTO_OA_UNSUBSCRIBE_SPOTS_REQ: 2129,
  PROTO_OA_UNSUBSCRIBE_SPOTS_RES: 2130,
  PROTO_OA_SPOT_EVENT: 2131,
  PROTO_OA_ORDER_ERROR_EVENT: 2132,
  PROTO_OA_GET_TRENDBARS_REQ: 2137,
  PROTO_OA_GET_TRENDBARS_RES: 2138,
  PROTO_OA_ERROR_RES: 2142,
  PROTO_OA_GET_ACCOUNTS_BY_ACCESS_TOKEN_REQ: 2149,
  PROTO_OA_GET_ACCOUNTS_BY_ACCESS_TOKEN_RES: 2150,
  PROTO_OA_REFRESH_TOKEN_REQ: 2173,
  PROTO_OA_REFRESH_TOKEN_RES: 2174,
} as const);

export type CTraderPeriodName =
  | 'M1'
  | 'M2'
  | 'M3'
  | 'M4'
  | 'M5'
  | 'M10'
  | 'M15'
  | 'M30'
  | 'H1'
  | 'H4'
  | 'H12'
  | 'D1'
  | 'W1'
  | 'MN1';

export const ProtoOATrendbarPeriod: Readonly<Record<CTraderPeriodName, number>> = Object.freeze({
  M1: 1,
  M2: 2,
  M3: 3,
  M4: 4,
  M5: 5,
  M10: 6,
  M15: 7,
  M30: 8,
  H1: 9,
  H4: 10,
  H12: 11,
  D1: 12,
  W1: 13,
  MN1: 14,
});

export interface CTraderJsonEnvelope<T = Record<string, unknown>> {
  clientMsgId?: string;
  payloadType: number;
  payload: T;
}

export interface CTraderRawTrendbar {
  volume?: number;
  period?: number | string;
  low?: number;
  deltaOpen?: number;
  deltaClose?: number;
  deltaHigh?: number;
  utcTimestampInMinutes?: number;
}

export interface CTraderDecodedCandle {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

export interface CTraderSpotQuote {
  symbolId: number;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  spread: number | null;
  timestampMs: number;
}

export interface CTraderSymbolVolumeSpec {
  lotSize?: number;
  minVolume?: number;
  maxVolume?: number;
  stepVolume?: number;
}

export interface CTraderAccountDescriptor {
  ctidTraderAccountId: number;
  isLive: boolean;
  traderLogin: number | null;
  brokerTitleShort: string;
  depositCurrency: string;
}

export interface CTraderSymbolLite {
  symbolId: number;
  symbolName: string;
  enabled: boolean;
  description?: string;
  baseAssetId?: number;
  quoteAssetId?: number;
}

export interface CTraderSymbolDetails extends CTraderSymbolLite {
  digits: number;
  pipPosition: number;
  lotSize: number;
  minVolume: number;
  maxVolume: number;
  stepVolume: number;
}

export function resolveCTraderEndpoint(env: CTraderEnvironment | boolean): {
  environment: CTraderEnvironment;
  hostname: string;
  port: number;
  wsUrl: string;
} {
  const isLive = typeof env === 'boolean' ? env : env === 'live';
  const environment: CTraderEnvironment = isLive ? 'live' : 'demo';
  const hostname = isLive ? CTRADER_HOSTS.live : CTRADER_HOSTS.demo;
  return {
    environment,
    hostname,
    port: CTRADER_HOSTS.port,
    wsUrl: isLive ? CTRADER_WS_ENDPOINTS.live : CTRADER_WS_ENDPOINTS.demo,
  };
}

export function isAllowedCTraderUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return false;
    const proto = parsed.protocol.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    if (!CTRADER_ALLOWED_HOSTS.has(host)) return false;
    if (host === 'demo.ctraderapi.com' || host === 'live.ctraderapi.com') {
      return (proto === 'wss:' || proto === 'https:') && (parsed.port === '' || parsed.port === '5036');
    }
    return proto === 'https:' && (parsed.port === '' || parsed.port === '443');
  } catch {
    return false;
  }
}

export function roundToDigits(value: number, digits = 5): number {
  if (!Number.isFinite(value)) return 0;
  const safeDigits = Math.max(0, Math.min(8, Math.floor(digits)));
  const factor = 10 ** safeDigits;
  return Math.round(value * factor) / factor;
}

export function decodeCTraderPrice(rawIntegerPrice: number, digits = 5): number {
  if (!Number.isFinite(rawIntegerPrice)) return 0;
  return roundToDigits(rawIntegerPrice / CTRADER_PRICE_DIVISOR, digits);
}

export function decodeCTraderMoney(rawAmount: number, moneyDigits = 2): number {
  if (!Number.isFinite(rawAmount)) return 0;
  const safeDigits = Math.max(0, Math.min(8, Math.floor(moneyDigits)));
  const divisor = 10 ** safeDigits;
  return roundToDigits(rawAmount / divisor, Math.max(2, safeDigits));
}

/**
 * Checks whether a Spotware `ProtoOAExecutionEvent (2126)` actually represents an order rejection
 * or error instead of a successful fill/accept/cancel.
 */
export function getCTraderExecutionRejectionError(payload: Record<string, unknown>): string | null {
  const execType = payload.executionType;
  const execStr = typeof execType === 'string' ? execType.toUpperCase() : '';
  const errorCode = typeof payload.errorCode === 'string' ? payload.errorCode.trim() : '';
  const isRejected = execType === 7 || execStr === 'ORDER_REJECTED' || Boolean(errorCode);
  if (!isRejected) return null;
  const desc = typeof payload.description === 'string' ? payload.description.trim() : '';
  if (errorCode && desc) return `${errorCode}: ${desc}`;
  return desc || errorCode || 'cTrader broker rejected the order request.';
}

/**
 * Decodes a Spotware `ProtoOATrendbar` delta-encoded OHLC bar into standard candle values.
 * Formula:
 *   low   = bar.low / 100000
 *   open  = (bar.low + deltaOpen) / 100000
 *   high  = (bar.low + deltaHigh) / 100000
 *   close = (bar.low + deltaClose) / 100000
 */
export function decodeCTraderTrendbar(
  bar: CTraderRawTrendbar,
  digits = 5,
  isComplete = true,
): CTraderDecodedCandle | null {
  const rawLow = Number(bar.low);
  const tsMinutes = Number(bar.utcTimestampInMinutes);
  if (!Number.isFinite(rawLow) || rawLow <= 0 || !Number.isFinite(tsMinutes) || tsMinutes <= 0) {
    return null;
  }

  const deltaOpen = Number.isFinite(Number(bar.deltaOpen)) ? Number(bar.deltaOpen) : 0;
  const deltaHigh = Number.isFinite(Number(bar.deltaHigh)) ? Number(bar.deltaHigh) : 0;
  const deltaClose = Number.isFinite(Number(bar.deltaClose)) ? Number(bar.deltaClose) : 0;

  const low = decodeCTraderPrice(rawLow, digits);
  const open = decodeCTraderPrice(rawLow + deltaOpen, digits);
  const high = decodeCTraderPrice(rawLow + deltaHigh, digits);
  const close = decodeCTraderPrice(rawLow + deltaClose, digits);

  const safeHigh = Math.max(open, high, low, close);
  const safeLow = Math.min(open, high, low, close);
  const volume = Math.max(0, Number(bar.volume ?? 0) || 0);

  return {
    openTimeMs: Math.round(tsMinutes) * 60_000,
    open,
    high: safeHigh,
    low: safeLow,
    close,
    volume,
    isComplete,
  };
}

export function decodeCTraderSpotEvent(
  payload: { symbolId?: number; bid?: number; ask?: number; timestamp?: number },
  digits = 5,
  nowMs = Date.now(),
): CTraderSpotQuote | null {
  const symbolId = Number(payload.symbolId);
  if (!Number.isFinite(symbolId) || symbolId <= 0) return null;

  const rawBid = payload.bid !== undefined && payload.bid !== null ? Number(payload.bid) : NaN;
  const rawAsk = payload.ask !== undefined && payload.ask !== null ? Number(payload.ask) : NaN;

  const bid = Number.isFinite(rawBid) && rawBid > 0 ? decodeCTraderPrice(rawBid, digits) : null;
  const ask = Number.isFinite(rawAsk) && rawAsk > 0 ? decodeCTraderPrice(rawAsk, digits) : null;
  const mid =
    bid !== null && ask !== null
      ? roundToDigits((bid + ask) / 2, digits)
      : bid ?? ask;
  const spread =
    bid !== null && ask !== null
      ? roundToDigits(Math.max(0, ask - bid), digits)
      : null;
  const ts = Number(payload.timestamp);

  return {
    symbolId,
    bid,
    ask,
    mid,
    spread,
    timestampMs: Number.isFinite(ts) && ts > 0 ? ts : nowMs,
  };
}

/**
 * Converts user-entered lots (e.g. `0.01`, `0.1`, `1.0`) into Spotware Open API volume in cents.
 * Note: `ProtoOASymbol.lotSize` is ALREADY in cents (e.g., 10,000,000 for 100k FX lot, 10,000 for 100oz Gold).
 */
export function lotsToCTraderVolume(
  lots: number,
  spec?: CTraderSymbolVolumeSpec,
): { ok: true; volumeCents: number; normalizedLots: number } | { ok: false; error: string } {
  if (!Number.isFinite(lots) || lots <= 0) {
    return { ok: false, error: 'Lot size must be a positive number (e.g. 0.01).' };
  }

  const lotSize =
    spec?.lotSize && Number.isFinite(spec.lotSize) && spec.lotSize > 0
      ? Math.round(spec.lotSize)
      : CTRADER_DEFAULT_FX_LOT_SIZE_CENTS;
  const step =
    spec?.stepVolume && Number.isFinite(spec.stepVolume) && spec.stepVolume > 0
      ? Math.round(spec.stepVolume)
      : Math.max(1, Math.round(lotSize / 100));
  const minVol =
    spec?.minVolume && Number.isFinite(spec.minVolume) && spec.minVolume > 0
      ? Math.round(spec.minVolume)
      : step;
  const maxVol =
    spec?.maxVolume && Number.isFinite(spec.maxVolume) && spec.maxVolume > 0
      ? Math.round(spec.maxVolume)
      : lotSize * 500;

  const rawCents = Math.round(lots * lotSize);
  const quantized = Math.round(rawCents / step) * step;

  if (quantized < minVol) {
    return {
      ok: false,
      error: `Minimum volume for this symbol is ${(minVol / lotSize).toFixed(2)} lots.`,
    };
  }
  if (quantized > maxVol) {
    return {
      ok: false,
      error: `Maximum volume for this symbol is ${(maxVol / lotSize).toFixed(2)} lots.`,
    };
  }

  return {
    ok: true,
    volumeCents: quantized,
    normalizedLots: Math.round((quantized / lotSize) * 10_000) / 10_000,
  };
}

export function ctraderVolumeToLots(
  volumeCents: number,
  lotSizeCents = CTRADER_DEFAULT_FX_LOT_SIZE_CENTS,
): number {
  if (!Number.isFinite(volumeCents) || volumeCents <= 0) return 0;
  const divisor = Number.isFinite(lotSizeCents) && lotSizeCents > 0 ? lotSizeCents : CTRADER_DEFAULT_FX_LOT_SIZE_CENTS;
  return Math.round((volumeCents / divisor) * 10_000) / 10_000;
}

export function mapInsiderviewTimeframeToCTraderPeriod(timeframe: string): {
  periodName: CTraderPeriodName;
  periodCode: number;
  barMs: number;
} {
  const raw = String(timeframe || '15m').trim();
  const upper = raw.toUpperCase();

  // Preserve lowercase 'm' (minutes) vs uppercase 'M' (months)
  if (raw === '1M' || upper === 'MN1' || upper === '1MO') {
    return { periodName: 'MN1', periodCode: ProtoOATrendbarPeriod.MN1, barMs: 30 * 24 * 60 * 60_000 };
  }

  switch (upper) {
    case '1M':
    case 'M1':
    case '1MIN':
      return { periodName: 'M1', periodCode: ProtoOATrendbarPeriod.M1, barMs: 60_000 };
    case '2M':
    case 'M2':
      return { periodName: 'M2', periodCode: ProtoOATrendbarPeriod.M2, barMs: 2 * 60_000 };
    case '3M':
    case 'M3':
      return { periodName: 'M3', periodCode: ProtoOATrendbarPeriod.M3, barMs: 3 * 60_000 };
    case '4M':
    case 'M4':
      return { periodName: 'M4', periodCode: ProtoOATrendbarPeriod.M4, barMs: 4 * 60_000 };
    case '5M':
    case 'M5':
      return { periodName: 'M5', periodCode: ProtoOATrendbarPeriod.M5, barMs: 5 * 60_000 };
    case '10M':
    case 'M10':
      return { periodName: 'M10', periodCode: ProtoOATrendbarPeriod.M10, barMs: 10 * 60_000 };
    case '15M':
    case 'M15':
      return { periodName: 'M15', periodCode: ProtoOATrendbarPeriod.M15, barMs: 15 * 60_000 };
    case '30M':
    case 'M30':
      return { periodName: 'M30', periodCode: ProtoOATrendbarPeriod.M30, barMs: 30 * 60_000 };
    case '1H':
    case 'H1':
    case '60M':
      return { periodName: 'H1', periodCode: ProtoOATrendbarPeriod.H1, barMs: 60 * 60_000 };
    case '4H':
    case 'H4':
    case '240M':
      return { periodName: 'H4', periodCode: ProtoOATrendbarPeriod.H4, barMs: 4 * 60 * 60_000 };
    case '12H':
    case 'H12':
      return { periodName: 'H12', periodCode: ProtoOATrendbarPeriod.H12, barMs: 12 * 60 * 60_000 };
    case '1D':
    case 'D':
    case 'D1':
      return { periodName: 'D1', periodCode: ProtoOATrendbarPeriod.D1, barMs: 24 * 60 * 60_000 };
    case '1W':
    case 'W':
    case 'W1':
      return { periodName: 'W1', periodCode: ProtoOATrendbarPeriod.W1, barMs: 7 * 24 * 60 * 60_000 };
    default:
      return { periodName: 'M15', periodCode: ProtoOATrendbarPeriod.M15, barMs: 15 * 60_000 };
  }
}

export function normalizeCTraderSymbolQuery(input: string): string {
  const cleaned = String(input || '')
    .trim()
    .replace(/^[A-Za-z0-9_-]+:/, '')
    .replace(/[\s/_.-]+/g, '')
    .toUpperCase();
  if (cleaned === 'GOLD') return 'XAUUSD';
  if (cleaned === 'SILVER') return 'XAGUSD';
  if (cleaned === 'WTI' || cleaned === 'CRUDEOIL') return 'USOIL';
  return cleaned;
}

export function extractCTraderAuthCode(codeOrUrl: string): string {
  const raw = String(codeOrUrl || '').trim();
  if (!raw) return '';
  if (raw.startsWith('http://') || raw.startsWith('https://') || raw.includes('code=')) {
    try {
      const normalized = raw.startsWith('http') ? raw : `https://localhost/?${raw.replace(/^\?/, '')}`;
      const parsed = new URL(normalized);
      const fromQuery = parsed.searchParams.get('code')?.trim();
      if (fromQuery) return fromQuery;
    } catch {
      const match = raw.match(/[?&]code=([^&#\s]+)/i);
      if (match?.[1]) return decodeURIComponent(match[1]).trim();
    }
  }
  return raw;
}

export function buildCTraderAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  scope?: 'trading' | 'accounts';
}): string {
  const url = new URL(CTRADER_OAUTH_ENDPOINTS.authorize);
  url.searchParams.set('client_id', params.clientId.trim());
  url.searchParams.set('redirect_uri', params.redirectUri.trim());
  url.searchParams.set('scope', params.scope === 'accounts' ? 'accounts' : 'trading');
  url.searchParams.set('product', 'web');
  return url.toString();
}

export function buildCTraderJsonEnvelope<T extends Record<string, unknown>>(
  payloadType: number,
  payload: T,
  clientMsgId?: string,
): string {
  const envelope: CTraderJsonEnvelope<T> = {
    ...(clientMsgId ? { clientMsgId } : {}),
    payloadType,
    payload,
  };
  return JSON.stringify(envelope);
}

export function parseCTraderJsonEnvelope(raw: string): CTraderJsonEnvelope<Record<string, unknown>> | null {
  try {
    const parsed = JSON.parse(raw) as Partial<CTraderJsonEnvelope<Record<string, unknown>>>;
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.payloadType !== 'number') {
      return null;
    }
    return {
      clientMsgId: typeof parsed.clientMsgId === 'string' ? parsed.clientMsgId : undefined,
      payloadType: parsed.payloadType,
      payload:
        typeof parsed.payload === 'object' && parsed.payload !== null
          ? (parsed.payload as Record<string, unknown>)
          : {},
    };
  } catch {
    return null;
  }
}
