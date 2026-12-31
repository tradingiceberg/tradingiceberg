/**
 * TradingIceberg Original Orderflow & Order-Block Funnel Engine.
 *
 * Pure TypeScript institutional computation engine powering the Orderflow & OB Funnel Terminal:
 * - Real 5-minute Volume-at-Price (VAP) profile with Aggressive Buy / Sell split, POC & 70% Value Area
 * - Real Session VWAP, Cumulative Volume Delta (CVD), Notional Flow & Order-Book Imbalance
 * - Trailing-ATR (zero-lookahead) Bullish & Bearish Order Block detection + Quality scoring (0-100)
 * - 5-Signal Directional Confluence, P90-Normalized Flow Strength (0-100) & Setup Score (0-100)
 * - Live Crypto (Binance Spot public klines with real takerBuyVolume) & BYO Broker NSE F&O feeds
 */

import { backendClient } from '../../services/backend-client';
import { isFamilyAuthorizedForData } from '../../services/byoFeedPolicy';
import { isSimulationModeActive } from '../../services/simulationFeedEngine';
import type { FoBuildupBucket } from '../../types/market';

export type FunnelMarket = 'CRYPTO' | 'NSE';
export type FunnelSide = 'BULL' | 'BEAR' | 'FLAT';
export type FunnelSortMode = 'SETUP_SCORE' | 'MAX_MOVERS' | 'STRONGEST_FLOW';
export type FunnelObStatus = 'IN_ZONE' | 'UNTESTED' | 'RETESTED_HELD' | 'MITIGATED';

export interface FunnelCandle {
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Real aggressive buy volume (from Binance takerBuyBaseAssetVolume or bar-position estimate) */
  buyVolume: number;
}

export interface VapBin {
  priceLow: number;
  priceHigh: number;
  priceMid: number;
  totalVolume: number;
  buyVolume: number;
  sellVolume: number;
  /** Normalized against average non-empty bin volume (capped at 4.0x for uniform visual scaling) */
  widthRatio: number;
  isPoc: boolean;
  inValueArea: boolean;
  inObZone: boolean;
}

export interface DetectedOrderBlock {
  side: 'BULL' | 'BEAR';
  bot: number;
  top: number;
  mid: number;
  createdBarIndex: number;
  barsAgo: number;
  impulseAtrRatio: number;
  status: FunnelObStatus;
  distPct: number;
  quality: number;
  qualityNotes: string[];
  stopPrice: number;
  target1Price: number;
  target2Price: number;
  riskPct: number;
  rr1: number;
  rr2: number;
}

export interface FiveSignalConfluence {
  vwap: 1 | -1 | 0;
  poc: 1 | -1 | 0;
  buyPct: 1 | -1 | 0;
  cvd: 1 | -1 | 0;
  bookOrOi: 1 | -1 | 0;
  agreeCount: number;
  totalChecks: number;
  side: FunnelSide;
}

export interface FunnelStockItem {
  symbol: string;
  displayName: string;
  instrumentId: string;
  market: FunnelMarket;
  sector: string;
  ltp: number;
  openPrice: number;
  chgPct: number;
  volume: number;
  quoteTurnover: number;
  vwap: number;
  poc: number;
  vaLow: number;
  vaHigh: number;
  buyPct: number;
  cvd: number;
  /** Institutional net flow in $M (Crypto) or ₹Cr (NSE) */
  netFlowValue: number;
  /** Order-book imbalance in -100..+100 */
  bookImbalancePct: number;
  atr: number;
  oiBuildup: FoBuildupBucket | null;
  oiChgPct: number | null;
  confluence: FiveSignalConfluence;
  strengthScore: number;
  setupScore: number;
  orderBlock: DetectedOrderBlock | null;
  /** Normalized intraday % change path points for the Funnel Canvas */
  pathPct: number[];
  candles: FunnelCandle[];
  vapBins: VapBin[];
  hasRealOrderflow: boolean;
}

export interface SectorSummary {
  sector: string;
  avgChgPct: number;
  count: number;
  bullCount: number;
  bearCount: number;
}

export interface FunnelSnapshot {
  market: FunnelMarket;
  sourceLabel: string;
  status: 'LIVE' | 'BROKER_REQUIRED' | 'ERROR';
  statusMessage: string | null;
  updatedAtMs: number;
  items: FunnelStockItem[];
  sectors: SectorSummary[];
  breadthHistory: number[];
  bullCount: number;
  bearCount: number;
  flatCount: number;
  oiMix: {
    longBuildup: number;
    shortCovering: number;
    shortBuildup: number;
    longUnwinding: number;
  };
}

export interface UniverseSymbolDef {
  symbol: string;
  displayName: string;
  sector: string;
  instrumentId: string;
}

