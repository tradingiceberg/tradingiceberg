/**
 * Frontend Client for Insiderview 24/7 Cloud Real-Time Alert Engine
 * (`/api/alerts/cloud/status`, `/channels`, `/test`, `/run-now`, `/history`)
 *
 * Works identically on Desktop (Electron), Web Terminal, and Android Mobile.
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';

export interface CloudAlertChannelsConfig {
  enabled: boolean;
  cadenceSec: number;
  pushEnabled: boolean;
  emailEnabled: boolean;
  emailAddress: string | null;
  telegramEnabled: boolean;
  telegramChatId: string | null;
  telegramTokenConfigured: boolean;
  telegramTokenMasked: string | null;
  webhookEnabled: boolean;
  webhookUrl: string | null;
  updatedAtMs: number | null;
}

export interface ChannelDeliveryReceipt {
  channel: 'push' | 'telegram' | 'email' | 'webhook';
  ok: boolean;
  detail?: string;
}

export interface CloudAlertDeliveryRecord {
  id: string;
  alertKey: string;
  symbol: string;
  instrumentId: string;
  sourceKind: string;
  condition: string;
  targetPrice: number;
  triggerPrice: number;
  quoteSource: string;
  channels: ChannelDeliveryReceipt[];
  message: string;
  createdAtMs: number;
}

export interface CloudAlertEngineDoStatus {
  armed: boolean;
  userId: string | null;
  cadenceSec: number;
  lastRunMs: number | null;
  nextAlarmMs: number | null;
  totalRuns: number;
  totalTriggers: number;
  lastActiveAlerts: number;
  lastError: string | null;
}

export interface CloudAlertStatusResponse {
  ok: true;
  channels: CloudAlertChannelsConfig;
  activeAlertsCount: number;
  fcmConfigured: boolean;
  emailProviderConfigured: boolean;
  registeredPushDevices: number;
  durableObjectAvailable: boolean;
  engine: CloudAlertEngineDoStatus | null;
  recentDeliveries: CloudAlertDeliveryRecord[];
}

export interface SaveCloudAlertChannelsPayload {
  enabled?: boolean;
  cadenceSec?: number;
  pushEnabled?: boolean;
  emailEnabled?: boolean;
  emailAddress?: string | null;
  telegramEnabled?: boolean;
  telegramBotToken?: string | null;
  telegramChatId?: string | null;
  clearTelegramToken?: boolean;
  webhookEnabled?: boolean;
  webhookUrl?: string | null;
}

interface RequestOptions {
  workerUrl?: string;
  authToken?: string | null;
  fetchFn?: typeof fetch;
}

function cleanBase(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

async function resolveContext(opts?: RequestOptions): Promise<{ baseUrl: string; token: string | null }> {
  const cs = sharedCloudSyncClient.getState();
  const baseUrl = cleanBase(opts?.workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL);
  let token = (opts?.authToken ?? cs.token ?? '').trim();
  if (!token && cs.refreshToken) {
    token = (await sharedCloudSyncClient.ensureFreshAccessToken()) || '';
  }
  return { baseUrl, token: token || null };
}

export async function fetchCloudAlertStatus(
  opts?: RequestOptions,
): Promise<CloudAlertStatusResponse | null> {
  const { baseUrl, token } = await resolveContext(opts);
  if (!baseUrl || !token) return null;
  const doFetch = opts?.fetchFn ?? fetch;
  try {
    const res = await doFetch(`${baseUrl}/api/alerts/cloud/status`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as CloudAlertStatusResponse | null;
    return json?.ok && json.channels ? json : null;
  } catch {
    return null;
  }
}

export async function saveCloudAlertChannels(
  payload: SaveCloudAlertChannelsPayload,
  opts?: RequestOptions,
): Promise<{ ok: boolean; channels?: CloudAlertChannelsConfig; message?: string; error?: string }> {
  const { baseUrl, token } = await resolveContext(opts);
  if (!baseUrl || !token) {
    return { ok: false, error: 'Sign in to TradingIceberg Cloud Sync first.' };
  }
  const doFetch = opts?.fetchFn ?? fetch;
  try {
    const res = await doFetch(`${baseUrl}/api/alerts/cloud/channels`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      channels?: CloudAlertChannelsConfig;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(res.ok && json.ok),
      channels: json.channels,
      message: json.message,
      error: json.error || (!res.ok ? `HTTP ${res.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to save cloud alert channels.' };
  }
}

export async function testCloudAlertChannel(
  channel: 'push' | 'telegram' | 'email' | 'webhook' | 'all',
  opts?: RequestOptions,
): Promise<{ ok: boolean; receipts: ChannelDeliveryReceipt[]; message?: string; error?: string }> {
  const { baseUrl, token } = await resolveContext(opts);
  if (!baseUrl || !token) {
    return { ok: false, receipts: [], error: 'Sign in to TradingIceberg Cloud Sync first.' };
  }
  const doFetch = opts?.fetchFn ?? fetch;
  try {
    const res = await doFetch(`${baseUrl}/api/alerts/cloud/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ channel }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      receipts?: ChannelDeliveryReceipt[];
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(res.ok && json.ok),
      receipts: Array.isArray(json.receipts) ? json.receipts : [],
      message: json.message,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, receipts: [], error: err instanceof Error ? err.message : 'Cloud alert test failed.' };
  }
}

export async function runCloudAlertsNow(
  opts?: RequestOptions,
): Promise<{
  ok: boolean;
  mode?: string;
  triggered?: number;
  activeAlerts?: number;
  error?: string;
}> {
  const { baseUrl, token } = await resolveContext(opts);
  if (!baseUrl || !token) {
    return { ok: false, error: 'Sign in to TradingIceberg Cloud Sync first.' };
  }
  const doFetch = opts?.fetchFn ?? fetch;
  try {
    const res = await doFetch(`${baseUrl}/api/alerts/cloud/run-now`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      mode?: string;
      result?: { triggered?: number; activeAlerts?: number };
      error?: string;
    };
    return {
      ok: Boolean(res.ok && json.ok),
      mode: json.mode,
      triggered: json.result?.triggered ?? 0,
      activeAlerts: json.result?.activeAlerts ?? 0,
      error: json.error || (!res.ok ? `HTTP ${res.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Manual cloud alert check failed.' };
  }
}
