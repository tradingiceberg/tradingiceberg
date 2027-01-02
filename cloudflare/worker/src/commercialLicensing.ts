/**
 * Bookmap-Style Commercial Hybrid Licensing Engine (Cloudflare Worker + D1, Deep-Audited).
 *
 * Hardening Guarantees:
 *  1. Account-bound entitlements (`FREE` | `PRO` | `INSTITUTIONAL` | `LIFETIME`) in D1 (`user_licenses`).
 *  2. Cryptographically random, SHA-256-hashed single-use redeemable keys (`INSV-PRO-XXXX-XXXX-XXXX`)
 *     with atomic claim guards, rollback on write failure, stacking preservation, and higher-tier protection.
 *  3. Concurrent device seat leasing (`license_device_leases`) with 14-day idle TTL, non-resurrecting
 *     heartbeats, post-downgrade overflow enforcement, transactional oldest-seat takeover, and logout cleanup.
 *  4. Tamper-evident HMAC-SHA256 signed 72-hour offline grace leases minted ONLY for bound, active devices
 *     (never for `did: 'unbound'` or excess seats) with `VAULT_MASTER_KEY_PREV` rotation support.
 *  5. Strict fail-closed Admin Key Studio & Direct Entitlement Grant (`ADMIN_USER_EMAILS`), accurate SQL
 *     status summaries, offset pagination, safe `last_key_id` revocation scoping, and cron table pruning.
 */

import { isValidEmail, normalizeEmail, sha256Hex } from './auth';
import type { WorkerEnv } from './types';

export type LicenseTier = 'FREE' | 'LITE' | 'PRO' | 'INSTITUTIONAL' | 'LIFETIME';
export type LicenseStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'SUSPENDED';

export type LicenseFeatureId =
  | 'footprint'
  | 'footprintAllMarkets'
  | 'volumeProfile'
  | 'deltaProfile'
  | 'marketProfile'
  | 'orderflowZones'
  | 'liquidityRadar'
  | 'orderflowMarkers'
  | 'bigTradeBubbles'
  | 'bidAskDom'
  | 'imbalanceLevels'
  | 'heavyAbsorption'
  | 'volumeCandles'
  | 'renkoChart'
  | 'atrIndicator'
  | 'customIntervalsHrDayMonth'
  | 'customIntervalsMinute'
  | 'secondsTickCharts'
  | 'insiderPulse'
  | 'barReplay'
  | 'multiChart'
  | 'optionChainPro'
  | 'cloudAlerts'
  | 'pythonStudio'
  | 'prioritySupport'
  | 'noAds';

export interface LicenseLimits {
  maxDevices: number;
  maxMultiChartPanes: number;
  maxActiveIndicators: number;
  maxActiveAlerts: number;
  maxBrokers: number;
  maxHistoricBars: number;
  maxWatchlistSymbols: number;
  monthlyAiScans: number;
}

export type LicenseFeatureMap = Record<LicenseFeatureId, boolean>;

export interface LicenseDeviceLeaseDto {
  deviceId: string;
  platform: string;
  deviceLabel: string;
  appVersion: string;
  firstSeenAtMs: number;
  lastHeartbeatAtMs: number;
  isCurrentDevice: boolean;
}

export interface SignedLicenseLeasePayload {
  v: 1;
  uid: string;
  did: string;
  tier: LicenseTier;
  status: LicenseStatus;
  maxDevices: number;
  expiresAtMs: number | null;
  issuedAtMs: number;
  leaseExpiresAtMs: number;
  isAdmin: boolean;
}

export interface UserLicenseSnapshotDto {
  ok: true;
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
  currentDeviceId: string | null;
  currentDeviceBound: boolean;
  seatLimitExceeded: boolean;
  devices: LicenseDeviceLeaseDto[];
  signedLease: string | null;
  leaseExpiresAtMs: number | null;
  serverTimeMs: number;
}

export interface EffectiveUserEntitlement {
  tier: LicenseTier;
  effectiveTier: LicenseTier;
  status: LicenseStatus;
  isAdmin: boolean;
  features: LicenseFeatureMap;
  limits: LicenseLimits;
  expiresAtMs: number | null;
}

export interface AdminLicenseKeyItem {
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

export const OFFLINE_LEASE_TTL_MS = 72 * 3_600_000; // 72-hour Bookmap-style offline grace window
export const DEVICE_LEASE_IDLE_TTL_MS = 14 * 86_400_000; // 14-day idle seat expiry (> 72h grace)
const REVOKED_LEASE_RETENTION_MS = 30 * 86_400_000;
const AUDIT_RETENTION_MS = 180 * 86_400_000;
const DAY_MS = 86_400_000;
const KEY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32 chars (omits 0/O/1/I)
const TIER_RANK: Record<LicenseTier, number> = {
  FREE: 0,
  LITE: 1,
  PRO: 2,
  INSTITUTIONAL: 3,
  LIFETIME: 4,
};

const TIER_CODE_MAP: Record<Exclude<LicenseTier, 'FREE'>, string> = {
  LITE: 'LITE',
  PRO: 'PRO',
  INSTITUTIONAL: 'INST',
  LIFETIME: 'LIFE',
};

const ALLOWED_KEY_STATUS_FILTERS = new Set(['ALL', 'UNUSED', 'REDEEMED', 'REVOKED', 'EXPIRED']);
const initializedLicenseDbs = new WeakSet<object>();

export function parseStrictLicenseTier(raw: unknown): LicenseTier | null {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'FREE') return 'FREE';
  if (up === 'LITE') return 'LITE';
  if (up === 'PRO') return 'PRO';
  if (up === 'INSTITUTIONAL' || up === 'INST') return 'INSTITUTIONAL';
  if (up === 'LIFETIME' || up === 'LIFE') return 'LIFETIME';
  return null;
}

export function isLicensePermissiveMode(env: WorkerEnv): boolean {
  return String(env.LICENSE_ENFORCEMENT_MODE || '').trim().toLowerCase() === 'permissive';
}

export function normalizeLicenseTier(raw: unknown): LicenseTier {
  return parseStrictLicenseTier(raw) ?? 'FREE';
}

export function getTierLimits(tier: LicenseTier, maxDevicesOverride?: number | null): LicenseLimits {
  const base: Record<LicenseTier, LicenseLimits> = {
    FREE: {
      maxDevices: 3,
      maxMultiChartPanes: 1,
      maxActiveIndicators: 2,
      maxActiveAlerts: 3,
      maxBrokers: 16,
      maxHistoricBars: 3_000,
      maxWatchlistSymbols: 10,
      monthlyAiScans: 10,
    },
    LITE: {
      maxDevices: 3,
      maxMultiChartPanes: 3,
      maxActiveIndicators: 5,
      maxActiveAlerts: 20,
      maxBrokers: 16,
      maxHistoricBars: 10_000,
      maxWatchlistSymbols: 25,
      monthlyAiScans: 100,
    },
    PRO: {
      maxDevices: 3,
      maxMultiChartPanes: 6,
      maxActiveIndicators: 10,
      maxActiveAlerts: 50,
      maxBrokers: 16,
      maxHistoricBars: 20_000,
      maxWatchlistSymbols: 50,
      monthlyAiScans: 200,
    },
    INSTITUTIONAL: {
      maxDevices: 3,
      maxMultiChartPanes: 8,
      maxActiveIndicators: 50,
      maxActiveAlerts: 100,
      maxBrokers: 16,
      maxHistoricBars: 20_000,
      maxWatchlistSymbols: 50,
      monthlyAiScans: 200,
    },
    LIFETIME: {
      maxDevices: 3,
      maxMultiChartPanes: 8,
      maxActiveIndicators: 50,
      maxActiveAlerts: 100,
      maxBrokers: 16,
      maxHistoricBars: 20_000,
      maxWatchlistSymbols: 50,
      monthlyAiScans: 200,
    },
  };
  const resolved = { ...base[tier] };
  if (typeof maxDevicesOverride === 'number' && Number.isFinite(maxDevicesOverride) && maxDevicesOverride >= 1) {
    resolved.maxDevices = Math.min(25, Math.floor(maxDevicesOverride));
  }
  return resolved;
}

export function getTierFeatureMap(tier: LicenseTier): LicenseFeatureMap {
  if (tier === 'PRO' || tier === 'INSTITUTIONAL' || tier === 'LIFETIME') {
    return {
      footprint: true,
      footprintAllMarkets: true,
      volumeProfile: true,
      deltaProfile: true,
      marketProfile: true,
      orderflowZones: true,
      liquidityRadar: true,
      orderflowMarkers: true,
      bigTradeBubbles: true,
      bidAskDom: true,
      imbalanceLevels: true,
      heavyAbsorption: true,
      volumeCandles: true,
      renkoChart: true,
      atrIndicator: true,
      customIntervalsHrDayMonth: true,
      customIntervalsMinute: true,
      secondsTickCharts: true,
      insiderPulse: true,
      barReplay: true,
      multiChart: true,
      optionChainPro: true,
      cloudAlerts: true,
      pythonStudio: true,
      prioritySupport: true,
      noAds: true,
    };
  }
  if (tier === 'LITE') {
    return {
      footprint: true, // Indian Market (NSE/BSE/MCX) Footprint included in Lite
      footprintAllMarkets: false,
      volumeProfile: true,
      deltaProfile: false,
      marketProfile: true,
      orderflowZones: true,
      liquidityRadar: false,
      orderflowMarkers: false,
      bigTradeBubbles: false,
      bidAskDom: false,
      imbalanceLevels: false,
      heavyAbsorption: false,
      volumeCandles: false,
      renkoChart: false,
      atrIndicator: false,
      customIntervalsHrDayMonth: true,
      customIntervalsMinute: false,
      secondsTickCharts: false,
      insiderPulse: false,
      barReplay: true,
      multiChart: true,
      optionChainPro: true,
      cloudAlerts: true,
      pythonStudio: false,
      prioritySupport: false,
      noAds: true,
    };
  }
  return {
    footprint: false,
    footprintAllMarkets: false,
    volumeProfile: false,
    deltaProfile: false,
    marketProfile: false,
    orderflowZones: false,
    liquidityRadar: false,
    orderflowMarkers: false,
    bigTradeBubbles: false,
    bidAskDom: false,
    imbalanceLevels: false,
    heavyAbsorption: false,
    volumeCandles: false,
    renkoChart: false,
    atrIndicator: false,
    customIntervalsHrDayMonth: false,
    customIntervalsMinute: false,
    secondsTickCharts: false,
    insiderPulse: false,
    barReplay: false,
    multiChart: false,
    optionChainPro: true,
    cloudAlerts: false,
    pythonStudio: false,
    prioritySupport: false,
    noAds: false,
  };
}

