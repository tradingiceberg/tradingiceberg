/**
 * Commercial Email-Bound Plan Policy (TradingView-Style Free / Lite / Pro Tiers & Entitlements).
 *
 * Mirrors `cloudflare/worker/src/commercialLicensing.ts` 1:1 on the client so Desktop, Web,
 * and Android Mobile render identical tier perks, limits, key formatting, and feature gates.
 *
 * Legacy tiers (`INSTITUTIONAL` & `LIFETIME`) remain fully parseable for existing D1 rows,
 * admin accounts, and historical redeemed keys, while the public catalog exposes Free / Lite / Pro.
 */

export type LicenseTier = 'FREE' | 'LITE' | 'PRO' | 'INSTITUTIONAL' | 'LIFETIME';
export type PublicLicenseTier = 'FREE' | 'LITE' | 'PRO';
export type LicenseStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'SUSPENDED';

export type LicenseFeatureId =
  | 'footprint'
  | 'footprintAllMarkets'
  | 'volumeProfile'
  | 'deltaProfile'
  | 'marketProfile'
  | 'orderflowZones'
  | 'liquidityRadar'
  | 'orderflowMarkers'
  | 'bigTradeBubbles'
  | 'bidAskDom'
  | 'imbalanceLevels'
  | 'heavyAbsorption'
  | 'volumeCandles'
  | 'renkoChart'
  | 'atrIndicator'
  | 'customIntervalsHrDayMonth'
  | 'customIntervalsMinute'
  | 'secondsTickCharts'
  | 'insiderPulse'
  | 'barReplay'
  | 'multiChart'
  | 'optionChainPro'
  | 'cloudAlerts'
  | 'pythonStudio'
  | 'prioritySupport'
  | 'noAds';

/**
 * Extended modal hint union supporting both boolean features and tier-stepped numeric limits
 * so FREE and LITE users always see an accurate upgrade explanation banner.
 */
export type LicenseModalHint =
  | LicenseFeatureId
  | 'indicatorLimit'
  | 'watchlistLimit'
  | 'brokerLimit'
  | 'alertLimit'
  | 'multiChartLimit';

/**
 * Built-in standard intervals available on the FREE plan (non-seconds, non-tick).
 * Any interval outside this set (e.g. 7m, 5h, 2D, 3M, 15s, 100T) is treated as custom / Pro.
 */
export const STANDARD_TIMEFRAMES: ReadonlySet<string> = new Set([
  '1m',
  '2m',
  '3m',
  '5m',
  '10m',
  '15m',
  '30m',
  '45m',
  '1h',
  '2h',
  '3h',
  '4h',
  '6h',
  '8h',
  '12h',
  '1D',
  '1W',
  '1M',
  '3M',
  '6M',
  '12M',
]);

