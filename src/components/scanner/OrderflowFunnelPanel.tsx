import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ExternalLink,
  Flame,
  Layers,
  Pause,
  Play,
  RefreshCw,
  Search,
  Shield,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { subscribeByoAuthPolicy } from '../../services/byoFeedPolicy';
import { subscribeSimulationMode } from '../../services/simulationFeedEngine';
import { openNseSpotChart } from './nse-chart-helper';
import {
  fetchCryptoFunnelSnapshot,
  fetchNseByoFunnelSnapshot,
  selectHeroPicks,
  sortFunnelItems,
  type FunnelMarket,
  type FunnelSnapshot,
  type FunnelSortMode,
  type FunnelStockItem,
} from './orderflow-funnel-engine';

type SideFilter = 'ALL' | 'BULL' | 'BEAR';

function formatPrice(val: number, market: FunnelMarket): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  const cur = market === 'NSE' ? '₹' : '$';
  if (val >= 1000) return `${cur}${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (val >= 10) return `${cur}${val.toFixed(2)}`;
  if (val >= 1) return `${cur}${val.toFixed(3)}`;
  if (val >= 0.01) return `${cur}${val.toFixed(4)}`;
  return `${cur}${val.toFixed(6)}`;
}

function formatFlow(val: number, market: FunnelMarket): string {
  if (!Number.isFinite(val)) return '--';
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (market === 'NSE') return `${sign}₹${abs.toFixed(1)} Cr`;
  return `${sign}$${abs.toFixed(2)}M`;
}

function formatBuildupShort(b: FunnelStockItem['oiBuildup']): string | null {
  if (b === 'LONG_BUILDUP') return 'LONG BUILD-UP';
  if (b === 'SHORT_COVERING') return 'SHORT COVERING';
  if (b === 'SHORT_BUILDUP') return 'SHORT BUILD-UP';
  if (b === 'LONG_UNWINDING') return 'LONG UNWINDING';
  return null;
}

function safeFixed(val: number | null | undefined, digits: number, fallback = '0'): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : fallback;
}

function formatCompactAxisPrice(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  if (val >= 1000) return val.toFixed(0);
  if (val >= 100) return val.toFixed(1);
  if (val >= 1) return val.toFixed(2);
  if (val >= 0.01) return val.toFixed(4);
  if (val >= 0.0001) return val.toFixed(5);
  return val.toExponential(1);
}

function obStatusLabel(
  status: NonNullable<FunnelStockItem['orderBlock']>['status'],
  isDark: boolean,
): {
  text: string;
  bg: string;
  color: string;
} {
  if (status === 'IN_ZONE') {
    return {
      text: 'IN OB ZONE',
      bg: isDark ? 'rgba(56, 189, 248, 0.2)' : 'rgba(2, 132, 199, 0.14)',
      color: isDark ? '#38BDF8' : '#0369A1',
    };
  }
  if (status === 'RETESTED_HELD') {
    return {
      text: 'RETESTED',
      bg: isDark ? 'rgba(16, 185, 129, 0.18)' : 'rgba(5, 150, 105, 0.14)',
      color: isDark ? '#34D399' : '#047857',
    };
  }
  return {
    text: 'UNTESTED OB',
    bg: isDark ? 'rgba(245, 158, 11, 0.18)' : 'rgba(217, 119, 6, 0.14)',
    color: isDark ? '#FBBF24' : '#B45309',
  };
}

function openFunnelSymbolChart(item: FunnelStockItem): void {
  if (item.market === 'NSE') {
    openNseSpotChart(item.symbol, { timeframe: '5m' });
    return;
  }
  const store = useAppStore.getState();
  const spotAltId = `BINANCE_SPOT:${item.symbol.toUpperCase()}`;
  const matched = store.instruments.find(
    (i) =>
      i.id.toUpperCase() === item.instrumentId.toUpperCase() ||
      i.id.toUpperCase() === spotAltId ||
      (i.symbol.toUpperCase() === item.symbol.toUpperCase() &&
        (i.dataProvider || '').toUpperCase().includes('BINANCE')),
  );
  if (matched) {
    const chartTab = store.chartTabs.find(
      (t) =>
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner' &&
        t.tabType !== 'journal' &&
        t.tabType !== 'calendar' &&
        t.tabType !== 'cot',
    );
    if (chartTab) {
      store.setActiveChartTab(chartTab.id);
    } else {
      store.addChartTab({ tabType: 'chart' });
    }
    store.setSelectedInstrument(matched);
    store.setActiveWorkspace('chart');
    return;
  }
  store.addChartTab({
    symbol: item.symbol,
    instrumentId: spotAltId,
    title: `${item.symbol} · 5m`,
    timeframe: '5m',
    chartType: 'candlestick',
    exchange: 'BINANCE',
  });
  store.setActiveWorkspace('chart');
}

/**
 * Mini SVG Candlestick + Order Block Zone (Z) + VWAP + Stop (S1) + Targets (R1/R2) Chart
 */
const HeroMiniChart: React.FC<{
  item: FunnelStockItem;
  isDark: boolean;
}> = React.memo(({ item, isDark }) => {
  const candles = item.candles.slice(-28);
  const ob = item.orderBlock;
  const W = 250;
  const H = 88;
  const padY = 8;
  const padR = 54;
  const plotW = W - padR;

  if (candles.length < 2) {
    return (
      <div
        style={{
          height: H,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 10,
          color: isDark ? '#64748B' : '#94A3B8',
          borderRadius: 6,
          background: isDark ? 'rgba(2, 6, 16, 0.5)' : 'rgba(15, 23, 42, 0.04)',
        }}
      >
        5m candles syncing...
      </div>
    );
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (const c of candles) {
    if (c.low < lo) lo = c.low;
    if (c.high > hi) hi = c.high;
  }
  if (ob) {
    lo = Math.min(lo, ob.bot, ob.stopPrice);
    hi = Math.max(hi, ob.top, ob.target1Price);
  }
  if (item.vwap > 0) {
    lo = Math.min(lo, item.vwap);
    hi = Math.max(hi, item.vwap);
  }
  const span = Math.max(hi - lo, Math.abs(lo) * 0.002, 1e-12);
  const yOf = (price: number) => padY + ((hi - price) / span) * (H - padY * 2);
  const stepX = plotW / Math.max(1, candles.length);

  // Collision-safe Y positioning for R1 / S1 / LTP right-axis tags
  const ltpTagY = Math.min(H - 12, Math.max(1, yOf(item.ltp) - 6));
  const r1TagYRaw = ob ? Math.min(H - 12, Math.max(1, yOf(ob.target1Price) - 6)) : 1;
  const s1TagYRaw = ob ? Math.min(H - 12, Math.max(1, yOf(ob.stopPrice) - 6)) : H - 12;
  const r1TagY = Math.abs(r1TagYRaw - ltpTagY) < 12 ? (r1TagYRaw <= ltpTagY ? Math.max(1, ltpTagY - 13) : Math.min(H - 12, ltpTagY + 13)) : r1TagYRaw;
  const s1TagY = Math.abs(s1TagYRaw - ltpTagY) < 12 ? (s1TagYRaw >= ltpTagY ? Math.min(H - 12, ltpTagY + 13) : Math.max(1, ltpTagY - 13)) : s1TagYRaw;

  const isBull = item.chgPct >= 0;
  const obFill =
    ob?.side === 'BULL' ? 'rgba(16, 185, 129, 0.22)' : 'rgba(242, 54, 69, 0.22)';
  const obStroke = ob?.side === 'BULL' ? '#10B981' : '#F23645';

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{
        width: '100%',
        height: H,
        display: 'block',
        borderRadius: 6,
        background: isDark ? 'rgba(3, 7, 18, 0.72)' : 'rgba(241, 245, 249, 0.9)',
      }}
      aria-label={`${item.symbol} 5m Order Block chart`}
    >
      {/* Subtle horizontal grid */}
      {[0.25, 0.5, 0.75].map((f) => (
        <line
          key={f}
          x1={0}
          y1={H * f}
          x2={plotW}
          y2={H * f}
          stroke={isDark ? 'rgba(148,163,184,0.08)' : 'rgba(15,23,42,0.08)'}
          strokeWidth={1}
        />
      ))}

      {/* Order Block Zone Box */}
      {ob && (
        <g>
          <rect
            x={2}
            y={Math.min(yOf(ob.top), yOf(ob.bot))}
            width={plotW - 4}
            height={Math.max(3, Math.abs(yOf(ob.bot) - yOf(ob.top)))}
            fill={obFill}
            stroke={obStroke}
            strokeWidth={0.9}
            strokeOpacity={0.75}
          />
          <text
            x={6}
            y={Math.min(H - 4, Math.max(10, yOf(ob.mid) + 3))}
            fontSize={7.5}
            fontWeight={700}
            fill={obStroke}
          >
            OB
          </text>
          {/* Stop S1 dashed line */}
          <line
            x1={2}
            y1={yOf(ob.stopPrice)}
            x2={plotW}
            y2={yOf(ob.stopPrice)}
            stroke="#F59E0B"
            strokeWidth={0.9}
            strokeDasharray="3 2"
          />
          {/* Target R1 dashed line */}
          <line
            x1={2}
            y1={yOf(ob.target1Price)}
            x2={plotW}
            y2={yOf(ob.target1Price)}
            stroke="#34D399"
            strokeWidth={0.9}
            strokeDasharray="3 2"
          />
        </g>
      )}

      {/* Session VWAP dotted line */}
      {item.vwap > 0 && (
        <line
          x1={0}
          y1={yOf(item.vwap)}
          x2={plotW}
          y2={yOf(item.vwap)}
          stroke="#38BDF8"
          strokeWidth={1}
          strokeDasharray="2 2"
          strokeOpacity={0.85}
        />
      )}

      {/* Candlesticks */}
      {candles.map((c, idx) => {
        const x = idx * stepX + stepX * 0.5;
        const up = c.close >= c.open;
        const col = up ? '#10B981' : '#F23645';
        const yH = yOf(c.high);
        const yL = yOf(c.low);
        const yO = yOf(c.open);
        const yC = yOf(c.close);
        const bodyTop = Math.min(yO, yC);
        const bodyH = Math.max(1.5, Math.abs(yC - yO));
        const bodyW = Math.max(2, stepX * 0.62);
        return (
          <g key={`${c.timeMs}-${idx}`}>
            <line x1={x} y1={yH} x2={x} y2={yL} stroke={col} strokeWidth={1} />
            <rect x={x - bodyW / 2} y={bodyTop} width={bodyW} height={bodyH} fill={col} rx={0.5} />
          </g>
        );
      })}

      {/* Right price tag column */}
      <g fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" fontSize={7.2} fontWeight={700}>
        {ob && (
          <>
            <rect x={plotW + 2} y={r1TagY} width={padR - 4} height={11} rx={2} fill={isDark ? 'rgba(16,185,129,0.22)' : 'rgba(5,150,105,0.16)'} />
            <text x={plotW + 4} y={r1TagY + 8.5} fill={isDark ? '#34D399' : '#047857'}>
              R1 {formatCompactAxisPrice(ob.target1Price)}
            </text>
            <rect x={plotW + 2} y={s1TagY} width={padR - 4} height={11} rx={2} fill={isDark ? 'rgba(245,158,11,0.22)' : 'rgba(217,119,6,0.16)'} />
            <text x={plotW + 4} y={s1TagY + 8.5} fill={isDark ? '#FBBF24' : '#B45309'}>
              S1 {formatCompactAxisPrice(ob.stopPrice)}
            </text>
          </>
        )}
        <rect
          x={plotW + 2}
          y={ltpTagY}
          width={padR - 4}
          height={11}
          rx={2}
          fill={isBull ? '#059669' : '#E11D48'}
        />
        <text
          x={plotW + 4}
          y={ltpTagY + 8.5}
          fill="#FFFFFF"
        >
          {formatCompactAxisPrice(item.ltp)}
        </text>
      </g>
    </svg>
  );
});

/**
 * Interactive Intraday Flow Funnel SVG (Left Column)
 */
const IntradayFlowFunnelSvg: React.FC<{
  items: readonly FunnelStockItem[];
  breadthHistory: readonly number[];
  bullCount: number;
  bearCount: number;
  hoveredSymbol: string | null;
  onHoverSymbol: (sym: string | null) => void;
  onSelectSymbol: (item: FunnelStockItem) => void;
  isDark: boolean;
}> = React.memo(({
  items,
  breadthHistory,
  bullCount,
  bearCount,
  hoveredSymbol,
  onHoverSymbol,
  onSelectSymbol,
  isDark,
}) => {
  const W = 420;
  const H = 370;
  const padL = 10;
  const padR = 76;
  const padT = 26;
  const padB = 22;
  const nowX = W - padR;

  const { maxPos, maxNeg, zeroY } = useMemo(() => {
    let mp = 1.5;
    let mn = 1.5;
    for (const it of items) {
      for (const p of it.pathPct) {
        if (p > mp) mp = p;
        if (p < -mn) mn = -p;
      }
      if (it.chgPct > mp) mp = it.chgPct;
      if (it.chgPct < -mn) mn = -it.chgPct;
    }
    const total = Math.max(1, bullCount + bearCount);
    const bullShare = Math.max(0.28, Math.min(0.72, bullCount / total));
    const zY = padT + (H - padT - padB) * bullShare;
    return { maxPos: mp * 1.08, maxNeg: mn * 1.08, zeroY: zY };
  }, [items, bullCount, bearCount]);

  const yForPct = useCallback(
    (pct: number) => {
      if (pct >= 0) {
        return zeroY - (pct / maxPos) * (zeroY - padT);
      }
      return zeroY + (Math.abs(pct) / maxNeg) * (H - padB - zeroY);
    },
    [zeroY, maxPos, maxNeg],
  );

  const buildPathD = useCallback(
    (pts: readonly number[]) => {
      if (pts.length === 0) return '';
      if (pts.length === 1) {
        const y = yForPct(pts[0]);
        return `M ${padL} ${y.toFixed(1)} L ${nowX} ${y.toFixed(1)}`;
      }
      return pts
        .map((p, idx) => {
          const x = padL + (idx / (pts.length - 1)) * (nowX - padL);
          const y = yForPct(p);
          return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
        })
        .join(' ');
    },
    [yForPct, nowX],
  );

  const breadthPathD = useMemo(() => {
    if (breadthHistory.length < 2) return '';
    return breadthHistory
      .map((b, idx) => {
        const x = padL + (idx / (breadthHistory.length - 1)) * (nowX - padL);
        const y = zeroY - (b / 100) * Math.min(zeroY - padT, H - padB - zeroY) * 0.65;
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');
  }, [breadthHistory, zeroY, nowX]);

  const topBull = useMemo(
    () => items.filter((i) => i.chgPct >= 0).sort((a, b) => b.chgPct - a.chgPct)[0] ?? null,
    [items],
  );
  const topBear = useMemo(
    () => items.filter((i) => i.chgPct < 0).sort((a, b) => a.chgPct - b.chgPct)[0] ?? null,
    [items],
  );
  const hoveredItem = useMemo(
    () => (hoveredSymbol ? items.find((i) => i.symbol === hoveredSymbol) ?? null : null),
    [items, hoveredSymbol],
  );

  return (
    <svg
      data-testid="orderflow-funnel-svg"
      viewBox={`0 0 ${W} ${H}`}
      style={{
        width: '100%',
        height: '100%',
        minHeight: 280,
        display: 'block',
        background: isDark
          ? 'radial-gradient(circle at 28% 22%, rgba(16, 185, 129, 0.08), transparent 44%), radial-gradient(circle at 30% 78%, rgba(242, 54, 69, 0.08), transparent 44%), #070B14'
          : '#F8FAFC',
        borderRadius: 8,
      }}
      aria-label="Intraday Orderflow Funnel"
    >
      {/* Subtle horizontal grid */}
      {[0.2, 0.5, 0.8].map((frac) => (
        <line
          key={frac}
          x1={padL}
          y1={padT + (H - padT - padB) * frac}
          x2={nowX}
          y2={padT + (H - padT - padB) * frac}
          stroke={isDark ? 'rgba(148,163,184,0.06)' : 'rgba(15,23,42,0.07)'}
          strokeWidth={1}
        />
      ))}

      {/* Zero line */}
      <line
        x1={padL}
        y1={zeroY}
        x2={W - 6}
        y2={zeroY}
        stroke={isDark ? 'rgba(226,232,240,0.22)' : 'rgba(15,23,42,0.22)'}
        strokeWidth={1}
      />

      {/* NOW vertical beam */}
      <line
        x1={nowX}
        y1={padT - 8}
        x2={nowX}
        y2={H - padB + 6}
        stroke={isDark ? 'rgba(148,163,184,0.42)' : 'rgba(51,65,85,0.35)'}
        strokeWidth={1.5}
      />
      <text
        x={nowX}
        y={H - 6}
        textAnchor="middle"
        fontSize={8.5}
        fontWeight={700}
        fill={isDark ? '#94A3B8' : '#475569'}
      >
        NOW
      </text>

      {/* Universe intraday paths */}
      {items.map((it) => {
        const isHov = hoveredSymbol === it.symbol;
        const isTop = topBull?.symbol === it.symbol || topBear?.symbol === it.symbol;
        const isBull = it.chgPct >= 0;
        const stroke = isBull ? '#10B981' : '#F23645';
        const opacity = hoveredSymbol
          ? isHov
            ? 1
            : 0.14
          : isTop
            ? 0.9
            : 0.3;
        const width = isHov ? 2.4 : isTop ? 1.5 : 1.0;
        return (
          <path
            key={it.symbol}
            d={buildPathD(it.pathPct)}
            fill="none"
            stroke={stroke}
            strokeWidth={width}
            strokeOpacity={opacity}
            style={{ cursor: 'pointer', transition: 'stroke-opacity 120ms ease' }}
            onMouseEnter={() => onHoverSymbol(it.symbol)}
            onMouseLeave={() => onHoverSymbol(null)}
            onClick={() => onSelectSymbol(it)}
          />
        );
      })}

      {/* Breadth line */}
      {breadthPathD && (
        <path
          d={breadthPathD}
          fill="none"
          stroke={isDark ? 'rgba(248,250,252,0.55)' : 'rgba(15,23,42,0.45)'}
          strokeWidth={1.25}
          strokeDasharray="3 3"
        />
      )}

      {/* Highlighted active/top labels at NOW */}
      {[hoveredItem, topBull, topBear]
        .filter((x, idx, arr): x is FunnelStockItem => Boolean(x) && arr.findIndex((y) => y?.symbol === x?.symbol) === idx)
        .slice(0, 3)
        .map((it) => {
          const y = yForPct(it.chgPct);
          const isBull = it.chgPct >= 0;
          const col = isBull ? (isDark ? '#34D399' : '#047857') : (isDark ? '#FB7185' : '#BE123C');
          const shortSym = it.symbol.replace(/USDT$/, '');
          return (
            <g key={`lbl-${it.symbol}`}>
              <circle cx={nowX} cy={y} r={3.5} fill={col} stroke={isDark ? '#0B1120' : '#FFFFFF'} strokeWidth={1.2} />
              <text
                x={nowX + 6}
                y={Math.min(H - padB, Math.max(padT + 4, y + 3))}
                fontSize={8.5}
                fontWeight={800}
                fill={col}
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                {shortSym} {isBull ? '+' : ''}
                {safeFixed(it.chgPct, 1)}%
              </text>
            </g>
          );
        })}

      {/* Top Breadth Counters */}
      <g fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" fontSize={9.5} fontWeight={800}>
        <text x={padL + 2} y={14} fill={isDark ? '#10B981' : '#047857'}>
          ▲ BULLISH {bullCount}
        </text>
        <text x={padL + 102} y={14} fill={isDark ? '#F23645' : '#BE123C'}>
          ▼ BEARISH {bearCount}
        </text>
        <text x={nowX - 4} y={14} textAnchor="end" fill={isDark ? '#64748B' : '#475569'} fontSize={8.5}>
          +{safeFixed(maxPos, 1)}% / -{safeFixed(maxNeg, 1)}%
        </text>
      </g>
    </svg>
  );
});

/**
 * Single Volume-at-Price (VAP) Contender Tile (Middle Column)
 */
const VapContenderTile: React.FC<{
  item: FunnelStockItem;
  rank: number;
  isHovered: boolean;
  onHover: (sym: string | null) => void;
  onOpenChart: (item: FunnelStockItem) => void;
  isDark: boolean;
}> = React.memo(({ item, rank, isHovered, onHover, onOpenChart, isDark }) => {
  const isBull = item.chgPct >= 0;
  const accent = isBull ? (isDark ? '#10B981' : '#047857') : (isDark ? '#F23645' : '#BE123C');
  const shortSym = item.symbol.replace(/USDT$/, '');
  const buildup = formatBuildupShort(item.oiBuildup);
  const obMeta = item.orderBlock ? obStatusLabel(item.orderBlock.status, isDark) : null;

  return (
    <button
      type="button"
      data-testid={`funnel-tile-${item.symbol}`}
      onMouseEnter={() => onHover(item.symbol)}
      onMouseLeave={() => onHover(null)}
      onClick={() => onOpenChart(item)}
      title={`Open ${item.symbol} chart · Setup ${item.setupScore} · ${item.confluence.agreeCount}/5 flow`}
      style={{
        position: 'relative',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '7px 8px',
        minHeight: 76,
        borderRadius: 7,
        border: `1px solid ${
          isHovered
            ? accent
            : isBull
              ? 'rgba(16, 185, 129, 0.28)'
              : 'rgba(242, 54, 69, 0.28)'
        }`,
        background: isDark ? '#0B101B' : '#FFFFFF',
        cursor: 'pointer',
        textAlign: 'left',
        transition: 'border-color 120ms ease, transform 120ms ease',
        boxShadow: isHovered ? `0 0 0 1px ${accent}55` : 'none',
      }}
    >
      {/* Background Real Volume-at-Price (VAP) Profile Ladder */}
      {item.vapBins.length > 0 && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: '4px 3px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 1,
            pointerEvents: 'none',
            opacity: isDark ? 0.55 : 0.32,
          }}
        >
          {item.vapBins.map((bin, idx) => {
            const totalPct = Math.round(bin.widthRatio * 100);
            const buyShare = bin.totalVolume > 0 ? bin.buyVolume / bin.totalVolume : 0.5;
            const buyW = Math.round(totalPct * buyShare);
            const sellW = Math.max(0, totalPct - buyW);
            return (
              <div
                key={idx}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  height: 3,
                  borderLeft: bin.inValueArea ? '2px solid rgba(56, 189, 248, 0.65)' : '2px solid transparent',
                  background: bin.inObZone
                    ? isBull
                      ? 'rgba(16, 185, 129, 0.22)'
                      : 'rgba(242, 54, 69, 0.22)'
                    : 'transparent',
                }}
              >
                {bin.isPoc ? (
                  <div
                    style={{
                      width: `${Math.max(18, totalPct)}%`,
                      height: '100%',
                      background: isDark ? 'rgba(248, 250, 252, 0.85)' : '#0F172A',
                      borderRadius: 1,
                    }}
                  />
                ) : (
                  <>
                    <div
                      style={{
                        width: `${buyW}%`,
                        height: '100%',
                        background: 'rgba(16, 185, 129, 0.8)',
                      }}
                    />
                    <div
                      style={{
                        width: `${sellW}%`,
                        height: '100%',
                        background: 'rgba(242, 54, 69, 0.8)',
                      }}
                    />
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Foreground Tile Data */}
      <div style={{ position: 'relative', zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 800,
              fontFamily: 'ui-monospace, monospace',
              padding: '1px 4px',
              borderRadius: 3,
              background: isBull ? 'rgba(16, 185, 129, 0.2)' : 'rgba(242, 54, 69, 0.2)',
              color: accent,
            }}
          >
            {String(rank).padStart(2, '0')}
          </span>
          <span
            style={{
              fontSize: 12,
              fontWeight: 800,
              color: isDark ? '#F8FAFC' : '#0F172A',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {shortSym}
          </span>
        </div>
        <span
          style={{
            fontSize: 11.5,
            fontWeight: 800,
            fontFamily: 'ui-monospace, monospace',
            color: accent,
          }}
        >
          {isBull ? '+' : ''}
          {safeFixed(item.chgPct, 2)}%
        </span>
      </div>

      <div style={{ position: 'relative', zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, marginTop: 4 }}>
        <span
          style={{
            fontSize: 10,
            fontFamily: 'ui-monospace, monospace',
            color: isDark ? '#CBD5E1' : '#334155',
            fontWeight: 600,
          }}
        >
          {formatPrice(item.ltp, item.market)}
        </span>
        {/* 5-Signal Confluence Dots */}
        <span
          aria-label={`${item.confluence.agreeCount} of 5 confluence`}
          style={{ display: 'inline-flex', gap: 2.5, alignItems: 'center' }}
        >
          {[0, 1, 2, 3, 4].map((d) => (
            <span
              key={d}
              style={{
                width: 4.5,
                height: 4.5,
                borderRadius: '50%',
                background:
                  d < item.confluence.agreeCount
                    ? accent
                    : isDark
                      ? 'rgba(148,163,184,0.22)'
                      : 'rgba(15,23,42,0.16)',
              }}
            />
          ))}
        </span>
      </div>

      <div style={{ position: 'relative', zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, marginTop: 4 }}>
        {obMeta ? (
          <span
            style={{
              fontSize: 8.5,
              fontWeight: 800,
              padding: '1px 4px',
              borderRadius: 3,
              background: obMeta.bg,
              color: obMeta.color,
              letterSpacing: '0.03em',
            }}
          >
            {obMeta.text}
          </span>
        ) : buildup ? (
          <span
            style={{
              fontSize: 8.5,
              fontWeight: 700,
              color: isDark ? '#94A3B8' : '#475569',
            }}
          >
            {buildup}
          </span>
        ) : (
          <span style={{ fontSize: 8.5, color: isDark ? '#94A3B8' : '#475569' }}>
            Buy {safeFixed(item.buyPct, 0)}%
          </span>
        )}
        <span
          style={{
            fontSize: 9,
            fontWeight: 700,
            fontFamily: 'ui-monospace, monospace',
            color: isDark ? '#94A3B8' : '#475569',
          }}
        >
          S:{Math.round(item.setupScore)}
        </span>
      </div>
    </button>
  );
});

export const OrderflowFunnelPanel: React.FC = React.memo(() => {
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const [market, setMarket] = useState<FunnelMarket>('CRYPTO');
  const [sideFilter, setSideFilter] = useState<SideFilter>('ALL');
  const [sectorFilter, setSectorFilter] = useState<string>('ALL');
  const [sortMode, setSortMode] = useState<FunnelSortMode>('SETUP_SCORE');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [paused, setPaused] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [snapshot, setSnapshot] = useState<FunnelSnapshot | null>(null);
  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const [paneWidth, setPaneWidth] = useState<number>(1200);

  useEffect(() => {
    const el = gridContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (typeof w === 'number' && w > 0) setPaneWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const loadSnapshot = useCallback(async (targetMarket: FunnelMarket) => {
    abortRef.current?.abort();
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    abortRef.current = ctrl;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const next =
        targetMarket === 'NSE'
          ? await fetchNseByoFunnelSnapshot(ctrl?.signal)
          : await fetchCryptoFunnelSnapshot(ctrl?.signal);
      if (seq !== requestSeqRef.current || ctrl?.signal.aborted) return;
      setSnapshot(next);
    } catch (err) {
      if (seq !== requestSeqRef.current || ctrl?.signal.aborted) return;
      setSnapshot({
        market: targetMarket,
        sourceLabel: targetMarket === 'NSE' ? 'BYO Broker' : 'Binance Live',
        status: 'ERROR',
        statusMessage: err instanceof Error ? err.message : 'Unable to load funnel data.',
        updatedAtMs: Date.now(),
        items: [],
        sectors: [],
        breadthHistory: [],
        bullCount: 0,
        bearCount: 0,
        flatCount: 0,
        oiMix: { longBuildup: 0, shortCovering: 0, shortBuildup: 0, longUnwinding: 0 },
      });
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setSectorFilter('ALL');
    setHoveredSymbol(null);
    void loadSnapshot(market);
  }, [market, loadSnapshot]);

  // Re-evaluate immediately when any BYO broker connects/disconnects or Simulation Mode toggles
  useEffect(() => {
    const unsubByo = subscribeByoAuthPolicy(() => {
      void loadSnapshot(market);
    });
    const unsubSim = subscribeSimulationMode(() => {
      void loadSnapshot(market);
    });
    return () => {
      unsubByo();
      unsubSim();
    };
  }, [market, loadSnapshot]);

  // Auto-refresh every 25s while visible & unpaused
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (useAppStore.getState().activeWorkspace !== 'scanner') return;
      void loadSnapshot(market);
    }, 25_000);
    return () => window.clearInterval(timer);
  }, [market, paused, loadSnapshot]);

  const totalBullCount = useMemo(
    () => (snapshot?.items ?? []).filter((i) => i.chgPct >= 0).length,
    [snapshot],
  );
  const totalBearCount = useMemo(
    () => (snapshot?.items ?? []).filter((i) => i.chgPct < 0).length,
    [snapshot],
  );

  const filteredItems = useMemo(() => {
    const base = snapshot?.items ?? [];
    const q = searchQuery.trim().toUpperCase();
    return base.filter((it) => {
      if (sideFilter === 'BULL' && it.chgPct < 0) return false;
      if (sideFilter === 'BEAR' && it.chgPct >= 0) return false;
      if (sectorFilter !== 'ALL' && it.sector !== sectorFilter) return false;
      if (q && !it.symbol.toUpperCase().includes(q) && !it.displayName.toUpperCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [snapshot, sideFilter, sectorFilter, searchQuery]);

  const bullRanked = useMemo(
    () => sortFunnelItems(filteredItems.filter((i) => i.chgPct >= 0), sortMode),
    [filteredItems, sortMode],
  );
  const bearRanked = useMemo(
    () => sortFunnelItems(filteredItems.filter((i) => i.chgPct < 0), sortMode),
    [filteredItems, sortMode],
  );

  const bullHeroPicks = useMemo(() => selectHeroPicks(bullRanked, 3, 2), [bullRanked]);
  const bearHeroPicks = useMemo(() => selectHeroPicks(bearRanked, 3, 2), [bearRanked]);

  const inspectedItem = useMemo(() => {
    if (hoveredSymbol) {
      const found = filteredItems.find((i) => i.symbol === hoveredSymbol);
      if (found) return found;
    }
    return bullHeroPicks[0] ?? bearHeroPicks[0] ?? filteredItems[0] ?? null;
  }, [hoveredSymbol, filteredItems, bullHeroPicks, bearHeroPicks]);

  const colors = useMemo(
    () => ({
      bg: isDark ? '#090D16' : '#F8FAFC',
      cardBg: isDark ? '#0E1422' : '#FFFFFF',
      border: isDark ? 'rgba(255,255,255,0.08)' : '#E2E8F0',
      text: isDark ? '#F1F5F9' : '#0F172A',
      muted: isDark ? '#94A3B8' : '#475569',
      inputBg: isDark ? '#070B14' : '#F1F5F9',
      bullText: isDark ? '#34D399' : '#047857',
      bearText: isDark ? '#FB7185' : '#BE123C',
      skyText: isDark ? '#38BDF8' : '#0369A1',
      amberText: isDark ? '#FBBF24' : '#B45309',
    }),
    [isDark],
  );

  const isCompactStack = paneWidth < 940;
  const gridCols =
    paneWidth >= 940
      ? 'minmax(240px, 1.05fr) minmax(280px, 1.25fr) minmax(280px, 1.15fr)'
      : paneWidth >= 640
        ? 'repeat(2, minmax(0, 1fr))'
        : 'minmax(0, 1fr)';

  const updatedLabel = snapshot?.updatedAtMs
    ? new Date(snapshot.updatedAtMs).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '--:--:--';

  return (
    <div
      data-testid="orderflow-funnel-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        background: colors.bg,
        color: colors.text,
        overflow: 'hidden',
      }}
    >
      {/* Top Institutional Controls Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '9px 14px',
          borderBottom: `1px solid ${colors.border}`,
          background: isDark ? '#0C111E' : '#FFFFFF',
          flexShrink: 0,
        }}
      >
        {/* Left: Title + Market Switcher */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Flame size={15} color="#38BDF8" />
            <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: '-0.01em' }}>
              Orderflow &amp; OB Funnel
            </span>
          </div>

          <div
            role="group"
            aria-label="Funnel Market"
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 6,
              background: colors.inputBg,
              border: `1px solid ${colors.border}`,
            }}
          >
            {(
              [
                { id: 'CRYPTO', label: 'Crypto (BYO)' },
                { id: 'NSE', label: 'NSE F&O (BYO)' },
              ] as const
            ).map((m) => {
              const active = market === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`funnel-market-${m.id}`}
                  onClick={() => setMarket(m.id)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 4,
                    border: 'none',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: active ? '#2962FF' : 'transparent',
                    color: active ? '#FFFFFF' : colors.muted,
                  }}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {/* Search input */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 8px',
              borderRadius: 6,
              background: colors.inputBg,
              border: `1px solid ${colors.border}`,
            }}
          >
            <Search size={12} color={colors.muted} />
            <input
              type="text"
              aria-label="Search symbol in Orderflow Funnel"
              data-testid="funnel-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search symbol..."
              style={{
                width: 110,
                background: 'transparent',
                border: 'none',
                outline: 'none',
                color: colors.text,
                fontSize: 11.5,
              }}
            />
          </div>

          {/* Side Filter */}
          <div style={{ display: 'inline-flex', gap: 4 }}>
            {(
              [
                { id: 'ALL', label: `All (${snapshot?.items.length ?? 0})` },
                { id: 'BULL', label: `Bullish (${totalBullCount})` },
                { id: 'BEAR', label: `Bearish (${totalBearCount})` },
              ] as const
            ).map((sf) => {
              const active = sideFilter === sf.id;
              const activeBg =
                sf.id === 'BULL'
                  ? 'rgba(16,185,129,0.2)'
                  : sf.id === 'BEAR'
                    ? 'rgba(242,54,69,0.2)'
                    : 'rgba(56,189,248,0.18)';
              const activeCol =
                sf.id === 'BULL' ? colors.bullText : sf.id === 'BEAR' ? colors.bearText : colors.skyText;
              return (
                <button
                  key={sf.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`funnel-side-${sf.id}`}
                  onClick={() => setSideFilter(sf.id)}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 5,
                    border: `1px solid ${active ? activeCol : colors.border}`,
                    background: active ? activeBg : 'transparent',
                    color: active ? activeCol : colors.muted,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {sf.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Sector, Sort & Live Status */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            aria-label="Filter by sector"
            data-testid="funnel-sector-select"
            value={sectorFilter}
            onChange={(e) => setSectorFilter(e.target.value)}
            style={{
              padding: '4px 8px',
              borderRadius: 6,
              background: colors.inputBg,
              border: `1px solid ${colors.border}`,
              color: colors.text,
              fontSize: 11,
              fontWeight: 600,
            }}
          >
            <option value="ALL">All Sectors</option>
            {(snapshot?.sectors ?? []).map((sec) => (
              <option key={sec.sector} value={sec.sector}>
                {sec.sector} ({sec.avgChgPct >= 0 ? '+' : ''}
                {sec.avgChgPct.toFixed(1)}%)
              </option>
            ))}
          </select>

          <select
            aria-label="Sort funnel"
            data-testid="funnel-sort-select"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as FunnelSortMode)}
            style={{
              padding: '4px 8px',
              borderRadius: 6,
              background: colors.inputBg,
              border: `1px solid ${colors.border}`,
              color: colors.text,
              fontSize: 11,
              fontWeight: 600,
            }}
          >
            <option value="SETUP_SCORE">Sort: Setup Score (Flow + OB)</option>
            <option value="MAX_MOVERS">Sort: Max Movers (% Chg)</option>
            <option value="STRONGEST_FLOW">Sort: Strongest Flow (5/5)</option>
          </select>

          <span
            data-testid="funnel-status-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 8px',
              borderRadius: 999,
              fontSize: 10.5,
              fontWeight: 700,
              fontFamily: 'ui-monospace, monospace',
              background:
                snapshot?.status === 'LIVE'
                  ? 'rgba(16, 185, 129, 0.14)'
                  : 'rgba(245, 158, 11, 0.14)',
              color: snapshot?.status === 'LIVE' ? colors.bullText : colors.amberText,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: snapshot?.status === 'LIVE' ? '#10B981' : '#F59E0B',
              }}
            />
            {loading ? 'SCANNING' : snapshot?.status === 'LIVE' ? `LIVE · ${updatedLabel}` : snapshot?.status ?? 'READY'}
          </span>

          <button
            type="button"
            aria-label={paused ? 'Resume auto refresh' : 'Pause auto refresh'}
            onClick={() => setPaused((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 6,
              border: `1px solid ${colors.border}`,
              background: colors.inputBg,
              color: colors.text,
              cursor: 'pointer',
            }}
          >
            {paused ? <Play size={12} /> : <Pause size={12} />}
          </button>

          <button
            type="button"
            data-testid="funnel-refresh-btn"
            aria-label="Refresh Orderflow Funnel"
            onClick={() => void loadSnapshot(market)}
            disabled={loading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 6,
              border: `1px solid ${colors.border}`,
              background: colors.inputBg,
              color: colors.text,
              cursor: loading ? 'not-allowed' : 'pointer',
            }}
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      {/* Broker Required / Error Empty State */}
      {!loading && snapshot && snapshot.items.length === 0 ? (
        <div
          data-testid="funnel-empty-state"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 28,
            textAlign: 'center',
            gap: 12,
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: 'rgba(56, 189, 248, 0.12)',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#38BDF8',
            }}
          >
            <Shield size={20} />
          </div>
          <div style={{ fontSize: 15, fontWeight: 800 }}>
            {snapshot.status === 'BROKER_REQUIRED'
              ? market === 'CRYPTO'
                ? 'Connect Your Binance API Key for Live Crypto Funnel'
                : 'Connect Your Indian Broker for Live NSE F&O Funnel'
              : 'Feed Temporarily Unavailable'}
          </div>
          <div style={{ fontSize: 12, color: colors.muted, maxWidth: 460, lineHeight: 1.55 }}>
            {snapshot.statusMessage}
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
            {snapshot.status === 'BROKER_REQUIRED' && (
              <button
                type="button"
                data-testid="funnel-connect-broker-btn"
                onClick={() => useAppStore.getState().openBrokerConnectPanel()}
                style={{
                  padding: '7px 14px',
                  borderRadius: 6,
                  border: 'none',
                  background: '#2962FF',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {market === 'CRYPTO' ? 'Connect Binance API Key' : 'Connect Indian Broker'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadSnapshot(market)}
              style={{
                padding: '7px 14px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
                color: colors.text,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Retry Scan
            </button>
          </div>
        </div>
      ) : (
        /* Main Responsive Institutional Terminal Grid (3 cols >=940px, 2 cols 640-939px, 1 col <640px) */
        <div
          ref={gridContainerRef}
          style={{
            flex: 1,
            minHeight: 0,
            display: 'grid',
            gridTemplateColumns: gridCols,
            gap: 10,
            padding: 10,
            overflowX: 'hidden',
            overflowY: isCompactStack ? 'auto' : 'hidden',
            alignContent: isCompactStack ? 'start' : 'stretch',
          }}
        >
          {/* COLUMN 1: Intraday Flow Funnel + Sector Strength + OI Mix */}
          <section
            aria-label="Intraday Flow Funnel"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              minHeight: isCompactStack ? 360 : 0,
              overflow: 'hidden',
              background: colors.cardBg,
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: colors.muted }}>
                Session Flow Funnel
              </span>
              <span style={{ fontSize: 10, color: colors.muted, fontFamily: 'ui-monospace, monospace' }}>
                {snapshot?.sourceLabel ?? 'Scanning...'}
              </span>
            </div>

            <div style={{ flex: 1, minHeight: 220 }}>
              <IntradayFlowFunnelSvg
                items={filteredItems}
                breadthHistory={snapshot?.breadthHistory ?? []}
                bullCount={bullRanked.length}
                bearCount={bearRanked.length}
                hoveredSymbol={hoveredSymbol}
                onHoverSymbol={setHoveredSymbol}
                onSelectSymbol={openFunnelSymbolChart}
                isDark={isDark}
              />
            </div>

            {/* NSE OI Buildup Mix Bar (when available) */}
            {market === 'NSE' && snapshot && (
              <div
                style={{
                  padding: '6px 8px',
                  borderRadius: 6,
                  background: colors.inputBg,
                  border: `1px solid ${colors.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 10,
                  fontFamily: 'ui-monospace, monospace',
                }}
              >
                <span style={{ color: colors.bullText, fontWeight: 700 }}>LB {snapshot.oiMix.longBuildup}</span>
                <span style={{ color: colors.skyText, fontWeight: 700 }}>SC {snapshot.oiMix.shortCovering}</span>
                <span style={{ color: colors.bearText, fontWeight: 700 }}>SB {snapshot.oiMix.shortBuildup}</span>
                <span style={{ color: colors.amberText, fontWeight: 700 }}>LU {snapshot.oiMix.longUnwinding}</span>
              </div>
            )}

            {/* Sector Strength Strip */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, maxHeight: 74, overflowY: 'auto' }}>
              {(snapshot?.sectors ?? []).map((sec) => {
                const pos = sec.avgChgPct >= 0;
                const active = sectorFilter === sec.sector;
                return (
                  <button
                    key={sec.sector}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSectorFilter(active ? 'ALL' : sec.sector)}
                    style={{
                      padding: '3px 7px',
                      borderRadius: 5,
                      border: `1px solid ${active ? colors.skyText : colors.border}`,
                      background: active
                        ? 'rgba(56,189,248,0.16)'
                        : pos
                          ? 'rgba(16,185,129,0.08)'
                          : 'rgba(242,54,69,0.08)',
                      color: pos ? colors.bullText : colors.bearText,
                      fontSize: 10,
                      fontWeight: 700,
                      fontFamily: 'ui-monospace, monospace',
                      cursor: 'pointer',
                    }}
                  >
                    {sec.sector} {pos ? '+' : ''}
                    {safeFixed(sec.avgChgPct, 1)}%
                  </button>
                );
              })}
            </div>
          </section>

          {/* COLUMN 2: Volume-at-Price (VAP) Contender Tiles Mosaic */}
          <section
            aria-label="Volume-at-Price Contender Tiles"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              minHeight: isCompactStack ? 360 : 0,
              overflowY: 'auto',
              background: colors.cardBg,
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: colors.muted }}>
                Volume-at-Price (VAP) Contender Tiles
              </span>
              <span style={{ fontSize: 10, color: colors.muted }}>
                Green=Buy · Red=Sell · White=POC
              </span>
            </div>

            {filteredItems.length === 0 && !loading && (
              <div
                data-testid="funnel-no-filter-matches"
                style={{
                  margin: 'auto',
                  textAlign: 'center',
                  padding: '24px 12px',
                  color: colors.muted,
                  fontSize: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span>No symbols match the current search, side, or sector filter.</span>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSideFilter('ALL');
                    setSectorFilter('ALL');
                  }}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 5,
                    border: `1px solid ${colors.border}`,
                    background: colors.inputBg,
                    color: colors.text,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Clear Filters
                </button>
              </div>
            )}

            {/* Bullish Tiles */}
            {sideFilter !== 'BEAR' && bullRanked.length > 0 && (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 6, fontSize: 10.5, fontWeight: 800, color: colors.bullText }}>
                  <TrendingUp size={12} />
                  <span>BULLISH FLOW ({bullRanked.length})</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                  {bullRanked.slice(0, 10).map((it, idx) => (
                    <VapContenderTile
                      key={it.symbol}
                      item={it}
                      rank={idx + 1}
                      isHovered={hoveredSymbol === it.symbol}
                      onHover={setHoveredSymbol}
                      onOpenChart={openFunnelSymbolChart}
                      isDark={isDark}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Bearish Tiles */}
            {sideFilter !== 'BULL' && bearRanked.length > 0 && (
              <div style={{ marginTop: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 6, fontSize: 10.5, fontWeight: 800, color: colors.bearText }}>
                  <TrendingDown size={12} />
                  <span>BEARISH FLOW ({bearRanked.length})</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                  {bearRanked.slice(0, 10).map((it, idx) => (
                    <VapContenderTile
                      key={it.symbol}
                      item={it}
                      rank={idx + 1}
                      isHovered={hoveredSymbol === it.symbol}
                      onHover={setHoveredSymbol}
                      onOpenChart={openFunnelSymbolChart}
                      isDark={isDark}
                    />
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* COLUMN 3: Deep Flow Inspector + Top 3 Bullish & Top 3 Bearish Hero OB Cards */}
          <section
            aria-label="Top Order Block Picks and Inspector"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              minHeight: isCompactStack ? 360 : 0,
              gridColumn: paneWidth >= 640 && paneWidth < 940 ? '1 / -1' : undefined,
              overflowY: 'auto',
              background: colors.cardBg,
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: 10,
            }}
          >
            {/* Active Deep Flow & OB Inspector */}
            {inspectedItem && (
              <div
                data-testid="funnel-inspector-card"
                style={{
                  padding: 10,
                  borderRadius: 8,
                  border: `1px solid ${
                    inspectedItem.chgPct >= 0
                      ? 'rgba(16,185,129,0.42)'
                      : 'rgba(242,54,69,0.42)'
                  }`,
                  background: isDark ? '#070C17' : '#F8FAFC',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Activity size={13} color="#38BDF8" />
                      <span style={{ fontSize: 13, fontWeight: 800 }}>
                        {inspectedItem.symbol.replace(/USDT$/, '')}
                      </span>
                      <span style={{ fontSize: 10, color: colors.muted }}>{inspectedItem.sector}</span>
                    </div>
                    <div style={{ fontSize: 10, color: colors.muted, marginTop: 2 }}>
                      {inspectedItem.confluence.agreeCount}/5 {inspectedItem.confluence.side} · Strength {inspectedItem.strengthScore} · Setup {inspectedItem.setupScore}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid={`funnel-open-chart-${inspectedItem.symbol}`}
                    onClick={() => openFunnelSymbolChart(inspectedItem)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '5px 9px',
                      borderRadius: 5,
                      border: 'none',
                      background: '#2962FF',
                      color: '#FFFFFF',
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <span>Chart</span>
                    <ExternalLink size={11} />
                  </button>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 6,
                    marginTop: 8,
                    fontSize: 10,
                    fontFamily: 'ui-monospace, monospace',
                  }}
                >
                  <div>
                    <div style={{ color: colors.muted, fontSize: 9 }}>VWAP / POC</div>
                    <div style={{ fontWeight: 700 }}>
                      {formatPrice(inspectedItem.vwap, inspectedItem.market)}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: colors.muted, fontSize: 9 }}>BUY% / FLOW</div>
                    <div style={{ fontWeight: 700, color: inspectedItem.buyPct >= 50 ? colors.bullText : colors.bearText }}>
                      {safeFixed(inspectedItem.buyPct, 0)}% · {formatFlow(inspectedItem.netFlowValue, inspectedItem.market)}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: colors.muted, fontSize: 9 }}>ORDER BLOCK</div>
                    <div style={{ fontWeight: 700, color: inspectedItem.orderBlock ? colors.skyText : colors.muted }}>
                      {inspectedItem.orderBlock
                        ? `Q:${inspectedItem.orderBlock.quality} · R:${safeFixed(inspectedItem.orderBlock.riskPct, 2)}%`
                        : 'No Active OB'}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Top Hero Picks Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 }}>
              <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: colors.muted }}>
                Top Order-Block Picks
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 9.5, color: colors.muted }}>
                <Layers size={10} /> Max 2 / sector
              </span>
            </div>

            {/* Hero Cards List (Top 3 Bull + Top 3 Bear) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[
                ...bullHeroPicks.map((item, i) => ({ item, rank: i + 1 })),
                ...bearHeroPicks.map((item, i) => ({ item, rank: i + 1 })),
              ].map(({ item, rank }) => {
                const isBull = item.chgPct >= 0;
                const accent = isBull ? '#10B981' : '#F23645';
                const ob = item.orderBlock;
                return (
                  <div
                    key={`hero-${item.symbol}`}
                    data-testid={`funnel-hero-card-${item.symbol}`}
                    onMouseEnter={() => setHoveredSymbol(item.symbol)}
                    onMouseLeave={() => setHoveredSymbol(null)}
                    style={{
                      padding: 9,
                      borderRadius: 8,
                      border: `1px solid ${
                        hoveredSymbol === item.symbol
                          ? accent
                          : isBull
                            ? 'rgba(16, 185, 129, 0.3)'
                            : 'rgba(242, 54, 69, 0.3)'
                      }`,
                      background: isDark ? '#0A0F1A' : '#FFFFFF',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 800,
                            padding: '2px 5px',
                            borderRadius: 4,
                            background: isBull ? 'rgba(16,185,129,0.2)' : 'rgba(242,54,69,0.2)',
                            color: accent,
                          }}
                        >
                          {isBull ? 'BULL' : 'BEAR'} #{rank}
                        </span>
                        <span style={{ fontSize: 12.5, fontWeight: 800 }}>
                          {item.symbol.replace(/USDT$/, '')}
                        </span>
                        <span style={{ fontSize: 11, fontWeight: 800, fontFamily: 'ui-monospace, monospace', color: accent }}>
                          {isBull ? '+' : ''}
                          {safeFixed(item.chgPct, 2)}%
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openFunnelSymbolChart(item)}
                        style={{
                          padding: '3px 7px',
                          borderRadius: 4,
                          border: `1px solid ${colors.border}`,
                          background: colors.inputBg,
                          color: colors.text,
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Open ↗
                      </button>
                    </div>

                    <HeroMiniChart item={item} isDark={isDark} />

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        marginTop: 6,
                        fontSize: 10,
                        fontFamily: 'ui-monospace, monospace',
                        color: colors.muted,
                      }}
                    >
                      <span>
                        Zone:{' '}
                        <strong style={{ color: colors.text }}>
                          {ob ? `${formatPrice(ob.bot, item.market)}–${formatPrice(ob.top, item.market)}` : 'Tracking'}
                        </strong>
                      </span>
                      <span>
                        Setup <strong style={{ color: accent }}>{Math.round(item.setupScore)}</strong> · R:R{' '}
                        <strong style={{ color: colors.skyText }}>{ob ? `1:${safeFixed(ob.rr2, 1)}` : '--'}</strong>
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </div>
  );
});
