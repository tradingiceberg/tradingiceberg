import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  buildVolumeAtPriceProfile,
  detectActiveOrderBlock,
  evaluateFiveSignalConfluence,
  scoreFunnelUniverse,
  selectHeroPicks,
  type FunnelCandle,
  type FunnelStockItem,
} from '../components/scanner/orderflow-funnel-engine';
import { OrderflowFunnelPanel } from '../components/scanner/OrderflowFunnelPanel';
import { backendClient } from '../services/backend-client';
import { setDesktopBrokerAuthSnapshot } from '../services/byoFeedPolicy';
import { setSimulationModeActive } from '../services/simulationFeedEngine';
import { useAppStore } from '../store/useAppStore';

function makeBullishObCandles(): FunnelCandle[] {
  const baseMs = 1798600000000;
  const rows: FunnelCandle[] = [];
  // 8 quiet consolidation bars around 100.0 - 101.0 (ATR ~ 1.0)
  for (let i = 0; i < 8; i++) {
    rows.push({
      timeMs: baseMs + i * 300_000,
      open: 100.2,
      high: 101.0,
      low: 100.0,
      close: 100.6,
      volume: 1000,
      buyVolume: 550,
    });
  }
  // Bar 8: Last down candle (Bullish OB candidate: 99.6 - 100.5)
  rows.push({
    timeMs: baseMs + 8 * 300_000,
    open: 100.4,
    high: 100.5,
    low: 99.6,
    close: 99.8,
    volume: 1800,
    buyVolume: 650,
  });
  // Bar 9 & 10: Strong bullish impulse breaking prior 6-bar high (101.0) by > 1.6x ATR
  rows.push({
    timeMs: baseMs + 9 * 300_000,
    open: 99.9,
    high: 102.2,
    low: 99.8,
    close: 102.0,
    volume: 4200,
    buyVolume: 3400,
  });
  rows.push({
    timeMs: baseMs + 10 * 300_000,
    open: 102.0,
    high: 102.6,
    low: 101.5,
    close: 102.3,
    volume: 3000,
    buyVolume: 2200,
  });
  // Bar 11: Pullback near top of OB without closing below bot (99.6)
  rows.push({
    timeMs: baseMs + 11 * 300_000,
    open: 102.2,
    high: 102.2,
    low: 100.4,
    close: 101.2,
    volume: 2100,
    buyVolume: 1300,
  });
  // Bar 12: Current forming candle (ignored by closed-only OB detector)
  rows.push({
    timeMs: baseMs + 12 * 300_000,
    open: 101.2,
    high: 101.4,
    low: 100.9,
    close: 101.1,
    volume: 900,
    buyVolume: 600,
  });
  return rows;
}

