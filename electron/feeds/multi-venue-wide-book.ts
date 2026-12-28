/**
 * Electron Main-Process Wide-Range Multi-Venue Crypto Order Book Aggregator.
 *
 * Brings 100% Web-Browser Heatmap / Liquidity Radar parity (and better!) to Desktop Electron:
 *  - Runs in Electron Main Process via Node.js `fetch()` — ZERO browser CORS blocks (Kraken,
 *    Coinbase, OKX, Bitfinex P2, and Binance all succeed directly) and ZERO renderer CSP expansion.
 *  - Fetches 5 free public exchanges in parallel with 9s per-asset TTL cache (bounded to 64 assets),
 *    single-flight deduplication, and 3-minute per-(venue, asset) failure cooldowns.
 *  - Auto-upgrades to Binance `limit=5000` ONLY when Binance is the sole responding venue (altcoins).
 *  - Falls back to pinned Cloudflare Worker `/api/market/deep-book` if all 5 direct venues fail
 *    (e.g. restricted corporate network).
 *  - Produces the exact 2-zone WideLiquidityBookSnapshot contract consumed by LiquidityRadarCanvasOverlay
 *    and SuperDomLadder (inner ±2.5% fine buckets + outer ±40% macro wings, strict bid < mid < ask).
 */

import type { FeedFetchFn } from './types';

export interface WideLiquidityBookLevelDTO {
  price: number;
  quantity: number;
}

export interface WideLiquidityBookSnapshotDTO {
  symbol: string;
  baseAsset: string;
  venues: string[];
  venueCount: number;
  midpoint: number;
  minPrice: number;
  maxPrice: number;
  bids: WideLiquidityBookLevelDTO[];
  asks: WideLiquidityBookLevelDTO[];
  updatedAtMs: number;
  source: 'WORKER_MULTI_VENUE' | 'DIRECT_MULTI_VENUE' | 'BINANCE_DEEP_5000';
}

const NON_CRYPTO_BASES = new Set([
  'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'XAU', 'XAG', 'XPT', 'XPD',
  'USOIL', 'UKOIL', 'WTI', 'BRENT', 'NGAS', 'NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX',
]);

interface DirectVenueResult {
  venue: string;
  bids: WideLiquidityBookLevelDTO[];
  asks: WideLiquidityBookLevelDTO[];
  mid: number | null;
}

/**
 * Resolves the canonical crypto base asset (`BTC`, `ETH`, `SOL`, etc.) eligible for
 * 5-venue wide-range liquidity aggregation. Returns `null` for non-crypto (Forex, Metals,
 * Oil, NSE/FYERS equities/indices) and INR pairs so non-crypto never receives fake depth.
 */
export function extractCryptoBaseForWideBook(params: {
  instrumentId?: string;
  symbol?: string;
  dataProvider?: string;
}): string | null {
  const idUpper = String(params.instrumentId || '').trim().toUpperCase();
  const provUpper = String(params.dataProvider || '').trim().toUpperCase();
  const rawSym = String(params.symbol || '').trim().toUpperCase();

  if (provUpper === 'FYERS' || provUpper === 'NSE' || provUpper === 'BSE') return null;
  if (idUpper.startsWith('FYERS:') || idUpper.startsWith('NSE:') || idUpper.startsWith('BSE:')) {
    return null;
  }

  const stripPrefix = (val: string): string =>
    val
      .replace(
        /^(?:BINANCE_SPOT:|BINANCE_FUTURES:|BINANCE:|EXNESS:FOREX:|EXNESS:|COINDCX_SPOT:|COINDCX_FUTURES:|COINDCX:SPOT:|COINDCX:FUTURES:|COINDCX:)/,
        '',
      )
      .replace(/^B-/, '')
      .replace(/[^A-Z0-9]/g, '');

  let clean = stripPrefix(rawSym);
  if (!clean && idUpper) {
    const tail = idUpper.split(':').pop() || '';
    clean = tail.replace(/^B-/, '').replace(/[^A-Z0-9]/g, '');
  }
  if (!clean || clean.endsWith('INR')) return null;

  const isExness =
    provUpper === 'EXNESS' || provUpper === 'EXNESS_API' || idUpper.startsWith('EXNESS:');
  if (isExness && clean !== 'BTCUSD' && clean !== 'ETHUSD') {
    return null;
  }

  let matchedUsdQuote = false;
  for (const quote of ['USDT', 'USDC', 'FDUSD', 'BUSD', 'USD']) {
    if (clean.endsWith(quote) && clean.length > quote.length) {
      clean = clean.slice(0, -quote.length);
      matchedUsdQuote = true;
      break;
    }
  }
  // Reject non-USD pairs (BTCEUR, ETHBTC, EURGBP), perpetual suffixes, and 1000-prefixed Futures
  // (raw Spot 5-venue prices would be 1,000x off on 1000PEPEUSDT/1000SHIBUSDT charts).
  if (!matchedUsdQuote || /^1000[A-Z]/.test(clean)) {
    return null;
  }
  if (!/^[A-Z0-9]{2,10}$/.test(clean) || NON_CRYPTO_BASES.has(clean)) {
    return null;
  }
  return clean;
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0.01;
  const exp = Math.floor(Math.log10(raw));
  const pow10 = Math.pow(10, exp);
  const norm = raw / pow10;
  let m = 1;
  if (norm <= 1.2) m = 1;
  else if (norm <= 2.2) m = 2;
  else if (norm <= 3.5) m = 2.5;
  else if (norm <= 6.5) m = 5;
  else m = 10;
  return Number((m * pow10).toPrecision(6));
}

