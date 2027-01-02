import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  BarChart2,
  Camera,
  Check,
  ChevronDown,
  Clock,
  CloudUpload,
  Columns,
  Crosshair,
  FlaskConical,
  FolderOpen,
  Grid2X2,
  LayoutTemplate,
  Link2,
  Lock,
  Pencil,
  Plus,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Rows,
  Search,
  Settings,
  SlidersHorizontal,
  Square,
  Star,
  Trash2,
  Undo2,
  Redo2,
  X,
} from 'lucide-react';
import {
  IndicatorTemplatesModal,
  summarizeIndicatorTemplate,
} from '../chart/IndicatorTemplatesModal';
import { backendClient } from '../../services/backend-client';
import { historicalDataManager } from '../../services/historical-data-manager';
import { useAppStore } from '../../store/useAppStore';
import type { ChartType, Instrument, Timeframe } from '../../types/market';
import {
  TIMEFRAME_UNIT_OPTIONS,
  buildCanonicalTimeframe,
  parseTimeframeInput,
  sortTimeframesAscending,
  type TimeframeUnit,
} from '../../utils/timeframe';
import { UserProfileMenu } from './UserProfileMenu';
import {
  SIMULATION_CATEGORY_TABS,
  getCategoryTabsForExchange,
  filterDiscoveryInstruments,
  formatInstrumentFeedMeta,
  getSymbolAvatar,
} from '../../utils/instrument-discovery';
import { triggerChartScreenshotAction } from '../../utils/chart-screenshot';
import { resolveChartMarketTypeLabel } from '../../utils/liveDataSource';
import {
  SIMULATION_PRACTICE_INSTRUMENTS,
  isSimulationModeActive,
  subscribeSimulationMode,
} from '../../services/simulationFeedEngine';
import {
  filterAuthorizedInstruments,
  getAuthorizedExchangePills,
  getPrimaryConnectedBrokerShortNameForFamily,
  isCatalogByoFilteringEnforced,
  isFamilyAuthorizedForData,
  useByoAuthVersion,
  type AuthorizedExchangePill,
} from '../../services/byoFeedPolicy';
import { sharedCloudSyncClient, DEFAULT_CLOUD_SYNC_URL } from '../../services/cloudSyncClient';
import { sharedCloudBrokerSyncManager } from '../../services/trading/cloudBrokerSyncManager';
import {
  INDIAN_BROKERS_LIST,
  setPrimaryBrokerAccount,
  type IndianBrokerId,
} from '../../services/userBrokerClient';
import { sharedLicenseManager, useLicenseTierKey } from '../../services/licenseManager';
import { LICENSE_FEATURE_CATALOG } from '../../services/licensePolicy';
import { enterSimulationMode } from '../../services/simulationModeController';
import {
  fetchAndBuildLiveExnessInstruments,
  mergeExnessInstrumentsIfChanged,
  mergeExnessInstrumentsIntoCatalog,
} from '../../services/exness/exnessCatalogBuilder';

interface TimeframeGroupDef {
  group: string;
  unitMatcher: (tf: string) => boolean;
  defaultItems: string[];
}

const DEFAULT_TIMEFRAME_GROUPS: readonly TimeframeGroupDef[] = [
  {
    group: 'SECONDS',
    unitMatcher: (tf: string) => tf.endsWith('s'),
    defaultItems: ['1s', '5s', '10s', '15s', '30s', '45s'],
  },
  {
    group: 'MINUTES',
    unitMatcher: (tf: string) => tf.endsWith('m'),
    defaultItems: ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m'],
  },
  {
    group: 'HOURS',
    unitMatcher: (tf: string) => tf.endsWith('h'),
    defaultItems: ['1h', '2h', '3h', '4h', '6h', '12h'],
  },
  {
    group: 'DAYS',
    unitMatcher: (tf: string) => tf.endsWith('D') || tf.endsWith('W') || tf.endsWith('M'),
    defaultItems: ['1D', '1W', '1M', '3M', '6M', '12M'],
  },
  {
    group: 'TICKS',
    unitMatcher: (tf: string) => tf.endsWith('T'),
    defaultItems: ['1T', '10T', '100T', '1000T'],
  },
];

