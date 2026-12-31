import type {
  FootprintBlockSizeMode,
  FootprintDisplaySettings,
  FootprintScalingMode,
  FootprintStyleMode,
  FootprintTickGroupingMode,
} from '../types/market';

export const FOOTPRINT_RENDERING_ENABLED = true;

export const ALLOWED_TICK_MULTIPLIERS: ReadonlySet<FootprintTickGroupingMode> = new Set([
  'auto',
  1,
  2,
  5,
  10,
  25,
  50,
  100,
  250,
  500,
  1000,
]);

export const DEFAULT_FOOTPRINT_SETTINGS: Readonly<FootprintDisplaySettings> = Object.freeze({
  styleMode: 'bid-ask',
  dataMode: 'all',
  clusterAlignment: 'right',
  blockSizeMode: 'auto',
  manualBlockSize: 0,
  atrMultiplier: 1,
  atrPeriod: 14,
  showBidAskCells: true,
  showDelta: true,
  highlightPoc: true,
  pocColor: '#FACC15',
  highlightImbalance: true,
  bidImbalanceColor: '#FF6B78',
  askImbalanceColor: '#22C55E',
  imbalanceRatio: 3.0,
  imbalanceMinVolume: 0,
  imbalanceMinDiff: 0,
  imbalanceMode: 'diagonal',
  imbalanceIgnoreZeroEdge: true,
  highlightStackedImbalance: true,
  stackedImbalanceMinLevels: 3,
  stackedBuyColor: '#089981',
  stackedSellColor: '#F23645',
  extendStackedZones: true,
  unmitigatedZonesOnly: false,
  showNakedPoc: false,
  nakedPocColor: '#F59E0B',
  stackedZoneOpacity: 0.25,
  showUnfinishedBusiness: false,
  unfinishedBusinessColor: '#A855F7',
  extendUnfinishedLines: false,
  unmitigatedUnfinishedOnly: true,
  showAbsorptionZones: false,
  absorptionColor: '#F97316',
  showExhaustionPrints: false,
  exhaustionColor: '#06B6D4',
  showSinglePrintNodes: false,
  tickMultiplier: 'auto',
  fontSize: 10,
  cellOpacity: 0.85,
  showUnclassifiedBadge: true,
  showCellColor: true,
  showVolumeHistogram: false,
  showValueArea: false,
  showClusterBorder: false,
  buyCellColor: '#089981',
  sellCellColor: '#F23645',
  showBarHeaderStats: true,
  showBarDelta: true,
  showBarTotalVolume: true,
  showBarCvd: true,
  showBarDeltaChange: false,
  showBarMaxMinDelta: false,
  showBarDeltaFinish: false,
  showBarBuySellPct: false,
  showBarTradeCount: false,
  showBarDeltaPct: false,
  showBarCotHighLow: false,
  barStatsFontSize: 10,
  barStatsPlacement: 'table',
  scalingMode: 'per-bar',
  minClusterVolumeFilter: 0,
  whaleClusterThreshold: 0,
  whaleClusterColor: '#F59E0B',
  showClusterHoverInspector: true,
  autoLodEnabled: true,
});

function sanitizeHexColor(val: unknown, fallback: string): string {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    return val.trim().toUpperCase();
  }
  return fallback;
}

