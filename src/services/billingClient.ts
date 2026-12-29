/**
 * Cross-Platform Commercial Billing Client (Razorpay India INR + Stripe Global USD, Deep-Audited).
 *
 * Works identically on Desktop Electron, Web Terminal, and Android Mobile (Capacitor APK & PWA):
 *  - Fetches authoritative plan SKUs & gateway status from Cloudflare Worker (`/api/billing/catalog`).
 *  - Creates hosted checkout sessions (`/api/billing/checkout`) with timeout, try/catch, fresh JWT + 401 retry.
 *  - Opens Razorpay (`rzp.io`) / Stripe (`checkout.stripe.com`) cleanly via:
 *      1. Android/iOS Capacitor native browser plugin (full UPI intent / Chrome Custom Tabs support)
 *      2. Electron Desktop external browser (strictly skipped on Web runtime so Web never hits 520x680 OAuth popups!)
 *      3. Standard full Web tab with accurate popup-blocker detection (`window.open(url, '_blank')` + `opener = null`)
 *  - Applies `/sync`'s authoritative `license` snapshot directly via `applyServerSnapshot` (zero redundant heartbeat!).
 *  - Persists active pending checkout across modal close/reopen & coordinates visibility/focus/app-resume instant sync.
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';
import { sharedLicenseManager } from './licenseManager';
import type { LicenseTier } from './licensePolicy';

export type BillingProviderId = 'razorpay' | 'stripe';
export type BillingPlanCode =
  | 'LITE_MONTHLY'
  | 'LITE_YEARLY'
  | 'PRO_MONTHLY'
  | 'PRO_YEARLY'
  | 'INST_MONTHLY'
  | 'INST_YEARLY'
  | 'LIFETIME';
export type BillingOrderStatus = 'PENDING' | 'PAID' | 'FAILED' | 'CANCELED' | 'REFUNDED';

export interface BillingPlanSku {
  code: BillingPlanCode;
  tier: Exclude<LicenseTier, 'FREE'>;
  name: string;
  description: string;
  interval: 'monthly' | 'yearly' | 'lifetime';
  durationDays: number | null;
  amountInrPaise: number;
  amountUsdCents: number;
  badge?: string;
}

export interface BillingProviderStatus {
  id: BillingProviderId;
  label: string;
  currency: 'INR' | 'USD';
  configured: boolean;
}

export interface BillingCatalogResponse {
  ok: true;
  plans: BillingPlanSku[];
  providers: {
    razorpay: BillingProviderStatus;
    stripe: BillingProviderStatus;
  };
  fromFallback?: boolean;
}

export interface BillingOrderRecord {
  id: string;
  provider: BillingProviderId;
  planCode: BillingPlanCode;
  tier: LicenseTier;
  durationDays: number | null;
  currency: 'INR' | 'USD';
  amountMinor: number;
  status: BillingOrderStatus;
  invoiceNumber: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  checkoutUrl: string | null;
  createdAtMs: number;
  paidAtMs: number | null;
  refundedAtMs: number | null;
}

export interface PendingCheckoutRecord {
  userId: string;
  orderId: string;
  invoiceNumber: string;
  provider: BillingProviderId;
  checkoutUrl: string;
  planLabel: string;
  createdAtMs: number;
}

export interface SyncBillingOrderResult {
  ok: boolean;
  order?: BillingOrderRecord;
  paid?: boolean;
  terminal?: boolean;
  rateLimited?: boolean;
  retryAfterSec?: number;
  message: string;
}

export const DEFAULT_CLIENT_BILLING_PLANS: readonly BillingPlanSku[] = [
  {
    code: 'LITE_MONTHLY',
    tier: 'LITE',
    name: 'TradingIceberg Lite (Monthly)',
    description:
      '3 charts/tab, 5 indicators/chart, Volume Profile, Market Profile, Orderflow Zones, Indian Market Footprint, 20 alerts, 100 AI scans, 10k historic bars, 25 watchlist & Bar Replay.',
    interval: 'monthly',
    durationDays: 30,
    amountInrPaise: 39_900, // ₹399/month
    amountUsdCents: 500, // $5/month
  },
  {
    code: 'LITE_YEARLY',
    tier: 'LITE',
    name: 'TradingIceberg Lite (Yearly)',
    description: '12 months of TradingIceberg Lite at ₹349/mo billed yearly (₹4,188/yr) across 2 devices.',
    interval: 'yearly',
    durationDays: 365,
    amountInrPaise: 418_800, // ₹349/mo * 12 = ₹4,188/year
    amountUsdCents: 5_400, // $4.50/mo * 12 = $54/year
    badge: 'Save 13%',
  },
  {
    code: 'PRO_MONTHLY',
    tier: 'PRO',
    name: 'TradingIceberg Pro (Monthly)',
    description:
      '6 charts/tab, 10 indicators/chart, All-Market Footprint, Volume Candles, Renko, Big Trade Bubbles, Bid & Ask DOM/Heatmap, Imbalance, Absorption, Delta Profile, ATR, Option Chain Pro, Seconds/Tick, Python Studio, 50 alerts, 200 AI scans & Priority Support.',
    interval: 'monthly',
    durationDays: 30,
    amountInrPaise: 89_900, // ₹899/month
    amountUsdCents: 1_100, // $11/month
  },
  {
    code: 'PRO_YEARLY',
    tier: 'PRO',
    name: 'TradingIceberg Pro (Yearly)',
    description: '12 months of TradingIceberg Pro at ₹849/mo billed yearly (₹10,188/yr) across 3 devices.',
    interval: 'yearly',
    durationDays: 365,
    amountInrPaise: 1_018_800, // ₹849/mo * 12 = ₹10,188/year
    amountUsdCents: 12_000, // $10/mo * 12 = $120/year
    badge: 'Save 6%',
  },
];

const PENDING_CHECKOUT_STORAGE_KEY = 'iv_pending_billing_checkout_v1';
const PENDING_CHECKOUT_TTL_MS = 30 * 60_000;
const BILLING_FETCH_TIMEOUT_MS = 16_000;

let inMemoryPendingCheckout: PendingCheckoutRecord | null = null;

function cleanBaseUrl(raw?: string): string {
  return (raw || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
}

export function isTrustedClientCheckoutUrl(rawUrl: string): boolean {
  try {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed || trimmed.length > 2048) return false;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port !== '') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 'checkout.stripe.com') {
      return parsed.pathname.startsWith('/c/pay/') || parsed.pathname.startsWith('/pay/');
    }
    if (host === 'rzp.io' || host === 'pages.razorpay.com' || host === 'links.razorpay.com') {
      return parsed.pathname.length > 1;
    }
    return false;
  } catch {
    return false;
  }
}

export function detectDefaultBillingProvider(): BillingProviderId {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') return 'razorpay';
    const lang = (typeof navigator !== 'undefined' ? navigator.language : '') || '';
    if (/-IN$/i.test(lang) || /^hi\b/i.test(lang)) return 'razorpay';
  } catch {
    // fallback below
  }
  return 'stripe';
}

export function formatBillingPrice(amountMinor: number, currency: 'INR' | 'USD'): string {
  const major = amountMinor / 100;
  const hasFraction = amountMinor % 100 !== 0;
  if (currency === 'INR') {
    return `₹${major.toLocaleString('en-IN', {
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: hasFraction ? 2 : 0,
    })}`;
  }
  return `$${major.toLocaleString('en-US', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: hasFraction ? 2 : 0,
  })}`;
}

export function formatMonthlyEquivalentPrice(
  sku: BillingPlanSku,
  currency: 'INR' | 'USD',
): { primary: string; billedNote: string | null } {
  const totalMinor = currency === 'INR' ? sku.amountInrPaise : sku.amountUsdCents;
  if (sku.interval === 'yearly') {
    const perMonthMinor = Math.round(totalMinor / 12);
    return {
      primary: formatBillingPrice(perMonthMinor, currency),
      billedNote: `Billed ${formatBillingPrice(totalMinor, currency)} / year`,
    };
  }
  return {
    primary: formatBillingPrice(totalMinor, currency),
    billedNote: sku.interval === 'monthly' ? 'Billed monthly' : null,
  };
}

export function resolvePlanCodeForTier(
  tier: Exclude<LicenseTier, 'FREE'>,
  cycle: 'monthly' | 'yearly',
): BillingPlanCode {
  if (tier === 'LIFETIME') return 'LIFETIME';
  if (tier === 'LITE') return cycle === 'yearly' ? 'LITE_YEARLY' : 'LITE_MONTHLY';
  if (tier === 'PRO') return cycle === 'yearly' ? 'PRO_YEARLY' : 'PRO_MONTHLY';
  return cycle === 'yearly' ? 'INST_YEARLY' : 'INST_MONTHLY';
}

export function savePendingCheckout(record: Omit<PendingCheckoutRecord, 'userId' | 'createdAtMs'> & { createdAtMs?: number }): PendingCheckoutRecord {
  const userId = (sharedCloudSyncClient.getState().user?.id || '').trim();
  const full: PendingCheckoutRecord = {
    ...record,
    userId,
    createdAtMs: record.createdAtMs ?? Date.now(),
  };
  inMemoryPendingCheckout = full;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(PENDING_CHECKOUT_STORAGE_KEY, JSON.stringify(full));
    }
  } catch {
    // Ignore storage quota/privacy restrictions
  }
  return full;
}

export function clearPendingCheckout(): void {
  inMemoryPendingCheckout = null;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(PENDING_CHECKOUT_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export function loadPendingCheckout(nowMs = Date.now()): PendingCheckoutRecord | null {
  const currentUserId = (sharedCloudSyncClient.getState().user?.id || '').trim();
  let candidate = inMemoryPendingCheckout;
  if (!candidate) {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        const raw = window.sessionStorage.getItem(PENDING_CHECKOUT_STORAGE_KEY);
        if (raw) {
          candidate = JSON.parse(raw) as PendingCheckoutRecord;
        }
      }
    } catch {
      candidate = null;
    }
  }
  if (!candidate || !candidate.orderId || !candidate.checkoutUrl) return null;
  if (currentUserId && candidate.userId && candidate.userId !== currentUserId) {
    clearPendingCheckout();
    return null;
  }
  if (nowMs - candidate.createdAtMs > PENDING_CHECKOUT_TTL_MS) {
    clearPendingCheckout();
    return null;
  }
  inMemoryPendingCheckout = candidate;
  return candidate;
}

export function pickRecentPendingOrderFromHistory(
  orders: readonly BillingOrderRecord[],
  nowMs = Date.now(),
): PendingCheckoutRecord | null {
  const recent = orders.find(
    (o) =>
      o.status === 'PENDING' &&
      Boolean(o.checkoutUrl) &&
      nowMs - o.createdAtMs <= PENDING_CHECKOUT_TTL_MS,
  );
  if (!recent || !recent.checkoutUrl) return null;
  return {
    userId: (sharedCloudSyncClient.getState().user?.id || '').trim(),
    orderId: recent.id,
    invoiceNumber: recent.invoiceNumber,
    provider: recent.provider,
    checkoutUrl: recent.checkoutUrl,
    planLabel: `${recent.tier} (${recent.planCode.replace(/_/g, ' ')})`,
    createdAtMs: recent.createdAtMs,
  };
}

// Clear persisted pending checkout automatically on Cloud Sync sign-out
if (typeof window !== 'undefined') {
  sharedCloudSyncClient.subscribe((cs) => {
    if (!cs.user && !cs.token && !cs.refreshToken) {
      clearPendingCheckout();
    }
  });
}

async function resolveFreshBillingToken(forceRefresh = false): Promise<string> {
  try {
    const cs = sharedCloudSyncClient.getState();
    if (forceRefresh && cs.refreshToken) {
      return ((await sharedCloudSyncClient.refreshSession()) || '').trim();
    }
    if (cs.refreshToken) {
      const fresh = await sharedCloudSyncClient.ensureFreshAccessToken();
      if (fresh) return fresh.trim();
    }
    return (cs.token || '').trim();
  } catch {
    return (sharedCloudSyncClient.getState().token || '').trim();
  }
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = BILLING_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller !== null
      ? setTimeout(() => {
          try {
            controller.abort();
          } catch {
            // ignore
          }
        }, timeoutMs)
      : null;
  try {
    return await fetchFn(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function authedBillingFetch(
  path: string,
  init: RequestInit,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; retryAfterSec?: number; json: Record<string, any> }> {
  const cs = sharedCloudSyncClient.getState();
  const baseUrl = cleanBaseUrl(cs.serverUrl);
  let token = await resolveFreshBillingToken(false);
  if (!token) {
    return {
      ok: false,
      status: 401,
      json: { ok: false, error: 'Sign in to Cloud Sync first to upgrade your plan.' },
    };
  }

  const exec = (bearer: string) =>
    fetchWithTimeout(fetchFn, `${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${bearer}`,
        Accept: 'application/json',
      },
    });

  try {
    let resp = await exec(token);
    if (resp.status === 401 && sharedCloudSyncClient.getState().refreshToken) {
      const refreshed = await resolveFreshBillingToken(true);
      if (refreshed && refreshed !== token) {
        token = refreshed;
        resp = await exec(token);
      }
    }
    const retryAfterRaw = Number(resp.headers?.get?.('Retry-After') || 0);
    const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
    return {
      ok: resp.ok,
      status: resp.status,
      ...(Number.isFinite(retryAfterRaw) && retryAfterRaw > 0 ? { retryAfterSec: Math.ceil(retryAfterRaw) } : {}),
      json,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      json: {
        ok: false,
        error: 'Network error contacting TradingIceberg billing server. Check your internet connection and retry.',
      },
    };
  }
}

export async function fetchBillingCatalog(
  fetchFn: typeof fetch = fetch,
): Promise<BillingCatalogResponse> {
  const cs = sharedCloudSyncClient.getState();
  const baseUrl = cleanBaseUrl(cs.serverUrl);
  try {
    const resp = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/billing/catalog`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      10_000,
    );
    const json = (await resp.json().catch(() => null)) as BillingCatalogResponse | null;
    if (resp.ok && json?.ok && Array.isArray(json.plans) && json.providers) {
      return { ...json, fromFallback: false };
    }
  } catch {
    // Fallback cleanly to default client catalog
  }
  return {
    ok: true,
    fromFallback: true,
    plans: [...DEFAULT_CLIENT_BILLING_PLANS],
    providers: {
      razorpay: {
        id: 'razorpay',
        label: 'Razorpay (India · UPI, Cards, NetBanking)',
        currency: 'INR',
        configured: false,
      },
      stripe: {
        id: 'stripe',
        label: 'Stripe (Global · Cards, Apple Pay, Google Pay)',
        currency: 'USD',
        configured: false,
      },
    },
  };
}

export async function createBillingCheckoutSession(
  params: { provider: BillingProviderId; planCode: BillingPlanCode },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  orderId?: string;
  invoiceNumber?: string;
  checkoutUrl?: string;
  order?: BillingOrderRecord | null;
  error?: string;
}> {
  const res = await authedBillingFetch(
    '/api/billing/checkout',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: params.provider, planCode: params.planCode }),
    },
    fetchFn,
  );
  if (!res.ok || !res.json.ok || !res.json.checkoutUrl) {
    return {
      ok: false,
      error: String(res.json.error || `Could not start ${params.provider} checkout (HTTP ${res.status}).`),
    };
  }
  const checkoutUrl = String(res.json.checkoutUrl);
  if (!isTrustedClientCheckoutUrl(checkoutUrl)) {
    return {
      ok: false,
      error: 'Received an unexpected checkout URL from server. Please update TradingIceberg and retry.',
    };
  }
  return {
    ok: true,
    orderId: String(res.json.orderId || ''),
    invoiceNumber: String(res.json.invoiceNumber || ''),
    checkoutUrl,
    order: (res.json.order as BillingOrderRecord | null) ?? null,
  };
}

export async function syncBillingOrderPayment(
  orderId: string,
  fetchFn: typeof fetch = fetch,
): Promise<SyncBillingOrderResult> {
  const deviceId = sharedLicenseManager.getDeviceId();
  const res = await authedBillingFetch(
    `/api/billing/orders/${encodeURIComponent(orderId)}/sync`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId }),
    },
    fetchFn,
  );
  if (res.status === 429) {
    return {
      ok: false,
      rateLimited: true,
      retryAfterSec: res.retryAfterSec ?? 15,
      message: 'Checking too quickly — waiting briefly before re-checking payment status.',
    };
  }
  if (!res.ok || !res.json.ok) {
    return {
      ok: false,
      message: String(res.json.error || 'Could not verify payment status yet.'),
    };
  }
  const order = res.json.order as BillingOrderRecord | undefined;
  if (order?.status === 'PAID') {
    clearPendingCheckout();
    // Apply the authoritative license snapshot returned directly by /sync (eliminates redundant heartbeat!)
    if (res.json.license && typeof res.json.license === 'object') {
      await sharedLicenseManager.applyServerSnapshot(res.json.license as Record<string, unknown>, {
        bindIfUnbound: true,
        fetchFn,
      });
    } else {
      await sharedLicenseManager.refreshAndBindDevice({ fetchFn, force: true });
    }
    const planText = order?.tier ? `Your ${order.tier} plan` : 'Your upgraded plan';
    return {
      ok: true,
      order,
      paid: true,
      terminal: true,
      message: `Payment confirmed (${order?.invoiceNumber || orderId})! ${planText} is now active.`,
    };
  }
  if (order?.status === 'CANCELED') {
    clearPendingCheckout();
    return {
      ok: false,
      order,
      paid: false,
      terminal: true,
      message: 'Checkout was canceled or expired. Start a new upgrade checkout anytime.',
    };
  }
  if (order?.status === 'FAILED') {
    return {
      ok: false,
      order,
      paid: false,
      terminal: true,
      message: 'Payment failed at the gateway. You can retry checkout anytime.',
    };
  }
  if (order?.status === 'REFUNDED') {
    clearPendingCheckout();
    return {
      ok: false,
      order,
      paid: false,
      terminal: true,
      message: 'This order was refunded.',
    };
  }
  return {
    ok: true,
    order,
    paid: false,
    terminal: false,
    message: 'Payment is still awaiting confirmation. Complete checkout in your browser, then check again.',
  };
}

export async function fetchBillingOrders(
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; orders: BillingOrderRecord[] }> {
  const res = await authedBillingFetch('/api/billing/orders?limit=15', { method: 'GET' }, fetchFn);
  if (!res.ok || !res.json.ok || !Array.isArray(res.json.orders)) {
    return { ok: false, orders: [] };
  }
  return { ok: true, orders: res.json.orders as BillingOrderRecord[] };
}

/**
 * Safely opens a hosted Razorpay/Stripe checkout page across all 3 runtimes:
 *  1. Android/iOS Capacitor APK: native external browser plugin (full UPI intent + 3DS support)
 *  2. Desktop Electron: `openExternalOAuth` (strictly skipped on Web runtime to avoid 520x680 OAuth popups!)
 *  3. Web / Mobile PWA: full browser tab (`window.open(url, '_blank')` + `opener = null` so popup-blocker returns `false` cleanly!)
 */
