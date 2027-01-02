import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unplug,
  Zap,
} from 'lucide-react';
import {
  amendExnessDirectPositionSlTpClient,
  cancelExnessDirectOrderClient,
  closeExnessDirectPositionClient,
  connectExnessDirectApiClient,
  disconnectExnessDirectApiClient,
  fetchExnessDirectSnapshotClient,
  fetchExnessDirectStatus,
  placeExnessDirectOrderClient,
  updateExnessDirectPurposeClient,
  type ExnessDirectAccountInfo,
  type ExnessDirectOrderItem,
  type ExnessDirectPositionItem,
  type ExnessDirectStatus,
} from '../../services/exnessDirectClient';
import {
  invalidateExnessDirectChartFeedCache,
  sharedExnessDirectChartStream,
} from '../../services/exness/exnessDirectChartStream';
import { isSimulationModeActive } from '../../services/simulationFeedEngine';
import {
  brokerPurposeAllowsTrading,
  saveBrokerPurpose,
  type BrokerConnectionPurpose,
} from '../../services/trading/brokerConnectionPurpose';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../../services/cloudSyncClient';
import { sharedCloudBrokerSyncManager } from '../../services/trading/cloudBrokerSyncManager';
import type { Mt5PanelTheme } from './Mt5BridgePanel';

interface ExnessDirectApiPanelProps {
  theme: Mt5PanelTheme;
  connectionPurpose: BrokerConnectionPurpose;
  allowLiveExecution: boolean;
  defaultSymbol?: string;
  workerUrl?: string;
  authToken?: string | null;
  onPurposeChange?: (next: BrokerConnectionPurpose) => void;
  onStatusChange?: (connected: boolean) => void;
  onConnectSuccess?: () => void;
  onBeforeLiveTrade?: (actionLabel: string) => Promise<string | null>;
}

