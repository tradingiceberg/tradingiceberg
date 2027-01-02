/**
 * Real-Price Secondary Symbol Replay Registry.
 *
 * When Bar Replay runs on a multi-chart split (e.g. Spot + CE + PE in 3-Split),
 * each secondary pane publishes its exact real broker historical candle at the
 * current replay cutoff timestamp here.
 *
 * Paper trading MTM and SL/TP evaluation consult this registry first so option
 * replay positions are ALWAYS priced from 100% real historical CE/PE candles
 * instead of synthetic Black-Scholes approximations.
 */

export interface ReplaySymbolCandleSnapshot {
  instrumentId: string;
  symbol: string;
  open: number;
  high: number;
  low: number;
  close: number;
  openTimeMs: number;
  cutoffMs: number;
}

const replayCandleMap = new Map<string, ReplaySymbolCandleSnapshot>();

function buildReplayLookupKeys(
  instrumentId?: string,
  symbol?: string,
  contractSymbol?: string,
): string[] {
  const keys = new Set<string>();
  const addVariants = (raw?: string) => {
    if (!raw || typeof raw !== 'string') return;
    const upper = raw.trim().toUpperCase();
    if (!upper) return;
    keys.add(upper);
    const strippedPrefix = upper.replace(/^(?:FYERS:OPTIONS:|DHAN:OPTIONS:|UPSTOX:OPTIONS:|ZERODHA:OPTIONS:|OPTION:|COINDCX_OPTIONS:|DELTA_OPTIONS:)/i, '');
    if (strippedPrefix) {
      keys.add(strippedPrefix);
      const withoutExchange = strippedPrefix.replace(/^(?:NSE:|BSE:|NFO:|BFO:|MCX:)/i, '');
      if (withoutExchange) keys.add(withoutExchange);
    }
    const lastColon = upper.lastIndexOf(':');
    if (lastColon >= 0 && lastColon < upper.length - 1) {
      keys.add(upper.slice(lastColon + 1));
    }
  };
  addVariants(instrumentId);
  addVariants(symbol);
  addVariants(contractSymbol);
  return Array.from(keys);
}

export function publishReplaySymbolCandle(
  instrumentId: string,
  symbol: string,
  candle: { open: number; high: number; low: number; close: number; openTimeMs: number },
  cutoffMs: number,
): void {
  if (!Number.isFinite(candle.close) || candle.close <= 0) return;
  const snap: ReplaySymbolCandleSnapshot = {
    instrumentId,
    symbol,
    open: Number.isFinite(candle.open) && candle.open > 0 ? candle.open : candle.close,
    high: Number.isFinite(candle.high) && candle.high > 0 ? candle.high : candle.close,
    low: Number.isFinite(candle.low) && candle.low > 0 ? candle.low : candle.close,
    close: candle.close,
    openTimeMs: candle.openTimeMs,
    cutoffMs,
  };
  for (const key of buildReplayLookupKeys(instrumentId, symbol)) {
    replayCandleMap.set(key, snap);
  }
}

export function getReplaySymbolCandle(
  instrumentId?: string,
  symbol?: string,
  contractSymbol?: string,
): ReplaySymbolCandleSnapshot | null {
  for (const key of buildReplayLookupKeys(instrumentId, symbol, contractSymbol)) {
    const found = replayCandleMap.get(key);
    if (found) return found;
  }
  return null;
}

export function removeReplaySymbolCandle(instrumentId?: string, symbol?: string): void {
  for (const key of buildReplayLookupKeys(instrumentId, symbol)) {
    replayCandleMap.delete(key);
  }
}

export function clearReplaySymbolPrices(): void {
  replayCandleMap.clear();
}
