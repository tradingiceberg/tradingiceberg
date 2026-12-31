import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { BottomTradingLeftTabs } from '../components/layout/BottomTradingDockControls';
import { ScannerWorkspace } from '../components/scanner/ScannerWorkspace';
import { backendClient } from '../services/backend-client';
import {
  useAppStore,
  DEFAULT_SCANNER_PREFERENCES,
  cloneScannerPreferences,
} from '../store/useAppStore';

// Mock CandlestickChartWorkspace to prevent canvas dependencies in unit tests
vi.mock('../components/chart/CandlestickChartWorkspace', () => ({
  CandlestickChartWorkspace: () => <div data-testid="mocked-candlestick-chart">Candlestick Chart Component</div>,
}));

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => {
      store.clear();
    },
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: mockStorage,
  });
}

describe('ISTS-6.5 — Dedicated 7-Tool Institutional Scanner Workspace & Navigation', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    window.localStorage.removeItem('insiderview_scanner_prefs');
    window.localStorage.removeItem('insiderview_chart_tabs');
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'chart',
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        scanners: [],
        scannerStatuses: {},
        selectedScannerId: null,
        scannerConfigToEdit: null,
        inspectedAlertEvent: null,
        scannerPreferences: cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES),
      });
    });
    vi.clearAllMocks();
  });

  it('launches Scanner in a full upper tab from Bottom Bar and shows Back to Chart in TopToolbar', () => {
    render(
      <>
        <TopToolbar />
        <BottomTradingLeftTabs />
      </>,
    );
    expect(screen.queryByTestId('workspace-nav-scanner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-nav-chart')).not.toBeInTheDocument();

    const scannerBtn = screen.getByTestId('bottom-panel-scanner-pill');
    expect(scannerBtn).toBeInTheDocument();
    expect(scannerBtn).toHaveTextContent('Scanner');
    expect(scannerBtn).not.toHaveClass('active');

    // Click Scanner in Bottom Bar -> opens Scanner upper tab (same as Option Chain)
    fireEvent.click(scannerBtn);
    expect(useAppStore.getState().activeWorkspace).toBe('scanner');
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(false);
    expect(scannerBtn).toHaveClass('active');
    expect(screen.getByTestId('workspace-nav-chart')).toHaveTextContent('Back to Chart');

    // Clicking Scanner again toggles cleanly back to Chart
    fireEvent.click(scannerBtn);
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
  });

  it('renders live banner cards and clean 7-tool institutional sidebar defaulting to Insider Pulse', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {
          'FYERS:INDEX:NIFTY50': {
            instrumentId: 'FYERS:INDEX:NIFTY50',
            lastPrice: 25642.5,
            changeAbs: 120.2,
            changePercent: 0.47,
            volume: 0,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'FYERS:INDEX:BANKNIFTY': {
            instrumentId: 'FYERS:INDEX:BANKNIFTY',
            lastPrice: 57980.15,
            changeAbs: -115.4,
            changePercent: -0.2,
            volume: 0,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'BINANCE:SPOT:BTCUSDT': {
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            lastPrice: 96420.5,
            changeAbs: 1420.0,
            changePercent: 1.49,
            volume: 12000,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'BINANCE:SPOT:ETHUSDT': {
            instrumentId: 'BINANCE:SPOT:ETHUSDT',
            lastPrice: 3625.8,
            changeAbs: -22.5,
            changePercent: -0.62,
            volume: 85000,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'EXNESS:FOREX:EURUSD': {
            instrumentId: 'EXNESS:FOREX:EURUSD',
            lastPrice: 1.05432,
            changeAbs: 0.00125,
            changePercent: 0.12,
            volume: 0,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
        },
      });
    });

    render(<ScannerWorkspace />);
    const banner = screen.getByTestId('scanner-top-banner');
    expect(banner).toBeInTheDocument();
    expect(screen.getByTestId('scanner-split-body')).toBeInTheDocument();

    // Only the 7 institutional scanners are exposed in the sidebar
    expect(screen.getByTestId('scanner-title-item-orderflow-funnel')).toHaveTextContent('Orderflow & OB Funnel');
    expect(screen.getByTestId('scanner-title-item-insider-pulse')).toHaveTextContent('Insider Pulse');
    expect(screen.getByTestId('scanner-title-item-option-walls')).toHaveTextContent('OI & GEX Wall Scanner');
    expect(screen.getByTestId('scanner-title-item-fo-buildup')).toHaveTextContent('F&O Buildup');
    expect(screen.getByTestId('scanner-title-item-sector-rotation')).toHaveTextContent('Sector Rotation');
    expect(screen.getByTestId('scanner-title-item-delivery-scanner')).toHaveTextContent('Delivery % + Vol');
    expect(screen.getByTestId('scanner-title-item-fii-dii')).toHaveTextContent('FII / DII Flow');

    // Removed clutter/duplicate tools must not appear in sidebar
    expect(screen.queryByTestId('scanner-title-item-smart-strike-picker')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scanner-title-item-strategy-payoff')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scanner-title-item-nse-movers')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scanner-title-item-fo-ban')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scanner-title-item-event-calendar')).not.toBeInTheDocument();

    // Default active panel is lazy-loaded Insider Pulse
    expect(await screen.findByTestId('insider-pulse-full-panel')).toBeInTheDocument();

    expect(screen.getByTestId('scanner-banner-card-nifty50')).toHaveTextContent('NIFTY 50');
    expect(screen.getByTestId('scanner-banner-price-nifty50')).toHaveTextContent('₹25,642.50');
    expect(screen.getByTestId('scanner-banner-pct-nifty50')).toHaveTextContent('+0.47%');

    expect(screen.getByTestId('scanner-banner-card-banknifty')).toHaveTextContent('BANK NIFTY');
    expect(screen.getByTestId('scanner-banner-price-banknifty')).toHaveTextContent('₹57,980.15');
    expect(screen.getByTestId('scanner-banner-pct-banknifty')).toHaveTextContent('-0.20%');

    expect(screen.getByTestId('scanner-banner-card-btcusd')).toHaveTextContent('BTCUSD');
    expect(screen.getByTestId('scanner-banner-price-btcusd')).toHaveTextContent('$96,420.50');
    expect(screen.getByTestId('scanner-banner-pct-btcusd')).toHaveTextContent('+1.49%');

    expect(screen.getByTestId('scanner-banner-card-ethusd')).toHaveTextContent('ETHUSD');
    expect(screen.getByTestId('scanner-banner-price-ethusd')).toHaveTextContent('$3,625.80');
    expect(screen.getByTestId('scanner-banner-pct-ethusd')).toHaveTextContent('-0.62%');

    expect(screen.getByTestId('scanner-banner-card-eurusd')).toHaveTextContent('EURUSD');
    expect(screen.getByTestId('scanner-banner-price-eurusd')).toHaveTextContent('1.05432');
    expect(screen.getByTestId('scanner-banner-pct-eurusd')).toHaveTextContent('+0.12%');

    fireEvent.click(screen.getByTestId('scanner-banner-card-eurusd'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(useAppStore.getState().selectedSymbol).toBe('EURUSD');
  });

  it('proactively hydrates live prices for the 5 banner instruments on mount even when RightMarketDock is unmounted', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      const sym = String(params.symbol || '').toUpperCase();
      const priceMap: Record<string, [number, number]> = {
        'NIFTY 50': [25500, 25650],
        BANKNIFTY: [57900, 58100],
        BTCUSD: [95000, 96500],
        ETHUSD: [3600, 3650],
        EURUSD: [1.051, 1.0545],
      };
      const [prevClose, close] = priceMap[sym] ?? [100, 102];
      return {
        instrumentId: params.instrumentId || sym,
        symbol: sym,
        timeframe: params.timeframe,
        count: 2,
        candles: [
          {
            instrumentId: params.instrumentId || sym,
            symbol: sym,
            timeframe: params.timeframe,
            openTimeMs: 1795800000000,
            open: prevClose,
            high: prevClose,
            low: prevClose,
            close: prevClose,
            volume: 100,
            isComplete: true,
            source: 'TEST',
            ingestedAt: '2026-11-28T00:00:00Z',
          },
          {
            instrumentId: params.instrumentId || sym,
            symbol: sym,
            timeframe: params.timeframe,
            openTimeMs: 1795803600000,
            open: prevClose,
            high: close,
            low: prevClose,
            close,
            volume: 200,
            isComplete: true,
            source: 'TEST',
            ingestedAt: '2026-11-28T01:00:00Z',
          },
        ],
        gaps: [],
      };
    });

    render(<ScannerWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('scanner-banner-price-nifty50')).toHaveTextContent('₹25,650.00');
      expect(screen.getByTestId('scanner-banner-price-banknifty')).toHaveTextContent('₹58,100.00');
      expect(screen.getByTestId('scanner-banner-price-btcusd')).toHaveTextContent('$96,500.00');
      expect(screen.getByTestId('scanner-banner-price-ethusd')).toHaveTextContent('$3,650.00');
      expect(screen.getByTestId('scanner-banner-price-eurusd')).toHaveTextContent('1.05450');
    });
  });

  it('falls back to NSE OptionChain spotPrice for BANK NIFTY when historical candles are empty', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:BANKNIFTY',
      symbol: 'BANKNIFTY',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => ({
      underlying: params.underlying || 'BANKNIFTY',
      provider: 'NSE',
      availableExpiries: ['2026-12-03'],
      selectedExpiry: '2026-12-03',
      dte: 5,
      spotPrice: params.underlying === 'NIFTY' ? 25607.2 : 63040.9,
      spotChange24hPct: params.underlying === 'NIFTY' ? -1.07 : -0.78,
      pcrRatio: 0.95,
      maxPainStrike: 63000,
      totalCallOi: 1000,
      totalPutOi: 950,
      netGexUsd: 0,
      gammaFlipStrike: 63000,
      coverageStatus: 'FULL',
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
      strikes: [],
    }));

    render(<ScannerWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('scanner-banner-price-nifty50')).toHaveTextContent('₹25,607.20');
      expect(screen.getByTestId('scanner-banner-pct-nifty50')).toHaveTextContent('-1.07%');
      expect(screen.getByTestId('scanner-banner-price-banknifty')).toHaveTextContent('₹63,040.90');
      expect(screen.getByTestId('scanner-banner-pct-banknifty')).toHaveTextContent('-0.78%');
    });
  });

  it('scans NSE & BTC option chains for OI Support/Resistance and GEX Call/Put Walls', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    const wallSpy = vi.spyOn(backendClient, 'fetchOptionWallScan').mockResolvedValue({
      market: 'ALL',
      wallFilter: 'ALL',
      thresholdPct: 1.0,
      summary: {
        scannedCount: 2,
        matchedCount: 2,
        atOiSupport: 1,
        atOiResistance: 0,
        atGexPutWall: 0,
        atGexCallWall: 1,
      },
      results: [
        {
          underlying: 'NIFTY',
          market: 'NSE',
          provider: 'NSE',
          spotPrice: 25605,
          spotChange24hPct: 0.4,
          selectedExpiry: '2026-12-03',
          dte: 4,
          pcrRatio: 1.12,
          maxPainStrike: 25600,
          oiSupportStrike: 25600,
          oiResistanceStrike: 25900,
          gexPutWallStrike: 25550,
          gexCallWallStrike: 25800,
          netGexUsd: 1200000,
          nearestWallType: 'OI_SUPPORT',
          nearestWallLabel: 'OI Support',
          nearestWallStrike: 25600,
          nearestDistancePct: 0.02,
          proximityStatus: 'AT_WALL',
          matchedWalls: [
            {
              type: 'OI_SUPPORT',
              label: 'OI Support',
              strike: 25600,
              distancePct: 0.02,
              signedDistancePct: -0.02,
            },
          ],
          allWalls: [],
          dataProvenance: 'EXCHANGE_REAL',
        },
        {
          underlying: 'BTC',
          market: 'CRYPTO',
          provider: 'DERIBIT',
          spotPrice: 96100,
          spotChange24hPct: -0.5,
          selectedExpiry: '2026-12-25',
          dte: 26,
          pcrRatio: 0.91,
          maxPainStrike: 95000,
          oiSupportStrike: 90000,
          oiResistanceStrike: 100000,
          gexPutWallStrike: 92000,
          gexCallWallStrike: 96500,
          netGexUsd: 4500000,
          nearestWallType: 'GEX_CALL_WALL',
          nearestWallLabel: 'GEX Call Wall',
          nearestWallStrike: 96500,
          nearestDistancePct: 0.42,
          proximityStatus: 'NEAR_WALL',
          matchedWalls: [
            {
              type: 'GEX_CALL_WALL',
              label: 'GEX Call Wall',
              strike: 96500,
              distancePct: 0.42,
              signedDistancePct: 0.42,
            },
          ],
          allWalls: [],
          dataProvenance: 'EXCHANGE_REAL',
        },
      ],
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-option-walls'));

    await waitFor(() => {
      expect(wallSpy).toHaveBeenCalledWith({
        market: 'ALL',
        thresholdPct: 1.0,
        wallFilter: 'ALL',
      });
      expect(screen.getByTestId('ows-row-NIFTY')).toHaveTextContent('OI Support (25600)');
      expect(screen.getByTestId('ows-row-BTC')).toHaveTextContent('GEX Call Wall (96500)');
    });

    // SmartStrikePicker button is no longer mounted in ScannerWorkspace; Chain action stays intact
    expect(screen.queryByTestId('ows-strikes-BTC')).not.toBeInTheDocument();
    expect(screen.getByTestId('ows-chain-BTC')).toBeInTheDocument();
  });

  it('restores Scanner workspace & gracefully migrates removed legacy activeTool values to insider-pulse', async () => {
    window.localStorage?.removeItem('insiderview_chart_tabs');
    window.localStorage?.removeItem('insiderview_scanner_prefs');

    act(() => {
      useAppStore.getState().setAuthenticatedSession({
        authenticated: true,
        user: {
          id: 'u-scan-1',
          fullName: 'Trader',
          email: 'trader@example.com',
          termsAcceptedAt: new Date().toISOString(),
          termsVersion: '1.0',
          isActive: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          lastLoginAt: new Date().toISOString(),
          version: 1,
        },
        workspace: {
          workspace_profile: {
            value: {
              activeWorkspace: 'scanner',
              scannerPreferences: {
                activeTool: 'nse-movers',
                optionWalls: {
                  market: 'NSE',
                  wallFilter: 'OI_SUPPORT',
                  thresholdPct: 0.5,
                  onlyMatched: true,
                },
              },
            },
          },
        },
      });
    });

    const state = useAppStore.getState();
    expect(state.activeWorkspace).toBe('scanner');
    expect(state.chartTabs.some((t) => t.id === state.activeTabId && t.tabType === 'scanner')).toBe(true);
    // Removed legacy tool ID falls back cleanly to default 'insider-pulse'
    expect(state.scannerPreferences.activeTool).toBe('insider-pulse');
    expect(state.scannerPreferences.optionWalls.market).toBe('NSE');
    expect(state.scannerPreferences.optionWalls.onlyMatched).toBe(true);
  });

  it('renders FII / DII Money Flow & F&O Positioning with interactive multi-line SVG chart and persisted controls', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    const fiiDiiSpy = vi.spyOn(backendClient, 'fetchFiiDiiFlow').mockResolvedValue({
      days: 15,
      latestCashDate: '2026-11-27',
      latestFnoDate: '2026-11-27',
      latestCash: {
        date: '2026-11-27',
        label: '27 Nov',
        fiiBuyCr: 14259.45,
        fiiSellCr: 12625.12,
        fiiNetCr: 1634.33,
        diiBuyCr: 17263.65,
        diiSellCr: 17820.07,
        diiNetCr: -556.42,
        combinedNetCr: 1077.91,
      },
      latestParticipants: [
        {
          participant: 'FII',
          futIdxLong: 36644,
          futIdxShort: 129516,
          futIdxNet: -92872,
          futIdxLongPct: 22.05,
          futStkLong: 3397359,
          futStkShort: 2555574,
          futStkNet: 841785,
          optIdxCallLong: 738171,
          optIdxCallShort: 902148,
          optIdxCallNet: -163977,
          optIdxPutLong: 840936,
          optIdxPutShort: 526515,
          optIdxPutNet: 314421,
          totalLong: 5363170,
          totalShort: 4468459,
          totalNet: 894711,
        },
        {
          participant: 'DII',
          futIdxLong: 54691,
          futIdxShort: 43696,
          futIdxNet: 10995,
          futIdxLongPct: 55.59,
          futStkLong: 306446,
          futStkShort: 4280765,
          futStkNet: -3974319,
          optIdxCallLong: 8720,
          optIdxCallShort: 2133,
          optIdxCallNet: 6587,
          optIdxPutLong: 48252,
          optIdxPutShort: 2423,
          optIdxPutNet: 45829,
          totalLong: 462988,
          totalShort: 4606773,
          totalNet: -4143785,
        },
      ],
      summary: {
        cashSessionCount: 2,
        fnoSessionCount: 2,
        fiiIdxFutLongPct: 22.05,
        fiiIdxFutBias: 'BEARISH',
        fiiIdxFutNet: -92872,
        fiiIdxFutNetChange: 2128,
        diiIdxFutNet: 10995,
        clientIdxFutLongPct: 69.25,
        fii5dCashNetCr: 1134.33,
        dii5dCashNetCr: 443.58,
      },
      history: [
        {
          date: '2026-11-26',
          label: '26 Nov',
          cash: {
            date: '2026-11-26',
            label: '26 Nov',
            fiiBuyCr: 12000,
            fiiSellCr: 12500,
            fiiNetCr: -500,
            diiBuyCr: 11000,
            diiSellCr: 10000,
            diiNetCr: 1000,
            combinedNetCr: 500,
          },
          fno: {
            fiiFutIdxLong: 35000,
            fiiFutIdxShort: 130000,
            fiiFutIdxNet: -95000,
            fiiFutIdxLongPct: 21.21,
            fiiFutStkNet: 800000,
            fiiOptCallNet: -120000,
            fiiOptPutNet: 250000,
            diiFutIdxNet: 9000,
            diiFutIdxLongPct: 54.0,
            clientFutIdxNet: 88000,
            clientFutIdxLongPct: 68.0,
            proFutIdxNet: -2000,
          },
        },
        {
          date: '2026-11-27',
          label: '27 Nov',
          cash: {
            date: '2026-11-27',
            label: '27 Nov',
            fiiBuyCr: 14259.45,
            fiiSellCr: 12625.12,
            fiiNetCr: 1634.33,
            diiBuyCr: 17263.65,
            diiSellCr: 17820.07,
            diiNetCr: -556.42,
            combinedNetCr: 1077.91,
          },
          fno: {
            fiiFutIdxLong: 36644,
            fiiFutIdxShort: 129516,
            fiiFutIdxNet: -92872,
            fiiFutIdxLongPct: 22.05,
            fiiFutStkNet: 841785,
            fiiOptCallNet: -163977,
            fiiOptPutNet: 314421,
            diiFutIdxNet: 10995,
            diiFutIdxLongPct: 55.59,
            clientFutIdxNet: 89418,
            clientFutIdxLongPct: 69.25,
            proFutIdxNet: -7541,
          },
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-fii-dii'));

    await waitFor(() => {
      expect(fiiDiiSpy).toHaveBeenCalledWith({ days: 15, refresh: false });
      expect(screen.getByTestId('fii-dii-flow-panel')).toBeInTheDocument();
      expect(screen.getByTestId('fii-dii-card-fii-cash')).toHaveTextContent('+₹1,634.33 Cr');
      expect(screen.getByTestId('fii-dii-card-dii-cash')).toHaveTextContent('-₹556.42 Cr');
      expect(screen.getByTestId('fii-dii-card-fno-bias')).toHaveTextContent('22.05%');
      expect(screen.getByTestId('fii-dii-line-chart')).toBeInTheDocument();
      expect(screen.getByTestId('fii-dii-series-fiiFutIdxNet')).toBeInTheDocument();
      expect(screen.getByTestId('fii-dii-participant-FII')).toHaveTextContent('-92,872');
    });

    // Switch Line Chart mode to Cash Net (₹ Cr) and lookback to 30D — should persist in store & localStorage
    fireEvent.click(screen.getByTestId('fii-dii-mode-CASH_NET'));
    fireEvent.click(screen.getByTestId('fii-dii-days-30'));

    await waitFor(() => {
      expect(screen.getByTestId('fii-dii-series-fiiNetCr')).toBeInTheDocument();
      expect(screen.getByTestId('fii-dii-series-diiNetCr')).toBeInTheDocument();
      expect(fiiDiiSpy).toHaveBeenCalledWith({ days: 30, refresh: false });
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('fii-dii');
      expect(savedPrefs.fiiDii).toEqual({ days: 30, chartMode: 'CASH_NET' });
    });
  });

  it('renders NSE Sector Rotation & Money Flow with 4-quadrant SVG, persistence, and constituent drilldown', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    const srSpy = vi.spyOn(backendClient, 'fetchSectorRotation').mockResolvedValue({
      timeframe: '1D',
      benchmark: {
        index: 'NIFTY 50',
        last: 25607.2,
        pct1d: -1.07,
        pct1w: -0.75,
        pct1m: 12.56,
        pct1y: -2.32,
        advances: 10,
        declines: 40,
      },
      summary: {
        totalSectors: 2,
        inflowCount: 1,
        outflowCount: 1,
        topInflowSector: 'METAL',
        topOutflowSector: 'IT',
      },
      sectors: [
        {
          index: 'NIFTY METAL',
          shortName: 'METAL',
          last: 11878,
          pct1d: 1.4,
          pct1w: -3.2,
          pct1m: 0.6,
          pct1y: 15.62,
          activePct: 1.4,
          rs1d: 2.47,
          rs1w: -2.45,
          rs1m: -11.96,
          activeRs: 2.47,
          trendRs: -2.45,
          momentumRs: 2.47,
          advances: 14,
          declines: 1,
          unchanged: 0,
          breadthPct: 93.3,
          dist52wHighPct: -4.9,
          pe: 18.2,
          pb: 2.1,
          quadrant: 'IMPROVING_INFLOW',
          flowDirection: 'INFLOW',
          flowScore: 44.9,
          keyStocks: ['TATASTEEL', 'HINDALCO'],
        },
        {
          index: 'NIFTY IT',
          shortName: 'IT',
          last: 32758.1,
          pct1d: -1.88,
          pct1w: 4.58,
          pct1m: 1.77,
          pct1y: -12.52,
          activePct: -1.88,
          rs1d: -0.81,
          rs1w: 5.33,
          rs1m: -10.79,
          activeRs: -0.81,
          trendRs: 5.33,
          momentumRs: -0.81,
          advances: 2,
          declines: 8,
          unchanged: 0,
          breadthPct: 20.0,
          dist52wHighPct: -18.1,
          pe: 26.5,
          pb: 6.8,
          quadrant: 'WEAKENING_OUTFLOW',
          flowDirection: 'OUTFLOW',
          flowScore: -24.1,
          keyStocks: ['TCS', 'INFY'],
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-sector-rotation'));

    await waitFor(() => {
      expect(srSpy).toHaveBeenCalledWith({ timeframe: '1D', refresh: false });
      expect(screen.getByTestId('sector-rotation-panel')).toBeInTheDocument();
      expect(screen.getByTestId('sector-rotation-quadrant-chart')).toBeInTheDocument();
      expect(screen.getByTestId('sr-inflow-summary-card')).toHaveTextContent('METAL');
      expect(screen.getByTestId('sr-outflow-summary-card')).toHaveTextContent('IT');
      expect(screen.getByTestId('sr-row-METAL')).toHaveTextContent('Improving (Fresh Inflow)');
      expect(screen.getByTestId('sr-row-IT')).toHaveTextContent('Weakening (Rotating Out)');
    });

    // Switch timeframe to 1W and filter to INFLOW -> persists in localStorage
    fireEvent.click(screen.getByTestId('sr-tf-1W'));
    fireEvent.click(screen.getByTestId('sr-filter-INFLOW'));

    await waitFor(() => {
      expect(srSpy).toHaveBeenCalledWith({ timeframe: '1W', refresh: false });
      expect(screen.queryByTestId('sr-row-IT')).not.toBeInTheDocument();
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('sector-rotation');
      expect(savedPrefs.sectorRotation).toEqual({ timeframe: '1W', flowFilter: 'INFLOW' });
    });
  });

  it('renders F&O Buildup scanner with horizon & bucket filters and persistence', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    const foSpy = vi.spyOn(backendClient, 'fetchFoBuildupScan').mockResolvedValue({
      horizon: '1D',
      bucketFilter: 'ALL',
      scope: 'ALL',
      tradeDate: '2026-11-27',
      baseDate: null,
      summary: {
        totalCount: 2,
        longBuildupCount: 1,
        shortCoveringCount: 1,
        shortBuildupCount: 0,
        longUnwindingCount: 0,
      },
      items: [
        {
          symbol: 'RELIANCE',
          instrumentType: 'STOCK',
          spotPrice: 1318,
          futClose: 1320,
          priceChgPct: 1.93,
          totalFutOi: 550000,
          futOiChg: 50000,
          oiChgPct: 10.0,
          futTurnoverCr: 158.4,
          pcrOi: 1.2,
          buildupType: 'LONG_BUILDUP',
          convictionScore: 36.6,
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);

    fireEvent.click(screen.getByTestId('scanner-title-item-fo-buildup'));
    await waitFor(() => {
      expect(foSpy).toHaveBeenCalledWith({
        horizon: '1D',
        bucketFilter: 'ALL',
        scope: 'ALL',
        refresh: false,
      });
      expect(screen.getByTestId('fo-buildup-panel')).toBeInTheDocument();
      expect(screen.getByTestId('fb-row-RELIANCE')).toHaveTextContent('Long Buildup');
    });

    fireEvent.click(screen.getByTestId('fb-horizon-5D'));
    fireEvent.click(screen.getByTestId('fb-bucket-LONG_BUILDUP'));
    await waitFor(() => {
      expect(foSpy).toHaveBeenCalledWith({
        horizon: '5D',
        bucketFilter: 'LONG_BUILDUP',
        scope: 'ALL',
        refresh: false,
      });
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('fo-buildup');
      expect(savedPrefs.foBuildup).toEqual({
        horizon: '5D',
        bucketFilter: 'LONG_BUILDUP',
        scope: 'ALL',
      });
    });
  });

  it('renders Delivery % + Vol Accumulation scanner with filters and persistence', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    const delivSpy = vi.spyOn(backendClient, 'fetchDeliveryScan').mockResolvedValue({
      universe: 'FO',
      minDelivPct: 50,
      minVolRatio: 1.0,
      signalFilter: 'ALL',
      tradeDate: '2026-11-27',
      baselineDays: 1,
      summary: {
        scannedCount: 180,
        matchedCount: 1,
        strongAccumulationCount: 1,
        highDeliveryCount: 0,
        distributionCount: 0,
        avgDelivPct: 68.0,
      },
      items: [
        {
          symbol: 'TCS',
          isFo: true,
          closePrice: 3980,
          priceChgPct: 1.2,
          delivPct: 68.0,
          avg5dDelivPct: 45.0,
          delivDeltaPct: 23.0,
          tradedQty: 10000000,
          delivQty: 6800000,
          volRatio: 2.0,
          delivValueCr: 2706.4,
          turnoverCr: 3980.0,
          signal: 'STRONG_ACCUMULATION',
          accumulationScore: 86.5,
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);

    fireEvent.click(screen.getByTestId('scanner-title-item-delivery-scanner'));
    await waitFor(() => {
      expect(delivSpy).toHaveBeenCalledWith({
        universe: 'FO',
        minDelivPct: 50,
        minVolRatio: 1.0,
        signalFilter: 'ALL',
        refresh: false,
      });
      expect(screen.getByTestId('delivery-scanner-panel')).toBeInTheDocument();
      expect(screen.getByTestId('dl-row-TCS')).toHaveTextContent('68.0%');
      expect(screen.getByTestId('dl-row-TCS')).toHaveTextContent('2.00x');
    });

    fireEvent.click(screen.getByTestId('dl-min-deliv-65'));
    fireEvent.click(screen.getByTestId('dl-min-vol-1.5'));
    await waitFor(() => {
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('delivery-scanner');
      expect(savedPrefs.delivery).toEqual({
        universe: 'FO',
        minDelivPct: 65,
        minVolRatio: 1.5,
        signalFilter: 'ALL',
      });
    });
  });

  it('displays INDIA VIX card in top banner with regime, expected daily move, and opens INDIAVIX chart on click', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:INDIAVIX',
      symbol: 'INDIAVIX',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchSectorRotation').mockResolvedValue({
      timeframe: '1D',
      indiaVix: { last: 16.68, pct1d: -0.95 },
      benchmark: {
        index: 'NIFTY 50',
        last: 25607.2,
        pct1d: -1.07,
        pct1w: -0.75,
        pct1m: 12.56,
        pct1y: -2.32,
        advances: 10,
        declines: 40,
      },
      summary: {
        totalSectors: 0,
        inflowCount: 0,
        outflowCount: 0,
        topInflowSector: null,
        topOutflowSector: null,
      },
      sectors: [],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);

    await waitFor(() => {
      const vixCard = screen.getByTestId('scanner-banner-card-indiavix');
      expect(vixCard).toHaveTextContent('INDIA VIX');
      expect(vixCard).toHaveTextContent('NORMAL · ±1.05%/D');
      expect(screen.getByTestId('scanner-banner-price-indiavix')).toHaveTextContent('16.68');
      expect(screen.getByTestId('scanner-banner-pct-indiavix')).toHaveTextContent('-0.95%');
    });

    fireEvent.click(screen.getByTestId('scanner-banner-card-indiavix'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(useAppStore.getState().selectedSymbol).toBe('INDIAVIX');
  });

  it('persists Scanner active tool, filters, and active Scanner tab across unmount and app restart', async () => {
    vi.spyOn(backendClient, 'fetchOptionWallScan').mockResolvedValue({
      market: 'CRYPTO',
      thresholdPct: 2.0,
      wallFilter: 'GEX_CALL_WALL',
      summary: {
        scannedCount: 0,
        matchedCount: 0,
        atOiSupport: 0,
        atOiResistance: 0,
        atGexPutWall: 0,
        atGexCallWall: 0,
      },
      results: [],
      updatedAtMs: Date.now(),
    });
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    // Navigate to Scanner tab via store (writes insiderview_chart_tabs)
    act(() => {
      useAppStore.getState().setActiveWorkspace('scanner');
    });

    const { unmount } = render(<ScannerWorkspace />);

    // Switch to OI & GEX Wall Scanner & configure filters
    fireEvent.click(screen.getByTestId('scanner-title-item-option-walls'));
    fireEvent.click(await screen.findByTestId('ows-market-CRYPTO'));
    fireEvent.click(screen.getByTestId('ows-filter-GEX_CALL_WALL'));
    fireEvent.click(screen.getByTestId('ows-tolerance-2'));
    fireEvent.click(screen.getByTestId('ows-only-matched-toggle'));

    await waitFor(() => {
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('option-walls');
      expect(savedPrefs.optionWalls).toEqual({
        market: 'CRYPTO',
        wallFilter: 'GEX_CALL_WALL',
        thresholdPct: 2.0,
        onlyMatched: true,
      });
    });

    unmount();

    // Simulate full Electron/browser restart via vi.resetModules() keeping localStorage intact
    vi.resetModules();
    const freshStoreMod = await import('../store/useAppStore');
    const freshState = freshStoreMod.useAppStore.getState();

    expect(freshState.activeWorkspace).toBe('scanner');
    expect(freshState.chartTabs.some((t) => t.id === freshState.activeTabId && t.tabType === 'scanner')).toBe(
      true,
    );
    expect(freshState.scannerPreferences.activeTool).toBe('option-walls');
    expect(freshState.scannerPreferences.optionWalls).toEqual({
      market: 'CRYPTO',
      wallFilter: 'GEX_CALL_WALL',
      thresholdPct: 2.0,
      onlyMatched: true,
    });
  });
});
