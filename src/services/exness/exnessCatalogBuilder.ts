/**
 * Live Exness Direct Trader API Instrument Catalog Builder (Desktop, Web & Android Mobile).
 *
 * Fetches the authenticated user's full live account instrument catalog via
 * `GET /api/exness/instruments` (Forex Majors/Minors/Exotics, Metals, Energies,
 * Global Indices, and 24/7 Crypto CFDs) and normalizes them into canonical
 * `Instrument` (Desktop/Web) and `MobileSymbolEntry` (Android/Mobile) records
 * with zero duplicates and rich searchable display names.
 */

import type { Instrument } from '../../types/market';
import type { MobileSymbolEntry } from '../../mobile/mobileMarketFeed';
import { isFamilyAuthorizedForData, subscribeByoAuthPolicy } from '../byoFeedPolicy';
import { fetchExnessDirectInstrumentsClient } from '../exnessDirectClient';
import { resolveActiveExnessDirectChartFeed } from './exnessDirectChartStream';

const CATALOG_CACHE_TTL_MS = 5 * 60_000;

interface CachedExnessLiveCatalog {
  accountId: string;
  fetchedAtMs: number;
  rawSymbols: string[];
  desktopInstruments: Instrument[];
  mobileSymbols: MobileSymbolEntry[];
}

let cachedLiveCatalog: CachedExnessLiveCatalog | null = null;
let inFlightLiveCatalog: Promise<CachedExnessLiveCatalog | null> | null = null;

export function invalidateExnessLiveCatalogCache(): void {
  cachedLiveCatalog = null;
}

subscribeByoAuthPolicy(() => {
  if (!isFamilyAuthorizedForData('FOREX')) {
    cachedLiveCatalog = null;
  }
});

const KNOWN_INDEX_META: Readonly<
  Record<string, { name: string; quote: string; precision: number; pipSize: number }>
> = {
  US30: { name: 'US Wall Street 30 / Dow Jones (Index)', quote: 'USD', precision: 2, pipSize: 0.01 },
  USTEC: { name: 'US Tech 100 / Nasdaq 100 (Index)', quote: 'USD', precision: 2, pipSize: 0.01 },
  NAS100: { name: 'Nasdaq 100 / US Tech 100 (Index)', quote: 'USD', precision: 2, pipSize: 0.01 },
  US500: { name: 'US S&P 500 (Index)', quote: 'USD', precision: 2, pipSize: 0.01 },
  SPX500: { name: 'US S&P 500 (Index)', quote: 'USD', precision: 2, pipSize: 0.01 },
  DE30: { name: 'Germany 40 / DAX (Index)', quote: 'EUR', precision: 2, pipSize: 0.01 },
  DE40: { name: 'Germany 40 / DAX (Index)', quote: 'EUR', precision: 2, pipSize: 0.01 },
  GER40: { name: 'Germany 40 / DAX (Index)', quote: 'EUR', precision: 2, pipSize: 0.01 },
  UK100: { name: 'UK 100 / FTSE 100 (Index)', quote: 'GBP', precision: 2, pipSize: 0.01 },
  JP225: { name: 'Japan 225 / Nikkei 225 (Index)', quote: 'JPY', precision: 1, pipSize: 0.1 },
  AUS200: { name: 'Australia 200 / ASX 200 (Index)', quote: 'AUD', precision: 2, pipSize: 0.01 },
  FR40: { name: 'France 40 / CAC 40 (Index)', quote: 'EUR', precision: 2, pipSize: 0.01 },
  HK50: { name: 'Hong Kong 50 / Hang Seng (Index)', quote: 'HKD', precision: 2, pipSize: 0.01 },
  STOXX50: { name: 'Euro Stoxx 50 (Index)', quote: 'EUR', precision: 2, pipSize: 0.01 },
  DXY: { name: 'US Dollar Index (DXY)', quote: 'USD', precision: 3, pipSize: 0.001 },
};

const KNOWN_COMMODITY_META: Readonly<
  Record<string, { name: string; base: string; quote: string; precision: number; pipSize: number }>