describe('Orderflow & OB Funnel Engine & UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      });
    });
  });

  afterEach(() => {
    setSimulationModeActive(false);
    setDesktopBrokerAuthSnapshot({ binance: false, fyers: false });
    vi.restoreAllMocks();
  });

  it('builds Volume-at-Price profile with accurate POC, 70% Value Area, Buy/Sell split, and OB zone flags', () => {
    const candles = makeBullishObCandles();
    const { bins, poc, vaLow, vaHigh } = buildVolumeAtPriceProfile(
      candles,
      { bot: 99.6, top: 100.5 },
      12,
    );
    expect(bins).toHaveLength(12);
    expect(bins.filter((b) => b.isPoc)).toHaveLength(1);
    expect(poc).toBeGreaterThanOrEqual(99.6);
    expect(poc).toBeLessThanOrEqual(102.6);
    expect(vaHigh).toBeGreaterThanOrEqual(vaLow);
    expect(bins.some((b) => b.inObZone)).toBe(true);
    expect(bins.some((b) => b.buyVolume > 0 && b.sellVolume > 0)).toBe(true);
  });

  it('detects active Bullish Order Block without lookahead and computes S1/R1/R2 risk geometry', () => {
    const candles = makeBullishObCandles();
    const ob = detectActiveOrderBlock(candles, 'BULL', 101.1, 100.8);
    expect(ob).not.toBeNull();
    expect(ob!.side).toBe('BULL');
    expect(ob!.bot).toBeCloseTo(99.6, 2);
    expect(ob!.top).toBeCloseTo(100.5, 2);
    expect(ob!.status).toBe('RETESTED_HELD');
    expect(ob!.stopPrice).toBeLessThan(ob!.bot);
    expect(ob!.target1Price).toBeGreaterThan(ob!.top);
    expect(ob!.target2Price).toBeGreaterThan(ob!.target1Price);
    expect(ob!.quality).toBeGreaterThanOrEqual(60);
  });

  it('scores 5-signal confluence, P90 strength, Setup Score, and enforces max-2-per-sector hero cap', () => {
    const conf = evaluateFiveSignalConfluence({
      ltp: 105,
      vwap: 102,
      poc: 101,
      buyPct: 62,
      cvd: 5000,
      totalVolume: 20000,
      bookImbalancePct: 24,
      oiBuildup: null,
    });
    expect(conf.side).toBe('BULL');
    expect(conf.agreeCount).toBe(5);

    const makeStub = (symbol: string, sector: string, setupScore: number): FunnelStockItem => ({
      symbol,
      displayName: symbol,
      instrumentId: `BINANCE:SPOT:${symbol}`,
      market: 'CRYPTO',
      sector,
      ltp: 105,
      openPrice: 100,
      chgPct: 5,
      volume: 20000,
      quoteTurnover: 2_100_000,
      vwap: 102,
      poc: 101,
      vaLow: 100,
      vaHigh: 103,
      buyPct: 62,
      cvd: 5000,
      netFlowValue: 5.2,
      bookImbalancePct: 24,
      atr: 1.2,
      oiBuildup: null,
      oiChgPct: null,
      confluence: conf,
      strengthScore: 80,
      setupScore,
      orderBlock: null,
      pathPct: [0, 2.5, 5],
      candles: [],
      vapBins: [],
      hasRealOrderflow: true,
    });

    const scored = scoreFunnelUniverse([
      makeStub('SOLUSDT', 'Layer-1', 0),
      makeStub('ETHUSDT', 'Layer-1', 0),
      makeStub('AVAXUSDT', 'Layer-1', 0),
      makeStub('LINKUSDT', 'DeFi', 0),
    ]);
    expect(scored[0].strengthScore).toBeGreaterThan(75);
    expect(scored[0].setupScore).toBeGreaterThan(60);

    const picks = selectHeroPicks(scored, 3, 2);
    expect(picks).toHaveLength(3);
    expect(picks.filter((p) => p.sector === 'Layer-1')).toHaveLength(2);
    expect(picks.some((p) => p.sector === 'DeFi')).toBe(true);
  });

  it('strictly blocks Crypto Funnel when Binance BYO API key is not connected, and streams live once connected', async () => {
    const bullKlines = makeBullishObCandles().map((c) => [
      c.timeMs,
      String(c.open),
      String(c.high),
      String(c.low),
      String(c.close),
      String(c.volume),
      c.timeMs + 299_999,
      String(c.volume * c.close),
      100,
      String(c.buyVolume),
      String(c.buyVolume * c.close),
      '0',
    ]);

    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v3/ticker/24hr')) {
        return new Response(
          JSON.stringify([
            {
              symbol: 'SOLUSDT',
              lastPrice: '101.10',
              openPrice: '96.50',
              priceChangePercent: '4.77',
              volume: '1250000',
              quoteVolume: '126000000',
              bidQty: '800',
              askQty: '400',
            },
            {
              symbol: 'DOGEUSDT',
              lastPrice: '0.1450',
              openPrice: '0.1510',
              priceChangePercent: '-3.97',
              volume: '95000000',
              quoteVolume: '14000000',
              bidQty: '300',
              askQty: '900',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v3/klines')) {
        return new Response(JSON.stringify(bullKlines), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);

    vi.spyOn(backendClient, 'fetchLiveQuotes').mockResolvedValue({});
    vi.spyOn(backendClient, 'fetchFoBuildupScan').mockResolvedValue({
      horizon: '1D',
      bucketFilter: 'ALL',
      scope: 'ALL',
      tradeDate: null,
      baseDate: null,
      summary: {
        totalCount: 0,
        longBuildupCount: 0,
        shortCoveringCount: 0,
        shortBuildupCount: 0,
        longUnwindingCount: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      updatedAtMs: Date.now(),
    });

    // 1. Without Binance BYO key connected: zero Binance fetch calls, clean Connect Binance CTA
    setDesktopBrokerAuthSnapshot({ binance: false, fyers: false });
    render(<OrderflowFunnelPanel />);

    await waitFor(() => {
      expect(screen.getByTestId('funnel-empty-state')).toBeInTheDocument();
      expect(screen.getByText(/Connect Your Binance API Key/i)).toBeInTheDocument();
      expect(screen.getByTestId('funnel-connect-broker-btn')).toHaveTextContent('Connect Binance API Key');
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Connect Binance BYO API Key -> panel auto-hydrates live Crypto Funnel, VAP tiles & Hero OB cards
    act(() => {
      setDesktopBrokerAuthSnapshot({ binance: true, fyers: false });
    });

    await waitFor(() => {
      expect(screen.getByTestId('orderflow-funnel-panel')).toBeInTheDocument();
      expect(screen.getByTestId('orderflow-funnel-svg')).toBeInTheDocument();
      expect(screen.getByTestId('funnel-tile-SOLUSDT')).toBeInTheDocument();
      expect(screen.getByTestId('funnel-tile-DOGEUSDT')).toBeInTheDocument();
      expect(screen.getByTestId('funnel-hero-card-SOLUSDT')).toBeInTheDocument();
    });

    // Side filter isolates Bullish setups cleanly
    fireEvent.click(screen.getByTestId('funnel-side-BULL'));
    expect(screen.getByTestId('funnel-tile-SOLUSDT')).toBeInTheDocument();
    expect(screen.queryByTestId('funnel-tile-DOGEUSDT')).not.toBeInTheDocument();

    // Switching to NSE without connected broker (even if Simulation Mode is ON!) strictly blocks synthetic data
    act(() => {
      setSimulationModeActive(true);
    });
    fireEvent.click(screen.getByTestId('funnel-market-NSE'));
    await waitFor(() => {
      expect(screen.getByTestId('funnel-empty-state')).toBeInTheDocument();
      expect(screen.getByText(/Connect Your Indian Broker/i)).toBeInTheDocument();
      expect(screen.getByTestId('funnel-connect-broker-btn')).toHaveTextContent('Connect Indian Broker');
    });
    act(() => {
      setSimulationModeActive(false);
    });

    // Switch back to Crypto & 1-click launch SOLUSDT into main Chart workspace
    fireEvent.click(screen.getByTestId('funnel-market-CRYPTO'));
    await waitFor(() => {
      expect(screen.getByTestId('funnel-tile-SOLUSDT')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('funnel-tile-SOLUSDT'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(useAppStore.getState().selectedSymbol).toBe('SOLUSDT');
  });

  it('computes accurate sub-cent OB stops/targets (PEPE/SHIB scale) and handles NaN/zero-volume candles cleanly', () => {
    // Sub-cent coin (PEPE ~ 0.00000800): stopPrice must stay strictly BELOW bot, targets ABOVE entry
    const baseMs = 1798600000000;
    const scale = 0.00000008;
    const pepeCandles = makeBullishObCandles().map((c) => ({
      ...c,
      open: c.open * scale,
      high: c.high * scale,
      low: c.low * scale,
      close: c.close * scale,
    }));
    const ob = detectActiveOrderBlock(pepeCandles, 'BULL', 101.1 * scale, 100.8 * scale);
    expect(ob).not.toBeNull();
    expect(ob!.stopPrice).toBeLessThan(ob!.bot);
    expect(ob!.target1Price).toBeGreaterThan(ob!.top);
    expect(ob!.target2Price).toBeGreaterThan(ob!.target1Price);
    expect(ob!.rr1).toBeCloseTo(1.5, 1);
    expect(ob!.rr2).toBeCloseTo(3.0, 1);

    // Zero-volume candles must anchor POC at lastClose instead of lowest bin 0
    const zeroVol = [
      { timeMs: baseMs, open: 100, high: 105, low: 95, close: 104, volume: 0, buyVolume: 0 },
      { timeMs: baseMs + 300_000, open: 104, high: 110, low: 102, close: 109, volume: 0, buyVolume: 0 },
    ];
    const vapZero = buildVolumeAtPriceProfile(zeroVol, null, 10);
    expect(vapZero.poc).toBeCloseTo(109, 2);

    // Malformed NaN candles are filtered out without corrupting VAP or OB detection
    const withNaN: FunnelCandle[] = [
      ...makeBullishObCandles(),
      { timeMs: baseMs + 9_999_999, open: Number.NaN, high: Number.NaN, low: Number.NaN, close: Number.NaN, volume: Number.NaN, buyVolume: Number.NaN },
    ];
    const vapSafe = buildVolumeAtPriceProfile(withNaN, null, 10);
    expect(Number.isFinite(vapSafe.poc)).toBe(true);
    expect(vapSafe.bins.every((b) => Number.isFinite(b.widthRatio))).toBe(true);
  });
});
