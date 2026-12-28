import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import {
  SIMULATION_MODE_BANNER_TEXT,
  SIMULATION_MODE_SOURCE,
  isSimulationModeActive,
  resetSimulationFeedEngineForTests,
  setSimulationModeActive,
  sharedSimulationFeedEngine,
} from '../services/simulationFeedEngine';
import {
  enterSimulationMode,
  exitSimulationMode,
} from '../services/simulationModeController';
import {
  BYO_BROKER_REQUIRED_MESSAGE,
  isChartDataAvailableForInstrument,
  isInstrumentAuthorizedForData,
  setDesktopBrokerAuthSnapshot,
} from '../services/byoFeedPolicy';
import { backendClient } from '../services/backend-client';
import {
  fetchMobileOhlcCandles,
  fetchWatchlistLiveQuotes,
  type MobileSymbolEntry,
} from '../mobile/mobileMarketFeed';
import { liveMarketBus } from '../services/live-market-bus';
import {
  cancelCoinDcxLiveOrderRequest,
  exitCoinDcxLivePosition,
  submitCoinDcxLiveOrder,
  updateCoinDcxLivePositionTpSl,
} from '../services/coindcxLiveClient';
import {
  closeCTraderOpenPosition,
  placeCTraderLiveOrder,
} from '../services/ctraderClient';
import { placeDeltaExchangeOrder } from '../services/deltaExchangeClient';
import { placeMt5CloudOrder } from '../services/mt5BridgeClient';
import { placeIndianBrokerOrder } from '../services/userBrokerClient';
import { useAppStore } from '../store/useAppStore';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { ChartEmptyStateAndNav } from '../components/chart/workspace/ChartEmptyStateAndNav';
import { MobileChartTopAndDrawingHud } from '../mobile/app/MobileChartTopAndDrawingHud';
import type { MobileAppViewContext } from '../mobile/app/mobileAppViewTypes';

