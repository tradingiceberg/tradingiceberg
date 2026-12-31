import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setLiveBrokerExecutionOverrideForTests } from '../config/featureFlags';
import { render, fireEvent } from '@testing-library/react';
import {
  buildSuperDomLadder,
  computeSuperDomBracketLevels,
} from '../chart-engine/super-dom-ladder';
import {
  reconstructTickExactFootprintBars,
  serializeSessionCsv,
  sharedLocalTickRecorder,
} from '../services/localTickRecorder';
import { SuperDomLadderView } from '../components/layout/SuperDomLadderView';
import { useAppStore } from '../store/useAppStore';
import type { OrderBookSnapshotView, TimeSalesTradeRecord } from '../types/market';

const TEST_PALETTE = {
  bg: '#000000',
  headerBg: '#080C14',
  surfaceBg: '#111827',
  border: '#1F2937',
  text: '#F8FAFC',
  subText: '#94A3B8',
  bidText: '#10B981',
  bidBar: 'rgba(16,185,129,0.2)',
  bidWallBar: 'rgba(16,185,129,0.4)',
  bidGhostBar: 'rgba(16,185,129,0.1)',
  askText: '#EF4444',
  askBar: 'rgba(239,68,68,0.2)',
  askWallBar: 'rgba(239,68,68,0.4)',
  askGhostBar: 'rgba(239,68,68,0.1)',
  spoofColor: '#F59E0B',
  spoofBg: 'rgba(245,158,11,0.2)',
  icebergColor: '#38BDF8',
  icebergBg: 'rgba(56,189,248,0.2)',
  accent: '#38BDF8',
  accentBg: 'rgba(56,189,248,0.15)',
  spreadBg: '#0F172A',
};

function makeTestBook(overrides: Partial<OrderBookSnapshotView> = {}): OrderBookSnapshotView {
  const now = Date.now();
  return {
    instrumentId: 'SIM:NIFTY50',
    symbol: 'NIFTY50',
    provider: 'SIM',
    productType: 'SPOT',
    status: 'SYNCHRONIZED',
    statusReason: null,
    sequence: 1,
    exchangeTimestampMs: now,
    updatedAtMs: now,
    requestedDepth: 50,
    supportedMaxDepth: 1000,
    aggregationStep: 2.5,
    rawBidCount: 1,
    rawAskCount: 1,
    depthCapability: 'FULL_1000',
    tickSize: 2.5,
    bestBid: 24500,
    bestAsk: 24502.5,
    midpoint: 24501.25,
    spread: 2.5,
    spreadPct: 0.01,
    totalBidQty: 500,
    totalAskQty: 400,
    bids: [{ price: 24500, quantity: 500, total: 500 }],
    asks: [{ price: 24502.5, quantity: 400, total: 400 }],
    metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
    ...overrides,
  };
}

