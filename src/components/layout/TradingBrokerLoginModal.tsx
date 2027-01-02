import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  Link2,
  Loader2,
  Plug,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { BrokerBrandIcon } from '../common/BrokerBrandIcon';
import {
  LIVE_EXECUTION_COMING_SOON_MESSAGE,
  LIVE_EXECUTION_COMING_SOON_TITLE,
  isLiveBrokerExecutionEnabled,
} from '../../config/featureFlags';
import { Mt5BridgePanel } from './Mt5BridgePanel';
import { ExnessDirectApiPanel } from './ExnessDirectApiPanel';
import { sharedCloudBrokerSyncManager } from '../../services/trading/cloudBrokerSyncManager';
import { backendClient } from '../../services/backend-client';
import { historicalDataManager } from '../../services/historical-data-manager';
import { isSimulationModeActive } from '../../services/simulationFeedEngine';
import { exitSimulationMode } from '../../services/simulationModeController';
import { disconnectCoinDcxLiveApi } from '../../services/coindcxLiveClient';
import { sharedCloudSyncClient, DEFAULT_CLOUD_SYNC_URL } from '../../services/cloudSyncClient';
import { connectCoinDcxLiveApi } from '../../services/coindcxLiveClient';
import {
  INDIAN_BROKERS_LIST,
  buildCloudBrokerCallbackUrl,
  cancelIndianBrokerOrder,
  connectUserBrokerAccount,
  disconnectUserBrokerAccount,
  fetchIndianBrokerOrders,
  fetchIndianBrokerPositions,
  fetchUserBrokerConnections,
  getIndianBrokerCodeParamName,
  placeIndianBrokerOrder,
  requestBrokerDirectLoginUrl,
  setPrimaryBrokerAccount,
  submitBrokerIntegrationRequest,
  type IndianBrokerOrderItem,
  type IndianBrokerPositionItem,
  type LiveIndianExecutionBrokerId,
  type UserBrokerConnectionItem,
} from '../../services/userBrokerClient';
import {
  cancelDeltaExchangeOrder,
  connectDeltaExchangeApi,
  disconnectDeltaExchangeApi,
  fetchDeltaBalances,
  fetchDeltaLiveStatus,
  fetchDeltaOrders,
  fetchDeltaPositionsList,
  placeDeltaExchangeOrder,
  type DeltaEnvironment,
  type DeltaLiveStatus,
  type DeltaOrderItem,
  type DeltaPositionItem,
  type DeltaWalletBalance,
} from '../../services/deltaExchangeClient';
import {
  connectBinanceByoApiKey,
  disconnectBinanceByoApiKey,
  fetchBinanceByoStatus,
  hasDesktopBinanceBridge,
  testBinanceByoApiKey,
  type BinanceByoStatus,
} from '../../services/binanceByoClient';
import { openSafeExternalUrl } from '../../services/legalCompliance';
import {
  cancelCTraderPendingOrder,
  closeCTraderOpenPosition,
  connectCTraderOpenApi,
  disconnectCTraderOpenApi,
  fetchCTraderAccountBalance,
  fetchCTraderBook,
  fetchCTraderLiveStatus,
  fetchCTraderSnapshot,
  placeCTraderLiveOrder,
  requestCTraderOAuthUrl,
  selectCTraderActiveAccount,
  updateCTraderConnectionPurpose,
  updateCTraderPositionSlTp,
  type CTraderAccountSummary,
  type CTraderLiveStatus,
  type CTraderOrderItem,
  type CTraderPositionItem,
} from '../../services/ctraderClient';
import type { CTraderEnvironment } from '../../services/ctrader/ctraderProtocol';
import {
  invalidateCTraderChartFeedCache,
  sharedCTraderChartStream,
} from '../../services/ctrader/ctraderChartStream';
import {
  BROKER_PURPOSE_OPTIONS,
  brokerPurposeAllowsData,
  brokerPurposeAllowsTrading,
  getSavedBrokerPurpose,
  saveBrokerPurpose,
  type BrokerConnectionPurpose,
} from '../../services/trading/brokerConnectionPurpose';
import {
  getBrokerStatusBadge,
  getUnifiedBrokerById,
  loadRequestedBrokers,
  mapDesktopLiveIdToUnified,
  saveRequestedBroker,
  type UnifiedBrokerPlatform,
} from '../../services/trading/brokerCatalog';
import type { TradingBrokerAccountSummary } from '../../types/market';

