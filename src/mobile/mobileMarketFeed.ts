/**
 * Lightweight Browser & Mobile OHLC Market Feed Client.
 *
 * Strategy (Zero-Server Ready):
 *  1. Uses the configured Cloudflare Worker OHLC Edge Proxy (`/api/market/candles`, `/api/market/quote`)
 *     for CORS-free Forex/Metals (Swissquote + Dukascopy), CoinDCX, and Crypto.
 *  2. Automatically falls back to direct public Binance REST (`data-api.binance.vision` / `fapi.binance.com`)
 *     + direct browser WebSocket push (`stream.binance.com:9443` / `fstream.binance.com/market/stream`)
 *     for Crypto so Mobile & Web charts work live immediately even before deploying a Cloudflare Worker!
 */

import type { CanonicalCandle, ProductType, Timeframe } from '../types/market';
import {
  alignForexMultiHourBucketOpenMs,
  isForexNyInstrument,
  isSecondsTimeframe,
  isTickTimeframe,
  type CandleCountdownMarketContext,
} from '../utils/timeframe';
import { generateOptionCandles, parseOptionContract } from '../services/trading/OptionPricingEngine';
import {
  SIMULATION_PRACTICE_INSTRUMENTS,
  isSimulationModeActive,
  sharedSimulationFeedEngine,
} from '../services/simulationFeedEngine';
import {
  buildMobileOptionInstrumentId,
  formatIndianOptionContractTitle,
  getIndianLotSize,
  parseMobileOptionInstrumentId,
  type SyncedOptionContractMeta,
} from '../services/trading/DualPaperAccounts';
import {
  CRYPTO_247_SYMBOLS,
  alignMobileCandleBucketOpenMs,
  getMobileCandleCloseTimeMs,
  isForexWeekendClosedUtcForAlign,
  isMobileLiveTickPlausible,
  isNseMarketOpenIst,
  resampleMobileCandles,
  resolveMobileBaseFetchPlan,
  sanitizeAndAlignMobileCandles,
  timeframeToMobileMs,
} from './mobileTimeframeAlign';
import { registerMobileAppStateChange } from './mobileNativeBridge';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import {
  BYO_BROKER_REQUIRED_MESSAGE,
  isFamilyAuthorizedForData,
  isInstrumentAuthorizedForData,
} from '../services/byoFeedPolicy';
import {
  isExnessHistoryLoadActive,
  tryFetchExnessDirectCandlesForChart,
} from '../services/exness/exnessDirectChartStream';
import { INDIAN_FULL_CATALOG } from '../services/indian/indianSymbolCatalog';

function resolveDirectFyersOptionContractSymbol(entry: MobileSymbolEntry): string | undefined {
  if (entry.optionMeta?.fyersContractSymbol) {
    return entry.optionMeta.fyersContractSymbol;
  }
  const candidates = [entry.providerPair, entry.symbol, entry.id];
  for (const raw of candidates) {
    const clean = String(raw || '')
      .trim()
      .toUpperCase()
      .replace(/^(?:FYERS:OPTIONS:|FYERS:OPTION:)/, '');
    if (/^(?:NSE|NFO|BSE|BFO):[A-Z0-9&-]+\d+[A-Z0-9.]*(?:CE|PE)$/.test(clean)) {
      return clean;
    }
    if (
      (entry.provider === 'FYERS' || entry.provider === 'NSE') &&
      /^[A-Z0-9&-]+\d{2}[A-Z0-9]{1,5}\d+(?:\.\d+)?(?:CE|PE)$/.test(clean)
    ) {
      return `NSE:${clean}`;
    }
  }
  return undefined;
}

export interface MobileSymbolEntry {
  id: string;
  symbol: string;
  displayName: string;
  provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES' | 'COINDCX_SPOT' | 'COINDCX_FUTURES' | 'EXNESS_API' | 'FYERS' | 'NSE' | 'DERIBIT' | 'SIMULATION';
  productType: ProductType;
  category: 'CRYPTO' | 'FOREX' | 'METALS' | 'INDIAN';
  pricePrecision: number;
  pipSize: number;
  providerPair?: string;
  optionMeta?: SyncedOptionContractMeta;
}

export const MOBILE_SIMULATION_SYMBOLS: readonly MobileSymbolEntry[] =
  SIMULATION_PRACTICE_INSTRUMENTS.map((inst) => ({
    id: inst.id,
    symbol: inst.symbol,
    displayName: inst.displayName,
    provider: 'SIMULATION',
    productType: inst.productType ?? 'SPOT',
    category:
      inst.assetCategory === 'CRYPTO'
        ? 'CRYPTO'
        : inst.assetCategory === 'INDEX' || inst.assetCategory === 'STOCK'
          ? 'INDIAN'
          : inst.symbol.startsWith('XAU') || inst.symbol.startsWith('XAG') || inst.symbol.startsWith('USOIL')
            ? 'METALS'
            : 'FOREX',
    pricePrecision: inst.pricePrecision,
    pipSize: inst.pipSize,
  }));

export function buildMobileOptionSymbolEntry(meta: SyncedOptionContractMeta): MobileSymbolEntry {
  const isCoinDcx = meta.provider === 'COINDCX';
  const id = buildMobileOptionInstrumentId(meta);
  const title = formatIndianOptionContractTitle(meta);
  const lotSize = isCoinDcx
    ? Math.max(1, meta.lotSize || 1)
    : meta.lotSize > 0
      ? meta.lotSize
      : getIndianLotSize(meta.underlying, true);
  const precision = isCoinDcx && meta.ltp > 0 && meta.ltp < 1 ? 4 : 2;
  const pipSize = isCoinDcx ? (precision === 4 ? 0.0001 : 0.01) : 0.05;
  return {
    id,
    symbol: title.replace(/ CALL$/, isCoinDcx ? ' C' : ' CE').replace(/ PUT$/, isCoinDcx ? ' P' : ' PE'),
    displayName: isCoinDcx ? `${title} (CoinDCX Opt)` : `${title} (Lot ${lotSize})`,
    provider: isCoinDcx ? 'COINDCX_FUTURES' : 'NSE',
    productType: 'OPTIONS',
    category: isCoinDcx ? 'CRYPTO' : 'INDIAN',
    pricePrecision: precision,
    pipSize,
    optionMeta: {
      ...meta,
      provider: isCoinDcx ? 'COINDCX' : 'NSE',
      lotSize,
    },
  };
}