describe('Phase 2: Dual-CTA Blank Chart Onboarding & Zero-Network Simulation Mode', () => {
  beforeEach(() => {
    resetSimulationFeedEngineForTests();
    setDesktopBrokerAuthSnapshot({
      fyers: false,
      coindcx: false,
      binance: false,
      mt5Local: false,
      exnessGateway: false,
    });
    useAppStore.setState({
      connectedTradingAccount: 'NONE',
      bottomTradingMode: 'connect',
      isPaperBottomPanelOpen: false,
      isLiveChartOrderArmed: false,
      candles: [],
    });
  });

  afterEach(() => {
    cleanup();
    resetSimulationFeedEngineForTests();
    vi.restoreAllMocks();
  });

  it('defaults strictly to OFF and keeps real BYO authorization isolated from Simulation Mode', () => {
    expect(isSimulationModeActive()).toBe(false);
    expect(isInstrumentAuthorizedForData('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'BINANCE')).toBe(false);
    expect(isChartDataAvailableForInstrument('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'BINANCE')).toBe(false);

    setSimulationModeActive(true);
    expect(isSimulationModeActive()).toBe(true);
    // Real network authorization MUST stay false so zero real public feeds open!
    expect(isInstrumentAuthorizedForData('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'BINANCE')).toBe(false);
    // Chart availability returns true for local synthetic rendering
    expect(isChartDataAvailableForInstrument('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'BINANCE')).toBe(true);
  });

  it('synthesizes monotonic candles, seamless scroll-left pagination, 40-level L2 DOM, Time & Sales, Footprint & live ticks with ZERO network fetch calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Simulation Mode must NEVER call fetch()');
    });

    enterSimulationMode();

    // 1. Multi-asset + Seconds + Tick timeframes
    for (const sample of [
      { id: 'BINANCE:SPOT:BTCUSDT', sym: 'BTCUSDT', tf: '15m' as const },
      { id: 'EXNESS:FOREX:EURUSD', sym: 'EURUSD', tf: '5m' as const },
      { id: 'EXNESS:FOREX:USDJPY', sym: 'USDJPY', tf: '5s' as const },
      { id: 'FYERS:INDEX:NIFTY50', sym: 'NIFTY50', tf: '10T' as const },
    ]) {
      const res = await backendClient.fetchCandles({
        instrumentId: sample.id,
        symbol: sample.sym,
        timeframe: sample.tf,
        limit: 120,
      });
      if (sample.tf.endsWith('T')) {
        expect(res.candles.length).toBeGreaterThanOrEqual(50);
      } else {
        expect(res.candles.length).toBe(120);
        expect(res.candles[0].source).toBe(SIMULATION_MODE_SOURCE);
      }
      for (let i = 1; i < res.candles.length; i += 1) {
        expect(res.candles[i].openTimeMs).toBeGreaterThanOrEqual(res.candles[i - 1].openTimeMs);
        expect(res.candles[i].high).toBeGreaterThanOrEqual(Math.max(res.candles[i].open, res.candles[i].close));
        expect(res.candles[i].low).toBeLessThanOrEqual(Math.min(res.candles[i].open, res.candles[i].close));
      }
    }

    // 2. Seamless scroll-left pagination (no price cliff between older chunk and initial chunk)
    const initialBtc = await backendClient.fetchCandles({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      limit: 100,
    });
    const olderBtc = await backendClient.fetchCandles({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      limit: 100,
      endTimeMs: initialBtc.candles[0].openTimeMs,
    });
    expect(olderBtc.candles.length).toBe(100);
    expect(olderBtc.candles[olderBtc.candles.length - 1].openTimeMs).toBeLessThan(initialBtc.candles[0].openTimeMs);
    expect(olderBtc.candles[olderBtc.candles.length - 1].close).toBe(initialBtc.candles[0].open);

    // 3. L2 Order Book (40 levels), Order Book History, Time & Sales, Large Orders, Footprint
    const book = await backendClient.fetchOrderBook({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      depth: 40,
    });
    expect(book.status).toBe('SYNCHRONIZED');
    expect(book.bids.length).toBe(40);
    expect(book.asks.length).toBe(40);
    expect(book.bestAsk!).toBeGreaterThan(book.bestBid!);

    const history = await backendClient.fetchOrderBookHistory({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      limit: 40,
    });
    expect(history.length).toBe(40);

    const tape = await backendClient.fetchTimeSales({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      limit: 50,
    });
    expect(tape.available).toBe(true);
    expect(tape.trades.length).toBe(50);

    const fp = await backendClient.fetchFootprintClusters({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      limit: 40,
    });
    expect(fp.hasData).toBe(true);
    expect(fp.candles.length).toBe(40);
    expect(fp.candles[0].isEstimated).toBe(false);
    expect(fp.candles[0].provenance).toBe(SIMULATION_MODE_SOURCE);
    expect(fp.candles[0].levels.length).toBeGreaterThan(0);

    // 4. Live stream event emission via manual tick
    const emittedTypes = new Set<string>();
    const unsub = sharedSimulationFeedEngine.onStreamEvent((evt) => {
      emittedTypes.add(evt.type);
    });
    await backendClient.subscribeStream({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      ownerId: 'test-sim-owner',
    });
    sharedSimulationFeedEngine.stepAllActiveLeases();
    unsub();
    expect(emittedTypes.has('live_quote_update')).toBe(true);
    expect(emittedTypes.has('live_candle_update')).toBe(true);
    expect(emittedTypes.has('live_trade_update')).toBe(true);
    expect(emittedTypes.has('live_orderbook_update')).toBe(true);
    expect(emittedTypes.has('live_footprint_update')).toBe(true);

    // 5. Mobile feed client also returns synthetic candles with 0 fetch calls
    const mockFetchFn = vi.fn();
    const mobileEntry: MobileSymbolEntry = {
      id: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'Bitcoin / Tether',
      provider: 'BINANCE_SPOT',
      category: 'CRYPTO',
      productType: 'SPOT',
      pricePrecision: 2,
      pipSize: 0.5,
    };
    const mobileRes = await fetchMobileOhlcCandles(
      mobileEntry,
      '15m',
      'https://example.invalid',
      150,
      mockFetchFn,
    );
    expect(mobileRes.candles.length).toBe(150);
    expect(mockFetchFn).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('blocks real live broker order execution while Simulation Mode is active, while permitting Paper Trading', () => {
    enterSimulationMode();

    // Even if a live broker was somehow connected & armed, Simulation Mode hard-blocks real execution!
    useAppStore.setState({
      connectedTradingAccount: 'FYERS',
      isLiveChartOrderArmed: true,
      selectedSymbol: 'NIFTY50',
      selectedInstrumentId: 'FYERS:INDEX:NIFTY50',
    });
    const blockedRes = useAppStore.getState().placeChartRoutedOrder({
      side: 'BUY',
      type: 'MARKET',
      qty: 1,
      entryReferencePrice: 24680,
      symbol: 'NIFTY50',
      instrumentId: 'FYERS:INDEX:NIFTY50',
    });
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.routedTo).toBe('BLOCKED');
    expect(blockedRes.code).toBe('SIMULATION_MODE_LIVE_BLOCKED');

    // Paper Trading remains completely operational during Simulation Mode
    useAppStore.setState({
      connectedTradingAccount: 'PAPER',
      candles: sharedSimulationFeedEngine.getHistoricalCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        limit: 20,
      }).candles,
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
    });
    const paperRes = useAppStore.getState().placeChartRoutedOrder({
      side: 'BUY',
      type: 'MARKET',
      qty: 0.1,
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
    });
    expect(paperRes.ok).toBe(true);
    expect(paperRes.routedTo).toBe('PAPER');
  });

  it('renders Desktop Dual-CTA blank chart onboarding and toggles honest Simulation Mode banner', () => {
    const controllerRef = { current: null };
    const handleResetChartView = vi.fn().mockResolvedValue(undefined);

    render(
      <ChartEmptyStateAndNav
        validCandleCount={0}
        isLoadingCandles={false}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        activeChartType="candlestick"
        candleLoadError={null}
        activeInstrument={{
          id: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          displayName: 'Bitcoin',
          assetCategory: 'CRYPTO',
          baseCurrency: 'BTC',
          quoteCurrency: 'USDT',
          dataProvider: 'BINANCE',
          pipSize: 0.5,
          pricePrecision: 2,
          isActive: true,
          feedStatus: 'LIVE',
        }}
        isOptionSymbol={false}
        effectivePrecision={2}
        pipSize={0.5}
        chartSettings={DEFAULT_CHART_SETTINGS}
        controllerRef={controllerRef}
        handleResetChartView={handleResetChartView}
      />,
    );

    expect(screen.getByTestId('empty-state-title')).toHaveTextContent(
      'Connect Your Broker to Stream Live Data',
    );
    expect(screen.queryByTestId('simulation-mode-banner')).not.toBeInTheDocument();

    // Primary CTA opens Broker Hub
    fireEvent.click(screen.getByTestId('empty-cta-connect-broker'));
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(true);
    expect(useAppStore.getState().bottomTradingMode).toBe('connect');

    // Secondary CTA starts Simulation Mode and displays the honest banner
    fireEvent.click(screen.getByTestId('empty-cta-try-simulation'));
    expect(isSimulationModeActive()).toBe(true);
    expect(screen.getByTestId('simulation-mode-banner')).toHaveTextContent(
      SIMULATION_MODE_BANNER_TEXT,
    );
    expect(useAppStore.getState().connectedTradingAccount).toBe('PAPER');

    // Clicking Exit cleanly disables Simulation Mode and returns to BYO onboarding
    fireEvent.click(screen.getByTestId('sim-banner-exit'));
    expect(isSimulationModeActive()).toBe(false);
    expect(screen.queryByTestId('simulation-mode-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('empty-cta-try-simulation')).toBeInTheDocument();
  });

  it('renders Mobile Dual-CTA onboarding card and Simulation banner in MobileChartTopAndDrawingHud', () => {
    const handleOpenMobileBrokerHub = vi.fn();
    const setCoinDcxExecutionMode = vi.fn();
    const showToast = vi.fn();

    const mockCtx = {
      indicators: [],
      mobileFullscreen: false,
      isDesktopWeb: false,
      liveActiveQuote: null,
      draftOrderPlan: null,
      setDraftOrderPlan: vi.fn(),
      mobileOrderQty: 1,
      setMobileOrderQty: vi.fn(),
      mobileOrderQtyText: '1',
      setMobileOrderQtyText: vi.fn(),
      chartDepthSheetOpen: false,
      setChartDepthSheetOpen: vi.fn(),
      quickTradeCollapsed: true,
      setQuickTradeCollapsed: vi.fn(),
      drawingBarPos: null,
      drawingBarRef: { current: null },
      drawingBarDragRef: {
        current: { active: false, startX: 0, startY: 0, originX: 0, originY: 0, pointerId: null },
      },
      hapticsEnabled: false,
      candles: [],
      loadingCandles: false,
      backfillingHistory: false,
      feedError: BYO_BROKER_REQUIRED_MESSAGE,
      isOnline: true,
      activeTool: 'cursor',
      setActiveTool: vi.fn(),
      setSelectedDrawingId: vi.fn(),
      setDrawingSettingsOpen: vi.fn(),
      setDrawingAlertModalOpen: vi.fn(),
      activeCoinDcxSpecLoading: false,
      setCoinDcxLeveragePickerOpen: vi.fn(),
      coinDcxExecutionMode: 'PAPER',
      setCoinDcxExecutionMode,
      activeSymbol: {
        id: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: 'Bitcoin / Tether',
        provider: 'BINANCE',
        category: 'CRYPTO',
        productType: 'SPOT',
        pricePrecision: 2,
        pipSize: 0.5,
      },
      activeOrderSizing: {
        unitLabel: 'QTY',
        step: 0.01,
        minQty: 0.01,
        defaultQty: 0.1,
        lotSize: 1,
        currencySymbol: '$',
      },
      isLight: false,
      P: {
        bg: '#090D16',
        surface: '#111827',
        surfaceAlt: '#1E293B',
        inputBg: '#0F172A',
        border: '#1F2937',
        borderStrong: '#334155',
        text: '#E2E8F0',
        textStrong: '#F8FAFC',
        muted: '#94A3B8',
        accent: '#2962FF',
        accentSoft: 'rgba(41,98,255,0.16)',
        accentText: '#60A5FA',
        green: '#089981',
        red: '#F23645',
        legendBg: 'rgba(15,23,42,0.75)',
        dangerText: '#FCA5A5',
        warningText: '#FCD34D',
        infoIcon: '#94A3B8',
      },
      showToast,
      handleUpdateDrawing: vi.fn(),
      handleDeleteDrawing: vi.fn(),
      drawingTemplates: [],
      handleSaveDrawingTemplate: vi.fn(),
      handleDeleteDrawingTemplate: vi.fn(),
      handleApplyDefaultDrawingTemplate: vi.fn(),
      startDrawingBarDrag: vi.fn(),
      applyDrawingBarDragMove: vi.fn(),
      handleDeleteIndicator: vi.fn(),
      handleToggleIndicatorVisible: vi.fn(),
      handleOpenMobileBrokerHub,
      handlePlacePaperTrade: vi.fn(() => true),
      activeCoinDcxLiveMarket: null,
      isCoinDcxLiveActiveOnChart: false,
      isActiveCoinDcxFuturesChart: false,
      activeCoinDcxScriptPref: {
        leverage: 1,
        marginCurrency: 'USDT',
        marginMode: 'isolated',
        maxLeverage: null,
      },
      activeCoinDcxMaxLeverage: null,
      requestCoinDcxLiveOrderConfirmation: vi.fn(),
      handleConfirmDraftOrderPlan: vi.fn(),
      displayPrice: 0,
      selectedDrawing: null,
      selectedDrawingAlert: null,
    } as unknown as MobileAppViewContext;

    render(<MobileChartTopAndDrawingHud ctx={mockCtx} />);

    expect(screen.getByTestId('mobile-byo-onboarding-card')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-simulation-banner')).not.toBeInTheDocument();

    // Primary CTA triggers Broker Hub handler
    fireEvent.click(screen.getByTestId('mobile-cta-connect-broker'));
    expect(handleOpenMobileBrokerHub).toHaveBeenCalledTimes(1);

    // Secondary CTA starts Simulation Mode and displays the Mobile Simulation Banner
    fireEvent.click(screen.getByTestId('mobile-cta-try-simulation'));
    expect(isSimulationModeActive()).toBe(true);
    expect(setCoinDcxExecutionMode).toHaveBeenCalledWith('PAPER');
    expect(screen.getByTestId('mobile-simulation-banner')).toHaveTextContent(
      'SIMULATION · Synthetic Data (Not Real Prices)',
    );
    expect(screen.queryByTestId('mobile-byo-onboarding-card')).not.toBeInTheDocument();

    // Exit restores BYO onboarding card
    act(() => {
      fireEvent.click(screen.getByTestId('mobile-sim-exit'));
    });
    expect(isSimulationModeActive()).toBe(false);
    expect(screen.queryByTestId('mobile-simulation-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-byo-onboarding-card')).toBeInTheDocument();

    // Cleanup helper smoke check
    exitSimulationMode();
  });

  it('enforces defense-in-depth live-order blocks across ALL 5 REST broker clients, auto-exits on real broker connect, and allows 24/7 weekend Paper Trading', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Live broker REST clients must NEVER send HTTP requests in Simulation Mode');
    });

    enterSimulationMode();

    // Arming live chart orders is strictly blocked in Simulation Mode
    useAppStore.getState().setLiveChartOrderArmed(true);
    expect(useAppStore.getState().isLiveChartOrderArmed).toBe(false);

    // Every single live REST broker client fails closed with 0 network traffic
    const cdxOrder = await submitCoinDcxLiveOrder('https://example.invalid', 'tok', {
      marketType: 'SPOT',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
    });
    expect(cdxOrder.ok).toBe(false);
    expect(cdxOrder.code).toBe('SIMULATION_MODE_LIVE_BLOCKED');

    const cdxExit = await exitCoinDcxLivePosition('https://example.invalid', 'tok', 'pos-1');
    expect(cdxExit.ok).toBe(false);
    expect(cdxExit.code).toBe('SIMULATION_MODE_LIVE_BLOCKED');

    const cdxTpSl = await updateCoinDcxLivePositionTpSl('https://example.invalid', 'tok', {
      positionId: 'pos-1',
      slPrice: 90000,
    });
    expect(cdxTpSl.ok).toBe(false);

    const cdxCancel = await cancelCoinDcxLiveOrderRequest('https://example.invalid', 'tok', {
      orderId: 'ord-1',
    });
    expect(cdxCancel.ok).toBe(false);

    const ctOrder = await placeCTraderLiveOrder('https://example.invalid', 'tok', {
      symbol: 'EURUSD',
      side: 'BUY',
      orderType: 'MARKET',
      lots: 0.1,
    });
    expect(ctOrder.ok).toBe(false);

    const ctClose = await closeCTraderOpenPosition('https://example.invalid', 'tok', 'pos-1');
    expect(ctClose.ok).toBe(false);

    const deltaOrder = await placeDeltaExchangeOrder('https://example.invalid', 'tok', {
      symbol: 'BTCUSD',
      side: 'BUY',
      orderType: 'MARKET',
      size: 1,
    });
    expect(deltaOrder.ok).toBe(false);

    const mt5Order = await placeMt5CloudOrder('https://example.invalid', 'tok', {
      symbol: 'XAUUSD',
      side: 'BUY',
      orderType: 'MARKET',
      lots: 0.1,
    });
    expect(mt5Order.ok).toBe(false);

    const indOrder = await placeIndianBrokerOrder('https://example.invalid', 'tok', {
      brokerId: 'fyers',
      symbol: 'NIFTY50',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 50,
      product: 'INTRADAY',
      exchange: 'NSE',
    });
    expect(indOrder.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Weekend Paper Trading (Saturday 12:00 UTC) succeeds for Forex/NSE during Simulation Mode
    const saturdayNoonUtc = Date.UTC(2026, 0, 3, 12, 0, 0);
    useAppStore.setState({
      connectedTradingAccount: 'PAPER',
      selectedSymbol: 'EURUSD',
      selectedInstrumentId: 'EXNESS:FOREX:EURUSD',
      candles: sharedSimulationFeedEngine.getHistoricalCandles({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '15m',
        limit: 20,
      }).candles,
    });
    const weekendPaper = useAppStore.getState().placePaperOrder({
      side: 'BUY',
      type: 'MARKET',
      qty: 0.1,
      symbol: 'EURUSD',
      instrumentId: 'EXNESS:FOREX:EURUSD',
      nowMs: saturdayNoonUtc,
    });
    expect(weekendPaper.ok).toBe(true);

    // Connecting a real broker auto-exits Simulation Mode cleanly
    useAppStore.getState().connectTradingAccount('FYERS');
    expect(isSimulationModeActive()).toBe(false);
  });

  it('prevents Footprint Replay mutation, rollover double-count, L2 depth thrash, tab-hidden gaps, and stale liveMarketBus bleed', async () => {
    enterSimulationMode();

    // 1. Standardized 50-level book without 40<->50 thrash
    const book50 = sharedSimulationFeedEngine.getOrderBook({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      depth: 50,
    });
    const book20 = sharedSimulationFeedEngine.getOrderBook({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      depth: 20,
    });
    expect(book50.bids.length).toBe(50);
    expect(book20.bids.length).toBe(20);
    expect(book20.sequence).toBe(book50.sequence);

    // 2. Footprint snapshot isolation (cloning protects Bar Replay from live mutation)
    sharedSimulationFeedEngine.acquireStream({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      ownerId: 'audit-owner',
    });
    const fpBefore = sharedSimulationFeedEngine.getFootprintClusters({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      limit: 10,
    });
    const tailBefore = fpBefore.candles[fpBefore.candles.length - 1];
    const snapVol = tailBefore.totalVolume;
    const snapTrades = tailBefore.tradeCount;

    // 3. Rollover exact volume & tab-hidden multi-bar gap bridging
    const futureMs = tailBefore.candleOpenMs + 5 * 60_000 + 5_000;
    sharedSimulationFeedEngine.stepAllActiveLeases(futureMs);

    // Previously returned Footprint snapshot must remain completely immutable!
    expect(tailBefore.totalVolume).toBe(snapVol);
    expect(tailBefore.tradeCount).toBe(snapTrades);

    // Gap bridged cleanly: candles must be contiguous with 60_000ms spacing
    const afterSeries = sharedSimulationFeedEngine.getHistoricalCandles({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      limit: 15,
    }).candles;
    for (let i = 1; i < afterSeries.length; i += 1) {
      expect(afterSeries[i].openTimeMs - afterSeries[i - 1].openTimeMs).toBe(60_000);
    }

    // New rolled-over bar Footprint must match single opening trade (no Math.max(1) or 2x double-count)
    const fpAfter = sharedSimulationFeedEngine.getLatestFootprint({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });
    const newCandle = afterSeries[afterSeries.length - 1];
    expect(fpAfter.candle?.tradeCount).toBe(1);
    expect(fpAfter.candle?.totalVolume).toBeCloseTo(newCandle.volume, 4);

    // 4. Watchlist zero-network synthetic quotes
    const wlQuotes = await fetchWatchlistLiveQuotes(
      [
        {
          id: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          displayName: 'Bitcoin',
          provider: 'BINANCE_SPOT',
          category: 'CRYPTO',
          productType: 'SPOT',
          pricePrecision: 2,
          pipSize: 0.5,
        },
      ],
      'https://example.invalid',
    );
    expect(wlQuotes['BINANCE:SPOT:BTCUSDT']?.price).toBeGreaterThan(0);

    // 5. Exit purges liveMarketBus cached synthetic quotes/candles without detaching subscribers
    expect(liveMarketBus.getLatestQuote('BINANCE:SPOT:BTCUSDT')).toBeDefined();
    let busStillAlive = false;
    const unsubBus = liveMarketBus.subscribeQuote('BINANCE:SPOT:BTCUSDT', () => {
      busStillAlive = true;
    });
    exitSimulationMode();
    expect(liveMarketBus.getLatestQuote('BINANCE:SPOT:BTCUSDT')).toBeNull();
    expect(Object.keys(useAppStore.getState().tickerSnapshots).length).toBe(0);
    liveMarketBus.publishQuote({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      lastPrice: 95000,
      changePercent: 1,
      volume: 10,
      isPartial: false,
      updatedAtMs: Date.now(),
    });
    expect(busStillAlive).toBe(true);
    unsubBus();
  });
});
