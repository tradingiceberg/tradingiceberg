import { beforeEach, describe, expect, it } from 'vitest';
import {
  generateTotpCodeWebCrypto,
  resetFyersCentralIsolateCacheForTests,
  resolveFyersSymbolFromCloud,
} from '../../cloudflare/worker/src/fyersCentral';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import { signJwt } from '../../cloudflare/worker/src/auth';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { FyersRestAdapter } from '../../electron/feeds/fyers-rest-adapter';

function createInMemoryKvD1(): { db: D1DatabaseLike; store: Map<string, string> } {
  const store = new Map<string, string>();
  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const q = query.trim().toUpperCase();
      const stmt = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          if (q.startsWith('SELECT VALUE_JSON FROM SYSTEM_KV_CACHE')) {
            const key = String(bound[0] ?? '');
            const val = store.get(key);
            return (val ? { value_json: val } : null) as T | null;
          }
          return null;
        },
        async all<T = Record<string, unknown>>() {
          return { results: [] as T[], success: true };
        },
        async run() {
          if (q.startsWith('INSERT INTO SYSTEM_KV_CACHE')) {
            store.set(String(bound[0] ?? ''), String(bound[1] ?? ''));
          } else if (q.startsWith('DELETE FROM SYSTEM_KV_CACHE')) {
            store.delete(String(bound[0] ?? ''));
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch() {
      return [];
    },
  };
  return { db, store };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Centralized FYERS API v3 Auto-Token Cloud Hub', () => {
  beforeEach(() => {
    resetFyersCentralIsolateCacheForTests();
  });

  it('generates exact RFC 6238 HMAC-SHA1 TOTP codes via pure Web Crypto API', async () => {
    // Official RFC 6238 Appendix B test vector: ASCII "12345678901234567890" -> Base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    const rfcSecretBase32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    // T = 59s -> expected 6-digit TOTP = 287082
    expect(await generateTotpCodeWebCrypto(rfcSecretBase32, 59_000)).toBe('287082');
    // T = 1111111109s -> expected 6-digit TOTP = 081804
    expect(await generateTotpCodeWebCrypto(rfcSecretBase32, 1_111_111_109_000)).toBe('081804');
  });

  it('resolves NSE indices, equities, and canonical option contracts to official FYERS symbols', () => {
    expect(resolveFyersSymbolFromCloud('NIFTY')).toBe('NSE:NIFTY50-INDEX');
    expect(resolveFyersSymbolFromCloud('BANKNIFTY')).toBe('NSE:NIFTYBANK-INDEX');
    expect(resolveFyersSymbolFromCloud('SENSEX')).toBe('BSE:SENSEX-INDEX');
    expect(resolveFyersSymbolFromCloud('RELIANCE')).toBe('NSE:RELIANCE-EQ');
    expect(resolveFyersSymbolFromCloud('NSE:BANKNIFTY26DEC64300PE')).toBe('NSE:BANKNIFTY26DEC64300PE');
    expect(resolveFyersSymbolFromCloud('NIFTY26DEC26000CE')).toBe('NSE:NIFTY26DEC26000CE');
  });

  it('retires all centralized FYERS Hub endpoints with 410 Gone (BYO_BROKER_REQUIRED) and blocks unauthenticated market data', async () => {
    const { db, store } = createInMemoryKvD1();
    const jwtSecret = 'test-insiderview-jwt-secret-key-2026';
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: jwtSecret,
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
      ADMIN_USER_EMAILS: 'trader@insiderview.in',
    };

    const userJwt = await signJwt(
      { sub: 'usr_1', email: 'trader@insiderview.in', name: 'Trader', iss: 'insiderview-cloud' },
      jwtSecret,
    );

    let upstreamCalls = 0;
    const mockFetch = async (): Promise<Response> => {
      upstreamCalls += 1;
      return jsonResp({ s: 'ok' });
    };

    // Every centralized /api/fyers/*, /api/market/depth, and /api/options/chain route returns 410 Gone
    for (const [method, path] of [
      ['GET', '/api/fyers/status'],
      ['POST', '/api/fyers/central-config'],
      ['DELETE', '/api/fyers/central-config'],
      ['GET', '/api/fyers/oauth/start'],
      ['GET', '/api/fyers/oauth/callback?code=200&auth_code=abc'],
      ['GET', '/api/market/depth?provider=FYERS&symbol=NSE:BANKNIFTY26DEC64300PE'],
      ['GET', '/api/options/chain?provider=NSE&underlying=NIFTY'],
    ] as const) {
      const res = await handleWorkerRequest(
        new Request(`https://edge.test${path}`, {
          method,
          headers: { Authorization: `Bearer ${userJwt}`, 'Content-Type': 'application/json' },
          ...(method === 'POST' ? { body: JSON.stringify({ appId: 'MYAPP999' }) } : {}),
        }),
        env,
        mockFetch,
      );
      expect(res.status).toBe(410);
      const body = (await res.json()) as { ok: boolean; code: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe('BYO_BROKER_REQUIRED');
    }

    // Unauthenticated /api/market/candles & /api/market/quote return 401
    const unauthCandles = await handleWorkerRequest(
      new Request('https://edge.test/api/market/candles?provider=FYERS&symbol=NIFTY50&timeframe=5m'),
      env,
      mockFetch,
    );
    expect(unauthCandles.status).toBe(401);

    const unauthQuote = await handleWorkerRequest(
      new Request('https://edge.test/api/market/quote?provider=FYERS&symbol=NIFTY50'),
      env,
      mockFetch,
    );
    expect(unauthQuote.status).toBe(401);

    // Zero upstream FYERS/Vagator calls and zero central vault writes
    expect(upstreamCalls).toBe(0);
    expect(store.size).toBe(0);
  });

  it('refuses Central Cloud Hub fallback on Desktop FyersRestAdapter when user personal credentials are absent', async () => {
    let calls = 0;
    const mockFetch = async (): Promise<Response> => {
      calls += 1;
      return jsonResp({ ok: true });
    };

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      centralCloudWorkerUrl: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
    });

    expect(adapter.hasValidCredentials()).toBe(false);
    await expect(
      adapter.fetchCandles({
        instrumentId: 'FYERS:STOCK:RELIANCE',
        symbol: 'RELIANCE',
        timeframe: '5m',
        limit: 50,
      }),
    ).rejects.toThrow(/Connect your FYERS/i);

    const depth = await adapter.fetchOrderBook({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      depth: 5,
    });
    expect(depth.status).toBe('UNAVAILABLE');
    expect(calls).toBe(0);
  });

  it('blocks /api/fyers/oauth/* and /api/fyers/refresh even when FYERS_* env secrets are present', async () => {
    const { db } = createInMemoryKvD1();
    const jwtSecret = 'test-insiderview-jwt-secret-key-2026';
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: jwtSecret,
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
      ADMIN_USER_EMAILS: 'trader@insiderview.in',
      FYERS_APP_ID: '74TESTAPP-100',
      FYERS_SECRET_KEY: 'ENV_SECRET_XYZ',
    };
    const userJwt = await signJwt(
      { sub: 'usr_1', email: 'trader@insiderview.in', name: 'Trader', iss: 'insiderview-cloud' },
      jwtSecret,
    );
    let upstreamCalls = 0;
    const mockFetch = async (): Promise<Response> => {
      upstreamCalls += 1;
      return jsonResp({ s: 'ok' });
    };

    const startRes = await handleWorkerRequest(
      new Request('https://edge.test/api/fyers/oauth/start', {
        headers: { Authorization: `Bearer ${userJwt}` },
      }),
      env,
      mockFetch,
    );
    expect(startRes.status).toBe(410);

    const refreshRes = await handleWorkerRequest(
      new Request('https://edge.test/api/fyers/refresh', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userJwt}` },
      }),
      env,
      mockFetch,
    );
    expect(refreshRes.status).toBe(410);
    expect(upstreamCalls).toBe(0);
  });
});
