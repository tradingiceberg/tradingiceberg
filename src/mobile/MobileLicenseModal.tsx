import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Crown,
  ExternalLink,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  Receipt,
  RefreshCw,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import {
  sharedLicenseManager,
  useLicenseSnapshot,
} from '../services/licenseManager';
import {
  LICENSE_TIER_CATALOG,
  LICENSE_TIER_RANK,
  formatLicenseKeyDraft,
  getLicenseHintBannerMeta,
  getLicenseTierMeta,
  isValidLicenseKeyClientFormat,
  type LicenseModalHint,
  type LicenseTier,
} from '../services/licensePolicy';
import {
  DEFAULT_CLIENT_BILLING_PLANS,
  clearPendingCheckout,
  createBillingCheckoutSession,
  detectDefaultBillingProvider,
  fetchBillingCatalog,
  fetchBillingOrders,
  formatBillingPrice,
  formatMonthlyEquivalentPrice,
  loadPendingCheckout,
  openHostedCheckoutUrl,
  pickRecentPendingOrderFromHistory,
  resolvePlanCodeForTier,
  savePendingCheckout,
  startPendingCheckoutMonitor,
  syncBillingOrderPayment,
  type BillingCatalogResponse,
  type BillingOrderRecord,
  type BillingProviderId,
  type PendingCheckoutRecord,
} from '../services/billingClient';
import { registerMobileAppStateChange } from './mobileNativeBridge';
import type { LegalDocTab } from '../services/legalCompliance';
import { PricingComparisonTable } from '../components/settings/PricingComparisonTable';

export interface MobileLicenseModalProps {
  open: boolean;
  onClose: () => void;
  isLightTheme: boolean;
  featureHint?: LicenseModalHint | null;
  onEnterSimulationMode?: () => void;
  onOpenLegal?: (tab: LegalDocTab) => void;
}

function hasActiveCloudSession(cs = sharedCloudSyncClient.getState()): boolean {
  return Boolean(cs.user && (cs.token || cs.refreshToken));
}

function formatDateShort(tsMs: number): string {
  try {
    return new Date(tsMs).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return new Date(tsMs).toISOString().slice(0, 10);
  }
}

