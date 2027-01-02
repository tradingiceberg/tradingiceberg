import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { OptionChainModal } from '../components/options/OptionChainModal';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import {
  InlineOptionStrikeSwitcher,
  SpotOptionChainSyncPill,
  clearInlineOptionChainCache,
} from '../components/chart/InlineOptionStrikeSwitcher';
import { CandlestickChartController } from '../chart-engine';
import {
  applyLiveTickToOhlcSeries,
  buildCombinedStraddleSeries,
  computeExpectedMoveBand,
  detectTrendingOiSentiment,
  detectWriterTraps,
  formatLiveBarCountdown,
  resampleTrendingOiPoints,
  trimNsePostCloseAuctionBars,
  type TrendingOiPoint,
} from '../components/options/optionAnalyticsEngine';
import {
  hasExplicitChartUrlParams,
  loadInitialChartTabs,
  loadInitialMultiChartLayoutFromUrl,
  parseExplicitMultiChartUrlParams,
} from '../store/storageHelpers';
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

    const oiHud = await screen.findByTestId('chart-oi-hud-summary');
    const gexHud = await screen.findByTestId('chart-gex-hud-summary');

    // Must NOT reject as INVALID
    expect(screen.queryByTestId('options-chain-invalid-banner')).toBeNull();
    // Shows exact Indian ₹ strikes + off-screen zoom hint
    expect(oiHud.textContent).toContain('Call Wall ₹1,100');
    expect(oiHud.textContent).toContain('Put Wall ₹1,050');
    expect(oiHud.textContent).toContain('Zoom Y-axis');
    // Uses TRUE GEX walls (1090 / 1060) & Indian Cr formatting
    expect(gexHud.textContent).toContain('GEX (NSE)');
    expect(gexHud.textContent).toContain('Flip ₹1,075');
    expect(gexHud.textContent).toContain('+GEX ₹1,090');
    expect(gexHud.textContent).toContain('-GEX ₹1,060');
    expect(gexHud.textContent).toContain('₹4.3Cr');

    expect(setOiSpy).toHaveBeenCalled();
    expect(setGexSpy).toHaveBeenCalled();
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
});