> = {
  XAUUSD: { name: 'Gold / US Dollar (Metal)', base: 'XAU', quote: 'USD', precision: 2, pipSize: 0.01 },
  XAUEUR: { name: 'Gold / Euro (Metal)', base: 'XAU', quote: 'EUR', precision: 2, pipSize: 0.01 },
  XAUGBP: { name: 'Gold / British Pound (Metal)', base: 'XAU', quote: 'GBP', precision: 2, pipSize: 0.01 },
  XAUAUD: { name: 'Gold / Australian Dollar (Metal)', base: 'XAU', quote: 'AUD', precision: 2, pipSize: 0.01 },
  XAUJPY: { name: 'Gold / Japanese Yen (Metal)', base: 'XAU', quote: 'JPY', precision: 0, pipSize: 1 },
  XAGUSD: { name: 'Silver / US Dollar (Metal)', base: 'XAG', quote: 'USD', precision: 3, pipSize: 0.001 },
  XAGEUR: { name: 'Silver / Euro (Metal)', base: 'XAG', quote: 'EUR', precision: 3, pipSize: 0.001 },
  XAGGBP: { name: 'Silver / British Pound (Metal)', base: 'XAG', quote: 'GBP', precision: 3, pipSize: 0.001 },
  XAGAUD: { name: 'Silver / Australian Dollar (Metal)', base: 'XAG', quote: 'AUD', precision: 3, pipSize: 0.001 },
  XPTUSD: { name: 'Platinum / US Dollar (Metal)', base: 'XPT', quote: 'USD', precision: 2, pipSize: 0.01 },
  XPDUSD: { name: 'Palladium / US Dollar (Metal)', base: 'XPD', quote: 'USD', precision: 2, pipSize: 0.01 },
  USOIL: { name: 'US Crude Oil WTI (Energy)', base: 'USOIL', quote: 'USD', precision: 2, pipSize: 0.01 },
  UKOIL: { name: 'UK Brent Crude Oil (Energy)', base: 'UKOIL', quote: 'USD', precision: 2, pipSize: 0.01 },
  XNGUSD: { name: 'Natural Gas / US Dollar (Energy)', base: 'XNG', quote: 'USD', precision: 3, pipSize: 0.001 },
};

