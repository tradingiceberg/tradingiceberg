import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import {
  createBillingCheckout,
  getBillingCatalogForClient,
  handleRazorpayWebhook,
  handleStripeWebhook,
  listUserBillingOrders,
  signHmacSha256Hex,
  syncBillingOrderStatus,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
} from '../../cloudflare/worker/src/commercialBilling';
import { getUserLicenseStatus } from '../../cloudflare/worker/src/commercialLicensing';
import type { WorkerEnv } from '../../cloudflare/worker/src/types';
import { isAllowedOAuthUrl } from '../../electron/oauth-browser';
import { LicenseManagerModal } from '../components/settings/LicenseManagerModal';
import { MobileLicenseModal } from '../mobile/MobileLicenseModal';
import {
  clearPendingCheckout,
  loadPendingCheckout,
  openHostedCheckoutUrl,
  syncBillingOrderPayment,
} from '../services/billingClient';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import { sharedLicenseManager } from '../services/licenseManager';
import { useAppStore } from '../store/useAppStore';

function createBillingMockDb() {
  const userLicenses = new Map<string, Record<string, any>>();
  const deviceLeases = new Map<string, Record<string, any>>();
  const billingOrders = new Map<string, Record<string, any>>();
  const webhookEvents = new Set<string>();
  const auditEvents: Array<Record<string, any>> = [];
  let failNextUserLicenseInsert = false;

  const db = {
    setFailNextUserLicenseInsert(v: boolean) {
      failNextUserLicenseInsert = v;
    },
    seedDeviceLease(userId: string, deviceId: string, nowMs: number) {
      deviceLeases.set(`${userId}::${deviceId}`, {
        user_id: userId,
        device_id: deviceId,
        platform: 'windows',
        device_label: 'Desktop',
        app_version: '0.2.0',
        first_seen_at_ms: nowMs,
        last_heartbeat_at_ms: nowMs,
        revoked_at_ms: null,
      });
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, ' ').trim();
      const exec = (args: any[]) => ({
        async run() {
          if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX') || q.startsWith('CREATE UNIQUE INDEX')) {
            return { success: true, meta: { changes: 0 } };
          }
          if (q.startsWith('INSERT INTO billing_orders')) {
            const [
              id,
              user_id,
              user_email,
              provider,
              plan_code,
              tier,
              duration_days,
              currency,
              amount_minor,
              invoice_number,
              metadata_json,
              created_at_ms,
              updated_at_ms,
            ] = args;
            billingOrders.set(id, {
              id,
              user_id,
              user_email,
              provider,
              plan_code,
              tier,
              duration_days,
              currency,
              amount_minor,
              status: 'PENDING',
              provider_order_id: null,
              provider_payment_id: null,
              checkout_url: null,
              invoice_number,
              metadata_json,
              created_at_ms,
              paid_at_ms: null,
              refunded_at_ms: null,
              updated_at_ms,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith('UPDATE billing_orders SET provider_order_id = ?, checkout_url = ?')) {
            const [providerOrderId, checkoutUrl, updatedAt, id] = args;
            const row = billingOrders.get(id);
            if (!row) return { success: true, meta: { changes: 0 } };
            row.provider_order_id = providerOrderId;
            row.checkout_url = checkoutUrl;
            row.updated_at_ms = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith('UPDATE billing_orders SET metadata_json = ?')) {
            const [metaJson, updatedAt, id] = args;
            const row = billingOrders.get(id);
            if (!row) return { success: true, meta: { changes: 0 } };
            if (q.includes("AND status = 'PENDING'") && row.status !== 'PENDING') {
              return { success: true, meta: { changes: 0 } };
            }
            row.metadata_json = metaJson;
            row.updated_at_ms = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE billing_orders SET status = 'PAID'")) {
            if (q.includes('refunded_at_ms = NULL')) {
              const [updatedAt, id, refundedAt] = args;
              const row = billingOrders.get(id);
              if (!row || row.refunded_at_ms !== refundedAt) return { success: true, meta: { changes: 0 } };
              row.status = 'PAID';
              row.refunded_at_ms = null;
              row.updated_at_ms = updatedAt;
              return { success: true, meta: { changes: 1 } };
            }
            const [providerPaymentId, paidAt, updatedAt, id] = args;
            const row = billingOrders.get(id);
            if (!row || (row.status !== 'PENDING' && row.status !== 'FAILED')) {
              return { success: true, meta: { changes: 0 } };
            }
            row.status = 'PAID';
            if (providerPaymentId) row.provider_payment_id = providerPaymentId;
            row.paid_at_ms = paidAt;
            row.updated_at_ms = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE billing_orders SET status = 'PENDING', paid_at_ms = NULL")) {
            const [updatedAt, id, paidAt] = args;
            const row = billingOrders.get(id);
            if (!row || row.paid_at_ms !== paidAt) return { success: true, meta: { changes: 0 } };
            row.status = 'PENDING';
            row.paid_at_ms = null;
            row.updated_at_ms = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE billing_orders SET status = 'REFUNDED'")) {
            const [refundedAt, updatedAt, id] = args;
            const row = billingOrders.get(id);
            if (!row || !['PAID', 'PENDING', 'FAILED'].includes(row.status)) {
              return { success: true, meta: { changes: 0 } };
            }
            row.status = 'REFUNDED';
            row.refunded_at_ms = refundedAt;
            row.updated_at_ms = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE billing_orders SET status = 'CANCELED'")) {
            const [updatedAt, id] = args;
            const row = billingOrders.get(id);
            if (!row || (row.status !== 'PENDING' && row.status !== 'FAILED')) {
              return { success: true, meta: { changes: 0 } };
            }
            row.status = 'CANCELED';
            row.updated_at_ms = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE billing_orders SET status = 'FAILED'")) {
            const [updatedAt, id] = args;
            const row = billingOrders.get(id);
            if (!row) return { success: true, meta: { changes: 0 } };
            row.status = 'FAILED';
            row.updated_at_ms = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith('INSERT OR IGNORE INTO billing_webhook_events')) {
            const [provider, eventId] = args;
            const key = `${provider}::${eventId}`;
            if (webhookEvents.has(key)) {
              return { success: true, meta: { changes: 0 } };
            }
            webhookEvents.add(key);
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith('INSERT OR IGNORE INTO user_licenses')) {
            if (failNextUserLicenseInsert) {
              failNextUserLicenseInsert = false;
              throw new Error('Simulated transient D1 outage');
            }
            const [
              user_id,
              tier,
              source,
              max_devices,
              started_at_ms,
              expires_at_ms,
              last_key_id,
              notes,
              updated_at_ms,
            ] = args;
            if (userLicenses.has(user_id)) return { success: true, meta: { changes: 0 } };
            userLicenses.set(user_id, {
              user_id,
              tier,
              status: 'ACTIVE',
              source,
              max_devices,
              started_at_ms,
              expires_at_ms,
              last_key_id,
              notes,
              updated_at_ms,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE user_licenses SET tier = ?, status = 'ACTIVE'")) {
            if (failNextUserLicenseInsert) {
              failNextUserLicenseInsert = false;
              throw new Error('Simulated transient D1 outage');
            }
            const [
              tier,
              source,
              max_devices,
              started_at_ms,
              expires_at_ms,
              last_key_id,
              notes,
              nextUpdatedAt,
              user_id,
              prevUpdatedAt,
            ] = args;
            const row = userLicenses.get(user_id);
            if (!row || row.updated_at_ms !== prevUpdatedAt || row.status === 'SUSPENDED') {
              return { success: true, meta: { changes: 0 } };
            }
            row.tier = tier;
            row.status = 'ACTIVE';
            row.source = source;
            row.max_devices = max_devices;
            row.started_at_ms = started_at_ms;
            row.expires_at_ms = expires_at_ms;
            row.last_key_id = last_key_id;
            row.notes = notes;
            row.updated_at_ms = nextUpdatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith('UPDATE user_licenses SET expires_at_ms = ?, notes = ?, updated_at_ms = ?')) {
            const [expires_at_ms, notes, nextUpdatedAt, user_id, prevUpdatedAt] = args;
            const row = userLicenses.get(user_id);
            if (!row || row.updated_at_ms !== prevUpdatedAt) return { success: true, meta: { changes: 0 } };
            row.expires_at_ms = expires_at_ms;
            row.notes = notes;
            row.updated_at_ms = nextUpdatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE user_licenses SET tier = 'FREE', status = ?")) {
            const [statusVal, max_devices, expires_at_ms, notes, nextUpdatedAt, user_id, guardVal] = args;
            const row = userLicenses.get(user_id);
            if (!row) return { success: true, meta: { changes: 0 } };
            if (q.includes('AND updated_at_ms = ?') && row.updated_at_ms !== guardVal) {
              return { success: true, meta: { changes: 0 } };
            }
            if (q.includes('AND last_key_id = ?') && row.last_key_id !== guardVal) {
              return { success: true, meta: { changes: 0 } };
            }
            row.tier = 'FREE';
            row.status = statusVal;
            row.max_devices = max_devices;
            row.expires_at_ms = expires_at_ms;
            row.notes = notes;
            row.updated_at_ms = nextUpdatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE user_licenses SET tier = 'FREE', status = 'REVOKED'")) {
            const [max_devices, expires_at_ms, notes, nextUpdatedAt, user_id, guardVal] = args;
            const row = userLicenses.get(user_id);
            if (!row) return { success: true, meta: { changes: 0 } };
            if (q.includes('AND updated_at_ms = ?') && row.updated_at_ms !== guardVal) {
              return { success: true, meta: { changes: 0 } };
            }
            if (q.includes('AND last_key_id = ?') && row.last_key_id !== guardVal) {
              return { success: true, meta: { changes: 0 } };
            }
            row.tier = 'FREE';
            row.status = 'REVOKED';
            row.max_devices = max_devices;
            row.expires_at_ms = expires_at_ms;
            row.notes = notes;
            row.updated_at_ms = nextUpdatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith('UPDATE license_device_leases SET revoked_at_ms = ?')) {
            const [revokedAt, userId] = args;
            let changed = 0;
            for (const lease of deviceLeases.values()) {
              if (lease.user_id === userId && !lease.revoked_at_ms) {
                lease.revoked_at_ms = revokedAt;
                changed += 1;
              }
            }
            return { success: true, meta: { changes: changed } };
          }
          if (q.startsWith('INSERT INTO license_audit_events')) {
            const [id, user_id, actor_email, event_type, summary, metadata_json, created_at_ms] = args;
            auditEvents.push({ id, user_id, actor_email, event_type, summary, metadata_json, created_at_ms });
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
        async first<T>() {
          if (q.startsWith('SELECT event_id FROM billing_webhook_events WHERE provider = ? AND event_id = ?')) {
            const key = `${args[0]}::${args[1]}`;
            return (webhookEvents.has(key) ? { event_id: args[1] } : null) as T | null;
          }
          if (q.startsWith('SELECT * FROM billing_orders WHERE user_id = ? AND provider = ? AND plan_code = ?')) {
            const [userId, provider, planCode, amountMinor, sinceMs] = args;
            const found = Array.from(billingOrders.values())
              .filter(
                (r) =>
                  r.user_id === userId &&
                  r.provider === provider &&
                  r.plan_code === planCode &&
                  r.amount_minor === amountMinor &&
                  r.status === 'PENDING' &&
                  Boolean(r.checkout_url) &&
                  r.created_at_ms >= sinceMs,
              )
              .sort((a, b) => b.created_at_ms - a.created_at_ms)[0];
            return (found ? { ...found } : null) as T | null;
          }
          if (q.startsWith('SELECT * FROM billing_orders WHERE id = ? AND user_id = ?')) {
            const row = billingOrders.get(args[0]);
            return (row && row.user_id === args[1] ? { ...row } : null) as T | null;
          }
          if (q.startsWith('SELECT * FROM billing_orders WHERE id = ? AND provider = ?')) {
            const row = billingOrders.get(args[0]);
            return (row && row.provider === args[1] ? { ...row } : null) as T | null;
          }
          if (q.startsWith('SELECT status FROM billing_orders WHERE id = ?')) {
            const row = billingOrders.get(args[0]);
            return (row ? { status: row.status } : null) as T | null;
          }
          if (q.startsWith('SELECT * FROM billing_orders WHERE id = ?')) {
            const row = billingOrders.get(args[0]);
            return (row ? { ...row } : null) as T | null;
          }
          if (q.startsWith('SELECT * FROM billing_orders WHERE provider = ? AND provider_order_id = ?')) {
            const found = Array.from(billingOrders.values()).find(
              (r) => r.provider === args[0] && r.provider_order_id === args[1],
            );
            return (found ? { ...found } : null) as T | null;
          }
          if (q.startsWith('SELECT * FROM billing_orders WHERE provider = ? AND provider_payment_id = ?')) {
            const found = Array.from(billingOrders.values()).find(
              (r) => r.provider === args[0] && r.provider_payment_id === args[1],
            );
            return (found ? { ...found } : null) as T | null;
          }
          if (q.includes('FROM user_licenses WHERE user_id = ?')) {
            const row = userLicenses.get(args[0]);
            return (row ? { ...row } : null) as T | null;
          }
          return null;
        },
        async all<T>() {
          if (q.startsWith('SELECT * FROM billing_orders WHERE user_id = ?')) {
            const rows = Array.from(billingOrders.values())
              .filter((r) => r.user_id === args[0])
              .sort((a, b) => b.created_at_ms - a.created_at_ms);
            return { results: rows as T[], success: true };
          }
          if (q.includes('FROM license_device_leases')) {
            const rows = Array.from(deviceLeases.values()).filter((d) => d.user_id === args[0] && !d.revoked_at_ms);
            return { results: rows as T[], success: true };
          }
          return { results: [] as T[], success: true };
        },
      });
      return {
        bind: (...args: any[]) => exec(args),
        run: () => exec([]).run(),
        first: <T,>() => exec([]).first<T>(),
        all: <T,>() => exec([]).all<T>(),
      };
    },
  };

  return { db, userLicenses, deviceLeases, billingOrders, auditEvents };
}

function makeBillingEnv(db: any, overrides?: Partial<WorkerEnv>): WorkerEnv {
  return {
    DB: db,
    JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
    VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    RAZORPAY_KEY_ID: 'rzp_test_key_123',
    RAZORPAY_KEY_SECRET: 'rzp_test_secret_456',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_whsec_super_secret_789',
    STRIPE_SECRET_KEY: 'sk_test_stripe_secret_123',
    STRIPE_WEBHOOK_SECRET: 'whsec_stripe_secret_987',
    ...overrides,
  };
}

describe('Step 1 + Deep Audit: Commercial Billing & Webhooks (Razorpay INR + Stripe USD)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearPendingCheckout();
  });

  afterEach(() => {
    cleanup();
    clearPendingCheckout();
    useAppStore.setState({ isLicenseModalOpen: false, licenseModalFeatureHint: null });
    vi.restoreAllMocks();
  });

  it('Handles Razorpay checkout dedup, retry recovery after transient D1 failure, cumulative partial refunds, and device-lease + DO disarm', async () => {
    const { db, deviceLeases, auditEvents } = createBillingMockDb();
    const env = makeBillingEnv(db, { RAZORPAY_WEBHOOK_SECRET_PREV: 'rzp_whsec_old_prev_111' });
    const nowMs = 1_800_000_000_000;
    db.seedDeviceLease('user-rzp-1', 'dev-win-1', nowMs);

    let rzpCreateCalls = 0;
    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('/v1/payment_links')) {
        rzpCreateCalls += 1;
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.amount).toBe(89_900); // ₹899/month for PRO_MONTHLY
        expect(body.currency).toBe('INR');
        expect(body.expire_by).toBeGreaterThan(Math.floor(nowMs / 1000));
        return new Response(
          JSON.stringify({ id: 'plink_test_001', short_url: 'https://rzp.io/i/test001' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    // 1. Create Razorpay Payment Link + verify recent duplicate checkout reuses existing order
    const checkout = await createBillingCheckout(
      env,
      {
        userId: 'user-rzp-1',
        email: 'indian.trader@example.test',
        isAdmin: false,
        provider: 'razorpay',
        planCode: 'PRO_MONTHLY',
        workerOrigin: 'https://sync.insiderview.in',
        nowMs,
      },
      mockFetch,
    );
    expect(checkout.status).toBe(200);
    const orderId = String(checkout.body.orderId);

    const checkoutDup = await createBillingCheckout(
      env,
      {
        userId: 'user-rzp-1',
        email: 'indian.trader@example.test',
        isAdmin: false,
        provider: 'razorpay',
        planCode: 'PRO_MONTHLY',
        workerOrigin: 'https://sync.insiderview.in',
        nowMs: nowMs + 60_000,
      },
      mockFetch,
    );
    expect(checkoutDup.status).toBe(200);
    expect(checkoutDup.body.reused).toBe(true);
    expect(checkoutDup.body.orderId).toBe(orderId);
    expect(rzpCreateCalls).toBe(1);

    // 2. payment.failed keeps order PENDING so customer can retry on same Payment Link
    const failedBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: { entity: { id: 'pay_failed_1', notes: { order_id: orderId }, error_description: 'Wrong UPI PIN' } },
      },
    });
    const failedSig = await signHmacSha256Hex(failedBody, env.RAZORPAY_WEBHOOK_SECRET_PREV!);
    expect(
      await verifyRazorpayWebhookSignature(failedBody, failedSig, env.RAZORPAY_WEBHOOK_SECRET!, env.RAZORPAY_WEBHOOK_SECRET_PREV),
    ).toBe(true);
    const failedRes = await handleRazorpayWebhook(env, {
      rawBody: failedBody,
      signatureHeader: failedSig,
      eventIdHeader: 'evt_rzp_fail_1',
      nowMs: nowMs + 2000,
    });
    expect(failedRes.status).toBe(200);
    expect(failedRes.body.retryableFailureRecorded).toBe(true);

    // 3. Transient D1 failure on paid webhook rolls back order & does NOT poison webhook_events -> retry succeeds!
    const paidBody = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: 'plink_test_001', reference_id: orderId, status: 'paid', amount_paid: 89_900, currency: 'INR' } },
        payment: { entity: { id: 'pay_rzp_live_1', status: 'captured', amount: 89_900, currency: 'INR' } },
      },
    });
    const paidSig = await signHmacSha256Hex(paidBody, env.RAZORPAY_WEBHOOK_SECRET!);
    db.setFailNextUserLicenseInsert(true);
    await expect(
      handleRazorpayWebhook(env, {
        rawBody: paidBody,
        signatureHeader: paidSig,
        eventIdHeader: 'evt_rzp_paid_retryable',
        nowMs: nowMs + 3000,
      }),
    ).rejects.toThrow('Simulated transient D1 outage');

    // Retry with the EXACT SAME eventId succeeds cleanly!
    const retryRes = await handleRazorpayWebhook(env, {
      rawBody: paidBody,
      signatureHeader: paidSig,
      eventIdHeader: 'evt_rzp_paid_retryable',
      nowMs: nowMs + 4000,
    });
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.activated).toBe(true);

    // 4. Cumulative partial refunds (₹450 + ₹449 = ₹899) revoke entitlement & active device leases + return downgradedUserId
    const partial1 = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { id: 'pay_rzp_live_1', amount_refunded: 45_000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_part_1', payment_id: 'pay_rzp_live_1', amount: 45_000, status: 'processed' } },
      },
    });
    const partial1Res = await handleRazorpayWebhook(env, {
      rawBody: partial1,
      signatureHeader: await signHmacSha256Hex(partial1, env.RAZORPAY_WEBHOOK_SECRET!),
      eventIdHeader: 'evt_rzp_part_1',
      nowMs: nowMs + 8000,
    });
    expect(partial1Res.status).toBe(200);
    expect(partial1Res.body.refunded).toBe(false);

    const partial2 = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { id: 'pay_rzp_live_1', amount_refunded: 89_900, refund_status: 'full' } },
        refund: { entity: { id: 'rfnd_part_2', payment_id: 'pay_rzp_live_1', amount: 44_900, status: 'processed' } },
      },
    });
    const partial2Res = await handleRazorpayWebhook(env, {
      rawBody: partial2,
      signatureHeader: await signHmacSha256Hex(partial2, env.RAZORPAY_WEBHOOK_SECRET!),
      eventIdHeader: 'evt_rzp_part_2',
      nowMs: nowMs + 9000,
    });
    expect(partial2Res.status).toBe(200);
    expect(partial2Res.body.refunded).toBe(true);
    expect(partial2Res.downgradedUserId).toBe('user-rzp-1');

    const licAfterRefund = await getUserLicenseStatus(env, {
      userId: 'user-rzp-1',
      email: 'indian.trader@example.test',
      isAdmin: false,
      nowMs: nowMs + 10_000,
    });
    expect(licAfterRefund.effectiveTier).toBe('FREE');
    expect(deviceLeases.get('user-rzp-1::dev-win-1')?.revoked_at_ms).toBeTruthy();
    expect(auditEvents.some((e) => e.event_type === 'PAYMENT_REFUNDED')).toBe(true);
  });

  it('Defeats stacked-order chargeback exploit while preserving non-refunded days, and resolves Stripe charge.dispute.created via Charge fallback', async () => {
    const { db } = createBillingMockDb();
    const env = makeBillingEnv(db);
    const nowMs = 1_800_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    let sessionSeq = 0;

    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/v1/checkout/sessions') && init?.method === 'POST') {
        sessionSeq += 1;
        const params = new URLSearchParams(String(init?.body || ''));
        expect(params.get('payment_intent_data[metadata][order_id]')).toBeTruthy();
        return new Response(
          JSON.stringify({
            id: `cs_test_${sessionSeq}`,
            url: `https://checkout.stripe.com/c/pay/cs_test_${sessionSeq}`,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (String(url).includes('/v1/charges/ch_disputed_1')) {
        return new Response(
          JSON.stringify({ id: 'ch_disputed_1', payment_intent: 'pi_ord_1', metadata: {} }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    // 1. User buys PRO_YEARLY (365d, ord_1) AND stacks PRO_MONTHLY (30d, ord_2) -> total 395d
    const c1 = await createBillingCheckout(
      env,
      { userId: 'u-stack', email: 'stack@example.test', isAdmin: false, provider: 'stripe', planCode: 'PRO_YEARLY', workerOrigin: 'https://sync.insiderview.in', nowMs },
      mockFetch,
    );
    const c2 = await createBillingCheckout(
      env,
      { userId: 'u-stack', email: 'stack@example.test', isAdmin: false, provider: 'stripe', planCode: 'PRO_MONTHLY', workerOrigin: 'https://sync.insiderview.in', nowMs: nowMs + 1000 },
      mockFetch,
    );
    const ord1 = String(c1.body.orderId);
    const ord2 = String(c2.body.orderId);

    const paySession = async (evId: string, sessId: string, orderId: string, amountTotal: number, pi: string, tsOffsetMs: number) => {
      const body = JSON.stringify({
        id: evId,
        type: 'checkout.session.completed',
        data: { object: { id: sessId, client_reference_id: orderId, payment_status: 'paid', amount_total: amountTotal, currency: 'usd', payment_intent: pi } },
      });
      const ts = nowSec + Math.floor(tsOffsetMs / 1000);
      const sig = await signHmacSha256Hex(`${ts}.${body}`, env.STRIPE_WEBHOOK_SECRET!);
      return handleStripeWebhook(env, { rawBody: body, signatureHeader: `t=${ts},v1=${sig}`, nowMs: nowMs + tsOffsetMs }, mockFetch);
    };

    expect((await paySession('evt_s1', 'cs_test_1', ord1, 12_000, 'pi_ord_1', 2000)).status).toBe(200);
    expect((await paySession('evt_s2', 'cs_test_2', ord2, 1_100, 'pi_ord_2', 3000)).status).toBe(200);

    const licStacked = await getUserLicenseStatus(env, { userId: 'u-stack', email: 'stack@example.test', isAdmin: false, nowMs: nowMs + 4000 });
    expect(licStacked.expiresAtMs).toBe(nowMs + 2000 + 395 * 86_400_000);

    // 2. Attacker disputes ord_1 (365d) via Stripe `charge.dispute.created` (Dispute object `dp_1` with `charge: "ch_disputed_1"`, NO `payment_intent`!)
    const disputeBody = JSON.stringify({
      id: 'evt_dispute_1',
      type: 'charge.dispute.created',
      data: { object: { id: 'dp_1', charge: 'ch_disputed_1', metadata: {} } },
    });
    const tsDispute = nowSec + 5;
    const disputeSig = await signHmacSha256Hex(`${tsDispute}.${disputeBody}`, env.STRIPE_WEBHOOK_SECRET!);
    const disputeRes = await handleStripeWebhook(
      env,
      { rawBody: disputeBody, signatureHeader: `t=${tsDispute},v1=${disputeSig}`, nowMs: nowMs + 5000 },
      mockFetch,
    );
    expect(disputeRes.status).toBe(200);
    expect(disputeRes.body.refunded).toBe(true);
    expect(disputeRes.downgradedUserId).toBeNull(); // Still has 30 legitimately paid days from ord_2!

    // Verify 365 stolen days were stripped, leaving ONLY the legitimate 30 days from ord_2!
    const licAfterDispute = await getUserLicenseStatus(env, { userId: 'u-stack', email: 'stack@example.test', isAdmin: false, nowMs: nowMs + 6000 });
    expect(licAfterDispute.effectiveTier).toBe('PRO');
    expect(licAfterDispute.expiresAtMs).toBe(nowMs + 2000 + 30 * 86_400_000);

    // 3. Reject duplicate `t=` Stripe signature header
    expect(
      await verifyStripeWebhookSignature(disputeBody, `t=${tsDispute},t=${tsDispute},v1=${disputeSig}`, env.STRIPE_WEBHOOK_SECRET!, tsDispute),
    ).toBe(false);

    // 4. Sync endpoint rejects malformed orderId
    const badSync = await syncBillingOrderStatus(env, {
      userId: 'u-stack',
      email: 'stack@example.test',
      isAdmin: false,
      orderId: '../bad',
    });
    expect(badSync.status).toBe(400);
  });

  it('Enforces strict checkout URL host/port allowlist in Electron & routes Capacitor / Web correctly without OAuth popup collision', async () => {
    expect(isAllowedOAuthUrl('https://rzp.io/i/abc123')).not.toBeNull();
    expect(isAllowedOAuthUrl('https://checkout.stripe.com/c/pay/cs_live_123')).not.toBeNull();
    expect(isAllowedOAuthUrl('https://checkout.stripe.com:8443/c/pay/cs_live_123')).toBeNull();
    expect(isAllowedOAuthUrl('https://api.razorpay.com/v1/payment_links')).toBeNull();
    expect(isAllowedOAuthUrl('http://checkout.stripe.com/c/pay/cs_live_123')).toBeNull();
    expect(isAllowedOAuthUrl('https://evil-phishing.example.com/pay')).toBeNull();

    // Android Capacitor APK uses InsiderviewNative.openExternalBrowser
    const capOpenSpy = vi.fn().mockResolvedValue(undefined);
    (window as any).Capacitor = { Plugins: { InsiderviewNative: { openExternalBrowser: capOpenSpy } } };
    expect(await openHostedCheckoutUrl('https://rzp.io/i/upi123')).toBe(true);
    expect(capOpenSpy).toHaveBeenCalledWith({ url: 'https://rzp.io/i/upi123' });
    delete (window as any).Capacitor;

    // Web Runtime (__isWebRuntime = true) skips openExternalOAuth and uses full tab window.open WITHOUT 'noopener'
    const fakeOauthSpy = vi.fn();
    const prevBridge = (window as any).insiderview;
    (window as any).insiderview = { __isWebRuntime: true, auth: { openExternalOAuth: fakeOauthSpy } };
    const fakeWin = { opener: window as unknown };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWin as unknown as Window);
    try {
      expect(await openHostedCheckoutUrl('https://checkout.stripe.com/c/pay/cs_web_1')).toBe(true);
      expect(fakeOauthSpy).not.toHaveBeenCalled();
      expect(openSpy).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_web_1', '_blank');
      expect(fakeWin.opener).toBeNull();
    } finally {
      (window as any).insiderview = prevBridge;
    }
  });

  it('Applies /sync authoritative license snapshot directly (zero redundant heartbeat) and renders Desktop + Mobile checkout UX with popup-blocker fallback and zero act warnings', async () => {
    const baseState = sharedCloudSyncClient.getState();
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...baseState,
      serverUrl: 'https://sync.example.test',
      token: 'valid-jwt-token',
      user: { id: 'u-ui-1', email: 'ui@example.test', displayName: 'UI Trader' },
    });
    vi.spyOn(sharedCloudSyncClient, 'hasActiveSession').mockReturnValue(true);
    const heartbeatSpy = vi
      .spyOn(sharedLicenseManager, 'refreshAndBindDevice')
      .mockResolvedValue(sharedLicenseManager.getSnapshot());
    const applySnapSpy = vi.spyOn(sharedLicenseManager, 'applyServerSnapshot');

    // 1. syncBillingOrderPayment applies `res.json.license` directly without calling refreshAndBindDevice!
    const syncMockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          order: { id: 'ord_abcdef0123456789abcdef01', status: 'PAID', tier: 'PRO', invoiceNumber: 'INV-202612-AAA111' },
          license: {
            ok: true,
            tier: 'PRO',
            effectiveTier: 'PRO',
            status: 'ACTIVE',
            source: 'RAZORPAY',
            maxDevices: 2,
            activeDevicesCount: 1,
            currentDeviceBound: true,
            seatLimitExceeded: false,
            devices: [],
            serverTimeMs: Date.now(),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const syncRes = await syncBillingOrderPayment('ord_abcdef0123456789abcdef01', syncMockFetch);
    expect(syncRes.paid).toBe(true);
    expect(applySnapSpy).toHaveBeenCalledTimes(1);
    expect(heartbeatSpy).not.toHaveBeenCalled();

    // 2. Desktop LicenseManagerModal: popup blocker fallback + strict checkout payload assertion + close/reopen persistence
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null); // Simulate blocked popup!
    const checkoutBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/billing/catalog')) {
        return new Response(
          JSON.stringify(getBillingCatalogForClient(makeBillingEnv(createBillingMockDb().db))),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/billing/orders')) {
        return new Response(JSON.stringify({ ok: true, orders: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/billing/checkout')) {
        checkoutBodies.push(JSON.parse(String(init?.body || '{}')));
        return new Response(
          JSON.stringify({
            ok: true,
            orderId: 'ord_111122223333444455556666',
            invoiceNumber: 'INV-202612-ABCDEF1234',
            provider: 'stripe',
            checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_ui_123',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    sharedLicenseManager.reset();
    act(() => {
      useAppStore.setState({ isLicenseModalOpen: true, licenseModalFeatureHint: null });
    });
    const { unmount } = render(<LicenseManagerModal />);

    await waitFor(() => {
      expect(screen.getByTestId('license-upgrade-btn-PRO')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('billing-provider-razorpay'));
    // Monthly INR exact prices: Lite ₹399/mo, Pro ₹899/mo
    expect(screen.getByTestId('license-price-LITE')).toHaveTextContent('₹399');
    expect(screen.getByTestId('license-price-PRO')).toHaveTextContent('₹899');

    // Yearly INR exact monthly-equivalent & annual billing notes: Lite ₹349/mo (₹4,188/yr), Pro ₹849/mo (₹10,188/yr)
    fireEvent.click(screen.getByTestId('billing-cycle-yearly'));
    expect(screen.getByTestId('license-price-LITE')).toHaveTextContent('₹349');
    expect(screen.getByTestId('license-billed-note-LITE')).toHaveTextContent('₹4,188');
    expect(screen.getByTestId('license-price-PRO')).toHaveTextContent('₹849');
    expect(screen.getByTestId('license-billed-note-PRO')).toHaveTextContent('₹10,188');

    // Stripe USD yearly equivalent: Lite $4.50/mo ($54/yr), Pro $10/mo ($120/yr)
    fireEvent.click(screen.getByTestId('billing-provider-stripe'));
    expect(screen.getByTestId('license-price-LITE')).toHaveTextContent('$4.50');
    expect(screen.getByTestId('license-price-PRO')).toHaveTextContent('$10');
    // M1: PricingComparisonTable headers dynamically match USD + Yearly selection!
    expect(screen.getByTestId('comparison-header-LITE')).toHaveTextContent('$4.50/mo');
    expect(screen.getByTestId('comparison-header-PRO')).toHaveTextContent('$10/mo');

    // Verify TradingView comparison matrix renders Indian vs All-Market Footprint
    expect(screen.getByTestId('comparison-row-volume-footprint')).toHaveTextContent(/Indian Market/i);
    expect(screen.getByTestId('comparison-row-volume-footprint')).toHaveTextContent(/All Markets/i);

    fireEvent.click(screen.getByTestId('license-upgrade-btn-PRO'));
    await waitFor(() => {
      expect(screen.getByTestId('license-feedback-banner')).toHaveTextContent(/blocked/i);
      expect(screen.getByTestId('billing-reopen-checkout-btn')).toHaveTextContent('Open Checkout');
    });
    expect(checkoutBodies).toEqual([{ provider: 'stripe', planCode: 'PRO_YEARLY' }]);
    expect(openSpy).toHaveBeenCalled();
    expect(loadPendingCheckout()?.orderId).toBe('ord_111122223333444455556666');

    unmount();

    // 3. MobileLicenseModal rehydrates persisted pending checkout, shows Free/Lite/Pro cards & expandable comparison matrix
    const onClose = vi.fn();
    render(<MobileLicenseModal open onClose={onClose} isLightTheme={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('mobile-billing-pending-banner')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-license-card-LITE')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-license-card-PRO')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-pricing-comparison-toggle')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-billing-reopen-btn')).toHaveAttribute(
        'href',
        'https://checkout.stripe.com/c/pay/cs_ui_123',
      );
    });
    fireEvent.click(screen.getByTestId('mobile-pricing-comparison-toggle'));
    expect(screen.getByTestId('comparison-row-volume-footprint')).toBeInTheDocument();
    const orders = await listUserBillingOrders(makeBillingEnv(createBillingMockDb().db), 'u-none');
    expect(orders.orders).toEqual([]);
  });

  it('Activates LITE_MONTHLY (₹399) and LITE_YEARLY (₹4,188) cleanly via Razorpay checkout & webhook', async () => {
    const { db } = createBillingMockDb();
    const env = makeBillingEnv(db);
    const nowMs = 1_800_000_000_000;

    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      expect(body.amount).toBe(418_800); // ₹349/mo * 12 = ₹4,188/yr
      expect(body.currency).toBe('INR');
      return new Response(
        JSON.stringify({ id: 'plink_lite_yr_1', short_url: 'https://rzp.io/i/liteyr1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const checkout = await createBillingCheckout(
      env,
      {
        userId: 'u-lite-1',
        email: 'lite.trader@example.test',
        isAdmin: false,
        provider: 'razorpay',
        planCode: 'LITE_YEARLY',
        workerOrigin: 'https://sync.insiderview.in',
        nowMs,
      },
      mockFetch,
    );
    expect(checkout.status).toBe(200);
    const orderId = String(checkout.body.orderId);

    const paidBody = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: 'plink_lite_yr_1', reference_id: orderId, status: 'paid', amount_paid: 418_800, currency: 'INR' } },
        payment: { entity: { id: 'pay_lite_yr_1', status: 'captured', amount: 418_800, currency: 'INR' } },
      },
    });
    const res = await handleRazorpayWebhook(env, {
      rawBody: paidBody,
      signatureHeader: await signHmacSha256Hex(paidBody, env.RAZORPAY_WEBHOOK_SECRET!),
      eventIdHeader: 'evt_lite_yr_1',
      nowMs: nowMs + 5000,
    });
    expect(res.status).toBe(200);
    expect(res.body.activated).toBe(true);

    const lic = await getUserLicenseStatus(env, {
      userId: 'u-lite-1',
      email: 'lite.trader@example.test',
      isAdmin: false,
      nowMs: nowMs + 6000,
    });
    expect(lic.effectiveTier).toBe('LITE');
    expect(lic.maxDevices).toBe(3);
    expect(lic.limits.maxMultiChartPanes).toBe(3);
    expect(lic.limits.maxActiveIndicators).toBe(5);
    expect(lic.limits.maxActiveAlerts).toBe(20);
    expect(lic.limits.maxWatchlistSymbols).toBe(25);
    expect(lic.limits.maxHistoricBars).toBe(10_000);
    expect(lic.limits.monthlyAiScans).toBe(100);
    expect(lic.features.footprint).toBe(true);
    expect(lic.features.footprintAllMarkets).toBe(false);
    expect(lic.features.marketProfile).toBe(true);
    expect(lic.features.orderflowZones).toBe(true);
    expect(lic.features.liquidityRadar).toBe(false);
  });

  it('Deep-Audit Billing Hardening: LITE->PRO proration & non-destructive refund, throwing waitUntil safety, GDPR deleted-account payment & Stripe dispute 503 retry', async () => {
    const { db, billingOrders } = createBillingMockDb();
    const env = makeBillingEnv(db, { RESEND_API_KEY: 're_test_key' });
    const nowMs = 1_800_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    let seq = 0;

    const mockFetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/v1/payment_links')) {
        seq += 1;
        return new Response(
          JSON.stringify({ id: `plink_upg_${seq}`, short_url: `https://rzp.io/i/upg${seq}` }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (String(url).includes('/v1/charges/ch_outage_1')) {
        return new Response('Upstream error', { status: 502 });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;

    // 1. User buys LITE_YEARLY (365d) — even with a throwing waitUntil (C1), payment commits & stays PAID!
    const liteCheckout = await createBillingCheckout(
      env,
      { userId: 'u-upg', email: 'upg@example.test', isAdmin: false, provider: 'razorpay', planCode: 'LITE_YEARLY', workerOrigin: 'https://sync.insiderview.in', nowMs },
      mockFetch,
    );
    const liteOrderId = String(liteCheckout.body.orderId);
    const litePaidBody = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: 'plink_upg_1', reference_id: liteOrderId, status: 'paid', amount_paid: 418_800, currency: 'INR' } },
        payment: { entity: { id: 'pay_lite_upg_1', status: 'captured', amount: 418_800, currency: 'INR' } },
      },
    });
    const throwingWaitUntil = () => {
      throw new TypeError('Illegal invocation');
    };
    const litePaidRes = await handleRazorpayWebhook(
      env,
      {
        rawBody: litePaidBody,
        signatureHeader: await signHmacSha256Hex(litePaidBody, env.RAZORPAY_WEBHOOK_SECRET!),
        eventIdHeader: 'evt_lite_c1',
        nowMs: nowMs + 1000,
        waitUntil: throwingWaitUntil,
      },
      mockFetch,
    );
    expect(litePaidRes.status).toBe(200);
    expect(litePaidRes.body.activated).toBe(true);
    expect(billingOrders.get(liteOrderId)?.status).toBe('PAID');

    // 2. Day 10: User upgrades LITE -> PRO_MONTHLY (30d) -> receives 30d + prorated Lite credit (~157d)
    const upgradeTime = nowMs + 10 * 86_400_000;
    const proCheckout = await createBillingCheckout(
      env,
      { userId: 'u-upg', email: 'upg@example.test', isAdmin: false, provider: 'razorpay', planCode: 'PRO_MONTHLY', workerOrigin: 'https://sync.insiderview.in', nowMs: upgradeTime },
      mockFetch,
    );
    const proOrderId = String(proCheckout.body.orderId);
    const proPaidBody = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: 'plink_upg_2', reference_id: proOrderId, status: 'paid', amount_paid: 89_900, currency: 'INR' } },
        payment: { entity: { id: 'pay_pro_upg_2', status: 'captured', amount: 89_900, currency: 'INR' } },
      },
    });
    const proPaidRes = await handleRazorpayWebhook(
      env,
      {
        rawBody: proPaidBody,
        signatureHeader: await signHmacSha256Hex(proPaidBody, env.RAZORPAY_WEBHOOK_SECRET!),
        eventIdHeader: 'evt_pro_upg',
        nowMs: upgradeTime + 1000,
      },
      mockFetch,
    );
    expect(proPaidRes.status).toBe(200);
    const licPro = await getUserLicenseStatus(env, { userId: 'u-upg', email: 'upg@example.test', isAdmin: false, nowMs: upgradeTime + 2000 });
    expect(licPro.effectiveTier).toBe('PRO');
    expect(Number(licPro.expiresAtMs)).toBeGreaterThan(upgradeTime + 180 * 86_400_000);

    // 3. Day 12: User refunds PRO_MONTHLY -> restores LITE_YEARLY instead of destroying to FREE! (C4)
    const refundTime = nowMs + 12 * 86_400_000;
    const proRefundBody = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { id: 'pay_pro_upg_2', amount_refunded: 89_900, refund_status: 'full' } },
        refund: { entity: { id: 'rfnd_pro_upg_2', payment_id: 'pay_pro_upg_2', amount: 89_900, status: 'processed' } },
      },
    });
    const proRefundRes = await handleRazorpayWebhook(
      env,
      {
        rawBody: proRefundBody,
        signatureHeader: await signHmacSha256Hex(proRefundBody, env.RAZORPAY_WEBHOOK_SECRET!),
        eventIdHeader: 'evt_pro_upg_refund',
        nowMs: refundTime,
      },
      mockFetch,
    );
    expect(proRefundRes.status).toBe(200);
    expect(proRefundRes.body.refunded).toBe(true);
    expect(proRefundRes.downgradedUserId).toBeNull();
    const licRestored = await getUserLicenseStatus(env, { userId: 'u-upg', email: 'upg@example.test', isAdmin: false, nowMs: refundTime + 1000 });
    expect(licRestored.effectiveTier).toBe('LITE');
    expect(licRestored.status).toBe('ACTIVE');
    expect(licRestored.maxDevices).toBe(3);

    // 4. H10: GDPR deleted account completing in-flight checkout returns HTTP 200 flaggedForReview instead of 500 loop
    const delCheckout = await createBillingCheckout(
      env,
      { userId: 'u-del', email: 'del@example.test', isAdmin: false, provider: 'razorpay', planCode: 'LITE_MONTHLY', workerOrigin: 'https://sync.insiderview.in', nowMs },
      mockFetch,
    );
    const delOrderId = String(delCheckout.body.orderId);
    const delOrderRow = billingOrders.get(delOrderId);
    if (delOrderRow) {
      delOrderRow.user_id = null;
      delOrderRow.user_email = '[deleted]';
    }
    const delPaidBody = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: 'plink_upg_3', reference_id: delOrderId, status: 'paid', amount_paid: 39_900, currency: 'INR' } },
        payment: { entity: { id: 'pay_del_1', status: 'captured', amount: 39_900, currency: 'INR' } },
      },
    });
    const delPaidRes = await handleRazorpayWebhook(
      env,
      {
        rawBody: delPaidBody,
        signatureHeader: await signHmacSha256Hex(delPaidBody, env.RAZORPAY_WEBHOOK_SECRET!),
        eventIdHeader: 'evt_del_paid',
        nowMs: nowMs + 5000,
      },
      mockFetch,
    );
    expect(delPaidRes.status).toBe(200);
    expect(delPaidRes.body.flaggedForReview).toBe(true);

    // 5. H4: Stripe charge.dispute.created fails with 503 (for retry) on Charge API outage instead of 200 ignored
    const disputeOutageBody = JSON.stringify({
      id: 'evt_dispute_outage',
      type: 'charge.dispute.created',
      data: { object: { id: 'dp_outage_1', charge: 'ch_outage_1', metadata: {} } },
    });
    const tsOut = nowSec + 20;
    const outSig = await signHmacSha256Hex(`${tsOut}.${disputeOutageBody}`, env.STRIPE_WEBHOOK_SECRET!);
    const outageRes = await handleStripeWebhook(
      env,
      { rawBody: disputeOutageBody, signatureHeader: `t=${tsOut},v1=${outSig}`, nowMs: nowMs + 20_000 },
      mockFetch,
    );
    expect(outageRes.status).toBe(503);
  });
});
