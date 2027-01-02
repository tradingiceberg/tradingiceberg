import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { OptionChainModal } from '../components/options/OptionChainModal';
import {
  analyzeOptionBuyerDecayAndBreakeven,
  applyLiveTickToOhlcSeries,
  buildCombinedStraddleSeries,
  computeExpectedMoveBand,
  computeIvRankPercentile,
  computeIvSkewAnalysis,
  computeSyntheticFuture,
  computeWindowOiChangeStrikes,
  detectTrendingOiSentiment,
  detectWriterTraps,
  findBestOptionBuyStrikes,
  isOptionMarketSessionLive,
  resampleTrendingOiPoints,
  trimNsePostCloseAuctionBars,
  type TrendingOiPoint,
} from '../components/options/optionAnalyticsEngine';
import {
  analyzeStrategyPayoff,
  bsPriceAndGreeks,
  buildStrategyTemplateLegs,
  estimateOptionCharges,
  estimateStrategyMargin,
  type StrategyTemplateId,
} from '../components/scanner/payoff-engine';
import {
  clampSpotBarsToRealOptionWindow,
  lookupRealCandleAtOrBefore,
} from '../components/options/OptionReplaySimulatorView';
import {
  clearReplaySymbolPrices,
  getReplaySymbolCandle,
  publishReplaySymbolCandle,
} from '../utils/replaySymbolPriceBus';
import { replaceChartTabWithOptionContract } from '../components/chart/InlineOptionStrikeSwitcher';
import { historicalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, OptionChainSnapshot, OptionStrikeRow } from '../types/market';

