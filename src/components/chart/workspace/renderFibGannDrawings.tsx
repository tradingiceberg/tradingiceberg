/**
 * TradingView-Grade SVG Canvas Renderers for Top Fib & Gann Tools:
 *  - Trend-Based Fib Extension (`trendFibExtension`, 3-point A -> B -> C)
 *  - Fib Channel (`fibChannel`, 3-point A -> B baseline + C parallel offset)
 *  - Gann Box (`gannBox`, 2-point A -> B price & time quadrant grid + diagonals)
 *  - Fib Time Zone (`fibTimeZone`, 2-point A -> B vertical Fibonacci time sequence)
 *  - Gann Fan (`gannFan`, 2-point A -> B defining the 1/1 ray angle + 8/1..1/8 rays)
 *
 * All tools support Logarithmic & Inverted price scales, Liang-Barsky viewport clipping
 * (so off-screen apexes/anchors render cleanly at 60 FPS), full custom styling, and hit testing.
 */

import React from 'react';
import {
  clipLineSegmentToRect,
  clipRayToRect,
  cloneDefaultGannTimeLevels,
  cloneDefaultLevelsForTool,
  computeFibChannelPrices,
  computeFibLevelPrice,
  computeStrokeDashArray,
  computeTrendFibExtPrice,
  formatGannFanRatioLabel,
  hexToRgba,
  type FibLevelConfig,
} from '../../../chart-engine';
import type { DrawingRenderContext, DrawingRenderFrame, DrawingRenderInput } from './drawingRenderTypes';

function getSortedActiveLevels(levelsRaw: readonly FibLevelConfig[]): FibLevelConfig[] {
  const out: FibLevelConfig[] = [];
  let sorted = true;
  let prev = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < levelsRaw.length; i += 1) {
    const lvl = levelsRaw[i];
    if (!lvl.enabled || !Number.isFinite(lvl.ratio)) continue;
    if (lvl.ratio < prev) sorted = false;
    prev = lvl.ratio;
    out.push(lvl);
  }
  if (!sorted) {
    out.sort((a, b) => a.ratio - b.ratio);
  }
  return out;
}

