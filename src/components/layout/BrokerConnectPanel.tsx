import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  Database,
  Landmark,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Unplug,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { BrokerBrandIcon } from '../common/BrokerBrandIcon';
import { sharedCloudSyncClient, DEFAULT_CLOUD_SYNC_URL } from '../../services/cloudSyncClient';
import { backendClient } from '../../services/backend-client';
import { historicalDataManager } from '../../services/historical-data-manager';
import { getConnectedBrokersSummary } from '../../services/byoFeedPolicy';
import { isLiveBrokerExecutionEnabled } from '../../config/featureFlags';
import { sharedLicenseManager } from '../../services/licenseManager';
import {
  fetchUserBrokerConnections,
  setPrimaryBrokerAccount,
  submitBrokerIntegrationRequest,
  type IndianBrokerId,
  type UserBrokerConnectionItem,
} from '../../services/userBrokerClient';
import { fetchDeltaLiveStatus, type DeltaLiveStatus } from '../../services/deltaExchangeClient';
import { fetchCTraderLiveStatus, type CTraderLiveStatus } from '../../services/ctraderClient';
import {
  fetchLocalMt5BridgeStatus,
  fetchMt5CloudStatus,
  hasDesktopLocalMt5Bridge,
  type Mt5CloudStatus,
  type Mt5LocalBridgeStatus,
} from '../../services/mt5BridgeClient';
import {
  fetchExnessDirectStatus,
  type ExnessDirectStatus,
} from '../../services/exnessDirectClient';
import {
  sharedCloudBrokerSyncManager,
  type UnifiedCloudBrokerSyncState,
} from '../../services/trading/cloudBrokerSyncManager';
import { fetchBinanceByoStatus } from '../../services/binanceByoClient';
import { getConnectedDataBrokerLabel } from '../../services/byoFeedPolicy';
import { getAllSavedBrokerPurposes, type BrokerConnectionPurpose } from '../../services/trading/brokerConnectionPurpose';
import {
  BROKER_CATEGORY_META,
  BUILT_IN_DATA_FEEDS,
  PAPER_TRADING_BANNER,
  UNIFIED_BROKER_CATALOG,
  filterUnifiedBrokers,
  getBrokerStatusBadge,
  loadRequestedBrokers,
  saveRequestedBroker,
  type UnifiedBrokerBadge,
  type UnifiedBrokerCatalogItem,
  type UnifiedBrokerCategory,
  type UnifiedBrokerFilter,
  type UnifiedBrokerPlatform,
} from '../../services/trading/brokerCatalog';
import type { LiveBrokerId, TradingBrokerAccountSummary } from '../../types/market';

interface BrokerConnectPanelProps {
  colors: {
    bg: string;
    headerBg: string;
    border: string;
    borderSubtle: string;
    text: string;
    textMuted: string;
    textSecondary: string;
    inputBg: string;
    inputBorder: string;
    cardBg: string;
  };
}

function getBadgeVisual(
  badge: UnifiedBrokerBadge,
  isConnected: boolean,
  isLight: boolean,
): { label: string; bg: string; border: string; color: string } | null {
  if (isConnected) {
    return {
      label: 'CONNECTED',
      bg: isLight ? 'rgba(16, 185, 129, 0.12)' : 'rgba(16, 185, 129, 0.18)',
      border: 'rgba(16, 185, 129, 0.45)',
      color: isLight ? '#047857' : '#34D399',
    };
  }
  if (badge === 'LIVE') {
    if (!isLiveBrokerExecutionEnabled()) {
      return null;
    }
    return {
      label: 'LIVE',
      bg: isLight ? 'rgba(16, 185, 129, 0.12)' : 'rgba(16, 185, 129, 0.16)',
      border: 'rgba(16, 185, 129, 0.42)',
      color: isLight ? '#047857' : '#10B981',
    };
  }
  if (badge === 'DATA') {
    return null;
  }
  return {
    label: 'SOON',
    bg: isLight ? 'rgba(100, 116, 139, 0.1)' : 'rgba(148, 163, 184, 0.12)',
    border: isLight ? 'rgba(100, 116, 139, 0.25)' : 'rgba(148, 163, 184, 0.24)',
    color: isLight ? '#475569' : '#94A3B8',
  };
}