const ChartTypeIcon: React.FC<{ type: ChartType; size?: number }> = ({ type, size = 26 }) => {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 28 28',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.25,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  if (type === 'candlestick') {
    return (
      <svg {...common}>
        {/* TradingView exact 2-candle silhouette: tall left candle + shorter right candle */}
        <line x1="10" y1="3.5" x2="10" y2="8" />
        <rect x="7.75" y="8" width="4.5" height="12" rx="0.5" />
        <line x1="10" y1="20" x2="10" y2="24.5" />
        <line x1="18" y1="5.5" x2="18" y2="10.5" />
        <rect x="15.75" y="10.5" width="4.5" height="7" rx="0.5" />
        <line x1="18" y1="17.5" x2="18" y2="22.5" />
      </svg>
    );
  }
  if (type === 'hollow-candles') {
    return (
      <svg {...common}>
        <line x1="10" y1="3.5" x2="10" y2="8" />
        <rect x="7.75" y="8" width="4.5" height="12" rx="0.5" fill="currentColor" fillOpacity="0.88" />
        <line x1="10" y1="20" x2="10" y2="24.5" />
        <line x1="18" y1="5.5" x2="18" y2="10.5" />
        <rect x="15.75" y="10.5" width="4.5" height="7" rx="0.5" />
        <line x1="18" y1="17.5" x2="18" y2="22.5" />
      </svg>
    );
  }
  if (type === 'volume-candles') {
    return (
      <svg {...common}>
        <line x1="9.5" y1="3.5" x2="9.5" y2="7.5" />
        <rect x="6.25" y="7.5" width="6.5" height="12.5" rx="0.5" />
        <line x1="9.5" y1="20" x2="9.5" y2="24.5" />
        <line x1="19" y1="5.5" x2="19" y2="10.5" />
        <rect x="17" y="10.5" width="4" height="7" rx="0.5" />
        <line x1="19" y1="17.5" x2="19" y2="22.5" />
      </svg>
    );
  }
  if (type === 'line') {
    return (
      <svg {...common}>
        <polyline points="3.5,19.5 10,11.5 15.5,16 24.5,7" />
      </svg>
    );
  }
  if (type === 'footprint') {
    return (
      <svg {...common}>
        <line x1="9" y1="5" x2="9" y2="8.5" />
        <rect x="7" y="8.5" width="4" height="11" rx="0.5" />
        <line x1="9" y1="19.5" x2="9" y2="23" />
        <line x1="14" y1="9" x2="21" y2="9" />
        <line x1="14" y1="14" x2="22.5" y2="14" />
        <line x1="14" y1="19" x2="19.5" y2="19" />
      </svg>
    );
  }
  if (type === 'heikin-ashi') {
    return (
      <svg {...common}>
        <line x1="10" y1="10" x2="10" y2="13" />
        <rect x="7.75" y="13" width="4.5" height="8" rx="0.5" />
        <line x1="10" y1="21" x2="10" y2="23.5" />
        <line x1="18" y1="4.5" x2="18" y2="8" />
        <rect x="15.75" y="8" width="4.5" height="9" rx="0.5" />
        <line x1="18" y1="17" x2="18" y2="20" />
      </svg>
    );
  }
  if (type === 'renko') {
    return (
      <svg {...common}>
        <rect x="5" y="18" width="4.5" height="4.5" rx="0.4" />
        <rect x="9.5" y="13.5" width="4.5" height="4.5" rx="0.4" />
        <rect x="14" y="9" width="4.5" height="4.5" rx="0.4" />
        <rect x="18.5" y="4.5" width="4.5" height="4.5" rx="0.4" />
      </svg>
    );
  }
  if (type === 'line-break') {
    return (
      <svg {...common}>
        <rect x="5.5" y="5.5" width="4.5" height="7.5" rx="0.4" />
        <rect x="11.75" y="10.5" width="4.5" height="12" rx="0.4" />
        <rect x="18" y="7" width="4.5" height="10" rx="0.4" />
      </svg>
    );
  }
  if (type === 'range-bars') {
    return (
      <svg {...common}>
        <line x1="9.5" y1="5.5" x2="9.5" y2="22.5" />
        <line x1="6" y1="5.5" x2="9.5" y2="5.5" />
        <line x1="9.5" y1="22.5" x2="13" y2="22.5" />
        <line x1="18.5" y1="8.5" x2="18.5" y2="19.5" />
        <line x1="15" y1="8.5" x2="18.5" y2="8.5" />
        <line x1="18.5" y1="19.5" x2="22" y2="19.5" />
      </svg>
    );
  }
  if (type === 'tick-bars') {
    return (
      <svg {...common}>
        <line x1="6.5" y1="20" x2="6.5" y2="11" />
        <circle cx="6.5" cy="8.5" r="1.4" fill="currentColor" stroke="none" />
        <line x1="14" y1="22" x2="14" y2="9" />
        <circle cx="14" cy="6.5" r="1.4" fill="currentColor" stroke="none" />
        <line x1="21.5" y1="19" x2="21.5" y2="12" />
        <circle cx="21.5" cy="9.5" r="1.4" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (type === 'point-and-figure') {
    return (
      <svg {...common}>
        <line x1="6.5" y1="6.5" x2="10.5" y2="10.5" />
        <line x1="10.5" y1="6.5" x2="6.5" y2="10.5" />
        <line x1="6.5" y1="12" x2="10.5" y2="16" />
        <line x1="10.5" y1="12" x2="6.5" y2="16" />
        <line x1="6.5" y1="17.5" x2="10.5" y2="21.5" />
        <line x1="10.5" y1="17.5" x2="6.5" y2="21.5" />
        <circle cx="18.5" cy="14" r="2.3" />
        <circle cx="18.5" cy="19.5" r="2.3" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <polyline points="4.5,19.5 10.5,11.5 15.5,15.5 23.5,7.5" />
    </svg>
  );
};

const CHART_TYPES: ReadonlyArray<{ id: ChartType; label: string; short: string; group: string }> = [
  { id: 'candlestick', label: 'Candles', short: 'Candles', group: 'candles' },
  { id: 'hollow-candles', label: 'Hollow candles', short: 'Hollow', group: 'candles' },
  { id: 'volume-candles', label: 'Volume Candles', short: 'Vol Candles', group: 'candles' },
  { id: 'line', label: 'Line', short: 'Line', group: 'line' },
  { id: 'footprint', label: 'Volume footprint', short: 'Footprint', group: 'orderflow' },
  { id: 'heikin-ashi', label: 'Heikin Ashi', short: 'HA', group: 'price' },
  { id: 'renko', label: 'Renko', short: 'Renko', group: 'price' },
  { id: 'line-break', label: 'Line break', short: 'Line break', group: 'price' },
  { id: 'range-bars', label: 'Range', short: 'Range', group: 'price' },
  { id: 'point-and-figure', label: 'Point & Figure', short: 'PnF', group: 'price' },
];

type OpenMenu = null | 'chartType' | 'timeframe' | 'layout' | 'templates';

export const TopToolbar: React.FC = () => {
  const headerRef = useRef<HTMLElement | null>(null);
  const symbolSearchInputRef = useRef<HTMLInputElement | null>(null);
  const resultsListRef = useRef<HTMLDivElement | null>(null);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [templateModalMode, setTemplateModalMode] = useState<'save' | 'manage' | null>(null);
  const [symbolQuery, setSymbolQuery] = useState('');
  const [refreshStatus, setRefreshStatus] = useState<string | null>(null);
  const [pickerInstId, setPickerInstId] = useState<string | null>(null);
  const [customTfNumber, setCustomTfNumber] = useState('3');
  const [customTfUnit, setCustomTfUnit] = useState<TimeframeUnit>('h');
  const [customTfNotice, setCustomTfNotice] = useState<string | null>(null);
  const [tfSearchQuery, setTfSearchQuery] = useState('');
  const [tfEditMode, setTfEditMode] = useState(false);
  const [simModeActive, setSimModeActive] = useState<boolean>(() => isSimulationModeActive());
  useLicenseTierKey();
  const byoAuthVersion = useByoAuthVersion();
  const tfSearchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSimModeActive(isSimulationModeActive());
    return subscribeSimulationMode((next) => setSimModeActive(next));
  }, []);

  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const setMultiChartLayout = useAppStore((s) => s.setMultiChartLayout);
  const multiChartSync = useAppStore((s) => s.multiChartSync);
  const setMultiChartSync = useAppStore((s) => s.setMultiChartSync);
  const isSettingsModalOpen = useAppStore((s) => s.isSettingsModalOpen);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const connectionState = useAppStore((s) => s.connectionState);
  const isWebRuntime =
    typeof window !== 'undefined' &&
    (!window.insiderview || Boolean(window.insiderview.__isWebRuntime));

  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const categoryFilter = useAppStore((s) => s.categoryFilter);
  const selectedExchange = useAppStore((s) => s.selectedExchange);
  const watchlists = useAppStore((s) => s.watchlists);
  const isHeaderSearchOpen = useAppStore((s) => s.isHeaderSearchOpen);
  const headerSearchTargetWatchlistId = useAppStore((s) => s.headerSearchTargetWatchlistId);
  const headerSearchInitialQuery = useAppStore((s) => s.headerSearchInitialQuery);
  const isRefreshingCatalog = useAppStore((s) => s.isRefreshingCatalog);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const activeChartType = useAppStore((s) => s.activeChartType);
  const favoriteTimeframes = useAppStore((s) => s.favoriteTimeframes);
  const customTimeframes = useAppStore((s) => s.customTimeframes);
  const favoriteChartTypes = useAppStore((s) => s.favoriteChartTypes);

  const setSelectedInstrument = useAppStore((s) => s.setSelectedInstrument);
  const setCategoryFilter = useAppStore((s) => s.setCategoryFilter);
  const setSelectedExchange = useAppStore((s) => s.setSelectedExchange);
  const setInstruments = useAppStore((s) => s.setInstruments);
  const setIsRefreshingCatalog = useAppStore((s) => s.setIsRefreshingCatalog);
  const openHeaderSearch = useAppStore((s) => s.openHeaderSearch);
  const closeHeaderSearch = useAppStore((s) => s.closeHeaderSearch);
  const toggleSymbolInWatchlist = useAppStore((s) => s.toggleSymbolInWatchlist);
  const setActiveTimeframe = useAppStore((s) => s.setActiveTimeframe);
  const setActiveChartType = useAppStore((s) => s.setActiveChartType);
  const toggleFavoriteTimeframe = useAppStore((s) => s.toggleFavoriteTimeframe);
  const toggleFavoriteChartType = useAppStore((s) => s.toggleFavoriteChartType);
  const addCustomTimeframe = useAppStore((s) => s.addCustomTimeframe);
  const removeCustomTimeframe = useAppStore((s) => s.removeCustomTimeframe);
  const setFyersSettingsModalOpen = useAppStore((s) => s.setFyersSettingsModalOpen);
  const openBrokerConnectPanel = useAppStore((s) => s.openBrokerConnectPanel);
  const canUndo = useAppStore((s) => s.drawingsHistory.length > 0);
  const canRedo = useAppStore((s) => s.drawingsFuture.length > 0);
  const undoDrawings = useAppStore((s) => s.undoDrawings);
  const redoDrawings = useAppStore((s) => s.redoDrawings);

  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const startReplaySelect = useAppStore((s) => s.startReplaySelect);
  const exitReplay = useAppStore((s) => s.exitReplay);
  const isIndicatorsModalOpen = useAppStore((s) => s.isIndicatorsModalOpen);
  const setIndicatorsModalOpen = useAppStore((s) => s.setIndicatorsModalOpen);
  const indicatorTemplates = useAppStore((s) => s.indicatorTemplates);
  const activeIndicatorTemplateId = useAppStore((s) => s.activeIndicatorTemplateId);
  const applyIndicatorTemplate = useAppStore((s) => s.applyIndicatorTemplate);
  const toggleFavoriteIndicatorTemplate = useAppStore((s) => s.toggleFavoriteIndicatorTemplate);
  const deleteIndicatorTemplate = useAppStore((s) => s.deleteIndicatorTemplate);
  const isCompareModalOpen = useAppStore((s) => s.isCompareModalOpen);
  const setCompareModalOpen = useAppStore((s) => s.setCompareModalOpen);
  const isCompareActive = useAppStore((s) => s.compareOverlayConfig.enabled);
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);
  const sessionFilterMode = useAppStore((s) => s.chartSettings.sessionFilterMode ?? 'ETH');
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLightTheme = appTheme === 'light';
  const [snapshotFlash, setSnapshotFlash] = useState(false);

  const anyMenuOpen = openMenu !== null || isHeaderSearchOpen;

  useEffect(() => {
    if (!anyMenuOpen) {
      setPickerInstId(null);
      return;
    }
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-opens-header-search="true"]')) {
        return;
      }
      if (target?.closest('.symbol-search-modal')) {
        return;
      }
      if (headerRef.current && !headerRef.current.contains(target as Node)) {
        setOpenMenu(null);
        closeHeaderSearch();
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null);
        closeHeaderSearch();
      }
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [anyMenuOpen, closeHeaderSearch]);

  useEffect(() => {
    if (isHeaderSearchOpen) {
      if (headerSearchInitialQuery) {
        setSymbolQuery(headerSearchInitialQuery);
      }
      const el = symbolSearchInputRef.current;
      if (el) {
        el.focus();
        const len = headerSearchInitialQuery ? headerSearchInitialQuery.length : el.value.length;
        try {
          el.setSelectionRange(len, len);
        } catch {
          // ignore
        }
      }
      requestAnimationFrame(() => {
        const elLater = symbolSearchInputRef.current;
        if (elLater) {
          elLater.focus();
          const len = elLater.value.length;
          try {
            elLater.setSelectionRange(len, len);
          } catch {
            // ignore
          }
        }
      });
    } else {
      setSymbolQuery('');
      setPickerInstId(null);
    }
  }, [isHeaderSearchOpen, headerSearchInitialQuery]);

  const activeInstrument = useMemo(
    () =>
      instruments.find((i) => i.id === selectedInstrumentId) ||
      instruments.find((i) => i.symbol === selectedSymbol),
    [instruments, selectedInstrumentId, selectedSymbol],
  );

  const providerInfo = formatInstrumentFeedMeta(activeInstrument);
  const isCrypto247Instrument = useMemo(
    () =>
      resolveChartMarketTypeLabel({
        symbol: activeInstrument?.symbol || selectedSymbol,
        productType: activeInstrument?.productType,
        assetCategory: activeInstrument?.assetCategory,
        provider: activeInstrument?.dataProvider,
      }) === 'CRYPTO',
    [activeInstrument, selectedSymbol],
  );

  const byoCatalogEnforced = useMemo(() => isCatalogByoFilteringEnforced(), [byoAuthVersion]);
  const authorizedExchangePills = useMemo(
    () => getAuthorizedExchangePills(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [byoAuthVersion],
  );
  const [selectedBrokerPillId, setSelectedBrokerPillId] = useState<string | null>(null);
  const hasConnectedBrokers = authorizedExchangePills.length > 0;
  const isNoBrokerCatalog = byoCatalogEnforced && !hasConnectedBrokers && !simModeActive;
  const isSimulationOnlyCatalog = byoCatalogEnforced && !hasConnectedBrokers && simModeActive;

  // Resolve the active brokerId for the current ExchangeFilter when multiple brokers share a family (e.g. FYERS + Dhan)
  const effectiveSelectedBrokerPillId = useMemo(() => {
    const matching = authorizedExchangePills.filter((p) => p.id === selectedExchange);
    if (matching.length === 0) return null;
    if (selectedBrokerPillId && matching.some((p) => p.brokerId === selectedBrokerPillId)) {
      return selectedBrokerPillId;
    }
    return matching.find((p) => p.isPrimary)?.brokerId ?? matching[0].brokerId ?? null;
  }, [authorizedExchangePills, selectedExchange, selectedBrokerPillId]);

  const activeIndianSearchBrokerName = useMemo(() => {
    if (selectedExchange === 'FYERS' && effectiveSelectedBrokerPillId) {
      const matched = authorizedExchangePills.find(
        (p) => p.id === 'FYERS' && p.brokerId === effectiveSelectedBrokerPillId,
      );
      if (matched) return matched.label.replace(/\s*\(.*?\)\s*$/, '').trim();
    }
    return getPrimaryConnectedBrokerShortNameForFamily('INDIAN') || 'FYERS';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedExchange, effectiveSelectedBrokerPillId, authorizedExchangePills, byoAuthVersion]);

  const handleSelectExchangePill = (ex: AuthorizedExchangePill) => {
    setSelectedExchange(ex.id);
    setSelectedBrokerPillId(ex.brokerId ?? null);
    if (ex.id === 'FYERS' && ex.brokerId) {
      const targetId = ex.brokerId.trim().toLowerCase() as IndianBrokerId;
      const isCloudIndian = INDIAN_BROKERS_LIST.some((b) => b.id === targetId);
      const currentPrimary = sharedCloudBrokerSyncManager.getSnapshot()?.activeDataBrokers?.indian;
      if (isCloudIndian && currentPrimary !== targetId) {
        const cs = sharedCloudSyncClient.getState();
        const token = cs.token;
        if (token) {
          void setPrimaryBrokerAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, targetId)
            .then((res) => {
              if (res.ok) {
                historicalDataManager.clear();
                backendClient.invalidateCache();
                return sharedCloudBrokerSyncManager.refresh({ force: true });
              }
              return undefined;
            })
            .catch(() => {});
        }
      }
    }
  };

  const searchableInstruments = useMemo(() => {
    if (isNoBrokerCatalog) return [];
    if (isSimulationOnlyCatalog) return [...SIMULATION_PRACTICE_INSTRUMENTS];
    return filterAuthorizedInstruments(instruments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instruments, isNoBrokerCatalog, isSimulationOnlyCatalog, byoAuthVersion]);

  useEffect(() => {
    if (!byoCatalogEnforced || !hasConnectedBrokers) return;
    if (!authorizedExchangePills.some((p) => p.id === selectedExchange)) {
      setSelectedExchange(authorizedExchangePills[0].id);
    }
  }, [byoCatalogEnforced, hasConnectedBrokers, authorizedExchangePills, selectedExchange, setSelectedExchange]);

  const categoryTabs = useMemo(
    () =>
      isSimulationOnlyCatalog
        ? SIMULATION_CATEGORY_TABS
        : getCategoryTabsForExchange(selectedExchange),
    [isSimulationOnlyCatalog, selectedExchange],
  );

  useEffect(() => {
    if (!categoryTabs.some((tab) => tab.id === categoryFilter)) {
      setCategoryFilter('ALL');
    }
  }, [categoryTabs, categoryFilter, setCategoryFilter]);

  useEffect(() => () => {
    historicalDataManager.cancelHoverPrefetch();
  }, []);

  const dynamicTimeframeGroups = useMemo(() => {
    const defaultSet = new Set(DEFAULT_TIMEFRAME_GROUPS.flatMap((g) => g.defaultItems));
    const customSet = new Set(customTimeframes);
    const extraTimeframes = Array.from(
      new Set<string>([
        ...customTimeframes,
        ...favoriteTimeframes.filter((tf) => !defaultSet.has(tf)),
      ]),
    );
    return DEFAULT_TIMEFRAME_GROUPS.map((grp) => {
      const matchingExtra = extraTimeframes.filter(grp.unitMatcher);
      const allIds = sortTimeframesAscending(
        Array.from(new Set([...grp.defaultItems, ...matchingExtra])),
      );
      return {
        group: grp.group,
        items: allIds.map((id) => ({
          id,
          label: id,
          isCustom: customSet.has(id) || !defaultSet.has(id),
        })),
      };
    });
  }, [customTimeframes, favoriteTimeframes]);

  const [resultsLimit, setResultsLimit] = useState(100);
  const [fyersOptionResults, setFyersOptionResults] = useState<Instrument[]>([]);
  const [fyersOptionTotalMatches, setFyersOptionTotalMatches] = useState(0);
  const [fyersOptionCatalogTotal, setFyersOptionCatalogTotal] = useState(0);
  const [isSearchingFyersOptions, setIsSearchingFyersOptions] = useState(false);

  const shouldQueryFyersOptions =
    isHeaderSearchOpen &&
    !isNoBrokerCatalog &&
    !isSimulationOnlyCatalog &&
    (!byoCatalogEnforced || isFamilyAuthorizedForData('INDIAN')) &&
    selectedExchange === 'FYERS' &&
    (categoryFilter === 'OPTIONS' ||
      (categoryFilter === 'ALL' &&
        symbolQuery.trim().length >= 3 &&
        /\b(?:CE|PE)\b/i.test(symbolQuery)));

  useEffect(() => {
    setResultsLimit(selectedExchange === 'EXNESS_API' ? 1000 : 100);
    if (resultsListRef.current) {
      resultsListRef.current.scrollTop = 0;
    }
  }, [symbolQuery, selectedExchange, categoryFilter, isHeaderSearchOpen]);

  // Hydrate all live Exness Direct API scripts (Forex, Metals, Energies, Indices, Crypto CFDs)
  // whenever the user opens the Search Box with an active Exness Direct API connection.
  useEffect(() => {
    const isTestEnv =
      typeof process !== 'undefined' &&
      (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test');
    if (
      isTestEnv ||
      !isHeaderSearchOpen ||
      isNoBrokerCatalog ||
      isSimulationOnlyCatalog ||
      !isFamilyAuthorizedForData('FOREX')
    ) {
      return;
    }
    let cancelled = false;
    void fetchAndBuildLiveExnessInstruments({ forceRefresh: false })
      .then((live) => {
        if (cancelled || !live || live.desktopInstruments.length === 0) return;
        const next = mergeExnessInstrumentsIfChanged(
          useAppStore.getState().instruments,
          live.desktopInstruments,
        );
        if (next) {
          setInstruments(next);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isHeaderSearchOpen, isNoBrokerCatalog, isSimulationOnlyCatalog, byoAuthVersion, setInstruments]);

  useEffect(() => {
    if (!shouldQueryFyersOptions) {
      setFyersOptionResults([]);
      setFyersOptionTotalMatches(0);
      setIsSearchingFyersOptions(false);
      return;
    }

    let cancelled = false;
    setIsSearchingFyersOptions(true);
    const timer = window.setTimeout(() => {
      void backendClient
        .searchFyersOptions({
          search: symbolQuery.trim(),
          limit: resultsLimit,
        })
        .then((res) => {
          if (cancelled) return;
          setFyersOptionResults(Array.isArray(res.instruments) ? (res.instruments as Instrument[]) : []);
          setFyersOptionTotalMatches(res.totalMatches || 0);
          setFyersOptionCatalogTotal(res.totalCatalog || res.totalMatches || 0);
          setIsSearchingFyersOptions(false);
        })
        .catch(() => {
          if (!cancelled) {
            setIsSearchingFyersOptions(false);
          }
        });
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [shouldQueryFyersOptions, symbolQuery, resultsLimit]);

  const discoveryResults = useMemo(() => {
    if (isNoBrokerCatalog) {
      return { totalMatches: 0, items: [] as Instrument[] };
    }
    const effectiveExchange = isSimulationOnlyCatalog ? 'ALL' : selectedExchange;
    const effectiveLimit =
      effectiveExchange === 'EXNESS_API' ? Math.max(resultsLimit, 1000) : resultsLimit;
    const base = filterDiscoveryInstruments(searchableInstruments, {
      query: symbolQuery,
      exchange: effectiveExchange,
      category: categoryFilter,
      limit: effectiveLimit,
    });

    if (
      !isSimulationOnlyCatalog &&
      selectedExchange === 'FYERS' &&
      categoryFilter === 'OPTIONS' &&
      (!byoCatalogEnforced || isFamilyAuthorizedForData('INDIAN'))
    ) {
      const merged: Instrument[] = [];
      const seenIds = new Set<string>();
      for (const opt of fyersOptionResults) {
        if (!seenIds.has(opt.id)) {
          seenIds.add(opt.id);
          merged.push(opt);
        }
      }
      for (const localInst of base.items) {
        if (!seenIds.has(localInst.id)) {
          seenIds.add(localInst.id);
          merged.push(localInst);
        }
      }
      return {
        totalMatches: Math.max(fyersOptionTotalMatches, merged.length),
        items: merged.slice(0, resultsLimit),
      };
    }

    if (shouldQueryFyersOptions && fyersOptionResults.length > 0) {
      const merged: Instrument[] = [...base.items];
      const seenIds = new Set(merged.map((i) => i.id));
      for (const opt of fyersOptionResults) {
        if (!seenIds.has(opt.id)) {
          seenIds.add(opt.id);
          merged.push(opt);
        }
      }
      return {
        totalMatches: base.totalMatches + fyersOptionTotalMatches,
        items: merged.slice(0, resultsLimit),
      };
    }

    return base;
  }, [
    isNoBrokerCatalog,
    isSimulationOnlyCatalog,
    byoCatalogEnforced,
    searchableInstruments,
    symbolQuery,
    selectedExchange,
    categoryFilter,
    resultsLimit,
    fyersOptionResults,
    fyersOptionTotalMatches,
    shouldQueryFyersOptions,
  ]);

  const targetWatchlist = useMemo(
    () =>
      headerSearchTargetWatchlistId
        ? watchlists.find((w) => w.id === headerSearchTargetWatchlistId) ?? null
        : null,
    [watchlists, headerSearchTargetWatchlistId],
  );

  const handleRefreshCatalog = async () => {
    if (!window.insiderview?.instruments || isRefreshingCatalog) {
      return;
    }
    setIsRefreshingCatalog(true);
    setRefreshStatus(null);
    try {
      const result = await backendClient.refreshInstruments();
      let list: Instrument[] = [];
      if (Array.isArray(result.instruments)) {
        list = result.instruments as Instrument[];
      } else {
        const catalog = await backendClient.fetchInstruments();
        list = catalog.instruments;
      }
      if (isFamilyAuthorizedForData('FOREX')) {
        try {
          const liveExness = await fetchAndBuildLiveExnessInstruments({ forceRefresh: true });
          if (liveExness && liveExness.desktopInstruments.length > 0) {
            list = mergeExnessInstrumentsIntoCatalog(list, liveExness.desktopInstruments);
          }
        } catch {
          // Keep fetched base catalog if Exness Direct refresh transiently fails
        }
      }
      if (list.length > 0) {
        setInstruments(list);
      }
      const errMsg = typeof result.error === 'string' ? result.error : '';
      const count = list.length > 0 ? list.length : typeof result.count === 'number' ? result.count : 0;
      setRefreshStatus(
        errMsg ? `Cached (${count}): ${errMsg}` : `Synced ${count} instruments`,
      );
    } catch (err) {
      setRefreshStatus(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setIsRefreshingCatalog(false);
    }
  };

  const currentChartMeta =
    CHART_TYPES.find((c) => c.id === activeChartType) ?? CHART_TYPES[0];

  useEffect(() => {
    if (openMenu !== 'timeframe') {
      setTfSearchQuery('');
      setTfEditMode(false);
    }
  }, [openMenu]);

  const parsedTfSearch = useMemo(() => {
    const q = tfSearchQuery.trim();
    if (!q) return null;
    return parseTimeframeInput(q);
  }, [tfSearchQuery]);

  const filteredTimeframeGroups = useMemo(() => {
    const q = tfSearchQuery.trim().toLowerCase();
    if (!q) return dynamicTimeframeGroups;
    const parsedCanonical = parsedTfSearch?.canonical.toLowerCase() ?? '';
    return dynamicTimeframeGroups
      .map((grp) => {
        const groupMatches = grp.group.toLowerCase().includes(q);
        const items = groupMatches
          ? grp.items
          : grp.items.filter((item) => {
              const idLower = item.id.toLowerCase();
              return idLower.includes(q) || (parsedCanonical && idLower === parsedCanonical);
            });
        return { ...grp, items };
      })
      .filter((grp) => grp.items.length > 0);
  }, [dynamicTimeframeGroups, tfSearchQuery, parsedTfSearch]);

  const allKnownTimeframeIds = useMemo(
    () => new Set(dynamicTimeframeGroups.flatMap((g) => g.items.map((i) => i.id))),
    [dynamicTimeframeGroups],
  );

  const handleSearchAddTfSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedTfSearch) return;
    const canonical = parsedTfSearch.canonical;
    const isNewCustom = !allKnownTimeframeIds.has(canonical);
    const tfAccess = sharedLicenseManager.checkTimeframeAccess(canonical, isNewCustom);
    if (!tfAccess.allowed) {
      setOpenMenu(null);
      useAppStore.getState().openLicenseModal(tfAccess.featureHint ?? 'customIntervalsHrDayMonth');
      return;
    }
    if (isNewCustom) {
      addCustomTimeframe(canonical);
    }
    setActiveTimeframe(canonical as Timeframe);
    setTfSearchQuery('');
    setOpenMenu(null);
  };

  const handleAddCustomTf = (e: React.FormEvent) => {
    e.preventDefault();
    const numeric = Number(customTfNumber.trim());
    const built = buildCanonicalTimeframe(numeric, customTfUnit);
    if (!built) {
      const unitMeta = TIMEFRAME_UNIT_OPTIONS.find((u) => u.unit === customTfUnit);
      setCustomTfNotice(
        `Enter a whole number between 1 and ${unitMeta?.maxCount ?? 999} for ${unitMeta?.plural ?? 'this unit'}.`,
      );
      return;
    }
    const tfAccess = sharedLicenseManager.checkTimeframeAccess(built.canonical, true);
    if (!tfAccess.allowed) {
      setOpenMenu(null);
      useAppStore.getState().openLicenseModal(tfAccess.featureHint ?? 'customIntervalsHrDayMonth');
      return;
    }
    addCustomTimeframe(built.canonical);
    setActiveTimeframe(built.canonical as Timeframe);
    setCustomTfNotice(`Added & opened ${built.canonical} (${built.label})`);
  };

  return (
    <nav
      ref={headerRef}
      className="top-toolbar"
      data-testid="top-toolbar"
      aria-label="Primary Trading Header"
    >
      {/* Compact Brand Emblem (Icon-only mark placed flush before Symbol Search) */}
      {isWebRuntime ? (
        <a
          href="https://tradingiceberg.com"
          className="toolbar-brand-emblem"
          data-testid="toolbar-brand-emblem"
          title="TradingIceberg"
          aria-label="TradingIceberg Home"
        >
          <img
            src="./brand-emblem.png"
            alt="TradingIceberg"
            width={22}
            height={22}
            className="toolbar-brand-emblem-img"
          />
          <span
            className="toolbar-brand-conn-dot"
            data-state={connectionState}
            title={`Backend: ${connectionState}`}
          />
        </a>
      ) : (
        <div
          className="toolbar-brand-emblem"
          data-testid="toolbar-brand-emblem"
          title="TradingIceberg"
        >
          <img
            src="./brand-emblem.png"
            alt="TradingIceberg"
            width={22}
            height={22}
            className="toolbar-brand-emblem-img"
          />
          <span
            className="toolbar-brand-conn-dot"
            data-state={connectionState}
            title={`Backend: ${connectionState}`}
          />
        </div>
      )}
      <span className="toolbar-brand-sep" aria-hidden="true" />

      {/* Return-to-Chart button only when viewing a dedicated full-screen workspace (Options / Scanner / Journal / Calendar / COT) */}
      {activeWorkspace !== 'chart' && (
        <div className="workspace-nav-group" role="tablist" aria-label="Return to Chart Workspace">
          <button
            type="button"
            role="tab"
            aria-selected={false}
            data-testid="workspace-nav-chart"
            className="workspace-nav-btn"
            onClick={() => {
              closeHeaderSearch();
              setOpenMenu(null);
              if (typeof window !== 'undefined' && Boolean(window.insiderview?.__isWebRuntime)) {
                try {
                  const u = new URL(window.location.href);
                  if (u.searchParams.has('view') || u.searchParams.has('openOptionChain')) {
                    u.searchParams.delete('view');
                    u.searchParams.delete('openOptionChain');
                    u.searchParams.delete('underlying');
                    u.searchParams.delete('provider');
                    u.searchParams.delete('expiry');
                    u.searchParams.delete('popout');
                    const qs = u.searchParams.toString();
                    window.history.replaceState(null, '', qs ? `${u.pathname}?${qs}` : u.pathname);
                  }
                  if (window.name && window.name.startsWith('ti_workspace_')) {
                    window.name = '';
                  }
                } catch {
                  // ignore history errors
                }
              }
              setActiveWorkspace('chart');
              const state = useAppStore.getState();
              const currentTab = state.chartTabs.find((t) => t.id === state.activeTabId);
              if (
                currentTab?.tabType === 'option-chain' ||
                currentTab?.tabType === 'scanner' ||
                currentTab?.tabType === 'journal' ||
                currentTab?.tabType === 'calendar' ||
                currentTab?.tabType === 'cot'
              ) {
                const firstChartTab = state.chartTabs.find(
                  (t) =>
                    t.tabType !== 'option-chain' &&
                    t.tabType !== 'scanner' &&
                    t.tabType !== 'journal' &&
                    t.tabType !== 'calendar' &&
                    t.tabType !== 'cot',
                );
                if (firstChartTab) {
                  state.setActiveChartTab(firstChartTab.id);
                } else {
                  state.addChartTab({ tabType: 'chart' });
                }
              }
            }}
            aria-label="Back to Chart Workspace"
            title="Return to Candlestick Chart Workspace"
            style={{ padding: '0 10px', gap: 5 }}
          >
            <ArrowLeft size={13} />
            <BarChart2 size={14} />
            <span style={{ fontSize: 12, fontWeight: 600 }}>Back to Chart</span>
          </button>
        </div>
      )}

      {activeWorkspace === 'chart' ? (
        <>
          {/* B. Symbol Search & Instrument Discovery */}
      <div className="header-dropdown-wrap">
        <button
          type="button"
          className={`toolbar-symbol-pill ${isHeaderSearchOpen ? 'open' : ''}`}
          data-testid="active-symbol-pill"
          title="Search instruments by feed, market, symbol, or name"
          onClick={() => {
            setOpenMenu(null);
            if (isHeaderSearchOpen) {
              closeHeaderSearch();
            } else {
              openHeaderSearch(null);
            }
          }}
        >
          <Search size={16} className="muted-icon" />
          <span className="symbol-pill-text">{selectedSymbol}</span>
          <ChevronDown size={15} className="muted-icon" />
        </button>

        {isHeaderSearchOpen && (
          <div
            className="symbol-search-modal-backdrop"
            onClick={closeHeaderSearch}
          >
            <div
              className="symbol-popover symbol-search-modal"
              data-testid="symbol-search-dropdown"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header: Title and Close Button */}
              <div className="symbol-search-modal-header">
                <span className="symbol-search-modal-title">Symbol search</span>
                <button
                  type="button"
                  className="symbol-search-modal-close"
                  onClick={closeHeaderSearch}
                  aria-label="Close symbol search dialog"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Search Bar with Orange Border */}
              <div className="popover-search-row">
                <Search size={14} className="search-bar-icon" />
                <input
                  ref={symbolSearchInputRef}
                  type="text"
                  autoFocus={!isNoBrokerCatalog}
                  disabled={isNoBrokerCatalog}
                  placeholder={
                    isNoBrokerCatalog
                      ? 'Connect a broker first to search live symbols'
                      : isSimulationOnlyCatalog
                        ? 'Search synthetic practice symbols (BTCUSDT, XAUUSD, NIFTY...)'
                        : 'Symbol, ISIN, or CUSIP'
                  }
                  value={symbolQuery}
                  onChange={(e) => setSymbolQuery(e.target.value)}
                  data-testid="header-symbol-search-input"
                  className="popover-search-input"
                />
                {symbolQuery && (
                  <button
                    type="button"
                    className="icon-clear-btn"
                    onClick={() => setSymbolQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={13} />
                  </button>
                )}
                {!isNoBrokerCatalog && !isSimulationOnlyCatalog && (
                  <button
                    type="button"
                    className="watchlist-refresh-btn header-refresh-btn"
                    data-testid="header-catalog-refresh-btn"
                    onClick={() => void handleRefreshCatalog()}
                    disabled={isRefreshingCatalog}
                    title="Refresh connected broker catalog"
                    aria-label="Refresh connected broker catalog"
                  >
                    <RefreshCw size={13} className={isRefreshingCatalog ? 'spin-icon' : ''} />
                  </button>
                )}
              </div>

              {refreshStatus && !isNoBrokerCatalog && !isSimulationOnlyCatalog && (
                <div className="watchlist-sync-note" data-testid="header-refresh-status">
                  {refreshStatus}
                </div>
              )}

              {isNoBrokerCatalog ? (
                <div
                  data-testid="symbol-search-no-broker-empty"
                  style={{
                    margin: '12px 0 8px',
                    padding: '28px 20px',
                    borderRadius: 12,
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-canvas)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    textAlign: 'center',
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 12,
                      background: 'rgba(41, 98, 255, 0.14)',
                      color: '#3B82F6',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    <Link2 size={20} />
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
                    No Broker Connected
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      color: 'var(--text-secondary)',
                      maxWidth: 420,
                      lineHeight: 1.5,
                    }}
                  >
                    TradingIceberg operates in strict Bring-Your-Own-Broker mode. Connect your personal
                    broker (FYERS, Dhan, Zerodha, Upstox, MT5, cTrader, CoinDCX, or Binance) to
                    load its symbols and live market feed — or preview synthetic instruments in
                    Simulation Mode.
                  </div>
                  <div style={{ display: 'flex', gap: 10, marginTop: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button
                      type="button"
                      data-testid="symbol-search-connect-broker-btn"
                      onClick={() => {
                        closeHeaderSearch();
                        openBrokerConnectPanel();
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '8px 16px',
                        borderRadius: 7,
                        border: 'none',
                        background: '#2962FF',
                        color: '#FFFFFF',
                        fontSize: 12.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <Link2 size={14} />
                      <span>Connect Broker</span>
                    </button>
                    <button
                      type="button"
                      data-testid="symbol-search-try-sim-btn"
                      onClick={() => {
                        enterSimulationMode();
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '8px 14px',
                        borderRadius: 7,
                        border: '1px solid rgba(245, 158, 11, 0.5)',
                        background: 'rgba(245, 158, 11, 0.14)',
                        color: '#F59E0B',
                        fontSize: 12.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <FlaskConical size={14} />
                      <span>Try Simulation Mode</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Provider / Exchange Selection Pills (strictly connected brokers only, or Simulation pill) */}
                  <div className="exchange-filter-row" data-testid="exchange-filter-row" role="group" aria-label="Provider filters">
                    {isSimulationOnlyCatalog ? (
                      <button
                        type="button"
                        className="exchange-pill active"
                        data-testid="exchange-pill-simulation"
                      >
                        Simulation (Synthetic)
                      </button>
                    ) : (
                      authorizedExchangePills.map((ex, idx) => {
                        const isFirstForExchange =
                          authorizedExchangePills.findIndex((p) => p.id === ex.id) === idx;
                        const isActivePill =
                          selectedExchange === ex.id &&
                          (!ex.brokerId || effectiveSelectedBrokerPillId === ex.brokerId);
                        const pillTestId =
                          !isFirstForExchange && ex.brokerId
                            ? `exchange-pill-${ex.brokerId.toLowerCase()}`
                            : `exchange-pill-${ex.id.toLowerCase()}`;
                        return (
                          <button
                            key={`${ex.id}:${ex.brokerId || 'default'}`}
                            type="button"
                            className={`exchange-pill ${isActivePill ? 'active' : ''}`}
                            data-testid={pillTestId}
                            data-broker-id={ex.brokerId}
                            onClick={() => handleSelectExchangePill(ex)}
                          >
                            {ex.label}
                          </button>
                        );
                      })
                    )}
                    {byoCatalogEnforced && (
                      <button
                        type="button"
                        className="exchange-pill"
                        data-testid="symbol-search-add-broker-pill"
                        onClick={() => {
                          closeHeaderSearch();
                          openBrokerConnectPanel();
                        }}
                        style={{
                          marginLeft: 'auto',
                          borderStyle: 'dashed',
                          color: '#3B82F6',
                        }}
                      >
                        + Connect Broker
                      </button>
                    )}
                  </div>

                  {isSimulationOnlyCatalog && (
                    <div
                      data-testid="simulation-search-banner"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 12px',
                        background: 'rgba(245, 158, 11, 0.12)',
                        border: '1px solid rgba(245, 158, 11, 0.35)',
                        borderRadius: '8px',
                        fontSize: '11px',
                      }}
                    >
                      <span style={{ color: 'var(--text-primary)' }}>
                        Simulation Mode — Synthetic practice symbols only (not real broker data).
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          closeHeaderSearch();
                          openBrokerConnectPanel();
                        }}
                        style={{
                          background: '#2962FF',
                          border: 'none',
                          borderRadius: '4px',
                          color: '#ffffff',
                          padding: '3px 8px',
                          fontSize: '10.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Connect Live Broker
                      </button>
                    </div>
                  )}

                  {!isSimulationOnlyCatalog &&
                    selectedExchange === 'FYERS' &&
                    (!byoCatalogEnforced || isFamilyAuthorizedForData('INDIAN')) && (
                      <div
                        className="fyers-search-banner"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 12px',
                          background: 'rgba(59, 130, 246, 0.08)',
                          border: '1px solid rgba(59, 130, 246, 0.25)',
                          borderRadius: '8px',
                          fontSize: '11px',
                        }}
                      >
                        <span style={{ color: 'var(--text-primary)' }}>
                          {activeIndianSearchBrokerName} Connected Feed (NSE &amp; BSE Historical &amp; Live Data)
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (
                              effectiveSelectedBrokerPillId === 'fyers' &&
                              typeof window !== 'undefined' &&
                              Boolean((window as unknown as { electronAPI?: unknown }).electronAPI)
                            ) {
                              setFyersSettingsModalOpen(true);
                            } else {
                              closeHeaderSearch();
                              openBrokerConnectPanel();
                            }
                          }}
                          style={{
                            background: '#3b82f6',
                            border: 'none',
                            borderRadius: '4px',
                            color: '#ffffff',
                            padding: '2px 8px',
                            fontSize: '10px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Manage
                        </button>
                      </div>
                    )}

                  {/* Category Filter Pills (Rounded Pills) */}
                  <div className="category-tabs discovery-category-tabs" role="tablist" aria-label="Market filters">
                    {categoryTabs.map((tab) => {
                      const displayLabel = tab.id === 'FOREX' ? 'Forex & CFD' : tab.label;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={categoryFilter === tab.id}
                          className={`category-tab ${categoryFilter === tab.id ? 'active' : ''}`}
                          data-testid={`category-tab-${tab.id.toLowerCase()}`}
                          onClick={() => setCategoryFilter(tab.id)}
                        >
                          {displayLabel}
                        </button>
                      );
                    })}
                  </div>

                  {/* Discovery Meta Status Row */}
                  <div className="discovery-meta-row">
                    <span data-testid="header-discovery-count">
                      {isSimulationOnlyCatalog
                        ? `${discoveryResults.totalMatches} / ${searchableInstruments.length} synthetic symbols`
                        : selectedExchange === 'FYERS' &&
                            categoryFilter === 'OPTIONS' &&
                            fyersOptionCatalogTotal > 0
                          ? `${discoveryResults.totalMatches} / ${fyersOptionCatalogTotal} options`
                          : `${discoveryResults.totalMatches} / ${searchableInstruments.length} instruments`}
                    </span>
                    {targetWatchlist && (
                      <span className="discovery-target-pill" data-testid="header-target-watchlist-badge">
                        Target: {targetWatchlist.name}
                      </span>
                    )}
                  </div>

                  {/* Symbol Results List */}
                  <div
                    ref={resultsListRef}
                    className="symbol-results-list"
                    onScroll={(e) => {
                      const target = e.currentTarget;
                      if (
                        target.scrollTop + target.clientHeight >= target.scrollHeight - 120 &&
                        discoveryResults.items.length < discoveryResults.totalMatches
                      ) {
                        setResultsLimit((prev) => prev + 100);
                      }
                    }}
                  >
                    {discoveryResults.items.length === 0 ? (
                      <div className="popover-empty">
                        {isSearchingFyersOptions
                          ? 'Searching NSE F&O option strikes...'
                          : 'No matching instruments for selected filters.'}
                      </div>
                    ) : (
                      discoveryResults.items.map((inst) => {
                    const feedMeta = formatInstrumentFeedMeta(inst, {
                      indianBrokerName: activeIndianSearchBrokerName,
                    });
                    const isActive = inst.id === selectedInstrumentId;
                    const isInTarget = Boolean(targetWatchlist?.symbols.includes(inst.id));
                    const isInAnyWatchlist = watchlists.some((w) => w.symbols.includes(inst.id));
                    const isPickerOpen = pickerInstId === inst.id;
                    const avatar = getSymbolAvatar(inst);

                    return (
                      <div key={inst.id} className="symbol-result-wrap">
                        <div className={`symbol-result-row ${isActive ? 'active' : ''}`}>
                          <button
                            type="button"
                            className="symbol-result-open-btn"
                            data-testid={`header-search-result-${inst.id}`}
                            data-instrument-id={inst.id}
                            onClick={() => {
                              setSelectedInstrument(inst);
                              if (
                                ((inst.productType as string) === 'OPTIONS' ||
                                  inst.assetCategory === 'OPTIONS') &&
                                ['1D', '1d', '1W', '1w', '1M', '12M'].includes(activeTimeframe)
                              ) {
                                setActiveTimeframe('5m');
                              }
                              setSymbolQuery('');
                              closeHeaderSearch();
                            }}
                          >
                            {/* Circular 2-letter Avatar Badge */}
                            <div
                              className="symbol-avatar-badge"
                              style={{ backgroundColor: avatar.bg }}
                              aria-hidden="true"
                            >
                              {avatar.text}
                            </div>

                            {/* 2-Line Header Info */}
                            <div className="symbol-result-main">
                              <div className="symbol-row-title">
                                <span className="symbol-code">{inst.symbol}</span>
                                <span className="symbol-meta-sep">·</span>
                                <span className="symbol-meta-provider">{feedMeta.provider}</span>
                              </div>
                              <div className="symbol-row-subtitle">
                                <span className="symbol-name">{inst.displayName}</span>
                                <span className="symbol-meta-sep">·</span>
                                <span className="symbol-badge-text">{feedMeta.badgeText}</span>
                                <span className="symbol-meta-sep">·</span>
                                <span className="symbol-asset-class">
                                  {inst.productType === 'FOREX' || inst.assetCategory === 'FOREX'
                                    ? 'Forex & CFD'
                                    : inst.assetCategory || feedMeta.product}
                                </span>
                              </div>
                            </div>
                          </button>

                          {/* TradingView-Style Quick Add/Remove (+) / (✓) Button */}
                          <button
                            type="button"
                            className={`header-add-wl-btn ${isInTarget || isInAnyWatchlist ? 'saved' : ''} ${
                              isInTarget ? 'in-target' : ''
                            }`}
                            data-testid={`header-add-watchlist-${inst.id}`}
                            aria-label={`Add ${inst.symbol} (${feedMeta.badgeText}) to Watchlist`}
                            title={
                              targetWatchlist
                                ? isInTarget
                                  ? `Remove from ${targetWatchlist.name}`
                                  : `Add to ${targetWatchlist.name}`
                                : isInAnyWatchlist
                                ? 'In Watchlist (Click to change)'
                                : 'Add to Watchlist'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              if (targetWatchlist) {
                                toggleSymbolInWatchlist(targetWatchlist.id, inst.id);
                              } else {
                                setPickerInstId((prev) => (prev === inst.id ? null : inst.id));
                              }
                            }}
                          >
                            {targetWatchlist ? (
                              isInTarget ? (
                                <Check size={16} strokeWidth={2.5} color="#10b981" />
                              ) : (
                                <Plus size={16} strokeWidth={2} />
                              )
                            ) : isInAnyWatchlist ? (
                              <Check size={16} strokeWidth={2.5} color="#10b981" />
                            ) : (
                              <Plus size={16} strokeWidth={2} />
                            )}
                          </button>
                        </div>

                        {/* Destination Watchlist Picker Dropdown */}
                        {isPickerOpen && (
                          <div
                            className="header-watchlist-picker"
                            data-testid={`header-watchlist-picker-${inst.id}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="picker-label">Choose Watchlist:</span>
                            <div className="picker-list">
                              {watchlists.map((wl) => {
                                const alreadyAdded = wl.symbols.includes(inst.id);
                                const isPreferred = wl.id === headerSearchTargetWatchlistId;
                                return (
                                  <button
                                    key={wl.id}
                                    type="button"
                                    className={`picker-dest-btn ${alreadyAdded ? 'added' : ''} ${
                                      isPreferred ? 'preferred' : ''
                                    }`}
                                    data-testid={`header-watchlist-dest-${wl.id}`}
                                    onClick={() => {
                                      toggleSymbolInWatchlist(wl.id, inst.id);
                                    }}
                                  >
                                    {alreadyAdded ? (
                                      <Check size={11} />
                                    ) : (
                                      <Plus size={11} />
                                    )}
                                    <span>
                                      {wl.name} ({wl.symbols.length})
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* TradingView-Style Circular '+' Compare / Add Symbol Icon Button (right beside Symbol Pill) */}
      <button
        type="button"
        className={`toolbar-icon-action tv-compare-icon-btn ${isCompareModalOpen || isCompareActive ? 'active' : ''}`}
        data-testid="header-compare-btn"
        onClick={() => {
          closeHeaderSearch();
          setOpenMenu(null);
          setCompareModalOpen(true);
        }}
        title="Compare or Add Symbol"
        aria-label="Compare or add symbol"
        style={{
          color:
            isCompareModalOpen || isCompareActive
              ? isLightTheme
                ? '#2962FF'
                : '#5B9CF6'
              : undefined,
          background:
            isCompareModalOpen || isCompareActive
              ? isLightTheme
                ? '#E3EFFD'
                : 'rgba(41, 98, 255, 0.22)'
              : undefined,
        }}
      >
        <PlusCircle size={18} strokeWidth={1.45} style={{ width: 18, height: 18 }} />
      </button>

      {/* C. Broker / Provider Display (Hidden from visual UI per user request; kept in DOM for test contracts) */}
      <div
        className={`header-provider-display ${
          providerInfo.isLiveSupported ? 'live' : 'catalog'
        }`}
        data-testid="header-provider-badge"
        style={{ display: 'none' }}
        title={
          providerInfo.isLiveSupported
            ? `Active feed: ${providerInfo.provider} ${providerInfo.product}`
            : `${providerInfo.provider} integration scheduled for Phase 4`
        }
      >
        <span className="provider-main">{providerInfo.provider}</span>
        <span className="provider-sep">·</span>
        <span className="provider-type">{providerInfo.product}</span>
      </div>

      {/* D. Timeframe Favorites Strip + Right-End TradingView Dropdown Arrow (Zero duplicate active TF) */}
      <div className="header-dropdown-wrap header-timeframe-wrap">
        {(() => {
          const customSet = new Set(customTimeframes);
          const combined = sortTimeframesAscending(
            Array.from(new Set<string>(favoriteTimeframes)),
          );
          const hasPinnedTfs = combined.length > 0;
          const activeInCombined = combined.includes(activeTimeframe);

          return (
            <>
              {hasPinnedTfs && (
                <div className="tf-slider-wrapper">
                  <div
                    className="quick-access-strip tf-quick-access-strip"
                    data-testid="favorite-timeframes-strip"
                    role="group"
                    aria-label="Favorite Timeframes"
                    onWheel={(e) => {
                      const strip = e.currentTarget;
                      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
                      if (delta !== 0) {
                        strip.scrollLeft += delta;
                      }
                    }}
                  >
                    {combined.map((tf) => {
                      const isCustom = customSet.has(tf);
                      return (
                        <button
                          key={tf}
                          type="button"
                          className={`tf-btn quick tf-fav-btn ${isCustom ? 'custom ' : ''}${activeTimeframe === tf ? 'active' : ''}`}
                          data-favorite="true"
                          data-testid={isCustom ? `quick-custom-tf-${tf}` : undefined}
                          title={`${tf} (Right-click to unpin)`}
                          onClick={() => {
                            historicalDataManager.cancelHoverPrefetch();
                            setActiveTimeframe(tf as Timeframe);
                          }}
                          onMouseEnter={() => {
                            if (tf === activeTimeframe) return;
                            const st = useAppStore.getState();
                            historicalDataManager.prefetchSeriesOnHover({
                              instrumentId: st.selectedInstrumentId || undefined,
                              symbol: st.selectedSymbol,
                              timeframe: tf as Timeframe,
                              limit: 200,
                              isReplayActive: () => useAppStore.getState().isReplayActive,
                            });
                          }}
                          onMouseLeave={() => {
                            if (useAppStore.getState().activeTimeframe !== tf) {
                              historicalDataManager.cancelHoverPrefetch();
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            toggleFavoriteTimeframe(tf as Timeframe);
                          }}
                        >
                          {tf}
                        </button>
                      );
                    })}
                    {!activeInCombined && (
                      <button
                        type="button"
                        className="tf-btn quick tf-fav-btn active"
                        title={`Active timeframe: ${activeTimeframe}`}
                        onClick={() => {
                          closeHeaderSearch();
                          setOpenMenu((m) => (m === 'timeframe' ? null : 'timeframe'));
                        }}
                      >
                        {activeTimeframe}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <button
                type="button"
                className={`tf-btn dropdown-trigger ${
                  hasPinnedTfs ? 'tv-chart-type-arrow-btn tv-tf-arrow-btn' : 'tf-trigger-btn'
                } ${openMenu === 'timeframe' ? 'active open' : ''}`}
                data-testid="timeframe-dropdown-btn"
                onClick={() => {
                  closeHeaderSearch();
                  setOpenMenu((m) => (m === 'timeframe' ? null : 'timeframe'));
                }}
                title={`Select Timeframe (${activeTimeframe})`}
                aria-label={`Select Timeframe: ${activeTimeframe}`}
              >
                {!hasPinnedTfs && <span>{activeTimeframe}</span>}
                <ChevronDown
                  size={13}
                  strokeWidth={1.7}
                  className={`tv-chart-type-chevron ${openMenu === 'timeframe' ? 'open' : ''}`}
                />
              </button>
            </>
          );
        })()}

        {openMenu === 'timeframe' && (
          <div
            className={`header-popover timeframe-popover ${tfEditMode ? 'edit-mode' : ''}`}
            data-testid="timeframe-menu"
          >
            <div className="tf-popover-header">
              <span className="tf-popover-title">Chart interval</span>
              <button
                type="button"
                className={`tf-edit-toggle-btn ${tfEditMode ? 'active' : ''}`}
                data-testid="tf-edit-toggle"
                title={tfEditMode ? 'Done customizing favorites' : 'Customize favorites & intervals'}
                aria-label="Customize chart intervals"
                onClick={() => setTfEditMode((v) => !v)}
              >
                <Pencil size={14} strokeWidth={1.8} />
              </button>
            </div>

            <form onSubmit={handleSearchAddTfSubmit} className="tf-search-add-form">
              <input
                ref={tfSearchInputRef}
                type="text"
                value={tfSearchQuery}
                onChange={(e) => setTfSearchQuery(e.target.value)}
                placeholder="Search or add: 5s, 5m, 2h, 100T"
                data-testid="tf-search-add-input"
                aria-label="Search or add chart interval"
                className="tf-search-add-input"
              />
              {parsedTfSearch && (
                <button
                  type="submit"
                  className="tf-search-add-pill"
                  data-testid="tf-search-add-submit"
                  title={`Switch to ${parsedTfSearch.canonical} (${parsedTfSearch.label})`}
                >
                  <Plus size={12} />
                  <span>
                    {allKnownTimeframeIds.has(parsedTfSearch.canonical)
                      ? `Open ${parsedTfSearch.canonical}`
                      : `Add ${parsedTfSearch.canonical} (${parsedTfSearch.label})`}
                  </span>
                </button>
              )}
            </form>

            {filteredTimeframeGroups.map((grp) => (
              <div
                key={grp.group}
                className="tf-group-block"
                data-testid={`tf-group-${grp.group.toLowerCase()}`}
              >
                <div className="popover-section-title">{grp.group}</div>
                <div className="tf-group-grid">
                  {grp.items.map((item) => {
                    const isSelected = activeTimeframe === item.id;
                    const isFav = favoriteTimeframes.includes(item.id as Timeframe);
                    const tfAccess = sharedLicenseManager.checkTimeframeAccess(
                      item.id,
                      Boolean(item.isCustom),
                    );
                    const tfLockedTier =
                      !tfAccess.allowed && tfAccess.featureHint
                        ? LICENSE_FEATURE_CATALOG[tfAccess.featureHint]?.requiredTier ?? 'PRO'
                        : !tfAccess.allowed
                          ? 'PRO'
                          : null;
                    return (
                      <div
                        key={item.id}
                        className={`tf-grid-cell ${isSelected ? 'active' : ''} ${isFav ? 'is-fav' : ''} ${item.isCustom ? 'is-custom' : ''}`}
                      >
                        <button
                          type="button"
                          className="tf-cell-btn"
                          data-testid={`tf-option-${item.id}`}
                          title={
                            tfLockedTier
                              ? `${item.label} (${tfLockedTier} Plan)`
                              : `Switch to ${item.label}`
                          }
                          onClick={() => {
                            if (!tfAccess.allowed) {
                              setOpenMenu(null);
                              useAppStore
                                .getState()
                                .openLicenseModal(tfAccess.featureHint ?? 'customIntervalsMinute');
                              return;
                            }
                            setActiveTimeframe(item.id as Timeframe);
                            setOpenMenu(null);
                          }}
                        >
                          <span>{item.label}</span>
                          {tfLockedTier && (
                            <span
                              data-testid={`tf-lock-badge-${item.id}`}
                              style={{
                                marginLeft: 4,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                                fontSize: 8.5,
                                fontWeight: 800,
                                padding: '0.5px 4px',
                                borderRadius: 3,
                                background:
                                  tfLockedTier === 'PRO'
                                    ? 'rgba(245, 158, 11, 0.16)'
                                    : 'rgba(56, 189, 248, 0.16)',
                                color: tfLockedTier === 'PRO' ? '#F59E0B' : '#38BDF8',
                              }}
                            >
                              <Lock size={8} strokeWidth={2.5} />
                              {tfLockedTier}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          className={`tf-star-btn ${isFav ? 'fav' : ''}`}
                          data-testid={`tf-star-${item.id}`}
                          aria-label={`Favorite ${item.label}`}
                          title={isFav ? 'Remove favorite' : 'Add favorite'}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFavoriteTimeframe(item.id as Timeframe);
                          }}
                        >
                          <Star
                            size={11}
                            strokeWidth={2}
                            fill={isFav ? 'currentColor' : 'none'}
                          />
                        </button>
                        {item.isCustom && (
                          <button
                            type="button"
                            className="tf-custom-remove-btn"
                            data-testid={`remove-custom-tf-${item.id}`}
                            aria-label={`Remove custom timeframe ${item.id}`}
                            title={`Remove ${item.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeCustomTimeframe(item.id);
                            }}
                          >
                            <X size={10} strokeWidth={2.4} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            <div className="tf-group-block tf-custom-builder-block">
              <div className="popover-section-title">CUSTOM INTERVAL</div>
              <form onSubmit={handleAddCustomTf} className="custom-tf-form">
                <input
                  type="number"
                  min={1}
                  max={
                    TIMEFRAME_UNIT_OPTIONS.find((u) => u.unit === customTfUnit)?.maxCount ?? 365
                  }
                  step={1}
                  placeholder="1"
                  value={customTfNumber}
                  onChange={(e) => setCustomTfNumber(e.target.value)}
                  data-testid="custom-tf-number"
                  aria-label="Custom timeframe number"
                  className="popover-input custom-tf-num-input"
                />
                <select
                  value={customTfUnit}
                  onChange={(e) => setCustomTfUnit(e.target.value as TimeframeUnit)}
                  data-testid="custom-tf-unit"
                  aria-label="Custom timeframe unit"
                  className="popover-input custom-tf-unit-select"
                >
                  {TIMEFRAME_UNIT_OPTIONS.map((opt) => (
                    <option key={opt.unit} value={opt.unit}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="tf-btn active custom-tf-add-btn"
                  data-testid="custom-tf-submit"
                  aria-label="Add custom timeframe"
                >
                  <Plus size={14} />
                  <span>Add</span>
                </button>
              </form>
              {customTfNotice && <div className="custom-tf-notice">{customTfNotice}</div>}
            </div>
          </div>
        )}
      </div>

      <div className="toolbar-divider" />

      {/* E. Chart Type Favorites Strip + Right-End TradingView Dropdown Arrow (Exact Image 1 & 2 Layout) */}
      <div className="header-dropdown-wrap tv-chart-type-wrap" style={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
        {favoriteChartTypes.length > 0 && (
          <div className="quick-access-strip tv-chart-type-strip" role="group" aria-label="Favorite Chart Types">
            {CHART_TYPES.filter((ct) => favoriteChartTypes.includes(ct.id)).map((ct) => (
              <button
                key={ct.id}
                type="button"
                data-testid={`chart-type-btn-${ct.id}`}
                data-favorite="true"
                className={`tf-btn quick icon-only tv-chart-type-btn ${activeChartType === ct.id ? 'active' : ''}`}
                title={`${ct.label} (Favorite)`}
                aria-label={ct.label}
                onClick={() => {
                  const chartAccess = sharedLicenseManager.checkChartTypeAccess(ct.id, {
                    instrumentId: selectedInstrumentId,
                    symbol: selectedSymbol,
                  });
                  if (!chartAccess.allowed) {
                    useAppStore.getState().openLicenseModal(chartAccess.featureHint ?? 'footprint');
                    return;
                  }
                  setActiveChartType(ct.id);
                }}
              >
                <ChartTypeIcon type={ct.id} size={26} />
              </button>
            ))}
            {!favoriteChartTypes.includes(activeChartType) && (
              <button
                type="button"
                className="tf-btn quick icon-only tv-chart-type-btn active"
                title={currentChartMeta.label}
                aria-label={currentChartMeta.label}
                onClick={() => {
                  closeHeaderSearch();
                  setOpenMenu((m) => (m === 'chartType' ? null : 'chartType'));
                }}
              >
                <ChartTypeIcon type={activeChartType} size={26} />
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          className={`tf-btn dropdown-trigger icon-only-trigger ${
            favoriteChartTypes.length > 0 ? 'tv-chart-type-arrow-btn' : 'tv-chart-type-trigger'
          } ${openMenu === 'chartType' ? 'active open' : ''}`}
          data-testid="chart-type-dropdown-btn"
          onClick={() => {
            closeHeaderSearch();
            setOpenMenu((m) => (m === 'chartType' ? null : 'chartType'));
          }}
          title={`Select Chart Type (${currentChartMeta.label})`}
          aria-label={`Select Chart Type: ${currentChartMeta.label}`}
        >
          {favoriteChartTypes.length > 0 ? (
            <ChevronDown
              size={13}
              strokeWidth={1.7}
              className={`tv-chart-type-chevron ${openMenu === 'chartType' ? 'open' : ''}`}
            />
          ) : (
            <ChartTypeIcon type={activeChartType} size={26} />
          )}
        </button>

        {openMenu === 'chartType' && (
          <div className="header-popover menu-popover chart-type-popover" data-testid="chart-type-menu">
            {CHART_TYPES.map((ct, idx) => {
              const prevGroup = idx > 0 ? CHART_TYPES[idx - 1].group : ct.group;
              const isNewGroup = idx > 0 && ct.group !== prevGroup;
              const isFav = favoriteChartTypes.includes(ct.id);
              const isSelected = activeChartType === ct.id;
              const ctAccess = sharedLicenseManager.checkChartTypeAccess(ct.id, {
                instrumentId: selectedInstrumentId,
                symbol: selectedSymbol,
              });
              const ctLockedTier =
                !ctAccess.allowed && ctAccess.featureHint
                  ? LICENSE_FEATURE_CATALOG[ctAccess.featureHint].requiredTier
                  : null;
              return (
                <React.Fragment key={ct.id}>
                  {isNewGroup && <div className="chart-type-divider" />}
                  <div className={`menu-option-row ${isSelected ? 'active' : ''}`}>
                    <button
                      type="button"
                      className="menu-option-main"
                      data-testid={`chart-type-menu-option-${ct.id}`}
                      onClick={() => {
                        if (!ctAccess.allowed) {
                          setOpenMenu(null);
                          useAppStore.getState().openLicenseModal(ctAccess.featureHint ?? 'footprint');
                          return;
                        }
                        setActiveChartType(ct.id);
                        setOpenMenu(null);
                      }}
                    >
                      <ChartTypeIcon type={ct.id} size={22} />
                      <span>{ct.label}</span>
                      {ctLockedTier && (
                        <span
                          style={{
                            marginLeft: 'auto',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            fontSize: 9,
                            fontWeight: 800,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background:
                              ctLockedTier === 'PRO'
                                ? 'rgba(245, 158, 11, 0.16)'
                                : 'rgba(56, 189, 248, 0.16)',
                            color: ctLockedTier === 'PRO' ? '#F59E0B' : '#38BDF8',
                          }}
                        >
                          <Lock size={9} strokeWidth={2.4} />
                          {ctLockedTier}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className={`menu-star-btn tv-chart-type-star ${isFav ? 'fav' : ''}`}
                      data-testid={`chart-type-star-${ct.id}`}
                      title={isFav ? 'Remove favorite' : 'Add favorite'}
                      onClick={() => toggleFavoriteChartType(ct.id)}
                    >
                      <Star
                        size={15}
                        strokeWidth={1.6}
                        fill={isFav ? 'currentColor' : 'none'}
                        color="currentColor"
                      />
                    </button>
                  </div>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

      <div className="toolbar-separator" />

      {/* 1-Click ETH / RTH Session Filter Toggle (hidden on 24/7 Crypto so ETH is never mistaken for Ethereum) */}
      {!isCrypto247Instrument && (
      <button
        type="button"
        className={`tf-btn ${sessionFilterMode === 'RTH' ? 'active' : ''}`}
        data-testid="toolbar-session-filter-btn"
        onClick={() =>
          updateChartSettings({
            sessionFilterMode: sessionFilterMode === 'RTH' ? 'ETH' : 'RTH',
          })
        }
        title={
          sessionFilterMode === 'RTH'
            ? 'Regular Trading Hours (RTH) active — click for Extended Hours (ETH)'
            : 'Extended Trading Hours (ETH / All Sessions) active — click to filter to RTH'
        }
        aria-label="Toggle RTH/ETH Session Hours"
        aria-pressed={sessionFilterMode === 'RTH'}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          fontSize: '12.5px',
          fontWeight: 600,
          letterSpacing: '0.2px',
          padding: '0 7px',
          color:
            sessionFilterMode === 'RTH'
              ? isLightTheme
                ? '#B45309'
                : '#FACC15'
              : undefined,
          background:
            sessionFilterMode === 'RTH'
              ? isLightTheme
                ? '#FEF3C7'
                : 'rgba(250, 204, 21, 0.14)'
              : undefined,
          borderColor:
            sessionFilterMode === 'RTH' && isLightTheme ? '#F59E0B' : undefined,
        }}
      >
        <Clock size={12} />
        <span>{sessionFilterMode}</span>
      </button>
      )}

      {/* Indicators Button */}
      <button
        type="button"
        className={`tf-btn toolbar-indicators-btn ${isIndicatorsModalOpen ? 'active' : ''}`}
        data-testid="header-indicators-btn"
        onClick={() => {
          closeHeaderSearch();
          setOpenMenu(null);
          setIndicatorsModalOpen(true);
        }}
        title="Indicators, metrics, and strategies"
        aria-label="Indicators, metrics, and strategies"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '5px',
          color: isIndicatorsModalOpen ? 'var(--accent-primary)' : undefined,
          background: isIndicatorsModalOpen ? 'var(--accent-primary-muted)' : undefined,
        }}
      >
        <SlidersHorizontal size={15} />
        <span className="toolbar-indicators-label" style={{ fontSize: '14px', fontWeight: 500 }}>
          Indicators
        </span>
      </button>

      {/* Separate Templates Section Button & Dropdown */}
      <div className="dropdown-anchor" style={{ position: 'relative' }}>
        <button
          type="button"
          className={`tf-btn toolbar-templates-btn ${openMenu === 'templates' || templateModalMode !== null ? 'active' : ''}`}
          data-testid="header-templates-btn"
          aria-expanded={openMenu === 'templates'}
          onClick={() => {
            closeHeaderSearch();
            setOpenMenu((prev) => (prev === 'templates' ? null : 'templates'));
          }}
          title="Indicator & Overlay Templates"
          aria-label="Indicator Templates"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            color:
              openMenu === 'templates' || templateModalMode !== null
                ? 'var(--accent-primary)'
                : undefined,
            background:
              openMenu === 'templates' || templateModalMode !== null
                ? 'var(--accent-primary-muted)'
                : undefined,
          }}
        >
          <LayoutTemplate size={15} />
          <span className="toolbar-templates-label" style={{ fontSize: '14px', fontWeight: 500 }}>
            Templates
          </span>
          <ChevronDown size={12} style={{ opacity: 0.7 }} />
        </button>

        {openMenu === 'templates' && (() => {
          const sortedSaved = [...indicatorTemplates].sort((a, b) => {
            if (Boolean(a.favorite) !== Boolean(b.favorite)) return a.favorite ? -1 : 1;
            return b.updatedAt.localeCompare(a.updatedAt);
          });
          const mutedCol = isLightTheme ? '#475569' : '#868993';
          const primaryCol = isLightTheme ? '#0F172A' : '#E2E8F0';
          const dividerCol = isLightTheme ? '#CBD5E1' : 'rgba(255, 255, 255, 0.08)';
          return (
            <div
              className="menu-popover"
              data-testid="templates-dropdown-popover"
              style={{
                position: 'absolute',
                top: 'calc(100% + 6px)',
                left: 0,
                width: '264px',
                maxHeight: '400px',
                overflowY: 'auto',
                padding: '6px',
                zIndex: 1050,
                borderRadius: '8px',
                color: primaryCol,
              }}
            >
              <button
                type="button"
                className="menu-option-row"
                data-testid="template-menu-save-btn"
                onClick={() => {
                  setOpenMenu(null);
                  setTemplateModalMode('save');
                }}
                style={{
                  width: '100%',
                  justifyContent: 'flex-start',
                  gap: '10px',
                  padding: '8px 10px',
                  cursor: 'pointer',
                  fontSize: '13.5px',
                  color: primaryCol,
                }}
              >
                <CloudUpload size={16} strokeWidth={1.65} />
                <span style={{ fontWeight: 500 }}>Save indicator template...</span>
              </button>

              <button
                type="button"
                className="menu-option-row"
                data-testid="template-menu-manage-btn"
                onClick={() => {
                  setOpenMenu(null);
                  setTemplateModalMode('manage');
                }}
                style={{
                  width: '100%',
                  justifyContent: 'flex-start',
                  gap: '10px',
                  padding: '8px 10px',
                  cursor: 'pointer',
                  fontSize: '13.5px',
                  color: primaryCol,
                }}
              >
                <FolderOpen size={16} strokeWidth={1.65} />
                <span style={{ fontWeight: 500 }}>
                  Open template...
                  {indicatorTemplates.length > 0 ? ` (${indicatorTemplates.length})` : ''}
                </span>
              </button>

              {sortedSaved.length > 0 && (
                <>
                  <div style={{ height: 1, backgroundColor: dividerCol, margin: '6px 4px' }} />
                  <div className="popover-section-title" style={{ padding: '2px 8px 4px' }}>
                    My Templates
                  </div>
                  {sortedSaved.slice(0, 10).map((tpl) => {
                    const isActive = activeIndicatorTemplateId === tpl.id;
                    const tags = summarizeIndicatorTemplate(tpl);
                    return (
                      <div
                        key={tpl.id}
                        className={`menu-option-row ${isActive ? 'active' : ''}`}
                        data-testid={`template-menu-row-${tpl.id}`}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '6px',
                          padding: '6px 8px',
                          cursor: 'pointer',
                          color: isActive ? (isLightTheme ? '#1D4ED8' : '#60A5FA') : primaryCol,
                        }}
                        onClick={() => {
                          applyIndicatorTemplate(tpl.id);
                          void backendClient.saveChartSettings();
                          setOpenMenu(null);
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, flex: 1 }}>
                          <span style={{ width: 13, display: 'inline-flex', justifyContent: 'center', flexShrink: 0 }}>
                            {isActive ? <Check size={13} color={isLightTheme ? '#1D4ED8' : '#2962FF'} /> : null}
                          </span>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div
                              style={{
                                fontSize: '12.5px',
                                fontWeight: isActive ? 600 : 500,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {tpl.name}
                            </div>
                            {tags.length > 0 && (
                              <div
                                style={{
                                  fontSize: '10px',
                                  color: mutedCol,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {tags.slice(0, 4).join(' · ')}
                              </div>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
                          <button
                            type="button"
                            title={tpl.favorite ? 'Unpin favorite' : 'Pin favorite'}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFavoriteIndicatorTemplate(tpl.id);
                            }}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              padding: '3px',
                              cursor: 'pointer',
                              color: tpl.favorite ? '#D97706' : mutedCol,
                              display: 'flex',
                            }}
                          >
                            <Star size={12} fill={tpl.favorite ? '#F59E0B' : 'none'} />
                          </button>
                          <button
                            type="button"
                            title="Delete template"
                            data-testid={`template-menu-delete-${tpl.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteIndicatorTemplate(tpl.id);
                            }}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              padding: '3px',
                              cursor: 'pointer',
                              color: mutedCol,
                              display: 'flex',
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          );
        })()}
      </div>

      <div className="toolbar-spacer" aria-hidden="true" style={{ flex: '1 1 0', minWidth: 0 }} />

      <div className="toolbar-right-group" data-testid="toolbar-right-group">
        {/* Undo / Redo (Crisp icons matching TradingView toolbar across all themes) */}
        <button
          type="button"
          className={`tf-btn tv-history-btn ${!canUndo ? 'disabled' : ''}`}
          data-testid="toolbar-undo-button"
          onClick={() => undoDrawings()}
          disabled={!canUndo}
          title="Undo (Ctrl+Z)"
          style={{
            opacity: canUndo ? 1 : 0.78,
            color: isLightTheme ? '#0F0F0F' : 'var(--text-primary)',
            cursor: canUndo ? 'pointer' : 'default',
          }}
        >
          <Undo2 size={18} strokeWidth={1.65} />
        </button>

        <button
          type="button"
          className={`tf-btn tv-history-btn ${!canRedo ? 'disabled' : ''}`}
          data-testid="toolbar-redo-button"
          onClick={() => redoDrawings()}
          disabled={!canRedo}
          title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
          style={{
            opacity: canRedo ? 1 : 0.78,
            color: isLightTheme ? '#0F0F0F' : 'var(--text-primary)',
            cursor: canRedo ? 'pointer' : 'default',
          }}
        >
          <Redo2 size={18} strokeWidth={1.65} />
        </button>

        <div className="toolbar-separator" />

        {/* Bar Replay Button */}
        <button
          type="button"
          className={`tf-btn toolbar-replay-btn ${isReplayActive ? 'active' : ''}`}
          data-testid="toolbar-replay-button"
          onClick={() => {
            if (isReplayActive) {
              exitReplay();
            } else {
              if (!sharedLicenseManager.checkFeatureAccess('barReplay').allowed) {
                useAppStore.getState().openLicenseModal('barReplay');
                return;
              }
              startReplaySelect();
            }
          }}
          title={isReplayActive ? 'Exit Bar Replay' : 'Bar Replay (Historical Simulation)'}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            color: isReplayActive ? 'var(--accent-primary)' : undefined,
            background: isReplayActive ? 'var(--accent-primary-muted)' : undefined,
          }}
        >
          <RotateCcw size={15} />
          <span className="toolbar-replay-label" style={{ fontSize: '14px', fontWeight: 500 }}>Replay</span>
          {!isReplayActive && !sharedLicenseManager.checkFeatureAccess('barReplay').allowed && (
            <Lock size={11} color="#38BDF8" strokeWidth={2.4} aria-label="Lite plan required" />
          )}
        </button>

        <div className="toolbar-separator" />
      </div>

      {/* Option 5: Multi-Chart Layouts (Split Screen 1x / 2x / 4x) */}
      <div className="header-dropdown-wrap">
        <button
          type="button"
          className={`tf-btn ${openMenu === 'layout' || (multiChartLayout && multiChartLayout !== '1x') ? 'active' : ''}`}
          data-testid="toolbar-layout-button"
          onClick={() => {
            closeHeaderSearch();
            setOpenMenu((m) => (m === 'layout' ? null : 'layout'));
          }}
          title={`Select Multi-Chart Layout (${multiChartLayout || '1x'})`}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '3px',
            color: multiChartLayout && multiChartLayout !== '1x' ? '#2962FF' : undefined,
          }}
        >
          {multiChartLayout === '2h' ? (
            <Columns size={16} />
          ) : multiChartLayout === '2v' ? (
            <Rows size={16} />
          ) : multiChartLayout === '3l' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
              <rect x="2" y="2" width="12" height="12" rx="1.5" />
              <line x1="8.5" y1="2" x2="8.5" y2="14" />
              <line x1="8.5" y1="8" x2="14" y2="8" />
            </svg>
          ) : multiChartLayout === '3c' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
              <rect x="2" y="2" width="12" height="12" rx="1.5" />
              <line x1="6" y1="2" x2="6" y2="14" />
              <line x1="10" y1="2" x2="10" y2="14" />
            </svg>
          ) : multiChartLayout === '4x' ? (
            <Grid2X2 size={16} />
          ) : multiChartLayout === '6x' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
              <rect x="1.5" y="2" width="13" height="12" rx="1.5" />
              <line x1="5.8" y1="2" x2="5.8" y2="14" />
              <line x1="10.2" y1="2" x2="10.2" y2="14" />
              <line x1="1.5" y1="8" x2="14.5" y2="8" />
            </svg>
          ) : (
            <Square size={16} />
          )}
        </button>

        {openMenu === 'layout' && (
          <div
            className="header-popover multichart-layout-popover"
            data-testid="multichart-layout-menu"
            style={{
              minWidth: '240px',
              right: 0,
              left: 'auto',
              padding: '6px 0',
              zIndex: 1000,
            }}
          >
            <div className="multichart-layout-title">
              Select Chart Layout
            </div>

            <div className="multichart-layout-grid">
              {(
                [
                  { id: '1x', label: '1 Chart', paneCount: 1, previewStyle: undefined },
                  {
                    id: '2h',
                    label: '2 Side-by-Side',
                    paneCount: 2,
                    previewStyle: { display: 'flex', gap: '2px' } as React.CSSProperties,
                  },
                  {
                    id: '2v',
                    label: '2 Stacked',
                    paneCount: 2,
                    previewStyle: {
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '2px',
                    } as React.CSSProperties,
                  },
                  {
                    id: '3l',
                    label: '3 Split (1+2)',
                    paneCount: 3,
                    previewStyle: {
                      display: 'grid',
                      gridTemplateColumns: '1.25fr 1fr',
                      gridTemplateRows: '1fr 1fr',
                      gap: '2px',
                    } as React.CSSProperties,
                  },
                  {
                    id: '3c',
                    label: '3 Columns',
                    paneCount: 3,
                    previewStyle: {
                      display: 'flex',
                      gap: '2px',
                    } as React.CSSProperties,
                  },
                  {
                    id: '4x',
                    label: '4 Grid (2x2)',
                    paneCount: 4,
                    previewStyle: {
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gridTemplateRows: '1fr 1fr',
                      gap: '2px',
                    } as React.CSSProperties,
                  },
                  {
                    id: '6x',
                    label: '6 Grid (3x2)',
                    paneCount: 6,
                    previewStyle: {
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr 1fr',
                      gridTemplateRows: '1fr 1fr',
                      gap: '2px',
                    } as React.CSSProperties,
                  },
                ] as const
              ).map((opt) => {
                const isSelected =
                  opt.id === '1x'
                    ? !multiChartLayout || multiChartLayout === '1x'
                    : multiChartLayout === opt.id;
                const mcAccess = sharedLicenseManager.checkMultiChartLayoutAccess(opt.id);
                const mcLockedTier = !mcAccess.allowed ? mcAccess.requiredTier : null;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`layout-btn-${opt.id}`}
                    className={`multichart-layout-option ${isSelected ? 'active' : ''}`}
                    onClick={() => {
                      if (!mcAccess.allowed) {
                        setOpenMenu(null);
                        useAppStore
                          .getState()
                          .openLicenseModal(mcAccess.requestedPanes > 3 ? 'multiChartLimit' : 'multiChart');
                        return;
                      }
                      setMultiChartLayout(opt.id);
                      setOpenMenu(null);
                    }}
                  >
                    {opt.paneCount === 1 ? (
                      <div className="multichart-layout-preview multichart-layout-pane" />
                    ) : (
                      <div className="multichart-layout-preview" style={opt.previewStyle}>
                        {Array.from({ length: opt.paneCount }).map((_, idx) => (
                          <div
                            key={idx}
                            className="multichart-layout-pane"
                            style={
                              opt.id === '3l' && idx === 0
                                ? { gridRow: '1 / span 2', borderRadius: '1px' }
                                : opt.id === '2h' || opt.id === '2v' || opt.id === '3c'
                                  ? { flex: 1, borderRadius: '1px' }
                                  : { borderRadius: '1px' }
                            }
                          />
                        ))}
                      </div>
                    )}
                    <span>{opt.label}</span>
                    {mcLockedTier && (
                      <span
                        style={{
                          marginLeft: 'auto',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          fontSize: 9,
                          fontWeight: 800,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background:
                            mcLockedTier === 'PRO'
                              ? 'rgba(245, 158, 11, 0.16)'
                              : 'rgba(56, 189, 248, 0.16)',
                          color: mcLockedTier === 'PRO' ? '#F59E0B' : '#38BDF8',
                        }}
                      >
                        <Lock size={9} strokeWidth={2.4} />
                        {mcLockedTier}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div
              style={{
                borderTop: '1px solid var(--border-subtle)',
                marginTop: 6,
                padding: '6px 10px 4px',
              }}
            >
              <div
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '0.04em',
                  textTransform: 'uppercase',
                  color: 'var(--text-muted)',
                  marginBottom: 6,
                }}
              >
                Sync in Layout
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  data-testid="multichart-sync-crosshair"
                  onClick={() => setMultiChartSync({ crosshair: !multiChartSync.crosshair })}
                  title="Mirror crosshair timestamp & price across all split charts"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 7px',
                    borderRadius: 4,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: multiChartSync.crosshair
                      ? '1px solid rgba(56, 189, 248, 0.5)'
                      : '1px solid var(--border-subtle)',
                    background: multiChartSync.crosshair
                      ? 'rgba(56, 189, 248, 0.16)'
                      : 'transparent',
                    color: multiChartSync.crosshair ? '#38BDF8' : 'var(--text-secondary)',
                  }}
                >
                  <Crosshair size={11} />
                  <span>Crosshair</span>
                </button>
                <button
                  type="button"
                  data-testid="multichart-sync-symbol"
                  onClick={() => setMultiChartSync({ symbol: !multiChartSync.symbol })}
                  title="Sync symbol across all split charts"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 7px',
                    borderRadius: 4,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: multiChartSync.symbol
                      ? '1px solid rgba(56, 189, 248, 0.5)'
                      : '1px solid var(--border-subtle)',
                    background: multiChartSync.symbol
                      ? 'rgba(56, 189, 248, 0.16)'
                      : 'transparent',
                    color: multiChartSync.symbol ? '#38BDF8' : 'var(--text-secondary)',
                  }}
                >
                  <Link2 size={11} />
                  <span>Symbol</span>
                </button>
                <button
                  type="button"
                  data-testid="multichart-sync-timeframe"
                  onClick={() => setMultiChartSync({ timeframe: !multiChartSync.timeframe })}
                  title="Sync timeframe across all split charts"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 7px',
                    borderRadius: 4,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: multiChartSync.timeframe
                      ? '1px solid rgba(56, 189, 248, 0.5)'
                      : '1px solid var(--border-subtle)',
                    background: multiChartSync.timeframe
                      ? 'rgba(56, 189, 248, 0.16)'
                      : 'transparent',
                    color: multiChartSync.timeframe ? '#38BDF8' : 'var(--text-secondary)',
                  }}
                >
                  <Clock size={11} />
                  <span>Timeframe</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      {/* Quick Chart Settings Gear Button */}
      <button
        type="button"
        className={`tf-btn ${isSettingsModalOpen ? 'active' : ''}`}
        data-testid="toolbar-settings-button"
        aria-label="Chart Settings"
        title="Chart Settings"
        onClick={() => {
          closeHeaderSearch();
          setOpenMenu(null);
          setSettingsModalOpen(true);
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0 6px',
        }}
      >
        <Settings size={15} />
      </button>
      {/* Quick Chart Snapshot Camera Button */}
      <button
        type="button"
        className="tf-btn"
        data-testid="toolbar-screenshot-btn"
        aria-label="Take Chart Snapshot"
        title="Take Chart Snapshot (Click: Download PNG · Shift+Click: Copy · Ctrl+Alt+S)"
        onClick={async (e) => {
          setOpenMenu(null);
          const mode = e.shiftKey ? 'copy' : 'download';
          const res = await triggerChartScreenshotAction(mode, {
            symbol: activeInstrument?.symbol || selectedSymbol || 'BTCUSDT',
            timeframe: activeTimeframe || '15m',
            provider: activeInstrument?.dataProvider || providerInfo.provider || 'EXNESS',
          });
          if (res) {
            setSnapshotFlash(true);
            window.setTimeout(() => setSnapshotFlash(false), 1500);
          }
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0 6px',
          color: snapshotFlash ? '#10B981' : undefined,
        }}
      >
        {snapshotFlash ? <Check size={15} /> : <Camera size={15} />}
      </button>
        </>
      ) : (
        <div className="toolbar-spacer" aria-hidden="true" style={{ flex: '1 1 0', minWidth: 0 }} />
      )}

      {/* Right-corner User Profile Menu (includes Chart Settings & Screenshot actions) */}
      <UserProfileMenu />

      {templateModalMode !== null &&
        (typeof document !== 'undefined' && document.body
          ? createPortal(
              <IndicatorTemplatesModal
                mode={templateModalMode}
                onClose={() => setTemplateModalMode(null)}
                onSwitchMode={setTemplateModalMode}
              />,
              document.body,
            )
          : (
              <IndicatorTemplatesModal
                mode={templateModalMode}
                onClose={() => setTemplateModalMode(null)}
                onSwitchMode={setTemplateModalMode}
              />
            ))}
    </nav>
  );
};