const CRYPTO_BASE_NAMES: Readonly<Record<string, { name: string; precision: number; pipSize: number }>> = {
  BTC: { name: 'Bitcoin', precision: 2, pipSize: 0.01 },
  ETH: { name: 'Ethereum', precision: 2, pipSize: 0.01 },
  SOL: { name: 'Solana', precision: 2, pipSize: 0.01 },
  BNB: { name: 'BNB', precision: 2, pipSize: 0.01 },
  XRP: { name: 'Ripple XRP', precision: 4, pipSize: 0.0001 },
  ADA: { name: 'Cardano', precision: 4, pipSize: 0.0001 },
  DOGE: { name: 'Dogecoin', precision: 5, pipSize: 0.00001 },
  LTC: { name: 'Litecoin', precision: 2, pipSize: 0.01 },
  BCH: { name: 'Bitcoin Cash', precision: 2, pipSize: 0.01 },
  DOT: { name: 'Polkadot', precision: 3, pipSize: 0.001 },
  AVAX: { name: 'Avalanche', precision: 2, pipSize: 0.01 },
  LINK: { name: 'Chainlink', precision: 3, pipSize: 0.001 },
  MATIC: { name: 'Polygon', precision: 4, pipSize: 0.0001 },
  POL: { name: 'Polygon', precision: 4, pipSize: 0.0001 },
  TRX: { name: 'TRON', precision: 5, pipSize: 0.00001 },
  UNI: { name: 'Uniswap', precision: 3, pipSize: 0.001 },
  TON: { name: 'Toncoin', precision: 3, pipSize: 0.001 },
  SUI: { name: 'Sui', precision: 4, pipSize: 0.0001 },
  NEAR: { name: 'NEAR Protocol', precision: 3, pipSize: 0.001 },
  XLM: { name: 'Stellar', precision: 5, pipSize: 0.00001 },
  ATOM: { name: 'Cosmos', precision: 3, pipSize: 0.001 },
  AAVE: { name: 'Aave', precision: 2, pipSize: 0.01 },
  FIL: { name: 'Filecoin', precision: 3, pipSize: 0.001 },
  ETC: { name: 'Ethereum Classic', precision: 2, pipSize: 0.01 },
  ALGO: { name: 'Algorand', precision: 4, pipSize: 0.0001 },
  VET: { name: 'VeChain', precision: 5, pipSize: 0.00001 },
  HBAR: { name: 'Hedera', precision: 5, pipSize: 0.00001 },
  ICP: { name: 'Internet Computer', precision: 3, pipSize: 0.001 },
  EOS: { name: 'EOS', precision: 4, pipSize: 0.0001 },
  XTZ: { name: 'Tezos', precision: 4, pipSize: 0.0001 },
  ZEC: { name: 'Zcash', precision: 2, pipSize: 0.01 },
  DASH: { name: 'Dash', precision: 2, pipSize: 0.01 },
  XMR: { name: 'Monero', precision: 2, pipSize: 0.01 },
  SHIB: { name: 'Shiba Inu', precision: 6, pipSize: 0.000001 },
  PEPE: { name: 'Pepe', precision: 6, pipSize: 0.000001 },
  APT: { name: 'Aptos', precision: 3, pipSize: 0.001 },
  ARB: { name: 'Arbitrum', precision: 4, pipSize: 0.0001 },
  OP: { name: 'Optimism', precision: 4, pipSize: 0.0001 },
  INJ: { name: 'Injective', precision: 3, pipSize: 0.001 },
  CRV: { name: 'Curve DAO', precision: 4, pipSize: 0.0001 },
  SAND: { name: 'The Sandbox', precision: 4, pipSize: 0.0001 },
  MANA: { name: 'Decentraland', precision: 4, pipSize: 0.0001 },
  AXS: { name: 'Axie Infinity', precision: 3, pipSize: 0.001 },
  APE: { name: 'ApeCoin', precision: 4, pipSize: 0.0001 },
  GALA: { name: 'Gala', precision: 5, pipSize: 0.00001 },
  LDO: { name: 'Lido DAO', precision: 4, pipSize: 0.0001 },
  RUNE: { name: 'THORChain', precision: 3, pipSize: 0.001 },
  WIF: { name: 'dogwifhat', precision: 4, pipSize: 0.0001 },
  BONK: { name: 'Bonk', precision: 6, pipSize: 0.000001 },
  FLOKI: { name: 'Floki', precision: 6, pipSize: 0.000001 },
  FET: { name: 'Fetch.ai', precision: 4, pipSize: 0.0001 },
  RENDER: { name: 'Render', precision: 3, pipSize: 0.001 },
  RNDR: { name: 'Render', precision: 3, pipSize: 0.001 },
  TAO: { name: 'Bittensor', precision: 2, pipSize: 0.01 },
  WLD: { name: 'Worldcoin', precision: 4, pipSize: 0.0001 },
  SEI: { name: 'Sei', precision: 4, pipSize: 0.0001 },
  TIA: { name: 'Celestia', precision: 3, pipSize: 0.001 },
  JUP: { name: 'Jupiter', precision: 4, pipSize: 0.0001 },
  PYTH: { name: 'Pyth Network', precision: 4, pipSize: 0.0001 },
  ENA: { name: 'Ethena', precision: 4, pipSize: 0.0001 },
  ONDO: { name: 'Ondo', precision: 4, pipSize: 0.0001 },
  KAS: { name: 'Kaspa', precision: 5, pipSize: 0.00001 },
};

const CURRENCY_NAMES: Readonly<Record<string, string>> = {
  USD: 'US Dollar',
  EUR: 'Euro',
  GBP: 'British Pound',
  JPY: 'Japanese Yen',
  AUD: 'Australian Dollar',
  NZD: 'New Zealand Dollar',
  CAD: 'Canadian Dollar',
  CHF: 'Swiss Franc',
  CNH: 'Chinese Yuan',
  HKD: 'Hong Kong Dollar',
  SGD: 'Singapore Dollar',
  INR: 'Indian Rupee',
  ZAR: 'South African Rand',
  MXN: 'Mexican Peso',
  TRY: 'Turkish Lira',
  SEK: 'Swedish Krona',
  NOK: 'Norwegian Krone',
  DKK: 'Danish Krone',
  PLN: 'Polish Zloty',
  CZK: 'Czech Koruna',
  HUF: 'Hungarian Forint',
  THB: 'Thai Baht',
  KRW: 'South Korean Won',
  BRL: 'Brazilian Real',
  ILS: 'Israeli Shekel',
  AED: 'UAE Dirham',
  SAR: 'Saudi Riyal',
  XAU: 'Gold',
  XAG: 'Silver',
};