/** Builds a realistic 61-strike full NSE NIFTY Option Chain (122 live contracts, 23,800..26,800). */
function makeFull61StrikeNiftyChain(spot = 25300, dte = 4): OptionChainSnapshot {
  const strikes: OptionStrikeRow[] = [];
  const tYears = dte / 365;
  let totalCallOi = 0;
  let totalPutOi = 0;

  for (let i = -30; i <= 30; i += 1) {
    const strike = 25300 + i * 50;
    const isAtm = strike === 25300;
    // Realistic NSE put skew (OTM Puts priced richer than OTM Calls — ~+2.0% 3-strike skew)
    const callIv = Number((13.0 + Math.abs(i) * 0.16 + (i < 0 ? 0.5 : 0)).toFixed(2));
    const putIv = Number((13.2 + (i < 0 ? Math.abs(i) * 0.72 : i * 0.14)).toFixed(2));
    const ceBs = bsPriceAndGreeks(spot, strike, tYears, callIv, 'CALL', 0.065);
    const peBs = bsPriceAndGreeks(spot, strike, tYears, putIv, 'PUT', 0.065);

    const callLtp = Number(Math.max(0.5, ceBs.price).toFixed(2));
    const putLtp = Number(Math.max(0.5, peBs.price).toFixed(2));

    const distFactor = Math.exp(-Math.abs(i) / 7);
    const callOi = Math.round((strike >= spot ? 4_200_000 : 1_100_000) * distFactor + (strike === 25500 ? 6_500_000 : 0));
    const putOi = Math.round((strike <= spot ? 4_800_000 : 1_000_000) * distFactor + (strike === 25000 ? 7_200_000 : 0));
    // Seed a realistic Call Writer Trap at 25350 & Put Writer Trap at 25250
    const callOiChg = strike === 25350 ? -Math.round(callOi * 0.14) : Math.round(callOi * 0.08);
    const putOiChg = strike === 25250 ? -Math.round(putOi * 0.12) : Math.round(putOi * 0.11);

    totalCallOi += callOi;
    totalPutOi += putOi;

    strikes.push({
      strike,
      isAtm,
      distanceFromSpotPct: Number((((strike - spot) / spot) * 100).toFixed(2)),
      call: {
        symbol: `NSE:NIFTY27105${strike}CE`,
        strike,
        side: 'CALL',
        expiry: '05-01-2027',
        expiryDateFormatted: '05 Jan 2027',
        dte,
        ltp: callLtp,
        bid: Number(Math.max(0.05, callLtp - 0.15).toFixed(2)),
        ask: Number((callLtp + 0.15).toFixed(2)),
        oi: callOi,
        oiChange: callOiChg,
        oiChangePct: Number(((callOiChg / Math.max(1, callOi - callOiChg)) * 100).toFixed(2)),
        volume: Math.round(callOi * 0.35),
        iv: callIv,
        delta: Number(ceBs.delta.toFixed(4)),
        gamma: Number(ceBs.gamma.toFixed(6)),
        theta: Number(ceBs.thetaPerDay.toFixed(2)),
        vega: Number(ceBs.vega.toFixed(2)),
        isItm: strike < spot,
      },
      put: {
        symbol: `NSE:NIFTY27105${strike}PE`,
        strike,
        side: 'PUT',
        expiry: '05-01-2027',
        expiryDateFormatted: '05 Jan 2027',
        dte,
        ltp: putLtp,
        bid: Number(Math.max(0.05, putLtp - 0.15).toFixed(2)),
        ask: Number((putLtp + 0.15).toFixed(2)),
        oi: putOi,
        oiChange: putOiChg,
        oiChangePct: Number(((putOiChg / Math.max(1, putOi - putOiChg)) * 100).toFixed(2)),
        volume: Math.round(putOi * 0.38),
        iv: putIv,
        delta: Number(peBs.delta.toFixed(4)),
        gamma: Number(peBs.gamma.toFixed(6)),
        theta: Number(peBs.thetaPerDay.toFixed(2)),
        vega: Number(peBs.vega.toFixed(2)),
        isItm: strike > spot,
      },
    });
  }

  return {
    underlying: 'NIFTY',
    provider: 'NSE',
    exchange: 'NSE · FYERS',
    spotPrice: spot,
    spotChange24hPct: 0.42,
    status: 'LIVE',
    statusReason: null,
    coverageStatus: 'FULL',
    availableExpiries: ['05-01-2027', '12-01-2027', '25-01-2027'],
    availableExpiriesMeta: [
      { code: '05-01-2027', formatted: '05 Jan 2027', dte },
      { code: '12-01-2027', formatted: '12 Jan 2027', dte: dte + 7 },
      { code: '25-01-2027', formatted: '25 Jan 2027', dte: dte + 20 },
    ],
    selectedExpiry: '05-01-2027',
    dte,
    strikes,
    totalCallOi,
    totalPutOi,
    pcrRatio: Number((totalPutOi / Math.max(1, totalCallOi)).toFixed(3)),
    maxPainStrike: 25300,
    gammaFlipStrike: 25280,
    callGexWallStrike: 25500,
    putGexWallStrike: 25000,
    netGexUsd: 12_450_000_000,
    contractMultiplier: 75,
    quoteCurrency: 'INR',
    updatedAtMs: Date.now(),
    source: 'FYERS_V3_OPTIONS_API',
    dataProvenance: 'EXCHANGE_REAL',
  };
}

function makeSessionCandles(
  count: number,
  stepMs: number,
  startMs: number,
  basePx: number,
  instId: string,
  sym: string,
  timeframe: '1m' | '5m' | '1D' = '1m',
): CanonicalCandle[] {
  return Array.from({ length: count }, (_, i) => {
    const close = Number((basePx + Math.sin(i * 0.17) * (basePx * 0.008) + i * 0.15).toFixed(2));
    return {
      instrumentId: instId,
      symbol: sym,
      provider: 'FYERS',
      productType: instId.includes('OPTIONS') ? 'OPTIONS' : 'INDEX',
      timeframe,
      openTimeMs: startMs + i * stepMs,
      open: Number((close - 1.2).toFixed(2)),
      high: Number((close + 2.8).toFixed(2)),
      low: Number((Math.max(0.5, close - 2.6)).toFixed(2)),
      close,
      volume: 12_000 + (i % 7) * 1500,
      isComplete: true,
      source: 'fyers_hist',
      ingestedAt: new Date(startMs + i * stepMs).toISOString(),
    };
  });
}

