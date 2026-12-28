/**
 * Zero-Network Synthetic Market Simulation Engine (`SimulationFeedEngine`).
 *
 * Commercial Launch Compliance (Option 1 — Dual-CTA Blank Chart + Honest Simulation):
 *  - Makes ZERO external HTTP or WebSocket requests.
 *  - Defaults strictly to OFF (`isSimulationModeActive() === false`) so fresh installs
 *    remain 100% BYO-Broker fail-closed until the user explicitly clicks "Try Simulation Mode".
 *  - Synthesizes realistic, self-consistent OHLCV candles (with seamless scroll-left pagination
 *    and tab-resume gap healing), 50-level L2 Order Book depth + Whale Walls, Order Book History
 *    (for Liquidity Radar / Heatmap), Time & Sales aggressive prints, Large Orders, and
 *    tick-accurate cloned Footprint clusters.
 *  - Memory-bounded with LRU caps (protecting active leases) and lazy L2 seeding so Watchlist
 *    polling never evicts active charts or leaks heap.
 */

import type {
  CanonicalCandle,
  FootprintAvailability,
  FootprintCandle,
  FootprintClusterLevel,
  FootprintLatestResponse,
  FootprintLiveUpdateEvent,
  FootprintQueryResponse,
  Instrument,
  InstrumentTickerSnapshot,
  OrderBookHistorySnapshot,
  OrderBookLevel,
  OrderBookSnapshotView,
  ProductType,
  Timeframe,
  TimeSalesAggressorSide,
  TimeSalesResponse,
  TimeSalesTradeRecord,
} from '../types/market';
import {
  getNominalTimeframeDurationSec,
  isTickTimeframe,
  parseTickCount,
} from '../utils/timeframe';
import { liveMarketBus } from './live-market-bus';

export const SIMULATION_MODE_SOURCE = 'SIMULATION_SYNTHETIC';
export const SIMULATION_MODE_PROVIDER = 'SIMULATION';
export const SIMULATION_MODE_BANNER_TEXT =
  'Simulated Mode ON · Connect Broker for Live Data';

/**
 * Curated zero-network synthetic practice instruments shown in Symbol Search, Watchlist,
 * and Compare modal when Simulation Mode is active without any live broker connected.
 * Uses honest `SIMULATION` provider identity (never masquerades as FYERS/Binance/CoinDCX/Exness).
 */
export const SIMULATION_PRACTICE_INSTRUMENTS: readonly Instrument[] = [
  {
    id: 'SIM:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Synthetic Practice)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'SIMULATION',
    productType: 'SPOT',
    pipSize: 0.5,
    pricePrecision: 2,
    quantityPrecision: 4,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:ETHUSDT',
    symbol: 'ETHUSDT',
    displayName: 'Ethereum / Tether (Synthetic Practice)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'ETH',
    quoteCurrency: 'USDT',
    dataProvider: 'SIMULATION',
    productType: 'SPOT',
    pipSize: 0.1,
    pricePrecision: 2,
    quantityPrecision: 3,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:SOLUSDT',
    symbol: 'SOLUSDT',
    displayName: 'Solana / Tether (Synthetic Practice)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'SOL',
    quoteCurrency: 'USDT',
    dataProvider: 'SIMULATION',
    productType: 'SPOT',
    pipSize: 0.05,
    pricePrecision: 2,
    quantityPrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:BNBUSDT',
    symbol: 'BNBUSDT',
    displayName: 'BNB / Tether (Synthetic Practice)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BNB',
    quoteCurrency: 'USDT',
    dataProvider: 'SIMULATION',
    productType: 'SPOT',
    pipSize: 0.1,
    pricePrecision: 2,
    quantityPrecision: 3,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:XAUUSD',
    symbol: 'XAUUSD',
    displayName: 'Gold Spot / USD (Synthetic Practice)',
    assetCategory: 'FOREX',
    baseCurrency: 'XAU',
    quoteCurrency: 'USD',
    dataProvider: 'SIMULATION',
    productType: 'FOREX',
    pipSize: 0.1,
    pricePrecision: 2,
    quantityPrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:EURUSD',
    symbol: 'EURUSD',
    displayName: 'Euro / US Dollar (Synthetic Practice)',
    assetCategory: 'FOREX',
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    dataProvider: 'SIMULATION',
    productType: 'FOREX',
    pipSize: 0.0001,
    pricePrecision: 5,
    quantityPrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:GBPUSD',
    symbol: 'GBPUSD',
    displayName: 'British Pound / USD (Synthetic Practice)',
    assetCategory: 'FOREX',
    baseCurrency: 'GBP',
    quoteCurrency: 'USD',
    dataProvider: 'SIMULATION',
    productType: 'FOREX',
    pipSize: 0.0001,
    pricePrecision: 5,
    quantityPrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:USDJPY',
    symbol: 'USDJPY',
    displayName: 'US Dollar / Japanese Yen (Synthetic Practice)',
    assetCategory: 'FOREX',
    baseCurrency: 'USD',
    quoteCurrency: 'JPY',
    dataProvider: 'SIMULATION',
    productType: 'FOREX',
    pipSize: 0.01,
    pricePrecision: 3,
    quantityPrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:USOIL',
    symbol: 'USOIL',
    displayName: 'WTI Crude Oil (Synthetic Practice)',
    assetCategory: 'FOREX',
    baseCurrency: 'USOIL',
    quoteCurrency: 'USD',
    dataProvider: 'SIMULATION',
    productType: 'FOREX',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:NIFTY50',
    symbol: 'NIFTY 50',
    displayName: 'NIFTY 50 Index (Synthetic Practice)',
    assetCategory: 'INDEX',
    baseCurrency: 'NIFTY',
    quoteCurrency: 'INR',
    dataProvider: 'SIMULATION',
    productType: 'INDEX',
    pipSize: 0.05,
    pricePrecision: 2,
    quantityPrecision: 0,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:BANKNIFTY',
    symbol: 'BANKNIFTY',
    displayName: 'NIFTY Bank Index (Synthetic Practice)',
    assetCategory: 'INDEX',
    baseCurrency: 'BANKNIFTY',
    quoteCurrency: 'INR',
    dataProvider: 'SIMULATION',
    productType: 'INDEX',
    pipSize: 0.05,
    pricePrecision: 2,
    quantityPrecision: 0,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'SIM:RELIANCE',
    symbol: 'RELIANCE',
    displayName: 'Reliance Industries (Synthetic Practice)',
    assetCategory: 'STOCK',
    baseCurrency: 'RELIANCE',
    quoteCurrency: 'INR',
    dataProvider: 'SIMULATION',
    productType: 'STOCK',
    pipSize: 0.05,
    pricePrecision: 2,
    quantityPrecision: 0,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
];

/**
 * Picks the closest synthetic practice instrument for the given symbol (defaulting to BTCUSDT)
 * so launching Simulated Mode never leaves an unconnected third-party broker symbol in the header.
 */
export function pickSimulationPracticeInstrument(currentSymbol?: string | null): Instrument {
  const clean = String(currentSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (clean.includes('BANKNIFTY') || clean.includes('NIFTYBANK')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:BANKNIFTY') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('NIFTY')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:NIFTY50') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('RELIANCE')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:RELIANCE') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('XAU') || clean.includes('GOLD')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:XAUUSD') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('EURUSD') || clean.startsWith('EUR')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:EURUSD') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('GBPUSD') || clean.startsWith('GBP')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:GBPUSD') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('USDJPY') || clean.includes('JPY')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:USDJPY') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('USOIL') || clean.includes('CRUDE') || clean.includes('WTI')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:USOIL') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('ETH')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:ETHUSDT') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('SOL')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:SOLUSDT') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  if (clean.includes('BNB')) {
    return SIMULATION_PRACTICE_INSTRUMENTS.find((i) => i.id === 'SIM:BNBUSDT') ?? SIMULATION_PRACTICE_INSTRUMENTS[0];
  }
  return SIMULATION_PRACTICE_INSTRUMENTS[0];
}

export interface SimulationStreamEnvelope {
  type: string;
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
}

export type SimulationStreamListener = (event: SimulationStreamEnvelope) => void;

export interface SimulationSymbolProfile {
  symbol: string;
  anchorPrice: number;
  tickSize: number;
  pricePrecision: number;
  qtyPrecision: number;
  baseBarVolatility: number;
  baseBarVolume: number;
  baseTradeQty: number;
  spreadTicks: number;
  productType: ProductType;
}

interface SimWhaleWall {
  side: 'BID' | 'ASK';
  offsetTicks: number;
  sizeMultiplier: number;
  ttlTicks: number;
}

interface SimSeriesState {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  durationMs: number;
  candles: CanonicalCandle[];
  footprintByOpenMs: Map<number, FootprintCandle>;
  footprintTickSize: number;
  earliestExtensionCount: number;
}

interface SimInstrumentRuntime {
  instrumentId: string;
  symbol: string;
  profile: SimulationSymbolProfile;
  midPrice: number;
  sessionOpenPrice: number;
  momentum: number;
  sequence: number;
  l2Hydrated: boolean;
  orderBook: OrderBookSnapshotView | null;
  orderBookHistory: OrderBookHistorySnapshot[];
  trades: TimeSalesTradeRecord[];
  largeOrders: Array<{
    eventId: string;
    instrumentId: string;
    symbol: string;
    provider: string;
    timestampMs: number;
    price: number;
    qty: number;
    notionalValue: number;
    side: 'BUY' | 'SELL';
    eventType?: string;
    thresholdUsed?: number;
  }>;
  whaleWalls: SimWhaleWall[];
  cumulativeVolume: number;
  rngState: number;
  tradeSeq: number;
}

interface ActiveSimLease {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  owners: Set<string>;
}

const MAX_RUNTIMES_CACHE = 32;
const MAX_SERIES_CACHE = 24;
const MAX_LIVE_SERIES_BARS = 6_000;
const MAX_HISTORY_EXTENSIONS = 12;
const MAX_TRADES_BUFFER = 250;
const MAX_BOOK_HISTORY = 160;
const MAX_LARGE_ORDERS = 120;
const STANDARD_BOOK_DEPTH = 50;
const SIM_TICK_INTERVAL_MS = 350;

let simulationModeEnabled = false;
const modeListeners = new Set<(enabled: boolean) => void>();
let pausePredicate: (() => boolean) | null = null;

export function setSimulationPausePredicate(fn: (() => boolean) | null): void {
  pausePredicate = fn;
}

export function isSimulationModeActive(): boolean {
  return simulationModeEnabled;
}