export const MOBILE_DEFAULT_SYMBOLS: readonly MobileSymbolEntry[] = [
  { id: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', displayName: 'Bitcoin / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:ETHUSDT', symbol: 'ETHUSDT', displayName: 'Ethereum / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:SOLUSDT', symbol: 'SOLUSDT', displayName: 'Solana / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:BNBUSDT', symbol: 'BNBUSDT', displayName: 'BNB / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:XRPUSDT', symbol: 'XRPUSDT', displayName: 'XRP / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 4, pipSize: 0.0001 },
  { id: 'BINANCE_SPOT:DOGEUSDT', symbol: 'DOGEUSDT', displayName: 'Dogecoin / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 5, pipSize: 0.00001 },
  { id: 'BINANCE_FUTURES:BTCUSDT', symbol: 'BTCUSDT', displayName: 'BTC / USDT Perpetual', provider: 'BINANCE_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 1, pipSize: 0.1 },
  { id: 'BINANCE_FUTURES:ETHUSDT', symbol: 'ETHUSDT', displayName: 'ETH / USDT Perpetual', provider: 'BINANCE_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_FUTURES:SOLUSDT', symbol: 'SOLUSDT', displayName: 'SOL / USDT Perpetual', provider: 'BINANCE_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'COINDCX_FUTURES:BTCUSDT', symbol: 'BTCUSDT', displayName: 'BTC / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-BTC_USDT' },
  { id: 'COINDCX_FUTURES:ETHUSDT', symbol: 'ETHUSDT', displayName: 'ETH / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-ETH_USDT' },
  { id: 'COINDCX_FUTURES:SOLUSDT', symbol: 'SOLUSDT', displayName: 'SOL / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-SOL_USDT' },
  { id: 'COINDCX_SPOT:BTCUSDT', symbol: 'BTCUSDT', displayName: 'BTC / USDT Spot (CoinDCX)', provider: 'COINDCX_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-BTC_USDT' },
  { id: 'COINDCX_SPOT:ETHUSDT', symbol: 'ETHUSDT', displayName: 'ETH / USDT Spot (CoinDCX)', provider: 'COINDCX_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-ETH_USDT' },
  { id: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', displayName: 'Gold / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'METALS', pricePrecision: 2, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:XAGUSD', symbol: 'XAGUSD', displayName: 'Silver / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'METALS', pricePrecision: 3, pipSize: 0.001 },
  { id: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', displayName: 'US Crude Oil (WTI)', provider: 'EXNESS_API', productType: 'FOREX', category: 'METALS', pricePrecision: 2, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', displayName: 'Euro / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:GBPUSD', symbol: 'GBPUSD', displayName: 'British Pound / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:USDJPY', symbol: 'USDJPY', displayName: 'US Dollar / Japanese Yen', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 3, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:GBPJPY', symbol: 'GBPJPY', displayName: 'British Pound / Japanese Yen', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 3, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:EURJPY', symbol: 'EURJPY', displayName: 'Euro / Japanese Yen', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 3, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', displayName: 'Australian Dollar / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:USDCAD', symbol: 'USDCAD', displayName: 'US Dollar / Canadian Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:USDCHF', symbol: 'USDCHF', displayName: 'US Dollar / Swiss Franc', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:NZDUSD', symbol: 'NZDUSD', displayName: 'New Zealand Dollar / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:EURGBP', symbol: 'EURGBP', displayName: 'Euro / British Pound', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:GBPAUD', symbol: 'GBPAUD', displayName: 'British Pound / Australian Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:BTCUSD', symbol: 'BTCUSD', displayName: 'Bitcoin / US Dollar (Crypto CFD)', provider: 'EXNESS_API', productType: 'FOREX', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:ETHUSD', symbol: 'ETHUSD', displayName: 'Ethereum / US Dollar (Crypto CFD)', provider: 'EXNESS_API', productType: 'FOREX', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:USTEC', symbol: 'USTEC', displayName: 'US Tech 100 / Nasdaq 100 (Index)', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 2, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:US30', symbol: 'US30', displayName: 'US Wall Street 30 / Dow Jones (Index)', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 2, pipSize: 0.01 },
  ...INDIAN_FULL_CATALOG.map((item): MobileSymbolEntry => ({
    id: item.id,
    symbol: item.symbol,
    displayName: item.displayName,
    provider: 'FYERS',
    productType: 'SPOT',
    category: 'INDIAN',
    pricePrecision: 2,
    pipSize: item.pipSize ?? 0.05,
    providerPair: item.providerPair,
  })),
];

const BINANCE_TF_MAP: Record<string, string> = {
  '1s': '1s',
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '2h': '2h',
  '4h': '4h',
  '6h': '6h',
  '8h': '8h',
  '12h': '12h',
  '1D': '1d',
  '1W': '1w',
  '1M': '1M',
  '12M': '1M',
};

/**
 * Deterministic expansion of 1m OHLC candles into continuous 1s seed bars for providers
 * that do not expose native historical 1-second REST klines (e.g. Forex, NSE, CoinDCX).
 */
function expandMinuteCandlesToOneSecondSeed(
  minuteCandles: readonly CanonicalCandle[],
  entry: MobileSymbolEntry,
  limit: number,
): CanonicalCandle[] {
  if (minuteCandles.length === 0) return [];
  const minutesNeeded = Math.max(2, Math.min(minuteCandles.length, Math.ceil(limit / 60) + 2));
  const slice = minuteCandles.slice(-minutesNeeded);
  const nowSecMs = Math.floor(Date.now() / 1_000) * 1_000;
  const out: CanonicalCandle[] = [];
  for (let mIdx = 0; mIdx < slice.length; mIdx += 1) {
    const m = slice[mIdx];
    const open = m.open;
    const high = m.high;
    const low = m.low;
    const close = m.close;
    const bullish = close >= open;
    const firstExt = bullish ? low : high;
    const secondExt = bullish ? high : low;
    const maxSec = m.isComplete ? 60 : Math.max(1, Math.min(60, Math.floor((nowSecMs - m.openTimeMs) / 1_000) + 1));
    const perSecVol = m.volume > 0 ? m.volume / maxSec : 0;
    let prevPx = open;
    for (let s = 0; s < maxSec; s += 1) {
      const frac = maxSec <= 1 ? 1 : s / (maxSec - 1);
      let target: number;
      if (frac <= 0.3) {
        target = open + (firstExt - open) * (frac / 0.3);
      } else if (frac <= 0.72) {
        target = firstExt + (secondExt - firstExt) * ((frac - 0.3) / 0.42);
      } else {
        target = secondExt + (close - secondExt) * ((frac - 0.72) / 0.28);
      }
      const barOpen = prevPx;
      const barClose = s === maxSec - 1 ? close : target;
      const barHigh = Math.min(high, Math.max(barOpen, barClose));
      const barLow = Math.max(low, Math.min(barOpen, barClose));
      prevPx = barClose;
      const openTimeMs = m.openTimeMs + s * 1_000;
      out.push({
        instrumentId: entry.id,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: entry.productType,
        timeframe: '1s',
        openTimeMs,
        open: barOpen,
        high: barHigh,
        low: barLow,
        close: barClose,
        volume: Number(perSecVol.toFixed(6)),
        isComplete: m.isComplete || s < maxSec - 1,
        source: `${m.source || 'derived'}_1s_seed`,
        ingestedAt: m.ingestedAt,
      });
    }
  }
  return out.slice(-limit);
}

export function timeframeToMs(tf: Timeframe): number {
  return timeframeToMobileMs(tf);
}

export function alignCandleBucketOpenMs(
  tsMs: number,
  timeframe: Timeframe,
  marketContext?: CandleCountdownMarketContext | string | null,
): number {
  const trimmed = String(timeframe || '1h').trim();
  if (trimmed === '12M') {
    const d = new Date(tsMs);
    return Date.UTC(d.getUTCFullYear(), 0, 1);
  }
  if (trimmed === '1M') {
    const d = new Date(tsMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  const multiMonthMatch = /^([1-9][0-9]*)M$/.exec(trimmed);
  if (multiMonthMatch) {
    const monthCount = Number(multiMonthMatch[1]);
    const d = new Date(tsMs);
    const bucketMonth = Math.floor(d.getUTCMonth() / monthCount) * monthCount;
    return Date.UTC(d.getUTCFullYear(), bucketMonth, 1);
  }
  if (trimmed === '1W') {
    // Unix epoch 0 is Thursday 00:00 UTC; Jan 5, 1970 00:00 UTC (Monday) is +4 days
    const WEEK_MS = 604_800_000;
    const MON_OFFSET_MS = 4 * 86_400_000;
    return Math.floor((tsMs - MON_OFFSET_MS) / WEEK_MS) * WEEK_MS + MON_OFFSET_MS;
  }
  const tfMs = timeframeToMs(timeframe);
  if (tfMs > 3_600_000 && tfMs < 86_400_000 && tfMs % 3_600_000 === 0 && isForexNyInstrument(marketContext)) {
    return alignForexMultiHourBucketOpenMs(tsMs, tfMs);
  }
  if (trimmed.endsWith('W')) {
    const MON_OFFSET_MS = 4 * 86_400_000;
    return Math.floor((tsMs - MON_OFFSET_MS) / tfMs) * tfMs + MON_OFFSET_MS;
  }
  return Math.floor(tsMs / tfMs) * tfMs;
}

async function fetchWithTimeout(
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
  url: string,
  timeoutMs = 8_000,
  externalSignal?: AbortSignal,
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetchFn(url);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  try {
    return await fetchFn(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchMobileOhlcCandles(
  entry: MobileSymbolEntry,
  timeframe: Timeframe,
  cloudWorkerUrl: string,
  limit = 500,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response> = (i, init) => fetch(i, init),
  endTimeMs?: number,
  signal?: AbortSignal,
): Promise<{ candles: CanonicalCandle[]; source: 'cloudflare_proxy' | 'binance_direct' }> {
  const nowIso = new Date().toISOString();
  const safeEndTimeMs =
    typeof endTimeMs === 'number' && Number.isFinite(endTimeMs) && endTimeMs > 0
      ? Math.floor(endTimeMs)
      : undefined;

  if (signal?.aborted) {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  // Zero-network Synthetic Simulation Mode (explicitly activated by user)
  if (isSimulationModeActive()) {
    const simRes = sharedSimulationFeedEngine.getHistoricalCandles({
      instrumentId: entry.id,
      symbol: entry.symbol,
      timeframe,
      limit,
      endTimeMs: safeEndTimeMs,
    });
    return { source: 'cloudflare_proxy', candles: simRes.candles };
  }

  // Strict BYO-Broker Mode: refuse to fetch unauthenticated public market candles.
  if (!isInstrumentAuthorizedForData(entry.id, entry.symbol, entry.provider)) {
    return { source: 'cloudflare_proxy', candles: [] };
  }

  // Direct Exness Trader API path for Mobile (supports ALL standard + derived timeframes like 12h/6h/8h/45m/3M/12M)
  if (entry.provider === 'EXNESS_API') {
    const exnDirect = await tryFetchExnessDirectCandlesForChart({
      instrumentId: entry.id,
      symbol: entry.symbol,
      timeframe,
      limit,
      endTimeMs: safeEndTimeMs,
      signal,
    });
    if (exnDirect) {
      if (exnDirect.candles.length > 0) {
        return { source: 'cloudflare_proxy', candles: exnDirect.candles };
      }
      if (exnDirect.error) {
        throw new Error(exnDirect.error);
      }
      // Clean end-of-history from Exness Direct API — return empty without falling through to /api/market/candles
      return { source: 'cloudflare_proxy', candles: [] };
    }
  }

  // Custom Mobile timeframes (e.g. 2m, 7m, 10m, 45m, 3h, 2D, 2W):
  // Fetch the coarsest clean native base interval (works across Worker proxy AND direct Binance fallback)
  // and resample locally with exact Crypto UTC / Forex NY 17:00 / NSE 09:15 IST alignment.
  const customPlan = resolveMobileBaseFetchPlan(timeframe);
  if (customPlan.needsResample) {
    const rawNeeded = Math.ceil(limit * customPlan.multiplier) + customPlan.multiplier;
    const bareUpperSym = entry.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const isCryptoDirectSeconds =
      customPlan.baseTf === '1s' &&
      rawNeeded > 1_000 &&
      (entry.provider === 'BINANCE_SPOT' ||
        entry.provider === 'BINANCE_FUTURES' ||
        (entry.provider === 'EXNESS_API' && CRYPTO_247_SYMBOLS.has(bareUpperSym)));

    if (isCryptoDirectSeconds) {
      // Fetch up to 3 pages of 1,000 native 1s klines in parallel (~3,000s = 50m) so 15s/30s/45s charts
      // immediately render rich multi-bar structure instead of only ~22 bars from a single 1,000-bar call.
      const pagesCount = Math.min(3, Math.ceil(rawNeeded / 1_000));
      const anchorEndMs = safeEndTimeMs ?? Date.now();
      const pagePromises: Array<Promise<{ candles: CanonicalCandle[]; source: 'cloudflare_proxy' | 'binance_direct' }>> = [];
      for (let p = 0; p < pagesCount; p += 1) {
        const pageEndMs = p === 0 ? safeEndTimeMs : anchorEndMs - p * 1_000_000;
        pagePromises.push(
          fetchMobileOhlcCandles(
            entry,
            '1s',
            cloudWorkerUrl,
            1_000,
            fetchFn,
            pageEndMs,
            signal,
          ).catch(() => ({ candles: [] as CanonicalCandle[], source: 'binance_direct' as const })),
        );
      }
      const pages = await Promise.all(pagePromises);
      const byTime = new Map<number, CanonicalCandle>();
      let primarySource: 'cloudflare_proxy' | 'binance_direct' = 'binance_direct';
      for (const pg of pages) {
        if (pg.candles.length > 0) primarySource = pg.source;
        for (const c of pg.candles) {
          byTime.set(c.openTimeMs, c);
        }
      }
      const mergedOneSec = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      if (mergedOneSec.length > 0) {
        return {
          source: primarySource,
          candles: resampleMobileCandles(mergedOneSec, timeframe, entry).slice(-limit),
        };
      }
    }

    const scaledLimit = Math.min(1_000, Math.max(limit, rawNeeded));
    const baseRes = await fetchMobileOhlcCandles(
      entry,
      customPlan.baseTf,
      cloudWorkerUrl,
      scaledLimit,
      fetchFn,
      safeEndTimeMs,
      signal,
    );
    return {
      source: baseRes.source,
      candles: resampleMobileCandles(baseRes.candles, timeframe, entry).slice(-limit),
    };
  }

  // 0. Option Strike Chart (`NSE_OPT:...`, `FYERS:OPTIONS:...`, & `COINDCX_OPT:...`):
  //    Fetch real FYERS option contract OHLC bars directly when available, falling back to real underlying bars + BS derivation.
  const parsedOptId = parseMobileOptionInstrumentId(entry.id);
  if (entry.productType === 'OPTIONS' || parsedOptId) {
    const meta = entry.optionMeta;
    const directFyersContractSym = resolveDirectFyersOptionContractSymbol(entry);
    const parsedFromSym =
      !meta && !parsedOptId
        ? parseOptionContract(directFyersContractSym || entry.symbol || entry.id)
        : null;
    const optProvider: 'NSE' | 'COINDCX' =
      meta?.provider ||
      parsedOptId?.provider ||
      (entry.category === 'CRYPTO' || entry.provider.startsWith('COINDCX') ? 'COINDCX' : 'NSE');
    const isCoinDcxOpt = optProvider === 'COINDCX';
    const underlying =
      meta?.underlying ||
      parsedOptId?.underlying ||
      parsedFromSym?.underlying ||
      (isCoinDcxOpt ? 'BTC' : 'NIFTY');
    const expiry = meta?.expiry || parsedOptId?.expiry || '';
    const strike = meta?.strike || parsedOptId?.strike || parsedFromSym?.strike || 0;
    const side: 'CALL' | 'PUT' = meta?.side || parsedOptId?.side || parsedFromSym?.optionType || 'CALL';
    const expToken = (expiry || 'NEAR').replace(/-/g, '').toUpperCase();
    const strikeToken = Math.abs(strike - Math.round(strike)) < 1e-6 ? String(Math.round(strike)) : String(strike);
    // Hyphenated format parsed cleanly by parseOptionContract (supports both NSE & CoinDCX + decimal strikes)
    const canonicalOptSym = directFyersContractSym || `${underlying}-${expToken}-${strikeToken}-${side === 'CALL' ? 'C' : 'P'}`;
    const cleanWorkerOpt = cloudWorkerUrl.trim().replace(/\/+$/, '');
    const underlyingQuerySym = isCoinDcxOpt
      ? `${underlying.replace(/USDT$/i, '')}USDT`
      : underlying === 'NIFTY'
        ? 'NIFTY 50'
        : underlying === 'BANKNIFTY'
          ? 'BANKNIFTY'
          : underlying;

    let underlyingBars: Array<{ openTimeMs: number; open: number; high: number; low: number; close: number; volume: number }> = [];
    let liveLtp = meta?.ltp && meta.ltp > 0 ? meta.ltp : undefined;
    let liveIv = meta?.iv && meta.iv > 0 ? meta.iv : undefined;

    // Priority 1 for NSE Option Strikes: Fetch genuine exchange OHLC candles directly from User's connected Indian Broker
    if (!isCoinDcxOpt && cleanWorkerOpt && directFyersContractSym) {
      try {
        const optTok =
          (await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => null)) ||
          sharedCloudSyncClient.getState().token;
        const optHeaders: Record<string, string> = optTok
          ? { Accept: 'application/json', Authorization: `Bearer ${optTok}` }
          : { Accept: 'application/json' };
        const fQs = new URLSearchParams({
          provider: 'FYERS',
          symbol: directFyersContractSym,
          timeframe,
          limit: String(Math.min(limit, 400)),
          align: 'mobile',
        });
        if (safeEndTimeMs) fQs.set('endTimeMs', String(safeEndTimeMs));
        const fRes = await fetchWithTimeout(
          (i, init) => fetchFn(i, { ...init, headers: { ...optHeaders, ...(init?.headers as Record<string, string> | undefined) } }),
          `${cleanWorkerOpt}/api/market/candles?${fQs.toString()}`,
          9_500,
          signal,
        );
        if (fRes.ok) {
          const fJson = (await fRes.json()) as {
            ok?: boolean;
            candles?: Array<{
              openTimeMs: number;
              open: number;
              high: number;
              low: number;
              close: number;
              volume: number;
              isComplete?: boolean;
            }>;
          };
          if (fJson.ok && Array.isArray(fJson.candles) && fJson.candles.length >= 3) {
            const realOptCandles: CanonicalCandle[] = fJson.candles.map((c) => ({
              instrumentId: entry.id,
              symbol: entry.symbol,
              provider: entry.provider,
              productType: 'OPTIONS',
              timeframe,
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              isComplete: c.isComplete !== false,
              source: 'fyers_option_live',
              ingestedAt: nowIso,
            }));
            return {
              source: 'cloudflare_proxy',
              candles: sanitizeAndAlignMobileCandles(realOptCandles, entry, timeframe),
            };
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        // Fall through cleanly to underlying + Black-Scholes derived candles
      }
    }

    if (cleanWorkerOpt) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const authTok =
        (await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => null)) ||
        sharedCloudSyncClient.getState().token;
      const authHeaders: Record<string, string> = authTok
        ? { Accept: 'application/json', Authorization: `Bearer ${authTok}` }
        : { Accept: 'application/json' };
      const uQs = new URLSearchParams({
        provider: isCoinDcxOpt ? 'BINANCE_SPOT' : 'FYERS',
        symbol: underlyingQuerySym,
        timeframe,
        limit: String(Math.min(limit, 300)),
        align: 'mobile',
      });
      if (safeEndTimeMs) uQs.set('endTimeMs', String(safeEndTimeMs));

      try {
        const uRes = await fetchWithTimeout(
          (i, init) => fetchFn(i, { ...init, headers: { ...authHeaders, ...(init?.headers as Record<string, string> | undefined) } }),
          `${cleanWorkerOpt}/api/market/candles?${uQs.toString()}`,
          10_000,
          signal,
        );
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (uRes.ok) {
          const uJson = (await uRes.json()) as {
            ok?: boolean;
            candles?: Array<{ openTimeMs: number; open: number; high: number; low: number; close: number; volume: number }>;
          };
          if (uJson.ok && Array.isArray(uJson.candles) && uJson.candles.length > 0) {
            underlyingBars = uJson.candles;
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    // Strict BYO Compliance: never fabricate synthetic option candles outside Simulation Mode
    if (underlyingBars.length === 0) {
      return { source: 'cloudflare_proxy', candles: [] };
    }

    const derived = generateOptionCandles({
      symbol: canonicalOptSym,
      timeframe,
      limit: Math.min(limit, 300),
      basePrice: safeEndTimeMs ? undefined : liveLtp,
      iv: liveIv,
      strikeOverride: strike > 0 ? strike : undefined,
      optionTypeOverride: side,
      expiryMsOverride: meta?.expiryMs,
      skipLiveAnchor: Boolean(safeEndTimeMs),
      underlyingCandles: underlyingBars,
    });

    const mappedOptionCandles: CanonicalCandle[] = derived.map((c) => ({
      instrumentId: entry.id,
      symbol: entry.symbol,
      provider: entry.provider,
      productType: 'OPTIONS',
      timeframe,
      openTimeMs: c.openTimeMs,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      isComplete: c.isComplete,
      source: isCoinDcxOpt ? 'coindcx_option_derived' : 'nse_option_derived',
      ingestedAt: nowIso,
    }));

    return {
      source: 'cloudflare_proxy',
      candles: mappedOptionCandles,
    };
  }

  // 1. Authenticated personal broker OHLC fetch via Cloudflare Worker (MT5 / cTrader / Indian / Binance BYO).
  //    Strict BYO-Broker Mode: auto-refreshes expired 1h JWTs and retries once on HTTP 401.
  const cleanWorker = cloudWorkerUrl.trim().replace(/\/+$/, '');
  const csInitial = sharedCloudSyncClient.getState();
  let cloudTok = String(
    (csInitial.refreshToken
      ? await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => null)
      : csInitial.token) ||
      csInitial.token ||
      '',
  ).trim();
  let workerErrorDetail = '';
  let directBrokerError = '';
  if (cleanWorker && cloudTok) {
    try {
      const qs = new URLSearchParams({
        provider: entry.provider,
        symbol: entry.symbol,
        timeframe,
        limit: String(limit),
        align: 'mobile',
      });
      if (safeEndTimeMs) {
        qs.set('endTimeMs', String(safeEndTimeMs));
      }
      if (entry.providerPair && (entry.provider === 'COINDCX_SPOT' || entry.provider === 'COINDCX_FUTURES')) {
        qs.set('pair', entry.providerPair);
      }
      const runCandleFetch = (bearer: string) =>
        fetchWithTimeout(
          (input, init) =>
            fetchFn(input, {
              ...init,
              headers: {
                ...(init?.headers as Record<string, string> | undefined),
                Authorization: `Bearer ${bearer}`,
              },
            }),
          `${cleanWorker}/api/market/candles?${qs.toString()}`,
          10_000,
          signal,
        );
      let res = await runCandleFetch(cloudTok);
      let errJson401: { code?: string; error?: string } | null = null;
      if (res.status === 401 && sharedCloudSyncClient.getState().refreshToken) {
        errJson401 = (await res.clone().json().catch(() => null)) as { code?: string; error?: string } | null;
        // Skip TradingIceberg JWT refresh if the 401 is a broker daily session expiry (`AUTH_EXPIRED`)
        if (errJson401?.code !== 'AUTH_EXPIRED') {
          const refreshed = await sharedCloudSyncClient.refreshSession().catch(() => null);
          if (refreshed && refreshed !== cloudTok) {
            cloudTok = refreshed;
            res = await runCandleFetch(cloudTok);
            errJson401 = null;
          }
        }
      }
      if (res.ok) {
        const json = (await res.json()) as {
          ok?: boolean;
          error?: string;
          source?: string;
          candles?: Array<{
            openTimeMs: number;
            open: number;
            high: number;
            low: number;
            close: number;
            volume: number;
            buyVolume?: number;
            sellVolume?: number;
            isComplete?: boolean;
          }>;
        };
        if (json.ok && Array.isArray(json.candles) && json.candles.length > 0) {
          const normalizedSource =
            typeof json.source === 'string' && json.source.startsWith('personal_broker:')
              ? `cloud_broker_${json.source.slice('personal_broker:'.length)}`
              : 'cloudflare_edge';
          const mappedCandles: CanonicalCandle[] = json.candles.map((c) => {
            const hasSplit =
              typeof c.buyVolume === 'number' &&
              typeof c.sellVolume === 'number' &&
              Number.isFinite(c.buyVolume) &&
              Number.isFinite(c.sellVolume) &&
              c.buyVolume >= 0 &&
              c.sellVolume >= 0;
            return {
              instrumentId: entry.id,
              symbol: entry.symbol,
              provider: entry.provider,
              productType: entry.productType,
              timeframe,
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              ...(hasSplit ? { buyVolume: c.buyVolume, sellVolume: c.sellVolume } : {}),
              isComplete: c.isComplete !== false,
              source: normalizedSource,
              ingestedAt: nowIso,
            };
          });
          const workerCandles = sanitizeAndAlignMobileCandles(mappedCandles, entry, timeframe);
          const hasMismatched1sSpacing =
            timeframe === '1s' &&
            workerCandles.length >= 2 &&
            workerCandles[workerCandles.length - 1].openTimeMs -
              workerCandles[workerCandles.length - 2].openTimeMs >=
              30_000;
          if (!hasMismatched1sSpacing) {
            return {
              source: 'cloudflare_proxy',
              candles: workerCandles,
            };
          }
        }
        workerErrorDetail = json.error ? ` (${json.error})` : ' (empty candles)';
      } else {
        const errJson =
          errJson401 ??
          ((await res.json().catch(() => null)) as { code?: string; error?: string } | null);
        if (
          errJson?.error &&
          errJson.code !== 'BYO_BROKER_REQUIRED' &&
          errJson.code !== 'BYO_RETIRED' &&
          res.status !== 403
        ) {
          directBrokerError = errJson.error;
        } else {
          workerErrorDetail = errJson?.error
            ? ` (${errJson.error})`
            : ` (HTTP ${res.status})`;
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      workerErrorDetail = err instanceof Error ? ` (${err.message})` : '';
    }
  }

  // 2. Graceful 1s seed fallback from user's own authenticated 1m broker bars when native 1s history is absent
  if (timeframe === '1s') {
    try {
      const minuteLimit = Math.max(15, Math.min(60, Math.ceil(limit / 60) + 4));
      const minRes = await fetchMobileOhlcCandles(
        entry,
        '1m',
        cloudWorkerUrl,
        minuteLimit,
        fetchFn,
        safeEndTimeMs,
        signal,
      );
      if (minRes.candles.length > 0) {
        return {
          source: minRes.source,
          candles: expandMinuteCandlesToOneSecondSeed(minRes.candles, entry, limit),
        };
      }
    } catch {
      // Fall through cleanly
    }
  }

  if (directBrokerError) {
    throw new Error(directBrokerError);
  }
  throw new Error(`${BYO_BROKER_REQUIRED_MESSAGE}${workerErrorDetail}`);
}

export interface WatchlistQuoteItem {
  price: number;
  bid?: number | null;
  ask?: number | null;
  changePct: number | null;
  volume?: number;
  open?: number;
  high?: number;
  low?: number;
}

function isForexWeekendClosedUtc(tsMs: number): boolean {
  return isForexWeekendClosedUtcForAlign(tsMs);
}

const MAX_FAILED_QUOTE_CACHE = 250;
const unsupportedQuoteFailUntilMs = new Map<string, number>();
const recentQuoteFetchedAtMs = new Map<string, number>();

function markQuoteFailedTemporarily(instrumentId: string, ttlMs = 60_000): void {
  const now = Date.now();
  unsupportedQuoteFailUntilMs.set(instrumentId, now + ttlMs);
  if (unsupportedQuoteFailUntilMs.size > MAX_FAILED_QUOTE_CACHE) {
    for (const [k, until] of unsupportedQuoteFailUntilMs.entries()) {
      if (until <= now || unsupportedQuoteFailUntilMs.size > MAX_FAILED_QUOTE_CACHE) {
        unsupportedQuoteFailUntilMs.delete(k);
        if (unsupportedQuoteFailUntilMs.size <= MAX_FAILED_QUOTE_CACHE) break;
      }
    }
  }
}

export function clearFailedQuoteCache(): void {
  unsupportedQuoteFailUntilMs.clear();
  recentQuoteFetchedAtMs.clear();
}

export function getFailedQuoteCacheSize(): number {
  return unsupportedQuoteFailUntilMs.size;
}

export interface FetchWatchlistLiveQuotesOptions {
  visibleEntryIds?: readonly string[];
  scopes?: ReadonlyArray<'CRYPTO' | 'FOREX' | 'NSE'>;
  authToken?: string | null;
  existingQuotes?: Readonly<Record<string, WatchlistQuoteItem>>;
}

/**
 * Lightweight batch quote fetcher for the Web Watchlist Dock:
 *  - Fetches Binance Spot 24h tickers in 1 single HTTP request (with Cloudflare fallback on ISP throttle)
 *  - Fetches Binance USD-M Futures 24h tickers from fapi.binance.com (never stamps Spot prices on Perps!)
 *  - Fetches visible Forex/Metals quotes via Cloudflare Worker Edge Proxy (preserving L1 bid/ask)
 */
export async function fetchWatchlistLiveQuotes(
  entries: readonly MobileSymbolEntry[],
  cloudWorkerUrl: string,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response> = (i, init) => fetch(i, init),
  options?: FetchWatchlistLiveQuotesOptions,
): Promise<Record<string, WatchlistQuoteItem>> {
  const out: Record<string, WatchlistQuoteItem> = {};
  // Zero-network Synthetic Simulation Mode: hydrate Watchlist rows locally with 0 external requests
  if (isSimulationModeActive()) {
    const visibleSet = options?.visibleEntryIds ? new Set(options.visibleEntryIds) : null;
    const targets = visibleSet ? entries.filter((e) => visibleSet.has(e.id)) : entries.slice(0, 60);
    for (const e of targets) {
      const q = sharedSimulationFeedEngine.getSyntheticQuote(e.id, e.symbol);
      out[e.id] = {
        price: q.lastPrice,
        bid: q.bidPrice ?? null,
        ask: q.askPrice ?? null,
        changePct: q.changePercent,
      };
    }
    return out;
  }
  const cleanWorker = cloudWorkerUrl.trim().replace(/\/+$/, '');
  const allowedScopes = options?.scopes && options.scopes.length > 0 ? new Set(options.scopes) : null;
  let cleanAuthToken =
    typeof options?.authToken === 'string' && options.authToken.trim()
      ? options.authToken.trim()
      : String(
          (sharedCloudSyncClient.getState().refreshToken
            ? await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => null)
            : sharedCloudSyncClient.getState().token) ||
            sharedCloudSyncClient.getState().token ||
            '',
        ).trim();

  // Strict BYO-Broker Mode: require authenticated user session & connected personal broker.
  // All direct public Binance /ticker/24hr and unauthenticated Worker bulk scrapes are removed.
  if (!cleanWorker || !cleanAuthToken) {
    return out;
  }

  const fetchAuthedWithRetry = async (url: string, timeoutMs: number): Promise<Response> => {
    const run = (bearer: string) =>
      fetchWithTimeout(
        (i, init) =>
          fetchFn(i, {
            ...init,
            headers: { Accept: 'application/json', Authorization: `Bearer ${bearer}` },
          }),
        url,
        timeoutMs,
      );
    let r = await run(cleanAuthToken);
    if (r.status === 401 && !options?.authToken && sharedCloudSyncClient.getState().refreshToken) {
      const refreshed = await sharedCloudSyncClient.refreshSession().catch(() => null);
      if (refreshed && refreshed !== cleanAuthToken) {
        cleanAuthToken = refreshed;
        r = await run(cleanAuthToken);
      }
    }
    return r;
  };

  // 1a. Authenticated personal Indian broker bulk NSE quotes (strictly when user linked an Indian broker)
  const visibleSetEarly = options?.visibleEntryIds ? new Set(options.visibleEntryIds) : null;
  const nseEntries = entries.filter((e) => e.provider === 'FYERS' || e.provider === 'NSE');
  const wantNse =
    (!allowedScopes || allowedScopes.has('NSE')) &&
    isFamilyAuthorizedForData('INDIAN') &&
    nseEntries.length > 0;
  if (wantNse) {
    try {
      const visibleNse = visibleSetEarly
        ? nseEntries.filter((e) => visibleSetEarly.has(e.id))
        : [];
      const nseTargetPool = (visibleNse.length > 0 ? visibleNse : nseEntries).slice(0, 48);
      const nseSymbolsParam = nseTargetPool.map((e) => e.id).join(',');
      const nseTickersUrl = nseSymbolsParam
        ? `${cleanWorker}/api/market/tickers?scope=NSE&symbols=${encodeURIComponent(nseSymbolsParam)}`
        : `${cleanWorker}/api/market/tickers?scope=NSE`;
      const res = await fetchAuthedWithRetry(nseTickersUrl, 6_000);
      if (res.ok) {
        const json = (await res.json()) as {
          ok?: boolean;
          tickers?: Record<string, [number, number | null]>;
        };
        if (json?.ok && json.tickers) {
          for (const e of nseEntries) {
            const altBankId =
              e.id === 'FYERS:INDEX:NIFTYBANK'
                ? 'FYERS:INDEX:BANKNIFTY'
                : e.id === 'FYERS:INDEX:BANKNIFTY'
                  ? 'FYERS:INDEX:NIFTYBANK'
                  : '';
            const hit =
              json.tickers[e.id] ??
              (altBankId ? json.tickers[altBankId] : undefined) ??
              json.tickers[`${e.provider}:${e.symbol}`];
            if (hit && Number.isFinite(hit[0]) && hit[0] > 0) {
              out[e.id] = {
                price: hit[0],
                bid: null,
                ask: null,
                changePct: typeof hit[1] === 'number' && Number.isFinite(hit[1]) ? hit[1] : null,
              };
            }
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // 1b. Authenticated personal Binance Read-Only API bulk watchlist quotes (eliminates 4-symbol starvation)
  const binanceEntries = entries.filter(
    (e) => e.provider === 'BINANCE_SPOT' || e.provider === 'BINANCE_FUTURES',
  );
  if (
    (!allowedScopes || allowedScopes.has('CRYPTO')) &&
    isFamilyAuthorizedForData('BINANCE') &&
    binanceEntries.length > 0
  ) {
    try {
      const reqSyms = Array.from(new Set(binanceEntries.map((e) => e.symbol.toUpperCase()))).slice(0, 40);
      const res = await fetchAuthedWithRetry(
        `${cleanWorker}/api/market/tickers?scope=BINANCE&symbols=${encodeURIComponent(reqSyms.join(','))}`,
        6_000,
      );
      if (res.ok) {
        const json = (await res.json()) as {
          ok?: boolean;
          tickers?: Record<
            string,
            { price?: number; bid?: number | null; ask?: number | null; changePercent?: number | null }
          >;
        };
        if (json?.ok && json.tickers) {
          for (const e of binanceEntries) {
            const hit = json.tickers[e.symbol.toUpperCase()];
            if (hit && typeof hit.price === 'number' && Number.isFinite(hit.price) && hit.price > 0) {
              out[e.id] = {
                price: hit.price,
                bid: typeof hit.bid === 'number' ? hit.bid : null,
                ask: typeof hit.ask === 'number' ? hit.ask : null,
                changePct: typeof hit.changePercent === 'number' && Number.isFinite(hit.changePercent) ? hit.changePercent : null,
              };
            }
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // 1c. Authenticated personal Exness Direct API bulk watchlist quotes
  // Yield completely while an active chart candle load is in-flight so TF switching gets 100% of
  // Exness AP rate-limit headroom, and skip symbols already refreshed within the last 60s (e.g. via WS ticks).
  const visibleSet = options?.visibleEntryIds ? new Set(options.visibleEntryIds) : null;
  const existingQuotes = options?.existingQuotes ?? null;
  const nowMs = Date.now();
  const exnessBusyWithChart = isExnessHistoryLoadActive();
  const exnessEntries = exnessBusyWithChart
    ? []
    : entries.filter(
        (e) =>
          e.provider === 'EXNESS_API' &&
          (!visibleSet || visibleSet.has(e.id)) &&
          isInstrumentAuthorizedForData(e.id, e.symbol, e.provider) &&
          (unsupportedQuoteFailUntilMs.get(e.id) ?? 0) <= nowMs &&
          (!existingQuotes?.[e.id]?.price ||
            nowMs - (recentQuoteFetchedAtMs.get(e.id) ?? 0) >= 60_000),
      );
  if ((!allowedScopes || allowedScopes.has('FOREX')) && exnessEntries.length > 0) {
    // Prioritize unquoted visible symbols FIRST so GBPUSD, USDJPY, GBPJPY, etc. never starve behind the top 4!
    const prioritizedExness = [...exnessEntries].sort((a, b) => {
      const aHas = Boolean(existingQuotes?.[a.id]?.price);
      const bHas = Boolean(existingQuotes?.[b.id]?.price);
      if (aHas !== bHas) return aHas ? 1 : -1;
      return (recentQuoteFetchedAtMs.get(a.id) ?? 0) - (recentQuoteFetchedAtMs.get(b.id) ?? 0);
    });
    const batchEntries = prioritizedExness.slice(0, 6);
    try {
      const reqSyms = Array.from(new Set(batchEntries.map((e) => e.symbol.toUpperCase())));
      const res = await fetchAuthedWithRetry(
        `${cleanWorker}/api/market/tickers?scope=EXNESS&symbols=${encodeURIComponent(reqSyms.join(','))}`,
        8_000,
      );
      if (res.ok) {
        const json = (await res.json()) as {
          ok?: boolean;
          tickers?: Record<
            string,
            {
              price?: number;
              bid?: number | null;
              ask?: number | null;
              open?: number | null;
              high?: number | null;
              low?: number | null;
              changePercent?: number | null;
            }
          >;
        };
        if (json?.ok && json.tickers) {
          const stamp = Date.now();
          for (const e of batchEntries) {
            const hit = json.tickers[e.symbol.toUpperCase()];
            if (hit && typeof hit.price === 'number' && Number.isFinite(hit.price) && hit.price > 0) {
              out[e.id] = {
                price: hit.price,
                bid: typeof hit.bid === 'number' && Number.isFinite(hit.bid) ? hit.bid : null,
                ask: typeof hit.ask === 'number' && Number.isFinite(hit.ask) ? hit.ask : null,
                open: typeof hit.open === 'number' && Number.isFinite(hit.open) ? hit.open : undefined,
                high: typeof hit.high === 'number' && Number.isFinite(hit.high) ? hit.high : undefined,
                low: typeof hit.low === 'number' && Number.isFinite(hit.low) ? hit.low : undefined,
                changePct:
                  typeof hit.changePercent === 'number' && Number.isFinite(hit.changePercent)
                    ? hit.changePercent
                    : existingQuotes?.[e.id]?.changePct ?? null,
              };
              recentQuoteFetchedAtMs.set(e.id, stamp);
            }
          }
        }
      }
    } catch {
      // Non-fatal: falls through to staggered individual quote lookup below
    }
  }

  // 2. Individual personal-broker quote lookup for visible authorized entries
  // Prioritizes unquoted rows FIRST (up to 12 in 3 gentle staggered waves of 4) so every visible row gets quotes!
  const missingCandidates = visibleSet
    ? entries
        .filter((e) => {
          if (!visibleSet.has(e.id) || out[e.id]) return false;
          if (e.provider === 'EXNESS_API' && (exnessBusyWithChart || Boolean(existingQuotes?.[e.id]?.price))) {
            return false;
          }
          if (!isInstrumentAuthorizedForData(e.id, e.symbol, e.provider)) return false;
          const blockedUntil = unsupportedQuoteFailUntilMs.get(e.id) ?? 0;
          return blockedUntil <= nowMs;
        })
        .sort((a, b) => {
          const aHas = Boolean(existingQuotes?.[a.id]?.price);
          const bHas = Boolean(existingQuotes?.[b.id]?.price);
          if (aHas !== bHas) return aHas ? 1 : -1;
          return (recentQuoteFetchedAtMs.get(a.id) ?? 0) - (recentQuoteFetchedAtMs.get(b.id) ?? 0);
        })
    : [];
  const hasUnquoted = missingCandidates.some((e) => !existingQuotes?.[e.id]?.price);
  const stillMissing = missingCandidates.slice(0, hasUnquoted ? 12 : 4);
  if (stillMissing.length > 0) {
    let hitRateLimit = false;
    for (let i = 0; i < stillMissing.length; i += 4) {
      if (hitRateLimit) break;
      if (i > 0) {
        await new Promise<void>((r) => setTimeout(r, 90));
      }
      const wave = stillMissing.slice(i, i + 4);
      await Promise.allSettled(
        wave.map(async (e) => {
          try {
            const pairQ =
              e.providerPair && (e.provider === 'COINDCX_SPOT' || e.provider === 'COINDCX_FUTURES')
                ? `&pair=${encodeURIComponent(e.providerPair)}`
                : '';
            const qHeaders: Record<string, string> = {
              Accept: 'application/json',
              Authorization: `Bearer ${cleanAuthToken}`,
            };
            const res = await fetchWithTimeout(
              (iUrl, init) => fetchFn(iUrl, { ...init, headers: qHeaders }),
              `${cleanWorker}/api/market/quote?provider=${encodeURIComponent(e.provider)}&symbol=${encodeURIComponent(e.symbol)}${pairQ}`,
              4_500,
            );
            if (res.status === 429) {
              hitRateLimit = true;
              return;
            }
            if (!res.ok) {
              markQuoteFailedTemporarily(e.id, 60_000);
              return;
            }
            const q = (await res.json()) as {
              ok?: boolean;
              price?: number;
              bid?: number | null;
              ask?: number | null;
              open?: number | null;
              high?: number | null;
              low?: number | null;
              changePercent?: number | null;
            };
            if (q.ok && typeof q.price === 'number' && Number.isFinite(q.price) && q.price > 0) {
              const prevQ = existingQuotes?.[e.id];
              const derivedPct =
                typeof q.changePercent === 'number' && Number.isFinite(q.changePercent)
                  ? q.changePercent
                  : typeof q.open === 'number' && Number.isFinite(q.open) && q.open > 0
                    ? Number((((q.price - q.open) / q.open) * 100).toFixed(2))
                    : prevQ?.changePct ?? null;
              out[e.id] = {
                price: q.price,
                bid: typeof q.bid === 'number' && Number.isFinite(q.bid) && q.bid > 0 ? q.bid : null,
                ask: typeof q.ask === 'number' && Number.isFinite(q.ask) && q.ask > 0 ? q.ask : null,
                open: typeof q.open === 'number' && Number.isFinite(q.open) && q.open > 0 ? q.open : prevQ?.open,
                high: typeof q.high === 'number' && Number.isFinite(q.high) && q.high > 0 ? q.high : prevQ?.high,
                low: typeof q.low === 'number' && Number.isFinite(q.low) && q.low > 0 ? q.low : prevQ?.low,
                changePct: derivedPct,
              };
              recentQuoteFetchedAtMs.set(e.id, Date.now());
            } else {
              markQuoteFailedTemporarily(e.id, 60_000);
            }
          } catch {
            markQuoteFailedTemporarily(e.id, 30_000);
          }
        }),
      );
    }
  }
  return out;
}

export interface MobileLiveStreamCallbacks {
  authToken?: string | null;
  /** Dynamic getter so live pollers always use rotated JWTs without reconnecting */
  getAuthToken?: () => string | null;
  onQuoteTick?: (quote: {
    price: number;
    bid: number | null;
    ask: number | null;
    updatedAtMs: number;
  }) => void;
  /** Real-time trade/tick callback used by Tick Charts (1T, 10T, 100T, 1000T) on Web & Desktop */
  onTradeTick?: (trade: {
    price: number;
    qty: number;
    timestampMs: number;
    side: 'BUY' | 'SELL' | 'UNKNOWN';
    source: string;
  }) => void;
  onStateChange?: (state: 'CONNECTED' | 'RECONNECTING', transport: 'WEBSOCKET' | 'REST_FALLBACK') => void;
  /** Fired when a live tick arrives across an open-market multi-bar gap (e.g. after background sleep) so the chart can silently backfill contiguous bars instead of stitching a hole. */
  onGapDetected?: () => void;
}

type WsKind = 'binance_vision_spot' | 'binance_futures' | 'coindcx_ws';

function inferCoinDcxChannelPair(symbol: string, explicitPair?: string): string {
  if (explicitPair && explicitPair.trim()) return explicitPair.trim();
  const s = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.endsWith('INR') && s.length > 3) return `I-${s.slice(0, -3)}_INR`;
  if (s.endsWith('USDT') && s.length > 4) return `B-${s.slice(0, -4)}_USDT`;
  if (s.endsWith('BTC') && s.length > 3) return `B-${s.slice(0, -3)}_BTC`;
  return `B-${s}_USDT`;
}

/**
 * Opens an ultra-fast, self-healing real-time tick stream:
 *  - Crypto Spot / Futures / CoinDCX / BTCUSD / ETHUSD: Direct Port-443 Trade-by-Trade Push WebSockets
 *    (`data-stream.binance.vision` @aggTrade, `stream.coindcx.com` new-trade, `stream.bybit.com` publicTrade,
 *    `ws.okx.com` trades) delivering 10-50 real ticks/sec with automatic failover.
 *  - Forex / Metals / NSE: Cloudflare Edge Server-Sent Events (`/api/market/stream`) pushing real Swissquote BBO
 *    ticks every ~400ms (with uncached `/api/market/quote?live=1` fallback).
 */
export function subscribeMobileLiveCandle(
  entry: MobileSymbolEntry,
  timeframe: Timeframe,
  cloudWorkerUrl: string,
  getLatestCandle: () => CanonicalCandle | null,
  onCandleUpdate: (candle: CanonicalCandle) => void,
  callbacks?: MobileLiveStreamCallbacks,
): () => void {
  // Strict BYO-Broker Mode: refuse to open ANY public WebSocket, SSE, or unauthenticated poller.
  if (!isInstrumentAuthorizedForData(entry.id, entry.symbol, entry.provider)) {
    return () => {};
  }
  let closed = false;
  const cleanWorker = cloudWorkerUrl.trim().replace(/\/+$/, '');
  const symUpper = entry.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isCryptoCfd = entry.provider === 'EXNESS_API' && CRYPTO_247_SYMBOLS.has(symUpper);
  const isForex = entry.provider === 'EXNESS_API' && !isCryptoCfd;
  const isDukascopyTickCommodity = isForex && (symUpper === 'USOIL' || symUpper === 'UKOIL');
  const isNse = entry.provider === 'FYERS' || entry.provider === 'NSE';

  let appIsActive = typeof document === 'undefined' ? true : !document.hidden;

  // Apply an individual real-time trade or quote tick onto the active candle immediately
  const applyLivePriceTick = (
    price: number,
    qty: number,
    tsMs: number,
    bid: number | null,
    ask: number | null,
    source: string,
    highOverride?: number,
    lowOverride?: number,
    aggressorSide?: 'buy' | 'sell' | null,
  ) => {
    if (closed || !Number.isFinite(price) || price <= 0) return;
    const safeTs = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
    callbacks?.onQuoteTick?.({
      price,
      bid: typeof bid === 'number' && Number.isFinite(bid) && bid > 0 ? bid : null,
      ask: typeof ask === 'number' && Number.isFinite(ask) && ask > 0 ? ask : null,
      updatedAtMs: safeTs,
    });
    callbacks?.onTradeTick?.({
      price,
      qty: Number.isFinite(qty) && qty > 0 ? qty : 1,
      timestampMs: safeTs,
      side: aggressorSide === 'buy' ? 'BUY' : aggressorSide === 'sell' ? 'SELL' : 'UNKNOWN',
      source,
    });
    const prev = getLatestCandle();
    if (!prev || prev.instrumentId !== entry.id || prev.timeframe !== timeframe) return;
    if (!isMobileLiveTickPlausible(prev.close, price, entry)) return;

    const alignedPrevOpen = alignMobileCandleBucketOpenMs(prev.openTimeMs, timeframe, entry);
    const prevCloseBoundary = getMobileCandleCloseTimeMs(alignedPrevOpen, timeframe, entry);
    const nextAlignedOpen = alignMobileCandleBucketOpenMs(safeTs, timeframe, entry);
    const bucketOpen =
      nextAlignedOpen <= alignedPrevOpen || (safeTs < prevCloseBoundary && alignedPrevOpen <= prev.openTimeMs)
        ? alignedPrevOpen
        : nextAlignedOpen;
    const incVol = Number.isFinite(qty) && qty > 0 ? qty : 0;
    const batchHigh = typeof highOverride === 'number' && Number.isFinite(highOverride) && highOverride > 0 ? highOverride : price;
    const batchLow = typeof lowOverride === 'number' && Number.isFinite(lowOverride) && lowOverride > 0 ? lowOverride : price;
    if (bucketOpen > alignedPrevOpen) {
      const tfMs = timeframeToMs(timeframe);
      const jumpMs = bucketOpen - alignedPrevOpen;
      const isContiguousRollover =
        bucketOpen <= prevCloseBoundary + Math.max(tfMs * 0.5, 60_000);
      // Detect unexpected multi-bar gap on active sessions (e.g., app resumed after sleep)
      const isMultiBarOpenGap =
        !isContiguousRollover &&
        tfMs < 86_400_000 &&
        ((!isForex && !isNse && jumpMs > tfMs * 2) ||
          (isForex && jumpMs > Math.max(tfMs * 3, 4 * 3_600_000) && jumpMs < 30 * 3_600_000) ||
          (isNse &&
            Math.floor((alignedPrevOpen + 19_800_000) / 86_400_000) ===
              Math.floor((bucketOpen + 19_800_000) / 86_400_000) &&
            jumpMs > tfMs * 2));
      if (isMultiBarOpenGap && callbacks?.onGapDetected) {
        callbacks.onGapDetected();
        return;
      }
      // For contiguous intra-session candle rollovers, chain new bar open = prev.close (eliminates tick-delay open gaps!)
      const nextOpen = isContiguousRollover && prev.close > 0 ? prev.close : price;
      const newBarSplit =
        aggressorSide === 'buy'
          ? { buyVolume: incVol, sellVolume: 0 }
          : aggressorSide === 'sell'
            ? { buyVolume: 0, sellVolume: incVol }
            : { buyVolume: undefined, sellVolume: undefined };
      onCandleUpdate({
        ...prev,
        ...newBarSplit,
        instrumentId: entry.id,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: entry.productType,
        timeframe,
        openTimeMs: bucketOpen,
        open: nextOpen,
        high: Math.max(nextOpen, price, batchHigh),
        low: Math.min(nextOpen, price, batchLow),
        close: price,
        volume: incVol > 0 ? incVol : 1,
        isComplete: false,
        source,
        ingestedAt: new Date(safeTs).toISOString(),
      });
    } else {
      const prevBuy = typeof prev.buyVolume === 'number' && Number.isFinite(prev.buyVolume) ? prev.buyVolume : undefined;
      const prevSell = typeof prev.sellVolume === 'number' && Number.isFinite(prev.sellVolume) ? prev.sellVolume : undefined;
      const sameBarSplit =
        aggressorSide && incVol > 0
          ? {
              buyVolume: (prevBuy ?? 0) + (aggressorSide === 'buy' ? incVol : 0),
              sellVolume: (prevSell ?? 0) + (aggressorSide === 'sell' ? incVol : 0),
            }
          : {};
      onCandleUpdate({
        ...prev,
        ...sameBarSplit,
        instrumentId: entry.id,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: entry.productType,
        timeframe,
        openTimeMs: alignedPrevOpen,
        high: Math.max(prev.high, price, batchHigh),
        low: Math.min(prev.low, price, batchLow),
        close: price,
        volume: incVol > 0 ? prev.volume + incVol : prev.volume,
        isComplete: false,
        source,
        ingestedAt: new Date(safeTs).toISOString(),
      });
    }
  };

  // 0. Dedicated live WebSocket (Crypto Options via Deribit) + 1.5s live LTP poller for NSE & CoinDCX Option Strike charts
  const parsedOptStream = parseMobileOptionInstrumentId(entry.id);
  if (entry.productType === 'OPTIONS' || parsedOptStream) {
    const optProvider: 'NSE' | 'COINDCX' =
      entry.optionMeta?.provider ||
      parsedOptStream?.provider ||
      (entry.category === 'CRYPTO' || entry.provider.startsWith('COINDCX') ? 'COINDCX' : 'NSE');
    const isCoinDcxOpt = optProvider === 'COINDCX';
    let optPollTimer: number | null = null;
    let optInFlight = false;
    let optAbort: AbortController | null = null;
    let deribitWs: WebSocket | null = null;
    let deribitPingTimer: number | null = null;
    let deribitReconnectTimer: number | null = null;

    const closeDeribitWs = () => {
      if (deribitPingTimer !== null && typeof window !== 'undefined') {
        window.clearInterval(deribitPingTimer);
        deribitPingTimer = null;
      }
      if (deribitReconnectTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(deribitReconnectTimer);
        deribitReconnectTimer = null;
      }
      if (deribitWs) {
        try {
          deribitWs.onopen = null;
          deribitWs.onmessage = null;
          deribitWs.onerror = null;
          deribitWs.onclose = null;
          deribitWs.close();
        } catch {
          // Ignore close errors
        }
        deribitWs = null;
      }
    };

    const connectDeribitWs = () => {
      // Strict BYO-Broker Mode: unauthenticated public Deribit WS permanently retired.
      return;
    };

    const pollOptionLtp = async () => {
      if (closed || !cleanWorker || !appIsActive || optInFlight) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (isCoinDcxOpt || !isNseMarketOpenIst()) return;
      const fyersSym = resolveDirectFyersOptionContractSymbol(entry);
      const rawOptTok = callbacks?.getAuthToken?.() ?? callbacks?.authToken ?? sharedCloudSyncClient.getState().token;
      const optTok = typeof rawOptTok === 'string' ? rawOptTok.trim() : '';
      if (!fyersSym || !optTok) return;
      optInFlight = true;
      const ac = new AbortController();
      optAbort = ac;
      const timeoutId = typeof window !== 'undefined' ? window.setTimeout(() => ac.abort(), 8_000) : null;
      try {
        const qRes = await fetch(
          `${cleanWorker}/api/market/quote?provider=FYERS&symbol=${encodeURIComponent(fyersSym)}&live=1`,
          { headers: { Accept: 'application/json', Authorization: `Bearer ${optTok}` }, signal: ac.signal },
        );
        if (qRes.ok && !closed) {
          const qJson = (await qRes.json()) as {
            ok?: boolean;
            price?: number;
            bid?: number | null;
            ask?: number | null;
            updatedAtMs?: number;
          };
          if (qJson?.ok && typeof qJson.price === 'number' && qJson.price > 0) {
            applyLivePriceTick(
              qJson.price,
              0,
              qJson.updatedAtMs || Date.now(),
              typeof qJson.bid === 'number' ? qJson.bid : null,
              typeof qJson.ask === 'number' ? qJson.ask : null,
              'fyers_option_live',
            );
            callbacks?.onStateChange?.('CONNECTED', 'REST_FALLBACK');
          }
        }
      } catch {
        // non-fatal
      } finally {
        if (timeoutId !== null && typeof window !== 'undefined') window.clearTimeout(timeoutId);
        if (optAbort === ac) optAbort = null;
        optInFlight = false;
      }
    };

    const stopOptionPollTimer = () => {
      if (optPollTimer !== null && typeof window !== 'undefined') {
        window.clearInterval(optPollTimer);
        optPollTimer = null;
      }
    };

    const startOptionPollTimer = () => {
      if (closed || !appIsActive || optPollTimer !== null || typeof window === 'undefined') return;
      optPollTimer = window.setInterval(() => {
        void pollOptionLtp();
      }, 1_500);
    };

    if (appIsActive) {
      if (isCoinDcxOpt) {
        connectDeribitWs();
      }
      void pollOptionLtp();
      startOptionPollTimer();
    }

    const unsubOptState = registerMobileAppStateChange((isActive) => {
      if (closed) return;
      appIsActive = isActive;
      if (isActive) {
        if (isCoinDcxOpt && (!deribitWs || deribitWs.readyState !== WebSocket.OPEN)) {
          connectDeribitWs();
        }
        void pollOptionLtp();
        startOptionPollTimer();
      } else {
        stopOptionPollTimer();
        optAbort?.abort();
        optAbort = null;
        closeDeribitWs();
      }
    });

    return () => {
      closed = true;
      stopOptionPollTimer();
      closeDeribitWs();
      optAbort?.abort();
      optAbort = null;
      unsubOptState();
    };
  }

  // --- Edge Live Fallback / Primary Forex Stream: SSE (/api/market/stream) + Uncached Quote Poller ---
  let pollTimer: number | null = null;
  let sseSource: EventSource | null = null;
  let sseRolloverListener: ((ev: Event) => void) | null = null;
  let sseReconnectTimer: number | null = null;

  const isMarketClosedNow = () => {
    const now = Date.now();
    if (isForex && isForexWeekendClosedUtc(now)) return true;
    if (isNse && !isNseMarketOpenIst(now)) return true;
    return false;
  };

  const pollOnceGuard = () =>
    closed || !appIsActive || (typeof document !== 'undefined' && document.hidden) || (typeof navigator !== 'undefined' && navigator.onLine === false);

  let sessionWakeTimer: number | null = null;
  const stopSessionWakeTimer = () => {
    if (sessionWakeTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(sessionWakeTimer);
      sessionWakeTimer = null;
    }
  };

  let quotePollAbort: AbortController | null = null;
  const stopWorkerQuotePoller = () => {
    if (pollTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (quotePollAbort) {
      try {
        quotePollAbort.abort();
      } catch {
        // ignore
      }
      quotePollAbort = null;
    }
  };

  const stopWorkerSseStream = () => {
    stopSessionWakeTimer();
    if (sseReconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    if (sseSource) {
      try {
        if (sseRolloverListener) {
          sseSource.removeEventListener('rollover', sseRolloverListener);
          sseRolloverListener = null;
        }
        sseSource.onopen = null;
        sseSource.onmessage = null;
        sseSource.onerror = null;
        sseSource.close();
      } catch {
        // Ignore close errors
      }
      sseSource = null;
    }
    sseRolloverListener = null;
  };

  const startWorkerQuotePoller = () => {
    if (closed || !appIsActive || !cleanWorker || pollTimer !== null || typeof window === 'undefined') return;
    if (entry.provider === 'DERIBIT') return;
    let inFlight = false;
    let nextAllowedPollMs = 0;
    let consecutiveErrors = 0;
    const pollOnce = async () => {
      if (pollOnceGuard() || inFlight) return;
      if (Date.now() < nextAllowedPollMs) return;
      if (isMarketClosedNow()) return;
      inFlight = true;
      try {
        const pairQ =
          entry.providerPair && (entry.provider === 'COINDCX_SPOT' || entry.provider === 'COINDCX_FUTURES')
            ? `&pair=${encodeURIComponent(entry.providerPair)}`
            : '';
        const qHeaders: Record<string, string> = { Accept: 'application/json' };
        let rawLiveTok =
          callbacks?.getAuthToken?.() ?? callbacks?.authToken ?? sharedCloudSyncClient.getState().token;
        let cleanLiveTok = typeof rawLiveTok === 'string' ? rawLiveTok.trim() : '';
        if (!cleanLiveTok && sharedCloudSyncClient.getState().refreshToken) {
          cleanLiveTok = (await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => '')) || '';
        }
        if (!cleanLiveTok) return;
        qHeaders.Authorization = `Bearer ${cleanLiveTok}`;
        const pollAc = typeof AbortController !== 'undefined' ? new AbortController() : null;
        quotePollAbort = pollAc;
        const quoteUrl = `${cleanWorker}/api/market/quote?provider=${encodeURIComponent(entry.provider)}&symbol=${encodeURIComponent(entry.symbol)}${pairQ}&live=1`;
        let res = await fetchWithTimeout(
          (input, init) =>
            fetch(input, { ...init, cache: 'no-store', headers: qHeaders }),
          quoteUrl,
          4_500,
          pollAc?.signal,
        );
        if (res.status === 401 && !closed && sharedCloudSyncClient.getState().refreshToken) {
          const refreshed = await sharedCloudSyncClient.refreshSession().catch(() => null);
          if (refreshed && refreshed !== cleanLiveTok && !closed) {
            qHeaders.Authorization = `Bearer ${refreshed}`;
            res = await fetchWithTimeout(
              (input, init) =>
                fetch(input, { ...init, cache: 'no-store', headers: qHeaders }),
              quoteUrl,
              4_500,
              pollAc?.signal,
            );
          }
        }
        if (closed) return;
        // Stop 750ms poll storms on 403 (unconnected BYO broker / unauthorized) or 429 (rate-limited)
        if (res.status === 403 || res.status === 401) {
          consecutiveErrors += 1;
          nextAllowedPollMs = Date.now() + 60_000;
          callbacks?.onStateChange?.('RECONNECTING', 'REST_FALLBACK');
          return;
        }
        if (res.status === 429) {
          consecutiveErrors += 1;
          const retryAfterSec = Number(res.headers.get('Retry-After') || '15');
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.max(5_000, Math.min(120_000, retryAfterSec * 1_000))
              : 15_000;
          nextAllowedPollMs = Date.now() + waitMs;
          if (consecutiveErrors >= 3) {
            callbacks?.onStateChange?.('RECONNECTING', 'REST_FALLBACK');
          }
          return;
        }
        if (!res.ok) {
          consecutiveErrors += 1;
          const backoffMs = Math.min(30_000, 2_000 * Math.pow(2, Math.min(4, consecutiveErrors - 1)));
          nextAllowedPollMs = Date.now() + backoffMs;
          return;
        }
        const q = (await res.json()) as {
          ok?: boolean;
          price?: number;
          bid?: number | null;
          ask?: number | null;
          updatedAtMs?: number;
          source?: string;
        };
        if (closed || !q.ok || typeof q.price !== 'number' || !Number.isFinite(q.price) || q.price <= 0) return;
        consecutiveErrors = 0;
        nextAllowedPollMs = 0;
        callbacks?.onStateChange?.('CONNECTED', 'REST_FALLBACK');
        applyLivePriceTick(
          q.price,
          0,
          q.updatedAtMs ?? Date.now(),
          q.bid ?? null,
          q.ask ?? null,
          q.source && (q.source.includes('ctrader') || q.source.includes('mt5')) ? q.source : 'cloudflare_edge',
        );
      } catch {
        if (!closed) {
          consecutiveErrors += 1;
          const backoffMs = Math.min(30_000, 2_000 * Math.pow(2, Math.min(4, consecutiveErrors - 1)));
          nextAllowedPollMs = Date.now() + backoffMs;
          callbacks?.onStateChange?.('RECONNECTING', 'REST_FALLBACK');
        }
      } finally {
        inFlight = false;
      }
    };
    void pollOnce();
    pollTimer = window.setInterval(
      () => void pollOnce(),
      isDukascopyTickCommodity ? 3_000 : isNse ? 2_500 : entry.provider === 'EXNESS_API' ? 2_000 : 1_200,
    );
  };

  const startWorkerSseOrPoller = () => {
    // Strict BYO-Broker Mode: public /api/market/stream SSE retired — use authenticated personal-broker quote poller only.
    startWorkerQuotePoller();
  };

  const stopAllEdgeFallbacks = () => {
    stopWorkerSseStream();
    stopWorkerQuotePoller();
  };

  // --- Strict BYO-Broker Push WebSocket Selection (ZERO unauthenticated public exchange failovers!) ---
  const wsCandidates: WsKind[] = [];
  const effectiveCryptoSym = symUpper;

  if (typeof WebSocket !== 'undefined') {
    if (entry.provider === 'BINANCE_SPOT' && isFamilyAuthorizedForData('BINANCE')) {
      wsCandidates.push('binance_vision_spot');
    } else if (entry.provider === 'BINANCE_FUTURES' && isFamilyAuthorizedForData('BINANCE')) {
      wsCandidates.push('binance_futures');
    } else if (
      (entry.provider === 'COINDCX_SPOT' || entry.provider === 'COINDCX_FUTURES') &&
      isFamilyAuthorizedForData('COINDCX')
    ) {
      wsCandidates.push('coindcx_ws');
    }
  }

  if (wsCandidates.length > 0) {
    const wsBasePlan = resolveMobileBaseFetchPlan(timeframe);
    const iv = BINANCE_TF_MAP[wsBasePlan.baseTf] ?? '1m';
    const symLower = effectiveCryptoSym.toLowerCase();
    const coinDcxPair = inferCoinDcxChannelPair(entry.symbol, entry.providerPair);
    const coinDcxChannel =
      entry.provider === 'COINDCX_FUTURES' ? `${coinDcxPair}@trades-futures` : coinDcxPair;

    let ws: WebSocket | null = null;
    let candidateIdx = 0;
    let reconnectTimer: number | null = null;
    let connectWatchdogTimer: number | null = null;
    let staleCheckTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;
    let receivedTickOnCurrent = false;
    let lastMsgMs = Date.now();

    const clearReconnectTimer = () => {
      if (typeof window === 'undefined') return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const clearTimers = () => {
      if (typeof window === 'undefined') return;
      clearReconnectTimer();
      if (connectWatchdogTimer !== null) {
        window.clearTimeout(connectWatchdogTimer);
        connectWatchdogTimer = null;
      }
      if (staleCheckTimer !== null) {
        window.clearInterval(staleCheckTimer);
        staleCheckTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const closeCurrentSocket = () => {
      clearTimers();
      const s = ws;
      ws = null;
      if (s) {
        try {
          s.onopen = null;
          s.onmessage = null;
          s.onerror = null;
          s.onclose = null;
          s.close();
        } catch {
          // Ignore
        }
      }
    };

    let lastDataTickMs = Date.now();
    const markTickReceived = () => {
      attempt = 0;
      lastDataTickMs = Date.now();
      if (!receivedTickOnCurrent) {
        receivedTickOnCurrent = true;
        stopAllEdgeFallbacks();
      }
    };

    const scheduleReconnect = (rotateCandidate: boolean) => {
      clearTimers();
      if (closed || !appIsActive || typeof window === 'undefined') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (rotateCandidate && wsCandidates.length > 1) {
        candidateIdx = (candidateIdx + 1) % wsCandidates.length;
      }
      attempt += 1;
      callbacks?.onStateChange?.('RECONNECTING', 'WEBSOCKET');
      // Never leave the chart frozen: start Edge SSE/quote fallback immediately while WS rotates
      startWorkerSseOrPoller();
      const delayMs =
        rotateCandidate && attempt <= wsCandidates.length
          ? 350
          : Math.min(12_000, 1_200 * Math.pow(2, Math.min(attempt - 1, 5)));
      clearReconnectTimer();
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connectWs();
      }, delayMs);
    };

    const connectWs = () => {
      clearReconnectTimer();
      if (closed || !appIsActive) return;
      closeCurrentSocket();
      receivedTickOnCurrent = false;
      lastMsgMs = Date.now();
      const kind = wsCandidates[candidateIdx] ?? wsCandidates[0];

      let wsUrl = '';
      const isSecondsTf = isSecondsTimeframe(timeframe);
      const isTickTf = isTickTimeframe(timeframe);
      if (kind === 'binance_vision_spot') {
        // Binance Spot WS supports native @kline_1s; higher sub-minute intervals (5s..45s) and Tick charts
        // build directly from real-time @aggTrade executions without subscribing to mismatched kline streams.
        const useKline =
          timeframe !== '12M' &&
          !isTickTf &&
          (!isSecondsTf || timeframe === '1s');
        const streams = useKline
          ? `${symLower}@aggTrade/${symLower}@kline_${timeframe === '1s' ? '1s' : iv}`
          : `${symLower}@aggTrade`;
        wsUrl = `wss://stream.binance.com:9443/stream?streams=${streams}`;
      } else if (kind === 'binance_futures') {
        // Binance USD-M Futures WS does not support @kline_1s; build 1s..45s and Tick bars directly from @aggTrade.
        const useKline = timeframe !== '12M' && !isSecondsTf && !isTickTf;
        const streams = useKline
          ? `${symLower}@aggTrade/${symLower}@kline_${iv}`
          : `${symLower}@aggTrade`;
        wsUrl = `wss://fstream.binance.com/market/stream?streams=${streams}`;
      } else if (kind === 'coindcx_ws') {
        wsUrl = 'wss://stream.coindcx.com/socket.io/?EIO=3&transport=websocket';
      } else {
        // Strict BYO-Broker Mode: unauthenticated Bybit/OKX public WS tiers retired
        scheduleReconnect(true);
        return;
      }

      // If this WS candidate fails to connect within 2.5s (e.g. ISP block), failover immediately!
      if (typeof window !== 'undefined') {
        connectWatchdogTimer = window.setTimeout(() => {
          connectWatchdogTimer = null;
          if (!closed && !receivedTickOnCurrent) {
            if (!ws || ws.readyState !== WebSocket.OPEN) {
              closeCurrentSocket();
              scheduleReconnect(true);
            } else {
              // Connected but no trade tick yet (e.g. illiquid pair): start Edge SSE in parallel
              startWorkerSseOrPoller();
            }
          }
        }, 2_500);
      }

      try {
        const sock = new WebSocket(wsUrl);
        ws = sock;

        sock.onopen = () => {
          if (closed || !appIsActive || ws !== sock) {
            try { sock.close(); } catch {}
            return;
          }
          lastMsgMs = Date.now();
          lastDataTickMs = lastMsgMs;
          callbacks?.onStateChange?.('CONNECTED', 'WEBSOCKET');
          if (typeof window !== 'undefined' && staleCheckTimer === null) {
            staleCheckTimer = window.setInterval(() => {
              if (closed || !appIsActive || ws !== sock) return;
              const nowTick = Date.now();
              if (
                sock.readyState === WebSocket.OPEN &&
                (nowTick - lastMsgMs > 28_000 || nowTick - lastDataTickMs > 45_000)
              ) {
                closeCurrentSocket();
                scheduleReconnect(true);
              }
            }, 8_000);
          }

          if (kind === 'coindcx_ws') {
            pingTimer = window.setInterval(() => {
              try {
                if (sock.readyState === WebSocket.OPEN) sock.send('2');
              } catch {}
            }, 20_000);
          }
        };

        sock.onmessage = (ev) => {
          if (closed || !appIsActive || ws !== sock) return;
          lastMsgMs = Date.now();
          const raw = String(ev.data ?? '');
          if (!raw || raw === 'pong') return;

          // CoinDCX Socket.IO Engine v3 framing
          if (kind === 'coindcx_ws') {
            if (raw === '2') {
              try { sock.send('3'); } catch {}
              return;
            }
            if (raw.startsWith('40')) {
              try {
                sock.send(`42${JSON.stringify(['join', { channelName: coinDcxChannel }])}`);
              } catch {}
              return;
            }
            if (!raw.startsWith('42')) return;
            try {
              const arr = JSON.parse(raw.slice(2)) as [string, { data?: string | Record<string, unknown> }];
              const evName = arr?.[0];
              if (evName !== 'new-trade') return;
              const rawInner = arr?.[1]?.data;
              const inner =
                typeof rawInner === 'string'
                  ? (JSON.parse(rawInner) as Record<string, unknown>)
                  : (rawInner as Record<string, unknown> | undefined);
              if (!inner) return;
              const price = Number(inner.p ?? inner.price);
              const qty = Number(inner.q ?? inner.quantity ?? 0);
              const ts = Number(inner.T ?? inner.timestamp ?? Date.now());
              const aggressorSide: 'buy' | 'sell' | undefined =
                typeof inner.m === 'boolean' ? (inner.m ? 'sell' : 'buy') : undefined;
              if (Number.isFinite(price) && price > 0) {
                markTickReceived();
                applyLivePriceTick(price, qty, ts, null, null, 'coindcx_ws', undefined, undefined, aggressorSide);
              }
            } catch {
              // Ignore malformed frame
            }
            return;
          }

          try {
            const parsed = JSON.parse(raw) as Record<string, unknown>;

            // Binance Vision Spot / Futures combined stream (`aggTrade` + `kline`)
            if (kind === 'binance_vision_spot' || kind === 'binance_futures') {
              const d = (parsed.data ?? parsed) as Record<string, unknown>;
              const evType = String(d.e ?? '');
              if (evType === 'aggTrade') {
                const price = Number(d.p);
                const qty = Number(d.q ?? 0);
                const ts = Number(d.T ?? d.E ?? Date.now());
                const aggressorSide: 'buy' | 'sell' | null =
                  typeof d.m === 'boolean' ? (d.m ? 'sell' : 'buy') : null;
                if (Number.isFinite(price) && price > 0) {
                  markTickReceived();
                  applyLivePriceTick(price, qty, ts, null, null, 'binance_ws', undefined, undefined, aggressorSide);
                }
                return;
              }
              const k = (d.k ?? undefined) as Record<string, unknown> | undefined;
              if (k) {
                const close = Number(k.c);
                const rawOpenTimeMs = Number(k.t);
                const kOpenRaw = Number(k.o);
                const kHighRaw = Number(k.h);
                const kLowRaw = Number(k.l);
                const kOpen = Number.isFinite(kOpenRaw) && kOpenRaw > 0 ? kOpenRaw : close;
                const kHigh = Number.isFinite(kHighRaw) && kHighRaw > 0 ? Math.max(kHighRaw, kOpen, close) : Math.max(kOpen, close);
                const kLow = Number.isFinite(kLowRaw) && kLowRaw > 0 ? Math.min(kLowRaw, kOpen, close) : Math.min(kOpen, close);
                if (!Number.isFinite(close) || close <= 0 || !Number.isFinite(rawOpenTimeMs)) return;
                const prevSame = getLatestCandle();
                if (!prevSame || prevSame.instrumentId !== entry.id || prevSame.timeframe !== timeframe) return;
                if (!isMobileLiveTickPlausible(prevSame.close, close, entry)) return;
                markTickReceived();
                const openTimeMs = alignMobileCandleBucketOpenMs(rawOpenTimeMs, timeframe, entry);
                if (openTimeMs < prevSame.openTimeMs) return;
                const nowMs = Date.now();
                const isSameBar = prevSame.openTimeMs === openTimeMs;
                const kVolRaw = Number(k.v ?? 0);
                const kVol = Number.isFinite(kVolRaw) && kVolRaw >= 0 ? kVolRaw : 0;
                const kBuyRaw = Number(k.V);
                const nextVol = wsBasePlan.needsResample
                  ? isSameBar
                    ? Math.max(prevSame.volume, kVol)
                    : kVol
                  : kVol > 0
                    ? kVol
                    : isSameBar
                      ? prevSame.volume
                      : 0;
                const hasKlineBuySplit =
                  !wsBasePlan.needsResample &&
                  Number.isFinite(kBuyRaw) &&
                  kBuyRaw >= 0 &&
                  kBuyRaw <= nextVol * 1.01;
                const klineBuyVol = hasKlineBuySplit ? Math.min(nextVol, kBuyRaw) : undefined;
                const klineSellVol = hasKlineBuySplit ? Math.max(0, nextVol - (klineBuyVol ?? 0)) : undefined;
                const customCloseBoundary = getMobileCandleCloseTimeMs(openTimeMs, timeframe, entry);
                onCandleUpdate({
                  instrumentId: entry.id,
                  symbol: entry.symbol,
                  provider: entry.provider,
                  productType: entry.productType,
                  timeframe,
                  openTimeMs,
                  open: isSameBar ? prevSame.open : kOpen,
                  high: isSameBar ? Math.max(kHigh, prevSame.high) : kHigh,
                  low: isSameBar ? Math.min(kLow, prevSame.low) : kLow,
                  close,
                  volume: nextVol,
                  ...(hasKlineBuySplit
                    ? { buyVolume: klineBuyVol, sellVolume: klineSellVol }
                    : isSameBar &&
                        typeof prevSame.buyVolume === 'number' &&
                        typeof prevSame.sellVolume === 'number'
                      ? { buyVolume: prevSame.buyVolume, sellVolume: prevSame.sellVolume }
                      : {}),
                  isComplete: wsBasePlan.needsResample
                    ? customCloseBoundary <= nowMs && Boolean(k.x)
                    : Boolean(k.x),
                  source: 'binance_ws',
                  ingestedAt: new Date(nowMs).toISOString(),
                });
                callbacks?.onQuoteTick?.({ price: close, bid: null, ask: null, updatedAtMs: nowMs });
              }
              return;
            }
          } catch {
            // Ignore malformed WS frames
          }
        };

        sock.onerror = () => {
          if (ws === sock) {
            try { sock.close(); } catch {}
          }
        };

        sock.onclose = () => {
          if (ws === sock) {
            ws = null;
            if (!closed && appIsActive) scheduleReconnect(!receivedTickOnCurrent);
          }
        };
      } catch {
        scheduleReconnect(true);
      }
    };

    const onOnline = () => {
      if (closed || !appIsActive) return;
      clearReconnectTimer();
      if (!ws || ws.readyState !== WebSocket.OPEN || Date.now() - lastMsgMs > 3_000) {
        attempt = 0;
        connectWs();
      }
    };
    const onOffline = () => {
      if (closed) return;
      clearReconnectTimer();
      closeCurrentSocket();
      stopAllEdgeFallbacks();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
    }
    const disposeAppState = registerMobileAppStateChange((isActive) => {
      if (closed) return;
      appIsActive = isActive;
      if (!isActive) {
        clearReconnectTimer();
        closeCurrentSocket();
        stopAllEdgeFallbacks();
      } else {
        clearReconnectTimer();
        attempt = 0;
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          connectWs();
        }
      }
    });
    if (appIsActive) {
      connectWs();
    }

    return () => {
      closed = true;
      disposeAppState();
      closeCurrentSocket();
      stopAllEdgeFallbacks();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        clearReconnectTimer();
      }
    };
  }

  // Forex / Metals & NSE: Live Cloudflare Edge SSE stream (400ms Swissquote push) with native/visibility auto-resume
  const onOnlineForexNse = () => {
    if (!closed && appIsActive) {
      stopAllEdgeFallbacks();
      startWorkerSseOrPoller();
    }
  };
  const onOfflineForexNse = () => {
    if (!closed) {
      stopAllEdgeFallbacks();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnlineForexNse);
    window.addEventListener('offline', onOfflineForexNse);
  }
  const disposeForexAppState = registerMobileAppStateChange((isActive) => {
    if (closed) return;
    appIsActive = isActive;
    if (!isActive) {
      stopAllEdgeFallbacks();
    } else {
      startWorkerSseOrPoller();
    }
  });
  if (appIsActive) {
    startWorkerSseOrPoller();
  }

  return () => {
    closed = true;
    disposeForexAppState();
    stopAllEdgeFallbacks();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnlineForexNse);
      window.removeEventListener('offline', onOfflineForexNse);
    }
  };
}