export function getLicenseHintBannerMeta(
  hint: LicenseModalHint | null | undefined,
  currentTier: LicenseTier,
  features?: Partial<LicenseFeatureMap> | null,
): { title: string; description: string; requiredTier: Exclude<LicenseTier, 'FREE'> } | null {
  if (!hint) return null;
  const curLimits = getLicenseLimitsForTier(currentTier);
  const nextTier: Exclude<LicenseTier, 'FREE'> = currentTier === 'FREE' ? 'LITE' : 'PRO';

  if (hint === 'indicatorLimit') {
    if (LICENSE_TIER_RANK[currentTier] >= LICENSE_TIER_RANK.PRO) {
      return {
        title: `Maximum Indicators Reached (${curLimits.maxActiveIndicators}/chart on ${currentTier})`,
        description: `Your ${currentTier} plan supports up to ${curLimits.maxActiveIndicators} active indicators per chart. Remove an existing indicator before adding another.`,
        requiredTier: 'PRO',
      };
    }
    return {
      title: `Indicator Limit Reached (${curLimits.maxActiveIndicators}/chart on ${currentTier})`,
      description:
        currentTier === 'FREE'
          ? 'Free allows 2 indicators/chart. Upgrade to Lite (5/chart) or Pro (10/chart + ATR).'
          : 'Lite allows 5 indicators/chart. Upgrade to Pro for 10 indicators/chart + ATR.',
      requiredTier: nextTier,
    };
  }
  if (hint === 'watchlistLimit') {
    if (LICENSE_TIER_RANK[currentTier] >= LICENSE_TIER_RANK.PRO) {
      return {
        title: `Maximum Watchlist Symbols Reached (${curLimits.maxWatchlistSymbols} on ${currentTier})`,
        description: `Your ${currentTier} plan supports up to ${curLimits.maxWatchlistSymbols} watchlist symbols. Remove a symbol to add a new one.`,
        requiredTier: 'PRO',
      };
    }
    return {
      title: `Watchlist Limit Reached (${curLimits.maxWatchlistSymbols} symbols on ${currentTier})`,
      description:
        currentTier === 'FREE'
          ? 'Free allows 10 watchlist symbols. Upgrade to Lite (25 symbols) or Pro (50 symbols).'
          : 'Lite allows 25 watchlist symbols. Upgrade to Pro for up to 50 watchlist symbols.',
      requiredTier: nextTier,
    };
  }
  if (hint === 'brokerLimit') {
    if (LICENSE_TIER_RANK[currentTier] >= LICENSE_TIER_RANK.PRO) {
      return {
        title: `Connected Broker Limit Reached (${curLimits.maxBrokers} on ${currentTier})`,
        description: `Your ${currentTier} plan supports up to ${curLimits.maxBrokers} connected brokers simultaneously.`,
        requiredTier: 'PRO',
      };
    }
    return {
      title: `Connected Broker Limit Reached (${curLimits.maxBrokers} on ${currentTier})`,
      description:
        currentTier === 'FREE'
          ? 'Free allows 1 connected broker (with free real-time data). Upgrade to Lite (5 brokers) or Pro (all 16 brokers).'
          : 'Lite allows 5 connected brokers. Upgrade to Pro to connect all 16 brokers simultaneously.',
      requiredTier: nextTier,
    };
  }
  if (hint === 'alertLimit') {
    if (LICENSE_TIER_RANK[currentTier] >= LICENSE_TIER_RANK.PRO) {
      return {
        title: `Maximum Price Alerts Reached (${curLimits.maxActiveAlerts} on ${currentTier})`,
        description: `Your ${currentTier} plan supports up to ${curLimits.maxActiveAlerts} active alerts. Pause or delete an older alert to create a new one.`,
        requiredTier: 'PRO',
      };
    }
    return {
      title: `Price Alert Limit Reached (${curLimits.maxActiveAlerts} alerts on ${currentTier})`,
      description:
        currentTier === 'FREE'
          ? 'Free allows 3 active price alerts. Upgrade to Lite (20 alerts + 24/7 Cloud Alerts) or Pro (50 alerts).'
          : 'Lite allows 20 active alerts. Upgrade to Pro for 50 active 24/7 Cloud Alerts.',
      requiredTier: nextTier,
    };
  }
  if (hint === 'multiChartLimit' || (hint === 'multiChart' && currentTier === 'LITE')) {
    if (LICENSE_TIER_RANK[currentTier] >= LICENSE_TIER_RANK.PRO) return null;
    return {
      title: `Multi-Chart Limit (${curLimits.maxMultiChartPanes} charts/tab on ${currentTier})`,
      description:
        currentTier === 'FREE'
          ? 'Free supports 1 chart/tab. Upgrade to Lite (3 charts/tab) or Pro (6 charts/tab).'
          : 'Lite supports up to 3 charts/tab. Upgrade to Pro for up to 6 charts/tab.',
      requiredTier: nextTier,
    };
  }
  if (hint === 'cloudAlerts' && currentTier === 'LITE') {
    return {
      title: `Price Alert Limit Reached (${curLimits.maxActiveAlerts} alerts on LITE)`,
      description: 'Lite allows 20 active alerts. Upgrade to Pro for up to 50 active 24/7 Cloud Alerts.',
      requiredTier: 'PRO',
    };
  }

  const meta = LICENSE_FEATURE_CATALOG[hint as LicenseFeatureId];
  if (!meta) return null;
  if (features && features[meta.id] === true) return null;
  return {
    title: `${meta.title} requires ${meta.requiredTier}`,
    description: meta.description,
    requiredTier: meta.requiredTier,
  };
}

export interface LicenseLimits {
  maxDevices: number;
  maxMultiChartPanes: number;
  maxActiveIndicators: number;
  maxActiveAlerts: number;
  maxBrokers: number;
  maxHistoricBars: number;
  maxWatchlistSymbols: number;
  monthlyAiScans: number;
}

