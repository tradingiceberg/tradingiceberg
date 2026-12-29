/**
 * Unified Binance Personal Read-Only API Key Client (Desktop DPAPI + Cloud Vault + Mobile).
 *
 * Security & Compliance:
 *  - Strictly Read-Only Market Data API Key (NEVER asks for or transmits an API Secret).
 *  - On Desktop Electron: stores key encrypted with Windows DPAPI (`window.insiderview.binance`),
 *    and when signed in to Cloud Sync, mirrors the encrypted Read-Only key to the user's
 *    Cloud Vault (`POST /api/binance/connect`) so Web & Android Mobile sync seamlessly.
 *  - On Web & Android Mobile: verifies and encrypts the key in the user's per-user AES-256-GCM
 *    Cloud Vault via Cloudflare Worker `/api/binance/*` endpoints.
 *  - Includes 401 refresh-and-retry, honest disconnect failure reporting, monotonic mutation epoch
 *    guards, and a Desktop Cloud-fallback candle loader when Binance was connected on Mobile/Web.
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';
import { setDesktopBrokerAuthSnapshot } from './byoFeedPolicy';
import { sharedCloudBrokerSyncManager } from './trading/cloudBrokerSyncManager';
import type { CanonicalCandle } from '../types/market';

export interface BinanceByoStatus {
  connected: boolean;
  verified: boolean;
  maskedKey: string | null;
  geoRestrictedEdge?: boolean;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
  desktopConfigured?: boolean;
  cloudConnected?: boolean;
}

let binanceMutationEpoch = 0;

export function isValidBinanceKeyDraft(raw: string): boolean {
  return /^[A-Za-z0-9]{32,128}$/.test(raw.trim());
}

function cleanBaseUrl(url?: string | null): string {
  return String(url || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
}

export function hasDesktopBinanceBridge(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.insiderview &&
      !window.insiderview.__isWebRuntime &&
      window.insiderview.binance?.getConfig,
  );
}

async function resolveCloudAuth(
  opts?: { workerUrl?: string; authToken?: string | null },
  forceRefresh = false,
): Promise<{ baseUrl: string; token: string }> {
  const cs = sharedCloudSyncClient.getState();
  const baseUrl = cleanBaseUrl(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);
  if (opts?.authToken !== undefined) {
    return { baseUrl, token: (opts.authToken || '').trim() };
  }
  if (forceRefresh && cs.refreshToken) {
    const refreshed = await sharedCloudSyncClient.refreshSession().catch(() => null);
    return { baseUrl, token: (refreshed || '').trim() };
  }
  if (cs.refreshToken) {
    const fresh = await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => null);
    if (fresh) return { baseUrl, token: fresh.trim() };
  }
  return { baseUrl, token: (cs.token || '').trim() };
}

async function fetchCloudWith401Retry(
  path: string,
  init: RequestInit,
  opts?: { workerUrl?: string; authToken?: string | null; fetchFn?: typeof fetch },
): Promise<{ resp: Response; baseUrl: string; token: string } | null> {
  const { baseUrl, token } = await resolveCloudAuth(opts, false);
  if (!baseUrl || !token) return null;

  const doFetch = opts?.fetchFn ?? fetch;
  const run = (bearer: string) =>
    doFetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${bearer}`,
      },
    });

  let resp = await run(token);
  if (resp.status === 401 && opts?.authToken === undefined && sharedCloudSyncClient.getState().refreshToken) {
    const refreshed = await resolveCloudAuth(opts, true);
    if (refreshed.token && refreshed.token !== token) {
      resp = await run(refreshed.token);
      return { resp, baseUrl, token: refreshed.token };
    }
  }
  return { resp, baseUrl, token };
}

export async function fetchBinanceByoStatus(opts?: {
  workerUrl?: string;
  authToken?: string | null;
  fetchFn?: typeof fetch;
}): Promise<BinanceByoStatus> {
  const startEpoch = binanceMutationEpoch;
  let desktopCfg: {
    configured?: boolean;
    verified?: boolean;
    maskedApiKey?: string;
    updatedAt?: string | null;
  } | null = null;

  if (hasDesktopBinanceBridge()) {
    try {
      desktopCfg = (await window.insiderview!.binance!.getConfig()) ?? null;
    } catch {
      desktopCfg = null;
    }
  }

  let cloudCfg: Partial<BinanceByoStatus> | null = null;
  try {
    const res = await fetchCloudWith401Retry(
      '/api/binance/status',
      { method: 'GET', headers: { Accept: 'application/json' } },
      opts,
    );
    if (res && res.resp.ok) {
      const json = (await res.resp.json().catch(() => null)) as
        | (Partial<BinanceByoStatus> & { ok?: boolean })
        | null;
      if (json && json.ok) {
        cloudCfg = json;
      }
    }
  } catch {
    // Cloud status optional when offline on Desktop
  }

  const desktopConfigured = Boolean(desktopCfg?.configured);
  const cloudConnected = Boolean(cloudCfg?.connected);
  const connected = desktopConfigured || cloudConnected;

  if (hasDesktopBinanceBridge() && binanceMutationEpoch === startEpoch) {
    setDesktopBrokerAuthSnapshot({ binance: desktopConfigured });
  }

  const updatedMsDesktop = desktopCfg?.updatedAt ? Date.parse(desktopCfg.updatedAt) : null;
  const updatedAtMs =
    (typeof cloudCfg?.updatedAtMs === 'number' && Number.isFinite(cloudCfg.updatedAtMs)
      ? cloudCfg.updatedAtMs
      : null) ??
    (updatedMsDesktop && Number.isFinite(updatedMsDesktop) ? updatedMsDesktop : null);

  return {
    connected,
    verified: Boolean(desktopCfg?.verified || cloudCfg?.verified),
    maskedKey: desktopCfg?.maskedApiKey || cloudCfg?.maskedKey || null,
    geoRestrictedEdge: Boolean(cloudCfg?.geoRestrictedEdge),
    connectedAtMs: typeof cloudCfg?.connectedAtMs === 'number' ? cloudCfg.connectedAtMs : updatedAtMs,
    updatedAtMs,
    desktopConfigured,
    cloudConnected,
  };
}

export async function testBinanceByoApiKey(
  rawApiKey?: string,
): Promise<{ ok: boolean; message: string }> {
  const cleanKey = (rawApiKey || '').trim();
  if (cleanKey && !isValidBinanceKeyDraft(cleanKey)) {
    return {
      ok: false,
      message:
        'Invalid Binance API Key format. Paste your 64-character Read-Only API Key from Binance API Management.',
    };
  }
  if (hasDesktopBinanceBridge() && window.insiderview?.binance?.testConnection) {
    try {
      const res = await window.insiderview.binance.testConnection(
        cleanKey ? { apiKey: cleanKey } : undefined,
      );
      return {
        ok: Boolean(res?.success),
        message: res?.message || (res?.success ? 'Binance API key verified live.' : 'Verification failed.'),
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Could not verify Binance API key.',
      };
    }
  }
  if (!cleanKey) {
    return { ok: false, message: 'Enter your Binance Read-Only API Key to verify.' };
  }
  return {
    ok: true,
    message: 'API key format looks valid. Click Connect to verify & save in your encrypted Cloud Vault.',
  };
}

export async function connectBinanceByoApiKey(
  rawApiKey: string,
  opts?: {
    workerUrl?: string;
    authToken?: string | null;
    fetchFn?: typeof fetch;
  },
): Promise<{
  ok: boolean;
  message: string;
  status?: BinanceByoStatus;
  cloudSynced?: boolean;
}> {
  const apiKey = rawApiKey.trim();
  if (!isValidBinanceKeyDraft(apiKey)) {
    return {
      ok: false,
      message:
        'Invalid Binance API Key format. Paste your 64-character Read-Only API Key from Binance API Management (never your API Secret).',
    };
  }

  let desktopSaved: {
    configured?: boolean;
    verified?: boolean;
    maskedApiKey?: string;
    updatedAt?: string | null;
  } | null = null;
  let desktopConnected = false;

  if (hasDesktopBinanceBridge() && window.insiderview?.binance?.saveConfig) {
    try {
      binanceMutationEpoch += 1;
      desktopSaved = await window.insiderview.binance.saveConfig({ apiKey });
      desktopConnected = Boolean(desktopSaved?.configured);
      setDesktopBrokerAuthSnapshot({ binance: desktopConnected });
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to verify and save Binance API key.',
      };
    }
  }

  // Sync to Cloud Vault (primary on Web/Mobile; best-effort cross-platform sync on Desktop)
  let cloudSynced = false;
  let cloudStatus: BinanceByoStatus | undefined;

  try {
    const cloudCall = await fetchCloudWith401Retry(
      '/api/binance/connect',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey }),
      },
      opts,
    );

    if (cloudCall) {
      const json = (await cloudCall.resp.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        status?: BinanceByoStatus;
      };
      if (cloudCall.resp.ok && json.ok) {
        cloudSynced = true;
        cloudStatus = json.status;
        const patchedStatus: BinanceByoStatus = {
          connected: true,
          verified: Boolean(json.status?.verified),
          maskedKey: json.status?.maskedKey || null,
          geoRestrictedEdge: Boolean(json.status?.geoRestrictedEdge),
          connectedAtMs: json.status?.connectedAtMs ?? Date.now(),
          updatedAtMs: json.status?.updatedAtMs ?? Date.now(),
          desktopConfigured: desktopConnected,
          cloudConnected: true,
        };
        // Optimistically patch CloudBrokerSyncManager so BYO policy updates immediately even if follow-up refresh hiccups
        sharedCloudBrokerSyncManager.patchBinanceStatus(patchedStatus);
        void sharedCloudBrokerSyncManager
          .refresh({
            force: true,
            workerUrl: cloudCall.baseUrl,
            authToken: cloudCall.token,
            fetchFn: opts?.fetchFn,
          })
          .catch(() => {});
        if (!desktopConnected) {
          return {
            ok: true,
            cloudSynced: true,
            message: json.message || 'Binance Read-Only API key verified and synced to Cloud Vault.',
            status: patchedStatus,
          };
        }
      } else if (!desktopConnected) {
        return {
          ok: false,
          message: json.error || `Binance verification failed (HTTP ${cloudCall.resp.status}).`,
        };
      }
    } else if (!desktopConnected) {
      return {
        ok: false,
        message: 'Sign in to Cloud Sync first to store your encrypted Binance Read-Only API key.',
      };
    }
  } catch (err) {
    if (!desktopConnected) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Network error connecting Binance API key.',
      };
    }
  }

  return {
    ok: true,
    cloudSynced,
    message: cloudSynced
      ? 'Binance Read-Only API key verified, encrypted in Desktop DPAPI vault, and synced across Web & Mobile.'
      : 'Binance Read-Only API key verified and encrypted in your Desktop DPAPI vault.',
    status: {
      connected: true,
      verified: Boolean(desktopSaved?.verified ?? cloudStatus?.verified ?? true),
      maskedKey: desktopSaved?.maskedApiKey || cloudStatus?.maskedKey || null,
      connectedAtMs: Date.now(),
      updatedAtMs: Date.now(),
      desktopConfigured: desktopConnected,
      cloudConnected: cloudSynced,
    },
  };
}

export async function disconnectBinanceByoApiKey(opts?: {
  workerUrl?: string;
  authToken?: string | null;
  fetchFn?: typeof fetch;
}): Promise<{ ok: boolean; message: string; desktopCleared?: boolean; cloudCleared?: boolean }> {
  const isDesktop = hasDesktopBinanceBridge();
  let desktopCleared = false;
  if (isDesktop && window.insiderview?.binance?.disconnect) {
    try {
      binanceMutationEpoch += 1;
      await window.insiderview.binance.disconnect();
      desktopCleared = true;
    } catch (err) {
      return {
        ok: false,
        desktopCleared: false,
        cloudCleared: false,
        message: err instanceof Error ? err.message : 'Failed to clear Desktop Binance vault.',
      };
    }
    setDesktopBrokerAuthSnapshot({ binance: false });
  }

  const { baseUrl, token } = await resolveCloudAuth(opts, false);
  const hasCloudSession = Boolean(baseUrl && token);
  let cloudCleared = false;
  let cloudError = '';

  if (hasCloudSession) {
    try {
      const cloudCall = await fetchCloudWith401Retry(
        '/api/binance/disconnect',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        },
        opts,
      );
      if (cloudCall && cloudCall.resp.ok) {
        cloudCleared = true;
        sharedCloudBrokerSyncManager.patchBinanceStatus({
          connected: false,
          verified: false,
          maskedKey: null,
          connectedAtMs: null,
          updatedAtMs: null,
        });
        void sharedCloudBrokerSyncManager
          .refresh({
            force: true,
            workerUrl: cloudCall.baseUrl,
            authToken: cloudCall.token,
            fetchFn: opts?.fetchFn,
          })
          .catch(() => {});
      } else {
        cloudError = `Cloud disconnect failed (HTTP ${cloudCall?.resp.status ?? 'network'})`;
      }
    } catch (err) {
      cloudError = err instanceof Error ? err.message : 'Network error wiping Cloud Vault';
    }
  }

  if (!isDesktop) {
    if (!hasCloudSession) {
      return {
        ok: false,
        cloudCleared: false,
        message: 'Sign in to Cloud Sync to disconnect and wipe your Binance API key.',
      };
    }
    if (!cloudCleared) {
      return {
        ok: false,
        cloudCleared: false,
        message: `${cloudError || 'Could not wipe Binance key from Cloud Vault'}. Check your connection and retry.`,
      };
    }
    return {
      ok: true,
      cloudCleared: true,
      message: 'Binance Read-Only API key wiped from your Cloud Vault.',
    };
  }

  // Desktop Electron: report partial failure honestly if Cloud wipe failed while signed in
  if (hasCloudSession && !cloudCleared) {
    return {
      ok: false,
      desktopCleared,
      cloudCleared: false,
      message: `Cleared local Desktop vault, but failed to wipe Cloud Vault (${cloudError || 'network error'}). Retry once online.`,
    };
  }

  return {
    ok: desktopCleared,
    desktopCleared,
    cloudCleared,
    message: cloudCleared
      ? 'Binance Read-Only API key wiped from Desktop DPAPI vault and Cloud Vault.'
      : 'Binance Read-Only API key wiped from Desktop DPAPI vault.',
  };
}

/**
 * Desktop Cloud Binance Fallback:
 * When a user connected their Binance Read-Only API Key on Mobile/Web (Cloud Vault)
 * and opens Insiderview Desktop without having pasted the key locally on this PC yet,
 * seamlessly loads historical/live candles from the authenticated Worker `/api/market/candles`.
 */
