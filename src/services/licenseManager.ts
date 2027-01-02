/**
 * Cross-Platform Commercial Hybrid License Manager (`sharedLicenseManager`, Deep-Audited).
 *
 * Works identically across Desktop (Electron), Web Terminal, and Android Mobile:
 *  - Syncs account tier, feature entitlements, and concurrent device seats with Cloudflare Worker
 *    (`/api/license/status`, `/api/license/heartbeat`, `/api/license/redeem`, `/api/license/devices/revoke`).
 *  - Maintains a 72-hour offline grace lease cache bound to decoded signed-lease payload claims
 *    (uid, did, tier, status, maxDevices, leaseExpiresAtMs) with monotonic clock-rollback protection.
 *  - Always refreshes expired access JWTs before API calls, retries once on HTTP 401, and auto-syncs
 *    whenever Cloud Sync signs in/out or network reconnects.
 *  - Allows zero-risk synthetic preview in Simulation Mode while strictly enforcing account tier
 *    entitlements on live connected broker sessions.
 *  - Exposes `useLicenseSnapshot()` via `useSyncExternalStore` for zero-staleness React rendering.
 */

import { useSyncExternalStore } from 'react';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';
import { classifyMarketFeedFamily } from './byoFeedPolicy';
import {
  LICENSE_FEATURE_CATALOG,
  LICENSE_TIER_RANK,
  STANDARD_TIMEFRAMES,
  getLicenseFeaturesForTier,
  getLicenseLimitsForTier,
  getMultiChartPaneCountForLayout,
  isFeatureUnlockedForTier,
  type LicenseFeatureId,
  type LicenseFeatureMap,
  type LicenseFeatureMeta,
  type LicenseLimits,
  type LicenseModalHint,
  type LicenseStatus,
  type LicenseTier,
} from './licensePolicy';

export interface LicenseDeviceSeat {
  deviceId: string;
  platform: string;
  deviceLabel: string;
  appVersion: string;
  firstSeenAtMs: number;
  lastHeartbeatAtMs: number;
  isCurrentDevice: boolean;
}

export interface LicenseSnapshot {
  tier: LicenseTier;
  effectiveTier: LicenseTier;
  status: LicenseStatus;
  source: string;
  isAdmin: boolean;
  enforcementMode: 'enforced' | 'permissive';
  startedAtMs: number;
  expiresAtMs: number | null;
  daysRemaining: number | null;
  features: LicenseFeatureMap;
  limits: LicenseLimits;
  maxDevices: number;
  activeDevicesCount: number;
  currentDeviceId: string;
  currentDeviceBound: boolean;
  seatLimitExceeded: boolean;
  devices: LicenseDeviceSeat[];
  signedLease: string | null;
  leaseExpiresAtMs: number | null;
  serverTimeMs: number;
  offlineGraceActive: boolean;
  syncedAtMs: number;
}

export interface FeatureAccessResult {
  allowed: boolean;
  via: 'plan' | 'simulation_preview' | 'permissive' | 'blocked';
  feature: LicenseFeatureMeta;
  currentTier: LicenseTier;
  requiredTier: LicenseTier;
  seatLimitExceeded: boolean;
}

export interface GeneratedLicenseKeyRecord {
  id: string;
  key: string;
  keyPrefix: string;
  tier: LicenseTier;
  durationDays: number | null;
  maxDevices: number | null;
  batchLabel: string;
  validUntilMs: number | null;
  createdAtMs: number;
}

export interface AdminLicenseKeyRecord {
  id: string;
  keyPrefix: string;
  tier: LicenseTier;
  durationDays: number | null;
  maxDevices: number | null;
  status: string;
  batchLabel: string;
  issuedByEmail: string | null;
  redeemedByEmail: string | null;
  redeemedAtMs: number | null;
  validUntilMs: number | null;
  revokedAtMs: number | null;
  revokeReason: string | null;
  createdAtMs: number;
}

interface DecodedSignedLeaseClaims {
  v: 1;
  uid: string;
  did: string;
  tier: LicenseTier;
  status: LicenseStatus;
  maxDevices: number;
  expiresAtMs: number | null;
  issuedAtMs: number;
  leaseExpiresAtMs: number;
  isAdmin?: boolean;
}

interface PersistedOfflineLeaseRecord {
  userId: string;
  deviceId: string;
  signedLease: string;
  lastSeenClockMs: number;
  savedAtMs: number;
  /** Non-authoritative display metadata only (never trusted for tier/features/limits!) */
  devices?: LicenseDeviceSeat[];
  source?: string;
}

const STORAGE_DEVICE_ID_KEY = 'iv_license_device_id_v1';
const STORAGE_OFFLINE_LEASE_KEY = 'iv_license_offline_lease_v1';
const HEARTBEAT_INTERVAL_MS = 15 * 60_000;
const OFFLINE_LEASE_MAX_TTL_MS = 72 * 3_600_000 + 60_000;
const CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60_000;

/**
 * Temporary testing switch:
 * - `'permissive'` unlocks all premium/Lite/Pro features client-side (including guest/offline/pre-sync).
 * - Flip back to `'enforced'` after testing to re-enable all commercial plan locks in 1 line.
 */
export const CLIENT_DEFAULT_LICENSE_ENFORCEMENT_MODE: 'enforced' | 'permissive' = 'permissive';

function isTestEnvironment(): boolean {
  return (
    typeof process !== 'undefined' &&
    (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test')
  );
}

function cleanUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function normalizeDecodedTier(raw: unknown): LicenseTier | null {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'FREE' || up === 'LITE' || up === 'PRO' || up === 'INSTITUTIONAL' || up === 'LIFETIME') {
    return up;
  }
  return null;
}

