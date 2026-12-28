/**
 * Workspace Commercial Entitlement Reconciler (`enforceLicenseEntitlementsOnWorkspace`).
 *
 * Prevents paid features previewed in Simulation Mode, hydrated from an expired Pro/Institutional
 * session, or synced across devices from bleeding onto live broker sessions when the user's
 * current effective license tier (or device seat lock) does not authorize them.
 */

import { useAppStore } from '../store/useAppStore';
import { sharedLicenseManager } from './licenseManager';
import { isSimulationModeActive } from './simulationFeedEngine';

const PROFILE_DRAWING_TOOLS = new Set(['frvp', 'avp', 'frdp', 'adp', 'frvdt']);

export function enforceLicenseEntitlementsOnWorkspace(): boolean {
  if (
    sharedLicenseManager.getEffectiveEnforcementMode() === 'permissive' ||
    isSimulationModeActive()
  ) {
    return false;
  }

  const st = useAppStore.getState();
  const patch: Record<string, unknown> = {};
  let changed = false;

  const canFootprint = sharedLicenseManager.checkFeatureAccess('footprint').allowed;
  const canVolProfile = sharedLicenseManager.checkFeatureAccess('volumeProfile').allowed;
  const canDeltaProfile = sharedLicenseManager.checkFeatureAccess('deltaProfile').allowed;
  const canMarketProfile = sharedLicenseManager.checkFeatureAccess('marketProfile').allowed;
  const canRadar = sharedLicenseManager.checkFeatureAccess('liquidityRadar').allowed;
  const canOrderflowMarkers = sharedLicenseManager.checkFeatureAccess('orderflowMarkers').allowed;
  const canReplay = sharedLicenseManager.checkFeatureAccess('barReplay').allowed;
  const canPulse = sharedLicenseManager.checkFeatureAccess('insiderPulse').allowed;
  const canPython = sharedLicenseManager.checkFeatureAccess('pythonStudio').allowed;
  const canOptions = sharedLicenseManager.checkFeatureAccess('optionChainPro').allowed;

  if (!canFootprint && st.activeChartType === 'footprint') {
    patch.activeChartType = 'candlestick';
    patch.chartTabs = st.chartTabs.map((t) =>
      t.chartType === 'footprint' ? { ...t, chartType: 'candlestick' as const } : t,
    );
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

  if (!canDeltaProfile && st.vdpSettings.enabled) {
    patch.vdpSettings = { ...st.vdpSettings, enabled: false };
    changed = true;
  }

  if (!canMarketProfile) {
    if (st.isMarketProfileActive || st.marketProfileSettings.enabled) {
      patch.isMarketProfileActive = false;
      patch.marketProfileSettings = { ...st.marketProfileSettings, enabled: false };
      changed = true;
    }
    if (st.vdtProfileSettings.enabled) {
      patch.vdtProfileSettings = { ...st.vdtProfileSettings, enabled: false };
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

  if (!canOrderflowMarkers) {
    if (st.volumeBubbleSettings.enabled) {
      patch.volumeBubbleSettings = { ...st.volumeBubbleSettings, enabled: false };
      changed = true;
    }
    const ofm = st.orderflowMarkersSettings;
    if (
      ofm.divergenceMarkersEnabled ||
      ofm.hvnProfileEnabled ||
      ofm.imbalanceLevelsEnabled ||
      ofm.heavyAbsorptionEnabled ||
      ofm.sweepMarkersEnabled ||
      ofm.speedBurstEnabled
    ) {
      patch.orderflowMarkersSettings = {
        ...ofm,
        divergenceMarkersEnabled: false,
        hvnProfileEnabled: false,
        imbalanceLevelsEnabled: false,
        heavyAbsorptionEnabled: false,
        sweepMarkersEnabled: false,
        speedBurstEnabled: false,
      };
      changed = true;
    }
  }

  if (!canPython && st.isPythonStudioOpen) {
    patch.isPythonStudioOpen = false;
    changed = true;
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

  if (!canPulse && st.rightDockTab === 'pulse') {
    patch.rightDockTab = 'watchlist';
    changed = true;
  }

  if (PROFILE_DRAWING_TOOLS.has(st.activeDrawingTool)) {
    const toolAllowed =
      (st.activeDrawingTool === 'frvp' || st.activeDrawingTool === 'avp')
        ? canVolProfile
        : (st.activeDrawingTool === 'frdp' || st.activeDrawingTool === 'adp')
          ? canDeltaProfile
          : canMarketProfile;
    if (!toolAllowed) {
      patch.activeDrawingTool = 'crosshair';
      changed = true;
    }
  }

  const indLimit = sharedLicenseManager.checkIndicatorLimit(0).maxAllowed;
  if (st.indicators.length > indLimit) {
    patch.indicators = st.indicators.slice(0, indLimit);
    changed = true;
  }

  if (changed && Object.keys(patch).length > 0) {
    useAppStore.setState(patch);
  }
  return changed;
}
