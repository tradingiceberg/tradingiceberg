/**
 * Insiderview Cloud Sync & OHLC Edge Worker (Cloudflare Workers + D1 SQLite).
 *
 * Endpoints:
 *  - GET  /api/health
 *  - POST /api/auth/register        (Email + Password -> PBKDF2-SHA256 + HS256 JWT)
 *  - POST /api/auth/login           (Email + Password -> HS256 JWT)
 *  - GET  /api/auth/me              (Verify JWT)
 *  - GET  /api/sync/pull?sinceMs=0  (Fetch LWW synced drawings, indicators, alerts, watchlists, prefs)
 *  - POST /api/sync/push            (Upsert LWW synced entities with conflict-free updatedAtMs guard)
 *  - GET  /api/market/symbols       (Curated Crypto + Forex/Metals catalog for Web/Mobile)
 *  - GET  /api/market/candles       (CORS-free Edge-cached OHLC proxy)
 *  - GET  /api/market/quote         (CORS-free Live Quote / Swissquote BBO proxy)
 */

import {
  ACCESS_TOKEN_TTL_SEC,
  REFRESH_TOKEN_TTL_SEC,
  generateUserId,
  hashPassword,
  isValidEmail,
  normalizeEmail,
  sha256Hex,
  signJwt,
  verifyJwt,
  verifyPassword,
} from './auth';
import {
  DEFAULT_ALLOWED_ORIGINS,
  SECURITY_RESPONSE_HEADERS,
  checkSlidingWindowRateLimit,
  getHashedClientIp,
  getUserTokenVersion,
  isJwtSessionRevoked,
  isOriginAllowed,
  issueIntegrityChallengeNonce,
  issueSessionTokens,
  pruneSecurityTables,
  resetSlidingWindowRateLimit,
  revokeAllUserSessions,
  revokeRefreshTokenByPossession,
  revokeSingleSession,
  rotateRefreshToken,
  verifyPlayIntegrityRequest,
} from './sessionSecurity';
import {
  appendSecurityAuditEvent,
  getUserTradingRiskCaps,
  listSecurityAuditEvents,
  recordLoginDeviceAndAlertIfNew,
  updateUserTradingRiskCaps,
  type UpdateRiskCapsInput,
} from './tier3Security';
import {
  fetchTrustedGithubAssetResponse,
  isTrustedGithubAssetUrl,
  resolveLatestReleasePayload,
} from './latestRelease';
import {
  SSO_BIND_COOKIE_NAME,
  SSO_COOKIE_NAME,
  buildLegacyOAuthBindClearCookieHeader,
  buildOAuthBindSetCookieHeader,
  buildSsoSetCookieHeader,
  getAuthProvidersInfo,
  handleEmailOtpRequest,
  handleEmailOtpVerify,
  handleGoogleOAuthCallback,
  handleGoogleOAuthInit,
  handleGoogleOAuthPoll,
  handlePasswordResetWithOtp,
  pruneExpiredAuthArtifacts,
  sanitizeAllowedNextUrl,
  verifySsoHandoffCode,
} from './authOAuthOtp';
import {
  TOP_NSE_WATCHLIST_SYMBOLS,
  type FetchLike,
} from './marketProxy';
import {
  isCloudArchiveAllowedInstrument,
  normalizeArchiveTimeframe,
  pruneExpiredTickArchive,
  queryCloudFootprintArchive,
  queryCloudWhaleArchive,
  TICK_ARCHIVE_RETENTION_DAYS,
  upsertCloudFootprintArchive,
  upsertCloudWhaleArchive,
} from './tickArchive';
import { fetchEdgeCotReport } from './cotReport';
import {
  getTelemetryHealthSummary,
  ingestTelemetryBatch,
  pruneExpiredTelemetryEvents,
  registerPushDeviceToken,
  unregisterPushDeviceToken,
} from './telemetryPush';
import {
  getPushStatusForUser,
  isFcmConfigured,
  sendPushToUserDevices,
  sendTestPushToUser,
} from './pushNotifications';
import {
  evaluateConfiguredCloudChannelAlertsCron,
  evaluateUserCloudAlerts,
  getUserCloudAlertChannels,
  listUserCloudAlertHistory,
  loadActiveCloudAlertsForUser,
  pruneExpiredCloudAlertDeliveries,
  saveUserCloudAlertChannels,
  sendTestCloudAlertChannel,
  type SaveCloudAlertChannelsInput,
} from './cloudAlertEngine';
import {
  deleteAccountByEmailAndPassword,
  exportUserAccountData,
  permanentlyDeleteUserAccount,
  renderPrivacyPolicyHtml,
  renderRefundPolicyHtml,
  renderTermsAndDisclaimerHtml,
  renderWebAccountDeletionHtml,
} from './accountCompliance';
import {
  adminGenerateLicenseKeys,
  adminGrantUserLicense,
  adminListLicenseKeys,
  adminRevokeLicenseKey,
  checkBrokerSlotAvailable,
  getEffectiveUserEntitlement,
  getUserLicenseStatus,
  isLicensePermissiveMode,
  handleLicenseHeartbeat,
  pruneCommercialLicensingTables,
  redeemLicenseKeyForUser,
  revokeUserDeviceLease,
  sanitizeLicenseDeviceId,
} from './commercialLicensing';
import {
  createBillingCheckout,
  getBillingCatalogForClient,
  handleRazorpayWebhook,
  handleStripeWebhook,
  isValidBillingOrderId,
  listUserBillingOrders,
  pruneBillingWebhookEvents,
  renderBillingReturnHtml,
  syncBillingOrderStatus,
} from './commercialBilling';
import {
  INDIAN_BROKER_CATALOG,
  buildBrokerDirectLoginUrl,
  connectUserBroker,
  disconnectUserBroker,
  fetchPersonalBrokerNseBulkQuotes,
  fetchPersonalBrokerNseCandlesDetailed,
  fetchPersonalBrokerNseOptionChain,
  fetchPersonalBrokerNseQuote,
  fetchPersonalCryptoOptionChain,
  isValidIndianBrokerId,
  listTopBrokerRequests,
  listUserBrokerConnections,
  renderBrokerOAuthCallbackHtml,
  setPrimaryUserBroker,
  submitBrokerIntegrationRequest,
} from './userBrokers';
import {
  cancelIndianBrokerOrder,
  fetchIndianBrokerOrders,
  fetchIndianBrokerPositions,
  modifyIndianBrokerOrder,
  placeIndianBrokerOrder,
} from './indianBrokerTrading';
import {
  cancelDeltaOrder,
  connectDeltaLiveApi,
  disconnectDeltaLiveApi,
  fetchDeltaOpenOrders,
  fetchDeltaPositions,
  fetchDeltaWalletBalances,
  getDeltaLiveStatus,
  modifyDeltaOrder,
  placeDeltaOrder,
} from './deltaExchangeTrading';
import {
  TOP_BINANCE_WATCHLIST_SYMBOLS,
  connectBinanceByoApiKey,
  disconnectBinanceByoApiKey,
  fetchPersonalBinanceBulkTickers,
  fetchPersonalBinanceCandlesDetailed,
  fetchPersonalBinanceQuoteDetailed,
  getBinanceByoStatus,
} from './binanceByo';
import {
  amendCTraderOrder,
  amendCTraderPositionSlTp,
  buildCTraderDirectOAuthUrl,
  cancelCTraderOrder,
  closeCTraderPosition,
  connectCTraderAccount,
  disconnectCTraderAccount,
  fetchCTraderAccountInfo,
  fetchCTraderCandles,
  fetchCTraderReconcile,
  fetchCTraderSnapshot,
  fetchCTraderSpotQuote,
  fetchCTraderSymbols,
  fetchPersonalCTraderCandlesIfEnabled,
  fetchPersonalCTraderQuoteIfEnabled,
  getCTraderLiveStatus,
  placeCTraderOrder,
  renderCTraderOAuthCallbackHtml,
  selectCTraderAccount,
  updateCTraderConnectionPurpose,
} from './ctraderTrading';
import {
  disconnectMt5CloudBridge,
  dispatchMt5CloudCommand,
  fetchMt5CloudCandles,
  fetchMt5CloudQuote,
  fetchMt5CloudSnapshot,
  fetchPersonalMt5CandlesIfEnabled,
  fetchPersonalMt5QuoteIfEnabled,
  getMt5CloudStatus,
  handleMt5EaAck,
  handleMt5EaHeartbeat,
  setupMt5CloudBridge,
  updateMt5CloudPurpose,
} from './mt5Bridge';
import {
  amendExnessDirectPositionSlTp,
  cancelExnessDirectOrder,
  closeExnessDirectPosition,
  connectExnessDirectApi,
  disconnectExnessDirectApi,
  fetchExnessDirectCandles,
  fetchExnessDirectInstruments,
  fetchExnessDirectQuote,
  fetchExnessDirectSnapshot,
  fetchPersonalExnessBulkTickers,
  fetchPersonalExnessDirectCandlesIfEnabled,
  fetchPersonalExnessDirectQuoteIfEnabled,
  getExnessDirectStatus,
  handleExnessDirectTicksWebSocket,
  modifyExnessDirectOrder,
  placeExnessDirectOrder,
  updateExnessDirectPurpose,
  type ExnessConnectionPurpose,
} from './exnessDirectApi';
import {
  buildUnifiedBrokerSyncState,
  checkBrokerTradingPurposeAllowed,
  clearUserBrokerPurpose,
  setUserBrokerPurpose,
} from './brokerCloudSync';
import {
  cancelCoinDcxLiveOrder,
  connectCoinDcxLiveAccount,
  disconnectCoinDcxLiveAccount,
  exitCoinDcxFuturesPosition,
  fetchCoinDcxInstrumentSpec,
  fetchCoinDcxLiveAccount,
  getCoinDcxLiveStatus,
  placeCoinDcxLiveOrder,
  setCoinDcxFuturesPositionTpSl,
  updateCoinDcxLivePreferences,
  type CoinDcxMarginCurrency,
  type CoinDcxMarginMode,
  type CoinDcxMarketType,
} from './coindcxTrading';
import {
  MAX_AI_MESSAGE_CHARS,
  SECURITY_REFUSAL_REPLY,
  consumeAiQuotaOrCredit,
  getAiQuotaStatus,
  inspectSecurityFirewall,
  inspectTapeSnapshotSecurity,
  isValidStrategyCoderPrompt,
  pruneExpiredAiQuotaRows,
  refundAiQuotaOrCredit,
  resolveDailyFreeAiLimit,
  runIsolatedStrategyCoderAi,
  runIsolatedTapeAi,
  sanitizeMarketTapeSnapshot,
} from './tapeAiAnalyst';
import type {
  SyncEntityRecord,
  SyncEntityType,
  SyncPushPayload,
  WorkerEnv,
} from './types';

const VALID_ENTITY_TYPES = new Set<SyncEntityType>([
  'drawing',
  'indicator',
  'alert',
  'watchlist',
  'preference',
]);

function buildCorsHeaders(env: WorkerEnv, request: Request): Record<string, string> {
  const configured = (env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS).trim();
  const reqOrigin = (request.headers.get('Origin') || '').trim();

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, X-Device-Id, X-Integrity-Token, X-Integrity-Nonce, X-Client-Platform',
    'Access-Control-Max-Age': '86400',
  };

  if (configured === '*') {
    headers['Access-Control-Allow-Origin'] = '*';
  } else if (reqOrigin && isOriginAllowed(reqOrigin, configured)) {
    headers['Access-Control-Allow-Origin'] = reqOrigin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Vary'] = 'Origin';
  } else if (!reqOrigin) {
    // Non-browser native / curl / Electron backend requests carry no Origin header; omit wildcard reflection
    headers['Vary'] = 'Origin';
  } else {
    // Untrusted browser Origin: intentionally omit Access-Control-Allow-Origin so browser blocks cross-origin reads
    headers['Vary'] = 'Origin';
  }

  return headers;
}

function parseAllCookieValues(request: Request, cookieName: string): string[] {
  const rawHeader = request.headers.get('Cookie') || '';
  if (!rawHeader) return [];
  const out: string[] = [];
  const parts = rawHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim();
    if (k === cookieName) {
      const val = part.slice(eqIdx + 1).trim();
      if (!val) continue;
      try {
        out.push(decodeURIComponent(val));
      } catch {
        out.push(val);
      }
    }
  }
  return out;
}

function parseCookieValue(request: Request, cookieName: string): string | null {
  const all = parseAllCookieValues(request, cookieName);
  return all.length > 0 ? all[0] : null;
}

function isTrustedOriginForCookieAuth(
  request: Request,
  env: WorkerEnv,
  requireOriginHeader: boolean,
): boolean {
  const secFetchSite = (request.headers.get('Sec-Fetch-Site') || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') return false;
  const reqOrigin = (request.headers.get('Origin') || '').trim();
  if (!reqOrigin) return !requireOriginHeader;
  const configured = (env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s !== '*')
    .join(',');
  return Boolean(configured && isOriginAllowed(reqOrigin, configured));
}

async function buildSignedSsoCookieHeaders(
  url: URL,
  env: WorkerEnv,
  user: { id: string; email: string; displayName: string },
  explicitTokenVersion?: number,
): Promise<Record<string, string>> {
  const probe = buildSsoSetCookieHeader(url, 'probe', false);
  if (!probe) return {};
  try {
    const tv =
      typeof explicitTokenVersion === 'number' && Number.isFinite(explicitTokenVersion)
        ? Math.max(1, Math.floor(explicitTokenVersion))
        : await getUserTokenVersion(env, user.id);
    const ssoJwt = await signJwt(
      {
        sub: user.id,
        email: user.email,
        name: user.displayName,
        iss: getJwtIssuer(env),
        tv,
        use: 'sso_cookie',
      },
      getJwtSecret(env),
      REFRESH_TOKEN_TTL_SEC,
    );
    const headerVal = buildSsoSetCookieHeader(url, ssoJwt, false);
    return headerVal ? { 'Set-Cookie': headerVal } : {};
  } catch {
    return {};
  }
}

async function resolveUserEffectivePlanSummary(
  env: WorkerEnv,
  userId: string,
  email: string,
): Promise<{ tier: 'FREE' | 'LITE' | 'PRO'; plan: 'Free' | 'Lite' | 'Pro' }> {
  if (isCentralHubAdmin(env, { email })) {
    return { tier: 'PRO', plan: 'Pro' };
  }
  try {
    const row = await env.DB.prepare(
      'SELECT tier, status, expires_at_ms FROM user_licenses WHERE user_id = ? LIMIT 1',
    )
      .bind(userId)
      .first<{ tier?: string; status?: string; expires_at_ms?: number | null }>();
    if (row) {
      const status = String(row.status || 'ACTIVE').toUpperCase();
      const exp = row.expires_at_ms !== null && row.expires_at_ms !== undefined ? Number(row.expires_at_ms) : null;
      const active = status === 'ACTIVE' && (exp === null || exp > Date.now());
      const rawTier = String(row.tier || 'FREE').toUpperCase();
      if (active && rawTier === 'PRO') return { tier: 'PRO', plan: 'Pro' };
      if (active && rawTier === 'LITE') return { tier: 'LITE', plan: 'Lite' };
    }
  } catch {
    // Non-fatal fallback to FREE if table not yet initialized
  }
  return { tier: 'FREE', plan: 'Free' };
}

function jsonResponse(
  body: unknown,
  status: number,
  corsHeaders: Record<string, string>,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_RESPONSE_HEADERS,
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

function getUserAlertEngineStub(env: WorkerEnv, userId: string) {
  const ns = env.USER_ALERT_ENGINE;
  if (!ns || !userId) return null;
  if (typeof ns.getByName === 'function') {
    return ns.getByName(`user-alerts:${userId}`);
  }
  return ns.get(ns.idFromName(`user-alerts:${userId}`));
}

async function armUserAlertEngineIfBound(
  env: WorkerEnv,
  userId: string,
  cadenceSec?: number,
): Promise<Record<string, unknown> | null> {
  const stub = getUserAlertEngineStub(env, userId);
  if (!stub) return null;
  try {
    let resolvedCadence = cadenceSec;
    if (resolvedCadence === undefined) {
      const cfg = await getUserCloudAlertChannels(env, userId);
      if (!cfg.enabled) return null; // Respect user's paused 24/7 Cloud Alerts toggle
      resolvedCadence = cfg.cadenceSec;
    }
    if (typeof stub.arm === 'function') {
      return await stub.arm(userId, resolvedCadence);
    }
    const r = await stub.fetch('https://alert-do.internal/arm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, cadenceSec: resolvedCadence }),
    });
    return (await r.json().catch(() => null)) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

async function disarmUserAlertEngineIfBound(env: WorkerEnv, userId: string): Promise<void> {
  const stub = getUserAlertEngineStub(env, userId);
  if (!stub) return;
  try {
    if (typeof stub.disarm === 'function') {
      await stub.disarm();
    } else {
      await stub.fetch('https://alert-do.internal/disarm', { method: 'POST' });
    }
  } catch {
    // Non-fatal
  }
}

function isCentralHubAdmin(env: WorkerEnv, claims: { email?: string }): boolean {
  const configured = String(env.ADMIN_USER_EMAILS || '').trim();
  // Fail closed when ADMIN_USER_EMAILS is unset/empty so arbitrary users cannot hijack global admin routes
  if (!configured) return false;
  const allowSet = new Set(
    configured
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
  if (allowSet.size === 0) return false;
  return allowSet.has(String(claims.email || '').trim().toLowerCase());
}

const LOGIN_TIMING_DUMMY_HASH =
  'pbkdf2_sha256$100000$00112233445566778899aabbccddeeff$00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const contentLen = Number(request.headers.get('Content-Length') || '0');
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    return null;
  }
  if (!request.body) {
    const t = await request.text();
    return new TextEncoder().encode(t).byteLength <= maxBytes ? t : null;
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let out = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        out += decoder.decode();
        break;
      }
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          void reader.cancel().catch(() => {});
          return null;
        }
        out += decoder.decode(value, { stream: true });
      }
    }
    return out;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