export type LicenseFeatureMap = Record<LicenseFeatureId, boolean>;

export interface LicenseFeatureMeta {
  id: LicenseFeatureId;
  title: string;
  description: string;
  requiredTier: Exclude<LicenseTier, 'FREE'>;
}

export interface LicenseTierMeta {
  tier: LicenseTier;
  label: string;
  shortLabel: string;
  tagline: string;
  accentColor: string;
  badgeBg: string;
  popular?: boolean;
  highlights: readonly string[];
  limits: LicenseLimits;
}

export type PlanComparisonCellValue = boolean | string;

export interface PlanComparisonRow {
  id: string;
  label: string;
  sublabel?: string;
  free: PlanComparisonCellValue;
  lite: PlanComparisonCellValue;
  pro: PlanComparisonCellValue;
}

export interface PlanComparisonGroup {
  id: string;
  title: string;
  rows: readonly PlanComparisonRow[];
}

export const LICENSE_TIER_RANK: Record<LicenseTier, number> = {
  FREE: 0,
  LITE: 1,
  PRO: 2,
  INSTITUTIONAL: 3,
  LIFETIME: 4,
};

export const LICENSE_FEATURE_CATALOG: Record<LicenseFeatureId, LicenseFeatureMeta> = {
  footprint: {
    id: 'footprint',
    title: 'Volume Footprint (Indian Market)',
    description: 'Bid x Ask orderflow clusters on NSE, BSE & MCX futures and equities.',
    requiredTier: 'LITE',
  },
  footprintAllMarkets: {
    id: 'footprintAllMarkets',
    title: 'Volume Footprint (All Markets)',
    description: 'Unlock Footprint charts across Forex, Crypto (Binance/CoinDCX/Delta) and Indian markets.',
    requiredTier: 'PRO',
  },
  volumeProfile: {
    id: 'volumeProfile',
    title: 'Volume Profile Suite (VRVP / FRVP / SVP / PVP)',
    description: 'Visible-range, fixed-range, session & periodic volume profiles with POC/VAH/VAL.',
    requiredTier: 'LITE',
  },
  marketProfile: {
    id: 'marketProfile',
    title: 'Market Profile (TPO)',
    description: '30-minute TPO letters, Initial Balance, single prints & value area rotation.',
    requiredTier: 'LITE',
  },
  orderflowZones: {
    id: 'orderflowZones',
    title: 'Orderflow Zone (HVN)',
    description: 'High-volume node institutional zones and dynamic support/resistance shelves.',
    requiredTier: 'LITE',
  },
  barReplay: {
    id: 'barReplay',
    title: 'Multi-Speed Bar Replay & Paper Backtesting',
    description: 'Step-by-step historical replay with synchronized paper orders and PnL.',
    requiredTier: 'LITE',
  },
  multiChart: {
    id: 'multiChart',
    title: 'Multi-Chart Layouts (3 charts on Lite · 6 charts on Pro)',
    description: 'Crosshair, symbol, timeframe & date-range synced multi-pane grids.',
    requiredTier: 'LITE',
  },
  cloudAlerts: {
    id: 'cloudAlerts',
    title: '24/7 Cloud Price Alerts (20 on Lite · 50 on Pro)',
    description: 'Server-side alert monitoring via Push, Telegram, Email & Webhook.',
    requiredTier: 'LITE',
  },
  customIntervalsHrDayMonth: {
    id: 'customIntervalsHrDayMonth',
    title: 'Custom Intervals (Hour, Day, Month)',
    description: 'Build custom multi-hour, multi-day, and monthly chart timeframes.',
    requiredTier: 'LITE',
  },
  noAds: {
    id: 'noAds',
    title: 'Ad-Free Workspace',
    description: 'Clean distraction-free institutional charting experience.',
    requiredTier: 'LITE',
  },
  customIntervalsMinute: {
    id: 'customIntervalsMinute',
    title: 'Custom Minute Intervals',
    description: 'Create arbitrary minute intervals (e.g., 2m, 3m, 7m, 10m, 45m, 75m).',
    requiredTier: 'PRO',
  },
  secondsTickCharts: {
    id: 'secondsTickCharts',
    title: 'Seconds & Tick-Based Charts',
    description: 'Sub-minute (5s, 15s, 30s) and tick-count (100T, 500T, 1000T) scalping charts.',
    requiredTier: 'PRO',
  },
  volumeCandles: {
    id: 'volumeCandles',
    title: 'Volume Candles',
    description: 'Candlesticks scaled and shaded by real traded bar volume.',
    requiredTier: 'PRO',
  },
  renkoChart: {
    id: 'renkoChart',
    title: 'Renko Charts',
    description: 'Noise-filtered fixed-brick & ATR-brick Renko price action charts.',
    requiredTier: 'PRO',
  },
  deltaProfile: {
    id: 'deltaProfile',
    title: 'Delta Profile (VDP / Anchored / Fixed Range)',
    description: 'Price-level buy/sell delta histogram with cumulative delta skew.',
    requiredTier: 'PRO',
  },
  bigTradeBubbles: {
    id: 'bigTradeBubbles',
    title: 'Big Trade Bubbles',
    description: 'Real-time institutional large-print whale bubbles plotted directly on price.',
    requiredTier: 'PRO',
  },
  bidAskDom: {
    id: 'bidAskDom',
    title: 'Bid & Ask DOM / Orderbook Depth',
    description: 'Live L2 Bid/Ask depth ladder, liquidity heatmap & spoofing detection.',
    requiredTier: 'PRO',
  },
  liquidityRadar: {
    id: 'liquidityRadar',
    title: 'Liquidity Radar, DOM Heatmap & Spoof Detector',
    description: 'Bookmap-style resting liquidity ribbon, whale walls, icebergs & liquidation clusters.',
    requiredTier: 'PRO',
  },
  imbalanceLevels: {
    id: 'imbalanceLevels',
    title: 'Stacked Imbalance Levels',
    description: 'Automatic diagonal buy/sell imbalance zones projected forward as levels.',
    requiredTier: 'PRO',
  },
  heavyAbsorption: {
    id: 'heavyAbsorption',
    title: 'Heavy Absorption & Exhaustion Markers',
    description: 'Detect passive limit-order absorption at swing highs and lows.',
    requiredTier: 'PRO',
  },
  orderflowMarkers: {
    id: 'orderflowMarkers',
    title: 'Pro Orderflow Markers (Bubbles, Imbalance & Absorption)',
    description: 'Full suite of real-time big trade bubbles, stacked imbalances, sweeps & absorption.',
    requiredTier: 'PRO',
  },
  atrIndicator: {
    id: 'atrIndicator',
    title: 'ATR (Average True Range) Indicator',
    description: 'Volatility measurement and dynamic stop-loss sizing indicator.',
    requiredTier: 'PRO',
  },
  optionChainPro: {
    id: 'optionChainPro',
    title: 'Option Chain Pro, Greeks & Strategy Payoff',
    description: 'Live OI/COI walls, IV smile, GEX/Max-Pain & multi-leg payoff builder.',
    requiredTier: 'PRO',
  },
  insiderPulse: {
    id: 'insiderPulse',
    title: 'Insider Pulse (Whale / Sweep / Liquidation Stream)',
    description: 'Cross-symbol real-time institutional sweep & liquidation cascade radar.',
    requiredTier: 'PRO',
  },
  pythonStudio: {
    id: 'pythonStudio',
    title: 'Quant Script Studio & Strategy Backtester',
    description: 'Custom indicator scripting, backtest equity curves & trade metrics.',
    requiredTier: 'PRO',
  },
  prioritySupport: {
    id: 'prioritySupport',
    title: 'Priority Support',
    description: 'Fast-track broker setup & priority technical support queue.',
    requiredTier: 'PRO',
  },
};

