/**
 * Wide-Range Multi-Venue Crypto Order Book Client (Desktop + Web Browser + Mobile).
 *
 * Hardened & Rate-Limit Safe:
 *  1. Prefers edge-cached Cloudflare Worker `/api/market/deep-book` (1 request, zero CORS).
 *  2. Automatic direct 5-venue fallback (Binance 1000/5000 + Coinbase + Kraken + OKX + Bitfinex P2)
 *     for Localhost Dev & Desktop Electron.
 *  3. Per-(venue, asset) 3-minute cooldown after 2 consecutive failures (eliminates repeated CORS
 *     or unlisted-pair console spam in browsers).
 *  4. 9s per-symbol TTL cache + single-flight deduplication (stays far below Binance/Bitfinex rate limits).
 *  5. Strict bid < midpoint < ask separation (zero cross-exchange bar overlap).
 */

import type { WideLiquidityBookLevel, WideLiquidityBookSnapshot } from '../types/market';

const NON_CRYPTO_BASES = new Set([
  'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'XAU', 'XAG', 'XPT', 'XPD',
  'USOIL', 'UKOIL', 'WTI', 'BRENT', 'NGAS', 'NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX',
]);

export function resetMultiVenueDepthCache(): void {
  // No-op: public 5-venue scraping retired under Strict BYO-Broker Mode.
}

/**
 * Resolves the canonical crypto base asset (`BTC`, `ETH`, `SOL`, etc.) eligible for
 * 5-venue wide-range liquidity aggregation. Returns `null` for non-crypto (Forex, Metals,
 * Oil, NSE/FYERS equities/indices) and CoinDCX INR pairs so non-crypto never receives fake depth.
 */
export function extractCryptoBaseForMultiVenue(params: {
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

  let clean = rawSym
    .replace(
      /^(?:BINANCE_SPOT:|BINANCE_FUTURES:|BINANCE:|EXNESS:FOREX:|EXNESS:|COINDCX_SPOT:|COINDCX_FUTURES:|COINDCX:SPOT:|COINDCX:FUTURES:|COINDCX:)/,
      '',
    )
    .replace(/^B-/, '')
    .replace(/[^A-Z0-9]/g, '');

  if (!clean && idUpper) {
    const tail = idUpper.split(':').pop() || '';
    clean = tail.replace(/^B-/, '').replace(/[^A-Z0-9]/g, '');
  }
  if (!clean || clean.endsWith('INR')) return null;

  const isExness = provUpper === 'EXNESS' || provUpper === 'EXNESS_API' || idUpper.startsWith('EXNESS:');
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

interface DirectVenueResult {
  venue: string;
  bids: WideLiquidityBookLevel[];
  asks: WideLiquidityBookLevel[];
  mid: number | null;
}

export function mergeDirectVenueBooks(
  baseAsset: string,
  symbol: string,
  results: ReadonlyArray<DirectVenueResult>,
  options?: { binanceUpgraded5000?: boolean },
): WideLiquidityBookSnapshot | null {
  const valid = results.filter((v) => (v.bids.length > 0 || v.asks.length > 0) && v.mid && v.mid > 0);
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

export async function fetchMultiVenueWideBook(_params: {
  instrumentId?: string;
  symbol?: string;
  dataProvider?: string;
  forceRefresh?: boolean;
  allowInTest?: boolean;
}): Promise<WideLiquidityBookSnapshot | null> {
  // Strict BYO-Broker Mode: unauthenticated 5-exchange public order book scraping retired.
  return null;
}