export function normalizeLicenseKeyInput(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/_/g, '-');
}

export function isValidLicenseKeyFormat(normalizedKey: string): boolean {
  return /^(?:TIBG|INSV)-(?:LITE|PRO|INST|LIFE)-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(
    normalizedKey,
  );
}

export function maskLicenseKey(normalizedKey: string): string {
  const parts = normalizedKey.split('-');
  if (parts.length !== 5) return 'TIBG-****';
  return `${parts[0]}-${parts[1]}-${parts[2]}-****-${parts[4]}`;
}

export function generateCryptographicLicenseKey(tier: Exclude<LicenseTier, 'FREE'>): string {
  const tierCode = TIER_CODE_MAP[tier];
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let chars = '';
  for (let i = 0; i < bytes.length; i += 1) {
    chars += KEY_ALPHABET[bytes[i] % KEY_ALPHABET.length];
  }
  return `TIBG-${tierCode}-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function importHmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

async function signHmacBase64Url(message: string, secret: string): Promise<string> {
  const key = await importHmacKey(secret, 'sign');
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
  return toBase64Url(sig);
}

async function verifyHmacBase64Url(message: string, sigB64: string, secret: string): Promise<boolean> {
  try {
    const key = await importHmacKey(secret, 'verify');
    const sigBytes = fromBase64Url(sigB64);
    const sigCopy = new Uint8Array(sigBytes.byteLength);
    sigCopy.set(sigBytes);
    return await crypto.subtle.verify('HMAC', key, sigCopy, new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

function getLicenseSigningSecret(env: WorkerEnv): string {
  const vmk = (env.VAULT_MASTER_KEY || '').trim();
  if (vmk.length >= 16) return `insiderview-license-v1:${vmk}`;
  const jwt = (env.JWT_SECRET || '').trim();
  if (jwt.length >= 16) return `insiderview-license-v1:${jwt}`;
  console.error(JSON.stringify({ event: 'license_signing_secret_missing' }));
  return '';
}

function getLicenseVerificationSecrets(env: WorkerEnv): string[] {
  const out: string[] = [];
  const pushUnique = (raw?: string) => {
    const clean = (raw || '').trim();
    if (clean.length < 16) return;
    const derived = `insiderview-license-v1:${clean}`;
    if (!out.includes(derived)) out.push(derived);
  };
  pushUnique(env.VAULT_MASTER_KEY);
  pushUnique(env.VAULT_MASTER_KEY_PREV);
  pushUnique(env.JWT_SECRET);
  return out;
}

export async function signLicenseLeaseToken(
  payload: SignedLicenseLeasePayload,
  env: WorkerEnv,
): Promise<string | null> {
  const secret = getLicenseSigningSecret(env);
  if (!secret) return null;
  const bodyB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sigB64 = await signHmacBase64Url(bodyB64, secret);
  return `${bodyB64}.${sigB64}`;
}

export async function verifyLicenseLeaseToken(
  token: string,
  env: WorkerEnv,
  nowMs = Date.now(),
): Promise<SignedLicenseLeasePayload | null> {
  const secrets = getLicenseVerificationSecrets(env);
  if (secrets.length === 0 || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [bodyB64, sigB64] = parts;
  if (!bodyB64 || !sigB64) return null;

  let verified = false;
  for (const secret of secrets) {
    if (await verifyHmacBase64Url(bodyB64, sigB64, secret)) {
      verified = true;
      break;
    }
  }
  if (!verified) return null;

  try {
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(bodyB64))) as SignedLicenseLeasePayload;
    if (
      !decoded ||
      decoded.v !== 1 ||
      !decoded.uid ||
      !decoded.did ||
      decoded.did === 'unbound' ||
      decoded.status !== 'ACTIVE' ||
      typeof decoded.leaseExpiresAtMs !== 'number'
    ) {
      return null;
    }
    if (decoded.leaseExpiresAtMs <= nowMs) return null;
    if (decoded.expiresAtMs !== null && decoded.expiresAtMs <= nowMs) return null;
    return decoded;
  } catch {
    return null;
  }
}

export async function ensureLicenseSchema(env: WorkerEnv): Promise<void> {
  if (!env.DB || typeof env.DB !== 'object') return;
  if (initializedLicenseDbs.has(env.DB as unknown as object)) return;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS user_licenses (
        user_id TEXT PRIMARY KEY,
        tier TEXT NOT NULL DEFAULT 'FREE',
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        source TEXT NOT NULL DEFAULT 'DEFAULT',
        max_devices INTEGER NOT NULL DEFAULT 3,
        started_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER,
        last_key_id TEXT,
        notes TEXT,
        updated_at_ms INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS license_keys (
        id TEXT PRIMARY KEY,
        key_hash TEXT UNIQUE NOT NULL,
        key_prefix TEXT NOT NULL,
        tier TEXT NOT NULL,
        duration_days INTEGER,
        max_devices INTEGER,
        status TEXT NOT NULL DEFAULT 'UNUSED',
        batch_label TEXT NOT NULL DEFAULT '',
        issued_by_user_id TEXT,
        issued_by_email TEXT,
        redeemed_by_user_id TEXT,
        redeemed_by_email TEXT,
        redeemed_at_ms INTEGER,
        valid_until_ms INTEGER,
        revoked_at_ms INTEGER,
        revoke_reason TEXT,
        created_at_ms INTEGER NOT NULL
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS license_device_leases (
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'unknown',
        device_label TEXT NOT NULL DEFAULT '',
        app_version TEXT NOT NULL DEFAULT '',
        first_seen_at_ms INTEGER NOT NULL,
        last_heartbeat_at_ms INTEGER NOT NULL,
        revoked_at_ms INTEGER,
        PRIMARY KEY (user_id, device_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS license_audit_events (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        actor_email TEXT,
        event_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at_ms INTEGER NOT NULL
      )`,
    ).run();
    const indexSqls = [
      'CREATE INDEX IF NOT EXISTS idx_user_licenses_tier_status ON user_licenses(tier, status)',
      'CREATE INDEX IF NOT EXISTS idx_license_keys_status_created ON license_keys(status, created_at_ms DESC)',
      'CREATE INDEX IF NOT EXISTS idx_license_device_leases_user_active ON license_device_leases(user_id, revoked_at_ms, last_heartbeat_at_ms DESC)',
      'CREATE INDEX IF NOT EXISTS idx_license_device_leases_prune ON license_device_leases(revoked_at_ms, last_heartbeat_at_ms)',
      'CREATE INDEX IF NOT EXISTS idx_license_audit_created ON license_audit_events(created_at_ms)',
    ];
    for (const idxSql of indexSqls) {
      try {
        await env.DB.prepare(idxSql).run();
      } catch {
        // Minimal mock DB
      }
    }
    initializedLicenseDbs.add(env.DB as unknown as object);
  } catch {
    // Allow pre-migrated DBs or minimal unit test mocks
  }
}

async function appendLicenseAudit(
  env: WorkerEnv,
  params: {
    userId?: string | null;
    actorEmail?: string | null;
    eventType: string;
    summary: string;
    metadata?: Record<string, unknown>;
    nowMs?: number;
  },
): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO license_audit_events (id, user_id, actor_email, event_type, summary, metadata_json, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        params.userId ?? null,
        params.actorEmail ?? null,
        params.eventType,
        params.summary.slice(0, 300),
        JSON.stringify(params.metadata ?? {}).slice(0, 2000),
        params.nowMs ?? Date.now(),
      )
      .run();
  } catch {
    // Never fail primary license action if audit insert fails
  }
}

interface RawUserLicenseRow {
  user_id: string;
  tier: string;
  status: string;
  source: string;
  max_devices: number;
  started_at_ms: number;
  expires_at_ms: number | null;
  last_key_id: string | null;
  notes: string | null;
  updated_at_ms: number;
}

interface RawDeviceLeaseRow {
  device_id: string;
  platform: string;
  device_label: string;
  app_version: string;
  first_seen_at_ms: number;
  last_heartbeat_at_ms: number;
  revoked_at_ms: number | null;
}

async function loadRawUserLicense(env: WorkerEnv, userId: string): Promise<RawUserLicenseRow | null> {
  try {
    return await env.DB.prepare(
      `SELECT user_id, tier, status, source, max_devices, started_at_ms, expires_at_ms, last_key_id, notes, updated_at_ms
       FROM user_licenses WHERE user_id = ?`,
    )
      .bind(userId)
      .first<RawUserLicenseRow>();
  } catch {
    return null;
  }
}

/**
 * Strict variant for state-mutating paths (billing activation, refund revocation):
 * rethrows transient D1 read failures so callers never mistake a DB outage for a missing license row.
 */
async function loadRawUserLicenseStrict(env: WorkerEnv, userId: string): Promise<RawUserLicenseRow | null> {
  return await env.DB.prepare(
    `SELECT user_id, tier, status, source, max_devices, started_at_ms, expires_at_ms, last_key_id, notes, updated_at_ms
     FROM user_licenses WHERE user_id = ?`,
  )
    .bind(userId)
    .first<RawUserLicenseRow>();
}

async function loadActiveDeviceLeases(
  env: WorkerEnv,
  userId: string,
  nowMs = Date.now(),
): Promise<RawDeviceLeaseRow[]> {
  try {
    const idleCutoffMs = nowMs - DEVICE_LEASE_IDLE_TTL_MS;
    const res = await env.DB.prepare(
      `SELECT device_id, platform, device_label, app_version, first_seen_at_ms, last_heartbeat_at_ms, revoked_at_ms
       FROM license_device_leases
       WHERE user_id = ? AND revoked_at_ms IS NULL AND last_heartbeat_at_ms >= ?
       ORDER BY last_heartbeat_at_ms DESC`,
    )
      .bind(userId, idleCutoffMs)
      .all<RawDeviceLeaseRow>();
    return Array.isArray(res?.results) ? res.results : [];
  } catch {
    return [];
  }
}

export function sanitizeLicenseDeviceId(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_.:-]/g, '')
    .slice(0, 96);
}

function sanitizePlatform(raw: unknown): string {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'desktop' || clean === 'windows' || clean === 'macos' || clean === 'linux' || clean === 'electron') {
    return 'desktop';
  }
  if (clean === 'web' || clean === 'pwa' || clean === 'browser') return 'web';
  if (clean === 'android' || clean === 'mobile') return 'android';
  if (clean === 'ios') return 'ios';
  return 'unknown';
}

