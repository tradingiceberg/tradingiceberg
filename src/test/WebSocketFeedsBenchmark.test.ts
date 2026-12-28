import { afterEach, describe, expect, it, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import {
  BinanceWsStreamEngine,
  type WsLike,
} from '../../electron/feeds/binance-ws-stream';
import {
  CoinDcxWsStreamEngine,
  FyersWsStreamEngine,
} from '../../electron/feeds/multi-broker-ws-stream';
import { ExnessRestAdapter } from '../../electron/feeds/exness-rest-adapter';
import { LiveQuotesService } from '../../electron/feeds/live-quotes-service';
import type { OrderBookSnapshotDTO } from '../../electron/feeds/types';
import type { StoredCandle, TimeSalesTick } from '../../electron/storage/types';

class BenchmarkMockWebSocket implements WsLike {
  public static instances: BenchmarkMockWebSocket[] = [];
  public readonly url: string;
  public readyState = 1;
  public binaryType?: string;
  public sent: string[] = [];
  public closed = false;
  public onopen: ((ev: unknown) => void) | null = null;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;
  public onclose: ((ev: unknown) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    BenchmarkMockWebSocket.instances.push(this);
  }

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  public triggerOpen(): void {
    this.onopen?.({});
  }

  public emit(data: unknown): void {
    this.onmessage?.({ data });
  }
}

function createFyersBinaryHsmSnapshot(
  topicId: number,
  ltpPaise: number,
  ltq: number,
  bidPaise: number,
  askPaise: number,
): ArrayBuffer {
  // Header (5B): [lenHi, lenLo, respType=6, scripCountHi=0, scripCountLo=1]
  // Scrip (24B): [dataType=83 ('S'), topicIdHi, topicIdLo, fieldCount=5, 5 x Int32BE]
  const buf = new ArrayBuffer(29);
  const dv = new DataView(buf);
  dv.setUint16(0, 29, false);
  dv.setUint8(2, 6);
  dv.setUint16(3, 1, false);
  dv.setUint8(5, 83);
  dv.setUint16(6, topicId, false);
  dv.setUint8(8, 5);
  dv.setInt32(9, ltpPaise, false);
  dv.setInt32(13, ltq, false);
  dv.setInt32(17, 1000, false); // dummy field 3
  dv.setInt32(21, bidPaise, false);
  dv.setInt32(25, askPaise, false);
  return buf;
}

describe('WebSocket & Live Market Data Feeds Throughput Benchmark (Binance, CoinDCX, FYERS, Swissquote)', () => {
  afterEach(() => {
    BenchmarkMockWebSocket.instances = [];
    vi.useRealTimers();
  });

  it('benchmarks BinanceWsStreamEngine (Spot + Futures): 10,000 mixed aggTrade + kline + L2 depth frames', () => {
    let tradeCount = 0;
    let candleCount = 0;
    let bookCount = 0;
    let resyncCount = 0;

    const engine = new BinanceWsStreamEngine({
      hasValidCredentials: () => true,
      webSocketCtor: BenchmarkMockWebSocket,
      callbacks: {
        onTradeUpdate: () => {
          tradeCount += 1;
        },
        onCandleUpdate: () => {
          candleCount += 1;
        },
        onOrderBookUpdate: () => {
          bookCount += 1;
        },
        onOrderBookResyncNeeded: () => {
          resyncCount += 1;
        },
      },
    });

    engine.syncLeases([
      {
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'SPOT',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: true,
      },
      {
        instrumentId: 'BINANCE_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'FUTURES',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: false,
      },
    ]);

    expect(BenchmarkMockWebSocket.instances).toHaveLength(2);
    const spotWs = BenchmarkMockWebSocket.instances[0];
    const futWs = BenchmarkMockWebSocket.instances[1];
    spotWs.triggerOpen();
    futWs.triggerOpen();

    // Seed L2 order book snapshot so all 500 L2 diffs validate sequentially without gaps
    const seedSnap: OrderBookSnapshotDTO = {
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      tickSize: 0.01,
      status: 'SYNCHRONIZED',
      statusReason: null,
      sequence: 1000,
      exchangeTimestampMs: Date.now(),
      updatedAtMs: Date.now(),
      requestedDepth: 50,
      supportedMaxDepth: 500,
      aggregationStep: 0,
      rawBidCount: 10,
      rawAskCount: 10,
      bestBid: 47700,
      bestAsk: 47700.1,
      spread: 0.1,
      spreadPct: 0.0002,
      midpoint: 47700.05,
      totalBidQty: 10,
      totalAskQty: 10,
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 47700 - i * 0.1, quantity: 1, total: i + 1 })),
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 47700.1 + i * 0.1, quantity: 1, total: i + 1 })),
      metrics: { snapshotCount: 1, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
    };
    engine.seedOrderBookSnapshot('BINANCE_SPOT:BTCUSDT', seedSnap, 1000);

    // Pre-build 10,000 realistic Binance combined-stream JSON payloads outside timed loop
    const nowBase = Date.now();
    const spotFrames: string[] = [];
    const futFrames: string[] = [];
    for (let i = 0; i < 4000; i += 1) {
      spotFrames.push(
        JSON.stringify({
          stream: 'btcusdt@aggTrade',
          data: {
            e: 'aggTrade',
            E: nowBase - 5,
            s: 'BTCUSDT',
            a: 4165580000 + i,
            p: (47700 + (i % 25) * 0.1).toFixed(2),
            q: '0.01500',
            T: nowBase - 5,
            m: i % 2 === 0,
          },
        }),
      );
      futFrames.push(
        JSON.stringify({
          stream: 'btcusdt@aggTrade',
          data: {
            e: 'aggTrade',
            E: nowBase - 4,
            s: 'BTCUSDT',
            a: 3623770000 + i,
            p: (47695 + (i % 25) * 0.1).toFixed(2),
            q: '0.050',
            T: nowBase - 4,
            m: i % 2 === 1,
          },
        }),
      );
    }
    for (let i = 0; i < 1500; i += 1) {
      spotFrames.push(
        JSON.stringify({
          stream: 'btcusdt@kline_1m',
          data: {
            e: 'kline',
            E: nowBase - 3,
            s: 'BTCUSDT',
            k: {
              t: Math.floor(nowBase / 60_000) * 60_000,
              i: '1m',
              o: '47700.00',
              h: '47710.00',
              l: '47690.00',
              c: (47700 + (i % 10) * 0.2).toFixed(2),
              v: (12.5 + i * 0.01).toFixed(4),
              V: (6.4 + i * 0.005).toFixed(4),
              n: 300 + i,
              x: i === 1499,
            },
          },
        }),
      );
    }
    for (let i = 0; i < 500; i += 1) {
      const seq = 1001 + i;
      spotFrames.push(
        JSON.stringify({
          stream: 'btcusdt@depth@100ms',
          data: {
            e: 'depthUpdate',
            E: nowBase - 2,
            s: 'BTCUSDT',
            U: seq,
            u: seq,
            b: [['47700.00', (1.2 + (i % 5) * 0.1).toFixed(3)]],
            a: [['47700.10', (0.9 + (i % 5) * 0.1).toFixed(3)]],
          },
        }),
      );
    }

    const memBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    for (let i = 0; i < spotFrames.length; i += 1) {
      spotWs.emit(spotFrames[i]);
    }
    for (let i = 0; i < futFrames.length; i += 1) {
      futWs.emit(futFrames[i]);
    }
    const elapsedMs = performance.now() - t0;
    const memDeltaMb = (process.memoryUsage().heapUsed - memBefore) / (1024 * 1024);

    const totalFrames = spotFrames.length + futFrames.length;
    const msgsPerSec = totalFrames / (elapsedMs / 1000);
    const usPerMsg = (elapsedMs * 1000) / totalFrames;

    console.info(
      `[BENCH][Binance WS] frames=${totalFrames} elapsed=${elapsedMs.toFixed(2)}ms throughput=${Math.round(msgsPerSec).toLocaleString()} msg/s avg=${usPerMsg.toFixed(2)}us/msg heapDelta=${memDeltaMb.toFixed(2)}MB`,
    );

    expect(tradeCount).toBe(8000);
    expect(candleCount).toBe(1500);
    expect(bookCount).toBe(500);
    expect(resyncCount).toBe(0);
    expect(engine.getTelemetry().sequenceGapsDetected).toBe(0);
    // Institutional budget: 10,000 mixed JSON+L2 frames must process well under 500ms (>20,000 msgs/sec)
    expect(elapsedMs).toBeLessThan(500);
    engine.stop();
  });

  it('benchmarks CoinDcxWsStreamEngine (Socket.IO EIO=3 double-JSON): 10,000 mixed trade + kline + depth frames', () => {
    let tradeCount = 0;
    let candleCount = 0;
    let bookCount = 0;

    const engine = new CoinDcxWsStreamEngine({
      hasValidCredentials: () => true,
      webSocketCtor: BenchmarkMockWebSocket,
      callbacks: {
        onTradeUpdate: () => {
          tradeCount += 1;
        },
        onCandleUpdate: () => {
          candleCount += 1;
        },
        onOrderBookUpdate: () => {
          bookCount += 1;
        },
      },
    });

    engine.syncLeases([
      {
        instrumentId: 'COINDCX_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        providerPair: 'B-BTC_USDT',
        productType: 'SPOT',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: true,
      },
    ]);

    const ws = BenchmarkMockWebSocket.instances[0];
    ws.triggerOpen();
    ws.emit('40');

    const nowBase = Date.now();
    const frames: string[] = [];
    for (let i = 0; i < 8000; i += 1) {
      const inner = JSON.stringify({
        s: 'BTCUSDT',
        p: (47734 + (i % 20) * 0.1).toFixed(2),
        q: '0.02500000',
        T: nowBase - 10,
        m: i % 2 === 0,
        channel: 'B-BTC_USDT',
        type: 'new-trade',
      });
      frames.push(`42${JSON.stringify(['new-trade', { event: 'new-trade', data: inner }])}`);
    }
    for (let i = 0; i < 1500; i += 1) {
      const inner = JSON.stringify({
        t: Math.floor(nowBase / 60_000) * 60_000,
        o: '47734.17',
        h: '47745.00',
        l: '47730.00',
        c: (47735 + (i % 10) * 0.2).toFixed(2),
        v: (1.5 + i * 0.005).toFixed(4),
        i: '1m',
        s: 'BTCUSDT',
        channel: 'B-BTC_USDT_1m',
        x: i === 1499,
      });
      frames.push(`42${JSON.stringify(['candlestick', { event: 'candlestick', data: inner }])}`);
    }
    for (let i = 0; i < 500; i += 1) {
      const inner = JSON.stringify({
        vs: 8500 + i,
        ts: nowBase - 5,
        s: 'BTCUSDT',
        pr: 'spot',
        bids: { '47734.17': (3.2 + (i % 4) * 0.1).toFixed(3), '47733.49': '0.500' },
        asks: { '47734.18': (0.45 + (i % 4) * 0.05).toFixed(3), '47734.90': '0.220' },
      });
      frames.push(`42${JSON.stringify(['depth-update', { event: 'depth-update', data: inner }])}`);
    }

    const memBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    for (let i = 0; i < frames.length; i += 1) {
      ws.emit(frames[i]);
    }
    const elapsedMs = performance.now() - t0;
    const memDeltaMb = (process.memoryUsage().heapUsed - memBefore) / (1024 * 1024);

    const msgsPerSec = frames.length / (elapsedMs / 1000);
    const usPerMsg = (elapsedMs * 1000) / frames.length;

    console.info(
      `[BENCH][CoinDCX WS] frames=${frames.length} elapsed=${elapsedMs.toFixed(2)}ms throughput=${Math.round(msgsPerSec).toLocaleString()} msg/s avg=${usPerMsg.toFixed(2)}us/msg heapDelta=${memDeltaMb.toFixed(2)}MB`,
    );

    expect(tradeCount).toBe(8000);
    expect(candleCount).toBe(1500);
    expect(bookCount).toBe(500);
    // Double-JSON Socket.IO frames still must process 10k frames well under 800ms
    expect(elapsedMs).toBeLessThan(800);
    engine.stop();
  });

  it('benchmarks FyersWsStreamEngine: 5,000 JSON quote frames + 5,000 Binary HSM v3 ArrayBuffer frames', () => {
    let tickCount = 0;

    const engine = new FyersWsStreamEngine({
      webSocketCtor: BenchmarkMockWebSocket,
      getAuthToken: () => 'DEMOAPP:DEMOTOKEN',
      callbacks: {
        onTradeTick: () => {
          tickCount += 1;
        },
      },
    });

    engine.syncLeases([
      {
        instrumentId: 'FYERS:NSE:RELIANCE',
        symbol: 'RELIANCE',
        fyersSymbol: 'NSE:RELIANCE-EQ',
      },
    ]);

    const ws = BenchmarkMockWebSocket.instances[0];
    ws.triggerOpen();
    expect(ws.binaryType).toBe('arraybuffer');

    // Register topic_id = 7 -> NSE:RELIANCE-EQ mapping via first JSON ack frame
    const nowSec = Math.floor(Date.now() / 1000);
    const jsonFrames: string[] = [];
    for (let i = 0; i < 5000; i += 1) {
      jsonFrames.push(
        JSON.stringify({
          symbol: 'NSE:RELIANCE-EQ',
          topic_id: 7,
          ltp: 2950 + (i % 40) * 0.05,
          last_traded_qty: 10 + (i % 50),
          bid_price: 2949.95,
          ask_price: 2950.05,
          last_traded_time: nowSec,
        }),
      );
    }

    const binaryFrames: ArrayBuffer[] = [];
    for (let i = 0; i < 5000; i += 1) {
      const px = 295000 + (i % 40) * 5;
      binaryFrames.push(createFyersBinaryHsmSnapshot(7, px, 25 + (i % 20), px - 5, px + 5));
    }

    const tJson0 = performance.now();
    for (let i = 0; i < jsonFrames.length; i += 1) {
      ws.emit(jsonFrames[i]);
    }
    const jsonElapsedMs = performance.now() - tJson0;

    const tBin0 = performance.now();
    for (let i = 0; i < binaryFrames.length; i += 1) {
      ws.emit(binaryFrames[i]);
    }
    const binElapsedMs = performance.now() - tBin0;

    const jsonRate = jsonFrames.length / (jsonElapsedMs / 1000);
    const binRate = binaryFrames.length / (binElapsedMs / 1000);

    console.info(
      `[BENCH][FYERS WS JSON] frames=5000 elapsed=${jsonElapsedMs.toFixed(2)}ms throughput=${Math.round(jsonRate).toLocaleString()} msg/s avg=${((jsonElapsedMs * 1000) / 5000).toFixed(2)}us/msg`,
    );
    console.info(
      `[BENCH][FYERS WS BINARY HSM] frames=5000 elapsed=${binElapsedMs.toFixed(2)}ms throughput=${Math.round(binRate).toLocaleString()} msg/s avg=${((binElapsedMs * 1000) / 5000).toFixed(2)}us/msg`,
    );

    expect(tickCount).toBe(10000);
    expect(jsonElapsedMs).toBeLessThan(350);
    expect(binElapsedMs).toBeLessThan(200);
    engine.stop();
  });

  it('benchmarks ExnessRestAdapter (Swissquote Live BBO HTTP Poll Tick Engine): 1,000 sequential live BBO ticks', async () => {
    // Pin to active Wednesday 14:00 UTC (London/NY overlap) so weekend gate allows live ticks
    vi.useFakeTimers({ toFake: ['Date'] });
    const wedMs = Date.UTC(2026, 11, 9, 14, 0, 0);
    vi.setSystemTime(wedMs);

    let tickIndex = 0;
    const mockFetch = async () => {
      tickIndex += 1;
      const bid = 1.0782 + (tickIndex % 20) * 0.00005;
      const ask = bid + 0.00016;
      const body = JSON.stringify([
        {
          topo: { platform: 'MT4', server: 'Live1' },
          spreadProfilePrices: [
            { spreadProfile: 'Standard', bidSpread: 0.8, askSpread: 0.8, bid, ask },
          ],
          ts: wedMs + tickIndex * 100,
        },
      ]);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => JSON.parse(body),
        text: async () => body,
      } as Response;
    };

    const adapter = new ExnessRestAdapter({
      fetchFn: mockFetch,
      minPollIntervalMs: 0,
    });

    const emittedTicks: TimeSalesTick[] = [];
    adapter.setLiveSwissTickSink((tick) => {
      emittedTicks.push(tick);
    });

    const seedCandles: StoredCandle[] = [
      {
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1m',
        openTimeMs: wedMs - 60_000,
        open: 1.0781,
        high: 1.0785,
        low: 1.078,
        close: 1.07825,
        volume: 120,
        isComplete: true,
        source: 'dukascopy_rest',
        updatedAtMs: wedMs,
      },
      {
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1m',
        openTimeMs: wedMs,
        open: 1.07825,
        high: 1.0783,
        low: 1.0782,
        close: 1.07825,
        volume: 5,
        isComplete: false,
        source: 'dukascopy_rest',
        updatedAtMs: wedMs,
      },
    ];

    const res = await adapter.tickCandleWithSwissquote('EXNESS:FOREX:EURUSD', '1m', seedCandles);
    // Strict BYO-Broker Mode: unauthenticated Swissquote BBO polling is retired
    expect(res).toBeNull();
    expect(emittedTicks.length).toBe(0);
  });

  it('locks in live protocol fixes: Binance Futures /market/stream, CoinDCX EIO=3 no-40 + Futures nested candles/depth, FYERS text ping/pong', () => {
    // 1. Binance Futures MUST connect to /market/stream (old /stream yields 0 msg/s)
    const binance = new BinanceWsStreamEngine({
      hasValidCredentials: () => true,
      webSocketCtor: BenchmarkMockWebSocket,
      callbacks: {
        onCandleUpdate: () => {},
        onTradeUpdate: () => {},
        onOrderBookUpdate: () => {},
        onOrderBookResyncNeeded: () => {},
      },
    });
    binance.syncLeases([
      {
        instrumentId: 'BINANCE_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'FUTURES',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: false,
      },
    ]);
    expect(BenchmarkMockWebSocket.instances).toHaveLength(1);
    expect(BenchmarkMockWebSocket.instances[0].url).toContain('wss://fstream.binance.com/market/stream?streams=');
    binance.stop();

    // 2. CoinDCX EIO=3 MUST NOT echo '40' on '0{...}' (prevents server CLOSED_1005 kick),
    //    subscribes Futures trades on @trades-futures, parses Futures nested candlestick array,
    //    routes pr='f' strictly to Futures, and parses depth-update-20 b/a tuple arrays!
    BenchmarkMockWebSocket.instances = [];
    const cdxCandles: StoredCandle[] = [];
    const cdxTrades: TimeSalesTick[] = [];
    const cdxBooks: OrderBookSnapshotDTO[] = [];
    const coindcx = new CoinDcxWsStreamEngine({
      hasValidCredentials: () => true,
      webSocketCtor: BenchmarkMockWebSocket,
      callbacks: {
        onCandleUpdate: (c) => cdxCandles.push(c),
        onTradeUpdate: (t) => cdxTrades.push(t),
        onOrderBookUpdate: (b) => cdxBooks.push(b),
      },
    });
    coindcx.syncLeases([
      {
        instrumentId: 'COINDCX_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        providerPair: 'B-BTC_USDT',
        productType: 'SPOT',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: false,
      },
      {
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        providerPair: 'B-BTC_USDT',
        productType: 'FUTURES',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: true,
      },
    ]);
    const cdxWs = BenchmarkMockWebSocket.instances[0];
    cdxWs.triggerOpen();
    expect(cdxWs.sent.some((m) => m.includes('B-BTC_USDT@trades-futures'))).toBe(true);
    const joinsAfterOpen = cdxWs.sent.length;
    // Server sends EIO=3 open + namespace ack '40'
    cdxWs.emit('0{"sid":"abc","upgrades":[],"pingInterval":25000,"pingTimeout":20000}');
    expect(cdxWs.sent).not.toContain('40');
    cdxWs.emit('40');
    // No duplicate joins after server '40'
    expect(cdxWs.sent.length).toBe(joinsAfterOpen);

    // Futures new-trade with pr='f' must route to COINDCX_FUTURES (not SPOT)
    cdxWs.emit(
      `42${JSON.stringify(['new-trade', { event: 'new-trade', data: JSON.stringify({ T: 1797166196118, p: '47703', q: '0.005', m: 0, s: 'B-BTC_USDT', pr: 'f' }) }])}`,
    );
    expect(cdxTrades).toHaveLength(1);
    expect(cdxTrades[0].instrumentId).toBe('COINDCX_FUTURES:BTCUSDT');
    expect(cdxTrades[0].provider).toBe('COINDCX_FUTURES');

    // Futures nested candlestick array format (`data.data: [{ open_time, duration, pair, is_closed }]`)
    cdxWs.emit(
      `42${JSON.stringify([
        'candlestick',
        {
          event: 'candlestick',
          data: JSON.stringify({
            data: [
              {
                open: '47719.80',
                close: '47703.00',
                high: '47731.50',
                low: '47697.70',
                volume: '54.094',
                open_time: 1797166140,
                pair: 'B-BTC_USDT',
                duration: '1m',
                symbol: 'BTCUSDT',
                is_closed: false,
              },
            ],
            ecode: 'B',
          }),
        },
      ])}`,
    );
    expect(cdxCandles).toHaveLength(1);
    expect(cdxCandles[0].instrumentId).toBe('COINDCX_FUTURES:BTCUSDT');
    expect(cdxCandles[0].openTimeMs).toBe(1797166140 * 1000);
    expect(cdxCandles[0].close).toBe(47703);

    // Futures depth-update-20 with b/a tuple arrays
    cdxWs.emit(
      `42${JSON.stringify([
        'depth-update-20',
        {
          event: 'depth-update-20',
          channel: 'B-BTC_USDT-futures',
          data: JSON.stringify({
            E: 1797166195980,
            s: 'BTCUSDT',
            b: [['47702.90', '14.530'], ['47702.80', '0.500']],
            a: [['47703.00', '8.200']],
          }),
        },
      ])}`,
    );
    expect(cdxBooks).toHaveLength(1);
    expect(cdxBooks[0].instrumentId).toBe('COINDCX_FUTURES:BTCUSDT');
    expect(cdxBooks[0].bestBid).toBe(47702.9);
    expect(cdxBooks[0].bestAsk).toBe(47703);
    coindcx.stop();

    // 3. FYERS heartbeat sends raw text 'ping' every 10s (not JSON {"T":"PING"}) & handles 'pong'
    vi.useFakeTimers();
    BenchmarkMockWebSocket.instances = [];
    const fyers = new FyersWsStreamEngine({
      webSocketCtor: BenchmarkMockWebSocket,
      getAuthToken: () => 'APPID-100:TOKEN',
      callbacks: { onTradeTick: () => {} },
    });
    fyers.syncLeases([
      { instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', fyersSymbol: 'NSE:RELIANCE-EQ' },
    ]);
    const fWs = BenchmarkMockWebSocket.instances[0];
    fWs.triggerOpen();
    vi.advanceTimersByTime(10_050);
    expect(fWs.sent).toContain('ping');
    expect(fWs.sent.some((s) => s.includes('"PING"'))).toBe(false);
    vi.advanceTimersByTime(45);
    fWs.emit('pong');
    expect(fyers.getTelemetry().avgLatencyMs).toBeGreaterThanOrEqual(40);
    fyers.stop();
  });

  it('makes zero unauthenticated Dukascopy/Swissquote requests in LiveQuotesService and ExnessRestAdapter under Strict BYO-Broker Mode', async () => {
    const wedMs = Date.UTC(2026, 11, 9, 14, 0, 0);
    const fetchSpy = vi.fn(async () => new Response('[]', { status: 200 }));
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      const svc = new LiveQuotesService({ timeoutMs: 2_000 });
      const q1 = await svc.getBatchQuotes(['EURUSD', 'BTCUSDT']);
      expect(q1.EURUSD).toBeUndefined();
      expect(q1.BTCUSDT).toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = origFetch;
    }

    const adapter = new ExnessRestAdapter({
      minPollIntervalMs: 0,
      fetchFn: fetchSpy as unknown as typeof fetch,
    });
    expect(
      await adapter.fetchBackgroundBidAsk1mChunk({
        symbol: 'CHFJPY',
        endTimeMs: wedMs,
        limit: 10,
      }),
    ).toEqual([]);
    expect(
      await adapter.fetchCandles({
        instrumentId: 'EXNESS:FOREX:XAGUSD',
        symbol: 'XAGUSD',
        timeframe: '15m',
        limit: 10,
      }),
    ).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
