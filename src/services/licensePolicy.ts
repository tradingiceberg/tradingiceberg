/**
 * Commercial Hybrid Licensing Policy (Bookmap-Style Tiers & Entitlements).
 *
 * Mirrors `cloudflare/worker/src/commercialLicensing.ts` on the client so Desktop, Web,
 * and Mobile render identical tier perks, limits, key formatting, and feature prompts.
 */

export type LicenseTier = 'FREE' | 'PRO' | 'INSTITUTIONAL' | 'LIFETIME';
export type LicenseStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'SUSPENDED';

export type LicenseFeatureId =
  | 'footprint'
  | 'volumeProfile'
  | 'deltaProfile'
  | 'marketProfile'
  | 'liquidityRadar'
  | 'orderflowMarkers'
  | 'insiderPulse'
  | 'barReplay'
  | 'multiChart'
  | 'optionChainPro'
  | 'cloudAlerts'
  | 'pythonStudio';

export interface LicenseLimits {
  maxDevices: number;
  maxMultiChartPanes: number;
  maxActiveIndicators: number;
  maxActiveAlerts: number;
  maxBrokers: number;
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
  highlights: readonly string[];
  limits: LicenseLimits;
}

export const LICENSE_TIER_RANK: Record<LicenseTier, number> = {
  FREE: 0,
  PRO: 1,
  INSTITUTIONAL: 2,
  LIFETIME: 3,
};

export const LICENSE_FEATURE_CATALOG: Record<LicenseFeatureId, LicenseFeatureMeta> = {
  footprint: {
    id: 'footprint',
    title: 'Footprint Orderflow Charts',
    description: 'Bid x Ask imbalances, POC, stacked zones & real-tick cluster ladders.',
    requiredTier: 'PRO',
  },
  volumeProfile: {
    id: 'volumeProfile',
    title: 'Volume Profile Suite (VRVP / FRVP / SVP / PVP)',
    description: 'Visible-range, fixed-range, session & periodic volume profiles with POC/VAH/VAL.',
    requiredTier: 'PRO',
  },
  deltaProfile: {
    id: 'deltaProfile',
    title: 'Anchored & Fixed-Range Delta Profile',
    description: 'Price-level buy/sell delta histogram with cumulative delta skew.',
    requiredTier: 'PRO',
  },
  barReplay: {
    id: 'barReplay',
    title: 'Multi-Speed Bar Replay & Paper Backtesting',
    description: 'Step-by-step historical replay with synchronized paper orders and PnL.',
    requiredTier: 'PRO',
  },
  multiChart: {
    id: 'multiChart',
    title: 'Multi-Chart Synchronized Layouts (2x – 8x)',
    description: 'Crosshair, symbol, timeframe & date-range synced multi-pane grids.',
    requiredTier: 'PRO',
  },
  optionChainPro: {
    id: 'optionChainPro',
    title: 'Option Chain, Greeks & Strategy Payoff Builder',
    description: 'Live OI/COI walls, IV smile, GEX/Max-Pain & multi-leg payoff charts.',
    requiredTier: 'PRO',
  },
  cloudAlerts: {
    id: 'cloudAlerts',
    title: '24/7 Cloud Alerts (Push, Telegram, Email & Webhook)',
    description: 'Server-side alert monitoring even while your laptop is closed.',
    requiredTier: 'PRO',
  },
  liquidityRadar: {
    id: 'liquidityRadar',
    title: 'Liquidity Radar, DOM Heatmap & Spoof Detector',
    description: 'Bookmap-style resting liquidity ribbon, whale walls, icebergs & liquidation clusters.',
    requiredTier: 'INSTITUTIONAL',
  },
  marketProfile: {
    id: 'marketProfile',
    title: 'Market Profile (TPO) & VDT Triple Profile',
    description: '30-minute TPO letters, Initial Balance, single prints & Volume+Delta+TPO overlay.',
    requiredTier: 'INSTITUTIONAL',
  },
  orderflowMarkers: {
    id: 'orderflowMarkers',
    title: 'Institutional Volume Bubbles & Orderflow Markers',
    description: 'Delta divergence, heavy absorption, HVN levels & live whale print bubbles.',
    requiredTier: 'INSTITUTIONAL',
  },
  insiderPulse: {
    id: 'insiderPulse',
    title: 'Insider Pulse (Whale / Sweep / Liquidation Stream)',
    description: 'Cross-symbol real-time institutional sweep & liquidation cascade radar.',
    requiredTier: 'INSTITUTIONAL',
  },
  pythonStudio: {
    id: 'pythonStudio',
    title: 'Quant Script Studio & Strategy Backtester',
    description: 'Custom indicator scripting, backtest equity curves & trade metrics.',
    requiredTier: 'INSTITUTIONAL',
  },
};