export function getLicenseLimitsForTier(tier: LicenseTier, maxDevicesOverride?: number | null): LicenseLimits {
  const base: Record<LicenseTier, LicenseLimits> = {
    FREE: {
      maxDevices: 3,
      maxMultiChartPanes: 1,
      maxActiveIndicators: 2,
      maxActiveAlerts: 3,
      maxBrokers: 1,
      maxHistoricBars: 3_000,
      maxWatchlistSymbols: 10,
      monthlyAiScans: 10,
    },
    LITE: {
      maxDevices: 3,
      maxMultiChartPanes: 3,
      maxActiveIndicators: 5,
      maxActiveAlerts: 20,
      maxBrokers: 5,
      maxHistoricBars: 10_000,
      maxWatchlistSymbols: 25,
      monthlyAiScans: 100,
    },
    PRO: {
      maxDevices: 3,
      maxMultiChartPanes: 6,
      maxActiveIndicators: 10,
      maxActiveAlerts: 50,
      maxBrokers: 16,
      maxHistoricBars: 20_000,
      maxWatchlistSymbols: 50,
      monthlyAiScans: 200,
    },
    INSTITUTIONAL: {
      maxDevices: 3,
      maxMultiChartPanes: 8,
      maxActiveIndicators: 50,
      maxActiveAlerts: 100,
      maxBrokers: 16,
      maxHistoricBars: 20_000,
      maxWatchlistSymbols: 50,
      monthlyAiScans: 200,
    },
    LIFETIME: {
      maxDevices: 3,
      maxMultiChartPanes: 8,
      maxActiveIndicators: 50,
      maxActiveAlerts: 100,
      maxBrokers: 16,
      maxHistoricBars: 20_000,
      maxWatchlistSymbols: 50,
      monthlyAiScans: 200,
    },
  };
  const resolved = { ...base[tier] };
  if (typeof maxDevicesOverride === 'number' && Number.isFinite(maxDevicesOverride) && maxDevicesOverride >= 1) {
    resolved.maxDevices = Math.min(25, Math.floor(maxDevicesOverride));
  }
  return resolved;
}