export function subscribeSimulationMode(listener: (enabled: boolean) => void): () => void {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

export function setSimulationModeActive(enabled: boolean): void {
  const next = Boolean(enabled);
  if (next === simulationModeEnabled) return;
  simulationModeEnabled = next;
  if (!next) {
    sharedSimulationFeedEngine.stopAllStreams();
  }
  for (const listener of modeListeners) {
    try {
      listener(next);
    } catch {
      // isolate subscriber errors
    }
  }
}

function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h === 0 ? 0x9e3779b9 : h;
}

function nextRand(stateRef: { s: number }): number {
  let x = stateRef.s | 0;
  if (x === 0) x = 0x6d2b79f5;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  stateRef.s = x >>> 0;
  return (x >>> 0) / 4294967296;
}

function nextNormal(stateRef: { s: number }): number {
  return (
    nextRand(stateRef) +
    nextRand(stateRef) +
    nextRand(stateRef) +
    nextRand(stateRef) +
    nextRand(stateRef) +
    nextRand(stateRef) -
    3
  ) * 1.41421356;
}

function roundToPrecision(value: number, precision: number): number {
  const factor = Math.pow(10, Math.max(0, Math.min(8, precision)));
  return Math.round(value * factor) / factor;
}

function quantizeToTick(price: number, tickSize: number, precision: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) {
    return roundToPrecision(price, precision);
  }
  return roundToPrecision(Math.round(price / tickSize) * tickSize, precision);
}

function normalizeIdentity(instrumentId?: string | null, symbol?: string | null): string {
  return String(instrumentId || symbol || 'SIM:BTCUSDT').trim().toUpperCase();
}

function normalizeSymbolLabel(symbol?: string | null, instrumentId?: string | null): string {
  const raw = String(symbol || instrumentId || 'BTCUSDT').trim().toUpperCase();
  if (!raw) return 'BTCUSDT';
  const parts = raw.split(':');
  return parts[parts.length - 1] || raw;
}

function normalizeTf(timeframe: Timeframe): string {
  const t = String(timeframe || '15m').trim();
  const m = /^(\d+)([smhdwMtT])$/.exec(t);
  if (!m) return t || '15m';
  const [, num, unit] = m;
  if (unit === 'M') return `${num}M`;
  if (unit === 'm') return `${num}m`;
  if (unit === 'h' || unit === 'H') return `${num}h`;
  if (unit === 'd' || unit === 'D') return `${num}D`;
  if (unit === 'w' || unit === 'W') return `${num}W`;
  if (unit === 's') return `${num}s`;
  if (unit === 't' || unit === 'T') return `${num}T`;
  return t;
}

function getEffectiveBarDurationMs(timeframe: Timeframe): number {
  if (isTickTimeframe(timeframe)) {
    const ticks = parseTickCount(timeframe) ?? 100;
    return Math.max(1_000, Math.min(180_000, Math.round(ticks * 450)));
  }
  const sec = getNominalTimeframeDurationSec(timeframe) ?? 60;
  return Math.max(1_000, sec * 1_000);
}

function alignBucketMs(timestampMs: number, durationMs: number): number {
  const safeDur = Math.max(1_000, durationMs);
  return Math.floor(timestampMs / safeDur) * safeDur;
}

function cloneFootprintCandle(fp: FootprintCandle): FootprintCandle {
  return {
    ...fp,
    levels: fp.levels.map((l) => ({ ...l })),
  };
}

export function resolveSimulationProfile(
  instrumentId?: string | null,
  symbol?: string | null,
): SimulationSymbolProfile {
  const id = normalizeIdentity(instrumentId, symbol);
  const sym = normalizeSymbolLabel(symbol, instrumentId);
  const clean = sym.replace(/[-_/.]/g, '').replace(/(EQ|INDEX|FUT|PERP)$/i, '');

  const isInr =
    id.includes('FYERS:') ||
    id.includes('NSE:') ||
    id.includes('BSE:') ||
    id.includes('MCX:') ||
    clean.endsWith('INR');
  const isFutures = id.includes('FUTURES') || id.includes('PERP') || sym.includes('FUT');

  if (clean.startsWith('BTC')) {
    const inr = clean.endsWith('INR');
    return {
      symbol: sym,
      anchorPrice: inr ? 8_145_000 : 94_250,
      tickSize: inr ? 100 : 0.5,
      pricePrecision: inr ? 0 : 2,
      qtyPrecision: 4,
      baseBarVolatility: 0.0022,
      baseBarVolume: 48,
      baseTradeQty: 0.35,
      spreadTicks: 2,
      productType: isFutures ? 'FUTURES' : 'SPOT',
    };
  }
  if (clean.startsWith('ETH')) {
    const inr = clean.endsWith('INR');
    return {
      symbol: sym,
      anchorPrice: inr ? 284_500 : 3_285,
      tickSize: inr ? 10 : 0.1,
      pricePrecision: inr ? 0 : 2,
      qtyPrecision: 3,
      baseBarVolatility: 0.0026,
      baseBarVolume: 420,
      baseTradeQty: 2.8,
      spreadTicks: 2,
      productType: isFutures ? 'FUTURES' : 'SPOT',
    };
  }
  if (clean.startsWith('SOL')) {
    return {
      symbol: sym,
      anchorPrice: 186.4,
      tickSize: 0.05,
      pricePrecision: 2,
      qtyPrecision: 2,
      baseBarVolatility: 0.0034,
      baseBarVolume: 2_800,
      baseTradeQty: 22,
      spreadTicks: 2,
      productType: isFutures ? 'FUTURES' : 'SPOT',
    };
  }
  if (clean.includes('XAU') || clean.includes('GOLD')) {
    return {
      symbol: sym,
      anchorPrice: 2_742.5,
      tickSize: 0.1,
      pricePrecision: 2,
      qtyPrecision: 2,
      baseBarVolatility: 0.0011,
      baseBarVolume: 1_250,
      baseTradeQty: 4.5,
      spreadTicks: 2,
      productType: 'FOREX',
    };
  }
  if (clean.includes('XAG') || clean.includes('SILVER')) {
    return {
      symbol: sym,
      anchorPrice: 31.48,
      tickSize: 0.01,
      pricePrecision: 3,
      qtyPrecision: 2,
      baseBarVolatility: 0.0018,
      baseBarVolume: 3_400,
      baseTradeQty: 18,
      spreadTicks: 2,
      productType: 'FOREX',
    };
  }
  if (clean.includes('USOIL') || clean.includes('WTI') || clean.includes('CRUDE')) {
    return {
      symbol: sym,
      anchorPrice: isInr ? 6_180 : 72.8,
      tickSize: isInr ? 1 : 0.01,
      pricePrecision: isInr ? 0 : 2,
      qtyPrecision: 2,
      baseBarVolatility: 0.002,
      baseBarVolume: 1_900,
      baseTradeQty: 12,
      spreadTicks: 2,
      productType: 'FOREX',
    };
  }
  if (clean.includes('BANKNIFTY') || clean.includes('NIFTYBANK')) {
    return {
      symbol: sym,
      anchorPrice: 51_850,
      tickSize: 0.5,
      pricePrecision: 2,
      qtyPrecision: 0,
      baseBarVolatility: 0.0014,
      baseBarVolume: 18_500,
      baseTradeQty: 150,
      spreadTicks: 2,
      productType: 'INDEX',
    };
  }
  if (clean.includes('FINNIFTY')) {
    return {
      symbol: sym,
      anchorPrice: 23_940,
      tickSize: 0.25,
      pricePrecision: 2,
      qtyPrecision: 0,
      baseBarVolatility: 0.0012,
      baseBarVolume: 14_000,
      baseTradeQty: 120,
      spreadTicks: 2,
      productType: 'INDEX',
    };
  }
  if (clean.includes('SENSEX')) {
    return {
      symbol: sym,
      anchorPrice: 81_240,
      tickSize: 0.5,
      pricePrecision: 2,
      qtyPrecision: 0,
      baseBarVolatility: 0.0011,
      baseBarVolume: 12_000,
      baseTradeQty: 80,
      spreadTicks: 2,
      productType: 'INDEX',
    };
  }
  if (clean.includes('NIFTY')) {
    return {
      symbol: sym,
      anchorPrice: 24_680,
      tickSize: 0.25,
      pricePrecision: 2,
      qtyPrecision: 0,
      baseBarVolatility: 0.0011,
      baseBarVolume: 26_000,
      baseTradeQty: 225,
      spreadTicks: 2,
      productType: 'INDEX',
    };
  }

  const fxAnchors: Record<string, number> = {
    EURUSD: 1.0842,
    GBPUSD: 1.2738,
    AUDUSD: 0.6645,
    NZDUSD: 0.6085,
    USDCAD: 1.3845,
    USDCHF: 0.8765,
    EURGBP: 0.8512,
    EURNZD: 1.7815,
    EURAUD: 1.6315,
    GBPAUD: 1.9165,
    USDJPY: 153.45,
    EURJPY: 166.35,
    GBPJPY: 195.45,
    AUDJPY: 101.95,
  };
  for (const [pair, anchor] of Object.entries(fxAnchors)) {
    if (clean.startsWith(pair)) {
      const isJpy = pair.endsWith('JPY');
      return {
        symbol: sym,
        anchorPrice: anchor,
        tickSize: isJpy ? 0.005 : 0.00005,
        pricePrecision: isJpy ? 3 : 5,
        qtyPrecision: 2,
        baseBarVolatility: 0.00075,
        baseBarVolume: 4_200,
        baseTradeQty: 35,
        spreadTicks: 2,
        productType: 'FOREX',
      };
    }
  }
  if (id.startsWith('FOREX:') || id.startsWith('EXNESS:') || id.startsWith('MT5:') || id.startsWith('CTRADER:')) {
    const isJpy = clean.includes('JPY');
    const h = hashSeed(clean);
    const anchor = isJpy ? 100 + (h % 90) : 0.72 + ((h % 900) / 1000);
    return {
      symbol: sym,
      anchorPrice: roundToPrecision(anchor, isJpy ? 3 : 5),
      tickSize: isJpy ? 0.005 : 0.00005,
      pricePrecision: isJpy ? 3 : 5,
      qtyPrecision: 2,
      baseBarVolatility: 0.0008,
      baseBarVolume: 3_600,
      baseTradeQty: 28,
      spreadTicks: 2,
      productType: 'FOREX',
    };
  }

  if (isInr) {
    const h = hashSeed(clean);
    const anchor = roundToPrecision(320 + (h % 2_850), 2);
    return {
      symbol: sym,
      anchorPrice: anchor,
      tickSize: 0.05,
      pricePrecision: 2,
      qtyPrecision: 0,
      baseBarVolatility: 0.0016,
      baseBarVolume: 16_500,
      baseTradeQty: 140,
      spreadTicks: 2,
      productType: 'STOCK',
    };
  }

  const h = hashSeed(clean || id);
  const anchor = roundToPrecision(65 + (h % 820), 2);
  return {
    symbol: sym,
    anchorPrice: anchor,
    tickSize: 0.05,
    pricePrecision: 2,
    qtyPrecision: 2,
    baseBarVolatility: 0.0019,
    baseBarVolume: 1_500,
    baseTradeQty: 15,
    spreadTicks: 2,
    productType: isFutures ? 'FUTURES' : 'SPOT',
  };
}

