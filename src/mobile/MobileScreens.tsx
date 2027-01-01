import React, { Suspense, lazy, memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { BrokerBrandIcon } from '../components/common/BrokerBrandIcon';
import {
  ArrowDownToLine,
  Bell,
  Briefcase,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cloud,
  Crown,
  EyeOff,
  FileText,
  Fingerprint,
  Flame,
  Landmark,
  Link2,
  Lock,
  LogOut,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Star,
  Trash2,
  TrendingDown,
  TrendingUp,
  Vibrate,
  X,
} from 'lucide-react';
import {
  DEFAULT_CLOUD_SYNC_URL,
  isSameInstrumentId,
  normalizeInstrumentIdForSync,
  sharedCloudSyncClient,
  type CloudSyncState,
} from '../services/cloudSyncClient';
import type { UserWatchlistCollection } from '../types/market';
import {
  PAPER_ACCOUNT_IDS,
  PAPER_ACCOUNT_META,
  formatPaperCurrency,
  normalizePaperAccountId,
  type PaperAccountId,
  type PaperAccountWallet,
  type SyncedOptionContractMeta,
} from '../services/trading/DualPaperAccounts';
import {
  evaluateMobilePositionLive,
  type MobilePositionLiveValuation,
} from '../services/trading/MobilePaperBrokerEngine';
import { APP_VERSION } from '../utils/appVersion';
import {
  LIVE_EXECUTION_COMING_SOON_BADGE,
  isLiveBrokerExecutionEnabled,
} from '../config/featureFlags';
import {
  MOBILE_FONT_PRESETS,
  getMobileFontPreset,
  type MobileFontId,
} from './mobileFontPresets';
import { useLicenseSnapshot } from '../services/licenseManager';
import { getLicenseTierMeta } from '../services/licensePolicy';
import type { MobileUpdateCheckResult } from './mobileAppUpdater';
import type { MobileSymbolEntry, WatchlistQuoteItem } from './mobileMarketFeed';
import {
  formatPendingOrderTypeLabel,
  type MobilePendingOrder,
} from './MobileOrderLinesOverlay';
import {
  formatIntegrityReasonLabel,
  isNativeCapacitorApp,
  openNativeExternalBrowser,
  type NativeDeviceIntegrityStatus,
} from './mobileNativeBridge';
import {
  fetchCloudPushStatus,
  type CloudPushStatusResult,
  type MobileTelemetrySnapshot,
} from './mobileTelemetry';
import {
  INDIAN_BROKERS_LIST,
  deleteCloudUserAccount,
  fetchUserBrokerConnections,
  getLegalUrls,
  type IndianBrokerId,
  type UserBrokerConnectionItem,
} from '../services/userBrokerClient';
import { MobileBrokerConnectModal } from './MobileBrokerConnectModal';
import { MobileBrokerHubModal } from './MobileBrokerHubModal';
import {
  isSimulationModeActive,
  setSimulationModeActive,
} from '../services/simulationFeedEngine';
import { UNIFIED_BROKER_CATALOG } from '../services/trading/brokerCatalog';
import { MobileCoinDcxLivePanel } from './MobileCoinDcxLivePanel';
import {
  fetchSecurityAuditLog,
  type CoinDcxLiveAccount,
  type CoinDcxLiveStatus,
  type CoinDcxMarketType,
  type SecurityAuditLogEntry,
} from '../services/coindcxLiveClient';

export type MobilePrimaryTab = 'watchlist' | 'chart' | 'options' | 'scanner' | 'trade' | 'menu';
export type MobileThemeMode = 'dark' | 'light' | 'midnight' | 'black' | 'nebula';

export interface MobilePalette {
  bg: string;
  surface: string;
  surfaceAlt: string;
  inputBg: string;
  border: string;
  borderStrong: string;
  text: string;
  textStrong: string;
  muted: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  green: string;
  red: string;
  legendBg: string;
  dangerText?: string;
  warningText?: string;
  infoIcon?: string;
}

export interface MobilePaperPosition {
  id: string;
  accountId?: PaperAccountId;
  currency?: 'USD' | 'INR';
  instrumentId: string;
  symbol: string;
  displayName?: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  lots?: number;
  lotSize?: number;
  marginUsed?: number;
  entryFee?: number;
  isMaker?: boolean;
  multiplier?: number;
  entryPrice: number;
  slPrice?: number | null;
  tpPrice?: number | null;
  openedAtMs: number;
  pricePrecision?: number;
  optionMeta?: SyncedOptionContractMeta;
}

export interface MobileClosedTrade {
  id: string;
  accountId?: PaperAccountId;
  currency?: 'USD' | 'INR';
  instrumentId?: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  lots?: number;
  lotSize?: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  grossPnl?: number;
  feesPaid?: number;
  reason?: 'CLOSE_MARKET' | 'EXPIRY' | 'SL' | 'TP';
  closedAtMs: number;
}

function formatCompactPrice(val: number, precision: number): string {
  if (!Number.isFinite(val)) return '—';
  return val.toFixed(Math.max(0, Math.min(8, precision)));
}

function formatMobileProviderBadge(s: MobileSymbolEntry): string {
  if (s.provider === 'EXNESS_API') return 'FOREX';
  if (s.provider === 'FYERS' || s.provider === 'NSE') return 'NSE';
  if (s.productType === 'FUTURES') return s.provider === 'COINDCX_FUTURES' ? 'COINDCX PERP' : 'PERP';
  return s.provider.replace('_SPOT', '').replace('_API', '');
}

function resolveSemanticColors(P: MobilePalette) {
  const isLight = P.bg.toUpperCase() === '#FFFFFF' || P.bg.toUpperCase() === '#F8FAFC';
  return {
    dangerText: P.dangerText ?? (isLight ? '#B91C1C' : '#FCA5A5'),
    warningText: P.warningText ?? (isLight ? '#B45309' : '#F59E0B'),
    infoIcon: P.infoIcon ?? (isLight ? '#0284C7' : '#38BDF8'),
  };
}

export type MobileWatchlistCategory = 'ALL' | 'FAV' | 'BINANCE' | 'COINDCX' | 'FOREX' | 'INDIAN' | 'METALS';
export type MobileWatchlistSegment =
  | 'ALL'
  | 'SPOT'
  | 'FUTURES'
  | 'OPTIONS'
  | 'STOCK'
  | 'INDEX'
  | 'FOREX'
  | 'METALS';
export type MobileWatchlistSort = 'default' | 'gainers' | 'losers';

const symbolSearchBlobCache = new WeakMap<MobileSymbolEntry, string>();
const NOOP_VOID = () => {};

function getSymbolSearchBlob(s: MobileSymbolEntry): string {
  let blob = symbolSearchBlobCache.get(s);
  if (blob === undefined) {
    const extra =
      s.productType === 'FUTURES'
        ? ' futures perp'
        : s.productType === 'SPOT'
          ? ' spot'
          : '';
    const alias = s.provider === 'EXNESS_API' ? ' swissquote' : '';
    blob = `${s.symbol} ${s.displayName} ${s.category} ${s.provider}${extra}${alias}`.toLowerCase();
    symbolSearchBlobCache.set(s, blob);
  }
  return blob;
}

export function filterAndSortWatchlistSymbols(
  symbols: readonly MobileSymbolEntry[],
  quotes: Record<string, WatchlistQuoteItem>,
  favSet: ReadonlySet<string>,
  category: MobileWatchlistCategory,
  query: string,
  sortBy: MobileWatchlistSort,
  segment: MobileWatchlistSegment = 'ALL',
): MobileSymbolEntry[] {
  const q = query.trim().toLowerCase();
  const filtered = symbols.filter((s) => {
    if (category === 'FAV' && !favSet.has(s.id)) return false;
    if (category === 'BINANCE' && !s.provider.startsWith('BINANCE')) return false;
    if (category === 'COINDCX' && !s.provider.startsWith('COINDCX')) return false;
    if (category === 'FOREX' && s.category !== 'FOREX' && s.category !== 'METALS') return false;
    if (category === 'INDIAN' && s.provider !== 'FYERS' && s.provider !== 'NSE') return false;
    if (category === 'METALS' && s.category !== 'METALS') return false;
    if (segment !== 'ALL') {
      const isOption = s.productType === 'OPTIONS';
      const isFut =
        !isOption &&
        (s.productType === 'FUTURES' ||
          s.provider === 'COINDCX_FUTURES' ||
          s.provider === 'BINANCE_FUTURES');
      const isSpot =
        !isOption &&
        (s.productType === 'SPOT' ||
          s.provider === 'COINDCX_SPOT' ||
          s.provider === 'BINANCE_SPOT');
      const symUp = s.symbol.toUpperCase();
      const isIndex =
        !isOption &&
        !isFut &&
        (symUp.includes('NIFTY') || symUp.includes('SENSEX') || symUp.includes('INDEX'));
      const isStock =
        (s.provider === 'FYERS' || s.provider === 'NSE') &&
        !isOption &&
        !isFut &&
        !isIndex;
      if (segment === 'OPTIONS' && !isOption) return false;
      if (segment === 'FUTURES' && !isFut) return false;
      if (segment === 'SPOT' && !isSpot) return false;
      if (segment === 'INDEX' && !isIndex) return false;
      if (segment === 'STOCK' && !isStock) return false;
      if (segment === 'FOREX' && s.category !== 'FOREX') return false;
      if (segment === 'METALS' && s.category !== 'METALS') return false;
    }
    if (!q) return true;
    return getSymbolSearchBlob(s).includes(q);
  });
  if (sortBy === 'default') return filtered;
  return [...filtered].sort((a, b) => {
    const rawA = quotes[a.id]?.changePct;
    const rawB = quotes[b.id]?.changePct;
    const hasA = typeof rawA === 'number' && Number.isFinite(rawA);
    const hasB = typeof rawB === 'number' && Number.isFinite(rawB);
    if (sortBy === 'gainers') {
      const pa = hasA ? rawA : Number.NEGATIVE_INFINITY;
      const pb = hasB ? rawB : Number.NEGATIVE_INFINITY;
      return pb - pa;
    }
    const pa = hasA ? rawA : Number.POSITIVE_INFINITY;
    const pb = hasB ? rawB : Number.POSITIVE_INFINITY;
    return pa - pb;
  });
}

/* ============================================================================
 * 1. WATCHLIST SCREEN (TradingView Mobile Signature Watchlist)
 * ============================================================================ */

/**
 * Concept 3 · Thumb-First Split Deck Watchlist Helper:
 * Intraday L–H range bar rendered strictly from live quote OHLC/changePct.
 */
const WatchlistDayRangeBar: React.FC<{
  quote: WatchlistQuoteItem | undefined;
  pct: number | null;
  isUp: boolean;
  P: MobilePalette;
}> = memo(({ quote, pct, isUp, P }) => {
  if (!quote) {
    return (
      <span
        aria-hidden="true"
        style={{
          display: 'inline-block',
          width: 66,
          height: 8,
          borderRadius: 99,
          backgroundColor: P.surfaceAlt,
          animation: 'ivWatchlistPulse 1.3s ease-in-out infinite',
        }}
      />
    );
  }

  const stroke = pct === null || Math.abs(pct) < 0.005 ? P.muted : isUp ? P.green : P.red;
  const px = quote.price;
  const hasRange =
    Number.isFinite(px) &&
    px > 0 &&
    typeof quote.high === 'number' &&
    typeof quote.low === 'number' &&
    Number.isFinite(quote.high) &&
    Number.isFinite(quote.low) &&
    quote.low > 0 &&
    quote.high > quote.low;
  const rawRatio = hasRange
    ? Math.max(0.04, Math.min(0.96, (px - quote.low!) / (quote.high! - quote.low!)))
    : pct === null || !Number.isFinite(pct)
      ? 0.5
      : Math.max(0.08, Math.min(0.92, 0.5 + (pct / 8)));
  const ratio = Number.isFinite(rawRatio) ? rawRatio : 0.5;
  const pctPos = Math.round(ratio * 100);

  return (
    <div
      data-testid="watchlist-sparkline"
      aria-hidden="true"
      style={{
        width: 72,
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
      }}
    >
      <div
        style={{
          position: 'relative',
          height: 4,
          borderRadius: 99,
          backgroundColor: P.surfaceAlt,
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: `${pctPos}%`,
            borderRadius: 99,
            backgroundColor: stroke,
            opacity: 0.65,
          }}
        />
        <span
          style={{
            position: 'absolute',
            left: `${pctPos}%`,
            top: '50%',
            width: 8,
            height: 8,
            borderRadius: 999,
            backgroundColor: P.textStrong,
            border: `2px solid ${stroke}`,
            transform: 'translate(-50%, -50%)',
          }}
        />
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 8.5,
          fontVariantNumeric: 'tabular-nums',
          color: P.muted,
          lineHeight: 1,
        }}
      >
        <span>L</span>
        <span style={{ fontWeight: 700, color: stroke }}>{pctPos}%</span>
        <span>H</span>
      </div>
    </div>
  );
});

function buildCloudFallbackSymbolEntry(rawId: string): MobileSymbolEntry {
  const clean = String(rawId || '').trim();
  const upper = clean.toUpperCase();
  const parts = clean.split(':');
  const sym = (parts[parts.length - 1] || clean).trim();
  let provider: MobileSymbolEntry['provider'] = 'FYERS';
  let productType: MobileSymbolEntry['productType'] = 'SPOT';
  let category: MobileSymbolEntry['category'] = 'INDIAN';

  if (upper.startsWith('COINDCX_FUTURES') || upper.includes('COINDCX') && upper.includes('FUT')) {
    provider = 'COINDCX_FUTURES';
    productType = 'FUTURES';
    category = 'CRYPTO';
  } else if (upper.startsWith('COINDCX_OPT:') || upper.startsWith('COINDCX_OPTIONS:')) {
    provider = 'COINDCX_FUTURES';
    productType = 'OPTIONS';
    category = 'CRYPTO';
  } else if (upper.startsWith('COINDCX')) {
    provider = 'COINDCX_SPOT';
    productType = 'SPOT';
    category = 'CRYPTO';
  } else if (upper.startsWith('BINANCE_FUTURES') || (upper.includes('BINANCE') && upper.includes('FUT'))) {
    provider = 'BINANCE_FUTURES';
    productType = 'FUTURES';
    category = 'CRYPTO';
  } else if (upper.startsWith('BINANCE')) {
    provider = 'BINANCE_SPOT';
    productType = 'SPOT';
    category = 'CRYPTO';
  } else if (upper.startsWith('DELTA:')) {
    provider = 'COINDCX_FUTURES';
    productType = upper.includes('OPT') ? 'OPTIONS' : 'FUTURES';
    category = 'CRYPTO';
  } else if (upper.startsWith('EXNESS') || upper.startsWith('MT5') || upper.startsWith('CTRADER') || upper.startsWith('FOREX')) {
    provider = 'EXNESS_API';
    productType = 'FOREX';
    category = /XAU|XAG|WTI|BRENT|OIL/.test(sym.toUpperCase()) ? 'METALS' : 'FOREX';
  } else if (upper.startsWith('SIM:')) {
    provider = 'SIMULATION';
    productType = 'SPOT';
    category = 'CRYPTO';
  } else if (upper.startsWith('NSE_OPT:') || upper.startsWith('BSE_OPT:')) {
    provider = 'NSE';
    productType = 'OPTIONS';
    category = 'INDIAN';
  }

  return {
    id: clean,
    symbol: sym,
    displayName: `${provider.replace('_SPOT', '').replace('_API', '')} · Synced`,
    provider,
    productType,
    category,
    pricePrecision: category === 'FOREX' ? 5 : 2,
    pipSize: category === 'FOREX' ? 0.0001 : 0.01,
  };
}

