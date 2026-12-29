/**
 * LiveQuotesService — Pure TypeScript HTTP REST real-time batch quote engine
 * running in Electron Main (bypasses renderer CSP, zero Python sidecars, zero WebSockets).
 *
 * Supplies sub-2s real-time quotes with genuine daily / 24h % change for:
 *  - Crypto: BTCUSDT, ETHUSDT (Binance Vision / Binance REST 24hr ticker)
 *  - Forex:  EURUSD (Swissquote zero-delay BBO + Yahoo daily prevClose reference)
 *  - NSE:    NIFTY50, BANKNIFTY, INDIAVIX (FYERS v3 Quotes -> NSE allIndices -> Yahoo Finance v8)
 */

export interface LiveQuotesFyersCredentials {
  appId: string;
  accessToken: string;
  fyersId?: string;
  secretKey?: string;
}

export type LiveQuotesFyersCredentialsProvider = () => LiveQuotesFyersCredentials | null;
export type LiveQuotesBinanceCredentialsProvider = () => { apiKey: string } | null;

export interface LiveBannerQuoteItem {
  key: string;
  instrumentId: string;
  symbol: string;
  lastPrice: number;
  changeAbs: number;
  changePercent: number;
  volume: number;
  source: string;
  updatedAtMs: number;
}

export interface LiveQuotesServiceOptions {
  getFyersCredentials?: LiveQuotesFyersCredentialsProvider;
  getBinanceCredentials?: LiveQuotesBinanceCredentialsProvider;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 4500;
const NSE_FYERS_TTL_MS = 1500;
const BINANCE_QUOTES_TTL_MS = 2000;
const BINANCE_SPOT_QUOTE_HOSTS = [
  'https://api.binance.com',
  'https://api1.binance.com',
  'https://api2.binance.com',
];

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CacheSlot<T> {
  data: T;
  fetchedAtMs: number;
}

function normalizeQuoteKey(raw: string): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^BINANCE[_:]SPOT:/, '')
    .replace(/^EXNESS:FOREX:/, '')
    .replace(/^FYERS:INDEX:/, '')
    .replace(/^NSE:/, '')
    .replace(/-INDEX$/, '')
    .replace(/\s+/g, '');

  if (clean === 'NIFTY' || clean === 'NIFTY50') return 'NIFTY50';
  if (clean === 'BANKNIFTY' || clean === 'NIFTYBANK') return 'BANKNIFTY';
  if (clean === 'INDIAVIX' || clean === 'VIX') return 'INDIAVIX';
  if (clean === 'BTCUSD' || clean === 'BTCUSDT' || clean === 'BTC') return 'BTCUSDT';
  if (clean === 'ETHUSD' || clean === 'ETHUSDT' || clean === 'ETH') return 'ETHUSDT';
  if (clean === 'EURUSD' || clean === 'EUR/USD') return 'EURUSD';
  return clean;
}

export class LiveQuotesService {
  private readonly getFyersCredentials?: LiveQuotesFyersCredentialsProvider;
  private readonly getBinanceCredentials?: LiveQuotesBinanceCredentialsProvider;
  private readonly timeoutMs: number;

  private nseCache: CacheSlot<Record<string, LiveBannerQuoteItem>> | null = null;
  private nseInFlight: Promise<Record<string, LiveBannerQuoteItem>> | null = null;
  private binanceCache: CacheSlot<Record<string, LiveBannerQuoteItem>> | null = null;
  private binanceRateLimitUntilMs = 0;

