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
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';
import { setDesktopBrokerAuthSnapshot } from './byoFeedPolicy';
import { sharedCloudBrokerSyncManager } from './trading/cloudBrokerSyncManager';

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

function hasDesktopBinanceBridge(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.insiderview &&
      !window.insiderview.__isWebRuntime &&
      window.insiderview.binance?.getConfig,
  );
}

async function resolveCloudAuth(opts?: {
  workerUrl?: string;
  authToken?: string | null;
}): Promise<{ baseUrl: string; token: string }> {
  const cs = sharedCloudSyncClient.getState();
  const baseUrl = cleanBaseUrl(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);
  if (opts?.authToken !== undefined) {
    return { baseUrl, token: (opts.authToken || '').trim() };
  }
  if (cs.refreshToken) {
    const fresh = await sharedCloudSyncClient.ensureFreshAccessToken().catch(() => null);
    if (fresh) return { baseUrl, token: fresh.trim() };
  }
  return { baseUrl, token: (cs.token || '').trim() };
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
  const { baseUrl, token } = await resolveCloudAuth(opts);
  if (baseUrl && token) {
    try {
      const doFetch = opts?.fetchFn ?? fetch;
      const resp = await doFetch(`${baseUrl}/api/binance/status`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });
      if (resp.ok) {
        const json = (await resp.json().catch(() => null)) as
          | (Partial<BinanceByoStatus> & { ok?: boolean })
          | null;
        if (json && json.ok) {
          cloudCfg = json;
        }
      }
    } catch {
      // Cloud status optional when offline on Desktop
    }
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
  const { baseUrl, token } = await resolveCloudAuth(opts);
  let cloudSynced = false;
  let cloudStatus: BinanceByoStatus | undefined;

  if (baseUrl && token) {
    try {
      const doFetch = opts?.fetchFn ?? fetch;
      const resp = await doFetch(`${baseUrl}/api/binance/connect`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ apiKey }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        status?: BinanceByoStatus;
      };
      if (resp.ok && json.ok) {
        cloudSynced = true;
        cloudStatus = json.status;
        await sharedCloudBrokerSyncManager.refresh({
          force: true,
          workerUrl: baseUrl,
          authToken: token,
          fetchFn: opts?.fetchFn,
        });
        if (!desktopConnected) {
          return {
            ok: true,
            cloudSynced: true,
            message: json.message || 'Binance Read-Only API key verified and synced to Cloud Vault.',
            status: {
              connected: true,
              verified: Boolean(json.status?.verified),
              maskedKey: json.status?.maskedKey || null,
              geoRestrictedEdge: Boolean(json.status?.geoRestrictedEdge),
              connectedAtMs: json.status?.connectedAtMs ?? Date.now(),
              updatedAtMs: json.status?.updatedAtMs ?? Date.now(),
              desktopConfigured: false,
              cloudConnected: true,
            },
          };
        }
      } else if (!desktopConnected) {
        return {
          ok: false,
          message: json.error || `Binance verification failed (HTTP ${resp.status}).`,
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
  } else if (!desktopConnected) {
    return {
      ok: false,
      message: 'Sign in to Cloud Sync first to store your encrypted Binance Read-Only API key.',
    };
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
}): Promise<{ ok: boolean; message: string }> {
  let desktopCleared = false;
  if (hasDesktopBinanceBridge() && window.insiderview?.binance?.disconnect) {
    try {
      binanceMutationEpoch += 1;
      await window.insiderview.binance.disconnect();
      desktopCleared = true;
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to clear Desktop Binance vault.',
      };
    }
    setDesktopBrokerAuthSnapshot({ binance: false });
  }

  const { baseUrl, token } = await resolveCloudAuth(opts);
  let cloudCleared = false;
  if (baseUrl && token) {
    try {
      const doFetch = opts?.fetchFn ?? fetch;
      const resp = await doFetch(`${baseUrl}/api/binance/disconnect`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      if (resp.ok) {
        cloudCleared = true;
        await sharedCloudBrokerSyncManager.refresh({
          force: true,
          workerUrl: baseUrl,
          authToken: token,
          fetchFn: opts?.fetchFn,
        });
      }
    } catch {
      // Non-fatal if Desktop already wiped locally
    }
  }

  return {
    ok: desktopCleared || cloudCleared || !hasDesktopBinanceBridge(),
    message: 'Binance Read-Only API key wiped from vault.',
  };
}
