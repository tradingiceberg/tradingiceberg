/**
 * Commercial Automated Billing & Payment Webhook Engine (Razorpay INR + Stripe USD, Deep-Audited).
 *
 * Security & Reliability Guarantees:
 *  1. Zero client-side price tampering: authoritative plan SKUs, tiers, durations & bounded
 *     minor-unit amounts are resolved exclusively on the Cloudflare Worker.
 *  2. Constant-time Web Crypto HMAC-SHA256 verification on both Razorpay (`X-Razorpay-Signature`,
 *     with `RAZORPAY_WEBHOOK_SECRET_PREV` rotation) and Stripe (`Stripe-Signature`, strict 5-min
 *     replay window, duplicate-`t` rejection, max 8 `v1` caps, single key import, `_PREV` rotation).
 *  3. Failure-safe idempotency:
 *     - Fast-path read checks `billing_webhook_events`; writes ONLY after processing succeeds so
 *       transient D1 failures NEVER swallow provider retries.
 *     - Atomic `UPDATE billing_orders ... WHERE id = ? AND status IN ('PENDING', 'FAILED')`
 *       with `meta.changes === 1` guarantees webhook + `/sync` races NEVER double-credit days.
 *  4. Real-world payload accuracy: Stripe `payment_intent_data.metadata` propagation + Dispute
 *     Charge fallback lookup; Razorpay cumulative partial-refund & `dispute.entity` support.
 *  5. Non-blocking receipts via `waitUntil`, strict `AbortSignal.timeout` on every upstream fetch,
 *     recent-pending checkout dedup, 24h Razorpay link expiry, and 6-hour cron maintenance.
 */

import { sha256Hex } from './auth';
import {
  activatePaidEntitlementForUser,
  getUserLicenseStatus,
  revokeEntitlementForRefundedOrder,
  type LicenseTier,
} from './commercialLicensing';
import type { WorkerEnv } from './types';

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
  /** Price in INR paise (e.g. 149900 = ₹1,499.00) */
  amountInrPaise: number;
  /** Price in USD cents (e.g. 1900 = $19.00) */
  amountUsdCents: number;
  badge?: string;
}

export interface BillingOrderDto {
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

interface RawBillingOrderRow {
  id: string;
  user_id: string | null;
  user_email: string;
  provider: string;
  plan_code: string;
  tier: string;
  duration_days: number | null;
  currency: string;
  amount_minor: number;
  status: string;
  provider_order_id: string | null;
  provider_payment_id: string | null;
  checkout_url: string | null;
  invoice_number: string;
  metadata_json: string;
  created_at_ms: number;
  paid_at_ms: number | null;
  refunded_at_ms: number | null;
  updated_at_ms: number;
}

const DEFAULT_BILLING_PLANS: readonly BillingPlanSku[] = [
  {
    code: 'LITE_MONTHLY',
    tier: 'LITE',
    name: 'TradingIceberg Lite (Monthly)',
    description:
      '3 charts/tab, 5 indicators/chart, Volume Profile, Market Profile, Orderflow Zones, Indian Market Footprint, 20 alerts, 100 AI scans, 10k historic bars, 25 watchlist & Bar Replay (30 days).',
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
      '6 charts/tab, 10 indicators/chart, All-Market Footprint, Volume Candles, Renko, Big Trade Bubbles, Bid & Ask DOM/Heatmap, Imbalance, Heavy Absorption, Delta Profile, ATR, Option Chain Pro, Seconds/Tick, Python Studio, 50 alerts, 200 AI scans, 20k bars, 50 watchlist & Priority Support (30 days).',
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

// Legacy SKUs kept parseable for historical orders / webhooks only (not advertised in public Free/Lite/Pro catalog)
const LEGACY_BILLING_PLANS: readonly BillingPlanSku[] = [
  {
    code: 'INST_MONTHLY',
    tier: 'INSTITUTIONAL',
    name: 'TradingIceberg Institutional (Monthly)',
    description: 'Legacy Institutional plan (30 days).',
    interval: 'monthly',
    durationDays: 30,
    amountInrPaise: 349_900,
    amountUsdCents: 4_500,
  },
  {
    code: 'INST_YEARLY',
    tier: 'INSTITUTIONAL',
    name: 'TradingIceberg Institutional (Annual)',
    description: 'Legacy Institutional annual plan (365 days).',
    interval: 'yearly',
    durationDays: 365,
    amountInrPaise: 3_299_900,
    amountUsdCents: 41_900,
  },
  {
    code: 'LIFETIME',
    tier: 'LIFETIME',
    name: 'TradingIceberg Founder Lifetime',
    description: 'Legacy Perpetual Lifetime license.',
    interval: 'lifetime',
    durationDays: null,
    amountInrPaise: 4_999_900,
    amountUsdCents: 59_900,
    badge: 'One-Time',
  },
];

const STRIPE_WEBHOOK_TOLERANCE_SEC = 300; // 5-minute replay guard
const STRIPE_MAX_V1_SIGNATURES = 8;
const WEBHOOK_RETENTION_MS = 90 * 86_400_000;
const STALE_PENDING_ORDER_MS = 48 * 3_600_000;
const RECENT_PENDING_REUSE_MS = 10 * 60_000;
const MAX_INR_PAISE = 50_000_000; // ₹5,00,000 upper sanity cap
const MAX_USD_CENTS = 500_000; // $5,000 upper sanity cap
const ORDER_ID_REGEX = /^ord_[0-9a-f]{12,48}$/i;

const initializedBillingDbs = new WeakSet<object>();

function logBillingEvent(level: 'info' | 'warn' | 'error', event: string, meta: Record<string, unknown>): void {
  const payload = JSON.stringify({ event, ...meta });
  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}

function withTimeoutSignal(ms: number): AbortSignal | undefined {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
  } catch {
    // Fallback if runtime lacks AbortSignal.timeout
  }
  return undefined;
}

export function isValidBillingOrderId(raw: unknown): boolean {
  return ORDER_ID_REGEX.test(String(raw || '').trim());
}

export function isTrustedHostedCheckoutUrl(rawUrl: string, provider: BillingProviderId): boolean {
  try {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed || trimmed.length > 2048) return false;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port !== '') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (provider === 'stripe') {
      return (
        host === 'checkout.stripe.com' &&
        (parsed.pathname.startsWith('/c/pay/') || parsed.pathname.startsWith('/pay/'))
      );
    }
    return (
      (host === 'rzp.io' || host === 'pages.razorpay.com' || host === 'links.razorpay.com') &&
      parsed.pathname.length > 1
    );
  } catch {
    return false;
  }
}

export function parseBillingProvider(raw: unknown): BillingProviderId | null {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'razorpay' || clean === 'stripe') return clean;
  return null;
}

export function parseBillingPlanCode(raw: unknown): BillingPlanCode | null {
  const clean = String(raw || '').trim().toUpperCase();
  if (
    clean === 'LITE_MONTHLY' ||
    clean === 'LITE_YEARLY' ||
    clean === 'PRO_MONTHLY' ||
    clean === 'PRO_YEARLY' ||
    clean === 'INST_MONTHLY' ||
    clean === 'INST_YEARLY' ||
    clean === 'LIFETIME'
  ) {
    return clean;
  }
  return null;
}

export function resolveBillingPlanCatalog(
  env: WorkerEnv,
  opts?: { includeLegacy?: boolean },
): BillingPlanSku[] {
  let overrides: Record<string, { INR?: number; USD?: number }> = {};
  const rawJson = (env.BILLING_PRICE_OVERRIDES_JSON || '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, { INR?: number; USD?: number }>;
      if (parsed && typeof parsed === 'object') {
        overrides = parsed;
      }
    } catch {
      // Ignore malformed override JSON and fall back to safe defaults
    }
  }

  const baseList = opts?.includeLegacy
    ? [...DEFAULT_BILLING_PLANS, ...LEGACY_BILLING_PLANS]
    : [...DEFAULT_BILLING_PLANS];

  return baseList.map((sku) => {
    const ov = overrides[sku.code];
    const amountInrPaise =
      ov && typeof ov.INR === 'number' && Number.isFinite(ov.INR) && ov.INR >= 100 && ov.INR <= MAX_INR_PAISE
        ? Math.floor(ov.INR)
        : sku.amountInrPaise;
    const amountUsdCents =
      ov && typeof ov.USD === 'number' && Number.isFinite(ov.USD) && ov.USD >= 50 && ov.USD <= MAX_USD_CENTS
        ? Math.floor(ov.USD)
        : sku.amountUsdCents;
    return {
      ...sku,
      amountInrPaise,
      amountUsdCents,
    };
  });
}

