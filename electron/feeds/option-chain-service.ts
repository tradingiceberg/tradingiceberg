/**
 * High-Performance Pure TypeScript Real-Time Option Chain Service
 * (Strict BYO-Broker Mode: Zero public scrapers, Zero synthetic random data).
 *
 * Supported Providers:
 *  - FYERS / NSE India (when user connects their personal FYERS OAuth account):
 *    Official FYERS API v3 `GET https://api-t1.fyers.in/data/options-chain-v3`
 *  - Exact Black-Scholes Greeks, Newton-Bisection IV solver, Max Pain, PCR,
 *    OI Support/Resistance Walls, and Dealer GEX / Gamma Flip calculations.
 */

import type { FeedFetchFn } from './types';
import type { FyersCredentials } from './fyers-rest-adapter';

export interface OptionContractQuoteDTO {
  symbol: string;
  strike: number;
  side: 'CALL' | 'PUT';
  expiry: string;
  expiryDateFormatted: string;
  dte: number;
  ltp: number;
  bid: number;
  ask: number;
  iv: number;
  delta: number;
  theta: number;
  gamma: number;
  vega: number;
  oi: number;
  oiChange: number;
  oiChangePct: number;
  volume: number;
  isItm: boolean;
}

export interface OptionStrikeRowDTO {
  strike: number;
  isAtm: boolean;
  distanceFromSpotPct: number;
  call: OptionContractQuoteDTO;
  put: OptionContractQuoteDTO;
}

export interface OptionExpiryMetaDTO {
  code: string;
  formatted: string;
  dte: number;
  label?: string;
}

export interface OptionChainSnapshotDTO {
  underlying: string;
  provider: string;
  exchange: string;
  spotPrice: number;
  spotChange24hPct: number;
  status: 'LIVE' | 'DELAYED' | 'STALE' | 'PARTIAL' | 'UNAVAILABLE';
  statusReason: string | null;
  coverageStatus: 'FULL' | 'PARTIAL' | 'UNAVAILABLE';
  availableExpiries: string[];
  availableExpiriesMeta: OptionExpiryMetaDTO[];
  selectedExpiry: string;
  dte: number;
  strikes: OptionStrikeRowDTO[];
  totalCallOi: number;
  totalPutOi: number;
  pcrRatio: number;
  maxPainStrike: number | null;
  gammaFlipStrike: number | null;
  estimatedGammaFlipStrike: number | null;
  callGammaWallStrike: number | null;
  callGexWallStrike: number | null;
  putGammaWallStrike: number | null;
  putGexWallStrike: number | null;
  netGexUsd: number;
  contractMultiplier: number;
  quoteCurrency: string;
  updatedAtMs: number;
  source: string;
  dataProvenance: 'EXCHANGE_REAL' | 'UNAVAILABLE';
  isStale: boolean;
  priceStatus: 'LIVE' | 'DELAYED' | 'UNAVAILABLE';
  ivStatus: 'LIVE' | 'MODELLED' | 'UNAVAILABLE';
  oiStatus: 'LIVE' | 'DELAYED' | 'UNAVAILABLE';
  gexStatus: 'LIVE' | 'MODELLED' | 'UNAVAILABLE';
  providerTimestampMs: number | null;
  observationTimeStatus: 'CONFIRMED' | 'UNKNOWN' | 'UNAVAILABLE';
}

export interface OptionChainQueryParams {
  underlying?: string;
  provider?: string;
  expiry?: string;
  spot_price?: number;
}

export interface OptionChainServiceOptions {
  fetchFn?: FeedFetchFn;
  getFyersCredentials?: () => FyersCredentials | null;
  /** Optional Insiderview Cloudflare Worker URL for centralized FYERS auto-token option chain fallback */
  centralCloudWorkerUrl?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
}

const DEFAULT_TIMEOUT_MS = 7_000;
const DEFAULT_CACHE_TTL_MS = 2_000;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MONTH_MAP: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const FYERS_INDEX_MAP: Record<string, string> = {
  NIFTY: 'NSE:NIFTY50-INDEX',
  NIFTY50: 'NSE:NIFTY50-INDEX',
  BANKNIFTY: 'NSE:NIFTYBANK-INDEX',
  NIFTYBANK: 'NSE:NIFTYBANK-INDEX',
  FINNIFTY: 'NSE:FINNIFTY-INDEX',
  MIDCPNIFTY: 'NSE:MIDCPNIFTY-INDEX',
  NIFTYNXT50: 'NSE:NIFTYNXT50-INDEX',
};

const NSE_LOT_SIZE_MAP: Record<string, number> = {
  NIFTY: 75,
  BANKNIFTY: 30,
  FINNIFTY: 65,
  MIDCPNIFTY: 120,
  NIFTYNXT50: 25,
  RELIANCE: 500,
  TCS: 175,
  HDFCBANK: 550,
  ICICIBANK: 700,
  INFY: 400,
  SBIN: 750,
  BHARTIARTL: 475,
  ITC: 1600,
  LT: 150,
  AXISBANK: 625,
  KOTAKBANK: 400,
  MARUTI: 50,
  BAJFINANCE: 125,
  SUNPHARMA: 350,
  TITAN: 175,
  TATASTEEL: 5500,
  ADANIENT: 300,
  ADANIPORTS: 400,
  'M&M': 175,
  HINDUNILVR: 300,
  WIPRO: 3000,
  HCLTECH: 350,
  NTPC: 1500,
  POWERGRID: 1800,
  ASIANPAINT: 200,
  TATAMOTORS: 550,
  ULTRACEMCO: 50,
  INDUSINDBK: 500,
  TECHM: 600,
  JSWSTEEL: 675,
  COALINDIA: 2100,
  ONGC: 2250,
  BPCL: 1800,
  DRREDDY: 625,
  CIPLA: 325,
  BAJAJFINSV: 500,
  PERSISTENT: 100,
};