function computeFootprintStep(profile: SimulationSymbolProfile, timeframeMs: number): number {
  const scale = Math.max(1, Math.sqrt(timeframeMs / 60_000));
  const rawStep = profile.tickSize * Math.max(1, Math.round(scale * 1.5));
  return roundToPrecision(Math.max(profile.tickSize, rawStep), profile.pricePrecision);
}

function buildFootprintCandleForBar(
  candle: CanonicalCandle,
  instrumentId: string,
  profile: SimulationSymbolProfile,
  fpTickSize: number,
  rng: { s: number },
): FootprintCandle {
  const safeTick = Math.max(profile.tickSize, fpTickSize);
  const lowIdx = Math.floor(candle.low / safeTick);
  const highIdx = Math.max(lowIdx, Math.ceil(candle.high / safeTick));
  const maxLevels = 24;
  const span = highIdx - lowIdx + 1;
  const stride = span > maxLevels ? Math.ceil(span / maxLevels) : 1;
  const effectiveTick = roundToPrecision(safeTick * stride, profile.pricePrecision);

  const isBull = candle.close >= candle.open;
  const bodyLow = Math.min(candle.open, candle.close);
  const bodyHigh = Math.max(candle.open, candle.close);
  const range = Math.max(effectiveTick, candle.high - candle.low);
  const pocCenter = candle.open + (candle.close - candle.open) * (0.45 + nextRand(rng) * 0.25);

  // Deduplicate quantized price levels cleanly via Map when stride > 1
  const weightByPrice = new Map<number, number>();
  let weightSum = 0;
  for (let idx = lowIdx; idx <= highIdx; idx += stride) {
    const price = quantizeToTick(idx * safeTick, effectiveTick, profile.pricePrecision);
    const distFromPoc = Math.abs(price - pocCenter) / range;
    const inBody = price >= bodyLow && price <= bodyHigh ? 1.35 : 0.72;
    const bell = Math.max(0.08, Math.exp(-distFromPoc * distFromPoc * 3.1) * inBody * (0.75 + nextRand(rng) * 0.55));
    weightByPrice.set(price, (weightByPrice.get(price) ?? 0) + bell);
    weightSum += bell;
  }
  if (weightByPrice.size === 0) {
    weightByPrice.set(candle.close, 1);
    weightSum = 1;
  }

  const rawWeights = Array.from(weightByPrice.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([price, weight]) => ({ price, weight }));

  const minFloor = profile.qtyPrecision === 0 ? 1 : Math.pow(10, -profile.qtyPrecision);
  const totalVol = Math.max(minFloor, candle.volume);
  const levels: FootprintClusterLevel[] = [];
  let totalBidVolume = 0;
  let totalAskVolume = 0;
  let totalTrades = 0;

  for (let i = 0; i < rawWeights.length; i += 1) {
    const { price, weight } = rawWeights[i];
    const levelVol = roundToPrecision((totalVol * weight) / weightSum, profile.qtyPrecision);
    const directionalBias = isBull ? 0.58 : 0.42;
    const imbalanceBoost =
      i > 0 && i < rawWeights.length - 1 && nextRand(rng) < 0.22
        ? isBull
          ? 0.24
          : -0.24
        : 0;
    const askRatio = Math.min(
      0.9,
      Math.max(0.1, directionalBias + imbalanceBoost + (nextRand(rng) - 0.5) * 0.22),
    );
    const askVolume = roundToPrecision(levelVol * askRatio, profile.qtyPrecision);
    const bidVolume = roundToPrecision(Math.max(0, levelVol - askVolume), profile.qtyPrecision);
    const tradeCount = Math.max(1, Math.round(levelVol / Math.max(0.01, profile.baseTradeQty * 0.6)));
    totalBidVolume += bidVolume;
    totalAskVolume += askVolume;
    totalTrades += tradeCount;

    levels.push({
      priceLevel: price,
      bidVolume,
      askVolume,
      unclassifiedVolume: 0,
      delta: roundToPrecision(askVolume - bidVolume, profile.qtyPrecision),
      totalVolume: roundToPrecision(bidVolume + askVolume, profile.qtyPrecision),
      tradeCount,
      unclassifiedTradeCount: 0,
    });
  }

  return {
    instrumentId,
    symbol: candle.symbol,
    provider: SIMULATION_MODE_PROVIDER,
    productType: profile.productType,
    timeframe: candle.timeframe,
    candleOpenMs: candle.openTimeMs,
    tickSize: effectiveTick,
    captureStartMs: candle.openTimeMs,
    lastTradeMs: candle.openTimeMs + 1000,
    totalBidVolume: roundToPrecision(totalBidVolume, profile.qtyPrecision),
    totalAskVolume: roundToPrecision(totalAskVolume, profile.qtyPrecision),
    totalUnclassifiedVolume: 0,
    candleDelta: roundToPrecision(totalAskVolume - totalBidVolume, profile.qtyPrecision),
    totalVolume: roundToPrecision(totalBidVolume + totalAskVolume, profile.qtyPrecision),
    tradeCount: totalTrades,
    unclassifiedTradeCount: 0,
    provenance: SIMULATION_MODE_SOURCE,
    aggressorClassification: 'EXCHANGE_MAKER_FLAG',
    completenessStatus: 'COMPLETE',
    integrityStatus: 'NO_KNOWN_LOCAL_LOSS',
    isComplete: candle.isComplete,
    hasMissingData: false,
    isEstimated: false,
    updatedAtMs: Date.now(),
    levels,
  };
}

export class SimulationFeedEngine {
  private readonly runtimes = new Map<string, SimInstrumentRuntime>();
  private readonly seriesMap = new Map<string, SimSeriesState>();
  private readonly activeLeases = new Map<string, ActiveSimLease>();
  private readonly streamListeners = new Set<SimulationStreamListener>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private eventSeq = 1;

  public onStreamEvent(listener: SimulationStreamListener): () => void {
    this.streamListeners.add(listener);
    return () => {
      this.streamListeners.delete(listener);
    };
  }

