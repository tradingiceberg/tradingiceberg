import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLiveBrokerExecutionOverrideForTests } from '../config/featureFlags';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import {
  Rfc6455FrameParser,
  amendCTraderPositionSlTp,
  buildCTraderDirectOAuthUrl,
  cancelCTraderOrder,
  clearCTraderSymbolCache,
  closeCTraderPosition,
  computeRfc6455AcceptKey,
  connectCTraderAccount,
  disconnectCTraderAccount,
  encodeRfc6455ClientFrame,
  encodeRfc6455ClientTextFrame,
  fetchCTraderAccountInfo,
  fetchCTraderCandles,
  fetchCTraderReconcile,
  fetchCTraderSnapshot,
  fetchCTraderSpotQuote,
  fetchPersonalCTraderCandlesIfEnabled,
  fetchPersonalCTraderQuoteIfEnabled,
  getCTraderLiveStatus,
  placeCTraderOrder,
  renderCTraderOAuthCallbackHtml,
  selectCTraderAccount,
  updateCTraderConnectionPurpose,
  type CTraderRpcTransport,
  type CTraderRpcTransportFactory,
} from '../../cloudflare/worker/src/ctraderTrading';
import {
  ProtoOAPayloadType,
  buildCTraderJsonEnvelope,
  ctraderVolumeToLots,
  decodeCTraderMoney,
  decodeCTraderSpotEvent,
  decodeCTraderTrendbar,
  extractCTraderAuthCode,
  isAllowedCTraderUrl,
  lotsToCTraderVolume,
  mapInsiderviewTimeframeToCTraderPeriod,
  normalizeCTraderSymbolQuery,
  parseCTraderJsonEnvelope,
} from '../services/ctrader/ctraderProtocol';
import { CTraderWsClient, type CTraderWebSocketLike } from '../services/ctrader/ctraderWsClient';
import {
  CTraderChartStreamManager,
  invalidateCTraderChartFeedCache,
  isCTraderEligibleInstrument,
  tryFetchCTraderCandlesForChart,
} from '../services/ctrader/ctraderChartStream';
import { liveMarketBus } from '../services/live-market-bus';
import { backendClient } from '../services/backend-client';
import {
  UNIFIED_BROKER_CATALOG,
  getBrokerStatusBadge,
  getUnifiedBrokerById,
} from '../services/trading/brokerCatalog';
import { BrokerConnectPanel } from '../components/layout/BrokerConnectPanel';
import { TradingBrokerLoginModal } from '../components/layout/TradingBrokerLoginModal';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import { useAppStore } from '../store/useAppStore';

function createCTraderMockDb() {
  const rows = new Map<string, Record<string, unknown>>();
  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt: ReturnType<D1DatabaseLike['prepare']> = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          if (query.includes('FROM user_broker_connections') && query.includes('WHERE user_id = ? AND broker_id = ?')) {
            return (rows.get(`${String(bound[0])}:${String(bound[1])}`) as T | undefined) ?? null;
          }
          return null;
        },
        async all<T = Record<string, unknown>>() {
          if (query.includes('FROM user_broker_connections') && query.includes('WHERE user_id = ?')) {
            return {
              results: Array.from(rows.values()).filter((r) => r.user_id === bound[0]) as T[],
              success: true,
            };
          }
          return { results: [] as T[], success: true };
        },
        async run() {
          if (query.includes('INSERT INTO user_broker_connections')) {
            const [
              user_id,
              broker_id,
              connect_mode,
              client_label,
              encrypted_payload,
              token_expires_at_ms,
              connected_at_ms,
              updated_at_ms,
            ] = bound;
            rows.set(`${String(user_id)}:${String(broker_id)}`, {
              user_id,
              broker_id,
              status: 'connected',
              verified: 1,
              is_primary: 0,
              connect_mode,
              client_label,
              encrypted_payload,
              token_expires_at_ms,
              connected_at_ms,
              updated_at_ms,
            });
          } else if (query.includes('DELETE FROM user_broker_connections')) {
            rows.delete(`${String(bound[0])}:${String(bound[1])}`);
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch<T = unknown>(stmts: Array<{ run: () => Promise<unknown> }>): Promise<T[]> {
      const out: unknown[] = [];
      for (const s of stmts) out.push(await s.run());
      return out as T[];
    },
  };
  return { db, rows };
}