export function sanitizeFootprintSettings(
  raw?: Partial<Record<keyof FootprintDisplaySettings, unknown>> | null,
  fallback: FootprintDisplaySettings = DEFAULT_FOOTPRINT_SETTINGS,
): FootprintDisplaySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback };
  }
  const ratioRaw = Number(raw.imbalanceRatio);
  const ratio = Number.isFinite(ratioRaw)
    ? Math.max(1.5, Math.min(10, Math.round(ratioRaw * 10) / 10))
    : fallback.imbalanceRatio;

  const minVolRaw = Number(raw.imbalanceMinVolume);
  const minVol = Number.isFinite(minVolRaw) && minVolRaw >= 0 ? minVolRaw : fallback.imbalanceMinVolume;

  const multRaw = raw.tickMultiplier as FootprintTickGroupingMode | undefined;
  const tickMultiplier: FootprintTickGroupingMode =
    multRaw !== undefined && ALLOWED_TICK_MULTIPLIERS.has(multRaw)
      ? multRaw
      : fallback.tickMultiplier;

  const fontRaw = Number(raw.fontSize);
  const fontSize = Number.isFinite(fontRaw)
    ? Math.max(8, Math.min(14, Math.round(fontRaw)))
    : fallback.fontSize;

  const opacityRaw = Number(raw.cellOpacity);
  const cellOpacity = Number.isFinite(opacityRaw)
    ? Math.max(0.2, Math.min(1, Math.round(opacityRaw * 100) / 100))
    : fallback.cellOpacity;

  const styleMode: FootprintStyleMode =
    raw.styleMode === 'bid-ask' ||
    raw.styleMode === 'bid-ask-profile' ||
    raw.styleMode === 'volume' ||
    raw.styleMode === 'delta' ||
    raw.styleMode === 'volume-delta' ||
    raw.styleMode === 'trades' ||
    raw.styleMode === 'profile-bid-ask' ||
    raw.styleMode === 'delta-pct' ||
    raw.styleMode === 'bid-ask-delta'
      ? raw.styleMode
      : fallback.styleMode ?? 'bid-ask';

  const blockSizeMode: FootprintBlockSizeMode =
    raw.blockSizeMode === 'auto' || raw.blockSizeMode === 'manual' || raw.blockSizeMode === 'atr'
      ? raw.blockSizeMode
      : fallback.blockSizeMode ?? 'auto';

  const manualRaw = Number(raw.manualBlockSize);
  const manualBlockSize =
    Number.isFinite(manualRaw) && manualRaw >= 0
      ? Math.min(1_000_000, manualRaw)
      : fallback.manualBlockSize ?? 0;

  const atrMultRaw = Number(raw.atrMultiplier);
  const atrMultiplier =
    Number.isFinite(atrMultRaw) && atrMultRaw > 0
      ? Math.max(0.05, Math.min(20, Math.round(atrMultRaw * 100) / 100))
      : fallback.atrMultiplier ?? 1;

  const atrPeriodRaw = Number(raw.atrPeriod);
  const atrPeriod =
    Number.isFinite(atrPeriodRaw) && atrPeriodRaw >= 2
      ? Math.max(2, Math.min(200, Math.round(atrPeriodRaw)))
      : fallback.atrPeriod ?? 14;

  const parseNonNeg = (val: unknown, fb: number): number => {
    if (val === null || val === undefined || val === '') return fb;
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : fb;
  };

  return {
    styleMode,
    dataMode:
      raw.dataMode === 'executed-trades-only' || raw.dataMode === 'all'
        ? raw.dataMode
        : fallback.dataMode ?? 'all',
    blockSizeMode,
    manualBlockSize,
    atrMultiplier,
    atrPeriod,
    showBidAskCells:
      typeof raw.showBidAskCells === 'boolean' ? raw.showBidAskCells : fallback.showBidAskCells,
    showDelta: typeof raw.showDelta === 'boolean' ? raw.showDelta : fallback.showDelta,
    highlightPoc: typeof raw.highlightPoc === 'boolean' ? raw.highlightPoc : fallback.highlightPoc,
    pocColor: sanitizeHexColor(raw.pocColor, fallback.pocColor ?? '#FACC15'),
    highlightImbalance:
      typeof raw.highlightImbalance === 'boolean'
        ? raw.highlightImbalance
        : fallback.highlightImbalance,
    bidImbalanceColor: sanitizeHexColor(
      raw.bidImbalanceColor,
      fallback.bidImbalanceColor ?? '#FF6B78',
    ),
    askImbalanceColor: sanitizeHexColor(
      raw.askImbalanceColor,
      fallback.askImbalanceColor ?? '#2DD4BF',
    ),
    imbalanceRatio: ratio,
    imbalanceMinVolume: minVol,
    imbalanceMinDiff: parseNonNeg(raw.imbalanceMinDiff, fallback.imbalanceMinDiff ?? 0),
    imbalanceMode:
      raw.imbalanceMode === 'horizontal' || raw.imbalanceMode === 'diagonal'
        ? raw.imbalanceMode
        : fallback.imbalanceMode ?? 'diagonal',
    imbalanceIgnoreZeroEdge:
      typeof raw.imbalanceIgnoreZeroEdge === 'boolean'
        ? raw.imbalanceIgnoreZeroEdge
        : fallback.imbalanceIgnoreZeroEdge ?? true,
    highlightStackedImbalance:
      typeof raw.highlightStackedImbalance === 'boolean'
        ? raw.highlightStackedImbalance
        : fallback.highlightStackedImbalance ?? true,
    stackedImbalanceMinLevels:
      Number.isFinite(Number(raw.stackedImbalanceMinLevels))
        ? Math.max(2, Math.min(10, Math.round(Number(raw.stackedImbalanceMinLevels))))
        : fallback.stackedImbalanceMinLevels ?? 3,
    stackedBuyColor: sanitizeHexColor(raw.stackedBuyColor, fallback.stackedBuyColor ?? '#089981'),
    stackedSellColor: sanitizeHexColor(raw.stackedSellColor, fallback.stackedSellColor ?? '#F23645'),
    extendStackedZones:
      typeof raw.extendStackedZones === 'boolean'
        ? raw.extendStackedZones
        : fallback.extendStackedZones ?? true,
    unmitigatedZonesOnly:
      typeof raw.unmitigatedZonesOnly === 'boolean'
        ? raw.unmitigatedZonesOnly
        : fallback.unmitigatedZonesOnly ?? false,
    showNakedPoc: false,
    nakedPocColor: sanitizeHexColor(raw.nakedPocColor, fallback.nakedPocColor ?? '#F59E0B'),
    stackedZoneOpacity:
      Number.isFinite(Number(raw.stackedZoneOpacity))
        ? Math.max(0.05, Math.min(1, Math.round(Number(raw.stackedZoneOpacity) * 100) / 100))
        : fallback.stackedZoneOpacity ?? 0.25,
    showUnfinishedBusiness: false,
    unfinishedBusinessColor: sanitizeHexColor(
      raw.unfinishedBusinessColor,
      fallback.unfinishedBusinessColor ?? '#A855F7',
    ),
    extendUnfinishedLines: false,
    unmitigatedUnfinishedOnly:
      typeof raw.unmitigatedUnfinishedOnly === 'boolean'
        ? raw.unmitigatedUnfinishedOnly
        : fallback.unmitigatedUnfinishedOnly ?? true,
    showAbsorptionZones: false,
    absorptionColor: sanitizeHexColor(
      raw.absorptionColor,
      fallback.absorptionColor ?? '#F97316',
    ),
    showExhaustionPrints: false,
    exhaustionColor: sanitizeHexColor(
      raw.exhaustionColor,
      fallback.exhaustionColor ?? '#06B6D4',
    ),
    showSinglePrintNodes: false,
    tickMultiplier,
    fontSize,
    cellOpacity,
    showUnclassifiedBadge:
      typeof raw.showUnclassifiedBadge === 'boolean'
        ? raw.showUnclassifiedBadge
        : fallback.showUnclassifiedBadge,
    showCellColor:
      typeof raw.showCellColor === 'boolean'
        ? raw.showCellColor
        : fallback.showCellColor ?? true,
    showValueArea:
      typeof raw.showValueArea === 'boolean'
        ? raw.showValueArea
        : fallback.showValueArea ?? false,
    showClusterBorder:
      typeof raw.showClusterBorder === 'boolean'
        ? raw.showClusterBorder
        : fallback.showClusterBorder ?? false,
    buyCellColor: sanitizeHexColor(raw.buyCellColor, fallback.buyCellColor ?? '#089981'),
    sellCellColor: sanitizeHexColor(raw.sellCellColor, fallback.sellCellColor ?? '#F23645'),
    showBarHeaderStats:
      typeof raw.showBarHeaderStats === 'boolean'
        ? raw.showBarHeaderStats
        : fallback.showBarHeaderStats ?? true,
    showBarDelta:
      typeof raw.showBarDelta === 'boolean'
        ? raw.showBarDelta
        : fallback.showBarDelta ?? true,
    showBarTotalVolume:
      typeof raw.showBarTotalVolume === 'boolean'
        ? raw.showBarTotalVolume
        : fallback.showBarTotalVolume ?? true,
    showBarCvd:
      typeof raw.showBarCvd === 'boolean'
        ? raw.showBarCvd
        : fallback.showBarCvd ?? true,
    showBarDeltaChange:
      typeof raw.showBarDeltaChange === 'boolean'
        ? raw.showBarDeltaChange
        : fallback.showBarDeltaChange ?? true,
    showBarMaxMinDelta:
      typeof raw.showBarMaxMinDelta === 'boolean'
        ? raw.showBarMaxMinDelta
        : fallback.showBarMaxMinDelta ?? true,
    showBarDeltaFinish:
      typeof raw.showBarDeltaFinish === 'boolean'
        ? raw.showBarDeltaFinish
        : fallback.showBarDeltaFinish ?? true,
    showBarBuySellPct:
      typeof raw.showBarBuySellPct === 'boolean'
        ? raw.showBarBuySellPct
        : fallback.showBarBuySellPct ?? true,
    showBarTradeCount:
      typeof raw.showBarTradeCount === 'boolean'
        ? raw.showBarTradeCount
        : fallback.showBarTradeCount ?? false,
    showBarDeltaPct:
      typeof raw.showBarDeltaPct === 'boolean'
        ? raw.showBarDeltaPct
        : fallback.showBarDeltaPct ?? true,
    barStatsFontSize:
      Number.isFinite(Number(raw.barStatsFontSize))
        ? Math.max(8, Math.min(16, Math.round(Number(raw.barStatsFontSize))))
        : fallback.barStatsFontSize ?? 10,
    barStatsPlacement:
      raw.barStatsPlacement === 'candle' || raw.barStatsPlacement === 'table'
        ? raw.barStatsPlacement
        : fallback.barStatsPlacement ?? 'table',
    showVolumeHistogram:
      typeof raw.showVolumeHistogram === 'boolean'
        ? raw.showVolumeHistogram
        : fallback.showVolumeHistogram ?? false,
    clusterAlignment:
      raw.clusterAlignment === 'left' ||
      raw.clusterAlignment === 'center' ||
      raw.clusterAlignment === 'right'
        ? raw.clusterAlignment
        : fallback.clusterAlignment ?? 'right',
    showBarCotHighLow:
      typeof raw.showBarCotHighLow === 'boolean'
        ? raw.showBarCotHighLow
        : fallback.showBarCotHighLow ?? true,
    scalingMode:
      raw.scalingMode === 'per-bar' || raw.scalingMode === 'visible-viewport'
        ? (raw.scalingMode as FootprintScalingMode)
        : fallback.scalingMode ?? 'per-bar',
    minClusterVolumeFilter: parseNonNeg(
      raw.minClusterVolumeFilter,
      fallback.minClusterVolumeFilter ?? 0,
    ),
    whaleClusterThreshold: parseNonNeg(
      raw.whaleClusterThreshold,
      fallback.whaleClusterThreshold ?? 0,
    ),
    whaleClusterColor: sanitizeHexColor(raw.whaleClusterColor, fallback.whaleClusterColor ?? '#F59E0B'),
    showClusterHoverInspector:
      typeof raw.showClusterHoverInspector === 'boolean'
        ? raw.showClusterHoverInspector
        : fallback.showClusterHoverInspector ?? true,
    autoLodEnabled:
      typeof raw.autoLodEnabled === 'boolean'
        ? raw.autoLodEnabled
        : fallback.autoLodEnabled ?? true,
  };
}
