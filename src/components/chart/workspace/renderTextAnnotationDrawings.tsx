/**
 * TradingView-Grade SVG Canvas Renderers for Text & Annotations Suite:
 *  - Anchored Text (`anchoredText`, screen-pinned note that stays fixed during pan/zoom)
 *  - Note (`note`, 2-point pin marker linked to a styled rounded TradingView note card)
 *  - Price Note (`priceNote`, 2-point anchor linked to a live auto-formatted price pill + note)
 *  - Callout (`callout`, 2-point tapered speech pointer tip connected to a rounded speech box)
 *  - Comment (`comment`, 1-point rounded speech bubble with bottom pointer tail)
 *  - Price Label (`priceLabel`, 1-point directional chevron price tag with live formatted price)
 *  - Flag Mark (`flagMark`, 1-point pennant flag pole marker with optional text label)
 */

import React from 'react';
import { hexToRgba } from '../../../chart-engine';
import type { DrawingRenderContext, DrawingRenderFrame, DrawingRenderInput } from './drawingRenderTypes';

function splitDisplayLines(rawText: string, fallback: string): string[] {
  const cleaned = rawText.trim();
  const src = cleaned || fallback;
  if (!src) return [];
  return src
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line, idx, arr) => line.length > 0 || (arr.length === 1 && idx === 0))
    .slice(0, 8);
}

function measureMultilineBox(
  lines: readonly string[],
  fontSize: number,
  padX: number,
  padY: number,
  minWidth = 54,
  extraLeft = 0,
): { width: number; height: number; lineHeight: number } {
  const lineHeight = Math.round(fontSize * 1.38);
  let maxChars = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].length > maxChars) maxChars = lines[i].length;
  }
  const textW = Math.max(minWidth, Math.ceil(maxChars * fontSize * 0.62));
  const width = Math.max(minWidth, textW + padX * 2 + extraLeft);
  const height = Math.max(24, lines.length * lineHeight + padY * 2);
  return { width, height, lineHeight };
}

function formatAnnotationPrice(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '--';
  const safePrec = Math.max(0, Math.min(8, Math.round(precision)));
  return price.toFixed(safePrec);
}

/**
 * Finds the exact intersection point where the ray from box center `(cx, cy)` to external
 * point `(tx, ty)` exits a rectangle of half-size `(hw, hh)` so leader lines cleanly touch the border.
 */
function intersectBoxBorder(
  cx: number,
  cy: number,
  hw: number,
  hh: number,
  tx: number,
  ty: number,
): { x: number; y: number } {
  const dx = tx - cx;
  const dy = ty - cy;
  if (Math.hypot(dx, dy) < 1e-3) return { x: cx, y: cy };
  const scaleX = Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = Math.min(1, Math.min(scaleX, scaleY));
  return { x: cx + dx * t, y: cy + dy * t };
}

