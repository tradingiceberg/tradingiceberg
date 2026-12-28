/**
 * Cross-Platform Commercial Billing Client (Razorpay India INR + Stripe Global USD).
 *
 * Works identically on Desktop Electron, Web Terminal, and Android Mobile:
 *  - Fetches authoritative plan SKUs & gateway configuration from Cloudflare Worker (`/api/billing/catalog`).
 *  - Creates hosted checkout sessions (`/api/billing/checkout`) with always-fresh JWT + 401 retry.
 *  - Opens Razorpay (`rzp.io`) / Stripe (`checkout.stripe.com`) safely via Electron external browser or Web tab.
 *  - Verifies payment status (`/api/billing/orders/:id/sync`) & immediately refreshes `sharedLicenseManager`.
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';
import { sharedLicenseManager } from './licenseManager';
import type { LicenseTier } from './licensePolicy';

export type BillingProviderId = 'razorpay' | 'stripe';
export type BillingPlanCode =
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

export const DEFAULT_CLIENT_BILLING_PLANS: readonly BillingPlanSku[] = [
  {
    code: 'PRO_MONTHLY',
    tier: 'PRO',
    name: 'Insiderview Pro (Monthly)',
    description: 'Footprint, Volume & Delta Profiles, Multi-Chart (4x), Bar Replay & Option Chain Pro.',
    interval: 'monthly',
    durationDays: 30,
    amountInrPaise: 149_900,
    amountUsdCents: 1_900,
  },
  {
    code: 'PRO_YEARLY',
    tier: 'PRO',
    name: 'Insiderview Pro (Annual)',
    description: '12 months of Insiderview Pro across 2 concurrent devices — save 22%.',
    interval: 'yearly',
    durationDays: 365,
    amountInrPaise: 1_399_900,
    amountUsdCents: 17_900,
    badge: 'Save 22%',
  },
  {
    code: 'INST_MONTHLY',
    tier: 'INSTITUTIONAL',
    name: 'Insiderview Institutional (Monthly)',
    description: 'Liquidity Radar Heatmap, Market Profile (TPO), VDT, Insider Pulse & Quant Studio.',
    interval: 'monthly',
    durationDays: 30,
    amountInrPaise: 349_900,
    amountUsdCents: 4_500,
  },
  {
    code: 'INST_YEARLY',
    tier: 'INSTITUTIONAL',
    name: 'Insiderview Institutional (Annual)',
    description: '12 months of Institutional / Quant orderflow suite across 3 devices — save 22%.',
    interval: 'yearly',
    durationDays: 365,
    amountInrPaise: 3_299_900,
    amountUsdCents: 41_900,
    badge: 'Save 22%',
  },
  {
    code: 'LIFETIME',
    tier: 'LIFETIME',
    name: 'Insiderview Founder Lifetime',
    description: 'Perpetual Institutional license across 3 devices with zero recurring renewals.',
    interval: 'lifetime',
    durationDays: null,
    amountInrPaise: 4_999_900,
    amountUsdCents: 59_900,
    badge: 'One-Time',
  },
];

function cleanBaseUrl(raw?: string): string {
  return (raw || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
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

export function resolvePlanCodeForTier(
  tier: Exclude<LicenseTier, 'FREE'>,
  cycle: 'monthly' | 'yearly',
): BillingPlanCode {
  if (tier === 'LIFETIME') return 'LIFETIME';
  if (tier === 'PRO') return cycle === 'yearly' ? 'PRO_YEARLY' : 'PRO_MONTHLY';
  return cycle === 'yearly' ? 'INST_YEARLY' : 'INST_MONTHLY';
}

async function resolveFreshBillingToken(forceRefresh = false): Promise<string> {
  const cs = sharedCloudSyncClient.getState();
  if (forceRefresh && cs.refreshToken) {
    return ((await sharedCloudSyncClient.refreshSession()) || '').trim();
  }
  if (cs.refreshToken) {
    const fresh = await sharedCloudSyncClient.ensureFreshAccessToken();
    if (fresh) return fresh.trim();
  }
  return (cs.token || '').trim();
}

async function authedBillingFetch(
  path: string,
  init: RequestInit,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; json: Record<string, any> }> {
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
    fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${bearer}`,
        Accept: 'application/json',
      },
    });

  let resp = await exec(token);
  if (resp.status === 401 && sharedCloudSyncClient.getState().refreshToken) {
    const refreshed = await resolveFreshBillingToken(true);
    if (refreshed && refreshed !== token) {
      token = refreshed;
      resp = await exec(token);
    }
  }
  const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
  return { ok: resp.ok, status: resp.status, json };
}

export async function fetchBillingCatalog(
  fetchFn: typeof fetch = fetch,
): Promise<BillingCatalogResponse> {
  const cs = sharedCloudSyncClient.getState();
  const baseUrl = cleanBaseUrl(cs.serverUrl);
  try {
    const resp = await fetchFn(`${baseUrl}/api/billing/catalog`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const json = (await resp.json().catch(() => null)) as BillingCatalogResponse | null;
    if (resp.ok && json?.ok && Array.isArray(json.plans) && json.providers) {
      return json;
    }
  } catch {
    // Fallback cleanly to default client catalog
  }
  return {
    ok: true,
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
  return {
    ok: true,
    orderId: String(res.json.orderId || ''),
    invoiceNumber: String(res.json.invoiceNumber || ''),
    checkoutUrl: String(res.json.checkoutUrl),
    order: (res.json.order as BillingOrderRecord | null) ?? null,
  };
}

export async function syncBillingOrderPayment(
  orderId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  order?: BillingOrderRecord;
  paid?: boolean;
  message: string;
}> {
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
  if (!res.ok || !res.json.ok) {
    return {
      ok: false,
      message: String(res.json.error || 'Could not verify payment status yet.'),
    };
  }
  const order = res.json.order as BillingOrderRecord | undefined;
  const paid = order?.status === 'PAID';
  if (paid) {
    await sharedLicenseManager.refreshAndBindDevice();
    return {
      ok: true,
      order,
      paid: true,
      message: `Payment confirmed (${order?.invoiceNumber || orderId})! Your ${order?.tier || ''} plan is now active.`,
    };
  }
  if (order?.status === 'CANCELED') {
    return {
      ok: false,
      order,
      paid: false,
      message: 'Checkout was canceled or expired. Start a new upgrade checkout anytime.',
    };
  }
  return {
    ok: true,
    order,
    paid: false,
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

export async function openHostedCheckoutUrl(url: string): Promise<boolean> {
  const clean = String(url || '').trim();
  if (!clean.startsWith('https://')) return false;
  try {
    if (typeof window !== 'undefined' && window.insiderview?.auth?.openExternalOAuth) {
      const opened = await window.insiderview.auth.openExternalOAuth(clean);
      if (opened) return true;
    }
  } catch {
    // fallback below
  }
  try {
    if (typeof window !== 'undefined') {
      const w = window.open(clean, '_blank', 'noopener,noreferrer');
      return Boolean(w);
    }
  } catch {
    // ignore
  }
  return false;
}
