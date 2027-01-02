import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  ShieldCheck,
  Sparkles,
  Target,
  Zap,
} from 'lucide-react';
import type { OptionChainSnapshot } from '../../types/market';
import {
  analyzeOptionBuyerDecayAndBreakeven,
  computeExpectedMoveBand,
  findBestOptionBuyStrikes,
} from './optionAnalyticsEngine';

export interface OptionBuyerDecayXrayCardProps {
  data: OptionChainSnapshot | null;
  strike: number;
  side: 'CALL' | 'PUT';
  action: 'BUY' | 'SELL';
  ltp: number;
  ivPct?: number;
  delta?: number;
  theta?: number;
  lots: number;
  lotSize: number;
  currencySymbol: string;
  isNseMode: boolean;
  isDark: boolean;
  onSelectStrike?: (strike: number, side: 'CALL' | 'PUT') => void;
}

function fmtSignedMoney(val: number, cur: string): string {
  if (!Number.isFinite(val)) return `${cur}0`;
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  const abs = Math.abs(val);
  return `${sign}${cur}${abs.toLocaleString('en-IN', {
    maximumFractionDigits: abs >= 100 ? 0 : 2,
  })}`;
}

function fmtPts(val: number): string {
  if (!Number.isFinite(val)) return '0';
  const sign = val > 0 ? '+' : '';
  return `${sign}${Math.abs(val) >= 10 ? Math.round(val) : Number(val.toFixed(1))}`;
}

