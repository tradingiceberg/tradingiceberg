/**
 * Chart Drawing Tool Types, Per-Tool Customization Defaults, Visibility & Geometry Helpers.
 */

import type { CanonicalCandle, Timeframe } from '../types/market';
import { parseTimeframeInput } from '../utils/timeframe';

export type DrawingToolId =
  | 'cursor'
  | 'crosshair'
  | 'trendline'
  | 'hline'
  | 'vline'
  | 'ray'
  | 'extendedLine'
  | 'infoLine'
  | 'trendAngle'
  | 'crossLine'
  | 'parallelChannel'
  | 'brush'
  | 'highlighter'
  | 'arrowMarker'
  | 'arrow'
  | 'arrowMarkUp'
  | 'arrowMarkDown'
  | 'text'
  | 'anchoredText'
  | 'note'
  | 'priceNote'
  | 'callout'
  | 'comment'
  | 'priceLabel'
  | 'flagMark'
  | 'measure'
  | 'rectangle'
  | 'rotatedRectangle'
  | 'path'
  | 'circle'
  | 'ellipse'
  | 'polyline'
  | 'triangle'
  | 'arc'
  | 'curve'
  | 'doubleCurve'
  | 'hray'
  | 'dateRange'
  | 'dateAndPriceRange'
  | 'forecast'
  | 'barsPattern'
  | 'projection'
  | 'longPosition'
  | 'shortPosition'
  | 'fibRetracement'
  | 'trendFibExtension'
  | 'fibChannel'
  | 'gannBox'
  | 'fibTimeZone'
  | 'gannFan'
  | 'xabcdPattern'
  | 'headAndShoulders'
  | 'abcdPattern'
  | 'trianglePattern'
  | 'elliottImpulse'
  | 'elliottCorrection'
  | 'cyclicLines'
  | 'frvp'
  | 'avp'
  | 'avwap'
  | 'adp'
  | 'frdp'
  | 'frvdt';

export type DrawingToolType = Exclude<DrawingToolId, 'cursor' | 'crosshair'>;
export type DrawingLineStyle = 'solid' | 'dashed' | 'dotted';
export type DrawingFontFamily =
  | 'Segoe UI'
  | 'Bahnschrift'
  | 'Trebuchet MS'
  | 'Cascadia Mono'
  | 'Georgia'
  | 'Inter'
  | 'monospace'
  | 'serif';

export const DRAWING_FONT_OPTIONS: ReadonlyArray<{
  value: DrawingFontFamily;
  label: string;
  cssStack: string;
}> = [
  {
    value: 'Segoe UI',
    label: 'Segoe UI (Clean Pro)',
    cssStack: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  },
  {
    value: 'Bahnschrift',
    label: 'Bahnschrift (Modern Bold)',
    cssStack: '"Bahnschrift", "Segoe UI", sans-serif',
  },
  {
    value: 'Trebuchet MS',
    label: 'Trebuchet MS (Chart Classic)',
    cssStack: '"Trebuchet MS", "Segoe UI", sans-serif',
  },
  {
    value: 'Cascadia Mono',
    label: 'Cascadia Mono (Tabular)',
    cssStack: '"Cascadia Mono", "Consolas", monospace',
  },
  {
    value: 'Georgia',
    label: 'Georgia (Editorial Serif)',
    cssStack: '"Georgia", serif',
  },
  {
    value: 'Inter',
    label: 'Inter (Default Sans)',
    cssStack: '"Inter", "Segoe UI", system-ui, sans-serif',
  },
];

export function resolveDrawingFontStack(fontFamily?: DrawingFontFamily): string {
  if (!fontFamily) {
    return '"Segoe UI Variable Text", "Segoe UI", "Inter", system-ui, sans-serif';
  }
  if (fontFamily === 'monospace') {
    return '"Cascadia Mono", "Consolas", monospace';
  }
  if (fontFamily === 'serif') {
    return '"Georgia", serif';
  }
  const match = DRAWING_FONT_OPTIONS.find((opt) => opt.value === fontFamily);
  return match ? match.cssStack : '"Segoe UI Variable Text", "Segoe UI", "Inter", system-ui, sans-serif';
}
export type DrawingTextAlignV = 'top' | 'middle' | 'bottom';
export type DrawingTextAlignH = 'left' | 'center' | 'right';

export interface DrawingVisibilityBand {
  enabled: boolean;
  min: number;
  max: number;
}

export interface DrawingTimeframeVisibility {
  seconds: DrawingVisibilityBand;
  minutes: DrawingVisibilityBand;
  hours: DrawingVisibilityBand;
  days: DrawingVisibilityBand;
  weeks: DrawingVisibilityBand;
  months: DrawingVisibilityBand;
}

export interface ChartPoint {
  timeSec: number;
  price: number;
}

export interface FibLevelConfig {
  id: string;
  ratio: number;
  color: string;
  lineWidth: 1 | 2 | 3 | 4;
  lineStyle: DrawingLineStyle;
  enabled: boolean;
}

