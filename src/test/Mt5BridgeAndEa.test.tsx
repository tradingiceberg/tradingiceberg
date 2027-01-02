import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLiveBrokerExecutionOverrideForTests } from '../config/featureFlags';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  escapeMql5StringLiteral,
  generateMt5BridgeEaSource,
  getMt5WebRequestWhitelistUrl,
  MT5_DEFAULT_LOCAL_URL,
} from '../services/mt5/mt5EaGenerator';
import { Mt5LocalBridgeServer } from '../../electron/brokers/mt5-local-bridge';
import {
  disconnectMt5CloudBridge,
  dispatchMt5CloudCommand,
  fetchMt5CloudSnapshot,
  fetchPersonalMt5CandlesIfEnabled,
  fetchPersonalMt5QuoteIfEnabled,
  getMt5CloudStatus,
  handleMt5EaAck,
  handleMt5EaHeartbeat,
  setupMt5CloudBridge,
  updateMt5CloudPurpose,
} from '../../cloudflare/worker/src/mt5Bridge';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  invalidateMt5ChartFeedCache,
  isMt5EligibleInstrument,
  Mt5ChartStreamManager,
} from '../services/mt5/mt5ChartStream';
import {
  getBrokerStatusBadge,
  getUnifiedBrokerById,
} from '../services/trading/brokerCatalog';
import { Mt5BridgePanel } from '../components/layout/Mt5BridgePanel';
import { MobileBrokerHubModal } from '../mobile/MobileBrokerHubModal';
import { saveBrokerPurpose } from '../services/trading/brokerConnectionPurpose';

/**
 * Lightweight in-memory D1Database mock supporting user_broker_connections,
 * mt5_bridge_state, and mt5_bridge_commands SQL statements for Worker unit testing.
 */
