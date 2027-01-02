import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight, Crosshair, Link2, Loader2 } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import {
  buildOptionChartInstrumentId,
  isIndianOptionUnderlying,
  isOptionSymbolLike,
  normalizeOptionUnderlyingKey,
  parseOptionContract,
  parseOptionExpiryTimestampMs,
  recordOptionContractMeta,
  resolveOptionChartProvider,
} from '../../services/trading/OptionPricingEngine';
import { persistChartTabs } from '../../store/storageHelpers';
import { getVisibleMultiChartTabs } from '../../utils/multiChartSyncBus';
import { removeReplaySymbolCandle } from '../../utils/replaySymbolPriceBus';
import { useAppStore } from '../../store/useAppStore';
import type { ChartTabItem, Instrument, OptionChainSnapshot, OptionStrikeRow } from '../../types/market';

interface CachedChainEntry {
  snapshot: OptionChainSnapshot;
  fetchedAtMs: number;
}

const CHAIN_CACHE_TTL_MS = 25_000;
const MAX_CHAIN_CACHE_ENTRIES = 24;
const chainCache = new Map<string, CachedChainEntry>();
const inFlightChains = new Map<string, Promise<OptionChainSnapshot | null>>();

function putChainCacheBounded(key: string, entry: CachedChainEntry): void {
  if (chainCache.has(key)) chainCache.delete(key);
  chainCache.set(key, entry);
  while (chainCache.size > MAX_CHAIN_CACHE_ENTRIES) {
    const oldest = chainCache.keys().next().value;
    if (oldest !== undefined) chainCache.delete(oldest);
    else break;
  }
}

function getChainCacheKey(provider: 'NSE' | 'COINDCX', underlying: string, expiry?: string): string {
  return `${provider}::${underlying.toUpperCase()}::${(expiry || '').trim().toUpperCase()}`;
}

export function clearInlineOptionChainCache(): void {
  chainCache.clear();
  inFlightChains.clear();
}

