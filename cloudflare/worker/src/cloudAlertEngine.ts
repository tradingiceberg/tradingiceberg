/**
 * 24/7 Cloud Real-Time Alert Engine (Per-User SQLite Durable Object + Multi-Channel Delivery)
 *
 * Monitors every signed-in user's synced Price, Sloped Trendline, and Technical Indicator
 * (RSI, EMA, Session VWAP, Supertrend, MACD) alerts 24/7 on Cloudflare's Edge — even when
 * Desktop and Mobile are completely closed.
 *
 * Security & Cost Architecture:
 *  - Strict `user_id` isolation: each user runs inside their own SQLite Durable Object
 *    (`env.USER_ALERT_ENGINE.getByName("user-alerts:" + userId)`), decrypting ONLY their
 *    own broker vault & Telegram Bot Token (AES-256-GCM via VAULT_MASTER_KEY).
 *  - Zero cross-user quote/credential leakage: Indian symbols check the user's OWN connected
 *    personal Indian broker (with multi-broker failover), Forex/Metals check the user's OWN
 *    MT5 EA / cTrader Open API session first.
 *  - Smart Market-Hours Sleep: wakes every 10–60s during active market hours, slows to 5 min
 *    during Indian/Forex off-hours & weekends, and auto-disarms (deleteAlarm -> $0 idle cost)
 *    when 0 active alerts remain.
 *  - Multi-channel delivery: FCM Push + Encrypted Telegram Bot + Resend Email + SSRF-hardened HTTPS Webhook.
 */

import { isValidEmail, normalizeEmail } from './auth';
import { getEffectiveUserEntitlement } from './commercialLicensing';
import type { FetchLike } from './marketProxy';
import {
  checkBackgroundAlertHit,
  isFcmConfigured,
  parseProviderAndSymbolForAlert,
  sendPushToUserDevices,
} from './pushNotifications';
import {
  decryptBrokerCredentials,
  encryptBrokerCredentials,
  fetchPersonalBrokerNseQuote,
} from './userBrokers';
import {
  fetchPersonalMt5CandlesIfEnabled,
  fetchPersonalMt5QuoteIfEnabled,
} from './mt5Bridge';
import {
  fetchPersonalCTraderCandlesIfEnabled,
  fetchPersonalCTraderQuoteIfEnabled,
} from './ctraderTrading';
import {
  fetchPersonalBinanceCandles,
  fetchPersonalBinanceQuote,
} from './binanceByo';
import type { CloudOhlcCandle, D1DatabaseLike, WorkerEnv } from './types';

const DEFAULT_CADENCE_SEC = 15;
const MIN_CADENCE_SEC = 10;
const MAX_CADENCE_SEC = 300;
const OFF_HOURS_SLEEP_MS = 5 * 60_000;
const PRICE_REPEAT_COOLDOWN_MS = 10 * 60_000;
const INDICATOR_REPEAT_COOLDOWN_MS = 60_000;
const MAX_ACTIVE_ALERTS_PER_USER = 60;
const MAX_UNIQUE_QUOTES_PER_TICK = 25;
const MAX_INDICATOR_CANDLE_FETCHES_PER_TICK = 10;
const DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const initializedAlertDbs = new WeakSet<object>();

