import { describe, expect, it, vi } from 'vitest';
import {
  OptionChainService,
  computeBlackScholesGreeks,
  computeChainAnalytics,
  computeMaxPainStrike,
  solveImpliedVolatilityPct,
} from '../../electron/feeds/option-chain-service';

function mockJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const hdrs = new Headers({ 'content-type': 'application/json', ...headers });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: hdrs,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('OptionChainService — NSE/FYERS, Deribit, CoinDCX & Math Accuracy', () => {
  it('satisfies Black-Scholes put-call parity, Greeks bounds, and recovers exact IV via solver', () => {
    const spot = 25000;
    const strike = 25000;
    const dte = 30;
    const ivPct = 18.5;
    const r = 0.065;

    const call = computeBlackScholesGreeks(spot, strike, dte, ivPct, true, r);
    const put = computeBlackScholesGreeks(spot, strike, dte, ivPct, false, r);

    // Put-Call Parity: C - P = S - K * exp(-rT)
    const T = dte / 365;
    const parityRhs = spot - strike * Math.exp(-r * T);
    expect(Math.abs((call.price - put.price) - parityRhs)).toBeLessThan(0.5);

    // ATM Call Delta ~ 0.50..0.60, Put Delta = Call Delta - 1
    expect(call.delta).toBeGreaterThan(0.5);
    expect(call.delta).toBeLessThan(0.6);
    expect(Math.abs(call.delta - put.delta - 1)).toBeLessThan(0.002);
    expect(call.gamma).toBeGreaterThan(0);
    expect(Math.abs(call.gamma - put.gamma)).toBeLessThan(0.0001);
    expect(call.vega).toBeGreaterThan(0);
    expect(call.theta).toBeLessThan(0);

    // IV solver recovers exact 18.5% from call & put model prices
    const solvedCallIv = solveImpliedVolatilityPct(call.price, spot, strike, dte, true, r);
    const solvedPutIv = solveImpliedVolatilityPct(put.price, spot, strike, dte, false, r);
    expect(Math.abs(solvedCallIv - ivPct)).toBeLessThan(0.15);
    expect(Math.abs(solvedPutIv - ivPct)).toBeLessThan(0.15);
  });

  it('computes exact Max Pain, PCR, OI Walls, and GEX Gamma Flip', () => {
    // 3 strikes: 24900, 25000, 25100
    // Test payout at 24900: Put@25000 (100*500) + Put@25100 (200*100) = 70,000
    // Test payout at 25000: Call@24900 (100*100) + Put@25100 (100*100) = 20,000 -> MIN!
    // Test payout at 25100: Call@24900 (200*100) + Call@25000 (100*400) = 60,000
    const mp = computeMaxPainStrike(
      [
        { strike: 24900, callOi: 100, putOi: 50 },
        { strike: 25000, callOi: 400, putOi: 500 },
        { strike: 25100, callOi: 300, putOi: 100 },
      ],
      25010,
    );
    expect(mp).toBe(25000);

    const rows = [
      {
        strike: 24900,
        isAtm: false,
        distanceFromSpotPct: -0.4,
        call: { oi: 100, gamma: 0.0002 } as any,
        put: { oi: 800, gamma: 0.0002 } as any,
      },
      {
        strike: 25000,
        isAtm: true,
        distanceFromSpotPct: 0,
        call: { oi: 400, gamma: 0.0004 } as any,
        put: { oi: 400, gamma: 0.0004 } as any,
      },
      {
        strike: 25100,
        isAtm: false,
        distanceFromSpotPct: 0.4,
        call: { oi: 900, gamma: 0.0002 } as any,
        put: { oi: 100, gamma: 0.0002 } as any,
      },
    ];
    const analytics = computeChainAnalytics(rows, 25000, 75);
    expect(analytics.totalCallOi).toBe(1400);
    expect(analytics.totalPutOi).toBe(1300);
    expect(analytics.pcrRatio).toBe(0.93);
    expect(analytics.callOiWallStrike).toBe(25100);
    expect(analytics.putOiWallStrike).toBe(24900);
    expect(analytics.callGexWallStrike).toBe(25100);
    expect(analytics.putGexWallStrike).toBe(24900);
    expect(analytics.gammaFlipStrike).toBeGreaterThanOrEqual(24900);
    expect(analytics.gammaFlipStrike).toBeLessThanOrEqual(25100);
  });

  it('fetches authenticated FYERS v3 option chain first when credentials exist', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('api-t1.fyers.in/data/options-chain-v3')) {
        return mockJsonResponse({
          s: 'ok',
          code: 200,
          data: {
            callOi: 1000,
            putOi: 1200,
            expiryData: [{ date: '15-01-2027', expiry: Math.floor(Date.now() / 1000) + 14 * 86_400, expiry_flag: 'M' }],
            optionsChain: [
              { symbol: 'NSE:NIFTY50-INDEX', option_type: '', strike_price: -1, ltp: 25500, ltpchp: 0.45 },
              { symbol: 'NSE:NIFTY26DEC25500CE', option_type: 'CE', strike_price: 25500, ltp: 280, bid: 279.5, ask: 280.5, oi: 600, oich: 50, volume: 2000 },
              { symbol: 'NSE:NIFTY26DEC25500PE', option_type: 'PE', strike_price: 25500, ltp: 220, bid: 219.5, ask: 220.5, oi: 750, oich: 80, volume: 1800 },
            ],
          },
        });
      }
      return mockJsonResponse({}, 404);
    });

    const svc = new OptionChainService({
      fetchFn: fetchMock as any,
      getFyersCredentials: () => ({ appId: 'APP123-100', accessToken: 'TOKEN_XYZ' }),
    });

    const snap = await svc.getOptionChain({ underlying: 'NIFTY', provider: 'FYERS' });
    expect(snap.status).toBe('LIVE');
    expect(snap.source).toBe('FYERS_V3_OPTIONS_API');
    expect(snap.spotPrice).toBe(25500);
    expect(snap.spotChange24hPct).toBe(0.45);
    expect(snap.strikes).toHaveLength(1);
    expect(snap.strikes[0].call.bid).toBe(279.5);
    expect(snap.strikes[0].call.ask).toBe(280.5);
    expect(snap.strikes[0].call.iv).toBeGreaterThan(0);
    expect(snap.pcrRatio).toBe(1.25);
    expect(snap.contractMultiplier).toBe(1);
  });

  it('returns UNAVAILABLE with zero public NSE scraping when user FYERS credentials are absent', async () => {
    const fetchMock = vi.fn(async () => mockJsonResponse({}, 200));
    const svc = new OptionChainService({ fetchFn: fetchMock as any });
    const snap = await svc.getOptionChain({ underlying: 'NIFTY', provider: 'NSE' });

    expect(snap.status).toBe('UNAVAILABLE');
    expect(snap.strikes).toHaveLength(0);
    expect(snap.statusReason).toMatch(/FYERS|Broker Hub/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns UNAVAILABLE with zero public Deribit/CoinDCX RT scraping under Strict BYO-Broker Mode', async () => {
    const fetchMock = vi.fn(async () => mockJsonResponse({}, 200));
    const svc = new OptionChainService({ fetchFn: fetchMock as any, cacheTtlMs: 5000 });

    const btc = await svc.getOptionChain({ underlying: 'BTC', provider: 'COINDCX' });
    const sol = await svc.getOptionChain({ underlying: 'SOL', provider: 'COINDCX' });

    expect(btc.status).toBe('UNAVAILABLE');
    expect(btc.strikes).toHaveLength(0);
    expect(sol.status).toBe('UNAVAILABLE');
    expect(sol.strikes).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
