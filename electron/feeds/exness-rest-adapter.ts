/**
 * Pure TypeScript Exness Custom REST Gateway Market Data Adapter (Strict BYO-Broker Mode).
 *
 * Strictly exposes ONLY the user-approved 33 Forex, Metals, Energy & Crypto-CFD scripts
 * when the user configures their own authenticated Custom REST Gateway (URL + API Key + Secret).
 * All unauthenticated Dukascopy, Swissquote, and Binance Vision public scrapers are permanently retired.
 * For zero-config live Forex/CFD streaming, users connect MT5 EA or cTrader Open API in Broker Hub.
 */

import type { StoredCandle, TimeSalesTick } from '../storage/types';
import { parseCanonicalTimeframe } from './timeframe-utils';
import type {
  CatalogInstrument,
  FeedCandleRequest,
  FeedFetchFn,
  FeedOrderBookRequest,
  FeedProviderStatus,
  FeedTradesRequest,
  MarketFeedAdapter,
  OrderBookSnapshotDTO,
} from './types';

export interface ExnessScriptDefinition {
  symbol: string;
  displayName: string;
  baseCurrency: string;
  quoteCurrency: string;
  /** Dukascopy Swiss ECN institutional instrument symbol (e.g. 'EUR/USD', 'XAU/USD', 'LIGHT.CMD/USD'). */
  dukascopySymbol: string;
  binanceSpotSymbol?: string;
  /** Live zero-delay Swissquote Spot FX BBO pair (e.g. 'EUR/USD'). */
  swissquotePair?: string;
  /** Standard 1-pip movement unit (e.g. 0.0001 for 5-decimal FX, 0.01 for 3-decimal JPY & Gold/Oil/Crypto). */
  pipSize: number;
  pricePrecision: number;
  quantityPrecision: number;
}

/**
 * Exact 33 user-approved Exness scripts (strict allowlist — no extra symbols).
 * Order matches the user's watchlist specification.
 */