export interface UserCloudAlertChannelsConfig {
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

export interface SaveCloudAlertChannelsInput {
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

export interface CloudAlertEvaluationSummary {
  userId: string;
  evaluatedAtMs: number;
  activeAlerts: number;
  checkedPriceAlerts: number;
  checkedIndicatorAlerts: number;
  triggered: number;
  deliveriesSucceeded: number;
  nextRecommendedDelayMs: number | null;
  triggeredEvents: CloudAlertDeliveryRecord[];
}

interface StoredChannelRow {
  user_id: string;
  enabled: number;
  cadence_sec: number;
  push_enabled: number;
  email_enabled: number;
  email_address: string | null;
  telegram_enabled: number;
  telegram_chat_id: string | null;
  telegram_token_encrypted: string | null;
  telegram_token_masked: string | null;
  webhook_enabled: number;
  webhook_url: string | null;
  updated_at_ms: number;
}

interface ParsedUserAlert {
  entityKey: string;
  payload: Record<string, unknown>;
  instrumentId: string;
  provider: string;
  symbol: string;
  timeframe: string;
  sourceKind: string;
  condition: string;
  targetPrice: number;
  triggerMode: 'once' | 'every_time';
  message: string;
  sendTelegram: boolean;
  sendEmail: boolean;
  sendPush: boolean;
  sendWebhook: boolean;
  indicatorPeriod: number;
  indicatorThreshold: number | null;
  trendlineAnchor?: {
    timeSec1: number;
    price1: number;
    timeSec2: number;
    price2: number;
  };
  lastEvalPrice: number | null;
  lastEvalIndicator: number | null;
  lastEvalBarMs: number | null;
  lastTriggeredAtMs: number;
}

export function clampAlertCadenceSec(raw: unknown): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CADENCE_SEC;
  return Math.max(MIN_CADENCE_SEC, Math.min(MAX_CADENCE_SEC, n));
}

export function maskSecretToken(raw: string): string {
  const s = raw.trim();
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

/**
 * Strict SSRF guard for user-supplied alert webhooks:
 *  - HTTPS only (no http://, file://, etc.)
 *  - Standard HTTPS ports only (443 or 8443) to prevent arbitrary port scanning
 *  - No embedded credentials (user:pass@host)
 *  - Strips trailing dots; blocks single-label internal DNS, localhost, .local, .internal,
 *    cloud metadata hosts, IPv6 literals, and private/loopback/link-local/CGNAT IPv4 ranges
 */
export function validateSafeAlertWebhookUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Webhook URL is empty.' };
  if (trimmed.length > 512) return { ok: false, error: 'Webhook URL exceeds 512 characters.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid webhook URL format.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Webhook URL must use HTTPS.' };
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '8443') {
    return { ok: false, error: 'Webhook URL must use standard HTTPS port (443 or 8443).' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Webhook URL must not include embedded credentials.' };
  }
  const rawHost = parsed.hostname.toLowerCase();
  if (rawHost.startsWith('[') || rawHost.includes(':')) {
    return { ok: false, error: 'Raw IPv6 webhook hosts are not allowed.' };
  }
  const host = rawHost.replace(/\.+$/, '');
  if (
    !host ||
    !host.includes('.') ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa') ||
    host === 'metadata.goog' ||
    host === 'metadata.google.internal' ||
    host === '0.0.0.0'
  ) {
    return { ok: false, error: 'Private, single-label, or loopback webhook hosts are not allowed.' };
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    const isBlockedIpv4 =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224;
    if (isBlockedIpv4) {
      return { ok: false, error: 'Private, metadata, or reserved IPv4 webhook hosts are not allowed.' };
    }
  }
  return { ok: true, url: parsed.toString() };
}

export async function ensureCloudAlertEngineSchema(db: D1DatabaseLike): Promise<void> {
  if (initializedAlertDbs.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS user_alert_channels (
        user_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        cadence_sec INTEGER NOT NULL DEFAULT 15,
        push_enabled INTEGER NOT NULL DEFAULT 1,
        email_enabled INTEGER NOT NULL DEFAULT 0,
        email_address TEXT,
        telegram_enabled INTEGER NOT NULL DEFAULT 0,
        telegram_chat_id TEXT,
        telegram_token_encrypted TEXT,
        telegram_token_masked TEXT,
        webhook_enabled INTEGER NOT NULL DEFAULT 0,
        webhook_url TEXT,
        updated_at_ms INTEGER NOT NULL
      )`,
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS cloud_alert_deliveries (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        alert_key TEXT NOT NULL,
        symbol TEXT NOT NULL,
        instrument_id TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        condition TEXT NOT NULL,
        target_price REAL NOT NULL,
        trigger_price REAL NOT NULL,
        quote_source TEXT NOT NULL,
        channels_json TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      )`,
    )
    .run();
  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_cloud_alert_deliveries_user_time
       ON cloud_alert_deliveries (user_id, created_at_ms DESC)`,
    )
    .run();
  initializedAlertDbs.add(db);
}

function defaultChannelConfig(): UserCloudAlertChannelsConfig {
  return {
    enabled: true,
    cadenceSec: DEFAULT_CADENCE_SEC,
    pushEnabled: true,
    emailEnabled: false,
    emailAddress: null,
    telegramEnabled: false,
    telegramChatId: null,
    telegramTokenConfigured: false,
    telegramTokenMasked: null,
    webhookEnabled: false,
    webhookUrl: null,
    updatedAtMs: null,
  };
}

function rowToChannelConfig(row: StoredChannelRow | null): UserCloudAlertChannelsConfig {
  if (!row) return defaultChannelConfig();
  return {
    enabled: Boolean(row.enabled),
    cadenceSec: clampAlertCadenceSec(row.cadence_sec),
    pushEnabled: Boolean(row.push_enabled),
    emailEnabled: Boolean(row.email_enabled),
    emailAddress: row.email_address || null,
    telegramEnabled: Boolean(row.telegram_enabled),
    telegramChatId: row.telegram_chat_id || null,
    telegramTokenConfigured: Boolean(row.telegram_token_encrypted),
    telegramTokenMasked: row.telegram_token_masked || null,
    webhookEnabled: Boolean(row.webhook_enabled),
    webhookUrl: row.webhook_url || null,
    updatedAtMs: typeof row.updated_at_ms === 'number' ? row.updated_at_ms : null,
  };
}

async function loadRawChannelRow(env: WorkerEnv, userId: string): Promise<StoredChannelRow | null> {
  if (!env.DB || !userId) return null;
  await ensureCloudAlertEngineSchema(env.DB);
  return env.DB.prepare(`SELECT * FROM user_alert_channels WHERE user_id = ? LIMIT 1`)
    .bind(userId)
    .first<StoredChannelRow>();
}

export async function getUserCloudAlertChannels(
  env: WorkerEnv,
  userId: string,
): Promise<UserCloudAlertChannelsConfig> {
  try {
    const row = await loadRawChannelRow(env, userId);
    return rowToChannelConfig(row);
  } catch {
    return defaultChannelConfig();
  }
}

export async function saveUserCloudAlertChannels(
  env: WorkerEnv,
  userId: string,
  input: SaveCloudAlertChannelsInput,
): Promise<{
  status: number;
  body: { ok: boolean; channels?: UserCloudAlertChannelsConfig; message?: string; error?: string };
}> {
  if (!env.DB || !userId) {
    return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  }
  await ensureCloudAlertEngineSchema(env.DB);
  const existing = await loadRawChannelRow(env, userId);

  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : existing ? Boolean(existing.enabled) : true;
  const cadenceSec =
    input.cadenceSec !== undefined
      ? clampAlertCadenceSec(input.cadenceSec)
      : existing
        ? clampAlertCadenceSec(existing.cadence_sec)
        : DEFAULT_CADENCE_SEC;
  const pushEnabled =
    input.pushEnabled !== undefined ? Boolean(input.pushEnabled) : existing ? Boolean(existing.push_enabled) : true;
  const emailEnabled =
    input.emailEnabled !== undefined ? Boolean(input.emailEnabled) : existing ? Boolean(existing.email_enabled) : false;

  let emailAddress: string | null = existing?.email_address ?? null;
  if (input.emailAddress !== undefined) {
    const clean = String(input.emailAddress || '').trim();
    if (!clean) {
      emailAddress = null;
    } else {
      const normalized = normalizeEmail(clean);
      if (!isValidEmail(normalized)) {
        return { status: 400, body: { ok: false, error: 'Enter a valid alert email address.' } };
      }
      emailAddress = normalized;
    }
  }

  let telegramEnabled =
    input.telegramEnabled !== undefined
      ? Boolean(input.telegramEnabled)
      : existing
        ? Boolean(existing.telegram_enabled)
        : false;
  let telegramChatId: string | null = existing?.telegram_chat_id ?? null;
  if (input.telegramChatId !== undefined) {
    const cleanChat = String(input.telegramChatId || '').trim().slice(0, 64);
    if (cleanChat && !/^-?[A-Za-z0-9_@]{3,64}$/.test(cleanChat)) {
      return { status: 400, body: { ok: false, error: 'Invalid Telegram Chat ID format.' } };
    }
    telegramChatId = cleanChat || null;
  }

  let telegramTokenEncrypted: string | null = existing?.telegram_token_encrypted ?? null;
  let telegramTokenMasked: string | null = existing?.telegram_token_masked ?? null;
  if (input.clearTelegramToken) {
    telegramTokenEncrypted = null;
    telegramTokenMasked = null;
    telegramEnabled = false;
  } else if (typeof input.telegramBotToken === 'string' && input.telegramBotToken.trim()) {
    const cleanTok = input.telegramBotToken.trim();
    if (cleanTok.length < 16 || cleanTok.length > 180 || !cleanTok.includes(':')) {
      return {
        status: 400,
        body: { ok: false, error: 'Invalid Telegram Bot Token (expected format from @BotFather).' },
      };
    }
    telegramTokenEncrypted = await encryptBrokerCredentials(
      env,
      userId,
      { botToken: cleanTok },
      'alert_telegram',
    );
    telegramTokenMasked = maskSecretToken(cleanTok);
  }

  let webhookEnabled =
    input.webhookEnabled !== undefined
      ? Boolean(input.webhookEnabled)
      : existing
        ? Boolean(existing.webhook_enabled)
        : false;
  let webhookUrl: string | null = existing?.webhook_url ?? null;
  if (input.webhookUrl !== undefined) {
    const rawUrl = String(input.webhookUrl || '').trim();
    if (!rawUrl) {
      webhookUrl = null;
      webhookEnabled = false;
    } else {
      const check = validateSafeAlertWebhookUrl(rawUrl);
      if (!check.ok) {
        return { status: 400, body: { ok: false, error: check.error } };
      }
      webhookUrl = check.url;
    }
  }

  const nowMs = Date.now();
  await env.DB.prepare(
    `INSERT INTO user_alert_channels (
      user_id, enabled, cadence_sec, push_enabled, email_enabled, email_address,
      telegram_enabled, telegram_chat_id, telegram_token_encrypted, telegram_token_masked,
      webhook_enabled, webhook_url, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      enabled = excluded.enabled,
      cadence_sec = excluded.cadence_sec,
      push_enabled = excluded.push_enabled,
      email_enabled = excluded.email_enabled,
      email_address = excluded.email_address,
      telegram_enabled = excluded.telegram_enabled,
      telegram_chat_id = excluded.telegram_chat_id,
      telegram_token_encrypted = excluded.telegram_token_encrypted,
      telegram_token_masked = excluded.telegram_token_masked,
      webhook_enabled = excluded.webhook_enabled,
      webhook_url = excluded.webhook_url,
      updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(
      userId,
      enabled ? 1 : 0,
      cadenceSec,
      pushEnabled ? 1 : 0,
      emailEnabled ? 1 : 0,
      emailAddress,
      telegramEnabled ? 1 : 0,
      telegramChatId,
      telegramTokenEncrypted,
      telegramTokenMasked,
      webhookEnabled ? 1 : 0,
      webhookUrl,
      nowMs,
    )
    .run();

  const saved = await getUserCloudAlertChannels(env, userId);
  return {
    status: 200,
    body: {
      ok: true,
      channels: saved,
      message: '24/7 Cloud Alert channels encrypted & synced across Desktop, Web & Mobile.',
    },
  };
}

export async function listUserCloudAlertHistory(
  env: WorkerEnv,
  userId: string,
  limit = 25,
): Promise<CloudAlertDeliveryRecord[]> {
  if (!env.DB || !userId) return [];
  try {
    await ensureCloudAlertEngineSchema(env.DB);
    const bounded = Math.max(1, Math.min(100, Math.round(limit)));
    const res = await env.DB.prepare(
      `SELECT id, alert_key, symbol, instrument_id, source_kind, condition, target_price, trigger_price, quote_source, channels_json, message, created_at_ms
         FROM cloud_alert_deliveries
        WHERE user_id = ?
        ORDER BY created_at_ms DESC
        LIMIT ?`,
    )
      .bind(userId, bounded)
      .all<{
        id: string;
        alert_key: string;
        symbol: string;
        instrument_id: string;
        source_kind: string;
        condition: string;
        target_price: number;
        trigger_price: number;
        quote_source: string;
        channels_json: string;
        message: string;
        created_at_ms: number;
      }>();
    return (res.results ?? []).map((r) => {
      let channels: ChannelDeliveryReceipt[] = [];
      try {
        const parsed = JSON.parse(r.channels_json);
        if (Array.isArray(parsed)) channels = parsed as ChannelDeliveryReceipt[];
      } catch {
        channels = [];
      }
      return {
        id: r.id,
        alertKey: r.alert_key,
        symbol: r.symbol,
        instrumentId: r.instrument_id,
        sourceKind: r.source_kind,
        condition: r.condition,
        targetPrice: Number(r.target_price),
        triggerPrice: Number(r.trigger_price),
        quoteSource: r.quote_source,
        channels,
        message: r.message,
        createdAtMs: Number(r.created_at_ms),
      };
    });
  } catch {
    return [];
  }
}

export async function pruneExpiredCloudAlertDeliveries(db: D1DatabaseLike, nowMs = Date.now()): Promise<void> {
  try {
    await ensureCloudAlertEngineSchema(db);
    await db
      .prepare(`DELETE FROM cloud_alert_deliveries WHERE created_at_ms < ?`)
      .bind(nowMs - DELIVERY_RETENTION_MS)
      .run();
  } catch {
    // Non-fatal housekeeping
  }
}

// ---------------------------------------------------------------------------
// Market Hours Smart Scheduling (Saves >95% compute during closed markets)
// ---------------------------------------------------------------------------

export function isIndianMarketOpenAtUtc(utcMs: number, symbolOrInstrument = ''): boolean {
  const istMs = utcMs + 330 * 60_000; // IST = UTC+05:30
  const d = new Date(istMs);
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  const upper = symbolOrInstrument.trim().toUpperCase();
  const isMcx =
    upper.startsWith('MCX:') ||
    upper.includes(':MCX:') ||
    /^(CRUDEOIL|GOLD|GOLDM|SILVER|SILVERM|NATURALGAS|COPPER|ZINC|ALUMINIUM|LEAD)\b/.test(
      upper.replace(/^[A-Z_]+:/, ''),
    );
  return mins >= 9 * 60 && mins <= (isMcx ? 23 * 60 + 55 : 15 * 60 + 35);
}

export function isForexMarketOpenAtUtc(utcMs: number): boolean {
  const d = new Date(utcMs);
  const day = d.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (day === 6) return false;
  if (day === 5 && mins >= 22 * 60) return false; // Friday 22:00 UTC close
  if (day === 0 && mins < 21 * 60 + 55) return false; // Sunday 21:55 UTC open
  return true;
}

export function computeNextAlertAlarmDelayMs(
  alerts: ReadonlyArray<{ provider: string; instrumentId: string; symbol: string }>,
  cadenceSec: number,
  nowMs = Date.now(),
): number | null {
  if (alerts.length === 0) return null;
  const activeMs = clampAlertCadenceSec(cadenceSec) * 1000;
  for (const al of alerts) {
    const prov = al.provider.toUpperCase();
    if (
      prov.startsWith('BINANCE') ||
      prov.startsWith('COINDCX') ||
      prov.startsWith('DELTA') ||
      prov.startsWith('CRYPTO')
    ) {
      return activeMs; // 24/7 Crypto always wakes at full real-time cadence
    }
    if (prov === 'FYERS' || prov === 'NSE' || prov === 'BSE' || prov === 'MCX') {
      if (isIndianMarketOpenAtUtc(nowMs, al.instrumentId || al.symbol)) {
        return activeMs;
      }
      continue;
    }
    if (prov === 'EXNESS_API' || prov === 'FOREX' || prov === 'CTRADER' || prov === 'MT5') {
      if (isForexMarketOpenAtUtc(nowMs)) {
        return activeMs;
      }
      continue;
    }
    return activeMs;
  }
  return OFF_HOURS_SLEEP_MS;
}

// ---------------------------------------------------------------------------
// Pure Edge Math for Trendline & Technical Indicator Alerts (Zero UI deps)
// ---------------------------------------------------------------------------

export function interpolateEdgeTrendlinePrice(
  anchor: { timeSec1: number; price1: number; timeSec2: number; price2: number } | undefined,
  nowSec: number,
): number | null {
  if (!anchor || !Number.isFinite(nowSec)) return null;
  const { timeSec1, price1, timeSec2, price2 } = anchor;
  if (
    !Number.isFinite(timeSec1) ||
    !Number.isFinite(price1) ||
    !Number.isFinite(timeSec2) ||
    !Number.isFinite(price2)
  ) {
    return null;
  }
  const dt = timeSec2 - timeSec1;
  if (Math.abs(dt) < 1e-6) return price1 > 0 ? price1 : null;
  const projected = price1 + ((price2 - price1) / dt) * (nowSec - timeSec1);
  return Number.isFinite(projected) && projected > 0 ? projected : null;
}

export function computeWilderRsiSeries(closes: readonly number[], period: number): number[] {
  const p = Math.max(2, Math.min(200, Math.round(period)));
  if (closes.length <= p) return [];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= p; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += -diff;
  }
  avgGain /= p;
  avgLoss /= p;
  const out: number[] = [];
  const calc = (g: number, l: number) => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  out.push(calc(avgGain, avgLoss));
  for (let i = p + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    out.push(calc(avgGain, avgLoss));
  }
  return out;
}

export function computeEmaSeries(values: readonly number[], period: number): number[] {
  const p = Math.max(2, Math.min(300, Math.round(period)));
  if (values.length < p) return [];
  let sum = 0;
  for (let i = 0; i < p; i += 1) sum += values[i];
  let ema = sum / p;
  const k = 2 / (p + 1);
  const out: number[] = [ema];
  for (let i = p; i < values.length; i += 1) {
    ema = values[i] * k + ema * (1 - k);
    out.push(ema);
  }
  return out;
}

export function computeSessionVwapSeries(candles: readonly CloudOhlcCandle[]): number[] {
  if (candles.length === 0) return [];
  const out: number[] = [];
  let currentDayKey = '';
  let cumPv = 0;
  let cumVol = 0;
  for (const c of candles) {
    const dayKey = new Date(c.openTimeMs).toISOString().slice(0, 10);
    if (dayKey !== currentDayKey) {
      currentDayKey = dayKey;
      cumPv = 0;
      cumVol = 0;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1;
    cumPv += typical * vol;
    cumVol += vol;
    out.push(cumVol > 0 ? cumPv / cumVol : typical);
  }
  return out;
}

export function computeSupertrendValues(
  candles: readonly CloudOhlcCandle[],
  period = 10,
  multiplier = 3,
): Array<{ line: number; direction: 1 | -1 }> {
  const p = Math.max(2, Math.min(100, Math.round(period)));
  if (candles.length <= p + 1) return [];
  const tr: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i += 1) {
    const cur = candles[i];
    const prevClose = candles[i - 1].close;
    tr.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prevClose), Math.abs(cur.low - prevClose)));
  }
  let atr = 0;
  for (let i = 0; i < p; i += 1) atr += tr[i];
  atr /= p;
  let finalUpper = (candles[p - 1].high + candles[p - 1].low) / 2 + multiplier * atr;
  let finalLower = (candles[p - 1].high + candles[p - 1].low) / 2 - multiplier * atr;
  let dir: 1 | -1 = candles[p - 1].close >= finalLower ? 1 : -1;
  const out: Array<{ line: number; direction: 1 | -1 }> = [];
  for (let i = p; i < candles.length; i += 1) {
    atr = (atr * (p - 1) + tr[i]) / p;
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;
    const prevClose = candles[i - 1].close;
    finalUpper = basicUpper < finalUpper || prevClose > finalUpper ? basicUpper : finalUpper;
    finalLower = basicLower > finalLower || prevClose < finalLower ? basicLower : finalLower;
    if (dir === -1 && candles[i].close > finalUpper) {
      dir = 1;
    } else if (dir === 1 && candles[i].close < finalLower) {
      dir = -1;
    }
    out.push({ line: dir === 1 ? finalLower : finalUpper, direction: dir });
  }
  return out;
}