export const DEFAULT_FIB_LEVELS: ReadonlyArray<FibLevelConfig> = [
  { id: 'fib-0', ratio: 0, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.236', ratio: 0.236, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.382', ratio: 0.382, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.5', ratio: 0.5, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.618', ratio: 0.618, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.786', ratio: 0.786, color: '#06B6D4', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-1', ratio: 1, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-1.272', ratio: 1.272, color: '#84CC16', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-1.414', ratio: 1.414, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-1.618', ratio: 1.618, color: '#2962FF', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-2', ratio: 2, color: '#14B8A6', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-2.272', ratio: 2.272, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-2.414', ratio: 2.414, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-2.618', ratio: 2.618, color: '#EF4444', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-3', ratio: 3, color: '#38BDF8', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-3.272', ratio: 3.272, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-3.414', ratio: 3.414, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-3.618', ratio: 3.618, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-4', ratio: 4, color: '#FB7185', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-4.236', ratio: 4.236, color: '#EC4899', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-4.272', ratio: 4.272, color: '#EC4899', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-4.414', ratio: 4.414, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-4.618', ratio: 4.618, color: '#84CC16', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-4.764', ratio: 4.764, color: '#14B8A6', lineWidth: 1, lineStyle: 'solid', enabled: false },
];

export function cloneDefaultFibLevels(): FibLevelConfig[] {
  return DEFAULT_FIB_LEVELS.map((lvl) => ({ ...lvl }));
}

export const DEFAULT_TREND_FIB_EXT_LEVELS: ReadonlyArray<FibLevelConfig> = [
  { id: 'ext-0', ratio: 0, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-0.236', ratio: 0.236, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-0.382', ratio: 0.382, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-0.5', ratio: 0.5, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-0.618', ratio: 0.618, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-0.786', ratio: 0.786, color: '#06B6D4', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-1', ratio: 1, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-1.272', ratio: 1.272, color: '#84CC16', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-1.414', ratio: 1.414, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'ext-1.618', ratio: 1.618, color: '#2962FF', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-2', ratio: 2, color: '#14B8A6', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'ext-2.618', ratio: 2.618, color: '#EF4444', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ext-3.618', ratio: 3.618, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'ext-4.236', ratio: 4.236, color: '#EC4899', lineWidth: 1, lineStyle: 'solid', enabled: false },
];

export const DEFAULT_FIB_CHANNEL_LEVELS: ReadonlyArray<FibLevelConfig> = [
  { id: 'fch--0.618', ratio: -0.618, color: '#06B6D4', lineWidth: 1, lineStyle: 'dashed', enabled: false },
  { id: 'fch--0.236', ratio: -0.236, color: '#F43F5E', lineWidth: 1, lineStyle: 'dashed', enabled: false },
  { id: 'fch-0', ratio: 0, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fch-0.236', ratio: 0.236, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fch-0.382', ratio: 0.382, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fch-0.5', ratio: 0.5, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fch-0.618', ratio: 0.618, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fch-0.786', ratio: 0.786, color: '#06B6D4', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fch-1', ratio: 1, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fch-1.618', ratio: 1.618, color: '#2962FF', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fch-2', ratio: 2, color: '#14B8A6', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fch-2.618', ratio: 2.618, color: '#EF4444', lineWidth: 1, lineStyle: 'solid', enabled: false },
];

export const DEFAULT_GANN_BOX_PRICE_LEVELS: ReadonlyArray<FibLevelConfig> = [
  { id: 'gbp-0', ratio: 0, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbp-0.25', ratio: 0.25, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbp-0.382', ratio: 0.382, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbp-0.5', ratio: 0.5, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbp-0.618', ratio: 0.618, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbp-0.75', ratio: 0.75, color: '#06B6D4', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbp-1', ratio: 1, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
];

export const DEFAULT_GANN_BOX_TIME_LEVELS: ReadonlyArray<FibLevelConfig> = [
  { id: 'gbt-0', ratio: 0, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbt-0.25', ratio: 0.25, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbt-0.382', ratio: 0.382, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbt-0.5', ratio: 0.5, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbt-0.618', ratio: 0.618, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbt-0.75', ratio: 0.75, color: '#06B6D4', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gbt-1', ratio: 1, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
];

export const DEFAULT_FIB_TIME_ZONE_LEVELS: ReadonlyArray<FibLevelConfig> = [
  { id: 'ftz-0', ratio: 0, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-1', ratio: 1, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-2', ratio: 2, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-3', ratio: 3, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-5', ratio: 5, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-8', ratio: 8, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-13', ratio: 13, color: '#06B6D4', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-21', ratio: 21, color: '#2962FF', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-34', ratio: 34, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-55', ratio: 55, color: '#EC4899', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'ftz-89', ratio: 89, color: '#EF4444', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'ftz-144', ratio: 144, color: '#14B8A6', lineWidth: 1, lineStyle: 'solid', enabled: false },
];

export const DEFAULT_GANN_FAN_LEVELS: ReadonlyArray<FibLevelConfig> = [
  { id: 'gf-1-8', ratio: 0.125, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gf-1-4', ratio: 0.25, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gf-1-3', ratio: 0.3333, color: '#84CC16', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gf-1-2', ratio: 0.5, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gf-1-1', ratio: 1, color: '#2962FF', lineWidth: 2, lineStyle: 'solid', enabled: true },
  { id: 'gf-2-1', ratio: 2, color: '#06B6D4', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gf-3-1', ratio: 3, color: '#38BDF8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gf-4-1', ratio: 4, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'gf-8-1', ratio: 8, color: '#EC4899', lineWidth: 1, lineStyle: 'solid', enabled: true },
];

export const FIB_GANN_TOOL_SET = new Set<DrawingToolType>([
  'fibRetracement',
  'trendFibExtension',
  'fibChannel',
  'gannBox',
  'fibTimeZone',
  'gannFan',
]);

export function isFibOrGannTool(tool: DrawingToolId | string): boolean {
  return FIB_GANN_TOOL_SET.has(tool as DrawingToolType);
}

export function formatGannFanRatioLabel(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return String(ratio);
  if (Math.abs(ratio - 1) < 1e-3) return '1/1';
  if (ratio > 1) {
    const rounded = Math.round(ratio * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}/1` : `${rounded}/1`;
  }
  const inv = 1 / ratio;
  const roundedInv = Math.round(inv * 10) / 10;
  return Number.isInteger(roundedInv) ? `1/${roundedInv}` : `1/${roundedInv}`;
}

export function cloneDefaultGannTimeLevels(): FibLevelConfig[] {
  return DEFAULT_GANN_BOX_TIME_LEVELS.map((lvl) => ({ ...lvl }));
}

export function cloneDefaultLevelsForTool(tool: DrawingToolType): FibLevelConfig[] {
  if (tool === 'trendFibExtension') return DEFAULT_TREND_FIB_EXT_LEVELS.map((l) => ({ ...l }));
  if (tool === 'fibChannel') return DEFAULT_FIB_CHANNEL_LEVELS.map((l) => ({ ...l }));
  if (tool === 'gannBox') return DEFAULT_GANN_BOX_PRICE_LEVELS.map((l) => ({ ...l }));
  if (tool === 'fibTimeZone') return DEFAULT_FIB_TIME_ZONE_LEVELS.map((l) => ({ ...l }));
  if (tool === 'gannFan') return DEFAULT_GANN_FAN_LEVELS.map((l) => ({ ...l }));
  return cloneDefaultFibLevels();
}

/**
 * Computes a Fibonacci / Gann price level between `pStart` (ratio 0) and `pEnd` (ratio 1),
 * automatically using geometric log-space interpolation on Logarithmic charts (TradingView parity).
 */
export function computeFibLevelPrice(
  pStart: number,
  pEnd: number,
  ratio: number,
  isLogScale = false,
): number | null {
  if (!Number.isFinite(pStart) || !Number.isFinite(pEnd) || !Number.isFinite(ratio)) return null;
  if (isLogScale && pStart > 0 && pEnd > 0) {
    const exp = Math.log(pStart) + (Math.log(pEnd) - Math.log(pStart)) * ratio;
    if (!Number.isFinite(exp) || Math.abs(exp) > 300) return null;
    const price = Math.exp(exp);
    return Number.isFinite(price) && price > 0 ? price : null;
  }
  const price = pStart + (pEnd - pStart) * ratio;
  if (!Number.isFinite(price)) return null;
  if (isLogScale && price <= 0) return null;
  return price;
}

/**
 * Computes a 3-point Trend-Based Fib Extension level projected from pivot `pC` using swing `pA -> pB`.
 * Uses exact log-ratio scaling on Logarithmic charts.
 */
export function computeTrendFibExtPrice(
  pA: number,
  pB: number,
  pC: number,
  ratio: number,
  isReverse = false,
  isLogScale = false,
): number | null {
  if (
    !Number.isFinite(pA) ||
    !Number.isFinite(pB) ||
    !Number.isFinite(pC) ||
    !Number.isFinite(ratio)
  ) {
    return null;
  }
  const dir = isReverse ? -1 : 1;
  if (isLogScale && pA > 0 && pB > 0 && pC > 0) {
    const exp = Math.log(pC) + dir * (Math.log(pB) - Math.log(pA)) * ratio;
    if (!Number.isFinite(exp) || Math.abs(exp) > 300) return null;
    const price = Math.exp(exp);
    return Number.isFinite(price) && price > 0 ? price : null;
  }
  const price = pC + dir * (pB - pA) * ratio;
  if (!Number.isFinite(price)) return null;
  if (isLogScale && price <= 0) return null;
  return price;
}

/**
 * Computes the parallel Fib Channel baseline-shifted prices `(pr0, pr1)` at anchor times `pt0.timeSec` and `pt1.timeSec`.
 * On Logarithmic charts, baseline interpolation and vertical channel offset happen in `ln(price)` space so
 * all channel lines remain strictly parallel visually across zoom, pan, and timeframe changes.
 */
export function computeFibChannelPrices(
  pt0: ChartPoint,
  pt1: ChartPoint,
  pt2: ChartPoint,
  ratio: number,
  isReverse = false,
  isLogScale = false,
): { pr0: number; pr1: number } | null {
  if (!Number.isFinite(ratio)) return null;
  const dt = pt1.timeSec - pt0.timeSec;
  const dir = isReverse ? -1 : 1;

  if (isLogScale && pt0.price > 0 && pt1.price > 0 && pt2.price > 0) {
    const ln0 = Math.log(pt0.price);
    const ln1 = Math.log(pt1.price);
    const ln2 = Math.log(pt2.price);
    const lnBaseAtC = Math.abs(dt) > 1e-6 ? ln0 + ((ln1 - ln0) * (pt2.timeSec - pt0.timeSec)) / dt : ln0;
    const lnOffset = (ln2 - lnBaseAtC) * dir;
    const e0 = ln0 + lnOffset * ratio;
    const e1 = ln1 + lnOffset * ratio;
    if (!Number.isFinite(e0) || !Number.isFinite(e1) || Math.abs(e0) > 300 || Math.abs(e1) > 300) {
      return null;
    }
    const pr0 = Math.exp(e0);
    const pr1 = Math.exp(e1);
    return Number.isFinite(pr0) && Number.isFinite(pr1) && pr0 > 0 && pr1 > 0 ? { pr0, pr1 } : null;
  }

  const basePriceAtC =
    Math.abs(dt) > 1e-6
      ? pt0.price + ((pt1.price - pt0.price) * (pt2.timeSec - pt0.timeSec)) / dt
      : pt0.price;
  const offsetPrice = (pt2.price - basePriceAtC) * dir;
  const pr0 = pt0.price + offsetPrice * ratio;
  const pr1 = pt1.price + offsetPrice * ratio;
  if (!Number.isFinite(pr0) || !Number.isFinite(pr1)) return null;
  if (isLogScale && (pr0 <= 0 || pr1 <= 0)) return null;
  return { pr0, pr1 };
}

/**
 * Exact Liang-Barsky parametric clipping of a ray `(x0, y0) + t*(vx, vy)` (`t >= 0`) against `[minX..maxX, minY..maxY]`.
 * Works cleanly even when the ray apex `(x0, y0)` is scrolled thousands of pixels off-screen!
 */
export function clipRayToRect(
  x0: number,
  y0: number,
  vx: number,
  vy: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): { sx: number; sy: number; ex: number; ey: number } | null {
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || Math.hypot(vx, vy) < 1e-6) return null;
  let tMin = 0;
  let tMax = Number.POSITIVE_INFINITY;

  const clipAxis = (p0: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-9) {
      return p0 >= lo && p0 <= hi;
    }
    let t1 = (lo - p0) / d;
    let t2 = (hi - p0) / d;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    return tMin <= tMax;
  };

  if (!clipAxis(x0, vx, minX, maxX) || !clipAxis(y0, vy, minY, maxY)) {
    return null;
  }
  if (!Number.isFinite(tMax) || tMax < tMin) return null;
  return {
    sx: x0 + vx * tMin,
    sy: y0 + vy * tMin,
    ex: x0 + vx * tMax,
    ey: y0 + vy * tMax,
  };
}

/**
 * Exact Liang-Barsky parametric clipping of a segment `(x0, y0) -> (x1, y1)` with optional
 * left (`extLeft`) and right (`extRight`) infinite extensions against `[minX..maxX, minY..maxY]`.
 */
export function clipLineSegmentToRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  extLeft: boolean,
  extRight: boolean,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): { sx: number; sy: number; ex: number; ey: number } | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.hypot(dx, dy) < 1e-6) return null;

  const p0IsLeft = x0 <= x1;
  let tMin = (p0IsLeft ? extLeft : extRight) ? Number.NEGATIVE_INFINITY : 0;
  let tMax = (p0IsLeft ? extRight : extLeft) ? Number.POSITIVE_INFINITY : 1;

  const clipAxis = (p0: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-9) {
      return p0 >= lo && p0 <= hi;
    }
    let t1 = (lo - p0) / d;
    let t2 = (hi - p0) / d;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    return tMin <= tMax;
  };

  if (!clipAxis(x0, dx, minX, maxX) || !clipAxis(y0, dy, minY, maxY)) {
    return null;
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax < tMin) return null;
  return {
    sx: x0 + dx * tMin,
    sy: y0 + dy * tMin,
    ex: x0 + dx * tMax,
    ey: y0 + dy * tMax,
  };
}

export type ElliottWaveDegree =
  | 'primary'
  | 'intermediate'
  | 'minor'
  | 'minute'
  | 'supercycle'
  | 'subminuette';

export const ELLIOTT_DEGREE_OPTIONS: ReadonlyArray<{
  value: ElliottWaveDegree;
  label: string;
}> = [
  { value: 'primary', label: 'Primary (1-2-3-4-5 / A-B-C)' },
  { value: 'intermediate', label: 'Intermediate ((1)-(5) / (A)-(C))' },
  { value: 'minor', label: 'Minor ([1]-[5] / [A]-[C])' },
  { value: 'minute', label: 'Minute (①-⑤ / ⓐ-ⓒ)' },
  { value: 'supercycle', label: 'Supercycle (I-II-III-IV-V / (a)-(c))' },
  { value: 'subminuette', label: 'Subminuette (i-ii-iii-iv-v / a-b-c)' },
];

export const PATTERN_WAVE_CYCLE_TOOL_SET = new Set<DrawingToolType>([
  'xabcdPattern',
  'headAndShoulders',
  'abcdPattern',
  'trianglePattern',
  'elliottImpulse',
  'elliottCorrection',
  'cyclicLines',
]);

export function isPatternWaveCycleTool(tool: DrawingToolId | string): boolean {
  return PATTERN_WAVE_CYCLE_TOOL_SET.has(tool as DrawingToolType);
}

export const SHAPE_ARROW_BRUSH_TOOL_SET = new Set<DrawingToolType>([
  'highlighter',
  'arrowMarker',
  'arrow',
  'arrowMarkUp',
  'arrowMarkDown',
  'rotatedRectangle',
  'circle',
  'ellipse',
  'polyline',
  'triangle',
  'arc',
  'curve',
  'doubleCurve',
]);

export function isShapeArrowBrushTool(tool: DrawingToolId | string): boolean {
  return SHAPE_ARROW_BRUSH_TOOL_SET.has(tool as DrawingToolType);
}

export const TEXT_ANNOTATION_TOOL_SET = new Set<DrawingToolType>([
  'anchoredText',
  'note',
  'priceNote',
  'callout',
  'comment',
  'priceLabel',
  'flagMark',
]);

export function isTextAnnotationTool(tool: DrawingToolId | string): boolean {
  return TEXT_ANNOTATION_TOOL_SET.has(tool as DrawingToolType);
}

export function isAnyTextTool(tool: DrawingToolId | string): boolean {
  return tool === 'text' || TEXT_ANNOTATION_TOOL_SET.has(tool as DrawingToolType);
}

export const LINES_CHANNELS_TOOL_SET = new Set<DrawingToolType>([
  'parallelChannel',
  'extendedLine',
  'infoLine',
  'trendAngle',
  'crossLine',
]);

export function isLinesChannelsTool(tool: DrawingToolId | string): boolean {
  return LINES_CHANNELS_TOOL_SET.has(tool as DrawingToolType);
}

export const PREDICTION_MEASUREMENT_TOOL_SET = new Set<DrawingToolType>([
  'dateAndPriceRange',
  'forecast',
  'barsPattern',
  'projection',
]);

export function isPredictionMeasurementTool(tool: DrawingToolId | string): boolean {
  return PREDICTION_MEASUREMENT_TOOL_SET.has(tool as DrawingToolType);
}

export interface ForecastOutcome {
  status: 'success' | 'failure' | 'open';
  isBullish: boolean;
  delta: number;
  pct: number;
  barsCount: number;
  durationSec: number;
}

/**
 * Evaluates a TradingView Forecast drawing (`pt0` entry -> `pt1` target price & horizon time)
 * against real OHLC candles strictly after `pt0.timeSec` up to `pt1.timeSec`.
 */
export function evaluateForecastOutcome(
  candles: readonly CanonicalCandle[],
  pt0: ChartPoint,
  pt1: ChartPoint,
): ForecastOutcome {
  const delta = pt1.price - pt0.price;
  const pct = Math.abs(pt0.price) > 1e-9 ? (delta / pt0.price) * 100 : 0;
  const isBullish = delta >= 0;
  const isForwardHorizon = pt1.timeSec > pt0.timeSec;
  const startT = Math.min(pt0.timeSec, pt1.timeSec);
  const endT = Math.max(pt0.timeSec, pt1.timeSec);
  const durationSec = Math.max(0, endT - startT);

  let barsCount = 0;
  let hitTarget = false;
  let lastCandleSec = 0;

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const tSec = Math.floor(c.openTimeMs / 1000);
    if (tSec > lastCandleSec) lastCandleSec = tSec;
    if (tSec >= startT && tSec <= endT) {
      barsCount += 1;
      // Evaluate outcome strictly on bars AFTER entry so the entry candle's own wick never triggers instant false SUCCESS
      if (isForwardHorizon && tSec > pt0.timeSec && tSec <= pt1.timeSec) {
        if (isBullish ? c.high >= pt1.price : c.low <= pt1.price) {
          hitTarget = true;
        }
      }
    }
  }

  let status: ForecastOutcome['status'] = 'open';
  if (isForwardHorizon) {
    if (hitTarget) {
      status = 'success';
    } else if (lastCandleSec > 0 && lastCandleSec >= pt1.timeSec) {
      status = 'failure';
    }
  }

  return {
    status,
    isBullish,
    delta,
    pct,
    barsCount,
    durationSec,
  };
}

/**
 * Builds the 3-point Bars Pattern array `[srcStart, srcEnd, projectionAnchor]` from a 2-point
 * selection, snapping the initial projection anchor cleanly to the closing price of the last
 * selected source candle so the cloned fractal continues naturally from the right edge.
 */
export function buildBarsPatternInitialPoints(
  candles: readonly CanonicalCandle[],
  pt0: ChartPoint,
  pt1: ChartPoint,
): [ChartPoint, ChartPoint, ChartPoint] {
  const minT = Math.min(pt0.timeSec, pt1.timeSec);
  const maxT = Math.max(pt0.timeSec, pt1.timeSec);
  const rightPt = pt0.timeSec <= pt1.timeSec ? pt1 : pt0;
  let lastSrcClose: number | null = null;
  let lastSrcTimeSec = rightPt.timeSec;
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const tSec = Math.floor(c.openTimeMs / 1000);
    if (tSec >= minT && tSec <= maxT && Number.isFinite(c.close)) {
      lastSrcClose = c.close;
      lastSrcTimeSec = tSec;
    }
  }
  const anchor: ChartPoint = {
    timeSec: lastSrcClose !== null ? lastSrcTimeSec : rightPt.timeSec,
    price: lastSrcClose !== null ? lastSrcClose : rightPt.price,
  };
  return [pt0, pt1, anchor];
}

export interface ClonedPatternBar {
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  isBullish: boolean;
}

/**
 * Clones the real OHLC candle sequence inside `[min(pt0.timeSec, pt1.timeSec), max(pt0.timeSec, pt1.timeSec)]`
 * and projects it forward starting at `anchorPt` (using geometric ratio scaling on Log charts).
 */
export function buildBarsPatternClones(
  candles: readonly CanonicalCandle[],
  pt0: ChartPoint,
  pt1: ChartPoint,
  anchorPt: ChartPoint,
  isLogScale = false,
): ClonedPatternBar[] {
  if (!candles || candles.length === 0) return [];
  const minT = Math.min(pt0.timeSec, pt1.timeSec);
  const maxT = Math.max(pt0.timeSec, pt1.timeSec);
  const source: CanonicalCandle[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const tSec = Math.floor(candles[i].openTimeMs / 1000);
    if (tSec >= minT && tSec <= maxT) {
      source.push(candles[i]);
      if (source.length >= 180) break;
    }
  }
  if (source.length === 0) return [];
  const first = source[0];
  const baseTimeSec = Math.floor(first.openTimeMs / 1000);
  const basePrice = first.open;
  const useLog = isLogScale && basePrice > 0 && anchorPt.price > 0;
  const scaleRatio = useLog ? anchorPt.price / basePrice : 1;
  const priceShift = useLog ? 0 : anchorPt.price - basePrice;
  const timeShift = anchorPt.timeSec - baseTimeSec;

  const out: ClonedPatternBar[] = [];
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    const tSec = Math.floor(c.openTimeMs / 1000) + timeShift;
    const mapP = (p: number) => (useLog ? Math.max(1e-9, p * scaleRatio) : p + priceShift);
    const o = mapP(c.open);
    const h = mapP(c.high);
    const l = mapP(c.low);
    const cl = mapP(c.close);
    out.push({
      timeSec: tSec,
      open: o,
      high: Math.max(o, cl, h),
      low: Math.min(o, cl, l),
      close: cl,
      isBullish: c.close >= c.open,
    });
  }
  return out;
}

/**
 * Computes default bend control point(s) for 2-click Curve (1 bend handle) and Double Curve (2 S-curve handles)
 * in `(timeSec, price)` space so the curve immediately renders a clean bow / S-curve upon 2nd click.
 * Uses geometric `ln(price)` offsets on Logarithmic charts so control prices stay strictly positive and visually symmetric.
 */
export function buildCurvePointsWithControl(
  p0: ChartPoint,
  p1: ChartPoint,
  isLogScale = false,
): [ChartPoint, ChartPoint, ChartPoint] {
  const dt = p1.timeSec - p0.timeSec;
  const midT = Math.round((p0.timeSec + p1.timeSec) * 0.5);
  const dir = dt >= 0 ? 1 : -1;

  if (isLogScale && p0.price > 0 && p1.price > 0) {
    const ln0 = Math.log(p0.price);
    const ln1 = Math.log(p1.price);
    const lnSpan = Math.abs(ln1 - ln0);
    const lnOffset = lnSpan > 1e-5 ? lnSpan * 0.28 : 0.004;
    const midP = Math.exp((ln0 + ln1) * 0.5 + dir * lnOffset);
    return [p0, p1, { timeSec: midT, price: Number.isFinite(midP) && midP > 0 ? midP : p0.price }];
  }

  const dp = p1.price - p0.price;
  const priceOffset = Math.abs(dp) > 1e-6 ? Math.abs(dp) * 0.28 : Math.max(Math.abs(p0.price) * 0.004, 1e-4);
  let midP = (p0.price + p1.price) * 0.5 + dir * priceOffset;
  if (p0.price > 0 && p1.price > 0 && midP <= 0) {
    midP = Math.min(p0.price, p1.price) * 0.5;
  }
  return [p0, p1, { timeSec: midT, price: midP }];
}

export function buildDoubleCurvePointsWithControls(
  p0: ChartPoint,
  p1: ChartPoint,
  isLogScale = false,
): [ChartPoint, ChartPoint, ChartPoint, ChartPoint] {
  const t1 = Math.round(p0.timeSec + (p1.timeSec - p0.timeSec) * 0.33);
  const t2 = Math.round(p0.timeSec + (p1.timeSec - p0.timeSec) * 0.67);

  if (isLogScale && p0.price > 0 && p1.price > 0) {
    const ln0 = Math.log(p0.price);
    const ln1 = Math.log(p1.price);
    const lnDelta = ln1 - ln0;
    const lnOffset = Math.abs(lnDelta) > 1e-5 ? Math.abs(lnDelta) * 0.35 : 0.005;
    const pr1 = Math.exp(ln0 + lnDelta * 0.33 + lnOffset);
    const pr2 = Math.exp(ln0 + lnDelta * 0.67 - lnOffset);
    return [
      p0,
      p1,
      { timeSec: t1, price: Number.isFinite(pr1) && pr1 > 0 ? pr1 : p0.price },
      { timeSec: t2, price: Number.isFinite(pr2) && pr2 > 0 ? pr2 : p1.price },
    ];
  }

  const dp = p1.price - p0.price;
  const priceOffset = Math.abs(dp) > 1e-6 ? Math.abs(dp) * 0.35 : Math.max(Math.abs(p0.price) * 0.005, 1e-4);
  let pr1 = p0.price + dp * 0.33 + priceOffset;
  let pr2 = p0.price + dp * 0.67 - priceOffset;
  if (p0.price > 0 && p1.price > 0) {
    const minFloor = Math.min(p0.price, p1.price) * 0.25;
    if (pr1 <= 0) pr1 = minFloor;
    if (pr2 <= 0) pr2 = minFloor;
  }
  return [p0, p1, { timeSec: t1, price: pr1 }, { timeSec: t2, price: pr2 }];
}

/**
 * Returns the exact required vertex count for fixed multi-point (3..7 point) tools,
 * or `null` for 1-point, 2-point, or free-length (`path` / `polyline` / `brush` / `highlighter`) tools.
 */
export function getFixedMultiPointCount(tool: DrawingToolId | string): number | null {
  if (
    tool === 'trendFibExtension' ||
    tool === 'fibChannel' ||
    tool === 'parallelChannel' ||
    tool === 'projection' ||
    tool === 'rotatedRectangle' ||
    tool === 'ellipse' ||
    tool === 'triangle' ||
    tool === 'arc'
  ) {
    return 3;
  }
  if (tool === 'abcdPattern' || tool === 'trianglePattern' || tool === 'elliottCorrection') return 4;
  if (tool === 'xabcdPattern') return 5;
  if (tool === 'elliottImpulse') return 6;
  if (tool === 'headAndShoulders') return 7;
  return null;
}

export function getPatternPointLabels(tool: DrawingToolId | string): readonly string[] {
  if (tool === 'xabcdPattern') return ['Point X', 'Point A', 'Point B', 'Point C', 'Point D'];
  if (tool === 'headAndShoulders') {
    return [
      'Left Base',
      'Left Shoulder',
      'Left Neckline',
      'Head',
      'Right Neckline',
      'Right Shoulder',
      'Right Base',
    ];
  }
  if (tool === 'abcdPattern' || tool === 'trianglePattern') {
    return ['Point A', 'Point B', 'Point C', 'Point D'];
  }
  if (tool === 'elliottImpulse') return ['Wave 0', 'Wave 1', 'Wave 2', 'Wave 3', 'Wave 4', 'Wave 5'];
  if (tool === 'elliottCorrection') return ['Wave 0', 'Wave A', 'Wave B', 'Wave C'];
  if (tool === 'cyclicLines') return ['Cycle Start', 'Cycle Interval'];
  if (tool === 'circle') return ['Center', 'Radius Edge'];
  if (tool === 'ellipse') return ['Axis Point 1', 'Axis Point 2', 'Minor Radius'];
  if (tool === 'rotatedRectangle') return ['Corner 1', 'Corner 2', 'Opposite Edge'];
  if (tool === 'triangle') return ['Vertex A', 'Vertex B', 'Vertex C'];
  if (tool === 'arc') return ['Start Point', 'End Point', 'Arc Apex'];
  if (tool === 'curve') return ['Start Point', 'End Point', 'Curve Control'];
  if (tool === 'doubleCurve') return ['Start Point', 'End Point', 'Control 1', 'Control 2'];
  if (tool === 'arrow' || tool === 'arrowMarker') return ['Tail Point', 'Arrow Head'];
  if (tool === 'note') return ['Pin Anchor', 'Note Box'];
  if (tool === 'priceNote') return ['Price Anchor', 'Note Box'];
  if (tool === 'callout') return ['Pointer Tip', 'Callout Box'];
  if (tool === 'comment' || tool === 'priceLabel' || tool === 'flagMark') return ['Anchor Point'];
  if (tool === 'anchoredText') return ['Screen Anchor'];
  if (tool === 'parallelChannel') return ['Trend Start', 'Trend End', 'Channel Width'];
  if (tool === 'extendedLine' || tool === 'infoLine' || tool === 'trendAngle') return ['Start Point', 'End Point'];
  if (tool === 'crossLine') return ['Crosshair Anchor'];
  if (tool === 'dateAndPriceRange') return ['Range Start', 'Range End'];
  if (tool === 'forecast') return ['Entry Point', 'Target Projection'];
  if (tool === 'barsPattern') return ['Source Start', 'Source End', 'Pattern Anchor'];
  if (tool === 'projection') return ['Origin Point', 'Upper Leg', 'Lower Leg'];
  return [];
}

export function formatElliottWaveLabel(
  tool: 'elliottImpulse' | 'elliottCorrection',
  pointIndex: number,
  degree: ElliottWaveDegree = 'primary',
): string {
  if (tool === 'elliottImpulse') {
    const sets: Record<ElliottWaveDegree, readonly string[]> = {
      primary: ['(0)', '1', '2', '3', '4', '5'],
      intermediate: ['(0)', '(1)', '(2)', '(3)', '(4)', '(5)'],
      minor: ['[0]', '[1]', '[2]', '[3]', '[4]', '[5]'],
      minute: ['⓪', '①', '②', '③', '④', '⑤'],
      supercycle: ['0', 'I', 'II', 'III', 'IV', 'V'],
      subminuette: ['0', 'i', 'ii', 'iii', 'iv', 'v'],
    };
    return sets[degree]?.[pointIndex] ?? String(pointIndex);
  }
  const corrSets: Record<ElliottWaveDegree, readonly string[]> = {
    primary: ['(0)', 'A', 'B', 'C'],
    intermediate: ['(0)', '(A)', '(B)', '(C)'],
    minor: ['[0]', '[A]', '[B]', '[C]'],
    minute: ['⓪', 'ⓐ', 'ⓑ', 'ⓒ'],
    supercycle: ['0', '(a)', '(b)', '(c)'],
    subminuette: ['0', 'a', 'b', 'c'],
  };
  return corrSets[degree]?.[pointIndex] ?? String(pointIndex);
}

/**
 * Computes the harmonic retracement/extension ratio `|p2 - p1| / |refEnd - refStart|`.
 * Uses log-price deltas on Logarithmic charts for TradingView parity.
 */
export function computeHarmonicLegRatio(
  refStart: number,
  refEnd: number,
  legStart: number,
  legEnd: number,
  isLogScale = false,
): number | null {
  if (
    !Number.isFinite(refStart) ||
    !Number.isFinite(refEnd) ||
    !Number.isFinite(legStart) ||
    !Number.isFinite(legEnd)
  ) {
    return null;
  }
  if (isLogScale && refStart > 0 && refEnd > 0 && legStart > 0 && legEnd > 0) {
    const base = Math.abs(Math.log(refEnd) - Math.log(refStart));
    if (base < 1e-9) return null;
    const ratio = Math.abs(Math.log(legEnd) - Math.log(legStart)) / base;
    return Number.isFinite(ratio) ? ratio : null;
  }
  const base = Math.abs(refEnd - refStart);
  if (base < 1e-9) return null;
  const ratio = Math.abs(legEnd - legStart) / base;
  return Number.isFinite(ratio) ? ratio : null;
}

export interface DrawingStyleSettings {
  color: string;
  opacity?: number;
  lineWidth?: 1 | 2 | 3 | 4;
  lineStyle?: DrawingLineStyle;
  fillColor?: string;
  fillOpacity?: number;
  showFill?: boolean;
  textBgColor?: string;
  textBgOpacity?: number;
  showTextBg?: boolean;
  extendLeft?: boolean;
  extendRight?: boolean;
  extendAll?: boolean;
  extendTop?: boolean;
  extendBottom?: boolean;
  showMiddleLine?: boolean;
  arrowStart?: boolean;
  arrowEnd?: boolean;
  showPriceLabel?: boolean;
  showStats?: boolean;
  alwaysShowStats?: boolean;
  accountSize?: number;
  riskValue?: number;
  feesPct?: number;
  compress?: boolean;
  targetFillColor?: string;
  targetFillOpacity?: number;
  stopFillColor?: string;
  stopFillOpacity?: number;
  infoOpacity?: number;
  fibLevels?: FibLevelConfig[];
  /** Vertical time quadrant ratios for Gann Box (0, 0.25, 0.382, 0.5, 0.618, 0.75, 1) */
  gannTimeLevels?: FibLevelConfig[];
  fibShowLevels?: boolean;
  fibShowPrice?: boolean;
  fibShowPercent?: boolean;
  fibTextPosition?: DrawingTextAlignH;
  fibReverse?: boolean;
  fibUnicolor?: boolean;
  fibUnicolorColor?: string;
  avwapSource?: 'hlc3' | 'close' | 'hl2' | 'ohlc4';
  avwapBand1Enabled?: boolean;
  avwapBand2Enabled?: boolean;
  avwapBand3Enabled?: boolean;
  elliottDegree?: ElliottWaveDegree;
  text?: string;
  showText?: boolean;
  showInterval?: boolean;
  textColor?: string;
  fontSize?: number;
  fontFamily?: DrawingFontFamily;
  fontBold?: boolean;
  fontItalic?: boolean;
  fontUnderline?: boolean;
  textAlignV?: DrawingTextAlignV;
  textAlignH?: DrawingTextAlignH;
  locked?: boolean;
  visible?: boolean;
  visibility?: DrawingTimeframeVisibility;
}

export interface ChartDrawingObject extends DrawingStyleSettings {
  id: string;
  instrumentId: string;
  tool: DrawingToolType;
  points: ChartPoint[];
  /** Optional folder/group ID for Object Tree organization */
  groupId?: string;
  /** Relative horizontal viewport ratio (0..1) for screen-pinned Anchored Text */
  anchorXRatio?: number;
  /** Relative vertical viewport ratio (0..1) for screen-pinned Anchored Text */
  anchorYRatio?: number;
  createdAtMs: number;
  updatedAtMs?: number;
}

export interface DrawingToolTemplate {
  id: string;
  tool: DrawingToolType;
  name: string;
  settings: Partial<DrawingStyleSettings>;
  updatedAtMs: number;
}

export const DRAWING_VISIBILITY_LIMITS: ReadonlyArray<{
  key: keyof DrawingTimeframeVisibility;
  label: string;
  min: number;
  max: number;
}> = [
  { key: 'seconds', label: 'Seconds', min: 1, max: 59 },
  { key: 'minutes', label: 'Minutes', min: 1, max: 59 },
  { key: 'hours', label: 'Hours', min: 1, max: 24 },
  { key: 'days', label: 'Days', min: 1, max: 366 },
  { key: 'weeks', label: 'Weeks', min: 1, max: 52 },
  { key: 'months', label: 'Months', min: 1, max: 12 },
] as const;

export function createDefaultDrawingVisibility(): DrawingTimeframeVisibility {
  return {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  };
}

export function sanitizeDrawingVisibility(raw: unknown): DrawingTimeframeVisibility {
  const defaults = createDefaultDrawingVisibility();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  for (const band of DRAWING_VISIBILITY_LIMITS) {
    const entry = obj[band.key];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      const enabled = typeof rec.enabled === 'boolean' ? rec.enabled : true;
      const rawMin = typeof rec.min === 'number' && Number.isFinite(rec.min) ? Math.round(rec.min) : band.min;
      const rawMax = typeof rec.max === 'number' && Number.isFinite(rec.max) ? Math.round(rec.max) : band.max;
      const clampedMin = Math.max(band.min, Math.min(band.max, rawMin));
      const clampedMax = Math.max(clampedMin, Math.min(band.max, rawMax));
      defaults[band.key] = { enabled, min: clampedMin, max: clampedMax };
    }
  }
  return defaults;
}

export function getDefaultDrawingStyleForTool(tool: DrawingToolType): Required<
  Pick<
    DrawingStyleSettings,
    | 'color'
    | 'opacity'
    | 'lineWidth'
    | 'lineStyle'
    | 'fillColor'
    | 'fillOpacity'
    | 'showFill'
    | 'textBgColor'
    | 'textBgOpacity'
    | 'showTextBg'
    | 'extendLeft'
    | 'extendRight'
    | 'extendAll'
    | 'extendTop'
    | 'extendBottom'
    | 'showMiddleLine'
    | 'arrowStart'
    | 'arrowEnd'
    | 'showPriceLabel'
    | 'showStats'
    | 'alwaysShowStats'
    | 'accountSize'
    | 'riskValue'
    | 'feesPct'
    | 'compress'
    | 'targetFillColor'
    | 'targetFillOpacity'
    | 'stopFillColor'
    | 'stopFillOpacity'
    | 'infoOpacity'
    | 'fibLevels'
    | 'gannTimeLevels'
    | 'fibShowLevels'
    | 'fibShowPrice'
    | 'fibShowPercent'
    | 'fibTextPosition'
    | 'fibReverse'
    | 'fibUnicolor'
    | 'fibUnicolorColor'
    | 'avwapSource'
    | 'avwapBand1Enabled'
    | 'avwapBand2Enabled'
    | 'avwapBand3Enabled'
    | 'elliottDegree'
    | 'showText'
    | 'showInterval'
    | 'textColor'
    | 'fontSize'
    | 'fontFamily'
    | 'fontBold'
    | 'fontItalic'
    | 'fontUnderline'
    | 'textAlignV'
    | 'textAlignH'
    | 'locked'
    | 'visible'
  >
> {
  const base = {
    color:
      tool === 'brush'
        ? '#F59E0B'
        : tool === 'highlighter'
          ? '#FACC15'
          : tool === 'arrowMarkUp'
            ? '#089981'
            : tool === 'arrowMarkDown'
              ? '#F23645'
              : tool === 'arrowMarker'
                ? '#22C55E'
                : tool === 'rectangle' ||
                    tool === 'rotatedRectangle' ||
                    tool === 'trianglePattern' ||
                    tool === 'triangle'
                  ? '#9C27B0'
                  : tool === 'circle' || tool === 'ellipse'
                    ? '#38BDF8'
                    : tool === 'arc' || tool === 'curve' || tool === 'doubleCurve' || tool === 'polyline'
                      ? '#2962FF'
                      : tool === 'frvdt' || tool === 'cyclicLines' || tool === 'trendAngle'
                        ? '#22D3EE'
                        : tool === 'headAndShoulders' || tool === 'abcdPattern' || tool === 'flagMark' || tool === 'barsPattern'
                          ? '#089981'
                          : tool === 'elliottImpulse' || tool === 'forecast'
                            ? '#F59E0B'
                            : tool === 'elliottCorrection' || tool === 'projection'
                              ? '#38BDF8'
                              : tool === 'longPosition' || tool === 'shortPosition'
                                ? '#787B86'
                                : '#2962FF',
    opacity: tool === 'highlighter' ? 0.38 : 1,
    lineWidth: (
      tool === 'longPosition' || tool === 'shortPosition'
        ? 1
        : tool === 'highlighter' || tool === 'arrowMarker'
          ? 3
          : 2
    ) as 1 | 2 | 3 | 4,
    lineStyle: 'solid' as DrawingLineStyle,
    fillColor:
      tool === 'rectangle' ||
      tool === 'rotatedRectangle' ||
      tool === 'trianglePattern' ||
      tool === 'triangle'
        ? '#9C27B0'
        : tool === 'circle' || tool === 'ellipse' || tool === 'projection'
          ? '#38BDF8'
          : tool === 'arrowMarker'
            ? '#22C55E'
            : tool === 'headAndShoulders' || tool === 'abcdPattern' || tool === 'flagMark' || tool === 'barsPattern'
              ? '#089981'
              : tool === 'note' || tool === 'priceNote' || tool === 'callout' || tool === 'anchoredText'
                ? '#131B2E'
                : tool === 'cyclicLines' || tool === 'trendAngle'
                  ? '#22D3EE'
                  : '#2962FF',
    fillOpacity:
      tool === 'measure' || tool === 'dateRange' || tool === 'dateAndPriceRange' || tool === 'parallelChannel' || tool === 'forecast' || tool === 'projection'
        ? 0.16
        : tool === 'note' ||
            tool === 'priceNote' ||
            tool === 'callout' ||
            tool === 'comment' ||
            tool === 'priceLabel' ||
            tool === 'flagMark'
          ? 0.94
          : tool === 'anchoredText'
            ? 0.86
            : tool === 'rectangle' ||
            tool === 'rotatedRectangle' ||
            tool === 'circle' ||
            tool === 'ellipse' ||
            tool === 'triangle' ||
            tool === 'trianglePattern' ||
            tool === 'polyline'
          ? 0.2
          : tool === 'arc' || tool === 'curve'
            ? 0.14
            : tool === 'xabcdPattern' || tool === 'headAndShoulders' || tool === 'abcdPattern'
              ? 0.18
              : tool === 'cyclicLines'
                ? 0.08
                : isFibOrGannTool(tool)
                  ? tool === 'gannFan' || tool === 'fibTimeZone'
                    ? 0.1
                    : 0.14
                  : tool === 'path'
                    ? 0.14
                    : 0.22,
    showFill:
      tool === 'measure' ||
      tool === 'dateRange' ||
      tool === 'dateAndPriceRange' ||
      tool === 'parallelChannel' ||
      tool === 'forecast' ||
      tool === 'projection' ||
      tool === 'text' ||
      isTextAnnotationTool(tool) ||
      tool === 'rectangle' ||
      tool === 'rotatedRectangle' ||
      tool === 'circle' ||
      tool === 'ellipse' ||
      tool === 'triangle' ||
      tool === 'arc' ||
      tool === 'xabcdPattern' ||
      tool === 'headAndShoulders' ||
      tool === 'abcdPattern' ||
      tool === 'trianglePattern' ||
      isFibOrGannTool(tool) ||
      tool === 'longPosition' ||
      tool === 'shortPosition',
    textBgColor: '#2962FF',
    textBgOpacity: 1,
    showTextBg: tool === 'measure' || tool === 'dateRange' || tool === 'dateAndPriceRange' || tool === 'infoLine',
    extendLeft: tool === 'extendedLine',
    extendRight: tool === 'ray' || tool === 'hray' || tool === 'extendedLine' || tool === 'trendFibExtension',
    extendAll: false,
    extendTop: false,
    extendBottom: false,
    showMiddleLine:
      tool === 'gannBox' ||
      tool === 'parallelChannel' ||
      tool === 'projection' ||
      tool === 'headAndShoulders' ||
      tool === 'elliottImpulse' ||
      tool === 'elliottCorrection',
    arrowStart: false,
    arrowEnd: tool === 'path' || tool === 'arrow',
    showPriceLabel:
      tool === 'hline' ||
      tool === 'hray' ||
      tool === 'vline' ||
      tool === 'crossLine' ||
      tool === 'priceNote' ||
      tool === 'priceLabel' ||
      tool === 'longPosition' ||
      tool === 'shortPosition',
    showStats:
      tool === 'measure' ||
      tool === 'dateRange' ||
      tool === 'dateAndPriceRange' ||
      tool === 'infoLine' ||
      tool === 'trendAngle' ||
      tool === 'forecast' ||
      tool === 'projection' ||
      tool === 'longPosition' ||
      tool === 'shortPosition' ||
      isPatternWaveCycleTool(tool),
    alwaysShowStats: false,
    accountSize: 1000,
    riskValue: 0.25,
    feesPct: 0,
    compress: false,
    targetFillColor: '#089981',
    targetFillOpacity: 0.2,
    stopFillColor: '#F23645',
    stopFillOpacity: 0.2,
    infoOpacity: 0.92,
    fibLevels: cloneDefaultLevelsForTool(tool),
    gannTimeLevels: cloneDefaultGannTimeLevels(),
    fibShowLevels: true,
    fibShowPrice: tool !== 'fibTimeZone' && tool !== 'gannFan',
    fibShowPercent: tool === 'fibRetracement' || tool === 'trendFibExtension' || tool === 'fibChannel',
    fibTextPosition: 'right' as DrawingTextAlignH,
    fibReverse: false,
    fibUnicolor: false,
    fibUnicolorColor: '#2962FF',
    avwapSource: 'hlc3' as const,
    avwapBand1Enabled: true,
    avwapBand2Enabled: true,
    avwapBand3Enabled: false,
    elliottDegree: 'primary' as ElliottWaveDegree,
    showText:
      tool === 'text' ||
      tool === 'anchoredText' ||
      tool === 'note' ||
      tool === 'priceNote' ||
      tool === 'callout' ||
      tool === 'comment' ||
      tool === 'priceLabel' ||
      tool === 'rectangle',
    showInterval: false,
    textColor:
      tool === 'text' || tool === 'note'
        ? '#E2E8F0'
        : tool === 'rectangle'
          ? '#CE93D8'
          : '#FFFFFF',
    fontSize: tool === 'anchoredText' ? 13 : isAnyTextTool(tool) || tool === 'rectangle' ? 12 : 11,
    fontFamily: 'Segoe UI' as DrawingFontFamily,
    fontBold:
      tool === 'text' ||
      tool === 'anchoredText' ||
      tool === 'callout' ||
      tool === 'comment' ||
      tool === 'priceLabel' ||
      tool === 'flagMark' ||
      tool === 'measure',
    fontItalic: false,
    fontUnderline: false,
    textAlignV: 'top' as DrawingTextAlignV,
    textAlignH: (tool === 'rectangle' ? 'center' : 'left') as DrawingTextAlignH,
    locked: false,
    visible: true,
  };
  return base;
}

export function isDrawingVisibleOnTimeframe(
  drawing: Pick<ChartDrawingObject, 'visible' | 'visibility'>,
  timeframe: Timeframe,
): boolean {
  if (drawing.visible === false) {
    return false;
  }
  if (!drawing.visibility) {
    return true;
  }
  const parsed = parseTimeframeInput(timeframe);
  if (!parsed || parsed.unit === 'T') {
    return true;
  }
  const unitMap: Record<'s' | 'm' | 'h' | 'D' | 'W' | 'M', keyof DrawingTimeframeVisibility> = {
    s: 'seconds',
    m: 'minutes',
    h: 'hours',
    D: 'days',
    W: 'weeks',
    M: 'months',
  };
  const band = drawing.visibility[unitMap[parsed.unit]];
  return band.enabled && parsed.count >= band.min && parsed.count <= band.max;
}

export function computeStrokeDashArray(
  lineStyle: DrawingLineStyle | undefined,
  lineWidth = 2,
): string | undefined {
  if (lineStyle === 'dashed') {
    const d = Math.max(5, lineWidth * 3);
    const g = Math.max(3, lineWidth * 2);
    return `${d} ${g}`;
  }
  if (lineStyle === 'dotted') {
    const dot = Math.max(1.5, lineWidth);
    const gap = Math.max(3, lineWidth * 2);
    return `${dot} ${gap}`;
  }
  return undefined;
}

export const DRAWING_TOOLS_META: ReadonlyArray<{
  id: DrawingToolId;
  label: string;
  group: 'pointer' | 'lines' | 'annotate';
  pointsRequired: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  description: string;
}> = [
  { id: 'cursor', label: 'Cursor', group: 'pointer', pointsRequired: 0, description: 'Pan & pointer navigation (crosshair hidden)' },
  { id: 'crosshair', label: 'Crosshair', group: 'pointer', pointsRequired: 0, description: 'Crosshair inspection mode' },
  { id: 'trendline', label: 'Trend Line', group: 'lines', pointsRequired: 2, description: 'Click two points to draw anchored trend line' },
  { id: 'hline', label: 'Horizontal Line', group: 'lines', pointsRequired: 1, description: 'Click price level to place horizontal line' },
  { id: 'vline', label: 'Vertical Line', group: 'lines', pointsRequired: 1, description: 'Click bar time to place vertical marker' },
  { id: 'ray', label: 'Ray', group: 'lines', pointsRequired: 2, description: 'Click anchor & direction for infinite ray' },
  { id: 'infoLine', label: 'Info Line', group: 'lines', pointsRequired: 2, description: 'Trend line with live price delta, %, bars, duration, and angle info card' },
  { id: 'extendedLine', label: 'Extended Line', group: 'lines', pointsRequired: 2, description: '2-point trend line extended infinitely in both directions' },
  { id: 'trendAngle', label: 'Trend Angle', group: 'lines', pointsRequired: 2, description: 'Trend line with horizontal reference ray and live angular degree arc' },
  { id: 'crossLine', label: 'Cross Line', group: 'lines', pointsRequired: 1, description: 'Single-click full-viewport intersecting horizontal & vertical crosshair lock (Alt+C)' },
  { id: 'parallelChannel', label: 'Parallel Channel', group: 'lines', pointsRequired: 3, description: '3-point parallel trend channel with midline, fill, and log-scale parity' },
  { id: 'brush', label: 'Brush', group: 'annotate', pointsRequired: 2, description: 'Freehand stroke anchored in time/price coordinates' },
  { id: 'highlighter', label: 'Highlighter', group: 'annotate', pointsRequired: 2, description: 'Wide translucent freehand highlighter marker stroke' },
  { id: 'arrowMarker', label: 'Arrow Marker', group: 'annotate', pointsRequired: 2, description: 'Bold tapered directional arrow marker with optional text label' },
  { id: 'arrow', label: 'Arrow', group: 'annotate', pointsRequired: 2, description: 'Directional trend arrow with customizable arrowheads and extensions' },
  { id: 'arrowMarkUp', label: 'Arrow Mark Up', group: 'annotate', pointsRequired: 1, description: 'Single-click bullish upward arrow marker with optional note' },
  { id: 'arrowMarkDown', label: 'Arrow Mark Down', group: 'annotate', pointsRequired: 1, description: 'Single-click bearish downward arrow marker with optional note' },
  { id: 'text', label: 'Text', group: 'annotate', pointsRequired: 1, description: 'Click chart to place anchored time/price text annotation' },
  { id: 'anchoredText', label: 'Anchored Text', group: 'annotate', pointsRequired: 1, description: 'Screen-pinned note that stays fixed in viewport while panning or zooming' },
  { id: 'note', label: 'Note', group: 'annotate', pointsRequired: 2, description: '2-point pin marker linked to a styled TradingView note card' },
  { id: 'priceNote', label: 'Price Note', group: 'annotate', pointsRequired: 2, description: '2-point live price badge linked to an anchor point with optional note' },
  { id: 'callout', label: 'Callout', group: 'annotate', pointsRequired: 2, description: '2-point pointer tip connected to a speech callout box' },
  { id: 'comment', label: 'Comment', group: 'annotate', pointsRequired: 1, description: 'Single-click rounded speech bubble comment anchored to a bar/price' },
  { id: 'priceLabel', label: 'Price Label', group: 'annotate', pointsRequired: 1, description: 'Single-click directional price tag displaying live formatted anchor price' },
  { id: 'flagMark', label: 'Flag Mark', group: 'annotate', pointsRequired: 1, description: 'Single-click pennant flag marker for highlighting key setups or pivots' },
  { id: 'measure', label: 'Price Range', group: 'annotate', pointsRequired: 2, description: 'Measure price range, percentage, bars, duration, and angle' },
  { id: 'rectangle', label: 'Rectangle', group: 'annotate', pointsRequired: 2, description: 'Draw resizable zone rectangle with optional label & middle line' },
  { id: 'rotatedRectangle', label: 'Rotated Rectangle', group: 'annotate', pointsRequired: 3, description: '3-point tilted rectangular zone anchored along any trend angle' },
  { id: 'path', label: 'Path', group: 'annotate', pointsRequired: 2, description: 'Click multi-point path swings (double-click or Enter to finish)' },
  { id: 'circle', label: 'Circle', group: 'annotate', pointsRequired: 2, description: '2-point circle from center to radius edge with shaded fill' },
  { id: 'ellipse', label: 'Ellipse', group: 'annotate', pointsRequired: 3, description: '3-point tilted ellipse defined by major axis and minor radius' },
  { id: 'polyline', label: 'Polyline', group: 'annotate', pointsRequired: 2, description: 'Multi-point polygon/polyline (click first point to close, or double-click / Enter)' },
  { id: 'triangle', label: 'Triangle', group: 'annotate', pointsRequired: 3, description: '3-point geometric triangle with customizable fill and border' },
  { id: 'arc', label: 'Arc', group: 'annotate', pointsRequired: 3, description: '3-point curved arc passing smoothly through its draggable apex' },
  { id: 'curve', label: 'Curve', group: 'annotate', pointsRequired: 2, description: '2-click smooth quadratic Bezier curve with draggable bend handle' },
  { id: 'doubleCurve', label: 'Double Curve', group: 'annotate', pointsRequired: 2, description: '2-click cubic Bezier S-curve with two draggable inflection handles' },
  { id: 'hray', label: 'Horizontal Ray', group: 'lines', pointsRequired: 1, description: 'Click anchor point for horizontal ray extending rightward' },
  { id: 'dateRange', label: 'Date Range', group: 'annotate', pointsRequired: 2, description: 'Measure bar count, time duration, distance, volume, and angle' },
  { id: 'dateAndPriceRange', label: 'Date & Price Range', group: 'annotate', pointsRequired: 2, description: 'Measure combined price delta, %, bar count, duration, and cumulative volume' },
  { id: 'forecast', label: 'Forecast', group: 'annotate', pointsRequired: 2, description: 'Project target price and date with live Success / Failure / Open outcome tracking' },
  { id: 'barsPattern', label: 'Bars Pattern', group: 'annotate', pointsRequired: 2, description: 'Clone a real candle sequence and project it forward as a draggable fractal overlay' },
  { id: 'projection', label: 'Projection', group: 'annotate', pointsRequired: 3, description: '3-point radiating price/time projection arc with customizable target rays and shading' },
  { id: 'longPosition', label: 'Long Position', group: 'annotate', pointsRequired: 1, description: 'Plan long trade entry, target, stop-loss, quantity, and risk/reward' },
  { id: 'shortPosition', label: 'Short Position', group: 'annotate', pointsRequired: 1, description: 'Plan short trade entry, target, stop-loss, quantity, and risk/reward' },
  { id: 'fibRetracement', label: 'Fibonacci Retracement', group: 'annotate', pointsRequired: 2, description: 'Measure key Fibonacci retracement and extension levels with customizable ratios' },
  { id: 'trendFibExtension', label: 'Trend-Based Fib Extension', group: 'annotate', pointsRequired: 3, description: '3-point Fibonacci trend extension projecting price targets from a retracement pivot' },
  { id: 'fibChannel', label: 'Fib Channel', group: 'annotate', pointsRequired: 3, description: '3-point parallel Fibonacci channel with customizable ratio bands and extensions' },
  { id: 'gannBox', label: 'Gann Box', group: 'annotate', pointsRequired: 2, description: 'Price and time quadrant box with customizable Gann ratios, diagonals, and shading' },
  { id: 'fibTimeZone', label: 'Fib Time Zone', group: 'annotate', pointsRequired: 2, description: 'Vertical Fibonacci time sequence intervals (1, 2, 3, 5, 8, 13, 21, 34, 55...)' },
  { id: 'gannFan', label: 'Gann Fan', group: 'annotate', pointsRequired: 2, description: 'Classic Gann angular rays (1/8 to 8/1) anchored to a 1x1 trendline vector' },
  { id: 'xabcdPattern', label: 'XABCD Pattern', group: 'annotate', pointsRequired: 5, description: '5-point harmonic chart pattern (Gartley, Bat, Butterfly, Crab, Shark) with live Fib leg ratios' },
  { id: 'headAndShoulders', label: 'Head and Shoulders', group: 'annotate', pointsRequired: 7, description: '7-point reversal pattern marking Left Shoulder, Head, Right Shoulder, and automatic Neckline' },
  { id: 'abcdPattern', label: 'ABCD Pattern', group: 'annotate', pointsRequired: 4, description: '4-point classic AB=CD harmonic pattern with automatic BC/AB and CD/BC ratios' },
  { id: 'trianglePattern', label: 'Triangle Pattern', group: 'annotate', pointsRequired: 4, description: '4-point consolidation triangle (A-B-C-D) with shaded convergence zone' },
  { id: 'elliottImpulse', label: 'Elliott Impulse Wave (12345)', group: 'annotate', pointsRequired: 6, description: '6-point Elliott 5-wave motive impulse count with customizable wave degrees' },
  { id: 'elliottCorrection', label: 'Elliott Correction Wave (ABC)', group: 'annotate', pointsRequired: 4, description: '4-point Elliott A-B-C corrective wave with customizable wave degrees' },
  { id: 'cyclicLines', label: 'Cyclic Lines', group: 'annotate', pointsRequired: 2, description: 'Equally spaced repeating vertical time-cycle lines across the chart' },
  { id: 'frvp', label: 'Fixed Range Volume Profile', group: 'annotate', pointsRequired: 2, description: 'Analyze traded order flow volume profile over fixed bar range' },
  { id: 'avp', label: 'Anchored Volume Profile', group: 'annotate', pointsRequired: 1, description: 'Analyze traded volume profile anchored from a specific bar to the latest bar' },
  { id: 'avwap', label: 'Anchored VWAP', group: 'annotate', pointsRequired: 1, description: 'Volume-weighted average price anchored to a bar with optional ±σ bands' },
  { id: 'adp', label: 'Anchored Delta Profile', group: 'annotate', pointsRequired: 1, description: 'Analyze net delta order flow profile anchored from a specific bar to the latest bar' },
  { id: 'frdp', label: 'Fixed Range Delta Profile', group: 'annotate', pointsRequired: 2, description: 'Analyze net delta order flow profile over a fixed bar range' },
  { id: 'frvdt', label: 'Fixed Range V·D·T Profile', group: 'annotate', pointsRequired: 2, description: 'Drag across any bar range to plot synchronized Volume · Delta · Time profile with Triple-Confluence zones' },
] as const;

export function getDrawingToolLabel(tool: DrawingToolId | string): string {
  const meta = DRAWING_TOOLS_META.find((m) => m.id === tool);
  if (meta) return meta.label;
  return String(tool || 'Drawing')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());
}

export function getDrawingSummaryText(drawing: ChartDrawingObject): string {
  const customText = typeof drawing.text === 'string' ? drawing.text.trim() : '';
  if (customText) {
    return customText.length > 34 ? `${customText.slice(0, 33)}…` : customText;
  }
  const firstPrice = drawing.points?.[0]?.price;
  if (typeof firstPrice === 'number' && Number.isFinite(firstPrice)) {
    const abs = Math.abs(firstPrice);
    const decimals = abs >= 1000 ? 2 : abs >= 10 ? 2 : abs >= 1 ? 4 : 5;
    if (drawing.points.length >= 2 && Number.isFinite(drawing.points[1]?.price)) {
      const p2 = drawing.points[1].price;
      if (Math.abs(p2 - firstPrice) > 1e-9) {
        return `${firstPrice.toFixed(decimals)} → ${p2.toFixed(decimals)}`;
      }
    }
    return `@ ${firstPrice.toFixed(decimals)}`;
  }
  return '';
}

export function formatDrawingInstrumentBadge(instrumentId: string): string {
  const raw = String(instrumentId || '').trim();
  if (!raw) return 'Chart';
  if (raw.startsWith('NSE_OPT:') || raw.startsWith('COINDCX_OPT:')) {
    const parts = raw.split(':');
    if (parts.length >= 5) {
      return `${parts[1]} ${parts[3]} ${parts[4]}`;
    }
  }
  const lastSegment = raw.includes(':') ? raw.slice(raw.lastIndexOf(':') + 1) : raw;
  return lastSegment.replace(/-INDEX$|-EQ$/i, '');
}

export type MagnetMode = 'off' | 'weak' | 'strong';

export interface OhlcSnapResult {
  price: number;
  timeSec: number;
  snapped: boolean;
}

/**
 * Snaps a raw cursor `(price, timeSec)` to the nearest candle's exact `Open`, `High`, `Low`, or `Close`
 * price and exact candle `openTimeMs` timestamp without jitter.
 * - `'strong'`: always snaps to the closest OHLC value of the nearest candle.
 * - `'weak'` (or numeric `toleranceRatio`, default `0.015`): snaps only when within tolerance.
 */
export function snapPointToNearestOhlc(
  rawPrice: number,
  timeSec: number,
  candles: readonly CanonicalCandle[],
  modeOrTolerance: MagnetMode | number = 'weak',
): OhlcSnapResult {
  if (
    modeOrTolerance === 'off' ||
    !Number.isFinite(rawPrice) ||
    !Number.isFinite(timeSec) ||
    candles.length === 0
  ) {
    return { price: rawPrice, timeSec, snapped: false };
  }
  const targetMs = timeSec * 1000;
  // O(log N) binary search on ascending openTimeMs candles
  let lo = 0;
  let hi = candles.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].openTimeMs < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let nearestBar = candles[lo];
  if (lo > 0) {
    const prevBar = candles[lo - 1];
    if (Math.abs(prevBar.openTimeMs - targetMs) < Math.abs(nearestBar.openTimeMs - targetMs)) {
      nearestBar = prevBar;
    }
  }
  if (!nearestBar) return { price: rawPrice, timeSec, snapped: false };

  const candidates = [nearestBar.open, nearestBar.high, nearestBar.low, nearestBar.close];
  const isStrong = modeOrTolerance === 'strong';
  const toleranceRatio = typeof modeOrTolerance === 'number' ? modeOrTolerance : 0.015;
  let snappedPrice = rawPrice;
  let minDiff = isStrong ? Infinity : Math.abs(rawPrice) * toleranceRatio;
  let didSnap = false;
  for (const cand of candidates) {
    if (!Number.isFinite(cand)) continue;
    const d = Math.abs(cand - rawPrice);
    if (d < minDiff) {
      minDiff = d;
      snappedPrice = cand;
      didSnap = true;
    }
  }
  if (!didSnap) {
    return { price: rawPrice, timeSec, snapped: false };
  }
  const snappedTimeSec = Math.floor(nearestBar.openTimeMs / 1000);
  return { price: snappedPrice, timeSec: snappedTimeSec, snapped: true };
}

export function isDrawingVisibleAtReplayCutoff(
  drawing: Pick<ChartDrawingObject, 'tool' | 'points'>,
  replayCutoffMs: number | null,
): boolean {
  if (drawing.tool === 'anchoredText') {
    return true;
  }
  if (replayCutoffMs === null || !Number.isFinite(replayCutoffMs)) {
    return true;
  }
  const pts = drawing.points;
  if (!Array.isArray(pts) || pts.length === 0) {
    return true;
  }
  let earliestMs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pts.length; i += 1) {
    const tSec = pts[i]?.timeSec;
    if (typeof tSec === 'number' && Number.isFinite(tSec) && tSec > 0) {
      const tMs = tSec > 1e11 ? tSec : tSec * 1000;
      if (tMs < earliestMs) earliestMs = tMs;
    }
  }
  if (!Number.isFinite(earliestMs)) {
    return true;
  }
  return earliestMs <= replayCutoffMs;
}

export function snapPriceToNearestOhlc(
  rawPrice: number,
  timeSec: number,
  candles: readonly CanonicalCandle[],
  toleranceRatio = 0.015,
): number {
  return snapPointToNearestOhlc(rawPrice, timeSec, candles, toleranceRatio).price;
}

/**
 * Extracts portable drawing style properties for saving / applying named drawing templates
 * across Desktop, Web, and Mobile without copying chart coordinates or object IDs.
 */
export function extractDrawingStylePayload(d: ChartDrawingObject): Partial<DrawingStyleSettings> {
  return {
    color: d.color,
    opacity: d.opacity,
    lineWidth: d.lineWidth,
    lineStyle: d.lineStyle,
    fillColor: d.fillColor,
    fillOpacity: d.fillOpacity,
    showFill: d.showFill,
    textBgColor: d.textBgColor,
    textBgOpacity: d.textBgOpacity,
    showTextBg: d.showTextBg,
    extendLeft: d.extendLeft,
    extendRight: d.extendRight,
    extendAll: d.extendAll,
    extendTop: d.extendTop,
    extendBottom: d.extendBottom,
    showMiddleLine: d.showMiddleLine,
    arrowStart: d.arrowStart,
    arrowEnd: d.arrowEnd,
    showPriceLabel: d.showPriceLabel,
    showStats: d.showStats,
    alwaysShowStats: d.alwaysShowStats,
    accountSize: d.accountSize,
    riskValue: d.riskValue,
    feesPct: d.feesPct,
    compress: d.compress,
    targetFillColor: d.targetFillColor,
    targetFillOpacity: d.targetFillOpacity,
    stopFillColor: d.stopFillColor,
    stopFillOpacity: d.stopFillOpacity,
    infoOpacity: d.infoOpacity,
    avwapSource: d.avwapSource,
    avwapBand1Enabled: d.avwapBand1Enabled,
    avwapBand2Enabled: d.avwapBand2Enabled,
    avwapBand3Enabled: d.avwapBand3Enabled,
    elliottDegree: d.elliottDegree,
    fibLevels: d.fibLevels ? d.fibLevels.map((lvl) => ({ ...lvl })) : undefined,
    gannTimeLevels: d.gannTimeLevels ? d.gannTimeLevels.map((lvl) => ({ ...lvl })) : undefined,
    fibShowLevels: d.fibShowLevels,
    fibShowPrice: d.fibShowPrice,
    fibShowPercent: d.fibShowPercent,
    fibTextPosition: d.fibTextPosition,
    fibReverse: d.fibReverse,
    fibUnicolor: d.fibUnicolor,
    fibUnicolorColor: d.fibUnicolorColor,
    text: d.text,
    showText: d.showText,
    showInterval: d.showInterval,
    textColor: d.textColor,
    fontSize: d.fontSize,
    fontFamily: d.fontFamily,
    fontBold: d.fontBold,
    fontItalic: d.fontItalic,
    fontUnderline: d.fontUnderline,
    textAlignV: d.textAlignV,
    textAlignH: d.textAlignH,
    visibility: d.visibility ? sanitizeDrawingVisibility(d.visibility) : undefined,
  };
}
