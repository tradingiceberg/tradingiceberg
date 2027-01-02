import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { getConnectedBrokersSummary } from '../services/byoFeedPolicy';
import { BrokerBrandIcon } from '../components/common/BrokerBrandIcon';
import { isLiveBrokerExecutionEnabled } from '../config/featureFlags';
import { sharedLicenseManager } from '../services/licenseManager';
import type { LicenseModalHint } from '../services/licensePolicy';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Landmark,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  BROKER_CATEGORY_META,
  BUILT_IN_DATA_FEEDS,
  PAPER_TRADING_BANNER,
  UNIFIED_BROKER_CATALOG,
  filterUnifiedBrokers,
  getBrokerStatusBadge,
  getUnifiedBrokerById,
  loadRequestedBrokers,
  saveRequestedBroker,
  type UnifiedBrokerBadge,
  type UnifiedBrokerCatalogItem,
  type UnifiedBrokerCategory,
  type UnifiedBrokerFilter,
  type UnifiedBrokerId,
} from '../services/trading/brokerCatalog';
import {
  setPrimaryBrokerAccount,
  submitBrokerIntegrationRequest,
  type IndianBrokerId,
  type UserBrokerConnectionItem,
} from '../services/userBrokerClient';
import {
  connectDeltaExchangeApi,
  disconnectDeltaExchangeApi,
  fetchDeltaLiveStatus,
  type DeltaEnvironment,
  type DeltaLiveStatus,
} from '../services/deltaExchangeClient';
import {
  connectCTraderOpenApi,
  disconnectCTraderOpenApi,
  fetchCTraderLiveStatus,
  requestCTraderOAuthUrl,
  selectCTraderActiveAccount,
  updateCTraderConnectionPurpose,
  type CTraderLiveStatus,
} from '../services/ctraderClient';
import type { CTraderEnvironment } from '../services/ctrader/ctraderProtocol';
import {
  invalidateCTraderChartFeedCache,
  sharedCTraderChartStream,
} from '../services/ctrader/ctraderChartStream';
import {
  fetchMt5CloudStatus,
  type Mt5CloudStatus,
} from '../services/mt5BridgeClient';
import {
  fetchExnessDirectStatus,
  type ExnessDirectStatus,
} from '../services/exnessDirectClient';
import {
  connectBinanceByoApiKey,
  disconnectBinanceByoApiKey,
  fetchBinanceByoStatus,
  type BinanceByoStatus,
} from '../services/binanceByoClient';
import { getConnectedDataBrokerLabel } from '../services/byoFeedPolicy';
import { isSimulationModeActive, setSimulationModeActive } from '../services/simulationFeedEngine';
import { sharedCloudBrokerSyncManager } from '../services/trading/cloudBrokerSyncManager';
import { Mt5BridgePanel } from '../components/layout/Mt5BridgePanel';
import { ExnessDirectApiPanel } from '../components/layout/ExnessDirectApiPanel';
import {
  BROKER_PURPOSE_OPTIONS,
  brokerPurposeAllowsTrading,
  getSavedBrokerPurpose,
  saveBrokerPurpose,
  type BrokerConnectionPurpose,
} from '../services/trading/brokerConnectionPurpose';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../services/cloudSyncClient';
import type { CoinDcxLiveStatus } from '../services/coindcxLiveClient';
import {
  authenticateNativeBiometric,
  formatIntegrityReasonLabel,
  getNativeBiometricStatus,
  getNativeDeviceIntegrityStatus,
  openNativeExternalBrowser,
  triggerMobileHaptic,
} from './mobileNativeBridge';
import { useSheetSwipeDismiss } from './useSheetSwipeDismiss';
import type { MobilePalette } from './MobileScreens';

export interface MobileBrokerHubModalProps {
  open: boolean;
  palette: MobilePalette;
  workerUrl?: string;
  authToken?: string | null;
  activeSymbol?: string;
  activeProvider?: string;
  brokerConnections: UserBrokerConnectionItem[];
  allowCoinDcxRealTrading: boolean;
  coinDcxLiveStatus: CoinDcxLiveStatus | null;
  hapticsEnabled?: boolean;
  onSelectPaperTrading?: () => void;
  onSelectIndianBroker: (brokerId: IndianBrokerId) => void;
  onPrimaryBrokerChanged?: (brokerId: IndianBrokerId) => void;
  onOpenCoinDcxConnect?: () => void;
  onOpenLicenseModal?: (hint?: LicenseModalHint | null) => void;
  onClose: () => void;
}

function getMobileBadgeColors(
  badge: UnifiedBrokerBadge,
  isConnected: boolean,
  P: MobilePalette,
): { label: string; bg: string; border: string; color: string } | null {
  if (isConnected) {
    return {
      label: 'CONNECTED',
      bg: 'rgba(16,185,129,0.16)',
      border: 'rgba(16,185,129,0.45)',
      color: P.green,
    };
  }
  if (badge === 'LIVE') {
    if (!isLiveBrokerExecutionEnabled()) {
      return null;
    }
    return {
      label: 'LIVE',
      bg: 'rgba(16,185,129,0.14)',
      border: 'rgba(16,185,129,0.4)',
      color: P.green,
    };
  }
  if (badge === 'DATA') {
    return null;
  }
  return {
    label: 'SOON',
    bg: P.surfaceAlt,
    border: P.borderStrong,
    color: P.muted,
  };
}