/**
 * Strips Exness account-type lowercase/dot suffixes (e.g. `XAUUSDm` -> `XAUUSD`,
 * `USTECc` -> `USTEC`, `BTCUSDz` -> `BTCUSD`, `EURUSD.m` -> `EURUSD`) while keeping
 * core uppercase symbol identifiers strictly intact.
 */
export function stripExnessAccountSuffix(rawBrokerSymbol: string): string {
  const trimmed = String(rawBrokerSymbol || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/(?:[._](?:m|c|z|r|p|pro)|[mczrp])$/, '').toUpperCase();
}

export interface ClassifiedExnessInstrument {
  cleanSymbol: string;
  brokerSymbol: string;
  displayName: string;
  baseCurrency: string;
  quoteCurrency: string;
  pricePrecision: number;
  pipSize: number;
  mobileCategory: 'FOREX' | 'METALS' | 'CRYPTO';
}

export function classifyExnessBrokerInstrument(rawBrokerSymbol: string): ClassifiedExnessInstrument | null {
  const brokerSymbol = String(rawBrokerSymbol || '').trim();
  if (!brokerSymbol) return null;
  const cleanSymbol = stripExnessAccountSuffix(brokerSymbol);
  if (!cleanSymbol || !/^[A-Z0-9._-]+$/.test(cleanSymbol)) return null;

  const idxMeta = KNOWN_INDEX_META[cleanSymbol];
  if (idxMeta) {
    return {
      cleanSymbol,
      brokerSymbol,
      displayName: idxMeta.name,
      baseCurrency: cleanSymbol,
      quoteCurrency: idxMeta.quote,
      pricePrecision: idxMeta.precision,
      pipSize: idxMeta.pipSize,
      mobileCategory: 'FOREX',
    };
  }

  const commMeta = KNOWN_COMMODITY_META[cleanSymbol];
  if (commMeta) {
    return {
      cleanSymbol,
      brokerSymbol,
      displayName: commMeta.name,
      baseCurrency: commMeta.base,
      quoteCurrency: commMeta.quote,
      pricePrecision: commMeta.precision,
      pipSize: commMeta.pipSize,
      mobileCategory: 'METALS',
    };
  }

  // Crypto CFDs (e.g. BTCUSD, SOLUSD, XRPUSD, BTCJPY, BTCXAU, BTCZAR, ETHUSD)
  for (const [base, meta] of Object.entries(CRYPTO_BASE_NAMES)) {
    if (cleanSymbol.startsWith(base) && cleanSymbol.length > base.length) {
      const quote = cleanSymbol.slice(base.length);
      if (CURRENCY_NAMES[quote] || quote === 'USDT' || quote === 'USDC') {
        const quoteLabel = CURRENCY_NAMES[quote] || quote;
        return {
          cleanSymbol,
          brokerSymbol,
          displayName: `${meta.name} / ${quoteLabel} (Crypto CFD)`,
          baseCurrency: base,
          quoteCurrency: quote,
          pricePrecision: quote === 'JPY' || quote === 'KRW' ? 0 : meta.precision,
          pipSize: quote === 'JPY' || quote === 'KRW' ? 1 : meta.pipSize,
          mobileCategory: 'CRYPTO',
        };
      }
    }
  }

  // Standard 6-letter FX / Metals pairs (e.g. EURUSD, USDZAR, USDINR, EURSEK)
  if (/^[A-Z]{6}$/.test(cleanSymbol)) {
    const base = cleanSymbol.slice(0, 3);
    const quote = cleanSymbol.slice(3, 6);
    const isMetal = base === 'XAU' || base === 'XAG' || base === 'XPT' || base === 'XPD';
    const isJpyLike = quote === 'JPY' || quote === 'HUF' || quote === 'KRW';
    const baseName = CURRENCY_NAMES[base] || base;
    const quoteName = CURRENCY_NAMES[quote] || quote;
    return {
      cleanSymbol,
      brokerSymbol,
      displayName: `${baseName} / ${quoteName}${isMetal ? ' (Metal)' : ''}`,
      baseCurrency: base,
      quoteCurrency: quote,
      pricePrecision: isMetal ? (base === 'XAG' ? 3 : 2) : isJpyLike ? 3 : 5,
      pipSize: isMetal ? (base === 'XAG' ? 0.001 : 0.01) : isJpyLike ? 0.01 : 0.0001,
      mobileCategory: isMetal ? 'METALS' : 'FOREX',
    };
  }

  // Generic Exness CFD / Exotic / Regional Index fallback
  const hasIndexDigits = /\d{2,3}$/.test(cleanSymbol);
  return {
    cleanSymbol,
    brokerSymbol,
    displayName: hasIndexDigits ? `${cleanSymbol} (Index CFD)` : `${cleanSymbol} (Exness CFD)`,
    baseCurrency: cleanSymbol,
    quoteCurrency: 'USD',
    pricePrecision: 2,
    pipSize: 0.01,
    mobileCategory: 'FOREX',
  };
}