const INV_SQRT_2PI = 0.3989422804014327;

// ============================================================================
// Pure Mathematical Black-Scholes & Institutional Analytics Helpers
// ============================================================================

export function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

/** High-precision Abramowitz-Stegun 7.1.26 cumulative normal distribution (max error < 7.5e-8). */
export function normCdf(x: number): number {
  if (!Number.isFinite(x)) return 0.5;
  if (x < -10) return 0;
  if (x > 10) return 1;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const y =
    1.0 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return 0.5 * (1.0 + sign * y);
}

export interface BsGreeksResult {
  price: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

/**
 * Exact Black-Scholes price & Greeks.
 * @param spot Underlying spot price (S > 0)
 * @param strike Option strike price (K > 0)
 * @param dte Days to expiration (clamped >= 1/1440 to prevent expiry-minute singularities)
 * @param ivPct Implied volatility in percent (e.g. 18.5 = 18.5%)
 * @param isCall true for Call, false for Put
 * @param riskFreeRate Annualized continuously compounded rate (0.065 for INR/NSE, 0.0 for Crypto)
 */
export function computeBlackScholesGreeks(
  spot: number,
  strike: number,
  dte: number,
  ivPct: number,
  isCall: boolean,
  riskFreeRate: number,
): BsGreeksResult {
  if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(strike) || strike <= 0) {
    return { price: 0, delta: isCall ? 0.5 : -0.5, gamma: 0, theta: 0, vega: 0 };
  }
  const T = Math.max(dte, 1 / 1440) / 365.0;
  const sigma = Math.max(0.01, Math.min(5.0, (Number.isFinite(ivPct) && ivPct > 0 ? ivPct : 35) / 100.0));
  const sqrtT = Math.sqrt(T);
  const sigmaSqrtT = sigma * sqrtT;
  const r = Number.isFinite(riskFreeRate) ? riskFreeRate : 0;

  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * T) / sigmaSqrtT;
  const d2 = d1 - sigmaSqrtT;

  const nd1 = normCdf(d1);
  const nd2 = normCdf(d2);
  const phiD1 = normPdf(d1);
  const discK = strike * Math.exp(-r * T);

  let price: number;
  let delta: number;
  let thetaAnnual: number;

  if (isCall) {
    price = Math.max(0, spot * nd1 - discK * nd2);
    delta = nd1;
    thetaAnnual = -(spot * phiD1 * sigma) / (2 * sqrtT) - r * discK * nd2;
  } else {
    const nMinusD1 = normCdf(-d1);
    const nMinusD2 = normCdf(-d2);
    price = Math.max(0, discK * nMinusD2 - spot * nMinusD1);
    delta = nd1 - 1.0;
    thetaAnnual = -(spot * phiD1 * sigma) / (2 * sqrtT) + r * discK * nMinusD2;
  }

  const gamma = phiD1 / (spot * sigmaSqrtT);
  const vega = (spot * phiD1 * sqrtT) / 100.0;
  const theta = thetaAnnual / 365.0;

  return {
    price: roundNum(price, spot >= 100 ? 2 : 4),
    delta: roundNum(delta, 4),
    // Keep 8 decimals for high-priced assets (e.g. BTC ~$100k where ATM gamma is ~2.8e-5) so GEX never truncates OTM wings
    gamma: roundNum(gamma, spot >= 10000 ? 8 : spot >= 1000 ? 7 : 5),
    theta: roundNum(theta, spot >= 10 ? 2 : 4),
    vega: roundNum(vega, spot >= 10 ? 2 : 4),
  };
}

/**
 * Fast Newton-Raphson + Bisection implied volatility solver (returns IV in percent, e.g. 16.4).
 * Returns 0 if market price is below intrinsic value or unsolvable.
 */
