import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageEngine } from '../../electron/storage';
import {
  EXNESS_ALLOWED_SCRIPTS,
  ExnessRestAdapter,
  LiveEventBatcher,
  MarketFeedManager,
  resolveExnessTarget,
  type FeedFetchFn,
  type RendererStreamEvent,
} from '../../electron/feeds';
import { OrderflowEngine } from '../../electron/orderflow';
import {
  EXCHANGE_PILLS,
  filterDiscoveryInstruments,
  formatInstrumentFeedMeta,
  getCategoryTabsForExchange,
} from '../utils/instrument-discovery';
import { getExchangeSpecification } from '../services/trading/ExchangeSpecEngine';
import { formatPipMovement } from '../utils/pip-calculator';
import type { Instrument } from '../types/market';

const EXPECTED_31_SYMBOLS = [
  'BTCUSD',
  'ETHUSD',
  'XAUUSD',
  'XAGUSD',
  'USOIL',
  'EURUSD',
  'GBPUSD',
  'NZDUSD',
  'AUDUSD',
  'EURGBP',
  'EURAUD',
  'GBPAUD',
  'USDCAD',
  'NZDCAD',
  'GBPCAD',
  'EURCAD',
  'AUDCAD',
  'EURJPY',
  'NZDJPY',
  'GBPJPY',
  'USDJPY',
  'CADJPY',
  'CHFJPY',
  'AUDJPY',
  'USDCHF',
  'EURCHF',
  'CADCHF',
  'GBPCHF',
  'AUDCHF',
  'NZDCHF',
  'GBPNZD',
  'EURNZD',
  'AUDNZD',
] as const;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  // Pin deterministic Forex open-market weekday (Wed Dec 9, 2026 14:00 UTC) so live tests never flake on weekends
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 11, 9, 14, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore transient Windows cleanup locks
    }
  }
});