export function isRazorpayConfigured(env: WorkerEnv): boolean {
  return Boolean(
    (env.RAZORPAY_KEY_ID || '').trim() &&
      (env.RAZORPAY_KEY_SECRET || '').trim() &&
      (env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
  );
}

export function isStripeConfigured(env: WorkerEnv): boolean {
  return Boolean(
    (env.STRIPE_SECRET_KEY || '').trim() &&
      (env.STRIPE_WEBHOOK_SECRET || '').trim(),
  );
}

export function getBillingCatalogForClient(env: WorkerEnv) {
  const plans = resolveBillingPlanCatalog(env);
  return {
    ok: true as const,
    plans,
    providers: {
      razorpay: {
        id: 'razorpay' as const,
        label: 'Razorpay (India · UPI, Cards, NetBanking)',
        currency: 'INR' as const,
        configured: isRazorpayConfigured(env),
      },
      stripe: {
        id: 'stripe' as const,
        label: 'Stripe (Global · Cards, Apple Pay, Google Pay)',
        currency: 'USD' as const,
        configured: isStripeConfigured(env),
      },
    },
  };
}

export async function ensureBillingSchema(env: WorkerEnv): Promise<void> {
  if (initializedBillingDbs.has(env.DB as object)) return;
  await env.DB.batch([
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS billing_orders (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        user_email TEXT NOT NULL,
        provider TEXT NOT NULL,
        plan_code TEXT NOT NULL,
        tier TEXT NOT NULL,
        duration_days INTEGER,
        currency TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        provider_order_id TEXT,
        provider_payment_id TEXT,
        checkout_url TEXT,
        invoice_number TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at_ms INTEGER NOT NULL,
        paid_at_ms INTEGER,
        refunded_at_ms INTEGER,
        updated_at_ms INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
      )`,
    ),
    env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_billing_orders_user_created ON billing_orders(user_id, created_at_ms DESC)`,
    ),
    env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_billing_orders_provider_ref ON billing_orders(provider, provider_order_id)`,
    ),
    env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_billing_orders_provider_payment ON billing_orders(provider, provider_payment_id)`,
    ),
    env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_billing_orders_status_created ON billing_orders(status, created_at_ms DESC)`,
    ),
    env.DB.prepare(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_orders_invoice ON billing_orders(invoice_number)`,
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS billing_webhook_events (
        provider TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        order_id TEXT,
        processed_at_ms INTEGER NOT NULL,
        PRIMARY KEY (provider, event_id)
      )`,
    ),
    env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_billing_webhook_events_processed ON billing_webhook_events(processed_at_ms)`,
    ),
  ]);
  initializedBillingDbs.add(env.DB as object);
}

function toOrderDto(row: RawBillingOrderRow): BillingOrderDto {
  const fallbackPlan: BillingPlanCode =
    row.tier === 'LITE' ? 'LITE_MONTHLY' : row.tier === 'LIFETIME' ? 'LIFETIME' : 'PRO_MONTHLY';
  return {
    id: row.id,
    provider: row.provider === 'stripe' ? 'stripe' : 'razorpay',
    planCode: (parseBillingPlanCode(row.plan_code) ?? fallbackPlan) as BillingPlanCode,
    tier: row.tier as LicenseTier,
    durationDays: row.duration_days,
    currency: row.currency === 'USD' ? 'USD' : 'INR',
    amountMinor: Number(row.amount_minor),
    status: row.status as BillingOrderStatus,
    invoiceNumber: row.invoice_number,
    providerOrderId: row.provider_order_id,
    providerPaymentId: row.provider_payment_id,
    checkoutUrl: row.checkout_url,
    createdAtMs: Number(row.created_at_ms),
    paidAtMs: row.paid_at_ms !== null ? Number(row.paid_at_ms) : null,
    refundedAtMs: row.refunded_at_ms !== null ? Number(row.refunded_at_ms) : null,
  };
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length % 2 !== 0) return null;
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function signHmacSha256Hex(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
  return Array.from(sig)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function encodeUtf8Buffer(input: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(input);
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

async function importHmacVerifyKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
}

async function verifyHmacWithKey(
  key: CryptoKey,
  messageBytes: Uint8Array<ArrayBuffer>,
  expectedHex: string,
): Promise<boolean> {
  const sigBytes = hexToBytes(expectedHex);
  if (!sigBytes || sigBytes.byteLength !== 32) return false;
  try {
    return await crypto.subtle.verify('HMAC', key, sigBytes, messageBytes);
  } catch {
    return false;
  }
}

/**
 * Verifies Razorpay's `X-Razorpay-Signature` header (hex HMAC-SHA256 of raw request body)
 * using Web Crypto constant-time verification. Supports zero-downtime secret rotation.
 */
export async function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string,
  prevWebhookSecret?: string | null,
): Promise<boolean> {
  const sig = String(signatureHeader || '').trim();
  const secrets = [String(webhookSecret || '').trim(), String(prevWebhookSecret || '').trim()].filter(Boolean);
  if (!sig || secrets.length === 0) return false;
  const msgBytes = encodeUtf8Buffer(rawBody);
  for (const sec of secrets) {
    const key = await importHmacVerifyKey(sec);
    if (await verifyHmacWithKey(key, msgBytes, sig)) return true;
  }
  return false;
}

/**
 * Verifies Stripe's `Stripe-Signature` header (`t=<unix>,v1=<hex>[,v1=<hex2>]`) with:
 *  - strict 5-minute timestamp replay window & duplicate `t=` rejection
 *  - capped v1 signature count (max 8) + single HMAC key import per secret
 *  - zero-downtime `_PREV` secret rotation support
 */
export async function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string,
  nowSec = Math.floor(Date.now() / 1000),
  prevWebhookSecret?: string | null,
): Promise<boolean> {
  const header = String(signatureHeader || '').trim();
  const secrets = [String(webhookSecret || '').trim(), String(prevWebhookSecret || '').trim()].filter(Boolean);
  if (!header || secrets.length === 0 || header.length > 2048) return false;

  let timestampSec: number | null = null;
  const v1Sigs: string[] = [];
  for (const part of header.split(',')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 't') {
      if (timestampSec !== null) return false; // Reject ambiguous duplicate timestamps
      if (!/^\d{9,12}$/.test(val)) return false;
      const parsed = Number(val);
      if (Number.isInteger(parsed) && parsed > 0) {
        timestampSec = parsed;
      }
    } else if (key === 'v1' && val) {
      if (v1Sigs.length < STRIPE_MAX_V1_SIGNATURES) {
        v1Sigs.push(val);
      }
    }
  }

  if (timestampSec === null || v1Sigs.length === 0) return false;
  if (Math.abs(nowSec - timestampSec) > STRIPE_WEBHOOK_TOLERANCE_SEC) return false;

  const signedBytes = encodeUtf8Buffer(`${timestampSec}.${rawBody}`);
  for (const sec of secrets) {
    const key = await importHmacVerifyKey(sec);
    for (const sig of v1Sigs) {
      if (await verifyHmacWithKey(key, signedBytes, sig)) {
        return true;
      }
    }
  }
  return false;
}

function generateInvoiceNumber(nowMs: number): string {
  const d = new Date(nowMs);
  const ym = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  const rnd = new Uint8Array(5);
  crypto.getRandomValues(rnd);
  const suffix = Array.from(rnd)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `INV-${ym}-${suffix}`;
}

function generateOrderId(): string {
  const rnd = new Uint8Array(12);
  crypto.getRandomValues(rnd);
  const hex = Array.from(rnd)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `ord_${hex}`;
}

