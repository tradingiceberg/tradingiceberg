/**
 * Multi-Broker BYO ("Connect Your Own Indian Broker") Encrypted Vault & Direct Login Engine
 * for Insiderview Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Supported Indian Brokers (8):
 *  1. Dhan        (DhanHQ API v2 — Client ID + Access Token / Direct Dhan Portal)
 *  2. Upstox      (Upstox API v2 — Direct OAuth Login + Code Exchange / Manual Access Token)
 *  3. FYERS       (FYERS API v3 — Direct OAuth Login + Auth Code Exchange / Manual Token)
 *  4. Zerodha     (Kite Connect v3 — Direct Kite OAuth Login + Request Token Checksum / Manual Token)
 *  5. Groww       (Groww Trade API — Direct Portal + API Key / Secret / Access Token)
 *  6. Samco       (StockNote API — Direct UserID + Password + YOB Live Login / Manual Session Token)
 *  7. 5paisa      (XStream OpenAPI — Direct OAuth Login + Request Token / Manual Access Token)
 *  8. Sahi        (Sahi Trading API — Direct Portal + Client ID / API Key / Access Token)
 *
 * Security:
 *  - Every user's broker credentials/tokens are encrypted at rest with AES-256-GCM
 *    using a per-user derived 256-bit key (`SHA-256(JWT_SECRET + "::user-broker-vault::" + userId)`).
 *  - Raw secrets/tokens are NEVER returned to any client response — only masked labels & live status.
 */

import type { CloudQuoteResponse, D1DatabaseLike, WorkerEnv } from './types';
import { resolveFyersSymbolFromCloud } from './fyersCentral';
import {
  buildPersonalBrokerOptionChainSnapshot,
  computeDte,
  createUnavailableOptionChain,
  formatExpiryReadable,
  normalizeOptionUnderlying,
  parseNseExpiryMs,
  type EdgeOptionChainSnapshot,
  type PersonalOptionLegRawInput,
} from './optionsScannerProxy';

export type IndianBrokerId =
  | 'dhan'
  | 'upstox'
  | 'fyers'
  | 'zerodha'
  | 'groww'
  | 'samco'
  | 'fivepaisa'
  | 'sahi'
  | 'angelone'
  | 'motilal';

export interface BrokerFieldSpec {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  requiredForManual?: boolean;
  requiredForOAuth?: boolean;
}

export interface IndianBrokerDescriptor {
  id: IndianBrokerId;
  name: string;
  shortName: string;
  apiLabel: string;
  accentColor: string;
  supportsDirectOAuth: boolean;
  oauthHint: string;
  portalUrl: string;
  codeParamName: string;
  fields: BrokerFieldSpec[];
}

