/**
 * Firebase Cloud Messaging (FCM HTTP v1) Push Dispatcher & Background Alert Evaluator
 * for Insiderview Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Uses pure Web Crypto API (RSASSA-PKCS1-v1_5 SHA-256) to mint short-lived Google OAuth2
 * access tokens from `env.FCM_SERVICE_ACCOUNT_JSON` — zero Node SDK dependencies!
 *
 * Free-Tier Safety:
 *  - Exits in 1 tiny D1 read if FCM is not configured or zero devices have push tokens
 *  - Deduplicates symbols across users and caps live quote lookups to 20 per 5-min cron tick
 *  - Auto-prunes stale/unregistered FCM device tokens from `push_device_tokens`
 */

import type { FetchLike } from './marketProxy';
import type { WorkerEnv } from './types';

export interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface PushMessagePayload {
  title: string;
  body: string;
  symbol?: string;
  instrumentId?: string;
  alertId?: string;
  kind?: 'price_alert' | 'test_push' | 'order_fill';
}

export interface PushDispatchResult {
  ok: boolean;
  sent: number;
  failed: number;
  pruned: number;
  reason?: string;
}

interface CachedAccessToken {
  projectId: string;
  clientEmail: string;
  accessToken: string;
  expiresAtMs: number;
}

let cachedOAuthToken: CachedAccessToken | null = null;
const FCM_OAUTH_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

export function parseFcmServiceAccount(raw?: string): FcmServiceAccount | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<FcmServiceAccount>;
    if (
      typeof parsed.project_id === 'string' &&
      parsed.project_id.trim().length > 0 &&
      typeof parsed.client_email === 'string' &&
      parsed.client_email.includes('@') &&
      typeof parsed.private_key === 'string' &&
      parsed.private_key.includes('PRIVATE KEY')
    ) {
      return {
        project_id: parsed.project_id.trim(),
        client_email: parsed.client_email.trim(),
        private_key: parsed.private_key.replace(/\\n/g, '\n'),
        token_uri:
          parsed.token_uri === 'https://oauth2.googleapis.com/token' ||
          parsed.token_uri === 'https://accounts.google.com/o/oauth2/token'
            ? parsed.token_uri
            : 'https://oauth2.googleapis.com/token',
      };
    }
  } catch {
    // Invalid JSON secret
  }
  return null;
}

export function isFcmConfigured(env: WorkerEnv): boolean {
  return parseFcmServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON) !== null;
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(obj: Record<string, unknown>): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToPkcs8Bytes(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes.buffer;
}

