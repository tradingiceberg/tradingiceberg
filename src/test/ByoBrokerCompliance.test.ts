import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signJwt } from '../../cloudflare/worker/src/auth';
import { permanentlyDeleteUserAccount } from '../../cloudflare/worker/src/accountCompliance';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import {
  fetchCloudFootprintArchive,
  fetchCloudWhaleArchive,
  pushCloudFootprintArchive,
  pushCloudWhaleArchive,
} from '../services/cloudTickArchiveClient';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import { BinanceRestAdapter } from '../../electron/feeds/binance-rest-adapter';
import { BinanceWsStreamEngine } from '../../electron/feeds/binance-ws-stream';
import { CoinDcxRestAdapter } from '../../electron/feeds/coindcx-rest-adapter';
import { MarketFeedManager } from '../../electron/feeds/market-feed-manager';
import type { StorageEngine } from '../../electron/storage/storage-engine';
import { ExnessRestAdapter } from '../../electron/feeds/exness-rest-adapter';
import { FyersRestAdapter } from '../../electron/feeds/fyers-rest-adapter';
import { LiveQuotesService } from '../../electron/feeds/live-quotes-service';
import { CoinDcxWsStreamEngine } from '../../electron/feeds/multi-broker-ws-stream';
import { MultiVenueWideBookService } from '../../electron/feeds/multi-venue-wide-book';
import { NseScannerService } from '../../electron/feeds/nse-scanner-service';
import { OptionChainService } from '../../electron/feeds/option-chain-service';
import { fetchElectronEconomicNews } from '../../electron/economic-news-feed';
import {
  BYO_BROKER_REQUIRED_CODE,
  classifyMarketFeedFamily,
  getAuthorizedExchangePills,
  getConnectedDataBrokerChips,
  getPrimaryConnectedBrokerShortNameForFamily,
  hasAnyConnectedDataBroker,
  isInstrumentAuthorizedForData,
  pickPreferredAuthorizedInstrument,
  setCatalogByoEnforcementForTests,
  setDesktopBrokerAuthSnapshot,
} from '../services/byoFeedPolicy';
import { sharedCloudBrokerSyncManager } from '../services/trading/cloudBrokerSyncManager';
import {
  ensureAuthorizedInstrumentForConnectedBroker,
  enterSimulationMode,
  exitSimulationMode,
  markUserSelectedDesktopInstrument,
  resetSimulationAutoStartState,
} from '../services/simulationModeController';
import { useAppStore } from '../store/useAppStore';
import { applyMergedCloudSnapshotToDesktopStore } from '../components/settings/CloudSyncModal';
import { fetchMultiVenueWideBook } from '../services/multiVenueDepthClient';
import {
  MOBILE_DEFAULT_SYMBOLS,
  fetchMobileOhlcCandles,
  fetchWatchlistLiveQuotes,
  subscribeMobileLiveCandle,
} from '../mobile/mobileMarketFeed';
import { createWebBridge } from '../web/installWebBridge';

function createFullMockD1(): D1DatabaseLike {
  const sqlite = new DatabaseSync(':memory:');
  const migDir = path.resolve(process.cwd(), 'cloudflare/worker/migrations');
  const files = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    sqlite.exec(fs.readFileSync(path.join(migDir, file), 'utf8'));
  }

  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = sqlite.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      return colName ? ((row[colName] as T) ?? null) : (row as T);
    },
    async all<T = Record<string, unknown>>() {
      const rows = sqlite.prepare(sql).all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      sqlite.prepare(sql).run(...(bound as never[]));
      return { success: true };
    },
  });

  return {
    prepare: (sql) => wrapStmt(sql),
    async batch<T = unknown>(stmts: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of stmts) out.push((await s.run()) as T);
      return out;
    },
  };
}

class TrackingWs {
  public static openedUrls: string[] = [];
  public readyState = 0;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  constructor(public readonly url: string) {
    TrackingWs.openedUrls.push(url);
  }
  public send(_data: string): void {}
  public close(): void {
    this.readyState = 3;
  }
}