function sanitizeLabel(raw: unknown, fallback: string): string {
  const clean = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 64);
  return clean || fallback;
}

function resolveUserEntitlementFromRow(
  row: RawUserLicenseRow | null,
  isAdmin: boolean,
  nowMs: number,
): {
  tier: LicenseTier;
  effectiveTier: LicenseTier;
  status: LicenseStatus;
  source: string;
  startedAtMs: number;
  expiresAtMs: number | null;
  limits: LicenseLimits;
  features: LicenseFeatureMap;
} {
  let tier: LicenseTier = row ? normalizeLicenseTier(row.tier) : 'FREE';
  let status: LicenseStatus = (String(row?.status || 'ACTIVE').toUpperCase() as LicenseStatus) || 'ACTIVE';
  let source = row?.source || 'DEFAULT';
  const startedAtMs =
    typeof row?.started_at_ms === 'number' && row.started_at_ms > 0 ? row.started_at_ms : nowMs;
  let expiresAtMs: number | null =
    typeof row?.expires_at_ms === 'number' && Number.isFinite(row.expires_at_ms) && row.expires_at_ms > 0
      ? row.expires_at_ms
      : null;

  if (isAdmin && TIER_RANK[tier] < TIER_RANK.LIFETIME) {
    tier = 'LIFETIME';
    status = 'ACTIVE';
    source = 'ADMIN_PRIVILEGE';
    expiresAtMs = null;
  }

  let effectiveTier: LicenseTier = tier;
  if (status === 'REVOKED' || status === 'SUSPENDED') {
    effectiveTier = 'FREE';
  } else if (tier !== 'FREE' && tier !== 'LIFETIME' && expiresAtMs !== null && expiresAtMs <= nowMs) {
    status = 'EXPIRED';
    effectiveTier = 'FREE';
  }

  // Skip stale row.max_devices overrides below the tier's 3-device floor (Desktop + Web + Mobile)
  // while still honoring custom higher seat overrides (e.g. institutional multi-seat grants).
  const baseLimits = getTierLimits(effectiveTier);
  const maxDevicesOverride =
    source !== 'ADMIN_PRIVILEGE' &&
    effectiveTier === tier &&
    row &&
    row.max_devices > baseLimits.maxDevices
      ? row.max_devices
      : null;
  const limits = getTierLimits(effectiveTier, maxDevicesOverride);
  const features = getTierFeatureMap(effectiveTier);

  return { tier, effectiveTier, status, source, startedAtMs, expiresAtMs, limits, features };
}

/**
 * Lightweight server-side entitlement lookup for enforcing paid Worker endpoints
 * (24/7 Cloud Alerts, Broker limits, etc.).
 */
export async function getEffectiveUserEntitlement(
  env: WorkerEnv,
  params: { userId: string; isAdmin: boolean; nowMs?: number },
): Promise<EffectiveUserEntitlement> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const row = await loadRawUserLicense(env, params.userId);
  const resolved = resolveUserEntitlementFromRow(row, params.isAdmin, nowMs);
  if (isLicensePermissiveMode(env)) {
    return {
      tier: resolved.tier,
      effectiveTier: resolved.effectiveTier,
      status: resolved.status,
      isAdmin: params.isAdmin,
      features: getTierFeatureMap('LIFETIME'),
      limits: getTierLimits('LIFETIME', 25),
      expiresAtMs: resolved.expiresAtMs,
    };
  }
  return {
    tier: resolved.tier,
    effectiveTier: resolved.effectiveTier,
    status: resolved.status,
    isAdmin: params.isAdmin,
    features: resolved.features,
    limits: resolved.limits,
    expiresAtMs: resolved.expiresAtMs,
  };
}

export async function checkBrokerSlotAvailable(
  env: WorkerEnv,
  params: { userId: string; isAdmin: boolean; targetVaultBrokerId: string; nowMs?: number },
): Promise<{
  allowed: boolean;
  isReconnect: boolean;
  currentCount: number;
  maxBrokers: number;
  requiredTier: null;
}> {
  const ent = await getEffectiveUserEntitlement(env, {
    userId: params.userId,
    isAdmin: params.isAdmin,
    nowMs: params.nowMs,
  });
  const maxBrokers = ent.limits.maxBrokers;
  const target = String(params.targetVaultBrokerId || '').trim().toLowerCase();
  const connected = new Set<string>();
  try {
    const rows = await env.DB.prepare(
      `SELECT broker_id FROM user_broker_connections WHERE user_id = ? AND status = 'connected'`,
    )
      .bind(params.userId)
      .all<{ broker_id?: string }>();
    for (const r of rows?.results || []) {
      const id = String(r.broker_id || '').trim().toLowerCase();
      if (id) connected.add(id);
    }
  } catch {
    // Table may not exist in isolated unit test DBs
  }
  try {
    const mt5Row = await env.DB.prepare(
      `SELECT user_id FROM mt5_bridge_state WHERE user_id = ? AND status != 'disconnected' LIMIT 1`,
    )
      .bind(params.userId)
      .first<{ user_id?: string }>();
    if (mt5Row?.user_id) connected.add('mt5_bridge');
  } catch {
    // Table may not exist in isolated unit test DBs
  }

  const isReconnect = Boolean(target && connected.has(target));
  const currentCount = connected.size;
  const allowed = isReconnect || currentCount < maxBrokers;
  return { allowed, isReconnect, currentCount, maxBrokers, requiredTier: null };
}

export async function getUserLicenseStatus(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    isAdmin: boolean;
    deviceId?: string | null;
    nowMs?: number;
  },
): Promise<UserLicenseSnapshotDto> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const currentDeviceId = sanitizeLicenseDeviceId(params.deviceId) || null;
  const row = await loadRawUserLicense(env, params.userId);
  const { tier, effectiveTier, status, source, startedAtMs, expiresAtMs, limits, features } =
    resolveUserEntitlementFromRow(row, params.isAdmin, nowMs);

  const permissive = isLicensePermissiveMode(env);
  const effectiveLimits = permissive ? getTierLimits('LIFETIME', 25) : limits;
  const effectiveFeatures = permissive ? getTierFeatureMap('LIFETIME') : features;

  const activeLeases = await loadActiveDeviceLeases(env, params.userId, nowMs);
  const currentIdx = currentDeviceId
    ? activeLeases.findIndex((d) => d.device_id === currentDeviceId)
    : -1;
  const currentDeviceBound = currentIdx >= 0;

  // Enforce seat limit BOTH for unbound devices when full AND for overflow devices after a plan downgrade
  const hasExcessBoundDevices = activeLeases.length > effectiveLimits.maxDevices;
  const currentDeviceIsOverflow =
    currentDeviceBound && hasExcessBoundDevices && currentIdx >= effectiveLimits.maxDevices;
  const seatLimitExceeded = permissive
    ? false
    : Boolean(
        currentDeviceId &&
          ((!currentDeviceBound && activeLeases.length >= effectiveLimits.maxDevices) || currentDeviceIsOverflow),
      );

  const daysRemaining =
    effectiveTier === 'FREE' || effectiveTier === 'LIFETIME' || expiresAtMs === null
      ? null
      : Math.max(0, Math.ceil((expiresAtMs - nowMs) / DAY_MS));

  // Strict Lease Binding: ONLY mint 72h offline lease for an actively bound, non-overflow device
  const canMintSignedLease = Boolean(
    currentDeviceId && currentDeviceBound && !seatLimitExceeded && status === 'ACTIVE',
  );
  const candidateLeaseExp = canMintSignedLease
    ? Math.min(nowMs + OFFLINE_LEASE_TTL_MS, expiresAtMs ?? nowMs + OFFLINE_LEASE_TTL_MS)
    : null;

  const signedLease =
    canMintSignedLease && currentDeviceId && candidateLeaseExp !== null
      ? await signLicenseLeaseToken(
          {
            v: 1,
            uid: params.userId,
            did: currentDeviceId,
            tier: effectiveTier,
            status,
            maxDevices: effectiveLimits.maxDevices,
            expiresAtMs,
            issuedAtMs: nowMs,
            leaseExpiresAtMs: candidateLeaseExp,
            isAdmin: params.isAdmin,
          },
          env,
        )
      : null;

  const leaseExpiresAtMs = signedLease ? candidateLeaseExp : null;

  const devices: LicenseDeviceLeaseDto[] = activeLeases.map((d) => ({
    deviceId: d.device_id,
    platform: d.platform || 'unknown',
    deviceLabel: d.device_label || d.platform || 'Device',
    appVersion: d.app_version || '',
    firstSeenAtMs: d.first_seen_at_ms,
    lastHeartbeatAtMs: d.last_heartbeat_at_ms,
    isCurrentDevice: Boolean(currentDeviceId && d.device_id === currentDeviceId),
  }));

  return {
    ok: true,
    tier,
    effectiveTier,
    status,
    source,
    isAdmin: params.isAdmin,
    enforcementMode: permissive ? 'permissive' : 'enforced',
    startedAtMs,
    expiresAtMs,
    daysRemaining,
    features: effectiveFeatures,
    limits: effectiveLimits,
    maxDevices: effectiveLimits.maxDevices,
    activeDevicesCount: devices.length,
    currentDeviceId,
    currentDeviceBound,
    seatLimitExceeded,
    devices,
    signedLease,
    leaseExpiresAtMs,
    serverTimeMs: nowMs,
  };
}