export function getLicenseFeaturesForTier(tier: LicenseTier): LicenseFeatureMap {
  const rank = LICENSE_TIER_RANK[tier];
  const out = {} as LicenseFeatureMap;
  for (const meta of Object.values(LICENSE_FEATURE_CATALOG)) {
    out[meta.id] = rank >= LICENSE_TIER_RANK[meta.requiredTier];
  }
  return out;
}

export function isFeatureUnlockedForTier(tier: LicenseTier, featureId: LicenseFeatureId): boolean {
  const meta = LICENSE_FEATURE_CATALOG[featureId];
  if (!meta) return true;
  return LICENSE_TIER_RANK[tier] >= LICENSE_TIER_RANK[meta.requiredTier];
}

/**
 * Clean 3-Tier TradingView-Style Public Catalog (`FREE` | `LITE` | `PRO`) shown in pricing cards.
 */
export const LICENSE_TIER_CATALOG: readonly LicenseTierMeta[] = [
  {
    tier: 'FREE',
    label: 'Free',
    shortLabel: 'FREE',
    tagline: 'Connect your broker for free real-time data + Simulation Mode.',
    accentColor: '#94A3B8',
    badgeBg: 'rgba(148, 163, 184, 0.16)',
    limits: getLicenseLimitsForTier('FREE'),
    highlights: [
      'Real-Time Data via Connect Broker (FREE)',
      '1 chart/tab · Unlimited drawings · All 3 platforms (Desktop + Web + Mobile)',
      '2 indicators/chart (EMA/SMA, Supertrend, MACD, BB)',
      '3k historic bars · 10 watchlist · 3 alerts · 10 AI scans',
    ],
  },
  {
    tier: 'LITE',
    label: 'Lite',
    shortLabel: 'LITE',
    tagline: 'Essential orderflow & multi-chart toolkit for active Indian traders.',
    accentColor: '#3B82F6',
    badgeBg: 'rgba(59, 130, 246, 0.18)',
    limits: getLicenseLimitsForTier('LITE'),
    highlights: [
      '3 charts/tab · 5 indicators/chart · All 3 platforms (Desktop + Web + Mobile)',
      'Volume Profile, Market Profile (TPO) & Orderflow Zone',
      'Volume Footprint (Indian Market) & Bar Replay',
      '10k bars · 25 watchlist · 20 alerts · 100 AI scans · No Ads',
    ],
  },
  {
    tier: 'PRO',
    label: 'Pro',
    shortLabel: 'PRO',
    tagline: 'Full institutional orderflow, DOM heatmap & all-market Footprint.',
    accentColor: '#A855F7',
    badgeBg: 'rgba(168, 85, 247, 0.2)',
    popular: true,
    limits: getLicenseLimitsForTier('PRO'),
    highlights: [
      '6 charts/tab · 10 indicators/chart (incl. ATR) · 3 devices',
      'All-Market Footprint, Volume Candles & Renko Charts',
      'Big Trade Bubbles, Bid & Ask DOM/Heatmap, Imbalance, Absorption & Delta Profile',
      '20k bars · 50 watchlist · 50 alerts · 200 AI scans · Priority Support',
    ],
  },
];