export const TradingBrokerLoginModal: React.FC = () => {
  const activeLiveBroker = useAppStore((s) => s.tradingBrokerLoginModalBroker);
  const activeUnifiedId = useAppStore((s) => s.unifiedBrokerModalId);
  const closeModal = useAppStore((s) => s.closeTradingBrokerLoginModal);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const disconnectTradingAccount = useAppStore((s) => s.disconnectTradingAccount);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const bumpTradingBrokerVaultVersion = useAppStore((s) => s.bumpTradingBrokerVaultVersion);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const currentUser = useAppStore((s) => s.currentUser);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  const finishBrokerConnectAndReturnToHub = () => {
    // Synchronously wipe transient secret inputs from React memory before closing
    setCloudFields({});
    setCloudAuthCodeOrUrl('');
    setCloudCustomRedirectUri('');
    setCloudCustomRedirectOpen(false);
    setCloudRedirectCopied(false);
    setDeltaKey('');
    setDeltaSecret('');
    setCtraderAuthCode('');
    setCtraderClientId('');
    setCtraderClientSecret('');
    setCtraderDirectToken('');
    setBinanceApiKeyInput('');
    setApiKey('');
    setApiSecret('');
    setAppSecret('');
    setAccessToken('');
    setFyersRefreshToken('');
    setFyersPin('');
    bumpTradingBrokerVaultVersion();
    const st = useAppStore.getState();
    if (isSimulationModeActive()) {
      exitSimulationMode();
    } else {
      historicalDataManager.clear();
      backendClient.invalidateCache();
      st.setCandleLoadError(null);
      st.bumpProviderConfigVersion();
    }
    st.openBrokerConnectPanel();
    closeModal();
  };

  const resolvedUnifiedId =
    activeUnifiedId ?? (activeLiveBroker ? mapDesktopLiveIdToUnified(activeLiveBroker) : null);
  const broker = getUnifiedBrokerById(resolvedUnifiedId);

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

  const [activeTab, setActiveTab] = useState<'connect' | 'trade' | 'terms'>('connect');
  const [connectionPurpose, setConnectionPurpose] = useState<BrokerConnectionPurpose>('both');
  const [whereOpen, setWhereOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [supportHintOpen, setSupportHintOpen] = useState(false);

  // Cloud Indian Live Execution (Dhan / Zerodha / Upstox) state
  const [indOrderSide, setIndOrderSide] = useState<'BUY' | 'SELL'>('BUY');
  const [indOrderType, setIndOrderType] = useState<'MARKET' | 'LIMIT' | 'STOP'>('MARKET');
  const [indOrderProduct, setIndOrderProduct] = useState<'INTRADAY' | 'DELIVERY' | 'MARGIN'>('INTRADAY');
  const [indOrderSymbol, setIndOrderSymbol] = useState('');
  const [indOrderQty, setIndOrderQty] = useState('1');
  const [indOrderPrice, setIndOrderPrice] = useState('');
  const [indArmed, setIndArmed] = useState(false);
  const [indOrders, setIndOrders] = useState<IndianBrokerOrderItem[]>([]);
  const [indPositions, setIndPositions] = useState<IndianBrokerPositionItem[]>([]);
  const [indSyncing, setIndSyncing] = useState(false);

  // Delta Exchange India v2 Crypto Futures & Options state
  const [deltaStatus, setDeltaStatus] = useState<DeltaLiveStatus | null>(null);
  const [deltaEnv, setDeltaEnv] = useState<DeltaEnvironment>('india');
  const [deltaKey, setDeltaKey] = useState('');
  const [deltaSecret, setDeltaSecret] = useState('');
  const [deltaDefaultLev, setDeltaDefaultLev] = useState('10');
  const [deltaSymbol, setDeltaSymbol] = useState('BTCUSD');
  const [deltaSide, setDeltaSide] = useState<'BUY' | 'SELL'>('BUY');
  const [deltaOrderType, setDeltaOrderType] = useState<'MARKET' | 'LIMIT' | 'STOP'>('MARKET');
  const [deltaSize, setDeltaSize] = useState('1');
  const [deltaPrice, setDeltaPrice] = useState('');
  const [deltaSl, setDeltaSl] = useState('');
  const [deltaTp, setDeltaTp] = useState('');
  const [deltaArmed, setDeltaArmed] = useState(false);
  const [deltaBalances, setDeltaBalances] = useState<DeltaWalletBalance[]>([]);
  const [deltaOrders, setDeltaOrders] = useState<DeltaOrderItem[]>([]);
  const [deltaPositions, setDeltaPositions] = useState<DeltaPositionItem[]>([]);
  const [deltaSyncing, setDeltaSyncing] = useState(false);

  // Binance Personal Read-Only API Key (Strict BYO Data — Zero API Secret)
  const [binanceStatus, setBinanceStatus] = useState<BinanceByoStatus | null>(null);
  const [binanceApiKeyInput, setBinanceApiKeyInput] = useState('');
  const [showBinanceKey, setShowBinanceKey] = useState(false);
  const [binanceTesting, setBinanceTesting] = useState(false);
  const binanceMutationEpochRef = React.useRef(0);

  // Spotware cTrader Open API v2 (24/7 Cloud Forex, Gold & CFDs) state
  const [ctraderStatus, setCtraderStatus] = useState<CTraderLiveStatus | null>(null);
  const [ctraderEnv, setCtraderEnv] = useState<CTraderEnvironment>('demo');
  const [ctraderAuthCode, setCtraderAuthCode] = useState('');
  const [ctraderByokOpen, setCtraderByokOpen] = useState(false);
  const [ctraderClientId, setCtraderClientId] = useState('');
  const [ctraderClientSecret, setCtraderClientSecret] = useState('');
  const [ctraderDirectToken, setCtraderDirectToken] = useState('');
  const [ctraderAccountSummary, setCtraderAccountSummary] = useState<CTraderAccountSummary | null>(null);
  const [ctraderPositions, setCtraderPositions] = useState<CTraderPositionItem[]>([]);
  const [ctraderOrders, setCtraderOrders] = useState<CTraderOrderItem[]>([]);
  const [ctraderSyncing, setCtraderSyncing] = useState(false);
  const [ctraderSymbol, setCtraderSymbol] = useState('EURUSD');
  const [ctraderSide, setCtraderSide] = useState<'BUY' | 'SELL'>('BUY');
  const [ctraderOrderType, setCtraderOrderType] = useState<'MARKET' | 'LIMIT' | 'STOP'>('MARKET');
  const [ctraderLots, setCtraderLots] = useState('0.01');
  const [ctraderPrice, setCtraderPrice] = useState('');
  const [ctraderSl, setCtraderSl] = useState('');
  const [ctraderTp, setCtraderTp] = useState('');
  const [ctraderArmed, setCtraderArmed] = useState(false);
  const [ctraderEditingPosId, setCtraderEditingPosId] = useState<string | null>(null);
  const [ctraderEditSl, setCtraderEditSl] = useState('');
  const [ctraderEditTp, setCtraderEditTp] = useState('');

  // Desktop DPAPI live broker fields
  const [summary, setSummary] = useState<TradingBrokerAccountSummary | null>(null);
  const [accountId, setAccountId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState('');
  const [partnerLoginUrl, setPartnerLoginUrl] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [fyersRefreshToken, setFyersRefreshToken] = useState('');
  const [fyersPin, setFyersPin] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [coindcxWithdrawOffConfirmed, setCoindcxWithdrawOffConfirmed] = useState(false);
  const [revealedFields, setRevealedFields] = useState<Record<string, boolean>>({});
  const toggleFieldReveal = (fieldId: string) =>
    setRevealedFields((prev) => ({ ...prev, [fieldId]: !prev[fieldId] }));
  const [server, setServer] = useState('');
  const [executionBaseUrl, setExecutionBaseUrl] = useState('');

  // Cloud Indian DATA broker fields
  const [cloudConn, setCloudConn] = useState<UserBrokerConnectionItem | null>(null);
  const [cloudCoinDcxStatus, setCloudCoinDcxStatus] = useState<{
    connected: boolean;
    maskedKey?: string | null;
  } | null>(null);
  const [cloudConnectMode, setCloudConnectMode] = useState<'oauth' | 'manual'>('oauth');
  const [cloudFields, setCloudFields] = useState<Record<string, string>>({});
  const [cloudAuthCodeOrUrl, setCloudAuthCodeOrUrl] = useState('');
  const [cloudCustomRedirectUri, setCloudCustomRedirectUri] = useState('');
  const [cloudCustomRedirectOpen, setCloudCustomRedirectOpen] = useState(false);
  const [cloudRedirectCopied, setCloudRedirectCopied] = useState(false);

  // SOON broker request tracking
  const [requestedBrokers, setRequestedBrokers] = useState<string[]>(() => loadRequestedBrokers());

  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const liveBrokerId = broker?.desktopLiveBrokerId ?? activeLiveBroker ?? null;
  const indianMeta = broker?.cloudIndianBrokerId
    ? INDIAN_BROKERS_LIST.find((b) => b.id === broker.cloudIndianBrokerId) ?? null
    : null;
  const badge = broker ? getBrokerStatusBadge(broker, platform) : 'SOON';

  // Use Desktop DPAPI flow for FYERS/CoinDCX/MT5 on Desktop, CoinDCX API form on Web Cloud Vault,
  // or legacy LiveBrokerId on non-web headless tests (Web FYERS -> useCloudIndianFlow, Web MT5 -> useMt5CloudFlow)
  const useDesktopLiveFlow = Boolean(
    liveBrokerId &&
      (isDesktopRuntime ||
        liveBrokerId === 'COINDCX' ||
        (!isWebRuntime && activeLiveBroker !== null)) &&
      (badge === 'LIVE' || activeLiveBroker !== null),
  );
  const useCloudIndianFlow = Boolean(
    !useDesktopLiveFlow && indianMeta && (badge === 'DATA' || badge === 'LIVE'),
  );
  const useDeltaFlow = Boolean(broker?.id === 'delta' && badge === 'LIVE');
  const useBinanceFlow = Boolean(broker?.id === 'binance');
  const useCTraderFlow = Boolean(broker?.id === 'ctrader' && (badge === 'LIVE' || badge === 'DATA'));
  const useExnessDirectFlow = Boolean(broker?.id === 'exness' && (badge === 'LIVE' || badge === 'DATA'));
  const useMt5CloudFlow = Boolean(!useDesktopLiveFlow && broker?.id === 'mt5' && (badge === 'LIVE' || badge === 'DATA'));
  const liveIndianExecId: LiveIndianExecutionBrokerId | null = indianMeta ? indianMeta.id : null;
  const effectiveCTraderPurpose: BrokerConnectionPurpose = ctraderStatus?.connected
    ? ctraderStatus.connectionPurpose || connectionPurpose
    : connectionPurpose;
  const canTradeCloudIndian = Boolean(
    useCloudIndianFlow && liveIndianExecId && cloudConn?.connected && brokerPurposeAllowsTrading(connectionPurpose),
  );
  const canTradeDelta = Boolean(
    useDeltaFlow && deltaStatus?.connected && brokerPurposeAllowsTrading(connectionPurpose),
  );
  const canTradeCTrader = Boolean(
    useCTraderFlow && badge === 'LIVE' && ctraderStatus?.connected && brokerPurposeAllowsTrading(effectiveCTraderPurpose),
  );
  const canShowTradeTab = canTradeCloudIndian || canTradeDelta || canTradeCTrader;
  const isSoonFlow =
    !useDesktopLiveFlow &&
    !useCloudIndianFlow &&
    !useDeltaFlow &&
    !useBinanceFlow &&
    !useCTraderFlow &&
    !useExnessDirectFlow &&
    !useMt5CloudFlow;

  // Escape key dismissal (a11y)
  useEffect(() => {
    if (!broker) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !oauthBusy) {
        closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [broker, busy, oauthBusy, closeModal]);

  useEffect(() => {
    if (!broker) return;
    setActiveTab('connect');
    setConnectionPurpose(getSavedBrokerPurpose(broker.id, badge === 'DATA' ? 'data' : 'both'));
    setWhereOpen(false);
    setAdvancedOpen(false);
    setSupportHintOpen(false);
    setStatusMsg(null);
    setCloudCoinDcxStatus(null);
    setCoindcxWithdrawOffConfirmed(false);
    setRevealedFields({});
    setCloudFields({});
    setCloudAuthCodeOrUrl('');
    setCloudCustomRedirectUri('');
    setCloudCustomRedirectOpen(false);
    setCloudRedirectCopied(false);
    setIndOrderSymbol((selectedSymbol || 'RELIANCE').replace(/^.*:/, ''));
    setIndOrderQty('1');
    setIndOrderPrice('');
    setIndArmed(false);
    setIndOrders([]);
    setIndPositions([]);
    setDeltaKey('');
    setDeltaSecret('');
    setDeltaSymbol('BTCUSD');
    setDeltaSize('1');
    setDeltaPrice('');
    setDeltaSl('');
    setDeltaTp('');
    setDeltaArmed(false);
    setDeltaBalances([]);
    setDeltaOrders([]);
    setDeltaPositions([]);
    setBinanceApiKeyInput('');
    setBinanceTesting(false);
    setCtraderAuthCode('');
    setCtraderClientId('');
    setCtraderClientSecret('');
    setCtraderDirectToken('');
    setCtraderByokOpen(false);
    setCtraderSymbol('EURUSD');
    setCtraderSide('BUY');
    setCtraderOrderType('MARKET');
    setCtraderLots('0.01');
    setCtraderPrice('');
    setCtraderSl('');
    setCtraderTp('');
    setCtraderArmed(false);
    setCtraderEditingPosId(null);
    setCtraderAccountSummary(null);
    setCtraderPositions([]);
    setCtraderOrders([]);
    if (indianMeta) {
      setCloudConnectMode(
        indianMeta.supportsCodeExchange ||
          indianMeta.id === 'samco' ||
          indianMeta.id === 'angelone' ||
          indianMeta.id === 'motilal'
          ? 'oauth'
          : 'manual',
      );
    }

    let mounted = true;
    const load = async () => {
      if (liveBrokerId && window.insiderview?.tradingBroker?.listAccounts) {
        try {
          const list = await window.insiderview.tradingBroker.listAccounts();
          const item = list?.[liveBrokerId] || null;
          if (!mounted) return;
          setSummary(item);
          setAccountId(item?.accountId || '');
          setDisplayName(item?.displayName || `${broker.name} Trading Account`);
          setAppId('');
          setAppSecret(item?.hasAppCredentials ? '***' : '');
          setRedirectUri(item?.redirectUri || `http://127.0.0.1:41937/callback/${liveBrokerId.toLowerCase()}`);
          setPartnerLoginUrl(item?.partnerLoginUrl || '');
          setAccessToken(item?.hasSessionToken ? '***' : '');
          setFyersRefreshToken(item?.hasRefreshToken ? '***' : '');
          setFyersPin('');
          setApiKey('');
          setApiSecret(item?.hasApiCredentials ? '***' : '');
          setServer(item?.server || '');
          setExecutionBaseUrl(item?.executionBaseUrl || '');
        } catch {
          // Ignore in headless tests without Electron bridge
        }
      }

      if (indianMeta) {
        try {
          const cs = sharedCloudSyncClient.getState();
          if (cs.token) {
            const list = await fetchUserBrokerConnections(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, cs.token);
            if (!mounted) return;
            setCloudConn(list.find((c) => c.brokerId === indianMeta.id) ?? null);
          } else if (mounted) {
            setCloudConn(null);
          }
        } catch {
          if (mounted) setCloudConn(null);
        }
      }

      if (broker.id === 'coindcx') {
        try {
          const cs = sharedCloudSyncClient.getState();
          if (cs.token) {
            const unified = await sharedCloudBrokerSyncManager.refresh({
              workerUrl: cs.serverUrl || DEFAULT_CLOUD_SYNC_URL,
              authToken: cs.token,
            });
            if (!mounted) return;
            setCloudCoinDcxStatus(unified?.coindcx ?? null);
          } else if (mounted) {
            setCloudCoinDcxStatus(null);
          }
        } catch {
          if (mounted) setCloudCoinDcxStatus(null);
        }
      }

      if (broker.id === 'delta') {
        try {
          const cs = sharedCloudSyncClient.getState();
          if (cs.token) {
            const st = await fetchDeltaLiveStatus(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, cs.token);
            if (!mounted) return;
            setDeltaStatus(st);
            if (st?.environment) setDeltaEnv(st.environment);
            if (st?.defaultLeverage) setDeltaDefaultLev(String(st.defaultLeverage));
          } else if (mounted) {
            setDeltaStatus(null);
          }
        } catch {
          if (mounted) setDeltaStatus(null);
        }
      }

      if (broker.id === 'binance') {
        const startEpoch = binanceMutationEpochRef.current;
        try {
          const st = await fetchBinanceByoStatus();
          if (!mounted || binanceMutationEpochRef.current !== startEpoch) return;
          setBinanceStatus(st);
        } catch {
          if (mounted && binanceMutationEpochRef.current === startEpoch) setBinanceStatus(null);
        }
      }

      if (broker.id === 'ctrader') {
        try {
          const cs = sharedCloudSyncClient.getState();
          if (cs.token) {
            const st = await fetchCTraderLiveStatus(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, cs.token);
            if (!mounted) return;
            setCtraderStatus(st);
            if (st?.environment) setCtraderEnv(st.environment);
            if (st?.connected && st.connectionPurpose) {
              setConnectionPurpose(st.connectionPurpose);
              saveBrokerPurpose('ctrader', st.connectionPurpose);
            }
            if (st && !st.appOAuthConfigured && !st.connected) {
              setCtraderByokOpen(true);
            }
          } else if (mounted) {
            setCtraderStatus(null);
          }
        } catch {
          if (mounted) setCtraderStatus(null);
        }
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [broker?.id, liveBrokerId, indianMeta?.id]);

  // Listen for Indian Cloud Broker OAuth callback postMessage — strictly validated against Worker origin!
  useEffect(() => {
    if (!useCloudIndianFlow || !indianMeta?.supportsCodeExchange) return;
    const onMsg = (ev: MessageEvent) => {
      const cs = sharedCloudSyncClient.getState();
      let expectedOrigin = '';
      try {
        expectedOrigin = new URL(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).origin;
      } catch {
        expectedOrigin = '';
      }
      if (!expectedOrigin || ev.origin !== expectedOrigin) return;
      const data = ev.data as { type?: string; brokerId?: string; code?: string } | null;
      if (
        data &&
        data.type === 'insiderview:broker-oauth-code' &&
        data.brokerId === indianMeta.id &&
        typeof data.code === 'string' &&
        data.code.trim()
      ) {
        setCloudAuthCodeOrUrl(data.code.trim());
        setStatusMsg({
          ok: true,
          text: `${indianMeta.name} authorization code received automatically! Click "Connect ${indianMeta.name}" to finish.`,
        });
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [useCloudIndianFlow, indianMeta?.id, indianMeta?.name, indianMeta?.supportsCodeExchange]);

  // Listen for Spotware cTrader OAuth callback postMessage — strictly validated against Worker origin!
  useEffect(() => {
    if (broker?.id !== 'ctrader') return;
    const onMsg = (ev: MessageEvent) => {
      const cs = sharedCloudSyncClient.getState();
      let expectedOrigin = '';
      try {
        expectedOrigin = new URL(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).origin;
      } catch {
        expectedOrigin = '';
      }
      if (!expectedOrigin || ev.origin !== expectedOrigin) return;
      const data = ev.data as { type?: string; code?: string } | null;
      if (data && data.type === 'insiderview:ctrader-oauth-code' && typeof data.code === 'string' && data.code.trim()) {
        setCtraderAuthCode(data.code.trim());
        setStatusMsg({
          ok: true,
          text: 'cTrader authorization code received! Click "Connect cTrader Open API" to complete setup.',
        });
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [broker?.id]);

  if (!broker) return null;

  const isNebula = appTheme === 'nebula';
  const palette = {
    overlay: isLight ? 'rgba(15, 23, 42, 0.48)' : isNebula ? 'rgba(3, 5, 16, 0.80)' : 'rgba(2, 6, 18, 0.78)',
    bg: isLight ? '#FFFFFF' : isNebula ? '#090D1F' : '#13151B',
    surface: isLight ? '#F8FAFC' : isNebula ? '#10162E' : '#1A1D26',
    inputBg: isLight ? '#FFFFFF' : isNebula ? '#070B1C' : '#1D202A',
    border: isLight ? '#E2E8F0' : isNebula ? '#1B2342' : '#2A2F3D',
    borderFocus: broker.accentColor,
    text: isLight ? '#0F172A' : isNebula ? '#E5ECFF' : '#F3F4F6',
    subText: isLight ? '#64748B' : isNebula ? '#7C89AC' : '#9CA3AF',
    pillBg: isLight ? '#F1F5F9' : isNebula ? '#0D132B' : '#1C1F28',
    pillActiveBg: isLight ? '#FFFFFF' : isNebula ? '#182040' : '#262A36',
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '9px 11px',
    borderRadius: 8,
    border: `1px solid ${palette.border}`,
    background: palette.inputBg,
    color: palette.text,
    fontSize: 12.5,
    outline: 'none',
  };

  const openPortalSafe = (url: string) => {
    try {
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      // Non-fatal in test envs
    }
  };

  // Preserves window.opener for verified OAuth callback pages so postMessage auto-fills the code
  const openOAuthPopup = (url: string) => {
    try {
      const win = window.open(url, '_blank', 'width=560,height=720');
      if (!win) window.open(url, '_blank');
    } catch {
      // Non-fatal in test envs
    }
  };

  const buildDesktopSavePayload = (): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      accountId: accountId.trim(),
      displayName: displayName.trim() || `${broker.name} Trading Account`,
      redirectUri: redirectUri.trim(),
      partnerLoginUrl: partnerLoginUrl.trim(),
    };
    if (liveBrokerId === 'FYERS') {
      payload.authMode = partnerLoginUrl.trim() ? 'partner_oauth' : 'oauth';
      if (appId.trim()) payload.appId = appId.trim();
      if (appSecret.trim()) payload.appSecret = appSecret.trim();
      if (accessToken.trim()) payload.accessToken = accessToken.trim();
      if (fyersRefreshToken.trim()) payload.refreshToken = fyersRefreshToken.trim();
      if (fyersPin.trim()) payload.pin = fyersPin.trim();
    } else if (liveBrokerId === 'COINDCX') {
      payload.authMode = partnerLoginUrl.trim() ? 'partner_oauth' : 'api';
      if (apiKey.trim()) payload.apiKey = apiKey.trim();
      if (apiSecret.trim()) payload.apiSecret = apiSecret.trim();
    } else {
      payload.authMode = partnerLoginUrl.trim() ? 'partner_oauth' : 'api';
      payload.server = server.trim();
      payload.executionBaseUrl = executionBaseUrl.trim();
      if (apiKey.trim()) payload.apiKey = apiKey.trim();
      if (apiSecret.trim()) payload.apiSecret = apiSecret.trim();
    }
    return payload;
  };

  const tryMirrorDesktopBrokerToCloud = async (
    targetBroker: 'FYERS' | 'EXNESS' | 'COINDCX',
    purpose: BrokerConnectionPurpose,
    withdrawDisabledConfirmed?: boolean,
  ): Promise<boolean> => {
    if (targetBroker !== 'FYERS' && targetBroker !== 'COINDCX') return false;
    const syncFn = window.insiderview?.tradingBroker?.syncToCloud;
    if (!syncFn) return false;
    const cs = sharedCloudSyncClient.getState();
    const cloudTok = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!cloudTok) return false;
    try {
      const syncRes = await syncFn({
        broker: targetBroker,
        workerUrl: cs.serverUrl || DEFAULT_CLOUD_SYNC_URL,
        authToken: cloudTok,
        connectionPurpose: purpose,
        ...(targetBroker === 'COINDCX' ? { withdrawDisabledConfirmed: withdrawDisabledConfirmed === true } : {}),
      });
      if (syncRes?.ok && syncRes?.synced) {
        void sharedCloudBrokerSyncManager.refresh({ force: true });
        return true;
      }
    } catch {
      // Non-fatal: Desktop DPAPI session remains active locally
    }
    return false;
  };

  const handleDesktopOAuthLogin = async () => {
    if (!liveBrokerId) return;
    setOauthBusy(true);
    setStatusMsg(null);
    try {
      const bridge = window.insiderview?.tradingBroker;
      if (!bridge) {
        setStatusMsg({
          ok: false,
          text: 'Browser OAuth loopback runs inside the TradingIceberg Desktop app.',
        });
        return;
      }
      await bridge.saveCredentials(liveBrokerId, buildDesktopSavePayload());
      const res = await bridge.startOAuthLogin(liveBrokerId, {
        ...(appId.trim() ? { appId: appId.trim() } : {}),
        ...(appSecret.trim() && appSecret.trim() !== '***' ? { appSecret: appSecret.trim() } : {}),
        ...(redirectUri.trim() ? { redirectUri: redirectUri.trim() } : {}),
        ...(partnerLoginUrl.trim() ? { partnerLoginUrl: partnerLoginUrl.trim() } : {}),
      });
      setSummary(res.summary);
      bumpTradingBrokerVaultVersion();
      if (res.ok) {
        void sharedCloudBrokerSyncManager.syncBrokerPurpose(broker.id, connectionPurpose);
        const syncedCloud = await tryMirrorDesktopBrokerToCloud(liveBrokerId, connectionPurpose);
        if (syncedCloud) {
          await sharedCloudBrokerSyncManager.refresh({ force: true }).catch(() => {});
        }
        if (brokerPurposeAllowsTrading(connectionPurpose)) {
          connectTradingAccount(liveBrokerId);
        }
        finishBrokerConnectAndReturnToHub();
        return;
      } else {
        setStatusMsg({ ok: false, text: res.message });
      }
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleDesktopSaveAndVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveBrokerId) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const bridge = window.insiderview?.tradingBroker;
      if (!isDesktopRuntime || !bridge) {
        // Web CoinDCX Live via Cloudflare Worker encrypted vault when on Web runtime or API keys are provided
        if (liveBrokerId === 'COINDCX' && (isWebRuntime || apiKey.trim() || apiSecret.trim())) {
          if (!apiKey.trim() || !apiSecret.trim() || apiSecret.trim() === '***') {
            setStatusMsg({ ok: false, text: 'Enter both CoinDCX API Key and API Secret.' });
            return;
          }
          if (!coindcxWithdrawOffConfirmed) {
            setStatusMsg({
              ok: false,
              text: 'Safety attestation required: tick the checkbox above to confirm Withdrawal permission is DISABLED on this CoinDCX API key.',
            });
            return;
          }
          const cs = sharedCloudSyncClient.getState();
          const cloudTok = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
          if (!cloudTok) {
            setStatusMsg({
              ok: false,
              text: 'Sign in on TradingIceberg first to save encrypted CoinDCX API keys in Cloud Vault.',
            });
            return;
          }
          const cloudRes = await connectCoinDcxLiveApi(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, cloudTok, {
            apiKey: apiKey.trim(),
            apiSecret: apiSecret.trim(),
            defaultMarginCurrency: 'INR',
            defaultMarginMode: 'isolated',
            defaultLeverage: 5,
            withdrawDisabledConfirmed: coindcxWithdrawOffConfirmed,
            connectionPurpose,
          });
          if (!cloudRes.ok) {
            setStatusMsg({ ok: false, text: cloudRes.error || 'CoinDCX Cloud API verification failed.' });
            return;
          }
          if (cloudRes.status) setCloudCoinDcxStatus(cloudRes.status);
          setApiKey('');
          setApiSecret('');
          void sharedCloudBrokerSyncManager.syncBrokerPurpose('coindcx', connectionPurpose);
          await sharedCloudBrokerSyncManager.refresh({ force: true }).catch(() => {});
          if (brokerPurposeAllowsTrading(connectionPurpose)) {
            connectTradingAccount('COINDCX');
          }
          finishBrokerConnectAndReturnToHub();
          return;
        }
        // Headless test / local desk fallback
        connectTradingAccount(liveBrokerId);
        bumpTradingBrokerVaultVersion();
        closeModal();
        return;
      }
      if (liveBrokerId === 'COINDCX' && !coindcxWithdrawOffConfirmed) {
        setStatusMsg({
          ok: false,
          text: 'Safety attestation required: tick the checkbox above to confirm Withdrawal permission is DISABLED on this CoinDCX API key.',
        });
        return;
      }
      await bridge.saveCredentials(liveBrokerId, buildDesktopSavePayload());
      const res = await bridge.verifyConnection(liveBrokerId);
      setSummary(res.summary);
      void sharedCloudBrokerSyncManager.syncBrokerPurpose(broker.id, connectionPurpose);
      bumpTradingBrokerVaultVersion();
      if (res.ok) {
        const syncedCloud = await tryMirrorDesktopBrokerToCloud(
          liveBrokerId,
          connectionPurpose,
          liveBrokerId === 'COINDCX' ? coindcxWithdrawOffConfirmed : undefined,
        );
        if (syncedCloud) {
          await sharedCloudBrokerSyncManager.refresh({ force: true }).catch(() => {});
        }
        if (brokerPurposeAllowsTrading(connectionPurpose)) {
          connectTradingAccount(liveBrokerId);
        } else if (connectedTradingAccount === liveBrokerId) {
          disconnectTradingAccount();
        }
        finishBrokerConnectAndReturnToHub();
      } else {
        setStatusMsg({ ok: false, text: res.message });
      }
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDesktopDisconnect = async (wipeSecrets: boolean) => {
    if (!liveBrokerId) return;
    setBusy(true);
    try {
      if (isDesktopRuntime && window.insiderview?.tradingBroker?.disconnectAccount) {
        const next = await window.insiderview.tradingBroker.disconnectAccount(liveBrokerId, wipeSecrets);
        if (next) setSummary(next);
      }
      if ((wipeSecrets || !isDesktopRuntime) && (liveBrokerId === 'FYERS' || liveBrokerId === 'COINDCX')) {
        const cs = sharedCloudSyncClient.getState();
        const cloudTok = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
        if (cloudTok) {
          const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
          if (liveBrokerId === 'FYERS') {
            await disconnectUserBrokerAccount(base, cloudTok, 'fyers').catch(() => {});
            setCloudConn(null);
          } else {
            await disconnectCoinDcxLiveApi(base, cloudTok).catch(() => {});
            setCloudCoinDcxStatus(null);
          }
          void sharedCloudBrokerSyncManager.refresh({ force: true });
        }
      }
      if (connectedTradingAccount === liveBrokerId) {
        disconnectTradingAccount();
      }
      bumpTradingBrokerVaultVersion();
      setStatusMsg({
        ok: true,
        text: wipeSecrets
          ? `${broker.name} credentials wiped from isolated vault.`
          : `${broker.name} trading session disconnected (Chart Data API unaffected).`,
      });
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : `Failed to disconnect ${broker.name}.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDesktopCloudDisconnect = async () => {
    if (liveBrokerId !== 'FYERS' && liveBrokerId !== 'COINDCX') return;
    const cs = sharedCloudSyncClient.getState();
    const cloudTok = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!cloudTok) return;
    setBusy(true);
    try {
      const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
      if (liveBrokerId === 'FYERS') {
        const res = await disconnectUserBrokerAccount(base, cloudTok, 'fyers');
        if (res.ok) setCloudConn(null);
        setStatusMsg({
          ok: res.ok,
          text: res.ok ? 'FYERS cloud session disconnected across all devices.' : res.error || 'Cloud disconnect failed.',
        });
      } else {
        const res = await disconnectCoinDcxLiveApi(base, cloudTok);
        if (res.ok) setCloudCoinDcxStatus(null);
        setStatusMsg({
          ok: res.ok,
          text: res.ok ? 'CoinDCX cloud session disconnected across all devices.' : res.error || 'Cloud disconnect failed.',
        });
      }
      void sharedCloudBrokerSyncManager.refresh({ force: true });
      bumpTradingBrokerVaultVersion();
    } finally {
      setBusy(false);
    }
  };

  const handleCloudOpenDirectLogin = async () => {
    if (!indianMeta) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to TradingIceberg Cloud Sync first to launch direct broker login.' });
      return;
    }
    setOauthBusy(true);
    setStatusMsg(null);
    try {
      const res = await requestBrokerDirectLoginUrl(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        brokerId: indianMeta.id,
        apiKey: cloudFields.apiKey || cloudFields.appKey,
        appId: cloudFields.appId,
        ...(cloudCustomRedirectUri.trim() ? { redirectUri: cloudCustomRedirectUri.trim() } : {}),
      });
      if (!res.ok || !res.loginUrl) {
        setStatusMsg({ ok: false, text: res.error || `Unable to open ${indianMeta.name} login.` });
        return;
      }
      openOAuthPopup(res.loginUrl);
      const codeParam = getIndianBrokerCodeParamName(indianMeta.id);
      setStatusMsg({
        ok: true,
        text: res.requiresAppKey
          ? `Opened ${indianMeta.name} Developer Portal. Copy your API Key / Token and paste below.`
          : `Opened ${indianMeta.name} login. After approval, the ${codeParam} auto-fills (or paste the redirected URL with ?${codeParam}=... below).`,
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleCloudSubmitConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!indianMeta) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to TradingIceberg Cloud Sync first to store encrypted broker keys.' });
      return;
    }
    const trimmedCodeInput = cloudAuthCodeOrUrl.trim();
    if (cloudConnectMode === 'oauth' && indianMeta.supportsCodeExchange && /^https?:\/\//i.test(trimmedCodeInput)) {
      const codeParam = getIndianBrokerCodeParamName(indianMeta.id);
      let hasParam = false;
      try {
        const u = new URL(trimmedCodeInput);
        const candidates = [codeParam, 'auth_code', 'request_token', 'RequestToken', 'code', 'access_token'];
        hasParam = candidates.some((k) => Boolean(u.searchParams.get(k)?.trim()));
        if (!hasParam && u.hash.length > 1) {
          const hp = new URLSearchParams(u.hash.replace(/^#\/?/, '').replace(/^\?/, ''));
          hasParam = candidates.some((k) => Boolean(hp.get(k)?.trim()));
        }
      } catch {
        hasParam = false;
      }
      if (!hasParam) {
        setStatusMsg({
          ok: false,
          text: `That URL does not contain "${codeParam}" yet. First click "${indianMeta.directLoginButtonLabel}", finish login, then paste the ${codeParam} or full redirected URL (containing ?${codeParam}=...).`,
        });
        return;
      }
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await connectUserBrokerAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        brokerId: indianMeta.id,
        mode: cloudConnectMode,
        authCodeOrUrl: trimmedCodeInput || undefined,
        ...(cloudCustomRedirectUri.trim() ? { redirectUri: cloudCustomRedirectUri.trim() } : {}),
        credentials: cloudFields,
        connectionPurpose,
      });
      if (res.connections) {
        setCloudConn(res.connections.find((c) => c.brokerId === indianMeta.id) ?? null);
        bumpTradingBrokerVaultVersion();
      }
      if (!res.ok) {
        setStatusMsg({ ok: false, text: res.error || `Failed to connect ${indianMeta.name}.` });
        return;
      }
      void sharedCloudBrokerSyncManager.syncBrokerPurpose(broker.id, connectionPurpose);
      if (brokerPurposeAllowsData(connectionPurpose)) {
        const primaryRes = await setPrimaryBrokerAccount(
          cs.serverUrl || DEFAULT_CLOUD_SYNC_URL,
          token,
          indianMeta.id,
        );
        if (primaryRes.ok) {
          const refreshed = await fetchUserBrokerConnections(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token);
          setCloudConn(refreshed.find((c) => c.brokerId === indianMeta.id) ?? null);
        }
      }
      await sharedCloudBrokerSyncManager.refresh({ force: true }).catch(() => {});
      finishBrokerConnectAndReturnToHub();
    } finally {
      setBusy(false);
    }
  };

  const handleCloudSetPrimary = async () => {
    if (!indianMeta) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await setPrimaryBrokerAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, indianMeta.id);
      if (res.connections) {
        setCloudConn(res.connections.find((c) => c.brokerId === indianMeta.id) ?? null);
        bumpTradingBrokerVaultVersion();
      }
      if (res.ok) {
        await sharedCloudBrokerSyncManager.refresh({ force: true }).catch(() => {});
        historicalDataManager.clear();
        backendClient.invalidateCache();
        const st = useAppStore.getState();
        st.setCandleLoadError(null);
        st.bumpProviderConfigVersion();
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? `${indianMeta.name} is now your Primary NSE live quote broker.` : res.error || 'Failed to update primary.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCloudDisconnect = async () => {
    if (!indianMeta) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await disconnectUserBrokerAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, indianMeta.id);
      if (res.connections) {
        setCloudConn(res.connections.find((c) => c.brokerId === indianMeta.id) ?? null);
        bumpTradingBrokerVaultVersion();
      }
      if (res.ok) {
        void sharedCloudBrokerSyncManager.refresh({ force: true });
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? `${indianMeta.name} disconnected & wiped from cloud vault.` : res.error || 'Disconnect failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVoteSoonBroker = () => {
    const next = saveRequestedBroker(broker.id);
    setRequestedBrokers(next);
    setStatusMsg({
      ok: true,
      text: `${broker.name} added to priority roadmap queue. We'll notify you as soon as ${broker.apiLabel} goes live.`,
    });
    const cs = sharedCloudSyncClient.getState();
    const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
    void submitBrokerIntegrationRequest(
      base,
      { brokerName: broker.name, platform },
      cs.token,
    ).then((res) => {
      if (res.ok && res.message) {
        setStatusMsg({ ok: true, text: res.message });
      }
    });
  };

  const handleSyncIndianLiveBook = async () => {
    if (!liveIndianExecId) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to Cloud Sync first to sync live broker orders & positions.' });
      return;
    }
    setIndSyncing(true);
    try {
      const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
      const [ordRes, posRes] = await Promise.all([
        fetchIndianBrokerOrders(base, token, liveIndianExecId),
        fetchIndianBrokerPositions(base, token, liveIndianExecId),
      ]);
      if (ordRes.ok) setIndOrders(ordRes.orders);
      if (posRes.ok) setIndPositions(posRes.positions);
      if (!ordRes.ok || !posRes.ok) {
        setStatusMsg({ ok: false, text: ordRes.error || posRes.error || 'Sync failed.' });
      }
    } finally {
      setIndSyncing(false);
    }
  };

  const handlePlaceIndianLiveOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveIndianExecId) return;
    if (!indArmed) {
      setStatusMsg({ ok: false, text: 'Arm real-money execution checkbox first.' });
      return;
    }
    const qtyNum = Number(indOrderQty);
    if (!Number.isInteger(qtyNum) || qtyNum < 1) {
      setStatusMsg({ ok: false, text: 'Quantity must be a positive integer (>= 1).' });
      return;
    }
    const pxNum = indOrderType === 'MARKET' ? undefined : Number(indOrderPrice);
    if (indOrderType !== 'MARKET' && (!pxNum || !Number.isFinite(pxNum) || pxNum <= 0)) {
      setStatusMsg({ ok: false, text: `${indOrderType} order requires a positive price.` });
      return;
    }
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Cloud session expired. Sign in again.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await placeIndianBrokerOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        brokerId: liveIndianExecId,
        symbol: indOrderSymbol.trim() || 'RELIANCE',
        side: indOrderSide,
        orderType: indOrderType,
        qty: qtyNum,
        ...(pxNum ? { price: pxNum } : {}),
        product: indOrderProduct,
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Order ${res.orderId || ''} placed.` : res.error || 'Order rejected.',
      });
      if (res.ok) {
        void handleSyncIndianLiveBook();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCancelIndianLiveOrder = async (orderId: string) => {
    if (!liveIndianExecId) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await cancelIndianBrokerOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, liveIndianExecId, orderId);
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Cancelled ${orderId}.` : res.error || 'Cancel failed.',
      });
      if (res.ok) void handleSyncIndianLiveBook();
    } finally {
      setBusy(false);
    }
  };

  const handleDeltaConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to TradingIceberg Cloud Sync first to store encrypted Delta API keys.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await connectDeltaExchangeApi(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        apiKey: deltaKey.trim(),
        apiSecret: deltaSecret.trim(),
        environment: deltaEnv,
        defaultLeverage: Number(deltaDefaultLev) || 10,
        connectionPurpose,
      });
      if (res.status) {
        setDeltaStatus(res.status);
        void sharedCloudBrokerSyncManager.syncBrokerPurpose('delta', connectionPurpose);
        await sharedCloudBrokerSyncManager.refresh({ force: true }).catch(() => {});
      }
      if (res.ok) {
        finishBrokerConnectAndReturnToHub();
        return;
      }
      setStatusMsg({
        ok: false,
        text: res.error || 'Delta verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeltaDisconnect = async () => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await disconnectDeltaExchangeApi(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token);
      if (res.ok) {
        setDeltaStatus(null);
        setActiveTab('connect');
        void sharedCloudBrokerSyncManager.refresh({ force: true });
        bumpTradingBrokerVaultVersion();
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? 'Delta Exchange API keys wiped from encrypted vault.' : res.error || 'Disconnect failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSyncDeltaBook = async () => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setDeltaSyncing(true);
    try {
      const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
      const [balRes, ordRes, posRes] = await Promise.all([
        fetchDeltaBalances(base, token),
        fetchDeltaOrders(base, token),
        fetchDeltaPositionsList(base, token),
      ]);
      if (balRes.ok) setDeltaBalances(balRes.balances);
      if (ordRes.ok) setDeltaOrders(ordRes.orders);
      if (posRes.ok) setDeltaPositions(posRes.positions);
    } finally {
      setDeltaSyncing(false);
    }
  };

  const handlePlaceDeltaOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deltaArmed) {
      setStatusMsg({ ok: false, text: 'Arm real-money execution checkbox first.' });
      return;
    }
    const sz = Number(deltaSize);
    if (!Number.isInteger(sz) || sz < 1) {
      setStatusMsg({ ok: false, text: 'Delta contract size must be a positive integer.' });
      return;
    }
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await placeDeltaExchangeOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        symbol: deltaSymbol.trim() || 'BTCUSD',
        side: deltaSide,
        orderType: deltaOrderType,
        size: sz,
        ...(deltaOrderType !== 'MARKET' && Number(deltaPrice) > 0 ? { limitPrice: Number(deltaPrice) } : {}),
        ...(Number(deltaSl) > 0 ? { stopLoss: Number(deltaSl) } : {}),
        ...(Number(deltaTp) > 0 ? { takeProfit: Number(deltaTp) } : {}),
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Delta order ${res.orderId || ''} submitted.` : res.error || 'Delta order rejected.',
      });
      if (res.ok) void handleSyncDeltaBook();
    } finally {
      setBusy(false);
    }
  };

  const handleCancelDeltaOrder = async (orderId: string, productId: number) => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await cancelDeltaExchangeOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, orderId, productId);
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Cancelled ${orderId}.` : res.error || 'Cancel failed.',
      });
      if (res.ok) void handleSyncDeltaBook();
    } finally {
      setBusy(false);
    }
  };

  // ---------------- cTRADER OPEN API HANDLERS ----------------
  const handleSelectConnectionPurpose = async (nextPurpose: BrokerConnectionPurpose) => {
    if (!isLiveBrokerExecutionEnabled() && nextPurpose !== 'data') {
      return;
    }
    setConnectionPurpose(nextPurpose);
    void sharedCloudBrokerSyncManager.syncBrokerPurpose(broker.id, nextPurpose);
    if (!brokerPurposeAllowsTrading(nextPurpose) && activeTab === 'trade') {
      setActiveTab('connect');
    }
    if (broker.id === 'ctrader' && ctraderStatus?.connected) {
      const cs = sharedCloudSyncClient.getState();
      const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
      if (!token) return;
      setBusy(true);
      try {
        const res = await updateCTraderConnectionPurpose(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, nextPurpose);
        if (res.status) {
          setCtraderStatus(res.status);
          invalidateCTraderChartFeedCache();
          if (nextPurpose === 'trading') sharedCTraderChartStream.stopAll();
          bumpTradingBrokerVaultVersion();
        }
        setStatusMsg({
          ok: res.ok,
          text: res.ok ? res.message || 'Updated cTrader connection mode.' : res.error || 'Could not update mode.',
        });
      } finally {
        setBusy(false);
      }
    } else if (indianMeta && cloudConn?.connected && brokerPurposeAllowsData(nextPurpose) && !cloudConn.isPrimary) {
      const cs = sharedCloudSyncClient.getState();
      const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
      if (token) {
        const res = await setPrimaryBrokerAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, indianMeta.id);
        if (res.ok) {
          const refreshed = await fetchUserBrokerConnections(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token);
          setCloudConn(refreshed.find((c) => c.brokerId === indianMeta.id) ?? null);
          bumpTradingBrokerVaultVersion();
        }
      }
    } else if (liveBrokerId && summary?.connected) {
      if (brokerPurposeAllowsTrading(nextPurpose)) {
        connectTradingAccount(liveBrokerId);
      } else if (connectedTradingAccount === liveBrokerId) {
        disconnectTradingAccount();
      }
      bumpTradingBrokerVaultVersion();
    }
  };

  const handleCTraderOpenOAuth = async () => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to TradingIceberg Cloud Sync first to authorize cTrader ID.' });
      return;
    }
    setOauthBusy(true);
    setStatusMsg(null);
    try {
      const res = await requestCTraderOAuthUrl(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        ...(ctraderClientId.trim() ? { clientId: ctraderClientId.trim() } : {}),
        scope: connectionPurpose === 'data' ? 'accounts' : 'trading',
      });
      if (!res.ok || !res.loginUrl) {
        setCtraderByokOpen(true);
        setStatusMsg({ ok: false, text: res.error || 'Could not generate cTrader OAuth URL.' });
        return;
      }
      openOAuthPopup(res.loginUrl);
      setStatusMsg({
        ok: true,
        text: 'cTrader ID sign-in opened. Approve access, then copy & paste the authorization code (or redirect URL) below.',
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleCTraderConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to TradingIceberg Cloud Sync first to store encrypted cTrader tokens.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await connectCTraderOpenApi(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        ...(ctraderAuthCode.trim() ? { authCodeOrUrl: ctraderAuthCode.trim() } : {}),
        ...(ctraderDirectToken.trim() ? { accessToken: ctraderDirectToken.trim() } : {}),
        ...(ctraderClientId.trim() ? { clientId: ctraderClientId.trim() } : {}),
        ...(ctraderClientSecret.trim() ? { clientSecret: ctraderClientSecret.trim() } : {}),
        preferredEnvironment: ctraderEnv,
        connectionPurpose,
      });
      if (res.status) {
        setCtraderStatus(res.status);
        setCtraderEnv(res.status.environment);
        saveBrokerPurpose('ctrader', res.status.connectionPurpose || connectionPurpose);
        invalidateCTraderChartFeedCache();
        await sharedCloudBrokerSyncManager.refresh({ force: true }).catch(() => {});
      }
      if (res.ok) {
        finishBrokerConnectAndReturnToHub();
        return;
      }
      setStatusMsg({
        ok: false,
        text: res.error || 'cTrader connection failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCTraderSwitchAccount = async (accountIdNum: number) => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token || !accountIdNum) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await selectCTraderActiveAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, accountIdNum);
      if (res.status) {
        setCtraderStatus(res.status);
        setCtraderEnv(res.status.environment);
        invalidateCTraderChartFeedCache();
        bumpTradingBrokerVaultVersion();
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || 'Switched cTrader account.' : res.error || 'Account switch failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCTraderDisconnect = async () => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await disconnectCTraderOpenApi(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token);
      if (res.ok) {
        setCtraderStatus((prev) =>
          prev
            ? {
                ...prev,
                connected: false,
                verified: false,
                selectedAccountId: null,
                selectedAccount: null,
                accounts: [],
                maskedLabel: null,
              }
            : null,
        );
        setCtraderAccountSummary(null);
        setCtraderPositions([]);
        setCtraderOrders([]);
        setActiveTab('connect');
        invalidateCTraderChartFeedCache();
        sharedCTraderChartStream.stopAll();
        void sharedCloudBrokerSyncManager.refresh({ force: true });
        bumpTradingBrokerVaultVersion();
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || 'cTrader tokens wiped from encrypted vault.' : res.error || 'Disconnect failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSyncCTraderBook = async () => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setCtraderSyncing(true);
    try {
      const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
      const snap = await fetchCTraderSnapshot(base, token);
      if (snap.ok) {
        if (snap.account) setCtraderAccountSummary(snap.account);
        setCtraderPositions(snap.positions);
        setCtraderOrders(snap.orders);
        return;
      }
      // Graceful fallback for older Worker deployments without /api/ctrader/snapshot
      const [acctRes, bookRes] = await Promise.all([
        fetchCTraderAccountBalance(base, token),
        fetchCTraderBook(base, token),
      ]);
      if (acctRes.ok && acctRes.account) setCtraderAccountSummary(acctRes.account);
      if (bookRes.ok) {
        setCtraderPositions(bookRes.positions);
        setCtraderOrders(bookRes.orders);
      }
    } finally {
      setCtraderSyncing(false);
    }
  };

  const handlePlaceCTraderOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ctraderArmed) {
      setStatusMsg({ ok: false, text: 'Arm cTrader order execution checkbox first.' });
      return;
    }
    const lotsNum = Number(ctraderLots);
    if (!Number.isFinite(lotsNum) || lotsNum <= 0) {
      setStatusMsg({ ok: false, text: 'Enter a valid positive lot size (e.g. 0.01).' });
      return;
    }
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await placeCTraderLiveOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        symbol: ctraderSymbol.trim() || 'EURUSD',
        side: ctraderSide,
        orderType: ctraderOrderType,
        lots: lotsNum,
        ...(ctraderOrderType === 'LIMIT' && Number(ctraderPrice) > 0 ? { limitPrice: Number(ctraderPrice) } : {}),
        ...(ctraderOrderType === 'STOP' && Number(ctraderPrice) > 0 ? { stopPrice: Number(ctraderPrice) } : {}),
        ...(Number(ctraderSl) > 0 ? { stopLoss: Number(ctraderSl) } : {}),
        ...(Number(ctraderTp) > 0 ? { takeProfit: Number(ctraderTp) } : {}),
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || 'cTrader order submitted.' : res.error || 'cTrader order rejected.',
      });
      if (res.ok) void handleSyncCTraderBook();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCTraderPositionSlTp = async (positionId: string) => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await updateCTraderPositionSlTp(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        positionId,
        stopLoss: Number(ctraderEditSl) > 0 ? Number(ctraderEditSl) : undefined,
        takeProfit: Number(ctraderEditTp) > 0 ? Number(ctraderEditTp) : undefined,
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Updated SL/TP on #${positionId}.` : res.error || 'SL/TP update failed.',
      });
      if (res.ok) {
        setCtraderEditingPosId(null);
        void handleSyncCTraderBook();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCloseCTraderPosition = async (positionId: string, volumeCents?: number) => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await closeCTraderOpenPosition(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, positionId, volumeCents);
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Closed position #${positionId}.` : res.error || 'Close failed.',
      });
      if (res.ok) void handleSyncCTraderBook();
    } finally {
      setBusy(false);
    }
  };

  const handleCancelCTraderOrder = async (orderId: string) => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await cancelCTraderPendingOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, orderId);
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Cancelled order #${orderId}.` : res.error || 'Cancel failed.',
      });
      if (res.ok) void handleSyncCTraderBook();
    } finally {
      setBusy(false);
    }
  };

  const isSoonRequested = requestedBrokers.includes(broker.id) || requestedBrokers.includes(broker.name);

  const modalNode = (
    <div
      data-testid="trading-broker-login-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Connect ${broker.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy && !oauthBusy) closeModal();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1350,
        background: palette.overlay,
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        style={{
          width: 'min(470px, 95vw)',
          maxHeight: '90vh',
          background: palette.bg,
          border: `1px solid ${palette.border}`,
          borderRadius: 16,
          boxShadow: isLight ? '0 24px 60px rgba(15,23,42,0.18)' : '0 28px 80px rgba(0,0,0,0.72)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: palette.text,
        }}
      >
        {/* Header — Exact Vela Deribit Modal Bar (← [Icon] Name  [×]) */}
        <div
          style={{
            padding: '16px 18px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button
              type="button"
              data-testid="broker-modal-back-btn"
              aria-label="Back to brokers"
              onClick={closeModal}
              style={{
                background: 'transparent',
                border: 'none',
                color: palette.subText,
                cursor: 'pointer',
                padding: 4,
                borderRadius: 7,
                display: 'inline-flex',
              }}
            >
              <ArrowLeft size={16} />
            </button>
            <BrokerBrandIcon brokerId={broker.id} size={34} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span style={{ fontSize: 15.5, fontWeight: 800, letterSpacing: '-0.01em' }}>
                  {broker.name}
                </span>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 800,
                    padding: '1.5px 6px',
                    borderRadius: 5,
                    background:
                      badge === 'LIVE'
                        ? 'rgba(16, 185, 129, 0.16)'
                        : badge === 'DATA'
                          ? 'rgba(56, 189, 248, 0.16)'
                          : 'rgba(148, 163, 184, 0.15)',
                    color:
                      badge === 'LIVE'
                        ? isLight
                          ? '#047857'
                          : '#10B981'
                        : badge === 'DATA'
                          ? isLight
                            ? '#0369A1'
                            : '#38BDF8'
                          : palette.subText,
                  }}
                >
                  {badge}
                </span>
              </div>
              <div style={{ fontSize: 11, color: palette.subText }}>{broker.apiLabel}</div>
            </div>
          </div>

          <button
            type="button"
            data-testid="trading-broker-login-close-btn"
            aria-label="Close modal"
            onClick={closeModal}
            style={{
              background: 'transparent',
              border: 'none',
              color: palette.subText,
              borderRadius: 7,
              padding: 6,
              cursor: 'pointer',
              display: 'inline-flex',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Vela Pill Tab Switcher: Connect | [Live Trade] | Terms & Fees */}
        <div style={{ padding: '0 18px 14px' }}>
          <div
            role="tablist"
            style={{
              display: 'grid',
              gridTemplateColumns: canShowTradeTab ? '1fr 1fr 1fr' : '1fr 1fr',
              gap: 4,
              padding: 3,
              borderRadius: 10,
              background: palette.pillBg,
              border: `1px solid ${palette.border}`,
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'connect'}
              data-testid="broker-modal-tab-connect"
              onClick={() => setActiveTab('connect')}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: activeTab === 'connect' ? `1px solid ${palette.border}` : '1px solid transparent',
                background: activeTab === 'connect' ? palette.pillActiveBg : 'transparent',
                color: activeTab === 'connect' ? palette.text : palette.subText,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Connect
            </button>
            {canShowTradeTab && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'trade'}
                data-testid="broker-modal-tab-trade"
                onClick={() => {
                  setActiveTab('trade');
                  if (canTradeCTrader) void handleSyncCTraderBook();
                  else if (canTradeDelta) void handleSyncDeltaBook();
                  else void handleSyncIndianLiveBook();
                }}
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: activeTab === 'trade' ? `1px solid ${palette.border}` : '1px solid transparent',
                  background: activeTab === 'trade' ? palette.pillActiveBg : 'transparent',
                  color: activeTab === 'trade' ? (isLight ? '#047857' : '#34D399') : palette.subText,
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Live Trade
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'terms'}
              data-testid="broker-modal-tab-terms"
              onClick={() => setActiveTab('terms')}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: activeTab === 'terms' ? `1px solid ${palette.border}` : '1px solid transparent',
                background: activeTab === 'terms' ? palette.pillActiveBg : 'transparent',
                color: activeTab === 'terms' ? palette.text : palette.subText,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Terms &amp; Fees
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '0 18px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {activeTab === 'trade' && canTradeCTrader ? (
            <div data-testid="ctrader-live-trade-panel" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              {/* Demo vs Live Account Header Banner */}
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 9,
                  background:
                    ctraderStatus?.environment === 'live'
                      ? 'rgba(239, 68, 68, 0.1)'
                      : 'rgba(16, 185, 129, 0.1)',
                  border: `1px solid ${
                    ctraderStatus?.environment === 'live'
                      ? 'rgba(239, 68, 68, 0.35)'
                      : 'rgba(16, 185, 129, 0.35)'
                  }`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 800 }}>
                  <span
                    style={{
                      padding: '2px 6px',
                      borderRadius: 5,
                      fontSize: 10,
                      fontWeight: 900,
                      background: ctraderStatus?.environment === 'live' ? '#DC2626' : '#059669',
                      color: '#FFFFFF',
                    }}
                  >
                    {ctraderStatus?.environment === 'live' ? 'LIVE' : 'DEMO'}
                  </span>
                  <span>
                    {ctraderAccountSummary?.brokerTitleShort || ctraderStatus?.selectedAccount?.brokerTitleShort || 'cTrader'}
                    {ctraderAccountSummary?.traderLogin ? ` #${ctraderAccountSummary.traderLogin}` : ''}
                  </span>
                </div>
                {ctraderAccountSummary && (
                  <div style={{ fontSize: 11.5, fontWeight: 800 }}>
                    {ctraderAccountSummary.balance.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}{' '}
                    {ctraderAccountSummary.depositCurrency} · 1:{ctraderAccountSummary.leverage}
                  </div>
                )}
              </div>

              {/* Quick Forex / Metals / Indices Presets */}
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {(['EURUSD', 'XAUUSD', 'GBPUSD', 'USDJPY', 'US30', 'NAS100'] as const).map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => setCtraderSymbol(sym)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 6,
                      border: `1px solid ${ctraderSymbol === sym ? broker.accentColor : palette.border}`,
                      background: ctraderSymbol === sym ? `${broker.accentColor}22` : palette.surface,
                      color: palette.text,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {sym}
                  </button>
                ))}
              </div>

              <form onSubmit={(e) => void handlePlaceCTraderOrder(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <button
                    type="button"
                    data-testid="ctrader-live-side-buy"
                    onClick={() => setCtraderSide('BUY')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: ctraderSide === 'BUY' ? '#059669' : palette.surface,
                      color: ctraderSide === 'BUY' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    BUY / LONG
                  </button>
                  <button
                    type="button"
                    data-testid="ctrader-live-side-sell"
                    onClick={() => setCtraderSide('SELL')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: ctraderSide === 'SELL' ? '#DC2626' : palette.surface,
                      color: ctraderSide === 'SELL' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    SELL / SHORT
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 96px', gap: 6 }}>
                  <input
                    type="text"
                    data-testid="ctrader-live-symbol-input"
                    value={ctraderSymbol}
                    onChange={(e) => setCtraderSymbol(e.target.value.toUpperCase())}
                    placeholder="EURUSD / XAUUSD"
                    style={inputStyle}
                  />
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    data-testid="ctrader-live-lots-input"
                    value={ctraderLots}
                    onChange={(e) => setCtraderLots(e.target.value)}
                    placeholder="Lots"
                    style={inputStyle}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <select
                    value={ctraderOrderType}
                    onChange={(e) => setCtraderOrderType(e.target.value as 'MARKET' | 'LIMIT' | 'STOP')}
                    style={inputStyle}
                  >
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT</option>
                    <option value="STOP">STOP</option>
                  </select>
                  <input
                    type="number"
                    step="any"
                    value={ctraderPrice}
                    onChange={(e) => setCtraderPrice(e.target.value)}
                    placeholder={ctraderOrderType === 'MARKET' ? 'Market fill' : 'Limit / Stop Price'}
                    disabled={ctraderOrderType === 'MARKET'}
                    style={{ ...inputStyle, opacity: ctraderOrderType === 'MARKET' ? 0.55 : 1 }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <input
                    type="number"
                    step="any"
                    value={ctraderSl}
                    onChange={(e) => setCtraderSl(e.target.value)}
                    placeholder="Stop Loss (optional)"
                    style={inputStyle}
                  />
                  <input
                    type="number"
                    step="any"
                    value={ctraderTp}
                    onChange={(e) => setCtraderTp(e.target.value)}
                    placeholder="Take Profit (optional)"
                    style={inputStyle}
                  />
                </div>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11.5,
                    color: ctraderStatus?.environment === 'live' ? '#F87171' : isLight ? '#B45309' : '#FBBF24',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    data-testid="ctrader-live-arm-checkbox"
                    checked={ctraderArmed}
                    onChange={(e) => setCtraderArmed(e.target.checked)}
                  />
                  <span>
                    {ctraderStatus?.environment === 'live'
                      ? 'Arm REAL-MONEY execution on cTrader LIVE account'
                      : 'Arm order execution on cTrader DEMO account'}
                  </span>
                </label>

                {statusMsg && (
                  <div
                    data-testid="broker-modal-status-msg"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      fontSize: 11.5,
                      fontWeight: 600,
                      background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                      border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                      color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                    }}
                  >
                    {statusMsg.text}
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="ctrader-live-submit-btn"
                  disabled={busy}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: ctraderArmed ? (ctraderSide === 'BUY' ? '#059669' : '#DC2626') : palette.surface,
                    color: ctraderArmed ? '#FFFFFF' : palette.subText,
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: busy ? 'wait' : 'pointer',
                  }}
                >
                  {busy
                    ? 'Submitting…'
                    : `Place ${ctraderStatus?.environment === 'live' ? 'LIVE' : 'DEMO'} ${ctraderSide} (${ctraderLots} lot)`}
                </button>
              </form>

              <div style={{ borderTop: `1px solid ${palette.border}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase' }}>
                    Positions ({ctraderPositions.length}) · Pending ({ctraderOrders.length})
                  </span>
                  <button
                    type="button"
                    data-testid="ctrader-sync-btn"
                    disabled={ctraderSyncing}
                    onClick={() => void handleSyncCTraderBook()}
                    style={{
                      background: 'transparent',
                      border: `1px solid ${palette.border}`,
                      borderRadius: 6,
                      padding: '3px 8px',
                      color: palette.text,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {ctraderSyncing ? 'Syncing…' : 'Sync cTrader'}
                  </button>
                </div>

                {ctraderPositions.map((p) => (
                  <div
                    key={p.positionId}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      fontSize: 11.5,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span>
                        <strong>{p.symbol}</strong> · {p.side} {p.lots} lot @ {p.entryPrice}
                      </span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          onClick={() => {
                            if (ctraderEditingPosId === p.positionId) {
                              setCtraderEditingPosId(null);
                            } else {
                              setCtraderEditingPosId(p.positionId);
                              setCtraderEditSl(p.stopLoss ? String(p.stopLoss) : '');
                              setCtraderEditTp(p.takeProfit ? String(p.takeProfit) : '');
                            }
                          }}
                          style={{
                            padding: '2px 6px',
                            borderRadius: 5,
                            border: `1px solid ${palette.border}`,
                            background: 'transparent',
                            color: palette.text,
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          SL/TP
                        </button>
                        <button
                          type="button"
                          data-testid={`ctrader-close-pos-${p.positionId}`}
                          disabled={busy}
                          onClick={() => void handleCloseCTraderPosition(p.positionId, p.volumeCents)}
                          style={{
                            padding: '2px 7px',
                            borderRadius: 5,
                            border: '1px solid rgba(239,68,68,0.4)',
                            background: 'rgba(239,68,68,0.12)',
                            color: '#F87171',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Close
                        </button>
                      </div>
                    </div>
                    {ctraderEditingPosId === p.positionId && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 5 }}>
                        <input
                          type="number"
                          step="any"
                          value={ctraderEditSl}
                          onChange={(e) => setCtraderEditSl(e.target.value)}
                          placeholder="SL"
                          style={{ ...inputStyle, padding: '5px 7px', fontSize: 11 }}
                        />
                        <input
                          type="number"
                          step="any"
                          value={ctraderEditTp}
                          onChange={(e) => setCtraderEditTp(e.target.value)}
                          placeholder="TP"
                          style={{ ...inputStyle, padding: '5px 7px', fontSize: 11 }}
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSaveCTraderPositionSlTp(p.positionId)}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: 'none',
                            background: '#059669',
                            color: '#FFFFFF',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Save
                        </button>
                      </div>
                    )}
                  </div>
                ))}

                {ctraderOrders.slice(0, 8).map((o) => (
                  <div
                    key={o.orderId}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{o.symbol}</strong> · {o.side} {o.lots} lot {o.orderType}{' '}
                      {o.limitPrice ? `@ ${o.limitPrice}` : o.stopPrice ? `@ ${o.stopPrice}` : ''}
                    </span>
                    <button
                      type="button"
                      data-testid={`ctrader-cancel-ord-${o.orderId}`}
                      disabled={busy}
                      onClick={() => void handleCancelCTraderOrder(o.orderId)}
                      style={{
                        padding: '2px 7px',
                        borderRadius: 5,
                        border: '1px solid rgba(239,68,68,0.4)',
                        background: 'rgba(239,68,68,0.12)',
                        color: '#F87171',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : activeTab === 'trade' && canTradeDelta ? (
            <div data-testid="delta-live-trade-panel" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              {deltaBalances.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {deltaBalances.slice(0, 4).map((b) => (
                    <span
                      key={b.assetSymbol}
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: palette.surface,
                        border: `1px solid ${palette.border}`,
                      }}
                    >
                      {b.assetSymbol}: {b.availableBalance.toFixed(2)}
                    </span>
                  ))}
                </div>
              )}

              <form onSubmit={(e) => void handlePlaceDeltaOrder(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <button
                    type="button"
                    data-testid="delta-live-side-buy"
                    onClick={() => setDeltaSide('BUY')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: deltaSide === 'BUY' ? '#059669' : palette.surface,
                      color: deltaSide === 'BUY' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    BUY / LONG
                  </button>
                  <button
                    type="button"
                    data-testid="delta-live-side-sell"
                    onClick={() => setDeltaSide('SELL')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: deltaSide === 'SELL' ? '#DC2626' : palette.surface,
                      color: deltaSide === 'SELL' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    SELL / SHORT
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 6 }}>
                  <input
                    type="text"
                    data-testid="delta-live-symbol-input"
                    value={deltaSymbol}
                    onChange={(e) => setDeltaSymbol(e.target.value)}
                    placeholder="BTCUSD / ETHUSD"
                    style={inputStyle}
                  />
                  <input
                    type="number"
                    min="1"
                    step="1"
                    data-testid="delta-live-size-input"
                    value={deltaSize}
                    onChange={(e) => setDeltaSize(e.target.value)}
                    placeholder="Contracts"
                    style={inputStyle}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <select
                    value={deltaOrderType}
                    onChange={(e) => setDeltaOrderType(e.target.value as 'MARKET' | 'LIMIT' | 'STOP')}
                    style={inputStyle}
                  >
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT</option>
                    <option value="STOP">STOP</option>
                  </select>
                  <input
                    type="number"
                    step="any"
                    value={deltaPrice}
                    onChange={(e) => setDeltaPrice(e.target.value)}
                    placeholder={deltaOrderType === 'MARKET' ? 'Market fill' : 'Limit / Stop Price'}
                    disabled={deltaOrderType === 'MARKET'}
                    style={{ ...inputStyle, opacity: deltaOrderType === 'MARKET' ? 0.55 : 1 }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <input
                    type="number"
                    step="any"
                    value={deltaSl}
                    onChange={(e) => setDeltaSl(e.target.value)}
                    placeholder="Bracket SL (optional)"
                    style={inputStyle}
                  />
                  <input
                    type="number"
                    step="any"
                    value={deltaTp}
                    onChange={(e) => setDeltaTp(e.target.value)}
                    placeholder="Bracket TP (optional)"
                    style={inputStyle}
                  />
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: isLight ? '#B45309' : '#FBBF24', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="delta-live-arm-checkbox"
                    checked={deltaArmed}
                    onChange={(e) => setDeltaArmed(e.target.checked)}
                  />
                  <span>Arm real-money execution on Delta Exchange</span>
                </label>

                {statusMsg && (
                  <div
                    data-testid="broker-modal-status-msg"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      fontSize: 11.5,
                      fontWeight: 600,
                      background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                      border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                      color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                    }}
                  >
                    {statusMsg.text}
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="delta-live-submit-btn"
                  disabled={busy}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: deltaArmed ? (deltaSide === 'BUY' ? '#059669' : '#DC2626') : palette.surface,
                    color: deltaArmed ? '#FFFFFF' : palette.subText,
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: busy ? 'wait' : 'pointer',
                  }}
                >
                  {busy ? 'Submitting…' : `Place Live ${deltaSide} on Delta Exchange`}
                </button>
              </form>

              <div style={{ borderTop: `1px solid ${palette.border}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase' }}>
                    Positions ({deltaPositions.length}) · Open Orders ({deltaOrders.length})
                  </span>
                  <button
                    type="button"
                    disabled={deltaSyncing}
                    onClick={() => void handleSyncDeltaBook()}
                    style={{
                      background: 'transparent',
                      border: `1px solid ${palette.border}`,
                      borderRadius: 6,
                      padding: '3px 8px',
                      color: palette.text,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {deltaSyncing ? 'Syncing…' : 'Sync Delta'}
                  </button>
                </div>
                {deltaPositions.map((p) => (
                  <div
                    key={p.positionId}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{p.symbol}</strong> · {p.side} {p.size} @ {p.entryPrice.toFixed(2)}
                    </span>
                    <strong style={{ color: (p.unrealizedPnl ?? 0) >= 0 ? '#10B981' : '#F43F5E' }}>
                      {(p.unrealizedPnl ?? 0) >= 0 ? '+' : ''}{(p.unrealizedPnl ?? 0).toFixed(2)}
                    </strong>
                  </div>
                ))}
                {deltaOrders.slice(0, 8).map((o) => (
                  <div
                    key={o.orderId}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{o.symbol}</strong> · {o.side} {o.size} ({o.state})
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCancelDeltaOrder(o.orderId, o.productId)}
                      style={{
                        padding: '2px 7px',
                        borderRadius: 5,
                        border: '1px solid rgba(239,68,68,0.4)',
                        background: 'rgba(239,68,68,0.12)',
                        color: '#F87171',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : activeTab === 'trade' && canTradeCloudIndian && liveIndianExecId ? (
            <div data-testid="indian-broker-live-trade-panel" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <form onSubmit={(e) => void handlePlaceIndianLiveOrder(e)} style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <button
                    type="button"
                    data-testid="indian-live-side-buy"
                    onClick={() => setIndOrderSide('BUY')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: indOrderSide === 'BUY' ? '#059669' : palette.surface,
                      color: indOrderSide === 'BUY' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    BUY
                  </button>
                  <button
                    type="button"
                    data-testid="indian-live-side-sell"
                    onClick={() => setIndOrderSide('SELL')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: indOrderSide === 'SELL' ? '#DC2626' : palette.surface,
                      color: indOrderSide === 'SELL' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    SELL
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 6 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: 11, color: palette.subText }}>NSE Symbol</label>
                    <input
                      type="text"
                      data-testid="indian-live-symbol-input"
                      value={indOrderSymbol}
                      onChange={(e) => setIndOrderSymbol(e.target.value)}
                      placeholder="RELIANCE"
                      style={inputStyle}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: 11, color: palette.subText }}>Qty</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      data-testid="indian-live-qty-input"
                      value={indOrderQty}
                      onChange={(e) => setIndOrderQty(e.target.value)}
                      style={inputStyle}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <select
                    data-testid="indian-live-ordertype-select"
                    value={indOrderType}
                    onChange={(e) => setIndOrderType(e.target.value as 'MARKET' | 'LIMIT' | 'STOP')}
                    style={inputStyle}
                  >
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT</option>
                    <option value="STOP">STOP</option>
                  </select>
                  <select
                    data-testid="indian-live-product-select"
                    value={indOrderProduct}
                    onChange={(e) => setIndOrderProduct(e.target.value as 'INTRADAY' | 'DELIVERY' | 'MARGIN')}
                    style={inputStyle}
                  >
                    <option value="INTRADAY">INTRADAY (MIS)</option>
                    <option value="DELIVERY">DELIVERY (CNC)</option>
                    <option value="MARGIN">MARGIN (NRML)</option>
                  </select>
                </div>

                {indOrderType !== 'MARKET' && (
                  <input
                    type="number"
                    step="any"
                    data-testid="indian-live-price-input"
                    value={indOrderPrice}
                    onChange={(e) => setIndOrderPrice(e.target.value)}
                    placeholder="Limit / Trigger Price (INR)"
                    style={inputStyle}
                  />
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: isLight ? '#B45309' : '#FBBF24', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="indian-live-arm-checkbox"
                    checked={indArmed}
                    onChange={(e) => setIndArmed(e.target.checked)}
                  />
                  <span>Arm real-money execution on {broker.name}</span>
                </label>

                {statusMsg && (
                  <div
                    data-testid="broker-modal-status-msg"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      fontSize: 11.5,
                      fontWeight: 600,
                      background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                      border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                      color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                    }}
                  >
                    {statusMsg.text}
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="indian-live-submit-btn"
                  disabled={busy}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: indArmed ? (indOrderSide === 'BUY' ? '#059669' : '#DC2626') : palette.surface,
                    color: indArmed ? '#FFFFFF' : palette.subText,
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: busy ? 'wait' : 'pointer',
                  }}
                >
                  {busy ? 'Submitting…' : `Place Live ${indOrderSide} on ${broker.name}`}
                </button>
              </form>

              {/* Synced Positions & Order Book */}
              <div style={{ borderTop: `1px solid ${palette.border}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase' }}>
                    Live Positions ({indPositions.length}) · Orders ({indOrders.length})
                  </span>
                  <button
                    type="button"
                    data-testid="indian-live-sync-btn"
                    disabled={indSyncing}
                    onClick={() => void handleSyncIndianLiveBook()}
                    style={{
                      background: 'transparent',
                      border: `1px solid ${palette.border}`,
                      borderRadius: 6,
                      padding: '3px 8px',
                      color: palette.text,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {indSyncing ? 'Syncing…' : 'Sync Book'}
                  </button>
                </div>

                {indPositions.map((p) => (
                  <div
                    key={p.positionId}
                    data-testid={`indian-live-pos-${p.positionId}`}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{p.symbol}</strong> · {p.side} {p.qty} @ ₹{p.avgPrice.toFixed(2)}
                    </span>
                    <strong style={{ color: (p.unrealizedPnl ?? 0) >= 0 ? '#10B981' : '#F43F5E' }}>
                      {(p.unrealizedPnl ?? 0) >= 0 ? '+' : ''}₹{(p.unrealizedPnl ?? 0).toFixed(2)}
                    </strong>
                  </div>
                ))}

                {indOrders.slice(0, 8).map((o) => (
                  <div
                    key={o.orderId}
                    data-testid={`indian-live-ord-${o.orderId}`}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{o.symbol}</strong> · {o.side} {o.qty} ({o.status})
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCancelIndianLiveOrder(o.orderId)}
                      style={{
                        padding: '2px 7px',
                        borderRadius: 5,
                        border: '1px solid rgba(239,68,68,0.4)',
                        background: 'rgba(239,68,68,0.12)',
                        color: '#F87171',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : activeTab === 'terms' ? (
            <div data-testid="broker-modal-terms-panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ padding: 12, borderRadius: 10, background: palette.surface, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase', marginBottom: 4 }}>
                  Brokerage &amp; Tariff
                </div>
                <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>{broker.termsAndFees.brokerageSummary}</div>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: palette.surface, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase', marginBottom: 4 }}>
                  Supported Markets &amp; API Cost
                </div>
                <div style={{ fontSize: 12, lineHeight: 1.5, marginBottom: 4 }}>{broker.termsAndFees.segments}</div>
                <div style={{ fontSize: 11.5, color: palette.subText }}>{broker.termsAndFees.apiCost}</div>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: palette.surface, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase', marginBottom: 4 }}>
                  Session &amp; Security Policy
                </div>
                <div style={{ fontSize: 12, lineHeight: 1.5 }}>{broker.termsAndFees.sessionPolicy}</div>
              </div>
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: 'rgba(245, 158, 11, 0.1)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                  color: isLight ? '#92400E' : '#FCD34D',
                  fontSize: 11.5,
                  lineHeight: 1.55,
                }}
              >
                <strong>Risk &amp; Regulatory Warning:</strong> {broker.termsAndFees.riskNotice}
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('connect')}
                style={{
                  padding: '9px 12px',
                  borderRadius: 8,
                  border: `1px solid ${palette.border}`,
                  background: palette.surface,
                  color: palette.text,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Back to Connect
              </button>
            </div>
          ) : (
            <>
              {isWebGuest && !isSoonFlow && (
                <div
                  data-testid="broker-modal-web-guest-signin-banner"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: '1px solid rgba(56, 189, 248, 0.42)',
                    background: isLight ? 'rgba(56, 189, 248, 0.08)' : 'rgba(56, 189, 248, 0.11)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: palette.text }}>
                      Sign in required to connect {broker.name}
                    </div>
                    <div style={{ fontSize: 11, color: palette.subText, marginTop: 2 }}>
                      Your encrypted broker connection stays tied to your TradingIceberg account across devices.
                    </div>
                  </div>
                  <a
                    href={sharedCloudSyncClient.getWebSsoLoginUrl()}
                    data-testid="broker-modal-web-signin-cta"
                    style={{
                      padding: '6px 12px',
                      borderRadius: 7,
                      background: '#2962FF',
                      color: '#FFFFFF',
                      fontSize: 11.5,
                      fontWeight: 800,
                      textDecoration: 'none',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Sign In on TradingIceberg
                  </a>
                </div>
              )}

              {/* Encryption & Scope Reassurance Line */}
              <div style={{ fontSize: 12.5, color: palette.subText, lineHeight: 1.5 }}>
                {broker.permissionNote}
              </div>

              {/* Unified Connection Purpose Selector (Data Feed / Live Trading / Both) */}
              {!isSoonFlow && (
                <div
                  data-testid="broker-connection-purpose-selector"
                  style={{
                    padding: '9px 10px',
                    borderRadius: 10,
                    border: `1px solid ${palette.border}`,
                    background: palette.surface,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 11, fontWeight: 800, color: palette.text }}>
                      Use this broker for
                    </span>
                    <span style={{ fontSize: 10, fontWeight: 700, color: broker.accentColor }}>
                      {BROKER_PURPOSE_OPTIONS.find((o) => o.id === connectionPurpose)?.shortLabel}
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 5 }}>
                    {BROKER_PURPOSE_OPTIONS.map((opt) => {
                      const lockedByComingSoon = !isLiveBrokerExecutionEnabled() && opt.id !== 'data';
                      const effectivePurpose = isLiveBrokerExecutionEnabled() ? connectionPurpose : 'data';
                      const active = effectivePurpose === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`broker-purpose-${opt.id}`}
                          aria-pressed={active}
                          disabled={busy || lockedByComingSoon}
                          onClick={() => void handleSelectConnectionPurpose(opt.id)}
                          style={{
                            padding: '6px 6px',
                            borderRadius: 7,
                            border: `1px solid ${active ? broker.accentColor : palette.border}`,
                            background: active ? `${broker.accentColor}22` : palette.inputBg,
                            color: active ? palette.text : palette.subText,
                            fontSize: 11,
                            fontWeight: active ? 800 : 600,
                            opacity: lockedByComingSoon ? 0.5 : 1,
                            cursor: lockedByComingSoon ? 'not-allowed' : busy ? 'wait' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 4,
                          }}
                        >
                          <span>{opt.label}</span>
                          {lockedByComingSoon && (
                            <span style={{ fontSize: 9, fontWeight: 800, color: '#F59E0B' }}>SOON</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ fontSize: 10.5, color: !isLiveBrokerExecutionEnabled() ? '#F59E0B' : palette.subText, lineHeight: 1.4 }}>
                    {!isLiveBrokerExecutionEnabled()
                      ? 'Live Execution · Coming Soon — Broker connections currently power Live Chart Data Feeds; use Paper Trading for simulated orders.'
                      : BROKER_PURPOSE_OPTIONS.find((o) => o.id === connectionPurpose)?.hint}
                  </div>
                </div>
              )}

              {/* Isolated Vault Badge (preserves testid for Live Broker isolation) */}
              {useDesktopLiveFlow && (
                <div
                  data-testid="trading-vault-isolation-badge"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '5px 9px',
                    borderRadius: 8,
                    background: 'rgba(16, 185, 129, 0.1)',
                    border: '1px solid rgba(16, 185, 129, 0.3)',
                    color: isLight ? '#047857' : '#34D399',
                    alignSelf: 'flex-start',
                  }}
                >
                  <ShieldCheck size={12} />
                  <span>
                    {connectionPurpose === 'data'
                      ? 'Data Feed Only · Live Order Execution Locked'
                      : connectionPurpose === 'trading'
                        ? 'Separate from Chart Data API · Isolated Trading Vault'
                        : 'Data + Live Trading · Encrypted Vault'}
                  </span>
                </div>
              )}

              {/* ---------------- BRANCH A: DESKTOP LIVE BROKERS (FYERS / COINDCX / MT5) ---------------- */}
              {useDesktopLiveFlow && liveBrokerId && (
                <form
                  onSubmit={(e) => void handleDesktopSaveAndVerify(e)}
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  {summary?.connected && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'rgba(16, 185, 129, 0.1)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: isLight ? '#047857' : '#34D399' }}>
                        <CheckCircle2 size={14} />
                        <span>Connected{summary.accountId ? ` (${summary.accountId})` : ''}</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDesktopDisconnect(false)}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: `1px solid ${palette.border}`,
                            background: 'transparent',
                            color: palette.subText,
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <Unplug size={11} /> Disconnect
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDesktopDisconnect(true)}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: '1px solid rgba(239,68,68,0.4)',
                            background: 'rgba(239,68,68,0.1)',
                            color: '#F87171',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <Trash2 size={11} /> Wipe Keys
                        </button>
                      </div>
                    </div>
                  )}

                  {!summary?.connected &&
                    ((liveBrokerId === 'FYERS' && cloudConn?.connected) ||
                      (liveBrokerId === 'COINDCX' && cloudCoinDcxStatus?.connected)) && (
                      <div
                        data-testid="desktop-cloud-synced-broker-banner"
                        style={{
                          padding: '8px 10px',
                          borderRadius: 9,
                          background: 'rgba(56, 189, 248, 0.1)',
                          border: '1px solid rgba(56, 189, 248, 0.35)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 11.5,
                            fontWeight: 700,
                            color: isLight ? '#0369A1' : '#38BDF8',
                          }}
                        >
                          <CheckCircle2 size={14} />
                          <span>
                            Connected via Cloud Sync (Desktop · Web · Mobile)
                            {liveBrokerId === 'FYERS' && cloudConn?.clientLabel
                              ? ` · ${cloudConn.clientLabel}`
                              : liveBrokerId === 'COINDCX' && cloudCoinDcxStatus?.maskedKey
                                ? ` · ${cloudCoinDcxStatus.maskedKey}`
                                : ''}
                          </span>
                        </div>
                        <button
                          type="button"
                          data-testid="desktop-cloud-disconnect-btn"
                          disabled={busy}
                          onClick={() => void handleDesktopCloudDisconnect()}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: '1px solid rgba(239,68,68,0.4)',
                            background: 'rgba(239,68,68,0.1)',
                            color: '#F87171',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <Trash2 size={11} /> Disconnect Cloud
                        </button>
                      </div>
                    )}

                  {liveBrokerId === 'FYERS' && (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>FYERS App ID</label>
                        <input
                          type="text"
                          value={appId}
                          onChange={(e) => setAppId(e.target.value)}
                          placeholder={summary?.appIdMasked || 'e.g. XXXXXXXXXX-100'}
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>App Secret</label>
                        <div style={{ position: 'relative' }}>
                          <input
                            type={revealedFields['fyers-app-secret'] ? 'text' : 'password'}
                            value={appSecret}
                            onChange={(e) => setAppSecret(e.target.value)}
                            placeholder="Paste FYERS App Secret"
                            autoComplete="off"
                            style={{ ...inputStyle, paddingRight: 36 }}
                          />
                          <button
                            type="button"
                            data-testid="toggle-fyers-app-secret-visibility"
                            aria-label={revealedFields['fyers-app-secret'] ? 'Hide App Secret' : 'Show App Secret'}
                            onClick={() => toggleFieldReveal('fyers-app-secret')}
                            style={{
                              position: 'absolute',
                              right: 8,
                              top: '50%',
                              transform: 'translateY(-50%)',
                              border: 'none',
                              background: 'transparent',
                              color: palette.subText,
                              cursor: 'pointer',
                              padding: 4,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {revealedFields['fyers-app-secret'] ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid="broker-oauth-login-btn"
                        disabled={oauthBusy || busy}
                        onClick={() => void handleDesktopOAuthLogin()}
                        style={{
                          padding: '9px 12px',
                          borderRadius: 8,
                          border: `1px solid ${broker.accentColor}88`,
                          background: `${broker.accentColor}1E`,
                          color: palette.text,
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: oauthBusy ? 'wait' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                        }}
                      >
                        {oauthBusy ? <Loader2 size={14} /> : <ExternalLink size={14} />}
                        <span>{oauthBusy ? 'Waiting for FYERS login...' : '1-Click Browser OAuth Login with FYERS'}</span>
                      </button>
                    </>
                  )}

                  {liveBrokerId === 'COINDCX' && (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>API Key</label>
                        <div style={{ position: 'relative' }}>
                          <input
                            type={revealedFields['coindcx-api-key'] ? 'text' : 'password'}
                            data-testid="desktop-coindcx-api-key-input"
                            value={apiKey}
                            onChange={(e) => setApiKey(e.target.value)}
                            placeholder={summary?.apiKeyMasked || 'Paste CoinDCX Trading API Key'}
                            autoComplete="off"
                            style={{ ...inputStyle, paddingRight: 36 }}
                          />
                          <button
                            type="button"
                            data-testid="toggle-coindcx-api-key-visibility"
                            aria-label={revealedFields['coindcx-api-key'] ? 'Hide API Key' : 'Show API Key'}
                            onClick={() => toggleFieldReveal('coindcx-api-key')}
                            style={{
                              position: 'absolute',
                              right: 8,
                              top: '50%',
                              transform: 'translateY(-50%)',
                              border: 'none',
                              background: 'transparent',
                              color: palette.subText,
                              cursor: 'pointer',
                              padding: 4,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {revealedFields['coindcx-api-key'] ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>API Secret</label>
                        <div style={{ position: 'relative' }}>
                          <input
                            type={revealedFields['coindcx-api-secret'] ? 'text' : 'password'}
                            data-testid="desktop-coindcx-api-secret-input"
                            value={apiSecret}
                            onChange={(e) => setApiSecret(e.target.value)}
                            placeholder="Paste CoinDCX API Secret"
                            autoComplete="off"
                            style={{ ...inputStyle, paddingRight: 36 }}
                          />
                          <button
                            type="button"
                            data-testid="toggle-coindcx-api-secret-visibility"
                            aria-label={revealedFields['coindcx-api-secret'] ? 'Hide API Secret' : 'Show API Secret'}
                            onClick={() => toggleFieldReveal('coindcx-api-secret')}
                            style={{
                              position: 'absolute',
                              right: 8,
                              top: '50%',
                              transform: 'translateY(-50%)',
                              border: 'none',
                              background: 'transparent',
                              color: palette.subText,
                              cursor: 'pointer',
                              padding: 4,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {revealedFields['coindcx-api-secret'] ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>
                      </div>
                      <label
                        data-testid="coindcx-withdraw-off-attest-label"
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 8,
                          padding: '9px 11px',
                          borderRadius: 9,
                          border: `1px solid ${
                            coindcxWithdrawOffConfirmed
                              ? 'rgba(16,185,129,0.45)'
                              : 'rgba(245,158,11,0.45)'
                          }`,
                          background: coindcxWithdrawOffConfirmed
                            ? 'rgba(16,185,129,0.08)'
                            : 'rgba(245,158,11,0.08)',
                          cursor: 'pointer',
                          fontSize: 11.5,
                          lineHeight: 1.45,
                          color: palette.text,
                        }}
                      >
                        <input
                          type="checkbox"
                          data-testid="coindcx-withdraw-off-checkbox"
                          checked={coindcxWithdrawOffConfirmed}
                          onChange={(e) => {
                            setCoindcxWithdrawOffConfirmed(e.target.checked);
                            if (
                              e.target.checked &&
                              statusMsg &&
                              !statusMsg.ok &&
                              /withdrawal/i.test(statusMsg.text)
                            ) {
                              setStatusMsg(null);
                            }
                          }}
                          style={{
                            marginTop: 2,
                            accentColor: '#10B981',
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        />
                        <span>
                          <strong>Safety confirmation (required):</strong> I confirm that{' '}
                          <strong>Withdrawal permission is DISABLED</strong> on this CoinDCX API key
                          (Read + Trade only).
                        </span>
                      </label>
                    </>
                  )}

                  {liveBrokerId === 'EXNESS' && (
                    <>
                      <Mt5BridgePanel
                        lockedMode="bridge"
                        theme={{
                          bg: palette.bg,
                          surface: palette.surface,
                          border: palette.border,
                          text: palette.text,
                          subText: palette.subText,
                          inputBg: palette.inputBg,
                          inputBorder: palette.border,
                          accent: broker.accentColor,
                          green: isLight ? '#059669' : '#34D399',
                          red: isLight ? '#DC2626' : '#F87171',
                        }}
                        connectionPurpose={connectionPurpose}
                        allowLiveExecution={badge === 'LIVE'}
                        defaultSymbol={selectedSymbol || 'XAUUSD'}
                        onPurposeChange={(next) => setConnectionPurpose(next)}
                        onStatusChange={() => bumpTradingBrokerVaultVersion()}
                      />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>MT5 / Exness Account ID (Optional Manual Link)</label>
                        <input
                          type="text"
                          value={accountId}
                          onChange={(e) => setAccountId(e.target.value)}
                          placeholder="e.g. 142589103"
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>MT5 Trade Server</label>
                        <input
                          type="text"
                          value={server}
                          onChange={(e) => setServer(e.target.value)}
                          placeholder="e.g. Exness-MT5Real7"
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                    </>
                  )}

                  {/* Collapsible Advanced Technical Fields */}
                  <div>
                    <button
                      type="button"
                      data-testid="broker-advanced-toggle-btn"
                      onClick={() => setAdvancedOpen((v) => !v)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: palette.subText,
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        padding: '2px 0',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      {advancedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span>Advanced settings (Manual Token / Bridge / Redirect URI)</span>
                    </button>

                    {advancedOpen && (
                      <div
                        style={{
                          marginTop: 8,
                          padding: 10,
                          borderRadius: 9,
                          background: palette.surface,
                          border: `1px solid ${palette.border}`,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        {liveBrokerId === 'FYERS' && (
                          <>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>Manual Access Token (optional)</label>
                              <input
                                type="password"
                                value={accessToken}
                                onChange={(e) => setAccessToken(e.target.value)}
                                placeholder="Paste existing FYERS v3 access token"
                                style={inputStyle}
                              />
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>
                                15-Day Refresh Token &amp; 4-Digit PIN (for auto-refresh)
                              </label>
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 92px', gap: 6 }}>
                                <input
                                  type="password"
                                  data-testid="broker-fyers-refresh-token-input"
                                  value={fyersRefreshToken}
                                  onChange={(e) => setFyersRefreshToken(e.target.value)}
                                  placeholder="Refresh token (optional)"
                                  style={inputStyle}
                                />
                                <input
                                  type="password"
                                  data-testid="broker-fyers-pin-input"
                                  value={fyersPin}
                                  onChange={(e) => setFyersPin(e.target.value)}
                                  placeholder="PIN"
                                  maxLength={8}
                                  style={inputStyle}
                                />
                              </div>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>OAuth Redirect URI</label>
                              <input
                                type="text"
                                value={redirectUri}
                                onChange={(e) => setRedirectUri(e.target.value)}
                                style={inputStyle}
                              />
                            </div>
                          </>
                        )}
                        {liveBrokerId === 'EXNESS' && (
                          <>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>
                                MT5 Execution Bridge URL (HTTPS or http://127.0.0.1)
                              </label>
                              <input
                                type="text"
                                value={executionBaseUrl}
                                onChange={(e) => setExecutionBaseUrl(e.target.value)}
                                placeholder="https://your-mt5-bridge.example.com or http://127.0.0.1:8787"
                                style={inputStyle}
                              />
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>Bridge Bearer API Key</label>
                              <input
                                type="password"
                                value={apiKey}
                                onChange={(e) => setApiKey(e.target.value)}
                                placeholder="Optional MT5 bridge auth token"
                                style={inputStyle}
                              />
                            </div>
                          </>
                        )}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <label style={{ fontSize: 11, color: palette.subText }}>Account Label</label>
                          <input
                            type="text"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            style={inputStyle}
                          />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <label style={{ fontSize: 11, color: palette.subText }}>Partner OAuth Login URL (optional)</label>
                          <input
                            type="text"
                            value={partnerLoginUrl}
                            onChange={(e) => setPartnerLoginUrl(e.target.value)}
                            placeholder="https://..."
                            style={inputStyle}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Vela "Where do I find my key?" Collapsible Row */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                        <button
                          type="button"
                          onClick={() => openPortalSafe(broker.portalUrl)}
                          style={{
                            alignSelf: 'flex-start',
                            background: 'transparent',
                            border: 'none',
                            color: broker.accentColor,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <ExternalLink size={12} />
                          <span>{broker.portalLabel}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 6,
                        background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                        color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                      }}
                    >
                      {statusMsg.ok ? <CheckCircle2 size={14} style={{ flexShrink: 0, marginTop: 1 }} /> : <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 1 }} />}
                      <span>{statusMsg.text}</span>
                    </div>
                  )}

                  {!isLiveBrokerExecutionEnabled() && liveBrokerId === 'COINDCX' && (
                    <div
                      data-testid="broker-coindcx-coming-soon-banner"
                      style={{
                        padding: '9px 11px',
                        borderRadius: 8,
                        background: 'rgba(245, 158, 11, 0.14)',
                        border: '1px solid rgba(245, 158, 11, 0.45)',
                        color: isLight ? '#B45309' : '#FCD34D',
                        fontSize: 11,
                        fontWeight: 700,
                        lineHeight: 1.45,
                      }}
                    >
                      <strong>{LIVE_EXECUTION_COMING_SOON_TITLE}:</strong> {LIVE_EXECUTION_COMING_SOON_MESSAGE}
                    </div>
                  )}

                  {/* Full-width Vela Primary CTA */}
                  <button
                    type="submit"
                    data-testid="broker-verify-connect-btn"
                    disabled={busy || oauthBusy || (!isLiveBrokerExecutionEnabled() && liveBrokerId === 'COINDCX')}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isLight ? '#0F172A' : '#E5E7EB',
                      color: isLight ? '#FFFFFF' : '#0F172A',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor:
                        !isLiveBrokerExecutionEnabled() && liveBrokerId === 'COINDCX'
                          ? 'not-allowed'
                          : busy
                            ? 'wait'
                            : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                      opacity: busy || (!isLiveBrokerExecutionEnabled() && liveBrokerId === 'COINDCX') ? 0.55 : 1,
                    }}
                  >
                    <Plug size={14} />
                    <span>
                      {!isLiveBrokerExecutionEnabled() && liveBrokerId === 'COINDCX'
                        ? 'Live Execution · Coming Soon'
                        : busy
                          ? `Connecting ${broker.name}...`
                          : `Connect ${broker.name}`}
                    </span>
                  </button>
                </form>
              )}

              {/* ---------------- BRANCH B: CLOUD INDIAN DATA BROKERS ---------------- */}
              {useCloudIndianFlow && indianMeta && (
                <form
                  onSubmit={(e) => void handleCloudSubmitConnect(e)}
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  {cloudConn?.connected && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'rgba(16, 185, 129, 0.1)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: isLight ? '#047857' : '#34D399' }}>
                        <CheckCircle2 size={14} />
                        <span>
                          Connected ({cloudConn.clientLabel || indianMeta.shortName})
                          {cloudConn.isPrimary ? ' · Primary' : ''}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 5 }}>
                        {!cloudConn.isPrimary && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCloudSetPrimary()}
                            style={{
                              padding: '4px 8px',
                              borderRadius: 6,
                              border: `1px solid ${broker.accentColor}`,
                              background: `${broker.accentColor}20`,
                              color: palette.text,
                              fontSize: 10.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                            }}
                          >
                            <Star size={10} /> Primary
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleCloudDisconnect()}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: '1px solid rgba(239,68,68,0.4)',
                            background: 'rgba(239,68,68,0.1)',
                            color: '#F87171',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                          }}
                        >
                          <Trash2 size={10} /> Unlink
                        </button>
                      </div>
                    </div>
                  )}

                  {(indianMeta.supportsCodeExchange ||
                    indianMeta.id === 'samco' ||
                    indianMeta.id === 'angelone' ||
                    indianMeta.id === 'motilal') && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => setCloudConnectMode('oauth')}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${cloudConnectMode === 'oauth' ? broker.accentColor : palette.border}`,
                          background: cloudConnectMode === 'oauth' ? `${broker.accentColor}22` : palette.surface,
                          color: palette.text,
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 5,
                        }}
                      >
                        <Link2 size={12} /> Direct Login
                      </button>
                      <button
                        type="button"
                        onClick={() => setCloudConnectMode('manual')}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${cloudConnectMode === 'manual' ? broker.accentColor : palette.border}`,
                          background: cloudConnectMode === 'manual' ? `${broker.accentColor}22` : palette.surface,
                          color: palette.text,
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 5,
                        }}
                      >
                        <KeyRound size={12} /> Manual Token
                      </button>
                    </div>
                  )}

                  {indianMeta.fields.map((f) => {
                    if (cloudConnectMode === 'oauth' && indianMeta.supportsCodeExchange && f.key === 'accessToken') return null;
                    if (cloudConnectMode === 'oauth' && (indianMeta.id === 'angelone' || indianMeta.id === 'motilal') && f.key === 'accessToken') return null;
                    if (cloudConnectMode === 'oauth' && indianMeta.id === 'samco' && f.key === 'sessionToken') return null;
                    if (cloudConnectMode === 'manual' && indianMeta.id === 'samco' && (f.key === 'password' || f.key === 'yob')) return null;
                    if (cloudConnectMode === 'manual' && (indianMeta.id === 'angelone' || indianMeta.id === 'motilal') && (f.key === 'password' || f.key === 'totp')) return null;
                    const maskable = Boolean(f.secret || /key|secret|token|password|pin/i.test(f.key));
                    const revealKey = `cloud-${indianMeta.id}-${f.key}`;
                    const isRevealed = Boolean(revealedFields[revealKey]);
                    return (
                      <div key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>{f.label}</label>
                        <div style={{ position: 'relative' }}>
                          <input
                            type={maskable ? (isRevealed ? 'text' : 'password') : 'text'}
                            data-testid={`desktop-cloud-broker-field-${f.key}`}
                            value={cloudFields[f.key] || ''}
                            onChange={(e) => setCloudFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                            placeholder={f.placeholder}
                            autoComplete="off"
                            style={maskable ? { ...inputStyle, paddingRight: 36 } : inputStyle}
                          />
                          {maskable && (
                            <button
                              type="button"
                              data-testid={`toggle-cloud-field-${f.key}-visibility`}
                              aria-label={isRevealed ? `Hide ${f.label}` : `Show ${f.label}`}
                              onClick={() => toggleFieldReveal(revealKey)}
                              style={{
                                position: 'absolute',
                                right: 8,
                                top: '50%',
                                transform: 'translateY(-50%)',
                                border: 'none',
                                background: 'transparent',
                                color: palette.subText,
                                cursor: 'pointer',
                                padding: 4,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {cloudConnectMode === 'oauth' && indianMeta.supportsCodeExchange && (() => {
                    const cloudServerBase = sharedCloudSyncClient.getState().serverUrl || DEFAULT_CLOUD_SYNC_URL;
                    const defaultCallbackUrl = buildCloudBrokerCallbackUrl(cloudServerBase, indianMeta.id);
                    const codeParam = getIndianBrokerCodeParamName(indianMeta.id);
                    return (
                      <>
                        {/* Step 1: Show exact Redirect URL to configure in Broker App Dashboard */}
                        <div
                          data-testid="desktop-cloud-callback-url-box"
                          style={{
                            borderRadius: 8,
                            border: `1px solid ${palette.border}`,
                            background: palette.surface,
                            padding: '8px 10px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: palette.text }}>
                              Step 1 · Redirect URL (set in {indianMeta.name} App)
                            </span>
                            <button
                              type="button"
                              data-testid="desktop-cloud-copy-callback-btn"
                              onClick={() => {
                                try {
                                  void navigator.clipboard?.writeText(defaultCallbackUrl);
                                } catch {
                                  // Ignore clipboard errors in headless tests
                                }
                                setCloudRedirectCopied(true);
                                window.setTimeout(() => setCloudRedirectCopied(false), 2000);
                              }}
                              style={{
                                border: `1px solid ${palette.border}`,
                                background: palette.pillBg,
                                color: cloudRedirectCopied ? '#10B981' : palette.text,
                                borderRadius: 6,
                                padding: '2px 8px',
                                fontSize: 10.5,
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                              }}
                            >
                              {cloudRedirectCopied ? <Check size={11} /> : <Copy size={11} />}
                              <span>{cloudRedirectCopied ? 'Copied' : 'Copy'}</span>
                            </button>
                          </div>
                          <code
                            style={{
                              fontSize: 10.5,
                              color: '#38BDF8',
                              wordBreak: 'break-all',
                              background: palette.inputBg,
                              borderRadius: 6,
                              padding: '5px 7px',
                              border: `1px solid ${palette.border}`,
                            }}
                          >
                            {defaultCallbackUrl}
                          </code>
                          {indianMeta.id === 'fyers' && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <button
                                type="button"
                                data-testid="desktop-cloud-custom-redirect-toggle"
                                onClick={() => setCloudCustomRedirectOpen((v) => !v)}
                                style={{
                                  alignSelf: 'flex-start',
                                  border: 'none',
                                  background: 'transparent',
                                  padding: 0,
                                  color: palette.subText,
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  textDecoration: 'underline',
                                }}
                              >
                                {cloudCustomRedirectOpen
                                  ? 'Hide custom FYERS Redirect URL'
                                  : 'Already using https://fyers.in/ as Redirect URL?'}
                              </button>
                              {cloudCustomRedirectOpen && (
                                <input
                                  type="text"
                                  data-testid="desktop-cloud-custom-redirect-input"
                                  value={cloudCustomRedirectUri}
                                  onChange={(e) => setCloudCustomRedirectUri(e.target.value)}
                                  placeholder="e.g. https://fyers.in/ or https://trade.fyers.in/api-login/redirect-uri/index.html"
                                  autoComplete="off"
                                  style={{ ...inputStyle, fontSize: 11.5, padding: '7px 9px' }}
                                />
                              )}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={oauthBusy || busy}
                          onClick={() => void handleCloudOpenDirectLogin()}
                          style={{
                            padding: '8px 12px',
                            borderRadius: 8,
                            border: `1px solid ${broker.accentColor}88`,
                            background: `${broker.accentColor}1C`,
                            color: palette.text,
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: oauthBusy ? 'wait' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                          }}
                        >
                          <ExternalLink size={13} />
                          <span>Step 2 · {indianMeta.directLoginButtonLabel}</span>
                        </button>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label style={{ fontSize: 12, fontWeight: 600 }}>
                            Step 3 · Auth Code (or Redirected URL with ?{codeParam}=...)
                          </label>
                          <input
                            type="text"
                            data-testid="desktop-cloud-oauth-code-input"
                            value={cloudAuthCodeOrUrl}
                            onChange={(e) => setCloudAuthCodeOrUrl(e.target.value)}
                            placeholder={`Auto-fills after login, or paste ${codeParam} / full ?${codeParam}=... URL`}
                            autoComplete="off"
                            style={inputStyle}
                          />
                        </div>
                      </>
                    );
                  })()}

                  {/* Vela "Where do I find my key?" Collapsible Row */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                        <button
                          type="button"
                          onClick={() => openPortalSafe(broker.portalUrl)}
                          style={{
                            alignSelf: 'flex-start',
                            background: 'transparent',
                            border: 'none',
                            color: broker.accentColor,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <ExternalLink size={12} />
                          <span>{broker.portalLabel}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                        color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                      }}
                    >
                      {statusMsg.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="broker-verify-connect-btn"
                    disabled={busy || oauthBusy}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isLight ? '#0F172A' : '#E5E7EB',
                      color: isLight ? '#FFFFFF' : '#0F172A',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                    }}
                  >
                    <Plug size={14} />
                    <span>{busy ? `Connecting ${broker.name}...` : `Connect ${broker.name}`}</span>
                  </button>
                </form>
              )}

              {/* ---------------- BRANCH B2: DELTA EXCHANGE INDIA V2 HMAC ---------------- */}
              {useDeltaFlow && (
                <form
                  data-testid="delta-connect-form"
                  onSubmit={(e) => void handleDeltaConnect(e)}
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  {deltaStatus?.connected && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'rgba(16, 185, 129, 0.1)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: isLight ? '#047857' : '#34D399' }}>
                        <CheckCircle2 size={14} />
                        <span>
                          Connected ({deltaStatus.maskedKey || 'API'} · {deltaStatus.environment === 'india' ? 'India' : 'Global'})
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeltaDisconnect()}
                        style={{
                          padding: '4px 8px',
                          borderRadius: 6,
                          border: '1px solid rgba(239,68,68,0.4)',
                          background: 'rgba(239,68,68,0.1)',
                          color: '#F87171',
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                        }}
                      >
                        <Trash2 size={10} /> Wipe Keys
                      </button>
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    {(['india', 'global'] as const).map((envOption) => (
                      <button
                        key={envOption}
                        type="button"
                        data-testid={`delta-env-${envOption}`}
                        onClick={() => setDeltaEnv(envOption)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${deltaEnv === envOption ? broker.accentColor : palette.border}`,
                          background: deltaEnv === envOption ? `${broker.accentColor}22` : palette.surface,
                          color: palette.text,
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {envOption === 'india' ? 'Delta India (FIU)' : 'Delta Global'}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>Delta API Key</label>
                    <div style={{ position: 'relative' }}>
                      <input
                        type={revealedFields['delta-api-key'] ? 'text' : 'password'}
                        data-testid="delta-api-key-input"
                        value={deltaKey}
                        onChange={(e) => setDeltaKey(e.target.value)}
                        placeholder={deltaStatus?.maskedKey || 'Paste Delta Exchange v2 API Key'}
                        autoComplete="off"
                        style={{ ...inputStyle, paddingRight: 36 }}
                      />
                      <button
                        type="button"
                        data-testid="toggle-delta-api-key-visibility"
                        aria-label={revealedFields['delta-api-key'] ? 'Hide Delta API Key' : 'Show Delta API Key'}
                        onClick={() => toggleFieldReveal('delta-api-key')}
                        style={{
                          position: 'absolute',
                          right: 8,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          border: 'none',
                          background: 'transparent',
                          color: palette.subText,
                          cursor: 'pointer',
                          padding: 4,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {revealedFields['delta-api-key'] ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>Delta API Secret</label>
                    <div style={{ position: 'relative' }}>
                      <input
                        type={revealedFields['delta-api-secret'] ? 'text' : 'password'}
                        data-testid="delta-api-secret-input"
                        value={deltaSecret}
                        onChange={(e) => setDeltaSecret(e.target.value)}
                        placeholder="Paste Delta Exchange API Secret"
                        autoComplete="off"
                        style={{ ...inputStyle, paddingRight: 36 }}
                      />
                      <button
                        type="button"
                        data-testid="toggle-delta-api-secret-visibility"
                        aria-label={revealedFields['delta-api-secret'] ? 'Hide Delta API Secret' : 'Show Delta API Secret'}
                        onClick={() => toggleFieldReveal('delta-api-secret')}
                        style={{
                          position: 'absolute',
                          right: 8,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          border: 'none',
                          background: 'transparent',
                          color: palette.subText,
                          cursor: 'pointer',
                          padding: 4,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {revealedFields['delta-api-secret'] ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>Default Leverage</label>
                    <input
                      type="number"
                      min="1"
                      max="100"
                      value={deltaDefaultLev}
                      onChange={(e) => setDeltaDefaultLev(e.target.value)}
                      style={inputStyle}
                    />
                  </div>

                  {/* Vela "Where do I find my key?" Collapsible Row */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                        <button
                          type="button"
                          onClick={() => openPortalSafe(broker.portalUrl)}
                          style={{
                            alignSelf: 'flex-start',
                            background: 'transparent',
                            border: 'none',
                            color: broker.accentColor,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <ExternalLink size={12} />
                          <span>{broker.portalLabel}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                        color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                      }}
                    >
                      {statusMsg.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="broker-verify-connect-btn"
                    disabled={busy}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isLight ? '#0F172A' : '#E5E7EB',
                      color: isLight ? '#FFFFFF' : '#0F172A',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                    }}
                  >
                    <Plug size={14} />
                    <span>{busy ? 'Verifying Delta API...' : 'Connect Delta Exchange'}</span>
                  </button>
                </form>
              )}

              {/* ---------------- BRANCH B3: SPOTWARE cTRADER OPEN API V2 (24/7 CLOUD FOREX) ---------------- */}
              {useCTraderFlow && (
                <form
                  data-testid="ctrader-connect-form"
                  onSubmit={(e) => void handleCTraderConnect(e)}
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  {ctraderStatus?.connected && (
                    <div
                      style={{
                        padding: '9px 10px',
                        borderRadius: 9,
                        background: 'rgba(16, 185, 129, 0.1)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: isLight ? '#047857' : '#34D399' }}>
                          <CheckCircle2 size={14} />
                          <span>{ctraderStatus.maskedLabel || 'cTrader Connected'}</span>
                        </div>
                        <button
                          type="button"
                          data-testid="ctrader-disconnect-btn"
                          disabled={busy}
                          onClick={() => void handleCTraderDisconnect()}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: '1px solid rgba(239,68,68,0.4)',
                            background: 'rgba(239,68,68,0.1)',
                            color: '#F87171',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                          }}
                        >
                          <Trash2 size={10} /> Wipe Tokens
                        </button>
                      </div>

                      {ctraderStatus.accounts.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label style={{ fontSize: 11, fontWeight: 700, color: palette.subText }}>
                            Active cTrader Account ({ctraderStatus.accounts.length} discovered)
                          </label>
                          <select
                            data-testid="ctrader-account-select"
                            disabled={busy}
                            value={String(ctraderStatus.selectedAccountId ?? '')}
                            onChange={(e) => void handleCTraderSwitchAccount(Number(e.target.value))}
                            style={inputStyle}
                          >
                            {ctraderStatus.accounts.map((acc) => (
                              <option key={acc.ctidTraderAccountId} value={String(acc.ctidTraderAccountId)}>
                                [{acc.isLive ? 'LIVE' : 'DEMO'}] {acc.brokerTitleShort} #{acc.traderLogin ?? acc.ctidTraderAccountId} ({acc.depositCurrency})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Demo vs Live Preference */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    {(['demo', 'live'] as const).map((envOption) => (
                      <button
                        key={envOption}
                        type="button"
                        data-testid={`ctrader-env-${envOption}`}
                        onClick={() => setCtraderEnv(envOption)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${ctraderEnv === envOption ? broker.accentColor : palette.border}`,
                          background: ctraderEnv === envOption ? `${broker.accentColor}22` : palette.surface,
                          color: palette.text,
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {envOption === 'demo' ? 'Demo Account (Safe)' : 'Live Account (Real)'}
                      </button>
                    ))}
                  </div>

                  {/* Step 1: 1-Click OAuth Launch */}
                  <button
                    type="button"
                    data-testid="ctrader-oauth-btn"
                    disabled={oauthBusy || busy}
                    onClick={() => void handleCTraderOpenOAuth()}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: `1px solid ${broker.accentColor}`,
                      background: `${broker.accentColor}22`,
                      color: isLight ? '#047857' : '#34D399',
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: oauthBusy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                    }}
                  >
                    <ExternalLink size={14} />
                    <span>{oauthBusy ? 'Opening cTrader ID...' : 'Sign in with cTrader ID (OAuth 2.0)'}</span>
                  </button>

                  {/* Step 2: Paste OAuth Code / Redirect URL */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>Authorization Code or Redirect URL</label>
                    <input
                      type="text"
                      data-testid="ctrader-auth-code-input"
                      value={ctraderAuthCode}
                      onChange={(e) => setCtraderAuthCode(e.target.value)}
                      placeholder="Paste code or full callback URL after approving cTrader ID"
                      autoComplete="off"
                      style={inputStyle}
                    />
                  </div>

                  {/* Collapsible BYOK Developer App / Direct Token Section */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="ctrader-byok-toggle"
                      onClick={() => setCtraderByokOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span>Use my own cTrader Open API App / Access Token</span>
                      {ctraderByokOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                    {ctraderByokOpen && (
                      <div style={{ padding: '0 11px 11px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <label style={{ fontSize: 11.5, fontWeight: 600 }}>cTrader Client ID</label>
                          <input
                            type="text"
                            data-testid="ctrader-client-id-input"
                            value={ctraderClientId}
                            onChange={(e) => setCtraderClientId(e.target.value)}
                            placeholder="From openapi.ctrader.com -> Applications"
                            autoComplete="off"
                            style={inputStyle}
                          />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <label style={{ fontSize: 11.5, fontWeight: 600 }}>cTrader Client Secret</label>
                          <input
                            type="password"
                            data-testid="ctrader-client-secret-input"
                            value={ctraderClientSecret}
                            onChange={(e) => setCtraderClientSecret(e.target.value)}
                            placeholder="Encrypted with AES-256-GCM in Cloud Vault"
                            autoComplete="off"
                            style={inputStyle}
                          />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <label style={{ fontSize: 11.5, fontWeight: 600 }}>Direct Access Token (Optional)</label>
                          <input
                            type="password"
                            data-testid="ctrader-access-token-input"
                            value={ctraderDirectToken}
                            onChange={(e) => setCtraderDirectToken(e.target.value)}
                            placeholder="Skip code exchange if you already generated a token"
                            autoComplete="off"
                            style={inputStyle}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Where do I find my key? */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                        <button
                          type="button"
                          onClick={() => openPortalSafe(broker.portalUrl)}
                          style={{
                            alignSelf: 'flex-start',
                            background: 'transparent',
                            border: 'none',
                            color: broker.accentColor,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <ExternalLink size={12} />
                          <span>{broker.portalLabel}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                        color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                      }}
                    >
                      {statusMsg.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="broker-verify-connect-btn"
                    disabled={busy}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isLight ? '#0F172A' : '#E5E7EB',
                      color: isLight ? '#FFFFFF' : '#0F172A',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                    }}
                  >
                    <Plug size={14} />
                    <span>{busy ? 'Verifying cTrader Session...' : 'Connect cTrader Open API'}</span>
                  </button>
                </form>
              )}

              {/* ---------------- BRANCH B3-BINANCE: BINANCE PERSONAL READ-ONLY API KEY ---------------- */}
              {useBinanceFlow && (
                <form
                  data-testid="binance-connect-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (busy) return;
                    const cleanKey = binanceApiKeyInput.trim();
                    if (!cleanKey) {
                      setStatusMsg({
                        ok: false,
                        text: 'Paste your Binance Read-Only API Key (64 characters) to connect.',
                      });
                      return;
                    }
                    setBusy(true);
                    setStatusMsg(null);
                    binanceMutationEpochRef.current += 1;
                    try {
                      const res = await connectBinanceByoApiKey(cleanKey);
                      if (res.ok && res.status) {
                        setBinanceStatus(res.status);
                        setBinanceApiKeyInput('');
                        await sharedCloudBrokerSyncManager.refresh({ force: true }).catch(() => {});
                        finishBrokerConnectAndReturnToHub();
                        return;
                      }
                      setStatusMsg({ ok: res.ok, text: res.message });
                    } finally {
                      setBusy(false);
                    }
                  }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 9,
                      border: `1px solid ${binanceStatus?.connected ? 'rgba(16, 185, 129, 0.4)' : 'rgba(240, 185, 11, 0.4)'}`,
                      background: binanceStatus?.connected
                        ? 'rgba(16, 185, 129, 0.1)'
                        : 'rgba(240, 185, 11, 0.1)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <ShieldCheck
                        size={16}
                        color={
                          binanceStatus?.connected
                            ? binanceStatus.verified && (!isDesktopRuntime || binanceStatus.desktopConfigured)
                              ? '#10B981'
                              : '#F59E0B'
                            : '#F0B90B'
                        }
                      />
                      <div style={{ fontSize: 12, lineHeight: 1.4 }}>
                        <div style={{ fontWeight: 800, color: palette.text }}>
                          {binanceStatus?.connected
                            ? isDesktopRuntime && binanceStatus.cloudConnected && !binanceStatus.desktopConfigured
                              ? `Cloud Synced · Key ${binanceStatus.maskedKey || '****'} (Add key on PC for local L2 Depth & Footprint)`
                              : !binanceStatus.verified
                                ? `Saved (Unverified Edge) · Key ${binanceStatus.maskedKey || '****'}`
                                : `Connected · Key ${binanceStatus.maskedKey || '****'}`
                            : 'Read-Only Market Data Only (Zero API Secret)'}
                        </div>
                        <div style={{ fontSize: 11, color: palette.subText }}>
                          {binanceStatus?.connected
                            ? isDesktopRuntime && binanceStatus.cloudConnected && !binanceStatus.desktopConfigured
                              ? 'Cloud candles are active now. Paste your Read-Only API Key once on this PC to unlock direct local IP streaming, L2 Order Book, Footprint & Heatmap.'
                              : binanceStatus.verified
                                ? isDesktopRuntime
                                  ? 'Verified live for Spot & USD-M Futures candles, L2 Depth, Footprint & Heatmap.'
                                  : 'Verified live for Spot & USD-M Futures candles & watchlist quotes (L2 Depth/Footprint on Desktop).'
                                : 'Encrypted in vault (Cloudflare edge region geo-restricted by Binance; TradingIceberg Desktop streams directly from your PC IP).'
                            : 'Keep Spot Trading, Futures & Withdrawals OFF in Binance API Management.'}
                        </div>
                      </div>
                    </div>
                    {binanceStatus?.connected && (
                      <button
                        type="button"
                        data-testid="binance-disconnect-btn"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          setStatusMsg(null);
                          binanceMutationEpochRef.current += 1;
                          try {
                            const res = await disconnectBinanceByoApiKey();
                            setStatusMsg({ ok: res.ok, text: res.message });
                            if (res.ok) {
                              setBinanceStatus({
                                connected: false,
                                verified: false,
                                maskedKey: null,
                                connectedAtMs: null,
                                updatedAtMs: null,
                              });
                              bumpTradingBrokerVaultVersion();
                            }
                          } finally {
                            setBusy(false);
                          }
                        }}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 7,
                          border: '1px solid rgba(239, 68, 68, 0.45)',
                          background: 'rgba(239, 68, 68, 0.12)',
                          color: isLight ? '#B91C1C' : '#FCA5A5',
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        <Trash2 size={12} />
                        <span>Disconnect &amp; Wipe</span>
                      </button>
                    )}
                  </div>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: palette.text }}>
                        Binance API Key (Read-Only)
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        {binanceApiKeyInput.trim().length > 0 && (
                          <span style={{ fontSize: 10.5, color: binanceApiKeyInput.trim().length >= 32 ? '#10B981' : palette.subText }}>
                            {binanceApiKeyInput.trim().length} chars
                          </span>
                        )}
                        <button
                          type="button"
                          data-testid="binance-toggle-key-visibility"
                          onClick={() => setShowBinanceKey((v) => !v)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            padding: 0,
                            color: '#3B82F6',
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {showBinanceKey ? 'Hide' : 'Show'}
                        </button>
                      </div>
                    </div>
                    <input
                      type={showBinanceKey ? 'text' : 'password'}
                      data-testid="binance-api-key-input"
                      aria-label="Binance Read-Only API Key"
                      value={binanceApiKeyInput}
                      onChange={(e) => setBinanceApiKeyInput(e.target.value)}
                      placeholder={
                        binanceStatus?.connected
                          ? `Current key ${binanceStatus.maskedKey || '****'} — paste new key to replace`
                          : 'Paste your 64-character Read-Only Binance API Key'
                      }
                      autoComplete="off"
                      spellCheck={false}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 8,
                        border: `1px solid ${palette.border}`,
                        background: palette.inputBg,
                        color: palette.text,
                        fontSize: 12.5,
                        fontFamily: 'monospace',
                      }}
                    />
                    <span style={{ fontSize: 11, color: palette.subText }}>
                      We never ask for your API Secret. Stored encrypted with Windows DPAPI on Desktop &amp; AES-256-GCM on Cloud.
                    </span>
                  </label>

                  {/* Where do I find my key? */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span>Where do I create a Read-Only Binance API key?</span>
                      {whereOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                    {whereOpen && (
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                        <a
                          href={broker.portalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => {
                            e.preventDefault();
                            void openSafeExternalUrl(broker.portalUrl);
                          }}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            marginTop: 7,
                            color: '#F0B90B',
                            fontWeight: 700,
                            textDecoration: 'none',
                          }}
                        >
                          <span>{broker.portalLabel}</span>
                          <ExternalLink size={12} />
                        </a>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                        color: statusMsg.ok
                          ? isLight ? '#047857' : '#34D399'
                          : isLight ? '#B91C1C' : '#FCA5A5',
                      }}
                    >
                      {statusMsg.text}
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button
                      type="button"
                      data-testid="binance-test-btn"
                      disabled={
                        busy ||
                        binanceTesting ||
                        (!binanceApiKeyInput.trim() && !(hasDesktopBinanceBridge() && binanceStatus?.desktopConfigured))
                      }
                      onClick={async () => {
                        setBinanceTesting(true);
                        setStatusMsg(null);
                        try {
                          const res = await testBinanceByoApiKey(binanceApiKeyInput.trim() || undefined);
                          setStatusMsg({ ok: res.ok, text: res.message });
                        } finally {
                          setBinanceTesting(false);
                        }
                      }}
                      style={{
                        padding: '10px 13px',
                        borderRadius: 8,
                        border: `1px solid ${palette.border}`,
                        background: palette.surface,
                        color: palette.text,
                        fontSize: 12.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {binanceTesting ? 'Testing…' : 'Test Key'}
                    </button>
                    <button
                      type="submit"
                      data-testid="binance-connect-submit-btn"
                      disabled={busy || !binanceApiKeyInput.trim()}
                      style={{
                        flex: 1,
                        padding: '10px 14px',
                        borderRadius: 8,
                        border: 'none',
                        background: '#F0B90B',
                        color: '#0F172A',
                        fontSize: 13,
                        fontWeight: 800,
                        cursor: busy || !binanceApiKeyInput.trim() ? 'not-allowed' : 'pointer',
                        opacity: busy || !binanceApiKeyInput.trim() ? 0.6 : 1,
                      }}
                    >
                      {busy
                        ? 'Verifying with Binance…'
                        : binanceStatus?.connected
                          ? 'Update Read-Only API Key'
                          : 'Verify & Connect Binance'}
                    </button>
                  </div>
                </form>
              )}

              {/* ---------------- BRANCH B3.5: EXNESS DIRECT TRADER API (24/7 CLOUD) ---------------- */}
              {useExnessDirectFlow && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                  <ExnessDirectApiPanel
                    theme={{
                      bg: palette.bg,
                      surface: palette.surface,
                      border: palette.border,
                      text: palette.text,
                      subText: palette.subText,
                      inputBg: palette.inputBg,
                      inputBorder: palette.border,
                      accent: broker.accentColor,
                      green: isLight ? '#059669' : '#34D399',
                      red: isLight ? '#DC2626' : '#F87171',
                    }}
                    connectionPurpose={connectionPurpose}
                    allowLiveExecution={badge === 'LIVE'}
                    defaultSymbol={selectedSymbol || 'XAUUSD'}
                    onPurposeChange={(next) => setConnectionPurpose(next)}
                    onStatusChange={() => bumpTradingBrokerVaultVersion()}
                    onConnectSuccess={finishBrokerConnectAndReturnToHub}
                  />
                </div>
              )}

              {/* ---------------- BRANCH B4: METATRADER 5 (CLOUD RELAY ON WEB) ---------------- */}
              {useMt5CloudFlow && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                  <Mt5BridgePanel
                    lockedMode="bridge"
                    theme={{
                      bg: palette.bg,
                      surface: palette.surface,
                      border: palette.border,
                      text: palette.text,
                      subText: palette.subText,
                      inputBg: palette.inputBg,
                      inputBorder: palette.border,
                      accent: broker.accentColor,
                      green: isLight ? '#059669' : '#34D399',
                      red: isLight ? '#DC2626' : '#F87171',
                    }}
                    connectionPurpose={connectionPurpose}
                    allowLiveExecution={badge === 'LIVE'}
                    defaultSymbol={selectedSymbol || 'XAUUSD'}
                    onPurposeChange={(next) => setConnectionPurpose(next)}
                    onStatusChange={() => bumpTradingBrokerVaultVersion()}
                  />
                </div>
              )}

              {/* ---------------- BRANCH C: SOON ROADMAP PREVIEW (ZERO FAKE CONNECT) ---------------- */}
              {isSoonFlow && (
                <div data-testid="broker-soon-preview" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 800 }}>
                      <Sparkles size={14} color={broker.accentColor} />
                      <span>{broker.name} ({broker.apiLabel}) — Coming Soon</span>
                    </div>
                    <div style={{ fontSize: 12, color: palette.subText, lineHeight: 1.5 }}>
                      {broker.subtitle}. TradingIceberg does not collect credentials for upcoming integrations until live API verification is ready.
                    </div>
                  </div>

                  {/* Where do I find my key preview */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: 'rgba(16, 185, 129, 0.14)',
                        border: '1px solid rgba(16, 185, 129, 0.4)',
                        color: isLight ? '#047857' : '#34D399',
                      }}
                    >
                      {statusMsg.text}
                    </div>
                  )}

                  <button
                    type="button"
                    data-testid="broker-request-priority-btn"
                    onClick={handleVoteSoonBroker}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isSoonRequested ? 'rgba(16, 185, 129, 0.18)' : broker.accentColor,
                      color: isSoonRequested ? (isLight ? '#047857' : '#34D399') : '#FFFFFF',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {isSoonRequested ? `Priority Requested for ${broker.name} ✓` : `Request ${broker.name} Priority Access`}
                  </button>
                </div>
              )}

              {/* Vela Inline Legal Risk & Terms Confirmation */}
              <div
                data-testid="broker-modal-legal-consent"
                style={{ fontSize: 11, color: palette.subText, lineHeight: 1.5 }}
              >
                By clicking &ldquo;Connect&rdquo; I confirm that I&apos;ve read the{' '}
                <button
                  type="button"
                  onClick={() => setActiveTab('terms')}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: palette.text,
                    fontWeight: 700,
                    padding: 0,
                    cursor: 'pointer',
                    textDecoration: 'underline',
                    fontSize: 'inherit',
                  }}
                >
                  warning
                </button>{' '}
                and{' '}
                <button
                  type="button"
                  onClick={() => setActiveTab('terms')}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: palette.text,
                    fontWeight: 700,
                    padding: 0,
                    cursor: 'pointer',
                    textDecoration: 'underline',
                    fontSize: 'inherit',
                  }}
                >
                  terms of use
                </button>{' '}
                and accept all risks.
              </div>

              {/* Bottom Help Footer (Vela exact) */}
              <div
                style={{
                  borderTop: `1px solid ${palette.border}`,
                  paddingTop: 10,
                  textAlign: 'center',
                  fontSize: 11.5,
                  color: palette.subText,
                }}
              >
                Cannot connect to broker?{' '}
                <button
                  type="button"
                  onClick={() => setSupportHintOpen((v) => !v)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: palette.text,
                    fontWeight: 700,
                    cursor: 'pointer',
                    padding: 0,
                    textDecoration: 'underline',
                    fontSize: 'inherit',
                  }}
                >
                  Let us know.
                </button>
                {supportHintOpen && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: 9,
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      textAlign: 'left',
                      fontSize: 11,
                      lineHeight: 1.45,
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 6,
                    }}
                  >
                    <HelpCircle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>
                      Verify your broker API portal status, check daily 06:00 IST token expiry (Indian brokers), or reach{' '}
                      <strong>support@tradingiceberg.com</strong>.
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};
