import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Crown,
  FlaskConical,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  RefreshCw,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import {
  sharedLicenseManager,
  useLicenseSnapshot,
} from '../services/licenseManager';
import {
  LICENSE_FEATURE_CATALOG,
  LICENSE_TIER_CATALOG,
  LICENSE_TIER_RANK,
  formatLicenseKeyDraft,
  isValidLicenseKeyClientFormat,
  type LicenseFeatureId,
  type LicenseTier,
} from '../services/licensePolicy';
import {
  DEFAULT_CLIENT_BILLING_PLANS,
  createBillingCheckoutSession,
  detectDefaultBillingProvider,
  fetchBillingCatalog,
  formatBillingPrice,
  openHostedCheckoutUrl,
  resolvePlanCodeForTier,
  syncBillingOrderPayment,
  type BillingCatalogResponse,
  type BillingProviderId,
} from '../services/billingClient';

export interface MobileLicenseModalProps {
  open: boolean;
  onClose: () => void;
  isLightTheme: boolean;
  featureHint?: LicenseFeatureId | null;
  onEnterSimulationMode?: () => void;
}

export const MobileLicenseModal: React.FC<MobileLicenseModalProps> = ({
  open,
  onClose,
  isLightTheme,
  featureHint = null,
  onEnterSimulationMode,
}) => {
  const snapshot = useLicenseSnapshot();
  const [keyInput, setKeyInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [billingProvider, setBillingProvider] = useState<BillingProviderId>(() =>
    detectDefaultBillingProvider(),
  );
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
  const [pendingOrder, setPendingOrder] = useState<{
    orderId: string;
    invoiceNumber: string;
    provider: BillingProviderId;
    checkoutUrl: string;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setFeedback(null);
    void sharedLicenseManager.refreshAndBindDevice();
    void fetchBillingCatalog().then((cat) => {
      if (cancelled) return;
      setBillingCatalog(cat);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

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

  if (!open) return null;

  const activeTierMeta =
    LICENSE_TIER_CATALOG.find((t) => t.tier === snapshot.effectiveTier) ??
    LICENSE_TIER_CATALOG[0];
  const hintedFeatureMeta = featureHint ? LICENSE_FEATURE_CATALOG[featureHint] : null;

  const bg = isLightTheme ? '#FFFFFF' : '#111622';
  const cardBg = isLightTheme ? '#F8FAFC' : '#181F2E';
  const border = isLightTheme ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.1)';
  const text = isLightTheme ? '#0F172A' : '#F8FAFC';
  const muted = isLightTheme ? '#475569' : '#94A3B8';

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = keyInput.trim().toUpperCase();
    if (!isValidLicenseKeyClientFormat(cleaned)) {
      setFeedback({ ok: false, text: 'Enter valid key format: INSV-PRO-XXXX-XXXX-XXXX' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await sharedLicenseManager.redeemLicenseKey(cleaned);
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) setKeyInput('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="mobile-license-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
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
        aria-label="Insiderview License & Plan"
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              aria-label="Refresh license status"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await sharedLicenseManager.refreshAndBindDevice();
                } finally {
                  setBusy(false);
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
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div style={{ overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {hintedFeatureMeta && !snapshot.features[hintedFeatureMeta.id] && (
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
                    {hintedFeatureMeta.title} requires {hintedFeatureMeta.requiredTier}
                  </div>
                  <div style={{ fontSize: 11.5, color: muted, marginTop: 2 }}>
                    {hintedFeatureMeta.description}
                  </div>
                </div>
              </div>
              {onEnterSimulationMode && (
                <button
                  type="button"
                  data-testid="mobile-license-sim-preview-btn"
                  onClick={onEnterSimulationMode}
                  style={{
                    height: 36,
                    borderRadius: 8,
                    border: '1px solid rgba(245, 158, 11, 0.5)',
                    background: 'rgba(245, 158, 11, 0.14)',
                    color: isLightTheme ? '#92400E' : '#FCD34D',
                    fontSize: 12,
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                  }}
                >
                  <FlaskConical size={13} />
                  <span>Preview Free in Simulation Mode</span>
                </button>
              )}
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: '#EF4444' }}>
                <AlertTriangle size={15} />
                <span>Seat Limit Reached ({snapshot.activeDevicesCount}/{snapshot.maxDevices})</span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setFeedback(null);
                  try {
                    const next = await sharedLicenseManager.refreshAndBindDevice({ takeOverOldest: true });
                    setFeedback(
                      !next.seatLimitExceeded && next.currentDeviceBound
                        ? { ok: true, text: 'Seat transferred to this phone.' }
                        : { ok: false, text: 'Could not transfer seat. Remove an older device below.' },
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
                style={{
                  height: 36,
                  borderRadius: 8,
                  border: 'none',
                  background: '#EF4444',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  opacity: busy ? 0.6 : 1,
                }}
              >
                {busy ? 'Switching…' : 'Switch Seat to This Phone'}
              </button>
            </div>
          )}

          {feedback && (
            <div
              role="status"
              aria-live="polite"
              data-testid="mobile-license-feedback-banner"
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 600,
                background: feedback.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                color: feedback.ok ? '#10B981' : '#EF4444',
              }}
            >
              {feedback.text}
            </div>
          )}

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
                ? 'Perpetual Institutional entitlement · Never expires'
                : snapshot.expiresAtMs
                  ? `${snapshot.daysRemaining ?? 0} days remaining`
                  : 'Starter Free Forever'}
              {' · '}
              {snapshot.activeDevicesCount}/{snapshot.maxDevices} active seats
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
              data-testid="mobile-license-key-input"
              value={keyInput}
              onChange={(e) => setKeyInput(formatLicenseKeyDraft(e.target.value))}
              placeholder="INSV-PRO-XXXX-XXXX-XXXX"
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
              disabled={busy || !keyInput.trim()}
              style={{
                height: 40,
                borderRadius: 8,
                border: 'none',
                background: '#2962FF',
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 700,
                opacity: busy || !keyInput.trim() ? 0.55 : 1,
              }}
            >
              {busy ? 'Activating…' : 'Activate License Key'}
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
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setFeedback(null);
                        try {
                          const res = await sharedLicenseManager.revokeDeviceSeat(dev.deviceId);
                          setFeedback({ ok: res.ok, text: res.message });
                        } finally {
                          setBusy(false);
                        }
                      }}
                      style={{
                        padding: '5px 8px',
                        borderRadius: 6,
                        border: '1px solid rgba(239, 68, 68, 0.4)',
                        background: 'rgba(239, 68, 68, 0.1)',
                        color: '#EF4444',
                        fontSize: 11,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        opacity: busy ? 0.55 : 1,
                      }}
                    >
                      <Trash2 size={12} />
                      <span>Remove</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Tier Perks & Direct Upgrade Checkout */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <div style={{ display: 'inline-flex', gap: 4 }}>
                <button
                  type="button"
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
                  }}
                >
                  Monthly
                </button>
                <button
                  type="button"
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
                  }}
                >
                  Yearly -22%
                </button>
              </div>
              <div style={{ display: 'inline-flex', gap: 4 }}>
                <button
                  type="button"
                  data-testid="mobile-billing-provider-razorpay"
                  onClick={() => setBillingProvider('razorpay')}
                  style={{
                    padding: '5px 9px',
                    borderRadius: 6,
                    border: `1px solid ${border}`,
                    background: billingProvider === 'razorpay' ? '#059669' : cardBg,
                    color: billingProvider === 'razorpay' ? '#FFFFFF' : muted,
                    fontSize: 11,
                    fontWeight: 700,
                  }}
                >
                  ₹ UPI/Card
                </button>
                <button
                  type="button"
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
                  }}
                >
                  $ Stripe
                </button>
              </div>
            </div>

            {pendingOrder && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 10,
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  background: 'rgba(16, 185, 129, 0.12)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 700 }}>
                  Awaiting {pendingOrder.provider === 'razorpay' ? 'Razorpay' : 'Stripe'} payment ({pendingOrder.invoiceNumber})
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const res = await syncBillingOrderPayment(pendingOrder.orderId);
                      setFeedback({ ok: Boolean(res.paid || res.ok), text: res.message });
                      if (res.paid || res.order?.status === 'CANCELED') {
                        setPendingOrder(null);
                      }
                    } finally {
                      setBusy(false);
                    }
                  }}
                  style={{
                    height: 36,
                    borderRadius: 8,
                    border: 'none',
                    background: '#10B981',
                    color: '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  Verify Payment Now
                </button>
              </div>
            )}

            {LICENSE_TIER_CATALOG.map((t) => {
              const isPaidTier = t.tier !== 'FREE';
              const skuCode = isPaidTier
                ? resolvePlanCodeForTier(t.tier as Exclude<LicenseTier, 'FREE'>, billingCycle)
                : null;
              const sku = skuCode
                ? billingCatalog.plans.find((p) => p.code === skuCode) ?? null
                : null;
              const currency: 'INR' | 'USD' = billingProvider === 'razorpay' ? 'INR' : 'USD';
              const priceLabel = sku
                ? formatBillingPrice(
                    currency === 'INR' ? sku.amountInrPaise : sku.amountUsdCents,
                    currency,
                  )
                : 'Free';
              const isHigherActive =
                snapshot.status === 'ACTIVE' &&
                LICENSE_TIER_RANK[snapshot.effectiveTier] > LICENSE_TIER_RANK[t.tier];
              const isLifetimeOwned = snapshot.effectiveTier === 'LIFETIME';
              const upgradeDisabled = busy || isHigherActive || isLifetimeOwned;
              return (
                <div
                  key={t.tier}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: cardBg,
                    border:
                      snapshot.effectiveTier === t.tier
                        ? `1.5px solid ${t.accentColor}`
                        : `1px solid ${border}`,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: t.accentColor }}>{t.label}</span>
                    <span style={{ fontSize: 13, fontWeight: 800 }}>
                      {priceLabel}
                      {t.tier === 'LIFETIME' ? '' : isPaidTier ? (billingCycle === 'yearly' ? '/yr' : '/mo') : ''}
                    </span>
                  </div>
                  <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {t.highlights.map((hl) => (
                      <div key={hl} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                        <Check size={12} color={t.accentColor} />
                        <span>{hl}</span>
                      </div>
                    ))}
                  </div>
                  {isPaidTier && (
                    <button
                      type="button"
                      data-testid={`mobile-license-upgrade-${t.tier}`}
                      disabled={upgradeDisabled}
                      onClick={async () => {
                        setBusy(true);
                        setFeedback(null);
                        try {
                          const planCode = resolvePlanCodeForTier(
                            t.tier as Exclude<LicenseTier, 'FREE'>,
                            billingCycle,
                          );
                          const res = await createBillingCheckoutSession({
                            provider: billingProvider,
                            planCode,
                          });
                          if (!res.ok || !res.checkoutUrl || !res.orderId) {
                            setFeedback({ ok: false, text: res.error || 'Could not start checkout.' });
                            return;
                          }
                          setPendingOrder({
                            orderId: res.orderId,
                            invoiceNumber: res.invoiceNumber || res.orderId,
                            provider: billingProvider,
                            checkoutUrl: res.checkoutUrl,
                          });
                          await openHostedCheckoutUrl(res.checkoutUrl);
                          setFeedback({
                            ok: true,
                            text: 'Checkout opened in browser. Complete payment and tap Verify Payment Now.',
                          });
                        } finally {
                          setBusy(false);
                        }
                      }}
                      style={{
                        marginTop: 8,
                        width: '100%',
                        height: 36,
                        borderRadius: 8,
                        border: 'none',
                        background: upgradeDisabled
                          ? border
                          : billingProvider === 'razorpay'
                            ? '#059669'
                            : '#635BFF',
                        color: upgradeDisabled ? muted : '#FFFFFF',
                        fontSize: 12,
                        fontWeight: 700,
                        opacity: upgradeDisabled ? 0.6 : 1,
                      }}
                    >
                      {isLifetimeOwned
                        ? 'Lifetime Active'
                        : isHigherActive
                          ? 'Included in Plan'
                          : `Upgrade via ${billingProvider === 'razorpay' ? 'Razorpay (UPI/Card)' : 'Stripe'}`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