function scheduleReceiptEmail(
  env: WorkerEnv,
  order: RawBillingOrderRow,
  fetchFn: typeof fetch,
  waitUntil?: (promise: Promise<unknown>) => void,
): void {
  const apiKey = (env.RESEND_API_KEY || '').trim();
  if (!apiKey || !order.user_email || order.user_email === '[deleted]') return;
  const from = (env.OTP_FROM_EMAIL || 'TradingIceberg Billing <onboarding@resend.dev>').trim();
  const formattedAmt =
    order.currency === 'INR'
      ? `₹${(order.amount_minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
      : `$${(order.amount_minor / 100).toFixed(2)} USD`;
  const durationLabel = order.duration_days ? `${order.duration_days} days` : 'Lifetime';
  const planDisplayName = (() => {
    try {
      const meta = JSON.parse(order.metadata_json || '{}') as { planName?: string };
      if (meta.planName) return meta.planName;
    } catch {
      // fallback below
    }
    return `TradingIceberg ${order.tier} (${durationLabel})`;
  })();
  const sendPromise = fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    signal: withTimeoutSignal(5_000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [order.user_email],
      subject: `TradingIceberg Payment Receipt · ${order.invoice_number} (${order.tier})`,
      html: `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0b1220;color:#f8fafc;border-radius:12px;">
        <h2 style="margin:0 0 8px;color:#38bdf8;">Payment Confirmed</h2>
        <p style="color:#cbd5e1;font-size:14px;">Your email-bound TradingIceberg plan is now active across Desktop, Web, and Android Mobile.</p>
        <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:13px;">
          <tr><td style="padding:6px 0;color:#94a3b8;">Account Email</td><td style="text-align:right;font-weight:700;">${escapeHtml(order.user_email)}</td></tr>
          <tr><td style="padding:6px 0;color:#94a3b8;">Invoice</td><td style="text-align:right;font-weight:700;">${escapeHtml(order.invoice_number)}</td></tr>
          <tr><td style="padding:6px 0;color:#94a3b8;">Plan</td><td style="text-align:right;font-weight:700;">${escapeHtml(planDisplayName)}</td></tr>
          <tr><td style="padding:6px 0;color:#94a3b8;">Duration</td><td style="text-align:right;">${escapeHtml(durationLabel)}</td></tr>
          <tr><td style="padding:6px 0;color:#94a3b8;">Amount Paid</td><td style="text-align:right;font-weight:700;">${escapeHtml(formattedAmt)}</td></tr>
          <tr><td style="padding:6px 0;color:#94a3b8;">Gateway</td><td style="text-align:right;">${escapeHtml(order.provider.toUpperCase())}</td></tr>
        </table>
        <p style="font-size:12px;color:#94a3b8;margin-top:16px;">Sign in with ${escapeHtml(order.user_email)} on Desktop, Web, or Android Mobile — your plan syncs automatically.</p>
      </div>`,
    }),
  }).catch(() => undefined);

  if (waitUntil) {
    try {
      waitUntil(sendPromise);
    } catch {
      // Never allow waitUntil invocation errors to disrupt a committed payment!
    }
  }
}

export async function createBillingCheckout(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    displayName?: string | null;
    isAdmin: boolean;
    provider: unknown;
    planCode: unknown;
    workerOrigin: string;
    nowMs?: number;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureBillingSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const provider = parseBillingProvider(params.provider);
  if (!provider) {
    return { status: 400, body: { ok: false, error: 'Unsupported payment provider. Use razorpay or stripe.' } };
  }
  const planCode = parseBillingPlanCode(params.planCode);
  if (!planCode) {
    return { status: 400, body: { ok: false, error: 'Invalid billing planCode.' } };
  }

  const catalog = resolveBillingPlanCatalog(env);
  const sku = catalog.find((p) => p.code === planCode);
  if (!sku) {
    return { status: 400, body: { ok: false, error: 'Plan SKU not found.' } };
  }

  if (provider === 'razorpay' && !isRazorpayConfigured(env)) {
    return {
      status: 503,
      body: {
        ok: false,
        code: 'GATEWAY_NOT_CONFIGURED',
        error: 'Razorpay checkout is not configured on the server yet. Please use Stripe or redeem a license key.',
      },
    };
  }
  if (provider === 'stripe' && !isStripeConfigured(env)) {
    return {
      status: 503,
      body: {
        ok: false,
        code: 'GATEWAY_NOT_CONFIGURED',
        error: 'Stripe checkout is not configured on the server yet. Please use Razorpay or redeem a license key.',
      },
    };
  }

  // Prevent accidental purchase if user is suspended or already owns a higher/lifetime plan
  const currentStatus = await getUserLicenseStatus(env, {
    userId: params.userId,
    email: params.email,
    isAdmin: params.isAdmin,
    nowMs,
  });
  if (currentStatus.status === 'SUSPENDED') {
    return {
      status: 403,
      body: { ok: false, code: 'ACCOUNT_SUSPENDED', error: 'Suspended accounts cannot purchase plans.' },
    };
  }
  if (currentStatus.effectiveTier === 'LIFETIME') {
    return {
      status: 409,
      body: {
        ok: false,
        code: 'ALREADY_LIFETIME',
        error: 'Your account already has a Founder Lifetime license — no renewal needed.',
      },
    };
  }
  const tierRank: Record<LicenseTier, number> = {
    FREE: 0,
    LITE: 1,
    PRO: 2,
    INSTITUTIONAL: 3,
    LIFETIME: 4,
  };
  if (
    currentStatus.status === 'ACTIVE' &&
    tierRank[currentStatus.effectiveTier] > tierRank[sku.tier]
  ) {
    return {
      status: 409,
      body: {
        ok: false,
        code: 'HIGHER_TIER_ACTIVE',
        error: `You already have an active ${currentStatus.effectiveTier} plan. Renew your current plan or wait until expiry before switching to ${sku.tier}.`,
      },
    };
  }

  const currency: 'INR' | 'USD' = provider === 'razorpay' ? 'INR' : 'USD';
  const amountMinor = provider === 'razorpay' ? sku.amountInrPaise : sku.amountUsdCents;

  // Reuse an active recent (< 10m) identical PENDING checkout session to prevent accidental double-orders
  const recentPending = await env.DB.prepare(
    `SELECT * FROM billing_orders
     WHERE user_id = ? AND provider = ? AND plan_code = ? AND amount_minor = ?
       AND status = 'PENDING' AND checkout_url IS NOT NULL AND created_at_ms >= ?
     ORDER BY created_at_ms DESC LIMIT 1`,
  )
    .bind(params.userId, provider, sku.code, amountMinor, nowMs - RECENT_PENDING_REUSE_MS)
    .first<RawBillingOrderRow>()
    .catch(() => null);

  if (recentPending && recentPending.checkout_url && isTrustedHostedCheckoutUrl(recentPending.checkout_url, provider)) {
    return {
      status: 200,
      body: {
        ok: true,
        reused: true,
        orderId: recentPending.id,
        invoiceNumber: recentPending.invoice_number,
        provider,
        checkoutUrl: recentPending.checkout_url,
        order: toOrderDto(recentPending),
      },
    };
  }

  const orderId = generateOrderId();
  const invoiceNumber = generateInvoiceNumber(nowMs);
  const cleanOrigin = params.workerOrigin.trim().replace(/\/+$/, '');
  const returnSuccessUrl = `${cleanOrigin}/api/billing/return?provider=${provider}&orderId=${encodeURIComponent(orderId)}`;
  const returnCancelUrl = `${cleanOrigin}/api/billing/return?provider=${provider}&orderId=${encodeURIComponent(orderId)}&canceled=1`;

  await env.DB.prepare(
    `INSERT INTO billing_orders
       (id, user_id, user_email, provider, plan_code, tier, duration_days, currency, amount_minor, status, invoice_number, metadata_json, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
  )
    .bind(
      orderId,
      params.userId,
      params.email,
      provider,
      sku.code,
      sku.tier,
      sku.durationDays,
      currency,
      amountMinor,
      invoiceNumber,
      JSON.stringify({ planName: sku.name, interval: sku.interval }),
      nowMs,
      nowMs,
    )
    .run();

  try {
    let providerOrderId = '';
    let checkoutUrl = '';

    if (provider === 'razorpay') {
      const authToken = btoa(`${(env.RAZORPAY_KEY_ID || '').trim()}:${(env.RAZORPAY_KEY_SECRET || '').trim()}`);
      const expireBySec = Math.floor(nowMs / 1000) + 24 * 3600;
      const resp = await fetchFn('https://api.razorpay.com/v1/payment_links', {
        method: 'POST',
        signal: withTimeoutSignal(12_000),
        headers: {
          Authorization: `Basic ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountMinor,
          currency: 'INR',
          accept_partial: false,
          expire_by: expireBySec,
          reference_id: orderId,
          description: `${sku.name} (${invoiceNumber})`,
          customer: {
            name: (params.displayName || params.email.split('@')[0] || 'TradingIceberg Trader').slice(0, 64),
            email: params.email,
          },
          notify: { sms: false, email: true },
          reminder_enable: false,
          notes: {
            order_id: orderId,
            user_id: params.userId,
            plan_code: sku.code,
            tier: sku.tier,
            duration_days: sku.durationDays === null ? 'LIFETIME' : String(sku.durationDays),
            invoice_number: invoiceNumber,
          },
          callback_url: returnSuccessUrl,
          callback_method: 'get',
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        id?: string;
        short_url?: string;
        error?: { description?: string };
      };
      if (!resp.ok || !json.id || !json.short_url) {
        logBillingEvent('error', 'billing_razorpay_create_failed', {
          orderId,
          httpStatus: resp.status,
          gatewayError: json.error?.description || 'unknown',
        });
        throw new Error('Razorpay checkout could not be initialized. Please retry or use Stripe.');
      }
      if (!isTrustedHostedCheckoutUrl(json.short_url, 'razorpay')) {
        throw new Error('Razorpay returned an untrusted checkout URL.');
      }
      providerOrderId = json.id;
      checkoutUrl = json.short_url;
    } else {
      const form = new URLSearchParams();
      form.set('mode', 'payment');
      form.set('client_reference_id', orderId);
      form.set('customer_email', params.email);
      form.set('success_url', `${returnSuccessUrl}&session_id={CHECKOUT_SESSION_ID}`);
      form.set('cancel_url', returnCancelUrl);
      form.set('line_items[0][price_data][currency]', 'usd');
      form.set('line_items[0][price_data][unit_amount]', String(amountMinor));
      form.set('line_items[0][price_data][product_data][name]', sku.name);
      form.set('line_items[0][price_data][product_data][description]', sku.description.slice(0, 240));
      form.set('line_items[0][quantity]', '1');
      // Attach metadata on BOTH the Checkout Session AND the underlying PaymentIntent/Charge (required for charge.refunded / charge.dispute.created!)
      form.set('metadata[order_id]', orderId);
      form.set('metadata[user_id]', params.userId);
      form.set('metadata[plan_code]', sku.code);
      form.set('metadata[tier]', sku.tier);
      form.set('metadata[duration_days]', sku.durationDays === null ? 'LIFETIME' : String(sku.durationDays));
      form.set('metadata[invoice_number]', invoiceNumber);
      form.set('payment_intent_data[metadata][order_id]', orderId);
      form.set('payment_intent_data[metadata][user_id]', params.userId);
      form.set('payment_intent_data[metadata][plan_code]', sku.code);
      form.set('payment_intent_data[metadata][invoice_number]', invoiceNumber);

      const resp = await fetchFn('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        signal: withTimeoutSignal(12_000),
        headers: {
          Authorization: `Bearer ${(env.STRIPE_SECRET_KEY || '').trim()}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': orderId,
        },
        body: form.toString(),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        id?: string;
        url?: string;
        error?: { message?: string };
      };
      if (!resp.ok || !json.id || !json.url) {
        logBillingEvent('error', 'billing_stripe_create_failed', {
          orderId,
          httpStatus: resp.status,
          gatewayError: json.error?.message || 'unknown',
        });
        throw new Error('Stripe checkout could not be initialized. Please retry or use Razorpay.');
      }
      if (!isTrustedHostedCheckoutUrl(json.url, 'stripe')) {
        throw new Error('Stripe returned an untrusted checkout URL.');
      }
      providerOrderId = json.id;
      checkoutUrl = json.url;
    }

    await env.DB.prepare(
      `UPDATE billing_orders SET provider_order_id = ?, checkout_url = ?, updated_at_ms = ? WHERE id = ?`,
    )
      .bind(providerOrderId, checkoutUrl, Date.now(), orderId)
      .run();

    const updated = await env.DB.prepare('SELECT * FROM billing_orders WHERE id = ?')
      .bind(orderId)
      .first<RawBillingOrderRow>();

    logBillingEvent('info', 'billing_checkout_created', {
      orderId,
      invoiceNumber,
      provider,
      planCode: sku.code,
      amountMinor,
      currency,
    });

    return {
      status: 200,
      body: {
        ok: true,
        orderId,
        invoiceNumber,
        provider,
        checkoutUrl,
        order: updated ? toOrderDto(updated) : null,
      },
    };
  } catch (err) {
    await env.DB.prepare(`UPDATE billing_orders SET status = 'FAILED', updated_at_ms = ? WHERE id = ?`)
      .bind(Date.now(), orderId)
      .run()
      .catch(() => {});
    const isSafeMessage =
      err instanceof Error &&
      (err.message.includes('checkout could not be initialized') ||
        err.message.includes('untrusted checkout URL'));
    return {
      status: 502,
      body: {
        ok: false,
        error: isSafeMessage ? err.message : 'Payment gateway checkout creation failed. Please try again.',
      },
    };
  }
}

async function hasProcessedWebhookEvent(
  env: WorkerEnv,
  provider: BillingProviderId,
  eventId: string,
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT event_id FROM billing_webhook_events WHERE provider = ? AND event_id = ?`,
  )
    .bind(provider, eventId)
    .first<{ event_id: string }>();
  return Boolean(row?.event_id);
}

async function recordProcessedWebhookEvent(
  env: WorkerEnv,
  provider: BillingProviderId,
  eventId: string,
  eventType: string,
  orderId: string | null,
  nowMs: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO billing_webhook_events (provider, event_id, event_type, order_id, processed_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(provider, eventId, eventType, orderId, nowMs)
    .run();
}

async function finalizePaidOrderAtomically(
  env: WorkerEnv,
  order: RawBillingOrderRow,
  params: {
    providerPaymentId: string | null;
    paidAmountMinor: number;
    paidCurrency: string;
    nowMs: number;
    waitUntil?: (promise: Promise<unknown>) => void;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  alreadyPaid?: boolean;
  activated?: boolean;
  flaggedForReview?: boolean;
  error?: string;
}> {
  if (order.status === 'PAID') {
    // M1: Backfill provider_payment_id if an earlier payment_link.paid/sync event missed it so future refunds always match!
    if (!order.provider_payment_id && params.providerPaymentId) {
      await env.DB.prepare(
        `UPDATE billing_orders SET provider_payment_id = ?, updated_at_ms = ? WHERE id = ? AND provider_payment_id IS NULL`,
      )
        .bind(params.providerPaymentId, params.nowMs, order.id)
        .run()
        .catch(() => {});
    }
    return { ok: true, alreadyPaid: true, activated: false };
  }
  if (order.status === 'REFUNDED') {
    return { ok: true, alreadyPaid: false, activated: false, flaggedForReview: true };
  }
  const cleanCurr = params.paidCurrency.trim().toUpperCase();
  if (!cleanCurr || cleanCurr !== order.currency.toUpperCase()) {
    return {
      ok: false,
      error: `Payment currency mismatch (expected ${order.currency}, got ${cleanCurr || 'MISSING'}).`,
    };
  }
  if (!Number.isFinite(params.paidAmountMinor) || params.paidAmountMinor < Number(order.amount_minor)) {
    return {
      ok: false,
      error: `Underpaid order rejected (expected ${order.amount_minor}, got ${params.paidAmountMinor}).`,
    };
  }

  // Atomic state transition prevents double-stacking even if webhook + return-sync race concurrently
  const updRes = await env.DB.prepare(
    `UPDATE billing_orders
     SET status = 'PAID', provider_payment_id = COALESCE(?, provider_payment_id), paid_at_ms = ?, updated_at_ms = ?
     WHERE id = ? AND status IN ('PENDING', 'FAILED')`,
  )
    .bind(params.providerPaymentId, params.nowMs, params.nowMs, order.id)
    .run();

  if (!updRes?.success) {
    throw new Error('Failed to persist paid order status in D1.');
  }
  const changes = Number((updRes?.meta as { changes?: number } | undefined)?.changes ?? 0);
  if (changes === 0) {
    const latest = await env.DB.prepare('SELECT status FROM billing_orders WHERE id = ?')
      .bind(order.id)
      .first<{ status?: string }>();
    if (latest?.status === 'PAID') {
      return { ok: true, alreadyPaid: true, activated: false };
    }
    logBillingEvent('warn', 'billing_paid_on_non_pending_order', {
      orderId: order.id,
      provider: order.provider,
      observedStatus: latest?.status || order.status,
    });
    return { ok: true, alreadyPaid: false, activated: false, flaggedForReview: true };
  }

  // H10: If the user deleted their account (GDPR Art.17 -> user_id = NULL) while checkout was in flight,
  // keep the order marked PAID and flag for manual refund instead of looping 500 forever!
  if (!order.user_id) {
    logBillingEvent('warn', 'billing_payment_on_deleted_account', {
      orderId: order.id,
      provider: order.provider,
      invoiceNumber: order.invoice_number,
    });
    return { ok: true, activated: false, flaggedForReview: true };
  }

  const targetTier = order.tier as Exclude<LicenseTier, 'FREE'>;
  let actRes: Awaited<ReturnType<typeof activatePaidEntitlementForUser>>;
  try {
    actRes = await activatePaidEntitlementForUser(env, {
      userId: order.user_id,
      email: order.user_email,
      provider: order.provider === 'stripe' ? 'stripe' : 'razorpay',
      orderId: order.id,
      invoiceNumber: order.invoice_number,
      planCode: order.plan_code,
      tier: targetTier,
      durationDays: order.duration_days,
      amountMinor: Number(order.amount_minor),
      currency: order.currency,
      providerPaymentId: params.providerPaymentId,
      nowMs: params.nowMs,
    });
  } catch (err) {
    // Compensating rollback to PENDING on transient D1 failure so provider webhook retry succeeds cleanly
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'PENDING', paid_at_ms = NULL, updated_at_ms = ? WHERE id = ? AND paid_at_ms = ?`,
    )
      .bind(Date.now(), order.id, params.nowMs)
      .run()
      .catch(() => {});
    throw err;
  }

  // Post-commit metadata updates & receipt emails run OUTSIDE the rollback catch so a non-fatal
  // email/metadata blip can NEVER roll back an already-committed entitlement!
  if (actRes.suspended) {
    logBillingEvent('warn', 'billing_payment_on_suspended_account', {
      orderId: order.id,
      provider: order.provider,
    });
    return { ok: true, activated: false, flaggedForReview: true };
  }
  if (actRes.priorTier || actRes.keptHigherTier) {
    try {
      const parsedMeta = JSON.parse(order.metadata_json || '{}') as Record<string, unknown>;
      if (actRes.priorTier) {
        parsedMeta.priorTier = actRes.priorTier;
        parsedMeta.priorExpiresAtMs = actRes.priorExpiresAtMs ?? null;
        parsedMeta.proratedFromLiteDays = actRes.proratedFromLiteDays ?? 0;
      }
      if (actRes.keptHigherTier) {
        parsedMeta.needsManualRefund = true;
      }
      await env.DB.prepare(
        `UPDATE billing_orders SET metadata_json = ?, updated_at_ms = ? WHERE id = ?`,
      )
        .bind(JSON.stringify(parsedMeta), params.nowMs, order.id)
        .run()
        .catch(() => {});
    } catch {
      // Non-fatal metadata persistence
    }
  }
  if (actRes.activated || actRes.keptHigherTier) {
    scheduleReceiptEmail(env, order, fetchFn, params.waitUntil);
  }
  logBillingEvent('info', 'billing_order_activated', {
    orderId: order.id,
    provider: order.provider,
    tier: actRes.tier,
    activated: actRes.activated,
    keptHigherTier: Boolean(actRes.keptHigherTier),
  });
  return { ok: actRes.ok, activated: actRes.activated, error: actRes.error };
}

