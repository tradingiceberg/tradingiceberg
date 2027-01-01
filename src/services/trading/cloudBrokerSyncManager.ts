/**
 * Cross-Platform Per-User Cloud Broker Sync Manager
 *
 * Keeps Desktop (Electron), Web Terminal, and Android Mobile synchronized from ONE single
 * per-user Cloudflare D1 encrypted broker vault (`GET /api/brokers/sync-state` + `POST /api/brokers/purpose`).
 *
 * - Hydrates all 15 brokers' connection state & `Data Feed | Live Trading | Both` modes on sign-in.
 * - Deduplicates concurrent refreshes and caches for 15s (force-refreshable after any connect/disconnect).
 * - Automatically invalidates cTrader, MT5 & Indian chart data caches when synced state changes.
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../cloudSyncClient';
import type { UserBrokerConnectionItem } from '../userBrokerClient';
import type { CoinDcxLiveStatus } from '../coindcxLiveClient';
import type { DeltaLiveStatus } from '../deltaExchangeClient';
import type { CTraderLiveStatus } from '../ctraderClient';
import type { Mt5CloudStatus } from '../mt5BridgeClient';
import type { ExnessDirectStatus } from '../exnessDirectClient';
import { invalidateCTraderChartFeedCache } from '../ctrader/ctraderChartStream';
import { invalidateMt5ChartFeedCache } from '../mt5/mt5ChartStream';
import { invalidateExnessDirectChartFeedCache } from '../exness/exnessDirectChartStream';
import {
  clearAllSavedBrokerPurposes,
  replaceAllSavedBrokerPurposes,
  saveBrokerPurpose,
  type BrokerConnectionPurpose,
} from './brokerConnectionPurpose';
import type { UnifiedBrokerId } from './brokerCatalog';

export type CloudBrokerStreamResetHook = (
  reason: 'clear' | 'purpose_changed',
  brokerId?: UnifiedBrokerId,
) => void;

const streamResetHooks = new Set<CloudBrokerStreamResetHook>();

export function registerCloudBrokerStreamResetHook(hook: CloudBrokerStreamResetHook): () => void {
  streamResetHooks.add(hook);
  return () => {
    streamResetHooks.delete(hook);
  };
}

function notifyStreamResetHooks(reason: 'clear' | 'purpose_changed', brokerId?: UnifiedBrokerId): void {
  for (const hook of streamResetHooks) {
    try {
      hook(reason, brokerId);
    } catch {
      // Isolate hook exceptions
    }
  }
}

export interface UnifiedCloudBrokerSyncState {
  ok: true;
  syncedAtMs: number;
  purposes: Record<string, BrokerConnectionPurpose>;
  indian: UserBrokerConnectionItem[];
  primaryIndianDataBroker: string | null;
  coindcx: CoinDcxLiveStatus;
  delta: DeltaLiveStatus;
  binance?: {
    connected: boolean;
    verified: boolean;
    maskedKey: string | null;
    geoRestrictedEdge?: boolean;
    connectedAtMs: number | null;
    updatedAtMs: number | null;
  };
  ctrader: CTraderLiveStatus;
  mt5: Mt5CloudStatus;
  exnessApi?: ExnessDirectStatus;
  connectedBrokerIds: UnifiedBrokerId[];
  activeDataBrokers: {
    indian: string | null;
    forex: 'exness_api' | 'mt5' | 'ctrader' | null;
    binance?: boolean;
  };
}

export type CloudBrokerSyncListener = (state: UnifiedCloudBrokerSyncState | null) => void;

const SYNC_CACHE_TTL_MS = 15_000;
const LOCAL_BROKER_CACHE_KEY = 'iv_cloud_broker_sync_cache_v1';
const LOCAL_BROKER_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface PersistedCloudBrokerCacheEnvelope {
  version: 1;
  userId: string;
  baseUrl: string;
  cachedAtMs: number;
  snapshot: UnifiedCloudBrokerSyncState;
}

function cleanBase(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function isValidCloudBrokerSnapshot(raw: unknown): raw is UnifiedCloudBrokerSyncState {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Partial<UnifiedCloudBrokerSyncState>;
  return (
    obj.ok === true &&
    Array.isArray(obj.indian) &&
    Array.isArray(obj.connectedBrokerIds) &&
    Boolean(obj.activeDataBrokers && typeof obj.activeDataBrokers === 'object')
  );
}

function readPersistedCloudBrokerCache(
  expectedUserId: string,
  expectedBaseUrl: string,
  nowMs = Date.now(),
): UnifiedCloudBrokerSyncState | null {
  if (typeof window === 'undefined' || !expectedUserId) return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_BROKER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedCloudBrokerCacheEnvelope> | null;
    if (!parsed || parsed.version !== 1) return null;
    if (parsed.userId !== expectedUserId) {
      window.localStorage.removeItem(LOCAL_BROKER_CACHE_KEY);
      return null;
    }
    if (expectedBaseUrl && parsed.baseUrl && cleanBase(parsed.baseUrl) !== cleanBase(expectedBaseUrl)) {
      return null;
    }
    if (
      typeof parsed.cachedAtMs !== 'number' ||
      !Number.isFinite(parsed.cachedAtMs) ||
      nowMs - parsed.cachedAtMs > LOCAL_BROKER_CACHE_MAX_AGE_MS
    ) {
      window.localStorage.removeItem(LOCAL_BROKER_CACHE_KEY);
      return null;
    }
    if (!isValidCloudBrokerSnapshot(parsed.snapshot)) {
      return null;
    }
    return parsed.snapshot;
  } catch {
    return null;
  }
}

function writePersistedCloudBrokerCache(
  userId: string,
  baseUrl: string,
  snapshot: UnifiedCloudBrokerSyncState,
): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    const envelope: PersistedCloudBrokerCacheEnvelope = {
      version: 1,
      userId,
      baseUrl: cleanBase(baseUrl),
      cachedAtMs: Date.now(),
      snapshot,
    };
    window.localStorage.setItem(LOCAL_BROKER_CACHE_KEY, JSON.stringify(envelope));
  } catch {
    // Ignore storage quota errors
  }
}

function clearPersistedCloudBrokerCache(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LOCAL_BROKER_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export class CloudBrokerSyncManager {
  private snapshot: UnifiedCloudBrokerSyncState | null = null;
  private fetchedAtMs = 0;
  private lastTokenKey = '';
  private inFlight: Promise<UnifiedCloudBrokerSyncState | null> | null = null;
  private readonly listeners = new Set<CloudBrokerSyncListener>();

  public getSnapshot(): UnifiedCloudBrokerSyncState | null {
    return this.snapshot;
  }

  /**
   * Synchronously restores the signed-in user's last-known Cloud broker connection state
   * from localStorage (contains ZERO secrets — only connection booleans, broker IDs, and
   * purposes) so restarts immediately recognize connected brokers before network sync returns.
   */
  public hydrateFromLocalCache(opts?: {
    userId?: string;
    workerUrl?: string;
  }): UnifiedCloudBrokerSyncState | null {
    if (this.snapshot) return this.snapshot;
    const cs = sharedCloudSyncClient.getState();
    const userId = (opts?.userId || cs.user?.id || '').trim();
    const hasSession = Boolean((cs.token || '').trim() || (cs.refreshToken || '').trim());
    if (!userId || (!hasSession && !opts?.userId)) return null;
    const baseUrl = cleanBase(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);
    const cached = readPersistedCloudBrokerCache(userId, baseUrl);
    if (!cached) return null;
    if (cached.purposes && typeof cached.purposes === 'object') {
      replaceAllSavedBrokerPurposes(cached.purposes);
    }
    this.snapshot = cached;
    this.emit();
    return cached;
  }

  public subscribe(listener: CloudBrokerSyncListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const cb of this.listeners) {
      try {
        cb(this.snapshot);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  public clear(): void {
    this.snapshot = null;
    this.fetchedAtMs = 0;
    this.lastTokenKey = '';
    clearPersistedCloudBrokerCache();
    clearAllSavedBrokerPurposes();
    invalidateCTraderChartFeedCache();
    invalidateMt5ChartFeedCache();
    invalidateExnessDirectChartFeedCache();
    notifyStreamResetHooks('clear');
    this.emit();
  }

  public isBrokerConnectedInCloud(brokerId: UnifiedBrokerId): boolean {
    if (!this.snapshot) return false;
    return this.snapshot.connectedBrokerIds.includes(brokerId);
  }

  public patchBinanceStatus(status: NonNullable<UnifiedCloudBrokerSyncState['binance']>): void {
    const base: UnifiedCloudBrokerSyncState = this.snapshot ?? {
      ok: true,
      syncedAtMs: Date.now(),
      purposes: {},
      indian: [],
      primaryIndianDataBroker: null,
      coindcx: {
        connected: false,
        verified: false,
        maskedKey: null,
        clientLabel: null,
        defaultMarginCurrency: 'INR',
        defaultLeverage: 5,
        defaultMarginMode: 'isolated',
        connectedAtMs: null,
        updatedAtMs: null,
      },
      delta: {
        connected: false,
        verified: false,
        maskedKey: null,
        environment: 'india',
        defaultLeverage: 5,
        connectedAtMs: null,
        updatedAtMs: null,
      },
      ctrader: {
        connected: false,
        verified: false,
        appOAuthConfigured: false,
        authSource: null,
        connectionPurpose: 'both',
        maskedLabel: null,
        environment: 'demo',
        selectedAccountId: null,
        selectedAccount: null,
        accounts: [],
        tokenExpiresAtMs: null,
        connectedAtMs: null,
        updatedAtMs: null,
      },
      mt5: {
        connected: false,
        eaOnline: false,
        bridgeUrl: null,
        tokenPreview: null,
        connectionPurpose: 'both',
        eaVersion: null,
        lastHeartbeatMs: null,
        heartbeatCount: 0,
        account: null,
        positionsCount: 0,
        ordersCount: 0,
        quotesCount: 0,
        watchedSymbols: [],
        updatedAtMs: null,
      },
      connectedBrokerIds: [],
      activeDataBrokers: { indian: null, forex: null, binance: false },
    };

    const nextIds = status.connected
      ? Array.from(new Set([...base.connectedBrokerIds, 'binance' as UnifiedBrokerId]))
      : base.connectedBrokerIds.filter((id) => id !== 'binance');

    this.snapshot = {
      ...base,
      syncedAtMs: Date.now(),
      binance: status,
      connectedBrokerIds: nextIds,
      activeDataBrokers: {
        ...base.activeDataBrokers,
        binance: Boolean(status.connected),
      },
    };
    const cs = sharedCloudSyncClient.getState();
    const activeUserId = (cs.user?.id || '').trim();
    if (activeUserId) {
      writePersistedCloudBrokerCache(activeUserId, cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, this.snapshot);
    }
    this.emit();
  }

  public getPrimaryCloudIndianDataBroker(): string | null {
    return this.snapshot?.activeDataBrokers?.indian ?? null;
  }

  private async resolveAuthToken(
    explicitToken: string | null | undefined,
    forceRefresh = false,
  ): Promise<string> {
    if (explicitToken !== undefined) {
      return (explicitToken ?? '').trim();
    }
    const cs = sharedCloudSyncClient.getState();
    if (forceRefresh && cs.refreshToken) {
      return ((await sharedCloudSyncClient.refreshSession()) || '').trim();
    }
    if (cs.refreshToken) {
      const fresh = await sharedCloudSyncClient.ensureFreshAccessToken();
      if (fresh) return fresh.trim();
    }
    return (cs.token ?? '').trim();
  }

  public async refresh(opts?: {
    force?: boolean;
    workerUrl?: string;
    authToken?: string | null;
    fetchFn?: typeof fetch;
  }): Promise<UnifiedCloudBrokerSyncState | null> {
    const cs = sharedCloudSyncClient.getState();
    const baseUrl = cleanBase(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);

    // Synchronously restore user-scoped cached broker status before awaiting network / token refresh
    if (!this.snapshot && opts?.authToken === undefined) {
      this.hydrateFromLocalCache({ workerUrl: baseUrl });
    }

    let token = await this.resolveAuthToken(opts?.authToken, false);
    if (!baseUrl || !token) {
      if (!cs.refreshToken && this.snapshot !== null) {
        this.clear();
      }
      return this.snapshot;
    }

    const tokenKey = `${baseUrl}|${token.slice(-12)}`;
    const nowMs = Date.now();
    if (
      !opts?.force &&
      this.snapshot &&
      this.lastTokenKey === tokenKey &&
      this.fetchedAtMs > 0 &&
      nowMs - this.fetchedAtMs < SYNC_CACHE_TTL_MS
    ) {
      return this.snapshot;
    }
    if (this.inFlight && !opts?.force) {
      return this.inFlight;
    }

    const doFetch = opts?.fetchFn ?? fetch;
    const run = (async (): Promise<UnifiedCloudBrokerSyncState | null> => {
      try {
        const fetchState = (bearer: string) =>
          doFetch(`${baseUrl}/api/brokers/sync-state`, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${bearer}`,
              Accept: 'application/json',
            },
          });

        let res = await fetchState(token);
        if (res.status === 401 && opts?.authToken === undefined && sharedCloudSyncClient.getState().refreshToken) {
          const refreshedToken = await this.resolveAuthToken(undefined, true);
          if (refreshedToken && refreshedToken !== token) {
            token = refreshedToken;
            res = await fetchState(token);
          }
        }

        if (!res.ok) return this.snapshot;
        const json = (await res.json().catch(() => null)) as UnifiedCloudBrokerSyncState | null;
        if (!isValidCloudBrokerSnapshot(json)) {
          return this.snapshot;
        }

        const prevIndianDataBroker = this.snapshot?.activeDataBrokers?.indian ?? null;

        // Replace local purpose registry with the signed-in user's Cloud-synced preferences
        // so stale locks from a prior user or disconnected broker are never retained
        if (json.purposes && typeof json.purposes === 'object') {
          replaceAllSavedBrokerPurposes(json.purposes);
        }

        this.snapshot = json;
        this.fetchedAtMs = Date.now();
        this.lastTokenKey = `${baseUrl}|${token.slice(-12)}`;
        const activeUserId = (sharedCloudSyncClient.getState().user?.id || '').trim();
        if (activeUserId) {
          writePersistedCloudBrokerCache(activeUserId, baseUrl, json);
        }
        invalidateCTraderChartFeedCache();
        invalidateMt5ChartFeedCache();
        invalidateExnessDirectChartFeedCache();
        if (prevIndianDataBroker && json.activeDataBrokers?.indian !== prevIndianDataBroker) {
          notifyStreamResetHooks('purpose_changed', prevIndianDataBroker as UnifiedBrokerId);
        }
        this.emit();
        return json;
      } catch {
        return this.snapshot;
      } finally {
        this.inFlight = null;
      }
    })();

    this.inFlight = run;
    return run;
  }

  /**
   * Saves a broker's `Data Feed | Live Trading | Both` preference locally AND syncs it to
   * Cloudflare D1 (`POST /api/brokers/purpose`) so Desktop, Web, and Android Mobile all stay aligned.
   */
  public async syncBrokerPurpose(
    brokerId: UnifiedBrokerId,
    purpose: BrokerConnectionPurpose,
    opts?: { workerUrl?: string; authToken?: string | null; fetchFn?: typeof fetch },
  ): Promise<{ ok: boolean; syncedToCloud: boolean; message?: string }> {
    saveBrokerPurpose(brokerId, purpose);
    if (brokerId === 'ctrader') invalidateCTraderChartFeedCache();
    if (brokerId === 'mt5') invalidateMt5ChartFeedCache();
    if (brokerId === 'exness') invalidateExnessDirectChartFeedCache();
    if (purpose === 'trading') {
      notifyStreamResetHooks('purpose_changed', brokerId);
    }

    const cs = sharedCloudSyncClient.getState();
    const baseUrl = cleanBase(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);
    let token = await this.resolveAuthToken(opts?.authToken, false);
    if (!baseUrl || !token) {
      return { ok: true, syncedToCloud: false };
    }

    const doFetch = opts?.fetchFn ?? fetch;
    const postPurpose = (bearer: string) =>
      doFetch(`${baseUrl}/api/brokers/purpose`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearer}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ brokerId, purpose }),
      });

    try {
      let r = await postPurpose(token);
      if (r.status === 401 && opts?.authToken === undefined && sharedCloudSyncClient.getState().refreshToken) {
        const refreshedToken = await this.resolveAuthToken(undefined, true);
        if (refreshedToken && refreshedToken !== token) {
          token = refreshedToken;
          r = await postPurpose(token);
        }
      }
      const j = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        purposes?: Record<string, BrokerConnectionPurpose>;
        message?: string;
      };
      if (r.ok && j.ok) {
        if (this.snapshot) {
          const nextPurposes = j.purposes || { ...this.snapshot.purposes, [brokerId]: purpose };
          const nextIndianData =
            this.snapshot.activeDataBrokers.indian === brokerId && purpose === 'trading'
              ? null
              : this.snapshot.activeDataBrokers.indian;
          const nextExnessApi =
            brokerId === 'exness' && this.snapshot.exnessApi
              ? { ...this.snapshot.exnessApi, connectionPurpose: purpose }
              : this.snapshot.exnessApi;
          const nextMt5 =
            brokerId === 'mt5' && this.snapshot.mt5
              ? { ...this.snapshot.mt5, connectionPurpose: purpose }
              : this.snapshot.mt5;
          const nextCtrader =
            brokerId === 'ctrader' && this.snapshot.ctrader
              ? { ...this.snapshot.ctrader, connectionPurpose: purpose }
              : this.snapshot.ctrader;
          let nextForexData: 'exness_api' | 'mt5' | 'ctrader' | null = null;
          if (nextExnessApi?.connected && (nextPurposes.exness ?? nextExnessApi.connectionPurpose) !== 'trading') {
            nextForexData = 'exness_api';
          } else if (nextMt5?.connected && nextMt5.eaOnline && (nextPurposes.mt5 ?? nextMt5.connectionPurpose) !== 'trading') {
            nextForexData = 'mt5';
          } else if (nextCtrader?.connected && (nextPurposes.ctrader ?? nextCtrader.connectionPurpose) !== 'trading') {
            nextForexData = 'ctrader';
          }
          this.snapshot = {
            ...this.snapshot,
            syncedAtMs: Date.now(),
            purposes: nextPurposes,
            exnessApi: nextExnessApi,
            mt5: nextMt5,
            ctrader: nextCtrader,
            activeDataBrokers: {
              ...this.snapshot.activeDataBrokers,
              indian: nextIndianData,
              forex: nextForexData,
            },
          };
          const activeUserId = (sharedCloudSyncClient.getState().user?.id || '').trim();
          if (activeUserId) {
            writePersistedCloudBrokerCache(activeUserId, baseUrl, this.snapshot);
          }
          this.emit();
        }
        return { ok: true, syncedToCloud: true, message: j.message };
      }
      return { ok: false, syncedToCloud: false, message: j.message };
    } catch {
      return { ok: true, syncedToCloud: false };
    }
  }
}

export const sharedCloudBrokerSyncManager = new CloudBrokerSyncManager();

// Auto-hydrate all 15 brokers whenever the user signs in (OR reloads already signed-in) on any platform
if (typeof window !== 'undefined') {
  const isVitest =
    typeof process !== 'undefined' &&
    (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test');
  const initState = sharedCloudSyncClient.getState();
  let prevCloudToken = initState.token || '';
  let prevUserId = initState.user?.id || '';
  let prevHasSession = Boolean(initState.token || initState.refreshToken);
  if (!isVitest && prevHasSession) {
    sharedCloudBrokerSyncManager.hydrateFromLocalCache();
    void sharedCloudBrokerSyncManager.refresh({ force: true });
  }
  sharedCloudSyncClient.subscribe((nextState) => {
    const nextTok = nextState.token || '';
    const nextUserId = nextState.user?.id || '';
    const nextHasSession = Boolean(nextTok || nextState.refreshToken);
    // Clear immediately when switching between two accounts without an intermediate logout
    if (prevUserId && nextUserId && prevUserId !== nextUserId) {
      prevUserId = nextUserId;
      prevCloudToken = '';
      sharedCloudBrokerSyncManager.clear();
    } else if (nextUserId) {
      prevUserId = nextUserId;
    }
    if (nextTok && nextTok !== prevCloudToken) {
      prevCloudToken = nextTok;
      prevHasSession = true;
      sharedCloudBrokerSyncManager.hydrateFromLocalCache();
      void sharedCloudBrokerSyncManager.refresh({ force: true });
    } else if (!nextHasSession && prevHasSession) {
      prevCloudToken = '';
      prevHasSession = false;
      sharedCloudBrokerSyncManager.clear();
    } else {
      prevHasSession = nextHasSession;
    }
  });
}