describe('ATAS-Grade SuperDOM Bracket, Pull/Stack & Local Tick Recorder', () => {
  const originalStoreActions = {
    placeChartRoutedOrder: useAppStore.getState().placeChartRoutedOrder,
    closePaperPosition: useAppStore.getState().closePaperPosition,
    closeLiveOrder: useAppStore.getState().closeLiveOrder,
  };

  beforeEach(() => {
    setLiveBrokerExecutionOverrideForTests(true);
    sharedLocalTickRecorder.resetForTest();
    useAppStore.setState({
      placeChartRoutedOrder: originalStoreActions.placeChartRoutedOrder,
      closePaperPosition: originalStoreActions.closePaperPosition,
      closeLiveOrder: originalStoreActions.closeLiveOrder,
    });
    try {
      window.localStorage?.removeItem?.('insiderview_superdom_atm_v1');
    } catch {
      // ignore in node/jsdom
    }
  });

  afterEach(() => {
    setLiveBrokerExecutionOverrideForTests(null);
    useAppStore.setState({
      placeChartRoutedOrder: originalStoreActions.placeChartRoutedOrder,
      closePaperPosition: originalStoreActions.closePaperPosition,
      closeLiveOrder: originalStoreActions.closeLiveOrder,
    });
  });

  it('computes exact BUY and SELL ATM auto-bracket Stop-Loss and Take-Profit levels', () => {
    const buy = computeSuperDomBracketLevels({
      side: 'BUY',
      entryPrice: 24500,
      slTicks: 10,
      tpTicks: 20,
      step: 2.5,
      precision: 2,
    });
    expect(buy.stopLoss).toBe(24475);
    expect(buy.takeProfit).toBe(24550);

    const sell = computeSuperDomBracketLevels({
      side: 'SELL',
      entryPrice: 24500,
      slTicks: 8,
      tpTicks: 16,
      step: 2.5,
      precision: 2,
    });
    expect(sell.stopLoss).toBe(24520);
    expect(sell.takeProfit).toBe(24460);
  });

  it('aggregates visible Bid and Ask Pull/Stack net deltas inside buildSuperDomLadder', () => {
    const snapshot = makeTestBook();
    const radarFrame = {
      domLevels: [
        {
          side: 'BID' as const,
          price: 24500,
          quantity: 500,
          ghostPeakQty: 600,
          recentDeltaQty: 180,
          isWall: true,
          isIceberg: false,
          hasSpoofGhost: false,
          pulledPct: 0,
          pulledQty: 0,
          ageMs: 2000,
        },
        {
          side: 'ASK' as const,
          price: 24502.5,
          quantity: 400,
          ghostPeakQty: 550,
          recentDeltaQty: -120,
          isWall: false,
          isIceberg: false,
          hasSpoofGhost: true,
          pulledPct: 30,
          pulledQty: 120,
          ageMs: 1000,
        },
      ],
      summary: {
        activeWallsCount: 1,
        activeIcebergsCount: 0,
        recentSpoofsCount: 1,
      },
    } as never;

    const view = buildSuperDomLadder({
      snapshot,
      radarFrame,
      step: 2.5,
      centerPrice: 24500,
      halfLevels: 8,
    });
    expect(view.totalBidDelta).toBe(180);
    expect(view.totalAskDelta).toBe(-120);
  });

  it('passes computed ATM SL/TP bracket levels on Buy Mkt and reverses open positions via Rev button', () => {
    const placeSpy = vi.fn().mockReturnValue({ ok: true, routedTo: 'PAPER' });
    const closeSpy = vi.fn();

    useAppStore.setState({
      connectedTradingAccount: 'PAPER',
      placeChartRoutedOrder: placeSpy,
      closePaperPosition: closeSpy,
      paperDefaultQty: 50,
      paperPositions: [
        {
          id: 'pos-1',
          symbol: 'NIFTY50',
          instrumentId: 'SIM:NIFTY50',
          side: 'BUY',
          qty: 50,
          entryPrice: 24500,
          unrealizedPnl: 250,
          isReplay: false,
        } as never,
      ],
    });

    const snapshot = makeTestBook();

    const { getByTestId } = render(
      <SuperDomLadderView
        instrument={null}
        instrumentId="SIM:NIFTY50"
        instrumentSymbol="NIFTY50"
        pricePrecision={2}
        baseTickSize={2.5}
        snapshot={snapshot}
        radarFrame={null}
        trades={[]}
        palette={TEST_PALETTE}
        appTheme="black"
        onCopyPrice={() => {}}
      />,
    );

    // Enable ATM Auto-Bracket (default 10t SL / 20t TP on step 2.5 -> -25 / +50)
    fireEvent.click(getByTestId('superdom-atm-toggle'));
    fireEvent.click(getByTestId('superdom-buy-mkt'));

    expect(placeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        side: 'BUY',
        type: 'MARKET',
        qty: 50,
        stopLoss: 24477.5,
        takeProfit: 24552.5,
      }),
    );

    // Click Rev (Reverse Position) -> closes BUY pos-1 and opens SELL market 50 with ATM SL/TP
    fireEvent.click(getByTestId('superdom-reverse'));
    expect(closeSpy).toHaveBeenCalledWith('pos-1', 24500);
    expect(placeSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        side: 'SELL',
        type: 'MARKET',
        qty: 50,
        stopLoss: 24525,
        takeProfit: 24450,
        allowDuplicateTap: true,
      }),
    );
  });

  it('records deduplicated live ticks + throttled L2 snapshots, exports CSV, and reconstructs tick-exact Footprint bars', async () => {
    const t0 = 1_735_560_000_000; // aligned minute start
    sharedLocalTickRecorder.startRecording({
      instrumentId: 'FYERS:NSE:NIFTY50',
      symbol: 'NIFTY50',
      provider: 'FYERS',
      nowMs: t0,
    });

    const trades: TimeSalesTradeRecord[] = [
      { tradeId: 't3', timestampMs: t0 + 1500, price: 24505, quantity: 100, aggressorSide: 'BUY' } as never,
      { tradeId: 't2', timestampMs: t0 + 800, price: 24500, quantity: 40, aggressorSide: 'SELL' } as never,
      { tradeId: 't1', timestampMs: t0 + 200, price: 24500, quantity: 60, aggressorSide: 'BUY' } as never,
    ];

    const firstAdded = sharedLocalTickRecorder.recordTrades('FYERS:NSE:NIFTY50', 'NIFTY50', trades);
    const dupAdded = sharedLocalTickRecorder.recordTrades('FYERS:NSE:NIFTY50', 'NIFTY50', trades);
    expect(firstAdded).toBe(3);
    expect(dupAdded).toBe(0);

    const book = makeTestBook({
      instrumentId: 'FYERS:NSE:NIFTY50',
      symbol: 'NIFTY50',
      provider: 'FYERS',
      updatedAtMs: t0 + 500,
    });

    expect(sharedLocalTickRecorder.recordOrderBookSnapshot('FYERS:NSE:NIFTY50', 'NIFTY50', book, null, t0 + 500)).toBe(true);
    // Throttled within 250ms
    expect(sharedLocalTickRecorder.recordOrderBookSnapshot('FYERS:NSE:NIFTY50', 'NIFTY50', book, null, t0 + 600)).toBe(false);
    expect(sharedLocalTickRecorder.recordOrderBookSnapshot('FYERS:NSE:NIFTY50', 'NIFTY50', book, null, t0 + 900)).toBe(true);

    const saved = await sharedLocalTickRecorder.stopRecording(t0 + 2000);
    expect(saved).not.toBeNull();
    expect(saved!.tickCount).toBe(3);
    expect(saved!.l2SnapshotCount).toBe(2);

    const csv = serializeSessionCsv(saved!);
    expect(csv).toContain('timestamp_ms,iso_time,symbol,price,qty,side');
    expect(csv.split('\n')).toHaveLength(4);

    const fpBars = reconstructTickExactFootprintBars(saved!, 60_000, 2.5, '1m');
    expect(fpBars).toHaveLength(1);
    expect(fpBars[0].isEstimated).toBe(false);
    expect(fpBars[0].provenance).toBe('LOCAL_TICK_RECORDER');
    expect(fpBars[0].totalAskVolume).toBe(160);
    expect(fpBars[0].totalBidVolume).toBe(40);
    expect(fpBars[0].candleDelta).toBe(120);
    expect(fpBars[0].levels).toHaveLength(2);
  });

  it('P0 Real-Money Safety: auto-routes FYERS ATM orders to productType BO/CO, blocks unsafe live Rev, and guards hotkeys against modals/modifiers', () => {
    const fyersPlaceOrderSpy = vi.fn(async () => ({
      ok: true,
      brokerOrderId: 'fyers-ord-1',
      executionMode: 'BROKER_LIVE',
      message: 'Accepted',
    }));
    const prevInsiderview = (window as unknown as { insiderview?: unknown }).insiderview;
    (window as unknown as { insiderview?: unknown }).insiderview = {
      tradingBroker: {
        placeOrder: fyersPlaceOrderSpy,
      },
    };

    try {
      useAppStore.setState({
        connectedTradingAccount: 'FYERS',
        isLiveChartOrderArmed: true,
        isReplayActive: false,
        liveOrders: [],
      });

      // 1. FYERS with SL + TP must automatically set productType: 'BO'
      const boRes = useAppStore.getState().placeChartRoutedOrder({
        side: 'BUY',
        type: 'MARKET',
        qty: 50,
        stopLoss: 24450,
        takeProfit: 24600,
        entryReferencePrice: 24500,
        symbol: 'NIFTY50',
        instrumentId: 'FYERS:NSE:NIFTY50',
      });
      expect(boRes.ok).toBe(true);
      expect(fyersPlaceOrderSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          broker: 'FYERS',
          productType: 'BO',
          stopLoss: 24450,
          takeProfit: 24600,
        }),
      );

      // 2. FYERS with SL only must automatically set productType: 'CO'
      const coRes = useAppStore.getState().placeChartRoutedOrder({
        side: 'SELL',
        type: 'LIMIT',
        qty: 25,
        price: 24550,
        stopLoss: 24600,
        takeProfit: null,
        symbol: 'NIFTY50',
        instrumentId: 'FYERS:NSE:NIFTY50',
      });
      expect(coRes.ok).toBe(true);
      expect(fyersPlaceOrderSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          broker: 'FYERS',
          productType: 'CO',
          stopLoss: 24600,
          takeProfit: null,
        }),
      );
    } finally {
      (window as unknown as { insiderview?: unknown }).insiderview = prevInsiderview;
    }

    // 3. Live-broker SuperDOM Rev must be blocked (never submit unverified opposite live order)
    const placeSpy = vi.fn(() => ({ ok: true, routedTo: 'FYERS' as const }));
    const closeLiveSpy = vi.fn();
    useAppStore.setState({
      connectedTradingAccount: 'FYERS',
      isLiveChartOrderArmed: true,
      liveOrders: [
        {
          id: 'live-pos-1',
          broker: 'FYERS',
          instrumentId: 'FYERS:NSE:NIFTY50',
          symbol: 'NIFTY50',
          side: 'BUY',
          orderType: 'MARKET',
          qty: 50,
          price: 24500,
          status: 'FILLED',
          unrealizedPnl: 120,
          createdAtMs: Date.now(),
        } as never,
      ],
      placeChartRoutedOrder: placeSpy as never,
      closeLiveOrder: closeLiveSpy as never,
    });

    const { getByTestId } = render(
      <SuperDomLadderView
        instrumentId="FYERS:NSE:NIFTY50"
        instrumentSymbol="NIFTY50"
        instrument={null}
        pricePrecision={2}
        baseTickSize={2.5}
        snapshot={makeTestBook({ instrumentId: 'FYERS:NSE:NIFTY50', symbol: 'NIFTY50', provider: 'FYERS' })}
        radarFrame={null}
        wideBook={null}
        trades={[]}
        palette={TEST_PALETTE}
        appTheme="dark"
        onCopyPrice={vi.fn()}
      />,
    );

    fireEvent.click(getByTestId('superdom-reverse'));
    expect(closeLiveSpy).not.toHaveBeenCalled();
    expect(placeSpy).not.toHaveBeenCalled();

    // 4. Hotkey guards: Ctrl+B or open modal dialog must NOT trigger market orders
    fireEvent.click(getByTestId('superdom-trade-toggle'));
    const domRoot = getByTestId('superdom-ladder-view');
    fireEvent.keyDown(domRoot, { key: 'b', ctrlKey: true });
    expect(placeSpy).not.toHaveBeenCalled();

    const modalEl = document.createElement('div');
    modalEl.setAttribute('role', 'dialog');
    document.body.appendChild(modalEl);
    try {
      fireEvent.keyDown(domRoot, { key: 'b' });
      expect(placeSpy).not.toHaveBeenCalled();
    } finally {
      document.body.removeChild(modalEl);
    }
  });

  it('P0 Performance: throttles high-frequency LocalTickRecorder listener notifications (<=4Hz)', () => {
    const t0 = 1_735_560_100_000;
    const listener = vi.fn();
    const unsub = sharedLocalTickRecorder.subscribe(listener);
    try {
      sharedLocalTickRecorder.startRecording({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        nowMs: t0,
      });
      listener.mockClear();

      // Burst 5 rapid trade batches synchronously (<10ms) — should NOT trigger 5 immediate React re-renders
      for (let i = 0; i < 5; i++) {
        sharedLocalTickRecorder.recordTrades('BINANCE_SPOT:BTCUSDT', 'BTCUSDT', [
          {
            tradeId: `burst_${i}`,
            timestampMs: t0 + 100 + i * 10,
            price: 95000 + i,
            quantity: 0.5,
            aggressorSide: 'BUY',
          } as never,
        ]);
      }

      // Leading edge + coalesced trailing timer => at most 1 synchronous emit during the burst
      expect(listener.mock.calls.length).toBeLessThanOrEqual(1);
      expect(sharedLocalTickRecorder.getStatus().tickCount).toBe(5);
    } finally {
      unsub();
    }
  });
});