async function processOrderRefundAtomically(
  env: WorkerEnv,
  order: RawBillingOrderRow,
  params: {
    provider: BillingProviderId;
    reason: string;
    eventType: 'PAYMENT_REFUNDED' | 'PAYMENT_DISPUTED';
    nowMs: number;
  },
): Promise<{ refunded: boolean; downgradedToFree: boolean; downgradedUserId: string | null }> {
  if (order.status === 'REFUNDED') {
    return { refunded: false, downgradedToFree: false, downgradedUserId: null };
  }
  const wasPaid = order.status === 'PAID';
  const updRes = await env.DB.prepare(
    `UPDATE billing_orders
     SET status = 'REFUNDED', refunded_at_ms = ?, updated_at_ms = ?
     WHERE id = ? AND status IN ('PAID', 'PENDING', 'FAILED')`,
  )
    .bind(params.nowMs, params.nowMs, order.id)
    .run();

  if (!updRes?.success) {
    throw new Error('Failed to persist refunded order status in D1.');
  }
  const changes = Number((updRes?.meta as { changes?: number } | undefined)?.changes ?? 0);
  if (changes === 0) {
    return { refunded: false, downgradedToFree: false, downgradedUserId: null };
  }

  if (!wasPaid || !order.user_id) {
    // Out-of-order refund arrived before PAID, or user deleted account — mark REFUNDED cleanly
    return { refunded: true, downgradedToFree: false, downgradedUserId: null };
  }

  let priorTier: LicenseTier | null = null;
  let priorExpiresAtMs: number | null = null;
  let proratedFromLiteDays = 0;
  try {
    const meta = JSON.parse(order.metadata_json || '{}') as {
      priorTier?: LicenseTier;
      priorExpiresAtMs?: number | null;
      proratedFromLiteDays?: number;
    };
    if (meta.priorTier) priorTier = meta.priorTier;
    if (typeof meta.priorExpiresAtMs === 'number') priorExpiresAtMs = meta.priorExpiresAtMs;
    if (typeof meta.proratedFromLiteDays === 'number') proratedFromLiteDays = meta.proratedFromLiteDays;
  } catch {
    // ignore malformed metadata
  }

  try {
    const rev = await revokeEntitlementForRefundedOrder(env, {
      userId: order.user_id,
      email: order.user_email,
      provider: params.provider,
      orderId: order.id,
      invoiceNumber: order.invoice_number,
      orderTier: order.tier as Exclude<LicenseTier, 'FREE'>,
      orderDurationDays: order.duration_days,
      priorTier,
      priorExpiresAtMs,
      proratedFromLiteDays,
      reason: params.reason,
      eventType: params.eventType,
      nowMs: params.nowMs,
    });
    logBillingEvent('info', 'billing_order_refunded', {
      orderId: order.id,
      provider: params.provider,
      eventType: params.eventType,
      downgraded: rev.downgraded,
      downgradedToFree: rev.downgradedToFree,
    });
    return {
      refunded: true,
      downgradedToFree: rev.downgradedToFree,
      downgradedUserId: rev.downgradedToFree ? order.user_id : null,
    };
  } catch (err) {
    // Compensating rollback so webhook retry can cleanly complete entitlement revocation
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'PAID', refunded_at_ms = NULL, updated_at_ms = ? WHERE id = ? AND refunded_at_ms = ?`,
    )
      .bind(Date.now(), order.id, params.nowMs)
      .run()
      .catch(() => {});
    throw err;
  }
}

async function lookupOrderForWebhook(
  env: WorkerEnv,
  provider: BillingProviderId,
  refs: { orderId?: string | null; providerOrderId?: string | null; providerPaymentId?: string | null },
): Promise<RawBillingOrderRow | null> {
  if (refs.orderId) {
    const byId = await env.DB.prepare('SELECT * FROM billing_orders WHERE id = ? AND provider = ?')
      .bind(refs.orderId.trim(), provider)
      .first<RawBillingOrderRow>();
    if (byId) return byId;
  }
  if (refs.providerOrderId) {
    const byProvOrder = await env.DB.prepare(
      'SELECT * FROM billing_orders WHERE provider = ? AND provider_order_id = ?',
    )
      .bind(provider, refs.providerOrderId.trim())
      .first<RawBillingOrderRow>();
    if (byProvOrder) return byProvOrder;
  }
  if (refs.providerPaymentId) {
    const byPay = await env.DB.prepare(
      'SELECT * FROM billing_orders WHERE provider = ? AND provider_payment_id = ?',
    )
      .bind(provider, refs.providerPaymentId.trim())
      .first<RawBillingOrderRow>();
    if (byPay) return byPay;
  }
  return null;
}

export async function handleRazorpayWebhook(
  env: WorkerEnv,
  params: {
    rawBody: string;
    signatureHeader: string | null;
    eventIdHeader?: string | null;
    nowMs?: number;
    waitUntil?: (promise: Promise<unknown>) => void;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown>; downgradedUserId?: string | null }> {
  const secret = (env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return { status: 503, body: { ok: false, error: 'Razorpay webhook secret not configured.' } };
  }
  const sigValid = await verifyRazorpayWebhookSignature(
    params.rawBody,
    params.signatureHeader,
    secret,
    env.RAZORPAY_WEBHOOK_SECRET_PREV,
  );
  if (!sigValid) {
    logBillingEvent('warn', 'billing_razorpay_invalid_signature', {});
    return { status: 401, body: { ok: false, error: 'Invalid Razorpay webhook signature.' } };
  }

  let payload: Record<string, any>;
  try {
    payload = JSON.parse(params.rawBody) as Record<string, any>;
  } catch {
    return { status: 400, body: { ok: false, error: 'Malformed Razorpay webhook JSON.' } };
  }

  await ensureBillingSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const eventType = String(payload?.event || '').trim();
  const plinkEntity = payload?.payload?.payment_link?.entity;
  const paymentEntity = payload?.payload?.payment?.entity;
  const refundEntity = payload?.payload?.refund?.entity;
  const disputeEntity = payload?.payload?.dispute?.entity;

  const orderIdRef =
    String(
      plinkEntity?.reference_id ||
        plinkEntity?.notes?.order_id ||
        paymentEntity?.notes?.order_id ||
        refundEntity?.notes?.order_id ||
        disputeEntity?.notes?.order_id ||
        '',
    ).trim() || null;
  const providerOrderId = String(plinkEntity?.id || '').trim() || null;
  const providerPaymentId =
    String(paymentEntity?.id || refundEntity?.payment_id || disputeEntity?.payment_id || '').trim() || null;

  const explicitEventId = (params.eventIdHeader || '').trim();
  const eventId =
    explicitEventId ||
    `${eventType}:${refundEntity?.id || disputeEntity?.id || providerPaymentId || providerOrderId || (await sha256Hex(params.rawBody)).slice(0, 24)}`;

  if (await hasProcessedWebhookEvent(env, 'razorpay', eventId)) {
    return { status: 200, body: { ok: true, duplicate: true, eventId } };
  }

  const order = await lookupOrderForWebhook(env, 'razorpay', {
    orderId: orderIdRef,
    providerOrderId,
    providerPaymentId,
  });
  if (!order) {
    return { status: 200, body: { ok: true, ignored: true, reason: 'order_not_found' } };
  }

  if (eventType === 'payment_link.paid' || eventType === 'payment.captured') {
    // Verify explicit captured/paid state when provided in the entity payload
    if (eventType === 'payment_link.paid' && plinkEntity?.status && String(plinkEntity.status).toLowerCase() !== 'paid') {
      await recordProcessedWebhookEvent(env, 'razorpay', eventId, eventType, order.id, nowMs);
      return { status: 200, body: { ok: true, ignored: true, reason: 'payment_link_not_paid' } };
    }
    if (eventType === 'payment.captured' && paymentEntity?.status && String(paymentEntity.status).toLowerCase() !== 'captured') {
      await recordProcessedWebhookEvent(env, 'razorpay', eventId, eventType, order.id, nowMs);
      return { status: 200, body: { ok: true, ignored: true, reason: 'payment_not_captured' } };
    }
    const paidAmount = Number(
      paymentEntity?.amount ??
        plinkEntity?.amount_paid ??
        (String(plinkEntity?.status || '').toLowerCase() === 'paid' ? plinkEntity?.amount : 0) ??
        0,
    );
    const paidCurrency = String(paymentEntity?.currency ?? plinkEntity?.currency ?? '');
    const fin = await finalizePaidOrderAtomically(
      env,
      order,
      {
        providerPaymentId,
        paidAmountMinor: paidAmount,
        paidCurrency,
        nowMs,
        waitUntil: params.waitUntil,
      },
      fetchFn,
    );
    if (!fin.ok) {
      return { status: 400, body: { ok: false, error: fin.error } };
    }
    await recordProcessedWebhookEvent(env, 'razorpay', eventId, eventType, order.id, nowMs);
    return {
      status: 200,
      body: {
        ok: true,
        orderId: order.id,
        activated: Boolean(fin.activated),
        alreadyPaid: Boolean(fin.alreadyPaid),
        ...(fin.flaggedForReview ? { flaggedForReview: true } : {}),
      },
    };
  }

  if (eventType === 'payment_link.cancelled' || eventType === 'payment_link.expired') {
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE id = ? AND status IN ('PENDING', 'FAILED')`,
    )
      .bind(nowMs, order.id)
      .run();
    await recordProcessedWebhookEvent(env, 'razorpay', eventId, eventType, order.id, nowMs);
    return { status: 200, body: { ok: true, orderId: order.id, status: 'CANCELED' } };
  }

  if (eventType === 'payment.failed') {
    // Razorpay Payment Links allow the user to retry on the SAME link after a failed UPI/card attempt,
    // so keep status = 'PENDING' and record the failure reason in metadata_json until link expires/cancels!
    let nextMeta = order.metadata_json || '{}';
    try {
      const parsed = JSON.parse(nextMeta) as Record<string, unknown>;
      parsed.lastFailureReason = String(paymentEntity?.error_description || paymentEntity?.error_code || 'payment_failed').slice(0, 120);
      parsed.lastFailureAtMs = nowMs;
      nextMeta = JSON.stringify(parsed);
    } catch {
      // Keep original metadata
    }
    await env.DB.prepare(
      `UPDATE billing_orders SET metadata_json = ?, updated_at_ms = ? WHERE id = ? AND status = 'PENDING'`,
    )
      .bind(nextMeta, nowMs, order.id)
      .run();
    await recordProcessedWebhookEvent(env, 'razorpay', eventId, eventType, order.id, nowMs);
    return { status: 200, body: { ok: true, orderId: order.id, retryableFailureRecorded: true } };
  }

  // M2: Revoke on settled `refund.processed` or `payment.dispute.created` (ignore unsettled `refund.created` so failed refunds don't nuke plans)
  if (eventType === 'refund.processed' || eventType === 'payment.dispute.created') {
    const isDispute = eventType === 'payment.dispute.created';
    const refundFailed = !isDispute && String(refundEntity?.status || '').toLowerCase() === 'failed';
    const cumulativeFromGateway = Number(paymentEntity?.amount_refunded ?? 0);
    const sliceRefunded = Number(refundEntity?.amount ?? 0);
    const refundStatusFull = String(paymentEntity?.refund_status || '').toLowerCase() === 'full';

    // Persist cumulative refunded minor units in metadata_json so split refunds still hit >= order.amount_minor even if paymentEntity omits amount_refunded
    let trackedCumulative = 0;
    if (!isDispute && !refundFailed && Number.isFinite(sliceRefunded) && sliceRefunded > 0) {
      try {
        const meta = JSON.parse(order.metadata_json || '{}') as Record<string, unknown>;
        const prevRefunded = Number(meta.refundedMinor ?? 0) || 0;
        trackedCumulative = Math.max(prevRefunded + sliceRefunded, Number.isFinite(cumulativeFromGateway) ? cumulativeFromGateway : 0);
        meta.refundedMinor = trackedCumulative;
        await env.DB.prepare(`UPDATE billing_orders SET metadata_json = ?, updated_at_ms = ? WHERE id = ?`)
          .bind(JSON.stringify(meta), nowMs, order.id)
          .run()
          .catch(() => {});
      } catch {
        trackedCumulative = sliceRefunded;
      }
    }

    const isFullRefund =
      !refundFailed &&
      (isDispute ||
        refundStatusFull ||
        (Number.isFinite(cumulativeFromGateway) && cumulativeFromGateway >= Number(order.amount_minor)) ||
        trackedCumulative >= Number(order.amount_minor) ||
        (Number.isFinite(sliceRefunded) && sliceRefunded >= Number(order.amount_minor)));

    let downgradedUserId: string | null = null;
    let refunded = false;
    if (isFullRefund) {
      const res = await processOrderRefundAtomically(env, order, {
        provider: 'razorpay',
        reason: eventType,
        eventType: isDispute ? 'PAYMENT_DISPUTED' : 'PAYMENT_REFUNDED',
        nowMs,
      });
      refunded = res.refunded;
      downgradedUserId = res.downgradedUserId;
    }
    await recordProcessedWebhookEvent(env, 'razorpay', eventId, eventType, order.id, nowMs);
    return {
      status: 200,
      body: { ok: true, orderId: order.id, refunded },
      downgradedUserId,
    };
  }

  await recordProcessedWebhookEvent(env, 'razorpay', eventId, eventType, order.id, nowMs);
  return { status: 200, body: { ok: true, ignored: true, eventType } };
}

