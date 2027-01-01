import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  connectBinanceByoApiKey as workerConnectBinance,
  disconnectBinanceByoApiKey as workerDisconnectBinance,
  fetchPersonalBinanceBulkTickers,
  fetchPersonalBinanceCandles,
  fetchPersonalBinanceCandlesDetailed,
  fetchPersonalBinanceQuote,
  getBinanceByoStatus,
  isValidBinanceApiKeyFormat,
  verifyBinanceReadOnlyApiKey,
} from '../../cloudflare/worker/src/binanceByo';
import {
  permanentlyDeleteUserAccount,
  renderPrivacyPolicyHtml,
  renderRefundPolicyHtml,
  renderTermsAndDisclaimerHtml,
  renderWebAccountDeletionHtml,
} from '../../cloudflare/worker/src/accountCompliance';
import {
  buildUnifiedBrokerSyncState,
  setUserBrokerPurpose,
} from '../../cloudflare/worker/src/brokerCloudSync';
import { disconnectBinanceByoApiKey as clientDisconnectBinance } from '../services/binanceByoClient';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  getConnectedBrokersSummary,
  getConnectedDataBrokerLabel,
  isFamilyAuthorizedForData,
  setDesktopBrokerAuthSnapshot,
} from '../services/byoFeedPolicy';
import {
  CURRENT_LEGAL_VERSION,
  acceptCurrentLegal,
  clearLegalAcceptance,
  getLegalAcceptanceRecord,
  hasAcceptedCurrentLegal,
  setLegalGateTestOverride,
  shouldShowFirstLaunchLegalGate,
} from '../services/legalCompliance';
import { LegalComplianceModal } from '../components/legal/LegalComplianceModal';
import { BrokerConnectPanel } from '../components/layout/BrokerConnectPanel';
import { TradingBrokerLoginModal } from '../components/layout/TradingBrokerLoginModal';
import { MobileBrokerHubModal } from '../mobile/MobileBrokerHubModal';
import { useAppStore } from '../store/useAppStore';

const VALID_TEST_BINANCE_KEY = 'A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q7R8S9T0U1V2W3X4Y5Z6A7B8C9D0E1F2';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(String(key), String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    writable: true,
    value: mockStorage,
  });
  return mockStorage;
}

function createInMemoryBrokerDb(): D1DatabaseLike {
  const connections = new Map<string, Record<string, unknown>>();
  return {
    prepare(query: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          args = values;
          return stmt;
        },
        async run() {
          const sql = query.replace(/\s+/g, ' ').trim();
          if (sql.startsWith('INSERT INTO user_broker_connections')) {
            const [userId, brokerId, verified, clientLabel, encryptedPayload, connectedAtMs, updatedAtMs] = args;
            connections.set(`${userId}::${brokerId}`, {
              user_id: userId,
              broker_id: brokerId,
              status: 'connected',
              verified,
              is_primary: 0,
              connect_mode: 'manual',
              client_label: clientLabel,
              encrypted_payload: encryptedPayload,
              connected_at_ms: connectedAtMs,
              updated_at_ms: updatedAtMs,
            });
          } else if (sql.startsWith('DELETE FROM user_broker_connections')) {
            const [userId, brokerId] = args;
            connections.delete(`${userId}::${brokerId}`);
          }
          return { success: true };
        },
        async first<T>() {
          const sql = query.replace(/\s+/g, ' ').trim();
          if (sql.includes('FROM user_broker_connections') && sql.includes('broker_id = ?')) {
            const [userId, brokerId] = args;
            return (connections.get(`${userId}::${brokerId}`) as T) ?? null;
          }
          return null;
        },
        async all<T>() {
          const sql = query.replace(/\s+/g, ' ').trim();
          if (sql.includes('FROM user_broker_connections')) {
            const [userId] = args;
            const rows = Array.from(connections.values()).filter((r) => r.user_id === userId);
            return { results: rows as T[], success: true };
          }
          return { results: [] as T[], success: true };
        },
      };
      return stmt;
    },
    async batch<T = unknown>() {
      return [] as T[];
    },
  };
}

const DESKTOP_COLORS = {
  bg: '#0c0f16',
  headerBg: '#121722',
  border: '#232a3b',
  borderSubtle: '#181d29',
  text: '#e8ebf2',
  textMuted: '#7d8393',
  textSecondary: '#b8bcc7',
  inputBg: '#090c12',
  inputBorder: '#232a3b',
  cardBg: '#121722',
};

