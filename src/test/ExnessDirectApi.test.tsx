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
} from '../services/exness/exnessDirectChartStream';
import { Mt5BridgePanel } from '../components/layout/Mt5BridgePanel';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';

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

    // 2. Concurrent quote calls deduplicate into ONE upstream fetch
    const [q1, q2] = await Promise.all([
      fetchExnessDirectQuote(env, userId, 'XAUUSD', mockFetch as unknown as typeof fetch),
      fetchExnessDirectQuote(env, userId, 'XAUUSD', mockFetch as unknown as typeof fetch),
    ]);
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
});