export async function handleStripeWebhook(
  env: WorkerEnv,
  params: {
    rawBody: string;
    signatureHeader: string | null;
    nowMs?: number;
    waitUntil?: (promise: Promise<unknown>) => void;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown>; downgradedUserId?: string | null }> {
  const secret = (env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return { status: 503, body: { ok: false, error: 'Stripe webhook secret not configured.' } };
  }
  const nowMs = params.nowMs ?? Date.now();
  const sigValid = await verifyStripeWebhookSignature(
    params.rawBody,
    params.signatureHeader,
    secret,
    Math.floor(nowMs / 1000),
    env.STRIPE_WEBHOOK_SECRET_PREV,
  );
  if (!sigValid) {
    logBillingEvent('warn', 'billing_stripe_invalid_signature', {});
    return { status: 401, body: { ok: false, error: 'Invalid or expired Stripe webhook signature.' } };
  }

  let payload: Record<string, any>;
  try {
    payload = JSON.parse(params.rawBody) as Record<string, any>;
  } catch {
    return { status: 400, body: { ok: false, error: 'Malformed Stripe webhook JSON.' } };
  }

  await ensureBillingSchema(env);
  const eventId = String(payload?.id || '').trim();
  const eventType = String(payload?.type || '').trim();
  const obj = payload?.data?.object ?? {};

  if (!eventId) {
    return { status: 400, body: { ok: false, error: 'Missing Stripe event id.' } };
  }
  if (await hasProcessedWebhookEvent(env, 'stripe', eventId)) {
    return { status: 200, body: { ok: true, duplicate: true, eventId } };
  }

  const isDisputeEvent = eventType.startsWith('charge.dispute.');
  let orderIdRef =
    String(obj?.client_reference_id || obj?.metadata?.order_id || '').trim() || null;
  const providerOrderId =
    (eventType.startsWith('checkout.session.') ? String(obj?.id || '').trim() : '') || null;
  const rawPi =
    typeof obj?.payment_intent === 'string'
      ? obj.payment_intent
      : typeof obj?.payment_intent?.id === 'string'
        ? obj.payment_intent.id
        : '';
  // Never treat a Dispute ID (`dp_...`) as a payment ID!
  let providerPaymentId =
    String(rawPi || (!isDisputeEvent && eventType.startsWith('charge.') ? obj?.id : '') || '').trim() || null;

  let order = await lookupOrderForWebhook(env, 'stripe', {
    orderId: orderIdRef,
    providerOrderId,
    providerPaymentId,
  });

  // Fallback for `charge.dispute.created`: Dispute objects carry `charge: "ch_..."`, so fetch the Charge to recover `payment_intent` & `metadata.order_id`
  if (!order && isDisputeEvent && typeof obj?.charge === 'string' && (env.STRIPE_SECRET_KEY || '').trim()) {
    const chargeResp = await fetchFn(
      `https://api.stripe.com/v1/charges/${encodeURIComponent(obj.charge)}`,
      {
        method: 'GET',
        signal: withTimeoutSignal(8_000),
        headers: { Authorization: `Bearer ${(env.STRIPE_SECRET_KEY || '').trim()}` },
      },
    ).catch(() => null);
    // H4: Fail with HTTP 503 on transient Stripe API outage so Stripe retries instead of permanently dropping a chargeback!
    if (!chargeResp || (!chargeResp.ok && chargeResp.status !== 404)) {
      logBillingEvent('error', 'billing_stripe_dispute_charge_lookup_failed', {
        eventId,
        chargeId: obj.charge,
        httpStatus: chargeResp?.status ?? 0,
      });
      return {
        status: 503,
        body: { ok: false, error: 'Temporary Stripe Charge lookup failure; please retry webhook.' },
      };
    }
    if (chargeResp.ok) {
      const chargeJson = (await chargeResp.json().catch(() => null)) as {
        payment_intent?: string;
        metadata?: { order_id?: string };
      } | null;
      if (chargeJson) {
        orderIdRef = String(chargeJson.metadata?.order_id || '').trim() || orderIdRef;
        providerPaymentId = String(chargeJson.payment_intent || '').trim() || providerPaymentId;
        order = await lookupOrderForWebhook(env, 'stripe', {
          orderId: orderIdRef,
          providerPaymentId,
        });
      }
    }
  }

  if (!order) {
    return { status: 200, body: { ok: true, ignored: true, reason: 'order_not_found' } };
  }

  if (eventType === 'checkout.session.completed' || eventType === 'checkout.session.async_payment_succeeded') {
    const paymentStatus = String(obj?.payment_status || '').toLowerCase();
    if (paymentStatus !== 'paid') {
      await recordProcessedWebhookEvent(env, 'stripe', eventId, eventType, order.id, nowMs);
      return { status: 200, body: { ok: true, orderId: order.id, pendingPayment: true } };
    }
    const paidAmount = Number(obj?.amount_total ?? 0);
    const paidCurrency = String(obj?.currency || '').toUpperCase();
    const fin = await finalizePaidOrderAtomically(
      env,
      order,
      {
        providerPaymentId,
        paidAmountMinor: paidAmount,
        paidCurrency,
        nowMs,
        waitUntil: params.waitUntil,
      },
      fetchFn,
    );
    if (!fin.ok) {
      return { status: 400, body: { ok: false, error: fin.error } };
    }
    await recordProcessedWebhookEvent(env, 'stripe', eventId, eventType, order.id, nowMs);
    return {
      status: 200,
      body: {
        ok: true,
        orderId: order.id,
        activated: Boolean(fin.activated),
        alreadyPaid: Boolean(fin.alreadyPaid),
        ...(fin.flaggedForReview ? { flaggedForReview: true } : {}),
      },
    };
  }

  if (eventType === 'checkout.session.expired') {
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE id = ? AND status IN ('PENDING', 'FAILED')`,
    )
      .bind(nowMs, order.id)
      .run();
    await recordProcessedWebhookEvent(env, 'stripe', eventId, eventType, order.id, nowMs);
    return { status: 200, body: { ok: true, orderId: order.id, status: 'CANCELED' } };
  }

  if (eventType === 'checkout.session.async_payment_failed') {
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'FAILED', updated_at_ms = ? WHERE id = ? AND status = 'PENDING'`,
    )
      .bind(nowMs, order.id)
      .run();
    await recordProcessedWebhookEvent(env, 'stripe', eventId, eventType, order.id, nowMs);
    return { status: 200, body: { ok: true, orderId: order.id, status: 'FAILED' } };
  }

  if (eventType === 'charge.refunded' || eventType === 'charge.dispute.created') {
    const refundedFull =
      eventType === 'charge.dispute.created' ||
      Boolean(obj?.refunded) ||
      Number(obj?.amount_refunded ?? 0) >= Number(order.amount_minor);
    let downgradedUserId: string | null = null;
    let refunded = false;
    if (refundedFull) {
      const res = await processOrderRefundAtomically(env, order, {
        provider: 'stripe',
        reason: eventType,
        eventType: eventType === 'charge.dispute.created' ? 'PAYMENT_DISPUTED' : 'PAYMENT_REFUNDED',
        nowMs,
      });
      refunded = res.refunded;
      downgradedUserId = res.downgradedUserId;
    }
    await recordProcessedWebhookEvent(env, 'stripe', eventId, eventType, order.id, nowMs);
    return {
      status: 200,
      body: { ok: true, orderId: order.id, refunded },
      downgradedUserId,
    };
  }

  await recordProcessedWebhookEvent(env, 'stripe', eventId, eventType, order.id, nowMs);
  return { status: 200, body: { ok: true, ignored: true, eventType } };
}