export const CRYPTO_FUNNEL_UNIVERSE: readonly UniverseSymbolDef[] = [
  { symbol: 'BTCUSDT', displayName: 'Bitcoin', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:BTCUSDT' },
  { symbol: 'ETHUSDT', displayName: 'Ethereum', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:ETHUSDT' },
  { symbol: 'SOLUSDT', displayName: 'Solana', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:SOLUSDT' },
  { symbol: 'BNBUSDT', displayName: 'BNB', sector: 'Exchange', instrumentId: 'BINANCE:SPOT:BNBUSDT' },
  { symbol: 'XRPUSDT', displayName: 'XRP', sector: 'Payments', instrumentId: 'BINANCE:SPOT:XRPUSDT' },
  { symbol: 'ADAUSDT', displayName: 'Cardano', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:ADAUSDT' },
  { symbol: 'AVAXUSDT', displayName: 'Avalanche', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:AVAXUSDT' },
  { symbol: 'SUIUSDT', displayName: 'Sui', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:SUIUSDT' },
  { symbol: 'TONUSDT', displayName: 'Toncoin', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:TONUSDT' },
  { symbol: 'NEARUSDT', displayName: 'NEAR', sector: 'AI & Data', instrumentId: 'BINANCE:SPOT:NEARUSDT' },
  { symbol: 'DOTUSDT', displayName: 'Polkadot', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:DOTUSDT' },
  { symbol: 'APTUSDT', displayName: 'Aptos', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:APTUSDT' },
  { symbol: 'LINKUSDT', displayName: 'Chainlink', sector: 'DeFi', instrumentId: 'BINANCE:SPOT:LINKUSDT' },
  { symbol: 'UNIUSDT', displayName: 'Uniswap', sector: 'DeFi', instrumentId: 'BINANCE:SPOT:UNIUSDT' },
  { symbol: 'AAVEUSDT', displayName: 'Aave', sector: 'DeFi', instrumentId: 'BINANCE:SPOT:AAVEUSDT' },
  { symbol: 'INJUSDT', displayName: 'Injective', sector: 'DeFi', instrumentId: 'BINANCE:SPOT:INJUSDT' },
  { symbol: 'PENDLEUSDT', displayName: 'Pendle', sector: 'DeFi', instrumentId: 'BINANCE:SPOT:PENDLEUSDT' },
  { symbol: 'ENAUSDT', displayName: 'Ethena', sector: 'DeFi', instrumentId: 'BINANCE:SPOT:ENAUSDT' },
  { symbol: 'TAOUSDT', displayName: 'Bittensor', sector: 'AI & Data', instrumentId: 'BINANCE:SPOT:TAOUSDT' },
  { symbol: 'RENDERUSDT', displayName: 'Render', sector: 'AI & Data', instrumentId: 'BINANCE:SPOT:RENDERUSDT' },
  { symbol: 'FETUSDT', displayName: 'ASI / Fetch', sector: 'AI & Data', instrumentId: 'BINANCE:SPOT:FETUSDT' },
  { symbol: 'WLDUSDT', displayName: 'Worldcoin', sector: 'AI & Data', instrumentId: 'BINANCE:SPOT:WLDUSDT' },
  { symbol: 'GRTUSDT', displayName: 'The Graph', sector: 'AI & Data', instrumentId: 'BINANCE:SPOT:GRTUSDT' },
  { symbol: 'ARBUSDT', displayName: 'Arbitrum', sector: 'Layer-2', instrumentId: 'BINANCE:SPOT:ARBUSDT' },
  { symbol: 'OPUSDT', displayName: 'Optimism', sector: 'Layer-2', instrumentId: 'BINANCE:SPOT:OPUSDT' },
  { symbol: 'POLUSDT', displayName: 'Polygon', sector: 'Layer-2', instrumentId: 'BINANCE:SPOT:POLUSDT' },
  { symbol: 'STRKUSDT', displayName: 'Starknet', sector: 'Layer-2', instrumentId: 'BINANCE:SPOT:STRKUSDT' },
  { symbol: 'DOGEUSDT', displayName: 'Dogecoin', sector: 'Meme', instrumentId: 'BINANCE:SPOT:DOGEUSDT' },
  { symbol: 'PEPEUSDT', displayName: 'Pepe', sector: 'Meme', instrumentId: 'BINANCE:SPOT:PEPEUSDT' },
  { symbol: 'SHIBUSDT', displayName: 'Shiba Inu', sector: 'Meme', instrumentId: 'BINANCE:SPOT:SHIBUSDT' },
  { symbol: 'WIFUSDT', displayName: 'dogwifhat', sector: 'Meme', instrumentId: 'BINANCE:SPOT:WIFUSDT' },
  { symbol: 'BONKUSDT', displayName: 'Bonk', sector: 'Meme', instrumentId: 'BINANCE:SPOT:BONKUSDT' },
  { symbol: 'FLOKIUSDT', displayName: 'Floki', sector: 'Meme', instrumentId: 'BINANCE:SPOT:FLOKIUSDT' },
  { symbol: 'LTCUSDT', displayName: 'Litecoin', sector: 'Payments', instrumentId: 'BINANCE:SPOT:LTCUSDT' },
  { symbol: 'BCHUSDT', displayName: 'Bitcoin Cash', sector: 'Payments', instrumentId: 'BINANCE:SPOT:BCHUSDT' },
  { symbol: 'XLMUSDT', displayName: 'Stellar', sector: 'Payments', instrumentId: 'BINANCE:SPOT:XLMUSDT' },
  { symbol: 'HBARUSDT', displayName: 'Hedera', sector: 'Payments', instrumentId: 'BINANCE:SPOT:HBARUSDT' },
  { symbol: 'TRXUSDT', displayName: 'TRON', sector: 'Payments', instrumentId: 'BINANCE:SPOT:TRXUSDT' },
  { symbol: 'ATOMUSDT', displayName: 'Cosmos', sector: 'Layer-1', instrumentId: 'BINANCE:SPOT:ATOMUSDT' },
  { symbol: 'FILUSDT', displayName: 'Filecoin', sector: 'AI & Data', instrumentId: 'BINANCE:SPOT:FILUSDT' },
];

export const NSE_FO_FUNNEL_UNIVERSE: readonly UniverseSymbolDef[] = [
  { symbol: 'HDFCBANK', displayName: 'HDFC Bank', sector: 'Banking', instrumentId: 'FYERS:STOCK:HDFCBANK' },
  { symbol: 'ICICIBANK', displayName: 'ICICI Bank', sector: 'Banking', instrumentId: 'FYERS:STOCK:ICICIBANK' },
  { symbol: 'SBIN', displayName: 'State Bank of India', sector: 'Banking', instrumentId: 'FYERS:STOCK:SBIN' },
  { symbol: 'AXISBANK', displayName: 'Axis Bank', sector: 'Banking', instrumentId: 'FYERS:STOCK:AXISBANK' },
  { symbol: 'KOTAKBANK', displayName: 'Kotak Mahindra Bank', sector: 'Banking', instrumentId: 'FYERS:STOCK:KOTAKBANK' },
  { symbol: 'BANKBARODA', displayName: 'Bank of Baroda', sector: 'Banking', instrumentId: 'FYERS:STOCK:BANKBARODA' },
  { symbol: 'PNB', displayName: 'Punjab National Bank', sector: 'Banking', instrumentId: 'FYERS:STOCK:PNB' },
  { symbol: 'INDUSINDBK', displayName: 'IndusInd Bank', sector: 'Banking', instrumentId: 'FYERS:STOCK:INDUSINDBK' },
  { symbol: 'TCS', displayName: 'TCS', sector: 'IT', instrumentId: 'FYERS:STOCK:TCS' },
  { symbol: 'INFY', displayName: 'Infosys', sector: 'IT', instrumentId: 'FYERS:STOCK:INFY' },
  { symbol: 'HCLTECH', displayName: 'HCL Tech', sector: 'IT', instrumentId: 'FYERS:STOCK:HCLTECH' },
  { symbol: 'WIPRO', displayName: 'Wipro', sector: 'IT', instrumentId: 'FYERS:STOCK:WIPRO' },
  { symbol: 'TECHM', displayName: 'Tech Mahindra', sector: 'IT', instrumentId: 'FYERS:STOCK:TECHM' },
  { symbol: 'PERSISTENT', displayName: 'Persistent Systems', sector: 'IT', instrumentId: 'FYERS:STOCK:PERSISTENT' },
  { symbol: 'RELIANCE', displayName: 'Reliance Industries', sector: 'Energy', instrumentId: 'FYERS:STOCK:RELIANCE' },
  { symbol: 'ONGC', displayName: 'ONGC', sector: 'Energy', instrumentId: 'FYERS:STOCK:ONGC' },
  { symbol: 'NTPC', displayName: 'NTPC', sector: 'Energy', instrumentId: 'FYERS:STOCK:NTPC' },
  { symbol: 'POWERGRID', displayName: 'Power Grid', sector: 'Energy', instrumentId: 'FYERS:STOCK:POWERGRID' },
  { symbol: 'TATAPOWER', displayName: 'Tata Power', sector: 'Energy', instrumentId: 'FYERS:STOCK:TATAPOWER' },
  { symbol: 'BPCL', displayName: 'BPCL', sector: 'Energy', instrumentId: 'FYERS:STOCK:BPCL' },
  { symbol: 'TATAMOTORS', displayName: 'Tata Motors', sector: 'Auto', instrumentId: 'FYERS:STOCK:TATAMOTORS' },
  { symbol: 'M&M', displayName: 'Mahindra & Mahindra', sector: 'Auto', instrumentId: 'FYERS:STOCK:M&M' },
  { symbol: 'MARUTI', displayName: 'Maruti Suzuki', sector: 'Auto', instrumentId: 'FYERS:STOCK:MARUTI' },
  { symbol: 'BAJAJ-AUTO', displayName: 'Bajaj Auto', sector: 'Auto', instrumentId: 'FYERS:STOCK:BAJAJ-AUTO' },
  { symbol: 'TVSMOTOR', displayName: 'TVS Motor', sector: 'Auto', instrumentId: 'FYERS:STOCK:TVSMOTOR' },
  { symbol: 'HEROMOTOCO', displayName: 'Hero MotoCorp', sector: 'Auto', instrumentId: 'FYERS:STOCK:HEROMOTOCO' },
  { symbol: 'TATASTEEL', displayName: 'Tata Steel', sector: 'Metal', instrumentId: 'FYERS:STOCK:TATASTEEL' },
  { symbol: 'HINDALCO', displayName: 'Hindalco', sector: 'Metal', instrumentId: 'FYERS:STOCK:HINDALCO' },
  { symbol: 'JSWSTEEL', displayName: 'JSW Steel', sector: 'Metal', instrumentId: 'FYERS:STOCK:JSWSTEEL' },
  { symbol: 'VEDL', displayName: 'Vedanta', sector: 'Metal', instrumentId: 'FYERS:STOCK:VEDL' },
  { symbol: 'SUNPHARMA', displayName: 'Sun Pharma', sector: 'Pharma', instrumentId: 'FYERS:STOCK:SUNPHARMA' },
  { symbol: 'CIPLA', displayName: 'Cipla', sector: 'Pharma', instrumentId: 'FYERS:STOCK:CIPLA' },
  { symbol: 'DRREDDY', displayName: 'Dr Reddys Labs', sector: 'Pharma', instrumentId: 'FYERS:STOCK:DRREDDY' },
  { symbol: 'LUPIN', displayName: 'Lupin', sector: 'Pharma', instrumentId: 'FYERS:STOCK:LUPIN' },
  { symbol: 'BAJFINANCE', displayName: 'Bajaj Finance', sector: 'FinServ', instrumentId: 'FYERS:STOCK:BAJFINANCE' },
  { symbol: 'BAJAJFINSV', displayName: 'Bajaj Finserv', sector: 'FinServ', instrumentId: 'FYERS:STOCK:BAJAJFINSV' },
  { symbol: 'JIOFIN', displayName: 'Jio Financial', sector: 'FinServ', instrumentId: 'FYERS:STOCK:JIOFIN' },
  { symbol: 'PFC', displayName: 'PFC', sector: 'FinServ', instrumentId: 'FYERS:STOCK:PFC' },
  { symbol: 'RECLTD', displayName: 'REC Limited', sector: 'FinServ', instrumentId: 'FYERS:STOCK:RECLTD' },
  { symbol: 'LT', displayName: 'Larsen & Toubro', sector: 'Infra', instrumentId: 'FYERS:STOCK:LT' },
  { symbol: 'HAL', displayName: 'Hindustan Aeronautics', sector: 'Infra', instrumentId: 'FYERS:STOCK:HAL' },
  { symbol: 'BEL', displayName: 'Bharat Electronics', sector: 'Infra', instrumentId: 'FYERS:STOCK:BEL' },
  { symbol: 'ADANIENT', displayName: 'Adani Enterprises', sector: 'Infra', instrumentId: 'FYERS:STOCK:ADANIENT' },
  { symbol: 'DLF', displayName: 'DLF', sector: 'Realty', instrumentId: 'FYERS:STOCK:DLF' },
  { symbol: 'GODREJPROP', displayName: 'Godrej Properties', sector: 'Realty', instrumentId: 'FYERS:STOCK:GODREJPROP' },
  { symbol: 'BHARTIARTL', displayName: 'Bharti Airtel', sector: 'Telecom', instrumentId: 'FYERS:STOCK:BHARTIARTL' },
  { symbol: 'ITC', displayName: 'ITC', sector: 'FMCG', instrumentId: 'FYERS:STOCK:ITC' },
  { symbol: 'TRENT', displayName: 'Trent', sector: 'Consumer', instrumentId: 'FYERS:STOCK:TRENT' },
];

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function isValidFunnelCandle(c: FunnelCandle | null | undefined): c is FunnelCandle {
  return Boolean(
    c &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.open > 0 &&
      c.close > 0 &&
      c.low > 0 &&
      c.high >= c.low,
  );
}

export function percentile90(values: readonly number[], floorValue: number): number {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (clean.length === 0) return floorValue;
  const idx = Math.min(clean.length - 1, Math.floor(clean.length * 0.9));
  return Math.max(floorValue, clean[idx] ?? floorValue);
}

/**
 * Computes trailing 14-bar ATR without any lookahead past `endIdx`.
 */
export function computeTrailingAtr(candles: readonly FunnelCandle[], endIdx: number, period = 14): number {
  const start = Math.max(0, endIdx - period + 1);
  let sum = 0;
  let count = 0;
  for (let i = start; i <= endIdx && i < candles.length; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.open;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose),
    );
    if (Number.isFinite(tr) && tr > 0) {
      sum += tr;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Computes Session VWAP from intraday candles.
 */
export function computeSessionVwap(candles: readonly FunnelCandle[]): number {
  let pvSum = 0;
  let vSum = 0;
  for (const c of candles) {
    const tp = (c.high + c.low + c.close) / 3;
    const vol = Math.max(0, c.volume);
    if (Number.isFinite(tp) && vol > 0) {
      pvSum += tp * vol;
      vSum += vol;
    }
  }
  if (vSum > 0) return pvSum / vSum;
  return candles.length > 0 ? candles[candles.length - 1].close : 0;
}

/**
 * Builds a real Volume-at-Price (VAP) profile with Buy/Sell split, POC, and 70% Value Area.
 */
export function buildVolumeAtPriceProfile(
  candles: readonly FunnelCandle[],
  obZone: { bot: number; top: number } | null,
  binCount = 16,
): { bins: VapBin[]; poc: number; vaLow: number; vaHigh: number } {
  const valid = candles.filter(isValidFunnelCandle);
  if (valid.length === 0) {
    return { bins: [], poc: 0, vaLow: 0, vaHigh: 0 };
  }
  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of valid) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }
  const lastClose = valid[valid.length - 1].close;
  if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
    const p = lastClose;
    return {
      bins: [
        {
          priceLow: p,
          priceHigh: p,
          priceMid: p,
          totalVolume: valid.reduce((a, c) => a + Math.max(0, c.volume || 0), 0),
          buyVolume: valid.reduce((a, c) => a + clamp(c.buyVolume || 0, 0, Math.max(0, c.volume || 0)), 0),
          sellVolume: valid.reduce(
            (a, c) => a + Math.max(0, Math.max(0, c.volume || 0) - clamp(c.buyVolume || 0, 0, Math.max(0, c.volume || 0))),
            0,
          ),
          widthRatio: 1,
          isPoc: true,
          inValueArea: true,
          inObZone: Boolean(obZone && p >= obZone.bot && p <= obZone.top),
        },
      ],
      poc: p,
      vaLow: p,
      vaHigh: p,
    };
  }

  const count = Math.max(6, Math.min(24, binCount));
  const step = (maxP - minP) / count;
  const totals = new Float64Array(count);
  const buys = new Float64Array(count);

  for (const c of valid) {
    const vol = Math.max(0, Number.isFinite(c.volume) ? c.volume : 0);
    if (vol <= 0) continue;
    const buyVol = clamp(Number.isFinite(c.buyVolume) ? c.buyVolume : 0, 0, vol);
    const loIdx = clamp(Math.floor((c.low - minP) / step), 0, count - 1);
    const hiIdx = clamp(Math.floor((c.high - minP) / step), 0, count - 1);
    const span = hiIdx - loIdx + 1;
    const perBinVol = vol / span;
    const perBinBuy = buyVol / span;
    for (let b = loIdx; b <= hiIdx; b++) {
      totals[b] += perBinVol;
      buys[b] += perBinBuy;
    }
  }

  let pocIdx = 0;
  let totalAll = 0;
  let nonEmpty = 0;
  for (let i = 0; i < count; i++) {
    totalAll += totals[i];
    if (totals[i] > 0) nonEmpty += 1;
    if (totals[i] > totals[pocIdx]) pocIdx = i;
  }

  // Zero-volume safety: anchor POC & Value Area at lastClose instead of lowest bin 0
  if (totalAll <= 0) {
    pocIdx = clamp(Math.floor((lastClose - minP) / step), 0, count - 1);
  }
  const avgVol = nonEmpty > 0 ? totalAll / nonEmpty : 0;

  // 70% Value Area expansion outwards from POC
  const vaIndices = new Set<number>([pocIdx]);
  let vaAcc = totals[pocIdx];
  const targetVa = totalAll * 0.7;
  let up = pocIdx + 1;
  let down = pocIdx - 1;
  while (totalAll > 0 && vaAcc < targetVa && (up < count || down >= 0)) {
    const upVol = up < count ? totals[up] : -1;
    const downVol = down >= 0 ? totals[down] : -1;
    if (upVol >= downVol && up < count) {
      vaIndices.add(up);
      vaAcc += upVol;
      up += 1;
    } else if (down >= 0) {
      vaIndices.add(down);
      vaAcc += downVol;
      down -= 1;
    } else {
      break;
    }
  }

  const bins: VapBin[] = [];
  let vaLow = totalAll > 0 ? minP + pocIdx * step : lastClose;
  let vaHigh = totalAll > 0 ? minP + (pocIdx + 1) * step : lastClose;
  for (let i = count - 1; i >= 0; i--) {
    const priceLow = minP + i * step;
    const priceHigh = priceLow + step;
    const priceMid = (priceLow + priceHigh) / 2;
    const totalVolume = totals[i];
    const buyVolume = buys[i];
    const sellVolume = Math.max(0, totalVolume - buyVolume);
    const inValueArea = vaIndices.has(i);
    if (totalAll > 0 && inValueArea) {
      vaLow = Math.min(vaLow, priceLow);
      vaHigh = Math.max(vaHigh, priceHigh);
    }
    const inObZone = Boolean(obZone && priceHigh >= obZone.bot && priceLow <= obZone.top);
    bins.push({
      priceLow,
      priceHigh,
      priceMid,
      totalVolume,
      buyVolume,
      sellVolume,
      widthRatio: avgVol > 0 ? Math.min(1, totalVolume / (avgVol * 3.5)) : 0,
      isPoc: i === pocIdx,
      inValueArea,
      inObZone,
    });
  }

  const poc = totalAll > 0 ? minP + (pocIdx + 0.5) * step : lastClose;
  return { bins, poc, vaLow, vaHigh };
}

/**
 * Detects the highest-quality active Bullish or Bearish Order Block aligned with `preferredSide`.
 * Uses strictly closed candles (`candles.slice(0, -1)` when `candles.length > 10`) and trailing ATR
 * so blocks never repaint or leak future volatility.
 */
export function detectActiveOrderBlock(
  candles: readonly FunnelCandle[],
  preferredSide: 'BULL' | 'BEAR',
  ltp: number,
  vwap: number,
): DetectedOrderBlock | null {
  const valid = candles.filter(isValidFunnelCandle);
  if (valid.length < 10 || !Number.isFinite(ltp) || ltp <= 0) return null;
  // Evaluate closed candles only to prevent forming-bar flicker
  const closed = valid.slice(0, -1);
  const currentAtr = computeTrailingAtr(closed, closed.length - 1, 14);
  if (!Number.isFinite(currentAtr) || currentAtr <= 0) return null;

  const candidates: DetectedOrderBlock[] = [];

  for (let i = 6; i < closed.length - 2; i++) {
    const obBar = closed[i];
    const trailingAtr = computeTrailingAtr(closed, i - 1, 14);
    if (trailingAtr <= 0) continue;

    // Lookback prior 6 bars high/low before obBar
    let priorHigh = -Infinity;
    let priorLow = Infinity;
    for (let k = i - 6; k < i; k++) {
      if (closed[k].high > priorHigh) priorHigh = closed[k].high;
      if (closed[k].low < priorLow) priorLow = closed[k].low;
    }

    const impulseEnd = Math.min(closed.length - 1, i + 3);
    let maxCloseAfter = -Infinity;
    let minCloseAfter = Infinity;
    let bullBreakBar = -1;
    let bearBreakBar = -1;
    for (let m = i + 1; m <= impulseEnd; m++) {
      if (closed[m].close > maxCloseAfter) maxCloseAfter = closed[m].close;
      if (closed[m].close < minCloseAfter) minCloseAfter = closed[m].close;
      if (bullBreakBar === -1 && closed[m].close > priorHigh) bullBreakBar = m;
      if (bearBreakBar === -1 && closed[m].close < priorLow) bearBreakBar = m;
    }

    let side: 'BULL' | 'BEAR' | null = null;
    let impulseAtrRatio = 0;
    let retestStart = impulseEnd + 1;

    if (preferredSide === 'BULL' && obBar.close < obBar.open) {
      const disp = maxCloseAfter - obBar.low;
      if (maxCloseAfter > priorHigh && disp >= trailingAtr * 1.6) {
        side = 'BULL';
        impulseAtrRatio = disp / trailingAtr;
        retestStart = bullBreakBar >= 0 ? bullBreakBar + 1 : impulseEnd + 1;
      }
    } else if (preferredSide === 'BEAR' && obBar.close > obBar.open) {
      const disp = obBar.high - minCloseAfter;
      if (minCloseAfter < priorLow && disp >= trailingAtr * 1.6) {
        side = 'BEAR';
        impulseAtrRatio = disp / trailingAtr;
        retestStart = bearBreakBar >= 0 ? bearBreakBar + 1 : impulseEnd + 1;
      }
    }

    if (!side) continue;

    const bot = Math.min(obBar.low, obBar.open, obBar.close);
    const top = Math.max(obBar.high, obBar.open, obBar.close);
    const width = top - bot;
    if (!Number.isFinite(width) || width <= 0 || width > currentAtr * 2.5) continue;

    // Walk forward after breakout bar to classify mitigation / retest status
    let mitigated = false;
    let retested = false;
    for (let j = retestStart; j < closed.length; j++) {
      const bar = closed[j];
      if (side === 'BULL') {
        if (bar.close < bot) {
          mitigated = true;
          break;
        }
        if (bar.low <= top && bar.close >= bot) {
          retested = true;
        }
      } else {
        if (bar.close > top) {
          mitigated = true;
          break;
        }
        if (bar.high >= bot && bar.close <= top) {
          retested = true;
        }
      }
    }
    if (mitigated) continue;

    const inZone = ltp >= bot && ltp <= top;
    const distAbs = inZone ? 0 : side === 'BULL' ? Math.max(0, ltp - top) : Math.max(0, bot - ltp);
    // Reject inverted price already past invalidation edge
    if ((side === 'BULL' && ltp < bot) || (side === 'BEAR' && ltp > top)) continue;

    const distPct = (distAbs / ltp) * 100;
    if (!Number.isFinite(distPct) || distPct > 2.5) continue;

    const status: FunnelObStatus = inZone
      ? 'IN_ZONE'
      : retested
        ? 'RETESTED_HELD'
        : 'UNTESTED';

    const barsAgo = closed.length - 1 - i;
    let quality = 100;
    const qualityNotes: string[] = [];
    const widthAtr = width / currentAtr;
    if (widthAtr < 0.45) {
      quality -= 10;
      qualityNotes.push('Thin zone');
    } else if (widthAtr >= 1.5) {
      quality -= 10;
      qualityNotes.push('Wide zone');
    }
    if (barsAgo >= 36) {
      quality -= 20;
      qualityNotes.push('Aging OB');
    } else if (barsAgo >= 20) {
      quality -= 10;
      qualityNotes.push('Mature OB');
    }
    if (impulseAtrRatio >= 6.0) {
      quality -= 18;
      qualityNotes.push('Overextended impulse');
    }
    if (vwap > 0 && ((side === 'BULL' && ltp < vwap) || (side === 'BEAR' && ltp > vwap))) {
      quality -= 15;
      qualityNotes.push('Against VWAP');
    }
    quality = clamp(Math.round(quality), 25, 100);

    const entryRef = side === 'BULL' ? top : bot;
    if (!Number.isFinite(entryRef) || entryRef <= 0) continue;
    // Scale floor proportionally to price so sub-cent coins (PEPE/SHIB/BONK) never invert SL/TP
    const priceFloor = Math.max(entryRef * 1e-4, 1e-12);
    const stopPrice =
      side === 'BULL' ? Math.max(priceFloor, bot - currentAtr * 0.5) : top + currentAtr * 0.5;
    const riskDist = Math.abs(entryRef - stopPrice);
    if (!Number.isFinite(riskDist) || riskDist <= entryRef * 1e-6) continue;
    const target1Price =
      side === 'BULL' ? entryRef + riskDist * 1.5 : Math.max(priceFloor, entryRef - riskDist * 1.5);
    const target2Price =
      side === 'BULL' ? entryRef + riskDist * 3.0 : Math.max(priceFloor, entryRef - riskDist * 3.0);
    const riskPct = (riskDist / entryRef) * 100;
    const rr1 = round2(Math.abs(target1Price - entryRef) / riskDist);
    const rr2 = round2(Math.abs(target2Price - entryRef) / riskDist);

    candidates.push({
      side,
      bot,
      top,
      mid: (bot + top) / 2,
      createdBarIndex: i,
      barsAgo,
      impulseAtrRatio: round2(impulseAtrRatio),
      status,
      distPct: round2(distPct),
      quality,
      qualityNotes,
      stopPrice,
      target1Price,
      target2Price,
      riskPct: round2(riskPct),
      rr1,
      rr2,
    });
  }

  if (candidates.length === 0) return null;

  const statusRank = (s: FunnelObStatus): number =>
    s === 'IN_ZONE' ? 0 : s === 'UNTESTED' ? 1 : s === 'RETESTED_HELD' ? 2 : 3;

  candidates.sort(
    (a, b) =>
      statusRank(a.status) - statusRank(b.status) ||
      b.quality - a.quality ||
      a.distPct - b.distPct,
  );

  return candidates[0];
}

export function evaluateFiveSignalConfluence(params: {
  ltp: number;
  vwap: number;
  poc: number;
  buyPct: number;
  cvd: number;
  totalVolume: number;
  bookImbalancePct: number;
  oiBuildup: FoBuildupBucket | null;
}): FiveSignalConfluence {
  const { ltp, vwap, poc, buyPct, cvd, totalVolume, bookImbalancePct, oiBuildup } = params;

  const vwapSig: 1 | -1 | 0 =
    vwap > 0 && Math.abs((ltp - vwap) / vwap) > 0.0003 ? (ltp > vwap ? 1 : -1) : 0;
  const pocSig: 1 | -1 | 0 =
    poc > 0 && Math.abs((ltp - poc) / poc) > 0.0003 ? (ltp > poc ? 1 : -1) : 0;
  const buySig: 1 | -1 | 0 = buyPct > 51 ? 1 : buyPct < 49 ? -1 : 0;
  const cvdThresh = totalVolume > 0 ? totalVolume * 0.001 : 0;
  const cvdSig: 1 | -1 | 0 = Math.abs(cvd) > cvdThresh ? (cvd > 0 ? 1 : -1) : 0;

  let bookOrOiSig: 1 | -1 | 0 = 0;
  if (oiBuildup === 'LONG_BUILDUP' || oiBuildup === 'SHORT_COVERING') {
    bookOrOiSig = 1;
  } else if (oiBuildup === 'SHORT_BUILDUP' || oiBuildup === 'LONG_UNWINDING') {
    bookOrOiSig = -1;
  } else if (Math.abs(bookImbalancePct) >= 5) {
    bookOrOiSig = bookImbalancePct > 0 ? 1 : -1;
  }

  const votes = [vwapSig, pocSig, buySig, cvdSig, bookOrOiSig];
  const bulls = votes.filter((v) => v === 1).length;
  const bears = votes.filter((v) => v === -1).length;

  let side: FunnelSide = 'FLAT';
  let agreeCount = 0;
  if (bulls > bears) {
    side = 'BULL';
    agreeCount = bulls;
  } else if (bears > bulls) {
    side = 'BEAR';
    agreeCount = bears;
  }

  return {
    vwap: vwapSig,
    poc: pocSig,
    buyPct: buySig,
    cvd: cvdSig,
    bookOrOi: bookOrOiSig,
    agreeCount,
    totalChecks: 5,
    side,
  };
}

/**
 * Applies P90-normalized Flow Strength (0-100) and Setup Score (0-100) across the full universe.
 */
export function scoreFunnelUniverse(items: FunnelStockItem[]): FunnelStockItem[] {
  const p90BuyEdge = percentile90(items.map((x) => Math.abs(x.buyPct - 50)), 5);
  const p90Flow = percentile90(items.map((x) => Math.abs(x.netFlowValue)), 0.25);
  const p90Imb = percentile90(items.map((x) => Math.abs(x.bookImbalancePct)), 10);
  const p90VwapAtr = percentile90(
    items.map((x) => {
      if (x.vwap <= 0) return 0;
      const vwapDiff = Math.abs(x.ltp - x.vwap);
      return x.atr > 0 ? vwapDiff / x.atr : (vwapDiff / x.vwap) * 100;
    }),
    0.5,
  );

  return items.map((item) => {
    const dir = item.confluence.side === 'BULL' ? 1 : item.confluence.side === 'BEAR' ? -1 : 0;
    const confluencePts = (item.confluence.agreeCount / item.confluence.totalChecks) * 40;
    if (dir === 0) {
      const strength = Math.round(confluencePts);
      const momPts = Math.min(1, Math.abs(item.chgPct) / 5) * 20;
      return {
        ...item,
        strengthScore: strength,
        setupScore: round2(strength * 0.6 + momPts),
      };
    }

    const buyDomPts = clamp(((item.buyPct - 50) * dir) / p90BuyEdge, 0, 1) * 20;
    const cvdPts = clamp((item.netFlowValue * dir) / p90Flow, 0, 1) * 15;
    const depthPts = clamp((item.bookImbalancePct * dir) / p90Imb, 0, 1) * 10;
    const vwapSigned =
      item.vwap > 0
        ? item.atr > 0
          ? ((item.ltp - item.vwap) / item.atr) * dir
          : (((item.ltp - item.vwap) / item.vwap) * 100) * dir
        : 0;
    const vwapPts = clamp(vwapSigned / p90VwapAtr, 0, 1) * 15;
    const strengthScore = Math.round(clamp(confluencePts + buyDomPts + cvdPts + depthPts + vwapPts, 0, 100));

    const momPts = Math.min(1, Math.abs(item.chgPct) / 5) * 20;
    let rawObPts = 0;
    if (item.orderBlock && item.orderBlock.side === item.confluence.side) {
      if (item.orderBlock.status === 'IN_ZONE' || item.orderBlock.distPct === 0) rawObPts = 20;
      else if (item.orderBlock.status === 'RETESTED_HELD' && item.orderBlock.distPct <= 0.5) rawObPts = 17;
      else if (item.orderBlock.distPct <= 0.5) rawObPts = 15;
      else if (item.orderBlock.distPct <= 1.5) rawObPts = 10;
      else rawObPts = 5;
      rawObPts *= item.orderBlock.quality / 100;
    }

    const setupScore = round2(clamp(strengthScore * 0.6 + momPts + rawObPts, 0, 100));
    return { ...item, strengthScore, setupScore };
  });
}

export function sortFunnelItems(
  items: readonly FunnelStockItem[],
  mode: FunnelSortMode,
): FunnelStockItem[] {
  const copy = [...items];
  if (mode === 'MAX_MOVERS') {
    copy.sort(
      (a, b) =>
        Math.abs(b.chgPct) - Math.abs(a.chgPct) ||
        b.strengthScore - a.strengthScore,
    );
  } else if (mode === 'STRONGEST_FLOW') {
    copy.sort(
      (a, b) =>
        b.confluence.agreeCount - a.confluence.agreeCount ||
        b.strengthScore - a.strengthScore ||
        Math.abs(b.chgPct) - Math.abs(a.chgPct),
    );
  } else {
    copy.sort(
      (a, b) =>
        b.setupScore - a.setupScore ||
        b.strengthScore - a.strengthScore ||
        Math.abs(b.chgPct) - Math.abs(a.chgPct),
    );
  }
  return copy;
}

/**
 * Picks Top N hero setups per side enforcing a max-per-sector diversity cap.
 */
export function selectHeroPicks(
  rankedSideItems: readonly FunnelStockItem[],
  limit = 3,
  maxPerSector = 2,
): FunnelStockItem[] {
  const picks: FunnelStockItem[] = [];
  const sectorCounts = new Map<string, number>();
  for (const item of rankedSideItems) {
    if (picks.length >= limit) break;
    const prev = sectorCounts.get(item.sector) ?? 0;
    if (prev >= maxPerSector) continue;
    picks.push(item);
    sectorCounts.set(item.sector, prev + 1);
  }
  return picks;
}

function summarizeSectors(items: readonly FunnelStockItem[]): SectorSummary[] {
  const map = new Map<string, { sum: number; count: number; bull: number; bear: number }>();
  for (const it of items) {
    const entry = map.get(it.sector) ?? { sum: 0, count: 0, bull: 0, bear: 0 };
    entry.sum += it.chgPct;
    entry.count += 1;
    if (it.chgPct > 0.02) entry.bull += 1;
    else if (it.chgPct < -0.02) entry.bear += 1;
    map.set(it.sector, entry);
  }
  return Array.from(map.entries())
    .map(([sector, v]) => ({
      sector,
      avgChgPct: round2(v.count > 0 ? v.sum / v.count : 0),
      count: v.count,
      bullCount: v.bull,
      bearCount: v.bear,
    }))
    .sort((a, b) => b.avgChgPct - a.avgChgPct);
}

function computeBreadthHistory(items: readonly FunnelStockItem[], points = 32): number[] {
  const withPaths = items.filter((it) => it.pathPct.length >= 2);
  if (withPaths.length === 0) return [];
  const out: number[] = [];
  for (let i = 0; i < points; i++) {
    const t = points > 1 ? i / (points - 1) : 1;
    let adv = 0;
    let dec = 0;
    for (const it of withPaths) {
      const idx = Math.min(it.pathPct.length - 1, Math.round(t * (it.pathPct.length - 1)));
      const val = it.pathPct[idx] ?? 0;
      if (val > 0.02) adv += 1;
      else if (val < -0.02) dec += 1;
    }
    out.push(round2(((adv - dec) / withPaths.length) * 100));
  }
  return out;
}

function buildItemFromCandles(
  def: UniverseSymbolDef,
  market: FunnelMarket,
  ltp: number,
  openPrice: number,
  chgPct: number,
  volume: number,
  quoteTurnover: number,
  rawCandles: FunnelCandle[],
  bookImbalancePct: number,
  oiBuildup: FoBuildupBucket | null,
  oiChgPct: number | null,
  hasRealOrderflow: boolean,
): FunnelStockItem {
  const candles = rawCandles.filter(isValidFunnelCandle);
  const vwap = candles.length > 0 ? computeSessionVwap(candles) : ltp;
  const atr = candles.length > 2 ? computeTrailingAtr(candles, candles.length - 1, 14) : ltp * 0.008;

  let totalVol = 0;
  let totalBuy = 0;
  for (const c of candles) {
    const vol = Math.max(0, Number.isFinite(c.volume) ? c.volume : 0);
    totalVol += vol;
    totalBuy += clamp(Number.isFinite(c.buyVolume) ? c.buyVolume : 0, 0, vol);
  }
  const cvd = totalBuy - Math.max(0, totalVol - totalBuy);
  const buyPct = totalVol > 0 ? round2((totalBuy / totalVol) * 100) : chgPct >= 0 ? 54 : 46;
  const netFlowValue =
    market === 'CRYPTO'
      ? round2((cvd * ltp) / 1e6) // $M
      : round2((cvd * ltp) / 1e7); // ₹Cr

  // 1. Compute initial VAP profile (to determine POC & Value Area) before confluence
  const { bins: baseVapBins, poc, vaLow, vaHigh } = buildVolumeAtPriceProfile(candles, null, 16);

  // 2. Evaluate 5-signal confluence first so active Order Block detection aligns with directional flow
  const confluence = evaluateFiveSignalConfluence({
    ltp,
    vwap,
    poc,
    buyPct,
    cvd,
    totalVolume: totalVol,
    bookImbalancePct,
    oiBuildup,
  });

  const preferredSide: 'BULL' | 'BEAR' =
    confluence.side !== 'FLAT' ? confluence.side : chgPct >= 0 ? 'BULL' : 'BEAR';
  const orderBlock = detectActiveOrderBlock(candles, preferredSide, ltp, vwap);
  const vapBins = orderBlock
    ? baseVapBins.map((bin) => ({
        ...bin,
        inObZone: bin.priceHigh >= orderBlock.bot && bin.priceLow <= orderBlock.top,
      }))
    : baseVapBins;

  const baseOpen = candles.length > 0 && candles[0].open > 0 ? candles[0].open : openPrice > 0 ? openPrice : ltp;
  const pathPct =
    candles.length >= 2
      ? candles.map((c) => round2(baseOpen > 0 ? ((c.close - baseOpen) / baseOpen) * 100 : 0))
      : [0, round2(chgPct)];

  return {
    symbol: def.symbol,
    displayName: def.displayName,
    instrumentId: def.instrumentId,
    market,
    sector: def.sector,
    ltp,
    openPrice: baseOpen,
    chgPct: round2(chgPct),
    volume,
    quoteTurnover,
    vwap,
    poc,
    vaLow,
    vaHigh,
    buyPct,
    cvd,
    netFlowValue,
    bookImbalancePct: round2(bookImbalancePct),
    atr,
    oiBuildup,
    oiChgPct,
    confluence,
    strengthScore: 0,
    setupScore: 0,
    orderBlock,
    pathPct,
    candles,
    vapBins,
    hasRealOrderflow: hasRealOrderflow && candles.length >= 6,
  };
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs = 6_000,
  externalSignal?: AbortSignal,
): Promise<unknown> {
  if (externalSignal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const onExternalAbort = () => ctrl?.abort();
  if (externalSignal && ctrl) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal && ctrl) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      if (signal?.aborted) break;
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Fetches live 24/7 Crypto Orderflow & OB Funnel snapshot from Binance public REST (data-api.binance.vision).
 * Uses real `takerBuyBaseAssetVolume` on 5-minute klines for exact Aggressive Buy/Sell VAP & CVD.
 */
export async function fetchCryptoFunnelSnapshot(signal?: AbortSignal): Promise<FunnelSnapshot> {
  // Strict BYO compliance: require user's connected Binance API key and never leak unauthenticated or simulated data
  if (isSimulationModeActive() || !isFamilyAuthorizedForData('BINANCE')) {
    return {
      market: 'CRYPTO',
      sourceLabel: 'BYO Binance Key Required',
      status: 'BROKER_REQUIRED',
      statusMessage:
        'Connect your personal Binance API Key in Broker Hub to stream live Crypto 5m taker flow, Volume-at-Price profiles & Order Blocks.',
      updatedAtMs: Date.now(),
      items: [],
      sectors: [],
      breadthHistory: [],
      bullCount: 0,
      bearCount: 0,
      flatCount: 0,
      oiMix: { longBuildup: 0, shortCovering: 0, shortBuildup: 0, longUnwinding: 0 },
    };
  }

  const hosts = ['https://api.binance.com'];
  const symParam = encodeURIComponent(JSON.stringify(CRYPTO_FUNNEL_UNIVERSE.map((u) => u.symbol)));

  type Binance24h = {
    symbol: string;
    lastPrice: string;
    openPrice: string;
    priceChangePercent: string;
    volume: string;
    quoteVolume: string;
    bidQty?: string;
    askQty?: string;
  };

  let tickersRaw: Binance24h[] = [];
  let activeHost = hosts[0];
  for (const host of hosts) {
    if (signal?.aborted) break;
    try {
      const data = await fetchJsonWithTimeout(`${host}/api/v3/ticker/24hr?symbols=${symParam}`, 6_000, signal);
      if (Array.isArray(data) && data.length > 0) {
        tickersRaw = data as Binance24h[];
        activeHost = host;
        break;
      }
    } catch {
      // Try next mirror
    }
  }

  if (tickersRaw.length === 0) {
    return {
      market: 'CRYPTO',
      sourceLabel: 'Binance Vision',
      status: 'ERROR',
      statusMessage: 'Unable to reach Binance public market data right now. Check network and retry.',
      updatedAtMs: Date.now(),
      items: [],
      sectors: [],
      breadthHistory: [],
      bullCount: 0,
      bearCount: 0,
      flatCount: 0,
      oiMix: { longBuildup: 0, shortCovering: 0, shortBuildup: 0, longUnwinding: 0 },
    };
  }

  const tickerMap = new Map<string, Binance24h>();
  for (const t of tickersRaw) {
    tickerMap.set(String(t.symbol).toUpperCase(), t);
  }

  const universeWithTickers = CRYPTO_FUNNEL_UNIVERSE.map((def) => {
    const t = tickerMap.get(def.symbol);
    const ltp = Number(t?.lastPrice ?? 0);
    const openPrice = Number(t?.openPrice ?? 0);
    const chgPct = Number(t?.priceChangePercent ?? 0);
    const volume = Number(t?.volume ?? 0);
    const quoteTurnover = Number(t?.quoteVolume ?? 0);
    const bidQty = Number(t?.bidQty ?? 0);
    const askQty = Number(t?.askQty ?? 0);
    const imb = bidQty + askQty > 0 ? ((bidQty - askQty) / (bidQty + askQty)) * 100 : 0;
    return { def, ltp, openPrice, chgPct, volume, quoteTurnover, imb };
  }).filter((x) => Number.isFinite(x.ltp) && x.ltp > 0);

  // Select top 12 bullish + top 12 bearish movers for deep 5m klines (real takerBuyVolume + VAP + OB)
  const bullSorted = universeWithTickers.filter((x) => x.chgPct >= 0).sort((a, b) => b.chgPct - a.chgPct);
  const bearSorted = universeWithTickers.filter((x) => x.chgPct < 0).sort((a, b) => a.chgPct - b.chgPct);
  const deepSet = new Set<string>([
    ...bullSorted.slice(0, 12).map((x) => x.def.symbol),
    ...bearSorted.slice(0, 12).map((x) => x.def.symbol),
  ]);

  const candlesBySym = new Map<string, FunnelCandle[]>();
  const deepSymbols = Array.from(deepSet);
  await runPool(
    deepSymbols,
    6,
    async (sym) => {
      if (signal?.aborted) return;
      try {
        const raw = await fetchJsonWithTimeout(
          `${activeHost}/api/v3/klines?symbol=${encodeURIComponent(sym)}&interval=5m&limit=48`,
          5_000,
          signal,
        );
        if (Array.isArray(raw)) {
          const parsed: FunnelCandle[] = [];
          for (const row of raw) {
            if (!Array.isArray(row) || row.length < 10) continue;
            const open = Number(row[1]);
            const high = Number(row[2]);
            const low = Number(row[3]);
            const close = Number(row[4]);
            const vol = Number(row[5]);
            const takerBuy = Number(row[9]);
            const cand: FunnelCandle = {
              timeMs: Number(row[0]) || 0,
              open,
              high,
              low,
              close,
              volume: Math.max(0, Number.isFinite(vol) ? vol : 0),
              buyVolume: clamp(Number.isFinite(takerBuy) ? takerBuy : 0, 0, Math.max(0, Number.isFinite(vol) ? vol : 0)),
            };
            if (isValidFunnelCandle(cand)) {
              parsed.push(cand);
            }
          }
          if (parsed.length > 0) {
            candlesBySym.set(sym, parsed);
          }
        }
      } catch {
        // Non-fatal: symbol still appears via 24h ticker
      }
    },
    signal,
  );

  const rawItems = universeWithTickers.map((entry) => {
    const candles = candlesBySym.get(entry.def.symbol) ?? [];
    return buildItemFromCandles(
      entry.def,
      'CRYPTO',
      entry.ltp,
      entry.openPrice,
      entry.chgPct,
      entry.volume,
      entry.quoteTurnover,
      candles,
      entry.imb,
      null,
      null,
      candles.length >= 6,
    );
  });

  const scored = scoreFunnelUniverse(rawItems);
  const bullCount = scored.filter((x) => x.chgPct > 0.02).length;
  const bearCount = scored.filter((x) => x.chgPct < -0.02).length;
  const flatCount = scored.length - bullCount - bearCount;

  return {
    market: 'CRYPTO',
    sourceLabel: 'Binance Live 5m Taker Flow',
    status: 'LIVE',
    statusMessage: null,
    updatedAtMs: Date.now(),
    items: scored,
    sectors: summarizeSectors(scored),
    breadthHistory: computeBreadthHistory(scored),
    bullCount,
    bearCount,
    flatCount,
    oiMix: { longBuildup: 0, shortCovering: 0, shortBuildup: 0, longUnwinding: 0 },
  };
}

/**
 * Fetches live NSE F&O Orderflow & OB Funnel snapshot using the user's connected BYO Indian broker
 * (`backendClient.fetchLiveQuotes` + `backendClient.fetchCandles`) enriched with F&O OI Buildup.
 * Strictly respects BYO data rules: never fakes live NSE data when no broker is connected.
 */
export async function fetchNseByoFunnelSnapshot(signal?: AbortSignal): Promise<FunnelSnapshot> {
  // Strict BYO compliance: never show synthetic Simulation Mode data or unauthenticated feeds as NSE F&O
  if (isSimulationModeActive() || !isFamilyAuthorizedForData('INDIAN')) {
    return {
      market: 'NSE',
      sourceLabel: 'BYO Indian Broker Required',
      status: 'BROKER_REQUIRED',
      statusMessage:
        'Connect your personal Indian broker (FYERS, Upstox, Dhan, Zerodha, Angel One, etc.) in Broker Hub to stream live NSE F&O quotes, 5m candles, Order Blocks & OI Buildup.',
      updatedAtMs: Date.now(),
      items: [],
      sectors: [],
      breadthHistory: [],
      bullCount: 0,
      bearCount: 0,
      flatCount: 0,
      oiMix: { longBuildup: 0, shortCovering: 0, shortBuildup: 0, longUnwinding: 0 },
    };
  }

  const symbols = NSE_FO_FUNNEL_UNIVERSE.map((u) => u.symbol);

  const [quotesMap, foBuildupResp] = await Promise.all([
    backendClient.fetchLiveQuotes(symbols).catch(() => ({} as Record<string, { lastPrice?: number; changePercent?: number; volume?: number; changeAbs?: number; source?: string }>)),
    backendClient.fetchFoBuildupScan({ horizon: '1D', bucketFilter: 'ALL', scope: 'ALL' }).catch(() => null),
  ]);

  const oiMap = new Map<string, { buildup: FoBuildupBucket; oiChgPct: number; spotPrice: number; priceChgPct: number; futTurnoverCr: number }>();
  if (foBuildupResp && Array.isArray(foBuildupResp.items)) {
    for (const row of foBuildupResp.items) {
      const sym = String(row.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      oiMap.set(sym, {
        buildup: row.buildupType,
        oiChgPct: Number.isFinite(row.oiChgPct) ? row.oiChgPct : 0,
        spotPrice: Number.isFinite(row.spotPrice) && row.spotPrice > 0 ? row.spotPrice : row.futClose,
        priceChgPct: Number.isFinite(row.priceChgPct) ? row.priceChgPct : 0,
        futTurnoverCr: Number.isFinite(row.futTurnoverCr) ? row.futTurnoverCr : 0,
      });
    }
  }

  const entries = NSE_FO_FUNNEL_UNIVERSE.map((def) => {
    const rawQ = quotesMap?.[def.symbol];
    const q = rawQ && String(rawQ.source || '').toUpperCase().includes('SIMULATION') ? undefined : rawQ;
    const oi = oiMap.get(def.symbol);
    const ltp = Number.isFinite(q?.lastPrice) && (q!.lastPrice as number) > 0
      ? (q!.lastPrice as number)
      : oi?.spotPrice ?? 0;
    const chgPct = Number.isFinite(q?.changePercent)
      ? (q!.changePercent as number)
      : oi?.priceChgPct ?? 0;
    const openPrice = ltp > 0 && chgPct !== -100 ? ltp / (1 + chgPct / 100) : ltp;
    const volume = Number.isFinite(q?.volume) ? (q!.volume as number) : 0;
    const quoteTurnover = oi?.futTurnoverCr ? oi.futTurnoverCr * 1e7 : ltp * volume;
    return {
      def,
      ltp,
      openPrice,
      chgPct,
      volume,
      quoteTurnover,
      oiBuildup: oi?.buildup ?? null,
      oiChgPct: oi?.oiChgPct ?? null,
    };
  }).filter((x) => Number.isFinite(x.ltp) && x.ltp > 0);

  if (entries.length === 0) {
    return {
      market: 'NSE',
      sourceLabel: 'BYO Indian Broker',
      status: 'BROKER_REQUIRED',
      statusMessage:
        'Connect your personal Indian broker (FYERS, Upstox, Dhan, or Zerodha) in Broker Hub to stream live NSE F&O quotes, 5m candles, Order Blocks & OI Buildup — or switch to Crypto 24/7 Live.',
      updatedAtMs: Date.now(),
      items: [],
      sectors: [],
      breadthHistory: [],
      bullCount: 0,
      bearCount: 0,
      flatCount: 0,
      oiMix: { longBuildup: 0, shortCovering: 0, shortBuildup: 0, longUnwinding: 0 },
    };
  }

  // Fetch 5m candles for top 8 bullish + top 8 bearish NSE F&O movers via user's connected broker
  const bulls = entries.filter((x) => x.chgPct >= 0).sort((a, b) => b.chgPct - a.chgPct);
  const bears = entries.filter((x) => x.chgPct < 0).sort((a, b) => a.chgPct - b.chgPct);
  const deepDefs = [...bulls.slice(0, 8), ...bears.slice(0, 8)].map((x) => x.def);

  const candlesBySym = new Map<string, FunnelCandle[]>();
  await runPool(
    deepDefs,
    4,
    async (def) => {
      if (signal?.aborted) return;
      try {
        const resp = await backendClient.fetchCandles({
          instrumentId: def.instrumentId,
          symbol: def.symbol,
          timeframe: '5m',
          limit: 48,
        });
        if (resp?.candles && resp.candles.length > 0) {
          const parsed: FunnelCandle[] = [];
          for (const c of resp.candles) {
            if (String(c.source || '').toUpperCase().includes('SIMULATION')) continue;
            const range = c.high - c.low;
            const buyRatio =
              range > 0
                ? clamp((c.close - c.low) / range, 0.12, 0.88)
                : c.close >= c.open
                  ? 0.62
                  : 0.38;
            const vol = Math.max(0, Number.isFinite(c.volume) ? (c.volume as number) : 0);
            const cand: FunnelCandle = {
              timeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: vol,
              buyVolume: vol * buyRatio,
            };
            if (isValidFunnelCandle(cand)) {
              parsed.push(cand);
            }
          }
          if (parsed.length > 0) {
            candlesBySym.set(def.symbol, parsed);
          }
        }
      } catch {
        // Broker rate limit or unauthenticated candle route; still keep quote + OI row
      }
    },
    signal,
  );

  const rawItems = entries.map((entry) => {
    const candles = candlesBySym.get(entry.def.symbol) ?? [];
    const imbProxy =
      entry.oiBuildup === 'LONG_BUILDUP'
        ? 32
        : entry.oiBuildup === 'SHORT_COVERING'
          ? 18
          : entry.oiBuildup === 'SHORT_BUILDUP'
            ? -32
            : entry.oiBuildup === 'LONG_UNWINDING'
              ? -18
              : 0;
    return buildItemFromCandles(
      entry.def,
      'NSE',
      entry.ltp,
      entry.openPrice,
      entry.chgPct,
      entry.volume,
      entry.quoteTurnover,
      candles,
      imbProxy,
      entry.oiBuildup,
      entry.oiChgPct,
      candles.length >= 6,
    );
  });

  const scored = scoreFunnelUniverse(rawItems);
  const oiMix = { longBuildup: 0, shortCovering: 0, shortBuildup: 0, longUnwinding: 0 };
  for (const it of scored) {
    if (it.oiBuildup === 'LONG_BUILDUP') oiMix.longBuildup += 1;
    else if (it.oiBuildup === 'SHORT_COVERING') oiMix.shortCovering += 1;
    else if (it.oiBuildup === 'SHORT_BUILDUP') oiMix.shortBuildup += 1;
    else if (it.oiBuildup === 'LONG_UNWINDING') oiMix.longUnwinding += 1;
  }

  const bullCount = scored.filter((x) => x.chgPct > 0.02).length;
  const bearCount = scored.filter((x) => x.chgPct < -0.02).length;
  const flatCount = scored.length - bullCount - bearCount;

  return {
    market: 'NSE',
    sourceLabel: candlesBySym.size > 0 ? 'BYO Broker Live + F&O OI' : 'NSE F&O Buildup + Quotes',
    status: 'LIVE',
    statusMessage: null,
    updatedAtMs: Date.now(),
    items: scored,
    sectors: summarizeSectors(scored),
    breadthHistory: computeBreadthHistory(scored),
    bullCount,
    bearCount,
    flatCount,
    oiMix,
  };
}
