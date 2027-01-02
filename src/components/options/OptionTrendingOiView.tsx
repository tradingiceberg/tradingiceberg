import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BarChart2, Flame, ShieldAlert, TrendingDown, TrendingUp } from 'lucide-react';
import type { OptionChainSnapshot, OptionStrikeRow } from '../../types/market';
import {
  computeWindowOiChangeStrikes,
  detectTrendingOiSentiment,
  detectWriterTraps,
  pickDefaultMultiStrikes,
  resampleTrendingOiPoints,
  type TrendingOiPoint,
} from './optionAnalyticsEngine';

export interface OptionTrendingOiViewProps {
  data: OptionChainSnapshot | null;
  history: readonly TrendingOiPoint[];
  underlying: string;
  currencySymbol: string;
  isNseMode: boolean;
  isDark: boolean;
  onInspectStrike?: (strike: number, side: 'CALL' | 'PUT') => void;
}

function fmtSignedOi(val: number, isNse: boolean): string {
  if (!Number.isFinite(val)) return '0';
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (isNse) {
    if (abs >= 10_000_000) return `${sign}${(abs / 10_000_000).toFixed(2)}Cr`;
    if (abs >= 100_000) return `${sign}${(abs / 100_000).toFixed(2)}L`;
    if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  } else if (abs >= 1_000) {
    return `${sign}${(abs / 1_000).toFixed(1)}K`;
  }
  return `${sign}${Math.round(abs).toLocaleString()}`;
}

function fmtTimeIst(tsMs: number, isNse: boolean): string {
  const shifted = isNse ? new Date(tsMs + 19_800_000) : new Date(tsMs);
  return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
}

