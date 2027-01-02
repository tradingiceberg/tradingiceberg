import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Gauge, Scale, Sparkles } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import type { CanonicalCandle, OptionChainSnapshot } from '../../types/market';
import {
  computeIvRankPercentile,
  computeIvSkewAnalysis,
  computeSyntheticFuture,
} from './optionAnalyticsEngine';

export interface OptionIvSkewViewProps {
  data: OptionChainSnapshot | null;
  underlying: string;
  currencySymbol: string;
  isNseMode: boolean;
  isDark: boolean;
}

export const OptionIvSkewView: React.FC<OptionIvSkewViewProps> = React.memo(
  ({ data, underlying, currencySymbol, isNseMode, isDark }) => {
    const [spotCandles, setSpotCandles] = useState<CanonicalCandle[]>([]);
    const [hoverIdx, setHoverIdx] = useState<number | null>(null);
    const chartBoxRef = useRef<HTMLDivElement | null>(null);
    const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 720, h: 260 });

    useEffect(() => {
      const el = chartBoxRef.current;
      if (!el) return;
      const sync = () => {
        const rect = el.getBoundingClientRect();
        if (rect.width >= 160 && rect.height >= 120) {
          setBoxSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
        }
      };
      sync();
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(sync);
        ro.observe(el);
        return () => ro.disconnect();
      }
      return undefined;
    }, []);

    const spotTarget = useMemo(() => {
      const clean = (data?.underlying || underlying || 'NIFTY').toUpperCase();
      const fyersSym = clean === 'NIFTY' ? 'NIFTY50' : clean === 'BANKNIFTY' ? 'NIFTYBANK' : clean;
      const isIdx = /^(?:NIFTY50|NIFTYBANK|FINNIFTY|MIDCPNIFTY|NIFTYNXT50|SENSEX|BANKEX)$/.test(fyersSym);
      return isNseMode
        ? { instrumentId: `FYERS:${isIdx ? 'INDEX' : 'STOCK'}:${fyersSym}`, symbol: fyersSym }
        : { instrumentId: `COINDCX_FUTURES:B-${clean}_USDT`, symbol: `${clean}USDT` };
    }, [data?.underlying, underlying, isNseMode]);

    // Fetch real historical Daily (fallback 1h) candles to compute honest Realized HV / IVP / IVR
    useEffect(() => {
      let cancelled = false;
      // Immediately clear previous underlying's spot candles so IVR/HV never blends two symbols
      setSpotCandles([]);
      backendClient
        .fetchCandles({
          instrumentId: spotTarget.instrumentId,
          symbol: spotTarget.symbol,
          timeframe: '1D',
          limit: 120,
        })
        .then(async (res) => {
          if (cancelled) return;
          if (res?.candles && res.candles.length >= 20) {
            setSpotCandles(res.candles);
            return;
          }
          const h1 = await backendClient
            .fetchCandles({
              instrumentId: spotTarget.instrumentId,
              symbol: spotTarget.symbol,
              timeframe: '1h',
              limit: 180,
            })
            .catch(() => null);
          if (!cancelled && h1?.candles?.length) {
            setSpotCandles(h1.candles);
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }, [spotTarget.instrumentId, spotTarget.symbol]);

    const skew = useMemo(() => computeIvSkewAnalysis(data), [data]);
    const synthFut = useMemo(() => computeSyntheticFuture(data), [data]);
    const ivRank = useMemo(
      () => (skew ? computeIvRankPercentile(skew.atmIv, spotCandles, isNseMode) : null),
      [skew, spotCandles, isNseMode],
    );

    const palette = {
      bg: isDark ? '#0B0E14' : '#F8FAFC',
      panel: isDark ? '#131722' : '#FFFFFF',
      border: isDark ? 'rgba(255,255,255,0.09)' : '#E2E8F0',
      text: isDark ? '#E2E8F0' : '#0F172A',
      sub: isDark ? '#94A3B8' : '#64748B',
      grid: isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)',
    };

    const geom = useMemo(() => {
      if (!skew || skew.points.length < 3) return null;
      const padL = 52;
      const padR = 20;
      const padT = 18;
      const padB = 30;
      const innerW = Math.max(80, boxSize.w - padL - padR);
      const innerH = Math.max(80, boxSize.h - padT - padB);
      let lo = Infinity;
      let hi = -Infinity;
      for (const p of skew.points) {
        lo = Math.min(lo, p.callIv, p.putIv);
        hi = Math.max(hi, p.callIv, p.putIv);
      }
      const sp = Math.max(1.5, hi - lo);
      lo = Math.max(0, lo - sp * 0.12);
      hi += sp * 0.12;
      const adj = Math.max(1, hi - lo);
      const xFor = (i: number) => padL + (i / Math.max(1, skew.points.length - 1)) * innerW;
      const yFor = (v: number) => padT + ((hi - v) / adj) * innerH;
      const cePath = skew.points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(p.callIv).toFixed(1)}`)
        .join(' ');
      const pePath = skew.points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(p.putIv).toFixed(1)}`)
        .join(' ');
      const atmIdx = skew.points.findIndex((p) => p.isAtm);
      return { padL, padR, padT, padB, innerW, innerH, lo, hi, xFor, yFor, cePath, pePath, atmIdx };
    }, [skew, boxSize]);

    const activePt = skew && hoverIdx !== null ? skew.points[hoverIdx] : skew?.points.find((p) => p.isAtm) ?? null;

    if (!data || !skew) {
      return (
        <div
          data-testid="option-iv-skew-view"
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
          Live IV &amp; Skew analytics require an active Option Chain with Implied Volatility quotes.
        </div>
      );
    }

    const regimeColor =
      ivRank?.regime === 'EXPENSIVE_SELL'
        ? '#F43F5E'
        : ivRank?.regime === 'CHEAP_BUY'
          ? '#10B981'
          : '#38BDF8';

    return (
      <div
        data-testid="option-iv-skew-view"
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: 12,
          overflowY: 'auto',
          backgroundColor: palette.bg,
          color: palette.text,
        }}
      >
        {/* Top Analytics Cards: Synthetic Future + IV Percentile/Rank + Skew Regime */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
          {/* 1. Synthetic Future & Basis */}
          <div
            data-testid="opt-iv-synth-future-card"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              backgroundColor: palette.panel,
              border: `1px solid ${palette.border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: palette.sub, fontWeight: 700 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Scale size={13} color="#38BDF8" />
                SYNTHETIC FUTURE (K + CE − PE)
              </span>
              {synthFut && (
                <span
                  style={{
                    fontSize: 9.5,
                    padding: '1px 6px',
                    borderRadius: 999,
                    backgroundColor:
                      synthFut.regime === 'PREMIUM'
                        ? 'rgba(16, 185, 129, 0.16)'
                        : synthFut.regime === 'DISCOUNT'
                          ? 'rgba(244, 63, 94, 0.16)'
                          : 'rgba(148, 163, 184, 0.16)',
                    color:
                      synthFut.regime === 'PREMIUM'
                        ? '#10B981'
                        : synthFut.regime === 'DISCOUNT'
                          ? '#F43F5E'
                          : palette.sub,
                  }}
                >
                  {synthFut.regime}
                </span>
              )}
            </div>
            {synthFut ? (
              <>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontVariantNumeric: 'tabular-nums' }}>
                  <strong style={{ fontSize: 18, color: palette.text }}>
                    {currencySymbol}{synthFut.syntheticFuture.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                  </strong>
                  <span style={{ fontSize: 12, fontWeight: 700, color: synthFut.basis >= 0 ? '#10B981' : '#F43F5E' }}>
                    {synthFut.basis >= 0 ? '+' : ''}{synthFut.basis.toFixed(2)} ({synthFut.basisPct >= 0 ? '+' : ''}{synthFut.basisPct.toFixed(2)}%)
                  </span>
                </div>
                <div style={{ fontSize: 10.5, color: palette.sub }}>
                  ATM {synthFut.atmStrike} · Spot {currencySymbol}{synthFut.spotPrice.toLocaleString()}
                  {synthFut.annualizedCarryPct !== null ? ` · Implied Carry ${synthFut.annualizedCarryPct.toFixed(1)}% p.a.` : ''}
                </div>
              </>
            ) : (
              <div style={{ fontSize: 11.5, color: palette.sub }}>Awaiting live ATM CE/PE LTP quotes.</div>
            )}
          </div>

          {/* 2. IV Percentile & IV Rank vs Realized HV */}
          <div
            data-testid="opt-iv-rank-card"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              backgroundColor: palette.panel,
              border: `1px solid ${palette.border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: palette.sub, fontWeight: 700 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Gauge size={13} color={regimeColor} />
                IV PERCENTILE &amp; IV RANK (VS REALIZED HV)
              </span>
              <span style={{ color: '#FBBF24' }}>ATM IV {skew.atmIv.toFixed(1)}%</span>
            </div>
            {ivRank ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontVariantNumeric: 'tabular-nums' }}>
                  <div>
                    <div style={{ fontSize: 9.5, color: palette.sub }}>IVP</div>
                    <strong style={{ fontSize: 16, color: regimeColor }}>{ivRank.ivPercentile.toFixed(0)}%</strong>
                  </div>
                  <div>
                    <div style={{ fontSize: 9.5, color: palette.sub }}>IVR</div>
                    <strong style={{ fontSize: 16, color: palette.text }}>{ivRank.ivRank.toFixed(0)}%</strong>
                  </div>
                  <div>
                    <div style={{ fontSize: 9.5, color: palette.sub }}>Realized HV</div>
                    <strong style={{ fontSize: 14, color: palette.sub }}>{ivRank.currentHv.toFixed(1)}%</strong>
                  </div>
                  <div>
                    <div style={{ fontSize: 9.5, color: palette.sub }}>IV − HV</div>
                    <strong style={{ fontSize: 14, color: ivRank.ivVsHvSpread >= 0 ? '#F59E0B' : '#10B981' }}>
                      {ivRank.ivVsHvSpread >= 0 ? '+' : ''}{ivRank.ivVsHvSpread.toFixed(1)}%
                    </strong>
                  </div>
                </div>
                <div style={{ height: 6, borderRadius: 999, backgroundColor: isDark ? '#1E293B' : '#E2E8F0', overflow: 'hidden' }}>
                  <div style={{ width: `${ivRank.ivPercentile}%`, height: '100%', backgroundColor: regimeColor }} />
                </div>
                <div style={{ fontSize: 10.5, color: regimeColor, fontWeight: 600 }}>{ivRank.regimeLabel}</div>
              </>
            ) : (
              <div style={{ fontSize: 11, color: palette.sub }}>
                ATM IV {skew.atmIv.toFixed(1)}% · Connect broker history to compute rolling HV percentile benchmark.
              </div>
            )}
          </div>

          {/* 3. Skew Spread Summary */}
          <div
            data-testid="opt-iv-skew-regime-card"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              backgroundColor: palette.panel,
              border: `1px solid ${palette.border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: palette.sub, fontWeight: 700 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Sparkles size={13} color="#A78BFA" />
                VOLATILITY SKEW (OTM PUT − CALL IV)
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, fontVariantNumeric: 'tabular-nums' }}>
              <strong style={{ fontSize: 18, color: skew.skewSpread > 1.5 ? '#F43F5E' : skew.skewSpread < -1.5 ? '#10B981' : '#38BDF8' }}>
                {skew.skewSpread >= 0 ? '+' : ''}{skew.skewSpread.toFixed(2)}%
              </strong>
              <span style={{ fontSize: 11, color: palette.sub }}>
                Put IV {skew.otmPutIv?.toFixed(1) ?? '--'}% vs Call IV {skew.otmCallIv?.toFixed(1) ?? '--'}%
              </span>
            </div>
            <div style={{ fontSize: 10.5, color: palette.sub, lineHeight: 1.35 }}>{skew.skewSummary}</div>
          </div>
        </div>

        {/* Volatility Smile / Skew SVG Chart */}
        <div
          style={{
            flex: 1,
            minHeight: 250,
            padding: 12,
            borderRadius: 8,
            backgroundColor: palette.panel,
            border: `1px solid ${palette.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 11.5 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Activity size={13} color="#38BDF8" />
                {data.underlying} Volatility Smile ({data.selectedExpiry})
              </strong>
              <span style={{ color: '#10B981', fontWeight: 600 }}>● Call IV</span>
              <span style={{ color: '#F43F5E', fontWeight: 600 }}>● Put IV</span>
            </div>
            {activePt && (
              <span style={{ color: palette.sub, fontVariantNumeric: 'tabular-nums', fontSize: 11 }}>
                Strike <strong>{activePt.strike.toLocaleString()}</strong> ({activePt.moneynessPct >= 0 ? '+' : ''}{activePt.moneynessPct}%) · Call IV{' '}
                <strong style={{ color: '#10B981' }}>{activePt.callIv.toFixed(1)}%</strong> · Put IV{' '}
                <strong style={{ color: '#F43F5E' }}>{activePt.putIv.toFixed(1)}%</strong>
              </span>
            )}
          </div>

          <div ref={chartBoxRef} style={{ flex: 1, minHeight: 210, width: '100%' }}>
            {geom && (
              <svg
                data-testid="opt-iv-skew-svg"
                width={boxSize.w}
                height={boxSize.h}
                viewBox={`0 0 ${boxSize.w} ${boxSize.h}`}
                style={{ display: 'block', backgroundColor: palette.bg, borderRadius: 6 }}
                onMouseLeave={() => setHoverIdx(null)}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = e.clientX - rect.left - geom.padL;
                  const idx = Math.round((relX / Math.max(1, geom.innerW)) * (skew.points.length - 1));
                  setHoverIdx(Math.max(0, Math.min(skew.points.length - 1, idx)));
                }}
              >
                {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                  const val = geom.lo + f * (geom.hi - geom.lo);
                  const y = geom.yFor(val);
                  return (
                    <g key={f}>
                      <line x1={geom.padL} x2={boxSize.w - geom.padR} y1={y} y2={y} stroke={palette.grid} strokeDasharray="3 3" />
                      <text x={geom.padL - 6} y={y + 3.5} textAnchor="end" fontSize={10} fill={palette.sub}>
                        {val.toFixed(1)}%
                      </text>
                    </g>
                  );
                })}

                {geom.atmIdx >= 0 && (
                  <g>
                    <line
                      x1={geom.xFor(geom.atmIdx)}
                      x2={geom.xFor(geom.atmIdx)}
                      y1={geom.padT}
                      y2={boxSize.h - geom.padB}
                      stroke="#38BDF8"
                      strokeDasharray="4 4"
                      strokeOpacity={0.65}
                    />
                    <text x={geom.xFor(geom.atmIdx)} y={geom.padT - 4} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#38BDF8">
                      ATM
                    </text>
                  </g>
                )}

                <path d={geom.cePath} fill="none" stroke="#10B981" strokeWidth={2.2} />
                <path d={geom.pePath} fill="none" stroke="#F43F5E" strokeWidth={2.2} />

                {skew.points.map((p, i) => {
                  const x = geom.xFor(i);
                  const showLabel = i === 0 || i === skew.points.length - 1 || p.isAtm || i % Math.max(1, Math.floor(skew.points.length / 6)) === 0;
                  return (
                    <g key={p.strike}>
                      <circle cx={x} cy={geom.yFor(p.callIv)} r={hoverIdx === i ? 4.5 : 2.5} fill="#10B981" />
                      <circle cx={x} cy={geom.yFor(p.putIv)} r={hoverIdx === i ? 4.5 : 2.5} fill="#F43F5E" />
                      {showLabel && (
                        <text x={x} y={boxSize.h - 9} textAnchor="middle" fontSize={9.5} fill={p.isAtm ? '#38BDF8' : palette.sub} fontWeight={p.isAtm ? 700 : 500}>
                          {p.strike}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
        </div>
      </div>
    );
  },
);
OptionIvSkewView.displayName = 'OptionIvSkewView';