/**
 * Legacy tiers kept for header badge lookup when an admin or Founder Lifetime account is signed in.
 */
export const LEGACY_LICENSE_TIER_CATALOG: readonly LicenseTierMeta[] = [
  {
    tier: 'INSTITUTIONAL',
    label: 'Institutional (Legacy)',
    shortLabel: 'INST',
    tagline: 'Legacy full-access Institutional plan.',
    accentColor: '#A855F7',
    badgeBg: 'rgba(168, 85, 247, 0.2)',
    limits: getLicenseLimitsForTier('INSTITUTIONAL'),
    highlights: [
      'All Pro features unlocked across 3 devices',
      'Up to 8-chart synced layouts',
    ],
  },
  {
    tier: 'LIFETIME',
    label: 'Founder Lifetime',
    shortLabel: 'LIFE',
    tagline: 'Perpetual full-access license with zero renewals.',
    accentColor: '#F59E0B',
    badgeBg: 'rgba(245, 158, 11, 0.2)',
    limits: getLicenseLimitsForTier('LIFETIME'),
    highlights: [
      'Never expires — permanent all-feature access',
      '3 concurrent active devices across Desktop, Web & Mobile',
    ],
  },
];

export function getLicenseTierMeta(tier: LicenseTier): LicenseTierMeta {
  return (
    LICENSE_TIER_CATALOG.find((t) => t.tier === tier) ??
    LEGACY_LICENSE_TIER_CATALOG.find((t) => t.tier === tier) ??
    LICENSE_TIER_CATALOG[0]
  );
}

/**
 * Full TradingView-Style Feature Comparison Matrix matching the exact Free / Lite / Pro spec.
 */
export const TRADINGVIEW_PLAN_COMPARISON_GROUPS: readonly PlanComparisonGroup[] = [
  {
    id: 'data-charts',
    title: 'Data, Charts & Intervals',
    rows: [
      {
        id: 'realtime-data',
        label: 'Real-Time Market Data (Connect Broker)',
        sublabel: 'BYO broker API — FYERS, Zerodha, MT5, cTrader, Binance, CoinDCX & more',
        free: 'FREE',
        lite: 'FREE',
        pro: 'FREE',
      },
      { id: 'connected-brokers', label: 'Connected Brokers Simultaneously', free: '1 broker', lite: '5 brokers', pro: '16 brokers' },
      { id: 'charts-per-tab', label: 'Charts per Tab', free: '1 chart', lite: '3 charts', pro: '6 charts' },
      { id: 'drawings', label: 'Chart Drawings & Templates', free: 'Unlimited', lite: 'Unlimited', pro: 'Unlimited' },
      {
        id: 'custom-intervals',
        label: 'Custom Intervals',
        free: 'Standard only',
        lite: 'Hour, Day, Month',
        pro: 'Min, Hour, Day, Month + Sec/Tick',
      },
      { id: 'historic-bars', label: 'Historic Bars Loaded', free: '3,000 bars', lite: '10,000 bars', pro: '20,000 bars' },
      { id: 'line-chart', label: 'Candlestick & Line Chart', free: true, lite: true, pro: true },
      { id: 'volume-candles', label: 'Volume Candles', free: false, lite: false, pro: true },
      { id: 'renko-chart', label: 'Renko Charts', free: false, lite: false, pro: true },
      { id: 'bar-replay', label: 'Multi-Speed Bar Replay', free: false, lite: true, pro: true },
    ],
  },
  {
    id: 'orderflow-indicators',
    title: 'Orderflow, Profiles & Indicators',
    rows: [
      { id: 'indicators-per-chart', label: 'Indicators per Chart', free: '2', lite: '5', pro: '10' },
      { id: 'core-indicators', label: 'EMA & SMA, Supertrend, MACD, Bollinger Band', free: true, lite: true, pro: true },
      { id: 'atr-indicator', label: 'ATR (Average True Range)', free: false, lite: false, pro: true },
      { id: 'volume-profile', label: 'Volume Profile (VRVP / FRVP / SVP / PVP)', free: false, lite: true, pro: true },
      { id: 'volume-footprint', label: 'Volume Footprint', free: false, lite: 'Indian Market', pro: 'All Markets' },
      { id: 'market-profile', label: 'Market Profile (TPO)', free: false, lite: true, pro: true },
      { id: 'orderflow-zone', label: 'Orderflow Zone (HVN)', free: false, lite: true, pro: true },
      { id: 'big-trade-bubble', label: 'Big Trade Bubble', free: false, lite: false, pro: true },
      { id: 'bid-ask-dom', label: 'Bid & Ask (DOM / L2 / Heatmap / Liquidity Radar)', free: false, lite: false, pro: true },
      { id: 'imbalance', label: 'Stacked Imbalance Levels', free: false, lite: false, pro: true },
      { id: 'heavy-absorption', label: 'Heavy Absorption', free: false, lite: false, pro: true },
      { id: 'delta-profile', label: 'Delta Profile', free: false, lite: false, pro: true },
    ],
  },
  {
    id: 'alerts-ai-pro',
    title: 'Alerts, AI, Pro Tools & Account Sync',
    rows: [
      { id: 'watchlist', label: 'Watchlist Symbols', free: '10', lite: '25', pro: '50' },
      { id: 'price-alerts', label: 'Price Alerts (incl. 24/7 Cloud Alerts)', free: '3', lite: '20', pro: '50' },
      { id: 'ai-scans', label: 'AI Scans / Month', free: '10', lite: '100', pro: '200' },
      { id: 'option-chain-pro', label: 'Option Chain Pro, Greeks & Payoff', free: false, lite: false, pro: true },
      { id: 'python-studio', label: 'Python Script Studio & Backtester', free: false, lite: false, pro: true },
      { id: 'devices', label: 'Email-Bound Devices (Desktop + Web + Mobile)', free: 'All 3 devices', lite: 'All 3 devices', pro: 'All 3 devices' },
      { id: 'no-ads', label: 'No Ads', free: false, lite: true, pro: true },
      { id: 'priority-support', label: 'Priority Support', free: false, lite: false, pro: true },
    ],
  },
];