export function solveImpliedVolatilityPct(
  marketPrice: number,
  spot: number,
  strike: number,
  dte: number,
  isCall: boolean,
  riskFreeRate: number,
): number {
  if (
    !Number.isFinite(marketPrice) ||
    marketPrice <= 0 ||
    !Number.isFinite(spot) ||
    spot <= 0 ||
    !Number.isFinite(strike) ||
    strike <= 0
  ) {
    return 0;
  }

  const T = Math.max(dte, 1 / 1440) / 365.0;
  const sqrtT = Math.sqrt(T);
  const discK = strike * Math.exp(-riskFreeRate * T);
  const intrinsic = isCall ? Math.max(0, spot - discK) : Math.max(0, discK - spot);
  const upperBound = isCall ? spot : discK;
  if (marketPrice <= intrinsic + 1e-6 || marketPrice >= upperBound - 1e-6) {
    return 0;
  }

  let lo = 0.01;
  let hi = 4.0;
  let sigma = Math.min(2.0, Math.max(0.1, Math.sqrt((2 * Math.PI) / T) * (marketPrice / spot)));
  const priceTol = Math.max(1e-6, marketPrice * 1e-4);
  let lastDiff = Infinity;

  for (let i = 0; i < 20; i += 1) {
    const sSqrtT = sigma * sqrtT;
    const d1 = (Math.log(spot / strike) + (riskFreeRate + 0.5 * sigma * sigma) * T) / sSqrtT;
    const d2 = d1 - sSqrtT;
    const modelPrice = isCall
      ? spot * normCdf(d1) - discK * normCdf(d2)
      : discK * normCdf(-d2) - spot * normCdf(-d1);
    const diff = modelPrice - marketPrice;
    lastDiff = Math.abs(diff);

    if (lastDiff < priceTol) {
      return roundNum(sigma * 100, 2);
    }

    if (diff > 0) hi = sigma;
    else lo = sigma;

    const rawVega = spot * normPdf(d1) * sqrtT;
    if (rawVega > 1e-6) {
      const next = sigma - diff / rawVega;
      sigma = next > lo && next < hi ? next : 0.5 * (lo + hi);
    } else {
      sigma = 0.5 * (lo + hi);
    }
  }

  // Only return solved IV if convergence reached reasonable precision
  if (lastDiff > Math.max(0.02, marketPrice * 0.05)) {
    return 0;
  }
  return roundNum(sigma * 100, 2);
}

/**
 * Exact Max Pain strike: minimizes aggregate intrinsic payout to option buyers across all strikes.
 */
export function computeMaxPainStrike(
  strikes: ReadonlyArray<{ strike: number; callOi: number; putOi: number }>,
  spotPrice: number,
): number | null {
  if (strikes.length === 0) return null;
  let totalOi = 0;
  for (let i = 0; i < strikes.length; i += 1) {
    totalOi += strikes[i].callOi + strikes[i].putOi;
  }
  if (totalOi <= 0) return null;

  let bestStrike: number | null = null;
  let minPayout = Number.POSITIVE_INFINITY;

  for (let i = 0; i < strikes.length; i += 1) {
    const testSpot = strikes[i].strike;
    let payout = 0;
    for (let j = 0; j < strikes.length; j += 1) {
      const s = strikes[j];
      if (testSpot > s.strike && s.callOi > 0) {
        payout += (testSpot - s.strike) * s.callOi;
      } else if (testSpot < s.strike && s.putOi > 0) {
        payout += (s.strike - testSpot) * s.putOi;
      }
    }
    if (
      payout < minPayout - 1e-9 ||
      (Math.abs(payout - minPayout) <= 1e-9 &&
        bestStrike !== null &&
        Math.abs(testSpot - spotPrice) < Math.abs(bestStrike - spotPrice))
    ) {
      minPayout = payout;
      bestStrike = testSpot;
    }
  }

  return bestStrike;
}

export interface ChainAnalyticsSummary {
  totalCallOi: number;
  totalPutOi: number;
  pcrRatio: number;
  maxPainStrike: number | null;
  callOiWallStrike: number | null;
  putOiWallStrike: number | null;
  callGexWallStrike: number | null;
  putGexWallStrike: number | null;
  gammaFlipStrike: number | null;
  netGexUsd: number;
}

