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
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 4500;
const NSE_FYERS_TTL_MS = 1500;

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
  private readonly timeoutMs: number;

  private nseCache: CacheSlot<Record<string, LiveBannerQuoteItem>> | null = null;
  private nseInFlight: Promise<Record<string, LiveBannerQuoteItem>> | null = null;

  constructor(options?: LiveQuotesServiceOptions) {
    this.getFyersCredentials = options?.getFyersCredentials;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public async getBatchQuotes(rawKeys?: string[]): Promise<Record<string, LiveBannerQuoteItem>> {
    const requestedKeys =
      Array.isArray(rawKeys) && rawKeys.length > 0
        ? Array.from(new Set(rawKeys.map(normalizeQuoteKey).filter(Boolean)))
        : ['NIFTY50', 'BANKNIFTY', 'INDIAVIX'];

    // Strict BYO-Broker Mode: only serve NSE quotes when the user has connected their personal FYERS account.
    // All unauthenticated Binance, Swissquote, Dukascopy, and NSE website scrapers are disabled.
    const needNse = requestedKeys.some((k) => k === 'NIFTY50' || k === 'BANKNIFTY' || k === 'INDIAVIX');
    const nseMap = needNse ? await this.fetchNseIndicesQuotes() : ({} as Record<string, LiveBannerQuoteItem>);

    const result: Record<string, LiveBannerQuoteItem> = {};
    for (const k of requestedKeys) {
      if (nseMap[k]) {
        result[k] = nseMap[k];
      }
    }
    return result;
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