function createMt5MockDb() {
  const userBrokers = new Map<string, Record<string, unknown>>();
  const mt5State = new Map<string, Record<string, unknown>>();
  const mt5Commands = new Map<string, Record<string, unknown>>();

  const db = {
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) {
        out.push(await s.run());
      }
      return out;
    },
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, ' ').trim();
      const execute = (args: unknown[]) => ({
        async run() {
          if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX')) {
            return { success: true };
          }
          if (q.includes('INSERT INTO user_broker_connections')) {
            const [user_id, broker_id, masked_label, encrypted_payload, last_verified_at_ms, updated_at_ms] = args;
            userBrokers.set(`${user_id}::${broker_id}`, {
              user_id,
              broker_id,
              status: 'connected',
              is_primary: 0,
              masked_label,
              encrypted_payload,
              last_verified_at_ms,
              updated_at_ms,
            });
            return { success: true };
          }
          if (q.includes('DELETE FROM user_broker_connections')) {
            userBrokers.delete(`${args[0]}::${args[1]}`);
            return { success: true };
          }
          if (q.includes('INSERT INTO mt5_bridge_state')) {
            const [user_id, token_hash, connection_purpose, watch_symbols_json, updated_at_ms] = args;
            const prev = mt5State.get(String(user_id)) || {};
            mt5State.set(String(user_id), {
              ...prev,
              user_id,
              token_hash,
              connection_purpose,
              watch_symbols_json,
              heartbeat_count: Number(prev.heartbeat_count || 0),
              updated_at_ms,
            });
            return { success: true };
          }
          if (q.includes('UPDATE mt5_bridge_state SET connection_purpose = ?')) {
            const [purpose, updated_at_ms, user_id] = args;
            const row = mt5State.get(String(user_id));
            if (row) {
              row.connection_purpose = purpose;
              row.updated_at_ms = updated_at_ms;
            }
            return { success: true };
          }
          if (q.includes('UPDATE mt5_bridge_state SET ea_version = ?')) {
            const [ea_version, last_heartbeat_ms, account_json, quotes_json, positions_json, orders_json, updated_at_ms, user_id] = args;
            const row = mt5State.get(String(user_id));
            if (row) {
              row.ea_version = ea_version;
              row.last_heartbeat_ms = last_heartbeat_ms;
              row.heartbeat_count = Number(row.heartbeat_count || 0) + 1;
              row.account_json = account_json;
              row.quotes_json = quotes_json;
              row.positions_json = positions_json;
              row.orders_json = orders_json;
              row.updated_at_ms = updated_at_ms;
            }
            return { success: true };
          }
          if (q.includes('UPDATE mt5_bridge_state SET quotes_json = ?')) {
            const [quotes_json, updated_at_ms, user_id] = args;
            const row = mt5State.get(String(user_id));
            if (row) {
              row.quotes_json = quotes_json;
              row.updated_at_ms = updated_at_ms;
            }
            return { success: true };
          }
          if (q.includes('UPDATE mt5_bridge_state SET watch_symbols_json = ?')) {
            const [watch_symbols_json, updated_at_ms, user_id] = args;
            const row = mt5State.get(String(user_id));
            if (row) {
              row.watch_symbols_json = watch_symbols_json;
              row.updated_at_ms = updated_at_ms;
            }
            return { success: true };
          }
          if (q.includes('DELETE FROM mt5_bridge_state')) {
            mt5State.delete(String(args[0]));
            return { success: true };
          }
          if (q.includes('INSERT INTO mt5_bridge_commands')) {
            const [id, user_id, action, payload_json, created_at_ms, updated_at_ms] = args;
            mt5Commands.set(String(id), {
              id,
              user_id,
              action,
              payload_json,
              status: 'pending',
              result_json: null,
              created_at_ms,
              updated_at_ms,
            });
            return { success: true };
          }
          if (q.includes("UPDATE mt5_bridge_commands SET status = 'dispatched'")) {
            const [updated_at_ms, id, user_id] = args;
            const row = mt5Commands.get(String(id));
            if (row && row.user_id === user_id && row.status === 'pending') {
              row.status = 'dispatched';
              row.updated_at_ms = updated_at_ms;
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }
          if (q.includes('UPDATE mt5_bridge_commands SET status = ?, result_json = ?')) {
            const [status, result_json, updated_at_ms, id, user_id] = args;
            const row = mt5Commands.get(String(id));
            if (row && row.user_id === user_id) {
              row.status = status;
              row.result_json = result_json;
              row.updated_at_ms = updated_at_ms;
            }
            return { success: true };
          }
          if (q.includes('DELETE FROM mt5_bridge_commands WHERE user_id = ? AND created_at_ms < ?')) {
            const [user_id, cutoff] = args;
            for (const [k, row] of mt5Commands.entries()) {
              if (row.user_id === user_id && Number(row.created_at_ms) < Number(cutoff)) {
                mt5Commands.delete(k);
              }
            }
            return { success: true };
          }
          if (q.includes('DELETE FROM mt5_bridge_commands WHERE user_id = ?')) {
            const user_id = args[0];
            for (const [k, row] of mt5Commands.entries()) {
              if (row.user_id === user_id) mt5Commands.delete(k);
            }
            return { success: true };
          }
          return { success: true };
        },
        async first<T>() {
          if (q.includes('FROM mt5_bridge_state WHERE user_id = ?')) {
            return (mt5State.get(String(args[0])) as T | undefined) ?? null;
          }
          if (q.includes('FROM mt5_bridge_state WHERE token_hash = ?')) {
            const target = String(args[0]);
            for (const row of mt5State.values()) {
              if (row.token_hash === target) return row as T;
            }
            return null;
          }
          if (q.includes('FROM user_broker_connections WHERE user_id = ? AND broker_id = ?')) {
            return (userBrokers.get(`${args[0]}::${args[1]}`) as T | undefined) ?? null;
          }
          if (q.includes('FROM mt5_bridge_commands WHERE id = ? AND user_id = ?')) {
            const row = mt5Commands.get(String(args[0]));
            return row && row.user_id === args[1] ? (row as T) : null;
          }
          return null;
        },
        async all<T>() {
          if (q.includes("FROM mt5_bridge_commands WHERE user_id = ? AND status = 'pending'")) {
            const user_id = args[0];
            const rows = Array.from(mt5Commands.values())
              .filter((r) => r.user_id === user_id && r.status === 'pending')
              .sort((a, b) => Number(a.created_at_ms) - Number(b.created_at_ms));
            return { results: rows as T[] };
          }
          return { results: [] as T[] };
        },
      });
      return {
        bind: (...args: unknown[]) => execute(args),
        run: () => execute([]).run(),
        first: <T,>() => execute([]).first<T>(),
        all: <T,>() => execute([]).all<T>(),
      };
    },
  } as unknown as D1DatabaseLike;

  return { db, userBrokers, mt5State, mt5Commands };
}