export function computeChainAnalytics(
  rows: readonly OptionStrikeRowDTO[],
  spotPrice: number,
  contractMultiplier: number,
): ChainAnalyticsSummary {
  let totalCallOi = 0;
  let totalPutOi = 0;

  let maxOverheadCallOi = 0;
  let callOiWallStrike: number | null = null;
  let globalMaxCallOi = 0;
  let globalCallWall: number | null = null;

  let maxFloorPutOi = 0;
  let putOiWallStrike: number | null = null;
  let globalMaxPutOi = 0;
  let globalPutWall: number | null = null;

  let maxCallGex = 0;
  let callGexWallStrike: number | null = null;
  let minPutGex = 0;
  let putGexWallStrike: number | null = null;
  let netGexUsd = 0;

  const maxPainInputs: Array<{ strike: number; callOi: number; putOi: number }> = [];
  const strikeNetGex: Array<{ strike: number; netGex: number }> = [];
  const spotSq01 = spotPrice > 0 ? spotPrice * spotPrice * 0.01 : 0;
  const mult = contractMultiplier > 0 ? contractMultiplier : 1;

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const cOi = Math.max(0, Number.isFinite(r.call.oi) ? r.call.oi : 0);
    const pOi = Math.max(0, Number.isFinite(r.put.oi) ? r.put.oi : 0);
    totalCallOi += cOi;
    totalPutOi += pOi;

    maxPainInputs.push({ strike: r.strike, callOi: cOi, putOi: pOi });

    if (cOi > globalMaxCallOi) {
      globalMaxCallOi = cOi;
      globalCallWall = r.strike;
    }
    if ((!spotPrice || r.strike >= spotPrice) && cOi > maxOverheadCallOi) {
      maxOverheadCallOi = cOi;
      callOiWallStrike = r.strike;
    }

    if (pOi > globalMaxPutOi) {
      globalMaxPutOi = pOi;
      globalPutWall = r.strike;
    }
    if ((!spotPrice || r.strike <= spotPrice) && pOi > maxFloorPutOi) {
      maxFloorPutOi = pOi;
      putOiWallStrike = r.strike;
    }

    const cGamma = Math.max(0, Number.isFinite(r.call.gamma) ? r.call.gamma : 0);
    const pGamma = Math.max(0, Number.isFinite(r.put.gamma) ? r.put.gamma : 0);
    const cGex = cGamma * cOi * mult * spotSq01;
    const pGex = -pGamma * pOi * mult * spotSq01;
    const nGex = cGex + pGex;

    netGexUsd += nGex;
    strikeNetGex.push({ strike: r.strike, netGex: nGex });

    if (cGex > maxCallGex) {
      maxCallGex = cGex;
      callGexWallStrike = r.strike;
    }
    if (pGex < minPutGex) {
      minPutGex = pGex;
      putGexWallStrike = r.strike;
    }
  }

  if (callOiWallStrike === null) callOiWallStrike = globalCallWall;
  if (putOiWallStrike === null) putOiWallStrike = globalPutWall;

  // Locate zero-crossing of net GEX closest to spot (handles both sign-flips and exact-zero strikes cleanly)
  let gammaFlipStrike: number | null = null;
  let bestFlipDist = Number.POSITIVE_INFINITY;
  let prevNonZero: { strike: number; netGex: number } | null = null;
  let exactZeroJustRecorded = false;
  for (let i = 0; i < strikeNetGex.length; i += 1) {
    const cur = strikeNetGex[i];
    if (cur.netGex === 0) {
      if (prevNonZero !== null && i + 1 < strikeNetGex.length && strikeNetGex[i + 1].netGex * prevNonZero.netGex < 0) {
        const dist = spotPrice > 0 ? Math.abs(cur.strike - spotPrice) : Math.abs(i - strikeNetGex.length / 2);
        if (dist < bestFlipDist) {
          bestFlipDist = dist;
          gammaFlipStrike = cur.strike;
        }
        exactZeroJustRecorded = true;
      }
      continue;
    }
    if (!exactZeroJustRecorded && prevNonZero !== null && prevNonZero.netGex * cur.netGex < 0) {
      const ratio = Math.abs(prevNonZero.netGex) / (Math.abs(prevNonZero.netGex) + Math.abs(cur.netGex));
      const cross = prevNonZero.strike + (cur.strike - prevNonZero.strike) * ratio;
      const dist = spotPrice > 0 ? Math.abs(cross - spotPrice) : Math.abs(i - strikeNetGex.length / 2);
      if (dist < bestFlipDist) {
        bestFlipDist = dist;
        gammaFlipStrike = roundNum(cross, spotPrice >= 100 ? 0 : 2);
      }
    }
    exactZeroJustRecorded = false;
    prevNonZero = cur;
  }

  const pcrRatio = totalCallOi > 0 ? roundNum(totalPutOi / totalCallOi, 2) : 0;
  const maxPainStrike = computeMaxPainStrike(maxPainInputs, spotPrice);

  return {
    totalCallOi: roundNum(totalCallOi, 2),
    totalPutOi: roundNum(totalPutOi, 2),
    pcrRatio,
    maxPainStrike,
    callOiWallStrike,
    putOiWallStrike,
    callGexWallStrike,
    putGexWallStrike,
    gammaFlipStrike,
    netGexUsd: roundNum(netGexUsd, 2),
  };
}

// ============================================================================
// Date & Formatting Utilities
// ============================================================================

