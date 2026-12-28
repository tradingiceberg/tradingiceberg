/**
 * Commercial Automated Billing & Payment Webhook Engine (Razorpay INR + Stripe USD).
 *
 * Security & Reliability Guarantees:
 *  1. Zero client-side price tampering: authoritative plan SKUs, tiers, durations & minor-unit
 *     amounts are resolved exclusively on the Cloudflare Worker (`resolveBillingPlanCatalog`).
 *  2. Cryptographic constant-time HMAC-SHA256 verification on both Razorpay (`X-Razorpay-Signature`)
 *     and Stripe (`Stripe-Signature` with strict 5-minute replay tolerance and secret rotation support).
 *  3. Double-layer idempotency:
 *     - `billing_webhook_events (provider, event_id)` deduplicates replayed webhooks.
 *     - Atomic `UPDATE billing_orders SET status = 'PAID' WHERE id = ? AND status IN ('PENDING', 'FAILED')`
 *       checks `meta.changes === 1` so simultaneous webhook + return-sync calls NEVER double-credit days.
 *  4. Amount & currency verification: webhook/sync payloads MUST match the D1 order's currency and
 *     >= `amount_minor` before activating any entitlement.
 *  5. Safe refund/dispute handling: revokes entitlement ONLY if `user_licenses.last_key_id === order.id`.
 */

import {
  activatePaidEntitlementForUser,
  getUserLicenseStatus,
  revokeEntitlementForRefundedOrder,
  type LicenseTier,
} from './commercialLicensing';
import type { WorkerEnv } from './types';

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
  user_id: string;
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
    code: 'PRO_MONTHLY',
    tier: 'PRO',
    name: 'Insiderview Pro (Monthly)',
    description: 'Footprint, Volume & Delta Profiles, Multi-Chart (4x), Bar Replay, Option Chain Pro & 25 Cloud Alerts (30 days).',
    interval: 'monthly',
    durationDays: 30,
    amountInrPaise: 149_900,
    amountUsdCents: 1_900,
  },
  {
    code: 'PRO_YEARLY',
    tier: 'PRO',
    name: 'Insiderview Pro (Annual)',
    description: 'Full 12 months of Insiderview Pro across 2 concurrent devices — save 22% vs monthly.',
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
    description: 'Liquidity Radar Heatmap, Market Profile (TPO), VDT Triple Profile, Insider Pulse, Quant Studio & 3 devices (30 days).',
    interval: 'monthly',
    durationDays: 30,
    amountInrPaise: 349_900,
    amountUsdCents: 4_500,
  },
  {
    code: 'INST_YEARLY',
    tier: 'INSTITUTIONAL',
    name: 'Insiderview Institutional (Annual)',
    description: 'Full 12 months of Institutional / Quant orderflow suite across 3 devices — save 22% vs monthly.',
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
    description: 'Perpetual Institutional / Quant license across 3 devices with zero recurring renewals.',
    interval: 'lifetime',
    durationDays: null,
    amountInrPaise: 4_999_900,
    amountUsdCents: 59_900,
    badge: 'One-Time',
  },
];

const STRIPE_WEBHOOK_TOLERANCE_SEC = 300; // 5-minute replay guard
const WEBHOOK_RETENTION_MS = 90 * 86_400_000;
const initializedBillingDbs = new WeakSet<object>();

export function parseBillingProvider(raw: unknown): BillingProviderId | null {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'razorpay' || clean === 'stripe') return clean;
  return null;
}