export function getLicenseLimitsForTier(tier: LicenseTier, maxDevicesOverride?: number | null): LicenseLimits {
  const base: Record<LicenseTier, LicenseLimits> = {
    FREE: {
      maxDevices: 1,
      maxMultiChartPanes: 1,
      maxActiveIndicators: 3,
      maxActiveAlerts: 3,
      maxBrokers: 1,
    },
    PRO: {
      maxDevices: 2,
      maxMultiChartPanes: 4,
      maxActiveIndicators: 15,
      maxActiveAlerts: 25,
      maxBrokers: 3,
    },
    INSTITUTIONAL: {
      maxDevices: 3,
      maxMultiChartPanes: 8,
      maxActiveIndicators: 50,
      maxActiveAlerts: 100,
      maxBrokers: 15,
    },
    LIFETIME: {
      maxDevices: 3,
      maxMultiChartPanes: 8,
      maxActiveIndicators: 50,
      maxActiveAlerts: 100,
      maxBrokers: 15,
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

export const LICENSE_TIER_CATALOG: readonly LicenseTierMeta[] = [
  {
    tier: 'FREE',
    label: 'Starter (Free)',
    shortLabel: 'FREE',
    tagline: 'Core charting, 1 personal broker feed & Simulation Mode.',
    accentColor: '#94A3B8',
    badgeBg: 'rgba(148, 163, 184, 0.16)',
    limits: getLicenseLimitsForTier('FREE'),
    highlights: [
      '1 active device seat',
      '1 personal BYO broker connection',
      'Full Simulation Mode synthetic preview',
      'Core candlesticks, drawings & Paper Trading',
    ],
  },
  {
    tier: 'PRO',
    label: 'Pro Trader',
    shortLabel: 'PRO',
    tagline: 'Footprint, Volume Profile, Multi-Chart (4x), Replay & Option Chain.',
    accentColor: '#3B82F6',
    badgeBg: 'rgba(59, 130, 246, 0.18)',
    limits: getLicenseLimitsForTier('PRO'),
    highlights: [
      '2 concurrent devices (Desktop + Mobile)',
      'Footprint Charts + Volume & Delta Profiles',
      'Up to 4-chart synced layouts & Bar Replay',
      'Option Chain Pro + 25 Cloud Alerts + 3 Brokers',
    ],
  },
  {
    tier: 'INSTITUTIONAL',
    label: 'Institutional / Quant',
    shortLabel: 'INST',
    tagline: 'Full Bookmap-grade Orderflow, Heatmap, TPO, Pulse & Quant Studio.',
    accentColor: '#A855F7',
    badgeBg: 'rgba(168, 85, 247, 0.2)',
    limits: getLicenseLimitsForTier('INSTITUTIONAL'),
    highlights: [
      '3 concurrent devices (Desktop + Web + Mobile)',
      'Liquidity Radar Heatmap, Spoof Detector & Volume Bubbles',
      'Market Profile (TPO), VDT Triple Profile & Insider Pulse',
      'Synced Multi-Chart layouts, Python Quant Studio & 100 Cloud Alerts',
    ],
  },
  {
    tier: 'LIFETIME',
    label: 'Founder Lifetime',
    shortLabel: 'LIFE',
    tagline: 'Perpetual Institutional access with zero recurring renewals.',
    accentColor: '#F59E0B',
    badgeBg: 'rgba(245, 158, 11, 0.2)',
    limits: getLicenseLimitsForTier('LIFETIME'),
    highlights: [
      'Never expires — permanent Institutional tier',
      '3 concurrent active devices across all platforms',
      'All future Orderflow & Quant upgrades included',
      'Redeemable via INSV-LIFE-* license key',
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
    return clean.slice(0, 25);
  }
  // Auto-hyphenate pasted contiguous strings like INSVPRO7K9M2XPQ8N4V
  const match = clean.match(/^(INSV)(PRO|INST|LIFE)([A-Z0-9]{0,12})$/);
  if (!match) return clean.slice(0, 25);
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
  return /^INSV-(?:PRO|INST|LIFE)-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(
    normalized,
  );
}

export function getMultiChartPaneCountForLayout(layout: string): number {
  const clean = String(layout || '1x').trim().toLowerCase();
  if (clean === '1x') return 1;
  const match = clean.match(/^(\d+)x/);
  if (match) {
    const n = Number(match[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  if (clean.includes('2')) return 2;
  if (clean.includes('3')) return 3;
  if (clean.includes('4')) return 4;
  if (clean.includes('6')) return 6;
  if (clean.includes('8')) return 8;
  return 1;
}