async function readJsonBody<T>(request: Request, maxBytes = 1_048_576): Promise<T | null> {
  try {
    const text = await readBoundedText(request, maxBytes);
    if (text === null || !text.trim()) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function getJwtSecret(env: WorkerEnv): string {
  const secret = String(env.JWT_SECRET || '').trim();
  if (secret.length < 16) {
    throw new Error('Server JWT_SECRET is not configured.');
  }
  return secret;
}

function getJwtIssuer(env: WorkerEnv): string {
  return (env.JWT_ISSUER || 'insiderview-cloud').trim();
}

async function authenticateRawJwt(rawToken: string, env: WorkerEnv) {
  if (!rawToken) return null;
  const claims = await verifyJwt(rawToken, getJwtSecret(env), getJwtIssuer(env));
  if (!claims) return null;
  // Strict scope separation: 30-day HttpOnly SSO cookie JWTs can NEVER be used directly as Bearer API tokens
  if (claims.use === 'sso_cookie') return null;
  if (await isJwtSessionRevoked(env, claims, rawToken)) {
    return null;
  }
  return claims;
}

async function authenticateRequest(request: Request, env: WorkerEnv) {
  const rawToken = extractBearerToken(request);
  if (!rawToken) return null;
  return authenticateRawJwt(rawToken, env);
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  customFetchFn?: FetchLike,
  ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
): Promise<Response> {
  const fetchFn: FetchLike = customFetchFn ?? ((input, init) => fetch(input, init));
  const waitUntilFn = ctx?.waitUntil ? (p: Promise<unknown>) => ctx.waitUntil?.(p) : undefined;
  const cors = buildCorsHeaders(env, request);
  if (request.method === 'OPTIONS') {
    const reqOrigin = (request.headers.get('Origin') || '').trim();
    const configured = (env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS).trim();
    if (reqOrigin && configured !== '*' && !isOriginAllowed(reqOrigin, configured)) {
      return new Response(null, {
        status: 403,
        headers: { ...SECURITY_RESPONSE_HEADERS, Vary: 'Origin' },
      });
    }
    return new Response(null, { status: 204, headers: { ...SECURITY_RESPONSE_HEADERS, ...cors } });
  }

  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  // 1. Health Check
  if (pathname === '/api/health' && request.method === 'GET') {
    return jsonResponse(
      {
        ok: true,
        service: 'tradingiceberg-cloud-sync',
        timestampMs: Date.now(),
      },
      200,
      cors,
    );
  }

  // 2. Auth: Register
  if (pathname === '/api/auth/register' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:register:${ipHash}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
      blockMs: 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many registration attempts. Please try again later.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }

    const body = await readJsonBody<{ email?: string; password?: string; displayName?: string }>(request);
    const email = normalizeEmail(body?.email || '');
    const password = String(body?.password || '');
    const displayName = String(body?.displayName || email.split('@')[0] || 'Trader').trim().slice(0, 64);

    if (!isValidEmail(email)) {
      return jsonResponse({ ok: false, error: 'Please enter a valid email address.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    if (password.length < 8 || password.length > 128) {
      return jsonResponse({ ok: false, error: 'Password must be between 8 and 128 characters.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }

    const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>();
    if (existing) {
      return jsonResponse({ ok: false, error: 'An account with this email already exists. Please sign in.' }, 409, cors, { 'Cache-Control': 'no-store' });
    }

    const userId = generateUserId();
    const passwordHash = await hashPassword(password);
    const nowMs = Date.now();
    try {
      await env.DB.prepare(
        'INSERT INTO users (id, email, password_hash, display_name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(userId, email, passwordHash, displayName, nowMs, nowMs)
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/UNIQUE constraint failed/i.test(msg)) {
        return jsonResponse({ ok: false, error: 'An account with this email already exists. Please sign in.' }, 409, cors, { 'Cache-Control': 'no-store' });
      }
      throw err;
    }

    const deviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const issued = await issueSessionTokens(
      env,
      { id: userId, email, displayName },
      getJwtSecret(env),
      getJwtIssuer(env),
      { deviceId, nowMs },
    );
    // Seed initial baseline known device so any subsequent login from an unrecognized device triggers alert!
    await recordLoginDeviceAndAlertIfNew(env, {
      userId,
      email,
      displayName,
      request,
      deviceId,
      loginMethod: 'register',
      fetchFn,
      nowMs,
      seedOnly: true,
      waitUntil: waitUntilFn,
    });
    const ssoCookieHeaders = await buildSignedSsoCookieHeaders(
      url,
      env,
      { id: userId, email, displayName },
      issued.tokenVersion,
    );
    return jsonResponse(
      {
        ok: true,
        token: issued.token,
        refreshToken: issued.refreshToken,
        expiresInSec: issued.expiresInSec,
        user: { id: userId, email, displayName },
      },
      201,
      cors,
      { 'Cache-Control': 'no-store', ...ssoCookieHeaders },
    );
  }

  // 3. Auth: Login
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    const body = await readJsonBody<{ email?: string; password?: string }>(request);
    const email = normalizeEmail(body?.email || '');
    const password = String(body?.password || '');
    if (!email || !password) {
      return jsonResponse({ ok: false, error: 'Email and password are required.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }

    const ipHash = await getHashedClientIp(request);
    const loginBucket = `auth:login:${ipHash}:${email}`;
    const [rlPair, rlIp, rlEmail] = await Promise.all([
      checkSlidingWindowRateLimit(env, {
        bucketKey: loginBucket,
        maxAttempts: 8,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
        failClosed: true,
      }),
      checkSlidingWindowRateLimit(env, {
        bucketKey: `auth:login:ip:${ipHash}`,
        maxAttempts: 30,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
        failClosed: true,
      }),
      checkSlidingWindowRateLimit(env, {
        bucketKey: `auth:login:email:${email}`,
        maxAttempts: 25,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
        failClosed: true,
      }),
    ]);
    const blockedRl = !rlPair.allowed ? rlPair : !rlIp.allowed ? rlIp : !rlEmail.allowed ? rlEmail : null;
    if (blockedRl) {
      return jsonResponse(
        {
          ok: false,
          error: blockedRl.unavailable
            ? 'Authentication temporarily unavailable. Please retry in a moment.'
            : `Too many failed login attempts. Try again in ${Math.ceil(blockedRl.retryAfterSec / 60)} min.`,
        },
        blockedRl.unavailable ? 503 : 429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(blockedRl.retryAfterSec) },
      );
    }

    const user = await env.DB.prepare(
      'SELECT id, email, password_hash, display_name FROM users WHERE email = ?',
    )
      .bind(email)
      .first<{ id: string; email: string; password_hash: string; display_name: string }>();

    const isPbkdf2 = Boolean(user && typeof user.password_hash === 'string' && user.password_hash.startsWith('pbkdf2_sha256$'));
    const passwordOk = await verifyPassword(
      password,
      isPbkdf2 ? user!.password_hash : LOGIN_TIMING_DUMMY_HASH,
    );
    if (!user || !isPbkdf2 || !passwordOk) {
      return jsonResponse({ ok: false, error: 'Invalid email or password.' }, 401, cors, { 'Cache-Control': 'no-store' });
    }

    await resetSlidingWindowRateLimit(env, loginBucket);
    const deviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const issued = await issueSessionTokens(
      env,
      { id: user.id, email: user.email, displayName: user.display_name },
      getJwtSecret(env),
      getJwtIssuer(env),
      { deviceId },
    );
    await recordLoginDeviceAndAlertIfNew(env, {
      userId: user.id,
      email: user.email,
      displayName: user.display_name,
      request,
      deviceId,
      loginMethod: 'password',
      fetchFn,
      waitUntil: waitUntilFn,
    });
    const ssoCookieHeaders = await buildSignedSsoCookieHeaders(
      url,
      env,
      { id: user.id, email: user.email, displayName: user.display_name },
      issued.tokenVersion,
    );
    return jsonResponse(
      {
        ok: true,
        token: issued.token,
        refreshToken: issued.refreshToken,
        expiresInSec: issued.expiresInSec,
        user: { id: user.id, email: user.email, displayName: user.display_name },
      },
      200,
      cors,
      { 'Cache-Control': 'no-store', ...ssoCookieHeaders },
    );
  }

  // 3b. Auth: Rotate Refresh Token -> fresh 1h Access JWT + new Refresh Token
  if (pathname === '/api/auth/refresh' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:refresh:${ipHash}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many token refresh requests. Please try again later.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const body = await readJsonBody<{ refreshToken?: string }>(request);
    const rawRefresh = String(body?.refreshToken || '').trim();
    if (!rawRefresh) {
      return jsonResponse({ ok: false, error: 'refreshToken is required.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const deviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const rotated = await rotateRefreshToken(env, rawRefresh, getJwtSecret(env), getJwtIssuer(env), { deviceId });
    return jsonResponse(
      rotated.ok
        ? {
            ok: true,
            token: rotated.token,
            refreshToken: rotated.refreshToken,
            expiresInSec: rotated.expiresInSec,
            user: rotated.user,
          }
        : { ok: false, code: rotated.code, error: rotated.error || 'Refresh failed.' },
      rotated.status,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // 3c. Auth: Single-Device Logout (revokes current Access JWT jti/hash + refreshToken + device push token; also supports expired-JWT refresh revocation)
  if (pathname === '/api/auth/logout' && request.method === 'POST') {
    const body = await readJsonBody<{ refreshToken?: string }>(request);
    const rawRefresh = String(body?.refreshToken || '').trim();
    const rawToken = extractBearerToken(request);
    const reqDeviceId = (request.headers.get('X-Device-Id') || '').trim();
    const cleanupDeviceSessionArtifacts = async (uid: string | null, explicitDeviceId?: string | null) => {
      const targetDevice = sanitizeLicenseDeviceId(explicitDeviceId ?? reqDeviceId);
      if (!uid || !targetDevice) return;
      try {
        await env.DB.prepare('DELETE FROM push_device_tokens WHERE user_id = ? AND device_id = ?')
          .bind(uid, targetDevice)
          .run();
      } catch {
        // Best-effort push token cleanup on sign-out
      }
      try {
        await env.DB.prepare(
          'UPDATE license_device_leases SET revoked_at_ms = ? WHERE user_id = ? AND device_id = ? AND revoked_at_ms IS NULL',
        )
          .bind(Date.now(), uid, targetDevice)
          .run();
      } catch {
        // Best-effort license seat release on sign-out
      }
    };
    const rawSsoCookie = parseCookieValue(request, SSO_COOKIE_NAME);
    const cookieOriginTrusted = isTrustedOriginForCookieAuth(request, env, false);
    const clearCookieVal = cookieOriginTrusted ? buildSsoSetCookieHeader(url, null, true) : null;
    const clearCookieHeaders: Record<string, string> = clearCookieVal ? { 'Set-Cookie': clearCookieVal } : {};
    const revokeSsoCookieBestEffort = async () => {
      if (!rawSsoCookie || !cookieOriginTrusted) return null;
      try {
        const ssoClaims = await verifyJwt(rawSsoCookie, getJwtSecret(env), getJwtIssuer(env));
        if (ssoClaims && ssoClaims.use === 'sso_cookie') {
          await revokeSingleSession(env, ssoClaims, null, rawSsoCookie);
          return ssoClaims;
        }
      } catch {
        // Non-fatal cookie cleanup
      }
      return null;
    };
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      // Allow revoking a valid 30-day refreshToken by proof-of-possession even if 1h Access JWT expired!
      if (rawRefresh.startsWith('ivrt_') && rawRefresh.length >= 24) {
        const ipHash = await getHashedClientIp(request);
        const rl = await checkSlidingWindowRateLimit(env, {
          bucketKey: `auth:logout:${ipHash}`,
          maxAttempts: 30,
          windowMs: 15 * 60 * 1000,
          blockMs: 15 * 60 * 1000,
        });
        if (!rl.allowed) {
          return jsonResponse({ ok: false, error: 'Too many logout requests.' }, 429, cors, {
            'Retry-After': String(rl.retryAfterSec),
          });
        }
        try {
          const res = await revokeRefreshTokenByPossession(env, rawRefresh);
          if (res.revoked && res.userId) {
            // Only release the device bound to the proven refresh token (never trust arbitrary X-Device-Id)
            await cleanupDeviceSessionArtifacts(res.userId, res.deviceId);
          }
          await revokeSsoCookieBestEffort();
          return jsonResponse({ ok: true, revoked: 'refresh_token' }, 200, cors, {
            'Cache-Control': 'no-store',
            ...clearCookieHeaders,
          });
        } catch {
          return jsonResponse({ ok: false, error: 'Unable to revoke session right now.' }, 503, cors, { 'Cache-Control': 'no-store' });
        }
      }
      if (rawSsoCookie) {
        // Cookie-only logout MUST present a trusted first-party Origin & non-cross-site Sec-Fetch-Site (prevents Logout CSRF!)
        if (!isTrustedOriginForCookieAuth(request, env, true)) {
          return jsonResponse({ ok: false, error: 'Forbidden' }, 403, cors, { 'Cache-Control': 'no-store' });
        }
        const ipHash = await getHashedClientIp(request);
        const rl = await checkSlidingWindowRateLimit(env, {
          bucketKey: `auth:logout:${ipHash}`,
          maxAttempts: 30,
          windowMs: 15 * 60 * 1000,
          blockMs: 15 * 60 * 1000,
        });
        if (!rl.allowed) {
          return jsonResponse({ ok: false, error: 'Too many logout requests.' }, 429, cors, {
            'Retry-After': String(rl.retryAfterSec),
            'Cache-Control': 'no-store',
          });
        }
        const ssoClaims = await revokeSsoCookieBestEffort();
        if (ssoClaims) {
          return jsonResponse({ ok: true, revoked: 'sso_cookie' }, 200, cors, {
            'Cache-Control': 'no-store',
            ...clearCookieHeaders,
          });
        }
      }
      // NEVER emit Set-Cookie: Max-Age=0 on unauthenticated 401 responses (blocks cross-site form Logout CSRF!)
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, {
        'Cache-Control': 'no-store',
      });
    }
    try {
      await revokeSingleSession(env, claims, rawRefresh || null, rawToken);
      await revokeSsoCookieBestEffort();
      await cleanupDeviceSessionArtifacts(claims.sub, reqDeviceId);
      return jsonResponse({ ok: true, revoked: 'current_session' }, 200, cors, {
        'Cache-Control': 'no-store',
        ...clearCookieHeaders,
      });
    } catch {
      return jsonResponse({ ok: false, error: 'Unable to revoke session right now.' }, 503, cors, { 'Cache-Control': 'no-store' });
    }
  }

  // 3d. Auth: Sign Out All Devices (bumps user token_version & revokes all refresh tokens immediately)
  if (pathname === '/api/auth/logout-all' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    try {
      const nextVersion = await revokeAllUserSessions(env, claims.sub);
      // M4: Revoke all active device seats cleanly on logout-all so seats don't stay locked for 14 days
      try {
        await env.DB.prepare(
          `UPDATE license_device_leases SET revoked_at_ms = ? WHERE user_id = ? AND revoked_at_ms IS NULL`,
        )
          .bind(Date.now(), claims.sub)
          .run();
      } catch {
        // Non-fatal if license_device_leases table not yet migrated
      }
      const ipHash = await getHashedClientIp(request);
      await appendSecurityAuditEvent(env, {
        userId: claims.sub,
        eventType: 'AUTH_LOGOUT_ALL',
        severity: 'warn',
        summary: 'Revoked active sessions on all devices',
        metadata: { tokenVersion: nextVersion },
        ipHash,
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
      const clearCookieVal = buildSsoSetCookieHeader(url, null, true);
      const clearCookieHeaders: Record<string, string> = clearCookieVal ? { 'Set-Cookie': clearCookieVal } : {};
      return jsonResponse({ ok: true, revoked: 'all_sessions', tokenVersion: nextVersion }, 200, cors, {
        'Cache-Control': 'no-store',
        ...clearCookieHeaders,
      });
    } catch {
      return jsonResponse({ ok: false, error: 'Unable to revoke all sessions right now.' }, 503, cors, { 'Cache-Control': 'no-store' });
    }
  }

  // 4. Auth: Current User
  if (pathname === '/api/auth/me' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    return jsonResponse(
      {
        ok: true,
        user: { id: claims.sub, email: claims.email, displayName: claims.name },
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // 4b. Auth Providers Discovery (Google OAuth + 6-Digit Email OTP status)
  if (pathname === '/api/auth/providers' && request.method === 'GET') {
    return jsonResponse(
      { ok: true, ...getAuthProvidersInfo(env, url.origin) },
      200,
      cors,
      { 'Cache-Control': 'public, max-age=60' },
    );
  }

  // 4c. Auth: 6-Digit Email OTP Request & Verify
  if (pathname === '/api/auth/otp/request' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:otp:req:${ipHash}`,
      maxAttempts: 15,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many verification code requests from this network.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{ email?: string; purpose?: string }>(request);
    const out = await handleEmailOtpRequest(env, body, fetchFn);
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/auth/otp/verify' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:otp:verify:${ipHash}`,
      maxAttempts: 15,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many OTP verification attempts. Please wait and try again.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ email?: string; code?: string; displayName?: string }>(request);
    const reqDeviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const out = await handleEmailOtpVerify(env, body, getJwtSecret(env), getJwtIssuer(env), Date.now(), reqDeviceId);
    let otpSsoHeaders: Record<string, string> = {};
    if (out.status === 200 && out.payload?.ok && out.payload?.user) {
      const u = out.payload.user as { id?: string; email?: string; displayName?: string };
      if (u.id && u.email) {
        await recordLoginDeviceAndAlertIfNew(env, {
          userId: u.id,
          email: u.email,
          displayName: u.displayName || 'Trader',
          request,
          deviceId: reqDeviceId,
          loginMethod: 'email_otp',
          fetchFn,
          waitUntil: waitUntilFn,
        });
        otpSsoHeaders = await buildSignedSsoCookieHeaders(url, env, {
          id: u.id,
          email: u.email,
          displayName: u.displayName || 'Trader',
        });
      }
    }
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store', ...otpSsoHeaders });
  }

  if (pathname === '/api/auth/password/reset' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:pwreset:${ipHash}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many password reset attempts. Please try again later.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ email?: string; code?: string; newPassword?: string }>(request);
    const reqDeviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const out = await handlePasswordResetWithOtp(env, body, getJwtSecret(env), getJwtIssuer(env), Date.now(), reqDeviceId);
    let resetSsoHeaders: Record<string, string> = {};
    if (out.status === 200 && out.payload?.ok && out.payload?.user) {
      const u = out.payload.user as { id?: string; email?: string; displayName?: string };
      if (u.id) {
        await appendSecurityAuditEvent(env, {
          userId: u.id,
          eventType: 'AUTH_PASSWORD_RESET',
          severity: 'warn',
          summary: 'Account password reset completed via Email OTP; old sessions revoked',
          ipHash,
          deviceId: reqDeviceId,
        });
        if (u.email) {
          await recordLoginDeviceAndAlertIfNew(env, {
            userId: u.id,
            email: u.email,
            displayName: u.displayName || 'Trader',
            request,
            deviceId: reqDeviceId,
            loginMethod: 'password_reset',
            fetchFn,
            waitUntil: waitUntilFn,
          });
          resetSsoHeaders = await buildSignedSsoCookieHeaders(url, env, {
            id: u.id,
            email: u.email,
            displayName: u.displayName || 'Trader',
          });
        }
      }
    }
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store', ...resetSsoHeaders });
  }

  // 4d. Auth: Direct Google OAuth 2.0 + PKCE (Desktop system browser + Web PWA popup + Mobile APK)
  if (pathname === '/api/auth/google/init' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:google:init:${ipHash}`,
      maxAttempts: 20,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many sign-in attempts. Please wait a moment.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{
      clientType?: string;
      returnOrigin?: string;
      flowMode?: string;
      nextUrl?: string;
    }>(request);
    const reqDeviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const existingBindNonce = parseAllCookieValues(request, SSO_BIND_COOKIE_NAME).find((v) =>
      /^[A-Za-z0-9_-]{24,96}$/.test(v),
    ) || null;
    const out = await handleGoogleOAuthInit(
      env,
      url.origin,
      body,
      Date.now(),
      getJwtSecret(env),
      reqDeviceId,
      existingBindNonce,
    );
    const bindCookieVal =
      out.status === 200 && out.bindNonce
        ? buildOAuthBindSetCookieHeader(url, out.bindNonce, false)
        : null;
    return jsonResponse(out.payload, out.status, cors, {
      'Cache-Control': 'no-store',
      ...(bindCookieVal ? { 'Set-Cookie': bindCookieVal } : {}),
    });
  }

  // First-Party Top-Level Navigation Google Sign-In Entrypoint (prevents strict mobile browsers / Safari ITP /
  // Brave / Samsung Internet from dropping cross-origin CORS fetch Set-Cookie on ti_oauth_bind!)
  if (pathname === '/api/auth/google/start' && request.method === 'GET') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:google:init:${ipHash}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    const rawReturnOrigin = (url.searchParams.get('returnOrigin') || '').trim();
    const rawNextUrl = (url.searchParams.get('nextUrl') || url.searchParams.get('next') || '').trim();
    const errorBase =
      rawReturnOrigin && (rawReturnOrigin === 'https://tradingiceberg.com' || rawReturnOrigin === 'https://www.tradingiceberg.com' || rawReturnOrigin === 'https://app.tradingiceberg.com')
        ? `${rawReturnOrigin}/login`
        : 'https://tradingiceberg.com/login';
    if (!rl.allowed) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${errorBase}?oauthError=${encodeURIComponent('Too many Google sign-in attempts. Please try again shortly.')}`,
          'Cache-Control': 'no-store',
          ...SECURITY_RESPONSE_HEADERS,
        },
      });
    }
    const existingBindNonce = parseAllCookieValues(request, SSO_BIND_COOKIE_NAME).find((v) =>
      /^[A-Za-z0-9_-]{24,96}$/.test(v),
    ) || null;
    const out = await handleGoogleOAuthInit(
      env,
      url.origin,
      {
        clientType: 'web',
        flowMode: 'redirect',
        returnOrigin: rawReturnOrigin || 'https://tradingiceberg.com',
        nextUrl: rawNextUrl || undefined,
      },
      Date.now(),
      getJwtSecret(env),
      null,
      existingBindNonce,
    );
    const authUrl = typeof out.payload?.authUrl === 'string' ? out.payload.authUrl : '';
    if (out.status !== 200 || !authUrl) {
      const errMsg = typeof out.payload?.error === 'string' ? out.payload.error : 'Unable to start Google Sign-In right now.';
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${errorBase}?oauthError=${encodeURIComponent(errMsg)}`,
          'Cache-Control': 'no-store',
          ...SECURITY_RESPONSE_HEADERS,
        },
      });
    }
    const respHeaders = new Headers({
      Location: authUrl,
      'Cache-Control': 'no-store',
      ...SECURITY_RESPONSE_HEADERS,
    });
    const bindCookieVal = out.bindNonce ? buildOAuthBindSetCookieHeader(url, out.bindNonce, false) : null;
    const clearLegacyBind = buildLegacyOAuthBindClearCookieHeader(url);
    if (bindCookieVal) respHeaders.append('Set-Cookie', bindCookieVal);
    if (clearLegacyBind) respHeaders.append('Set-Cookie', clearLegacyBind);
    return new Response(null, { status: 302, headers: respHeaders });
  }

  if (pathname === '/api/auth/google/callback' && request.method === 'GET') {
    return handleGoogleOAuthCallback(
      env,
      url,
      getJwtSecret(env),
      getJwtIssuer(env),
      fetchFn,
      Date.now(),
      async (info) => {
        await recordLoginDeviceAndAlertIfNew(env, {
          userId: info.userId,
          email: info.email,
          displayName: info.displayName,
          request,
          deviceId: info.deviceId,
          loginMethod: 'google_oauth',
          fetchFn,
          waitUntil: waitUntilFn,
        });
      },
    );
  }

  if (pathname === '/api/auth/google/poll' && request.method === 'GET') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:google:poll:${ipHash}`,
      maxAttempts: 180,
      windowMs: 5 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, status: 'error', error: 'Too many OAuth poll requests.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const state = url.searchParams.get('state') || '';
    const out = await handleGoogleOAuthPoll(env, state, Date.now(), getJwtSecret(env));
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 4e. First-Party Cross-Subdomain SSO Handoff (global D1 single-use + browser-binding anti-Login-CSRF + HttpOnly cookie)
  if (pathname === '/api/auth/sso/complete' && request.method === 'GET') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:sso:complete:${ipHash}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: 'https://tradingiceberg.com/login?oauthError=Too+many+sign-in+attempts.+Please+wait+a+moment.',
          'Cache-Control': 'no-store',
          ...SECURITY_RESPONSE_HEADERS,
        },
      });
    }
    // Verify this host can actually stamp the shared SSO cookie BEFORE consuming the one-time handoff code
    const canStampCookie = Boolean(buildSsoSetCookieHeader(url, 'probe', false));
    if (!canStampCookie) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: 'https://tradingiceberg.com/login?oauthError=Invalid+SSO+host.+Please+try+again.',
          'Cache-Control': 'no-store',
          ...SECURITY_RESPONSE_HEADERS,
        },
      });
    }
    const code = (url.searchParams.get('code') || '').trim();
    const handoff = await verifySsoHandoffCode(env, code, getJwtSecret(env), Date.now());
    const clearBindCookie = buildOAuthBindSetCookieHeader(url, null, true);
    const clearLegacyBindCookie = buildLegacyOAuthBindClearCookieHeader(url);
    const makeErrorRedirect = (msg: string) => {
      const h = new Headers({
        Location: `https://tradingiceberg.com/login?oauthError=${encodeURIComponent(msg)}`,
        'Cache-Control': 'no-store',
        ...SECURITY_RESPONSE_HEADERS,
      });
      if (clearBindCookie) h.append('Set-Cookie', clearBindCookie);
      if (clearLegacyBindCookie) h.append('Set-Cookie', clearLegacyBindCookie);
      return new Response(null, { status: 302, headers: h });
    };
    if (!handoff) {
      return makeErrorRedirect('Sign-in link expired or was already used. Please try again.');
    }
    // Anti-Login-CSRF browser binding: require ANY initiating browser HttpOnly ti_oauth_bind cookie to match!
    // Checking all values handles RFC 6265 cookie shadowing cleanly during legacy Path migration.
    if (handoff.bn) {
      const bindCandidates = parseAllCookieValues(request, SSO_BIND_COOKIE_NAME);
      let matchedBind = false;
      for (const candidate of bindCandidates) {
        const h = await sha256Hex(candidate);
        if (h === handoff.bn) {
          matchedBind = true;
          break;
        }
      }
      if (!matchedBind) {
        return makeErrorRedirect(
          'Sign-in browser verification failed. If you opened this link inside WhatsApp or Instagram, open tradingiceberg.com directly in Chrome or Safari and try again.',
        );
      }
    }
    // Verify embedded SSO token is a valid, unrevoked scoped sso_cookie JWT before stamping
    const stClaims = await verifyJwt(handoff.st, getJwtSecret(env), getJwtIssuer(env));
    if (!stClaims || stClaims.use !== 'sso_cookie' || (await isJwtSessionRevoked(env, stClaims, handoff.st))) {
      return makeErrorRedirect('Sign-in session is no longer valid. Please try again.');
    }
    const safeTarget =
      sanitizeAllowedNextUrl(handoff.nu, env) || 'https://tradingiceberg.com/';
    const cookieVal = buildSsoSetCookieHeader(url, handoff.st, false);
    const respHeaders = new Headers({
      Location: safeTarget,
      'Cache-Control': 'no-store',
      ...SECURITY_RESPONSE_HEADERS,
    });
    if (cookieVal) respHeaders.append('Set-Cookie', cookieVal);
    if (clearBindCookie) respHeaders.append('Set-Cookie', clearBindCookie);
    if (clearLegacyBindCookie) respHeaders.append('Set-Cookie', clearLegacyBindCookie);
    return new Response(null, { status: 302, headers: respHeaders });
  }

  // 4f. First-Party Shared SSO Session Hydration (tradingiceberg.com <-> app.tradingiceberg.com, fails closed on deleted user)
  if (pathname === '/api/auth/sso/session' && request.method === 'GET') {
    if (!isTrustedOriginForCookieAuth(request, env, false)) {
      return jsonResponse({ ok: false, error: 'Forbidden origin.' }, 403, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:sso:sess:${ipHash}`,
      maxAttempts: 120,
      windowMs: 5 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many session checks.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const rawCookie = parseCookieValue(request, SSO_COOKIE_NAME);
    if (!rawCookie) {
      return jsonResponse({ ok: true, authenticated: false }, 200, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const clearCookieVal = buildSsoSetCookieHeader(url, null, true);
    const clearHeaders: Record<string, string> = clearCookieVal ? { 'Set-Cookie': clearCookieVal } : {};
    const claims = await verifyJwt(rawCookie, getJwtSecret(env), getJwtIssuer(env));
    if (!claims || claims.use !== 'sso_cookie' || (await isJwtSessionRevoked(env, claims, rawCookie))) {
      return jsonResponse({ ok: true, authenticated: false }, 200, cors, {
        'Cache-Control': 'no-store',
        ...clearHeaders,
      });
    }
    let userRow: { id: string; email: string; display_name: string } | null = null;
    try {
      userRow = await env.DB.prepare('SELECT id, email, display_name FROM users WHERE id = ? LIMIT 1')
        .bind(claims.sub)
        .first<{ id: string; email: string; display_name: string }>();
    } catch {
      // Transient DB error: fail closed without minting JWT and without erasing the user's cookie
      return jsonResponse({ ok: false, error: 'Session verification temporarily unavailable.' }, 503, cors, {
        'Cache-Control': 'no-store',
      });
    }
    if (!userRow) {
      // User account was permanently deleted -> immediately fail closed and purge SSO cookie
      return jsonResponse({ ok: true, authenticated: false }, 200, cors, {
        'Cache-Control': 'no-store',
        ...clearHeaders,
      });
    }
    const displayName = userRow.display_name || userRow.email.split('@')[0] || 'Trader';
    const tokenVersion =
      typeof claims.tv === 'number' && Number.isFinite(claims.tv) ? Math.floor(claims.tv) : 1;
    const freshToken = await signJwt(
      {
        sub: userRow.id,
        email: userRow.email,
        name: displayName,
        iss: getJwtIssuer(env),
        tv: tokenVersion,
        use: 'access',
      },
      getJwtSecret(env),
      ACCESS_TOKEN_TTL_SEC,
    );
    const planSummary = await resolveUserEffectivePlanSummary(env, userRow.id, userRow.email);
    return jsonResponse(
      {
        ok: true,
        authenticated: true,
        token: freshToken,
        expiresInSec: ACCESS_TOKEN_TTL_SEC,
        user: {
          id: userRow.id,
          email: userRow.email,
          displayName,
        },
        tier: planSummary.tier,
        plan: planSummary.plan,
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // 5. Cloud Sync: Pull (Full or Delta by sinceMs, bounded pagination + rate-limited)
  if (pathname === '/api/sync/pull' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const pullRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `sync:pull:${claims.sub}`,
      maxAttempts: 120,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!pullRl.allowed) {
      return jsonResponse({ ok: false, error: 'Sync pull rate limit exceeded.' }, 429, cors, {
        'Retry-After': String(pullRl.retryAfterSec),
      });
    }
    const sinceMs = Math.max(0, Number(url.searchParams.get('sinceMs') || '0') || 0);
    const typeFilter = url.searchParams.get('entityType') as SyncEntityType | null;
    const rawLimit = Number(url.searchParams.get('limit') || '2000');
    const pageLimit = Math.min(2000, Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 2000));

    const query =
      typeFilter && VALID_ENTITY_TYPES.has(typeFilter)
        ? env.DB.prepare(
            'SELECT entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id FROM sync_entities WHERE user_id = ? AND entity_type = ? AND updated_at_ms >= ? ORDER BY updated_at_ms ASC LIMIT ?',
          ).bind(claims.sub, typeFilter, sinceMs, pageLimit)
        : env.DB.prepare(
            'SELECT entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id FROM sync_entities WHERE user_id = ? AND updated_at_ms >= ? ORDER BY updated_at_ms ASC LIMIT ?',
          ).bind(claims.sub, sinceMs, pageLimit);

    const rows = await query.all<{
      entity_type: SyncEntityType;
      entity_key: string;
      payload_json: string;
      deleted: number;
      updated_at_ms: number;
      device_id: string;
    }>();

    const entities: SyncEntityRecord[] = (rows.results || []).map((r) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(r.payload_json) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      return {
        entityType: r.entity_type,
        entityKey: r.entity_key,
        payload,
        deleted: Boolean(r.deleted),
        updatedAtMs: Number(r.updated_at_ms),
        deviceId: r.device_id || undefined,
      };
    });

    return jsonResponse(
      {
        ok: true,
        serverTimeMs: Date.now(),
        sinceMs,
        entities,
      },
      200,
      cors,
    );
  }

  // 6. Cloud Sync: Push (Per-Entity Last-Write-Wins Upsert, bounded & rate-limited)
  if (pathname === '/api/sync/push' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const pushRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `sync:push:${claims.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!pushRl.allowed) {
      return jsonResponse({ ok: false, error: 'Sync push rate limit exceeded.' }, 429, cors, {
        'Retry-After': String(pushRl.retryAfterSec),
      });
    }
    const body = await readJsonBody<SyncPushPayload>(request, 4 * 1024 * 1024);
    if (!body || !Array.isArray(body.entities)) {
      return jsonResponse({ ok: false, error: 'Expected { entities: [...] } payload.' }, 400, cors);
    }
    if (body.entities.length > 500) {
      return jsonResponse({ ok: false, error: 'Max 500 entities per push batch.' }, 413, cors);
    }

    const deviceId = String(body.deviceId || request.headers.get('X-Device-Id') || '').slice(0, 64);
    const nowMs = Date.now();
    const statements = [];
    let pushedAlertEntity = false;
    const incomingActiveAlertKeys = new Set<string>();
    const incomingNonActiveAlertKeys = new Set<string>();

    for (const item of body.entities) {
      if (!item || !VALID_ENTITY_TYPES.has(item.entityType)) continue;
      const entityKey = String(item.entityKey || '').trim().slice(0, 160);
      if (!entityKey) continue;
      if (item.entityType === 'alert') {
        pushedAlertEntity = true;
        const statusUpper = String(
          (item.payload && typeof item.payload === 'object' ? (item.payload as Record<string, unknown>).status : undefined) ??
            'ACTIVE',
        ).toUpperCase();
        if (!item.deleted && statusUpper === 'ACTIVE') {
          incomingActiveAlertKeys.add(entityKey);
        } else {
          incomingNonActiveAlertKeys.add(entityKey);
        }
      }
    }

    // C5: Enforce per-tier server-side maxActiveAlerts (Free 3, Lite 20, Pro 50) when adding NEW active alerts!
    if (incomingActiveAlertKeys.size > 0) {
      const ent = await getEffectiveUserEntitlement(env, {
        userId: claims.sub,
        isAdmin: isCentralHubAdmin(env, claims),
      });
      const maxAlerts = ent.limits.maxActiveAlerts;
      try {
        const existingRows = await env.DB.prepare(
          `SELECT entity_key FROM sync_entities
           WHERE user_id = ? AND entity_type = 'alert' AND deleted = 0
             AND UPPER(COALESCE(json_extract(payload_json, '$.status'), 'ACTIVE')) = 'ACTIVE'`,
        )
          .bind(claims.sub)
          .all<{ entity_key?: string }>();
        const existingActive = new Set(
          (existingRows?.results || []).map((r) => String(r.entity_key || '').trim()).filter(Boolean),
        );
        const resultingActive = new Set(existingActive);
        for (const k of incomingNonActiveAlertKeys) resultingActive.delete(k);
        let addedNewCount = 0;
        for (const k of incomingActiveAlertKeys) {
          if (!existingActive.has(k)) addedNewCount += 1;
          resultingActive.add(k);
        }
        // Only block if adding NEW active alerts pushes total over tier cap (always allow updating existing alerts!)
        if (addedNewCount > 0 && resultingActive.size > maxAlerts) {
          return jsonResponse(
            {
              ok: false,
              code: 'ALERT_LIMIT_REACHED',
              maxActiveAlerts: maxAlerts,
              currentCount: existingActive.size,
              requiredTier: maxAlerts < 20 ? 'LITE' : 'PRO',
              error: `Active alert limit reached (${maxAlerts} alerts on ${ent.effectiveTier} plan). Upgrade for more price alerts.`,
            },
            403,
            cors,
            { 'Cache-Control': 'no-store' },
          );
        }
      } catch {
        // Ignore if sync_entities lacks json_extract in minimal mocks
      }
    }

    for (const item of body.entities) {
      if (!item || !VALID_ENTITY_TYPES.has(item.entityType)) continue;
      const entityKey = String(item.entityKey || '').trim().slice(0, 160);
      if (!entityKey) continue;
      const payloadJson = JSON.stringify(item.payload && typeof item.payload === 'object' ? item.payload : {});
      if (payloadJson.length > 100_000) continue; // Bound individual entity size
      const updatedAtMs =
        typeof item.updatedAtMs === 'number' && Number.isFinite(item.updatedAtMs) && item.updatedAtMs > 0
          ? Math.min(nowMs + 60_000, Math.floor(item.updatedAtMs))
          : nowMs;
      const deletedFlag = item.deleted ? 1 : 0;

      statements.push(
        env.DB.prepare(
          `INSERT INTO sync_entities (user_id, entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, entity_type, entity_key) DO UPDATE SET
             payload_json = excluded.payload_json,
             deleted = excluded.deleted,
             updated_at_ms = excluded.updated_at_ms,
             device_id = excluded.device_id
           WHERE excluded.updated_at_ms > sync_entities.updated_at_ms
              OR (excluded.updated_at_ms = sync_entities.updated_at_ms AND excluded.deleted > sync_entities.deleted)`,
        ).bind(claims.sub, item.entityType, entityKey, payloadJson, deletedFlag, updatedAtMs, deviceId),
      );
    }

    if (statements.length > 0) {
      try {
        await env.DB.batch(statements);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        if (msg.includes('7500') || msg.toLowerCase().includes('daily row write limit')) {
          return jsonResponse(
            {
              ok: true,
              accepted: 0,
              deferred: true,
              serverTimeMs: Date.now(),
            },
            202,
            cors,
          );
        }
        throw err;
      }
    }

    if (pushedAlertEntity && env.USER_ALERT_ENGINE) {
      const ent = await getEffectiveUserEntitlement(env, {
        userId: claims.sub,
        isAdmin: isCentralHubAdmin(env, claims),
      });
      if (ent.features.cloudAlerts) {
        const armTask = armUserAlertEngineIfBound(env, claims.sub);
        if (waitUntilFn) waitUntilFn(armTask);
        else await armTask;
      }
    }

    return jsonResponse(
      {
        ok: true,
        accepted: statements.length,
        serverTimeMs: Date.now(),
      },
      200,
      cors,
    );
  }

  // 7. Strict BYO-Broker Market Data Routes (Zero Public/Central Redistribution)
  const byoRetired = (detail: string, status = 410, extra: Record<string, unknown> = {}) =>
    jsonResponse(
      { ok: false, code: 'BYO_BROKER_REQUIRED', error: detail, message: detail, ...extra },
      status,
      cors,
      { 'Cache-Control': 'private, no-store, max-age=0' },
    );

  if (pathname === '/api/market/symbols' && request.method === 'GET') {
    return byoRetired('Public market catalog has been retired. Connect your own broker to browse symbols.', 410, {
      instruments: [],
    });
  }

  if (pathname === '/api/market/instruments' && request.method === 'GET') {
    return byoRetired('Public instrument scraper has been retired. Connect your own broker to load instruments.', 410, {
      instruments: [],
    });
  }

  if (pathname === '/api/market/candles' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse(
        { ok: false, code: 'BYO_BROKER_REQUIRED', error: 'Sign in and connect your own broker to load candles.', candles: [], count: 0 },
        401,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }
    const candleRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `market:candles:${claims.sub}`,
      maxAttempts: 120,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!candleRl.allowed) {
      return jsonResponse(
        { ok: false, code: 'RATE_LIMITED', error: 'Candle rate limit exceeded. Please pause briefly.', candles: [], count: 0 },
        429,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0', 'Retry-After': String(candleRl.retryAfterSec) },
      );
    }

    const provider = url.searchParams.get('provider') || '';
    const symbol = (url.searchParams.get('symbol') || '').trim();
    const timeframe = url.searchParams.get('timeframe') || '1h';
    const limit = Number(url.searchParams.get('limit') || '300');
    const endTimeMsParam = Number(url.searchParams.get('endTimeMs') || '0');
    const endTimeMs =
      Number.isFinite(endTimeMsParam) && endTimeMsParam > 0 ? Math.floor(endTimeMsParam) : undefined;
    const alignMode: 'default' | 'mobile' =
      (url.searchParams.get('align') || '').trim().toLowerCase() === 'mobile' ? 'mobile' : 'default';
    const upperProv = provider.trim().toUpperCase();

    if (!symbol) {
      return jsonResponse({ ok: false, error: 'Missing symbol parameter.', candles: [], count: 0 }, 400, cors, {
        'Cache-Control': 'private, no-store, max-age=0',
      });
    }

    try {
      // Strictly route ONLY to the authenticated user's OWN connected broker (Exness Direct API, MT5 EA or cTrader Open API)
      if (
        upperProv === 'EXNESS_API' ||
        upperProv === 'EXNESS' ||
        upperProv === 'FOREX' ||
        upperProv === 'CTRADER' ||
        upperProv === 'MT5' ||
        upperProv === 'MT5_BRIDGE'
      ) {
        if (upperProv !== 'CTRADER') {
          const personalExn = await fetchPersonalExnessDirectCandlesIfEnabled(
            env,
            claims.sub,
            { symbol, timeframe, limit, ...(endTimeMs ? { endTimeMs } : {}) },
            fetchFn,
          );
          if (personalExn && personalExn.candles.length > 0) {
            return jsonResponse(
              {
                ok: true,
                provider: 'EXNESS_API',
                symbol: personalExn.symbol.toUpperCase(),
                timeframe,
                align: alignMode,
                window: endTimeMs ? 'history' : 'personal_exness_api',
                endTimeMs: endTimeMs ?? null,
                source: personalExn.source,
                digits: personalExn.digits,
                count: personalExn.candles.length,
                candles: personalExn.candles,
              },
              200,
              cors,
              {
                'Cache-Control': 'private, no-store, max-age=0',
                'X-OHLC-Cache': 'PERSONAL_EXNESS_API',
              },
            );
          }
          const personalMt5 = await fetchPersonalMt5CandlesIfEnabled(env, claims.sub, {
            symbol,
            timeframe,
            limit,
            ...(endTimeMs ? { endTimeMs } : {}),
          });
          if (personalMt5 && personalMt5.candles.length > 0) {
            return jsonResponse(
              {
                ok: true,
                provider: 'MT5',
                symbol: personalMt5.symbol.toUpperCase(),
                timeframe,
                align: alignMode,
                window: endTimeMs ? 'history' : 'personal_mt5',
                endTimeMs: endTimeMs ?? null,
                source: personalMt5.source,
                digits: personalMt5.digits,
                count: personalMt5.candles.length,
                candles: personalMt5.candles,
              },
              200,
              cors,
              {
                'Cache-Control': 'private, no-store, max-age=0',
                'X-OHLC-Cache': 'PERSONAL_MT5',
              },
            );
          }
        }
        const personalCt = await fetchPersonalCTraderCandlesIfEnabled(
          env,
          claims.sub,
          { symbol, timeframe, limit, endTimeMs },
          fetchFn,
        );
        if (personalCt && personalCt.candles.length > 0) {
          return jsonResponse(
            {
              ok: true,
              provider: 'CTRADER',
              symbol: personalCt.symbol.toUpperCase(),
              timeframe,
              align: alignMode,
              window: endTimeMs ? 'history' : 'personal_ctrader',
              endTimeMs: endTimeMs ?? null,
              source: personalCt.source,
              digits: personalCt.digits,
              count: personalCt.candles.length,
              candles: personalCt.candles,
            },
            200,
            cors,
            {
              'Cache-Control': 'private, no-store, max-age=0',
              'X-OHLC-Cache': 'PERSONAL_CTRADER',
            },
          );
        }
      }

      if (
        upperProv === 'FYERS' ||
        upperProv === 'NSE' ||
        upperProv === 'BSE' ||
        upperProv === 'MCX'
      ) {
        const personalIndian = await fetchPersonalBrokerNseCandlesDetailed(
          env,
          claims.sub,
          { symbol, timeframe, limit, endTimeMs },
          fetchFn,
        );
        if (personalIndian.ok) {
          return jsonResponse(
            {
              ok: true,
              provider: 'FYERS',
              symbol: personalIndian.symbol,
              timeframe,
              align: alignMode,
              window: endTimeMs ? 'history' : 'personal_indian',
              endTimeMs: endTimeMs ?? null,
              hasMoreBefore: personalIndian.hasMoreBefore,
              source: personalIndian.source,
              count: personalIndian.candles.length,
              candles: personalIndian.candles,
            },
            200,
            cors,
            {
              'Cache-Control': 'private, no-store, max-age=0',
              'X-OHLC-Cache': 'PERSONAL_INDIAN_BROKER',
            },
          );
        }
        if (!personalIndian.ok && personalIndian.reason !== 'NOT_CONNECTED') {
          const status =
            personalIndian.reason === 'AUTH_EXPIRED'
              ? 401
              : personalIndian.reason === 'DATA_API_REQUIRED'
                ? 402
                : personalIndian.reason === 'RATE_LIMITED'
                  ? 429
                  : personalIndian.reason === 'UNSUPPORTED_SYMBOL' ||
                      personalIndian.reason === 'UNSUPPORTED_BROKER' ||
                      personalIndian.reason === 'UNSUPPORTED_TIMEFRAME'
                    ? 400
                    : 502;
          return jsonResponse(
            {
              ok: false,
              code: personalIndian.reason,
              brokerId: personalIndian.brokerId,
              error: personalIndian.error,
              candles: [],
              count: 0,
            },
            status,
            cors,
            { 'Cache-Control': 'private, no-store, max-age=0' },
          );
        }
      }

      if (
        upperProv === 'BINANCE' ||
        upperProv === 'BINANCE_SPOT' ||
        upperProv === 'BINANCE_FUTURES'
      ) {
        const personalBinance = await fetchPersonalBinanceCandlesDetailed(
          env,
          claims.sub,
          { provider: upperProv, symbol, timeframe, limit, endTimeMs },
          fetchFn,
        );
        if (personalBinance.ok && personalBinance.candles.length > 0) {
          return jsonResponse(
            {
              ok: true,
              provider: personalBinance.provider,
              symbol: personalBinance.symbol,
              timeframe,
              align: alignMode,
              window: endTimeMs ? 'history' : 'personal_binance',
              endTimeMs: endTimeMs ?? null,
              source: personalBinance.source,
              count: personalBinance.candles.length,
              candles: personalBinance.candles,
            },
            200,
            cors,
            {
              'Cache-Control': 'private, no-store, max-age=0',
              'X-OHLC-Cache': 'PERSONAL_BINANCE_BYO',
            },
          );
        }
        if (!personalBinance.ok && personalBinance.reason !== 'NOT_CONNECTED') {
          const status =
            personalBinance.reason === 'GEO_RESTRICTED'
              ? 451
              : personalBinance.reason === 'KEY_REJECTED'
                ? 401
                : personalBinance.reason === 'RATE_LIMITED'
                  ? 429
                  : personalBinance.reason === 'UNSUPPORTED_TIMEFRAME'
                    ? 400
                    : 502;
          const code =
            personalBinance.reason === 'GEO_RESTRICTED'
              ? 'BINANCE_GEO_RESTRICTED'
              : personalBinance.reason === 'KEY_REJECTED'
                ? 'BINANCE_KEY_REJECTED'
                : personalBinance.reason === 'RATE_LIMITED'
                  ? 'BINANCE_RATE_LIMITED'
                  : personalBinance.reason;
          return jsonResponse(
            { ok: false, code, error: personalBinance.error, candles: [], count: 0 },
            status,
            cors,
            {
              'Cache-Control': 'private, no-store, max-age=0',
              ...(personalBinance.retryAfterSec ? { 'Retry-After': String(personalBinance.retryAfterSec) } : {}),
            },
          );
        }
      }

      return byoRetired(
        'No connected personal broker data feed available for this symbol. Connect your own broker in Broker Hub.',
        403,
        { candles: [], count: 0 },
      );
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Personal broker candle fetch failed', candles: [], count: 0 },
        502,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }
  }

  if (pathname === '/api/market/buffer-stats' && request.method === 'GET') {
    return byoRetired('Shared market OHLC buffer has been retired under BYO-Broker mode.');
  }

  if (pathname === '/api/market/buffer/prune' && request.method === 'POST') {
    return byoRetired('Shared market OHLC buffer has been retired under BYO-Broker mode.');
  }

  if (pathname === '/api/market/tickers' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse(
        { ok: false, code: 'BYO_BROKER_REQUIRED', error: 'Sign in and connect your own broker for watchlist quotes.', tickers: {}, count: 0 },
        401,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }
    const scope = (url.searchParams.get('scope') || '').trim().toUpperCase();
    try {
      if (scope === 'NSE') {
        const rawNseSyms = (url.searchParams.get('symbols') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 50);
        const requestedNseItems =
          rawNseSyms.length > 0
            ? rawNseSyms.map((rawId) => {
                const upper = rawId.toUpperCase();
                const parts = upper.split(':');
                const tail = (parts[parts.length - 1] || upper).trim();
                return { id: rawId, symbol: tail };
              })
            : TOP_NSE_WATCHLIST_SYMBOLS;
        const personal = await fetchPersonalBrokerNseBulkQuotes(
          env,
          claims.sub,
          requestedNseItems,
          fetchFn,
        );
        if (personal && Object.keys(personal.tickers).length > 0) {
          return jsonResponse(
            {
              ok: true,
              scope: 'NSE',
              source: personal.source,
              count: Object.keys(personal.tickers).length,
              tickers: personal.tickers,
              updatedAtMs: Date.now(),
            },
            200,
            cors,
            { 'Cache-Control': 'private, no-store, max-age=0' },
          );
        }
      }
      if (scope === 'BINANCE') {
        const rawSyms = (url.searchParams.get('symbols') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const personalBinanceTickers = await fetchPersonalBinanceBulkTickers(
          env,
          claims.sub,
          rawSyms.length > 0 ? rawSyms : TOP_BINANCE_WATCHLIST_SYMBOLS,
          fetchFn,
        );
        if (personalBinanceTickers.ok) {
          return jsonResponse(
            {
              ok: true,
              scope: 'BINANCE',
              source: personalBinanceTickers.source,
              count: Object.keys(personalBinanceTickers.tickers).length,
              tickers: personalBinanceTickers.tickers,
              updatedAtMs: Date.now(),
            },
            200,
            cors,
            { 'Cache-Control': 'private, no-store, max-age=0' },
          );
        }
        if (personalBinanceTickers.reason !== 'NOT_CONNECTED') {
          const status =
            personalBinanceTickers.reason === 'GEO_RESTRICTED'
              ? 451
              : personalBinanceTickers.reason === 'KEY_REJECTED'
                ? 401
                : personalBinanceTickers.reason === 'RATE_LIMITED'
                  ? 429
                  : 502;
          return jsonResponse(
            {
              ok: false,
              code:
                personalBinanceTickers.reason === 'GEO_RESTRICTED'
                  ? 'BINANCE_GEO_RESTRICTED'
                  : personalBinanceTickers.reason,
              error: personalBinanceTickers.error,
              scope,
              tickers: {},
              count: 0,
            },
            status,
            cors,
            {
              'Cache-Control': 'private, no-store, max-age=0',
              ...(personalBinanceTickers.retryAfterSec
                ? { 'Retry-After': String(personalBinanceTickers.retryAfterSec) }
                : {}),
            },
          );
        }
      }
      if (scope === 'EXNESS' || scope === 'FOREX') {
        const rawSyms = (url.searchParams.get('symbols') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const personalExnessTickers = await fetchPersonalExnessBulkTickers(
          env,
          claims.sub,
          rawSyms.length > 0
            ? rawSyms
            : ['XAUUSD', 'XAGUSD', 'USOIL', 'EURUSD', 'GBPUSD', 'USDJPY', 'GBPJPY', 'EURJPY', 'AUDUSD', 'USDCAD', 'BTCUSD', 'ETHUSD'],
          fetchFn,
        );
        if (personalExnessTickers.ok) {
          return jsonResponse(
            {
              ok: true,
              scope: 'EXNESS',
              source: personalExnessTickers.source,
              count: Object.keys(personalExnessTickers.tickers).length,
              tickers: personalExnessTickers.tickers,
              updatedAtMs: Date.now(),
            },
            200,
            cors,
            { 'Cache-Control': 'private, no-store, max-age=0' },
          );
        }
      }
      return byoRetired(
        'Connect your personal broker in Broker Hub to stream live watchlist quotes.',
        403,
        { scope, tickers: {}, count: 0 },
      );
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Personal broker tickers fetch failed', tickers: {}, count: 0 },
        502,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }
  }

  if (pathname === '/api/market/quote' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse(
        { ok: false, code: 'BYO_BROKER_REQUIRED', error: 'Sign in and connect your own broker for live quotes.' },
        401,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }
    const quoteRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `market:quote:${claims.sub}`,
      maxAttempts: 180,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!quoteRl.allowed) {
      return jsonResponse(
        { ok: false, code: 'RATE_LIMITED', error: 'Quote rate limit exceeded. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0', 'Retry-After': String(quoteRl.retryAfterSec) },
      );
    }
    const provider = url.searchParams.get('provider') || '';
    const symbol = (url.searchParams.get('symbol') || '').trim();
    if (!symbol) {
      return jsonResponse({ ok: false, error: 'Missing symbol parameter.' }, 400, cors, {
        'Cache-Control': 'private, no-store, max-age=0',
      });
    }
    try {
      const upperProv = provider.trim().toUpperCase();
      if (upperProv === 'FYERS' || upperProv === 'NSE' || upperProv === 'BSE' || upperProv === 'MCX') {
        const personalQuote = await fetchPersonalBrokerNseQuote(env, claims.sub, symbol, fetchFn);
        if (personalQuote) {
          return jsonResponse(personalQuote, 200, cors, {
            'Cache-Control': 'private, no-store, max-age=0',
          });
        }
      }
      if (
        upperProv === 'EXNESS_API' ||
        upperProv === 'EXNESS' ||
        upperProv === 'FOREX' ||
        upperProv === 'CTRADER' ||
        upperProv === 'MT5' ||
        upperProv === 'MT5_BRIDGE'
      ) {
        if (upperProv !== 'CTRADER') {
          const personalExnQuote = await fetchPersonalExnessDirectQuoteIfEnabled(
            env,
            claims.sub,
            symbol,
            fetchFn,
          );
          if (personalExnQuote) {
            return jsonResponse(personalExnQuote, 200, cors, {
              'Cache-Control': 'private, no-store, max-age=0',
            });
          }
          const personalMt5Quote = await fetchPersonalMt5QuoteIfEnabled(env, claims.sub, symbol);
          if (personalMt5Quote) {
            return jsonResponse(personalMt5Quote, 200, cors, {
              'Cache-Control': 'private, no-store, max-age=0',
            });
          }
        }
        const personalCtQuote = await fetchPersonalCTraderQuoteIfEnabled(env, claims.sub, symbol, fetchFn);
        if (personalCtQuote) {
          return jsonResponse(personalCtQuote, 200, cors, {
            'Cache-Control': 'private, no-store, max-age=0',
          });
        }
      }
      if (
        upperProv === 'BINANCE' ||
        upperProv === 'BINANCE_SPOT' ||
        upperProv === 'BINANCE_FUTURES'
      ) {
        const personalBinanceQuote = await fetchPersonalBinanceQuoteDetailed(
          env,
          claims.sub,
          upperProv,
          symbol,
          fetchFn,
        );
        if (personalBinanceQuote.ok) {
          return jsonResponse(personalBinanceQuote.quote, 200, cors, {
            'Cache-Control': 'private, no-store, max-age=0',
          });
        }
        if (personalBinanceQuote.reason !== 'NOT_CONNECTED') {
          const status =
            personalBinanceQuote.reason === 'GEO_RESTRICTED'
              ? 451
              : personalBinanceQuote.reason === 'KEY_REJECTED'
                ? 401
                : personalBinanceQuote.reason === 'RATE_LIMITED'
                  ? 429
                  : 502;
          return jsonResponse(
            {
              ok: false,
              code:
                personalBinanceQuote.reason === 'GEO_RESTRICTED'
                  ? 'BINANCE_GEO_RESTRICTED'
                  : personalBinanceQuote.reason === 'KEY_REJECTED'
                    ? 'BINANCE_KEY_REJECTED'
                    : personalBinanceQuote.reason,
              error: personalBinanceQuote.error,
            },
            status,
            cors,
            {
              'Cache-Control': 'private, no-store, max-age=0',
              ...(personalBinanceQuote.retryAfterSec
                ? { 'Retry-After': String(personalBinanceQuote.retryAfterSec) }
                : {}),
            },
          );
        }
      }
      return byoRetired('Connect your personal broker in Broker Hub to stream live quotes for this symbol.', 403);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Personal broker quote fetch failed' },
        502,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }
  }

  // 7b. Retired Unauthenticated Multi-Venue Deep Book, Central FYERS Hub & Public SSE Stream
  if (pathname === '/api/market/deep-book' && request.method === 'GET') {
    return byoRetired('Public multi-venue order book aggregator has been retired under BYO-Broker mode.', 410, {
      available: false,
    });
  }

  if (pathname === '/api/market/depth' && request.method === 'GET') {
    return byoRetired('Shared central FYERS L2 depth hub has been retired. Connect your own broker.', 410, {
      available: false,
    });
  }

  if (
    pathname === '/api/fyers/status' ||
    pathname === '/api/fyers/oauth/start' ||
    pathname === '/api/fyers/oauth/callback' ||
    pathname === '/api/fyers/oauth/exchange' ||
    pathname === '/api/fyers/central-config' ||
    pathname === '/api/fyers/refresh'
  ) {
    return byoRetired('Central shared FYERS Hub has been retired. Connect your personal FYERS account via /api/brokers/connect.');
  }

  if (pathname === '/api/market/stream' && request.method === 'GET') {
    return byoRetired('Public cloud SSE quote stream has been retired. Connect your personal broker (MT5, cTrader, Indian Broker, or Crypto API).');
  }

  // 8. Retired Public Option Chain & Unauthenticated Exchange Scrapers
  if (
    pathname === '/api/options/chain' ||
    pathname === '/api/scanner/option-walls' ||
    pathname === '/api/scanner/nse-movers' ||
    pathname === '/api/scanner/sector-rotation' ||
    pathname === '/api/scanner/fii-dii' ||
    pathname === '/api/scanner/fo-buildup' ||
    pathname === '/api/scanner/delivery' ||
    pathname === '/api/scanner/fo-ban' ||
    pathname === '/api/scanner/events' ||
    pathname === '/api/scanner/orderflow' ||
    pathname === '/api/scanner/economic-news'
  ) {
    return byoRetired('Public exchange market & options proxy has been retired. Connect your personal broker in Broker Hub.', 410, {
      status: 'UNAVAILABLE',
    });
  }

  if (pathname === '/api/scanner/cot-report' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, {
        'Cache-Control': 'private, no-store, max-age=0',
      });
    }
    const refresh = url.searchParams.get('refresh') === 'true';
    const data = await fetchEdgeCotReport(fetchFn, { refresh });
    return jsonResponse({ ok: true, ...data }, 200, cors, {
      'Cache-Control': 'private, no-store, max-age=0',
    });
  }

  // 9. Production Crash/Vitals Telemetry & Background Alert Push Token Registry
  if (pathname === '/api/telemetry/report' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `telemetry:${ipHash}`,
      maxAttempts: 12,
      windowMs: 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, accepted: 0, error: 'Telemetry rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    try {
      const rawText = await readBoundedText(request, 8_192);
      if (rawText === null) {
        return jsonResponse({ ok: false, accepted: 0, error: 'Telemetry payload too large.' }, 413, cors);
      }
      const res = await ingestTelemetryBatch(env.DB, rawText);
      return jsonResponse(res.body, res.status, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, accepted: 0, error: err instanceof Error ? err.message : 'Telemetry ingest error' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/telemetry/summary' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    if (!isCentralHubAdmin(env, session)) {
      return jsonResponse({ ok: false, error: 'Forbidden: admin access required.' }, 403, cors);
    }
    const windowHours = Number(url.searchParams.get('hours') || '24');
    try {
      const summary = await getTelemetryHealthSummary(env.DB, windowHours);
      return jsonResponse(summary, 200, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Telemetry summary error' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/push/register' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `push:reg:${session.sub}`,
      maxAttempts: 20,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Push registration rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{
      deviceId?: string;
      platform?: string;
      token?: string;
      appVersion?: string;
    }>(request);
    try {
      const res = await registerPushDeviceToken(env, session.sub, body);
      return jsonResponse(res.body, res.status, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Push token registration error' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/push/register' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `push:reg:${session.sub}`,
      maxAttempts: 20,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Push unregistration rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const deviceId = url.searchParams.get('deviceId') || request.headers.get('X-Device-Id') || '';
    try {
      const res = await unregisterPushDeviceToken(env, session.sub, deviceId);
      return jsonResponse(res.body, res.status, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Push token deletion error' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/push/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const status = await getPushStatusForUser(env, session.sub);
    return jsonResponse(status, 200, cors);
  }

  if (pathname === '/api/push/test' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `push:test:${session.sub}`,
      maxAttempts: 15,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Push notification rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    try {
      const res = await sendTestPushToUser(env, session.sub);
      return jsonResponse(res, res.ok ? 200 : 400, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Push test failed' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/push/send-alert' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `push:alert:${session.sub}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Push alert rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{
      title?: unknown;
      body?: unknown;
      symbol?: unknown;
      instrumentId?: unknown;
      alertId?: unknown;
    }>(request);
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const messageBody = typeof body?.body === 'string' ? body.body.trim() : '';
    if (!title || !messageBody) {
      return jsonResponse({ ok: false, error: 'title and body are required.' }, 400, cors);
    }
    try {
      const res = await sendPushToUserDevices(env, session.sub, {
        title,
        body: messageBody,
        symbol: typeof body?.symbol === 'string' ? body.symbol : undefined,
        instrumentId: typeof body?.instrumentId === 'string' ? body.instrumentId : undefined,
        alertId: typeof body?.alertId === 'string' ? body.alertId : undefined,
        kind: 'price_alert',
      });
      return jsonResponse(res, 200, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Push alert dispatch failed' },
        500,
        cors,
      );
    }
  }

  // 9a-2. 24/7 Cloud Real-Time Alert Engine (Per-User SQLite Durable Object + Push / Telegram / Email / Webhook)
  if (pathname === '/api/alerts/cloud/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const [channels, activeAlerts, pushStatus, recentDeliveries] = await Promise.all([
      getUserCloudAlertChannels(env, session.sub),
      loadActiveCloudAlertsForUser(env, session.sub),
      getPushStatusForUser(env, session.sub),
      listUserCloudAlertHistory(env, session.sub, 15),
    ]);
    let engine: Record<string, unknown> | null = null;
    const stub = getUserAlertEngineStub(env, session.sub);
    if (stub) {
      try {
        if (typeof stub.getStatus === 'function') {
          engine = await stub.getStatus();
        } else {
          const r = await stub.fetch('https://alert-do.internal/status', { method: 'GET' });
          const j = (await r.json().catch(() => null)) as { engine?: Record<string, unknown> } | null;
          engine = j?.engine ?? null;
        }
      } catch {
        engine = null;
      }
    }
    return jsonResponse(
      {
        ok: true,
        channels,
        activeAlertsCount: activeAlerts.length,
        fcmConfigured: isFcmConfigured(env),
        emailProviderConfigured: Boolean((env.RESEND_API_KEY || '').trim()),
        registeredPushDevices: pushStatus.registeredDevices,
        durableObjectAvailable: Boolean(env.USER_ALERT_ENGINE),
        engine,
        recentDeliveries,
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  if (pathname === '/api/alerts/cloud/channels' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const ent = await getEffectiveUserEntitlement(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
    });
    if (!ent.features.cloudAlerts) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'LITE',
          error: '24/7 Cloud Alerts require a Lite or Pro plan.',
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `alerts:cloud:cfg:${session.sub}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many alert channel updates. Please wait briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const body = await readJsonBody<SaveCloudAlertChannelsInput>(request);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const res = await saveUserCloudAlertChannels(env, session.sub, body);
    if (res.body.ok && res.body.channels) {
      if (res.body.channels.enabled) {
        const active = await loadActiveCloudAlertsForUser(env, session.sub);
        if (active.length > 0) {
          await armUserAlertEngineIfBound(env, session.sub, res.body.channels.cadenceSec);
        }
      } else {
        await disarmUserAlertEngineIfBound(env, session.sub);
      }
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/alerts/cloud/test' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const ent = await getEffectiveUserEntitlement(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
    });
    if (!ent.features.cloudAlerts) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'LITE',
          error: '24/7 Cloud Alerts require a Lite or Pro plan.',
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `alerts:cloud:test:${session.sub}`,
      maxAttempts: 15,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Cloud alert test rate limit reached.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{ channel?: string }>(request);
    const rawCh = String(body?.channel || 'all').trim().toLowerCase();
    const channel: 'push' | 'telegram' | 'email' | 'webhook' | 'all' =
      rawCh === 'push' || rawCh === 'telegram' || rawCh === 'email' || rawCh === 'webhook' ? rawCh : 'all';
    const res = await sendTestCloudAlertChannel(env, session.sub, channel, session.email, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/alerts/cloud/run-now' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const ent = await getEffectiveUserEntitlement(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
    });
    if (!ent.features.cloudAlerts) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'LITE',
          error: '24/7 Cloud Alerts require a Lite or Pro plan.',
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `alerts:cloud:run:${session.sub}`,
      maxAttempts: 20,
      windowMs: 5 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many manual alert checks. Please wait briefly.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const stub = getUserAlertEngineStub(env, session.sub);
    if (stub) {
      try {
        const result =
          typeof stub.runNow === 'function'
            ? await stub.runNow(session.sub)
            : await stub
                .fetch('https://alert-do.internal/run-now', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ userId: session.sub }),
                })
                .then((r) => r.json());
        return jsonResponse({ ok: true, mode: 'durable_object', result }, 200, cors, {
          'Cache-Control': 'no-store',
        });
      } catch {
        // Fall back to direct Worker evaluation
      }
    }
    const result = await evaluateUserCloudAlerts(env, session.sub, fetchFn);
    return jsonResponse({ ok: true, mode: 'direct', result }, 200, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/alerts/cloud/history' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const limitParam = Number(url.searchParams.get('limit') || '25');
    const history = await listUserCloudAlertHistory(env, session.sub, Number.isFinite(limitParam) ? limitParam : 25);
    return jsonResponse({ ok: true, deliveries: history }, 200, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/alerts/cloud/ws' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const ent = await getEffectiveUserEntitlement(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
    });
    if (!ent.features.cloudAlerts) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'LITE',
          error: '24/7 Cloud Alert Push requires a Lite or Pro plan.',
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return jsonResponse({ ok: false, error: 'WebSocket Upgrade header required.' }, 426, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const stub = getUserAlertEngineStub(env, session.sub);
    if (!stub) {
      return jsonResponse({ ok: false, error: 'Durable Object WebSocket push unavailable.' }, 503, cors, {
        'Cache-Control': 'no-store',
      });
    }
    return stub.fetch(request);
  }

  // 9b. Google Play / GDPR / DPDP Compliance: Public Legal Pages, Data Export & Permanent Account Deletion
  if (pathname === '/privacy' && request.method === 'GET') {
    return new Response(renderPrivacyPolicyHtml(url.origin), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if (pathname === '/terms' && request.method === 'GET') {
    return new Response(renderTermsAndDisclaimerHtml(), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if ((pathname === '/refund' || pathname === '/refund-policy') && request.method === 'GET') {
    return new Response(renderRefundPolicyHtml(), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if (pathname === '/account-delete' && request.method === 'GET') {
    return new Response(renderWebAccountDeletionHtml(url.origin), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if (pathname === '/api/auth/account/export' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const expRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:export:${session.sub}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
      blockMs: 60 * 60 * 1000,
    });
    if (!expRl.allowed) {
      return jsonResponse({ ok: false, error: 'Account export rate limit exceeded. Please try again later.' }, 429, cors, {
        'Retry-After': String(expRl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const res = await exportUserAccountData(env, session.sub);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/auth/account' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const delRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:delacct:${session.sub}`,
      maxAttempts: 5,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!delRl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many account deletion attempts. Please wait.' }, 429, cors, {
        'Retry-After': String(delRl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ confirmText?: string }>(request);
    if (String(body?.confirmText || '').trim().toUpperCase() !== 'DELETE') {
      return jsonResponse(
        { ok: false, error: 'Please pass confirmText: "DELETE" to permanently erase your account.' },
        400,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await permanentlyDeleteUserAccount(env, session.sub, session.email);
    const clearSso = res.ok ? buildSsoSetCookieHeader(url, null, true) : null;
    return jsonResponse(res, res.ok ? 200 : 500, cors, {
      'Cache-Control': 'no-store',
      ...(clearSso ? { 'Set-Cookie': clearSso } : {}),
    });
  }
  if (pathname === '/api/auth/account/delete-by-credentials' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:delcred:${ipHash}`,
      maxAttempts: 6,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many account deletion attempts. Please wait and try again.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ email?: string; password?: string; confirmText?: string }>(request);
    if (String(body?.confirmText || '').trim().toUpperCase() !== 'DELETE') {
      return jsonResponse({ ok: false, error: 'Type DELETE to confirm permanent account deletion.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const res = await deleteAccountByEmailAndPassword(
      env,
      String(body?.email || ''),
      String(body?.password || ''),
    );
    const clearSso = res.status === 200 ? buildSsoSetCookieHeader(url, null, true) : null;
    return jsonResponse(res.body, res.status, cors, {
      'Cache-Control': 'no-store',
      ...(clearSso ? { 'Set-Cookie': clearSso } : {}),
    });
  }

  // 9c. Public Multi-Broker BYO Direct Connect Vault (Dhan, Upstox, FYERS, Zerodha, Groww, Samco, 5paisa, Sahi, Angel One, Motilal Oswal)
  if (pathname === '/api/brokers/catalog' && request.method === 'GET') {
    return jsonResponse(
      { ok: true, brokers: INDIAN_BROKER_CATALOG },
      200,
      cors,
      { 'Cache-Control': 'public, max-age=3600' },
    );
  }
  if (pathname === '/api/brokers/requests' && request.method === 'GET') {
    const limitParam = Number(url.searchParams.get('limit') || '25');
    const requests = await listTopBrokerRequests(env, limitParam);
    return jsonResponse(
      { ok: true, requests },
      200,
      cors,
      { 'Cache-Control': 'public, max-age=30' },
    );
  }
  if (pathname === '/api/brokers/request' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    const voterKey = session
      ? `user:${session.sub}`
      : `ip:${await getHashedClientIp(request)}`;
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `broker:request:${voterKey}`,
      maxAttempts: 12,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many broker requests. Please wait a few minutes.' },
        429,
        cors,
        { 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const body = await readJsonBody<{ brokerName?: string; platform?: string }>(request);
    const res = await submitBrokerIntegrationRequest(
      env,
      voterKey,
      String(body?.brokerName || ''),
      body?.platform,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/oauth-callback' && request.method === 'GET') {
    const brokerParam = url.searchParams.get('broker') || '';
    return new Response(
      renderBrokerOAuthCallbackHtml(brokerParam, url.searchParams, env.WEB_APP_ORIGIN, env.ALLOWED_ORIGINS),
      {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if (pathname === '/api/brokers/sync-state' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const state = await buildUnifiedBrokerSyncState(env, session.sub, url.origin);
    return jsonResponse(state, 200, cors, { 'Cache-Control': 'private, no-store' });
  }
  if (pathname === '/api/brokers/purpose' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `brokers:purpose:${session.sub}`,
      maxAttempts: 30,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many broker mode updates. Please pause briefly.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{ brokerId?: string; purpose?: 'data' | 'trading' | 'both' }>(request);
    const res = await setUserBrokerPurpose(
      env,
      session.sub,
      String(body?.brokerId || ''),
      body?.purpose,
      url.origin,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/connections' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const connections = await listUserBrokerConnections(env, session.sub);
    return jsonResponse({ ok: true, connections }, 200, cors);
  }
  if (pathname === '/api/brokers/oauth-url' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonBody<{
      brokerId?: string;
      apiKey?: string;
      appId?: string;
      redirectUri?: string;
    }>(request);
    const brokerId = String(body?.brokerId || '').trim().toLowerCase();
    if (!isValidIndianBrokerId(brokerId)) {
      return jsonResponse({ ok: false, error: 'Unsupported Indian broker.' }, 400, cors);
    }
    const built = buildBrokerDirectLoginUrl(
      brokerId,
      { apiKey: body?.apiKey, appId: body?.appId, redirectUri: body?.redirectUri },
      url.origin,
    );
    return jsonResponse(built, built.ok ? 200 : 400, cors);
  }
  if (pathname === '/api/brokers/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `brokers:connect:${session.sub}`,
      maxAttempts: 8,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many broker connection attempts. Please wait.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const brokerIntegrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/brokers/connect',
    );
    if (!brokerIntegrity.ok) {
      return jsonResponse(
        { ok: false, error: brokerIntegrity.error || 'Device integrity check failed.' },
        brokerIntegrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      brokerId?: string;
      mode?: 'oauth' | 'manual';
      authCodeOrUrl?: string;
      redirectUri?: string;
      credentials?: Record<string, string | undefined>;
      connectionPurpose?: 'data' | 'trading' | 'both';
    }>(request);
    const targetBrokerId = String(body?.brokerId || '').trim().toLowerCase();
    const brokerSlot = await checkBrokerSlotAvailable(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
      targetVaultBrokerId: targetBrokerId,
    });
    if (!brokerSlot.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: 'BROKER_LIMIT_REACHED',
          currentCount: brokerSlot.currentCount,
          maxBrokers: brokerSlot.maxBrokers,
          requiredTier: brokerSlot.requiredTier,
          error: `Maximum connected brokers reached (${brokerSlot.currentCount}/${brokerSlot.maxBrokers}). Disconnect an unused broker before connecting another.`,
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await connectUserBroker(
      env,
      session.sub,
      {
        brokerId: String(body?.brokerId || ''),
        mode: body?.mode,
        authCodeOrUrl: body?.authCodeOrUrl,
        redirectUri: body?.redirectUri,
        credentials: body?.credentials,
      },
      url.origin,
      fetchFn,
    );
    if (res.body.ok) {
      if (body?.connectionPurpose && body?.brokerId) {
        await setUserBrokerPurpose(env, session.sub, body.brokerId, body.connectionPurpose, url.origin);
      }
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'BROKER_CONNECTED',
        severity: 'info',
        summary: `Connected Indian broker vault (${String(body?.brokerId || 'broker').toUpperCase()})`,
        metadata: { brokerId: String(body?.brokerId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors);
  }
  if (pathname === '/api/brokers/set-primary' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonBody<{ brokerId?: string }>(request);
    const res = await setPrimaryUserBroker(env, session.sub, String(body?.brokerId || ''));
    return jsonResponse(res.body, res.status, cors);
  }
  if (pathname === '/api/brokers/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const brokerId = url.searchParams.get('brokerId') || '';
    const res = await disconnectUserBroker(env, session.sub, brokerId);
    if (res.body.ok) {
      await clearUserBrokerPurpose(env, session.sub, brokerId);
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'BROKER_DISCONNECTED',
        severity: 'warn',
        summary: `Disconnected & erased Indian broker vault (${brokerId.toUpperCase()})`,
        metadata: { brokerId },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors);
  }

  // 9c-ii. Live Order Execution, Modify, Cancel, Order Book & Positions for Top Indian Brokers (Dhan, Zerodha, Upstox)
  if (pathname === '/api/brokers/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `brokers:order:${session.sub}`,
      maxAttempts: 15,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Order rate limit reached. Please wait.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/brokers/order',
    );
    if (!integrity.ok) {
      return jsonResponse(
        { ok: false, error: integrity.error || 'Device integrity check failed.' },
        integrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      brokerId?: string;
      symbol?: string;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      qty?: number;
      price?: number;
      triggerPrice?: number;
      product?: 'INTRADAY' | 'DELIVERY' | 'MARGIN';
      exchange?: 'NSE' | 'BSE' | 'NFO' | 'MCX';
      securityId?: string | number;
      instrumentToken?: string;
      clientOrderId?: string;
    }>(request);
    const purposeBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, String(body?.brokerId || ''));
    if (purposeBlock) {
      return jsonResponse(purposeBlock.body, purposeBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await placeIndianBrokerOrder(
      env,
      session.sub,
      {
        brokerId: String(body?.brokerId || ''),
        symbol: String(body?.symbol || ''),
        side: body?.side === 'SELL' ? 'SELL' : 'BUY',
        orderType: body?.orderType === 'LIMIT' ? 'LIMIT' : body?.orderType === 'STOP' ? 'STOP' : 'MARKET',
        qty: Number(body?.qty ?? 0),
        price: body?.price,
        triggerPrice: body?.triggerPrice,
        product: body?.product,
        exchange: body?.exchange,
        securityId: body?.securityId,
        instrumentToken: body?.instrumentToken,
        clientOrderId: body?.clientOrderId,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'INDIAN_BROKER_ORDER_PLACED',
        severity: 'info',
        summary: `Placed live order via ${String(body?.brokerId || '').toUpperCase()} (${String(body?.side || 'BUY')} ${String(body?.qty || 0)} ${String(body?.symbol || '')})`,
        metadata: { brokerId: String(body?.brokerId || ''), orderId: String(res.body.orderId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/order' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `brokers:order:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Modify rate limit reached. Please wait.' }, 429, cors);
    }
    const body = await readJsonBody<{
      brokerId?: string;
      orderId?: string;
      qty?: number;
      price?: number;
      triggerPrice?: number;
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
    }>(request);
    const modPurposeBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, String(body?.brokerId || ''));
    if (modPurposeBlock) {
      return jsonResponse(modPurposeBlock.body, modPurposeBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await modifyIndianBrokerOrder(
      env,
      session.sub,
      {
        brokerId: String(body?.brokerId || ''),
        orderId: String(body?.orderId || ''),
        qty: body?.qty,
        price: body?.price,
        triggerPrice: body?.triggerPrice,
        orderType: body?.orderType,
      },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/order' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const brokerId = url.searchParams.get('brokerId') || '';
    const orderId = url.searchParams.get('orderId') || '';
    const cancelPurposeBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, brokerId);
    if (cancelPurposeBlock) {
      return jsonResponse(cancelPurposeBlock.body, cancelPurposeBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await cancelIndianBrokerOrder(env, session.sub, brokerId, orderId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/orders' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, orders: [], error: 'Unauthorized' }, 401, cors);
    }
    const brokerId = url.searchParams.get('brokerId') || '';
    const res = await fetchIndianBrokerOrders(env, session.sub, brokerId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/positions' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, positions: [], error: 'Unauthorized' }, 401, cors);
    }
    const brokerId = url.searchParams.get('brokerId') || '';
    const res = await fetchIndianBrokerPositions(env, session.sub, brokerId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9c-iib. Personal BYO-Broker Live Option Chain (strictly authenticated per-user vault; zero shared/public scraping)
  if (pathname === '/api/brokers/option-chain' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, {
        'Cache-Control': 'private, no-store, max-age=0',
      });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `brokers:optchain:${session.sub}`,
      maxAttempts: 90,
      windowMs: 60 * 1000,
      blockMs: 15 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, status: 'UNAVAILABLE', error: 'Option chain rate limit reached. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0', 'Retry-After': String(rl.retryAfterSec) },
      );
    }

    const rawProvider = (url.searchParams.get('provider') || 'NSE').trim().toUpperCase();
    const provider: 'NSE' | 'FYERS' | 'COINDCX' =
      rawProvider === 'FYERS' ? 'FYERS' : rawProvider === 'COINDCX' ? 'COINDCX' : 'NSE';
    const underlying = (url.searchParams.get('underlying') || (provider === 'COINDCX' ? 'BTC' : 'NIFTY')).trim();
    const expiry = (url.searchParams.get('expiry') || '').trim();
    const brokerId = (url.searchParams.get('brokerId') || '').trim().toLowerCase() || undefined;
    const rawSpot = Number(url.searchParams.get('spot_price') || url.searchParams.get('spotPrice') || '');
    const spotPrice = Number.isFinite(rawSpot) && rawSpot > 0 ? rawSpot : undefined;

    if (provider === 'NSE' || provider === 'FYERS') {
      const res = await fetchPersonalBrokerNseOptionChain(
        env,
        session.sub,
        { underlying, expiry, spotPrice, brokerId },
        fetchFn,
      );
      if (res.code === 'NOT_CONNECTED') {
        return jsonResponse(
          { ok: false, code: 'BYO_BROKER_REQUIRED', ...res.snapshot },
          403,
          cors,
          { 'Cache-Control': 'private, no-store, max-age=0' },
        );
      }
      return jsonResponse(
        { ok: res.ok, code: res.code, brokerId: res.brokerId, ...res.snapshot },
        200,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }

    const [deltaStatus, coindcxStatus] = await Promise.all([
      getDeltaLiveStatus(env, session.sub).catch(() => ({ connected: false })),
      getCoinDcxLiveStatus(env, session.sub).catch(() => ({ connected: false })),
    ]);
    const cryptoRes = await fetchPersonalCryptoOptionChain(
      session.sub,
      {
        underlying,
        expiry,
        spotPrice,
        hasDelta: Boolean(deltaStatus?.connected),
        hasCoinDcx: Boolean(coindcxStatus?.connected),
      },
      fetchFn,
    );
    if (cryptoRes.code === 'NOT_CONNECTED') {
      return jsonResponse(
        { ok: false, code: 'BYO_BROKER_REQUIRED', ...cryptoRes.snapshot },
        403,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }
    return jsonResponse(
      { ok: cryptoRes.ok, code: cryptoRes.code, brokerId: cryptoRes.brokerId, ...cryptoRes.snapshot },
      200,
      cors,
      { 'Cache-Control': 'private, no-store, max-age=0' },
    );
  }

  // 9c-iii. Delta Exchange India v2 Live Crypto Futures & Options API (Encrypted Per-User Vault + HMAC-SHA256)
  if (pathname === '/api/delta/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const status = await getDeltaLiveStatus(env, session.sub);
    return jsonResponse({ ok: true, status }, 200, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `delta:connect:${session.sub}`,
      maxAttempts: 8,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many Delta connect attempts. Please wait.' }, 429, cors);
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/delta/connect',
    );
    if (!integrity.ok) {
      return jsonResponse({ ok: false, error: integrity.error || 'Device integrity check failed.' }, integrity.status || 403, cors);
    }
    const body = await readJsonBody<{
      apiKey?: string;
      apiSecret?: string;
      environment?: 'india' | 'global';
      defaultLeverage?: number;
      connectionPurpose?: 'data' | 'trading' | 'both';
    }>(request);
    const deltaSlot = await checkBrokerSlotAvailable(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
      targetVaultBrokerId: 'delta_live',
    });
    if (!deltaSlot.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: 'BROKER_LIMIT_REACHED',
          currentCount: deltaSlot.currentCount,
          maxBrokers: deltaSlot.maxBrokers,
          requiredTier: deltaSlot.requiredTier,
          error: `Maximum connected brokers reached (${deltaSlot.currentCount}/${deltaSlot.maxBrokers}). Disconnect an unused broker before connecting another.`,
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await connectDeltaLiveApi(
      env,
      session.sub,
      {
        apiKey: String(body?.apiKey || ''),
        apiSecret: String(body?.apiSecret || ''),
        environment: body?.environment,
        defaultLeverage: body?.defaultLeverage,
      },
      fetchFn,
    );
    if (res.body.ok) {
      if (body?.connectionPurpose) {
        await setUserBrokerPurpose(env, session.sub, 'delta', body.connectionPurpose, url.origin);
      }
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'DELTA_CONNECTED',
        severity: 'info',
        summary: `Connected Delta Exchange (${body?.environment === 'global' ? 'Global' : 'India'}) API vault`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const res = await disconnectDeltaLiveApi(env, session.sub);
    if (res.body.ok) {
      await clearUserBrokerPurpose(env, session.sub, 'delta');
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'DELTA_DISCONNECTED',
        severity: 'warn',
        summary: 'Disconnected & wiped Delta Exchange API vault',
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9e-binance. Binance Personal Read-Only API Key BYO Vault (Strict Market Data Only — Zero API Secret)
  if (pathname === '/api/binance/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const status = await getBinanceByoStatus(env, session.sub);
    return jsonResponse({ ok: true, ...status }, 200, cors, { 'Cache-Control': 'private, no-store' });
  }
  if (pathname === '/api/binance/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `binance:connect:${session.sub}`,
      maxAttempts: 12,
      windowMs: 10 * 60 * 1000,
      blockMs: 10 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many Binance verification attempts. Please wait a few minutes.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const body = await readJsonBody<{ apiKey?: string }>(request);
    const binanceSlot = await checkBrokerSlotAvailable(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
      targetVaultBrokerId: 'binance_readonly',
    });
    if (!binanceSlot.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: 'BROKER_LIMIT_REACHED',
          currentCount: binanceSlot.currentCount,
          maxBrokers: binanceSlot.maxBrokers,
          requiredTier: binanceSlot.requiredTier,
          error: `Maximum connected brokers reached (${binanceSlot.currentCount}/${binanceSlot.maxBrokers}). Disconnect an unused broker before connecting another.`,
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await connectBinanceByoApiKey(env, session.sub, String(body?.apiKey || ''), fetchFn);
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'BINANCE_CONNECTED',
        severity: 'info',
        summary: `Connected Binance Read-Only API key (${res.body.status?.maskedKey || 'masked'})`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/binance/disconnect' && (request.method === 'POST' || request.method === 'DELETE')) {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `binance:disconnect:${session.sub}`,
      maxAttempts: 12,
      windowMs: 10 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many disconnect attempts. Please wait briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const res = await disconnectBinanceByoApiKey(env, session.sub);
    if (res.body.ok) {
      await clearUserBrokerPurpose(env, session.sub, 'binance');
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'BINANCE_DISCONNECTED',
        severity: 'warn',
        summary: 'Disconnected & wiped Binance Read-Only API key from vault',
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/balances' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, balances: [], error: 'Unauthorized' }, 401, cors);
    }
    const res = await fetchDeltaWalletBalances(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/orders' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, orders: [], error: 'Unauthorized' }, 401, cors);
    }
    const res = await fetchDeltaOpenOrders(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/positions' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, positions: [], error: 'Unauthorized' }, 401, cors);
    }
    const res = await fetchDeltaPositions(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const deltaPostBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, 'delta');
    if (deltaPostBlock) {
      return jsonResponse(deltaPostBlock.body, deltaPostBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `delta:order:${session.sub}`,
      maxAttempts: 15,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Delta order rate limit reached.' }, 429, cors);
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/delta/order',
    );
    if (!integrity.ok) {
      return jsonResponse({ ok: false, error: integrity.error || 'Device integrity check failed.' }, integrity.status || 403, cors);
    }
    const body = await readJsonBody<{
      symbol?: string;
      productId?: number;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      size?: number;
      limitPrice?: number;
      stopPrice?: number;
      stopLoss?: number;
      takeProfit?: number;
      reduceOnly?: boolean;
      clientOrderId?: string;
    }>(request);
    const res = await placeDeltaOrder(
      env,
      session.sub,
      {
        symbol: String(body?.symbol || ''),
        productId: body?.productId,
        side: body?.side === 'SELL' ? 'SELL' : 'BUY',
        orderType: body?.orderType === 'LIMIT' ? 'LIMIT' : body?.orderType === 'STOP' ? 'STOP' : 'MARKET',
        size: Number(body?.size ?? 0),
        limitPrice: body?.limitPrice,
        stopPrice: body?.stopPrice,
        stopLoss: body?.stopLoss,
        takeProfit: body?.takeProfit,
        reduceOnly: body?.reduceOnly,
        clientOrderId: body?.clientOrderId,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'DELTA_ORDER_PLACED',
        severity: 'info',
        summary: `Placed Delta Exchange order (${String(body?.side || 'BUY')} ${String(body?.size || 0)} ${String(body?.symbol || '')})`,
        metadata: { orderId: String(res.body.orderId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/order' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const deltaPurposeBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, 'delta');
    if (deltaPurposeBlock) {
      return jsonResponse(deltaPurposeBlock.body, deltaPurposeBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      orderId?: string;
      productId?: number;
      size?: number;
      limitPrice?: number;
      stopPrice?: number;
    }>(request);
    const res = await modifyDeltaOrder(
      env,
      session.sub,
      {
        orderId: String(body?.orderId || ''),
        productId: Number(body?.productId ?? 0),
        size: body?.size,
        limitPrice: body?.limitPrice,
        stopPrice: body?.stopPrice,
      },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/order' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const deltaDelBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, 'delta');
    if (deltaDelBlock) {
      return jsonResponse(deltaDelBlock.body, deltaDelBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const orderId = url.searchParams.get('orderId') || '';
    const productId = url.searchParams.get('productId') || '';
    const res = await cancelDeltaOrder(env, session.sub, orderId, productId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9c-iv. Spotware cTrader Open API v2 (24/7 Cloud Forex, Gold & CFD OAuth Vault + Execution)
  if (pathname === '/api/ctrader/oauth-callback' && request.method === 'GET') {
    return new Response(
      renderCTraderOAuthCallbackHtml(url.searchParams, env.WEB_APP_ORIGIN, env.ALLOWED_ORIGINS),
      {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          ...SECURITY_RESPONSE_HEADERS,
        },
      },
    );
  }
  if (pathname === '/api/ctrader/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const status = await getCTraderLiveStatus(env, session.sub);
    return jsonResponse({ ok: true, status }, 200, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/oauth-url' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      clientId?: string;
      redirectUri?: string;
      scope?: 'trading' | 'accounts';
    }>(request);
    const res = buildCTraderDirectOAuthUrl(env, url.origin, {
      clientId: body?.clientId,
      redirectUri: body?.redirectUri,
      scope: body?.scope,
    });
    return jsonResponse(res, res.ok ? 200 : 400, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ctrader:connect:${session.sub}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many cTrader connection attempts. Please wait a few minutes.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/ctrader/connect',
    );
    if (!integrity.ok) {
      return jsonResponse(
        { ok: false, error: integrity.error || 'Device integrity check failed.' },
        integrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      authCodeOrUrl?: string;
      accessToken?: string;
      refreshToken?: string;
      clientId?: string;
      clientSecret?: string;
      redirectUri?: string;
      preferredAccountId?: number;
      preferredEnvironment?: 'demo' | 'live';
      connectionPurpose?: 'data' | 'trading' | 'both';
    }>(request);
    const ctraderSlot = await checkBrokerSlotAvailable(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
      targetVaultBrokerId: 'ctrader_live',
    });
    if (!ctraderSlot.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: 'BROKER_LIMIT_REACHED',
          currentCount: ctraderSlot.currentCount,
          maxBrokers: ctraderSlot.maxBrokers,
          requiredTier: ctraderSlot.requiredTier,
          error: `Maximum connected brokers reached (${ctraderSlot.currentCount}/${ctraderSlot.maxBrokers}). Disconnect an unused broker before connecting another.`,
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await connectCTraderAccount(
      env,
      session.sub,
      url.origin,
      {
        authCodeOrUrl: body?.authCodeOrUrl,
        accessToken: body?.accessToken,
        refreshToken: body?.refreshToken,
        clientId: body?.clientId,
        clientSecret: body?.clientSecret,
        redirectUri: body?.redirectUri,
        preferredAccountId: body?.preferredAccountId,
        preferredEnvironment: body?.preferredEnvironment,
        connectionPurpose: body?.connectionPurpose,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'CTRADER_CONNECTED',
        severity: 'info',
        summary: `Connected cTrader Open API (${res.body.status?.environment === 'live' ? 'LIVE' : 'DEMO'})`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await disconnectCTraderAccount(env, session.sub);
    if (res.body.ok) {
      await clearUserBrokerPurpose(env, session.sub, 'ctrader');
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'CTRADER_DISCONNECTED',
        severity: 'warn',
        summary: 'Disconnected & wiped cTrader Open API encrypted vault',
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/select-account' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ ctidTraderAccountId?: number }>(request);
    const res = await selectCTraderAccount(env, session.sub, Number(body?.ctidTraderAccountId ?? 0), fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/purpose' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ connectionPurpose?: 'data' | 'trading' | 'both' }>(request);
    const res = await updateCTraderConnectionPurpose(env, session.sub, body?.connectionPurpose);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/snapshot' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, positions: [], orders: [], error: 'Unauthorized' }, 401, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const res = await fetchCTraderSnapshot(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/account-info' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await fetchCTraderAccountInfo(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/symbols' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, symbols: [], error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const q = url.searchParams.get('q') || '';
    const res = await fetchCTraderSymbols(env, session.sub, q, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/quote' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const symbol = url.searchParams.get('symbol') || 'EURUSD';
    const res = await fetchCTraderSpotQuote(env, session.sub, symbol, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/candles' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, candles: [], error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const symbol = url.searchParams.get('symbol') || 'EURUSD';
    const timeframe = url.searchParams.get('timeframe') || '15m';
    const limit = Number(url.searchParams.get('limit') || 250);
    const fromMs = Number(url.searchParams.get('fromMs') || 0) || undefined;
    const toMs = Number(url.searchParams.get('toMs') || 0) || undefined;
    const res = await fetchCTraderCandles(env, session.sub, { symbol, timeframe, limit, fromMs, toMs }, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/reconcile' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, positions: [], orders: [], error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await fetchCTraderReconcile(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ctrader:order:${session.sub}`,
      maxAttempts: 15,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'cTrader order rate limit reached.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/ctrader/order',
    );
    if (!integrity.ok) {
      return jsonResponse({ ok: false, error: integrity.error || 'Device integrity check failed.' }, integrity.status || 403, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{
      symbol?: string;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      lots?: number;
      limitPrice?: number;
      stopPrice?: number;
      stopLoss?: number;
      takeProfit?: number;
      comment?: string;
      label?: string;
    }>(request);
    const res = await placeCTraderOrder(
      env,
      session.sub,
      {
        symbol: String(body?.symbol || ''),
        side: body?.side === 'SELL' ? 'SELL' : 'BUY',
        orderType: body?.orderType === 'LIMIT' ? 'LIMIT' : body?.orderType === 'STOP' ? 'STOP' : 'MARKET',
        lots: Number(body?.lots ?? 0),
        limitPrice: body?.limitPrice,
        stopPrice: body?.stopPrice,
        stopLoss: body?.stopLoss,
        takeProfit: body?.takeProfit,
        comment: body?.comment,
        label: body?.label,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'CTRADER_ORDER_PLACED',
        severity: 'info',
        summary: `Placed cTrader order (${String(body?.side || 'BUY')} ${String(body?.lots || 0)} lot ${String(body?.symbol || '')})`,
        metadata: { orderId: String(res.body.orderId || ''), positionId: String(res.body.positionId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/order' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      orderId?: string;
      limitPrice?: number;
      stopPrice?: number;
      stopLoss?: number;
      takeProfit?: number;
    }>(request);
    const res = await amendCTraderOrder(
      env,
      session.sub,
      {
        orderId: String(body?.orderId || ''),
        limitPrice: body?.limitPrice,
        stopPrice: body?.stopPrice,
        stopLoss: body?.stopLoss,
        takeProfit: body?.takeProfit,
      },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/order' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const orderId = url.searchParams.get('orderId') || '';
    const res = await cancelCTraderOrder(env, session.sub, orderId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/position/sltp' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      positionId?: string;
      stopLoss?: number | null;
      takeProfit?: number | null;
    }>(request);
    const res = await amendCTraderPositionSlTp(
      env,
      session.sub,
      {
        positionId: String(body?.positionId || ''),
        stopLoss: body?.stopLoss,
        takeProfit: body?.takeProfit,
      },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/ctrader/position/close' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ctrader:order:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'cTrader rate limit reached.' }, 429, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/ctrader/position/close',
    );
    if (!integrity.ok) {
      return jsonResponse({ ok: false, error: integrity.error || 'Device integrity check failed.' }, integrity.status || 403, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ positionId?: string; volumeCents?: number }>(request);
    const res = await closeCTraderPosition(
      env,
      session.sub,
      {
        positionId: String(body?.positionId || ''),
        volumeCents: body?.volumeCents,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'CTRADER_POSITION_CLOSED',
        severity: 'info',
        summary: `Closed cTrader position #${String(body?.positionId || '')}`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9c-v. MetaTrader 5 (MT5) Cloud Bridge Relay (EA Heartbeat + Web/Mobile Order & Data Sync)
  if (pathname === '/api/mt5/ea/heartbeat' && request.method === 'POST') {
    const contentLen = Number(request.headers.get('Content-Length') || 0);
    if (contentLen > 256 * 1024) {
      return jsonResponse({ ok: false, error: 'EA heartbeat payload exceeds 256 KB cap.' }, 413, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const ipHash = (await getHashedClientIp(request)) || 'unknown';
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `mt5:ea:hb:${ipHash}`,
      maxAttempts: 180,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'MT5 EA heartbeat rate limit reached.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = (await readJsonBody<Record<string, unknown>>(request)) || {};
    const res = await handleMt5EaHeartbeat(env, request, body);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/ea/ack' && request.method === 'POST') {
    const contentLen = Number(request.headers.get('Content-Length') || 0);
    if (contentLen > 1536 * 1024) {
      return jsonResponse({ ok: false, error: 'EA ack payload exceeds 1.5 MB cap.' }, 413, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const ipHash = (await getHashedClientIp(request)) || 'unknown';
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `mt5:ea:ack:${ipHash}`,
      maxAttempts: 120,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'MT5 EA ack rate limit reached.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = (await readJsonBody<Record<string, unknown>>(request)) || {};
    const res = await handleMt5EaAck(env, request, body);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const status = await getMt5CloudStatus(env, session.sub, url.origin);
    return jsonResponse({ ok: true, status }, 200, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/setup' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `mt5:setup:${session.sub}`,
      maxAttempts: 10,
      windowMs: 10 * 60 * 1000,
      blockMs: 10 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many MT5 setup requests. Please wait.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{
      connectionPurpose?: 'data' | 'trading' | 'both';
      rotateToken?: boolean;
    }>(request);
    const mt5Slot = await checkBrokerSlotAvailable(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
      targetVaultBrokerId: 'mt5_bridge',
    });
    if (!mt5Slot.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: 'BROKER_LIMIT_REACHED',
          currentCount: mt5Slot.currentCount,
          maxBrokers: mt5Slot.maxBrokers,
          requiredTier: mt5Slot.requiredTier,
          error: `Maximum connected brokers reached (${mt5Slot.currentCount}/${mt5Slot.maxBrokers}). Disconnect an unused broker before connecting another.`,
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await setupMt5CloudBridge(env, session.sub, url.origin, {
      connectionPurpose: body?.connectionPurpose,
      rotateToken: Boolean(body?.rotateToken),
    });
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'MT5_BRIDGE_CONNECTED',
        severity: 'info',
        summary: body?.rotateToken
          ? 'Rotated MT5 Cloud Bridge token'
          : `Configured MT5 Cloud Bridge (${res.body.status?.connectionPurpose || 'both'})`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/purpose' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ connectionPurpose?: 'data' | 'trading' | 'both' }>(request);
    const res = await updateMt5CloudPurpose(env, session.sub, url.origin, body?.connectionPurpose);
    if (res.body.ok && res.body.status?.connectionPurpose) {
      await setUserBrokerPurpose(env, session.sub, 'mt5', res.body.status.connectionPurpose, url.origin).catch(() => {});
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await disconnectMt5CloudBridge(env, session.sub);
    if (res.body.ok) {
      await clearUserBrokerPurpose(env, session.sub, 'mt5');
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'MT5_BRIDGE_DISCONNECTED',
        severity: 'info',
        summary: 'Disconnected MT5 Cloud Bridge and revoked EA token',
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/snapshot' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, positions: [], orders: [], quotes: [], error: 'Unauthorized' }, 401, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const res = await fetchMt5CloudSnapshot(env, session.sub);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/quote' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const symbol = url.searchParams.get('symbol') || 'XAUUSD';
    const res = await fetchMt5CloudQuote(env, session.sub, symbol);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/candles' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, candles: [], error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const symbol = url.searchParams.get('symbol') || 'XAUUSD';
    const timeframe = url.searchParams.get('timeframe') || '15m';
    const limit = Number(url.searchParams.get('limit') || 300);
    const endTimeMs = Number(url.searchParams.get('endTimeMs') || 0) || undefined;
    const res = await fetchMt5CloudCandles(env, session.sub, { symbol, timeframe, limit, endTimeMs });
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `mt5:order:${session.sub}`,
      maxAttempts: 15,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'MT5 order rate limit reached.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/mt5/order',
    );
    if (!integrity.ok) {
      return jsonResponse(
        { ok: false, error: integrity.error || 'Device integrity check failed.' },
        integrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      symbol?: string;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      lots?: number;
      qty?: number;
      price?: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
      clientOrderId?: string;
    }>(request);
    const symbol = String(body?.symbol || '').trim().toUpperCase();
    const qty = Number(body?.lots ?? body?.qty ?? 0);
    const orderType = body?.orderType === 'LIMIT' ? 'LIMIT' : body?.orderType === 'STOP' ? 'STOP' : 'MARKET';
    if (!symbol || !Number.isFinite(qty) || qty <= 0) {
      return jsonResponse({ ok: false, error: 'Symbol and positive lot size are required.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    if (orderType !== 'MARKET' && (!Number.isFinite(Number(body?.price)) || Number(body?.price) <= 0)) {
      return jsonResponse({ ok: false, error: `${orderType} order requires a positive price.` }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const res = await dispatchMt5CloudCommand(env, session.sub, 'PLACE_ORDER', {
      symbol,
      side: body?.side === 'SELL' ? 'SELL' : 'BUY',
      orderType,
      qty,
      price: body?.price && Number(body.price) > 0 ? Number(body.price) : 0,
      stopLoss: body?.stopLoss && Number(body.stopLoss) > 0 ? Number(body.stopLoss) : 0,
      takeProfit: body?.takeProfit && Number(body.takeProfit) > 0 ? Number(body.takeProfit) : 0,
      clientOrderId: String(body?.clientOrderId || '').slice(0, 32),
    });
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'MT5_ORDER_PLACED',
        severity: 'info',
        summary: `Placed MT5 order (${body?.side === 'SELL' ? 'SELL' : 'BUY'} ${qty} lot ${symbol})`,
        metadata: { ticket: String(res.body.ticket || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/order' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = (await readJsonBody<{
      ticket?: string;
      price?: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
    }>(request)) || {};
    const ticket = String(body.ticket || '').trim();
    if (!ticket) {
      return jsonResponse({ ok: false, error: 'Order ticket is required.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const modPayload: Record<string, unknown> = { ticket };
    if ('price' in body) modPayload.price = body.price && Number(body.price) > 0 ? Number(body.price) : 0;
    if ('stopLoss' in body) modPayload.stopLoss = body.stopLoss && Number(body.stopLoss) > 0 ? Number(body.stopLoss) : 0;
    if ('takeProfit' in body) modPayload.takeProfit = body.takeProfit && Number(body.takeProfit) > 0 ? Number(body.takeProfit) : 0;
    const res = await dispatchMt5CloudCommand(env, session.sub, 'MODIFY_ORDER', modPayload);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/order' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const ticket = (url.searchParams.get('ticket') || '').trim();
    if (!ticket) {
      return jsonResponse({ ok: false, error: 'Order ticket is required.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await dispatchMt5CloudCommand(env, session.sub, 'CANCEL_ORDER', { ticket });
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/position/sltp' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = (await readJsonBody<{
      ticket?: string;
      stopLoss?: number | null;
      takeProfit?: number | null;
    }>(request)) || {};
    const ticket = String(body.ticket || '').trim();
    if (!ticket) {
      return jsonResponse({ ok: false, error: 'Position ticket is required.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const sltpPayload: Record<string, unknown> = { ticket };
    if ('stopLoss' in body) sltpPayload.stopLoss = body.stopLoss && Number(body.stopLoss) > 0 ? Number(body.stopLoss) : 0;
    if ('takeProfit' in body) sltpPayload.takeProfit = body.takeProfit && Number(body.takeProfit) > 0 ? Number(body.takeProfit) : 0;
    const res = await dispatchMt5CloudCommand(env, session.sub, 'MODIFY_POSITION_SLTP', sltpPayload);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/mt5/position/close' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `mt5:order:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'MT5 rate limit reached.' }, 429, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/mt5/position/close',
    );
    if (!integrity.ok) {
      return jsonResponse(
        { ok: false, error: integrity.error || 'Device integrity check failed.' },
        integrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{ ticket?: string; volume?: number }>(request);
    const ticket = String(body?.ticket || '').trim();
    if (!ticket) {
      return jsonResponse({ ok: false, error: 'Position ticket is required.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await dispatchMt5CloudCommand(env, session.sub, 'CLOSE_POSITION', {
      ticket,
      ...(body?.volume && Number(body.volume) > 0 ? { volume: Number(body.volume) } : {}),
    });
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'MT5_POSITION_CLOSED',
        severity: 'info',
        summary: `Closed MT5 position #${ticket}`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9c-vi. Exness Direct Trader API v1 (24/7 Cloud Ed25519 Signed REST — Zero Laptop/MT5/VPS)
  if (pathname === '/api/exness/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const status = await getExnessDirectStatus(env, session.sub);
    return jsonResponse({ ok: true, status }, 200, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `exness:connect:${session.sub}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, code: 'RATE_LIMITED', error: 'Too many Exness API connection attempts. Please wait.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/exness/connect',
    );
    if (!integrity.ok) {
      return jsonResponse(
        { ok: false, error: integrity.error || 'Device integrity verification required.' },
        integrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const exnessSlot = await checkBrokerSlotAvailable(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
      targetVaultBrokerId: 'exness_direct_api',
    });
    if (!exnessSlot.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: 'BROKER_LIMIT_REACHED',
          error: `Maximum connected brokers reached (${exnessSlot.currentCount}/${exnessSlot.maxBrokers}). Disconnect an unused broker before connecting Exness Direct API.`,
          currentCount: exnessSlot.currentCount,
          maxBrokers: exnessSlot.maxBrokers,
          requiredTier: exnessSlot.requiredTier,
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      accountId?: string;
      apiKey?: string;
      privateKey?: string;
      discoveryBaseUrl?: string;
      connectionPurpose?: ExnessConnectionPurpose;
    }>(request);
    const res = await connectExnessDirectApi(
      env,
      session.sub,
      {
        accountId: String(body?.accountId || ''),
        apiKey: String(body?.apiKey || ''),
        privateKey: String(body?.privateKey || ''),
        discoveryBaseUrl: String(body?.discoveryBaseUrl || ''),
        connectionPurpose: body?.connectionPurpose,
      },
      fetchFn,
    );
    if (res.body.ok) {
      if (body?.connectionPurpose) {
        await setUserBrokerPurpose(env, session.sub, 'exness', body.connectionPurpose, url.origin).catch(() => {});
      }
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'EXNESS_DIRECT_API_CONNECTED',
        severity: 'info',
        summary: `Connected Exness Direct API (#${res.body.status?.accountId || 'account'})`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/purpose' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ purpose?: ExnessConnectionPurpose }>(request);
    const res = await updateExnessDirectPurpose(env, session.sub, body?.purpose);
    if (res.body.ok && res.body.status?.connectionPurpose) {
      await setUserBrokerPurpose(env, session.sub, 'exness', res.body.status.connectionPurpose, url.origin).catch(() => {});
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await disconnectExnessDirectApi(env, session.sub);
    if (res.body.ok) {
      await clearUserBrokerPurpose(env, session.sub, 'exness');
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'EXNESS_DIRECT_API_DISCONNECTED',
        severity: 'info',
        summary: 'Disconnected Exness Direct API and wiped encrypted keys',
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/instruments' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, instruments: [], error: 'Unauthorized' }, 401, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const res = await fetchExnessDirectInstruments(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/snapshot' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse(
        { ok: false, account: null, positions: [], orders: [], error: 'Unauthorized' },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await fetchExnessDirectSnapshot(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/ws/ticks' && request.method === 'GET') {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return jsonResponse({ ok: false, error: 'WebSocket Upgrade header required.' }, 426, cors, {
        'Cache-Control': 'no-store',
      });
    }
    return handleExnessDirectTicksWebSocket(
      env,
      async (rawToken) => {
        const claims = await authenticateRawJwt(rawToken, env);
        return claims?.sub ?? null;
      },
      fetchFn,
    );
  }
  if (pathname === '/api/exness/quote' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const sym = String(url.searchParams.get('symbol') || '').trim();
    const res = await fetchExnessDirectQuote(env, session.sub, sym, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/candles' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, candles: [], error: 'Unauthorized' }, 401, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const sym = String(url.searchParams.get('symbol') || '').trim();
    const tf = String(url.searchParams.get('timeframe') || '15m').trim();
    const lim = Number(url.searchParams.get('limit') || 300);
    const endRaw = url.searchParams.get('endTimeMs');
    const endTimeMs = endRaw && Number.isFinite(Number(endRaw)) ? Number(endRaw) : undefined;
    const fast = url.searchParams.get('fast') === '1' || url.searchParams.get('fast') === 'true';
    const res = await fetchExnessDirectCandles(
      env,
      session.sub,
      { symbol: sym, timeframe: tf, limit: lim, endTimeMs, fast },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `exness:order:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, code: 'RATE_LIMITED', error: 'Exness order rate limit reached.' },
        429,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/exness/order',
    );
    if (!integrity.ok) {
      return jsonResponse(
        { ok: false, error: integrity.error || 'Device integrity check failed.' },
        integrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const purposeGuard = await checkBrokerTradingPurposeAllowed(env, session.sub, 'exness');
    if (purposeGuard) {
      return jsonResponse(purposeGuard.body, purposeGuard.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      symbol?: string;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      lots?: number;
      price?: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
      comment?: string;
      idempotencyKey?: string;
    }>(request);
    const res = await placeExnessDirectOrder(
      env,
      session.sub,
      {
        symbol: String(body?.symbol || ''),
        side: body?.side === 'SELL' ? 'SELL' : 'BUY',
        orderType: body?.orderType === 'LIMIT' ? 'LIMIT' : body?.orderType === 'STOP' ? 'STOP' : 'MARKET',
        lots: Number(body?.lots || 0),
        price: body?.price !== undefined ? Number(body.price) : undefined,
        stopLoss: body?.stopLoss ?? null,
        takeProfit: body?.takeProfit ?? null,
        comment: body?.comment,
        idempotencyKey: body?.idempotencyKey,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'EXNESS_DIRECT_ORDER_SUBMITTED',
        severity: 'info',
        summary: `Exness Direct API ${body?.side || 'BUY'} ${body?.lots || 0} ${res.body.brokerSymbol || body?.symbol || ''}`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/order' && request.method === 'PATCH') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const purposeGuard = await checkBrokerTradingPurposeAllowed(env, session.sub, 'exness');
    if (purposeGuard) {
      return jsonResponse(purposeGuard.body, purposeGuard.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      orderId?: string;
      symbol?: string;
      price?: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
    }>(request);
    const res = await modifyExnessDirectOrder(
      env,
      session.sub,
      {
        orderId: String(body?.orderId || ''),
        symbol: body?.symbol,
        price: body?.price,
        ...('stopLoss' in (body || {}) ? { stopLoss: body?.stopLoss ?? null } : {}),
        ...('takeProfit' in (body || {}) ? { takeProfit: body?.takeProfit ?? null } : {}),
      },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/order' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const purposeGuard = await checkBrokerTradingPurposeAllowed(env, session.sub, 'exness');
    if (purposeGuard) {
      return jsonResponse(purposeGuard.body, purposeGuard.status, cors, { 'Cache-Control': 'no-store' });
    }
    const orderId = String(url.searchParams.get('orderId') || '').trim();
    const res = await cancelExnessDirectOrder(env, session.sub, orderId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/position/sltp' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const purposeGuard = await checkBrokerTradingPurposeAllowed(env, session.sub, 'exness');
    if (purposeGuard) {
      return jsonResponse(purposeGuard.body, purposeGuard.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      positionId?: string;
      symbol?: string;
      sltpOrderId?: string | null;
      stopLoss?: number | null;
      takeProfit?: number | null;
    }>(request);
    const res = await amendExnessDirectPositionSlTp(
      env,
      session.sub,
      {
        positionId: String(body?.positionId || ''),
        symbol: body?.symbol,
        sltpOrderId: body?.sltpOrderId ?? null,
        stopLoss: body?.stopLoss ?? null,
        takeProfit: body?.takeProfit ?? null,
      },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/exness/position/close' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `exness:order:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, code: 'RATE_LIMITED', error: 'Exness rate limit reached.' },
        429,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/exness/position/close',
    );
    if (!integrity.ok) {
      return jsonResponse(
        { ok: false, error: integrity.error || 'Device integrity check failed.' },
        integrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const purposeGuard = await checkBrokerTradingPurposeAllowed(env, session.sub, 'exness');
    if (purposeGuard) {
      return jsonResponse(purposeGuard.body, purposeGuard.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ positionId?: string; volume?: number }>(request);
    const res = await closeExnessDirectPosition(
      env,
      session.sub,
      {
        positionId: String(body?.positionId || ''),
        volume: body?.volume !== undefined ? Number(body.volume) : undefined,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'EXNESS_DIRECT_POSITION_CLOSED',
        severity: 'info',
        summary: `Closed Exness Direct API position #${body?.positionId || ''}`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9c. CoinDCX Live Trading API (Encrypted Per-User Vault + HMAC-SHA256 Spot & Futures Execution)
  if (pathname === '/api/coindcx/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const status = await getCoinDcxLiveStatus(env, session.sub);
    return jsonResponse({ ok: true, status }, 200, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:connect:${session.sub}`,
      maxAttempts: 6,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many CoinDCX connection attempts. Please wait before trying again.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const integrityCheck = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/connect',
    );
    if (!integrityCheck.ok) {
      return jsonResponse(
        { ok: false, error: integrityCheck.error || 'Device integrity check failed.' },
        integrityCheck.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      apiKey?: string;
      apiSecret?: string;
      defaultMarginCurrency?: string;
      defaultLeverage?: number;
      defaultMarginMode?: string;
      withdrawDisabledConfirmed?: boolean;
      connectionPurpose?: 'data' | 'trading' | 'both';
    }>(request);
    if (!body) {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const coindcxSlot = await checkBrokerSlotAvailable(env, {
      userId: session.sub,
      isAdmin: isCentralHubAdmin(env, session),
      targetVaultBrokerId: 'coindcx_live',
    });
    if (!coindcxSlot.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: 'BROKER_LIMIT_REACHED',
          currentCount: coindcxSlot.currentCount,
          maxBrokers: coindcxSlot.maxBrokers,
          requiredTier: coindcxSlot.requiredTier,
          error: `Maximum connected brokers reached (${coindcxSlot.currentCount}/${coindcxSlot.maxBrokers}). Disconnect an unused broker before connecting another.`,
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await connectCoinDcxLiveAccount(env, session.sub, body, fetchFn);
    if (res.body.ok) {
      if (body.connectionPurpose) {
        await setUserBrokerPurpose(env, session.sub, 'coindcx', body.connectionPurpose, url.origin);
      }
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_CONNECTED',
        severity: 'warn',
        summary: `CoinDCX Live API linked (${res.body.status?.maskedKey || 'verified'}; Withdraw-OFF attested: ${body.withdrawDisabledConfirmed ? 'YES' : 'NO'})`,
        metadata: {
          maskedKey: res.body.status?.maskedKey || null,
          withdrawOffAttested: Boolean(body.withdrawDisabledConfirmed),
        },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/preferences' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:prefs:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many preference updates. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const integrityCheck = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/preferences',
    );
    if (!integrityCheck.ok) {
      return jsonResponse(
        { ok: false, error: integrityCheck.error || 'Device integrity check failed.' },
        integrityCheck.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      defaultMarginCurrency?: string;
      defaultLeverage?: number;
      defaultMarginMode?: string;
    }>(request);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await updateCoinDcxLivePreferences(env, session.sub, body);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/instrument' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, code: 'BYO_BROKER_REQUIRED', error: 'Unauthorized' }, 401, cors, {
        'Cache-Control': 'private, no-store, max-age=0',
      });
    }
    const cdxStatus = await getCoinDcxLiveStatus(env, session.sub);
    if (!cdxStatus.connected) {
      return jsonResponse(
        { ok: false, code: 'BYO_BROKER_REQUIRED', error: 'Connect your CoinDCX API key in Broker Hub first.' },
        403,
        cors,
        { 'Cache-Control': 'private, no-store, max-age=0' },
      );
    }
    const marketType: CoinDcxMarketType =
      (url.searchParams.get('marketType') || 'FUTURES').toUpperCase() === 'SPOT' ? 'SPOT' : 'FUTURES';
    const symbol = (url.searchParams.get('symbol') || '').trim();
    const pair = (url.searchParams.get('pair') || '').trim() || undefined;
    if (!symbol && !pair) {
      return jsonResponse({ ok: false, error: 'symbol or pair query parameter is required.' }, 400, cors, {
        'Cache-Control': 'private, no-store, max-age=0',
      });
    }
    const marginCurrency: CoinDcxMarginCurrency =
      (url.searchParams.get('marginCurrency') || 'INR').toUpperCase() === 'USDT' ? 'USDT' : 'INR';
    const spec = await fetchCoinDcxInstrumentSpec({ marketType, symbol, pair, marginCurrency }, fetchFn);
    return jsonResponse(
      { ok: true, spec },
      200,
      cors,
      { 'Cache-Control': 'private, no-store, max-age=0' },
    );
  }
  if (pathname === '/api/coindcx/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:disconnect:${session.sub}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many disconnect requests. Please wait briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const res = await disconnectCoinDcxLiveAccount(env, session.sub);
    if (res.body.ok) {
      await clearUserBrokerPurpose(env, session.sub, 'coindcx');
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_DISCONNECTED',
        severity: 'warn',
        summary: 'CoinDCX Live API credentials permanently erased',
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/account' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const spotMarket = url.searchParams.get('spotMarket') || undefined;
    const res = await fetchCoinDcxLiveAccount(env, session.sub, customFetchFn, { spotMarket });
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:order:${session.sub}`,
      maxAttempts: 25,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse(
        {
          ok: false,
          error: rl.unavailable
            ? 'Order rate-limiter temporarily unavailable. Please retry in a moment.'
            : 'Order rate limit reached. Please pause briefly before sending more orders.',
        },
        rl.unavailable ? 503 : 429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const integrityCheck = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/order',
    );
    if (!integrityCheck.ok) {
      return jsonResponse(
        { ok: false, error: integrityCheck.error || 'Device integrity check failed.' },
        integrityCheck.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const coindcxOrderBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, 'coindcx');
    if (coindcxOrderBlock) {
      return jsonResponse(coindcxOrderBlock.body, coindcxOrderBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      marketType?: CoinDcxMarketType;
      symbol?: string;
      pair?: string;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT';
      quantity?: number;
      price?: number;
      leverage?: number;
      marginCurrency?: CoinDcxMarginCurrency;
      marginMode?: CoinDcxMarginMode;
      slPrice?: number | string | null;
      tpPrice?: number | string | null;
      clientOrderId?: string;
    }>(request);
    if (!body) {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const rawMkt = String(body.marketType ?? '').trim().toUpperCase();
    const rawSide = String(body.side ?? '').trim().toUpperCase();
    const rawOrderType = String(body.orderType ?? '').trim().toUpperCase();
    if (rawMkt !== 'SPOT' && rawMkt !== 'FUTURES') {
      return jsonResponse({ ok: false, error: 'Invalid marketType: must be SPOT or FUTURES.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    if (rawSide !== 'BUY' && rawSide !== 'SELL') {
      return jsonResponse({ ok: false, error: 'Invalid side: must be BUY or SELL.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    if (rawOrderType !== 'MARKET' && rawOrderType !== 'LIMIT') {
      return jsonResponse({ ok: false, error: 'Invalid orderType: must be MARKET or LIMIT.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    let validatedMarginCcy: CoinDcxMarginCurrency | undefined;
    if (body.marginCurrency !== undefined && body.marginCurrency !== null && String(body.marginCurrency).trim() !== '') {
      const ccyUp = String(body.marginCurrency).trim().toUpperCase();
      if (ccyUp !== 'INR' && ccyUp !== 'USDT') {
        return jsonResponse({ ok: false, error: 'Invalid marginCurrency: must be INR or USDT.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      validatedMarginCcy = ccyUp;
    }
    let validatedMarginMode: CoinDcxMarginMode | undefined;
    if (body.marginMode !== undefined && body.marginMode !== null && String(body.marginMode).trim() !== '') {
      const mmLow = String(body.marginMode).trim().toLowerCase();
      if (mmLow !== 'isolated' && mmLow !== 'crossed' && mmLow !== 'cross') {
        return jsonResponse({ ok: false, error: 'Invalid marginMode: must be isolated or crossed.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      validatedMarginMode = mmLow === 'isolated' ? 'isolated' : 'crossed';
    }
    let parsedSl: number | null = null;
    if (body.slPrice !== undefined && body.slPrice !== null && String(body.slPrice).trim() !== '') {
      const n = Number(body.slPrice);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid slPrice: must be a positive number.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      parsedSl = n;
    }
    let parsedTp: number | null = null;
    if (body.tpPrice !== undefined && body.tpPrice !== null && String(body.tpPrice).trim() !== '') {
      const n = Number(body.tpPrice);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid tpPrice: must be a positive number.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      parsedTp = n;
    }
    const res = await placeCoinDcxLiveOrder(
      env,
      session.sub,
      {
        marketType: rawMkt,
        symbol: String(body.symbol || ''),
        pair: body.pair,
        side: rawSide,
        orderType: rawOrderType,
        quantity: Number(body.quantity ?? 0),
        price: body.price !== undefined ? Number(body.price) : undefined,
        leverage: body.leverage !== undefined ? Number(body.leverage) : undefined,
        marginCurrency: validatedMarginCcy,
        marginMode: validatedMarginMode,
        slPrice: parsedSl,
        tpPrice: parsedTp,
        clientOrderId: body.clientOrderId,
      },
      fetchFn,
      {
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      },
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/position/exit' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    // Separate higher-burst risk-reducing bucket so emergency exits are never blocked by order bursts
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:risk_reduce:${session.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Position exit rate limit reached. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const coindcxExitBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, 'coindcx');
    if (coindcxExitBlock) {
      return jsonResponse(coindcxExitBlock.body, coindcxExitBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ positionId?: string }>(request);
    const res = await exitCoinDcxFuturesPosition(env, session.sub, String(body?.positionId || ''), fetchFn);
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_POSITION_EXIT',
        severity: 'info',
        summary: `Exited CoinDCX Futures position (${String(body?.positionId || '').slice(0, 12)})`,
        metadata: { positionId: String(body?.positionId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/position/tpsl' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:risk_reduce:${session.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'TP/SL rate limit reached. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const tpSlIntegrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/position/tpsl',
    );
    if (!tpSlIntegrity.ok) {
      return jsonResponse(
        { ok: false, error: tpSlIntegrity.error || 'Device integrity check failed.' },
        tpSlIntegrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const coindcxTpslBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, 'coindcx');
    if (coindcxTpslBlock) {
      return jsonResponse(coindcxTpslBlock.body, coindcxTpslBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{
      positionId?: string;
      pair?: string;
      slPrice?: number | string | null;
      tpPrice?: number | string | null;
    }>(request);
    if (!body) {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    let parsedSl: number | null = null;
    if (body.slPrice !== undefined && body.slPrice !== null && String(body.slPrice).trim() !== '') {
      const n = Number(body.slPrice);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid slPrice: must be a positive number.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      parsedSl = n;
    }
    let parsedTp: number | null = null;
    if (body.tpPrice !== undefined && body.tpPrice !== null && String(body.tpPrice).trim() !== '') {
      const n = Number(body.tpPrice);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid tpPrice: must be a positive number.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      parsedTp = n;
    }
    const res = await setCoinDcxFuturesPositionTpSl(
      env,
      session.sub,
      {
        positionId: String(body.positionId || ''),
        pair: typeof body.pair === 'string' ? body.pair : undefined,
        slPrice: parsedSl,
        tpPrice: parsedTp,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_TPSL_UPDATED',
        severity: 'info',
        summary: `Updated CoinDCX TP/SL on ${body.pair || body.positionId} (SL: ${parsedSl ?? '—'}, TP: ${parsedTp ?? '—'})`,
        metadata: { positionId: String(body.positionId || ''), pair: body.pair || null, slPrice: parsedSl, tpPrice: parsedTp },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/order/cancel' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:risk_reduce:${session.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Order cancel rate limit reached. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const cancelIntegrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/order/cancel',
    );
    if (!cancelIntegrity.ok) {
      return jsonResponse(
        { ok: false, error: cancelIntegrity.error || 'Device integrity check failed.' },
        cancelIntegrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const coindcxCancelBlock = await checkBrokerTradingPurposeAllowed(env, session.sub, 'coindcx');
    if (coindcxCancelBlock) {
      return jsonResponse(coindcxCancelBlock.body, coindcxCancelBlock.status, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ orderId?: string; marketType?: CoinDcxMarketType }>(request);
    const cancelMktRaw = String(body?.marketType ?? 'FUTURES').trim().toUpperCase();
    if (cancelMktRaw !== 'SPOT' && cancelMktRaw !== 'FUTURES') {
      return jsonResponse({ ok: false, error: 'Invalid marketType: must be SPOT or FUTURES.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await cancelCoinDcxLiveOrder(
      env,
      session.sub,
      { orderId: String(body?.orderId || ''), marketType: cancelMktRaw },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_ORDER_CANCELLED',
        severity: 'info',
        summary: `Cancelled CoinDCX ${cancelMktRaw} order (${String(body?.orderId || '').slice(0, 12)})`,
        metadata: { orderId: String(body?.orderId || ''), marketType: cancelMktRaw },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9d. Tier 2 Security: Single-Use Play Integrity Challenge Nonce
  if (pathname === '/api/security/integrity/nonce' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const ipHash = await getHashedClientIp(request);
    const [userRl, ipRl] = await Promise.all([
      checkSlidingWindowRateLimit(env, {
        bucketKey: `security:integrity_nonce:u:${session.sub}`,
        maxAttempts: 15,
        windowMs: 60 * 1000,
        blockMs: 60 * 1000,
        failClosed: true,
      }),
      checkSlidingWindowRateLimit(env, {
        bucketKey: `security:integrity_nonce:ip:${ipHash}`,
        maxAttempts: 30,
        windowMs: 60 * 1000,
        blockMs: 60 * 1000,
        failClosed: true,
      }),
    ]);
    if (!userRl.allowed || !ipRl.allowed) {
      const unavailable = Boolean(userRl.unavailable || ipRl.unavailable);
      return jsonResponse(
        {
          ok: false,
          error: unavailable
            ? 'Integrity challenge service temporarily unavailable.'
            : 'Too many integrity challenge requests. Please wait briefly.',
        },
        unavailable ? 503 : 429,
        cors,
        {
          'Cache-Control': 'no-store',
          'Retry-After': String(Math.max(userRl.retryAfterSec, ipRl.retryAfterSec, 1)),
        },
      );
    }
    const body = await readJsonBody<{ purpose?: string }>(request).catch(() => null);
    try {
      const challenge = await issueIntegrityChallengeNonce(
        env,
        session.sub,
        getJwtSecret(env),
        Date.now(),
        body?.purpose || 'any',
      );
      return jsonResponse(
        {
          ok: true,
          nonce: challenge.nonce,
          expiresAtMs: challenge.expiresAtMs,
          purpose: challenge.purpose,
          playIntegrityEnabled: String(env.PLAY_INTEGRITY_ENABLED || '').trim().toLowerCase() === 'true',
          cloudProjectNumber: (env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER || '').trim() || null,
        },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    } catch {
      return jsonResponse(
        { ok: false, error: 'Integrity challenge service temporarily unavailable.' },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  // 9e. Tier 3 Security: Per-User Trading Risk Caps, Kill Switch & Immutable Audit Log
  if (pathname === '/api/security/risk-caps' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    try {
      const caps = await getUserTradingRiskCaps(env, session.sub);
      return jsonResponse({ ok: true, caps }, 200, cors, { 'Cache-Control': 'no-store' });
    } catch {
      return jsonResponse(
        { ok: false, error: 'Trading risk controls are temporarily unavailable. Please retry.' },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }
  if (pathname === '/api/security/risk-caps' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `security:risk_caps:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many risk-cap updates. Please pause briefly.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const integrityCheck = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/security/risk-caps',
    );
    if (!integrityCheck.ok) {
      return jsonResponse(
        { ok: false, error: integrityCheck.error || 'Device integrity check failed.' },
        integrityCheck.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<UpdateRiskCapsInput>(request);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const out = await updateUserTradingRiskCaps(env, session.sub, body, {
      ipHash: await getHashedClientIp(request),
      deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
    });
    return jsonResponse(out.body, out.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/security/audit-log' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `security:audit_log:${session.sub}`,
      maxAttempts: 30,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many audit log requests. Please pause briefly.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const limit = Number(url.searchParams.get('limit') || '30');
    const audit = await listSecurityAuditEvents(env, session.sub, limit);
    return jsonResponse(audit, audit.ok ? 200 : 503, cors, { 'Cache-Control': 'no-store' });
  }

  // 10. Unified Multi-Platform Latest Release Metadata (Web + Windows Desktop + Android APK)
  // Rate-limit-proof (GitHub API -> zero-limit releases.atom + HEAD probe -> D1 monotonic snapshot)
  if (pathname === '/api/app/latest-release' && request.method === 'GET') {
    const platform = url.searchParams.get('platform');
    const resolved = await resolveLatestReleasePayload(env, fetchFn, {
      owner: 'tradingiceberg',
      repo: 'tradingiceberg',
      platform,
    });
    let responsePayload = resolved.payload;
    if (
      resolved.status === 200 &&
      resolved.payload.ok &&
      (platform || '').trim().toLowerCase() === 'android' &&
      (url.hostname.toLowerCase() === 'insiderview-cloud-sync.insiderview-app.workers.dev' ||
        url.hostname.toLowerCase().startsWith('tradingiceberg-cloud-sync.')) &&
      (resolved.payload.android?.downloadUrl?.startsWith('https://github.com/tradingiceberg/tradingiceberg/releases/download/') ||
        resolved.payload.android?.downloadUrl?.startsWith('https://github.com/ibsvishal16/insiderview/releases/download/'))
    ) {
      const tag = resolved.payload.tagName;
      const version = tag.replace(/^v/i, '').trim();
      const allowedApkNames = new Set([
        `TradingIceberg-Mobile-${version}.apk`,
        `TradingIceberg-Mobile-${version}-debug.apk`,
        `Insiderview-Mobile-${version}.apk`,
      ]);
      const matchedApkName = resolved.payload.android.fileName;
      if (
        /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/i.test(tag) &&
        tag.length <= 64 &&
        allowedApkNames.has(matchedApkName)
      ) {
        // Serve zero-redirect same-origin Worker download URLs on production Workers host so older APKs
        // (beta.40/beta.41) whose native allowlist tripped on signed CDN `%2F` query strings can
        // still self-update 1-tap cleanly, while still enforcing SHA-256 + signing-cert pins.
        responsePayload = {
          ...resolved.payload,
          android: {
            ...resolved.payload.android,
            downloadUrl: `${url.origin}/api/app/android-apk?tag=${tag}&file=${matchedApkName}`,
            sha256Url: resolved.payload.android.sha256Url
              ? `${url.origin}/api/app/android-sha256?tag=${tag}&asset=SHA256SUMS.txt`
              : null,
          },
        };
      }
    }
    const androidMeta = responsePayload.ok ? responsePayload.android : null;
    const missingSha = Boolean(androidMeta?.sha256Url && !androidMeta?.sha256);
    return jsonResponse(
      responsePayload,
      resolved.status,
      cors,
      {
        'Cache-Control':
          resolved.status === 200
            ? missingSha
              ? 'public, max-age=5, s-maxage=5'
              : 'public, max-age=30, s-maxage=30'
            : 'no-store',
      },
    );
  }

  // 10b. Zero-redirect signed Android release APK & checksum manifest relay (official tag-locked release files only)
  if ((pathname === '/api/app/android-apk' || pathname === '/api/app/android-sha256') && request.method === 'GET') {
    const tag = (url.searchParams.get('tag') || '').trim();
    if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/i.test(tag) || tag.length > 64) {
      return jsonResponse({ ok: false, error: 'Invalid release tag.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const version = tag.replace(/^v/i, '').trim();
    const defaultApkName = `TradingIceberg-Mobile-${version}.apk`;
    const allowedApkNames = new Set([
      defaultApkName,
      `TradingIceberg-Mobile-${version}-debug.apk`,
      `Insiderview-Mobile-${version}.apk`,
    ]);
    const requestedFile = (url.searchParams.get('file') || defaultApkName).trim();
    if (pathname === '/api/app/android-apk' && !allowedApkNames.has(requestedFile)) {
      return jsonResponse({ ok: false, error: 'Invalid APK filename.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const ipHash = await getHashedClientIp(request);
    const dlRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `release:asset:${ipHash}`,
      maxAttempts: 40,
      windowMs: 10 * 60 * 1000,
      blockMs: 10 * 60 * 1000,
    });
    if (!dlRl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many download requests. Please retry shortly.' }, 429, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const assetName = pathname === '/api/app/android-apk' ? requestedFile : 'SHA256SUMS.txt';
    const upstreamUrl = `https://github.com/tradingiceberg/tradingiceberg/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
    const upstreamRes = await fetchTrustedGithubAssetResponse(fetchFn, upstreamUrl, 'tradingiceberg', 'tradingiceberg', {
      accept: pathname === '/api/app/android-apk' ? 'application/vnd.android.package-archive, */*' : 'text/plain, */*',
      timeoutMs: 15_000,
    });
    if (!upstreamRes || !upstreamRes.ok) {
      return jsonResponse(
        { ok: false, error: 'Release asset unavailable.' },
        upstreamRes?.status === 404 ? 404 : 502,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (pathname === '/api/app/android-sha256') {
      const cl = Number(upstreamRes.headers.get('content-length') || 0);
      if (Number.isFinite(cl) && cl > 64 * 1024) {
        return jsonResponse({ ok: false, error: 'Checksum manifest exceeds size limit.' }, 502, cors, {
          'Cache-Control': 'no-store',
        });
      }
      const text = await upstreamRes.text();
      if (text.length > 64 * 1024) {
        return jsonResponse({ ok: false, error: 'Checksum manifest exceeds size limit.' }, 502, cors, {
          'Cache-Control': 'no-store',
        });
      }
      return new Response(text, {
        status: 200,
        headers: {
          ...cors,
          ...SECURITY_RESPONSE_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=300, s-maxage=300',
        },
      });
    }

    const clRaw = upstreamRes.headers.get('content-length');
    const clNum = clRaw ? Number(clRaw) : 0;
    if (clNum > 80 * 1024 * 1024) {
      return jsonResponse({ ok: false, error: 'APK exceeds maximum allowed size.' }, 502, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const headers: Record<string, string> = {
      ...cors,
      ...SECURITY_RESPONSE_HEADERS,
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': `attachment; filename="${requestedFile}"`,
      'Cache-Control': 'public, max-age=300, s-maxage=300',
    };
    if (clRaw && Number.isFinite(clNum) && clNum > 0) {
      headers['Content-Length'] = clRaw;
    }
    return new Response(upstreamRes.body, {
      status: 200,
      headers,
    });
  }

  // 10c. Direct 1-click installer download endpoints for website & mobile browsers
  // Never redirects to GitHub's HTML releases page; always serves/redirects to the verified binary asset.
  if (
    (pathname === '/api/app/download/android' || pathname === '/api/app/download/windows') &&
    (request.method === 'GET' || request.method === 'HEAD')
  ) {
    const targetPlatform = pathname === '/api/app/download/android' ? 'android' : 'windows';
    const ipHash = await getHashedClientIp(request);
    const dlRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `release:asset:${ipHash}`,
      maxAttempts: 40,
      windowMs: 10 * 60 * 1000,
      blockMs: 10 * 60 * 1000,
    });
    if (!dlRl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many download requests. Please retry shortly.' }, 429, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const resolved = await resolveLatestReleasePayload(env, fetchFn, {
      owner: 'tradingiceberg',
      repo: 'tradingiceberg',
      platform: targetPlatform,
    });
    if (resolved.status !== 200 || !resolved.payload.ok) {
      return jsonResponse(
        { ok: false, error: 'Latest release binary currently unavailable.' },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (targetPlatform === 'windows') {
      const win = resolved.payload.windows;
      if (!win?.downloadUrl || !isTrustedGithubAssetUrl(win.downloadUrl, 'tradingiceberg', 'tradingiceberg', false)) {
        return jsonResponse({ ok: false, error: 'Windows installer asset unavailable.' }, 404, cors, {
          'Cache-Control': 'no-store',
        });
      }
      return new Response(null, {
        status: 302,
        headers: {
          ...cors,
          ...SECURITY_RESPONSE_HEADERS,
          Location: win.downloadUrl,
          'X-TradingIceberg-Version': resolved.payload.version,
          'Cache-Control': 'no-store',
        },
      });
    }

    const android = resolved.payload.android;
    if (!android?.downloadUrl || !isTrustedGithubAssetUrl(android.downloadUrl, 'tradingiceberg', 'tradingiceberg', false)) {
      return jsonResponse({ ok: false, error: 'Android APK asset unavailable.' }, 404, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const rawName = (android.fileName || '').split(/[\\/]/).pop() || '';
    const safeFileName = /^[A-Za-z0-9._-]+\.apk$/i.test(rawName)
      ? rawName
      : `TradingIceberg-Mobile-${resolved.payload.version}.apk`;

    const isHead = request.method === 'HEAD';
    const upstreamRes = await fetchTrustedGithubAssetResponse(
      fetchFn,
      android.downloadUrl,
      'tradingiceberg',
      'tradingiceberg',
      {
        accept: 'application/vnd.android.package-archive, */*',
        timeoutMs: 15_000,
        method: isHead ? 'HEAD' : 'GET',
      },
    );
    if (!upstreamRes || !upstreamRes.ok) {
      return new Response(null, {
        status: 302,
        headers: {
          ...cors,
          ...SECURITY_RESPONSE_HEADERS,
          Location: android.downloadUrl,
          'X-TradingIceberg-Version': resolved.payload.version,
          'Cache-Control': 'no-store',
        },
      });
    }
    const clRaw = upstreamRes.headers.get('content-length');
    const clNum = clRaw ? Number(clRaw) : 0;
    if (clNum > 80 * 1024 * 1024) {
      await upstreamRes.body?.cancel?.().catch(() => {});
      return new Response(null, {
        status: 302,
        headers: {
          ...cors,
          ...SECURITY_RESPONSE_HEADERS,
          Location: android.downloadUrl,
          'X-TradingIceberg-Version': resolved.payload.version,
          'Cache-Control': 'no-store',
        },
      });
    }
    const headers: Record<string, string> = {
      ...cors,
      ...SECURITY_RESPONSE_HEADERS,
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': `attachment; filename="${safeFileName}"`,
      'X-TradingIceberg-Version': resolved.payload.version,
      'Cache-Control': 'public, max-age=60, s-maxage=60',
    };
    if (clRaw && Number.isFinite(clNum) && clNum > 0) {
      headers['Content-Length'] = clRaw;
    }
    if (isHead) {
      await upstreamRes.body?.cancel?.().catch(() => {});
      return new Response(null, { status: 200, headers });
    }
    return new Response(upstreamRes.body, {
      status: 200,
      headers,
    });
  }

  // Per-User Isolated 30-Day Cloud Tick Archive (Public Global Crypto Venues Only)
  // Strict compliance: Indian exchange/broker feeds (NSE/BSE/MCX/FYERS/Zerodha/Dhan/Upstox/etc.),
  // Forex/MT5/Exness/cTrader, and SIM:* feeds are NEVER stored in or served from central cloud D1.
  const ARCHIVE_NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store, max-age=0' };
  const ARCHIVE_DISALLOWED_INSTRUMENT_ERROR =
    'Cloud tick archive is restricted to public global crypto venues; Indian exchange, Forex/MT5, and simulated feeds stay strictly local.';

  if (pathname === '/api/archive/whales' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse(
        { ok: false, error: 'Authentication required to read your whale archive.' },
        401,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const readRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `archive:whales:get:${claims.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!readRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Archive read rate limit exceeded.' },
        429,
        cors,
        { ...ARCHIVE_NO_STORE_HEADERS, 'Retry-After': String(readRl.retryAfterSec) },
      );
    }
    const instrumentId = (url.searchParams.get('instrumentId') || '').trim();
    if (!instrumentId) {
      return jsonResponse(
        { ok: false, error: 'Missing instrumentId query parameter.' },
        400,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    if (!isCloudArchiveAllowedInstrument(instrumentId)) {
      return jsonResponse(
        {
          ok: false,
          code: 'ARCHIVE_INSTRUMENT_NOT_ALLOWED',
          error: ARCHIVE_DISALLOWED_INSTRUMENT_ERROR,
        },
        403,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const whaleEnt = await getEffectiveUserEntitlement(env, {
      userId: claims.sub,
      isAdmin: isCentralHubAdmin(env, claims),
    });
    if (!whaleEnt.features.bigTradeBubbles) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'PRO',
          error: 'Big Trade Bubbles archive requires a Pro plan.',
        },
        403,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const startTimeMsParam = Number(url.searchParams.get('startTimeMs') || '0');
    const endTimeMsParam = Number(url.searchParams.get('endTimeMs') || '0');
    const minNotionalParam = Number(url.searchParams.get('minNotionalValue') || '0');
    const limitParam = Number(url.searchParams.get('limit') || '200');
    const rawSide = (url.searchParams.get('side') || '').trim().toUpperCase();
    const side = rawSide === 'BUY' || rawSide === 'SELL' ? rawSide : undefined;

    const result = await queryCloudWhaleArchive(env.DB, {
      userId: claims.sub,
      instrumentId,
      startTimeMs: Number.isFinite(startTimeMsParam) && startTimeMsParam > 0 ? startTimeMsParam : undefined,
      endTimeMs: Number.isFinite(endTimeMsParam) && endTimeMsParam > 0 ? endTimeMsParam : undefined,
      minNotionalValue: Number.isFinite(minNotionalParam) && minNotionalParam > 0 ? minNotionalParam : undefined,
      side,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 200,
    });

    return jsonResponse({ ok: true, ...result }, 200, cors, ARCHIVE_NO_STORE_HEADERS);
  }

  if (pathname === '/api/archive/whales' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse(
        { ok: false, error: 'Authentication required to archive whale ticks.' },
        401,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const whalePostEnt = await getEffectiveUserEntitlement(env, {
      userId: claims.sub,
      isAdmin: isCentralHubAdmin(env, claims),
    });
    if (!whalePostEnt.features.bigTradeBubbles) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'PRO',
          error: 'Big Trade Bubbles archive requires a Pro plan.',
        },
        403,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `archive:whales:${claims.sub}`,
      maxAttempts: 30,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Archive write rate limit exceeded.' },
        429,
        cors,
        { ...ARCHIVE_NO_STORE_HEADERS, 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const rawWhaleBody = await readBoundedText(request, 48 * 1024);
    if (rawWhaleBody === null) {
      return jsonResponse(
        { ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'Whale archive payload exceeds 48 KB limit.' },
        413,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    let body: { events?: unknown[] } | null = null;
    try {
      body = rawWhaleBody.trim() ? (JSON.parse(rawWhaleBody) as { events?: unknown[] }) : null;
    } catch {
      body = null;
    }
    if (!body || !Array.isArray(body.events)) {
      return jsonResponse(
        { ok: false, error: 'Expected JSON body with events array.' },
        400,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const hasDisallowedWhale = body.events.some((ev) => {
      if (!ev || typeof ev !== 'object') return false;
      const rec = ev as Record<string, unknown>;
      const inst = String(rec.instrumentId || '').trim();
      const prov = rec.provider !== undefined ? String(rec.provider) : undefined;
      return !isCloudArchiveAllowedInstrument(inst, prov);
    });
    if (hasDisallowedWhale) {
      return jsonResponse(
        {
          ok: false,
          code: 'ARCHIVE_INSTRUMENT_NOT_ALLOWED',
          error: ARCHIVE_DISALLOWED_INSTRUMENT_ERROR,
        },
        403,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const result = await upsertCloudWhaleArchive(env.DB, body.events, Date.now(), claims.sub);
    return jsonResponse(
      { ok: true, ...result, retentionDays: TICK_ARCHIVE_RETENTION_DAYS },
      200,
      cors,
      ARCHIVE_NO_STORE_HEADERS,
    );
  }

  if (pathname === '/api/archive/footprint' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse(
        { ok: false, error: 'Authentication required to read your footprint archive.' },
        401,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const readRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `archive:footprint:get:${claims.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!readRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Archive read rate limit exceeded.' },
        429,
        cors,
        { ...ARCHIVE_NO_STORE_HEADERS, 'Retry-After': String(readRl.retryAfterSec) },
      );
    }
    const instrumentId = (url.searchParams.get('instrumentId') || '').trim();
    if (!instrumentId) {
      return jsonResponse(
        { ok: false, error: 'Missing instrumentId query parameter.' },
        400,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    if (!isCloudArchiveAllowedInstrument(instrumentId)) {
      return jsonResponse(
        {
          ok: false,
          code: 'ARCHIVE_INSTRUMENT_NOT_ALLOWED',
          error: ARCHIVE_DISALLOWED_INSTRUMENT_ERROR,
        },
        403,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const fpEnt = await getEffectiveUserEntitlement(env, {
      userId: claims.sub,
      isAdmin: isCentralHubAdmin(env, claims),
    });
    if (!fpEnt.features.footprint || !fpEnt.features.footprintAllMarkets) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'PRO',
          error: 'Global Crypto Cloud Footprint archive requires a Pro plan.',
        },
        403,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const timeframe = normalizeArchiveTimeframe(url.searchParams.get('timeframe') || '1m');
    if (!timeframe) {
      return jsonResponse(
        { ok: false, error: 'Unsupported footprint archive timeframe.' },
        400,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const startTimeMsParam = Number(url.searchParams.get('startTimeMs') || '0');
    const endTimeMsParam = Number(url.searchParams.get('endTimeMs') || '0');
    const limitParam = Number(url.searchParams.get('limit') || '250');

    const result = await queryCloudFootprintArchive(env.DB, {
      userId: claims.sub,
      instrumentId,
      timeframe,
      startTimeMs: Number.isFinite(startTimeMsParam) && startTimeMsParam > 0 ? startTimeMsParam : undefined,
      endTimeMs: Number.isFinite(endTimeMsParam) && endTimeMsParam > 0 ? endTimeMsParam : undefined,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 250,
    });

    return jsonResponse({ ok: true, ...result }, 200, cors, ARCHIVE_NO_STORE_HEADERS);
  }

  if (pathname === '/api/archive/footprint' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse(
        { ok: false, error: 'Authentication required to archive footprint bars.' },
        401,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const fpPostEnt = await getEffectiveUserEntitlement(env, {
      userId: claims.sub,
      isAdmin: isCentralHubAdmin(env, claims),
    });
    if (!fpPostEnt.features.footprint || !fpPostEnt.features.footprintAllMarkets) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'PRO',
          error: 'Global Crypto Cloud Footprint archive requires a Pro plan.',
        },
        403,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `archive:footprint:${claims.sub}`,
      maxAttempts: 30,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Archive write rate limit exceeded.' },
        429,
        cors,
        { ...ARCHIVE_NO_STORE_HEADERS, 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const rawFpBody = await readBoundedText(request, 220 * 1024);
    if (rawFpBody === null) {
      return jsonResponse(
        { ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'Footprint archive payload exceeds 220 KB limit.' },
        413,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    let body: { bars?: unknown[] } | null = null;
    try {
      body = rawFpBody.trim() ? (JSON.parse(rawFpBody) as { bars?: unknown[] }) : null;
    } catch {
      body = null;
    }
    if (!body || !Array.isArray(body.bars)) {
      return jsonResponse(
        { ok: false, error: 'Expected JSON body with bars array.' },
        400,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const hasDisallowedBar = body.bars.some((b) => {
      if (!b || typeof b !== 'object') return false;
      const rec = b as Record<string, unknown>;
      const inst = String(rec.instrumentId || '').trim();
      const prov = rec.provider !== undefined ? String(rec.provider) : undefined;
      return !isCloudArchiveAllowedInstrument(inst, prov);
    });
    if (hasDisallowedBar) {
      return jsonResponse(
        {
          ok: false,
          code: 'ARCHIVE_INSTRUMENT_NOT_ALLOWED',
          error: ARCHIVE_DISALLOWED_INSTRUMENT_ERROR,
        },
        403,
        cors,
        ARCHIVE_NO_STORE_HEADERS,
      );
    }
    const result = await upsertCloudFootprintArchive(env.DB, body.bars, Date.now(), claims.sub);
    return jsonResponse(
      { ok: true, ...result, retentionDays: TICK_ARCHIVE_RETENTION_DAYS },
      200,
      cors,
      ARCHIVE_NO_STORE_HEADERS,
    );
  }

  // =========================================================================
  // Isolated Market-Tape-Only Cloudflare Workers AI + 5-Layer Security Guard
  // =========================================================================
  if (pathname === '/api/ai/quota' && request.method === 'GET') {
    const hasBearer = Boolean(extractBearerToken(request));
    const claims = await authenticateRequest(request, env);
    if (hasBearer && !claims) {
      return jsonResponse(
        { ok: false, code: 'AUTH_TOKEN_INVALID', error: 'Session expired. Please sign in again.' },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const ipHash = await getHashedClientIp(request);
    const subjectKey = claims ? `user:${claims.sub}` : `ip:${ipHash}`;
    const quotaRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:quota:${subjectKey}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!quotaRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many quota checks. Please wait a moment.' },
        429,
        cors,
        { 'Retry-After': String(quotaRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }
    const explicitFreeLimitRaw = (env.AI_DAILY_FREE_LIMIT || '').trim();
    const baseAiLimit = resolveDailyFreeAiLimit(env.AI_DAILY_FREE_LIMIT);
    let quotaLimit = Math.min(3, baseAiLimit);
    let quotaPeriod: 'daily' | 'monthly' = 'daily';
    if (claims?.sub) {
      quotaPeriod = 'monthly';
      const ent = await getEffectiveUserEntitlement(env, {
        userId: claims.sub,
        isAdmin: isCentralHubAdmin(env, claims),
      }).catch(() => null);
      const tierMonthly = ent?.limits?.monthlyAiScans ?? 10;
      quotaLimit =
        !isLicensePermissiveMode(env) && explicitFreeLimitRaw && (!ent || ent.effectiveTier === 'FREE')
          ? Math.min(tierMonthly, baseAiLimit)
          : tierMonthly;
    }
    const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, quotaLimit, Date.now(), quotaPeriod);
    return jsonResponse(
      { ok: true, aiAvailable: Boolean(env.AI), quota },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  if (pathname === '/api/ai/tape' && request.method === 'POST') {
    const hasBearer = Boolean(extractBearerToken(request));
    const claims = await authenticateRequest(request, env);
    if (hasBearer && !claims) {
      return jsonResponse(
        { ok: false, code: 'AUTH_TOKEN_INVALID', error: 'Session expired. Please sign in again.' },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const ipHash = await getHashedClientIp(request);
    const subjectKey = claims ? `user:${claims.sub}` : `ip:${ipHash}`;
    const explicitFreeLimitRaw = (env.AI_DAILY_FREE_LIMIT || '').trim();
    const baseAiLimit = resolveDailyFreeAiLimit(env.AI_DAILY_FREE_LIMIT);
    let quotaLimit = Math.min(3, baseAiLimit);
    let quotaPeriod: 'daily' | 'monthly' = 'daily';
    if (claims?.sub) {
      quotaPeriod = 'monthly';
      const ent = await getEffectiveUserEntitlement(env, {
        userId: claims.sub,
        isAdmin: isCentralHubAdmin(env, claims),
      }).catch(() => null);
      const tierMonthly = ent?.limits?.monthlyAiScans ?? 10;
      quotaLimit =
        !isLicensePermissiveMode(env) && explicitFreeLimitRaw && (!ent || ent.effectiveTier === 'FREE')
          ? Math.min(tierMonthly, baseAiLimit)
          : tierMonthly;
    }

    // Burst rate limit protection against automated spam (fail-closed on D1 errors)
    const burstRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:tape:burst:${subjectKey}`,
      maxAttempts: 12,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!burstRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many AI requests. Please wait a few seconds.' },
        429,
        cors,
        { 'Retry-After': String(burstRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }

    // Bounded body read (24 KB max) prevents oversized payload memory DoS
    const rawBodyText = await readBoundedText(request, 24 * 1024);
    if (rawBodyText === null) {
      return jsonResponse({ ok: false, error: 'Payload too large (max 24 KB).' }, 413, cors, {
        'Cache-Control': 'no-store',
      });
    }
    type TapeReqBody = {
      message?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      tapeSnapshot?: unknown;
      depth?: 'fast' | 'deep';
    };
    let body: TapeReqBody | null = null;
    try {
      body = JSON.parse(rawBodyText) as TapeReqBody;
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid JSON body.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const rawMessage = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!rawMessage) {
      return jsonResponse({ ok: false, error: 'Missing message field.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const safeMessage = rawMessage.slice(0, MAX_AI_MESSAGE_CHARS);

    // Layer 2: Pre-LLM Deterministic Security Firewall (checks current message, prior USER turns ONLY
    // so assistant security refusals / offline docs never poison the session, cross-turn split strings,
    // AND all raw tapeSnapshot text fields; 0 AI neurons & 0 quota consumed!)
    const recentHistoryTexts = Array.isArray(body?.history)
      ? body.history
          .slice(-6)
          .filter((h) => h && h.role === 'user' && typeof h.text === 'string')
          .slice(-4)
          .map((h) => h.text)
          .filter(Boolean)
      : [];
    const fw = inspectSecurityFirewall(safeMessage);
    const historyAttack = !fw.blocked
      ? recentHistoryTexts.map((t) => inspectSecurityFirewall(t)).find((r) => r.blocked)
      : undefined;
    const crossTurnAttack =
      !fw.blocked && !historyAttack?.blocked && recentHistoryTexts.length > 0
        ? inspectSecurityFirewall(`${recentHistoryTexts.join(' ')} ${safeMessage}`)
        : undefined;
    const tapeAttack =
      !fw.blocked && !historyAttack?.blocked && !crossTurnAttack?.blocked
        ? inspectTapeSnapshotSecurity(body?.tapeSnapshot)
        : undefined;
    const effectiveFw = fw.blocked
      ? fw
      : historyAttack?.blocked
        ? historyAttack
        : crossTurnAttack?.blocked
          ? crossTurnAttack
          : tapeAttack;
    if (effectiveFw?.blocked) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, quotaLimit, Date.now(), quotaPeriod);
      return jsonResponse(
        {
          ok: true,
          blockedBySecurity: true,
          securityCategory: effectiveFw.category,
          reply: effectiveFw.refusalText || SECURITY_REFUSAL_REPLY,
          quota,
        },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (!env.AI) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, quotaLimit, Date.now(), quotaPeriod);
      return jsonResponse(
        {
          ok: false,
          aiUnavailable: true,
          error: 'Cloudflare Workers AI binding is not configured on this edge node yet.',
          quota,
        },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    // Layer 5: Tamper-Proof Server-Side Monthly Plan Quota + Paid Wallet Credits Check
    const tapeDepth = body?.depth === 'deep' ? 'deep' : 'fast';
    const budget = await consumeAiQuotaOrCredit(
      env.DB,
      subjectKey,
      claims?.sub ?? null,
      quotaLimit,
      Date.now(),
      tapeDepth === 'deep' ? 'tape_ai_deep' : 'tape_ai_chat',
      quotaPeriod,
    );
    if (budget.storageError) {
      return jsonResponse(
        {
          ok: false,
          error: 'AI quota service temporarily unavailable. Please try again.',
          quota: budget.quota,
        },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    if (!budget.allowed) {
      return jsonResponse(
        {
          ok: false,
          quotaExceeded: true,
          error:
            quotaPeriod === 'monthly'
              ? `Monthly AI scan limit (${budget.quota.monthlyLimit}/month) reached. Upgrade your plan or buy AI Credits to continue.`
              : `Preview AI limit (${budget.quota.dailyLimit}/day) reached. Sign in with your email for 15 free scans/month.`,
          quota: budget.quota,
        },
        402,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    // Layer 1 + 3 + 4: Strictly Isolated Workers AI (ONLY sanitized 6-channel Market Tape JSON)
    let aiRes: { ok: boolean; reply: string; modelUsed: string; redacted: boolean; error?: string };
    try {
      const sanitizedTape = sanitizeMarketTapeSnapshot(body?.tapeSnapshot);
      aiRes = await runIsolatedTapeAi({
        ai: env.AI,
        message: safeMessage,
        history: Array.isArray(body?.history) ? body.history : undefined,
        tapeSnapshot: sanitizedTape,
        depth: tapeDepth,
      });
    } catch (err) {
      aiRes = {
        ok: false,
        reply: '',
        modelUsed: 'workers-ai',
        redacted: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (!aiRes.ok) {
      console.error(
        JSON.stringify({
          event: 'tape_ai_upstream_failed',
          model: aiRes.modelUsed,
          reason: aiRes.error || 'unknown',
        }),
      );
      // Automatically refund reserved free message / paid credit on upstream Workers AI failure
      await refundAiQuotaOrCredit(
        env.DB,
        subjectKey,
        claims?.sub ?? null,
        budget.consumedFrom,
        quotaPeriod === 'monthly' ? budget.quota.monthUtc : budget.quota.dayUtc,
        Date.now(),
        quotaPeriod,
      );
      const refundedQuota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, quotaLimit, Date.now(), quotaPeriod);
      return jsonResponse(
        {
          ok: false,
          error: 'Market Tape AI is temporarily unavailable. Please try again.',
          quota: refundedQuota,
        },
        502,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    return jsonResponse(
      {
        ok: true,
        reply: aiRes.reply,
        modelUsed: aiRes.modelUsed,
        consumedFrom: budget.consumedFrom,
        redacted: aiRes.redacted,
        quota: budget.quota,
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // Isolated Cloudflare Qwen 2.5 Coder 32B Strategy Synthesizer (Free quota + 5-Layer Security)
  if (pathname === '/api/ai/strategy' && request.method === 'POST') {
    const hasBearer = Boolean(extractBearerToken(request));
    const claims = await authenticateRequest(request, env);
    if (!claims?.sub) {
      return jsonResponse(
        {
          ok: false,
          code: hasBearer ? 'AUTH_TOKEN_INVALID' : 'AUTH_REQUIRED',
          error: hasBearer ? 'Session expired. Please sign in again.' : 'Sign in with a Pro account to use AI Strategy Coder.',
        },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    // H1: Enforce Pro pythonStudio feature entitlement on /api/ai/strategy
    const stratEnt = await getEffectiveUserEntitlement(env, {
      userId: claims.sub,
      isAdmin: isCentralHubAdmin(env, claims),
    });
    if (!stratEnt.features.pythonStudio) {
      return jsonResponse(
        {
          ok: false,
          code: 'LICENSE_REQUIRED',
          requiredTier: 'PRO',
          error: 'Python Script Studio AI Strategy Coder requires a Pro plan.',
        },
        403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const subjectKey = `user:${claims.sub}`;
    const stratQuotaLimit = stratEnt.limits.monthlyAiScans;
    const stratQuotaPeriod: 'monthly' = 'monthly';

    const burstRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:strategy:burst:${subjectKey}`,
      maxAttempts: 4,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!burstRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many AI strategy requests. Please wait a few seconds.' },
        429,
        cors,
        { 'Retry-After': String(burstRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }

    const rawBodyText = await readBoundedText(request, 16 * 1024);
    if (rawBodyText === null) {
      return jsonResponse({ ok: false, error: 'Payload too large (max 16 KB).' }, 413, cors, {
        'Cache-Control': 'no-store',
      });
    }
    type StrategyReqBody = {
      prompt?: string;
      symbol?: string;
      timeframe?: string;
      avgAtrPct?: number;
      brokenCode?: string;
      errorHint?: string;
    };
    let body: StrategyReqBody | null = null;
    try {
      body = JSON.parse(rawBodyText) as StrategyReqBody;
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid JSON body.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const rawPrompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    if (!rawPrompt) {
      return jsonResponse({ ok: false, error: 'Missing prompt field.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const safePrompt = rawPrompt.slice(0, MAX_AI_MESSAGE_CHARS);
    const brokenCode = typeof body?.brokenCode === 'string' ? body.brokenCode.slice(0, 3000) : undefined;
    const errorHint = typeof body?.errorHint === 'string' ? body.errorHint.slice(0, 350) : undefined;

    // Layer 2: Pre-LLM Security Firewall on prompt, brokenCode, errorHint AND cross-field concatenation (0 neurons, 0 quota)
    const fwPrompt = inspectSecurityFirewall(safePrompt);
    const fwCode = !fwPrompt.blocked && brokenCode ? inspectSecurityFirewall(brokenCode) : { blocked: false, category: null };
    const fwErr = !fwPrompt.blocked && !fwCode.blocked && errorHint ? inspectSecurityFirewall(errorHint) : { blocked: false, category: null };
    const fwCombined =
      !fwPrompt.blocked && !fwCode.blocked && !fwErr.blocked && (brokenCode || errorHint)
        ? inspectSecurityFirewall(`${safePrompt} ${brokenCode || ''} ${errorHint || ''}`)
        : { blocked: false, category: null };
    const effectiveFw = fwPrompt.blocked
      ? fwPrompt
      : fwCode.blocked
        ? fwCode
        : fwErr.blocked
          ? fwErr
          : fwCombined;
    if (effectiveFw.blocked) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims.sub, stratQuotaLimit, Date.now(), stratQuotaPeriod);
      return jsonResponse(
        {
          ok: true,
          blockedBySecurity: true,
          securityCategory: effectiveFw.category,
          reply: effectiveFw.refusalText || SECURITY_REFUSAL_REPLY,
          quota,
        },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    // Domain gate: reject non-trading coding/prose abuse before consuming Neurons or quota
    if (!isValidStrategyCoderPrompt(safePrompt, brokenCode, errorHint)) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims.sub, stratQuotaLimit, Date.now(), stratQuotaPeriod);
      return jsonResponse(
        {
          ok: false,
          error: 'Please describe a trading strategy or technical indicator rule (e.g. VWAP, RSI, EMA, Bollinger, Supertrend).',
          quota,
        },
        400,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (!env.AI) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims.sub, stratQuotaLimit, Date.now(), stratQuotaPeriod);
      return jsonResponse(
        {
          ok: false,
          aiUnavailable: true,
          error: 'Cloudflare Workers AI binding is not configured on this edge node yet.',
          quota,
        },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    // Layer 5: Shared Tamper-Proof Server-Side Monthly Plan Quota + Paid Wallet
    const budget = await consumeAiQuotaOrCredit(
      env.DB,
      subjectKey,
      claims.sub,
      stratQuotaLimit,
      Date.now(),
      'strategy_coder_ai',
      stratQuotaPeriod,
    );
    if (budget.storageError) {
      return jsonResponse(
        { ok: false, error: 'AI quota service temporarily unavailable.', quota: budget.quota },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    if (!budget.allowed) {
      return jsonResponse(
        {
          ok: false,
          quotaExceeded: true,
          error: `Monthly AI scan limit (${budget.quota.monthlyLimit}/month) reached.`,
          quota: budget.quota,
        },
        402,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    let coderRes: {
      ok: boolean;
      code: string;
      modelUsed: string;
      redacted: boolean;
      failureKind?: 'upstream_error' | 'invalid_output' | 'redacted';
      error?: string;
    };
    try {
      coderRes = await runIsolatedStrategyCoderAi({
        ai: env.AI,
        prompt: safePrompt,
        symbol: typeof body?.symbol === 'string' ? body.symbol : 'CHART',
        timeframe: typeof body?.timeframe === 'string' ? body.timeframe : '15m',
        avgAtrPct: typeof body?.avgAtrPct === 'number' ? body.avgAtrPct : undefined,
        brokenCode,
        errorHint,
      });
    } catch (err) {
      coderRes = {
        ok: false,
        code: '',
        modelUsed: 'workers-ai-coder',
        redacted: false,
        failureKind: 'upstream_error',
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (coderRes.failureKind === 'redacted') {
      return jsonResponse(
        {
          ok: true,
          blockedBySecurity: true,
          securityCategory: 'output_redacted',
          reply: SECURITY_REFUSAL_REPLY,
          quota: budget.quota,
        },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (coderRes.failureKind === 'invalid_output') {
      return jsonResponse(
        {
          ok: false,
          error: coderRes.error || 'Could not synthesize valid TradingIceberg Python-DSL strategy code.',
          quota: budget.quota,
        },
        422,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (!coderRes.ok || !coderRes.code) {
      console.error(
        JSON.stringify({
          event: 'strategy_coder_ai_failed',
          model: coderRes.modelUsed,
          reason: coderRes.error || 'upstream_error',
        }),
      );
      // Refund ONLY on genuine upstream model outage/error (never on abuse/refusal!)
      await refundAiQuotaOrCredit(
        env.DB,
        subjectKey,
        claims.sub,
        budget.consumedFrom,
        budget.quota.monthUtc,
        Date.now(),
        stratQuotaPeriod,
      );
      const refundedQuota = await getAiQuotaStatus(env.DB, subjectKey, claims.sub, stratQuotaLimit, Date.now(), stratQuotaPeriod);
      return jsonResponse(
        {
          ok: false,
          error: 'Strategy Coder AI is temporarily unavailable. Please try again.',
          quota: refundedQuota,
        },
        502,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    return jsonResponse(
      {
        ok: true,
        code: coderRes.code,
        modelUsed: coderRes.modelUsed,
        consumedFrom: budget.consumedFrom,
        redacted: coderRes.redacted,
        quota: budget.quota,
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // Isolated Cloudflare Whisper Voice-to-Text for Hands-Free Trader Talk (Desktop/Web/Mobile)
  if (pathname === '/api/ai/transcribe' && request.method === 'POST') {
    const hasBearer = Boolean(extractBearerToken(request));
    const claims = await authenticateRequest(request, env);
    if (hasBearer && !claims) {
      return jsonResponse(
        { ok: false, code: 'AUTH_TOKEN_INVALID', error: 'Session expired. Please sign in again.' },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const ipHash = await getHashedClientIp(request);
    const subjectKey = claims ? `user:${claims.sub}` : `ip:${ipHash}`;

    const burstRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:voice:burst:${subjectKey}`,
      maxAttempts: 5,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!burstRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many voice requests. Please wait a few seconds.' },
        429,
        cors,
        { 'Retry-After': String(burstRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }

    const dailyVoiceRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:voice:daily:${subjectKey}`,
      maxAttempts: claims ? 30 : 12,
      windowMs: 24 * 60 * 60 * 1000,
      blockMs: 60 * 60 * 1000,
      failClosed: true,
    });
    if (!dailyVoiceRl.allowed) {
      return jsonResponse(
        {
          ok: false,
          quotaExceeded: true,
          error: 'Daily free voice transcription limit reached. Connect your Gemini API Key for direct voice talk.',
        },
        429,
        cors,
        { 'Retry-After': String(dailyVoiceRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }

    const rawBodyText = await readBoundedText(request, 1_000_000);
    if (rawBodyText === null) {
      return jsonResponse({ ok: false, error: 'Voice clip too large (max ~45 seconds / 700 KB).' }, 413, cors, {
        'Cache-Control': 'no-store',
      });
    }
    let body: { audioBase64?: string; audioMimeType?: string } | null = null;
    try {
      body = JSON.parse(rawBodyText) as { audioBase64?: string; audioMimeType?: string };
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid JSON body.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const rawAudio = typeof body?.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const cleanBase64 = rawAudio.replace(/^data:audio\/[^;]+;base64,/i, '').replace(/\s+/g, '');
    if (
      !cleanBase64 ||
      cleanBase64.length < 64 ||
      cleanBase64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)
    ) {
      return jsonResponse({ ok: false, error: 'Missing or invalid audioBase64 payload.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    // Validate audio container header magic bytes before spending Workers AI neurons
    let headerBytes = '';
    try {
      headerBytes = atob(cleanBase64.slice(0, 24));
    } catch {
      return jsonResponse({ ok: false, error: 'Malformed base64 audio payload.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const b0 = headerBytes.charCodeAt(0);
    const b1 = headerBytes.charCodeAt(1);
    const b2 = headerBytes.charCodeAt(2);
    const b3 = headerBytes.charCodeAt(3);
    const isValidAudioMagic =
      // WebM / Matroska (EBML: 1A 45 DF A3)
      (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3) ||
      // Ogg (OggS)
      headerBytes.startsWith('OggS') ||
      // WAV (RIFF)
      headerBytes.startsWith('RIFF') ||
      // FLAC (fLaC)
      headerBytes.startsWith('fLaC') ||
      // MP3 (ID3 or MPEG frame sync)
      headerBytes.startsWith('ID3') ||
      (b0 === 0xff && (b1 & 0xe0) === 0xe0) ||
      // MP4 / M4A (....ftyp)
      headerBytes.slice(4, 8) === 'ftyp';
    if (!isValidAudioMagic) {
      return jsonResponse({ ok: false, error: 'Unsupported audio container format.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    if (!env.AI) {
      return jsonResponse(
        { ok: false, aiUnavailable: true, error: 'Cloudflare Workers AI binding is not configured yet.' },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    try {
      let transcript = '';
      try {
        const res = (await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
          audio: cleanBase64,
          task: 'transcribe',
          vad_filter: true,
        })) as { text?: string } | null;
        transcript = typeof res?.text === 'string' ? res.text.trim() : '';
      } catch (turboErr) {
        const turboMsg = turboErr instanceof Error ? turboErr.message : String(turboErr);
        const isModelUnavailable = /not found|unavailable|unknown model|no such model|5006|5007/i.test(turboMsg);
        const estimatedDecodedBytes = Math.floor((cleanBase64.length * 3) / 4);
        if (!isModelUnavailable || estimatedDecodedBytes > 524_288) {
          throw turboErr;
        }
        // Fallback to standard Whisper ONLY when turbo model is unavailable on this POP and clip <= 512 KB
        const bin = atob(cleanBase64);
        const bytes = new Array<number>(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        const fallbackRes = (await env.AI.run('@cf/openai/whisper', {
          audio: bytes,
        })) as { text?: string } | null;
        transcript = typeof fallbackRes?.text === 'string' ? fallbackRes.text.trim() : '';
      }

      transcript = transcript.slice(0, MAX_AI_MESSAGE_CHARS).trim();
      if (!transcript) {
        return jsonResponse(
          { ok: false, error: 'Could not detect clear speech. Please try speaking again.' },
          422,
          cors,
          { 'Cache-Control': 'no-store' },
        );
      }

      // Layer 2: Run the exact same Security Firewall on voice transcripts
      const fw = inspectSecurityFirewall(transcript);
      if (fw.blocked) {
        return jsonResponse(
          {
            ok: true,
            blockedBySecurity: true,
            text: '',
            reply: fw.refusalText || SECURITY_REFUSAL_REPLY,
          },
          200,
          cors,
          { 'Cache-Control': 'no-store' },
        );
      }

      return jsonResponse({ ok: true, text: transcript }, 200, cors, {
        'Cache-Control': 'no-store',
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'voice_transcribe_ai_failed',
          reason: err instanceof Error ? err.message : String(err),
        }),
      );
      return jsonResponse(
        { ok: false, error: 'Voice transcription temporarily unavailable. Please try again.' },
        502,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Commercial Hybrid Licensing (Account Entitlements + Redeemable Keys + Device Seats)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/license/status' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `license:status:${claims.sub}`,
      maxAttempts: 120,
      windowMs: 15 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'License status rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const deviceId =
      (url.searchParams.get('deviceId') || request.headers.get('X-Device-Id') || '').trim() || null;
    try {
      const status = await getUserLicenseStatus(env, {
        userId: claims.sub,
        email: claims.email,
        isAdmin: isCentralHubAdmin(env, claims),
        deviceId,
      });
      return jsonResponse(status, 200, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Unable to fetch license status.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/license/heartbeat' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `license:hb:${claims.sub}`,
      maxAttempts: 60,
      windowMs: 15 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'License heartbeat rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{
      deviceId?: string;
      platform?: string;
      deviceLabel?: string;
      appVersion?: string;
      takeOverOldest?: boolean;
    }>(request);
    try {
      const res = await handleLicenseHeartbeat(env, {
        userId: claims.sub,
        email: claims.email,
        isAdmin: isCentralHubAdmin(env, claims),
        deviceId: body?.deviceId || request.headers.get('X-Device-Id'),
        platform: body?.platform || request.headers.get('X-Client-Platform'),
        deviceLabel: body?.deviceLabel,
        appVersion: body?.appVersion,
        takeOverOldest: Boolean(body?.takeOverOldest),
      });
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'License heartbeat failed.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/license/redeem' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const ipHash = await getHashedClientIp(request);
    const [rlUser, rlIp] = await Promise.all([
      checkSlidingWindowRateLimit(env, {
        bucketKey: `license:redeem:u:${claims.sub}`,
        maxAttempts: 10,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
        failClosed: true,
      }),
      checkSlidingWindowRateLimit(env, {
        bucketKey: `license:redeem:ip:${ipHash}`,
        maxAttempts: 15,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
        failClosed: true,
      }),
    ]);
    if (!rlUser.allowed || !rlIp.allowed) {
      const retryAfter = Math.max(rlUser.retryAfterSec, rlIp.retryAfterSec);
      return jsonResponse(
        { ok: false, error: 'Too many license redemption attempts. Please wait 15 minutes and try again.' },
        429,
        cors,
        { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{ key?: string; deviceId?: string }>(request);
    try {
      const res = await redeemLicenseKeyForUser(env, {
        userId: claims.sub,
        email: claims.email,
        isAdmin: isCentralHubAdmin(env, claims),
        rawKey: String(body?.key || ''),
        deviceId: body?.deviceId || request.headers.get('X-Device-Id'),
      });
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'License key redemption failed.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (
    (pathname === '/api/license/devices/revoke' && request.method === 'POST') ||
    (pathname.startsWith('/api/license/devices/') && request.method === 'DELETE')
  ) {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `license:devrev:${claims.sub}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many device revocation requests.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body =
      request.method === 'POST'
        ? await readJsonBody<{ deviceId?: string }>(request)
        : null;
    let targetDeviceId = '';
    if (request.method === 'DELETE') {
      try {
        targetDeviceId = decodeURIComponent(pathname.slice('/api/license/devices/'.length));
      } catch {
        return jsonResponse({ ok: false, error: 'Malformed deviceId URI encoding.' }, 400, cors, {
          'Cache-Control': 'no-store',
        });
      }
    } else {
      targetDeviceId = String(body?.deviceId || '');
    }
    try {
      const res = await revokeUserDeviceLease(env, {
        userId: claims.sub,
        email: claims.email,
        isAdmin: isCentralHubAdmin(env, claims),
        targetDeviceId,
        currentDeviceId: request.headers.get('X-Device-Id'),
      });
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Unable to deactivate device seat.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/admin/license/keys/generate' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Forbidden: admin access required.' }, 403, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `admin:lic:gen:${claims.sub}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Admin key generation rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{
      tier?: string;
      durationDays?: number;
      count?: number;
      maxDevices?: number;
      batchLabel?: string;
      validForDays?: number;
    }>(request);
    try {
      const res = await adminGenerateLicenseKeys(env, {
        adminUserId: claims.sub,
        adminEmail: claims.email,
        tier: body?.tier,
        durationDays: body?.durationDays,
        count: body?.count,
        maxDevices: body?.maxDevices,
        batchLabel: body?.batchLabel,
        validForDays: body?.validForDays,
      });
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Failed to generate license keys.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/admin/license/keys' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Forbidden: admin access required.' }, 403, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `admin:lic:list:${claims.sub}`,
      maxAttempts: 60,
      windowMs: 15 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Admin key list rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    try {
      const res = await adminListLicenseKeys(env, {
        status: url.searchParams.get('status'),
        batchLabel: url.searchParams.get('batch'),
        limit: Number(url.searchParams.get('limit') || '100'),
        offset: Number(url.searchParams.get('offset') || '0'),
      });
      return jsonResponse(res, 200, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Failed to list license keys.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/admin/license/keys/revoke' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Forbidden: admin access required.' }, 403, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `admin:lic:rev:${claims.sub}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Admin key revoke rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{
      keyId?: string;
      reason?: string;
      revokeUserEntitlement?: boolean;
    }>(request);
    try {
      const res = await adminRevokeLicenseKey(env, {
        adminUserId: claims.sub,
        adminEmail: claims.email,
        keyId: String(body?.keyId || ''),
        reason: body?.reason,
        revokeUserEntitlement: Boolean(body?.revokeUserEntitlement),
      });
      if (res.downgradedUserId) {
        await disarmUserAlertEngineIfBound(env, res.downgradedUserId);
      }
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Failed to revoke license key.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/admin/license/grant' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Forbidden: admin access required.' }, 403, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `admin:lic:grant:${claims.sub}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Admin grant rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{
      email?: string;
      tier?: string;
      durationDays?: number;
      maxDevices?: number;
      notes?: string;
    }>(request);
    try {
      const res = await adminGrantUserLicense(env, {
        adminUserId: claims.sub,
        adminEmail: claims.email,
        email: String(body?.email || ''),
        tier: body?.tier,
        durationDays: body?.durationDays,
        maxDevices: body?.maxDevices,
        notes: body?.notes,
      });
      if (res.status === 200 && res.body.tier === 'FREE' && typeof res.body.userId === 'string') {
        await disarmUserAlertEngineIfBound(env, res.body.userId);
      }
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Failed to grant license.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Commercial Billing & Automated Payment Checkout (Razorpay INR + Stripe USD)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/billing/catalog' && request.method === 'GET') {
    return jsonResponse(getBillingCatalogForClient(env), 200, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/billing/checkout' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `billing:checkout:${claims.sub}`,
      maxAttempts: 15,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many checkout requests. Please wait a few minutes.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ provider?: string; planCode?: string }>(request);
    try {
      const res = await createBillingCheckout(
        env,
        {
          userId: claims.sub,
          email: claims.email,
          displayName: claims.email.split('@')[0] || 'TradingIceberg Trader',
          isAdmin: isCentralHubAdmin(env, claims),
          provider: body?.provider,
          planCode: body?.planCode,
          workerOrigin: url.origin,
        },
        fetchFn as typeof fetch,
      );
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      console.error(JSON.stringify({ event: 'billing_checkout_error', error: err instanceof Error ? err.message : String(err) }));
      return jsonResponse(
        { ok: false, error: 'Checkout initialization failed. Please try again.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/billing/orders' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `billing:orders:${claims.sub}`,
      maxAttempts: 60,
      windowMs: 15 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Order history rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    try {
      const res = await listUserBillingOrders(env, claims.sub, Number(url.searchParams.get('limit') || '25'));
      return jsonResponse(res, 200, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      console.error(JSON.stringify({ event: 'billing_orders_error', error: err instanceof Error ? err.message : String(err) }));
      return jsonResponse(
        { ok: false, error: 'Failed to load billing orders.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname.startsWith('/api/billing/orders/') && pathname.endsWith('/sync') && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `billing:sync:${claims.sub}`,
      maxAttempts: 40,
      windowMs: 10 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many status sync checks. Please wait briefly.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const rawOrderId = pathname.slice('/api/billing/orders/'.length, -'/sync'.length);
    let orderId = '';
    try {
      orderId = decodeURIComponent(rawOrderId);
    } catch {
      return jsonResponse({ ok: false, error: 'Malformed orderId.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    if (!isValidBillingOrderId(orderId)) {
      return jsonResponse({ ok: false, error: 'Invalid orderId format.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ deviceId?: string }>(request);
    try {
      const res = await syncBillingOrderStatus(
        env,
        {
          userId: claims.sub,
          email: claims.email,
          isAdmin: isCentralHubAdmin(env, claims),
          orderId,
          deviceId: body?.deviceId || request.headers.get('X-Device-Id'),
          waitUntil: waitUntilFn,
        },
        fetchFn as typeof fetch,
      );
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      console.error(JSON.stringify({ event: 'billing_sync_error', orderId, error: err instanceof Error ? err.message : String(err) }));
      return jsonResponse(
        { ok: false, error: 'Order status sync failed.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/billing/return' && request.method === 'GET') {
    const provider = url.searchParams.get('provider') || 'billing';
    const orderId = url.searchParams.get('orderId') || '';
    const canceled = url.searchParams.get('canceled') === '1';
    const webAppOrigin = (env.WEB_APP_ORIGIN || 'https://tradingiceberg-web.tradingiceberg.workers.dev').trim();
    return new Response(
      renderBillingReturnHtml({ provider, orderId, canceled, webAppOrigin }),
      {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        },
      },
    );
  }

  if (pathname === '/api/billing/webhooks/razorpay' && request.method === 'POST') {
    const rawBody = await readBoundedText(request, 256 * 1024);
    if (rawBody === null) {
      return jsonResponse({ ok: false, error: 'Webhook payload too large.' }, 413, cors, { 'Cache-Control': 'no-store' });
    }
    try {
      const res = await handleRazorpayWebhook(
        env,
        {
          rawBody,
          signatureHeader: request.headers.get('X-Razorpay-Signature'),
          eventIdHeader: request.headers.get('x-razorpay-event-id'),
          waitUntil: waitUntilFn,
        },
        fetchFn as typeof fetch,
      );
      if (res.downgradedUserId) {
        await disarmUserAlertEngineIfBound(env, res.downgradedUserId);
      }
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      console.error(JSON.stringify({ event: 'billing_razorpay_webhook_error', error: err instanceof Error ? err.message : String(err) }));
      return jsonResponse(
        { ok: false, error: 'Razorpay webhook processing failed.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  if (pathname === '/api/billing/webhooks/stripe' && request.method === 'POST') {
    const rawBody = await readBoundedText(request, 256 * 1024);
    if (rawBody === null) {
      return jsonResponse({ ok: false, error: 'Webhook payload too large.' }, 413, cors, { 'Cache-Control': 'no-store' });
    }
    try {
      const res = await handleStripeWebhook(
        env,
        {
          rawBody,
          signatureHeader: request.headers.get('Stripe-Signature'),
          waitUntil: waitUntilFn,
        },
        fetchFn as typeof fetch,
      );
      if (res.downgradedUserId) {
        await disarmUserAlertEngineIfBound(env, res.downgradedUserId);
      }
      return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
    } catch (err) {
      console.error(JSON.stringify({ event: 'billing_stripe_webhook_error', error: err instanceof Error ? err.message : String(err) }));
      return jsonResponse(
        { ok: false, error: 'Stripe webhook processing failed.' },
        500,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  return jsonResponse({ ok: false, error: `Route not found: ${pathname}` }, 404, cors);
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
  ): Promise<Response> {
    // Cloudflare Edge Cache (L1): Strict BYO-Broker Mode caches ONLY public app-release metadata.
    // Zero market/broker/archive responses ever enter shared caches.
    try {
      const url = new URL(request.url);
      const normPath = url.pathname.replace(/\/+$/, '') || '/';
      const isLiveBypass =
        url.searchParams.get('live') === '1' || url.searchParams.get('live') === 'true';
      const isCacheablePublicGet =
        request.method === 'GET' && normPath === '/api/app/latest-release';

      const edgeCache =
        isCacheablePublicGet &&
        typeof caches !== 'undefined' &&
        (caches as unknown as { default?: Cache }).default
          ? (caches as unknown as { default: Cache }).default
          : null;

      if (edgeCache) {
        let bypassRead =
          isLiveBypass ||
          url.searchParams.get('refresh') === 'true' ||
          url.searchParams.get('forceRefresh') === 'true';
        const cacheUrl = new URL(url.toString());
        cacheUrl.pathname = normPath;
        // Canonicalize query params to prevent cache-busting DoS against GitHub API & D1
        const rawPlat = (url.searchParams.get('platform') || '').trim().toLowerCase();
        const canonPlat =
          rawPlat === 'android' || rawPlat === 'windows' || rawPlat === 'web' ? rawPlat : 'all';
        cacheUrl.search = `?platform=${canonPlat}`;
        if (bypassRead) {
          const ipHash = await getHashedClientIp(request);
          const refreshRl = await checkSlidingWindowRateLimit(env, {
            bucketKey: `release:refresh:${ipHash}`,
            maxAttempts: 3,
            windowMs: 60 * 1000,
            blockMs: 60 * 1000,
          });
          if (!refreshRl.allowed) {
            bypassRead = false;
          }
        }
        const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
        if (!bypassRead) {
          const cached = await edgeCache.match(cacheKey);
          if (cached) {
            const cors = buildCorsHeaders(env, request);
            const patchedHeaders = new Headers(cached.headers);
            patchedHeaders.delete('Access-Control-Allow-Origin');
            for (const [hk, hv] of Object.entries(SECURITY_RESPONSE_HEADERS)) {
              patchedHeaders.set(hk, hv);
            }
            for (const [hk, hv] of Object.entries(cors)) {
              patchedHeaders.set(hk, hv);
            }
            return new Response(cached.body, {
              status: cached.status,
              statusText: cached.statusText,
              headers: patchedHeaders,
            });
          }
        }
        const fresh = await handleWorkerRequest(request, env, undefined, ctx);
        const cc = (fresh.headers.get('Cache-Control') || '').toLowerCase();
        const cacheAllowed = fresh.status === 200 && !cc.includes('no-store') && !cc.includes('private');
        if (cacheAllowed) {
          const putPromise = edgeCache.put(cacheKey, fresh.clone()).catch(() => undefined);
          if (ctx?.waitUntil) {
            ctx.waitUntil(putPromise);
          } else {
            await putPromise;
          }
        }
        return fresh;
      }

      return await handleWorkerRequest(request, env, undefined, ctx);
    } catch (err) {
      console.error('[insiderview-worker] unhandled error:', err instanceof Error ? err.message : err);
      return jsonResponse({ ok: false, error: 'Internal server error.' }, 500, buildCorsHeaders(env, request), {
        'Cache-Control': 'no-store',
      });
    }
  },

  /**
   * Cloudflare Cron Triggers:
   *  - every 5 min (`*\/5 * * * *`): Evaluates synced alerts for devices with FCM push tokens & sends background pushes
   *  - every 6 hrs (`0 *\/6 * * *`): Purges expired D1 OHLC/auth/telemetry rows & refreshes central FYERS token
   */
  async scheduled(
    controller: { scheduledTime: number; cron: string },
    env: WorkerEnv,
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
  ): Promise<void> {
    const cronExpr = String(controller?.cron || '');
    const tasks: Promise<unknown>[] = [];
    if (cronExpr === '*/5 * * * *') {
      if (env.USER_ALERT_ENGINE) {
        // Durable Object mode: arm any un-armed user DOs cleanly with zero duplicate push races
        tasks.push(evaluateConfiguredCloudChannelAlertsCron(env));
      } else {
        // Non-DO fallback: run unified multi-channel evaluator ONLY (handles Push + TG + Email + Webhook once per user)
        tasks.push(evaluateConfiguredCloudChannelAlertsCron(env));
      }
    } else {
      // Do NOT duplicate evaluateBackgroundAlertsAndPush here: `*/5 * * * *` already runs at
      // 00:00 / 06:00 / 12:00 / 18:00 UTC, so running it in both causes duplicate FCM pushes & D1 races.
      tasks.push(
        pruneExpiredTickArchive(env.DB),
        pruneExpiredAuthArtifacts(env.DB),
        pruneExpiredTelemetryEvents(env.DB),
        pruneExpiredCloudAlertDeliveries(env.DB),
        pruneSecurityTables(env),
        pruneExpiredAiQuotaRows(env.DB),
        pruneCommercialLicensingTables(env.DB),
        pruneBillingWebhookEvents(env.DB),
      );
    }
    const task = Promise.allSettled(tasks).then((results) => {
      for (let idx = 0; idx < results.length; idx += 1) {
        const r = results[idx];
        if (r.status === 'rejected') {
          console.error(
            JSON.stringify({
              event: 'cron_task_failed',
              cron: cronExpr,
              taskIndex: idx,
              error: r.reason instanceof Error ? r.reason.message : String(r.reason),
            }),
          );
        }
      }
    });
    if (ctx?.waitUntil) {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },
};
