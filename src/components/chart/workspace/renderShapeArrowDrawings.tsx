/**
 * TradingView-Grade SVG Canvas Renderers for Brushes, Arrows & Geometric Shapes:
 *  - Highlighter (`highlighter`, wide translucent freehand marker)
 *  - Arrow Marker (`arrowMarker`, bold tapered filled directional arrow)
 *  - Arrow (`arrow`, 2-point directional trend arrow with customizable heads & extensions)
 *  - Arrow Mark Up / Down (`arrowMarkUp`, `arrowMarkDown`, 1-point directional badges)
 *  - Rotated Rectangle (`rotatedRectangle`, 3-point true 90° tilted rectangle)
 *  - Circle (`circle`, 2-point center + radius edge)
 *  - Ellipse (`ellipse`, 3-point major axis + perpendicular minor radius)
 *  - Polyline (`polyline`, multi-point open/closed polygon)
 *  - Triangle (`triangle`, 3-point closed geometric triangle)
 *  - Arc (`arc`, 3-point quadratic Bezier arc passing directly through apex handle C)
 *  - Curve (`curve`, smooth quadratic Bezier passing directly through bend handle C)
 *  - Double Curve (`doubleCurve`, cubic Bezier S-curve with 2 draggable inflection handles)
 */

import React from 'react';
import {
  clipLineSegmentToRect,
  hexToRgba,
} from '../../../chart-engine';
import { getSmoothPathD } from './chartWorkspaceHelpers';
import type { DrawingRenderContext, DrawingRenderFrame, DrawingRenderInput } from './drawingRenderTypes';

function buildArrowHeadPoints(
  tipX: number,
  tipY: number,
  fromX: number,
  fromY: number,
  headLen: number,
  headHalfW: number,
): string | null {
  const dx = tipX - fromX;
  const dy = tipY - fromY;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) return null;
  const ux = dx / len;
  const uy = dy / len;
  const bx = tipX - ux * headLen;
  const by = tipY - uy * headLen;
  const nx = -uy;
  const ny = ux;
  return `${tipX},${tipY} ${bx + nx * headHalfW},${by + ny * headHalfW} ${bx - nx * headHalfW},${by - ny * headHalfW}`;
}