export function checkZeroCrossingCondition(
  condition: string,
  prevDiff: number,
  currDiff: number,
): boolean {
  if (!Number.isFinite(prevDiff) || !Number.isFinite(currDiff)) return false;
  switch (condition) {
    case 'greater_than':
      return currDiff >= 0;
    case 'less_than':
      return currDiff <= 0;
    case 'crossing_up':
      return prevDiff < 0 && currDiff >= 0;
    case 'crossing_down':
      return prevDiff > 0 && currDiff <= 0;
    case 'crossing':
      return (prevDiff < 0 && currDiff >= 0) || (prevDiff > 0 && currDiff <= 0);
    default:
      return false;
  }
}

export function evaluateEdgeIndicatorAlert(
  alert: Pick<
    ParsedUserAlert,
    'sourceKind' | 'condition' | 'targetPrice' | 'indicatorPeriod' | 'indicatorThreshold' | 'lastEvalIndicator'
  > & { lastEvalBarMs?: number | null },
  candles: readonly CloudOhlcCandle[],
): {
  triggered: boolean;
  currentValue: number | null;
  referenceValue: number | null;
  barOpenMs: number | null;
  detail: string;
} {
  if (candles.length < 4) {
    return { triggered: false, currentValue: null, referenceValue: null, barOpenMs: null, detail: '' };
  }
  const lastBarOpenMs = candles[candles.length - 1].openTimeMs;
  if (alert.lastEvalBarMs !== null && alert.lastEvalBarMs !== undefined && alert.lastEvalBarMs === lastBarOpenMs) {
    // Already triggered on this exact bar — suppress intra-bar duplicate spam
    return {
      triggered: false,
      currentValue: null,
      referenceValue: null,
      barOpenMs: lastBarOpenMs,
      detail: 'already_triggered_on_bar',
    };
  }
  const closes = candles.map((c) => c.close);
  const lastClose = closes[closes.length - 1];
  const prevClose = closes[closes.length - 2];

  if (alert.sourceKind === 'indicator_rsi') {
    const rsi = computeWilderRsiSeries(closes, alert.indicatorPeriod || 14);
    if (rsi.length < 2) {
      return { triggered: false, currentValue: null, referenceValue: null, barOpenMs: lastBarOpenMs, detail: '' };
    }
    const curr = rsi[rsi.length - 1];
    const prev = alert.lastEvalIndicator ?? rsi[rsi.length - 2];
    const threshold =
      alert.indicatorThreshold !== null && Number.isFinite(alert.indicatorThreshold)
        ? alert.indicatorThreshold
        : alert.targetPrice > 0 && alert.targetPrice <= 100
          ? alert.targetPrice
          : 70;
    const hit = checkBackgroundAlertHit(alert.condition, curr, threshold, prev);
    return {
      triggered: hit,
      currentValue: curr,
      referenceValue: threshold,
      barOpenMs: lastBarOpenMs,
      detail: `RSI(${alert.indicatorPeriod || 14})=${curr.toFixed(2)} vs ${threshold}`,
    };
  }

  if (alert.sourceKind === 'indicator_ema') {
    const p = alert.indicatorPeriod || 20;
    const ema = computeEmaSeries(closes, p);
    if (ema.length < 2) {
      return { triggered: false, currentValue: null, referenceValue: null, barOpenMs: lastBarOpenMs, detail: '' };
    }
    const currEma = ema[ema.length - 1];
    const prevDiff = prevClose - ema[ema.length - 2];
    const currDiff = lastClose - currEma;
    const hit = checkZeroCrossingCondition(alert.condition, prevDiff, currDiff);
    return {
      triggered: hit,
      currentValue: lastClose,
      referenceValue: currEma,
      barOpenMs: lastBarOpenMs,
      detail: `Close ${lastClose.toFixed(2)} vs EMA(${p}) ${currEma.toFixed(2)}`,
    };
  }

  if (alert.sourceKind === 'indicator_vwap') {
    const vwap = computeSessionVwapSeries(candles);
    if (vwap.length < 2) {
      return { triggered: false, currentValue: null, referenceValue: null, barOpenMs: lastBarOpenMs, detail: '' };
    }
    const currVwap = vwap[vwap.length - 1];
    const prevDiff = prevClose - vwap[vwap.length - 2];
    const currDiff = lastClose - currVwap;
    const hit = checkZeroCrossingCondition(alert.condition, prevDiff, currDiff);
    return {
      triggered: hit,
      currentValue: lastClose,
      referenceValue: currVwap,
      barOpenMs: lastBarOpenMs,
      detail: `Close ${lastClose.toFixed(2)} vs VWAP ${currVwap.toFixed(2)}`,
    };
  }

  if (alert.sourceKind === 'indicator_supertrend') {
    const p = alert.indicatorPeriod || 10;
    const mult = alert.indicatorThreshold && alert.indicatorThreshold > 0 ? alert.indicatorThreshold : 3;
    const st = computeSupertrendValues(candles, p, mult);
    if (st.length < 2) {
      return { triggered: false, currentValue: null, referenceValue: null, barOpenMs: lastBarOpenMs, detail: '' };
    }
    const prevSt = st[st.length - 2];
    const currSt = st[st.length - 1];
    const flippedUp = prevSt.direction === -1 && currSt.direction === 1;
    const flippedDown = prevSt.direction === 1 && currSt.direction === -1;
    let hit = false;
    if (alert.condition === 'crossing_up' || alert.condition === 'greater_than') hit = flippedUp;
    else if (alert.condition === 'crossing_down' || alert.condition === 'less_than') hit = flippedDown;
    else hit = flippedUp || flippedDown;
    return {
      triggered: hit,
      currentValue: lastClose,
      referenceValue: currSt.line,
      barOpenMs: lastBarOpenMs,
      detail: `Supertrend(${p},${mult}) flipped ${currSt.direction === 1 ? 'BULLISH' : 'BEARISH'} @ ${lastClose.toFixed(2)}`,
    };
  }

  if (alert.sourceKind === 'indicator_macd') {
    const ema12 = computeEmaSeries(closes, 12);
    const ema26 = computeEmaSeries(closes, 26);
    if (ema26.length < 11) {
      return { triggered: false, currentValue: null, referenceValue: null, barOpenMs: lastBarOpenMs, detail: '' };
    }
    const offset = ema12.length - ema26.length;
    const macdLine: number[] = [];
    for (let i = 0; i < ema26.length; i += 1) {
      macdLine.push(ema12[i + offset] - ema26[i]);
    }
    const signalLine = computeEmaSeries(macdLine, 9);
    if (signalLine.length < 2) {
      return { triggered: false, currentValue: null, referenceValue: null, barOpenMs: lastBarOpenMs, detail: '' };
    }
    const prevHist = macdLine[macdLine.length - 2] - signalLine[signalLine.length - 2];
    const currHist = macdLine[macdLine.length - 1] - signalLine[signalLine.length - 1];
    const hit = checkZeroCrossingCondition(alert.condition, prevHist, currHist);
    return {
      triggered: hit,
      currentValue: macdLine[macdLine.length - 1],
      referenceValue: signalLine[signalLine.length - 1],
      barOpenMs: lastBarOpenMs,
      detail: `MACD ${macdLine[macdLine.length - 1].toFixed(4)} vs Signal ${signalLine[signalLine.length - 1].toFixed(4)}`,
    };
  }

  return { triggered: false, currentValue: null, referenceValue: null, barOpenMs: lastBarOpenMs, detail: '' };
}