export async function handleLicenseHeartbeat(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    isAdmin: boolean;
    deviceId?: string | null;
    platform?: string | null;
    deviceLabel?: string | null;
    appVersion?: string | null;
    takeOverOldest?: boolean;
    nowMs?: number;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const deviceId = sanitizeLicenseDeviceId(params.deviceId);
  if (!deviceId) {
    return { status: 400, body: { ok: false, error: 'X-Device-Id or deviceId is required for license heartbeat.' } };
  }

  const platform = sanitizePlatform(params.platform);
  const defaultLabel =
    platform === 'desktop'
      ? 'Desktop Terminal'
      : platform === 'web'
        ? 'Web Terminal'
        : platform === 'android'
          ? 'Android Mobile'
          : platform === 'ios'
            ? 'iOS Mobile'
            : 'TradingIceberg Client';
  const deviceLabel = sanitizeLabel(params.deviceLabel, defaultLabel);
  const appVersion = String(params.appVersion || '').trim().slice(0, 32);

  const preStatus = await getUserLicenseStatus(env, {
    userId: params.userId,
    email: params.email,
    isAdmin: params.isAdmin,
    deviceId,
    nowMs,
  });

  const activeLeases = await loadActiveDeviceLeases(env, params.userId, nowMs);
  const existingIdx = activeLeases.findIndex((d) => d.device_id === deviceId);
  const existing = existingIdx >= 0 ? activeLeases[existingIdx] : null;
  // Align overflow semantics with getUserLicenseStatus: allow the newest `maxDevices` seats (index < maxDevices)
  // while blocking only excess seats (index >= maxDevices) after a plan downgrade!
  const isOverflow = existing !== null && existingIdx >= preStatus.maxDevices;

  if (existing && !isOverflow) {
    // Non-resurrecting heartbeat: only update while still unrevoked
    const updRes = await env.DB.prepare(
      `UPDATE license_device_leases
       SET platform = ?, device_label = ?, app_version = ?, last_heartbeat_at_ms = ?
       WHERE user_id = ? AND device_id = ? AND revoked_at_ms IS NULL`,
    )
      .bind(platform, deviceLabel, appVersion, nowMs, params.userId, deviceId)
      .run();
    const updChanges = typeof (updRes?.meta as { changes?: number } | undefined)?.changes === 'number'
      ? Number((updRes.meta as { changes: number }).changes)
      : 0;
    if (updChanges === 0) {
      const revokedStatus = await getUserLicenseStatus(env, {
        userId: params.userId,
        email: params.email,
        isAdmin: params.isAdmin,
        deviceId,
        nowMs,
      });
      return {
        status: 409,
        body: {
          ...revokedStatus,
          ok: false,
          code: 'DEVICE_SEAT_REVOKED',
          error: 'This device seat was just deactivated from another session. Re-bind or switch seats to continue.',
        },
      };
    }
  } else if (activeLeases.length >= preStatus.maxDevices) {
    if (!params.takeOverOldest) {
      await appendLicenseAudit(env, {
        userId: params.userId,
        actorEmail: params.email,
        eventType: 'DEVICE_LIMIT_HIT',
        summary: `Concurrent device seat limit reached (${activeLeases.length}/${preStatus.maxDevices})`,
        metadata: { deviceId, platform, maxDevices: preStatus.maxDevices },
        nowMs,
      });
      return {
        status: 409,
        body: {
          ...preStatus,
          ok: false,
          seatLimitExceeded: true,
          signedLease: null,
          leaseExpiresAtMs: null,
          code: 'DEVICE_SEAT_LIMIT_REACHED',
          error: `Seat limit reached (${activeLeases.length}/${preStatus.maxDevices} active devices). Deactivate an old device or take over the oldest seat.`,
        },
      };
    }

    // Transactional eviction + bind so concurrent takeovers never exceed maxDevices
    const otherLeases = activeLeases
      .filter((d) => d.device_id !== deviceId)
      .sort((a, b) => a.last_heartbeat_at_ms - b.last_heartbeat_at_ms);
    const keepOthers = Math.max(0, preStatus.maxDevices - 1);
    const victims = otherLeases.slice(0, Math.max(0, otherLeases.length - keepOthers));
    const batchStmts = victims.map((victim) =>
      env.DB.prepare(
        `UPDATE license_device_leases SET revoked_at_ms = ? WHERE user_id = ? AND device_id = ? AND revoked_at_ms IS NULL`,
      ).bind(nowMs, params.userId, victim.device_id),
    );
    batchStmts.push(
      env.DB.prepare(
        `INSERT INTO license_device_leases (user_id, device_id, platform, device_label, app_version, first_seen_at_ms, last_heartbeat_at_ms, revoked_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(user_id, device_id) DO UPDATE SET
           platform = excluded.platform,
           device_label = excluded.device_label,
           app_version = excluded.app_version,
           last_heartbeat_at_ms = excluded.last_heartbeat_at_ms,
           revoked_at_ms = NULL`,
      ).bind(params.userId, deviceId, platform, deviceLabel, appVersion, nowMs, nowMs),
    );
    await env.DB.batch(batchStmts);

    // Post-insert race check on takeover too: if two devices raced takeOverOldest concurrently, roll back excess!
    const postTakeoverActive = await loadActiveDeviceLeases(env, params.userId, nowMs);
    if (postTakeoverActive.length > preStatus.maxDevices) {
      await env.DB.prepare(
        `UPDATE license_device_leases SET revoked_at_ms = ? WHERE user_id = ? AND device_id = ?`,
      )
        .bind(nowMs, params.userId, deviceId)
        .run();
      const conflictStatus = await getUserLicenseStatus(env, {
        userId: params.userId,
        email: params.email,
        isAdmin: params.isAdmin,
        deviceId,
        nowMs,
      });
      return {
        status: 409,
        body: {
          ...conflictStatus,
          ok: false,
          seatLimitExceeded: true,
          signedLease: null,
          leaseExpiresAtMs: null,
          code: 'DEVICE_SEAT_LIMIT_REACHED',
          error: `Concurrent takeover race detected (${postTakeoverActive.length}/${preStatus.maxDevices}). Retry seat switch.`,
        },
      };
    }

    await appendLicenseAudit(env, {
      userId: params.userId,
      actorEmail: params.email,
      eventType: 'DEVICE_EVICTED',
      summary: `Took over seat for ${deviceLabel}; deactivated ${victims.length} older device(s)`,
      metadata: { deviceId, platform, evictedIds: victims.map((v) => v.device_id) },
      nowMs,
    });
  } else {
    await env.DB.prepare(
      `INSERT INTO license_device_leases (user_id, device_id, platform, device_label, app_version, first_seen_at_ms, last_heartbeat_at_ms, revoked_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         platform = excluded.platform,
         device_label = excluded.device_label,
         app_version = excluded.app_version,
         last_heartbeat_at_ms = excluded.last_heartbeat_at_ms,
         revoked_at_ms = NULL`,
    )
      .bind(params.userId, deviceId, platform, deviceLabel, appVersion, nowMs, nowMs)
      .run();

    // Post-insert race check: if a concurrent bind pushed active count > maxDevices, roll back this device!
    const postActive = await loadActiveDeviceLeases(env, params.userId, nowMs);
    if (postActive.length > preStatus.maxDevices) {
      await env.DB.prepare(
        `UPDATE license_device_leases SET revoked_at_ms = ? WHERE user_id = ? AND device_id = ?`,
      )
        .bind(nowMs, params.userId, deviceId)
        .run();
      const conflictStatus = await getUserLicenseStatus(env, {
        userId: params.userId,
        email: params.email,
        isAdmin: params.isAdmin,
        deviceId,
        nowMs,
      });
      return {
        status: 409,
        body: {
          ...conflictStatus,
          ok: false,
          seatLimitExceeded: true,
          signedLease: null,
          leaseExpiresAtMs: null,
          code: 'DEVICE_SEAT_LIMIT_REACHED',
          error: `Seat limit reached (${preStatus.maxDevices}/${preStatus.maxDevices} active devices).`,
        },
      };
    }

    await appendLicenseAudit(env, {
      userId: params.userId,
      actorEmail: params.email,
      eventType: 'DEVICE_BOUND',
      summary: `Bound ${deviceLabel} (${platform}) to license seat`,
      metadata: { deviceId, platform },
      nowMs,
    });
  }

  const nextStatus = await getUserLicenseStatus(env, {
    userId: params.userId,
    email: params.email,
    isAdmin: params.isAdmin,
    deviceId,
    nowMs,
  });
  return { status: 200, body: nextStatus as unknown as Record<string, unknown> };
}

export async function revokeUserDeviceLease(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    isAdmin: boolean;
    targetDeviceId: string;
    currentDeviceId?: string | null;
    nowMs?: number;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const targetId = sanitizeLicenseDeviceId(params.targetDeviceId);
  if (!targetId) {
    return { status: 400, body: { ok: false, error: 'Valid deviceId is required.' } };
  }

  const revRes = await env.DB.prepare(
    `UPDATE license_device_leases SET revoked_at_ms = ? WHERE user_id = ? AND device_id = ? AND revoked_at_ms IS NULL`,
  )
    .bind(nowMs, params.userId, targetId)
    .run();
  const changed = typeof (revRes?.meta as { changes?: number } | undefined)?.changes === 'number'
    ? Number((revRes.meta as { changes: number }).changes)
    : 0;

  if (changed > 0) {
    await appendLicenseAudit(env, {
      userId: params.userId,
      actorEmail: params.email,
      eventType: 'DEVICE_EVICTED',
      summary: `Deactivated device seat ${targetId}`,
      metadata: { targetDeviceId: targetId },
      nowMs,
    });
  }

  const nextStatus = await getUserLicenseStatus(env, {
    userId: params.userId,
    email: params.email,
    isAdmin: params.isAdmin,
    deviceId: params.currentDeviceId,
    nowMs,
  });
  return { status: 200, body: nextStatus as unknown as Record<string, unknown> };
}

interface RawLicenseKeyRow {
  id: string;
  key_hash: string;
  key_prefix: string;
  tier: string;
  duration_days: number | null;
  max_devices: number | null;
  status: string;
  batch_label: string;
  issued_by_email: string | null;
  redeemed_by_user_id: string | null;
  redeemed_by_email: string | null;
  redeemed_at_ms: number | null;
  valid_until_ms: number | null;
  revoked_at_ms: number | null;
  revoke_reason: string | null;
  created_at_ms: number;
}