export const MobileBrokerHubModal: React.FC<MobileBrokerHubModalProps> = memo(({
  open,
  palette: P,
  workerUrl,
  authToken,
  activeSymbol,
  activeProvider,
  brokerConnections,
  allowCoinDcxRealTrading,
  coinDcxLiveStatus,
  hapticsEnabled = true,
  onSelectPaperTrading,
  onSelectIndianBroker,
  onPrimaryBrokerChanged,
  onOpenCoinDcxConnect,
  onOpenLicenseModal,
  onClose,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showDataFeedsPeek, setShowDataFeedsPeek] = useState(false);
  const [activeFilter, setActiveFilter] = useState<UnifiedBrokerFilter>('all');
  const [mobilePrimaryOverride, setMobilePrimaryOverride] = useState<IndianBrokerId | null>(null);
  const [mobileDataFeedBusy, setMobileDataFeedBusy] = useState<IndianBrokerId | null>(null);
  const [mobileDataFeedMsg, setMobileDataFeedMsg] = useState<string | null>(null);
  const [previewBrokerId, setPreviewBrokerId] = useState<UnifiedBrokerId | null>(null);
  const [previewTab, setPreviewTab] = useState<'connect' | 'terms'>('connect');
  const [whereOpen, setWhereOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestInput, setRequestInput] = useState('');
  const [requestedBrokers, setRequestedBrokers] = useState<string[]>(() => loadRequestedBrokers());
  const [requestAck, setRequestAck] = useState<string | null>(null);
  const [hubStatusBanner, setHubStatusBanner] = useState<string | null>(null);
  const hubBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showHubConnectedBanner = (brokerLabel: string) => {
    triggerMobileHaptic('success', hapticsEnabled);
    if (isSimulationModeActive()) {
      setSimulationModeActive(false);
    }
    setHubStatusBanner(`${brokerLabel} connected · Live market data ready.`);
    if (hubBannerTimerRef.current) clearTimeout(hubBannerTimerRef.current);
    hubBannerTimerRef.current = setTimeout(() => {
      hubBannerTimerRef.current = null;
      setHubStatusBanner(null);
    }, 4_000);
  };

  // Mobile Delta Exchange Live Connect state (enabled only when allowCoinDcxRealTrading === true)
  const initialCloudSnap = sharedCloudBrokerSyncManager.getSnapshot();
  const [deltaConnectOpen, setDeltaConnectOpen] = useState(false);
  const [deltaTab, setDeltaTab] = useState<'connect' | 'terms'>('connect');
  const [deltaWhereOpen, setDeltaWhereOpen] = useState(false);
  const [deltaStatus, setDeltaStatus] = useState<DeltaLiveStatus | null>(() => initialCloudSnap?.delta ?? null);
  const [deltaEnv, setDeltaEnv] = useState<DeltaEnvironment>('india');
  const [deltaPurpose, setDeltaPurpose] = useState<BrokerConnectionPurpose>(() =>
    getSavedBrokerPurpose('delta', 'both'),
  );
  const [deltaApiKey, setDeltaApiKey] = useState('');
  const [deltaApiSecret, setDeltaApiSecret] = useState('');
  const [showDeltaApiKey, setShowDeltaApiKey] = useState(false);
  const [showDeltaApiSecret, setShowDeltaApiSecret] = useState(false);
  const [deltaLeverage, setDeltaLeverage] = useState('5');
  const [deltaBusy, setDeltaBusy] = useState(false);
  const [deltaFeedback, setDeltaFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const deltaMutationEpochRef = useRef(0);

  // Mobile cTrader Open API v2 Connect state (24/7 Cloud Forex/Gold/Indices — works even when laptop is off)
  const [ctraderConnectOpen, setCtraderConnectOpen] = useState(false);
  const [ctraderTab, setCtraderTab] = useState<'connect' | 'terms'>('connect');
  const [ctraderStatus, setCtraderStatus] = useState<CTraderLiveStatus | null>(() => initialCloudSnap?.ctrader ?? null);
  const [ctraderEnv, setCtraderEnv] = useState<CTraderEnvironment>('demo');
  const [ctraderPurpose, setCtraderPurpose] = useState<BrokerConnectionPurpose>(() =>
    getSavedBrokerPurpose('ctrader', allowCoinDcxRealTrading ? 'both' : 'data'),
  );
  const [ctraderAuthCode, setCtraderAuthCode] = useState('');
  const [ctraderByokOpen, setCtraderByokOpen] = useState(false);
  const [ctraderClientId, setCtraderClientId] = useState('');
  const [ctraderClientSecret, setCtraderClientSecret] = useState('');
  const [ctraderDirectToken, setCtraderDirectToken] = useState('');
  const [ctraderBusy, setCtraderBusy] = useState(false);
  const [ctraderFeedback, setCtraderFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [exnessConnectOpen, setExnessConnectOpen] = useState(false);
  const [mt5ConnectOpen, setMt5ConnectOpen] = useState(false);
  const [mt5Status, setMt5Status] = useState<Mt5CloudStatus | null>(() => initialCloudSnap?.mt5 ?? null);
  const [exnessApiStatus, setExnessApiStatus] = useState<ExnessDirectStatus | null>(
    () => initialCloudSnap?.exnessApi ?? null,
  );
  const [mt5Purpose, setMt5Purpose] = useState<BrokerConnectionPurpose>(() =>
    getSavedBrokerPurpose('mt5', allowCoinDcxRealTrading ? 'both' : 'data'),
  );
  const [exnessPurpose, setExnessPurpose] = useState<BrokerConnectionPurpose>(() =>
    getSavedBrokerPurpose('exness', allowCoinDcxRealTrading ? 'both' : 'data'),
  );
  // Mobile Binance Personal Read-Only API Key (allowed on both Direct APK & Google Play since Read-Only Market Data)
  const [binanceConnectOpen, setBinanceConnectOpen] = useState(false);
  const [binanceTab, setBinanceTab] = useState<'connect' | 'terms'>('connect');
  const [binanceWhereOpen, setBinanceWhereOpen] = useState(false);
  const [binanceShowKey, setBinanceShowKey] = useState(false);
  const [binanceStatus, setBinanceStatus] = useState<BinanceByoStatus | null>(() => initialCloudSnap?.binance ?? null);
  const [binanceApiKeyInput, setBinanceApiKeyInput] = useState('');
  const [binanceBusy, setBinanceBusy] = useState(false);
  const [binanceFeedback, setBinanceFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const binanceMutationEpochRef = useRef(0);

  const resolveFreshWorkerContext = async (): Promise<{ baseUrl: string; token: string | null }> => {
    const cs = sharedCloudSyncClient.getState();
    const baseUrl = (workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
    const freshToken =
      cs.token || cs.refreshToken
        ? await sharedCloudSyncClient.ensureFreshAccessToken()
        : authToken ?? null;
    return {
      baseUrl,
      token: freshToken ?? authToken ?? cs.token ?? null,
    };
  };

  const sheetSwipe = useSheetSwipeDismiss(
    () => onClose(),
    {
      resetKey: `mobile-broker-hub:${open}:${previewBrokerId ?? (binanceConnectOpen ? 'binance' : exnessConnectOpen ? 'exness' : mt5ConnectOpen ? 'mt5' : ctraderConnectOpen ? 'ctrader' : deltaConnectOpen ? 'delta' : 'root')}`,
      onWillDismiss: () => triggerMobileHaptic('light', hapticsEnabled),
    },
  );

  // Reset sub-sheet UI state ONLY when the modal opens (never on background JWT authToken refreshes!)
  useEffect(() => {
    if (!open) return;
    setPreviewBrokerId(null);
    setPreviewTab('connect');
    setWhereOpen(false);
    setDeltaConnectOpen(false);
    setDeltaTab('connect');
    setDeltaWhereOpen(false);
    setDeltaApiKey('');
    setDeltaApiSecret('');
    setShowDeltaApiKey(false);
    setShowDeltaApiSecret(false);
    setDeltaFeedback(null);
    setCtraderConnectOpen(false);
    setCtraderTab('connect');
    setCtraderAuthCode('');
    setCtraderClientId('');
    setCtraderClientSecret('');
    setCtraderDirectToken('');
    setCtraderByokOpen(false);
    setCtraderFeedback(null);
    setExnessConnectOpen(false);
    setMt5ConnectOpen(false);
    setBinanceConnectOpen(false);
    setBinanceTab('connect');
    setBinanceWhereOpen(false);
    setBinanceShowKey(false);
    setBinanceApiKeyInput('');
    setBinanceFeedback(null);
    setCompareOpen(false);
    setRequestOpen(false);
    setRequestAck(null);
    setHubStatusBanner(null);
    if (hubBannerTimerRef.current) {
      clearTimeout(hubBannerTimerRef.current);
      hubBannerTimerRef.current = null;
    }
    setShowDataFeedsPeek(false);
    setMobilePrimaryOverride(null);
    setMobileDataFeedMsg(null);
    // Seed immediately from cached Cloud Broker Sync snapshot for zero offline/cold flicker
    const snap = sharedCloudBrokerSyncManager.getSnapshot();
    if (snap) {
      if (allowCoinDcxRealTrading && snap.delta) setDeltaStatus(snap.delta);
      if (snap.ctrader) setCtraderStatus(snap.ctrader);
      if (snap.mt5) setMt5Status(snap.mt5);
      if (snap.exnessApi) setExnessApiStatus(snap.exnessApi);
      if (snap.binance) setBinanceStatus(snap.binance);
    }
  }, [open, allowCoinDcxRealTrading]);

  // Live-subscribe to Cloud Broker Sync snapshots while Hub is open so sub-sheet connects
  // (Exness, cTrader, Delta, Binance, MT5) reflect CONNECTED immediately without a stale flash!
  useEffect(() => {
    if (!open) return;
    const unsub = sharedCloudBrokerSyncManager.subscribe((snap) => {
      if (!snap) return;
      if (allowCoinDcxRealTrading && snap.delta) setDeltaStatus(snap.delta);
      if (snap.ctrader) setCtraderStatus(snap.ctrader);
      if (snap.mt5) setMt5Status(snap.mt5);
      if (snap.exnessApi) setExnessApiStatus(snap.exnessApi);
      if (snap.binance) setBinanceStatus(snap.binance);
    });
    return () => {
      unsub();
      if (hubBannerTimerRef.current) {
        clearTimeout(hubBannerTimerRef.current);
        hubBannerTimerRef.current = null;
      }
    };
  }, [open, allowCoinDcxRealTrading]);

  // Listen for Spotware cTrader OAuth callback postMessage on Mobile Web (strict Worker origin check)
  useEffect(() => {
    if (!open || !ctraderConnectOpen) return;
    const onMsg = (ev: MessageEvent) => {
      const cs = sharedCloudSyncClient.getState();
      let expectedOrigin = '';
      try {
        expectedOrigin = new URL((workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim()).origin;
      } catch {
        expectedOrigin = '';
      }
      if (!expectedOrigin || ev.origin !== expectedOrigin) return;
      const data = ev.data as { type?: string; code?: string } | null;
      if (data && data.type === 'insiderview:ctrader-oauth-code' && typeof data.code === 'string' && data.code.trim()) {
        setCtraderAuthCode(data.code.trim());
        setCtraderFeedback({
          ok: true,
          text: 'cTrader authorization code received! Tap "Connect cTrader Open API" to finish.',
        });
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [open, ctraderConnectOpen, workerUrl]);

  // Hydrate fresh cloud broker statuses when Hub opens or workerUrl changes (independent of volatile authToken)
  useEffect(() => {
    if (!open) return;
    let active = true;
    const hydrateDeltaEpoch = deltaMutationEpochRef.current;
    const hydrateBinanceEpoch = binanceMutationEpochRef.current;
    void resolveFreshWorkerContext().then(async ({ baseUrl, token }) => {
      if (!active || !baseUrl || !token) return;
      const unified = await sharedCloudBrokerSyncManager.refresh({
        force: true,
        workerUrl: baseUrl,
        authToken: token,
      });
      if (!active) return;
      if (unified) {
        if (allowCoinDcxRealTrading && unified.delta && deltaMutationEpochRef.current === hydrateDeltaEpoch) {
          setDeltaStatus(unified.delta);
          if (unified.delta.environment) setDeltaEnv(unified.delta.environment);
          if (unified.delta.defaultLeverage) setDeltaLeverage(String(unified.delta.defaultLeverage));
        }
        if (unified.ctrader) {
          setCtraderStatus(unified.ctrader);
          if (unified.ctrader.environment) setCtraderEnv(unified.ctrader.environment);
          const ctPurp = unified.purposes?.ctrader ?? unified.ctrader.connectionPurpose;
          if (unified.ctrader.connected && ctPurp) {
            setCtraderPurpose(allowCoinDcxRealTrading ? ctPurp : 'data');
          }
        }
        if (unified.mt5) {
          setMt5Status(unified.mt5);
          const m5Purp = unified.purposes?.mt5 ?? unified.mt5.connectionPurpose;
          if (unified.mt5.connected && m5Purp) {
            setMt5Purpose(allowCoinDcxRealTrading ? m5Purp : 'data');
          }
        }
        if (unified.exnessApi) {
          setExnessApiStatus(unified.exnessApi);
          const exPurp = unified.purposes?.exness ?? unified.exnessApi.connectionPurpose;
          if (unified.exnessApi.connected && exPurp) {
            setExnessPurpose(allowCoinDcxRealTrading ? exPurp : 'data');
          }
        }
        if (unified.binance && binanceMutationEpochRef.current === hydrateBinanceEpoch) {
          setBinanceStatus(unified.binance);
        }
        return;
      }
      const [deltaSt, ctraderSt, mt5St, exnessSt, binanceSt] = await Promise.all([
        allowCoinDcxRealTrading ? fetchDeltaLiveStatus(baseUrl, token) : Promise.resolve(null),
        fetchCTraderLiveStatus(baseUrl, token),
        fetchMt5CloudStatus(baseUrl, token),
        fetchExnessDirectStatus(baseUrl, token),
        fetchBinanceByoStatus({ workerUrl: baseUrl, authToken: token }),
      ]);
      if (!active) return;
      if (binanceSt && binanceMutationEpochRef.current === hydrateBinanceEpoch) setBinanceStatus(binanceSt);
      if (deltaSt && deltaMutationEpochRef.current === hydrateDeltaEpoch) {
        setDeltaStatus(deltaSt);
        if (deltaSt.environment) setDeltaEnv(deltaSt.environment);
        if (deltaSt.defaultLeverage) setDeltaLeverage(String(deltaSt.defaultLeverage));
      }
      if (ctraderSt) {
        setCtraderStatus(ctraderSt);
        if (ctraderSt.environment) setCtraderEnv(ctraderSt.environment);
        if (ctraderSt.connected && ctraderSt.connectionPurpose) {
          setCtraderPurpose(allowCoinDcxRealTrading ? ctraderSt.connectionPurpose : 'data');
        }
      }
      if (mt5St) {
        setMt5Status(mt5St);
        if (mt5St.connected && mt5St.connectionPurpose) {
          setMt5Purpose(allowCoinDcxRealTrading ? mt5St.connectionPurpose : 'data');
        }
      }
      if (exnessSt) {
        setExnessApiStatus(exnessSt);
        if (exnessSt.connected && exnessSt.connectionPurpose) {
          setExnessPurpose(allowCoinDcxRealTrading ? exnessSt.connectionPurpose : 'data');
        }
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, allowCoinDcxRealTrading, workerUrl]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (binanceConnectOpen) setBinanceConnectOpen(false);
        else if (exnessConnectOpen) setExnessConnectOpen(false);
        else if (mt5ConnectOpen) setMt5ConnectOpen(false);
        else if (ctraderConnectOpen) setCtraderConnectOpen(false);
        else if (deltaConnectOpen) setDeltaConnectOpen(false);
        else if (previewBrokerId) setPreviewBrokerId(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, binanceConnectOpen, exnessConnectOpen, mt5ConnectOpen, ctraderConnectOpen, deltaConnectOpen, previewBrokerId, onClose]);

  const filteredBrokers = useMemo(
    () =>
      filterUnifiedBrokers({
        query: searchQuery,
        filter: activeFilter,
        activeSymbol,
        activeProvider,
      }),
    [searchQuery, activeFilter, activeSymbol, activeProvider],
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

  if (!open) return null;

  const previewBroker = getUnifiedBrokerById(previewBrokerId);
  const deltaMeta = getUnifiedBrokerById('delta');
  const binanceMeta = getUnifiedBrokerById('binance');
  const ctraderMeta = getUnifiedBrokerById('ctrader');
  const exnessMeta = getUnifiedBrokerById('exness');
  const mt5Meta = getUnifiedBrokerById('mt5');

  const isBrokerConnected = (broker: UnifiedBrokerCatalogItem): boolean => {
    if (broker.id === 'coindcx') {
      return Boolean(allowCoinDcxRealTrading && coinDcxLiveStatus?.connected);
    }
    if (broker.id === 'delta') {
      return Boolean(allowCoinDcxRealTrading && deltaStatus?.connected);
    }
    if (broker.id === 'binance') {
      return Boolean(binanceStatus?.connected);
    }
    if (broker.id === 'ctrader') {
      return Boolean(ctraderStatus?.connected);
    }
    if (broker.id === 'exness') {
      return Boolean(exnessApiStatus?.connected);
    }
    if (broker.id === 'mt5') {
      return Boolean(mt5Status?.connected);
    }
    if (broker.cloudIndianBrokerId) {
      return Boolean(brokerConnections.find((c) => c.brokerId === broker.cloudIndianBrokerId)?.connected);
    }
    return false;
  };

  const handleCardTap = (broker: UnifiedBrokerCatalogItem) => {
    triggerMobileHaptic('light', hapticsEnabled);
    const badge = getBrokerStatusBadge(broker, 'mobile', { allowCoinDcxRealTrading });

    // C5: Enforce maxBrokers cap (all 16 supported brokers unlocked across Free, Lite & Pro) while always allowing reconnects!
    const alreadyConnected = isBrokerConnected(broker);
    const isConnectable =
      broker.id === 'binance' ||
      (broker.id === 'coindcx' && badge === 'LIVE' && Boolean(onOpenCoinDcxConnect)) ||
      (broker.id === 'delta' && badge === 'LIVE' && allowCoinDcxRealTrading) ||
      ((broker.id === 'ctrader' || broker.id === 'exness' || broker.id === 'mt5') && (badge === 'LIVE' || badge === 'DATA')) ||
      (Boolean(broker.cloudIndianBrokerId) && (badge === 'DATA' || badge === 'LIVE'));
    if (isConnectable && !alreadyConnected) {
      const connectedCount = getConnectedBrokersSummary().count;
      const limit = sharedLicenseManager.checkBrokerLimit(connectedCount);
      if (!limit.allowed) {
        setPreviewBrokerId(null);
        if (onOpenLicenseModal) {
          onClose();
          onOpenLicenseModal('brokerLimit');
          return;
        }
        setRequestAck(
          `Connected broker limit reached (${connectedCount}/${limit.maxAllowed} on current plan). Disconnect an existing broker to add a new one.`,
        );
        return;
      }
    }

    if (broker.id === 'coindcx' && badge === 'LIVE' && onOpenCoinDcxConnect) {
      onClose();
      onOpenCoinDcxConnect();
      return;
    }
    if (broker.id === 'delta' && badge === 'LIVE' && allowCoinDcxRealTrading) {
      setDeltaConnectOpen(true);
      setDeltaTab('connect');
      setDeltaWhereOpen(false);
      setDeltaFeedback(null);
      return;
    }
    if (broker.id === 'binance') {
      setBinanceConnectOpen(true);
      setBinanceFeedback(null);
      return;
    }
    if (broker.id === 'ctrader' && (badge === 'LIVE' || badge === 'DATA')) {
      setCtraderConnectOpen(true);
      setCtraderTab('connect');
      setCtraderFeedback(null);
      return;
    }
    if (broker.id === 'exness' && (badge === 'LIVE' || badge === 'DATA')) {
      setExnessConnectOpen(true);
      return;
    }
    if (broker.id === 'mt5' && (badge === 'LIVE' || badge === 'DATA')) {
      setMt5ConnectOpen(true);
      return;
    }
    if (broker.cloudIndianBrokerId && (badge === 'DATA' || badge === 'LIVE')) {
      onClose();
      onSelectIndianBroker(broker.cloudIndianBrokerId);
      return;
    }
    // SOON / Play-restricted broker -> open honest Vela preview card
    setPreviewBrokerId(broker.id);
    setPreviewTab('connect');
    setWhereOpen(false);
  };

  const handleDeltaConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowCoinDcxRealTrading || deltaBusy) return;
    const cleanKey = deltaApiKey.trim();
    const cleanSecret = deltaApiSecret.trim();
    if (!cleanKey || !cleanSecret) {
      setDeltaFeedback({ ok: false, text: 'Enter both Delta Exchange API Key and API Secret.' });
      return;
    }
    setDeltaBusy(true);
    setDeltaFeedback(null);
    try {
      // Tier-2 Device Integrity Gate (block live API credential vaulting on rooted/hooked/debugged devices)
      const integrity = await getNativeDeviceIntegrityStatus();
      if (integrity && (!integrity.ok || integrity.liveTradingBlocked)) {
        const why = (integrity.reasons || []).map(formatIntegrityReasonLabel).join(', ') || 'device integrity check failed';
        setDeltaFeedback({ ok: false, text: `Live trading blocked on this device (${why}).` });
        return;
      }
      // Tier-1 Biometric / Device PIN confirmation
      const bioStatus = await getNativeBiometricStatus();
      if (bioStatus?.available) {
        const bioRes = await authenticateNativeBiometric({
          title: 'Confirm Delta Exchange API Connection',
          subtitle: 'Verify your identity to store encrypted live API keys.',
        });
        if (!bioRes.authenticated) {
          setDeltaFeedback({ ok: false, text: bioRes.errorMessage || 'Biometric verification cancelled.' });
          return;
        }
      }
      const { baseUrl, token } = await resolveFreshWorkerContext();
      if (!token) {
        setDeltaFeedback({ ok: false, text: 'Sign in to TradingIceberg Cloud Sync first to store Delta API keys.' });
        return;
      }
      const levNum = Math.min(100, Math.max(1, Math.round(Number(deltaLeverage) || 5)));
      const res = await connectDeltaExchangeApi(baseUrl, token, {
        apiKey: cleanKey,
        apiSecret: cleanSecret,
        environment: deltaEnv,
        defaultLeverage: levNum,
        connectionPurpose: deltaPurpose,
      });
      if (!res.ok) {
        setDeltaFeedback({ ok: false, text: res.error || 'Delta Exchange API verification failed.' });
        return;
      }
      deltaMutationEpochRef.current += 1;
      if (res.status) setDeltaStatus(res.status);
      void sharedCloudBrokerSyncManager.syncBrokerPurpose('delta', deltaPurpose, {
        workerUrl: baseUrl,
        authToken: token,
      });
      await sharedCloudBrokerSyncManager
        .refresh({
          force: true,
          workerUrl: baseUrl,
          authToken: token,
        })
        .catch(() => {});
      setDeltaApiKey('');
      setDeltaApiSecret('');
      setDeltaConnectOpen(false);
      showHubConnectedBanner('Delta Exchange');
    } finally {
      setDeltaBusy(false);
    }
  };

  const handleDeltaDisconnect = async () => {
    if (deltaBusy) return;
    setDeltaBusy(true);
    setDeltaFeedback(null);
    try {
      const bioStatus = await getNativeBiometricStatus();
      if (bioStatus?.available) {
        const bioRes = await authenticateNativeBiometric({
          title: 'Disconnect Delta Exchange API',
          subtitle: 'Verify your identity to wipe encrypted live API keys.',
        });
        if (!bioRes.authenticated) {
          setDeltaFeedback({ ok: false, text: bioRes.errorMessage || 'Biometric verification cancelled.' });
          return;
        }
      }
      const { baseUrl, token } = await resolveFreshWorkerContext();
      if (!token) return;
      const res = await disconnectDeltaExchangeApi(baseUrl, token);
      if (res.ok) {
        deltaMutationEpochRef.current += 1;
        setDeltaStatus(null);
        void sharedCloudBrokerSyncManager.refresh({
          force: true,
          workerUrl: baseUrl,
          authToken: token,
        });
        setDeltaFeedback({ ok: true, text: 'Delta Exchange API keys wiped from cloud vault.' });
      } else {
        setDeltaFeedback({ ok: false, text: res.error || 'Disconnect failed.' });
      }
    } finally {
      setDeltaBusy(false);
    }
  };

  const syncBrokerRequestToCloud = (brokerName: string) => {
    void resolveFreshWorkerContext().then(({ baseUrl, token }) => {
      if (!baseUrl) return;
      void submitBrokerIntegrationRequest(
        baseUrl,
        { brokerName, platform: 'mobile' },
        token,
      ).then((res) => {
        if (res.ok && res.message) {
          setRequestAck(res.message);
        }
      });
    });
  };

  const handleVoteBroker = (id: string, label: string) => {
    const next = saveRequestedBroker(id);
    setRequestedBrokers(next);
    setRequestAck(`${label} added to priority roadmap.`);
    syncBrokerRequestToCloud(label);
  };

  const handleCustomRequest = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = requestInput.trim();
    if (!clean) return;
    const next = saveRequestedBroker(clean);
    setRequestedBrokers(next);
    setRequestInput('');
    setRequestAck(`Requested "${clean}" for upcoming integration.`);
    syncBrokerRequestToCloud(clean);
  };

  const pills: Array<{ id: UnifiedBrokerFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'indian', label: 'Indian' },
    { id: 'crypto', label: 'Crypto' },
    { id: 'forex', label: 'Forex & CFDs' },
  ];

  return (
    <div
      data-testid="mobile-broker-hub-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Trade with your broker"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 98,
        backgroundColor: 'rgba(2, 6, 15, 0.78)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        className="iv-sheet-enter"
        onClick={(e) => e.stopPropagation()}
        {...sheetSwipe.containerTouchHandlers}
        style={{
          width: '100%',
          maxWidth: 520,
          maxHeight: '90dvh',
          backgroundColor: P.surface,
          borderTop: `1px solid ${P.borderStrong}`,
          borderRadius: '18px 18px 0 0',
          padding: '6px 14px calc(18px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          overflow: 'hidden',
          boxShadow: '0 -18px 46px rgba(0,0,0,0.6)',
          ...sheetSwipe.dragStyle,
        }}
      >
        {/* Drag Handle */}
        <div
          {...sheetSwipe.handleTouchHandlers}
          style={{ padding: '4px 0 2px', cursor: 'grab', touchAction: 'none', flexShrink: 0 }}
        >
          <div
            aria-hidden="true"
            style={{
              width: 38,
              height: 4,
              borderRadius: 999,
              backgroundColor: P.borderStrong,
              margin: '0 auto',
            }}
          />
        </div>

        {/* Inline Mobile cTrader Open API Connect View (24/7 Cloud Forex/Gold/CFDs) */}
        {ctraderConnectOpen && ctraderMeta ? (
          <div
            data-testid="mobile-ctrader-connect-view"
            style={{ display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto', flex: 1 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-ctrader-back-btn"
                  aria-label="Back to brokers"
                  onClick={() => setCtraderConnectOpen(false)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
                <BrokerBrandIcon brokerId={ctraderMeta.id} size={34} />
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>{ctraderMeta.name}</div>
                  <div style={{ fontSize: 10.5, color: P.muted }}>{ctraderMeta.apiLabel} · 24/7 Cloud</div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={onClose}
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 4,
                padding: 3,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              {(['connect', 'terms'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setCtraderTab(t)}
                  style={{
                    padding: '7px 8px',
                    borderRadius: 8,
                    border: 'none',
                    backgroundColor: ctraderTab === t ? P.surfaceAlt : 'transparent',
                    color: ctraderTab === t ? P.textStrong : P.muted,
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  {t === 'connect' ? 'Connect' : 'Terms & Fees'}
                </button>
              ))}
            </div>

            {ctraderTab === 'terms' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, color: P.text }}>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Spreads &amp; Execution
                  </div>
                  <div>{ctraderMeta.termsAndFees.brokerageSummary}</div>
                </div>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    24/7 Cloud Session
                  </div>
                  <div>{ctraderMeta.termsAndFees.sessionPolicy}</div>
                </div>
                <div
                  style={{
                    padding: 11,
                    borderRadius: 10,
                    backgroundColor: 'rgba(245,158,11,0.12)',
                    border: '1px solid rgba(245,158,11,0.35)',
                    color: '#FCD34D',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  {ctraderMeta.termsAndFees.riskNotice}
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {ctraderStatus?.connected && (
                  <div
                    style={{
                      padding: '9px 10px',
                      borderRadius: 10,
                      backgroundColor: 'rgba(16,185,129,0.12)',
                      border: '1px solid rgba(16,185,129,0.4)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 800, color: P.green }}>
                        <CheckCircle2 size={14} />
                        <span>{ctraderStatus.maskedLabel || 'cTrader Connected'}</span>
                      </div>
                      <button
                        type="button"
                        disabled={ctraderBusy}
                        onClick={async () => {
                          setCtraderBusy(true);
                          try {
                            const { baseUrl, token } = await resolveFreshWorkerContext();
                            if (!token) return;
                            const res = await disconnectCTraderOpenApi(baseUrl, token);
                            if (res.ok) {
                              setCtraderStatus(null);
                              invalidateCTraderChartFeedCache();
                              sharedCTraderChartStream.stopAll();
                              void sharedCloudBrokerSyncManager.refresh({
                                force: true,
                                workerUrl: baseUrl,
                                authToken: token,
                              });
                            }
                            setCtraderFeedback({ ok: res.ok, text: res.ok ? 'cTrader session wiped.' : res.error || 'Disconnect failed.' });
                          } finally {
                            setCtraderBusy(false);
                          }
                        }}
                        style={{
                          padding: '4px 8px',
                          borderRadius: 6,
                          border: '1px solid rgba(239,68,68,0.4)',
                          backgroundColor: 'rgba(239,68,68,0.12)',
                          color: P.red,
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Wipe
                      </button>
                    </div>
                    {ctraderStatus.accounts.length > 0 && (
                      <select
                        disabled={ctraderBusy}
                        value={String(ctraderStatus.selectedAccountId ?? '')}
                        onChange={async (e) => {
                          const accId = Number(e.target.value);
                          if (!accId) return;
                          setCtraderBusy(true);
                          try {
                            const { baseUrl, token } = await resolveFreshWorkerContext();
                            if (!token) return;
                            const res = await selectCTraderActiveAccount(baseUrl, token, accId);
                            if (res.status) setCtraderStatus(res.status);
                            setCtraderFeedback({ ok: res.ok, text: res.ok ? res.message || 'Account switched.' : res.error || 'Switch failed.' });
                          } finally {
                            setCtraderBusy(false);
                          }
                        }}
                        style={{
                          padding: '8px 9px',
                          borderRadius: 8,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.inputBg,
                          color: P.textStrong,
                          fontSize: 12,
                        }}
                      >
                        {ctraderStatus.accounts.map((acc) => (
                          <option key={acc.ctidTraderAccountId} value={String(acc.ctidTraderAccountId)}>
                            [{acc.isLive ? 'LIVE' : 'DEMO'}] {acc.brokerTitleShort} #{acc.traderLogin ?? acc.ctidTraderAccountId}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                {/* Connection Purpose Selector (Data Feed / Live Trading / Both) */}
                <div
                  data-testid="mobile-ctrader-purpose-selector"
                  style={{
                    padding: '8px 9px',
                    borderRadius: 9,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 10.5, fontWeight: 800, color: P.textStrong }}>Use cTrader for</span>
                    <span style={{ fontSize: 10, fontWeight: 700, color: ctraderMeta.accentColor }}>
                      {BROKER_PURPOSE_OPTIONS.find((o) => o.id === (allowCoinDcxRealTrading && isLiveBrokerExecutionEnabled() ? ctraderPurpose : 'data'))?.shortLabel}
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
                    {BROKER_PURPOSE_OPTIONS.map((opt) => {
                      const lockedByPlay = (!allowCoinDcxRealTrading || !isLiveBrokerExecutionEnabled()) && opt.id !== 'data';
                      const effective = allowCoinDcxRealTrading && isLiveBrokerExecutionEnabled() ? ctraderPurpose : 'data';
                      const active = effective === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`mobile-ctrader-purpose-${opt.id}`}
                          disabled={ctraderBusy || lockedByPlay}
                          onClick={async () => {
                            setCtraderPurpose(opt.id);
                            saveBrokerPurpose('ctrader', opt.id);
                            if (ctraderStatus?.connected) {
                              setCtraderBusy(true);
                              try {
                                const { baseUrl, token } = await resolveFreshWorkerContext();
                                if (!token) return;
                                const res = await updateCTraderConnectionPurpose(baseUrl, token, opt.id);
                                if (res.status) {
                                  setCtraderStatus(res.status);
                                  void sharedCloudBrokerSyncManager.syncBrokerPurpose('ctrader', opt.id, {
                                    workerUrl: baseUrl,
                                    authToken: token,
                                  });
                                }
                                setCtraderFeedback({
                                  ok: res.ok,
                                  text: res.ok ? res.message || 'Mode updated.' : res.error || 'Mode update failed.',
                                });
                              } finally {
                                setCtraderBusy(false);
                              }
                            }
                          }}
                          style={{
                            padding: '6px 5px',
                            borderRadius: 7,
                            border: `1px solid ${active ? ctraderMeta.accentColor : P.borderStrong}`,
                            backgroundColor: active ? `${ctraderMeta.accentColor}22` : 'transparent',
                            color: active ? P.textStrong : P.muted,
                            fontSize: 10.5,
                            fontWeight: active ? 800 : 600,
                            opacity: lockedByPlay ? 0.4 : 1,
                            cursor: lockedByPlay ? 'not-allowed' : 'pointer',
                          }}
                        >
                          {opt.label}
                          {lockedByPlay && (
                            <span style={{ marginLeft: 3, fontSize: 8.5, fontWeight: 800, color: '#F59E0B' }}>
                              SOON
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  {(['demo', 'live'] as const).map((envOpt) => (
                    <button
                      key={envOpt}
                      type="button"
                      onClick={() => setCtraderEnv(envOpt)}
                      style={{
                        padding: '7px 8px',
                        borderRadius: 8,
                        border: `1px solid ${ctraderEnv === envOpt ? ctraderMeta.accentColor : P.borderStrong}`,
                        backgroundColor: ctraderEnv === envOpt ? `${ctraderMeta.accentColor}22` : P.inputBg,
                        color: P.textStrong,
                        fontSize: 11.5,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      {envOpt === 'demo' ? 'Demo Account' : 'Live Account'}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  data-testid="mobile-ctrader-oauth-btn"
                  disabled={ctraderBusy}
                  onClick={async () => {
                    setCtraderBusy(true);
                    setCtraderFeedback(null);
                    try {
                      const { baseUrl, token } = await resolveFreshWorkerContext();
                      if (!token) {
                        setCtraderFeedback({ ok: false, text: 'Sign in to Cloud Sync first.' });
                        return;
                      }
                      const effectivePurpose: BrokerConnectionPurpose = allowCoinDcxRealTrading ? ctraderPurpose : 'data';
                      const res = await requestCTraderOAuthUrl(baseUrl, token, {
                        ...(ctraderClientId.trim() ? { clientId: ctraderClientId.trim() } : {}),
                        scope: effectivePurpose === 'data' ? 'accounts' : 'trading',
                      });
                      if (!res.ok || !res.loginUrl) {
                        setCtraderByokOpen(true);
                        setCtraderFeedback({ ok: false, text: res.error || 'Could not start cTrader OAuth.' });
                        return;
                      }
                      await openNativeExternalBrowser(res.loginUrl);
                      setCtraderFeedback({ ok: true, text: 'Approve cTrader ID in browser, then paste the code below.' });
                    } finally {
                      setCtraderBusy(false);
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 9,
                    border: `1px solid ${ctraderMeta.accentColor}`,
                    backgroundColor: `${ctraderMeta.accentColor}22`,
                    color: P.green,
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                  }}
                >
                  <ExternalLink size={14} />
                  <span>Sign in with cTrader ID (OAuth)</span>
                </button>

                <input
                  type="text"
                  autoComplete="off"
                  data-testid="mobile-ctrader-code-input"
                  placeholder="Paste authorization code or redirect URL"
                  value={ctraderAuthCode}
                  onChange={(e) => setCtraderAuthCode(e.target.value)}
                  style={{
                    padding: '9px 10px',
                    borderRadius: 9,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    fontSize: 12.5,
                  }}
                />

                <button
                  type="button"
                  onClick={() => setCtraderByokOpen((v) => !v)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    fontSize: 11.5,
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                  }}
                >
                  <span>Use own cTrader App / Direct Token</span>
                  {ctraderByokOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>

                {ctraderByokOpen && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <input
                      type="text"
                      placeholder="cTrader Client ID"
                      value={ctraderClientId}
                      onChange={(e) => setCtraderClientId(e.target.value)}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.inputBg,
                        color: P.textStrong,
                        fontSize: 12,
                      }}
                    />
                    <input
                      type="password"
                      placeholder="cTrader Client Secret"
                      value={ctraderClientSecret}
                      onChange={(e) => setCtraderClientSecret(e.target.value)}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.inputBg,
                        color: P.textStrong,
                        fontSize: 12,
                      }}
                    />
                    <input
                      type="password"
                      placeholder="Direct Access Token (optional)"
                      value={ctraderDirectToken}
                      onChange={(e) => setCtraderDirectToken(e.target.value)}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.inputBg,
                        color: P.textStrong,
                        fontSize: 12,
                      }}
                    />
                  </div>
                )}

                {ctraderFeedback && (
                  <div
                    data-testid="mobile-ctrader-feedback"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 9,
                      backgroundColor: ctraderFeedback.ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)',
                      border: `1px solid ${ctraderFeedback.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                      color: ctraderFeedback.ok ? P.green : P.red,
                      fontSize: 11.5,
                      fontWeight: 700,
                    }}
                  >
                    {ctraderFeedback.text}
                  </div>
                )}

                <button
                  type="button"
                  data-testid="mobile-ctrader-connect-btn"
                  disabled={ctraderBusy}
                  onClick={async () => {
                    setCtraderBusy(true);
                    setCtraderFeedback(null);
                    try {
                      const { baseUrl, token } = await resolveFreshWorkerContext();
                      if (!token) {
                        setCtraderFeedback({ ok: false, text: 'Sign in to Cloud Sync first.' });
                        return;
                      }
                      const effectivePurpose: BrokerConnectionPurpose = allowCoinDcxRealTrading ? ctraderPurpose : 'data';
                      if (brokerPurposeAllowsTrading(effectivePurpose)) {
                        const integrity = await getNativeDeviceIntegrityStatus();
                        if (integrity && (!integrity.ok || integrity.liveTradingBlocked)) {
                          const why =
                            (integrity.reasons || []).map(formatIntegrityReasonLabel).join(', ') ||
                            'device integrity check failed';
                          setCtraderFeedback({
                            ok: false,
                            text: `Live trading blocked on this device (${why}). Switch to Data Feed Only to connect read-only.`,
                          });
                          return;
                        }
                      }
                      const res = await connectCTraderOpenApi(baseUrl, token, {
                        ...(ctraderAuthCode.trim() ? { authCodeOrUrl: ctraderAuthCode.trim() } : {}),
                        ...(ctraderDirectToken.trim() ? { accessToken: ctraderDirectToken.trim() } : {}),
                        ...(ctraderClientId.trim() ? { clientId: ctraderClientId.trim() } : {}),
                        ...(ctraderClientSecret.trim() ? { clientSecret: ctraderClientSecret.trim() } : {}),
                        preferredEnvironment: ctraderEnv,
                        connectionPurpose: effectivePurpose,
                      });
                      if (res.status) {
                        setCtraderStatus(res.status);
                        saveBrokerPurpose('ctrader', res.status.connectionPurpose || effectivePurpose);
                        invalidateCTraderChartFeedCache();
                        await sharedCloudBrokerSyncManager
                          .refresh({
                            force: true,
                            workerUrl: baseUrl,
                            authToken: token,
                          })
                          .catch(() => {});
                      }
                      if (res.ok) {
                        setCtraderAuthCode('');
                        setCtraderClientId('');
                        setCtraderClientSecret('');
                        setCtraderDirectToken('');
                        setCtraderConnectOpen(false);
                        showHubConnectedBanner('cTrader Open API');
                        return;
                      }
                      setCtraderFeedback({
                        ok: false,
                        text: res.error || 'Connect failed.',
                      });
                    } finally {
                      setCtraderBusy(false);
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 9,
                    border: 'none',
                    backgroundColor: ctraderMeta.accentColor,
                    color: '#04120E',
                    fontSize: 13,
                    fontWeight: 900,
                    cursor: ctraderBusy ? 'wait' : 'pointer',
                  }}
                >
                  {ctraderBusy ? 'Connecting cTrader...' : 'Connect cTrader Open API'}
                </button>
              </div>
            )}
          </div>
        ) : deltaConnectOpen && allowCoinDcxRealTrading && deltaMeta ? (
          <div
            data-testid="mobile-delta-connect-view"
            style={{ display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto', flex: 1 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-delta-back-btn"
                  aria-label="Back to brokers"
                  onClick={() => setDeltaConnectOpen(false)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
                <BrokerBrandIcon brokerId={deltaMeta.id} size={34} />
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>
                    {deltaMeta.name}
                  </div>
                  <div style={{ fontSize: 10.5, color: deltaStatus?.connected ? P.green : P.muted, fontWeight: 600 }}>
                    {deltaStatus?.connected
                      ? `Connected · ${deltaStatus.maskedKey || 'Verified'} (${deltaStatus.environment === 'global' ? 'Global' : 'India'})`
                      : `${deltaMeta.apiLabel} · HMAC-SHA256`}
                  </div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Connect | Terms & Fees Tabs */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 4,
                padding: 3,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              <button
                type="button"
                data-testid="mobile-delta-tab-connect"
                onClick={() => setDeltaTab('connect')}
                style={{
                  padding: '7px 8px',
                  borderRadius: 8,
                  border: deltaTab === 'connect' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                  backgroundColor: deltaTab === 'connect' ? P.surfaceAlt : 'transparent',
                  color: deltaTab === 'connect' ? P.textStrong : P.muted,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Connect
              </button>
              <button
                type="button"
                data-testid="mobile-delta-tab-terms"
                onClick={() => setDeltaTab('terms')}
                style={{
                  padding: '7px 8px',
                  borderRadius: 8,
                  border: deltaTab === 'terms' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                  backgroundColor: deltaTab === 'terms' ? P.surfaceAlt : 'transparent',
                  color: deltaTab === 'terms' ? P.textStrong : P.muted,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Terms &amp; Fees
              </button>
            </div>

            {deltaTab === 'terms' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: P.text }}>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Brokerage &amp; Fees
                  </div>
                  <div>{deltaMeta.termsAndFees.brokerageSummary}</div>
                </div>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Markets &amp; Session
                  </div>
                  <div>{deltaMeta.termsAndFees.segments}</div>
                  <div style={{ fontSize: 11, color: P.muted, marginTop: 4 }}>{deltaMeta.termsAndFees.sessionPolicy}</div>
                </div>
                <div
                  style={{
                    padding: 11,
                    borderRadius: 10,
                    backgroundColor: 'rgba(245,158,11,0.12)',
                    border: '1px solid rgba(245,158,11,0.35)',
                    color: '#FCD34D',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  {deltaMeta.termsAndFees.riskNotice}
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleDeltaConnect(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    padding: '9px 10px',
                    borderRadius: 10,
                    backgroundColor: 'rgba(14,165,233,0.1)',
                    border: '1px solid rgba(14,165,233,0.35)',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    fontSize: 11,
                    color: P.text,
                    lineHeight: 1.45,
                  }}
                >
                  <ShieldAlert size={15} color="#0EA5E9" style={{ flexShrink: 0, marginTop: 1 }} />
                  <div>
                    Enable <strong>Read + Trading</strong> only on Delta Exchange API Keys. Keep <strong>Withdrawals OFF</strong>. Keys are stored per-user AES-256-GCM encrypted.
                  </div>
                </div>

                {/* Connection Purpose Selector (Data Feed / Live Trading / Both) */}
                <div
                  data-testid="mobile-delta-purpose-selector"
                  style={{
                    padding: '8px 9px',
                    borderRadius: 9,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 10.5, fontWeight: 800, color: P.textStrong }}>Use Delta Exchange for</span>
                    <span style={{ fontSize: 10, fontWeight: 700, color: deltaMeta.accentColor }}>
                      {BROKER_PURPOSE_OPTIONS.find((o) => o.id === (isLiveBrokerExecutionEnabled() ? deltaPurpose : 'data'))?.shortLabel}
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
                    {BROKER_PURPOSE_OPTIONS.map((opt) => {
                      const lockedByFlag = !isLiveBrokerExecutionEnabled() && opt.id !== 'data';
                      const effectiveDeltaPurpose = isLiveBrokerExecutionEnabled() ? deltaPurpose : 'data';
                      const active = effectiveDeltaPurpose === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`mobile-delta-purpose-${opt.id}`}
                          disabled={deltaBusy || lockedByFlag}
                          onClick={() => {
                            if (lockedByFlag) return;
                            setDeltaPurpose(opt.id);
                            void sharedCloudBrokerSyncManager.syncBrokerPurpose('delta', opt.id, {
                              workerUrl,
                              authToken,
                            });
                          }}
                          style={{
                            padding: '6px 5px',
                            borderRadius: 7,
                            border: `1px solid ${active ? deltaMeta.accentColor : P.borderStrong}`,
                            backgroundColor: active ? `${deltaMeta.accentColor}22` : 'transparent',
                            color: active ? P.textStrong : P.muted,
                            fontSize: 10.5,
                            fontWeight: active ? 800 : 600,
                            opacity: lockedByFlag ? 0.45 : 1,
                            cursor: lockedByFlag ? 'not-allowed' : 'pointer',
                          }}
                        >
                          {opt.label}
                          {lockedByFlag && (
                            <span style={{ marginLeft: 3, fontSize: 8.5, fontWeight: 800, color: '#F59E0B' }}>
                              SOON
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Environment Toggle */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  {(['india', 'global'] as const).map((envKey) => {
                    const active = deltaEnv === envKey;
                    return (
                      <button
                        key={envKey}
                        type="button"
                        data-testid={`mobile-delta-env-${envKey}`}
                        onClick={() => setDeltaEnv(envKey)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${active ? deltaMeta.accentColor : P.borderStrong}`,
                          backgroundColor: active ? `${deltaMeta.accentColor}20` : P.inputBg,
                          color: active ? deltaMeta.accentColor : P.text,
                          fontSize: 11.5,
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        {envKey === 'india' ? 'Delta India (INR)' : 'Delta Global (USD)'}
                      </button>
                    );
                  })}
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>Delta API Key</span>
                  <div style={{ position: 'relative' }}>
                    <input
                      type={showDeltaApiKey ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="mobile-delta-api-key"
                      placeholder="Paste Delta Exchange API Key"
                      value={deltaApiKey}
                      onChange={(e) => setDeltaApiKey(e.target.value)}
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        padding: '9px 36px 9px 10px',
                        borderRadius: 9,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.inputBg,
                        color: P.textStrong,
                        fontSize: 12.5,
                      }}
                    />
                    <button
                      type="button"
                      data-testid="toggle-mobile-delta-api-key-visibility"
                      aria-label={showDeltaApiKey ? 'Hide Delta API Key' : 'Show Delta API Key'}
                      onClick={() => setShowDeltaApiKey((v) => !v)}
                      style={{
                        position: 'absolute',
                        right: 8,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        border: 'none',
                        background: 'transparent',
                        color: P.muted,
                        cursor: 'pointer',
                        padding: 4,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {showDeltaApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>Delta API Secret</span>
                  <div style={{ position: 'relative' }}>
                    <input
                      type={showDeltaApiSecret ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="mobile-delta-api-secret"
                      placeholder="Paste Delta Exchange API Secret"
                      value={deltaApiSecret}
                      onChange={(e) => setDeltaApiSecret(e.target.value)}
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        padding: '9px 36px 9px 10px',
                        borderRadius: 9,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.inputBg,
                        color: P.textStrong,
                        fontSize: 12.5,
                      }}
                    />
                    <button
                      type="button"
                      data-testid="toggle-mobile-delta-api-secret-visibility"
                      aria-label={showDeltaApiSecret ? 'Hide Delta API Secret' : 'Show Delta API Secret'}
                      onClick={() => setShowDeltaApiSecret((v) => !v)}
                      style={{
                        position: 'absolute',
                        right: 8,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        border: 'none',
                        background: 'transparent',
                        color: P.muted,
                        cursor: 'pointer',
                        padding: 4,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {showDeltaApiSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>Default Leverage (1x – 100x)</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    data-testid="mobile-delta-leverage"
                    value={deltaLeverage}
                    onChange={(e) => setDeltaLeverage(e.target.value)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 9,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.inputBg,
                      color: P.textStrong,
                      fontSize: 12.5,
                    }}
                  />
                </label>

                {/* Collapsible Where do I find my key? */}
                <div
                  style={{
                    borderRadius: 9,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    data-testid="mobile-delta-where-key-btn"
                    onClick={() => setDeltaWhereOpen((v) => !v)}
                    style={{
                      width: '100%',
                      padding: '9px 11px',
                      background: 'transparent',
                      border: 'none',
                      color: P.textStrong,
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <span>Where do I find my key?</span>
                    {deltaWhereOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  {deltaWhereOpen && (
                    <div style={{ padding: '0 11px 10px', fontSize: 11, color: P.muted, lineHeight: 1.5 }}>
                      <ol style={{ margin: 0, paddingLeft: 16 }}>
                        {deltaMeta.whereToFindKeySteps.map((s, idx) => (
                          <li key={idx} style={{ marginBottom: 3 }}>
                            {s}
                          </li>
                        ))}
                      </ol>
                      <button
                        type="button"
                        onClick={() => void openNativeExternalBrowser(deltaMeta.portalUrl)}
                        style={{
                          marginTop: 6,
                          background: 'transparent',
                          border: 'none',
                          color: deltaMeta.accentColor,
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: 0,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          cursor: 'pointer',
                        }}
                      >
                        <ExternalLink size={12} />
                        <span>{deltaMeta.portalLabel}</span>
                      </button>
                    </div>
                  )}
                </div>

                {deltaFeedback && (
                  <div
                    data-testid="mobile-delta-feedback"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 9,
                      backgroundColor: deltaFeedback.ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)',
                      border: `1px solid ${deltaFeedback.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                      color: deltaFeedback.ok ? P.green : P.red,
                      fontSize: 11.5,
                      fontWeight: 700,
                    }}
                  >
                    {deltaFeedback.text}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="submit"
                    data-testid="mobile-delta-connect-btn"
                    disabled={deltaBusy}
                    style={{
                      flex: 1,
                      padding: '10px 14px',
                      borderRadius: 10,
                      border: 'none',
                      backgroundColor: deltaMeta.accentColor,
                      color: '#FFFFFF',
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: deltaBusy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                    }}
                  >
                    <KeyRound size={14} />
                    <span>
                      {deltaBusy
                        ? 'Verifying with Delta...'
                        : deltaStatus?.connected
                          ? 'Update & Re-Verify Delta Keys'
                          : 'Verify & Connect Delta Exchange'}
                    </span>
                  </button>
                  {deltaStatus?.connected && (
                    <button
                      type="button"
                      data-testid="mobile-delta-disconnect-btn"
                      disabled={deltaBusy}
                      onClick={() => void handleDeltaDisconnect()}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        border: '1px solid rgba(239,68,68,0.45)',
                        backgroundColor: 'rgba(239,68,68,0.12)',
                        color: P.red,
                        fontSize: 12,
                        fontWeight: 800,
                        cursor: deltaBusy ? 'wait' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <Trash2 size={14} />
                      Wipe
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>
        ) : binanceConnectOpen && binanceMeta ? (
          <div
            data-testid="mobile-binance-connect-sheet"
            style={{ display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto', flex: 1 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-binance-back-btn"
                  aria-label="Back to brokers"
                  onClick={() => setBinanceConnectOpen(false)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
                <BrokerBrandIcon brokerId={binanceMeta.id} size={34} />
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>
                    {binanceMeta.name}
                  </div>
                  <div style={{ fontSize: 10.5, color: binanceStatus?.connected ? P.green : P.muted, fontWeight: 600 }}>
                    {binanceStatus?.connected
                      ? `Connected · ${binanceStatus.maskedKey || 'Read-Only Key'}`
                      : binanceMeta.apiLabel}
                  </div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Connect | Terms & Security Tabs */}
            <div style={{ display: 'flex', gap: 6 }}>
              {(
                [
                  ['connect', 'Connect Key'],
                  ['terms', 'Terms & Security'],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  data-testid={`mobile-binance-tab-${tabKey}`}
                  onClick={() => setBinanceTab(tabKey)}
                  style={{
                    flex: 1,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${binanceTab === tabKey ? '#F0B90B' : P.border}`,
                    backgroundColor: binanceTab === tabKey ? 'rgba(240,185,11,0.14)' : P.inputBg,
                    color: binanceTab === tabKey ? P.textStrong : P.muted,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {binanceTab === 'terms' ? (
              <div
                data-testid="mobile-binance-terms-panel"
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  fontSize: 11.5,
                  color: P.text,
                  lineHeight: 1.5,
                }}
              >
                <div><strong>Scope:</strong> {binanceMeta.termsAndFees.segments}</div>
                <div><strong>Execution:</strong> {binanceMeta.termsAndFees.brokerageSummary}</div>
                <div><strong>Security:</strong> {binanceMeta.termsAndFees.sessionPolicy}</div>
                <div style={{ color: P.muted }}>{binanceMeta.termsAndFees.riskNotice}</div>
              </div>
            ) : (
            <>
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                border: `1px solid ${
                  binanceStatus?.connected
                    ? binanceStatus.verified
                      ? 'rgba(16,185,129,0.4)'
                      : 'rgba(245,158,11,0.45)'
                    : 'rgba(240,185,11,0.4)'
                }`,
                backgroundColor: binanceStatus?.connected
                  ? binanceStatus.verified
                    ? 'rgba(16,185,129,0.1)'
                    : 'rgba(245,158,11,0.12)'
                  : 'rgba(240,185,11,0.1)',
                fontSize: 11.5,
                color: P.text,
                lineHeight: 1.45,
              }}
            >
              {binanceStatus?.connected && !binanceStatus.verified ? (
                <>
                  <strong>Saved (Unverified — Geo-Restricted Edge):</strong> Key encrypted in Cloud Vault; Cloudflare edge region was geo-restricted by Binance. TradingIceberg Desktop streams directly from your PC IP.
                </>
              ) : (
                <>
                  <strong>Read-Only Market Data Only:</strong> Enter ONLY your Binance public API Key (never your API Secret). Keep Trading &amp; Withdrawals disabled on Binance.
                </>
              )}
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (binanceBusy) return;
                const key = binanceApiKeyInput.trim();
                if (!key) {
                  setBinanceFeedback({ ok: false, text: 'Paste your 64-character Read-Only Binance API Key.' });
                  return;
                }
                setBinanceBusy(true);
                setBinanceFeedback(null);
                binanceMutationEpochRef.current += 1;
                try {
                  const ctx = await resolveFreshWorkerContext();
                  const res = await connectBinanceByoApiKey(key, {
                    workerUrl: ctx.baseUrl,
                    authToken: ctx.token,
                  });
                  if (res.ok && res.status) {
                    setBinanceStatus(res.status);
                    setBinanceApiKeyInput('');
                    await sharedCloudBrokerSyncManager
                      .refresh({ force: true, workerUrl: ctx.baseUrl, authToken: ctx.token })
                      .catch(() => {});
                    setBinanceConnectOpen(false);
                    showHubConnectedBanner('Binance');
                    return;
                  }
                  setBinanceFeedback({ ok: res.ok, text: res.message });
                } finally {
                  setBinanceBusy(false);
                }
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: P.textStrong }}>
                    Binance API Key (Read-Only)
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    {binanceApiKeyInput.trim().length > 0 && (
                      <span style={{ fontSize: 10, color: binanceApiKeyInput.trim().length >= 32 ? P.green : P.muted }}>
                        {binanceApiKeyInput.trim().length} chars
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setBinanceShowKey((v) => !v)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: P.accentText,
                        fontSize: 11,
                        fontWeight: 700,
                        padding: 0,
                        cursor: 'pointer',
                      }}
                    >
                      {binanceShowKey ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </div>
                <input
                  type={binanceShowKey ? 'text' : 'password'}
                  data-testid="mobile-binance-api-key-input"
                  value={binanceApiKeyInput}
                  onChange={(e) => setBinanceApiKeyInput(e.target.value)}
                  placeholder={
                    binanceStatus?.connected
                      ? `Connected (${binanceStatus.maskedKey || '****'}) — paste new key to replace`
                      : 'Paste 64-character Binance Read-Only API Key'
                  }
                  autoComplete="off"
                  spellCheck={false}
                  style={{
                    height: 42,
                    borderRadius: 9,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    padding: '0 12px',
                    fontSize: 12.5,
                    fontFamily: 'monospace',
                  }}
                />
              </label>

              {/* Where do I find my key? */}
              <div
                style={{
                  borderRadius: 9,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  overflow: 'hidden',
                }}
              >
                <button
                  type="button"
                  onClick={() => setBinanceWhereOpen((v) => !v)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    background: 'transparent',
                    border: 'none',
                    color: P.textStrong,
                    fontSize: 11.5,
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                  }}
                >
                  <span>Where do I create a Read-Only key?</span>
                  {binanceWhereOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                {binanceWhereOpen && (
                  <ol style={{ margin: 0, padding: '0 12px 10px 26px', fontSize: 11, color: P.muted, lineHeight: 1.5 }}>
                    {binanceMeta.whereToFindKeySteps.map((step, i) => (
                      <li key={i} style={{ marginBottom: 3 }}>
                        {step}
                      </li>
                    ))}
                  </ol>
                )}
              </div>

              {binanceFeedback && (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="mobile-binance-feedback"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    fontSize: 11.5,
                    fontWeight: 600,
                    backgroundColor: binanceFeedback.ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)',
                    color: binanceFeedback.ok ? P.green : P.red,
                  }}
                >
                  {binanceFeedback.text}
                </div>
              )}

              <button
                type="submit"
                data-testid="mobile-binance-connect-submit"
                disabled={binanceBusy || !binanceApiKeyInput.trim()}
                style={{
                  height: 42,
                  borderRadius: 9,
                  border: 'none',
                  backgroundColor: '#F0B90B',
                  color: '#0F172A',
                  fontSize: 13,
                  fontWeight: 800,
                  cursor: binanceBusy || !binanceApiKeyInput.trim() ? 'not-allowed' : 'pointer',
                  opacity: binanceBusy || !binanceApiKeyInput.trim() ? 0.6 : 1,
                }}
              >
                {binanceBusy ? 'Verifying…' : binanceStatus?.connected ? 'Update Read-Only API Key' : 'Verify & Connect Binance'}
              </button>

              {binanceStatus?.connected && (
                <button
                  type="button"
                  data-testid="mobile-binance-disconnect-btn"
                  disabled={binanceBusy}
                  onClick={async () => {
                    setBinanceBusy(true);
                    setBinanceFeedback(null);
                    binanceMutationEpochRef.current += 1;
                    try {
                      const ctx = await resolveFreshWorkerContext();
                      const res = await disconnectBinanceByoApiKey({
                        workerUrl: ctx.baseUrl,
                        authToken: ctx.token,
                      });
                      setBinanceFeedback({ ok: res.ok, text: res.message });
                      if (res.ok) {
                        setBinanceStatus({
                          connected: false,
                          verified: false,
                          maskedKey: null,
                          connectedAtMs: null,
                          updatedAtMs: null,
                        });
                      }
                    } finally {
                      setBinanceBusy(false);
                    }
                  }}
                  style={{
                    height: 38,
                    borderRadius: 9,
                    border: '1px solid rgba(239,68,68,0.45)',
                    backgroundColor: 'rgba(239,68,68,0.12)',
                    color: P.red,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Disconnect &amp; Wipe Key
                </button>
              )}

              <button
                type="button"
                onClick={() => void openNativeExternalBrowser(binanceMeta.portalUrl)}
                style={{
                  height: 36,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.accentText,
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  cursor: 'pointer',
                }}
              >
                <span>{binanceMeta.portalLabel}</span>
                <ExternalLink size={12} />
              </button>
            </form>
            </>
            )}
          </div>
        ) : exnessConnectOpen && exnessMeta ? (
          <div
            data-testid="mobile-exness-connect-sheet"
            style={{ display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto', flex: 1 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-exness-back-btn"
                  aria-label="Back to brokers"
                  onClick={() => setExnessConnectOpen(false)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
                <BrokerBrandIcon brokerId={exnessMeta.id} size={34} />
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>
                    {exnessMeta.name}
                  </div>
                  <div style={{ fontSize: 10.5, color: exnessApiStatus?.connected ? P.green : P.muted, fontWeight: 600 }}>
                    {exnessApiStatus?.connected
                      ? `Connected · #${exnessApiStatus.accountId || 'Exness'}`
                      : exnessMeta.apiLabel}
                  </div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Unified Data Feed / Live Trading / Both Selector for Exness Direct API */}
            <div
              data-testid="mobile-exness-purpose-selector"
              style={{
                padding: 8,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase' }}>
                Use Exness Direct API for
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 5 }}>
                {(['data', 'trading', 'both'] as const).map((pMode) => {
                  const locked = !allowCoinDcxRealTrading && pMode !== 'data';
                  const active = (allowCoinDcxRealTrading ? exnessPurpose : 'data') === pMode;
                  return (
                    <button
                      key={pMode}
                      type="button"
                      disabled={locked}
                      onClick={() => {
                        setExnessPurpose(pMode);
                        void sharedCloudBrokerSyncManager.syncBrokerPurpose('exness', pMode, {
                          workerUrl,
                          authToken,
                        });
                      }}
                      style={{
                        padding: '6px 4px',
                        borderRadius: 7,
                        border: `1px solid ${active ? exnessMeta.accentColor : P.border}`,
                        backgroundColor: active ? `${exnessMeta.accentColor}22` : 'transparent',
                        color: active ? exnessMeta.accentColor : P.muted,
                        fontSize: 11,
                        fontWeight: 700,
                        opacity: locked ? 0.45 : 1,
                        cursor: locked ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {pMode === 'data' ? 'Data Feed' : pMode === 'trading' ? 'Live Trading' : 'Both'}
                    </button>
                  );
                })}
              </div>
            </div>

            <ExnessDirectApiPanel
              theme={{
                bg: P.bg,
                surface: P.surfaceAlt,
                border: P.border,
                text: P.textStrong,
                subText: P.muted,
                inputBg: P.inputBg,
                inputBorder: P.borderStrong,
                accent: exnessMeta.accentColor,
                green: P.green,
                red: P.red,
              }}
              connectionPurpose={allowCoinDcxRealTrading ? exnessPurpose : 'data'}
              allowLiveExecution={allowCoinDcxRealTrading}
              defaultSymbol={activeSymbol || 'XAUUSD'}
              workerUrl={workerUrl}
              authToken={authToken}
              onPurposeChange={(next) => setExnessPurpose(next)}
              onConnectSuccess={() => {
                setExnessConnectOpen(false);
                showHubConnectedBanner('Exness Direct API');
              }}
              onBeforeLiveTrade={async (actionLabel) => {
                const integrity = await getNativeDeviceIntegrityStatus();
                if (integrity && (!integrity.ok || integrity.liveTradingBlocked)) {
                  const why =
                    (integrity.reasons || []).map(formatIntegrityReasonLabel).join(', ') ||
                    'device integrity check failed';
                  return `Live Exness trading blocked on this device (${why}).`;
                }
                const bioStatus = await getNativeBiometricStatus();
                if (bioStatus?.available) {
                  const bioRes = await authenticateNativeBiometric({
                    title: 'Confirm Live Exness Trade',
                    subtitle: actionLabel,
                  });
                  if (!bioRes.authenticated) {
                    return bioRes.errorMessage || 'Biometric verification cancelled.';
                  }
                }
                return null;
              }}
              onStatusChange={() => {
                void resolveFreshWorkerContext().then(({ baseUrl, token }) => {
                  if (baseUrl && token) {
                    void fetchExnessDirectStatus(baseUrl, token).then((st) => {
                      if (st) setExnessApiStatus(st);
                    });
                  }
                });
              }}
            />
          </div>
        ) : mt5ConnectOpen && mt5Meta ? (
          <div
            data-testid="mobile-mt5-connect-sheet"
            style={{ display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto', flex: 1 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-mt5-back-btn"
                  aria-label="Back to brokers"
                  onClick={() => setMt5ConnectOpen(false)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
                <BrokerBrandIcon brokerId={mt5Meta.id} size={34} />
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>
                    {mt5Meta.name}
                  </div>
                  <div style={{ fontSize: 10.5, color: mt5Status?.eaOnline ? P.green : P.muted, fontWeight: 600 }}>
                    {mt5Status?.eaOnline
                      ? `EA Online · #${mt5Status.account?.login || 'MT5'}`
                      : mt5Meta.apiLabel}
                  </div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Unified Data Feed / Live Trading / Both Selector */}
            <div
              data-testid="mobile-mt5-purpose-selector"
              style={{
                padding: 8,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase' }}>
                Use MetaTrader 5 for
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 5 }}>
                {(['data', 'trading', 'both'] as const).map((pMode) => {
                  const locked = !allowCoinDcxRealTrading && pMode !== 'data';
                  const active = (allowCoinDcxRealTrading ? mt5Purpose : 'data') === pMode;
                  return (
                    <button
                      key={pMode}
                      type="button"
                      disabled={locked}
                      onClick={() => {
                        setMt5Purpose(pMode);
                        void sharedCloudBrokerSyncManager.syncBrokerPurpose('mt5', pMode, {
                          workerUrl,
                          authToken,
                        });
                      }}
                      style={{
                        padding: '6px 4px',
                        borderRadius: 7,
                        border: `1px solid ${active ? mt5Meta.accentColor : P.border}`,
                        backgroundColor: active ? `${mt5Meta.accentColor}22` : 'transparent',
                        color: active ? mt5Meta.accentColor : P.muted,
                        fontSize: 11,
                        fontWeight: 700,
                        opacity: locked ? 0.45 : 1,
                        cursor: locked ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {pMode === 'data' ? 'Data Feed' : pMode === 'trading' ? 'Live Trading' : 'Both'}
                    </button>
                  );
                })}
              </div>
            </div>

            <Mt5BridgePanel
              lockedMode="bridge"
              theme={{
                bg: P.bg,
                surface: P.surfaceAlt,
                border: P.border,
                text: P.textStrong,
                subText: P.muted,
                inputBg: P.inputBg,
                inputBorder: P.borderStrong,
                accent: mt5Meta.accentColor,
                green: P.green,
                red: P.red,
              }}
              connectionPurpose={allowCoinDcxRealTrading ? mt5Purpose : 'data'}
              allowLiveExecution={allowCoinDcxRealTrading}
              defaultSymbol={activeSymbol || 'XAUUSD'}
              workerUrl={workerUrl}
              authToken={authToken}
              onPurposeChange={(next) => setMt5Purpose(next)}
              onBeforeLiveTrade={async (actionLabel) => {
                const integrity = await getNativeDeviceIntegrityStatus();
                if (integrity && (!integrity.ok || integrity.liveTradingBlocked)) {
                  const why =
                    (integrity.reasons || []).map(formatIntegrityReasonLabel).join(', ') ||
                    'device integrity check failed';
                  return `Live MT5 trading blocked on this device (${why}).`;
                }
                const bioStatus = await getNativeBiometricStatus();
                if (bioStatus?.available) {
                  const bioRes = await authenticateNativeBiometric({
                    title: 'Confirm Live MT5 Trade',
                    subtitle: actionLabel,
                  });
                  if (!bioRes.authenticated) {
                    return bioRes.errorMessage || 'Biometric verification cancelled.';
                  }
                }
                return null;
              }}
              onStatusChange={() => {
                void resolveFreshWorkerContext().then(({ baseUrl, token }) => {
                  if (baseUrl && token) {
                    void fetchMt5CloudStatus(baseUrl, token).then((st) => {
                      if (st) setMt5Status(st);
                    });
                  }
                });
              }}
            />
          </div>
        ) : previewBroker ? (
          <div
            data-testid="mobile-broker-hub-preview"
            style={{ display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto', flex: 1 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-broker-hub-preview-back"
                  aria-label="Back to brokers"
                  onClick={() => setPreviewBrokerId(null)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
                <BrokerBrandIcon brokerId={previewBroker.id} size={34} />
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>{previewBroker.name}</div>
                  <div style={{ fontSize: 10.5, color: P.muted }}>{previewBroker.apiLabel}</div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Connect | Terms & Fees Pill Tabs */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 4,
                padding: 3,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              <button
                type="button"
                data-testid="mobile-preview-tab-connect"
                onClick={() => setPreviewTab('connect')}
                style={{
                  padding: '7px 8px',
                  borderRadius: 8,
                  border: previewTab === 'connect' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                  backgroundColor: previewTab === 'connect' ? P.surfaceAlt : 'transparent',
                  color: previewTab === 'connect' ? P.textStrong : P.muted,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Connect
              </button>
              <button
                type="button"
                data-testid="mobile-preview-tab-terms"
                onClick={() => setPreviewTab('terms')}
                style={{
                  padding: '7px 8px',
                  borderRadius: 8,
                  border: previewTab === 'terms' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                  backgroundColor: previewTab === 'terms' ? P.surfaceAlt : 'transparent',
                  color: previewTab === 'terms' ? P.textStrong : P.muted,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Terms &amp; Fees
              </button>
            </div>

            {previewTab === 'terms' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: P.text }}>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Brokerage &amp; Fees
                  </div>
                  <div>{previewBroker.termsAndFees.brokerageSummary}</div>
                </div>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Markets &amp; Session
                  </div>
                  <div>{previewBroker.termsAndFees.segments}</div>
                  <div style={{ fontSize: 11, color: P.muted, marginTop: 4 }}>{previewBroker.termsAndFees.sessionPolicy}</div>
                </div>
                <div
                  style={{
                    padding: 11,
                    borderRadius: 10,
                    backgroundColor: 'rgba(245,158,11,0.12)',
                    border: '1px solid rgba(245,158,11,0.35)',
                    color: '#FCD34D',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  {previewBroker.termsAndFees.riskNotice}
                </div>
              </div>
            ) : (
              <>
                <div
                  style={{
                    padding: 12,
                    borderRadius: 11,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                    fontSize: 12,
                    color: P.text,
                    lineHeight: 1.5,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, marginBottom: 4 }}>
                    <Sparkles size={14} color={previewBroker.accentColor} />
                    <span>
                      {(previewBroker.id === 'coindcx' || previewBroker.id === 'delta') && !allowCoinDcxRealTrading
                        ? 'Google Play Build — Simulated Paper Only'
                        : `${previewBroker.name} (${previewBroker.apiLabel}) — Coming Soon`}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: P.muted }}>
                    {(previewBroker.id === 'coindcx' || previewBroker.id === 'delta') && !allowCoinDcxRealTrading
                      ? 'Real-money crypto execution is disabled on Google Play builds. Practice risk-free in Paper Trading or use TradingIceberg Desktop / Direct APK.'
                      : previewBroker.id === 'mt5'
                        ? 'MetaTrader 5 (Exness Bridge) live trading is currently live on TradingIceberg Desktop. Mobile bridge support is on the roadmap.'
                        : previewBroker.permissionNote}
                  </div>
                </div>

                {/* Where do I find my key? Accordion */}
                <div
                  style={{
                    borderRadius: 9,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setWhereOpen((v) => !v)}
                    style={{
                      width: '100%',
                      padding: '9px 11px',
                      background: 'transparent',
                      border: 'none',
                      color: P.textStrong,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <span>Where do I find my key?</span>
                    {whereOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  {whereOpen && (
                    <div style={{ padding: '0 11px 10px', fontSize: 11, color: P.muted, lineHeight: 1.5 }}>
                      <ol style={{ margin: 0, paddingLeft: 16 }}>
                        {previewBroker.whereToFindKeySteps.map((s, idx) => (
                          <li key={idx} style={{ marginBottom: 3 }}>
                            {s}
                          </li>
                        ))}
                      </ol>
                      <button
                        type="button"
                        onClick={() => void openNativeExternalBrowser(previewBroker.portalUrl)}
                        style={{
                          marginTop: 6,
                          background: 'transparent',
                          border: 'none',
                          color: previewBroker.accentColor,
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: 0,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          cursor: 'pointer',
                        }}
                      >
                        <ExternalLink size={12} />
                        <span>{previewBroker.portalLabel}</span>
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="mobile-broker-hub-request-priority-btn"
                  onClick={() => handleVoteBroker(previewBroker.id, previewBroker.name)}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: 'none',
                    backgroundColor: requestedBrokers.includes(previewBroker.id)
                      ? 'rgba(16,185,129,0.18)'
                      : previewBroker.accentColor,
                    color: requestedBrokers.includes(previewBroker.id) ? P.green : '#FFFFFF',
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  {requestedBrokers.includes(previewBroker.id)
                    ? `Priority Requested for ${previewBroker.name} ✓`
                    : `Request ${previewBroker.name} Priority Access`}
                </button>
                {requestAck && (
                  <div style={{ fontSize: 11, color: P.green, fontWeight: 700, textAlign: 'center' }}>{requestAck}</div>
                )}
              </>
            )}
          </div>
        ) : (
          /* Root Hub View — Vela + HeatCharting Hybrid */
          <>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexShrink: 0 }}>
              <div>
                <div style={{ fontSize: 15.5, fontWeight: 900, color: P.textStrong }}>Trade with your broker</div>
                <div style={{ fontSize: 10.5, color: P.muted }}>
                  {UNIFIED_BROKER_CATALOG.length} Brokers + Paper Simulator · Encrypted Vault
                </div>
              </div>
              <button
                type="button"
                data-testid="mobile-broker-hub-close-btn"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 9,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={16} />
              </button>
            </div>

            {/* Unified Single-Tab Status Strip (Pick Data Feed / Live Trading / Both inside broker login) */}
            <div
              data-testid="mobile-broker-hub-dual-status-strip"
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 10, color: P.muted, flexShrink: 0 }}
            >
              <span
                style={{
                  padding: '3px 8px',
                  borderRadius: 999,
                  backgroundColor: P.inputBg,
                  border: `1px solid ${P.border}`,
                }}
              >
                Execution:{' '}
                <strong style={{ color: P.green }}>
                  {allowCoinDcxRealTrading && coinDcxLiveStatus?.connected
                    ? 'CoinDCX Live'
                    : allowCoinDcxRealTrading && deltaStatus?.connected
                      ? 'Delta Live'
                      : allowCoinDcxRealTrading && ctraderStatus?.connected && ctraderStatus.connectionPurpose !== 'data'
                        ? `cTrader ${ctraderStatus.environment.toUpperCase()}`
                        : allowCoinDcxRealTrading && exnessApiStatus?.connected && exnessApiStatus.connectionPurpose !== 'data'
                          ? `Exness API (${exnessApiStatus.isDemo ? 'Demo' : 'Live'})`
                          : allowCoinDcxRealTrading && mt5Status?.connected && mt5Status.connectionPurpose !== 'data'
                            ? `MT5 Cloud ${mt5Status.eaOnline ? 'EA' : 'Bridge'}`
                            : 'Paper / BYO'}
                </strong>
              </span>
              <button
                type="button"
                data-testid="mobile-broker-hub-data-status-pill"
                onClick={() => setShowDataFeedsPeek((v) => !v)}
                style={{
                  padding: '3px 8px',
                  borderRadius: 999,
                  backgroundColor: showDataFeedsPeek ? 'rgba(56,189,248,0.14)' : P.inputBg,
                  border: `1px solid ${showDataFeedsPeek ? P.accent : P.border}`,
                  color: P.muted,
                  fontSize: 10,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <Database size={10} color={P.accentText} />
                <span>Chart Data:</span>
                <strong style={{ color: P.accentText }}>
                  {(() => {
                    const activePrimary =
                      (mobilePrimaryOverride &&
                        brokerConnections.find((c) => c.brokerId === mobilePrimaryOverride && c.connected)) ||
                      brokerConnections.find((c) => c.connected && c.isPrimary);
                    if (activePrimary) return `${activePrimary.shortName} (NSE)`;
                    if (binanceStatus?.connected) return 'Binance API';
                    if (exnessApiStatus?.connected && exnessPurpose !== 'trading') return 'Exness Direct API';
                    if (mt5Status?.connected && mt5Purpose !== 'trading') return 'MT5 Cloud EA';
                    if (ctraderStatus?.connected && ctraderPurpose !== 'trading') return 'cTrader Open API';
                    if (allowCoinDcxRealTrading && coinDcxLiveStatus?.connected) return 'CoinDCX API';
                    if (allowCoinDcxRealTrading && deltaStatus?.connected) return 'Delta API';
                    const policyLabel = getConnectedDataBrokerLabel();
                    return policyLabel.startsWith('Not Connected') ? 'Connect Broker' : policyLabel;
                  })()}
                </strong>
              </button>
            </div>

            {/* Auto-Close Connected Confirmation Banner */}
            {hubStatusBanner && (
              <div
                data-testid="mobile-broker-hub-connected-banner"
                style={{
                  padding: '8px 11px',
                  borderRadius: 10,
                  backgroundColor: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  color: P.green,
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  flexShrink: 0,
                }}
              >
                <CheckCircle2 size={14} />
                <span>{hubStatusBanner}</span>
              </div>
            )}

            {/* Search Input */}
            <div style={{ position: 'relative', flexShrink: 0 }}>
              <Search
                size={14}
                color={P.muted}
                style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
              />
              <input
                type="text"
                data-testid="mobile-broker-hub-search"
                aria-label="Search brokers and exchanges"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search brokers and exchanges"
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 30px 8px 32px',
                  borderRadius: 10,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.textStrong,
                  fontSize: 12.5,
                  outline: 'none',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: 8,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'transparent',
                    border: 'none',
                    color: P.muted,
                    cursor: 'pointer',
                    padding: 2,
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {/* Filter Pills */}
            <div
              style={{
                display: 'flex',
                gap: 6,
                overflowX: 'auto',
                paddingBottom: 2,
                flexShrink: 0,
              }}
            >
              {pills.map((pill) => {
                const selected = activeFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    data-testid={`mobile-broker-filter-${pill.id}`}
                    onClick={() => setActiveFilter(pill.id)}
                    style={{
                      padding: '5px 11px',
                      borderRadius: 999,
                      border: `1px solid ${selected ? P.textStrong : P.border}`,
                      backgroundColor: selected ? P.textStrong : P.inputBg,
                      color: selected ? P.bg : P.muted,
                      fontSize: 11,
                      fontWeight: 800,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    {pill.label}
                  </button>
                );
              })}
            </div>

            {/* Scrollable Body — Single Unified Broker Hub */}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12, paddingRight: 2 }}>
              {showDataFeedsPeek && (
                <div
                  data-testid="mobile-broker-hub-data-feeds-view"
                  style={{
                    padding: '10px 11px',
                    borderRadius: 11,
                    border: `1px solid ${P.accent}`,
                    backgroundColor: P.inputBg,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 10.5, fontWeight: 800, color: P.textStrong }}>
                      Active Chart Data Feeds
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowDataFeedsPeek(false)}
                      style={{ background: 'transparent', border: 'none', color: P.muted, fontSize: 10.5, fontWeight: 700, cursor: 'pointer' }}
                    >
                      Hide
                    </button>
                  </div>
                  {mobileDataFeedMsg && (
                    <div
                      style={{
                        padding: '6px 9px',
                        borderRadius: 8,
                        backgroundColor: 'rgba(56,189,248,0.14)',
                        color: P.accentText,
                        fontSize: 10.5,
                        fontWeight: 700,
                      }}
                    >
                      {mobileDataFeedMsg}
                    </div>
                  )}
                  {BUILT_IN_DATA_FEEDS.map((feed) => (
                    <div
                      key={feed.id}
                      style={{
                        padding: '7px 9px',
                        borderRadius: 8,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.surface,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 11.5, color: P.textStrong }}>{feed.name}</strong>
                        <span style={{ fontSize: 9, fontWeight: 800, color: P.green }}>ACTIVE</span>
                      </div>
                      <span style={{ fontSize: 10, color: feed.accentColor, fontWeight: 700 }}>{feed.markets}</span>
                    </div>
                  ))}
                  {binanceStatus?.connected && (
                    <div
                      data-testid="mobile-data-feed-binance"
                      style={{
                        padding: '7px 9px',
                        borderRadius: 8,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.surface,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <strong style={{ fontSize: 11.5, color: P.textStrong }}>Binance (Read-Only API)</strong>
                      <span style={{ fontSize: 9.5, fontWeight: 800, color: P.green }}>ACTIVE</span>
                    </div>
                  )}
                  {exnessApiStatus?.connected && exnessPurpose !== 'trading' && (
                    <div
                      data-testid="mobile-data-feed-exness"
                      style={{
                        padding: '7px 9px',
                        borderRadius: 8,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.surface,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <strong style={{ fontSize: 11.5, color: P.textStrong }}>Exness Direct API (24/7 Cloud)</strong>
                      <span style={{ fontSize: 9.5, fontWeight: 800, color: P.green }}>ACTIVE</span>
                    </div>
                  )}
                  {mt5Status?.connected && mt5Purpose !== 'trading' && (
                    <div
                      style={{
                        padding: '7px 9px',
                        borderRadius: 8,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.surface,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <strong style={{ fontSize: 11.5, color: P.textStrong }}>MetaTrader 5 Cloud EA</strong>
                      <span style={{ fontSize: 9.5, fontWeight: 800, color: P.green }}>ACTIVE</span>
                    </div>
                  )}
                  {ctraderStatus?.connected && ctraderPurpose !== 'trading' && (
                    <div
                      style={{
                        padding: '7px 9px',
                        borderRadius: 8,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.surface,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <strong style={{ fontSize: 11.5, color: P.textStrong }}>cTrader Open API</strong>
                      <span style={{ fontSize: 9.5, fontWeight: 800, color: P.green }}>ACTIVE</span>
                    </div>
                  )}
                  {brokerConnections
                    .filter((c) => c.connected)
                    .map((conn) => {
                      const isPrimary = mobilePrimaryOverride
                        ? mobilePrimaryOverride === conn.brokerId
                        : Boolean(conn.isPrimary);
                      return (
                        <div
                          key={conn.brokerId}
                          data-testid={`mobile-data-feed-broker-${conn.brokerId}`}
                          style={{
                            padding: '7px 9px',
                            borderRadius: 8,
                            border: `1px solid ${isPrimary ? P.accent : P.border}`,
                            backgroundColor: P.surface,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <div>
                            <div style={{ fontSize: 11.5, fontWeight: 800, color: P.textStrong }}>{conn.name}</div>
                            <div style={{ fontSize: 10, color: P.muted }}>
                              {isPrimary ? 'Active Primary NSE Feed' : 'Connected'}
                            </div>
                          </div>
                          {isPrimary ? (
                            <span style={{ fontSize: 9.5, fontWeight: 800, color: P.accentText }}>PRIMARY</span>
                          ) : (
                            <button
                              type="button"
                              disabled={mobileDataFeedBusy === conn.brokerId}
                              onClick={async () => {
                                setMobileDataFeedBusy(conn.brokerId);
                                try {
                                  const { baseUrl, token } = await resolveFreshWorkerContext();
                                  if (!token) return;
                                  const res = await setPrimaryBrokerAccount(baseUrl, token, conn.brokerId);
                                  if (res.ok) {
                                    setMobilePrimaryOverride(conn.brokerId);
                                    onPrimaryBrokerChanged?.(conn.brokerId);
                                    setMobileDataFeedMsg(`${conn.name} set as Primary NSE Chart Data Feed.`);
                                  }
                                } finally {
                                  setMobileDataFeedBusy(null);
                                }
                              }}
                              style={{
                                padding: '4px 8px',
                                borderRadius: 7,
                                border: `1px solid ${P.borderStrong}`,
                                backgroundColor: P.surfaceAlt,
                                color: P.textStrong,
                                fontSize: 10,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Use for Data
                            </button>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}

              {/* Paper Trading Featured Banner */}
              <div
                data-testid="mobile-broker-hub-paper-banner"
                style={{
                  padding: '10px 11px',
                  borderRadius: 12,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                  <div
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9,
                      background: 'linear-gradient(135deg, #2962FF, #38BDF8)',
                      color: '#FFFFFF',
                      display: 'grid',
                      placeItems: 'center',
                      fontWeight: 900,
                      fontSize: 12,
                      flexShrink: 0,
                    }}
                  >
                    Pa
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>Paper Trading</span>
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 800,
                          padding: '1px 5px',
                          borderRadius: 4,
                          backgroundColor: 'rgba(16,185,129,0.16)',
                          color: P.green,
                        }}
                      >
                        LIVE
                      </span>
                    </div>
                    <div style={{ fontSize: 10.5, color: P.muted, marginTop: 1 }}>
                      {PAPER_TRADING_BANNER.ctaLabel} · 4 isolated wallets
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="mobile-broker-hub-paper-btn"
                  onClick={() => {
                    onClose();
                    onSelectPaperTrading?.();
                  }}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.textStrong,
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  Practice free
                </button>
              </div>

              {/* Grouped Broker Grids */}
              {filteredBrokers.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 12, color: P.muted }}>
                  No brokers match &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                BROKER_CATEGORY_META.map((cat) => {
                  const items = groupedBrokers[cat.id];
                  if (items.length === 0) return null;
                  return (
                    <div key={cat.id} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                      <div
                        style={{
                          fontSize: 10.5,
                          fontWeight: 800,
                          color: P.muted,
                          textTransform: 'uppercase',
                          letterSpacing: '0.05em',
                        }}
                      >
                        {cat.label} ({items.length})
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                        {items.map((broker) => {
                          const badge = getBrokerStatusBadge(broker, 'mobile', { allowCoinDcxRealTrading });
                          const linked = isBrokerConnected(broker);
                          const badgeColors = getMobileBadgeColors(badge, linked, P);
                          return (
                            <button
                              key={broker.id}
                              type="button"
                              data-testid={`mobile-hub-broker-card-${broker.id}`}
                              onClick={() => handleCardTap(broker)}
                              style={{
                                padding: '10px 9px',
                                borderRadius: 12,
                                border: `1px solid ${linked ? broker.accentColor : P.border}`,
                                backgroundColor: linked ? `${broker.accentColor}16` : P.inputBg,
                                color: P.textStrong,
                                textAlign: 'center',
                                cursor: 'pointer',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                gap: 5,
                                position: 'relative',
                                opacity: badge === 'SOON' ? 0.86 : 1,
                              }}
                            >
                              {badgeColors && (
                                <span
                                  data-testid={`mobile-hub-badge-${broker.id}`}
                                  style={{
                                    position: 'absolute',
                                    top: 7,
                                    left: 7,
                                    fontSize: 8.5,
                                    fontWeight: 800,
                                    padding: '1px 5px',
                                    borderRadius: 4,
                                    backgroundColor: badgeColors.bg,
                                    border: `1px solid ${badgeColors.border}`,
                                    color: badgeColors.color,
                                  }}
                                >
                                  {badgeColors.label}
                                </span>
                              )}
                              <BrokerBrandIcon
                                brokerId={broker.id}
                                size={36}
                                style={{ marginTop: badgeColors ? 12 : 4 }}
                              />
                              <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>{broker.name}</div>
                              <div style={{ fontSize: 10, color: linked ? P.green : P.muted, fontWeight: linked ? 700 : 500 }}>
                                {linked ? 'Connected' : broker.apiLabel}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Instant Docked Compare & Request Drawers Above Footer */}
            {compareOpen && (
              <div
                data-testid="mobile-broker-hub-compare-table"
                style={{
                  maxHeight: '190px',
                  overflowY: 'auto',
                  borderRadius: 10,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  padding: 8,
                  fontSize: 10.5,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  flexShrink: 0,
                }}
              >
                {UNIFIED_BROKER_CATALOG.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 8,
                      borderBottom: `1px solid ${P.border}`,
                      paddingBottom: 4,
                    }}
                  >
                    <strong style={{ color: P.textStrong }}>{b.name}</strong>
                    <span style={{ color: P.muted, textAlign: 'right' }}>{b.termsAndFees.brokerageSummary}</span>
                  </div>
                ))}
              </div>
            )}

            {requestOpen && (
              <form onSubmit={handleCustomRequest} style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <input
                  type="text"
                  data-testid="mobile-broker-hub-request-input"
                  value={requestInput}
                  onChange={(e) => setRequestInput(e.target.value)}
                  placeholder="Broker name to request..."
                  style={{
                    flex: 1,
                    padding: '7px 9px',
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    fontSize: 12,
                  }}
                />
                <button
                  type="submit"
                  data-testid="mobile-broker-hub-request-submit"
                  style={{
                    padding: '7px 11px',
                    borderRadius: 8,
                    border: 'none',
                    backgroundColor: P.accent,
                    color: '#FFFFFF',
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  Send
                </button>
              </form>
            )}
            {requestAck && (
              <div style={{ fontSize: 11, color: P.green, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                <CheckCircle2 size={12} />
                <span>{requestAck}</span>
              </div>
            )}

            {/* Footer */}
            <div
              style={{
                borderTop: `1px solid ${P.border}`,
                paddingTop: 8,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                onClick={() => setCompareOpen((v) => !v)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: P.muted,
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  cursor: 'pointer',
                }}
              >
                <Landmark size={13} />
                <span>{compareOpen ? 'Hide compare' : 'Compare fees'}</span>
              </button>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: P.muted }}>
                <ShieldCheck size={12} color={P.green} />
                <span>AES-256-GCM</span>
              </div>
              <button
                type="button"
                data-testid="mobile-broker-hub-request-toggle"
                onClick={() => setRequestOpen((v) => !v)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: P.muted,
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  cursor: 'pointer',
                }}
              >
                <Send size={13} />
                <span>Request broker</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
});

MobileBrokerHubModal.displayName = 'MobileBrokerHubModal';