function createScriptedCTraderTransportFactory() {
  const connectedHosts: string[] = [];
  const sentMessages: Array<{ payloadType: number; payload: Record<string, unknown>; clientMsgId?: string }> = [];

  const factory: CTraderRpcTransportFactory = async (target) => {
    connectedHosts.push(`${target.hostname}:${target.port}`);
    const queue: string[] = [];
    const transport: CTraderRpcTransport = {
      async send(wireJson: string) {
        const env = parseCTraderJsonEnvelope(wireJson);
        if (!env) return;
        sentMessages.push(env);
        const msgId = env.clientMsgId;

        switch (env.payloadType) {
          case ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ:
            queue.push(buildCTraderJsonEnvelope(ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES, {}, msgId));
            break;
          case ProtoOAPayloadType.PROTO_OA_GET_ACCOUNTS_BY_ACCESS_TOKEN_REQ:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_GET_ACCOUNTS_BY_ACCESS_TOKEN_RES,
                {
                  ctidTraderAccount: [
                    {
                      ctidTraderAccountId: 1001,
                      isLive: false,
                      traderLogin: 5000123,
                      brokerTitleShort: 'IC Markets',
                      depositCurrency: 'USD',
                    },
                    {
                      ctidTraderAccountId: 2002,
                      isLive: true,
                      traderLogin: 8000999,
                      brokerTitleShort: 'Pepperstone',
                      depositCurrency: 'USD',
                    },
                  ],
                },
                msgId,
              ),
            );
            break;
          case ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES,
                { ctidTraderAccountId: env.payload.ctidTraderAccountId },
                msgId,
              ),
            );
            break;
          case ProtoOAPayloadType.PROTO_OA_TRADER_REQ:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_TRADER_RES,
                {
                  trader: {
                    ctidTraderAccountId: env.payload.ctidTraderAccountId,
                    balance: 1_542_050, // 15,420.50 USD
                    moneyDigits: 2,
                    leverageInCents: 10_000, // 1:100
                    traderLogin: 8000999,
                  },
                },
                msgId,
              ),
            );
            break;
          case ProtoOAPayloadType.PROTO_OA_SYMBOLS_LIST_REQ:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_SYMBOLS_LIST_RES,
                {
                  symbol: [
                    { symbolId: 1, symbolName: 'EURUSD', enabled: true, description: 'Euro vs US Dollar' },
                    { symbolId: 41, symbolName: 'XAUUSD', enabled: true, description: 'Gold vs US Dollar' },
                  ],
                },
                msgId,
              ),
            );
            break;
          case ProtoOAPayloadType.PROTO_OA_SYMBOL_BY_ID_REQ: {
            const ids = Array.isArray(env.payload.symbolId) ? env.payload.symbolId : [];
            const detailList = ids.map((id) =>
              id === 41
                ? {
                    symbolId: 41,
                    digits: 2,
                    pipPosition: 1,
                    lotSize: 10_000, // 100 oz * 100 cents
                    minVolume: 100, // 0.01 lot
                    maxVolume: 500_000,
                    stepVolume: 100,
                  }
                : {
                    symbolId: 1,
                    digits: 5,
                    pipPosition: 4,
                    lotSize: 10_000_000, // 100,000 units * 100 cents
                    minVolume: 100_000, // 0.01 lot
                    maxVolume: 500_000_000,
                    stepVolume: 100_000,
                  },
            );
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_SYMBOL_BY_ID_RES,
                { symbol: detailList },
                msgId,
              ),
            );
            break;
          }
          case ProtoOAPayloadType.PROTO_OA_GET_TRENDBARS_REQ:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_GET_TRENDBARS_RES,
                {
                  trendbar: [
                    {
                      low: 108_100, // 1.08100
                      deltaOpen: 100, // 1.08200
                      deltaHigh: 350, // 1.08450
                      deltaClose: 250, // 1.08350
                      volume: 420,
                      utcTimestampInMinutes: 28_500_000,
                    },
                    {
                      low: 108_300,
                      deltaOpen: 50,
                      deltaHigh: 200,
                      deltaClose: 180,
                      volume: 315,
                      utcTimestampInMinutes: 28_500_015,
                    },
                  ],
                },
                msgId,
              ),
            );
            break;
          case ProtoOAPayloadType.PROTO_OA_RECONCILE_REQ:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_RECONCILE_RES,
                {
                  position: [
                    {
                      positionId: 901,
                      tradeData: { symbolId: 41, volume: 500, tradeSide: 'BUY', openTimestamp: 1700000000000 },
                      price: 2650.5,
                      stopLoss: 2635.0,
                      takeProfit: 2680.0,
                      swap: -125,
                      commission: -350,
                      moneyDigits: 2,
                    },
                  ],
                  order: [
                    {
                      orderId: 701,
                      tradeData: { symbolId: 1, volume: 200_000, tradeSide: 'SELL', label: 'Insiderview' },
                      orderType: 'LIMIT',
                      limitPrice: 1.092,
                      orderStatus: 'ORDER_STATUS_ACCEPTED',
                    },
                  ],
                },
                msgId,
              ),
            );
            break;
          case ProtoOAPayloadType.PROTO_OA_NEW_ORDER_REQ:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT,
                {
                  executionType: 'ORDER_FILLED',
                  order: { orderId: 88801 },
                  position: { positionId: 99901 },
                },
                msgId,
              ),
            );
            break;
          case ProtoOAPayloadType.PROTO_OA_AMEND_POSITION_SLTP_REQ:
          case ProtoOAPayloadType.PROTO_OA_CANCEL_ORDER_REQ:
          case ProtoOAPayloadType.PROTO_OA_CLOSE_POSITION_REQ:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT,
                { executionType: 'ORDER_ACCEPTED' },
                msgId,
              ),
            );
            break;
          case ProtoOAPayloadType.PROTO_OA_SUBSCRIBE_SPOTS_REQ: {
            const symIds = Array.isArray(env.payload.symbolId) ? env.payload.symbolId : [1];
            const sid = Number(symIds[0]) || 1;
            queue.push(
              buildCTraderJsonEnvelope(ProtoOAPayloadType.PROTO_OA_SUBSCRIBE_SPOTS_RES, {}, msgId),
            );
            queue.push(
              buildCTraderJsonEnvelope(ProtoOAPayloadType.PROTO_OA_SPOT_EVENT, {
                symbolId: sid,
                bid: sid === 41 ? 265_120_000 : 108_410,
                ask: sid === 41 ? 265_145_000 : 108_424,
                timestamp: 1730000050000,
              }),
            );
            break;
          }
          case ProtoOAPayloadType.PROTO_OA_UNSUBSCRIBE_SPOTS_REQ:
            queue.push(
              buildCTraderJsonEnvelope(ProtoOAPayloadType.PROTO_OA_UNSUBSCRIBE_SPOTS_RES, {}, msgId),
            );
            break;
          default:
            queue.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_ERROR_RES,
                { errorCode: 'UNHANDLED', description: `Unhandled ${env.payloadType}` },
                msgId,
              ),
            );
        }
      },
      async receive() {
        const next = queue.shift();
        if (!next) throw new Error('Mock transport queue empty');
        return next;
      },
      async close() {
        // no-op
      },
    };
    return transport;
  };

  return { factory, connectedHosts, sentMessages };
}