  constructor(options?: LiveQuotesServiceOptions) {
    this.getFyersCredentials = options?.getFyersCredentials;
    this.getBinanceCredentials = options?.getBinanceCredentials;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public invalidateCaches(): void {
    this.nseCache = null;
    this.binanceCache = null;
    this.binanceRateLimitUntilMs = 0;
  }

  public async getBatchQuotes(rawKeys?: string[]): Promise<Record<string, LiveBannerQuoteItem>> {
    const requestedKeys =
      Array.isArray(rawKeys) && rawKeys.length > 0
        ? Array.from(new Set(rawKeys.map(normalizeQuoteKey).filter(Boolean)))
        : ['NIFTY50', 'BANKNIFTY', 'INDIAVIX'];

    // Strict BYO-Broker Mode: serve ONLY NSE quotes via user's personal FYERS and Crypto quotes via user's personal Binance Read-Only API Key.
    const needNse = requestedKeys.some((k) => k === 'NIFTY50' || k === 'BANKNIFTY' || k === 'INDIAVIX');
    const binanceKeys = requestedKeys.filter((k) => /(USDT|USDC|BUSD|FDUSD)$/.test(k));

    const [nseMap, binanceMap] = await Promise.all([
      needNse ? this.fetchNseIndicesQuotes() : Promise.resolve({} as Record<string, LiveBannerQuoteItem>),
      binanceKeys.length > 0
        ? this.fetchBinanceQuotes(binanceKeys)
        : Promise.resolve({} as Record<string, LiveBannerQuoteItem>),
    ]);

    const result: Record<string, LiveBannerQuoteItem> = {};
    for (const k of requestedKeys) {
      if (nseMap[k]) {
        result[k] = nseMap[k];
      } else if (binanceMap[k]) {
        result[k] = binanceMap[k];
      }
    }
    return result;
  }

  private async fetchBinanceQuotes(symbols: string[]): Promise<Record<string, LiveBannerQuoteItem>> {
    const apiKey = this.getBinanceCredentials?.()?.apiKey?.trim() ?? '';
    if (!apiKey) return {};
    const nowMs = Date.now();
    if (this.binanceRateLimitUntilMs > nowMs) {
      return this.binanceCache?.data ?? {};
    }
    if (
      this.binanceCache &&
      nowMs - this.binanceCache.fetchedAtMs < BINANCE_QUOTES_TTL_MS &&
      symbols.every((s) => Boolean(this.binanceCache?.data[s]))
    ) {
      return this.binanceCache.data;
    }

    const cleanSymbols = Array.from(new Set(symbols.filter((s) => /^[A-Z0-9]{4,20}$/.test(s)))).slice(0, 30);
    if (cleanSymbols.length === 0) return {};
    const qs = encodeURIComponent(JSON.stringify(cleanSymbols));

    for (const host of BINANCE_SPOT_QUOTE_HOSTS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await fetch(`${host}/api/v3/ticker/24hr?symbols=${qs}`, {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'application/json',
            'X-MBX-APIKEY': apiKey,
          },
          signal: controller.signal,
        });
        if (res.status === 429 || res.status === 418) {
          this.binanceRateLimitUntilMs = Date.now() + (res.status === 418 ? 120_000 : 30_000);
          return this.binanceCache?.data ?? {};
        }
        if (res.status === 401 || res.status === 403) {
          return {};
        }
        if (!res.ok) continue;
        const rows = (await res.json().catch(() => null)) as Array<Record<string, string | number>> | null;
        if (!Array.isArray(rows)) continue;
        const merged: Record<string, LiveBannerQuoteItem> = { ...(this.binanceCache?.data ?? {}) };
        const ts = Date.now();
        for (const row of rows) {
          const sym = String(row.symbol || '').toUpperCase();
          const lastPrice = Number(row.lastPrice ?? 0);
          if (!sym || !Number.isFinite(lastPrice) || lastPrice <= 0) continue;
          merged[sym] = {
            key: sym,
            instrumentId: `BINANCE_SPOT:${sym}`,
            symbol: sym,
            lastPrice,
            changeAbs: Number(row.priceChange ?? 0) || 0,
            changePercent: Number(row.priceChangePercent ?? 0) || 0,
            volume: Number(row.volume ?? 0) || 0,
            source: 'BINANCE_BYO_REST',
            updatedAtMs: ts,
          };
        }
        this.binanceCache = { data: merged, fetchedAtMs: ts };
        return merged;
      } catch {
        // Try next Binance host
      } finally {
        clearTimeout(timer);
      }
    }
    return this.binanceCache?.data ?? {};
  }

  private async fetchJson<T>(url: string, headers?: Record<string, string>, timeoutOverride?: number): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutOverride ?? this.timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json',
          ...(headers ?? {}),
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchNseViaFyers(): Promise<Record<string, LiveBannerQuoteItem>> {
    const creds = this.getFyersCredentials?.();
    if (!creds?.appId || !creds?.accessToken) return {};
    const authHeader = creds.accessToken.includes(':')
      ? creds.accessToken
      : `${creds.appId}:${creds.accessToken}`;
    const url =
      'https://api-t1.fyers.in/data/quotes?symbols=NSE:NIFTY50-INDEX,NSE:NIFTYBANK-INDEX,NSE:INDIAVIX-INDEX';
    const payload = await this.fetchJson<{
      s?: string;
      d?: Array<{
        n?: string;
        v?: { lp?: number; ch?: number; chp?: number; volume?: number };
      }>;
    }>(url, { Authorization: authHeader });

    if (!payload || payload.s !== 'ok' || !Array.isArray(payload.d)) return {};
    const out: Record<string, LiveBannerQuoteItem> = {};
    const ts = Date.now();
    for (const row of payload.d) {
      const n = String(row.n || '').toUpperCase();
      const v = row.v;
      if (!v || typeof v.lp !== 'number' || !Number.isFinite(v.lp) || v.lp <= 0) continue;
      if (n.includes('NIFTY50')) {
        out.NIFTY50 = {
          key: 'NIFTY50',
          instrumentId: 'FYERS:INDEX:NIFTY50',
          symbol: 'NIFTY 50',
          lastPrice: v.lp,
          changeAbs: Number(v.ch) || 0,
          changePercent: Number(v.chp) || 0,
          volume: Number(v.volume) || 0,
          source: 'FYERS_V3_QUOTES',
          updatedAtMs: ts,
        };
      } else if (n.includes('NIFTYBANK')) {
        out.BANKNIFTY = {
          key: 'BANKNIFTY',
          instrumentId: 'FYERS:INDEX:BANKNIFTY',
          symbol: 'BANKNIFTY',
          lastPrice: v.lp,
          changeAbs: Number(v.ch) || 0,
          changePercent: Number(v.chp) || 0,
          volume: Number(v.volume) || 0,
          source: 'FYERS_V3_QUOTES',
          updatedAtMs: ts,
        };
      } else if (n.includes('INDIAVIX')) {
        out.INDIAVIX = {
          key: 'INDIAVIX',
          instrumentId: 'FYERS:INDEX:INDIAVIX',
          symbol: 'INDIAVIX',
          lastPrice: v.lp,
          changeAbs: Number(v.ch) || 0,
          changePercent: Number(v.chp) || 0,
          volume: 0,
          source: 'FYERS_V3_QUOTES',
          updatedAtMs: ts,
        };
      }
    }
    return out;
  }

  private async fetchNseIndicesQuotes(): Promise<Record<string, LiveBannerQuoteItem>> {
    const nowMs = Date.now();
    const hasFyers = Boolean(this.getFyersCredentials?.()?.accessToken);
    if (!hasFyers) {
      return {};
    }
    if (this.nseCache && nowMs - this.nseCache.fetchedAtMs < NSE_FYERS_TTL_MS) {
      return this.nseCache.data;
    }
    if (this.nseInFlight) return this.nseInFlight;

    this.nseInFlight = (async () => {
      try {
        const out = await this.fetchNseViaFyers();
        if (Object.keys(out).length > 0) {
          this.nseCache = { data: out, fetchedAtMs: Date.now() };
          return out;
        }
      } catch {
        // Strict BYO-only: never fall back to unauthenticated NSE website scraping
      }
      return this.nseCache?.data ?? {};
    })().finally(() => {
      this.nseInFlight = null;
    });
    return this.nseInFlight;
  }
}