/**
 * Direct server-to-provider verification for instant post-checkout unlock while webhook
 * delivery is in flight (supports PENDING and retryable FAILED orders).
 */
export async function syncBillingOrderStatus(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    isAdmin: boolean;
    orderId: string;
    deviceId?: string | null;
    nowMs?: number;
    waitUntil?: (promise: Promise<unknown>) => void;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureBillingSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const cleanOrderId = String(params.orderId || '').trim();
  if (!isValidBillingOrderId(cleanOrderId)) {
    return { status: 400, body: { ok: false, error: 'Valid orderId is required.' } };
  }

  const order = await env.DB.prepare('SELECT * FROM billing_orders WHERE id = ? AND user_id = ?')
    .bind(cleanOrderId, params.userId)
    .first<RawBillingOrderRow>();
  if (!order) {
    return { status: 404, body: { ok: false, error: 'Order not found.' } };
  }

  if ((order.status === 'PENDING' || order.status === 'FAILED') && order.provider_order_id) {
    if (order.provider === 'razorpay' && isRazorpayConfigured(env)) {
      const authToken = btoa(`${(env.RAZORPAY_KEY_ID || '').trim()}:${(env.RAZORPAY_KEY_SECRET || '').trim()}`);
      const resp = await fetchFn(
        `https://api.razorpay.com/v1/payment_links/${encodeURIComponent(order.provider_order_id)}`,
        {
          method: 'GET',
          signal: withTimeoutSignal(8_000),
          headers: { Authorization: `Basic ${authToken}` },
        },
      ).catch(() => null);
      if (resp?.ok) {
        const plink = (await resp.json().catch(() => null)) as {
          status?: string;
          reference_id?: string;
          amount_paid?: number;
          amount?: number;
          currency?: string;
          payments?: Array<{ payment_id?: string; status?: string }>;
        } | null;
        const refMatches = !plink?.reference_id || plink.reference_id === order.id;
        if (plink?.status === 'paid' && refMatches) {
          const payId =
            plink.payments?.find((p) => String(p?.status || '').toLowerCase() === 'captured')?.payment_id ||
            plink.payments?.[0]?.payment_id ||
            null;
          await finalizePaidOrderAtomically(
            env,
            order,
            {
              providerPaymentId: payId,
              paidAmountMinor: Number(plink.amount_paid ?? plink.amount ?? 0),
              paidCurrency: String(plink.currency || ''),
              nowMs,
              waitUntil: params.waitUntil,
            },
            fetchFn,
          );
        } else if ((plink?.status === 'cancelled' || plink?.status === 'expired') && refMatches) {
          await env.DB.prepare(
            `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE id = ? AND status IN ('PENDING', 'FAILED')`,
          )
            .bind(nowMs, order.id)
            .run();
        }
      }
    } else if (order.provider === 'stripe' && isStripeConfigured(env)) {
      const resp = await fetchFn(
        `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(order.provider_order_id)}`,
        {
          method: 'GET',
          signal: withTimeoutSignal(8_000),
          headers: { Authorization: `Bearer ${(env.STRIPE_SECRET_KEY || '').trim()}` },
        },
      ).catch(() => null);
      if (resp?.ok) {
        const session = (await resp.json().catch(() => null)) as {
          status?: string;
          client_reference_id?: string;
          payment_status?: string;
          amount_total?: number;
          currency?: string;
          payment_intent?: string;
        } | null;
        const refMatches = !session?.client_reference_id || session.client_reference_id === order.id;
        if (session?.payment_status === 'paid' && refMatches) {
          await finalizePaidOrderAtomically(
            env,
            order,
            {
              providerPaymentId: typeof session.payment_intent === 'string' ? session.payment_intent : null,
              paidAmountMinor: Number(session.amount_total ?? 0),
              paidCurrency: String(session.currency || '').toUpperCase(),
              nowMs,
              waitUntil: params.waitUntil,
            },
            fetchFn,
          );
        } else if (session?.status === 'expired' && refMatches) {
          await env.DB.prepare(
            `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE id = ? AND status IN ('PENDING', 'FAILED')`,
          )
            .bind(nowMs, order.id)
            .run();
        }
      }
    }
  }

  const freshOrder = await env.DB.prepare('SELECT * FROM billing_orders WHERE id = ? AND user_id = ?')
    .bind(cleanOrderId, params.userId)
    .first<RawBillingOrderRow>();
  const licenseStatus = await getUserLicenseStatus(env, {
    userId: params.userId,
    email: params.email,
    isAdmin: params.isAdmin,
    deviceId: params.deviceId,
    nowMs,
  });

  return {
    status: 200,
    body: {
      ok: true,
      order: freshOrder ? toOrderDto(freshOrder) : toOrderDto(order),
      license: licenseStatus,
    },
  };
}