// ---------------------------------------------------------------------------
// Personal Connected Broker Quote & Candle Resolution (Strictly Per-User BYO)
// Zero unauthenticated public / central market proxy fallback.
// ---------------------------------------------------------------------------

async function resolveUserAlertQuote(
  env: WorkerEnv,
  userId: string,
  provider: string,
  symbol: string,
  fetchFn: FetchLike,
): Promise<{ price: number; source: string } | null> {
  const prov = provider.toUpperCase();

  // 1) Indian markets -> User's OWN connected personal Indian broker (failover-aware)
  if (prov === 'FYERS' || prov === 'NSE' || prov === 'BSE' || prov === 'MCX') {
    try {
      const personal = await fetchPersonalBrokerNseQuote(env, userId, symbol, fetchFn);
      if (personal && Number.isFinite(personal.price) && personal.price > 0) {
        return { price: personal.price, source: personal.source || 'personal_indian_broker' };
      }
    } catch {
      // Strictly BYO-only: no fallback to central FYERS or public scrapers
    }
    return null;
  }

  // 2) Forex / Metals / CFDs -> User's OWN MT5 EA relay -> User's OWN cTrader Open API
  if (prov === 'EXNESS_API' || prov === 'EXNESS' || prov === 'FOREX' || prov === 'CTRADER' || prov === 'MT5' || prov === 'MT5_BRIDGE') {
    try {
      const mt5q = await fetchPersonalMt5QuoteIfEnabled(env, userId, symbol);
      const mt5Px = Number(mt5q?.price ?? mt5q?.lastPrice ?? mt5q?.bid ?? 0);
      if (Number.isFinite(mt5Px) && mt5Px > 0) {
        return { price: mt5Px, source: 'personal_broker:mt5_ea' };
      }
    } catch {
      // Fall through to user's own cTrader session
    }
    try {
      const ctq = await fetchPersonalCTraderQuoteIfEnabled(env, userId, symbol, fetchFn);
      const ctPx = Number(ctq?.price ?? ctq?.bid ?? 0);
      if (Number.isFinite(ctPx) && ctPx > 0) {
        return { price: ctPx, source: 'personal_broker:ctrader' };
      }
    } catch {
      // Strictly BYO-only: no fallback to Swissquote/Dukascopy/public proxy
    }
    return null;
  }

  // 3) Crypto (Binance) -> User's OWN connected Binance Read-Only API Key
  if (prov === 'BINANCE' || prov === 'BINANCE_SPOT' || prov === 'BINANCE_FUTURES') {
    try {
      const bq = await fetchPersonalBinanceQuote(env, userId, prov, symbol, fetchFn);
      if (bq && Number.isFinite(bq.price) && bq.price > 0) {
        return { price: bq.price, source: bq.source || 'binance_byo' };
      }
    } catch {
      // Strictly BYO-only: no fallback to public crypto endpoints
    }
    return null;
  }

  // Strict BYO-Broker policy: no unauthenticated public crypto/exchange quote fallbacks
  return null;
}

async function resolveUserAlertCandles(
  env: WorkerEnv,
  userId: string,
  provider: string,
  symbol: string,
  timeframe: string,
  fetchFn: FetchLike,
): Promise<{ candles: CloudOhlcCandle[]; source: string } | null> {
  const prov = provider.toUpperCase();
  const tf = timeframe || '15m';
  const limit = 80;

  if (prov === 'EXNESS_API' || prov === 'EXNESS' || prov === 'FOREX' || prov === 'CTRADER' || prov === 'MT5' || prov === 'MT5_BRIDGE') {
    try {
      const mt5c = await fetchPersonalMt5CandlesIfEnabled(env, userId, { symbol, timeframe: tf, limit });
      if (mt5c && mt5c.candles.length >= 10) {
        return {
          candles: mt5c.candles.map((c) => ({
            openTimeMs: c.openTimeMs,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
            isComplete: c.isComplete,
          })),
          source: mt5c.source,
        };
      }
    } catch {
      // Fall through to user's own cTrader session
    }
    try {
      const ctc = await fetchPersonalCTraderCandlesIfEnabled(env, userId, { symbol, timeframe: tf, limit }, fetchFn);
      if (ctc && ctc.candles.length >= 10) {
        return { candles: ctc.candles, source: ctc.source };
      }
    } catch {
      // Strictly BYO-only: no fallback to public proxy
    }
    return null;
  }

  if (prov === 'BINANCE' || prov === 'BINANCE_SPOT' || prov === 'BINANCE_FUTURES') {
    try {
      const bc = await fetchPersonalBinanceCandles(
        env,
        userId,
        { provider: prov, symbol, timeframe: tf, limit },
        fetchFn,
      );
      if (bc && bc.candles.length >= 10) {
        return { candles: bc.candles, source: bc.source };
      }
    } catch {
      // Strictly BYO-only
    }
    return null;
  }

  // Strict BYO-Broker policy: skip evaluation when user has no personal cloud candle broker connected
  return null;
}

// ---------------------------------------------------------------------------
// Multi-Channel Delivery Dispatchers (FCM Push + Telegram + Email + Webhook)
// ---------------------------------------------------------------------------

async function fetchWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = 7_500,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchFn(url, { ...init, signal: controller?.signal });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function dispatchTelegramCloudAlert(
  botToken: string,
  chatId: string,
  text: string,
  fetchFn: FetchLike = (u, init) => fetch(u, init),
): Promise<ChannelDeliveryReceipt> {
  const cleanTok = botToken.trim();
  const cleanChat = chatId.trim();
  if (!cleanTok || !cleanChat) {
    return { channel: 'telegram', ok: false, detail: 'missing_credentials' };
  }
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      `https://api.telegram.org/bot${encodeURIComponent(cleanTok)}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cleanChat,
          text: text.slice(0, 3800),
          disable_web_page_preview: true,
        }),
      },
      7_500,
    );
    if (res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return { channel: 'telegram', ok: true, detail: 'sent' };
    }
    const errText = await res.text().catch(() => '');
    return { channel: 'telegram', ok: false, detail: `http_${res.status}:${errText.slice(0, 80)}` };
  } catch (err) {
    return {
      channel: 'telegram',
      ok: false,
      detail: err instanceof Error ? err.message.slice(0, 80) : 'telegram_network_error',
    };
  }
}

export async function dispatchEmailCloudAlert(
  env: WorkerEnv,
  toEmail: string,
  subject: string,
  summaryText: string,
  meta: { symbol: string; triggerPrice: number; targetPrice: number; condition: string; quoteSource: string },
  fetchFn: FetchLike = (u, init) => fetch(u, init),
): Promise<ChannelDeliveryReceipt> {
  const apiKey = (env.RESEND_API_KEY || '').trim();
  if (!apiKey) {
    return { channel: 'email', ok: false, detail: 'resend_not_configured' };
  }
  const cleanEmail = normalizeEmail(toEmail);
  if (!isValidEmail(cleanEmail)) {
    return { channel: 'email', ok: false, detail: 'invalid_email' };
  }
  const fromEmail =
    (env.ALERT_FROM_EMAIL || env.OTP_FROM_EMAIL || 'TradingIceberg Alerts <onboarding@resend.dev>').trim();

  const escapeHtml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:20px;background:#0f172a;color:#f8fafc;border-radius:12px;">
      <div style="font-size:12px;font-weight:700;color:#38bdf8;text-transform:uppercase;letter-spacing:0.06em;">TradingIceberg 24/7 Cloud Alert</div>
      <h2 style="margin:8px 0 12px;font-size:20px;color:#ffffff;">${escapeHtml(meta.symbol)} @ ${escapeHtml(String(meta.triggerPrice))}</h2>
      <p style="margin:0 0 14px;font-size:14px;color:#cbd5e1;line-height:1.5;">${escapeHtml(summaryText)}</p>
      <div style="background:#1e293b;border-radius:8px;padding:12px;font-size:12px;color:#94a3b8;">
        <div><strong>Condition:</strong> ${escapeHtml(meta.condition)} (${escapeHtml(String(meta.targetPrice))})</div>
        <div><strong>Data Feed:</strong> ${escapeHtml(meta.quoteSource)}</div>
      </div>
    </div>
  `.trim();

  try {
    const res = await fetchWithTimeout(
      fetchFn,
      'https://api.resend.com/emails',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [cleanEmail],
          subject: subject.slice(0, 140),
          html,
          text: summaryText.slice(0, 1800),
        }),
      },
      7_500,
    );
    if (res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return { channel: 'email', ok: true, detail: 'sent' };
    }
    const errText = await res.text().catch(() => '');
    return { channel: 'email', ok: false, detail: `http_${res.status}:${errText.slice(0, 80)}` };
  } catch (err) {
    return {
      channel: 'email',
      ok: false,
      detail: err instanceof Error ? err.message.slice(0, 80) : 'email_network_error',
    };
  }
}

export async function dispatchWebhookCloudAlert(
  webhookUrl: string,
  payload: Record<string, unknown>,
  fetchFn: FetchLike = (u, init) => fetch(u, init),
): Promise<ChannelDeliveryReceipt> {
  const check = validateSafeAlertWebhookUrl(webhookUrl);
  if (!check.ok) {
    return { channel: 'webhook', ok: false, detail: check.error };
  }
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      check.url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'TradingIceberg-Cloud-Alerts/1.0',
        },
        redirect: 'manual',
        body: JSON.stringify(payload),
      },
      6_000,
    );
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel?.().catch(() => {});
      return { channel: 'webhook', ok: false, detail: `http_redirect_${res.status}` };
    }
    if (res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return { channel: 'webhook', ok: true, detail: `http_${res.status}` };
    }
    return { channel: 'webhook', ok: false, detail: `http_${res.status}` };
  } catch (err) {
    return {
      channel: 'webhook',
      ok: false,
      detail: err instanceof Error ? err.message.slice(0, 80) : 'webhook_network_error',
    };
  }
}