export const OptionTrendingOiView: React.FC<OptionTrendingOiViewProps> = React.memo(({
  data,
  history,
  underlying,
  currencySymbol,
  isNseMode,
  isDark,
  onInspectStrike,
}) => {
  const [subMode, setSubMode] = useState<'trending' | 'window-oi' | 'multi-strike' | 'traps'>('trending');
  const [intervalMin, setIntervalMin] = useState<1 | 3 | 5 | 15>(5);
  const [windowOiMin, setWindowOiMin] = useState<15 | 30 | 60>(15);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [selectedStrikes, setSelectedStrikes] = useState<number[]>([]);

  const strikes = data?.strikes ?? [];
  const chainKey = `${data?.provider ?? ''}|${data?.underlying ?? underlying}|${data?.selectedExpiry ?? ''}`;
  useEffect(() => {
    setSelectedStrikes(pickDefaultMultiStrikes(strikes, 5));
  }, [chainKey, strikes.length > 0]);

  const points = useMemo(
    () => resampleTrendingOiPoints(history, intervalMin),
    [history, intervalMin],
  );
  const sentiment = useMemo(() => detectTrendingOiSentiment(points), [points]);
  const traps = useMemo(() => detectWriterTraps(data), [data]);
  const windowOi = useMemo(
    () => computeWindowOiChangeStrikes(history, windowOiMin, data),
    [history, windowOiMin, data],
  );

  const multiStrikeRows = useMemo<OptionStrikeRow[]>(() => {
    if (!strikes.length) return [];
    const wanted = new Set(selectedStrikes);
    const picked = strikes.filter((s) => wanted.has(s.strike));
    return picked.length > 0 ? picked : strikes.slice(0, 5);
  }, [strikes, selectedStrikes]);

  const toggleStrikeSelection = (strike: number) => {
    setSelectedStrikes((prev) => {
      if (prev.includes(strike)) {
        return prev.length > 1 ? prev.filter((k) => k !== strike) : prev;
      }
      if (prev.length >= 6) {
        return [...prev.slice(1), strike].sort((a, b) => a - b);
      }
      return [...prev, strike].sort((a, b) => a - b);
    });
  };

  const palette = {
    bg: isDark ? '#0B0E14' : '#F8FAFC',
    panel: isDark ? '#131722' : '#FFFFFF',
    border: isDark ? 'rgba(255,255,255,0.09)' : '#E2E8F0',
    text: isDark ? '#E2E8F0' : '#0F172A',
    sub: isDark ? '#94A3B8' : '#64748B',
    grid: isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)',
  };

  // Trending OI Dual-Axis Chart Geometry
  const svgW = 860;
  const svgH = 260;
  const padL = 66;
  const padR = 64;
  const padT = 18;
  const padB = 28;
  const innerW = svgW - padL - padR;
  const innerH = svgH - padT - padB;

  const trendGeom = useMemo(() => {
    if (points.length === 0) return null;
    let minOi = 0;
    let maxOi = 0;
    let minSpot = Infinity;
    let maxSpot = -Infinity;
    for (const p of points) {
      minOi = Math.min(minOi, p.totalCallOiChg, p.totalPutOiChg, p.netOiDiff);
      maxOi = Math.max(maxOi, p.totalCallOiChg, p.totalPutOiChg, p.netOiDiff);
      if (p.spotPrice > 0) {
        minSpot = Math.min(minSpot, p.spotPrice);
        maxSpot = Math.max(maxSpot, p.spotPrice);
      }
    }
    const oiPad = Math.max(100, (maxOi - minOi) * 0.14);
    minOi -= oiPad;
    maxOi += oiPad;
    const oiSpan = Math.max(1, maxOi - minOi);

    if (!Number.isFinite(minSpot) || !Number.isFinite(maxSpot)) {
      minSpot = 0;
      maxSpot = 1;
    }
    const spotPad = Math.max(1, (maxSpot - minSpot) * 0.12);
    minSpot -= spotPad;
    maxSpot += spotPad;
    const spotSpan = Math.max(1, maxSpot - minSpot);

    const xFor = (idx: number) =>
      points.length === 1 ? padL + innerW / 2 : padL + (idx / (points.length - 1)) * innerW;
    const yOi = (val: number) => padT + ((maxOi - val) / oiSpan) * innerH;
    const ySpot = (val: number) => padT + ((maxSpot - val) / spotSpan) * innerH;
    const zeroY = yOi(0);

    const callLine = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yOi(p.totalCallOiChg).toFixed(1)}`).join(' ');
    const putLine = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yOi(p.totalPutOiChg).toFixed(1)}`).join(' ');
    const spotLine = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${ySpot(p.spotPrice).toFixed(1)}`).join(' ');

    return { minOi, maxOi, minSpot, maxSpot, xFor, yOi, ySpot, zeroY, callLine, putLine, spotLine };
  }, [points, innerW, innerH]);

  const hovered = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : points[points.length - 1] ?? null;

  if (!data || !strikes.length) {
    return (
      <div
        data-testid="option-trending-oi-view"
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: palette.sub,
          fontSize: 13,
          padding: 24,
        }}
      >
        Load an Option Chain first to track intraday Trending OI, Multi-Strike OI &amp; Writer Traps.
      </div>
    );
  }

  return (
    <div
      data-testid="option-trending-oi-view"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '12px 14px',
        overflowY: 'auto',
        backgroundColor: palette.bg,
        color: palette.text,
      }}
    >
      {/* Mode Switcher + Interval Strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          padding: '8px 12px',
          borderRadius: 8,
          backgroundColor: palette.panel,
          border: `1px solid ${palette.border}`,
        }}
      >
        <div style={{ display: 'inline-flex', padding: 2, borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, gap: 2 }}>
          {(
            [
              { id: 'trending' as const, label: 'Trending OI', testId: 'opt-toi-mode-trending' },
              { id: 'window-oi' as const, label: '15m / 30m / 1h OI', testId: 'opt-toi-mode-window' },
              { id: 'multi-strike' as const, label: 'Multi-Strike OI', testId: 'opt-toi-mode-multistrike' },
              { id: 'traps' as const, label: `Writer Traps (${traps.length})`, testId: 'opt-toi-mode-traps' },
            ]
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              data-testid={m.testId}
              onClick={() => setSubMode(m.id)}
              style={{
                padding: '4px 10px',
                borderRadius: 5,
                border: 'none',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
                backgroundColor: subMode === m.id ? '#2563EB' : 'transparent',
                color: subMode === m.id ? '#FFFFFF' : palette.sub,
              }}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span
            data-testid="opt-toi-sentiment-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 9px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 700,
              color: sentiment.color,
              backgroundColor: `${sentiment.color}1F`,
            }}
          >
            {sentiment.bias === 'BULLISH' ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
            {sentiment.label}
          </span>

          {subMode === 'window-oi' && (
            <div style={{ display: 'inline-flex', padding: 2, borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, gap: 2 }}>
              {([15, 30, 60] as const).map((wm) => (
                <button
                  key={wm}
                  type="button"
                  data-testid={`opt-toi-window-${wm}m`}
                  onClick={() => setWindowOiMin(wm)}
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    border: 'none',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    backgroundColor: windowOiMin === wm ? '#2563EB' : 'transparent',
                    color: windowOiMin === wm ? '#FFFFFF' : palette.sub,
                  }}
                >
                  {wm === 60 ? '1h' : `${wm}m`}
                </button>
              ))}
            </div>
          )}

          {subMode === 'trending' && (
            <div style={{ display: 'inline-flex', padding: 2, borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, gap: 2 }}>
              {([1, 3, 5, 15] as const).map((iv) => (
                <button
                  key={iv}
                  type="button"
                  data-testid={`opt-toi-iv-${iv}m`}
                  onClick={() => setIntervalMin(iv)}
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    border: 'none',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    backgroundColor: intervalMin === iv ? '#2563EB' : 'transparent',
                    color: intervalMin === iv ? '#FFFFFF' : palette.sub,
                  }}
                >
                  {iv}m
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Intraday Flip Banner */}
      {sentiment.flipDescription && (
        <div
          data-testid="opt-toi-flip-banner"
          style={{
            padding: '7px 12px',
            borderRadius: 7,
            backgroundColor: 'rgba(245, 158, 11, 0.14)',
            border: '1px solid rgba(245, 158, 11, 0.38)',
            color: '#F59E0B',
            fontSize: 11.5,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <Flame size={14} />
          {sentiment.flipDescription}
        </div>
      )}

      {subMode === 'trending' ? (
        <>
          {/* Trending OI KPI Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
            <div style={{ padding: '8px 11px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
              <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>Call OI Change</div>
              <div style={{ fontSize: 14.5, fontWeight: 700, color: '#F43F5E', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                {hovered ? fmtSignedOi(hovered.totalCallOiChg, isNseMode) : '--'}
              </div>
            </div>
            <div style={{ padding: '8px 11px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
              <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>Put OI Change</div>
              <div style={{ fontSize: 14.5, fontWeight: 700, color: '#10B981', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                {hovered ? fmtSignedOi(hovered.totalPutOiChg, isNseMode) : '--'}
              </div>
            </div>
            <div style={{ padding: '8px 11px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
              <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>Net Diff (PE − CE)</div>
              <div
                data-testid="opt-toi-net-diff"
                style={{
                  fontSize: 14.5,
                  fontWeight: 700,
                  color: (hovered?.netOiDiff ?? 0) >= 0 ? '#10B981' : '#F43F5E',
                  marginTop: 2,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {hovered ? fmtSignedOi(hovered.netOiDiff, isNseMode) : '--'}
              </div>
            </div>
            <div style={{ padding: '8px 11px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
              <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>Intraday PCR Trend</div>
              <div style={{ fontSize: 14.5, fontWeight: 700, color: '#38BDF8', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                {sentiment.latestPcr.toFixed(2)}
                <span style={{ fontSize: 11, marginLeft: 6, color: sentiment.pcrDelta >= 0 ? '#10B981' : '#F43F5E' }}>
                  ({sentiment.pcrDelta >= 0 ? '+' : ''}{sentiment.pcrDelta.toFixed(2)})
                </span>
              </div>
            </div>
          </div>

          {/* Intraday Dual-Axis Trending OI Chart */}
          <div style={{ padding: 12, borderRadius: 8, backgroundColor: palette.panel, border: `1px solid ${palette.border}`, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: palette.sub, flexWrap: 'wrap', gap: 8 }}>
              <span>
                {hovered
                  ? `${fmtTimeIst(hovered.tsMs, isNseMode)} · Spot ${currencySymbol}${hovered.spotPrice.toLocaleString()} · PE Chg ${fmtSignedOi(hovered.totalPutOiChg, isNseMode)} · CE Chg ${fmtSignedOi(hovered.totalCallOiChg, isNseMode)} · Diff ${fmtSignedOi(hovered.netOiDiff, isNseMode)}`
                  : 'Recording live intraday OI deltas automatically…'}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                <span style={{ color: '#10B981' }}>━ Put OI Chg</span>
                <span style={{ color: '#F43F5E' }}>━ Call OI Chg</span>
                <span style={{ color: '#38BDF8' }}>┄ Spot</span>
              </span>
            </div>

            {trendGeom && (
              <svg
                data-testid="opt-toi-svg"
                viewBox={`0 0 ${svgW} ${svgH}`}
                style={{ width: '100%', height: 255, display: 'block', backgroundColor: palette.bg, borderRadius: 6 }}
                onMouseLeave={() => setHoverIdx(null)}
                onMouseMove={(e) => {
                  if (points.length <= 1) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * svgW - padL;
                  const frac = Math.max(0, Math.min(1, relX / innerW));
                  setHoverIdx(Math.round(frac * (points.length - 1)));
                }}
              >
                {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                  const y = padT + f * innerH;
                  const oiVal = trendGeom.maxOi - f * (trendGeom.maxOi - trendGeom.minOi);
                  const spotVal = trendGeom.maxSpot - f * (trendGeom.maxSpot - trendGeom.minSpot);
                  return (
                    <g key={f}>
                      <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke={palette.grid} strokeWidth={1} />
                      <text x={5} y={y + 3} fill={palette.sub} fontSize={9} fontFamily="monospace">
                        {fmtSignedOi(oiVal, isNseMode)}
                      </text>
                      <text x={svgW - padR + 5} y={y + 3} fill="#38BDF8" fontSize={9} fontFamily="monospace">
                        {spotVal.toFixed(0)}
                      </text>
                    </g>
                  );
                })}

                <line x1={padL} y1={trendGeom.zeroY} x2={svgW - padR} y2={trendGeom.zeroY} stroke="#64748B" strokeDasharray="3 3" />

                {/* Net Diff Histogram Bars */}
                {points.map((pt, idx) => {
                  const x = trendGeom.xFor(idx);
                  const y = trendGeom.yOi(pt.netOiDiff);
                  const top = Math.min(y, trendGeom.zeroY);
                  const h = Math.max(2, Math.abs(y - trendGeom.zeroY));
                  const barW = Math.max(4, Math.min(16, innerW / Math.max(8, points.length * 1.8)));
                  return (
                    <rect
                      key={`bar-${pt.tsMs}`}
                      x={x - barW / 2}
                      y={top}
                      width={barW}
                      height={h}
                      rx={1.5}
                      fill={pt.netOiDiff >= 0 ? 'rgba(16, 185, 129, 0.24)' : 'rgba(244, 63, 94, 0.24)'}
                    />
                  );
                })}

                {points.length >= 2 && (
                  <>
                    <path d={trendGeom.putLine} fill="none" stroke="#10B981" strokeWidth={2.2} />
                    <path d={trendGeom.callLine} fill="none" stroke="#F43F5E" strokeWidth={2.2} />
                    <path d={trendGeom.spotLine} fill="none" stroke="#38BDF8" strokeWidth={1.6} strokeDasharray="4 3" />
                  </>
                )}

                {points.length === 1 && (
                  <>
                    <circle cx={trendGeom.xFor(0)} cy={trendGeom.yOi(points[0].totalPutOiChg)} r={5} fill="#10B981" />
                    <circle cx={trendGeom.xFor(0)} cy={trendGeom.yOi(points[0].totalCallOiChg)} r={5} fill="#F43F5E" />
                  </>
                )}

                {points.map((pt, idx) => {
                  const step = Math.max(1, Math.floor(points.length / 8));
                  if (idx % step !== 0 && idx !== points.length - 1) return null;
                  return (
                    <text key={`lbl-${pt.tsMs}`} x={trendGeom.xFor(idx)} y={svgH - 8} textAnchor="middle" fill={palette.sub} fontSize={9.5} fontFamily="monospace">
                      {fmtTimeIst(pt.tsMs, isNseMode)}
                    </text>
                  );
                })}
              </svg>
            )}
          </div>

          {/* Intraday Trending OI Log Table */}
          <div style={{ borderRadius: 8, backgroundColor: palette.panel, border: `1px solid ${palette.border}`, overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
              <thead>
                <tr style={{ backgroundColor: palette.bg, color: palette.sub, borderBottom: `1px solid ${palette.border}` }}>
                  <th style={{ padding: '6px 10px', textAlign: 'left' }}>Time</th>
                  <th style={{ padding: '6px 10px', textAlign: 'right' }}>Spot</th>
                  <th style={{ padding: '6px 10px', textAlign: 'right' }}>Call OI Chg</th>
                  <th style={{ padding: '6px 10px', textAlign: 'right' }}>Put OI Chg</th>
                  <th style={{ padding: '6px 10px', textAlign: 'right' }}>Net Diff (PE − CE)</th>
                  <th style={{ padding: '6px 10px', textAlign: 'right' }}>PCR</th>
                </tr>
              </thead>
              <tbody>
                {[...points].reverse().slice(0, 14).map((pt) => (
                  <tr key={pt.tsMs} style={{ borderBottom: `1px solid ${palette.border}` }}>
                    <td style={{ padding: '5px 10px', fontWeight: 600 }}>{fmtTimeIst(pt.tsMs, isNseMode)}</td>
                    <td style={{ padding: '5px 10px', textAlign: 'right' }}>{currencySymbol}{pt.spotPrice.toLocaleString()}</td>
                    <td style={{ padding: '5px 10px', textAlign: 'right', color: '#F43F5E', fontWeight: 600 }}>{fmtSignedOi(pt.totalCallOiChg, isNseMode)}</td>
                    <td style={{ padding: '5px 10px', textAlign: 'right', color: '#10B981', fontWeight: 600 }}>{fmtSignedOi(pt.totalPutOiChg, isNseMode)}</td>
                    <td style={{ padding: '5px 10px', textAlign: 'right', fontWeight: 700, color: pt.netOiDiff >= 0 ? '#10B981' : '#F43F5E' }}>
                      {fmtSignedOi(pt.netOiDiff, isNseMode)}
                    </td>
                    <td style={{ padding: '5px 10px', textAlign: 'right', fontWeight: 600 }}>{pt.pcr.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : subMode === 'multi-strike' ? (
        /* Multi-Strike OI Comparison View */
        <div data-testid="opt-multistrike-panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ padding: '10px 12px', borderRadius: 8, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: palette.sub, marginBottom: 8 }}>
              Pick up to 6 strikes to compare Call vs Put OI &amp; Intraday Addition:
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {strikes.slice(0, 25).map((row) => {
                const picked = selectedStrikes.includes(row.strike);
                return (
                  <button
                    key={`ms-chip-${row.strike}`}
                    type="button"
                    data-testid={`opt-ms-chip-${row.strike}`}
                    onClick={() => toggleStrikeSelection(row.strike)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 5,
                      border: `1px solid ${picked ? '#2563EB' : palette.border}`,
                      backgroundColor: picked ? 'rgba(37, 99, 235, 0.18)' : palette.bg,
                      color: picked ? '#60A5FA' : palette.sub,
                      fontSize: 11,
                      fontWeight: picked ? 700 : 500,
                      cursor: 'pointer',
                    }}
                  >
                    {row.strike.toLocaleString()}{row.isAtm ? ' ATM' : ''}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
            {(() => {
              const maxBar = Math.max(
                1,
                ...multiStrikeRows.map((r) => Math.max(r.call.oi || 0, r.put.oi || 0)),
              );
              return multiStrikeRows.map((row) => {
                const cePct = Math.round(((row.call.oi || 0) / maxBar) * 100);
                const pePct = Math.round(((row.put.oi || 0) / maxBar) * 100);
                const pcr = row.call.oi > 0 ? row.put.oi / row.call.oi : 0;
                return (
                  <div
                    key={`ms-card-${row.strike}`}
                    data-testid={`opt-ms-card-${row.strike}`}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      backgroundColor: palette.panel,
                      border: `1px solid ${row.isAtm ? '#2563EB' : palette.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <strong style={{ fontSize: 13 }}>
                        {currencySymbol}{row.strike.toLocaleString()} {row.isAtm ? '· ATM' : ''}
                      </strong>
                      <span style={{ fontSize: 11, color: pcr >= 1 ? '#10B981' : '#F43F5E', fontWeight: 700 }}>
                        PCR {pcr.toFixed(2)}
                      </span>
                    </div>

                    {/* Call Bar */}
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
                        <span style={{ color: '#F43F5E', fontWeight: 600 }}>CE OI: {fmtSignedOi(row.call.oi, isNseMode).replace(/^\+/, '')}</span>
                        <span style={{ color: row.call.oiChange >= 0 ? '#F43F5E' : '#10B981' }}>
                          {fmtSignedOi(row.call.oiChange, isNseMode)}
                        </span>
                      </div>
                      <div style={{ height: 7, borderRadius: 4, backgroundColor: palette.bg, overflow: 'hidden' }}>
                        <div style={{ width: `${cePct}%`, height: '100%', backgroundColor: '#F43F5E', borderRadius: 4 }} />
                      </div>
                    </div>

                    {/* Put Bar */}
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
                        <span style={{ color: '#10B981', fontWeight: 600 }}>PE OI: {fmtSignedOi(row.put.oi, isNseMode).replace(/^\+/, '')}</span>
                        <span style={{ color: row.put.oiChange >= 0 ? '#10B981' : '#F43F5E' }}>
                          {fmtSignedOi(row.put.oiChange, isNseMode)}
                        </span>
                      </div>
                      <div style={{ height: 7, borderRadius: 4, backgroundColor: palette.bg, overflow: 'hidden' }}>
                        <div style={{ width: `${pePct}%`, height: '100%', backgroundColor: '#10B981', borderRadius: 4 }} />
                      </div>
                    </div>

                    {onInspectStrike && (
                      <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                        <button
                          type="button"
                          onClick={() => onInspectStrike(row.strike, 'CALL')}
                          style={{
                            flex: 1,
                            padding: '4px 6px',
                            borderRadius: 5,
                            border: `1px solid ${palette.border}`,
                            backgroundColor: palette.bg,
                            color: palette.text,
                            fontSize: 10.5,
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 4,
                          }}
                        >
                          <BarChart2 size={11} /> CE Chart
                        </button>
                        <button
                          type="button"
                          onClick={() => onInspectStrike(row.strike, 'PUT')}
                          style={{
                            flex: 1,
                            padding: '4px 6px',
                            borderRadius: 5,
                            border: `1px solid ${palette.border}`,
                            backgroundColor: palette.bg,
                            color: palette.text,
                            fontSize: 10.5,
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 4,
                          }}
                        >
                          <BarChart2 size={11} /> PE Chart
                        </button>
                      </div>
                    )}
                  </div>
                );
              });
            })()}
          </div>
        </div>
      ) : (
        /* Writer Trap Detector Panel */
        <div data-testid="opt-writer-traps-panel" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {traps.length === 0 ? (
            <div style={{ padding: 28, borderRadius: 8, backgroundColor: palette.panel, border: `1px solid ${palette.border}`, textAlign: 'center', color: palette.sub, fontSize: 12.5 }}>
              <ShieldAlert size={22} style={{ marginBottom: 6, opacity: 0.7 }} />
              <div>No active Writer Traps or aggressive short-covering detected right now.</div>
              <div style={{ fontSize: 11, marginTop: 4 }}>Alerts trigger automatically when heavy Call/Put OI walls unwind near spot.</div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 8 }}>
              {traps.map((trap) => {
                const isCallTrap = trap.kind === 'CALL_WRITER_TRAP';
                const isPutTrap = trap.kind === 'PUT_WRITER_TRAP';
                const accent = isCallTrap ? '#10B981' : isPutTrap ? '#F43F5E' : trap.kind === 'FRESH_PUT_WALL' ? '#38BDF8' : '#F59E0B';
                return (
                  <div
                    key={trap.id}
                    data-testid={`opt-trap-card-${trap.strike}-${trap.side.toLowerCase()}`}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      backgroundColor: palette.panel,
                      border: `1px solid ${accent}55`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, fontWeight: 700, color: accent }}>
                        <AlertTriangle size={13} />
                        {trap.title}
                      </span>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: 999,
                          backgroundColor: `${accent}22`,
                          color: accent,
                        }}
                      >
                        {trap.severity}
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: palette.text, lineHeight: 1.4 }}>{trap.detail}</div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: palette.sub }}>
                      <span>
                        OI: <strong>{fmtSignedOi(trap.oi, isNseMode).replace(/^\+/, '')}</strong> ({trap.oiChangePct >= 0 ? '+' : ''}{trap.oiChangePct.toFixed(1)}%)
                      </span>
                      {onInspectStrike && (
                        <button
                          type="button"
                          onClick={() => onInspectStrike(trap.strike, trap.side)}
                          style={{
                            padding: '3px 8px',
                            borderRadius: 5,
                            border: `1px solid ${palette.border}`,
                            backgroundColor: palette.bg,
                            color: '#2563EB',
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Open Strike Chart
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Rolling Time-Window Strike OI Change (15m / 30m / 1h) */}
      {subMode === 'window-oi' && (
        <div
          data-testid="opt-window-oi-panel"
          style={{
            padding: 12,
            borderRadius: 8,
            backgroundColor: palette.panel,
            border: `1px solid ${palette.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
            <strong>
              Rolling {windowOiMin === 60 ? '1 Hour' : `${windowOiMin}-Min`} Strike-Wise OI Change ({underlying})
            </strong>
            <span style={{ fontSize: 11, color: palette.sub }}>
              {windowOi.hasWindowData
                ? `Span: ${windowOi.actualSpanMin}m · CE ${fmtSignedOi(windowOi.totalCeChg, isNseMode)} · PE ${fmtSignedOi(windowOi.totalPeChg, isNseMode)}`
                : 'Recording live 1-min intraday strike snapshots — bars appear automatically after 2 minutes.'}
            </span>
          </div>

          {windowOi.hasWindowData && windowOi.bars.length > 0 ? (() => {
            const maxAbs = Math.max(
              1,
              ...windowOi.bars.map((b) => Math.max(Math.abs(b.ceWindowChg), Math.abs(b.peWindowChg))),
            );
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {windowOi.bars.map((b) => {
                  const cePct = (Math.abs(b.ceWindowChg) / maxAbs) * 100;
                  const pePct = (Math.abs(b.peWindowChg) / maxAbs) * 100;
                  return (
                    <div
                      key={b.strike}
                      data-testid={`opt-window-oi-row-${b.strike}`}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 82px 1fr',
                        alignItems: 'center',
                        gap: 8,
                        padding: '4px 8px',
                        borderRadius: 6,
                        backgroundColor: b.isAtm ? (isDark ? 'rgba(56, 189, 248, 0.12)' : '#EFF6FF') : palette.bg,
                        fontSize: 11,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {/* Call Window Change (Right-aligned bar) */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                        <span style={{ color: b.ceWindowChg >= 0 ? '#F43F5E' : '#10B981', fontWeight: 600 }}>
                          {fmtSignedOi(b.ceWindowChg, isNseMode)}
                        </span>
                        <div style={{ width: '55%', height: 8, borderRadius: 4, backgroundColor: isDark ? '#1E293B' : '#E2E8F0', display: 'flex', justifyContent: 'flex-end', overflow: 'hidden' }}>
                          <div style={{ width: `${cePct}%`, height: '100%', backgroundColor: b.ceWindowChg >= 0 ? '#F43F5E' : '#10B981' }} />
                        </div>
                      </div>

                      <div style={{ textAlign: 'center', fontWeight: 700, color: b.isAtm ? '#38BDF8' : palette.text }}>
                        {b.strike.toLocaleString()} {b.isAtm ? 'ATM' : ''}
                      </div>

                      {/* Put Window Change (Left-aligned bar) */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <div style={{ width: '55%', height: 8, borderRadius: 4, backgroundColor: isDark ? '#1E293B' : '#E2E8F0', overflow: 'hidden' }}>
                          <div style={{ width: `${pePct}%`, height: '100%', backgroundColor: b.peWindowChg >= 0 ? '#10B981' : '#F43F5E' }} />
                        </div>
                        <span style={{ color: b.peWindowChg >= 0 ? '#10B981' : '#F43F5E', fontWeight: 600 }}>
                          {fmtSignedOi(b.peWindowChg, isNseMode)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })() : (
            <div style={{ padding: 20, textAlign: 'center', color: palette.sub, fontSize: 12 }}>
              Keep Option Chain open during market hours — rolling 15m / 30m / 1h strike deltas build automatically with zero synthetic fabrication.
            </div>
          )}
        </div>
      )}
    </div>
  );
});
OptionTrendingOiView.displayName = 'OptionTrendingOiView';
