import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FastForward,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Square,
  TrendingUp,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { resolveOptionLotMeta } from '../../services/trading/ExchangeSpecEngine';
import type { CanonicalCandle, OptionChainSnapshot, Timeframe } from '../../types/market';
import {
  analyzeStrategyPayoff,
  buildStrategyTemplateLegs,
  estimateOptionCharges,
  estimateStrategyMargin,
  type StrategyLeg,
  type StrategyTemplateId,
} from '../scanner/payoff-engine';
import {
  synthesizeReplayOptionChainSnapshot,
  trimNsePostCloseAuctionBars,
} from './optionAnalyticsEngine';

export interface OptionReplaySimulatorViewProps {
  data: OptionChainSnapshot | null;
  underlying: string;
  currencySymbol: string;
  isNseMode: boolean;
  isDark: boolean;
}

interface SimVirtualPosition {
  id: string;
  action: 'BUY' | 'SELL';
  side: 'CALL' | 'PUT';
  strike: number;
  lots: number;
  entryPrice: number;
  entryTimeMs: number;
  entryIv: number;
}

interface SimTradeLogEntry {
  id: string;
  timeMs: number;
  kind: 'OPEN' | 'CLOSE';
  action: 'BUY' | 'SELL';
  side: 'CALL' | 'PUT';
  strike: number;
  lots: number;
  price: number;
  pnl: number | null;
}

function getDefaultStrikeStep(spot: number, underlying: string, isNse: boolean): number {
  const und = underlying.toUpperCase();
  if (isNse) {
    if (und === 'NIFTY' || und === 'FINNIFTY') return 50;
    if (und === 'BANKNIFTY' || und === 'NIFTYNXT50') return 100;
    if (und === 'MIDCPNIFTY') return 25;
    if (spot >= 5000) return 50;
    if (spot >= 2000) return 20;
    if (spot >= 1000) return 10;
    if (spot >= 500) return 5;
    return 2.5;
  }
  if (und === 'BTC') return 500;
  if (und === 'ETH') return 25;
  if (spot >= 1000) return 25;
  if (spot >= 100) return 5;
  return 1;
}

