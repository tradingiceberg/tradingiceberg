/**
 * TradingView-Grade SVG Canvas Renderers for Top 7 Chart Patterns, Elliott Waves & Cycles:
 *  - XABCD Pattern (`xabcdPattern`, 5-point harmonic: X-A-B-C-D with automatic Fib leg ratios)
 *  - Head and Shoulders (`headAndShoulders`, 7-point reversal + automatic Neckline + fill)
 *  - ABCD Pattern (`abcdPattern`, 4-point harmonic AB=CD with live BC/AB, CD/BC, CD/AB ratios)
 *  - Triangle Pattern (`trianglePattern`, 4-point A-B-C-D convergence triangle + fill)
 *  - Elliott Impulse Wave (`elliottImpulse`, 6-point 0-1-2-3-4-5 with degree labels)
 *  - Elliott Correction Wave (`elliottCorrection`, 4-point 0-A-B-C with degree labels)
 *  - Cyclic Lines (`cyclicLines`, 2-point O(1) viewport-bounded repeating vertical cycles)
 */

import React from 'react';
import {
  clipLineSegmentToRect,
  computeHarmonicLegRatio,
  formatElliottWaveLabel,
  hexToRgba,
  type ElliottWaveDegree,
} from '../../../chart-engine';
import type { DrawingRenderContext, DrawingRenderFrame, DrawingRenderInput } from './drawingRenderTypes';

const MAX_CYCLIC_LINES = 180;

function formatRatioPill(r: number | null): string {
  if (r === null || !Number.isFinite(r)) return '';
  return r.toFixed(3);
}

/**
 * Determines whether vertex `idx` is visually a peak (place label ABOVE) or trough (place label BELOW).
 */
function resolveVertexLabelOffsetY(coords: ReadonlyArray<{ x: number; y: number }>, idx: number): number {
  const curr = coords[idx];
  const prev = idx > 0 ? coords[idx - 1] : null;
  const next = idx + 1 < coords.length ? coords[idx + 1] : null;
  if (prev && next) {
    const avgNeighborY = (prev.y + next.y) * 0.5;
    return curr.y <= avgNeighborY ? -14 : 15;
  }
  if (prev) return curr.y <= prev.y ? -14 : 15;
  if (next) return curr.y <= next.y ? -14 : 15;
  return -14;
}

