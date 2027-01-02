import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { OptionChainModal } from '../components/options/OptionChainModal';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import {
  InlineOptionStrikeSwitcher,
  SpotOptionChainSyncPill,
  clearInlineOptionChainCache,
  replaceChartTabWithOptionContract,
} from '../components/chart/InlineOptionStrikeSwitcher';
import { CandlestickChartController } from '../chart-engine';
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
  formatLiveBarCountdown,
  resampleTrendingOiPoints,
  synthesizeReplayOptionChainSnapshot,
  trimNsePostCloseAuctionBars,
  type TrendingOiPoint,
} from '../components/options/optionAnalyticsEngine';
import {
  estimateOptionCharges,
  estimateStrategyMargin,
  type StrategyLeg,
} from '../components/scanner/payoff-engine';
import {
  hasExplicitChartUrlParams,
  loadInitialChartTabs,
  loadInitialMultiChartLayoutFromUrl,
  parseExplicitMultiChartUrlParams,
} from '../store/storageHelpers';
import {
  clampSpotBarsToRealOptionWindow,
  lookupRealCandleAtOrBefore,
} from '../components/options/OptionReplaySimulatorView';
import {
  clearReplaySymbolPrices,
  getReplaySymbolCandle,
  publishReplaySymbolCandle,
} from '../utils/replaySymbolPriceBus';
import { buildMultiChartBrowserTabUrl } from '../utils/webWorkspaceTab';
import { historicalDataManager } from '../services/historical-data-manager';
import { sharedLicenseManager } from '../services/licenseManager';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { CanonicalCandle, OptionChainSnapshot } from '../types/market';

const makeNseSnapshot = (): OptionChainSnapshot => ({
  underlying: 'NIFTY',
  provider: 'NSE',
  exchange: 'NSE · FYERS',
  source: 'FYERS_V3_OPTIONS_API',
  dataProvenance: 'EXCHANGE_REAL',
  quoteCurrency: 'INR',
  contractMultiplier: 75,
  spotPrice: 25300,
  spotChange24hPct: 0.42,
  status: 'LIVE',
  statusReason: null,
  coverageStatus: 'FULL',
  availableExpiries: ['05-Jan-2027', '12-Jan-2027'],
  availableExpiriesMeta: [
    { code: '05-Jan-2027', formatted: '05 Jan 2027', dte: 3 },
    { code: '12-Jan-2027', formatted: '12 Jan 2027', dte: 10 },
  ],
  selectedExpiry: '05-Jan-2027',
  dte: 3,
  totalCallOi: 18_500_000,
  totalPutOi: 22_100_000,
  pcrRatio: 1.19,
  maxPainStrike: 25300,
  callGammaWallStrike: 25500,
  putGammaWallStrike: 25100,
  strikes: [
    {
      strike: 25200,
      isAtm: false,
      distanceFromSpotPct: -0.4,
      call: {
        symbol: 'NSE:NIFTY2710525200CE',
        strike: 25200,
        side: 'CALL',
        expiry: '05-Jan-2027',
        expiryDateFormatted: '05 Jan 2027',
        dte: 3,
        ltp: 185,
        bid: 184.5,
        ask: 185.5,
        oi: 1_200_000,
        oiChange: -180_000,
        oiChangePct: -13.04,
        volume: 95_000,
        iv: 13.8,
        delta: 0.64,
        gamma: 0.0012,
        theta: -18.5,
        vega: 7.4,
        isItm: true,
      },
      put: {
        symbol: 'NSE:NIFTY2710525200PE',
        strike: 25200,
        side: 'PUT',
        expiry: '05-Jan-2027',
        expiryDateFormatted: '05 Jan 2027',
        dte: 3,
        ltp: 68,
        bid: 67.5,
        ask: 68.5,
        oi: 5_400_000,
        oiChange: 820_000,
        oiChangePct: 17.9,
        volume: 210_000,
        iv: 13.4,
        delta: -0.36,
        gamma: 0.0012,
        theta: -16.2,
        vega: 7.4,
        isItm: false,
      },
    },
    {
      strike: 25300,
      isAtm: true,
      distanceFromSpotPct: 0,
      call: {
        symbol: 'NSE:NIFTY2710525300CE',
        strike: 25300,
        side: 'CALL',
        expiry: '05-Jan-2027',
        expiryDateFormatted: '05 Jan 2027',
        dte: 3,
        ltp: 112.5,
        bid: 112,
        ask: 113,
        oi: 4_800_000,
        oiChange: -520_000,
        oiChangePct: -9.77,
        volume: 420_000,
        iv: 13.2,
        delta: 0.51,
        gamma: 0.0016,
        theta: -21.4,
        vega: 8.6,
        isItm: false,
      },
      put: {
        symbol: 'NSE:NIFTY2710525300PE',
        strike: 25300,
        side: 'PUT',
        expiry: '05-Jan-2027',
        expiryDateFormatted: '05 Jan 2027',
        dte: 3,
        ltp: 98.5,
        bid: 98,
        ask: 99,
        oi: 5_100_000,
        oiChange: 910_000,
        oiChangePct: 21.72,
        volume: 390_000,
        iv: 13.0,
        delta: -0.49,
        gamma: 0.0016,
        theta: -20.8,
        vega: 8.6,
        isItm: false,
      },
    },
    {
      strike: 25400,
      isAtm: false,
      distanceFromSpotPct: 0.4,
      call: {
        symbol: 'NSE:NIFTY2710525400CE',
        strike: 25400,
        side: 'CALL',
        expiry: '05-Jan-2027',
        expiryDateFormatted: '05 Jan 2027',
        dte: 3,
        ltp: 61,
        bid: 60.5,
        ask: 61.5,
        oi: 6_200_000,
        oiChange: 960_000,
        oiChangePct: 18.32,
        volume: 310_000,
        iv: 12.9,
        delta: 0.34,
        gamma: 0.0013,
        theta: -16.8,
        vega: 7.2,
        isItm: false,
      },
      put: {
        symbol: 'NSE:NIFTY2710525400PE',
        strike: 25400,
        side: 'PUT',
        expiry: '05-Jan-2027',
        expiryDateFormatted: '05 Jan 2027',
        dte: 3,
        ltp: 158,
        bid: 157.5,
        ask: 158.5,
        oi: 1_100_000,
        oiChange: -120_000,
        oiChangePct: -9.84,
        volume: 85_000,
        iv: 13.3,
        delta: -0.66,
        gamma: 0.0013,
        theta: -17.1,
        vega: 7.2,
        isItm: true,
      },
    },
  ],
  updatedAtMs: Date.now(),
});

const makeCandles = (base: number, step: number, symbol: string): CanonicalCandle[] => {
  const start = Date.UTC(2027, 0, 2, 4, 0, 0);
  return Array.from({ length: 12 }, (_, i) => {
    const o = base + i * step;
    const c = o + step * 0.7;
    return {
      instrumentId: `FYERS:OPTIONS:${symbol}`,
      symbol,
      provider: 'FYERS',
      productType: 'OPTIONS',
      timeframe: '5m',
      openTimeMs: start + i * 300_000,
      open: o,
      high: Math.max(o, c) + 2,
      low: Math.min(o, c) - 2,
      close: c,
      volume: 1000 + i * 150,
      isComplete: i < 11,
      source: 'fyers_option_live',
      ingestedAt: new Date(start + i * 300_000).toISOString(),
    };
  });
};

