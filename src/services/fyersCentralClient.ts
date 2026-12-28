/**
 * Typed client for the Centralized FYERS API v3 Auto-Token Cloud Hub
 * hosted on the Insiderview Cloudflare Worker (`/api/fyers/*` and `/api/market/depth`).
 *
 * Shared across Desktop, Web PWA, and Android Mobile APK so connecting FYERS once
 * powers automatic daily TOTP token refresh and live NSE data across all 3 platforms.
 */

export interface FyersCentralStatus {
  configured: boolean;
  source: 'env_secrets' | 'cloud_vault' | 'none';
  connected: boolean;
  fyersIdMasked: string | null;
  appIdMasked: string | null;
  redirectUri?: string | null;
  hasRefreshToken?: boolean;
  refreshTokenExpiresAtIso?: string | null;
  expiresAtIso: string | null;
  generatedAtMs: number | null;
  lastError: string | null;
  rateLimitedUntilMs: number | null;
}

export interface FyersCentralOAuthStartResponse {
  ok: boolean;
  authUrl?: string;
  redirectUri?: string;
  isWorkerCallback?: boolean;
  workerCallbackUrl?: string;
  error?: string;
}

export interface FyersCentralConfigInput {
  appId: string;
  secretKey?: string;
  fyersId?: string;
  pin?: string;
  totpKey?: string;
  redirectUri?: string;
  accessToken?: string;
}

export interface FyersCentralDepthLevel {
  orders: number;
  qty: number;
  price: number;
}

export interface FyersCentralDepthResponse {
  ok: true;
  provider: 'FYERS';
  symbol: string;
  fyersSymbol: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  change: number;
  changePct: number;
  totalBidQty: number;
  totalAskQty: number;
  bidPct: number;
  askPct: number;
  bids: FyersCentralDepthLevel[];
  asks: FyersCentralDepthLevel[];
  isEstimatedDepth: false;
  source: 'FYERS_V3_L2';
  updatedAtMs: number;
}

const RETIRED_CENTRAL_FYERS_MSG =
  'Central shared FYERS Hub has been retired under BYO-Broker Mode. Connect your own personal FYERS account in Broker Hub.';

export async function fetchFyersCentralStatus(
  _serverUrl: string,
  _signal?: AbortSignal,
): Promise<FyersCentralStatus | null> {
  return {
    configured: false,
    source: 'none',
    connected: false,
    fyersIdMasked: null,
    appIdMasked: null,
    redirectUri: null,
    hasRefreshToken: false,
    refreshTokenExpiresAtIso: null,
    expiresAtIso: null,
    generatedAtMs: null,
    lastError: null,
    rateLimitedUntilMs: null,
  };
}

export async function saveFyersCentralConfig(
  _serverUrl: string,
  _jwtToken: string,
  _input: FyersCentralConfigInput,
): Promise<{ ok: boolean; message: string; status?: FyersCentralStatus }> {
  return { ok: false, message: RETIRED_CENTRAL_FYERS_MSG };
}

export async function refreshFyersCentralToken(
  _serverUrl: string,
  _jwtToken: string,
): Promise<{ ok: boolean; message: string; status?: FyersCentralStatus }> {
  return { ok: false, message: RETIRED_CENTRAL_FYERS_MSG };
}

export async function startFyersCentralOAuth(
  _serverUrl: string,
  _jwtToken: string,
): Promise<FyersCentralOAuthStartResponse> {
  return { ok: false, error: RETIRED_CENTRAL_FYERS_MSG };
}

export async function exchangeFyersCentralAuthCode(
  _serverUrl: string,
  _jwtToken: string,
  _authCodeOrUrl: string,
): Promise<{ ok: boolean; message: string; hasRefreshToken?: boolean; status?: FyersCentralStatus }> {
  return { ok: false, message: RETIRED_CENTRAL_FYERS_MSG };
}

export async function disconnectFyersCentralConfig(
  _serverUrl: string,
  _jwtToken: string,
): Promise<{ ok: boolean; message: string; status?: FyersCentralStatus }> {
  return { ok: false, message: RETIRED_CENTRAL_FYERS_MSG };
}

export async function fetchFyersCentralDepthFromWorker(
  _serverUrl: string,
  _symbol: string,
  _signal?: AbortSignal,
  _live = false,
): Promise<FyersCentralDepthResponse | null> {
  return null;
}

export function formatFyersExpiryIst(isoStr: string | null | undefined): string {
  if (!isoStr) return '06:00 IST';
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return '06:00 IST';
  try {
    return (
      new Date(ms).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }) + ' IST'
    );
  } catch {
    return '06:00 IST';
  }
}
