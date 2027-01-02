import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  FolderDown,
  Laptop,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
  Zap,
} from 'lucide-react';
import { ExnessDirectApiPanel } from './ExnessDirectApiPanel';
import { fetchExnessDirectStatus } from '../../services/exnessDirectClient';
import {
  generateMt5BridgeEaSource,
  getMt5WebRequestWhitelistUrl,
  MT5_DEFAULT_LOCAL_URL,
  MT5_EA_FILENAME,
} from '../../services/mt5/mt5EaGenerator';
import {
  amendLocalMt5PositionSlTp,
  amendMt5CloudPositionSlTp,
  cancelMt5CloudOrder,
  closeLocalMt5Position,
  closeMt5CloudPosition,
  disconnectMt5CloudRelay,
  fetchLocalMt5BridgeStatus,
  fetchLocalMt5Snapshot,
  fetchMt5CloudSnapshot,
  fetchMt5CloudStatus,
  hasDesktopLocalMt5Bridge,
  installLocalMt5Ea,
  placeMt5CloudOrder,
  setLocalMt5BridgeMode,
  setupMt5CloudRelay,
  startLocalMt5Bridge,
  stopLocalMt5Bridge,
  triggerMt5EaBrowserDownload,
  updateMt5CloudPurpose,
  type Mt5AccountInfo,
  type Mt5CloudStatus,
  type Mt5LocalBridgeStatus,
  type Mt5OrderItem,
  type Mt5PositionItem,
} from '../../services/mt5BridgeClient';
import {
  invalidateMt5ChartFeedCache,
  sharedMt5ChartStream,
} from '../../services/mt5/mt5ChartStream';
import { isSimulationModeActive } from '../../services/simulationFeedEngine';
import {
  brokerPurposeAllowsTrading,
  saveBrokerPurpose,
  type BrokerConnectionPurpose,
} from '../../services/trading/brokerConnectionPurpose';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../../services/cloudSyncClient';
import { sharedCloudBrokerSyncManager } from '../../services/trading/cloudBrokerSyncManager';
import { backendClient } from '../../services/backend-client';
import { historicalDataManager } from '../../services/historical-data-manager';
import { useAppStore } from '../../store/useAppStore';

export interface Mt5PanelTheme {
  bg: string;
  surface: string;
  border: string;
  text: string;
  subText: string;
  inputBg: string;
  inputBorder: string;
  accent: string;
  green: string;
  red: string;
}

interface Mt5BridgePanelProps {
  theme: Mt5PanelTheme;
  connectionPurpose: BrokerConnectionPurpose;
  allowLiveExecution: boolean;
  defaultSymbol?: string;
  workerUrl?: string;
  authToken?: string | null;
  onPurposeChange?: (next: BrokerConnectionPurpose) => void;
  onStatusChange?: (connected: boolean, eaOnline: boolean) => void;
  /** Optional security gate (e.g. Android Play Integrity + Biometric prompt); returns error message to block or null to allow. */
  onBeforeLiveTrade?: (actionLabel: string) => Promise<string | null>;
  /** Initial Exness connection tab: MT5 EA Bridge or Official Exness Direct API (24/7 Cloud). */
  initialModeTab?: 'bridge' | 'api';
  /** When set, locks the panel exclusively to MT5 EA Bridge or Exness Direct API and hides the dual switcher. */
  lockedMode?: 'bridge' | 'api';
}