export async function fetchInlineOptionChain(params: {
  underlying: string;
  provider: 'NSE' | 'COINDCX';
  expiry?: string;
  forceRefresh?: boolean;
}): Promise<OptionChainSnapshot | null> {
  const cleanUnd = normalizeOptionUnderlyingKey(params.underlying) || params.underlying.toUpperCase();
  const key = getChainCacheKey(params.provider, cleanUnd, params.expiry);
  const now = Date.now();
  if (!params.forceRefresh) {
    const hit = chainCache.get(key);
    if (hit && now - hit.fetchedAtMs < CHAIN_CACHE_TTL_MS && hit.snapshot.strikes.length > 0) {
      return hit.snapshot;
    }
  }
  const existing = inFlightChains.get(key);
  if (existing) return existing;

  const promise = backendClient
    .fetchOptionChain({
      underlying: cleanUnd,
      provider: params.provider,
      ...(params.expiry ? { expiry: params.expiry } : {}),
    })
    .then((snap) => {
      if (snap && Array.isArray(snap.strikes) && snap.strikes.length > 0) {
        const fetchedAtMs = Date.now();
        putChainCacheBounded(key, { snapshot: snap, fetchedAtMs });
        if (snap.selectedExpiry) {
          putChainCacheBounded(getChainCacheKey(params.provider, cleanUnd, snap.selectedExpiry), {
            snapshot: snap,
            fetchedAtMs,
          });
        }
        return snap;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inFlightChains.delete(key);
    });

  inFlightChains.set(key, promise);
  return promise;
}

function buildOptionInstrumentEntry(params: {
  instrumentId: string;
  symbol: string;
  underlying: string;
  isIndian: boolean;
}): Instrument {
  const optProv = resolveOptionChartProvider(params.symbol, params.instrumentId);
  const cleanSym = params.symbol.trim().toUpperCase();
  return {
    id: params.instrumentId,
    symbol: cleanSym,
    displayName: `${cleanSym} (${params.isIndian ? 'NSE Option' : 'Option'})`,
    assetCategory: 'OPTIONS',
    baseCurrency: params.underlying.toUpperCase(),
    quoteCurrency: params.isIndian ? 'INR' : 'USDT',
    dataProvider: optProv,
    productType: 'OPTIONS',
    providerSymbol: cleanSym,
    providerPair: cleanSym,
    pipSize: 0.05,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  };
}

function syncBrowserUrlForUpdatedTabs(tabs: readonly ChartTabItem[], activeTabId: string): void {
  if (typeof window === 'undefined' || !window.location?.search || !window.history?.replaceState) {
    return;
  }
  try {
    const url = new URL(window.location.href);
    const sp = url.searchParams;
    if (sp.get('view')) return;

    if (sp.has('chart1') && sp.has('chart2')) {
      const layout = useAppStore.getState().multiChartLayout;
      const visible = getVisibleMultiChartTabs([...tabs], activeTabId, layout);
      visible.slice(0, 4).forEach((t, idx) => {
        sp.set(`chart${idx + 1}`, `${t.instrumentId}|${t.symbol}`);
      });
      window.history.replaceState({}, '', url.toString());
      return;
    }

    if (sp.has('instrumentId') || sp.has('symbol')) {
      const active = tabs.find((t) => t.id === activeTabId);
      if (active) {
        sp.set('instrumentId', active.instrumentId);
        sp.set('symbol', active.symbol);
        window.history.replaceState({}, '', url.toString());
      }
    }
  } catch {
    // Ignore URL update errors in non-standard environments
  }
}

export function replaceChartTabWithOptionContract(params: {
  tabId: string;
  contractSymbol: string;
  strike: number;
  optionType: 'CALL' | 'PUT';
  underlying: string;
  isIndian: boolean;
  expiryCode?: string;
  dte?: number;
}): boolean {
  const st = useAppStore.getState();
  const targetTab = st.chartTabs.find((t) => t.id === params.tabId);
  if (!targetTab) return false;

  const cleanSym = params.contractSymbol.trim().toUpperCase();
  if (!cleanSym) return false;
  const nextInstId = buildOptionChartInstrumentId(cleanSym, params.isIndian ? 'NSE' : 'COINDCX');
  const nextExchange = (params.isIndian ? 'FYERS' : 'COINDCX') as ChartTabItem['exchange'];

  const expiryMs = parseOptionExpiryTimestampMs(params.expiryCode || '', {
    isIndian: params.isIndian,
    fallbackDteDays: params.dte,
  });
  recordOptionContractMeta(nextInstId, {
    underlying: params.underlying.toUpperCase(),
    strike: params.strike,
    optionType: params.optionType,
    provider: params.isIndian ? 'FYERS' : 'COINDCX',
    expiryMs,
  });

  const hasInst = st.instruments.some(
    (i) => i.id.toUpperCase() === nextInstId.toUpperCase() || i.symbol.toUpperCase() === cleanSym,
  );
  const nextInstruments = hasInst
    ? st.instruments
    : [
        ...st.instruments,
        buildOptionInstrumentEntry({
          instrumentId: nextInstId,
          symbol: cleanSym,
          underlying: params.underlying,
          isIndian: params.isIndian,
        }),
      ];

  const nextTabs = st.chartTabs.map((t) =>
    t.id === params.tabId
      ? {
          ...t,
          instrumentId: nextInstId,
          symbol: cleanSym,
          title: `${cleanSym} · ${t.timeframe}`,
          exchange: nextExchange,
        }
      : t,
  );

  // Evict old contract from replay price registry so stale LTPs never bleed across strike changes
  if (st.isReplayActive) {
    removeReplaySymbolCandle(targetTab.instrumentId, targetTab.symbol);
  }

  const isActiveTab = st.activeTabId === params.tabId;
  useAppStore.setState({
    instruments: nextInstruments,
    chartTabs: nextTabs,
    ...(isActiveTab
      ? {
          selectedInstrumentId: nextInstId,
          selectedSymbol: cleanSym,
          // When switching strike on the active pane during Bar Replay, clear replayFullCandles so the
          // new strike hydrates cleanly and slices at the preserved replayLockedCutoffMs (zero leak!).
          ...(st.isReplayActive
            ? {
                candles: [],
                replayFullCandles: [],
                replayCutIndex: 0,
                replayTickIndex: 0,
                replayCurrentTicks: [],
              }
            : {}),
        }
      : {}),
  });

  persistChartTabs(nextTabs, st.activeTabId);
  syncBrowserUrlForUpdatedTabs(nextTabs, st.activeTabId);
  return true;
}

export async function syncSiblingOptionPanesToUnderlying(params: {
  underlying: string;
  isIndian: boolean;
  expiry?: string;
  forceRefresh?: boolean;
}): Promise<{ updatedCount: number; atmStrike: number | null }> {
  const cleanUnd = normalizeOptionUnderlyingKey(params.underlying) || params.underlying.toUpperCase();
  if (!cleanUnd) return { updatedCount: 0, atmStrike: null };

  const st = useAppStore.getState();
  const visible = getVisibleMultiChartTabs(st.chartTabs, st.activeTabId, st.multiChartLayout);
  const optionTabs = visible.filter((t) => isOptionSymbolLike(t.symbol, t.instrumentId));
  if (optionTabs.length === 0) return { updatedCount: 0, atmStrike: null };

  const snap = await fetchInlineOptionChain({
    underlying: cleanUnd,
    provider: params.isIndian ? 'NSE' : 'COINDCX',
    expiry: params.expiry,
    forceRefresh: params.forceRefresh,
  });
  if (!snap || snap.strikes.length === 0) return { updatedCount: 0, atmStrike: null };

  const atmRow =
    snap.strikes.find((r) => r.isAtm) ??
    snap.strikes.reduce((best, cur) =>
      Math.abs(cur.strike - snap.spotPrice) < Math.abs(best.strike - snap.spotPrice) ? cur : best,
    );
  if (!atmRow) return { updatedCount: 0, atmStrike: null };

  const latest = useAppStore.getState();
  const nextInstruments = [...latest.instruments];
  const updatesById = new Map<string, { instId: string; symbol: string; exchange: ChartTabItem['exchange'] }>();

  optionTabs.forEach((tab, idx) => {
    const parsed = parseOptionContract(tab.symbol);
    const side: 'CALL' | 'PUT' =
      parsed.optionType === 'PUT' || (parsed.optionType !== 'CALL' && idx % 2 === 1) ? 'PUT' : 'CALL';
    const leg = side === 'CALL' ? atmRow.call : atmRow.put;
    const cleanSym = (leg?.symbol || '').trim().toUpperCase();
    if (!cleanSym) return;

    const instId = buildOptionChartInstrumentId(cleanSym, params.isIndian ? 'NSE' : 'COINDCX');
    const expiryMs = parseOptionExpiryTimestampMs(snap.selectedExpiry || '', {
      isIndian: params.isIndian,
      fallbackDteDays: snap.dte,
    });
    recordOptionContractMeta(instId, {
      underlying: cleanUnd,
      strike: atmRow.strike,
      optionType: side,
      provider: params.isIndian ? 'FYERS' : 'COINDCX',
      expiryMs,
    });

    const exists = nextInstruments.some(
      (i) => i.id.toUpperCase() === instId.toUpperCase() || i.symbol.toUpperCase() === cleanSym,
    );
    if (!exists) {
      nextInstruments.push(
        buildOptionInstrumentEntry({
          instrumentId: instId,
          symbol: cleanSym,
          underlying: cleanUnd,
          isIndian: params.isIndian,
        }),
      );
    }

    updatesById.set(tab.id, {
      instId,
      symbol: cleanSym,
      exchange: (params.isIndian ? 'FYERS' : 'COINDCX') as ChartTabItem['exchange'],
    });
  });

  if (updatesById.size === 0) return { updatedCount: 0, atmStrike: atmRow.strike };

  const nextTabs = latest.chartTabs.map((t) => {
    const u = updatesById.get(t.id);
    if (!u) return t;
    return {
      ...t,
      instrumentId: u.instId,
      symbol: u.symbol,
      title: `${u.symbol} · ${t.timeframe}`,
      exchange: u.exchange,
    };
  });

  const activeUpdate = updatesById.get(latest.activeTabId);
  useAppStore.setState({
    instruments: nextInstruments,
    chartTabs: nextTabs,
    ...(activeUpdate
      ? {
          selectedInstrumentId: activeUpdate.instId,
          selectedSymbol: activeUpdate.symbol,
        }
      : {}),
  });
  persistChartTabs(nextTabs, latest.activeTabId);
  syncBrowserUrlForUpdatedTabs(nextTabs, latest.activeTabId);
  return { updatedCount: updatesById.size, atmStrike: atmRow.strike };
}

function fmtCompactOi(val: number, isIndian: boolean): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  if (isIndian) {
    if (val >= 1e7) return `${(val / 1e7).toFixed(2)}Cr`;
    if (val >= 1e5) return `${(val / 1e5).toFixed(1)}L`;
    if (val >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
    return `${Math.round(val)}`;
  }
  if (val >= 1e6) return `${(val / 1e6).toFixed(1)}M`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
  return `${val.toFixed(0)}`;
}

export interface InlineOptionStrikeSwitcherProps {
  tabId: string;
  symbol: string;
  instrumentId?: string;
  isDark: boolean;
  compact?: boolean;
}

export const InlineOptionStrikeSwitcher: React.FC<InlineOptionStrikeSwitcherProps> = React.memo(
  ({ tabId, symbol, instrumentId, isDark, compact = false }) => {
    const isOpt = useMemo(() => isOptionSymbolLike(symbol, instrumentId), [symbol, instrumentId]);
    const parsed = useMemo(() => (isOpt ? parseOptionContract(symbol) : null), [isOpt, symbol]);
    const isIndian = useMemo(() => {
      if (!isOpt) return false;
      const prov = resolveOptionChartProvider(symbol, instrumentId);
      return prov === 'FYERS' || isIndianOptionUnderlying(parsed?.underlying || symbol);
    }, [isOpt, symbol, instrumentId, parsed?.underlying]);

    const provider: 'NSE' | 'COINDCX' = isIndian ? 'NSE' : 'COINDCX';
    const underlying = normalizeOptionUnderlyingKey(parsed?.underlying || symbol) || parsed?.underlying || '';
    const currentStrike = parsed?.strike ?? 0;
    const currentSide: 'CALL' | 'PUT' = parsed?.optionType ?? 'CALL';

    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [chain, setChain] = useState<OptionChainSnapshot | null>(null);
    const [selectedExpiry, setSelectedExpiry] = useState<string>('');
    const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({ top: 36, left: 16 });
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const popoverRef = useRef<HTMLDivElement | null>(null);
    const atmRowRef = useRef<HTMLButtonElement | null>(null);

    const ensureChain = useCallback(
      async (expiryOverride?: string, forceRefresh = false): Promise<OptionChainSnapshot | null> => {
        if (!underlying) return null;
        setLoading(true);
        try {
          const snap = await fetchInlineOptionChain({
            underlying,
            provider,
            expiry: expiryOverride ?? (selectedExpiry || undefined),
            forceRefresh,
          });
          if (snap) {
            setChain(snap);
            if (!expiryOverride && snap.selectedExpiry) {
              setSelectedExpiry(snap.selectedExpiry);
            }
          }
          return snap;
        } finally {
          setLoading(false);
        }
      },
      [underlying, provider, selectedExpiry],
    );

    // Close popover on outside click or Escape
    useEffect(() => {
      if (!open) return;
      const onDown = (ev: MouseEvent) => {
        const target = ev.target as Node | null;
        if (
          target &&
          (popoverRef.current?.contains(target) || triggerRef.current?.contains(target))
        ) {
          return;
        }
        setOpen(false);
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') setOpen(false);
      };
      document.addEventListener('mousedown', onDown, true);
      window.addEventListener('keydown', onKey);
      return () => {
        document.removeEventListener('mousedown', onDown, true);
        window.removeEventListener('keydown', onKey);
      };
    }, [open]);

    // Auto-scroll active / ATM strike into center when dropdown opens
    useEffect(() => {
      if (!open || !chain?.strikes.length) return;
      const raf = window.requestAnimationFrame(() => {
        atmRowRef.current?.scrollIntoView({ block: 'center' });
      });
      return () => window.cancelAnimationFrame(raf);
    }, [open, chain?.selectedExpiry, chain?.strikes.length]);

    if (!isOpt || !parsed || !underlying) return null;

    const selectRow = (
      row: OptionStrikeRow,
      side: 'CALL' | 'PUT',
      snap: OptionChainSnapshot,
    ) => {
      const leg = side === 'CALL' ? row.call : row.put;
      if (!leg?.symbol) return;
      replaceChartTabWithOptionContract({
        tabId,
        contractSymbol: leg.symbol,
        strike: row.strike,
        optionType: side,
        underlying,
        isIndian,
        expiryCode: snap.selectedExpiry,
        dte: snap.dte,
      });
      setOpen(false);
    };

    const handleStepStrike = async (e: React.MouseEvent, delta: -1 | 1) => {
      e.stopPropagation();
      const snap = chain?.strikes.length ? chain : await ensureChain();
      if (!snap || snap.strikes.length === 0) return;
      const strikes = snap.strikes;
      let curIdx = strikes.findIndex((r) => Math.abs(r.strike - currentStrike) < 1e-6);
      if (curIdx < 0) {
        curIdx = strikes.reduce(
          (bestIdx, cur, idx) =>
            Math.abs(cur.strike - currentStrike) < Math.abs(strikes[bestIdx].strike - currentStrike)
              ? idx
              : bestIdx,
          0,
        );
      }
      const nextIdx = Math.max(0, Math.min(strikes.length - 1, curIdx + delta));
      if (nextIdx === curIdx && strikes[curIdx].strike === currentStrike) return;
      selectRow(strikes[nextIdx], currentSide, snap);
    };

    const handleFlipSide = async (e: React.MouseEvent) => {
      e.stopPropagation();
      const nextSide: 'CALL' | 'PUT' = currentSide === 'CALL' ? 'PUT' : 'CALL';
      const snap = chain?.strikes.length ? chain : await ensureChain();
      if (!snap || snap.strikes.length === 0) return;
      const row =
        snap.strikes.find((r) => Math.abs(r.strike - currentStrike) < 1e-6) ??
        snap.strikes.find((r) => r.isAtm) ??
        snap.strikes[0];
      if (row) selectRow(row, nextSide, snap);
    };

    const handleSnapAtm = async (e: React.MouseEvent) => {
      e.stopPropagation();
      const snap = await ensureChain(undefined, true);
      if (!snap || snap.strikes.length === 0) return;
      const atmRow =
        snap.strikes.find((r) => r.isAtm) ??
        snap.strikes.reduce((best, cur) =>
          Math.abs(cur.strike - snap.spotPrice) < Math.abs(best.strike - snap.spotPrice) ? cur : best,
        );
      if (atmRow) selectRow(atmRow, currentSide, snap);
    };

    const handleToggleDropdown = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (open) {
        setOpen(false);
        return;
      }
      if (triggerRef.current) {
        const rect = triggerRef.current.getBoundingClientRect();
        const popW = 290;
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
        const left = Math.max(8, Math.min(rect.left, vw - popW - 10));
        const top = rect.bottom + 340 > vh ? Math.max(8, rect.top - 336) : rect.bottom + 4;
        setPopoverPos({ top, left });
      }
      setOpen(true);
      void ensureChain();
    };

    const curSym = isIndian ? '₹' : '$';
    const isCall = currentSide === 'CALL';
    const sideAccent = isCall ? '#10B981' : '#F43F5E';
    const sideBg = isCall ? 'rgba(16, 185, 129, 0.14)' : 'rgba(244, 63, 94, 0.14)';
    const borderCol = isDark ? 'rgba(255,255,255,0.12)' : '#CBD5E1';
    const surfaceBg = isDark ? '#141824' : '#F8FAFC';
    const textCol = isDark ? '#E2E8F0' : '#0F172A';
    const subCol = isDark ? '#94A3B8' : '#64748B';

    const btnBase: React.CSSProperties = {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      height: compact ? 20 : 22,
      border: `1px solid ${borderCol}`,
      background: surfaceBg,
      color: textCol,
      fontSize: compact ? 10 : 10.5,
      fontWeight: 600,
      cursor: 'pointer',
      padding: 0,
      lineHeight: 1,
      pointerEvents: 'auto',
      fontFamily: 'var(--font-ui)',
    };

    const popoverEl =
      open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              data-testid="inline-opt-strike-popover"
              data-interactive-overlay="true"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                top: popoverPos.top,
                left: popoverPos.left,
                width: 292,
                maxHeight: 332,
                display: 'flex',
                flexDirection: 'column',
                borderRadius: 8,
                background: isDark ? '#131722' : '#FFFFFF',
                border: `1px solid ${isDark ? 'rgba(255,255,255,0.14)' : '#CBD5E1'}`,
                boxShadow: isDark ? '0 14px 36px rgba(0,0,0,0.68)' : '0 12px 28px rgba(15,23,42,0.18)',
                zIndex: 9999,
                overflow: 'hidden',
                fontFamily: 'var(--font-ui)',
              }}
            >
              {/* Popover Header */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '7px 10px',
                  borderBottom: `1px solid ${borderCol}`,
                  fontSize: 11,
                }}
              >
                <span style={{ fontWeight: 700, color: textCol }}>
                  {underlying} {isCall ? 'Calls (CE)' : 'Puts (PE)'}
                </span>
                {chain?.spotPrice ? (
                  <span style={{ color: '#38BDF8', fontSize: 10.5, fontVariantNumeric: 'tabular-nums' }}>
                    Spot {curSym}{chain.spotPrice.toLocaleString()}
                  </span>
                ) : null}
              </div>

              {/* Expiry Quick Chips */}
              {chain?.availableExpiriesMeta && chain.availableExpiriesMeta.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '6px 8px',
                    borderBottom: `1px solid ${borderCol}`,
                    overflowX: 'auto',
                    flexShrink: 0,
                  }}
                >
                  {chain.availableExpiriesMeta.slice(0, 6).map((exp) => {
                    const activeExp = (selectedExpiry || chain.selectedExpiry) === exp.code;
                    return (
                      <button
                        key={exp.code}
                        type="button"
                        data-testid={`inline-opt-expiry-${exp.code}`}
                        onClick={() => {
                          setSelectedExpiry(exp.code);
                          void ensureChain(exp.code, true);
                        }}
                        style={{
                          padding: '2px 7px',
                          borderRadius: 4,
                          border: activeExp ? '1px solid #2962FF' : `1px solid ${borderCol}`,
                          background: activeExp ? 'rgba(41, 98, 255, 0.2)' : 'transparent',
                          color: activeExp ? '#60A5FA' : subCol,
                          fontSize: 10,
                          fontWeight: 600,
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                        }}
                      >
                        {exp.formatted}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Column Headers */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1.15fr 0.85fr 0.85fr 0.6fr',
                  padding: '4px 10px',
                  fontSize: 9.5,
                  fontWeight: 700,
                  color: subCol,
                  textTransform: 'uppercase',
                  borderBottom: `1px solid ${borderCol}`,
                }}
              >
                <span>Strike</span>
                <span style={{ textAlign: 'right' }}>LTP</span>
                <span style={{ textAlign: 'right' }}>OI</span>
                <span style={{ textAlign: 'right' }}>Delta</span>
              </div>

              {/* Strikes List */}
              <div style={{ overflowY: 'auto', flex: 1 }}>
                {loading && !chain?.strikes.length ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      padding: 20,
                      color: subCol,
                      fontSize: 11,
                    }}
                  >
                    <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} />
                    Loading live strikes...
                  </div>
                ) : !chain?.strikes.length ? (
                  <div style={{ padding: 16, textAlign: 'center', color: subCol, fontSize: 11 }}>
                    No option strikes returned for {underlying}.
                  </div>
                ) : (
                  chain.strikes.map((row) => {
                    const leg = isCall ? row.call : row.put;
                    const isSelected = Math.abs(row.strike - currentStrike) < 1e-6;
                    return (
                      <button
                        key={row.strike}
                        ref={isSelected || (!chain.strikes.some((s) => Math.abs(s.strike - currentStrike) < 1e-6) && row.isAtm) ? atmRowRef : undefined}
                        type="button"
                        data-testid={`inline-opt-strike-row-${row.strike}`}
                        onClick={() => selectRow(row, currentSide, chain)}
                        style={{
                          width: '100%',
                          display: 'grid',
                          gridTemplateColumns: '1.15fr 0.85fr 0.85fr 0.6fr',
                          alignItems: 'center',
                          padding: '5px 10px',
                          border: 'none',
                          borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.04)' : '#F1F5F9'}`,
                          background: isSelected
                            ? 'rgba(41, 98, 255, 0.22)'
                            : row.isAtm
                              ? isDark
                                ? 'rgba(56, 189, 248, 0.08)'
                                : '#EFF6FF'
                              : 'transparent',
                          color: textCol,
                          fontSize: 11,
                          fontVariantNumeric: 'tabular-nums',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: isSelected || row.isAtm ? 700 : 500 }}>
                          {row.strike.toLocaleString()}
                          {row.isAtm && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1px 4px',
                                borderRadius: 3,
                                background: 'rgba(56, 189, 248, 0.2)',
                                color: '#38BDF8',
                              }}
                            >
                              ATM
                            </span>
                          )}
                        </span>
                        <span style={{ textAlign: 'right', color: sideAccent, fontWeight: 600 }}>
                          {leg.ltp > 0 ? `${curSym}${leg.ltp.toFixed(2)}` : '—'}
                        </span>
                        <span style={{ textAlign: 'right', color: subCol }}>
                          {fmtCompactOi(leg.oi, isIndian)}
                        </span>
                        <span style={{ textAlign: 'right', color: subCol }}>
                          {Number.isFinite(leg.delta) ? leg.delta.toFixed(2) : '—'}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>,
            document.body,
          )
        : null;

    return (
      <div
        data-testid={`inline-opt-switcher-${tabId}`}
        data-interactive-overlay="true"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          marginLeft: 4,
          pointerEvents: 'auto',
          flexShrink: 0,
        }}
      >
        {/* Step Down (-) */}
        <button
          type="button"
          data-testid="inline-opt-step-down"
          title="Previous strike (step down)"
          onClick={(e) => void handleStepStrike(e, -1)}
          style={{ ...btnBase, width: compact ? 18 : 20, borderRadius: '4px 0 0 4px' }}
        >
          <ChevronLeft size={11} />
        </button>

        {/* Strike Picker Trigger */}
        <button
          ref={triggerRef}
          type="button"
          data-testid="inline-opt-strike-btn"
          title={`Change ${underlying} strike or expiry directly from chart`}
          onClick={handleToggleDropdown}
          style={{
            ...btnBase,
            padding: '0 6px',
            gap: 3,
            borderRadius: 0,
            borderLeft: 'none',
            borderRight: 'none',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {loading ? (
            <Loader2 size={10} style={{ animation: 'spin 1s linear infinite' }} />
          ) : (
            <>
              <span>{currentStrike > 0 ? currentStrike.toLocaleString() : 'Strike'}</span>
              <ChevronDown size={10} />
            </>
          )}
        </button>

        {/* Step Up (+) */}
        <button
          type="button"
          data-testid="inline-opt-step-up"
          title="Next strike (step up)"
          onClick={(e) => void handleStepStrike(e, 1)}
          style={{ ...btnBase, width: compact ? 18 : 20, borderRadius: '0 4px 4px 0' }}
        >
          <ChevronRight size={11} />
        </button>

        {/* CE / PE Quick Flip */}
        <button
          type="button"
          data-testid="inline-opt-flip-side"
          title={`Flip to ${isCall ? 'PE (Put)' : 'CE (Call)'} on same strike`}
          onClick={(e) => void handleFlipSide(e)}
          style={{
            ...btnBase,
            padding: '0 5px',
            borderRadius: 4,
            borderColor: sideAccent,
            background: sideBg,
            color: sideAccent,
            fontWeight: 700,
          }}
        >
          {isCall ? 'CE' : 'PE'}
        </button>

        {/* Quick ATM Snap */}
        <button
          type="button"
          data-testid="inline-opt-snap-atm"
          title="Snap this chart to live ATM strike"
          onClick={(e) => void handleSnapAtm(e)}
          style={{
            ...btnBase,
            padding: '0 5px',
            gap: 2,
            borderRadius: 4,
            color: '#38BDF8',
            borderColor: 'rgba(56, 189, 248, 0.35)',
            background: 'rgba(56, 189, 248, 0.1)',
          }}
        >
          <Crosshair size={9} />
          <span>ATM</span>
        </button>

        {popoverEl}
      </div>
    );
  },
);
InlineOptionStrikeSwitcher.displayName = 'InlineOptionStrikeSwitcher';