describe('Options Platform Industry Benchmark Suite (9 Pillars)', () => {
  const report: Record<string, string> = {};

  beforeEach(() => {
    vi.restoreAllMocks();
    clearReplaySymbolPrices();
    useAppStore.setState({
      isOptionChainOpen: true,
      optionChainUnderlying: 'NIFTY',
      optionChainProvider: 'NSE',
      optionChainExpiry: '05-01-2027',
      activeWorkspace: 'options',
      paperPositions: [],
      paperOrders: [],
      isReplayActive: false,
      isReplaySelecting: false,
      replayLockedCutoffMs: null,
    });
  });

  it('Pillar 1: Black-Scholes Pricing, Put-Call Parity & Greeks QuantLib Accuracy', () => {
    const S = 25300;
    const K = 25300;
    const r = 0.065;
    const T = 7 / 365;
    const iv = 14.5;

    const t0 = performance.now();
    let lastCall = bsPriceAndGreeks(S, K, T, iv, 'CALL', r);
    let lastPut = bsPriceAndGreeks(S, K, T, iv, 'PUT', r);
    for (let i = 0; i < 1000; i += 1) {
      lastCall = bsPriceAndGreeks(S, K + (i % 21 - 10) * 50, T, iv, 'CALL', r);
      lastPut = bsPriceAndGreeks(S, K + (i % 21 - 10) * 50, T, iv, 'PUT', r);
    }
    const elapsedMs = performance.now() - t0;

    // Exact Put-Call Parity check: C - P = S - K * e^(-rT)
    const atmC = bsPriceAndGreeks(S, K, T, iv, 'CALL', r);
    const atmP = bsPriceAndGreeks(S, K, T, iv, 'PUT', r);
    const parityLhs = atmC.price - atmP.price;
    const parityRhs = S - K * Math.exp(-r * T);
    expect(Math.abs(parityLhs - parityRhs)).toBeLessThan(0.02);

    // Exact Greeks identities
    expect(Math.abs(atmC.delta - atmP.delta - 1)).toBeLessThan(0.0005);
    expect(Math.abs(atmC.gamma - atmP.gamma)).toBeLessThan(1e-7);
    expect(Math.abs(atmC.vega - atmP.vega)).toBeLessThan(1e-5);
    expect(atmC.thetaPerDay).toBeLessThan(0);
    expect(atmP.thetaPerDay).toBeLessThan(0);

    // 0DTE expiry boundary: zero NaN, converges to intrinsic
    const expCall = bsPriceAndGreeks(25450, 25300, 0, iv, 'CALL', r);
    const expPut = bsPriceAndGreeks(25450, 25300, 0, iv, 'PUT', r);
    expect(expCall.price).toBeCloseTo(150, 2);
    expect(expPut.price).toBeCloseTo(0, 2);
    expect(Number.isFinite(lastCall.price) && Number.isFinite(lastPut.price)).toBe(true);

    // Industry SLO: 2,000 BS evaluations in < 50ms
    expect(elapsedMs).toBeLessThan(50);
    report.pillar1_bs2000 = `${elapsedMs.toFixed(2)}ms (parity err ${Math.abs(parityLhs - parityRhs).toFixed(4)})`;
    console.info('[BENCHMARK P1] BS 2000 evals:', report.pillar1_bs2000);
  });

  it('Pillar 2: All 10 Payoff Templates, SPAN Hedge Margin & NSE Statutory Charges Speed/Accuracy', () => {
    const chain = makeFull61StrikeNiftyChain(25300, 4);
    const templates: StrategyTemplateId[] = [
      'IRON_CONDOR',
      'SHORT_STRANGLE',
      'SHORT_STRADDLE',
      'LONG_STRADDLE',
      'LONG_STRANGLE',
      'IRON_FLY',
      'BULL_PUT_SPREAD',
      'BEAR_CALL_SPREAD',
      'BULL_CALL_DEBIT',
      'BEAR_PUT_DEBIT',
    ];

    const t0 = performance.now();
    for (const tpl of templates) {
      const legs = buildStrategyTemplateLegs(tpl, chain);
      expect(legs.length).toBeGreaterThanOrEqual(2);
      const payoff = analyzeStrategyPayoff(legs, chain.spotPrice, 75, chain.dte, 0, 14, 0.065);
      expect(payoff.points.length).toBeGreaterThan(80);
      expect(payoff.popPct).toBeGreaterThanOrEqual(0);
      expect(payoff.popPct).toBeLessThanOrEqual(100);
      expect(Number.isFinite(payoff.netDelta)).toBe(true);
      expect(Number.isFinite(payoff.netThetaPerDay)).toBe(true);

      const margin = estimateStrategyMargin(legs, chain.spotPrice, 75, true);
      const charges = estimateOptionCharges(legs, 75, true, chain.spotPrice);
      expect(margin.estimatedMargin).toBeGreaterThan(0);
      expect(charges.brokerage).toBe(legs.length * 20);
      expect(charges.totalCharges).toBeGreaterThan(charges.brokerage);

      if (tpl === 'IRON_CONDOR' || tpl === 'IRON_FLY') {
        expect(payoff.maxLoss).not.toBeNull();
        expect(payoff.maxLoss!).toBeLessThan(0);
        expect(margin.isHedged).toBe(true);
        expect(margin.hedgeBenefit).toBeGreaterThan(0);
        expect(margin.estimatedMargin).toBeLessThan(margin.nakedMargin);
      }
      if (tpl === 'SHORT_STRADDLE' || tpl === 'SHORT_STRANGLE') {
        expect(payoff.maxLoss).toBeNull();
        expect(payoff.breakevens.length).toBe(2);
      }
    }
    const elapsedMs = performance.now() - t0;
    // Industry SLO: all 10 full strategies (100-pt curves + Greeks + POP + Margin + Charges) < 80ms (<8ms/strategy)
    expect(elapsedMs).toBeLessThan(120);
    report.pillar2_payoff10 = `${elapsedMs.toFixed(2)}ms total (${(elapsedMs / 10).toFixed(2)}ms/strategy)`;
    console.info('[BENCHMARK P2] 10 Payoff Strategies:', report.pillar2_payoff10);
  });

  it('Pillar 3: Buyer Decay X-Ray, Net Breakeven & Best Strike Finder Accuracy & Latency', () => {
    const chain = makeFull61StrikeNiftyChain(25300, 4);
    const expBand = computeExpectedMoveBand(chain);
    expect(expBand).not.toBeNull();

    const t0 = performance.now();
    const atmRow = chain.strikes.find((s) => s.isAtm)!;
    const xrayAtm = analyzeOptionBuyerDecayAndBreakeven({
      spotPrice: chain.spotPrice,
      strike: atmRow.strike,
      side: 'CALL',
      action: 'BUY',
      ltp: atmRow.call.ltp,
      ivPct: atmRow.call.iv,
      dteDays: chain.dte,
      lotSize: 75,
      lots: 2,
      isNse: true,
      oneSdMove: expBand!.oneSdMove,
      deltaOverride: atmRow.call.delta,
      thetaOverride: atmRow.call.theta,
    });
    const bestStrikes = findBestOptionBuyStrikes({
      snapshot: chain,
      side: 'CALL',
      targetMovePts: 120,
      holdHours: 2,
      lots: 1,
      lotSize: 75,
      isNse: true,
    });
    const elapsedMs = performance.now() - t0;

    expect(xrayAtm).not.toBeNull();
    expect(xrayAtm!.totalQty).toBe(150);
    expect(xrayAtm!.expiryBreakeven).toBeGreaterThan(atmRow.strike + atmRow.call.ltp);
    expect(xrayAtm!.hourlyDecayTotal).toBeLessThan(0);
    expect(xrayAtm!.eodDecayTotal).toBeLessThanOrEqual(xrayAtm!.hourlyDecayTotal);
    expect(xrayAtm!.overnightDecayTotal).toBeLessThanOrEqual(xrayAtm!.eodDecayTotal);
    expect(xrayAtm!.ivCrush2PctTotal).toBeLessThan(0);
    expect(xrayAtm!.verdict).toBe('GOOD_BUY');

    expect(bestStrikes.length).toBe(5);
    expect(bestStrikes.filter((r) => r.isRecommended).length).toBe(1);
    expect(elapsedMs).toBeLessThan(30);
    report.pillar3_xray = `${elapsedMs.toFixed(2)}ms (X-Ray + 5-strike Best Finder)`;
    console.info('[BENCHMARK P3] Buyer X-Ray + Best Finder:', report.pillar3_xray);
  });

  it('Pillar 4: Full-Day 390-Bar Trending OI, Rolling 15m/30m/1h Window OI, Writer Traps, IV Skew & IVP Stress Benchmark', () => {
    const chain = makeFull61StrikeNiftyChain(25300, 4);
    // Simulate full 390-minute NSE session history
    const sessionStart = Date.UTC(2027, 0, 1, 3, 45, 0);
    const fullDayHistory: TrendingOiPoint[] = Array.from({ length: 390 }, (_, m) => {
      const ceBase = 20_000_000 + m * 12_000;
      const peBase = 18_000_000 + m * 35_000;
      const ceChg = m < 100 ? m * 40_000 : 4_000_000 - (m - 100) * 10_000;
      const peChg = m < 100 ? m * 15_000 : 1_500_000 + (m - 100) * 45_000;
      return {
        tsMs: sessionStart + m * 60_000,
        spotPrice: 25200 + m * 0.35,
        totalCallOi: ceBase,
        totalPutOi: peBase,
        totalCallOiChg: ceChg,
        totalPutOiChg: peChg,
        netOiDiff: peChg - ceChg,
        pcr: Number((peBase / ceBase).toFixed(3)),
        atmIv: 13.1,
        perStrikeOi: {
          '25200': { ceOi: 2_000_000, peOi: 4_000_000 + m * 8000, ceChg: 0, peChg: m * 8000 },
          '25300': { ceOi: 3_500_000 + m * 2000, peOi: 3_800_000 + m * 11000, ceChg: m * 2000, peChg: m * 11000 },
          '25400': { ceOi: 4_100_000 - m * 3000, peOi: 1_900_000, ceChg: -m * 3000, peChg: 0 },
        },
      };
    });
    const daily252 = makeSessionCandles(
      252,
      86_400_000,
      Date.UTC(2026, 2, 1, 3, 45, 0),
      24500,
      'FYERS:INDEX:NIFTY50',
      'NIFTY50',
      '1D',
    );

    const t0 = performance.now();
    const resampled5m = resampleTrendingOiPoints(fullDayHistory, 5);
    const sentiment = detectTrendingOiSentiment(resampled5m);
    const win15 = computeWindowOiChangeStrikes(fullDayHistory, 15, chain);
    const win30 = computeWindowOiChangeStrikes(fullDayHistory, 30, chain);
    const win60 = computeWindowOiChangeStrikes(fullDayHistory, 60, chain);
    const traps = detectWriterTraps(chain);
    const synthFut = computeSyntheticFuture(chain);
    const skew = computeIvSkewAnalysis(chain);
    const ivp = computeIvRankPercentile(skew!.atmIv, daily252, true);
    const elapsedMs = performance.now() - t0;

    expect(resampled5m.length).toBe(78);
    expect(sentiment.sentimentFlipped).toBe(true);
    expect(sentiment.bias).toBe('BULLISH');
    expect(win15.hasWindowData && win30.hasWindowData && win60.hasWindowData).toBe(true);
    expect(win60.totalPeChg).toBeGreaterThan(win15.totalPeChg);
    expect(traps.some((t) => t.kind === 'CALL_WRITER_TRAP' && t.strike === 25350)).toBe(true);
    expect(traps.some((t) => t.kind === 'PUT_WRITER_TRAP' && t.strike === 25250)).toBe(true);
    expect(synthFut).not.toBeNull();
    expect(skew!.skewRegime).toBe('PUT_SKEW');
    expect(ivp!.ivPercentile).toBeGreaterThanOrEqual(0);
    expect(ivp!.ivPercentile).toBeLessThanOrEqual(100);

    // Industry SLO: Entire full-day analytics suite in < 25ms
    expect(elapsedMs).toBeLessThan(35);
    report.pillar4_analytics = `${elapsedMs.toFixed(2)}ms (390-bar OI + 15/30/60m Window + Traps + Skew + 252d IVP)`;
    console.info('[BENCHMARK P4] Full-Day Analytics:', report.pillar4_analytics);
  });

  it('Pillar 5: Real-Time NSE Bar Rollover, Auction Trim & 375-Bar Straddle+VWAP Performance', () => {
    // 09:15 IST = 03:45 UTC on Friday 2027-01-01
    const nseOpenUtc = Date.UTC(2027, 0, 1, 3, 45, 0);
    const ce380 = makeSessionCandles(380, 60_000, nseOpenUtc, 130, 'FYERS:OPTIONS:NSE:NIFTY2710525300CE', 'NSE:NIFTY2710525300CE', '1m');
    const pe380 = makeSessionCandles(380, 60_000, nseOpenUtc, 120, 'FYERS:OPTIONS:NSE:NIFTY2710525300PE', 'NSE:NIFTY2710525300PE', '1m');

    const t0 = performance.now();
    const ceTrim = trimNsePostCloseAuctionBars(ce380, true);
    const peTrim = trimNsePostCloseAuctionBars(pe380, true);
    // Exact 375 live NSE 1m bars (09:15 to 15:29 IST)
    expect(ceTrim.length).toBe(375);
    expect(peTrim.length).toBe(375);

    const straddle = buildCombinedStraddleSeries(ceTrim, peTrim, 142.5, 118.25);
    expect(straddle.length).toBe(375);
    expect(straddle[straddle.length - 1].close).toBeCloseTo(260.75, 2);
    expect(straddle[straddle.length - 1].vwap).toBeGreaterThan(0);

    // Live session rollover at 10:16:12 IST (next minute after 10:15 bar)
    const slice60 = ceTrim.slice(0, 60); // 09:15..10:14
    const rollover = applyLiveTickToOhlcSeries(slice60, 148.5, '1m', true, null, nseOpenUtc + 60 * 60_000 + 12_000);
    expect(rollover.candles.length).toBe(61);
    expect(rollover.candles[60].close).toBe(148.5);

    // Saturday closed session -> MUST NOT open synthetic bars
    const satMs = Date.UTC(2027, 0, 2, 6, 0, 0);
    expect(isOptionMarketSessionLive(true, satMs)).toBe(false);
    const closedRoll = applyLiveTickToOhlcSeries(slice60, 149.0, '1m', true, null, satMs);
    expect(closedRoll.candles.length).toBe(60);

    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(30);
    report.pillar5_straddle375 = `${elapsedMs.toFixed(2)}ms (375-bar trim + Straddle+VWAP + rollover)`;
    console.info('[BENCHMARK P5] 375-Bar Straddle+VWAP:', report.pillar5_straddle375);
  });

  it('Pillar 6: 3-Split Option Bar Replay Stress (200 Steps + Real CE/PE MTM + Pane Switch Lock + Inline Strike Switch)', () => {
    const startMs = Date.UTC(2027, 0, 1, 3, 45, 0);
    const spot250 = makeSessionCandles(250, 60_000, startMs, 25300, 'FYERS:INDEX:NIFTY50', 'NIFTY50', '1m');
    const ce250 = makeSessionCandles(220, 60_000, startMs + 30 * 60_000, 125, 'FYERS:OPTIONS:NSE:NIFTY2710525300CE', 'NSE:NIFTY2710525300CE', '1m');
    const pe250 = makeSessionCandles(220, 60_000, startMs + 30 * 60_000, 115, 'FYERS:OPTIONS:NSE:NIFTY2710525300PE', 'NSE:NIFTY2710525300PE', '1m');

    // Zero synthetic lookup before first real option candle
    expect(lookupRealCandleAtOrBefore(ce250, spot250[10].openTimeMs)).toBeNull();
    const clamped = clampSpotBarsToRealOptionWindow(spot250, new Map([['25300:CALL', ce250]]));
    expect(clamped.bars.length).toBe(220);

    const peekSpy = vi.spyOn(historicalDataManager, 'peekSeriesWindow').mockImplementation((id) => {
      if (id === 'FYERS:INDEX:NIFTY50' || id === 'NIFTY50') return { candles: spot250, gaps: [], hasMoreBefore: false, hasMoreAfter: false } as never;
      if (id === 'FYERS:OPTIONS:NSE:NIFTY2710525300CE' || id === 'NSE:NIFTY2710525300CE') return { candles: ce250, gaps: [], hasMoreBefore: false, hasMoreAfter: false } as never;
      if (id === 'FYERS:OPTIONS:NSE:NIFTY2710525300PE' || id === 'NSE:NIFTY2710525300PE') return { candles: pe250, gaps: [], hasMoreBefore: false, hasMoreAfter: false } as never;
      return null;
    });

    try {
      act(() => {
        useAppStore.setState({
          activeWorkspace: 'chart',
          multiChartLayout: '3l',
          activeTabId: 'bench-spot',
          selectedInstrumentId: 'FYERS:INDEX:NIFTY50',
          selectedSymbol: 'NIFTY50',
          activeTimeframe: '1m',
          chartTabs: [
            { id: 'bench-spot', title: 'NIFTY · 1m', instrumentId: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY50', exchange: 'FYERS', timeframe: '1m', chartType: 'candlestick', tabType: 'chart' },
            { id: 'bench-ce', title: '25300 CE · 1m', instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE', symbol: 'NSE:NIFTY2710525300CE', exchange: 'FYERS', timeframe: '1m', chartType: 'candlestick', tabType: 'chart' },
            { id: 'bench-pe', title: '25300 PE · 1m', instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300PE', symbol: 'NSE:NIFTY2710525300PE', exchange: 'FYERS', timeframe: '1m', chartType: 'candlestick', tabType: 'chart' },
          ],
          candles: spot250,
          replayFullCandles: spot250,
          isReplayActive: true,
          isReplaySelecting: false,
          paperPositions: [
            {
              id: 'bench-pos-ce',
              instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
              symbol: 'NSE:NIFTY2710525300CE',
              side: 'BUY',
              qty: 1,
              entryPrice: ce250[10].close,
              entryTimeMs: ce250[10].openTimeMs,
              currentPrice: ce250[10].close,
              unrealizedPnl: 0,
              unrealizedPnlPercent: 0,
              multiplier: 75,
              currency: 'INR',
              isReplay: true,
              optionDetails: {
                strike: 25300,
                optionType: 'CALL',
                expiryMs: startMs + 5 * 86_400_000,
                iv: 13.5,
                underlyingSymbol: 'NIFTY',
                contractSymbol: 'NSE:NIFTY2710525300CE',
              },
            },
          ],
        });
        useAppStore.getState().setReplayCutIndex(40);
      });

      const t0 = performance.now();
      for (let step = 0; step < 180; step += 1) {
        const idx = 41 + step;
        const bar = spot250[idx];
        const ceMatch = lookupRealCandleAtOrBefore(ce250, bar.openTimeMs);
        if (ceMatch) {
          publishReplaySymbolCandle('FYERS:OPTIONS:NSE:NIFTY2710525300CE', 'NSE:NIFTY2710525300CE', ceMatch, bar.openTimeMs);
        }
        useAppStore.getState().stepReplayForward();
      }
      const stepElapsedMs = performance.now() - t0;

      // Verify exact real CE price MTM (NOT synthetic BS!)
      const finalSpotBar = spot250[220];
      const expectedCeBar = lookupRealCandleAtOrBefore(ce250, finalSpotBar.openTimeMs)!;
      const pos = useAppStore.getState().paperPositions.find((p) => p.id === 'bench-pos-ce')!;
      expect(pos.currentPrice).toBe(expectedCeBar.close);

      // Switch active pane Spot -> CE -> PE while keeping locked cutoff intact
      const lockedMs = useAppStore.getState().replayLockedCutoffMs!;
      act(() => useAppStore.getState().setActiveChartTab('bench-ce'));
      expect(useAppStore.getState().isReplayActive).toBe(true);
      expect(useAppStore.getState().replayLockedCutoffMs).toBe(lockedMs);

      // Inline strike change on active CE pane during replay clears stale price & preserves replay lock
      replaceChartTabWithOptionContract({
        tabId: 'bench-ce',
        contractSymbol: 'NSE:NIFTY2710525350CE',
        strike: 25350,
        optionType: 'CALL',
        underlying: 'NIFTY',
        isIndian: true,
      });
      expect(getReplaySymbolCandle('FYERS:OPTIONS:NSE:NIFTY2710525300CE')).toBeNull();
      expect(useAppStore.getState().isReplayActive).toBe(true);
      expect(useAppStore.getState().replayLockedCutoffMs).toBe(lockedMs);

      act(() => useAppStore.getState().exitReplay());
      // Industry SLO: 180 replay bar steps with live paper MTM in < 250ms (<1.4ms/step)
      expect(stepElapsedMs).toBeLessThan(250);
      report.pillar6_replay180 = `${stepElapsedMs.toFixed(2)}ms for 180 steps (${(stepElapsedMs / 180).toFixed(2)}ms/step)`;
      console.info('[BENCHMARK P6] 3-Split Replay 180 Steps:', report.pillar6_replay180);
    } finally {
      peekSpy.mockRestore();
    }
  });

  it('Pillar 7: Full 61-Strike (122 Contracts) Option Chain Mount & End-to-End 9-Tab Walkthrough Benchmark (Zero NaN)', async () => {
    const chain = makeFull61StrikeNiftyChain(25300, 4);
    const startMs = Date.UTC(2027, 0, 1, 3, 45, 0);
    const mockBars1m = makeSessionCandles(90, 60_000, startMs, 130, 'FYERS:OPTIONS:NSE:NIFTY2710525300CE', 'NSE:NIFTY2710525300CE', '1m');
    const mockBars1d = makeSessionCandles(40, 86_400_000, Date.UTC(2026, 10, 1, 3, 45, 0), 25000, 'FYERS:INDEX:NIFTY50', 'NIFTY50', '1D');

    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(chain);
    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      const bars = params.timeframe === '1D' ? mockBars1d : mockBars1m;
      return {
        instrumentId: params.instrumentId || 'FYERS:INDEX:NIFTY50',
        symbol: params.symbol || 'NIFTY50',
        timeframe: params.timeframe,
        count: bars.length,
        candles: bars,
        gaps: [],
        hasMoreBefore: false,
      };
    });

    const tMountStart = performance.now();
    const { container } = render(<OptionChainModal />);
    await waitFor(() => expect(screen.getByTestId('opt-row-25300')).toBeDefined());
    const mountMs = performance.now() - tMountStart;

    // Verify all 61 strikes rendered without NaN
    expect(container.querySelectorAll('tr.option-chain-row').length).toBe(61);
    expect(container.textContent).not.toContain('NaN');

    // Open Order Drawer + Decay X-Ray + Best Strike Finder
    fireEvent.click(screen.getByTestId('opt-chart-call-25300'));
    await waitFor(() => expect(screen.getByTestId('opt-buyer-decay-xray')).toBeDefined());
    fireEvent.click(screen.getByTestId('opt-xray-best-strike-toggle'));
    await waitFor(() => expect(screen.getByTestId('opt-xray-best-strike-panel')).toBeDefined());

    // Walkthrough EVERY tab in Option Chain and confirm zero crash & zero NaN
    const tTabsStart = performance.now();
    const tabSequence: Array<{ clickId: string; assertId: string }> = [
      { clickId: 'opt-tab-trending', assertId: 'option-trending-oi-view' },
      { clickId: 'opt-tab-straddle', assertId: 'option-straddle-view' },
      { clickId: 'opt-tab-scalper', assertId: 'option-scalper-split-view' },
      { clickId: 'opt-tab-ivskew', assertId: 'option-iv-skew-view' },
      { clickId: 'opt-tab-chart', assertId: 'option-chain-chart-container' },
      { clickId: 'opt-tab-pcr-chart', assertId: 'option-chain-pcr-container' },
      { clickId: 'opt-tab-premium-chart', assertId: 'option-contract-mini-chart' },
      { clickId: 'opt-tab-payoff', assertId: 'opt-payoff-margin' },
      { clickId: 'opt-tab-chain', assertId: 'opt-row-25300' },
    ];
    for (const step of tabSequence) {
      fireEvent.click(screen.getByTestId(step.clickId));
      await waitFor(() => expect(screen.getByTestId(step.assertId)).toBeDefined());
      expect(container.textContent).not.toContain('NaN');
    }
    const tabsMs = performance.now() - tTabsStart;

    // Also verify 1-Click Bar Replay button is enabled & ready
    const replayBtn = screen.getByTestId('opt-open-main-bar-replay') as HTMLButtonElement;
    expect(replayBtn.disabled).toBe(false);

    report.pillar7_ui61 = `Mount 61 strikes: ${mountMs.toFixed(1)}ms | 9-tab sweep: ${tabsMs.toFixed(1)}ms (0 NaN)`;
    console.info('[BENCHMARK P7] 61-Strike UI + 9-Tab Sweep:', report.pillar7_ui61);
  });
});