export function buildExnessDesktopInstruments(rawBrokerSymbols: readonly string[]): Instrument[] {
  const byId = new Map<string, Instrument>();
  for (const raw of rawBrokerSymbols) {
    const meta = classifyExnessBrokerInstrument(raw);
    if (!meta) continue;
    const id = `EXNESS:FOREX:${meta.cleanSymbol}`;
    if (byId.has(id)) continue;
    byId.set(id, {
      id,
      symbol: meta.cleanSymbol,
      displayName: meta.displayName,
      assetCategory: 'FOREX',
      baseCurrency: meta.baseCurrency,
      quoteCurrency: meta.quoteCurrency,
      dataProvider: 'EXNESS_API',
      productType: 'FOREX',
      providerSymbol: meta.brokerSymbol,
      pipSize: meta.pipSize,
      pricePrecision: meta.pricePrecision,
      isActive: true,
      feedStatus: 'CONNECTED',
    });
  }
  return Array.from(byId.values());
}

export function buildExnessMobileSymbols(rawBrokerSymbols: readonly string[]): MobileSymbolEntry[] {
  const byId = new Map<string, MobileSymbolEntry>();
  for (const raw of rawBrokerSymbols) {
    const meta = classifyExnessBrokerInstrument(raw);
    if (!meta) continue;
    const id = `EXNESS:FOREX:${meta.cleanSymbol}`;
    if (byId.has(id)) continue;
    byId.set(id, {
      id,
      symbol: meta.cleanSymbol,
      displayName: meta.displayName,
      provider: 'EXNESS_API',
      productType: 'FOREX',
      category: meta.mobileCategory,
      pricePrecision: meta.pricePrecision,
      pipSize: meta.pipSize,
      providerPair: meta.brokerSymbol,
    });
  }
  return Array.from(byId.values());
}