function roundNum(val: number, decimals: number): number {
  if (!Number.isFinite(val)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

/** Parse NSE expiry string like `08-Dec-2026` or `08-12-2026` -> UTC ms at 10:00 UTC (15:30 IST). */
function parseNseExpiryMs(dateStr: string): number {
  const clean = dateStr.trim();
  const mText = clean.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (mText) {
    const day = parseInt(mText[1], 10);
    const mon = MONTH_MAP[mText[2].toUpperCase()] ?? 0;
    const year = parseInt(mText[3], 10);
    return Date.UTC(year, mon, day, 10, 0, 0);
  }
  const mNum = clean.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (mNum) {
    const day = parseInt(mNum[1], 10);
    const mon = parseInt(mNum[2], 10) - 1;
    const year = parseInt(mNum[3], 10);
    return Date.UTC(year, mon, day, 10, 0, 0);
  }
  const parsed = Date.parse(clean);
  return Number.isFinite(parsed) ? parsed : Date.now() + 86_400_000;
}

function formatExpiryReadable(ms: number): string {
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mon = MONTH_NAMES[d.getUTCMonth()] ?? 'Jan';
  const yyyy = d.getUTCFullYear();
  return `${dd} ${mon} ${yyyy}`;
}

function computeDte(expiryMs: number, nowMs: number): number {
  const diffDays = (expiryMs - nowMs) / 86_400_000;
  if (!Number.isFinite(diffDays) || diffDays <= 0) return 0;
  return roundNum(diffDays, 4);
}

function normalizeUnderlyingSymbol(raw?: string): string {
  if (!raw) return 'BTC';
  let clean = raw.trim().toUpperCase();
  clean = clean.replace(/^(?:NSE:|BSE:|MCX:|FYERS:|BINANCE:|BINANCE_SPOT:|BINANCE_FUTURES:|COINDCX:|COINDCX_SPOT:|COINDCX_FUTURES:|DERIBIT:)(?:INDEX:|STOCK:|FUTURES:|SPOT:|OPTIONS:)?/i, '');
  clean = clean.replace(/-INDEX$|-EQ$/i, '');
  clean = clean.replace(/^B-/, '');
  clean = clean.replace(/[_-]?(?:USDT|USDC|USD|PERP)$/i, '');
  if (clean === 'NIFTY50' || clean === 'NIFTY 50') return 'NIFTY';
  if (clean === 'NIFTYBANK' || clean === 'NIFTY BANK') return 'BANKNIFTY';
  if (clean === 'NIFTY FIN SERVICE' || clean === 'NIFTYFINSERVICE') return 'FINNIFTY';
  return clean || 'BTC';
}

function resolveFyersOptionSymbol(underlying: string): string {
  const clean = normalizeUnderlyingSymbol(underlying);
  if (FYERS_INDEX_MAP[clean]) return FYERS_INDEX_MAP[clean];
  return `NSE:${clean}-EQ`;
}

// ============================================================================
// Raw Provider Types
// ============================================================================

interface FyersOptionChainLeg {
  symbol?: string;
  option_type?: string;
  strike_price?: number;
  ltp?: number;
  ltpch?: number;
  ltpchp?: number;
  bid?: number;
  ask?: number;
  oi?: number;
  oich?: number;
  oichp?: number;
  volume?: number;
  iv?: number;
}

interface FyersExpiryEntry {
  date?: string;
  expiry?: number | string;
  expiry_flag?: string;
}

// ============================================================================
// OptionChainService Implementation
// ============================================================================

export class OptionChainService {
  private readonly fetchFn: FeedFetchFn;
  private readonly getFyersCredentials?: () => FyersCredentials | null;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;

  private readonly snapshotCache = new Map<string, { atMs: number; data: OptionChainSnapshotDTO }>();
  private readonly inFlightRequests = new Map<string, Promise<OptionChainSnapshotDTO>>();

  private readonly fyersExpiryCache = new Map<
    string,
    { atMs: number; entries: Array<OptionExpiryMetaDTO & { timestamp?: string | number }> }
  >();

  private setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > maxSize) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  constructor(options: OptionChainServiceOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.getFyersCredentials = options.getFyersCredentials;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  public clearCache(): void {
    this.snapshotCache.clear();
    this.fyersExpiryCache.clear();
  }

  private createUnavailableSnapshot(
    underlying: string,
    provider: string,
    reason: string,
    spotPrice = 0,
  ): OptionChainSnapshotDTO {
    const isNse = provider === 'NSE' || provider === 'FYERS';
    return {
      underlying,
      provider,
      exchange: provider,
      spotPrice: Number.isFinite(spotPrice) && spotPrice > 0 ? spotPrice : 0,
      spotChange24hPct: 0,
      status: 'UNAVAILABLE',
      statusReason: reason,
      coverageStatus: 'UNAVAILABLE',
      availableExpiries: [],
      availableExpiriesMeta: [],
      selectedExpiry: '',
      dte: 0,
      strikes: [],
      totalCallOi: 0,
      totalPutOi: 0,
      pcrRatio: 0,
      maxPainStrike: null,
      gammaFlipStrike: null,
      estimatedGammaFlipStrike: null,
      callGammaWallStrike: null,
      callGexWallStrike: null,
      putGammaWallStrike: null,
      putGexWallStrike: null,
      netGexUsd: 0,
      contractMultiplier: isNse ? (NSE_LOT_SIZE_MAP[underlying] ?? 1) : 1,
      quoteCurrency: isNse ? 'INR' : 'USD',
      updatedAtMs: Date.now(),
      source: 'NONE',
      dataProvenance: 'UNAVAILABLE',
      isStale: false,
      priceStatus: 'UNAVAILABLE',
      ivStatus: 'UNAVAILABLE',
      oiStatus: 'UNAVAILABLE',
      gexStatus: 'UNAVAILABLE',
      providerTimestampMs: null,
      observationTimeStatus: 'UNAVAILABLE',
    };
  }

  /**
   * Main entrypoint for real-time Option Chain data.
   * Strictly supports ONLY `FYERS` / `NSE` and `COINDCX`.
   */
  public async getOptionChain(params: OptionChainQueryParams): Promise<OptionChainSnapshotDTO> {
    const rawProv = String(params.provider || 'COINDCX').trim().toUpperCase();
    const provider: 'FYERS' | 'NSE' | 'COINDCX' =
      rawProv === 'FYERS'
        ? 'FYERS'
        : rawProv === 'NSE'
          ? 'NSE'
          : 'COINDCX';

    const underlying = normalizeUnderlyingSymbol(
      params.underlying || (provider === 'NSE' || provider === 'FYERS' ? 'NIFTY' : 'BTC'),
    );
    const expiry = (params.expiry || '').trim();
    const cacheKey = `${provider}::${underlying}::${expiry}`;
    const nowMs = Date.now();

    const cached = this.snapshotCache.get(cacheKey);
    if (cached && nowMs - cached.atMs < this.cacheTtlMs) {
      return cached.data;
    }

    const existingFlight = this.inFlightRequests.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = (async (): Promise<OptionChainSnapshotDTO> => {
      try {
        let snapshot: OptionChainSnapshotDTO;
        if (provider === 'FYERS' || provider === 'NSE') {
          snapshot = await this.fetchNseOrFyersOptionChain(underlying, expiry, params.spot_price);
        } else {
          // Strict BYO-Broker Mode: public Deribit & CoinDCX RT scraping removed.
          snapshot = this.createUnavailableSnapshot(
            underlying,
            provider,
            `Connect your own broker account in Broker Hub to stream live ${underlying} options.`,
            params.spot_price,
          );
        }

        if (snapshot.status !== 'UNAVAILABLE') {
          const resolvedKey = `${provider}::${underlying}::${snapshot.selectedExpiry}`;
          // Avoid poisoning cache under requestedExpiry if provider fell back to a different expiry
          const expiryMatched =
            !expiry ||
            snapshot.selectedExpiry.toUpperCase() === expiry.toUpperCase();
          if (expiryMatched) {
            this.setBoundedCache(this.snapshotCache, cacheKey, { atMs: Date.now(), data: snapshot }, 64);
          }
          if (snapshot.selectedExpiry) {
            this.setBoundedCache(this.snapshotCache, resolvedKey, { atMs: Date.now(), data: snapshot }, 64);
          }
        } else if (cached && cached.data.strikes.length > 0 && Date.now() - cached.atMs < 60_000) {
          // Preserve last real snapshot during transient network hiccup instead of flashing empty
          return { ...cached.data, isStale: true, status: 'STALE' };
        }
        return snapshot;
      } catch (err) {
        if (cached && cached.data.strikes.length > 0 && Date.now() - cached.atMs < 60_000) {
          return { ...cached.data, isStale: true, status: 'STALE' };
        }
        const msg = err instanceof Error ? err.message : String(err);
        return this.createUnavailableSnapshot(
          underlying,
          provider,
          `Failed to fetch live option chain from ${provider}: ${msg}`,
          params.spot_price,
        );
      } finally {
        this.inFlightRequests.delete(cacheKey);
      }
    })();

    this.inFlightRequests.set(cacheKey, promise);
    return promise;
  }

  // ==========================================================================
  // 1. FYERS API v3 (Primary Authenticated) + NSE India v3 (Zero-Auth Live)
  // ==========================================================================

  private getFyersAuthHeader(): string | null {
    const creds = this.getFyersCredentials?.();
    if (!creds?.appId || !creds?.accessToken) return null;
    const appId = creds.appId.trim();
    const token = creds.accessToken.trim();
    if (!appId || !token) return null;
    return token.includes(':') ? token : `${appId}:${token}`;
  }

  private async fetchNseOrFyersOptionChain(
    underlying: string,
    requestedExpiry: string,
    spotHint?: number,
  ): Promise<OptionChainSnapshotDTO> {
    const authHeader = this.getFyersAuthHeader();
    if (authHeader) {
      const fyersResult = await this.fetchFyersV3OptionChain(underlying, requestedExpiry, authHeader, spotHint);
      if (fyersResult && fyersResult.strikes.length > 0) {
        return fyersResult;
      }
    }

    // Strict BYO-Broker Mode: Central Cloud Hub & NSE website scrapers permanently removed.
    return this.createUnavailableSnapshot(
      underlying,
      authHeader ? 'FYERS' : 'NSE',
      `Connect your personal FYERS broker account in Broker Hub to load live ${underlying} Option Chain.`,
      spotHint,
    );
  }

  private async fetchFyersV3OptionChain(
    underlying: string,
    requestedExpiry: string,
    authHeader: string,
    spotHint?: number,
  ): Promise<OptionChainSnapshotDTO | null> {
    try {
      const fyersSymbol = resolveFyersOptionSymbol(underlying);
      const buildUrl = (ts?: string | number) => {
        const q = new URLSearchParams({
          symbol: fyersSymbol,
          strikecount: '30',
        });
        if (ts !== undefined && String(ts).trim()) {
          q.set('timestamp', String(ts).trim());
        }
        return `https://api-t1.fyers.in/data/options-chain-v3?${q.toString()}`;
      };

      const fetchOnce = async (ts?: string | number) => {
        const res = await this.fetchFn(buildUrl(ts), {
          headers: {
            Authorization: authHeader,
            Accept: 'application/json',
            'User-Agent': BROWSER_UA,
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) return null;
        return (await res.json()) as {
          s?: string;
          code?: number;
          data?: {
            callOi?: number;
            putOi?: number;
            expiryData?: FyersExpiryEntry[];
            optionsChain?: FyersOptionChainLeg[];
          };
        };
      };

      // Use cached FYERS expiry timestamps to avoid 2x sequential HTTP calls on non-front expiry polls!
      const nowMs = Date.now();
      const cachedExpiries = this.fyersExpiryCache.get(underlying);
      let directTimestamp: string | number | undefined;
      if (requestedExpiry && cachedExpiries && nowMs - cachedExpiries.atMs < 300_000) {
        const hit = cachedExpiries.entries.find(
          (m) =>
            m.code.toUpperCase() === requestedExpiry.toUpperCase() ||
            m.formatted.toUpperCase() === requestedExpiry.toUpperCase(),
        );
        if (hit?.timestamp !== undefined) {
          directTimestamp = hit.timestamp;
        }
      }

      let payload = await fetchOnce(directTimestamp);
      if (!payload?.data || !Array.isArray(payload.data.optionsChain) || payload.data.optionsChain.length === 0) {
        return null;
      }

      const expiryEntries = Array.isArray(payload.data.expiryData) ? payload.data.expiryData : [];
      const expiryMetaList: Array<OptionExpiryMetaDTO & { timestamp?: string | number; ms: number }> = [];

      for (const e of expiryEntries) {
        const code = String(e.date || '').trim();
        if (!code) continue;
        const ms = parseNseExpiryMs(code);
        expiryMetaList.push({
          code,
          formatted: formatExpiryReadable(ms),
          dte: computeDte(ms, nowMs),
          label: e.expiry_flag === 'M' ? 'Monthly' : e.expiry_flag === 'W' ? 'Weekly' : undefined,
          timestamp: e.expiry,
          ms,
        });
      }
      expiryMetaList.sort((a, b) => a.ms - b.ms);
      if (expiryMetaList.length > 0) {
        this.setBoundedCache(
          this.fyersExpiryCache,
          underlying,
          { atMs: nowMs, entries: expiryMetaList },
          32,
        );
      }

      let selectedMeta = expiryMetaList[0] ?? null;
      if (requestedExpiry && expiryMetaList.length > 0) {
        const match = expiryMetaList.find(
          (m) =>
            m.code.toUpperCase() === requestedExpiry.toUpperCase() ||
            m.formatted.toUpperCase() === requestedExpiry.toUpperCase(),
        );
        if (match) {
          if (directTimestamp !== undefined && String(match.timestamp) === String(directTimestamp)) {
            selectedMeta = match;
          } else if (match !== selectedMeta && match.timestamp !== undefined) {
            const expPayload = await fetchOnce(match.timestamp);
            if (expPayload?.data?.optionsChain?.length) {
              payload = expPayload;
              selectedMeta = match;
            }
          }
        }
      }

      const rawLegs = payload?.data?.optionsChain ?? [];
      const spotLeg = rawLegs.find((l) => l.strike_price === -1 || !l.option_type);
      const spotPrice =
        Number.isFinite(Number(spotLeg?.ltp)) && Number(spotLeg?.ltp) > 0
          ? Number(spotLeg!.ltp)
          : Number.isFinite(Number(spotHint)) && Number(spotHint) > 0
            ? Number(spotHint)
            : 0;
      const spotChange24hPct = Number.isFinite(Number(spotLeg?.ltpchp)) ? roundNum(Number(spotLeg!.ltpchp), 2) : 0;

      const selectedExpiry = selectedMeta?.code ?? requestedExpiry;
      const selectedFormatted = selectedMeta?.formatted ?? selectedExpiry;
      const dte = selectedMeta?.dte ?? 1;
      // FYERS options-chain-v3 reports OI in shares/quantity (already multiplied by lot size) -> multiplier = 1
      const contractMultiplier = 1;

      const byStrike = new Map<number, { ce?: FyersOptionChainLeg; pe?: FyersOptionChainLeg }>();
      for (const leg of rawLegs) {
        const strike = Number(leg.strike_price);
        if (!Number.isFinite(strike) || strike <= 0) continue;
        const optType = String(leg.option_type || '').toUpperCase();
        if (optType !== 'CE' && optType !== 'PE') continue;
        let bucket = byStrike.get(strike);
        if (!bucket) {
          bucket = {};
          byStrike.set(strike, bucket);
        }
        if (optType === 'CE') bucket.ce = leg;
        else bucket.pe = leg;
      }

      const sortedStrikes = Array.from(byStrike.keys()).sort((a, b) => a - b);
      if (sortedStrikes.length === 0) return null;

      let closestStrike = sortedStrikes[0];
      let minDiff = Number.POSITIVE_INFINITY;
      for (const st of sortedStrikes) {
        const diff = Math.abs(st - spotPrice);
        if (diff < minDiff) {
          minDiff = diff;
          closestStrike = st;
        }
      }

      const riskFreeRate = 0.065;
      const rows: OptionStrikeRowDTO[] = sortedStrikes.map((strike) => {
        const pair = byStrike.get(strike)!;
        const call = this.buildLegQuote({
          symbol: pair.ce?.symbol || `NSE:${underlying}${selectedExpiry}${strike}CE`,
          strike,
          side: 'CALL',
          expiry: selectedExpiry,
          expiryDateFormatted: selectedFormatted,
          dte,
          spotPrice,
          ltp: Number(pair.ce?.ltp ?? 0),
          bid: Number(pair.ce?.bid ?? 0),
          ask: Number(pair.ce?.ask ?? 0),
          exchangeIvPct: Number(pair.ce?.iv ?? 0),
          oi: Number(pair.ce?.oi ?? 0),
          oiChange: Number(pair.ce?.oich ?? 0),
          oiChangePct: Number(pair.ce?.oichp ?? 0),
          volume: Number(pair.ce?.volume ?? 0),
          riskFreeRate,
        });
        const put = this.buildLegQuote({
          symbol: pair.pe?.symbol || `NSE:${underlying}${selectedExpiry}${strike}PE`,
          strike,
          side: 'PUT',
          expiry: selectedExpiry,
          expiryDateFormatted: selectedFormatted,
          dte,
          spotPrice,
          ltp: Number(pair.pe?.ltp ?? 0),
          bid: Number(pair.pe?.bid ?? 0),
          ask: Number(pair.pe?.ask ?? 0),
          exchangeIvPct: Number(pair.pe?.iv ?? 0),
          oi: Number(pair.pe?.oi ?? 0),
          oiChange: Number(pair.pe?.oich ?? 0),
          oiChangePct: Number(pair.pe?.oichp ?? 0),
          volume: Number(pair.pe?.volume ?? 0),
          riskFreeRate,
        });
        return {
          strike,
          isAtm: strike === closestStrike,
          distanceFromSpotPct: spotPrice > 0 ? roundNum(((strike - spotPrice) / spotPrice) * 100, 2) : 0,
          call,
          put,
        };
      });

      const analytics = computeChainAnalytics(rows, spotPrice, contractMultiplier);
      return {
        underlying,
        provider: 'FYERS',
        exchange: 'NSE · FYERS',
        spotPrice: roundNum(spotPrice, 2),
        spotChange24hPct,
        status: 'LIVE',
        statusReason: null,
        coverageStatus: 'FULL',
        availableExpiries: expiryMetaList.map((m) => m.code),
        availableExpiriesMeta: expiryMetaList.map(({ code, formatted, dte: mdte, label }) => ({
          code,
          formatted,
          dte: mdte,
          label,
        })),
        selectedExpiry,
        dte,
        strikes: rows,
        totalCallOi: analytics.totalCallOi,
        totalPutOi: analytics.totalPutOi,
        pcrRatio: analytics.pcrRatio,
        maxPainStrike: analytics.maxPainStrike,
        gammaFlipStrike: analytics.gammaFlipStrike,
        estimatedGammaFlipStrike: analytics.gammaFlipStrike,
        callGammaWallStrike: analytics.callOiWallStrike,
        callGexWallStrike: analytics.callGexWallStrike,
        putGammaWallStrike: analytics.putOiWallStrike,
        putGexWallStrike: analytics.putGexWallStrike,
        netGexUsd: analytics.netGexUsd,
        contractMultiplier,
        quoteCurrency: 'INR',
        updatedAtMs: nowMs,
        source: 'FYERS_V3_OPTIONS_API',
        dataProvenance: 'EXCHANGE_REAL',
        isStale: false,
        priceStatus: 'LIVE',
        ivStatus: 'MODELLED',
        oiStatus: 'LIVE',
        gexStatus: 'MODELLED',
        providerTimestampMs: nowMs,
        observationTimeStatus: 'CONFIRMED',
      };
    } catch {
      return null;
    }
  }


  // ==========================================================================
  // Shared Option Contract Quote Builder (Real Exchange Data + Exact BS Greeks)
  // ==========================================================================

  private buildLegQuote(params: {
    symbol: string;
    strike: number;
    side: 'CALL' | 'PUT';
    expiry: string;
    expiryDateFormatted: string;
    dte: number;
    spotPrice: number;
    ltp: number;
    bid: number;
    ask: number;
    exchangeIvPct: number;
    oi: number;
    oiChange: number;
    oiChangePct: number;
    volume: number;
    riskFreeRate: number;
  }): OptionContractQuoteDTO {
    const isCall = params.side === 'CALL';
    const precision = params.spotPrice >= 100 ? 2 : 4;
    const bid = Number.isFinite(params.bid) && params.bid > 0 ? roundNum(params.bid, precision) : 0;
    const ask = Number.isFinite(params.ask) && params.ask > 0 ? roundNum(params.ask, precision) : 0;
    const rawLtp = Number.isFinite(params.ltp) && params.ltp > 0 ? params.ltp : bid > 0 && ask > 0 ? (bid + ask) * 0.5 : 0;
    const ltp = roundNum(rawLtp, precision);

    let iv = Number.isFinite(params.exchangeIvPct) && params.exchangeIvPct > 0 ? roundNum(params.exchangeIvPct, 2) : 0;
    if (iv <= 0 && ltp > 0 && params.spotPrice > 0) {
      iv = solveImpliedVolatilityPct(ltp, params.spotPrice, params.strike, params.dte, isCall, params.riskFreeRate);
    }

    const greeks =
      iv > 0
        ? computeBlackScholesGreeks(
            params.spotPrice,
            params.strike,
            params.dte,
            iv,
            isCall,
            params.riskFreeRate,
          )
        : { price: ltp, delta: 0, gamma: 0, theta: 0, vega: 0 };

    const oi = Number.isFinite(params.oi) && params.oi > 0 ? roundNum(params.oi, 2) : 0;
    const oiChange = Number.isFinite(params.oiChange) ? roundNum(params.oiChange, 2) : 0;
    const prevOi = oi - oiChange;
    const oiChangePct = Number.isFinite(params.oiChangePct) && params.oiChangePct !== 0
      ? roundNum(params.oiChangePct, 2)
      : prevOi > 0 && oiChange !== 0
        ? roundNum((oiChange / prevOi) * 100, 2)
        : 0;

    return {
      symbol: params.symbol,
      strike: params.strike,
      side: params.side,
      expiry: params.expiry,
      expiryDateFormatted: params.expiryDateFormatted,
      dte: params.dte,
      ltp,
      bid,
      ask,
      iv,
      delta: greeks.delta,
      theta: greeks.theta,
      gamma: greeks.gamma,
      vega: greeks.vega,
      oi,
      oiChange,
      oiChangePct,
      volume: Number.isFinite(params.volume) && params.volume > 0 ? roundNum(params.volume, 2) : 0,
      isItm: params.spotPrice > 0 ? (isCall ? params.strike < params.spotPrice : params.strike > params.spotPrice) : false,
    };
  }
}
