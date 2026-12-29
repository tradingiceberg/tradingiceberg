/**
 * HiDPI Chart-with-Levels PNG Snapshot Compositor for Insiderview Mobile & Web.
 *
 * Captures the complete visual analysis cleanly even when Android `FLAG_SECURE`
 * screenshot prevention is enabled:
 *  - Header bar: Symbol, Timeframe, Live Price & Δ%, Latest OHLC, Indicator summary, Timestamp
 *  - Base chart canvases (candlesticks, wicks, indicators, grid, axes) + Volume Profile canvas
 *  - ALL user drawings & levels rendered deterministically onto HiDPI Canvas 2D using exact
 *    `controller.timeToCoordinate` / `controller.priceToCoordinate` (zero Android WebView blank-SVG issues!)
 *  - ALL trading Buy/Sell levels (Open Positions Entry/SL/TP with projected P&L badges, Pending
 *    Buy/Sell Limit & Stop Orders, Draft Order Plan with R:R, and Active Price Alerts)
 *  - Privacy-safe by design: never renders wallet balances, equity, email, or API credentials.
 */

import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import {
  buildBarsPatternClones,
  clipLineSegmentToRect,
  clipRayToRect,
  cloneDefaultGannTimeLevels,
  cloneDefaultLevelsForTool,
  computeFibChannelPrices,
  computeFibLevelPrice,
  computeHarmonicLegRatio,
  computeTrendFibExtPrice,
  evaluateForecastOutcome,
  formatElliottWaveLabel,
  formatGannFanRatioLabel,
  isLinesChannelsTool,
  isPatternWaveCycleTool,
  isPredictionMeasurementTool,
  isShapeArrowBrushTool,
  type ChartDrawingObject,
  type ElliottWaveDegree,
} from '../chart-engine/drawing-tools';
import { isSameInstrumentId, matchesInstrumentDrawing } from '../services/cloudSyncClient';
import { formatPaperCurrency } from '../services/trading/DualPaperAccounts';
import {
  evaluateMobilePositionLive,
  type MobilePaperPositionLike,
} from '../services/trading/MobilePaperBrokerEngine';
import type { CanonicalCandle, Timeframe } from '../types/market';
import type { MobileSymbolEntry, WatchlistQuoteItem } from './mobileMarketFeed';
import type { MobileDraftOrderPlan, MobilePendingOrder } from './MobileOrderLinesOverlay';

export interface MobileChartSnapshotAlert {
  id: string;
  instrumentId: string;
  price?: number;
  targetPrice?: number;
  status: string;
  label?: string;
  note?: string;
  message?: string;
}

export interface MobileChartSnapshotPalette {
  bg: string;
  surface: string;
  border: string;
  text: string;
  textStrong: string;
  muted: string;
  green: string;
  red: string;
  accent: string;
  isLight: boolean;
}

export interface MobileChartSnapshotPosition extends MobilePaperPositionLike {
  slPrice?: number | null;
  tpPrice?: number | null;
}

export interface MobileChartSnapshotOptions {
  chartMainEl: HTMLElement | null;
  chartHostEl: HTMLElement | null;
  controller: CandlestickChartController | null;
  activeSymbol: MobileSymbolEntry;
  timeframe: Timeframe;
  latestBar: CanonicalCandle | null;
  candles?: readonly CanonicalCandle[];
  livePrice: number | null;
  barDeltaPct: number | null;
  indicatorLabels?: readonly string[];
  drawings?: readonly ChartDrawingObject[];
  openPositions?: readonly MobileChartSnapshotPosition[];
  pendingOrders?: readonly MobilePendingOrder[];
  draftPlan?: MobileDraftOrderPlan | null;
  alerts?: readonly MobileChartSnapshotAlert[];
  quotes?: Record<string, WatchlistQuoteItem>;
  palette: MobileChartSnapshotPalette;
  nowMs?: number;
}

export interface MobileChartSnapshotResult {
  dataUrl: string;
  width: number;
  height: number;
  fileName: string;
  title: string;
  caption: string;
  levelsRenderedCount: number;
  drawingsRenderedCount: number;
  tradingLevelsRenderedCount: number;
}

const HEADER_HEIGHT_PX = 54;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEFAULT_SNAPSHOT_FIB_RATIOS: ReadonlyArray<{ ratio: number; color: string }> = [
  { ratio: 0, color: '#94A3B8' },
  { ratio: 0.236, color: '#F43F5E' },
  { ratio: 0.382, color: '#F59E0B' },
  { ratio: 0.5, color: '#10B981' },
  { ratio: 0.618, color: '#38BDF8' },
  { ratio: 0.786, color: '#A855F7' },
  { ratio: 1, color: '#94A3B8' },
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatSnapshotTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getDate())} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()} · ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatSnapshotDurationSpan(secDiff: number): string {
  const abs = Math.abs(Math.round(secDiff));
  if (abs < 3600) return `${Math.max(1, Math.round(abs / 60))}m`;
  if (abs < 86400) return `${(abs / 3600).toFixed(1)}h`;
  return `${(abs / 86400).toFixed(1)}d`;
}