export const INDIAN_BROKER_CATALOG: readonly IndianBrokerDescriptor[] = [
  {
    id: 'dhan',
    name: 'Dhan',
    shortName: 'Dhan',
    apiLabel: 'DhanHQ API v2',
    accentColor: '#00D09C',
    supportsDirectOAuth: true,
    oauthHint: 'Open DhanHQ Web -> generate/copy your 24h Access Token & Client ID, or log in directly.',
    portalUrl: 'https://web.dhan.co/index/profile/dhan-hq-trading-api',
    codeParamName: 'access_token',
    fields: [
      { key: 'clientId', label: 'Dhan Client ID', placeholder: 'e.g. 1100123456', requiredForManual: true },
      { key: 'accessToken', label: 'DhanHQ Access Token', placeholder: 'Paste JWT access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'upstox',
    name: 'Upstox',
    shortName: 'Upstox',
    apiLabel: 'Upstox API v2',
    accentColor: '#8B5CF6',
    supportsDirectOAuth: true,
    oauthHint: 'Enter API Key & Secret, tap Direct Login with Upstox, then paste the redirected URL or auth code.',
    portalUrl: 'https://account.upstox.com/developer/apps',
    codeParamName: 'code',
    fields: [
      { key: 'apiKey', label: 'Upstox API Key', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx', requiredForOAuth: true },
      { key: 'apiSecret', label: 'Upstox API Secret', placeholder: 'App secret key', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Optional if using Direct OAuth', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'fyers',
    name: 'FYERS',
    shortName: 'FYERS',
    apiLabel: 'FYERS API v3',
    accentColor: '#2962FF',
    supportsDirectOAuth: true,
    oauthHint: 'Enter App ID (e.g. XXXXX-100) & Secret, tap Direct Login with FYERS, and paste the auth_code or URL.',
    portalUrl: 'https://myapi.fyers.in/dashboard',
    codeParamName: 'auth_code',
    fields: [
      { key: 'appId', label: 'FYERS App ID', placeholder: 'e.g. XXXXXXXXXX-100', requiredForManual: true, requiredForOAuth: true },
      { key: 'secretKey', label: 'FYERS Secret Key', placeholder: 'App secret key', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Optional if using Direct OAuth', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'zerodha',
    name: 'Zerodha (Kite)',
    shortName: 'Zerodha',
    apiLabel: 'Kite Connect v3',
    accentColor: '#FF5722',
    supportsDirectOAuth: true,
    oauthHint: 'Enter Kite API Key & Secret, tap Direct Login with Zerodha, then paste the redirected URL or request_token.',
    portalUrl: 'https://developers.kite.trade/apps',
    codeParamName: 'request_token',
    fields: [
      { key: 'apiKey', label: 'Kite API Key', placeholder: 'e.g. kite_api_key', requiredForManual: true, requiredForOAuth: true },
      { key: 'apiSecret', label: 'Kite API Secret', placeholder: 'App secret (for OAuth exchange)', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Optional if using Direct OAuth', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'groww',
    name: 'Groww',
    shortName: 'Groww',
    apiLabel: 'Groww Trade API',
    accentColor: '#10B981',
    supportsDirectOAuth: true,
    oauthHint: 'Open Groww Trade API console to generate your API Key & Access Token, then connect below.',
    portalUrl: 'https://groww.in/trade-api',
    codeParamName: 'access_token',
    fields: [
      { key: 'clientId', label: 'Groww Client / UCC ID', placeholder: 'Optional account label' },
      { key: 'apiKey', label: 'Groww API Key', placeholder: 'Paste API key', requiredForManual: true },
      { key: 'accessToken', label: 'Groww Access Token', placeholder: 'Paste API access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'samco',
    name: 'Samco',
    shortName: 'Samco',
    apiLabel: 'StockNote API',
    accentColor: '#F59E0B',
    supportsDirectOAuth: true,
    oauthHint: 'Sign in directly with your Samco Client ID, Password & Year of Birth to fetch a live StockNote session token.',
    portalUrl: 'https://developers.stocknote.com/',
    codeParamName: 'sessionToken',
    fields: [
      { key: 'userId', label: 'Samco Client ID', placeholder: 'e.g. DP12345', requiredForManual: true, requiredForOAuth: true },
      { key: 'password', label: 'Samco Password (Direct Login)', placeholder: 'Used once to mint session token', secret: true, requiredForOAuth: true },
      { key: 'yob', label: 'Year of Birth (YYYY)', placeholder: 'e.g. 1995', requiredForOAuth: true },
      { key: 'sessionToken', label: 'Session Token (Manual)', placeholder: 'Optional if using Direct Login', secret: true },
    ],
  },
  {
    id: 'fivepaisa',
    name: '5paisa',
    shortName: '5paisa',
    apiLabel: '5paisa XStream API',
    accentColor: '#EF4444',
    supportsDirectOAuth: true,
    oauthHint: 'Enter 5paisa Vendor/App Key, tap Direct Login with 5paisa, or connect manually with Client Code & Access Token.',
    portalUrl: 'https://www.5paisa.com/developerapi',
    codeParamName: 'RequestToken',
    fields: [
      { key: 'clientCode', label: '5paisa Client Code', placeholder: 'e.g. 50123456', requiredForManual: true },
      { key: 'appKey', label: '5paisa Vendor / App Key', placeholder: 'API Vendor Key', requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Paste XStream access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'sahi',
    name: 'Sahi',
    shortName: 'Sahi',
    apiLabel: 'Sahi Trading API',
    accentColor: '#06B6D4',
    supportsDirectOAuth: true,
    oauthHint: 'Open Sahi account portal to copy your Client ID & API Access Token for direct connection.',
    portalUrl: 'https://sahi.com',
    codeParamName: 'access_token',
    fields: [
      { key: 'clientId', label: 'Sahi Client ID', placeholder: 'e.g. SH12345', requiredForManual: true },
      { key: 'apiKey', label: 'Sahi API Key', placeholder: 'Paste API key' },
      { key: 'accessToken', label: 'Sahi Access Token', placeholder: 'Paste access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'angelone',
    name: 'Angel One',
    shortName: 'Angel One',
    apiLabel: 'SmartAPI',
    accentColor: '#2563EB',
    supportsDirectOAuth: true,
    oauthHint: 'Sign in with Angel One Client Code, SmartAPI Key, MPIN & 6-digit TOTP (never stored), or paste a live JWT token.',
    portalUrl: 'https://smartapi.angelbroking.com/',
    codeParamName: 'jwtToken',
    fields: [
      { key: 'clientId', label: 'Angel One Client Code', placeholder: 'e.g. A123456', requiredForManual: true, requiredForOAuth: true },
      { key: 'apiKey', label: 'SmartAPI Key', placeholder: 'SmartAPI Private Key', requiredForManual: true, requiredForOAuth: true },
      { key: 'password', label: 'MPIN / Password (Direct Login)', placeholder: 'Used once to mint JWT', secret: true, requiredForOAuth: true },
      { key: 'totp', label: '6-Digit TOTP (Authenticator)', placeholder: 'e.g. 123456', requiredForOAuth: true },
      { key: 'accessToken', label: 'SmartAPI JWT Token (Manual)', placeholder: 'Optional if using Direct Login', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'motilal',
    name: 'Motilal Oswal',
    shortName: 'Motilal Oswal',
    apiLabel: 'MOFSL Open API',
    accentColor: '#F59E0B',
    supportsDirectOAuth: true,
    oauthHint: 'Sign in with Motilal Oswal Client ID, API Key, Password & 2FA/TOTP (never stored), or paste a live AuthToken.',
    portalUrl: 'https://invest.motilaloswal.com/',
    codeParamName: 'AuthToken',
    fields: [
      { key: 'clientId', label: 'MOFSL Client ID', placeholder: 'e.g. MO12345', requiredForManual: true, requiredForOAuth: true },
      { key: 'apiKey', label: 'MOFSL API Key', placeholder: 'Open API Key', requiredForManual: true, requiredForOAuth: true },
      { key: 'password', label: 'MOFSL Password (Direct Login)', placeholder: 'Used once to mint token', secret: true, requiredForOAuth: true },
      { key: 'totp', label: '2FA / TOTP (DOB DD/MM/YYYY or OTP)', placeholder: 'e.g. 123456 or 01/01/1995', requiredForOAuth: true },
      { key: 'accessToken', label: 'AuthToken (Manual)', placeholder: 'Optional if using Direct Login', secret: true, requiredForManual: true },
    ],
  },
];

const BROKER_MAP = new Map<IndianBrokerId, IndianBrokerDescriptor>(
  INDIAN_BROKER_CATALOG.map((b) => [b.id, b]),
);

export function isValidIndianBrokerId(raw: string): raw is IndianBrokerId {
  return BROKER_MAP.has(raw as IndianBrokerId);
}

export function getIndianBrokerDescriptor(id: string): IndianBrokerDescriptor | null {
  return BROKER_MAP.get(id as IndianBrokerId) ?? null;
}

export interface UserBrokerConnectionView {
  brokerId: IndianBrokerId;
  name: string;
  shortName: string;
  apiLabel: string;
  accentColor: string;
  connected: boolean;
  verified: boolean;
  isPrimary: boolean;
  connectMode: 'oauth' | 'manual' | null;
  clientLabel: string | null;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

export type BrokerFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const initializedUserBrokerDbs = new WeakSet<object>();

export async function ensureUserBrokersSchema(db: D1DatabaseLike | null | undefined): Promise<void> {
  if (!db || initializedUserBrokerDbs.has(db)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_broker_connections (
        user_id TEXT NOT NULL,
        broker_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'connected',
        verified INTEGER NOT NULL DEFAULT 0,
        is_primary INTEGER NOT NULL DEFAULT 0,
        connect_mode TEXT NOT NULL DEFAULT 'manual',
        client_label TEXT NOT NULL DEFAULT '',
        encrypted_payload TEXT NOT NULL,
        token_expires_at_ms INTEGER,
        connected_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (user_id, broker_id)
      )`,
    ),
  ]);
  initializedUserBrokerDbs.add(db);
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function getVaultEncryptionMode(env: WorkerEnv): 'dedicated_vmk' | 'legacy_jwt_fallback' {
  return String(env.VAULT_MASTER_KEY || '').trim().length >= 16
    ? 'dedicated_vmk'
    : 'legacy_jwt_fallback';
}

async function computeVaultKeyFingerprint(secret: string): Promise<string> {
  const hex = await sha256Hex(`iv-vault-kid-v3:${secret}`);
  return hex.slice(0, 8);
}

async function deriveVaultAesKeyHkdf(
  secret: string,
  saltLabel: string,
  infoLabel: string,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HKDF' }, false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(saltLabel),
      info: encoder.encode(infoLabel),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function deriveLegacyVaultAesKeyFromSecret(
  secret: string,
  domain: string,
  userId: string,
): Promise<CryptoKey> {
  const material = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`${secret}::${domain}::${userId}`),
  );
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function normalizeVaultBrokerScope(brokerId?: string): string {
  const clean = String(brokerId || 'default').trim().toLowerCase();
  return clean || 'default';
}

/**
 * Encrypts per-user broker/exchange credentials using AES-256-GCM.
 * - Tier 3 Audited (v3): uses WebCrypto HKDF-SHA256 with dedicated `VAULT_MASTER_KEY`,
 *   embeds a non-secret 8-hex key-ID (`v3:<kid8>:...`) for zero-downtime rotation detection,
 *   and binds AAD to both `userId` and `brokerId` (blocking cross-row / cross-broker swap attacks).
 * - Fails loudly if `VAULT_MASTER_KEY` is explicitly provided but dangerously short (< 16 chars).
 * - Falls back to `v1:` (`JWT_SECRET`) only when `VAULT_MASTER_KEY` is unset.
 */
export async function encryptBrokerCredentials(
  env: WorkerEnv,
  userId: string,
  payload: Record<string, unknown>,
  brokerId?: string,
): Promise<string> {
  const vmk = String(env.VAULT_MASTER_KEY || '').trim();
  if (vmk.length > 0 && vmk.length < 16) {
    throw new Error('Server VAULT_MASTER_KEY is too short (minimum 16 characters required).');
  }
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);
  const plain = encoder.encode(JSON.stringify(payload));
  const brokerScope = normalizeVaultBrokerScope(brokerId);

  if (vmk.length >= 16) {
    const kid = await computeVaultKeyFingerprint(vmk);
    const key = await deriveVaultAesKeyHkdf(
      vmk,
      'insiderview-broker-vault-hkdf-salt-v3',
      `user-broker-vault-v3|${userId}|${brokerScope}`,
    );
    const aad = encoder.encode(`iv-broker-vault-v3:${userId}:${brokerScope}`);
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain);
    return `v3:${kid}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
  }

  const jwtSecret = String(env.JWT_SECRET || '').trim();
  if (jwtSecret.length < 16) {
    throw new Error('Server VAULT_MASTER_KEY or JWT_SECRET is not configured.');
  }
  const key = await deriveLegacyVaultAesKeyFromSecret(jwtSecret, 'user-broker-vault-v1', userId);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return `v1:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
}

export function needsVaultReEncryption(env: WorkerEnv, encoded: string): boolean {
  const vmk = String(env.VAULT_MASTER_KEY || '').trim();
  if (vmk.length < 16) return false;
  return !String(encoded || '').startsWith('v3:');
}

export interface DecryptedBrokerCredentialsResult {
  data: Record<string, unknown> | null;
  needsReEncrypt: boolean;
}

/**
 * Decrypts per-user broker/exchange credentials with zero-downtime key rotation and
 * signals `needsReEncrypt` whenever an older format (`v1:`, `v2:vmk:`) OR previous rotation
 * key (`VAULT_MASTER_KEY_PREV`) was used so callers can lazily upgrade via Compare-And-Swap.
 */
export async function decryptBrokerCredentialsDetailed(
  env: WorkerEnv,
  userId: string,
  encoded: string,
  brokerId?: string,
): Promise<DecryptedBrokerCredentialsResult> {
  const raw = String(encoded || '');
  const parts = raw.split(':');
  const vmk = String(env.VAULT_MASTER_KEY || '').trim();
  const vmkPrev = String(env.VAULT_MASTER_KEY_PREV || '').trim();
  const jwtSecret = String(env.JWT_SECRET || '').trim();
  const brokerScope = normalizeVaultBrokerScope(brokerId);

  if (parts.length === 4 && parts[0] === 'v3') {
    let iv: Uint8Array<ArrayBuffer>;
    let cipher: Uint8Array<ArrayBuffer>;
    try {
      iv = base64ToBytes(parts[2]);
      cipher = base64ToBytes(parts[3]);
    } catch {
      return { data: null, needsReEncrypt: false };
    }
    const aad = encoder.encode(`iv-broker-vault-v3:${userId}:${brokerScope}`);
    const attempts: Array<{ secret: string; isPrev: boolean }> = [];
    if (vmk.length >= 16) attempts.push({ secret: vmk, isPrev: false });
    if (vmkPrev.length >= 16 && vmkPrev !== vmk) attempts.push({ secret: vmkPrev, isPrev: true });

    for (const { secret, isPrev } of attempts) {
      try {
        const key = await deriveVaultAesKeyHkdf(
          secret,
          'insiderview-broker-vault-hkdf-salt-v3',
          `user-broker-vault-v3|${userId}|${brokerScope}`,
        );
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, cipher);
        const parsed = JSON.parse(decoder.decode(plainBuf)) as Record<string, unknown>;
        return { data: parsed, needsReEncrypt: isPrev && vmk.length >= 16 };
      } catch {
        // Try next candidate rotation key
      }
    }
    return { data: null, needsReEncrypt: false };
  }

  if (parts.length === 4 && parts[0] === 'v2' && parts[1] === 'vmk') {
    let iv: Uint8Array<ArrayBuffer>;
    let cipher: Uint8Array<ArrayBuffer>;
    try {
      iv = base64ToBytes(parts[2]);
      cipher = base64ToBytes(parts[3]);
    } catch {
      return { data: null, needsReEncrypt: false };
    }
    const aad = encoder.encode(`iv-broker-vault-v2:${userId}`);
    const candidates = [vmk, vmkPrev].filter((s) => s.length >= 16);
    for (const secret of candidates) {
      try {
        const key = await deriveLegacyVaultAesKeyFromSecret(secret, 'user-broker-vault-v2-vmk', userId);
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, cipher);
        const parsed = JSON.parse(decoder.decode(plainBuf)) as Record<string, unknown>;
        return { data: parsed, needsReEncrypt: vmk.length >= 16 };
      } catch {
        // Try next candidate rotation key
      }
    }
    return { data: null, needsReEncrypt: false };
  }

  if (parts.length === 3 && parts[0] === 'v1') {
    let iv: Uint8Array<ArrayBuffer>;
    let cipher: Uint8Array<ArrayBuffer>;
    try {
      iv = base64ToBytes(parts[1]);
      cipher = base64ToBytes(parts[2]);
    } catch {
      return { data: null, needsReEncrypt: false };
    }
    const candidates = [jwtSecret, vmk, vmkPrev].filter((s) => s.length >= 16);
    for (const secret of candidates) {
      try {
        const key = await deriveLegacyVaultAesKeyFromSecret(secret, 'user-broker-vault-v1', userId);
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
        const parsed = JSON.parse(decoder.decode(plainBuf)) as Record<string, unknown>;
        return { data: parsed, needsReEncrypt: vmk.length >= 16 };
      } catch {
        // Try next candidate key
      }
    }
  }
  return { data: null, needsReEncrypt: false };
}

/**
 * Backwards-compatible wrapper returning decrypted credentials or `null`.
 */
export async function decryptBrokerCredentials(
  env: WorkerEnv,
  userId: string,
  encoded: string,
  brokerId?: string,
): Promise<Record<string, unknown> | null> {
  const { data } = await decryptBrokerCredentialsDetailed(env, userId, encoded, brokerId);
  return data;
}

export function maskBrokerLabel(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return 'Connected';
  if (clean.length <= 4) return `${clean[0]}***`;
  return `${clean.slice(0, 3)}***${clean.slice(-2)}`;
}

export function extractAuthCodeFromInput(rawInput: string, paramNames: string[]): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  const looksLikeFullUrl = /^https?:\/\//i.test(trimmed);
  if (looksLikeFullUrl || trimmed.includes('://') || trimmed.includes('?') || trimmed.includes('=')) {
    try {
      const normalized = trimmed.startsWith('http') ? trimmed : `https://callback.local/?${trimmed.replace(/^\?/, '')}`;
      const u = new URL(normalized);
      if (u.searchParams.get('s') === 'error') {
        return '';
      }
      const isFyersStatusCode = (name: string, val: string) =>
        name === 'code' && (/^-?\d{2,4}$/.test(val) || val === '200') && u.searchParams.has('s');
      for (const name of paramNames) {
        const v = u.searchParams.get(name)?.trim() || '';
        if (v && !isFyersStatusCode(name, v)) return v;
      }
      if (u.hash && u.hash.length > 1) {
        const hashParams = new URLSearchParams(u.hash.replace(/^#\/?/, '').replace(/^\?/, ''));
        for (const name of paramNames) {
          const v = hashParams.get(name)?.trim() || '';
          if (v && !isFyersStatusCode(name, v)) return v;
        }
      }
      // Never treat a bare URL without any auth_code/request_token query param (e.g. "https://fyers.in/") as an auth code.
      if (looksLikeFullUrl || trimmed.includes('://')) {
        return '';
      }
    } catch {
      if (looksLikeFullUrl) return '';
      // Fall through to raw token
    }
  }
  return trimmed;
}

/**
 * Generates the official direct broker login / OAuth authorization URL for public users.
 */
function isAllowedBrokerRedirectUri(candidate: string, workerOrigin: string, brokerId?: IndianBrokerId): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.username || parsed.password) return false;
    const workerUrl = new URL(workerOrigin);
    if (parsed.origin === workerUrl.origin) return true;
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) return true;
    if (
      parsed.protocol === 'https:' &&
      (host === 'tradingiceberg-web.tradingiceberg.workers.dev' ||
        host === 'tradingiceberg.com' ||
        host === 'www.tradingiceberg.com' ||
        host === 'app.tradingiceberg.com' ||
        host === 'tradingiceberg.in' ||
        host === 'app.tradingiceberg.in' ||
        host === 'tradingiceberg-web.pages.dev' ||
        host === 'tradingiceberg.pages.dev' ||
        host === 'insiderview-web.pages.dev' ||
        host === 'insiderview.pages.dev' ||
        host === 'app.insiderview.in' ||
        host === 'insiderview.in')
    ) {
      return true;
    }
    // Allow official FYERS-owned redirect domains when users already configured https://fyers.in/ or trade.fyers.in in myapi.fyers.in
    if (
      brokerId === 'fyers' &&
      parsed.protocol === 'https:' &&
      (host === 'fyers.in' || host === 'www.fyers.in' || host === 'trade.fyers.in')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildBrokerDirectLoginUrl(
  brokerId: IndianBrokerId,
  params: { apiKey?: string; appId?: string; redirectUri?: string; state?: string },
  workerOrigin: string,
): { ok: boolean; loginUrl?: string; redirectUri?: string; requiresAppKey?: boolean; error?: string } {
  const desc = getIndianBrokerDescriptor(brokerId);
  if (!desc) return { ok: false, error: 'Unsupported broker.' };

  const cleanOrigin = workerOrigin.replace(/\/+$/, '');
  const defaultRedirect = `${cleanOrigin}/api/brokers/oauth-callback?broker=${brokerId}`;
  const candidateRedirect = (params.redirectUri || '').trim();
  if (candidateRedirect && !isAllowedBrokerRedirectUri(candidateRedirect, cleanOrigin, brokerId)) {
    return {
      ok: false,
      error:
        brokerId === 'fyers'
          ? 'Invalid redirectUri: use the TradingIceberg callback URL, local 127.0.0.1 loopback, or official https://fyers.in/ / https://trade.fyers.in/ redirect.'
          : 'Invalid redirectUri: must target the TradingIceberg callback origin or local 127.0.0.1 loopback.',
    };
  }
  const redirectUri = candidateRedirect || defaultRedirect;
  const state = params.state || `iv_${brokerId}_${Date.now().toString(36)}`;
  const key = (params.apiKey || params.appId || '').trim();

  switch (brokerId) {
    case 'zerodha':
      if (!key) return { ok: true, loginUrl: desc.portalUrl, redirectUri, requiresAppKey: true };
      return {
        ok: true,
        loginUrl: `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(key)}`,
        redirectUri,
      };
    case 'upstox':
      if (!key) return { ok: true, loginUrl: desc.portalUrl, redirectUri, requiresAppKey: true };
      return {
        ok: true,
        loginUrl: `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(key)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
        redirectUri,
      };
    case 'fyers':
      if (!key) return { ok: true, loginUrl: desc.portalUrl, redirectUri, requiresAppKey: true };
      return {
        ok: true,
        loginUrl: `https://api-t1.fyers.in/api/v3/generate-authcode?client_id=${encodeURIComponent(key)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&state=${encodeURIComponent(state)}`,
        redirectUri,
      };
    case 'fivepaisa':
      if (!key) return { ok: true, loginUrl: desc.portalUrl, redirectUri, requiresAppKey: true };
      return {
        ok: true,
        loginUrl: `https://dev-openapi.5paisa.com/WebVendorLogin/VLogin/Index?VendorKey=${encodeURIComponent(key)}&ResponseURL=${encodeURIComponent(redirectUri)}`,
        redirectUri,
      };
    case 'dhan':
    case 'groww':
    case 'samco':
    case 'sahi':
    case 'angelone':
    case 'motilal':
      return { ok: true, loginUrl: desc.portalUrl, redirectUri };
    default:
      return { ok: false, error: 'Unsupported broker.' };
  }
}

export function renderBrokerOAuthCallbackHtml(
  brokerIdRaw: string,
  searchParams: URLSearchParams,
  webAppOrigin?: string,
  allowedOriginsCsv?: string,
): string {
  const desc = getIndianBrokerDescriptor(brokerIdRaw);
  const escapeHtml = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const normalizedBrokerId = desc?.id || brokerIdRaw.replace(/[^a-z0-9_-]/gi, '').toLowerCase().slice(0, 32);
  const rawName = desc?.name || brokerIdRaw.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 32).toUpperCase() || 'Broker';
  const brokerName = escapeHtml(rawName);
  const rawCode = (
    searchParams.get('auth_code') ||
    searchParams.get('request_token') ||
    searchParams.get('RequestToken') ||
    searchParams.get('code') ||
    searchParams.get('access_token') ||
    ''
  ).trim();
  const rawError = (
    searchParams.get('error') ||
    searchParams.get('error_description') ||
    (searchParams.get('s') === 'error' ? searchParams.get('message') || 'Authorization failed' : '')
  ).trim();
  const safeCode = escapeHtml(rawCode.replace(/[<>&"']/g, ''));
  const safeError = escapeHtml(rawError.slice(0, 180));

  const originSet = new Set<string>([
    'https://tradingiceberg-web.tradingiceberg.workers.dev',
    'https://tradingiceberg.com',
    'https://www.tradingiceberg.com',
    'https://app.tradingiceberg.com',
    'https://tradingiceberg.in',
    'https://app.tradingiceberg.in',
    'https://tradingiceberg-web.pages.dev',
    'https://tradingiceberg.pages.dev',
    'https://insiderview-web.pages.dev',
    'https://insiderview.pages.dev',
    'https://app.insiderview.in',
    'https://insiderview.in',
  ]);
  if (webAppOrigin && /^https:\/\/[a-z0-9.-]+$/i.test(webAppOrigin.trim())) {
    originSet.add(webAppOrigin.trim());
  }
  if (allowedOriginsCsv) {
    for (const part of allowedOriginsCsv.split(',')) {
      const candidate = part.trim();
      if (!candidate || candidate.includes('*')) continue;
      try {
        const u = new URL(candidate);
        if (
          u.protocol === 'https:' ||
          (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'))
        ) {
          originSet.add(u.origin);
        }
      } catch {
        // Ignore non-origin entries
      }
    }
  }
  const allowedTargets = Array.from(originSet);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${brokerName} Login Complete — TradingIceberg</title>
  <style>
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#0B0F19; color:#F8FAFC; display:grid; place-items:center; min-height:100vh; padding:20px; }
    .box { max-width:440px; width:100%; background:#111827; border:1px solid #334155; border-radius:14px; padding:22px; text-align:center; }
    .badge { display:inline-block; padding:3px 10px; border-radius:99px; font-size:11px; font-weight:800; background:rgba(41,98,255,0.18); color:#60A5FA; margin-bottom:10px; }
    .code { word-break:break-all; background:#0F172A; border:1px solid #1E293B; border-radius:9px; padding:10px; font-family:monospace; font-size:12px; color:#38BDF8; margin:12px 0; }
    .err { background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.4); border-radius:9px; padding:10px; font-size:12.5px; color:#FCA5A5; margin:12px 0; }
    .hint { font-size:12px; color:#34D399; margin:0 0 10px; font-weight:600; display:none; }
    button { width:100%; padding:11px; border-radius:9px; border:none; background:#2962FF; color:#FFF; font-weight:800; font-size:14px; cursor:pointer; }
  </style>
</head>
<body>
  <div class="box">
    <div class="badge">${brokerName} OAuth</div>
    <h2 style="margin:0 0 8px;">${safeError ? `${brokerName} Authorization Failed` : `${brokerName} Authorized`}</h2>
    ${
      safeError
        ? `<div class="err">${safeError}</div><p style="font-size:12.5px;color:#94A3B8;margin:0;">Return to TradingIceberg and retry login.</p>`
        : safeCode
          ? `<p id="autoHint" class="hint">Sent automatically to TradingIceberg! You can close this window.</p>
             <p style="font-size:13px;color:#94A3B8;margin:0 0 10px;">Copy this authorization code and paste it in TradingIceberg -> Connect ${brokerName} (or return to the app if auto-filled):</p>
             <div id="codeVal" class="code">${safeCode}</div>
             <button onclick="navigator.clipboard.writeText(document.getElementById('codeVal').textContent);this.textContent='Copied! Return to TradingIceberg';">Copy Authorization Code</button>
             <script>
               try {
                 if (window.opener && !window.opener.closed) {
                   var targets = ${JSON.stringify(allowedTargets)};
                   var sent = false;
                   for (var i = 0; i < targets.length; i++) {
                     try {
                       window.opener.postMessage({ type: 'insiderview:broker-oauth-code', brokerId: ${JSON.stringify(normalizedBrokerId)}, code: ${JSON.stringify(rawCode)} }, targets[i]);
                       sent = true;
                     } catch (e) {}
                   }
                   if (sent) {
                     var h = document.getElementById('autoHint');
                     if (h) h.style.display = 'block';
                   }
                 }
               } catch (e) {}
             </script>`
          : `<p style="font-size:13px;color:#94A3B8;margin:0;">Authorization complete. Return to TradingIceberg to finish connecting.</p>`
    }
  </div>
</body>
</html>`;
}

export async function listUserBrokerConnections(
  env: WorkerEnv,
  userId: string,
): Promise<UserBrokerConnectionView[]> {
  let rows: Array<{
    broker_id: string;
    status: string;
    verified: number;
    is_primary: number;
    connect_mode: string;
    client_label: string;
    connected_at_ms: number;
    updated_at_ms: number;
  }> = [];

  try {
    await ensureUserBrokersSchema(env.DB);
    const res = await env.DB.prepare(
      `SELECT broker_id, status, verified, is_primary, connect_mode, client_label, connected_at_ms, updated_at_ms
         FROM user_broker_connections
        WHERE user_id = ?`,
    )
      .bind(userId)
      .all<{
        broker_id: string;
        status: string;
        verified: number;
        is_primary: number;
        connect_mode: string;
        client_label: string;
        connected_at_ms: number;
        updated_at_ms: number;
      }>();
    rows = res.results || [];
  } catch {
    rows = [];
  }

  const byId = new Map(rows.map((r) => [r.broker_id, r]));
  return INDIAN_BROKER_CATALOG.map((desc) => {
    const row = byId.get(desc.id);
    return {
      brokerId: desc.id,
      name: desc.name,
      shortName: desc.shortName,
      apiLabel: desc.apiLabel,
      accentColor: desc.accentColor,
      connected: Boolean(row && row.status === 'connected'),
      verified: Boolean(row && row.verified === 1),
      isPrimary: Boolean(row && row.is_primary === 1),
      connectMode: row ? (row.connect_mode === 'oauth' ? 'oauth' : 'manual') : null,
      clientLabel: row?.client_label || null,
      connectedAtMs: row?.connected_at_ms ?? null,
      updatedAtMs: row?.updated_at_ms ?? null,
    };
  });
}

export interface ConnectUserBrokerInput {
  brokerId: string;
  mode?: 'oauth' | 'manual';
  authCodeOrUrl?: string;
  redirectUri?: string;
  credentials?: Record<string, string | undefined>;
}

/**
 * Verifies / exchanges OAuth or manual broker credentials, encrypts with per-user AES-256-GCM,
 * and stores the connection in Cloudflare D1.
 */
export async function connectUserBroker(
  env: WorkerEnv,
  userId: string,
  input: ConnectUserBrokerInput,
  workerOrigin: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{
  status: number;
  body: {
    ok: boolean;
    brokerId?: IndianBrokerId;
    verified?: boolean;
    clientLabel?: string;
    message?: string;
    error?: string;
    connections?: UserBrokerConnectionView[];
  };
}> {
  const brokerIdRaw = String(input?.brokerId || '').trim().toLowerCase();
  if (!isValidIndianBrokerId(brokerIdRaw)) {
    return { status: 400, body: { ok: false, error: 'Unsupported Indian broker selected.' } };
  }
  const brokerId: IndianBrokerId = brokerIdRaw;
  const desc = getIndianBrokerDescriptor(brokerId)!;
  const mode: 'oauth' | 'manual' = input.mode === 'oauth' ? 'oauth' : 'manual';
  const creds = input.credentials || {};
  const clean = (k: string) => String(creds[k] || '').trim();
  const defaultRedirect = `${workerOrigin.replace(/\/+$/, '')}/api/brokers/oauth-callback?broker=${brokerId}`;
  const candidateRedirect = (input.redirectUri || '').trim();
  if (candidateRedirect && !isAllowedBrokerRedirectUri(candidateRedirect, workerOrigin, brokerId)) {
    return { status: 400, body: { ok: false, error: 'Invalid redirectUri for broker OAuth exchange.' } };
  }
  const redirectUri = candidateRedirect || defaultRedirect;

  let accessToken = clean('accessToken') || clean('sessionToken');
  let clientLabel = clean('clientId') || clean('userId') || clean('clientCode') || clean('apiKey') || clean('appId');
  let verified = false;
  let verifyMessage = `${desc.name} credentials encrypted & saved.`;

  const rawAuthCodeOrUrl = String(input.authCodeOrUrl || '').trim();
  const authCode = extractAuthCodeFromInput(rawAuthCodeOrUrl, [
    desc.codeParamName,
    'auth_code',
    'request_token',
    'RequestToken',
    'code',
    'access_token',
  ]);
  if (mode === 'oauth' && rawAuthCodeOrUrl && !authCode && /^https?:\/\//i.test(rawAuthCodeOrUrl)) {
    return {
      status: 400,
      body: {
        ok: false,
        error: `The URL you pasted does not contain a "${desc.codeParamName}" yet. First click "Direct Login with ${desc.name}", complete login, then paste the ${desc.codeParamName} or full redirected URL (with ?${desc.codeParamName}=...).`,
      },
    };
  }

  try {
    if (brokerId === 'zerodha') {
      const apiKey = clean('apiKey');
      const apiSecret = clean('apiSecret');
      if (!apiKey) {
        return { status: 400, body: { ok: false, error: 'Zerodha Kite API Key is required.' } };
      }
      if (mode === 'oauth' && authCode) {
        if (!apiSecret) {
          return { status: 400, body: { ok: false, error: 'Zerodha Kite API Secret is required to exchange request_token.' } };
        }
        const checksum = await sha256Hex(`${apiKey}${authCode}${apiSecret}`);
        const r = await fetchFn('https://api.kite.trade/session/token', {
          method: 'POST',
          headers: { 'X-Kite-Version': '3', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ api_key: apiKey, request_token: authCode, checksum }).toString(),
        });
        const j = (await r.json().catch(() => ({}))) as {
          status?: string;
          message?: string;
          data?: { access_token?: string; user_id?: string; user_name?: string };
        };
        if (!r.ok || !j.data?.access_token) {
          return { status: 400, body: { ok: false, error: j.message || 'Zerodha Kite token exchange failed.' } };
        }
        accessToken = j.data.access_token;
        clientLabel = j.data.user_id || j.data.user_name || apiKey;
        verified = true;
        verifyMessage = `Zerodha Kite live session verified (${maskBrokerLabel(clientLabel)}).`;
      } else if (accessToken) {
        try {
          const r = await fetchFn('https://api.kite.trade/user/profile', {
            headers: { 'X-Kite-Version': '3', Authorization: `token ${apiKey}:${accessToken}` },
          });
          if (r.ok) {
            const j = (await r.json().catch(() => ({}))) as { data?: { user_id?: string } };
            if (j.data?.user_id) clientLabel = j.data.user_id;
            verified = true;
            verifyMessage = `Zerodha Kite live profile verified (${maskBrokerLabel(clientLabel)}).`;
          }
        } catch {
          // Allow saving encrypted manual token if broker API transiently unreachable
        }
      } else {
        return {
          status: 400,
          body: { ok: false, error: 'Provide either Kite request_token (Direct Login) or Access Token (Manual).' },
        };
      }
    } else if (brokerId === 'upstox') {
      const apiKey = clean('apiKey');
      const apiSecret = clean('apiSecret');
      if (mode === 'oauth' && authCode) {
        if (!apiKey || !apiSecret) {
          return { status: 400, body: { ok: false, error: 'Upstox API Key and API Secret are required for Direct OAuth.' } };
        }
        const r = await fetchFn('https://api.upstox.com/v2/login/authorization/token', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code: authCode,
            client_id: apiKey,
            client_secret: apiSecret,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }).toString(),
        });
        const j = (await r.json().catch(() => ({}))) as { access_token?: string; user_id?: string; errors?: Array<{ message?: string }> };
        if (!r.ok || !j.access_token) {
          return { status: 400, body: { ok: false, error: j.errors?.[0]?.message || 'Upstox OAuth token exchange failed.' } };
        }
        accessToken = j.access_token;
        clientLabel = j.user_id || apiKey;
        verified = true;
        verifyMessage = `Upstox live session verified (${maskBrokerLabel(clientLabel)}).`;
      } else if (accessToken) {
        try {
          const r = await fetchFn('https://api.upstox.com/v2/user/profile', {
            headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
          });
          if (r.ok) {
            const j = (await r.json().catch(() => ({}))) as { data?: { user_id?: string } };
            if (j.data?.user_id) clientLabel = j.data.user_id;
            verified = true;
            verifyMessage = `Upstox live profile verified (${maskBrokerLabel(clientLabel)}).`;
          }
        } catch {
          // Fallback to saved token
        }
      } else {
        return { status: 400, body: { ok: false, error: 'Provide Upstox OAuth code or Access Token.' } };
      }
    } else if (brokerId === 'dhan') {
      const clientId = clean('clientId');
      if (!accessToken && authCode) accessToken = authCode;
      if (!clientId || !accessToken) {
        return { status: 400, body: { ok: false, error: 'Dhan Client ID and DhanHQ Access Token are required.' } };
      }
      clientLabel = clientId;
      try {
        const r = await fetchFn('https://api.dhan.co/v2/profile', {
          headers: { Accept: 'application/json', 'access-token': accessToken, 'client-id': clientId },
        });
        if (r.ok) {
          verified = true;
          verifyMessage = `DhanHQ v2 live session verified (${maskBrokerLabel(clientId)}).`;
        }
      } catch {
        // Save encrypted manual credentials
      }
    } else if (brokerId === 'fyers') {
      const appId = clean('appId');
      const secretKey = clean('secretKey');
      if (!appId) {
        return { status: 400, body: { ok: false, error: 'FYERS App ID (e.g. XXXXX-100) is required.' } };
      }
      clientLabel = appId;
      if (mode === 'oauth' && authCode) {
        if (!secretKey) {
          return { status: 400, body: { ok: false, error: 'FYERS Secret Key is required to exchange auth_code.' } };
        }
        const appIdHash = await sha256Hex(`${appId}:${secretKey}`);
        const r = await fetchFn('https://api-t1.fyers.in/api/v3/validate-authcode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grant_type: 'authorization_code', appIdHash, code: authCode }),
        });
        const j = (await r.json().catch(() => ({}))) as { s?: string; access_token?: string; message?: string };
        if (!r.ok || !j.access_token) {
          return { status: 400, body: { ok: false, error: j.message || 'FYERS auth_code validation failed.' } };
        }
        accessToken = j.access_token;
        verified = true;
        verifyMessage = `FYERS v3 live session verified (${maskBrokerLabel(appId)}).`;
      } else if (accessToken) {
        try {
          const r = await fetchFn('https://api-t1.fyers.in/api/v3/profile', {
            headers: { Authorization: `${appId}:${accessToken}` },
          });
          if (r.ok) {
            verified = true;
            verifyMessage = `FYERS v3 live profile verified (${maskBrokerLabel(appId)}).`;
          }
        } catch {
          // Keep encrypted token
        }
      } else {
        return { status: 400, body: { ok: false, error: 'Provide FYERS auth_code (Direct Login) or Access Token.' } };
      }
    } else if (brokerId === 'samco') {
      const samcoUser = clean('userId');
      const samcoPass = clean('password');
      const yob = clean('yob');
      if (!samcoUser) {
        return { status: 400, body: { ok: false, error: 'Samco Client ID is required.' } };
      }
      clientLabel = samcoUser;
      if (samcoPass && yob) {
        const r = await fetchFn('https://api.stocknote.com/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ userId: samcoUser, password: samcoPass, yob }),
        });
        const j = (await r.json().catch(() => ({}))) as {
          status?: string;
          sessionToken?: string;
          statusMessage?: string;
        };
        if (!r.ok || !j.sessionToken) {
          return { status: 400, body: { ok: false, error: j.statusMessage || 'Samco StockNote login failed.' } };
        }
        accessToken = j.sessionToken;
        verified = true;
        verifyMessage = `Samco StockNote live session verified (${maskBrokerLabel(samcoUser)}).`;
      } else if (!accessToken) {
        return {
          status: 400,
          body: { ok: false, error: 'Enter Samco Password + Year of Birth for Direct Login, or paste a Session Token.' },
        };
      }
    } else if (brokerId === 'groww') {
      const apiKey = clean('apiKey');
      if (!accessToken && authCode) accessToken = authCode;
      if (!apiKey || !accessToken) {
        return { status: 400, body: { ok: false, error: 'Groww API Key and Access Token are required.' } };
      }
      const r = await fetchFn('https://api.groww.in/v1/user/detail', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'X-API-VERSION': '1.0',
          'X-API-KEY': apiKey,
        },
      });
      const j = (await r.json().catch(() => ({}))) as {
        status?: string;
        payload?: { ucc?: string; user_id?: string; name?: string };
        ucc?: string;
        message?: string;
        error?: { message?: string };
      };
      if (!r.ok || j.status === 'FAILURE') {
        return {
          status: 400,
          body: {
            ok: false,
            error: j.error?.message || j.message || `Groww Trade API verification failed (HTTP ${r.status}).`,
          },
        };
      }
      clientLabel = j.payload?.ucc || j.payload?.user_id || j.ucc || clean('clientId') || apiKey;
      verified = true;
      verifyMessage = `Groww Trade API live profile verified (${maskBrokerLabel(clientLabel)}).`;
    } else if (brokerId === 'fivepaisa') {
      const clientCode = clean('clientCode');
      const appKey = clean('appKey');
      if (!accessToken && authCode) accessToken = authCode;
      if ((!clientCode && !appKey) || !accessToken) {
        return { status: 400, body: { ok: false, error: '5paisa Client Code/App Key and Access Token (or RequestToken) are required.' } };
      }
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V4/Margin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${accessToken}`,
        },
        body: JSON.stringify({
          head: { key: appKey || clientCode },
          body: { ClientCode: clientCode || appKey },
        }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        body?: { Status?: number; Message?: string };
        Message?: string;
      };
      if (!r.ok || (typeof j.body?.Status === 'number' && j.body.Status !== 0)) {
        return {
          status: 400,
          body: {
            ok: false,
            error: j.body?.Message || j.Message || `5paisa XStream session verification failed (HTTP ${r.status}).`,
          },
        };
      }
      clientLabel = clientCode || appKey;
      verified = true;
      verifyMessage = `5paisa XStream API live session verified (${maskBrokerLabel(clientLabel)}).`;
    } else if (brokerId === 'sahi') {
      const clientId = clean('clientId');
      const apiKey = clean('apiKey');
      if (!accessToken && authCode) accessToken = authCode;
      if (!clientId || !accessToken) {
        return { status: 400, body: { ok: false, error: 'Sahi Client ID and Access Token are required.' } };
      }
      const r = await fetchFn('https://api.sahi.com/v1/profile', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'X-Client-Id': clientId,
          ...(apiKey ? { 'X-Api-Key': apiKey } : {}),
        },
      });
      const j = (await r.json().catch(() => ({}))) as {
        status?: string;
        data?: { client_id?: string; user_id?: string };
        message?: string;
        error?: string;
      };
      if (!r.ok || j.status === 'error') {
        return {
          status: 400,
          body: {
            ok: false,
            error: j.message || j.error || `Sahi Trading API verification failed (HTTP ${r.status}).`,
          },
        };
      }
      clientLabel = j.data?.client_id || j.data?.user_id || clientId;
      verified = true;
      verifyMessage = `Sahi Trading API live profile verified (${maskBrokerLabel(clientLabel)}).`;
    } else if (brokerId === 'angelone') {
      const clientCode = clean('clientId') || clean('userId');
      const apiKey = clean('apiKey');
      const mpinOrPass = clean('password');
      const totp = clean('totp');
      if (!clientCode || !apiKey) {
        return { status: 400, body: { ok: false, error: 'Angel One Client Code and SmartAPI Key are required.' } };
      }
      clientLabel = clientCode;
      const angelHeaders = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-UserType': 'USER',
        'X-SourceID': 'WEB',
        'X-ClientLocalIP': '127.0.0.1',
        'X-ClientPublicIP': '127.0.0.1',
        'X-MACAddress': '00:00:00:00:00:00',
        'X-PrivateKey': apiKey,
      };
      if (mpinOrPass && totp) {
        const r = await fetchFn(
          'https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword',
          {
            method: 'POST',
            headers: angelHeaders,
            body: JSON.stringify({ clientcode: clientCode, password: mpinOrPass, totp }),
          },
        );
        const j = (await r.json().catch(() => ({}))) as {
          status?: boolean;
          message?: string;
          data?: { jwtToken?: string };
        };
        if (!r.ok || j.status === false || !j.data?.jwtToken) {
          return {
            status: 400,
            body: { ok: false, error: j.message || `Angel One SmartAPI login failed (HTTP ${r.status}).` },
          };
        }
        accessToken = j.data.jwtToken.replace(/^Bearer\s+/i, '').trim();
        verified = true;
        verifyMessage = `Angel One SmartAPI live session verified (${maskBrokerLabel(clientCode)}).`;
      } else if (accessToken) {
        const cleanJwt = accessToken.replace(/^Bearer\s+/i, '').trim();
        const r = await fetchFn(
          'https://apiconnect.angelone.in/rest/secure/angelbroking/user/v1/getProfile',
          {
            method: 'GET',
            headers: { ...angelHeaders, Authorization: `Bearer ${cleanJwt}` },
          },
        );
        const j = (await r.json().catch(() => ({}))) as {
          status?: boolean;
          message?: string;
          data?: { clientcode?: string };
        };
        if (!r.ok || j.status === false) {
          return {
            status: 400,
            body: { ok: false, error: j.message || `Angel One JWT verification failed (HTTP ${r.status}).` },
          };
        }
        accessToken = cleanJwt;
        clientLabel = j.data?.clientcode || clientCode;
        verified = true;
        verifyMessage = `Angel One SmartAPI live profile verified (${maskBrokerLabel(clientLabel)}).`;
      } else {
        return {
          status: 400,
          body: { ok: false, error: 'Enter Angel One MPIN + 6-digit TOTP for Direct Login, or paste a SmartAPI JWT token.' },
        };
      }
    } else if (brokerId === 'motilal') {
      const clientId = clean('clientId') || clean('userId');
      const apiKey = clean('apiKey');
      const password = clean('password');
      const totp = clean('totp');
      if (!clientId || !apiKey) {
        return { status: 400, body: { ok: false, error: 'Motilal Oswal Client ID and API Key are required.' } };
      }
      clientLabel = clientId;
      const mofslHeaders = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        UserAgent: 'MOSL/V.1.1.0',
        ApiKey: apiKey,
        ClientLocalIp: '127.0.0.1',
        ClientPublicIp: '127.0.0.1',
        MacAddress: '00:00:00:00:00:00',
        SourceId: 'WEB',
        vendorinfo: clientId,
        osname: 'Windows',
        osversion: '10',
        devicemodel: 'Desktop',
        manufacturer: 'TradingIceberg',
        productname: 'TradingIceberg',
        productversion: '1.0',
        browsername: 'Chrome',
        browserversion: '120',
      };
      if (password && totp) {
        const r = await fetchFn('https://openapi.motilaloswal.com/rest/login/v3/authdirectapi', {
          method: 'POST',
          headers: mofslHeaders,
          body: JSON.stringify({
            userid: clientId,
            password,
            '2FA': totp,
            totp,
          }),
        });
        const j = (await r.json().catch(() => ({}))) as {
          status?: string;
          message?: string;
          AuthToken?: string;
          data?: { AuthToken?: string };
        };
        const minted = j.AuthToken || j.data?.AuthToken || '';
        if (!r.ok || String(j.status || '').toUpperCase() === 'ERROR' || !minted) {
          return {
            status: 400,
            body: { ok: false, error: j.message || `Motilal Oswal MOFSL login failed (HTTP ${r.status}).` },
          };
        }
        accessToken = minted.trim();
        verified = true;
        verifyMessage = `Motilal Oswal Open API live session verified (${maskBrokerLabel(clientId)}).`;
      } else if (accessToken) {
        const r = await fetchFn('https://openapi.motilaloswal.com/rest/report/v1/getreportmarginSummary', {
          method: 'POST',
          headers: { ...mofslHeaders, Authorization: accessToken },
          body: JSON.stringify({ clientcode: clientId }),
        });
        const j = (await r.json().catch(() => ({}))) as { status?: string; message?: string };
        if (!r.ok || String(j.status || '').toUpperCase() === 'ERROR') {
          return {
            status: 400,
            body: { ok: false, error: j.message || `Motilal Oswal AuthToken verification failed (HTTP ${r.status}).` },
          };
        }
        verified = true;
        verifyMessage = `Motilal Oswal Open API live profile verified (${maskBrokerLabel(clientId)}).`;
      } else {
        return {
          status: 400,
          body: { ok: false, error: 'Enter Motilal Oswal Password + 2FA/TOTP for Direct Login, or paste an AuthToken.' },
        };
      }
    }
  } catch (err) {
    return {
      status: 502,
      body: { ok: false, error: err instanceof Error ? err.message : `Unable to connect ${desc.name}.` },
    };
  }

  const nowMs = Date.now();
  const maskedLabel = maskBrokerLabel(clientLabel || desc.shortName);
  // Never store Samco plaintext password once sessionToken is minted
  const storableCreds: Record<string, unknown> = {
    brokerId,
    mode,
    clientLabel: maskedLabel,
    apiKey: clean('apiKey') || clean('appId') || clean('appKey') || undefined,
    clientId: clean('clientId') || clean('userId') || clean('clientCode') || undefined,
    accessToken,
    savedAtMs: nowMs,
  };

  await ensureUserBrokersSchema(env.DB);
  const existingPrimary = await env.DB.prepare(
    'SELECT broker_id FROM user_broker_connections WHERE user_id = ? AND is_primary = 1 LIMIT 1',
  )
    .bind(userId)
    .first<{ broker_id: string }>();
  const shouldBePrimary = !existingPrimary || existingPrimary.broker_id === brokerId ? 1 : 0;

  const encryptedPayload = await encryptBrokerCredentials(env, userId, { ...storableCreds, brokerId }, brokerId);
  await env.DB.prepare(
    `INSERT INTO user_broker_connections
       (user_id, broker_id, status, verified, is_primary, connect_mode, client_label, encrypted_payload, connected_at_ms, updated_at_ms)
     VALUES (?, ?, 'connected', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       status = 'connected',
       verified = excluded.verified,
       is_primary = CASE WHEN user_broker_connections.is_primary = 1 THEN 1 ELSE excluded.is_primary END,
       connect_mode = excluded.connect_mode,
       client_label = excluded.client_label,
       encrypted_payload = excluded.encrypted_payload,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(
      userId,
      brokerId,
      verified ? 1 : 0,
      shouldBePrimary,
      mode,
      maskedLabel,
      encryptedPayload,
      nowMs,
      nowMs,
    )
    .run();

  clearIndianBrokerIsolateCaches(userId);
  const connections = await listUserBrokerConnections(env, userId);
  return {
    status: 200,
    body: {
      ok: true,
      brokerId,
      verified,
      clientLabel: maskedLabel,
      message: verifyMessage,
      connections,
    },
  };
}

export async function setPrimaryUserBroker(
  env: WorkerEnv,
  userId: string,
  brokerIdRaw: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerId = String(brokerIdRaw || '').trim().toLowerCase();
  if (!isValidIndianBrokerId(brokerId)) {
    return { status: 400, body: { ok: false, error: 'Unsupported brokerId.' } };
  }
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    'SELECT broker_id FROM user_broker_connections WHERE user_id = ? AND broker_id = ?',
  )
    .bind(userId, brokerId)
    .first<{ broker_id: string }>();
  if (!row) {
    return { status: 404, body: { ok: false, error: 'Connect this broker before setting it as primary.' } };
  }
  const nowMs = Date.now();
  await env.DB.batch([
    env.DB.prepare('UPDATE user_broker_connections SET is_primary = 0 WHERE user_id = ?').bind(userId),
    env.DB.prepare(
      'UPDATE user_broker_connections SET is_primary = 1, updated_at_ms = ? WHERE user_id = ? AND broker_id = ?',
    ).bind(nowMs, userId, brokerId),
  ]);
  clearIndianBrokerIsolateCaches(userId);
  const connections = await listUserBrokerConnections(env, userId);
  return { status: 200, body: { ok: true, primaryBrokerId: brokerId, connections } };
}

export async function disconnectUserBroker(
  env: WorkerEnv,
  userId: string,
  brokerIdRaw: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerId = String(brokerIdRaw || '').trim().toLowerCase();
  if (!isValidIndianBrokerId(brokerId)) {
    return { status: 400, body: { ok: false, error: 'Unsupported brokerId.' } };
  }
  await ensureUserBrokersSchema(env.DB);
  await env.DB.prepare('DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?')
    .bind(userId, brokerId)
    .run();
  clearIndianBrokerIsolateCaches(userId);
  const connections = await listUserBrokerConnections(env, userId);
  return { status: 200, body: { ok: true, disconnected: brokerId, connections } };
}

export interface StoredPersonalBrokerSession {
  brokerId: IndianBrokerId;
  apiKey?: string;
  clientId?: string;
  accessToken: string;
}

const DHAN_SECURITY_MAP: Readonly<Record<string, { segment: 'IDX_I' | 'NSE_EQ' | 'BSE_EQ'; securityId: number }>> = {
  NIFTY: { segment: 'IDX_I', securityId: 13 },
  NIFTY50: { segment: 'IDX_I', securityId: 13 },
  'NIFTY 50': { segment: 'IDX_I', securityId: 13 },
  BANKNIFTY: { segment: 'IDX_I', securityId: 25 },
  NIFTYBANK: { segment: 'IDX_I', securityId: 25 },
  'NIFTY BANK': { segment: 'IDX_I', securityId: 25 },
  FINNIFTY: { segment: 'IDX_I', securityId: 27 },
  MIDCPNIFTY: { segment: 'IDX_I', securityId: 442 },
  INDIAVIX: { segment: 'IDX_I', securityId: 21 },
  SENSEX: { segment: 'IDX_I', securityId: 51 },
  RELIANCE: { segment: 'NSE_EQ', securityId: 2885 },
  TCS: { segment: 'NSE_EQ', securityId: 11536 },
  INFY: { segment: 'NSE_EQ', securityId: 1594 },
  HDFCBANK: { segment: 'NSE_EQ', securityId: 1333 },
  ICICIBANK: { segment: 'NSE_EQ', securityId: 4963 },
  SBIN: { segment: 'NSE_EQ', securityId: 3045 },
  ITC: { segment: 'NSE_EQ', securityId: 1660 },
  LT: { segment: 'NSE_EQ', securityId: 11483 },
  AXISBANK: { segment: 'NSE_EQ', securityId: 5900 },
  KOTAKBANK: { segment: 'NSE_EQ', securityId: 1922 },
  BHARTIARTL: { segment: 'NSE_EQ', securityId: 10604 },
  TATAMOTORS: { segment: 'NSE_EQ', securityId: 3456 },
  TATASTEEL: { segment: 'NSE_EQ', securityId: 3499 },
  BAJFINANCE: { segment: 'NSE_EQ', securityId: 317 },
  MARUTI: { segment: 'NSE_EQ', securityId: 10999 },
  SUNPHARMA: { segment: 'NSE_EQ', securityId: 3351 },
  WIPRO: { segment: 'NSE_EQ', securityId: 3787 },
  HCLTECH: { segment: 'NSE_EQ', securityId: 7229 },
  ADANIENT: { segment: 'NSE_EQ', securityId: 25 },
  ADANIPORTS: { segment: 'NSE_EQ', securityId: 15083 },
  ASIANPAINT: { segment: 'NSE_EQ', securityId: 236 },
  'BAJAJ-AUTO': { segment: 'NSE_EQ', securityId: 16669 },
  BAJAJFINSV: { segment: 'NSE_EQ', securityId: 16675 },
  BEL: { segment: 'NSE_EQ', securityId: 383 },
  BPCL: { segment: 'NSE_EQ', securityId: 526 },
  BRITANNIA: { segment: 'NSE_EQ', securityId: 547 },
  CIPLA: { segment: 'NSE_EQ', securityId: 694 },
  COALINDIA: { segment: 'NSE_EQ', securityId: 20374 },
  DIVISLAB: { segment: 'NSE_EQ', securityId: 10940 },
  DLF: { segment: 'NSE_EQ', securityId: 14732 },
  DRREDDY: { segment: 'NSE_EQ', securityId: 881 },
  EICHERMOT: { segment: 'NSE_EQ', securityId: 910 },
  GRASIM: { segment: 'NSE_EQ', securityId: 1232 },
  HAL: { segment: 'NSE_EQ', securityId: 2303 },
  HDFCLIFE: { segment: 'NSE_EQ', securityId: 467 },
  HEROMOTOCO: { segment: 'NSE_EQ', securityId: 1348 },
  HINDALCO: { segment: 'NSE_EQ', securityId: 1363 },
  HINDUNILVR: { segment: 'NSE_EQ', securityId: 1394 },
  INDUSINDBK: { segment: 'NSE_EQ', securityId: 5258 },
  JSWSTEEL: { segment: 'NSE_EQ', securityId: 11723 },
  'M&M': { segment: 'NSE_EQ', securityId: 2031 },
  NESTLEIND: { segment: 'NSE_EQ', securityId: 17963 },
  NTPC: { segment: 'NSE_EQ', securityId: 11630 },
  ONGC: { segment: 'NSE_EQ', securityId: 2475 },
  PNB: { segment: 'NSE_EQ', securityId: 10666 },
  POWERGRID: { segment: 'NSE_EQ', securityId: 14977 },
  SBILIFE: { segment: 'NSE_EQ', securityId: 21808 },
  TATACONSUM: { segment: 'NSE_EQ', securityId: 3432 },
  TATAPOWER: { segment: 'NSE_EQ', securityId: 3426 },
  TECHM: { segment: 'NSE_EQ', securityId: 13538 },
  TITAN: { segment: 'NSE_EQ', securityId: 3506 },
  TRENT: { segment: 'NSE_EQ', securityId: 1964 },
  ULTRACEMCO: { segment: 'NSE_EQ', securityId: 11532 },
  VEDL: { segment: 'NSE_EQ', securityId: 3063 },
  APOLLOHOSP: { segment: 'NSE_EQ', securityId: 157 },
  'INDIA VIX': { segment: 'IDX_I', securityId: 21 },
  BANKEX: { segment: 'IDX_I', securityId: 69 },
};

export function normalizeIndianRootSymbol(rawSymbol: string): string {
  return String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/^(?:FYERS|NSE|BSE|MCX|NFO):(?:INDEX|STOCK|EQUITY|SPOT|FUTURES|OPTIONS):/i, '')
    .replace(/^(?:FYERS|NSE|BSE|MCX|NFO):/i, '')
    .replace(/\.(?:NS|BO)$/i, '')
    .replace(/-EQ$/i, '')
    .replace(/-INDEX$/i, '')
    .trim();
}

export function resolveDhanSecuritySpec(
  rawSymbol: string,
  explicitSecurityId?: string | number,
): { segment: 'IDX_I' | 'NSE_EQ' | 'BSE_EQ' | 'NSE_FNO'; securityId: number } | null {
  if (explicitSecurityId !== undefined && explicitSecurityId !== null && String(explicitSecurityId).trim()) {
    const parsed = Number(explicitSecurityId);
    if (Number.isInteger(parsed) && parsed > 0) {
      const upper = String(rawSymbol || '').toUpperCase();
      const seg =
        upper.includes(':INDEX:') || upper.endsWith('-INDEX')
          ? 'IDX_I'
          : upper.includes(':BSE:')
            ? 'BSE_EQ'
            : upper.includes(':NFO:') || /(FUT|CE|PE)$/.test(upper)
              ? 'NSE_FNO'
              : 'NSE_EQ';
      return { segment: seg, securityId: parsed };
    }
  }
  const clean = normalizeIndianRootSymbol(rawSymbol);
  const mapped = DHAN_SECURITY_MAP[clean];
  return mapped ? { ...mapped } : null;
}

const KITE_SYMBOL_MAP: Readonly<Record<string, string>> = {
  NIFTY: 'NSE:NIFTY 50',
  NIFTY50: 'NSE:NIFTY 50',
  'NIFTY 50': 'NSE:NIFTY 50',
  BANKNIFTY: 'NSE:NIFTY BANK',
  NIFTYBANK: 'NSE:NIFTY BANK',
  'NIFTY BANK': 'NSE:NIFTY BANK',
  FINNIFTY: 'NSE:NIFTY FIN SERVICE',
  MIDCPNIFTY: 'NSE:NIFTY MID SELECT',
  INDIAVIX: 'NSE:INDIA VIX',
  'INDIA VIX': 'NSE:INDIA VIX',
  SENSEX: 'BSE:SENSEX',
};

const UPSTOX_INDEX_MAP: Readonly<Record<string, string>> = {
  NIFTY: 'NSE_INDEX|Nifty 50',
  NIFTY50: 'NSE_INDEX|Nifty 50',
  'NIFTY 50': 'NSE_INDEX|Nifty 50',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank',
  NIFTYBANK: 'NSE_INDEX|Nifty Bank',
  'NIFTY BANK': 'NSE_INDEX|Nifty Bank',
  FINNIFTY: 'NSE_INDEX|Nifty Fin Service',
  MIDCPNIFTY: 'NSE_INDEX|NIFTY MID SELECT',
  INDIAVIX: 'NSE_INDEX|India VIX',
  'INDIA VIX': 'NSE_INDEX|India VIX',
  SENSEX: 'BSE_INDEX|SENSEX',
  BANKEX: 'BSE_INDEX|BANKEX',
};

const UPSTOX_NSE_EQUITY_ISIN_MAP: Readonly<Record<string, string>> = {
  RELIANCE: 'NSE_EQ|INE002A01018',
  TCS: 'NSE_EQ|INE467B01029',
  INFY: 'NSE_EQ|INE009A01021',
  HDFCBANK: 'NSE_EQ|INE040A01034',
  ICICIBANK: 'NSE_EQ|INE090A01021',
  SBIN: 'NSE_EQ|INE062A01020',
  ITC: 'NSE_EQ|INE154A01025',
  LT: 'NSE_EQ|INE018A01030',
  AXISBANK: 'NSE_EQ|INE238A01034',
  KOTAKBANK: 'NSE_EQ|INE237A01028',
  BHARTIARTL: 'NSE_EQ|INE397D01024',
  TATAMOTORS: 'NSE_EQ|INE155A01022',
  TATASTEEL: 'NSE_EQ|INE081A01020',
  BAJFINANCE: 'NSE_EQ|INE296A01024',
  MARUTI: 'NSE_EQ|INE585B01010',
  SUNPHARMA: 'NSE_EQ|INE044A01036',
  WIPRO: 'NSE_EQ|INE075A01022',
  HCLTECH: 'NSE_EQ|INE860A01027',
  ADANIENT: 'NSE_EQ|INE423A01024',
  ADANIPORTS: 'NSE_EQ|INE742F01042',
  ASIANPAINT: 'NSE_EQ|INE021A01026',
  'BAJAJ-AUTO': 'NSE_EQ|INE917I01010',
  BAJAJFINSV: 'NSE_EQ|INE918I01026',
  BEL: 'NSE_EQ|INE263A01024',
  BPCL: 'NSE_EQ|INE029A01011',
  BRITANNIA: 'NSE_EQ|INE216A01030',
  CIPLA: 'NSE_EQ|INE059A01026',
  COALINDIA: 'NSE_EQ|INE522F01014',
  DIVISLAB: 'NSE_EQ|INE361B01024',
  DLF: 'NSE_EQ|INE271C01023',
  DRREDDY: 'NSE_EQ|INE089A01031',
  EICHERMOT: 'NSE_EQ|INE066A01021',
  GRASIM: 'NSE_EQ|INE047A01021',
  HAL: 'NSE_EQ|INE066F01020',
  HDFCLIFE: 'NSE_EQ|INE795G01014',
  HEROMOTOCO: 'NSE_EQ|INE158A01026',
  HINDALCO: 'NSE_EQ|INE038A01020',
  HINDUNILVR: 'NSE_EQ|INE030A01027',
  INDUSINDBK: 'NSE_EQ|INE095A01012',
  JSWSTEEL: 'NSE_EQ|INE019A01038',
  'M&M': 'NSE_EQ|INE101A01026',
  NESTLEIND: 'NSE_EQ|INE239A01024',
  NTPC: 'NSE_EQ|INE733E01010',
  ONGC: 'NSE_EQ|INE213A01029',
  PNB: 'NSE_EQ|INE160A01022',
  POWERGRID: 'NSE_EQ|INE752E01010',
  SBILIFE: 'NSE_EQ|INE123W01016',
  TATACONSUM: 'NSE_EQ|INE192A01025',
  TATAPOWER: 'NSE_EQ|INE245A01021',
  TECHM: 'NSE_EQ|INE669C01036',
  TITAN: 'NSE_EQ|INE280A01028',
  TRENT: 'NSE_EQ|INE849A01020',
  ULTRACEMCO: 'NSE_EQ|INE481G01011',
  VEDL: 'NSE_EQ|INE205A01025',
  APOLLOHOSP: 'NSE_EQ|INE437A01024',
};

function resolveZerodhaKiteQuoteSymbol(rawSymbol: string): string {
  const clean = normalizeIndianRootSymbol(rawSymbol);
  if (KITE_SYMBOL_MAP[clean]) return KITE_SYMBOL_MAP[clean];
  return `NSE:${clean || 'NIFTY 50'}`;
}

export function resolveUpstoxInstrumentKeyStrict(rawSymbol: string): string | null {
  const trimmed = String(rawSymbol || '').trim();
  if (/^(?:NSE|BSE|MCX|NFO)_[A-Z]+\|.+$/i.test(trimmed)) {
    return trimmed;
  }
  const clean = normalizeIndianRootSymbol(trimmed);
  if (UPSTOX_INDEX_MAP[clean]) return UPSTOX_INDEX_MAP[clean];
  if (UPSTOX_NSE_EQUITY_ISIN_MAP[clean]) return UPSTOX_NSE_EQUITY_ISIN_MAP[clean];
  return null;
}

export function resolveUpstoxInstrumentKey(rawSymbol: string): string {
  return resolveUpstoxInstrumentKeyStrict(rawSymbol) ?? `NSE_EQ|${normalizeIndianRootSymbol(rawSymbol)}`;
}

export async function getConnectedBrokerSessionById(
  env: WorkerEnv,
  userId: string,
  brokerId: IndianBrokerId,
): Promise<StoredPersonalBrokerSession | null> {
  if (!userId || !env.DB || !isValidIndianBrokerId(brokerId)) return null;
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT broker_id, encrypted_payload
     FROM user_broker_connections
     WHERE user_id = ? AND broker_id = ? AND status = 'connected'
     LIMIT 1`,
  )
    .bind(userId, brokerId)
    .first<{ broker_id: string; encrypted_payload: string }>();
  if (!row || !isValidIndianBrokerId(row.broker_id)) return null;
  const { data: creds, needsReEncrypt } = await decryptBrokerCredentialsDetailed(
    env,
    userId,
    row.encrypted_payload,
    row.broker_id,
  );
  if (!creds) return null;
  if (typeof creds.brokerId === 'string' && creds.brokerId.trim() && creds.brokerId.trim() !== row.broker_id) {
    return null;
  }
  if (needsReEncrypt) {
    try {
      const upgraded = await encryptBrokerCredentials(env, userId, { ...creds, brokerId: row.broker_id }, row.broker_id);
      await env.DB.prepare(
        `UPDATE user_broker_connections
         SET encrypted_payload = ?, updated_at_ms = ?
         WHERE user_id = ? AND broker_id = ? AND encrypted_payload = ?`,
      )
        .bind(upgraded, Date.now(), userId, row.broker_id, row.encrypted_payload)
        .run();
    } catch {
      // Best-effort lazy migration
    }
  }
  const accessToken = typeof creds?.accessToken === 'string' ? creds.accessToken.trim() : '';
  if (!accessToken) return null;
  return {
    brokerId: row.broker_id,
    apiKey: typeof creds?.apiKey === 'string' ? creds.apiKey.trim() : undefined,
    clientId: typeof creds?.clientId === 'string' ? creds.clientId.trim() : undefined,
    accessToken,
  };
}

// Bounded per-user pure-data in-isolate micro-caches (zero cross-user sharing, zero cached Promises)
const indianRawCandleCache = new Map<
  string,
  { bars: PersonalIndianCandleBar[]; hasMoreBefore: boolean; expiresAtMs: number }
>();
const indianQuoteMicroCache = new Map<string, { quote: CloudQuoteResponse; expiresAtMs: number }>();
const indianRateLimitCooldownMap = new Map<string, number>();
const indianOptionExpiryCache = new Map<
  string,
  {
    entries: Array<{ code: string; formatted: string; ms: number; label?: string; timestamp?: string | number }>;
    expiresAtMs: number;
  }
>();
const indianOptionChainMicroCache = new Map<
  string,
  { snapshot: EdgeOptionChainSnapshot; expiresAtMs: number }
>();
const INDIAN_CANDLE_CACHE_MAX = 192;
const INDIAN_QUOTE_CACHE_MAX = 192;
const INDIAN_OPTION_CACHE_MAX = 48;

function resolveIndianCandleCacheTtlMs(tfSec: number, hasEndTime: boolean, closedNow: boolean): number {
  if (hasEndTime) return 180_000;
  if (closedNow) return 300_000;
  if (tfSec <= 60) return 15_000;
  if (tfSec <= 300) return 25_000;
  if (tfSec <= 900) return 45_000;
  if (tfSec <= 3_600) return 90_000;
  return 180_000;
}

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, val: V, max: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function clearIndianBrokerIsolateCaches(userId?: string): void {
  if (!userId) {
    indianRawCandleCache.clear();
    indianQuoteMicroCache.clear();
    indianRateLimitCooldownMap.clear();
    indianOptionExpiryCache.clear();
    indianOptionChainMicroCache.clear();
    return;
  }
  const prefix = `${userId}::`;
  for (const map of [
    indianRawCandleCache,
    indianQuoteMicroCache,
    indianRateLimitCooldownMap,
    indianOptionExpiryCache,
    indianOptionChainMicroCache,
  ]) {
    for (const k of Array.from(map.keys())) {
      if (k.startsWith(prefix)) map.delete(k);
    }
  }
}

function isNseClosedNowIst(nowMs = Date.now()): boolean {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  const dow = ist.getUTCDay();
  if (dow === 0 || dow === 6) return true;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins < 9 * 60 || mins > 15 * 60 + 35;
}

async function listDataEligibleIndianBrokerSessions(
  env: WorkerEnv,
  userId: string,
): Promise<StoredPersonalBrokerSession[]> {
  if (!userId || !env.DB) return [];
  await ensureUserBrokersSchema(env.DB);
  const res = await env.DB.prepare(
    `SELECT broker_id, status, is_primary, updated_at_ms, encrypted_payload
     FROM user_broker_connections
     WHERE user_id = ? AND status = 'connected' AND broker_id NOT IN ('coindcx_live', 'delta_live', 'binance_readonly', 'ctrader_live', 'mt5_bridge', 'exness_direct_api')
     ORDER BY is_primary DESC, updated_at_ms DESC
     LIMIT 12`,
  )
    .bind(userId)
    .all<{
      broker_id: string;
      status?: string;
      is_primary?: number;
      updated_at_ms?: number;
      encrypted_payload: string;
    }>();

  const candidates = (res.results ?? [])
    .filter(
      (r) =>
        isValidIndianBrokerId(r.broker_id) &&
        (!r.status || r.status === 'connected') &&
        Boolean(r.encrypted_payload),
    )
    .sort(
      (a, b) =>
        Number(b.is_primary || 0) - Number(a.is_primary || 0) ||
        Number(b.updated_at_ms || 0) - Number(a.updated_at_ms || 0),
    );
  if (candidates.length === 0) return [];

  // Load user's synced broker purposes so if primary broker is set to 'trading' (Live Trading Only),
  // we automatically skip it and fall through to the next connected data-eligible Indian broker!
  const tradingOnlySet = new Set<string>();
  try {
    const pRes = await env.DB.prepare(
      `SELECT broker_id, purpose FROM user_broker_purposes WHERE user_id = ?`,
    )
      .bind(userId)
      .all<{ broker_id: string; purpose: string }>();
    for (const pRow of pRes.results ?? []) {
      if (pRow.purpose === 'trading') {
        tradingOnlySet.add(String(pRow.broker_id || '').trim().toLowerCase());
      }
    }
  } catch {
    // Table not created yet or minimal test D1 mock -> treat all connected as data-eligible
  }

  const out: StoredPersonalBrokerSession[] = [];
  for (const row of candidates) {
    if (!isValidIndianBrokerId(row.broker_id)) continue;
    if (tradingOnlySet.has(row.broker_id.toLowerCase())) continue;
    const { data: creds, needsReEncrypt } = await decryptBrokerCredentialsDetailed(
      env,
      userId,
      row.encrypted_payload,
      row.broker_id,
    );
    if (!creds) continue;
    if (typeof creds.brokerId === 'string' && creds.brokerId.trim() && creds.brokerId.trim() !== row.broker_id) {
      continue;
    }
    if (needsReEncrypt) {
      try {
        const upgraded = await encryptBrokerCredentials(env, userId, { ...creds, brokerId: row.broker_id }, row.broker_id);
        await env.DB.prepare(
          `UPDATE user_broker_connections
           SET encrypted_payload = ?, updated_at_ms = ?
           WHERE user_id = ? AND broker_id = ? AND encrypted_payload = ?`,
        )
          .bind(upgraded, Date.now(), userId, row.broker_id, row.encrypted_payload)
          .run();
      } catch {
        // Best-effort CAS lazy migration to current VAULT_MASTER_KEY
      }
    }
    const accessToken = typeof creds?.accessToken === 'string' ? creds.accessToken.trim() : '';
    if (!accessToken) continue;
    out.push({
      brokerId: row.broker_id,
      apiKey: typeof creds?.apiKey === 'string' ? creds.apiKey.trim() : undefined,
      clientId: typeof creds?.clientId === 'string' ? creds.clientId.trim() : undefined,
      accessToken,
    });
  }
  return out;
}

export interface PersonalIndianCandleBar {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

export type PersonalIndianCandlesDetailedResult =
  | {
      ok: true;
      brokerId: IndianBrokerId;
      candles: PersonalIndianCandleBar[];
      hasMoreBefore: boolean;
      source: string;
      symbol: string;
    }
  | {
      ok: false;
      reason:
        | 'NOT_CONNECTED'
        | 'DATA_API_REQUIRED'
        | 'AUTH_EXPIRED'
        | 'UNSUPPORTED_SYMBOL'
        | 'UNSUPPORTED_BROKER'
        | 'UNSUPPORTED_TIMEFRAME'
        | 'RATE_LIMITED'
        | 'UPSTREAM_ERROR';
      brokerId?: IndianBrokerId;
      error: string;
    };

const IST_OFFSET_MS = 19_800_000;
const DHAN_1980_EPOCH_OFFSET_SEC = 315_532_800;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatIstYmd(utcMs: number): string {
  const d = new Date(utcMs + IST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function normalizeIndianTimeframeKey(rawTf: string): string {
  const trimmed = String(rawTf || '15m').trim();
  if (/^\d+d$/i.test(trimmed)) return `${trimmed.slice(0, -1)}D`;
  if (/^\d+w$/i.test(trimmed)) return `${trimmed.slice(0, -1)}W`;
  if (/^\d+h$/i.test(trimmed)) return `${trimmed.slice(0, -1)}h`;
  // Strictly preserve 'm' (minutes) vs 'M' (months) — NEVER lowercase '1M'/'3M' into '1m'/'3m'!
  return trimmed;
}

function normalizeDhanEpochMs(rawTs: number): number {
  if (!Number.isFinite(rawTs) || rawTs <= 0) return 0;
  if (rawTs > 1e12) return Math.round(rawTs);
  // DhanHQ v2 always returns standard 1970 Unix epoch seconds; only apply legacy v1 1980-epoch
  // offset for implausibly ancient pre-1990 values (< 631_152_000) so 2010..2017 bars are never shifted!
  if (rawTs < 631_152_000) return Math.round((rawTs + DHAN_1980_EPOCH_OFFSET_SEC) * 1000);
  return Math.round(rawTs * 1000);
}

function isCalendarBarComplete(bucketOpenMs: number, targetTf: string, targetSec: number, nowMs: number): boolean {
  const monthMatch = /^(\d+)M$/.exec(targetTf);
  if (monthMatch) {
    const stepMonths = Math.max(1, Number(monthMatch[1]));
    const d = new Date(bucketOpenMs);
    const nextMonthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + stepMonths, 1);
    return nextMonthStart <= nowMs;
  }
  return bucketOpenMs + Math.max(60_000, targetSec * 1000) <= nowMs;
}

function alignIndianCandleBucketMs(openTimeMs: number, targetTf: string, targetSec: number): number {
  const monthMatch = /^(\d+)M$/.exec(targetTf);
  if (monthMatch) {
    const stepMonths = Math.max(1, Number(monthMatch[1]));
    const ist = new Date(openTimeMs + IST_OFFSET_MS);
    const totalMonths = ist.getUTCFullYear() * 12 + ist.getUTCMonth();
    const bucketMonths = Math.floor(totalMonths / stepMonths) * stepMonths;
    return Date.UTC(Math.floor(bucketMonths / 12), bucketMonths % 12, 1);
  }
  if (targetTf === '1W') {
    const ist = new Date(openTimeMs + IST_OFFSET_MS);
    const dow = ist.getUTCDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + diffToMon);
  }
  if (targetTf === '1D') {
    const ist = new Date(openTimeMs + IST_OFFSET_MS);
    return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  }
  const stepMs = Math.max(60_000, targetSec * 1000);
  const ist = new Date(openTimeMs + IST_OFFSET_MS);
  const istMid = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  const sessionOpenUtc = istMid - IST_OFFSET_MS + (9 * 60 + 15) * 60_000;
  if (openTimeMs >= sessionOpenUtc) {
    return sessionOpenUtc + Math.floor((openTimeMs - sessionOpenUtc) / stepMs) * stepMs;
  }
  return sessionOpenUtc - Math.ceil((sessionOpenUtc - openTimeMs) / stepMs) * stepMs;
}

function resampleIndianCandles(
  bars: readonly PersonalIndianCandleBar[],
  targetTf: string,
  targetSec: number,
  nowMs = Date.now(),
): PersonalIndianCandleBar[] {
  if (bars.length === 0) return [];
  const buckets = new Map<number, PersonalIndianCandleBar>();
  for (let i = 0; i < bars.length; i += 1) {
    const c = bars[i];
    const bucketOpen = alignIndianCandleBucketMs(c.openTimeMs, targetTf, targetSec);
    const completeNow = isCalendarBarComplete(bucketOpen, targetTf, targetSec, nowMs);
    const prev = buckets.get(bucketOpen);
    if (!prev) {
      buckets.set(bucketOpen, {
        openTimeMs: bucketOpen,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        isComplete: completeNow && c.isComplete,
      });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
      prev.volume += c.volume;
      prev.isComplete = completeNow && c.isComplete;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

async function fetchDhanBrokerCandles(
  userId: string,
  session: StoredPersonalBrokerSession,
  params: { symbol: string; timeframe: string; limit: number; endTimeMs?: number },
  fetchFn: BrokerFetchLike,
): Promise<PersonalIndianCandlesDetailedResult> {
  const symUpper = params.symbol.trim().toUpperCase();
  const spec = resolveDhanSecuritySpec(symUpper);
  if (!spec) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_SYMBOL',
      brokerId: 'dhan',
      error: `Symbol ${symUpper} is not mapped for DhanHQ charts yet. Try NIFTY50, BANKNIFTY, FINNIFTY, SENSEX, or major NIFTY 50 stocks.`,
    };
  }

  const canonicalTf = normalizeIndianTimeframeKey(params.timeframe);
  const tfMap: Record<
    string,
    { mode: 'intraday' | 'daily'; interval?: '1' | '5' | '15' | '25' | '60'; sec: number; resample: boolean; minDays: number }
  > = {
    '1m': { mode: 'intraday', interval: '1', sec: 60, resample: false, minDays: 7 },
    '2m': { mode: 'intraday', interval: '1', sec: 120, resample: true, minDays: 8 },
    '3m': { mode: 'intraday', interval: '1', sec: 180, resample: true, minDays: 10 },
    '5m': { mode: 'intraday', interval: '5', sec: 300, resample: false, minDays: 18 },
    '10m': { mode: 'intraday', interval: '5', sec: 600, resample: true, minDays: 25 },
    '15m': { mode: 'intraday', interval: '15', sec: 900, resample: false, minDays: 35 },
    '30m': { mode: 'intraday', interval: '15', sec: 1800, resample: true, minDays: 55 },
    '45m': { mode: 'intraday', interval: '15', sec: 2700, resample: true, minDays: 70 },
    '1h': { mode: 'intraday', interval: '60', sec: 3600, resample: false, minDays: 80 },
    '2h': { mode: 'intraday', interval: '60', sec: 7200, resample: true, minDays: 85 },
    '4h': { mode: 'intraday', interval: '60', sec: 14400, resample: true, minDays: 85 },
    '6h': { mode: 'intraday', interval: '60', sec: 21600, resample: true, minDays: 85 },
    '8h': { mode: 'intraday', interval: '60', sec: 28800, resample: true, minDays: 85 },
    '12h': { mode: 'intraday', interval: '60', sec: 43200, resample: true, minDays: 85 },
    '1D': { mode: 'daily', sec: 86400, resample: false, minDays: 540 },
    '1W': { mode: 'daily', sec: 604800, resample: true, minDays: 1400 },
    '1M': { mode: 'daily', sec: 2592000, resample: true, minDays: 2500 },
    '3M': { mode: 'daily', sec: 7776000, resample: true, minDays: 3650 },
    '6M': { mode: 'daily', sec: 15552000, resample: true, minDays: 4500 },
    '12M': { mode: 'daily', sec: 31104000, resample: true, minDays: 5500 },
  };
  const cfg = tfMap[canonicalTf];
  if (!cfg) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_TIMEFRAME',
      brokerId: 'dhan',
      error: `Timeframe ${canonicalTf} is not supported on DhanHQ charts.`,
    };
  }

  const nowMs = Date.now();
  const hasEndTime = Boolean(params.endTimeMs && params.endTimeMs > 0);
  const toMs = hasEndTime ? Math.min(params.endTimeMs!, nowMs) : nowMs;
  const historyFloorMs = cfg.mode === 'daily' ? Date.UTC(2010, 0, 1) : Date.UTC(2020, 0, 1);
  if (toMs <= historyFloorMs) {
    return {
      ok: true,
      brokerId: 'dhan',
      candles: [],
      hasMoreBefore: false,
      source: 'personal_broker:dhan',
      symbol: symUpper,
    };
  }

  const cooldownKey = `${userId}::dhan`;
  const cooldownUntil = indianRateLimitCooldownMap.get(cooldownKey) ?? 0;
  if (cooldownUntil > nowMs) {
    return {
      ok: false,
      reason: 'RATE_LIMITED',
      brokerId: 'dhan',
      error: 'DhanHQ API rate limit cooling down; retrying shortly.',
    };
  }

  const baseKey = cfg.mode === 'daily' ? 'D1' : `M${cfg.interval || '15'}`;
  const endBucket = hasEndTime ? formatIstYmd(toMs) : 'latest';
  const rawCacheKey = `${userId}::dhan::${spec.segment}:${spec.securityId}::${baseKey}::${endBucket}`;
  const cachedRaw = indianRawCandleCache.get(rawCacheKey);

  let rawBars: PersonalIndianCandleBar[];
  let hitFloor = false;
  if (cachedRaw && cachedRaw.expiresAtMs > nowMs) {
    rawBars = cachedRaw.bars;
    hitFloor = !cachedRaw.hasMoreBefore;
  } else {
    const instrument =
      spec.segment === 'IDX_I'
        ? 'INDEX'
        : spec.segment === 'NSE_FNO'
          ? /FUT$/i.test(symUpper)
            ? 'FUTIDX'
            : 'OPTIDX'
          : 'EQUITY';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'access-token': session.accessToken,
      ...(session.clientId ? { 'client-id': session.clientId } : {}),
    };

    const classifyDhanFailure = (status: number, bodyObj: Record<string, unknown> | null): PersonalIndianCandlesDetailedResult => {
      const rawCode = String(bodyObj?.errorCode || bodyObj?.internalErrorCode || '');
      const rawMsg = String(bodyObj?.errorMessage || bodyObj?.internalErrorMessage || bodyObj?.message || '');
      const combined = `${rawCode} ${rawMsg}`.trim();
      if (/806|DH-906|data\s*api|not\s*subscrib|subscribe/i.test(combined)) {
        return {
          ok: false,
          reason: 'DATA_API_REQUIRED',
          brokerId: 'dhan',
          error: `DhanHQ Data API subscription is required on your Dhan account for historical charts (${combined || `HTTP ${status}`}). Activate Data API on web.dhan.co or connect FYERS/Upstox.`,
        };
      }
      if (status === 401 || /DH-901|808|809|token|expired|unauthoriz|invalid.*jwt/i.test(combined)) {
        return {
          ok: false,
          reason: 'AUTH_EXPIRED',
          brokerId: 'dhan',
          error: 'DhanHQ access token expired (24h validity). Reconnect Dhan in Broker Hub to refresh.',
        };
      }
      if (status === 429 || /DH-904|805|rate\s*limit|too\s*many/i.test(combined)) {
        indianRateLimitCooldownMap.set(cooldownKey, Date.now() + 4_000);
        return {
          ok: false,
          reason: 'RATE_LIMITED',
          brokerId: 'dhan',
          error: 'DhanHQ API rate limit reached; retrying shortly.',
        };
      }
      return {
        ok: false,
        reason: 'UPSTREAM_ERROR',
        brokerId: 'dhan',
        error: combined
          ? `DhanHQ chart API error: ${combined}`
          : `DhanHQ chart API returned HTTP ${status}.`,
      };
    };

    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), 9_000) : null;
    try {
      let r: Response;
      let bodyJson: Record<string, unknown> | null = null;
      let usedFromMs = historyFloorMs;
      if (cfg.mode === 'daily') {
        const wantDays = Math.max(cfg.minDays, Math.ceil(params.limit * (cfg.sec / 86400) * 1.6));
        usedFromMs = Math.max(historyFloorMs, toMs - wantDays * 86_400_000);
        const dailyBody: Record<string, unknown> = {
          securityId: String(spec.securityId),
          exchangeSegment: spec.segment,
          instrument,
          oi: false,
          fromDate: formatIstYmd(usedFromMs),
          toDate: formatIstYmd(toMs + 86_400_000),
        };
        if (spec.segment === 'NSE_FNO') {
          dailyBody.expiryCode = 0;
        }
        r = await fetchFn('https://api.dhan.co/v2/charts/historical', {
          method: 'POST',
          headers,
          body: JSON.stringify(dailyBody),
          signal: ac?.signal,
        });
        bodyJson = (await r.json().catch(() => null)) as Record<string, unknown> | null;
      } else {
        // Dhan intraday allows max 90 days per request; cap safely at 85 days and use YYYY-MM-DD per v2 spec
        const estimatedTradingDays = Math.ceil((params.limit * cfg.sec) / (6.25 * 3600)) + 6;
        const wantDays = Math.min(85, Math.max(cfg.minDays, Math.ceil(estimatedTradingDays * 1.55)));
        usedFromMs = Math.max(historyFloorMs, toMs - wantDays * 86_400_000);
        const runIntraday = (withTimeSuffix: boolean) =>
          fetchFn('https://api.dhan.co/v2/charts/intraday', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              securityId: String(spec.securityId),
              exchangeSegment: spec.segment,
              instrument,
              interval: cfg.interval || '15',
              oi: false,
              fromDate: withTimeSuffix ? `${formatIstYmd(usedFromMs)} 09:15:00` : formatIstYmd(usedFromMs),
              toDate: withTimeSuffix ? `${formatIstYmd(toMs)} 15:30:00` : formatIstYmd(toMs),
            }),
            signal: ac?.signal,
          });
        r = await runIntraday(false);
        bodyJson = (await r.json().catch(() => null)) as Record<string, unknown> | null;
        if (!r.ok && r.status === 400) {
          const errCode = String(bodyJson?.errorCode || bodyJson?.internalErrorCode || '');
          const errMsg = String(bodyJson?.errorMessage || bodyJson?.internalErrorMessage || '');
          if (!/806|DH-906|data\s*api|not\s*subscrib/i.test(`${errCode} ${errMsg}`)) {
            r = await runIntraday(true);
            bodyJson = (await r.json().catch(() => null)) as Record<string, unknown> | null;
          }
        }
      }
      hitFloor = usedFromMs <= historyFloorMs;

      if (!r.ok) {
        return classifyDhanFailure(r.status, bodyJson);
      }
      const payload = (bodyJson?.data && typeof bodyJson.data === 'object'
        ? (bodyJson.data as Record<string, unknown>)
        : bodyJson) as {
        open?: unknown[];
        high?: unknown[];
        low?: unknown[];
        close?: unknown[];
        volume?: unknown[];
        timestamp?: unknown[];
        errorCode?: unknown;
        errorMessage?: unknown;
      } | null;

      if (!payload || !Array.isArray(payload.timestamp) || !Array.isArray(payload.close)) {
        if (payload?.errorCode || payload?.errorMessage) {
          return classifyDhanFailure(400, payload as Record<string, unknown>);
        }
        if (hasEndTime) {
          return {
            ok: true,
            brokerId: 'dhan',
            candles: [],
            hasMoreBefore: false,
            source: 'personal_broker:dhan',
            symbol: symUpper,
          };
        }
        return {
          ok: false,
          reason: 'UPSTREAM_ERROR',
          brokerId: 'dhan',
          error: `DhanHQ returned no candle history for ${symUpper} (${canonicalTf}).`,
        };
      }

      const len = Math.min(
        payload.timestamp.length,
        Array.isArray(payload.open) ? payload.open.length : 0,
        Array.isArray(payload.high) ? payload.high.length : 0,
        Array.isArray(payload.low) ? payload.low.length : 0,
        payload.close.length,
      );
      const baseSec = cfg.mode === 'daily' ? 86400 : Number(cfg.interval || 15) * 60;
      const parsedBars: PersonalIndianCandleBar[] = [];
      for (let i = 0; i < len; i += 1) {
        const rawOpenMs = normalizeDhanEpochMs(Number(payload.timestamp[i]));
        const open = Number(payload.open![i]);
        const high = Number(payload.high![i]);
        const low = Number(payload.low![i]);
        const close = Number(payload.close[i]);
        const volume = Array.isArray(payload.volume) ? Number(payload.volume[i]) || 0 : 0;
        if (!rawOpenMs || !Number.isFinite(open) || !Number.isFinite(close) || close <= 0) continue;
        // Normalize daily timestamps from 00:00 IST (18:30 UTC prev day) to canonical IST date UTC midnight
        // so live ticks align to the exact same daily bucket without spawning duplicate bars!
        const openTimeMs =
          cfg.mode === 'daily' ? alignIndianCandleBucketMs(rawOpenMs, '1D', 86400) : rawOpenMs;
        parsedBars.push({
          openTimeMs,
          open,
          high: Number.isFinite(high) ? high : Math.max(open, close),
          low: Number.isFinite(low) ? low : Math.min(open, close),
          close,
          volume: Math.max(0, volume),
          isComplete: openTimeMs + baseSec * 1000 <= nowMs,
        });
      }
      parsedBars.sort((a, b) => a.openTimeMs - b.openTimeMs);
      rawBars = parsedBars;
      if (rawBars.length > 0) {
        const ttlMs = resolveIndianCandleCacheTtlMs(cfg.sec, hasEndTime, isNseClosedNowIst(nowMs));
        setBoundedMapEntry(
          indianRawCandleCache,
          rawCacheKey,
          { bars: rawBars, hasMoreBefore: !hitFloor, expiresAtMs: Date.now() + ttlMs },
          INDIAN_CANDLE_CACHE_MAX,
        );
      }
    } catch (err) {
      return {
        ok: false,
        reason: 'UPSTREAM_ERROR',
        brokerId: 'dhan',
        error: `DhanHQ chart request failed: ${err instanceof Error ? err.message : 'network timeout'}`,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  let finalBars = cfg.resample
    ? resampleIndianCandles(rawBars, canonicalTf, cfg.sec, nowMs)
    : rawBars;
  if (hasEndTime) {
    finalBars = finalBars.filter((b) => b.openTimeMs <= params.endTimeMs!);
  }
  if (finalBars.length === 0) {
    if (hasEndTime) {
      return {
        ok: true,
        brokerId: 'dhan',
        candles: [],
        hasMoreBefore: false,
        source: 'personal_broker:dhan',
        symbol: symUpper,
      };
    }
    return {
      ok: false,
      reason: 'UPSTREAM_ERROR',
      brokerId: 'dhan',
      error: `DhanHQ returned 0 bars for ${symUpper} (${canonicalTf}) in the requested window.`,
    };
  }
  const sliced = finalBars.length > params.limit ? finalBars.slice(-params.limit) : finalBars;
  return {
    ok: true,
    brokerId: 'dhan',
    candles: sliced,
    hasMoreBefore: !hitFloor,
    source: 'personal_broker:dhan',
    symbol: symUpper,
  };
}

async function fetchUpstoxBrokerCandles(
  userId: string,
  session: StoredPersonalBrokerSession,
  params: { symbol: string; timeframe: string; limit: number; endTimeMs?: number },
  fetchFn: BrokerFetchLike,
): Promise<PersonalIndianCandlesDetailedResult> {
  const symUpper = params.symbol.trim().toUpperCase();
  const instKey = resolveUpstoxInstrumentKeyStrict(symUpper);
  if (!instKey) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_SYMBOL',
      brokerId: 'upstox',
      error: `Symbol ${symUpper} is not mapped to an Upstox ISIN instrument key yet. Try NIFTY50, BANKNIFTY, FINNIFTY, SENSEX, or major NIFTY 50 equities.`,
    };
  }
  const canonicalTf = normalizeIndianTimeframeKey(params.timeframe);
  const tfMap: Record<
    string,
    { interval: '1minute' | '30minute' | 'day' | 'week' | 'month'; sec: number; resample: boolean; days: number }
  > = {
    '1m': { interval: '1minute', sec: 60, resample: false, days: 10 },
    '2m': { interval: '1minute', sec: 120, resample: true, days: 12 },
    '3m': { interval: '1minute', sec: 180, resample: true, days: 14 },
    '5m': { interval: '1minute', sec: 300, resample: true, days: 18 },
    '10m': { interval: '1minute', sec: 600, resample: true, days: 22 },
    '15m': { interval: '1minute', sec: 900, resample: true, days: 28 },
    '30m': { interval: '30minute', sec: 1800, resample: false, days: 90 },
    '45m': { interval: '1minute', sec: 2700, resample: true, days: 28 },
    '1h': { interval: '30minute', sec: 3600, resample: true, days: 150 },
    '2h': { interval: '30minute', sec: 7200, resample: true, days: 180 },
    '4h': { interval: '30minute', sec: 14400, resample: true, days: 240 },
    '6h': { interval: '30minute', sec: 21600, resample: true, days: 270 },
    '8h': { interval: '30minute', sec: 28800, resample: true, days: 300 },
    '12h': { interval: '30minute', sec: 43200, resample: true, days: 330 },
    // Upstox v2 /historical-candle/.../day enforces max 1-year window per call (cap at 360 days)
    '1D': { interval: 'day', sec: 86400, resample: false, days: 360 },
    '1W': { interval: 'week', sec: 604800, resample: false, days: 1800 },
    '1M': { interval: 'month', sec: 2592000, resample: false, days: 3600 },
    '3M': { interval: 'month', sec: 7776000, resample: true, days: 3600 },
    '6M': { interval: 'month', sec: 15552000, resample: true, days: 4500 },
    '12M': { interval: 'month', sec: 31104000, resample: true, days: 5500 },
  };
  const cfg = tfMap[canonicalTf];
  if (!cfg) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_TIMEFRAME',
      brokerId: 'upstox',
      error: `Timeframe ${canonicalTf} is not supported on Upstox charts.`,
    };
  }

  const nowMs = Date.now();
  const hasEndTime = Boolean(params.endTimeMs && params.endTimeMs > 0);
  const toMs = hasEndTime ? Math.min(params.endTimeMs!, nowMs) : nowMs;
  const historyFloorMs = Date.UTC(2010, 0, 1);
  if (toMs <= historyFloorMs) {
    return {
      ok: true,
      brokerId: 'upstox',
      candles: [],
      hasMoreBefore: false,
      source: 'personal_broker:upstox',
      symbol: symUpper,
    };
  }

  const cooldownKey = `${userId}::upstox`;
  if ((indianRateLimitCooldownMap.get(cooldownKey) ?? 0) > nowMs) {
    return {
      ok: false,
      reason: 'RATE_LIMITED',
      brokerId: 'upstox',
      error: 'Upstox API rate limit cooling down; retrying shortly.',
    };
  }

  const endBucket = hasEndTime ? formatIstYmd(toMs) : 'latest';
  const rawCacheKey = `${userId}::upstox::${instKey}::${cfg.interval}::${endBucket}`;
  const cachedRaw = indianRawCandleCache.get(rawCacheKey);

  let rawSorted: PersonalIndianCandleBar[];
  let hitFloor = false;
  if (cachedRaw && cachedRaw.expiresAtMs > nowMs) {
    rawSorted = cachedRaw.bars;
    hitFloor = !cachedRaw.hasMoreBefore;
  } else {
    const fromMs = Math.max(historyFloorMs, toMs - cfg.days * 86_400_000);
    hitFloor = fromMs <= historyFloorMs;
    const encodedKey = encodeURIComponent(instKey);
    const headers = { Accept: 'application/json', Authorization: `Bearer ${session.accessToken}` };

    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), 9_000) : null;
    try {
      const histUrl = `https://api.upstox.com/v2/historical-candle/${encodedKey}/${cfg.interval}/${formatIstYmd(toMs)}/${formatIstYmd(fromMs)}`;
      const intraInterval =
        cfg.interval === '1minute' || cfg.interval === '30minute'
          ? cfg.interval
          : cfg.interval === 'day'
            ? '30minute'
            : null;
      const wantsIntradayToday = !hasEndTime && Boolean(intraInterval);
      const [histRes, intraRes] = await Promise.all([
        fetchFn(histUrl, { headers, signal: ac?.signal }),
        wantsIntradayToday && intraInterval
          ? fetchFn(`https://api.upstox.com/v2/historical-candle/intraday/${encodedKey}/${intraInterval}`, {
              headers,
              signal: ac?.signal,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (histRes.status === 401 || intraRes?.status === 401) {
        return {
          ok: false,
          reason: 'AUTH_EXPIRED',
          brokerId: 'upstox',
          error: 'Upstox access token expired. Reconnect Upstox in Broker Hub to refresh.',
        };
      }
      if (histRes.status === 429) {
        indianRateLimitCooldownMap.set(cooldownKey, Date.now() + 4_000);
        return {
          ok: false,
          reason: 'RATE_LIMITED',
          brokerId: 'upstox',
          error: 'Upstox API rate limit reached; retrying shortly.',
        };
      }
      if (!histRes.ok) {
        const errBody = (await histRes.json().catch(() => null)) as {
          errors?: Array<{ errorCode?: string; message?: string }>;
          message?: string;
        } | null;
        const firstErr = errBody?.errors?.[0];
        const detail = [firstErr?.errorCode, firstErr?.message || errBody?.message].filter(Boolean).join(': ');
        return {
          ok: false,
          reason: histRes.status === 400 ? 'UNSUPPORTED_SYMBOL' : 'UPSTREAM_ERROR',
          brokerId: 'upstox',
          error: detail ? `Upstox API error: ${detail}` : `Upstox history API returned HTTP ${histRes.status}.`,
        };
      }

      const byTs = new Map<number, PersonalIndianCandleBar>();
      const baseSec = cfg.interval === '1minute' ? 60 : cfg.interval === '30minute' ? 1800 : cfg.sec;
      const isCalUnit = cfg.interval === 'day' || cfg.interval === 'week' || cfg.interval === 'month';
      const ingestUpstoxRows = async (res: Response | null, foldIntoDaily: boolean) => {
        if (!res || !res.ok) return;
        const json = (await res.json().catch(() => null)) as { data?: { candles?: unknown[] } } | null;
        const rows = json?.data?.candles;
        if (!Array.isArray(rows)) return;
        const intraTodayBars: PersonalIndianCandleBar[] = [];
        for (const row of rows) {
          if (!Array.isArray(row) || row.length < 6) continue;
          const rawOpenMs = typeof row[0] === 'string' ? Date.parse(row[0]) : Number(row[0]);
          const open = Number(row[1]);
          const high = Number(row[2]);
          const low = Number(row[3]);
          const close = Number(row[4]);
          const volume = Number(row[5]) || 0;
          if (!Number.isFinite(rawOpenMs) || !Number.isFinite(close) || close <= 0) continue;
          if (foldIntoDaily) {
            intraTodayBars.push({
              openTimeMs: rawOpenMs,
              open,
              high,
              low,
              close,
              volume: Math.max(0, volume),
              isComplete: false,
            });
            continue;
          }
          const openTimeMs = isCalUnit
            ? alignIndianCandleBucketMs(
                rawOpenMs,
                cfg.interval === 'day' ? '1D' : cfg.interval === 'week' ? '1W' : '1M',
                baseSec,
              )
            : rawOpenMs;
          byTs.set(openTimeMs, {
            openTimeMs,
            open,
            high,
            low,
            close,
            volume: Math.max(0, volume),
            isComplete: isCalendarBarComplete(
              openTimeMs,
              cfg.interval === 'day' ? '1D' : cfg.interval === 'week' ? '1W' : cfg.interval === 'month' ? '1M' : canonicalTf,
              baseSec,
              nowMs,
            ),
          });
        }
        if (foldIntoDaily && intraTodayBars.length > 0) {
          intraTodayBars.sort((a, b) => a.openTimeMs - b.openTimeMs);
          const rolledToday = resampleIndianCandles(intraTodayBars, '1D', 86400, nowMs);
          for (const dBar of rolledToday) {
            byTs.set(dBar.openTimeMs, dBar);
          }
        }
      };
      await ingestUpstoxRows(histRes, false);
      await ingestUpstoxRows(intraRes, cfg.interval === 'day');

      rawSorted = Array.from(byTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      if (rawSorted.length > 0) {
        const ttlMs = hasEndTime ? 90_000 : isNseClosedNowIst(nowMs) ? 120_000 : 12_000;
        setBoundedMapEntry(
          indianRawCandleCache,
          rawCacheKey,
          { bars: rawSorted, hasMoreBefore: !hitFloor, expiresAtMs: Date.now() + ttlMs },
          INDIAN_CANDLE_CACHE_MAX,
        );
      }
    } catch (err) {
      return {
        ok: false,
        reason: 'UPSTREAM_ERROR',
        brokerId: 'upstox',
        error: `Upstox chart request failed: ${err instanceof Error ? err.message : 'network timeout'}`,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  let finalBars = cfg.resample
    ? resampleIndianCandles(rawSorted, canonicalTf, cfg.sec, nowMs)
    : rawSorted;
  if (hasEndTime) {
    finalBars = finalBars.filter((b) => b.openTimeMs <= params.endTimeMs!);
  }
  if (finalBars.length === 0) {
    if (hasEndTime) {
      return {
        ok: true,
        brokerId: 'upstox',
        candles: [],
        hasMoreBefore: false,
        source: 'personal_broker:upstox',
        symbol: symUpper,
      };
    }
    return {
      ok: false,
      reason: 'UPSTREAM_ERROR',
      brokerId: 'upstox',
      error: `Upstox returned no historical candles for ${symUpper} (${canonicalTf}).`,
    };
  }
  const sliced = finalBars.length > params.limit ? finalBars.slice(-params.limit) : finalBars;
  return {
    ok: true,
    brokerId: 'upstox',
    candles: sliced,
    hasMoreBefore: !hitFloor,
    source: 'personal_broker:upstox',
    symbol: symUpper,
  };
}

async function fetchFyersBrokerCandles(
  userId: string,
  session: StoredPersonalBrokerSession,
  params: { symbol: string; timeframe: string; limit: number; endTimeMs?: number },
  fetchFn: BrokerFetchLike,
): Promise<PersonalIndianCandlesDetailedResult> {
  if (!session.apiKey || !session.accessToken) {
    return {
      ok: false,
      reason: 'AUTH_EXPIRED',
      brokerId: 'fyers',
      error: 'FYERS session credentials incomplete. Reconnect FYERS in Broker Hub.',
    };
  }
  const canonicalTf = normalizeIndianTimeframeKey(params.timeframe);
  const resMap: Record<string, { resolution: string; sec: number; resample: boolean }> = {
    '1m': { resolution: '1', sec: 60, resample: false },
    '2m': { resolution: '2', sec: 120, resample: false },
    '3m': { resolution: '3', sec: 180, resample: false },
    '5m': { resolution: '5', sec: 300, resample: false },
    '10m': { resolution: '10', sec: 600, resample: false },
    '15m': { resolution: '15', sec: 900, resample: false },
    '30m': { resolution: '30', sec: 1800, resample: false },
    '45m': { resolution: '45', sec: 2700, resample: false },
    '1h': { resolution: '60', sec: 3600, resample: false },
    '2h': { resolution: '120', sec: 7200, resample: false },
    '4h': { resolution: '240', sec: 14400, resample: false },
    '6h': { resolution: '60', sec: 21600, resample: true },
    '8h': { resolution: '60', sec: 28800, resample: true },
    '12h': { resolution: '60', sec: 43200, resample: true },
    '1D': { resolution: 'D', sec: 86400, resample: false },
    '1W': { resolution: 'D', sec: 604800, resample: true },
    '1M': { resolution: 'D', sec: 2592000, resample: true },
    '3M': { resolution: 'D', sec: 7776000, resample: true },
    '6M': { resolution: 'D', sec: 15552000, resample: true },
    '12M': { resolution: 'D', sec: 31104000, resample: true },
  };
  const cfg = resMap[canonicalTf];
  if (!cfg) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_TIMEFRAME',
      brokerId: 'fyers',
      error: `Timeframe ${canonicalTf} is not supported on FYERS cloud charts.`,
    };
  }

  const nowMs = Date.now();
  const hasEndTime = Boolean(params.endTimeMs && params.endTimeMs > 0);
  const toMs = hasEndTime ? Math.min(params.endTimeMs!, nowMs) : nowMs;
  const historyFloorSec = 946684800; // 2000-01-01
  const toSec = Math.floor(toMs / 1000);
  if (toSec <= historyFloorSec) {
    return {
      ok: true,
      brokerId: 'fyers',
      candles: [],
      hasMoreBefore: false,
      source: 'personal_broker:fyers',
      symbol: params.symbol.trim().toUpperCase(),
    };
  }

  const cooldownKey = `${userId}::fyers`;
  if ((indianRateLimitCooldownMap.get(cooldownKey) ?? 0) > nowMs) {
    return {
      ok: false,
      reason: 'RATE_LIMITED',
      brokerId: 'fyers',
      error: 'FYERS API rate limit cooling down; retrying shortly.',
    };
  }

  const fyersSym = resolveFyersSymbolFromCloud(params.symbol);
  const endBucket = hasEndTime ? formatIstYmd(toMs) : 'latest';
  const rawCacheKey = `${userId}::fyers::${fyersSym}::${cfg.resolution}::${endBucket}`;
  const cachedRaw = indianRawCandleCache.get(rawCacheKey);

  let rawBars: PersonalIndianCandleBar[];
  let hitFloor = false;
  if (cachedRaw && cachedRaw.expiresAtMs > nowMs) {
    rawBars = cachedRaw.bars;
    hitFloor = !cachedRaw.hasMoreBefore;
  } else {
    const limit = Math.max(20, Math.min(1000, Math.floor(params.limit ?? 300)));
    const maxSpanSec = cfg.resolution === 'D' ? 365 * 86400 : 95 * 86400;
    const estCalDays =
      cfg.resolution === 'D'
        ? Math.max(180, Math.ceil(limit * (cfg.sec / 86400) * 1.5))
        : Math.max(7, Math.ceil(((limit * cfg.sec) / (6.25 * 3600)) * 1.6));
    const wantSpanSec = Math.min(maxSpanSec, estCalDays * 86400);
    const fromSec = Math.max(historyFloorSec, toSec - wantSpanSec);
    hitFloor = fromSec <= historyFloorSec;

    const qs = new URLSearchParams({
      symbol: fyersSym,
      resolution: cfg.resolution,
      date_format: '0',
      range_from: String(fromSec),
      range_to: String(toSec),
      cont_flag: '1',
    });

    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), 8_500) : null;
    try {
      const r = await fetchFn(`https://api-t1.fyers.in/data/history?${qs.toString()}`, {
        headers: {
          Accept: 'application/json',
          Authorization: `${session.apiKey}:${session.accessToken}`,
        },
        signal: ac?.signal,
      });
      if (r.status === 401 || r.status === 403) {
        return {
          ok: false,
          reason: 'AUTH_EXPIRED',
          brokerId: 'fyers',
          error: 'FYERS access token expired. Reconnect FYERS in Broker Hub to refresh.',
        };
      }
      if (r.status === 429) {
        indianRateLimitCooldownMap.set(cooldownKey, Date.now() + 4_000);
        return {
          ok: false,
          reason: 'RATE_LIMITED',
          brokerId: 'fyers',
          error: 'FYERS API rate limit reached; retrying shortly.',
        };
      }
      if (!r.ok) {
        return {
          ok: false,
          reason: 'UPSTREAM_ERROR',
          brokerId: 'fyers',
          error: `FYERS history API returned HTTP ${r.status}.`,
        };
      }
      const json = (await r.json()) as { s?: string; code?: number; message?: string; candles?: unknown[] };
      if (json?.s === 'no_data') {
        return {
          ok: true,
          brokerId: 'fyers',
          candles: [],
          hasMoreBefore: false,
          source: 'personal_broker:fyers',
          symbol: params.symbol.trim().toUpperCase(),
        };
      }
      if (
        json?.s === 'error' &&
        (json.code === -16 || json.code === -17 || json.code === -15 || json.code === -8 || /token|auth|expired/i.test(String(json.message || '')))
      ) {
        return {
          ok: false,
          reason: 'AUTH_EXPIRED',
          brokerId: 'fyers',
          error: 'FYERS access token expired. Reconnect FYERS in Broker Hub to refresh.',
        };
      }
      if (json?.s !== 'ok' || !Array.isArray(json.candles) || json.candles.length === 0) {
        return {
          ok: false,
          reason: 'UPSTREAM_ERROR',
          brokerId: 'fyers',
          error: json?.message ? `FYERS: ${json.message}` : `FYERS returned no candles for ${params.symbol.toUpperCase()}.`,
        };
      }

      const baseSec = cfg.resolution === 'D' ? 86400 : Number(cfg.resolution) * 60 || cfg.sec;
      rawBars = json.candles
        .filter((row): row is [number, number, number, number, number, number] => Array.isArray(row) && row.length >= 6)
        .map((row) => {
          const rawOpenMs = Number(row[0]) * 1000;
          const openTimeMs =
            cfg.resolution === 'D' ? alignIndianCandleBucketMs(rawOpenMs, '1D', 86400) : rawOpenMs;
          return {
            openTimeMs,
            open: Number(row[1]),
            high: Number(row[2]),
            low: Number(row[3]),
            close: Number(row[4]),
            volume: Number(row[5]) || 0,
            isComplete: openTimeMs + baseSec * 1000 <= nowMs,
          };
        })
        .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
        .sort((a, b) => a.openTimeMs - b.openTimeMs);

      if (rawBars.length > 0) {
        const ttlMs = resolveIndianCandleCacheTtlMs(cfg.sec, hasEndTime, isNseClosedNowIst(nowMs));
        setBoundedMapEntry(
          indianRawCandleCache,
          rawCacheKey,
          { bars: rawBars, hasMoreBefore: !hitFloor, expiresAtMs: Date.now() + ttlMs },
          INDIAN_CANDLE_CACHE_MAX,
        );
      }
    } catch (err) {
      return {
        ok: false,
        reason: 'UPSTREAM_ERROR',
        brokerId: 'fyers',
        error: `FYERS history request failed: ${err instanceof Error ? err.message : 'network timeout'}`,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  let finalBars = cfg.resample
    ? resampleIndianCandles(rawBars, canonicalTf, cfg.sec, nowMs)
    : rawBars;
  if (hasEndTime) {
    finalBars = finalBars.filter((b) => b.openTimeMs <= params.endTimeMs!);
  }
  const sliced = finalBars.length > params.limit ? finalBars.slice(-params.limit) : finalBars;
  return {
    ok: true,
    brokerId: 'fyers',
    candles: sliced,
    hasMoreBefore: !hitFloor && sliced.length > 0,
    source: 'personal_broker:fyers',
    symbol: params.symbol.trim().toUpperCase(),
  };
}

export async function fetchPersonalBrokerNseCandlesDetailed(
  env: WorkerEnv,
  userId: string,
  params: { symbol: string; timeframe: string; limit?: number; endTimeMs?: number },
  fetchFn: BrokerFetchLike = (input, init) => fetch(input, init),
): Promise<PersonalIndianCandlesDetailedResult> {
  const sessions = await listDataEligibleIndianBrokerSessions(env, userId);
  if (sessions.length === 0) {
    return {
      ok: false,
      reason: 'NOT_CONNECTED',
      error: 'Connect your own Indian broker in Broker Hub to stream live NSE market data.',
    };
  }
  const safeLimit = Math.max(20, Math.min(1000, Math.floor(params.limit ?? 300)));
  const normParams = {
    symbol: params.symbol,
    timeframe: params.timeframe,
    limit: safeLimit,
    endTimeMs: params.endTimeMs,
  };

  let primaryError: PersonalIndianCandlesDetailedResult | null = null;
  for (const session of sessions) {
    let res: PersonalIndianCandlesDetailedResult;
    if (session.brokerId === 'dhan') {
      res = await fetchDhanBrokerCandles(userId, session, normParams, fetchFn);
    } else if (session.brokerId === 'fyers') {
      res = await fetchFyersBrokerCandles(userId, session, normParams, fetchFn);
    } else if (session.brokerId === 'upstox') {
      res = await fetchUpstoxBrokerCandles(userId, session, normParams, fetchFn);
    } else {
      const brokerMeta = getIndianBrokerDescriptor(session.brokerId);
      const brokerLabel = brokerMeta?.name || session.brokerId.toUpperCase();
      res = {
        ok: false,
        reason: 'UNSUPPORTED_BROKER',
        brokerId: session.brokerId,
        error: `${brokerLabel} is connected for live quotes, but ${brokerLabel} historical chart sync is not enabled yet. Connect Dhan (Data API), FYERS, or Upstox for full NSE historical charts.`,
      };
    }

    if (res.ok) {
      return res;
    }
    if (!primaryError) {
      primaryError = res;
    }
    // Fail over cleanly to the next connected data-eligible Indian broker when primary cannot serve
    // historical candles (e.g. Dhan without Data API, Zerodha/Angel quote-only, expired token, unmapped symbol)
    if (
      res.reason === 'DATA_API_REQUIRED' ||
      res.reason === 'UNSUPPORTED_BROKER' ||
      res.reason === 'UNSUPPORTED_SYMBOL' ||
      res.reason === 'AUTH_EXPIRED'
    ) {
      continue;
    }
    break;
  }

  return (
    primaryError ?? {
      ok: false,
      reason: 'UPSTREAM_ERROR',
      error: 'Could not load historical candles from your connected Indian broker.',
    }
  );
}

export async function fetchPersonalBrokerNseCandles(
  env: WorkerEnv,
  userId: string,
  params: { symbol: string; timeframe: string; limit?: number; endTimeMs?: number },
  fetchFn: BrokerFetchLike = (input, init) => fetch(input, init),
): Promise<{
  candles: PersonalIndianCandleBar[];
  hasMoreBefore: boolean;
  source: string;
  symbol: string;
} | null> {
  const res = await fetchPersonalBrokerNseCandlesDetailed(env, userId, params, fetchFn);
  if (!res.ok) return null;
  return {
    candles: res.candles,
    hasMoreBefore: res.hasMoreBefore,
    source: res.source,
    symbol: res.symbol,
  };
}

/**
 * Fetches an NSE live quote directly through the authenticated user's OWN primary
 * connected personal broker session (isolated strictly per user JWT).
 * Returns `null` when unavailable so caller can seamlessly fall back to Central Hub.
 */
export async function fetchPersonalBrokerNseQuote(
  env: WorkerEnv,
  userId: string,
  rawSymbol: string,
  fetchFn: BrokerFetchLike = (input, init) => fetch(input, init),
): Promise<CloudQuoteResponse | null> {
  const sessions = await listDataEligibleIndianBrokerSessions(env, userId);
  if (sessions.length === 0) return null;

  const symKey = normalizeIndianRootSymbol(rawSymbol);
  const nowMs = Date.now();
  const primaryCacheKey = `${userId}::${sessions[0].brokerId}::${symKey}`;
  const cachedQuote = indianQuoteMicroCache.get(primaryCacheKey);
  if (cachedQuote && cachedQuote.expiresAtMs > nowMs) {
    return cachedQuote.quote;
  }

  for (const session of sessions) {
    const qCacheKey = `${userId}::${session.brokerId}::${symKey}`;
    const q = await fetchPersonalBrokerNseQuoteForSession(session, rawSymbol, fetchFn);
    if (q) {
      setBoundedMapEntry(
        indianQuoteMicroCache,
        qCacheKey,
        { quote: q, expiresAtMs: Date.now() + 2_500 },
        INDIAN_QUOTE_CACHE_MAX,
      );
      return q;
    }
  }
  return null;
}

async function fetchPersonalBrokerNseQuoteForSession(
  session: StoredPersonalBrokerSession,
  rawSymbol: string,
  fetchFn: BrokerFetchLike,
): Promise<CloudQuoteResponse | null> {

  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), 4_500) : null;
  try {
    if (session.brokerId === 'fyers' && session.apiKey) {
      const fyersSym = resolveFyersSymbolFromCloud(rawSymbol);
      const r = await fetchFn(
        `https://api-t1.fyers.in/data/quotes?symbols=${encodeURIComponent(fyersSym)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `${session.apiKey}:${session.accessToken}`,
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        s?: string;
        d?: Array<{ v?: { lp?: number; bid?: number; ask?: number; chp?: number; tt?: number } }>;
      };
      const v = json?.s === 'ok' && Array.isArray(json.d) ? json.d[0]?.v : null;
      if (!v || typeof v.lp !== 'number' || !Number.isFinite(v.lp) || v.lp <= 0) return null;
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(v.lp.toFixed(2)),
        bid: typeof v.bid === 'number' && v.bid > 0 ? Number(v.bid.toFixed(2)) : null,
        ask: typeof v.ask === 'number' && v.ask > 0 ? Number(v.ask.toFixed(2)) : null,
        changePercent: typeof v.chp === 'number' && Number.isFinite(v.chp) ? Number(v.chp.toFixed(2)) : null,
        updatedAtMs: typeof v.tt === 'number' && v.tt > 0 ? v.tt * 1000 : Date.now(),
        source: 'personal_broker:fyers',
      };
    }

    if (session.brokerId === 'zerodha' && session.apiKey) {
      const kiteSym = resolveZerodhaKiteQuoteSymbol(rawSymbol);
      const r = await fetchFn(
        `https://api.kite.trade/quote?i=${encodeURIComponent(kiteSym)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `token ${session.apiKey}:${session.accessToken}`,
            'X-Kite-Version': '3',
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        data?: Record<string, {
          last_price?: number;
          ohlc?: { close?: number };
          depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
        }>;
      };
      const item = json?.data?.[kiteSym] ?? Object.values(json?.data || {})[0];
      const lp = Number(item?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(item?.ohlc?.close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(item?.depth?.buy?.[0]?.price);
      const ask = Number(item?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:zerodha',
      };
    }

    if (session.brokerId === 'upstox') {
      const instKey = resolveUpstoxInstrumentKey(rawSymbol);
      const r = await fetchFn(
        `https://api.upstox.com/v2/market-quote/quotes?instrument_key=${encodeURIComponent(instKey)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        data?: Record<string, {
          last_price?: number;
          net_change?: number;
          ohlc?: { close?: number };
          depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
        }>;
      };
      const item = json?.data?.[instKey] ?? Object.values(json?.data || {})[0];
      const lp = Number(item?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(item?.ohlc?.close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(item?.depth?.buy?.[0]?.price);
      const ask = Number(item?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:upstox',
      };
    }

    if (session.brokerId === 'dhan' && session.clientId) {
      const spec = resolveDhanSecuritySpec(rawSymbol);
      if (!spec) return null;
      const r = await fetchFn('https://api.dhan.co/v2/marketfeed/quote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': session.accessToken,
          'client-id': session.clientId,
        },
        body: JSON.stringify({ [spec.segment]: [spec.securityId] }),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        data?: Record<string, Record<string, {
          last_price?: number;
          ohlc?: { close?: number };
          depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
        }>>;
      };
      const segMap = json?.data?.[spec.segment];
      const item = segMap?.[String(spec.securityId)] ?? (segMap ? Object.values(segMap)[0] : null);
      const lp = Number(item?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(item?.ohlc?.close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(item?.depth?.buy?.[0]?.price);
      const ask = Number(item?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:dhan',
      };
    }

    if (session.brokerId === 'samco') {
      const cleanSym = normalizeIndianRootSymbol(rawSymbol);
      const r = await fetchFn(
        `https://api.stocknote.com/quote/getQuote?symbolName=${encodeURIComponent(cleanSym)}&exchange=NSE`,
        {
          headers: { Accept: 'application/json', 'x-session-token': session.accessToken },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        lastTradedPrice?: string | number;
        previousClose?: string | number;
        changePercentage?: string | number;
        bestBids?: Array<{ price?: string | number }>;
        bestAsks?: Array<{ price?: string | number }>;
      };
      const lp = Number(json?.lastTradedPrice);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(json?.previousClose);
      const rawPct = Number(json?.changePercentage);
      const pct = Number.isFinite(rawPct)
        ? Number(rawPct.toFixed(2))
        : Number.isFinite(prevClose) && prevClose > 0
          ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      const bid = Number(json?.bestBids?.[0]?.price);
      const ask = Number(json?.bestAsks?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:samco',
      };
    }

    if (session.brokerId === 'groww') {
      const cleanSym = normalizeIndianRootSymbol(rawSymbol);
      const r = await fetchFn(
        `https://api.groww.in/v1/live-data/quote?exchange=NSE&segment=CASH&trading_symbol=${encodeURIComponent(cleanSym)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
            'X-API-VERSION': '1.0',
            ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        payload?: {
          last_price?: number;
          day_change_perc?: number;
          ohlc?: { close?: number };
          depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
        };
        last_price?: number;
      };
      const p = json?.payload ?? json;
      const lp = Number(p?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(json?.payload?.ohlc?.close);
      const rawPct = Number(json?.payload?.day_change_perc);
      const pct = Number.isFinite(rawPct)
        ? Number(rawPct.toFixed(2))
        : Number.isFinite(prevClose) && prevClose > 0
          ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      const bid = Number(json?.payload?.depth?.buy?.[0]?.price);
      const ask = Number(json?.payload?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:groww',
      };
    }

    if (session.brokerId === 'fivepaisa') {
      const cleanSym = normalizeIndianRootSymbol(rawSymbol);
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V1/MarketFeed', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${session.accessToken}`,
        },
        body: JSON.stringify({
          head: { key: session.apiKey || session.clientId || '' },
          body: {
            Count: 1,
            MarketFeedData: [{ Exch: 'N', ExchType: 'C', Symbol: cleanSym }],
            ClientLoginType: 0,
            RefreshRate: 'H',
          },
        }),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        body?: { Data?: Array<{ LastRate?: number; PClose?: number; ChgPcnt?: number }> };
      };
      const row = json?.body?.Data?.[0];
      const lp = Number(row?.LastRate);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(row?.PClose);
      const rawPct = Number(row?.ChgPcnt);
      const pct = Number.isFinite(rawPct)
        ? Number(rawPct.toFixed(2))
        : Number.isFinite(prevClose) && prevClose > 0
          ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: null,
        ask: null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:fivepaisa',
      };
    }

    if (session.brokerId === 'sahi') {
      const cleanSym = normalizeIndianRootSymbol(rawSymbol);
      const r = await fetchFn(
        `https://api.sahi.com/v1/market/quote?exchange=NSE&symbol=${encodeURIComponent(cleanSym)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
            ...(session.clientId ? { 'X-Client-Id': session.clientId } : {}),
            ...(session.apiKey ? { 'X-Api-Key': session.apiKey } : {}),
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        data?: { ltp?: number; last_price?: number; prev_close?: number; bid?: number; ask?: number };
        ltp?: number;
      };
      const d = json?.data ?? json;
      const lp = Number(d?.ltp ?? json?.data?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(json?.data?.prev_close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(json?.data?.bid);
      const ask = Number(json?.data?.ask);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:sahi',
      };
    }

    if (session.brokerId === 'angelone' && session.apiKey) {
      const spec = resolveDhanSecuritySpec(rawSymbol);
      const token = spec ? String(spec.securityId) : null;
      if (!token) return null;
      const exch = spec?.segment === 'BSE_EQ' ? 'BSE' : 'NSE';
      const r = await fetchFn('https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': session.apiKey,
        },
        body: JSON.stringify({ mode: 'FULL', exchangeTokens: { [exch]: [token] } }),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: boolean;
        data?: {
          fetched?: Array<{
            ltp?: number;
            close?: number;
            percentChange?: number;
            depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
          }>;
        };
      };
      const row = json?.data?.fetched?.[0];
      const lp = Number(row?.ltp);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(row?.close);
      const rawPct = Number(row?.percentChange);
      const pct = Number.isFinite(rawPct)
        ? Number(rawPct.toFixed(2))
        : Number.isFinite(prevClose) && prevClose > 0
          ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      const bid = Number(row?.depth?.buy?.[0]?.price);
      const ask = Number(row?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:angelone',
      };
    }

    if (session.brokerId === 'motilal' && session.apiKey) {
      const spec = resolveDhanSecuritySpec(rawSymbol);
      if (!spec) return null;
      const r = await fetchFn('https://openapi.motilaloswal.com/rest/marketdata/v1/getltpdata', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: session.accessToken,
          ApiKey: session.apiKey,
          UserAgent: 'MOSL/V.1.1.0',
          SourceId: 'WEB',
          ClientLocalIp: '127.0.0.1',
          ClientPublicIp: '127.0.0.1',
          MacAddress: '00:00:00:00:00:00',
          vendorinfo: session.clientId || '',
        },
        body: JSON.stringify({
          exchange: spec.segment === 'BSE_EQ' ? 'BSE' : 'NSE',
          scripcode: spec.securityId,
        }),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        data?: { ltp?: number; close?: number; bidprice?: number; askprice?: number };
      };
      const lp = Number(json?.data?.ltp);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(json?.data?.close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(json?.data?.bidprice);
      const ask = Number(json?.data?.askprice);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:motilal',
      };
    }
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  return null;
}

/**
 * Batch fetches Watchlist NSE quotes directly via the user's primary connected
 * personal broker session (FYERS / Zerodha Kite) with zero cross-user sharing.
 */
export async function fetchPersonalBrokerNseBulkQuotes(
  env: WorkerEnv,
  userId: string,
  items: ReadonlyArray<{ id: string; symbol: string }>,
  fetchFn: BrokerFetchLike = (input, init) => fetch(input, init),
): Promise<{ tickers: Record<string, [number, number | null]>; source: string } | null> {
  const sessions = await listDataEligibleIndianBrokerSessions(env, userId);
  if (sessions.length === 0 || items.length === 0) return null;

  for (const session of sessions) {
    const res = await fetchPersonalBrokerNseBulkQuotesForSession(session, items, fetchFn);
    if (res && Object.keys(res.tickers).length > 0) {
      return res;
    }
  }
  return null;
}

async function fetchPersonalBrokerNseBulkQuotesForSession(
  session: StoredPersonalBrokerSession,
  items: ReadonlyArray<{ id: string; symbol: string }>,
  fetchFn: BrokerFetchLike,
): Promise<{ tickers: Record<string, [number, number | null]>; source: string } | null> {

  const tickers: Record<string, [number, number | null]> = {};
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), 5_500) : null;
  try {
    if (session.brokerId === 'fyers' && session.apiKey) {
      const mapByCanon = new Map<string, string>();
      const canonSyms: string[] = [];
      for (const it of items.slice(0, 50)) {
        const canon = resolveFyersSymbolFromCloud(it.symbol);
        if (!mapByCanon.has(canon)) {
          mapByCanon.set(canon, it.id);
          canonSyms.push(canon);
        }
      }
      const r = await fetchFn(
        `https://api-t1.fyers.in/data/quotes?symbols=${encodeURIComponent(canonSyms.join(','))}`,
        {
          headers: { Accept: 'application/json', Authorization: `${session.apiKey}:${session.accessToken}` },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        s?: string;
        d?: Array<{ n?: string; v?: { lp?: number; chp?: number } }>;
      };
      if (json?.s === 'ok' && Array.isArray(json.d)) {
        for (const row of json.d) {
          const canon = String(row?.n || '').trim().toUpperCase();
          const lp = Number(row?.v?.lp);
          const id = mapByCanon.get(canon);
          if (!id || !Number.isFinite(lp) || lp <= 0) continue;
          const chp = typeof row?.v?.chp === 'number' && Number.isFinite(row.v.chp) ? Number(row.v.chp.toFixed(2)) : null;
          tickers[id] = [Number(lp.toFixed(2)), chp];
        }
      }
      return Object.keys(tickers).length > 0 ? { tickers, source: 'personal_broker:fyers' } : null;
    }

    if (session.brokerId === 'zerodha' && session.apiKey) {
      const mapByKite = new Map<string, string>();
      const qs: string[] = [];
      for (const it of items.slice(0, 50)) {
        const k = resolveZerodhaKiteQuoteSymbol(it.symbol);
        if (!mapByKite.has(k)) {
          mapByKite.set(k, it.id);
          qs.push(`i=${encodeURIComponent(k)}`);
        }
      }
      const r = await fetchFn(
        `https://api.kite.trade/quote?${qs.join('&')}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `token ${session.apiKey}:${session.accessToken}`,
            'X-Kite-Version': '3',
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        data?: Record<string, { last_price?: number; ohlc?: { close?: number } }>;
      };
      if (json?.data && typeof json.data === 'object') {
        for (const [k, item] of Object.entries(json.data)) {
          const id = mapByKite.get(k);
          const lp = Number(item?.last_price);
          if (!id || !Number.isFinite(lp) || lp <= 0) continue;
          const prevClose = Number(item?.ohlc?.close);
          const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
          tickers[id] = [Number(lp.toFixed(2)), pct];
        }
      }
      return Object.keys(tickers).length > 0 ? { tickers, source: 'personal_broker:zerodha' } : null;
    }

    if (session.brokerId === 'upstox') {
      const mapByKey = new Map<string, string>();
      const keys: string[] = [];
      for (const it of items.slice(0, 50)) {
        const k = resolveUpstoxInstrumentKeyStrict(it.symbol);
        if (!k) continue;
        if (!mapByKey.has(k)) {
          mapByKey.set(k, it.id);
          keys.push(k);
        }
      }
      if (keys.length === 0) return null;
      const r = await fetchFn(
        `https://api.upstox.com/v2/market-quote/quotes?instrument_key=${encodeURIComponent(keys.join(','))}`,
        {
          headers: { Accept: 'application/json', Authorization: `Bearer ${session.accessToken}` },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        data?: Record<string, { instrument_token?: string; last_price?: number; ohlc?: { close?: number } }>;
      };
      if (json?.data && typeof json.data === 'object') {
        for (const [k, item] of Object.entries(json.data)) {
          const id = mapByKey.get(k) ?? (item?.instrument_token ? mapByKey.get(item.instrument_token) : undefined);
          const lp = Number(item?.last_price);
          if (!id || !Number.isFinite(lp) || lp <= 0) continue;
          const prevClose = Number(item?.ohlc?.close);
          const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
          tickers[id] = [Number(lp.toFixed(2)), pct];
        }
      }
      return Object.keys(tickers).length > 0 ? { tickers, source: 'personal_broker:upstox' } : null;
    }

    if (session.brokerId === 'dhan' && session.clientId) {
      const bySeg: Record<string, number[]> = {};
      const mapBySegId = new Map<string, string>();
      for (const it of items.slice(0, 50)) {
        const spec = resolveDhanSecuritySpec(it.symbol);
        if (!spec) continue;
        const composite = `${spec.segment}:${spec.securityId}`;
        if (!mapBySegId.has(composite)) {
          mapBySegId.set(composite, it.id);
          if (!bySeg[spec.segment]) bySeg[spec.segment] = [];
          bySeg[spec.segment].push(spec.securityId);
        }
      }
      if (Object.keys(bySeg).length === 0) return null;
      const r = await fetchFn('https://api.dhan.co/v2/marketfeed/quote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': session.accessToken,
          'client-id': session.clientId,
        },
        body: JSON.stringify(bySeg),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        data?: Record<string, Record<string, { last_price?: number; ohlc?: { close?: number } }>>;
      };
      if (json?.data && typeof json.data === 'object') {
        for (const [seg, entries] of Object.entries(json.data)) {
          if (!entries || typeof entries !== 'object') continue;
          for (const [secId, item] of Object.entries(entries)) {
            const id = mapBySegId.get(`${seg}:${secId}`);
            const lp = Number(item?.last_price);
            if (!id || !Number.isFinite(lp) || lp <= 0) continue;
            const prevClose = Number(item?.ohlc?.close);
            const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
            tickers[id] = [Number(lp.toFixed(2)), pct];
          }
        }
      }
      return Object.keys(tickers).length > 0 ? { tickers, source: 'personal_broker:dhan' } : null;
    }
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  return null;
}

// ── Community Broker Integration Requests & Priority Voting (D1 Persistent) ──

export interface BrokerIntegrationRequestItem {
  brokerKey: string;
  brokerName: string;
  voteCount: number;
  lastPlatform: string;
  updatedAtMs: number;
}

const brokerRequestsSchemaEnsured = new WeakSet<object>();

export async function ensureBrokerRequestsSchema(db: D1DatabaseLike): Promise<void> {
  if (brokerRequestsSchemaEnsured.has(db as unknown as object)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS broker_integration_requests (
        broker_key TEXT PRIMARY KEY,
        broker_name TEXT NOT NULL,
        vote_count INTEGER NOT NULL DEFAULT 1,
        last_platform TEXT NOT NULL DEFAULT 'web',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS broker_request_votes (
        voter_key TEXT NOT NULL,
        broker_key TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (voter_key, broker_key)
      )`,
    ),
  ]);
  brokerRequestsSchemaEnsured.add(db as unknown as object);
}

export function normalizeBrokerRequestInput(rawName: string): {
  ok: true;
  brokerKey: string;
  brokerName: string;
} | {
  ok: false;
  error: string;
} {
  const cleaned = String(rawName || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2) {
    return { ok: false, error: 'Broker name must be at least 2 characters.' };
  }
  if (cleaned.length > 60) {
    return { ok: false, error: 'Broker name must be 60 characters or fewer.' };
  }
  const brokerKey = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (brokerKey.length < 2) {
    return { ok: false, error: 'Enter a valid broker or exchange name.' };
  }
  return { ok: true, brokerKey, brokerName: cleaned };
}

export async function submitBrokerIntegrationRequest(
  env: WorkerEnv,
  voterKey: string,
  rawBrokerName: string,
  rawPlatform?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const normalized = normalizeBrokerRequestInput(rawBrokerName);
  if (!normalized.ok) {
    return { status: 400, body: { ok: false, error: normalized.error } };
  }
  if (!env.DB) {
    return { status: 503, body: { ok: false, error: 'Database unavailable.' } };
  }

  const platformClean = String(rawPlatform || 'web').trim().toLowerCase();
  const platform =
    platformClean === 'desktop' || platformClean === 'mobile' || platformClean === 'web'
      ? platformClean
      : 'web';
  const safeVoter = String(voterKey || 'anon').trim().slice(0, 128) || 'anon';
  const nowMs = Date.now();

  await ensureBrokerRequestsSchema(env.DB);

  const existingVote = await env.DB.prepare(
    'SELECT broker_key FROM broker_request_votes WHERE voter_key = ? AND broker_key = ? LIMIT 1',
  )
    .bind(safeVoter, normalized.brokerKey)
    .first<{ broker_key: string }>();

  let alreadyVoted = Boolean(existingVote);

  if (!alreadyVoted) {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO broker_request_votes (voter_key, broker_key, created_at_ms)
         VALUES (?, ?, ?)`,
      ).bind(safeVoter, normalized.brokerKey, nowMs),
      env.DB.prepare(
        `INSERT INTO broker_integration_requests
           (broker_key, broker_name, vote_count, last_platform, created_at_ms, updated_at_ms)
         VALUES (?, ?, 1, ?, ?, ?)
         ON CONFLICT(broker_key) DO UPDATE SET
           vote_count = broker_integration_requests.vote_count + 1,
           last_platform = excluded.last_platform,
           updated_at_ms = excluded.updated_at_ms`,
      ).bind(normalized.brokerKey, normalized.brokerName, platform, nowMs, nowMs),
    ]);
  }

  const row = await env.DB.prepare(
    `SELECT broker_key, broker_name, vote_count, last_platform, updated_at_ms
     FROM broker_integration_requests
     WHERE broker_key = ?
     LIMIT 1`,
  )
    .bind(normalized.brokerKey)
    .first<{
      broker_key: string;
      broker_name: string;
      vote_count: number;
      last_platform: string;
      updated_at_ms: number;
    }>();

  const item: BrokerIntegrationRequestItem = row
    ? {
        brokerKey: row.broker_key,
        brokerName: row.broker_name,
        voteCount: Number(row.vote_count) || 1,
        lastPlatform: row.last_platform || platform,
        updatedAtMs: Number(row.updated_at_ms) || nowMs,
      }
    : {
        brokerKey: normalized.brokerKey,
        brokerName: normalized.brokerName,
        voteCount: 1,
        lastPlatform: platform,
        updatedAtMs: nowMs,
      };

  return {
    status: 200,
    body: {
      ok: true,
      alreadyVoted,
      request: item,
      message: alreadyVoted
        ? `Your vote for ${item.brokerName} is already counted (${item.voteCount} total).`
        : `Recorded priority request for ${item.brokerName} (${item.voteCount} ${item.voteCount === 1 ? 'vote' : 'votes'}).`,
    },
  };
}

export async function listTopBrokerRequests(
  env: WorkerEnv,
  limit = 25,
): Promise<BrokerIntegrationRequestItem[]> {
  if (!env.DB) return [];
  const safeLimit = Math.min(100, Math.max(1, Math.floor(Number(limit) || 25)));
  await ensureBrokerRequestsSchema(env.DB);
  const { results } = await env.DB.prepare(
    `SELECT broker_key, broker_name, vote_count, last_platform, updated_at_ms
     FROM broker_integration_requests
     ORDER BY vote_count DESC, updated_at_ms DESC
     LIMIT ?`,
  )
    .bind(safeLimit)
    .all<{
      broker_key: string;
      broker_name: string;
      vote_count: number;
      last_platform: string;
      updated_at_ms: number;
    }>();

  return (results || []).map((r) => ({
    brokerKey: r.broker_key,
    brokerName: r.broker_name,
    voteCount: Number(r.vote_count) || 1,
    lastPlatform: r.last_platform || 'web',
    updatedAtMs: Number(r.updated_at_ms) || 0,
  }));
}

// ============================================================================
// Personal BYO-Broker Live Option Chain Engine (FYERS v3, DhanHQ v2, Upstox v2, Delta v2)
// Strict per-user credential isolation, zero server-side D1 market-data persistence.
// ============================================================================

export type PersonalOptionChainErrorCode =
  | 'NOT_CONNECTED'
  | 'AUTH_EXPIRED'
  | 'DATA_API_REQUIRED'
  | 'UNSUPPORTED_BROKER'
  | 'UNSUPPORTED_SYMBOL'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR';

export interface PersonalOptionChainResult {
  ok: boolean;
  code?: PersonalOptionChainErrorCode;
  brokerId?: string;
  snapshot: EdgeOptionChainSnapshot;
}

function formatFyersPersonalAuthHeader(session: StoredPersonalBrokerSession): string | null {
  const token = String(session.accessToken || '').trim();
  if (!token) return null;
  if (token.includes(':')) return token;
  const appId = String(session.apiKey || '').trim();
  if (!appId) return null;
  return `${appId}:${token}`;
}

function matchRequestedExpiryEntry<T extends { code: string; formatted: string }>(
  entries: readonly T[],
  requestedExpiry: string,
): T | undefined {
  const req = requestedExpiry.trim().toUpperCase();
  if (!req) return undefined;
  return entries.find(
    (e) =>
      e.code.toUpperCase() === req ||
      e.formatted.toUpperCase() === req,
  );
}

async function fetchJsonWithAbort<T>(
  fetchFn: BrokerFetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = 8_500,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(url, { ...init, signal: ac?.signal });
    if (!res.ok) {
      let errData: T | null = null;
      try {
        errData = (await res.json()) as T;
      } catch {
        // ignore non-JSON error body
      }
      return { ok: false, status: res.status, data: errData };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchFyersPersonalOptionChain(
  userId: string,
  session: StoredPersonalBrokerSession,
  params: { underlying: string; expiry: string; spotPrice?: number },
  fetchFn: BrokerFetchLike,
): Promise<PersonalOptionChainResult> {
  const underlying = normalizeOptionUnderlying(params.underlying || 'NIFTY');
  const requestedExpiry = (params.expiry || '').trim();
  const authHeader = formatFyersPersonalAuthHeader(session);
  if (!authHeader) {
    return {
      ok: false,
      code: 'AUTH_EXPIRED',
      brokerId: 'fyers',
      snapshot: createUnavailableOptionChain(
        underlying,
        'FYERS',
        'FYERS session credentials incomplete. Reconnect FYERS in Broker Hub.',
        params.spotPrice ?? 0,
      ),
    };
  }

  const nowMs = Date.now();
  const cooldownKey = `${userId}::fyers::opt`;
  if ((indianRateLimitCooldownMap.get(cooldownKey) ?? 0) > nowMs) {
    return {
      ok: false,
      code: 'RATE_LIMITED',
      brokerId: 'fyers',
      snapshot: createUnavailableOptionChain(
        underlying,
        'FYERS',
        'FYERS option chain rate limit cooling down; retrying shortly.',
        params.spotPrice ?? 0,
      ),
    };
  }

  const fyersSymbol = resolveFyersSymbolFromCloud(underlying);
  const expCacheKey = `${userId}::fyers::exp::${fyersSymbol}`;
  const cachedExpiries = indianOptionExpiryCache.get(expCacheKey);
  let directTimestamp: string | number | undefined;
  if (requestedExpiry && cachedExpiries && cachedExpiries.expiresAtMs > nowMs) {
    const hit = matchRequestedExpiryEntry(cachedExpiries.entries, requestedExpiry);
    if (hit?.timestamp !== undefined) {
      directTimestamp = hit.timestamp;
    }
  }

  const buildUrl = (ts?: string | number) => {
    const q = new URLSearchParams({
      symbol: fyersSymbol,
      strikecount: '30',
    });
    if (ts !== undefined && String(ts).trim()) {
      q.set('timestamp', String(ts).trim());
    }
    return `https://api-t1.fyers.in/data/options-chain-v3?${q.toString()}`;
  };

  type FyersOptResponse = {
    s?: string;
    code?: number;
    message?: string;
    data?: {
      callOi?: number;
      putOi?: number;
      expiryData?: Array<{ date?: string; expiry?: string | number; expiry_flag?: string }>;
      optionsChain?: Array<{
        symbol?: string;
        strike_price?: number;
        option_type?: string;
        ltp?: number;
        ltpchp?: number;
        bid?: number;
        ask?: number;
        iv?: number;
        oi?: number;
        oich?: number;
        oichp?: number;
        volume?: number;
      }>;
    };
  };

  const fetchOnce = (ts?: string | number) =>
    fetchJsonWithAbort<FyersOptResponse>(
      fetchFn,
      buildUrl(ts),
      {
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
        },
      },
      8_500,
    );

  let resp = await fetchOnce(directTimestamp);
  if (resp.status === 401 || resp.status === 403 || resp.data?.code === -16 || resp.data?.code === -17) {
    return {
      ok: false,
      code: 'AUTH_EXPIRED',
      brokerId: 'fyers',
      snapshot: createUnavailableOptionChain(
        underlying,
        'FYERS',
        'FYERS daily access token expired. Reconnect FYERS in Broker Hub to stream live NSE Option Chain.',
        params.spotPrice ?? 0,
      ),
    };
  }
  if (resp.status === 429) {
    indianRateLimitCooldownMap.set(cooldownKey, Date.now() + 3_500);
    return {
      ok: false,
      code: 'RATE_LIMITED',
      brokerId: 'fyers',
      snapshot: createUnavailableOptionChain(
        underlying,
        'FYERS',
        'FYERS API rate limit reached; retrying shortly.',
        params.spotPrice ?? 0,
      ),
    };
  }
  if (!resp.ok || !resp.data?.data || !Array.isArray(resp.data.data.optionsChain) || resp.data.data.optionsChain.length === 0) {
    const apiMsg = resp.data?.message ? ` (${resp.data.message})` : '';
    return {
      ok: false,
      code: resp.data?.s === 'error' && /symbol|invalid/i.test(String(resp.data?.message || ''))
        ? 'UNSUPPORTED_SYMBOL'
        : 'UPSTREAM_ERROR',
      brokerId: 'fyers',
      snapshot: createUnavailableOptionChain(
        underlying,
        'FYERS',
        `FYERS did not return option chain contracts for ${underlying}${apiMsg}.`,
        params.spotPrice ?? 0,
      ),
    };
  }

  let payload = resp.data;
  const rawExpiryData = Array.isArray(payload.data?.expiryData) ? payload.data!.expiryData! : [];
  const expiryMetaList = rawExpiryData
    .map((e) => {
      const code = String(e.date || '').trim();
      if (!code) return null;
      const ms = parseNseExpiryMs(code);
      return {
        code,
        formatted: formatExpiryReadable(ms),
        dte: computeDte(ms, nowMs),
        label: e.expiry_flag === 'M' ? 'Monthly' : e.expiry_flag === 'W' ? 'Weekly' : undefined,
        timestamp: e.expiry,
        ms,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.ms - b.ms);

  if (expiryMetaList.length > 0) {
    setBoundedMapEntry(
      indianOptionExpiryCache,
      expCacheKey,
      { entries: expiryMetaList, expiresAtMs: nowMs + 300_000 },
      INDIAN_OPTION_CACHE_MAX,
    );
  }

  const firstActiveMeta = expiryMetaList.find((m) => m.ms > nowMs) ?? expiryMetaList[0] ?? null;
  let selectedMeta = firstActiveMeta;
  if (requestedExpiry && expiryMetaList.length > 0) {
    const matched = matchRequestedExpiryEntry(expiryMetaList, requestedExpiry);
    if (matched) {
      if (directTimestamp !== undefined && String(matched.timestamp) === String(directTimestamp)) {
        selectedMeta = matched;
      } else if (matched.timestamp !== undefined && matched !== firstActiveMeta) {
        const second = await fetchOnce(matched.timestamp);
        if (second.ok && second.data?.data?.optionsChain?.length) {
          payload = second.data;
          selectedMeta = matched;
        }
      }
    }
  }

  const rawLegs = payload.data?.optionsChain ?? [];
  const spotLeg = rawLegs.find((l) => l.strike_price === -1 || !l.option_type);
  const spotPrice =
    Number.isFinite(Number(spotLeg?.ltp)) && Number(spotLeg?.ltp) > 0
      ? Number(spotLeg!.ltp)
      : Number.isFinite(Number(params.spotPrice)) && Number(params.spotPrice) > 0
        ? Number(params.spotPrice)
        : 0;
  const spotChange24hPct = Number.isFinite(Number(spotLeg?.ltpchp)) ? Number(spotLeg!.ltpchp) : 0;

  const selectedExpiry = selectedMeta?.code ?? requestedExpiry;
  const selectedFormatted = selectedMeta?.formatted ?? selectedExpiry;
  const dte = selectedMeta?.dte ?? 1;

  const byStrike = new Map<number, { ce?: PersonalOptionLegRawInput; pe?: PersonalOptionLegRawInput }>();
  for (const leg of rawLegs) {
    const strike = Number(leg.strike_price);
    if (!Number.isFinite(strike) || strike <= 0) continue;
    const optType = String(leg.option_type || '').toUpperCase();
    if (optType !== 'CE' && optType !== 'PE') continue;
    let bucket = byStrike.get(strike);
    if (!bucket) {
      bucket = {};
      byStrike.set(strike, bucket);
    }
    const mapped: PersonalOptionLegRawInput = {
      symbol: leg.symbol || `NSE:${underlying}${selectedExpiry}${strike}${optType}`,
      ltp: Number(leg.ltp ?? 0),
      bid: Number(leg.bid ?? 0),
      ask: Number(leg.ask ?? 0),
      iv: Number(leg.iv ?? 0),
      oi: Number(leg.oi ?? 0),
      oiChange: Number(leg.oich ?? 0),
      oiChangePct: Number(leg.oichp ?? 0),
      volume: Number(leg.volume ?? 0),
    };
    if (optType === 'CE') bucket.ce = mapped;
    else bucket.pe = mapped;
  }

  if (byStrike.size === 0) {
    return {
      ok: false,
      code: 'UNSUPPORTED_SYMBOL',
      brokerId: 'fyers',
      snapshot: createUnavailableOptionChain(
        underlying,
        'FYERS',
        `No listed NSE options contracts returned by FYERS for ${underlying}.`,
        spotPrice,
        spotChange24hPct,
      ),
    };
  }

  const snapshot = buildPersonalBrokerOptionChainSnapshot({
    underlying,
    provider: 'FYERS',
    exchange: 'NSE · FYERS',
    source: 'PERSONAL_FYERS_V3_OPTIONS',
    spotPrice,
    spotChange24hPct,
    selectedExpiry,
    selectedExpiryFormatted: selectedFormatted,
    dte,
    expiryMetaList,
    rawRows: Array.from(byStrike.entries()).map(([strike, pair]) => ({ strike, ce: pair.ce, pe: pair.pe })),
    oiIsInShares: true,
    riskFreeRate: 0.065,
    quoteCurrency: 'INR',
    nowMs,
  });

  return { ok: true, brokerId: 'fyers', snapshot };
}

async function fetchDhanPersonalOptionChain(
  userId: string,
  session: StoredPersonalBrokerSession,
  params: { underlying: string; expiry: string; spotPrice?: number },
  fetchFn: BrokerFetchLike,
): Promise<PersonalOptionChainResult> {
  const underlying = normalizeOptionUnderlying(params.underlying || 'NIFTY');
  const requestedExpiry = (params.expiry || '').trim();
  const clientId = String(session.clientId || '').trim();
  const accessToken = String(session.accessToken || '').trim();
  if (!clientId || !accessToken) {
    return {
      ok: false,
      code: 'AUTH_EXPIRED',
      brokerId: 'dhan',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        'Dhan Client ID or Access Token is incomplete. Reconnect Dhan in Broker Hub.',
        params.spotPrice ?? 0,
      ),
    };
  }

  const spec = resolveDhanSecuritySpec(underlying);
  if (!spec) {
    return {
      ok: false,
      code: 'UNSUPPORTED_SYMBOL',
      brokerId: 'dhan',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        `${underlying} is not mapped for DhanHQ Option Chain yet. Try NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, or top F&O stocks.`,
        params.spotPrice ?? 0,
      ),
    };
  }

  const nowMs = Date.now();
  const cooldownKey = `${userId}::dhan::opt`;
  if ((indianRateLimitCooldownMap.get(cooldownKey) ?? 0) > nowMs) {
    return {
      ok: false,
      code: 'RATE_LIMITED',
      brokerId: 'dhan',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        'DhanHQ Option Chain rate limit (1 req / 3s) cooling down; retrying shortly.',
        params.spotPrice ?? 0,
      ),
    };
  }

  const dhanHeaders = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'access-token': accessToken,
    'client-id': clientId,
  };

  // Step 1: Fetch or reuse cached expiry list (5 min per-user isolate TTL)
  const expCacheKey = `${userId}::dhan::exp::${spec.segment}:${spec.securityId}`;
  let expiryEntries = indianOptionExpiryCache.get(expCacheKey);
  if (!expiryEntries || expiryEntries.expiresAtMs <= nowMs) {
    const expResp = await fetchJsonWithAbort<{
      status?: string;
      data?: string[];
      errorCode?: string;
      errorMessage?: string;
      internalErrorCode?: string;
    }>(
      fetchFn,
      'https://api.dhan.co/v2/optionchain/expirylist',
      {
        method: 'POST',
        headers: dhanHeaders,
        body: JSON.stringify({
          UnderlyingScrip: spec.securityId,
          UnderlyingSeg: spec.segment,
        }),
      },
      7_500,
    );
    if (expResp.status === 401 || expResp.status === 403) {
      const errCode = String(expResp.data?.errorCode || expResp.data?.internalErrorCode || '');
      const isDataApi = /DH-906|806|DATA/i.test(`${errCode} ${expResp.data?.errorMessage || ''}`);
      return {
        ok: false,
        code: isDataApi ? 'DATA_API_REQUIRED' : 'AUTH_EXPIRED',
        brokerId: 'dhan',
        snapshot: createUnavailableOptionChain(
          underlying,
          'NSE',
          isDataApi
            ? 'DhanHQ Data API subscription is required on your Dhan account for Option Chain.'
            : 'DhanHQ access token expired (24h TTL). Reconnect Dhan in Broker Hub.',
          params.spotPrice ?? 0,
        ),
      };
    }
    if (expResp.status === 429) {
      indianRateLimitCooldownMap.set(cooldownKey, Date.now() + 3_200);
      return {
        ok: false,
        code: 'RATE_LIMITED',
        brokerId: 'dhan',
        snapshot: createUnavailableOptionChain(
          underlying,
          'NSE',
          'DhanHQ Option Chain rate limit reached; retrying shortly.',
          params.spotPrice ?? 0,
        ),
      };
    }
    const rawDates = Array.isArray(expResp.data?.data) ? expResp.data!.data! : [];
    const parsedEntries = rawDates
      .map((raw) => {
        const code = String(raw || '').trim();
        if (!code) return null;
        const ms = parseNseExpiryMs(code);
        return {
          code,
          formatted: formatExpiryReadable(ms),
          ms,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.ms - b.ms);
    if (parsedEntries.length === 0) {
      return {
        ok: false,
        code: 'UNSUPPORTED_SYMBOL',
        brokerId: 'dhan',
        snapshot: createUnavailableOptionChain(
          underlying,
          'NSE',
          `DhanHQ returned no active option expiries for ${underlying}.`,
          params.spotPrice ?? 0,
        ),
      };
    }
    expiryEntries = { entries: parsedEntries, expiresAtMs: nowMs + 300_000 };
    setBoundedMapEntry(indianOptionExpiryCache, expCacheKey, expiryEntries, INDIAN_OPTION_CACHE_MAX);
  }

  const expiryMetaList = expiryEntries.entries.map((e) => ({
    code: e.code,
    formatted: e.formatted,
    dte: computeDte(e.ms, nowMs),
    ms: e.ms,
  }));
  const matched = requestedExpiry ? matchRequestedExpiryEntry(expiryMetaList, requestedExpiry) : undefined;
  const firstActive = expiryMetaList.find((e) => e.ms > nowMs) ?? expiryMetaList[0];
  const selectedMeta = matched ?? firstActive;

  // Step 2: Fetch option chain for selected expiry
  type DhanLegRaw = {
    greeks?: { delta?: number; theta?: number; gamma?: number; vega?: number };
    implied_volatility?: number;
    last_price?: number;
    oi?: number;
    previous_oi?: number;
    previous_close_price?: number;
    top_ask_price?: number;
    top_bid_price?: number;
    volume?: number;
  };
  const chainResp = await fetchJsonWithAbort<{
    status?: string;
    data?: {
      last_price?: number;
      oc?: Record<string, { ce?: DhanLegRaw; pe?: DhanLegRaw }>;
    };
    errorCode?: string;
    errorMessage?: string;
  }>(
    fetchFn,
    'https://api.dhan.co/v2/optionchain',
    {
      method: 'POST',
      headers: dhanHeaders,
      body: JSON.stringify({
        UnderlyingScrip: spec.securityId,
        UnderlyingSeg: spec.segment,
        Expiry: selectedMeta.code,
      }),
    },
    8_500,
  );

  if (chainResp.status === 401 || chainResp.status === 403) {
    return {
      ok: false,
      code: 'AUTH_EXPIRED',
      brokerId: 'dhan',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        'DhanHQ session expired or Data API not active. Reconnect Dhan in Broker Hub.',
        params.spotPrice ?? 0,
      ),
    };
  }
  if (chainResp.status === 429) {
    indianRateLimitCooldownMap.set(cooldownKey, Date.now() + 3_200);
    return {
      ok: false,
      code: 'RATE_LIMITED',
      brokerId: 'dhan',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        'DhanHQ Option Chain rate limit reached; retrying shortly.',
        params.spotPrice ?? 0,
      ),
    };
  }

  const ocMap = chainResp.data?.data?.oc;
  if (!chainResp.ok || !ocMap || typeof ocMap !== 'object') {
    return {
      ok: false,
      code: 'UPSTREAM_ERROR',
      brokerId: 'dhan',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        `DhanHQ Option Chain did not return strikes for ${underlying}.`,
        params.spotPrice ?? 0,
      ),
    };
  }

  const spotPrice =
    Number.isFinite(Number(chainResp.data?.data?.last_price)) && Number(chainResp.data?.data?.last_price) > 0
      ? Number(chainResp.data!.data!.last_price)
      : Number(params.spotPrice ?? 0);

  const mapDhanLeg = (leg: DhanLegRaw | undefined, strike: number, side: 'CE' | 'PE'): PersonalOptionLegRawInput | undefined => {
    if (!leg) return undefined;
    const oi = Number(leg.oi ?? 0);
    const prevOi = Number(leg.previous_oi ?? 0);
    const oiChange = prevOi > 0 ? oi - prevOi : 0;
    const oiChangePct = prevOi > 0 ? (oiChange / prevOi) * 100 : 0;
    return {
      symbol: `NSE:${underlying}${selectedMeta.code.replace(/-/g, '')}${strike}${side}`,
      ltp: Number(leg.last_price ?? 0),
      bid: Number(leg.top_bid_price ?? 0),
      ask: Number(leg.top_ask_price ?? 0),
      iv: Number(leg.implied_volatility ?? 0),
      delta: Number(leg.greeks?.delta ?? 0),
      gamma: Number(leg.greeks?.gamma ?? 0),
      theta: Number(leg.greeks?.theta ?? 0),
      vega: Number(leg.greeks?.vega ?? 0),
      oi,
      oiChange,
      oiChangePct,
      volume: Number(leg.volume ?? 0),
    };
  };

  const rawRows: Array<{ strike: number; ce?: PersonalOptionLegRawInput; pe?: PersonalOptionLegRawInput }> = [];
  for (const [rawStrikeKey, pair] of Object.entries(ocMap)) {
    const strike = Number(rawStrikeKey);
    if (!Number.isFinite(strike) || strike <= 0 || !pair) continue;
    rawRows.push({
      strike,
      ce: mapDhanLeg(pair.ce, strike, 'CE'),
      pe: mapDhanLeg(pair.pe, strike, 'PE'),
    });
  }

  if (rawRows.length === 0) {
    return {
      ok: false,
      code: 'UNSUPPORTED_SYMBOL',
      brokerId: 'dhan',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        `No strikes returned by DhanHQ for ${underlying} (${selectedMeta.formatted}).`,
        spotPrice,
      ),
    };
  }

  const snapshot = buildPersonalBrokerOptionChainSnapshot({
    underlying,
    provider: 'NSE',
    exchange: 'NSE · DHAN',
    source: 'PERSONAL_DHAN_V2_OPTIONS',
    spotPrice,
    spotChange24hPct: 0,
    selectedExpiry: selectedMeta.code,
    selectedExpiryFormatted: selectedMeta.formatted,
    dte: selectedMeta.dte,
    expiryMetaList,
    rawRows,
    oiIsInShares: true,
    riskFreeRate: 0.065,
    quoteCurrency: 'INR',
    nowMs,
  });

  return { ok: true, brokerId: 'dhan', snapshot };
}

async function fetchUpstoxPersonalOptionChain(
  userId: string,
  session: StoredPersonalBrokerSession,
  params: { underlying: string; expiry: string; spotPrice?: number },
  fetchFn: BrokerFetchLike,
): Promise<PersonalOptionChainResult> {
  const underlying = normalizeOptionUnderlying(params.underlying || 'NIFTY');
  const requestedExpiry = (params.expiry || '').trim();
  const accessToken = String(session.accessToken || '').trim();
  if (!accessToken) {
    return {
      ok: false,
      code: 'AUTH_EXPIRED',
      brokerId: 'upstox',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        'Upstox access token missing. Reconnect Upstox in Broker Hub.',
        params.spotPrice ?? 0,
      ),
    };
  }
  const instKey = resolveUpstoxInstrumentKeyStrict(underlying);
  if (!instKey) {
    return {
      ok: false,
      code: 'UNSUPPORTED_SYMBOL',
      brokerId: 'upstox',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        `${underlying} is not mapped for Upstox Option Chain yet.`,
        params.spotPrice ?? 0,
      ),
    };
  }

  const nowMs = Date.now();
  const upstoxHeaders = {
    Accept: 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  const expCacheKey = `${userId}::upstox::exp::${instKey}`;
  let expiryEntries = indianOptionExpiryCache.get(expCacheKey);
  if (!expiryEntries || expiryEntries.expiresAtMs <= nowMs) {
    const expResp = await fetchJsonWithAbort<{
      status?: string;
      data?: Array<{ expiry?: string }>;
    }>(
      fetchFn,
      `https://api.upstox.com/v2/option/contract?instrument_key=${encodeURIComponent(instKey)}`,
      { headers: upstoxHeaders },
      7_500,
    );
    if (expResp.status === 401 || expResp.status === 403) {
      return {
        ok: false,
        code: 'AUTH_EXPIRED',
        brokerId: 'upstox',
        snapshot: createUnavailableOptionChain(
          underlying,
          'NSE',
          'Upstox access token expired. Reconnect Upstox in Broker Hub.',
          params.spotPrice ?? 0,
        ),
      };
    }
    const uniqDates = Array.from(
      new Set(
        (expResp.data?.data ?? [])
          .map((c) => String(c?.expiry || '').trim())
          .filter(Boolean),
      ),
    );
    const parsedEntries = uniqDates
      .map((code) => {
        const ms = parseNseExpiryMs(code);
        return { code, formatted: formatExpiryReadable(ms), ms };
      })
      .sort((a, b) => a.ms - b.ms);
    if (parsedEntries.length === 0) {
      return {
        ok: false,
        code: 'UNSUPPORTED_SYMBOL',
        brokerId: 'upstox',
        snapshot: createUnavailableOptionChain(
          underlying,
          'NSE',
          `Upstox returned no active option expiries for ${underlying}.`,
          params.spotPrice ?? 0,
        ),
      };
    }
    expiryEntries = { entries: parsedEntries, expiresAtMs: nowMs + 300_000 };
    setBoundedMapEntry(indianOptionExpiryCache, expCacheKey, expiryEntries, INDIAN_OPTION_CACHE_MAX);
  }

  const expiryMetaList = expiryEntries.entries.map((e) => ({
    code: e.code,
    formatted: e.formatted,
    dte: computeDte(e.ms, nowMs),
    ms: e.ms,
  }));
  const matched = requestedExpiry ? matchRequestedExpiryEntry(expiryMetaList, requestedExpiry) : undefined;
  const firstActive = expiryMetaList.find((e) => e.ms > nowMs) ?? expiryMetaList[0];
  const selectedMeta = matched ?? firstActive;

  type UpstoxLegRaw = {
    instrument_key?: string;
    market_data?: {
      ltp?: number;
      volume?: number;
      oi?: number;
      prev_oi?: number;
      bid_price?: number;
      ask_price?: number;
    };
    option_greeks?: {
      delta?: number;
      gamma?: number;
      theta?: number;
      vega?: number;
      iv?: number;
    };
  };
  const chainResp = await fetchJsonWithAbort<{
    status?: string;
    data?: Array<{
      strike_price?: number;
      underlying_spot_price?: number;
      call_options?: UpstoxLegRaw;
      put_options?: UpstoxLegRaw;
    }>;
  }>(
    fetchFn,
    `https://api.upstox.com/v2/option/chain?instrument_key=${encodeURIComponent(instKey)}&expiry_date=${encodeURIComponent(selectedMeta.code)}`,
    { headers: upstoxHeaders },
    8_500,
  );
  if (chainResp.status === 401 || chainResp.status === 403) {
    return {
      ok: false,
      code: 'AUTH_EXPIRED',
      brokerId: 'upstox',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        'Upstox access token expired. Reconnect Upstox in Broker Hub.',
        params.spotPrice ?? 0,
      ),
    };
  }
  const list = Array.isArray(chainResp.data?.data) ? chainResp.data!.data! : [];
  if (!chainResp.ok || list.length === 0) {
    return {
      ok: false,
      code: 'UPSTREAM_ERROR',
      brokerId: 'upstox',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        `Upstox did not return option chain data for ${underlying}.`,
        params.spotPrice ?? 0,
      ),
    };
  }

  let spotPrice = Number(params.spotPrice ?? 0);
  for (const row of list) {
    if (Number.isFinite(Number(row.underlying_spot_price)) && Number(row.underlying_spot_price) > 0) {
      spotPrice = Number(row.underlying_spot_price);
      break;
    }
  }

  const mapUpstoxLeg = (leg: UpstoxLegRaw | undefined, strike: number, side: 'CE' | 'PE'): PersonalOptionLegRawInput | undefined => {
    if (!leg) return undefined;
    const md = leg.market_data;
    const gk = leg.option_greeks;
    const oi = Number(md?.oi ?? 0);
    const prevOi = Number(md?.prev_oi ?? 0);
    const oiChange = prevOi > 0 ? oi - prevOi : 0;
    const oiChangePct = prevOi > 0 ? (oiChange / prevOi) * 100 : 0;
    return {
      symbol: leg.instrument_key || `NSE:${underlying}${selectedMeta.code.replace(/-/g, '')}${strike}${side}`,
      ltp: Number(md?.ltp ?? 0),
      bid: Number(md?.bid_price ?? 0),
      ask: Number(md?.ask_price ?? 0),
      iv: Number(gk?.iv ?? 0),
      delta: Number(gk?.delta ?? 0),
      gamma: Number(gk?.gamma ?? 0),
      theta: Number(gk?.theta ?? 0),
      vega: Number(gk?.vega ?? 0),
      oi,
      oiChange,
      oiChangePct,
      volume: Number(md?.volume ?? 0),
    };
  };

  const rawRows = list
    .filter((r) => Number.isFinite(Number(r.strike_price)) && Number(r.strike_price) > 0)
    .map((r) => {
      const strike = Number(r.strike_price);
      return {
        strike,
        ce: mapUpstoxLeg(r.call_options, strike, 'CE'),
        pe: mapUpstoxLeg(r.put_options, strike, 'PE'),
      };
    });

  const snapshot = buildPersonalBrokerOptionChainSnapshot({
    underlying,
    provider: 'NSE',
    exchange: 'NSE · UPSTOX',
    source: 'PERSONAL_UPSTOX_V2_OPTIONS',
    spotPrice,
    spotChange24hPct: 0,
    selectedExpiry: selectedMeta.code,
    selectedExpiryFormatted: selectedMeta.formatted,
    dte: selectedMeta.dte,
    expiryMetaList,
    rawRows,
    oiIsInShares: true,
    riskFreeRate: 0.065,
    quoteCurrency: 'INR',
    nowMs,
  });

  return { ok: true, brokerId: 'upstox', snapshot };
}

/**
 * Fetches a live NSE Option Chain exclusively through the authenticated user's OWN
 * encrypted Indian broker vault (FYERS v3 -> DhanHQ v2 -> Upstox v2, respecting user's
 * primary broker priority & automatic failover).
 */
export async function fetchPersonalBrokerNseOptionChain(
  env: WorkerEnv,
  userId: string,
  params: { underlying: string; expiry?: string; spotPrice?: number; brokerId?: string },
  fetchFn: BrokerFetchLike = (input, init) => fetch(input, init),
): Promise<PersonalOptionChainResult> {
  const underlying = normalizeOptionUnderlying(params.underlying || 'NIFTY');
  const expiry = (params.expiry || '').trim();
  const preferredBroker = String(params.brokerId || '').trim().toLowerCase();

  let sessions = await listDataEligibleIndianBrokerSessions(env, userId);
  if (preferredBroker && isValidIndianBrokerId(preferredBroker)) {
    const exact = sessions.find((s) => s.brokerId === preferredBroker);
    if (exact) {
      sessions = [exact, ...sessions.filter((s) => s.brokerId !== preferredBroker)];
    }
  }

  if (sessions.length === 0) {
    return {
      ok: false,
      code: 'NOT_CONNECTED',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        'Connect your personal FYERS, Dhan, or Upstox account in Broker Hub to stream live NSE Option Chain.',
        params.spotPrice ?? 0,
      ),
    };
  }

  const nowMs = Date.now();
  const primaryId = sessions[0].brokerId;
  const microKey = `${userId}::opt::${primaryId}::${underlying}::${expiry}`;
  const cached = indianOptionChainMicroCache.get(microKey);
  if (cached && cached.expiresAtMs > nowMs) {
    return { ok: true, brokerId: primaryId, snapshot: cached.snapshot };
  }

  let firstFailure: PersonalOptionChainResult | null = null;
  for (const session of sessions) {
    let res: PersonalOptionChainResult;
    if (session.brokerId === 'fyers') {
      res = await fetchFyersPersonalOptionChain(userId, session, { underlying, expiry, spotPrice: params.spotPrice }, fetchFn);
    } else if (session.brokerId === 'dhan') {
      res = await fetchDhanPersonalOptionChain(userId, session, { underlying, expiry, spotPrice: params.spotPrice }, fetchFn);
    } else if (session.brokerId === 'upstox') {
      res = await fetchUpstoxPersonalOptionChain(userId, session, { underlying, expiry, spotPrice: params.spotPrice }, fetchFn);
    } else {
      const desc = getIndianBrokerDescriptor(session.brokerId);
      const label = desc?.name || session.brokerId.toUpperCase();
      res = {
        ok: false,
        code: 'UNSUPPORTED_BROKER',
        brokerId: session.brokerId,
        snapshot: createUnavailableOptionChain(
          underlying,
          'NSE',
          `${label} does not expose a native Option Chain REST endpoint. Connect FYERS, Dhan, or Upstox for live NSE Option Chain.`,
          params.spotPrice ?? 0,
        ),
      };
    }

    if (res.ok && res.snapshot.strikes.length > 0) {
      const ttlMs = session.brokerId === 'dhan' ? 3_000 : 2_000;
      const resolvedKey = `${userId}::opt::${session.brokerId}::${underlying}::${res.snapshot.selectedExpiry}`;
      setBoundedMapEntry(indianOptionChainMicroCache, microKey, { snapshot: res.snapshot, expiresAtMs: Date.now() + ttlMs }, INDIAN_OPTION_CACHE_MAX);
      setBoundedMapEntry(indianOptionChainMicroCache, resolvedKey, { snapshot: res.snapshot, expiresAtMs: Date.now() + ttlMs }, INDIAN_OPTION_CACHE_MAX);
      return res;
    }

    if (!firstFailure) {
      firstFailure = res;
    }
    // Fail over cleanly to the next connected Indian broker (e.g. Dhan without Data API -> FYERS)
    if (
      res.code === 'DATA_API_REQUIRED' ||
      res.code === 'UNSUPPORTED_BROKER' ||
      res.code === 'UNSUPPORTED_SYMBOL' ||
      res.code === 'AUTH_EXPIRED' ||
      res.code === 'RATE_LIMITED' ||
      res.code === 'UPSTREAM_ERROR'
    ) {
      continue;
    }
    break;
  }

  return (
    firstFailure ?? {
      ok: false,
      code: 'UPSTREAM_ERROR',
      snapshot: createUnavailableOptionChain(
        underlying,
        'NSE',
        `Could not load live NSE Option Chain for ${underlying} from your connected broker.`,
        params.spotPrice ?? 0,
      ),
    }
  );
}

/**
 * Fetches live Crypto Option Chain when the authenticated user has connected their personal
 * Delta Exchange India (or CoinDCX) account in Broker Hub. Fails closed with NOT_CONNECTED otherwise.
 */
export async function fetchPersonalCryptoOptionChain(
  userId: string,
  params: {
    underlying: string;
    expiry?: string;
    spotPrice?: number;
    hasDelta: boolean;
    hasCoinDcx: boolean;
  },
  fetchFn: BrokerFetchLike = (input, init) => fetch(input, init),
): Promise<PersonalOptionChainResult> {
  const underlying = normalizeOptionUnderlying(params.underlying || 'BTC');
  const requestedExpiry = (params.expiry || '').trim();

  if (!params.hasDelta && !params.hasCoinDcx) {
    return {
      ok: false,
      code: 'NOT_CONNECTED',
      snapshot: createUnavailableOptionChain(
        underlying,
        'COINDCX',
        `Connect your personal Delta Exchange or CoinDCX account in Broker Hub to stream live ${underlying} crypto options.`,
        params.spotPrice ?? 0,
      ),
    };
  }

  const nowMs = Date.now();
  const microKey = `${userId}::opt::crypto::${underlying}::${requestedExpiry}`;
  const cached = indianOptionChainMicroCache.get(microKey);
  if (cached && cached.expiresAtMs > nowMs) {
    return { ok: true, brokerId: params.hasDelta ? 'delta' : 'coindcx', snapshot: cached.snapshot };
  }

  if (params.hasDelta) {
    type DeltaOptTicker = {
      symbol?: string;
      contract_type?: string;
      strike_price?: string | number;
      spot_price?: string | number;
      mark_price?: string | number;
      close?: string | number;
      oi?: string | number;
      volume?: string | number;
      quotes?: {
        best_bid?: string | number;
        best_ask?: string | number;
        bid_iv?: string | number;
        ask_iv?: string | number;
      };
      greeks?: {
        delta?: string | number;
        gamma?: string | number;
        theta?: string | number;
        vega?: string | number;
      };
    };
    const resp = await fetchJsonWithAbort<{ success?: boolean; result?: DeltaOptTicker[] }>(
      fetchFn,
      `https://api.india.delta.exchange/v2/tickers?contract_types=call_options,put_options&underlying_asset_symbols=${encodeURIComponent(underlying)}`,
      { headers: { Accept: 'application/json' } },
      8_000,
    );
    const items = Array.isArray(resp.data?.result) ? resp.data!.result! : [];
    if (resp.ok && items.length > 0) {
      const parseDeltaExpiryMs = (ddmmyy: string): number => {
        const m = ddmmyy.match(/^(\d{2})(\d{2})(\d{2})$/);
        if (!m) return nowMs + 86_400_000;
        return Date.UTC(2000 + parseInt(m[3], 10), parseInt(m[2], 10) - 1, parseInt(m[1], 10), 12, 0, 0);
      };
      const byExpiry = new Map<string, DeltaOptTicker[]>();
      for (const it of items) {
        const parts = String(it.symbol || '').toUpperCase().split('-');
        const expCode = parts[parts.length - 1] || '';
        if (!/^\d{6}$/.test(expCode)) continue;
        const list = byExpiry.get(expCode) ?? [];
        list.push(it);
        byExpiry.set(expCode, list);
      }
      const expiryMetaList = Array.from(byExpiry.keys())
        .map((code) => {
          const ms = parseDeltaExpiryMs(code);
          return { code, formatted: formatExpiryReadable(ms), dte: computeDte(ms, nowMs), ms };
        })
        .sort((a, b) => a.ms - b.ms);
      if (expiryMetaList.length > 0) {
        const matched = requestedExpiry ? matchRequestedExpiryEntry(expiryMetaList, requestedExpiry) : undefined;
        const selectedMeta = matched ?? expiryMetaList.find((e) => e.ms > nowMs) ?? expiryMetaList[0];
        const selectedItems = byExpiry.get(selectedMeta.code) ?? [];
        let spotPrice = Number(params.spotPrice ?? 0);
        const byStrike = new Map<number, { ce?: PersonalOptionLegRawInput; pe?: PersonalOptionLegRawInput }>();
        for (const it of selectedItems) {
          const strike = Number(it.strike_price);
          if (!Number.isFinite(strike) || strike <= 0) continue;
          const sp = Number(it.spot_price);
          if (spotPrice <= 0 && Number.isFinite(sp) && sp > 0) spotPrice = sp;
          const bidIv = Number(it.quotes?.bid_iv ?? 0);
          const askIv = Number(it.quotes?.ask_iv ?? 0);
          const midIv = bidIv > 0 && askIv > 0 ? (bidIv + askIv) * 0.5 : bidIv || askIv || 0;
          const mapped: PersonalOptionLegRawInput = {
            symbol: String(it.symbol || ''),
            ltp: Number(it.mark_price || it.close || 0),
            bid: Number(it.quotes?.best_bid ?? 0),
            ask: Number(it.quotes?.best_ask ?? 0),
            iv: midIv,
            delta: Number(it.greeks?.delta ?? 0),
            gamma: Number(it.greeks?.gamma ?? 0),
            theta: Number(it.greeks?.theta ?? 0),
            vega: Number(it.greeks?.vega ?? 0),
            oi: Number(it.oi ?? 0),
            volume: Number(it.volume ?? 0),
          };
          let bucket = byStrike.get(strike);
          if (!bucket) {
            bucket = {};
            byStrike.set(strike, bucket);
          }
          if (it.contract_type === 'call_options' || String(it.symbol || '').startsWith('C-')) {
            bucket.ce = mapped;
          } else {
            bucket.pe = mapped;
          }
        }
        if (byStrike.size > 0) {
          const snapshot = buildPersonalBrokerOptionChainSnapshot({
            underlying,
            provider: 'COINDCX',
            exchange: 'DELTA EXCHANGE',
            source: 'PERSONAL_DELTA_V2_OPTIONS',
            spotPrice,
            spotChange24hPct: 0,
            selectedExpiry: selectedMeta.code,
            selectedExpiryFormatted: selectedMeta.formatted,
            dte: selectedMeta.dte,
            expiryMetaList,
            rawRows: Array.from(byStrike.entries()).map(([strike, pair]) => ({ strike, ce: pair.ce, pe: pair.pe })),
            oiIsInShares: false,
            riskFreeRate: 0.0,
            quoteCurrency: 'USD',
            contractMultiplierOverride: 1,
            nowMs,
          });
          setBoundedMapEntry(indianOptionChainMicroCache, microKey, { snapshot, expiresAtMs: Date.now() + 2_500 }, INDIAN_OPTION_CACHE_MAX);
          return { ok: true, brokerId: 'delta', snapshot };
        }
      }
    }
  }

  return {
    ok: false,
    code: 'UNSUPPORTED_BROKER',
    brokerId: params.hasDelta ? 'delta' : 'coindcx',
    snapshot: createUnavailableOptionChain(
      underlying,
      'COINDCX',
      params.hasDelta
        ? `Delta Exchange India did not return listed options for ${underlying} (supported: BTC, ETH).`
        : 'CoinDCX REST API does not expose an option chain endpoint. Connect Delta Exchange India for Crypto Options, or FYERS/Dhan/Upstox for NSE Options.',
      params.spotPrice ?? 0,
    ),
  };
}