describe('Strict BYO-Broker + User-Entered API Key Commercial Compliance (Option 1)', () => {
  afterEach(() => {
    TrackingWs.openedUrls = [];
    setDesktopBrokerAuthSnapshot({
      fyers: false,
      coindcx: false,
      binance: false,
      mt5Local: false,
      exnessGateway: false,
    });
    vi.restoreAllMocks();
  });

  it('Worker: retires all shared public proxy routes (410), blocks unauthenticated data (401), enforces BYO on authenticated callers (403), and isolates tick archives per user', async () => {
    const db = createFullMockD1();
    const jwtSecret = 'byo-compliance-jwt-secret-2026-min-32-chars';
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: jwtSecret,
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
      ADMIN_USER_EMAILS: 'alice@byo.test,bob@byo.test',
    };

    const userAJwt = await signJwt(
      { sub: 'user_alice', email: 'alice@byo.test', name: 'Alice', iss: 'insiderview-cloud' },
      jwtSecret,
    );
    const userBJwt = await signJwt(
      { sub: 'user_bob', email: 'bob@byo.test', name: 'Bob', iss: 'insiderview-cloud' },
      jwtSecret,
    );

    const upstreamSpy = vi.fn(async () => new Response('{}', { status: 200 }));

    // 1. All retired shared/central endpoints return 410 Gone with BYO_BROKER_REQUIRED
    for (const p of [
      '/api/market/symbols',
      '/api/market/instruments',
      '/api/market/buffer-stats',
      '/api/market/deep-book?symbol=BTCUSDT',
      '/api/market/depth?symbol=NIFTY',
      '/api/market/stream?symbol=BTCUSDT',
      '/api/fyers/status',
      '/api/fyers/oauth/start',
      '/api/options/chain?underlying=NIFTY',
      '/api/scanner/nse-movers',
      '/api/scanner/sector-rotation',
      '/api/scanner/economic-news',
      '/api/scanner/orderflow',
    ]) {
      const res = await handleWorkerRequest(new Request(`https://api.test${p}`), env, upstreamSpy);
      expect(res.status, p).toBe(410);
      const body = (await res.json()) as { ok: boolean; code: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe(BYO_BROKER_REQUIRED_CODE);
    }

    // 2. Unauthenticated market/cot/coindcx/archive routes fail closed with 401
    for (const p of [
      '/api/market/candles?provider=BINANCE_SPOT&symbol=BTCUSDT&timeframe=15m',
      '/api/market/quote?provider=EXNESS_API&symbol=EURUSD',
      '/api/market/tickers?provider=BINANCE_SPOT',
      '/api/scanner/cot-report',
      '/api/coindcx/instrument?pair=B-BTC_USDT',
      '/api/archive/whales?instrumentId=BINANCE_SPOT:BTCUSDT',
      '/api/archive/footprint?instrumentId=BINANCE_SPOT:BTCUSDT&timeframe=5m',
    ]) {
      const res = await handleWorkerRequest(new Request(`https://api.test${p}`), env, upstreamSpy);
      expect(res.status, p).toBe(401);
    }

    // 3. Authenticated user WITHOUT connected personal broker gets 403 BYO_BROKER_REQUIRED (zero upstream calls)
    const authCandlesRes = await handleWorkerRequest(
      new Request('https://api.test/api/market/candles?provider=BINANCE_SPOT&symbol=BTCUSDT&timeframe=15m', {
        headers: { Authorization: `Bearer ${userAJwt}` },
      }),
      env,
      upstreamSpy,
    );
    expect(authCandlesRes.status).toBe(403);
    expect(((await authCandlesRes.json()) as { code: string }).code).toBe(BYO_BROKER_REQUIRED_CODE);

    const authQuoteRes = await handleWorkerRequest(
      new Request('https://api.test/api/market/quote?provider=EXNESS_API&symbol=EURUSD', {
        headers: { Authorization: `Bearer ${userAJwt}` },
      }),
      env,
      upstreamSpy,
    );
    expect(authQuoteRes.status).toBe(403);
    expect(upstreamSpy).not.toHaveBeenCalled();

    // 4. Per-user tick archive isolation: Alice's whale print is readable by Alice ONLY, NEVER by Bob!
    const tsMs = Date.now() - 60_000;
    const postRes = await handleWorkerRequest(
      new Request('https://api.test/api/archive/whales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAJwt}` },
        body: JSON.stringify({
          events: [
            {
              eventId: 'alice_whale_1',
              instrumentId: 'BINANCE_SPOT:BTCUSDT',
              symbol: 'BTCUSDT',
              provider: 'BINANCE_SPOT',
              timestampMs: tsMs,
              price: 95000,
              qty: 10,
              notionalValue: 950_000,
              side: 'BUY',
            },
          ],
        }),
      }),
      env,
      upstreamSpy,
    );
    expect(postRes.status).toBe(200);

    const aliceRead = await handleWorkerRequest(
      new Request('https://api.test/api/archive/whales?instrumentId=BINANCE_SPOT:BTCUSDT', {
        headers: { Authorization: `Bearer ${userAJwt}` },
      }),
      env,
      upstreamSpy,
    );
    const aliceJson = (await aliceRead.json()) as { events: Array<{ eventId: string; instrumentId: string }> };
    expect(aliceJson.events).toHaveLength(1);
    expect(aliceJson.events[0].eventId).toBe('alice_whale_1');
    expect(aliceJson.events[0].instrumentId).toBe('BINANCE_SPOT:BTCUSDT');

    const bobRead = await handleWorkerRequest(
      new Request('https://api.test/api/archive/whales?instrumentId=BINANCE_SPOT:BTCUSDT', {
        headers: { Authorization: `Bearer ${userBJwt}` },
      }),
      env,
      upstreamSpy,
    );
    const bobJson = (await bobRead.json()) as { events: unknown[] };
    expect(bobJson.events).toHaveLength(0);

    // 5. P0 NSE/BSE/MCX/Forex/MT5/SIM strict cloud archive exclusion (zero Indian/Forex/SIM ticks in D1!)
    for (const disallowedInst of [
      'FYERS:NSE:NIFTY50-INDEX',
      'ZERODHA:NSE:BANKNIFTY',
      'DHAN:MCX:CRUDEOIL',
      'NSE:RELIANCE',
      'EXNESS:XAUUSD',
      'MT5:EURUSD',
      'SIM:BTCUSDT',
    ]) {
      const getWhaleRes = await handleWorkerRequest(
        new Request(`https://api.test/api/archive/whales?instrumentId=${encodeURIComponent(disallowedInst)}`, {
          headers: { Authorization: `Bearer ${userAJwt}` },
        }),
        env,
        upstreamSpy,
      );
      expect(getWhaleRes.status, `GET whales ${disallowedInst}`).toBe(403);
      expect(getWhaleRes.headers.get('Cache-Control')).toContain('no-store');
      expect(((await getWhaleRes.json()) as { code?: string }).code).toBe('ARCHIVE_INSTRUMENT_NOT_ALLOWED');

      const getFpRes = await handleWorkerRequest(
        new Request(
          `https://api.test/api/archive/footprint?instrumentId=${encodeURIComponent(disallowedInst)}&timeframe=1m`,
          { headers: { Authorization: `Bearer ${userAJwt}` } },
        ),
        env,
        upstreamSpy,
      );
      expect(getFpRes.status, `GET footprint ${disallowedInst}`).toBe(403);
      expect(((await getFpRes.json()) as { code?: string }).code).toBe('ARCHIVE_INSTRUMENT_NOT_ALLOWED');

      const postWhaleRes = await handleWorkerRequest(
        new Request('https://api.test/api/archive/whales', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAJwt}` },
          body: JSON.stringify({
            events: [
              {
                eventId: `blocked_${disallowedInst}`,
                instrumentId: disallowedInst,
                symbol: 'NIFTY50',
                provider: disallowedInst.split(':')[0],
                timestampMs: tsMs,
                price: 24500,
                qty: 50,
                notionalValue: 1_225_000,
                side: 'BUY',
              },
            ],
          }),
        }),
        env,
        upstreamSpy,
      );
      expect(postWhaleRes.status, `POST whales ${disallowedInst}`).toBe(403);
      expect(((await postWhaleRes.json()) as { code?: string }).code).toBe('ARCHIVE_INSTRUMENT_NOT_ALLOWED');
    }

    // 6. P0 Anti-DoS payload size cap (413) & strict canonical timeframe validation (400)
    const oversizedRes = await handleWorkerRequest(
      new Request('https://api.test/api/archive/whales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAJwt}` },
        body: JSON.stringify({ events: [], pad: 'x'.repeat(50 * 1024) }),
      }),
      env,
      upstreamSpy,
    );
    expect(oversizedRes.status).toBe(413);
    expect(((await oversizedRes.json()) as { code?: string }).code).toBe('PAYLOAD_TOO_LARGE');

    const badTfRes = await handleWorkerRequest(
      new Request('https://api.test/api/archive/footprint?instrumentId=BINANCE_SPOT:BTCUSDT&timeframe=7m', {
        headers: { Authorization: `Bearer ${userAJwt}` },
      }),
      env,
      upstreamSpy,
    );
    expect(badTfRes.status).toBe(400);

    // 7. Client archive helper short-circuits NSE/Forex/SIM with ZERO outbound network calls
    const clientFetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    expect(
      await fetchCloudWhaleArchive({
        instrumentId: 'FYERS:NSE:NIFTY50-INDEX',
        token: userAJwt,
        fetchFn: clientFetchSpy as unknown as typeof fetch,
        allowInTest: true,
      }),
    ).toEqual([]);
    expect(
      await fetchCloudFootprintArchive({
        instrumentId: 'ZERODHA:NSE:BANKNIFTY',
        timeframe: '1m',
        token: userAJwt,
        fetchFn: clientFetchSpy as unknown as typeof fetch,
        allowInTest: true,
      }),
    ).toEqual({ tickSize: 0.01, candles: [] });
    expect(
      await pushCloudWhaleArchive(
        [
          {
            eventId: 'nse_local_only',
            instrumentId: 'NSE:NIFTY50',
            symbol: 'NIFTY50',
            provider: 'FYERS',
            timestampMs: tsMs,
            price: 24500,
            qty: 50,
            notionalValue: 1_225_000,
            side: 'BUY',
          },
        ],
        { token: userAJwt, fetchFn: clientFetchSpy as unknown as typeof fetch, allowInTest: true },
      ),
    ).toEqual({ ok: false, accepted: 0 });
    expect(
      await pushCloudFootprintArchive(
        [
          {
            instrumentId: 'FYERS:NSE:NIFTY50',
            symbol: 'NIFTY50',
            provider: 'FYERS',
            productType: 'INDEX',
            timeframe: '1m',
            candleOpenMs: tsMs,
            tickSize: 0.05,
            captureStartMs: tsMs,
            lastTradeMs: tsMs,
            totalBidVolume: 10,
            totalAskVolume: 20,
            totalUnclassifiedVolume: 0,
            candleDelta: 10,
            totalVolume: 30,
            tradeCount: 5,
            unclassifiedTradeCount: 0,
            provenance: 'LIVE_EXCHANGE_TRADE_STREAM',
            aggressorClassification: 'EXCHANGE_MAKER_FLAG',
            completenessStatus: 'COMPLETE',
            isComplete: true,
            hasMissingData: false,
            isEstimated: false,
            updatedAtMs: tsMs,
            levels: [
              {
                priceLevel: 24500,
                bidVolume: 10,
                askVolume: 20,
                unclassifiedVolume: 0,
                delta: 10,
                totalVolume: 30,
                tradeCount: 5,
                unclassifiedTradeCount: 0,
              },
            ],
          },
        ],
        { token: userAJwt, fetchFn: clientFetchSpy as unknown as typeof fetch, allowInTest: true },
      ),
    ).toEqual({ ok: true, accepted: 0 });
    expect(clientFetchSpy).not.toHaveBeenCalled();

    // 8. GDPR / Account Deletion compliance: permanentlyDeleteUserAccount purges user's tick archive rows
    await env.DB.prepare(
      `INSERT INTO users (id, email, password_hash, display_name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind('user_alice', 'alice@byo.test', 'hash', 'Alice', tsMs, tsMs)
      .run();
    const delRes = await permanentlyDeleteUserAccount(env, 'user_alice', 'alice@byo.test');
    expect(delRes.ok).toBe(true);
    expect(delRes.deleted).toBe(true);
    expect(delRes.clearedScopes).toContain('cloud_whale_archive');
    expect(delRes.clearedScopes).toContain('cloud_footprint_archive');
    const remainingWhaleRows = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM cloud_whale_archive WHERE instrument_id LIKE ?`,
    )
      .bind('user::user_alice::%')
      .first<{ cnt: number }>();
    expect(Number(remainingWhaleRows?.cnt ?? 0)).toBe(0);

    const aliceAfterDelete = await handleWorkerRequest(
      new Request('https://api.test/api/archive/whales?instrumentId=BINANCE_SPOT:BTCUSDT', {
        headers: { Authorization: `Bearer ${userAJwt}` },
      }),
      env,
      upstreamSpy,
    );
    expect(aliceAfterDelete.status).toBe(401);
  });

  it('Electron Main: all REST adapters, WS engines, scanners, and quote services fail closed with 0 outbound calls until user credentials exist', async () => {
    const fetchSpy = vi.fn(async () => new Response('[]', { status: 200 }));
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      const binance = new BinanceRestAdapter({ fetchFn: fetchSpy as unknown as typeof fetch });
      const coindcx = new CoinDcxRestAdapter({ fetchFn: fetchSpy as unknown as typeof fetch });
      const exness = new ExnessRestAdapter({ fetchFn: fetchSpy as unknown as typeof fetch });
      const fyers = new FyersRestAdapter({ fetchFn: fetchSpy as unknown as typeof fetch });
      const optionsSvc = new OptionChainService({ fetchFn: fetchSpy as unknown as typeof fetch });
      const liveQuotes = new LiveQuotesService();
      const wideBook = new MultiVenueWideBookService({ fetchFn: fetchSpy as unknown as typeof fetch });
      const nseScanner = new NseScannerService();

      expect(binance.hasValidCredentials()).toBe(false);
      expect(coindcx.hasValidCredentials()).toBe(false);
      expect(exness.hasValidCredentials()).toBe(false);
      expect(fyers.hasValidCredentials()).toBe(false);

      expect(await binance.fetchCandles({ instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', timeframe: '1m' })).toEqual([]);
      expect(await coindcx.fetchCandles({ instrumentId: 'COINDCX_SPOT:BTCUSDT', symbol: 'BTCUSDT', timeframe: '1m' })).toEqual([]);
      expect(await exness.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '1m' })).toEqual([]);
      expect(await fyers.fetchInstruments()).toEqual([]);
      expect((await optionsSvc.getOptionChain({ underlying: 'NIFTY', provider: 'NSE' })).status).toBe('UNAVAILABLE');
      expect((await optionsSvc.getOptionChain({ underlying: 'BTC', provider: 'COINDCX' })).status).toBe('UNAVAILABLE');
      expect(await liveQuotes.getBatchQuotes(['BTCUSDT', 'EURUSD', 'NIFTY50'])).toEqual({});
      expect(await wideBook.getWideBook({ instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT' })).toBeNull();
      expect((await nseScanner.getNseMovers({ universe: 'NIFTY' })).status).toBe('UNAVAILABLE');
      expect(await fetchElectronEconomicNews()).toEqual([]);

      // WebSocket engines MUST NOT open any sockets when hasValidCredentials() returns false
      const bnWs = new BinanceWsStreamEngine({
        webSocketCtor: TrackingWs,
        hasValidCredentials: () => false,
        callbacks: {
          onCandleUpdate: () => {},
          onTradeUpdate: () => {},
          onOrderBookUpdate: () => {},
          onOrderBookResyncNeeded: () => {},
        },
      });
      bnWs.syncLeases([
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          productType: 'SPOT',
          timeframe: '1m',
          includeTrades: true,
          includeOrderBook: true,
        },
      ]);

      const cdxWs = new CoinDcxWsStreamEngine({
        webSocketCtor: TrackingWs,
        hasValidCredentials: () => false,
        callbacks: {
          onCandleUpdate: () => {},
          onTradeUpdate: () => {},
          onOrderBookUpdate: () => {},
        },
      });
      cdxWs.syncLeases([
        {
          instrumentId: 'COINDCX_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          productType: 'SPOT',
          providerPair: 'B-BTC_USDT',
          timeframe: '1m',
          includeTrades: true,
          includeOrderBook: true,
        },
      ]);

      expect(TrackingWs.openedUrls).toHaveLength(0);
      expect(fetchSpy).not.toHaveBeenCalled();

      bnWs.stop();
      cdxWs.stop();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('Frontend / Web / Mobile: policy, WebBridge, Mobile feed, and CSP headers enforce zero unauthenticated feeds', async () => {
    // 1. Policy classification & default locked state
    expect(hasAnyConnectedDataBroker()).toBe(false);
    expect(classifyMarketFeedFamily('NSE_OPT:RELIANCE:29DEC2026:1400:CE', 'RELIANCE', 'NSE')).toBe('INDIAN');
    expect(classifyMarketFeedFamily('EXNESS:FOREX:EURUSD', 'EURUSD', 'EXNESS_API')).toBe('FOREX');
    expect(classifyMarketFeedFamily('COINDCX_FUTURES:BTCUSDT', 'BTCUSDT', 'COINDCX')).toBe('COINDCX');
    expect(isInstrumentAuthorizedForData('BINANCE_SPOT:BTCUSDT', 'BTCUSDT', 'BINANCE')).toBe(false);

    // 2. WebBridge, Mobile feed, and WideBook make 0 network / WebSocket calls when disconnected
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const origWs = globalThis.WebSocket;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = TrackingWs;
    try {
      const bridge = createWebBridge();
      const webCandles = await bridge.candles.get({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        limit: 50,
      });
      expect(webCandles.candles).toHaveLength(0);
      expect(await fetchMultiVenueWideBook({ instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', allowInTest: true })).toBeNull();

      const btc = MOBILE_DEFAULT_SYMBOLS[0];
      expect((await fetchMobileOhlcCandles(btc, '15m', 'https://api.test', 50, fetchSpy as unknown as typeof fetch)).candles).toEqual([]);
      expect(await fetchWatchlistLiveQuotes([btc], 'https://api.test', fetchSpy as unknown as typeof fetch)).toEqual({});
      const unsub = subscribeMobileLiveCandle(btc, '15m', 'https://api.test', () => null, () => {});
      unsub();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(TrackingWs.openedUrls).toHaveLength(0);
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
    }

    // 3. CSP headers in Electron & Web exclude retired unauthenticated public scraper domains
    const electronSec = fs.readFileSync(path.resolve(process.cwd(), 'electron/security.ts'), 'utf8');
    expect(electronSec).not.toContain('data-stream.binance.vision');
    expect(electronSec).not.toContain('fstream.binance.com');
    expect(electronSec).not.toContain('stream.binance.com');

    const webHeaders = fs.readFileSync(path.resolve(process.cwd(), 'public/_headers'), 'utf8');
    expect(webHeaders).not.toContain('data-api.binance.vision');
    expect(webHeaders).not.toContain('data-stream.binance.vision');
    expect(webHeaders).not.toContain('forex-data-feed.swissquote.com');
    expect(webHeaders).not.toContain('api.exchange.coinbase.com');
    expect(webHeaders).not.toContain('api.kraken.com');
    expect(webHeaders).not.toContain('www.okx.com');
    expect(webHeaders).not.toContain('api-pub.bitfinex.com');
    expect(webHeaders).not.toContain('public.coindcx.com');
  });

  it('Desktop MarketFeedManager fails closed on pre-existing DuckDB cache and stream status when unauthorized', async () => {
    const pushedStatusEvents: Array<Record<string, unknown>> = [];
    const pushedQuoteEvents: Array<Record<string, unknown>> = [];
    const storageGetCandlesSpy = vi.fn(async () => ({
      candles: [
        {
          instrumentId: 'EXNESS:FOREX:AUDUSD',
          symbol: 'AUDUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '4h',
          openTimeMs: Date.now() - 3_600_000,
          open: 0.65012,
          high: 0.65066,
          low: 0.64994,
          close: 0.65060,
          volume: 9264.75,
          isComplete: false,
          source: 'dukascopy_ecn',
          updatedAtMs: Date.now(),
        },
      ],
      source: 'duckdb' as const,
    }));
    const storageGetTimeSalesSpy = vi.fn(async () => ({
      ticks: [
        {
          instrumentId: 'EXNESS:FOREX:AUDUSD',
          symbol: 'AUDUSD',
          provider: 'EXNESS_API',
          tradeId: 't-old-1',
          timestampMs: Date.now(),
          price: 0.65060,
          qty: 1,
          quoteValue: 0.6506,
          side: 'BUY' as const,
          isBuyerMaker: false,
        },
      ],
      source: 'duckdb' as const,
    }));

    const fakeStorage = {
      isStarted: () => true,
      hotCache: {
        getRecentCandles: () => null,
        getQuote: () => null,
        setQuote: () => {},
      },
      appStore: {
        listInstruments: () => [],
        upsertInstrumentsBatch: () => {},
        pruneProviderInstruments: () => {},
        countInstruments: () => 0,
      },
      getCandles: storageGetCandlesSpy,
      getTimeSales: storageGetTimeSalesSpy,
      ingestCandles: () => {},
      ingestTimeSales: () => {},
    } as unknown as StorageEngine;

    const fakeBatcher = {
      setBeforeFlushHook: () => {},
      pushStreamStatusChanged: (e: Record<string, unknown>) => pushedStatusEvents.push(e),
      pushQuoteUpdate: (q: Record<string, unknown>) => pushedQuoteEvents.push(q),
    };

    const mgr = new MarketFeedManager({
      storage: fakeStorage,
      adapters: [
        new BinanceRestAdapter(),
        new CoinDcxRestAdapter(),
        new ExnessRestAdapter(),
        new FyersRestAdapter(),
      ],
      liveBatcher: fakeBatcher as never,
      enableAutoPoll: true,
      enableWebSocket: false,
    });

    try {
      // 1. Pre-existing DuckDB candles for AUDUSD must NOT leak when Exness adapter has no credentials
      const candleRes = await mgr.getCandles({
        instrumentId: 'EXNESS:FOREX:AUDUSD',
        symbol: 'AUDUSD',
        timeframe: '4h',
        limit: 500,
      });
      expect(candleRes.candles).toEqual([]);
      expect(candleRes.count).toBe(0);
      expect(candleRes.source).toBe('BYO_BROKER_REQUIRED');
      expect(candleRes.hasMoreBefore).toBe(false);
      expect(storageGetCandlesSpy).not.toHaveBeenCalled();
      expect(pushedQuoteEvents).toHaveLength(0);

      // 2. subscribe() must return DISCONNECTED (never false CONNECTED / LIVE REST)
      const subRes = mgr.subscribe({
        instrumentId: 'EXNESS:FOREX:AUDUSD',
        symbol: 'AUDUSD',
        timeframe: '4h',
        ownerId: 'primary-chart',
      });
      expect(subRes.streamState).toBe('DISCONNECTED');
      expect(subRes.mode).toBe('byo_broker_required');
      expect(pushedStatusEvents[pushedStatusEvents.length - 1]?.state).toBe('DISCONNECTED');

      // 3. getStreamStatus() reports DISCONNECTED when zero adapters have credentials
      const st = mgr.getStreamStatus();
      expect(st.state).toBe('DISCONNECTED');
      expect(st.connected).toBe(false);
      expect(st.transport).toBe('NONE');

      // 4. Time & Sales and OrderBook also fail closed without reading stale DuckDB ticks
      const tapeRes = await mgr.getTimeSales({
        instrumentId: 'EXNESS:FOREX:AUDUSD',
        symbol: 'AUDUSD',
        limit: 50,
      });
      expect(tapeRes.available).toBe(false);
      expect(tapeRes.trades).toEqual([]);
      expect(storageGetTimeSalesSpy).not.toHaveBeenCalled();

      const bookRes = await mgr.getOrderBook({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        depth: 50,
      });
      expect(bookRes.status).toBe('UNAVAILABLE');
      expect(bookRes.bids).toEqual([]);
      expect(bookRes.asks).toEqual([]);
    } finally {
      mgr.stop();
    }
  });

  it('auto-switches fresh/cross-device charts from unauthorized default or SIM:* directly to the connected broker script', () => {
    resetSimulationAutoStartState();
    try {
      // 1. Disconnected -> resolver returns null (honest fail-closed)
      expect(pickPreferredAuthorizedInstrument(MOBILE_DEFAULT_SYMBOLS)).toBeNull();

      // 2. Exness/Forex connected on another device -> Mobile catalog auto-picks Exness flagship (XAUUSD)
      //    and prioritizes cloud-synced script (BTCUSD) over generic flagship when present
      setDesktopBrokerAuthSnapshot({ exnessGateway: true });
      const autoExness = pickPreferredAuthorizedInstrument(MOBILE_DEFAULT_SYMBOLS);
      expect(autoExness?.id).toBe('EXNESS:FOREX:XAUUSD');

      const syncedExness = pickPreferredAuthorizedInstrument(MOBILE_DEFAULT_SYMBOLS, {
        preferredInstrumentIds: ['EXNESS:FOREX:BTCUSD'],
      });
      expect(syncedExness?.id).toBe('EXNESS:FOREX:BTCUSD');

      // 3. Indian broker connected -> picks NIFTY 50 from Mobile default catalog immediately
      setDesktopBrokerAuthSnapshot({ exnessGateway: false, fyers: true });
      const autoIndian = pickPreferredAuthorizedInstrument(MOBILE_DEFAULT_SYMBOLS);
      expect(autoIndian?.id).toBe('FYERS:INDEX:NIFTY50');

      // 4. CoinDCX connected -> picks CoinDCX BTCUSDT even when synced ID uses Desktop `COINDCX:FUTURES:` format
      setDesktopBrokerAuthSnapshot({ fyers: false, coindcx: true });
      const syncedCdx = pickPreferredAuthorizedInstrument(MOBILE_DEFAULT_SYMBOLS, {
        preferredInstrumentIds: ['COINDCX:FUTURES:ETHUSDT'],
      });
      expect(syncedCdx?.id).toBe('COINDCX_FUTURES:ETHUSDT');

      // 5. Desktop/Web store: fresh install on BINANCE:SPOT:BTCUSDT + Exness connected -> auto-switches to Exness
      setDesktopBrokerAuthSnapshot({ coindcx: false, exnessGateway: true });
      const store = useAppStore.getState();
      const origInstruments = store.instruments;
      const testInstruments = [
        ...origInstruments.filter((i) => !i.id.startsWith('EXNESS:FOREX:BTCUSD') && !i.id.startsWith('EXNESS:FOREX:XAUUSD')),
        {
          id: 'EXNESS:FOREX:XAUUSD',
          symbol: 'XAUUSD',
          displayName: 'Gold / US Dollar',
          assetCategory: 'FOREX' as const,
          baseCurrency: 'XAU',
          quoteCurrency: 'USD',
          dataProvider: 'EXNESS_API' as const,
          productType: 'FOREX' as const,
          pipSize: 0.01,
          pricePrecision: 2,
          quantityPrecision: 2,
          isActive: true,
          feedStatus: 'CONNECTED' as const,
        },
        {
          id: 'EXNESS:FOREX:BTCUSD',
          symbol: 'BTCUSD',
          displayName: 'Bitcoin / US Dollar (Crypto CFD)',
          assetCategory: 'FOREX' as const,
          baseCurrency: 'BTC',
          quoteCurrency: 'USD',
          dataProvider: 'EXNESS_API' as const,
          productType: 'FOREX' as const,
          pipSize: 0.01,
          pricePrecision: 2,
          quantityPrecision: 2,
          isActive: true,
          feedStatus: 'CONNECTED' as const,
        },
      ];
      useAppStore.setState({
        instruments: testInstruments,
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
      });
      expect(ensureAuthorizedInstrumentForConnectedBroker()).toBe(true);
      expect(useAppStore.getState().selectedInstrumentId).toBe('EXNESS:FOREX:XAUUSD');

      // 6. Cloud sync pulls Device A's active script (`EXNESS:FOREX:BTCUSD`) -> upgrades Device B from auto-default
      applyMergedCloudSnapshotToDesktopStore({
        drawings: useAppStore.getState().drawings,
        indicators: useAppStore.getState().indicators,
        alerts: useAppStore.getState().alerts,
        watchlists: useAppStore.getState().watchlists,
        preferences: {
          selectedInstrumentId: 'EXNESS:FOREX:BTCUSD',
          selectedSymbol: 'BTCUSD',
          activeTimeframe: '15m',
          activeChartType: 'candlestick',
          updatedAtMs: Date.now(),
        },
      });
      expect(useAppStore.getState().selectedInstrumentId).toBe('EXNESS:FOREX:BTCUSD');

      // 7. Once user manually selects a valid chart, remote preferences must NOT hijack it
      markUserSelectedDesktopInstrument();
      applyMergedCloudSnapshotToDesktopStore({
        drawings: useAppStore.getState().drawings,
        indicators: useAppStore.getState().indicators,
        alerts: useAppStore.getState().alerts,
        watchlists: useAppStore.getState().watchlists,
        preferences: {
          selectedInstrumentId: 'EXNESS:FOREX:XAUUSD',
          selectedSymbol: 'XAUUSD',
          activeTimeframe: '15m',
          activeChartType: 'candlestick',
          updatedAtMs: Date.now() + 5000,
        },
      });
      expect(useAppStore.getState().selectedInstrumentId).toBe('EXNESS:FOREX:BTCUSD');

      // 8. Exiting auto-started Simulation Mode when Exness connects switches straight off SIM:* to Exness
      setCatalogByoEnforcementForTests('enforced');
      setDesktopBrokerAuthSnapshot({ exnessGateway: false });
      enterSimulationMode({ autoStarted: true });
      expect(useAppStore.getState().selectedInstrumentId.startsWith('SIM:')).toBe(true);
      setDesktopBrokerAuthSnapshot({ exnessGateway: true });
      exitSimulationMode();
      expect(useAppStore.getState().selectedInstrumentId.startsWith('EXNESS:')).toBe(true);
    } finally {
      setCatalogByoEnforcementForTests(null);
      exitSimulationMode();
      resetSimulationAutoStartState();
      setDesktopBrokerAuthSnapshot({
        fyers: false,
        coindcx: false,
        binance: false,
        mt5Local: false,
        exnessGateway: false,
      });
    }
  });

  it('exposes 180+ NSE/BSE symbols in MOBILE_DEFAULT_SYMBOLS and resolves exact connected broker chips & short names', () => {
    const indianSyms = MOBILE_DEFAULT_SYMBOLS.filter(
      (s) => s.provider === 'FYERS' || s.provider === 'NSE',
    );
    expect(indianSyms.length).toBeGreaterThanOrEqual(180);
    expect(indianSyms.some((s) => s.id === 'FYERS:INDEX:NIFTY50')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:INDEX:NIFTYBANK')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:INDEX:FINNIFTY')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:INDEX:SENSEX')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:INDEX:BANKEX')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:STOCK:RELIANCE')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:STOCK:SBIN')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:STOCK:TATAMOTORS')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:STOCK:ADANIENT')).toBe(true);
    expect(indianSyms.some((s) => s.id === 'FYERS:STOCK:TRENT')).toBe(true);

    // Connected broker name helpers for Mobile Watchlist header
    setDesktopBrokerAuthSnapshot({ fyers: true, mt5Local: true, binance: true });
    try {
      expect(getPrimaryConnectedBrokerShortNameForFamily('INDIAN')).toBe('FYERS');
      expect(getPrimaryConnectedBrokerShortNameForFamily('FOREX')).toBe('MT5');
      const chips = getConnectedDataBrokerChips();
      expect(chips.map((c) => c.name)).toEqual(expect.arrayContaining(['FYERS', 'MT5', 'Binance']));
    } finally {
      setDesktopBrokerAuthSnapshot({
        fyers: false,
        coindcx: false,
        binance: false,
        mt5Local: false,
        exnessGateway: false,
      });
    }
  });

  it('keeps BOTH FYERS and Dhan (and Exness + MT5) visible in getAuthorizedExchangePills when multiple brokers in the same family are connected', () => {
    setCatalogByoEnforcementForTests('enforced');
    const snapSpy = vi.spyOn(sharedCloudBrokerSyncManager, 'getSnapshot').mockReturnValue({
      fetchedAtMs: Date.now(),
      indian: [
        { brokerId: 'fyers', name: 'FYERS', connected: true, verified: true, isPrimary: true, clientLabel: 'HQL***00' },
        { brokerId: 'dhan', name: 'Dhan', connected: true, verified: true, isPrimary: false, clientLabel: '100***02' },
      ],
      exnessApi: { connected: true, label: 'Exness' },
      mt5: { connected: true, accountLabel: 'MT5' },
      ctrader: { connected: false },
      coindcx: { connected: false },
      binance: { connected: false },
      delta: { connected: false },
      brokerPurposes: {},
      activeDataBrokers: { indian: 'fyers', forex: 'exness_api' },
    } as unknown as ReturnType<typeof sharedCloudBrokerSyncManager.getSnapshot>);

    try {
      const pills = getAuthorizedExchangePills();
      expect(pills[0]).toMatchObject({ id: 'ALL', label: 'All Connected' });
      expect(pills.some((p) => p.id === 'FYERS' && p.brokerId === 'fyers' && p.label === 'FYERS (NSE & BSE)')).toBe(true);
      expect(pills.some((p) => p.id === 'FYERS' && p.brokerId === 'dhan' && p.label === 'Dhan (NSE & BSE)')).toBe(true);
      expect(pills.some((p) => p.id === 'EXNESS_API' && p.brokerId === 'exness')).toBe(true);
      expect(pills.some((p) => p.id === 'EXNESS_API' && p.brokerId === 'mt5')).toBe(true);
    } finally {
      snapSpy.mockRestore();
      setCatalogByoEnforcementForTests(null);
    }
  });

  it('Worker /api/brokers/option-chain enforces 401/403 BYO gate and serves live NSE Option Chain from user personal FYERS & Dhan vaults', async () => {
    const db = createFullMockD1();
    const jwtSecret = 'byo-option-chain-jwt-secret-2026-min-32-chars';
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: jwtSecret,
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
      ADMIN_USER_EMAILS: 'opt@byo.test',
    };
    const userJwt = await signJwt(
      { sub: 'user_opt_1', email: 'opt@byo.test', name: 'OptUser', iss: 'insiderview-cloud' },
      jwtSecret,
    );
    const upstreamSpy = vi.fn(async () => new Response('{}', { status: 200 }));

    // 1. Unauthenticated -> 401
    const unauthRes = await handleWorkerRequest(
      new Request('https://api.test/api/brokers/option-chain?underlying=NIFTY&provider=NSE'),
      env,
      upstreamSpy,
    );
    expect(unauthRes.status).toBe(401);
    expect(upstreamSpy).not.toHaveBeenCalled();

    // 2. Authenticated without any Indian broker connected -> 403 BYO_BROKER_REQUIRED (zero upstream calls)
    const noBrokerRes = await handleWorkerRequest(
      new Request('https://api.test/api/brokers/option-chain?underlying=NIFTY&provider=NSE', {
        headers: { Authorization: `Bearer ${userJwt}` },
      }),
      env,
      upstreamSpy,
    );
    expect(noBrokerRes.status).toBe(403);
    expect(noBrokerRes.headers.get('Cache-Control')).toContain('no-store');
    expect(((await noBrokerRes.json()) as { code?: string }).code).toBe(BYO_BROKER_REQUIRED_CODE);
    expect(upstreamSpy).not.toHaveBeenCalled();

    // 3. Connect personal FYERS broker -> /api/brokers/option-chain serves live NSE · FYERS snapshot
    const nowMs = Date.now();
    await db
      .prepare(
        `INSERT INTO users (id, email, password_hash, display_name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind('user_opt_1', 'opt@byo.test', 'hash', 'OptUser', nowMs, nowMs)
      .run();
    const { encryptBrokerCredentials, ensureUserBrokersSchema } = await import(
      '../../cloudflare/worker/src/userBrokers'
    );
    await ensureUserBrokersSchema(db);
    const fyersEnc = await encryptBrokerCredentials(
      env,
      'user_opt_1',
      { brokerId: 'fyers', apiKey: 'APP123-100', accessToken: 'personal-fyers-jwt' },
      'fyers',
    );
    await db
      .prepare(
        `INSERT INTO user_broker_connections (user_id, broker_id, status, is_primary, connect_mode, client_label, encrypted_payload, connected_at_ms, updated_at_ms)
         VALUES (?, 'fyers', 'connected', 1, 'manual', 'FY***01', ?, ?, ?)`,
      )
      .bind('user_opt_1', fyersEnc, nowMs, nowMs)
      .run();

    const fyersFetchSpy = vi.fn(async (input: string) => {
      expect(input).toContain('api-t1.fyers.in/data/options-chain-v3');
      expect(input).toContain('NSE%3ANIFTY50-INDEX');
      return new Response(
        JSON.stringify({
          s: 'ok',
          code: 200,
          data: {
            expiryData: [{ date: '15-01-2027', expiry: '1800000000', expiry_flag: 'W' }],
            optionsChain: [
              { strike_price: -1, ltp: 24520.5, ltpchp: 0.42 },
              {
                symbol: 'NSE:NIFTY2711524500CE',
                strike_price: 24500,
                option_type: 'CE',
                ltp: 165.4,
                bid: 165.0,
                ask: 165.8,
                iv: 13.5,
                oi: 4200000,
                oich: 250000,
                oichp: 6.33,
                volume: 1500000,
              },
              {
                symbol: 'NSE:NIFTY2711524500PE',
                strike_price: 24500,
                option_type: 'PE',
                ltp: 142.2,
                bid: 141.9,
                ask: 142.5,
                iv: 14.1,
                oi: 5100000,
                oich: 320000,
                oichp: 6.69,
                volume: 1800000,
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const fyersRes = await handleWorkerRequest(
      new Request('https://api.test/api/brokers/option-chain?underlying=NIFTY&provider=NSE', {
        headers: { Authorization: `Bearer ${userJwt}` },
      }),
      env,
      fyersFetchSpy,
    );
    expect(fyersRes.status).toBe(200);
    expect(fyersRes.headers.get('Cache-Control')).toContain('no-store');
    const fyersJson = (await fyersRes.json()) as {
      ok: boolean;
      status: string;
      exchange: string;
      spotPrice: number;
      strikes: Array<{ strike: number; call: { ltp: number; oi: number }; put: { ltp: number; oi: number } }>;
      availableExpiries: string[];
    };
    expect(fyersJson.ok).toBe(true);
    expect(fyersJson.status).toBe('LIVE');
    expect(fyersJson.exchange).toBe('NSE · FYERS');
    expect(fyersJson.spotPrice).toBe(24520.5);
    expect(fyersJson.availableExpiries).toEqual(['15-01-2027']);
    expect(fyersJson.strikes).toHaveLength(1);
    expect(fyersJson.strikes[0].strike).toBe(24500);
    expect(fyersJson.strikes[0].call.ltp).toBe(165.4);
    expect(fyersJson.strikes[0].put.oi).toBe(5100000);

    // 4. Failover from expired FYERS to connected DhanHQ v2 -> serves live NSE · DHAN snapshot
    const dhanEnc = await encryptBrokerCredentials(
      env,
      'user_opt_1',
      { brokerId: 'dhan', clientId: '11009988', accessToken: 'personal-dhan-jwt' },
      'dhan',
    );
    await db
      .prepare(
        `INSERT INTO user_broker_connections (user_id, broker_id, status, is_primary, connect_mode, client_label, encrypted_payload, connected_at_ms, updated_at_ms)
         VALUES (?, 'dhan', 'connected', 0, 'manual', '11***88', ?, ?, ?)`,
      )
      .bind('user_opt_1', dhanEnc, Date.now(), Date.now())
      .run();

    const failoverFetchSpy = vi.fn(async (input: string) => {
      if (input.includes('fyers.in')) {
        return new Response(JSON.stringify({ s: 'error', code: -16, message: 'token expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (input.includes('dhan.co/v2/optionchain/expirylist')) {
        return new Response(JSON.stringify({ status: 'success', data: ['2027-01-21'] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (input.includes('dhan.co/v2/optionchain')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              last_price: 28170.25,
              oc: {
                '28200.000000': {
                  ce: {
                    last_price: 195.5,
                    top_bid_price: 195.0,
                    top_ask_price: 196.0,
                    implied_volatility: 14.8,
                    oi: 950000,
                    previous_oi: 900000,
                    volume: 420000,
                    greeks: { delta: 0.49, gamma: 0.0008, theta: -15.2, vega: 11.4 },
                  },
                  pe: {
                    last_price: 210.0,
                    top_bid_price: 209.5,
                    top_ask_price: 210.5,
                    implied_volatility: 15.3,
                    oi: 1120000,
                    previous_oi: 1050000,
                    volume: 510000,
                    greeks: { delta: -0.51, gamma: 0.0008, theta: -14.9, vega: 11.2 },
                  },
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const dhanRes = await handleWorkerRequest(
      new Request('https://api.test/api/brokers/option-chain?underlying=FINNIFTY&provider=NSE', {
        headers: { Authorization: `Bearer ${userJwt}` },
      }),
      env,
      failoverFetchSpy,
    );
    expect(dhanRes.status).toBe(200);
    const dhanJson = (await dhanRes.json()) as {
      ok: boolean;
      status: string;
      exchange: string;
      spotPrice: number;
      strikes: Array<{ strike: number; call: { delta: number }; put: { oi: number } }>;
    };
    expect(dhanJson.ok).toBe(true);
    expect(dhanJson.status).toBe('LIVE');
    expect(dhanJson.exchange).toBe('NSE · DHAN');
    expect(dhanJson.spotPrice).toBe(28170.25);
    expect(dhanJson.strikes).toHaveLength(1);
    expect(dhanJson.strikes[0].strike).toBe(28200);
    expect(dhanJson.strikes[0].call.delta).toBe(0.49);
    expect(dhanJson.strikes[0].put.oi).toBe(1120000);
  });
});