export async function tryFetchCloudBinanceCandlesForChart(params: {
  instrumentId: string;
  symbol: string;
  timeframe: string;
  limit?: number;
  endTimeMs?: number;
}): Promise<{ candles: CanonicalCandle[]; source: string } | null> {
  const snap = sharedCloudBrokerSyncManager.getSnapshot();
  if (!snap?.binance?.connected) return null;

  const upperId = params.instrumentId.trim().toUpperCase();
  const isFutures =
    upperId.startsWith('BINANCE_FUTURES:') ||
    upperId.startsWith('BINANCE:FUTURES:') ||
    /(\.P|-PERP|_PERP)$/i.test(params.symbol.trim());
  const provider = isFutures ? 'BINANCE_FUTURES' : 'BINANCE_SPOT';
  const cleanSym = params.symbol.trim().toUpperCase().replace(/^.*:/, '').replace(/(\.P|-PERP|_PERP)$/i, '');
  if (!cleanSym) return null;

  const qs = new URLSearchParams({
    provider,
    symbol: cleanSym,
    timeframe: params.timeframe,
    limit: String(Math.max(10, Math.min(1000, params.limit ?? 350))),
  });
  if (params.endTimeMs && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0) {
    qs.set('endTimeMs', String(Math.floor(params.endTimeMs)));
  }

  try {
    const cloudCall = await fetchCloudWith401Retry(`/api/market/candles?${qs.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!cloudCall || !cloudCall.resp.ok) return null;
    const json = (await cloudCall.resp.json().catch(() => null)) as {
      ok?: boolean;
      source?: string;
      candles?: Array<{
        openTimeMs: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume: number;
        isComplete?: boolean;
      }>;
    } | null;
    if (!json?.ok || !Array.isArray(json.candles) || json.candles.length === 0) return null;

    const nowIso = new Date().toISOString();
    const candles: CanonicalCandle[] = json.candles.map((c) => ({
      instrumentId: params.instrumentId,
      symbol: cleanSym,
      provider,
      productType: isFutures ? 'FUTURES' : 'SPOT',
      timeframe: params.timeframe,
      openTimeMs: c.openTimeMs,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      isComplete: c.isComplete !== false,
      source: json.source || 'binance_byo_cloud',
      ingestedAt: nowIso,
    }));
    return { candles, source: json.source || 'binance_byo_cloud' };
  } catch {
    return null;
  }
}
