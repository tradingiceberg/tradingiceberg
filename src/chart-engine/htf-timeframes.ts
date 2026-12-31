import { getNominalTimeframeDurationSec } from '../utils/timeframe';

export const HTF_CANDLE_TIMEFRAMES = ['5m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M'] as const;
export type HtfCandleTimeframe = (typeof HTF_CANDLE_TIMEFRAMES)[number];
export type HtfCandlesMode = 'single' | 'custom' | 'auto';

const HTF_SET = new Set<string>(HTF_CANDLE_TIMEFRAMES);

export function parseCustomHtfTimeframes(raw: unknown): HtfCandleTimeframe[] {
  if (typeof raw !== 'string') return ['4h'];
  const tokens = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is HtfCandleTimeframe => HTF_SET.has(s));
  const unique = Array.from(new Set(tokens));
  if (unique.length === 0) return ['4h'];
  return unique
    .sort(
      (a, b) =>
        (getNominalTimeframeDurationSec(a) ?? 0) - (getNominalTimeframeDurationSec(b) ?? 0),
    )
    .slice(0, 3);
}

export function serializeCustomHtfTimeframes(tfs: readonly HtfCandleTimeframe[]): string {
  const unique = Array.from(new Set(tfs.filter((tf) => HTF_SET.has(tf))));
  if (unique.length === 0) return '4h';
  return unique
    .sort(
      (a, b) =>
        (getNominalTimeframeDurationSec(a) ?? 0) - (getNominalTimeframeDurationSec(b) ?? 0),
    )
    .slice(0, 3)
    .join(',');
}