export function renderShapeArrowDrawing(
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
    isItemLocked,
    renderOptionalLabel,
    selectHandlers,
    renderHandle,
    groupCursor,
  } = frame;
  const { drawingsLocked, setSelectedDrawingId, setDragAnchor } = ctx;
  const groupPointerEvents = drawingsLocked || isDraft ? 'none' : 'all';

  const showBg = drawing.showFill ?? defaults.showFill ?? true;
  const fillCol = drawing.fillColor ?? defaults.fillColor ?? drawing.color;
  const fillOp = drawing.fillOpacity ?? defaults.fillOpacity ?? 0.2;
  const fillRgba = showBg ? hexToRgba(fillCol, fillOp) : 'none';

  // =========================================================================
  // 1. HIGHLIGHTER (Wide Semi-Transparent Freehand Marker)
  // =========================================================================
  if (drawing.tool === 'highlighter') {
    const pts = drawing.points
      .map((pt) => controller.pointToCoordinate(pt.timeSec, pt.price))
      .filter((c): c is { x: number; y: number } => Boolean(c));
    if (pts.length < 2) return null;
    // Fast O(1) viewport culling for off-screen highlighter strokes
    let hlMinX = Number.POSITIVE_INFINITY;
    let hlMaxX = Number.NEGATIVE_INFINITY;
    let hlMinY = Number.POSITIVE_INFINITY;
    let hlMaxY = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < pts.length; i += 1) {
      if (pts[i].x < hlMinX) hlMinX = pts[i].x;
      if (pts[i].x > hlMaxX) hlMaxX = pts[i].x;
      if (pts[i].y < hlMinY) hlMinY = pts[i].y;
      if (pts[i].y > hlMaxY) hlMaxY = pts[i].y;
    }
    if (hlMaxX < -60 || hlMinX > w + 60 || hlMaxY < -60 || hlMinY > h + 60) return null;
    const pathD = getSmoothPathD(pts);
    if (!pathD) return null;
    const markerWidth = Math.max(10, effectiveStrokeW * 6);
    const hlOpacity = Math.max(0.12, Math.min(0.85, opacity));
    const hlStroke = hexToRgba(drawing.color, hlOpacity);

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <path
          d={pathD}
          fill="none"
          stroke="transparent"
          strokeWidth={Math.max(18, markerWidth + 4)}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          data-testid={`highlighter-path-${drawing.id}`}
          d={pathD}
          fill="none"
          stroke={hlStroke}
          strokeWidth={markerWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {renderOptionalLabel(pts[0].x, pts[0].y)}
        {showHandles && pts.length >= 2 && (
          <>
            <circle
              data-testid={`drawing-anchor-${drawing.id}-0`}
              cx={pts[0].x}
              cy={pts[0].y}
              r={isSelected ? 5.2 : 4.5}
              fill="#FFFFFF"
              stroke={drawing.color}
              strokeWidth={1.8}
              style={{
                pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
                cursor: isItemLocked ? 'default' : 'grab',
              }}
              onMouseDown={(ev) => {
                if (isItemLocked || isDraft) return;
                ev.stopPropagation();
                setSelectedDrawingId(drawing.id);
                setDragAnchor({ drawingId: drawing.id, pointIndex: 0 });
              }}
            />
            <circle
              data-testid={`drawing-anchor-${drawing.id}-${drawing.points.length - 1}`}
              cx={pts[pts.length - 1].x}
              cy={pts[pts.length - 1].y}
              r={isSelected ? 5.2 : 4.5}
              fill="#FFFFFF"
              stroke={drawing.color}
              strokeWidth={1.8}
              style={{
                pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
                cursor: isItemLocked ? 'default' : 'grab',
              }}
              onMouseDown={(ev) => {
                if (isItemLocked || isDraft) return;
                ev.stopPropagation();
                setSelectedDrawingId(drawing.id);
                setDragAnchor({ drawingId: drawing.id, pointIndex: drawing.points.length - 1 });
              }}
            />
          </>
        )}
      </g>
    );
  }

  // =========================================================================
  // 2 & 3. ARROW MARK UP / ARROW MARK DOWN (1-Point Directional Badges)
  // =========================================================================
  if (drawing.tool === 'arrowMarkUp' || drawing.tool === 'arrowMarkDown') {
    const isUp = drawing.tool === 'arrowMarkUp';
    if (p0.x < -40 || p0.x > w + 40 || p0.y < -40 || p0.y > h + 40) return null;
    const scale = 0.85 + Math.max(1, Math.min(4, effectiveStrokeW)) * 0.16;
    const headW = 9.5 * scale;
    const headH = 10 * scale;
    const shaftW = 4.2 * scale;
    const shaftH = 11 * scale;
    const polyPts = isUp
      ? [
          `${p0.x},${p0.y}`,
          `${p0.x + headW},${p0.y + headH}`,
          `${p0.x + shaftW},${p0.y + headH}`,
          `${p0.x + shaftW},${p0.y + headH + shaftH}`,
          `${p0.x - shaftW},${p0.y + headH + shaftH}`,
          `${p0.x - shaftW},${p0.y + headH}`,
          `${p0.x - headW},${p0.y + headH}`,
        ].join(' ')
      : [
          `${p0.x},${p0.y}`,
          `${p0.x + headW},${p0.y - headH}`,
          `${p0.x + shaftW},${p0.y - headH}`,
          `${p0.x + shaftW},${p0.y - headH - shaftH}`,
          `${p0.x - shaftW},${p0.y - headH - shaftH}`,
          `${p0.x - shaftW},${p0.y - headH}`,
          `${p0.x - headW},${p0.y - headH}`,
        ].join(' ');

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <circle cx={p0.x} cy={isUp ? p0.y + 10 : p0.y - 10} r={18} fill="transparent" />
        <polygon
          data-testid={`arrow-mark-${isUp ? 'up' : 'down'}-${drawing.id}`}
          points={polyPts}
          fill={strokeColor}
          stroke={isSelected ? '#FFFFFF' : 'rgba(11,14,20,0.65)'}
          strokeWidth={isSelected ? 1.4 : 0.9}
          strokeLinejoin="round"
        />
        {renderOptionalLabel(p0.x, isUp ? p0.y + headH + shaftH + 10 : p0.y - headH - shaftH - 6)}
        {showHandles && renderHandle(p0, 0)}
      </g>
    );
  }

  // Project remaining multi-point coordinates & compute bounding box for O(1) viewport culling
  const coords: Array<{ x: number; y: number }> = [];
  let minCX = Number.POSITIVE_INFINITY;
  let maxCX = Number.NEGATIVE_INFINITY;
  let minCY = Number.POSITIVE_INFINITY;
  let maxCY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < drawing.points.length; i += 1) {
    const pt = drawing.points[i];
    const c = i === 0 ? p0 : controller.pointToCoordinate(pt.timeSec, pt.price);
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return null;
    if (c.x < minCX) minCX = c.x;
    if (c.x > maxCX) maxCX = c.x;
    if (c.y < minCY) minCY = c.y;
    if (c.y > maxCY) maxCY = c.y;
    coords.push(c);
  }
  if (coords.length < 2) return null;

  const c0 = coords[0];
  const c1 = coords[1];

  // Cull non-extending multi-point shapes completely outside viewport (circle & ellipse handle own radius bounds)
  const mayExtendOffscreen =
    (drawing.tool === 'arrow' && (Boolean(drawing.extendLeft) || Boolean(drawing.extendRight))) ||
    drawing.tool === 'circle' ||
    drawing.tool === 'ellipse' ||
    drawing.tool === 'rotatedRectangle';
  if (!mayExtendOffscreen && (maxCX < -60 || minCX > w + 60 || maxCY < -60 || minCY > h + 60)) {
    return null;
  }

  // =========================================================================
  // 4. ARROW (2-Point Directional Trendline Arrow)
  // =========================================================================
  if (drawing.tool === 'arrow') {
    const extL = Boolean(drawing.extendLeft);
    const extR = Boolean(drawing.extendRight);
    const seg = clipLineSegmentToRect(c0.x, c0.y, c1.x, c1.y, extL, extR, -12, -12, w + 12, h + 12);
    if (!seg) return null;
    const headLen = Math.max(10, effectiveStrokeW * 4.5 + 4);
    const headHalfW = Math.max(4.5, effectiveStrokeW * 2.1 + 1.5);
    const showEndHead = drawing.arrowEnd ?? defaults.arrowEnd ?? true;
    const showStartHead = Boolean(drawing.arrowStart);
    const c1OnScreen = c1.x >= -24 && c1.x <= w + 24 && c1.y >= -24 && c1.y <= h + 24;
    const c0OnScreen = c0.x >= -24 && c0.x <= w + 24 && c0.y >= -24 && c0.y <= h + 24;
    const endHead = showEndHead && c1OnScreen ? buildArrowHeadPoints(c1.x, c1.y, c0.x, c0.y, headLen, headHalfW) : null;
    const startHead = showStartHead && c0OnScreen ? buildArrowHeadPoints(c0.x, c0.y, c1.x, c1.y, headLen, headHalfW) : null;

    // Trim shaft slightly inward behind arrowhead tips (when not extended) for a crisp TradingView point
    let lineSx = seg.sx;
    let lineSy = seg.sy;
    let lineEx = seg.ex;
    let lineEy = seg.ey;
    const segLen = Math.hypot(c1.x - c0.x, c1.y - c0.y);
    if (segLen > headLen * 1.2) {
      const ux = (c1.x - c0.x) / segLen;
      const uy = (c1.y - c0.y) / segLen;
      const trim = headLen * 0.6;
      const p0IsLeft = c0.x <= c1.x;
      const endExtended = p0IsLeft ? extR : extL;
      const startExtended = p0IsLeft ? extL : extR;
      if (showEndHead && !endExtended && Math.hypot(lineEx - c1.x, lineEy - c1.y) < 1) {
        lineEx -= ux * trim;
        lineEy -= uy * trim;
      }
      if (showStartHead && !startExtended && Math.hypot(lineSx - c0.x, lineSy - c0.y) < 1) {
        lineSx += ux * trim;
        lineSy += uy * trim;
      }
    }

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <line x1={seg.sx} y1={seg.sy} x2={seg.ex} y2={seg.ey} stroke="transparent" strokeWidth={14} />
        <line
          x1={lineSx}
          y1={lineSy}
          x2={lineEx}
          y2={lineEy}
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          strokeLinecap="round"
        />
        {endHead && <polygon data-testid={`arrow-head-end-${drawing.id}`} points={endHead} fill={strokeColor} />}
        {startHead && <polygon data-testid={`arrow-head-start-${drawing.id}`} points={startHead} fill={strokeColor} />}
        {renderOptionalLabel((c0.x + c1.x) * 0.5, (c0.y + c1.y) * 0.5)}
        {showHandles && renderHandle(c0, 0)}
        {showHandles && renderHandle(c1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 5. ARROW MARKER (2-Point Bold Tapered Filled Directional Marker)
  // =========================================================================
  if (drawing.tool === 'arrowMarker') {
    const dx = c1.x - c0.x;
    const dy = c1.y - c0.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return null;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const headLen = Math.min(len * 0.45, Math.max(14, effectiveStrokeW * 5 + 6));
    const headHalfW = Math.max(7, effectiveStrokeW * 2.8 + 3);
    const shaftHalfW = Math.max(2.6, effectiveStrokeW * 1.15);
    const tailHalfW = Math.max(1.2, shaftHalfW * 0.42);
    const neckX = c1.x - ux * headLen;
    const neckY = c1.y - uy * headLen;
    const polyPts = [
      `${c0.x + nx * tailHalfW},${c0.y + ny * tailHalfW}`,
      `${neckX + nx * shaftHalfW},${neckY + ny * shaftHalfW}`,
      `${neckX + nx * headHalfW},${neckY + ny * headHalfW}`,
      `${c1.x},${c1.y}`,
      `${neckX - nx * headHalfW},${neckY - ny * headHalfW}`,
      `${neckX - nx * shaftHalfW},${neckY - ny * shaftHalfW}`,
      `${c0.x - nx * tailHalfW},${c0.y - ny * tailHalfW}`,
    ].join(' ');

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <line x1={c0.x} y1={c0.y} x2={c1.x} y2={c1.y} stroke="transparent" strokeWidth={18} />
        <polygon
          data-testid={`arrow-marker-body-${drawing.id}`}
          points={polyPts}
          fill={hexToRgba(drawing.color, Math.max(0.25, opacity))}
          stroke={isSelected ? '#FFFFFF' : strokeColor}
          strokeWidth={isSelected ? 1.4 : 0.8}
          strokeLinejoin="round"
        />
        {renderOptionalLabel((c0.x + c1.x) * 0.5, (c0.y + c1.y) * 0.5)}
        {showHandles && renderHandle(c0, 0)}
        {showHandles && renderHandle(c1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 6. CIRCLE (2-Point: Center A + Radius Edge B)
  // =========================================================================
  if (drawing.tool === 'circle') {
    const r = Math.max(2, Math.hypot(c1.x - c0.x, c1.y - c0.y));
    if (c0.x + r < -40 || c0.x - r > w + 40 || c0.y + r < -40 || c0.y - r > h + 40) return null;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <circle
          data-testid={`circle-body-${drawing.id}`}
          cx={c0.x}
          cy={c0.y}
          r={r}
          fill={fillRgba}
          stroke="transparent"
          strokeWidth={12}
          style={{ pointerEvents: showBg ? 'all' : 'stroke' }}
        />
        <circle
          cx={c0.x}
          cy={c0.y}
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          style={{ pointerEvents: 'none' }}
        />
        {(isDraft || isSelected) && (
          <line
            x1={c0.x}
            y1={c0.y}
            x2={c1.x}
            y2={c1.y}
            stroke={hexToRgba(drawing.color, 0.55)}
            strokeWidth={1}
            strokeDasharray="3 3"
            style={{ pointerEvents: 'none' }}
          />
        )}
        {renderOptionalLabel(c0.x, c0.y)}
        {showHandles && renderHandle(c0, 0)}
        {showHandles && renderHandle(c1, 1)}
      </g>
    );
  }

  // =========================================================================
  // 7. ROTATED RECTANGLE (3-Point: A -> B Edge + C Perpendicular Opposite Edge)
  // =========================================================================
  if (drawing.tool === 'rotatedRectangle') {
    if (coords.length < 3) {
      return (
        <g key={drawing.id} data-testid={`drawing-shape-${drawing.id}`} style={{ pointerEvents: 'none' }}>
          <line x1={c0.x} y1={c0.y} x2={c1.x} y2={c1.y} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray="4 4" />
          {renderHandle(c0, 0)}
          {renderHandle(c1, 1)}
        </g>
      );
    }
    const c2 = coords[2];
    const abX = c1.x - c0.x;
    const abY = c1.y - c0.y;
    const abLen = Math.hypot(abX, abY);
    let vx = c2.x - c0.x;
    let vy = c2.y - c0.y;
    if (abLen > 1e-3) {
      const nx = -abY / abLen;
      const ny = abX / abLen;
      const perpDist = vx * nx + vy * ny;
      vx = nx * perpDist;
      vy = ny * perpDist;
    }
    const pA = c0;
    const pB = c1;
    const pC = { x: c1.x + vx, y: c1.y + vy };
    const pD = { x: c0.x + vx, y: c0.y + vy };
    const rrMinX = Math.min(pA.x, pB.x, pC.x, pD.x);
    const rrMaxX = Math.max(pA.x, pB.x, pC.x, pD.x);
    const rrMinY = Math.min(pA.y, pB.y, pC.y, pD.y);
    const rrMaxY = Math.max(pA.y, pB.y, pC.y, pD.y);
    if (rrMaxX < -60 || rrMinX > w + 60 || rrMaxY < -60 || rrMinY > h + 60) return null;
    const polyPts = `${pA.x},${pA.y} ${pB.x},${pB.y} ${pC.x},${pC.y} ${pD.x},${pD.y}`;
    const cx = (pA.x + pB.x + pC.x + pD.x) * 0.25;
    const cy = (pA.y + pB.y + pC.y + pD.y) * 0.25;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <polygon
          data-testid={`rotated-rect-body-${drawing.id}`}
          points={polyPts}
          fill={fillRgba}
          stroke="transparent"
          strokeWidth={12}
          style={{ pointerEvents: showBg ? 'all' : 'stroke' }}
        />
        <polygon
          points={polyPts}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          strokeLinejoin="miter"
          style={{ pointerEvents: 'none' }}
        />
        {renderOptionalLabel(cx, cy)}
        {showHandles && renderHandle(c0, 0)}
        {showHandles && renderHandle(c1, 1)}
        {showHandles && renderHandle(c2, 2)}
      </g>
    );
  }

  // =========================================================================
  // 8. ELLIPSE (3-Point: Major Axis A <-> B + Minor Radius Point C)
  // =========================================================================
  if (drawing.tool === 'ellipse') {
    const cx = (c0.x + c1.x) * 0.5;
    const cy = (c0.y + c1.y) * 0.5;
    const dx = c1.x - c0.x;
    const dy = c1.y - c0.y;
    const rx = Math.max(2, Math.hypot(dx, dy) * 0.5);
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;

    if (coords.length < 3) {
      const previewRy = Math.max(2, rx * 0.45);
      return (
        <g key={drawing.id} data-testid={`drawing-shape-${drawing.id}`} style={{ pointerEvents: 'none' }}>
          <line x1={c0.x} y1={c0.y} x2={c1.x} y2={c1.y} stroke={hexToRgba(drawing.color, 0.7)} strokeWidth={1.2} strokeDasharray="4 4" />
          <ellipse
            cx={cx}
            cy={cy}
            rx={rx}
            ry={previewRy}
            transform={`rotate(${angleDeg} ${cx} ${cy})`}
            fill={fillRgba}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray="4 4"
          />
          {renderHandle(c0, 0)}
          {renderHandle(c1, 1)}
        </g>
      );
    }

    const c2 = coords[2];
    const axisLen = Math.hypot(dx, dy);
    let ry = Math.hypot(c2.x - cx, c2.y - cy);
    if (axisLen > 1e-3) {
      const nx = -dy / axisLen;
      const ny = dx / axisLen;
      ry = Math.abs((c2.x - cx) * nx + (c2.y - cy) * ny);
    }
    ry = Math.max(2, ry);
    const maxR = Math.max(rx, ry);
    if (cx + maxR < -60 || cx - maxR > w + 60 || cy + maxR < -60 || cy - maxR > h + 60) return null;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <ellipse
          data-testid={`ellipse-body-${drawing.id}`}
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          transform={`rotate(${angleDeg} ${cx} ${cy})`}
          fill={fillRgba}
          stroke="transparent"
          strokeWidth={12}
          style={{ pointerEvents: showBg ? 'all' : 'stroke' }}
        />
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          transform={`rotate(${angleDeg} ${cx} ${cy})`}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          style={{ pointerEvents: 'none' }}
        />
        {renderOptionalLabel(cx, cy)}
        {showHandles && renderHandle(c0, 0)}
        {showHandles && renderHandle(c1, 1)}
        {showHandles && renderHandle(c2, 2)}
      </g>
    );
  }

  // =========================================================================
  // 9. TRIANGLE (3-Point Closed Geometric Triangle A-B-C)
  // =========================================================================
  if (drawing.tool === 'triangle') {
    if (coords.length < 3) {
      return (
        <g key={drawing.id} data-testid={`drawing-shape-${drawing.id}`} style={{ pointerEvents: 'none' }}>
          <line x1={c0.x} y1={c0.y} x2={c1.x} y2={c1.y} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray="4 4" />
          {renderHandle(c0, 0)}
          {renderHandle(c1, 1)}
        </g>
      );
    }
    const c2 = coords[2];
    const polyPts = `${c0.x},${c0.y} ${c1.x},${c1.y} ${c2.x},${c2.y}`;
    const cx = (c0.x + c1.x + c2.x) / 3;
    const cy = (c0.y + c1.y + c2.y) / 3;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <polygon
          data-testid={`triangle-body-${drawing.id}`}
          points={polyPts}
          fill={fillRgba}
          stroke="transparent"
          strokeWidth={12}
          style={{ pointerEvents: showBg ? 'all' : 'stroke' }}
        />
        <polygon
          points={polyPts}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          strokeLinejoin="round"
          style={{ pointerEvents: 'none' }}
        />
        {renderOptionalLabel(cx, cy)}
        {showHandles && renderHandle(c0, 0)}
        {showHandles && renderHandle(c1, 1)}
        {showHandles && renderHandle(c2, 2)}
      </g>
    );
  }

  // =========================================================================
  // 10. POLYLINE (Multi-Point Open Polyline / Closed Filled Polygon)
  // =========================================================================
  if (drawing.tool === 'polyline') {
    const first = coords[0];
    const last = coords[coords.length - 1];
    const isClosed =
      !isDraft &&
      coords.length >= 3 &&
      (Math.hypot(last.x - first.x, last.y - first.y) <= 14 || Boolean(drawing.showFill));
    const ptsStr = coords.map((c) => `${c.x},${c.y}`).join(' ');
    const avgX = coords.reduce((s, c) => s + c.x, 0) / coords.length;
    const avgY = coords.reduce((s, c) => s + c.y, 0) / coords.length;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {isClosed && showBg && (
          <polygon
            data-testid={`polyline-fill-${drawing.id}`}
            points={ptsStr}
            fill={fillRgba}
            stroke="none"
          />
        )}
        {isClosed ? (
          <>
            <polygon points={ptsStr} fill="none" stroke="transparent" strokeWidth={12} />
            <polygon
              points={ptsStr}
              fill="none"
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
              strokeLinejoin="round"
              style={{ pointerEvents: 'none' }}
            />
          </>
        ) : (
          <>
            <polyline points={ptsStr} fill="none" stroke="transparent" strokeWidth={12} />
            <polyline
              points={ptsStr}
              fill="none"
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
              strokeLinejoin="round"
              strokeLinecap="round"
              style={{ pointerEvents: 'none' }}
            />
          </>
        )}
        {renderOptionalLabel(avgX, avgY)}
        {showHandles && coords.map((c, idx) => renderHandle(c, idx))}
      </g>
    );
  }

  // =========================================================================
  // 11 & 12. ARC (3-Point) & CURVE (2-Click Auto-Control -> 3 Points)
  // Both use Q = 2*C - 0.5*(A + B) so the quadratic Bezier passes DIRECTLY through handle C!
  // =========================================================================
  if (drawing.tool === 'arc' || drawing.tool === 'curve') {
    let apex: { x: number; y: number };
    const hasControlPoint = coords.length >= 3;
    if (hasControlPoint) {
      apex = coords[2];
    } else {
      // Live preview bow while dragging A -> B
      const mx = (c0.x + c1.x) * 0.5;
      const my = (c0.y + c1.y) * 0.5;
      const dx = c1.x - c0.x;
      const dy = c1.y - c0.y;
      const len = Math.hypot(dx, dy);
      const bow = drawing.tool === 'arc' ? 0 : Math.max(18, len * 0.22);
      const nx = len > 1e-3 ? -dy / len : 0;
      const ny = len > 1e-3 ? dx / len : -1;
      apex = { x: mx + nx * bow, y: my + ny * bow };
    }
    const qx = 2 * apex.x - 0.5 * (c0.x + c1.x);
    const qy = 2 * apex.y - 0.5 * (c0.y + c1.y);
    const curveD = `M ${c0.x} ${c0.y} Q ${qx} ${qy} ${c1.x} ${c1.y}`;
    const fillD = `${curveD} Z`;
    const headLen = Math.max(9, effectiveStrokeW * 4 + 3);
    const headHalfW = Math.max(4, effectiveStrokeW * 1.9 + 1.2);
    const endHead = drawing.arrowEnd ? buildArrowHeadPoints(c1.x, c1.y, qx, qy, headLen, headHalfW) : null;
    const startHead = drawing.arrowStart ? buildArrowHeadPoints(c0.x, c0.y, qx, qy, headLen, headHalfW) : null;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {showBg && (hasControlPoint || drawing.tool === 'curve') && (
          <path d={fillD} fill={fillRgba} stroke="none" />
        )}
        <path d={curveD} fill="none" stroke="transparent" strokeWidth={14} strokeLinecap="round" />
        <path
          data-testid={`${drawing.tool}-path-${drawing.id}`}
          d={curveD}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          strokeLinecap="round"
        />
        {endHead && <polygon points={endHead} fill={strokeColor} />}
        {startHead && <polygon points={startHead} fill={strokeColor} />}
        {renderOptionalLabel(apex.x, apex.y - 8)}
        {showHandles && renderHandle(c0, 0)}
        {showHandles && renderHandle(c1, 1)}
        {showHandles && hasControlPoint && renderHandle(apex, 2)}
      </g>
    );
  }

  // =========================================================================
  // 13. DOUBLE CURVE (Cubic Bezier S-Curve with 2 Draggable Control Handles)
  // =========================================================================
  if (drawing.tool === 'doubleCurve') {
    let ctrl1: { x: number; y: number };
    let ctrl2: { x: number; y: number };
    const hasControls = coords.length >= 4;
    if (hasControls) {
      ctrl1 = coords[2];
      ctrl2 = coords[3];
    } else {
      const dx = c1.x - c0.x;
      const dy = c1.y - c0.y;
      const len = Math.hypot(dx, dy);
      const bow = Math.max(20, len * 0.28);
      const nx = len > 1e-3 ? -dy / len : 0;
      const ny = len > 1e-3 ? dx / len : -1;
      ctrl1 = { x: c0.x + dx * 0.33 + nx * bow, y: c0.y + dy * 0.33 + ny * bow };
      ctrl2 = { x: c0.x + dx * 0.67 - nx * bow, y: c0.y + dy * 0.67 - ny * bow };
    }
    const cubicD = `M ${c0.x} ${c0.y} C ${ctrl1.x} ${ctrl1.y} ${ctrl2.x} ${ctrl2.y} ${c1.x} ${c1.y}`;
    const headLen = Math.max(9, effectiveStrokeW * 4 + 3);
    const headHalfW = Math.max(4, effectiveStrokeW * 1.9 + 1.2);
    const endHead = drawing.arrowEnd ? buildArrowHeadPoints(c1.x, c1.y, ctrl2.x, ctrl2.y, headLen, headHalfW) : null;
    const startHead = drawing.arrowStart ? buildArrowHeadPoints(c0.x, c0.y, ctrl1.x, ctrl1.y, headLen, headHalfW) : null;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {showHandles && hasControls && (
          <>
            <line x1={c0.x} y1={c0.y} x2={ctrl1.x} y2={ctrl1.y} stroke={hexToRgba(drawing.color, 0.45)} strokeWidth={1} strokeDasharray="3 3" style={{ pointerEvents: 'none' }} />
            <line x1={c1.x} y1={c1.y} x2={ctrl2.x} y2={ctrl2.y} stroke={hexToRgba(drawing.color, 0.45)} strokeWidth={1} strokeDasharray="3 3" style={{ pointerEvents: 'none' }} />
          </>
        )}
        <path d={cubicD} fill="none" stroke="transparent" strokeWidth={14} strokeLinecap="round" />
        <path
          data-testid={`doubleCurve-path-${drawing.id}`}
          d={cubicD}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          strokeLinecap="round"
        />
        {endHead && <polygon points={endHead} fill={strokeColor} />}
        {startHead && <polygon points={startHead} fill={strokeColor} />}
        {renderOptionalLabel((c0.x + c1.x) * 0.5, (c0.y + c1.y) * 0.5 - 8)}
        {showHandles && renderHandle(c0, 0)}
        {showHandles && renderHandle(c1, 1)}
        {showHandles && hasControls && renderHandle(ctrl1, 2)}
        {showHandles && hasControls && renderHandle(ctrl2, 3)}
      </g>
    );
  }

  return null;
}