export const BrokerConnectPanel: React.FC<BrokerConnectPanelProps> = () => {
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const disconnectTradingAccount = useAppStore((s) => s.disconnectTradingAccount);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);
  const openTradingBrokerLoginModal = useAppStore((s) => s.openTradingBrokerLoginModal);
  const openUnifiedBrokerModal = useAppStore((s) => s.openUnifiedBrokerModal);
  const activeDrilldownBroker = useAppStore((s) => s.unifiedBrokerModalId);
  const activeLegacyDrilldownBroker = useAppStore((s) => s.tradingBrokerLoginModalBroker);
  const tradingBrokerVaultVersion = useAppStore((s) => s.tradingBrokerVaultVersion);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const paperPositionsCount = useAppStore((s) => s.paperPositions.length);
  const liveOrders = useAppStore((s) => s.liveOrders);
  const currentUser = useAppStore((s) => s.currentUser);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  const isDrilldownOpen = Boolean(activeDrilldownBroker || activeLegacyDrilldownBroker);
  const isWebRuntime = Boolean(
    typeof window !== 'undefined' && window.insiderview?.__isWebRuntime,
  );
  const isDesktopRuntime = Boolean(
    typeof window !== 'undefined' &&
      window.insiderview &&
      !window.insiderview.__isWebRuntime &&
      window.insiderview.tradingBroker?.listAccounts,
  );
  const isWebGuest = isWebRuntime && !currentUser && !sharedCloudSyncClient.hasActiveSession();
  const platform: UnifiedBrokerPlatform = isDesktopRuntime ? 'desktop' : 'web';

  const [vaultSummaries, setVaultSummaries] = useState<
    Partial<Record<LiveBrokerId, TradingBrokerAccountSummary>>
  >({});
  const [cloudConnections, setCloudConnections] = useState<UserBrokerConnectionItem[]>([]);
  const [deltaStatus, setDeltaStatus] = useState<DeltaLiveStatus | null>(null);
  const [ctraderStatus, setCtraderStatus] = useState<CTraderLiveStatus | null>(null);
  const [mt5LocalStatus, setMt5LocalStatus] = useState<Mt5LocalBridgeStatus | null>(null);
  const [mt5CloudStatus, setMt5CloudStatus] = useState<Mt5CloudStatus | null>(null);
  const [exnessApiStatus, setExnessApiStatus] = useState<ExnessDirectStatus | null>(
    () => sharedCloudBrokerSyncManager.getSnapshot()?.exnessApi ?? null,
  );
  const [binanceDesktopConfigured, setBinanceDesktopConfigured] = useState(false);
  const [cloudSyncSnapshot, setCloudSyncSnapshot] = useState<UnifiedCloudBrokerSyncState | null>(
    () => sharedCloudBrokerSyncManager.getSnapshot(),
  );
  const [brokerPurposes, setBrokerPurposes] = useState<Record<string, BrokerConnectionPurpose>>(() =>
    getAllSavedBrokerPurposes(),
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [showDataFeedsPeek, setShowDataFeedsPeek] = useState(false);
  const [activeFilter, setActiveFilter] = useState<UnifiedBrokerFilter>('all');
  const [dataFeedBusyId, setDataFeedBusyId] = useState<IndianBrokerId | null>(null);
  const [dataFeedMsg, setDataFeedMsg] = useState<string | null>(null);
  const [hoveredBrokerId, setHoveredBrokerId] = useState<string | null>(null);
  const [showCompareTable, setShowCompareTable] = useState(false);
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [requestInput, setRequestInput] = useState('');
  const [requestedList, setRequestedList] = useState<string[]>(() => loadRequestedBrokers());
  const [requestAck, setRequestAck] = useState<string | null>(null);

  const handleCloseHub = () => {
    setPaperBottomPanelOpen(false);
  };

  // Close Hub on Escape when drill-down modal is not open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDrilldownOpen) {
        setPaperBottomPanelOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDrilldownOpen, setPaperBottomPanelOpen]);

  useEffect(() => {
    const unsub = sharedCloudBrokerSyncManager.subscribe((snap) => {
      setCloudSyncSnapshot(snap);
      if (snap) {
        setCloudConnections(snap.indian);
        setDeltaStatus(snap.delta);
        setCtraderStatus(snap.ctrader);
        setMt5CloudStatus(snap.mt5);
        setExnessApiStatus(snap.exnessApi ?? null);
      }
      setBrokerPurposes(getAllSavedBrokerPurposes());
    });
    return unsub;
  }, []);

  useEffect(() => {
    let active = true;
    const loadVaults = async () => {
      try {
        if (isDesktopRuntime && window.insiderview?.tradingBroker?.listAccounts) {
          const list = await window.insiderview.tradingBroker.listAccounts();
          if (active && list) {
            setVaultSummaries(list);
          }
        }
      } catch {
        // Ignore bridge unavailable in headless tests
      }

      try {
        if (hasDesktopLocalMt5Bridge()) {
          const localMt5 = await fetchLocalMt5BridgeStatus();
          if (active && localMt5) setMt5LocalStatus(localMt5);
        }
      } catch {
        // Ignore local MT5 bridge check error
      }

      try {
        if (isDesktopRuntime && window.insiderview?.binance?.getConfig) {
          const bCfg = await window.insiderview.binance.getConfig();
          if (active) setBinanceDesktopConfigured(Boolean(bCfg?.configured));
        }
      } catch {
        // Ignore local Binance config check error
      }

      try {
        const cs = sharedCloudSyncClient.getState();
        const token =
          (cs.refreshToken ? await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => null) : cs.token) ||
          cs.token;
        if (token) {
          const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
          const unified = await sharedCloudBrokerSyncManager.refresh({
            force: true,
            workerUrl: base,
            authToken: token,
          });
          if (active && unified) {
            setCloudSyncSnapshot(unified);
            setCloudConnections(unified.indian);
            setDeltaStatus(unified.delta);
            setCtraderStatus(unified.ctrader);
            setMt5CloudStatus(unified.mt5);
            setExnessApiStatus(unified.exnessApi ?? null);
            setBrokerPurposes(getAllSavedBrokerPurposes());
          } else {
            const [list, deltaSt, ctraderSt, mt5CloudSt, exnessSt, binanceSt] = await Promise.all([
              fetchUserBrokerConnections(base, token),
              fetchDeltaLiveStatus(base, token),
              fetchCTraderLiveStatus(base, token),
              fetchMt5CloudStatus(base, token),
              fetchExnessDirectStatus(base, token),
              fetchBinanceByoStatus({ workerUrl: base, authToken: token }),
            ]);
            if (active) {
              setCloudConnections(list);
              setDeltaStatus(deltaSt);
              setCtraderStatus(ctraderSt);
              setMt5CloudStatus(mt5CloudSt);
              setExnessApiStatus(exnessSt);
              if (binanceSt?.connected) {
                sharedCloudBrokerSyncManager.patchBinanceStatus(binanceSt);
              }
            }
          }
        }
      } catch {
        // Cloud connections optional
      }
    };
    void loadVaults();
    setBrokerPurposes(getAllSavedBrokerPurposes());
    return () => {
      active = false;
    };
  }, [tradingBrokerVaultVersion, isDesktopRuntime]);

  const countActiveFor = (b: LiveBrokerId) =>
    liveOrders.filter((o) => o.broker === b && (o.status === 'OPEN' || o.status === 'FILLED')).length;

  const formatMoney = (val: number, curr = 'USD') =>
    new Intl.NumberFormat(curr === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: curr,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(val);

  const activeAccountLabel =
    connectedTradingAccount === 'PAPER'
      ? 'Paper Trading'
      : connectedTradingAccount === 'FYERS'
        ? 'FYERS Live'
        : connectedTradingAccount === 'COINDCX'
          ? 'CoinDCX Live'
          : connectedTradingAccount === 'EXNESS'
            ? 'MetaTrader 5 Live'
            : '';

  const effectiveExnessApi = cloudSyncSnapshot?.exnessApi ?? exnessApiStatus;
  const exnessDataEnabled = Boolean(
    effectiveExnessApi?.connected &&
      (brokerPurposes.exness ?? effectiveExnessApi.connectionPurpose) !== 'trading',
  );
  const mt5DataEnabled = Boolean(
    ((mt5LocalStatus?.running && mt5LocalStatus.eaOnline) ||
      (mt5CloudStatus?.connected && mt5CloudStatus.eaOnline)) &&
      (brokerPurposes.mt5 ?? mt5CloudStatus?.connectionPurpose) !== 'trading',
  );
  const ctraderDataEnabled = Boolean(
    ctraderStatus?.connected &&
      (brokerPurposes.ctrader ?? ctraderStatus.connectionPurpose) !== 'trading',
  );

  const primaryCloudDataFeed = cloudConnections.find((c) => c.connected && c.isPrimary) ?? null;
  const activeDataFeedLabel = primaryCloudDataFeed
    ? `${primaryCloudDataFeed.shortName} (Personal NSE)`
    : exnessDataEnabled && effectiveExnessApi
      ? `Exness Direct API (${effectiveExnessApi.isDemo ? 'Demo' : 'Live'} · 24/7)`
      : mt5LocalStatus?.running && mt5LocalStatus.eaOnline && brokerPurposes.mt5 !== 'trading'
        ? `MT5 Local EA (${mt5LocalStatus.account?.server || 'Online'})`
        : mt5CloudStatus?.connected && mt5CloudStatus.eaOnline && mt5DataEnabled
          ? `MT5 Cloud EA (${mt5CloudStatus.account?.server || 'Online'})`
          : ctraderDataEnabled && ctraderStatus
            ? `cTrader (${ctraderStatus.environment.toUpperCase()})`
            : binanceDesktopConfigured || cloudSyncSnapshot?.binance?.connected
              ? 'Binance (Read-Only API)'
              : vaultSummaries.FYERS?.connected
                ? 'FYERS Personal'
                : 'Not Connected (Connect Broker)';

  const handleSetPrimaryDataFeed = async (brokerId: IndianBrokerId, brokerName: string) => {
    const cs = sharedCloudSyncClient.getState();
    if (!cs.token) {
      setDataFeedMsg('Sign in to Cloud Sync to switch your personal NSE chart data feed.');
      return;
    }
    setDataFeedBusyId(brokerId);
    setDataFeedMsg(null);
    try {
      const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
      const res = await setPrimaryBrokerAccount(base, cs.token, brokerId);
      if (res.ok) {
        const refreshed = await fetchUserBrokerConnections(base, cs.token);
        setCloudConnections(refreshed);
        await sharedCloudBrokerSyncManager
          .refresh({ force: true, workerUrl: base, authToken: cs.token })
          .catch(() => {});
        historicalDataManager.clear();
        backendClient.invalidateCache();
        const st = useAppStore.getState();
        st.setCandleLoadError(null);
        st.bumpTradingBrokerVaultVersion();
        st.bumpProviderConfigVersion();
        setDataFeedMsg(`${brokerName} set as your active personal NSE chart data feed.`);
      } else {
        setDataFeedMsg(res.error || `Could not set ${brokerName} as primary data feed.`);
      }
    } finally {
      setDataFeedBusyId(null);
    }
  };

  const filteredBrokers = useMemo(
    () =>
      filterUnifiedBrokers({
        query: searchQuery,
        filter: activeFilter,
      }),
    [searchQuery, activeFilter],
  );

  const groupedBrokers = useMemo(() => {
    const map: Record<UnifiedBrokerCategory, UnifiedBrokerCatalogItem[]> = {
      indian: [],
      crypto: [],
      forex: [],
    };
    for (const item of filteredBrokers) {
      map[item.category].push(item);
    }
    return map;
  }, [filteredBrokers]);

  const isBrokerLinked = (broker: UnifiedBrokerCatalogItem): boolean => {
    if (broker.desktopLiveBrokerId) {
      if (connectedTradingAccount === broker.desktopLiveBrokerId) return true;
      if (vaultSummaries[broker.desktopLiveBrokerId]?.connected) return true;
    }
    if (broker.id === 'coindcx' && cloudSyncSnapshot?.coindcx?.connected) {
      return true;
    }
    if (broker.id === 'delta' && deltaStatus?.connected) {
      return true;
    }
    if (broker.id === 'binance' && (binanceDesktopConfigured || cloudSyncSnapshot?.binance?.connected)) {
      return true;
    }
    if (broker.id === 'ctrader' && ctraderStatus?.connected) {
      return true;
    }
    if (broker.id === 'exness' && effectiveExnessApi?.connected) {
      return true;
    }
    if (
      broker.id === 'mt5' &&
      ((mt5LocalStatus?.running && mt5LocalStatus.eaOnline) || mt5CloudStatus?.connected)
    ) {
      return true;
    }
    if (broker.cloudIndianBrokerId) {
      const cloud = cloudConnections.find((c) => c.brokerId === broker.cloudIndianBrokerId);
      if (cloud?.connected) return true;
    }
    return false;
  };

  const handleBrokerCardAction = (broker: UnifiedBrokerCatalogItem) => {
    const alreadyLinked = isBrokerLinked(broker);
    if (!alreadyLinked) {
      const connectedCount = getConnectedBrokersSummary().count;
      if (!sharedLicenseManager.checkBrokerLimit(connectedCount).allowed) {
        useAppStore.getState().openLicenseModal('brokerLimit');
        return;
      }
    }
    if (isDesktopRuntime && broker.desktopLiveBrokerId) {
      const summary = vaultSummaries[broker.desktopLiveBrokerId];
      if (isLiveBrokerExecutionEnabled() && summary?.connected) {
        connectTradingAccount(broker.desktopLiveBrokerId);
        return;
      }
      openTradingBrokerLoginModal(broker.desktopLiveBrokerId);
      return;
    }
    openUnifiedBrokerModal(broker.id);
  };

  const handleBrokerConfigure = (e: React.MouseEvent, broker: UnifiedBrokerCatalogItem) => {
    e.stopPropagation();
    const alreadyLinked = isBrokerLinked(broker);
    if (!alreadyLinked) {
      const connectedCount = getConnectedBrokersSummary().count;
      if (!sharedLicenseManager.checkBrokerLimit(connectedCount).allowed) {
        useAppStore.getState().openLicenseModal('brokerLimit');
        return;
      }
    }
    if (isDesktopRuntime && broker.desktopLiveBrokerId) {
      openTradingBrokerLoginModal(broker.desktopLiveBrokerId);
      return;
    }
    openUnifiedBrokerModal(broker.id);
  };

  const getPrimaryTestId = (broker: UnifiedBrokerCatalogItem): string => {
    if (broker.id === 'fyers') return 'broker-connect-fyers-btn';
    if (broker.id === 'exness') return 'broker-connect-exness-btn';
    if (broker.id === 'mt5') return 'broker-connect-mt5-btn';
    if (broker.id === 'coindcx') return 'broker-login-coindcx-btn';
    return `broker-connect-${broker.id}-btn`;
  };

  const handleSubmitRequest = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = requestInput.trim();
    if (!clean) return;
    const next = saveRequestedBroker(clean);
    setRequestedList(next);
    setRequestInput('');
    setRequestAck(`Added "${clean}" to your broker priority list.`);
    const cs = sharedCloudSyncClient.getState();
    const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
    void submitBrokerIntegrationRequest(
      base,
      { brokerName: clean, platform },
      cs.token,
    ).then((res) => {
      if (res.ok && res.message) {
        setRequestAck(res.message);
      }
    });
  };

  const filterPills: Array<{ id: UnifiedBrokerFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'indian', label: 'Indian Brokers' },
    { id: 'crypto', label: 'Crypto' },
    { id: 'forex', label: 'Forex & CFDs' },
  ];

  const isPaperConnected = connectedTradingAccount === 'PAPER';
  const isNebula = appTheme === 'nebula';

  // Vela Obsidian Dark / Nebula Cosmic Indigo / Crisp Pure-White Light Modal Palette
  const modalTheme = {
    overlay: isLight ? 'rgba(15, 23, 42, 0.45)' : isNebula ? 'rgba(3, 5, 16, 0.78)' : 'rgba(3, 5, 10, 0.74)',
    bg: isLight ? '#FFFFFF' : isNebula ? '#090D1F' : '#13151B',
    surface: isLight ? '#F8FAFC' : isNebula ? '#10162E' : '#181B22',
    cardBg: isLight ? '#FFFFFF' : isNebula ? '#0C1229' : '#161920',
    cardHoverBg: isLight ? '#F8FAFC' : isNebula ? '#151D3D' : '#1D212B',
    inputBg: isLight ? '#F8FAFC' : isNebula ? '#070B1C' : '#1A1D26',
    border: isLight ? '#E2E8F0' : isNebula ? '#1B2342' : '#262A36',
    borderSubtle: isLight ? '#F1F5F9' : isNebula ? '#141B36' : '#1E222D',
    text: isLight ? '#0F172A' : isNebula ? '#E5ECFF' : '#F3F4F6',
    textSecondary: isLight ? '#475569' : isNebula ? '#BAC5E2' : '#B4BAC6',
    textMuted: isLight ? '#64748B' : isNebula ? '#7C89AC' : '#7E8696',
  };

  const modalContent = (
    <div
      data-testid="broker-hub-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Trade with your broker"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isDrilldownOpen) {
          handleCloseHub();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: modalTheme.overlay,
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: isDrilldownOpen ? 'none' : 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        data-testid="broker-connect-panel"
        style={{
          width: 'min(880px, 94vw)',
          maxHeight: 'min(700px, 88vh)',
          display: 'flex',
          flexDirection: 'column',
          background: modalTheme.bg,
          color: modalTheme.text,
          border: `1px solid ${modalTheme.border}`,
          borderRadius: 16,
          boxShadow: isLight
            ? '0 28px 80px rgba(15, 23, 42, 0.22)'
            : '0 32px 96px rgba(0, 0, 0, 0.78)',
          overflow: 'hidden',
        }}
      >
        {/* Top Bar — Exact Vela "Trade with your broker" + Rounded Search + Close [×] */}
        <div
          data-testid="bottom-panel-header"
          style={{
            padding: '18px 22px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 14,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexWrap: 'wrap' }}>
            <span
              style={{
                fontWeight: 800,
                fontSize: '18px',
                letterSpacing: '-0.02em',
                color: modalTheme.text,
                whiteSpace: 'nowrap',
              }}
            >
              {isLiveBrokerExecutionEnabled() ? 'Trade with your broker' : 'Connect your broker'}
            </span>
            {activeAccountLabel && (
              <span
                data-testid="broker-hub-active-account-badge"
                style={{
                  fontSize: '10.5px',
                  fontWeight: 700,
                  padding: '2.5px 9px',
                  borderRadius: 999,
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.36)',
                  color: isLight ? '#047857' : '#34D399',
                  whiteSpace: 'nowrap',
                }}
              >
                Active: {activeAccountLabel}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            {/* Vela Rounded Search Box */}
            <div
              style={{
                position: 'relative',
                display: 'inline-flex',
                alignItems: 'center',
                width: 'min(290px, 46vw)',
              }}
            >
              <Search
                size={14}
                color={modalTheme.textMuted}
                style={{ position: 'absolute', left: 11, pointerEvents: 'none' }}
              />
              <input
                type="text"
                data-testid="broker-hub-search-input"
                aria-label="Search brokers and exchanges"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search brokers and exchanges"
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 28px 8px 34px',
                  borderRadius: 10,
                  border: `1px solid ${modalTheme.border}`,
                  background: modalTheme.inputBg,
                  color: modalTheme.text,
                  fontSize: 12.5,
                  outline: 'none',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear broker search"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: 8,
                    background: 'transparent',
                    border: 'none',
                    color: modalTheme.textMuted,
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {connectedTradingAccount !== 'NONE' && (
              <button
                type="button"
                data-testid="broker-hub-disconnect-btn"
                title="Disconnect active trading account"
                onClick={() => disconnectTradingAccount()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: `1px solid ${modalTheme.border}`,
                  background: 'transparent',
                  color: '#FB7185',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Unplug size={12} />
                <span>Disconnect</span>
              </button>
            )}

            <button
              type="button"
              data-testid="broker-hub-close-btn"
              aria-label="Close broker modal"
              title="Close (Esc)"
              onClick={handleCloseHub}
              style={{
                background: 'transparent',
                border: 'none',
                color: modalTheme.textMuted,
                cursor: 'pointer',
                padding: 6,
                borderRadius: 8,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Web Guest Sign-In Callout Banner */}
        {isWebGuest && (
          <div
            data-testid="broker-hub-web-guest-signin-banner"
            style={{
              margin: '0 22px 12px',
              padding: '10px 14px',
              borderRadius: 10,
              border: '1px solid rgba(56, 189, 248, 0.42)',
              background: isLight ? 'rgba(56, 189, 248, 0.08)' : 'rgba(56, 189, 248, 0.11)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              flexShrink: 0,
            }}
          >
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: modalTheme.text }}>
                Sign in to connect your personal BYO broker
              </div>
              <div style={{ fontSize: 11.5, color: modalTheme.textMuted, marginTop: 2 }}>
                Broker credentials are stored in your encrypted TradingIceberg Cloud Vault and sync automatically across Web, Desktop &amp; Android.
              </div>
            </div>
            <a
              href={sharedCloudSyncClient.getWebSsoLoginUrl()}
              data-testid="broker-hub-web-signin-cta"
              style={{
                padding: '7px 14px',
                borderRadius: 8,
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

        {/* Unified Single-Tab Filter + Status Strip (Pick Data Feed / Live Trading / Both inside each broker login) */}
        <div
          data-testid="broker-hub-dual-status-strip"
          style={{
            padding: '0 22px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          {/* Category Filter Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {filterPills.map((pill) => {
              const selected = activeFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  data-testid={`broker-filter-${pill.id}`}
                  aria-pressed={selected}
                  onClick={() => setActiveFilter(pill.id)}
                  style={{
                    padding: '5px 13px',
                    borderRadius: 999,
                    border: `1px solid ${selected ? (isLight ? '#0F172A' : '#F3F4F6') : 'transparent'}`,
                    background: selected
                      ? isLight
                        ? '#0F172A'
                        : '#F3F4F6'
                      : 'transparent',
                    color: selected
                      ? isLight
                        ? '#FFFFFF'
                        : '#0F1117'
                      : modalTheme.textSecondary,
                    fontSize: 12,
                    fontWeight: selected ? 700 : 600,
                    cursor: 'pointer',
                    transition: 'all 0.12s ease',
                  }}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          {/* Independent Order Execution & Chart Data Feed Status Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              data-testid="broker-hub-exec-status-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 999,
                border: `1px solid ${modalTheme.border}`,
                background: modalTheme.surface,
                color: modalTheme.textSecondary,
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              <span style={{ color: modalTheme.textMuted }}>Execution:</span>
              <strong style={{ color: isLight ? '#047857' : '#36D6B8' }}>
                {activeAccountLabel || 'Not Selected'}
              </strong>
            </span>

            <button
              type="button"
              data-testid="broker-hub-data-status-pill"
              aria-expanded={showDataFeedsPeek}
              onClick={() => setShowDataFeedsPeek((v) => !v)}
              title="View active personal BYO chart data feeds"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 999,
                border: `1px solid ${showDataFeedsPeek ? 'rgba(56, 189, 248, 0.55)' : modalTheme.border}`,
                background: showDataFeedsPeek ? 'rgba(56, 189, 248, 0.1)' : modalTheme.surface,
                color: modalTheme.textSecondary,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Database size={11} color={isLight ? '#0369A1' : '#38BDF8'} />
              <span style={{ color: modalTheme.textMuted }}>Chart Data:</span>
              <strong style={{ color: isLight ? '#0369A1' : '#38BDF8' }}>
                {activeDataFeedLabel}
              </strong>
            </button>

            <span
              style={{
                fontSize: 11,
                color: modalTheme.textMuted,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <ShieldCheck size={13} color="#10B981" />
              <span>{UNIFIED_BROKER_CATALOG.length} Brokers</span>
            </span>
          </div>
        </div>

        {/* Scrollable Modal Body — Single Unified Broker Hub */}
        <div
          style={{
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            padding: '0 22px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {showDataFeedsPeek && (
            <div
              data-testid="broker-hub-data-feeds-view"
              style={{
                padding: '12px 14px',
                borderRadius: 12,
                border: `1px solid rgba(56, 189, 248, 0.35)`,
                background: modalTheme.surface,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 11.5, fontWeight: 800, color: modalTheme.text }}>
                  Active Chart Data Feeds · Tip: Choose Data Feed / Live Trading / Both when logging into any broker below
                </span>
                <button
                  type="button"
                  onClick={() => setShowDataFeedsPeek(false)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: modalTheme.textMuted,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Hide
                </button>
              </div>
              {dataFeedMsg && (
                <div
                  data-testid="broker-hub-data-feed-msg"
                  style={{
                    padding: '6px 10px',
                    borderRadius: 7,
                    background: 'rgba(56, 189, 248, 0.12)',
                    color: isLight ? '#0369A1' : '#38BDF8',
                    fontSize: 11.5,
                    fontWeight: 600,
                  }}
                >
                  {dataFeedMsg}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                {BUILT_IN_DATA_FEEDS.map((feed) => (
                  <div
                    key={feed.id}
                    data-testid={`data-feed-builtin-${feed.id}`}
                    style={{
                      padding: '9px 11px',
                      borderRadius: 9,
                      border: `1px solid ${modalTheme.border}`,
                      background: modalTheme.cardBg,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 800, color: modalTheme.text }}>{feed.name}</span>
                      <span style={{ fontSize: 9, fontWeight: 800, color: isLight ? '#047857' : '#34D399' }}>ACTIVE</span>
                    </div>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: feed.accentColor }}>{feed.markets}</div>
                  </div>
                ))}
                {(binanceDesktopConfigured || cloudSyncSnapshot?.binance?.connected) && (
                  <div
                    data-testid="data-feed-byo-binance"
                    style={{
                      padding: '9px 11px',
                      borderRadius: 9,
                      border: `1px solid ${modalTheme.border}`,
                      background: modalTheme.cardBg,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 800, color: modalTheme.text }}>Binance (Read-Only API)</span>
                      <span style={{ fontSize: 9, fontWeight: 800, color: isLight ? '#047857' : '#34D399' }}>ACTIVE</span>
                    </div>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: '#F0B90B' }}>Crypto Spot &amp; USD-M Futures</div>
                  </div>
                )}
                {exnessDataEnabled && (
                  <div
                    data-testid="data-feed-byo-exness"
                    style={{
                      padding: '9px 11px',
                      borderRadius: 9,
                      border: `1px solid ${modalTheme.border}`,
                      background: modalTheme.cardBg,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 800, color: modalTheme.text }}>Exness Direct API</span>
                      <span style={{ fontSize: 9, fontWeight: 800, color: isLight ? '#047857' : '#34D399' }}>ACTIVE</span>
                    </div>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: '#FFCF01' }}>24/7 Cloud Forex · Gold · Crypto CFDs</div>
                  </div>
                )}
                {mt5DataEnabled && (
                  <div
                    data-testid="data-feed-byo-mt5"
                    style={{
                      padding: '9px 11px',
                      borderRadius: 9,
                      border: `1px solid ${modalTheme.border}`,
                      background: modalTheme.cardBg,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 800, color: modalTheme.text }}>MetaTrader 5 EA</span>
                      <span style={{ fontSize: 9, fontWeight: 800, color: isLight ? '#047857' : '#34D399' }}>ACTIVE</span>
                    </div>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: '#3B82F6' }}>Forex · Gold · Indices</div>
                  </div>
                )}
                {ctraderDataEnabled && (
                  <div
                    data-testid="data-feed-byo-ctrader"
                    style={{
                      padding: '9px 11px',
                      borderRadius: 9,
                      border: `1px solid ${modalTheme.border}`,
                      background: modalTheme.cardBg,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 800, color: modalTheme.text }}>cTrader Open API</span>
                      <span style={{ fontSize: 9, fontWeight: 800, color: isLight ? '#047857' : '#34D399' }}>ACTIVE</span>
                    </div>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: '#10B981' }}>24/5 Cloud Forex &amp; CFDs</div>
                  </div>
                )}
                {!cloudConnections.some((c) => c.connected) &&
                  !binanceDesktopConfigured &&
                  !cloudSyncSnapshot?.binance?.connected &&
                  !exnessDataEnabled &&
                  !mt5DataEnabled &&
                  !ctraderDataEnabled && (
                    <div style={{ fontSize: 11.5, color: modalTheme.textMuted }}>
                      Active feeds: <strong>{getConnectedDataBrokerLabel()}</strong>. Connect any personal broker below for live market data.
                    </div>
                  )}
              </div>
              {cloudConnections.some((c) => c.connected) && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 10.5, fontWeight: 700, color: modalTheme.textMuted }}>Personal NSE Feed:</span>
                  {cloudConnections
                    .filter((c) => c.connected)
                    .map((c) => (
                      <button
                        key={c.brokerId}
                        type="button"
                        data-testid={c.isPrimary ? `data-feed-primary-badge-${c.brokerId}` : `data-feed-set-primary-${c.brokerId}`}
                        disabled={c.isPrimary || dataFeedBusyId === c.brokerId}
                        onClick={() => void handleSetPrimaryDataFeed(c.brokerId, c.shortName)}
                        style={{
                          padding: '3px 9px',
                          borderRadius: 999,
                          border: `1px solid ${c.isPrimary ? 'rgba(56, 189, 248, 0.55)' : modalTheme.border}`,
                          background: c.isPrimary ? 'rgba(56, 189, 248, 0.16)' : modalTheme.cardBg,
                          color: c.isPrimary ? (isLight ? '#0369A1' : '#38BDF8') : modalTheme.text,
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: c.isPrimary ? 'default' : 'pointer',
                        }}
                      >
                        {c.isPrimary ? `${c.shortName} · PRIMARY FEED` : `Use ${c.shortName} for Data`}
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}

          {/* Featured Paper Trading Simulator Banner — Exact Vela Banner Card */}
          <div
            data-testid="broker-card-paper"
            style={{
              padding: '14px 16px',
              borderRadius: 12,
              border: `1px solid ${isPaperConnected ? 'rgba(16, 185, 129, 0.5)' : modalTheme.border}`,
              background: isPaperConnected
                ? isLight
                  ? 'rgba(16, 185, 129, 0.06)'
                  : 'rgba(16, 185, 129, 0.08)'
                : modalTheme.surface,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: '1 1 320px' }}>
              <div
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 9,
                  background: 'linear-gradient(135deg, #2962FF, #38BDF8)',
                  color: '#FFFFFF',
                  display: 'grid',
                  placeItems: 'center',
                  fontWeight: 900,
                  fontSize: 13.5,
                  flexShrink: 0,
                }}
              >
                Pa
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 800, color: modalTheme.text }}>
                    {PAPER_TRADING_BANNER.title}
                  </span>
                  <span
                    style={{
                      fontSize: 9.5,
                      fontWeight: 800,
                      padding: '1.5px 6px',
                      borderRadius: 5,
                      background: 'rgba(16, 185, 129, 0.16)',
                      border: '1px solid rgba(16, 185, 129, 0.42)',
                      color: isLight ? '#047857' : '#10B981',
                      letterSpacing: '0.04em',
                    }}
                  >
                    LIVE
                  </span>
                  <span style={{ fontSize: 11, color: modalTheme.textMuted, fontWeight: 600 }}>
                    Equity: {formatMoney(paperAccount.equity, paperAccount.currency || 'USD')}
                    {paperPositionsCount > 0 ? ` · ${paperPositionsCount} open` : ''}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: modalTheme.textMuted, marginTop: 3 }}>
                  {PAPER_TRADING_BANNER.subtitle}
                </div>
              </div>
            </div>

            <button
              type="button"
              data-testid="broker-connect-paper-btn"
              onClick={() => connectTradingAccount('PAPER')}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: `1px solid ${isPaperConnected ? 'rgba(16, 185, 129, 0.5)' : modalTheme.border}`,
                background: isPaperConnected
                  ? isLight
                    ? 'rgba(16, 185, 129, 0.14)'
                    : 'rgba(16, 185, 129, 0.18)'
                  : modalTheme.cardHoverBg,
                color: isPaperConnected
                  ? isLight
                    ? '#047857'
                    : '#34D399'
                  : modalTheme.text,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                flexShrink: 0,
              }}
            >
              {isPaperConnected ? (
                <>
                  <CheckCircle2 size={14} />
                  <span>Connected</span>
                </>
              ) : (
                <span>{PAPER_TRADING_BANNER.ctaLabel}</span>
              )}
            </button>
          </div>

          {/* Grouped 4-Column Broker Grid (Vela card style + HeatCharting honest badges) */}
          {filteredBrokers.length === 0 ? (
            <div
              data-testid="broker-hub-empty-state"
              style={{
                padding: '32px 16px',
                textAlign: 'center',
                borderRadius: 12,
                border: `1px dashed ${modalTheme.border}`,
                color: modalTheme.textMuted,
                fontSize: 12.5,
              }}
            >
              No brokers match &ldquo;{searchQuery}&rdquo;. Try Angel One, Dhan, Zerodha, Motilal Oswal, Groww, Sahi, CoinDCX, Delta Exchange, MT5, Samco, 5paisa, Upstox, or FYERS.
            </div>
          ) : (
            BROKER_CATEGORY_META.map((cat) => {
              const items = groupedBrokers[cat.id];
              if (items.length === 0) return null;
              return (
                <section
                  key={cat.id}
                  data-testid={`broker-section-${cat.id}`}
                  style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.07em',
                      color: modalTheme.textMuted,
                    }}
                  >
                    {cat.label}
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(185px, 1fr))',
                      gap: 11,
                    }}
                  >
                    {items.map((broker) => {
                      const badge = getBrokerStatusBadge(broker, platform);
                      const linked = isBrokerLinked(broker);
                      const isActiveLive = Boolean(
                        broker.desktopLiveBrokerId && connectedTradingAccount === broker.desktopLiveBrokerId,
                      );
                      const liveOrderCount = broker.desktopLiveBrokerId
                        ? countActiveFor(broker.desktopLiveBrokerId)
                        : 0;
                      const badgeStyle = getBadgeVisual(badge, linked, isLight);
                      const cloudConn = broker.cloudIndianBrokerId
                        ? cloudConnections.find((c) => c.brokerId === broker.cloudIndianBrokerId)
                        : undefined;
                      const isRequested =
                        requestedList.includes(broker.id) || requestedList.includes(broker.name);
                      const isHovered = hoveredBrokerId === broker.id;

                      return (
                        <div
                          key={broker.id}
                          data-testid={`broker-card-${broker.id}`}
                          onMouseEnter={() => setHoveredBrokerId(broker.id)}
                          onMouseLeave={() => setHoveredBrokerId(null)}
                          onClick={() => handleBrokerCardAction(broker)}
                          style={{
                            padding: '18px 14px 14px',
                            borderRadius: 12,
                            border: `1px solid ${
                              isActiveLive
                                ? broker.accentColor
                                : isHovered
                                  ? `${broker.accentColor}88`
                                  : linked
                                    ? 'rgba(16, 185, 129, 0.45)'
                                    : modalTheme.border
                            }`,
                            background: isActiveLive
                              ? `${broker.accentColor}14`
                              : isHovered
                                ? modalTheme.cardHoverBg
                                : modalTheme.cardBg,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            textAlign: 'center',
                            gap: 6,
                            position: 'relative',
                            cursor: 'pointer',
                            transition: 'border-color 0.14s ease, background 0.14s ease, transform 0.14s ease',
                            opacity: badge === 'SOON' ? 0.88 : 1,
                          }}
                        >
                          {/* Top-left Status Badge: CONNECTED when linked; no DATA/DATA ONLY clutter on front cards */}
                          {badgeStyle && (
                            <span
                              data-testid={`broker-badge-${broker.id}`}
                              style={{
                                position: 'absolute',
                                top: 9,
                                left: 9,
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '2px 6px',
                                borderRadius: 5,
                                background: badgeStyle.bg,
                                border: `1px solid ${badgeStyle.border}`,
                                color: badgeStyle.color,
                                letterSpacing: '0.04em',
                              }}
                            >
                              {linked ? 'CONNECTED' : badgeStyle.label}
                            </span>
                          )}

                          {/* Centered Brand Vector Icon */}
                          <BrokerBrandIcon
                            brokerId={broker.id}
                            size={42}
                            style={{ marginTop: badgeStyle ? 10 : 2 }}
                          />

                          <div
                            style={{
                              fontSize: 13.5,
                              fontWeight: 800,
                              color: modalTheme.text,
                              marginTop: 4,
                              lineHeight: 1.25,
                            }}
                          >
                            {broker.name}
                          </div>

                          <div style={{ fontSize: 11, color: modalTheme.textMuted, lineHeight: 1.3 }}>
                            {linked && cloudConn?.clientLabel
                              ? `${cloudConn.clientLabel}${cloudConn.isPrimary ? ' · Primary' : ''}`
                              : liveOrderCount > 0
                                ? `${broker.apiLabel} · ${liveOrderCount} orders`
                                : broker.apiLabel}
                          </div>

                          {/* Subtle Vela Action Line / Button */}
                          <button
                            type="button"
                            data-testid={getPrimaryTestId(broker)}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleBrokerCardAction(broker);
                            }}
                            style={{
                              marginTop: 4,
                              background: 'transparent',
                              border: 'none',
                              color:
                                badge === 'SOON'
                                  ? modalTheme.textMuted
                                  : linked
                                    ? isLight
                                      ? '#047857'
                                      : '#34D399'
                                    : modalTheme.textSecondary,
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                              padding: '2px 6px',
                            }}
                          >
                            {badge === 'SOON'
                              ? isRequested
                                ? 'Priority requested ✓'
                                : 'Coming soon'
                              : isActiveLive
                                ? 'Open Live Desk'
                                : linked
                                  ? 'Manage / Switch'
                                  : broker.actionHint}
                          </button>

                          {linked &&
                            isDesktopRuntime &&
                            isLiveBrokerExecutionEnabled() &&
                            broker.desktopLiveBrokerId &&
                            Boolean(vaultSummaries[broker.desktopLiveBrokerId]?.connected) && (
                            <button
                              type="button"
                              onClick={(e) => handleBrokerConfigure(e, broker)}
                              style={{
                                background: 'transparent',
                                border: 'none',
                                color: modalTheme.textMuted,
                                fontSize: 10,
                                cursor: 'pointer',
                                padding: 0,
                                textDecoration: 'underline',
                              }}
                            >
                              Manage keys
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          )}
        </div>

        {/* Instant Docked Drawers Above Footer */}
        {showCompareTable && (
          <div
            data-testid="broker-hub-compare-table"
            style={{
              maxHeight: '250px',
              overflowY: 'auto',
              borderTop: `1px solid ${modalTheme.border}`,
              background: modalTheme.surface,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                position: 'sticky',
                top: 0,
                zIndex: 2,
                padding: '8px 18px',
                background: modalTheme.surface,
                borderBottom: `1px solid ${modalTheme.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 800, color: modalTheme.text }}>
                Compare All {UNIFIED_BROKER_CATALOG.length} Brokers — Fees, Segments &amp; APIs
              </span>
              <button
                type="button"
                aria-label="Close broker comparison"
                onClick={() => setShowCompareTable(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: modalTheme.textMuted,
                  cursor: 'pointer',
                  padding: 2,
                  display: 'inline-flex',
                }}
              >
                <X size={14} />
              </button>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${modalTheme.border}`, color: modalTheme.textMuted, textAlign: 'left' }}>
                  <th style={{ padding: '7px 14px' }}>Broker</th>
                  <th style={{ padding: '7px 10px' }}>Status</th>
                  <th style={{ padding: '7px 10px' }}>API</th>
                  <th style={{ padding: '7px 14px' }}>Brokerage / Fees</th>
                </tr>
              </thead>
              <tbody>
                {UNIFIED_BROKER_CATALOG.map((b) => {
                  const rawBadge = getBrokerStatusBadge(b, platform);
                  const badge = !isLiveBrokerExecutionEnabled() && rawBadge === 'LIVE' ? 'DATA' : rawBadge;
                  return (
                    <tr
                      key={b.id}
                      onClick={() => handleBrokerCardAction(b)}
                      style={{
                        borderBottom: `1px solid ${modalTheme.borderSubtle}`,
                        cursor: 'pointer',
                      }}
                    >
                      <td style={{ padding: '7px 14px', fontWeight: 700, color: modalTheme.text }}>{b.name}</td>
                      <td style={{ padding: '7px 10px', fontWeight: 800, color: badge === 'LIVE' ? '#36D6B8' : '#38BDF8' }}>
                        {badge}
                      </td>
                      <td style={{ padding: '7px 10px', color: modalTheme.textMuted }}>{b.apiLabel}</td>
                      <td style={{ padding: '7px 14px', color: modalTheme.textSecondary }}>
                        {b.termsAndFees.brokerageSummary}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {showRequestForm && (
          <form
            data-testid="broker-hub-request-form"
            onSubmit={handleSubmitRequest}
            style={{
              padding: '10px 18px',
              borderTop: `1px solid ${modalTheme.border}`,
              background: modalTheme.surface,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              flexShrink: 0,
            }}
          >
            <Sparkles size={14} color="#38BDF8" />
            <input
              type="text"
              data-testid="broker-hub-request-input"
              value={requestInput}
              onChange={(e) => setRequestInput(e.target.value)}
              placeholder="Enter broker or exchange name (e.g. Kotak Neo, Shoonya, Interactive Brokers)..."
              autoFocus
              style={{
                flex: '1 1 240px',
                padding: '7px 10px',
                borderRadius: 8,
                border: `1px solid ${modalTheme.border}`,
                background: modalTheme.inputBg,
                color: modalTheme.text,
                fontSize: 12,
                outline: 'none',
              }}
            />
            <button
              type="submit"
              data-testid="broker-hub-request-submit"
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: 'none',
                background: isNebula ? '#7C5CFF' : '#2962FF',
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Submit Request
            </button>
            <button
              type="button"
              aria-label="Close request broker form"
              onClick={() => setShowRequestForm(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: modalTheme.textMuted,
                cursor: 'pointer',
                padding: 3,
                display: 'inline-flex',
              }}
            >
              <X size={14} />
            </button>
            {requestAck && (
              <span style={{ fontSize: 11.5, color: '#36D6B8', fontWeight: 600, width: '100%' }}>
                {requestAck}
              </span>
            )}
          </form>
        )}

        {/* Footer Bar — Exact Vela "Browse all & compare" | "Request a broker" */}
        <div
          style={{
            padding: '12px 22px',
            borderTop: `1px solid ${modalTheme.border}`,
            background: modalTheme.bg,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 24,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            data-testid="broker-hub-compare-btn"
            aria-expanded={showCompareTable}
            onClick={() => setShowCompareTable((v) => !v)}
            style={{
              background: showCompareTable ? modalTheme.surface : 'transparent',
              border: `1px solid ${showCompareTable ? modalTheme.border : 'transparent'}`,
              borderRadius: 8,
              padding: '5px 10px',
              color: showCompareTable ? (isNebula ? '#A78BFA' : '#38BDF8') : modalTheme.textSecondary,
              fontSize: 12.5,
              fontWeight: showCompareTable ? 700 : 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Landmark size={14} />
            <span>{showCompareTable ? 'Hide comparison' : 'Browse all & compare'}</span>
          </button>

          <button
            type="button"
            data-testid="broker-hub-request-btn"
            aria-expanded={showRequestForm}
            onClick={() => {
              setShowRequestForm((v) => !v);
              setRequestAck(null);
            }}
            style={{
              background: showRequestForm ? modalTheme.surface : 'transparent',
              border: `1px solid ${showRequestForm ? modalTheme.border : 'transparent'}`,
              borderRadius: 8,
              padding: '5px 10px',
              color: showRequestForm ? (isNebula ? '#A78BFA' : '#38BDF8') : modalTheme.textSecondary,
              fontSize: 12.5,
              fontWeight: showRequestForm ? 700 : 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Send size={14} />
            <span>{showRequestForm ? 'Close request' : 'Request a broker'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};