export interface SpotOptionChainSyncPillProps {
  spotSymbol: string;
  spotInstrumentId?: string;
  isDark: boolean;
  compact?: boolean;
}

/**
 * Shown on the Spot chart pane ONLY when multi-chart layout has visible sibling CE/PE option panes.
 * Lets scalpers snap CE+PE to current ATM in 1 click, or keep them auto-linked when switching Spot underlying.
 */
export const SpotOptionChainSyncPill: React.FC<SpotOptionChainSyncPillProps> = React.memo(
  ({ spotSymbol, spotInstrumentId, isDark, compact = false }) => {
    const multiChartLayout = useAppStore((s) => s.multiChartLayout);
    const chartTabs = useAppStore((s) => s.chartTabs);
    const activeTabId = useAppStore((s) => s.activeTabId);
    const isReplayActive = useAppStore((s) => s.isReplayActive);

    const isSpotOpt = useMemo(
      () => isOptionSymbolLike(spotSymbol, spotInstrumentId),
      [spotSymbol, spotInstrumentId],
    );
    const siblingOptionCount = useMemo(() => {
      if (!multiChartLayout || multiChartLayout === '1x' || isSpotOpt) return 0;
      const visible = getVisibleMultiChartTabs(chartTabs, activeTabId, multiChartLayout);
      return visible.filter((t) => isOptionSymbolLike(t.symbol, t.instrumentId)).length;
    }, [multiChartLayout, chartTabs, activeTabId, isSpotOpt]);

    const cleanUnd = useMemo(
      () => normalizeOptionUnderlyingKey(spotSymbol || spotInstrumentId || '') || '',
      [spotSymbol, spotInstrumentId],
    );
    const isIndian = useMemo(() => {
      const idUp = (spotInstrumentId || '').toUpperCase();
      return (
        isIndianOptionUnderlying(cleanUnd) ||
        idUp.startsWith('FYERS:') ||
        idUp.startsWith('DHAN:') ||
        idUp.startsWith('ZERODHA:') ||
        idUp.startsWith('UPSTOX:') ||
        idUp.startsWith('NSE:')
      );
    }, [cleanUnd, spotInstrumentId]);

    const [autoLink, setAutoLink] = useState<boolean>(true);
    const [syncing, setSyncing] = useState<boolean>(false);
    const lastUnderlyingRef = useRef<string>(cleanUnd);

    // When Spot underlying changes (e.g. SBIN -> NIFTY50) while Auto-Link is ON, auto-sync sibling CE & PE panes
    // (paused during Bar Replay so historical practice contracts are never overwritten by live ATM strikes)
    useEffect(() => {
      if (!autoLink || isReplayActive || siblingOptionCount === 0 || !cleanUnd) {
        lastUnderlyingRef.current = cleanUnd;
        return;
      }
      if (lastUnderlyingRef.current && lastUnderlyingRef.current !== cleanUnd) {
        lastUnderlyingRef.current = cleanUnd;
        setSyncing(true);
        void syncSiblingOptionPanesToUnderlying({
          underlying: cleanUnd,
          isIndian,
          forceRefresh: false,
        }).finally(() => setSyncing(false));
      } else {
        lastUnderlyingRef.current = cleanUnd;
      }
    }, [cleanUnd, isIndian, autoLink, isReplayActive, siblingOptionCount]);

    if (siblingOptionCount === 0 || !cleanUnd) return null;

    const borderCol = isDark ? 'rgba(56, 189, 248, 0.36)' : '#93C5FD';
    const bgCol = isDark ? 'rgba(56, 189, 248, 0.11)' : '#EFF6FF';

    return (
      <div
        data-testid="spot-option-sync-controls"
        data-interactive-overlay="true"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          marginLeft: 6,
          pointerEvents: 'auto',
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          data-testid="inline-opt-sync-all-atm"
          title={`Snap all option panes to ${cleanUnd} live ATM strike`}
          onClick={() => {
            setSyncing(true);
            void syncSiblingOptionPanesToUnderlying({
              underlying: cleanUnd,
              isIndian,
              forceRefresh: true,
            }).finally(() => setSyncing(false));
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            height: compact ? 20 : 22,
            padding: '0 7px',
            borderRadius: 4,
            border: `1px solid ${borderCol}`,
            background: bgCol,
            color: isDark ? '#38BDF8' : '#1D4ED8',
            fontSize: compact ? 10 : 10.5,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {syncing ? (
            <Loader2 size={10} style={{ animation: 'spin 1s linear infinite' }} />
          ) : (
            <Crosshair size={10} />
          )}
          <span>ATM Sync</span>
        </button>

        <button
          type="button"
          data-testid="inline-opt-auto-link"
          title={
            autoLink
              ? 'Auto-Link ON: switching Spot symbol automatically updates CE & PE panes'
              : 'Auto-Link OFF: click to auto-update CE & PE when Spot changes'
          }
          onClick={() => setAutoLink((v) => !v)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            height: compact ? 20 : 22,
            padding: '0 5px',
            borderRadius: 4,
            border: `1px solid ${autoLink ? 'rgba(16, 185, 129, 0.45)' : isDark ? 'rgba(255,255,255,0.12)' : '#CBD5E1'}`,
            background: autoLink ? 'rgba(16, 185, 129, 0.14)' : 'transparent',
            color: autoLink ? '#10B981' : isDark ? '#94A3B8' : '#64748B',
            fontSize: compact ? 9.5 : 10,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          <Link2 size={10} />
        </button>
      </div>
    );
  },
);
SpotOptionChainSyncPill.displayName = 'SpotOptionChainSyncPill';
