/**
 * Cross-Platform Per-User Cloud Broker Sync Manager
 *
 * Keeps Desktop (Electron), Web Terminal, and Android Mobile synchronized from ONE single
 * per-user Cloudflare D1 encrypted broker vault (`GET /api/brokers/sync-state` + `POST /api/brokers/purpose`).
 *
 * - Hydrates all 14 brokers' connection state & `Data Feed | Live Trading | Both` modes on sign-in.
 * - Deduplicates concurrent refreshes and caches for 15s (force-refreshable after any connect/disconnect).
 * - Automatically invalidates cTrader, MT5 & Indian chart data caches when synced state changes.
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../cloudSyncClient';
import type { UserBrokerConnectionItem } from '../userBrokerClient';
import type { CoinDcxLiveStatus } from '../coindcxLiveClient';
import type { DeltaLiveStatus } from '../deltaExchangeClient';
import type { CTraderLiveStatus } from '../ctraderClient';
import type { Mt5CloudStatus } from '../mt5BridgeClient';
import { invalidateCTraderChartFeedCache } from '../ctrader/ctraderChartStream';
import { invalidateMt5ChartFeedCache } from '../mt5/mt5ChartStream';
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
  ctrader: CTraderLiveStatus;
  mt5: Mt5CloudStatus;
  connectedBrokerIds: UnifiedBrokerId[];
  activeDataBrokers: {
    indian: string | null;
    forex: 'mt5' | 'ctrader' | null;
  };
}

export type CloudBrokerSyncListener = (state: UnifiedCloudBrokerSyncState | null) => void;

const SYNC_CACHE_TTL_MS = 15_000;

function cleanBase(url: string): string {
  return url.trim().replace(/\/+$/, '');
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
    clearAllSavedBrokerPurposes();
    invalidateCTraderChartFeedCache();
    invalidateMt5ChartFeedCache();
    notifyStreamResetHooks('clear');
    this.emit();
  }

  public isBrokerConnectedInCloud(brokerId: UnifiedBrokerId): boolean {
    if (!this.snapshot) return false;
    return this.snapshot.connectedBrokerIds.includes(brokerId);
  }

  public getPrimaryCloudIndianDataBroker(): string | null {
    return this.snapshot?.activeDataBrokers?.indian ?? null;
  }

  public async refresh(opts?: {
    force?: boolean;
    workerUrl?: string;
    authToken?: string | null;
    fetchFn?: typeof fetch;
  }): Promise<UnifiedCloudBrokerSyncState | null> {
    const cs = sharedCloudSyncClient.getState();
    const baseUrl = cleanBase(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);
    let token = (opts?.authToken ?? cs.token ?? '').trim();
    if (!token && cs.refreshToken) {
      token = (await sharedCloudSyncClient.ensureFreshAccessToken()) || '';
    }
    if (!baseUrl || !token) {
      if (this.snapshot !== null) this.clear();
      return null;
    }

    const tokenKey = `${baseUrl}|${token.slice(-12)}`;
    const nowMs = Date.now();
    if (
      !opts?.force &&
      this.snapshot &&
      this.lastTokenKey === tokenKey &&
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
        const res = await doFetch(`${baseUrl}/api/brokers/sync-state`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
        });
        if (!res.ok) return null;
        const json = (await res.json().catch(() => null)) as UnifiedCloudBrokerSyncState | null;
        if (
          !json ||
          !json.ok ||
          !Array.isArray(json.indian) ||
          !Array.isArray(json.connectedBrokerIds)
        ) {
          return null;
        }

        const prevIndianDataBroker = this.snapshot?.activeDataBrokers?.indian ?? null;

        // Replace local purpose registry with the signed-in user's Cloud-synced preferences
        // so stale locks from a prior user or disconnected broker are never retained
        if (json.purposes && typeof json.purposes === 'object') {
          replaceAllSavedBrokerPurposes(json.purposes);
        }

        this.snapshot = json;
        this.fetchedAtMs = Date.now();
        this.lastTokenKey = tokenKey;
        invalidateCTraderChartFeedCache();
        invalidateMt5ChartFeedCache();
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
    if (purpose === 'trading') {
      notifyStreamResetHooks('purpose_changed', brokerId);
    }

    const cs = sharedCloudSyncClient.getState();
    const baseUrl = cleanBase(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);
    let token = (opts?.authToken ?? cs.token ?? '').trim();
    if (!token && cs.refreshToken) {
      token = (await sharedCloudSyncClient.ensureFreshAccessToken()) || '';
    }
    if (!baseUrl || !token) {
      return { ok: true, syncedToCloud: false };
    }

    const doFetch = opts?.fetchFn ?? fetch;
    try {
      const r = await doFetch(`${baseUrl}/api/brokers/purpose`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ brokerId, purpose }),
      });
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
          this.snapshot = {
            ...this.snapshot,
            syncedAtMs: Date.now(),
            purposes: nextPurposes,
            activeDataBrokers: {
              ...this.snapshot.activeDataBrokers,
              indian: nextIndianData,
            },
          };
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

// Auto-hydrate all 14 brokers whenever the user signs in (OR reloads already signed-in) on any platform
if (typeof window !== 'undefined') {
  const isVitest =
    typeof process !== 'undefined' &&
    (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test');
  const initState = sharedCloudSyncClient.getState();
  let prevCloudToken = initState.token || '';
  if (!isVitest && (initState.token || initState.refreshToken)) {
    void sharedCloudBrokerSyncManager.refresh({ force: true });
  }
  sharedCloudSyncClient.subscribe((nextState) => {
    const nextTok = nextState.token || '';
    if (nextTok && nextTok !== prevCloudToken) {
      prevCloudToken = nextTok;
      void sharedCloudBrokerSyncManager.refresh({ force: true });
    } else if (!nextTok && prevCloudToken) {
      prevCloudToken = '';
      sharedCloudBrokerSyncManager.clear();
    }
  });
}
