import type { CanonicalCandle } from '../types/market';

/**
 * Returns true when a candle source represents a quote-only or locally tick/trade-formed live bar
 * that lacks authoritative interval Open before stream subscription started.
 *
 * Native exchange kline streams (e.g., `BINANCE_SPOT_WS`), REST histories, and local historical
 * aggregations carry authoritative interval OHLCV and return false.
 */
export function isQuoteOrLiveCandleSource(source?: string | null): boolean {
  const upper = (source || '').trim().toUpperCase();
  if (!upper) return false;
  if (upper.includes('LIVE_QUOTES') || upper.includes('LIVE_WS') || upper.includes('PARTIAL_RECONNECT_GAP')) {
    return true;
  }
  if (
    upper === 'FYERS_WS' ||
    upper.startsWith('FYERS_WS_') ||
    upper === 'DUKASCOPY_ECN' ||
    upper === 'WS'
  ) {
    return true;
  }
  if (upper.endsWith('_LIVE') || upper.includes('_LIVE_') || upper.includes('_ROLLUP')) {
    return true;
  }
  return false;
}

/**
 * Identifies any candle originating from Exness Direct Trader API (authoritative REST or live tick stream).
 */
export function isExnessDirectCandleSource(source?: string | null): boolean {
  const lower = (source || '').trim().toLowerCase();
  return lower === 'exness_direct_api' || lower.startsWith('exness_direct_api_');
}

/**
 * Identifies any candle originating from MetaTrader 5 EA Bridge (Local or Cloud Relay).
 */
export function isMt5CandleSource(source?: string | null): boolean {
  const lower = (source || '').trim().toLowerCase();
  return lower === 'mt5_local' || lower === 'mt5_cloud' || lower === 'mt5_cloud_bridge' || lower.startsWith('mt5_');
}

/**
 * Tags a quote-synthesized / live-rolled candle so `mergeCandlePreservingRange` always lets
 * authoritative broker REST candles heal its Open, High, Low, Close, and real Volume cleanly.
 */
export function makeLiveRollupCandleSource(baseSource?: string | null): string {
  const clean = (baseSource || '').trim();
  if (!clean) return 'live_quote_rollup';
  if (isQuoteOrLiveCandleSource(clean)) return clean;
  return `${clean}_live_rollup`;
}

function parseIngestedTimeMs(iso?: string | null): number {
  if (!iso || typeof iso !== 'string') return NaN;
  return Date.parse(iso);
}

/**
 * Deterministically merges an incoming candle update with an existing candle for the same bucket.
 *
 * Guarantees:
 * - Completed historical candles are never downgraded or overwritten by incomplete/quote-only updates.
 * - Established historical `open`, `high`, and `low` are preserved when live quote updates arrive.
 * - Authoritative historical REST/aggregated bars arriving after a quote-only bar restore true session open & range.
 */