export const EXNESS_ALLOWED_SCRIPTS: ReadonlyArray<ExnessScriptDefinition> = [
  { symbol: 'BTCUSD', displayName: 'Bitcoin / US Dollar', baseCurrency: 'BTC', quoteCurrency: 'USD', dukascopySymbol: 'BTC/USD', binanceSpotSymbol: 'BTCUSDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'ETHUSD', displayName: 'Ethereum / US Dollar', baseCurrency: 'ETH', quoteCurrency: 'USD', dukascopySymbol: 'ETH/USD', binanceSpotSymbol: 'ETHUSDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'XAUUSD', displayName: 'Gold / US Dollar', baseCurrency: 'XAU', quoteCurrency: 'USD', dukascopySymbol: 'XAU/USD', swissquotePair: 'XAU/USD', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'XAGUSD', displayName: 'Silver / US Dollar', baseCurrency: 'XAG', quoteCurrency: 'USD', dukascopySymbol: 'XAG/USD', swissquotePair: 'XAG/USD', pipSize: 0.001, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'USOIL', displayName: 'US Crude Oil (WTI)', baseCurrency: 'USOIL', quoteCurrency: 'USD', dukascopySymbol: 'LIGHT.CMD/USD', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'EURUSD', displayName: 'Euro / US Dollar', baseCurrency: 'EUR', quoteCurrency: 'USD', dukascopySymbol: 'EUR/USD', swissquotePair: 'EUR/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPUSD', displayName: 'British Pound / US Dollar', baseCurrency: 'GBP', quoteCurrency: 'USD', dukascopySymbol: 'GBP/USD', swissquotePair: 'GBP/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDUSD', displayName: 'New Zealand Dollar / US Dollar', baseCurrency: 'NZD', quoteCurrency: 'USD', dukascopySymbol: 'NZD/USD', swissquotePair: 'NZD/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDUSD', displayName: 'Australian Dollar / US Dollar', baseCurrency: 'AUD', quoteCurrency: 'USD', dukascopySymbol: 'AUD/USD', swissquotePair: 'AUD/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURGBP', displayName: 'Euro / British Pound', baseCurrency: 'EUR', quoteCurrency: 'GBP', dukascopySymbol: 'EUR/GBP', swissquotePair: 'EUR/GBP', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURAUD', displayName: 'Euro / Australian Dollar', baseCurrency: 'EUR', quoteCurrency: 'AUD', dukascopySymbol: 'EUR/AUD', swissquotePair: 'EUR/AUD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPAUD', displayName: 'British Pound / Australian Dollar', baseCurrency: 'GBP', quoteCurrency: 'AUD', dukascopySymbol: 'GBP/AUD', swissquotePair: 'GBP/AUD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'USDCAD', displayName: 'US Dollar / Canadian Dollar', baseCurrency: 'USD', quoteCurrency: 'CAD', dukascopySymbol: 'USD/CAD', swissquotePair: 'USD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDCAD', displayName: 'New Zealand Dollar / Canadian Dollar', baseCurrency: 'NZD', quoteCurrency: 'CAD', dukascopySymbol: 'NZD/CAD', swissquotePair: 'NZD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPCAD', displayName: 'British Pound / Canadian Dollar', baseCurrency: 'GBP', quoteCurrency: 'CAD', dukascopySymbol: 'GBP/CAD', swissquotePair: 'GBP/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURCAD', displayName: 'Euro / Canadian Dollar', baseCurrency: 'EUR', quoteCurrency: 'CAD', dukascopySymbol: 'EUR/CAD', swissquotePair: 'EUR/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDCAD', displayName: 'Australian Dollar / Canadian Dollar', baseCurrency: 'AUD', quoteCurrency: 'CAD', dukascopySymbol: 'AUD/CAD', swissquotePair: 'AUD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURJPY', displayName: 'Euro / Japanese Yen', baseCurrency: 'EUR', quoteCurrency: 'JPY', dukascopySymbol: 'EUR/JPY', swissquotePair: 'EUR/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'NZDJPY', displayName: 'New Zealand Dollar / Japanese Yen', baseCurrency: 'NZD', quoteCurrency: 'JPY', dukascopySymbol: 'NZD/JPY', swissquotePair: 'NZD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'GBPJPY', displayName: 'British Pound / Japanese Yen', baseCurrency: 'GBP', quoteCurrency: 'JPY', dukascopySymbol: 'GBP/JPY', swissquotePair: 'GBP/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'USDJPY', displayName: 'US Dollar / Japanese Yen', baseCurrency: 'USD', quoteCurrency: 'JPY', dukascopySymbol: 'USD/JPY', swissquotePair: 'USD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'CADJPY', displayName: 'Canadian Dollar / Japanese Yen', baseCurrency: 'CAD', quoteCurrency: 'JPY', dukascopySymbol: 'CAD/JPY', swissquotePair: 'CAD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'CHFJPY', displayName: 'Swiss Franc / Japanese Yen', baseCurrency: 'CHF', quoteCurrency: 'JPY', dukascopySymbol: 'CHF/JPY', swissquotePair: 'CHF/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'AUDJPY', displayName: 'Australian Dollar / Japanese Yen', baseCurrency: 'AUD', quoteCurrency: 'JPY', dukascopySymbol: 'AUD/JPY', swissquotePair: 'AUD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'USDCHF', displayName: 'US Dollar / Swiss Franc', baseCurrency: 'USD', quoteCurrency: 'CHF', dukascopySymbol: 'USD/CHF', swissquotePair: 'USD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURCHF', displayName: 'Euro / Swiss Franc', baseCurrency: 'EUR', quoteCurrency: 'CHF', dukascopySymbol: 'EUR/CHF', swissquotePair: 'EUR/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'CADCHF', displayName: 'Canadian Dollar / Swiss Franc', baseCurrency: 'CAD', quoteCurrency: 'CHF', dukascopySymbol: 'CAD/CHF', swissquotePair: 'CAD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPCHF', displayName: 'British Pound / Swiss Franc', baseCurrency: 'GBP', quoteCurrency: 'CHF', dukascopySymbol: 'GBP/CHF', swissquotePair: 'GBP/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDCHF', displayName: 'Australian Dollar / Swiss Franc', baseCurrency: 'AUD', quoteCurrency: 'CHF', dukascopySymbol: 'AUD/CHF', swissquotePair: 'AUD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDCHF', displayName: 'New Zealand Dollar / Swiss Franc', baseCurrency: 'NZD', quoteCurrency: 'CHF', dukascopySymbol: 'NZD/CHF', swissquotePair: 'NZD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPNZD', displayName: 'British Pound / New Zealand Dollar', baseCurrency: 'GBP', quoteCurrency: 'NZD', dukascopySymbol: 'GBP/NZD', swissquotePair: 'GBP/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURNZD', displayName: 'Euro / New Zealand Dollar', baseCurrency: 'EUR', quoteCurrency: 'NZD', dukascopySymbol: 'EUR/NZD', swissquotePair: 'EUR/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDNZD', displayName: 'Australian Dollar / New Zealand Dollar', baseCurrency: 'AUD', quoteCurrency: 'NZD', dukascopySymbol: 'AUD/NZD', swissquotePair: 'AUD/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
];

export const EXNESS_SCRIPT_BY_SYMBOL: ReadonlyMap<string, ExnessScriptDefinition> = new Map(
  EXNESS_ALLOWED_SCRIPTS.map((item) => [item.symbol, item]),
);

export const EXNESS_ALLOWED_INSTRUMENT_IDS: ReadonlySet<string> = new Set(
  EXNESS_ALLOWED_SCRIPTS.map((item) => `EXNESS:FOREX:${item.symbol}`),
);

export interface ExnessRestCredentials {
  restBaseUrl?: string;
  apiKey?: string;
  apiSecret?: string;
  accountId?: string;
  symbolSuffix?: string;
}

export interface ExnessRestAdapterOptions {
  chartBaseUrls?: string[];
  binanceSpotBaseUrl?: string;
  timeoutMs?: number;
  /** Minimum interval (ms) between live Yahoo REST polls for the same symbol+timeframe to prevent HTTP 429. */
  minPollIntervalMs?: number;
  fetchFn?: FeedFetchFn;
  getCredentials?: () => ExnessRestCredentials | null;
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface TimeframeFetchPlan {
  dukascopyInterval: string | null;
  binanceInterval: string;
  binanceSourceBucketMs?: number;
  binanceNeedsResample?: boolean;
  maxLookbackMs: number;
  sourceBucketMs: number;
  targetBucketMs: number;
  needsResample: boolean;
}

const TIMEFRAME_PLANS: Record<string, TimeframeFetchPlan> = {
  '1m': { dukascopyInterval: '1MIN', binanceInterval: '1m', maxLookbackMs: 30 * 86_400_000, sourceBucketMs: 60_000, targetBucketMs: 60_000, needsResample: false },
  '3m': { dukascopyInterval: '1MIN', binanceInterval: '3m', maxLookbackMs: 30 * 86_400_000, sourceBucketMs: 60_000, targetBucketMs: 180_000, needsResample: true },
  '5m': { dukascopyInterval: '5MIN', binanceInterval: '5m', maxLookbackMs: 60 * 86_400_000, sourceBucketMs: 300_000, targetBucketMs: 300_000, needsResample: false },
  '15m': { dukascopyInterval: '15MIN', binanceInterval: '15m', maxLookbackMs: 180 * 86_400_000, sourceBucketMs: 900_000, targetBucketMs: 900_000, needsResample: false },
  '30m': { dukascopyInterval: '30MIN', binanceInterval: '30m', maxLookbackMs: 365 * 86_400_000, sourceBucketMs: 1_800_000, targetBucketMs: 1_800_000, needsResample: false },
  '1h': { dukascopyInterval: '1HOUR', binanceInterval: '1h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 3_600_000, needsResample: false },
  '2h': { dukascopyInterval: '1HOUR', binanceInterval: '2h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 7_200_000, needsResample: true },
  '4h': { dukascopyInterval: '1HOUR', binanceInterval: '4h', maxLookbackMs: 1000 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 14_400_000, needsResample: true },
  '6h': { dukascopyInterval: '1HOUR', binanceInterval: '6h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 21_600_000, needsResample: true },
  '8h': { dukascopyInterval: '1HOUR', binanceInterval: '8h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 28_800_000, needsResample: true },
  '12h': { dukascopyInterval: '1HOUR', binanceInterval: '12h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 43_200_000, needsResample: true },
  '1d': { dukascopyInterval: '1DAY', binanceInterval: '1d', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 86_400_000, needsResample: false },
  '1D': { dukascopyInterval: '1DAY', binanceInterval: '1d', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 86_400_000, needsResample: false },
  '3d': { dukascopyInterval: '1DAY', binanceInterval: '3d', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 259_200_000, needsResample: true },
  '3D': { dukascopyInterval: '1DAY', binanceInterval: '3d', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 259_200_000, needsResample: true },
  '1w': { dukascopyInterval: '1WEEK', binanceInterval: '1w', maxLookbackMs: 10 * 365 * 86_400_000, sourceBucketMs: 604_800_000, targetBucketMs: 604_800_000, needsResample: false },
  '1W': { dukascopyInterval: '1WEEK', binanceInterval: '1w', maxLookbackMs: 10 * 365 * 86_400_000, sourceBucketMs: 604_800_000, targetBucketMs: 604_800_000, needsResample: false },
  '1M': { dukascopyInterval: '1MONTH', binanceInterval: '1M', maxLookbackMs: 20 * 365 * 86_400_000, sourceBucketMs: 2_592_000_000, targetBucketMs: 2_592_000_000, needsResample: false },
};

function resolveExnessPlan(timeframe: string): TimeframeFetchPlan | null {
  const tf = String(timeframe || '').trim();
  const direct = TIMEFRAME_PLANS[tf];
  if (direct) {
    // Native Binance intervals in TIMEFRAME_PLANS don't need resampling on the crypto fast-path
    return { ...direct, binanceSourceBucketMs: direct.targetBucketMs, binanceNeedsResample: false };
  }
  const norm = tf === '1d' ? '1D' : tf === '3d' ? '3D' : tf === '1w' ? '1W' : tf;
  const parsed = parseCanonicalTimeframe(norm);
  if (!parsed || parsed.unit === 'T') return null;
  const { count, unit, durationMs } = parsed;

  if (unit === 's') {
    // Dukascopy has no sub-minute klines; Binance Spot crypto fast-path (BTCUSD/ETHUSD) supports 1s -> Ns
    return {
      dukascopyInterval: null,
      binanceInterval: '1s',
      binanceSourceBucketMs: 1_000,
      binanceNeedsResample: count > 1,
      maxLookbackMs: 86_400_000,
      sourceBucketMs: 1_000,
      targetBucketMs: durationMs,
      needsResample: count > 1,
    };
  }
  if (unit === 'm') {
    if (count % 30 === 0) {
      return { dukascopyInterval: '30MIN', binanceInterval: '30m', binanceSourceBucketMs: 1_800_000, binanceNeedsResample: count !== 30, maxLookbackMs: 365 * 86_400_000, sourceBucketMs: 1_800_000, targetBucketMs: durationMs, needsResample: count !== 30 };
    }
    if (count % 15 === 0) {
      return { dukascopyInterval: '15MIN', binanceInterval: '15m', binanceSourceBucketMs: 900_000, binanceNeedsResample: count !== 15, maxLookbackMs: 180 * 86_400_000, sourceBucketMs: 900_000, targetBucketMs: durationMs, needsResample: count !== 15 };
    }
    if (count % 5 === 0) {
      return { dukascopyInterval: '5MIN', binanceInterval: '5m', binanceSourceBucketMs: 300_000, binanceNeedsResample: count !== 5, maxLookbackMs: 60 * 86_400_000, sourceBucketMs: 300_000, targetBucketMs: durationMs, needsResample: count !== 5 };
    }
    return { dukascopyInterval: '1MIN', binanceInterval: '1m', binanceSourceBucketMs: 60_000, binanceNeedsResample: count !== 1, maxLookbackMs: 30 * 86_400_000, sourceBucketMs: 60_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  if (unit === 'h') {
    if (count % 4 === 0) {
      return { dukascopyInterval: '1HOUR', binanceInterval: '4h', binanceSourceBucketMs: 14_400_000, binanceNeedsResample: count !== 4, maxLookbackMs: 1000 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: durationMs, needsResample: count !== 1 };
    }
    return { dukascopyInterval: '1HOUR', binanceInterval: '1h', binanceSourceBucketMs: 3_600_000, binanceNeedsResample: count !== 1, maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  if (unit === 'D') {
    return { dukascopyInterval: '1DAY', binanceInterval: '1d', binanceSourceBucketMs: 86_400_000, binanceNeedsResample: count !== 1, maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  if (unit === 'W') {
    return { dukascopyInterval: '1WEEK', binanceInterval: '1w', binanceSourceBucketMs: 604_800_000, binanceNeedsResample: count !== 1, maxLookbackMs: 10 * 365 * 86_400_000, sourceBucketMs: 604_800_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  if (unit === 'M') {
    return { dukascopyInterval: '1MONTH', binanceInterval: '1M', binanceSourceBucketMs: 2_592_000_000, binanceNeedsResample: count !== 1, maxLookbackMs: 20 * 365 * 86_400_000, sourceBucketMs: 2_592_000_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  return null;
}

export interface ExnessTarget {
  instrumentId: string;
  provider: 'EXNESS_API';
  productType: 'FOREX';
  symbol: string;
  definition: ExnessScriptDefinition | null;
}

/**
 * Normalize any Exness identifier (`EXNESS:FOREX:EURUSD`, `EXNESS_API:EURUSD`, `EURUSD`, `EURUSDm`)
 * into the canonical `EXNESS:FOREX:${SYMBOL}` target.
 */
export function resolveExnessTarget(instrumentIdOrSymbol: string): ExnessTarget {
  const raw = String(instrumentIdOrSymbol || '').trim().toUpperCase();
  const strippedPrefix = raw
    .replace(/^EXNESS_API:(?:FOREX:)?/i, '')
    .replace(/^EXNESS:(?:FOREX:)?/i, '');
  // Strip optional Exness account suffixes like EURUSDm / XAUUSDc / EURUSDz
  const cleaned = strippedPrefix.replace(/[MCZ]$/i, '');
  const symbol = EXNESS_SCRIPT_BY_SYMBOL.has(strippedPrefix)
    ? strippedPrefix
    : EXNESS_SCRIPT_BY_SYMBOL.has(cleaned)
      ? cleaned
      : strippedPrefix || 'EURUSD';

  return {
    instrumentId: `EXNESS:FOREX:${symbol}`,
    provider: 'EXNESS_API',
    productType: 'FOREX',
    symbol,
    definition: EXNESS_SCRIPT_BY_SYMBOL.get(symbol) ?? null,
  };
}

function buildCatalogInstrument(def: ExnessScriptDefinition, discoveredAt: string): CatalogInstrument {
  return {
    id: `EXNESS:FOREX:${def.symbol}`,
    symbol: def.symbol,
    displayName: def.displayName,
    assetCategory: 'FOREX',
    baseCurrency: def.baseCurrency,
    quoteCurrency: def.quoteCurrency,
    dataProvider: 'EXNESS_API',
    productType: 'FOREX',
    providerSymbol: def.symbol,
    providerPair: def.binanceSpotSymbol ?? def.dukascopySymbol,
    marginCurrency: 'USD',
    pipSize: def.pipSize,
    pricePrecision: def.pricePrecision,
    quantityPrecision: def.quantityPrecision,
    isActive: true,
    feedStatus: 'LIVE',
    lastDiscoveredAt: discoveredAt,
  };
}

export class ExnessRestAdapter implements MarketFeedAdapter {
  public readonly id = 'EXNESS_API';

  private readonly timeoutMs: number;
  private readonly fetchFn: FeedFetchFn;
  private readonly getCredentials?: () => ExnessRestCredentials | null;

  private readonly lastQuotes = new Map<
    string,
    { price: number; bid: number | null; ask: number | null; updatedAtMs: number }
  >();
  private gatewayCooldownUntilMs = 0;
  private dukascopyRateLimitedUntilMs = 0;
  private lastHighPriorityRequestMs = 0;

  private status: FeedProviderStatus;

  public resetCircuitBreakers(): void {
    this.gatewayCooldownUntilMs = 0;
    this.dukascopyRateLimitedUntilMs = 0;
  }

  public getDukascopyRateLimitRemainingMs(nowMs = Date.now()): number {
    return Math.max(0, this.dukascopyRateLimitedUntilMs - nowMs);
  }

  public isHighPriorityRecentlyActive(windowMs = 10_000): boolean {
    return this.lastHighPriorityRequestMs > 0 && Date.now() - this.lastHighPriorityRequestMs < windowMs;
  }

  constructor(options: ExnessRestAdapterOptions = {}) {
    const customEndpoint =
      options.chartBaseUrls && options.chartBaseUrls.length > 0
        ? options.chartBaseUrls[0].replace(/\/+$/, '')
        : 'BYO_REST_GATEWAY';
    this.timeoutMs = Math.max(2_000, options.timeoutMs ?? 20_000);
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.getCredentials = options.getCredentials;

    this.status = {
      provider: 'EXNESS_API',
      productType: 'FOREX',
      transport: 'HTTP_REST',
      status: 'READY',
      endpoint: customEndpoint,
      instrumentCount: EXNESS_ALLOWED_SCRIPTS.length,
      lastSyncAt: null,
      lastError: null,
      requestsSucceeded: 0,
      requestsFailed: 0,
    };
  }

  public canHandle(instrumentIdOrSymbol: string, productType?: string): boolean {
    const raw = String(instrumentIdOrSymbol || '').trim().toUpperCase();
    if (!raw) return false;
    if (raw.startsWith('EXNESS:') || raw.startsWith('EXNESS_API:')) return true;
    const stripSuffix = (s: string) => s.replace(/[^A-Z0-9]/g, '').replace(/[MCZ]$/, '');
    if (productType && productType.trim().toUpperCase() === 'FOREX') {
      const stripped = raw.includes(':') ? raw.split(':').pop() ?? raw : raw;
      return EXNESS_SCRIPT_BY_SYMBOL.has(stripped) || EXNESS_SCRIPT_BY_SYMBOL.has(stripSuffix(stripped));
    }
    if (!raw.includes(':') && (EXNESS_SCRIPT_BY_SYMBOL.has(raw) || EXNESS_SCRIPT_BY_SYMBOL.has(stripSuffix(raw)))) {
      return true;
    }
    return false;
  }

  public setLiveSwissTickSink(_sink: ((tick: TimeSalesTick) => void) | undefined): void {
    // No-op: public Swissquote live tick scraper retired under Strict BYO-Broker Mode.
  }

  public hasValidCredentials(): boolean {
    const creds = this.getCredentials?.();
    return Boolean(
      creds &&
        typeof creds.restBaseUrl === 'string' &&
        /^https?:\/\//i.test(creds.restBaseUrl.trim()) &&
        typeof creds.apiKey === 'string' &&
        creds.apiKey.trim().length > 0 &&
        typeof creds.apiSecret === 'string' &&
        creds.apiSecret.trim().length > 0,
    );
  }

  /**
   * Dukascopy Swiss ECN `.bi5` public scraper permanently disabled under Strict BYO-Broker Mode.
   */
  public async fetchSwissEcnHistoricalTicks(_params: {
    instrumentId?: string;
    symbol: string;
    startTimeMs?: number;
    endTimeMs?: number;
    maxHours?: number;
  }): Promise<TimeSalesTick[]> {
    return [];
  }

  public getDefaultInstruments(): CatalogInstrument[] {
    const now = new Date().toISOString();
    return EXNESS_ALLOWED_SCRIPTS.map((def) => buildCatalogInstrument(def, now));
  }

  public async fetchInstruments(): Promise<CatalogInstrument[]> {
    if (!this.hasValidCredentials()) {
      return [];
    }
    const now = new Date().toISOString();
    const list = EXNESS_ALLOWED_SCRIPTS.map((def) => buildCatalogInstrument(def, now));
    this.status.instrumentCount = list.length;
    this.status.lastSyncAt = now;
    if (this.status.status === 'READY') {
      this.status.status = 'OK';
    }
    return list;
  }

  private async requestJsonWithTimeout<T>(
    url: string,
    headers: Record<string, string> = {},
    customTimeoutMs?: number,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), customTimeoutMs ?? this.timeoutMs);
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
          ...headers,
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} (${url}): ${body.slice(0, 160)}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Tests a custom Exness REST Gateway endpoint if provided.
   */
  public async testGatewayConnection(creds: ExnessRestCredentials): Promise<{
    success: boolean;
    state: string;
    message: string;
    resolvedRestUrl?: string;
    error?: string;
  }> {
    const base = creds.restBaseUrl?.trim().replace(/\/+$/, '') ?? '';
    if (!base) {
      return {
        success: false,
        state: 'UNCONFIGURED',
        message:
          'Enter your Custom REST Gateway URL, API Key & Secret, or connect MT5 EA / cTrader in Broker Hub for live Forex/CFD data.',
        error: 'BYO_GATEWAY_REQUIRED',
      };
    }

    if (!/^https?:\/\//i.test(base)) {
      return {
        success: false,
        state: 'INVALID_URL',
        message: 'REST Base URL must start with http:// or https://',
        error: 'INVALID_URL',
      };
    }

    const probeSymbol = `EURUSD${creds.symbolSuffix ?? ''}`;
    const qs = new URLSearchParams({ symbol: probeSymbol, timeframe: '1m', limit: '1' });
    try {
      const resp = await this.requestJsonWithTimeout<unknown>(
        `${base}/candles?${qs.toString()}`,
        {
          ...(creds.apiKey ? { 'X-API-KEY': creds.apiKey } : {}),
          ...(creds.apiSecret ? { 'X-API-SECRET': creds.apiSecret } : {}),
          ...(creds.accountId ? { 'X-ACCOUNT-ID': creds.accountId } : {}),
        },
        6_000,
      );
      const isValidPayload =
        Array.isArray(resp) ||
        (typeof resp === 'object' &&
          resp !== null &&
          (Array.isArray((resp as Record<string, unknown>).candles) ||
            Array.isArray((resp as Record<string, unknown>).data)));
      if (!isValidPayload) {
        const errText =
          typeof resp === 'object' && resp !== null && typeof (resp as Record<string, unknown>).error === 'string'
            ? String((resp as Record<string, unknown>).error)
            : 'Gateway responded without a valid candles array.';
        return {
          success: false,
          state: 'ERROR',
          message: `Exness REST Gateway returned unexpected payload: ${errText}`,
          error: errText,
        };
      }
      this.gatewayCooldownUntilMs = 0;
      return {
        success: true,
        state: 'AUTHENTICATED',
        resolvedRestUrl: base,
        message: `Connected cleanly to Exness REST Gateway (${base}).`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        state: 'ERROR',
        message: `Exness REST Gateway test failed: ${msg}`,
        error: msg,
      };
    }
  }

  /**
   * Optional custom Exness REST Gateway hook when user explicitly provides a REST base URL & credentials.
   */
  private async tryFetchFromConfiguredGateway(
    target: ExnessTarget,
    req: FeedCandleRequest,
    limit: number,
  ): Promise<StoredCandle[] | null> {
    const creds = this.getCredentials?.();
    if (!creds?.restBaseUrl || !creds.apiKey || !creds.apiSecret) {
      return null;
    }
    if (Date.now() < this.gatewayCooldownUntilMs) {
      return null;
    }
    const base = creds.restBaseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) return null;

    const brokerSymbol = `${target.symbol}${creds.symbolSuffix ?? ''}`;
    const qs = new URLSearchParams({
      symbol: brokerSymbol,
      timeframe: req.timeframe,
      limit: String(limit),
    });
    if (req.startTimeMs && req.startTimeMs > 0) qs.set('from', String(Math.floor(req.startTimeMs)));
    if (req.endTimeMs && req.endTimeMs > 0) qs.set('to', String(Math.floor(req.endTimeMs)));

    try {
      const payload = await this.requestJsonWithTimeout<unknown>(
        `${base}/candles?${qs.toString()}`,
        {
          'X-API-KEY': creds.apiKey,
          'X-API-SECRET': creds.apiSecret,
          ...(creds.accountId ? { 'X-ACCOUNT-ID': creds.accountId } : {}),
        },
        6_000,
      );
      const rows = Array.isArray(payload)
        ? payload
        : Array.isArray((payload as { candles?: unknown[] })?.candles)
          ? (payload as { candles: unknown[] }).candles
          : Array.isArray((payload as { data?: unknown[] })?.data)
            ? (payload as { data: unknown[] }).data
            : null;
      if (!rows || rows.length === 0) return null;

      const plan = resolveExnessPlan(req.timeframe);
      const targetBucketMs = plan?.targetBucketMs ?? 60_000;
      const nowMs = Date.now();
      const parsed: StoredCandle[] = [];
      for (const item of rows) {
        const r = item as Record<string, unknown>;
        const rawTs = Number(r.openTimeMs ?? r.time ?? r.timestamp ?? r.t ?? 0);
        const openTimeMs = rawTs > 0 && rawTs < 1e12 ? rawTs * 1000 : rawTs;
        const open = Number(r.open ?? r.o);
        const high = Number(r.high ?? r.h);
        const low = Number(r.low ?? r.l);
        const close = Number(r.close ?? r.c);
        const volume = Number(r.volume ?? r.v ?? 0);
        if (!Number.isFinite(openTimeMs) || openTimeMs <= 0) continue;
        if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
        parsed.push({
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          productType: target.productType,
          timeframe: req.timeframe,
          openTimeMs,
          open,
          high: Math.max(open, high, low, close),
          low: Math.min(open, high, low, close),
          close,
          volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
          tradeCount: 0,
          isComplete: openTimeMs + targetBucketMs <= nowMs,
          source: 'exness_rest_gateway',
          updatedAtMs: nowMs,
        });
      }
      return parsed.length > 0 ? parsed : null;
    } catch {
      this.gatewayCooldownUntilMs = Date.now() + 30_000;
      return null;
    }
  }

  public async fetchCandles(req: FeedCandleRequest): Promise<StoredCandle[]> {
    if (req.signal?.aborted) {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    }
    // Strict BYO-Broker Mode: only serve candles when user configured an authenticated Custom REST Gateway.
    // All unauthenticated Dukascopy, Swissquote, and Binance Vision public scrapers are disabled.
    if (!this.hasValidCredentials()) {
      return [];
    }
    const target = resolveExnessTarget(req.instrumentId || req.symbol);
    const def = target.definition;
    if (!def) {
      return [];
    }
    const limit = Math.max(1, Math.min(1_400, Math.floor(req.limit ?? 350)));
    const gatewayCandles = await this.tryFetchFromConfiguredGateway(target, req, limit);
    if (gatewayCandles && gatewayCandles.length > 0) {
      const nowMs = Date.now();
      gatewayCandles.sort((a, b) => a.openTimeMs - b.openTimeMs);
      const last = gatewayCandles[gatewayCandles.length - 1];
      this.lastQuotes.set(target.instrumentId, {
        price: last.close,
        bid: null,
        ask: null,
        updatedAtMs: nowMs,
      });
      this.status.requestsSucceeded += 1;
      this.status.status = 'OK';
      this.status.lastSyncAt = new Date(nowMs).toISOString();
      this.status.lastError = null;
      return gatewayCandles.slice(-limit);
    }
    return [];
  }

  /**
   * Public Swissquote / Dukascopy live overlay permanently disabled under Strict BYO-Broker Mode.
   */
  public async tickCandleWithSwissquote(
    _instrumentIdOrSymbol: string,
    _timeframe: string,
    _seedCandles: StoredCandle[],
  ): Promise<StoredCandle[] | null> {
    return null;
  }

  public async fetchBackgroundOhlcChunk(_params: {
    symbol: string;
    timeframe: '1D' | '1h' | '1m';
    endTimeMs: number;
    limit?: number;
  }): Promise<StoredCandle[]> {
    return [];
  }

  public async fetchBackgroundBidAsk1mChunk(_params: {
    symbol: string;
    endTimeMs: number;
    limit?: number;
  }): Promise<StoredCandle[]> {
    return [];
  }

  public async fetchRecentTrades(_req: FeedTradesRequest): Promise<TimeSalesTick[]> {
    // Exness OTC Forex / CFD is quote-driven without centralized exchange trade tape.
    return [];
  }

  public async fetchOrderBook(req: FeedOrderBookRequest): Promise<OrderBookSnapshotDTO> {
    const target = resolveExnessTarget(req.instrumentId || req.symbol);
    const def = target.definition;
    const cached = this.lastQuotes.get(target.instrumentId);
    // Only report real L1 bid/ask when actual BBO quotes exist; never copy midpoint into both
    // sides (which previously created fake 0-spread BUY/SELL prices on commodities like USOIL).
    const bestBid = cached?.bid ?? null;
    const bestAsk = cached?.ask ?? null;
    const spread =
      bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
    const midpoint =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : cached?.price ?? null;

    return {
      instrumentId: target.instrumentId,
      symbol: target.symbol,
      provider: target.provider,
      productType: target.productType,
      tickSize: def?.pipSize ?? 0.0001,
      status: 'UNAVAILABLE',
      statusReason:
        'Exness OTC Forex/CFD is a quote-only feed without centralized L2 order book depth.',
      sequence: null,
      exchangeTimestampMs: cached?.updatedAtMs ?? null,
      updatedAtMs: Date.now(),
      requestedDepth: Math.max(5, Math.min(1000, Math.floor(req.depth ?? 50))),
      supportedMaxDepth: 0,
      aggregationStep: req.aggregationStep ?? 0,
      rawBidCount: 0,
      rawAskCount: 0,
      bestBid,
      bestAsk,
      spread,
      spreadPct: spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null,
      midpoint,
      totalBidQty: 0,
      totalAskQty: 0,
      bids: [],
      asks: [],
      metrics: {
        snapshotCount: 0,
        updateCount: 0,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    };
  }

  public getStatus(): FeedProviderStatus[] {
    return [{ ...this.status }];
  }
}