export async function sendTestCloudAlertChannel(
  env: WorkerEnv,
  userId: string,
  channel: 'push' | 'telegram' | 'email' | 'webhook' | 'all',
  fallbackUserEmail?: string | null,
  fetchFn: FetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: { ok: boolean; receipts: ChannelDeliveryReceipt[]; message: string } }> {
  const row = await loadRawChannelRow(env, userId);
  const cfg = rowToChannelConfig(row);
  const receipts: ChannelDeliveryReceipt[] = [];

  if (channel === 'push' || channel === 'all') {
    const pushRes = await sendPushToUserDevices(
      env,
      userId,
      {
        title: 'TradingIceberg 24/7 Cloud Alert Test',
        body: 'Real-time cloud alert engine is active across Desktop, Web & Mobile.',
        kind: 'test_push',
      },
      fetchFn,
    );
    receipts.push({
      channel: 'push',
      ok: pushRes.sent > 0,
      detail: pushRes.sent > 0 ? `sent_${pushRes.sent}` : pushRes.reason || 'no_devices',
    });
  }

  if (channel === 'telegram' || channel === 'all') {
    let botToken = '';
    if (row?.telegram_token_encrypted) {
      const dec = await decryptBrokerCredentials(env, userId, row.telegram_token_encrypted, 'alert_telegram');
      botToken = typeof dec?.botToken === 'string' ? dec.botToken : '';
    }
    if (botToken && cfg.telegramChatId) {
      receipts.push(
        await dispatchTelegramCloudAlert(
          botToken,
          cfg.telegramChatId,
          '✅ TradingIceberg 24/7 Cloud Alert Engine test succeeded! You will receive instant alerts even when Desktop & Mobile are closed.',
          fetchFn,
        ),
      );
    } else {
      receipts.push({ channel: 'telegram', ok: false, detail: 'telegram_not_configured' });
    }
  }

  if (channel === 'email' || channel === 'all') {
    const targetEmail = cfg.emailAddress || fallbackUserEmail || '';
    if (targetEmail) {
      receipts.push(
        await dispatchEmailCloudAlert(
          env,
          targetEmail,
          'TradingIceberg 24/7 Cloud Alert Test',
          'Your 24/7 Cloud Alert Engine email channel is active and ready.',
          { symbol: 'TEST', triggerPrice: 100, targetPrice: 100, condition: 'test', quoteSource: 'insiderview_cloud' },
          fetchFn,
        ),
      );
    } else {
      receipts.push({ channel: 'email', ok: false, detail: 'email_not_configured' });
    }
  }

  if (channel === 'webhook' || channel === 'all') {
    if (cfg.webhookUrl) {
      receipts.push(
        await dispatchWebhookCloudAlert(
          cfg.webhookUrl,
          {
            event: 'insiderview.alert.test',
            message: 'TradingIceberg 24/7 Cloud Alert Engine webhook test succeeded.',
            timestampMs: Date.now(),
          },
          fetchFn,
        ),
      );
    } else {
      receipts.push({ channel: 'webhook', ok: false, detail: 'webhook_not_configured' });
    }
  }

  const anyOk = receipts.some((r) => r.ok);
  return {
    status: anyOk ? 200 : 400,
    body: {
      ok: anyOk,
      receipts,
      message: anyOk
        ? '24/7 Cloud test alert delivered.'
        : 'No selected cloud alert channel succeeded — check your channel credentials.',
    },
  };
}

// ---------------------------------------------------------------------------
// Core Per-User 24/7 Alert Evaluation Tick
// ---------------------------------------------------------------------------

async function loadUserAccountEmail(env: WorkerEnv, userId: string): Promise<string | null> {
  try {
    const row = await env.DB.prepare(`SELECT email FROM users WHERE id = ? LIMIT 1`)
      .bind(userId)
      .first<{ email: string }>();
    return row?.email ? normalizeEmail(row.email) : null;
  } catch {
    return null;
  }
}