const MOBILE_PALETTE = {
  bg: '#060917',
  surface: '#090D1F',
  surfaceAlt: '#10162E',
  inputBg: '#070B1C',
  border: '#1B2342',
  borderStrong: '#28335C',
  text: '#BAC5E2',
  textStrong: '#E5ECFF',
  muted: '#7C89AC',
  accent: '#3B82F6',
  accentSoft: 'rgba(59, 130, 246, 0.22)',
  accentText: '#60A5FA',
  green: '#36D6B8',
  red: '#F87185',
  legendBg: 'rgba(6, 9, 23, 0.90)',
};

describe('MetaTrader 5 (MT5) Zero-DLL EA + Local HTTP Bridge + Cloud Relay', () => {
  let activeLocalBridge: Mt5LocalBridgeServer | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    invalidateMt5ChartFeedCache();
    if (typeof window !== 'undefined' && typeof window.localStorage?.clear === 'function') {
      window.localStorage.clear();
    }
  });

  afterEach(async () => {
    if (activeLocalBridge) {
      await activeLocalBridge.stop();
      activeLocalBridge = null;
    }
  });

  it('generates a safe, zero-DLL pre-filled MQL5 Expert Advisor and keeps repo .mq5 file synced', () => {
    // Escaping prevents MQL5 injection via quotes/newlines
    expect(escapeMql5StringLiteral('tok"123\n;Alert("pwn");')).toBe('tok\\"123;Alert(\\"pwn\\");');
    expect(getMt5WebRequestWhitelistUrl('https://worker.example.com/api/mt5')).toBe(
      'https://worker.example.com',
    );
    expect(getMt5WebRequestWhitelistUrl(MT5_DEFAULT_LOCAL_URL)).toBe('http://127.0.0.1:41939');

    const src = generateMt5BridgeEaSource({
      bridgeUrl: 'https://insiderview-cloud-sync.insiderview-app.workers.dev/api/mt5/',
      bridgeToken: 'ivmt5c_secret_token_abc123',
      mode: 'cloud',
      symbolSuffix: 'm',
      maxLotSize: 2.5,
      allowLiveOrders: false,
    });

    expect(src).toContain('#include <Trade\\Trade.mqh>');
    expect(src).toContain('input string InpBridgeUrl       = "https://insiderview-cloud-sync.insiderview-app.workers.dev/api/mt5";');
    expect(src).toContain('input string InpBridgeToken     = "ivmt5c_secret_token_abc123";');
    expect(src).toContain('input bool   InpAllowLiveOrders = false;');
    expect(src).toContain('input double InpMaxLotSize      = 2.50;');
    expect(src).toContain('input string InpSymbolSuffix    = "m";');
    expect(src).toContain('SYMBOL_FILLING_FOK');
    expect(src).toContain('SYMBOL_FILLING_IOC');
    expect(src).toContain('CopyRates(');
    expect(src).toContain('WebRequest(');
    // Deep Audit v1.1.0 invariants: UTC offset conversion, O(1) symbol cache, endTimeMs pagination, SL/TP preservation, Cloud OnTick throttle
    expect(src).toContain('RefreshServerUtcOffsetSec()');
    expect(src).toContain('ServerSecToUtcMs(');
    expect(src).toContain('g_symCacheKey');
    expect(src).toContain('endTimeUtcMs');
    expect(src).toContain('JsonHasKey(cmdJson, "stopLoss")');
    expect(src).toContain('if(InpPollIntervalMs >= 500) return;');
    expect(src).toContain('g_ackChainDepth');
    expect(src).toContain('if(limit > 2000) limit = 2000;');
    // Strictly zero DLL imports and zero MQL5-invalid `const string &` input params
    expect(src).not.toMatch(/#import\s+["'][^"']+\.dll["']/i);
    expect(src).not.toMatch(/const\s+string\s*&/);

    const repoMq5Path = path.resolve(process.cwd(), 'mt5', 'TradingIceberg_MT5_Bridge.mq5');
    expect(fs.existsSync(repoMq5Path)).toBe(true);
    const repoMq5 = fs.readFileSync(repoMq5Path, 'utf8');
    expect(repoMq5).toContain('#include <Trade\\Trade.mqh>');
    expect(repoMq5).toContain('RefreshServerUtcOffsetSec()');
    expect(repoMq5).toContain('WebRequest("POST"');
    expect(repoMq5).not.toMatch(/const\s+string\s*&/);
  });

  it('runs real 127.0.0.1 Local MT5 HTTP Bridge: enforces auth, ingests EA heartbeats, executes order/candle/SLTP/close round-trips, and enforces 403 READ_ONLY_DATA_MODE', async () => {
    const token = 'ivmt5_test_local_token_9988776655443322';
    activeLocalBridge = new Mt5LocalBridgeServer({
      token,
      allowLiveOrders: true,
      commandTimeoutMs: 4000,
    });
    const st = await activeLocalBridge.start(0);
    expect(st.running).toBe(true);
    expect(st.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const base = st.baseUrl!;

    // 1. Unauthorized requests must fail with 401; Cross-Origin browser requests must fail with 403
    const unauth = await fetch(`${base}/health`);
    expect(unauth.status).toBe(401);
    const wrongTok = await fetch(`${base}/health`, {
      headers: { Authorization: 'Bearer wrong_token_0000' },
    });
    expect(wrongTok.status).toBe(401);
    const crossOrigin = await fetch(`${base}/health`, {
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://evil.example' },
    });
    expect(crossOrigin.status).toBe(403);

    const authHeaders = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    // 2. EA sends initial heartbeat with account, live XAUUSD quote, position & pending order
    const hbRes = await fetch(`${base}/ea/heartbeat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        eaVersion: '1.0.0',
        account: {
          login: '20495811',
          server: 'Exness-MT5Real7',
          broker: 'Exness',
          name: 'Pro Trader',
          currency: 'USD',
          balance: 10500.25,
          equity: 10612.8,
          margin: 210,
          freeMargin: 10402.8,
          marginLevel: 5053.7,
          profit: 112.55,
          leverage: 500,
          tradeMode: 'REAL',
          tradeAllowed: true,
        },
        quotes: [
          {
            symbol: 'XAUUSD',
            brokerSymbol: 'XAUUSDm',
            bid: 2650.2,
            ask: 2650.44,
            mid: 2650.32,
            spread: 0.24,
            digits: 2,
            timeMs: Date.now(),
          },
        ],
        positions: [
          {
            ticket: '880011',
            symbol: 'XAUUSD',
            brokerSymbol: 'XAUUSDm',
            side: 'BUY',
            volume: 0.1,
            openPrice: 2642.0,
            currentPrice: 2650.2,
            stopLoss: 2630.0,
            takeProfit: 2680.0,
            profit: 82.0,
            swap: -0.5,
            openTimeMs: Date.now() - 60_000,
          },
        ],
        orders: [
          {
            ticket: '880022',
            symbol: 'EURUSD',
            brokerSymbol: 'EURUSDm',
            side: 'BUY',
            orderType: 'LIMIT',
            volume: 0.2,
            price: 1.045,
            createdAtMs: Date.now() - 30_000,
          },
        ],
      }),
    });
    expect(hbRes.status).toBe(200);
    const hbJson = (await hbRes.json()) as { ok: boolean; commands: unknown[] };
    expect(hbJson.ok).toBe(true);
    expect(hbJson.commands).toEqual([]);

    // 3. BrokerExecutionManager-compatible REST endpoints return live MT5 state
    const accRes = await fetch(`${base}/account`, { headers: authHeaders });
    expect(accRes.status).toBe(200);
    const accJson = (await accRes.json()) as { balance: number; equity: number; server: string };
    expect(accJson.balance).toBeCloseTo(10500.25, 2);
    expect(accJson.server).toBe('Exness-MT5Real7');

    const quoteRes = await fetch(`${base}/quote?symbol=XAUUSD`, { headers: authHeaders });
    expect(quoteRes.status).toBe(200);
    const quoteJson = (await quoteRes.json()) as { ok: boolean; quote: { mid: number; brokerSymbol: string } };
    expect(quoteJson.ok).toBe(true);
    expect(quoteJson.quote.mid).toBeCloseTo(2650.32, 2);
    expect(quoteJson.quote.brokerSymbol).toBe('XAUUSDm');

    // 4. Full async order round-trip: POST /orders -> EA polls /ea/heartbeat -> EA posts /ea/ack
    const orderPromise = fetch(`${base}/orders`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        symbol: 'XAUUSD',
        side: 'BUY',
        orderType: 'MARKET',
        qty: 0.05,
        stopLoss: 2635,
        takeProfit: 2685,
        client_order_id: 'iv_test_1',
      }),
    });

    // Wait briefly for command to enqueue, then simulate EA heartbeat + ack
    await new Promise((r) => setTimeout(r, 30));
    const pollRes = await fetch(`${base}/ea/heartbeat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ eaVersion: '1.0.0' }),
    });
    const pollJson = (await pollRes.json()) as {
      commands: Array<{ id: string; action: string; symbol: string; qty: number }>;
    };
    expect(pollJson.commands.length).toBe(1);
    expect(pollJson.commands[0].action).toBe('PLACE_ORDER');
    expect(pollJson.commands[0].symbol).toBe('XAUUSD');
    expect(pollJson.commands[0].qty).toBe(0.05);

    const ackRes = await fetch(`${base}/ea/ack`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        commandId: pollJson.commands[0].id,
        ok: true,
        retcode: 10009,
        ticket: '991204',
        deal: '991205',
        price: 2650.44,
        message: 'Request executed',
      }),
    });
    expect(ackRes.status).toBe(200);

    const orderRes = await orderPromise;
    expect(orderRes.status).toBe(200);
    const orderJson = (await orderRes.json()) as { ok: boolean; id: string; price: number };
    expect(orderJson.ok).toBe(true);
    expect(orderJson.id).toBe('991204');
    expect(orderJson.price).toBeCloseTo(2650.44, 2);

    // 4b. Duplicate client_order_id within 5s returns idempotent deduplicated result without double-firing EA
    const dupOrderRes = await fetch(`${base}/orders`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        symbol: 'XAUUSD',
        side: 'BUY',
        orderType: 'MARKET',
        qty: 0.05,
        client_order_id: 'iv_test_1',
      }),
    });
    expect(dupOrderRes.status).toBe(200);
    const dupJson = (await dupOrderRes.json()) as { ok: boolean; id: string; deduplicated?: boolean };
    expect(dupJson.deduplicated).toBe(true);
    expect(dupJson.id).toBe('991204');

    // 4c. Partial SL/TP amend omits stopLoss -> command payload must NOT send stopLoss: 0 (preserves existing SL)
    const sltpPromise = fetch(`${base}/positions/880011/sltp`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ takeProfit: 2700 }),
    });
    await new Promise((r) => setTimeout(r, 30));
    const pollSltp = (await (
      await fetch(`${base}/ea/heartbeat`, { method: 'POST', headers: authHeaders, body: '{}' })
    ).json()) as { commands: Array<Record<string, unknown>> };
    expect(pollSltp.commands[0]?.action).toBe('MODIFY_POSITION_SLTP');
    expect('stopLoss' in pollSltp.commands[0]).toBe(false);
    expect(pollSltp.commands[0]?.takeProfit).toBe(2700);
    await fetch(`${base}/ea/ack`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ commandId: pollSltp.commands[0].id, ok: true, retcode: 10009, message: 'Modified' }),
    });
    expect((await sltpPromise).status).toBe(200);

    // 5. GET /candles round-trip via EA CopyRates with historical endTimeMs pagination
    const candlesPromise = fetch(`${base}/candles?symbol=XAUUSD&timeframe=15m&limit=2&endTimeMs=1735381800000`, {
      headers: authHeaders,
    });
    await new Promise((r) => setTimeout(r, 30));
    const pollCandles = (await (
      await fetch(`${base}/ea/heartbeat`, { method: 'POST', headers: authHeaders, body: '{}' })
    ).json()) as { commands: Array<{ id: string; action: string; endTimeMs?: number }> };
    expect(pollCandles.commands[0]?.action).toBe('GET_CANDLES');
    expect(pollCandles.commands[0]?.endTimeMs).toBe(1735381800000);
    await fetch(`${base}/ea/ack`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        commandId: pollCandles.commands[0].id,
        ok: true,
        retcode: 0,
        symbol: 'XAUUSD',
        digits: 2,
        candles: [
          [1735380000000, 2645, 2651, 2644, 2650, 310],
          [1735380900000, 2650, 2653, 2649, 2652, 205],
        ],
      }),
    });
    const candlesJson = (await (await candlesPromise).json()) as {
      ok: boolean;
      candles: Array<{ openTimeMs: number; close: number; isComplete: boolean }>;
    };
    expect(candlesJson.ok).toBe(true);
    expect(candlesJson.candles).toHaveLength(2);
    expect(candlesJson.candles[0].isComplete).toBe(true);
    expect(candlesJson.candles[1].close).toBe(2652);

    // 6. Data Feed Only mode enforces HTTP 403 READ_ONLY_DATA_MODE on trade mutations
    activeLocalBridge.setAllowLiveOrders(false);
    const blockedOrder = await fetch(`${base}/orders`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY', orderType: 'MARKET', qty: 0.01 }),
    });
    expect(blockedOrder.status).toBe(403);
    const blockedJson = (await blockedOrder.json()) as { code: string };
    expect(blockedJson.code).toBe('READ_ONLY_DATA_MODE');

    const blockedClose = await fetch(`${base}/positions/880011/close`, {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    });
    expect(blockedClose.status).toBe(403);
  });

  it('runs Cloudflare Worker MT5 Cloud Relay: encrypted vault token, EA heartbeat, 403 Data-Only guard, order execution & personal quote routing', async () => {
    const { db, mt5State } = createMt5MockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'mt5-cloud-relay-jwt-secret-2026',
      VAULT_MASTER_KEY: 'mt5-cloud-relay-vmk-2026-dedicated-key',
    };
    const userId = 'user_mt5_1';
    const origin = 'https://insiderview-cloud-sync.insiderview-app.workers.dev';

    // 1. Setup generates token and stores ONLY SHA-256 hash in mt5_bridge_state
    const setupRes = await setupMt5CloudBridge(env, userId, origin, { connectionPurpose: 'data' });
    expect(setupRes.status).toBe(200);
    expect(setupRes.body.ok).toBe(true);
    const bridgeToken = setupRes.body.bridgeToken!;
    expect(bridgeToken).toMatch(/^ivmt5c_[0-9a-f]{48}$/);
    const rawStateRow = mt5State.get(userId)!;
    expect(rawStateRow.token_hash).not.toContain(bridgeToken);

    // 2. EA Heartbeat rejects invalid token and accepts valid token
    const badHb = await handleMt5EaHeartbeat(
      env,
      new Request(`${origin}/api/mt5/ea/heartbeat`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ivmt5c_wrong_token_000000' },
      }),
      {},
    );
    expect(badHb.status).toBe(401);

    const eaReq = () =>
      new Request(`${origin}/api/mt5/ea/heartbeat`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridgeToken}` },
      });

    const goodHb = await handleMt5EaHeartbeat(env, eaReq(), {
      eaVersion: '1.0.0',
      account: {
        login: '551122',
        server: 'ICMarketsSC-MT5',
        broker: 'IC Markets',
        currency: 'USD',
        balance: 5000,
        equity: 5045,
        leverage: 500,
        tradeMode: 'REAL',
        tradeAllowed: true,
      },
      quotes: [
        { symbol: 'EURUSD', brokerSymbol: 'EURUSD', bid: 1.084, ask: 1.0842, mid: 1.0841, digits: 5, timeMs: Date.now() },
      ],
      positions: [
        { ticket: '7701', symbol: 'EURUSD', side: 'BUY', volume: 0.1, openPrice: 1.08, currentPrice: 1.084, profit: 40 },
      ],
    });
    expect(goodHb.status).toBe(200);

    // 3. Status & Snapshot reflect EA Online
    const status = await getMt5CloudStatus(env, userId, origin);
    expect(status.connected).toBe(true);
    expect(status.eaOnline).toBe(true);
    expect(status.account?.server).toBe('ICMarketsSC-MT5');

    const snap = await fetchMt5CloudSnapshot(env, userId);
    expect(snap.body.ok).toBe(true);
    expect(snap.body.positions).toHaveLength(1);

    // 4. Personal market quote works in Data-Only mode, while PLACE_ORDER is strictly blocked (403)
    const personalQ = await fetchPersonalMt5QuoteIfEnabled(env, userId, 'EURUSD');
    expect(personalQ).not.toBeNull();
    expect(Number(personalQ?.price)).toBeCloseTo(1.0841, 4);

    const blocked = await dispatchMt5CloudCommand(env, userId, 'PLACE_ORDER', {
      symbol: 'EURUSD',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 0.1,
    });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('READ_ONLY_DATA_MODE');

    // 5. Switch purpose to 'both' -> execute PLACE_ORDER & simulate EA ack
    const switchRes = await updateMt5CloudPurpose(env, userId, origin, 'both');
    expect(switchRes.status).toBe(200);

    const orderPromise = dispatchMt5CloudCommand(
      env,
      userId,
      'PLACE_ORDER',
      { symbol: 'EURUSD', side: 'BUY', orderType: 'MARKET', qty: 0.1 },
      { waitTimeoutMs: 2500, pollStepMs: 50 },
    );
    await new Promise((r) => setTimeout(r, 60));
    // Two concurrent EA heartbeats must NEVER double-dispatch the same PLACE_ORDER (atomic CAS claim!)
    const [eaPoll1, eaPoll2] = await Promise.all([
      handleMt5EaHeartbeat(env, eaReq(), { eaVersion: '1.1.0' }),
      handleMt5EaHeartbeat(env, eaReq(), { eaVersion: '1.1.0' }),
    ]);
    const dispatched = [
      ...((eaPoll1.body.commands as Array<{ id: string; action: string }>) || []),
      ...((eaPoll2.body.commands as Array<{ id: string; action: string }>) || []),
    ];
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].action).toBe('PLACE_ORDER');

    await handleMt5EaAck(env, eaReq(), {
      commandId: dispatched[0].id,
      ok: true,
      retcode: 10009,
      ticket: '900881',
      price: 1.0842,
      message: 'Done',
    });
    const orderOut = await orderPromise;
    expect(orderOut.status).toBe(200);
    expect(orderOut.body.ok).toBe(true);
    expect(orderOut.body.ticket).toBe('900881');

    // 6. Switch to 'trading' only -> personal chart data hooks return null
    await updateMt5CloudPurpose(env, userId, origin, 'trading');
    expect(await fetchPersonalMt5QuoteIfEnabled(env, userId, 'EURUSD')).toBeNull();
    expect(await fetchPersonalMt5CandlesIfEnabled(env, userId, { symbol: 'EURUSD', timeframe: '15m', limit: 50 })).toBeNull();

    // 7. Disconnect revokes token cleanly
    const disc = await disconnectMt5CloudBridge(env, userId);
    expect(disc.status).toBe(200);
    const revokedHb = await handleMt5EaHeartbeat(env, eaReq(), {});
    expect(revokedHb.status).toBe(401);
  });

  it('streams MT5 ticks into chart candles with multi-owner lease isolation and skips Crypto/NSE symbols', async () => {
    expect(isMt5EligibleInstrument('EXNESS:FOREX:XAUUSD', 'XAUUSD')).toBe(true);
    expect(isMt5EligibleInstrument('MT5:EURUSD', 'EURUSD')).toBe(true);
    expect(isMt5EligibleInstrument('BINANCE:SPOT:BTCUSDT', 'BTCUSDT')).toBe(false);
    expect(isMt5EligibleInstrument('FYERS:NSE:RELIANCE', 'RELIANCE')).toBe(false);

    // Mock Desktop Local MT5 bridge IPC online
    saveBrokerPurpose('mt5', 'both');
    (window as unknown as { insiderview?: Record<string, unknown> }).insiderview = {
      mt5Bridge: {
        getStatus: vi.fn().mockResolvedValue({
          running: true,
          eaOnline: true,
          account: { server: 'Exness-MT5Real7' },
        }),
        getQuote: vi.fn().mockResolvedValue({
          ok: true,
          quote: {
            symbol: 'XAUUSD',
            brokerSymbol: 'XAUUSDm',
            bid: 2660.1,
            ask: 2660.3,
            mid: 2660.2,
            spread: 0.2,
            digits: 2,
            timeMs: Date.now(),
          },
        }),
      },
    };

    const mgr = new Mt5ChartStreamManager();
    const events: Array<{ type: string; source?: unknown }> = [];
    const unsub = mgr.onStreamEvent((evt) => {
      events.push({ type: evt.type, source: evt.payload.source });
    });

    const startedA = await mgr.startStream({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '15m',
      ownerId: 'primary-chart',
      pollIntervalMs: 60_000,
    });
    const startedB = await mgr.startStream({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '15m',
      ownerId: 'secondary-chart',
      pollIntervalMs: 60_000,
    });
    expect(startedA).toBe(true);
    expect(startedB).toBe(true);

    const nowMs = Date.now();
    const bar = mgr.ingestLiveTick('EXNESS:FOREX:XAUUSD', '15m', {
      price: 2661.5,
      bid: 2661.4,
      ask: 2661.6,
      timestampMs: nowMs + 500,
      mode: 'local',
    });
    expect(bar).not.toBeNull();
    expect(bar?.close).toBe(2661.5);
    expect(bar?.source).toBe('mt5_local');
    expect(events.some((e) => e.type === 'live_candle_update' && e.source === 'mt5_local')).toBe(true);

    // Stale out-of-order delayed tick from an older 15m bucket must NOT overwrite the current forming candle
    const staleRes = mgr.ingestLiveTick('EXNESS:FOREX:XAUUSD', '15m', {
      price: 2500.0,
      timestampMs: nowMs - 3_600_000,
      mode: 'local',
    });
    expect(staleRes?.close).toBe(2661.5);

    // Stopping one owner keeps stream alive until all owners release
    mgr.stopStream('EXNESS:FOREX:XAUUSD', '15m', 'primary-chart');
    expect(mgr.isStreaming('EXNESS:FOREX:XAUUSD', '15m')).toBe(true);
    mgr.releaseOwner('secondary-chart');
    expect(mgr.isStreaming('EXNESS:FOREX:XAUUSD', '15m')).toBe(false);

    unsub();
    delete (window as unknown as { insiderview?: Record<string, unknown> }).insiderview;
  });

  it('exposes honest LIVE/DATA badges for MT5 and renders MT5 Bridge Panel across Web & Mobile Hub', () => {
    setLiveBrokerExecutionOverrideForTests(true);
    try {
      const mt5 = getUnifiedBrokerById('mt5')!;
      expect(getBrokerStatusBadge(mt5, 'desktop')).toBe('LIVE');
      expect(getBrokerStatusBadge(mt5, 'web')).toBe('LIVE');
      expect(getBrokerStatusBadge(mt5, 'mobile', { allowCoinDcxRealTrading: true })).toBe('LIVE');
      expect(getBrokerStatusBadge(mt5, 'mobile', { allowCoinDcxRealTrading: false })).toBe('DATA');

      // Web Mt5BridgePanel in Data-Only mode hides Live Trade tab
      const { rerender } = render(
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
          connectionPurpose="data"
          allowLiveExecution={true}
        />,
      );
      expect(screen.getByTestId('mt5-bridge-panel')).toBeInTheDocument();
      expect(screen.getByTestId('mt5-download-ea-btn')).toBeInTheDocument();
      expect(screen.getByTestId('mt5-whitelist-url')).toBeInTheDocument();
      expect(screen.queryByTestId('mt5-subtab-trade')).not.toBeInTheDocument();

      rerender(
        <MobileBrokerHubModal
          open
          palette={MOBILE_PALETTE}
          activeSymbol="XAUUSD"
          activeProvider="EXNESS_API"
          brokerConnections={[]}
          allowCoinDcxRealTrading={true}
          coinDcxLiveStatus={null}
          hapticsEnabled={false}
          onSelectIndianBroker={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByTestId('mobile-hub-badge-mt5')).toHaveTextContent('LIVE');
      fireEvent.click(screen.getByTestId('mobile-hub-broker-card-mt5'));
      expect(screen.getByTestId('mobile-mt5-connect-sheet')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-mt5-purpose-selector')).toBeInTheDocument();
      expect(screen.getByTestId('mt5-bridge-panel')).toBeInTheDocument();
    } finally {
      setLiveBrokerExecutionOverrideForTests(null);
    }
  });
});