export const Mt5BridgePanel: React.FC<Mt5BridgePanelProps> = ({
  theme,
  connectionPurpose,
  allowLiveExecution,
  defaultSymbol = 'XAUUSD',
  workerUrl,
  authToken,
  onPurposeChange,
  onStatusChange,
  onBeforeLiveTrade,
  initialModeTab = 'bridge',
  lockedMode,
}) => {
  const isDesktopLocalAvailable = hasDesktopLocalMt5Bridge();
  const [modeTab, setModeTab] = useState<'bridge' | 'api'>(lockedMode ?? initialModeTab);
  const [exnessApiConnected, setExnessApiConnected] = useState(false);
  const userToggledModeRef = useRef(false);
  const [transport, setTransport] = useState<'local' | 'cloud'>(
    isDesktopLocalAvailable ? 'local' : 'cloud',
  );
  const [subTab, setSubTab] = useState<'setup' | 'trade'>('setup');

  // Bridge status state
  const [localStatus, setLocalStatus] = useState<Mt5LocalBridgeStatus | null>(null);
  const [cloudStatus, setCloudStatus] = useState<Mt5CloudStatus | null>(null);
  const [revealedCloudToken, setRevealedCloudToken] = useState<string>('');
  const [revealedCloudUrl, setRevealedCloudUrl] = useState<string>('');

  // EA customization inputs
  const [symbolSuffix, setSymbolSuffix] = useState('');
  const [maxLotSize, setMaxLotSize] = useState('5.00');

  // Snapshot & Live Execution state
  const [account, setAccount] = useState<Mt5AccountInfo | null>(null);
  const [positions, setPositions] = useState<Mt5PositionItem[]>([]);
  const [orders, setOrders] = useState<Mt5OrderItem[]>([]);
  const [orderSymbol, setOrderSymbol] = useState(
    (defaultSymbol || 'XAUUSD').replace(/^.*:/, '').toUpperCase() || 'XAUUSD',
  );
  const [orderSide, setOrderSide] = useState<'BUY' | 'SELL'>('BUY');
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT' | 'STOP'>('MARKET');
  const [orderLots, setOrderLots] = useState('0.01');
  const [orderPrice, setOrderPrice] = useState('');
  const [orderSl, setOrderSl] = useState('');
  const [orderTp, setOrderTp] = useState('');
  const [orderArmed, setOrderArmed] = useState(false);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const lastReportedStatusRef = useRef<{ connected: boolean; eaOnline: boolean } | null>(null);
  const inFlightRefreshRef = useRef(false);

  const reportStatusIfChanged = useCallback(
    (connected: boolean, eaOnline: boolean) => {
      const prev = lastReportedStatusRef.current;
      if (prev && prev.connected === connected && prev.eaOnline === eaOnline) {
        return;
      }
      lastReportedStatusRef.current = { connected, eaOnline };
      onStatusChange?.(connected, eaOnline);
    },
    [onStatusChange],
  );

  const handleSelectTransport = (next: 'local' | 'cloud') => {
    if (next === transport) return;
    setTransport(next);
    setAccount(null);
    setPositions([]);
    setOrders([]);
    setFeedback(null);
    setOrderArmed(false);
  };

  const resolveWorker = useCallback(async (): Promise<{ baseUrl: string; token: string }> => {
    const cs = sharedCloudSyncClient.getState();
    const baseUrl = (workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
    let tok = (authToken ?? cs.token ?? '').trim();
    if (!tok && cs.refreshToken) {
      tok = (await sharedCloudSyncClient.ensureFreshAccessToken()) || '';
    }
    return { baseUrl, token: tok };
  }, [workerUrl, authToken]);

  const refreshState = useCallback(
    async (includeSnapshot = false) => {
      if (inFlightRefreshRef.current) return;
      inFlightRefreshRef.current = true;
      try {
        let anyConnected = false;
        let anyEaOnline = false;

        if (transport === 'local' && isDesktopLocalAvailable) {
          const lSt = await fetchLocalMt5BridgeStatus();
          if (lSt) {
            setLocalStatus(lSt);
            if (lSt.running) anyConnected = true;
            if (lSt.eaOnline) anyEaOnline = true;
            if (includeSnapshot || lSt.eaOnline) {
              const snap = await fetchLocalMt5Snapshot();
              if (snap.ok) {
                setAccount(snap.account);
                setPositions(snap.positions);
                setOrders(snap.orders);
              }
            }
          }
        } else {
          const { baseUrl, token } = await resolveWorker();
          if (baseUrl && token) {
            const cSt = await fetchMt5CloudStatus(baseUrl, token);
            if (cSt) {
              setCloudStatus(cSt);
              if (cSt.connected) anyConnected = true;
              if (cSt.eaOnline) anyEaOnline = true;
              if (cSt.connected && (includeSnapshot || cSt.eaOnline)) {
                const snap = await fetchMt5CloudSnapshot(baseUrl, token);
                if (snap.ok) {
                  setAccount(snap.account);
                  setPositions(snap.positions);
                  setOrders(snap.orders);
                }
              }
            }
          }
        }

        reportStatusIfChanged(anyConnected || exnessApiConnected, anyEaOnline || exnessApiConnected);
      } finally {
        inFlightRefreshRef.current = false;
      }
    },
    [isDesktopLocalAvailable, transport, resolveWorker, reportStatusIfChanged, exnessApiConnected],
  );

  // Probe Exness Direct API connection once on mount so the 24/7 API tab badge reflects live status
  useEffect(() => {
    if (lockedMode === 'bridge') return;
    let active = true;
    void resolveWorker().then(async ({ baseUrl, token }) => {
      if (!active || !baseUrl || !token) return;
      const st = await fetchExnessDirectStatus(baseUrl, token);
      if (!active || !st) return;
      setExnessApiConnected(Boolean(st.connected));
      if (!lockedMode && st.connected && !userToggledModeRef.current && initialModeTab === 'bridge') {
        setModeTab('api');
      }
    });
    return () => {
      active = false;
    };
  }, [resolveWorker, initialModeTab, lockedMode]);

  useEffect(() => {
    if (modeTab !== 'bridge') return;
    void refreshState(true);
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshState(subTab === 'trade');
    }, 3_000);
    return () => window.clearInterval(id);
  }, [refreshState, subTab, modeTab]);

  // Sync allowLiveOrders mode to Local Bridge & Cloud Relay when user changes the unified purpose pill
  useEffect(() => {
    const effectiveAllow = allowLiveExecution && brokerPurposeAllowsTrading(connectionPurpose);
    if (isDesktopLocalAvailable && localStatus?.running) {
      void setLocalMt5BridgeMode(effectiveAllow);
    }
    if (cloudStatus?.connected && cloudStatus.connectionPurpose !== connectionPurpose) {
      void resolveWorker().then(({ baseUrl, token }) => {
        if (!baseUrl || !token) return;
        const safePurpose: BrokerConnectionPurpose = allowLiveExecution ? connectionPurpose : 'data';
        void updateMt5CloudPurpose(baseUrl, token, safePurpose).then((res) => {
          if (res.ok && res.status) setCloudStatus(res.status);
        });
      });
    }
    if (!brokerPurposeAllowsTrading(connectionPurpose) && subTab === 'trade') {
      setSubTab('setup');
    }
    invalidateMt5ChartFeedCache();
    if (connectionPurpose === 'trading') {
      sharedMt5ChartStream.stopAll();
    }
  }, [
    connectionPurpose,
    allowLiveExecution,
    isDesktopLocalAvailable,
    localStatus?.running,
    cloudStatus?.connected,
    cloudStatus?.connectionPurpose,
    resolveWorker,
    subTab,
  ]);

  const activeBridgeUrl = useMemo(() => {
    if (transport === 'local') {
      return localStatus?.baseUrl || MT5_DEFAULT_LOCAL_URL;
    }
    return (
      revealedCloudUrl ||
      cloudStatus?.bridgeUrl ||
      `${(workerUrl || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '')}/api/mt5`
    );
  }, [transport, localStatus?.baseUrl, revealedCloudUrl, cloudStatus?.bridgeUrl, workerUrl]);

  const activeBridgeToken = useMemo(() => {
    if (transport === 'local') {
      return localStatus?.token || '';
    }
    return revealedCloudToken || '';
  }, [transport, localStatus?.token, revealedCloudToken]);

  const activeEaOnline = transport === 'local' ? Boolean(localStatus?.eaOnline) : Boolean(cloudStatus?.eaOnline);
  const activeBridgeReady =
    transport === 'local' ? Boolean(localStatus?.running) : Boolean(cloudStatus?.connected);
  const canTradeLive =
    allowLiveExecution && brokerPurposeAllowsTrading(connectionPurpose) && activeBridgeReady;

  const generatedEaSource = useMemo(
    () =>
      generateMt5BridgeEaSource({
        bridgeUrl: activeBridgeUrl,
        bridgeToken: activeBridgeToken,
        mode: transport,
        symbolSuffix: symbolSuffix.trim(),
        maxLotSize: Number(maxLotSize) > 0 ? Number(maxLotSize) : 5.0,
        allowLiveOrders: allowLiveExecution && brokerPurposeAllowsTrading(connectionPurpose),
      }),
    [activeBridgeUrl, activeBridgeToken, transport, symbolSuffix, maxLotSize, allowLiveExecution, connectionPurpose],
  );

  const whitelistOrigin = getMt5WebRequestWhitelistUrl(activeBridgeUrl);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ ok: true, text: `${label} copied to clipboard.` });
    } catch {
      setFeedback({ ok: false, text: `Could not copy ${label} — copy it manually.` });
    }
  };

  const handleStartLocal = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const allowOrders = allowLiveExecution && brokerPurposeAllowsTrading(connectionPurpose);
      const res = await startLocalMt5Bridge({ allowLiveOrders: allowOrders });
      if (res?.ok) {
        setLocalStatus(res);
        saveBrokerPurpose('mt5', allowLiveExecution ? connectionPurpose : 'data');
        invalidateMt5ChartFeedCache();
        setFeedback({
          ok: true,
          text: `Local MT5 Bridge live on ${res.baseUrl}. Install TradingIceberg_MT5_Bridge.mq5 in MetaTrader 5.`,
        });
        onStatusChange?.(true, Boolean(res.eaOnline));
      } else {
        setFeedback({ ok: false, text: res?.error || 'Could not start local MT5 bridge.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStopLocal = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await stopLocalMt5Bridge();
      sharedMt5ChartStream.stopAll();
      invalidateMt5ChartFeedCache();
      await refreshState(false);
      setFeedback({ ok: true, text: 'Local MT5 Bridge stopped.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSetupCloud = async (rotateToken = false) => {
    setBusy(true);
    setFeedback(null);
    try {
      const { baseUrl, token } = await resolveWorker();
      if (!token) {
        setFeedback({ ok: false, text: 'Sign in to your TradingIceberg Cloud account first to enable MT5 Cloud Relay.' });
        return;
      }
      const safePurpose: BrokerConnectionPurpose = allowLiveExecution ? connectionPurpose : 'data';
      const res = await setupMt5CloudRelay(baseUrl, token, {
        connectionPurpose: safePurpose,
        rotateToken,
      });
      if (res.ok && res.status) {
        setCloudStatus(res.status);
        if (res.bridgeToken) setRevealedCloudToken(res.bridgeToken);
        if (res.bridgeUrl) setRevealedCloudUrl(res.bridgeUrl);
        saveBrokerPurpose('mt5', safePurpose);
        onPurposeChange?.(safePurpose);
        invalidateMt5ChartFeedCache();
        void sharedCloudBrokerSyncManager
          .refresh({ force: true, workerUrl: baseUrl, authToken: token })
          .catch(() => {});
        historicalDataManager.clear();
        backendClient.invalidateCache();
        useAppStore.getState().setCandleLoadError(null);
        useAppStore.getState().bumpProviderConfigVersion();
        setFeedback({
          ok: true,
          text:
            res.message ||
            'MT5 Cloud Relay ready! Download your pre-filled .mq5 EA and attach it in MetaTrader 5.',
        });
        onStatusChange?.(true, Boolean(res.status.eaOnline));
      } else {
        setFeedback({ ok: false, text: res.error || 'Failed to enable MT5 Cloud Relay.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnectCloud = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const { baseUrl, token } = await resolveWorker();
      if (!token) return;
      const res = await disconnectMt5CloudRelay(baseUrl, token);
      if (res.ok) {
        setCloudStatus(null);
        setRevealedCloudToken('');
        setAccount(null);
        setPositions([]);
        setOrders([]);
        sharedMt5ChartStream.stopAll();
        invalidateMt5ChartFeedCache();
        void sharedCloudBrokerSyncManager
          .refresh({ force: true, workerUrl: baseUrl, authToken: token })
          .catch(() => {});
        historicalDataManager.clear();
        backendClient.invalidateCache();
        useAppStore.getState().bumpProviderConfigVersion();
        setFeedback({ ok: true, text: res.message || 'MT5 Cloud Relay disconnected.' });
        onStatusChange?.(Boolean(localStatus?.running), Boolean(localStatus?.eaOnline));
      } else {
        setFeedback({ ok: false, text: res.error || 'Failed to disconnect MT5 Cloud Relay.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleInstallToMt5 = async (saveDialog = false) => {
    if (!activeBridgeToken) {
      setFeedback({
        ok: false,
        text:
          transport === 'local'
            ? 'Start the Local MT5 Bridge first so your Bridge Token is auto-filled inside the .mq5 EA.'
            : 'Click "Enable MT5 Cloud Relay" (or "Reveal Cloud EA Config") first so your secret Bridge Token is embedded in the .mq5 EA.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      if (isDesktopLocalAvailable) {
        const res = await installLocalMt5Ea({ eaSource: generatedEaSource, saveDialog });
        if (res.ok) {
          setFeedback({
            ok: true,
            text: `Saved ${MT5_EA_FILENAME} -> ${res.savedPath}. Open MetaEditor (F4), Compile (F7), and attach to a chart!`,
          });
        } else if (!res.canceled) {
          setFeedback({ ok: false, text: res.error || 'Could not install EA file.' });
        }
      } else {
        const ok = triggerMt5EaBrowserDownload(generatedEaSource, MT5_EA_FILENAME);
        setFeedback({
          ok,
          text: ok
            ? `Downloaded ${MT5_EA_FILENAME} with your pre-filled Bridge URL & Token.`
            : 'Browser download blocked — use Copy .mq5 Source instead.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceLiveOrder = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canTradeLive) {
      setFeedback({ ok: false, text: 'Switch mode to Live Trading or Both to execute orders.' });
      return;
    }
    if (!orderArmed) {
      setFeedback({ ok: false, text: 'Tick the Live MT5 Order confirmation box first.' });
      return;
    }
    const sym = orderSymbol.trim().toUpperCase();
    const lots = Number(orderLots);
    const px = orderPrice.trim() ? Number(orderPrice) : undefined;
    const sl = orderSl.trim() ? Number(orderSl) : null;
    const tp = orderTp.trim() ? Number(orderTp) : null;
    if (!sym || !Number.isFinite(lots) || lots <= 0) {
      setFeedback({ ok: false, text: 'Enter a valid MT5 symbol and positive lot size.' });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      if (onBeforeLiveTrade) {
        const gateErr = await onBeforeLiveTrade(`${orderSide} ${lots} lot ${sym}`);
        if (gateErr) {
          setFeedback({ ok: false, text: gateErr });
          return;
        }
      }
      if (isSimulationModeActive()) {
        setFeedback({
          ok: false,
          text: 'Simulation Mode uses synthetic prices — real MT5 orders are blocked. Exit Simulation Mode first.',
        });
        return;
      }
      if (transport === 'local' && window.insiderview?.tradingBroker?.placeOrder) {
        const res = await window.insiderview.tradingBroker.placeOrder({
          broker: 'EXNESS',
          symbol: sym,
          side: orderSide,
          orderType,
          qty: lots,
          price: px,
          stopLoss: sl,
          takeProfit: tp,
        });
        setFeedback({
          ok: Boolean(res?.ok),
          text: res?.ok
            ? String(res.message || `MT5 ${orderSide} ${lots} ${sym} submitted.`)
            : String(res?.error || res?.message || 'MT5 order rejected.'),
        });
      } else {
        const { baseUrl, token } = await resolveWorker();
        if (!token) {
          setFeedback({ ok: false, text: 'Sign in required for Cloud Relay trading.' });
          return;
        }
        const res = await placeMt5CloudOrder(baseUrl, token, {
          symbol: sym,
          side: orderSide,
          orderType,
          lots,
          price: px,
          stopLoss: sl,
          takeProfit: tp,
        });
        setFeedback({
          ok: res.ok,
          text: res.ok
            ? `MT5 ${orderSide} ${lots} ${sym} executed${res.ticket ? ` (Ticket #${res.ticket})` : ''}.`
            : res.error || 'MT5 order rejected.',
        });
      }
      setOrderArmed(false);
      await refreshState(true);
    } finally {
      setBusy(false);
    }
  };

  const handleClosePosition = async (ticket: string) => {
    if (!canTradeLive) return;
    if (isSimulationModeActive()) {
      setFeedback({
        ok: false,
        text: 'Simulation Mode uses synthetic prices — closing real MT5 positions is blocked. Exit Simulation Mode first.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      if (onBeforeLiveTrade) {
        const gateErr = await onBeforeLiveTrade(`Close MT5 position #${ticket}`);
        if (gateErr) {
          setFeedback({ ok: false, text: gateErr });
          return;
        }
      }
      if (transport === 'local') {
        const res = await closeLocalMt5Position({ ticket });
        setFeedback({ ok: res.ok, text: res.message || res.error || 'Position close requested.' });
      } else {
        const { baseUrl, token } = await resolveWorker();
        if (!token) return;
        const res = await closeMt5CloudPosition(baseUrl, token, { ticket });
        setFeedback({ ok: res.ok, text: res.message || res.error || 'Position close requested.' });
      }
      await refreshState(true);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickClearSlTp = async (ticket: string, sl: number | null, tp: number | null) => {
    if (!canTradeLive) return;
    if (isSimulationModeActive()) {
      setFeedback({
        ok: false,
        text: 'Simulation Mode uses synthetic prices — modifying real MT5 SL/TP is blocked. Exit Simulation Mode first.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      if (transport === 'local') {
        const res = await amendLocalMt5PositionSlTp({ ticket, stopLoss: sl, takeProfit: tp });
        setFeedback({ ok: res.ok, text: res.message || res.error || 'Position SL/TP updated.' });
      } else {
        const { baseUrl, token } = await resolveWorker();
        if (!token) return;
        const res = await amendMt5CloudPositionSlTp(baseUrl, token, { ticket, stopLoss: sl, takeProfit: tp });
        setFeedback({ ok: res.ok, text: res.message || res.error || 'Position SL/TP updated.' });
      }
      await refreshState(true);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOrder = async (ticket: string) => {
    if (!canTradeLive) return;
    if (isSimulationModeActive()) {
      setFeedback({
        ok: false,
        text: 'Simulation Mode uses synthetic prices — cancelling real MT5 orders is blocked. Exit Simulation Mode first.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      if (transport === 'local' && window.insiderview?.tradingBroker?.cancelOrder) {
        const res = await window.insiderview.tradingBroker.cancelOrder('EXNESS', ticket);
        setFeedback({ ok: Boolean(res?.ok), text: String(res?.message || 'Cancel sent.') });
      } else {
        const { baseUrl, token } = await resolveWorker();
        if (!token) return;
        const res = await cancelMt5CloudOrder(baseUrl, token, ticket);
        setFeedback({ ok: res.ok, text: res.message || res.error || 'Cancel sent.' });
      }
      await refreshState(true);
    } finally {
      setBusy(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '7px 9px',
    borderRadius: 8,
    border: `1px solid ${theme.inputBorder}`,
    background: theme.inputBg,
    color: theme.text,
    fontSize: 12,
    outline: 'none',
  };

  const detectedTerminals = localStatus?.detectedTerminals ?? [];

  return (
    <div
      data-testid="mt5-bridge-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 11,
        borderRadius: 11,
        background: theme.surface,
        border: `1px solid ${theme.border}`,
      }}
    >
      {/* Top-Level Connection Mode Tabs: hidden when locked to dedicated Exness or MT5 card */}
      {!lockedMode && (
      <div
        role="tablist"
        aria-label="Exness connection mode"
        data-testid="exness-connection-mode-tabs"
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 5,
          padding: 4,
          borderRadius: 9,
          background: theme.inputBg,
          border: `1px solid ${theme.border}`,
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={modeTab === 'bridge'}
          data-testid="exness-mode-tab-bridge"
          onClick={() => {
            userToggledModeRef.current = true;
            setModeTab('bridge');
          }}
          style={{
            padding: '7px 8px',
            borderRadius: 7,
            border: `1px solid ${modeTab === 'bridge' ? `${theme.accent}77` : 'transparent'}`,
            background: modeTab === 'bridge' ? `${theme.accent}22` : 'transparent',
            color: modeTab === 'bridge' ? theme.text : theme.subText,
            fontSize: 11.5,
            fontWeight: 700,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
          }}
        >
          <Laptop size={12} color={modeTab === 'bridge' ? theme.accent : theme.subText} />
          <span>MT5 EA Bridge</span>
          {activeEaOnline && (
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 999,
                background: theme.green,
                display: 'inline-block',
              }}
            />
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={modeTab === 'api'}
          data-testid="exness-mode-tab-api"
          onClick={() => {
            userToggledModeRef.current = true;
            setModeTab('api');
          }}
          style={{
            padding: '7px 8px',
            borderRadius: 7,
            border: `1px solid ${modeTab === 'api' ? `${theme.green}77` : 'transparent'}`,
            background: modeTab === 'api' ? `${theme.green}20` : 'transparent',
            color: modeTab === 'api' ? theme.text : theme.subText,
            fontSize: 11.5,
            fontWeight: 700,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
          }}
        >
          <Zap size={12} color={modeTab === 'api' ? theme.green : theme.subText} />
          <span>Exness Direct API</span>
          <span
            style={{
              fontSize: 9,
              fontWeight: 800,
              padding: '1px 5px',
              borderRadius: 999,
              background: exnessApiConnected ? 'rgba(16, 185, 129, 0.22)' : 'rgba(56, 189, 248, 0.16)',
              color: exnessApiConnected ? theme.green : '#38BDF8',
              letterSpacing: '0.03em',
            }}
          >
            {exnessApiConnected ? 'LIVE' : '24/7'}
          </span>
        </button>
      </div>
      )}

      {(lockedMode ?? modeTab) === 'api' ? (
        <ExnessDirectApiPanel
          theme={theme}
          connectionPurpose={connectionPurpose}
          allowLiveExecution={allowLiveExecution}
          defaultSymbol={defaultSymbol}
          workerUrl={workerUrl}
          authToken={authToken}
          onPurposeChange={onPurposeChange}
          onBeforeLiveTrade={onBeforeLiveTrade}
          onStatusChange={(connected) => {
            setExnessApiConnected(connected);
            reportStatusIfChanged(connected || activeBridgeReady, connected || activeEaOnline);
          }}
        />
      ) : (
      <>
      {/* Header: Transport Switcher + Setup / Live Trade Tabs */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'inline-flex', gap: 4, background: theme.inputBg, padding: 3, borderRadius: 8, border: `1px solid ${theme.border}` }}>
          {isDesktopLocalAvailable && (
            <button
              type="button"
              data-testid="mt5-transport-local-btn"
              onClick={() => handleSelectTransport('local')}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                border: 'none',
                background: transport === 'local' ? `${theme.accent}28` : 'transparent',
                color: transport === 'local' ? theme.accent : theme.subText,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Laptop size={12} />
              <span>Local Bridge (127.0.0.1)</span>
            </button>
          )}
          <button
            type="button"
            data-testid="mt5-transport-cloud-btn"
            onClick={() => handleSelectTransport('cloud')}
            style={{
              padding: '4px 8px',
              borderRadius: 6,
              border: 'none',
              background: transport === 'cloud' ? `${theme.accent}28` : 'transparent',
              color: transport === 'cloud' ? theme.accent : theme.subText,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Cloud size={12} />
            <span>Cloud Relay (Web &amp; Mobile)</span>
          </button>
        </div>

        <div style={{ display: 'inline-flex', gap: 4 }}>
          <button
            type="button"
            data-testid="mt5-subtab-setup"
            onClick={() => setSubTab('setup')}
            style={{
              padding: '4px 9px',
              borderRadius: 6,
              border: `1px solid ${subTab === 'setup' ? theme.accent : theme.border}`,
              background: subTab === 'setup' ? `${theme.accent}22` : 'transparent',
              color: subTab === 'setup' ? theme.text : theme.subText,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            EA Bridge Setup
          </button>
          {canTradeLive && (
            <button
              type="button"
              data-testid="mt5-subtab-trade"
              onClick={() => setSubTab('trade')}
              style={{
                padding: '4px 9px',
                borderRadius: 6,
                border: `1px solid ${subTab === 'trade' ? theme.green : theme.border}`,
                background: subTab === 'trade' ? `${theme.green}22` : 'transparent',
                color: subTab === 'trade' ? theme.green : theme.subText,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Live Trade &amp; Positions
            </button>
          )}
        </div>
      </div>

      {/* Live EA Heartbeat Banner */}
      <div
        data-testid="mt5-ea-heartbeat-banner"
        style={{
          padding: '8px 10px',
          borderRadius: 9,
          background: activeEaOnline ? 'rgba(16, 185, 129, 0.10)' : 'rgba(245, 158, 11, 0.08)',
          border: `1px solid ${activeEaOnline ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.28)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5 }}>
          <Activity size={14} color={activeEaOnline ? theme.green : '#F59E0B'} />
          <div>
            <div style={{ fontWeight: 700, color: activeEaOnline ? theme.green : '#FBBF24' }}>
              {activeEaOnline
                ? `MT5 EA ONLINE · #${account?.login || (transport === 'local' ? localStatus?.account?.login : cloudStatus?.account?.login) || 'Connected'}`
                : activeBridgeReady
                  ? 'Bridge Ready · Waiting for TradingIceberg_MT5_Bridge.mq5 heartbeat'
                  : transport === 'local'
                    ? 'Built-In Local MT5 Bridge Stopped'
                    : 'MT5 Cloud Relay Not Enabled Yet'}
            </div>
            {(account || localStatus?.account || cloudStatus?.account) && (
              <div style={{ fontSize: 10.5, color: theme.subText }}>
                {(() => {
                  const a = account || (transport === 'local' ? localStatus?.account : cloudStatus?.account);
                  if (!a) return '';
                  return `${a.server || a.broker} · Bal ${a.currency} ${a.balance.toFixed(2)} · Eq ${a.equity.toFixed(2)} · 1:${a.leverage}`;
                })()}
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshState(true)}
          title="Refresh MT5 EA heartbeat"
          style={{
            padding: '4px 7px',
            borderRadius: 6,
            border: `1px solid ${theme.border}`,
            background: 'transparent',
            color: theme.subText,
            fontSize: 10.5,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <RefreshCw size={11} />
          <span>Sync</span>
        </button>
      </div>

      {subTab === 'setup' ? (
        <>
          {/* Primary Start / Enable CTA */}
          {transport === 'local' ? (
            <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
              {!localStatus?.running ? (
                <button
                  type="button"
                  data-testid="mt5-start-local-bridge-btn"
                  disabled={busy}
                  onClick={() => void handleStartLocal()}
                  style={{
                    flex: 1,
                    padding: '9px 12px',
                    borderRadius: 8,
                    border: 'none',
                    background: theme.accent,
                    color: '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: busy ? 'wait' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                  }}
                >
                  <Play size={13} />
                  <span>Start Built-In Local MT5 Bridge (127.0.0.1)</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="mt5-stop-local-bridge-btn"
                  disabled={busy}
                  onClick={() => void handleStopLocal()}
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: `1px solid ${theme.red}55`,
                    background: `${theme.red}18`,
                    color: theme.red,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                  }}
                >
                  <Square size={11} />
                  <span>Stop Local Bridge</span>
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="mt5-setup-cloud-btn"
                disabled={busy}
                onClick={() => void handleSetupCloud(false)}
                style={{
                  flex: 1,
                  padding: '9px 12px',
                  borderRadius: 8,
                  border: 'none',
                  background: theme.accent,
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: busy ? 'wait' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                <Cloud size={13} />
                <span>
                  {cloudStatus?.connected
                    ? 'Reveal / Regenerate Cloud EA Config'
                    : 'Enable MT5 Cloud Relay (Syncs Web & Mobile)'}
                </span>
              </button>
              {cloudStatus?.connected && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSetupCloud(true)}
                    style={{
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: `1px solid ${theme.border}`,
                      background: 'transparent',
                      color: theme.subText,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Rotate Token
                  </button>
                  <button
                    type="button"
                    data-testid="mt5-disconnect-cloud-btn"
                    disabled={busy}
                    onClick={() => void handleDisconnectCloud()}
                    style={{
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: `1px solid ${theme.red}55`,
                      background: `${theme.red}14`,
                      color: theme.red,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Disconnect
                  </button>
                </>
              )}
            </div>
          )}

          {/* Optional EA Preferences (Suffix + Max Lot Cap) */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 3 }}>
                Broker Symbol Suffix (optional)
              </label>
              <input
                type="text"
                data-testid="mt5-symbol-suffix-input"
                value={symbolSuffix}
                onChange={(e) => setSymbolSuffix(e.target.value)}
                placeholder="e.g. m (Exness XAUUSDm)"
                style={inputStyle}
              />
            </div>
            <div>
              <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 3 }}>
                EA Safety Max Lot Cap
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max="100"
                data-testid="mt5-max-lot-input"
                value={maxLotSize}
                onChange={(e) => setMaxLotSize(e.target.value)}
                style={inputStyle}
              />
            </div>
          </div>

          {/* 1-Click EA Install / Download / Copy Actions */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {isDesktopLocalAvailable && detectedTerminals.length > 0 && (
              <button
                type="button"
                data-testid="mt5-auto-install-ea-btn"
                disabled={busy}
                onClick={() => void handleInstallToMt5(false)}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${theme.green}55`,
                  background: `${theme.green}18`,
                  color: theme.green,
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                }}
              >
                <FolderDown size={13} />
                <span>Auto-Install to MT5 ({detectedTerminals.length} found)</span>
              </button>
            )}
            <button
              type="button"
              data-testid="mt5-download-ea-btn"
              disabled={busy}
              onClick={() => void handleInstallToMt5(true)}
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: 8,
                border: `1px solid ${theme.accent}55`,
                background: `${theme.accent}18`,
                color: theme.text,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
              }}
            >
              <Download size={13} />
              <span>Download {MT5_EA_FILENAME}</span>
            </button>
            <button
              type="button"
              data-testid="mt5-copy-ea-btn"
              onClick={() => void copyText(generatedEaSource, 'Pre-filled .mq5 EA source')}
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                border: `1px solid ${theme.border}`,
                background: 'transparent',
                color: theme.subText,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Copy size={12} />
              <span>Copy .mq5</span>
            </button>
          </div>

          {/* MT5 Allow WebRequest Whitelist Helper */}
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: theme.inputBg,
              border: `1px solid ${theme.border}`,
              fontSize: 11,
              color: theme.subText,
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span>
                MT5 -&gt; Tools -&gt; Options -&gt; Expert Advisors -&gt; <strong>Allow WebRequest</strong>:
              </span>
              <button
                type="button"
                onClick={() => void copyText(whitelistOrigin, 'WebRequest URL')}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: theme.accent,
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                }}
              >
                <Copy size={11} />
                <span>Copy URL</span>
              </button>
            </div>
            <code
              data-testid="mt5-whitelist-url"
              style={{
                fontSize: 11,
                color: theme.text,
                wordBreak: 'break-all',
                fontFamily: 'monospace',
              }}
            >
              {whitelistOrigin}
            </code>
            {activeBridgeToken && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 2 }}>
                <span style={{ fontSize: 10.5 }}>
                  Bridge Token: <code style={{ color: theme.green }}>{activeBridgeToken.slice(0, 12)}...</code> (pre-filled in .mq5)
                </span>
                <button
                  type="button"
                  onClick={() => void copyText(activeBridgeToken, 'MT5 Bridge Token')}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: theme.accent,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Copy Token
                </button>
              </div>
            )}
          </div>
        </>
      ) : (
        /* Live Trade Execution + Open Positions + Pending Orders */
        <div data-testid="mt5-trade-panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div role="form" aria-label="MT5 Live Order Ticket" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.9fr 0.9fr', gap: 6 }}>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 2 }}>Symbol</label>
                <input
                  type="text"
                  data-testid="mt5-order-symbol-input"
                  value={orderSymbol}
                  onChange={(e) => setOrderSymbol(e.target.value.toUpperCase())}
                  placeholder="XAUUSD"
                  style={inputStyle}
                />
              </div>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 2 }}>Side</label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                  {(['BUY', 'SELL'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setOrderSide(s)}
                      style={{
                        padding: '7px 0',
                        borderRadius: 7,
                        border: `1px solid ${orderSide === s ? (s === 'BUY' ? theme.green : theme.red) : theme.border}`,
                        background:
                          orderSide === s
                            ? s === 'BUY'
                              ? `${theme.green}24`
                              : `${theme.red}24`
                            : 'transparent',
                        color: orderSide === s ? (s === 'BUY' ? theme.green : theme.red) : theme.subText,
                        fontSize: 11,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 2 }}>Lots</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  data-testid="mt5-order-lots-input"
                  value={orderLots}
                  onChange={(e) => setOrderLots(e.target.value)}
                  style={inputStyle}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 6 }}>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 2 }}>Type</label>
                <select
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as 'MARKET' | 'LIMIT' | 'STOP')}
                  style={inputStyle}
                >
                  <option value="MARKET">MARKET</option>
                  <option value="LIMIT">LIMIT</option>
                  <option value="STOP">STOP</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 2 }}>
                  Price {orderType === 'MARKET' ? '(Mkt)' : '*'}
                </label>
                <input
                  type="number"
                  step="any"
                  disabled={orderType === 'MARKET'}
                  value={orderPrice}
                  onChange={(e) => setOrderPrice(e.target.value)}
                  placeholder="Optional"
                  style={inputStyle}
                />
              </div>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 2 }}>Stop Loss</label>
                <input
                  type="number"
                  step="any"
                  value={orderSl}
                  onChange={(e) => setOrderSl(e.target.value)}
                  placeholder="Optional"
                  style={inputStyle}
                />
              </div>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 2 }}>Take Profit</label>
                <input
                  type="number"
                  step="any"
                  value={orderTp}
                  onChange={(e) => setOrderTp(e.target.value)}
                  placeholder="Optional"
                  style={inputStyle}
                />
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: theme.subText, cursor: 'pointer' }}>
              <input
                type="checkbox"
                data-testid="mt5-order-arm-checkbox"
                checked={orderArmed}
                onChange={(e) => setOrderArmed(e.target.checked)}
              />
              <span>Arm Live MetaTrader 5 order ({orderSide} {orderLots} lot {orderSymbol})</span>
            </label>

            <button
              type="button"
              data-testid="mt5-place-order-btn"
              disabled={busy || !orderArmed || !activeEaOnline}
              onClick={() => void handlePlaceLiveOrder()}
              style={{
                padding: '9px 12px',
                borderRadius: 8,
                border: 'none',
                background: orderSide === 'BUY' ? theme.green : theme.red,
                color: '#041214',
                fontSize: 12,
                fontWeight: 800,
                opacity: busy || !orderArmed || !activeEaOnline ? 0.55 : 1,
                cursor: busy || !orderArmed || !activeEaOnline ? 'not-allowed' : 'pointer',
              }}
            >
              {busy ? 'Executing in MT5...' : `Execute ${orderSide} ${orderLots} ${orderSymbol} (${orderType})`}
            </button>
          </div>

          {/* Open Positions */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: theme.subText }}>
              Open MT5 Positions ({positions.length})
            </div>
            {positions.length === 0 ? (
              <div style={{ fontSize: 11, color: theme.subText, padding: '6px 8px', borderRadius: 7, background: theme.inputBg }}>
                No open positions on connected MT5 account.
              </div>
            ) : (
              positions.map((pos) => (
                <div
                  key={pos.ticket}
                  style={{
                    padding: '7px 9px',
                    borderRadius: 8,
                    background: theme.inputBg,
                    border: `1px solid ${theme.border}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 11,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, color: theme.text }}>
                      <span style={{ color: pos.side === 'BUY' ? theme.green : theme.red }}>{pos.side}</span>{' '}
                      {pos.volume} {pos.symbol}{' '}
                      <span style={{ color: theme.subText, fontWeight: 500 }}>#{pos.ticket}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: theme.subText }}>
                      Open {pos.openPrice} · Now {pos.currentPrice} ·{' '}
                      <strong style={{ color: pos.profit >= 0 ? theme.green : theme.red }}>
                        {pos.profit >= 0 ? '+' : ''}
                        {pos.profit.toFixed(2)}
                      </strong>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 5 }}>
                    {(pos.stopLoss || pos.takeProfit) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleQuickClearSlTp(pos.ticket, null, null)}
                        style={{
                          padding: '4px 7px',
                          borderRadius: 6,
                          border: `1px solid ${theme.border}`,
                          background: 'transparent',
                          color: theme.subText,
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        Clear SL/TP
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleClosePosition(pos.ticket)}
                      style={{
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${theme.red}55`,
                        background: `${theme.red}1C`,
                        color: theme.red,
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Close
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Pending Orders */}
          {orders.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: theme.subText }}>
                Pending MT5 Orders ({orders.length})
              </div>
              {orders.map((ord) => (
                <div
                  key={ord.ticket}
                  style={{
                    padding: '6px 9px',
                    borderRadius: 8,
                    background: theme.inputBg,
                    border: `1px solid ${theme.border}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 11,
                  }}
                >
                  <div>
                    <strong>
                      {ord.side} {ord.orderType}
                    </strong>{' '}
                    {ord.volume} {ord.symbol} @ {ord.price}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCancelOrder(ord.ticket)}
                    style={{
                      padding: '4px 7px',
                      borderRadius: 6,
                      border: `1px solid ${theme.red}44`,
                      background: 'transparent',
                      color: theme.red,
                      fontSize: 10.5,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                    }}
                  >
                    <Trash2 size={11} />
                    <span>Cancel</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {feedback && (
        <div
          data-testid="mt5-bridge-feedback"
          style={{
            padding: '7px 9px',
            borderRadius: 8,
            fontSize: 11,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
            background: feedback.ok ? 'rgba(16, 185, 129, 0.12)' : 'rgba(248, 113, 133, 0.12)',
            border: `1px solid ${feedback.ok ? 'rgba(16, 185, 129, 0.35)' : 'rgba(248, 113, 133, 0.35)'}`,
            color: feedback.ok ? theme.green : theme.red,
          }}
        >
          {feedback.ok ? <CheckCircle2 size={13} style={{ flexShrink: 0, marginTop: 1 }} /> : <ShieldAlert size={13} style={{ flexShrink: 0, marginTop: 1 }} />}
          <span>{feedback.text}</span>
        </div>
      )}
      </>
      )}
    </div>
  );
};
