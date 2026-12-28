import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type { WorkerEnv } from '../../cloudflare/worker/src/types';
import { createWebBridge } from '../web/installWebBridge';

function makeJsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeTextResp(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain', ...headers },
  });
}

const dummyEnv = {
  DB: {
    prepare: () => ({
      bind: () => ({
        first: async () => null,
        all: async () => ({ results: [], success: true }),
        run: async () => ({ success: true }),
      }),
      first: async () => null,
      all: async () => ({ results: [], success: true }),
      run: async () => ({ success: true }),
    }),
    batch: async () => [],
  },
  ALLOWED_ORIGINS: '*',
} as unknown as WorkerEnv;

describe('Cloudflare Worker Options & Scanner Edge Proxy (Strict BYO-Broker Mode)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retires all unauthenticated public options, scanner, and market catalog proxy routes with 410 Gone (BYO_BROKER_REQUIRED)', async () => {
    const mockFetch = vi.fn(async () => makeTextResp('Should not be called', 200));

    const retiredPaths = [
      '/api/options/chain?provider=COINDCX&underlying=BTC',
      '/api/options/chain?provider=DERIBIT&underlying=BTC',
      '/api/scanner/nse-movers?universe=NIFTY&limit=5',
      '/api/scanner/sector-rotation?timeframe=1D',
      '/api/scanner/delivery?universe=FO',
      '/api/scanner/fo-ban?viewFilter=ALL_WATCHLIST',
      '/api/scanner/option-walls?market=ALL',
      '/api/scanner/orderflow?market=CRYPTO',
      '/api/scanner/fii-dii',
      '/api/scanner/fo-buildup',
      '/api/scanner/events',
      '/api/market/instruments',
      '/api/market/symbols',
      '/api/market/deep-book?symbol=BTCUSDT',
      '/api/market/stream?provider=BINANCE_SPOT&symbol=BTCUSDT',
    ];

    for (const p of retiredPaths) {
      const res = await handleWorkerRequest(new Request(`https://worker.test${p}`), dummyEnv, mockFetch);
      expect(res.status).toBe(410);
      const body = (await res.json()) as { ok: boolean; code: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe('BYO_BROKER_REQUIRED');
    }

    // Unauthenticated /api/market/candles & /api/market/quote fail closed with 401
    expect(
      (await handleWorkerRequest(new Request('https://worker.test/api/market/candles?provider=BINANCE_SPOT&symbol=BTCUSDT&timeframe=12M'), dummyEnv, mockFetch)).status,
    ).toBe(401);
    expect(
      (await handleWorkerRequest(new Request('https://worker.test/api/market/quote?provider=NSE&symbol=NIFTY50'), dummyEnv, mockFetch)).status,
    ).toBe(401);

    // Zero upstream scraping requests made to Deribit, Bybit, Yahoo, NSE, KuCoin, Binance, or CoinDCX!
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('exposes Web Bridge options/scanner/catalog APIs cleanly while failing closed without connected brokers', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => makeJsonResp({ ok: false }, 404));

    const bridge = createWebBridge();
    expect(bridge.options?.chain).toBeDefined();
    expect(bridge.scanner?.nseMovers).toBeDefined();
    expect(bridge.scanner?.optionWalls).toBeDefined();
    expect(bridge.scanner?.sectorRotation).toBeDefined();
    expect(bridge.scanner?.fiiDii).toBeDefined();
    expect(bridge.scanner?.foBuildup).toBeDefined();
    expect(bridge.scanner?.delivery).toBeDefined();
    expect(bridge.scanner?.foBan).toBeDefined();
    expect(bridge.scanner?.events).toBeDefined();
    expect(bridge.scanner?.orderflow).toBeDefined();

    // Local cold-start catalog ships offline Forex symbols cleanly without hitting public APIs
    const list = await bridge.instruments.list({ provider: 'EXNESS_API' });
    expect(list.count).toBe(33);
    expect(list.instruments.some((i) => i.id === 'EXNESS:FOREX:USDCHF')).toBe(true);

    // Retired public options & scanner methods fail closed cleanly (0 network calls)
    const chain = await bridge.options!.chain({ underlying: 'BTC', provider: 'DERIBIT' });
    expect(chain.status).toBe('UNAVAILABLE');
    const movers = await bridge.scanner!.nseMovers!({ universe: 'NIFTY', limit: 10 });
    expect(movers.status).toBe('UNAVAILABLE');
    const walls = await bridge.scanner!.optionWalls!({ market: 'ALL', thresholdPct: 1.0 });
    expect(walls.results).toHaveLength(0);
    const batch = await bridge.quotes!.batch!({ symbols: ['NIFTY50'] });
    expect(batch.quotes).toEqual({});
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
