import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  amendExnessDirectPositionSlTp,
  buildExnessSignedHeaders,
  cancelExnessDirectOrder,
  clearExnessDirectCaches,
  closeExnessDirectPosition,
  connectExnessDirectApi,
  disconnectExnessDirectApi,
  fetchExnessDirectCandles,
  fetchExnessDirectQuote,
  fetchExnessDirectSnapshot,
  fetchPersonalExnessBulkTickers,
  getExnessDirectStatus,
  importExnessEd25519PrivateKey,
  mapTimeframeToExness,
  matchExnessInstrumentName,
  modifyExnessDirectOrder,
  normalizeExnessBaseUrl,
  placeExnessDirectOrder,
  updateExnessDirectPurpose,
} from '../../cloudflare/worker/src/exnessDirectApi';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  ExnessDirectChartStreamManager,
  invalidateExnessDirectChartFeedCache,
  isExness24x7CryptoCfd,
  isExnessDirectEligibleInstrument,
  resolveExnessBaseTimeframeForTarget,
  tryFetchExnessDirectCandlesForChart,
} from '../services/exness/exnessDirectChartStream';
import { Mt5BridgePanel } from '../components/layout/Mt5BridgePanel';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import {
  buildExnessDesktopInstruments,
  buildExnessMobileSymbols,
  mergeExnessInstrumentsIfChanged,
  mergeExnessInstrumentsIntoCatalog,
  stripExnessAccountSuffix,
} from '../services/exness/exnessCatalogBuilder';
import { filterDiscoveryInstruments } from '../utils/instrument-discovery';
import { HistoricalDataManager } from '../services/historical-data-manager';
import {
  mergeAndDedupeCandles,
  sanitizeCachedCandlesForSeries,
} from '../mobile/webHistoryCache';

function createExnessMockDb() {
  const userBrokers = new Map<string, Record<string, unknown>>();

  const db = {
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, ' ').trim();
      const execute = (args: unknown[]) => ({
        async run() {
          if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX') || q.startsWith('ALTER TABLE')) {
            return { success: true };
          }
          if (q.includes('INSERT INTO user_broker_connections')) {
            const [user_id, broker_id, client_label, encrypted_payload, connected_at_ms, updated_at_ms] = args;
            userBrokers.set(`${user_id}::${broker_id}`, {
              user_id,
              broker_id,
              status: 'connected',
              is_primary: 0,
              verified: 1,
              connect_mode: 'exness_direct_api',
              client_label,
              encrypted_payload,
              connected_at_ms,
              updated_at_ms,
            });
            return { success: true };
          }
          if (q.includes('UPDATE user_broker_connections SET encrypted_payload')) {
            const [encrypted_payload, updated_at_ms, user_id, broker_id] = args;
            const prev = userBrokers.get(`${user_id}::${broker_id}`);
            if (prev) {
              userBrokers.set(`${user_id}::${broker_id}`, {
                ...prev,
                encrypted_payload,
                updated_at_ms,
              });
            }
            return { success: true };
          }
          if (q.includes('DELETE FROM user_broker_connections')) {
            userBrokers.delete(`${args[0]}::${args[1]}`);
            return { success: true };
          }
          return { success: true };
        },
        async first<T>() {
          if (q.includes('FROM user_broker_connections')) {
            return (userBrokers.get(`${args[0]}::${args[1]}`) as T) ?? null;
          }
          return null;
        },
        async all<T>() {
          return { results: [] as T[] };
        },
      });
      return {
        bind: (...args: unknown[]) => execute(args),
        ...execute([]),
      };
    },
  };

  return { db: db as unknown as D1DatabaseLike, userBrokers };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (norm.length % 4)) % 4;
  const bin = atob(norm + '='.repeat(pad));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function generateTestExnessKeyPair() {
  const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  // RFC 8410 Ed25519 PKCS#8 ends with the 32-byte private seed
  const seed = pkcs8.subarray(pkcs8.length - 32);
  const exness128Hex = bytesToHex(seed) + bytesToHex(rawPub);
  const pemBody = btoa(String.fromCharCode(...pkcs8));
  const pkcs8Pem = `-----BEGIN PRIVATE KEY-----\n${pemBody}\n-----END PRIVATE KEY-----`;
  return { kp, exness128Hex, pkcs8Pem };
}