export function formatLicenseKeyDraft(raw: string): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/_/g, '-')
    .replace(/[^A-Z0-9-]/g, '');
  if (clean.includes('-')) {
    return clean.slice(0, 26);
  }
  // Auto-hyphenate pasted contiguous strings like TIBGLITE7K9M2XPQ8N4V or TIBGPRO7K9M2XPQ8N4V (also supports legacy INSV)
  const match = clean.match(/^(TIBG|INSV)(LITE|PRO|INST|LIFE)([A-Z0-9]{0,12})$/);
  if (!match) return clean.slice(0, 26);
  const rest = match[3];
  const groups = [match[1], match[2]];
  for (let i = 0; i < rest.length; i += 4) {
    groups.push(rest.slice(i, i + 4));
  }
  return groups.join('-');
}

export function isValidLicenseKeyClientFormat(raw: string): boolean {
  const normalized = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/_/g, '-');
  return /^(?:TIBG|INSV)-(?:LITE|PRO|INST|LIFE)-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(
    normalized,
  );
}

export function getMultiChartPaneCountForLayout(layout: string): number {
  const clean = String(layout || '1x').trim().toLowerCase();
  if (clean === '1x') return 1;
  // Handle explicit grid notation like 2x2 (4), 2x3 (6), 3x2 (6), 2x4 (8)
  const gridMatch = clean.match(/^(\d+)x(\d+)$/);
  if (gridMatch) {
    const prod = Number(gridMatch[1]) * Number(gridMatch[2]);
    if (Number.isFinite(prod) && prod >= 1) return prod;
  }
  // Handle shorthand layouts like 2h, 2v, 3l, 3c, 4x, 5g, 6g, 8g
  const leadingMatch = clean.match(/^(\d+)/);
  if (leadingMatch) {
    const n = Number(leadingMatch[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  if (clean.includes('2')) return 2;
  if (clean.includes('3')) return 3;
  if (clean.includes('4')) return 4;
  if (clean.includes('6')) return 6;
  if (clean.includes('8')) return 8;
  return 1;
}