export function mergeExnessInstrumentsIntoCatalog(
  existing: readonly Instrument[],
  liveExness: readonly Instrument[],
): Instrument[] {
  if (liveExness.length === 0) return [...existing];
  const liveById = new Map<string, Instrument>();
  for (const item of liveExness) {
    liveById.set(item.id.toUpperCase(), item);
  }
  const merged: Instrument[] = [];
  const seen = new Set<string>();
  for (const item of existing) {
    const key = item.id.toUpperCase();
    const liveHit = liveById.get(key);
    if (liveHit) {
      merged.push({
        ...item,
        providerSymbol: liveHit.providerSymbol,
        feedStatus: 'CONNECTED',
        isActive: true,
      });
      seen.add(key);
    } else {
      merged.push(item);
      seen.add(key);
    }
  }
  for (const item of liveExness) {
    const key = item.id.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

export function mergeExnessInstrumentsIfChanged(
  existing: readonly Instrument[],
  liveExness: readonly Instrument[],
): Instrument[] | null {
  if (liveExness.length === 0) return null;
  const existingById = new Map<string, Instrument>();
  for (const item of existing) {
    existingById.set(item.id.toUpperCase(), item);
  }
  let changed = false;
  for (const item of liveExness) {
    const prev = existingById.get(item.id.toUpperCase());
    if (!prev || prev.providerSymbol !== item.providerSymbol || prev.feedStatus !== 'CONNECTED') {
      changed = true;
      break;
    }
  }
  if (!changed) return null;
  return mergeExnessInstrumentsIntoCatalog(existing, liveExness);
}

export function mergeExnessMobileSymbolsIntoCatalog(
  existing: readonly MobileSymbolEntry[],
  liveExness: readonly MobileSymbolEntry[],
): MobileSymbolEntry[] {
  if (liveExness.length === 0) return [...existing];
  const liveById = new Map<string, MobileSymbolEntry>();
  for (const item of liveExness) {
    liveById.set(item.id.toUpperCase(), item);
  }
  const merged: MobileSymbolEntry[] = [];
  const seen = new Set<string>();
  for (const item of existing) {
    const key = item.id.toUpperCase();
    const liveHit = liveById.get(key);
    if (liveHit) {
      merged.push({ ...item, providerPair: liveHit.providerPair });
      seen.add(key);
    } else {
      merged.push(item);
      seen.add(key);
    }
  }
  for (const item of liveExness) {
    const key = item.id.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

export function mergeExnessMobileSymbolsIfChanged(
  existing: readonly MobileSymbolEntry[],
  liveExness: readonly MobileSymbolEntry[],
): MobileSymbolEntry[] | null {
  if (liveExness.length === 0) return null;
  const existingById = new Map<string, MobileSymbolEntry>();
  for (const item of existing) {
    existingById.set(item.id.toUpperCase(), item);
  }
  let changed = false;
  for (const item of liveExness) {
    const prev = existingById.get(item.id.toUpperCase());
    if (!prev || prev.providerPair !== item.providerPair) {
      changed = true;
      break;
    }
  }
  if (!changed) return null;
  return mergeExnessMobileSymbolsIntoCatalog(existing, liveExness);
}

export async function fetchAndBuildLiveExnessInstruments(opts?: {
  forceRefresh?: boolean;
  fetchFn?: typeof fetch;
}): Promise<CachedExnessLiveCatalog | null> {
  const activeFeed = await resolveActiveExnessDirectChartFeed({
    forceRefresh: opts?.forceRefresh,
    fetchFn: opts?.fetchFn,
  });
  if (!activeFeed) {
    return null;
  }

  const nowMs = Date.now();
  if (
    !opts?.forceRefresh &&
    cachedLiveCatalog &&
    cachedLiveCatalog.accountId === activeFeed.accountId &&
    nowMs - cachedLiveCatalog.fetchedAtMs < CATALOG_CACHE_TTL_MS &&
    cachedLiveCatalog.rawSymbols.length > 0
  ) {
    return cachedLiveCatalog;
  }

  if (!opts?.forceRefresh && inFlightLiveCatalog) {
    return inFlightLiveCatalog;
  }

  const task = (async (): Promise<CachedExnessLiveCatalog | null> => {
    const res = await fetchExnessDirectInstrumentsClient(
      activeFeed.workerUrl,
      activeFeed.token,
      opts?.fetchFn ?? fetch,
    );
    if (!res.ok || res.instruments.length === 0) {
      return cachedLiveCatalog && cachedLiveCatalog.accountId === activeFeed.accountId
        ? cachedLiveCatalog
        : null;
    }
    const next: CachedExnessLiveCatalog = {
      accountId: activeFeed.accountId,
      fetchedAtMs: Date.now(),
      rawSymbols: res.instruments,
      desktopInstruments: buildExnessDesktopInstruments(res.instruments),
      mobileSymbols: buildExnessMobileSymbols(res.instruments),
    };
    cachedLiveCatalog = next;
    return next;
  })();

  inFlightLiveCatalog = task;
  try {
    return await task;
  } finally {
    if (inFlightLiveCatalog === task) {
      inFlightLiveCatalog = null;
    }
  }
}