describe('Exness Direct Trader API v1 (Ed25519 Cloud + Dual-Tab UI)', () => {
  beforeEach(() => {
    clearExnessDirectCaches();
    invalidateExnessDirectChartFeedCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('imports both 128-hex and PKCS#8 PEM Ed25519 keys, produces verifiable EXN-* signatures, and blocks SSRF hosts', async () => {
    const { kp, exness128Hex, pkcs8Pem } = await generateTestExnessKeyPair();

    const keyFromHex = await importExnessEd25519PrivateKey(exness128Hex);
    const keyFromPem = await importExnessEd25519PrivateKey(pkcs8Pem);

    const pathWithQuery = '/v1/trading/access-point?account_id=152706877';
    const headersHex = await buildExnessSignedHeaders({
      apiKey: 'exnsk-test-key-1234',
      privateKey: keyFromHex,
      method: 'GET',
      pathWithQuery,
      timestampMs: 1773656070123,
    });
    const headersPem = await buildExnessSignedHeaders({
      apiKey: 'exnsk-test-key-1234',
      privateKey: keyFromPem,
      method: 'GET',
      pathWithQuery,
      timestampMs: 1773656070123,
    });

    // Deterministic Ed25519 signature over identical EXN-DATA bytes
    expect(headersHex['EXN-IDEMPOTENCY-KEY']).toBe('');
    expect(headersHex['EXN-SIGN-VERSION']).toBe('1');
    expect(headersHex['EXN-DATA']).toBe(headersPem['EXN-DATA']);
    expect(headersHex['EXN-SIGN']).toBe(headersPem['EXN-SIGN']);

    // Cryptographically verify EXN-SIGN against decoded EXN-DATA UTF-8 payload
    const decodedDataBytes = b64urlToBytes(headersHex['EXN-DATA']);
    const sigBytes = b64urlToBytes(headersHex['EXN-SIGN']);
    const verified = await crypto.subtle.verify('Ed25519', kp.publicKey, sigBytes, decodedDataBytes);
    expect(verified).toBe(true);

    const decodedJson = JSON.parse(new TextDecoder().decode(decodedDataBytes)) as Record<string, unknown>;
    expect(decodedJson.api_key).toBe('exnsk-test-key-1234');
    expect(decodedJson.idempotency_key).toBe('');
    expect(decodedJson.method).toBe('GET');
    expect(decodedJson.path).toBe(pathWithQuery);
    expect(decodedJson.body_hash).toBe('47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU');

    // Tampered public half in 128-hex key must fail validation
    const badHex = exness128Hex.slice(0, 64) + '00'.repeat(32);
    await expect(importExnessEd25519PrivateKey(badHex)).rejects.toThrow(/public half/i);

    // SSRF host allowlist enforcement
    expect(normalizeExnessBaseUrl('gw.exness-api.com')).toBe('https://gw.exness-api.com');
    expect(normalizeExnessBaseUrl('https://ap-4decef67.exness.com/')).toBe('https://ap-4decef67.exness.com');
    expect(() => normalizeExnessBaseUrl('http://gw.exness-api.com')).toThrow(/HTTPS/i);
    expect(() => normalizeExnessBaseUrl('https://127.0.0.1:8080')).toThrow(/official Exness/i);
    expect(() => normalizeExnessBaseUrl('https://169.254.169.254')).toThrow(/official Exness/i);
    expect(() => normalizeExnessBaseUrl('https://evil.example.com')).toThrow(/official Exness/i);

    // Instrument matching & timeframe mapping
    expect(matchExnessInstrumentName('EXNESS:FOREX:XAUUSD', ['EURUSDm', 'XAUUSDm', 'USOILm'])).toBe('XAUUSDm');
    expect(mapTimeframeToExness('15m')).toBe('M15');
    expect(mapTimeframeToExness('1s')).toBe('S1');
    expect(mapTimeframeToExness('1D')).toBe('D1');
  });

  it('runs end-to-end Worker connect, snapshot, candles, quote, order execution, READ_ONLY guard, and disconnect', async () => {
    const { db } = createExnessMockDb();
    const env = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
      VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    } as unknown as WorkerEnv;
    const { exness128Hex } = await generateTestExnessKeyPair();
    const userId = 'user_exn_1';

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      const headers = (init?.headers || {}) as Record<string, string>;
      expect(headers['EXN-API-KEY']).toBe('exnsk-live-9876543210');
      expect(headers['EXN-SIGN']).toBeTruthy();

      if (url === 'https://gw.exness-api.com/v1/trading/access-point?account_id=152706877' && method === 'GET') {
        return new Response(
          JSON.stringify({ access_point: 'https://ap-test01.exness.com', account_id: '152706877' }),
          { status: 200 },
        );
      }
      if (url === 'https://ap-test01.exness.com/v1/configuration/accounts/152706877/account' && method === 'GET') {
        return new Response(
          JSON.stringify({
            account_id: '152706877',
            stream_id: 'Standard',
            account_type: 'Standard',
            account_name: 'My Exness Cloud',
            is_demo: true,
            settings: {
              currency: 'USD',
              leverage: '200',
              trade_mode: 'enabled',
              account_status: 'active',
              execution_mode: 'market',
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('https://ap-test01.exness.com/v1/configuration/accounts/152706877/instruments')) {
        return new Response(JSON.stringify({ instruments: ['EURUSDm', 'XAUUSDm', 'USOILm'] }), { status: 200 });
      }
      if (url === 'https://ap-test01.exness.com/v1/trading/accounts/152706877/snapshot') {
        return new Response(
          JSON.stringify({
            orders: [
              {
                order_id: '9001',
                position_id: '2001',
                order_type: 'sltp',
                state: 'placed',
                stop_loss_price: '2640.00',
                take_profit_price: '2680.00',
                create_time: '2026-12-31T08:00:00Z',
              },
              {
                order_id: '9002',
                order_type: 'limit',
                state: 'placed',
                direction: 'buy',
                instrument: 'XAUUSDm',
                price: '2635.00',
                volume: '0.02',
                create_time: '2026-12-31T08:05:00Z',
              },
            ],
            positions: [
              {
                position_id: '2001',
                direction: 'buy',
                instrument: 'XAUUSDm',
                initial_volume: '0.05',
                volume: '0.05',
                open_price: '2655.20',
                state: 'open',
                margin_rate: '1.0',
                commission: '0',
                swap: '-0.12',
                create_time: '2026-12-31T08:00:00Z',
              },
            ],
            account_state: { balance: '10000.00', equity: '10125.50', used_margin: '132.76' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/v1/market-data/accounts/152706877/candles') && url.includes('price_type=both')) {
        return new Response(
          JSON.stringify({
            candles: [
              {
                time: '2026-12-31T09:00:00Z',
                bid: { open: 2660.1, high: 2660.5, low: 2660.0, close: 2660.4 },
                ask: { open: 2660.3, high: 2660.7, low: 2660.2, close: 2660.6 },
                volume: 14,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/v1/market-data/accounts/152706877/candles')) {
        return new Response(
          JSON.stringify({
            candles: [
              { time: '2026-12-31T08:45:00Z', open: 2655, high: 2660, low: 2654, close: 2659, volume: 120 },
              { time: '2026-12-31T09:00:00Z', open: 2659, high: 2662, low: 2658, close: 2661, volume: 85 },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://ap-test01.exness.com/v1/trading/accounts/152706877/positions' && method === 'POST') {
        expect(headers['EXN-IDEMPOTENCY-KEY']).toBeTruthy();
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        expect(body.instrument).toBe('XAUUSDm');
        expect(body.side).toBe('buy');
        expect(body.volume).toBe('0.05');
        return new Response(JSON.stringify({ operation_id: '777', status: 'accepted' }), { status: 202 });
      }
      if (url === 'https://ap-test01.exness.com/v1/trading/accounts/152706877/operations/777') {
        return new Response(
          JSON.stringify({ operation_id: '777', status: 'confirmed', created_at: '2026-12-31T09:00:00Z', updated_at: '2026-12-31T09:00:01Z' }),
          { status: 200 },
        );
      }
      if (url === 'https://ap-test01.exness.com/v1/trading/accounts/152706877/orders/9001' && method === 'DELETE') {
        return new Response(JSON.stringify({ operation_id: '778', status: 'accepted' }), { status: 202 });
      }
      if (url === 'https://ap-test01.exness.com/v1/trading/accounts/152706877/orders/9002' && method === 'DELETE') {
        return new Response(JSON.stringify({ operation_id: '779', status: 'accepted' }), { status: 202 });
      }
      if (url === 'https://ap-test01.exness.com/v1/trading/accounts/152706877/positions/2001' && method === 'DELETE') {
        return new Response(JSON.stringify({ operation_id: '780', status: 'accepted' }), { status: 202 });
      }
      if (url === 'https://ap-test01.exness.com/v1/trading/accounts/152706877/operations/780') {
        return new Response(
          JSON.stringify({ operation_id: '780', status: 'confirmed', created_at: '2026-12-31T09:00:00Z', updated_at: '2026-12-31T09:00:01Z' }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ code: 3000, error_message: `UNMOCKED ${method} ${url}` }), { status: 400 });
    });

    // 1. Connect
    const conn = await connectExnessDirectApi(
      env,
      userId,
      {
        accountId: '152706877',
        apiKey: 'exnsk-live-9876543210',
        privateKey: exness128Hex,
        discoveryBaseUrl: 'gw.exness-api.com',
        connectionPurpose: 'both',
      },
      mockFetch as unknown as typeof fetch,
    );
    expect(conn.status).toBe(200);
    expect(conn.body.ok).toBe(true);
    expect(conn.body.status?.connected).toBe(true);
    expect(conn.body.status?.accountId).toBe('152706877');
    expect(conn.body.status?.accessPointHost).toBe('ap-test01.exness.com');
    expect(conn.body.instrumentsCount).toBe(3);

    // Status never echoes privateKey
    const st = await getExnessDirectStatus(env, userId);
    expect(st.connected).toBe(true);
    expect(JSON.stringify(st)).not.toContain(exness128Hex);

    // 2. Snapshot links SLTP order #9001 onto Position #2001 and keeps pending limit #9002 separate
    const snap = await fetchExnessDirectSnapshot(env, userId, mockFetch as unknown as typeof fetch);
    expect(snap.status).toBe(200);
    expect(snap.body.account?.balance).toBe(10000);
    expect(snap.body.account?.equity).toBe(10125.5);
    expect(snap.body.positions).toHaveLength(1);
    expect(snap.body.positions[0].stopLoss).toBe(2640);
    expect(snap.body.positions[0].takeProfit).toBe(2680);
    expect(snap.body.positions[0].sltpOrderId).toBe('9001');
    expect(snap.body.orders).toHaveLength(1);
    expect(snap.body.orders[0].orderId).toBe('9002');

    // 3. Historical candles & live quote (auto-matches XAUUSD -> XAUUSDm)
    const candlesRes = await fetchExnessDirectCandles(
      env,
      userId,
      { symbol: 'XAUUSD', timeframe: '15m', limit: 200 },
      mockFetch as unknown as typeof fetch,
    );
    expect(candlesRes.status).toBe(200);
    expect(candlesRes.body.brokerSymbol).toBe('XAUUSDm');
    expect(candlesRes.body.candles).toHaveLength(2);

    const quoteRes = await fetchExnessDirectQuote(env, userId, 'XAUUSD', mockFetch as unknown as typeof fetch);
    expect(quoteRes.status).toBe(200);
    expect(quoteRes.body.quote?.bid).toBe(2660.4);
    expect(quoteRes.body.quote?.ask).toBe(2660.6);

    // 4. Live execution + SL/TP clear + cancel order + close position
    const orderRes = await placeExnessDirectOrder(
      env,
      userId,
      { symbol: 'XAUUSD', side: 'BUY', orderType: 'MARKET', lots: 0.05 },
      mockFetch as unknown as typeof fetch,
    );
    expect(orderRes.status).toBe(200);
    expect(orderRes.body.operationStatus).toBe('confirmed');

    const clearSltp = await amendExnessDirectPositionSlTp(
      env,
      userId,
      { positionId: '2001', sltpOrderId: '9001', stopLoss: null, takeProfit: null },
      mockFetch as unknown as typeof fetch,
    );
    expect(clearSltp.status).toBe(200);

    const cancelOrd = await cancelExnessDirectOrder(env, userId, '9002', mockFetch as unknown as typeof fetch);
    expect(cancelOrd.status).toBe(200);

    const closePos = await closeExnessDirectPosition(
      env,
      userId,
      { positionId: '2001' },
      mockFetch as unknown as typeof fetch,
    );
    expect(closePos.status).toBe(200);

    // 5. Data-Only server-side READ_ONLY_DATA_MODE enforcement
    await updateExnessDirectPurpose(env, userId, 'data');
    const blocked = await placeExnessDirectOrder(
      env,
      userId,
      { symbol: 'XAUUSD', side: 'BUY', orderType: 'MARKET', lots: 0.01 },
      mockFetch as unknown as typeof fetch,
    );
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('READ_ONLY_DATA_MODE');

    // 6. Disconnect wipes vault cleanly
    const disc = await disconnectExnessDirectApi(env, userId);
    expect(disc.status).toBe(200);
    const afterDisc = await getExnessDirectStatus(env, userId);
    expect(afterDisc.connected).toBe(false);
  });

  it('validates Exness Direct chart stream eligibility, bar formation, and dual-tab UI in Mt5BridgePanel', async () => {
    expect(isExnessDirectEligibleInstrument('EXNESS:FOREX:XAUUSD', 'XAUUSD')).toBe(true);
    expect(isExnessDirectEligibleInstrument('NSE:NIFTY', 'NIFTY')).toBe(false);
    expect(isExnessDirectEligibleInstrument('BINANCE:BTCUSDT', 'BTCUSDT')).toBe(false);

    const baseSync = sharedCloudSyncClient.getState();
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...baseSync,
      serverUrl: 'https://api.tradingiceberg.com',
      token: 'jwt_test_token',
    });

    const mgr = new ExnessDirectChartStreamManager();
    const mockStreamFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/api/exness/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: { connected: true, accountId: '152706877', connectionPurpose: 'both' },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          quote: { symbol: 'XAUUSD', brokerSymbol: 'XAUUSDm', bid: 2665.2, ask: 2665.4, mid: 2665.3, spread: 0.2, volume: 10, timeMs: Date.now() },
        }),
        { status: 200 },
      );
    });

    const started = await mgr.startStream({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '15m',
      ownerId: 'primary-chart',
      fetchFn: mockStreamFetch as unknown as typeof fetch,
    });
    expect(started).toBe(true);
    expect(mgr.isStreaming('EXNESS:FOREX:XAUUSD', '15m')).toBe(true);
    mgr.stopAll();

    // Render Mt5BridgePanel and test switching between MT5 EA Bridge tab and Exness Direct API tab
    render(
      <Mt5BridgePanel
        theme={{
          bg: '#060917',
          surface: '#090D1F',
          border: '#1B2342',
          text: '#E5ECFF',
          subText: '#7C89AC',
          inputBg: '#070B1C',
          inputBorder: '#28335C',
          accent: '#3B82F6',
          green: '#36D6B8',
          red: '#F87185',
        }}
        connectionPurpose="both"
        allowLiveExecution={true}
      />,
    );

    // Both tabs visible; MT5 EA Bridge active by default
    expect(screen.getByTestId('exness-mode-tab-bridge')).toBeInTheDocument();
    expect(screen.getByTestId('exness-mode-tab-api')).toBeInTheDocument();
    expect(screen.getByTestId('mt5-download-ea-btn')).toBeInTheDocument();

    // Switch to Exness Direct API (24/7 Cloud) tab
    fireEvent.click(screen.getByTestId('exness-mode-tab-api'));
    await waitFor(() => {
      expect(screen.getByTestId('exness-direct-api-panel')).toBeInTheDocument();
    });
    expect(screen.getByTestId('exness-api-account-id-input')).toBeInTheDocument();
    expect(screen.getByTestId('exness-api-gateway-input')).toBeInTheDocument();
    expect(screen.getByTestId('exness-api-key-input')).toBeInTheDocument();
    expect(screen.getByTestId('exness-api-private-key-input')).toBeInTheDocument();
    expect(screen.getByTestId('exness-api-connect-btn')).toBeInTheDocument();

    // Switch back to MT5 EA Bridge tab
    fireEvent.click(screen.getByTestId('exness-mode-tab-bridge'));
    expect(screen.getByTestId('mt5-download-ea-btn')).toBeInTheDocument();
  });

  it('audit regressions: instant exec_mode auto-price, point_digits rounding, AP auto-rediscovery, quote dedup, 24/7 BTCUSD & zero nested <form> / keystroke spam', async () => {
    // 1. Exness 24/7 Crypto CFD eligibility
    expect(isExnessDirectEligibleInstrument('EXNESS:FOREX:BTCUSD', 'BTCUSD')).toBe(true);
    expect(isExness24x7CryptoCfd('BTCUSD')).toBe(true);
    expect(isExness24x7CryptoCfd('XAUUSD')).toBe(false);

    const { db } = createExnessMockDb();
    const env = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
      VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    } as unknown as WorkerEnv;
    const { exness128Hex } = await generateTestExnessKeyPair();
    const userId = 'user_exn_audit';

    let activeAp = 'https://ap-old01.exness.com';
    let migrated = false;
    let quoteFetchCount = 0;

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();

      if (url === 'https://gw.exness-api.com/v1/trading/access-point?account_id=152706877') {
        return new Response(
          JSON.stringify({ access_point: migrated ? 'https://ap-new02.exness.com' : activeAp, account_id: '152706877' }),
          { status: 200 },
        );
      }
      // Simulate stale AP migration returning 404 ACCOUNT_NOT_FOUND
      if (migrated && url.startsWith('https://ap-old01.exness.com')) {
        return new Response(JSON.stringify({ code: 2000, error_message: 'ACCOUNT_NOT_FOUND' }), { status: 404 });
      }
      if (url.endsWith('/v1/configuration/accounts/152706877/account')) {
        return new Response(
          JSON.stringify({
            account_id: '152706877',
            stream_id: 'Pro',
            account_type: 'Pro',
            account_name: 'Pro Instant',
            is_demo: true,
            settings: {
              currency: 'USD',
              leverage: '200',
              trade_mode: 'enabled',
              account_status: 'active',
              execution_mode: 'instant',
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/instruments?tradable_only=true')) {
        return new Response(JSON.stringify({ instruments: ['XAUUSDm', 'BTCUSDm'] }), { status: 200 });
      }
      if (url.endsWith('/instruments/XAUUSDm/conditions')) {
        return new Response(
          JSON.stringify({
            instrument: 'XAUUSDm',
            point_digits: 2,
            exec_mode: 'instant',
            volume_min: '0.01',
            volume_max: '100',
            volume_step: '0.01',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/candles') && url.includes('price_type=both')) {
        quoteFetchCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            candles: [
              {
                time: '2026-12-31T09:10:00Z',
                bid: { close: 2660.15 },
                ask: { close: 2660.35 },
                volume: 8,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/trading/accounts/152706877/positions') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        // Instant execution MUST auto-populate ask price (2660.35), deviation (10), and 2-digit SL/TP
        expect(body.price).toBe('2660.35');
        expect(body.deviation).toBe('10');
        expect(body.stop_loss_price).toBe('2640.12');
        expect(body.take_profit_price).toBe('2690.56');
        return new Response(JSON.stringify({ operation_id: '881', status: 'accepted' }), { status: 202 });
      }
      if (url.endsWith('/v1/trading/accounts/152706877/orders/9002') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        expect(body.price).toBe('2630.5');
        return new Response(JSON.stringify({ operation_id: '882', status: 'accepted' }), { status: 202 });
      }
      if (url.includes('/operations/881') || url.includes('/operations/882')) {
        return new Response(
          JSON.stringify({ operation_id: '881', status: 'confirmed', created_at: '2026-12-31T09:10:00Z', updated_at: '2026-12-31T09:10:01Z' }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/trading/accounts/152706877/snapshot')) {
        return new Response(
          JSON.stringify({
            orders: [],
            positions: [],
            account_state: { balance: '5000.00', equity: '5000.00', used_margin: '0.00' },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ code: 3000, error_message: `UNMOCKED ${method} ${url}` }), { status: 400 });
    });

    const conn = await connectExnessDirectApi(
      env,
      userId,
      {
        accountId: '152706877',
        apiKey: 'exnsk-audit-999999',
        privateKey: exness128Hex,
        discoveryBaseUrl: 'gw.exness-api.com',
        connectionPurpose: 'both',
      },
      mockFetch as unknown as typeof fetch,
    );
    expect(conn.status).toBe(200);

    // 2. Quote micro-cache serves repeat reads within TTL via pure data (zero cross-request Promise sharing on CF Workers)
    const q1 = await fetchExnessDirectQuote(env, userId, 'XAUUSD', mockFetch as unknown as typeof fetch);
    const q2 = await fetchExnessDirectQuote(env, userId, 'XAUUSD', mockFetch as unknown as typeof fetch);
    expect(q1.status).toBe(200);
    expect(q2.status).toBe(200);
    expect(quoteFetchCount).toBe(1);

    // 3. Instant execution auto-injects price + deviation + rounds SL/TP to point_digits=2
    const instantOrder = await placeExnessDirectOrder(
      env,
      userId,
      {
        symbol: 'XAUUSD',
        side: 'BUY',
        orderType: 'MARKET',
        lots: 0.02,
        stopLoss: 2640.12345,
        takeProfit: 2690.5588,
      },
      mockFetch as unknown as typeof fetch,
    );
    expect(instantOrder.status).toBe(200);
    expect(instantOrder.body.operationStatus).toBe('confirmed');

    // 4. Modify pending order (PATCH)
    const modRes = await modifyExnessDirectOrder(
      env,
      userId,
      { orderId: '9002', symbol: 'XAUUSDm', price: 2630.501 },
      mockFetch as unknown as typeof fetch,
    );
    expect(modRes.status).toBe(200);

    // 5. Automatic Access Point re-discovery when ap-old01 migrates to ap-new02
    migrated = true;
    const snapAfterMigration = await fetchExnessDirectSnapshot(env, userId, mockFetch as unknown as typeof fetch);
    expect(snapAfterMigration.status).toBe(200);
    expect(snapAfterMigration.body.account?.balance).toBe(5000);
    const updatedSt = await getExnessDirectStatus(env, userId);
    expect(updatedSt.accessPointHost).toBe('ap-new02.exness.com');

    // 6. UI Audit: zero nested <form> tags AND typing does NOT spam /api/exness/status
    const statusFetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, status: { connected: false } }), { status: 200 }),
    );
    const prevFetch = globalThis.fetch;
    globalThis.fetch = statusFetchSpy as unknown as typeof fetch;
    try {
      const baseSync = sharedCloudSyncClient.getState();
      vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
        ...baseSync,
        serverUrl: 'https://api.tradingiceberg.com',
        token: 'jwt_test_token',
      });

      const { container } = render(
        <Mt5BridgePanel
          theme={{
            bg: '#060917',
            surface: '#090D1F',
            border: '#1B2342',
            text: '#E5ECFF',
            subText: '#7C89AC',
            inputBg: '#070B1C',
            inputBorder: '#28335C',
            accent: '#3B82F6',
            green: '#36D6B8',
            red: '#F87185',
          }}
          connectionPurpose="both"
          allowLiveExecution={true}
          initialModeTab="api"
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId('exness-direct-api-panel')).toBeInTheDocument();
      });

      // Zero nested <form> tags inside Mt5BridgePanel / ExnessDirectApiPanel (Desktop form-nesting safety!)
      expect(container.querySelectorAll('form').length).toBe(0);

      const callsAfterMount = statusFetchSpy.mock.calls.length;
      const acctInput = screen.getByTestId('exness-api-account-id-input');
      const gwInput = screen.getByTestId('exness-api-gateway-input');
      fireEvent.change(acctInput, { target: { value: '152' } });
      fireEvent.change(acctInput, { target: { value: '152706' } });
      fireEvent.change(acctInput, { target: { value: '152706877' } });
      fireEvent.change(gwInput, { target: { value: 'gw.exness-api.com' } });
      expect(statusFetchSpy.mock.calls.length).toBe(callsAfterMount);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('uses Cloudflare-compatible redirect: "manual" and explicitly rejects HTTP 3xx redirects without following', async () => {
    const { db } = createExnessMockDb();
    const env = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
      VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    } as unknown as WorkerEnv;
    const { exness128Hex } = await generateTestExnessKeyPair();

    const redirectFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return new Response('', { status: 302, headers: { Location: 'https://evil.example.com/steal' } });
    });

    const res = await connectExnessDirectApi(
      env,
      'user_exn_redir',
      {
        accountId: '20000183519',
        apiKey: 'exnsk-test-redirect-guard',
        privateKey: exness128Hex,
        discoveryBaseUrl: 'api.exness.com',
        connectionPurpose: 'data',
      },
      redirectFetch as unknown as typeof fetch,
    );

    expect(res.status).toBe(502);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/redirect/i);
    expect(redirectFetch).toHaveBeenCalledTimes(1);
  });

  it('matches official Exness RFC 8032 test vector byte-for-byte for both 128-hex and PKCS#8 PEM keys', async () => {
    const rfcHex = [
      '9d61b19deffd5a60ba844af492ec2cc4',
      '4449c5697b326919703bac031cae7f60',
      'd75a980182b10ab7d54bfed3c964073a',
      '0ee172f3daa62325af021a68f707511a',
    ].join('');
    const rfcPem = [
      '-----BEGIN PRIVATE KEY-----',
      'MC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g',
      '-----END PRIVATE KEY-----',
    ].join('\n');

    const kHex = await importExnessEd25519PrivateKey(rfcHex, { verifyPublicHalf: true });
    const kPem = await importExnessEd25519PrivateKey(rfcPem, { verifyPublicHalf: true });

    const expectedData =
      'eyJhcGlfa2V5IjoiZXhuc2stc3ludGhldGljLWV4YW1wbGUiLCJpZGVtcG90ZW5jeV9rZXkiOiIiLCJ0aW1lc3RhbXAiOjE3NzM2NTYwNzAxMjMsInNpZ25fdmVyc2lvbiI6MSwibWV0aG9kIjoiR0VUIiwicGF0aCI6Ii92MS90cmFkaW5nL2FjY2Vzcy1wb2ludD9hY2NvdW50X2lkPTEyMzQ1NiIsImJvZHlfaGFzaCI6IjQ3REVRcGo4SEJTYS1fVEltVy01SkNldVFlUmttNU5NcEpXWkczaFN1RlUifQ';
    const expectedSign =
      'l-H_Acia8YoTjKFMg-3fon3NOEX8TalNVA7c01DQ9dHb7pVBJC4y06qC-DbpETzh1KToiOprqEV6uzN3t69ICQ';

    for (const key of [kHex, kPem]) {
      const hdrs = await buildExnessSignedHeaders({
        apiKey: 'exnsk-synthetic-example',
        privateKey: key,
        method: 'GET',
        pathWithQuery: '/v1/trading/access-point?account_id=123456',
        timestampMs: 1773656070123,
      });
      expect(hdrs['EXN-DATA']).toBe(expectedData);
      expect(hdrs['EXN-SIGN']).toBe(expectedSign);
    }
  });

  it('chains multi-page historical candles using account limits and stabilizes stream status without single-error flapping', async () => {
    const { db } = createExnessMockDb();
    const env = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
      VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    } as unknown as WorkerEnv;
    const { exness128Hex } = await generateTestExnessKeyPair();
    const userId = 'user_exn_chain';

    // Generate 450 synthetic 15m bars (newest at 2027-01-01T09:00:00Z)
    const newestMs = Date.parse('2027-01-01T09:00:00Z');
    const stepMs = 15 * 60_000;
    const allBars = Array.from({ length: 450 }, (_, idx) => {
      const tMs = newestMs - (449 - idx) * stepMs;
      return {
        time: new Date(tMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        open: 49000 + idx,
        high: 49050 + idx,
        low: 48950 + idx,
        close: 49020 + idx,
        volume: 100 + idx,
      };
    });

    let candlePageCalls = 0;
    const chainFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v1/trading/access-point')) {
        return new Response(JSON.stringify({ access_point: 'https://ap-chain.exness.com' }), { status: 200 });
      }
      if (url.includes('/configuration/accounts/152706877/account')) {
        return new Response(
          JSON.stringify({
            account_id: '152706877',
            account_type: 'Standard',
            is_demo: false,
            settings: { currency: 'USD', leverage: '200', trade_mode: 'enabled', account_status: 'active', execution_mode: 'market' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/configuration/accounts/152706877/instruments')) {
        return new Response(JSON.stringify({ instruments: ['BTCUSDm'] }), { status: 200 });
      }
      if (url.includes('/configuration/accounts/152706877/limits')) {
        return new Response(
          JSON.stringify({
            limits: {
              rest: {
                methods: [
                  { api_operation_id: 'getCandleHistory', path: '/v1/market-data/accounts/{account_id}/candles', limits: { max_candles_per_request: 200 } },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/market-data/accounts/152706877/candles')) {
        candlePageCalls += 1;
        const parsed = new URL(url);
        const fromMs = Date.parse(parsed.searchParams.get('from') || '');
        const count = Math.abs(Number(parsed.searchParams.get('count') || '200'));
        expect(count).toBeLessThanOrEqual(200);
        const eligible = allBars.filter((b) => Date.parse(b.time) <= fromMs);
        const slice = eligible.slice(-count);
        return new Response(JSON.stringify({ candles: slice }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const conn = await connectExnessDirectApi(
      env,
      userId,
      {
        accountId: '152706877',
        apiKey: 'exnsk-chain-test-key',
        privateKey: exness128Hex,
        discoveryBaseUrl: 'api.exness.com',
        connectionPurpose: 'data',
      },
      chainFetch as unknown as typeof fetch,
    );
    expect(conn.status).toBe(200);

    // Ask for 420 bars when Exness account limit is 200/req -> Worker chains 3 pages and returns 420 bars in 1 response!
    const deepRes = await fetchExnessDirectCandles(
      env,
      userId,
      { symbol: 'BTCUSD', timeframe: '15m', limit: 420, endTimeMs: newestMs },
      chainFetch as unknown as typeof fetch,
    );
    expect(deepRes.status).toBe(200);
    expect(deepRes.body.ok).toBe(true);
    expect(deepRes.body.candles).toHaveLength(420);
    expect(candlePageCalls).toBe(3);
    expect(deepRes.body.candles[0].openTimeMs).toBeLessThan(deepRes.body.candles[419].openTimeMs);

    // Concurrent startStream calls never return false and never emit RECONNECTING on a single transient 429
    const baseSync = sharedCloudSyncClient.getState();
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...baseSync,
      serverUrl: 'https://api.tradingiceberg.com',
      token: 'jwt_test_token',
    });
    const mgr = new ExnessDirectChartStreamManager();
    const emittedStates: string[] = [];
    mgr.onStreamEvent((ev) => {
      if (ev.type === 'stream_status_changed' && typeof ev.payload.state === 'string') {
        emittedStates.push(ev.payload.state);
      }
    });
    const flakyFetch = vi.fn(async (input: string | URL | Request) => {
      const u = String(input);
      if (u.includes('/api/exness/status')) {
        return new Response(
          JSON.stringify({ ok: true, status: { connected: true, accountId: '152706877', connectionPurpose: 'data' } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false, error: 'rate limit' }), { status: 429 });
    });
    const [r1, r2] = await Promise.all([
      mgr.startStream({ instrumentId: 'EXNESS:FOREX:BTCUSD', symbol: 'BTCUSD', timeframe: '15m', ownerId: 'p1', fetchFn: flakyFetch as unknown as typeof fetch }),
      mgr.startStream({ instrumentId: 'EXNESS:FOREX:BTCUSD', symbol: 'BTCUSD', timeframe: '15m', ownerId: 'p2', fetchFn: flakyFetch as unknown as typeof fetch }),
    ]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(emittedStates).toContain('CONNECTED');
    expect(emittedStates).not.toContain('RECONNECTING');
    mgr.stopAll();
  });

  it('loads 3+ years of daily history across silent server page caps and falls back to from+to across weekend gaps', async () => {
    const { db } = createExnessMockDb();
    const env = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
      VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    } as unknown as WorkerEnv;
    const { exness128Hex } = await generateTestExnessKeyPair();
    const userId = 'user_exn_deep_3y';

    // 1. Simulate 1,250 daily bars (~3.4 years) where Exness silently returns at most 200 candles per page
    //    even though /limits reports 500 — Worker must keep chaining without breaking early!
    const dayMs = 86_400_000;
    const newestDayMs = Math.floor(Date.now() / dayMs) * dayMs;
    const dailyCandles = Array.from({ length: 1_250 }, (_, i) => {
      const openTimeMs = newestDayMs - (1_249 - i) * dayMs;
      return {
        time: new Date(openTimeMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        open: 40_000 + i,
        high: 40_100 + i,
        low: 39_900 + i,
        close: 40_050 + i,
        volume: 250,
      };
    });

    let rangeFallbackCalls = 0;
    const deepFetch = vi.fn(async (input: string | URL | Request) => {
      const u = new URL(typeof input === 'string' ? input : input.toString());
      if (u.pathname === '/v1/trading/access-point') {
        return new Response(JSON.stringify({ access_point: 'https://ap-deep3y.exness.com', account_id: '152706878' }), { status: 200 });
      }
      if (u.pathname.endsWith('/account')) {
        return new Response(JSON.stringify({ account_id: '152706878', is_demo: true, settings: { currency: 'USD', leverage: '200' } }), { status: 200 });
      }
      if (u.pathname.endsWith('/instruments')) {
        return new Response(JSON.stringify({ instruments: ['BTCUSD', 'XAUUSD'] }), { status: 200 });
      }
      if (u.pathname.endsWith('/limits')) {
        return new Response(
          JSON.stringify({
            limits: {
              rest: {
                methods: [{ api_operation_id: 'getCandleHistory', path: '/v1/market-data/accounts/{account_id}/candles', limits: { max_candles_per_request: 500 } }],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (u.pathname.endsWith('/candles')) {
        const tf = u.searchParams.get('timeframe');
        const fromIso = u.searchParams.get('from') || '';
        const toIso = u.searchParams.get('to');
        const countRaw = u.searchParams.get('count');

        if (tf === 'D1') {
          const fromMs = Date.parse(fromIso);
          const eligible = dailyCandles.filter((c) => Date.parse(c.time) <= fromMs);
          // Silently cap at 200 per response even if count=-500
          const slice = eligible.slice(-200);
          return new Response(JSON.stringify({ candles: slice }), { status: 200 });
        }

        // For M15 test: simulate negative-count returning empty at endTimeMs, requiring `from + to` fallback across a 48h weekend gap!
        if (tf === 'M15') {
          if (countRaw) {
            return new Response(JSON.stringify({ candles: [] }), { status: 200 });
          }
          if (toIso) {
            rangeFallbackCalls += 1;
            const toMs = Date.parse(toIso);
            const fromMs = Date.parse(fromIso);
            // Data exists before a 48h weekend gap
            const gapEnd = newestDayMs - 6 * 3_600_000;
            const gapStart = gapEnd - 50 * 3_600_000;
            if (toMs > gapStart && fromMs >= gapStart) {
              return new Response(JSON.stringify({ candles: [] }), { status: 200 });
            }
            const recovered = Array.from({ length: 40 }, (_, i) => {
              const t = Math.min(toMs - 900_000, gapStart) - (39 - i) * 900_000;
              return {
                time: new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z'),
                open: 2_650 + i * 0.5,
                high: 2_652 + i * 0.5,
                low: 2_648 + i * 0.5,
                close: 2_651 + i * 0.5,
                volume: 40,
              };
            }).filter((c) => Date.parse(c.time) >= fromMs && Date.parse(c.time) < toMs);
            return new Response(JSON.stringify({ candles: recovered }), { status: 200 });
          }
        }
      }
      return new Response('{}', { status: 404 });
    });

    const conn = await connectExnessDirectApi(
      env,
      userId,
      {
        accountId: '152706878',
        apiKey: 'exnsk-deep3y-key',
        privateKey: exness128Hex,
        discoveryBaseUrl: 'api.exness.com',
        connectionPurpose: 'data',
      },
      deepFetch as unknown as typeof fetch,
    );
    expect(conn.status).toBe(200);

    // 1,150 daily bars (> 3 full years) loaded in ONE call even under silent 200-bar server cap!
    const threeYearDaily = await fetchExnessDirectCandles(
      env,
      userId,
      { symbol: 'BTCUSD', timeframe: '1D', limit: 1_150, endTimeMs: newestDayMs },
      deepFetch as unknown as typeof fetch,
    );
    expect(threeYearDaily.status).toBe(200);
    expect(threeYearDaily.body.ok).toBe(true);
    expect(threeYearDaily.body.candles).toHaveLength(1_150);
    expect(threeYearDaily.body.hasMoreBefore).toBe(true);
    const spanDays = (threeYearDaily.body.candles[1_149].openTimeMs - threeYearDaily.body.candles[0].openTimeMs) / dayMs;
    expect(spanDays).toBeGreaterThanOrEqual(1_140);

    // Fallback from negative count -> `from + to` across a 50-hour weekend gap recovers older candles cleanly!
    const recoveredM15 = await fetchExnessDirectCandles(
      env,
      userId,
      { symbol: 'XAUUSD', timeframe: '15m', limit: 100, endTimeMs: newestDayMs - 7 * 3_600_000 },
      deepFetch as unknown as typeof fetch,
    );
    expect(recoveredM15.status).toBe(200);
    expect(recoveredM15.body.ok).toBe(true);
    expect(rangeFallbackCalls).toBeGreaterThanOrEqual(1);
    expect(recoveredM15.body.candles.length).toBeGreaterThan(0);

    // Worker short-TTL candle cache deduplicates identical calls with zero extra Exness API quota!
    const callsBeforeCacheHit = deepFetch.mock.calls.length;
    const cachedRepeat = await fetchExnessDirectCandles(
      env,
      userId,
      { symbol: 'BTCUSD', timeframe: '1D', limit: 1_150, endTimeMs: newestDayMs },
      deepFetch as unknown as typeof fetch,
    );
    expect(cachedRepeat.status).toBe(200);
    expect(cachedRepeat.body.candles).toHaveLength(1_150);
    expect(deepFetch.mock.calls.length).toBe(callsBeforeCacheHit);

    // Fast first-page mode returns immediately after 1 single Exness candle hop while keeping hasMoreBefore: true
    clearExnessDirectCaches(userId);
    let fastHops = 0;
    const fastCountingFetch = vi.fn(async (input: string | URL | Request) => {
      const u = new URL(typeof input === 'string' ? input : input.toString());
      if (u.pathname.endsWith('/candles')) fastHops += 1;
      return deepFetch(input);
    });
    const fastRes = await fetchExnessDirectCandles(
      env,
      userId,
      { symbol: 'BTCUSD', timeframe: '1D', limit: 300, endTimeMs: newestDayMs, fast: true },
      fastCountingFetch as unknown as typeof fetch,
    );
    expect(fastRes.status).toBe(200);
    expect(fastRes.body.ok).toBe(true);
    expect(fastRes.body.candles).toHaveLength(200);
    expect(fastRes.body.hasMoreBefore).toBe(true);
    expect(fastHops).toBe(1);
  });

  it('hydrates ALL live Exness Direct API instruments (Forex, Metals, Energies, Indices, Crypto CFDs) into Search without duplicates', () => {
    expect(stripExnessAccountSuffix('XAUUSDm')).toBe('XAUUSD');
    expect(stripExnessAccountSuffix('USTECc')).toBe('USTEC');
    expect(stripExnessAccountSuffix('BTCUSDz')).toBe('BTCUSD');
    expect(stripExnessAccountSuffix('EURUSD.m')).toBe('EURUSD');
    expect(stripExnessAccountSuffix('US30_m')).toBe('US30');
    expect(stripExnessAccountSuffix('DE30')).toBe('DE30');

    const liveRawSymbols = [
      'EURUSDm',
      'XAUUSDm',
      'XPTUSDm',
      'USOILm',
      'UKOILm',
      'XNGUSDm',
      'USTECm',
      'US30m',
      'US500m',
      'DE30m',
      'UK100m',
      'JP225m',
      'BTCUSDm',
      'SOLUSDm',
      'XRPUSDm',
      'DOGEUSDm',
      'BTCJPYm',
      'USDZARm',
      'USDINRm',
      // Duplicate suffix variant for same canonical symbol must dedupe cleanly
      'EURUSDc',
    ];

    const builtDesktop = buildExnessDesktopInstruments(liveRawSymbols);
    const builtMobile = buildExnessMobileSymbols(liveRawSymbols);
    expect(builtDesktop).toHaveLength(19);
    expect(builtMobile).toHaveLength(19);

    const ustec = builtDesktop.find((i) => i.symbol === 'USTEC');
    expect(ustec?.id).toBe('EXNESS:FOREX:USTEC');
    expect(ustec?.providerSymbol).toBe('USTECm');
    expect(ustec?.displayName).toContain('Nasdaq');
    expect(isExnessDirectEligibleInstrument(ustec?.id, ustec?.symbol)).toBe(true);

    const sol = builtDesktop.find((i) => i.symbol === 'SOLUSD');
    expect(sol?.providerSymbol).toBe('SOLUSDm');
    expect(isExnessDirectEligibleInstrument(sol?.id, sol?.symbol)).toBe(true);
    expect(isExness24x7CryptoCfd('SOLUSD')).toBe(true);
    expect(isExness24x7CryptoCfd('DOGEUSD')).toBe(true);
    expect(isExness24x7CryptoCfd('BTCJPY')).toBe(true);

    // Merge into seed catalog updates existing providerSymbol and adds all new live scripts
    const seed = [
      {
        id: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        displayName: 'Euro / US Dollar',
        assetCategory: 'FOREX' as const,
        baseCurrency: 'EUR',
        quoteCurrency: 'USD',
        dataProvider: 'EXNESS_API',
        productType: 'FOREX' as const,
        providerSymbol: 'EURUSD',
        pipSize: 0.0001,
        pricePrecision: 5,
        isActive: true,
        feedStatus: 'DISCONNECTED' as const,
      },
    ];
    const merged = mergeExnessInstrumentsIntoCatalog(seed, builtDesktop);
    expect(merged).toHaveLength(19);
    expect(merged.find((i) => i.symbol === 'EURUSD')?.providerSymbol).toBe('EURUSDm');
    expect(merged.find((i) => i.symbol === 'EURUSD')?.feedStatus).toBe('CONNECTED');
    // Second merge with identical live list returns null (zero wasted React re-renders)
    expect(mergeExnessInstrumentsIfChanged(merged, builtDesktop)).toBeNull();

    // Verify Search Box discovery returns ALL 19 live scripts + matches natural keywords
    const allExness = filterDiscoveryInstruments(merged, {
      query: '',
      exchange: 'EXNESS_API',
      category: 'ALL',
      limit: 1000,
    });
    expect(allExness.totalMatches).toBe(19);
    expect(allExness.items.map((i) => i.symbol)).toEqual(
      expect.arrayContaining(['USTEC', 'US30', 'US500', 'DE30', 'UK100', 'JP225', 'UKOIL', 'XNGUSD', 'XPTUSD', 'SOLUSD', 'XRPUSD', 'DOGEUSD', 'USDZAR', 'USDINR']),
    );

    const nasdaqHit = filterDiscoveryInstruments(merged, {
      query: 'nasdaq',
      exchange: 'EXNESS_API',
      category: 'ALL',
      limit: 50,
    });
    expect(nasdaqHit.items.some((i) => i.symbol === 'USTEC')).toBe(true);

    const daxHit = filterDiscoveryInstruments(merged, {
      query: 'dax',
      exchange: 'EXNESS_API',
      category: 'ALL',
      limit: 50,
    });
    expect(daxHit.items.some((i) => i.symbol === 'DE30')).toBe(true);

    const solHit = filterDiscoveryInstruments(merged, {
      query: 'sol',
      exchange: 'EXNESS_API',
      category: 'ALL',
      limit: 50,
    });
    expect(solHit.items.some((i) => i.symbol === 'SOLUSD')).toBe(true);
  });

  it('preserves Exness 1m RAM & IndexedDB cache across quiet broker gaps, resamples 1m -> 15m instantly, and seeds forming bar', () => {
    const nowMinMs = Math.floor(Date.now() / 60_000) * 60_000;
    const base1m = Array.from({ length: 120 }, (_, i) => {
      // Simulate a 6-minute quiet tick gap in the middle of BTCUSD 1m bars
      const gapOffset = i >= 60 ? 5 * 60_000 : 0;
      const openTimeMs = nowMinMs - (125 - i) * 60_000 + gapOffset;
      return {
        instrumentId: 'EXNESS:FOREX:BTCUSD',
        symbol: 'BTCUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX' as const,
        timeframe: '1m' as const,
        openTimeMs,
        open: 49_500 + i,
        high: 49_520 + i,
        low: 49_490 + i,
        close: 49_510 + i,
        volume: 25,
        isComplete: i < 119,
        source: 'exness_direct_api',
        ingestedAt: new Date(openTimeMs).toISOString(),
      };
    });

    // IndexedDB sanitizer & merger must NEVER chop Exness broker-authoritative 1m history on quiet gaps
    const sanitized = sanitizeCachedCandlesForSeries(base1m, 'EXNESS:FOREX:BTCUSD', '1m');
    expect(sanitized).toHaveLength(120);
    const { merged } = mergeAndDedupeCandles(base1m.slice(0, 70), base1m.slice(50), 5_000, {
      timeframe: '1m',
      instrumentId: 'EXNESS:FOREX:BTCUSD',
    });
    expect(merged).toHaveLength(120);

    // HistoricalDataManager SWR & getSeriesWindow must preserve Exness 1m and resample 15m in <3ms!
    const hdm = new HistoricalDataManager();
    (hdm as unknown as { seriesMap: Map<string, unknown> }).seriesMap.set('EXNESS:FOREX:BTCUSD::1m', {
      key: 'EXNESS:FOREX:BTCUSD::1m',
      instrumentId: 'EXNESS:FOREX:BTCUSD',
      symbol: 'BTCUSD',
      timeframe: '1m',
      candles: base1m,
      gaps: [],
      coverage: null,
      hasMoreBefore: true,
      hasMoreAfter: false,
      liveCandle: base1m[base1m.length - 1],
      isLoadingMore: false,
      lastError: null,
      lastAccessedAtMs: Date.now(),
    });

    const swr1m = hdm.peekSwrSeriesWindow('EXNESS:FOREX:BTCUSD', '1m');
    expect(swr1m).not.toBeNull();
    expect(swr1m?.candles).toHaveLength(120);

    const direct1m = hdm.getSeriesWindow('EXNESS:FOREX:BTCUSD', '1m');
    expect(direct1m).not.toBeNull();
    expect(direct1m?.candles).toHaveLength(120);

    const swr15m = hdm.peekSwrSeriesWindow('EXNESS:FOREX:BTCUSD', '15m');
    expect(swr15m).not.toBeNull();
    expect(swr15m!.candles.length).toBeGreaterThanOrEqual(7);
    expect(swr15m!.candles[0].timeframe).toBe('15m');
  });

  it('supports ALL non-native Exness timeframes (12h, 8h, 6h, 3h, 45m, 2m, 30s, 3M, 6M, 12M) via exact-divisor resampling', async () => {
    expect(resolveExnessBaseTimeframeForTarget('12h')).toEqual({ baseTf: '4h', ratio: 3, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('8h')).toEqual({ baseTf: '4h', ratio: 2, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('6h')).toEqual({ baseTf: '2h', ratio: 3, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('3h')).toEqual({ baseTf: '1h', ratio: 3, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('45m')).toEqual({ baseTf: '15m', ratio: 3, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('2m')).toEqual({ baseTf: '1m', ratio: 2, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('30s')).toEqual({ baseTf: '15s', ratio: 2, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('3M')).toEqual({ baseTf: '1M', ratio: 3, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('6M')).toEqual({ baseTf: '1M', ratio: 6, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('12M')).toEqual({ baseTf: '1M', ratio: 12, needsResample: true });
    expect(resolveExnessBaseTimeframeForTarget('15m')).toEqual({ baseTf: '15m', ratio: 1, needsResample: false });

    // End-to-end 12h fetch on USTEC requests native 4h from Worker and resamples cleanly into 12h OHLCV bars!
    invalidateExnessDirectChartFeedCache();
    const baseSync = sharedCloudSyncClient.getState();
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...baseSync,
      token: 'jwt-12h-test',
      serverUrl: 'https://api.tradingiceberg.com',
    });
    const baseStartMs = Date.UTC(2026, 11, 20, 0, 0, 0);
    const requestedTfs: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/api/exness/status') {
        return new Response(
          JSON.stringify({
            ok: true,
            status: { connected: true, accountId: '20000183519', connectionPurpose: 'data' },
          }),
          { status: 200 },
        );
      }
      if (url.pathname === '/api/exness/candles') {
        requestedTfs.push(url.searchParams.get('timeframe') || '');
        const bars = Array.from({ length: 18 }, (_, i) => ({
          openTimeMs: baseStartMs + i * 4 * 3_600_000,
          open: 27_100 + i * 5,
          high: 27_130 + i * 5,
          low: 27_090 + i * 5,
          close: 27_120 + i * 5,
          volume: 100,
          isComplete: true,
        }));
        return new Response(
          JSON.stringify({ ok: true, symbol: 'USTEC', brokerSymbol: 'USTECm', candles: bars, hasMoreBefore: true }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const res12h = await tryFetchExnessDirectCandlesForChart({
      instrumentId: 'EXNESS:FOREX:USTEC',
      symbol: 'USTEC',
      timeframe: '12h',
      limit: 50,
      fast: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(requestedTfs).toEqual(['4h']);
    expect(res12h).not.toBeNull();
    expect(res12h?.error).toBeUndefined();
    expect(res12h!.candles.length).toBeGreaterThanOrEqual(6);
    expect(res12h!.candles[0].timeframe).toBe('12h');
    expect(res12h!.candles[0].volume).toBeGreaterThanOrEqual(100);
  });

  it('hydrates Exness Watchlist bulk tickers with live price + daily % change in 1 D1 call per symbol and single /instruments warm', async () => {
    clearExnessDirectCaches();
    const { db } = createExnessMockDb();
    const env = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef',
      VAULT_MASTER_KEY: 'test-vault-master-key-0123456789abcdef',
    } as unknown as WorkerEnv;
    const { exness128Hex } = await generateTestExnessKeyPair();
    const userId = 'usr_exness_bulk_tickers';

    let instrumentsHits = 0;
    const candleCalls: Array<{ instrument: string; tf: string }> = [];

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const u = new URL(typeof input === 'string' ? input : input.toString());
      if (u.pathname === '/v1/trading/access-point') {
        return new Response(
          JSON.stringify({ access_point: 'https://ap-bulk1.exness.com', account_id: '20000183519' }),
          { status: 200 },
        );
      }
      if (u.pathname.endsWith('/account')) {
        return new Response(
          JSON.stringify({ account_id: '20000183519', is_demo: true, settings: { currency: 'USD', leverage: '200' } }),
          { status: 200 },
        );
      }
      if (u.pathname.endsWith('/instruments')) {
        instrumentsHits += 1;
        return new Response(
          JSON.stringify({ instruments: ['XAUUSDm', 'GBPUSDm', 'USDJPYm'] }),
          { status: 200 },
        );
      }
      if (u.pathname.endsWith('/candles')) {
        const inst = u.searchParams.get('instrument') || '';
        const tf = u.searchParams.get('timeframe') || '';
        candleCalls.push({ instrument: inst, tf });
        const byInst: Record<string, { open: number; high: number; low: number; close: number }> = {
          XAUUSDm: { open: 3500.0, high: 3585.0, low: 3490.0, close: 3570.0 },
          GBPUSDm: { open: 1.2700, high: 1.2750, low: 1.2620, close: 1.26365 },
          USDJPYm: { open: 155.00, high: 156.20, low: 154.80, close: 155.775 },
        };
        const b = byInst[inst] || { open: 100, high: 101, low: 99, close: 100.5 };
        return new Response(
          JSON.stringify({
            candles: [
              {
                time: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
                bid: { open: b.open, high: b.high, low: b.low, close: b.close },
                ask: { open: b.open, high: b.high, low: b.low, close: b.close },
                volume: 120,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const conn = await connectExnessDirectApi(
      env,
      userId,
      {
        accountId: '20000183519',
        apiKey: 'exn_bulk_key',
        privateKey: exness128Hex,
        discoveryBaseUrl: 'https://api.exness.com',
        connectionPurpose: 'data',
      },
      mockFetch as unknown as typeof fetch,
    );
    expect(conn.status).toBe(200);

    // Clear caches to test cold-isolate single `/instruments` pre-warm + single D1 call per symbol
    clearExnessDirectCaches(userId);
    instrumentsHits = 0;
    candleCalls.length = 0;

    const bulk = await fetchPersonalExnessBulkTickers(
      env,
      userId,
      ['XAUUSD', 'GBPUSD', 'USDJPY'],
      mockFetch as unknown as typeof fetch,
    );
    expect(bulk.ok).toBe(true);
    expect(instrumentsHits).toBe(1);
    expect(candleCalls.length).toBe(3);
    expect(candleCalls.every((c) => c.tf === 'D1')).toBe(true);
    expect(bulk.tickers.XAUUSD?.price).toBeCloseTo(3570.0, 2);
    expect(bulk.tickers.XAUUSD?.changePercent).toBeCloseTo(2.0, 2);
    expect(bulk.tickers.GBPUSD?.changePercent).toBeCloseTo(-0.5, 2);
    expect(bulk.tickers.USDJPY?.changePercent).toBeCloseTo(0.5, 2);
  });
});