export async function listUserBillingOrders(
  env: WorkerEnv,
  userId: string,
  limit = 25,
): Promise<{ ok: true; orders: BillingOrderDto[] }> {
  await ensureBillingSchema(env);
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 25)));
  const res = await env.DB.prepare(
    `SELECT * FROM billing_orders WHERE user_id = ? ORDER BY created_at_ms DESC LIMIT ?`,
  )
    .bind(userId, safeLimit)
    .all<RawBillingOrderRow>();
  return {
    ok: true,
    orders: (res?.results || []).map(toOrderDto),
  };
}

function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderBillingReturnHtml(params: {
  provider: string;
  orderId: string;
  canceled: boolean;
  webAppOrigin: string;
}): string {
  const parsedProv = parseBillingProvider(params.provider);
  const safeProvider = parsedProv === 'razorpay' ? 'RAZORPAY' : parsedProv === 'stripe' ? 'STRIPE' : 'TRADINGICEBERG BILLING';
  const safeOrderId = isValidBillingOrderId(params.orderId) ? escapeHtml(params.orderId.trim()) : '';
  const cleanWebOrigin = String(params.webAppOrigin || '').trim().replace(/\/+$/, '');
  const safeWebUrl = escapeHtml(
    cleanWebOrigin.startsWith('https://') ? cleanWebOrigin : 'https://tradingiceberg-web.tradingiceberg.workers.dev',
  );
  const title = params.canceled ? 'Checkout Canceled — TradingIceberg' : 'Payment Submitted — TradingIceberg';
  const heading = params.canceled ? 'Checkout Canceled' : 'Payment Received — Activating License';
  const message = params.canceled
    ? 'No charge was captured. You can return to TradingIceberg and retry anytime.'
    : 'Your payment is being verified securely. Switch back to TradingIceberg Desktop, Web, or Mobile — your upgraded plan activates automatically within seconds.';
  const accent = params.canceled ? '#f59e0b' : '#10b981';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title}</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; background:#090d16; color:#f8fafc; font-family:Inter,system-ui,sans-serif; padding:24px; }
    .card { max-width:440px; width:100%; background:#111827; border:1px solid rgba(148,163,184,0.2); border-radius:14px; padding:28px; text-align:center; box-shadow:0 20px 50px rgba(0,0,0,0.5); }
    .badge { display:inline-block; padding:4px 10px; border-radius:999px; font-size:11px; font-weight:700; letter-spacing:0.05em; color:${accent}; background:rgba(255,255,255,0.06); margin-bottom:14px; }
    h1 { margin:0 0 10px; font-size:20px; }
    p { margin:0 0 20px; font-size:13.5px; line-height:1.55; color:#94a3b8; }
    .meta { font-family:monospace; font-size:11.5px; color:#64748b; margin-bottom:20px; }
    .btn { display:inline-block; padding:10px 18px; border-radius:8px; background:#2962ff; color:#fff; text-decoration:none; font-weight:700; font-size:13px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${safeProvider}</div>
    <h1>${heading}</h1>
    <p>${message}</p>
    ${safeOrderId ? `<div class="meta">Order Ref: ${safeOrderId}</div>` : ''}
    <a class="btn" href="${safeWebUrl}">Return to TradingIceberg</a>
  </div>
</body>
</html>`;
}

export async function pruneBillingWebhookEvents(
  db: WorkerEnv['DB'],
  nowMs = Date.now(),
): Promise<{ prunedEvents: number; expiredPendingOrders: number }> {
  const cutoff = nowMs - WEBHOOK_RETENTION_MS;
  const stalePendingCutoff = nowMs - STALE_PENDING_ORDER_MS;
  let prunedEvents = 0;
  let expiredPendingOrders = 0;
  try {
    const res = await db
      .prepare('DELETE FROM billing_webhook_events WHERE processed_at_ms < ?')
      .bind(cutoff)
      .run();
    prunedEvents = Number((res?.meta as { changes?: number } | undefined)?.changes ?? 0);
  } catch {
    // Table may not exist yet
  }
  try {
    const res2 = await db
      .prepare(
        `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE status = 'PENDING' AND created_at_ms < ?`,
      )
      .bind(nowMs, stalePendingCutoff)
      .run();
    expiredPendingOrders = Number((res2?.meta as { changes?: number } | undefined)?.changes ?? 0);
  } catch {
    // Table may not exist yet
  }
  return { prunedEvents, expiredPendingOrders };
}