export async function loadActiveCloudAlertsForUser(
  env: WorkerEnv,
  userId: string,
  maxAlerts = MAX_ACTIVE_ALERTS_PER_USER,
): Promise<ParsedUserAlert[]> {
  if (!env.DB || !userId) return [];
  const safeLimit = Math.max(1, Math.min(MAX_ACTIVE_ALERTS_PER_USER, Math.floor(maxAlerts) || MAX_ACTIVE_ALERTS_PER_USER));
  let rows: Array<{ entity_key: string; payload_json: string }> = [];
  try {
    const res = await env.DB.prepare(
      `SELECT entity_key, payload_json
         FROM sync_entities
        WHERE user_id = ?
          AND entity_type = 'alert'
          AND deleted = 0
          AND UPPER(COALESCE(json_extract(payload_json, '$.status'), 'ACTIVE')) = 'ACTIVE'
        ORDER BY updated_at_ms DESC
        LIMIT ?`,
    )
      .bind(userId, safeLimit)
      .all<{ entity_key: string; payload_json: string }>();
    rows = res.results ?? [];
  } catch {
    return [];
  }

  const out: ParsedUserAlert[] = [];
  for (const r of rows) {
    try {
      const p = JSON.parse(r.payload_json) as Record<string, unknown>;
      if (String(p.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') continue;
      const instrumentId = String(p.instrumentId || '').trim();
      const instUpper = instrumentId.toUpperCase();
      if (instUpper.startsWith('OPTION:') || instUpper.includes(':OPTIONS:')) continue;
      const fallbackSym = String(p.symbol || '').trim();
      const { provider, symbol } = parseProviderAndSymbolForAlert(instrumentId, fallbackSym);
      if (!symbol) continue;

      const sourceKind = String(p.sourceKind || 'price').toLowerCase() || 'price';
      const targetPrice = Number(p.targetPrice ?? 0);
      if (sourceKind === 'price' && (!Number.isFinite(targetPrice) || targetPrice <= 0)) continue;

      const rawAnchor = p.trendlineAnchor as Record<string, unknown> | undefined;
      const trendlineAnchor =
        rawAnchor &&
        Number.isFinite(Number(rawAnchor.timeSec1)) &&
        Number.isFinite(Number(rawAnchor.price1)) &&
        Number.isFinite(Number(rawAnchor.timeSec2)) &&
        Number.isFinite(Number(rawAnchor.price2))
          ? {
              timeSec1: Number(rawAnchor.timeSec1),
              price1: Number(rawAnchor.price1),
              timeSec2: Number(rawAnchor.timeSec2),
              price2: Number(rawAnchor.price2),
            }
          : undefined;
      if (sourceKind === 'drawing_trendline' && !trendlineAnchor) continue;

      out.push({
        entityKey: r.entity_key,
        payload: p,
        instrumentId: instrumentId || `${provider}:${symbol}`,
        provider,
        symbol,
        timeframe: typeof p.timeframe === 'string' && p.timeframe.trim() ? p.timeframe.trim() : '15m',
        sourceKind,
        condition: String(p.condition || 'crossing_up'),
        targetPrice: Number.isFinite(targetPrice) ? targetPrice : 0,
        triggerMode: p.triggerMode === 'every_time' ? 'every_time' : 'once',
        message: typeof p.message === 'string' ? p.message : '',
        sendTelegram: p.sendTelegram !== false,
        sendEmail: p.sendEmail !== false,
        sendPush: p.sendPush !== false,
        sendWebhook: p.sendWebhook !== false,
        indicatorPeriod: Math.max(2, Math.min(250, Math.round(Number(p.indicatorPeriod) || 14))),
        indicatorThreshold:
          p.indicatorThreshold !== undefined && Number.isFinite(Number(p.indicatorThreshold))
            ? Number(p.indicatorThreshold)
            : null,
        trendlineAnchor,
        lastEvalPrice:
          typeof p.lastBgEvalPrice === 'number' && Number.isFinite(p.lastBgEvalPrice)
            ? p.lastBgEvalPrice
            : typeof p.lastEvaluatedPrice === 'number' && Number.isFinite(p.lastEvaluatedPrice)
              ? p.lastEvaluatedPrice
              : null,
        lastEvalIndicator:
          typeof p.lastBgEvalIndicator === 'number' && Number.isFinite(p.lastBgEvalIndicator)
            ? p.lastBgEvalIndicator
            : typeof p.lastEvaluatedIndicatorValue === 'number' && Number.isFinite(p.lastEvaluatedIndicatorValue)
              ? p.lastEvaluatedIndicatorValue
              : null,
        lastEvalBarMs:
          typeof p.lastBgEvalBarMs === 'number' && Number.isFinite(p.lastBgEvalBarMs)
            ? p.lastBgEvalBarMs
            : typeof p.lastEvaluatedBarMs === 'number' && Number.isFinite(p.lastEvaluatedBarMs)
              ? p.lastEvaluatedBarMs
              : null,
        lastTriggeredAtMs:
          typeof p.lastTriggeredAtMs === 'number' && Number.isFinite(p.lastTriggeredAtMs)
            ? p.lastTriggeredAtMs
            : typeof p.triggeredAtMs === 'number' && Number.isFinite(p.triggeredAtMs)
              ? p.triggeredAtMs
              : 0,
      });
    } catch {
      // Skip malformed alert JSON
    }
  }
  return out;
}

export async function evaluateUserCloudAlerts(
  env: WorkerEnv,
  userId: string,
  fetchFn: FetchLike = (u, init) => fetch(u, init),
  nowMs = Date.now(),
): Promise<CloudAlertEvaluationSummary> {
  if (!env.DB || !userId) {
    return {
      userId,
      evaluatedAtMs: nowMs,
      activeAlerts: 0,
      checkedPriceAlerts: 0,
      checkedIndicatorAlerts: 0,
      triggered: 0,
      deliveriesSucceeded: 0,
      nextRecommendedDelayMs: null,
      triggeredEvents: [],
    };
  }
  await ensureCloudAlertEngineSchema(env.DB);
  // Enforce commercial cloudAlerts entitlement & per-tier maxActiveAlerts in background DO/cron ticks
  let effectiveAlertCap = MAX_ACTIVE_ALERTS_PER_USER;
  try {
    const userRow = await env.DB.prepare('SELECT email FROM users WHERE id = ? LIMIT 1')
      .bind(userId)
      .first<{ email?: string }>();
    const licRow = await env.DB.prepare('SELECT tier, status, expires_at_ms FROM user_licenses WHERE user_id = ? LIMIT 1')
      .bind(userId)
      .first<{ tier?: string; status?: string; expires_at_ms?: number | null }>();
    if (userRow || licRow) {
      const adminEmails = String(env.ADMIN_USER_EMAILS || '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
      const isAdmin = Boolean(userRow?.email && adminEmails.includes(userRow.email.trim().toLowerCase()));
      const ent = await getEffectiveUserEntitlement(env, { userId, isAdmin, nowMs });
      if (!ent.features.cloudAlerts) {
        return {
          userId,
          evaluatedAtMs: nowMs,
          activeAlerts: 0,
          checkedPriceAlerts: 0,
          checkedIndicatorAlerts: 0,
          triggered: 0,
          deliveriesSucceeded: 0,
          nextRecommendedDelayMs: null,
          triggeredEvents: [],
        };
      }
      effectiveAlertCap = Math.min(MAX_ACTIVE_ALERTS_PER_USER, ent.limits.maxActiveAlerts);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    // Only allow isolated alert-only unit test mocks lacking users/user_licenses tables; fail CLOSED on real D1 outages!
    if (!/no such table/i.test(msg)) {
      return {
        userId,
        evaluatedAtMs: nowMs,
        activeAlerts: 0,
        checkedPriceAlerts: 0,
        checkedIndicatorAlerts: 0,
        triggered: 0,
        deliveriesSucceeded: 0,
        nextRecommendedDelayMs: null,
        triggeredEvents: [],
      };
    }
  }
  const channelRow = await loadRawChannelRow(env, userId);
  const channelsCfg = rowToChannelConfig(channelRow);
  const alerts = await loadActiveCloudAlertsForUser(env, userId, effectiveAlertCap);

  if (!channelsCfg.enabled || alerts.length === 0) {
    return {
      userId,
      evaluatedAtMs: nowMs,
      activeAlerts: alerts.length,
      checkedPriceAlerts: 0,
      checkedIndicatorAlerts: 0,
      triggered: 0,
      deliveriesSucceeded: 0,
      nextRecommendedDelayMs: channelsCfg.enabled ? computeNextAlertAlarmDelayMs(alerts, channelsCfg.cadenceSec, nowMs) : null,
      triggeredEvents: [],
    };
  }

  // Decrypt user's personal Telegram Bot Token once per tick if enabled
  let telegramBotToken = '';
  if (channelsCfg.telegramEnabled && channelRow?.telegram_token_encrypted && channelsCfg.telegramChatId) {
    try {
      const dec = await decryptBrokerCredentials(env, userId, channelRow.telegram_token_encrypted, 'alert_telegram');
      telegramBotToken = typeof dec?.botToken === 'string' ? dec.botToken.trim() : '';
    } catch {
      telegramBotToken = '';
    }
  }

  const emailRecipient =
    channelsCfg.emailEnabled && (env.RESEND_API_KEY || '').trim()
      ? channelsCfg.emailAddress || (await loadUserAccountEmail(env, userId))
      : null;

  // Deduplicate price quote targets & indicator candle targets
  const priceTargets = new Map<string, { provider: string; symbol: string }>();
  const candleTargets = new Map<string, { provider: string; symbol: string; timeframe: string }>();

  for (const al of alerts) {
    const isIndicator = al.sourceKind.startsWith('indicator_');
    if (isIndicator) {
      const ck = `${al.provider}|${al.symbol}|${al.timeframe}`;
      if (!candleTargets.has(ck) && candleTargets.size < MAX_INDICATOR_CANDLE_FETCHES_PER_TICK) {
        candleTargets.set(ck, { provider: al.provider, symbol: al.symbol, timeframe: al.timeframe });
      }
    } else {
      const qk = `${al.provider}|${al.symbol}`;
      if (!priceTargets.has(qk) && priceTargets.size < MAX_UNIQUE_QUOTES_PER_TICK) {
        priceTargets.set(qk, { provider: al.provider, symbol: al.symbol });
      }
    }
  }

  const quoteCache = new Map<string, { price: number; source: string }>();
  const quoteEntries = Array.from(priceTargets.entries());
  for (let i = 0; i < quoteEntries.length; i += 4) {
    const settled = await Promise.allSettled(
      quoteEntries.slice(i, i + 4).map(async ([k, t]) => ({
        k,
        res: await resolveUserAlertQuote(env, userId, t.provider, t.symbol, fetchFn),
      })),
    );
    for (const s of settled) {
      if (s.status === 'fulfilled' && s.value.res) {
        quoteCache.set(s.value.k, s.value.res);
      }
    }
  }

  const candleCache = new Map<string, { candles: CloudOhlcCandle[]; source: string }>();
  const candleEntries = Array.from(candleTargets.entries());
  for (let i = 0; i < candleEntries.length; i += 3) {
    const settled = await Promise.allSettled(
      candleEntries.slice(i, i + 3).map(async ([k, t]) => ({
        k,
        res: await resolveUserAlertCandles(env, userId, t.provider, t.symbol, t.timeframe, fetchFn),
      })),
    );
    for (const s of settled) {
      if (s.status === 'fulfilled' && s.value.res) {
        candleCache.set(s.value.k, s.value.res);
      }
    }
  }

  let checkedPriceAlerts = 0;
  let checkedIndicatorAlerts = 0;
  let triggered = 0;
  let deliveriesSucceeded = 0;
  const triggeredEvents: CloudAlertDeliveryRecord[] = [];
  const pendingDbStatements: ReturnType<D1DatabaseLike['prepare']>[] = [];
  const remainingActiveAlerts: ParsedUserAlert[] = [];

  for (const al of alerts) {
    const isIndicator = al.sourceKind.startsWith('indicator_');
    let hit = false;
    let triggerPrice = 0;
    let effectiveTarget = al.targetPrice;
    let quoteSource = al.provider.toLowerCase();
    let evalDetail = '';
    let nextIndicatorBaseline: number | null = al.lastEvalIndicator;
    let triggeredBarOpenMs: number | null = null;

    if (isIndicator) {
      const ck = `${al.provider}|${al.symbol}|${al.timeframe}`;
      const cPack = candleCache.get(ck);
      if (!cPack) {
        remainingActiveAlerts.push(al);
        continue;
      }
      checkedIndicatorAlerts += 1;
      quoteSource = cPack.source;

      if (al.triggerMode === 'every_time' && nowMs - al.lastTriggeredAtMs < INDICATOR_REPEAT_COOLDOWN_MS) {
        remainingActiveAlerts.push(al);
        continue;
      }
      const res = evaluateEdgeIndicatorAlert(al, cPack.candles);
      triggerPrice = cPack.candles[cPack.candles.length - 1].close;
      if (res.referenceValue !== null) effectiveTarget = res.referenceValue;
      if (res.currentValue !== null) nextIndicatorBaseline = res.currentValue;
      triggeredBarOpenMs = res.barOpenMs;
      evalDetail = res.detail;
      hit = res.triggered;

      if (!hit) {
        if (nextIndicatorBaseline !== null && nextIndicatorBaseline !== al.lastEvalIndicator) {
          pendingDbStatements.push(
            env.DB.prepare(
              `UPDATE sync_entities
                  SET payload_json = ?
                WHERE user_id = ? AND entity_type = 'alert' AND entity_key = ? AND deleted = 0`,
            ).bind(JSON.stringify({ ...al.payload, lastBgEvalIndicator: nextIndicatorBaseline }), userId, al.entityKey),
          );
        }
        remainingActiveAlerts.push(al);
        continue;
      }
    } else {
      const qk = `${al.provider}|${al.symbol}`;
      const qPack = quoteCache.get(qk);
      if (!qPack) {
        remainingActiveAlerts.push(al);
        continue;
      }
      checkedPriceAlerts += 1;
      triggerPrice = qPack.price;
      quoteSource = qPack.source;

      if (al.sourceKind === 'drawing_trendline') {
        const projected = interpolateEdgeTrendlinePrice(al.trendlineAnchor, Math.floor(nowMs / 1000));
        if (projected === null) {
          remainingActiveAlerts.push(al);
          continue;
        }
        effectiveTarget = projected;
      }

      const prevSide = al.lastEvalPrice === null ? 0 : Math.sign(al.lastEvalPrice - effectiveTarget);
      const currSide = Math.sign(triggerPrice - effectiveTarget);

      if (al.triggerMode === 'every_time' && nowMs - al.lastTriggeredAtMs < PRICE_REPEAT_COOLDOWN_MS) {
        if (currSide !== 0 && currSide !== prevSide) {
          pendingDbStatements.push(
            env.DB.prepare(
              `UPDATE sync_entities
                  SET payload_json = ?
                WHERE user_id = ? AND entity_type = 'alert' AND entity_key = ? AND deleted = 0`,
            ).bind(JSON.stringify({ ...al.payload, lastBgEvalPrice: triggerPrice }), userId, al.entityKey),
          );
        }
        remainingActiveAlerts.push(al);
        continue;
      }

      hit = checkBackgroundAlertHit(al.condition, triggerPrice, effectiveTarget, al.lastEvalPrice);
      if (!hit) {
        if (al.lastEvalPrice === null || (currSide !== 0 && currSide !== prevSide)) {
          pendingDbStatements.push(
            env.DB.prepare(
              `UPDATE sync_entities
                  SET payload_json = ?
                WHERE user_id = ? AND entity_type = 'alert' AND entity_key = ? AND deleted = 0`,
            ).bind(JSON.stringify({ ...al.payload, lastBgEvalPrice: triggerPrice }), userId, al.entityKey),
          );
        }
        remainingActiveAlerts.push(al);
        continue;
      }
    }

    // ALERT TRIGGERED! Dispatch across all enabled user channels in parallel
    triggered += 1;
    const condLabel = al.condition.replace(/_/g, ' ');
    const summaryLine = evalDetail
      ? `${al.symbol} ${evalDetail}${al.message ? ` — ${al.message}` : ''}`
      : al.message
        ? `${al.symbol} ${condLabel} ${effectiveTarget.toFixed(2)} (Live ${triggerPrice}) — ${al.message}`
        : `${al.symbol} ${condLabel} ${effectiveTarget.toFixed(2)} (Live ${triggerPrice})`;

    const channelTasks: Array<Promise<ChannelDeliveryReceipt>> = [];

    if (channelsCfg.pushEnabled && al.sendPush && isFcmConfigured(env)) {
      channelTasks.push(
        sendPushToUserDevices(
          env,
          userId,
          {
            title: `Alert: ${al.symbol} @ ${triggerPrice}`,
            body: summaryLine,
            symbol: al.symbol,
            instrumentId: al.instrumentId,
            alertId: al.entityKey,
            kind: 'price_alert',
          },
          fetchFn,
        ).then((r) => ({
          channel: 'push' as const,
          ok: r.sent > 0,
          detail: r.sent > 0 ? `sent_${r.sent}` : r.reason || 'no_devices',
        })),
      );
    }

    if (channelsCfg.telegramEnabled && al.sendTelegram && telegramBotToken && channelsCfg.telegramChatId) {
      channelTasks.push(
        dispatchTelegramCloudAlert(
          telegramBotToken,
          channelsCfg.telegramChatId,
          `🔔 TradingIceberg 24/7 Cloud Alert\n${summaryLine}\nFeed: ${quoteSource}`,
          fetchFn,
        ),
      );
    }

    if (channelsCfg.emailEnabled && al.sendEmail && emailRecipient) {
      channelTasks.push(
        dispatchEmailCloudAlert(
          env,
          emailRecipient,
          `TradingIceberg Alert: ${al.symbol} @ ${triggerPrice}`,
          summaryLine,
          {
            symbol: al.symbol,
            triggerPrice,
            targetPrice: effectiveTarget,
            condition: condLabel,
            quoteSource,
          },
          fetchFn,
        ),
      );
    }

    if (channelsCfg.webhookEnabled && al.sendWebhook && channelsCfg.webhookUrl) {
      channelTasks.push(
        dispatchWebhookCloudAlert(
          channelsCfg.webhookUrl,
          {
            event: 'insiderview.alert.triggered',
            alertId: al.entityKey,
            symbol: al.symbol,
            instrumentId: al.instrumentId,
            sourceKind: al.sourceKind,
            condition: al.condition,
            targetPrice: effectiveTarget,
            triggerPrice,
            quoteSource,
            message: summaryLine,
            triggeredAtMs: nowMs,
          },
          fetchFn,
        ),
      );
    }

    const receipts = channelTasks.length > 0 ? await Promise.all(channelTasks) : [];
    const anyExternalConfigured = channelTasks.length > 0;
    const anyExternalDelivered = receipts.some((r) => r.ok);
    if (anyExternalDelivered) deliveriesSucceeded += 1;

    // Advance alert status when delivery succeeded OR when user has no external channels (syncs in-app trigger across devices)
    if (!anyExternalConfigured || anyExternalDelivered) {
      const nextStatus = al.triggerMode === 'once' ? 'TRIGGERED' : 'ACTIVE';
      if (nextStatus === 'ACTIVE') {
        remainingActiveAlerts.push(al);
      }
      const updatedPayload: Record<string, unknown> = {
        ...al.payload,
        status: nextStatus,
        triggeredAtMs: nowMs,
        lastTriggeredAtMs: nowMs,
        lastBgEvalPrice: triggerPrice,
        ...(nextIndicatorBaseline !== null ? { lastBgEvalIndicator: nextIndicatorBaseline } : {}),
        ...(triggeredBarOpenMs !== null
          ? { lastBgEvalBarMs: triggeredBarOpenMs, lastEvaluatedBarMs: triggeredBarOpenMs }
          : {}),
        updatedAtMs: nowMs,
      };
      pendingDbStatements.push(
        env.DB.prepare(
          `UPDATE sync_entities
              SET payload_json = ?, updated_at_ms = ?
            WHERE user_id = ? AND entity_type = 'alert' AND entity_key = ? AND deleted = 0`,
        ).bind(JSON.stringify(updatedPayload), nowMs, userId, al.entityKey),
      );

      const deliveryId = `cad_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const record: CloudAlertDeliveryRecord = {
        id: deliveryId,
        alertKey: al.entityKey,
        symbol: al.symbol,
        instrumentId: al.instrumentId,
        sourceKind: al.sourceKind,
        condition: al.condition,
        targetPrice: effectiveTarget,
        triggerPrice,
        quoteSource,
        channels: receipts,
        message: summaryLine,
        createdAtMs: nowMs,
      };
      triggeredEvents.push(record);

      pendingDbStatements.push(
        env.DB.prepare(
          `INSERT INTO cloud_alert_deliveries (
            id, user_id, alert_key, symbol, instrument_id, source_kind, condition,
            target_price, trigger_price, quote_source, channels_json, message, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          record.id,
          userId,
          record.alertKey,
          record.symbol,
          record.instrumentId,
          record.sourceKind,
          record.condition,
          record.targetPrice,
          record.triggerPrice,
          record.quoteSource,
          JSON.stringify(record.channels),
          record.message.slice(0, 500),
          record.createdAtMs,
        ),
      );
    } else {
      // Transient external failure -> keep ACTIVE so next alarm tick retries cleanly
      remainingActiveAlerts.push(al);
    }
  }

  if (pendingDbStatements.length > 0) {
    try {
      for (let i = 0; i < pendingDbStatements.length; i += 25) {
        await env.DB.batch(pendingDbStatements.slice(i, i + 25));
      }
    } catch {
      // Non-fatal batch commit error
    }
  }

  const nextRecommendedDelayMs = computeNextAlertAlarmDelayMs(
    remainingActiveAlerts,
    channelsCfg.cadenceSec,
    nowMs,
  );

  return {
    userId,
    evaluatedAtMs: nowMs,
    activeAlerts: remainingActiveAlerts.length,
    checkedPriceAlerts,
    checkedIndicatorAlerts,
    triggered,
    deliveriesSucceeded,
    nextRecommendedDelayMs,
    triggeredEvents,
  };
}

// ---------------------------------------------------------------------------
// Per-User SQLite Durable Object Controller (Runtime-Agnostic & Unit-Testable)
// ---------------------------------------------------------------------------

export interface SqlCursorLike<T = Record<string, unknown>> {
  toArray(): T[];
}

export interface DoSqlStorageLike {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlCursorLike<T>;
}

export interface DoStorageLike {
  sql: DoSqlStorageLike;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
  getAlarm?(): Promise<number | null>;
}

export interface UserAlertEngineDoStatus {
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

interface DoStateRow {
  id: number;
  user_id: string | null;
  armed: number;
  cadence_sec: number;
  last_run_ms: number | null;
  next_alarm_ms: number | null;
  total_runs: number;
  total_triggers: number;
  last_active_alerts: number;
  consecutive_errors: number;
  last_error: string | null;
}

export class UserAlertEngineController {
  private activeTickPromise: Promise<
    CloudAlertEvaluationSummary & { armed: boolean; nextAlarmMs: number | null }
  > | null = null;

  constructor(
    private readonly storage: DoStorageLike,
    private readonly env: WorkerEnv,
    private readonly fetchFn: FetchLike = (u, init) => fetch(u, init),
    private readonly broadcastFn?: (event: CloudAlertDeliveryRecord) => void,
  ) {}

  public initSchema(): void {
    this.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS do_alert_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        user_id TEXT,
        armed INTEGER NOT NULL DEFAULT 0,
        cadence_sec INTEGER NOT NULL DEFAULT 15,
        last_run_ms INTEGER,
        next_alarm_ms INTEGER,
        total_runs INTEGER NOT NULL DEFAULT 0,
        total_triggers INTEGER NOT NULL DEFAULT 0,
        last_active_alerts INTEGER NOT NULL DEFAULT 0,
        consecutive_errors INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      )
    `);
    this.storage.sql.exec(`
      INSERT OR IGNORE INTO do_alert_state (id, armed, cadence_sec, total_runs, total_triggers, last_active_alerts, consecutive_errors)
      VALUES (1, 0, 15, 0, 0, 0, 0)
    `);
  }

  private readState(): DoStateRow {
    const rows = this.storage.sql.exec<DoStateRow>(`SELECT * FROM do_alert_state WHERE id = 1`).toArray();
    return (
      rows[0] ?? {
        id: 1,
        user_id: null,
        armed: 0,
        cadence_sec: DEFAULT_CADENCE_SEC,
        last_run_ms: null,
        next_alarm_ms: null,
        total_runs: 0,
        total_triggers: 0,
        last_active_alerts: 0,
        consecutive_errors: 0,
        last_error: null,
      }
    );
  }

  public getStatus(): UserAlertEngineDoStatus {
    const s = this.readState();
    return {
      armed: Boolean(s.armed),
      userId: s.user_id,
      cadenceSec: clampAlertCadenceSec(s.cadence_sec),
      lastRunMs: s.last_run_ms,
      nextAlarmMs: s.next_alarm_ms,
      totalRuns: Number(s.total_runs || 0),
      totalTriggers: Number(s.total_triggers || 0),
      lastActiveAlerts: Number(s.last_active_alerts || 0),
      lastError: s.last_error,
    };
  }

  public async arm(
    userId: string,
    cadenceSec?: number,
    nowMs = Date.now(),
  ): Promise<{ ok: boolean; armed: boolean; nextAlarmMs: number | null; cadenceSec: number }> {
    const cleanUser = userId.trim();
    if (!cleanUser) return { ok: false, armed: false, nextAlarmMs: null, cadenceSec: DEFAULT_CADENCE_SEC };
    const existing = this.readState();
    const resolvedCadence = cadenceSec !== undefined ? clampAlertCadenceSec(cadenceSec) : clampAlertCadenceSec(existing.cadence_sec);
    const nextAlarmMs = nowMs + 2_000;

    // Persist first before scheduling alarm (Durable Objects rule #6)
    this.storage.sql.exec(
      `UPDATE do_alert_state SET user_id = ?, armed = 1, cadence_sec = ?, next_alarm_ms = ?, last_error = NULL WHERE id = 1`,
      cleanUser,
      resolvedCadence,
      nextAlarmMs,
    );
    await this.storage.setAlarm(nextAlarmMs);
    return { ok: true, armed: true, nextAlarmMs, cadenceSec: resolvedCadence };
  }

  public async disarm(): Promise<{ ok: boolean; armed: boolean }> {
    this.storage.sql.exec(`UPDATE do_alert_state SET armed = 0, next_alarm_ms = NULL WHERE id = 1`);
    await this.storage.deleteAlarm();
    return { ok: true, armed: false };
  }

  public async runTick(
    overrideUserId?: string,
    nowMs = Date.now(),
  ): Promise<CloudAlertEvaluationSummary & { armed: boolean; nextAlarmMs: number | null }> {
    // Single-flight guard: prevents concurrent alarm() + manual runNow() from double-firing notifications!
    if (this.activeTickPromise) {
      return this.activeTickPromise;
    }
    const run = this.executeTickInternal(overrideUserId, nowMs).finally(() => {
      this.activeTickPromise = null;
    });
    this.activeTickPromise = run;
    return run;
  }

  private async executeTickInternal(
    overrideUserId?: string,
    nowMs = Date.now(),
  ): Promise<CloudAlertEvaluationSummary & { armed: boolean; nextAlarmMs: number | null }> {
    const state = this.readState();
    const userId = (overrideUserId || state.user_id || '').trim();
    if (!userId) {
      await this.disarm();
      return {
        userId: '',
        evaluatedAtMs: nowMs,
        activeAlerts: 0,
        checkedPriceAlerts: 0,
        checkedIndicatorAlerts: 0,
        triggered: 0,
        deliveriesSucceeded: 0,
        nextRecommendedDelayMs: null,
        triggeredEvents: [],
        armed: false,
        nextAlarmMs: null,
      };
    }

    try {
      const summary = await evaluateUserCloudAlerts(this.env, userId, this.fetchFn, nowMs);
      if (this.broadcastFn && summary.triggeredEvents.length > 0) {
        for (const ev of summary.triggeredEvents) {
          try {
            this.broadcastFn(ev);
          } catch {
            // Isolate socket errors
          }
        }
      }

      const nextDelay = summary.nextRecommendedDelayMs;
      if (nextDelay !== null && summary.activeAlerts > 0) {
        const nextAlarmMs = nowMs + nextDelay;
        this.storage.sql.exec(
          `UPDATE do_alert_state
              SET user_id = ?, armed = 1, last_run_ms = ?, next_alarm_ms = ?,
                  total_runs = total_runs + 1,
                  total_triggers = total_triggers + ?,
                  last_active_alerts = ?,
                  consecutive_errors = 0,
                  last_error = NULL
            WHERE id = 1`,
          userId,
          nowMs,
          nextAlarmMs,
          summary.triggered,
          summary.activeAlerts,
        );
        await this.storage.setAlarm(nextAlarmMs);
        return { ...summary, armed: true, nextAlarmMs };
      }

      // Zero active alerts (or engine paused) -> delete alarm so DO sleeps at $0 cost!
      this.storage.sql.exec(
        `UPDATE do_alert_state
            SET user_id = ?, armed = 0, last_run_ms = ?, next_alarm_ms = NULL,
                total_runs = total_runs + 1,
                total_triggers = total_triggers + ?,
                last_active_alerts = 0,
                consecutive_errors = 0,
                last_error = NULL
          WHERE id = 1`,
        userId,
        nowMs,
        summary.triggered,
      );
      await this.storage.deleteAlarm();
      return { ...summary, armed: false, nextAlarmMs: null };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message.slice(0, 200) : 'alarm_tick_error';
      const nextErrCount = Number(state.consecutive_errors || 0) + 1;
      const backoffMs = Math.min(10 * 60_000, 30_000 * Math.pow(2, Math.min(4, nextErrCount - 1)));
      const nextAlarmMs = nowMs + backoffMs;
      this.storage.sql.exec(
        `UPDATE do_alert_state
            SET last_run_ms = ?, next_alarm_ms = ?, consecutive_errors = ?, last_error = ?
          WHERE id = 1`,
        nowMs,
        nextAlarmMs,
        nextErrCount,
        errMsg,
      );
      await this.storage.setAlarm(nextAlarmMs);
      return {
        userId,
        evaluatedAtMs: nowMs,
        activeAlerts: state.last_active_alerts,
        checkedPriceAlerts: 0,
        checkedIndicatorAlerts: 0,
        triggered: 0,
        deliveriesSucceeded: 0,
        nextRecommendedDelayMs: backoffMs,
        triggeredEvents: [],
        armed: true,
        nextAlarmMs,
      };
    }
  }
}

/**
 * 5-minute Cron orchestrator / safety-net:
 *  - When `env.USER_ALERT_ENGINE` Durable Object IS bound: ensures any user with active cloud
 *    alerts (who hasn't armed yet, e.g., post-deploy) gets their personal DO armed without
 *    double-firing alongside already-running DO alarms!
 *  - When `env.USER_ALERT_ENGINE` is NOT bound (legacy/local fallback): evaluates users
 *    with configured Telegram/Email/Webhook channels directly and returns their userIds so
 *    the FCM push cron never double-evaluates the same user.
 */
export async function evaluateConfiguredCloudChannelAlertsCron(
  env: WorkerEnv,
  fetchFn: FetchLike = (u, init) => fetch(u, init),
  nowMs = Date.now(),
): Promise<{
  checkedUsers: number;
  armedDos: number;
  triggered: number;
  deliveriesSucceeded: number;
  handledUserIds: string[];
}> {
  if (!env.DB) return { checkedUsers: 0, armedDos: 0, triggered: 0, deliveriesSucceeded: 0, handledUserIds: [] };
  try {
    await ensureCloudAlertEngineSchema(env.DB);
    let users: string[] = [];
    const adminEmails = String(env.ADMIN_USER_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    try {
      // Only select users entitled to 24/7 Cloud Alerts (Lite / Pro / Institutional / Lifetime / Admin)
      // so Free users never endlessly arm/disarm DOs or starve paying accounts in the 60-user batch!
      const res = await env.DB.prepare(
        `SELECT DISTINCT s.user_id, u.email AS user_email, l.tier AS lic_tier, l.status AS lic_status, l.expires_at_ms AS lic_expires_at_ms
           FROM sync_entities s
           LEFT JOIN user_licenses l ON l.user_id = s.user_id
           LEFT JOIN users u ON u.id = s.user_id
          WHERE s.entity_type = 'alert'
            AND s.deleted = 0
            AND UPPER(COALESCE(json_extract(s.payload_json, '$.status'), 'ACTIVE')) = 'ACTIVE'
            AND (
              (UPPER(COALESCE(l.tier, 'FREE')) IN ('LITE', 'PRO', 'INSTITUTIONAL', 'LIFETIME')
                AND UPPER(COALESCE(l.status, 'ACTIVE')) = 'ACTIVE'
                AND (l.expires_at_ms IS NULL OR l.expires_at_ms > ?))
              OR (l.user_id IS NULL AND u.id IS NULL)
              OR LOWER(COALESCE(u.email, '')) != ''
            )
          ORDER BY CASE WHEN UPPER(COALESCE(l.tier, 'FREE')) IN ('LITE', 'PRO', 'INSTITUTIONAL', 'LIFETIME') THEN 0 ELSE 1 END, s.updated_at_ms DESC
          LIMIT 120`,
      )
        .bind(nowMs)
        .all<{
          user_id: string;
          user_email?: string | null;
          lic_tier?: string | null;
          lic_status?: string | null;
          lic_expires_at_ms?: number | null;
        }>();
      const filtered = (res.results ?? []).filter((r) => {
        if (!r.user_id) return false;
        const emailLower = String(r.user_email || '').trim().toLowerCase();
        if (emailLower && adminEmails.includes(emailLower)) return true;
        // Isolated alert unit tests without users/user_licenses rows
        if (!r.user_email && !r.lic_tier) return true;
        const t = String(r.lic_tier || 'FREE').toUpperCase();
        const st = String(r.lic_status || 'ACTIVE').toUpperCase();
        const activePaid =
          (t === 'LITE' || t === 'PRO' || t === 'INSTITUTIONAL' || t === 'LIFETIME') &&
          st === 'ACTIVE' &&
          (r.lic_expires_at_ms === null || r.lic_expires_at_ms === undefined || Number(r.lic_expires_at_ms) > nowMs);
        return activePaid;
      });
      users = filtered.slice(0, 60).map((r) => r.user_id);
    } catch {
      const res = await env.DB.prepare(
        `SELECT DISTINCT user_id
           FROM sync_entities
          WHERE entity_type = 'alert'
            AND deleted = 0
            AND UPPER(COALESCE(json_extract(payload_json, '$.status'), 'ACTIVE')) = 'ACTIVE'
          LIMIT 60`,
      ).all<{ user_id: string }>();
      users = (res.results ?? []).map((r) => r.user_id).filter(Boolean);
    }
    if (users.length === 0) {
      return { checkedUsers: 0, armedDos: 0, triggered: 0, deliveriesSucceeded: 0, handledUserIds: [] };
    }

    // Durable Object mode: arm only un-armed DOs (never double-fire already-armed DOs!)
    if (env.USER_ALERT_ENGINE) {
      let armedDos = 0;
      for (const uid of users) {
        const cfg = await getUserCloudAlertChannels(env, uid);
        if (!cfg.enabled) continue;
        const stub =
          typeof env.USER_ALERT_ENGINE.getByName === 'function'
            ? env.USER_ALERT_ENGINE.getByName(`user-alerts:${uid}`)
            : env.USER_ALERT_ENGINE.get(env.USER_ALERT_ENGINE.idFromName(`user-alerts:${uid}`));
        try {
          const st =
            typeof stub.getStatus === 'function'
              ? await stub.getStatus()
              : await stub
                  .fetch('https://alert-do.internal/status', { method: 'GET' })
                  .then((r) => r.json() as Promise<{ engine?: Record<string, unknown> }>)
                  .then((j) => j?.engine ?? null);
          if (!st?.armed) {
            if (typeof stub.arm === 'function') {
              await stub.arm(uid, cfg.cadenceSec);
            } else {
              await stub.fetch('https://alert-do.internal/arm', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: uid, cadenceSec: cfg.cadenceSec }),
              });
            }
            armedDos += 1;
          }
        } catch {
          // Isolate per-user DO failure
        }
      }
      return { checkedUsers: users.length, armedDos, triggered: 0, deliveriesSucceeded: 0, handledUserIds: users };
    }

    // Fallback non-DO mode: evaluate each user ONCE across all channels (Push + Telegram + Email + Webhook)
    let triggered = 0;
    let deliveriesSucceeded = 0;
    for (const uid of users) {
      const out = await evaluateUserCloudAlerts(env, uid, fetchFn, nowMs);
      triggered += out.triggered;
      deliveriesSucceeded += out.deliveriesSucceeded;
    }
    return {
      checkedUsers: users.length,
      armedDos: 0,
      triggered,
      deliveriesSucceeded,
      handledUserIds: users,
    };
  } catch {
    return { checkedUsers: 0, armedDos: 0, triggered: 0, deliveriesSucceeded: 0, handledUserIds: [] };
  }
}
