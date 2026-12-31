import type { IndicatorTypeId } from '../types/market';

export interface IndicatorCatalogItem {
  typeId: IndicatorTypeId;
  name: string;
  shortLabel: string;
  pane: 'overlay' | 'oscillator';
  description: string;
  defaultParams: Record<string, number>;
  defaultColor: string;
}

export const IMPLEMENTED_INDICATORS_CATALOG: readonly IndicatorCatalogItem[] = [
  {
    typeId: 'sma',
    name: 'Simple Moving Average (SMA)',
    shortLabel: 'SMA',
    pane: 'overlay',
    description: 'Arithmetic mean of closing prices over N bars.',
    defaultParams: { period: 20 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'ema',
    name: 'Exponential Moving Average (EMA)',
    shortLabel: 'EMA',
    pane: 'overlay',
    description: 'Exponentially weighted moving average giving higher weight to recent closes.',
    defaultParams: { period: 20 },
    defaultColor: '#2962FF',
  },
  {
    typeId: 'ema_ribbon',
    name: 'Multi-EMA Ribbon (9 / 20 / 50 / 200)',
    shortLabel: 'EMA Ribbon',
    pane: 'overlay',
    description: 'Plots 4 customizable Exponential Moving Averages (default 9, 20, 50, 200) together on one clean overlay.',
    defaultParams: { ema1: 9, ema2: 20, ema3: 50, ema4: 200 },
    defaultColor: '#22D3EE',
  },
  {
    typeId: 'ichimoku',
    name: 'Ichimoku Cloud (Ichimoku Kinko Hyo)',
    shortLabel: 'Ichimoku',
    pane: 'overlay',
    description: 'Full 5-line Ichimoku system: Tenkan-sen, Kijun-sen, forward-shifted Senkou Span A/B cloud & Chikou Span.',
    defaultParams: { conversionPeriods: 9, basePeriods: 26, laggingSpan2Periods: 52, displacement: 26 },
    defaultColor: '#2962FF',
  },
  {
    typeId: 'psar',
    name: 'Parabolic SAR (PSAR)',
    shortLabel: 'PSAR',
    pane: 'overlay',
    description: 'Wilder Parabolic Stop-And-Reverse trailing stop indicator.',
    defaultParams: { start: 0.02, increment: 0.02, maximum: 0.2 },
    defaultColor: '#22D3EE',
  },
  {
    typeId: 'bb',
    name: 'Bollinger Bands (BB)',
    shortLabel: 'BB',
    pane: 'overlay',
    description: 'SMA basis with upper and lower standard deviation envelopes.',
    defaultParams: { period: 20, stdDev: 2 },
    defaultColor: '#8B5CF6',
  },
  {
    typeId: 'vwap',
    name: 'Session VWAP (UTC Day)',
    shortLabel: 'VWAP',
    pane: 'overlay',
    description: 'Volume-weighted average typical price anchored to each UTC trading day.',
    defaultParams: {},
    defaultColor: '#06B6D4',
  },
  {
    typeId: 'rsi',
    name: 'Relative Strength Index (RSI)',
    shortLabel: 'RSI',
    pane: 'oscillator',
    description: 'Wilder momentum oscillator (0-100) plotted in lower sub-pane.',
    defaultParams: { period: 14 },
    defaultColor: '#EC4899',
  },
  {
    typeId: 'macd',
    name: 'MACD (Moving Average Convergence Divergence)',
    shortLabel: 'MACD',
    pane: 'oscillator',
    description: 'Trend-following momentum indicator showing the relationship between two exponential moving averages.',
    defaultParams: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },
    defaultColor: '#2962FF',
  },
  {
    typeId: 'atr',
    name: 'Average True Range (ATR)',
    shortLabel: 'ATR',
    pane: 'oscillator',
    description: 'Market volatility indicator measuring the degree of price fluctuation using Wilder smoothing.',
    defaultParams: { period: 14 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'adx',
    name: 'ADX + DI (Average Directional Index)',
    shortLabel: 'ADX',
    pane: 'oscillator',
    description: 'Wilder trend-strength oscillator with ADX, +DI and -DI directional lines.',
    defaultParams: { diLength: 14, adxSmoothing: 14, trendLevel: 25 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'stoch',
    name: 'Stochastic Oscillator (%K / %D)',
    shortLabel: 'Stoch',
    pane: 'oscillator',
    description: 'Classic momentum oscillator comparing close to N-bar High–Low range with 80/20 bands.',
    defaultParams: { kPeriod: 14, smoothK: 3, dPeriod: 3, overbought: 80, oversold: 20 },
    defaultColor: '#2962FF',
  },
  {
    typeId: 'stoch_rsi',
    name: 'Stochastic RSI (Stoch RSI)',
    shortLabel: 'Stoch RSI',
    pane: 'oscillator',
    description: 'Applies Stochastic formula to Wilder RSI for responsive overbought/oversold momentum turns.',
    defaultParams: { rsiPeriod: 14, stochPeriod: 14, smoothK: 3, smoothD: 3, overbought: 80, oversold: 20 },
    defaultColor: '#06B6D4',
  },
  {
    typeId: 'supertrend',
    name: 'Supertrend',
    shortLabel: 'Supertrend',
    pane: 'overlay',
    description: 'Dynamic volatility trailing stop indicator based on ATR and price median.',
    defaultParams: { period: 10, multiplier: 3 },
    defaultColor: '#10B981',
  },
  {
    typeId: 'volume',
    name: 'Volume Histogram',
    shortLabel: 'Volume',
    pane: 'overlay',
    description: 'Real OHLCV candle volume plotted cleanly at the lower chart margin.',
    defaultParams: {},
    defaultColor: '#089981',
  },
  {
    typeId: 'cvd',
    name: 'Cumulative Volume Delta (CVD)',
    shortLabel: 'CVD',
    pane: 'oscillator',
    description: 'Cumulative delta. The standard chart indicator estimates delta from OHLCV candle shape; footprint inputs are available through footprint views.',
    defaultParams: { resetSession: 1, detectDivergence: 0, detectHidden: 1, lookback: 5 },
    defaultColor: '#00BCD4',
  },
  {
    typeId: 'pace_of_tape',
    name: 'Pace of Tape (PoT)',
    shortLabel: 'Pace of Tape',
    pane: 'oscillator',
    description: 'Normalized orderflow volume & trade velocity ratio relative to rolling session median (2.0x = burst alert level).',
    defaultParams: { lookback: 20 },
    defaultColor: '#FACC15',
  },
  // Tier 3 Pro Technical Overlays & Oscillators
  {
    typeId: 'keltner',
    name: 'Keltner Channels (KC)',
    shortLabel: 'KC',
    pane: 'overlay',
    description: 'EMA/SMA basis with ATR-based upper and lower volatility envelopes.',
    defaultParams: { period: 20, atrPeriod: 10, multiplier: 2, useEma: 1 },
    defaultColor: '#0EA5E9',
  },
  {
    typeId: 'donchian',
    name: 'Donchian Channels (DC)',
    shortLabel: 'DC',
    pane: 'overlay',
    description: 'N-bar Highest High, Lowest Low & Midline breakout channel.',
    defaultParams: { period: 20 },
    defaultColor: '#3B82F6',
  },
  {
    typeId: 'chandelier',
    name: 'Chandelier Exit (CE)',
    shortLabel: 'Chandelier',
    pane: 'overlay',
    description: 'ATR-based volatility trailing stop for Long and Short trend management.',
    defaultParams: { period: 22, multiplier: 3, useClose: 1 },
    defaultColor: '#22D3EE',
  },
  {
    typeId: 'hma',
    name: 'Hull Moving Average (HMA)',
    shortLabel: 'HMA',
    pane: 'overlay',
    description: 'Ultra-low-lag weighted moving average designed for fast trend turns.',
    defaultParams: { period: 9 },
    defaultColor: '#14B8A6',
  },
  {
    typeId: 'wma',
    name: 'Weighted Moving Average (WMA)',
    shortLabel: 'WMA',
    pane: 'overlay',
    description: 'Linearly weighted moving average giving higher weight to recent bars.',
    defaultParams: { period: 20 },
    defaultColor: '#EC4899',
  },
  {
    typeId: 'dema',
    name: 'Double Exponential Moving Average (DEMA)',
    shortLabel: 'DEMA',
    pane: 'overlay',
    description: 'Lag-reduced double EMA (2·EMA − EMA(EMA)) for responsive trend tracking.',
    defaultParams: { period: 20 },
    defaultColor: '#A855F7',
  },
  {
    typeId: 'ttm_squeeze',
    name: 'TTM Squeeze (Momentum + Compression Dots)',
    shortLabel: 'TTM Squeeze',
    pane: 'oscillator',
    description: 'Bollinger-inside-Keltner volatility compression dots with Linear Regression momentum histogram.',
    defaultParams: { bbLength: 20, bbMult: 2, kcLength: 20, kcMult: 1.5 },
    defaultColor: '#26A69A',
  },
  {
    typeId: 'mfi',
    name: 'Money Flow Index (MFI)',
    shortLabel: 'MFI',
    pane: 'oscillator',
    description: 'Volume-weighted momentum oscillator (0–100) with 80/20 overbought/oversold guides.',
    defaultParams: { period: 14, overbought: 80, oversold: 20 },
    defaultColor: '#10B981',
  },
  {
    typeId: 'obv',
    name: 'On-Balance Volume (OBV)',
    shortLabel: 'OBV',
    pane: 'oscillator',
    description: 'Cumulative signed volume flow indicator with optional Signal SMA.',
    defaultParams: { smaPeriod: 20 },
    defaultColor: '#3B82F6',
  },
  {
    typeId: 'cci',
    name: 'Commodity Channel Index (CCI)',
    shortLabel: 'CCI',
    pane: 'oscillator',
    description: 'Mean-deviation cyclical oscillator with +100 / 0 / -100 reference bands.',
    defaultParams: { period: 20, upperBand: 100, lowerBand: -100 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'williams_r',
    name: 'Williams %R (%R)',
    shortLabel: '%R',
    pane: 'oscillator',
    description: 'Fast momentum oscillator (-100 to 0) with -20 / -80 overbought/oversold guides.',
    defaultParams: { period: 14, overbought: -20, oversold: -80 },
    defaultColor: '#A855F7',
  },
  // Tier 4 Pro Oscillators
  {
    typeId: 'rvol',
    name: 'Relative Volume (RVOL — Time-of-Day Surge)',
    shortLabel: 'RVOL',
    pane: 'oscillator',
    description: 'Compares live bar volume to same time-of-day historical average with 2.0x breakout spike threshold.',
    defaultParams: { lookback: 20, threshold: 2, useTimeOfDay: 1 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'cmf',
    name: 'Chaikin Money Flow (CMF)',
    shortLabel: 'CMF',
    pane: 'oscillator',
    description: 'Volume-weighted accumulation/distribution pressure oscillator (-1 to +1).',
    defaultParams: { period: 20, upperBand: 0.1, lowerBand: -0.1 },
    defaultColor: '#10B981',
  },
  {
    typeId: 'ad_line',
    name: 'Accumulation / Distribution (A/D Line)',
    shortLabel: 'A/D',
    pane: 'oscillator',
    description: 'Cumulative Money Flow Volume tracking institutional buying vs distribution with Signal SMA.',
    defaultParams: { smaPeriod: 20 },
    defaultColor: '#06B6D4',
  },
  {
    typeId: 'ao',
    name: 'Awesome Oscillator (AO)',
    shortLabel: 'AO',
    pane: 'oscillator',
    description: 'Bill Williams 5/34 HL2 SMA momentum histogram around the zero line.',
    defaultParams: { fastPeriod: 5, slowPeriod: 34 },
    defaultColor: '#089981',
  },
  {
    typeId: 'roc',
    name: 'Rate of Change (ROC %)',
    shortLabel: 'ROC',
    pane: 'oscillator',
    description: 'Percentage price velocity oscillator measuring momentum speed over N bars.',
    defaultParams: { period: 9 },
    defaultColor: '#3B82F6',
  },
  {
    typeId: 'bbw',
    name: 'Bollinger Band Width (BBW %)',
    shortLabel: 'BBW',
    pane: 'oscillator',
    description: 'Normalized percentage width between Upper and Lower Bollinger Bands to spot volatility squeezes.',
    defaultParams: { period: 20, stdDev: 2 },
    defaultColor: '#8B5CF6',
  },
  {
    typeId: 'bb_pct_b',
    name: 'Bollinger %B (%B)',
    shortLabel: '%B',
    pane: 'oscillator',
    description: 'Price position relative to Bollinger Bands (0 = Lower Band, 0.5 = Basis, 1 = Upper Band).',
    defaultParams: { period: 20, stdDev: 2 },
    defaultColor: '#EC4899',
  },
] as const;

export function getIndicatorMeta(typeId: IndicatorTypeId): IndicatorCatalogItem {
  return (
    IMPLEMENTED_INDICATORS_CATALOG.find((item) => item.typeId === typeId) ??
    IMPLEMENTED_INDICATORS_CATALOG[1]
  );
}

/**
 * Canonical indicator display name incorporating live parameter tuples so legend rows,
 * Object Tree entries, and settings titles stay in sync after parameter edits or resets.
 */
export function formatIndicatorDisplayName(
  typeId: IndicatorTypeId,
  params?: Record<string, number> | null,
  shortLabelOverride?: string,
): string {
  const meta = getIndicatorMeta(typeId);
  const label = shortLabelOverride || meta.shortLabel;
  const p = params ?? meta.defaultParams;
  if (typeId === 'ema_ribbon') {
    const vals = [p.ema1 ?? 9, p.ema2 ?? 20, p.ema3 ?? 50, p.ema4 ?? 200]
      .map((v) => Math.round(v))
      .filter((v) => v > 0);
    return vals.length > 0 ? `${label} (${vals.join('/')})` : label;
  }
  if (typeId === 'ichimoku') {
    const c = Math.round(p.conversionPeriods ?? 9);
    const b = Math.round(p.basePeriods ?? 26);
    const s2 = Math.round(p.laggingSpan2Periods ?? 52);
    return `${label} (${c}, ${b}, ${s2})`;
  }
  if (typeId === 'psar') {
    const st = Number(p.start ?? 0.02);
    const inc = Number(p.increment ?? 0.02);
    const mx = Number(p.maximum ?? 0.2);
    return `${label} (${st}, ${inc}, ${mx})`;
  }
  if (typeId === 'adx') {
    const d = Math.round(p.diLength ?? 14);
    const s = Math.round(p.adxSmoothing ?? 14);
    return d === s ? `${label} (${d})` : `${label} (${d}, ${s})`;
  }
  if (typeId === 'stoch') {
    const k = Math.round(p.kPeriod ?? 14);
    const sk = Math.round(p.smoothK ?? 3);
    const d = Math.round(p.dPeriod ?? 3);
    return `${label} (${k}, ${sk}, ${d})`;
  }
  if (typeId === 'stoch_rsi') {
    const r = Math.round(p.rsiPeriod ?? 14);
    const sp = Math.round(p.stochPeriod ?? 14);
    const sk = Math.round(p.smoothK ?? 3);
    const sd = Math.round(p.smoothD ?? 3);
    return `${label} (${r}, ${sp}, ${sk}, ${sd})`;
  }
  if (typeId === 'macd') {
    const f = Math.round(p.fastPeriod ?? 12);
    const s = Math.round(p.slowPeriod ?? 26);
    const sig = Math.round(p.signalPeriod ?? 9);
    return `${label} (${f}, ${s}, ${sig})`;
  }
  if (typeId === 'bb') {
    const per = Math.round(p.period ?? 20);
    const sd = Number(p.stdDev ?? 2);
    return `${label} (${per}, ${sd})`;
  }
  if (typeId === 'supertrend') {
    const per = Math.round(p.period ?? 10);
    const m = Number(p.multiplier ?? 3);
    return `${label} (${per}, ${m})`;
  }
  if (typeId === 'pace_of_tape') {
    const lb = Math.round(p.lookback ?? 20);
    return `${label} (${lb})`;
  }
  if (typeId === 'keltner') {
    const per = Math.round(p.period ?? 20);
    const atrP = Math.round(p.atrPeriod ?? 10);
    const m = Number(p.multiplier ?? 2);
    return `${label} (${per}, ${atrP}, ${m})`;
  }
  if (typeId === 'donchian') {
    const per = Math.round(p.period ?? 20);
    return `${label} (${per})`;
  }
  if (typeId === 'chandelier') {
    const per = Math.round(p.period ?? 22);
    const m = Number(p.multiplier ?? 3);
    return `${label} (${per}, ${m})`;
  }
  if (typeId === 'ttm_squeeze') {
    const bbL = Math.round(p.bbLength ?? 20);
    const kcL = Math.round(p.kcLength ?? 20);
    return `${label} (${bbL}, ${kcL})`;
  }
  if (typeId === 'obv') {
    const sp = Math.round(p.smaPeriod ?? 20);
    return sp >= 2 ? `${label} (${sp})` : label;
  }
  if (typeId === 'ad_line') {
    const sp = Math.round(p.smaPeriod ?? 20);
    return sp >= 2 ? `${label} (${sp})` : label;
  }
  if (typeId === 'rvol') {
    const lb = Math.round(p.lookback ?? 20);
    const th = Number(p.threshold ?? 2);
    return `${label} (${lb}, ${th}x)`;
  }
  if (typeId === 'ao') {
    const f = Math.round(p.fastPeriod ?? 5);
    const s = Math.round(p.slowPeriod ?? 34);
    return `${label} (${f}, ${s})`;
  }
  if (typeId === 'bbw' || typeId === 'bb_pct_b') {
    const per = Math.round(p.period ?? 20);
    const sd = Number(p.stdDev ?? 2);
    return `${label} (${per}, ${sd})`;
  }
  if (typeId === 'vwap' || typeId === 'cvd' || typeId === 'volume') {
    return label;
  }
  const per = p.period;
  return typeof per === 'number' && Number.isFinite(per) && per > 0
    ? `${label} (${Math.round(per)})`
    : label;
}
