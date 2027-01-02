import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getThemeSurfaces } from '../../utils/themeSurfaces';
import {
  AlertTriangle,
  Check,
  Copy,
  CreditCard,
  Crown,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import { sharedCloudSyncClient } from '../../services/cloudSyncClient';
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
} from '../../services/billingClient';
import {
  sharedLicenseManager,
  useLicenseSnapshot,
  type AdminLicenseKeyRecord,
  type GeneratedLicenseKeyRecord,
} from '../../services/licenseManager';
import {
  LICENSE_TIER_CATALOG,
  LICENSE_TIER_RANK,
  formatLicenseKeyDraft,
  getLicenseHintBannerMeta,
  getLicenseTierMeta,
  isValidLicenseKeyClientFormat,
  type LicenseTier,
} from '../../services/licensePolicy';
import { PricingComparisonTable } from './PricingComparisonTable';
import { useAppStore } from '../../store/useAppStore';

type LicenseTabId = 'plan' | 'devices' | 'admin';

function formatRelativeSeen(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return 'Unknown';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function formatDateShort(tsMs: number | null): string {
  if (!tsMs || !Number.isFinite(tsMs) || tsMs <= 0) return 'Never';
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

export const LicenseManagerModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isLicenseModalOpen);
  const featureHint = useAppStore((s) => s.licenseModalFeatureHint);
  const closeLicenseModal = useAppStore((s) => s.closeLicenseModal);
  const appTheme = useAppStore((s) => s.appTheme);
  const currentUser = useAppStore((s) => s.currentUser);
  const isLight = appTheme === 'light';

  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

  const snapshot = useLicenseSnapshot();
  const hasCloudSession = (cs = sharedCloudSyncClient.getState()): boolean =>
    Boolean(cs.user && (cs.token || cs.refreshToken));
  const [cloudConnected, setCloudConnected] = useState<boolean>(() => hasCloudSession());
  const [activeTab, setActiveTab] = useState<LicenseTabId>('plan');
  const [showFullPlanManager, setShowFullPlanManager] = useState<boolean>(() => !featureHint);
  const [keyInput, setKeyInput] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    kind?: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  // Automated Payment Checkout state (Razorpay INR + Stripe USD)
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
  const [pendingCheckout, setPendingCheckout] = useState<PendingCheckoutRecord | null>(() =>
    loadPendingCheckout(),
  );
  const [autoCheckPaused, setAutoCheckPaused] = useState(false);
  const [popupBlockedCheckout, setPopupBlockedCheckout] = useState(false);
  const [billingOrders, setBillingOrders] = useState<BillingOrderRecord[]>([]);
  const [showOrderHistory, setShowOrderHistory] = useState(false);
  const checkoutInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Admin Key Studio state
  const [genTier, setGenTier] = useState<Exclude<LicenseTier, 'FREE'>>('PRO');
  const [genDurationDays, setGenDurationDays] = useState<number>(30);
  const [genCount, setGenCount] = useState<number>(5);
  const [genBatchLabel, setGenBatchLabel] = useState<string>('');
  const [generatedKeys, setGeneratedKeys] = useState<GeneratedLicenseKeyRecord[]>([]);
  const [copiedAll, setCopiedAll] = useState(false);

  const [grantEmail, setGrantEmail] = useState('');
  const [grantTier, setGrantTier] = useState<LicenseTier>('PRO');
  const [grantDays, setGrantDays] = useState<number>(30);
  const [grantNotes, setGrantNotes] = useState('');

  const [adminKeys, setAdminKeys] = useState<AdminLicenseKeyRecord[]>([]);
  const [adminStatusFilter, setAdminStatusFilter] = useState<string>('ALL');
  const [revokeAlsoDowngrade, setRevokeAlsoDowngrade] = useState<boolean>(true);
  const [revokeReasonInput, setRevokeReasonInput] = useState<string>('');
  const [adminSummary, setAdminSummary] = useState({
    total: 0,
    unused: 0,
    redeemed: 0,
    revoked: 0,
  });

  useEffect(() => {
    setCloudConnected(hasCloudSession());
    return sharedCloudSyncClient.subscribe((cs) => {
      const nextConnected = hasCloudSession(cs);
      setCloudConnected(nextConnected);
      if (!nextConnected) {
        clearPendingCheckout();
        setPendingCheckout(null);
        setBillingOrders([]);
      }
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setFeedback(null);
    setPopupBlockedCheckout(false);
    setAutoCheckPaused(false);
    setShowFullPlanManager(!featureHint);
    // Restore any active pending checkout that survived modal close/reopen
    const persisted = loadPendingCheckout();
    if (persisted) {
      setPendingCheckout(persisted);
    }
    if (sharedLicenseManager.getSnapshot().seatLimitExceeded && !featureHint) {
      setActiveTab('devices');
    } else {
      setActiveTab('plan');
    }
    void sharedLicenseManager.refreshAndBindDevice().then((next) => {
      if (!cancelled && next.seatLimitExceeded && !featureHint) {
        setActiveTab('devices');
      }
    });
    setCatalogStatus('loading');
    void fetchBillingCatalog().then((cat) => {
      if (cancelled) return;
      setBillingCatalog(cat);
      setCatalogStatus(cat.fromFallback ? 'fallback' : 'loaded');
      // Auto-select whichever gateway is configured if the default one isn't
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
  }, [isOpen, featureHint]);

  // Reactively fetch orders whenever modal is open & Cloud Sync session becomes active
  useEffect(() => {
    if (!isOpen || !cloudConnected) return;
    let cancelled = false;
    void fetchBillingOrders().then((res) => {
      if (cancelled || !res.ok) return;
      setBillingOrders(res.orders);
      setPendingCheckout((prev) => {
        if (prev) return prev;
        const recent = pickRecentPendingOrderFromHistory(res.orders);
        if (recent) {
          savePendingCheckout(recent);
        }
        return recent;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, cloudConnected]);

  // Progressive-backoff polling + instant focus/visibilitychange sync while awaiting payment
  useEffect(() => {
    if (!isOpen || !pendingCheckout) return;
    let cancelled = false;
    setAutoCheckPaused(false);
    const monitor = startPendingCheckoutMonitor({
      orderId: pendingCheckout.orderId,
      onResult: (res) => {
        if (cancelled) return;
        if (res.paid) {
          setPendingCheckout(null);
          setPopupBlockedCheckout(false);
          setFeedback({ ok: true, kind: 'success', text: res.message });
          void fetchBillingOrders().then((ordRes) => {
            if (!cancelled && ordRes.ok) setBillingOrders(ordRes.orders);
          });
        } else if (res.terminal) {
          setPendingCheckout(null);
          setPopupBlockedCheckout(false);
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
    return () => {
      cancelled = true;
      monitor.stop();
    };
  }, [isOpen, pendingCheckout?.orderId]);

  const loadAdminKeys = useCallback(
    async (statusFilter = adminStatusFilter) => {
      if (!snapshot.isAdmin) return;
      setBusyAction('admin_list');
      try {
        const res = await sharedLicenseManager.listAdminKeys({
          status: statusFilter,
          limit: 100,
        });
        if (res.ok) {
          setAdminKeys(res.keys);
          setAdminSummary(res.summary);
        }
      } finally {
        setBusyAction(null);
      }
    },
    [snapshot.isAdmin, adminStatusFilter],
  );

  useEffect(() => {
    if (isOpen && activeTab === 'admin' && snapshot.isAdmin) {
      void loadAdminKeys(adminStatusFilter);
    }
  }, [isOpen, activeTab, snapshot.isAdmin, adminStatusFilter, loadAdminKeys]);

  useEffect(() => {
    if (!isOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useAppStore.getState().legalModalTab) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeLicenseModal();
      }
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, [isOpen, closeLicenseModal]);

  const activeTierMeta = useMemo(
    () => getLicenseTierMeta(snapshot.effectiveTier),
    [snapshot.effectiveTier],
  );
  const cloudEmail = sharedCloudSyncClient.getState().user?.email || currentUser?.email || null;

  const hintedBannerMeta = useMemo(
    () => getLicenseHintBannerMeta(featureHint, snapshot.effectiveTier, snapshot.features),
    [featureHint, snapshot.effectiveTier, snapshot.features],
  );

  if (!isOpen) return null;

  const handleStartCheckout = async (tier: Exclude<LicenseTier, 'FREE'>, label: string) => {
    if (checkoutInFlightRef.current) return;
    if (!cloudConnected) {
      setFeedback({
        ok: false,
        kind: 'error',
        text: 'Sign in to Cloud Sync first so your paid license binds directly to your TradingIceberg account.',
      });
      return;
    }
    const planCode = resolvePlanCodeForTier(tier, billingCycle);
    checkoutInFlightRef.current = true;
    setBusyAction(`checkout:${tier}`);
    setFeedback(null);
    setPopupBlockedCheckout(false);
    try {
      const res = await createBillingCheckoutSession({
        provider: billingProvider,
        planCode,
      });
      if (!mountedRef.current) return;
      if (!res.ok || !res.checkoutUrl || !res.orderId) {
        setFeedback({
          ok: false,
          kind: 'error',
          text: res.error || 'Unable to create checkout session. Try the alternate gateway or redeem a key.',
        });
        return;
      }
      const savedPending = savePendingCheckout({
        orderId: res.orderId,
        invoiceNumber: res.invoiceNumber || res.orderId,
        provider: billingProvider,
        checkoutUrl: res.checkoutUrl,
        planLabel: label,
      });
      setPendingCheckout(savedPending);
      const opened = await openHostedCheckoutUrl(res.checkoutUrl);
      if (!mountedRef.current) return;
      if (opened) {
        setFeedback({
          ok: true,
          kind: 'success',
          text: `Checkout opened via ${billingProvider === 'razorpay' ? 'Razorpay' : 'Stripe'} (${savedPending.invoiceNumber}). Complete payment in your browser — your plan unlocks automatically when you return.`,
        });
      } else {
        setPopupBlockedCheckout(true);
        setFeedback({
          ok: false,
          kind: 'info',
          text: `Your browser blocked the automatic checkout tab. Click "Open Checkout" below to complete payment (${savedPending.invoiceNumber}).`,
        });
      }
      void fetchBillingOrders().then((ordRes) => {
        if (mountedRef.current && ordRes.ok) setBillingOrders(ordRes.orders);
      });
    } catch {
      if (mountedRef.current) {
        setFeedback({
          ok: false,
          kind: 'error',
          text: 'Network error starting checkout. Please check your connection and try again.',
        });
      }
    } finally {
      checkoutInFlightRef.current = false;
      if (mountedRef.current) {
        setBusyAction(null);
      }
    }
  };

  const handleManualCheckOrderStatus = async (orderId: string) => {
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
        setPendingCheckout((prev) => (prev?.orderId === orderId ? null : prev));
        setPopupBlockedCheckout(false);
      }
      const ordRes = await fetchBillingOrders();
      if (mountedRef.current && ordRes.ok) setBillingOrders(ordRes.orders);
    } catch {
      if (mountedRef.current) {
        setFeedback({
          ok: false,
          kind: 'error',
          text: 'Network error verifying payment status. Please try again.',
        });
      }
    } finally {
      if (mountedRef.current) {
        setBusyAction(null);
      }
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = keyInput.trim().toUpperCase();
    if (!isValidLicenseKeyClientFormat(cleaned)) {
      setFeedback({
        ok: false,
        text: 'Enter a valid license key in format TIBG-LITE-XXXX-XXXX-XXXX or TIBG-PRO-XXXX-XXXX-XXXX.',
      });
      return;
    }
    setBusyAction('redeem');
    setFeedback(null);
    try {
      const res = await sharedLicenseManager.redeemLicenseKey(cleaned);
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setKeyInput('');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleTakeOverSeat = async () => {
    setBusyAction('takeover');
    setFeedback(null);
    try {
      const next = await sharedLicenseManager.refreshAndBindDevice({ takeOverOldest: true });
      if (!next.seatLimitExceeded && next.currentDeviceBound) {
        setFeedback({ ok: true, text: 'Seat transferred to this device cleanly.' });
      } else {
        setFeedback({ ok: false, text: 'Could not transfer seat. Try deactivating a device below.' });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    setBusyAction(`revoke:${deviceId}`);
    setFeedback(null);
    try {
      const res = await sharedLicenseManager.revokeDeviceSeat(deviceId);
      setFeedback({ ok: res.ok, text: res.message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('admin_generate');
    setFeedback(null);
    setCopiedAll(false);
    try {
      const res = await sharedLicenseManager.generateAdminKeys({
        tier: genTier,
        durationDays: genTier === 'LIFETIME' ? undefined : genDurationDays,
        count: genCount,
        batchLabel: genBatchLabel.trim() || undefined,
      });
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setGeneratedKeys(res.keys);
        void loadAdminKeys(adminStatusFilter);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyGeneratedKeys = async () => {
    if (generatedKeys.length === 0) return;
    const text = generatedKeys.map((k) => k.key).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAll(true);
      setTimeout(() => setCopiedAll(false), 2000);
    } catch {
      setFeedback({ ok: false, text: 'Clipboard permission unavailable.' });
    }
  };

  const handleDownloadCsv = () => {
    if (generatedKeys.length === 0) return;
    const rows = [
      'key,tier,duration_days,batch_label,created_at',
      ...generatedKeys.map((k) =>
        [
          k.key,
          k.tier,
          k.durationDays ?? 'LIFETIME',
          `"${(k.batchLabel || '').replace(/"/g, '""')}"`,
          new Date(k.createdAtMs).toISOString(),
        ].join(','),
      ),
    ];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tradingiceberg-keys-${genTier.toLowerCase()}-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAdminGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantEmail.trim().includes('@')) {
      setFeedback({ ok: false, text: 'Enter a valid registered customer email.' });
      return;
    }
    setBusyAction('admin_grant');
    setFeedback(null);
    try {
      const res = await sharedLicenseManager.grantAdminUserPlan({
        email: grantEmail.trim(),
        tier: grantTier,
        durationDays: grantTier === 'FREE' || grantTier === 'LIFETIME' ? undefined : grantDays,
        notes: grantNotes.trim() || undefined,
      });
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setGrantEmail('');
        setGrantNotes('');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdminRevokeKey = async (keyId: string, keyStatus: string) => {
    setBusyAction(`admin_revoke:${keyId}`);
    setFeedback(null);
    try {
      const reason = revokeReasonInput.trim() || 'Revoked via Admin Key Studio';
      const shouldDowngrade = keyStatus === 'REDEEMED' && revokeAlsoDowngrade;
      const res = await sharedLicenseManager.revokeAdminKey(keyId, reason, shouldDowngrade);
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        void loadAdminKeys(adminStatusFilter);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const ts = getThemeSurfaces(appTheme);
  const panelBg = ts.panel;
  const surfaceBg = ts.surface;
  const borderCol = ts.border;
  const textPrimary = ts.textBright;
  const textSecondary = ts.textSecondary;

  const getUpgradeCardPricing = (tier: 'LITE' | 'PRO') => {
    const planCode = resolvePlanCodeForTier(tier, billingCycle);
    const plan =
      billingCatalog.plans.find((p) => p.code === planCode) ||
      DEFAULT_CLIENT_BILLING_PLANS.find((p) => p.code === planCode);
    const currency: 'INR' | 'USD' = billingProvider === 'razorpay' ? 'INR' : 'USD';
    const eq = plan
      ? formatMonthlyEquivalentPrice(plan, currency)
      : { primary: currency === 'INR' ? '₹0' : '$0', billedNote: 'Billed monthly' };
    return {
      mainPrice: eq.primary,
      billedNote: eq.billedNote || 'Billed monthly',
      planLabel: plan?.name || `TradingIceberg ${tier}`,
    };
  };

  // TradingView-style Focused Upgrade Paywall Popup when user clicks any locked feature/limit
  if (hintedBannerMeta && !showFullPlanManager && !snapshot.seatLimitExceeded) {
    const requiredTier = hintedBannerMeta.requiredTier === 'LITE' ? 'LITE' : 'PRO';
    const isAlreadyAtHighestRequiredTier =
      Boolean(hintedBannerMeta.isPlanCap) ||
      LICENSE_TIER_RANK[snapshot.effectiveTier] >= LICENSE_TIER_RANK[requiredTier];
    const accentGlow = requiredTier === 'PRO' ? '#F59E0B' : isLight ? '#0284C7' : '#38BDF8';
    const litePricing = getUpgradeCardPricing('LITE');
    const proPricing = getUpgradeCardPricing('PRO');
    const providerConfigured =
      billingProvider === 'razorpay'
        ? billingCatalog.providers.razorpay.configured
        : billingCatalog.providers.stripe.configured;

    const handlePopupUpgradeClick = (tier: 'LITE' | 'PRO', label: string) => {
      if (!cloudConnected && typeof window !== 'undefined' && Boolean(window.insiderview?.__isWebRuntime)) {
        window.location.assign(sharedCloudSyncClient.getWebSsoLoginUrl());
        return;
      }
      setShowFullPlanManager(true);
      if (!cloudConnected) {
        setFeedback({
          ok: false,
          kind: 'error',
          text: 'Sign in to Cloud Sync first so your paid license binds directly to your TradingIceberg account.',
        });
        return;
      }
      if (!providerConfigured) {
        setFeedback({
          ok: false,
          kind: 'info',
          text: 'Selected online payment gateway is not enabled yet. Switch payment currency or redeem a TradingIceberg license key below.',
        });
        return;
      }
      void handleStartCheckout(tier, label);
    };

    const popupTiers: Array<{
      tier: 'LITE' | 'PRO';
      title: string;
      subtitle: string;
      pricing: { mainPrice: string; billedNote: string; planLabel: string };
      accent: string;
      perks: readonly string[];
    }> = [
      {
        tier: 'LITE',
        title: 'Lite',
        subtitle: 'Active Indian & swing traders',
        pricing: litePricing,
        accent: '#38BDF8',
        perks: [
          '3 charts/tab & 5 indicators/chart',
          'Volume Profile, Market Profile & HVN Zones',
          'Volume Footprint (Indian Market)',
          '20 alerts · 25 watchlist · 10k bars · No Ads',
          'Bar Replay & 100 AI scans/mo',
        ],
      },
      {
        tier: 'PRO',
        title: 'Pro',
        subtitle: 'Full institutional orderflow suite',
        pricing: proPricing,
        accent: '#F59E0B',
        perks: [
          '6 charts/tab & 10 indicators/chart + ATR',
          'Volume Footprint (All Markets) + Renko + Vol Candles',
          'Big Trade Bubbles, DOM, Liquidity Radar, Delta Profile',
          '50 alerts · 50 watchlist · 20k bars · Priority Support',
          'Custom minute/sec intervals & 200 AI scans/mo',
        ],
      },
    ];

    const proBentoBg =
      appTheme === 'light'
        ? 'linear-gradient(160deg, #0F172A 0%, #1E1B4B 60%, #0C111E 100%)'
        : appTheme === 'black'
          ? 'linear-gradient(160deg, #18181B 0%, #000000 100%)'
          : appTheme === 'midnight'
            ? 'linear-gradient(160deg, #182033 0%, #070A12 100%)'
            : appTheme === 'nebula'
              ? 'linear-gradient(160deg, #251B58 0%, #090D20 100%)'
              : 'linear-gradient(160deg, #1A2950 0%, #0B1225 100%)';

    return (
      <div
        data-testid="tradingview-upgrade-popup-backdrop"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 10095,
          background: ts.backdropBg,
          backdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
        }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) closeLicenseModal();
        }}
      >
        <div
          data-testid="tradingview-upgrade-popup"
          data-theme={appTheme}
          role="dialog"
          aria-modal="true"
          aria-labelledby="upgrade-popup-title"
          style={{
            width: 'min(700px, calc(100vw - 28px))',
            maxHeight: 'min(92vh, 720px)',
            overflowY: 'auto',
            borderRadius: 20,
            background: ts.popupBg,
            border: `1px solid ${ts.borderStrong}`,
            boxShadow: '0 28px 80px rgba(0, 0, 0, 0.65)',
            color: textPrimary,
            fontFamily: 'var(--font-ui)',
            position: 'relative',
          }}
        >
          {/* Glowing top accent line */}
          <div
            style={{
              height: 3,
              width: '100%',
              background:
                requiredTier === 'PRO'
                  ? 'linear-gradient(90deg, #F59E0B, #FBBF24, #38BDF8)'
                  : 'linear-gradient(90deg, #2962FF, #38BDF8, #10B981)',
            }}
          />

          {/* Compressed Single-Row Bento Header (Title + Tier Pill + Inline Controls + Close) */}
          <div
            data-testid="license-feature-gate-banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '13px 18px',
              borderBottom: `1px solid ${borderCol}`,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9, minWidth: 0, flex: '1 1 220px' }}>
              <img
                src="./brand-emblem.png"
                alt="TradingIceberg"
                width={22}
                height={22}
                style={{ width: 22, height: 22, borderRadius: 6, objectFit: 'cover', flexShrink: 0 }}
              />
              <Crown size={17} color={accentGlow} style={{ flexShrink: 0 }} />
              <h2
                id="upgrade-popup-title"
                style={{
                  margin: 0,
                  fontSize: 15,
                  fontWeight: 800,
                  letterSpacing: '-0.02em',
                  lineHeight: 1.25,
                  minWidth: 0,
                }}
              >
                {hintedBannerMeta.title}
              </h2>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: requiredTier === 'PRO' ? 'rgba(245,158,11,0.18)' : 'rgba(56,189,248,0.16)',
                  color: accentGlow,
                  letterSpacing: '0.05em',
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                }}
              >
                {requiredTier}
              </span>
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
              {!isAlreadyAtHighestRequiredTier && (
                <>
                  <div
                    style={{
                      display: 'inline-flex',
                      padding: 2,
                      borderRadius: 9,
                      background: isLight ? '#F1F5F9' : 'rgba(255,255,255,0.06)',
                      border: `1px solid ${borderCol}`,
                    }}
                  >
                    {(['monthly', 'yearly'] as const).map((cycle) => {
                      const active = billingCycle === cycle;
                      return (
                        <button
                          key={cycle}
                          type="button"
                          data-testid={`upgrade-popup-cycle-${cycle}`}
                          onClick={() => setBillingCycle(cycle)}
                          style={{
                            padding: '4px 9px',
                            borderRadius: 7,
                            border: 'none',
                            background: active ? ts.accent : 'transparent',
                            color: active ? '#FFFFFF' : textSecondary,
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <span>{cycle === 'monthly' ? 'Monthly' : 'Yearly'}</span>
                          {cycle === 'yearly' && (
                            <span
                              style={{
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '1px 4px',
                                borderRadius: 999,
                                background: active ? 'rgba(255,255,255,0.22)' : 'rgba(16,185,129,0.2)',
                                color: active ? '#FFFFFF' : '#10B981',
                              }}
                            >
                              SAVE
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <div
                    style={{
                      display: 'inline-flex',
                      padding: 2,
                      borderRadius: 9,
                      background: isLight ? '#F1F5F9' : 'rgba(255,255,255,0.06)',
                      border: `1px solid ${borderCol}`,
                    }}
                  >
                    {(
                      [
                        { id: 'razorpay', label: '₹ INR' },
                        { id: 'stripe', label: '$ USD' },
                      ] as const
                    ).map((p) => {
                      const active = billingProvider === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setBillingProvider(p.id)}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 7,
                            border: 'none',
                            background: active ? (isLight ? '#0F172A' : '#1E293B') : 'transparent',
                            color: active ? '#FFFFFF' : textSecondary,
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              <button
                type="button"
                data-testid="upgrade-popup-close-btn"
                aria-label="Close upgrade prompt"
                onClick={closeLicenseModal}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  border: `1px solid ${borderCol}`,
                  background: isLight ? '#F1F5F9' : 'rgba(255,255,255,0.06)',
                  color: textSecondary,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {/* Slim Trust Ribbon */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '8px 18px',
              background: surfaceBg,
              borderBottom: `1px solid ${borderCol}`,
              fontSize: 11.5,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
              <span style={{ color: textSecondary }}>
                Your Plan: <strong style={{ color: textPrimary }}>{activeTierMeta.shortLabel}</strong>
              </span>
              <span style={{ color: textSecondary, opacity: 0.45 }}>·</span>
              <span style={{ color: textSecondary }}>{hintedBannerMeta.description}</span>
            </div>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11,
                fontWeight: 800,
                color: isLight ? '#047857' : '#34D399',
                whiteSpace: 'nowrap',
              }}
            >
              <ShieldCheck size={13} />
              Real-Time Broker Data: FREE on all plans
            </span>
          </div>

          {/* Asymmetric Bento Cards (Light/Theme Lite Card + Signature Metallic Dark-Glass Pro Card) */}
          {isAlreadyAtHighestRequiredTier ? (
            <div style={{ padding: '18px 20px', textAlign: 'center' }}>
              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: 12,
                  background: surfaceBg,
                  border: `1px solid ${borderCol}`,
                  fontSize: 12.5,
                  color: textSecondary,
                  lineHeight: 1.5,
                }}
              >
                You are already on <strong style={{ color: textPrimary }}>{activeTierMeta.shortLabel}</strong>, which includes the highest plan capacity. Remove an inactive item to add a new one, or review your plan limits below.
              </div>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 10, marginTop: 14 }}>
                <button
                  type="button"
                  data-testid="upgrade-popup-cap-manage-btn"
                  onClick={() => setShowFullPlanManager(true)}
                  style={{
                    padding: '9px 16px',
                    borderRadius: 8,
                    border: `1px solid ${borderCol}`,
                    background: surfaceBg,
                    color: textPrimary,
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  View Plan Details
                </button>
                <button
                  type="button"
                  data-testid="upgrade-popup-cap-ok-btn"
                  onClick={closeLicenseModal}
                  style={{
                    padding: '9px 20px',
                    borderRadius: 8,
                    border: 'none',
                    background: ts.accent,
                    color: '#FFFFFF',
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  Got it
                </button>
              </div>
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                gap: 14,
                padding: '16px 18px',
              }}
            >
              {popupTiers.map((card) => {
                const isHighlighted = card.tier === requiredTier;
                const isProCard = card.tier === 'PRO';
                const isAlreadyOwned =
                  LICENSE_TIER_RANK[snapshot.effectiveTier] >= LICENSE_TIER_RANK[card.tier];
                const isBlockedByHigherReq = requiredTier === 'PRO' && card.tier === 'LITE';

                const cardAccent = isProCard ? '#FBBF24' : isLight ? '#0284C7' : '#38BDF8';
                const cardTitleColor = isProCard ? '#FBBF24' : cardAccent;
                const cardPrimaryText = isProCard ? '#FFFFFF' : textPrimary;
                const cardBodyText = isProCard ? '#E2E8F0' : textPrimary;
                const cardMutedText = isProCard ? '#94A3B8' : textSecondary;
                const cardBorderColor = isHighlighted
                  ? cardAccent
                  : isProCard
                    ? 'rgba(251, 191, 36, 0.38)'
                    : borderCol;
                const cardBg = isProCard
                  ? proBentoBg
                  : isHighlighted
                    ? isLight
                      ? 'rgba(2, 132, 199, 0.06)'
                      : 'rgba(56, 189, 248, 0.08)'
                    : surfaceBg;

                return (
                  <div
                    key={card.tier}
                    data-testid={`upgrade-popup-card-${card.tier}`}
                    style={{
                      padding: 16,
                      borderRadius: 16,
                      background: cardBg,
                      border: `1.5px solid ${cardBorderColor}`,
                      boxShadow: isProCard
                        ? '0 14px 32px rgba(0, 0, 0, 0.28)'
                        : isHighlighted
                          ? `0 10px 24px ${cardAccent}22`
                          : 'none',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 12,
                      opacity: isBlockedByHigherReq ? 0.88 : 1,
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
                        <div>
                          <div style={{ fontSize: 15, fontWeight: 800, color: cardTitleColor }}>
                            {card.title}
                          </div>
                          <div style={{ fontSize: 11, color: cardMutedText, marginTop: 1 }}>
                            {card.subtitle}
                          </div>
                        </div>
                        {isHighlighted && (
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 800,
                              padding: '2.5px 8px',
                              borderRadius: 999,
                              background: isProCard ? '#F59E0B' : '#0284C7',
                              color: isProCard ? '#0B0F19' : '#FFFFFF',
                              letterSpacing: '0.04em',
                              whiteSpace: 'nowrap',
                              flexShrink: 0,
                            }}
                          >
                            UNLOCKS THIS
                          </span>
                        )}
                      </div>

                      <div style={{ marginTop: 10, display: 'flex', alignItems: 'baseline', gap: 4, fontVariantNumeric: 'tabular-nums' }}>
                        <span style={{ fontSize: 25, fontWeight: 900, letterSpacing: '-0.02em', color: cardPrimaryText }}>
                          {card.pricing.mainPrice}
                        </span>
                        <span style={{ fontSize: 11.5, color: cardMutedText }}>/mo</span>
                      </div>
                      <div style={{ fontSize: 10.5, color: cardMutedText, marginTop: 1 }}>
                        {card.pricing.billedNote}
                      </div>

                      <ul
                        style={{
                          listStyle: 'none',
                          padding: 0,
                          margin: '12px 0 0',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 5.5,
                        }}
                      >
                        {card.perks.map((perk) => (
                          <li
                            key={perk}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 6.5,
                              fontSize: 11.5,
                              lineHeight: 1.35,
                              color: cardBodyText,
                            }}
                          >
                            <Check size={13} color={cardAccent} style={{ marginTop: 2, flexShrink: 0 }} />
                            <span>{perk}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      data-testid={`upgrade-popup-cta-${card.tier}`}
                      disabled={isAlreadyOwned}
                      onClick={() => handlePopupUpgradeClick(card.tier, card.pricing.planLabel)}
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: 10,
                        border: isHighlighted
                          ? 'none'
                          : `1px solid ${isProCard ? 'rgba(255,255,255,0.2)' : ts.borderStrong}`,
                        background: isAlreadyOwned
                          ? 'rgba(148, 163, 184, 0.2)'
                          : isHighlighted
                            ? isProCard
                              ? 'linear-gradient(135deg, #F59E0B, #D97706)'
                              : 'linear-gradient(135deg, #2962FF, #0284C7)'
                            : isProCard
                              ? 'rgba(255,255,255,0.1)'
                              : ts.panel,
                        color: isAlreadyOwned
                          ? cardMutedText
                          : isHighlighted
                            ? '#FFFFFF'
                            : cardPrimaryText,
                        fontSize: 12.5,
                        fontWeight: 800,
                        cursor: isAlreadyOwned ? 'default' : 'pointer',
                      }}
                    >
                      {isAlreadyOwned
                        ? 'Current Plan'
                        : `Upgrade to ${card.title}`}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Integrated Bento Footer */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '11px 18px',
              borderTop: `1px solid ${borderCol}`,
              background: ts.footerBg,
              fontSize: 12,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="upgrade-popup-compare-btn"
                onClick={() => setShowFullPlanManager(true)}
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
                Compare All Plans &amp; Features
              </button>
              <button
                type="button"
                data-testid="upgrade-popup-redeem-key-btn"
                onClick={() => {
                  setActiveTab('plan');
                  setShowFullPlanManager(true);
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  color: textSecondary,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                <KeyRound size={12} />
                <span>Have a License Key?</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="upgrade-popup-later-btn"
              onClick={closeLicenseModal}
              style={{
                background: 'none',
                border: 'none',
                padding: '4px 8px',
                color: textSecondary,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Maybe Later
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="license-manager-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10095,
        background: 'rgba(6, 10, 18, 0.68)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeLicenseModal();
      }}
    >
      <div
        ref={cardRef}
        data-testid="license-manager-modal"
        data-theme={appTheme}
        role="dialog"
        aria-modal="true"
        aria-labelledby="license-modal-title"
        style={{
          ...dragStyle,
          width: 'min(860px, calc(100vw - 32px))',
          maxHeight: 'min(88vh, 760px)',
          background: panelBg,
          border: `1px solid ${ts.borderStrong}`,
          borderRadius: 12,
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: textPrimary,
          fontFamily: 'var(--font-ui)',
        }}
      >
        {/* Draggable Modal Header */}
        <div
          {...headerDragProps}
          style={{
            ...headerDragProps.style,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: `1px solid ${borderCol}`,
            background: surfaceBg,
            userSelect: 'none',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                background: activeTierMeta.badgeBg,
                display: 'grid',
                placeItems: 'center',
                color: activeTierMeta.accentColor,
              }}
            >
              <Crown size={16} />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span id="license-modal-title">TradingIceberg License &amp; Plan</span>
                <span
                  data-testid="license-active-tier-pill"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: activeTierMeta.badgeBg,
                    color: activeTierMeta.accentColor,
                    letterSpacing: '0.04em',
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
                      color: '#F59E0B',
                      fontWeight: 600,
                    }}
                  >
                    72h Offline Grace
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11, color: textSecondary }}>
                {cloudEmail
                  ? `Email-bound plan for ${cloudEmail} · Auto-syncs across Desktop, Web & Android Mobile`
                  : 'Sign in with your email to sync your Free / Lite / Pro plan across Desktop, Web & Mobile'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="license-refresh-btn"
              title="Refresh license status"
              onClick={() => void sharedLicenseManager.refreshAndBindDevice()}
              style={{
                width: 28,
                height: 28,
                borderRadius: 6,
                border: `1px solid ${borderCol}`,
                background: 'transparent',
                color: textSecondary,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={13} />
            </button>
            <button
              type="button"
              data-testid="license-modal-close-btn"
              aria-label="Close License Manager"
              onClick={closeLicenseModal}
              style={{
                width: 28,
                height: 28,
                borderRadius: 6,
                border: `1px solid ${borderCol}`,
                background: 'transparent',
                color: textSecondary,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="License manager sections"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '8px 16px 0',
            borderBottom: `1px solid ${borderCol}`,
            background: panelBg,
          }}
        >
          {(
            [
              { id: 'plan', label: 'Plan & Redeem Key', icon: KeyRound },
              {
                id: 'devices',
                label: `Active Devices (${snapshot.activeDevicesCount}/${snapshot.maxDevices})`,
                icon: Laptop,
              },
              ...(snapshot.isAdmin
                ? [{ id: 'admin', label: 'Admin Key Studio', icon: ShieldCheck }]
                : []),
            ] as Array<{ id: LicenseTabId; label: string; icon: React.ComponentType<{ size?: number }> }>
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`license-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '8px 12px',
                  fontSize: 12,
                  fontWeight: active ? 700 : 500,
                  color: active ? '#2962FF' : textSecondary,
                  background: 'transparent',
                  border: 'none',
                  borderBottom: active ? '2px solid #2962FF' : '2px solid transparent',
                  cursor: 'pointer',
                }}
              >
                <Icon size={13} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Web Guest Sign-In Banner */}
          {!cloudConnected && typeof window !== 'undefined' && Boolean(window.insiderview?.__isWebRuntime) && (
            <div
              data-testid="license-web-guest-signin-banner"
              style={{
                padding: '12px 14px',
                borderRadius: 9,
                border: '1px solid rgba(56, 189, 248, 0.42)',
                background: isLight ? 'rgba(56, 189, 248, 0.08)' : 'rgba(56, 189, 248, 0.11)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: textPrimary }}>
                  Sign in to upgrade or redeem a License Key
                </div>
                <div style={{ fontSize: 11.5, color: textSecondary, marginTop: 2 }}>
                  Your plan binds to your TradingIceberg account and syncs automatically across Web, Windows Desktop &amp; Android.
                </div>
              </div>
              <a
                href={sharedCloudSyncClient.getWebSsoLoginUrl()}
                data-testid="license-web-signin-cta"
                style={{
                  padding: '7px 14px',
                  borderRadius: 7,
                  background: '#2962FF',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 800,
                  textDecoration: 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                Sign In on TradingIceberg
              </a>
            </div>
          )}

          {/* Feature / Quota Lock Callout Banner */}
          {hintedBannerMeta && (
            <div
              data-testid="license-feature-gate-banner"
              style={{
                padding: '12px 14px',
                borderRadius: 9,
                border: '1px solid rgba(59, 130, 246, 0.45)',
                background: isLight ? 'rgba(59, 130, 246, 0.08)' : 'rgba(59, 130, 246, 0.12)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flex: 1, minWidth: 220 }}>
                <Lock size={16} color="#3B82F6" style={{ marginTop: 2, flexShrink: 0 }} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                    {hintedBannerMeta.title}
                  </div>
                  <div style={{ fontSize: 11.5, color: textSecondary, marginTop: 2 }}>
                    {hintedBannerMeta.description} Upgrade instantly or redeem a license key below to unlock this feature across Desktop, Web &amp; Mobile.
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Concurrent Device Seat Limit Banner */}
          {snapshot.seatLimitExceeded && (
            <div
              data-testid="license-seat-limit-banner"
              style={{
                padding: '12px 14px',
                borderRadius: 9,
                border: '1px solid rgba(239, 68, 68, 0.48)',
                background: 'rgba(239, 68, 68, 0.12)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flex: 1 }}>
                <AlertTriangle size={16} color="#EF4444" style={{ marginTop: 2, flexShrink: 0 }} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: isLight ? '#991B1B' : '#FCA5A5' }}>
                    Concurrent Device Limit Reached ({snapshot.activeDevicesCount}/{snapshot.maxDevices} Seats Active)
                  </div>
                  <div style={{ fontSize: 11.5, color: textSecondary, marginTop: 2 }}>
                    Transfer your active seat to this device or deactivate an older session from the Active Devices tab.
                  </div>
                </div>
              </div>
              <button
                type="button"
                data-testid="license-takeover-seat-btn"
                disabled={busyAction === 'takeover'}
                onClick={() => void handleTakeOverSeat()}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: 'none',
                  background: '#EF4444',
                  color: '#FFFFFF',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {busyAction === 'takeover' ? 'Switching…' : 'Switch Seat to This Device'}
              </button>
            </div>
          )}

          {feedback && (() => {
            const kind = feedback.kind ?? (feedback.ok ? 'success' : 'error');
            const borderCss =
              kind === 'success'
                ? 'rgba(16, 185, 129, 0.45)'
                : kind === 'info'
                  ? 'rgba(245, 158, 11, 0.5)'
                  : 'rgba(239, 68, 68, 0.45)';
            const bgCss =
              kind === 'success'
                ? 'rgba(16, 185, 129, 0.12)'
                : kind === 'info'
                  ? 'rgba(245, 158, 11, 0.14)'
                  : 'rgba(239, 68, 68, 0.12)';
            const colorCss =
              kind === 'success'
                ? isLight
                  ? '#065F46'
                  : '#6EE7B7'
                : kind === 'info'
                  ? isLight
                    ? '#92400E'
                    : '#FCD34D'
                  : isLight
                    ? '#991B1B'
                    : '#FCA5A5';
            return (
              <div
                role="status"
                aria-live="polite"
                data-testid="license-feedback-banner"
                style={{
                  padding: '9px 12px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 600,
                  border: `1px solid ${borderCss}`,
                  background: bgCss,
                  color: colorCss,
                }}
              >
                {feedback.text}
              </div>
            );
          })()}

          {/* TAB 1: PLAN & REDEEM KEY */}
          {activeTab === 'plan' && (
            <>
              {!cloudConnected && !snapshot.offlineGraceActive && (
                <div
                  data-testid="license-cloud-connect-notice"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: '1px solid rgba(59, 130, 246, 0.35)',
                    background: isLight ? 'rgba(59, 130, 246, 0.06)' : 'rgba(59, 130, 246, 0.1)',
                    fontSize: 11.5,
                    color: textSecondary,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <span>
                    Sign in to <strong>Cloud Sync</strong> (Profile / Cloud panel) to activate license keys and sync your entitlements across Desktop, Web &amp; Mobile.
                  </span>
                </div>
              )}
              {/* Email-Bound Sync + Free BYO Real-Time Data Callout */}
              <div
                data-testid="license-byo-free-data-banner"
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  border: '1px solid rgba(16, 185, 129, 0.38)',
                  background: isLight ? 'rgba(16, 185, 129, 0.07)' : 'rgba(16, 185, 129, 0.1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 800,
                      padding: '2px 7px',
                      borderRadius: 999,
                      background: '#059669',
                      color: '#FFFFFF',
                      letterSpacing: '0.04em',
                    }}
                  >
                    REAL-TIME DATA · FREE
                  </span>
                  <span style={{ color: textPrimary, fontWeight: 600 }}>
                    Connect your own broker for FREE real-time market data on every plan (Free, Lite &amp; Pro).
                  </span>
                </div>
                <span style={{ fontSize: 11, color: textSecondary }}>
                  {cloudEmail ? `Linked Email: ${cloudEmail}` : '1 Email = Desktop + Web + Mobile'}
                </span>
              </div>

              {/* Active Entitlement Summary + Key Redemption Card */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                  gap: 12,
                }}
              >
                <div
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: surfaceBg,
                    border: `1px solid ${borderCol}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 11, fontWeight: 700, color: textSecondary, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Current Account Entitlement
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 18, fontWeight: 800, color: activeTierMeta.accentColor }}>
                      {activeTierMeta.label}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        padding: '2px 7px',
                        borderRadius: 999,
                        background:
                          snapshot.status === 'ACTIVE'
                            ? 'rgba(16, 185, 129, 0.16)'
                            : 'rgba(239, 68, 68, 0.16)',
                        color: snapshot.status === 'ACTIVE' ? '#10B981' : '#EF4444',
                      }}
                    >
                      {snapshot.status}
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 11.5, marginTop: 2 }}>
                    <div>
                      <div style={{ color: textSecondary, fontSize: 10.5 }}>Expires</div>
                      <div style={{ fontWeight: 600 }}>
                        {snapshot.effectiveTier === 'LIFETIME'
                          ? 'Never (Lifetime)'
                          : snapshot.expiresAtMs
                            ? `${formatDateShort(snapshot.expiresAtMs)} (${snapshot.daysRemaining ?? 0}d left)`
                            : 'Free Forever'}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: textSecondary, fontSize: 10.5 }}>Concurrent Devices</div>
                      <div style={{ fontWeight: 600 }}>
                        {snapshot.activeDevicesCount} / {snapshot.maxDevices} active
                      </div>
                    </div>
                    <div>
                      <div style={{ color: textSecondary, fontSize: 10.5 }}>Charts &amp; Indicators</div>
                      <div style={{ fontWeight: 600 }}>
                        {snapshot.limits.maxMultiChartPanes} chart{snapshot.limits.maxMultiChartPanes > 1 ? 's' : ''}/tab · {snapshot.limits.maxActiveIndicators} ind
                      </div>
                    </div>
                    <div>
                      <div style={{ color: textSecondary, fontSize: 10.5 }}>Alerts, Watchlist &amp; AI</div>
                      <div style={{ fontWeight: 600 }}>
                        {snapshot.limits.maxActiveAlerts} alerts · {snapshot.limits.maxWatchlistSymbols} WL · {snapshot.limits.monthlyAiScans} AI
                      </div>
                    </div>
                  </div>
                </div>

                <form
                  onSubmit={(e) => void handleRedeem(e)}
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: surfaceBg,
                    border: `1px solid ${borderCol}`,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: textSecondary, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      Redeem License Key
                    </div>
                    <div style={{ fontSize: 11.5, color: textSecondary, marginTop: 4 }}>
                      Have an activation key from TradingIceberg or an authorized reseller? Paste it below to unlock immediately across Desktop, Web &amp; Mobile.
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      type="text"
                      aria-label="License activation key"
                      data-testid="license-key-input"
                      value={keyInput}
                      onChange={(e) => setKeyInput(formatLicenseKeyDraft(e.target.value))}
                      placeholder="TIBG-LITE / TIBG-PRO-XXXX-XXXX-XXXX"
                      spellCheck={false}
                      autoComplete="off"
                      style={{
                        flex: 1,
                        height: 36,
                        padding: '0 10px',
                        borderRadius: 6,
                        border: `1px solid ${borderCol}`,
                        background: panelBg,
                        color: textPrimary,
                        fontSize: 12.5,
                        fontFamily: 'var(--font-mono, monospace)',
                        letterSpacing: '0.04em',
                      }}
                    />
                    <button
                      type="submit"
                      data-testid="license-redeem-submit-btn"
                      disabled={busyAction === 'redeem' || !keyInput.trim()}
                      style={{
                        height: 36,
                        padding: '0 14px',
                        borderRadius: 6,
                        border: 'none',
                        background: '#2962FF',
                        color: '#FFFFFF',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer',
                        opacity: busyAction === 'redeem' || !keyInput.trim() ? 0.55 : 1,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {busyAction === 'redeem' ? 'Activating…' : 'Redeem Key'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Automated Upgrade Checkout Controls (Razorpay INR + Stripe USD) */}
              {(() => {
                const anyCheckoutBusy = Boolean(busyAction?.startsWith('checkout:'));
                const rzpReady = billingCatalog.providers.razorpay.configured;
                const stripeReady = billingCatalog.providers.stripe.configured;
                const selectedReady = billingProvider === 'razorpay' ? rzpReady : stripeReady;
                const altProvider: BillingProviderId = billingProvider === 'razorpay' ? 'stripe' : 'razorpay';
                const altReady = altProvider === 'razorpay' ? rzpReady : stripeReady;

                return (
                  <>
                    <div
                      data-testid="license-billing-controls"
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: surfaceBg,
                        border: `1px solid ${borderCol}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <CreditCard size={14} color="#2962FF" />
                        <span style={{ fontSize: 12, fontWeight: 700 }}>Instant Upgrade</span>
                        <div
                          role="group"
                          aria-label="Billing cycle"
                          style={{
                            display: 'inline-flex',
                            padding: 2,
                            borderRadius: 7,
                            background: panelBg,
                            border: `1px solid ${borderCol}`,
                            marginLeft: 4,
                          }}
                        >
                          <button
                            type="button"
                            aria-pressed={billingCycle === 'monthly'}
                            disabled={anyCheckoutBusy}
                            data-testid="billing-cycle-monthly"
                            onClick={() => setBillingCycle('monthly')}
                            style={{
                              padding: '3px 9px',
                              borderRadius: 5,
                              border: 'none',
                              background: billingCycle === 'monthly' ? '#2962FF' : 'transparent',
                              color: billingCycle === 'monthly' ? '#FFFFFF' : textSecondary,
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: anyCheckoutBusy ? 'not-allowed' : 'pointer',
                            }}
                          >
                            Monthly
                          </button>
                          <button
                            type="button"
                            aria-pressed={billingCycle === 'yearly'}
                            disabled={anyCheckoutBusy}
                            data-testid="billing-cycle-yearly"
                            onClick={() => setBillingCycle('yearly')}
                            style={{
                              padding: '3px 9px',
                              borderRadius: 5,
                              border: 'none',
                              background: billingCycle === 'yearly' ? '#2962FF' : 'transparent',
                              color: billingCycle === 'yearly' ? '#FFFFFF' : textSecondary,
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: anyCheckoutBusy ? 'not-allowed' : 'pointer',
                            }}
                          >
                            Yearly · Save up to 13%
                          </button>
                        </div>
                      </div>

                      <div
                        role="group"
                        aria-label="Payment gateway"
                        style={{
                          display: 'inline-flex',
                          padding: 2,
                          borderRadius: 7,
                          background: panelBg,
                          border: `1px solid ${borderCol}`,
                        }}
                      >
                        <button
                          type="button"
                          aria-pressed={billingProvider === 'razorpay'}
                          disabled={anyCheckoutBusy}
                          data-testid="billing-provider-razorpay"
                          onClick={() => setBillingProvider('razorpay')}
                          style={{
                            padding: '3px 10px',
                            borderRadius: 5,
                            border: 'none',
                            background: billingProvider === 'razorpay' ? '#047857' : 'transparent',
                            color: billingProvider === 'razorpay' ? '#FFFFFF' : textSecondary,
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: anyCheckoutBusy ? 'not-allowed' : 'pointer',
                            opacity: catalogStatus === 'loaded' && !rzpReady && billingProvider !== 'razorpay' ? 0.65 : 1,
                          }}
                        >
                          ₹ INR · Razorpay (UPI/Card)
                          {catalogStatus === 'loaded' && !rzpReady ? ' · Pending' : ''}
                        </button>
                        <button
                          type="button"
                          aria-pressed={billingProvider === 'stripe'}
                          disabled={anyCheckoutBusy}
                          data-testid="billing-provider-stripe"
                          onClick={() => setBillingProvider('stripe')}
                          style={{
                            padding: '3px 10px',
                            borderRadius: 5,
                            border: 'none',
                            background: billingProvider === 'stripe' ? '#635BFF' : 'transparent',
                            color: billingProvider === 'stripe' ? '#FFFFFF' : textSecondary,
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: anyCheckoutBusy ? 'not-allowed' : 'pointer',
                            opacity: catalogStatus === 'loaded' && !stripeReady && billingProvider !== 'stripe' ? 0.65 : 1,
                          }}
                        >
                          $ USD · Stripe (Global)
                          {catalogStatus === 'loaded' && !stripeReady ? ' · Pending' : ''}
                        </button>
                      </div>
                    </div>

                    {catalogStatus === 'loaded' && !selectedReady && (
                      <div
                        data-testid="billing-gateway-unavailable-notice"
                        style={{
                          padding: '8px 12px',
                          borderRadius: 8,
                          border: '1px solid rgba(245, 158, 11, 0.42)',
                          background: isLight ? 'rgba(245, 158, 11, 0.1)' : 'rgba(245, 158, 11, 0.12)',
                          color: isLight ? '#92400E' : '#FCD34D',
                          fontSize: 11.5,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>
                          {billingProvider === 'razorpay' ? 'Razorpay (INR)' : 'Stripe (USD)'} checkout is not enabled on the server yet.
                          {altReady
                            ? ` Switch to ${altProvider === 'razorpay' ? 'Razorpay' : 'Stripe'} or redeem a license key above.`
                            : ' Redeem a license key above to activate immediately.'}
                        </span>
                        {altReady && (
                          <button
                            type="button"
                            data-testid="billing-switch-alt-gateway-btn"
                            onClick={() => setBillingProvider(altProvider)}
                            style={{
                              padding: '4px 9px',
                              borderRadius: 6,
                              border: 'none',
                              background: altProvider === 'razorpay' ? '#047857' : '#635BFF',
                              color: '#FFFFFF',
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Switch to {altProvider === 'razorpay' ? 'Razorpay (₹)' : 'Stripe ($)'}
                          </button>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}

              {pendingCheckout && (
                <div
                  data-testid="billing-pending-banner"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 9,
                    border: popupBlockedCheckout
                      ? '1px solid rgba(245, 158, 11, 0.55)'
                      : '1px solid rgba(16, 185, 129, 0.45)',
                    background: popupBlockedCheckout
                      ? isLight
                        ? 'rgba(245, 158, 11, 0.1)'
                        : 'rgba(245, 158, 11, 0.14)'
                      : isLight
                        ? 'rgba(16, 185, 129, 0.08)'
                        : 'rgba(16, 185, 129, 0.14)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ fontSize: 11.5 }}>
                    <strong>
                      {popupBlockedCheckout
                        ? 'Browser blocked checkout popup — open payment below'
                        : autoCheckPaused
                          ? 'Auto-check paused — click Verify Payment Now'
                          : `Waiting for ${pendingCheckout.provider === 'razorpay' ? 'Razorpay' : 'Stripe'} confirmation`}
                    </strong>
                    <span style={{ color: textSecondary }}>
                      {' '}· {pendingCheckout.planLabel} ({pendingCheckout.invoiceNumber})
                    </span>
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <a
                      href={pendingCheckout.checkoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="billing-reopen-checkout-btn"
                      onClick={(e) => {
                        if (typeof window !== 'undefined' && window.insiderview && !window.insiderview.__isWebRuntime) {
                          e.preventDefault();
                          void openHostedCheckoutUrl(pendingCheckout.checkoutUrl);
                        }
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '5px 9px',
                        borderRadius: 6,
                        border: `1px solid ${borderCol}`,
                        background: panelBg,
                        color: textPrimary,
                        fontSize: 11,
                        fontWeight: 600,
                        textDecoration: 'none',
                        cursor: 'pointer',
                      }}
                    >
                      <ExternalLink size={11} />
                      <span>{popupBlockedCheckout ? 'Open Checkout' : 'Re-open Checkout'}</span>
                    </a>
                    <button
                      type="button"
                      data-testid="billing-check-status-btn"
                      disabled={busyAction === `sync:${pendingCheckout.orderId}`}
                      onClick={() => void handleManualCheckOrderStatus(pendingCheckout.orderId)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 6,
                        border: 'none',
                        background: '#047857',
                        color: '#FFFFFF',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: busyAction === `sync:${pendingCheckout.orderId}` ? 'not-allowed' : 'pointer',
                        opacity: busyAction === `sync:${pendingCheckout.orderId}` ? 0.6 : 1,
                      }}
                    >
                      {busyAction === `sync:${pendingCheckout.orderId}`
                        ? 'Checking…'
                        : 'Verify Payment Now'}
                    </button>
                  </div>
                </div>
              )}

              {/* 3-Tier TradingView-Style Comparison Cards (Free | Lite | Pro) with Instant Checkout */}
              <div
                data-testid="license-tier-cards-grid"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
                  gap: 12,
                }}
              >
                {LICENSE_TIER_CATALOG.map((tierCard) => {
                  const isCurrent = snapshot.effectiveTier === tierCard.tier;
                  const isPaidTier = tierCard.tier !== 'FREE';
                  const skuCode = isPaidTier
                    ? resolvePlanCodeForTier(tierCard.tier as Exclude<LicenseTier, 'FREE'>, billingCycle)
                    : null;
                  const sku = skuCode
                    ? billingCatalog.plans.find((p) => p.code === skuCode) ?? null
                    : null;
                  const currency: 'INR' | 'USD' = billingProvider === 'razorpay' ? 'INR' : 'USD';
                  const priceParts = sku
                    ? formatMonthlyEquivalentPrice(sku, currency)
                    : { primary: currency === 'INR' ? '₹0' : '$0', billedNote: 'Free forever · Connect broker for live data' };
                  const intervalSuffix = tierCard.tier === 'FREE' ? '/ forever' : '/ month';
                  const isHigherActive =
                    snapshot.status === 'ACTIVE' &&
                    LICENSE_TIER_RANK[snapshot.effectiveTier] > LICENSE_TIER_RANK[tierCard.tier];
                  const isLifetimeOwned = snapshot.effectiveTier === 'LIFETIME';
                  const isSuspended = snapshot.status === 'SUSPENDED';
                  const providerConfigured =
                    billingProvider === 'razorpay'
                      ? billingCatalog.providers.razorpay.configured
                      : billingCatalog.providers.stripe.configured;
                  const gatewayUnavailable = catalogStatus === 'loaded' && !providerConfigured;
                  const anyCheckoutBusy = Boolean(busyAction?.startsWith('checkout:'));
                  const checkoutDisabled =
                    !isPaidTier ||
                    isHigherActive ||
                    isLifetimeOwned ||
                    isSuspended ||
                    gatewayUnavailable ||
                    anyCheckoutBusy;

                  return (
                    <div
                      key={tierCard.tier}
                      data-testid={`license-tier-card-${tierCard.tier}`}
                      style={{
                        padding: 14,
                        borderRadius: 11,
                        background: surfaceBg,
                        border: isCurrent
                          ? `2px solid ${tierCard.accentColor}`
                          : tierCard.popular
                            ? `1.5px solid ${tierCard.accentColor}88`
                            : `1px solid ${borderCol}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        boxShadow: tierCard.popular
                          ? '0 8px 24px rgba(168, 85, 247, 0.12)'
                          : undefined,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span style={{ fontSize: 15, fontWeight: 800, color: tierCard.accentColor }}>
                          {tierCard.label}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          {tierCard.popular && !isCurrent && (
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: 'rgba(168, 85, 247, 0.2)',
                                color: isLight ? '#7E22CE' : '#D8B4FE',
                                letterSpacing: '0.04em',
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
                                background: isLight ? 'rgba(37, 99, 235, 0.12)' : 'rgba(59, 130, 246, 0.2)',
                                color: isLight ? '#1D4ED8' : '#93C5FD',
                              }}
                            >
                              {sku.badge}
                            </span>
                          )}
                          {isCurrent && (
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 700,
                                padding: '2px 6px',
                                borderRadius: 999,
                                background: tierCard.badgeBg,
                                color: tierCard.accentColor,
                              }}
                            >
                              ACTIVE
                            </span>
                          )}
                        </span>
                      </div>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
                          <span
                            data-testid={`license-price-${tierCard.tier}`}
                            style={{ fontSize: 22, fontWeight: 800, color: textPrimary }}
                          >
                            {priceParts.primary}
                          </span>
                          <span style={{ fontSize: 11, color: textSecondary }}>{intervalSuffix}</span>
                        </div>
                        {priceParts.billedNote && (
                          <div
                            data-testid={`license-billed-note-${tierCard.tier}`}
                            style={{ fontSize: 10.5, color: textSecondary, marginTop: 2 }}
                          >
                            {priceParts.billedNote}
                          </div>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: textSecondary, lineHeight: 1.4 }}>
                        {tierCard.tagline}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 2, flex: 1 }}>
                        {tierCard.highlights.map((hl) => (
                          <div
                            key={hl}
                            style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 11 }}
                          >
                            <Check
                              size={12}
                              color={tierCard.accentColor}
                              style={{ marginTop: 2, flexShrink: 0 }}
                            />
                            <span>{hl}</span>
                          </div>
                        ))}
                      </div>
                      {isPaidTier ? (
                        <button
                          type="button"
                          data-testid={`license-upgrade-btn-${tierCard.tier}`}
                          disabled={checkoutDisabled}
                          title={
                            isSuspended
                              ? 'Account is suspended'
                              : gatewayUnavailable
                                ? `${billingProvider === 'razorpay' ? 'Razorpay' : 'Stripe'} checkout not configured yet`
                                : `Pay securely via ${billingProvider === 'razorpay' ? 'Razorpay (UPI/Card)' : 'Stripe'}`
                          }
                          onClick={() =>
                            void handleStartCheckout(
                              tierCard.tier as Exclude<LicenseTier, 'FREE'>,
                              sku?.name || tierCard.label,
                            )
                          }
                          style={{
                            marginTop: 6,
                            height: 34,
                            padding: '0 10px',
                            borderRadius: 7,
                            border: 'none',
                            background: checkoutDisabled
                              ? isLight
                                ? 'rgba(15, 23, 42, 0.08)'
                                : 'rgba(255, 255, 255, 0.08)'
                              : billingProvider === 'razorpay'
                                ? '#047857'
                                : '#635BFF',
                            color: checkoutDisabled ? textSecondary : '#FFFFFF',
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: checkoutDisabled ? 'not-allowed' : 'pointer',
                            opacity: checkoutDisabled ? 0.65 : 1,
                          }}
                        >
                          {busyAction === `checkout:${tierCard.tier}`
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
                                      ? `Renew ${tierCard.label} · ${billingProvider === 'razorpay' ? 'Razorpay' : 'Stripe'}`
                                      : `Get ${tierCard.label} · ${billingProvider === 'razorpay' ? 'UPI / Card' : 'Stripe'}`}
                        </button>
                      ) : (
                        <div
                          style={{
                            marginTop: 6,
                            height: 34,
                            borderRadius: 7,
                            border: `1px solid ${borderCol}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 11.5,
                            fontWeight: 700,
                            color: textSecondary,
                          }}
                        >
                          {isCurrent ? 'Current Plan' : 'Included Forever'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* TradingView-Style Full Feature Comparison Table */}
              <PricingComparisonTable
                activeTier={snapshot.effectiveTier}
                isLight={isLight}
                currency={billingProvider === 'razorpay' ? 'INR' : 'USD'}
                billingCycle={billingCycle}
                plans={billingCatalog.plans}
              />

              {/* Recent Payment Orders & Receipts */}
              {billingOrders.length > 0 && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: surfaceBg,
                    border: `1px solid ${borderCol}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    aria-expanded={showOrderHistory}
                    aria-controls="billing-orders-history-list"
                    data-testid="billing-orders-toggle-btn"
                    onClick={() => setShowOrderHistory((v) => !v)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      background: 'transparent',
                      border: 'none',
                      color: textPrimary,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Receipt size={13} color="#3B82F6" />
                      <span>Payment Orders &amp; Invoices ({billingOrders.length})</span>
                    </span>
                    <span style={{ fontSize: 11, color: textSecondary }}>
                      {showOrderHistory ? 'Hide' : 'View'}
                    </span>
                  </button>
                  {showOrderHistory && (
                    <div id="billing-orders-history-list" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {billingOrders.map((ord) => (
                        <div
                          key={ord.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '7px 9px',
                            borderRadius: 7,
                            background: panelBg,
                            border: `1px solid ${borderCol}`,
                            fontSize: 11,
                            flexWrap: 'wrap',
                          }}
                        >
                          <div>
                            <strong>{ord.invoiceNumber}</strong> · {ord.tier} ({ord.provider.toUpperCase()}) ·{' '}
                            {formatBillingPrice(ord.amountMinor, ord.currency)}
                            <div style={{ fontSize: 10, color: textSecondary }}>
                              {formatDateShort(ord.createdAtMs)}
                            </div>
                          </div>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 999,
                                background:
                                  ord.status === 'PAID'
                                    ? 'rgba(16, 185, 129, 0.16)'
                                    : ord.status === 'PENDING'
                                      ? 'rgba(245, 158, 11, 0.16)'
                                      : 'rgba(239, 68, 68, 0.16)',
                                color:
                                  ord.status === 'PAID'
                                    ? isLight
                                      ? '#047857'
                                      : '#34D399'
                                    : ord.status === 'PENDING'
                                      ? isLight
                                        ? '#B45309'
                                        : '#FBBF24'
                                      : isLight
                                        ? '#B91C1C'
                                        : '#FCA5A5',
                              }}
                            >
                              {ord.status}
                            </span>
                            {ord.status === 'PENDING' && ord.checkoutUrl && (
                              <a
                                href={ord.checkoutUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => {
                                  if (typeof window !== 'undefined' && window.insiderview && !window.insiderview.__isWebRuntime) {
                                    e.preventDefault();
                                    void openHostedCheckoutUrl(ord.checkoutUrl!);
                                  }
                                }}
                                style={{
                                  padding: '3px 7px',
                                  borderRadius: 5,
                                  border: `1px solid ${borderCol}`,
                                  background: 'transparent',
                                  color: textPrimary,
                                  fontSize: 10,
                                  fontWeight: 600,
                                  textDecoration: 'none',
                                  cursor: 'pointer',
                                }}
                              >
                                Pay
                              </a>
                            )}
                            {ord.status === 'PENDING' && (
                              <button
                                type="button"
                                disabled={busyAction === `sync:${ord.id}`}
                                onClick={() => void handleManualCheckOrderStatus(ord.id)}
                                style={{
                                  padding: '3px 7px',
                                  borderRadius: 5,
                                  border: `1px solid ${borderCol}`,
                                  background: 'transparent',
                                  color: textPrimary,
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
                </div>
              )}

              {/* Commercial Billing & Legal Policy Links */}
              <div
                data-testid="license-legal-footer"
                style={{
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: `1px solid ${borderCol}`,
                  background: panelBg,
                  fontSize: 11,
                  color: textSecondary,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <span>
                  TradingIceberg is analytical software only (not SEBI advice). Covered by our 7-day commercial refund policy.
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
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
                      data-testid={`license-legal-link-${tab}`}
                      onClick={() => useAppStore.getState().openLegalModal(tab)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        color: '#3B82F6',
                        fontSize: 11,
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
            </>
          )}

          {/* TAB 2: ACTIVE DEVICE SEATS */}
          {activeTab === 'devices' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 12, color: textSecondary }}>
                Your <strong>{activeTierMeta.label}</strong> license allows up to{' '}
                <strong>{snapshot.maxDevices}</strong> concurrent active device seat
                {snapshot.maxDevices > 1 ? 's' : ''}. Deactivating an old device immediately frees its seat.
              </div>
              {snapshot.devices.length === 0 ? (
                <div
                  style={{
                    padding: 20,
                    borderRadius: 10,
                    background: surfaceBg,
                    border: `1px solid ${borderCol}`,
                    textAlign: 'center',
                    fontSize: 12,
                    color: textSecondary,
                  }}
                >
                  No bound device seats synced yet. Click Refresh above after signing into Cloud Sync.
                </div>
              ) : (
                snapshot.devices.map((dev) => {
                  const Icon =
                    dev.platform === 'android' || dev.platform === 'ios'
                      ? Smartphone
                      : dev.platform === 'web'
                        ? Globe
                        : Laptop;
                  return (
                    <div
                      key={dev.deviceId}
                      data-testid={`license-device-row-${dev.deviceId}`}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: surfaceBg,
                        border: `1px solid ${dev.isCurrentDevice ? 'rgba(41, 98, 255, 0.45)' : borderCol}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <Icon size={16} color={dev.isCurrentDevice ? '#3B82F6' : textSecondary} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span>{dev.deviceLabel}</span>
                            {dev.isCurrentDevice && (
                              <span
                                style={{
                                  fontSize: 9.5,
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  background: 'rgba(41, 98, 255, 0.18)',
                                  color: '#60A5FA',
                                }}
                              >
                                THIS DEVICE
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: textSecondary }}>
                            Last active: {formatRelativeSeen(dev.lastHeartbeatAtMs)} · ID: {dev.deviceId.slice(0, 18)}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`license-revoke-device-${dev.deviceId}`}
                        disabled={busyAction === `revoke:${dev.deviceId}`}
                        onClick={() => void handleRevokeDevice(dev.deviceId)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '5px 10px',
                          borderRadius: 6,
                          border: '1px solid rgba(239, 68, 68, 0.4)',
                          background: 'rgba(239, 68, 68, 0.1)',
                          color: isLight ? '#B91C1C' : '#FCA5A5',
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        <Trash2 size={12} />
                        <span>Deactivate</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* TAB 3: ADMIN KEY STUDIO */}
          {activeTab === 'admin' && snapshot.isAdmin && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                  gap: 12,
                }}
              >
                {/* Bulk Key Generator */}
                <form
                  onSubmit={(e) => void handleGenerateKeys(e)}
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: surfaceBg,
                    border: `1px solid ${borderCol}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <KeyRound size={14} color="#3B82F6" />
                    <span>Bulk License Key Generator</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                      <span style={{ color: textSecondary }}>Tier</span>
                      <select
                        data-testid="admin-gen-tier-select"
                        value={genTier}
                        onChange={(e) => setGenTier(e.target.value as Exclude<LicenseTier, 'FREE'>)}
                        style={{
                          height: 32,
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          background: panelBg,
                          color: textPrimary,
                          padding: '0 8px',
                          fontSize: 12,
                        }}
                      >
                        <option value="LITE">LITE (2 Devices · ₹399/mo)</option>
                        <option value="PRO">PRO (3 Devices · ₹899/mo)</option>
                        <option value="INSTITUTIONAL">INSTITUTIONAL (Legacy · 3 Devices)</option>
                        <option value="LIFETIME">LIFETIME (Founder · Never Expires)</option>
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                      <span style={{ color: textSecondary }}>Duration</span>
                      <select
                        data-testid="admin-gen-duration-select"
                        value={genTier === 'LIFETIME' ? 0 : genDurationDays}
                        disabled={genTier === 'LIFETIME'}
                        onChange={(e) => setGenDurationDays(Number(e.target.value))}
                        style={{
                          height: 32,
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          background: panelBg,
                          color: textPrimary,
                          padding: '0 8px',
                          fontSize: 12,
                        }}
                      >
                        {genTier === 'LIFETIME' ? (
                          <option value={0}>Perpetual</option>
                        ) : (
                          <>
                            <option value={7}>7 Days (Trial)</option>
                            <option value={30}>30 Days (Monthly)</option>
                            <option value={90}>90 Days (Quarterly)</option>
                            <option value={365}>365 Days (Annual)</option>
                          </>
                        )}
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                      <span style={{ color: textSecondary }}>Quantity (1–50)</span>
                      <input
                        type="number"
                        data-testid="admin-gen-count-input"
                        min={1}
                        max={50}
                        value={genCount}
                        onChange={(e) => setGenCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                        style={{
                          height: 32,
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          background: panelBg,
                          color: textPrimary,
                          padding: '0 8px',
                          fontSize: 12,
                        }}
                      />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                      <span style={{ color: textSecondary }}>Batch Tag</span>
                      <input
                        type="text"
                        data-testid="admin-gen-batch-input"
                        value={genBatchLabel}
                        onChange={(e) => setGenBatchLabel(e.target.value)}
                        placeholder="e.g. Launch-Jan2027"
                        style={{
                          height: 32,
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          background: panelBg,
                          color: textPrimary,
                          padding: '0 8px',
                          fontSize: 12,
                        }}
                      />
                    </label>
                  </div>
                  <button
                    type="submit"
                    data-testid="admin-gen-submit-btn"
                    disabled={busyAction === 'admin_generate'}
                    style={{
                      height: 34,
                      borderRadius: 6,
                      border: 'none',
                      background: '#2962FF',
                      color: '#FFFFFF',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {busyAction === 'admin_generate' ? 'Generating…' : `Generate ${genCount} ${genTier} Key(s)`}
                  </button>
                </form>

                {/* Direct User Plan Grant */}
                <form
                  onSubmit={(e) => void handleAdminGrant(e)}
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: surfaceBg,
                    border: `1px solid ${borderCol}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <UserPlus size={14} color="#10B981" />
                    <span>Direct Account Grant (by Email)</span>
                  </div>
                  <input
                    type="email"
                    data-testid="admin-grant-email-input"
                    value={grantEmail}
                    onChange={(e) => setGrantEmail(e.target.value)}
                    placeholder="customer@example.com"
                    style={{
                      height: 32,
                      borderRadius: 6,
                      border: `1px solid ${borderCol}`,
                      background: panelBg,
                      color: textPrimary,
                      padding: '0 8px',
                      fontSize: 12,
                    }}
                  />
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <select
                      data-testid="admin-grant-tier-select"
                      value={grantTier}
                      onChange={(e) => setGrantTier(e.target.value as LicenseTier)}
                      style={{
                        height: 32,
                        borderRadius: 6,
                        border: `1px solid ${borderCol}`,
                        background: panelBg,
                        color: textPrimary,
                        padding: '0 8px',
                        fontSize: 12,
                      }}
                    >
                      <option value="FREE">FREE</option>
                      <option value="LITE">LITE</option>
                      <option value="PRO">PRO</option>
                      <option value="INSTITUTIONAL">INSTITUTIONAL (Legacy)</option>
                      <option value="LIFETIME">LIFETIME</option>
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      disabled={grantTier === 'FREE' || grantTier === 'LIFETIME'}
                      value={grantTier === 'FREE' || grantTier === 'LIFETIME' ? '' : grantDays}
                      placeholder={grantTier === 'LIFETIME' ? 'Never expires' : 'Days'}
                      onChange={(e) => setGrantDays(Math.max(1, Number(e.target.value) || 30))}
                      style={{
                        height: 32,
                        borderRadius: 6,
                        border: `1px solid ${borderCol}`,
                        background: panelBg,
                        color: textPrimary,
                        padding: '0 8px',
                        fontSize: 12,
                      }}
                    />
                  </div>
                  <input
                    type="text"
                    value={grantNotes}
                    onChange={(e) => setGrantNotes(e.target.value)}
                    placeholder="Order ID / UPI Ref / Support note (optional)"
                    style={{
                      height: 32,
                      borderRadius: 6,
                      border: `1px solid ${borderCol}`,
                      background: panelBg,
                      color: textPrimary,
                      padding: '0 8px',
                      fontSize: 12,
                    }}
                  />
                  <button
                    type="submit"
                    data-testid="admin-grant-submit-btn"
                    disabled={busyAction === 'admin_grant'}
                    style={{
                      height: 34,
                      borderRadius: 6,
                      border: 'none',
                      background: '#089981',
                      color: '#FFFFFF',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {busyAction === 'admin_grant' ? 'Updating…' : 'Grant / Update Account Plan'}
                  </button>
                </form>
              </div>

              {/* Newly Generated One-Time Keys Output */}
              {generatedKeys.length > 0 && (
                <div
                  data-testid="admin-generated-keys-box"
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: isLight ? 'rgba(16, 185, 129, 0.08)' : 'rgba(16, 185, 129, 0.1)',
                    border: '1px solid rgba(16, 185, 129, 0.4)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ fontSize: 12, fontWeight: 700 }}>
                      Generated Keys (Shown Once — Copy or Export CSV Now!)
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        data-testid="admin-copy-keys-btn"
                        onClick={() => void handleCopyGeneratedKeys()}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '4px 10px',
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          background: panelBg,
                          color: textPrimary,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {copiedAll ? <Check size={12} color="#10B981" /> : <Copy size={12} />}
                        <span>{copiedAll ? 'Copied!' : 'Copy All'}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="admin-export-csv-btn"
                        onClick={handleDownloadCsv}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '4px 10px',
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          background: panelBg,
                          color: textPrimary,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        <Download size={12} />
                        <span>Export CSV</span>
                      </button>
                    </div>
                  </div>
                  <textarea
                    readOnly
                    rows={Math.min(6, generatedKeys.length + 1)}
                    value={generatedKeys.map((k) => k.key).join('\n')}
                    style={{
                      width: '100%',
                      padding: 8,
                      borderRadius: 6,
                      border: `1px solid ${borderCol}`,
                      background: panelBg,
                      color: textPrimary,
                      fontFamily: 'var(--font-mono, monospace)',
                      fontSize: 12,
                      resize: 'vertical',
                    }}
                  />
                </div>
              )}

              {/* Issued Keys Audit Table */}
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: surfaceBg,
                  border: `1px solid ${borderCol}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700 }}>
                    Issued Keys ({adminSummary.total} total · {adminSummary.unused} unused · {adminSummary.redeemed} redeemed)
                  </div>
                  <select
                    value={adminStatusFilter}
                    onChange={(e) => setAdminStatusFilter(e.target.value)}
                    style={{
                      height: 28,
                      borderRadius: 6,
                      border: `1px solid ${borderCol}`,
                      background: panelBg,
                      color: textPrimary,
                      padding: '0 8px',
                      fontSize: 11,
                    }}
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="UNUSED">Unused</option>
                    <option value="REDEEMED">Redeemed</option>
                    <option value="REVOKED">Revoked</option>
                  </select>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                    padding: '6px 8px',
                    borderRadius: 6,
                    background: panelBg,
                    border: `1px solid ${borderCol}`,
                  }}
                >
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11,
                      color: textPrimary,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      data-testid="admin-revoke-downgrade-checkbox"
                      checked={revokeAlsoDowngrade}
                      onChange={(e) => setRevokeAlsoDowngrade(e.target.checked)}
                    />
                    <span>Also downgrade redeemed holder to FREE on revoke</span>
                  </label>
                  <input
                    type="text"
                    data-testid="admin-revoke-reason-input"
                    value={revokeReasonInput}
                    onChange={(e) => setRevokeReasonInput(e.target.value)}
                    placeholder="Optional revoke reason (e.g. Refund / Chargeback)"
                    style={{
                      flex: 1,
                      minWidth: 200,
                      height: 26,
                      borderRadius: 5,
                      border: `1px solid ${borderCol}`,
                      background: surfaceBg,
                      color: textPrimary,
                      padding: '0 8px',
                      fontSize: 11,
                    }}
                  />
                </div>

                <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', color: textSecondary, borderBottom: `1px solid ${borderCol}` }}>
                        <th style={{ padding: '5px 6px' }}>Key</th>
                        <th style={{ padding: '5px 6px' }}>Tier</th>
                        <th style={{ padding: '5px 6px' }}>Status</th>
                        <th style={{ padding: '5px 6px' }}>Batch / Redeemed By</th>
                        <th style={{ padding: '5px 6px', textAlign: 'right' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {adminKeys.map((k) => (
                        <tr key={k.id} style={{ borderBottom: `1px solid ${borderCol}` }}>
                          <td style={{ padding: '6px', fontFamily: 'var(--font-mono, monospace)' }}>
                            {k.keyPrefix}
                          </td>
                          <td style={{ padding: '6px', fontWeight: 700 }}>
                            {k.tier}
                            {k.durationDays ? ` (${k.durationDays}d)` : ''}
                          </td>
                          <td style={{ padding: '6px' }}>{k.status}</td>
                          <td style={{ padding: '6px', color: textSecondary }}>
                            {k.redeemedByEmail || k.batchLabel || '—'}
                          </td>
                          <td style={{ padding: '6px', textAlign: 'right' }}>
                            {k.status !== 'REVOKED' && (
                              <button
                                type="button"
                                data-testid={`admin-revoke-key-${k.id}`}
                                disabled={busyAction === `admin_revoke:${k.id}`}
                                onClick={() => void handleAdminRevokeKey(k.id, k.status)}
                                style={{
                                  padding: '2px 7px',
                                  borderRadius: 4,
                                  border: '1px solid rgba(239, 68, 68, 0.4)',
                                  background: 'rgba(239, 68, 68, 0.1)',
                                  color: isLight ? '#B91C1C' : '#FCA5A5',
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Revoke
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {adminKeys.length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ padding: 14, textAlign: 'center', color: textSecondary }}>
                            No keys found for this filter.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
