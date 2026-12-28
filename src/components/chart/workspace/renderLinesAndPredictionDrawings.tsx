/**
 * TradingView-Grade SVG Canvas Renderers for:
 *  Group A — Lines & Channels (5 tools):
 *   - Parallel Channel (`parallelChannel`, 3-pt Log-Scale exact channel + midline + fill)
 *   - Extended Line (`extendedLine`, 2-pt infinite both-direction trendline)
 *   - Info Line (`infoLine`, 2-pt trendline with live ΔPrice, %, Bars, Duration, Angle°, Distance card)
 *   - Trend Angle (`trendAngle`, 2-pt trendline + horizontal reference ray + angular arc + signed degree badge)
 *   - Cross Line (`crossLine`, 1-pt full-viewport intersecting horizontal & vertical lines)
 *
 *  Group B — Prediction & Measurement (4 tools):
 *   - Date & Price Range (`dateAndPriceRange`, 2-pt combined X+Y shaded box + bidirectional arrows + stats/volume)
 *   - Forecast (`forecast`, 2-pt entry -> target cone/box with live SUCCESS / FAILURE / OPEN candle evaluation)
 *   - Bars Pattern (`barsPattern`, 2-click source candle clone + movable 3rd anchor ghost OHLC candles)
 *   - Projection (`projection`, 3-pt radiating sector with curved outer sweep + midline + target stats)
 */

import React from 'react';
import {
  buildBarsPatternClones,
  clipLineSegmentToRect,
  computeFibChannelPrices,
  evaluateForecastOutcome,
  hexToRgba,
} from '../../../chart-engine';
import type { CanonicalCandle } from '../../../types/market';
import { formatPipMovement } from '../../../utils/pip-calculator';
import type { DrawingRenderContext, DrawingRenderFrame, DrawingRenderInput } from './drawingRenderTypes';

function formatDurationCompact(dtSec: number): string {
  const safe = Math.max(0, Math.round(dtSec));
  const days = Math.floor(safe / 86400);
  const hrs = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (days > 0) return hrs > 0 ? `${days}d ${hrs}h` : `${days}d`;
  if (hrs > 0) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  if (mins > 0) return `${mins}m`;
  return `${Math.max(1, secs)}s`;
}

function formatCompactVolume(vol: number): string {
  if (!Number.isFinite(vol) || vol <= 0) return '0';
  if (vol >= 1e9) return `${(vol / 1e9).toFixed(2)}B`;
  if (vol >= 1e6) return `${(vol / 1e6).toFixed(2)}M`;
  if (vol >= 1e3) return `${(vol / 1e3).toFixed(1)}K`;
  return Math.round(vol).toString();
}

function countBarsAndVolume(
  candles: readonly CanonicalCandle[],
  minT: number,
  maxT: number,
): { bars: number; volume: number } {
  let bars = 0;
  let volume = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const sec = Math.floor(c.openTimeMs / 1000);
    if (sec >= minT && sec <= maxT) {
      bars += 1;
      if (typeof c.volume === 'number' && Number.isFinite(c.volume)) {
        volume += c.volume;
      }
    }
  }
  return { bars, volume };
}

function resolveMedianCandleStepSec(candles: readonly CanonicalCandle[]): number {
  if (candles.length < 2) return 900;
  const diffs: number[] = [];
  const start = Math.max(1, candles.length - 24);
  for (let i = start; i < candles.length; i += 1) {
    const d = Math.round((candles[i].openTimeMs - candles[i - 1].openTimeMs) / 1000);
    if (d >= 1) diffs.push(d);
  }
  if (diffs.length === 0) return 900;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length * 0.25)] || 900;
}

function buildArrowHeadPoly(
  from: { x: number; y: number },
  to: { x: number; y: number },
  strokeWidth: number,
): string | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 6) return null;
  const ux = dx / len;
  const uy = dy / len;
  const size = 9 + strokeWidth;
  const spread = 4.5 + strokeWidth * 0.55;
  const bx = to.x - ux * size;
  const by = to.y - uy * size;
  const pAx = bx - uy * spread;
  const pAy = by + ux * spread;
  const pBx = bx + uy * spread;
  const pBy = by - ux * spread;
  return `${to.x.toFixed(1)},${to.y.toFixed(1)} ${pAx.toFixed(1)},${pAy.toFixed(1)} ${pBx.toFixed(1)},${pBy.toFixed(1)}`;
}