export async function redeemLicenseKeyForUser(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    isAdmin: boolean;
    rawKey: string;
    deviceId?: string | null;
    nowMs?: number;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const normalizedKey = normalizeLicenseKeyInput(params.rawKey);
  if (!isValidLicenseKeyFormat(normalizedKey)) {
    return {
      status: 400,
      body: {
        ok: false,
        code: 'INVALID_KEY_FORMAT',
        error: 'Invalid license key format. Expected TIBG-LITE-XXXX-XXXX-XXXX or TIBG-PRO-XXXX-XXXX-XXXX.',
      },
    };
  }
  if (params.isAdmin) {
    return {
      status: 409,
      body: {
        ok: false,
        code: 'ALREADY_ADMIN_LIFETIME',
        error: 'Admin accounts already have Lifetime privilege — key redemption skipped so this key is not burned.',
      },
    };
  }

  const keyHash = await sha256Hex(normalizedKey);
  const keyRow = await env.DB.prepare(
    `SELECT id, key_hash, key_prefix, tier, duration_days, max_devices, status, batch_label,
            issued_by_email, redeemed_by_user_id, redeemed_by_email, redeemed_at_ms,
            valid_until_ms, revoked_at_ms, revoke_reason, created_at_ms
     FROM license_keys WHERE key_hash = ?`,
  )
    .bind(keyHash)
    .first<RawLicenseKeyRow>();

  if (!keyRow) {
    return {
      status: 404,
      body: { ok: false, code: 'KEY_NOT_FOUND', error: 'License key not found. Please check for typos.' },
    };
  }
  if (keyRow.status === 'REVOKED' || keyRow.revoked_at_ms) {
    return {
      status: 409,
      body: { ok: false, code: 'KEY_REVOKED', error: 'This license key has been revoked.' },
    };
  }
  if (keyRow.status === 'REDEEMED' || keyRow.redeemed_at_ms) {
    return {
      status: 409,
      body: { ok: false, code: 'KEY_ALREADY_REDEEMED', error: 'This license key has already been redeemed.' },
    };
  }
  if (keyRow.valid_until_ms && keyRow.valid_until_ms <= nowMs) {
    return {
      status: 410,
      body: { ok: false, code: 'KEY_EXPIRED', error: 'This license key redemption window has expired.' },
    };
  }

  const targetTier = normalizeLicenseTier(keyRow.tier);
  if (targetTier === 'FREE') {
    return { status: 400, body: { ok: false, error: 'License key specifies invalid tier.' } };
  }

  const existing = await loadRawUserLicenseStrict(env, params.userId);
  if (existing && String(existing.status).toUpperCase() === 'SUSPENDED') {
    return {
      status: 403,
      body: {
        ok: false,
        code: 'ACCOUNT_SUSPENDED',
        error: 'This account is suspended and cannot redeem license keys. Contact support.',
      },
    };
  }

  const existingTier = existing ? normalizeLicenseTier(existing.tier) : 'FREE';
  const existingActive = Boolean(
    existing &&
      existing.status === 'ACTIVE' &&
      existingTier !== 'FREE' &&
      (existing.expires_at_ms === null || existing.expires_at_ms > nowMs),
  );

  if (existingActive && TIER_RANK[existingTier] > TIER_RANK[targetTier]) {
    return {
      status: 409,
      body: {
        ok: false,
        code: 'HIGHER_TIER_ACTIVE',
        error: `Your account already has an active ${existingTier} plan, which is higher than this ${targetTier} key.`,
      },
    };
  }

  // Atomic single-use claim with full expiry/revocation predicate & fail-closed changes check (NEVER ?? 1)
  const claimRes = await env.DB.prepare(
    `UPDATE license_keys
     SET status = 'REDEEMED', redeemed_by_user_id = ?, redeemed_by_email = ?, redeemed_at_ms = ?
     WHERE id = ? AND status = 'UNUSED' AND revoked_at_ms IS NULL AND redeemed_at_ms IS NULL
       AND (valid_until_ms IS NULL OR valid_until_ms > ?)`,
  )
    .bind(params.userId, params.email, nowMs, keyRow.id, nowMs)
    .run();

  const changedRows =
    typeof (claimRes?.meta as { changes?: number } | undefined)?.changes === 'number'
      ? Number((claimRes.meta as { changes: number }).changes)
      : 0;
  if (!claimRes?.success || changedRows === 0) {
    return {
      status: 409,
      body: { ok: false, code: 'KEY_ALREADY_REDEEMED', error: 'This license key was just redeemed or expired.' },
    };
  }

  const durationDays =
    targetTier === 'LIFETIME'
      ? null
      : typeof keyRow.duration_days === 'number' && keyRow.duration_days > 0
        ? Math.floor(keyRow.duration_days)
        : 30;

  // Re-read latest entitlement AFTER atomic claim to minimize concurrent stacking loss
  const latestExisting = await loadRawUserLicenseStrict(env, params.userId);
  const latestTier = latestExisting ? normalizeLicenseTier(latestExisting.tier) : 'FREE';
  const latestActive = Boolean(
    latestExisting &&
      latestExisting.status === 'ACTIVE' &&
      latestTier !== 'FREE' &&
      (latestExisting.expires_at_ms === null || latestExisting.expires_at_ms > nowMs),
  );

  let nextExpiresAtMs: number | null = null;
  let proratedBonusDays = 0;
  if (targetTier !== 'LIFETIME' && durationDays !== null) {
    if (latestActive && latestTier === targetTier && latestExisting?.expires_at_ms && latestExisting.expires_at_ms > nowMs) {
      nextExpiresAtMs = latestExisting.expires_at_ms + durationDays * DAY_MS;
    } else if (
      latestActive &&
      latestTier === 'LITE' &&
      targetTier === 'PRO' &&
      latestExisting?.expires_at_ms &&
      latestExisting.expires_at_ms > nowMs
    ) {
      // Preserve paid LITE value proportionally on LITE -> PRO upgrade (₹399 / ₹899 ratio)
      const remainingLiteDays = (latestExisting.expires_at_ms - nowMs) / DAY_MS;
      proratedBonusDays = Math.max(0, Math.floor(remainingLiteDays * (399 / 899)));
      nextExpiresAtMs = nowMs + (durationDays + proratedBonusDays) * DAY_MS;
    } else {
      nextExpiresAtMs = nowMs + durationDays * DAY_MS;
    }
  }

  const resolvedLimits = getTierLimits(targetTier, keyRow.max_devices);
  // Preserve higher custom seat grants when extending the same active tier
  const nextMaxDevices =
    latestActive && latestTier === targetTier && typeof latestExisting?.max_devices === 'number' && latestExisting.max_devices > resolvedLimits.maxDevices
      ? latestExisting.max_devices
      : resolvedLimits.maxDevices;
  const nextStartedAtMs =
    latestActive && latestTier === targetTier && latestExisting?.started_at_ms ? latestExisting.started_at_ms : nowMs;
  const nextUpdatedAtMs =
    latestExisting && latestExisting.updated_at_ms >= nowMs ? latestExisting.updated_at_ms + 1 : nowMs;

  try {
    await env.DB.prepare(
      `INSERT INTO user_licenses (user_id, tier, status, source, max_devices, started_at_ms, expires_at_ms, last_key_id, notes, updated_at_ms)
       VALUES (?, ?, 'ACTIVE', 'LICENSE_KEY', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         tier = excluded.tier,
         status = 'ACTIVE',
         source = 'LICENSE_KEY',
         max_devices = excluded.max_devices,
         started_at_ms = excluded.started_at_ms,
         expires_at_ms = excluded.expires_at_ms,
         last_key_id = excluded.last_key_id,
         notes = excluded.notes,
         updated_at_ms = excluded.updated_at_ms`,
    )
      .bind(
        params.userId,
        targetTier,
        nextMaxDevices,
        nextStartedAtMs,
        nextExpiresAtMs,
        keyRow.id,
        keyRow.batch_label
          ? `Redeemed ${keyRow.key_prefix} (${keyRow.batch_label})${proratedBonusDays > 0 ? ` +${proratedBonusDays}d Lite credit` : ''}`
          : `Redeemed ${keyRow.key_prefix}${proratedBonusDays > 0 ? ` +${proratedBonusDays}d Lite credit` : ''}`,
        nextUpdatedAtMs,
      )
      .run();
  } catch (err) {
    // Compensating rollback so transient D1 error never burns a paid key
    try {
      await env.DB.prepare(
        `UPDATE license_keys
         SET status = 'UNUSED', redeemed_by_user_id = NULL, redeemed_by_email = NULL, redeemed_at_ms = NULL
         WHERE id = ? AND redeemed_by_user_id = ? AND redeemed_at_ms = ?`,
      )
        .bind(keyRow.id, params.userId, nowMs)
        .run();
    } catch {
      // ignore rollback failure
    }
    throw err;
  }

  await appendLicenseAudit(env, {
    userId: params.userId,
    actorEmail: params.email,
    eventType: 'KEY_REDEEMED',
    summary: `Redeemed ${targetTier} key ${keyRow.key_prefix}${durationDays ? ` (${durationDays}d)` : ' (Lifetime)'}`,
    metadata: {
      keyId: keyRow.id,
      keyPrefix: keyRow.key_prefix,
      tier: targetTier,
      durationDays,
      expiresAtMs: nextExpiresAtMs,
    },
    nowMs,
  });

  const nextStatus = await getUserLicenseStatus(env, {
    userId: params.userId,
    email: params.email,
    isAdmin: params.isAdmin,
    deviceId: params.deviceId,
    nowMs,
  });
  return {
    status: 200,
    body: {
      ...nextStatus,
      redeemedKeyPrefix: keyRow.key_prefix,
      redeemedTier: targetTier,
      redeemedDurationDays: durationDays,
    },
  };
}

