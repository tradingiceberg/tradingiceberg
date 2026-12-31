/**
 * Store-agnostic Workspace Commercial Entitlement Reconciler (`enforceLicenseEntitlementsWithStore`).
 *
 * Kept separate from `useAppStore` so Zustand store slices (`chartSessionAuthSlice.ts`) can import
 * it statically without circular module dependencies or Rollup mixed static/dynamic chunk warnings.
 */

import type { AppState } from '../store/types';
import { sharedLicenseManager } from './licenseManager';

const PROFILE_DRAWING_TOOLS = new Set(['frvp', 'avp', 'frdp', 'adp', 'frvdt']);

export function enforceLicenseEntitlementsWithStore(
  getState: () => AppState,
  setState: (partial: Partial<AppState>) => void,
): boolean {
  if (sharedLicenseManager.getEffectiveEnforcementMode() === 'permissive') {
    return false;
  }

  const st = getState();
  const patch: Record<string, unknown> = {};
  let changed = false;

  const activeCtx = {
    instrumentId: st.selectedInstrumentId,
    symbol: st.selectedSymbol,
  };
  const activeChartAccess = sharedLicenseManager.checkChartTypeAccess(st.activeChartType, activeCtx);
  const canVolProfile = sharedLicenseManager.checkFeatureAccess('volumeProfile').allowed;
  const canDeltaProfile = sharedLicenseManager.checkFeatureAccess('deltaProfile').allowed;
  const canMarketProfile = sharedLicenseManager.checkFeatureAccess('marketProfile').allowed;
  const canOrderflowZones = sharedLicenseManager.checkFeatureAccess('orderflowZones').allowed;
  const canImbalance = sharedLicenseManager.checkFeatureAccess('imbalanceLevels').allowed;
  const canAbsorption = sharedLicenseManager.checkFeatureAccess('heavyAbsorption').allowed;
  const canBigBubbles = sharedLicenseManager.checkFeatureAccess('bigTradeBubbles').allowed;
  const canBidAskDom = sharedLicenseManager.checkFeatureAccess('bidAskDom').allowed;
  const canRadar = sharedLicenseManager.checkFeatureAccess('liquidityRadar').allowed;
  const canOrderflowMarkers = sharedLicenseManager.checkFeatureAccess('orderflowMarkers').allowed;
  const canAtr = sharedLicenseManager.checkFeatureAccess('atrIndicator').allowed;
  const canReplay = sharedLicenseManager.checkFeatureAccess('barReplay').allowed;
  const canPulse = sharedLicenseManager.checkFeatureAccess('insiderPulse').allowed;
  const canPython = sharedLicenseManager.checkFeatureAccess('pythonStudio').allowed;
  const canOptions = sharedLicenseManager.checkFeatureAccess('optionChainPro').allowed;

  // Always sweep EVERY tab in chartTabs (chartType & timeframe), not just when the active tab fails!
  let tabsDirty = false;
  const sanitizedTabs = st.chartTabs.map((t) => {
    const nextChartType = sharedLicenseManager.resolveEntitledChartType(t.chartType, {
      instrumentId: t.instrumentId,
      symbol: t.symbol,
    });
    const nextTimeframe = sharedLicenseManager.resolveEntitledTimeframe(t.timeframe, st.customTimeframes);
    if (nextChartType !== t.chartType || nextTimeframe !== t.timeframe) {
      tabsDirty = true;
      return { ...t, chartType: nextChartType, timeframe: nextTimeframe };
    }
    return t;
  });
  if (tabsDirty) {
    patch.chartTabs = sanitizedTabs;
    changed = true;
  }

  if (!activeChartAccess.allowed) {
    patch.activeChartType = 'candlestick';
    changed = true;
  }

  const tfAccess = sharedLicenseManager.checkTimeframeAccess(
    st.activeTimeframe,
    st.customTimeframes.includes(st.activeTimeframe),
  );
  if (!tfAccess.allowed && st.activeTimeframe !== '15m') {
    patch.activeTimeframe = '15m';
    changed = true;
  }

  if (!canReplay && (st.isReplayActive || st.isReplaySelecting)) {
    st.exitReplay();
    changed = true;
  }

  const mcAccess = sharedLicenseManager.checkMultiChartLayoutAccess(st.multiChartLayout);
  if (!mcAccess.allowed && st.multiChartLayout !== '1x') {
    patch.multiChartLayout = '1x';
    patch.workspaceLayout = { ...st.workspaceLayout, multiChartLayout: '1x' };
    changed = true;
  }

  if (!canVolProfile) {
    if (st.volumeProfileSettings.enabled) {
      patch.volumeProfileSettings = { ...st.volumeProfileSettings, enabled: false };
      changed = true;
    }
    if (st.frvpSettings.enabled) {
      patch.frvpSettings = { ...st.frvpSettings, enabled: false };
      changed = true;
    }
    if (st.svpSettings.enabled) {
      patch.svpSettings = { ...st.svpSettings, enabled: false };
      changed = true;
    }
    if (st.pvpSettings.enabled) {
      patch.pvpSettings = { ...st.pvpSettings, enabled: false };
      changed = true;
    }
    if (st.avpSettings.enabled) {
      patch.avpSettings = { ...st.avpSettings, enabled: false };
      changed = true;
    }
  }

  if (!canDeltaProfile) {
    if (st.vdpSettings.enabled) {
      patch.vdpSettings = { ...st.vdpSettings, enabled: false };
      changed = true;
    }
    if (st.vdtProfileSettings.enabled) {
      patch.vdtProfileSettings = { ...st.vdtProfileSettings, enabled: false };
      changed = true;
    }
  }

  if (!canMarketProfile) {
    if (st.isMarketProfileActive || st.marketProfileSettings.enabled) {
      patch.isMarketProfileActive = false;
      patch.marketProfileSettings = { ...st.marketProfileSettings, enabled: false };
      changed = true;
    }
  }

  if (!canRadar) {
    if (st.liquidityRadarSettings.enabled) {
      patch.liquidityRadarSettings = { ...st.liquidityRadarSettings, enabled: false };
      changed = true;
    }
    if (st.depthHeatmapEnabled) {
      patch.depthHeatmapEnabled = false;
      changed = true;
    }
  }

  if (!canBigBubbles && st.volumeBubbleSettings.enabled) {
    patch.volumeBubbleSettings = { ...st.volumeBubbleSettings, enabled: false };
    changed = true;
  }

  const ofm = st.orderflowMarkersSettings;
  const nextOfm = { ...ofm };
  let ofmChanged = false;
  if (!canOrderflowZones && nextOfm.hvnProfileEnabled) {
    nextOfm.hvnProfileEnabled = false;
    ofmChanged = true;
  }
  if (!canImbalance && nextOfm.imbalanceLevelsEnabled) {
    nextOfm.imbalanceLevelsEnabled = false;
    ofmChanged = true;
  }
  if (!canAbsorption && nextOfm.heavyAbsorptionEnabled) {
    nextOfm.heavyAbsorptionEnabled = false;
    ofmChanged = true;
  }
  if (!canOrderflowMarkers) {
    if (nextOfm.divergenceMarkersEnabled) {
      nextOfm.divergenceMarkersEnabled = false;
      ofmChanged = true;
    }
    if (nextOfm.sweepMarkersEnabled) {
      nextOfm.sweepMarkersEnabled = false;
      ofmChanged = true;
    }
    if (nextOfm.speedBurstEnabled) {
      nextOfm.speedBurstEnabled = false;
      ofmChanged = true;
    }
  }
  if (ofmChanged) {
    patch.orderflowMarkersSettings = nextOfm;
    changed = true;
  }

  if (!canPython) {
    if (st.isPythonStudioOpen) {
      patch.isPythonStudioOpen = false;
      changed = true;
    }
    if (st.activePythonOverlays.length > 0 || st.activePythonMarkers.length > 0) {
      patch.activePythonOverlays = [];
      patch.activePythonMarkers = [];
      changed = true;
    }
  }

  if (!canOptions && (st.activeWorkspace === 'options' || st.isOptionChainOpen)) {
    patch.activeWorkspace = 'chart';
    patch.isOptionChainOpen = false;
    const activeTab = st.chartTabs.find((t) => t.id === st.activeTabId);
    if (activeTab?.tabType === 'option-chain') {
      const fallbackChartTab = st.chartTabs.find((t) => t.tabType !== 'option-chain');
      if (fallbackChartTab) {
        patch.activeTabId = fallbackChartTab.id;
      }
    }
    changed = true;
  }

  if ((!canPulse && st.rightDockTab === 'pulse') || (!canBidAskDom && st.rightDockTab === 'orderbook')) {
    patch.rightDockTab = 'watchlist';
    changed = true;
  }

  if (!canPulse && st.scannerPreferences?.activeTool === 'insider-pulse') {
    patch.scannerPreferences = {
      ...st.scannerPreferences,
      activeTool: 'orderflow-funnel',
    };
    changed = true;
  }

  if (PROFILE_DRAWING_TOOLS.has(st.activeDrawingTool)) {
    const toolAllowed =
      st.activeDrawingTool === 'frvp' || st.activeDrawingTool === 'avp'
        ? canVolProfile
        : st.activeDrawingTool === 'frdp' ||
            st.activeDrawingTool === 'adp' ||
            st.activeDrawingTool === 'frvdt'
          ? canDeltaProfile
          : canMarketProfile;
    if (!toolAllowed) {
      patch.activeDrawingTool = 'crosshair';
      changed = true;
    }
  }

  const indLimit = sharedLicenseManager.checkIndicatorLimit(0).maxAllowed;
  const filteredIndicators = canAtr
    ? st.indicators
    : st.indicators.filter((ind) => ind.typeId !== 'atr');
  if (filteredIndicators.length !== st.indicators.length || filteredIndicators.length > indLimit) {
    patch.indicators = filteredIndicators.slice(0, indLimit);
    changed = true;
  }

  if (changed && Object.keys(patch).length > 0) {
    setState(patch as Partial<AppState>);
  }
  return changed;
}