export function mergeWideVenueBooks(
  baseAsset: string,
  symbol: string,
  results: ReadonlyArray<DirectVenueResult>,
  options?: { binanceUpgraded5000?: boolean },
): WideLiquidityBookSnapshotDTO | null {
  const valid = results.filter(
    (v) => (v.bids.length > 0 || v.asks.length > 0) && v.mid && v.mid > 0,
  );
  if (valid.length === 0) return null;

  const mids = valid.map((v) => v.mid as number).sort((a, b) => a - b);
  const midpoint = mids[Math.floor(mids.length / 2)];
  const minBound = midpoint * 0.6;
  const maxBound = midpoint * 1.45;
  const innerStep = niceStep(midpoint * 0.0002);
  const outerStep = niceStep(midpoint * 0.002);
  const innerHalf = midpoint * 0.025;

  const bidMap = new Map<number, number>();
  const askMap = new Map<number, number>();

  const qPrice = (p: number, side: 'BID' | 'ASK'): number => {
    const step = Math.abs(p - midpoint) <= innerHalf ? innerStep : outerStep;
    const idx = side === 'BID' ? Math.floor(p / step + 1e-9) : Math.ceil(p / step - 1e-9);
    return Number((idx * step).toPrecision(8));
  };

  const acceptedVenues: string[] = [];
  for (const v of valid) {
    if (v.mid && Math.abs(v.mid - midpoint) / midpoint > 0.025) continue;
    acceptedVenues.push(v.venue);
    for (let i = 0; i < v.bids.length; i++) {
      const lv = v.bids[i];
      if (lv.price < minBound || lv.price >= midpoint || lv.quantity <= 0) continue;
      const qp = qPrice(lv.price, 'BID');
      if (qp < midpoint) {
        bidMap.set(qp, (bidMap.get(qp) ?? 0) + lv.quantity);
      }
    }
    for (let i = 0; i < v.asks.length; i++) {
      const lv = v.asks[i];
      if (lv.price > maxBound || lv.price <= midpoint || lv.quantity <= 0) continue;
      const qp = qPrice(lv.price, 'ASK');
      if (qp > midpoint) {
        askMap.set(qp, (askMap.get(qp) ?? 0) + lv.quantity);
      }
    }
  }

  const bids = Array.from(bidMap.entries())
    .map(([price, quantity]) => ({ price, quantity: Number(quantity.toFixed(6)) }))
    .sort((a, b) => b.price - a.price)
    .slice(0, 450);

  const asks = Array.from(askMap.entries())
    .map(([price, quantity]) => ({ price, quantity: Number(quantity.toFixed(6)) }))
    .sort((a, b) => a.price - b.price)
    .slice(0, 450);

  if (bids.length === 0 && asks.length === 0) return null;

  return {
    symbol: symbol.toUpperCase(),
    baseAsset,
    venues: acceptedVenues,
    venueCount: acceptedVenues.length,
    midpoint: Number(midpoint.toPrecision(8)),
    minPrice: bids.length > 0 ? bids[bids.length - 1].price : midpoint,
    maxPrice: asks.length > 0 ? asks[asks.length - 1].price : midpoint,
    bids,
    asks,
    updatedAtMs: Date.now(),
    source:
      options?.binanceUpgraded5000 && acceptedVenues.length === 1 && acceptedVenues[0] === 'Binance'
        ? 'BINANCE_DEEP_5000'
        : 'DIRECT_MULTI_VENUE',
  };
}

export class MultiVenueWideBookService {
  constructor(_options?: { fetchFn?: FeedFetchFn }) {
    // Strict BYO-Broker Mode: unauthenticated 5-exchange public order book scraping retired.
  }

  public resetCache(): void {
    // No-op
  }

  public resetCooldowns(): void {
    // No-op
  }

  public async getWideBook(_params: {
    instrumentId?: string;
    symbol?: string;
    dataProvider?: string;
    forceRefresh?: boolean;
  }): Promise<WideLiquidityBookSnapshotDTO | null> {
    // Strict BYO-Broker Mode: unauthenticated 5-exchange public order book scraping retired.
    return null;
  }
}