export const ExnessDirectApiPanel: React.FC<ExnessDirectApiPanelProps> = ({
  theme,
  connectionPurpose,
  allowLiveExecution,
  defaultSymbol = 'XAUUSD',
  workerUrl,
  authToken,
  onPurposeChange,
  onStatusChange,
  onConnectSuccess,
  onBeforeLiveTrade,
}) => {
  const [subTab, setSubTab] = useState<'setup' | 'trade'>('setup');
  const [status, setStatus] = useState<ExnessDirectStatus | null>(null);
  const [account, setAccount] = useState<ExnessDirectAccountInfo | null>(null);
  const [positions, setPositions] = useState<ExnessDirectPositionItem[]>([]);
  const [orders, setOrders] = useState<ExnessDirectOrderItem[]>([]);

  // Credential inputs (transient state only; never stored in localStorage)
  const [accountId, setAccountId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [privateKey, setPrivateKey] = useState('');
  const [showPrivateKey, setShowPrivateKey] = useState(false);
  const [discoveryBaseUrl, setDiscoveryBaseUrl] = useState('');
  const [guideOpen, setGuideOpen] = useState(false);

  // Live order ticket state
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

  // Inline SL/TP editor for open positions
  const [editingPosId, setEditingPosId] = useState<string | null>(null);
  const [editSlInput, setEditSlInput] = useState('');
  const [editTpInput, setEditTpInput] = useState('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const lastReportedRef = useRef<boolean | null>(null);
  const hydratedFromServerRef = useRef(false);
  const lastRequestedPurposeRef = useRef<BrokerConnectionPurpose>(connectionPurpose);
  const accountIdRef = useRef(accountId);
  const discoveryBaseUrlRef = useRef(discoveryBaseUrl);
  accountIdRef.current = accountId;
  discoveryBaseUrlRef.current = discoveryBaseUrl;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      try {
        const { baseUrl, token } = await resolveWorker();
        if (!baseUrl || !token || !mountedRef.current) return;
        const st = await fetchExnessDirectStatus(baseUrl, token);
        if (!mountedRef.current) return;
        if (st) {
          setStatus(st);
          if (!hydratedFromServerRef.current) {
            hydratedFromServerRef.current = true;
            if (st.connected && st.connectionPurpose) {
              const serverPurpose: BrokerConnectionPurpose = allowLiveExecution ? st.connectionPurpose : 'data';
              saveBrokerPurpose('exness', serverPurpose);
              lastRequestedPurposeRef.current = serverPurpose;
              onPurposeChange?.(serverPurpose);
            }
          }
          if (st.accountId && !accountIdRef.current) setAccountId(st.accountId);
          if (st.discoveryHost && !discoveryBaseUrlRef.current) {
            setDiscoveryBaseUrl(`https://${st.discoveryHost}`);
          }
          if (lastReportedRef.current !== st.connected) {
            lastReportedRef.current = st.connected;
            onStatusChange?.(st.connected);
          }
          if (st.connected && includeSnapshot) {
            const snap = await fetchExnessDirectSnapshotClient(baseUrl, token);
            if (mountedRef.current && snap.ok) {
              setAccount(snap.account);
              setPositions(snap.positions);
              setOrders(snap.orders);
            }
          }
        }
      } finally {
        inFlightRef.current = false;
      }
    },
    [resolveWorker, onStatusChange, onPurposeChange, allowLiveExecution],
  );

  // Initial status/snapshot hydration on mount (never re-runs on form keystrokes!)
  useEffect(() => {
    void refreshState(true);
  }, [refreshState]);

  // Periodic live position/balance sync ONLY while connected
  useEffect(() => {
    if (!status?.connected) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshState(subTab === 'trade');
    }, 4_000);
    return () => window.clearInterval(id);
  }, [refreshState, subTab, status?.connected]);

  // Sync user-initiated Data Feed / Live Trading / Both mode changes to Exness Direct API vault
  useEffect(() => {
    const safePurpose: BrokerConnectionPurpose = allowLiveExecution ? connectionPurpose : 'data';
    if (
      hydratedFromServerRef.current &&
      lastRequestedPurposeRef.current !== safePurpose &&
      status?.connected &&
      status.connectionPurpose !== safePurpose
    ) {
      lastRequestedPurposeRef.current = safePurpose;
      void resolveWorker().then(({ baseUrl, token }) => {
        if (!baseUrl || !token) return;
        void updateExnessDirectPurposeClient(baseUrl, token, safePurpose).then((res) => {
          if (mountedRef.current && res.ok && res.status) setStatus(res.status);
        });
      });
    } else if (hydratedFromServerRef.current) {
      lastRequestedPurposeRef.current = safePurpose;
    }
    if (!brokerPurposeAllowsTrading(safePurpose) && subTab === 'trade') {
      setSubTab('setup');
    }
    invalidateExnessDirectChartFeedCache();
    if (safePurpose === 'trading') {
      sharedExnessDirectChartStream.stopAll();
    }
  }, [connectionPurpose, allowLiveExecution, status?.connected, status?.connectionPurpose, resolveWorker, subTab]);

  const isConnected = Boolean(status?.connected);
  const isTradeDisabled = status?.tradeMode === 'trading_disabled';
  const isCloseOnly = status?.accountStatus === 'close_only';
  const canTradeLive =
    allowLiveExecution && brokerPurposeAllowsTrading(connectionPurpose) && isConnected;

  const handleConnect = async () => {
    if (busy) return;
    if (!accountId.trim() || !discoveryBaseUrl.trim() || !apiKey.trim() || !privateKey.trim()) {
      setFeedback({
        ok: false,
        text: 'Fill in Account ID, Gateway Hostname, API Key, and Ed25519 Private Key.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const { baseUrl, token } = await resolveWorker();
      if (!token) {
        setFeedback({
          ok: false,
          text: 'Sign in to your TradingIceberg Cloud account first to connect Exness Direct API.',
        });
        return;
      }
      const safePurpose: BrokerConnectionPurpose = allowLiveExecution ? connectionPurpose : 'data';
      const res = await connectExnessDirectApiClient(baseUrl, token, {
        accountId: accountId.trim(),
        apiKey: apiKey.trim(),
        privateKey: privateKey.trim(),
        discoveryBaseUrl: discoveryBaseUrl.trim(),
        connectionPurpose: safePurpose,
      });
      if (!mountedRef.current) return;
      if (res.ok && res.status) {
        setStatus(res.status);
        setApiKey(''); // Wipe API key and raw signing key from UI memory immediately after encrypted vault save
        setPrivateKey('');
        saveBrokerPurpose('exness', safePurpose);
        lastRequestedPurposeRef.current = safePurpose;
        hydratedFromServerRef.current = true;
        onPurposeChange?.(safePurpose);
        invalidateExnessDirectChartFeedCache();
        await sharedCloudBrokerSyncManager
          .refresh({ force: true, workerUrl: baseUrl, authToken: token })
          .catch(() => {});
        lastReportedRef.current = true;
        onStatusChange?.(true);
        if (onConnectSuccess) {
          onConnectSuccess();
          return;
        }
        setFeedback({
          ok: true,
          text:
            res.message ||
            `Exness Direct API connected${res.instrumentsCount ? ` · ${res.instrumentsCount} tradable instruments ready` : ''}. Works 24/7 on Mobile & Web!`,
        });
        await refreshState(true);
      } else {
        setFeedback({ ok: false, text: res.error || 'Could not verify Exness Direct API credentials.' });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const { baseUrl, token } = await resolveWorker();
      if (!token) return;
      const res = await disconnectExnessDirectApiClient(baseUrl, token);
      if (!mountedRef.current) return;
      if (res.ok) {
        setStatus(null);
        setAccount(null);
        setPositions([]);
        setOrders([]);
        setPrivateKey('');
        setApiKey('');
        setEditingPosId(null);
        setSubTab('setup');
        sharedExnessDirectChartStream.stopAll();
        invalidateExnessDirectChartFeedCache();
        void sharedCloudBrokerSyncManager.refresh({ force: true, workerUrl: baseUrl, authToken: token });
        lastReportedRef.current = false;
        onStatusChange?.(false);
        setFeedback({ ok: true, text: res.message || 'Exness Direct API disconnected.' });
      } else {
        setFeedback({ ok: false, text: res.error || 'Failed to disconnect Exness Direct API.' });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handlePlaceOrder = async () => {
    if (busy) return;
    if (!canTradeLive) {
      setFeedback({ ok: false, text: 'Switch mode to Live Trading or Both to execute Exness orders.' });
      return;
    }
    if (isTradeDisabled || isCloseOnly) {
      setFeedback({
        ok: false,
        text: isTradeDisabled
          ? 'Exness account trade_mode is trading_disabled.'
          : 'Exness account is in close_only mode — new positions/orders are restricted.',
      });
      return;
    }
    if (!orderArmed) {
      setFeedback({ ok: false, text: 'Tick the Live Exness Direct API confirmation box first.' });
      return;
    }
    if (isSimulationModeActive()) {
      setFeedback({
        ok: false,
        text: 'Simulation Mode uses synthetic prices — real Exness orders are blocked. Exit Simulation Mode first.',
      });
      return;
    }
    const sym = orderSymbol.trim().toUpperCase();
    const lots = Number(orderLots);
    const px = orderPrice.trim() ? Number(orderPrice) : undefined;
    const sl = orderSl.trim() ? Number(orderSl) : null;
    const tp = orderTp.trim() ? Number(orderTp) : null;
    if (!sym || !Number.isFinite(lots) || lots <= 0) {
      setFeedback({ ok: false, text: 'Enter a valid Exness symbol and positive lot size.' });
      return;
    }
    if ((orderType === 'LIMIT' || orderType === 'STOP') && (!px || !Number.isFinite(px) || px <= 0)) {
      setFeedback({ ok: false, text: `${orderType} order requires a positive price.` });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      if (onBeforeLiveTrade) {
        const gateErr = await onBeforeLiveTrade(`${orderSide} ${lots} lot ${sym} (Exness API)`);
        if (gateErr) {
          if (mountedRef.current) setFeedback({ ok: false, text: gateErr });
          return;
        }
      }
      const { baseUrl, token } = await resolveWorker();
      if (!token) {
        setFeedback({ ok: false, text: 'Sign in required for Exness Direct API trading.' });
        return;
      }
      const res = await placeExnessDirectOrderClient(baseUrl, token, {
        symbol: sym,
        side: orderSide,
        orderType,
        lots,
        price: px,
        stopLoss: sl,
        takeProfit: tp,
      });
      if (!mountedRef.current) return;
      setFeedback({
        ok: res.ok,
        text: res.ok
          ? res.message || `Exness ${orderSide} ${lots} ${sym} submitted.`
          : res.error || 'Exness order rejected.',
      });
      setOrderArmed(false);
      await refreshState(true);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleClosePosition = async (positionId: string) => {
    if (!canTradeLive || isSimulationModeActive() || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      if (onBeforeLiveTrade) {
        const gateErr = await onBeforeLiveTrade(`Close Exness position #${positionId}`);
        if (gateErr) {
          if (mountedRef.current) setFeedback({ ok: false, text: gateErr });
          return;
        }
      }
      const { baseUrl, token } = await resolveWorker();
      if (!token) return;
      const res = await closeExnessDirectPositionClient(baseUrl, token, { positionId });
      if (!mountedRef.current) return;
      setFeedback({ ok: res.ok, text: res.message || res.error || 'Position close requested.' });
      await refreshState(true);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleSavePositionSlTp = async (
    pos: ExnessDirectPositionItem,
    stopLoss: number | null,
    takeProfit: number | null,
  ) => {
    if (!canTradeLive || isSimulationModeActive() || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const { baseUrl, token } = await resolveWorker();
      if (!token) return;
      const res = await amendExnessDirectPositionSlTpClient(baseUrl, token, {
        positionId: pos.positionId,
        symbol: pos.symbol,
        sltpOrderId: pos.sltpOrderId,
        stopLoss,
        takeProfit,
      });
      if (!mountedRef.current) return;
      setFeedback({ ok: res.ok, text: res.message || res.error || 'SL/TP updated.' });
      if (res.ok) setEditingPosId(null);
      await refreshState(true);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!canTradeLive || isSimulationModeActive() || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const { baseUrl, token } = await resolveWorker();
      if (!token) return;
      const res = await cancelExnessDirectOrderClient(baseUrl, token, orderId);
      if (!mountedRef.current) return;
      setFeedback({ ok: res.ok, text: res.message || res.error || 'Cancel order submitted.' });
      await refreshState(true);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleSetupKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      void handleConnect();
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

  return (
    <div
      data-testid="exness-direct-api-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      {/* Header Row: 24/7 Cloud Pill + Setup/Trade Sub-tabs */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '4px 8px',
            borderRadius: 7,
            background: 'rgba(16, 185, 129, 0.12)',
            border: '1px solid rgba(16, 185, 129, 0.3)',
            color: theme.green,
            fontSize: 10.5,
            fontWeight: 700,
          }}
        >
          <Zap size={12} />
          <span>24/7 Cloud API · Works with Laptop Off</span>
        </div>

        <div style={{ display: 'inline-flex', gap: 4 }}>
          <button
            type="button"
            data-testid="exness-api-subtab-setup"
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
            API Key Setup
          </button>
          {canTradeLive && (
            <button
              type="button"
              data-testid="exness-api-subtab-trade"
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

      {/* Live Connection Status Banner */}
      <div
        data-testid="exness-api-status-banner"
        style={{
          padding: '8px 10px',
          borderRadius: 9,
          background: isConnected ? 'rgba(16, 185, 129, 0.10)' : 'rgba(59, 130, 246, 0.08)',
          border: `1px solid ${isConnected ? 'rgba(16, 185, 129, 0.35)' : 'rgba(59, 130, 246, 0.28)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5 }}>
          {isConnected ? (
            <Activity size={14} color={theme.green} />
          ) : (
            <Cloud size={14} color={theme.accent} />
          )}
          <div>
            <div style={{ fontWeight: 700, color: isConnected ? theme.green : theme.text }}>
              {isConnected
                ? `EXNESS DIRECT API ONLINE · #${status?.accountId} (${status?.isDemo ? 'DEMO' : 'LIVE'})`
                : 'Connect Official Exness Trader API (Ed25519 Signed)'}
            </div>
            <div style={{ fontSize: 10.5, color: theme.subText }}>
              {isConnected && account
                ? `${account.accountType} · Bal ${account.currency} ${account.balance.toFixed(2)} · Eq ${account.equity.toFixed(2)} · 1:${account.leverage}`
                : isConnected
                  ? `${status?.accountType || 'Exness'} · Key ${status?.maskedKey || '****'} · AP ${status?.accessPointHost || 'Discovered'}`
                  : 'Requires Exness platform account (not MT4/MT5) + API key from Exness Personal Area -> Profile -> API management.'}
            </div>
          </div>
        </div>
        <div style={{ display: 'inline-flex', gap: 5 }}>
          {isConnected && (
            <button
              type="button"
              onClick={() => void refreshState(true)}
              title="Refresh Exness account snapshot"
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
          )}
          {isConnected && (
            <button
              type="button"
              data-testid="exness-api-disconnect-btn"
              disabled={busy}
              onClick={() => void handleDisconnect()}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                border: `1px solid ${theme.red}55`,
                background: `${theme.red}14`,
                color: theme.red,
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Unplug size={11} />
              <span>Disconnect</span>
            </button>
          )}
        </div>
      </div>

      {/* Account Restriction Banner when close_only or trading_disabled */}
      {isConnected && (isTradeDisabled || isCloseOnly) && (
        <div
          data-testid="exness-api-restriction-banner"
          style={{
            padding: '7px 9px',
            borderRadius: 8,
            background: 'rgba(245, 158, 11, 0.12)',
            border: '1px solid rgba(245, 158, 11, 0.35)',
            color: '#FBBF24',
            fontSize: 11,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <AlertTriangle size={13} style={{ flexShrink: 0 }} />
          <span>
            {isTradeDisabled
              ? 'Exness reports trade_mode = trading_disabled on this account.'
              : 'Exness reports account_status = close_only — you can close positions or cancel orders, but opening new trades is restricted.'}
          </span>
        </div>
      )}

      {subTab === 'setup' ? (
        <>
          {/* Note: div[role="form"] avoids invalid nested <form> inside Desktop TradingBrokerLoginModal */}
          <div role="form" aria-label="Exness Direct API Credentials" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 3 }}>
                  Exness Account ID *
                </label>
                <input
                  type="text"
                  data-testid="exness-api-account-id-input"
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  onKeyDown={handleSetupKeyDown}
                  placeholder="e.g. 152706877"
                  autoComplete="off"
                  style={inputStyle}
                />
              </div>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 3 }}>
                  Gateway Hostname (DNS Hostnames) *
                </label>
                <input
                  type="text"
                  data-testid="exness-api-gateway-input"
                  value={discoveryBaseUrl}
                  onChange={(e) => setDiscoveryBaseUrl(e.target.value)}
                  onKeyDown={handleSetupKeyDown}
                  placeholder="e.g. https://gw.exness-api.com"
                  autoComplete="off"
                  style={inputStyle}
                />
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 3 }}>
                <label style={{ fontSize: 10.5, color: theme.subText }}>
                  Exness API Key (EXN-API-KEY) *
                </label>
                <button
                  type="button"
                  data-testid="toggle-exness-api-key-visibility"
                  aria-label={showApiKey ? 'Hide Exness API Key' : 'Show Exness API Key'}
                  onClick={() => setShowApiKey((v) => !v)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: theme.accent,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                  }}
                >
                  {showApiKey ? <EyeOff size={11} /> : <Eye size={11} />}
                  <span>{showApiKey ? 'Hide' : 'Show'}</span>
                </button>
              </div>
              <input
                type={showApiKey ? 'text' : 'password'}
                data-testid="exness-api-key-input"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                onKeyDown={handleSetupKeyDown}
                placeholder={status?.maskedKey ? `${status.maskedKey} (enter to update)` : 'exnsk-...'}
                autoComplete="off"
                style={inputStyle}
              />
            </div>

            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 3 }}>
                <label style={{ fontSize: 10.5, color: theme.subText }}>
                  Ed25519 Private Key (128-char hex or PKCS#8 PEM) *
                </label>
                <button
                  type="button"
                  onClick={() => setShowPrivateKey((v) => !v)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: theme.accent,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                  }}
                >
                  {showPrivateKey ? <EyeOff size={11} /> : <Eye size={11} />}
                  <span>{showPrivateKey ? 'Hide' : 'Show'}</span>
                </button>
              </div>
              {showPrivateKey ? (
                <textarea
                  data-testid="exness-api-private-key-input"
                  value={privateKey}
                  onChange={(e) => setPrivateKey(e.target.value)}
                  placeholder="Paste 128-char hex private key from Exness Key Management or -----BEGIN PRIVATE KEY-----"
                  rows={2}
                  style={{ ...inputStyle, fontFamily: 'monospace', fontSize: 11, resize: 'vertical' }}
                />
              ) : (
                <input
                  type="password"
                  data-testid="exness-api-private-key-input"
                  value={privateKey}
                  onChange={(e) => setPrivateKey(e.target.value)}
                  onKeyDown={handleSetupKeyDown}
                  placeholder="Paste 128-char hex private key or PKCS#8 PEM"
                  autoComplete="new-password"
                  style={{ ...inputStyle, fontFamily: 'monospace' }}
                />
              )}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 10.5,
                color: theme.subText,
                padding: '6px 8px',
                borderRadius: 7,
                background: theme.inputBg,
                border: `1px solid ${theme.border}`,
              }}
            >
              <ShieldCheck size={13} color={theme.green} style={{ flexShrink: 0 }} />
              <span>
                Private key is AES-256-GCM encrypted in our server vault and signed server-side with Ed25519 — never stored in your browser.
              </span>
            </div>

            <button
              type="button"
              data-testid="exness-api-connect-btn"
              disabled={busy}
              onClick={() => void handleConnect()}
              style={{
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
              <KeyRound size={13} />
              <span>
                {busy
                  ? 'Discovering Access Point & Verifying...'
                  : isConnected
                    ? 'Update & Re-Verify Exness Direct API'
                    : 'Verify & Connect Exness Direct API'}
              </span>
            </button>
          </div>

          {/* Collapsible 4-Step Exness Setup Guide */}
          <div
            style={{
              borderRadius: 8,
              border: `1px solid ${theme.border}`,
              background: theme.inputBg,
              overflow: 'hidden',
            }}
          >
            <button
              type="button"
              data-testid="exness-api-guide-toggle"
              onClick={() => setGuideOpen((v) => !v)}
              style={{
                width: '100%',
                padding: '8px 10px',
                background: 'transparent',
                border: 'none',
                color: theme.text,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <span>How to get your Exness Direct API Key (4 steps)</span>
              {guideOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {guideOpen && (
              <div
                style={{
                  padding: '0 10px 10px',
                  fontSize: 11,
                  color: theme.subText,
                  lineHeight: 1.55,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <div>1. Open <strong>Exness Personal Area</strong> -&gt; <strong>Profile</strong> -&gt; <strong>API management</strong> (Full KYC required).</div>
                <div>2. Click <strong>Create API key</strong>, choose <strong>Trading</strong> scope (<em>Read-only</em> for Data Feed, or <em>Full access</em> for Live Trading), and select your <strong>Exness platform account</strong> (not MT4/MT5).</div>
                <div>3. Copy the <strong>API Key</strong> (<code>exnsk-...</code>) and the <strong>128-character Private Key</strong> shown once on creation.</div>
                <div>4. Copy the <strong>Main Gateway Hostname</strong> from the <strong>DNS Hostnames</strong> box on the right side of API management and paste all 4 fields above.</div>
                <div style={{ display: 'flex', gap: 12, marginTop: 3 }}>
                  <a
                    href="https://my.exness.com"
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: theme.accent, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}
                  >
                    <span>Open Exness PA</span>
                    <ExternalLink size={11} />
                  </a>
                  <a
                    href="https://www.exness-api.com/"
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: theme.accent, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}
                  >
                    <span>Exness API Docs</span>
                    <ExternalLink size={11} />
                  </a>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        /* Live Trade + Open Positions + Pending Orders via Direct Exness Trader API */
        <div data-testid="exness-api-trade-panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div role="form" aria-label="Exness Live Order Ticket" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.9fr 0.9fr', gap: 6 }}>
              <div>
                <label style={{ fontSize: 10.5, color: theme.subText, display: 'block', marginBottom: 2 }}>Symbol</label>
                <input
                  type="text"
                  data-testid="exness-api-order-symbol-input"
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
                  data-testid="exness-api-order-lots-input"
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
                data-testid="exness-api-order-arm-checkbox"
                checked={orderArmed}
                onChange={(e) => setOrderArmed(e.target.checked)}
              />
              <span>
                Arm {status?.isDemo ? 'Demo' : 'Live'} Exness Direct API order ({orderSide} {orderLots} lot {orderSymbol})
              </span>
            </label>

            <button
              type="button"
              data-testid="exness-api-place-order-btn"
              disabled={busy || !orderArmed || !isConnected || isTradeDisabled || isCloseOnly}
              onClick={() => void handlePlaceOrder()}
              style={{
                padding: '9px 12px',
                borderRadius: 8,
                border: 'none',
                background: orderSide === 'BUY' ? theme.green : theme.red,
                color: '#041214',
                fontSize: 12,
                fontWeight: 800,
                opacity: busy || !orderArmed || !isConnected || isTradeDisabled || isCloseOnly ? 0.55 : 1,
                cursor: busy || !orderArmed || !isConnected || isTradeDisabled || isCloseOnly ? 'not-allowed' : 'pointer',
              }}
            >
              {busy ? 'Executing via Exness API...' : `Execute ${orderSide} ${orderLots} ${orderSymbol} (${orderType})`}
            </button>
          </div>

          {/* Open Positions */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: theme.subText }}>
              Open Exness Positions ({positions.length})
            </div>
            {positions.length === 0 ? (
              <div style={{ fontSize: 11, color: theme.subText, padding: '6px 8px', borderRadius: 7, background: theme.inputBg }}>
                No open positions on connected Exness account.
              </div>
            ) : (
              positions.map((pos) => {
                const isEditing = editingPosId === pos.positionId;
                return (
                  <div
                    key={pos.positionId}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: theme.inputBg,
                      border: `1px solid ${theme.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      fontSize: 11,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div>
                        <div style={{ fontWeight: 700, color: theme.text }}>
                          <span style={{ color: pos.side === 'BUY' ? theme.green : theme.red }}>{pos.side}</span>{' '}
                          {pos.volume} {pos.symbol}{' '}
                          <span style={{ color: theme.subText, fontWeight: 500 }}>#{pos.positionId}</span>
                        </div>
                        <div style={{ fontSize: 10.5, color: theme.subText }}>
                          Open {pos.openPrice}
                          {pos.stopLoss ? ` · SL ${pos.stopLoss}` : ''}
                          {pos.takeProfit ? ` · TP ${pos.takeProfit}` : ''}
                          {pos.swap ? ` · Swap ${pos.swap.toFixed(2)}` : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (isEditing) {
                              setEditingPosId(null);
                            } else {
                              setEditingPosId(pos.positionId);
                              setEditSlInput(pos.stopLoss ? String(pos.stopLoss) : '');
                              setEditTpInput(pos.takeProfit ? String(pos.takeProfit) : '');
                            }
                          }}
                          style={{
                            padding: '4px 7px',
                            borderRadius: 6,
                            border: `1px solid ${theme.border}`,
                            background: 'transparent',
                            color: theme.subText,
                            fontSize: 10,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                          }}
                        >
                          <Pencil size={10} />
                          <span>SL/TP</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleClosePosition(pos.positionId)}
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

                    {isEditing && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto auto', gap: 5, alignItems: 'center' }}>
                        <input
                          type="number"
                          step="any"
                          placeholder="Stop Loss"
                          value={editSlInput}
                          onChange={(e) => setEditSlInput(e.target.value)}
                          style={{ ...inputStyle, padding: '5px 7px', fontSize: 11 }}
                        />
                        <input
                          type="number"
                          step="any"
                          placeholder="Take Profit"
                          value={editTpInput}
                          onChange={(e) => setEditTpInput(e.target.value)}
                          style={{ ...inputStyle, padding: '5px 7px', fontSize: 11 }}
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void handleSavePositionSlTp(
                              pos,
                              editSlInput.trim() ? Number(editSlInput) : null,
                              editTpInput.trim() ? Number(editTpInput) : null,
                            )
                          }
                          style={{
                            padding: '5px 8px',
                            borderRadius: 6,
                            border: 'none',
                            background: theme.accent,
                            color: '#FFFFFF',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Save
                        </button>
                        {(pos.stopLoss || pos.takeProfit) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSavePositionSlTp(pos, null, null)}
                            style={{
                              padding: '5px 7px',
                              borderRadius: 6,
                              border: `1px solid ${theme.red}44`,
                              background: 'transparent',
                              color: theme.red,
                              fontSize: 10,
                              cursor: 'pointer',
                            }}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Pending Orders */}
          {orders.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: theme.subText }}>
                Pending Exness Orders ({orders.length})
              </div>
              {orders.map((ord) => (
                <div
                  key={ord.orderId}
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
                    onClick={() => void handleCancelOrder(ord.orderId)}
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
          data-testid="exness-api-feedback"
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
          {feedback.ok ? (
            <CheckCircle2 size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          ) : (
            <ShieldAlert size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          )}
          <span>{feedback.text}</span>
        </div>
      )}
    </div>
  );
};