const SNAPSHOT_WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function formatSnapshotVLineDate(timeSec: number, timeframe: Timeframe): string {
  const d = new Date(timeSec * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const wd = SNAPSHOT_WEEKDAYS_SHORT[d.getDay()] || '';
  const day = pad2(d.getDate());
  const mon = MONTHS_SHORT[d.getMonth()] || '';
  const yr = String(d.getFullYear()).slice(-2);
  const tfStr = String(timeframe);
  if (tfStr.endsWith('D') || tfStr.endsWith('W') || tfStr.endsWith('M')) {
    return `${wd} ${day} ${mon} '${yr}`;
  }
  return `${wd} ${day} ${mon} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function buildChartShareFileName(symbol: string, timeframe: string, nowMs = Date.now()): string {
  const safeSym = String(symbol || 'CHART')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 32);
  const safeTf = String(timeframe || '15m').replace(/[^A-Za-z0-9]/g, '');
  const d = new Date(nowMs);
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  return `TradingIceberg_${safeSym}_${safeTf}_${stamp}.png`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function setLineStyleDash(ctx: CanvasRenderingContext2D, lineStyle?: string, defaultDash?: number[]): void {
  if (typeof ctx.setLineDash !== 'function') return;
  if (lineStyle === 'dashed') {
    ctx.setLineDash([6, 4]);
  } else if (lineStyle === 'dotted') {
    ctx.setLineDash([2, 3]);
  } else if (lineStyle === 'solid') {
    ctx.setLineDash([]);
  } else {
    ctx.setLineDash(defaultDash ?? []);
  }
}

/**
 * Resolves a non-overlapping vertical center for pill badges while keeping the actual
 * horizontal price line anchored strictly at the exact `priceToCoordinate(price)`.
 */
function resolveNonOverlappingPillY(
  desiredY: number,
  occupiedYs: number[],
  minY: number,
  maxY: number,
  minSpacing = 19,
): number {
  const clamp = (v: number) => Math.max(minY, Math.min(maxY, v));
  let candidate = clamp(desiredY);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const collides = occupiedYs.some((oy) => Math.abs(oy - candidate) < minSpacing);
    if (!collides) break;
    const step = Math.ceil((attempt + 1) / 2) * minSpacing;
    const dir = attempt % 2 === 0 ? -1 : 1;
    candidate = clamp(desiredY + dir * step);
  }
  occupiedYs.push(candidate);
  return candidate;
}

function drawRightAxisPricePill(
  ctx: CanvasRenderingContext2D,
  opts: {
    y: number;
    plotRight: number;
    plotTop: number;
    plotBottom: number;
    totalWidth: number;
    color: string;
    priceText: string;
    occupiedRightYs: number[];
  },
): void {
  const { y, plotRight, plotTop, plotBottom, totalWidth, color, priceText, occupiedRightYs } = opts;
  if (y < plotTop - 10 || y > plotBottom + 10) return;
  ctx.save();
  ctx.font = '700 10px "Inter", "Segoe UI", system-ui, sans-serif';
  const pillH = 18;
  const pillCenterY = resolveNonOverlappingPillY(y, occupiedRightYs, plotTop + 9, plotBottom - 9, 19);
  const pillY = pillCenterY - pillH / 2;
  const availRightW = Math.max(46, totalWidth - plotRight - 3);
  const measuredW = Math.ceil(ctx.measureText(priceText).width) + 10;
  const priceTagW = Math.min(availRightW, Math.max(50, measuredW));
  const priceTagX = Math.min(totalWidth - priceTagW - 2, plotRight + 2);
  ctx.fillStyle = color;
  drawRoundedRect(ctx, priceTagX, pillY, priceTagW, pillH, 3);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(priceText, priceTagX + priceTagW / 2, pillCenterY + 0.5, Math.max(36, priceTagW - 4));
  ctx.restore();
}

function drawHorizontalLevelBadge(
  ctx: CanvasRenderingContext2D,
  opts: {
    y: number;
    lineStartX: number;
    plotLeft: number;
    plotRight: number;
    plotTop: number;
    plotBottom: number;
    totalWidth: number;
    color: string;
    label?: string | null;
    priceText: string;
    dashed?: boolean;
    lineStyle?: string;
    lineWidth?: number;
    isLight: boolean;
    occupiedLeftYs: number[];
    occupiedRightYs: number[];
    pillAlign?: 'left' | 'right';
  },
): void {
  const {
    y,
    lineStartX,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    totalWidth,
    color,
    label,
    priceText,
    dashed = true,
    lineStyle,
    lineWidth = 1.25,
    occupiedLeftYs,
    occupiedRightYs,
    pillAlign = 'left',
  } = opts;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  setLineStyleDash(ctx, lineStyle, dashed ? [5, 4] : []);
  ctx.beginPath();
  ctx.moveTo(lineStartX, y);
  ctx.lineTo(plotRight, y);
  ctx.stroke();
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash([]);
  }

  // Optional label pill inside the plot area (de-overlapped cleanly)
  const cleanLabel = label ? label.trim() : '';
  if (cleanLabel) {
    ctx.font = '700 10px "Inter", "Segoe UI", system-ui, sans-serif';
    const maxLabelW = Math.max(70, plotRight - plotLeft - 16);
    const labelW = Math.min(maxLabelW, Math.ceil(ctx.measureText(cleanLabel).width) + 12);
    const pillH = 18;
    const pillCenterY = resolveNonOverlappingPillY(y, occupiedLeftYs, plotTop + 10, plotBottom - 10, 20);
    const pillY = pillCenterY - pillH / 2;
    const pillX =
      pillAlign === 'right'
        ? Math.max(plotLeft + 6, plotRight - labelW - 8)
        : Math.max(plotLeft + 6, Math.min(plotRight - labelW - 6, Math.max(plotLeft + 8, lineStartX + 4)));

    ctx.fillStyle = color;
    drawRoundedRect(ctx, pillX, pillY, labelW, pillH, 4);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(cleanLabel, pillX + 6, pillCenterY + 0.5, Math.max(40, labelW - 10));
  }

  ctx.restore();

  // Right price-scale badge pill
  drawRightAxisPricePill(ctx, {
    y,
    plotRight,
    plotTop,
    plotBottom,
    totalWidth,
    color,
    priceText,
    occupiedRightYs,
  });
}

function drawProfileDrawingOnSnapshot(
  ctx: CanvasRenderingContext2D,
  d: ChartDrawingObject,
  startSec: number,
  endSec: number | null,
  isDeltaMode: boolean,
  candles: readonly CanonicalCandle[],
  toX: (timeSec: number) => number | null,
  toY: (price: number) => number | null,
  plotLeft: number,
  plotRight: number,
  plotTop: number,
  plotBottom: number,
): boolean {
  if (candles.length === 0) return false;
  const loMs = Math.min(startSec * 1000, endSec !== null ? endSec * 1000 : Number.POSITIVE_INFINITY);
  const hiMs = Math.max(startSec * 1000, endSec !== null ? endSec * 1000 : Number.POSITIVE_INFINITY);
  const slice = candles.filter((c) => c.openTimeMs >= loMs && c.openTimeMs <= hiMs);
  if (slice.length === 0) return false;

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of slice) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }
  if (!(maxP > minP)) return false;

  const rows = 24;
  const step = (maxP - minP) / rows;
  const buyBins = new Float64Array(rows);
  const sellBins = new Float64Array(rows);
  for (const c of slice) {
    const idx = Math.max(0, Math.min(rows - 1, Math.floor(((c.close - minP) / (maxP - minP)) * (rows - 1))));
    const vol = Math.max(1, c.volume || 1);
    if (c.close >= c.open) buyBins[idx] += vol;
    else sellBins[idx] += vol;
  }

  let maxBin = 0;
  let pocIdx = 0;
  for (let i = 0; i < rows; i += 1) {
    const val = isDeltaMode ? Math.abs(buyBins[i] - sellBins[i]) : buyBins[i] + sellBins[i];
    if (val > maxBin) {
      maxBin = val;
      pocIdx = i;
    }
  }
  if (maxBin <= 0) return false;

  const xLeftRaw = toX(Math.floor(loMs / 1000));
  const xRightRaw = endSec !== null ? toX(Math.floor(hiMs / 1000)) : plotRight;
  const xStart = xLeftRaw !== null ? Math.min(xLeftRaw, xRightRaw ?? plotRight) : plotLeft;
  const xEnd = xRightRaw !== null ? Math.max(xLeftRaw ?? plotLeft, xRightRaw) : plotRight;
  const maxBarW = Math.max(36, Math.min(140, (xEnd - xStart) * 0.45));
  const color = d.color || (isDeltaMode ? '#A855F7' : '#3B82F6');

  ctx.save();
  if (d.showFill !== false) {
    ctx.fillStyle = d.fillColor || (isDeltaMode ? 'rgba(168,85,247,0.06)' : 'rgba(59,130,246,0.06)');
    ctx.fillRect(xStart, plotTop, Math.max(8, xEnd - xStart), plotBottom - plotTop);
    ctx.strokeStyle = color;
    ctx.lineWidth = d.lineWidth || 1.1;
    setLineStyleDash(ctx, d.lineStyle, [3, 3]);
    ctx.strokeRect(xStart, plotTop, Math.max(8, xEnd - xStart), plotBottom - plotTop);
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
  }

  for (let i = 0; i < rows; i += 1) {
    const pLow = minP + i * step;
    const pHigh = pLow + step;
    const y1 = toY(pHigh);
    const y2 = toY(pLow);
    if (y1 === null || y2 === null) continue;
    const barH = Math.max(1.5, Math.abs(y2 - y1) - 1);
    const yTop = Math.min(y1, y2);
    const delta = buyBins[i] - sellBins[i];
    const tot = buyBins[i] + sellBins[i];
    const ratio = isDeltaMode ? Math.abs(delta) / maxBin : tot / maxBin;
    const w = Math.max(1, ratio * maxBarW);
    ctx.fillStyle = isDeltaMode
      ? delta >= 0
        ? 'rgba(16,185,129,0.58)'
        : 'rgba(244,63,94,0.58)'
      : i === pocIdx
        ? 'rgba(245,158,11,0.72)'
        : 'rgba(56,189,248,0.42)';
    ctx.fillRect(xStart, yTop, w, barH);
  }

  const pocPrice = minP + (pocIdx + 0.5) * step;
  const pocY = toY(pocPrice);
  if (pocY !== null) {
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 1.4;
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 2]);
    ctx.beginPath();
    ctx.moveTo(xStart, pocY);
    ctx.lineTo(xEnd, pocY);
    ctx.stroke();
  }
  ctx.restore();
  return true;
}

/**
 * Deterministically renders ALL visible chart drawings directly onto the HiDPI export canvas
 * using exact controller coordinate projection (works reliably on Android WebView, Mobile Safari,
 * Desktop browsers, and JSDOM with zero SVG-rasterization failures or canvas tainting).
 */
function renderDrawingsOnSnapshotCanvas(
  ctx: CanvasRenderingContext2D,
  drawings: readonly ChartDrawingObject[],
  controller: CandlestickChartController | null,
  candles: readonly CanonicalCandle[],
  timeframe: Timeframe,
  originY: number,
  boundsLeft: number,
  boundsTop: number,
  plotLeft: number,
  plotRight: number,
  plotTop: number,
  plotBottom: number,
  totalWidth: number,
  totalHeight: number,
  pricePrecision: number,
  isLight: boolean,
  occupiedLeftYs: number[],
  occupiedRightYs: number[],
): number {
  if (!controller || drawings.length === 0) return 0;
  let rendered = 0;

  const toX = (timeSec: number): number | null => {
    const raw = controller.timeToCoordinate(timeSec);
    return typeof raw === 'number' && Number.isFinite(raw) ? boundsLeft + raw : null;
  };
  const toY = (price: number): number | null => {
    const raw = controller.priceToCoordinate(price);
    return typeof raw === 'number' && Number.isFinite(raw) ? originY + boundsTop + raw : null;
  };

  // Deferred axis badges drawn AFTER releasing the plot-area clip so they sit crisply in the axis gutters
  const deferredRightBadges: Array<{ y: number; priceText: string; color: string }> = [];
  const deferredBottomBadges: Array<{ x: number; label: string; color: string }> = [];

  ctx.save();
  ctx.beginPath();
  ctx.rect(plotLeft, plotTop, Math.max(1, plotRight - plotLeft), Math.max(1, plotBottom - plotTop));
  ctx.clip();

  for (const d of drawings) {
    if (d.visible === false || !d.points || d.points.length === 0) continue;
    const color = d.color || '#38BDF8';
    const lw = d.lineWidth || 2;
    const opacity = typeof d.opacity === 'number' && Number.isFinite(d.opacity) ? Math.max(0.05, Math.min(1, d.opacity)) : 1;

    const pts = d.points.map((pt) => ({
      x: toX(pt.timeSec),
      y: toY(pt.price),
      timeSec: pt.timeSec,
      price: pt.price,
    }));

    // 1. HORIZONTAL LINE & HORIZONTAL RAY
    if (d.tool === 'hline' || d.tool === 'hray') {
      const p0 = pts[0];
      if (p0.y === null || p0.y < plotTop - 24 || p0.y > plotBottom + 24) continue;
      const startX =
        d.tool === 'hray' && !d.extendLeft && p0.x !== null ? Math.max(plotLeft, p0.x) : plotLeft;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle);
      ctx.beginPath();
      ctx.moveTo(startX, p0.y);
      ctx.lineTo(plotRight, p0.y);
      ctx.stroke();
      if (d.tool === 'hray' && p0.x !== null && !d.extendLeft) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(p0.x, p0.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      const customText = d.text?.trim();
      if (customText && d.showText !== false) {
        ctx.font = '700 10px "Inter", "Segoe UI", system-ui, sans-serif';
        const labelW = Math.ceil(ctx.measureText(customText).width) + 12;
        const pillH = 17;
        const pillCenterY = resolveNonOverlappingPillY(p0.y - 11, occupiedLeftYs, plotTop + 10, plotBottom - 10, 19);
        const pillX = Math.max(plotLeft + 6, Math.min(plotRight - labelW - 6, startX + 8));
        ctx.fillStyle = color;
        drawRoundedRect(ctx, pillX, pillCenterY - pillH / 2, labelW, pillH, 4);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillText(customText, pillX + 6, pillCenterY + 0.5);
      }
      ctx.restore();

      if (d.showPriceLabel !== false) {
        deferredRightBadges.push({
          y: p0.y,
          priceText: p0.price.toFixed(pricePrecision),
          color,
        });
      }
      rendered += 1;
      continue;
    }

    // 2. VERTICAL LINE
    if (d.tool === 'vline') {
      const p0 = pts[0];
      if (p0.x === null || p0.x < plotLeft - 4 || p0.x > plotRight + 4) continue;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle, [4, 3]);
      ctx.beginPath();
      ctx.moveTo(p0.x, plotTop);
      ctx.lineTo(p0.x, plotBottom);
      ctx.stroke();
      ctx.restore();

      const axisLabel =
        controller.formatChartAxisTimestamp?.(p0.timeSec, timeframe) ||
        formatSnapshotVLineDate(p0.timeSec, timeframe);
      if (axisLabel) {
        deferredBottomBadges.push({ x: p0.x, label: axisLabel, color });
      }
      rendered += 1;
      continue;
    }

    // 2b. CROSS LINE (Horizontal + Vertical Intersection + Dual Axis Badges)
    if (d.tool === 'crossLine') {
      const p0 = pts[0];
      const hasX = p0.x !== null && p0.x >= plotLeft - 4 && p0.x <= plotRight + 4;
      const hasY = p0.y !== null && p0.y >= plotTop - 4 && p0.y <= plotBottom + 4;
      if (!hasX && !hasY) continue;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle);
      if (hasY && p0.y !== null) {
        ctx.beginPath();
        ctx.moveTo(plotLeft, p0.y);
        ctx.lineTo(plotRight, p0.y);
        ctx.stroke();
        if (d.showPriceLabel !== false) {
          deferredRightBadges.push({ y: p0.y, priceText: p0.price.toFixed(pricePrecision), color });
        }
      }
      if (hasX && p0.x !== null) {
        ctx.beginPath();
        ctx.moveTo(p0.x, plotTop);
        ctx.lineTo(p0.x, plotBottom);
        ctx.stroke();
        const axisLabel =
          controller.formatChartAxisTimestamp?.(p0.timeSec, timeframe) ||
          formatSnapshotVLineDate(p0.timeSec, timeframe);
        if (axisLabel && d.showPriceLabel !== false) {
          deferredBottomBadges.push({ x: p0.x, label: axisLabel, color });
        }
      }
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 3. TEXT ANNOTATION
    if (d.tool === 'text') {
      const p0 = pts[0];
      if (p0.x === null || p0.y === null) continue;
      const txt = d.text?.trim() || 'Note';
      const fSize = Math.max(10, Math.min(22, d.fontSize || 12));
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.font = `${d.fontBold === false ? 500 : 700} ${fSize}px "Inter", "Segoe UI", sans-serif`;
      const textW = Math.ceil(ctx.measureText(txt).width);
      const boxW = Math.max(46, textW + 14);
      const boxH = Math.max(20, fSize + 10);
      if (d.showTextBg !== false) {
        ctx.save();
        ctx.globalAlpha = opacity * (d.textBgOpacity ?? 0.9);
        ctx.fillStyle = d.textBgColor || (isLight ? 'rgba(255,255,255,0.92)' : 'rgba(15,23,42,0.88)');
        drawRoundedRect(ctx, p0.x - 4, p0.y - boxH + 6, boxW, boxH, 5);
        ctx.fill();
        ctx.restore();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        drawRoundedRect(ctx, p0.x - 4, p0.y - boxH + 6, boxW, boxH, 5);
        ctx.stroke();
      }
      ctx.fillStyle = d.textColor || color;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(txt, p0.x + 3, p0.y - boxH / 2 + 6.5);
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 3b. TEXT & ANNOTATIONS SUITE (Anchored Text, Comment, Price Label, Flag Mark, Note, Price Note, Callout)
    if (d.tool === 'anchoredText') {
      const rx = Math.max(0.02, Math.min(0.98, d.anchorXRatio ?? 0.5));
      const ry = Math.max(0.02, Math.min(0.98, d.anchorYRatio ?? 0.25));
      const pW = Math.max(1, plotRight - plotLeft);
      const pH = Math.max(1, plotBottom - plotTop);
      const ax = plotLeft + rx * pW;
      const ay = plotTop + ry * pH;
      const txt = d.text?.trim() || 'Anchored Note';
      const fSize = Math.max(10, Math.min(20, d.fontSize || 12));
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.font = `700 ${fSize}px "Inter", "Segoe UI", sans-serif`;
      const bw = Math.max(66, Math.ceil(ctx.measureText(txt).width) + 24);
      const bh = Math.max(24, fSize + 12);
      const bx = Math.max(plotLeft + 4, Math.min(plotRight - bw - 4, ax - bw * 0.5));
      const by = Math.max(plotTop + 4, Math.min(plotBottom - bh - 4, ay - bh * 0.5));
      if (d.showFill !== false) {
        ctx.fillStyle = d.fillColor || '#131B2E';
        ctx.globalAlpha = opacity * (d.fillOpacity ?? 0.88);
        drawRoundedRect(ctx, bx, by, bw, bh, 6);
        ctx.fill();
        ctx.globalAlpha = opacity;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      drawRoundedRect(ctx, bx, by, bw, bh, 6);
      ctx.stroke();
      ctx.fillStyle = d.textColor || '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, bx + bw * 0.5, by + bh * 0.5);
      ctx.restore();
      rendered += 1;
      continue;
    }

    if (d.tool === 'comment' || d.tool === 'priceLabel' || d.tool === 'flagMark') {
      const p0 = pts[0];
      if (!p0 || p0.x === null || p0.y === null) continue;
      const fSize = Math.max(10, Math.min(18, d.fontSize || 11));
      ctx.save();
      ctx.globalAlpha = opacity;
      if (d.tool === 'flagMark') {
        const topY = p0.y - 26;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.8, lw);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p0.x, topY);
        ctx.stroke();
        ctx.fillStyle = d.fillColor || color;
        ctx.beginPath();
        ctx.moveTo(p0.x, topY);
        ctx.lineTo(p0.x + 19, topY + 6.5);
        ctx.lineTo(p0.x, topY + 13);
        ctx.closePath();
        ctx.fill();
        if (d.text?.trim()) {
          ctx.font = `700 ${fSize}px "Inter", "Segoe UI", sans-serif`;
          ctx.fillStyle = d.textColor || '#FFFFFF';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(d.text.trim(), p0.x + 23, topY + 6.5);
        }
      } else if (d.tool === 'priceLabel') {
        const pStr = d.points[0].price.toFixed(pricePrecision);
        const txt = d.text?.trim() ? `${pStr} · ${d.text.trim()}` : pStr;
        ctx.font = `700 ${fSize}px "Inter", "Segoe UI", sans-serif`;
        const tagW = Math.max(60, Math.ceil(ctx.measureText(txt).width) + 16);
        const halfH = Math.max(11, Math.round(fSize * 0.88));
        const flip = p0.x + 10 + tagW > plotRight - 6;
        ctx.fillStyle = d.fillColor || color;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        if (flip) {
          ctx.lineTo(p0.x - 10, p0.y - halfH);
          ctx.lineTo(p0.x - 10 - tagW, p0.y - halfH);
          ctx.lineTo(p0.x - 10 - tagW, p0.y + halfH);
          ctx.lineTo(p0.x - 10, p0.y + halfH);
        } else {
          ctx.lineTo(p0.x + 10, p0.y - halfH);
          ctx.lineTo(p0.x + 10 + tagW, p0.y - halfH);
          ctx.lineTo(p0.x + 10 + tagW, p0.y + halfH);
          ctx.lineTo(p0.x + 10, p0.y + halfH);
        }
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = d.textColor || '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, flip ? p0.x - 10 - tagW * 0.5 : p0.x + 10 + tagW * 0.5, p0.y);
      } else {
        const txt = d.text?.trim() || 'Comment';
        ctx.font = `700 ${fSize}px "Inter", "Segoe UI", sans-serif`;
        const bw = Math.max(60, Math.ceil(ctx.measureText(txt).width) + 20);
        const bh = Math.max(22, fSize + 12);
        const bx = p0.x - Math.min(20, bw * 0.28);
        const by = p0.y - 10 - bh;
        ctx.fillStyle = d.fillColor || color;
        drawRoundedRect(ctx, bx, by, bw, bh, 6);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(Math.max(bx + 6, p0.x - 5), by + bh);
        ctx.lineTo(Math.min(bx + bw - 6, p0.x + 8), by + bh);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = d.textColor || '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, bx + bw * 0.5, by + bh * 0.5);
      }
      ctx.restore();
      rendered += 1;
      continue;
    }

    if ((d.tool === 'note' || d.tool === 'priceNote' || d.tool === 'callout') && pts.length >= 2) {
      const p0 = pts[0];
      const p1 = pts[1];
      if (!p0 || !p1 || p0.x === null || p0.y === null || p1.x === null || p1.y === null) continue;
      const fSize = Math.max(10, Math.min(18, d.fontSize || 11));
      const lineH = Math.round(fSize * 1.35);
      const pHeader = d.tool === 'priceNote' ? d.points[0].price.toFixed(pricePrecision) : '';
      const rawBody = d.text?.trim() || (d.tool === 'callout' ? 'Callout' : d.tool === 'note' ? 'Note' : '');
      const bodyLines = rawBody ? rawBody.split(/\r?\n/).slice(0, 6) : [];
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.font = `700 ${fSize}px "Inter", "Segoe UI", sans-serif`;
      const maxLineW = Math.max(
        pHeader ? Math.ceil(ctx.measureText(pHeader).width) : 0,
        ...bodyLines.map((ln) => Math.ceil(ctx.measureText(ln).width)),
      );
      const bw = Math.max(68, maxLineW + 22);
      const pillH = d.tool === 'priceNote' ? Math.max(20, fSize + 10) : 0;
      const bodyH = bodyLines.length > 0 ? bodyLines.length * lineH + 10 : 0;
      const bh = Math.max(24, pillH + bodyH);
      const bx = p1.x - bw * 0.5;
      const by = p1.y - bh * 0.5;
      const dx = p0.x - p1.x;
      const dy = p0.y - p1.y;
      const dist = Math.hypot(dx, dy);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      if (d.tool === 'callout' && dist > 12) {
        const nx = -dy / dist;
        const ny = dx / dist;
        ctx.fillStyle = d.fillColor || '#131B2E';
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x + nx * 7, p1.y + ny * 7);
        ctx.lineTo(p1.x - nx * 7, p1.y - ny * 7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(p0.x, p0.y, 3.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = d.fillColor || '#131B2E';
      drawRoundedRect(ctx, bx, by, bw, bh, 6);
      ctx.fill();
      ctx.stroke();
      if (d.tool === 'priceNote') {
        ctx.fillStyle = color;
        drawRoundedRect(ctx, bx + 1, by + 1, bw - 2, pillH - (bodyLines.length > 0 ? 1 : 2), 5);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pHeader, p1.x, by + pillH * 0.5);
      }
      if (bodyLines.length > 0) {
        const textCenterX = p1.x;
        ctx.fillStyle = d.textColor || '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const startY = by + pillH + 5 + lineH * 0.5;
        for (let idx = 0; idx < bodyLines.length; idx += 1) {
          ctx.fillText(bodyLines[idx], textCenterX, startY + idx * lineH);
        }
      }
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 4. ANCHORED VWAP
    if (d.tool === 'avwap') {
      const avwapColor = d.color || '#F472B6';
      const startMs = d.points[0].timeSec * 1000;
      const slice = candles.filter((c) => c.openTimeMs >= startMs);
      let drewCurve = false;
      if (slice.length >= 2) {
        let cumPV = 0;
        let cumV = 0;
        const coords: Array<{ x: number; y: number }> = [];
        for (const c of slice) {
          const tp = (c.high + c.low + c.close) / 3;
          const v = Math.max(1, c.volume || 1);
          cumPV += tp * v;
          cumV += v;
          const cx = toX(Math.floor(c.openTimeMs / 1000));
          const cy = toY(cumPV / cumV);
          if (cx !== null && cy !== null) coords.push({ x: cx, y: cy });
        }
        if (coords.length >= 2) {
          ctx.save();
          ctx.globalAlpha = opacity;
          ctx.strokeStyle = avwapColor;
          ctx.lineWidth = lw;
          setLineStyleDash(ctx, d.lineStyle);
          ctx.beginPath();
          ctx.moveTo(coords[0].x, coords[0].y);
          for (let i = 1; i < coords.length; i += 1) {
            ctx.lineTo(coords[i].x, coords[i].y);
          }
          ctx.stroke();
          ctx.restore();
          drewCurve = true;
          rendered += 1;
        }
      }
      if (!drewCurve && pts[0].x !== null && pts[0].y !== null) {
        ctx.save();
        ctx.globalAlpha = opacity;
        ctx.strokeStyle = avwapColor;
        ctx.lineWidth = lw;
        setLineStyleDash(ctx, d.lineStyle, [4, 2]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(plotRight, pts[0].y);
        ctx.stroke();
        ctx.restore();
        rendered += 1;
      }
      continue;
    }

    // 5. ANCHORED / FIXED RANGE VOLUME & DELTA PROFILES
    if (d.tool === 'avp' || d.tool === 'adp') {
      if (
        drawProfileDrawingOnSnapshot(
          ctx,
          d,
          d.points[0].timeSec,
          null,
          d.tool === 'adp',
          candles,
          toX,
          toY,
          plotLeft,
          plotRight,
          plotTop,
          plotBottom,
        )
      ) {
        rendered += 1;
      }
      continue;
    }
    if ((d.tool === 'frvp' || d.tool === 'frdp' || d.tool === 'frvdt') && d.points.length >= 2) {
      if (
        drawProfileDrawingOnSnapshot(
          ctx,
          d,
          d.points[0].timeSec,
          d.points[1].timeSec,
          d.tool === 'frdp',
          candles,
          toX,
          toY,
          plotLeft,
          plotRight,
          plotTop,
          plotBottom,
        )
      ) {
        rendered += 1;
      }
      continue;
    }

    // 5b. ARROW MARK UP / DOWN
    if ((d.tool === 'arrowMarkUp' || d.tool === 'arrowMarkDown') && pts[0]?.x !== null && pts[0]?.y !== null) {
      const mx = pts[0].x!;
      const my = pts[0].y!;
      const isUp = d.tool === 'arrowMarkUp';
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.fillStyle = color;
      ctx.beginPath();
      if (isUp) {
        ctx.moveTo(mx, my);
        ctx.lineTo(mx + 8, my + 9);
        ctx.lineTo(mx + 3.5, my + 9);
        ctx.lineTo(mx + 3.5, my + 18);
        ctx.lineTo(mx - 3.5, my + 18);
        ctx.lineTo(mx - 3.5, my + 9);
        ctx.lineTo(mx - 8, my + 9);
      } else {
        ctx.moveTo(mx, my);
        ctx.lineTo(mx + 8, my - 9);
        ctx.lineTo(mx + 3.5, my - 9);
        ctx.lineTo(mx + 3.5, my - 18);
        ctx.lineTo(mx - 3.5, my - 18);
        ctx.lineTo(mx - 3.5, my - 9);
        ctx.lineTo(mx - 8, my - 9);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 6. FREEHAND BRUSH, HIGHLIGHTER & MULTI-POINT PATH / POLYLINE
    if (d.tool === 'brush' || d.tool === 'highlighter' || d.tool === 'path' || d.tool === 'polyline') {
      const validPts = pts.filter((p): p is { x: number; y: number; timeSec: number; price: number } => p.x !== null && p.y !== null);
      if (validPts.length < 2) continue;
      const isHl = d.tool === 'highlighter';
      ctx.save();
      ctx.globalAlpha = isHl ? Math.max(0.15, Math.min(0.65, opacity)) : opacity;
      ctx.strokeStyle = color;
      ctx.lineWidth = isHl ? Math.max(10, lw * 6) : lw;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      setLineStyleDash(ctx, isHl ? 'solid' : d.lineStyle);
      ctx.beginPath();
      ctx.moveTo(validPts[0].x, validPts[0].y);
      for (let i = 1; i < validPts.length; i += 1) {
        ctx.lineTo(validPts[i].x, validPts[i].y);
      }
      if (d.tool === 'polyline' && validPts.length >= 3 && Boolean(d.showFill)) {
        ctx.closePath();
        ctx.save();
        ctx.fillStyle = d.fillColor || color;
        ctx.globalAlpha = opacity * (typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.18);
        ctx.fill();
        ctx.restore();
      }
      ctx.stroke();
      if (d.tool === 'path' || d.tool === 'polyline') {
        ctx.fillStyle = color;
        for (const vp of validPts) {
          ctx.beginPath();
          ctx.arc(vp.x, vp.y, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 6b. BARS PATTERN (Rendered before strict p0/p1 guard so off-screen source still exports visible ghost candles!)
    if (d.tool === 'barsPattern' && d.points.length >= 2) {
      const isLogSnap = controller.getPriceScaleState?.().scaleMode === 'logarithmic';
      const pt2 = d.points[2] ?? d.points[1];
      const anchorX = toX(pt2.timeSec);
      const clones = buildBarsPatternClones(candles, d.points[0], d.points[1], pt2, isLogSnap);
      if (clones.length > 0) {
        const stepSec =
          candles.length >= 2
            ? Math.max(1, Math.round((candles[candles.length - 1].openTimeMs - candles[candles.length - 2].openTimeMs) / 1000))
            : 900;
        const rawXs = clones.map((b) => toX(b.timeSec));
        let barStepPx = 7;
        for (let i = 1; i < rawXs.length; i += 1) {
          if (rawXs[i] !== null && rawXs[i - 1] !== null && rawXs[i]! - rawXs[i - 1]! > 0.5) {
            barStepPx = rawXs[i]! - rawXs[i - 1]!;
            break;
          }
        }
        const baseT = clones[0].timeSec;
        const bodyW = Math.max(3, Math.min(10, barStepPx * 0.65));
        ctx.save();
        for (let i = 0; i < clones.length; i += 1) {
          const b = clones[i];
          const bx =
            rawXs[i] !== null
              ? rawXs[i]!
              : anchorX !== null
                ? anchorX + ((b.timeSec - baseT) / stepSec) * barStepPx
                : null;
          const yO = toY(b.open);
          const yH = toY(b.high);
          const yL = toY(b.low);
          const yC = toY(b.close);
          if (bx === null || yO === null || yH === null || yL === null || yC === null) continue;
          const bCol = b.isBullish ? '#089981' : '#F23645';
          ctx.globalAlpha = opacity;
          ctx.strokeStyle = bCol;
          ctx.fillStyle = bCol;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(bx, yH);
          ctx.lineTo(bx, yL);
          ctx.stroke();
          ctx.globalAlpha = opacity * 0.65;
          ctx.fillRect(bx - bodyW * 0.5, Math.min(yO, yC), bodyW, Math.max(1.5, Math.abs(yC - yO)));
        }
        ctx.restore();
        rendered += 1;
      }
      continue;
    }

    const isSnapVertTime = d.tool === 'fibTimeZone' || d.tool === 'cyclicLines';
    if (
      pts.length < 2 ||
      pts[0].x === null ||
      pts[1].x === null ||
      (!isSnapVertTime && (pts[0].y === null || pts[1].y === null))
    ) {
      continue;
    }
    const p0 = { ...pts[0], y: pts[0].y ?? (plotTop + plotBottom) * 0.5 };
    const p1 = { ...pts[1], y: pts[1].y ?? (plotTop + plotBottom) * 0.5 };

    // 7. LONG / SHORT POSITION RISK-REWARD TOOL
    if (d.tool === 'longPosition' || d.tool === 'shortPosition') {
      const isLong = d.tool === 'longPosition';
      const entry = d.points[0];
      const target = d.points[1];
      const stop = d.points[2] ?? {
        timeSec: target.timeSec,
        price: isLong
          ? entry.price - Math.abs(target.price - entry.price) * 0.5
          : entry.price + Math.abs(target.price - entry.price) * 0.5,
      };
      const yEntry = toY(entry.price);
      const yTarget = toY(target.price);
      const yStop = toY(stop.price);
      if (yEntry === null || yTarget === null || yStop === null) continue;

      const rx = Math.min(p0.x!, p1.x!);
      const rw = Math.max(54, Math.abs(p1.x! - p0.x!));
      const reward = Math.abs(target.price - entry.price);
      const risk = Math.max(1e-9, Math.abs(entry.price - stop.price));
      const rr = (reward / risk).toFixed(2);
      const fillOp = d.showFill === false ? 0 : d.fillOpacity ?? 0.22;

      ctx.save();
      ctx.globalAlpha = opacity;
      // Target Profit Zone (Green)
      ctx.fillStyle = d.targetFillColor || '#10B981';
      ctx.globalAlpha = opacity * (d.targetFillOpacity ?? fillOp);
      ctx.fillRect(rx, Math.min(yEntry, yTarget), rw, Math.max(2, Math.abs(yTarget - yEntry)));
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = Math.min(2, lw);
      setLineStyleDash(ctx, d.lineStyle);
      ctx.strokeRect(rx, Math.min(yEntry, yTarget), rw, Math.max(2, Math.abs(yTarget - yEntry)));

      // Stop Loss Zone (Red)
      ctx.fillStyle = d.stopFillColor || '#F43F5E';
      ctx.globalAlpha = opacity * (d.stopFillOpacity ?? fillOp);
      ctx.fillRect(rx, Math.min(yEntry, yStop), rw, Math.max(2, Math.abs(yStop - yEntry)));
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = '#F43F5E';
      ctx.lineWidth = Math.min(2, lw);
      ctx.strokeRect(rx, Math.min(yEntry, yStop), rw, Math.max(2, Math.abs(yStop - yEntry)));

      // Entry Divider Line + Label Pill
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
      ctx.strokeStyle = d.color || '#E5E7EB';
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(rx, yEntry);
      ctx.lineTo(rx + rw, yEntry);
      ctx.stroke();

      const rrLabel = `${isLong ? 'LONG' : 'SHORT'} ${rr}R`;
      ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
      const badgeW = Math.max(82, Math.ceil(ctx.measureText(rrLabel).width) + 12);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      drawRoundedRect(ctx, rx + 4, yEntry - 9, badgeW, 18, 4);
      ctx.fill();
      ctx.fillStyle = '#F8FAFC';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(rrLabel, rx + 10, yEntry + 0.5);
      ctx.restore();

      rendered += 1;
      continue;
    }

    // 8. RECTANGLE / ZONE BOX / PRICE RANGE / DATE RANGE
    if (d.tool === 'rectangle' || d.tool === 'measure' || d.tool === 'dateRange') {
      const rx = Math.min(p0.x!, p1.x!);
      const ry = Math.min(p0.y!, p1.y!);
      const rw = Math.max(4, Math.abs(p1.x! - p0.x!));
      const rh = Math.max(4, Math.abs(p1.y! - p0.y!));
      const diff = d.points[1].price - d.points[0].price;
      const pct = d.points[0].price > 0 ? (diff / d.points[0].price) * 100 : 0;
      const strokeCol =
        d.tool === 'rectangle'
          ? color
          : d.color || (d.tool === 'dateRange' ? '#38BDF8' : diff >= 0 ? '#10B981' : '#F43F5E');

      ctx.save();
      ctx.globalAlpha = opacity;
      if (d.showFill !== false) {
        ctx.fillStyle = d.fillColor || strokeCol;
        ctx.globalAlpha =
          opacity *
          (typeof d.fillOpacity === 'number' ? Math.max(0.04, Math.min(0.65, d.fillOpacity)) : 0.16);
        ctx.fillRect(rx, ry, rw, rh);
      }
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle);
      ctx.strokeRect(rx, ry, rw, rh);

      if (d.tool === 'rectangle' && d.text?.trim() && d.showText !== false) {
        ctx.font = `700 ${Math.max(10, Math.min(18, d.fontSize ?? 12))}px "Inter", "Segoe UI", sans-serif`;
        ctx.fillStyle = d.textColor || strokeCol;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillText(d.text.trim(), rx + rw / 2, ry + rh / 2);
      } else if (d.tool === 'measure' || d.tool === 'dateRange') {
        const badgeText =
          d.tool === 'dateRange'
            ? formatSnapshotDurationSpan(d.points[1].timeSec - d.points[0].timeSec)
            : `${diff >= 0 ? '+' : ''}${diff.toFixed(pricePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
        ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
        const bw = Math.max(60, Math.ceil(ctx.measureText(badgeText).width) + 12);
        const by = Math.max(plotTop + 4, ry - 20);
        ctx.fillStyle = strokeCol;
        drawRoundedRect(ctx, rx, by, bw, 18, 4);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillText(badgeText, rx + 6, by + 9.5);
      }
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 9. FIBONACCI RETRACEMENT
    const isSnapLogScale = controller?.getPriceScaleState?.().scaleMode === 'logarithmic';
    if (d.tool === 'fibRetracement') {
      const fibRatios =
        Array.isArray(d.fibLevels) && d.fibLevels.length > 0
          ? d.fibLevels.filter((f) => f.enabled !== false)
          : DEFAULT_SNAPSHOT_FIB_RATIOS;
      const leftX = d.extendLeft ? plotLeft : Math.min(p0.x!, p1.x!);
      const rightX = d.extendRight ? plotRight : Math.max(p0.x!, p1.x!, leftX + 80);

      ctx.save();
      ctx.globalAlpha = opacity;
      for (const lvl of fibRatios) {
        const lvlPrice = d.fibReverse
          ? computeFibLevelPrice(p0.price, p1.price, lvl.ratio, isSnapLogScale)
          : computeFibLevelPrice(p1.price, p0.price, lvl.ratio, isSnapLogScale);
        if (lvlPrice === null) continue;
        const ly = toY(lvlPrice);
        if (ly === null) continue;
        const lvlColor = d.fibUnicolor && d.fibUnicolorColor ? d.fibUnicolorColor : lvl.color || color;
        ctx.strokeStyle = lvlColor;
        ctx.lineWidth = lvl.ratio === 0.618 ? Math.max(1.5, lw * 0.85) : 1.1;
        setLineStyleDash(ctx, d.lineStyle, lvl.ratio === 0 || lvl.ratio === 1 ? [] : [3, 3]);
        ctx.beginPath();
        ctx.moveTo(leftX, ly);
        ctx.lineTo(rightX, ly);
        ctx.stroke();

        ctx.font = '700 9.5px "Inter", "Segoe UI", sans-serif';
        ctx.fillStyle = lvlColor;
        ctx.textBaseline = 'bottom';
        ctx.textAlign = 'left';
        const pctLabel = d.fibShowPercent === false ? String(lvl.ratio) : `${(lvl.ratio * 100).toFixed(1)}%`;
        const priceLabel = d.fibShowPrice === false ? '' : ` (${lvlPrice.toFixed(pricePrecision)})`;
        ctx.fillText(`${pctLabel}${priceLabel}`, leftX + 4, ly - 2);
      }
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 9b. TOP FIB & GANN SUITE (Trend Fib Extension, Fib Channel, Gann Box, Fib Time Zone, Gann Fan)
    if (
      d.tool === 'trendFibExtension' ||
      d.tool === 'fibChannel' ||
      d.tool === 'gannBox' ||
      d.tool === 'fibTimeZone' ||
      d.tool === 'gannFan'
    ) {
      const lvls = (
        Array.isArray(d.fibLevels) && d.fibLevels.length > 0 ? d.fibLevels : cloneDefaultLevelsForTool(d.tool)
      ).filter((lv) => lv.enabled !== false);
      const isRev = Boolean(d.fibReverse);
      const uniCol = d.fibUnicolor && d.fibUnicolorColor ? d.fibUnicolorColor : null;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.font = '700 9px "Inter", "Segoe UI", sans-serif';

      if (d.tool === 'trendFibExtension' && d.points.length >= 3) {
        const p2x = toX(d.points[2].timeSec);
        const p2y = toY(d.points[2].price);
        if (p2x !== null && p2y !== null) {
          ctx.strokeStyle = uniCol || color;
          ctx.lineWidth = 1.1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(p0.x!, p0.y!);
          ctx.lineTo(p1.x!, p1.y!);
          ctx.lineTo(p2x, p2y);
          ctx.stroke();
          ctx.setLineDash([]);
          const lx = d.extendLeft ? plotLeft : p2x;
          const rx = d.extendRight !== false ? plotRight : Math.max(p2x + 80, p1.x!);
          for (const lv of lvls) {
            const pr = computeTrendFibExtPrice(d.points[0].price, d.points[1].price, d.points[2].price, lv.ratio, isRev, isSnapLogScale);
            if (pr === null) continue;
            const ly = toY(pr);
            if (ly === null) continue;
            const c = uniCol || lv.color || color;
            ctx.strokeStyle = c;
            ctx.lineWidth = lv.lineWidth || 1;
            ctx.beginPath();
            ctx.moveTo(lx, ly);
            ctx.lineTo(rx, ly);
            ctx.stroke();
            if (d.fibShowLevels !== false) {
              ctx.fillStyle = c;
              ctx.fillText(`${lv.ratio} (${pr.toFixed(pricePrecision)})`, lx + 4, ly - 2);
            }
          }
          rendered += 1;
        }
      } else if (d.tool === 'fibChannel' && d.points.length >= 3) {
        for (const lv of lvls) {
          const prices = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], lv.ratio, isRev, isSnapLogScale);
          if (!prices) continue;
          const cy0 = toY(prices.pr0);
          const cy1 = toY(prices.pr1);
          if (cy0 === null || cy1 === null) continue;
          const seg = clipLineSegmentToRect(p0.x!, cy0, p1.x!, cy1, Boolean(d.extendLeft), Boolean(d.extendRight), plotLeft, plotTop, plotRight, plotBottom);
          if (!seg) continue;
          ctx.strokeStyle = uniCol || lv.color || color;
          ctx.lineWidth = lv.lineWidth || 1;
          ctx.beginPath();
          ctx.moveTo(seg.sx, seg.sy);
          ctx.lineTo(seg.ex, seg.ey);
          ctx.stroke();
        }
        rendered += 1;
      } else if (d.tool === 'gannBox') {
        const bxL = Math.min(p0.x!, p1.x!);
        const bxR = Math.max(p0.x!, p1.x!);
        const byT = Math.min(p0.y!, p1.y!);
        const byB = Math.max(p0.y!, p1.y!);
        const tLvls = (
          Array.isArray(d.gannTimeLevels) && d.gannTimeLevels.length > 0 ? d.gannTimeLevels : cloneDefaultGannTimeLevels()
        ).filter((lv) => lv.enabled !== false);
        if (d.showMiddleLine !== false) {
          ctx.strokeStyle = uniCol || '#94A3B8';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(bxL, byT);
          ctx.lineTo(bxR, byB);
          ctx.moveTo(bxL, byB);
          ctx.lineTo(bxR, byT);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        for (const lv of lvls) {
          const pr = isRev
            ? computeFibLevelPrice(p0.price, p1.price, lv.ratio, isSnapLogScale)
            : computeFibLevelPrice(p1.price, p0.price, lv.ratio, isSnapLogScale);
          if (pr === null) continue;
          const ly = toY(pr);
          if (ly === null) continue;
          ctx.strokeStyle = uniCol || lv.color || color;
          ctx.lineWidth = lv.lineWidth || 1;
          ctx.beginPath();
          ctx.moveTo(d.extendLeft ? plotLeft : bxL, ly);
          ctx.lineTo(d.extendRight ? plotRight : bxR, ly);
          ctx.stroke();
        }
        for (const lv of tLvls) {
          const tx = bxL + (bxR - bxL) * lv.ratio;
          ctx.strokeStyle = uniCol || lv.color || color;
          ctx.lineWidth = lv.lineWidth || 1;
          ctx.beginPath();
          ctx.moveTo(tx, byT);
          ctx.lineTo(tx, byB);
          ctx.stroke();
        }
        rendered += 1;
      } else if (d.tool === 'fibTimeZone') {
        const rawDx = p1.x! - p0.x!;
        const dx = Math.abs(rawDx) < 0.5 ? (rawDx < 0 ? -1 : 1) : rawDx;
        const dir = isRev ? -1 : 1;
        for (const lv of lvls) {
          const tx = p0.x! + dx * lv.ratio * dir;
          if (tx < plotLeft - 4 || tx > plotRight + 4) continue;
          const c = uniCol || lv.color || color;
          ctx.strokeStyle = c;
          ctx.lineWidth = lv.lineWidth || 1;
          ctx.beginPath();
          ctx.moveTo(tx, plotTop);
          ctx.lineTo(tx, plotBottom);
          ctx.stroke();
          if (d.fibShowLevels !== false) {
            ctx.fillStyle = c;
            ctx.fillText(String(lv.ratio), tx + 3, plotBottom - 4);
          }
        }
        rendered += 1;
      } else if (d.tool === 'gannFan') {
        const dx = p1.x! - p0.x!;
        const dy = (p1.y! - p0.y!) * (isRev ? -1 : 1);
        for (const lv of lvls) {
          if (lv.ratio <= 0) continue;
          const seg = clipRayToRect(p0.x!, p0.y!, dx, dy * lv.ratio, plotLeft, plotTop, plotRight, plotBottom);
          if (!seg) continue;
          const c = uniCol || lv.color || color;
          ctx.strokeStyle = c;
          ctx.lineWidth = lv.lineWidth || 1;
          ctx.beginPath();
          ctx.moveTo(seg.sx, seg.sy);
          ctx.lineTo(seg.ex, seg.ey);
          ctx.stroke();
          if (d.fibShowLevels !== false) {
            ctx.fillStyle = c;
            ctx.fillText(formatGannFanRatioLabel(lv.ratio), seg.sx + (seg.ex - seg.sx) * 0.78, seg.sy + (seg.ey - seg.sy) * 0.78 - 3);
          }
        }
        rendered += 1;
      }

      ctx.restore();
      continue;
    }

    // 9c. PATTERNS, ELLIOTT WAVES & CYCLES
    if (isPatternWaveCycleTool(d.tool)) {
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.font = '700 9.5px "Inter", "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';

      if (d.tool === 'cyclicLines') {
        const stepPx = Math.max(6, Math.abs(p1.x! - p0.x!));
        const anchorX = Math.min(p0.x!, p1.x!);
        const kStart = Math.ceil((plotLeft - anchorX) / stepPx);
        const kEnd = Math.floor((plotRight - anchorX) / stepPx);
        const stride = kEnd - kStart + 1 > 120 ? Math.ceil((kEnd - kStart + 1) / 120) : 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        setLineStyleDash(ctx, d.lineStyle);
        for (let k = kStart; k <= kEnd; k += stride) {
          const lx = anchorX + k * stepPx;
          if (lx < plotLeft - 2 || lx > plotRight + 2) continue;
          ctx.beginPath();
          ctx.moveTo(lx, plotTop);
          ctx.lineTo(lx, plotBottom);
          ctx.stroke();
        }
        ctx.restore();
        rendered += 1;
        continue;
      }

      const ptsXY: Array<{ x: number; y: number }> = [];
      let allMapped = true;
      for (let i = 0; i < d.points.length; i += 1) {
        const px = toX(d.points[i].timeSec);
        const py = toY(d.points[i].price);
        if (px === null || py === null) {
          allMapped = false;
          break;
        }
        ptsXY.push({ x: px, y: py });
      }
      if (allMapped && ptsXY.length >= 2) {
        if (d.showFill !== false && ptsXY.length >= 3 && (d.tool === 'xabcdPattern' || d.tool === 'headAndShoulders' || d.tool === 'abcdPattern' || d.tool === 'trianglePattern')) {
          ctx.save();
          ctx.fillStyle = d.fillColor || color;
          ctx.globalAlpha = opacity * (typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.18);
          const drawTri = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) => {
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.lineTo(c.x, c.y);
            ctx.closePath();
            ctx.fill();
          };
          drawTri(ptsXY[0], ptsXY[1], ptsXY[2]);
          if ((d.tool === 'abcdPattern' || d.tool === 'trianglePattern') && ptsXY.length >= 4) drawTri(ptsXY[1], ptsXY[2], ptsXY[3]);
          if (d.tool === 'xabcdPattern' && ptsXY.length >= 5) drawTri(ptsXY[2], ptsXY[3], ptsXY[4]);
          if (d.tool === 'headAndShoulders' && ptsXY.length >= 5) drawTri(ptsXY[2], ptsXY[3], ptsXY[4]);
          if (d.tool === 'headAndShoulders' && ptsXY.length >= 7) drawTri(ptsXY[4], ptsXY[5], ptsXY[6]);
          ctx.restore();
        }
        if (d.tool === 'headAndShoulders' && d.showMiddleLine !== false && ptsXY.length >= 5) {
          const nL = ptsXY[2];
          const nR = ptsXY[4];
          const dxN = nR.x - nL.x;
          if (Math.abs(dxN) > 0.5) {
            const sl = (nR.y - nL.y) / dxN;
            const sx0 = Math.min(ptsXY[0].x, nL.x, ptsXY[ptsXY.length - 1].x) - 8;
            const ex0 = Math.max(ptsXY[0].x, nR.x, ptsXY[ptsXY.length - 1].x) + 8;
            const seg = clipLineSegmentToRect(sx0, nL.y + sl * (sx0 - nL.x), ex0, nL.y + sl * (ex0 - nL.x), Boolean(d.extendLeft), Boolean(d.extendRight), plotLeft, plotTop, plotRight, plotBottom);
            if (seg) {
              ctx.strokeStyle = color;
              ctx.lineWidth = Math.max(1.4, lw);
              ctx.setLineDash([5, 3]);
              ctx.beginPath();
              ctx.moveTo(seg.sx, seg.sy);
              ctx.lineTo(seg.ex, seg.ey);
              ctx.stroke();
              ctx.setLineDash([]);
            }
          }
        }
        if (d.tool === 'trianglePattern' && ptsXY.length >= 3) {
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          setLineStyleDash(ctx, d.lineStyle);
          ctx.beginPath();
          ctx.moveTo(ptsXY[0].x, ptsXY[0].y);
          ctx.lineTo(ptsXY[2].x, ptsXY[2].y);
          if (ptsXY.length >= 4) {
            ctx.moveTo(ptsXY[1].x, ptsXY[1].y);
            ctx.lineTo(ptsXY[3].x, ptsXY[3].y);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if ((d.tool === 'xabcdPattern' || d.tool === 'abcdPattern') && ptsXY.length >= 3) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(ptsXY[0].x, ptsXY[0].y);
          ctx.lineTo(ptsXY[2].x, ptsXY[2].y);
          if (ptsXY.length >= 4) {
            ctx.moveTo(ptsXY[1].x, ptsXY[1].y);
            ctx.lineTo(ptsXY[3].x, ptsXY[3].y);
          }
          if (d.tool === 'xabcdPattern' && ptsXY.length >= 5) {
            ctx.moveTo(ptsXY[2].x, ptsXY[2].y);
            ctx.lineTo(ptsXY[4].x, ptsXY[4].y);
            ctx.moveTo(ptsXY[0].x, ptsXY[0].y);
            ctx.lineTo(ptsXY[4].x, ptsXY[4].y);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (!((d.tool === 'elliottImpulse' || d.tool === 'elliottCorrection') && d.showMiddleLine === false)) {
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          setLineStyleDash(ctx, d.tool === 'trianglePattern' ? 'dashed' : d.lineStyle);
          ctx.beginPath();
          ctx.moveTo(ptsXY[0].x, ptsXY[0].y);
          for (let i = 1; i < ptsXY.length; i += 1) ctx.lineTo(ptsXY[i].x, ptsXY[i].y);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (d.showStats !== false) {
          const deg: ElliottWaveDegree = d.elliottDegree || 'primary';
          const lbls =
            d.tool === 'xabcdPattern'
              ? ['X', 'A', 'B', 'C', 'D']
              : d.tool === 'abcdPattern' || d.tool === 'trianglePattern'
                ? ['A', 'B', 'C', 'D']
                : d.tool === 'headAndShoulders'
                  ? ['', 'LS', '', 'Head', '', 'RS', '']
                  : ptsXY.map((_, idx) => formatElliottWaveLabel(d.tool as 'elliottImpulse' | 'elliottCorrection', idx, deg));
          ctx.fillStyle = d.textColor || color;
          for (let i = 0; i < ptsXY.length; i += 1) {
            if (lbls[i]) ctx.fillText(lbls[i], ptsXY[i].x, ptsXY[i].y - 5);
          }
          if (d.tool === 'xabcdPattern' && d.points.length >= 3) {
            const r = computeHarmonicLegRatio(d.points[0].price, d.points[1].price, d.points[1].price, d.points[2].price, isSnapLogScale);
            if (r !== null) ctx.fillText(r.toFixed(3), (ptsXY[0].x + ptsXY[2].x) * 0.5, (ptsXY[0].y + ptsXY[2].y) * 0.5);
          }
        }
        rendered += 1;
      }

      ctx.restore();
      continue;
    }

    // 9d. ARROWS & GEOMETRIC SHAPES (Arrow, Arrow Marker, Circle, Rotated Rect, Ellipse, Triangle, Arc, Curve, Double Curve)
    if (isShapeArrowBrushTool(d.tool)) {
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = color;
      ctx.fillStyle = d.fillColor || color;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle);
      const fillAlpha = d.showFill === false ? 0 : opacity * (typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.18);

      if (d.tool === 'circle') {
        const r = Math.max(2, Math.hypot(p1.x! - p0.x!, p1.y! - p0.y!));
        ctx.beginPath();
        ctx.arc(p0.x!, p0.y!, r, 0, Math.PI * 2);
        if (fillAlpha > 0) {
          ctx.save();
          ctx.globalAlpha = fillAlpha;
          ctx.fill();
          ctx.restore();
        }
        ctx.stroke();
      } else if (d.tool === 'arrow' || d.tool === 'arrowMarker') {
        const dx = p1.x! - p0.x!;
        const dy = p1.y! - p0.y!;
        const len = Math.hypot(dx, dy);
        if (len >= 1) {
          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;
          const seg =
            d.tool === 'arrow'
              ? clipLineSegmentToRect(p0.x!, p0.y!, p1.x!, p1.y!, Boolean(d.extendLeft), Boolean(d.extendRight), plotLeft, plotTop, plotRight, plotBottom)
              : { sx: p0.x!, sy: p0.y!, ex: p1.x!, ey: p1.y! };
          if (seg) {
            ctx.lineWidth = d.tool === 'arrowMarker' ? Math.max(3, lw + 1) : lw;
            ctx.beginPath();
            ctx.moveTo(seg.sx, seg.sy);
            ctx.lineTo(seg.ex, seg.ey);
            ctx.stroke();
          }
          const hl = d.tool === 'arrowMarker' ? 14 : 10;
          const hw = d.tool === 'arrowMarker' ? 7 : 4.5;
          ctx.fillStyle = color;
          if (d.tool === 'arrowMarker' || d.arrowEnd !== false) {
            ctx.beginPath();
            ctx.moveTo(p1.x!, p1.y!);
            ctx.lineTo(p1.x! - ux * hl + nx * hw, p1.y! - uy * hl + ny * hw);
            ctx.lineTo(p1.x! - ux * hl - nx * hw, p1.y! - uy * hl - ny * hw);
            ctx.closePath();
            ctx.fill();
          }
          if (d.tool === 'arrow' && d.arrowStart) {
            ctx.beginPath();
            ctx.moveTo(p0.x!, p0.y!);
            ctx.lineTo(p0.x! + ux * hl + nx * hw, p0.y! + uy * hl + ny * hw);
            ctx.lineTo(p0.x! + ux * hl - nx * hw, p0.y! + uy * hl - ny * hw);
            ctx.closePath();
            ctx.fill();
          }
        }
      } else if (d.points.length >= 3) {
        const x2 = toX(d.points[2].timeSec);
        const y2 = toY(d.points[2].price);
        if (x2 !== null && y2 !== null) {
          if (d.tool === 'triangle') {
            ctx.beginPath();
            ctx.moveTo(p0.x!, p0.y!);
            ctx.lineTo(p1.x!, p1.y!);
            ctx.lineTo(x2, y2);
            ctx.closePath();
            if (fillAlpha > 0) {
              ctx.save();
              ctx.globalAlpha = fillAlpha;
              ctx.fill();
              ctx.restore();
            }
            ctx.stroke();
          } else if (d.tool === 'rotatedRectangle') {
            const abX = p1.x! - p0.x!;
            const abY = p1.y! - p0.y!;
            const abLen = Math.hypot(abX, abY);
            let vx = x2 - p0.x!;
            let vy = y2 - p0.y!;
            if (abLen > 1e-3) {
              const nx = -abY / abLen;
              const ny = abX / abLen;
              const dist = vx * nx + vy * ny;
              vx = nx * dist;
              vy = ny * dist;
            }
            ctx.beginPath();
            ctx.moveTo(p0.x!, p0.y!);
            ctx.lineTo(p1.x!, p1.y!);
            ctx.lineTo(p1.x! + vx, p1.y! + vy);
            ctx.lineTo(p0.x! + vx, p0.y! + vy);
            ctx.closePath();
            if (fillAlpha > 0) {
              ctx.save();
              ctx.globalAlpha = fillAlpha;
              ctx.fill();
              ctx.restore();
            }
            ctx.stroke();
          } else if (d.tool === 'ellipse' && typeof ctx.ellipse === 'function') {
            const cx = (p0.x! + p1.x!) * 0.5;
            const cy = (p0.y! + p1.y!) * 0.5;
            const dx = p1.x! - p0.x!;
            const dy = p1.y! - p0.y!;
            const rx = Math.max(2, Math.hypot(dx, dy) * 0.5);
            const axisLen = Math.hypot(dx, dy);
            const ry = axisLen > 1e-3 ? Math.max(2, Math.abs((x2 - cx) * (-dy / axisLen) + (y2 - cy) * (dx / axisLen))) : rx * 0.5;
            ctx.beginPath();
            ctx.ellipse(cx, cy, rx, ry, Math.atan2(dy, dx), 0, Math.PI * 2);
            if (fillAlpha > 0) {
              ctx.save();
              ctx.globalAlpha = fillAlpha;
              ctx.fill();
              ctx.restore();
            }
            ctx.stroke();
          } else if (d.tool === 'arc' || d.tool === 'curve') {
            const qx = 2 * x2 - 0.5 * (p0.x! + p1.x!);
            const qy = 2 * y2 - 0.5 * (p0.y! + p1.y!);
            ctx.beginPath();
            ctx.moveTo(p0.x!, p0.y!);
            ctx.quadraticCurveTo(qx, qy, p1.x!, p1.y!);
            if (fillAlpha > 0) {
              ctx.save();
              ctx.globalAlpha = fillAlpha;
              ctx.closePath();
              ctx.fill();
              ctx.restore();
              ctx.beginPath();
              ctx.moveTo(p0.x!, p0.y!);
              ctx.quadraticCurveTo(qx, qy, p1.x!, p1.y!);
            }
            ctx.stroke();
          } else if (d.tool === 'doubleCurve' && d.points.length >= 4) {
            const x3 = toX(d.points[3].timeSec);
            const y3 = toY(d.points[3].price);
            if (x3 !== null && y3 !== null) {
              ctx.beginPath();
              ctx.moveTo(p0.x!, p0.y!);
              ctx.bezierCurveTo(x2, y2, x3, y3, p1.x!, p1.y!);
              ctx.stroke();
            }
          }
        }
      }
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 9b. LINES & CHANNELS + PREDICTION & MEASUREMENT SUITE
    if (isLinesChannelsTool(d.tool) || isPredictionMeasurementTool(d.tool)) {
      const isLogSnap = controller.getPriceScaleState?.().scaleMode === 'logarithmic';
      const fillAlpha = d.showFill === false ? 0 : opacity * (typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.16);
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = color;
      ctx.fillStyle = d.fillColor || color;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle);

      if (d.tool === 'extendedLine' || d.tool === 'infoLine' || d.tool === 'trendAngle') {
        const extL = d.tool === 'extendedLine' ? d.extendLeft !== false : Boolean(d.extendLeft);
        const extR = d.tool === 'extendedLine' ? d.extendRight !== false : Boolean(d.extendRight);
        const seg = clipLineSegmentToRect(p0.x!, p0.y!, p1.x!, p1.y!, extL, extR, plotLeft, plotTop, plotRight, plotBottom);
        if (seg) {
          ctx.beginPath();
          ctx.moveTo(seg.sx, seg.sy);
          ctx.lineTo(seg.ex, seg.ey);
          ctx.stroke();
        }
        if (d.tool === 'trendAngle') {
          const deg = (Math.atan2(-(p1.y! - p0.y!), p1.x! - p0.x!) * 180) / Math.PI;
          ctx.save();
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(p0.x!, p0.y!);
          ctx.lineTo(Math.min(plotRight, p0.x! + 60), p0.y!);
          ctx.stroke();
          ctx.restore();
          ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
          const degTxt = `${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`;
          const pillW = Math.max(44, Math.ceil(ctx.measureText(degTxt).width) + 12);
          const px = Math.max(plotLeft + 4, Math.min(plotRight - pillW - 4, p0.x! + 22));
          const py = Math.max(plotTop + 4, Math.min(plotBottom - 22, p0.y! - 22));
          ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(15,23,42,0.9)';
          drawRoundedRect(ctx, px, py, pillW, 18, 4);
          ctx.fill();
          ctx.fillStyle = color;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(degTxt, px + pillW * 0.5, py + 9.5);
        } else if (d.tool === 'infoLine') {
          const diff = d.points[1].price - d.points[0].price;
          const pct = Math.abs(d.points[0].price) > 1e-9 ? (diff / d.points[0].price) * 100 : 0;
          const txt = `${diff >= 0 ? '+' : ''}${diff.toFixed(pricePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
          ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
          const pillW = Math.max(88, Math.ceil(ctx.measureText(txt).width) + 14);
          const px = Math.max(plotLeft + 4, Math.min(plotRight - pillW - 4, (p0.x! + p1.x!) * 0.5 - pillW * 0.5));
          const py = Math.max(plotTop + 4, Math.min(plotBottom - 22, Math.min(p0.y!, p1.y!) - 24));
          ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(15,23,42,0.9)';
          drawRoundedRect(ctx, px, py, pillW, 18, 4);
          ctx.fill();
          ctx.fillStyle = diff >= 0 ? '#089981' : '#F23645';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(txt, px + pillW * 0.5, py + 9.5);
        }
      } else if (d.tool === 'parallelChannel' && d.points.length >= 3) {
        const baseP = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], 0, false, isLogSnap);
        const oppP = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], 1, false, isLogSnap);
        const midP = computeFibChannelPrices(d.points[0], d.points[1], d.points[2], 0.5, false, isLogSnap);
        if (baseP && oppP) {
          const by0 = toY(baseP.pr0);
          const by1 = toY(baseP.pr1);
          const oy0 = toY(oppP.pr0);
          const oy1 = toY(oppP.pr1);
          if (by0 !== null && by1 !== null && oy0 !== null && oy1 !== null) {
            const bC = clipLineSegmentToRect(p0.x!, by0, p1.x!, by1, Boolean(d.extendLeft), Boolean(d.extendRight), plotLeft, plotTop, plotRight, plotBottom);
            const oC = clipLineSegmentToRect(p0.x!, oy0, p1.x!, oy1, Boolean(d.extendLeft), Boolean(d.extendRight), plotLeft, plotTop, plotRight, plotBottom);
            if (bC && oC) {
              if (fillAlpha > 0) {
                ctx.save();
                ctx.globalAlpha = fillAlpha;
                ctx.beginPath();
                ctx.moveTo(bC.sx, bC.sy);
                ctx.lineTo(bC.ex, bC.ey);
                ctx.lineTo(oC.ex, oC.ey);
                ctx.lineTo(oC.sx, oC.sy);
                ctx.closePath();
                ctx.fill();
                ctx.restore();
              }
              ctx.beginPath();
              ctx.moveTo(bC.sx, bC.sy);
              ctx.lineTo(bC.ex, bC.ey);
              ctx.moveTo(oC.sx, oC.sy);
              ctx.lineTo(oC.ex, oC.ey);
              ctx.stroke();
              if (d.showMiddleLine !== false && midP) {
                const my0 = toY(midP.pr0);
                const my1 = toY(midP.pr1);
                if (my0 !== null && my1 !== null) {
                  const mC = clipLineSegmentToRect(p0.x!, my0, p1.x!, my1, Boolean(d.extendLeft), Boolean(d.extendRight), plotLeft, plotTop, plotRight, plotBottom);
                  if (mC) {
                    ctx.save();
                    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 4]);
                    ctx.beginPath();
                    ctx.moveTo(mC.sx, mC.sy);
                    ctx.lineTo(mC.ex, mC.ey);
                    ctx.stroke();
                    ctx.restore();
                  }
                }
              }
            }
          }
        }
      } else if (d.tool === 'dateAndPriceRange' || d.tool === 'forecast') {
        const rx = Math.min(p0.x!, p1.x!);
        const ry = Math.min(p0.y!, p1.y!);
        const rw = Math.max(4, Math.abs(p1.x! - p0.x!));
        const rh = Math.max(4, Math.abs(p1.y! - p0.y!));
        const out = d.tool === 'forecast' ? evaluateForecastOutcome(candles, d.points[0], d.points[1]) : null;
        const effCol = out ? (out.status === 'success' ? '#089981' : out.status === 'failure' ? '#F23645' : color) : color;
        if (fillAlpha > 0) {
          ctx.save();
          ctx.globalAlpha = fillAlpha;
          ctx.fillStyle = effCol;
          ctx.fillRect(rx, ry, rw, rh);
          ctx.restore();
        }
        ctx.strokeStyle = effCol;
        ctx.strokeRect(rx, ry, rw, rh);
        if (d.tool === 'forecast') {
          ctx.beginPath();
          ctx.moveTo(p0.x!, p0.y!);
          ctx.lineTo(p1.x!, p1.y!);
          ctx.stroke();
        }
        if (d.showStats !== false) {
          const diff = d.points[1].price - d.points[0].price;
          const pct = Math.abs(d.points[0].price) > 1e-9 ? (diff / d.points[0].price) * 100 : 0;
          const badgeTxt = out
            ? `${out.status.toUpperCase()} ${diff >= 0 ? '+' : ''}${pct.toFixed(2)}%`
            : `${diff >= 0 ? '+' : ''}${diff.toFixed(pricePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
          ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
          const bw = Math.max(76, Math.ceil(ctx.measureText(badgeTxt).width) + 14);
          const bx = Math.max(plotLeft + 4, Math.min(plotRight - bw - 4, rx + rw * 0.5 - bw * 0.5));
          const by = Math.max(plotTop + 4, ry - 22);
          ctx.fillStyle = effCol;
          drawRoundedRect(ctx, bx, by, bw, 18, 4);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeTxt, bx + bw * 0.5, by + 9.5);
        }
      } else if (d.tool === 'projection' && d.points.length >= 3) {
        const x2 = toX(d.points[2].timeSec);
        const y2 = toY(d.points[2].price);
        if (x2 !== null && y2 !== null) {
          const r1 = Math.hypot(p1.x! - p0.x!, p1.y! - p0.y!);
          const r2 = Math.hypot(x2 - p0.x!, y2 - p0.y!);
          const a1 = Math.atan2(p1.y! - p0.y!, p1.x! - p0.x!);
          const a2 = Math.atan2(y2 - p0.y!, x2 - p0.x!);
          let da = a2 - a1;
          while (da > Math.PI) da -= Math.PI * 2;
          while (da < -Math.PI) da += Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(p0.x!, p0.y!);
          for (let i = 0; i <= 20; i += 1) {
            const t = i / 20;
            const a = a1 + da * t;
            const r = r1 + (r2 - r1) * t;
            ctx.lineTo(p0.x! + Math.cos(a) * r, p0.y! + Math.sin(a) * r);
          }
          ctx.closePath();
          if (fillAlpha > 0) {
            ctx.save();
            ctx.globalAlpha = fillAlpha;
            ctx.fill();
            ctx.restore();
          }
          ctx.stroke();
        }
      }
      ctx.restore();
      rendered += 1;
      continue;
    }

    // 10. TRENDLINE & RAY (with full extendLeft / extendRight / extendAll parity!)
    let x1 = p0.x!;
    let y1 = p0.y!;
    let x2 = p1.x!;
    let y2 = p1.y!;
    if (Math.abs(p1.x! - p0.x!) > 0.5) {
      const slope = (p1.y! - p0.y!) / (p1.x! - p0.x!);
      if (d.tool === 'ray') {
        const edgeX = p1.x! > p0.x! ? plotRight : plotLeft;
        x2 = edgeX;
        y2 = p0.y! + slope * (edgeX - p0.x!);
        if (d.extendLeft || d.extendAll) {
          const oppEdgeX = p1.x! > p0.x! ? plotLeft : plotRight;
          x1 = oppEdgeX;
          y1 = p0.y! + slope * (oppEdgeX - p0.x!);
        }
      } else {
        const leftPt = p0.x! <= p1.x! ? { x: p0.x!, y: p0.y! } : { x: p1.x!, y: p1.y! };
        const rightPt = p0.x! <= p1.x! ? { x: p1.x!, y: p1.y! } : { x: p0.x!, y: p0.y! };
        x1 = leftPt.x;
        y1 = leftPt.y;
        x2 = rightPt.x;
        y2 = rightPt.y;
        if (d.extendRight || d.extendAll) {
          x2 = plotRight;
          y2 = leftPt.y + slope * (plotRight - leftPt.x);
        }
        if (d.extendLeft || d.extendAll) {
          x1 = plotLeft;
          y1 = leftPt.y + slope * (plotLeft - leftPt.x);
        }
      }
    }

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    setLineStyleDash(ctx, d.lineStyle);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p0.x!, p0.y!, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p1.x!, p1.y!, 3.2, 0, Math.PI * 2);
    ctx.fill();
    if (d.text?.trim() && d.showText !== false) {
      const mx = (p0.x! + p1.x!) / 2;
      const my = (p0.y! + p1.y!) / 2 - 8;
      ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
      ctx.fillStyle = d.textColor || color;
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'center';
      ctx.fillText(d.text.trim(), mx, my);
    }
    ctx.restore();
    rendered += 1;
  }

  ctx.restore();

  // Render right price-axis tags for drawing horizontal lines/rays outside the plot clip
  for (const badge of deferredRightBadges) {
    drawRightAxisPricePill(ctx, {
      y: badge.y,
      plotRight,
      plotTop,
      plotBottom,
      totalWidth,
      color: badge.color,
      priceText: badge.priceText,
      occupiedRightYs,
    });
  }

  // Render bottom time-axis tags for vertical lines outside the plot clip
  for (const badge of deferredBottomBadges) {
    ctx.save();
    ctx.font = '700 9.5px "Inter", "Segoe UI", system-ui, sans-serif';
    const pillW = Math.min(Math.max(66, Math.ceil(ctx.measureText(badge.label).width) + 12), Math.max(72, plotRight - plotLeft - 8));
    const pillH = 18;
    const clampedX = Math.max(plotLeft + 2, Math.min(plotRight - pillW - 2, badge.x - pillW / 2));
    const pillY = Math.max(plotBottom + 1, totalHeight - pillH - 2);
    ctx.fillStyle = badge.color;
    drawRoundedRect(ctx, clampedX, pillY, pillW, pillH, 3);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(badge.label, clampedX + pillW / 2, pillY + pillH / 2 + 0.5);
    ctx.restore();
  }

  return rendered;
}

/**
 * Composites the live chart canvases, Volume Profile overlay, ALL visible chart drawings
 * (crisp direct HiDPI Canvas 2D), Open/Pending/Draft Buy & Sell trading levels (with projected
 * SL/TP P&L), and Price Alerts into a PNG suitable for native Android sharing (even under
 * FLAG_SECURE) or Web sharing.
 */
export async function captureMobileChartWithLevelsSnapshot(
  opts: MobileChartSnapshotOptions,
): Promise<MobileChartSnapshotResult> {
  const {
    chartMainEl,
    chartHostEl,
    controller,
    activeSymbol,
    timeframe,
    latestBar,
    candles = [],
    livePrice,
    barDeltaPct,
    indicatorLabels = [],
    drawings = [],
    openPositions = [],
    pendingOrders = [],
    draftPlan = null,
    alerts = [],
    quotes = {},
    palette,
    nowMs = Date.now(),
  } = opts;

  const hostRect = chartHostEl?.getBoundingClientRect();
  const mainRect = chartMainEl?.getBoundingClientRect();
  const chartW = Math.max(360, Math.round(hostRect?.width || mainRect?.width || 420));
  const chartH = Math.max(260, Math.round(hostRect?.height || mainRect?.height || 520));
  const totalW = chartW;
  const totalH = HEADER_HEIGHT_PX + chartH;

  const dpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.min(Math.max(window.devicePixelRatio, 2), 3)
      : 2;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(totalW * dpr);
  canvas.height = Math.round(totalH * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for chart snapshot.');
  }

  ctx.scale(dpr, dpr);

  // 1. Background fill
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, totalW, totalH);

  // 2. Top Analysis Header Strip (Symbol · TF · Live Price · OHLC · Indicator list · Insiderview brand)
  ctx.fillStyle = palette.surface;
  ctx.fillRect(0, 0, totalW, HEADER_HEIGHT_PX);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, HEADER_HEIGHT_PX - 0.5);
  ctx.lineTo(totalW, HEADER_HEIGHT_PX - 0.5);
  ctx.stroke();

  const precision = activeSymbol.pricePrecision;
  const displayPx = livePrice ?? latestBar?.close ?? null;
  const isUp = barDeltaPct !== null ? barDeltaPct >= 0 : latestBar ? latestBar.close >= latestBar.open : true;
  const pxColor = isUp ? palette.green : palette.red;

  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // Row 1 Left: Symbol + Timeframe pill + Live Price + Δ%
  let cursorX = 12;
  ctx.font = '800 14px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = palette.textStrong;
  ctx.fillText(activeSymbol.symbol, cursorX, 18);
  cursorX += Math.ceil(ctx.measureText(activeSymbol.symbol).width) + 7;

  // Timeframe pill
  ctx.font = '700 10.5px "Inter", "Segoe UI", system-ui, sans-serif';
  const tfText = String(timeframe);
  const tfW = Math.ceil(ctx.measureText(tfText).width) + 12;
  ctx.fillStyle = palette.accent;
  drawRoundedRect(ctx, cursorX, 9.5, tfW, 17, 5);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(tfText, cursorX + 6, 18);
  cursorX += tfW + 8;

  if (displayPx !== null && Number.isFinite(displayPx)) {
    const pxStr = displayPx.toFixed(precision);
    ctx.font = '800 13px "Inter", "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = pxColor;
    ctx.fillText(pxStr, cursorX, 18);
    cursorX += Math.ceil(ctx.measureText(pxStr).width) + 6;
    if (barDeltaPct !== null && Number.isFinite(barDeltaPct)) {
      const deltaStr = `${barDeltaPct >= 0 ? '+' : ''}${barDeltaPct.toFixed(2)}%`;
      ctx.font = '700 10.5px "Inter", "Segoe UI", system-ui, sans-serif';
      ctx.fillText(deltaStr, cursorX, 18);
    }
  }

  // Row 1 Right: INSIDERVIEW Brand + Timestamp
  ctx.textAlign = 'right';
  ctx.font = '800 11px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = palette.accent;
  ctx.fillText('TRADINGICEBERG', totalW - 12, 16);

  ctx.font = '600 9.5px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = palette.muted;
  ctx.fillText(formatSnapshotTimestamp(nowMs), totalW - 12, 37);

  // Row 2 Left: OHLC + Active Indicator Summary
  ctx.textAlign = 'left';
  ctx.font = '600 10px "Inter", "Segoe UI", system-ui, sans-serif';
  const ohlcParts: string[] = [];
  if (latestBar) {
    ohlcParts.push(
      `O ${latestBar.open.toFixed(precision)}  H ${latestBar.high.toFixed(precision)}  L ${latestBar.low.toFixed(precision)}  C ${latestBar.close.toFixed(precision)}`,
    );
  }
  if (indicatorLabels.length > 0) {
    ohlcParts.push(indicatorLabels.slice(0, 3).join(' · '));
  }
  const subLine = ohlcParts.join('   |   ') || activeSymbol.category;
  ctx.fillStyle = palette.muted;
  ctx.fillText(subLine, 12, 38, Math.max(120, totalW - 165));
  ctx.restore();

  const bounds = controller?.getPlotAreaBounds();
  const hasValidPlotBounds = Boolean(bounds && bounds.width > 40 && bounds.height > 40);
  const boundsLeft = hasValidPlotBounds && bounds ? bounds.left : 0;
  const boundsTop = hasValidPlotBounds && bounds ? bounds.top : 0;
  const plotLeft = boundsLeft;
  const plotRight = hasValidPlotBounds && bounds ? bounds.left + bounds.width : Math.max(120, totalW - 64);
  const plotTop = HEADER_HEIGHT_PX + boundsTop;
  const plotBottom = HEADER_HEIGHT_PX + (hasValidPlotBounds && bounds ? bounds.top + bounds.height : chartH - 26);

  // 3. Composite all visible <canvas> elements from the chart stage (tv-engine + Volume Profile + Orderflow)
  const scanRoot = chartMainEl ?? chartHostEl;
  const baseLeft = hostRect?.left ?? mainRect?.left ?? 0;
  const baseTop = hostRect?.top ?? mainRect?.top ?? 0;

  if (scanRoot) {
    const canvases = Array.from(scanRoot.querySelectorAll('canvas'));
    for (const srcCanvas of canvases) {
      if (srcCanvas.width === 0 || srcCanvas.height === 0) continue;
      const r = srcCanvas.getBoundingClientRect();
      const isPlotAligned = srcCanvas.dataset?.plotAligned === 'true';
      let drawX: number;
      let drawY: number;
      let drawW: number;
      let drawH: number;
      if (isPlotAligned && hasValidPlotBounds && bounds) {
        drawX = Math.round(boundsLeft);
        drawY = HEADER_HEIGHT_PX + Math.round(boundsTop);
        drawW = Math.max(1, Math.round(bounds.width));
        drawH = Math.max(1, Math.round(bounds.height));
      } else {
        drawX = r.width > 0 ? r.left - baseLeft : 0;
        drawY = HEADER_HEIGHT_PX + (r.height > 0 ? r.top - baseTop : 0);
        drawW = r.width > 0 ? r.width : chartW;
        drawH = r.height > 0 ? r.height : chartH;
      }
      try {
        ctx.drawImage(srcCanvas, drawX, drawY, drawW, drawH);
      } catch {
        // Ignore cross-origin or empty canvas quirks
      }
    }
  }

  const occupiedLeftYs: number[] = [];
  const occupiedRightYs: number[] = [];

  // 4. Composite ALL Visible User Drawings directly onto HiDPI Canvas 2D
  //    (never relies on unreliable WebView SVG-to-Image rasterization that can silently draw blank!)
  const symbolDrawings = drawings.filter(
    (d) =>
      d.visible !== false &&
      matchesInstrumentDrawing(d.instrumentId, activeSymbol.id, activeSymbol.symbol),
  );
  const drawingsRenderedCount =
    symbolDrawings.length > 0
      ? renderDrawingsOnSnapshotCanvas(
          ctx,
          symbolDrawings,
          controller,
          candles,
          timeframe,
          HEADER_HEIGHT_PX,
          boundsLeft,
          boundsTop,
          plotLeft,
          plotRight,
          plotTop,
          plotBottom,
          totalW,
          totalH,
          precision,
          palette.isLight,
          occupiedLeftYs,
          occupiedRightYs,
        )
      : 0;

  // 5. Composite ALL Trading Buy/Sell Levels (Open Positions Entry/SL/TP with Projected P&L,
  //    Pending Buy/Sell Orders, Draft Order Plan, and Active Price Alerts)
  let tradingLevelsRenderedCount = 0;

  const projectY = (price: number | null | undefined): number | null => {
    if (!controller || typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return null;
    const raw = controller.priceToCoordinate(price);
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
    const y = HEADER_HEIGHT_PX + boundsTop + raw;
    if (y < plotTop - 16 || y > plotBottom + 16) return null;
    return y;
  };

  // 5a. Open Positions (BUY / SELL Entry + SL + TP with projected P&L!)
  for (const pos of openPositions) {
    if (!isSameInstrumentId(pos.instrumentId, activeSymbol.id)) continue;
    const isLong = pos.side === 'LONG';
    const entryY = projectY(pos.entryPrice);
    if (entryY !== null) {
      const liveEval = evaluateMobilePositionLive(pos, {
        activeSymbolId: activeSymbol.id,
        activeLivePrice: displayPx,
        quotes,
        nowMs,
      });
      const pnlStr = formatPaperCurrency(liveEval.netPnl, liveEval.accountCurrency, true);
      drawHorizontalLevelBadge(ctx, {
        y: entryY,
        lineStartX: plotLeft,
        plotLeft,
        plotRight,
        plotTop,
        plotBottom,
        totalWidth: totalW,
        color: isLong ? '#10B981' : '#EF4444',
        label: `${isLong ? 'BUY' : 'SELL'} ${pos.qty} · ${pnlStr}`,
        priceText: pos.entryPrice.toFixed(precision),
        dashed: false,
        lineWidth: 1.5,
        isLight: palette.isLight,
        occupiedLeftYs,
        occupiedRightYs,
      });
      tradingLevelsRenderedCount += 1;
    }

    if (typeof pos.slPrice === 'number' && pos.slPrice > 0) {
      const slY = projectY(pos.slPrice);
      if (slY !== null) {
        const slEval = evaluateMobilePositionLive(pos, {
          activeSymbolId: activeSymbol.id,
          activeLivePrice: displayPx,
          quotes,
          nowMs,
          exitPriceOverride: pos.slPrice,
        });
        const slPnl = formatPaperCurrency(slEval.netPnl, slEval.accountCurrency, true);
        drawHorizontalLevelBadge(ctx, {
          y: slY,
          lineStartX: plotLeft,
          plotLeft,
          plotRight,
          plotTop,
          plotBottom,
          totalWidth: totalW,
          color: slEval.netPnl > 0 ? '#10B981' : '#EF4444',
          label: `SL · ${slPnl}`,
          priceText: pos.slPrice.toFixed(precision),
          dashed: true,
          lineWidth: 1.35,
          isLight: palette.isLight,
          occupiedLeftYs,
          occupiedRightYs,
        });
        tradingLevelsRenderedCount += 1;
      }
    }

    if (typeof pos.tpPrice === 'number' && pos.tpPrice > 0) {
      const tpY = projectY(pos.tpPrice);
      if (tpY !== null) {
        const tpEval = evaluateMobilePositionLive(pos, {
          activeSymbolId: activeSymbol.id,
          activeLivePrice: displayPx,
          quotes,
          nowMs,
          exitPriceOverride: pos.tpPrice,
        });
        const tpPnl = formatPaperCurrency(tpEval.netPnl, tpEval.accountCurrency, true);
        drawHorizontalLevelBadge(ctx, {
          y: tpY,
          lineStartX: plotLeft,
          plotLeft,
          plotRight,
          plotTop,
          plotBottom,
          totalWidth: totalW,
          color: tpEval.netPnl < 0 ? '#EF4444' : '#10B981',
          label: `TP · ${tpPnl}`,
          priceText: pos.tpPrice.toFixed(precision),
          dashed: true,
          lineWidth: 1.35,
          isLight: palette.isLight,
          occupiedLeftYs,
          occupiedRightYs,
        });
        tradingLevelsRenderedCount += 1;
      }
    }
  }

  // 5b. Pending Buy/Sell Orders (Limit / Stop Entry + attached SL & TP)
  for (const ord of pendingOrders) {
    if (!isSameInstrumentId(ord.instrumentId, activeSymbol.id)) continue;
    const ordY = projectY(ord.limitPrice);
    if (ordY !== null) {
      drawHorizontalLevelBadge(ctx, {
        y: ordY,
        lineStartX: plotLeft,
        plotLeft,
        plotRight,
        plotTop,
        plotBottom,
        totalWidth: totalW,
        color: ord.side === 'LONG' ? '#0EA5E9' : '#F97316',
        label: `${ord.orderType.replace(/_/g, ' ')} ${ord.qty}`,
        priceText: ord.limitPrice.toFixed(precision),
        dashed: true,
        lineWidth: 1.35,
        isLight: palette.isLight,
        occupiedLeftYs,
        occupiedRightYs,
      });
      tradingLevelsRenderedCount += 1;
    }
    if (typeof ord.slPrice === 'number' && ord.slPrice > 0) {
      const slY = projectY(ord.slPrice);
      if (slY !== null) {
        drawHorizontalLevelBadge(ctx, {
          y: slY,
          lineStartX: plotLeft,
          plotLeft,
          plotRight,
          plotTop,
          plotBottom,
          totalWidth: totalW,
          color: '#EF4444',
          label: 'ORDER SL',
          priceText: ord.slPrice.toFixed(precision),
          dashed: true,
          isLight: palette.isLight,
          occupiedLeftYs,
          occupiedRightYs,
        });
        tradingLevelsRenderedCount += 1;
      }
    }
    if (typeof ord.tpPrice === 'number' && ord.tpPrice > 0) {
      const tpY = projectY(ord.tpPrice);
      if (tpY !== null) {
        drawHorizontalLevelBadge(ctx, {
          y: tpY,
          lineStartX: plotLeft,
          plotLeft,
          plotRight,
          plotTop,
          plotBottom,
          totalWidth: totalW,
          color: '#10B981',
          label: 'ORDER TP',
          priceText: ord.tpPrice.toFixed(precision),
          dashed: true,
          isLight: palette.isLight,
          occupiedLeftYs,
          occupiedRightYs,
        });
        tradingLevelsRenderedCount += 1;
      }
    }
  }

  // 5c. Draft Buy/Sell Order Plan (Entry + SL + TP with R:R when both exist)
  if (draftPlan && isSameInstrumentId(draftPlan.instrumentId, activeSymbol.id)) {
    const isBuy = draftPlan.side === 'LONG';
    const hasBothSlTp =
      typeof draftPlan.slPrice === 'number' &&
      draftPlan.slPrice > 0 &&
      typeof draftPlan.tpPrice === 'number' &&
      draftPlan.tpPrice > 0;
    const rrTag = hasBothSlTp
      ? ` · ${(Math.abs(draftPlan.tpPrice! - draftPlan.entryPrice) / Math.max(1e-9, Math.abs(draftPlan.entryPrice - draftPlan.slPrice!))).toFixed(2)}R`
      : '';
    const draftY = projectY(draftPlan.entryPrice);
    if (draftY !== null) {
      drawHorizontalLevelBadge(ctx, {
        y: draftY,
        lineStartX: plotLeft,
        plotLeft,
        plotRight,
        plotTop,
        plotBottom,
        totalWidth: totalW,
        color: isBuy ? '#2563EB' : '#EA580C',
        label: `${isBuy ? 'BUY' : 'SELL'} ${draftPlan.orderMode}${rrTag}`,
        priceText: draftPlan.entryPrice.toFixed(precision),
        dashed: true,
        lineWidth: 1.4,
        isLight: palette.isLight,
        occupiedLeftYs,
        occupiedRightYs,
      });
      tradingLevelsRenderedCount += 1;
    }
    const draftSlY = projectY(draftPlan.slPrice);
    if (draftSlY !== null && draftPlan.slPrice !== null) {
      drawHorizontalLevelBadge(ctx, {
        y: draftSlY,
        lineStartX: plotLeft,
        plotLeft,
        plotRight,
        plotTop,
        plotBottom,
        totalWidth: totalW,
        color: '#EF4444',
        label: 'PLAN SL',
        priceText: draftPlan.slPrice.toFixed(precision),
        dashed: true,
        isLight: palette.isLight,
        occupiedLeftYs,
        occupiedRightYs,
      });
      tradingLevelsRenderedCount += 1;
    }
    const draftTpY = projectY(draftPlan.tpPrice);
    if (draftTpY !== null && draftPlan.tpPrice !== null) {
      drawHorizontalLevelBadge(ctx, {
        y: draftTpY,
        lineStartX: plotLeft,
        plotLeft,
        plotRight,
        plotTop,
        plotBottom,
        totalWidth: totalW,
        color: '#10B981',
        label: 'PLAN TP',
        priceText: draftPlan.tpPrice.toFixed(precision),
        dashed: true,
        isLight: palette.isLight,
        occupiedLeftYs,
        occupiedRightYs,
      });
      tradingLevelsRenderedCount += 1;
    }
  }

  // 5d. Active Price Alerts matching active symbol
  for (const al of alerts) {
    if (al.status !== 'ACTIVE' || !isSameInstrumentId(al.instrumentId, activeSymbol.id)) continue;
    const alertPx =
      typeof al.price === 'number' && Number.isFinite(al.price) && al.price > 0
        ? al.price
        : typeof al.targetPrice === 'number' && Number.isFinite(al.targetPrice) && al.targetPrice > 0
          ? al.targetPrice
          : null;
    const alY = projectY(alertPx);
    if (alY !== null && alertPx !== null) {
      const noteText = (al.note || al.message || '').trim();
      drawHorizontalLevelBadge(ctx, {
        y: alY,
        lineStartX: plotLeft,
        plotLeft,
        plotRight,
        plotTop,
        plotBottom,
        totalWidth: totalW,
        color: '#F59E0B',
        label: noteText ? `ALERT · ${noteText.slice(0, 22)}` : 'PRICE ALERT',
        priceText: alertPx.toFixed(precision),
        dashed: true,
        lineWidth: 1.2,
        isLight: palette.isLight,
        occupiedLeftYs,
        occupiedRightYs,
      });
      tradingLevelsRenderedCount += 1;
    }
  }

  const levelsRenderedCount = drawingsRenderedCount + tradingLevelsRenderedCount;

  // 6. Subtle Bottom-Left Insiderview Watermark Pill
  ctx.save();
  const wmText = 'TradingIceberg · Chart Snapshot';
  ctx.font = '700 10px "Inter", "Segoe UI", system-ui, sans-serif';
  const wmW = Math.ceil(ctx.measureText(wmText).width) + 14;
  const wmX = plotLeft + 10;
  const wmY = plotBottom - 26;
  ctx.fillStyle = palette.isLight ? 'rgba(255, 255, 255, 0.78)' : 'rgba(11, 15, 25, 0.72)';
  drawRoundedRect(ctx, wmX, wmY, wmW, 18, 5);
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.fillStyle = palette.muted;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(wmText, wmX + 7, wmY + 9.5);
  ctx.restore();

  const dataUrl = canvas.toDataURL('image/png');
  const fileName = buildChartShareFileName(activeSymbol.symbol, String(timeframe), nowMs);
  const pxCaption = displayPx !== null ? ` @ ${displayPx.toFixed(precision)}` : '';
  const title = `${activeSymbol.symbol} (${timeframe}) Chart`;
  const caption = `${activeSymbol.symbol} (${timeframe})${pxCaption} · Shared from TradingIceberg`;

  return {
    dataUrl,
    width: totalW,
    height: totalH,
    fileName,
    title,
    caption,
    levelsRenderedCount,
    drawingsRenderedCount,
    tradingLevelsRenderedCount,
  };
}