function fmtSimTimestamp(tsMs: number, isNse: boolean): string {
  const d = new Date(isNse ? tsMs + 19_800_000 : tsMs);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${String(d.getUTCDate()).padStart(2, '0')} ${mon} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function fmtPnl(val: number, cur: string): string {
  if (!Number.isFinite(val)) return `${cur}0`;
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}${cur}${Math.abs(val).toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(val) >= 100 ? 0 : 2,
  })}`;
}

export const OptionReplaySimulatorView: React.FC<OptionReplaySimulatorViewProps> = React.memo(
  ({ data, underlying, currencySymbol, isNseMode, isDark }) => {
    const [timeframe, setTimeframe] = useState<'5m' | '15m'>('5m');
    const [initialDte, setInitialDte] = useState<number>(3);
    const [baseAtmIv, setBaseAtmIv] = useState<number>(() => {
      const atmRow = data?.strikes?.find((r) => r.isAtm);
      const liveIv = atmRow ? ((atmRow.call.iv || 0) + (atmRow.put.iv || 0)) * 0.5 : 0;
      return liveIv > 2 ? Number(liveIv.toFixed(1)) : isNseMode ? 15 : 50;
    });
    const [candles, setCandles] = useState<CanonicalCandle[]>([]);
    const [loading, setLoading] = useState<boolean>(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [cursorIdx, setCursorIdx] = useState<number>(30);
    const [isPlaying, setIsPlaying] = useState<boolean>(false);
    const [speed, setSpeed] = useState<1 | 2 | 5 | 10>(2);

    const [positions, setPositions] = useState<SimVirtualPosition[]>([]);
    const [tradeLog, setTradeLog] = useState<SimTradeLogEntry[]>([]);
    const [realizedPnl, setRealizedPnl] = useState<number>(0);
    const [chargesPaid, setChargesPaid] = useState<number>(0);
    const [peakPnl, setPeakPnl] = useState<number>(0);
    const [maxDrawdown, setMaxDrawdown] = useState<number>(0);

    const chartBoxRef = useRef<HTMLDivElement | null>(null);
    const [chartSize, setChartSize] = useState<{ w: number; h: number }>({ w: 460, h: 170 });

    useEffect(() => {
      const el = chartBoxRef.current;
      if (!el) return;
      const sync = () => {
        const rect = el.getBoundingClientRect();
        if (rect.width >= 120 && rect.height >= 90) {
          setChartSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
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

    const lotSize = useMemo(
      () =>
        resolveOptionLotMeta({
          underlying: data?.underlying || underlying,
          provider: isNseMode ? 'NSE' : 'COINDCX',
          backendMultiplier:
            isNseMode && data?.contractMultiplier && data.contractMultiplier > 1
              ? data.contractMultiplier
              : undefined,
        }).lotSize,
      [data?.underlying, data?.contractMultiplier, underlying, isNseMode],
    );

    const spotTarget = useMemo(() => {
      const clean = (data?.underlying || underlying || 'NIFTY').toUpperCase();
      const fyersSym = clean === 'NIFTY' ? 'NIFTY50' : clean === 'BANKNIFTY' ? 'NIFTYBANK' : clean;
      const isIdx = /^(?:NIFTY50|NIFTYBANK|FINNIFTY|MIDCPNIFTY|NIFTYNXT50)$/.test(fyersSym);
      return isNseMode
        ? { instrumentId: `FYERS:${isIdx ? 'INDEX' : 'STOCK'}:${fyersSym}`, symbol: fyersSym }
        : { instrumentId: `COINDCX_FUTURES:B-${clean}_USDT`, symbol: `${clean}USDT` };
    }, [data?.underlying, underlying, isNseMode]);

    // Fetch real broker historical spot candles for 24/7 bar-by-bar option simulation
    useEffect(() => {
      let cancelled = false;
      setLoading(true);
      setLoadError(null);
      setIsPlaying(false);
      setPositions([]);
      setTradeLog([]);
      setRealizedPnl(0);
      setChargesPaid(0);
      setPeakPnl(0);
      setMaxDrawdown(0);

      backendClient
        .fetchCandles({
          instrumentId: spotTarget.instrumentId,
          symbol: spotTarget.symbol,
          timeframe: timeframe as Timeframe,
          limit: 320,
        })
        .then((res) => {
          if (cancelled) return;
          const raw = Array.isArray(res?.candles) ? res.candles : [];
          const cleanBars = trimNsePostCloseAuctionBars(
            raw
              .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
              .sort((a, b) => a.openTimeMs - b.openTimeMs),
            isNseMode,
          );
          setCandles(cleanBars);
          if (cleanBars.length === 0) {
            setLoadError(`No historical ${timeframe} candles available for ${spotTarget.symbol}. Connect broker or switch timeframe.`);
            setCursorIdx(0);
          } else {
            setCursorIdx(Math.min(cleanBars.length - 1, Math.max(15, Math.floor(cleanBars.length * 0.25))));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setCandles([]);
            setLoadError('Failed to fetch historical spot candles.');
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });

      return () => {
        cancelled = true;
      };
    }, [spotTarget.instrumentId, spotTarget.symbol, timeframe, isNseMode]);

    // Playback interval timer
    useEffect(() => {
      if (!isPlaying || candles.length === 0) return;
      const ms = Math.max(90, Math.round(900 / speed));
      const timer = setInterval(() => {
        setCursorIdx((prev) => {
          if (prev >= candles.length - 1) {
            setIsPlaying(false);
            return prev;
          }
          return prev + 1;
        });
      }, ms);
      return () => clearInterval(timer);
    }, [isPlaying, speed, candles.length]);

    const currentBar = candles[cursorIdx] ?? null;
    const firstBar = candles[0] ?? null;

    // Effective remaining DTE decays smoothly as simulated bars advance
    const currentDteDays = useMemo(() => {
      if (!currentBar || !firstBar) return initialDte;
      const elapsedDays = Math.max(0, (currentBar.openTimeMs - firstBar.openTimeMs) / 86_400_000);
      return Math.max(0.05, Number((initialDte - elapsedDays).toFixed(3)));
    }, [currentBar, firstBar, initialDte]);

    const strikeStep = useMemo(() => {
      const sp = currentBar?.close || data?.spotPrice || 1000;
      return getDefaultStrikeStep(sp, data?.underlying || underlying, isNseMode);
    }, [currentBar?.close, data?.spotPrice, data?.underlying, underlying, isNseMode]);

    // Simulated Option Chain recalculated cleanly at current replay bar timestamp & Spot
    const simChain = useMemo<OptionChainSnapshot | null>(() => {
      if (!currentBar) return null;
      return synthesizeReplayOptionChainSnapshot({
        underlying: (data?.underlying || underlying || 'NIFTY').toUpperCase(),
        spotPrice: currentBar.close,
        barTimeMs: currentBar.openTimeMs,
        dteDays: currentDteDays,
        baseAtmIvPct: baseAtmIv,
        strikeStep,
        lotSize,
        isNse: isNseMode,
        expiryCode: `T+${currentDteDays.toFixed(1)}d`,
        halfStrikeCount: 7,
      });
    }, [currentBar, currentDteDays, baseAtmIv, strikeStep, lotSize, isNseMode, data?.underlying, underlying]);

    // Lookup current simulated LTP for any open position (falls back cleanly via Black-Scholes if spot moved far)
    const getPosCurrentQuote = (pos: SimVirtualPosition): { ltp: number; bid: number; ask: number; iv: number } => {
      const row = simChain?.strikes.find((r) => Math.abs(r.strike - pos.strike) < 1e-6);
      if (row) {
        const leg = pos.side === 'CALL' ? row.call : row.put;
        return { ltp: leg.ltp, bid: leg.bid, ask: leg.ask, iv: leg.iv };
      }
      // Out-of-window strike fallback using exact current bar spot
      const fallbackSnap = currentBar
        ? synthesizeReplayOptionChainSnapshot({
            underlying: (data?.underlying || underlying || 'NIFTY').toUpperCase(),
            spotPrice: currentBar.close,
            barTimeMs: currentBar.openTimeMs,
            dteDays: currentDteDays,
            baseAtmIvPct: pos.entryIv || baseAtmIv,
            strikeStep: Math.max(1, Math.abs(pos.strike - currentBar.close) || strikeStep),
            lotSize,
            isNse: isNseMode,
            halfStrikeCount: 1,
          })
        : null;
      const intrinsic =
        currentBar
          ? pos.side === 'CALL'
            ? Math.max(0.05, currentBar.close - pos.strike)
            : Math.max(0.05, pos.strike - currentBar.close)
          : pos.entryPrice;
      const approx = fallbackSnap ? intrinsic : pos.entryPrice;
      return { ltp: Number(approx.toFixed(2)), bid: Number(approx.toFixed(2)), ask: Number(approx.toFixed(2)), iv: pos.entryIv };
    };

    const positionStats = useMemo(() => {
      let unrealized = 0;
      const enriched = positions.map((pos) => {
        const q = getPosCurrentQuote(pos);
        const unitPnl = pos.action === 'BUY' ? q.ltp - pos.entryPrice : pos.entryPrice - q.ltp;
        const mtm = unitPnl * pos.lots * lotSize;
        unrealized += mtm;
        return { ...pos, currLtp: q.ltp, currBid: q.bid, currAsk: q.ask, currIv: q.iv, mtm };
      });
      return { enriched, unrealized };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [positions, simChain, currentBar, lotSize]);

    const totalNetPnl = realizedPnl + positionStats.unrealized - chargesPaid;

    // Track peak profit & max drawdown across replay steps
    useEffect(() => {
      if (positions.length === 0 && tradeLog.length === 0) return;
      setPeakPnl((prevPeak) => {
        const nextPeak = Math.max(prevPeak, totalNetPnl);
        setMaxDrawdown((prevDd) => Math.max(prevDd, nextPeak - totalNetPnl));
        return nextPeak;
      });
    }, [totalNetPnl, positions.length, tradeLog.length]);

    const strategyLegsForMetrics = useMemo<StrategyLeg[]>(
      () =>
        positions.map((p) => ({
          id: p.id,
          action: p.action,
          side: p.side,
          strike: p.strike,
          lots: p.lots,
          premium: p.entryPrice,
          iv: p.entryIv,
          enabled: true,
        })),
      [positions],
    );

    const payoffSummary = useMemo(
      () =>
        analyzeStrategyPayoff(
          strategyLegsForMetrics,
          currentBar?.close || 0,
          lotSize,
          currentDteDays,
          0,
          baseAtmIv,
          isNseMode ? 0.065 : 0.04,
        ),
      [strategyLegsForMetrics, currentBar?.close, lotSize, currentDteDays, baseAtmIv, isNseMode],
    );

    const marginEst = useMemo(
      () => estimateStrategyMargin(strategyLegsForMetrics, currentBar?.close || 0, lotSize, isNseMode),
      [strategyLegsForMetrics, currentBar?.close, lotSize, isNseMode],
    );

    const enterVirtualLeg = (action: 'BUY' | 'SELL', side: 'CALL' | 'PUT', strike: number, lots = 1) => {
      if (!simChain || !currentBar) return;
      const row = simChain.strikes.find((r) => Math.abs(r.strike - strike) < 1e-6);
      if (!row) return;
      const q = side === 'CALL' ? row.call : row.put;
      const fillPrice = action === 'BUY' ? (q.ask > 0 ? q.ask : q.ltp) : (q.bid > 0 ? q.bid : q.ltp);
      const fee = estimateOptionCharges(
        [{ id: 'tmp', action, side, strike, lots, premium: fillPrice, iv: q.iv, enabled: true }],
        lotSize,
        isNseMode,
        currentBar.close,
      ).totalCharges;

      const nextPos: SimVirtualPosition = {
        id: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        action,
        side,
        strike,
        lots,
        entryPrice: Number(fillPrice.toFixed(2)),
        entryTimeMs: currentBar.openTimeMs,
        entryIv: q.iv,
      };
      setPositions((prev) => [...prev, nextPos]);
      setChargesPaid((c) => Number((c + fee).toFixed(2)));
      setTradeLog((prev) => [
        {
          id: `log-open-${nextPos.id}`,
          timeMs: currentBar.openTimeMs,
          kind: 'OPEN',
          action,
          side,
          strike,
          lots,
          price: nextPos.entryPrice,
          pnl: null,
        },
        ...prev.slice(0, 49),
      ]);
    };

    const enterPresetStrategy = (tpl: StrategyTemplateId) => {
      if (!simChain || !currentBar) return;
      const built = buildStrategyTemplateLegs(tpl, simChain);
      // Buy hedges first
      const ordered = [
        ...built.filter((l) => l.action === 'BUY'),
        ...built.filter((l) => l.action === 'SELL'),
      ];
      for (const leg of ordered) {
        enterVirtualLeg(leg.action, leg.side, leg.strike, leg.lots);
      }
    };

    const exitVirtualPosition = (posId: string) => {
      if (!currentBar) return;
      const target = positionStats.enriched.find((p) => p.id === posId);
      if (!target) return;
      const exitPrice =
        target.action === 'BUY'
          ? target.currBid > 0
            ? target.currBid
            : target.currLtp
          : target.currAsk > 0
            ? target.currAsk
            : target.currLtp;
      const closeAction: 'BUY' | 'SELL' = target.action === 'BUY' ? 'SELL' : 'BUY';
      const pnl =
        (target.action === 'BUY' ? exitPrice - target.entryPrice : target.entryPrice - exitPrice) *
        target.lots *
        lotSize;
      const fee = estimateOptionCharges(
        [{ id: 'exit', action: closeAction, side: target.side, strike: target.strike, lots: target.lots, premium: exitPrice, iv: target.currIv, enabled: true }],
        lotSize,
        isNseMode,
        currentBar.close,
      ).totalCharges;

      setPositions((prev) => prev.filter((p) => p.id !== posId));
      setRealizedPnl((r) => Number((r + pnl).toFixed(2)));
      setChargesPaid((c) => Number((c + fee).toFixed(2)));
      setTradeLog((prev) => [
        {
          id: `log-close-${posId}-${Date.now()}`,
          timeMs: currentBar.openTimeMs,
          kind: 'CLOSE',
          action: closeAction,
          side: target.side,
          strike: target.strike,
          lots: target.lots,
          price: Number(exitPrice.toFixed(2)),
          pnl: Number(pnl.toFixed(2)),
        },
        ...prev.slice(0, 49),
      ]);
    };

    const squareOffAll = () => {
      for (const p of positionStats.enriched) {
        exitVirtualPosition(p.id);
      }
    };

    const stepBars = (barsDelta: number) => {
      setIsPlaying(false);
      setCursorIdx((prev) => Math.max(0, Math.min(candles.length - 1, prev + barsDelta)));
    };

    const resetSession = () => {
      setIsPlaying(false);
      setPositions([]);
      setTradeLog([]);
      setRealizedPnl(0);
      setChargesPaid(0);
      setPeakPnl(0);
      setMaxDrawdown(0);
      if (candles.length > 0) {
        setCursorIdx(Math.min(candles.length - 1, Math.max(15, Math.floor(candles.length * 0.25))));
      }
    };

    const palette = {
      bg: isDark ? '#0B0E14' : '#F8FAFC',
      panel: isDark ? '#131722' : '#FFFFFF',
      border: isDark ? 'rgba(255,255,255,0.09)' : '#E2E8F0',
      text: isDark ? '#E2E8F0' : '#0F172A',
      sub: isDark ? '#94A3B8' : '#64748B',
      grid: isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)',
    };

    // Visible historical Spot candles up to cursorIdx
    const visibleSpotBars = useMemo(
      () => candles.slice(Math.max(0, cursorIdx - 64), cursorIdx + 1),
      [candles, cursorIdx],
    );

    const spotSvgGeom = useMemo(() => {
      if (visibleSpotBars.length < 2) return null;
      const padL = 52;
      const padR = 12;
      const padT = 10;
      const padB = 20;
      const innerW = Math.max(40, chartSize.w - padL - padR);
      const innerH = Math.max(40, chartSize.h - padT - padB);
      let lo = Infinity;
      let hi = -Infinity;
      for (const b of visibleSpotBars) {
        lo = Math.min(lo, b.low);
        hi = Math.max(hi, b.high);
      }
      const sp = Math.max(0.5, hi - lo);
      lo -= sp * 0.08;
      hi += sp * 0.08;
      const adj = Math.max(0.5, hi - lo);
      const slotW = innerW / visibleSpotBars.length;
      const xFor = (i: number) => padL + (i + 0.5) * slotW;
      const yFor = (v: number) => padT + ((hi - v) / adj) * innerH;
      return { padL, padR, padT, padB, innerW, innerH, lo, hi, slotW, xFor, yFor };
    }, [visibleSpotBars, chartSize]);

    const stepMin = timeframe === '15m' ? 15 : 5;

    return (
      <div
        data-testid="option-replay-simulator-view"
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: 10,
          backgroundColor: palette.bg,
          color: palette.text,
          overflowY: 'auto',
        }}
      >
        {/* Top Replay Transport & Config Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '7px 10px',
            borderRadius: 8,
            backgroundColor: palette.panel,
            border: `1px solid ${palette.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <TrendingUp size={13} color="#38BDF8" />
              Option Replay Simulator
            </span>
            <span
              data-testid="opt-sim-clock-badge"
              style={{
                padding: '2px 8px',
                borderRadius: 999,
                backgroundColor: 'rgba(56, 189, 248, 0.14)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#38BDF8',
                fontSize: 11,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {currentBar
                ? `${fmtSimTimestamp(currentBar.openTimeMs, isNseMode)} · Spot ${currencySymbol}${currentBar.close.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
                : loading
                  ? 'Loading historical bars...'
                  : 'No candles'}
            </span>

            {/* Timeframe */}
            <div style={{ display: 'inline-flex', gap: 2, padding: 2, borderRadius: 5, backgroundColor: palette.bg, border: `1px solid ${palette.border}` }}>
              {(['5m', '15m'] as const).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    border: 'none',
                    backgroundColor: timeframe === tf ? '#2563EB' : 'transparent',
                    color: timeframe === tf ? '#FFFFFF' : palette.sub,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {tf}
                </button>
              ))}
            </div>

            {/* Start DTE & Base IV */}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: palette.sub }}>
              DTE:
              <select
                value={initialDte}
                onChange={(e) => setInitialDte(Number(e.target.value))}
                style={{
                  backgroundColor: palette.bg,
                  color: palette.text,
                  border: `1px solid ${palette.border}`,
                  borderRadius: 4,
                  padding: '2px 5px',
                  fontSize: 10.5,
                }}
              >
                {[1, 2, 3, 5, 7, 14].map((d) => (
                  <option key={d} value={d}>{d}d</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: palette.sub }}>
              IV:
              <input
                type="number"
                min={5}
                max={120}
                step={1}
                value={baseAtmIv}
                onChange={(e) => setBaseAtmIv(Math.max(5, Math.min(120, Number(e.target.value) || 15)))}
                style={{
                  width: 48,
                  backgroundColor: palette.bg,
                  color: palette.text,
                  border: `1px solid ${palette.border}`,
                  borderRadius: 4,
                  padding: '2px 4px',
                  fontSize: 10.5,
                }}
              />
              %
            </label>
          </div>

          {/* Playback Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="opt-sim-play-btn"
              disabled={candles.length === 0}
              onClick={() => setIsPlaying((p) => !p)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 10px',
                borderRadius: 6,
                border: 'none',
                backgroundColor: isPlaying ? '#F59E0B' : '#2563EB',
                color: '#FFFFFF',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {isPlaying ? <Pause size={11} /> : <Play size={11} />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              data-testid="opt-sim-step-bar"
              disabled={candles.length === 0}
              onClick={() => stepBars(1)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '4px 8px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.text,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <SkipForward size={11} /> +{stepMin}m
            </button>
            <button
              type="button"
              data-testid="opt-sim-step-30m"
              disabled={candles.length === 0}
              onClick={() => stepBars(Math.max(1, Math.round(30 / stepMin)))}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '4px 8px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.text,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <FastForward size={11} /> +30m
            </button>
            <button
              type="button"
              data-testid="opt-sim-step-1h"
              disabled={candles.length === 0}
              onClick={() => stepBars(Math.max(1, Math.round(60 / stepMin)))}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.text,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              +1h
            </button>
            <select
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value) as 1 | 2 | 5 | 10)}
              style={{
                backgroundColor: palette.bg,
                color: palette.text,
                border: `1px solid ${palette.border}`,
                borderRadius: 5,
                padding: '3px 6px',
                fontSize: 10.5,
              }}
            >
              {[1, 2, 5, 10].map((s) => (
                <option key={s} value={s}>{s}x</option>
              ))}
            </select>
            <button
              type="button"
              data-testid="opt-sim-reset-btn"
              onClick={resetSession}
              title="Reset simulator positions & timeline"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '4px 8px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.bg,
                color: palette.sub,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <RotateCcw size={11} /> Reset
            </button>
          </div>
        </div>

        {/* Timeline Scrubber */}
        {candles.length > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 4px', fontSize: 10.5, color: palette.sub }}>
            <span>{fmtSimTimestamp(candles[0].openTimeMs, isNseMode)}</span>
            <input
              type="range"
              data-testid="opt-sim-scrubber"
              min={0}
              max={candles.length - 1}
              value={cursorIdx}
              onChange={(e) => {
                setIsPlaying(false);
                setCursorIdx(Number(e.target.value));
              }}
              style={{ flex: 1 }}
            />
            <span>{fmtSimTimestamp(candles[candles.length - 1].openTimeMs, isNseMode)}</span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              Bar {cursorIdx + 1}/{candles.length}
            </span>
          </div>
        )}

        {loadError && (
          <div style={{ padding: 14, borderRadius: 8, backgroundColor: palette.panel, border: `1px solid ${palette.border}`, color: '#F59E0B', fontSize: 12 }}>
            {loadError}
          </div>
        )}

        {/* KPI Bar */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 8 }}>
          {[
            { label: 'Net Sim P&L', val: fmtPnl(totalNetPnl, currencySymbol), color: totalNetPnl >= 0 ? '#10B981' : '#F43F5E', testId: 'opt-sim-total-pnl' },
            { label: 'Unrealized MTM', val: fmtPnl(positionStats.unrealized, currencySymbol), color: positionStats.unrealized >= 0 ? '#10B981' : '#F43F5E', testId: 'opt-sim-unrealized' },
            { label: 'Realized P&L', val: fmtPnl(realizedPnl, currencySymbol), color: realizedPnl >= 0 ? '#10B981' : '#F43F5E', testId: 'opt-sim-realized' },
            { label: 'Peak / Max DD', val: `${fmtPnl(peakPnl, currencySymbol)} / -${currencySymbol}${Math.round(maxDrawdown).toLocaleString()}`, color: '#FBBF24', testId: 'opt-sim-dd' },
            { label: 'Est. Margin', val: `${currencySymbol}${Math.round(marginEst.estimatedMargin).toLocaleString()}`, color: '#A78BFA', testId: 'opt-sim-margin' },
            { label: 'Net Greeks', val: `Δ ${payoffSummary.netDelta.toFixed(1)} · Θ ${fmtPnl(payoffSummary.netThetaPerDay, currencySymbol)}/d`, color: '#38BDF8', testId: 'opt-sim-greeks' },
          ].map((k) => (
            <div key={k.label} style={{ padding: '6px 9px', borderRadius: 7, backgroundColor: palette.panel, border: `1px solid ${palette.border}` }}>
              <div style={{ fontSize: 9.5, color: palette.sub, fontWeight: 700, textTransform: 'uppercase' }}>{k.label}</div>
              <div data-testid={k.testId} style={{ fontSize: 12, fontWeight: 700, color: k.color, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                {k.val}
              </div>
            </div>
          ))}
        </div>

        {/* Main 2-Column Simulator Split */}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(380px, 1.15fr) minmax(320px, 1fr)', gap: 10, flex: 1, minHeight: 0 }}>
          {/* Left: Simulated Option Chain + Quick Strategy Presets */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, backgroundColor: palette.panel, borderRadius: 8, border: `1px solid ${palette.border}`, padding: 8, minHeight: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <strong style={{ fontSize: 11.5 }}>
                Simulated Chain ({data?.underlying || underlying} · Lot {lotSize} · DTE {currentDteDays.toFixed(2)}d)
              </strong>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {([
                  ['SHORT_STRADDLE', 'Short Straddle'],
                  ['SHORT_STRANGLE', 'Short Strangle'],
                  ['IRON_CONDOR', 'Iron Condor'],
                  ['LONG_STRADDLE', 'Long Straddle'],
                ] as const).map(([tpl, lbl]) => (
                  <button
                    key={tpl}
                    type="button"
                    data-testid={`opt-sim-preset-${tpl.toLowerCase()}`}
                    disabled={!simChain}
                    onClick={() => enterPresetStrategy(tpl)}
                    style={{
                      padding: '2px 7px',
                      borderRadius: 4,
                      border: `1px solid ${palette.border}`,
                      backgroundColor: palette.bg,
                      color: '#38BDF8',
                      fontSize: 10,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    + {lbl}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div style={{ padding: 28, textAlign: 'center', color: palette.sub, fontSize: 12 }}>
                <Loader2 size={14} style={{ display: 'inline', marginRight: 6, animation: 'spin 1s linear infinite' }} />
                Loading historical candles...
              </div>
            ) : simChain ? (
              <div style={{ overflowY: 'auto', flex: 1 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                  <thead>
                    <tr style={{ color: palette.sub, fontSize: 9.5, textTransform: 'uppercase', borderBottom: `1px solid ${palette.border}` }}>
                      <th style={{ padding: '4px', textAlign: 'left' }}>Δ</th>
                      <th style={{ padding: '4px', textAlign: 'right' }}>IV</th>
                      <th style={{ padding: '4px', textAlign: 'right' }}>Call LTP</th>
                      <th style={{ padding: '4px', textAlign: 'center' }}>CE</th>
                      <th style={{ padding: '4px', textAlign: 'center' }}>Strike</th>
                      <th style={{ padding: '4px', textAlign: 'center' }}>PE</th>
                      <th style={{ padding: '4px', textAlign: 'left' }}>Put LTP</th>
                      <th style={{ padding: '4px', textAlign: 'left' }}>IV</th>
                      <th style={{ padding: '4px', textAlign: 'right' }}>Δ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {simChain.strikes.map((row) => (
                      <tr
                        key={row.strike}
                        style={{
                          borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.04)' : '#F1F5F9'}`,
                          backgroundColor: row.isAtm ? (isDark ? 'rgba(56, 189, 248, 0.12)' : '#EFF6FF') : 'transparent',
                        }}
                      >
                        <td style={{ padding: '4px', color: palette.sub }}>{row.call.delta.toFixed(2)}</td>
                        <td style={{ padding: '4px', textAlign: 'right', color: palette.sub }}>{row.call.iv.toFixed(1)}</td>
                        <td style={{ padding: '4px', textAlign: 'right', fontWeight: 600, color: '#10B981' }}>
                          {currencySymbol}{row.call.ltp.toFixed(2)}
                        </td>
                        <td style={{ padding: '3px', textAlign: 'center' }}>
                          <div style={{ display: 'inline-flex', gap: 3 }}>
                            <button
                              type="button"
                              data-testid={`opt-sim-buy-ce-${row.strike}`}
                              onClick={() => enterVirtualLeg('BUY', 'CALL', row.strike, 1)}
                              style={{ padding: '1px 5px', borderRadius: 3, border: 'none', backgroundColor: '#059669', color: '#fff', fontSize: 9.5, fontWeight: 700, cursor: 'pointer' }}
                            >
                              B
                            </button>
                            <button
                              type="button"
                              data-testid={`opt-sim-sell-ce-${row.strike}`}
                              onClick={() => enterVirtualLeg('SELL', 'CALL', row.strike, 1)}
                              style={{ padding: '1px 5px', borderRadius: 3, border: 'none', backgroundColor: '#E11D48', color: '#fff', fontSize: 9.5, fontWeight: 700, cursor: 'pointer' }}
                            >
                              S
                            </button>
                          </div>
                        </td>
                        <td style={{ padding: '4px', textAlign: 'center', fontWeight: 700, color: row.isAtm ? '#38BDF8' : palette.text }}>
                          {row.strike.toLocaleString()}
                        </td>
                        <td style={{ padding: '3px', textAlign: 'center' }}>
                          <div style={{ display: 'inline-flex', gap: 3 }}>
                            <button
                              type="button"
                              data-testid={`opt-sim-buy-pe-${row.strike}`}
                              onClick={() => enterVirtualLeg('BUY', 'PUT', row.strike, 1)}
                              style={{ padding: '1px 5px', borderRadius: 3, border: 'none', backgroundColor: '#059669', color: '#fff', fontSize: 9.5, fontWeight: 700, cursor: 'pointer' }}
                            >
                              B
                            </button>
                            <button
                              type="button"
                              data-testid={`opt-sim-sell-pe-${row.strike}`}
                              onClick={() => enterVirtualLeg('SELL', 'PUT', row.strike, 1)}
                              style={{ padding: '1px 5px', borderRadius: 3, border: 'none', backgroundColor: '#E11D48', color: '#fff', fontSize: 9.5, fontWeight: 700, cursor: 'pointer' }}
                            >
                              S
                            </button>
                          </div>
                        </td>
                        <td style={{ padding: '4px', fontWeight: 600, color: '#F43F5E' }}>
                          {currencySymbol}{row.put.ltp.toFixed(2)}
                        </td>
                        <td style={{ padding: '4px', color: palette.sub }}>{row.put.iv.toFixed(1)}</td>
                        <td style={{ padding: '4px', textAlign: 'right', color: palette.sub }}>{row.put.delta.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>

          {/* Right: Live Spot Replay Mini-Chart + Open Virtual Positions + Trade Log */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 }}>
            {/* Spot Replay Chart */}
            <div style={{ backgroundColor: palette.panel, borderRadius: 8, border: `1px solid ${palette.border}`, padding: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                <strong>{spotTarget.symbol} Spot Replay ({timeframe})</strong>
                <span style={{ color: palette.sub, fontSize: 10.5 }}>
                  Charges paid: {currencySymbol}{chargesPaid.toFixed(2)}
                </span>
              </div>
              <div ref={chartBoxRef} style={{ width: '100%', height: 165 }}>
                {spotSvgGeom ? (
                  <svg
                    data-testid="opt-sim-spot-svg"
                    width={chartSize.w}
                    height={chartSize.h}
                    viewBox={`0 0 ${chartSize.w} ${chartSize.h}`}
                    style={{ display: 'block', backgroundColor: palette.bg, borderRadius: 6 }}
                  >
                    {[0, 0.5, 1].map((f) => {
                      const val = spotSvgGeom.lo + f * (spotSvgGeom.hi - spotSvgGeom.lo);
                      const y = spotSvgGeom.yFor(val);
                      return (
                        <g key={f}>
                          <line x1={spotSvgGeom.padL} x2={chartSize.w - spotSvgGeom.padR} y1={y} y2={y} stroke={palette.grid} strokeDasharray="3 3" />
                          <text x={spotSvgGeom.padL - 5} y={y + 3} textAnchor="end" fontSize={9.5} fill={palette.sub}>
                            {val.toFixed(val >= 1000 ? 0 : 1)}
                          </text>
                        </g>
                      );
                    })}
                    {visibleSpotBars.map((b, i) => {
                      const cx = spotSvgGeom.xFor(i);
                      const isUp = b.close >= b.open;
                      const col = isUp ? '#089981' : '#F23645';
                      const yTop = spotSvgGeom.yFor(Math.max(b.open, b.close));
                      const yBot = spotSvgGeom.yFor(Math.min(b.open, b.close));
                      const bw = Math.max(2, Math.min(8, spotSvgGeom.slotW * 0.65));
                      return (
                        <g key={b.openTimeMs}>
                          <line x1={cx} x2={cx} y1={spotSvgGeom.yFor(b.high)} y2={spotSvgGeom.yFor(b.low)} stroke={col} strokeWidth={1} />
                          <rect x={cx - bw / 2} y={yTop} width={bw} height={Math.max(1.5, yBot - yTop)} fill={col} />
                        </g>
                      );
                    })}
                  </svg>
                ) : null}
              </div>
            </div>

            {/* Active Virtual Positions */}
            <div style={{ backgroundColor: palette.panel, borderRadius: 8, border: `1px solid ${palette.border}`, padding: 8, flex: 1, minHeight: 130, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: 11.5 }}>Open Simulator Positions ({positions.length})</strong>
                {positions.length > 0 && (
                  <button
                    type="button"
                    data-testid="opt-sim-squareoff-all"
                    onClick={squareOffAll}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 8px',
                      borderRadius: 4,
                      border: '1px solid rgba(244, 63, 94, 0.45)',
                      backgroundColor: 'rgba(244, 63, 94, 0.14)',
                      color: '#FB7185',
                      fontSize: 10,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <Square size={9} /> Square Off All
                  </button>
                )}
              </div>

              {positionStats.enriched.length === 0 ? (
                <div style={{ color: palette.sub, fontSize: 11, padding: 10 }}>
                  Click <strong>B / S</strong> on any simulated strike or pick a Strategy Preset to practice adjustments bar-by-bar.
                </div>
              ) : (
                <div style={{ overflowY: 'auto', flex: 1 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10.5, fontVariantNumeric: 'tabular-nums' }}>
                    <thead>
                      <tr style={{ color: palette.sub, fontSize: 9.5, borderBottom: `1px solid ${palette.border}` }}>
                        <th style={{ textAlign: 'left', padding: '3px' }}>Leg</th>
                        <th style={{ textAlign: 'right', padding: '3px' }}>Entry</th>
                        <th style={{ textAlign: 'right', padding: '3px' }}>LTP</th>
                        <th style={{ textAlign: 'right', padding: '3px' }}>MTM</th>
                        <th style={{ textAlign: 'right', padding: '3px' }}>Exit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {positionStats.enriched.map((p) => (
                        <tr key={p.id} data-testid={`opt-sim-pos-${p.strike}-${p.side.toLowerCase()}`} style={{ borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.04)' : '#F1F5F9'}` }}>
                          <td style={{ padding: '4px 3px', fontWeight: 700 }}>
                            <span style={{ color: p.action === 'BUY' ? '#10B981' : '#F43F5E', marginRight: 4 }}>{p.action}</span>
                            {p.strike} {p.side === 'CALL' ? 'CE' : 'PE'} ×{p.lots}
                          </td>
                          <td style={{ textAlign: 'right', padding: '4px 3px' }}>{currencySymbol}{p.entryPrice.toFixed(2)}</td>
                          <td style={{ textAlign: 'right', padding: '4px 3px' }}>{currencySymbol}{p.currLtp.toFixed(2)}</td>
                          <td style={{ textAlign: 'right', padding: '4px 3px', fontWeight: 700, color: p.mtm >= 0 ? '#10B981' : '#F43F5E' }}>
                            {fmtPnl(p.mtm, currencySymbol)}
                          </td>
                          <td style={{ textAlign: 'right', padding: '4px 3px' }}>
                            <button
                              type="button"
                              data-testid={`opt-sim-exit-${p.strike}-${p.side.toLowerCase()}`}
                              onClick={() => exitVirtualPosition(p.id)}
                              style={{
                                padding: '1px 6px',
                                borderRadius: 3,
                                border: `1px solid ${palette.border}`,
                                backgroundColor: palette.bg,
                                color: '#FB7185',
                                fontSize: 9.5,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Exit
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Compact Trade Log */}
              {tradeLog.length > 0 && (
                <div style={{ borderTop: `1px solid ${palette.border}`, paddingTop: 5, maxHeight: 82, overflowY: 'auto', fontSize: 10, color: palette.sub }}>
                  {tradeLog.slice(0, 8).map((lg) => (
                    <div key={lg.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '1px 0' }}>
                      <span>
                        {fmtSimTimestamp(lg.timeMs, isNseMode)} · <strong>{lg.kind}</strong> {lg.action} {lg.strike} {lg.side === 'CALL' ? 'CE' : 'PE'} @ {currencySymbol}{lg.price.toFixed(2)}
                      </span>
                      {lg.pnl !== null && (
                        <span style={{ fontWeight: 700, color: lg.pnl >= 0 ? '#10B981' : '#F43F5E' }}>
                          {fmtPnl(lg.pnl, currencySymbol)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  },
);
OptionReplaySimulatorView.displayName = 'OptionReplaySimulatorView';