export const MobileWatchlistScreen: React.FC<{
  palette: MobilePalette;
  symbols: readonly MobileSymbolEntry[];
  activeInstrumentId: string;
  quotes: Record<string, WatchlistQuoteItem>;
  favorites: string[];
  watchlists?: readonly UserWatchlistCollection[];
  activeWatchlistId?: string;
  onSelectWatchlist?: (id: string) => void;
  onCreateWatchlist?: (name: string) => void;
  onRenameWatchlist?: (id: string, name: string) => void;
  onDeleteWatchlist?: (id: string) => void;
  connectedBrokerTabs?: ReadonlyArray<{ id: 'ALL' | 'BINANCE' | 'COINDCX' | 'FOREX' | 'FYERS'; label: string }>;
  noBrokerConnected?: boolean;
  simOnlyMode?: boolean;
  onOpenBrokerHub?: () => void;
  onEnterSimulation?: () => void;
  onToggleFavorite: (instrumentId: string) => void;
  onSelectSymbol: (instrumentId: string) => void;
  onRefreshQuotes: () => void;
  isRefreshing?: boolean;
}> = memo(({
  palette: P,
  symbols,
  activeInstrumentId,
  quotes,
  favorites,
  watchlists,
  activeWatchlistId = 'default',
  onSelectWatchlist,
  onCreateWatchlist,
  onRenameWatchlist,
  onDeleteWatchlist,
  connectedBrokerTabs,
  noBrokerConnected = false,
  simOnlyMode = false,
  onOpenBrokerHub,
  onEnterSimulation,
  onToggleFavorite,
  onSelectSymbol,
  onRefreshQuotes,
  isRefreshing = false,
}) => {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [category, setCategory] = useState<MobileWatchlistCategory>(() => {
    if (connectedBrokerTabs && connectedBrokerTabs.length > 0) {
      const firstReal = connectedBrokerTabs.find((t) => t.id !== 'ALL');
      if (firstReal) {
        return firstReal.id === 'FYERS' ? 'INDIAN' : firstReal.id;
      }
      return 'ALL';
    }
    return 'ALL';
  });
  const [segment, setSegment] = useState<MobileWatchlistSegment>('ALL');
  const [sortBy, setSortBy] = useState<MobileWatchlistSort>('default');
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [newListName, setNewListName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const sem = resolveSemanticColors(P);
  const isLightTheme = P.bg.toUpperCase() === '#FFFFFF' || P.bg.toUpperCase() === '#F8FAFC' || P.bg.toUpperCase() === '#F3F6FB';
  const prevSimOnlyRef = useRef<boolean>(Boolean(simOnlyMode));
  const savedCount = useMemo(() => {
    const active =
      watchlists?.find((w) => w.id === activeWatchlistId) ??
      watchlists?.find((w) => w.id === 'default') ??
      watchlists?.[0];
    return active ? active.symbols.length : favorites.length;
  }, [watchlists, activeWatchlistId, favorites.length]);

  // Build strict allowed category tabs when connectedBrokerTabs is passed (zero unconnected brokers!)
  const categoryTabs = useMemo<ReadonlyArray<{ id: MobileWatchlistCategory; label: string }>>(() => {
    if (simOnlyMode) {
      return [
        { id: 'FAV', label: `★ Saved (${savedCount})` },
        { id: 'ALL', label: `Simulation (${symbols.length})` },
      ];
    }
    if (connectedBrokerTabs !== undefined) {
      const tabs: Array<{ id: MobileWatchlistCategory; label: string }> = [
        { id: 'FAV', label: `★ Saved (${savedCount})` },
      ];
      for (const bt of connectedBrokerTabs) {
        if (bt.id === 'ALL') {
          tabs.push({ id: 'ALL', label: 'All Connected' });
        } else if (bt.id === 'FYERS') {
          tabs.push({ id: 'INDIAN', label: bt.label });
        } else {
          tabs.push({ id: bt.id, label: bt.label });
        }
      }
      return tabs;
    }
    return [
      { id: 'ALL', label: 'All' },
      { id: 'FAV', label: `★ Saved (${savedCount})` },
      { id: 'BINANCE', label: 'Binance' },
      { id: 'COINDCX', label: 'CoinDCX' },
      { id: 'FOREX', label: 'Forex' },
      { id: 'INDIAN', label: 'NSE' },
      { id: 'METALS', label: 'Metals & Oil' },
    ];
  }, [simOnlyMode, connectedBrokerTabs, savedCount, symbols.length]);

  useEffect(() => {
    const wasSim = prevSimOnlyRef.current;
    prevSimOnlyRef.current = Boolean(simOnlyMode);
    if (!wasSim && simOnlyMode) {
      setCategory('ALL');
      setSegment('ALL');
      return;
    }
    if (connectedBrokerTabs === undefined && !simOnlyMode) return;
    // Keep category === 'ALL' when noBrokerConnected so mobile-wl-no-broker-empty stays reachable on mount
    if (noBrokerConnected && category === 'ALL') return;
    if (!categoryTabs.some((t) => t.id === category)) {
      setCategory(noBrokerConnected ? 'ALL' : (categoryTabs[1]?.id ?? categoryTabs[0]?.id ?? 'FAV'));
      setSegment('ALL');
    }
  }, [connectedBrokerTabs, simOnlyMode, noBrokerConnected, categoryTabs, category]);

  const activeCollection = useMemo(() => {
    if (!watchlists || watchlists.length === 0) return null;
    return (
      watchlists.find((w) => w.id === activeWatchlistId) ??
      watchlists.find((w) => w.id === 'default') ??
      watchlists[0]
    );
  }, [watchlists, activeWatchlistId]);

  const effectiveFavIds = activeCollection ? activeCollection.symbols : favorites;
  const favSet = useMemo(() => {
    const s = new Set<string>();
    for (const id of effectiveFavIds) {
      s.add(id);
      s.add(normalizeInstrumentIdForSync(id));
    }
    return s;
  }, [effectiveFavIds]);

  // Include synthesized fallback entries for cloud-synced Desktop/Web symbols not in local mobile catalog
  const symbolsWithSavedFallbacks = useMemo<readonly MobileSymbolEntry[]>(() => {
    if (category !== 'FAV' || effectiveFavIds.length === 0) return symbols;
    const known = new Set<string>();
    for (const s of symbols) {
      known.add(s.id);
      known.add(normalizeInstrumentIdForSync(s.id));
    }
    const extras: MobileSymbolEntry[] = [];
    for (const favId of effectiveFavIds) {
      const norm = normalizeInstrumentIdForSync(favId);
      if (!known.has(favId) && !known.has(norm)) {
        known.add(favId);
        known.add(norm);
        extras.push(buildCloudFallbackSymbolEntry(favId));
      }
    }
    return extras.length > 0 ? [...symbols, ...extras] : symbols;
  }, [category, effectiveFavIds, symbols]);

  const showSegmentTabs =
    !noBrokerConnected &&
    !simOnlyMode &&
    (category === 'COINDCX' ||
      category === 'BINANCE' ||
      category === 'INDIAN' ||
      category === 'FOREX');

  const segmentCounts = useMemo(() => {
    let all = 0;
    let spot = 0;
    let futures = 0;
    let options = 0;
    let stock = 0;
    let index = 0;
    let forex = 0;
    let metals = 0;
    if (!showSegmentTabs) return { all, spot, futures, options, stock, index, forex, metals };
    for (const s of symbols) {
      if (category === 'COINDCX' && !s.provider.startsWith('COINDCX')) continue;
      if (category === 'BINANCE' && !s.provider.startsWith('BINANCE')) continue;
      if (category === 'INDIAN' && s.provider !== 'FYERS' && s.provider !== 'NSE') continue;
      if (category === 'FOREX' && s.category !== 'FOREX' && s.category !== 'METALS') continue;
      all += 1;
      const isOption = s.productType === 'OPTIONS';
      const isFut =
        !isOption &&
        (s.productType === 'FUTURES' ||
          s.provider === 'COINDCX_FUTURES' ||
          s.provider === 'BINANCE_FUTURES');
      const isSpot =
        !isOption &&
        (s.productType === 'SPOT' ||
          s.provider === 'COINDCX_SPOT' ||
          s.provider === 'BINANCE_SPOT');
      const symUp = s.symbol.toUpperCase();
      const isIndex =
        !isOption &&
        !isFut &&
        (symUp.includes('NIFTY') || symUp.includes('SENSEX') || symUp.includes('INDEX'));
      const isStock =
        (s.provider === 'FYERS' || s.provider === 'NSE') &&
        !isOption &&
        !isFut &&
        !isIndex;
      if (isOption) options += 1;
      if (isFut) futures += 1;
      if (isSpot) spot += 1;
      if (isIndex) index += 1;
      if (isStock) stock += 1;
      if (s.category === 'FOREX') forex += 1;
      if (s.category === 'METALS') metals += 1;
    }
    return { all, spot, futures, options, stock, index, forex, metals };
  }, [symbols, category, showSegmentTabs]);

  const segmentButtons = useMemo<ReadonlyArray<{ id: MobileWatchlistSegment; label: string; color: string }>>(() => {
    const cStock = isLightTheme ? '#0284C7' : '#38BDF8';
    const cIndex = isLightTheme ? '#047857' : '#10B981';
    const cFut = isLightTheme ? '#6D28D9' : '#A855F7';
    const cOpt = isLightTheme ? '#B45309' : '#F59E0B';
    const cSpot = isLightTheme ? '#0369A1' : '#0EA5E9';
    if (category === 'INDIAN') {
      return [
        { id: 'ALL', label: `All (${segmentCounts.all})`, color: P.accent },
        { id: 'STOCK', label: `Stocks (${segmentCounts.stock})`, color: cStock },
        { id: 'INDEX', label: `Indices (${segmentCounts.index})`, color: cIndex },
        { id: 'FUTURES', label: `Futures (${segmentCounts.futures})`, color: cFut },
        { id: 'OPTIONS', label: `Options (${segmentCounts.options})`, color: cOpt },
      ];
    }
    if (category === 'FOREX') {
      return [
        { id: 'ALL', label: `All (${segmentCounts.all})`, color: P.accent },
        { id: 'FOREX', label: `Forex (${segmentCounts.forex})`, color: cIndex },
        { id: 'METALS', label: `Metals (${segmentCounts.metals})`, color: cOpt },
      ];
    }
    return [
      { id: 'ALL', label: `All (${segmentCounts.all})`, color: P.accent },
      { id: 'SPOT', label: `Spot (${segmentCounts.spot})`, color: cSpot },
      { id: 'FUTURES', label: `Futures (${segmentCounts.futures})`, color: cFut },
      { id: 'OPTIONS', label: `Options (${segmentCounts.options})`, color: cOpt },
    ];
  }, [category, segmentCounts, P.accent, isLightTheme]);

  const filteredRows = useMemo(() => {
    if (category === 'FAV') {
      const q = deferredQuery.trim().toLowerCase();
      return symbolsWithSavedFallbacks.filter((s) => {
        if (!favSet.has(s.id) && !favSet.has(normalizeInstrumentIdForSync(s.id))) return false;
        if (!q) return true;
        return getSymbolSearchBlob(s).includes(q);
      });
    }
    return filterAndSortWatchlistSymbols(
      symbols,
      {},
      favSet,
      category,
      deferredQuery,
      'default',
      showSegmentTabs ? segment : 'ALL',
    );
  }, [symbols, symbolsWithSavedFallbacks, favSet, category, deferredQuery, segment, showSegmentTabs]);

  const rows = useMemo(() => {
    if (sortBy === 'default') return filteredRows;
    return filterAndSortWatchlistSymbols(filteredRows, quotes, favSet, 'ALL', '', sortBy);
  }, [filteredRows, sortBy, quotes, favSet]);

  const visibleRows = useMemo(() => rows.slice(0, visibleLimit), [rows, visibleLimit]);

  // Top Pinned Live Benchmarks Tape (strictly from connected symbols!)
  const pinnedBenchmarks = useMemo<MobileSymbolEntry[]>(() => {
    if (noBrokerConnected || symbols.length === 0) return [];
    const picked: MobileSymbolEntry[] = [];
    const seen = new Set<string>();
    const addIfMatch = (s: MobileSymbolEntry | undefined) => {
      if (!s || seen.has(s.id) || picked.length >= 4) return;
      seen.add(s.id);
      picked.push(s);
    };
    addIfMatch(symbols.find((s) => s.id === activeInstrumentId));
    for (const fid of effectiveFavIds) {
      addIfMatch(
        symbols.find((s) => s.id === fid || normalizeInstrumentIdForSync(s.id) === normalizeInstrumentIdForSync(fid)),
      );
    }
    for (const s of symbols) {
      addIfMatch(s);
    }
    return picked;
  }, [noBrokerConnected, symbols, activeInstrumentId, effectiveFavIds]);

  const isNoBrokerEmpty = noBrokerConnected && category !== 'FAV';

  return (
    <div
      data-testid="mobile-screen-watchlist"
      className="iv-tab-enter"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: P.bg,
        overflow: 'hidden',
      }}
    >
      <style>{'@keyframes ivWatchlistPulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 0.85; } }'}</style>

      {/* Top Pinned Live Benchmarks Ticker Tape (Concept 3) */}
      {pinnedBenchmarks.length > 0 && (
        <div
          data-testid="mobile-wl-pinned-tape"
          style={{
            display: 'flex',
            gap: 6,
            overflowX: 'auto',
            padding: '8px 12px 7px',
            paddingTop: 'calc(8px + env(safe-area-inset-top, 0px))',
            backgroundColor: P.surface,
            borderBottom: `1px solid ${P.border}`,
            flexShrink: 0,
          }}
        >
          {pinnedBenchmarks.map((b) => {
            const bq = quotes[b.id];
            const bpct = typeof bq?.changePct === 'number' && Number.isFinite(bq.changePct) ? bq.changePct : null;
            const bUp = bpct !== null ? bpct >= 0 : true;
            const bCol = bpct === null ? P.muted : bUp ? P.green : P.red;
            const bSel = b.id === activeInstrumentId;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => onSelectSymbol(b.id)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  padding: '5px 10px',
                  borderRadius: 10,
                  border: `1px solid ${bSel ? P.accent : P.border}`,
                  backgroundColor: bSel ? P.accentSoft : P.inputBg,
                  minWidth: 88,
                  flexShrink: 0,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 800,
                    color: P.muted,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    maxWidth: 82,
                  }}
                >
                  {b.symbol}
                </span>
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 800,
                    color: P.textStrong,
                    fontVariantNumeric: 'tabular-nums',
                    marginTop: 1,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {bq ? formatCompactPrice(bq.price, b.pricePrecision) : '—'}
                </span>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 800,
                    color: bCol,
                    fontVariantNumeric: 'tabular-nums',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {bpct !== null ? `${bpct >= 0 ? '+' : ''}${bpct.toFixed(2)}%` : b.category}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Multi-Watchlist Collection Bar (3-Platform Synced Switcher + CRUD) */}
      <div
        data-testid="mobile-wl-collection-bar"
        style={{
          padding: pinnedBenchmarks.length > 0 ? '7px 12px 6px' : '12px 12px 7px',
          paddingTop:
            pinnedBenchmarks.length > 0 ? '7px' : 'calc(12px + env(safe-area-inset-top, 0px))',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          flexShrink: 0,
          position: 'relative',
          zIndex: 4,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            {activeCollection ? (
              <button
                type="button"
                data-testid="mobile-wl-switcher-btn"
                onClick={() => setSwitcherOpen((o) => !o)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 10px',
                  borderRadius: 9,
                  border: `1px solid ${switcherOpen ? P.accent : P.borderStrong}`,
                  backgroundColor: switcherOpen ? P.accentSoft : P.inputBg,
                  color: P.textStrong,
                  fontSize: 13.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  maxWidth: 210,
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeCollection.name}
                </span>
                <span style={{ fontSize: 11, color: P.muted, fontWeight: 700 }}>
                  ({effectiveFavIds.length})
                </span>
                <ChevronDown size={13} color={P.muted} style={{ flexShrink: 0 }} />
              </button>
            ) : (
              <div style={{ fontSize: 16, fontWeight: 800, color: P.textStrong, letterSpacing: '-0.02em' }}>
                Watchlist
              </div>
            )}
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                fontSize: 9.5,
                fontWeight: 700,
                color: P.green,
                padding: '2px 6px',
                borderRadius: 999,
                backgroundColor: 'rgba(16, 185, 129, 0.14)',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              <Cloud size={10} />
              Synced
            </span>
          </div>
          <span style={{ fontSize: 10.5, color: P.muted, fontWeight: 700, whiteSpace: 'nowrap', flexShrink: 0 }}>
            {rows.length} Markets
          </span>
        </div>

        {/* Inline Multi-Watchlist Switcher Panel */}
        {switcherOpen && watchlists && (
          <div
            data-testid="mobile-wl-switcher-menu"
            style={{
              padding: 10,
              borderRadius: 12,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {watchlists.map((wl) => {
              const isAct = wl.id === activeCollection?.id;
              const isRenaming = renamingId === wl.id;
              return (
                <div
                  key={wl.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 8,
                    backgroundColor: isAct ? P.accentSoft : P.surface,
                    border: `1px solid ${isAct ? P.accent : P.border}`,
                  }}
                >
                  {isRenaming ? (
                    <>
                      <input
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        placeholder="Rename watchlist"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          backgroundColor: P.inputBg,
                          border: `1px solid ${P.accent}`,
                          borderRadius: 6,
                          padding: '4px 7px',
                          color: P.textStrong,
                          fontSize: 12,
                          outline: 'none',
                        }}
                      />
                      <button
                        type="button"
                        aria-label="Save watchlist name"
                        onClick={() => {
                          if (renameDraft.trim()) onRenameWatchlist?.(wl.id, renameDraft);
                          setRenamingId(null);
                        }}
                        style={{
                          width: 26,
                          height: 26,
                          borderRadius: 6,
                          border: 'none',
                          backgroundColor: P.accent,
                          color: '#FFFFFF',
                          display: 'grid',
                          placeItems: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <Check size={13} />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid={`mobile-wl-select-${wl.id}`}
                        onClick={() => {
                          onSelectWatchlist?.(wl.id);
                          setCategory('FAV');
                          setSwitcherOpen(false);
                        }}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          background: 'transparent',
                          border: 'none',
                          textAlign: 'left',
                          color: isAct ? P.accentText : P.textStrong,
                          fontSize: 12,
                          fontWeight: 800,
                          cursor: 'pointer',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {wl.name}{' '}
                        <span style={{ color: P.muted, fontWeight: 600 }}>({wl.symbols.length})</span>
                      </button>
                      {onRenameWatchlist && (
                        <button
                          type="button"
                          aria-label={`Rename ${wl.name}`}
                          onClick={() => {
                            setRenamingId(wl.id);
                            setRenameDraft(wl.name);
                          }}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: P.muted,
                            padding: 4,
                            cursor: 'pointer',
                            display: 'grid',
                            placeItems: 'center',
                          }}
                        >
                          <Pencil size={12} />
                        </button>
                      )}
                      {wl.id !== 'default' && onDeleteWatchlist && (
                        <button
                          type="button"
                          aria-label={`Delete ${wl.name}`}
                          data-testid={`mobile-wl-delete-${wl.id}`}
                          onClick={() => onDeleteWatchlist(wl.id)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: sem.dangerText,
                            padding: 4,
                            cursor: 'pointer',
                            display: 'grid',
                            placeItems: 'center',
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            {onCreateWatchlist && (
              <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                <input
                  type="text"
                  data-testid="mobile-wl-new-input"
                  value={newListName}
                  onChange={(e) => setNewListName(e.target.value)}
                  placeholder="New watchlist name (e.g. Scalp)..."
                  style={{
                    flex: 1,
                    minWidth: 0,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.borderStrong}`,
                    borderRadius: 7,
                    padding: '6px 9px',
                    color: P.textStrong,
                    fontSize: 12,
                    outline: 'none',
                  }}
                />
                <button
                  type="button"
                  data-testid="mobile-wl-create-btn"
                  onClick={() => {
                    if (!newListName.trim()) return;
                    onCreateWatchlist(newListName);
                    setNewListName('');
                    setCategory('FAV');
                    setSwitcherOpen(false);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '6px 10px',
                    borderRadius: 7,
                    border: 'none',
                    backgroundColor: P.accent,
                    color: '#FFFFFF',
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Plus size={13} />
                  Add
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Column Header */}
      {!isNoBrokerEmpty && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) 72px 76px',
            gap: 6,
            padding: '7px 12px',
            borderBottom: `1px solid ${P.border}`,
            fontSize: 9.5,
            fontWeight: 800,
            color: P.muted,
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            flexShrink: 0,
          }}
        >
          <span>Instrument ({rows.length})</span>
          <span style={{ textAlign: 'center' }}>Day Range</span>
          <span style={{ textAlign: 'right' }}>Last / Chg</span>
        </div>
      )}

      {/* Middle Scrollable Institutional Rows (Thumb-First Split Deck) */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
        {isNoBrokerEmpty ? (
          <div
            data-testid="mobile-wl-no-broker-empty"
            style={{
              padding: '44px 22px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: 12,
            }}
          >
            <div
              style={{
                width: 46,
                height: 46,
                borderRadius: 14,
                backgroundColor: 'rgba(41, 98, 255, 0.14)',
                color: P.accentText,
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Link2 size={22} />
            </div>
            <div style={{ fontSize: 15, fontWeight: 800, color: P.textStrong }}>
              No Broker Connected
            </div>
            <div style={{ fontSize: 12.5, color: P.muted, lineHeight: 1.5, maxWidth: 300 }}>
              Only symbols from your connected broker appear here. Connect CoinDCX, Binance, FYERS, MT5, or Exness — or preview synthetic instruments in Simulation Mode.
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
              {onOpenBrokerHub && (
                <button
                  type="button"
                  data-testid="mobile-wl-connect-broker-btn"
                  onClick={onOpenBrokerHub}
                  style={{
                    padding: '9px 16px',
                    borderRadius: 9,
                    border: 'none',
                    backgroundColor: P.accent,
                    color: '#FFFFFF',
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  Connect Broker
                </button>
              )}
              {onEnterSimulation && (
                <button
                  type="button"
                  data-testid="mobile-wl-sim-mode-btn"
                  onClick={onEnterSimulation}
                  style={{
                    padding: '9px 16px',
                    borderRadius: 9,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.textStrong,
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Try Simulation
                </button>
              )}
            </div>
          </div>
        ) : visibleRows.length === 0 ? (
          <div style={{ padding: 36, textAlign: 'center', color: P.muted, fontSize: 13 }}>
            {category === 'FAV'
              ? 'Tap the ★ star on any connected instrument to save it to this watchlist.'
              : 'No matching markets found.'}
          </div>
        ) : (
          <>
            {visibleRows.map((s) => {
              const q = quotes[s.id];
              const pct = typeof q?.changePct === 'number' && Number.isFinite(q.changePct) ? q.changePct : null;
              const isSelected = s.id === activeInstrumentId;
              const isFav = favSet.has(s.id) || favSet.has(normalizeInstrumentIdForSync(s.id));
              const isUp = pct !== null ? pct >= 0 : true;
              const strokeCol = pct === null ? P.muted : isUp ? P.green : P.red;
              const fillW = pct === null ? 0 : Math.min(100, Math.round(Math.abs(pct) * 18));
              return (
                <div
                  key={s.id}
                  data-testid={`mobile-wl-row-${s.id}`}
                  onClick={() => onSelectSymbol(s.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') onSelectSymbol(s.id);
                  }}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr) 72px 76px',
                    alignItems: 'center',
                    gap: 6,
                    padding: '10px 12px',
                    borderBottom: `1px solid ${P.border}`,
                    backgroundColor: isSelected ? P.accentSoft : 'transparent',
                    cursor: 'pointer',
                    position: 'relative',
                  }}
                >
                  {isSelected && (
                    <span
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        left: 0,
                        top: 7,
                        bottom: 7,
                        width: 3,
                        borderRadius: '0 3px 3px 0',
                        backgroundColor: P.accent,
                      }}
                    />
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                    <button
                      type="button"
                      aria-label={isFav ? `Remove ${s.symbol} from favorites` : `Save ${s.symbol} to favorites`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(s.id);
                      }}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 2,
                        color: isFav ? '#F59E0B' : P.muted,
                        cursor: 'pointer',
                        flexShrink: 0,
                        display: 'grid',
                        placeItems: 'center',
                      }}
                    >
                      <Star size={14} fill={isFav ? '#F59E0B' : 'none'} />
                    </button>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 800,
                          color: P.textStrong,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {s.symbol}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, marginTop: 1 }}>
                        <span
                          style={{
                            fontSize: 8.5,
                            fontWeight: 800,
                            padding: '1px 4px',
                            borderRadius: 4,
                            backgroundColor: P.surfaceAlt,
                            color: s.productType === 'FUTURES' ? sem.warningText : P.accentText,
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                          }}
                        >
                          {formatMobileProviderBadge(s)}
                        </span>
                        <span
                          style={{
                            fontSize: 10,
                            color: P.muted,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {s.displayName}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Intraday Day Range Bar (L ━━●━━ H) */}
                  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>
                    <WatchlistDayRangeBar quote={q} pct={pct} isUp={isUp} P={P} />
                  </div>

                  {/* Tabular Price + Strength-Fill Delta Pill */}
                  <div
                    style={{
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-end',
                      gap: 3,
                      flexShrink: 0,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: P.textStrong,
                        whiteSpace: 'nowrap',
                        lineHeight: 1.15,
                      }}
                    >
                      {q ? (
                        formatCompactPrice(q.price, s.pricePrecision)
                      ) : (
                        <span
                          data-testid={`watchlist-price-skeleton-${s.id}`}
                          aria-label="Loading quote"
                          style={{
                            display: 'inline-block',
                            width: 52,
                            height: 13,
                            borderRadius: 4,
                            backgroundColor: P.surfaceAlt,
                            animation: 'ivWatchlistPulse 1.3s ease-in-out infinite',
                          }}
                        />
                      )}
                    </div>
                    <span
                      style={{
                        position: 'relative',
                        display: 'inline-flex',
                        justifyContent: 'center',
                        minWidth: 56,
                        padding: '2px 6px',
                        borderRadius: 5,
                        overflow: 'hidden',
                        fontSize: pct === null ? 9 : 10,
                        fontWeight: 800,
                        whiteSpace: 'nowrap',
                        backgroundColor:
                          pct === null
                            ? P.surfaceAlt
                            : isUp
                              ? 'rgba(8, 153, 129, 0.16)'
                              : 'rgba(242, 54, 69, 0.16)',
                        color: strokeCol,
                      }}
                    >
                      {pct !== null && (
                        <span
                          aria-hidden="true"
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: 0,
                            bottom: 0,
                            width: `${fillW}%`,
                            backgroundColor: strokeCol,
                            opacity: 0.16,
                          }}
                        />
                      )}
                      <span style={{ position: 'relative' }}>
                        {pct !== null ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : s.category}
                      </span>
                    </span>
                  </div>
                </div>
              );
            })}
            {rows.length > visibleRows.length && (
              <div style={{ padding: '12px 14px', textAlign: 'center' }}>
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + 120)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.textStrong,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Load More ({rows.length - visibleRows.length} remaining)
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom Thumb-Zone Control Dock (Concept 3 — One-Handed Pro) */}
      <div
        data-testid="mobile-wl-thumb-dock"
        style={{
          padding: '8px 12px 9px',
          backgroundColor: P.surface,
          borderTop: `1px solid ${P.borderStrong}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          flexShrink: 0,
        }}
      >
        {/* Dynamic Broker-Specific Sub-Tabs (Spot / Futures / Options, etc.) */}
        {showSegmentTabs && (
          <div
            data-testid="mobile-wl-segment-bar"
            style={{ display: 'flex', gap: 5, alignItems: 'center', overflowX: 'auto' }}
          >
            {segmentButtons.map((seg) => {
              const active = segment === seg.id;
              return (
                <button
                  key={seg.id}
                  type="button"
                  data-testid={`mobile-wl-segment-${seg.id}`}
                  onClick={() => {
                    setSegment(seg.id);
                    setVisibleLimit(120);
                  }}
                  style={{
                    flex: '1 0 auto',
                    padding: '5px 8px',
                    borderRadius: 7,
                    border: `1px solid ${active ? seg.color : P.border}`,
                    backgroundColor: active ? `${seg.color}24` : P.inputBg,
                    color: active ? seg.color : P.muted,
                    fontSize: 10.5,
                    fontWeight: 800,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                  }}
                >
                  {seg.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Strict Connected-Broker / Saved Pills */}
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 1 }}>
          {categoryTabs.map((tab) => {
            const active = category === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`mobile-wl-cat-${tab.id}`}
                onClick={() => {
                  setCategory(tab.id);
                  setSegment('ALL');
                  setVisibleLimit(120);
                }}
                style={{
                  padding: '5px 11px',
                  borderRadius: 999,
                  border: `1px solid ${active ? P.accent : P.border}`,
                  backgroundColor: active ? P.accent : P.inputBg,
                  color: active ? '#FFFFFF' : P.text,
                  fontSize: 11,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  cursor: 'pointer',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Thumb Search + Sort + Refresh Row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 11,
              padding: '7px 10px',
            }}
          >
            <Search size={13.5} color={P.muted} style={{ flexShrink: 0 }} />
            <input
              type="text"
              data-testid="mobile-wl-search-input"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setVisibleLimit(120);
              }}
              placeholder={
                noBrokerConnected
                  ? 'Search saved watchlist...'
                  : 'Thumb search connected symbols...'
              }
              style={{
                flex: 1,
                minWidth: 0,
                background: 'transparent',
                border: 'none',
                outline: 'none',
                color: P.textStrong,
                fontSize: 12.5,
              }}
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery('')}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: 2,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="button"
            data-testid="mobile-wl-sort-btn"
            onClick={() =>
              setSortBy((prev) =>
                prev === 'default' ? 'gainers' : prev === 'gainers' ? 'losers' : 'default',
              )
            }
            style={{
              height: 34,
              padding: '0 10px',
              borderRadius: 10,
              border: `1px solid ${sortBy !== 'default' ? P.accent : P.borderStrong}`,
              backgroundColor: sortBy !== 'default' ? P.accentSoft : P.inputBg,
              color: sortBy !== 'default' ? P.accentText : P.text,
              fontSize: 11,
              fontWeight: 800,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {sortBy === 'gainers' ? 'Chg ▲' : sortBy === 'losers' ? 'Chg ▼' : 'Sort'}
          </button>
          <button
            type="button"
            data-testid="mobile-wl-refresh-btn"
            onClick={onRefreshQuotes}
            disabled={isRefreshing}
            aria-label="Refresh Quotes"
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.inputBg,
              color: isRefreshing ? P.accentText : P.text,
              display: 'grid',
              placeItems: 'center',
              cursor: isRefreshing ? 'wait' : 'pointer',
              flexShrink: 0,
            }}
          >
            <RefreshCw size={14} style={isRefreshing ? { opacity: 0.65 } : undefined} />
          </button>
        </div>
      </div>
    </div>
  );
});

/* ============================================================================
 * 2. MARKET SCANNER / EXPLORE SCREEN (Top Movers + Market Breadth)
 * ============================================================================ */
const LazyInstitutionalScannerPanels = lazy(() => import('./MobileInstitutionalScannerPanels'));
const LazyMobileMacroPanels = lazy(() => import('./MobileMacroPanels'));

export type MobileScannerTab = 'sector' | 'fii-dii' | 'delivery' | 'calendar' | 'cot' | 'movers';

export const MobileScannerScreen: React.FC<{
  palette: MobilePalette;
  symbols: readonly MobileSymbolEntry[];
  quotes: Record<string, WatchlistQuoteItem>;
  favorites: string[];
  serverUrl?: string;
  initialTab?: MobileScannerTab;
  onToggleFavorite: (instrumentId: string) => void;
  onSelectSymbol: (instrumentId: string) => void;
  onRefreshQuotes?: () => void;
  isRefreshing?: boolean;
}> = memo(({
  palette: P,
  symbols,
  quotes,
  favorites,
  serverUrl,
  initialTab,
  onToggleFavorite,
  onSelectSymbol,
  onRefreshQuotes,
  isRefreshing = false,
}) => {
  const [scannerTab, setScannerTab] = useState<MobileScannerTab>(initialTab ?? 'sector');
  const [instRefreshSignal, setInstRefreshSignal] = useState(0);
  const [filter, setFilter] = useState<'movers' | 'gainers' | 'losers' | 'forex'>('movers');
  const [visibleLimit, setVisibleLimit] = useState(60);
  const favSet = useMemo(() => new Set(favorites), [favorites]);

  useEffect(() => {
    if (initialTab) {
      setScannerTab(initialTab);
    }
  }, [initialTab]);

  const breadth = useMemo(() => {
    if (scannerTab !== 'movers') {
      return { adv: 0, dec: 0, hasData: false, advPct: 50 };
    }
    let adv = 0;
    let dec = 0;
    for (const s of symbols) {
      const pct = quotes[s.id]?.changePct;
      if (typeof pct === 'number' && Number.isFinite(pct)) {
        if (pct >= 0) adv += 1;
        else dec += 1;
      }
    }
    const count = adv + dec;
    return {
      adv,
      dec,
      hasData: count > 0,
      advPct: count > 0 ? Math.round((adv / count) * 100) : 50,
    };
  }, [scannerTab, symbols, quotes]);

  const ranked = useMemo(() => {
    if (scannerTab !== 'movers') return [];
    const pool =
      filter === 'forex'
        ? symbols.filter((s) => s.category === 'FOREX' || s.category === 'METALS')
        : symbols;
    // Exclude unquoted symbols when sorting momentum/gainers/losers so dead pairs never pollute top ranks
    const quotedOnly = pool.filter((s) => {
      const p = quotes[s.id]?.changePct;
      return typeof p === 'number' && Number.isFinite(p);
    });
    const list = quotedOnly.length > 0 ? quotedOnly : [...pool];
    return [...list].sort((a, b) => {
      const rawA = quotes[a.id]?.changePct;
      const rawB = quotes[b.id]?.changePct;
      const pa = typeof rawA === 'number' && Number.isFinite(rawA) ? rawA : null;
      const pb = typeof rawB === 'number' && Number.isFinite(rawB) ? rawB : null;
      if (pa === null && pb === null) return 0;
      if (pa === null) return 1;
      if (pb === null) return -1;
      if (filter === 'gainers') return pb - pa;
      if (filter === 'losers') return pa - pb;
      return Math.abs(pb) - Math.abs(pa);
    });
  }, [scannerTab, symbols, quotes, filter]);

  const visibleRanked = useMemo(() => ranked.slice(0, visibleLimit), [ranked, visibleLimit]);
  const hasLiveQuotes = breadth.hasData || Object.keys(quotes).length > 0;

  return (
    <div
      data-testid="mobile-screen-scanner"
      className="iv-tab-enter"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: P.bg,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          padding: '12px 14px',
          paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Flame size={18} color="#F59E0B" style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 17, fontWeight: 800, color: P.textStrong }}>Market Scanner</div>
              <div style={{ fontSize: 11, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {scannerTab === 'sector'
                  ? 'NSE Sector Rotation & India VIX Money Flow'
                  : scannerTab === 'fii-dii'
                    ? 'FII / DII Cash & Participant F&O OI Flow'
                    : scannerTab === 'delivery'
                      ? 'NSE EOD Delivery % Accumulation Scanner'
                      : scannerTab === 'calendar'
                        ? 'Global High-Impact Economic Calendar & Releases'
                        : scannerTab === 'cot'
                          ? 'Official CFTC Weekly Institutional COT Positioning'
                          : 'Real-time Volatility & Momentum Movers'}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                padding: '3px 8px',
                borderRadius: 999,
                backgroundColor:
                  scannerTab !== 'movers' || hasLiveQuotes ? 'rgba(16, 185, 129, 0.14)' : P.surfaceAlt,
                color: scannerTab !== 'movers' || hasLiveQuotes ? P.green : P.muted,
                whiteSpace: 'nowrap',
              }}
            >
              {scannerTab === 'calendar'
                ? 'MACRO LIVE'
                : scannerTab === 'cot'
                  ? 'CFTC COT'
                  : scannerTab !== 'movers'
                    ? 'NSE EDGE'
                    : hasLiveQuotes
                      ? 'LIVE'
                      : 'SYNCING'}
            </span>
            <button
              type="button"
              aria-label="Refresh Scanner"
              onClick={() => {
                if (scannerTab === 'movers') {
                  onRefreshQuotes?.();
                } else {
                  setInstRefreshSignal((n) => n + 1);
                }
              }}
              disabled={scannerTab === 'movers' && isRefreshing}
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </div>

        {/* Scrollable 6-Tab Institutional Scanner & Macro Switcher */}
        <div
          role="tablist"
          aria-label="Scanner sections"
          style={{
            display: 'flex',
            gap: 5,
            overflowX: 'auto',
            padding: 3,
            borderRadius: 10,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
          }}
        >
          {(
            [
              { id: 'sector', label: 'Sector' },
              { id: 'fii-dii', label: 'FII / DII' },
              { id: 'delivery', label: 'Delivery' },
              { id: 'calendar', label: 'Calendar' },
              { id: 'cot', label: 'COT' },
              { id: 'movers', label: 'Movers' },
            ] as const
          ).map((t) => {
            const active = scannerTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`scanner-tab-${t.id}`}
                onClick={() => setScannerTab(t.id)}
                style={{
                  flex: '1 0 auto',
                  minWidth: 64,
                  padding: '7px 8px',
                  borderRadius: 7,
                  border: active ? `1px solid ${P.accent}` : '1px solid transparent',
                  backgroundColor: active ? P.accentSoft : 'transparent',
                  color: active ? P.accentText : P.muted,
                  fontSize: 11.5,
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {scannerTab === 'movers' && (
          <>
            {/* Market Breadth Bar */}
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 700 }}>
                <span style={{ color: P.green }}>▲ Advancing: {breadth.adv}</span>
                <span style={{ color: P.muted }}>
                  {breadth.hasData ? `Breadth ${breadth.advPct}%` : 'Waiting for quotes'}
                </span>
                <span style={{ color: P.red }}>▼ Declining: {breadth.dec}</span>
              </div>
              <div
                style={{
                  height: 6,
                  borderRadius: 999,
                  backgroundColor: breadth.hasData ? 'rgba(242, 54, 69, 0.35)' : P.surfaceAlt,
                  overflow: 'hidden',
                }}
              >
                {breadth.hasData && (
                  <div
                    style={{
                      width: `${breadth.advPct}%`,
                      height: '100%',
                      backgroundColor: P.green,
                      transition: 'width 0.3s ease',
                    }}
                  />
                )}
              </div>
            </div>

            {/* Filter Chips (scrollable cleanly at 360px) */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
              {(
                [
                  { id: 'movers', label: 'Movers' },
                  { id: 'gainers', label: 'Gainers' },
                  { id: 'losers', label: 'Losers' },
                  { id: 'forex', label: 'FX & Gold' },
                ] as const
              ).map((f) => {
                const active = filter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setFilter(f.id);
                      setVisibleLimit(60);
                    }}
                    style={{
                      flex: 1,
                      minWidth: 74,
                      padding: '6px 8px',
                      borderRadius: 8,
                      border: `1px solid ${active ? P.accent : P.border}`,
                      backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                      color: active ? P.accentText : P.text,
                      fontSize: 11,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                    }}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Institutional & Macro Lazy Panels (Sector, FII/DII, Delivery, Economic Calendar, CFTC COT) */}
      {scannerTab === 'calendar' || scannerTab === 'cot' ? (
        <Suspense
          fallback={
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[0, 1, 2, 3].map((k) => (
                <div
                  key={k}
                  style={{
                    height: 76,
                    borderRadius: 12,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    opacity: 0.65,
                  }}
                />
              ))}
            </div>
          }
        >
          <LazyMobileMacroPanels
            mode={scannerTab}
            palette={P}
            serverUrl={serverUrl}
            symbols={symbols}
            onSelectSymbol={onSelectSymbol}
            refreshSignal={instRefreshSignal}
          />
        </Suspense>
      ) : scannerTab !== 'movers' ? (
        <Suspense
          fallback={
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[0, 1, 2, 3].map((k) => (
                <div
                  key={k}
                  style={{
                    height: 66,
                    borderRadius: 12,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    opacity: 0.65,
                  }}
                />
              ))}
            </div>
          }
        >
          <LazyInstitutionalScannerPanels
            mode={scannerTab}
            palette={P}
            serverUrl={serverUrl}
            symbols={symbols}
            favorites={favorites}
            onToggleFavorite={onToggleFavorite}
            onSelectSymbol={onSelectSymbol}
            refreshSignal={instRefreshSignal}
          />
        </Suspense>
      ) : (
        /* Movers Scanner Cards */
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {visibleRanked.map((s) => {
          const q = quotes[s.id];
          const pct = typeof q?.changePct === 'number' && Number.isFinite(q.changePct) ? q.changePct : null;
          const isUp = pct !== null ? pct >= 0 : true;
          const strength = pct !== null ? Math.min(100, Math.max(8, Math.round(Math.abs(pct) * 14))) : 8;
          const isFav = favSet.has(s.id);
          return (
            <div
              key={s.id}
              role="button"
              tabIndex={0}
              onClick={() => onSelectSymbol(s.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onSelectSymbol(s.id);
              }}
              style={{
                padding: '11px 12px',
                borderRadius: 12,
                backgroundColor: P.surface,
                border: `1px solid ${P.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9,
                      backgroundColor:
                        pct === null
                          ? P.surfaceAlt
                          : isUp
                            ? 'rgba(8, 153, 129, 0.14)'
                            : 'rgba(242, 54, 69, 0.14)',
                      color: pct === null ? P.muted : isUp ? P.green : P.red,
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {isUp ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 700,
                        color: P.textStrong,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {s.symbol}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: P.muted,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {s.displayName}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: P.textStrong }}>
                      {q ? formatCompactPrice(q.price, s.pricePrecision) : '—'}
                    </div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: pct === null ? P.muted : isUp ? P.green : P.red }}>
                      {pct !== null ? `${isUp ? '+' : ''}${pct.toFixed(2)}%` : '—'}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={isFav ? `Remove ${s.symbol} from favorites` : `Save ${s.symbol} to favorites`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite(s.id);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: isFav ? '#F59E0B' : P.muted,
                      padding: 4,
                      cursor: 'pointer',
                    }}
                  >
                    <Star size={15} fill={isFav ? '#F59E0B' : 'none'} />
                  </button>
                </div>
              </div>
              {/* Momentum Bar */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div
                  style={{
                    flex: 1,
                    height: 4,
                    borderRadius: 999,
                    backgroundColor: P.surfaceAlt,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${strength}%`,
                      height: '100%',
                      backgroundColor: pct === null ? P.borderStrong : isUp ? P.green : P.red,
                    }}
                  />
                </div>
                <span style={{ fontSize: 10, fontWeight: 600, color: P.muted, whiteSpace: 'nowrap' }}>
                  {pct === null ? 'No %' : Math.abs(pct) >= 3 ? 'High Momentum' : Math.abs(pct) >= 1 ? 'Active Trend' : 'Range'}
                </span>
              </div>
            </div>
          );
        })}
        {ranked.length > visibleRanked.length && (
          <div style={{ padding: '8px 0 4px', textAlign: 'center' }}>
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 60)}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.textStrong,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Show More ({ranked.length - visibleRanked.length} more)
            </button>
          </div>
        )}
          </div>
        </div>
      )}
    </div>
  );
});

/* ============================================================================
 * 3. TRADE & ALERTS SCREEN (4 Isolated Broker Paper Wallets + Positions + Alerts)
 * ============================================================================ */
export const MobileTradeAlertsScreen: React.FC<{
  palette: MobilePalette;
  activeSymbol: MobileSymbolEntry;
  livePrice: number | null;
  activePaperAccountId: PaperAccountId;
  onSelectPaperAccount: (accountId: PaperAccountId) => void;
  paperWallets: Record<PaperAccountId, PaperAccountWallet>;
  paperEquity: number;
  openUnrealizedPnl: number;
  positions: MobilePaperPosition[];
  pendingOrders?: MobilePendingOrder[];
  closedTrades: MobileClosedTrade[];
  quotes: Record<string, WatchlistQuoteItem>;
  nowMs?: number;
  onClosePosition: (pos: MobilePaperPosition) => void;
  onCancelPendingOrder?: (orderId: string) => void;
  onResetPaperAccount: (accountId: PaperAccountId) => void;
  onSetPaperAccountBalance?: (accountId: PaperAccountId, newBalance: number) => void;
  onOpenChartSymbol: (instrumentId: string) => void;
  alertsCount: number;
  renderAlertsBody: () => React.ReactNode;
  allowCoinDcxRealTrading?: boolean;
  visibleBrokerAccountIds?: readonly PaperAccountId[];
  isSignedIn?: boolean;
  coinDcxLiveStatus?: CoinDcxLiveStatus | null;
  coinDcxLiveAccount?: CoinDcxLiveAccount | null;
  coinDcxLiveLoading?: boolean;
  exitingCoinDcxPositionIds?: ReadonlySet<string>;
  cancellingCoinDcxOrderIds?: ReadonlySet<string>;
  updatingCoinDcxTpSlIds?: ReadonlySet<string>;
  deviceIntegrityBlocked?: boolean;
  deviceIntegrityReasons?: string[];
  onRefreshCoinDcxLive?: () => void;
  onOpenCoinDcxConnect?: () => void;
  onExitCoinDcxPosition?: (positionId: string) => void;
  onUpdateCoinDcxPositionTpSl?: (params: {
    positionId: string;
    pair: string;
    slPrice: number | null;
    tpPrice: number | null;
  }) => Promise<boolean> | void;
  onCancelCoinDcxOrder?: (orderId: string, marketType: CoinDcxMarketType) => void;
  onCoinDcxLiveVisibilityChange?: (visible: boolean) => void;
}> = memo(({
  palette: P,
  activeSymbol,
  livePrice,
  activePaperAccountId,
  onSelectPaperAccount,
  paperWallets,
  positions,
  pendingOrders = [],
  closedTrades,
  quotes,
  nowMs,
  onClosePosition,
  onCancelPendingOrder,
  onResetPaperAccount,
  onSetPaperAccountBalance,
  onOpenChartSymbol,
  alertsCount,
  renderAlertsBody,
  allowCoinDcxRealTrading = false,
  visibleBrokerAccountIds,
  isSignedIn = false,
  coinDcxLiveStatus = null,
  coinDcxLiveAccount = null,
  coinDcxLiveLoading = false,
  exitingCoinDcxPositionIds,
  cancellingCoinDcxOrderIds,
  updatingCoinDcxTpSlIds,
  deviceIntegrityBlocked = false,
  deviceIntegrityReasons = [],
  onRefreshCoinDcxLive,
  onOpenCoinDcxConnect,
  onExitCoinDcxPosition,
  onUpdateCoinDcxPositionTpSl,
  onCancelCoinDcxOrder,
  onCoinDcxLiveVisibilityChange,
}) => {
  const [subTab, setSubTab] = useState<'trade' | 'coindcx_live' | 'alerts'>('trade');
  const [blotterFilter, setBlotterFilter] = useState<'all' | 'positions' | 'orders' | 'history'>('all');
  const [confirmReset, setConfirmReset] = useState(false);
  const confirmResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [editingBalance, setEditingBalance] = useState(false);
  const [balanceDraft, setBalanceDraft] = useState('');
  const [localNowMs, setLocalNowMs] = useState<number>(() => Date.now());
  const effectiveNowMs = nowMs ?? localNowMs;

  useEffect(() => {
    setConfirmReset(false);
    if (confirmResetTimerRef.current !== null) {
      clearTimeout(confirmResetTimerRef.current);
      confirmResetTimerRef.current = null;
    }
  }, [activePaperAccountId]);

  useEffect(() => {
    if (!allowCoinDcxRealTrading && subTab === 'coindcx_live') {
      setSubTab('trade');
    }
  }, [allowCoinDcxRealTrading, subTab]);

  useEffect(() => {
    const isVisible = allowCoinDcxRealTrading && subTab === 'coindcx_live';
    onCoinDcxLiveVisibilityChange?.(isVisible);
    return () => {
      if (isVisible) onCoinDcxLiveVisibilityChange?.(false);
    };
  }, [allowCoinDcxRealTrading, subTab, onCoinDcxLiveVisibilityChange]);

  useEffect(() => {
    return () => {
      if (confirmResetTimerRef.current !== null) {
        clearTimeout(confirmResetTimerRef.current);
        confirmResetTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (nowMs !== undefined || subTab !== 'trade') return;
    const hasOpt = positions.some((p) => Boolean(p.optionMeta));
    if (!hasOpt) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setLocalNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [nowMs, subTab, positions]);

  const sem = resolveSemanticColors(P);
  const isLightTheme = P.bg.toUpperCase() === '#FFFFFF' || P.bg.toUpperCase() === '#F8FAFC' || P.bg.toUpperCase() === '#F3F6FB';
  const isPaperOnlyMode =
    visibleBrokerAccountIds !== undefined && visibleBrokerAccountIds.length === 0;
  const brokerTabsToShow: readonly PaperAccountId[] =
    visibleBrokerAccountIds !== undefined ? visibleBrokerAccountIds : PAPER_ACCOUNT_IDS;
  const [paperCurrencyTab, setPaperCurrencyTab] = useState<'USD' | 'INR'>(() =>
    PAPER_ACCOUNT_META[activePaperAccountId].currency,
  );
  useEffect(() => {
    if (brokerTabsToShow.length > 0 && !brokerTabsToShow.includes(activePaperAccountId)) {
      onSelectPaperAccount(brokerTabsToShow[0]);
    }
  }, [brokerTabsToShow, activePaperAccountId, onSelectPaperAccount]);
  const activeMeta = PAPER_ACCOUNT_META[activePaperAccountId];
  const activeWallet = paperWallets[activePaperAccountId];
  const currency: 'INR' | 'USD' = isPaperOnlyMode ? paperCurrencyTab : activeWallet.currency;
  const editFundsAccountId: PaperAccountId = isPaperOnlyMode
    ? (paperCurrencyTab === 'INR' ? 'nse_inr' : (activeWallet.currency === 'USD' ? activePaperAccountId : 'exness_usd'))
    : activePaperAccountId;
  const cardWalletBalance = isPaperOnlyMode
    ? (paperCurrencyTab === 'INR' ? paperWallets.nse_inr.balance : paperWallets[editFundsAccountId].balance)
    : activeWallet.balance;

  const accountPositions = useMemo(
    () =>
      isPaperOnlyMode
        ? positions
        : positions.filter(
            (p) =>
              normalizePaperAccountId(p.accountId, {
                instrumentId: p.instrumentId,
                symbol: p.symbol,
                currency: p.currency,
              }) === activePaperAccountId,
          ),
    [isPaperOnlyMode, positions, activePaperAccountId],
  );

  const cardPositions = useMemo(
    () =>
      isPaperOnlyMode
        ? positions.filter((p) => {
            const pid = normalizePaperAccountId(p.accountId, {
              instrumentId: p.instrumentId,
              symbol: p.symbol,
              currency: p.currency,
            });
            const posCurrency: 'INR' | 'USD' = p.currency ?? PAPER_ACCOUNT_META[pid].currency;
            return posCurrency === paperCurrencyTab;
          })
        : accountPositions,
    [isPaperOnlyMode, positions, paperCurrencyTab, accountPositions],
  );

  const accountPendingOrders = useMemo(
    () =>
      isPaperOnlyMode
        ? pendingOrders
        : pendingOrders.filter(
            (o) =>
              normalizePaperAccountId(o.accountId, {
                instrumentId: o.instrumentId,
                symbol: o.symbol,
                currency: o.currency,
              }) === activePaperAccountId,
          ),
    [isPaperOnlyMode, pendingOrders, activePaperAccountId],
  );

  const accountClosedTrades = useMemo(
    () =>
      isPaperOnlyMode
        ? closedTrades
        : closedTrades.filter(
            (t) =>
              normalizePaperAccountId(t.accountId, {
                instrumentId: t.instrumentId,
                symbol: t.symbol,
                currency: t.currency,
              }) === activePaperAccountId,
          ),
    [isPaperOnlyMode, closedTrades, activePaperAccountId],
  );

  const posCountByAccount = useMemo(() => {
    const counts: Record<PaperAccountId, number> = {
      nse_inr: 0,
      exness_usd: 0,
      coindcx_usd: 0,
      binance_usd: 0,
    };
    for (const p of positions) {
      const id = normalizePaperAccountId(p.accountId, {
        instrumentId: p.instrumentId,
        symbol: p.symbol,
        currency: p.currency,
      });
      counts[id] += 1;
    }
    for (const o of pendingOrders) {
      const id = normalizePaperAccountId(o.accountId, {
        instrumentId: o.instrumentId,
        symbol: o.symbol,
        currency: o.currency,
      });
      counts[id] += 1;
    }
    return counts;
  }, [positions, pendingOrders]);

  const evaluatedPositions = useMemo(() => {
    const map = new Map<string, MobilePositionLiveValuation>();
    if (subTab !== 'trade') return map;
    for (const pos of accountPositions) {
      map.set(
        pos.id,
        evaluateMobilePositionLive(pos, {
          activeSymbolId: activeSymbol.id,
          activeLivePrice: livePrice,
          quotes,
          nowMs: effectiveNowMs,
        }),
      );
    }
    return map;
  }, [subTab, accountPositions, activeSymbol.id, livePrice, quotes, effectiveNowMs]);

  const { accountUnrealizedPnl, accountEstFees } = useMemo(() => {
    let netSum = 0;
    let feesSum = 0;
    const cardIds = new Set(cardPositions.map((p) => p.id));
    for (const [id, val] of evaluatedPositions.entries()) {
      if (isPaperOnlyMode && !cardIds.has(id)) continue;
      if (Number.isFinite(val.netPnl)) netSum += val.netPnl;
      if (Number.isFinite(val.totalFees)) feesSum += val.totalFees;
    }
    return {
      accountUnrealizedPnl: Math.round(netSum * 100) / 100,
      accountEstFees: Math.round(feesSum * 100) / 100,
    };
  }, [evaluatedPositions, cardPositions, isPaperOnlyMode]);

  const usedMargin = useMemo(
    () =>
      cardPositions.reduce((acc, p) => {
        if (typeof p.marginUsed === 'number' && Number.isFinite(p.marginUsed) && p.marginUsed > 0) {
          return acc + p.marginUsed;
        }
        return acc + p.entryPrice * p.qty;
      }, 0),
    [cardPositions],
  );

  const totalEquity = cardWalletBalance + accountUnrealizedPnl;
  const availableMargin = Math.max(0, totalEquity - usedMargin);
  const usedMarginPct =
    totalEquity > 0 ? Math.min(100, Math.max(0, Math.round((usedMargin / totalEquity) * 100))) : 0;
  const metallicCardBg = isLightTheme
    ? 'linear-gradient(145deg, #0F172A 0%, #1E293B 62%, #1D4ED8 100%)'
    : `linear-gradient(145deg, ${P.surface} 0%, ${P.bg} 58%, ${P.accentSoft} 100%)`;

  return (
    <div
      data-testid="mobile-screen-trade"
      className="iv-tab-enter"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: P.bg,
        overflow: 'hidden',
      }}
    >
      {/* Header + Sub-tabs */}
      <div
        style={{
          padding: '12px 14px 10px',
          paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Briefcase size={18} color={P.accent} style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 17, fontWeight: 800, color: P.textStrong }}>Trade Desk</span>
                {!allowCoinDcxRealTrading && (
                  <span
                    data-testid="mobile-trade-live-soon-badge"
                    style={{
                      fontSize: 8.5,
                      fontWeight: 900,
                      padding: '2px 6px',
                      borderRadius: 999,
                      backgroundColor: 'rgba(245, 158, 11, 0.16)',
                      color: isLightTheme ? '#B45309' : '#F59E0B',
                      letterSpacing: '0.04em',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    LIVE SOON
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {isPaperOnlyMode
                  ? 'Paper Trading · Simulated Execution'
                  : 'Simulated Paper · Trading-Enabled Brokers'}
              </div>
            </div>
          </div>
          {subTab === 'trade' && (
            <button
              type="button"
              data-testid="mobile-paper-reset-btn"
              onClick={() => {
                if (!confirmReset) {
                  setConfirmReset(true);
                  if (confirmResetTimerRef.current !== null) {
                    clearTimeout(confirmResetTimerRef.current);
                  }
                  confirmResetTimerRef.current = setTimeout(() => {
                    confirmResetTimerRef.current = null;
                    setConfirmReset(false);
                  }, 3000);
                  return;
                }
                if (confirmResetTimerRef.current !== null) {
                  clearTimeout(confirmResetTimerRef.current);
                  confirmResetTimerRef.current = null;
                }
                setConfirmReset(false);
                onResetPaperAccount(activePaperAccountId);
              }}
              title={`Reset ${activeMeta.label} to ${formatPaperCurrency(activeMeta.defaultBalance, activeMeta.currency)}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 9px',
                borderRadius: 7,
                border: `1px solid ${confirmReset ? 'rgba(239,68,68,0.55)' : P.borderStrong}`,
                backgroundColor: confirmReset ? 'rgba(239,68,68,0.14)' : P.surfaceAlt,
                color: confirmReset ? sem.dangerText : P.text,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              <RotateCcw size={11} />
              {confirmReset ? 'Confirm Reset' : 'Reset'}
            </button>
          )}
        </div>

        {/* Sub-tab switcher: Paper | CoinDCX Live (direct builds) | Alerts */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: allowCoinDcxRealTrading ? '1fr 1fr 0.85fr' : '1fr 1fr',
            gap: 6,
          }}
        >
          <button
            type="button"
            data-testid="mobile-trade-subtab-paper"
            onClick={() => setSubTab('trade')}
            style={{
              padding: '7px 8px',
              borderRadius: 9,
              border: `1px solid ${subTab === 'trade' ? P.accent : P.border}`,
              backgroundColor: subTab === 'trade' ? P.accentSoft : P.surfaceAlt,
              color: subTab === 'trade' ? P.accentText : P.text,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            Paper ({positions.length + pendingOrders.length})
          </button>
          {allowCoinDcxRealTrading && (
            <button
              type="button"
              data-testid="mobile-trade-subtab-coindcx-live"
                onClick={() => {
                  setSubTab('coindcx_live');
                }}
              style={{
                padding: '7px 8px',
                borderRadius: 9,
                border: `1px solid ${subTab === 'coindcx_live' ? (isLightTheme ? '#B45309' : '#F59E0B') : P.border}`,
                backgroundColor: subTab === 'coindcx_live' ? 'rgba(245,158,11,0.16)' : P.surfaceAlt,
                color: subTab === 'coindcx_live' ? (isLightTheme ? '#B45309' : '#F59E0B') : P.text,
                fontSize: 11.5,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                whiteSpace: 'nowrap',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 99,
                  backgroundColor: coinDcxLiveStatus?.connected ? P.green : '#F59E0B',
                  flexShrink: 0,
                }}
              />
              <span>CoinDCX Live</span>
            </button>
          )}
          <button
            type="button"
            data-testid="mobile-trade-subtab-alerts"
            onClick={() => setSubTab('alerts')}
            style={{
              padding: '7px 8px',
              borderRadius: 9,
              border: `1px solid ${subTab === 'alerts' ? P.accent : P.border}`,
              backgroundColor: subTab === 'alerts' ? P.accentSoft : P.surfaceAlt,
              color: subTab === 'alerts' ? P.accentText : P.text,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              whiteSpace: 'nowrap',
            }}
          >
            <Bell size={13} />
            Alerts ({alertsCount})
          </button>
        </div>

        {/* Trading-Enabled Broker Switcher (hidden in Paper-Only mode; shows ONLY enabled brokers) */}
        {subTab === 'trade' && brokerTabsToShow.length > 0 && (
          <div
            data-testid="mobile-paper-account-switcher"
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${brokerTabsToShow.length}, minmax(0, 1fr))`,
              gap: 5,
            }}
          >
            {brokerTabsToShow.map((acctId) => {
              const meta = PAPER_ACCOUNT_META[acctId];
              const isSelected = activePaperAccountId === acctId;
              const cnt = posCountByAccount[acctId];
              return (
                <button
                  key={acctId}
                  type="button"
                  data-testid={`mobile-paper-acct-${acctId}`}
                  onClick={() => {
                    setConfirmReset(false);
                    setEditingBalance(false);
                    onSelectPaperAccount(acctId);
                  }}
                  style={{
                    padding: '6px 4px',
                    borderRadius: 8,
                    border: `1px solid ${isSelected ? meta.accent : P.borderStrong}`,
                    backgroundColor: isSelected ? meta.accentSoft : P.inputBg,
                    color: isSelected ? meta.accent : P.text,
                    fontSize: 10.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 3,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                  }}
                >
                  <span>{meta.shortLabel}</span>
                  {cnt > 0 && (
                    <span
                      style={{
                        fontSize: 9.5,
                        padding: '0 4px',
                        borderRadius: 99,
                        backgroundColor: isSelected ? meta.accent : P.surfaceAlt,
                        color: isSelected ? '#0B0F19' : P.textStrong,
                        fontWeight: 900,
                      }}
                    >
                      {cnt}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {subTab === 'alerts' ? (
          renderAlertsBody()
        ) : subTab === 'coindcx_live' && allowCoinDcxRealTrading ? (
          <MobileCoinDcxLivePanel
            palette={P}
            isSignedIn={isSignedIn}
            status={coinDcxLiveStatus}
            account={coinDcxLiveAccount}
            loading={coinDcxLiveLoading}
            exitingPositionIds={exitingCoinDcxPositionIds}
            cancellingOrderIds={cancellingCoinDcxOrderIds}
            updatingTpSlPositionIds={updatingCoinDcxTpSlIds}
            deviceIntegrityBlocked={deviceIntegrityBlocked}
            deviceIntegrityReasons={deviceIntegrityReasons}
            onRefresh={onRefreshCoinDcxLive || NOOP_VOID}
            onOpenConnectModal={onOpenCoinDcxConnect || NOOP_VOID}
            onExitPosition={onExitCoinDcxPosition || NOOP_VOID}
            onUpdatePositionTpSl={onUpdateCoinDcxPositionTpSl}
            onCancelOrder={onCancelCoinDcxOrder || NOOP_VOID}
          />
        ) : (
          <>
            {/* Concept 1 · Prism Metallic Portfolio Card */}
            <div
              data-testid="mobile-paper-equity-card"
              style={{
                padding: '14px 15px',
                borderRadius: 18,
                background: metallicCardBg,
                border: `1px solid ${P.borderStrong}`,
                color: '#F8FAFC',
                boxShadow: '0 14px 28px -12px rgba(0, 0, 0, 0.48)',
                display: 'flex',
                flexDirection: 'column',
                gap: 11,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  <span style={{ fontSize: 10, fontWeight: 800, color: '#94A3B8', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                    {isPaperOnlyMode ? 'Paper Trading Equity' : activeMeta.label}
                  </span>
                  <span style={{ fontSize: 9, fontWeight: 800, color: '#34D399', whiteSpace: 'nowrap' }}>
                    ● SIMULATED
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  {isPaperOnlyMode && (
                    <div
                      data-testid="mobile-paper-currency-toggle"
                      style={{
                        display: 'inline-flex',
                        padding: 2,
                        borderRadius: 999,
                        backgroundColor: 'rgba(15,23,42,0.55)',
                        border: '1px solid rgba(148,163,184,0.28)',
                      }}
                    >
                      {(['USD', 'INR'] as const).map((ccy) => {
                        const active = paperCurrencyTab === ccy;
                        return (
                          <button
                            key={ccy}
                            type="button"
                            data-testid={`mobile-paper-currency-${ccy}`}
                            onClick={() => setPaperCurrencyTab(ccy)}
                            style={{
                              padding: '1.5px 7px',
                              borderRadius: 999,
                              border: 'none',
                              backgroundColor: active ? '#2962FF' : 'transparent',
                              color: active ? '#FFFFFF' : '#CBD5E1',
                              fontSize: 9.5,
                              fontWeight: 800,
                              cursor: 'pointer',
                            }}
                          >
                            {ccy === 'INR' ? '₹' : '$'} {ccy}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {onSetPaperAccountBalance && !editingBalance && (
                    <button
                      type="button"
                      data-testid="mobile-paper-edit-funds-btn"
                      onClick={() => {
                        setBalanceDraft(String(Math.round(cardWalletBalance)));
                        setEditingBalance(true);
                      }}
                      style={{
                        padding: '2.5px 9px',
                        borderRadius: 999,
                        border: '1px solid rgba(148,163,184,0.34)',
                        backgroundColor: 'rgba(15,23,42,0.55)',
                        color: '#E2E8F0',
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      Edit Funds
                    </button>
                  )}
                </div>
              </div>

              {editingBalance && onSetPaperAccountBalance && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const v = Number(balanceDraft);
                    if (Number.isFinite(v) && v >= 100) {
                      onSetPaperAccountBalance(editFundsAccountId, v);
                    }
                    setEditingBalance(false);
                  }}
                  style={{ display: 'flex', gap: 6 }}
                >
                  <input
                    type="number"
                    min="100"
                    step="any"
                    value={balanceDraft}
                    onChange={(e) => setBalanceDraft(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '6px 8px',
                      borderRadius: 8,
                      border: '1px solid rgba(148,163,184,0.38)',
                      backgroundColor: 'rgba(10,14,23,0.75)',
                      color: '#F8FAFC',
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  />
                  <button
                    type="submit"
                    style={{
                      padding: '6px 12px',
                      borderRadius: 8,
                      border: 'none',
                      backgroundColor: P.accent,
                      color: '#FFFFFF',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Save
                  </button>
                </form>
              )}

              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontSize: 24, fontWeight: 900, color: '#FFFFFF', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.01em' }}>
                  {formatPaperCurrency(totalEquity, currency)}
                </div>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 800,
                    padding: '3px 9px',
                    borderRadius: 999,
                    backgroundColor: accountUnrealizedPnl >= 0 ? 'rgba(16,185,129,0.22)' : 'rgba(242,54,69,0.22)',
                    color: accountUnrealizedPnl >= 0 ? '#34D399' : '#FB7185',
                    fontVariantNumeric: 'tabular-nums',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {formatPaperCurrency(accountUnrealizedPnl, currency, true)}
                </span>
              </div>

              {/* Margin Usage Gauge Bar */}
              <div data-testid="mobile-paper-margin-bar" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div
                  style={{
                    height: 5,
                    borderRadius: 99,
                    backgroundColor: 'rgba(255,255,255,0.14)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${usedMarginPct}%`,
                      height: '100%',
                      borderRadius: 99,
                      background: 'linear-gradient(90deg, #38BDF8, #2962FF)',
                      transition: 'width 240ms ease',
                    }}
                  />
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 8,
                    fontSize: 10.5,
                    color: 'rgba(226,232,240,0.82)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <div>
                    Used Margin: <strong style={{ color: '#FFFFFF' }}>{formatPaperCurrency(usedMargin, currency)} ({usedMarginPct}%)</strong>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    Available: <strong style={{ color: '#FFFFFF' }}>{formatPaperCurrency(availableMargin, currency)}</strong>
                  </div>
                </div>
                {accountEstFees > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'rgba(226,232,240,0.72)', fontSize: 10 }}>
                    <span>Est. Broker Charges &amp; Taxes</span>
                    <strong data-testid="mobile-account-est-fees" style={{ color: '#FBBF24' }}>
                      -{formatPaperCurrency(accountEstFees, currency)}
                    </strong>
                  </div>
                )}
              </div>
            </div>

            {/* Blotter Filter Bar (defaults to 'all' so open positions & pending orders both stay visible) */}
            <div
              data-testid="mobile-paper-blotter-tabs"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: 4,
                padding: 3,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'positions', label: `Pos (${accountPositions.length})` },
                  { id: 'orders', label: `Ord (${accountPendingOrders.length})` },
                  { id: 'history', label: `Hist (${accountClosedTrades.length})` },
                ] as const
              ).map((tb) => {
                const active = blotterFilter === tb.id;
                return (
                  <button
                    key={tb.id}
                    type="button"
                    data-testid={`mobile-paper-blotter-${tb.id}`}
                    onClick={() => setBlotterFilter(tb.id)}
                    style={{
                      padding: '5px 4px',
                      borderRadius: 7,
                      border: 'none',
                      backgroundColor: active ? P.accent : 'transparent',
                      color: active ? '#FFFFFF' : P.muted,
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tb.label}
                  </button>
                );
              })}
            </div>

            {/* Pending Limit / Stop Orders */}
            {blotterFilter === 'orders' && accountPendingOrders.length === 0 && (
              <div
                data-testid="mobile-paper-orders-empty"
                style={{
                  padding: '24px 16px',
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px dashed ${P.borderStrong}`,
                  textAlign: 'center',
                  color: P.muted,
                  fontSize: 12,
                }}
              >
                No pending limit or stop orders.
              </div>
            )}
            {(blotterFilter === 'all' || blotterFilter === 'orders') && accountPendingOrders.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: P.muted, textTransform: 'uppercase' }}>
                  {isPaperOnlyMode ? 'Paper Trading' : activeMeta.label} · Pending Limit Orders ({accountPendingOrders.length})
                </div>
                {accountPendingOrders.map((ord) => (
                  <div
                    key={ord.id}
                    data-testid={`mobile-paper-pending-${ord.id}`}
                    style={{
                      padding: '10px 11px',
                      borderRadius: 10,
                      backgroundColor: P.surface,
                      border: `1px dashed ${ord.side === 'LONG' ? 'rgba(56,189,248,0.55)' : 'rgba(251,113,133,0.55)'}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenChartSymbol(ord.instrumentId)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                        minWidth: 0,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 13, color: P.textStrong }}>{ord.symbol}</strong>
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 4,
                            backgroundColor: ord.side === 'LONG' ? 'rgba(56,189,248,0.16)' : 'rgba(251,113,133,0.16)',
                            color: ord.side === 'LONG' ? sem.infoIcon : sem.dangerText,
                          }}
                        >
                          {formatPendingOrderTypeLabel(ord.orderType)} ·{' '}
                          {ord.lots && ord.lotSize && ord.lotSize > 1
                            ? `${ord.lots}L (${ord.qty})`
                            : ord.accountId === 'exness_usd'
                              ? `${ord.qty}L`
                              : ord.qty}
                        </span>
                        {ord.isAmo && (
                          <span
                            data-testid={`mobile-order-amo-badge-${ord.id}`}
                            style={{
                              fontSize: 9,
                              fontWeight: 800,
                              padding: '2px 5px',
                              borderRadius: 4,
                              backgroundColor: 'rgba(245, 158, 11, 0.18)',
                              color: '#FBBF24',
                              border: '1px solid rgba(245, 158, 11, 0.4)',
                            }}
                          >
                            AMO
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
                        Entry <b style={{ color: P.textStrong }}>{formatCompactPrice(ord.limitPrice, ord.pricePrecision)}</b>
                        {typeof ord.slPrice === 'number' && ord.slPrice > 0 && (
                          <> · <span style={{ color: P.red }}>SL {formatCompactPrice(ord.slPrice, ord.pricePrecision)}</span></>
                        )}
                        {typeof ord.tpPrice === 'number' && ord.tpPrice > 0 && (
                          <> · <span style={{ color: P.green }}>TP {formatCompactPrice(ord.tpPrice, ord.pricePrecision)}</span></>
                        )}
                      </div>
                    </button>
                    {onCancelPendingOrder && (
                      <button
                        type="button"
                        onClick={() => onCancelPendingOrder(ord.id)}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 6,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: sem.dangerText,
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Open Positions List */}
            {(blotterFilter === 'all' || blotterFilter === 'positions') && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: P.muted, textTransform: 'uppercase' }}>
                {isPaperOnlyMode ? 'Paper Trading' : activeMeta.label} · Open Positions ({accountPositions.length})
              </div>
              {accountPositions.length === 0 ? (
                <div
                  style={{
                    padding: 20,
                    borderRadius: 12,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    textAlign: 'center',
                    fontSize: 12,
                    color: P.muted,
                  }}
                >
                  {isPaperOnlyMode
                    ? 'No open paper positions yet. Orders placed from any chart or Option Chain route here.'
                    : `No open positions in ${activeMeta.label}. Orders placed on ${activeMeta.shortLabel} charts or Option Chain automatically route here.`}
                </div>
              ) : (
                accountPositions.map((pos) => {
                  const isCurrent = isSameInstrumentId(pos.instrumentId, activeSymbol.id);
                  const evalRes =
                    evaluatedPositions.get(pos.id) ??
                    evaluateMobilePositionLive(pos, {
                      activeSymbolId: activeSymbol.id,
                      activeLivePrice: livePrice,
                      quotes,
                      nowMs: effectiveNowMs,
                    });
                  const mark = evalRes.markPrice;
                  const pnl = evalRes.netPnl;
                  const posCcy: 'INR' | 'USD' = evalRes.accountCurrency;
                  const opt = evalRes.optionAnalytics;
                  const prec =
                    pos.pricePrecision ??
                    (isCurrent
                      ? activeSymbol.pricePrecision
                      : pos.instrumentId.startsWith('EXNESS')
                        ? 5
                        : 2);
                  return (
                    <div
                      key={pos.id}
                      data-testid={`mobile-paper-pos-${pos.id}`}
                      style={{
                        padding: '12px 12px',
                        borderRadius: 12,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.border}`,
                        borderLeft: `3px solid ${pos.side === 'LONG' ? P.green : P.red}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        boxShadow: '0 2px 10px rgba(0,0,0,0.16)',
                      }}
                    >
                      {/* Zone 1: Header (Symbol + Direction Badge | Net P&L + ROE%) */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => onOpenChartSymbol(pos.instrumentId)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            cursor: 'pointer',
                            minWidth: 0,
                          }}
                        >
                          <strong style={{ fontSize: 14, color: P.textStrong, textAlign: 'left', letterSpacing: '-0.01em' }}>
                            {pos.symbol}
                          </strong>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 800,
                              padding: '2.5px 7px',
                              borderRadius: 5,
                              backgroundColor:
                                pos.side === 'LONG' ? 'rgba(8,153,129,0.18)' : 'rgba(242,54,69,0.18)',
                              color: pos.side === 'LONG' ? P.green : P.red,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {pos.side === 'LONG' ? 'BUY' : 'SELL'} ·{' '}
                            {pos.lots && pos.lotSize && pos.lotSize > 1
                              ? `${pos.lots}L (${pos.qty})`
                              : evalRes.accountId === 'exness_usd'
                                ? `${pos.qty}L`
                                : pos.qty}
                          </span>
                        </button>
                        <div style={{ textAlign: 'right', flexShrink: 0 }}>
                          <strong
                            data-testid={`mobile-pos-net-pnl-${pos.id}`}
                            style={{
                              fontSize: 15,
                              fontWeight: 800,
                              color: pnl >= 0 ? P.green : P.red,
                              fontVariantNumeric: 'tabular-nums',
                              display: 'block',
                              lineHeight: 1.15,
                            }}
                          >
                            {formatPaperCurrency(pnl, posCcy, true)}
                          </strong>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              color: P.muted,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            Net ({evalRes.pnlPercent >= 0 ? '+' : ''}{evalRes.pnlPercent.toFixed(1)}%)
                          </span>
                        </div>
                      </div>

                      {/* Zone 2: Price Transition + Fees & Risk Pills + Exit CTA */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 11.5, color: P.muted }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: 1 }}>
                          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                            Avg <b style={{ color: P.textStrong }}>{formatCompactPrice(pos.entryPrice, prec)}</b> → Mark{' '}
                            <b style={{ color: P.textStrong }}>{formatCompactPrice(mark, prec)}</b>
                          </span>
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                            <span
                              data-testid={`mobile-pos-fees-${pos.id}`}
                              style={{
                                fontSize: 10,
                                color: P.muted,
                                fontVariantNumeric: 'tabular-nums',
                                padding: '2px 6px',
                                borderRadius: 5,
                                backgroundColor: P.inputBg,
                                border: `1px solid ${P.border}`,
                              }}
                            >
                              Gross {formatPaperCurrency(evalRes.grossPnl, posCcy, true)} · {evalRes.brokerLabel} Fees{' '}
                              <b style={{ color: sem.warningText }}>-{formatPaperCurrency(evalRes.totalFees, posCcy)}</b>
                            </span>
                            {pos.slPrice ? (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color: P.red,
                                  padding: '2px 6px',
                                  borderRadius: 5,
                                  backgroundColor: 'rgba(242,54,69,0.1)',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                SL {formatCompactPrice(pos.slPrice, prec)}
                              </span>
                            ) : null}
                            {pos.tpPrice ? (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color: P.green,
                                  padding: '2px 6px',
                                  borderRadius: 5,
                                  backgroundColor: 'rgba(8,153,129,0.1)',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                TP {formatCompactPrice(pos.tpPrice, prec)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onClosePosition(pos)}
                          style={{
                            minHeight: 34,
                            padding: '6px 14px',
                            borderRadius: 8,
                            border: `1px solid ${P.borderStrong}`,
                            backgroundColor: P.surfaceAlt,
                            color: P.textStrong,
                            fontSize: 12,
                            fontWeight: 800,
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          Exit
                        </button>
                      </div>

                      {/* Zone 3: Option Time Decay & Greeks Footer */}
                      {opt && (
                        <div
                          data-testid={`mobile-pos-theta-${pos.id}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 6,
                            padding: '6px 9px',
                            borderRadius: 8,
                            backgroundColor: P.inputBg,
                            border: `1px solid ${P.border}`,
                            fontSize: 10.5,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          <span style={{ color: opt.positionThetaPerDay >= 0 ? P.green : sem.warningText, fontWeight: 700 }}>
                            Θ {formatPaperCurrency(opt.positionThetaPerDay, posCcy, true)}/d
                          </span>
                          <span style={{ color: opt.thetaDecayPnl >= 0 ? P.green : P.red, fontWeight: 700 }}>
                            Time Decay: {formatPaperCurrency(opt.thetaDecayPnl, posCcy, true)}
                          </span>
                          <span style={{ color: P.muted, fontWeight: 600 }}>
                            Δ {opt.delta.toFixed(2)} · {opt.dteLabel}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            )}

            {/* Recent Closed Trades */}
            {blotterFilter === 'history' && accountClosedTrades.length === 0 && (
              <div
                data-testid="mobile-paper-history-empty"
                style={{
                  padding: '24px 16px',
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px dashed ${P.borderStrong}`,
                  textAlign: 'center',
                  color: P.muted,
                  fontSize: 12,
                }}
              >
                No closed paper trades yet.
              </div>
            )}
            {(blotterFilter === 'all' || blotterFilter === 'history') && accountClosedTrades.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: P.muted, textTransform: 'uppercase' }}>
                  Recent Closed Trades ({accountClosedTrades.length})
                </div>
                {accountClosedTrades.slice(0, 12).map((t) => {
                  const tradeAccId = normalizePaperAccountId(t.accountId, {
                    instrumentId: t.instrumentId,
                    symbol: t.symbol,
                    currency: t.currency,
                  });
                  const tradeCcy: 'INR' | 'USD' = t.currency ?? PAPER_ACCOUNT_META[tradeAccId].currency;
                  return (
                    <div
                      key={t.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px 10px',
                        borderRadius: 8,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.border}`,
                        fontSize: 11.5,
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                        <span>
                          <b style={{ color: P.textStrong }}>{t.symbol}</b> · {t.side === 'LONG' ? 'BUY' : 'SELL'}{' '}
                          {t.lots && t.lotSize && t.lotSize > 1 ? `${t.lots}L (${t.qty})` : t.qty}
                          {t.reason === 'EXPIRY' && (
                            <span
                              style={{
                                marginLeft: 5,
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: 'rgba(245,158,11,0.18)',
                                color: sem.warningText,
                              }}
                            >
                              EXPIRY
                            </span>
                          )}
                          {t.reason === 'SL' && (
                            <span
                              data-testid={`mobile-closed-reason-sl-${t.id}`}
                              style={{
                                marginLeft: 5,
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: 'rgba(239,68,68,0.18)',
                                color: P.red,
                              }}
                            >
                              SL
                            </span>
                          )}
                          {t.reason === 'TP' && (
                            <span
                              data-testid={`mobile-closed-reason-tp-${t.id}`}
                              style={{
                                marginLeft: 5,
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: 'rgba(16,185,129,0.18)',
                                color: P.green,
                              }}
                            >
                              TP
                            </span>
                          )}
                        </span>
                        {typeof t.feesPaid === 'number' && t.feesPaid > 0 && (
                          <span style={{ fontSize: 10, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
                            Fees {formatPaperCurrency(t.feesPaid, tradeCcy)}
                          </span>
                        )}
                      </div>
                      <span style={{ fontWeight: 700, color: t.pnl >= 0 ? P.green : P.red, fontVariantNumeric: 'tabular-nums' }}>
                        {formatPaperCurrency(t.pnl, tradeCcy, true)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
        </div>
      </div>
    </div>
  );
});

/* ============================================================================
 * 4. MENU / ACCOUNT & SETTINGS SCREEN (Profile, Theme, Sync, Native Controls)
 * ============================================================================ */
export const MobileMenuScreen: React.FC<{
  palette: MobilePalette;
  cloudState: CloudSyncState;
  theme: MobileThemeMode;
  onChangeTheme: (t: MobileThemeMode) => void;
  fontId?: MobileFontId;
  onChangeFont?: (font: MobileFontId) => void;
  showQuickTradeOverlay?: boolean;
  onToggleQuickTradeOverlay?: () => void;
  showBottomTradeBar?: boolean;
  onToggleBottomTradeBar?: () => void;
  showVolumeProfile?: boolean;
  onToggleVolumeProfile?: () => void;
  hapticsEnabled: boolean;
  onToggleHaptics: () => void;
  notificationsEnabled?: boolean;
  onRequestNotifications?: () => void;
  onTestAlertNotification?: () => void;
  telemetrySnapshot?: MobileTelemetrySnapshot;
  appUpdate?: MobileUpdateCheckResult | null;
  isCheckingUpdate?: boolean;
  onCheckForUpdates?: () => void;
  onInstallAppUpdate?: () => void;
  drawingsCount: number;
  indicatorsCount: number;
  alertsCount: number;
  favoritesCount: number;
  onSignOut: () => void;
  onSignOutAllDevices?: () => Promise<void> | void;
  onAccountDeleted?: () => void;
  onManualRetrySync?: () => void;
  allowCoinDcxRealTrading?: boolean;
  coinDcxLiveStatus?: CoinDcxLiveStatus | null;
  onOpenCoinDcxConnect?: () => void;
  activeSymbol?: string;
  activeProvider?: string;
  onSelectPaperTrading?: () => void;
  onOpenScannerTab?: (tab: MobileScannerTab) => void;
  biometricAvailable?: boolean;
  biometricAppLockEnabled?: boolean;
  onToggleBiometricAppLock?: () => void;
  biometricOrderLockEnabled?: boolean;
  onToggleBiometricOrderLock?: () => void;
  hardwareKeystoreActive?: boolean;
  screenPrivacyEnabled?: boolean;
  onToggleScreenPrivacy?: () => void;
  deviceIntegrity?: NativeDeviceIntegrityStatus | null;
  onSensitiveModalChange?: (open: boolean) => void;
  autoOpenBrokerHub?: boolean;
  onBrokerHubAutoOpened?: () => void;
  onOpenLicenseModal?: (hint?: import('../services/licensePolicy').LicenseModalHint | null) => void;
  onOpenLegal?: (tab: import('../services/legalCompliance').LegalDocTab) => void;
}> = memo(({
  palette: P,
  cloudState,
  theme,
  onChangeTheme,
  fontId = 'fintech',
  onChangeFont,
  hapticsEnabled,
  onToggleHaptics,
  notificationsEnabled = false,
  onRequestNotifications,
  onTestAlertNotification,
  telemetrySnapshot,
  appUpdate = null,
  isCheckingUpdate = false,
  onCheckForUpdates,
  onInstallAppUpdate,
  drawingsCount,
  indicatorsCount,
  alertsCount,
  favoritesCount,
  onSignOut,
  onSignOutAllDevices,
  onAccountDeleted,
  onManualRetrySync,
  allowCoinDcxRealTrading = false,
  coinDcxLiveStatus = null,
  onOpenCoinDcxConnect,
  activeSymbol,
  activeProvider,
  onSelectPaperTrading,
  onOpenScannerTab,
  biometricAvailable = false,
  biometricAppLockEnabled = false,
  onToggleBiometricAppLock,
  biometricOrderLockEnabled = true,
  onToggleBiometricOrderLock,
  hardwareKeystoreActive = false,
  screenPrivacyEnabled = true,
  onToggleScreenPrivacy,
  deviceIntegrity = null,
  onSensitiveModalChange,
  autoOpenBrokerHub = false,
  onBrokerHubAutoOpened,
  onOpenLicenseModal,
  onOpenLegal,
}) => {
  const licenseSnap = useLicenseSnapshot();
  const licenseTierMeta = getLicenseTierMeta(licenseSnap.effectiveTier);
  const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
  const [brokerConnections, setBrokerConnections] = useState<UserBrokerConnectionItem[]>([]);
  const [cloudPushStatus, setCloudPushStatus] = useState<CloudPushStatusResult | null>(null);
  const [brokersOpen, setBrokersOpen] = useState(false);
  const [brokerHubOpen, setBrokerHubOpen] = useState(false);
  const [selectedBrokerId, setSelectedBrokerId] = useState<IndianBrokerId | null>(null);
  const [memberCardFlipped, setMemberCardFlipped] = useState(false);
  const [openDeck, setOpenDeck] = useState<'brokers' | 'macro' | 'appearance' | 'security' | 'legal' | null>('brokers');
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);
  const [logoutAllBusy, setLogoutAllBusy] = useState(false);
  const logoutAllResetTimerRef = useRef<number | null>(null);
  const [auditLogOpen, setAuditLogOpen] = useState(false);
  const [auditLogLoading, setAuditLogLoading] = useState(false);
  const [auditLogError, setAuditLogError] = useState<string | null>(null);
  const [auditShowAll, setAuditShowAll] = useState(false);
  const [auditLogData, setAuditLogData] = useState<{
    events: SecurityAuditLogEntry[];
    chainValid: boolean;
    vaultIsolationMode?: 'dedicated_vmk' | 'legacy_jwt_fallback';
  } | null>(null);
  const auditReqSeqRef = useRef(0);
  const menuMountedRef = useRef(true);

  useEffect(() => {
    menuMountedRef.current = true;
    return () => {
      menuMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (autoOpenBrokerHub) {
      setBrokerHubOpen(true);
      onBrokerHubAutoOpened?.();
    }
  }, [autoOpenBrokerHub, onBrokerHubAutoOpened]);

  // Reset audit log state cleanly on sign-out or account switch (preventing cross-account leak)
  useEffect(() => {
    auditReqSeqRef.current += 1;
    setAuditLogData(null);
    setAuditLogError(null);
    setAuditLogOpen(false);
    setAuditShowAll(false);
    setAuditLogLoading(false);
  }, [cloudState.user?.id, Boolean(cloudState.token || cloudState.refreshToken)]);

  const loadSecurityAuditLog = async () => {
    if (!cloudState.token && !cloudState.refreshToken) return;
    const reqSeq = ++auditReqSeqRef.current;
    setAuditLogLoading(true);
    setAuditLogError(null);
    try {
      const cs = sharedCloudSyncClient.getState();
      const fresh = cs.token || cs.refreshToken ? await sharedCloudSyncClient.ensureFreshAccessToken() : null;
      const tok = fresh || (!cs.token && !cs.refreshToken ? cloudState.token : null);
      if (!menuMountedRef.current || auditReqSeqRef.current !== reqSeq) return;
      if (!tok) {
        setAuditLogData(null);
        setAuditLogError('Cloud session expired. Sign in again to verify audit log.');
        return;
      }
      const res = await fetchSecurityAuditLog(workerUrl, tok, 25);
      if (!menuMountedRef.current || auditReqSeqRef.current !== reqSeq) return;
      if (res.ok) {
        setAuditLogData({
          events: res.events,
          chainValid: res.chainValid,
          vaultIsolationMode: res.vaultIsolationMode,
        });
        setAuditLogError(null);
      } else {
        setAuditLogData(null);
        setAuditLogError(res.error || 'Could not verify audit log right now.');
      }
    } finally {
      if (menuMountedRef.current && auditReqSeqRef.current === reqSeq) {
        setAuditLogLoading(false);
      }
    }
  };

  useEffect(() => {
    onSensitiveModalChange?.(Boolean(selectedBrokerId || brokerHubOpen || deleteModalOpen || auditLogOpen));
    return () => {
      onSensitiveModalChange?.(false);
    };
  }, [selectedBrokerId, brokerHubOpen, deleteModalOpen, auditLogOpen, onSensitiveModalChange]);
  const legalUrls = useMemo(() => getLegalUrls(workerUrl), [workerUrl]);

  useEffect(() => {
    return () => {
      if (logoutAllResetTimerRef.current !== null) {
        window.clearTimeout(logoutAllResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!cloudState.token && !cloudState.refreshToken) {
      setBrokerConnections([]);
      setCloudPushStatus(null);
      return;
    }
    let active = true;
    const resolveToken = async (): Promise<string | null> => {
      const fresh = await sharedCloudSyncClient.ensureFreshAccessToken();
      // Support unit tests that pass a mock cloudState.token directly without adopting into sharedCloudSyncClient
      if (fresh) return fresh;
      return !sharedCloudSyncClient.getState().token && cloudState.token ? cloudState.token : null;
    };
    void resolveToken().then((tok) => {
      if (!active || !tok) return;
      void fetchUserBrokerConnections(workerUrl, tok).then((list) => {
        if (active) setBrokerConnections(list);
      });
    });
    const fetchPush = () => {
      void resolveToken().then((tok) => {
        if (!active || !tok) return;
        void fetchCloudPushStatus({ serverUrl: workerUrl, authToken: tok }).then((status) => {
          if (active) setCloudPushStatus(status);
        });
      });
    };
    fetchPush();
    // Re-check once after 1.5s when notifications permission was just enabled so newly registered FCM token shows up
    const timer = notificationsEnabled ? window.setTimeout(fetchPush, 1_500) : null;
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [workerUrl, cloudState.token, cloudState.refreshToken, notificationsEnabled]);

  const handleConfirmDeleteAccount = async () => {
    if ((!cloudState.token && !cloudState.refreshToken) || deleteBusy) return;
    if (deleteConfirmInput.trim().toUpperCase() !== 'DELETE') {
      setDeleteError('Type DELETE in capital letters to confirm.');
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    const freshToken =
      (await sharedCloudSyncClient.ensureFreshAccessToken()) ||
      (!sharedCloudSyncClient.getState().token ? cloudState.token : null);
    if (!freshToken) {
      setDeleteBusy(false);
      setDeleteError('Session expired. Please sign in again to delete your account.');
      return;
    }
    const res = await deleteCloudUserAccount(workerUrl, freshToken, 'DELETE');
    setDeleteBusy(false);
    if (!res.ok) {
      setDeleteError(res.error || 'Could not delete account. Please try again.');
      return;
    }
    setDeleteModalOpen(false);
    setDeleteConfirmInput('');
    if (onAccountDeleted) {
      onAccountDeleted();
    } else {
      onSignOut();
    }
  };

  const initials = (cloudState.user?.displayName || cloudState.user?.email || 'IV')
    .slice(0, 2)
    .toUpperCase();
  const sem = resolveSemanticColors(P);
  const hasSyncErr = Boolean(cloudState.lastSyncError);
  const linkedBrokerCount = brokerConnections.filter((b) => b.connected).length;
  const appVersionLabel = telemetrySnapshot?.diagnostics?.versionName || APP_VERSION;
  const walletGradientMap: Record<MobileThemeMode, string> = {
    dark: 'linear-gradient(135deg, #0F172A 0%, #1E293B 48%, #0C4A6E 100%)',
    midnight: 'linear-gradient(135deg, #1E1B4B 0%, #312E81 55%, #0F172A 100%)',
    black: 'linear-gradient(135deg, #09090B 0%, #18181B 50%, #0C4A6E 100%)',
    nebula: 'linear-gradient(135deg, #3B0764 0%, #581C87 48%, #831843 100%)',
    light: 'linear-gradient(135deg, #0F172A 0%, #1D4ED8 60%, #0284C7 100%)',
  };
  const themeRingOptions: ReadonlyArray<{
    id: MobileThemeMode;
    label: string;
    swatch: string;
  }> = [
    { id: 'dark', label: 'Dark Pro', swatch: 'linear-gradient(135deg, #0B1220, #1E3A8A)' },
    { id: 'midnight', label: 'Midnight', swatch: 'linear-gradient(135deg, #0F172A, #312E81)' },
    { id: 'black', label: 'Black', swatch: 'linear-gradient(135deg, #000000, #18181B)' },
    { id: 'nebula', label: 'Nebula', swatch: 'linear-gradient(135deg, #1E1033, #8B5CF6, #EC4899)' },
    { id: 'light', label: 'Light', swatch: 'linear-gradient(135deg, #FFFFFF, #DBEAFE)' },
  ];
  const activeThemeMeta = themeRingOptions.find((t) => t.id === theme) || themeRingOptions[0];
  const activeFontPreset = getMobileFontPreset(fontId);
  const hasFirebaseBuild = Boolean(telemetrySnapshot?.diagnostics?.hasFirebaseConfig);
  const hasCloudFcm = Boolean(cloudPushStatus?.fcmConfigured);
  const hasRegisteredDevice = (cloudPushStatus?.registeredDevices ?? 0) > 0;
  const isFcmFullyActive = notificationsEnabled && hasFirebaseBuild && hasCloudFcm && hasRegisteredDevice;
  const securityBorderColor =
    deviceIntegrity?.riskLevel === 'blocked'
      ? 'rgba(239, 68, 68, 0.55)'
      : deviceIntegrity?.riskLevel === 'warn'
        ? 'rgba(245, 158, 11, 0.5)'
        : openDeck === 'security'
          ? P.accent
          : P.border;
  const deckHeaderBtnStyle: React.CSSProperties = {
    width: '100%',
    padding: '12px',
    background: 'transparent',
    border: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    textAlign: 'left',
    cursor: 'pointer',
  };
  const renderDeckCollapse = (isOpen: boolean, content: React.ReactNode) => (
    <div
      style={{
        display: 'grid',
        gridTemplateRows: isOpen ? '1fr' : '0fr',
        opacity: isOpen ? 1 : 0,
        pointerEvents: isOpen ? 'auto' : 'none',
        transition: 'grid-template-rows 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease',
      }}
    >
      <div style={{ overflow: 'hidden', minHeight: 0 }}>
        {content}
      </div>
    </div>
  );
  const brokersDeckSubtitle = [
    linkedBrokerCount > 0 ? `${linkedBrokerCount}/${INDIAN_BROKERS_LIST.length} NSE Live` : `${UNIFIED_BROKER_CATALOG.length} Brokers + Paper`,
    allowCoinDcxRealTrading && coinDcxLiveStatus?.connected ? 'CoinDCX LIVE' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const securityDeckSubtitle =
    deviceIntegrity?.riskLevel === 'blocked'
      ? 'Integrity Blocked · Action Needed'
      : deviceIntegrity?.riskLevel === 'warn'
        ? 'Runtime Warning · Review Vault'
        : hardwareKeystoreActive
          ? 'Keystore Vault · Verified'
          : 'Encrypted Session · Audit Ready';

  return (
    <>
    <div
      data-testid="mobile-screen-menu"
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        WebkitOverflowScrolling: 'touch',
        backgroundColor: P.bg,
        padding: 14,
        paddingTop: 'calc(14px + env(safe-area-inset-top, 0px))',
        paddingBottom: 28,
      }}
    >
      <div className="iv-tab-enter" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* 1. Prism Tap-to-Flip Metallic Member Wallet Card */}
        <div
          data-testid="mobile-menu-member-card"
          style={{
            position: 'relative',
            borderRadius: 22,
            background: walletGradientMap[theme] || walletGradientMap.dark,
            border: '1px solid rgba(255, 255, 255, 0.18)',
            boxShadow: '0 14px 30px rgba(0, 0, 0, 0.3)',
            padding: 16,
            color: '#FFFFFF',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            flexShrink: 0,
          }}
        >
          {/* Ambient spatial light orb */}
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              right: -30,
              top: -30,
              width: 126,
              height: 126,
              borderRadius: 999,
              background: 'radial-gradient(circle, rgba(255,255,255,0.16) 0%, rgba(255,255,255,0) 70%)',
              pointerEvents: 'none',
            }}
          />

          {/* Top Card Header Row */}
          <div
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 900,
                  letterSpacing: '0.12em',
                  color: 'rgba(255, 255, 255, 0.85)',
                  whiteSpace: 'nowrap',
                }}
              >
                TRADINGICEBERG
              </span>
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 800,
                  padding: '2px 6px',
                  borderRadius: 999,
                  backgroundColor: 'rgba(255, 255, 255, 0.14)',
                  color: 'rgba(255, 255, 255, 0.92)',
                  flexShrink: 0,
                }}
              >
                v{appVersionLabel}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <span
                data-testid="mobile-autosync-status"
                style={{
                  padding: '3px 8px',
                  borderRadius: 999,
                  border: hasSyncErr
                    ? '1px solid rgba(252, 165, 165, 0.55)'
                    : '1px solid rgba(110, 231, 183, 0.45)',
                  backgroundColor: hasSyncErr ? 'rgba(239, 68, 68, 0.25)' : 'rgba(16, 185, 129, 0.2)',
                  color: hasSyncErr ? '#FECACA' : '#A7F3D0',
                  fontSize: 9.5,
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  whiteSpace: 'nowrap',
                }}
              >
                <CheckCircle2 size={10} />
                {cloudState.syncing ? 'Syncing' : hasSyncErr ? 'Sync Error' : 'Auto-Sync ON'}
              </span>
              <span
                data-testid="mobile-menu-license-tier-badge"
                style={{
                  fontSize: 9.5,
                  fontWeight: 900,
                  padding: '3px 8px',
                  borderRadius: 999,
                  backgroundColor: 'rgba(245, 158, 11, 0.26)',
                  border: '1px solid rgba(253, 230, 138, 0.48)',
                  color: '#FDE68A',
                  letterSpacing: '0.04em',
                  whiteSpace: 'nowrap',
                }}
              >
                {licenseTierMeta.shortLabel}
              </span>
            </div>
          </div>

          {/* Interactive Tap-to-Flip Center Body */}
          <div
            role="button"
            tabIndex={0}
            data-testid="mobile-menu-member-card-flip"
            aria-label={memberCardFlipped ? 'Show profile summary' : 'Show cloud sync telemetry'}
            onClick={() => setMemberCardFlipped((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setMemberCardFlipped((v) => !v);
              }
            }}
            style={{
              position: 'relative',
              cursor: 'pointer',
              outline: 'none',
            }}
          >
            {!memberCardFlipped ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '4px 0' }}>
                <div
                  style={{
                    width: 48,
                    height: 48,
                    borderRadius: 15,
                    backgroundColor: 'rgba(255, 255, 255, 0.16)',
                    border: '1px solid rgba(255, 255, 255, 0.3)',
                    color: '#FFFFFF',
                    fontWeight: 900,
                    fontSize: 17,
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  {initials}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 16,
                      fontWeight: 900,
                      color: '#FFFFFF',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {cloudState.user?.displayName || 'TradingIceberg Trader'}
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'rgba(255, 255, 255, 0.78)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      marginTop: 2,
                    }}
                  >
                    {cloudState.user?.email || 'Cloud Account Ready'}
                  </div>
                </div>
                {hasSyncErr && onManualRetrySync ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onManualRetrySync();
                    }}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 8,
                      border: '1px solid rgba(252, 165, 165, 0.6)',
                      backgroundColor: 'rgba(239, 68, 68, 0.28)',
                      color: '#FEE2E2',
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    Retry
                  </button>
                ) : null}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 10, fontWeight: 900, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.84)' }}>
                    CLOUD SYNC TELEMETRY
                  </span>
                  <span style={{ fontSize: 10, fontWeight: 700, color: hasSyncErr ? '#FECACA' : '#6EE7B7' }}>
                    {cloudState.lastSyncedAtMs
                      ? `Synced ${new Date(cloudState.lastSyncedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                      : 'Cloud Ready'}
                  </span>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    gap: 6,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {[
                    { val: drawingsCount, label: 'Drawings' },
                    { val: indicatorsCount, label: 'Indicators' },
                    { val: alertsCount, label: 'Alerts' },
                    { val: favoritesCount, label: 'Watch ★' },
                  ].map((item) => (
                    <div
                      key={item.label}
                      style={{
                        padding: '7px 10px',
                        borderRadius: 11,
                        backgroundColor: 'rgba(255, 255, 255, 0.12)',
                        border: '1px solid rgba(255, 255, 255, 0.14)',
                        fontSize: 11.5,
                        color: 'rgba(255, 255, 255, 0.92)',
                      }}
                    >
                      <strong style={{ fontWeight: 900, marginRight: 4 }}>{item.val}</strong>
                      <span style={{ opacity: 0.85 }}>{item.label}</span>
                    </div>
                  ))}
                </div>
                {hasSyncErr && onManualRetrySync && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onManualRetrySync();
                    }}
                    style={{
                      alignSelf: 'flex-start',
                      padding: '4px 10px',
                      borderRadius: 8,
                      border: '1px solid rgba(252, 165, 165, 0.6)',
                      backgroundColor: 'rgba(239, 68, 68, 0.28)',
                      color: '#FEE2E2',
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    Retry Sync
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Bottom Glass Divider Bar */}
          <div
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              paddingTop: 10,
              borderTop: '1px solid rgba(255, 255, 255, 0.18)',
            }}
          >
            {onOpenLicenseModal ? (
              <button
                type="button"
                data-testid="mobile-menu-open-license-btn"
                onClick={() => onOpenLicenseModal(null)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: 'rgba(255, 255, 255, 0.1)',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  borderRadius: 999,
                  padding: '4px 10px',
                  color: '#FDE68A',
                  fontSize: 10.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  minWidth: 0,
                  whiteSpace: 'nowrap',
                }}
              >
                <Crown size={12} color="#FDE68A" style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {licenseTierMeta.label} · {licenseSnap.activeDevicesCount}/{licenseSnap.maxDevices} Seats
                </span>
              </button>
            ) : (
              <span style={{ fontSize: 10.5, fontWeight: 700, color: 'rgba(255,255,255,0.85)' }}>
                {licenseSnap.activeDevicesCount}/{licenseSnap.maxDevices} Active Device Seats
              </span>
            )}

            <button
              type="button"
              onClick={() => setMemberCardFlipped((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                background: 'transparent',
                border: 'none',
                color: 'rgba(255, 255, 255, 0.86)',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
                padding: '3px 4px',
                flexShrink: 0,
                whiteSpace: 'nowrap',
              }}
            >
              <RotateCcw size={11} />
              {memberCardFlipped ? 'Profile' : 'Cloud Stats'}
            </button>
          </div>
        </div>

        {/* 2. App Update Alert Banner (Only when a newer version is ready) */}
        {appUpdate?.status === 'update-available' && appUpdate.latestVersion && (
          <div
            data-testid="mobile-update-available-banner"
            style={{
              padding: '12px 13px',
              borderRadius: 18,
              border: `1px solid ${P.accent}`,
              backgroundColor: P.accentSoft,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexShrink: 0,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>
                Update v{appUpdate.latestVersion} Ready
              </div>
              <div style={{ fontSize: 10.5, color: P.muted, marginTop: 1 }}>
                {appUpdate.apkSizeBytes > 0 && isNativeCapacitorApp()
                  ? `${(appUpdate.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB · Direct in-app install`
                  : 'Latest features & performance fixes'}
              </div>
            </div>
            <button
              type="button"
              data-testid="mobile-install-update-btn"
              onClick={onInstallAppUpdate}
              style={{
                padding: '8px 12px',
                borderRadius: 12,
                border: 'none',
                backgroundColor: P.accent,
                color: '#FFFFFF',
                fontSize: 11.5,
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <ArrowDownToLine size={13} />
              Update
            </button>
          </div>
        )}

        {/* 3. Prism Color-Ring 5-Theme Picker */}
        <div
          style={{
            borderRadius: 18,
            backgroundColor: P.surface,
            border: `1px solid ${P.border}`,
            padding: '10px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 10,
                backgroundColor: P.accentSoft,
                color: P.accentText,
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <Palette size={15} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: P.textStrong }}>Theme Ring</div>
              <div style={{ fontSize: 10, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {activeThemeMeta.label}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
            {themeRingOptions.map((t) => {
              const active = theme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  data-testid={`mobile-theme-${t.id}`}
                  aria-label={t.label}
                  aria-pressed={active}
                  title={t.label}
                  onClick={() => onChangeTheme(t.id)}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    background: t.swatch,
                    border: active ? `2px solid ${P.accent}` : '1.5px solid rgba(148, 163, 184, 0.42)',
                    boxShadow: active ? `0 0 0 3px ${P.accentSoft}` : 'none',
                    transform: active ? 'scale(1.12)' : 'scale(1)',
                    transition: 'transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease',
                    cursor: 'pointer',
                    padding: 0,
                    flexShrink: 0,
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* 4. Layered Spatial Accordion Deck */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9, flexShrink: 0 }}>
          {/* Deck 1: Brokers & Live Feeds */}
          <div
            data-testid="mobile-menu-deck-brokers"
            style={{
              borderRadius: 18,
              backgroundColor: P.surface,
              border: `1px solid ${openDeck === 'brokers' ? P.accent : P.border}`,
              boxShadow: openDeck === 'brokers' ? '0 10px 24px rgba(0, 0, 0, 0.18)' : 'none',
              transition: 'border-color 0.18s ease, box-shadow 0.18s ease',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              aria-expanded={openDeck === 'brokers'}
              onClick={() => setOpenDeck((d) => (d === 'brokers' ? null : 'brokers'))}
              style={deckHeaderBtnStyle}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 11,
                    backgroundColor: P.accentSoft,
                    color: P.accentText,
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Briefcase size={16} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>Brokers &amp; Live Feeds</div>
                  <div style={{ fontSize: 10.5, color: linkedBrokerCount > 0 ? P.green : P.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {brokersDeckSubtitle}
                  </div>
                </div>
              </div>
              {openDeck === 'brokers' ? (
                <ChevronUp size={16} color={P.accentText} style={{ flexShrink: 0 }} />
              ) : (
                <ChevronDown size={16} color={P.muted} style={{ flexShrink: 0 }} />
              )}
            </button>

            {renderDeckCollapse(
              openDeck === 'brokers',
              <div style={{ padding: '0 10px 11px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-menu-broker-hub-btn"
                  onClick={() => setBrokerHubOpen(true)}
                  style={{
                    width: '100%',
                    minHeight: 54,
                    padding: '10px 12px',
                    borderRadius: 14,
                    backgroundColor: P.accentSoft,
                    border: `1px solid ${P.accent}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 9,
                        background: 'linear-gradient(135deg, rgba(41,98,255,0.28), rgba(56,189,248,0.22))',
                        color: P.accentText,
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <Briefcase size={15} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>
                        Trade with your broker
                      </div>
                      <div
                        style={{
                          fontSize: 10.5,
                          color: P.muted,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {UNIFIED_BROKER_CATALOG.length} Brokers + Paper · FYERS, Dhan, Zerodha, CoinDCX, MT5…
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 800,
                        padding: '2px 7px',
                        borderRadius: 999,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.accent}`,
                        color: P.accentText,
                      }}
                    >
                      {UNIFIED_BROKER_CATALOG.length}
                    </span>
                    <ChevronRight size={15} color={P.accentText} />
                  </div>
                </button>

                <div
                  data-testid="mobile-menu-indian-brokers"
                  style={{
                    borderRadius: 14,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${brokersOpen ? P.accent : P.borderStrong}`,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    flexShrink: 0,
                  }}
                >
                  <button
                    type="button"
                    data-testid="mobile-menu-indian-brokers-toggle"
                    aria-expanded={brokersOpen}
                    onClick={() => setBrokersOpen((prev) => !prev)}
                    style={{
                      width: '100%',
                      minHeight: 58,
                      padding: '11px 12px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: brokersOpen ? `1px solid ${P.border}` : 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <div
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 9,
                          backgroundColor: linkedBrokerCount > 0 ? 'rgba(16,185,129,0.14)' : P.accentSoft,
                          color: linkedBrokerCount > 0 ? P.green : P.accentText,
                          display: 'grid',
                          placeItems: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <Link2 size={15} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>
                          Connect for NSE Live Data
                        </div>
                        <div
                          style={{
                            fontSize: 10.5,
                            color: linkedBrokerCount > 0 ? P.green : P.muted,
                            fontWeight: linkedBrokerCount > 0 ? 700 : 500,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {linkedBrokerCount > 0
                            ? `${brokerConnections
                                .filter((b) => b.connected)
                                .map((b) => b.shortName)
                                .join(', ')} · Live Quote Active`
                            : 'Dhan · Upstox · FYERS · Zerodha · Groww +5'}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 800,
                          padding: '3px 7px',
                          borderRadius: 999,
                          backgroundColor: linkedBrokerCount > 0 ? 'rgba(16,185,129,0.14)' : P.surfaceAlt,
                          border: `1px solid ${linkedBrokerCount > 0 ? 'rgba(16,185,129,0.38)' : P.borderStrong}`,
                          color: linkedBrokerCount > 0 ? P.green : P.accentText,
                        }}
                      >
                        {linkedBrokerCount} / {INDIAN_BROKERS_LIST.length}
                      </span>
                      {brokersOpen ? (
                        <ChevronUp size={15} color={P.accentText} />
                      ) : (
                        <ChevronDown size={15} color={P.accentText} />
                      )}
                    </div>
                  </button>

                  {brokersOpen && (
                    <div
                      data-testid="mobile-menu-indian-brokers-list"
                      style={{
                        padding: 10,
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: 7,
                      }}
                    >
                      {INDIAN_BROKERS_LIST.map((broker) => {
                        const conn = brokerConnections.find((c) => c.brokerId === broker.id);
                        const isLinked = Boolean(conn?.connected);
                        return (
                          <button
                            key={broker.id}
                            type="button"
                            data-testid={`mobile-broker-card-${broker.id}`}
                            onClick={() => setSelectedBrokerId(broker.id)}
                            style={{
                              padding: '9px 10px',
                              borderRadius: 10,
                              border: `1px solid ${isLinked ? broker.accentColor : P.border}`,
                              backgroundColor: isLinked ? `${broker.accentColor}16` : P.surface,
                              color: P.textStrong,
                              textAlign: 'left',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6,
                              minWidth: 0,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <BrokerBrandIcon brokerId={broker.id} size={20} />
                                <span
                                  style={{
                                    fontSize: 12,
                                    fontWeight: 800,
                                    color: P.textStrong,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {broker.shortName}
                                </span>
                              </div>
                              <div
                                style={{
                                  fontSize: 10,
                                  color: isLinked ? P.green : P.muted,
                                  fontWeight: isLinked ? 700 : 500,
                                  marginTop: 2,
                                  paddingLeft: 26,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {isLinked ? (conn?.isPrimary ? 'Primary' : 'Connected') : 'Connect'}
                              </div>
                            </div>
                            <ChevronRight size={14} color={isLinked ? P.green : P.muted} style={{ flexShrink: 0 }} />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* CoinDCX Real Trading (API) — or unified Live Execution Coming Soon card */}
                {allowCoinDcxRealTrading && onOpenCoinDcxConnect && isLiveBrokerExecutionEnabled() ? (
                  <button
                    type="button"
                    data-testid="mobile-menu-coindcx-live-btn"
                    onClick={onOpenCoinDcxConnect}
                    style={{
                      width: '100%',
                      minHeight: 54,
                      padding: '10px 12px',
                      borderRadius: 14,
                      backgroundColor: P.inputBg,
                      border: `1px solid ${coinDcxLiveStatus?.connected ? 'rgba(245,158,11,0.55)' : P.border}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <div
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 9,
                          backgroundColor: 'rgba(245,158,11,0.16)',
                          border: '1px solid rgba(245,158,11,0.4)',
                          color: '#F59E0B',
                          display: 'grid',
                          placeItems: 'center',
                          fontSize: 11.5,
                          fontWeight: 900,
                          flexShrink: 0,
                        }}
                      >
                        CX
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>
                          CoinDCX Real Trading (API)
                        </div>
                        <div
                          style={{
                            fontSize: 10.5,
                            color: coinDcxLiveStatus?.connected ? P.green : P.muted,
                            fontWeight: coinDcxLiveStatus?.connected ? 700 : 500,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {coinDcxLiveStatus?.connected
                            ? `Connected (${coinDcxLiveStatus.maskedKey || 'API'}) · ${coinDcxLiveStatus.defaultMarginCurrency} ${coinDcxLiveStatus.defaultLeverage}x`
                            : 'Connect CoinDCX API Key for Real Spot & Futures'}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 800,
                          padding: '3px 7px',
                          borderRadius: 999,
                          backgroundColor: coinDcxLiveStatus?.connected ? 'rgba(16,185,129,0.14)' : 'rgba(245,158,11,0.14)',
                          border: `1px solid ${coinDcxLiveStatus?.connected ? 'rgba(16,185,129,0.38)' : 'rgba(245,158,11,0.4)'}`,
                          color: coinDcxLiveStatus?.connected ? P.green : '#F59E0B',
                        }}
                      >
                        {coinDcxLiveStatus?.connected ? 'LIVE' : 'Connect'}
                      </span>
                      <ChevronRight size={15} color={P.muted} />
                    </div>
                  </button>
                ) : !isLiveBrokerExecutionEnabled() ? (
                  <div
                    data-testid="mobile-menu-live-trading-coming-soon"
                    style={{
                      width: '100%',
                      minHeight: 54,
                      padding: '10px 12px',
                      borderRadius: 14,
                      backgroundColor: P.inputBg,
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <div
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 9,
                          backgroundColor: 'rgba(245,158,11,0.14)',
                          border: '1px solid rgba(245,158,11,0.38)',
                          color: '#F59E0B',
                          display: 'grid',
                          placeItems: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <Lock size={15} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>
                          Live Order Execution
                        </div>
                        <div
                          style={{
                            fontSize: 10.5,
                            color: P.muted,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          CoinDCX · NSE · MT5 — Paper &amp; Live Data active
                        </div>
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: '3px 7px',
                        borderRadius: 999,
                        backgroundColor: 'rgba(245,158,11,0.14)',
                        border: '1px solid rgba(245,158,11,0.42)',
                        color: '#F59E0B',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {LIVE_EXECUTION_COMING_SOON_BADGE}
                    </span>
                  </div>
                ) : null}
              </div>,
            )}
          </div>

          {/* Deck 2: Macro Intelligence */}
          {onOpenScannerTab && (
            <div
              data-testid="mobile-menu-deck-macro"
              style={{
                borderRadius: 18,
                backgroundColor: P.surface,
                border: `1px solid ${openDeck === 'macro' ? P.accent : P.border}`,
                boxShadow: openDeck === 'macro' ? '0 10px 24px rgba(0, 0, 0, 0.18)' : 'none',
                transition: 'border-color 0.18s ease, box-shadow 0.18s ease',
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                aria-expanded={openDeck === 'macro'}
                onClick={() => setOpenDeck((d) => (d === 'macro' ? null : 'macro'))}
                style={deckHeaderBtnStyle}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <div
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 11,
                      backgroundColor: 'rgba(245, 158, 11, 0.14)',
                      color: '#F59E0B',
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <CalendarDays size={16} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>Macro Intelligence</div>
                    <div style={{ fontSize: 10.5, color: P.muted }}>Calendar · CFTC COT Report</div>
                  </div>
                </div>
                {openDeck === 'macro' ? (
                  <ChevronUp size={16} color={P.accentText} style={{ flexShrink: 0 }} />
                ) : (
                  <ChevronDown size={16} color={P.muted} style={{ flexShrink: 0 }} />
                )}
              </button>

              {renderDeckCollapse(
                openDeck === 'macro',
                <div style={{ padding: '0 10px 11px', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  <button
                    type="button"
                    data-testid="mobile-menu-open-calendar"
                    onClick={() => onOpenScannerTab('calendar')}
                    style={{
                      padding: '11px 10px',
                      borderRadius: 13,
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: 7,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 9,
                        backgroundColor: 'rgba(245, 158, 11, 0.14)',
                        color: '#F59E0B',
                        display: 'grid',
                        placeItems: 'center',
                      }}
                    >
                      <CalendarDays size={16} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>Calendar</div>
                      <div style={{ fontSize: 10.5, color: P.muted }}>CPI · FOMC · NFP</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    data-testid="mobile-menu-open-cot"
                    onClick={() => onOpenScannerTab('cot')}
                    style={{
                      padding: '11px 10px',
                      borderRadius: 13,
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: 7,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 9,
                        backgroundColor: P.accentSoft,
                        color: P.accentText,
                        display: 'grid',
                        placeItems: 'center',
                      }}
                    >
                      <Landmark size={16} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>COT Report</div>
                      <div style={{ fontSize: 10.5, color: P.muted }}>CFTC Smart Money</div>
                    </div>
                  </button>
                </div>,
              )}
            </div>
          )}

          {/* Deck 3: Preferences & Alerts */}
          <div
            data-testid="mobile-menu-deck-appearance"
            style={{
              borderRadius: 18,
              backgroundColor: P.surface,
              border: `1px solid ${openDeck === 'appearance' ? P.accent : P.border}`,
              boxShadow: openDeck === 'appearance' ? '0 10px 24px rgba(0, 0, 0, 0.18)' : 'none',
              transition: 'border-color 0.18s ease, box-shadow 0.18s ease',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              aria-expanded={openDeck === 'appearance'}
              onClick={() => setOpenDeck((d) => (d === 'appearance' ? null : 'appearance'))}
              style={deckHeaderBtnStyle}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 11,
                    backgroundColor: P.surfaceAlt,
                    color: P.accentText,
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Bell size={16} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>Preferences &amp; Alerts</div>
                  <div style={{ fontSize: 10.5, color: P.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {activeFontPreset.shortLabel} · {hapticsEnabled ? 'Haptics ON' : 'Haptics OFF'} · {isFcmFullyActive ? 'FCM ON' : notificationsEnabled ? 'Alerts ON' : 'Alerts OFF'}
                  </div>
                </div>
              </div>
              {openDeck === 'appearance' ? (
                <ChevronUp size={16} color={P.accentText} style={{ flexShrink: 0 }} />
              ) : (
                <ChevronDown size={16} color={P.muted} style={{ flexShrink: 0 }} />
              )}
            </button>

            {renderDeckCollapse(
              openDeck === 'appearance',
              <div style={{ padding: '0 10px 11px' }}>
                <div
                  style={{
                    borderRadius: 14,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  {/* 6-Font Live Typography Switcher */}
                  {onChangeFont && (
                    <div
                      data-testid="mobile-menu-font-switcher"
                      style={{
                        padding: '12px',
                        borderBottom: `1px solid ${P.border}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>Font Style</div>
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 800,
                            color: P.accentText,
                            backgroundColor: P.accentSoft,
                            padding: '2px 7px',
                            borderRadius: 999,
                          }}
                        >
                          {activeFontPreset.shortLabel}
                        </span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                        {MOBILE_FONT_PRESETS.map((preset) => {
                          const active = fontId === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              data-testid={`mobile-font-${preset.id}`}
                              aria-pressed={active}
                              onClick={() => onChangeFont(preset.id)}
                              style={{
                                padding: '8px 9px',
                                borderRadius: 10,
                                border: `1px solid ${active ? P.accent : P.border}`,
                                backgroundColor: active ? P.accentSoft : P.surface,
                                textAlign: 'left',
                                cursor: 'pointer',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 2,
                                minWidth: 0,
                              }}
                            >
                              <span
                                style={{
                                  fontFamily: preset.uiFont,
                                  letterSpacing: preset.tracking,
                                  fontSize: 12,
                                  fontWeight: 800,
                                  color: active ? P.accentText : P.textStrong,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {preset.shortLabel}
                              </span>
                              <span
                                style={{
                                  fontFamily: preset.numFont,
                                  fontVariantNumeric: 'tabular-nums',
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  color: P.muted,
                                }}
                              >
                                1.98172 · 15m
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Haptic Feedback */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={hapticsEnabled}
                    onClick={onToggleHaptics}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '12px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: `1px solid ${P.border}`,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <Vibrate size={16} color={P.accentText} />
                      <div>
                        <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>Haptic Feedback</div>
                        <div style={{ fontSize: 10.5, color: P.muted }}>Vibration on orders &amp; alerts</div>
                      </div>
                    </div>
                    <span
                      style={{
                        width: 38,
                        height: 22,
                        borderRadius: 999,
                        backgroundColor: hapticsEnabled ? P.accent : P.borderStrong,
                        padding: 2,
                        display: 'inline-flex',
                        justifyContent: hapticsEnabled ? 'flex-end' : 'flex-start',
                        alignItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <span style={{ width: 18, height: 18, borderRadius: 999, backgroundColor: '#FFFFFF' }} />
                    </span>
                  </button>

                  {/* Price Alert Notifications */}
                  {(() => {
                    const statusText = !notificationsEnabled
                      ? 'Permission required for tray & background alerts'
                      : isFcmFullyActive
                        ? 'Enabled · Tray, sound & killed-app FCM push active'
                        : isNativeCapacitorApp() && !hasFirebaseBuild
                          ? 'Tray enabled · Firebase app config (google-services.json) needed for killed-app alerts'
                          : cloudState.token && cloudPushStatus && !cloudPushStatus.fcmConfigured
                            ? 'Tray enabled · Cloud FCM key pending on Worker'
                            : 'Enabled · Tray & sound alerts active';

                    return (
                      <div
                        data-testid="mobile-menu-diagnostics"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          padding: '12px',
                          borderBottom: onCheckForUpdates ? `1px solid ${P.border}` : 'none',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                          <Bell size={16} color={notificationsEnabled ? P.green : sem.warningText} />
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>Price Alert Notifications</div>
                            <div style={{ fontSize: 10.5, color: P.muted, lineHeight: 1.35 }}>
                              {statusText}
                            </div>
                          </div>
                        </div>
                        {!notificationsEnabled && onRequestNotifications ? (
                          <button
                            type="button"
                            data-testid="mobile-enable-notifications-btn"
                            onClick={onRequestNotifications}
                            style={{
                              padding: '6px 10px',
                              borderRadius: 8,
                              border: `1px solid ${P.accent}`,
                              backgroundColor: P.accentSoft,
                              color: P.accentText,
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            Enable
                          </button>
                        ) : (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            {onTestAlertNotification && (
                              <button
                                type="button"
                                data-testid="mobile-test-notifications-btn"
                                onClick={onTestAlertNotification}
                                style={{
                                  padding: '4px 8px',
                                  borderRadius: 8,
                                  border: `1px solid ${P.borderStrong}`,
                                  backgroundColor: P.surfaceAlt,
                                  color: P.textStrong,
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                Test
                              </button>
                            )}
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 800,
                                color: P.green,
                                padding: '3px 8px',
                                borderRadius: 999,
                                backgroundColor: 'rgba(16,185,129,0.12)',
                              }}
                            >
                              {isFcmFullyActive ? 'FCM ON' : 'ON'}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Check for App Updates */}
                  {onCheckForUpdates && (
                    <button
                      type="button"
                      data-testid="mobile-check-updates-btn"
                      disabled={isCheckingUpdate}
                      onClick={onCheckForUpdates}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '12px',
                        background: 'transparent',
                        border: 'none',
                        textAlign: 'left',
                        cursor: isCheckingUpdate ? 'wait' : 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <Smartphone size={16} color={P.accentText} />
                        <div>
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>App Updates</div>
                          <div style={{ fontSize: 10.5, color: P.muted }}>
                            {isCheckingUpdate
                              ? 'Checking for latest release...'
                              : appUpdate?.status === 'up-to-date'
                                ? `Up to date (v${appUpdate.latestVersion || appVersionLabel})`
                                : `Installed v${appVersionLabel} · Tap to check`}
                          </div>
                        </div>
                      </div>
                      <RefreshCw size={14} color={isCheckingUpdate ? P.accentText : P.muted} />
                    </button>
                  )}
                </div>
              </div>,
            )}
          </div>

          {/* Deck 4: Security Vault & Audit */}
          <div
            data-testid="mobile-menu-deck-security"
            style={{
              borderRadius: 18,
              backgroundColor: P.surface,
              border: `1px solid ${securityBorderColor}`,
              boxShadow: openDeck === 'security' ? '0 10px 24px rgba(0, 0, 0, 0.18)' : 'none',
              transition: 'border-color 0.18s ease, box-shadow 0.18s ease',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              aria-expanded={openDeck === 'security'}
              onClick={() => setOpenDeck((d) => (d === 'security' ? null : 'security'))}
              style={deckHeaderBtnStyle}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 11,
                    backgroundColor:
                      deviceIntegrity?.riskLevel === 'blocked'
                        ? 'rgba(239, 68, 68, 0.16)'
                        : deviceIntegrity?.riskLevel === 'warn'
                          ? 'rgba(245, 158, 11, 0.16)'
                          : 'rgba(16, 185, 129, 0.14)',
                    color:
                      deviceIntegrity?.riskLevel === 'blocked'
                        ? '#f87171'
                        : deviceIntegrity?.riskLevel === 'warn'
                          ? '#fbbf24'
                          : P.green,
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  {deviceIntegrity?.riskLevel === 'blocked' || deviceIntegrity?.riskLevel === 'warn' ? (
                    <ShieldAlert size={16} />
                  ) : (
                    <ShieldCheck size={16} />
                  )}
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>Security Vault &amp; Audit</div>
                  <div
                    style={{
                      fontSize: 10.5,
                      color:
                        deviceIntegrity?.riskLevel === 'blocked'
                          ? '#fca5a5'
                          : deviceIntegrity?.riskLevel === 'warn'
                            ? '#fbbf24'
                            : P.green,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {securityDeckSubtitle}
                  </div>
                </div>
              </div>
              {openDeck === 'security' ? (
                <ChevronUp size={16} color={P.accentText} style={{ flexShrink: 0 }} />
              ) : (
                <ChevronDown size={16} color={P.muted} style={{ flexShrink: 0 }} />
              )}
            </button>

            {renderDeckCollapse(
              openDeck === 'security',
              <div style={{ padding: '0 10px 11px' }}>
                <div
                  style={{
                    borderRadius: 14,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 12px',
                      borderBottom: `1px solid ${P.border}`,
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <ShieldCheck size={15} color={P.green} />
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                          {hardwareKeystoreActive ? 'Android Hardware Keystore Vault' : 'Encrypted Session Rotation'}
                        </div>
                        <div style={{ fontSize: 10, color: P.muted }}>
                          {hardwareKeystoreActive
                            ? 'AES-256-GCM hardware vault · 1h rotating JWT'
                            : 'Short-lived 1h JWT · server-side revocation active'}
                        </div>
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: '3px 7px',
                        borderRadius: 999,
                        backgroundColor: 'rgba(16, 185, 129, 0.14)',
                        color: P.green,
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        flexShrink: 0,
                      }}
                    >
                      ACTIVE
                    </span>
                  </div>

                  {deviceIntegrity && (
                    <div
                      data-testid="mobile-menu-device-integrity-row"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '10px 12px',
                        borderBottom: `1px solid ${P.border}`,
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                        {deviceIntegrity.riskLevel === 'blocked' ? (
                          <ShieldAlert size={15} color="#ef4444" style={{ flexShrink: 0 }} />
                        ) : deviceIntegrity.riskLevel === 'warn' ? (
                          <ShieldAlert size={15} color="#f59e0b" style={{ flexShrink: 0 }} />
                        ) : (
                          <ShieldCheck size={15} color={P.green} style={{ flexShrink: 0 }} />
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                            Device Integrity &amp; Anti-Tamper
                          </div>
                          <div
                            style={{
                              fontSize: 10,
                              color: deviceIntegrity.riskLevel === 'blocked' ? '#fca5a5' : P.muted,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {deviceIntegrity.riskLevel === 'blocked'
                              ? `Live trading blocked: ${deviceIntegrity.reasons.map(formatIntegrityReasonLabel).join(' · ') || 'compromised device'}`
                              : deviceIntegrity.riskLevel === 'warn'
                                ? deviceIntegrity.reasons.map(formatIntegrityReasonLabel).join(' · ') || 'Runtime warning detected'
                                : deviceIntegrity.isNative
                                  ? 'TLS SPKI pinning · APK cert pinning · Clean runtime'
                                  : 'HTTPS + server-verified session integrity'}
                          </div>
                        </div>
                      </div>
                      <span
                        data-testid="mobile-menu-device-integrity-badge"
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          padding: '3px 7px',
                          borderRadius: 999,
                          backgroundColor:
                            deviceIntegrity.riskLevel === 'blocked'
                              ? 'rgba(239, 68, 68, 0.16)'
                              : deviceIntegrity.riskLevel === 'warn'
                                ? 'rgba(245, 158, 11, 0.16)'
                                : 'rgba(16, 185, 129, 0.14)',
                          color:
                            deviceIntegrity.riskLevel === 'blocked'
                              ? '#f87171'
                              : deviceIntegrity.riskLevel === 'warn'
                                ? '#fbbf24'
                                : P.green,
                          border:
                            deviceIntegrity.riskLevel === 'blocked'
                              ? '1px solid rgba(239, 68, 68, 0.4)'
                              : deviceIntegrity.riskLevel === 'warn'
                                ? '1px solid rgba(245, 158, 11, 0.4)'
                                : '1px solid rgba(16, 185, 129, 0.35)',
                          flexShrink: 0,
                        }}
                      >
                        {deviceIntegrity.riskLevel === 'blocked'
                          ? 'BLOCKED'
                          : deviceIntegrity.riskLevel === 'warn'
                            ? 'WARN'
                            : 'VERIFIED'}
                      </span>
                    </div>
                  )}

                  {isNativeCapacitorApp() && onToggleScreenPrivacy && (
                    <button
                      type="button"
                      role="switch"
                      data-testid="mobile-menu-screen-privacy-toggle"
                      aria-checked={screenPrivacyEnabled}
                      onClick={onToggleScreenPrivacy}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '11px 12px',
                        background: 'transparent',
                        border: 'none',
                        borderBottom: `1px solid ${P.border}`,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <EyeOff size={15} color={P.accentText} />
                        <div>
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
                            Screen Capture Privacy
                          </div>
                          <div style={{ fontSize: 10, color: P.muted }}>
                            {biometricAvailable && biometricAppLockEnabled
                              ? 'Always enforced while Biometric App Lock is ON'
                              : 'Auto-block screenshots & Recents on login, API keys & live trades'}
                          </div>
                        </div>
                      </div>
                      <div
                        style={{
                          width: 38,
                          height: 22,
                          borderRadius: 999,
                          backgroundColor: screenPrivacyEnabled ? P.accent : P.borderStrong,
                          padding: 2,
                          display: 'inline-flex',
                          justifyContent: screenPrivacyEnabled ? 'flex-end' : 'flex-start',
                          alignItems: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <div style={{ width: 18, height: 18, borderRadius: '50%', backgroundColor: '#ffffff' }} />
                      </div>
                    </button>
                  )}

                  {onToggleBiometricAppLock && (
                    <button
                      type="button"
                      role="switch"
                      data-testid="mobile-menu-biometric-app-lock-toggle"
                      aria-checked={biometricAvailable && biometricAppLockEnabled}
                      disabled={!biometricAvailable}
                      onClick={onToggleBiometricAppLock}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '11px 12px',
                        background: 'transparent',
                        border: 'none',
                        borderBottom: `1px solid ${P.border}`,
                        textAlign: 'left',
                        cursor: biometricAvailable ? 'pointer' : 'not-allowed',
                        opacity: biometricAvailable ? 1 : 0.55,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <Fingerprint size={16} color={P.accentText} />
                        <div>
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
                            Biometric App Lock
                          </div>
                          <div style={{ fontSize: 10, color: P.muted }}>
                            {biometricAvailable
                              ? 'Require Fingerprint / Face / PIN after 30s away'
                              : 'Enroll fingerprint or screen lock in Android Settings'}
                          </div>
                        </div>
                      </div>
                      <div
                        style={{
                          width: 38,
                          height: 22,
                          borderRadius: 999,
                          backgroundColor: biometricAvailable && biometricAppLockEnabled ? P.accent : P.borderStrong,
                          padding: 2,
                          display: 'inline-flex',
                          justifyContent: biometricAvailable && biometricAppLockEnabled ? 'flex-end' : 'flex-start',
                          alignItems: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <div style={{ width: 18, height: 18, borderRadius: '50%', backgroundColor: '#ffffff' }} />
                      </div>
                    </button>
                  )}

                  {allowCoinDcxRealTrading && onToggleBiometricOrderLock && (
                    <button
                      type="button"
                      role="switch"
                      data-testid="mobile-menu-biometric-order-lock-toggle"
                      aria-checked={biometricAvailable && biometricOrderLockEnabled}
                      disabled={!biometricAvailable}
                      onClick={onToggleBiometricOrderLock}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '11px 12px',
                        background: 'transparent',
                        border: 'none',
                        textAlign: 'left',
                        cursor: biometricAvailable ? 'pointer' : 'not-allowed',
                        opacity: biometricAvailable ? 1 : 0.55,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <Lock size={15} color={P.accentText} />
                        <div>
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
                            Biometric Live Order Gate
                          </div>
                          <div style={{ fontSize: 10, color: P.muted }}>
                            {biometricAvailable
                              ? 'Confirm with Biometrics / PIN before every live order'
                              : 'Available on native Android devices with screen lock'}
                          </div>
                        </div>
                      </div>
                      <div
                        style={{
                          width: 38,
                          height: 22,
                          borderRadius: 999,
                          backgroundColor: biometricAvailable && biometricOrderLockEnabled ? P.accent : P.borderStrong,
                          padding: 2,
                          display: 'inline-flex',
                          justifyContent: biometricAvailable && biometricOrderLockEnabled ? 'flex-end' : 'flex-start',
                          alignItems: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <div style={{ width: 18, height: 18, borderRadius: '50%', backgroundColor: '#ffffff' }} />
                      </div>
                    </button>
                  )}

                  {(cloudState.token || cloudState.refreshToken) && (
                    <div style={{ borderTop: `1px solid ${P.border}` }}>
                      <button
                        type="button"
                        data-testid="mobile-menu-audit-log-toggle"
                        onClick={() => {
                          const next = !auditLogOpen;
                          setAuditLogOpen(next);
                          if (next && !auditLogData) {
                            void loadSecurityAuditLog();
                          }
                        }}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '11px 12px',
                          background: 'transparent',
                          border: 'none',
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                          <FileText size={15} color={P.accentText} />
                          <div>
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
                              Security &amp; Trade Audit Log
                            </div>
                            <div style={{ fontSize: 10, color: P.muted }}>
                              Immutable hash-chained logins, API links &amp; live orders
                            </div>
                          </div>
                        </div>
                        {auditLogOpen ? <ChevronUp size={15} color={P.muted} /> : <ChevronDown size={15} color={P.muted} />}
                      </button>

                      {auditLogOpen && (
                        <div
                          data-testid="mobile-menu-audit-log-panel"
                          style={{
                            padding: '0 12px 12px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                              <span
                                data-testid="mobile-menu-audit-chain-badge"
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 800,
                                  padding: '2px 7px',
                                  borderRadius: 999,
                                  backgroundColor: auditLogLoading
                                    ? 'rgba(59,130,246,0.14)'
                                    : auditLogError || !auditLogData
                                      ? 'rgba(245,158,11,0.16)'
                                      : !auditLogData.chainValid
                                        ? 'rgba(239,68,68,0.18)'
                                        : 'rgba(16,185,129,0.14)',
                                  color: auditLogLoading
                                    ? P.accentText
                                    : auditLogError || !auditLogData
                                      ? '#fbbf24'
                                      : !auditLogData.chainValid
                                        ? '#f87171'
                                        : P.green,
                                  border: auditLogLoading
                                    ? '1px solid rgba(59,130,246,0.35)'
                                    : auditLogError || !auditLogData
                                      ? '1px solid rgba(245,158,11,0.4)'
                                      : !auditLogData.chainValid
                                        ? '1px solid rgba(239,68,68,0.45)'
                                        : '1px solid rgba(16,185,129,0.35)',
                                }}
                              >
                                {auditLogLoading
                                  ? 'VERIFYING...'
                                  : auditLogError || !auditLogData
                                    ? 'VERIFICATION FAILED'
                                    : !auditLogData.chainValid
                                      ? 'CHAIN TAMPER ALERT'
                                      : 'SHA-256 CHAIN VERIFIED'}
                              </span>
                              {auditLogData?.vaultIsolationMode && (
                                <span
                                  data-testid="mobile-menu-vault-mode-badge"
                                  style={{
                                    fontSize: 9,
                                    fontWeight: 800,
                                    padding: '2px 6px',
                                    borderRadius: 999,
                                    backgroundColor:
                                      auditLogData.vaultIsolationMode === 'dedicated_vmk'
                                        ? 'rgba(16,185,129,0.12)'
                                        : 'rgba(245,158,11,0.14)',
                                    color: auditLogData.vaultIsolationMode === 'dedicated_vmk' ? P.green : '#fbbf24',
                                    border:
                                      auditLogData.vaultIsolationMode === 'dedicated_vmk'
                                        ? '1px solid rgba(16,185,129,0.3)'
                                        : '1px solid rgba(245,158,11,0.35)',
                                  }}
                                >
                                  {auditLogData.vaultIsolationMode === 'dedicated_vmk' ? 'DEDICATED VMK' : 'LEGACY VAULT'}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              data-testid="mobile-menu-audit-refresh-btn"
                              disabled={auditLogLoading}
                              onClick={() => void loadSecurityAuditLog()}
                              style={{
                                padding: '3px 8px',
                                borderRadius: 6,
                                border: `1px solid ${P.borderStrong}`,
                                backgroundColor: P.surfaceAlt,
                                color: P.text,
                                fontSize: 10,
                                fontWeight: 700,
                                cursor: auditLogLoading ? 'wait' : 'pointer',
                              }}
                            >
                              {auditLogError ? 'Retry' : 'Refresh'}
                            </button>
                          </div>

                          {auditLogError && (
                            <div
                              data-testid="mobile-menu-audit-error"
                              style={{
                                padding: '8px 10px',
                                borderRadius: 8,
                                backgroundColor: 'rgba(245,158,11,0.12)',
                                border: '1px solid rgba(245,158,11,0.4)',
                                color: '#fbbf24',
                                fontSize: 10.5,
                                fontWeight: 700,
                                lineHeight: 1.4,
                              }}
                            >
                              {auditLogError}
                            </div>
                          )}

                          {auditLogData && !auditLogData.chainValid && (
                            <div
                              data-testid="mobile-menu-audit-tamper-banner"
                              style={{
                                padding: '9px 10px',
                                borderRadius: 8,
                                backgroundColor: 'rgba(239,68,68,0.16)',
                                border: '1px solid rgba(239,68,68,0.55)',
                                color: '#fca5a5',
                                fontSize: 10.5,
                                fontWeight: 800,
                                lineHeight: 1.45,
                              }}
                            >
                              SECURITY ALERT: Cryptographic SHA-256 audit chain integrity check failed (missing or modified entries detected). Enable the 24h Kill Switch, tap Sign Out All Devices, and rotate your exchange API keys immediately.
                            </div>
                          )}

                          {auditLogData && auditLogData.events.length === 0 ? (
                            <div style={{ fontSize: 10.5, color: P.muted, padding: '6px 0' }}>
                              No security or live-trade events recorded yet.
                            </div>
                          ) : auditLogData ? (
                            <>
                              {(auditShowAll ? auditLogData.events : auditLogData.events.slice(0, 10)).map((ev) => (
                                <div
                                  key={ev.id}
                                  style={{
                                    padding: '7px 9px',
                                    borderRadius: 8,
                                    backgroundColor: P.surface,
                                    border: `1px solid ${ev.severity === 'warn' || ev.severity === 'critical' ? 'rgba(245,158,11,0.35)' : P.border}`,
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 2,
                                    minWidth: 0,
                                  }}
                                >
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6, fontSize: 10 }}>
                                    <span
                                      style={{
                                        fontWeight: 800,
                                        minWidth: 0,
                                        overflowWrap: 'anywhere',
                                        color:
                                          ev.severity === 'critical'
                                            ? '#f87171'
                                            : ev.severity === 'warn'
                                              ? '#fbbf24'
                                              : P.accentText,
                                      }}
                                    >
                                      #{ev.seq} · {ev.eventType}
                                    </span>
                                    <span style={{ color: P.muted, flexShrink: 0, whiteSpace: 'nowrap' }}>
                                      {new Date(ev.createdAtMs).toLocaleDateString([], { month: 'short', day: 'numeric' })}{' '}
                                      {new Date(ev.createdAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    </span>
                                  </div>
                                  <div style={{ fontSize: 10.5, color: P.text, lineHeight: 1.35, overflowWrap: 'anywhere' }}>
                                    {ev.summary}
                                  </div>
                                </div>
                              ))}
                              {auditLogData.events.length > 10 && (
                                <button
                                  type="button"
                                  onClick={() => setAuditShowAll((v) => !v)}
                                  style={{
                                    padding: '5px 8px',
                                    borderRadius: 7,
                                    border: `1px solid ${P.borderStrong}`,
                                    backgroundColor: P.surfaceAlt,
                                    color: P.accentText,
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  {auditShowAll ? 'Show Less' : `Show All (${auditLogData.events.length})`}
                                </button>
                              )}
                            </>
                          ) : null}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>,
            )}
          </div>

          {/* Deck 5: Legal & Account */}
          <div
            data-testid="mobile-menu-deck-legal"
            style={{
              borderRadius: 18,
              backgroundColor: P.surface,
              border: `1px solid ${openDeck === 'legal' ? P.accent : P.border}`,
              boxShadow: openDeck === 'legal' ? '0 10px 24px rgba(0, 0, 0, 0.18)' : 'none',
              transition: 'border-color 0.18s ease, box-shadow 0.18s ease',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              aria-expanded={openDeck === 'legal'}
              onClick={() => setOpenDeck((d) => (d === 'legal' ? null : 'legal'))}
              style={deckHeaderBtnStyle}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 11,
                    backgroundColor: P.surfaceAlt,
                    color: P.muted,
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  <FileText size={16} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>Legal &amp; Account</div>
                  <div style={{ fontSize: 10.5, color: P.muted }}>Policies · Refund · Delete Data</div>
                </div>
              </div>
              {openDeck === 'legal' ? (
                <ChevronUp size={16} color={P.accentText} style={{ flexShrink: 0 }} />
              ) : (
                <ChevronDown size={16} color={P.muted} style={{ flexShrink: 0 }} />
              )}
            </button>

            {renderDeckCollapse(
              openDeck === 'legal',
              <div style={{ padding: '0 10px 11px' }}>
                <div
                  data-testid="mobile-menu-legal-card"
                  style={{
                    borderRadius: 14,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <button
                    type="button"
                    data-testid="mobile-menu-privacy-btn"
                    onClick={() => {
                      if (onOpenLegal) {
                        onOpenLegal('privacy');
                      } else {
                        void openNativeExternalBrowser(legalUrls.privacyUrl);
                      }
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '11px 12px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: `1px solid ${P.border}`,
                      color: P.textStrong,
                      fontSize: 12.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                      <ShieldCheck size={15} color={P.accentText} />
                      Privacy Policy
                    </span>
                    <ChevronRight size={14} color={P.muted} />
                  </button>
                  <button
                    type="button"
                    data-testid="mobile-menu-terms-btn"
                    onClick={() => {
                      if (onOpenLegal) {
                        onOpenLegal('terms');
                      } else {
                        void openNativeExternalBrowser(legalUrls.termsUrl);
                      }
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '11px 12px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: `1px solid ${P.border}`,
                      color: P.textStrong,
                      fontSize: 12.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                      <FileText size={15} color={P.accentText} />
                      Terms &amp; Risk Disclaimer
                    </span>
                    <ChevronRight size={14} color={P.muted} />
                  </button>
                  <button
                    type="button"
                    data-testid="mobile-menu-refund-btn"
                    onClick={() => {
                      if (onOpenLegal) {
                        onOpenLegal('refund');
                      } else {
                        void openNativeExternalBrowser(legalUrls.refundUrl);
                      }
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '11px 12px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: `1px solid ${P.border}`,
                      color: P.textStrong,
                      fontSize: 12.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                      <FileText size={15} color={P.green} />
                      7-Day Refund &amp; Billing Policy
                    </span>
                    <ChevronRight size={14} color={P.muted} />
                  </button>
                  {(cloudState.token || cloudState.refreshToken) && (
                    <button
                      type="button"
                      data-testid="mobile-delete-account-open-btn"
                      onClick={() => {
                        setDeleteConfirmInput('');
                        setDeleteError(null);
                        setDeleteModalOpen(true);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '11px 12px',
                        background: 'transparent',
                        border: 'none',
                        borderBottom: `1px solid ${P.border}`,
                        color: sem.dangerText,
                        fontSize: 12.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                        <Trash2 size={15} />
                        Delete Account &amp; Cloud Data
                      </span>
                      <ChevronRight size={14} color={sem.dangerText} />
                    </button>
                  )}
                  <div style={{ padding: '9px 12px', fontSize: 10, color: P.muted, lineHeight: 1.4 }}>
                    Paper trading is simulated for analytical &amp; educational use only. TradingIceberg is not a SEBI-registered advisor or broker.
                  </div>
                </div>
              </div>,
            )}
          </div>
        </div>

        {/* 5. Floating Split Session Dock */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              (cloudState.token || cloudState.refreshToken) && onSignOutAllDevices
                ? 'repeat(2, minmax(0, 1fr))'
                : 'minmax(0, 1fr)',
            gap: 8,
            paddingTop: 2,
            flexShrink: 0,
          }}
        >
          {(cloudState.token || cloudState.refreshToken) && onSignOutAllDevices && (
            <button
              type="button"
              data-testid="mobile-menu-logout-all-btn"
              disabled={logoutAllBusy}
              onClick={() => {
                if (!confirmLogoutAll) {
                  setConfirmLogoutAll(true);
                  if (logoutAllResetTimerRef.current !== null) {
                    window.clearTimeout(logoutAllResetTimerRef.current);
                  }
                  logoutAllResetTimerRef.current = window.setTimeout(() => {
                    logoutAllResetTimerRef.current = null;
                    setConfirmLogoutAll(false);
                  }, 4_000);
                  return;
                }
                if (logoutAllResetTimerRef.current !== null) {
                  window.clearTimeout(logoutAllResetTimerRef.current);
                  logoutAllResetTimerRef.current = null;
                }
                setConfirmLogoutAll(false);
                setLogoutAllBusy(true);
                void Promise.resolve(onSignOutAllDevices()).finally(() => setLogoutAllBusy(false));
              }}
              style={{
                padding: '11px 10px',
                borderRadius: 14,
                border: `1px solid ${confirmLogoutAll ? 'rgba(245, 158, 11, 0.7)' : P.borderStrong}`,
                backgroundColor: confirmLogoutAll ? 'rgba(245, 158, 11, 0.14)' : P.surface,
                color: confirmLogoutAll ? '#fbbf24' : P.textStrong,
                fontSize: 11.5,
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                cursor: logoutAllBusy ? 'wait' : 'pointer',
                opacity: logoutAllBusy ? 0.6 : 1,
                textAlign: 'center',
                lineHeight: 1.2,
              }}
            >
              <ShieldCheck size={14} style={{ flexShrink: 0 }} />
              <span>
                {logoutAllBusy
                  ? 'Revoking all sessions…'
                  : confirmLogoutAll
                    ? 'Tap again to revoke ALL devices'
                    : 'Sign Out All Devices'}
              </span>
            </button>
          )}

          <button
            type="button"
            data-testid="mobile-menu-logout-btn"
            onClick={onSignOut}
            style={{
              padding: '11px 12px',
              borderRadius: 14,
              border: '1px solid rgba(239, 68, 68, 0.42)',
              backgroundColor: 'rgba(239, 68, 68, 0.1)',
              color: sem.dangerText,
              fontSize: 12.5,
              fontWeight: 800,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 7,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <LogOut size={15} />
            Sign Out
          </button>
        </div>
      </div>
    </div>

      {/* Unified 15-Broker + Paper Hub Bottom Sheet */}
      <MobileBrokerHubModal
        open={brokerHubOpen}
        palette={P}
        workerUrl={workerUrl}
        authToken={cloudState.token}
        activeSymbol={activeSymbol}
        activeProvider={activeProvider}
        brokerConnections={brokerConnections}
        allowCoinDcxRealTrading={allowCoinDcxRealTrading}
        coinDcxLiveStatus={coinDcxLiveStatus}
        hapticsEnabled={hapticsEnabled}
        onSelectPaperTrading={onSelectPaperTrading}
        onSelectIndianBroker={(id) => setSelectedBrokerId(id)}
        onPrimaryBrokerChanged={(primaryId) => {
          setBrokerConnections((prev) =>
            prev.map((c) => ({ ...c, isPrimary: c.brokerId === primaryId })),
          );
        }}
        onOpenCoinDcxConnect={onOpenCoinDcxConnect}
        onOpenLicenseModal={onOpenLicenseModal}
        onClose={() => setBrokerHubOpen(false)}
      />

      {/* 10-Broker Indian Direct Connect Bottom Sheet */}
      <MobileBrokerConnectModal
        open={selectedBrokerId !== null}
        brokerId={selectedBrokerId}
        palette={P}
        workerUrl={workerUrl}
        authToken={cloudState.token}
        connection={brokerConnections.find((b) => b.brokerId === selectedBrokerId) ?? null}
        hapticsEnabled={hapticsEnabled}
        deviceIntegrityBlocked={Boolean(deviceIntegrity?.liveTradingBlocked)}
        deviceIntegrityReasons={deviceIntegrity?.reasons}
        onUpdated={(next) => {
          setBrokerConnections(next);
          if (isSimulationModeActive() && next.some((b) => b.connected)) {
            setSimulationModeActive(false);
          }
        }}
        onClose={() => setSelectedBrokerId(null)}
      />

      {/* Permanent Account & Cloud Data Deletion Confirmation Modal */}
      {deleteModalOpen && (
        <div
          data-testid="mobile-delete-account-modal"
          onClick={() => !deleteBusy && setDeleteModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 96,
            backgroundColor: 'rgba(2, 6, 15, 0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 380,
              borderRadius: 14,
              backgroundColor: P.surface,
              border: '1px solid rgba(239, 68, 68, 0.45)',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              boxShadow: '0 20px 50px rgba(0,0,0,0.65)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 14, color: sem.dangerText }}>Delete Account Permanently</strong>
              <button
                type="button"
                aria-label="Close"
                onClick={() => !deleteBusy && setDeleteModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <p style={{ margin: 0, fontSize: 11.5, color: P.muted, lineHeight: 1.45 }}>
              This permanently erases your TradingIceberg account, synced drawings, indicators, alerts, paper-trading records, push tokens, and encrypted broker connections. This action cannot be undone.
            </p>
            <label style={{ fontSize: 11, fontWeight: 700, color: P.textStrong }}>
              Type <code>DELETE</code> to confirm:
            </label>
            <input
              type="text"
              data-testid="mobile-delete-account-confirm-input"
              value={deleteConfirmInput}
              onChange={(e) => setDeleteConfirmInput(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '9px 10px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.inputBg,
                color: P.textStrong,
                fontSize: 13,
                fontWeight: 800,
                outline: 'none',
              }}
            />
            {deleteError && (
              <div style={{ fontSize: 11, fontWeight: 700, color: sem.dangerText }}>{deleteError}</div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteModalOpen(false)}
                style={{
                  flex: 1,
                  padding: '9px 10px',
                  borderRadius: 8,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.text,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="mobile-delete-account-confirm-btn"
                disabled={deleteBusy || deleteConfirmInput.trim().toUpperCase() !== 'DELETE'}
                onClick={() => void handleConfirmDeleteAccount()}
                style={{
                  flex: 1,
                  padding: '9px 10px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: '#DC2626',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: deleteBusy ? 'wait' : 'pointer',
                  opacity: deleteBusy || deleteConfirmInput.trim().toUpperCase() !== 'DELETE' ? 0.5 : 1,
                }}
              >
                {deleteBusy ? 'Deleting...' : 'Delete Forever'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
});