describe('Spotware cTrader Open API v2 — Protocol, RFC 6455 TLS, Worker Vault & UI', () => {
  beforeEach(() => {
    setLiveBrokerExecutionOverrideForTests(true);
    vi.restoreAllMocks();
    clearCTraderSymbolCache();
    try {
      if (typeof window !== 'undefined' && typeof window.localStorage?.clear === 'function') {
        window.localStorage.clear();
      }
    } catch {
      // Ignore in Node environments without localStorage backing file
    }
    useAppStore.setState({
      connectedTradingAccount: 'PAPER',
      unifiedBrokerModalId: null,
      tradingBrokerLoginModalBroker: null,
      appTheme: 'dark',
    });
  });

  afterEach(() => {
    setLiveBrokerExecutionOverrideForTests(null);
  });

  it('decodes ProtoOATrendbar delta OHLC, Spot quotes, money values, volume cents, timeframes & auth codes accurately', () => {
    // 1. Delta OHLC decoding (EURUSD 5 digits)
    const fxBar = decodeCTraderTrendbar(
      {
        low: 108_210, // 1.08210
        deltaOpen: 90, // 1.08300
        deltaHigh: 290, // 1.08500
        deltaClose: 190, // 1.08400
        volume: 850,
        utcTimestampInMinutes: 28_500_000,
      },
      5,
    );
    expect(fxBar).toEqual({
      openTimeMs: 28_500_000 * 60_000,
      open: 1.083,
      high: 1.085,
      low: 1.0821,
      close: 1.084,
      volume: 850,
      isComplete: true,
    });

    // 2. Spot quote decoding (XAUUSD 2 digits -> raw = price * 100000)
    const goldSpot = decodeCTraderSpotEvent(
      { symbolId: 41, bid: 265_012_000, ask: 265_034_000, timestamp: 1730000000123 },
      2,
    );
    expect(goldSpot).toEqual({
      symbolId: 41,
      bid: 2650.12,
      ask: 2650.34,
      mid: 2650.23,
      spread: 0.22,
      timestampMs: 1730000000123,
    });

    // 3. Official Spotware lotSize-in-cents conversion (EURUSD vs XAUUSD)
    const eurVol = lotsToCTraderVolume(0.05, { lotSize: 10_000_000, minVolume: 100_000, stepVolume: 100_000 });
    expect(eurVol).toEqual({ ok: true, volumeCents: 500_000, normalizedLots: 0.05 });
    expect(ctraderVolumeToLots(500_000, 10_000_000)).toBe(0.05);

    const goldVol = lotsToCTraderVolume(0.1, { lotSize: 10_000, minVolume: 100, stepVolume: 100 });
    expect(goldVol).toEqual({ ok: true, volumeCents: 1_000, normalizedLots: 0.1 });
    expect(ctraderVolumeToLots(1_000, 10_000)).toBe(0.1);

    const tooSmall = lotsToCTraderVolume(0.001, { lotSize: 10_000_000, minVolume: 100_000, stepVolume: 100_000 });
    expect(tooSmall.ok).toBe(false);

    // 4. Timeframe mapping (distinguishes 1m minute vs 1M monthly!)
    expect(mapInsiderviewTimeframeToCTraderPeriod('1m')).toMatchObject({ periodName: 'M1', periodCode: 1 });
    expect(mapInsiderviewTimeframeToCTraderPeriod('15m')).toMatchObject({ periodName: 'M15', periodCode: 7 });
    expect(mapInsiderviewTimeframeToCTraderPeriod('1h')).toMatchObject({ periodName: 'H1', periodCode: 9 });
    expect(mapInsiderviewTimeframeToCTraderPeriod('1D')).toMatchObject({ periodName: 'D1', periodCode: 12 });
    expect(mapInsiderviewTimeframeToCTraderPeriod('1M')).toMatchObject({ periodName: 'MN1', periodCode: 14 });

    // 5. Money digits, symbol query normalization, auth code extraction, and strict host allowlist
    expect(decodeCTraderMoney(1_542_050, 2)).toBe(15420.5);
    expect(normalizeCTraderSymbolQuery('OANDA:EUR/USD')).toBe('EURUSD');
    expect(normalizeCTraderSymbolQuery('GOLD')).toBe('XAUUSD');
    expect(extractCTraderAuthCode('https://insiderview-cloud-sync.workers.dev/api/ctrader/oauth-callback?code=CT_AUTH_777&scope=trading')).toBe(
      'CT_AUTH_777',
    );
    expect(extractCTraderAuthCode('RAW_CODE_123')).toBe('RAW_CODE_123');

    expect(isAllowedCTraderUrl('wss://demo.ctraderapi.com:5036')).toBe(true);
    expect(isAllowedCTraderUrl('wss://live.ctraderapi.com:5036')).toBe(true);
    expect(isAllowedCTraderUrl('https://openapi.ctrader.com/apps/token')).toBe(true);
    expect(isAllowedCTraderUrl('ws://demo.ctraderapi.com:5036')).toBe(false);
    expect(isAllowedCTraderUrl('wss://evil.example.com:5036')).toBe(false);
  });

  it('encodes & incrementally parses RFC 6455 WebSocket frames across split chunks, >125B payloads, and fragmentation', () => {
    const parser = new Rfc6455FrameParser();

    // Test masked text frame > 126 bytes fed in 7-byte TCP chunks
    const longJson = JSON.stringify({ payloadType: 2115, payload: { note: 'X'.repeat(300) } });
    const wire = encodeRfc6455ClientTextFrame(longJson, new Uint8Array([0x11, 0x22, 0x33, 0x44]));
    const parsed: string[] = [];
    for (let i = 0; i < wire.length; i += 7) {
      for (const f of parser.push(wire.subarray(i, i + 7))) {
        parsed.push(new TextDecoder().decode(f.payload));
      }
    }
    expect(parsed).toEqual([longJson]);

    // Test server-to-client fragmented unmasked text frame (FIN=0 text + FIN=1 continuation)
    const part1 = new TextEncoder().encode('{"hello":');
    const part2 = new TextEncoder().encode('"world"}');
    const f1 = new Uint8Array([0x01, part1.length, ...part1]); // FIN=0, opcode=1
    const f2 = new Uint8Array([0x80, part2.length, ...part2]); // FIN=1, opcode=0
    expect(parser.push(f1)).toHaveLength(0);
    const reassembled = parser.push(f2);
    expect(reassembled).toHaveLength(1);
    expect(new TextDecoder().decode(reassembled[0].payload)).toBe('{"hello":"world"}');

    // Test control ping frame
    const pingFrame = encodeRfc6455ClientFrame(new Uint8Array([1, 2, 3]), 0x9);
    const pingOut = parser.push(pingFrame);
    expect(pingOut[0].opcode).toBe(0x9);
  });

  it('runs CTraderWsClient app auth, account auth, and live Spot Event (2131) subscription cleanly', async () => {
    const listeners: Record<string, Array<(ev: unknown) => void>> = {};
    const sent: string[] = [];
    const mockWs: CTraderWebSocketLike = {
      readyState: 0,
      send(data: string) {
        sent.push(data);
        const env = parseCTraderJsonEnvelope(data);
        if (!env) return;
        const reply = (payloadType: number, payload: Record<string, unknown>) => {
          for (const cb of listeners.message || []) {
            cb({ data: buildCTraderJsonEnvelope(payloadType, payload, env.clientMsgId) });
          }
        };
        if (env.payloadType === ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ) {
          reply(ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES, {});
        } else if (env.payloadType === ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ) {
          reply(ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES, { ctidTraderAccountId: 1001 });
        } else if (env.payloadType === ProtoOAPayloadType.PROTO_OA_SUBSCRIBE_SPOTS_REQ) {
          reply(ProtoOAPayloadType.PROTO_OA_SUBSCRIBE_SPOTS_RES, {});
        }
      },
      close() {
        this.readyState = 3;
        for (const cb of listeners.close || []) cb({});
      },
      addEventListener(type, cb) {
        listeners[type] = listeners[type] || [];
        listeners[type].push(cb);
      },
    };

    const client = new CTraderWsClient({
      environment: 'demo',
      heartbeatIntervalMs: 60_000,
      webSocketFactory: () => {
        setTimeout(() => {
          mockWs.readyState = 1;
          for (const cb of listeners.open || []) cb({});
        }, 0);
        return mockWs;
      },
    });

    const receivedQuotes: Array<{ symbolId: number; bid: number | null; ask: number | null }> = [];
    client.setSymbolDigits(1, 5);
    client.onSpot((q) => receivedQuotes.push({ symbolId: q.symbolId, bid: q.bid, ask: q.ask }));

    await client.connect();
    await client.authenticateApplication('cid_demo', 'csec_demo');
    await client.authenticateAccount(1001, 'tok_demo');
    await client.subscribeSpots(1001, [1]);

    // Simulate incoming Spotware spot tick (2131)
    for (const cb of listeners.message || []) {
      cb({
        data: buildCTraderJsonEnvelope(ProtoOAPayloadType.PROTO_OA_SPOT_EVENT, {
          symbolId: 1,
          bid: 108_420,
          ask: 108_432,
          timestamp: 1730000012000,
        }),
      });
    }

    expect(receivedQuotes).toEqual([{ symbolId: 1, bid: 1.0842, ask: 1.08432 }]);
    client.disconnect();
    expect(client.getState()).toBe('closed');
  });

  it('executes full Cloudflare Worker cTrader OAuth -> Encrypted Vault -> Account Switch -> Candles -> Order -> SL/TP -> Close -> Wipe lifecycle', async () => {
    const { db, rows } = createCTraderMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-ctrader-openapi-2026',
      VAULT_MASTER_KEY: 'test-dedicated-vault-master-key-ctrader-2026',
      CTRADER_CLIENT_ID: 'app_ctrader_cid_999',
      CTRADER_CLIENT_SECRET: 'app_ctrader_secret_super_private',
    };
    const { factory, connectedHosts, sentMessages } = createScriptedCTraderTransportFactory();

    const mockFetch = vi.fn(async (url: string) => {
      if (url.startsWith('https://openapi.ctrader.com/apps/token')) {
        return new Response(
          JSON.stringify({
            accessToken: 'ct_access_tok_secret_123',
            refreshToken: 'ct_refresh_tok_secret_456',
            expiresIn: 2_628_000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    // 1. OAuth URL builder uses App credentials seamlessly
    const oauthRes = buildCTraderDirectOAuthUrl(env, 'https://insiderview-cloud-sync.workers.dev');
    expect(oauthRes.ok).toBe(true);
    if (oauthRes.ok) {
      expect(oauthRes.usingAppCredentials).toBe(true);
      expect(oauthRes.loginUrl).toContain('https://id.ctrader.com/my/settings/openapi/grantingaccess/');
      expect(oauthRes.loginUrl).toContain('client_id=app_ctrader_cid_999');
    }

    // 2. Callback HTML safely escapes script injection
    const html = renderCTraderOAuthCallbackHtml(new URLSearchParams('code=SAFE_CODE_1&error=<script>alert(1)</script>'));
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    // 3. Connect via OAuth code exchange
    const connRes = await connectCTraderAccount(
      env,
      'user_fx_1',
      'https://insiderview-cloud-sync.workers.dev',
      { authCodeOrUrl: 'https://insiderview-cloud-sync.workers.dev/api/ctrader/oauth-callback?code=AUTH_CODE_ABC' },
      mockFetch,
      factory,
    );
    expect(connRes.status).toBe(200);
    expect(connRes.body.ok).toBe(true);
    expect(connRes.body.status?.connected).toBe(true);
    expect(connRes.body.status?.accounts).toHaveLength(2);
    expect(connRes.body.status?.environment).toBe('demo');
    expect(connectedHosts).toContain('demo.ctraderapi.com:5036');

    // Security check: D1 stores v3 AES-256-GCM ciphertext, NEVER plaintext secrets, and status leaks ZERO tokens
    const storedRow = rows.get('user_fx_1:ctrader_live');
    expect(String(storedRow?.encrypted_payload || '')).toMatch(/^v3:/);
    expect(String(storedRow?.encrypted_payload || '')).not.toContain('ct_access_tok_secret_123');
    expect(JSON.stringify(connRes.body)).not.toContain('ct_access_tok_secret_123');
    expect(JSON.stringify(connRes.body)).not.toContain('app_ctrader_secret_super_private');

    // 4. Switch from Demo (#1001) to Live (#2002) -> routes to live.ctraderapi.com:5036!
    const switchRes = await selectCTraderAccount(env, 'user_fx_1', 2002, mockFetch, factory);
    expect(switchRes.status).toBe(200);
    expect(switchRes.body.status?.environment).toBe('live');
    expect(switchRes.body.status?.selectedAccountId).toBe(2002);
    expect(connectedHosts).toContain('live.ctraderapi.com:5036');

    // 5. Fetch live account balance & leverage
    const infoRes = await fetchCTraderAccountInfo(env, 'user_fx_1', mockFetch, factory);
    expect(infoRes.status).toBe(200);
    expect(infoRes.body.account?.balance).toBe(15420.5);
    expect(infoRes.body.account?.leverage).toBe(100);

    // 6. Fetch historical Trendbar candles for EURUSD
    const candlesRes = await fetchCTraderCandles(
      env,
      'user_fx_1',
      { symbol: 'EURUSD', timeframe: '15m', limit: 50 },
      mockFetch,
      factory,
    );
    expect(candlesRes.status).toBe(200);
    expect(candlesRes.body.candles).toHaveLength(2);
    expect(candlesRes.body.candles[0].open).toBe(1.082);
    expect(candlesRes.body.candles[0].high).toBe(1.0845);

    // 7. Reconcile positions (XAUUSD 500 cents / 10,000 lotSize = 0.05 lots!) & pending orders (EURUSD 200,000 / 10,000,000 = 0.02 lots!)
    const recRes = await fetchCTraderReconcile(env, 'user_fx_1', mockFetch, factory);
    expect(recRes.status).toBe(200);
    expect(recRes.body.positions[0]).toMatchObject({
      positionId: '901',
      symbol: 'XAUUSD',
      side: 'BUY',
      lots: 0.05,
      swap: -1.25,
      commission: -3.5,
    });
    expect(recRes.body.orders[0]).toMatchObject({
      orderId: '701',
      symbol: 'EURUSD',
      side: 'SELL',
      lots: 0.02,
      limitPrice: 1.092,
    });

    // 8. Place LIVE Market BUY 0.05 lots XAUUSD -> verifies volume = 500 cents (NOT 50,000!)
    const orderRes = await placeCTraderOrder(
      env,
      'user_fx_1',
      {
        symbol: 'XAUUSD',
        side: 'BUY',
        orderType: 'MARKET',
        lots: 0.05,
        stopLoss: 2640,
        takeProfit: 2680,
      },
      mockFetch,
      factory,
    );
    expect(orderRes.status).toBe(200);
    expect(orderRes.body.ok).toBe(true);
    expect(orderRes.body.orderId).toBe('88801');
    const newOrderMsg = sentMessages.find((m) => m.payloadType === ProtoOAPayloadType.PROTO_OA_NEW_ORDER_REQ);
    expect(newOrderMsg?.payload.volume).toBe(500);
    expect(newOrderMsg?.payload.symbolId).toBe(41);

    // 9. Modify Position SL/TP, Cancel Pending Order, and Close Position (auto-resolving volume 500)
    const sltpRes = await amendCTraderPositionSlTp(
      env,
      'user_fx_1',
      { positionId: '901', stopLoss: 2645, takeProfit: 2690 },
      mockFetch,
      factory,
    );
    expect(sltpRes.status).toBe(200);

    const cancelRes = await cancelCTraderOrder(env, 'user_fx_1', '701', mockFetch, factory);
    expect(cancelRes.status).toBe(200);

    const closeRes = await closeCTraderPosition(env, 'user_fx_1', { positionId: '901' }, mockFetch, factory);
    expect(closeRes.status).toBe(200);
    const closeMsg = sentMessages.find((m) => m.payloadType === ProtoOAPayloadType.PROTO_OA_CLOSE_POSITION_REQ);
    expect(closeMsg?.payload.volume).toBe(500);

    // 10. Disconnect wipes encrypted D1 vault
    const wipeRes = await disconnectCTraderAccount(env, 'user_fx_1');
    expect(wipeRes.status).toBe(200);
    const afterStatus = await getCTraderLiveStatus(env, 'user_fx_1');
    expect(afterStatus.connected).toBe(false);
  });

  it('enforces auth on /api/ctrader/status and serves hardened HTML on /api/ctrader/oauth-callback', async () => {
    const { db } = createCTraderMockDb();
    const env: WorkerEnv = { DB: db, JWT_SECRET: 'test-jwt-secret-ctrader-http-routes-2026' };

    const unauth = await handleWorkerRequest(
      new Request('https://insiderview-cloud-sync.workers.dev/api/ctrader/status', { method: 'GET' }),
      env,
    );
    expect(unauth.status).toBe(401);

    const cb = await handleWorkerRequest(
      new Request('https://insiderview-cloud-sync.workers.dev/api/ctrader/oauth-callback?code=CT_CB_42', {
        method: 'GET',
      }),
      env,
    );
    expect(cb.status).toBe(200);
    expect(cb.headers.get('Content-Type')).toContain('text/html');
    expect(await cb.text()).toContain('CT_CB_42');
  });

  it('registers cTrader Open API in Unified Broker Hub (LIVE on Desktop/Web/Direct APK, DATA on Play) and executes Connect + Live Trade UI flow', async () => {
    const ctMeta = getUnifiedBrokerById('ctrader');
    expect(ctMeta).not.toBeNull();
    expect(UNIFIED_BROKER_CATALOG.some((b) => b.id === 'ctrader')).toBe(true);
    expect(getBrokerStatusBadge(ctMeta!, 'desktop')).toBe('LIVE');
    expect(getBrokerStatusBadge(ctMeta!, 'web')).toBe('LIVE');
    expect(getBrokerStatusBadge(ctMeta!, 'mobile', { allowCoinDcxRealTrading: true })).toBe('LIVE');
    expect(getBrokerStatusBadge(ctMeta!, 'mobile', { allowCoinDcxRealTrading: false })).toBe('DATA');

    const baseSyncState = sharedCloudSyncClient.getState();
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...baseSyncState,
      serverUrl: 'https://insiderview-cloud-sync.workers.dev',
      token: 'jwt_test_token',
      refreshToken: null,
    });
    vi.spyOn(sharedCloudSyncClient, 'ensureFreshAccessToken').mockResolvedValue('jwt_test_token');

    let ctraderConnectedStatus: Record<string, unknown> | null = null;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/ctrader/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: ctraderConnectedStatus ?? {
              connected: false,
              verified: false,
              appOAuthConfigured: true,
              authSource: null,
              maskedLabel: null,
              environment: 'demo',
              selectedAccountId: null,
              selectedAccount: null,
              accounts: [],
              tokenExpiresAtMs: null,
              connectedAtMs: null,
              updatedAtMs: null,
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/ctrader/connect')) {
        ctraderConnectedStatus = {
          connected: true,
          verified: true,
          appOAuthConfigured: true,
          authSource: 'app_oauth',
          maskedLabel: 'IC Markets DEMO #***123',
          environment: 'demo',
          connectionPurpose: 'both',
          selectedAccountId: 1001,
          selectedAccount: {
            ctidTraderAccountId: 1001,
            isLive: false,
            traderLogin: 5000123,
            brokerTitleShort: 'IC Markets',
            depositCurrency: 'USD',
          },
          accounts: [
            {
              ctidTraderAccountId: 1001,
              isLive: false,
              traderLogin: 5000123,
              brokerTitleShort: 'IC Markets',
              depositCurrency: 'USD',
            },
          ],
          tokenExpiresAtMs: Date.now() + 86_400_000,
          connectedAtMs: Date.now(),
          updatedAtMs: Date.now(),
        };
        return new Response(
          JSON.stringify({
            ok: true,
            message: 'Connected IC Markets (DEMO · 1 account discovered).',
            status: ctraderConnectedStatus,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/ctrader/snapshot')) {
        return new Response(
          JSON.stringify({
            ok: true,
            account: {
              ctidTraderAccountId: 1001,
              isLive: false,
              traderLogin: 5000123,
              brokerTitleShort: 'IC Markets',
              balance: 10000,
              moneyDigits: 2,
              leverage: 500,
              depositCurrency: 'USD',
            },
            positions: [],
            orders: [],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/ctrader/account-info')) {
        return new Response(
          JSON.stringify({
            ok: true,
            account: {
              ctidTraderAccountId: 1001,
              isLive: false,
              traderLogin: 5000123,
              brokerTitleShort: 'IC Markets',
              balance: 10000,
              moneyDigits: 2,
              leverage: 500,
              depositCurrency: 'USD',
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/ctrader/reconcile')) {
        return new Response(JSON.stringify({ ok: true, positions: [], orders: [] }), { status: 200 });
      }
      if (url.endsWith('/api/ctrader/order')) {
        return new Response(
          JSON.stringify({ ok: true, orderId: '5511', message: 'cTrader BUY 0.05 lot XAUUSD (MARKET) submitted.' }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true, connections: [] }), { status: 200 });
    });

    const colors = {
      bg: '#090D1F',
      headerBg: '#10162E',
      border: '#1B2342',
      borderSubtle: '#141B36',
      text: '#E5ECFF',
      textMuted: '#7C89AC',
      textSecondary: '#BAC5E2',
      inputBg: '#070B1C',
      inputBorder: '#28335C',
      cardBg: '#0C1229',
    };

    render(
      <>
        <BrokerConnectPanel colors={colors} />
        <TradingBrokerLoginModal />
      </>,
    );

    expect(screen.getByTestId('broker-card-ctrader')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-connect-ctrader-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('ctrader-connect-form')).toBeInTheDocument();
    });

    // Verify Unified Connection Purpose selector renders (Data Feed / Live Trading / Both)
    expect(screen.getByTestId('broker-connection-purpose-selector')).toBeInTheDocument();
    expect(screen.getByTestId('broker-purpose-data')).toBeInTheDocument();
    expect(screen.getByTestId('broker-purpose-trading')).toBeInTheDocument();
    expect(screen.getByTestId('broker-purpose-both')).toBeInTheDocument();

    // Verify spoofed cross-origin postMessage is rejected, while authentic Worker origin auto-fills code
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.attacker.example',
        data: { type: 'insiderview:ctrader-oauth-code', code: 'EVIL_SPOOF_CODE' },
      }),
    );
    expect((screen.getByTestId('ctrader-auth-code-input') as HTMLInputElement).value).toBe('');
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://insiderview-cloud-sync.workers.dev',
        data: { type: 'insiderview:ctrader-oauth-code', code: 'CT_UI_AUTH_CODE' },
      }),
    );
    await waitFor(() => {
      expect((screen.getByTestId('ctrader-auth-code-input') as HTMLInputElement).value).toBe('CT_UI_AUTH_CODE');
    });

    fireEvent.click(screen.getByTestId('broker-verify-connect-btn'));

    // Auto-closes connection window on connect and returns straight to Broker Hub tab!
    await waitFor(() => {
      expect(screen.queryByTestId('broker-verify-connect-btn')).not.toBeInTheDocument();
    });

    // Re-open connected cTrader card from Broker Hub to place a live order
    fireEvent.click(screen.getByTestId('broker-connect-ctrader-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('broker-modal-tab-trade')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('broker-modal-tab-trade'));
    await waitFor(() => {
      expect(screen.getByTestId('ctrader-live-trade-panel')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('ctrader-live-symbol-input'), { target: { value: 'XAUUSD' } });
    fireEvent.change(screen.getByTestId('ctrader-live-lots-input'), { target: { value: '0.05' } });
    fireEvent.click(screen.getByTestId('ctrader-live-arm-checkbox'));
    fireEvent.click(screen.getByTestId('ctrader-live-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('broker-modal-status-msg')).toHaveTextContent('cTrader BUY 0.05 lot XAUUSD');
    });
    expect(fetchMock).toHaveBeenCalled();
  });

  it('Deep Audit: verifies RFC 6455 SHA-1 accept vector, single-socket optimization, symbol cache, ORDER_REJECTED trap, and Data-Only 403 enforcement', async () => {
    // 1. Official RFC 6455 Section 1.3 Sec-WebSocket-Accept test vector
    expect(await computeRfc6455AcceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');

    // 2. Multi-origin non-wildcard postMessage allowlist in OAuth callback HTML
    const html = renderCTraderOAuthCallbackHtml(
      new URLSearchParams('code=MULTI_ORIG_1'),
      'https://app.insiderview.in',
      'https://insiderview-web.pages.dev,http://127.0.0.1:5173',
    );
    expect(html).toContain('https://app.insiderview.in');
    expect(html).toContain('http://127.0.0.1:5173');
    expect(html).not.toContain("'*'");

    // 3. Connect in Data Feed Only mode -> reuses SINGLE TLS socket when discoveryEnv === targetEnv
    const { db } = createCTraderMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-ctrader-deep-audit-2026',
      VAULT_MASTER_KEY: 'test-vault-master-key-ctrader-deep-audit-2026',
      CTRADER_CLIENT_ID: 'app_cid_audit',
      CTRADER_CLIENT_SECRET: 'app_csec_audit',
    };
    const { factory, connectedHosts, sentMessages } = createScriptedCTraderTransportFactory();
    const mockFetch = vi.fn(async () => new Response('{}', { status: 200 }));

    const connRes = await connectCTraderAccount(
      env,
      'user_audit_1',
      'https://insiderview-cloud-sync.workers.dev',
      { accessToken: 'tok_data_only', preferredEnvironment: 'demo', connectionPurpose: 'data' },
      mockFetch,
      factory,
    );
    expect(connRes.status).toBe(200);
    expect(connRes.body.status?.connectionPurpose).toBe('data');
    // Single-socket reuse: demo discovery + demo account auth = 1 TLS socket (NOT 2!)
    expect(connectedHosts).toHaveLength(1);

    // 4. Data Feed Only blocks live order placement server-side with HTTP 403 READ_ONLY_DATA_MODE
    const blockedOrder = await placeCTraderOrder(
      env,
      'user_audit_1',
      { symbol: 'EURUSD', side: 'BUY', orderType: 'MARKET', lots: 0.01 },
      mockFetch,
      factory,
    );
    expect(blockedOrder.status).toBe(403);
    expect(blockedOrder.body.ok).toBe(false);
    expect(blockedOrder.body.error).toContain('READ_ONLY_DATA_MODE');

    // Still allows historical candles & batched snapshot in Data Feed Only mode!
    const snapCountBefore = connectedHosts.length;
    const snapRes = await fetchCTraderSnapshot(env, 'user_audit_1', mockFetch, factory);
    expect(snapRes.status).toBe(200);
    expect(snapRes.body.account?.balance).toBe(15420.5);
    expect(snapRes.body.positions).toHaveLength(1);
    expect(connectedHosts.length - snapCountBefore).toBe(1); // Batched in ONE socket!

    // 5. Symbol metadata cache avoids re-fetching PROTO_OA_SYMBOLS_LIST_REQ on second candles call
    const listReqsBefore = sentMessages.filter((m) => m.payloadType === ProtoOAPayloadType.PROTO_OA_SYMBOLS_LIST_REQ).length;
    const c1 = await fetchCTraderCandles(env, 'user_audit_1', { symbol: 'EURUSD', timeframe: '15m' }, mockFetch, factory);
    const c2 = await fetchCTraderCandles(env, 'user_audit_1', { symbol: 'EURUSD', timeframe: '15m' }, mockFetch, factory);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    const listReqsAfter = sentMessages.filter((m) => m.payloadType === ProtoOAPayloadType.PROTO_OA_SYMBOLS_LIST_REQ).length;
    expect(listReqsAfter).toBe(listReqsBefore); // Warm from snapshot cache -> 0 extra list requests!

    // 6. Switch to Both mode -> unlocks trading, AND catches ORDER_REJECTED execution event as HTTP 400!
    const modeRes = await updateCTraderConnectionPurpose(env, 'user_audit_1', 'both');
    expect(modeRes.status).toBe(200);
    expect(modeRes.body.status?.connectionPurpose).toBe('both');

    const rejectingFactory: CTraderRpcTransportFactory = async () => {
      const q: string[] = [];
      return {
        async send(wireJson: string) {
          const msg = parseCTraderJsonEnvelope(wireJson);
          if (!msg) return;
          if (msg.payloadType === ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ) {
            q.push(buildCTraderJsonEnvelope(ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES, {}, msg.clientMsgId));
          } else if (msg.payloadType === ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ) {
            q.push(buildCTraderJsonEnvelope(ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES, {}, msg.clientMsgId));
          } else if (msg.payloadType === ProtoOAPayloadType.PROTO_OA_NEW_ORDER_REQ) {
            q.push(
              buildCTraderJsonEnvelope(
                ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT,
                { executionType: 'ORDER_REJECTED', errorCode: 'NOT_ENOUGH_MONEY', description: 'Insufficient margin' },
                msg.clientMsgId,
              ),
            );
          }
        },
        async receive() {
          return q.shift()!;
        },
        async close() {},
      };
    };

    const rejOrder = await placeCTraderOrder(
      env,
      'user_audit_1',
      { symbol: 'EURUSD', side: 'BUY', orderType: 'MARKET', lots: 1.0 },
      mockFetch,
      rejectingFactory,
    );
    expect(rejOrder.status).toBe(400);
    expect(rejOrder.body.ok).toBe(false);
    expect(rejOrder.body.error).toContain('NOT_ENOUGH_MONEY');
  });

  it('Chart Live Candle & Quote Stream Integration: Worker spot quote, Live-Trading-Only bypass, bar formation, rollover & Tick chart aggregation', async () => {
    invalidateCTraderChartFeedCache();

    // 1. Instrument eligibility strictly routes Forex/Metals/Indices while never touching Crypto or NSE
    expect(isCTraderEligibleInstrument('EXNESS:FOREX:XAUUSD', 'XAUUSD')).toBe(true);
    expect(isCTraderEligibleInstrument('CTRADER:EURUSD', 'EURUSD')).toBe(true);
    expect(isCTraderEligibleInstrument('', 'GBPUSD')).toBe(true);
    expect(isCTraderEligibleInstrument('BINANCE:SPOT:BTCUSDT', 'BTCUSDT')).toBe(false);
    expect(isCTraderEligibleInstrument('FYERS:EQ:RELIANCE', 'RELIANCE')).toBe(false);
    expect(isCTraderEligibleInstrument('COINDCX_FUTURES:ETHUSDT', 'ETHUSDT')).toBe(false);

    // 2. Worker real-time Spot Quote (`2127 -> 2131 -> 2129`) & Personal Market routing guard
    const { db } = createCTraderMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-ctrader-chart-stream-2026',
      VAULT_MASTER_KEY: 'test-vault-key-ctrader-chart-stream-2026',
      CTRADER_CLIENT_ID: 'app_cid_stream',
      CTRADER_CLIENT_SECRET: 'app_csec_stream',
    };
    const { factory, connectedHosts } = createScriptedCTraderTransportFactory();
    const mockFetch = vi.fn(async () => new Response('{}', { status: 200 }));

    await connectCTraderAccount(
      env,
      'user_stream_1',
      'https://insiderview-cloud-sync.workers.dev',
      { accessToken: 'tok_stream', preferredEnvironment: 'demo', connectionPurpose: 'both' },
      mockFetch,
      factory,
    );

    const goldQuote = await fetchCTraderSpotQuote(env, 'user_stream_1', 'XAUUSD', mockFetch, factory);
    expect(goldQuote.status).toBe(200);
    expect(goldQuote.body.quote).toMatchObject({
      provider: 'CTRADER',
      symbol: 'XAUUSD',
      bid: 2651.2,
      ask: 2651.45,
      price: 2651.33,
      spread: 0.25,
      digits: 2,
      source: 'personal_broker:ctrader_demo',
    });

    const personalQuote = await fetchPersonalCTraderQuoteIfEnabled(env, 'user_stream_1', 'EURUSD', mockFetch, factory);
    expect(personalQuote?.bid).toBe(1.0841);
    expect(personalQuote?.ask).toBe(1.08424);

    const personalCandles = await fetchPersonalCTraderCandlesIfEnabled(
      env,
      'user_stream_1',
      { symbol: 'EURUSD', timeframe: '15m', limit: 20 },
      mockFetch,
      factory,
    );
    expect(personalCandles?.candles).toHaveLength(2);
    expect(personalCandles?.source).toBe('personal_broker:ctrader_demo');

    // Switch to Live Trading Only (`trading`) -> personal market data helpers immediately bypass with ZERO sockets!
    await updateCTraderConnectionPurpose(env, 'user_stream_1', 'trading');
    const socketsBeforeBypass = connectedHosts.length;
    expect(await fetchPersonalCTraderQuoteIfEnabled(env, 'user_stream_1', 'EURUSD', mockFetch, factory)).toBeNull();
    expect(
      await fetchPersonalCTraderCandlesIfEnabled(env, 'user_stream_1', { symbol: 'EURUSD', timeframe: '15m' }, mockFetch, factory),
    ).toBeNull();
    expect(connectedHosts.length).toBe(socketsBeforeBypass);

    // 3. Client `tryFetchCTraderCandlesForChart` + `CTraderChartStreamManager` live candle formation, rollover & `useRealtimeChartStream` events
    const baseSyncState = sharedCloudSyncClient.getState();
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...baseSyncState,
      serverUrl: 'https://insiderview-cloud-sync.workers.dev',
      token: 'jwt_stream_tok',
      refreshToken: null,
    });

    const chartFetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith('/api/ctrader/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: {
              connected: true,
              verified: true,
              appOAuthConfigured: true,
              authSource: 'app_oauth',
              connectionPurpose: 'both',
              maskedLabel: 'IC Markets DEMO #***123',
              environment: 'demo',
              selectedAccountId: 1001,
              selectedAccount: {
                ctidTraderAccountId: 1001,
                isLive: false,
                traderLogin: 5000123,
                brokerTitleShort: 'IC Markets',
                depositCurrency: 'USD',
              },
              accounts: [],
              tokenExpiresAtMs: Date.now() + 86_400_000,
              connectedAtMs: Date.now(),
              updatedAtMs: Date.now(),
            },
          }),
          { status: 200 },
        );
      }
      if (u.includes('/api/ctrader/candles')) {
        return new Response(
          JSON.stringify({
            ok: true,
            symbol: 'XAUUSD',
            digits: 2,
            candles: [
              { openTimeMs: 1730000040000, open: 2650.0, high: 2652.0, low: 2649.5, close: 2651.0, volume: 120, isComplete: true },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.includes('/api/ctrader/quote')) {
        return new Response(
          JSON.stringify({
            ok: true,
            quote: {
              ok: true,
              provider: 'CTRADER',
              symbol: 'XAUUSD',
              symbolId: 41,
              price: 2651.5,
              bid: 2651.4,
              ask: 2651.6,
              spread: 0.2,
              digits: 2,
              changePercent: null,
              updatedAtMs: 1730000105000,
              environment: 'demo',
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const hist = await tryFetchCTraderCandlesForChart({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '1m',
      limit: 50,
      fetchFn: chartFetch as unknown as typeof fetch,
    });
    expect(hist?.candles).toHaveLength(1);
    expect(hist?.candles[0].source).toBe('ctrader_demo');
    expect(hist?.candles[0].close).toBe(2651.0);

    const streamMgr = new CTraderChartStreamManager();
    const emittedEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const busQuotes: number[] = [];
    const unsubEv = streamMgr.onStreamEvent((ev) => emittedEvents.push({ type: ev.type, payload: ev.payload }));
    const unsubBus = liveMarketBus.subscribeQuote('EXNESS:FOREX:XAUUSD', (q) => busQuotes.push(q.lastPrice));

    const started = await streamMgr.startStream({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '1m',
      pollIntervalMs: 60_000,
      fetchFn: chartFetch as unknown as typeof fetch,
    });
    expect(started).toBe(true);

    // Wait for initial poll tick
    await waitFor(() => {
      expect(busQuotes.length).toBeGreaterThanOrEqual(1);
    });
    expect(busQuotes[0]).toBe(2651.5);
    expect(emittedEvents.some((e) => e.type === 'live_quote_update')).toBe(true);
    expect(emittedEvents.some((e) => e.type === 'live_candle_update')).toBe(true);

    // Same 1m bucket updates high/low/close; next 1m bucket rolls over and emits completedCandle!
    const sameBucket = streamMgr.ingestLiveSpotTick('EXNESS:FOREX:XAUUSD', '1m', {
      price: 2653.25,
      bid: 2653.15,
      ask: 2653.35,
      timestampMs: 1730000120000,
    });
    expect(sameBucket?.candle?.high).toBe(2653.25);
    expect(sameBucket?.completed).toBeUndefined();

    const nextBucket = streamMgr.ingestLiveSpotTick('EXNESS:FOREX:XAUUSD', '1m', {
      price: 2654.0,
      bid: 2653.9,
      ask: 2654.1,
      timestampMs: 1730000175000, // next minute bucket
    });
    expect(nextBucket?.completed?.isComplete).toBe(true);
    expect(nextBucket?.completed?.high).toBe(2653.25);
    expect(nextBucket?.candle?.open).toBe(2654.0);
    expect(nextBucket?.candle?.isComplete).toBe(false);

    // Tick chart (`2T`) live aggregation via cTrader live spot ticks
    const tick1 = streamMgr.ingestLiveSpotTick('EXNESS:FOREX:XAUUSD', '2T', { price: 2655.0, timestampMs: 1730000200000 });
    const tick2 = streamMgr.ingestLiveSpotTick('EXNESS:FOREX:XAUUSD', '2T', { price: 2656.5, timestampMs: 1730000201000 });
    expect(tick1?.candle?.close).toBe(2655.0);
    expect(tick2?.completed?.isComplete).toBe(true);
    expect(tick2?.completed?.high).toBe(2656.5);

    streamMgr.stopStream('EXNESS:FOREX:XAUUSD');
    expect(streamMgr.isStreaming('EXNESS:FOREX:XAUUSD')).toBe(false);
    unsubEv();
    unsubBus();
  });

  it('Chart Stream Deep Audit Regressions: quote dedupe, single D1 decrypt, async startStream race, multi-owner leases, anti-price-fighting, and changePercent preservation', async () => {
    invalidateCTraderChartFeedCache();
    clearCTraderSymbolCache();

    // 1. Worker single D1 decrypt + concurrent spot quote deduplication + 1s micro-cache
    const baseDb = createCTraderMockDb();
    let d1SelectCount = 0;
    const countedDb: D1DatabaseLike = {
      prepare(query: string) {
        if (query.includes('SELECT status, verified, encrypted_payload')) {
          d1SelectCount += 1;
        }
        return baseDb.db.prepare(query);
      },
      batch: baseDb.db.batch.bind(baseDb.db),
    };
    const env: WorkerEnv = {
      DB: countedDb,
      JWT_SECRET: 'test-jwt-secret-ctrader-audit2-2026',
      VAULT_MASTER_KEY: 'test-vault-key-ctrader-audit2-2026',
      CTRADER_CLIENT_ID: 'app_cid_audit2',
      CTRADER_CLIENT_SECRET: 'app_csec_audit2',
    };
    const { factory, connectedHosts } = createScriptedCTraderTransportFactory();
    const mockFetch = vi.fn(async () => new Response('{}', { status: 200 }));

    await connectCTraderAccount(
      env,
      'user_audit2',
      'https://insiderview-cloud-sync.workers.dev',
      { accessToken: 'tok_audit2', preferredEnvironment: 'demo', connectionPurpose: 'both' },
      mockFetch,
      factory,
    );

    d1SelectCount = 0;
    const socketsBefore = connectedHosts.length;
    const [q1, q2] = await Promise.all([
      fetchPersonalCTraderQuoteIfEnabled(env, 'user_audit2', 'XAUUSD', mockFetch, factory),
      fetchPersonalCTraderQuoteIfEnabled(env, 'user_audit2', 'XAUUSD', mockFetch, factory),
    ]);
    expect(q1?.price).toBe(2651.33);
    expect(q2?.price).toBe(2651.33);
    // 2 calls -> 2 outer D1 checks (NOT 4!) and ONLY 1 TLS socket opened due to in-flight deduplication!
    expect(d1SelectCount).toBe(2);
    expect(connectedHosts.length - socketsBefore).toBe(1);

    // Immediate 3rd call hits 1s micro-cache -> 0 extra TLS sockets!
    const q3 = await fetchPersonalCTraderQuoteIfEnabled(env, 'user_audit2', 'XAUUSD', mockFetch, factory);
    expect(q3?.price).toBe(2651.33);
    expect(connectedHosts.length - socketsBefore).toBe(1);

    // 2. Async startStream() race: stopStream() called BEFORE /api/ctrader/status resolves must cancel startup!
    const baseSyncState = sharedCloudSyncClient.getState();
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...baseSyncState,
      serverUrl: 'https://insiderview-cloud-sync.workers.dev',
      token: 'jwt_audit2_tok',
      refreshToken: null,
    });

    let resolveSlowStatus!: (resp: Response) => void;
    const slowStatusFetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveSlowStatus = resolve;
        }),
    );

    const mgr = new CTraderChartStreamManager();
    const startPromise = mgr.startStream({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '5m',
      ownerId: 'pane-1',
      fetchFn: slowStatusFetch as unknown as typeof fetch,
    });
    // User switches symbol immediately while status fetch is still pending
    mgr.stopStream('EXNESS:FOREX:EURUSD', '5m');
    resolveSlowStatus(
      new Response(
        JSON.stringify({
          ok: true,
          status: {
            connected: true,
            verified: true,
            appOAuthConfigured: true,
            authSource: 'app_oauth',
            connectionPurpose: 'both',
            maskedLabel: 'IC Markets DEMO',
            environment: 'demo',
            selectedAccountId: 1001,
            selectedAccount: {
              ctidTraderAccountId: 1001,
              isLive: false,
              traderLogin: 5000123,
              brokerTitleShort: 'IC Markets',
              depositCurrency: 'USD',
            },
            accounts: [],
            tokenExpiresAtMs: Date.now() + 86_400_000,
            connectedAtMs: Date.now(),
            updatedAtMs: Date.now(),
          },
        }),
        { status: 200 },
      ),
    );
    expect(await startPromise).toBe(false);
    expect(mgr.isStreaming('EXNESS:FOREX:EURUSD', '5m')).toBe(false);

    // 3. Multi-owner lease ref-counting: releasing pane-2 keeps pane-1 alive; releasing pane-1 stops stream
    const fastFetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith('/api/ctrader/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: {
              connected: true,
              verified: true,
              appOAuthConfigured: true,
              authSource: 'app_oauth',
              connectionPurpose: 'both',
              maskedLabel: 'IC Markets DEMO',
              environment: 'demo',
              selectedAccountId: 1001,
              selectedAccount: {
                ctidTraderAccountId: 1001,
                isLive: false,
                traderLogin: 5000123,
                brokerTitleShort: 'IC Markets',
                depositCurrency: 'USD',
              },
              accounts: [],
              tokenExpiresAtMs: Date.now() + 86_400_000,
              connectedAtMs: Date.now(),
              updatedAtMs: Date.now(),
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          quote: {
            ok: true,
            provider: 'CTRADER',
            symbol: 'EURUSD',
            symbolId: 1,
            price: 1.0842,
            bid: 1.08415,
            ask: 1.08425,
            spread: 0.0001,
            digits: 5,
            changePercent: null,
            updatedAtMs: 1730000105000,
            environment: 'demo',
          },
        }),
        { status: 200 },
      );
    });

    expect(
      await mgr.startStream({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '5m',
        ownerId: 'pane-1',
        pollIntervalMs: 60_000,
        fetchFn: fastFetch as unknown as typeof fetch,
      }),
    ).toBe(true);
    expect(
      await mgr.startStream({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '5m',
        ownerId: 'pane-2',
        pollIntervalMs: 60_000,
        fetchFn: fastFetch as unknown as typeof fetch,
      }),
    ).toBe(true);
    expect(mgr.releaseOwner('pane-2')).toEqual([]);
    expect(mgr.isStreaming('EXNESS:FOREX:EURUSD', '5m')).toBe(true);
    expect(mgr.releaseOwner('pane-1')).toEqual(['EXNESS:FOREX:EURUSD::5m']);
    expect(mgr.isStreaming('EXNESS:FOREX:EURUSD', '5m')).toBe(false);

    // 4. Preserves existing changeAbs/changePercent on liveMarketBus AND sets skipTickFallback + busPublished flags
    liveMarketBus.publishQuote({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      lastPrice: 1.27,
      changeAbs: 0.0045,
      changePercent: 0.36,
      volume: 100,
      isPartial: false,
      updatedAtMs: 1730000000000,
    });
    const evs: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const unsub = mgr.onStreamEvent((ev) => evs.push({ type: ev.type, payload: ev.payload }));
    const res = mgr.ingestLiveSpotTick('EXNESS:FOREX:GBPUSD', '5T', {
      price: 1.271,
      bid: 1.2709,
      ask: 1.2711,
      timestampMs: 1730000100000,
    });
    expect(res?.quote.changeAbs).toBe(0.0045);
    expect(res?.quote.changePercent).toBe(0.36);
    const quoteEv = evs.find((e) => e.type === 'live_quote_update');
    expect(quoteEv?.payload.busPublished).toBe(true);
    expect(quoteEv?.payload.skipTickFallback).toBe(true);
    unsub();

    // 5. Anti-price-fighting: backendClient.subscribeStream does NOT also start competing bridge stream when cTrader is active!
    const origInsiderview = window.insiderview;
    const bridgeSubscribeSpy = vi.fn(async () => ({ status: 'SUBSCRIBED', streamState: 'CONNECTED' }));
    const bridgeUnsubSpy = vi.fn(async () => ({ status: 'UNSUBSCRIBED' }));
    (window as unknown as { insiderview?: unknown }).insiderview = {
      ...(origInsiderview || {}),
      stream: {
        subscribe: bridgeSubscribeSpy,
        unsubscribe: bridgeUnsubSpy,
        releaseOwner: vi.fn(async () => ({ status: 'RELEASED', releasedKeys: [] })),
        getLeases: vi.fn(async () => ({ activeLeasesCount: 0, leases: [] })),
      },
    };
    const origGlobalFetch = globalThis.fetch;
    globalThis.fetch = fastFetch as unknown as typeof fetch;
    try {
      invalidateCTraderChartFeedCache();
      const subResp = await backendClient.subscribeStream({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '15m',
        ownerId: 'primary-chart',
      });
      expect(subResp.source).toBe('ctrader');
      expect(subResp.streamState).toBe('CONNECTED');
      expect(bridgeSubscribeSpy).not.toHaveBeenCalled();

      await backendClient.unsubscribeStream({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        timeframe: '15m',
        ownerId: 'primary-chart',
      });
    } finally {
      globalThis.fetch = origGlobalFetch;
      (window as unknown as { insiderview?: unknown }).insiderview = origInsiderview;
      mgr.stopAll();
    }
  });
});