export function renderTextAnnotationDrawing(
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
    opacity,
    strokeColor,
    effectiveStrokeW,
    dash,
    isSelected,
    showHandles,
    labelText,
    labelFontSize,
    labelFamily,
    labelColor,
    labelWeight,
    labelStyle,
    labelDeco,
    alignH,
    selectHandlers,
    renderHandle,
    groupCursor,
  } = frame;
  const { drawingsLocked, effectivePrecision, appTheme } = ctx;
  const isLightTheme = appTheme === 'light';
  const groupPointerEvents = drawingsLocked || isDraft ? 'none' : 'all';

  const showBg = drawing.showFill ?? defaults.showFill ?? true;
  const fillCol = drawing.fillColor ?? defaults.fillColor ?? drawing.color;
  const fillOp = drawing.fillOpacity ?? defaults.fillOpacity ?? 0.92;
  const fillRgba = showBg ? hexToRgba(fillCol, fillOp) : 'none';
  const effectiveBorderColor = isSelected ? '#FFFFFF' : strokeColor;
  const textAnchor = alignH === 'left' ? 'start' : alignH === 'right' ? 'end' : 'middle';

  const renderMultilineText = (
    lines: readonly string[],
    boxX: number,
    _boxY: number,
    boxW: number,
    padX: number,
    topTextY: number,
    lineHeight: number,
    extraLeft = 0,
    fillOverride?: string,
  ) => {
    const tx =
      alignH === 'left'
        ? boxX + padX + extraLeft
        : alignH === 'right'
          ? boxX + boxW - padX
          : boxX + extraLeft * 0.5 + boxW * 0.5;
    return (
      <text
        data-custom-drawing-font="true"
        x={tx}
        y={topTextY}
        fill={fillOverride ?? labelColor}
        fontSize={labelFontSize}
        fontFamily={labelFamily}
        fontWeight={labelWeight}
        fontStyle={labelStyle}
        textDecoration={labelDeco}
        textAnchor={textAnchor}
        style={{ pointerEvents: 'none', userSelect: 'none' }}
      >
        {lines.map((line, i) => (
          <tspan key={i} x={tx} dy={i === 0 ? 0 : lineHeight}>
            {line}
          </tspan>
        ))}
      </text>
    );
  };

  // =========================================================================
  // 1. ANCHORED TEXT (Screen-Pinned Note — stays fixed during pan/zoom)
  // =========================================================================
  if (drawing.tool === 'anchoredText') {
    const ratioX =
      typeof drawing.anchorXRatio === 'number' && Number.isFinite(drawing.anchorXRatio)
        ? Math.max(0.02, Math.min(0.98, drawing.anchorXRatio))
        : w > 0
          ? Math.max(0.02, Math.min(0.98, p0.x / w))
          : 0.5;
    const ratioY =
      typeof drawing.anchorYRatio === 'number' && Number.isFinite(drawing.anchorYRatio)
        ? Math.max(0.02, Math.min(0.98, drawing.anchorYRatio))
        : h > 0
          ? Math.max(0.02, Math.min(0.98, p0.y / h))
          : 0.25;
    const ax = ratioX * w;
    const ay = ratioY * h;
    const lines = splitDisplayLines(labelText, 'Anchored Note');
    const padX = 11;
    const padY = 7;
    const { width: boxW, height: boxH, lineHeight } = measureMultilineBox(lines, labelFontSize, padX, padY, 68, 14);
    const bx = Math.max(6, Math.min(w - boxW - 6, ax - boxW * 0.5));
    const by = Math.max(6, Math.min(h - boxH - 6, ay - boxH * 0.5));

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        data-anchored-screen="true"
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <rect
          data-testid={`anchored-text-box-${drawing.id}`}
          x={bx}
          y={by}
          width={boxW}
          height={boxH}
          rx={6}
          fill={showBg ? fillRgba : 'rgba(0, 0, 0, 0.001)'}
          stroke={isSelected ? '#FFFFFF' : showBg ? strokeColor : isSelected ? '#FFFFFF' : 'transparent'}
          strokeWidth={isSelected ? 1.6 : Math.min(2.5, effectiveStrokeW)}
          strokeDasharray={dash}
        />
        {/* Pin emblem inside left edge signifying screen-pinned status */}
        <circle
          cx={bx + 9}
          cy={by + boxH * 0.5}
          r={2.8}
          fill={strokeColor}
          style={{ pointerEvents: 'none' }}
        />
        {renderMultilineText(lines, bx, by, boxW, padX, by + padY + labelFontSize * 0.85, lineHeight, 12)}
        {showHandles && renderHandle({ x: bx + boxW * 0.5, y: by + boxH * 0.5 }, 0)}
      </g>
    );
  }

  // =========================================================================
  // 2. COMMENT (1-Point Rounded Speech Bubble — Auto-Flips Downward Near Top Edge)
  // =========================================================================
  if (drawing.tool === 'comment') {
    if (p0.x < -220 || p0.x > w + 220 || p0.y < -180 || p0.y > h + 180) return null;
    const lines = splitDisplayLines(labelText, 'Comment');
    const padX = 11;
    const padY = 7;
    const { width: boxW, height: boxH, lineHeight } = measureMultilineBox(lines, labelFontSize, padX, padY, 64);
    const tailH = 10;
    const flipDown = p0.y - tailH - boxH < 4;
    const rawBx = p0.x - Math.min(22, boxW * 0.28);
    const bx = Math.max(4, Math.min(Math.max(4, w - boxW - 4), rawBx));
    const by = flipDown ? Math.min(h - boxH - 4, p0.y + tailH) : p0.y - tailH - boxH;
    const r = 6;
    const clampedAnchorX = Math.max(bx + r + 4, Math.min(bx + boxW - r - 4, p0.x));
    const tailBaseLeft = Math.max(bx + r + 2, clampedAnchorX - 6);
    const tailBaseRight = Math.min(bx + boxW - r - 2, clampedAnchorX + 7);
    const bubblePath = flipDown
      ? [
          `M ${bx + r} ${by}`,
          `H ${tailBaseLeft}`,
          `L ${p0.x} ${p0.y}`,
          `L ${tailBaseRight} ${by}`,
          `H ${bx + boxW - r}`,
          `Q ${bx + boxW} ${by} ${bx + boxW} ${by + r}`,
          `V ${by + boxH - r}`,
          `Q ${bx + boxW} ${by + boxH} ${bx + boxW - r} ${by + boxH}`,
          `H ${bx + r}`,
          `Q ${bx} ${by + boxH} ${bx} ${by + boxH - r}`,
          `V ${by + r}`,
          `Q ${bx} ${by} ${bx + r} ${by}`,
          'Z',
        ].join(' ')
      : [
          `M ${bx + r} ${by}`,
          `H ${bx + boxW - r}`,
          `Q ${bx + boxW} ${by} ${bx + boxW} ${by + r}`,
          `V ${by + boxH - r}`,
          `Q ${bx + boxW} ${by + boxH} ${bx + boxW - r} ${by + boxH}`,
          `H ${tailBaseRight}`,
          `L ${p0.x} ${p0.y}`,
          `L ${tailBaseLeft} ${by + boxH}`,
          `H ${bx + r}`,
          `Q ${bx} ${by + boxH} ${bx} ${by + boxH - r}`,
          `V ${by + r}`,
          `Q ${bx} ${by} ${bx + r} ${by}`,
          'Z',
        ].join(' ');

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        data-flipped-down={flipDown ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <path
          data-testid={`comment-bubble-${drawing.id}`}
          d={bubblePath}
          fill={showBg ? fillRgba : 'rgba(41, 98, 255, 0.92)'}
          stroke={effectiveBorderColor}
          strokeWidth={isSelected ? 1.6 : Math.min(2.4, effectiveStrokeW)}
          strokeLinejoin="round"
        />
        {renderMultilineText(lines, bx, by, boxW, padX, by + padY + labelFontSize * 0.85, lineHeight)}
        {showHandles && renderHandle(p0, 0)}
      </g>
    );
  }

  // =========================================================================
  // 3. PRICE LABEL (1-Point Directional Price Flag Tag with Live Price)
  // =========================================================================
  if (drawing.tool === 'priceLabel') {
    if (p0.x < -180 || p0.x > w + 180 || p0.y < -60 || p0.y > h + 60) return null;
    const priceStr = formatAnnotationPrice(drawing.points[0].price, effectivePrecision);
    const displayText = labelText ? `${priceStr} · ${labelText}` : priceStr;
    const padX = 9;
    const tagH = Math.max(22, Math.round(labelFontSize * 1.75));
    const halfH = tagH * 0.5;
    const arrowW = 10;
    const tagW = Math.max(66, Math.ceil(displayText.length * labelFontSize * 0.62) + padX * 2);
    const flipLeft = p0.x + arrowW + tagW > w - 8;
    const polyPts = flipLeft
      ? [
          `${p0.x},${p0.y}`,
          `${p0.x - arrowW},${p0.y - halfH}`,
          `${p0.x - arrowW - tagW},${p0.y - halfH}`,
          `${p0.x - arrowW - tagW},${p0.y + halfH}`,
          `${p0.x - arrowW},${p0.y + halfH}`,
        ].join(' ')
      : [
          `${p0.x},${p0.y}`,
          `${p0.x + arrowW},${p0.y - halfH}`,
          `${p0.x + arrowW + tagW},${p0.y - halfH}`,
          `${p0.x + arrowW + tagW},${p0.y + halfH}`,
          `${p0.x + arrowW},${p0.y + halfH}`,
        ].join(' ');
    const textCenterX = flipLeft ? p0.x - arrowW - tagW * 0.5 : p0.x + arrowW + tagW * 0.5;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <polygon
          data-testid={`price-label-tag-${drawing.id}`}
          points={polyPts}
          fill={showBg ? fillRgba : hexToRgba(drawing.color, Math.max(0.88, opacity))}
          stroke={effectiveBorderColor}
          strokeWidth={isSelected ? 1.6 : 1.1}
          strokeLinejoin="round"
        />
        <text
          data-testid={`price-label-text-${drawing.id}`}
          data-custom-drawing-font="true"
          x={textCenterX}
          y={p0.y + 0.5}
          fill={labelColor}
          fontSize={labelFontSize}
          fontFamily={labelFamily}
          fontWeight={labelWeight}
          fontStyle={labelStyle}
          textDecoration={labelDeco}
          textAnchor="middle"
          dominantBaseline="central"
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          {displayText}
        </text>
        {showHandles && renderHandle(p0, 0)}
      </g>
    );
  }

  // =========================================================================
  // 4. FLAG MARK (1-Point Pennant Flag Marker)
  // =========================================================================
  if (drawing.tool === 'flagMark') {
    if (p0.x < -80 || p0.x > w + 80 || p0.y < -80 || p0.y > h + 80) return null;
    const scale = 0.85 + Math.max(1, Math.min(4, effectiveStrokeW)) * 0.14;
    const poleH = 28 * scale;
    const flagW = 20 * scale;
    const flagH = 13 * scale;
    const topY = p0.y - poleH;
    const flagPoly = `${p0.x},${topY} ${p0.x + flagW},${topY + flagH * 0.48} ${p0.x},${topY + flagH}`;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <rect x={p0.x - 10} y={topY - 6} width={flagW + 20} height={poleH + 12} fill="transparent" />
        <line
          x1={p0.x}
          y1={p0.y}
          x2={p0.x}
          y2={topY}
          stroke={strokeColor}
          strokeWidth={Math.max(1.8, effectiveStrokeW)}
          strokeLinecap="round"
        />
        <polygon
          data-testid={`flag-mark-pennant-${drawing.id}`}
          points={flagPoly}
          fill={showBg ? fillRgba : hexToRgba(drawing.color, Math.max(0.85, opacity))}
          stroke={isSelected ? '#FFFFFF' : strokeColor}
          strokeWidth={isSelected ? 1.5 : 1}
          strokeLinejoin="round"
        />
        <circle cx={p0.x} cy={p0.y} r={2.5} fill={strokeColor} style={{ pointerEvents: 'none' }} />
        {labelText && (drawing.showText ?? defaults.showText ?? true) && (
          <text
            data-custom-drawing-font="true"
            x={p0.x + flagW + 5}
            y={topY + flagH * 0.55}
            fill={labelColor}
            fontSize={labelFontSize}
            fontFamily={labelFamily}
            fontWeight={labelWeight}
            fontStyle={labelStyle}
            textDecoration={labelDeco}
            dominantBaseline="central"
            style={{
              pointerEvents: 'none',
              paintOrder: 'stroke',
              stroke: isLightTheme ? 'rgba(255, 255, 255, 0.92)' : 'rgba(11, 14, 20, 0.85)',
              strokeWidth: '2.5px',
            }}
          >
            {labelText}
          </text>
        )}
        {showHandles && renderHandle(p0, 0)}
      </g>
    );
  }

  // Remaining tools require 2 points: A (anchor/tip) and B (card/box)
  const pt1 = drawing.points[1];
  if (!pt1) return null;
  const p1 = controller.pointToCoordinate(pt1.timeSec, pt1.price);
  if (!p1 || !Number.isFinite(p1.x) || !Number.isFinite(p1.y)) return null;

  // O(1) viewport culling when both anchor and box are far outside viewport
  const minX = Math.min(p0.x, p1.x);
  const maxX = Math.max(p0.x, p1.x);
  const minY = Math.min(p0.y, p1.y);
  const maxY = Math.max(p0.y, p1.y);
  if (maxX < -240 || minX > w + 240 || maxY < -180 || minY > h + 180) return null;

  // =========================================================================
  // 5. CALLOUT (2-Point Tapered Speech Pointer Tip A -> Rounded Box B)
  // =========================================================================
  if (drawing.tool === 'callout') {
    const lines = splitDisplayLines(labelText, 'Callout');
    const padX = 12;
    const padY = 8;
    const { width: boxW, height: boxH, lineHeight } = measureMultilineBox(lines, labelFontSize, padX, padY, 72);
    const bx = p1.x - boxW * 0.5;
    const by = p1.y - boxH * 0.5;
    const dx = p0.x - p1.x;
    const dy = p0.y - p1.y;
    const dist = Math.hypot(dx, dy);
    const showTail = dist > Math.min(boxW, boxH) * 0.45;
    let tailPts = '';
    if (showTail && dist > 1e-3) {
      const exit = intersectBoxBorder(p1.x, p1.y, boxW * 0.5 - 2, boxH * 0.5 - 2, p0.x, p0.y);
      const nx = -dy / dist;
      const ny = dx / dist;
      const baseHalf = Math.min(9, Math.max(5, Math.min(boxW, boxH) * 0.22));
      tailPts = `${p0.x},${p0.y} ${exit.x + nx * baseHalf},${exit.y + ny * baseHalf} ${exit.x - nx * baseHalf},${exit.y - ny * baseHalf}`;
    }

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {showTail && (
          <>
            <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="transparent" strokeWidth={14} />
            <polygon
              data-testid={`callout-tail-${drawing.id}`}
              points={tailPts}
              fill={showBg ? fillRgba : 'rgba(19, 27, 46, 0.92)'}
              stroke={effectiveBorderColor}
              strokeWidth={isSelected ? 1.6 : Math.min(2.2, effectiveStrokeW)}
              strokeLinejoin="round"
            />
          </>
        )}
        <rect
          data-testid={`callout-box-${drawing.id}`}
          x={bx}
          y={by}
          width={boxW}
          height={boxH}
          rx={6}
          fill={showBg ? fillRgba : 'rgba(19, 27, 46, 0.92)'}
          stroke={effectiveBorderColor}
          strokeWidth={isSelected ? 1.6 : Math.min(2.2, effectiveStrokeW)}
          strokeDasharray={dash}
        />
        {renderMultilineText(lines, bx, by, boxW, padX, by + padY + labelFontSize * 0.85, lineHeight)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 6. NOTE (2-Point Pin Marker A + Leader Line + Styled Note Card B)
  // =========================================================================
  if (drawing.tool === 'note') {
    const lines = splitDisplayLines(labelText, 'Note');
    const padX = 10;
    const padY = 7;
    const { width: boxW, height: boxH, lineHeight } = measureMultilineBox(lines, labelFontSize, padX, padY, 68, 16);
    const bx = p1.x - boxW * 0.5;
    const by = p1.y - boxH * 0.5;
    const edgePt = intersectBoxBorder(p1.x, p1.y, boxW * 0.5, boxH * 0.5, p0.x, p0.y);

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <line x1={p0.x} y1={p0.y} x2={edgePt.x} y2={edgePt.y} stroke="transparent" strokeWidth={14} />
        <line
          data-testid={`note-leader-${drawing.id}`}
          x1={p0.x}
          y1={p0.y}
          x2={edgePt.x}
          y2={edgePt.y}
          stroke={strokeColor}
          strokeWidth={Math.max(1.2, Math.min(3, effectiveStrokeW * 0.85))}
          strokeDasharray={dash}
        />
        <circle cx={p0.x} cy={p0.y} r={4.2} fill={strokeColor} fillOpacity={0.28} stroke={strokeColor} strokeWidth={1.4} />
        <rect
          data-testid={`note-box-${drawing.id}`}
          x={bx}
          y={by}
          width={boxW}
          height={boxH}
          rx={6}
          fill={showBg ? fillRgba : 'rgba(19, 27, 46, 0.94)'}
          stroke={effectiveBorderColor}
          strokeWidth={isSelected ? 1.6 : Math.min(2.2, effectiveStrokeW)}
        />
        {/* Crisp Note document icon on left edge of card */}
        <rect
          x={bx + 7}
          y={by + boxH * 0.5 - 5.5}
          width={9}
          height={11}
          rx={1.5}
          fill="none"
          stroke={strokeColor}
          strokeWidth={1.2}
          style={{ pointerEvents: 'none' }}
        />
        <line x1={bx + 9.2} y1={by + boxH * 0.5 - 2} x2={bx + 13.8} y2={by + boxH * 0.5 - 2} stroke={strokeColor} strokeWidth={1} style={{ pointerEvents: 'none' }} />
        <line x1={bx + 9.2} y1={by + boxH * 0.5 + 1.5} x2={bx + 12.8} y2={by + boxH * 0.5 + 1.5} stroke={strokeColor} strokeWidth={1} style={{ pointerEvents: 'none' }} />
        {renderMultilineText(lines, bx, by, boxW, padX, by + padY + labelFontSize * 0.85, lineHeight, 14)}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 7. PRICE NOTE (2-Point Price Anchor A -> Live Price Pill + Optional Note B)
  // =========================================================================
  if (drawing.tool === 'priceNote') {
    const priceStr = formatAnnotationPrice(drawing.points[0].price, effectivePrecision);
    const noteLines = labelText ? splitDisplayLines(labelText, '') : [];
    const padX = 10;
    const padY = 6;
    const pillFontSize = Math.max(11, labelFontSize);
    const pillH = Math.max(22, Math.round(pillFontSize * 1.65));
    const noteMetrics =
      noteLines.length > 0
        ? measureMultilineBox(noteLines, labelFontSize, padX, 5, 68)
        : { width: 0, height: 0, lineHeight: Math.round(labelFontSize * 1.38) };
    const priceW = Math.max(66, Math.ceil(priceStr.length * pillFontSize * 0.68) + padX * 2);
    const boxW = Math.max(priceW, noteMetrics.width);
    const boxH = pillH + (noteLines.length > 0 ? noteMetrics.height : 0);
    const bx = p1.x - boxW * 0.5;
    const by = p1.y - boxH * 0.5;
    const edgePt = intersectBoxBorder(p1.x, p1.y, boxW * 0.5, boxH * 0.5, p0.x, p0.y);

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <line x1={p0.x} y1={p0.y} x2={edgePt.x} y2={edgePt.y} stroke="transparent" strokeWidth={14} />
        <line
          data-testid={`price-note-leader-${drawing.id}`}
          x1={p0.x}
          y1={p0.y}
          x2={edgePt.x}
          y2={edgePt.y}
          stroke={strokeColor}
          strokeWidth={Math.max(1.2, Math.min(3, effectiveStrokeW * 0.85))}
          strokeDasharray={dash}
        />
        <circle cx={p0.x} cy={p0.y} r={4.5} fill={strokeColor} fillOpacity={0.3} stroke={strokeColor} strokeWidth={1.5} />
        <circle cx={p0.x} cy={p0.y} r={2} fill="#FFFFFF" style={{ pointerEvents: 'none' }} />
        <rect
          data-testid={`price-note-box-${drawing.id}`}
          x={bx}
          y={by}
          width={boxW}
          height={boxH}
          rx={6}
          fill={showBg ? fillRgba : 'rgba(19, 27, 46, 0.94)'}
          stroke={effectiveBorderColor}
          strokeWidth={isSelected ? 1.6 : Math.min(2.2, effectiveStrokeW)}
        />
        {/* Live Price Header Band */}
        <rect
          x={bx + 1}
          y={by + 1}
          width={boxW - 2}
          height={pillH - (noteLines.length > 0 ? 1 : 2)}
          rx={5}
          fill={hexToRgba(drawing.color, Math.max(0.86, opacity))}
          style={{ pointerEvents: 'none' }}
        />
        <text
          data-testid={`price-note-value-${drawing.id}`}
          data-custom-drawing-font="true"
          x={bx + boxW * 0.5}
          y={by + pillH * 0.5 + 0.5}
          fill="#FFFFFF"
          fontSize={pillFontSize}
          fontFamily={labelFamily}
          fontWeight={700}
          textAnchor="middle"
          dominantBaseline="central"
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          {priceStr}
        </text>
        {noteLines.length > 0 &&
          renderMultilineText(
            noteLines,
            bx,
            by + pillH,
            boxW,
            padX,
            by + pillH + padY + labelFontSize * 0.78,
            noteMetrics.lineHeight,
          )}
        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  return null;
}