export function renderFibGannDrawing(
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
    isSelected,
    showHandles,
    isItemLocked,
    labelFontSize,
    labelFamily,
    labelWeight,
    labelStyle,
    selectHandlers,
    renderHandle,
    groupCursor,
  } = frame;
  const { drawingsLocked, effectivePrecision, setSelectedDrawingId, setDragBoxResize } = ctx;

  const pt0 = drawing.points[0];
  const pt1 = drawing.points[1];
  if (!pt0 || !pt1) return null;

  let p1 = controller.pointToCoordinate(pt1.timeSec, pt1.price);
  if (!p1 && drawing.tool === 'fibTimeZone') {
    const x1 = controller.timeToCoordinate(pt1.timeSec);
    if (x1 !== null && Number.isFinite(x1)) {
      p1 = { x: x1, y: p0.y };
    }
  }
  if (!p1) return null;

  const isLogScale = controller.getPriceScaleState?.().scaleMode === 'logarithmic';

  const levelsRaw =
    drawing.fibLevels && drawing.fibLevels.length > 0
      ? drawing.fibLevels
      : cloneDefaultLevelsForTool(drawing.tool);
  const activeLevels = getSortedActiveLevels(levelsRaw);
  const isRev = Boolean(drawing.fibReverse ?? defaults.fibReverse);
  const extL = Boolean(drawing.extendLeft ?? defaults.extendLeft);
  const extR = Boolean(drawing.extendRight ?? defaults.extendRight);
  const showBg = drawing.showFill ?? defaults.showFill ?? true;
  const bgOpacity = drawing.fillOpacity ?? defaults.fillOpacity ?? 0.14;
  const showLevelsFlag = drawing.fibShowLevels ?? defaults.fibShowLevels ?? true;
  const showPriceFlag = drawing.fibShowPrice ?? defaults.fibShowPrice ?? true;
  const showPercentFlag = drawing.fibShowPercent ?? defaults.fibShowPercent ?? false;
  const textPos = drawing.fibTextPosition ?? defaults.fibTextPosition ?? 'right';
  const unicolorOn = Boolean(drawing.fibUnicolor ?? defaults.fibUnicolor);
  const unicolorHex = drawing.fibUnicolorColor ?? defaults.fibUnicolorColor ?? '#2962FF';

  const resolveLabelColor = (lvlColor: string) =>
    drawing.textColor && drawing.textColor !== defaults.textColor ? drawing.textColor : lvlColor;

  const renderBox8Handles = () => {
    if (!showHandles) return null;
    const minX = Math.min(p0.x, p1.x);
    const maxX = Math.max(p0.x, p1.x);
    const minY = Math.min(p0.y, p1.y);
    const maxY = Math.max(p0.y, p1.y);
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    const t0 = pt0.timeSec;
    const t1 = pt1.timeSec;
    const pr0 = pt0.price;
    const pr1 = pt1.price;
    const minTIdx = t0 <= t1 ? 0 : 1;
    const maxTIdx = t0 <= t1 ? 1 : 0;
    const minPIdx = pr0 <= pr1 ? 0 : 1;
    const maxPIdx = pr0 <= pr1 ? 1 : 0;
    // Dynamically detect whether top visual edge (minY) maps to higher price or inverted scale
    const topIsMaxP =
      Math.abs(p0.y - p1.y) > 0.5 && Math.abs(pr0 - pr1) > 1e-12
        ? (p0.y < p1.y ? pr0 > pr1 : pr1 > pr0)
        : true;
    const topAdjustMinP = !topIsMaxP;
    const topAdjustMaxP = topIsMaxP;
    const botAdjustMinP = topIsMaxP;
    const botAdjustMaxP = !topIsMaxP;

    const makeBoxHandle = (
      cx: number,
      cy: number,
      role: string,
      adjustMinT: boolean,
      adjustMaxT: boolean,
      adjustMinP: boolean,
      adjustMaxP: boolean,
      cursor: string,
    ) => (
      <circle
        key={`box-h-${role}`}
        data-drawing-id={drawing.id}
        data-testid={`drawing-resize-${drawing.id}-${role}`}
        data-resize-role={role}
        cx={cx}
        cy={cy}
        r={isSelected ? 4.8 : 4.2}
        fill="#FFFFFF"
        stroke={drawing.color}
        strokeWidth={1.8}
        style={{
          pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
          cursor: isItemLocked ? 'default' : cursor,
        }}
        onMouseDown={(ev) => {
          if (isItemLocked || isDraft) return;
          ev.stopPropagation();
          setSelectedDrawingId(drawing.id);
          setDragBoxResize({
            drawingId: drawing.id,
            adjustMinT,
            adjustMaxT,
            adjustMinP,
            adjustMaxP,
            minTIdx,
            maxTIdx,
            minPIdx,
            maxPIdx,
            origMinT: Math.min(t0, t1),
            origMaxT: Math.max(t0, t1),
            origMinP: Math.min(pr0, pr1),
            origMaxP: Math.max(pr0, pr1),
            origPoints: drawing.points.map((p) => ({ ...p })),
          });
        }}
      />
    );

    return (
      <>
        <circle data-testid={`drawing-anchor-${drawing.id}-0`} cx={p0.x} cy={p0.y} r={0.1} fill="none" stroke="none" style={{ pointerEvents: 'none' }} />
        <circle data-testid={`drawing-anchor-${drawing.id}-1`} cx={p1.x} cy={p1.y} r={0.1} fill="none" stroke="none" style={{ pointerEvents: 'none' }} />
        {makeBoxHandle(minX, minY, 'nw', true, false, topAdjustMinP, topAdjustMaxP, 'nwse-resize')}
        {makeBoxHandle(midX, minY, 'n', false, false, topAdjustMinP, topAdjustMaxP, 'ns-resize')}
        {makeBoxHandle(maxX, minY, 'ne', false, true, topAdjustMinP, topAdjustMaxP, 'nesw-resize')}
        {makeBoxHandle(maxX, midY, 'e', false, true, false, false, 'ew-resize')}
        {makeBoxHandle(maxX, maxY, 'se', false, true, botAdjustMinP, botAdjustMaxP, 'nwse-resize')}
        {makeBoxHandle(midX, maxY, 's', false, false, botAdjustMinP, botAdjustMaxP, 'ns-resize')}
        {makeBoxHandle(minX, maxY, 'sw', true, false, botAdjustMinP, botAdjustMaxP, 'nesw-resize')}
        {makeBoxHandle(minX, midY, 'w', true, false, false, false, 'ew-resize')}
      </>
    );
  };

  // =========================================================================
  // 1. TREND-BASED FIB EXTENSION (3-Point: A -> B -> C)
  // =========================================================================
  if (drawing.tool === 'trendFibExtension') {
    const pt2 = drawing.points[2];
    const p2 = pt2 ? controller.pointToCoordinate(pt2.timeSec, pt2.price) : null;

    // Draft Stage 1 (only 2 points placed so far): render A -> B dashed swing line
    if (!pt2 || !p2) {
      return (
        <g key={drawing.id} data-testid={`drawing-shape-${drawing.id}`} style={{ pointerEvents: 'none' }}>
          <line
            x1={p0.x}
            y1={p0.y}
            x2={p1.x}
            y2={p1.y}
            stroke={unicolorOn ? unicolorHex : drawing.color}
            strokeWidth={1.6}
            strokeDasharray="4 4"
          />
          {renderHandle(p0, 0)}
          {renderHandle(p1, 1)}
        </g>
      );
    }

    const baseSpan = Math.max(90, Math.abs(p1.x - p0.x), Math.abs(p2.x - p0.x));
    const rawStartX = extL ? 0 : p2.x;
    const rawEndX = extR ? Math.max(w, p2.x) : p2.x + baseSpan;
    const lineStartX = Math.max(-40, Math.min(rawStartX, rawEndX));
    const lineEndX = Math.min(w + 40, Math.max(rawStartX, rawEndX));
    const bandWidth = Math.max(0, lineEndX - lineStartX);

    const levelItems = activeLevels
      .map((lvl) => {
        const price = computeTrendFibExtPrice(
          pt0.price,
          pt1.price,
          pt2.price,
          lvl.ratio,
          isRev,
          isLogScale,
        );
        if (price === null) return null;
        const y = controller.priceToCoordinate(price);
        if (y === null || !Number.isFinite(y)) return null;
        const color = unicolorOn ? unicolorHex : lvl.color;
        return { lvl, price, y, color };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const labelX =
      textPos === 'left'
        ? Math.max(6, lineStartX + 4)
        : textPos === 'center'
          ? (lineStartX + lineEndX) / 2
          : extR
            ? w - 8
            : Math.min(w - 8, lineEndX + 6);
    const labelAnchor =
      textPos === 'left' ? 'start' : textPos === 'center' ? 'middle' : extR || lineEndX + 6 >= w - 8 ? 'end' : 'start';

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
      >
        {/* Shaded extension bands (clamped to viewport) */}
        {showBg &&
          bandWidth > 0 &&
          levelItems.map((curr, idx) => {
            if (idx === 0) return null;
            const prev = levelItems[idx - 1];
            const bandTop = Math.max(0, Math.min(prev.y, curr.y));
            const bandBot = Math.min(h, Math.max(prev.y, curr.y));
            const bandH = bandBot - bandTop;
            if (bandH <= 0.2) return null;
            return (
              <rect
                key={`ext-band-${drawing.id}-${curr.lvl.id}`}
                data-testid={`fib-ext-band-${drawing.id}-${curr.lvl.id}`}
                x={lineStartX}
                y={bandTop}
                width={bandWidth}
                height={bandH}
                fill={hexToRgba(curr.color, bgOpacity)}
                stroke="none"
              />
            );
          })}

        {/* A -> B -> C dashed trend legs */}
        <polyline
          points={`${p0.x},${p0.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
          fill="none"
          stroke={hexToRgba(unicolorOn ? unicolorHex : drawing.color, 0.8)}
          strokeWidth={1.3}
          strokeDasharray="4 4"
        />
        <polyline
          points={`${p0.x},${p0.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
          fill="none"
          stroke="transparent"
          strokeWidth={12}
        />

        {/* Projected horizontal extension lines & labels (viewport culled) */}
        {bandWidth > 0 &&
          levelItems.map(({ lvl, price, y, color }) => {
            if (y < -28 || y > h + 28) return null;
            const lvlDash = isDraft ? '4 4' : computeStrokeDashArray(lvl.lineStyle, lvl.lineWidth);
            const ratioText = showPercentFlag ? `${(lvl.ratio * 100).toFixed(1)}%` : String(lvl.ratio);
            const priceText = `(${price.toFixed(effectivePrecision)})`;
            const lbl =
              showLevelsFlag && showPriceFlag
                ? `${ratioText} ${priceText}`
                : showLevelsFlag
                  ? ratioText
                  : showPriceFlag
                    ? priceText
                    : '';
            return (
              <g key={`ext-lvl-${drawing.id}-${lvl.id}`} data-testid={`fib-ext-level-${drawing.id}-${lvl.id}`}>
                <line x1={lineStartX} y1={y} x2={lineEndX} y2={y} stroke="transparent" strokeWidth={10} />
                <line
                  x1={lineStartX}
                  y1={y}
                  x2={lineEndX}
                  y2={y}
                  stroke={color}
                  strokeWidth={isSelected ? Math.min(5, lvl.lineWidth + 0.6) : lvl.lineWidth}
                  strokeDasharray={lvlDash}
                />
                {lbl && (
                  <text
                    x={labelX}
                    y={y - 3}
                    data-custom-drawing-font="true"
                    fill={resolveLabelColor(color)}
                    fontSize={labelFontSize}
                    fontFamily={labelFamily}
                    fontWeight={labelWeight}
                    fontStyle={labelStyle}
                    textAnchor={labelAnchor}
                  >
                    {lbl}
                  </text>
                )}
              </g>
            );
          })}

        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
        {showHandles && renderHandle(p2, 2)}
      </g>
    );
  }

  // =========================================================================
  // 2. FIB CHANNEL (3-Point: A -> B baseline + C channel offset)
  // =========================================================================
  if (drawing.tool === 'fibChannel') {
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
            stroke={unicolorOn ? unicolorHex : drawing.color}
            strokeWidth={1.6}
            strokeDasharray="4 4"
          />
          {renderHandle(p0, 0)}
          {renderHandle(p1, 1)}
        </g>
      );
    }

    const pad = 8;
    const channelLines = activeLevels
      .map((lvl) => {
        const prices = computeFibChannelPrices(pt0, pt1, pt2, lvl.ratio, isRev, isLogScale);
        if (!prices) return null;
        const y0 = controller.priceToCoordinate(prices.pr0);
        const y1 = controller.priceToCoordinate(prices.pr1);
        if (y0 === null || y1 === null || !Number.isFinite(y0) || !Number.isFinite(y1)) return null;
        const clipped = clipLineSegmentToRect(
          p0.x,
          y0,
          p1.x,
          y1,
          extL,
          extR,
          -pad,
          -pad,
          w + pad,
          h + pad,
        );
        if (!clipped) return null;
        const color = unicolorOn ? unicolorHex : lvl.color;
        return { lvl, y0, y1, pr1: prices.pr1, ...clipped, color };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
      >
        {/* Shaded parallel bands between adjacent enabled channel lines */}
        {showBg &&
          channelLines.map((curr, idx) => {
            if (idx === 0) return null;
            const prev = channelLines[idx - 1];
            const ptsStr = `${prev.sx},${prev.sy} ${prev.ex},${prev.ey} ${curr.ex},${curr.ey} ${curr.sx},${curr.sy}`;
            return (
              <polygon
                key={`fch-band-${drawing.id}-${curr.lvl.id}`}
                data-testid={`fib-channel-band-${drawing.id}-${curr.lvl.id}`}
                points={ptsStr}
                fill={hexToRgba(curr.color, bgOpacity)}
                stroke="none"
              />
            );
          })}

        {/* Parallel Fib channel lines & ratio labels */}
        {channelLines.map((item) => {
          const lvlDash = isDraft
            ? '4 4'
            : computeStrokeDashArray(item.lvl.lineStyle, item.lvl.lineWidth);
          const ratioText = showPercentFlag
            ? `${(item.lvl.ratio * 100).toFixed(1)}%`
            : String(item.lvl.ratio);
          const priceText = `(${item.pr1.toFixed(effectivePrecision)})`;
          const lbl =
            showLevelsFlag && showPriceFlag
              ? `${ratioText} ${priceText}`
              : showLevelsFlag
                ? ratioText
                : showPriceFlag
                  ? priceText
                  : '';
          // Anchor label along the visible clipped segment so off-screen anchors still show clean labels
          const rawLx =
            textPos === 'left'
              ? item.sx + 8
              : textPos === 'center'
                ? (item.sx + item.ex) / 2
                : item.ex - 8;
          const rawLy =
            textPos === 'left'
              ? item.sy - 4
              : textPos === 'center'
                ? (item.sy + item.ey) / 2 - 4
                : item.ey - 4;
          const lx = Math.max(8, Math.min(w - 8, rawLx));
          const ly = Math.max(12, Math.min(h - 6, rawLy));
          const anchor = textPos === 'center' ? 'middle' : textPos === 'right' ? 'end' : 'start';
          return (
            <g key={`fch-lvl-${drawing.id}-${item.lvl.id}`} data-testid={`fib-channel-level-${drawing.id}-${item.lvl.id}`}>
              <line x1={item.sx} y1={item.sy} x2={item.ex} y2={item.ey} stroke="transparent" strokeWidth={10} />
              <line
                x1={item.sx}
                y1={item.sy}
                x2={item.ex}
                y2={item.ey}
                stroke={item.color}
                strokeWidth={isSelected ? Math.min(5, item.lvl.lineWidth + 0.6) : item.lvl.lineWidth}
                strokeDasharray={lvlDash}
              />
              {lbl && (
                <text
                  x={lx}
                  y={ly}
                  data-custom-drawing-font="true"
                  fill={resolveLabelColor(item.color)}
                  fontSize={labelFontSize}
                  fontFamily={labelFamily}
                  fontWeight={labelWeight}
                  fontStyle={labelStyle}
                  textAnchor={anchor}
                >
                  {lbl}
                </text>
              )}
            </g>
          );
        })}

        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
        {showHandles && renderHandle(p2, 2)}
      </g>
    );
  }

  // =========================================================================
  // 3. GANN BOX (2-Point: Price Levels + Time Levels + Optional Diagonals)
  // =========================================================================
  if (drawing.tool === 'gannBox') {
    const xLeft = Math.min(p0.x, p1.x);
    const xRight = Math.max(p0.x, p1.x);
    const yTop = Math.min(p0.y, p1.y);
    const yBottom = Math.max(p0.y, p1.y);
    const rawStartX = extL ? 0 : xLeft;
    const rawEndX = extR ? w : xRight;
    const lineStartX = Math.max(-40, Math.min(rawStartX, rawEndX));
    const lineEndX = Math.min(w + 40, Math.max(rawStartX, rawEndX));
    const boxW = Math.max(0, lineEndX - lineStartX);
    const clampedTop = Math.max(0, yTop);
    const clampedBot = Math.min(h, yBottom);
    const boxH = Math.max(0, clampedBot - clampedTop);
    const showDiagonals = drawing.showMiddleLine ?? defaults.showMiddleLine ?? true;

    const timeLevelsRaw =
      drawing.gannTimeLevels && drawing.gannTimeLevels.length > 0
        ? drawing.gannTimeLevels
        : cloneDefaultGannTimeLevels();
    const activeTimeLevels = getSortedActiveLevels(timeLevelsRaw);

    const priceItems = activeLevels
      .map((lvl) => {
        const price = isRev
          ? computeFibLevelPrice(pt0.price, pt1.price, lvl.ratio, isLogScale)
          : computeFibLevelPrice(pt1.price, pt0.price, lvl.ratio, isLogScale);
        if (price === null) return null;
        const y = controller.priceToCoordinate(price);
        if (y === null || !Number.isFinite(y)) return null;
        const color = unicolorOn ? unicolorHex : lvl.color;
        return { lvl, price, y, color };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const timeItems = activeTimeLevels.map((lvl) => {
      const x = xLeft + (xRight - xLeft) * lvl.ratio;
      const color = unicolorOn ? unicolorHex : lvl.color;
      return { lvl, x, color };
    });

    const labelX =
      textPos === 'left'
        ? Math.max(6, lineStartX + 4)
        : textPos === 'center'
          ? (lineStartX + lineEndX) / 2
          : extR
            ? w - 6
            : Math.min(w - 6, lineEndX + 5);
    const labelAnchor =
      textPos === 'left' ? 'start' : textPos === 'center' ? 'middle' : extR || lineEndX + 5 >= w - 6 ? 'end' : 'start';

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
      >
        {/* Invisible body hit area for easy dragging */}
        {xRight > -40 && xLeft < w + 40 && boxH > 0 && (
          <rect
            x={Math.max(0, xLeft)}
            y={clampedTop}
            width={Math.max(4, Math.min(w, xRight) - Math.max(0, xLeft))}
            height={Math.max(4, boxH)}
            fill="rgba(0,0,0,0.001)"
          />
        )}

        {/* Horizontal shaded price bands (clamped to viewport) */}
        {showBg &&
          boxW > 0 &&
          priceItems.map((curr, idx) => {
            if (idx === 0) return null;
            const prev = priceItems[idx - 1];
            const top = Math.max(0, Math.min(prev.y, curr.y));
            const bot = Math.min(h, Math.max(prev.y, curr.y));
            const bandH = bot - top;
            if (bandH <= 0.2) return null;
            return (
              <rect
                key={`gb-pband-${drawing.id}-${curr.lvl.id}`}
                x={lineStartX}
                y={top}
                width={boxW}
                height={bandH}
                fill={hexToRgba(curr.color, bgOpacity)}
                stroke="none"
              />
            );
          })}

        {/* Vertical shaded time bands (clamped to viewport) */}
        {showBg &&
          boxH > 0 &&
          timeItems.map((curr, idx) => {
            if (idx === 0) return null;
            const prev = timeItems[idx - 1];
            const left = Math.max(0, Math.min(prev.x, curr.x));
            const right = Math.min(w, Math.max(prev.x, curr.x));
            const bandW = right - left;
            if (bandW <= 0.2) return null;
            return (
              <rect
                key={`gb-tband-${drawing.id}-${curr.lvl.id}`}
                x={left}
                y={clampedTop}
                width={bandW}
                height={boxH}
                fill={hexToRgba(curr.color, Math.max(0.03, bgOpacity * 0.45))}
                stroke="none"
              />
            );
          })}

        {/* Optional corner diagonals */}
        {showDiagonals && xRight > -40 && xLeft < w + 40 && yBottom > -40 && yTop < h + 40 && (
          <>
            <line
              x1={xLeft}
              y1={yTop}
              x2={xRight}
              y2={yBottom}
              stroke={hexToRgba(unicolorOn ? unicolorHex : '#94A3B8', 0.55)}
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            <line
              x1={xLeft}
              y1={yBottom}
              x2={xRight}
              y2={yTop}
              stroke={hexToRgba(unicolorOn ? unicolorHex : '#94A3B8', 0.55)}
              strokeWidth={1}
              strokeDasharray="3 3"
            />
          </>
        )}

        {/* Horizontal price lines & labels (viewport culled) */}
        {boxW > 0 &&
          priceItems.map(({ lvl, price, y, color }) => {
            if (y < -28 || y > h + 28) return null;
            const lvlDash = isDraft ? '4 4' : computeStrokeDashArray(lvl.lineStyle, lvl.lineWidth);
            const ratioText = showPercentFlag ? `${(lvl.ratio * 100).toFixed(1)}%` : String(lvl.ratio);
            const priceText = `(${price.toFixed(effectivePrecision)})`;
            const lbl =
              showLevelsFlag && showPriceFlag
                ? `${ratioText} ${priceText}`
                : showLevelsFlag
                  ? ratioText
                  : showPriceFlag
                    ? priceText
                    : '';
            return (
              <g key={`gb-p-${drawing.id}-${lvl.id}`} data-testid={`gann-box-price-${drawing.id}-${lvl.id}`}>
                <line x1={lineStartX} y1={y} x2={lineEndX} y2={y} stroke="transparent" strokeWidth={8} />
                <line
                  x1={lineStartX}
                  y1={y}
                  x2={lineEndX}
                  y2={y}
                  stroke={color}
                  strokeWidth={isSelected ? Math.min(5, lvl.lineWidth + 0.5) : lvl.lineWidth}
                  strokeDasharray={lvlDash}
                />
                {lbl && (
                  <text
                    x={labelX}
                    y={y - 3}
                    data-custom-drawing-font="true"
                    fill={resolveLabelColor(color)}
                    fontSize={labelFontSize}
                    fontFamily={labelFamily}
                    fontWeight={labelWeight}
                    fontStyle={labelStyle}
                    textAnchor={labelAnchor}
                  >
                    {lbl}
                  </text>
                )}
              </g>
            );
          })}

        {/* Vertical time lines & labels (viewport culled) */}
        {boxH > 0 &&
          timeItems.map(({ lvl, x, color }) => {
            if (x < -28 || x > w + 28) return null;
            const lvlDash = isDraft ? '4 4' : computeStrokeDashArray(lvl.lineStyle, lvl.lineWidth);
            return (
              <g key={`gb-t-${drawing.id}-${lvl.id}`} data-testid={`gann-box-time-${drawing.id}-${lvl.id}`}>
                <line x1={x} y1={clampedTop} x2={x} y2={clampedBot} stroke="transparent" strokeWidth={8} />
                <line
                  x1={x}
                  y1={clampedTop}
                  x2={x}
                  y2={clampedBot}
                  stroke={color}
                  strokeWidth={isSelected ? Math.min(5, lvl.lineWidth + 0.5) : lvl.lineWidth}
                  strokeDasharray={lvlDash}
                />
                {showLevelsFlag && (
                  <text
                    x={x}
                    y={Math.max(12, clampedTop - 4)}
                    data-custom-drawing-font="true"
                    fill={resolveLabelColor(color)}
                    fontSize={Math.max(9, labelFontSize - 1)}
                    fontFamily={labelFamily}
                    fontWeight={labelWeight}
                    textAnchor="middle"
                  >
                    {String(lvl.ratio)}
                  </text>
                )}
              </g>
            );
          })}

        {renderBox8Handles()}
      </g>
    );
  }

  // =========================================================================
  // 4. FIB TIME ZONE (2-Point: Base interval -> Vertical Fibonacci sequence)
  // =========================================================================
  if (drawing.tool === 'fibTimeZone') {
    const rawDx = p1.x - p0.x;
    const dx = Math.abs(rawDx) < 0.5 ? (rawDx < 0 ? -1 : 1) : rawDx;
    const dir = isRev ? -1 : 1;

    // Keep full sequence for edge-spanning band shading, then cull off-screen lines
    const allTzItems = activeLevels
      .map((lvl) => {
        const x = p0.x + dx * lvl.ratio * dir;
        if (!Number.isFinite(x)) return null;
        const color = unicolorOn ? unicolorHex : lvl.color;
        return { lvl, x, color };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
      >
        {/* Shaded vertical time bands (clamped to [0, w] so off-screen left/right anchors still shade visible bands!) */}
        {showBg &&
          allTzItems.map((curr, idx) => {
            if (idx === 0) return null;
            const prev = allTzItems[idx - 1];
            const left = Math.max(0, Math.min(prev.x, curr.x));
            const right = Math.min(w, Math.max(prev.x, curr.x));
            const bandW = right - left;
            if (bandW <= 0.4) return null;
            return (
              <rect
                key={`ftz-band-${drawing.id}-${curr.lvl.id}`}
                x={left}
                y={0}
                width={bandW}
                height={h}
                fill={hexToRgba(curr.color, bgOpacity)}
                stroke="none"
              />
            );
          })}

        {/* Base interval dashed connector (only when touching viewport) */}
        {Math.max(p0.x, p1.x) >= -24 && Math.min(p0.x, p1.x) <= w + 24 && (
          <line
            x1={p0.x}
            y1={p0.y}
            x2={p1.x}
            y2={p1.y}
            stroke={hexToRgba(unicolorOn ? unicolorHex : drawing.color, 0.75)}
            strokeWidth={1.25}
            strokeDasharray="4 4"
          />
        )}

        {/* Vertical Fibonacci lines & sequence labels (viewport culled) */}
        {allTzItems.map(({ lvl, x, color }) => {
          if (x < -24 || x > w + 24) return null;
          const lvlDash = isDraft ? '4 4' : computeStrokeDashArray(lvl.lineStyle, lvl.lineWidth);
          return (
            <g key={`ftz-lvl-${drawing.id}-${lvl.id}`} data-testid={`fib-tz-level-${drawing.id}-${lvl.id}`}>
              <line x1={x} y1={0} x2={x} y2={h} stroke="transparent" strokeWidth={10} />
              <line
                x1={x}
                y1={0}
                x2={x}
                y2={h}
                stroke={color}
                strokeWidth={isSelected ? Math.min(5, lvl.lineWidth + 0.6) : lvl.lineWidth}
                strokeDasharray={lvlDash}
              />
              {showLevelsFlag && (
                <text
                  x={Math.min(w - 18, x + 4)}
                  y={h - 10}
                  data-custom-drawing-font="true"
                  fill={resolveLabelColor(color)}
                  fontSize={labelFontSize}
                  fontFamily={labelFamily}
                  fontWeight={labelWeight}
                  fontStyle={labelStyle}
                  textAnchor="start"
                >
                  {String(lvl.ratio)}
                </text>
              )}
            </g>
          );
        })}

        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 5. GANN FAN (2-Point: Apex A + 1/1 Control Point B -> 9 Gann Rays)
  // =========================================================================
  if (drawing.tool === 'gannFan') {
    const dx = p1.x - p0.x;
    const rawDy = p1.y - p0.y;
    const dy = isRev ? -rawDy : rawDy;
    const pad = 4;

    const fanRays = activeLevels
      .map((lvl) => {
        if (!Number.isFinite(lvl.ratio) || lvl.ratio <= 0) return null;
        const vx = dx;
        const vy = dy * lvl.ratio;
        const seg = clipRayToRect(p0.x, p0.y, vx, vy, -pad, -pad, w + pad, h + pad);
        if (!seg) return null;
        const color = unicolorOn ? unicolorHex : lvl.color;
        return { lvl, ...seg, color };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
      >
        {/* Shaded angular fan sectors between adjacent clipped rays */}
        {showBg &&
          fanRays.map((curr, idx) => {
            if (idx === 0) return null;
            const prev = fanRays[idx - 1];
            const ptsStr = `${prev.sx},${prev.sy} ${prev.ex},${prev.ey} ${curr.ex},${curr.ey} ${curr.sx},${curr.sy}`;
            return (
              <polygon
                key={`gf-sector-${drawing.id}-${curr.lvl.id}`}
                points={ptsStr}
                fill={hexToRgba(curr.color, bgOpacity)}
                stroke="none"
              />
            );
          })}

        {/* Gann angle rays & labels */}
        {fanRays.map(({ lvl, sx, sy, ex, ey, color }) => {
          const lvlDash = isDraft ? '4 4' : computeStrokeDashArray(lvl.lineStyle, lvl.lineWidth);
          // Place label cleanly 78% along the visible clipped ray segment
          const lx = sx + (ex - sx) * 0.78;
          const ly = sy + (ey - sy) * 0.78;
          return (
            <g key={`gf-ray-${drawing.id}-${lvl.id}`} data-testid={`gann-fan-ray-${drawing.id}-${lvl.id}`}>
              <line x1={sx} y1={sy} x2={ex} y2={ey} stroke="transparent" strokeWidth={10} />
              <line
                x1={sx}
                y1={sy}
                x2={ex}
                y2={ey}
                stroke={color}
                strokeWidth={isSelected ? Math.min(5, lvl.lineWidth + 0.6) : lvl.lineWidth}
                strokeDasharray={lvlDash}
              />
              {showLevelsFlag && (
                <text
                  x={Math.max(24, Math.min(w - 28, lx))}
                  y={Math.max(14, Math.min(h - 8, ly - 4))}
                  data-custom-drawing-font="true"
                  fill={resolveLabelColor(color)}
                  fontSize={labelFontSize}
                  fontFamily={labelFamily}
                  fontWeight={labelWeight}
                  fontStyle={labelStyle}
                  textAnchor="middle"
                >
                  {formatGannFanRatioLabel(lvl.ratio)}
                </text>
              )}
            </g>
          );
        })}

        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  return null;
}