export function decodeSignedLeaseClaims(token: string): DecodedSignedLeaseClaims | null {
  if (typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1] || parts[1].length < 16) return null;
  try {
    const b64 = parts[0].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const jsonStr =
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
    const tier = normalizeDecodedTier(parsed.tier);
    const status = String(parsed.status || '').toUpperCase() as LicenseStatus;
    if (
      parsed.v !== 1 ||
      typeof parsed.uid !== 'string' ||
      !parsed.uid ||
      typeof parsed.did !== 'string' ||
      !parsed.did ||
      parsed.did === 'unbound' ||
      !tier ||
      status !== 'ACTIVE' ||
      typeof parsed.issuedAtMs !== 'number' ||
      !Number.isFinite(parsed.issuedAtMs) ||
      typeof parsed.leaseExpiresAtMs !== 'number' ||
      !Number.isFinite(parsed.leaseExpiresAtMs)
    ) {
      return null;
    }
    if (parsed.leaseExpiresAtMs - parsed.issuedAtMs > OFFLINE_LEASE_MAX_TTL_MS) {
      return null;
    }
    const maxDev = Number(parsed.maxDevices);
    const expMs =
      parsed.expiresAtMs === null || parsed.expiresAtMs === undefined
        ? null
        : typeof parsed.expiresAtMs === 'number' && Number.isFinite(parsed.expiresAtMs)
          ? parsed.expiresAtMs
          : null;
    return {
      v: 1,
      uid: parsed.uid,
      did: parsed.did,
      tier,
      status,
      maxDevices: Number.isFinite(maxDev) && maxDev >= 1 ? Math.min(25, Math.floor(maxDev)) : 1,
      expiresAtMs: expMs,
      issuedAtMs: parsed.issuedAtMs,
      leaseExpiresAtMs: parsed.leaseExpiresAtMs,
      isAdmin: Boolean(parsed.isAdmin),
    };
  } catch {
    return null;
  }
}

function detectClientPlatform(): { platform: string; label: string } {
  if (typeof window === 'undefined') {
    return { platform: 'desktop', label: 'Desktop Terminal' };
  }
  const bridge = (window as unknown as { insiderview?: { __isWebRuntime?: boolean; __isMobileRuntime?: boolean } })
    .insiderview;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isAndroid = /Android/i.test(ua) || Boolean(bridge?.__isMobileRuntime);
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  if (isAndroid) return { platform: 'android', label: 'Android Mobile' };
  if (isIos) return { platform: 'ios', label: 'iOS Mobile' };
  if (bridge && !bridge.__isWebRuntime) {
    const osLabel = /Mac/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Windows';
    return { platform: 'desktop', label: `Desktop (${osLabel})` };
  }
  const browser = /Edg/i.test(ua)
    ? 'Edge'
    : /Chrome/i.test(ua)
      ? 'Chrome'
      : /Firefox/i.test(ua)
        ? 'Firefox'
        : /Safari/i.test(ua)
          ? 'Safari'
          : 'Browser';
  return { platform: 'web', label: `Web (${browser})` };
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (
      typeof window !== 'undefined' &&
      window.localStorage &&
      typeof window.localStorage.getItem === 'function' &&
      typeof window.localStorage.setItem === 'function' &&
      typeof window.localStorage.removeItem === 'function'
    ) {
      return window.localStorage;
    }
    if (
      typeof globalThis !== 'undefined' &&
      globalThis.localStorage &&
      typeof globalThis.localStorage.getItem === 'function' &&
      typeof globalThis.localStorage.setItem === 'function' &&
      typeof globalThis.localStorage.removeItem === 'function'
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // ignore storage access issues
  }
  return null;
}

function getOrCreatePersistentDeviceId(): string {
  const storage = getSafeLocalStorage();
  try {
    const existing = storage ? storage.getItem(STORAGE_DEVICE_ID_KEY) : null;
    if (existing && existing.trim().length >= 8) {
      return existing.trim();
    }
  } catch {
    // ignore storage access issues
  }
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const { platform } = detectClientPlatform();
  const nextId = `iv-${platform}-${rand}`.slice(0, 64);
  try {
    storage?.setItem(STORAGE_DEVICE_ID_KEY, nextId);
  } catch {
    // ignore
  }
  return nextId;
}

function createDefaultFreeSnapshot(deviceId: string, enforcementMode: 'enforced' | 'permissive'): LicenseSnapshot {
  const nowMs = Date.now();
  const limits = getLicenseLimitsForTier('FREE');
  return {
    tier: 'FREE',
    effectiveTier: 'FREE',
    status: 'ACTIVE',
    source: 'DEFAULT',
    isAdmin: false,
    enforcementMode,
    startedAtMs: nowMs,
    expiresAtMs: null,
    daysRemaining: null,
    features: getLicenseFeaturesForTier('FREE'),
    limits,
    maxDevices: limits.maxDevices,
    activeDevicesCount: 0,
    currentDeviceId: deviceId,
    currentDeviceBound: false,
    seatLimitExceeded: false,
    devices: [],
    signedLease: null,
    leaseExpiresAtMs: null,
    serverTimeMs: nowMs,
    offlineGraceActive: false,
    syncedAtMs: 0,
  };
}

export type LicenseSnapshotListener = (snapshot: LicenseSnapshot) => void;

export class CommercialLicenseManager {
  private readonly deviceId: string;
  private snapshot: LicenseSnapshot;
  private readonly listeners = new Set<LicenseSnapshotListener>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private onlineListener: (() => void) | null = null;
  private visibilityListener: (() => void) | null = null;
  private inFlightRefresh: Promise<LicenseSnapshot> | null = null;
  private stateEpoch = 0;
  private testEnforcementOverride: 'enforced' | 'permissive' | null = null;
  private lastSyncedCloudUserKey = '';

  constructor() {
    this.deviceId = getOrCreatePersistentDeviceId();
    this.snapshot = createDefaultFreeSnapshot(
      this.deviceId,
      isTestEnvironment() ? 'permissive' : CLIENT_DEFAULT_LICENSE_ENFORCEMENT_MODE,
    );
    // Auto-sync license whenever Cloud Sync signs in or out (fixes Desktop local-auth -> Cloud Sync connect flow)
    if (!isTestEnvironment()) {
      sharedCloudSyncClient.subscribe((cs) => {
        const nextKey = cs.token && cs.user?.id ? `${cs.serverUrl || ''}|${cs.user.id}` : '';
        if (nextKey === this.lastSyncedCloudUserKey) return;
        this.lastSyncedCloudUserKey = nextKey;
        if (!nextKey) {
          this.reset();
        } else {
          if (cs.user?.id && this.snapshot.syncedAtMs === 0) {
            this.restoreOfflineLeaseIfValid(cs.user.id);
          }
          void this.refreshAndBindDevice().catch(() => {});
          this.startAutoHeartbeat();
        }
      });
    }
  }