export async function openHostedCheckoutUrl(url: string): Promise<boolean> {
  const clean = String(url || '').trim();
  if (!isTrustedClientCheckoutUrl(clean)) return false;

  // 1. Android / iOS Capacitor Native APK
  try {
    const capPlugin = (
      window as unknown as {
        Capacitor?: {
          Plugins?: {
            InsiderviewNative?: { openExternalBrowser?: (opts: { url: string }) => Promise<unknown> };
          };
        };
      }
    )?.Capacitor?.Plugins?.InsiderviewNative;
    if (capPlugin?.openExternalBrowser) {
      await capPlugin.openExternalBrowser({ url: clean });
      return true;
    }
  } catch {
    // fall through
  }

  // 2. Desktop Electron ONLY (never use Web bridge's 520x680 Google OAuth popup!)
  try {
    const bridge = typeof window !== 'undefined' ? window.insiderview : undefined;
    if (bridge && !bridge.__isWebRuntime && bridge.auth?.openExternalOAuth) {
      const opened = await bridge.auth.openExternalOAuth(clean);
      if (opened) return true;
    }
  } catch {
    // fall through
  }

  // 3. Web Terminal / Mobile PWA — omit `noopener` from features so browsers don't return `null` on success,
  //    then immediately sever `w.opener = null` for tabnabbing protection!
  try {
    if (typeof window !== 'undefined') {
      const w = window.open(clean, '_blank');
      if (w) {
        try {
          w.opener = null;
        } catch {
          // Cross-origin window opener already isolated
        }
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Coordinates automatic progressive-backoff payment confirmation polling + instant sync on
 * browser `focus` / `visibilitychange` (with an in-flight mutex and hidden-tab pause so we never
 * overlap requests or burn the Worker's 40/10m rate limit).
 */
export function startPendingCheckoutMonitor(params: {
  orderId: string;
  onResult: (res: SyncBillingOrderResult) => void;
  onAutoCheckPaused?: () => void;
  maxAttempts?: number;
  fetchFn?: typeof fetch;
}): { triggerNow: () => void; stop: () => void } {
  const maxAttempts = params.maxAttempts ?? 36;
  let stopped = false;
  let inFlight = false;
  let attempts = 0;
  let lastRunAtMs = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const scheduleNext = (delayMs: number) => {
    if (stopped) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void runCheck(false);
    }, delayMs);
  };

  const nextBackoffMs = (attemptNum: number): number => {
    if (attemptNum <= 6) return 5_000;
    if (attemptNum <= 16) return 8_000;
    return 12_000;
  };

  const runCheck = async (forced: boolean) => {
    if (stopped || inFlight) return;
    if (!forced && typeof document !== 'undefined' && document.hidden) {
      scheduleNext(6_000);
      return;
    }
    const now = Date.now();
    if (forced && now - lastRunAtMs < 2_000) return;

    if (attempts >= maxAttempts) {
      params.onAutoCheckPaused?.();
      return;
    }

    inFlight = true;
    attempts += 1;
    lastRunAtMs = now;
    try {
      const res = await syncBillingOrderPayment(params.orderId, params.fetchFn);
      if (stopped) return;
      params.onResult(res);
      if (res.paid || res.terminal) {
        stopped = true;
        return;
      }
      if (res.rateLimited) {
        scheduleNext(Math.max(15_000, (res.retryAfterSec ?? 15) * 1000));
        return;
      }
      if (attempts >= maxAttempts) {
        params.onAutoCheckPaused?.();
        return;
      }
      scheduleNext(nextBackoffMs(attempts));
    } finally {
      inFlight = false;
    }
  };

  const onFocusOrVisible = () => {
    if (stopped) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    void runCheck(true);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onFocusOrVisible);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onFocusOrVisible);
  }

  scheduleNext(5_000);

  return {
    triggerNow: () => {
      void runCheck(true);
    },
    stop: () => {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocusOrVisible);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onFocusOrVisible);
      }
    },
  };
}