  private emitEnvelope(type: string, payload: Record<string, unknown>): void {
    const envelope: SimulationStreamEnvelope = {
      type,
      seq: this.eventSeq++,
      timestampMs: Date.now(),
      payload,
    };
    for (const listener of this.streamListeners) {
      try {
        listener(envelope);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private isInstrumentLeased(instrumentId: string): boolean {
    for (const lease of this.activeLeases.values()) {
      if (lease.instrumentId === instrumentId) return true;
    }
    return false;
  }

  private evictInactiveRuntimesIfNeeded(protectedId: string): void {
    while (this.runtimes.size >= MAX_RUNTIMES_CACHE) {
      let evicted = false;
      for (const key of this.runtimes.keys()) {
        if (key === protectedId || this.isInstrumentLeased(key)) continue;
        this.runtimes.delete(key);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  private evictInactiveSeriesIfNeeded(protectedKey: string): void {
    while (this.seriesMap.size >= MAX_SERIES_CACHE) {
      let evicted = false;
      for (const key of this.seriesMap.keys()) {
        if (key === protectedKey || this.activeLeases.has(key)) continue;
        this.seriesMap.delete(key);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  private getOrCreateRuntime(instrumentId?: string | null, symbol?: string | null): SimInstrumentRuntime {
    const id = normalizeIdentity(instrumentId, symbol);
    const existing = this.runtimes.get(id);
    if (existing) {
      this.runtimes.delete(id);
      this.runtimes.set(id, existing);
      return existing;
    }

    this.evictInactiveRuntimesIfNeeded(id);
    const sym = normalizeSymbolLabel(symbol, instrumentId);
    const profile = resolveSimulationProfile(id, sym);
    const rng = { s: hashSeed(`${id}::runtime`) };
    // Light deterministic offset from anchor so quotes look immediately realistic
    const initOffset = nextNormal(rng) * profile.tickSize * 6;
    const initMid = Math.max(
      profile.tickSize * 20,
      quantizeToTick(profile.anchorPrice + initOffset, profile.tickSize, profile.pricePrecision),
    );
    const whaleWalls: SimWhaleWall[] = [
      { side: 'BID', offsetTicks: 6, sizeMultiplier: 7.5, ttlTicks: 38 },
      { side: 'ASK', offsetTicks: 7, sizeMultiplier: 8.2, ttlTicks: 42 },
      { side: 'BID', offsetTicks: 15, sizeMultiplier: 11.5, ttlTicks: 64 },
      { side: 'ASK', offsetTicks: 16, sizeMultiplier: 10.4, ttlTicks: 58 },
    ];

    const runtime: SimInstrumentRuntime = {
      instrumentId: id,
      symbol: sym,
      profile,
      midPrice: initMid,
      sessionOpenPrice: profile.anchorPrice,
      momentum: 0,
      sequence: 1,
      l2Hydrated: false,
      orderBook: null,
      orderBookHistory: [],
      trades: [],
      largeOrders: [],
      whaleWalls,
      cumulativeVolume: profile.baseBarVolume * 40,
      rngState: rng.s,
      tradeSeq: 1,
    };

    this.runtimes.set(id, runtime);
    return runtime;
  }

  /** Lazily hydrates L2 Order Book, 60-snapshot History Ribbon, Time & Sales & Whale Prints on first L2 demand. */
  private ensureL2Hydrated(runtime: SimInstrumentRuntime): void {
    if (runtime.l2Hydrated && runtime.orderBook) return;
    const rng = { s: runtime.rngState };
    const nowMs = Date.now();
    const { instrumentId: id, symbol: sym, profile, whaleWalls } = runtime;

    const histCount = 60;
    let histMid = runtime.midPrice;
    for (let i = histCount; i >= 1; i -= 1) {
      const ts = nowMs - i * 15_000;
      const step = nextNormal(rng) * profile.tickSize * 2.4;
      histMid = Math.max(
        profile.tickSize * 20,
        quantizeToTick(histMid + step + (runtime.midPrice - histMid) * 0.14, profile.tickSize, profile.pricePrecision),
      );
      const snap = this.buildOrderBookSnapshot(id, sym, profile, histMid, i, whaleWalls, rng, ts, 24);
      runtime.orderBookHistory.push({
        instrumentId: id,
        symbol: sym,
        provider: SIMULATION_MODE_PROVIDER,
        productType: profile.productType,
        timestampMs: ts,
        sequence: i,
        tickSize: profile.tickSize,
        bestBid: snap.bestBid,
        bestAsk: snap.bestAsk,
        bids: snap.bids.map((b) => ({ price: b.price, quantity: b.quantity, orderCount: b.orderCount })),
        asks: snap.asks.map((a) => ({ price: a.price, quantity: a.quantity, orderCount: a.orderCount })),
        depthCapability: 'TBT_50',
      });
    }
    runtime.sequence = Math.max(runtime.sequence, histCount + 1);
    runtime.orderBook = this.buildOrderBookSnapshot(
      id,
      sym,
      profile,
      runtime.midPrice,
      runtime.sequence,
      whaleWalls,
      rng,
      nowMs,
      STANDARD_BOOK_DEPTH,
    );

    for (let i = 80; i >= 1; i -= 1) {
      const ts = nowMs - i * 750;
      const side: TimeSalesAggressorSide = nextRand(rng) >= 0.49 ? 'BUY' : 'SELL';
      const isWhale = nextRand(rng) < 0.08;
      const qty = roundToPrecision(
        profile.baseTradeQty * (isWhale ? 6 + nextRand(rng) * 8 : 0.25 + nextRand(rng) * 2.2),
        profile.qtyPrecision,
      );
      const offset = (side === 'BUY' ? 1 : -1) * Math.round(nextRand(rng) * 2) * profile.tickSize;
      const px = quantizeToTick(runtime.midPrice + offset, profile.tickSize, profile.pricePrecision);
      const tradeId = `sim-tr-${id}-${runtime.tradeSeq++}`;
      const rec: TimeSalesTradeRecord = {
        tradeId,
        hasExplicitTradeId: true,
        instrumentId: id,
        symbol: sym,
        provider: SIMULATION_MODE_PROVIDER,
        productType: profile.productType,
        price: px,
        quantity: Math.max(profile.qtyPrecision === 0 ? 1 : 0.001, qty),
        timestampMs: ts,
        receiveTimestampMs: ts,
        aggressorSide: side,
        isOutOfOrder: false,
        isDelayed: false,
        source: SIMULATION_MODE_SOURCE,
      };
      runtime.trades.push(rec);
      if (isWhale) {
        runtime.largeOrders.push({
          eventId: `sim-whale-${tradeId}`,
          instrumentId: id,
          symbol: sym,
          provider: SIMULATION_MODE_PROVIDER,
          timestampMs: ts,
          price: rec.price,
          qty: rec.quantity,
          notionalValue: roundToPrecision(rec.price * rec.quantity, 2),
          side: side === 'SELL' ? 'SELL' : 'BUY',
          eventType: 'SWEEP',
          thresholdUsed: roundToPrecision(profile.anchorPrice * profile.baseTradeQty * 5, 2),
        });
      }
    }
    runtime.rngState = rng.s;
    runtime.l2Hydrated = true;
  }

  /** Lightweight O(1) quote lookup for Watchlist rows — never generates 120-bar series or evicts active charts! */
  public getSyntheticQuote(instrumentId?: string | null, symbol?: string | null): InstrumentTickerSnapshot {
    const id = normalizeIdentity(instrumentId, symbol);
    const existing = this.runtimes.get(id);
    const sym = normalizeSymbolLabel(symbol, instrumentId);
    const profile = existing?.profile ?? resolveSimulationProfile(id, sym);
    const nowMs = Date.now();

    let midPrice: number;
    let sessionOpen: number;
    let volume: number;
    if (existing) {
      midPrice = existing.midPrice;
      sessionOpen = existing.sessionOpenPrice;
      volume = existing.cumulativeVolume;
    } else {
      // Pure stateless deterministic synthetic quote so scanning 100 watchlist symbols uses 0 heap!
      const rng = { s: hashSeed(`${id}::quote::${Math.floor(nowMs / 3_000)}`) };
      const drift = nextNormal(rng) * profile.anchorPrice * profile.baseBarVolatility * 2.2;
      midPrice = Math.max(
        profile.tickSize * 10,
        quantizeToTick(profile.anchorPrice + drift, profile.tickSize, profile.pricePrecision),
      );
      sessionOpen = profile.anchorPrice;
      volume = roundToPrecision(profile.baseBarVolume * (28 + nextRand(rng) * 32), profile.qtyPrecision);
    }

    const halfSpread = Math.max(1, Math.floor(profile.spreadTicks / 2)) * profile.tickSize;
    const bidPrice = quantizeToTick(Math.max(profile.tickSize, midPrice - halfSpread), profile.tickSize, profile.pricePrecision);
    const askPrice = quantizeToTick(bidPrice + Math.max(1, profile.spreadTicks) * profile.tickSize, profile.tickSize, profile.pricePrecision);
    const changeAbs = roundToPrecision(midPrice - sessionOpen, profile.pricePrecision);
    const changePercent = sessionOpen > 0 ? roundToPrecision((changeAbs / sessionOpen) * 100, 2) : 0;

    return {
      instrumentId: id,
      lastPrice: midPrice,
      bidPrice,
      askPrice,
      changeAbs,
      changePercent,
      volume,
      isPartial: false,
      updatedAtMs: nowMs,
    };
  }

  private buildOrderBookSnapshot(
    instrumentId: string,
    symbol: string,
    profile: SimulationSymbolProfile,
    midPrice: number,
    sequence: number,
    whaleWalls: SimWhaleWall[],
    rng: { s: number },
    nowMs: number,
    depth = STANDARD_BOOK_DEPTH,
  ): OrderBookSnapshotView {
    const safeDepth = Math.max(5, Math.min(STANDARD_BOOK_DEPTH, Math.floor(depth)));
    const halfSpread = Math.max(1, Math.floor(profile.spreadTicks / 2)) * profile.tickSize;
    const bestBid = quantizeToTick(
      Math.max(profile.tickSize, midPrice - halfSpread),
      profile.tickSize,
      profile.pricePrecision,
    );
    const bestAsk = quantizeToTick(
      bestBid + Math.max(1, profile.spreadTicks) * profile.tickSize,
      profile.tickSize,
      profile.pricePrecision,
    );

    const bids: OrderBookLevel[] = [];
    const asks: OrderBookLevel[] = [];
    let cumBid = 0;
    let cumAsk = 0;

    for (let i = 0; i < safeDepth; i += 1) {
      const bidPx = quantizeToTick(
        Math.max(profile.tickSize, bestBid - i * profile.tickSize),
        profile.tickSize,
        profile.pricePrecision,
      );
      const askPx = quantizeToTick(
        bestAsk + i * profile.tickSize,
        profile.tickSize,
        profile.pricePrecision,
      );

      const depthDecay = 0.65 + Math.sin(i * 0.45 + sequence * 0.12) * 0.25 + (i / safeDepth) * 1.1;
      let bidMult = 1;
      let askMult = 1;
      for (const wall of whaleWalls) {
        if (wall.side === 'BID' && wall.offsetTicks === i) bidMult = Math.max(bidMult, wall.sizeMultiplier);
        if (wall.side === 'ASK' && wall.offsetTicks === i) askMult = Math.max(askMult, wall.sizeMultiplier);
      }

      const bidQty = roundToPrecision(
        Math.max(
          profile.qtyPrecision === 0 ? 1 : 0.01,
          profile.baseTradeQty * 3.2 * depthDecay * bidMult * (0.7 + nextRand(rng) * 0.65),
        ),
        profile.qtyPrecision,
      );
      const askQty = roundToPrecision(
        Math.max(
          profile.qtyPrecision === 0 ? 1 : 0.01,
          profile.baseTradeQty * 3.2 * depthDecay * askMult * (0.7 + nextRand(rng) * 0.65),
        ),
        profile.qtyPrecision,
      );

      cumBid = roundToPrecision(cumBid + bidQty, profile.qtyPrecision);
      cumAsk = roundToPrecision(cumAsk + askQty, profile.qtyPrecision);

      bids.push({
        price: bidPx,
        quantity: bidQty,
        total: cumBid,
        orderCount: Math.max(1, Math.round(2 + bidMult * 3 + nextRand(rng) * 8)),
      });
      asks.push({
        price: askPx,
        quantity: askQty,
        total: cumAsk,
        orderCount: Math.max(1, Math.round(2 + askMult * 3 + nextRand(rng) * 8)),
      });
    }

    const spread = roundToPrecision(bestAsk - bestBid, profile.pricePrecision);
    const midpoint = roundToPrecision((bestBid + bestAsk) / 2, profile.pricePrecision);
    const spreadPct = midpoint > 0 ? roundToPrecision((spread / midpoint) * 100, 4) : 0;

    return {
      instrumentId,
      symbol,
      provider: SIMULATION_MODE_PROVIDER,
      productType: profile.productType,
      tickSize: profile.tickSize,
      status: 'SYNCHRONIZED',
      statusReason: 'Synthetic simulated order book (not real exchange prices).',
      sequence,
      exchangeTimestampMs: nowMs,
      updatedAtMs: nowMs,
      requestedDepth: safeDepth,
      supportedMaxDepth: STANDARD_BOOK_DEPTH,
      aggregationStep: 0,
      rawBidCount: bids.length,
      rawAskCount: asks.length,
      bestBid,
      bestAsk,
      spread,
      spreadPct,
      midpoint,
      totalBidQty: cumBid,
      totalAskQty: cumAsk,
      bids,
      asks,
      depthCapability: 'TBT_50',
      metrics: {
        snapshotCount: 1,
        updateCount: sequence,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    };
  }

  private generateSyntheticBarSegment(params: {
    instrumentId: string;
    symbol: string;
    timeframe: Timeframe;
    profile: SimulationSymbolProfile;
    durationMs: number;
    count: number;
    endOpenMs: number;
    endClosePrice: number;
    seedSuffix: string;
    lastBarIsLive: boolean;
  }): CanonicalCandle[] {
    const {
      instrumentId,
      symbol,
      timeframe,
      profile,
      durationMs,
      count,
      endOpenMs,
      endClosePrice,
      seedSuffix,
      lastBarIsLive,
    } = params;

    const rng = { s: hashSeed(`${instrumentId}::${timeframe}::${seedSuffix}`) };
    const tfScale = Math.sqrt(Math.max(1 / 60, durationMs / 60_000));
    const volSigma = Math.min(0.035, profile.baseBarVolatility * Math.min(8, Math.max(0.18, tfScale)));
    const safeCount = Math.max(1, Math.min(2000, count));

    const closes = new Array<number>(safeCount);
    closes[safeCount - 1] = endClosePrice;
    let regimeDrift = (nextRand(rng) - 0.5) * volSigma * 0.45;
    for (let i = safeCount - 2; i >= 0; i -= 1) {
      if (i % 24 === 0) {
        regimeDrift = (nextRand(rng) - 0.5) * volSigma * 0.65;
      }
      const shock = nextNormal(rng) * volSigma;
      const pullToAnchor = ((profile.anchorPrice - closes[i + 1]) / Math.max(profile.anchorPrice, 1e-6)) * 0.018;
      const pctStep = Math.max(-0.045, Math.min(0.045, regimeDrift + shock - pullToAnchor));
      const prevPx = closes[i + 1] / (1 + pctStep);
      closes[i] = Math.max(
        profile.tickSize * 10,
        quantizeToTick(prevPx, profile.tickSize, profile.pricePrecision),
      );
    }

    const nowIso = new Date().toISOString();
    const bars: CanonicalCandle[] = [];
    for (let i = 0; i < safeCount; i += 1) {
      const openTimeMs = endOpenMs - (safeCount - 1 - i) * durationMs;
      const open = i === 0 ? closes[0] : closes[i - 1];
      const close = closes[i];
      const bodyHigh = Math.max(open, close);
      const bodyLow = Math.min(open, close);
      const wickScale = Math.max(profile.tickSize * 2, Math.abs(close - open) * 0.75 + open * volSigma * 0.48);
      const upperWick = Math.abs(nextNormal(rng)) * wickScale * 0.55;
      const lowerWick = Math.abs(nextNormal(rng)) * wickScale * 0.55;
      const high = quantizeToTick(bodyHigh + upperWick, profile.tickSize, profile.pricePrecision);
      const low = quantizeToTick(
        Math.max(profile.tickSize, bodyLow - lowerWick),
        profile.tickSize,
        profile.pricePrecision,
      );

      const impulseBoost = 1 + Math.min(3.5, Math.abs(close - open) / Math.max(profile.tickSize, open * volSigma));
      const volume = roundToPrecision(
        Math.max(
          1,
          profile.baseBarVolume *
            Math.max(0.25, Math.min(12, Math.sqrt(durationMs / 60_000))) *
            impulseBoost *
            (0.55 + nextRand(rng) * 1.15),
        ),
        profile.qtyPrecision,
      );
      const buyShare = close >= open ? 0.54 + nextRand(rng) * 0.2 : 0.26 + nextRand(rng) * 0.2;
      const buyVolume = roundToPrecision(volume * buyShare, profile.qtyPrecision);
      const sellVolume = roundToPrecision(Math.max(0, volume - buyVolume), profile.qtyPrecision);
      const isComplete = !(lastBarIsLive && i === safeCount - 1);

      bars.push({
        instrumentId,
        symbol,
        provider: SIMULATION_MODE_PROVIDER,
        productType: profile.productType,
        timeframe,
        openTimeMs,
        open,
        high: Math.max(high, bodyHigh),
        low: Math.min(low, bodyLow),
        close,
        volume,
        buyVolume,
        sellVolume,
        tradeCount: Math.max(4, Math.round(volume / Math.max(0.01, profile.baseTradeQty))),
        volumeAvailable: true,
        isComplete,
        source: SIMULATION_MODE_SOURCE,
        ingestedAt: nowIso,
        integrityStatus: 'NO_KNOWN_LOCAL_LOSS',
      });
    }

    return bars;
  }

  private getOrCreateSeries(
    instrumentId?: string | null,
    symbol?: string | null,
    timeframe: Timeframe = '15m',
    minCount = 350,
  ): SimSeriesState {
    const runtime = this.getOrCreateRuntime(instrumentId, symbol);
    const normTf = normalizeTf(timeframe);
    const key = `${runtime.instrumentId}::${normTf}`;
    const existing = this.seriesMap.get(key);
    if (existing) {
      this.seriesMap.delete(key);
      this.seriesMap.set(key, existing);
      return existing;
    }

    this.evictInactiveSeriesIfNeeded(key);
    const durationMs = getEffectiveBarDurationMs(timeframe);
    const nowBucketMs = alignBucketMs(Date.now(), durationMs);
    const initialCount = Math.max(120, Math.min(1200, minCount));
    const candles = this.generateSyntheticBarSegment({
      instrumentId: runtime.instrumentId,
      symbol: runtime.symbol,
      timeframe: normTf as Timeframe,
      profile: runtime.profile,
      durationMs,
      count: initialCount,
      endOpenMs: nowBucketMs,
      endClosePrice: runtime.midPrice,
      seedSuffix: 'initial',
      lastBarIsLive: true,
    });

    if (candles.length > 0) {
      runtime.sessionOpenPrice = candles[Math.max(0, candles.length - 48)].open;
    }

    const series: SimSeriesState = {
      key,
      instrumentId: runtime.instrumentId,
      symbol: runtime.symbol,
      timeframe: normTf as Timeframe,
      durationMs,
      candles,
      footprintByOpenMs: new Map(),
      footprintTickSize: computeFootprintStep(runtime.profile, durationMs),
      earliestExtensionCount: 0,
    };

    this.seriesMap.set(key, series);
    return series;
  }

  private pruneSeriesFootprints(series: SimSeriesState): void {
    if (series.candles.length === 0) {
      series.footprintByOpenMs.clear();
      return;
    }
    const minKeepMs = series.candles[0].openTimeMs;
    if (series.footprintByOpenMs.size > series.candles.length + 32) {
      for (const openMs of series.footprintByOpenMs.keys()) {
        if (openMs < minKeepMs) {
          series.footprintByOpenMs.delete(openMs);
        }
      }
    }
  }

  private ensureBackfillBefore(series: SimSeriesState, targetEndMs: number, limit: number): void {
    const runtime = this.getOrCreateRuntime(series.instrumentId, series.symbol);
    // Align targetEndMs cleanly to bucket boundary to avoid off-by-1ms double chunking!
    const alignedEndMs = alignBucketMs(targetEndMs, series.durationMs);
    const neededEarliestMs = alignedEndMs - Math.max(1, limit - 1) * series.durationMs;

    while (
      series.candles.length > 0 &&
      series.candles[0].openTimeMs > neededEarliestMs &&
      series.earliestExtensionCount < MAX_HISTORY_EXTENSIONS
    ) {
      const earliest = series.candles[0];
      const chunkCount = Math.max(120, Math.min(400, limit));
      const older = this.generateSyntheticBarSegment({
        instrumentId: series.instrumentId,
        symbol: series.symbol,
        timeframe: series.timeframe,
        profile: runtime.profile,
        durationMs: series.durationMs,
        count: chunkCount,
        endOpenMs: earliest.openTimeMs - series.durationMs,
        endClosePrice: earliest.open,
        seedSuffix: `hist-${series.earliestExtensionCount + 1}`,
        lastBarIsLive: false,
      });
      series.candles = [...older, ...series.candles];
      series.earliestExtensionCount += 1;
    }
  }

  public getHistoricalCandles(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): {
    instrumentId: string;
    symbol: string;
    timeframe: Timeframe;
    count: number;
    candles: CanonicalCandle[];
    gaps: [];
    hasMoreBefore: boolean;
  } {
    const rawLimit = params.limit ?? 350;
    const normId = normalizeIdentity(params.instrumentId, params.symbol);
    const normSym = normalizeSymbolLabel(params.symbol, params.instrumentId);
    const normTf = normalizeTf(params.timeframe) as Timeframe;
    const existingSeries = this.seriesMap.get(`${normId}::${normTf}`);

    // Fast quote-only Watchlist path: limit <= 2 on an uncached symbol never allocates a 120-bar series
    // or evicts the active chart from `seriesMap`!
    if (
      !existingSeries &&
      rawLimit <= 2 &&
      params.startTimeMs === undefined &&
      params.endTimeMs === undefined
    ) {
      const q = this.getSyntheticQuote(normId, normSym);
      const profile = resolveSimulationProfile(normId, normSym);
      const dur = getEffectiveBarDurationMs(normTf);
      const nowBucket = alignBucketMs(Date.now(), dur);
      const openPx = quantizeToTick(q.lastPrice - (q.changeAbs ?? 0) * 0.15, profile.tickSize, profile.pricePrecision);
      const nowIso = new Date().toISOString();
      const prevBar: CanonicalCandle = {
        instrumentId: normId,
        symbol: normSym,
        provider: SIMULATION_MODE_PROVIDER,
        productType: profile.productType,
        timeframe: normTf,
        openTimeMs: nowBucket - dur,
        open: profile.anchorPrice,
        high: Math.max(profile.anchorPrice, openPx),
        low: Math.min(profile.anchorPrice, openPx),
        close: openPx,
        volume: profile.baseBarVolume,
        volumeAvailable: true,
        isComplete: true,
        source: SIMULATION_MODE_SOURCE,
        ingestedAt: nowIso,
      };
      const curBar: CanonicalCandle = {
        instrumentId: normId,
        symbol: normSym,
        provider: SIMULATION_MODE_PROVIDER,
        productType: profile.productType,
        timeframe: normTf,
        openTimeMs: nowBucket,
        open: openPx,
        high: Math.max(openPx, q.lastPrice),
        low: Math.min(openPx, q.lastPrice),
        close: q.lastPrice,
        volume: Math.max(1, q.volume * 0.05),
        volumeAvailable: true,
        isComplete: false,
        source: SIMULATION_MODE_SOURCE,
        ingestedAt: nowIso,
      };
      const bars = rawLimit <= 1 ? [curBar] : [prevBar, curBar];
      return {
        instrumentId: normId,
        symbol: normSym,
        timeframe: normTf,
        count: bars.length,
        candles: bars,
        gaps: [],
        hasMoreBefore: true,
      };
    }

    const requestedLimit = Math.max(2, Math.min(2000, rawLimit));
    const series = this.getOrCreateSeries(
      params.instrumentId,
      params.symbol,
      params.timeframe,
      requestedLimit,
    );

    if (typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs)) {
      this.ensureBackfillBefore(series, params.endTimeMs, requestedLimit);
      let filtered = series.candles.filter((c) => c.openTimeMs < params.endTimeMs!);
      if (typeof params.startTimeMs === 'number' && Number.isFinite(params.startTimeMs)) {
        filtered = filtered.filter((c) => c.openTimeMs >= params.startTimeMs!);
      }
      const sliced = filtered.length > requestedLimit ? filtered.slice(-requestedLimit) : filtered;
      const hasEarlierInMemory =
        sliced.length > 0 && series.candles.length > 0 && series.candles[0].openTimeMs < sliced[0].openTimeMs;
      return {
        instrumentId: series.instrumentId,
        symbol: series.symbol,
        timeframe: series.timeframe,
        count: sliced.length,
        candles: sliced.map((c) => ({ ...c })),
        gaps: [],
        hasMoreBefore: series.earliestExtensionCount < MAX_HISTORY_EXTENSIONS || hasEarlierInMemory,
      };
    }

    if (typeof params.startTimeMs === 'number' && Number.isFinite(params.startTimeMs)) {
      this.ensureBackfillBefore(series, params.startTimeMs + requestedLimit * series.durationMs, requestedLimit);
      const filtered = series.candles.filter((c) => c.openTimeMs >= params.startTimeMs!);
      const sliced = filtered.length > requestedLimit ? filtered.slice(-requestedLimit) : filtered;
      const hasEarlierInMemory =
        sliced.length > 0 && series.candles.length > 0 && series.candles[0].openTimeMs < sliced[0].openTimeMs;
      return {
        instrumentId: series.instrumentId,
        symbol: series.symbol,
        timeframe: series.timeframe,
        count: sliced.length,
        candles: sliced.map((c) => ({ ...c })),
        gaps: [],
        hasMoreBefore: series.earliestExtensionCount < MAX_HISTORY_EXTENSIONS || hasEarlierInMemory,
      };
    }

    if (series.candles.length < requestedLimit) {
      this.ensureBackfillBefore(
        series,
        series.candles[0]?.openTimeMs ?? Date.now(),
        requestedLimit - series.candles.length,
      );
    }

    const sliced =
      series.candles.length > requestedLimit
        ? series.candles.slice(-requestedLimit)
        : series.candles;
    const hasEarlierInMemory =
      sliced.length > 0 && series.candles.length > 0 && series.candles[0].openTimeMs < sliced[0].openTimeMs;

    return {
      instrumentId: series.instrumentId,
      symbol: series.symbol,
      timeframe: series.timeframe,
      count: sliced.length,
      candles: sliced.map((c) => ({ ...c })),
      gaps: [],
      hasMoreBefore: series.earliestExtensionCount < MAX_HISTORY_EXTENSIONS || hasEarlierInMemory,
    };
  }

  public getOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
  }): OrderBookSnapshotView {
    const runtime = this.getOrCreateRuntime(params.instrumentId, params.symbol);
    this.ensureL2Hydrated(runtime);
    const snap = runtime.orderBook!;
    const requestedDepth = Math.max(5, Math.min(STANDARD_BOOK_DEPTH, params.depth ?? STANDARD_BOOK_DEPTH));
    // Pure read-only slice — never mutates or regenerates runtime.orderBook (eliminates 40<->50 spoof thrash!)
    return {
      ...snap,
      requestedDepth,
      bids: snap.bids.slice(0, requestedDepth),
      asks: snap.asks.slice(0, requestedDepth),
    };
  }

  public getOrderBookHistory(params: {
    instrumentId: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): OrderBookHistorySnapshot[] {
    const runtime = this.getOrCreateRuntime(params.instrumentId, params.instrumentId);
    this.ensureL2Hydrated(runtime);
    let list = runtime.orderBookHistory;
    if (typeof params.startTimeMs === 'number') {
      list = list.filter((s) => s.timestampMs >= params.startTimeMs!);
    }
    if (typeof params.endTimeMs === 'number') {
      list = list.filter((s) => s.timestampMs <= params.endTimeMs!);
    }
    const lim = Math.max(1, Math.min(MAX_BOOK_HISTORY, params.limit ?? 100));
    return list.length > lim ? list.slice(-lim) : [...list];
  }

  public getTimeSales(params: {
    instrumentId?: string;
    symbol: string;
    limit?: number;
  }): TimeSalesResponse {
    const runtime = this.getOrCreateRuntime(params.instrumentId, params.symbol);
    this.ensureL2Hydrated(runtime);
    const lim = Math.max(1, Math.min(MAX_TRADES_BUFFER, params.limit ?? 100));
    const trades = runtime.trades.length > lim ? runtime.trades.slice(-lim) : [...runtime.trades];
    return {
      instrumentId: runtime.instrumentId,
      symbol: runtime.symbol,
      provider: SIMULATION_MODE_PROVIDER,
      productType: runtime.profile.productType,
      available: true,
      reason: null,
      count: trades.length,
      trades,
    };
  }

  public getLargeOrders(filter?: {
    instrumentId?: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    side?: 'BUY' | 'SELL';
    minNotionalValue?: number;
  }): {
    count: number;
    source: string;
    events: SimInstrumentRuntime['largeOrders'];
  } {
    const targetId = filter?.instrumentId
      ? normalizeIdentity(filter.instrumentId, filter.instrumentId)
      : null;
    const sources: SimInstrumentRuntime[] = targetId
      ? [this.getOrCreateRuntime(targetId, targetId)]
      : Array.from(this.runtimes.values());

    let events: SimInstrumentRuntime['largeOrders'] = [];
    for (const rt of sources) {
      this.ensureL2Hydrated(rt);
      events.push(...rt.largeOrders);
    }
    if (typeof filter?.startTimeMs === 'number') {
      events = events.filter((e) => e.timestampMs >= filter.startTimeMs!);
    }
    if (typeof filter?.endTimeMs === 'number') {
      events = events.filter((e) => e.timestampMs <= filter.endTimeMs!);
    }
    if (filter?.side) {
      events = events.filter((e) => e.side === filter.side);
    }
    if (typeof filter?.minNotionalValue === 'number' && filter.minNotionalValue > 0) {
      events = events.filter((e) => e.notionalValue >= filter.minNotionalValue!);
    }
    events.sort((a, b) => b.timestampMs - a.timestampMs);
    const lim = Math.max(1, Math.min(MAX_LARGE_ORDERS, filter?.limit ?? 100));
    const sliced = events.slice(0, lim);
    return {
      count: sliced.length,
      source: SIMULATION_MODE_SOURCE,
      events: sliced,
    };
  }

  private ensureFootprintForBar(series: SimSeriesState, bar: CanonicalCandle): FootprintCandle {
    const existing = series.footprintByOpenMs.get(bar.openTimeMs);
    if (existing) return existing;
    const runtime = this.getOrCreateRuntime(series.instrumentId, series.symbol);
    const rng = { s: hashSeed(`${series.key}::fp::${bar.openTimeMs}`) };
    const fp = buildFootprintCandleForBar(
      bar,
      series.instrumentId,
      runtime.profile,
      series.footprintTickSize,
      rng,
    );
    series.footprintByOpenMs.set(bar.openTimeMs, fp);
    return fp;
  }

  public getFootprintClusters(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): FootprintQueryResponse {
    const lim = Math.max(10, Math.min(2000, params.limit ?? 150));
    const series = this.getOrCreateSeries(params.instrumentId, params.symbol, params.timeframe, Math.min(lim, 600));
    const runtime = this.getOrCreateRuntime(series.instrumentId, series.symbol);

    if (typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs)) {
      this.ensureBackfillBefore(series, params.endTimeMs, lim);
    }

    let targetBars = series.candles;
    if (typeof params.startTimeMs === 'number') {
      targetBars = targetBars.filter((c) => c.openTimeMs >= params.startTimeMs!);
    }
    if (typeof params.endTimeMs === 'number') {
      targetBars = targetBars.filter((c) => c.openTimeMs <= params.endTimeMs!);
    }
    if (targetBars.length > lim) {
      targetBars = targetBars.slice(-lim);
    }

    // Clone on return so callers (like Bar Replay snapshots) can never be mutated by future ticks!
    const fpCandles = targetBars.map((bar) => cloneFootprintCandle(this.ensureFootprintForBar(series, bar)));
    const totalClusters = fpCandles.reduce((acc, c) => acc + c.levels.length, 0);
    const earliest = fpCandles.length > 0 ? fpCandles[0].candleOpenMs : null;
    const latest = fpCandles.length > 0 ? fpCandles[fpCandles.length - 1].candleOpenMs : null;

    const availability: FootprintAvailability = {
      instrumentId: series.instrumentId,
      symbol: series.symbol,
      provider: SIMULATION_MODE_PROVIDER,
      productType: runtime.profile.productType,
      timeframe: series.timeframe,
      tickSize: series.footprintTickSize,
      hasCapturedFootprint: fpCandles.length > 0,
      capturedCandleCount: fpCandles.length,
      capturedClusterCount: totalClusters,
      inMemoryCandleCount: fpCandles.length,
      earliestCandleMs: earliest,
      latestCandleMs: latest,
      retentionDays: 30,
      retentionCutoffMs: Date.now() - 30 * 86_400_000,
      historicalFootprintAvailable: true,
      historicalLimitation: '',
      requestedStartMs: params.startTimeMs ?? null,
      requestedEndMs: params.endTimeMs ?? null,
      requestedRangeHasMissingHistory: false,
      aggressorMethod: 'EXCHANGE_MAKER_FLAG',
      recordedGaps: [],
    };

    return {
      instrumentId: series.instrumentId,
      symbol: series.symbol,
      provider: SIMULATION_MODE_PROVIDER,
      productType: runtime.profile.productType,
      timeframe: series.timeframe,
      tickSize: series.footprintTickSize,
      count: fpCandles.length,
      candles: fpCandles,
      hasData: fpCandles.length > 0,
      historicalFootprintAvailable: true,
      aggressorMethod: 'EXCHANGE_MAKER_FLAG',
      provenance: SIMULATION_MODE_SOURCE,
      limitation: '',
      availability,
    };
  }

  public getLatestFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
  }): FootprintLatestResponse {
    const res = this.getFootprintClusters({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: 2,
    });
    const latest = res.candles.length > 0 ? res.candles[res.candles.length - 1] : null;
    return {
      instrumentId: res.instrumentId,
      symbol: res.symbol,
      provider: SIMULATION_MODE_PROVIDER,
      productType: res.productType,
      timeframe: res.timeframe,
      available: latest !== null,
      candle: latest,
      provenance: SIMULATION_MODE_SOURCE,
      historicalFootprintAvailable: true,
      limitation: '',
    };
  }

  public getFootprintAvailability(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs?: number;
  }): FootprintAvailability {
    return this.getFootprintClusters({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      startTimeMs: params.startTimeMs,
      endTimeMs: params.endTimeMs,
      limit: 60,
    }).availability;
  }

  public acquireStream(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    ownerId?: string;
  }): { status: 'SUBSCRIBED'; streamState: 'CONNECTED'; source: string } {
    const id = normalizeIdentity(params.instrumentId, params.symbol);
    const sym = normalizeSymbolLabel(params.symbol, params.instrumentId);
    const tf = normalizeTf(params.timeframe) as Timeframe;
    const leaseKey = `${id}::${tf}`;
    const owner = params.ownerId || 'default-sim-owner';

    let lease = this.activeLeases.get(leaseKey);
    if (!lease) {
      lease = {
        key: leaseKey,
        instrumentId: id,
        symbol: sym,
        timeframe: tf,
        owners: new Set<string>(),
      };
      this.activeLeases.set(leaseKey, lease);
    }
    lease.owners.add(owner);

    this.getOrCreateSeries(id, sym, tf, 350);
    this.emitEnvelope('stream_status_changed', {
      instrumentId: id,
      symbol: sym,
      timeframe: tf,
      state: 'CONNECTED',
      source: SIMULATION_MODE_SOURCE,
    });

    this.ensureTickTimerRunning();
    return {
      status: 'SUBSCRIBED',
      streamState: 'CONNECTED',
      source: SIMULATION_MODE_SOURCE,
    };
  }

  public releaseStream(instrumentId?: string, timeframe?: Timeframe, ownerId?: string): void {
    const normInst = instrumentId ? normalizeIdentity(instrumentId, instrumentId) : null;
    const normTf = timeframe ? normalizeTf(timeframe) : null;
    for (const [key, lease] of this.activeLeases.entries()) {
      if (normInst && lease.instrumentId !== normInst) continue;
      if (normTf && lease.timeframe !== normTf) continue;
      if (ownerId) {
        lease.owners.delete(ownerId);
        if (lease.owners.size === 0) {
          this.activeLeases.delete(key);
        }
      } else {
        this.activeLeases.delete(key);
      }
    }
    if (this.activeLeases.size === 0) {
      this.stopTickTimer();
    }
  }

  public releaseOwner(ownerId: string, instrumentId?: string, timeframe?: Timeframe): string[] {
    const released: string[] = [];
    const normInst = instrumentId ? normalizeIdentity(instrumentId, instrumentId) : null;
    const normTf = timeframe ? normalizeTf(timeframe) : null;
    for (const [key, lease] of this.activeLeases.entries()) {
      if (normInst && lease.instrumentId !== normInst) continue;
      if (normTf && lease.timeframe !== normTf) continue;
      if (lease.owners.delete(ownerId) && lease.owners.size === 0) {
        this.activeLeases.delete(key);
        released.push(key);
      }
    }
    if (this.activeLeases.size === 0) {
      this.stopTickTimer();
    }
    return released;
  }

  public stopAllStreams(): void {
    this.activeLeases.clear();
    this.stopTickTimer();
  }

  public clearAllData(): void {
    this.stopAllStreams();
    this.runtimes.clear();
    this.seriesMap.clear();
  }

  private ensureTickTimerRunning(): void {
    if (!simulationModeEnabled || this.activeLeases.size === 0) return;
    if (this.tickTimer !== null) return;
    this.tickTimer = setInterval(() => {
      if (!simulationModeEnabled || this.activeLeases.size === 0) {
        this.stopTickTimer();
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      if (pausePredicate?.()) {
        return;
      }
      this.stepAllActiveLeases();
    }, SIM_TICK_INTERVAL_MS);
  }

  private stopTickTimer(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  /** Executes one synthetic microstructure tick across all active streams (also callable directly in tests). */
  public stepAllActiveLeases(nowMs = Date.now()): void {
    if (!simulationModeEnabled || this.activeLeases.size === 0) return;
    if (pausePredicate?.()) return;

    const byInstrument = new Map<string, ActiveSimLease[]>();
    for (const lease of this.activeLeases.values()) {
      const list = byInstrument.get(lease.instrumentId);
      if (list) list.push(lease);
      else byInstrument.set(lease.instrumentId, [lease]);
    }

    for (const [instrumentId, leases] of byInstrument.entries()) {
      const primary = leases[0];
      const runtime = this.getOrCreateRuntime(instrumentId, primary.symbol);
      this.ensureL2Hydrated(runtime);
      const profile = runtime.profile;
      const rng = { s: runtime.rngState };

      // 1. Advance synthetic price with micro-momentum + mean reversion around anchor
      const noise = nextNormal(rng) * profile.tickSize * 1.65;
      const revert = (profile.anchorPrice - runtime.midPrice) * 0.0025;
      runtime.momentum = runtime.momentum * 0.72 + noise * 0.28;
      const nextMidRaw = runtime.midPrice + runtime.momentum + noise * 0.6 + revert;
      const prevMid = runtime.midPrice;
      const nextMid = Math.max(
        profile.tickSize * 10,
        quantizeToTick(nextMidRaw, profile.tickSize, profile.pricePrecision),
      );
      runtime.midPrice = nextMid;
      runtime.sequence += 1;

      // 2. Evolve dynamic whale walls in L2 Order Book
      for (const wall of runtime.whaleWalls) {
        wall.ttlTicks -= 1;
        if (wall.ttlTicks <= 0) {
          wall.offsetTicks = 3 + Math.floor(nextRand(rng) * 18);
          wall.sizeMultiplier = 5.5 + nextRand(rng) * 7.5;
          wall.ttlTicks = 25 + Math.floor(nextRand(rng) * 55);
        }
      }

      // 3. Generate realistic aggressive trade
      const aggressorSide: TimeSalesAggressorSide =
        nextMid > prevMid ? 'BUY' : nextMid < prevMid ? 'SELL' : nextRand(rng) >= 0.5 ? 'BUY' : 'SELL';
      const isWhale = nextRand(rng) < 0.07;
      const tradeQty = roundToPrecision(
        Math.max(
          profile.qtyPrecision === 0 ? 1 : 0.001,
          profile.baseTradeQty * (isWhale ? 5.5 + nextRand(rng) * 6.5 : 0.25 + nextRand(rng) * 1.8),
        ),
        profile.qtyPrecision,
      );
      const tradeId = `sim-tr-${runtime.instrumentId}-${runtime.tradeSeq++}`;
      const tradeRecord: TimeSalesTradeRecord = {
        tradeId,
        hasExplicitTradeId: true,
        instrumentId: runtime.instrumentId,
        symbol: runtime.symbol,
        provider: SIMULATION_MODE_PROVIDER,
        productType: profile.productType,
        price: nextMid,
        quantity: tradeQty,
        timestampMs: nowMs,
        receiveTimestampMs: nowMs,
        aggressorSide,
        isOutOfOrder: false,
        isDelayed: false,
        source: SIMULATION_MODE_SOURCE,
      };
      runtime.trades.push(tradeRecord);
      if (runtime.trades.length > MAX_TRADES_BUFFER) {
        runtime.trades.splice(0, runtime.trades.length - MAX_TRADES_BUFFER);
      }
      runtime.cumulativeVolume = roundToPrecision(runtime.cumulativeVolume + tradeQty, profile.qtyPrecision);

      if (isWhale) {
        runtime.largeOrders.push({
          eventId: `sim-whale-${tradeId}`,
          instrumentId: runtime.instrumentId,
          symbol: runtime.symbol,
          provider: SIMULATION_MODE_PROVIDER,
          timestampMs: nowMs,
          price: nextMid,
          qty: tradeQty,
          notionalValue: roundToPrecision(nextMid * tradeQty, 2),
          side: aggressorSide === 'SELL' ? 'SELL' : 'BUY',
          eventType: 'SWEEP',
          thresholdUsed: roundToPrecision(profile.anchorPrice * profile.baseTradeQty * 5, 2),
        });
        if (runtime.largeOrders.length > MAX_LARGE_ORDERS) {
          runtime.largeOrders.splice(0, runtime.largeOrders.length - MAX_LARGE_ORDERS);
        }
      }

      // 4. Rebuild standardized 50-level L2 Order Book snapshot & record Order Book History
      const bookSnap = this.buildOrderBookSnapshot(
        runtime.instrumentId,
        runtime.symbol,
        profile,
        nextMid,
        runtime.sequence,
        runtime.whaleWalls,
        rng,
        nowMs,
        STANDARD_BOOK_DEPTH,
      );
      runtime.orderBook = bookSnap;
      if (runtime.sequence % 2 === 0) {
        runtime.orderBookHistory.push({
          instrumentId: runtime.instrumentId,
          symbol: runtime.symbol,
          provider: SIMULATION_MODE_PROVIDER,
          productType: profile.productType,
          timestampMs: nowMs,
          sequence: runtime.sequence,
          tickSize: profile.tickSize,
          bestBid: bookSnap.bestBid,
          bestAsk: bookSnap.bestAsk,
          bids: bookSnap.bids.slice(0, 24).map((b) => ({ price: b.price, quantity: b.quantity, orderCount: b.orderCount })),
          asks: bookSnap.asks.slice(0, 24).map((a) => ({ price: a.price, quantity: a.quantity, orderCount: a.orderCount })),
          depthCapability: 'TBT_50',
        });
        if (runtime.orderBookHistory.length > MAX_BOOK_HISTORY) {
          runtime.orderBookHistory.splice(0, runtime.orderBookHistory.length - MAX_BOOK_HISTORY);
        }
      }

      runtime.rngState = rng.s;

      // 5. Publish Quote, OrderBook & Trade once into LiveMarketBus and emit stream envelopes
      const changeAbs = roundToPrecision(nextMid - runtime.sessionOpenPrice, profile.pricePrecision);
      const changePct =
        runtime.sessionOpenPrice > 0
          ? roundToPrecision((changeAbs / runtime.sessionOpenPrice) * 100, 2)
          : 0;
      const quoteSnapshot: InstrumentTickerSnapshot = {
        instrumentId: runtime.instrumentId,
        lastPrice: nextMid,
        bidPrice: bookSnap.bestBid ?? nextMid,
        askPrice: bookSnap.bestAsk ?? nextMid,
        changeAbs,
        changePercent: changePct,
        volume: runtime.cumulativeVolume,
        isPartial: false,
        updatedAtMs: nowMs,
      };
      liveMarketBus.publishQuote(quoteSnapshot);
      liveMarketBus.publishOrderBook(bookSnap);
      liveMarketBus.publishTrade(tradeRecord);

      this.emitEnvelope('live_quote_update', {
        instrumentId: runtime.instrumentId,
        symbol: runtime.symbol,
        price: nextMid,
        lastPrice: nextMid,
        bidPrice: bookSnap.bestBid ?? nextMid,
        askPrice: bookSnap.bestAsk ?? nextMid,
        changeAbs,
        changePercent: changePct,
        volume: runtime.cumulativeVolume,
        timestampMs: nowMs,
        source: SIMULATION_MODE_SOURCE,
        busPublished: true,
      });

      this.emitEnvelope('live_trade_update', {
        ...tradeRecord,
        side: aggressorSide,
      });

      this.emitEnvelope('live_orderbook_update', {
        ...bookSnap,
      });

      // 6. Update forming OHLCV Candle (with tab-resume gap bridging) + Live Footprint
      const nowIso = new Date(nowMs).toISOString();
      for (const lease of leases) {
        const series = this.getOrCreateSeries(runtime.instrumentId, runtime.symbol, lease.timeframe, 350);
        const bucketOpenMs = alignBucketMs(nowMs, series.durationMs);
        let tail = series.candles[series.candles.length - 1];
        let finalizedPrev: CanonicalCandle | undefined;
        let wasRollover = false;

        if (!tail || bucketOpenMs > tail.openTimeMs) {
          if (tail && !tail.isComplete) {
            finalizedPrev = { ...tail, isComplete: true, ingestedAt: nowIso };
            series.candles[series.candles.length - 1] = finalizedPrev;
            const prevFp = series.footprintByOpenMs.get(finalizedPrev.openTimeMs);
            if (prevFp) {
              prevFp.isComplete = true;
              prevFp.updatedAtMs = nowMs;
            }
          }

          // Heal multi-bar gap if browser tab was hidden across >1 timeframe bucket
          if (tail && bucketOpenMs - tail.openTimeMs > series.durationMs) {
            const missingCount = Math.min(
              240,
              Math.floor((bucketOpenMs - tail.openTimeMs) / series.durationMs) - 1,
            );
            if (missingCount > 0) {
              const bridgeBars = this.generateSyntheticBarSegment({
                instrumentId: runtime.instrumentId,
                symbol: runtime.symbol,
                timeframe: lease.timeframe,
                profile,
                durationMs: series.durationMs,
                count: missingCount,
                endOpenMs: bucketOpenMs - series.durationMs,
                endClosePrice: nextMid,
                seedSuffix: `gap-${bucketOpenMs}`,
                lastBarIsLive: false,
              });
              if (bridgeBars.length > 0) {
                // Anchor first bridged open to prior close for zero price jump
                bridgeBars[0] = {
                  ...bridgeBars[0],
                  open: tail.close,
                  high: Math.max(bridgeBars[0].high, tail.close),
                  low: Math.min(bridgeBars[0].low, tail.close),
                };
                series.candles.push(...bridgeBars);
                finalizedPrev = bridgeBars[bridgeBars.length - 1];
              }
            }
          }

          const latestPrior = series.candles[series.candles.length - 1];
          const openPx = latestPrior ? latestPrior.close : nextMid;
          const newBar: CanonicalCandle = {
            instrumentId: runtime.instrumentId,
            symbol: runtime.symbol,
            provider: SIMULATION_MODE_PROVIDER,
            productType: profile.productType,
            timeframe: lease.timeframe,
            openTimeMs: bucketOpenMs,
            open: openPx,
            high: Math.max(openPx, nextMid),
            low: Math.min(openPx, nextMid),
            close: nextMid,
            volume: tradeQty,
            buyVolume: aggressorSide === 'BUY' ? tradeQty : 0,
            sellVolume: aggressorSide === 'SELL' ? tradeQty : 0,
            tradeCount: 1,
            volumeAvailable: true,
            isComplete: false,
            source: SIMULATION_MODE_SOURCE,
            ingestedAt: nowIso,
            integrityStatus: 'NO_KNOWN_LOCAL_LOSS',
          };
          series.candles.push(newBar);
          if (series.candles.length > MAX_LIVE_SERIES_BARS) {
            series.candles.splice(0, series.candles.length - MAX_LIVE_SERIES_BARS);
            this.pruneSeriesFootprints(series);
          }
          tail = newBar;
          wasRollover = true;
        } else {
          const updated: CanonicalCandle = {
            ...tail,
            high: Math.max(tail.high, nextMid),
            low: Math.min(tail.low, nextMid),
            close: nextMid,
            volume: roundToPrecision(tail.volume + tradeQty, profile.qtyPrecision),
            buyVolume: roundToPrecision(
              (tail.buyVolume ?? 0) + (aggressorSide === 'BUY' ? tradeQty : 0),
              profile.qtyPrecision,
            ),
            sellVolume: roundToPrecision(
              (tail.sellVolume ?? 0) + (aggressorSide === 'SELL' ? tradeQty : 0),
              profile.qtyPrecision,
            ),
            tradeCount: (tail.tradeCount ?? 0) + 1,
            isComplete: false,
            ingestedAt: nowIso,
          };
          series.candles[series.candles.length - 1] = updated;
          tail = updated;
        }

        if (finalizedPrev) {
          liveMarketBus.publishCandle(runtime.instrumentId, lease.timeframe, finalizedPrev);
        }
        liveMarketBus.publishCandle(runtime.instrumentId, lease.timeframe, tail);
        // Single coalesced rollover envelope (avoids 2x O(N log N) historicalDataManager merges)
        this.emitEnvelope('live_candle_update', {
          instrumentId: runtime.instrumentId,
          symbol: runtime.symbol,
          timeframe: lease.timeframe,
          candle: { ...tail },
          ...(finalizedPrev ? { completedCandle: { ...finalizedPrev } } : {}),
          source: SIMULATION_MODE_SOURCE,
          busPublished: true,
        });

        // Update or initialize live Footprint cluster cleanly (zero rollover double-count!)
        const fpTick = series.footprintTickSize;
        const levelPrice = quantizeToTick(nextMid, fpTick, profile.pricePrecision);
        let fp = series.footprintByOpenMs.get(tail.openTimeMs);
        let cluster: FootprintClusterLevel;

        if (!fp && wasRollover) {
          const askVol = aggressorSide === 'BUY' ? tradeQty : 0;
          const bidVol = aggressorSide === 'SELL' ? tradeQty : 0;
          cluster = {
            priceLevel: levelPrice,
            bidVolume: bidVol,
            askVolume: askVol,
            unclassifiedVolume: 0,
            delta: roundToPrecision(askVol - bidVol, profile.qtyPrecision),
            totalVolume: tradeQty,
            tradeCount: 1,
            unclassifiedTradeCount: 0,
          };
          fp = {
            instrumentId: runtime.instrumentId,
            symbol: runtime.symbol,
            provider: SIMULATION_MODE_PROVIDER,
            productType: profile.productType,
            timeframe: lease.timeframe,
            candleOpenMs: tail.openTimeMs,
            tickSize: fpTick,
            captureStartMs: nowMs,
            lastTradeMs: nowMs,
            totalBidVolume: bidVol,
            totalAskVolume: askVol,
            totalUnclassifiedVolume: 0,
            candleDelta: roundToPrecision(askVol - bidVol, profile.qtyPrecision),
            totalVolume: tradeQty,
            tradeCount: 1,
            unclassifiedTradeCount: 0,
            provenance: SIMULATION_MODE_SOURCE,
            aggressorClassification: 'EXCHANGE_MAKER_FLAG',
            completenessStatus: 'COMPLETE',
            integrityStatus: 'NO_KNOWN_LOCAL_LOSS',
            isComplete: false,
            hasMissingData: false,
            isEstimated: false,
            updatedAtMs: nowMs,
            levels: [cluster],
          };
          series.footprintByOpenMs.set(tail.openTimeMs, fp);
        } else {
          if (!fp) {
            fp = this.ensureFootprintForBar(series, tail);
          }
          const activeTick = fp.tickSize || fpTick;
          const activePrice = quantizeToTick(nextMid, activeTick, profile.pricePrecision);
          let found = fp.levels.find((l) => Math.abs(l.priceLevel - activePrice) < activeTick * 0.25);
          if (!found) {
            found = {
              priceLevel: activePrice,
              bidVolume: 0,
              askVolume: 0,
              unclassifiedVolume: 0,
              delta: 0,
              totalVolume: 0,
              tradeCount: 0,
              unclassifiedTradeCount: 0,
            };
            fp.levels.push(found);
            fp.levels.sort((a, b) => a.priceLevel - b.priceLevel);
          }
          if (aggressorSide === 'BUY') {
            found.askVolume = roundToPrecision(found.askVolume + tradeQty, profile.qtyPrecision);
            fp.totalAskVolume = roundToPrecision(fp.totalAskVolume + tradeQty, profile.qtyPrecision);
          } else {
            found.bidVolume = roundToPrecision(found.bidVolume + tradeQty, profile.qtyPrecision);
            fp.totalBidVolume = roundToPrecision(fp.totalBidVolume + tradeQty, profile.qtyPrecision);
          }
          found.delta = roundToPrecision(found.askVolume - found.bidVolume, profile.qtyPrecision);
          found.totalVolume = roundToPrecision(found.bidVolume + found.askVolume, profile.qtyPrecision);
          found.tradeCount += 1;
          fp.candleDelta = roundToPrecision(fp.totalAskVolume - fp.totalBidVolume, profile.qtyPrecision);
          fp.totalVolume = roundToPrecision(fp.totalBidVolume + fp.totalAskVolume, profile.qtyPrecision);
          fp.tradeCount += 1;
          fp.lastTradeMs = nowMs;
          fp.updatedAtMs = nowMs;
          fp.isComplete = false;
          cluster = found;
        }

        const fpEvent: FootprintLiveUpdateEvent = {
          instrumentId: runtime.instrumentId,
          symbol: runtime.symbol,
          productType: profile.productType,
          timeframe: lease.timeframe,
          candleOpenMs: tail.openTimeMs,
          priceLevel: cluster.priceLevel,
          tickSize: fp.tickSize,
          cluster: { ...cluster },
          candle: cloneFootprintCandle(fp),
          wasRollover,
          wasOutOfOrder: false,
        };
        liveMarketBus.publishFootprint(fpEvent);
        this.emitEnvelope('live_footprint_update', {
          ...(fpEvent as unknown as Record<string, unknown>),
          busPublished: true,
        });
      }
    }
  }

  public resetForTests(): void {
    this.clearAllData();
    this.eventSeq = 1;
  }
}

export const sharedSimulationFeedEngine = new SimulationFeedEngine();

export function resetSimulationFeedEngineForTests(): void {
  simulationModeEnabled = false;
  sharedSimulationFeedEngine.resetForTests();
  for (const listener of modeListeners) {
    try {
      listener(false);
    } catch {
      // isolate
    }
  }
}