export function renderLinesAndPredictionDrawing(
  drawing: DrawingRenderInput,
  isDraft: boolean,
  ctx: DrawingRenderContext,
  frame: DrawingRenderFrame,
): React.ReactNode {
  const {
    controller,
    w,
    h,
    p0,
    defaults,
    strokeWidth,
    opacity,
    strokeColor,
    dash,
    isSelected,
    isHovered,
    showHandles,
    effectiveStrokeW,
    labelFontSize,
    labelFamily,
    labelColor,
    renderOptionalLabel,
    selectHandlers,
    renderHandle,
    groupCursor,
  } = frame;
  const {
    drawingsLocked,
    appTheme,
    candles,
    effectivePrecision,
    activeInstrument,
    selectedSymbol,
    selectedExchange,
  } = ctx;
  const isLightTheme = appTheme === 'light';
  const isLogScale = controller.getPriceScaleState?.().scaleMode === 'logarithmic';
  const groupPointerEvents = drawingsLocked || isDraft ? 'none' : 'all';

  const cardBgDefault = isLightTheme ? 'rgba(255, 255, 255, 0.94)' : 'rgba(22, 27, 38, 0.93)';
  const cardBorderDefault = isLightTheme ? 'rgba(15, 23, 42, 0.16)' : '#343C4E';
  const cardTextPrimary = isLightTheme ? '#0F172A' : '#E2E8F0';
  const cardTextMuted = isLightTheme ? '#475569' : '#94A3B8';

  const pt0 = drawing.points[0];
  if (!pt0) return null;

  // =========================================================================
  // 1. CROSS LINE (1-Point Full-Viewport Horizontal + Vertical Intersection)
  // =========================================================================
  if (drawing.tool === 'crossLine') {
    const rawX = controller.timeToCoordinate(pt0.timeSec);
    const rawY = controller.priceToCoordinate(pt0.price);
    const hasX = rawX !== null && Number.isFinite(rawX) && rawX >= -16 && rawX <= w + 16;
    const hasY = rawY !== null && Number.isFinite(rawY) && rawY >= -16 && rawY <= h + 16;
    if (!hasX && !hasY) return null;
    const cx = hasX ? (rawX as number) : p0.x;
    const cy = hasY ? (rawY as number) : p0.y;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {hasY && (
          <>
            <line x1={0} y1={cy} x2={w} y2={cy} stroke="transparent" strokeWidth={14} />
            <line
              data-testid={`cross-line-h-${drawing.id}`}
              x1={0}
              y1={cy}
              x2={w}
              y2={cy}
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
            />
          </>
        )}
        {hasX && (
          <>
            <line x1={cx} y1={0} x2={cx} y2={h} stroke="transparent" strokeWidth={14} />
            <line
              data-testid={`cross-line-v-${drawing.id}`}
              x1={cx}
              y1={0}
              x2={cx}
              y2={h}
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
            />
          </>
        )}
        {hasX && hasY && (
          <circle
            cx={cx}
            cy={cy}
            r={3.5}
            fill={isLightTheme ? '#FFFFFF' : '#0B0E14'}
            stroke={strokeColor}
            strokeWidth={1.6}
            style={{ pointerEvents: 'none' }}
          />
        )}
        {hasX && hasY && renderOptionalLabel(cx + 8, cy - 8)}
        {showHandles && hasX && hasY && renderHandle({ x: cx, y: cy }, 0)}
      </g>
    );
  }

  const pt1 = drawing.points[1];
  if (!pt1) return null;

  // =========================================================================
  // 8. BARS PATTERN (Rendered BEFORE strict p1 guard so off-screen source never hides visible projection!)
  // =========================================================================
  if (drawing.tool === 'barsPattern') {
    const p0Raw = controller.pointToCoordinate(pt0.timeSec, pt0.price);
    const p1Raw = controller.pointToCoordinate(pt1.timeSec, pt1.price);
    const hasSrcCoords =
      Boolean(p0Raw && Number.isFinite(p0Raw.x) && Number.isFinite(p0Raw.y)) &&
      Boolean(p1Raw && Number.isFinite(p1Raw.x) && Number.isFinite(p1Raw.y));
    const srcMinX = hasSrcCoords ? Math.min(p0Raw!.x, p1Raw!.x) : 0;
    const srcMaxX = hasSrcCoords ? Math.max(p0Raw!.x, p1Raw!.x) : 0;
    const srcMinY = hasSrcCoords ? Math.min(p0Raw!.y, p1Raw!.y) : 0;
    const srcMaxY = hasSrcCoords ? Math.max(p0Raw!.y, p1Raw!.y) : 0;

    // Draft Stage (selecting source candle window)
    if (isDraft && drawing.points.length < 3) {
      if (!hasSrcCoords) return null;
      const minT = Math.min(pt0.timeSec, pt1.timeSec);
      const maxT = Math.max(pt0.timeSec, pt1.timeSec);
      const { bars } = countBarsAndVolume(candles, minT, maxT);
      return (
        <g key={drawing.id} data-testid={`drawing-shape-${drawing.id}`} style={{ pointerEvents: 'none' }}>
          <rect
            x={srcMinX}
            y={srcMinY}
            width={Math.max(4, srcMaxX - srcMinX)}
            height={Math.max(4, srcMaxY - srcMinY)}
            fill={hexToRgba(drawing.color, 0.14)}
            stroke={strokeColor}
            strokeWidth={1.4}
            strokeDasharray="4 3"
          />
          <rect
            x={Math.max(4, srcMinX)}
            y={Math.max(4, srcMinY - 22)}
            width={96}
            height={18}
            rx={4}
            fill={cardBgDefault}
            stroke={strokeColor}
            strokeWidth={1}
          />
          <text
            x={Math.max(4, srcMinX) + 48}
            y={Math.max(4, srcMinY - 22) + 9.5}
            fill={cardTextPrimary}
            fontSize={10}
            fontWeight={600}
            fontFamily="var(--font-ui)"
            textAnchor="middle"
            dominantBaseline="central"
          >
            {`Clone: ${bars} bars`}
          </text>
          {renderHandle(p0Raw!, 0)}
          {renderHandle(p1Raw!, 1)}
        </g>
      );
    }

    const pt2 = drawing.points[2] ?? pt1;
    const p2 = controller.pointToCoordinate(pt2.timeSec, pt2.price) ?? p1Raw;
    if (!p2 || !Number.isFinite(p2.x) || !Number.isFinite(p2.y)) return null;
    const clones = buildBarsPatternClones(candles, pt0, pt1, pt2, isLogScale);
    const stepSec = resolveMedianCandleStepSec(candles);

    const rawXs = clones.map((b) => controller.timeToCoordinate(b.timeSec));
    const stepSamples: number[] = [];
    for (let i = 1; i < rawXs.length; i += 1) {
      const a = rawXs[i - 1];
      const b = rawXs[i];
      if (a !== null && b !== null && Number.isFinite(a) && Number.isFinite(b) && b - a > 0.5) {
        stepSamples.push(b - a);
      }
    }
    let barStepPx = 8;
    if (stepSamples.length > 0) {
      stepSamples.sort((a, b) => a - b);
      barStepPx = stepSamples[Math.floor(stepSamples.length * 0.5)];
    } else if (hasSrcCoords && clones.length > 1 && Math.abs(p1Raw!.x - p0Raw!.x) > 4) {
      barStepPx = Math.max(3, Math.abs(p1Raw!.x - p0Raw!.x) / Math.max(1, clones.length - 1));
    }
    const bodyW = Math.max(3, Math.min(14, barStepPx * 0.68));
    const baseCloneT = clones.length > 0 ? clones[0].timeSec : pt2.timeSec;

    const projectedBars: Array<{
      x: number;
      yO: number;
      yH: number;
      yL: number;
      yC: number;
      isBullish: boolean;
    }> = [];
    let projMinX = Infinity;
    let projMaxX = -Infinity;
    let projMinY = Infinity;
    let projMaxY = -Infinity;

    for (let i = 0; i < clones.length; i += 1) {
      const b = clones[i];
      const xRaw = rawXs[i];
      const x =
        xRaw !== null && Number.isFinite(xRaw)
          ? xRaw
          : p2.x + ((b.timeSec - baseCloneT) / Math.max(1, stepSec)) * barStepPx;
      const yO = controller.priceToCoordinate(b.open);
      const yH = controller.priceToCoordinate(b.high);
      const yL = controller.priceToCoordinate(b.low);
      const yC = controller.priceToCoordinate(b.close);
      if (
        !Number.isFinite(x) ||
        yO === null ||
        yH === null ||
        yL === null ||
        yC === null ||
        !Number.isFinite(yO) ||
        !Number.isFinite(yH) ||
        !Number.isFinite(yL) ||
        !Number.isFinite(yC)
      ) {
        continue;
      }
      if (x < -30 || x > w + 30) continue;
      projectedBars.push({ x, yO, yH, yL, yC, isBullish: b.isBullish });
      if (x < projMinX) projMinX = x;
      if (x > projMaxX) projMaxX = x;
      const top = Math.min(yH, yO, yC, yL);
      const bot = Math.max(yH, yO, yC, yL);
      if (top < projMinY) projMinY = top;
      if (bot > projMaxY) projMaxY = bot;
    }

    const bullFill = hexToRgba(drawing.targetFillColor ?? '#089981', Math.min(0.85, Math.max(0.25, opacity * 0.65)));
    const bullStroke = hexToRgba(drawing.targetFillColor ?? '#089981', Math.min(1, opacity));
    const bearFill = hexToRgba(drawing.stopFillColor ?? '#F23645', Math.min(0.85, Math.max(0.25, opacity * 0.65)));
    const bearStroke = hexToRgba(drawing.stopFillColor ?? '#F23645', Math.min(1, opacity));
    const showSourceBox = hasSrcCoords && (isSelected || isHovered || isDraft);

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        data-cloned-bars={projectedBars.length}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {showSourceBox && (
          <>
            <rect
              data-testid={`bars-pattern-source-${drawing.id}`}
              x={srcMinX}
              y={srcMinY}
              width={Math.max(4, srcMaxX - srcMinX)}
              height={Math.max(4, srcMaxY - srcMinY)}
              fill={hexToRgba(drawing.color, 0.08)}
              stroke={hexToRgba(drawing.color, 0.65)}
              strokeWidth={1.1}
              strokeDasharray="4 3"
            />
            <line
              x1={srcMaxX}
              y1={(srcMinY + srcMaxY) * 0.5}
              x2={p2.x}
              y2={p2.y}
              stroke={hexToRgba(drawing.color, 0.45)}
              strokeWidth={1}
              strokeDasharray="3 3"
              style={{ pointerEvents: 'none' }}
            />
          </>
        )}

        {projectedBars.length > 0 && Number.isFinite(projMinX) && Number.isFinite(projMinY) && (
          <rect
            x={projMinX - bodyW}
            y={projMinY - 6}
            width={Math.max(24, projMaxX - projMinX + bodyW * 2)}
            height={Math.max(24, projMaxY - projMinY + 12)}
            fill={drawing.showFill ? hexToRgba(drawing.fillColor ?? drawing.color, drawing.fillOpacity ?? 0.08) : 'rgba(0, 0, 0, 0.001)'}
            stroke={isSelected ? hexToRgba(drawing.color, 0.55) : 'none'}
            strokeWidth={1}
            strokeDasharray="3 3"
          />
        )}

        {projectedBars.map((bar, idx) => {
          const topBody = Math.min(bar.yO, bar.yC);
          const bodyH = Math.max(1.5, Math.abs(bar.yC - bar.yO));
          const colFill = bar.isBullish ? bullFill : bearFill;
          const colStroke = bar.isBullish ? bullStroke : bearStroke;
          return (
            <g key={`bp-bar-${idx}`} data-testid={`bars-pattern-bar-${drawing.id}-${idx}`}>
              <line
                x1={bar.x}
                y1={bar.yH}
                x2={bar.x}
                y2={bar.yL}
                stroke={colStroke}
                strokeWidth={Math.max(1, strokeWidth * 0.7)}
              />
              <rect
                x={bar.x - bodyW * 0.5}
                y={topBody}
                width={bodyW}
                height={bodyH}
                fill={colFill}
                stroke={colStroke}
                strokeWidth={1}
              />
            </g>
          );
        })}

        {renderOptionalLabel(p2.x + 8, p2.y - 10)}
        {showHandles && hasSrcCoords && renderHandle(p0Raw!, 0)}
        {showHandles && hasSrcCoords && renderHandle(p1Raw!, 1)}
        {showHandles && renderHandle(p2, 2)}
      </g>
    );
  }

  const p1 = controller.pointToCoordinate(pt1.timeSec, pt1.price);
  if (!p1 || !Number.isFinite(p1.x) || !Number.isFinite(p1.y)) return null;

  // =========================================================================
  // 2. EXTENDED LINE (2-Point Infinite Both-Direction Trendline)
  // =========================================================================
  if (drawing.tool === 'extendedLine') {
    const extL = drawing.extendLeft ?? defaults.extendLeft ?? true;
    const extR = drawing.extendRight ?? defaults.extendRight ?? true;
    const clipped = clipLineSegmentToRect(
      p0.x,
      p0.y,
      p1.x,
      p1.y,
      extL,
      extR,
      -12,
      -12,
      w + 12,
      h + 12,
    );
    if (!clipped) return null;
    const arrowStartPoly =
      (drawing.arrowStart ?? defaults.arrowStart) && !extL
        ? buildArrowHeadPoly(p1, p0, strokeWidth)
        : null;
    const arrowEndPoly =
      (drawing.arrowEnd ?? defaults.arrowEnd) && !extR
        ? buildArrowHeadPoly(p0, p1, strokeWidth)
        : null;
    const midX = (clipped.sx + clipped.ex) * 0.5;
    const midY = (clipped.sy + clipped.ey) * 0.5;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <line
          x1={clipped.sx}
          y1={clipped.sy}
          x2={clipped.ex}
          y2={clipped.ey}
          stroke="transparent"
          strokeWidth={14}
        />
        <line
          data-testid={`extended-line-seg-${drawing.id}`}
          x1={clipped.sx}
          y1={clipped.sy}
          x2={clipped.ex}
          y2={clipped.ey}
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
        />
        {arrowStartPoly && <polygon points={arrowStartPoly} fill={strokeColor} />}
        {arrowEndPoly && <polygon points={arrowEndPoly} fill={strokeColor} />}
        {renderOptionalLabel(midX, midY)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 3. INFO LINE (2-Point Trendline + Live ΔPrice / % / Bars / Angle / Distance Card)
  // =========================================================================
  if (drawing.tool === 'infoLine') {
    const extL = drawing.extendLeft ?? defaults.extendLeft ?? false;
    const extR = drawing.extendRight ?? defaults.extendRight ?? false;
    const clipped = clipLineSegmentToRect(
      p0.x,
      p0.y,
      p1.x,
      p1.y,
      extL,
      extR,
      -12,
      -12,
      w + 12,
      h + 12,
    );
    if (!clipped) return null;

    const arrowStartPoly =
      (drawing.arrowStart ?? defaults.arrowStart) ? buildArrowHeadPoly(p1, p0, strokeWidth) : null;
    const arrowEndPoly =
      (drawing.arrowEnd ?? defaults.arrowEnd) ? buildArrowHeadPoly(p0, p1, strokeWidth) : null;

    const diff = pt1.price - pt0.price;
    const pct = Math.abs(pt0.price) > 1e-9 ? (diff / pt0.price) * 100 : 0;
    const minT = Math.min(pt0.timeSec, pt1.timeSec);
    const maxT = Math.max(pt0.timeSec, pt1.timeSec);
    const { bars } = countBarsAndVolume(candles, minT, maxT);
    const durationStr = formatDurationCompact(maxT - minT);
    const pxDist = Math.round(Math.hypot(p1.x - p0.x, p1.y - p0.y));
    const angleDeg = (Math.atan2(-(p1.y - p0.y), p1.x - p0.x) * 180) / Math.PI;
    const pipInfo = formatPipMovement(
      diff,
      activeInstrument,
      selectedSymbol,
      selectedExchange,
      drawing.instrumentId,
    );

    const line1 = pipInfo.isExness
      ? `${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pipInfo.pipsStr}) (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`
      : `${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
    const line2 = `${bars} bars (${durationStr}) · ${angleDeg >= 0 ? '+' : ''}${angleDeg.toFixed(1)}° · ${pxDist}px`;

    const showStatsCard = drawing.showStats ?? defaults.showStats ?? true;
    const cardW = Math.max(182, Math.ceil(Math.max(line1.length, line2.length) * 6.6 + 20));
    const cardH = 38;
    const anchorX = Math.max(0, Math.min(w, (p0.x + p1.x) * 0.5));
    const anchorY = Math.max(0, Math.min(h, Math.min(p0.y, p1.y) - cardH - 10));
    const cardX = Math.max(6, Math.min(Math.max(6, w - cardW - 6), anchorX - cardW * 0.5));
    const cardY = Math.max(6, Math.min(Math.max(6, h - cardH - 6), anchorY));

    const useCustomBg = drawing.showTextBg ?? defaults.showTextBg ?? true;
    const cardFill = useCustomBg
      ? drawing.textBgColor
        ? hexToRgba(drawing.textBgColor, drawing.textBgOpacity ?? defaults.textBgOpacity ?? 0.92)
        : cardBgDefault
      : 'transparent';

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <line
          x1={clipped.sx}
          y1={clipped.sy}
          x2={clipped.ex}
          y2={clipped.ey}
          stroke="transparent"
          strokeWidth={14}
        />
        <line
          x1={clipped.sx}
          y1={clipped.sy}
          x2={clipped.ex}
          y2={clipped.ey}
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
        />
        {arrowStartPoly && <polygon points={arrowStartPoly} fill={strokeColor} />}
        {arrowEndPoly && <polygon points={arrowEndPoly} fill={strokeColor} />}

        {showStatsCard && (
          <g data-testid={`info-line-card-${drawing.id}`} style={{ pointerEvents: 'none' }}>
            <rect
              x={cardX}
              y={cardY}
              width={cardW}
              height={cardH}
              rx={5}
              fill={cardFill}
              stroke={useCustomBg ? cardBorderDefault : 'none'}
              strokeWidth={1}
            />
            <text
              x={cardX + 9}
              y={cardY + 15}
              fill={diff >= 0 ? '#089981' : '#F23645'}
              fontSize={11}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {line1}
            </text>
            <text
              x={cardX + 9}
              y={cardY + 30}
              fill={drawing.textColor ? labelColor : cardTextMuted}
              fontSize={10.2}
              fontFamily="var(--font-ui)"
            >
              {line2}
            </text>
          </g>
        )}

        {renderOptionalLabel((clipped.sx + clipped.ex) * 0.5, (clipped.sy + clipped.ey) * 0.5 + 14)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 4. TREND ANGLE (2-Point Trendline + Horizontal Reference Ray + Angle Arc + °)
  // =========================================================================
  if (drawing.tool === 'trendAngle') {
    const extL = drawing.extendLeft ?? defaults.extendLeft ?? false;
    const extR = drawing.extendRight ?? defaults.extendRight ?? false;
    const clipped = clipLineSegmentToRect(
      p0.x,
      p0.y,
      p1.x,
      p1.y,
      extL,
      extR,
      -12,
      -12,
      w + 12,
      h + 12,
    );
    if (!clipped) return null;

    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const dist = Math.hypot(dx, dy);
    const refLen = Math.max(44, Math.min(96, dist * 0.65));
    const arcR = Math.max(20, Math.min(42, dist * 0.38));
    // Screen angle: positive upwards (CCW in standard Cartesian, CW-negative in SVG Y-down)
    const rawRad = Math.atan2(-dy, dx);
    const deg = (rawRad * 180) / Math.PI;
    const degLabel = `${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`;

    // Build smooth arc path from 0 deg (horizontal right ray) to rawRad
    const steps = 18;
    let arcPathD = '';
    let sectorPathD = '';
    if (dist >= 8) {
      const pts: string[] = [];
      for (let i = 0; i <= steps; i += 1) {
        const a = (rawRad * i) / steps;
        const ax = p0.x + Math.cos(a) * arcR;
        const ay = p0.y - Math.sin(a) * arcR;
        pts.push(`${ax.toFixed(1)} ${ay.toFixed(1)}`);
      }
      arcPathD = `M ${pts[0]} L ${pts.slice(1).join(' L ')}`;
      sectorPathD = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} L ${pts[0]} L ${pts.slice(1).join(' L ')} Z`;
    }

    const midAngle = rawRad * 0.5;
    const badgeR = arcR + 24;
    const rawBadgeX = p0.x + Math.cos(midAngle) * badgeR;
    const rawBadgeY = p0.y - Math.sin(midAngle) * badgeR;
    const badgeW = Math.max(48, Math.ceil(degLabel.length * 7 + 12));
    const badgeH = 20;
    const badgeX = Math.max(4, Math.min(Math.max(4, w - badgeW - 4), rawBadgeX - badgeW * 0.5));
    const badgeY = Math.max(4, Math.min(Math.max(4, h - badgeH - 4), rawBadgeY - badgeH * 0.5));
    const showAngleStats = drawing.showStats ?? defaults.showStats ?? true;

    const arrowStartPoly =
      (drawing.arrowStart ?? defaults.arrowStart) ? buildArrowHeadPoly(p1, p0, strokeWidth) : null;
    const arrowEndPoly =
      (drawing.arrowEnd ?? defaults.arrowEnd) ? buildArrowHeadPoly(p0, p1, strokeWidth) : null;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {/* Translucent angle wedge & dashed horizontal baseline */}
        {sectorPathD && (
          <path
            d={sectorPathD}
            fill={hexToRgba(drawing.color, 0.14)}
            stroke="none"
            style={{ pointerEvents: 'none' }}
          />
        )}
        <line
          x1={p0.x}
          y1={p0.y}
          x2={p0.x + refLen}
          y2={p0.y}
          stroke={hexToRgba(drawing.color, 0.72)}
          strokeWidth={1.2}
          strokeDasharray="3 3"
          style={{ pointerEvents: 'none' }}
        />
        {arcPathD && (
          <path
            data-testid={`trend-angle-arc-${drawing.id}`}
            d={arcPathD}
            fill="none"
            stroke={strokeColor}
            strokeWidth={1.3}
            style={{ pointerEvents: 'none' }}
          />
        )}

        {/* Main trendline */}
        <line
          x1={clipped.sx}
          y1={clipped.sy}
          x2={clipped.ex}
          y2={clipped.ey}
          stroke="transparent"
          strokeWidth={14}
        />
        <line
          x1={clipped.sx}
          y1={clipped.sy}
          x2={clipped.ex}
          y2={clipped.ey}
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
        />
        {arrowStartPoly && <polygon points={arrowStartPoly} fill={strokeColor} />}
        {arrowEndPoly && <polygon points={arrowEndPoly} fill={strokeColor} />}

        {/* Live degree pill */}
        {showAngleStats && (
          <g data-testid={`trend-angle-badge-${drawing.id}`} style={{ pointerEvents: 'none' }}>
            <rect
              x={badgeX}
              y={badgeY}
              width={badgeW}
              height={badgeH}
              rx={4}
              fill={cardBgDefault}
              stroke={hexToRgba(drawing.color, 0.55)}
              strokeWidth={1}
            />
            <text
              x={badgeX + badgeW * 0.5}
              y={badgeY + badgeH * 0.5}
              fill={cardTextPrimary}
              fontSize={10.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
              textAnchor="middle"
              dominantBaseline="central"
            >
              {degLabel}
            </text>
          </g>
        )}

        {renderOptionalLabel((clipped.sx + clipped.ex) * 0.5, (clipped.sy + clipped.ey) * 0.5 - 8)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 5. PARALLEL CHANNEL (3-Point: A -> B Baseline + C Offset, Log-Scale Exact)
  // =========================================================================
  if (drawing.tool === 'parallelChannel') {
    const pt2 = drawing.points[2];
    const p2 = pt2 ? controller.pointToCoordinate(pt2.timeSec, pt2.price) : null;

    // Draft Stage 1 (only 2 points so far): dashed baseline preview
    if (!pt2 || !p2) {
      return (
        <g key={drawing.id} data-testid={`drawing-shape-${drawing.id}`} style={{ pointerEvents: 'none' }}>
          <line
            x1={p0.x}
            y1={p0.y}
            x2={p1.x}
            y2={p1.y}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray="4 4"
          />
          {renderHandle(p0, 0)}
          {renderHandle(p1, 1)}
        </g>
      );
    }

    const extL = drawing.extendLeft ?? defaults.extendLeft ?? false;
    const extR = drawing.extendRight ?? defaults.extendRight ?? false;
    const showMid = drawing.showMiddleLine ?? defaults.showMiddleLine ?? true;
    const showChannelFill = drawing.showFill ?? defaults.showFill ?? true;
    const fillRgba = hexToRgba(
      drawing.fillColor ?? defaults.fillColor ?? drawing.color,
      drawing.fillOpacity ?? defaults.fillOpacity ?? 0.14,
    );

    const basePrices = computeFibChannelPrices(pt0, pt1, pt2, 0, false, isLogScale);
    const midPrices = computeFibChannelPrices(pt0, pt1, pt2, 0.5, false, isLogScale);
    const oppPrices = computeFibChannelPrices(pt0, pt1, pt2, 1, false, isLogScale);
    if (!basePrices || !oppPrices) return null;

    const baseY0 = controller.priceToCoordinate(basePrices.pr0);
    const baseY1 = controller.priceToCoordinate(basePrices.pr1);
    const oppY0 = controller.priceToCoordinate(oppPrices.pr0);
    const oppY1 = controller.priceToCoordinate(oppPrices.pr1);
    if (
      baseY0 === null ||
      baseY1 === null ||
      oppY0 === null ||
      oppY1 === null ||
      !Number.isFinite(baseY0) ||
      !Number.isFinite(baseY1) ||
      !Number.isFinite(oppY0) ||
      !Number.isFinite(oppY1)
    ) {
      return null;
    }

    const pad = 12;
    const baseClip = clipLineSegmentToRect(p0.x, baseY0, p1.x, baseY1, extL, extR, -pad, -pad, w + pad, h + pad);
    const oppClip = clipLineSegmentToRect(p0.x, oppY0, p1.x, oppY1, extL, extR, -pad, -pad, w + pad, h + pad);
    if (!baseClip && !oppClip) return null;

    let midClip: { sx: number; sy: number; ex: number; ey: number } | null = null;
    if (showMid && midPrices) {
      const mY0 = controller.priceToCoordinate(midPrices.pr0);
      const mY1 = controller.priceToCoordinate(midPrices.pr1);
      if (mY0 !== null && mY1 !== null && Number.isFinite(mY0) && Number.isFinite(mY1)) {
        midClip = clipLineSegmentToRect(p0.x, mY0, p1.x, mY1, extL, extR, -pad, -pad, w + pad, h + pad);
      }
    }

    const polyPoints =
      baseClip && oppClip
        ? `${baseClip.sx.toFixed(1)},${baseClip.sy.toFixed(1)} ${baseClip.ex.toFixed(1)},${baseClip.ey.toFixed(1)} ${oppClip.ex.toFixed(1)},${oppClip.ey.toFixed(1)} ${oppClip.sx.toFixed(1)},${oppClip.sy.toFixed(1)}`
        : null;

    const labelAnchorX = baseClip
      ? (baseClip.sx + baseClip.ex) * 0.5
      : oppClip
        ? (oppClip.sx + oppClip.ex) * 0.5
        : p0.x;
    const labelAnchorY =
      baseClip && oppClip
        ? ((baseClip.sy + baseClip.ey) * 0.5 + (oppClip.sy + oppClip.ey) * 0.5) * 0.5
        : p0.y;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {polyPoints && (
          <polygon
            data-testid={`parallel-channel-fill-${drawing.id}`}
            points={polyPoints}
            fill={showChannelFill ? fillRgba : 'rgba(0, 0, 0, 0.001)'}
            stroke="none"
          />
        )}
        {baseClip && (
          <>
            <line x1={baseClip.sx} y1={baseClip.sy} x2={baseClip.ex} y2={baseClip.ey} stroke="transparent" strokeWidth={12} />
            <line
              data-testid={`parallel-channel-base-${drawing.id}`}
              x1={baseClip.sx}
              y1={baseClip.sy}
              x2={baseClip.ex}
              y2={baseClip.ey}
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
            />
          </>
        )}
        {oppClip && (
          <>
            <line x1={oppClip.sx} y1={oppClip.sy} x2={oppClip.ex} y2={oppClip.ey} stroke="transparent" strokeWidth={12} />
            <line
              data-testid={`parallel-channel-opp-${drawing.id}`}
              x1={oppClip.sx}
              y1={oppClip.sy}
              x2={oppClip.ex}
              y2={oppClip.ey}
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
            />
          </>
        )}
        {midClip && (
          <line
            data-testid={`parallel-channel-mid-${drawing.id}`}
            x1={midClip.sx}
            y1={midClip.sy}
            x2={midClip.ex}
            y2={midClip.ey}
            stroke={hexToRgba(drawing.color, Math.min(1, opacity * 0.85))}
            strokeWidth={Math.max(1, effectiveStrokeW * 0.78)}
            strokeDasharray="5 4"
            style={{ pointerEvents: 'none' }}
          />
        )}
        {renderOptionalLabel(labelAnchorX, labelAnchorY)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
        {showHandles && renderHandle(p2, 2)}
      </g>
    );
  }

  // =========================================================================
  // 6. DATE & PRICE RANGE (2-Point Combined X + Y Measurement Box + Volume)
  // =========================================================================
  if (drawing.tool === 'dateAndPriceRange') {
    const minX = Math.min(p0.x, p1.x);
    const maxX = Math.max(p0.x, p1.x);
    const minY = Math.min(p0.y, p1.y);
    const maxY = Math.max(p0.y, p1.y);
    if (maxX < -60 || minX > w + 60 || maxY < -60 || minY > h + 60) return null;

    const rectW = Math.max(4, maxX - minX);
    const rectH = Math.max(4, maxY - minY);
    const midX = minX + rectW * 0.5;
    const midY = minY + rectH * 0.5;

    const diff = pt1.price - pt0.price;
    const pct = Math.abs(pt0.price) > 1e-9 ? (diff / pt0.price) * 100 : 0;
    const minT = Math.min(pt0.timeSec, pt1.timeSec);
    const maxT = Math.max(pt0.timeSec, pt1.timeSec);
    const { bars, volume } = countBarsAndVolume(candles, minT, maxT);
    const durationStr = formatDurationCompact(maxT - minT);

    const pipInfo = formatPipMovement(
      diff,
      activeInstrument,
      selectedSymbol,
      selectedExchange,
      drawing.instrumentId,
    );
    const line1 = pipInfo.isExness
      ? `${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pipInfo.pipsStr}) (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`
      : `${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
    const line2 = `${bars} bars, ${durationStr}${volume > 0 ? ` · Vol ${formatCompactVolume(volume)}` : ''}`;

    const showBoxFill = drawing.showFill ?? defaults.showFill ?? true;
    const fillRgba = showBoxFill
      ? hexToRgba(drawing.fillColor ?? defaults.fillColor ?? drawing.color, drawing.fillOpacity ?? defaults.fillOpacity ?? 0.16)
      : 'rgba(0, 0, 0, 0.001)';

    const showPill = drawing.showStats ?? defaults.showStats ?? true;
    const pillShowBg = drawing.showTextBg ?? defaults.showTextBg ?? true;
    const pillBg = pillShowBg
      ? hexToRgba(
          drawing.textBgColor ?? defaults.textBgColor ?? drawing.color,
          drawing.textBgOpacity ?? defaults.textBgOpacity ?? 0.92,
        )
      : 'transparent';
    const pillW = Math.max(166, Math.ceil(Math.max(line1.length, line2.length) * 6.7 + 20));
    const pillH = 38;
    const rawPillY = p1.y >= p0.y ? maxY + 8 : minY - pillH - 8;
    const pillX = Math.max(6, Math.min(Math.max(6, w - pillW - 6), midX - pillW * 0.5));
    const pillY = Math.max(6, Math.min(Math.max(6, h - pillH - 6), rawPillY));

    const goingRight = p1.x >= p0.x;
    const hTipX = goingRight ? maxX : minX;
    const hBaseX = goingRight ? hTipX - 7 : hTipX + 7;
    const hArrowPoly = `${hTipX},${midY} ${hBaseX},${midY - 4.5} ${hBaseX},${midY + 4.5}`;

    const goingDown = p1.y >= p0.y;
    const vTipY = goingDown ? maxY : minY;
    const vBaseY = goingDown ? vTipY - 7 : vTipY + 7;
    const vArrowPoly = `${midX},${vTipY} ${midX - 4.5},${vBaseY} ${midX + 4.5},${vBaseY}`;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <rect
          data-testid={`date-price-range-box-${drawing.id}`}
          x={minX}
          y={minY}
          width={rectW}
          height={rectH}
          fill={fillRgba}
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
        />
        {rectW > 10 && (
          <>
            <line x1={minX} y1={midY} x2={maxX} y2={midY} stroke={strokeColor} strokeWidth={1.3} />
            <polygon points={hArrowPoly} fill={strokeColor} />
          </>
        )}
        {rectH > 10 && (
          <>
            <line x1={midX} y1={minY} x2={midX} y2={maxY} stroke={strokeColor} strokeWidth={1.3} />
            <polygon points={vArrowPoly} fill={strokeColor} />
          </>
        )}

        {showPill && (
          <g data-testid={`date-price-range-pill-${drawing.id}`} style={{ pointerEvents: 'none' }}>
            <rect
              x={pillX}
              y={pillY}
              width={pillW}
              height={pillH}
              rx={5}
              fill={pillBg}
              stroke={pillShowBg ? 'rgba(255,255,255,0.14)' : strokeColor}
              strokeWidth={1}
            />
            <text
              x={pillX + pillW * 0.5}
              y={pillY + 15}
              fill={drawing.textColor ?? '#FFFFFF'}
              fontSize={11}
              fontWeight={600}
              fontFamily="var(--font-ui)"
              textAnchor="middle"
            >
              {line1}
            </text>
            <text
              x={pillX + pillW * 0.5}
              y={pillY + 30}
              fill={drawing.textColor ?? '#E2E8F0'}
              fontSize={10.2}
              fontFamily="var(--font-ui)"
              textAnchor="middle"
            >
              {line2}
            </text>
          </g>
        )}

        {drawing.showPriceLabel && (
          <>
            <text x={minX + 4} y={p0.y - 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)">
              {pt0.price.toFixed(effectivePrecision)}
            </text>
            <text x={maxX - 4} y={p1.y - 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)" textAnchor="end">
              {pt1.price.toFixed(effectivePrecision)}
            </text>
          </>
        )}

        {renderOptionalLabel(midX, midY)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 7. FORECAST (2-Point Entry -> Target Projection with Live Candle Evaluation)
  // =========================================================================
  if (drawing.tool === 'forecast') {
    const minX = Math.min(p0.x, p1.x);
    const maxX = Math.max(p0.x, p1.x);
    const minY = Math.min(p0.y, p1.y);
    const maxY = Math.max(p0.y, p1.y);
    if (maxX < -80 || minX > w + 80 || maxY < -80 || minY > h + 80) return null;

    const outcome = evaluateForecastOutcome(candles, pt0, pt1);
    const statusHex =
      outcome.status === 'success'
        ? '#089981'
        : outcome.status === 'failure'
          ? '#F23645'
          : drawing.color || '#2962FF';
    const statusLabel =
      outcome.status === 'success'
        ? 'SUCCESS'
        : outcome.status === 'failure'
          ? 'FAILURE'
          : 'OPEN';

    const showForecastFill = drawing.showFill ?? defaults.showFill ?? true;
    const fillHex = outcome.status === 'open' ? (drawing.fillColor ?? statusHex) : statusHex;
    const fillRgba = showForecastFill
      ? hexToRgba(fillHex, drawing.fillOpacity ?? defaults.fillOpacity ?? 0.16)
      : 'rgba(0, 0, 0, 0.001)';
    const effLineColor = hexToRgba(statusHex, opacity);
    const arrowHead = buildArrowHeadPoly(p0, p1, strokeWidth);

    const rectW = Math.max(4, maxX - minX);
    const rectH = Math.max(4, maxY - minY);
    const durationStr = formatDurationCompact(outcome.durationSec);
    const headerText = `${statusLabel} · ${pt1.price.toFixed(effectivePrecision)}`;
    const subText = `${outcome.delta >= 0 ? '+' : ''}${outcome.delta.toFixed(effectivePrecision)} (${outcome.pct >= 0 ? '+' : ''}${outcome.pct.toFixed(2)}%) · ${outcome.barsCount} bars (${durationStr})`;

    const showCard = drawing.showStats ?? defaults.showStats ?? true;
    const cardW = Math.max(176, Math.ceil(Math.max(headerText.length, subText.length) * 6.5 + 22));
    const cardH = 38;
    const rawCardX = (minX + maxX) * 0.5 - cardW * 0.5;
    const rawCardY = p1.y <= p0.y ? minY - cardH - 8 : maxY + 8;
    const cardX = Math.max(6, Math.min(Math.max(6, w - cardW - 6), rawCardX));
    const cardY = Math.max(6, Math.min(Math.max(6, h - cardH - 6), rawCardY));

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        data-forecast-status={outcome.status}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {/* Shaded target zone */}
        <rect
          data-testid={`forecast-zone-${drawing.id}`}
          x={minX}
          y={minY}
          width={rectW}
          height={rectH}
          fill={fillRgba}
          stroke={hexToRgba(statusHex, 0.45)}
          strokeWidth={1}
          strokeDasharray="3 3"
        />
        {/* Entry baseline & Target ceiling lines */}
        <line
          x1={minX}
          y1={p0.y}
          x2={maxX}
          y2={p0.y}
          stroke={hexToRgba(statusHex, 0.55)}
          strokeWidth={1.1}
          strokeDasharray="4 3"
        />
        <line
          x1={minX}
          y1={p1.y}
          x2={maxX}
          y2={p1.y}
          stroke={effLineColor}
          strokeWidth={Math.max(1.4, effectiveStrokeW)}
        />
        {/* Forecast trajectory arrow */}
        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="transparent" strokeWidth={14} />
        <line
          x1={p0.x}
          y1={p0.y}
          x2={p1.x}
          y2={p1.y}
          stroke={effLineColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
        />
        {arrowHead && <polygon points={arrowHead} fill={effLineColor} />}
        <circle cx={p0.x} cy={p0.y} r={3.5} fill={statusHex} style={{ pointerEvents: 'none' }} />

        {showCard && (
          <g data-testid={`forecast-badge-${drawing.id}`} style={{ pointerEvents: 'none' }}>
            <rect
              x={cardX}
              y={cardY}
              width={cardW}
              height={cardH}
              rx={5}
              fill={cardBgDefault}
              stroke={hexToRgba(statusHex, 0.72)}
              strokeWidth={1.2}
            />
            <circle cx={cardX + 10} cy={cardY + 13} r={3.5} fill={statusHex} />
            <text
              x={cardX + 18}
              y={cardY + 16}
              fill={statusHex}
              fontSize={10.8}
              fontWeight={700}
              fontFamily="var(--font-ui)"
            >
              {headerText}
            </text>
            <text
              x={cardX + 10}
              y={cardY + 31}
              fill={cardTextMuted}
              fontSize={10}
              fontFamily="var(--font-ui)"
            >
              {subText}
            </text>
          </g>
        )}

        {renderOptionalLabel((p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 9. PROJECTION (3-Point Radiating Sector: Origin A + Legs B & C + Arc Sweep)
  // =========================================================================
  if (drawing.tool === 'projection') {
    const pt2 = drawing.points[2];
    const p2 = pt2 ? controller.pointToCoordinate(pt2.timeSec, pt2.price) : null;

    if (!pt2 || !p2) {
      return (
        <g key={drawing.id} data-testid={`drawing-shape-${drawing.id}`} style={{ pointerEvents: 'none' }}>
          <line
            x1={p0.x}
            y1={p0.y}
            x2={p1.x}
            y2={p1.y}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray="4 4"
          />
          {renderHandle(p0, 0)}
          {renderHandle(p1, 1)}
        </g>
      );
    }

    const r1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const r2 = Math.hypot(p2.x - p0.x, p2.y - p0.y);
    const a1 = Math.atan2(p1.y - p0.y, p1.x - p0.x);
    const a2 = Math.atan2(p2.y - p0.y, p2.x - p0.x);
    let dAngle = a2 - a1;
    while (dAngle > Math.PI) dAngle -= Math.PI * 2;
    while (dAngle < -Math.PI) dAngle += Math.PI * 2;

    const arcSteps = 24;
    const outerArcCoords: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= arcSteps; i += 1) {
      const t = i / arcSteps;
      const a = a1 + dAngle * t;
      const r = r1 + (r2 - r1) * t;
      outerArcCoords.push({
        x: p0.x + Math.cos(a) * r,
        y: p0.y + Math.sin(a) * r,
      });
    }
    const midOuter = outerArcCoords[Math.floor(arcSteps / 2)];
    const sectorD = [
      `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)}`,
      ...outerArcCoords.map((pt) => `L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`),
      'Z',
    ].join(' ');
    const arcStrokeD = [
      `M ${outerArcCoords[0].x.toFixed(1)} ${outerArcCoords[0].y.toFixed(1)}`,
      ...outerArcCoords.slice(1).map((pt) => `L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`),
    ].join(' ');

    const showSectorFill = drawing.showFill ?? defaults.showFill ?? true;
    const fillRgba = showSectorFill
      ? hexToRgba(drawing.fillColor ?? defaults.fillColor ?? drawing.color, drawing.fillOpacity ?? defaults.fillOpacity ?? 0.16)
      : 'rgba(0, 0, 0, 0.001)';
    const showMid = drawing.showMiddleLine ?? defaults.showMiddleLine ?? true;
    const showProjStats = drawing.showStats ?? defaults.showStats ?? true;

    const delta1 = pt1.price - pt0.price;
    const pct1 = Math.abs(pt0.price) > 1e-9 ? (delta1 / pt0.price) * 100 : 0;
    const delta2 = pt2.price - pt0.price;
    const pct2 = Math.abs(pt0.price) > 1e-9 ? (delta2 / pt0.price) * 100 : 0;
    const statsLine = `B ${pct1 >= 0 ? '+' : ''}${pct1.toFixed(2)}% · C ${pct2 >= 0 ? '+' : ''}${pct2.toFixed(2)}%`;
    const badgeW = Math.max(132, Math.ceil(statsLine.length * 6.5 + 16));
    const badgeH = 22;
    const badgeX = Math.max(6, Math.min(Math.max(6, w - badgeW - 6), midOuter.x - badgeW * 0.5));
    const badgeY = Math.max(6, Math.min(Math.max(6, h - badgeH - 6), midOuter.y - badgeH - 6));

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <path
          data-testid={`projection-sector-${drawing.id}`}
          d={sectorD}
          fill={fillRgba}
          stroke="none"
        />
        {/* Origin legs A -> B and A -> C */}
        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="transparent" strokeWidth={12} />
        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
        <line x1={p0.x} y1={p0.y} x2={p2.x} y2={p2.y} stroke="transparent" strokeWidth={12} />
        <line x1={p0.x} y1={p0.y} x2={p2.x} y2={p2.y} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
        {/* Curved sweep connecting B -> C */}
        <path
          data-testid={`projection-arc-${drawing.id}`}
          d={arcStrokeD}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
        />
        {showMid && (
          <line
            data-testid={`projection-mid-${drawing.id}`}
            x1={p0.x}
            y1={p0.y}
            x2={midOuter.x}
            y2={midOuter.y}
            stroke={hexToRgba(drawing.color, Math.min(1, opacity * 0.8))}
            strokeWidth={Math.max(1, effectiveStrokeW * 0.78)}
            strokeDasharray="4 4"
            style={{ pointerEvents: 'none' }}
          />
        )}
        {showProjStats && (
          <g data-testid={`projection-stats-${drawing.id}`} style={{ pointerEvents: 'none' }}>
            <rect
              x={badgeX}
              y={badgeY}
              width={badgeW}
              height={badgeH}
              rx={4}
              fill={cardBgDefault}
              stroke={hexToRgba(drawing.color, 0.55)}
              strokeWidth={1}
            />
            <text
              x={badgeX + badgeW * 0.5}
              y={badgeY + badgeH * 0.5}
              fill={cardTextPrimary}
              fontSize={Math.min(11, labelFontSize)}
              fontWeight={600}
              fontFamily={labelFamily}
              textAnchor="middle"
              dominantBaseline="central"
            >
              {statsLine}
            </text>
          </g>
        )}
        {renderOptionalLabel(midOuter.x, midOuter.y + 12)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
        {showHandles && renderHandle(p2, 2)}
      </g>
    );
  }

  return null;
}