async function fetchFcmWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = 10_000,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchFn(url, { ...init, signal: controller?.signal });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function getFcmOAuthAccessToken(
  sa: FcmServiceAccount,
  fetchFn: FetchLike,
  forceRefresh = false,
): Promise<string> {
  const nowMs = Date.now();
  if (
    !forceRefresh &&
    cachedOAuthToken &&
    cachedOAuthToken.projectId === sa.project_id &&
    cachedOAuthToken.clientEmail === sa.client_email &&
    cachedOAuthToken.expiresAtMs - nowMs > 120_000
  ) {
    return cachedOAuthToken.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const headerB64 = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claimB64 = base64UrlEncodeJson({
    iss: sa.client_email,
    scope: FCM_OAUTH_SCOPE,
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600,
  });
  const signingInput = `${headerB64}.${claimB64}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8Bytes(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput),
  );
  const assertion = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(sigBuf))}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  }).toString();

  const res = await fetchFcmWithTimeout(fetchFn, sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`FCM OAuth token error (${res.status}): ${errText.slice(0, 180)}`);
  }
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new Error('FCM OAuth response missing access_token');
  }
  const ttlSec = typeof json.expires_in === 'number' && json.expires_in > 300 ? json.expires_in : 3300;
  cachedOAuthToken = {
    projectId: sa.project_id,
    clientEmail: sa.client_email,
    accessToken: json.access_token,
    expiresAtMs: nowMs + ttlSec * 1000,
  };
  return json.access_token;
}

export async function getPushStatusForUser(
  env: WorkerEnv,
  userId: string,
): Promise<{
  ok: true;
  fcmConfigured: boolean;
  registeredDevices: number;
  platforms: string[];
}> {
  const fcmConfigured = isFcmConfigured(env);
  try {
    const rows = await env.DB.prepare(
      `SELECT platform, device_id
         FROM push_device_tokens
        WHERE user_id = ?
        ORDER BY updated_at_ms DESC
        LIMIT 25`,
    )
      .bind(userId)
      .all<{ platform: string; device_id: string }>();
    const list = rows.results || [];
    const platforms = Array.from(new Set(list.map((r) => String(r.platform || 'android'))));
    return {
      ok: true,
      fcmConfigured,
      registeredDevices: list.length,
      platforms,
    };
  } catch {
    return {
      ok: true,
      fcmConfigured,
      registeredDevices: 0,
      platforms: [],
    };
  }
}

export async function sendPushToUserDevices(
  env: WorkerEnv,
  userId: string,
  payload: PushMessagePayload,
  fetchFn: FetchLike = (input, init) => fetch(input, init),
): Promise<PushDispatchResult> {
  const sa = parseFcmServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON);
  if (!sa) {
    return {
      ok: false,
      sent: 0,
      failed: 0,
      pruned: 0,
      reason: 'fcm_not_configured',
    };
  }

  let devices: Array<{ device_id: string; push_token: string; platform: string }> = [];
  try {
    const res = await env.DB.prepare(
      `SELECT device_id, push_token, platform
         FROM push_device_tokens
        WHERE user_id = ?
        ORDER BY updated_at_ms DESC
        LIMIT 12`,
    )
      .bind(userId)
      .all<{ device_id: string; push_token: string; platform: string }>();
    devices = res.results || [];
  } catch {
    return { ok: false, sent: 0, failed: 0, pruned: 0, reason: 'no_push_table' };
  }

  if (devices.length === 0) {
    return { ok: false, sent: 0, failed: 0, pruned: 0, reason: 'no_registered_devices' };
  }

  let accessToken: string;
  try {
    accessToken = await getFcmOAuthAccessToken(sa, fetchFn);
  } catch (err) {
    return {
      ok: false,
      sent: 0,
      failed: devices.length,
      pruned: 0,
      reason: err instanceof Error ? err.message : 'fcm_oauth_error',
    };
  }
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;

  let sent = 0;
  let failed = 0;
  let pruned = 0;

  const dispatchDevice = async (dev: { device_id: string; push_token: string; platform: string }) => {
    const dataMap: Record<string, string> = {
      kind: typeof payload.kind === 'string' && payload.kind ? payload.kind.slice(0, 48) : 'price_alert',
    };
    if (typeof payload.symbol === 'string' && payload.symbol) {
      dataMap.symbol = payload.symbol.slice(0, 48);
    }
    if (typeof payload.instrumentId === 'string' && payload.instrumentId) {
      dataMap.instrumentId = payload.instrumentId.slice(0, 96);
    }
    if (typeof payload.alertId === 'string' && payload.alertId) {
      dataMap.alertId = payload.alertId.slice(0, 64);
    }

    const bodyJson = JSON.stringify({
      message: {
        token: dev.push_token,
        notification: {
          title: String(payload.title || '').slice(0, 120),
          body: String(payload.body || '').slice(0, 320),
        },
        data: dataMap,
        android: {
          priority: 'high',
          ttl: '300s',
          notification: {
            channel_id: 'insiderview_price_alerts',
            sound: 'default',
            default_vibrate_timings: true,
          },
        },
      },
    });

    const postOnce = (tok: string) =>
      fetchFcmWithTimeout(fetchFn, endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: bodyJson,
      });

    try {
      let resp = await postOnce(accessToken);
      if (resp.status === 401) {
        await resp.body?.cancel?.().catch(() => {});
        cachedOAuthToken = null;
        try {
          accessToken = await getFcmOAuthAccessToken(sa, fetchFn, true);
          resp = await postOnce(accessToken);
        } catch {
          // keep original 401
        }
      }
      if (resp.ok) {
        await resp.body?.cancel?.().catch(() => {});
        sent += 1;
      } else {
        failed += 1;
        const errText = await resp.text().catch(() => '');
        const isStaleToken =
          resp.status === 404 ||
          errText.includes('UNREGISTERED') ||
          errText.includes('SENDER_ID_MISMATCH') ||
          errText.includes('registration-token-not-registered') ||
          errText.includes('not a valid FCM registration token');
        if (isStaleToken) {
          try {
            await env.DB.prepare('DELETE FROM push_device_tokens WHERE user_id = ? AND device_id = ?')
              .bind(userId, dev.device_id)
              .run();
            pruned += 1;
          } catch {
            // Non-fatal cleanup error
          }
        }
      }
    } catch {
      failed += 1;
    }
  };

  // Chunk device dispatches to concurrency <= 4 to respect Cloudflare Workers' 6-connection pool
  for (let i = 0; i < devices.length; i += 4) {
    await Promise.allSettled(devices.slice(i, i + 4).map((dev) => dispatchDevice(dev)));
  }

  return { ok: sent > 0, sent, failed, pruned };
}

export async function sendTestPushToUser(
  env: WorkerEnv,
  userId: string,
  fetchFn: FetchLike = (input, init) => fetch(input, init),
): Promise<PushDispatchResult> {
  return sendPushToUserDevices(
    env,
    userId,
    {
      title: 'TradingIceberg Background Push Active',
      body: 'Real-time Firebase Cloud Messaging alerts are connected for this device.',
      kind: 'test_push',
    },
    fetchFn,
  );
}

export function parseProviderAndSymbolForAlert(instrumentId: string, fallbackSymbol: string): {
  provider: string;
  symbol: string;
} {
  const parts = String(instrumentId || '').split(':').filter(Boolean);
  const fallbackSym = fallbackSymbol.trim().toUpperCase();
  if (parts.length >= 2) {
    const rawProv = parts[0].toUpperCase();
    const rawSeg = parts.length >= 3 ? parts[1].toUpperCase() : '';
    const sym = parts[parts.length - 1].toUpperCase();
    if (rawProv === 'EXNESS' || rawProv === 'SWISSQUOTE' || rawProv === 'FOREX' || rawProv === 'EXNESS_API') {
      return { provider: 'EXNESS_API', symbol: sym };
    }
    if (rawProv === 'NSE' || rawProv === 'FYERS' || rawProv === 'BSE' || rawProv === 'MCX') {
      return { provider: 'FYERS', symbol: fallbackSym || sym };
    }
    if (rawProv === 'BINANCE') {
      const isFut = rawSeg === 'FUTURES' || rawSeg === 'PERP';
      return { provider: isFut ? 'BINANCE_FUTURES' : 'BINANCE_SPOT', symbol: sym };
    }
    if (rawProv === 'COINDCX') {
      const isFut = rawSeg === 'FUTURES' || rawSeg === 'PERP';
      return { provider: isFut ? 'COINDCX_FUTURES' : 'COINDCX_SPOT', symbol: sym };
    }
    return { provider: rawProv, symbol: sym };
  }
  return {
    provider: 'BINANCE_SPOT',
    symbol: fallbackSym,
  };
}

export function checkBackgroundAlertHit(
  condition: string,
  price: number,
  targetPrice: number,
  lastEvalPrice: number | null,
): boolean {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(targetPrice) || targetPrice <= 0) {
    return false;
  }
  switch (condition) {
    case 'greater_than':
      return price >= targetPrice;
    case 'crossing_up':
      // Require an observed baseline prior price so newly synced alerts never false-fire on first tick
      return lastEvalPrice !== null && lastEvalPrice < targetPrice && price >= targetPrice;
    case 'less_than':
      return price <= targetPrice;
    case 'crossing_down':
      return lastEvalPrice !== null && lastEvalPrice > targetPrice && price <= targetPrice;
    case 'crossing':
      if (lastEvalPrice === null) return false;
      return (
        (lastEvalPrice < targetPrice && price >= targetPrice) ||
        (lastEvalPrice > targetPrice && price <= targetPrice)
      );
    default:
      return false;
  }
}

/**
 * Legacy shared-quote background evaluator retired under Strict BYO-Broker Mode.
 * Per-user 24/7 alerts are evaluated strictly via UserAlertEngineDO using each user's
 * own connected broker credentials (`cloudAlertEngine.ts`).
 */
export async function evaluateBackgroundAlertsAndPush(
  _env: WorkerEnv,
  _fetchFn: FetchLike = (input, init) => fetch(input, init),
  _nowMs = Date.now(),
): Promise<{ checkedUsers: number; checkedAlerts: number; triggered: number; pushesSent: number }> {
  return { checkedUsers: 0, checkedAlerts: 0, triggered: 0, pushesSent: 0 };
}

export function __resetFcmTokenCacheForTests(): void {
  cachedOAuthToken = null;
}