const MOBILE_PALETTE = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1E293B',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.18)',
  accentText: '#60A5FA',
  green: '#10B981',
  red: '#F23645',
  inputBg: '#0F172A',
  legendBg: 'rgba(11,15,25,0.9)',
  canvasBg: '#0B0F19',
  gridColor: '#1E293B',
  crosshair: '#64748B',
};

describe('Step 2 — Binance Personal Read-Only API Key & Commercial Legal Compliance Pack', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    setLegalGateTestOverride(null);
    setDesktopBrokerAuthSnapshot({
      fyers: false,
      coindcx: false,
      binance: false,
      mt5Local: false,
      exnessGateway: false,
    });
    useAppStore.setState({
      connectedTradingAccount: 'PAPER',
      tradingBrokerLoginModalBroker: null,
      unifiedBrokerModalId: null,
      appTheme: 'dark',
    });
  });

  afterEach(() => {
    setLegalGateTestOverride(null);
    delete (window as unknown as { insiderview?: unknown }).insiderview;
  });

  it('validates, encrypts, proxies candles/quotes, syncs, and disconnects Binance Read-Only API Key in Worker vault', async () => {
    expect(isValidBinanceApiKeyFormat('short')).toBe(false);
    expect(isValidBinanceApiKeyFormat(VALID_TEST_BINANCE_KEY)).toBe(true);

    // Rejects invalid key returned by Binance (-2015)
    const rejectFetch = vi.fn(async () =>
      new Response(JSON.stringify({ code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' }), {
        status: 401,
      }),
    );
    const badVerify = await verifyBinanceReadOnlyApiKey(VALID_TEST_BINANCE_KEY, rejectFetch);
    expect(badVerify.ok).toBe(false);
    expect(badVerify.error).toContain('Invalid API-key');

    // Accepts & encrypts valid Read-Only key, never echoes raw key, and proxies candles + quote with X-MBX-APIKEY
    const db = createInMemoryBrokerDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'step2-test-jwt-secret-key-2026-commercial',
      VAULT_MASTER_KEY: 'step2-test-broker-encryption-master-key-2026',
    };

    const okFetch = vi.fn(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('X-MBX-APIKEY')).toBe(VALID_TEST_BINANCE_KEY);

      if (url.includes('/api/v3/historicalTrades')) {
        return new Response(JSON.stringify([{ id: 1, price: '95000.00', qty: '0.1' }]), { status: 200 });
      }
      if (url.includes('/api/v3/klines')) {
        return new Response(
          JSON.stringify([
            [1735000000000, '94000', '95500', '93800', '95100', '120.5', 1735003599999, '0', 100, '70.2'],
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/api/v3/ticker/24hr')) {
        return new Response(
          JSON.stringify({
            lastPrice: '95125.50',
            bidPrice: '95125.00',
            askPrice: '95126.00',
            priceChangePercent: '2.45',
            highPrice: '96000',
            lowPrice: '92500',
            volume: '15000',
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const connectRes = await workerConnectBinance(env, 'user_1', VALID_TEST_BINANCE_KEY, okFetch);
    expect(connectRes.status).toBe(200);
    expect(connectRes.body.ok).toBe(true);
    expect(connectRes.body.status?.connected).toBe(true);
    expect(connectRes.body.status?.verified).toBe(true);
    expect(JSON.stringify(connectRes.body)).not.toContain(VALID_TEST_BINANCE_KEY);

    // Cloud sync state includes Binance connected status
    const syncState = await buildUnifiedBrokerSyncState(env, 'user_1', 'https://edge.test');
    expect(syncState.binance.connected).toBe(true);
    expect(syncState.connectedBrokerIds).toContain('binance');
    expect(syncState.activeDataBrokers.binance).toBe(true);

    // Personal candles & quote succeed for user_1 and fail closed (null) for another user_2
    const candles = await fetchPersonalBinanceCandles(
      env,
      'user_1',
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      okFetch,
    );
    expect(candles?.candles).toHaveLength(1);
    expect(candles?.candles[0].close).toBe(95100);
    expect(candles?.candles[0].buyVolume).toBeCloseTo(70.2);

    const quote = await fetchPersonalBinanceQuote(env, 'user_1', 'BINANCE_SPOT', 'BTCUSDT', okFetch);
    expect(quote?.price).toBe(95125.5);

    const unauthCandles = await fetchPersonalBinanceCandles(
      env,
      'user_2',
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      okFetch,
    );
    expect(unauthCandles).toBeNull();

    // Disconnect wipes stored key cleanly
    const disc = await workerDisconnectBinance(env, 'user_1');
    expect(disc.status).toBe(200);
    expect((await getBinanceByoStatus(env, 'user_1')).connected).toBe(false);
  });

  it('connects & disconnects Binance Read-Only API Key from Desktop Broker Hub and authorizes BYO feed policy', async () => {
    let savedConfigured = false;
    const saveConfigMock = vi.fn(async ({ apiKey }: { apiKey: string }) => {
      savedConfigured = Boolean(apiKey);
      return {
        configured: savedConfigured,
        verified: true,
        maskedApiKey: `${apiKey.slice(0, 4)}****${apiKey.slice(-4)}`,
        updatedAt: new Date().toISOString(),
        lastError: null,
      };
    });
    const disconnectMock = vi.fn(async () => {
      savedConfigured = false;
      return { configured: false, verified: false, maskedApiKey: '', updatedAt: null, lastError: null };
    });

    (window as unknown as { insiderview: Record<string, unknown> }).insiderview = {
      binance: {
        getConfig: vi.fn(async () => ({
          configured: savedConfigured,
          verified: savedConfigured,
          maskedApiKey: savedConfigured ? 'A1B2****E1F2' : '',
          updatedAt: null,
          lastError: null,
        })),
        saveConfig: saveConfigMock,
        testConnection: vi.fn(async () => ({ success: true, verified: true, message: 'Verified live.' })),
        disconnect: disconnectMock,
      },
      tradingBroker: {
        listAccounts: vi.fn(async () => ({})),
      },
    };

    expect(isFamilyAuthorizedForData('BINANCE')).toBe(false);

    render(
      <>
        <BrokerConnectPanel colors={DESKTOP_COLORS} />
        <TradingBrokerLoginModal />
      </>,
    );

    expect(screen.getByTestId('broker-card-binance')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-connect-binance-btn'));

    expect(screen.getByTestId('binance-connect-form')).toBeInTheDocument();
    const input = screen.getByTestId('binance-api-key-input');
    fireEvent.change(input, { target: { value: VALID_TEST_BINANCE_KEY } });
    fireEvent.click(screen.getByTestId('binance-connect-submit-btn'));

    await waitFor(() => {
      expect(saveConfigMock).toHaveBeenCalledWith({ apiKey: VALID_TEST_BINANCE_KEY });
      expect(isFamilyAuthorizedForData('BINANCE')).toBe(true);
    });

    expect(getConnectedDataBrokerLabel()).toContain('Binance API');
    expect(getConnectedBrokersSummary().names).toContain('Binance');

    // Disconnect wipes Desktop DPAPI vault & revokes BYO authorization
    fireEvent.click(await screen.findByTestId('binance-disconnect-btn'));
    await waitFor(() => {
      expect(disconnectMock).toHaveBeenCalledTimes(1);
      expect(isFamilyAuthorizedForData('BINANCE')).toBe(false);
    });
  });

  it('opens Mobile Binance Read-Only API Key sheet even on Google Play build (Read-Only DATA compliance)', () => {
    render(
      <MobileBrokerHubModal
        open
        palette={MOBILE_PALETTE}
        brokerConnections={[]}
        allowCoinDcxRealTrading={false}
        coinDcxLiveStatus={null}
        onSelectIndianBroker={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('mobile-hub-badge-binance')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-hub-broker-card-binance'));
    expect(screen.getByTestId('mobile-binance-connect-sheet')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-binance-api-key-input')).toBeInTheDocument();
  });

  it('renders Worker /terms, /privacy, and /refund commercial legal pages with SEBI, BYO & 7-day refund clauses', () => {
    const termsHtml = renderTermsAndDisclaimerHtml();
    expect(termsHtml).toContain('SEBI');
    expect(termsHtml).toContain('BYO-Broker');
    expect(termsHtml).toContain('Simulation Mode');
    expect(termsHtml).toContain('Binance Read-Only API Key');
    expect(termsHtml).toContain('href="/refund"');

    const privacyHtml = renderPrivacyPolicyHtml('https://api.insiderview.app');
    expect(privacyHtml).toContain('Razorpay');
    expect(privacyHtml).toContain('Stripe');
    expect(privacyHtml).toContain('Windows DPAPI');
    expect(privacyHtml).toContain('AES-256-GCM');
    expect(privacyHtml).toContain('href="/refund"');

    const refundHtml = renderRefundPolicyHtml();
    expect(refundHtml).toContain('7 calendar days');
    expect(refundHtml).toContain('Razorpay');
    expect(refundHtml).toContain('Stripe');
    expect(refundHtml).toContain('billing@tradingiceberg.com');
    expect(refundHtml).toContain('5–7 business days');
  });

  it('enforces first-launch legal acceptance gate, persists versioned consent, and supports 4-tab reader mode', () => {
    clearLegalAcceptance('u_legal_1');
    // Default Vitest runtime suppresses automatic gate unless explicitly enabled
    expect(shouldShowFirstLaunchLegalGate('u_legal_1')).toBe(false);

    // Enable gate explicitly to test real runtime flow
    setLegalGateTestOverride(true);
    expect(shouldShowFirstLaunchLegalGate('u_legal_1')).toBe(true);
    expect(hasAcceptedCurrentLegal('u_legal_1')).toBe(false);

    const onAccept = vi.fn();
    const { rerender } = render(
      <LegalComplianceModal
        open
        mode="gate"
        initialTab="disclaimer"
        userId="u_legal_1"
        onAccept={onAccept}
      />,
    );

    expect(screen.getByTestId('legal-first-launch-gate')).toBeInTheDocument();
    const acceptBtn = screen.getByTestId('legal-gate-accept-btn');
    expect(acceptBtn).toBeDisabled();

    // Switch across all 4 policy tabs before accepting
    fireEvent.click(screen.getByTestId('legal-tab-terms'));
    expect(screen.getByTestId('legal-panel-terms')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('legal-tab-privacy'));
    expect(screen.getByTestId('legal-panel-privacy')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('legal-tab-refund'));
    expect(screen.getByTestId('legal-panel-refund')).toBeInTheDocument();

    // Check acknowledgment box and accept
    fireEvent.click(screen.getByTestId('legal-gate-checkbox'));
    expect(acceptBtn).not.toBeDisabled();
    fireEvent.click(acceptBtn);

    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(hasAcceptedCurrentLegal('u_legal_1')).toBe(true);
    expect(getLegalAcceptanceRecord('u_legal_1')?.version).toBe(CURRENT_LEGAL_VERSION);
    expect(shouldShowFirstLaunchLegalGate('u_legal_1')).toBe(false);

    // Reader mode supports closing via button & Esc
    const onClose = vi.fn();
    rerender(
      <LegalComplianceModal
        open
        mode="reader"
        initialTab="refund"
        userId="u_legal_1"
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId('legal-compliance-modal')).toBeInTheDocument();
    expect(screen.getByTestId('legal-panel-refund')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('legal-reader-done-btn'));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Direct helper check & strict multi-user isolation (User A acceptance NEVER leaks to User B!)
    acceptCurrentLegal('u_legal_2');
    expect(hasAcceptedCurrentLegal('u_legal_2')).toBe(true);
    expect(hasAcceptedCurrentLegal('u_legal_3_different_user')).toBe(false);
    expect(shouldShowFirstLaunchLegalGate('u_legal_3_different_user')).toBe(true);
  });

  it('deep-audit hardening: honest Web/Mobile disconnect failure, 451/429 discriminated errors, bulk tickers, read-only guard & GDPR deletion', async () => {
    // 1) Web/Mobile disconnect returns ok: false when Cloud Vault wipe fails (no false-positive wipe)
    const failingDisconnectFetch = vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 500 }));
    const failedClientDisc = await clientDisconnectBinance({
      workerUrl: 'https://edge.test',
      authToken: 'valid_jwt',
      fetchFn: failingDisconnectFetch as unknown as typeof fetch,
    });
    expect(failedClientDisc.ok).toBe(false);
    expect(failedClientDisc.cloudCleared).toBe(false);

    // 2) Worker Binance discriminated 451 GEO_RESTRICTED & 429 RATE_LIMITED + bulk tickers + read-only purpose guard
    const db = createInMemoryBrokerDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'step2-audit-jwt-secret-2026',
      VAULT_MASTER_KEY: 'step2-audit-vmk-secret-2026',
    };
    const okConnectFetch = vi.fn(async () =>
      new Response(JSON.stringify([{ id: 1, price: '95000', qty: '0.1' }]), { status: 200 }),
    );
    await workerConnectBinance(env, 'audit_u1', VALID_TEST_BINANCE_KEY, okConnectFetch);

    // Rejects setting read-only Binance to 'trading'
    const badPurpose = await setUserBrokerPurpose(env, 'audit_u1', 'binance', 'trading');
    expect(badPurpose.status).toBe(400);
    expect(badPurpose.body.ok).toBe(false);

    // HTTP 451 surfaces GEO_RESTRICTED (never NOT_CONNECTED)
    const geoFetch = vi.fn(async () => new Response('Unavailable For Legal Reasons', { status: 451 }));
    const geoRes = await fetchPersonalBinanceCandlesDetailed(
      env,
      'audit_u1',
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      geoFetch,
    );
    expect(geoRes.ok).toBe(false);
    if (!geoRes.ok) expect(geoRes.reason).toBe('GEO_RESTRICTED');

    // HTTP 429 short-circuits immediately with Retry-After (1 attempt, not 5)
    const rlFetch = vi.fn(async () => new Response('{}', { status: 429, headers: { 'Retry-After': '45' } }));
    const rlRes = await fetchPersonalBinanceCandlesDetailed(
      env,
      'audit_u1',
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '1h', limit: 10 },
      rlFetch,
    );
    expect(rlFetch).toHaveBeenCalledTimes(1);
    expect(rlRes.ok).toBe(false);
    if (!rlRes.ok) {
      expect(rlRes.reason).toBe('RATE_LIMITED');
      expect(rlRes.retryAfterSec).toBe(45);
    }

    // Bulk tickers fetch returns >4 symbols in 1 authenticated request
    const bulkFetch = vi.fn(async () =>
      new Response(
        JSON.stringify([
          { symbol: 'BTCUSDT', lastPrice: '95000', bidPrice: '94999', askPrice: '95001', priceChangePercent: '2.1' },
          { symbol: 'ETHUSDT', lastPrice: '3400', bidPrice: '3399', askPrice: '3401', priceChangePercent: '1.4' },
          { symbol: 'SOLUSDT', lastPrice: '190', bidPrice: '189.9', askPrice: '190.1', priceChangePercent: '4.5' },
          { symbol: 'BNBUSDT', lastPrice: '690', bidPrice: '689.5', askPrice: '690.5', priceChangePercent: '0.8' },
          { symbol: 'XRPUSDT', lastPrice: '2.25', bidPrice: '2.249', askPrice: '2.251', priceChangePercent: '3.2' },
        ]),
        { status: 200 },
      ),
    );
    const bulk = await fetchPersonalBinanceBulkTickers(
      env,
      'audit_u1',
      ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT'],
      bulkFetch,
    );
    expect(bulk.ok).toBe(true);
    if (bulk.ok) {
      expect(Object.keys(bulk.tickers)).toHaveLength(5);
      expect(bulk.tickers.XRPUSDT.price).toBe(2.25);
    }

    // 3) Account deletion HTML uses relative fetch (no JS-string origin XSS) & deletes mt5_bridge_* tables
    const delHtml = renderWebAccountDeletionHtml("https://evil.test/'alert(1)//");
    expect(delHtml).toContain("fetch('/api/auth/account/delete-by-credentials'");
    expect(delHtml).not.toContain('alert(1)');

    const executedSql: string[] = [];
    const trackingDb: D1DatabaseLike = {
      prepare(query: string) {
        const stmt = {
          bind() {
            return stmt;
          },
          async run() {
            executedSql.push(query.replace(/\s+/g, ' ').trim());
            return { success: true };
          },
          async first() {
            return null;
          },
          async all() {
            return { results: [], success: true };
          },
        };
        return stmt;
      },
      async batch() {
        return [];
      },
    };
    const delRes = await permanentlyDeleteUserAccount(
      { DB: trackingDb, JWT_SECRET: 'test-jwt' },
      'u_del_audit',
      'del@example.com',
    );
    expect(delRes.ok).toBe(true);
    expect(executedSql.some((q) => q.includes('DELETE FROM mt5_bridge_commands'))).toBe(true);
    expect(executedSql.some((q) => q.includes('DELETE FROM mt5_bridge_state'))).toBe(true);
    expect(executedSql.some((q) => q.includes('UPDATE billing_orders SET user_id = NULL'))).toBe(true);
    expect(executedSql.some((q) => q.includes('DELETE FROM oauth_pending_sessions WHERE user_id'))).toBe(false);
  });
});
