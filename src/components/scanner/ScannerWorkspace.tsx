import React, { Suspense, useCallback, useEffect, useMemo } from 'react';
import {
  Activity,
  CalendarDays,
  Compass,
  Flame,
  Landmark,
  Layers,
  Lock,
  PackageCheck,
  Radio,
  Shield,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import {
  isCatalogByoFilteringEnforced,
  isFamilyAuthorizedForData,
  subscribeByoAuthPolicy,
  type MarketFeedFamily,
} from '../../services/byoFeedPolicy';
import { sharedLicenseManager, useLicenseSnapshot } from '../../services/licenseManager';
import { LICENSE_FEATURE_CATALOG } from '../../services/licensePolicy';
import { isSimulationModeActive, subscribeSimulationMode } from '../../services/simulationFeedEngine';
import { useAppStore } from '../../store/useAppStore';
import type { Instrument, InstrumentTickerSnapshot, ScannerToolId } from '../../types/market';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { PanelErrorBoundary } from '../layout/PanelErrorBoundary';
import { openNseSpotChart } from './nse-chart-helper';

// Lazy-load all 7 scanner panels so ScannerWorkspace initial chunk stays tiny (~15 KB vs 140+ KB)
const OrderflowFunnelPanel = lazyWithRetry(
  () => import('./OrderflowFunnelPanel').then((m) => ({ default: m.OrderflowFunnelPanel })),
  { name: 'OrderflowFunnelPanel' },
);
const InsiderPulsePanel = lazyWithRetry(
  () => import('../pulse/InsiderPulsePanel').then((m) => ({ default: m.InsiderPulsePanel })),
  { name: 'InsiderPulsePanel' },
);
const OptionWallScannerPanel = lazyWithRetry(
  () => import('./OptionWallScannerPanel').then((m) => ({ default: m.OptionWallScannerPanel })),
  { name: 'OptionWallScannerPanel' },
);
const FoBuildupPanel = lazyWithRetry(
  () => import('./FoBuildupPanel').then((m) => ({ default: m.FoBuildupPanel })),
  { name: 'FoBuildupPanel' },
);
const SectorRotationPanel = lazyWithRetry(
  () => import('./SectorRotationPanel').then((m) => ({ default: m.SectorRotationPanel })),
  { name: 'SectorRotationPanel' },
);
const DeliveryScannerPanel = lazyWithRetry(
  () => import('./DeliveryScannerPanel').then((m) => ({ default: m.DeliveryScannerPanel })),
  { name: 'DeliveryScannerPanel' },
);
const FiiDiiFlowPanel = lazyWithRetry(
  () => import('./FiiDiiFlowPanel').then((m) => ({ default: m.FiiDiiFlowPanel })),
  { name: 'FiiDiiFlowPanel' },
);
const EconomicCalendarPanel = lazyWithRetry(
  () => import('../layout/EconomicCalendarPanel').then((m) => ({ default: m.EconomicCalendarPanel })),
  { name: 'EconomicCalendarPanel' },
);
const CotReportPanel = lazyWithRetry(
  () => import('../layout/CotReportPanel').then((m) => ({ default: m.CotReportPanel })),
  { name: 'CotReportPanel' },
);

interface BannerTickerDef {
  id: string;
  label: string;
  tag: string;
  family: MarketFeedFamily;
  precision: number;
  accent: string;
  glyph: string;
  currencyPrefix: string;
  candidateIds: string[];
  candidateSymbols: string[];
}

const SCANNER_TOP_BANNER_TICKERS: readonly BannerTickerDef[] = [
  {
    id: 'nifty50',
    label: 'NIFTY 50',
    tag: 'NSE · INDEX',
    family: 'INDIAN',
    precision: 2,
    accent: '#2962FF',
    glyph: 'N50',
    currencyPrefix: '₹',
    candidateIds: ['FYERS:INDEX:NIFTY50', 'NIFTY 50', 'NIFTY50'],
    candidateSymbols: ['NIFTY 50', 'NIFTY50', 'NIFTY'],
  },
  {
    id: 'banknifty',
    label: 'BANK NIFTY',
    tag: 'NSE · INDEX',
    family: 'INDIAN',
    precision: 2,
    accent: '#7C3AED',
    glyph: 'BNF',
    currencyPrefix: '₹',
    candidateIds: ['FYERS:INDEX:BANKNIFTY', 'FYERS:INDEX:NIFTYBANK', 'BANKNIFTY', 'NIFTYBANK'],
    candidateSymbols: ['BANKNIFTY', 'NIFTY BANK', 'NIFTYBANK'],
  },
  {
    id: 'indiavix',
    label: 'INDIA VIX',
    tag: 'VOLATILITY',
    family: 'INDIAN',
    precision: 2,
    accent: '#F59E0B',
    glyph: 'VIX',
    currencyPrefix: '',
    candidateIds: ['FYERS:INDEX:INDIAVIX', 'NSE:INDIAVIX-INDEX', 'INDIAVIX'],
    candidateSymbols: ['INDIAVIX', 'INDIA VIX'],
  },
  {
    id: 'btcusd',
    label: 'BTCUSD',
    tag: 'CRYPTO',
    family: 'BINANCE',
    precision: 2,
    accent: '#F7931A',
    glyph: '₿',
    currencyPrefix: '$',
    candidateIds: ['BINANCE_SPOT:BTCUSDT', 'BINANCE:SPOT:BTCUSDT', 'BINANCE:SPOT:BTCUSD', 'crypto-btcusdt'],
    candidateSymbols: ['BTCUSD', 'BTCUSDT'],
  },
  {
    id: 'ethusd',
    label: 'ETHUSD',
    tag: 'CRYPTO',
    family: 'BINANCE',
    precision: 2,
    accent: '#627EEA',
    glyph: 'Ξ',
    currencyPrefix: '$',
    candidateIds: ['BINANCE_SPOT:ETHUSDT', 'BINANCE:SPOT:ETHUSDT', 'BINANCE:SPOT:ETHUSD', 'crypto-ethusdt'],
    candidateSymbols: ['ETHUSD', 'ETHUSDT'],
  },
  {
    id: 'eurusd',
    label: 'EURUSD',
    tag: 'FOREX',
    family: 'FOREX',
    precision: 5,
    accent: '#089981',
    glyph: '€',
    currencyPrefix: '',
    candidateIds: ['EXNESS:FOREX:EURUSD', 'fx-eurusd', 'EURUSD'],
    candidateSymbols: ['EURUSD', 'EUR/USD'],
  },
];

function isBannerFamilyAuthorized(def: BannerTickerDef): boolean {
  if (isSimulationModeActive()) return false;
  if (!isCatalogByoFilteringEnforced()) return true;
  return isFamilyAuthorizedForData(def.family);
}

function resolveBannerInstrument(
  def: BannerTickerDef,
  instruments: Instrument[],
): Instrument | null {
  for (const candId of def.candidateIds) {
    const found = instruments.find((i) => i.id.toUpperCase() === candId.toUpperCase());
    if (found) return found;
  }
  for (const candSym of def.candidateSymbols) {
    const found = instruments.find((i) => i.symbol.toUpperCase() === candSym.toUpperCase());
    if (found) return found;
  }
  return null;
}

function formatBannerPrice(
  value: number | undefined,
  precision: number,
  prefix: string,
): string {
  if (value === undefined || !Number.isFinite(value)) return '--';
  const formatted = value.toLocaleString('en-US', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
  return `${prefix}${formatted}`;
}

const BANNER_LIVE_QUOTE_KEYS: Readonly<Record<string, string>> = {
  nifty50: 'NIFTY50',
  banknifty: 'BANKNIFTY',
  indiavix: 'INDIAVIX',
  btcusd: 'BTCUSDT',
  ethusd: 'ETHUSDT',
  eurusd: 'EURUSD',
};

interface ScannerBannerCardProps {
  def: BannerTickerDef;
  onOpen: (def: BannerTickerDef) => void;
}

const ScannerBannerCard: React.FC<ScannerBannerCardProps> = React.memo(({ def, onOpen }) => {
  const lookupKeys = useMemo(
    () => Array.from(new Set([...def.candidateIds, ...def.candidateSymbols])),
    [def],
  );

  const snap = useAppStore((s) => {
    const map = s.tickerSnapshots;
    for (const k of lookupKeys) {
      if (map[k]) return map[k];
    }
    return undefined;
  });

  const price = snap?.lastPrice;
  const pct = snap?.changePercent;
  const hasPct = pct !== undefined && Number.isFinite(pct);
  const isUp = hasPct ? pct >= 0 : true;
  const pctColor = hasPct ? (isUp ? '#089981' : '#F23645') : 'var(--text-secondary, #848E9C)';
  const pctBg = hasPct
    ? isUp
      ? 'rgba(8, 153, 129, 0.14)'
      : 'rgba(242, 54, 69, 0.14)'
    : 'var(--bg-panel-elevated, rgba(128, 128, 128, 0.12))';

  return (
    <button
      type="button"
      data-testid={`scanner-banner-card-${def.id}`}
      onClick={() => onOpen(def)}
      title={`Open ${def.label} chart`}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        padding: '9px 12px',
        borderRadius: '8px',
        border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.09))',
        background: 'var(--bg-panel-elevated, rgba(255, 255, 255, 0.03))',
        cursor: 'pointer',
        textAlign: 'left',
        minWidth: 0,
        transition: 'border-color 0.15s ease, transform 0.12s ease',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
        <span
          aria-hidden="true"
          style={{
            width: '28px',
            height: '28px',
            borderRadius: '7px',
            background: `${def.accent}20`,
            color: def.accent,
            border: `1px solid ${def.accent}44`,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: def.glyph.length > 1 ? '10px' : '13px',
            fontWeight: 700,
            flexShrink: 0,
          }}
        >
          {def.glyph}
        </span>
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <span
            style={{
              fontSize: '12px',
              fontWeight: 700,
              color: 'var(--text-primary, #E1E3E6)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {def.label}
          </span>
          <span
            style={{
              fontSize: '10px',
              fontWeight: 600,
              color:
                def.id === 'indiavix' && price !== undefined && Number.isFinite(price) && price > 0
                  ? price >= 18
                    ? '#F23645'
                    : price < 13
                      ? '#089981'
                      : '#F59E0B'
                  : 'var(--text-secondary, #848E9C)',
              letterSpacing: '0.02em',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {def.id === 'indiavix' && price !== undefined && Number.isFinite(price) && price > 0
              ? `${price >= 18 ? 'HIGH' : price < 13 ? 'LOW' : 'NORMAL'} · ±${(price / 15.8745).toFixed(2)}%/D`
              : def.tag}
          </span>
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: '2px',
          flexShrink: 0,
        }}
      >
        <span
          data-testid={`scanner-banner-price-${def.id}`}
          style={{
            fontSize: '13px',
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
            color: 'var(--text-primary, #E1E3E6)',
          }}
        >
          {formatBannerPrice(price, def.precision, def.currencyPrefix)}
        </span>
        <span
          data-testid={`scanner-banner-pct-${def.id}`}
          style={{
            fontSize: '10px',
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
            padding: '1px 6px',
            borderRadius: '4px',
            background: pctBg,
            color: pctColor,
          }}
        >
          {hasPct ? `${isUp ? '+' : ''}${pct.toFixed(2)}%` : '--'}
        </span>
      </div>
    </button>
  );
});

export const ScannerWorkspace: React.FC = () => {
  useLicenseSnapshot();
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const activeTool = useAppStore((s) => s.scannerPreferences.activeTool);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const pulseAccess = sharedLicenseManager.checkFeatureAccess('insiderPulse');
  const pulseLocked = !pulseAccess.allowed;
  const effectiveActiveTool: ScannerToolId =
    pulseLocked && activeTool === 'insider-pulse' ? 'orderflow-funnel' : activeTool;

  const themeColors = useMemo(
    () => ({
      canvasBg: isDark ? '#0C0E14' : '#F8FAFC',
      sidebarBg: isDark ? '#111520' : '#F8FAFC',
      outputBg: isDark ? '#0F131D' : '#FFFFFF',
      border: isDark ? 'rgba(255, 255, 255, 0.08)' : '#E2E8F0',
    }),
    [isDark],
  );

  // Real-time 2s live quotes polling via Electron Main (bypasses CSP, zero Python, genuine 24h/daily % change)
  // with graceful candle/NSE fallback when running outside Electron IPC (e.g. unit tests)
  useEffect(() => {
    let isCancelled = false;
    let livePollInFlight = false;
    let fallbackInFlight = false;
    let pollFailStreak = 0;
    let nextPollAllowedMs = 0;
    const lastLiveQuoteAtByBanner = new Map<string, number>();

    const commitBannerSnapshot = (
      def: BannerTickerDef,
      matched: Instrument | null,
      snap: InstrumentTickerSnapshot,
    ) => {
      const batch: Record<string, InstrumentTickerSnapshot> = {};
      if (matched) {
        batch[matched.id] = snap;
        batch[matched.symbol] = snap;
      }
      for (const cid of def.candidateIds) {
        batch[cid] = { ...snap, instrumentId: cid };
      }
      for (const csym of def.candidateSymbols) {
        batch[csym] = snap;
      }
      useAppStore.getState().setBatchTickerSnapshots(batch);
    };

    let cachedInstrumentsRef: Instrument[] | null = null;
    let resolvedBannerMap = new Map<string, Instrument | null>();
    const bannerAliasMap = new Map<string, BannerTickerDef>();
    for (const def of SCANNER_TOP_BANNER_TICKERS) {
      for (const cid of def.candidateIds) bannerAliasMap.set(cid.toUpperCase(), def);
      for (const csym of def.candidateSymbols) bannerAliasMap.set(csym.toUpperCase(), def);
    }

    const getResolvedBannerInstrument = (def: BannerTickerDef, list: Instrument[]): Instrument | null => {
      if (cachedInstrumentsRef !== list) {
        cachedInstrumentsRef = list;
        resolvedBannerMap = new Map();
        for (const d of SCANNER_TOP_BANNER_TICKERS) {
          const inst = resolveBannerInstrument(d, list);
          resolvedBannerMap.set(d.id, inst);
          if (inst) {
            bannerAliasMap.set(inst.id.toUpperCase(), d);
            bannerAliasMap.set(inst.symbol.toUpperCase(), d);
          }
        }
      }
      return resolvedBannerMap.get(def.id) ?? null;
    };

    const pollMainLiveQuotes = async (): Promise<Set<string>> => {
      const filled = new Set<string>();
      if (isCancelled || livePollInFlight || isSimulationModeActive()) return filled;
      const authorizedDefs = SCANNER_TOP_BANNER_TICKERS.filter(isBannerFamilyAuthorized);
      const quoteKeys = authorizedDefs
        .map((d) => BANNER_LIVE_QUOTE_KEYS[d.id])
        .filter((k): k is string => Boolean(k));
      if (quoteKeys.length === 0) return filled;

      livePollInFlight = true;
      try {
        const quotes = await backendClient.fetchLiveQuotes(quoteKeys);
        if (isCancelled || isSimulationModeActive() || !quotes || typeof quotes !== 'object') return filled;
        const state = useAppStore.getState();
        const batch: Record<string, InstrumentTickerSnapshot> = {};

        for (const def of authorizedDefs) {
          const qKey = BANNER_LIVE_QUOTE_KEYS[def.id];
          const q = qKey ? quotes[qKey] : undefined;
          if (!q || !Number.isFinite(q.lastPrice) || q.lastPrice <= 0) continue;
          if (String(q.source || '').toUpperCase().includes('SIMULATION')) continue;
          const matched = getResolvedBannerInstrument(def, state.instruments);
          const targetId = matched?.id ?? q.instrumentId ?? def.candidateIds[0];
          const snap: InstrumentTickerSnapshot = {
            instrumentId: targetId,
            lastPrice: q.lastPrice,
            changeAbs: Number.isFinite(q.changeAbs) ? q.changeAbs : 0,
            changePercent: Number.isFinite(q.changePercent) ? q.changePercent : 0,
            volume: Number.isFinite(q.volume) ? q.volume : 0,
            isPartial: false,
            updatedAtMs: q.updatedAtMs || Date.now(),
          };
          if (matched) {
            batch[matched.id] = snap;
            batch[matched.symbol] = snap;
          }
          for (const cid of def.candidateIds) {
            batch[cid] = { ...snap, instrumentId: cid };
          }
          for (const csym of def.candidateSymbols) {
            batch[csym] = snap;
          }
          filled.add(def.id);
          lastLiveQuoteAtByBanner.set(def.id, Date.now());
        }

        if (Object.keys(batch).length > 0 && !isCancelled) {
          useAppStore.getState().setBatchTickerSnapshots(batch);
          pollFailStreak = 0;
          nextPollAllowedMs = 0;
        } else if (!isCancelled) {
          pollFailStreak = Math.min(5, pollFailStreak + 1);
          nextPollAllowedMs = Date.now() + Math.min(30_000, 2_000 * Math.pow(2, pollFailStreak));
        }
      } catch {
        // Exponential backoff on network/rate-limit failure
        pollFailStreak = Math.min(5, pollFailStreak + 1);
        nextPollAllowedMs = Date.now() + Math.min(30_000, 2_000 * Math.pow(2, pollFailStreak));
      } finally {
        livePollInFlight = false;
      }
      return filled;
    };

    const fallbackBackoffByBanner = new Map<string, { fails: number; nextAllowedMs: number }>();

    const hydrateTickerFallback = async (def: BannerTickerDef, forceLive: boolean) => {
      if (!isBannerFamilyAuthorized(def)) return;
      // Never overwrite a fresh main-process live quote with stale candle bars
      const nowStart = Date.now();
      const lastLiveMs = lastLiveQuoteAtByBanner.get(def.id) ?? 0;
      if (nowStart - lastLiveMs < 15_000) return;
      const bo = fallbackBackoffByBanner.get(def.id);
      if (forceLive && bo && nowStart < bo.nextAllowedMs) return;

      const state = useAppStore.getState();
      const matched = getResolvedBannerInstrument(def, state.instruments);
      const targetId = matched?.id ?? def.candidateIds[0];
      const targetSym = matched?.symbol ?? def.candidateSymbols[0];
      const isFyers =
        matched?.dataProvider === 'FYERS' ||
        def.id === 'nifty50' ||
        def.id === 'banknifty' ||
        def.id === 'indiavix';

      const tryFetch = async (timeframe: '1D' | '1h') =>
        backendClient.fetchCandles({
          instrumentId: targetId,
          symbol: targetSym,
          timeframe,
          limit: 2,
          ...(forceLive ? { bypassCache: true, forceRefresh: true } : {}),
        });

      const markMiss = () => {
        const prev = fallbackBackoffByBanner.get(def.id)?.fails ?? 0;
        const fails = Math.min(4, prev + 1);
        const delayMs = Math.min(120_000, 30_000 * Math.pow(2, fails - 1));
        fallbackBackoffByBanner.set(def.id, { fails, nextAllowedMs: Date.now() + delayMs });
      };

      try {
        let resp = await tryFetch('1D');
        if (!resp?.candles || resp.candles.length === 0) {
          resp = await tryFetch('1h');
        }
        if (isCancelled) return;
        if (Date.now() - (lastLiveQuoteAtByBanner.get(def.id) ?? 0) < 15_000) return;

        if (!resp?.candles || resp.candles.length === 0) {
          if (def.id === 'indiavix' && typeof backendClient.fetchSectorRotation === 'function') {
            try {
              const sr = await backendClient.fetchSectorRotation({ timeframe: '1D' });
              const vix = sr?.indiaVix;
              if (
                !isCancelled &&
                Date.now() - (lastLiveQuoteAtByBanner.get(def.id) ?? 0) >= 15_000 &&
                vix &&
                Number.isFinite(vix.last) &&
                vix.last > 0
              ) {
                const pct = Number.isFinite(vix.pct1d) ? vix.pct1d : 0;
                const denom = 1 + pct / 100;
                const changeAbs = pct !== 0 && denom > 0 ? vix.last - vix.last / denom : 0;
                fallbackBackoffByBanner.delete(def.id);
                commitBannerSnapshot(def, matched, {
                  instrumentId: targetId,
                  lastPrice: vix.last,
                  changeAbs,
                  changePercent: pct,
                  volume: 0,
                  isPartial: false,
                  updatedAtMs: sr.updatedAtMs || Date.now(),
                });
                return;
              }
            } catch {
              // Ignore if NSE feed temporarily unavailable
            }
            markMiss();
            return;
          }
          if (isFyers && (def.id === 'nifty50' || def.id === 'banknifty')) {
            try {
              const chain = await backendClient.fetchOptionChain({
                underlying: def.id === 'nifty50' ? 'NIFTY' : 'BANKNIFTY',
                provider: 'NSE',
              });
              if (
                !isCancelled &&
                Date.now() - (lastLiveQuoteAtByBanner.get(def.id) ?? 0) >= 15_000 &&
                chain &&
                Number.isFinite(chain.spotPrice) &&
                chain.spotPrice > 0
              ) {
                const pct = Number.isFinite(chain.spotChange24hPct) ? chain.spotChange24hPct : 0;
                const denom = 1 + pct / 100;
                const changeAbs =
                  pct !== 0 && denom > 0 ? chain.spotPrice - chain.spotPrice / denom : 0;
                fallbackBackoffByBanner.delete(def.id);
                commitBannerSnapshot(def, matched, {
                  instrumentId: targetId,
                  lastPrice: chain.spotPrice,
                  changeAbs,
                  changePercent: pct,
                  volume: 0,
                  isPartial: false,
                  updatedAtMs: chain.updatedAtMs || Date.now(),
                });
                return;
              }
            } catch {
              // Ignore if NSE feed temporarily unavailable
            }
          }
          markMiss();
          return;
        }

        const latest = resp.candles[resp.candles.length - 1];
        if (
          !Number.isFinite(latest.close) ||
          latest.close <= 0 ||
          String(latest.source || '').toUpperCase().includes('SIMULATION') ||
          isSimulationModeActive()
        ) {
          markMiss();
          return;
        }
        const prevBar = resp.candles.length >= 2 ? resp.candles[resp.candles.length - 2] : null;
        const refOpen =
          prevBar && Number.isFinite(prevBar.close) && prevBar.close > 0
            ? prevBar.close
            : Number.isFinite(latest.open) && latest.open > 0
              ? latest.open
              : latest.close;
        const changeAbs = latest.close - refOpen;
        const changePercent = refOpen > 0 ? (changeAbs / refOpen) * 100 : 0;

        fallbackBackoffByBanner.delete(def.id);
        commitBannerSnapshot(def, matched, {
          instrumentId: targetId,
          lastPrice: latest.close,
          changeAbs,
          changePercent,
          volume: latest.volume ?? 0,
          isPartial: false,
          updatedAtMs: latest.openTimeMs || Date.now(),
        });
      } catch {
        markMiss();
      }
    };

    const runInitialHydration = async () => {
      if (isSimulationModeActive()) return;
      const filled = await pollMainLiveQuotes();
      if (isCancelled || isSimulationModeActive()) return;
      const missing = SCANNER_TOP_BANNER_TICKERS.filter(
        (d) => isBannerFamilyAuthorized(d) && !filled.has(d.id),
      );
      if (missing.length > 0 && !fallbackInFlight) {
        fallbackInFlight = true;
        try {
          await Promise.all(missing.map((def) => hydrateTickerFallback(def, false)));
        } finally {
          fallbackInFlight = false;
        }
      }
    };

    void runInitialHydration();

    const unsubByo = subscribeByoAuthPolicy(() => {
      if (!isCancelled) {
        pollFailStreak = 0;
        nextPollAllowedMs = 0;
        void runInitialHydration();
      }
    });
    const unsubSim = subscribeSimulationMode((simOn) => {
      if (!isCancelled && !simOn) {
        pollFailStreak = 0;
        nextPollAllowedMs = 0;
        void runInitialHydration();
      }
    });

    // Coalesce high-frequency Main-process quote/trade stream events (250ms batch flush)
    let pendingStreamBatch: Record<string, InstrumentTickerSnapshot> = {};
    let streamFlushTimer: number | null = null;
    const flushPendingStreamBatch = () => {
      streamFlushTimer = null;
      if (isCancelled || isSimulationModeActive()) {
        pendingStreamBatch = {};
        return;
      }
      const toCommit = pendingStreamBatch;
      pendingStreamBatch = {};
      if (Object.keys(toCommit).length > 0) {
        useAppStore.getState().setBatchTickerSnapshots(toCommit);
      }
    };

    const unsubscribeStream = window.insiderview?.stream?.onEvent?.((event) => {
      if (isCancelled || isSimulationModeActive() || !event?.payload) return;
      const p = event.payload as Record<string, unknown>;
      const instId = String(p.instrumentId || '').trim();
      const rawSym = String(p.symbol || '').trim();
      if (instId.toUpperCase().startsWith('SIM:')) return;
      const matchedDef =
        (instId ? bannerAliasMap.get(instId.toUpperCase()) : undefined) ??
        (rawSym ? bannerAliasMap.get(rawSym.toUpperCase()) : undefined);
      if (!matchedDef || !isBannerFamilyAuthorized(matchedDef)) return;

      let nextPrice = NaN;
      if (event.type === 'live_quote_update') {
        const bid = Number(p.bid);
        const ask = Number(p.ask);
        const fallbackMid = Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0 ? (bid + ask) / 2 : NaN;
        nextPrice = Number(p.mid ?? p.lastPrice ?? p.ltp ?? fallbackMid);
      } else if (event.type === 'live_trade_update' || event.type === 'live_trade') {
        nextPrice = Number(p.price);
      } else {
        return;
      }

      if (!Number.isFinite(nextPrice) || nextPrice <= 0) return;
      const state = useAppStore.getState();
      const matchedInst = getResolvedBannerInstrument(matchedDef, state.instruments);
      const targetId = matchedInst?.id || instId || matchedDef.candidateIds[0];
      const prevSnap =
        pendingStreamBatch[targetId] ??
        state.tickerSnapshots[targetId] ??
        (instId ? state.tickerSnapshots[instId] : undefined) ??
        state.tickerSnapshots[matchedDef.candidateIds[0]];
      const refOpen =
        prevSnap &&
        Number.isFinite(prevSnap.lastPrice) &&
        typeof prevSnap.changeAbs === 'number' &&
        Number.isFinite(prevSnap.changeAbs)
          ? prevSnap.lastPrice - prevSnap.changeAbs
          : nextPrice;
      const changeAbs = nextPrice - refOpen;
      const changePercent = refOpen > 0 ? (changeAbs / refOpen) * 100 : 0;
      const snap: InstrumentTickerSnapshot = {
        instrumentId: targetId,
        lastPrice: nextPrice,
        changeAbs,
        changePercent,
        volume: prevSnap?.volume ?? Number(p.quantity || 0),
        isPartial: false,
        updatedAtMs: Number(p.timestampMs || Date.now()),
      };
      if (matchedInst) {
        pendingStreamBatch[matchedInst.id] = snap;
        pendingStreamBatch[matchedInst.symbol] = snap;
      }
      for (const cid of matchedDef.candidateIds) {
        pendingStreamBatch[cid] = { ...snap, instrumentId: cid };
      }
      for (const csym of matchedDef.candidateSymbols) {
        pendingStreamBatch[csym] = snap;
      }
      lastLiveQuoteAtByBanner.set(matchedDef.id, Date.now());
      if (streamFlushTimer === null) {
        streamFlushTimer = window.setTimeout(flushPendingStreamBatch, 250);
      }
    });

    // Real-time 2-second live quote refresh loop (pauses when hidden, outside Scanner workspace, or in Simulation Mode)
    const livePollTimer = window.setInterval(() => {
      if (isCancelled || isSimulationModeActive() || (typeof document !== 'undefined' && document.hidden)) return;
      if (useAppStore.getState().activeWorkspace !== 'scanner') return;
      if (nextPollAllowedMs > 0 && Date.now() < nextPollAllowedMs) return;
      void pollMainLiveQuotes();
    }, 2_000);

    // Backup fallback refresh every 15s ONLY for authorized cards whose live quote is stale
    const fallbackTimer = window.setInterval(() => {
      if (isCancelled || fallbackInFlight || isSimulationModeActive() || (typeof document !== 'undefined' && document.hidden)) return;
      if (useAppStore.getState().activeWorkspace !== 'scanner') return;
      const nowMs = Date.now();
      const staleDefs = SCANNER_TOP_BANNER_TICKERS.filter(
        (d) => isBannerFamilyAuthorized(d) && nowMs - (lastLiveQuoteAtByBanner.get(d.id) ?? 0) >= 15_000,
      );
      if (staleDefs.length === 0) return;
      fallbackInFlight = true;
      void Promise.all(staleDefs.map((def) => hydrateTickerFallback(def, true))).finally(() => {
        fallbackInFlight = false;
      });
    }, 15_000);

    return () => {
      isCancelled = true;
      window.clearInterval(livePollTimer);
      window.clearInterval(fallbackTimer);
      if (streamFlushTimer !== null) {
        window.clearTimeout(streamFlushTimer);
      }
      unsubByo();
      unsubSim();
      unsubscribeStream?.();
    };
  }, []);

  const handleOpenTickerChart = useCallback((def: BannerTickerDef) => {
    const store = useAppStore.getState();
    const matchedInst = resolveBannerInstrument(def, store.instruments);
    if (!matchedInst) {
      if (def.id === 'nifty50' || def.id === 'banknifty' || def.id === 'indiavix') {
        openNseSpotChart(def.candidateSymbols[0], { isIndex: true, timeframe: '5m' });
        return;
      }
      const fallbackSym = BANNER_LIVE_QUOTE_KEYS[def.id] ?? def.candidateSymbols[0];
      store.addChartTab({
        symbol: fallbackSym,
        instrumentId: def.candidateIds[0],
        title: `${def.label} · 5m`,
        timeframe: '5m',
        chartType: 'candlestick',
      });
      store.setActiveWorkspace('chart');
      return;
    }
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
    store.setSelectedInstrument(matchedInst);
    store.setActiveWorkspace('chart');
  }, []);

  return (
    <div
      className="scanner-workspace-root"
      data-testid="scanner-workspace"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        background: 'var(--bg-canvas, #0C0E14)',
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      <div
        className="scanner-top-banner"
        data-testid="scanner-top-banner"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))',
          gap: '10px',
          padding: '10px 14px',
          background: 'var(--bg-panel, #131722)',
          borderBottom: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.08))',
          flexShrink: 0,
        }}
      >
        {SCANNER_TOP_BANNER_TICKERS.map((def) => (
          <ScannerBannerCard
            key={def.id}
            def={def}
            onOpen={handleOpenTickerChart}
          />
        ))}
      </div>

      {/* Split Workspace Body (IndicatorsModal-style Left Titles | Vertical Divider | Right Output) */}
      <div
        data-testid="scanner-split-body"
        style={{
          display: 'flex',
          flexDirection: 'row',
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflow: 'hidden',
          background: themeColors.canvasBg,
        }}
      >
        {/* Left Sidebar (Vertical Divider between Title Side & Output Side) */}
        <aside
          data-testid="scanner-sidebar"
          aria-label="Scanner Tools"
          style={{
            width: 215,
            minWidth: 215,
            background: themeColors.sidebarBg,
            borderRight: `1px solid ${themeColors.border}`,
            padding: '12px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            overflowY: 'auto',
          }}
        >
          {[
            {
              id: 'orderflow-funnel' as const,
              label: 'Orderflow & OB Funnel',
              icon: Flame,
            },
            {
              id: 'insider-pulse' as const,
              label: 'Insider Pulse',
              icon: Radio,
            },
            {
              id: 'economic-calendar' as const,
              label: 'Economic Calendar',
              icon: CalendarDays,
            },
            {
              id: 'cot-report' as const,
              label: 'COT Report',
              icon: Landmark,
            },
            {
              id: 'option-walls' as const,
              label: 'OI & GEX Wall Scanner',
              icon: Shield,
            },
            {
              id: 'fo-buildup' as const,
              label: 'F&O Buildup',
              icon: Layers,
            },
            {
              id: 'sector-rotation' as const,
              label: 'Sector Rotation',
              icon: Compass,
            },
            {
              id: 'delivery-scanner' as const,
              label: 'Delivery % + Vol',
              icon: PackageCheck,
            },
            {
              id: 'fii-dii' as const,
              label: 'FII / DII Flow',
              icon: Activity,
            },
          ].map((tool) => {
            const isLocked = tool.id === 'insider-pulse' && pulseLocked;
            const active = !isLocked && effectiveActiveTool === tool.id;
            const Icon = tool.icon;
            return (
              <button
                key={tool.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                data-testid={`scanner-title-item-${tool.id}`}
                title={
                  isLocked
                    ? `${tool.label} (${LICENSE_FEATURE_CATALOG.insiderPulse.requiredTier} Plan — Click to upgrade)`
                    : tool.label
                }
                onClick={() => {
                  if (isLocked) {
                    useAppStore.getState().openLicenseModal('insiderPulse');
                    return;
                  }
                  updateScannerPreferences({ activeTool: tool.id as ScannerToolId });
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: 'none',
                  background: active ? '#2962FF' : 'transparent',
                  color: active ? '#FFFFFF' : isDark ? '#E1E3E6' : '#0F172A',
                  opacity: isLocked ? 0.78 : 1,
                  cursor: 'pointer',
                  fontSize: 12.5,
                  fontWeight: 600,
                  textAlign: 'left',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <Icon size={14} strokeWidth={2} />
                  <span>{tool.label}</span>
                </span>
                {isLocked && (
                  <span
                    data-testid={`scanner-lock-${tool.id}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      padding: '1px 5px',
                      borderRadius: 999,
                      background: 'rgba(245, 158, 11, 0.18)',
                      border: '1px solid rgba(245, 158, 11, 0.42)',
                      color: isDark ? '#FBBF24' : '#B45309',
                      fontSize: 9.5,
                      fontWeight: 800,
                      flexShrink: 0,
                    }}
                  >
                    <Lock size={9} strokeWidth={2.4} />
                    <span>{LICENSE_FEATURE_CATALOG.insiderPulse.requiredTier}</span>
                  </span>
                )}
              </button>
            );
          })}
        </aside>

        {/* Right Output Area */}
        <main
          data-testid="scanner-output-pane"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            minHeight: 0,
            overflow: 'hidden',
            background: themeColors.outputBg,
          }}
        >
          <PanelErrorBoundary panelName="Scanner Tool" resetKey={effectiveActiveTool}>
            <Suspense
              fallback={
                <div
                  role="status"
                  aria-live="polite"
                  style={{
                    flex: 1,
                    display: 'grid',
                    placeItems: 'center',
                    fontSize: 12,
                    color: isDark ? '#94A3B8' : '#64748B',
                  }}
                >
                  Loading scanner panel…
                </div>
              }
            >
              {effectiveActiveTool === 'orderflow-funnel' ? (
                <OrderflowFunnelPanel />
              ) : effectiveActiveTool === 'economic-calendar' ? (
                <EconomicCalendarPanel />
              ) : effectiveActiveTool === 'cot-report' ? (
                <CotReportPanel />
              ) : effectiveActiveTool === 'option-walls' ? (
                <OptionWallScannerPanel />
              ) : effectiveActiveTool === 'fo-buildup' ? (
                <FoBuildupPanel />
              ) : effectiveActiveTool === 'sector-rotation' ? (
                <SectorRotationPanel />
              ) : effectiveActiveTool === 'delivery-scanner' ? (
                <DeliveryScannerPanel />
              ) : effectiveActiveTool === 'fii-dii' ? (
                <FiiDiiFlowPanel />
              ) : (
                <InsiderPulsePanel variant="full" />
              )}
            </Suspense>
          </PanelErrorBoundary>
        </main>
      </div>
    </div>
  );
};