export const MobileLicenseModal: React.FC<MobileLicenseModalProps> = ({
  open,
  onClose,
  isLightTheme,
  featureHint = null,
  onOpenLegal,
}) => {
  const snapshot = useLicenseSnapshot();
  const [cloudConnected, setCloudConnected] = useState<boolean>(() => hasActiveCloudSession());
  const [keyInput, setKeyInput] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showFullSheet, setShowFullSheet] = useState<boolean>(() => !featureHint);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    kind?: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [billingProvider, setBillingProvider] = useState<BillingProviderId>(() =>
    detectDefaultBillingProvider(),
  );
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'loaded' | 'fallback'>('loading');
  const [billingCatalog, setBillingCatalog] = useState<BillingCatalogResponse>({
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
  });
  const [pendingOrder, setPendingOrder] = useState<PendingCheckoutRecord | null>(() =>
    loadPendingCheckout(),
  );
  const [autoCheckPaused, setAutoCheckPaused] = useState(false);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [billingOrders, setBillingOrders] = useState<BillingOrderRecord[]>([]);
  const [showOrders, setShowOrders] = useState(false);

  const checkoutInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setCloudConnected(hasActiveCloudSession());
    return sharedCloudSyncClient.subscribe((cs) => {
      const nextConnected = hasActiveCloudSession(cs);
      setCloudConnected(nextConnected);
      if (!nextConnected) {
        clearPendingCheckout();
        setPendingOrder(null);
        setBillingOrders([]);
      }
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setFeedback(null);
    setPopupBlocked(false);
    setAutoCheckPaused(false);
    const persisted = loadPendingCheckout();
    if (persisted) setPendingOrder(persisted);
    void sharedLicenseManager.refreshAndBindDevice();
    setCatalogStatus('loading');
    void fetchBillingCatalog().then((cat) => {
      if (cancelled) return;
      setBillingCatalog(cat);
      setCatalogStatus(cat.fromFallback ? 'fallback' : 'loaded');
      setBillingProvider((prev) => {
        if (prev === 'razorpay' && !cat.providers.razorpay.configured && cat.providers.stripe.configured) {
          return 'stripe';
        }
        if (prev === 'stripe' && !cat.providers.stripe.configured && cat.providers.razorpay.configured) {
          return 'razorpay';
        }
        return prev;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !cloudConnected) return;
    let cancelled = false;
    void fetchBillingOrders().then((res) => {
      if (cancelled || !res.ok) return;
      setBillingOrders(res.orders);
      setPendingOrder((prev) => {
        if (prev) return prev;
        const recent = pickRecentPendingOrderFromHistory(res.orders);
        if (recent) savePendingCheckout(recent);
        return recent;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [open, cloudConnected]);

  // Progressive-backoff polling + instant sync on Android app resume (returning from UPI/GPay/Chrome)
  useEffect(() => {
    if (!open || !pendingOrder) return;
    let cancelled = false;
    setAutoCheckPaused(false);
    const monitor = startPendingCheckoutMonitor({
      orderId: pendingOrder.orderId,
      onResult: (res) => {
        if (cancelled) return;
        if (res.paid) {
          setPendingOrder(null);
          setPopupBlocked(false);
          setFeedback({ ok: true, kind: 'success', text: res.message });
          void fetchBillingOrders().then((ordRes) => {
            if (!cancelled && ordRes.ok) setBillingOrders(ordRes.orders);
          });
        } else if (res.terminal) {
          setPendingOrder(null);
          setPopupBlocked(false);
          setFeedback({ ok: false, kind: 'error', text: res.message });
          void fetchBillingOrders().then((ordRes) => {
            if (!cancelled && ordRes.ok) setBillingOrders(ordRes.orders);
          });
        }
      },
      onAutoCheckPaused: () => {
        if (!cancelled) setAutoCheckPaused(true);
      },
    });
    const unsubNativeResume = registerMobileAppStateChange((isActive) => {
      if (isActive && !cancelled) {
        monitor.triggerNow();
      }
    });
    return () => {
      cancelled = true;
      monitor.stop();
      unsubNativeResume?.();
    };
  }, [open, pendingOrder?.orderId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    setShowFullSheet(!featureHint);
    setFeedback(null);
  }, [open, featureHint]);

  if (!open) return null;

  const activeTierMeta = getLicenseTierMeta(snapshot.effectiveTier);
  const hintedBannerMeta = getLicenseHintBannerMeta(
    featureHint,
    snapshot.effectiveTier,
    snapshot.features,
  );
  const cloudEmail = sharedCloudSyncClient.getState().user?.email || null;

  const bg = isLightTheme ? '#FFFFFF' : '#111622';
  const cardBg = isLightTheme ? '#F8FAFC' : '#181F2E';
  const border = isLightTheme ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.1)';
  const text = isLightTheme ? '#0F172A' : '#F8FAFC';
  const muted = isLightTheme ? '#475569' : '#94A3B8';

  const anyCheckoutBusy = Boolean(busyAction?.startsWith('checkout:'));
  const rzpReady = billingCatalog.providers.razorpay.configured;
  const stripeReady = billingCatalog.providers.stripe.configured;
  const selectedReady = billingProvider === 'razorpay' ? rzpReady : stripeReady;
  const altProvider: BillingProviderId = billingProvider === 'razorpay' ? 'stripe' : 'razorpay';
  const altReady = altProvider === 'razorpay' ? rzpReady : stripeReady;

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = keyInput.trim().toUpperCase();
    if (!isValidLicenseKeyClientFormat(cleaned)) {
      setFeedback({ ok: false, kind: 'error', text: 'Enter valid key format: TIBG-LITE-XXXX-XXXX-XXXX or TIBG-PRO-XXXX-XXXX-XXXX' });
      return;
    }
    setBusyAction('redeem');
    setFeedback(null);
    try {
      const res = await sharedLicenseManager.redeemLicenseKey(cleaned);
      if (mountedRef.current) {
        setFeedback({ ok: res.ok, kind: res.ok ? 'success' : 'error', text: res.message });
        if (res.ok) setKeyInput('');
      }
    } catch {
      if (mountedRef.current) {
        setFeedback({ ok: false, kind: 'error', text: 'Network error redeeming license key.' });
      }
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleStartCheckout = async (tier: Exclude<LicenseTier, 'FREE'>, label: string) => {
    if (checkoutInFlightRef.current) return;
    if (!cloudConnected) {
      setFeedback({
        ok: false,
        kind: 'error',
        text: 'Sign in to Cloud Sync first so your paid license activates on your account.',
      });
      return;
    }
    checkoutInFlightRef.current = true;
    setBusyAction(`checkout:${tier}`);
    setFeedback(null);
    setPopupBlocked(false);
    try {
      const planCode = resolvePlanCodeForTier(tier, billingCycle);
      const res = await createBillingCheckoutSession({
        provider: billingProvider,
        planCode,
      });
      if (!mountedRef.current) return;
      if (!res.ok || !res.checkoutUrl || !res.orderId) {
        setFeedback({ ok: false, kind: 'error', text: res.error || 'Could not start checkout.' });
        return;
      }
      const saved = savePendingCheckout({
        orderId: res.orderId,
        invoiceNumber: res.invoiceNumber || res.orderId,
        provider: billingProvider,
        checkoutUrl: res.checkoutUrl,
        planLabel: label,
      });
      setPendingOrder(saved);
      const opened = await openHostedCheckoutUrl(res.checkoutUrl);
      if (!mountedRef.current) return;
      if (opened) {
        setFeedback({
          ok: true,
          kind: 'success',
          text: 'Checkout opened. Complete payment — your plan activates automatically when you return.',
        });
      } else {
        setPopupBlocked(true);
        setFeedback({
          ok: false,
          kind: 'info',
          text: 'Browser blocked the checkout tab. Tap "Open Checkout" below to pay.',
        });
      }
      void fetchBillingOrders().then((ordRes) => {
        if (mountedRef.current && ordRes.ok) setBillingOrders(ordRes.orders);
      });
    } catch {
      if (mountedRef.current) {
        setFeedback({ ok: false, kind: 'error', text: 'Network error starting checkout. Please retry.' });
      }
    } finally {
      checkoutInFlightRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleManualSync = async (orderId: string) => {
    setBusyAction(`sync:${orderId}`);
    setFeedback(null);
    try {
      const res = await syncBillingOrderPayment(orderId);
      if (!mountedRef.current) return;
      setFeedback({
        ok: Boolean(res.paid),
        kind: res.paid ? 'success' : res.terminal || !res.ok ? 'error' : 'info',
        text: res.message,
      });
      if (res.paid || res.terminal) {
        setPendingOrder((prev) => (prev?.orderId === orderId ? null : prev));
        setPopupBlocked(false);
      }
      const ordRes = await fetchBillingOrders();
      if (mountedRef.current && ordRes.ok) setBillingOrders(ordRes.orders);
    } catch {
      if (mountedRef.current) {
        setFeedback({ ok: false, kind: 'error', text: 'Network error verifying payment. Please retry.' });
      }
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  };

  if (hintedBannerMeta && !showFullSheet && !snapshot.seatLimitExceeded) {
    const reqTier: 'LITE' | 'PRO' = hintedBannerMeta.requiredTier === 'LITE' ? 'LITE' : 'PRO';
    const isAtMaxPlan =
      Boolean(hintedBannerMeta.isPlanCap) ||
      LICENSE_TIER_RANK[snapshot.effectiveTier] >= LICENSE_TIER_RANK[reqTier];
    const accentGlow = reqTier === 'PRO' ? '#F59E0B' : isLightTheme ? '#0284C7' : '#38BDF8';
    const currency: 'INR' | 'USD' = billingProvider === 'razorpay' ? 'INR' : 'USD';
    const getMobileTierPrice = (tier: 'LITE' | 'PRO') => {
      const code = resolvePlanCodeForTier(tier, billingCycle);
      const plan =
        billingCatalog.plans.find((p) => p.code === code) ||
        DEFAULT_CLIENT_BILLING_PLANS.find((p) => p.code === code);
      const eq = plan
        ? formatMonthlyEquivalentPrice(plan, currency)
        : { primary: currency === 'INR' ? '₹0' : '$0', billedNote: 'Billed monthly' };
      return {
        price: eq.primary,
        note: eq.billedNote || 'Billed monthly',
        label: plan?.name || `TradingIceberg ${tier}`,
      };
    };
    const litePrice = getMobileTierPrice('LITE');
    const proPrice = getMobileTierPrice('PRO');
    const providerReady =
      billingProvider === 'razorpay'
        ? billingCatalog.providers.razorpay.configured
        : billingCatalog.providers.stripe.configured;

    const handleMobilePopupCta = (tier: 'LITE' | 'PRO', label: string) => {
      setShowFullSheet(true);
      if (!cloudConnected) {
        setFeedback({
          ok: false,
          kind: 'error',
          text: 'Sign in to Cloud Sync first so your paid license activates on your TradingIceberg account.',
        });
        return;
      }
      if (!providerReady) {
        setFeedback({
          ok: false,
          kind: 'info',
          text: 'Selected online payment gateway is not enabled yet. Switch currency or redeem a TradingIceberg license key below.',
        });
        return;
      }
      void handleStartCheckout(tier, label);
    };

    return (
      <div
        data-testid="mobile-upgrade-popup"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 1450,
          background: 'rgba(2, 6, 18, 0.78)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'flex-end',
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Upgrade TradingIceberg Plan"
          style={{
            background: isLightTheme ? '#FFFFFF' : 'linear-gradient(180deg, #131B2E 0%, #0C111E 100%)',
            color: text,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            borderTop: `2px solid ${accentGlow}`,
            padding: '16px 16px max(20px, env(safe-area-inset-bottom))',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            maxHeight: '86dvh',
            overflowY: 'auto',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <img
                src="./brand-emblem.png"
                alt="TradingIceberg"
                width={22}
                height={22}
                style={{ width: 22, height: 22, borderRadius: 6, objectFit: 'cover' }}
              />
              <span style={{ fontSize: 12, fontWeight: 800, color: accentGlow, letterSpacing: '0.04em' }}>
                {reqTier} FEATURE
              </span>
            </div>
            <button
              type="button"
              data-testid="mobile-upgrade-popup-close-btn"
              aria-label="Close upgrade prompt"
              onClick={onClose}
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: 'transparent',
                color: muted,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={15} />
            </button>
          </div>

          <div
            data-testid="mobile-license-feature-gate-banner"
            style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}
          >
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 12,
                background: reqTier === 'PRO' ? 'rgba(245,158,11,0.18)' : 'rgba(56,189,248,0.18)',
                border: `1px solid ${accentGlow}66`,
                display: 'grid',
                placeItems: 'center',
                color: accentGlow,
              }}
            >
              <Crown size={20} />
            </div>
            <div style={{ fontSize: 16, fontWeight: 800, lineHeight: 1.25 }}>
              {hintedBannerMeta.title}
            </div>
            <div style={{ fontSize: 12, color: muted, lineHeight: 1.45 }}>
              {hintedBannerMeta.description}
            </div>
          </div>

          {!isAtMaxPlan ? (
            <>
          <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {(['monthly', 'yearly'] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setBillingCycle(c)}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: `1px solid ${billingCycle === c ? '#2962FF' : border}`,
                  background: billingCycle === c ? '#2962FF' : 'transparent',
                  color: billingCycle === c ? '#FFFFFF' : muted,
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {c === 'monthly' ? 'Monthly' : 'Yearly (Save)'}
              </button>
            ))}
            {(
              [
                { id: 'razorpay' as const, label: '₹ INR' },
                { id: 'stripe' as const, label: '$ USD' },
              ]
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setBillingProvider(p.id)}
                style={{
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: `1px solid ${billingProvider === p.id ? accentGlow : border}`,
                  background: billingProvider === p.id ? cardBg : 'transparent',
                  color: billingProvider === p.id ? text : muted,
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            {(
              [
                { tier: 'LITE' as const, label: 'Lite', accent: '#38BDF8', data: litePrice, summary: '3 charts · 5 ind · Vol Profile · Indian Footprint' },
                { tier: 'PRO' as const, label: 'Pro', accent: '#F59E0B', data: proPrice, summary: '6 charts · 10 ind + ATR · All-Market Footprint · DOM' },
              ]
            ).map((opt) => {
              const isRec = opt.tier === reqTier;
              const already = LICENSE_TIER_RANK[snapshot.effectiveTier] >= LICENSE_TIER_RANK[opt.tier];
              return (
                <div
                  key={opt.tier}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: cardBg,
                    border: isRec ? `1.5px solid ${opt.accent}` : `1px solid ${border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 14, fontWeight: 800, color: opt.accent }}>{opt.label}</span>
                      {isRec && (
                        <span style={{ fontSize: 9, fontWeight: 800, padding: '1px 6px', borderRadius: 999, background: opt.accent, color: '#06101F' }}>
                          NEEDED
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 900, marginTop: 4 }}>
                      {opt.data.price}
                      <span style={{ fontSize: 11, fontWeight: 500, color: muted }}>/mo</span>
                    </div>
                    <div style={{ fontSize: 10, color: muted }}>{opt.data.note}</div>
                    <div style={{ fontSize: 10.5, color: muted, marginTop: 6, lineHeight: 1.35 }}>
                      {opt.summary}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={already}
                    onClick={() => handleMobilePopupCta(opt.tier, opt.data.label)}
                    style={{
                      width: '100%',
                      height: 34,
                      borderRadius: 8,
                      border: 'none',
                      background: already
                        ? 'rgba(148,163,184,0.2)'
                        : isRec
                          ? opt.tier === 'PRO'
                            ? '#D97706'
                            : '#2962FF'
                          : isLightTheme
                            ? '#E2E8F0'
                            : 'rgba(255,255,255,0.1)',
                      color: already ? muted : isRec ? '#FFFFFF' : text,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: already ? 'default' : 'pointer',
                    }}
                  >
                    {already ? 'Active' : `Get ${opt.label}`}
                  </button>
                </div>
              );
            })}
          </div>
            </>
          ) : (
            <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ padding: 12, borderRadius: 10, background: cardBg, border: `1px solid ${border}`, fontSize: 12, color: muted }}>
                You are already on <strong style={{ color: text }}>{activeTierMeta.shortLabel}</strong> (maximum capacity). Remove an inactive item before adding another.
              </div>
              <button
                type="button"
                onClick={onClose}
                style={{
                  width: '100%',
                  height: 38,
                  borderRadius: 10,
                  border: 'none',
                  background: '#2962FF',
                  color: '#FFFFFF',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Got it
              </button>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingTop: 4 }}>
            <button
              type="button"
              data-testid="mobile-upgrade-popup-compare-btn"
              onClick={() => setShowFullSheet(true)}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#38BDF8',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Compare All Plans &amp; Redeem Key
            </button>
            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'none',
                border: 'none',
                padding: '4px 6px',
                color: muted,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Later
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="mobile-license-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1450,
        background: 'rgba(5, 8, 16, 0.72)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="TradingIceberg License & Plan"
        style={{
          background: bg,
          color: text,
          borderTopLeftRadius: 18,
          borderTopRightRadius: 18,
          borderTop: `1px solid ${border}`,
          maxHeight: '88dvh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 16px',
            borderBottom: `1px solid ${border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Crown size={18} color={activeTierMeta.accentColor} />
            <span style={{ fontSize: 15, fontWeight: 700 }}>License &amp; Plan</span>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: 999,
                background: activeTierMeta.badgeBg,
                color: activeTierMeta.accentColor,
              }}
            >
              {activeTierMeta.shortLabel}
            </span>
            {snapshot.offlineGraceActive && (
              <span
                style={{
                  fontSize: 10,
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: 'rgba(245, 158, 11, 0.16)',
                  color: isLightTheme ? '#B45309' : '#FCD34D',
                  fontWeight: 700,
                }}
              >
                72h Offline Grace
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              aria-label="Refresh license status"
              disabled={busyAction === 'refresh'}
              onClick={async () => {
                setBusyAction('refresh');
                try {
                  await sharedLicenseManager.refreshAndBindDevice();
                } finally {
                  if (mountedRef.current) setBusyAction(null);
                }
              }}
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: 'transparent',
                color: muted,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={14} />
            </button>
            <button
              type="button"
              data-testid="mobile-license-close-btn"
              aria-label="Close License Manager"
              onClick={onClose}
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: 'transparent',
                color: muted,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div
          style={{
            overflowY: 'auto',
            padding: '16px 16px max(20px, env(safe-area-inset-bottom))',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {hintedBannerMeta && (
            <div
              data-testid="mobile-license-feature-gate-banner"
              style={{
                padding: 12,
                borderRadius: 10,
                border: '1px solid rgba(59, 130, 246, 0.45)',
                background: isLightTheme ? 'rgba(59, 130, 246, 0.08)' : 'rgba(59, 130, 246, 0.14)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <Lock size={15} color="#3B82F6" style={{ marginTop: 2, flexShrink: 0 }} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                    {hintedBannerMeta.title}
                  </div>
                  <div style={{ fontSize: 11.5, color: muted, marginTop: 2 }}>
                    {hintedBannerMeta.description} Upgrade below or redeem a TradingIceberg license key to unlock immediately.
                  </div>
                </div>
              </div>
            </div>
          )}

          {snapshot.seatLimitExceeded && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                border: '1px solid rgba(239, 68, 68, 0.45)',
                background: 'rgba(239, 68, 68, 0.12)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: isLightTheme ? '#991B1B' : '#FCA5A5',
                }}
              >
                <AlertTriangle size={15} />
                <span>Seat Limit Reached ({snapshot.activeDevicesCount}/{snapshot.maxDevices})</span>
              </div>
              <button
                type="button"
                disabled={busyAction === 'takeover'}
                onClick={async () => {
                  setBusyAction('takeover');
                  setFeedback(null);
                  try {
                    const next = await sharedLicenseManager.refreshAndBindDevice({ takeOverOldest: true });
                    if (mountedRef.current) {
                      setFeedback(
                        !next.seatLimitExceeded && next.currentDeviceBound
                          ? { ok: true, kind: 'success', text: 'Seat transferred to this phone.' }
                          : { ok: false, kind: 'error', text: 'Could not transfer seat. Remove an older device below.' },
                      );
                    }
                  } finally {
                    if (mountedRef.current) setBusyAction(null);
                  }
                }}
                style={{
                  height: 36,
                  borderRadius: 8,
                  border: 'none',
                  background: '#DC2626',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  opacity: busyAction === 'takeover' ? 0.6 : 1,
                  cursor: 'pointer',
                }}
              >
                {busyAction === 'takeover' ? 'Switching…' : 'Switch Seat to This Phone'}
              </button>
            </div>
          )}

          {feedback && (() => {
            const kind = feedback.kind ?? (feedback.ok ? 'success' : 'error');
            const bgCss =
              kind === 'success'
                ? 'rgba(16, 185, 129, 0.14)'
                : kind === 'info'
                  ? 'rgba(245, 158, 11, 0.14)'
                  : 'rgba(239, 68, 68, 0.14)';
            const colorCss =
              kind === 'success'
                ? isLightTheme
                  ? '#065F46'
                  : '#6EE7B7'
                : kind === 'info'
                  ? isLightTheme
                    ? '#92400E'
                    : '#FCD34D'
                  : isLightTheme
                    ? '#991B1B'
                    : '#FCA5A5';
            return (
              <div
                role="status"
                aria-live="polite"
                data-testid="mobile-license-feedback-banner"
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 600,
                  background: bgCss,
                  color: colorCss,
                }}
              >
                {feedback.text}
              </div>
            );
          })()}

          {!cloudConnected && !snapshot.offlineGraceActive && (
            <div
              data-testid="mobile-license-cloud-notice"
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                border: '1px solid rgba(59, 130, 246, 0.35)',
                background: isLightTheme ? 'rgba(59, 130, 246, 0.08)' : 'rgba(59, 130, 246, 0.12)',
                fontSize: 11.5,
                color: muted,
              }}
            >
              Sign in to <strong>Cloud Sync</strong> to upgrade your plan, redeem keys, and sync entitlements across devices.
            </div>
          )}

          {/* Email-Bound & Free Real-Time Data Banner */}
          <div
            data-testid="mobile-license-byo-free-banner"
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              border: '1px solid rgba(16, 185, 129, 0.4)',
              background: isLightTheme ? 'rgba(16, 185, 129, 0.08)' : 'rgba(16, 185, 129, 0.12)',
              fontSize: 11.5,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ fontWeight: 800, color: isLightTheme ? '#047857' : '#34D399' }}>
              Real-Time Data → Connect Broker → FREE on all plans
            </div>
            <div style={{ fontSize: 11, color: muted }}>
              {cloudEmail
                ? `Email-bound account: ${cloudEmail} · Syncs across Desktop, Web & Mobile`
                : 'Sign in with your email to sync your Free / Lite / Pro plan across Desktop, Web & Mobile.'}
            </div>
          </div>

          {/* Plan Summary */}
          <div style={{ padding: 14, borderRadius: 12, background: cardBg, border: `1px solid ${border}` }}>
            <div style={{ fontSize: 11, color: muted, textTransform: 'uppercase', fontWeight: 700 }}>
              Active Plan
            </div>
            <div style={{ fontSize: 17, fontWeight: 800, color: activeTierMeta.accentColor, marginTop: 2 }}>
              {activeTierMeta.label}
            </div>
            <div style={{ fontSize: 12, color: muted, marginTop: 4 }}>
              {snapshot.effectiveTier === 'LIFETIME'
                ? 'Perpetual entitlement · Never expires'
                : snapshot.expiresAtMs
                  ? `${snapshot.daysRemaining ?? 0} days remaining`
                  : 'Free Forever'}
              {' · '}
              {snapshot.activeDevicesCount}/{snapshot.maxDevices} devices · {snapshot.limits.maxMultiChartPanes} charts/tab · {snapshot.limits.maxActiveIndicators} ind
            </div>
          </div>

          {/* Redeem Key Form */}
          <form
            onSubmit={(e) => void handleRedeem(e)}
            style={{
              padding: 14,
              borderRadius: 12,
              background: cardBg,
              border: `1px solid ${border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700 }}>
              <KeyRound size={14} color="#2962FF" />
              <span>Redeem License Key</span>
            </div>
            <input
              type="text"
              aria-label="License activation key"
              data-testid="mobile-license-key-input"
              value={keyInput}
              onChange={(e) => setKeyInput(formatLicenseKeyDraft(e.target.value))}
              placeholder="TIBG-LITE / TIBG-PRO-XXXX-XXXX-XXXX"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="characters"
              style={{
                height: 40,
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: bg,
                color: text,
                padding: '0 10px',
                fontSize: 13,
                fontFamily: 'monospace',
              }}
            />
            <button
              type="submit"
              data-testid="mobile-license-redeem-btn"
              disabled={busyAction === 'redeem' || !keyInput.trim()}
              style={{
                height: 40,
                borderRadius: 8,
                border: 'none',
                background: '#2962FF',
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 700,
                opacity: busyAction === 'redeem' || !keyInput.trim() ? 0.55 : 1,
                cursor: busyAction === 'redeem' || !keyInput.trim() ? 'not-allowed' : 'pointer',
              }}
            >
              {busyAction === 'redeem' ? 'Activating…' : 'Activate License Key'}
            </button>
          </form>

          {/* Bound Devices */}
          <div style={{ padding: 14, borderRadius: 12, background: cardBg, border: `1px solid ${border}`, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700 }}>
              Active Devices ({snapshot.activeDevicesCount}/{snapshot.maxDevices})
            </div>
            {snapshot.devices.length === 0 ? (
              <div style={{ fontSize: 12, color: muted }}>No devices synced yet.</div>
            ) : (
              snapshot.devices.map((dev) => {
                const DevIcon =
                  dev.platform === 'android' || dev.platform === 'ios'
                    ? Smartphone
                    : dev.platform === 'web'
                      ? Globe
                      : Laptop;
                const revokingThis = busyAction === `revoke:${dev.deviceId}`;
                return (
                  <div
                    key={dev.deviceId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: `1px solid ${border}`,
                      background: bg,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <DevIcon size={15} color={dev.isCurrentDevice ? '#3B82F6' : muted} />
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>
                          {dev.deviceLabel} {dev.isCurrentDevice ? '(This)' : ''}
                        </div>
                        <div style={{ fontSize: 10.5, color: muted }}>{dev.platform.toUpperCase()}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={revokingThis}
                      onClick={async () => {
                        setBusyAction(`revoke:${dev.deviceId}`);
                        setFeedback(null);
                        try {
                          const res = await sharedLicenseManager.revokeDeviceSeat(dev.deviceId);
                          if (mountedRef.current) {
                            setFeedback({ ok: res.ok, kind: res.ok ? 'success' : 'error', text: res.message });
                          }
                        } finally {
                          if (mountedRef.current) setBusyAction(null);
                        }
                      }}
                      style={{
                        padding: '5px 8px',
                        borderRadius: 6,
                        border: '1px solid rgba(239, 68, 68, 0.4)',
                        background: 'rgba(239, 68, 68, 0.1)',
                        color: isLightTheme ? '#B91C1C' : '#FCA5A5',
                        fontSize: 11,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        opacity: revokingThis ? 0.55 : 1,
                        cursor: 'pointer',
                      }}
                    >
                      <Trash2 size={12} />
                      <span>{revokingThis ? 'Removing…' : 'Remove'}</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Tier Perks & Direct Upgrade Checkout */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <div role="group" aria-label="Billing cycle" style={{ display: 'inline-flex', gap: 4 }}>
                <button
                  type="button"
                  aria-pressed={billingCycle === 'monthly'}
                  disabled={anyCheckoutBusy}
                  data-testid="mobile-billing-cycle-monthly"
                  onClick={() => setBillingCycle('monthly')}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 6,
                    border: `1px solid ${border}`,
                    background: billingCycle === 'monthly' ? '#2962FF' : cardBg,
                    color: billingCycle === 'monthly' ? '#FFFFFF' : muted,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  aria-pressed={billingCycle === 'yearly'}
                  disabled={anyCheckoutBusy}
                  data-testid="mobile-billing-cycle-yearly"
                  onClick={() => setBillingCycle('yearly')}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 6,
                    border: `1px solid ${border}`,
                    background: billingCycle === 'yearly' ? '#2962FF' : cardBg,
                    color: billingCycle === 'yearly' ? '#FFFFFF' : muted,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Yearly · Save up to 13%
                </button>
              </div>
              <div role="group" aria-label="Payment gateway" style={{ display: 'inline-flex', gap: 4 }}>
                <button
                  type="button"
                  aria-pressed={billingProvider === 'razorpay'}
                  disabled={anyCheckoutBusy}
                  data-testid="mobile-billing-provider-razorpay"
                  onClick={() => setBillingProvider('razorpay')}
                  style={{
                    padding: '5px 9px',
                    borderRadius: 6,
                    border: `1px solid ${border}`,
                    background: billingProvider === 'razorpay' ? '#047857' : cardBg,
                    color: billingProvider === 'razorpay' ? '#FFFFFF' : muted,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  ₹ UPI/Card{catalogStatus === 'loaded' && !rzpReady ? ' · Pending' : ''}
                </button>
                <button
                  type="button"
                  aria-pressed={billingProvider === 'stripe'}
                  disabled={anyCheckoutBusy}
                  data-testid="mobile-billing-provider-stripe"
                  onClick={() => setBillingProvider('stripe')}
                  style={{
                    padding: '5px 9px',
                    borderRadius: 6,
                    border: `1px solid ${border}`,
                    background: billingProvider === 'stripe' ? '#635BFF' : cardBg,
                    color: billingProvider === 'stripe' ? '#FFFFFF' : muted,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  $ Stripe{catalogStatus === 'loaded' && !stripeReady ? ' · Pending' : ''}
                </button>
              </div>
            </div>

            {catalogStatus === 'loaded' && !selectedReady && (
              <div
                data-testid="mobile-billing-gateway-unavailable"
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid rgba(245, 158, 11, 0.45)',
                  background: isLightTheme ? 'rgba(245, 158, 11, 0.1)' : 'rgba(245, 158, 11, 0.14)',
                  color: isLightTheme ? '#92400E' : '#FCD34D',
                  fontSize: 11.5,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span>
                  {billingProvider === 'razorpay' ? 'Razorpay (INR)' : 'Stripe (USD)'} checkout is not enabled yet.
                  {altReady ? '' : ' Redeem a license key above to unlock immediately.'}
                </span>
                {altReady && (
                  <button
                    type="button"
                    onClick={() => setBillingProvider(altProvider)}
                    style={{
                      alignSelf: 'flex-start',
                      padding: '5px 10px',
                      borderRadius: 6,
                      border: 'none',
                      background: altProvider === 'razorpay' ? '#047857' : '#635BFF',
                      color: '#FFFFFF',
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Switch to {altProvider === 'razorpay' ? 'Razorpay (₹)' : 'Stripe ($)'}
                  </button>
                )}
              </div>
            )}

            {pendingOrder && (
              <div
                data-testid="mobile-billing-pending-banner"
                style={{
                  padding: 10,
                  borderRadius: 10,
                  border: popupBlocked
                    ? '1px solid rgba(245, 158, 11, 0.55)'
                    : '1px solid rgba(16, 185, 129, 0.45)',
                  background: popupBlocked ? 'rgba(245, 158, 11, 0.12)' : 'rgba(16, 185, 129, 0.12)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 700 }}>
                  {popupBlocked
                    ? 'Browser blocked checkout — tap Open Checkout below'
                    : autoCheckPaused
                      ? 'Auto-check paused — tap Verify Payment Now'
                      : `Awaiting ${pendingOrder.provider === 'razorpay' ? 'Razorpay' : 'Stripe'} payment (${pendingOrder.invoiceNumber})`}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <a
                    href={pendingOrder.checkoutUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="mobile-billing-reopen-btn"
                    onClick={(e) => {
                      const hasCap = Boolean(
                        (window as unknown as { Capacitor?: { Plugins?: { InsiderviewNative?: { openExternalBrowser?: unknown } } } })
                          ?.Capacitor?.Plugins?.InsiderviewNative?.openExternalBrowser,
                      );
                      if (hasCap) {
                        e.preventDefault();
                        void openHostedCheckoutUrl(pendingOrder.checkoutUrl);
                      }
                    }}
                    style={{
                      flex: 1,
                      height: 36,
                      borderRadius: 8,
                      border: `1px solid ${border}`,
                      background: bg,
                      color: text,
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 5,
                      textDecoration: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    <ExternalLink size={12} />
                    <span>{popupBlocked ? 'Open Checkout' : 'Re-open'}</span>
                  </a>
                  <button
                    type="button"
                    data-testid="mobile-billing-verify-btn"
                    disabled={busyAction === `sync:${pendingOrder.orderId}`}
                    onClick={() => void handleManualSync(pendingOrder.orderId)}
                    style={{
                      flex: 1,
                      height: 36,
                      borderRadius: 8,
                      border: 'none',
                      background: '#047857',
                      color: '#FFFFFF',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      opacity: busyAction === `sync:${pendingOrder.orderId}` ? 0.6 : 1,
                    }}
                  >
                    {busyAction === `sync:${pendingOrder.orderId}` ? 'Checking…' : 'Verify Payment'}
                  </button>
                </div>
              </div>
            )}

            {LICENSE_TIER_CATALOG.map((t) => {
              const isCurrent = snapshot.effectiveTier === t.tier;
              const isPaidTier = t.tier !== 'FREE';
              const skuCode = isPaidTier
                ? resolvePlanCodeForTier(t.tier as Exclude<LicenseTier, 'FREE'>, billingCycle)
                : null;
              const sku = skuCode
                ? billingCatalog.plans.find((p) => p.code === skuCode) ?? null
                : null;
              const currency: 'INR' | 'USD' = billingProvider === 'razorpay' ? 'INR' : 'USD';
              const priceParts = sku
                ? formatMonthlyEquivalentPrice(sku, currency)
                : { primary: currency === 'INR' ? '₹0' : '$0', billedNote: 'Free forever' };
              const isHigherActive =
                snapshot.status === 'ACTIVE' &&
                LICENSE_TIER_RANK[snapshot.effectiveTier] > LICENSE_TIER_RANK[t.tier];
              const isLifetimeOwned = snapshot.effectiveTier === 'LIFETIME';
              const isSuspended = snapshot.status === 'SUSPENDED';
              const gatewayUnavailable = catalogStatus === 'loaded' && !selectedReady;
              const upgradeDisabled =
                anyCheckoutBusy || isHigherActive || isLifetimeOwned || isSuspended || gatewayUnavailable;
              return (
                <div
                  key={t.tier}
                  data-testid={`mobile-license-card-${t.tier}`}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: cardBg,
                    border: isCurrent
                      ? `2px solid ${t.accentColor}`
                      : t.popular
                        ? `1.5px solid ${t.accentColor}88`
                        : `1px solid ${border}`,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 14, fontWeight: 800, color: t.accentColor }}>{t.label}</span>
                      {t.popular && !isCurrent && (
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 999,
                            background: 'rgba(168, 85, 247, 0.2)',
                            color: isLightTheme ? '#7E22CE' : '#D8B4FE',
                          }}
                        >
                          POPULAR
                        </span>
                      )}
                      {sku?.badge && !isCurrent && (
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            padding: '2px 6px',
                            borderRadius: 999,
                            background: isLightTheme ? 'rgba(37, 99, 235, 0.12)' : 'rgba(59, 130, 246, 0.2)',
                            color: isLightTheme ? '#1D4ED8' : '#93C5FD',
                          }}
                        >
                          {sku.badge}
                        </span>
                      )}
                    </span>
                    <div style={{ textAlign: 'right' }}>
                      <div data-testid={`mobile-license-price-${t.tier}`} style={{ fontSize: 15, fontWeight: 800 }}>
                        {priceParts.primary}
                        {isPaidTier ? '/mo' : ''}
                      </div>
                      {priceParts.billedNote && (
                        <div style={{ fontSize: 9.5, color: muted }}>{priceParts.billedNote}</div>
                      )}
                    </div>
                  </div>
                  <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {t.highlights.map((hl) => (
                      <div key={hl} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 11.5 }}>
                        <Check size={12} color={t.accentColor} style={{ marginTop: 2, flexShrink: 0 }} />
                        <span>{hl}</span>
                      </div>
                    ))}
                  </div>
                  {isPaidTier && (
                    <button
                      type="button"
                      data-testid={`mobile-license-upgrade-${t.tier}`}
                      disabled={upgradeDisabled}
                      onClick={() =>
                        void handleStartCheckout(
                          t.tier as Exclude<LicenseTier, 'FREE'>,
                          sku?.name || t.label,
                        )
                      }
                      style={{
                        marginTop: 8,
                        width: '100%',
                        height: 36,
                        borderRadius: 8,
                        border: 'none',
                        background: upgradeDisabled
                          ? border
                          : billingProvider === 'razorpay'
                            ? '#047857'
                            : '#635BFF',
                        color: upgradeDisabled ? muted : '#FFFFFF',
                        fontSize: 12,
                        fontWeight: 700,
                        opacity: upgradeDisabled ? 0.65 : 1,
                        cursor: upgradeDisabled ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {busyAction === `checkout:${t.tier}`
                        ? 'Opening Checkout…'
                        : isSuspended
                          ? 'Account Suspended'
                          : isLifetimeOwned
                            ? 'Lifetime Active'
                            : isHigherActive
                              ? 'Included in Plan'
                              : gatewayUnavailable
                                ? 'Gateway Unavailable'
                                : isCurrent
                                  ? `Renew ${t.label} · ${billingProvider === 'razorpay' ? 'Razorpay' : 'Stripe'}`
                                  : `Get ${t.label} · ${billingProvider === 'razorpay' ? 'Razorpay (UPI/Card)' : 'Stripe'}`}
                    </button>
                  )}
                </div>
              );
            })}

            {/* Expandable Compare All Features Table (Free vs Lite vs Pro) */}
            <PricingComparisonTable
              activeTier={snapshot.effectiveTier}
              isLight={isLightTheme}
              compact
              defaultExpanded={false}
              currency={billingProvider === 'razorpay' ? 'INR' : 'USD'}
              billingCycle={billingCycle}
              plans={billingCatalog.plans}
            />

            {billingOrders.length > 0 && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: cardBg,
                  border: `1px solid ${border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <button
                  type="button"
                  aria-expanded={showOrders}
                  data-testid="mobile-billing-orders-toggle"
                  onClick={() => setShowOrders((v) => !v)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: 'transparent',
                    border: 'none',
                    color: text,
                    fontSize: 12,
                    fontWeight: 700,
                    padding: 0,
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Receipt size={13} color="#3B82F6" />
                    <span>Orders &amp; Invoices ({billingOrders.length})</span>
                  </span>
                  <span style={{ fontSize: 11, color: muted }}>{showOrders ? 'Hide' : 'View'}</span>
                </button>
                {showOrders &&
                  billingOrders.map((ord) => (
                    <div
                      key={ord.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '7px 9px',
                        borderRadius: 7,
                        background: bg,
                        border: `1px solid ${border}`,
                        fontSize: 11,
                      }}
                    >
                      <div>
                        <strong>{ord.invoiceNumber}</strong> · {ord.tier} ·{' '}
                        {formatBillingPrice(ord.amountMinor, ord.currency)}
                        <div style={{ fontSize: 10, color: muted }}>{formatDateShort(ord.createdAtMs)}</div>
                      </div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            color:
                              ord.status === 'PAID'
                                ? isLightTheme
                                  ? '#047857'
                                  : '#34D399'
                                : ord.status === 'PENDING'
                                  ? isLightTheme
                                    ? '#B45309'
                                    : '#FBBF24'
                                  : isLightTheme
                                    ? '#B91C1C'
                                    : '#FCA5A5',
                          }}
                        >
                          {ord.status}
                        </span>
                        {ord.status === 'PENDING' && ord.checkoutUrl && (
                          <button
                            type="button"
                            onClick={() => void openHostedCheckoutUrl(ord.checkoutUrl!)}
                            style={{
                              padding: '3px 7px',
                              borderRadius: 5,
                              border: 'none',
                              background: '#2962FF',
                              color: '#FFFFFF',
                              fontSize: 10,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            Pay
                          </button>
                        )}
                        {ord.status === 'PENDING' && (
                          <button
                            type="button"
                            disabled={busyAction === `sync:${ord.id}`}
                            onClick={() => void handleManualSync(ord.id)}
                            style={{
                              padding: '3px 7px',
                              borderRadius: 5,
                              border: `1px solid ${border}`,
                              background: 'transparent',
                              color: text,
                              fontSize: 10,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            Verify
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            )}

            {/* Commercial Legal & 7-Day Refund Links */}
            {onOpenLegal && (
              <div
                data-testid="mobile-license-legal-footer"
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: cardBg,
                  border: `1px solid ${border}`,
                  fontSize: 11,
                  color: muted,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span>
                  Analytical software only (not SEBI investment advice). Protected by our 7-day refund policy.
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  {(
                    [
                      ['terms', 'Terms'],
                      ['privacy', 'Privacy'],
                      ['refund', 'Refund Policy'],
                      ['disclaimer', 'Risk Disclaimer'],
                    ] as const
                  ).map(([tab, label]) => (
                    <button
                      key={tab}
                      type="button"
                      data-testid={`mobile-license-legal-${tab}`}
                      onClick={() => onOpenLegal(tab)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        color: '#3B82F6',
                        fontSize: 11.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                        textDecoration: 'underline',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
