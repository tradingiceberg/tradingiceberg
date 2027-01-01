/**
 * Resolves the truthful upstream live market data source display name for chart UI surfaces
 * (OHLC header, status bar, footprint badge) so internal routing aliases like `EXNESS_API`
 * never leak onto the chart and users always see where live data actually originates.
 */

const BINANCE_SPOT_CRYPTO_CFDS = new Set(['BTCUSD', 'ETHUSD']);
const DUKASCOPY_ONLY_COMMODITIES = new Set(['USOIL']);
const METALS_SYMBOLS = new Set(['XAUUSD', 'XAGUSD', 'XPTUSD', 'XPDUSD']);
const COMMODITY_SYMBOLS = new Set(['USOIL', 'UKOIL', 'WTI', 'BRENT', 'NGAS', 'XTIUSD', 'XBRUSD']);
const CRYPTO_USD_CFDS = new Set(['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'BNBUSD', 'DOGEUSD', 'ADAUSD', 'LTCUSD']);
const INDEX_CFD_SYMBOLS = new Set([
  'US30', 'USTEC', 'NAS100', 'US500', 'SPX500', 'DE30', 'DE40', 'GER40',
  'UK100', 'JP225', 'AUS200', 'FR40', 'HK50', 'STOXX50', 'DXY',
]);

function normalizeSym(symbol?: string | null): string {
  return String(symbol ?? '').trim().toUpperCase();
}

/**
 * Resolves the truthful market-type badge (`CRYPTO`, `METALS`, `COMMODITY`, `FOREX`,
 * `FUT`, `PERP`, `OPT`, `INDEX`, `STOCK`) for OHLC headers so crypto CFDs like
 * `EXNESS:FOREX:BTCUSD` (`BINANCE_SPOT`) or metals (`XAUUSD`) never mislabel as `FOREX`.
 */
export function resolveChartMarketTypeLabel(params: {
  symbol?: string | null;
  productType?: string | null;
  assetCategory?: string | null;
  provider?: string | null;
}): string {
  const prod = String(params.productType ?? '').trim().toUpperCase();
  const cat = String(params.assetCategory ?? '').trim().toUpperCase();
  const sym = normalizeSym(params.symbol);
  const prov = String(params.provider ?? '').trim().toUpperCase();

  if (prod === 'PERP' || prod === 'PERPETUAL') return 'PERP';
  if (prod === 'FUT' || prod === 'FUTURES') return 'FUT';
  if (prod === 'OPT' || prod === 'OPTIONS') return 'OPT';

  // Truthful symbol/provider overrides when catalog groups crypto/metals/oil under EXNESS:FOREX:*
  if (
    CRYPTO_USD_CFDS.has(sym) ||
    sym.endsWith('USDT') ||
    sym.endsWith('USDC') ||
    sym.endsWith('FDUSD') ||
    prov.startsWith('BINANCE') ||
    prov.startsWith('COINDCX') ||
    prov.startsWith('DELTA') ||
    prov.startsWith('DERIBIT')
  ) {
    return 'CRYPTO';
  }
  if (METALS_SYMBOLS.has(sym)) {
    return 'METALS';
  }
  if (COMMODITY_SYMBOLS.has(sym)) {
    return 'COMMODITY';
  }
  if (INDEX_CFD_SYMBOLS.has(sym)) {
    return 'INDEX';
  }

  if (
    cat === 'FOREX' ||
    cat === 'METALS' ||
    cat === 'CRYPTO' ||
    cat === 'INDEX' ||
    cat === 'EQUITY' ||
    cat === 'STOCK'
  ) {
    return cat;
  }
  if (prod) return prod;
  return '';
}

function isLegacyExnessProvider(provider?: string | null): boolean {
  const norm = String(provider ?? '').trim().toUpperCase();
  return norm === 'EXNESS_API' || norm === 'EXNESS';
}

/**
 * Compact uppercase label for the chart OHLC header subtitle (e.g. `SIMULATION`,
 * `EXNESS`, `MT5 LOCAL`, `CTRADER`, `FYERS`, `ZERODHA`, `DHAN`, `COINDCX`, `BINANCE`).
 * Always surfaces the actual connected broker name whenever available, falling back to
 * `BYO BROKER` only when no personal broker is connected for legacy Forex/CFD symbols.
 */
export function resolveChartDataSourceLabel(params: {
  provider?: string | null;
  symbol?: string | null;
  candleSource?: string | null;
  connectedBrokerLabel?: string | null;
}): string {
  const rawProvider = String(params.provider ?? '').trim();
  const src = String(params.candleSource ?? '').trim().toLowerCase();
  const connectedLabel = String(params.connectedBrokerLabel ?? '').trim().toUpperCase();

  if (src.includes('simulation')) {
    return 'SIMULATION';
  }
  if (src.includes('exness_direct')) {
    return 'EXNESS';
  }
  if (src.includes('mt5_local')) {
    return 'MT5 LOCAL';
  }
  if (src.includes('mt5')) {
    return 'MT5 CLOUD';
  }
  if (src.includes('ctrader')) {
    return 'CTRADER';
  }
  if (src.includes('cloud_broker')) {
    return connectedLabel || 'PERSONAL BROKER';
  }
  if (src.includes('exness_rest_gateway') || src.includes('gateway')) {
    return 'CUSTOM GATEWAY';
  }

  if (!isLegacyExnessProvider(rawProvider)) {
    // If an Indian symbol catalog entry uses default `FYERS` provider key while the user's
    // connected primary Indian broker is e.g. Zerodha/Dhan/Upstox, display their real broker name!
    if (rawProvider.toUpperCase() === 'FYERS' && connectedLabel) {
      return connectedLabel;
    }
    if (/^BYO\b/i.test(rawProvider) && connectedLabel) {
      return connectedLabel;
    }
    return rawProvider;
  }

  if (src.includes('binance')) {
    return 'BINANCE_SPOT';
  }
  if (connectedLabel) {
    return connectedLabel;
  }

  return 'BYO BROKER';
}

/**
 * Human-readable feed label for the bottom StatusBar live indicator & discovery badges.
 */
export function resolveStatusBarFeedLabel(params: {
  dataProvider?: string | null;
  symbol?: string | null;
}): string {
  const dp = String(params.dataProvider ?? '').trim().toUpperCase();
  if (isLegacyExnessProvider(dp)) {
    const sym = normalizeSym(params.symbol);
    if (BINANCE_SPOT_CRYPTO_CFDS.has(sym)) {
      return 'Crypto CFD (BYO)';
    }
    if (DUKASCOPY_ONLY_COMMODITIES.has(sym)) {
      return 'Commodity (BYO)';
    }
    return 'Forex (BYO)';
  }
  if (dp.startsWith('COINDCX')) return 'CoinDCX';
  if (dp.startsWith('BINANCE')) return 'Binance';
  if (dp === 'FYERS') return 'FYERS';
  if (dp === 'MT5' || dp === 'MT5_BRIDGE') return 'MT5 EA';
  if (dp === 'CTRADER') return 'cTrader';
  return 'Market';
}

/**
 * Footprint provenance badge label replacing legacy `EXNESS · ...` strings with honest BYO / Simulation labels.
 */
export function resolveFootprintProvenanceBadge(params: {
  provenance?: string | null;
  symbol?: string | null;
}): string {
  const prov = String(params.provenance ?? '').trim().toUpperCase();

  if (prov.includes('SIMULATION') || prov.includes('SYNTHETIC')) {
    return 'SIMULATION · SYNTHETIC';
  }
  if (prov === 'SWISS_ECN_TICKS' || prov === 'HYBRID_SWISS_ECN_INTRABAR') {
    return 'BROKER ECN · TICKS';
  }
  if (prov === 'EXNESS_1S_INTRABAR_LIVE') {
    return 'BROKER · 1S LIVE';
  }
  if (prov === 'EXNESS_REAL_INTRABAR') {
    return 'BROKER · INTRABAR';
  }
  if (prov === 'EXNESS_1S_INTRABAR') {
    return 'BROKER · 1S (30D)';
  }
  return 'FOOTPRINT LIVE';
}

/**
 * Formats a TradingView-style live browser/window tab title:
 * e.g. `BTCUSD 49,753.63 ▼ -0.04% · Insiderview` or `Option Chain · Insiderview`.
 */
export function formatBrowserTabTitle(params: {
  activeWorkspace?: string | null;
  symbol?: string | null;
  price?: number | null;
  changePercent?: number | null;
  precision?: number | null;
}): string {
  const ws = String(params.activeWorkspace ?? 'chart').trim().toLowerCase();
  if (ws === 'options') return 'Option Chain · TradingIceberg';
  if (ws === 'scanner') return 'Market Scanner · TradingIceberg';
  if (ws === 'journal') return 'Trading Journal · TradingIceberg';
  if (ws === 'calendar') return 'Economic Calendar · TradingIceberg';
  if (ws === 'cot') return 'COT Report · TradingIceberg';

  const sym = String(params.symbol ?? '').trim().toUpperCase();
  const price = params.price;
  if (!sym || typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    return sym ? `${sym} · TradingIceberg` : 'TradingIceberg - See Beyond Price';
  }

  const decimals =
    typeof params.precision === 'number' && Number.isFinite(params.precision)
      ? Math.max(0, Math.min(6, Math.round(params.precision)))
      : price >= 100
        ? 2
        : price >= 1
          ? 4
          : 5;

  const formattedPrice = price.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

  const pct = params.changePercent;
  if (typeof pct === 'number' && Number.isFinite(pct)) {
    const arrow = pct >= 0 ? '▲' : '▼';
    const sign = pct > 0 ? '+' : '';
    return `${sym} ${formattedPrice} ${arrow} ${sign}${pct.toFixed(2)}% · TradingIceberg`;
  }
  return `${sym} ${formattedPrice} · TradingIceberg`;
}