describe('Exness Pure TypeScript HTTP REST Feed — Exact 33 Scripts', () => {
  it('exposes ONLY the exact 33 user-approved scripts with accurate broker precisions', () => {
    expect(EXNESS_ALLOWED_SCRIPTS).toHaveLength(33);
    expect(EXNESS_ALLOWED_SCRIPTS.map((s) => s.symbol)).toEqual([...EXPECTED_31_SYMBOLS]);

    const bySym = new Map(EXNESS_ALLOWED_SCRIPTS.map((s) => [s.symbol, s]));
    expect(bySym.get('BTCUSD')).toMatchObject({ dukascopySymbol: 'BTC/USD', binanceSpotSymbol: 'BTCUSDT', pipSize: 0.01, pricePrecision: 2 });
    expect(bySym.get('XAUUSD')).toMatchObject({ dukascopySymbol: 'XAU/USD', pipSize: 0.01, pricePrecision: 2 });
    expect(bySym.get('XAGUSD')).toMatchObject({ dukascopySymbol: 'XAG/USD', pipSize: 0.001, pricePrecision: 3 });
    expect(bySym.get('USOIL')).toMatchObject({ dukascopySymbol: 'LIGHT.CMD/USD', pipSize: 0.01, pricePrecision: 2 });
    expect(bySym.get('EURUSD')).toMatchObject({ dukascopySymbol: 'EUR/USD', pipSize: 0.0001, pricePrecision: 5 });
    expect(bySym.get('NZDUSD')).toMatchObject({ dukascopySymbol: 'NZD/USD', pipSize: 0.0001, pricePrecision: 5 });
    expect(bySym.get('USDJPY')).toMatchObject({ dukascopySymbol: 'USD/JPY', pipSize: 0.01, pricePrecision: 3 });
    expect(bySym.get('AUDJPY')).toMatchObject({ dukascopySymbol: 'AUD/JPY', swissquotePair: 'AUD/JPY', pipSize: 0.01, pricePrecision: 3 });
    expect(bySym.get('USDCHF')).toMatchObject({ dukascopySymbol: 'USD/CHF', swissquotePair: 'USD/CHF', pipSize: 0.0001, pricePrecision: 5 });
    expect(bySym.get('GBPNZD')).toMatchObject({ dukascopySymbol: 'GBP/NZD', pipSize: 0.0001, pricePrecision: 5 });

    // Verify 10-pip moves compute exact pips (never 10x inflated pipette counts)
    const defaults = new ExnessRestAdapter().getDefaultInstruments() as unknown as Instrument[];
    const eur = defaults.find((i) => i.symbol === 'EURUSD')!;
    const jpy = defaults.find((i) => i.symbol === 'USDJPY')!;
    const btc = defaults.find((i) => i.symbol === 'BTCUSD')!;
    expect(formatPipMovement(0.001, eur).pipsStr).toBe('+10.0 pips');
    expect(formatPipMovement(0.1, jpy).pipsStr).toBe('+10.0 pips');
    expect(formatPipMovement(1.0, btc).pipsStr).toBe('+100.0 pips');
    expect(formatPipMovement(1.0, null, 'BTCUSD', 'EXNESS_API').pipsStr).toBe('+100.0 pips');
  });

  it('normalizes Exness instrument IDs and strips broker suffixes cleanly', () => {
    expect(resolveExnessTarget('EXNESS:FOREX:EURUSD')).toMatchObject({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      provider: 'EXNESS_API',
      productType: 'FOREX',
      symbol: 'EURUSD',
    });
    expect(resolveExnessTarget('EXNESS_API:XAUUSD')).toMatchObject({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
    });
    expect(resolveExnessTarget('XAUUSDm')).toMatchObject({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
    });
  });

  it('seeds exactly 33 Exness scripts into SQLite and prunes any extraneous pre-existing Exness symbols', async () => {
    const dir = makeTempDir('iv-exness-prune-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    // Pre-populate stale / unauthorized Exness symbols in SQLite
    storage.appStore.upsertInstrumentsBatch([
      {
        id: 'EXNESS:STOCK:AAPL',
        symbol: 'AAPL',
        displayName: 'Apple Inc.',
        assetCategory: 'STOCK',
        baseCurrency: 'AAPL',
        quoteCurrency: 'USD',
        dataProvider: 'EXNESS_API',
        productType: 'STOCK',
        providerSymbol: 'AAPL',
        providerPair: 'AAPL',
        marginCurrency: 'USD',
        pipSize: 0.01,
        pricePrecision: 2,
        quantityPrecision: 2,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: new Date().toISOString(),
      },
      {
        id: 'EXNESS:FOREX:USDTRY',
        symbol: 'USDTRY',
        displayName: 'US Dollar / Turkish Lira',
        assetCategory: 'FOREX',
        baseCurrency: 'USD',
        quoteCurrency: 'TRY',
        dataProvider: 'EXNESS_API',
        productType: 'FOREX',
        providerSymbol: 'USDTRY',
        providerPair: 'USDTRY=X',
        marginCurrency: 'USD',
        pipSize: 0.0001,
        pricePrecision: 4,
        quantityPrecision: 2,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: new Date().toISOString(),
      },
    ]);

    const adapter = new ExnessRestAdapter({
      getCredentials: () => ({
        restBaseUrl: 'https://custom-exness.example.com',
        apiKey: 'test-key',
        apiSecret: 'test-secret',
      }),
    });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const listed = manager.listInstruments({ provider: 'EXNESS_API' });
      expect(listed.count).toBe(33);
      expect(listed.instruments.map((i) => i.symbol).sort()).toEqual([...EXPECTED_31_SYMBOLS].sort());
      expect(listed.instruments.some((i) => i.symbol === 'AAPL')).toBe(false);
      expect(listed.instruments.some((i) => i.symbol === 'USDTRY')).toBe(false);

      const refreshed = await manager.refreshInstruments();
      expect(refreshed.refreshed).toBe(true);
      expect(refreshed.count).toBe(33);
    } finally {
      manager.stop();
      await storage.stop();
    }
  });

  it('fails closed without credentials (zero Dukascopy/Swissquote scraping) and supports custom authenticated REST gateway', async () => {
    const requestedUrls: string[] = [];
    const baseHourSec = Math.floor(Date.now() / 14_400_000) * 14_400; // aligned to 4h boundary

    const mockFetch: FeedFetchFn = async (url, init) => {
      requestedUrls.push(url);
      if (url.startsWith('https://custom-exness.example.com/candles')) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers['X-API-KEY']).toBe('test-key');
        expect(headers['X-API-SECRET']).toBe('test-secret');
        return jsonResponse({
          candles: [
            {
              openTimeMs: (baseHourSec - 3600) * 1000,
              open: 3650.1,
              high: 3665.5,
              low: 3648.0,
              close: 3664.7,
              volume: 420,
            },
          ],
        });
      }
      return jsonResponse({ error: 'not found' }, 404);
    };

    // Unauthenticated ExnessRestAdapter makes ZERO public scraping requests
    const unauthAdapter = new ExnessRestAdapter({ fetchFn: mockFetch });
    expect(unauthAdapter.hasValidCredentials()).toBe(false);
    const blocked4h = await unauthAdapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '4h',
      limit: 50,
    });
    expect(blocked4h).toEqual([]);
    expect(requestedUrls).toHaveLength(0);

    // Honest quote-only OrderBook DTO
    const book = await unauthAdapter.fetchOrderBook({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
    });
    expect(book.status).toBe('UNAVAILABLE');
    expect(book.bids).toEqual([]);
    expect(book.asks).toEqual([]);

    // Authenticated Exness REST gateway mode serves configured candles cleanly
    const authedAdapter = new ExnessRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({
        restBaseUrl: 'https://custom-exness.example.com',
        apiKey: 'test-key',
        apiSecret: 'test-secret',
        accountId: '991234',
        symbolSuffix: 'm',
      }),
    });
    expect(authedAdapter.hasValidCredentials()).toBe(true);
    const goldCandles = await authedAdapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '1h',
      limit: 10,
    });
    expect(goldCandles).toHaveLength(1);
    expect(goldCandles[0].close).toBe(3664.7);
    expect(goldCandles[0].source).toBe('exness_rest_gateway');

    // Non-allowlisted symbol returns empty cleanly
    expect(
      await authedAdapter.fetchCandles({
        instrumentId: 'EXNESS:FOREX:USDTRY',
        symbol: 'USDTRY',
        timeframe: '1m',
      }),
    ).toEqual([]);
  });

  it('streams live Exness polls via authenticated gateway, exposes quote-only Time & Sales honesty, and computes 1m Intrabar Footprint on XAUUSD', async () => {
    const dir = makeTempDir('iv-exness-live-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const nowSec = Math.floor(Date.now() / 60_000) * 60;
    const hourStartSec = Math.floor(nowSec / 3600) * 3600;

    const mockFetch: FeedFetchFn = async (url) => {
      const u = new URL(url);
      if (u.searchParams.get('timeframe') === '1m') {
        return jsonResponse({
          candles: [
            { openTimeMs: hourStartSec * 1000, open: 3660.0, high: 3662.5, low: 3659.5, close: 3662.0, volume: 120 },
            { openTimeMs: (hourStartSec + 60) * 1000, open: 3662.0, high: 3664.0, low: 3661.5, close: 3663.5, volume: 180 },
            { openTimeMs: (hourStartSec + 120) * 1000, open: 3663.5, high: 3665.2, low: 3663.0, close: 3664.7, volume: 210 },
          ],
        });
      }
      return jsonResponse({
        candles: [
          { openTimeMs: hourStartSec * 1000, open: 3660.0, high: 3665.2, low: 3659.5, close: 3664.7, volume: 510 },
        ],
      });
    };

    const events: RendererStreamEvent[] = [];
    const batcher = new LiveEventBatcher({
      sink: (evt) => events.push(evt),
      flushIntervalMs: 10,
    });
    const adapter = new ExnessRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({
        restBaseUrl: 'https://gw.exness.local',
        apiKey: 'test-key',
        apiSecret: 'test-secret',
      }),
    });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      liveBatcher: batcher,
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const sub = manager.subscribe({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '1h',
      });
      expect(sub.streamState).toBe('CONNECTED');
      expect(sub.provider).toBe('EXNESS_API');
      expect(sub.productType).toBe('FOREX');

      const fetched = await manager.getCandles({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '1h',
        limit: 50,
      });
      expect(fetched.source).toBe('exness_rest');
      expect(fetched.candles[0].source).toBe('exness_rest_gateway');
      expect(fetched.count).toBe(1);
      expect(fetched.candles[0].close).toBe(3664.7);

      const polled = await manager.pollActiveSubscriptions();
      expect(polled).toBe(1);
      batcher.flushNow();
      expect(events.some((e) => e.type === 'live_candle_update')).toBe(true);
      expect(events.some((e) => e.type === 'live_quote_update')).toBe(true);

      const ts = await manager.getTimeSales({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
      });
      expect(ts.available).toBe(false);
      expect(String(ts.reason)).toMatch(/quote-only/i);

      // Compute 1m Intrabar Footprint on XAUUSD 1h candle
      const ofEngine = new OrderflowEngine(storage, {
        fetchSubCandles: async (req) => {
          const res = await manager.getCandles({
            instrumentId: req.instrumentId,
            symbol: req.symbol,
            timeframe: req.timeframe,
            limit: req.limit,
            startTimeMs: req.startTimeMs,
            endTimeMs: req.endTimeMs,
            autoBackfill: true,
          });
          return res.candles;
        },
      });
      const innerFp = await ofEngine.computeInnerFootprint({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '1h',
        limit: 10,
      });
      const fpCandles = innerFp.candles as Array<{ levels: unknown[] }>;
      expect(fpCandles.length).toBeGreaterThanOrEqual(1);
      expect(fpCandles[0].levels.length).toBeGreaterThan(0);
    } finally {
      batcher.stop();
      manager.stop();
      await storage.stop();
    }
  });

  it('integrates with UI discovery ordering and Paper Trading Exness contract specs', () => {
    expect(EXCHANGE_PILLS.some((p) => p.id === 'EXNESS_API' && p.label === 'Forex & CFD (BYO)')).toBe(true);
    expect(getCategoryTabsForExchange('EXNESS_API').map((t) => t.id)).toEqual(['ALL', 'FOREX']);

    const adapter = new ExnessRestAdapter();
    const uiInstruments = adapter.getDefaultInstruments().reverse() as unknown as Instrument[];

    const discovery = filterDiscoveryInstruments(uiInstruments, {
      query: '',
      exchange: 'EXNESS_API',
      category: 'ALL',
      limit: 80,
    });
    expect(discovery.totalMatches).toBe(33);
    // Majors & metals stay prioritized at the top, and all 33 approved Exness scripts are present
    expect(discovery.items.slice(0, 14).map((i) => i.symbol)).toEqual([
      'BTCUSD',
      'ETHUSD',
      'XAUUSD',
      'XAGUSD',
      'USOIL',
      'EURUSD',
      'GBPUSD',
      'USDJPY',
      'GBPJPY',
      'EURJPY',
      'AUDUSD',
      'USDCAD',
      'USDCHF',
      'NZDUSD',
    ]);
    expect([...discovery.items.map((i) => i.symbol)].sort()).toEqual([...EXPECTED_31_SYMBOLS].sort());

    const goldMeta = formatInstrumentFeedMeta(discovery.items.find((i) => i.symbol === 'XAUUSD'));
    expect(goldMeta).toMatchObject({ provider: 'Forex (BYO)', product: 'Forex', isLiveSupported: true });
    const btcMeta = formatInstrumentFeedMeta(discovery.items.find((i) => i.symbol === 'BTCUSD'));
    expect(btcMeta).toMatchObject({ provider: 'Crypto CFD (BYO)', product: 'Forex', isLiveSupported: true });
    const oilMeta = formatInstrumentFeedMeta(discovery.items.find((i) => i.symbol === 'USOIL'));
    expect(oilMeta).toMatchObject({ provider: 'Commodity (BYO)', product: 'Forex', isLiveSupported: true });

    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'XAUUSD'))).toMatchObject({
      exchangeType: 'EXNESS',
      currency: 'USD',
      unitLabel: 'Lots',
      contractMultiplier: 100,
      pipSize: 0.01,
    });
    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'USOIL'))).toMatchObject({
      exchangeType: 'EXNESS',
      contractMultiplier: 1000,
      pipSize: 0.01,
    });
    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'BTCUSD'))).toMatchObject({
      exchangeType: 'EXNESS',
      contractMultiplier: 1,
      pipSize: 0.01,
    });
    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'EURUSD'))).toMatchObject({
      exchangeType: 'EXNESS',
      contractMultiplier: 100000,
      pipSize: 0.0001,
    });
    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'USDJPY'))).toMatchObject({
      exchangeType: 'EXNESS',
      contractMultiplier: 100000,
      pipSize: 0.01,
    });
  });

  it('tests Custom REST Gateway reachability and refuses unconfigured public Swissquote/Dukascopy fallback', async () => {
    const calledUrls: string[] = [];
    const mockFetch: FeedFetchFn = async (url) => {
      calledUrls.push(url);
      if (url.startsWith('https://gw.exness.local/candles')) {
        return jsonResponse({ candles: [] });
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch, minPollIntervalMs: 4_000 });

    // Unconfigured testGatewayConnection returns UNCONFIGURED without probing Swissquote
    const unconf = await adapter.testGatewayConnection({});
    expect(unconf.success).toBe(false);
    expect(unconf.state).toBe('UNCONFIGURED');
    expect(calledUrls).toHaveLength(0);

    // Custom REST gateway test validates reachability cleanly
    const gwOk = await adapter.testGatewayConnection({
      restBaseUrl: 'https://gw.exness.local',
      apiKey: 'k',
      apiSecret: 's',
    });
    expect(gwOk.success).toBe(true);
    expect(gwOk.state).toBe('AUTHENTICATED');
    expect(calledUrls.every((u) => u.startsWith('https://gw.exness.local/'))).toBe(true);
  });

  it('self-heals off-grid cached 1h rows when authenticated gateway returns aligned bars', async () => {
    const dir = makeTempDir('iv-exness-align-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const hourSec = Math.floor(Date.now() / 3_600_000) * 3600;
    const hourMs = hourSec * 1000;

    storage.ingestCandles([
      {
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1h',
        openTimeMs: hourMs + 22 * 60_000,
        open: 1.0861,
        high: 1.0861,
        low: 1.0861,
        close: 1.0861,
        volume: 0,
        isComplete: false,
        source: 'exness_rest',
        updatedAtMs: Date.now() - 10_000,
      },
      {
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1h',
        openTimeMs: hourMs + 30 * 60_000,
        open: 1.086,
        high: 1.086,
        low: 1.086,
        close: 1.086,
        volume: 0,
        isComplete: false,
        source: 'exness_rest',
        updatedAtMs: Date.now() - 5_000,
      },
    ]);

    const mockFetch: FeedFetchFn = async () =>
      jsonResponse({
        candles: [
          { openTimeMs: hourMs - 3_600_000, open: 1.0873, high: 1.0874, low: 1.0862, close: 1.0866, volume: 220 },
          { openTimeMs: hourMs, open: 1.0866, high: 1.08672, low: 1.08589, close: 1.08625, volume: 180 },
        ],
      });

    const adapter = new ExnessRestAdapter({
      fetchFn: mockFetch,
      minPollIntervalMs: 0,
      getCredentials: () => ({ restBaseUrl: 'https://gw.exness.local', apiKey: 'k', apiSecret: 's' }),
    });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const res = await manager.getCandles({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '1h',
        limit: 50,
      });

      expect(res.candles.every((c) => c.openTimeMs % 3_600_000 === 0)).toBe(true);
      expect(res.candles).toHaveLength(2);
      expect(res.candles[1].openTimeMs).toBe(hourMs);
      expect(res.candles[1].close).toBe(1.08625);
    } finally {
      manager.stop();
      await storage.stop();
    }
  });

  it('disables unauthenticated Swissquote BBO live overlay cleanly (returns null with zero network calls)', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse([]));
    const adapter = new ExnessRestAdapter({ fetchFn: fetchSpy, minPollIntervalMs: 4_000 });
    expect(await adapter.tickCandleWithSwissquote('EXNESS:FOREX:GBPUSD', '1m', [])).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