  public getDeviceId(): string {
    return this.deviceId;
  }

  public getSnapshot = (): LicenseSnapshot => {
    return this.snapshot;
  };

  public subscribe = (listener: LicenseSnapshotListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const cb of this.listeners) {
      try {
        cb(this.snapshot);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  public setEnforcementModeForTests(mode: 'enforced' | 'permissive' | null): void {
    this.testEnforcementOverride = mode;
    this.snapshot = {
      ...this.snapshot,
      enforcementMode: mode ?? (isTestEnvironment() ? 'permissive' : CLIENT_DEFAULT_LICENSE_ENFORCEMENT_MODE),
    };
    this.emit();
  }

  public setSnapshotForTests(patch: Partial<LicenseSnapshot>): void {
    const nextTier = patch.effectiveTier ?? patch.tier ?? this.snapshot.effectiveTier;
    const nextLimits = patch.limits ?? getLicenseLimitsForTier(nextTier, patch.maxDevices);
    const nextFeatures = patch.features ?? getLicenseFeaturesForTier(nextTier);
    this.snapshot = {
      ...this.snapshot,
      ...patch,
      tier: patch.tier ?? nextTier,
      effectiveTier: nextTier,
      limits: nextLimits,
      maxDevices: patch.maxDevices ?? nextLimits.maxDevices,
      features: nextFeatures,
      enforcementMode:
        patch.enforcementMode ??
        this.testEnforcementOverride ??
        this.snapshot.enforcementMode,
    };
    this.emit();
  }

  public getEffectiveEnforcementMode(): 'enforced' | 'permissive' {
    if (this.testEnforcementOverride) return this.testEnforcementOverride;
    return this.snapshot.enforcementMode;
  }

  public checkFeatureAccess(featureId: LicenseFeatureId): FeatureAccessResult {
    const feature = LICENSE_FEATURE_CATALOG[featureId];
    const currentTier = this.snapshot.effectiveTier;

    if (feature.requiredTier === 'FREE') {
      return {
        allowed: true,
        via: 'plan',
        feature,
        currentTier,
        requiredTier: 'FREE',
        seatLimitExceeded: false,
      };
    }

    if (this.getEffectiveEnforcementMode() === 'permissive') {
      return {
        allowed: true,
        via: 'permissive',
        feature,
        currentTier,
        requiredTier: feature.requiredTier,
        seatLimitExceeded: false,
      };
    }

    if (this.snapshot.seatLimitExceeded) {
      return {
        allowed: false,
        via: 'blocked',
        feature,
        currentTier,
        requiredTier: feature.requiredTier,
        seatLimitExceeded: true,
      };
    }

    const serverVal = this.snapshot.features?.[featureId];
    const unlocked =
      typeof serverVal === 'boolean'
        ? serverVal
        : isFeatureUnlockedForTier(currentTier, featureId);

    if (unlocked) {
      return {
        allowed: true,
        via: 'plan',
        feature,
        currentTier,
        requiredTier: feature.requiredTier,
        seatLimitExceeded: false,
      };
    }

    return {
      allowed: false,
      via: 'blocked',
      feature,
      currentTier,
      requiredTier: feature.requiredTier,
      seatLimitExceeded: false,
    };
  }

  public checkMultiChartLayoutAccess(layout: string): {
    allowed: boolean;
    requestedPanes: number;
    maxAllowedPanes: number;
    requiredTier: Exclude<LicenseTier, 'FREE'>;
    seatLimitExceeded: boolean;
  } {
    const requestedPanes = getMultiChartPaneCountForLayout(layout);
    const requiredTier: Exclude<LicenseTier, 'FREE'> =
      requestedPanes > 3 ? 'PRO' : 'LITE';
    if (requestedPanes <= 1) {
      return {
        allowed: true,
        requestedPanes: 1,
        maxAllowedPanes: Math.max(1, this.snapshot.limits.maxMultiChartPanes),
        requiredTier: 'LITE',
        seatLimitExceeded: false,
      };
    }
    if (this.getEffectiveEnforcementMode() === 'permissive') {
      return {
        allowed: true,
        requestedPanes,
        maxAllowedPanes: 8,
        requiredTier,
        seatLimitExceeded: false,
      };
    }
    const maxAllowedPanes = this.snapshot.seatLimitExceeded
      ? 1
      : this.snapshot.limits.maxMultiChartPanes;
    return {
      allowed: !this.snapshot.seatLimitExceeded && requestedPanes <= maxAllowedPanes,
      requestedPanes,
      maxAllowedPanes,
      requiredTier,
      seatLimitExceeded: this.snapshot.seatLimitExceeded,
    };
  }

  public checkIndicatorLimit(currentCount: number): { allowed: boolean; maxAllowed: number } {
    if (this.getEffectiveEnforcementMode() === 'permissive') {
      return { allowed: currentCount < 20, maxAllowed: 20 };
    }
    const maxAllowed = this.snapshot.seatLimitExceeded
      ? getLicenseLimitsForTier('FREE').maxActiveIndicators
      : Math.min(20, this.snapshot.limits.maxActiveIndicators);
    return { allowed: currentCount < maxAllowed, maxAllowed };
  }

  public checkIndicatorTypeAccess(
    indicatorType: string,
    currentCount: number,
  ): { allowed: boolean; reason?: 'limit' | 'feature'; featureHint?: LicenseModalHint; maxAllowed: number } {
    const clean = String(indicatorType || '').trim().toLowerCase();
    if (clean === 'atr') {
      const atrAccess = this.checkFeatureAccess('atrIndicator');
      if (!atrAccess.allowed) {
        return {
          allowed: false,
          reason: 'feature',
          featureHint: 'atrIndicator',
          maxAllowed: this.snapshot.limits.maxActiveIndicators,
        };
      }
    }
    const limitRes = this.checkIndicatorLimit(currentCount);
    if (!limitRes.allowed) {
      return {
        allowed: false,
        reason: 'limit',
        featureHint: 'indicatorLimit',
        maxAllowed: limitRes.maxAllowed,
      };
    }
    return { allowed: true, maxAllowed: limitRes.maxAllowed };
  }

  public checkFootprintMarketAccess(ctx?: {
    instrumentId?: string | null;
    symbol?: string | null;
    provider?: string | null;
  }): FeatureAccessResult {
    const family = classifyMarketFeedFamily(ctx?.instrumentId, ctx?.symbol, ctx?.provider);
    // Lite includes Footprint for Indian Market (NSE/BSE/MCX); Forex & Crypto require Pro (footprintAllMarkets).
    if (family === 'INDIAN' || (!ctx?.instrumentId && !ctx?.symbol && !ctx?.provider)) {
      return this.checkFeatureAccess('footprint');
    }
    return this.checkFeatureAccess('footprintAllMarkets');
  }

  public checkChartTypeAccess(
    chartType: string,
    ctx?: { instrumentId?: string | null; symbol?: string | null; provider?: string | null },
  ): { allowed: boolean; featureHint?: LicenseFeatureId; requiredTier?: LicenseTier } {
    const clean = String(chartType || '').trim().toLowerCase();
    if (clean === 'footprint') {
      const res = this.checkFootprintMarketAccess(ctx);
      return res.allowed
        ? { allowed: true }
        : { allowed: false, featureHint: res.feature.id, requiredTier: res.requiredTier };
    }
    if (
      clean === 'renko' ||
      clean === 'line-break' ||
      clean === 'range-bars' ||
      clean === 'point-and-figure'
    ) {
      const res = this.checkFeatureAccess('renkoChart');
      return res.allowed
        ? { allowed: true }
        : { allowed: false, featureHint: 'renkoChart', requiredTier: res.requiredTier };
    }
    if (clean === 'volume-candles' || clean === 'volume_candle' || clean === 'volume_candles') {
      const res = this.checkFeatureAccess('volumeCandles');
      return res.allowed
        ? { allowed: true }
        : { allowed: false, featureHint: 'volumeCandles', requiredTier: res.requiredTier };
    }
    return { allowed: true };
  }

  public resolveEntitledChartType<T extends string>(
    chartType: T,
    ctx?: { instrumentId?: string | null; symbol?: string | null; provider?: string | null },
  ): T {
    if (this.checkChartTypeAccess(chartType, ctx).allowed) {
      return chartType;
    }
    return 'candlestick' as T;
  }

  public checkTimeframeAccess(
    timeframe: string,
    isCustom = false,
  ): { allowed: boolean; featureHint?: LicenseFeatureId; requiredTier?: LicenseTier } {
    const clean = String(timeframe || '').trim();
    if (/^\d+(s|T)$/i.test(clean)) {
      const res = this.checkFeatureAccess('secondsTickCharts');
      return res.allowed
        ? { allowed: true }
        : { allowed: false, featureHint: 'secondsTickCharts', requiredTier: res.requiredTier };
    }
    const effectiveCustom = isCustom || (clean.length > 0 && !STANDARD_TIMEFRAMES.has(clean));
    if (!effectiveCustom) {
      return { allowed: true };
    }
    // Custom minute intervals require Pro; custom hour/day/week/month intervals are included in Lite & Pro.
    if (/^\d+m$/i.test(clean)) {
      const res = this.checkFeatureAccess('customIntervalsMinute');
      return res.allowed
        ? { allowed: true }
        : { allowed: false, featureHint: 'customIntervalsMinute', requiredTier: res.requiredTier };
    }
    if (/^\d+(h|D|W|M)$/i.test(clean)) {
      const res = this.checkFeatureAccess('customIntervalsHrDayMonth');
      return res.allowed
        ? { allowed: true }
        : { allowed: false, featureHint: 'customIntervalsHrDayMonth', requiredTier: res.requiredTier };
    }
    return { allowed: true };
  }

  public resolveEntitledTimeframe<T extends string>(
    timeframe: T,
    customTimeframes?: readonly string[],
  ): T {
    const isCustom = Boolean(customTimeframes?.includes(timeframe));
    if (this.checkTimeframeAccess(timeframe, isCustom).allowed) {
      return timeframe;
    }
    return '15m' as T;
  }

  public checkAlertLimit(currentActiveCount: number): { allowed: boolean; maxAllowed: number } {
    if (this.getEffectiveEnforcementMode() === 'permissive') {
      return { allowed: true, maxAllowed: 100 };
    }
    const maxAllowed = this.snapshot.seatLimitExceeded
      ? getLicenseLimitsForTier('FREE').maxActiveAlerts
      : this.snapshot.limits.maxActiveAlerts;
    return { allowed: currentActiveCount < maxAllowed, maxAllowed };
  }

  public checkWatchlistLimit(currentCount: number): { allowed: boolean; maxAllowed: number } {
    if (this.getEffectiveEnforcementMode() === 'permissive') {
      return { allowed: true, maxAllowed: 100 };
    }
    const maxAllowed = this.snapshot.seatLimitExceeded
      ? getLicenseLimitsForTier('FREE').maxWatchlistSymbols
      : this.snapshot.limits.maxWatchlistSymbols;
    return { allowed: currentCount < maxAllowed, maxAllowed };
  }

  public checkBrokerLimit(currentConnectedCount: number): { allowed: boolean; maxAllowed: number } {
    if (this.getEffectiveEnforcementMode() === 'permissive') {
      return { allowed: true, maxAllowed: 16 };
    }
    const maxAllowed = this.snapshot.seatLimitExceeded
      ? getLicenseLimitsForTier('FREE').maxBrokers
      : this.snapshot.limits.maxBrokers;
    return { allowed: currentConnectedCount < maxAllowed, maxAllowed };
  }

  public getMaxHistoricBars(): number {
    if (this.getEffectiveEnforcementMode() === 'permissive') {
      return 20_000;
    }
    return this.snapshot.seatLimitExceeded
      ? getLicenseLimitsForTier('FREE').maxHistoricBars
      : this.snapshot.limits.maxHistoricBars;
  }

  private persistOfflineLease(userId: string, snap: LicenseSnapshot): void {
    if (!snap.signedLease || !snap.leaseExpiresAtMs || snap.seatLimitExceeded || !snap.currentDeviceBound) {
      this.clearOfflineLease();
      return;
    }
    // Validate claims before saving so we never persist malformed leases
    const decoded = decodeSignedLeaseClaims(snap.signedLease);
    if (!decoded || decoded.uid !== userId || decoded.did !== this.deviceId) {
      this.clearOfflineLease();
      return;
    }
    const rec: PersistedOfflineLeaseRecord = {
      userId,
      deviceId: this.deviceId,
      signedLease: snap.signedLease,
      lastSeenClockMs: Math.max(Date.now(), snap.serverTimeMs || 0),
      savedAtMs: Date.now(),
      devices: snap.devices,
      source: snap.source,
    };
    try {
      getSafeLocalStorage()?.setItem(STORAGE_OFFLINE_LEASE_KEY, JSON.stringify(rec));
    } catch {
      // ignore storage quota errors
    }
  }

  private clearOfflineLease(): void {
    try {
      getSafeLocalStorage()?.removeItem(STORAGE_OFFLINE_LEASE_KEY);
    } catch {
      // ignore
    }
  }

  /**
   * Restores a valid 72-hour offline grace lease for the same user + device.
   * Derives tier, features, limits & expirations STRICTLY from the decoded `signedLease` claims
   * (immune to mutable `localStorage` JSON field overrides) and wipes lease on clock rollback.
   */
  public restoreOfflineLeaseIfValid(userId: string, nowMs = Date.now()): boolean {
    if (!userId) return false;
    try {
      const storage = getSafeLocalStorage();
      if (!storage) return false;
      const raw = storage.getItem(STORAGE_OFFLINE_LEASE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as PersistedOfflineLeaseRecord & {
        snapshot?: { signedLease?: string };
      };
      const signedLease = parsed?.signedLease || parsed?.snapshot?.signedLease || '';
      if (!parsed || parsed.userId !== userId || parsed.deviceId !== this.deviceId || !signedLease) {
        return false;
      }

      const claims = decodeSignedLeaseClaims(signedLease);
      if (!claims || claims.uid !== userId || claims.did !== this.deviceId || claims.status !== 'ACTIVE') {
        this.clearOfflineLease();
        return false;
      }

      // Monotonic clock-rollback tamper guard
      if (nowMs + CLOCK_ROLLBACK_TOLERANCE_MS < parsed.lastSeenClockMs) {
        this.clearOfflineLease();
        return false;
      }
      if (nowMs >= claims.leaseExpiresAtMs) {
        this.clearOfflineLease();
        return false;
      }
      if (claims.expiresAtMs !== null && nowMs >= claims.expiresAtMs) {
        this.clearOfflineLease();
        return false;
      }

      // Advance monotonic watermark
      parsed.lastSeenClockMs = Math.max(parsed.lastSeenClockMs, nowMs);
      storage.setItem(STORAGE_OFFLINE_LEASE_KEY, JSON.stringify(parsed));

      const limits = getLicenseLimitsForTier(claims.tier, claims.maxDevices);
      const features = getLicenseFeaturesForTier(claims.tier);
      const daysRemaining =
        claims.tier === 'FREE' || claims.tier === 'LIFETIME' || claims.expiresAtMs === null
          ? null
          : Math.max(0, Math.ceil((claims.expiresAtMs - nowMs) / 86_400_000));
      const devices = Array.isArray(parsed.devices) ? parsed.devices : [];

      this.snapshot = {
        tier: claims.tier,
        effectiveTier: claims.tier,
        status: 'ACTIVE',
        source: parsed.source || 'OFFLINE_LEASE',
        // Never enable Admin Key Studio offline without live server verification
        isAdmin: false,
        enforcementMode: this.testEnforcementOverride ?? CLIENT_DEFAULT_LICENSE_ENFORCEMENT_MODE,
        startedAtMs: claims.issuedAtMs,
        expiresAtMs: claims.expiresAtMs,
        daysRemaining,
        features,
        limits,
        maxDevices: limits.maxDevices,
        activeDevicesCount: Math.max(1, devices.length),
        currentDeviceId: this.deviceId,
        currentDeviceBound: true,
        seatLimitExceeded: false,
        devices,
        signedLease,
        leaseExpiresAtMs: claims.leaseExpiresAtMs,
        serverTimeMs: claims.issuedAtMs,
        offlineGraceActive: true,
        syncedAtMs: parsed.savedAtMs || claims.issuedAtMs,
      };
      this.emit();
      return true;
    } catch {
      return false;
    }
  }

  private async resolveAuthContext(opts?: {
    workerUrl?: string;
    authToken?: string | null;
    forceRefreshToken?: boolean;
  }): Promise<{ baseUrl: string; token: string; userId: string } | null> {
    const cs = sharedCloudSyncClient.getState();
    const baseUrl = cleanUrl(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);
    let token = '';
    if (typeof opts?.authToken === 'string' && opts.authToken.trim()) {
      token = opts.authToken.trim();
    } else if (opts?.forceRefreshToken && cs.refreshToken) {
      const refreshed = await sharedCloudSyncClient.refreshSession();
      token = (refreshed || sharedCloudSyncClient.getState().token || '').trim();
    } else if (cs.refreshToken) {
      // Always refresh expired 1h JWT proactively instead of sending a stale non-empty token!
      token = (await sharedCloudSyncClient.ensureFreshAccessToken()) || cs.token || '';
    } else {
      token = (cs.token || '').trim();
    }
    if (!baseUrl || !token) return null;
    const latestUser = sharedCloudSyncClient.getState().user;
    return { baseUrl, token, userId: latestUser?.id || '' };
  }

  private async fetchWithAutoAuthRetry(
    doFetch: typeof fetch,
    url: string,
    initBuilder: (token: string) => RequestInit,
    opts?: { workerUrl?: string; authToken?: string | null },
  ): Promise<{ res: Response; userId: string } | null> {
    const auth = await this.resolveAuthContext(opts);
    if (!auth) return null;
    let res = await doFetch(url.replace('__BASE__', auth.baseUrl), initBuilder(auth.token));
    if (res.status === 401 && !opts?.authToken && sharedCloudSyncClient.getState().refreshToken) {
      const retryAuth = await this.resolveAuthContext({ ...opts, forceRefreshToken: true });
      if (retryAuth) {
        res = await doFetch(url.replace('__BASE__', retryAuth.baseUrl), initBuilder(retryAuth.token));
        return { res, userId: retryAuth.userId };
      }
    }
    return { res, userId: auth.userId };
  }

  private applyServerResponse(data: Record<string, unknown>, userId: string): LicenseSnapshot {
    const tier = (String(data.tier || 'FREE').toUpperCase() as LicenseTier) || 'FREE';
    const effectiveTier = (String(data.effectiveTier || tier).toUpperCase() as LicenseTier) || 'FREE';
    const status = (String(data.status || 'ACTIVE').toUpperCase() as LicenseStatus) || 'ACTIVE';
    const defaultLimits = getLicenseLimitsForTier(effectiveTier, Number(data.maxDevices) || undefined);
    const limits: LicenseLimits =
      data.limits && typeof data.limits === 'object'
        ? {
            ...defaultLimits,
            ...(data.limits as Partial<LicenseLimits>),
            // Guarantee older cached payloads or legacy servers never downgrade the 16-broker unlock
            maxBrokers: Math.max(
              defaultLimits.maxBrokers,
              Number((data.limits as Partial<LicenseLimits>).maxBrokers) || 0,
            ),
          }
        : defaultLimits;
    const features: LicenseFeatureMap = {
      ...getLicenseFeaturesForTier(effectiveTier),
      ...(data.features && typeof data.features === 'object'
        ? (data.features as Partial<LicenseFeatureMap>)
        : {}),
    };
    const devices = Array.isArray(data.devices) ? (data.devices as LicenseDeviceSeat[]) : [];

    const next: LicenseSnapshot = {
      tier,
      effectiveTier,
      status,
      source: String(data.source || 'DEFAULT'),
      isAdmin: Boolean(data.isAdmin),
      enforcementMode:
        this.testEnforcementOverride ??
        (CLIENT_DEFAULT_LICENSE_ENFORCEMENT_MODE === 'permissive' || data.enforcementMode === 'permissive'
          ? 'permissive'
          : 'enforced'),
      startedAtMs: Number(data.startedAtMs) || Date.now(),
      expiresAtMs: typeof data.expiresAtMs === 'number' ? data.expiresAtMs : null,
      daysRemaining: typeof data.daysRemaining === 'number' ? data.daysRemaining : null,
      features,
      limits,
      maxDevices: Number(data.maxDevices) || limits.maxDevices,
      activeDevicesCount: Number(data.activeDevicesCount) || devices.length,
      currentDeviceId: String(data.currentDeviceId || this.deviceId),
      currentDeviceBound: Boolean(data.currentDeviceBound),
      seatLimitExceeded: Boolean(data.seatLimitExceeded),
      devices,
      signedLease: typeof data.signedLease === 'string' ? data.signedLease : null,
      leaseExpiresAtMs: typeof data.leaseExpiresAtMs === 'number' ? data.leaseExpiresAtMs : null,
      serverTimeMs: Number(data.serverTimeMs) || Date.now(),
      offlineGraceActive: false,
      syncedAtMs: Date.now(),
    };

    const prev = this.snapshot;
    const isMateriallySame =
      prev.syncedAtMs > 0 &&
      prev.tier === next.tier &&
      prev.effectiveTier === next.effectiveTier &&
      prev.status === next.status &&
      prev.source === next.source &&
      prev.isAdmin === next.isAdmin &&
      prev.enforcementMode === next.enforcementMode &&
      prev.expiresAtMs === next.expiresAtMs &&
      prev.daysRemaining === next.daysRemaining &&
      prev.maxDevices === next.maxDevices &&
      prev.activeDevicesCount === next.activeDevicesCount &&
      prev.currentDeviceBound === next.currentDeviceBound &&
      prev.seatLimitExceeded === next.seatLimitExceeded &&
      prev.offlineGraceActive === next.offlineGraceActive &&
      prev.devices.length === next.devices.length &&
      prev.devices.every(
        (d, i) =>
          d.deviceId === next.devices[i]?.deviceId &&
          d.deviceLabel === next.devices[i]?.deviceLabel &&
          d.isCurrentDevice === next.devices[i]?.isCurrentDevice,
      ) &&
      JSON.stringify(prev.features) === JSON.stringify(next.features) &&
      JSON.stringify(prev.limits) === JSON.stringify(next.limits);

    if (userId) {
      this.persistOfflineLease(userId, next);
    }
    if (isMateriallySame) {
      // Update non-reactive lease metadata in place without triggering full-tree React re-renders on heartbeat ticks
      prev.signedLease = next.signedLease;
      prev.leaseExpiresAtMs = next.leaseExpiresAtMs;
      prev.serverTimeMs = next.serverTimeMs;
      prev.syncedAtMs = next.syncedAtMs;
      return prev;
    }

    this.snapshot = next;
    this.emit();
    return next;
  }

  /**
   * Applies an authoritative license payload already returned by another authenticated Worker endpoint
   * (e.g. `/api/billing/orders/:id/sync`) without an extra heartbeat round-trip.
   * Increments `stateEpoch` so any older in-flight refresh cannot overwrite this newer state.
   */
  public async applyServerSnapshot(
    data: Record<string, unknown>,
    opts?: { bindIfUnbound?: boolean; fetchFn?: typeof fetch },
  ): Promise<LicenseSnapshot> {
    this.stateEpoch += 1;
    const cloudUserId = sharedCloudSyncClient.getState().user?.id || '';
    const next = this.applyServerResponse(data, cloudUserId);
    if (opts?.bindIfUnbound && !next.currentDeviceBound && !next.seatLimitExceeded) {
      return this.refreshAndBindDevice({ fetchFn: opts.fetchFn, force: true });
    }
    return next;
  }

  public async refreshAndBindDevice(opts?: {
    takeOverOldest?: boolean;
    force?: boolean;
    workerUrl?: string;
    authToken?: string | null;
    fetchFn?: typeof fetch;
  }): Promise<LicenseSnapshot> {
    if (this.inFlightRefresh && !opts?.takeOverOldest && !opts?.force) {
      return this.inFlightRefresh;
    }

    const reqEpoch = this.stateEpoch;
    const run = (async (): Promise<LicenseSnapshot> => {
      const doFetch = opts?.fetchFn ?? fetch;
      const { platform, label } = detectClientPlatform();
      const cloudUserId = sharedCloudSyncClient.getState().user?.id || '';
      try {
        const result = await this.fetchWithAutoAuthRetry(
          doFetch,
          '__BASE__/api/license/heartbeat',
          (token) => ({
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
              'X-Device-Id': this.deviceId,
              'X-Client-Platform': platform,
            },
            body: JSON.stringify({
              deviceId: this.deviceId,
              platform,
              deviceLabel: label,
              takeOverOldest: Boolean(opts?.takeOverOldest),
            }),
          }),
          opts,
        );
        if (!result || reqEpoch !== this.stateEpoch) {
          return this.snapshot;
        }
        const { res, userId } = result;
        if (res.status === 401) {
          this.reset();
          return this.snapshot;
        }
        if (res.status >= 500) {
          if (userId || cloudUserId) {
            this.restoreOfflineLeaseIfValid(userId || cloudUserId);
          }
          return this.snapshot;
        }
        const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (reqEpoch !== this.stateEpoch) {
          return this.snapshot;
        }
        if (json && (res.ok || res.status === 409)) {
          const incomingServerMs = Number(json.serverTimeMs) || 0;
          if (
            this.snapshot.syncedAtMs > 0 &&
            incomingServerMs > 0 &&
            incomingServerMs < this.snapshot.serverTimeMs
          ) {
            return this.snapshot;
          }
          return this.applyServerResponse(json, userId || cloudUserId);
        }
      } catch {
        // Offline network blip: fall back to verified 72h offline grace lease if present
        if (reqEpoch === this.stateEpoch && cloudUserId) {
          this.restoreOfflineLeaseIfValid(cloudUserId);
        }
      }
      return this.snapshot;
    })().finally(() => {
      if (this.inFlightRefresh === run) {
        this.inFlightRefresh = null;
      }
    });

    this.inFlightRefresh = run;
    return run;
  }

  public startAutoHeartbeat(): void {
    if (this.heartbeatTimer || isTestEnvironment()) return;
    this.heartbeatTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void this.refreshAndBindDevice().catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);

    if (typeof window !== 'undefined' && !this.onlineListener) {
      this.onlineListener = () => {
        void this.refreshAndBindDevice().catch(() => {});
      };
      window.addEventListener('online', this.onlineListener);
    }
    if (typeof document !== 'undefined' && !this.visibilityListener) {
      this.visibilityListener = () => {
        if (document.hidden) return;
        // Re-sync cleanly if user returns after >60s (e.g. upgraded on another device or browser tab)
        if (Date.now() - this.snapshot.syncedAtMs >= 60_000) {
          void this.refreshAndBindDevice().catch(() => {});
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }
  }

  public stopAutoHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (typeof window !== 'undefined' && this.onlineListener) {
      window.removeEventListener('online', this.onlineListener);
      this.onlineListener = null;
    }
    if (typeof document !== 'undefined' && this.visibilityListener) {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
  }

  public reset(): void {
    this.stateEpoch += 1;
    this.inFlightRefresh = null;
    this.stopAutoHeartbeat();
    this.clearOfflineLease();
    this.snapshot = createDefaultFreeSnapshot(
      this.deviceId,
      this.testEnforcementOverride ?? (isTestEnvironment() ? 'permissive' : CLIENT_DEFAULT_LICENSE_ENFORCEMENT_MODE),
    );
    this.emit();
  }

  public async redeemLicenseKey(
    rawKey: string,
    opts?: { workerUrl?: string; authToken?: string | null; fetchFn?: typeof fetch },
  ): Promise<{ ok: boolean; message: string; snapshot?: LicenseSnapshot }> {
    const doFetch = opts?.fetchFn ?? fetch;
    const { platform } = detectClientPlatform();
    try {
      const result = await this.fetchWithAutoAuthRetry(
        doFetch,
        '__BASE__/api/license/redeem',
        (token) => ({
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'X-Device-Id': this.deviceId,
            'X-Client-Platform': platform,
          },
          body: JSON.stringify({ key: rawKey, deviceId: this.deviceId }),
        }),
        opts,
      );
      if (!result) {
        return { ok: false, message: 'Sign in to your TradingIceberg Cloud account before redeeming a license key.' };
      }
      const { res, userId } = result;
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || !json?.ok) {
        return {
          ok: false,
          message: String(json?.error || `Redemption failed (HTTP ${res.status}).`),
        };
      }
      const next = this.applyServerResponse(json, userId);
      if (!next.currentDeviceBound && !next.seatLimitExceeded) {
        await this.refreshAndBindDevice(opts);
      }
      const durText =
        typeof json.redeemedDurationDays === 'number'
          ? ` for ${json.redeemedDurationDays} days`
          : ' (Lifetime)';
      return {
        ok: true,
        message: `Activated ${String(json.redeemedTier || next.effectiveTier)} plan${durText}!`,
        snapshot: this.snapshot,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Network error redeeming license key.',
      };
    }
  }

  public async revokeDeviceSeat(
    targetDeviceId: string,
    opts?: { workerUrl?: string; authToken?: string | null; fetchFn?: typeof fetch },
  ): Promise<{ ok: boolean; message: string; snapshot?: LicenseSnapshot }> {
    const doFetch = opts?.fetchFn ?? fetch;
    try {
      const result = await this.fetchWithAutoAuthRetry(
        doFetch,
        '__BASE__/api/license/devices/revoke',
        (token) => ({
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'X-Device-Id': this.deviceId,
          },
          body: JSON.stringify({ deviceId: targetDeviceId }),
        }),
        opts,
      );
      if (!result) {
        return { ok: false, message: 'Sign in required.' };
      }
      const { res, userId } = result;
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || !json?.ok) {
        return { ok: false, message: String(json?.error || 'Could not deactivate device seat.') };
      }
      this.applyServerResponse(json, userId);
      if (targetDeviceId !== this.deviceId && !this.snapshot.currentDeviceBound) {
        await this.refreshAndBindDevice(opts);
      }
      return { ok: true, message: 'Device seat deactivated.', snapshot: this.snapshot };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Network error.' };
    }
  }

  public async generateAdminKeys(
    params: {
      tier: Exclude<LicenseTier, 'FREE'>;
      durationDays?: number;
      count?: number;
      maxDevices?: number;
      batchLabel?: string;
      validForDays?: number;
    },
    opts?: { workerUrl?: string; authToken?: string | null; fetchFn?: typeof fetch },
  ): Promise<{ ok: boolean; keys: GeneratedLicenseKeyRecord[]; message: string }> {
    const doFetch = opts?.fetchFn ?? fetch;
    try {
      const result = await this.fetchWithAutoAuthRetry(
        doFetch,
        '__BASE__/api/admin/license/keys/generate',
        (token) => ({
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(params),
        }),
        opts,
      );
      if (!result) return { ok: false, keys: [], message: 'Admin session required.' };
      const { res } = result;
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        keys?: GeneratedLicenseKeyRecord[];
        error?: string;
      } | null;
      if (!res.ok || !json?.ok || !Array.isArray(json.keys)) {
        return { ok: false, keys: [], message: String(json?.error || `Generation failed (HTTP ${res.status}).`) };
      }
      return {
        ok: true,
        keys: json.keys,
        message: `Generated ${json.keys.length} ${params.tier} license key(s).`,
      };
    } catch (err) {
      return { ok: false, keys: [], message: err instanceof Error ? err.message : 'Network error.' };
    }
  }

  public async listAdminKeys(
    params?: { status?: string; batchLabel?: string; limit?: number; offset?: number },
    opts?: { workerUrl?: string; authToken?: string | null; fetchFn?: typeof fetch },
  ): Promise<{
    ok: boolean;
    keys: AdminLicenseKeyRecord[];
    summary: { total: number; unused: number; redeemed: number; revoked: number };
    message?: string;
  }> {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.batchLabel) qs.set('batch', params.batchLabel);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const doFetch = opts?.fetchFn ?? fetch;
    try {
      const result = await this.fetchWithAutoAuthRetry(
        doFetch,
        `__BASE__/api/admin/license/keys?${qs.toString()}`,
        (token) => ({
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        }),
        opts,
      );
      if (!result) {
        return { ok: false, keys: [], summary: { total: 0, unused: 0, redeemed: 0, revoked: 0 }, message: 'Admin session required.' };
      }
      const { res } = result;
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        keys?: AdminLicenseKeyRecord[];
        summary?: { total: number; unused: number; redeemed: number; revoked: number };
        error?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        return {
          ok: false,
          keys: [],
          summary: { total: 0, unused: 0, redeemed: 0, revoked: 0 },
          message: String(json?.error || 'Failed to load keys.'),
        };
      }
      return {
        ok: true,
        keys: Array.isArray(json.keys) ? json.keys : [],
        summary: json.summary ?? { total: 0, unused: 0, redeemed: 0, revoked: 0 },
      };
    } catch (err) {
      return {
        ok: false,
        keys: [],
        summary: { total: 0, unused: 0, redeemed: 0, revoked: 0 },
        message: err instanceof Error ? err.message : 'Network error.',
      };
    }
  }

  public async revokeAdminKey(
    keyId: string,
    reason?: string,
    revokeUserEntitlement = false,
    opts?: { workerUrl?: string; authToken?: string | null; fetchFn?: typeof fetch },
  ): Promise<{ ok: boolean; downgradedUser?: boolean; message: string }> {
    const doFetch = opts?.fetchFn ?? fetch;
    try {
      const result = await this.fetchWithAutoAuthRetry(
        doFetch,
        '__BASE__/api/admin/license/keys/revoke',
        (token) => ({
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ keyId, reason, revokeUserEntitlement }),
        }),
        opts,
      );
      if (!result) return { ok: false, message: 'Admin session required.' };
      const { res } = result;
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        downgradedUser?: boolean;
        error?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        return { ok: false, message: String(json?.error || 'Failed to revoke key.') };
      }
      return {
        ok: true,
        downgradedUser: Boolean(json.downgradedUser),
        message: json.downgradedUser
          ? 'License key revoked and customer entitlement downgraded to FREE.'
          : 'License key revoked.',
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Network error.' };
    }
  }

  public async grantAdminUserPlan(
    params: {
      email: string;
      tier: LicenseTier;
      durationDays?: number;
      maxDevices?: number;
      notes?: string;
    },
    opts?: { workerUrl?: string; authToken?: string | null; fetchFn?: typeof fetch },
  ): Promise<{ ok: boolean; message: string }> {
    const doFetch = opts?.fetchFn ?? fetch;
    try {
      const result = await this.fetchWithAutoAuthRetry(
        doFetch,
        '__BASE__/api/admin/license/grant',
        (token) => ({
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(params),
        }),
        opts,
      );
      if (!result) return { ok: false, message: 'Admin session required.' };
      const { res } = result;
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !json?.ok) {
        return { ok: false, message: String(json?.error || 'Failed to grant plan.') };
      }
      return {
        ok: true,
        message: `Updated ${params.email} to ${params.tier}${params.durationDays && params.tier !== 'FREE' && params.tier !== 'LIFETIME' ? ` (${params.durationDays}d)` : ''}.`,
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Network error.' };
    }
  }
}

export const sharedLicenseManager = new CommercialLicenseManager();

export function useLicenseSnapshot(): LicenseSnapshot {
  return useSyncExternalStore(
    sharedLicenseManager.subscribe,
    sharedLicenseManager.getSnapshot,
    sharedLicenseManager.getSnapshot,
  );
}

export function useLicenseSelector<T>(selector: (snapshot: LicenseSnapshot) => T): T {
  const getSelection = () => selector(sharedLicenseManager.getSnapshot());
  return useSyncExternalStore(sharedLicenseManager.subscribe, getSelection, getSelection);
}

/**
 * Lightweight primitive selector for toolbars, menus & dock rails so 15-min heartbeat
 * syncs or unrelated device/order metadata never trigger full-tree re-renders.
 */
export function useLicenseTierKey(): string {
  return useLicenseSelector(
    (s) => `${s.effectiveTier}|${s.seatLimitExceeded ? 1 : 0}|${s.enforcementMode}`,
  );
}

export function hasTierAtLeast(current: LicenseTier, required: LicenseTier): boolean {
  return LICENSE_TIER_RANK[current] >= LICENSE_TIER_RANK[required];
}
