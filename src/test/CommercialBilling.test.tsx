import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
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
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import { sharedLicenseManager } from '../services/licenseManager';
import { useAppStore } from '../store/useAppStore';

function createBillingMockDb() {
  const userLicenses = new Map<string, Record<string, any>>();
  const deviceLeases = new Map<string, Record<string, any>>();
  const billingOrders = new Map<string, Record<string, any>>();
  const webhookEvents = new Set<string>();
  const auditEvents: Array<Record<string, any>> = [];

  const db = {
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, ' ').trim();
      const exec = (args: any[]) => ({
        async run() {
          if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX')) {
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
          if (q.startsWith("UPDATE billing_orders SET status = 'PAID'")) {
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
          if (q.startsWith("UPDATE billing_orders SET status = 'REFUNDED'")) {
            const [refundedAt, updatedAt, id] = args;
            const row = billingOrders.get(id);
            if (!row || row.status !== 'PAID') return { success: true, meta: { changes: 0 } };
            row.status = 'REFUNDED';
            row.refunded_at_ms = refundedAt;
            row.updated_at_ms = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE billing_orders SET status = 'CANCELED'")) {
            const [updatedAt, id] = args;
            const row = billingOrders.get(id);
            if (!row || row.status !== 'PENDING') return { success: true, meta: { changes: 0 } };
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
          if (q.startsWith('INSERT INTO user_licenses')) {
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
          if (q.startsWith("UPDATE user_licenses SET tier = 'FREE', status = 'REVOKED'")) {
            const [max_devices, expires_at_ms, notes, updated_at_ms, user_id, last_key_id] = args;
            const row = userLicenses.get(user_id);
            if (!row || row.last_key_id !== last_key_id) {
              return { success: true, meta: { changes: 0 } };
            }
            row.tier = 'FREE';
            row.status = 'REVOKED';
            row.max_devices = max_devices;
            row.expires_at_ms = expires_at_ms;
            row.notes = notes;
            row.updated_at_ms = updated_at_ms;
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith('INSERT INTO license_audit_events')) {
            const [id, user_id, actor_email, event_type, summary, metadata_json, created_at_ms] = args;
            auditEvents.push({ id, user_id, actor_email, event_type, summary, metadata_json, created_at_ms });
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
        async first<T>() {
          if (q.startsWith('SELECT * FROM billing_orders WHERE id = ? AND user_id = ?')) {
            const row = billingOrders.get(args[0]);
            return (row && row.user_id === args[1] ? { ...row } : null) as T | null;
          }
          if (q.startsWith('SELECT * FROM billing_orders WHERE id = ? AND provider = ?')) {
            const row = billingOrders.get(args[0]);
            return (row && row.provider === args[1] ? { ...row } : null) as T | null;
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

  return { db, userLicenses, billingOrders, auditEvents };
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

describe('Step 1: Automated Commercial Payment Checkout & Webhooks (Razorpay INR + Stripe USD)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('Verifies Razorpay HMAC-SHA256 webhook signatures and activates PRO idempotently with amount/currency guard and safe refund revocation', async () => {
    const { db, auditEvents } = createBillingMockDb();
    const env = makeBillingEnv(db);
    const nowMs = 1_800_000_000_000;

    // 1. Create Razorpay Payment Link checkout for PRO_MONTHLY (₹1,499 = 149900 paise)
    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('/v1/payment_links')) {
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.amount).toBe(149_900);
        expect(body.currency).toBe('INR');
        return new Response(
          JSON.stringify({ id: 'plink_test_001', short_url: 'https://rzp.io/i/test001' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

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
    expect(checkout.body.checkoutUrl).toBe('https://rzp.io/i/test001');
    const orderId = String(checkout.body.orderId);

    // 2. Reject invalid Razorpay signature
    const badRes = await handleRazorpayWebhook(env, {
      rawBody: JSON.stringify({ event: 'payment_link.paid' }),
      signatureHeader: 'deadbeef'.repeat(8),
      nowMs: nowMs + 1000,
    });
    expect(badRes.status).toBe(401);

    // 3. Reject underpaid webhook payload even with valid HMAC signature
    const underpaidBody = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: 'plink_test_001', reference_id: orderId, amount_paid: 100, currency: 'INR' } },
        payment: { entity: { id: 'pay_underpaid', amount: 100, currency: 'INR' } },
      },
    });
    const underpaidSig = await signHmacSha256Hex(underpaidBody, env.RAZORPAY_WEBHOOK_SECRET!);
    expect(await verifyRazorpayWebhookSignature(underpaidBody, underpaidSig, env.RAZORPAY_WEBHOOK_SECRET!)).toBe(true);
    const underpaidRes = await handleRazorpayWebhook(env, {
      rawBody: underpaidBody,
      signatureHeader: underpaidSig,
      eventIdHeader: 'evt_rzp_underpaid',
      nowMs: nowMs + 2000,
    });
    expect(underpaidRes.status).toBe(400);

    // 4. Valid Razorpay payment_link.paid webhook activates PRO for 30 days
    const paidBody = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: 'plink_test_001', reference_id: orderId, amount_paid: 149_900, currency: 'INR' } },
        payment: { entity: { id: 'pay_rzp_live_1', amount: 149_900, currency: 'INR' } },
      },
    });
    const paidSig = await signHmacSha256Hex(paidBody, env.RAZORPAY_WEBHOOK_SECRET!);
    const paidRes = await handleRazorpayWebhook(env, {
      rawBody: paidBody,
      signatureHeader: paidSig,
      eventIdHeader: 'evt_rzp_paid_1',
      nowMs: nowMs + 3000,
    });
    expect(paidRes.status).toBe(200);
    expect(paidRes.body.activated).toBe(true);

    const lic1 = await getUserLicenseStatus(env, {
      userId: 'user-rzp-1',
      email: 'indian.trader@example.test',
      isAdmin: false,
      nowMs: nowMs + 4000,
    });
    expect(lic1.effectiveTier).toBe('PRO');
    expect(lic1.source).toBe('RAZORPAY');
    const firstExpiry = lic1.expiresAtMs;
    expect(firstExpiry).toBe(nowMs + 3000 + 30 * 86_400_000);

    // 5. Replayed webhook (same event ID OR different event ID for same paid order) MUST NOT double-credit days!
    const dup1 = await handleRazorpayWebhook(env, {
      rawBody: paidBody,
      signatureHeader: paidSig,
      eventIdHeader: 'evt_rzp_paid_1',
      nowMs: nowMs + 5000,
    });
    expect(dup1.status).toBe(200);
    expect(dup1.body.duplicate).toBe(true);

    const dup2 = await handleRazorpayWebhook(env, {
      rawBody: paidBody,
      signatureHeader: paidSig,
      eventIdHeader: 'evt_rzp_paid_duplicate_2',
      nowMs: nowMs + 6000,
    });
    expect(dup2.status).toBe(200);
    expect(dup2.body.alreadyPaid).toBe(true);

    const licAfterReplay = await getUserLicenseStatus(env, {
      userId: 'user-rzp-1',
      email: 'indian.trader@example.test',
      isAdmin: false,
      nowMs: nowMs + 7000,
    });
    expect(licAfterReplay.expiresAtMs).toBe(firstExpiry);

    // 6. Full refund revokes entitlement cleanly back to FREE
    const refundBody = JSON.stringify({
      event: 'refund.created',
      payload: {
        refund: { entity: { id: 'rfnd_1', payment_id: 'pay_rzp_live_1', amount: 149_900, notes: { order_id: orderId } } },
      },
    });
    const refundSig = await signHmacSha256Hex(refundBody, env.RAZORPAY_WEBHOOK_SECRET!);
    const refundRes = await handleRazorpayWebhook(env, {
      rawBody: refundBody,
      signatureHeader: refundSig,
      eventIdHeader: 'evt_rzp_refund_1',
      nowMs: nowMs + 10_000,
    });
    expect(refundRes.status).toBe(200);
    expect(refundRes.body.refunded).toBe(true);

    const licAfterRefund = await getUserLicenseStatus(env, {
      userId: 'user-rzp-1',
      email: 'indian.trader@example.test',
      isAdmin: false,
      nowMs: nowMs + 11_000,
    });
    expect(licAfterRefund.effectiveTier).toBe('FREE');
    expect(auditEvents.some((e) => e.event_type === 'PAYMENT_ACTIVATED')).toBe(true);
    expect(auditEvents.some((e) => e.event_type === 'PAYMENT_REFUNDED')).toBe(true);
  });

  it('Enforces Stripe timestamp replay window, multi-v1 secret rotation, instant return-sync race safety, and higher-tier guard', async () => {
    const { db } = createBillingMockDb();
    const env = makeBillingEnv(db);
    const nowMs = 1_800_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);

    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/v1/checkout/sessions') && init?.method === 'POST') {
        const params = new URLSearchParams(String(init?.body || ''));
        expect(params.get('line_items[0][price_data][unit_amount]')).toBe('41900');
        expect(params.get('line_items[0][price_data][currency]')).toBe('usd');
        return new Response(
          JSON.stringify({ id: 'cs_test_inst_yearly', url: 'https://checkout.stripe.com/c/pay/cs_test_inst_yearly' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (String(url).includes('/v1/checkout/sessions/cs_test_inst_yearly') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            id: 'cs_test_inst_yearly',
            status: 'complete',
            payment_status: 'paid',
            amount_total: 41_900,
            currency: 'usd',
            payment_intent: 'pi_stripe_999',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const checkout = await createBillingCheckout(
      env,
      {
        userId: 'user-stripe-1',
        email: 'global.quant@example.test',
        isAdmin: false,
        provider: 'stripe',
        planCode: 'INST_YEARLY',
        workerOrigin: 'https://sync.insiderview.in',
        nowMs,
      },
      mockFetch,
    );
    expect(checkout.status).toBe(200);
    const orderId = String(checkout.body.orderId);

    // 1. Stale Stripe timestamp (>300s old) MUST be rejected even with valid signature
    const stripeBody = JSON.stringify({
      id: 'evt_stripe_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_inst_yearly',
          client_reference_id: orderId,
          payment_status: 'paid',
          amount_total: 41_900,
          currency: 'usd',
          payment_intent: 'pi_stripe_999',
        },
      },
    });
    const staleTs = nowSec - 600;
    const staleSig = await signHmacSha256Hex(`${staleTs}.${stripeBody}`, env.STRIPE_WEBHOOK_SECRET!);
    expect(
      await verifyStripeWebhookSignature(stripeBody, `t=${staleTs},v1=${staleSig}`, env.STRIPE_WEBHOOK_SECRET!, nowSec),
    ).toBe(false);

    // 2. Instant return-sync activates INSTITUTIONAL (365 days) immediately
    const syncRes = await syncBillingOrderStatus(
      env,
      {
        userId: 'user-stripe-1',
        email: 'global.quant@example.test',
        isAdmin: false,
        orderId,
        nowMs: nowMs + 1000,
      },
      mockFetch,
    );
    expect(syncRes.status).toBe(200);
    expect((syncRes.body.order as any).status).toBe('PAID');
    expect((syncRes.body.license as any).effectiveTier).toBe('INSTITUTIONAL');
    const expiryAfterSync = (syncRes.body.license as any).expiresAtMs;

    // 3. Arriving Stripe webhook with rotated multi-v1 header succeeds cleanly WITHOUT double-crediting 365 days!
    const validSig = await signHmacSha256Hex(`${nowSec}.${stripeBody}`, env.STRIPE_WEBHOOK_SECRET!);
    const rotatedHeader = `t=${nowSec},v1=${'00'.repeat(32)},v1=${validSig}`;
    const whRes = await handleStripeWebhook(env, {
      rawBody: stripeBody,
      signatureHeader: rotatedHeader,
      nowMs: nowMs + 2000,
    });
    expect(whRes.status).toBe(200);
    expect(whRes.body.alreadyPaid).toBe(true);

    const licAfterWh = await getUserLicenseStatus(env, {
      userId: 'user-stripe-1',
      email: 'global.quant@example.test',
      isAdmin: false,
      nowMs: nowMs + 3000,
    });
    expect(licAfterWh.expiresAtMs).toBe(expiryAfterSync);

    // 4. Attempting to downgrade active INSTITUTIONAL to PRO via checkout is safely blocked (409)
    const downgradeAttempt = await createBillingCheckout(
      env,
      {
        userId: 'user-stripe-1',
        email: 'global.quant@example.test',
        isAdmin: false,
        provider: 'stripe',
        planCode: 'PRO_MONTHLY',
        workerOrigin: 'https://sync.insiderview.in',
        nowMs: nowMs + 4000,
      },
      mockFetch,
    );
    expect(downgradeAttempt.status).toBe(409);
    expect(downgradeAttempt.body.code).toBe('HIGHER_TIER_ACTIVE');

    // 5. Order history returns the paid order & catalog exposes configured status
    const orders = await listUserBillingOrders(env, 'user-stripe-1');
    expect(orders.orders).toHaveLength(1);
    expect(orders.orders[0].status).toBe('PAID');
    const cat = getBillingCatalogForClient(env);
    expect(cat.providers.razorpay.configured).toBe(true);
    expect(cat.providers.stripe.configured).toBe(true);
  });

  it('Permits official Razorpay and Stripe hosted checkout origins in Electron URL allowlist while blocking untrusted hosts', () => {
    expect(isAllowedOAuthUrl('https://rzp.io/i/abc123')).not.toBeNull();
    expect(isAllowedOAuthUrl('https://checkout.stripe.com/c/pay/cs_live_123')).not.toBeNull();
    expect(isAllowedOAuthUrl('http://checkout.stripe.com/c/pay/cs_live_123')).toBeNull();
    expect(isAllowedOAuthUrl('https://evil-phishing.example.com/pay')).toBeNull();
  });

  it('Renders Razorpay & Stripe Upgrade Checkout controls in LicenseManagerModal and starts hosted checkout', async () => {
    vi.spyOn(sharedCloudSyncClient, 'hasActiveSession').mockReturnValue(true);
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...sharedCloudSyncClient.getState(),
      serverUrl: 'https://sync.example.test',
      token: 'valid-jwt-token',
      user: { id: 'u-ui-1', email: 'ui@example.test', displayName: 'UI Trader' },
    });
    vi.spyOn(sharedLicenseManager, 'refreshAndBindDevice').mockResolvedValue(
      sharedLicenseManager.getSnapshot(),
    );

    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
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
        return new Response(
          JSON.stringify({
            ok: true,
            orderId: 'ord_ui_123',
            invoiceNumber: 'INV-202612-ABCDEF',
            provider: 'razorpay',
            checkoutUrl: 'https://rzp.io/i/ui123',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    useAppStore.setState({ isLicenseModalOpen: true, licenseModalFeatureHint: null });
    render(<LicenseManagerModal />);

    // Toggle Razorpay INR + Yearly -> price updates to ₹13,999
    fireEvent.click(screen.getByTestId('billing-provider-razorpay'));
    fireEvent.click(screen.getByTestId('billing-cycle-yearly'));
    expect(screen.getByTestId('license-price-PRO')).toHaveTextContent('₹13,999');

    // Toggle Stripe USD -> price updates to $179
    fireEvent.click(screen.getByTestId('billing-provider-stripe'));
    expect(screen.getByTestId('license-price-PRO')).toHaveTextContent('$179');

    // Click Upgrade on PRO -> calls /api/billing/checkout, opens checkout URL & shows pending verification banner
    fireEvent.click(screen.getByTestId('license-upgrade-btn-PRO'));
    await waitFor(() => {
      expect(screen.getByTestId('billing-pending-banner')).toBeInTheDocument();
    });
    expect(openSpy).toHaveBeenCalledWith('https://rzp.io/i/ui123', '_blank', 'noopener,noreferrer');
    expect(fetchSpy).toHaveBeenCalled();

    useAppStore.setState({ isLicenseModalOpen: false });
  });
});