export async function adminGenerateLicenseKeys(
  env: WorkerEnv,
  params: {
    adminUserId: string;
    adminEmail: string;
    tier: unknown;
    durationDays?: unknown;
    count?: unknown;
    maxDevices?: unknown;
    batchLabel?: unknown;
    validForDays?: unknown;
    nowMs?: number;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const parsedTier = parseStrictLicenseTier(params.tier);
  if (!parsedTier || parsedTier === 'FREE') {
    return {
      status: 400,
      body: { ok: false, error: 'Invalid tier. Use PRO, INSTITUTIONAL, or LIFETIME.' },
    };
  }

  const rawCount = Number(params.count ?? 1);
  const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(50, Math.floor(rawCount))) : 1;
  const rawDuration = Number(params.durationDays);
  const durationDays =
    parsedTier === 'LIFETIME'
      ? null
      : Number.isFinite(rawDuration) && rawDuration >= 1
        ? Math.min(3650, Math.floor(rawDuration))
        : 30;
  const rawMaxDev = Number(params.maxDevices);
  const maxDevices =
    Number.isFinite(rawMaxDev) && rawMaxDev >= 1 ? Math.min(25, Math.floor(rawMaxDev)) : null;
  const batchLabel = String(params.batchLabel || '').trim().slice(0, 64);
  const rawValidFor = Number(params.validForDays);
  const validUntilMs =
    Number.isFinite(rawValidFor) && rawValidFor >= 1
      ? nowMs + Math.min(3650, Math.floor(rawValidFor)) * DAY_MS
      : null;

  const generated: Array<{
    id: string;
    key: string;
    keyPrefix: string;
    tier: LicenseTier;
    durationDays: number | null;
    maxDevices: number | null;
    batchLabel: string;
    validUntilMs: number | null;
    createdAtMs: number;
  }> = [];
  const statements = [];

  for (let i = 0; i < count; i += 1) {
    const id = crypto.randomUUID();
    const rawKey = generateCryptographicLicenseKey(parsedTier);
    const keyHash = await sha256Hex(rawKey);
    const keyPrefix = maskLicenseKey(rawKey);

    statements.push(
      env.DB.prepare(
        `INSERT INTO license_keys (
           id, key_hash, key_prefix, tier, duration_days, max_devices, status, batch_label,
           issued_by_user_id, issued_by_email, valid_until_ms, created_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, 'UNUSED', ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        keyHash,
        keyPrefix,
        parsedTier,
        durationDays,
        maxDevices,
        batchLabel,
        params.adminUserId,
        params.adminEmail,
        validUntilMs,
        nowMs,
      ),
    );

    generated.push({
      id,
      key: rawKey,
      keyPrefix,
      tier: parsedTier,
      durationDays,
      maxDevices,
      batchLabel,
      validUntilMs,
      createdAtMs: nowMs,
    });
  }

  // Atomic batch insert so partial failures never persist orphaned unreturned keys
  await env.DB.batch(statements);

  await appendLicenseAudit(env, {
    userId: params.adminUserId,
    actorEmail: params.adminEmail,
    eventType: 'KEY_GENERATED',
    summary: `Generated ${count} ${parsedTier} license key(s)${batchLabel ? ` [${batchLabel}]` : ''}`,
    metadata: { count, tier: parsedTier, durationDays, maxDevices, batchLabel },
    nowMs,
  });

  return {
    status: 201,
    body: {
      ok: true,
      count: generated.length,
      keys: generated,
    },
  };
}

export async function adminListLicenseKeys(
  env: WorkerEnv,
  params?: { status?: string | null; batchLabel?: string | null; limit?: number; offset?: number },
): Promise<{
  ok: true;
  keys: AdminLicenseKeyItem[];
  pagination: { limit: number; offset: number };
  summary: { total: number; unused: number; redeemed: number; revoked: number };
}> {
  await ensureLicenseSchema(env);
  const rawLimit = Number(params?.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 100;
  const rawOffset = Number(params?.offset);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(50_000, Math.floor(rawOffset)) : 0;

  const rawStatus = String(params?.status || 'ALL').trim().toUpperCase();
  const statusFilter = ALLOWED_KEY_STATUS_FILTERS.has(rawStatus) ? rawStatus : 'ALL';
  const batchFilter = String(params?.batchLabel || '').trim().slice(0, 64);

  let query =
    `SELECT id, key_prefix, tier, duration_days, max_devices, status, batch_label,
            issued_by_email, redeemed_by_email, redeemed_at_ms, valid_until_ms,
            revoked_at_ms, revoke_reason, created_at_ms
     FROM license_keys`;
  const clauses: string[] = [];
  const binds: unknown[] = [];
  const nowMs = Date.now();
  if (statusFilter === 'EXPIRED') {
    clauses.push(`status = 'UNUSED' AND valid_until_ms IS NOT NULL AND valid_until_ms <= ?`);
    binds.push(nowMs);
  } else if (statusFilter === 'UNUSED') {
    clauses.push(`status = 'UNUSED' AND (valid_until_ms IS NULL OR valid_until_ms > ?)`);
    binds.push(nowMs);
  } else if (statusFilter !== 'ALL') {
    clauses.push('status = ?');
    binds.push(statusFilter);
  }
  if (batchFilter) {
    clauses.push('batch_label = ?');
    binds.push(batchFilter);
  }
  if (clauses.length > 0) {
    query += ` WHERE ${clauses.join(' AND ')}`;
  }
  query += ' ORDER BY created_at_ms DESC LIMIT ? OFFSET ?';
  binds.push(limit, offset);

  const res = await env.DB.prepare(query).bind(...binds).all<RawLicenseKeyRow>();
  const rows = Array.isArray(res?.results) ? res.results : [];
  const keys: AdminLicenseKeyItem[] = rows.map((r) => ({
    id: r.id,
    keyPrefix: r.key_prefix,
    tier: normalizeLicenseTier(r.tier),
    durationDays: r.duration_days ?? null,
    maxDevices: r.max_devices ?? null,
    status: r.status,
    batchLabel: r.batch_label || '',
    issuedByEmail: r.issued_by_email ?? null,
    redeemedByEmail: r.redeemed_by_email ?? null,
    redeemedAtMs: r.redeemed_at_ms ?? null,
    validUntilMs: r.valid_until_ms ?? null,
    revokedAtMs: r.revoked_at_ms ?? null,
    revokeReason: r.revoke_reason ?? null,
    createdAtMs: r.created_at_ms,
  }));

  // Compute accurate total status counts via SQL GROUP BY (falling back to current page on minimal mocks)
  let total = 0;
  let unused = 0;
  let redeemed = 0;
  let revoked = 0;
  let usedSqlSummary = false;
  try {
    const sumSql = batchFilter
      ? 'SELECT status, COUNT(*) AS cnt FROM license_keys WHERE batch_label = ? GROUP BY status'
      : 'SELECT status, COUNT(*) AS cnt FROM license_keys GROUP BY status';
    const sumStmt = batchFilter ? env.DB.prepare(sumSql).bind(batchFilter) : env.DB.prepare(sumSql);
    const sumRes = await sumStmt.all<{ status?: string; cnt?: number }>();
    if (Array.isArray(sumRes?.results) && sumRes.results.some((r) => typeof r.cnt === 'number')) {
      usedSqlSummary = true;
      for (const r of sumRes.results) {
        const c = Number(r.cnt) || 0;
        total += c;
        if (r.status === 'UNUSED') unused += c;
        else if (r.status === 'REDEEMED') redeemed += c;
        else if (r.status === 'REVOKED') revoked += c;
      }
    }
  } catch {
    // Fallback below
  }
  if (!usedSqlSummary) {
    total = keys.length;
    for (const k of keys) {
      if (k.status === 'UNUSED') unused += 1;
      else if (k.status === 'REDEEMED') redeemed += 1;
      else if (k.status === 'REVOKED') revoked += 1;
    }
  }

  return {
    ok: true,
    keys,
    pagination: { limit, offset },
    summary: { total, unused, redeemed, revoked },
  };
}

export async function adminRevokeLicenseKey(
  env: WorkerEnv,
  params: {
    adminUserId: string;
    adminEmail: string;
    keyId: string;
    reason?: string;
    revokeUserEntitlement?: boolean;
    nowMs?: number;
  },
): Promise<{ status: number; body: Record<string, unknown>; downgradedUserId?: string | null }> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const keyId = String(params.keyId || '').trim();
  if (!keyId) {
    return { status: 400, body: { ok: false, error: 'keyId is required.' } };
  }
  const reason = String(params.reason || 'Revoked by administrator').trim().slice(0, 160);

  const preRow = await env.DB.prepare(
    `SELECT id, key_prefix, tier, status, redeemed_by_user_id, redeemed_by_email FROM license_keys WHERE id = ?`,
  )
    .bind(keyId)
    .first<RawLicenseKeyRow>();

  if (!preRow) {
    return { status: 404, body: { ok: false, error: 'License key not found.' } };
  }
  if (preRow.status === 'REVOKED') {
    return { status: 409, body: { ok: false, error: 'This license key is already revoked.' } };
  }

  await env.DB.prepare(
    `UPDATE license_keys SET status = 'REVOKED', revoked_at_ms = ?, revoke_reason = ? WHERE id = ? AND status != 'REVOKED'`,
  )
    .bind(nowMs, reason, keyId)
    .run();

  // Re-read post-update to avoid missing a concurrent redemption right before revocation
  const postRow =
    (await env.DB.prepare(
      `SELECT id, key_prefix, tier, status, redeemed_by_user_id, redeemed_by_email FROM license_keys WHERE id = ?`,
    )
      .bind(keyId)
      .first<RawLicenseKeyRow>()) ?? preRow;

  let downgradedUser = false;
  let downgradedUserId: string | null = null;
  if (params.revokeUserEntitlement && postRow.redeemed_by_user_id) {
    // Only revoke user entitlement if this exact key is still the user's active license source
    // (prevents nuking a newer LIFETIME key or ADMIN_GRANT!)
    const dgRes = await env.DB.prepare(
      `UPDATE user_licenses
       SET status = 'REVOKED', tier = 'FREE', max_devices = 3, expires_at_ms = NULL, notes = ?, updated_at_ms = ?
       WHERE user_id = ? AND source = 'LICENSE_KEY' AND last_key_id = ?`,
    )
      .bind(`Key ${postRow.key_prefix} revoked: ${reason}`, nowMs, postRow.redeemed_by_user_id, keyId)
      .run();
    const dgChanges =
      typeof (dgRes?.meta as { changes?: number } | undefined)?.changes === 'number'
        ? Number((dgRes.meta as { changes: number }).changes)
        : 0;
    if (dgChanges > 0) {
      downgradedUser = true;
      downgradedUserId = postRow.redeemed_by_user_id;
      try {
        await env.DB.prepare(
          `UPDATE license_device_leases SET revoked_at_ms = ? WHERE user_id = ? AND revoked_at_ms IS NULL`,
        )
          .bind(nowMs, postRow.redeemed_by_user_id)
          .run();
      } catch {
        // Non-fatal
      }
    }
  }

  await appendLicenseAudit(env, {
    userId: postRow.redeemed_by_user_id ?? params.adminUserId,
    actorEmail: params.adminEmail,
    eventType: 'KEY_REVOKED',
    summary: `Revoked key ${postRow.key_prefix} (${reason})`,
    metadata: { keyId, keyPrefix: postRow.key_prefix, downgradedUser },
    nowMs,
  });

  return {
    status: 200,
    downgradedUserId,
    body: {
      ok: true,
      keyId,
      keyPrefix: postRow.key_prefix,
      status: 'REVOKED',
      downgradedUser,
    },
  };
}

export async function adminGrantUserLicense(
  env: WorkerEnv,
  params: {
    adminUserId: string;
    adminEmail: string;
    email: string;
    tier: unknown;
    durationDays?: unknown;
    maxDevices?: unknown;
    notes?: unknown;
    nowMs?: number;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const targetEmail = normalizeEmail(String(params.email || ''));
  if (!isValidEmail(targetEmail)) {
    return { status: 400, body: { ok: false, error: 'Valid target user email is required.' } };
  }

  const tier = parseStrictLicenseTier(params.tier);
  if (!tier) {
    return {
      status: 400,
      body: { ok: false, error: 'Invalid tier. Expected FREE, PRO, INSTITUTIONAL, or LIFETIME.' },
    };
  }

  const userRow = await env.DB.prepare('SELECT id, email, display_name FROM users WHERE lower(email) = ?')
    .bind(targetEmail)
    .first<{ id: string; email: string; display_name: string }>();

  if (!userRow) {
    return { status: 404, body: { ok: false, error: `No registered account found for ${targetEmail}.` } };
  }

  const rawDur = Number(params.durationDays);
  const durationDays =
    tier === 'FREE' || tier === 'LIFETIME'
      ? null
      : Number.isFinite(rawDur) && rawDur >= 1
        ? Math.min(3650, Math.floor(rawDur))
        : 30;
  const expiresAtMs = durationDays !== null ? nowMs + durationDays * DAY_MS : null;
  const rawMaxDev = Number(params.maxDevices);
  const limits = getTierLimits(
    tier,
    Number.isFinite(rawMaxDev) && rawMaxDev >= 1 ? Math.floor(rawMaxDev) : null,
  );
  const notes = String(params.notes || `Granted by ${params.adminEmail}`).trim().slice(0, 200);

  await env.DB.prepare(
    `INSERT INTO user_licenses (user_id, tier, status, source, max_devices, started_at_ms, expires_at_ms, last_key_id, notes, updated_at_ms)
     VALUES (?, ?, 'ACTIVE', 'ADMIN_GRANT', ?, ?, ?, NULL, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       tier = excluded.tier,
       status = 'ACTIVE',
       source = 'ADMIN_GRANT',
       max_devices = excluded.max_devices,
       started_at_ms = excluded.started_at_ms,
       expires_at_ms = excluded.expires_at_ms,
       last_key_id = NULL,
       notes = excluded.notes,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(userRow.id, tier, limits.maxDevices, nowMs, expiresAtMs, notes, nowMs)
    .run();

  await appendLicenseAudit(env, {
    userId: userRow.id,
    actorEmail: params.adminEmail,
    eventType: 'PLAN_GRANTED',
    summary: `Granted ${tier}${durationDays ? ` (${durationDays}d)` : ''} to ${userRow.email}`,
    metadata: { targetUserId: userRow.id, targetEmail: userRow.email, tier, durationDays, maxDevices: limits.maxDevices },
    nowMs,
  });

  return {
    status: 200,
    body: {
      ok: true,
      userId: userRow.id,
      email: userRow.email,
      tier,
      status: 'ACTIVE',
      maxDevices: limits.maxDevices,
      expiresAtMs,
      notes,
    },
  };
}

/**
 * Atomically activates or stacks a paid commercial plan (`PRO` | `INSTITUTIONAL` | `LIFETIME`)
 * after a cryptographically verified Razorpay or Stripe payment succeeds.
 * Uses strict D1 reads + optimistic CAS retry to prevent lost-update day wipes or suspension clobbers,
 * preserves active higher/LIFETIME tiers, stacks days on same-tier renewals, and writes an audit log.
 */
export async function activatePaidEntitlementForUser(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    provider: 'razorpay' | 'stripe';
    orderId: string;
    invoiceNumber: string;
    planCode: string;
    tier: Exclude<LicenseTier, 'FREE'>;
    durationDays: number | null;
    amountMinor: number;
    currency: string;
    providerPaymentId?: string | null;
    nowMs?: number;
  },
): Promise<{
  ok: boolean;
  activated: boolean;
  suspended?: boolean;
  keptHigherTier?: boolean;
  tier: LicenseTier;
  expiresAtMs: number | null;
  priorTier?: LicenseTier | null;
  priorExpiresAtMs?: number | null;
  proratedFromLiteDays?: number;
  error?: string;
}> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const targetTier = params.tier;
  const sourceLabel = params.provider === 'razorpay' ? 'RAZORPAY' : 'STRIPE';
  const notes = `${sourceLabel} ${params.invoiceNumber} (${params.planCode})`;

  const rawDur = params.durationDays;
  const durationDays =
    targetTier === 'LIFETIME'
      ? null
      : typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur >= 1
        ? Math.min(3650, Math.floor(rawDur))
        : 30;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing = await loadRawUserLicenseStrict(env, params.userId);

    if (existing && String(existing.status).toUpperCase() === 'SUSPENDED') {
      await appendLicenseAudit(env, {
        userId: params.userId,
        actorEmail: params.email,
        eventType: 'PAYMENT_BLOCKED_SUSPENDED',
        summary: `Payment ${params.invoiceNumber} received for suspended account; manual review required`,
        metadata: {
          orderId: params.orderId,
          provider: params.provider,
          planCode: params.planCode,
          amountMinor: params.amountMinor,
          currency: params.currency,
        },
        nowMs,
      });
      return {
        ok: false,
        activated: false,
        suspended: true,
        tier: normalizeLicenseTier(existing.tier),
        expiresAtMs: existing.expires_at_ms,
        error: 'Account is suspended; payment flagged for manual review.',
      };
    }

    const existingTier = existing ? normalizeLicenseTier(existing.tier) : 'FREE';
    const existingActive = Boolean(
      existing &&
        existing.status === 'ACTIVE' &&
        existingTier !== 'FREE' &&
        (existing.expires_at_ms === null || existing.expires_at_ms > nowMs),
    );

    // Never silently downgrade an active higher tier OR overwrite an existing LIFETIME grant
    if (existingActive && (TIER_RANK[existingTier] > TIER_RANK[targetTier] || existingTier === 'LIFETIME')) {
      await appendLicenseAudit(env, {
        userId: params.userId,
        actorEmail: params.email,
        eventType: 'PAYMENT_HIGHER_TIER_KEPT',
        summary: `Payment ${params.invoiceNumber} (${targetTier}) kept active ${existingTier} plan`,
        metadata: {
          orderId: params.orderId,
          provider: params.provider,
          planCode: params.planCode,
          existingTier,
          targetTier,
        },
        nowMs,
      });
      return {
        ok: true,
        activated: false,
        keptHigherTier: true,
        tier: existingTier,
        expiresAtMs: existing?.expires_at_ms ?? null,
      };
    }

    let nextExpiresAtMs: number | null = null;
    let proratedFromLiteDays = 0;
    let priorTier: LicenseTier | null = null;
    let priorExpiresAtMs: number | null = null;

    if (targetTier !== 'LIFETIME' && durationDays !== null) {
      if (existingActive && existingTier === targetTier && existing?.expires_at_ms && existing.expires_at_ms > nowMs) {
        nextExpiresAtMs = existing.expires_at_ms + durationDays * DAY_MS;
      } else if (
        existingActive &&
        existingTier === 'LITE' &&
        targetTier === 'PRO' &&
        existing?.expires_at_ms &&
        existing.expires_at_ms > nowMs
      ) {
        // Preserve remaining paid LITE days proportionally (₹399 / ₹899 ratio) AND record prior Lite state
        // so refunding the PRO upgrade within 7 days cleanly restores the user's paid LITE plan!
        priorTier = 'LITE';
        priorExpiresAtMs = existing.expires_at_ms;
        const remainingLiteDays = (existing.expires_at_ms - nowMs) / DAY_MS;
        proratedFromLiteDays = Math.max(0, Math.floor(remainingLiteDays * (399 / 899)));
        nextExpiresAtMs = nowMs + (durationDays + proratedFromLiteDays) * DAY_MS;
      } else {
        nextExpiresAtMs = nowMs + durationDays * DAY_MS;
      }
    }

    const resolvedLimits = getTierLimits(targetTier, null);
    const nextMaxDevices =
      existingActive &&
      existingTier === targetTier &&
      typeof existing?.max_devices === 'number' &&
      existing.max_devices > resolvedLimits.maxDevices
        ? existing.max_devices
        : resolvedLimits.maxDevices;
    const nextStartedAtMs =
      existingActive && existingTier === targetTier && existing?.started_at_ms
        ? existing.started_at_ms
        : nowMs;
    const nextUpdatedAtMs = existing && existing.updated_at_ms >= nowMs ? existing.updated_at_ms + 1 : nowMs;

    let committed = false;
    if (existing) {
      const updRes = await env.DB.prepare(
        `UPDATE user_licenses
         SET tier = ?, status = 'ACTIVE', source = ?, max_devices = ?, started_at_ms = ?,
             expires_at_ms = ?, last_key_id = ?, notes = ?, updated_at_ms = ?
         WHERE user_id = ? AND updated_at_ms = ? AND status != 'SUSPENDED'`,
      )
        .bind(
          targetTier,
          sourceLabel,
          nextMaxDevices,
          nextStartedAtMs,
          nextExpiresAtMs,
          params.orderId,
          notes,
          nextUpdatedAtMs,
          params.userId,
          existing.updated_at_ms,
        )
        .run();
      const changes = Number((updRes?.meta as { changes?: number } | undefined)?.changes ?? 0);
      committed = Boolean(updRes?.success && changes === 1);
    } else {
      const insRes = await env.DB.prepare(
        `INSERT OR IGNORE INTO user_licenses
           (user_id, tier, status, source, max_devices, started_at_ms, expires_at_ms, last_key_id, notes, updated_at_ms)
         VALUES (?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          params.userId,
          targetTier,
          sourceLabel,
          nextMaxDevices,
          nextStartedAtMs,
          nextExpiresAtMs,
          params.orderId,
          notes,
          nextUpdatedAtMs,
        )
        .run();
      const changes = Number((insRes?.meta as { changes?: number } | undefined)?.changes ?? 0);
      committed = Boolean(insRes?.success && changes === 1);
    }

    if (!committed) {
      continue;
    }

    await appendLicenseAudit(env, {
      userId: params.userId,
      actorEmail: params.email,
      eventType: 'PAYMENT_ACTIVATED',
      summary: `Activated ${targetTier}${durationDays ? ` (${durationDays}d)` : ' (Lifetime)'} via ${sourceLabel} ${params.invoiceNumber}`,
      metadata: {
        orderId: params.orderId,
        invoiceNumber: params.invoiceNumber,
        provider: params.provider,
        providerPaymentId: params.providerPaymentId || null,
        planCode: params.planCode,
        tier: targetTier,
        durationDays,
        amountMinor: params.amountMinor,
        currency: params.currency,
        expiresAtMs: nextExpiresAtMs,
      },
      nowMs,
    });

    return {
      ok: true,
      activated: true,
      tier: targetTier,
      expiresAtMs: nextExpiresAtMs,
      ...(priorTier ? { priorTier, priorExpiresAtMs, proratedFromLiteDays } : {}),
    };
  }

  throw new Error('Concurrent license update conflict; retry activation.');
}

/**
 * Safely handles a full refund or chargeback dispute on a paid billing order:
 *  - Uses a 3-attempt optimistic CAS retry loop so concurrent license mutations NEVER silently drop a refund.
 *  - If refunding a PRO upgrade that replaced an active LITE plan (with `priorTier === 'LITE'` & valid `priorExpiresAtMs`),
 *    cleanly restores the user's paid LITE entitlement instead of destroying it to FREE!
 *  - Otherwise subtracts the refunded order's exact duration (+ any prorated bonus days) from `expires_at_ms`.
 *  - Voluntary `PAYMENT_REFUNDED` downgrades cleanly to `FREE / ACTIVE` (preserving Free account health);
 *    chargeback disputes (`PAYMENT_DISPUTED`) set `FREE / REVOKED`.
 */
export async function revokeEntitlementForRefundedOrder(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    provider: 'razorpay' | 'stripe';
    orderId: string;
    invoiceNumber: string;
    orderTier: Exclude<LicenseTier, 'FREE'>;
    orderDurationDays: number | null;
    priorTier?: LicenseTier | null;
    priorExpiresAtMs?: number | null;
    proratedFromLiteDays?: number;
    reason: string;
    eventType: 'PAYMENT_REFUNDED' | 'PAYMENT_DISPUTED';
    nowMs?: number;
  },
): Promise<{ downgraded: boolean; downgradedToFree: boolean; restoredTier?: LicenseTier | null; adjustedExpiryMs: number | null }> {
  await ensureLicenseSchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const refundNote = `${params.eventType}: ${params.invoiceNumber} (${params.reason})`.slice(0, 200);
  const freeStatus: LicenseStatus = params.eventType === 'PAYMENT_DISPUTED' ? 'REVOKED' : 'ACTIVE';

  let downgraded = false;
  let downgradedToFree = false;
  let restoredTier: LicenseTier | null = null;
  let adjustedExpiryMs: number | null = null;
  let committed = false;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing = await loadRawUserLicenseStrict(env, params.userId);
    const existingTier = existing ? normalizeLicenseTier(existing.tier) : 'FREE';
    adjustedExpiryMs = existing?.expires_at_ms ?? null;

    if (!existing || existing.status !== 'ACTIVE') {
      committed = true;
      break;
    }

    const nextUpdatedAtMs = existing.updated_at_ms >= nowMs ? existing.updated_at_ms + 1 : nowMs;
    const canRestorePriorLite = Boolean(
      params.orderTier === 'PRO' &&
        params.priorTier === 'LITE' &&
        typeof params.priorExpiresAtMs === 'number' &&
        params.priorExpiresAtMs > nowMs,
    );

    if (
      params.orderTier !== 'LIFETIME' &&
      existingTier === params.orderTier &&
      typeof params.orderDurationDays === 'number' &&
      Number.isFinite(params.orderDurationDays) &&
      params.orderDurationDays > 0 &&
      typeof existing.expires_at_ms === 'number' &&
      existing.expires_at_ms > nowMs
    ) {
      const bonusDays = Math.max(0, Math.floor(params.proratedFromLiteDays || 0));
      const subtractDays = Math.min(3650, Math.floor(params.orderDurationDays) + bonusDays);
      const remainingExpiryMs = existing.expires_at_ms - subtractDays * DAY_MS;

      if (remainingExpiryMs > nowMs) {
        const updRes = await env.DB.prepare(
          `UPDATE user_licenses
           SET expires_at_ms = ?, notes = ?, updated_at_ms = ?
           WHERE user_id = ? AND updated_at_ms = ?`,
        )
          .bind(remainingExpiryMs, refundNote, nextUpdatedAtMs, params.userId, existing.updated_at_ms)
          .run();
        const changes = Number((updRes?.meta as { changes?: number } | undefined)?.changes ?? 0);
        if (changes > 0) {
          downgraded = true;
          adjustedExpiryMs = remainingExpiryMs;
          committed = true;
          break;
        }
        continue; // CAS conflict — retry
      }

      if (canRestorePriorLite && params.priorExpiresAtMs) {
        const liteLimits = getTierLimits('LITE');
        const updRes = await env.DB.prepare(
          `UPDATE user_licenses
           SET tier = ?, status = 'ACTIVE', source = ?, max_devices = ?, started_at_ms = ?,
               expires_at_ms = ?, last_key_id = ?, notes = ?, updated_at_ms = ?
           WHERE user_id = ? AND updated_at_ms = ? AND status != 'SUSPENDED'`,
        )
          .bind(
            'LITE',
            existing.source || 'RESTORED_LITE',
            liteLimits.maxDevices,
            existing.started_at_ms,
            params.priorExpiresAtMs,
            existing.last_key_id,
            `Restored LITE after ${refundNote}`.slice(0, 200),
            nextUpdatedAtMs,
            params.userId,
            existing.updated_at_ms,
          )
          .run();
        const changes = Number((updRes?.meta as { changes?: number } | undefined)?.changes ?? 0);
        if (changes > 0) {
          downgraded = true;
          downgradedToFree = false;
          restoredTier = 'LITE';
          adjustedExpiryMs = params.priorExpiresAtMs;
          committed = true;
          break;
        }
        continue; // CAS conflict — retry
      }

      const freeLimits = getTierLimits('FREE');
      const updRes = await env.DB.prepare(
        `UPDATE user_licenses
         SET tier = 'FREE', status = ?, max_devices = ?, expires_at_ms = ?, notes = ?, updated_at_ms = ?
         WHERE user_id = ? AND updated_at_ms = ?`,
      )
        .bind(freeStatus, freeLimits.maxDevices, nowMs, refundNote, nextUpdatedAtMs, params.userId, existing.updated_at_ms)
        .run();
      const changes = Number((updRes?.meta as { changes?: number } | undefined)?.changes ?? 0);
      if (changes > 0) {
        downgraded = true;
        downgradedToFree = true;
        adjustedExpiryMs = nowMs;
        committed = true;
        break;
      }
      continue; // CAS conflict — retry
    } else if (existingTier === params.orderTier && existing.last_key_id === params.orderId) {
      const freeLimits = getTierLimits('FREE');
      const updRes = await env.DB.prepare(
        `UPDATE user_licenses
         SET tier = 'FREE', status = ?, max_devices = ?, expires_at_ms = ?, notes = ?, updated_at_ms = ?
         WHERE user_id = ? AND last_key_id = ?`,
      )
        .bind(freeStatus, freeLimits.maxDevices, nowMs, refundNote, nextUpdatedAtMs, params.userId, params.orderId)
        .run();
      const changes = Number((updRes?.meta as { changes?: number } | undefined)?.changes ?? 0);
      if (changes > 0) {
        downgraded = true;
        downgradedToFree = true;
        adjustedExpiryMs = nowMs;
        committed = true;
        break;
      }
      continue;
    } else {
      // Order is for a different/lower tier that is no longer active — preserve current higher entitlement
      committed = true;
      break;
    }
  }

  if (!committed) {
    throw new Error('Concurrent license update conflict during refund; retry revocation.');
  }

  if (downgradedToFree) {
    await env.DB.prepare(
      `UPDATE license_device_leases SET revoked_at_ms = ? WHERE user_id = ? AND revoked_at_ms IS NULL`,
    )
      .bind(nowMs, params.userId)
      .run()
      .catch(() => {});
  }

  await appendLicenseAudit(env, {
    userId: params.userId,
    actorEmail: params.email,
    eventType: params.eventType,
    summary: `${params.eventType} for ${params.invoiceNumber} (${params.provider})${
      downgradedToFree
        ? ' — entitlement downgraded to FREE'
        : downgraded
          ? ' — refunded duration deducted cleanly'
          : ' — active higher/separate plan preserved'
    }`,
    metadata: {
      orderId: params.orderId,
      invoiceNumber: params.invoiceNumber,
      provider: params.provider,
      orderTier: params.orderTier,
      orderDurationDays: params.orderDurationDays,
      reason: params.reason,
      downgraded,
      downgradedToFree,
      adjustedExpiryMs,
    },
    nowMs,
  });

  return { downgraded, downgradedToFree, restoredTier, adjustedExpiryMs };
}

/**
 * Scheduled 6-hour maintenance cleanup for commercial licensing tables:
 *  - Expires stale idle device seats (> 14 days without heartbeat)
 *  - Deletes old revoked device lease tombstones (> 30 days)
 *  - Deletes old licensing audit events (> 180 days)
 */
export async function pruneCommercialLicensingTables(
  db: WorkerEnv['DB'],
  nowMs = Date.now(),
): Promise<{ prunedIdleLeases: number; prunedRevokedLeases: number; prunedAuditRows: number }> {
  const idleCutoff = nowMs - DEVICE_LEASE_IDLE_TTL_MS;
  const revokedCutoff = nowMs - REVOKED_LEASE_RETENTION_MS;
  const auditCutoff = nowMs - AUDIT_RETENTION_MS;
  let prunedIdleLeases = 0;
  let prunedRevokedLeases = 0;
  let prunedAuditRows = 0;
  try {
    const r1 = await db
      .prepare('DELETE FROM license_device_leases WHERE revoked_at_ms IS NULL AND last_heartbeat_at_ms < ?')
      .bind(idleCutoff)
      .run();
    prunedIdleLeases = Number((r1?.meta as { changes?: number } | undefined)?.changes ?? 0);
  } catch {
    // Table may not exist yet
  }
  try {
    const r2 = await db
      .prepare('DELETE FROM license_device_leases WHERE revoked_at_ms IS NOT NULL AND revoked_at_ms < ?')
      .bind(revokedCutoff)
      .run();
    prunedRevokedLeases = Number((r2?.meta as { changes?: number } | undefined)?.changes ?? 0);
  } catch {
    // ignore
  }
  try {
    const r3 = await db
      .prepare('DELETE FROM license_audit_events WHERE created_at_ms < ?')
      .bind(auditCutoff)
      .run();
    prunedAuditRows = Number((r3?.meta as { changes?: number } | undefined)?.changes ?? 0);
  } catch {
    // ignore
  }
  return { prunedIdleLeases, prunedRevokedLeases, prunedAuditRows };
}