export function renderPatternWaveDrawing(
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
    strokeColor,
    effectiveStrokeW,
    dash,
    isSelected,
    showHandles,
    labelFontSize,
    labelFamily,
    labelColor,
    labelWeight,
    labelStyle,
    selectHandlers,
    renderHandle,
    groupCursor,
  } = frame;
  const { drawingsLocked } = ctx;
  const groupPointerEvents = drawingsLocked || isDraft ? 'none' : 'all';

  const isLogScale = controller.getPriceScaleState?.().scaleMode === 'logarithmic';
  const showBg = drawing.showFill ?? defaults.showFill ?? true;
  const fillCol = drawing.fillColor ?? defaults.fillColor ?? drawing.color;
  const fillOp = drawing.fillOpacity ?? defaults.fillOpacity ?? 0.18;
  const showLabels = drawing.showStats ?? defaults.showStats ?? true;
  const badgeTextCol = drawing.textColor && drawing.textColor !== defaults.textColor ? labelColor : '#FFFFFF';
  const badgeBgCol = hexToRgba(drawing.color, 0.88);
  const ratioPillBg = 'rgba(15, 23, 42, 0.88)';
  const ratioTextCol = drawing.textColor && drawing.textColor !== defaults.textColor ? labelColor : '#E2E8F0';

  const renderVertexBadge = (
    key: string,
    x: number,
    y: number,
    dy: number,
    text: string,
    pillW?: number,
  ) => {
    // Cull vertices that have scrolled off-screen so badges never pile up on viewport edges
    if (x < -24 || x > w + 24 || y < -24 || y > h + 24) return null;
    const clampedX = Math.max(14, Math.min(w - 14, x));
    const clampedY = Math.max(12, Math.min(h - 10, y + dy));
    const boxW = pillW ?? Math.max(18, text.length * (labelFontSize * 0.65) + 10);
    const boxH = Math.max(16, labelFontSize + 5);
    return (
      <g key={key} style={{ pointerEvents: 'none' }}>
        <rect
          x={clampedX - boxW / 2}
          y={clampedY - boxH / 2}
          width={boxW}
          height={boxH}
          rx={3.5}
          fill={badgeBgCol}
        />
        <text
          x={clampedX}
          y={clampedY}
          data-custom-drawing-font="true"
          fill={badgeTextCol}
          fontSize={labelFontSize}
          fontFamily={labelFamily}
          fontWeight={Math.max(600, labelWeight)}
          fontStyle={labelStyle}
          textAnchor="middle"
          dominantBaseline="central"
        >
          {text}
        </text>
      </g>
    );
  };

  const renderRatioBadge = (
    key: string,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    ratioText: string,
  ) => {
    if (!ratioText) return null;
    const mx = (x1 + x2) * 0.5;
    const my = (y1 + y2) * 0.5;
    if (mx < -20 || mx > w + 20 || my < -20 || my > h + 20) return null;
    const boxW = Math.max(36, ratioText.length * 6.3 + 8);
    const boxH = Math.max(15, labelFontSize + 4);
    return (
      <g key={key} data-testid={key} style={{ pointerEvents: 'none' }}>
        <rect
          x={mx - boxW / 2}
          y={my - boxH / 2}
          width={boxW}
          height={boxH}
          rx={3}
          fill={ratioPillBg}
          stroke={hexToRgba(drawing.color, 0.55)}
          strokeWidth={0.8}
        />
        <text
          x={mx}
          y={my}
          data-custom-drawing-font="true"
          fill={ratioTextCol}
          fontSize={Math.max(9.5, labelFontSize - 1)}
          fontFamily={labelFamily}
          fontWeight={600}
          fontStyle={labelStyle}
          textAnchor="middle"
          dominantBaseline="central"
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {ratioText}
        </text>
      </g>
    );
  };

  // =========================================================================
  // 7. CYCLIC LINES (2-Point: O(1) Viewport-Bounded Vertical Repeating Cycles)
  // =========================================================================
  if (drawing.tool === 'cyclicLines') {
    const pt0 = drawing.points[0];
    const pt1 = drawing.points[1];
    if (!pt0 || !pt1) return null;

    let p1 = controller.pointToCoordinate(pt1.timeSec, pt1.price);
    if (!p1) {
      const x1 = controller.timeToCoordinate(pt1.timeSec);
      if (x1 !== null && Number.isFinite(x1)) {
        p1 = { x: x1, y: p0.y };
      }
    }
    if (!p1) return null;

    const rawStep = Math.abs(p1.x - p0.x);
    const stepPx = rawStep < 6 ? 6 : rawStep;
    const anchorX = Math.min(p0.x, p1.x);
    const kStart = Math.ceil((0 - anchorX) / stepPx);
    const kEndRaw = Math.floor((w - anchorX) / stepPx);
    const count = kEndRaw - kStart + 1;
    const stride = count > MAX_CYCLIC_LINES ? Math.ceil(count / MAX_CYCLIC_LINES) : 1;

    const cycleXs: Array<{ k: number; x: number }> = [];
    for (let k = kStart; k <= kEndRaw; k += stride) {
      const x = anchorX + k * stepPx;
      if (Number.isFinite(x) && x >= -2 && x <= w + 2) {
        cycleXs.push({ k, x });
      }
    }

    // Build stable mathematical-parity shaded bands (zero strobe flicker during horizontal pan!)
    const cycleBands: Array<{ k: number; left: number; width: number }> = [];
    if (showBg) {
      const bandStep = stepPx * stride;
      const firstBandK = kStart - stride;
      for (let k = firstBandK; k <= kEndRaw; k += stride) {
        const parityIndex = Math.round(k / stride);
        if (((parityIndex % 2) + 2) % 2 !== 0) continue;
        const x0b = anchorX + k * stepPx;
        const x1b = x0b + bandStep;
        const left = Math.max(0, x0b);
        const right = Math.min(w, x1b);
        if (right > left + 0.5) {
          cycleBands.push({ k, left, width: right - left });
        }
      }
    }

    const cycleSec = Math.abs(Math.round(pt1.timeSec - pt0.timeSec));
    const cycleLabel =
      cycleSec >= 86400
        ? `${(cycleSec / 86400).toFixed(1)}d cycle`
        : cycleSec >= 3600
          ? `${(cycleSec / 3600).toFixed(1)}h cycle`
          : cycleSec >= 60
            ? `${Math.round(cycleSec / 60)}m cycle`
            : `${Math.max(1, cycleSec)}s cycle`;
    const midCycleX = (p0.x + p1.x) * 0.5;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {/* Optional alternating translucent cycle bands (stable parity across pan) */}
        {cycleBands.map((b) => (
          <rect
            key={`cyc-band-${b.k}`}
            data-testid={`cyclic-band-${drawing.id}-${b.k}`}
            x={b.left}
            y={0}
            width={b.width}
            height={h}
            fill={hexToRgba(fillCol, fillOp)}
            stroke="none"
          />
        ))}

        {/* Base cycle reference connector */}
        {Math.max(p0.x, p1.x) >= -20 && Math.min(p0.x, p1.x) <= w + 20 && (
          <line
            x1={p0.x}
            y1={p0.y}
            x2={p1.x}
            y2={p1.y}
            stroke={hexToRgba(drawing.color, 0.75)}
            strokeWidth={1.2}
            strokeDasharray="4 4"
          />
        )}

        {/* Viewport-bounded repeating vertical cycle lines */}
        {cycleXs.map(({ k, x }) => (
          <g key={`cyc-line-${k}`} data-testid={`cyclic-line-${drawing.id}-${k}`}>
            <line x1={x} y1={0} x2={x} y2={h} stroke="transparent" strokeWidth={10} />
            <line
              x1={x}
              y1={0}
              x2={x}
              y2={h}
              stroke={strokeColor}
              strokeWidth={k === 0 || k === 1 ? effectiveStrokeW : Math.max(1, effectiveStrokeW - 0.5)}
              strokeDasharray={dash}
            />
          </g>
        ))}

        {/* Cycle interval pill badge */}
        {showLabels &&
          midCycleX >= -24 &&
          midCycleX <= w + 24 &&
          renderVertexBadge(
            `cyc-lbl-${drawing.id}`,
            midCycleX,
            Math.max(20, Math.min(h - 24, (p0.y + p1.y) * 0.5)),
            -14,
            cycleLabel,
          )}

        {showHandles && renderHandle(p0, 0)}
        {showHandles && renderHandle(p1, 1)}
      </g>
    );
  }

  // Project all available points for multi-point Pattern & Elliott Wave tools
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

  // Fast O(1) viewport culling when entire pattern is scrolled completely off-screen
  const mayExtendBeyondBox =
    drawing.tool === 'headAndShoulders' &&
    (drawing.showMiddleLine ?? defaults.showMiddleLine ?? true) &&
    (Boolean(drawing.extendLeft) || Boolean(drawing.extendRight));
  if (!mayExtendBeyondBox && (maxCX < -40 || minCX > w + 40 || maxCY < -40 || minCY > h + 40)) {
    return null;
  }

  const polylineStr = coords.map((c) => `${c.x},${c.y}`).join(' ');

  // =========================================================================
  // 1. XABCD HARMONIC PATTERN (5-Point: X -> A -> B -> C -> D)
  // =========================================================================
  if (drawing.tool === 'xabcdPattern') {
    const labels = ['X', 'A', 'B', 'C', 'D'];
    const pts = drawing.points;
    const abXa = pts.length >= 3 ? computeHarmonicLegRatio(pts[0].price, pts[1].price, pts[1].price, pts[2].price, isLogScale) : null;
    const bcAb = pts.length >= 4 ? computeHarmonicLegRatio(pts[1].price, pts[2].price, pts[2].price, pts[3].price, isLogScale) : null;
    const cdBc = pts.length >= 5 ? computeHarmonicLegRatio(pts[2].price, pts[3].price, pts[3].price, pts[4].price, isLogScale) : null;
    const adXa = pts.length >= 5 ? computeHarmonicLegRatio(pts[0].price, pts[1].price, pts[1].price, pts[4].price, isLogScale) : null;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {/* Shaded harmonic wing triangles X-A-B and B-C-D */}
        {showBg && coords.length >= 3 && (
          <polygon
            data-testid={`xabcd-wing-1-${drawing.id}`}
            points={`${coords[0].x},${coords[0].y} ${coords[1].x},${coords[1].y} ${coords[2].x},${coords[2].y}`}
            fill={hexToRgba(fillCol, fillOp)}
            stroke="none"
          />
        )}
        {showBg && coords.length >= 5 && (
          <polygon
            data-testid={`xabcd-wing-2-${drawing.id}`}
            points={`${coords[2].x},${coords[2].y} ${coords[3].x},${coords[3].y} ${coords[4].x},${coords[4].y}`}
            fill={hexToRgba(fillCol, fillOp)}
            stroke="none"
          />
        )}

        {/* Dashed harmonic ratio diagonals */}
        {coords.length >= 3 && (
          <line
            x1={coords[0].x}
            y1={coords[0].y}
            x2={coords[2].x}
            y2={coords[2].y}
            stroke={hexToRgba(drawing.color, 0.72)}
            strokeWidth={1.15}
            strokeDasharray="4 3"
          />
        )}
        {coords.length >= 4 && (
          <line
            x1={coords[1].x}
            y1={coords[1].y}
            x2={coords[3].x}
            y2={coords[3].y}
            stroke={hexToRgba(drawing.color, 0.72)}
            strokeWidth={1.15}
            strokeDasharray="4 3"
          />
        )}
        {coords.length >= 5 && (
          <>
            <line
              x1={coords[2].x}
              y1={coords[2].y}
              x2={coords[4].x}
              y2={coords[4].y}
              stroke={hexToRgba(drawing.color, 0.72)}
              strokeWidth={1.15}
              strokeDasharray="4 3"
            />
            <line
              x1={coords[0].x}
              y1={coords[0].y}
              x2={coords[4].x}
              y2={coords[4].y}
              stroke={hexToRgba(drawing.color, 0.78)}
              strokeWidth={1.2}
              strokeDasharray="4 3"
            />
          </>
        )}

        {/* Main solid pattern legs + generous transparent hit stroke */}
        <polyline points={polylineStr} fill="none" stroke="transparent" strokeWidth={12} />
        <polyline
          points={polylineStr}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          strokeLinejoin="round"
        />

        {/* Harmonic Fib ratio pills on diagonals */}
        {showLabels && coords.length >= 3 && renderRatioBadge(`xabcd-ratio-xb-${drawing.id}`, coords[0].x, coords[0].y, coords[2].x, coords[2].y, formatRatioPill(abXa))}
        {showLabels && coords.length >= 4 && renderRatioBadge(`xabcd-ratio-ac-${drawing.id}`, coords[1].x, coords[1].y, coords[3].x, coords[3].y, formatRatioPill(bcAb))}
        {showLabels && coords.length >= 5 && renderRatioBadge(`xabcd-ratio-bd-${drawing.id}`, coords[2].x, coords[2].y, coords[4].x, coords[4].y, formatRatioPill(cdBc))}
        {showLabels && coords.length >= 5 && renderRatioBadge(`xabcd-ratio-xd-${drawing.id}`, coords[0].x, coords[0].y, coords[4].x, coords[4].y, formatRatioPill(adXa))}

        {/* Vertex pills X, A, B, C, D */}
        {showLabels &&
          coords.map((c, idx) =>
            renderVertexBadge(
              `xabcd-v-${drawing.id}-${idx}`,
              c.x,
              c.y,
              resolveVertexLabelOffsetY(coords, idx),
              labels[idx] ?? String(idx),
            ),
          )}

        {showHandles && coords.map((c, idx) => renderHandle(c, idx))}
      </g>
    );
  }

  // =========================================================================
  // 2. HEAD AND SHOULDERS (7-Point: Base -> LS -> NeckL -> Head -> NeckR -> RS -> Base)
  // =========================================================================
  if (drawing.tool === 'headAndShoulders') {
    const showNeckline = drawing.showMiddleLine ?? defaults.showMiddleLine ?? true;
    const extL = Boolean(drawing.extendLeft);
    const extR = Boolean(drawing.extendRight);

    // Compute automatic neckline passing through Neck Left (idx 2) and Neck Right (idx 4)
    let neckSeg: { sx: number; sy: number; ex: number; ey: number } | null = null;
    if (showNeckline && coords.length >= 5) {
      const nL = coords[2];
      const nR = coords[4];
      const dxN = nR.x - nL.x;
      const dyN = nR.y - nL.y;
      if (Math.abs(dxN) > 0.5) {
        const slope = dyN / dxN;
        const minXSpan = Math.min(coords[0].x, nL.x, coords[coords.length - 1].x);
        const maxXSpan = Math.max(coords[0].x, nR.x, coords[coords.length - 1].x);
        const sx0 = minXSpan - 12;
        const sy0 = nL.y + slope * (sx0 - nL.x);
        const ex0 = maxXSpan + 12;
        const ey0 = nL.y + slope * (ex0 - nL.x);
        neckSeg = clipLineSegmentToRect(sx0, sy0, ex0, ey0, extL, extR, -8, -8, w + 8, h + 8);
      } else {
        neckSeg = { sx: nL.x, sy: nL.y, ex: nR.x, ey: nR.y };
      }
    }

    const hsLabels: Record<number, string> = {
      1: 'Left Shoulder',
      3: 'Head',
      5: 'Right Shoulder',
    };

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {/* Shaded shoulder & head zones */}
        {showBg && coords.length >= 3 && (
          <polygon
            points={`${coords[0].x},${coords[0].y} ${coords[1].x},${coords[1].y} ${coords[2].x},${coords[2].y}`}
            fill={hexToRgba(fillCol, fillOp)}
            stroke="none"
          />
        )}
        {showBg && coords.length >= 5 && (
          <polygon
            points={`${coords[2].x},${coords[2].y} ${coords[3].x},${coords[3].y} ${coords[4].x},${coords[4].y}`}
            fill={hexToRgba(fillCol, Math.min(0.65, fillOp * 1.2))}
            stroke="none"
          />
        )}
        {showBg && coords.length >= 7 && (
          <polygon
            points={`${coords[4].x},${coords[4].y} ${coords[5].x},${coords[5].y} ${coords[6].x},${coords[6].y}`}
            fill={hexToRgba(fillCol, fillOp)}
            stroke="none"
          />
        )}

        {/* Automatic Neckline */}
        {neckSeg && (
          <g data-testid={`hs-neckline-${drawing.id}`}>
            <line x1={neckSeg.sx} y1={neckSeg.sy} x2={neckSeg.ex} y2={neckSeg.ey} stroke="transparent" strokeWidth={10} />
            <line
              x1={neckSeg.sx}
              y1={neckSeg.sy}
              x2={neckSeg.ex}
              y2={neckSeg.ey}
              stroke={strokeColor}
              strokeWidth={Math.max(1.5, effectiveStrokeW)}
              strokeDasharray="6 4"
            />
          </g>
        )}

        {/* Contour polyline + hit area */}
        <polyline points={polylineStr} fill="none" stroke="transparent" strokeWidth={12} />
        <polyline
          points={polylineStr}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          strokeLinejoin="round"
        />

        {/* TradingView Left Shoulder / Head / Right Shoulder labels */}
        {showLabels &&
          coords.map((c, idx) => {
            const lbl = hsLabels[idx];
            if (!lbl) return null;
            return renderVertexBadge(
              `hs-lbl-${drawing.id}-${idx}`,
              c.x,
              c.y,
              resolveVertexLabelOffsetY(coords, idx),
              lbl,
            );
          })}

        {showHandles && coords.map((c, idx) => renderHandle(c, idx))}
      </g>
    );
  }

  // =========================================================================
  // 3. ABCD PATTERN (4-Point: A -> B -> C -> D with BC/AB, CD/BC, CD/AB ratios)
  // =========================================================================
  if (drawing.tool === 'abcdPattern') {
    const labels = ['A', 'B', 'C', 'D'];
    const pts = drawing.points;
    const bcAb = pts.length >= 3 ? computeHarmonicLegRatio(pts[0].price, pts[1].price, pts[1].price, pts[2].price, isLogScale) : null;
    const cdBc = pts.length >= 4 ? computeHarmonicLegRatio(pts[1].price, pts[2].price, pts[2].price, pts[3].price, isLogScale) : null;
    const cdAb = pts.length >= 4 ? computeHarmonicLegRatio(pts[0].price, pts[1].price, pts[2].price, pts[3].price, isLogScale) : null;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {showBg && coords.length >= 3 && (
          <polygon
            points={`${coords[0].x},${coords[0].y} ${coords[1].x},${coords[1].y} ${coords[2].x},${coords[2].y}`}
            fill={hexToRgba(fillCol, fillOp * 0.75)}
            stroke="none"
          />
        )}
        {showBg && coords.length >= 4 && (
          <polygon
            points={`${coords[1].x},${coords[1].y} ${coords[2].x},${coords[2].y} ${coords[3].x},${coords[3].y}`}
            fill={hexToRgba(fillCol, fillOp * 0.75)}
            stroke="none"
          />
        )}

        {/* Dashed diagonals A -> C and B -> D */}
        {coords.length >= 3 && (
          <line
            x1={coords[0].x}
            y1={coords[0].y}
            x2={coords[2].x}
            y2={coords[2].y}
            stroke={hexToRgba(drawing.color, 0.72)}
            strokeWidth={1.15}
            strokeDasharray="4 3"
          />
        )}
        {coords.length >= 4 && (
          <line
            x1={coords[1].x}
            y1={coords[1].y}
            x2={coords[3].x}
            y2={coords[3].y}
            stroke={hexToRgba(drawing.color, 0.72)}
            strokeWidth={1.15}
            strokeDasharray="4 3"
          />
        )}

        <polyline points={polylineStr} fill="none" stroke="transparent" strokeWidth={12} />
        <polyline
          points={polylineStr}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveStrokeW}
          strokeDasharray={dash}
          strokeLinejoin="round"
        />

        {showLabels && coords.length >= 3 && renderRatioBadge(`abcd-ratio-ac-${drawing.id}`, coords[0].x, coords[0].y, coords[2].x, coords[2].y, formatRatioPill(bcAb))}
        {showLabels && coords.length >= 4 && renderRatioBadge(`abcd-ratio-bd-${drawing.id}`, coords[1].x, coords[1].y, coords[3].x, coords[3].y, cdAb !== null ? `${formatRatioPill(cdBc)} (${cdAb.toFixed(2)}×AB)` : formatRatioPill(cdBc))}

        {showLabels &&
          coords.map((c, idx) =>
            renderVertexBadge(
              `abcd-v-${drawing.id}-${idx}`,
              c.x,
              c.y,
              resolveVertexLabelOffsetY(coords, idx),
              labels[idx] ?? String(idx),
            ),
          )}

        {showHandles && coords.map((c, idx) => renderHandle(c, idx))}
      </g>
    );
  }

  // =========================================================================
  // 4. TRIANGLE PATTERN (4-Point: A -> B -> C -> D with outer convergence boundaries)
  // =========================================================================
  if (drawing.tool === 'trianglePattern') {
    const labels = ['A', 'B', 'C', 'D'];
    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        {showBg && coords.length >= 3 && (
          <polygon
            points={`${coords[0].x},${coords[0].y} ${coords[1].x},${coords[1].y} ${coords[2].x},${coords[2].y}`}
            fill={hexToRgba(fillCol, fillOp)}
            stroke="none"
          />
        )}
        {showBg && coords.length >= 4 && (
          <polygon
            points={`${coords[1].x},${coords[1].y} ${coords[2].x},${coords[2].y} ${coords[3].x},${coords[3].y}`}
            fill={hexToRgba(fillCol, fillOp)}
            stroke="none"
          />
        )}

        {/* Convergence outer trendlines A -> C and B -> D (+ transparent hit strokes) */}
        {coords.length >= 3 && (
          <>
            <line x1={coords[0].x} y1={coords[0].y} x2={coords[2].x} y2={coords[2].y} stroke="transparent" strokeWidth={10} />
            <line
              x1={coords[0].x}
              y1={coords[0].y}
              x2={coords[2].x}
              y2={coords[2].y}
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
            />
          </>
        )}
        {coords.length >= 4 && (
          <>
            <line x1={coords[1].x} y1={coords[1].y} x2={coords[3].x} y2={coords[3].y} stroke="transparent" strokeWidth={10} />
            <line
              x1={coords[1].x}
              y1={coords[1].y}
              x2={coords[3].x}
              y2={coords[3].y}
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
            />
          </>
        )}

        <polyline points={polylineStr} fill="none" stroke="transparent" strokeWidth={12} />
        <polyline
          points={polylineStr}
          fill="none"
          stroke={hexToRgba(drawing.color, 0.85)}
          strokeWidth={Math.max(1.2, effectiveStrokeW - 0.3)}
          strokeDasharray="4 3"
          strokeLinejoin="round"
        />

        {showLabels &&
          coords.map((c, idx) =>
            renderVertexBadge(
              `tri-v-${drawing.id}-${idx}`,
              c.x,
              c.y,
              resolveVertexLabelOffsetY(coords, idx),
              labels[idx] ?? String(idx),
            ),
          )}

        {showHandles && coords.map((c, idx) => renderHandle(c, idx))}
      </g>
    );
  }

  // =========================================================================
  // 5 & 6. ELLIOTT IMPULSE (1-2-3-4-5) & ELLIOTT CORRECTION (A-B-C)
  // =========================================================================
  if (drawing.tool === 'elliottImpulse' || drawing.tool === 'elliottCorrection') {
    const degree: ElliottWaveDegree =
      drawing.elliottDegree ?? defaults.elliottDegree ?? 'primary';
    const showWaveLines = drawing.showMiddleLine ?? defaults.showMiddleLine ?? true;

    return (
      <g
        key={drawing.id}
        data-testid={`drawing-shape-${drawing.id}`}
        data-selected={isSelected ? 'true' : 'false'}
        {...selectHandlers}
        style={{ pointerEvents: groupPointerEvents, cursor: groupCursor }}
      >
        <polyline points={polylineStr} fill="none" stroke="transparent" strokeWidth={14} />
        {showWaveLines && (
          <polyline
            data-testid={`elliott-lines-${drawing.id}`}
            points={polylineStr}
            fill="none"
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
            strokeLinejoin="round"
          />
        )}

        {showLabels &&
          coords.map((c, idx) => {
            const lbl = formatElliottWaveLabel(drawing.tool as 'elliottImpulse' | 'elliottCorrection', idx, degree);
            return renderVertexBadge(
              `elliott-v-${drawing.id}-${idx}`,
              c.x,
              c.y,
              resolveVertexLabelOffsetY(coords, idx),
              lbl,
            );
          })}

        {showHandles && coords.map((c, idx) => renderHandle(c, idx))}
      </g>
    );
  }

  return null;
}