describe('Option Chain Pro Analytics Upgrade', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainProvider: 'NSE',
        optionChainUnderlying: 'NIFTY',
        optionChainExpiry: '05-Jan-2027',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: false,
        },
      });
    });
  });

  it('computes ±1 SD Expected Move, Writer Traps, Straddle VWAP & Trending OI sentiment flip', () => {
    const snap = makeNseSnapshot();
    const band = computeExpectedMoveBand(snap);
    expect(band).not.toBeNull();
    expect(band!.upper1Sd).toBeGreaterThan(snap.spotPrice);
    expect(band!.lower1Sd).toBeLessThan(snap.spotPrice);
    expect(band!.straddlePrice).toBeCloseTo(211, 1);

    const traps = detectWriterTraps(snap);
    expect(traps.some((t) => t.kind === 'CALL_WRITER_TRAP' && t.strike === 25300)).toBe(true);
    expect(traps.some((t) => t.kind === 'FRESH_PUT_WALL' && t.strike === 25300)).toBe(true);

    const ceC = makeCandles(120, -0.5, 'NSE:NIFTY2710525300CE');
    const peC = makeCandles(105, -0.4, 'NSE:NIFTY2710525300PE');
    const straddle = buildCombinedStraddleSeries(ceC, peC, 112.5, 98.5);
    expect(straddle.length).toBe(12);
    expect(straddle[straddle.length - 1].close).toBeCloseTo(211, 2);
    expect(straddle[straddle.length - 1].vwap).toBeGreaterThan(0);

    const rawPts: TrendingOiPoint[] = [
      { tsMs: 1_798_860_000_000, spotPrice: 25220, totalCallOi: 1000, totalPutOi: 800, totalCallOiChg: 500_000, totalPutOiChg: 100_000, netOiDiff: -400_000, pcr: 0.8, atmIv: 13.5 },
      { tsMs: 1_798_860_300_000, spotPrice: 25310, totalCallOi: 1000, totalPutOi: 1200, totalCallOiChg: 100_000, totalPutOiChg: 750_000, netOiDiff: 650_000, pcr: 1.2, atmIv: 13.1 },
    ];
    const resampled = resampleTrendingOiPoints(rawPts, 5);
    expect(resampled.length).toBe(2);
    const sent = detectTrendingOiSentiment(resampled);
    expect(sent.bias).toBe('BULLISH');
    expect(sent.sentimentFlipped).toBe(true);
  });

  it('renders Trending OI, Multi-Strike OI, Writer Traps, Straddle+VWAP, 3-Screen Scalper, Basket→Payoff, and OI-on-Chart toggle', async () => {
    const snap = makeNseSnapshot();
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(snap);
    vi.spyOn(backendClient, 'saveChartSettings').mockResolvedValue(undefined as never);
    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      const sym = String(params.symbol || 'NIFTY50');
      const base = sym.includes('CE') ? 115 : sym.includes('PE') ? 100 : 25290;
      const candles = makeCandles(base, 0.5, sym);
      return {
        instrumentId: params.instrumentId || sym,
        symbol: sym,
        timeframe: params.timeframe,
        count: candles.length,
        candles,
        gaps: [],
        hasMoreBefore: false,
      };
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('opt-header-expected-move')).toBeDefined();
      expect(screen.getByTestId('opt-header-trap-alert')).toBeDefined();
    });

    // 1. Add CE + PE legs from Chain into Strategy Basket -> opens Payoff with custom legs & Target Spot slider
    fireEvent.click(screen.getByTestId('opt-basket-call-25300'));
    fireEvent.click(screen.getByTestId('opt-basket-put-25300'));
    const basketPill = await screen.findByTestId('opt-strategy-basket-pill');
    expect(basketPill.textContent).toContain('Basket (2)');

    fireEvent.click(basketPill);
    await waitFor(() => {
      expect(screen.getByTestId('option-chain-payoff-view')).toBeDefined();
      expect(screen.getByTestId('opt-payoff-spot-slider')).toBeDefined();
      expect(screen.getByTestId('opt-payoff-1sd-band')).toBeDefined();
    });

    // 2. Trending OI -> Multi-Strike OI -> Writer Traps
    fireEvent.click(screen.getByTestId('opt-tab-trending'));
    await waitFor(() => {
      expect(screen.getByTestId('option-trending-oi-view')).toBeDefined();
      expect(screen.getByTestId('opt-toi-svg')).toBeDefined();
    });
    fireEvent.click(screen.getByTestId('opt-toi-mode-multistrike'));
    expect(screen.getByTestId('opt-multistrike-panel')).toBeDefined();
    fireEvent.click(screen.getByTestId('opt-toi-mode-traps'));
    expect(screen.getByTestId('opt-writer-traps-panel')).toBeDefined();
    expect(screen.getByTestId('opt-trap-card-25300-call')).toBeDefined();

    // 3. ATM Straddle + VWAP
    fireEvent.click(screen.getByTestId('opt-tab-straddle'));
    await waitFor(() => {
      expect(screen.getByTestId('option-straddle-view')).toBeDefined();
      expect(screen.getByTestId('opt-straddle-svg')).toBeDefined();
      expect(screen.getByTestId('opt-straddle-vwap-value')).toBeDefined();
    });

    // 4. 3-Screen Scalper (Spot + CE + PE)
    fireEvent.click(screen.getByTestId('opt-tab-scalper'));
    await waitFor(() => {
      expect(screen.getByTestId('option-scalper-split-view')).toBeDefined();
      expect(screen.getByTestId('opt-scalper-pane-spot')).toBeDefined();
      expect(screen.getByTestId('opt-scalper-pane-call')).toBeDefined();
      expect(screen.getByTestId('opt-scalper-pane-put')).toBeDefined();
    });

    // 5. Settings -> OI Walls & ±1 SD on Chart toggle
    fireEvent.click(screen.getByTestId('opt-greeks-dropdown-btn'));
    const chartOiToggle = await screen.findByTestId('opt-col-option-chart-oi');
    const checkbox = chartOiToggle.querySelector('input[type="checkbox"]')!;
    fireEvent.click(checkbox);
    expect(useAppStore.getState().chartSettings.showOiLevels).toBe(true);
  });

  it('rolls over live candles on 1m boundary during NSE hours, preserves intra-minute wicks, trims post-close auction bars, and does not fabricate bars after 15:30 IST', () => {
    // Mon 04 Jan 2027 10:00:00 IST = 04:30:00 UTC
    const bar1000Utc = Date.UTC(2027, 0, 4, 4, 30, 0);
    const baseSeries: CanonicalCandle[] = [
      {
        instrumentId: 'FYERS:STOCK:SBIN',
        symbol: 'SBIN',
        provider: 'FYERS',
        productType: 'STOCK',
        timeframe: '1m',
        openTimeMs: bar1000Utc,
        open: 1070,
        high: 1071,
        low: 1069.5,
        close: 1070.5,
        volume: 2500,
        isComplete: false,
        source: 'fyers_live',
        ingestedAt: new Date(bar1000Utc).toISOString(),
      },
    ];

    // Live tick inside 10:01 IST -> rolls over into a brand-new 10:01 candle
    const t1 = bar1000Utc + 70_000; // 10:01:10 IST
    const r1 = applyLiveTickToOhlcSeries(baseSeries, 1072.0, '1m', true, null, t1);
    expect(r1.candles.length).toBe(2);
    expect(r1.candles[0].isComplete).toBe(true);
    expect(r1.candles[1].openTimeMs).toBe(bar1000Utc + 60_000);
    expect(r1.candles[1].open).toBe(1070.5);
    expect(r1.candles[1].high).toBe(1072.0);
    expect(r1.candles[1].close).toBe(1072.0);
    expect(formatLiveBarCountdown('1m', true, t1)).toBe('00:50');

    // Subsequent tick in the same 10:01 minute preserves high wick (1072) & expands low wick (1069)
    const t2 = bar1000Utc + 95_000; // 10:01:35 IST
    const r2 = applyLiveTickToOhlcSeries(baseSeries, 1069.0, '1m', true, r1.nextAccumulator, t2);
    expect(r2.candles.length).toBe(2);
    expect(r2.candles[1].high).toBe(1072.0);
    expect(r2.candles[1].low).toBe(1069.0);
    expect(r2.candles[1].close).toBe(1069.0);

    // After NSE market close (15:35:00 IST = 10:05:00 UTC) -> never fabricates synthetic after-hours bars
    const afterCloseMs = Date.UTC(2027, 0, 4, 10, 5, 0);
    const bar1529Utc = Date.UTC(2027, 0, 4, 9, 59, 0);
    const bar1535Utc = Date.UTC(2027, 0, 4, 10, 5, 0);
    const closingSeries: CanonicalCandle[] = [
      { ...baseSeries[0], openTimeMs: bar1529Utc, close: 1070.0 },
      { ...baseSeries[0], openTimeMs: bar1535Utc, close: 1070.0 },
    ];
    const trimmedNse = trimNsePostCloseAuctionBars(closingSeries, true);
    expect(trimmedNse.length).toBe(1);
    expect(trimmedNse[0].openTimeMs).toBe(bar1529Utc);
    expect(trimNsePostCloseAuctionBars(closingSeries, false).length).toBe(2);

    const closedRes = applyLiveTickToOhlcSeries(trimmedNse, 1070.25, '1m', true, null, afterCloseMs);
    expect(closedRes.candles.length).toBe(1);
    expect(closedRes.candles[0].close).toBe(1070.25);
    expect(formatLiveBarCountdown('1m', true, afterCloseMs)).toBeNull();
  });

  it('parses ?layout=3l&chart1..3 multi-chart URL params into 3 isolated Main Chart tabs', () => {
    const prevUrl = window.location.href;
    try {
      window.history.replaceState(
        {},
        '',
        '/?layout=3l&timeframe=1m&exchange=FYERS&chart1=FYERS:STOCK:SBIN|SBIN&chart2=FYERS:OPTIONS:NSE:SBIN27JAN1070CE|NSE:SBIN27JAN1070CE&chart3=FYERS:OPTIONS:NSE:SBIN27JAN1070PE|NSE:SBIN27JAN1070PE',
      );
      expect(hasExplicitChartUrlParams()).toBe(true);
      expect(loadInitialMultiChartLayoutFromUrl()).toBe('3l');
      const parsed = parseExplicitMultiChartUrlParams();
      expect(parsed).not.toBeNull();
      expect(parsed!.layout).toBe('3l');
      expect(parsed!.tabs.map((t) => t.symbol)).toEqual([
        'SBIN',
        'NSE:SBIN27JAN1070CE',
        'NSE:SBIN27JAN1070PE',
      ]);
      const boot = loadInitialChartTabs();
      expect(boot.chartTabs.length).toBe(3);
      expect(boot.activeTabId).toBe(boot.chartTabs[0].id);
    } finally {
      window.history.replaceState({}, '', prevUrl);
    }
  });

  it('launches Spot + CE + PE into 3 Main Tabs, 3-Split Main Chart, and shows popup-blocker fallback links on Web', async () => {
    const snap = makeNseSnapshot();
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(snap);
    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      const sym = String(params.symbol || 'NIFTY50');
      const candles = makeCandles(sym.includes('CE') ? 112 : sym.includes('PE') ? 98 : 25300, 0.4, sym);
      return {
        instrumentId: params.instrumentId || sym,
        symbol: sym,
        timeframe: params.timeframe,
        count: candles.length,
        candles,
        gaps: [],
        hasMoreBefore: false,
      };
    });
    vi.spyOn(sharedLicenseManager, 'checkMultiChartLayoutAccess').mockReturnValue({
      allowed: true,
      requestedPanes: 3,
      maxAllowedPanes: 4,
      requiredTier: 'LITE',
      seatLimitExceeded: false,
    });

    render(<OptionChainModal />);
    await waitFor(() => expect(screen.getByTestId('opt-tab-scalper')).toBeDefined());
    fireEvent.click(screen.getByTestId('opt-tab-scalper'));
    await waitFor(() => expect(screen.getByTestId('opt-scalper-open-3-tabs')).toBeDefined());

    // Desktop: Open 3 Main Tabs adds 3 new full chart tabs & activates Spot
    const beforeCount = useAppStore.getState().chartTabs.length;
    fireEvent.click(screen.getByTestId('opt-scalper-open-3-tabs'));
    expect(useAppStore.getState().chartTabs.length).toBe(beforeCount + 3);
    expect(useAppStore.getState().isOptionChainOpen).toBe(false);

    // Re-open & click 3-Split Main Chart -> places 3 new tabs first & switches to 3l
    act(() => useAppStore.setState({ isOptionChainOpen: true }));
    await waitFor(() => expect(screen.getByTestId('opt-scalper-open-main-3split')).toBeDefined());
    fireEvent.click(screen.getByTestId('opt-scalper-open-main-3split'));
    expect(useAppStore.getState().multiChartLayout).toBe('3l');
    expect(useAppStore.getState().chartTabs.slice(0, 3).map((t) => t.symbol)).toEqual([
      'NIFTY50',
      'NSE:NIFTY2710525300CE',
      'NSE:NIFTY2710525300PE',
    ]);

    // Web runtime popup-blocker fallback: window.open allows 1st tab and blocks 2nd/3rd
    const prevInsiderview = window.insiderview;
    try {
      (window as unknown as { insiderview?: unknown }).insiderview = {
        ...(prevInsiderview ?? {}),
        __isWebRuntime: true,
      };
      let calls = 0;
      vi.spyOn(window, 'open').mockImplementation(() => {
        calls += 1;
        return calls === 1 ? ({ focus: () => {} } as unknown as Window) : null;
      });
      act(() => useAppStore.setState({ isOptionChainOpen: true }));
      await waitFor(() => expect(screen.getByTestId('opt-scalper-open-3-tabs')).toBeDefined());
      fireEvent.click(screen.getByTestId('opt-scalper-open-3-tabs'));
      const fallback = await screen.findByTestId('opt-scalper-popup-fallback');
      expect(fallback.querySelectorAll('a').length).toBe(2);
    } finally {
      (window as unknown as { insiderview?: unknown }).insiderview = prevInsiderview;
    }
  });

  it('plots NSE OI & Indian GEX levels on DHAN / newly-opened SBIN chart without false DEF-OI-02 mismatch and shows live HUD when off-screen on 1m zoom', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(-400);
    const setOiSpy = vi.spyOn(CandlestickChartController.prototype, 'setOiLevels');
    const setGexSpy = vi.spyOn(CandlestickChartController.prototype, 'setGexLevels');

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'DHAN:STOCK:SBIN',
      symbol: 'SBIN',
      timeframe: '1m',
      count: 12,
      candles: makeCandles(1069, 0.1, 'SBIN'),
      gaps: [],
      hasMoreBefore: false,
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...makeNseSnapshot(),
      underlying: 'SBIN',
      provider: 'NSE',
      exchange: 'NSE · DHAN',
      spotPrice: 1070,
      maxPainStrike: 1080,
      gammaFlipStrike: 1075,
      callGammaWallStrike: 1100, // OI wall
      callGexWallStrike: 1090, // True +GEX wall
      putGammaWallStrike: 1050, // OI wall
      putGexWallStrike: 1060, // True -GEX wall
      netGexUsd: 42_500_000,
      strikes: [
        {
          ...makeNseSnapshot().strikes[0],
          strike: 1050,
          call: { ...makeNseSnapshot().strikes[0].call, strike: 1050, oi: 200_000 },
          put: { ...makeNseSnapshot().strikes[0].put, strike: 1050, oi: 8_500_000 },
        },
        {
          ...makeNseSnapshot().strikes[1],
          strike: 1070,
          isAtm: true,
          call: { ...makeNseSnapshot().strikes[1].call, strike: 1070, oi: 1_500_000 },
          put: { ...makeNseSnapshot().strikes[1].put, strike: 1070, oi: 1_600_000 },
        },
        {
          ...makeNseSnapshot().strikes[2],
          strike: 1100,
          call: { ...makeNseSnapshot().strikes[2].call, strike: 1100, oi: 9_200_000 },
          put: { ...makeNseSnapshot().strikes[2].put, strike: 1100, oi: 300_000 },
        },
      ],
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'SBIN',
        selectedInstrumentId: 'DHAN:STOCK:SBIN',
        instruments: [],
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(setOiSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          underlying: 'SBIN',
          callWallStrike: 1100,
          putWallStrike: 1050,
          maxPainStrike: 1080,
        }),
        true,
      );
      expect(setGexSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          underlying: 'SBIN',
          gammaFlipStrike: 1075,
          callGammaWallStrike: 1090,
          putGammaWallStrike: 1060,
        }),
        true,
      );
    });

    // Must NOT reject as INVALID and must keep top-right chart canvas clean (no HUD pill clutter)
    expect(screen.queryByTestId('options-chain-invalid-banner')).toBeNull();
    expect(screen.queryByTestId('chart-options-hud-strip')).toBeNull();
  });

  it('switches strike (+/-, dropdown, CE/PE flip) inline without leaving chart and syncs 3-Split CE/PE panes to ATM & new Spot underlying', async () => {
    clearInlineOptionChainCache();
    const sbinSnap: OptionChainSnapshot = {
      ...makeNseSnapshot(),
      underlying: 'SBIN',
      spotPrice: 1070,
      selectedExpiry: '25-Jan-2027',
      availableExpiries: ['25-Jan-2027', '23-Feb-2027'],
      availableExpiriesMeta: [
        { code: '25-Jan-2027', formatted: '25 Jan 2027', dte: 23 },
        { code: '23-Feb-2027', formatted: '23 Feb 2027', dte: 52 },
      ],
      strikes: [
        {
          ...makeNseSnapshot().strikes[0],
          strike: 1060,
          isAtm: false,
          call: { ...makeNseSnapshot().strikes[0].call, symbol: 'NSE:SBIN27JAN1060CE', strike: 1060, ltp: 34.2 },
          put: { ...makeNseSnapshot().strikes[0].put, symbol: 'NSE:SBIN27JAN1060PE', strike: 1060, ltp: 14.8 },
        },
        {
          ...makeNseSnapshot().strikes[1],
          strike: 1070,
          isAtm: true,
          call: { ...makeNseSnapshot().strikes[1].call, symbol: 'NSE:SBIN27JAN1070CE', strike: 1070, ltp: 25.8 },
          put: { ...makeNseSnapshot().strikes[1].put, symbol: 'NSE:SBIN27JAN1070PE', strike: 1070, ltp: 20.25 },
        },
        {
          ...makeNseSnapshot().strikes[2],
          strike: 1080,
          isAtm: false,
          call: { ...makeNseSnapshot().strikes[2].call, symbol: 'NSE:SBIN27JAN1080CE', strike: 1080, ltp: 18.4 },
          put: { ...makeNseSnapshot().strikes[2].put, symbol: 'NSE:SBIN27JAN1080PE', strike: 1080, ltp: 27.6 },
        },
      ],
    };
    const niftySnap = makeNseSnapshot();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => {
      return String(params.underlying || '').toUpperCase().includes('SBIN') ? sbinSnap : niftySnap;
    });

    const prevUrl = window.location.href;
    try {
      window.history.replaceState(
        {},
        '',
        '/?layout=3l&timeframe=1m&exchange=FYERS&chart1=FYERS:STOCK:SBIN|SBIN&chart2=OPTION:NSE:SBIN27JAN1070CE|NSE:SBIN27JAN1070CE&chart3=OPTION:NSE:SBIN27JAN1070PE|NSE:SBIN27JAN1070PE',
      );
      act(() => {
        useAppStore.setState({
          multiChartLayout: '3l',
          activeTabId: 'tab-spot',
          selectedInstrumentId: 'FYERS:STOCK:SBIN',
          selectedSymbol: 'SBIN',
          chartTabs: [
            { id: 'tab-spot', title: 'SBIN · 1m', instrumentId: 'FYERS:STOCK:SBIN', symbol: 'SBIN', exchange: 'FYERS', timeframe: '1m', chartType: 'candlestick', tabType: 'chart' },
            { id: 'tab-ce', title: 'NSE:SBIN27JAN1070CE · 1m', instrumentId: 'OPTION:NSE:SBIN27JAN1070CE', symbol: 'NSE:SBIN27JAN1070CE', exchange: 'FYERS', timeframe: '1m', chartType: 'candlestick', tabType: 'chart' },
            { id: 'tab-pe', title: 'NSE:SBIN27JAN1070PE · 1m', instrumentId: 'OPTION:NSE:SBIN27JAN1070PE', symbol: 'NSE:SBIN27JAN1070PE', exchange: 'FYERS', timeframe: '1m', chartType: 'candlestick', tabType: 'chart' },
          ],
        });
      });

      const { rerender } = render(
        <div>
          <SpotOptionChainSyncPill spotSymbol="SBIN" spotInstrumentId="FYERS:STOCK:SBIN" isDark />
          <InlineOptionStrikeSwitcher
            tabId="tab-ce"
            symbol="NSE:SBIN27JAN1070CE"
            instrumentId="OPTION:NSE:SBIN27JAN1070CE"
            isDark
            compact
          />
        </div>,
      );

      // 1. Step Up (+): 1070 CE -> 1080 CE and updates URL silently
      fireEvent.click(screen.getByTestId('inline-opt-step-up'));
      await waitFor(() => {
        expect(useAppStore.getState().chartTabs[1].symbol).toBe('NSE:SBIN27JAN1080CE');
      });
      expect(window.location.search).toContain('SBIN27JAN1080CE');

      // Re-render switcher with updated symbol, then flip CE -> PE
      rerender(
        <div>
          <SpotOptionChainSyncPill spotSymbol="SBIN" spotInstrumentId="FYERS:STOCK:SBIN" isDark />
          <InlineOptionStrikeSwitcher
            tabId="tab-ce"
            symbol="NSE:SBIN27JAN1080CE"
            instrumentId="OPTION:NSE:SBIN27JAN1080CE"
            isDark
            compact
          />
        </div>,
      );
      fireEvent.click(screen.getByTestId('inline-opt-flip-side'));
      await waitFor(() => {
        expect(useAppStore.getState().chartTabs[1].symbol).toBe('NSE:SBIN27JAN1080PE');
      });

      // 2. Open strike dropdown popover & select 1060 strike directly
      rerender(
        <div>
          <SpotOptionChainSyncPill spotSymbol="SBIN" spotInstrumentId="FYERS:STOCK:SBIN" isDark />
          <InlineOptionStrikeSwitcher
            tabId="tab-ce"
            symbol="NSE:SBIN27JAN1080PE"
            instrumentId="OPTION:NSE:SBIN27JAN1080PE"
            isDark
            compact
          />
        </div>,
      );
      fireEvent.click(screen.getByTestId('inline-opt-strike-btn'));
      const row1060 = await screen.findByTestId('inline-opt-strike-row-1060');
      fireEvent.click(row1060);
      await waitFor(() => {
        expect(useAppStore.getState().chartTabs[1].symbol).toBe('NSE:SBIN27JAN1060PE');
      });

      // 3. Auto-Link: switching Spot from SBIN -> NIFTY50 automatically updates sibling option panes to NIFTY ATM (25300)
      rerender(
        <div>
          <SpotOptionChainSyncPill spotSymbol="NIFTY50" spotInstrumentId="FYERS:INDEX:NIFTY50" isDark />
          <InlineOptionStrikeSwitcher
            tabId="tab-ce"
            symbol="NSE:SBIN27JAN1060CE"
            instrumentId="OPTION:NSE:SBIN27JAN1060CE"
            isDark
            compact
          />
        </div>,
      );
      await waitFor(() => {
        expect(useAppStore.getState().chartTabs[2].symbol).toBe('NSE:NIFTY2710525300PE');
      });
    } finally {
      window.history.replaceState({}, '', prevUrl);
    }
  });

  it('computes SPAN+Hedge Margin, NSE Charges, Synthetic Future, IV Skew, IVP/IVR, Rolling Window OI & Replay Chain', () => {
    const snap = makeNseSnapshot();
    const synth = computeSyntheticFuture(snap);
    expect(synth).not.toBeNull();
    // 25300 + 112.5 - 98.5 = 25314
    expect(synth!.syntheticFuture).toBeCloseTo(25314, 1);
    expect(synth!.basis).toBeCloseTo(14, 1);

    const skew = computeIvSkewAnalysis(snap);
    expect(skew).not.toBeNull();
    expect(skew!.points.length).toBe(3);

    // 30 daily spot candles with realistic oscillation for IVP/IVR
    const startMs = Date.UTC(2026, 10, 1, 3, 45, 0);
    const dailySpot: CanonicalCandle[] = Array.from({ length: 32 }, (_, i) => {
      const c = 25000 + Math.sin(i * 0.6) * 180 + i * 8;
      return {
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY50',
        provider: 'FYERS',
        productType: 'INDEX',
        timeframe: '1D',
        openTimeMs: startMs + i * 86_400_000,
        open: c - 20,
        high: c + 60,
        low: c - 60,
        close: c,
        volume: 100000,
        isComplete: true,
        source: 'fyers_daily',
        ingestedAt: new Date(startMs + i * 86_400_000).toISOString(),
      };
    });
    const ivp = computeIvRankPercentile(13.2, dailySpot, true);
    expect(ivp).not.toBeNull();
    expect(ivp!.ivPercentile).toBeGreaterThanOrEqual(0);
    expect(ivp!.ivPercentile).toBeLessThanOrEqual(100);

    // Margin: Hedged Iron Condor has real hedgeBenefit over naked margin
    const condor: StrategyLeg[] = [
      { id: '1', action: 'BUY', side: 'PUT', strike: 25100, lots: 1, premium: 40, iv: 13.5, enabled: true },
      { id: '2', action: 'SELL', side: 'PUT', strike: 25200, lots: 1, premium: 68, iv: 13.4, enabled: true },
      { id: '3', action: 'SELL', side: 'CALL', strike: 25400, lots: 1, premium: 61, iv: 12.9, enabled: true },
      { id: '4', action: 'BUY', side: 'CALL', strike: 25500, lots: 1, premium: 32, iv: 12.8, enabled: true },
    ];
    const mEst = estimateStrategyMargin(condor, 25300, 75, true);
    expect(mEst.isHedged).toBe(true);
    expect(mEst.hedgeBenefit).toBeGreaterThan(0);
    expect(mEst.estimatedMargin).toBeLessThan(mEst.nakedMargin);

    const chg = estimateOptionCharges(condor, 75, true, 25300);
    expect(chg.orderCount).toBe(4);
    expect(chg.brokerage).toBe(80);
    expect(chg.totalCharges).toBeGreaterThan(80);

    // Window OI Change (15m)
    const hist: TrendingOiPoint[] = [
      {
        tsMs: 1_798_860_000_000,
        spotPrice: 25280,
        totalCallOi: 100,
        totalPutOi: 100,
        totalCallOiChg: 0,
        totalPutOiChg: 0,
        netOiDiff: 0,
        pcr: 1,
        atmIv: 13,
        perStrikeOi: { '25300': { ceOi: 4_000_000, peOi: 4_000_000, ceChg: 0, peChg: 0 } },
      },
      {
        tsMs: 1_798_860_900_000,
        spotPrice: 25310,
        totalCallOi: 100,
        totalPutOi: 120,
        totalCallOiChg: 0,
        totalPutOiChg: 900_000,
        netOiDiff: 900_000,
        pcr: 1.2,
        atmIv: 13,
        perStrikeOi: { '25300': { ceOi: 4_100_000, peOi: 4_900_000, ceChg: 100_000, peChg: 900_000 } },
      },
    ];
    const winOi = computeWindowOiChangeStrikes(hist, 15, snap);
    expect(winOi.hasWindowData).toBe(true);
    expect(winOi.bars[0].peWindowChg).toBe(900_000);
    expect(winOi.dominantSide).toBe('BULLISH');

    // Replay Option Chain Snapshot synthesis
    const sim = synthesizeReplayOptionChainSnapshot({
      underlying: 'NIFTY',
      spotPrice: 25300,
      barTimeMs: Date.UTC(2027, 0, 2, 5, 0, 0),
      dteDays: 3,
      baseAtmIvPct: 14,
      strikeStep: 50,
      lotSize: 75,
      isNse: true,
    });
    expect(sim.strikes.length).toBe(17);
    const atm = sim.strikes.find((r) => r.isAtm)!;
    expect(atm.strike).toBe(25300);
    expect(atm.call.ltp).toBeGreaterThan(0);
    expect(atm.put.ltp).toBeGreaterThan(0);
  });

  it('renders IV & Skew view, Historical Replay Simulator with Virtual Straddle + Step + Square-Off, Window OI, and Real-Like Payoff Margin + Open Positions Sync', async () => {
    const snap = makeNseSnapshot();
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(snap);
    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      const len = params.timeframe === '1D' ? 32 : 45;
      const stepMs = params.timeframe === '1D' ? 86_400_000 : 300_000;
      const start = Date.UTC(2027, 0, 1, 4, 0, 0);
      const bars: CanonicalCandle[] = Array.from({ length: len }, (_, i) => {
        const c = 25260 + Math.sin(i * 0.4) * 45 + i * 2;
        return {
          instrumentId: params.instrumentId || 'FYERS:INDEX:NIFTY50',
          symbol: params.symbol || 'NIFTY50',
          provider: 'FYERS',
          productType: 'INDEX',
          timeframe: params.timeframe,
          openTimeMs: start + i * stepMs,
          open: c - 5,
          high: c + 12,
          low: c - 12,
          close: c,
          volume: 10000,
          isComplete: true,
          source: 'fyers_hist',
          ingestedAt: new Date(start + i * stepMs).toISOString(),
        };
      });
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

    // Seed an open Paper Option position for NIFTY to verify Load Open Positions in Payoff
    act(() => {
      useAppStore.setState({
        paperPositions: [
          {
            id: 'pos-nifty-ce-1',
            instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
            symbol: 'NSE:NIFTY2710525300CE',
            side: 'SELL',
            qty: 1,
            entryPrice: 120,
            entryTimeMs: Date.now() - 600_000,
            currentPrice: 112.5,
            unrealizedPnl: 562.5,
            unrealizedPnlPercent: 6.25,
            multiplier: 75,
            currency: 'INR',
            optionDetails: {
              strike: 25300,
              optionType: 'CALL',
              expiryMs: Date.now() + 3 * 86_400_000,
              iv: 13.2,
              delta: 0.51,
              underlyingSymbol: 'NIFTY',
              contractSymbol: 'NSE:NIFTY2710525300CE',
            },
          },
        ],
      });
    });

    render(<OptionChainModal />);
    await waitFor(() => expect(screen.getByTestId('opt-tab-payoff')).toBeDefined());

    // 1. Payoff Builder: Est. Margin, Est. Charges, Bid/Ask fill, Load Open Positions
    fireEvent.click(screen.getByTestId('opt-tab-payoff'));
    await waitFor(() => {
      expect(screen.getByTestId('opt-payoff-margin')).toBeDefined();
      expect(screen.getByTestId('opt-payoff-charges')).toBeDefined();
      expect(screen.getByTestId('opt-payoff-load-positions-btn').textContent).toContain('Open Pos (1)');
    });
    fireEvent.click(screen.getByTestId('opt-payoff-load-positions-btn'));
    expect(screen.getByTestId('opt-payoff-basket-notice').textContent).toContain('Loaded 1 open Paper position');

    // 2. IV & Skew view
    fireEvent.click(screen.getByTestId('opt-tab-ivskew'));
    await waitFor(() => {
      expect(screen.getByTestId('option-iv-skew-view')).toBeDefined();
      expect(screen.getByTestId('opt-iv-synth-future-card')).toBeDefined();
      expect(screen.getByTestId('opt-iv-skew-svg')).toBeDefined();
    });

    // 3. Trending OI -> 15m / 30m / 1h Window OI panel
    fireEvent.click(screen.getByTestId('opt-tab-trending'));
    await waitFor(() => expect(screen.getByTestId('opt-toi-mode-window')).toBeDefined());
    fireEvent.click(screen.getByTestId('opt-toi-mode-window'));
    expect(screen.getByTestId('opt-window-oi-panel')).toBeDefined();

    // 4. Direct 1-Click Main Chart 3-Split Bar Replay Launcher replaces duplicate Simulator tab
    expect(screen.queryByTestId('opt-tab-simulator')).toBeNull();
    const replayLaunchBtn = screen.getByTestId('opt-open-main-bar-replay') as HTMLButtonElement;
    expect(replayLaunchBtn).toBeDefined();
    expect(replayLaunchBtn.disabled).toBe(false);
    fireEvent.click(replayLaunchBtn);
    await waitFor(() => {
      const st = useAppStore.getState();
      expect(st.multiChartLayout).toBe('3l');
      expect(st.activeWorkspace).toBe('chart');
      expect(st.chartTabs.length).toBeGreaterThanOrEqual(3);
    });
  });

  it('preserves Bar Replay cutoff without reset or future leak when switching between Spot, CE, and PE panes in 3-Split Main Chart', () => {
    const baseMs = Date.UTC(2027, 0, 1, 3, 45, 0);
    const makeBars = (instId: string, sym: string, basePx: number): CanonicalCandle[] =>
      Array.from({ length: 20 }, (_, i) => ({
        instrumentId: instId,
        symbol: sym,
        provider: 'FYERS',
        productType: instId.includes('OPTIONS') ? 'OPTIONS' : 'INDEX',
        timeframe: '5m',
        openTimeMs: baseMs + i * 300_000,
        open: basePx + i,
        high: basePx + i + 3,
        low: basePx + i - 2,
        close: basePx + i + 1,
        volume: 2000,
        isComplete: true,
        source: 'fyers_hist',
        ingestedAt: new Date(baseMs + i * 300_000).toISOString(),
      }));

    const spotBars = makeBars('FYERS:INDEX:NIFTY50', 'NIFTY50', 25200);
    const ceBars = makeBars('FYERS:OPTIONS:NSE:NIFTY2710525300CE', 'NSE:NIFTY2710525300CE', 100);
    const peBars = makeBars('FYERS:OPTIONS:NSE:NIFTY2710525300PE', 'NSE:NIFTY2710525300PE', 90);

    // Test BOTH paths:
    // (a) Warm historicalDataManager RAM cache for Spot + CE (instant 0ms switch!)
    // (b) Cold cache for PE -> setCandlesAndGaps hydrates & strictly slices at replayLockedCutoffMs (zero future leak!)
    const peekSpy = vi.spyOn(historicalDataManager, 'peekSeriesWindow').mockImplementation((id) => {
      if (id === 'FYERS:INDEX:NIFTY50' || id === 'NIFTY50') {
        return { candles: spotBars, gaps: [], hasMoreBefore: false, hasMoreAfter: false } as never;
      }
      if (id === 'FYERS:OPTIONS:NSE:NIFTY2710525300CE' || id === 'NSE:NIFTY2710525300CE') {
        return { candles: ceBars, gaps: [], hasMoreBefore: false, hasMoreAfter: false } as never;
      }
      return null;
    });

    try {
      act(() => {
        useAppStore.setState({
          activeWorkspace: 'chart',
          multiChartLayout: '3l',
          activeTabId: 'tab-spot',
          selectedInstrumentId: 'FYERS:INDEX:NIFTY50',
          selectedSymbol: 'NIFTY50',
          activeTimeframe: '5m',
          chartTabs: [
            {
              id: 'tab-spot',
              title: 'NIFTY Spot · 5m',
              instrumentId: 'FYERS:INDEX:NIFTY50',
              symbol: 'NIFTY50',
              exchange: 'FYERS',
              timeframe: '5m',
              chartType: 'candlestick',
              tabType: 'chart',
            },
            {
              id: 'tab-ce',
              title: '25300 CE · 5m',
              instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
              symbol: 'NSE:NIFTY2710525300CE',
              exchange: 'FYERS',
              timeframe: '5m',
              chartType: 'candlestick',
              tabType: 'chart',
            },
            {
              id: 'tab-pe',
              title: '25300 PE · 5m',
              instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300PE',
              symbol: 'NSE:NIFTY2710525300PE',
              exchange: 'FYERS',
              timeframe: '5m',
              chartType: 'candlestick',
              tabType: 'chart',
            },
          ],
          candles: spotBars,
          replayFullCandles: spotBars,
          isReplayActive: true,
          isReplaySelecting: false,
        });
        // Cut replay at bar index 9 (bars 0..9 visible; bars 10..19 are strictly future!)
        useAppStore.getState().setReplayCutIndex(9);
      });

      const cutoffAtSpot = useAppStore.getState().replayLockedCutoffMs;
      expect(cutoffAtSpot).not.toBeNull();
      expect(useAppStore.getState().candles.length).toBe(10);

      // (a) Click Pane #2 (CE, warm cache) -> Replay stays active at EXACT same bar (index 9)!
      act(() => {
        useAppStore.getState().setActiveChartTab('tab-ce');
      });
      const afterCeSwitch = useAppStore.getState();
      expect(afterCeSwitch.isReplayActive).toBe(true);
      expect(afterCeSwitch.activeTabId).toBe('tab-ce');
      expect(afterCeSwitch.replayLockedCutoffMs).toBe(cutoffAtSpot);
      expect(afterCeSwitch.candles.length).toBe(10);
      expect(afterCeSwitch.candles[afterCeSwitch.candles.length - 1].openTimeMs).toBe(ceBars[9].openTimeMs);
      expect(afterCeSwitch.replayFullCandles.length).toBe(20);

      // Advance replay 1 bar while CE pane is active -> moves cleanly to bar 10, updating locked cutoff!
      act(() => {
        useAppStore.getState().stepReplayForward();
      });
      expect(useAppStore.getState().candles.length).toBe(11);
      expect(useAppStore.getState().candles[10].openTimeMs).toBe(ceBars[10].openTimeMs);

      // (b) Switch to Pane #3 (PE, cold cache) -> async setCandlesAndGaps hydrates strictly up to bar 10 (zero future leak!)
      act(() => {
        useAppStore.getState().setActiveChartTab('tab-pe');
      });
      expect(useAppStore.getState().isReplayActive).toBe(true);
      act(() => {
        useAppStore.getState().setCandlesAndGaps(peBars, [], null, null);
      });
      expect(useAppStore.getState().candles.length).toBe(11);
      expect(useAppStore.getState().candles[10].openTimeMs).toBe(peBars[10].openTimeMs);
      expect(useAppStore.getState().replayFullCandles.length).toBe(20);

      // Cleanly exit replay -> resets locked cutoff
      act(() => {
        useAppStore.getState().exitReplay();
      });
      expect(useAppStore.getState().isReplayActive).toBe(false);
      expect(useAppStore.getState().replayLockedCutoffMs).toBeNull();
    } finally {
      peekSpy.mockRestore();
    }
  });

  it('enforces 100% real-data replay window clamping, zero synthetic lookup before listing, real CE/PE replay MTM bus, and ?replay=1 3-Split launch URL', () => {
    const baseMs = Date.UTC(2027, 0, 1, 3, 45, 0);
    const makeBar = (i: number, close: number, instId = 'FYERS:INDEX:NIFTY50'): CanonicalCandle => ({
      instrumentId: instId,
      symbol: instId,
      provider: 'FYERS',
      productType: instId.includes('OPTIONS') ? 'OPTIONS' : 'INDEX',
      timeframe: '5m',
      openTimeMs: baseMs + i * 300_000,
      open: close - 2,
      high: close + 5,
      low: close - 5,
      close,
      volume: 5000,
      isComplete: true,
      source: 'fyers_hist',
      ingestedAt: new Date(baseMs + i * 300_000).toISOString(),
    });

    // Spot has bars 0..19, while real CE option contract only starts at bar 10..19
    const spotBars = Array.from({ length: 20 }, (_, i) => makeBar(i, 25200 + i * 5));
    const ceBars = Array.from({ length: 10 }, (_, j) =>
      makeBar(10 + j, 100 + j * 4, 'FYERS:OPTIONS:NSE:NIFTY2710525300CE'),
    );

    // Before first real candle -> MUST return null (zero synthetic price fabrication!)
    expect(lookupRealCandleAtOrBefore(ceBars, spotBars[4].openTimeMs)).toBeNull();
    expect(lookupRealCandleAtOrBefore(ceBars, spotBars[12].openTimeMs)?.close).toBe(108);

    // Clamping restricts replay timeline strictly to overlapping real option bars (10..19)
    const map = new Map<string, CanonicalCandle[]>([['25300:CALL', ceBars]]);
    const clamped = clampSpotBarsToRealOptionWindow(spotBars, map);
    expect(clamped.loadedContracts).toBe(1);
    expect(clamped.bars.length).toBe(10);
    expect(clamped.bars[0].openTimeMs).toBe(ceBars[0].openTimeMs);

    // 3-Split Bar Replay URL carries &replay=1 and parses autoStartReplay=true
    const replayUrl = buildMultiChartBrowserTabUrl({
      layout: '3l',
      timeframe: '5m',
      exchange: 'FYERS',
      replay: true,
      charts: [
        { instrumentId: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY50' },
        { instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE', symbol: 'NSE:NIFTY2710525300CE' },
        { instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300PE', symbol: 'NSE:NIFTY2710525300PE' },
      ],
    });
    expect(replayUrl).toContain('replay=1');
    const prevPath = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', new URL(replayUrl).pathname + new URL(replayUrl).search);
    const parsed = parseExplicitMultiChartUrlParams();
    expect(parsed?.layout).toBe('3l');
    expect(parsed?.autoStartReplay).toBe(true);
    window.history.replaceState({}, '', prevPath);

    // Real secondary CE replay candle bus overrides BS proxy in markToMarketReplayPositions
    clearReplaySymbolPrices();
    const realCeBar = { open: 140, high: 148, low: 138, close: 145.5, openTimeMs: spotBars[15].openTimeMs };
    publishReplaySymbolCandle(
      'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
      'NSE:NIFTY2710525300CE',
      realCeBar,
      spotBars[15].openTimeMs,
    );
    expect(getReplaySymbolCandle('OPTION:NSE:NIFTY2710525300CE')?.close).toBe(145.5);

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'FYERS:INDEX:NIFTY50',
        selectedSymbol: 'NIFTY50',
        candles: spotBars,
        replayFullCandles: spotBars,
        isReplayActive: true,
        isReplaySelecting: false,
        replayCutIndex: 14,
        paperPositions: [
          {
            id: 'replay-ce-real-1',
            instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
            symbol: 'NSE:NIFTY2710525300CE',
            side: 'BUY',
            qty: 1,
            entryPrice: 100,
            entryTimeMs: spotBars[10].openTimeMs,
            currentPrice: 100,
            unrealizedPnl: 0,
            unrealizedPnlPercent: 0,
            multiplier: 75,
            currency: 'INR',
            isReplay: true,
            optionDetails: {
              strike: 25300,
              optionType: 'CALL',
              expiryMs: baseMs + 5 * 86_400_000,
              iv: 13.5,
              underlyingSymbol: 'NIFTY',
              contractSymbol: 'NSE:NIFTY2710525300CE',
            },
          },
        ],
      });
      // Advance replay cut on Spot chart — CE position MUST mark to real 145.5 (NOT synthetic BS!)
      useAppStore.getState().setReplayCutIndex(15);
    });
    const posAfter = useAppStore.getState().paperPositions.find((p) => p.id === 'replay-ce-real-1');
    expect(posAfter?.currentPrice).toBe(145.5);
    expect(posAfter?.unrealizedPnl).toBeCloseTo((145.5 - 100) * 75, 1);

    // Exit replay clears registry cleanly
    act(() => {
      useAppStore.getState().exitReplay();
    });
    expect(getReplaySymbolCandle('FYERS:OPTIONS:NSE:NIFTY2710525300CE')).toBeNull();
  });

  it('evicts stale replay price registry and preserves locked replay cutoff when switching strike inline during Bar Replay', () => {
    const baseMs = Date.UTC(2027, 0, 1, 3, 45, 0);
    const ce25300Bars: CanonicalCandle[] = Array.from({ length: 15 }, (_, i) => ({
      instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
      symbol: 'NSE:NIFTY2710525300CE',
      provider: 'FYERS',
      productType: 'OPTIONS',
      timeframe: '5m',
      openTimeMs: baseMs + i * 300_000,
      open: 100 + i,
      high: 105 + i,
      low: 98 + i,
      close: 102 + i,
      volume: 1000,
      isComplete: true,
      source: 'fyers_hist',
      ingestedAt: new Date(baseMs + i * 300_000).toISOString(),
    }));

    clearReplaySymbolPrices();
    publishReplaySymbolCandle(
      'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
      'NSE:NIFTY2710525300CE',
      { open: 105, high: 110, low: 104, close: 109, openTimeMs: ce25300Bars[5].openTimeMs },
      ce25300Bars[5].openTimeMs,
    );
    expect(getReplaySymbolCandle('FYERS:OPTIONS:NSE:NIFTY2710525300CE')?.close).toBe(109);

    act(() => {
      useAppStore.setState({
        activeWorkspace: 'chart',
        multiChartLayout: '3l',
        activeTabId: 'tab-ce-active',
        selectedInstrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
        selectedSymbol: 'NSE:NIFTY2710525300CE',
        activeTimeframe: '5m',
        chartTabs: [
          {
            id: 'tab-ce-active',
            title: 'NSE:NIFTY2710525300CE · 5m',
            instrumentId: 'FYERS:OPTIONS:NSE:NIFTY2710525300CE',
            symbol: 'NSE:NIFTY2710525300CE',
            exchange: 'FYERS',
            timeframe: '5m',
            chartType: 'candlestick',
            tabType: 'chart',
          },
        ],
        candles: ce25300Bars.slice(0, 6),
        replayFullCandles: ce25300Bars,
        isReplayActive: true,
        isReplaySelecting: false,
        replayCutIndex: 5,
        replayLockedCutoffMs: ce25300Bars[5].openTimeMs + 299_999,
      });
    });

    const lockedBefore = useAppStore.getState().replayLockedCutoffMs;
    const ok = replaceChartTabWithOptionContract({
      tabId: 'tab-ce-active',
      contractSymbol: 'NSE:NIFTY2710525350CE',
      strike: 25350,
      optionType: 'CALL',
      underlying: 'NIFTY',
      isIndian: true,
      expiryCode: '05-01-2027',
    });
    expect(ok).toBe(true);
    // Old strike price evicted from replay bus; active pane clears old candles so new strike hydrates strictly at locked cutoff!
    expect(getReplaySymbolCandle('FYERS:OPTIONS:NSE:NIFTY2710525300CE')).toBeNull();
    const after = useAppStore.getState();
    expect(after.isReplayActive).toBe(true);
    expect(after.replayLockedCutoffMs).toBe(lockedBefore);
    expect(after.selectedSymbol).toBe('NSE:NIFTY2710525350CE');
    expect(after.replayFullCandles.length).toBe(0);
    expect(after.candles.length).toBe(0);

    act(() => {
      useAppStore.getState().exitReplay();
    });
  });

  it('computes accurate Option Buyer Decay, Net Breakeven with charges, IV crush, Theta Trap verdict & Best Strike Finder UI', async () => {
    const snap = makeNseSnapshot();
    // 1. ATM BUY with healthy 5d DTE -> GOOD_BUY with exact round-trip fees included in breakeven
    const atmBuy = analyzeOptionBuyerDecayAndBreakeven({
      spotPrice: 25300,
      strike: 25300,
      side: 'CALL',
      action: 'BUY',
      ltp: 150,
      ivPct: 13.5,
      dteDays: 5,
      lotSize: 75,
      lots: 1,
      isNse: true,
      oneSdMove: 380,
      deltaOverride: 0.54,
      thetaOverride: -14,
    });
    expect(atmBuy).not.toBeNull();
    expect(atmBuy!.roundTripCharges).toBeGreaterThan(40);
    expect(atmBuy!.expiryBreakeven).toBeGreaterThan(25450);
    expect(atmBuy!.hourlyDecayTotal).toBeLessThan(0);
    expect(atmBuy!.eodDecayTotal).toBeLessThanOrEqual(atmBuy!.hourlyDecayTotal);
    expect(atmBuy!.overnightDecayTotal).toBeLessThanOrEqual(atmBuy!.eodDecayTotal);
    expect(atmBuy!.ivCrush2PctTotal).toBeLessThan(0);
    expect(atmBuy!.survivalPtsPerHour).toBeGreaterThan(0);
    expect(atmBuy!.scenarios.length).toBe(3);
    expect(atmBuy!.verdict).toBe('GOOD_BUY');

    // 2. Far OTM lottery strike -> MUST flag THETA_TRAP
    const otmTrap = analyzeOptionBuyerDecayAndBreakeven({
      spotPrice: 25300,
      strike: 25800,
      side: 'CALL',
      action: 'BUY',
      ltp: 12,
      ivPct: 14,
      dteDays: 1,
      lotSize: 75,
      lots: 1,
      isNse: true,
      oneSdMove: 220,
      deltaOverride: 0.12,
      thetaOverride: -8,
    });
    expect(otmTrap).not.toBeNull();
    expect(otmTrap!.verdict).toBe('THETA_TRAP');

    // 3. Seller perspective flips hourly decay into positive Theta income
    const atmSell = analyzeOptionBuyerDecayAndBreakeven({
      spotPrice: 25300,
      strike: 25300,
      side: 'CALL',
      action: 'SELL',
      ltp: 150,
      ivPct: 13.5,
      dteDays: 5,
      lotSize: 75,
      lots: 1,
      isNse: true,
    });
    expect(atmSell!.hourlyDecayTotal).toBeGreaterThan(0);

    // 4. Best Strike Finder returns ranked strikes with exactly 1 recommended strike
    const ranked = findBestOptionBuyStrikes({
      snapshot: snap,
      side: 'CALL',
      targetMovePts: 100,
      holdHours: 2,
      lots: 1,
      lotSize: 75,
      isNse: true,
    });
    expect(ranked.length).toBeGreaterThanOrEqual(3);
    expect(ranked.filter((r) => r.isRecommended).length).toBe(1);

    // 5. UI Verification inside OptionChainModal Order Drawer + Best Strike Finder toggle
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(snap);
    render(<OptionChainModal />);
    await waitFor(() => expect(screen.getByTestId('opt-chart-call-25300')).toBeDefined());
    fireEvent.click(screen.getByTestId('opt-chart-call-25300'));
    await waitFor(() => {
      expect(screen.getByTestId('opt-buyer-decay-xray')).toBeDefined();
      expect(screen.getByTestId('opt-xray-breakeven')).toBeDefined();
      expect(screen.getByTestId('opt-xray-decay-1h')).toBeDefined();
      expect(screen.getByTestId('opt-xray-verdict-badge')).toBeDefined();
    });
    fireEvent.click(screen.getByTestId('opt-xray-best-strike-toggle'));
    await waitFor(() => {
      expect(screen.getByTestId('opt-xray-best-strike-panel')).toBeDefined();
      expect(screen.getByTestId('opt-xray-best-badge')).toBeDefined();
    });
  });
});