export function parseBillingPlanCode(raw: unknown): BillingPlanCode | null {
  const clean = String(raw || '').trim().toUpperCase();
  if (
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

export function resolveBillingPlanCatalog(env: WorkerEnv): BillingPlanSku[] {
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

  return DEFAULT_BILLING_PLANS.map((sku) => {
    const ov = overrides[sku.code];
    const amountInrPaise =
      ov && typeof ov.INR === 'number' && Number.isFinite(ov.INR) && ov.INR >= 100
        ? Math.floor(ov.INR)
        : sku.amountInrPaise;
    const amountUsdCents =
      ov && typeof ov.USD === 'number' && Number.isFinite(ov.USD) && ov.USD >= 50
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
  return Boolean((env.RAZORPAY_KEY_ID || '').trim() && (env.RAZORPAY_KEY_SECRET || '').trim());
}

export function isStripeConfigured(env: WorkerEnv): boolean {
  return Boolean((env.STRIPE_SECRET_KEY || '').trim());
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
        user_id TEXT NOT NULL,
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
        updated_at_ms INTEGER NOT NULL
      )`,
    ),
    env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_billing_orders_user_created ON billing_orders(user_id, created_at_ms DESC)`,
    ),
    env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_billing_orders_provider_ref ON billing_orders(provider, provider_order_id)`,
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
  ]);
  initializedBillingDbs.add(env.DB as object);
}

function toOrderDto(row: RawBillingOrderRow): BillingOrderDto {
  return {
    id: row.id,
    provider: row.provider === 'stripe' ? 'stripe' : 'razorpay',
    planCode: (parseBillingPlanCode(row.plan_code) ?? 'PRO_MONTHLY') as BillingPlanCode,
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

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length % 2 !== 0) return null;
  const out = new Uint8Array(clean.length / 2);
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

async function verifyHmacSha256Hex(message: string, expectedHex: string, secret: string): Promise<boolean> {
  const sigBytes = hexToBytes(expectedHex);
  if (!sigBytes || sigBytes.byteLength !== 32) return false;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const sigCopy = new Uint8Array(sigBytes.byteLength);
    sigCopy.set(sigBytes);
    return await crypto.subtle.verify('HMAC', key, sigCopy, new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

/**
 * Verifies Razorpay's `X-Razorpay-Signature` header (hex HMAC-SHA256 of raw request body)
 * using Web Crypto constant-time verification.
 */
export async function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string,
): Promise<boolean> {
  const sig = String(signatureHeader || '').trim();
  const secret = String(webhookSecret || '').trim();
  if (!sig || !secret) return false;
  return verifyHmacSha256Hex(rawBody, sig, secret);
}

/**
 * Verifies Stripe's `Stripe-Signature` header (`t=<unix>,v1=<hex>[,v1=<hex2>]`) with:
 *  - strict 5-minute timestamp replay window
 *  - constant-time Web Crypto HMAC-SHA256 verification of `${t}.${rawBody}`
 *  - multi-v1 support for zero-downtime webhook secret rotation
 */
export async function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const header = String(signatureHeader || '').trim();
  const secret = String(webhookSecret || '').trim();
  if (!header || !secret) return false;

  let timestampSec: number | null = null;
  const v1Sigs: string[] = [];
  for (const part of header.split(',')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 't') {
      const parsed = Number(val);
      if (Number.isInteger(parsed) && parsed > 0) {
        timestampSec = parsed;
      }
    } else if (key === 'v1' && val) {
      v1Sigs.push(val);
    }
  }

  if (timestampSec === null || v1Sigs.length === 0) return false;
  if (Math.abs(nowSec - timestampSec) > STRIPE_WEBHOOK_TOLERANCE_SEC) return false;

  const signedPayload = `${timestampSec}.${rawBody}`;
  for (const sig of v1Sigs) {
    if (await verifyHmacSha256Hex(signedPayload, sig, secret)) {
      return true;
    }
  }
  return false;
}

function generateInvoiceNumber(nowMs: number): string {
  const d = new Date(nowMs);
  const ym = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  const rnd = new Uint8Array(4);
  crypto.getRandomValues(rnd);
  const suffix = Array.from(rnd)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
    .slice(0, 6);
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

async function sendOptionalPaymentReceiptEmail(
  env: WorkerEnv,
  order: RawBillingOrderRow,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const apiKey = (env.RESEND_API_KEY || '').trim();
  if (!apiKey || !order.user_email) return;
  const from = (env.OTP_FROM_EMAIL || 'Insiderview Billing <onboarding@resend.dev>').trim();
  const formattedAmt =
    order.currency === 'INR'
      ? `₹${(order.amount_minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
      : `$${(order.amount_minor / 100).toFixed(2)} USD`;
  const durationLabel = order.duration_days ? `${order.duration_days} days` : 'Lifetime';
  try {
    await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [order.user_email],
        subject: `Insiderview Payment Receipt · ${order.invoice_number} (${order.tier})`,
        html: `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0b1220;color:#f8fafc;border-radius:12px;">
          <h2 style="margin:0 0 8px;color:#38bdf8;">Payment Confirmed</h2>
          <p style="color:#cbd5e1;font-size:14px;">Your Insiderview commercial license is now active across Desktop, Web, and Mobile.</p>
          <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:13px;">
            <tr><td style="padding:6px 0;color:#94a3b8;">Invoice</td><td style="text-align:right;font-weight:700;">${escapeHtml(order.invoice_number)}</td></tr>
            <tr><td style="padding:6px 0;color:#94a3b8;">Plan</td><td style="text-align:right;font-weight:700;">${escapeHtml(order.tier)} (${escapeHtml(durationLabel)})</td></tr>
            <tr><td style="padding:6px 0;color:#94a3b8;">Amount Paid</td><td style="text-align:right;font-weight:700;">${escapeHtml(formattedAmt)}</td></tr>
            <tr><td style="padding:6px 0;color:#94a3b8;">Gateway</td><td style="text-align:right;">${escapeHtml(order.provider.toUpperCase())}</td></tr>
          </table>
          <p style="font-size:12px;color:#94a3b8;margin-top:16px;">Open Insiderview and click Refresh in License Manager if the plan does not appear within 5 seconds.</p>
        </div>`,
      }),
    });
  } catch {
    // Non-fatal: receipt email delivery must never fail license activation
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

  const catalog = resolveBillingPlanCatalog(env);
  const sku = catalog.find((p) => p.code === planCode);
  if (!sku) {
    return { status: 400, body: { ok: false, error: 'Plan SKU not found.' } };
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
  const tierRank: Record<LicenseTier, number> = { FREE: 0, PRO: 1, INSTITUTIONAL: 2, LIFETIME: 3 };
  if (
    currentStatus.status === 'ACTIVE' &&
    tierRank[currentStatus.effectiveTier] > tierRank[sku.tier]
  ) {
    return {
      status: 409,
      body: {
        ok: false,
        code: 'HIGHER_TIER_ACTIVE',
        error: `You already have an active ${currentStatus.effectiveTier} plan. Renew Institutional or wait until expiry before switching to ${sku.tier}.`,
      },
    };
  }

  const orderId = generateOrderId();
  const invoiceNumber = generateInvoiceNumber(nowMs);
  const currency: 'INR' | 'USD' = provider === 'razorpay' ? 'INR' : 'USD';
  const amountMinor = provider === 'razorpay' ? sku.amountInrPaise : sku.amountUsdCents;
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
      const resp = await fetchFn('https://api.razorpay.com/v1/payment_links', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountMinor,
          currency: 'INR',
          accept_partial: false,
          reference_id: orderId,
          description: `${sku.name} (${invoiceNumber})`,
          customer: {
            name: (params.displayName || params.email.split('@')[0] || 'Insiderview Trader').slice(0, 64),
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
        throw new Error(json.error?.description || `Razorpay checkout creation failed (HTTP ${resp.status}).`);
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
      form.set('metadata[order_id]', orderId);
      form.set('metadata[user_id]', params.userId);
      form.set('metadata[plan_code]', sku.code);
      form.set('metadata[tier]', sku.tier);
      form.set('metadata[duration_days]', sku.durationDays === null ? 'LIFETIME' : String(sku.durationDays));
      form.set('metadata[invoice_number]', invoiceNumber);

      const resp = await fetchFn('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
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
        throw new Error(json.error?.message || `Stripe checkout creation failed (HTTP ${resp.status}).`);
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
    return {
      status: 502,
      body: {
        ok: false,
        error: err instanceof Error ? err.message : 'Payment gateway checkout creation failed.',
      },
    };
  }
}

async function claimWebhookEventOnce(
  env: WorkerEnv,
  provider: BillingProviderId,
  eventId: string,
  eventType: string,
  orderId: string | null,
  nowMs: number,
): Promise<boolean> {
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO billing_webhook_events (provider, event_id, event_type, order_id, processed_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(provider, eventId, eventType, orderId, nowMs)
    .run();
  const changes =
    typeof (res?.meta as { changes?: number } | undefined)?.changes === 'number'
      ? Number((res.meta as { changes: number }).changes)
      : 0;
  return Boolean(res?.success && changes > 0);
}

async function finalizePaidOrderAtomically(
  env: WorkerEnv,
  order: RawBillingOrderRow,
  params: {
    providerPaymentId: string | null;
    paidAmountMinor: number;
    paidCurrency: string;
    nowMs: number;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  alreadyPaid?: boolean;
  activated?: boolean;
  error?: string;
}> {
  if (order.status === 'PAID') {
    return { ok: true, alreadyPaid: true, activated: false };
  }
  const cleanCurr = params.paidCurrency.trim().toUpperCase();
  if (cleanCurr !== order.currency.toUpperCase()) {
    return {
      ok: false,
      error: `Payment currency mismatch (expected ${order.currency}, got ${cleanCurr}).`,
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

  const changes =
    typeof (updRes?.meta as { changes?: number } | undefined)?.changes === 'number'
      ? Number((updRes.meta as { changes: number }).changes)
      : 0;
  if (!updRes?.success || changes === 0) {
    return { ok: true, alreadyPaid: true, activated: false };
  }

  const targetTier = order.tier as Exclude<LicenseTier, 'FREE'>;
  try {
    const actRes = await activatePaidEntitlementForUser(env, {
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
    if (actRes.activated) {
      await sendOptionalPaymentReceiptEmail(env, order, fetchFn);
    }
    return { ok: actRes.ok, activated: actRes.activated, error: actRes.error };
  } catch (err) {
    // Roll back order to PENDING on transient D1 failure so webhook retry can succeed cleanly
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'PENDING', paid_at_ms = NULL, updated_at_ms = ? WHERE id = ? AND paid_at_ms = ?`,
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
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const secret = (env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return { status: 503, body: { ok: false, error: 'Razorpay webhook secret not configured.' } };
  }
  const sigValid = await verifyRazorpayWebhookSignature(params.rawBody, params.signatureHeader, secret);
  if (!sigValid) {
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

  const orderIdRef =
    String(
      plinkEntity?.reference_id ||
        plinkEntity?.notes?.order_id ||
        paymentEntity?.notes?.order_id ||
        refundEntity?.notes?.order_id ||
        '',
    ).trim() || null;
  const providerOrderId = String(plinkEntity?.id || '').trim() || null;
  const providerPaymentId = String(paymentEntity?.id || refundEntity?.payment_id || '').trim() || null;
  const fallbackEventKey = `${eventType}:${providerPaymentId || providerOrderId || orderIdRef || nowMs}`;
  const eventId = (params.eventIdHeader || '').trim() || fallbackEventKey;

  const isNewEvent = await claimWebhookEventOnce(env, 'razorpay', eventId, eventType, orderIdRef, nowMs);
  if (!isNewEvent) {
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
    const paidAmount = Number(paymentEntity?.amount ?? plinkEntity?.amount_paid ?? plinkEntity?.amount ?? 0);
    const paidCurrency = String(paymentEntity?.currency ?? plinkEntity?.currency ?? 'INR');
    const fin = await finalizePaidOrderAtomically(
      env,
      order,
      {
        providerPaymentId,
        paidAmountMinor: paidAmount,
        paidCurrency,
        nowMs,
      },
      fetchFn,
    );
    if (!fin.ok) {
      return { status: 400, body: { ok: false, error: fin.error } };
    }
    return { status: 200, body: { ok: true, orderId: order.id, activated: Boolean(fin.activated), alreadyPaid: Boolean(fin.alreadyPaid) } };
  }

  if (eventType === 'payment_link.cancelled' || eventType === 'payment_link.expired') {
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE id = ? AND status = 'PENDING'`,
    )
      .bind(nowMs, order.id)
      .run();
    return { status: 200, body: { ok: true, orderId: order.id, status: 'CANCELED' } };
  }

  if (eventType === 'payment.failed') {
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'FAILED', updated_at_ms = ? WHERE id = ? AND status = 'PENDING'`,
    )
      .bind(nowMs, order.id)
      .run();
    return { status: 200, body: { ok: true, orderId: order.id, status: 'FAILED' } };
  }

  if (eventType === 'refund.created' || eventType === 'refund.processed' || eventType === 'payment.dispute.created') {
    const refundAmt = Number(refundEntity?.amount ?? order.amount_minor);
    const isFullRefund = eventType === 'payment.dispute.created' || refundAmt >= Number(order.amount_minor);
    if (isFullRefund && order.status === 'PAID') {
      await env.DB.prepare(
        `UPDATE billing_orders SET status = 'REFUNDED', refunded_at_ms = ?, updated_at_ms = ? WHERE id = ? AND status = 'PAID'`,
      )
        .bind(nowMs, nowMs, order.id)
        .run();
      await revokeEntitlementForRefundedOrder(env, {
        userId: order.user_id,
        email: order.user_email,
        provider: 'razorpay',
        orderId: order.id,
        invoiceNumber: order.invoice_number,
        reason: eventType,
        eventType: eventType === 'payment.dispute.created' ? 'PAYMENT_DISPUTED' : 'PAYMENT_REFUNDED',
        nowMs,
      });
    }
    return { status: 200, body: { ok: true, orderId: order.id, refunded: isFullRefund } };
  }

  return { status: 200, body: { ok: true, ignored: true, eventType } };
}

export async function handleStripeWebhook(
  env: WorkerEnv,
  params: {
    rawBody: string;
    signatureHeader: string | null;
    nowMs?: number;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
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
  );
  if (!sigValid) {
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

  const orderIdRef =
    String(obj?.client_reference_id || obj?.metadata?.order_id || '').trim() || null;
  const providerOrderId =
    (eventType.startsWith('checkout.session.') ? String(obj?.id || '').trim() : '') || null;
  const providerPaymentId =
    String(obj?.payment_intent || (eventType.startsWith('charge.') ? obj?.id : '') || '').trim() || null;

  if (!eventId) {
    return { status: 400, body: { ok: false, error: 'Missing Stripe event id.' } };
  }

  const isNewEvent = await claimWebhookEventOnce(env, 'stripe', eventId, eventType, orderIdRef, nowMs);
  if (!isNewEvent) {
    return { status: 200, body: { ok: true, duplicate: true, eventId } };
  }

  const order = await lookupOrderForWebhook(env, 'stripe', {
    orderId: orderIdRef,
    providerOrderId,
    providerPaymentId,
  });
  if (!order) {
    return { status: 200, body: { ok: true, ignored: true, reason: 'order_not_found' } };
  }

  if (eventType === 'checkout.session.completed' || eventType === 'checkout.session.async_payment_succeeded') {
    const paymentStatus = String(obj?.payment_status || '').toLowerCase();
    if (paymentStatus !== 'paid') {
      return { status: 200, body: { ok: true, orderId: order.id, pendingPayment: true } };
    }
    const paidAmount = Number(obj?.amount_total ?? 0);
    const paidCurrency = String(obj?.currency || 'USD').toUpperCase();
    const fin = await finalizePaidOrderAtomically(
      env,
      order,
      {
        providerPaymentId,
        paidAmountMinor: paidAmount,
        paidCurrency,
        nowMs,
      },
      fetchFn,
    );
    if (!fin.ok) {
      return { status: 400, body: { ok: false, error: fin.error } };
    }
    return { status: 200, body: { ok: true, orderId: order.id, activated: Boolean(fin.activated), alreadyPaid: Boolean(fin.alreadyPaid) } };
  }

  if (eventType === 'checkout.session.expired') {
    await env.DB.prepare(
      `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE id = ? AND status = 'PENDING'`,
    )
      .bind(nowMs, order.id)
      .run();
    return { status: 200, body: { ok: true, orderId: order.id, status: 'CANCELED' } };
  }

  if (eventType === 'charge.refunded' || eventType === 'charge.dispute.created') {
    const refundedFull =
      eventType === 'charge.dispute.created' ||
      Boolean(obj?.refunded) ||
      Number(obj?.amount_refunded ?? 0) >= Number(order.amount_minor);
    if (refundedFull && order.status === 'PAID') {
      await env.DB.prepare(
        `UPDATE billing_orders SET status = 'REFUNDED', refunded_at_ms = ?, updated_at_ms = ? WHERE id = ? AND status = 'PAID'`,
      )
        .bind(nowMs, nowMs, order.id)
        .run();
      await revokeEntitlementForRefundedOrder(env, {
        userId: order.user_id,
        email: order.user_email,
        provider: 'stripe',
        orderId: order.id,
        invoiceNumber: order.invoice_number,
        reason: eventType,
        eventType: eventType === 'charge.dispute.created' ? 'PAYMENT_DISPUTED' : 'PAYMENT_REFUNDED',
        nowMs,
      });
    }
    return { status: 200, body: { ok: true, orderId: order.id, refunded: refundedFull } };
  }

  return { status: 200, body: { ok: true, ignored: true, eventType } };
}

/**
 * Direct server-to-provider verification for instant post-checkout unlock while webhook
 * delivery is in flight (user clicks "Check Payment Status" or polls automatically).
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
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureBillingSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const cleanOrderId = String(params.orderId || '').trim();
  if (!cleanOrderId) {
    return { status: 400, body: { ok: false, error: 'orderId is required.' } };
  }

  const order = await env.DB.prepare('SELECT * FROM billing_orders WHERE id = ? AND user_id = ?')
    .bind(cleanOrderId, params.userId)
    .first<RawBillingOrderRow>();
  if (!order) {
    return { status: 404, body: { ok: false, error: 'Order not found.' } };
  }

  if (order.status === 'PENDING' && order.provider_order_id) {
    if (order.provider === 'razorpay' && isRazorpayConfigured(env)) {
      const authToken = btoa(`${(env.RAZORPAY_KEY_ID || '').trim()}:${(env.RAZORPAY_KEY_SECRET || '').trim()}`);
      const resp = await fetchFn(
        `https://api.razorpay.com/v1/payment_links/${encodeURIComponent(order.provider_order_id)}`,
        { method: 'GET', headers: { Authorization: `Basic ${authToken}` } },
      ).catch(() => null);
      if (resp?.ok) {
        const plink = (await resp.json().catch(() => null)) as {
          status?: string;
          amount_paid?: number;
          amount?: number;
          currency?: string;
          payments?: Array<{ payment_id?: string }>;
        } | null;
        if (plink?.status === 'paid') {
          const payId = plink.payments?.[0]?.payment_id || null;
          await finalizePaidOrderAtomically(
            env,
            order,
            {
              providerPaymentId: payId,
              paidAmountMinor: Number(plink.amount_paid ?? plink.amount ?? 0),
              paidCurrency: String(plink.currency || 'INR'),
              nowMs,
            },
            fetchFn,
          );
        } else if (plink?.status === 'cancelled' || plink?.status === 'expired') {
          await env.DB.prepare(
            `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE id = ? AND status = 'PENDING'`,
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
          headers: { Authorization: `Bearer ${(env.STRIPE_SECRET_KEY || '').trim()}` },
        },
      ).catch(() => null);
      if (resp?.ok) {
        const session = (await resp.json().catch(() => null)) as {
          status?: string;
          payment_status?: string;
          amount_total?: number;
          currency?: string;
          payment_intent?: string;
        } | null;
        if (session?.payment_status === 'paid') {
          await finalizePaidOrderAtomically(
            env,
            order,
            {
              providerPaymentId: typeof session.payment_intent === 'string' ? session.payment_intent : null,
              paidAmountMinor: Number(session.amount_total ?? 0),
              paidCurrency: String(session.currency || 'USD').toUpperCase(),
              nowMs,
            },
            fetchFn,
          );
        } else if (session?.status === 'expired') {
          await env.DB.prepare(
            `UPDATE billing_orders SET status = 'CANCELED', updated_at_ms = ? WHERE id = ? AND status = 'PENDING'`,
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
  const safeOrderId = escapeHtml(params.orderId.slice(0, 64));
  const safeProvider = escapeHtml(params.provider.toUpperCase().slice(0, 20));
  const safeWebUrl = escapeHtml(params.webAppOrigin.replace(/\/+$/, ''));
  const title = params.canceled ? 'Checkout Canceled — Insiderview' : 'Payment Submitted — Insiderview';
  const heading = params.canceled ? 'Checkout Canceled' : 'Payment Received — Activating License';
  const message = params.canceled
    ? 'No charge was captured. You can return to Insiderview and retry anytime.'
    : 'Your payment is being verified securely. Switch back to Insiderview Desktop, Web, or Mobile — your upgraded plan activates automatically within seconds.';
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
    <div class="badge">${safeProvider || 'INSIDERVIEW BILLING'}</div>
    <h1>${heading}</h1>
    <p>${message}</p>
    ${safeOrderId ? `<div class="meta">Order Ref: ${safeOrderId}</div>` : ''}
    <a class="btn" href="${safeWebUrl}">Return to Insiderview</a>
  </div>
</body>
</html>`;
}

export async function pruneBillingWebhookEvents(
  db: WorkerEnv['DB'],
  nowMs = Date.now(),
): Promise<{ prunedEvents: number }> {
  const cutoff = nowMs - WEBHOOK_RETENTION_MS;
  try {
    const res = await db
      .prepare('DELETE FROM billing_webhook_events WHERE processed_at_ms < ?')
      .bind(cutoff)
      .run();
    return {
      prunedEvents: Number((res?.meta as { changes?: number } | undefined)?.changes ?? 0),
    };
  } catch {
    return { prunedEvents: 0 };
  }
}