export const OptionBuyerDecayXrayCard: React.FC<OptionBuyerDecayXrayCardProps> = React.memo(
  ({
    data,
    strike,
    side,
    action,
    ltp,
    ivPct,
    delta,
    theta,
    lots,
    lotSize,
    currencySymbol,
    isNseMode,
    isDark,
    onSelectStrike,
  }) => {
    const [finderOpen, setFinderOpen] = useState<boolean>(false);
    const [customMovePts, setCustomMovePts] = useState<string>('');
    const [holdHours, setHoldHours] = useState<1 | 2 | 5>(2);

    const spotPrice = data?.spotPrice || 0;
    const expectedBand = useMemo(() => computeExpectedMoveBand(data), [data]);

    const analysis = useMemo(
      () =>
        analyzeOptionBuyerDecayAndBreakeven({
          spotPrice,
          strike,
          side,
          action,
          ltp,
          ivPct,
          dteDays: data?.dte,
          lotSize,
          lots,
          isNse: isNseMode,
          oneSdMove: expectedBand?.oneSdMove ?? null,
          deltaOverride: delta,
          thetaOverride: theta,
        }),
      [
        spotPrice,
        strike,
        side,
        action,
        ltp,
        ivPct,
        data?.dte,
        lotSize,
        lots,
        isNseMode,
        expectedBand?.oneSdMove,
        delta,
        theta,
      ],
    );

    const defaultMovePts = useMemo(() => {
      if (spotPrice <= 0) return 100;
      const raw = spotPrice * (isNseMode ? 0.004 : 0.015);
      if (isNseMode) {
        if (spotPrice >= 40_000) return Math.max(100, Math.round(raw / 50) * 50);
        if (spotPrice >= 15_000) return Math.max(50, Math.round(raw / 25) * 25);
        if (spotPrice >= 1_000) return Math.max(10, Math.round(raw / 5) * 5);
        return Math.max(5, Math.round(raw));
      }
      return spotPrice >= 5_000 ? Math.max(250, Math.round(raw / 50) * 50) : Math.max(10, Math.round(raw));
    }, [spotPrice, isNseMode]);

    const parsedTargetMove = useMemo(() => {
      const n = Number(customMovePts);
      return Number.isFinite(n) && n > 0 ? n : defaultMovePts;
    }, [customMovePts, defaultMovePts]);

    const bestStrikes = useMemo(() => {
      if (!finderOpen) return [];
      return findBestOptionBuyStrikes({
        snapshot: data,
        side,
        targetMovePts: parsedTargetMove,
        holdHours,
        lots,
        lotSize,
        isNse: isNseMode,
      });
    }, [finderOpen, data, side, parsedTargetMove, holdHours, lots, lotSize, isNseMode]);

    if (!analysis) return null;

    const palette = {
      cardBg: isDark ? '#141824' : '#F8FAFC',
      tileBg: isDark ? '#0F131C' : '#FFFFFF',
      border: isDark ? '#252C3D' : '#E2E8F0',
      text: isDark ? '#E2E8F0' : '#0F172A',
      sub: isDark ? '#94A3B8' : '#64748B',
    };

    const VerdictIcon =
      analysis.verdict === 'GOOD_BUY'
        ? ShieldCheck
        : analysis.verdict === 'QUICK_SCALP'
          ? Zap
          : AlertTriangle;

    const decayValueColor = action === 'BUY' ? '#F43F5E' : '#10B981';

    return (
      <div
        data-testid="opt-buyer-decay-xray"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '10px',
          borderRadius: 8,
          backgroundColor: palette.cardBg,
          border: `1px solid ${palette.border}`,
          fontSize: 11,
          color: palette.text,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {/* Header + Traffic-Light Verdict Badge */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11,
              fontWeight: 700,
              color: palette.text,
            }}
          >
            <Clock size={12} color="#38BDF8" />
            {action === 'BUY' ? 'Decay & Breakeven X-Ray' : 'Seller Theta & Breakeven'}
          </span>
          <span
            data-testid="opt-xray-verdict-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 7px',
              borderRadius: 999,
              fontSize: 9.5,
              fontWeight: 700,
              color: analysis.verdictColor,
              backgroundColor: `${analysis.verdictColor}20`,
              border: `1px solid ${analysis.verdictColor}55`,
              whiteSpace: 'nowrap',
            }}
          >
            <VerdictIcon size={10} />
            {analysis.verdictLabel}
          </span>
        </div>

        {/* Concise Verdict Insight */}
        <div style={{ fontSize: 10, color: palette.sub, lineHeight: 1.35 }}>
          {analysis.verdictReason}
        </div>

        {/* Breakeven Box (Net Expiry BE with Charges + 1h Survival Speed) */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 6,
            padding: '7px 8px',
            borderRadius: 6,
            backgroundColor: palette.tileBg,
            border: `1px solid ${palette.border}`,
          }}
        >
          <div>
            <div style={{ fontSize: 9.5, color: palette.sub, fontWeight: 600 }}>
              NET BREAKEVEN (w/ Fees)
            </div>
            <div
              data-testid="opt-xray-breakeven"
              style={{ fontSize: 12.5, fontWeight: 700, color: '#38BDF8', marginTop: 2 }}
            >
              {currencySymbol}
              {analysis.expiryBreakeven.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
            </div>
            <div style={{ fontSize: 9.5, color: palette.sub, marginTop: 1 }}>
              Need <strong style={{ color: palette.text }}>{fmtPts(analysis.expiryMovePts)} pts</strong> (
              {analysis.expiryMovePct >= 0 ? '+' : ''}
              {analysis.expiryMovePct.toFixed(2)}%)
              {analysis.withinOneSd !== null && (
                <span
                  style={{
                    marginLeft: 4,
                    color: analysis.withinOneSd ? '#10B981' : '#F43F5E',
                    fontWeight: 700,
                  }}
                >
                  · {analysis.withinOneSd ? 'In 1SD' : '>1SD'}
                </span>
              )}
            </div>
          </div>

          <div style={{ borderLeft: `1px solid ${palette.border}`, paddingLeft: 8 }}>
            <div style={{ fontSize: 9.5, color: palette.sub, fontWeight: 600 }}>
              1H INTRADAY BE
            </div>
            <div
              data-testid="opt-xray-intraday-be"
              style={{ fontSize: 12.5, fontWeight: 700, color: '#FBBF24', marginTop: 2 }}
            >
              {fmtPts(analysis.intraday1hMovePts)} pts
            </div>
            <div style={{ fontSize: 9.5, color: palette.sub, marginTop: 1 }}>
              {action === 'BUY' ? 'Decay speed: ' : 'Theta buffer: '}
              <strong style={{ color: palette.text }}>{analysis.survivalPtsPerHour} pts/hr</strong>
            </div>
          </div>
        </div>

        {/* 4-Tile Exact Decay & IV Crush Breakdown */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 5 }}>
          {[
            {
              testId: 'opt-xray-decay-1h',
              label: action === 'BUY' ? '1 Hr Decay' : '1 Hr Theta Gain',
              val: fmtSignedMoney(analysis.hourlyDecayTotal, currencySymbol),
              sub: `${currencySymbol}${analysis.hourlyDecayPerUnit.toFixed(2)}/unit`,
              col: decayValueColor,
            },
            {
              testId: 'opt-xray-decay-eod',
              label: `Today Close (~${analysis.eodHoursLeft.toFixed(1)}h)`,
              val: fmtSignedMoney(analysis.eodDecayTotal, currencySymbol),
              sub: `${action === 'BUY' ? '-' : '+'}${analysis.eodDecayPct.toFixed(1)}% prem`,
              col: decayValueColor,
            },
            {
              testId: 'opt-xray-decay-overnight',
              label: 'Tomorrow Open (1d)',
              val: fmtSignedMoney(analysis.overnightDecayTotal, currencySymbol),
              sub: `${action === 'BUY' ? '-' : '+'}${analysis.overnightDecayPct.toFixed(1)}% prem`,
              col: decayValueColor,
            },
            {
              testId: 'opt-xray-iv-crush',
              label: 'IV −2% Crush Impact',
              val: fmtSignedMoney(analysis.ivCrush2PctTotal, currencySymbol),
              sub: `Fees: ${currencySymbol}${analysis.roundTripCharges.toFixed(0)} RT`,
              col: action === 'BUY' ? '#F59E0B' : '#10B981',
            },
          ].map((tile) => (
            <div
              key={tile.testId}
              style={{
                padding: '5px 7px',
                borderRadius: 5,
                backgroundColor: palette.tileBg,
                border: `1px solid ${palette.border}`,
              }}
            >
              <div style={{ fontSize: 9, color: palette.sub, fontWeight: 600 }}>{tile.label}</div>
              <div
                data-testid={tile.testId}
                style={{ fontSize: 11.5, fontWeight: 700, color: tile.col, marginTop: 1 }}
              >
                {tile.val}
              </div>
              <div style={{ fontSize: 9, color: palette.sub }}>{tile.sub}</div>
            </div>
          ))}
        </div>

        {/* Mini 3-Row What-If Reality Check */}
        <div
          style={{
            borderRadius: 6,
            backgroundColor: palette.tileBg,
            border: `1px solid ${palette.border}`,
            padding: '6px 8px',
          }}
        >
          <div style={{ fontSize: 9.5, fontWeight: 700, color: palette.sub, marginBottom: 4 }}>
            WHAT-IF REALITY CHECK ({analysis.lots} Lot · {analysis.totalQty} Qty · Net of Fees)
          </div>
          {analysis.scenarios.map((sc) => (
            <div
              key={sc.id}
              data-testid={`opt-xray-scenario-${sc.id}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 10.5,
                padding: '2px 0',
                borderTop: sc.id === 'favorable' ? 'none' : `1px solid ${palette.border}`,
              }}
            >
              <span style={{ color: palette.sub }}>{sc.label}</span>
              <span
                style={{
                  fontWeight: 700,
                  color: sc.netPnl >= 0 ? '#10B981' : '#F43F5E',
                }}
              >
                {fmtSignedMoney(sc.netPnl, currencySymbol)}{' '}
                <span style={{ fontSize: 9.5, opacity: 0.85 }}>
                  ({sc.roiPct >= 0 ? '+' : ''}
                  {sc.roiPct.toFixed(0)}%)
                </span>
              </span>
            </div>
          ))}
        </div>

        {/* Expandable Best Strike Finder (Compare ITM vs ATM vs OTM) */}
        {action === 'BUY' && data && data.strikes.length >= 3 && (
          <div
            style={{
              borderRadius: 6,
              backgroundColor: palette.tileBg,
              border: `1px solid ${palette.border}`,
              overflow: 'hidden',
            }}
          >
            <button
              type="button"
              data-testid="opt-xray-best-strike-toggle"
              onClick={() => setFinderOpen((v) => !v)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '6px 8px',
                border: 'none',
                backgroundColor: 'transparent',
                color: '#38BDF8',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Sparkles size={11} />
                Best Strike Finder (Compare ITM / ATM / OTM)
              </span>
              {finderOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>

            {finderOpen && (
              <div
                data-testid="opt-xray-best-strike-panel"
                style={{
                  padding: '6px 8px 8px',
                  borderTop: `1px solid ${palette.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 10,
                      color: palette.sub,
                    }}
                  >
                    <Target size={10} color="#38BDF8" />
                    Target Move:
                    <input
                      type="number"
                      data-testid="opt-xray-target-move-input"
                      min={1}
                      step={isNseMode ? 25 : 50}
                      value={customMovePts === '' ? defaultMovePts : customMovePts}
                      onChange={(e) => setCustomMovePts(e.target.value)}
                      style={{
                        width: 60,
                        padding: '2px 5px',
                        borderRadius: 4,
                        border: `1px solid ${palette.border}`,
                        backgroundColor: palette.cardBg,
                        color: palette.text,
                        fontSize: 10.5,
                        fontWeight: 700,
                      }}
                    />
                    pts
                  </label>

                  <div style={{ display: 'inline-flex', gap: 2, marginLeft: 'auto' }}>
                    {([1, 2, 5] as const).map((h) => (
                      <button
                        key={h}
                        type="button"
                        onClick={() => setHoldHours(h)}
                        style={{
                          padding: '2px 6px',
                          borderRadius: 4,
                          border: `1px solid ${holdHours === h ? '#2563EB' : palette.border}`,
                          backgroundColor: holdHours === h ? '#2563EB' : 'transparent',
                          color: holdHours === h ? '#FFFFFF' : palette.sub,
                          fontSize: 9.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {h === 5 ? 'EOD' : `${h}h`}
                      </button>
                    ))}
                  </div>
                </div>

                <table
                  style={{
                    width: '100%',
                    borderCollapse: 'collapse',
                    fontSize: 10,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <thead>
                    <tr style={{ color: palette.sub, borderBottom: `1px solid ${palette.border}` }}>
                      <th style={{ textAlign: 'left', padding: '3px 2px' }}>Strike</th>
                      <th style={{ textAlign: 'right', padding: '3px 2px' }}>LTP</th>
                      <th style={{ textAlign: 'right', padding: '3px 2px' }}>1h Decay</th>
                      <th style={{ textAlign: 'right', padding: '3px 2px' }}>Est. Net P&L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bestStrikes.map((row) => {
                      const isCurrent = Math.abs(row.strike - strike) < 1e-6;
                      return (
                        <tr
                          key={row.strike}
                          data-testid={`opt-xray-compare-${row.strike}`}
                          onClick={() => onSelectStrike?.(row.strike, side)}
                          style={{
                            cursor: onSelectStrike ? 'pointer' : 'default',
                            backgroundColor: row.isRecommended
                              ? 'rgba(16, 185, 129, 0.12)'
                              : isCurrent
                                ? 'rgba(56, 189, 248, 0.1)'
                                : 'transparent',
                            borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.04)' : '#F1F5F9'}`,
                          }}
                        >
                          <td style={{ padding: '4px 2px', fontWeight: 700 }}>
                            {row.strike.toLocaleString()}
                            <span
                              style={{
                                marginLeft: 3,
                                fontSize: 8.5,
                                color: row.moneynessTag === 'ATM' ? '#38BDF8' : palette.sub,
                              }}
                            >
                              {row.moneynessTag}
                            </span>
                            {row.isRecommended && (
                              <span
                                data-testid="opt-xray-best-badge"
                                style={{
                                  marginLeft: 3,
                                  padding: '0 3px',
                                  borderRadius: 3,
                                  backgroundColor: '#10B981',
                                  color: '#FFFFFF',
                                  fontSize: 8,
                                  fontWeight: 800,
                                }}
                              >
                                BEST
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right', padding: '4px 2px' }}>
                            {currencySymbol}
                            {row.ltp.toFixed(1)}
                          </td>
                          <td style={{ textAlign: 'right', padding: '4px 2px', color: '#F43F5E' }}>
                            {fmtSignedMoney(row.hourlyDecayTotal, currencySymbol)}
                          </td>
                          <td
                            style={{
                              textAlign: 'right',
                              padding: '4px 2px',
                              fontWeight: 700,
                              color: row.projectedNetPnl >= 0 ? '#10B981' : '#F43F5E',
                            }}
                          >
                            {fmtSignedMoney(row.projectedNetPnl, currencySymbol)} (
                            {row.projectedRoiPct >= 0 ? '+' : ''}
                            {row.projectedRoiPct.toFixed(0)}%)
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div style={{ fontSize: 9, color: palette.sub, textAlign: 'center' }}>
                  Click any strike row above to switch contract immediately
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  },
);
OptionBuyerDecayXrayCard.displayName = 'OptionBuyerDecayXrayCard';