export function mergeCandlePreservingRange(
  prev: CanonicalCandle | undefined | null,
  incoming: CanonicalCandle,
): CanonicalCandle {
  if (!prev) {
    return incoming;
  }

  const prevIsLive = isQuoteOrLiveCandleSource(prev.source);
  const incIsLive = isQuoteOrLiveCandleSource(incoming.source);

  // Never overwrite or downgrade a finalized authoritative candle with an incomplete update,
  // or a finalized live candle with another incomplete live update.
  // Authoritative REST candles (`!incIsLive`) ALWAYS heal quote-synthesized/live-rolled bars (`prevIsLive`).
  if (prev.isComplete && !incoming.isComplete && (!prevIsLive || incIsLive)) {
    return prev;
  }

  // Legacy protection: do not overwrite complete full-volume candle with degraded partial volume.
  if (
    prev.isComplete &&
    !prev.hasIncompleteVolume &&
    incoming.hasIncompleteVolume &&
    (!prevIsLive || incIsLive)
  ) {
    return prev;
  }

  // Preserve an incomplete historical/REST bar's authoritative open while a live
  // or still-incomplete update ticks inside the active window; closing bars
  // (`incoming.isComplete === true`) fall through so they can promote finality.
  if (!prevIsLive && !incoming.isComplete) {
    const mergedVol = incIsLive
      ? Math.max(prev.volume || 0, incoming.volume || 0)
      : incoming.volume && incoming.volume > 0
        ? incoming.volume
        : prev.volume;
    const prevIngestMs = parseIngestedTimeMs(prev.ingestedAt);
    const incIngestMs = parseIngestedTimeMs(incoming.ingestedAt);
    const keepNewerAuthoritativeClose =
      !incIsLive &&
      Number.isFinite(prevIngestMs) &&
      Number.isFinite(incIngestMs) &&
      prevIngestMs > incIngestMs;
    const mergedOpen = prev.open;
    const mergedClose = keepNewerAuthoritativeClose ? prev.close : incoming.close;
    return {
      ...prev,
      ...incoming,
      open: mergedOpen,
      high: Math.max(mergedOpen, prev.high, incoming.high, mergedClose),
      low: Math.min(mergedOpen, prev.low, incoming.low, mergedClose),
      close: mergedClose,
      volume: mergedVol,
      buyVolume:
        typeof incoming.buyVolume === 'number' && incoming.buyVolume > 0
          ? incoming.buyVolume
          : prev.buyVolume,
      sellVolume:
        typeof incoming.sellVolume === 'number' && incoming.sellVolume > 0
          ? incoming.sellVolume
          : prev.sellVolume,
      tradeCount:
        typeof incoming.tradeCount === 'number' && incoming.tradeCount > 0
          ? incoming.tradeCount
          : prev.tradeCount,
      isComplete: prev.isComplete,
      source: prev.source,
      ingestedAt: keepNewerAuthoritativeClose ? prev.ingestedAt : incoming.ingestedAt || prev.ingestedAt,
    };
  }

  if (prevIsLive && !incIsLive) {
    const mergedVol =
      incoming.volume && incoming.volume > 0 ? incoming.volume : prev.volume;
    const mergedOpen = incoming.open;
    // Authoritative finalized exchange/historical candle cleanly overwrites temporary
    // live-quote OHLC so a transient live bad-tick spike or rolled-over gap NEVER locks in permanently!
    const authoritativeFinalReplace = Boolean(incoming.isComplete);
    // When reconciling a still-forming authoritative bar over a live-ticked forming bar,
    // preserve a strictly newer live close tick while restoring true broker Open, High, Low & Volume.
    const prevIngestMs = parseIngestedTimeMs(prev.ingestedAt);
    const incIngestMs = parseIngestedTimeMs(incoming.ingestedAt);
    const keepNewerLiveClose =
      !authoritativeFinalReplace &&
      !prev.isComplete &&
      Number.isFinite(prevIngestMs) &&
      Number.isFinite(incIngestMs) &&
      prevIngestMs > incIngestMs;
    const mergedClose = keepNewerLiveClose ? prev.close : incoming.close;
    return {
      ...prev,
      ...incoming,
      open: mergedOpen,
      high: authoritativeFinalReplace
        ? Math.max(mergedOpen, incoming.high, incoming.low, mergedClose)
        : Math.max(mergedOpen, prev.high, incoming.high, mergedClose),
      low: authoritativeFinalReplace
        ? Math.min(mergedOpen, incoming.high, incoming.low, mergedClose)
        : Math.min(mergedOpen, prev.low, incoming.low, mergedClose),
      close: mergedClose,
      volume: mergedVol,
      buyVolume:
        typeof incoming.buyVolume === 'number' && incoming.buyVolume > 0
          ? incoming.buyVolume
          : prev.buyVolume,
      sellVolume:
        typeof incoming.sellVolume === 'number' && incoming.sellVolume > 0
          ? incoming.sellVolume
          : prev.sellVolume,
      tradeCount:
        typeof incoming.tradeCount === 'number' && incoming.tradeCount > 0
          ? incoming.tradeCount
          : prev.tradeCount,
      isComplete: authoritativeFinalReplace ? true : Boolean(incoming.isComplete),
      hasIncompleteVolume: incoming.hasIncompleteVolume ?? (incoming.isComplete ? false : prev.hasIncompleteVolume),
      source: incoming.source,
      ingestedAt: keepNewerLiveClose ? prev.ingestedAt : incoming.ingestedAt || prev.ingestedAt,
    };
  }

  // Same-tier update or closing promotion: when an authoritative finalized bar promotes
  // an incomplete forming candle, trust its official OHLC cleanly instead of locking in
  // transient forming-state bad wicks.
  const authoritativeClosePromotion = Boolean(incoming.isComplete) && !prev.isComplete && !incIsLive;
  const keepIncomingOpen = Boolean(incoming.isComplete) && (!incIsLive || prevIsLive);
  const mergedOpen = keepIncomingOpen ? incoming.open : prev.open;
  const mergedClose = incoming.close;
  return {
    ...prev,
    ...incoming,
    open: mergedOpen,
    high: authoritativeClosePromotion
      ? Math.max(mergedOpen, incoming.high, incoming.low, mergedClose)
      : Math.max(mergedOpen, prev.high, incoming.high, mergedClose),
    low: authoritativeClosePromotion
      ? Math.min(mergedOpen, incoming.high, incoming.low, mergedClose)
      : Math.min(mergedOpen, prev.low, incoming.low, mergedClose),
    close: mergedClose,
    volume: authoritativeClosePromotion && incoming.volume > 0
      ? incoming.volume
      : Math.max(prev.volume || 0, incoming.volume || 0),
    buyVolume: Math.max(prev.buyVolume || 0, incoming.buyVolume || 0) || prev.buyVolume || incoming.buyVolume,
    sellVolume: Math.max(prev.sellVolume || 0, incoming.sellVolume || 0) || prev.sellVolume || incoming.sellVolume,
    tradeCount: Math.max(prev.tradeCount || 0, incoming.tradeCount || 0) || prev.tradeCount || incoming.tradeCount,
    isComplete: Boolean(prev.isComplete || incoming.isComplete),
    hasIncompleteVolume: incoming.hasIncompleteVolume ?? (incoming.isComplete ? false : prev.hasIncompleteVolume),
    source: incoming.source || prev.source,
  };
}
